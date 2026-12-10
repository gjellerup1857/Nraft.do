package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/publish"
	"nraft.do/backend/internal/storage"
)

type PublishHandler struct {
	DataDir     string
	R2Publisher *publish.R2Publisher
	R2Queue     *storage.WriteBehindQueue
}

type PublishRequest struct {
	Slug     string `json:"slug,omitempty"`
	IsFolder bool   `json:"isFolder,omitempty"`
}

// PublishDoc 將指定文件發布為獨立靜態 HTML 網頁並直傳 Cloudflare R2
// 鎖內驗證全域 Slug 歸屬（阻斷跨工作區覆寫）並完成本地原子寫入後立刻釋放寫鎖，再於鎖外執行 R2 網路上傳與同步。
func (h *PublishHandler) PublishDoc(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	docID := chi.URLParam(r, "id")
	if !isSafeDocID(wsID) || !isSafeDocID(docID) {
		http.Error(w, `{"error":"Invalid workspace or document ID"}`, http.StatusBadRequest)
		return
	}

	var req PublishRequest
	if r.Body != nil {
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req)
	}

	unlock := lockWorkspace(h.DataDir, wsID)

	docPath := filepath.Join(h.DataDir, "workspaces", wsID, "docs", docID+".json")
	var doc model.Document
	if err := storage.ReadJSON(docPath, &doc); err != nil {
		unlock()
		http.Error(w, `{"error":"Document not found"}`, http.StatusNotFound)
		return
	}
	if doc.DeletedAt > 0 {
		unlock()
		http.Error(w, `{"error":"Cannot publish a deleted document"}`, http.StatusBadRequest)
		return
	}

	prevIsPublic := doc.IsPublic
	prevPublicURL := doc.PublicURL
	oldSlug := doc.PublicSlug
	rawSlug := strings.TrimSpace(req.Slug)
	if rawSlug == "" {
		if strings.TrimSpace(doc.PublicSlug) != "" {
			rawSlug = doc.PublicSlug
		} else {
			rawSlug = docID
		}
	}
	slug := publish.SanitizeSlug(rawSlug)

	// 1. 強制驗證全域 Slug 歸屬，阻止跨工作區或同工作區其他活躍文件覆寫既已發布的公開 Slug
	if err := claimPublicSlug(h.DataDir, wsID, docID, slug); err != nil {
		unlock()
		http.Error(w, `{"error":"此公開網址 Slug 已被其他文件或工作區使用，請更換其他名稱"}`, http.StatusConflict)
		return
	}

	// 2. 輸出靜態 HTML 檔案至本機 public 目錄作為本地備用（零網路 I/O）
	publicDir := filepath.Join(h.DataDir, "workspaces", wsID, "public")
	_ = os.MkdirAll(publicDir, 0755)

	htmlContent := RenderSingleHTML(doc)
	outPath := filepath.Join(publicDir, slug+".html")
	if err := storage.WriteFileAtomic(outPath, []byte(htmlContent)); err != nil {
		if !prevIsPublic || oldSlug != slug {
			releasePublicSlugIfOwned(h.DataDir, wsID, docID, slug)
		}
		unlock()
		http.Error(w, `{"error":"Failed to write static HTML file"}`, http.StatusInternalServerError)
		return
	}

	localPublicURL := fmt.Sprintf("/public/%s/%s.html", wsID, slug)
	publicURL := localPublicURL
	if h.R2Publisher != nil && h.R2Publisher.Config != nil {
		publicURL = h.R2Publisher.PublicSingleHTMLURL(slug)
	}

	slugChanged := oldSlug != "" && oldSlug != slug
	// 若未啟用 R2（純本機模式），直接於鎖內安全刪除舊 Slug 本機 HTML 並釋放舊歸屬；
	// 若已啟用 R2，延後至 R2 上傳確認無 409 衝突後再清理舊檔與釋放舊歸屬，避免回滾殘留不一致。
	if slugChanged && h.R2Publisher == nil {
		safeDeleteLocalPublicHTML(h.DataDir, wsID, oldSlug)
		releasePublicSlugIfOwned(h.DataDir, wsID, docID, oldSlug)
	}

	metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	metaLoaded := storage.ReadJSON(metaPath, &meta) == nil

	oldDocFolder := doc.FolderID
	if metaLoaded {
		doc.FolderID = resolveAuthoritativeDocFolderID(&meta, docID, doc.FolderID)
	} else {
		doc.FolderID = normalizeFolderID(doc.FolderID)
	}
	nowMs := time.Now().UnixMilli()
	doc.IsPublic = true
	doc.PublicSlug = slug
	doc.PublicURL = publicURL
	_ = storage.WriteJSONAtomic(docPath, doc)

	if metaLoaded {
		if summary, ok := meta.DocMeta[docID]; ok {
			summary.FolderID = doc.FolderID
			summary.IsPublic = true
			summary.PublicSlug = slug
			summary.PublicURL = publicURL
			meta.DocMeta[docID] = summary
			meta.UpdatedAt = nowMs
			_ = storage.WriteJSONAtomic(metaPath, meta)
		}
	}
	ownerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
	syncDocToIndex(h.DataDir, wsID, doc, ownerEmail)
	docSnap := doc
	unlock()

	// 3. 釋放工作區寫鎖後執行 R2 公開單頁直傳與背景工作區同步（鎖內零網路 I/O）
	deployedToR2 := false
	var deployErr string

	if h.R2Publisher != nil {
		r2Ctx, r2Cancel := newR2SyncContext()
		r2URL, err := h.R2Publisher.PublishSingleHTMLForWorkspace(r2Ctx, wsID, docID, slug, htmlContent)
		r2Cancel()
		if err == nil {
			publicURL = r2URL
			deployedToR2 = true
		} else if errors.Is(err, publish.ErrSlugOwnedByAnotherWorkspace) {
			// R2 端發現遠端物件由其他工作區擁有：立刻回滾本地狀態並回傳 409 Conflict
			_ = storage.DeleteFile(outPath)
			releasePublicSlugIfOwned(h.DataDir, wsID, docID, slug)
			rbUnlock := lockWorkspace(h.DataDir, wsID)
			var rbDoc model.Document
			if storage.ReadJSON(docPath, &rbDoc) == nil {
				rbDoc.IsPublic = prevIsPublic
				rbDoc.PublicSlug = oldSlug
				rbDoc.PublicURL = prevPublicURL
				_ = storage.WriteJSONAtomic(docPath, rbDoc)
			}
			var rbMeta model.WorkspaceMeta
			if storage.ReadJSON(metaPath, &rbMeta) == nil {
				if s, ok := rbMeta.DocMeta[docID]; ok {
					s.IsPublic = prevIsPublic
					s.PublicSlug = oldSlug
					s.PublicURL = prevPublicURL
					rbMeta.DocMeta[docID] = s
					_ = storage.WriteJSONAtomic(metaPath, rbMeta)
				}
			}
			rbUnlock()
			http.Error(w, `{"error":"此公開網址 Slug 已被其他工作區佔用，禁止覆寫"}`, http.StatusConflict)
			return
		} else {
			deployErr = err.Error()
			publicURL = localPublicURL
			log.Printf("[PublishDoc R2 Warning] 文檔 %s 直傳 Cloudflare R2 失敗: %v", docID, err)
			// 失敗時將本地 PublicURL 回退為可存取的本機靜態路徑
			fbUnlock := lockWorkspace(h.DataDir, wsID)
			var fbDoc model.Document
			if storage.ReadJSON(docPath, &fbDoc) == nil && fbDoc.PublicSlug == slug {
				fbDoc.PublicURL = localPublicURL
				_ = storage.WriteJSONAtomic(docPath, fbDoc)
				docSnap = fbDoc
			}
			var fbMeta model.WorkspaceMeta
			if storage.ReadJSON(metaPath, &fbMeta) == nil {
				if s, ok := fbMeta.DocMeta[docID]; ok && s.PublicSlug == slug {
					s.PublicURL = localPublicURL
					fbMeta.DocMeta[docID] = s
					_ = storage.WriteJSONAtomic(metaPath, fbMeta)
				}
			}
			fbUnlock()
		}

		if slugChanged {
			safeDeleteLocalPublicHTML(h.DataDir, wsID, oldSlug)
			if releasePublicSlugIfOwned(h.DataDir, wsID, docID, oldSlug) {
				r2Pub := h.R2Publisher
				oldSlugCopy := oldSlug
				dispatchR2Job(h.R2Queue, "pub-del:"+wsID+":"+oldSlugCopy, func(ctx context.Context) error {
					err := r2Pub.DeleteSingleHTMLForWorkspace(ctx, wsID, docID, oldSlugCopy)
					if errors.Is(err, publish.ErrSlugOwnedByAnotherWorkspace) {
						return nil
					}
					logR2SyncErr("DeleteSingleHTML", wsID, oldSlugCopy, err)
					return err
				})
			}
		}

		if ownerEmail != "" {
			r2Pub := h.R2Publisher
			oldFolderCopy := oldDocFolder
			dispatchR2Job(h.R2Queue, "doc:"+wsID+":"+docID, func(ctx context.Context) error {
				syncErr := r2Pub.SyncWorkspaceDoc(ctx, ownerEmail, wsID, docSnap.FolderID, docID, docSnap)
				logR2SyncErr("SyncWorkspaceDoc", wsID, docID, syncErr)
				if syncErr == nil && r2DocFolderSegment(oldFolderCopy) != r2DocFolderSegment(docSnap.FolderID) {
					deleteDocOldR2Keys(ctx, r2Pub, ownerEmail, wsID, docID, docSnap.FolderID, false, oldFolderCopy, "root")
				}
				return syncErr
			})
			if metaLoaded {
				dispatchWorkspaceMetaR2Sync(h.R2Queue, r2Pub, h.DataDir, wsID, ownerEmail)
			}
		}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"url":                  publicURL,
			"slug":                 slug,
			"deployedToCloudflare": deployedToR2, // 保持欄位相容
			"deployError":          deployErr,
		},
	})
}

// Unpublish 取消發布並刪除靜態檔案與 R2 物件（鎖內只做本地原子更新並驗證 Slug 歸屬，鎖外分派 R2 清理防跨區誤刪）
func (h *PublishHandler) Unpublish(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	docID := chi.URLParam(r, "id")
	if !isSafeDocID(wsID) || !isSafeDocID(docID) {
		http.Error(w, `{"error":"Invalid workspace or document ID"}`, http.StatusBadRequest)
		return
	}

	unlock := lockWorkspace(h.DataDir, wsID)

	metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	metaLoaded := storage.ReadJSON(metaPath, &meta) == nil

	docPath := filepath.Join(h.DataDir, "workspaces", wsID, "docs", docID+".json")
	var doc model.Document
	docLoaded := storage.ReadJSON(docPath, &doc) == nil
	oldDocFolder := ""
	oldSlug := ""
	canDeleteR2Slug := false
	if docLoaded {
		oldSlug = doc.PublicSlug
		oldDocFolder = doc.FolderID
		if metaLoaded {
			doc.FolderID = resolveAuthoritativeDocFolderID(&meta, docID, doc.FolderID)
		} else {
			doc.FolderID = normalizeFolderID(doc.FolderID)
		}
		doc.IsPublic = false
		doc.PublicSlug = ""
		doc.PublicURL = ""
		_ = storage.WriteJSONAtomic(docPath, doc)

		// 刪除本地靜態 HTML 檔案並檢查全域 Slug 歸屬（防跨區誤刪他人 R2 公開頁與路徑穿越刪檔）
		if oldSlug != "" {
			safeDeleteLocalPublicHTML(h.DataDir, wsID, oldSlug)
			canDeleteR2Slug = releasePublicSlugIfOwned(h.DataDir, wsID, docID, oldSlug)
		}
	}

	if metaLoaded {
		if summary, ok := meta.DocMeta[docID]; ok {
			if docLoaded {
				summary.FolderID = doc.FolderID
			}
			summary.IsPublic = false
			summary.PublicSlug = ""
			summary.PublicURL = ""
			meta.DocMeta[docID] = summary
			meta.UpdatedAt = time.Now().UnixMilli()
			_ = storage.WriteJSONAtomic(metaPath, meta)
		}
	}

	ownerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
	if docLoaded {
		syncDocToIndex(h.DataDir, wsID, doc, ownerEmail)
	}
	docSnap := doc
	unlock()

	// 鎖外執行 R2 單頁刪除與工作區同步
	if h.R2Publisher != nil {
		r2Pub := h.R2Publisher
		if canDeleteR2Slug && oldSlug != "" {
			oldSlugCopy := oldSlug
			dispatchR2Job(h.R2Queue, "pub-del:"+wsID+":"+oldSlugCopy, func(ctx context.Context) error {
				err := r2Pub.DeleteSingleHTMLForWorkspace(ctx, wsID, docID, oldSlugCopy)
				if errors.Is(err, publish.ErrSlugOwnedByAnotherWorkspace) {
					return nil
				}
				if err != nil {
					log.Printf("[Unpublish R2 Warning] 文檔 %s 自 Cloudflare R2 刪除物件失敗: %v", oldSlugCopy, err)
				}
				return err
			})
		}
		if ownerEmail != "" {
			if docLoaded {
				oldFolderCopy := oldDocFolder
				dispatchR2Job(h.R2Queue, "doc:"+wsID+":"+docID, func(ctx context.Context) error {
					syncErr := r2Pub.SyncWorkspaceDoc(ctx, ownerEmail, wsID, docSnap.FolderID, docID, docSnap)
					logR2SyncErr("SyncWorkspaceDoc", wsID, docID, syncErr)
					if syncErr == nil && r2DocFolderSegment(oldFolderCopy) != r2DocFolderSegment(docSnap.FolderID) {
						deleteDocOldR2Keys(ctx, r2Pub, ownerEmail, wsID, docID, docSnap.FolderID, false, oldFolderCopy, "root")
					}
					return syncErr
				})
			}
			if metaLoaded {
				dispatchWorkspaceMetaR2Sync(h.R2Queue, r2Pub, h.DataDir, wsID, ownerEmail)
			}
		}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code":    0,
		"message": "unpublished",
	})
}

// PublishFolder 將整個資料夾及其內嵌子頁 (SubDocs) 發布為帶側欄導覽的多頁微型站點，並清除本地與 R2 舊殘留頁面
func (h *PublishHandler) PublishFolder(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	folderID := chi.URLParam(r, "folderId")
	if !isSafeDocID(wsID) || !isSafeDocID(folderID) {
		http.Error(w, `{"error":"Invalid workspace or folder ID"}`, http.StatusBadRequest)
		return
	}

	rUnlock := rLockWorkspace(h.DataDir, wsID)
	metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	if err := storage.ReadJSON(metaPath, &meta); err != nil {
		rUnlock()
		http.Error(w, `{"error":"Workspace meta not found"}`, http.StatusNotFound)
		return
	}

	// 1. 篩選屬於該資料夾的活躍頂層文件清單（排除垃圾桶軟刪除文件與附屬子頁）
	var folderDocs []model.Document
	includedIDs := make(map[string]bool)
	for docID, summary := range meta.DocMeta {
		if summary.DeletedAt > 0 || summary.IsSubDoc || strings.TrimSpace(summary.ParentDocID) != "" {
			continue
		}
		if summary.FolderID == folderID {
			docPath := filepath.Join(h.DataDir, "workspaces", wsID, "docs", docID+".json")
			var d model.Document
			if err := storage.ReadJSON(docPath, &d); err == nil && d.DeletedAt == 0 {
				folderDocs = append(folderDocs, d)
				includedIDs[d.ID] = true
			}
		}
	}
	sort.Slice(folderDocs, func(i, j int) bool {
		if folderDocs[i].Order != folderDocs[j].Order {
			return folderDocs[i].Order < folderDocs[j].Order
		}
		if folderDocs[i].UpdatedAt != folderDocs[j].UpdatedAt {
			return folderDocs[i].UpdatedAt > folderDocs[j].UpdatedAt
		}
		return folderDocs[i].ID < folderDocs[j].ID
	})

	// 2. 以 BFS 遞迴收集資料夾頂層文件內嵌的活躍 SubDocs（一併發布，避免站內卡片/子頁連結 404）
	var embeddedSubDocs []model.Document
	queue := append([]model.Document(nil), folderDocs...)
	for len(queue) > 0 && len(embeddedSubDocs) < 200 {
		curr := queue[0]
		queue = queue[1:]
		for _, subID := range extractBlockSubDocIDs(curr) {
			if includedIDs[subID] || !isSafeDocID(subID) {
				continue
			}
			if s, exists := meta.DocMeta[subID]; exists && s.DeletedAt > 0 {
				continue
			}
			subPath := filepath.Join(h.DataDir, "workspaces", wsID, "docs", subID+".json")
			var subDoc model.Document
			if storage.ReadJSON(subPath, &subDoc) != nil || subDoc.DeletedAt > 0 {
				continue
			}
			// 僅收錄確屬子頁或指向已納入母樹之文件，防止誤發佈外部無關頂層私密筆記
			isOwnedSub := subDoc.IsSubDoc || strings.TrimSpace(subDoc.ParentDocID) == curr.ID
			if !isOwnedSub {
				if s, exists := meta.DocMeta[subID]; exists {
					isOwnedSub = s.IsSubDoc || strings.TrimSpace(s.ParentDocID) == curr.ID
				}
			}
			if !isOwnedSub {
				continue
			}
			includedIDs[subID] = true
			embeddedSubDocs = append(embeddedSubDocs, subDoc)
			queue = append(queue, subDoc)
		}
	}
	sort.Slice(embeddedSubDocs, func(i, j int) bool {
		return embeddedSubDocs[i].ID < embeddedSubDocs[j].ID
	})

	folderName := "資料夾知識庫"
	folderFound := false
	for _, f := range meta.Folders {
		if f.ID == folderID && f.DeletedAt == 0 {
			folderName = f.Name
			folderFound = true
			break
		}
	}
	rUnlock()

	if !folderFound {
		http.Error(w, `{"error":"Folder not found"}`, http.StatusNotFound)
		return
	}
	if len(folderDocs) == 0 {
		http.Error(w, `{"error":"資料夾內尚無可發佈的文件，請先建立文件後再試"}`, http.StatusBadRequest)
		return
	}

	siteDir := filepath.Join(h.DataDir, "workspaces", wsID, "public", "sites", folderID)
	_ = os.MkdirAll(siteDir, 0755)

	allSiteDocs := make([]model.Document, 0, len(folderDocs)+len(embeddedSubDocs))
	allSiteDocs = append(allSiteDocs, folderDocs...)
	allSiteDocs = append(allSiteDocs, embeddedSubDocs...)

	keepLocalFiles := make(map[string]bool, len(allSiteDocs)+1)
	var cfFiles []publish.DeployFile

	// 產生微站所有頂層與內嵌子頁 HTML（均附帶完整側欄導覽，子頁以縮排標示）
	for _, doc := range allSiteDocs {
		fileName := doc.ID + ".html"
		pageHTML := RenderSitePageHTML(folderName, doc, allSiteDocs)
		_ = storage.WriteFileAtomic(filepath.Join(siteDir, fileName), []byte(pageHTML))
		keepLocalFiles[fileName] = true
		cfFiles = append(cfFiles, publish.DeployFile{
			Path:    fileName,
			Content: []byte(pageHTML),
		})
	}

	// 產生首頁 index.html
	indexHTML := RenderSitePageHTML(folderName, folderDocs[0], allSiteDocs)
	_ = storage.WriteFileAtomic(filepath.Join(siteDir, "index.html"), []byte(indexHTML))
	keepLocalFiles["index.html"] = true
	cfFiles = append(cfFiles, publish.DeployFile{
		Path:    "index.html",
		Content: []byte(indexHTML),
	})

	// 清理本地舊微站殘留的 .html 檔案（防止已刪除或移出資料夾的頁面繼續於公網留存）
	if existingEntries, err := os.ReadDir(siteDir); err == nil {
		for _, entry := range existingEntries {
			if entry.IsDir() {
				continue
			}
			name := entry.Name()
			if strings.HasSuffix(strings.ToLower(name), ".html") && !keepLocalFiles[name] {
				_ = storage.DeleteFile(filepath.Join(siteDir, name))
			}
		}
	}

	siteURL := fmt.Sprintf("/public/%s/sites/%s/index.html", wsID, folderID)
	deployedToR2 := false
	var deployErr string

	if h.R2Publisher != nil {
		r2Ctx, r2Cancel := newR2SyncContext()
		defer r2Cancel()

		// R2 微站前綴加入工作區隔離，避免跨工作區同名 folderID 互蓋
		sitePrefix := fmt.Sprintf("sites/%s/%s", publish.SanitizeSlug(wsID), publish.SanitizeSlug(folderID))
		r2URL, err := h.R2Publisher.PublishFiles(r2Ctx, cfFiles, sitePrefix)
		if err == nil {
			siteURL = r2URL
			deployedToR2 = true
			keepR2Keys := make(map[string]bool, len(cfFiles))
			for _, f := range cfFiles {
				keepR2Keys[sitePrefix+"/"+strings.TrimPrefix(f.Path, "/")] = true
			}
			logR2SyncErr("CleanupStaleSiteKeys", wsID, sitePrefix, h.R2Publisher.CleanupStaleKeys(r2Ctx, sitePrefix, keepR2Keys))
		} else {
			deployErr = err.Error()
			logR2SyncErr("PublishFiles", wsID, sitePrefix, err)
		}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"siteUrl":              siteURL,
			"pageCount":            len(folderDocs),
			"subPageCount":         len(embeddedSubDocs),
			"totalPageCount":       len(allSiteDocs),
			"deployedToCloudflare": deployedToR2,
			"deployError":          deployErr,
		},
	})
}

// PublicHTMLRenderVersion 標示靜態公開頁渲染模板版本；當渲染引擎升級時，啟動對帳會自動重渲染並更新舊版公開頁
const PublicHTMLRenderVersion = "nraft-render-v2"

const publishSharedBlockStyles = `
    h1 { font-size: 2.2rem; margin-bottom: 24px; border-bottom: 2px solid #f1f5f9; padding-bottom: 12px; }
    h2 { font-size: 1.6rem; margin: 28px 0 14px; }
    h3 { font-size: 1.3rem; margin: 22px 0 12px; }
    h4 { font-size: 1.12rem; margin: 18px 0 10px; }
    p { margin-bottom: 14px; font-size: 1.05rem; white-space: pre-wrap; word-break: break-word; }
    pre { background: #0f172a; color: #f8fafc; padding: 16px; border-radius: 8px; overflow-x: auto; margin: 16px 0; }
    code.inline-code { background: #f1f5f9; color: #be123c; padding: 0.12em 0.42em; border-radius: 4px; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 0.9em; }
    a.inline-link { color: #2563eb; text-decoration: underline; text-underline-offset: 2px; word-break: break-all; }
    .mention-chip { display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 999px; background: #eef2ff; color: #3730a3; font-size: 0.9em; font-weight: 500; }
    blockquote { border-left: 4px solid #4f46e5; margin: 16px 0; padding: 4px 0 4px 16px; color: #64748b; font-style: italic; white-space: pre-wrap; }
    .doc-cover { width: 100%%; max-height: 280px; object-fit: cover; border-radius: 12px; margin-bottom: 24px; display: block; }
    .todo-item { display: flex; align-items: flex-start; gap: 8px; margin-bottom: 8px; }
    .todo-item input[type="checkbox"] { margin-top: 6px; flex-shrink: 0; }
    .todo-canceled { text-decoration: line-through; color: #94a3b8; }
    .list-item-ordered, .list-item-bullet { display: flex; align-items: flex-start; gap: 8px; margin-bottom: 6px; }
    .divider { border: 0; border-top: 1px solid #e2e8f0; margin: 24px 0; }
    .divider-dotted { border-top: 2px dotted #cbd5e1; }
    .divider-thick { border-top: 2px solid #334155; }
    .divider-dots { display: flex; align-items: center; justify-content: center; gap: 10px; margin: 24px 0; }
    .divider-dots span { width: 5px; height: 5px; border-radius: 999px; background: #94a3b8; display: inline-block; }
    .divider-wave { margin: 24px 0; color: #94a3b8; display: flex; justify-content: center; }
    .divider-wave svg { width: 140px; height: 10px; }
    .page-break { display: flex; align-items: center; gap: 12px; margin: 30px 0; color: #94a3b8; font-size: 0.78rem; }
    .page-break::before, .page-break::after { content: ""; flex: 1; border-top: 1px dashed #cbd5e1; }
    .page-break span { padding: 2px 10px; border-radius: 999px; background: #f8fafc; border: 1px solid #e2e8f0; }
    .table-wrap { width: 100%%; overflow-x: auto; margin: 18px 0; border: 1px solid #e2e8f0; border-radius: 10px; background: #ffffff; }
    .table-title { font-weight: 600; font-size: 0.95rem; color: #0f172a; padding: 10px 14px; border-bottom: 1px solid #e2e8f0; background: #f8fafc; }
    .doc-table { width: 100%%; border-collapse: collapse; font-size: 0.94rem; }
    .doc-table th, .doc-table td { border-bottom: 1px solid #e2e8f0; border-right: 1px solid #e2e8f0; padding: 9px 12px; text-align: left; vertical-align: top; word-break: break-word; white-space: pre-wrap; }
    .doc-table th:last-child, .doc-table td:last-child { border-right: 0; }
    .doc-table tbody tr:last-child td { border-bottom: 0; }
    .doc-table thead th { background: #f8fafc; font-weight: 600; color: #0f172a; }
    .doc-table tbody tr:nth-child(even) { background: #fcfdff; }
    .doc-image-figure { margin: 20px auto; text-align: center; }
    .doc-image-figure--auto { max-width: 760px; }
    .doc-image-figure--large { width: 100%%; max-width: 100%%; }
    .doc-image-figure img { max-width: 100%%; height: auto; border-radius: 10px; display: block; margin: 0 auto; box-shadow: 0 1px 4px rgba(15, 23, 42, 0.08); }
    .doc-image-figure--fill img { width: 100%%; object-fit: cover; }
    .doc-image-figure figcaption { margin-top: 8px; font-size: 0.84rem; color: #64748b; }
    .callout { display: flex; align-items: flex-start; gap: 12px; padding: 14px 16px; border-radius: 10px; margin: 16px 0; border: 1px solid rgba(15, 23, 42, 0.08); }
    .callout-sky { background: #f0f9ff; }
    .callout-emerald { background: #ecfdf5; }
    .callout-lavender { background: #f5f3ff; }
    .callout-rose { background: #fff1f2; }
    .callout-amber { background: #fffbeb; }
    .callout-gray { background: #f8fafc; }
    .callout-icon { font-size: 1.2rem; line-height: 1.4; flex-shrink: 0; }
    .callout-body { flex: 1; min-width: 0; white-space: pre-wrap; word-break: break-word; }
    .toggle-block { margin: 10px 0; padding: 8px 12px; border: 1px solid #e2e8f0; border-radius: 8px; background: #f8fafc; }
    .toggle-block summary { cursor: pointer; font-weight: 500; color: #0f172a; }
    .math-block { margin: 16px 0; padding: 14px 16px; border: 1px solid #e2e8f0; border-radius: 8px; background: #f8fafc; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; overflow-x: auto; display: flex; align-items: center; gap: 10px; }
    .math-badge, .mermaid-badge { display: inline-block; padding: 2px 7px; border-radius: 999px; background: #eef2ff; color: #4338ca; font-size: 0.74rem; font-weight: 600; flex-shrink: 0; }
    .mermaid-block { margin: 16px 0; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden; background: #f8fafc; }
    .mermaid-block .mermaid-header { padding: 8px 12px; border-bottom: 1px solid #e2e8f0; background: #ffffff; }
    .mermaid-block pre { margin: 0; border-radius: 0; }
    .whiteboard-card { margin: 16px 0; padding: 14px 16px; border: 1px solid #e2e8f0; border-radius: 10px; background: #f8fafc; color: #334155; }
    .attachment-card { display: inline-flex; align-items: center; gap: 10px; margin: 12px 0; padding: 10px 14px; border: 1px solid #e2e8f0; border-radius: 10px; background: #f8fafc; color: #0f172a; text-decoration: none; }
    .attachment-size { font-size: 0.82rem; color: #64748b; }
    .block-dec-focus { border-left: 3px solid #6366f1; padding-left: 12px; }
    .block-dec-block { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 14px; }
    .block-level-emphasis { font-size: 1.18rem; font-weight: 500; }
    .block-level-caption { font-size: 0.88rem; color: #64748b; }
    @media print { .page-break { break-after: page; page-break-after: always; visibility: hidden; height: 0; margin: 0; padding: 0; } }
`

func renderDocCoverHTML(doc model.Document) string {
	cover := strings.TrimSpace(doc.CoverImage)
	if cover == "" {
		cover = strings.TrimSpace(doc.CoverURL)
	}
	if !isSafePublishMediaURL(cover) {
		return ""
	}
	return fmt.Sprintf(`<img class="doc-cover" src="%s" alt="%s"/>`+"\n", html.EscapeString(cover), html.EscapeString(doc.Title))
}

// RenderSingleHTML 將 Document 渲染為獨立 HTML 字串（無左右側邊欄與麵包屑，預設佔滿寬度）
func RenderSingleHTML(doc model.Document) string {
	labels := computeOrderedListLabels(doc.Blocks)
	var body strings.Builder
	for i, blk := range doc.Blocks {
		body.WriteString(renderBlockWithContext(blk, labels[i], doc.DividerStyle))
	}
	coverHTML := renderDocCoverHTML(doc)

	return fmt.Sprintf(`<!DOCTYPE html>
<html lang="zh-TW">
<head>
  <meta charset="UTF-8">
  <title>%s - Nraft.do</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="nraft-render-version" content="%s">
  <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/github.min.css">
  <style>
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", sans-serif; width: 100%%; max-width: 100%%; margin: 0; padding: 32px 48px; line-height: 1.75; color: #1e293b; background: #ffffff; }
    article { width: 100%%; max-width: 100%%; background: #ffffff; padding: 0; }%s
    @media (max-width: 768px) { body { padding: 20px 16px; } }
  </style>
</head>
<body>
  <article>
    %s<h1>%s</h1>
    <div>%s</div>
  </article>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/highlight.min.js"></script>
  <script>hljs.highlightAll();</script>
</body>
</html>`, html.EscapeString(doc.Title), PublicHTMLRenderVersion, publishSharedBlockStyles, coverHTML, html.EscapeString(doc.Title), body.String())
}

// RenderSitePageHTML 將 Document 渲染為多頁微站 HTML 字串，確實運用 allDocs 產生完整側欄頁面導覽列
func RenderSitePageHTML(siteName string, currentDoc model.Document, allDocs []model.Document) string {
	labels := computeOrderedListLabels(currentDoc.Blocks)
	var body strings.Builder
	for i, blk := range currentDoc.Blocks {
		body.WriteString(renderBlockWithContext(blk, labels[i], currentDoc.DividerStyle))
	}
	coverHTML := renderDocCoverHTML(currentDoc)

	var navItems strings.Builder
	for _, navDoc := range allDocs {
		if strings.Contains(navDoc.ID, ":") || !isSafeDocID(navDoc.ID) {
			continue
		}
		navTitle := strings.TrimSpace(navDoc.Title)
		if navTitle == "" {
			navTitle = "未命名文件"
		}
		activeClass := ""
		ariaCurrent := ""
		if navDoc.IsSubDoc {
			activeClass += " nav-sub"
		}
		if navDoc.ID == currentDoc.ID {
			activeClass += " active"
			ariaCurrent = ` aria-current="page"`
		}
		navItems.WriteString(fmt.Sprintf(
			`      <li><a class="nav-link%s" href="%s.html"%s>%s</a></li>`+"\n",
			activeClass,
			html.EscapeString(navDoc.ID),
			ariaCurrent,
			html.EscapeString(navTitle),
		))
	}

	return fmt.Sprintf(`<!DOCTYPE html>
<html lang="zh-TW">
<head>
  <meta charset="UTF-8">
  <title>%s | %s - Nraft.do</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="nraft-render-version" content="%s">
  <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/github.min.css">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; width: 100%%; max-width: 100%%; min-height: 100vh; color: #1e293b; background: #ffffff; display: flex; }
    .site-sidebar { width: 260px; flex-shrink: 0; border-right: 1px solid #e2e8f0; background: #f8fafc; padding: 24px 16px; position: sticky; top: 0; height: 100vh; overflow-y: auto; }
    .site-brand { font-size: 1.05rem; font-weight: 700; color: #0f172a; margin-bottom: 16px; padding: 0 8px; }
    .site-nav ul { list-style: none; display: flex; flex-direction: column; gap: 4px; }
    .nav-link { display: block; padding: 8px 10px; border-radius: 6px; color: #475569; text-decoration: none; font-size: 0.94rem; transition: background 0.15s; }
    .nav-link.nav-sub { padding-left: 22px; font-size: 0.88rem; color: #64748b; }
    .nav-link:hover { background: #e2e8f0; color: #0f172a; }
    .nav-link.active { background: #eef2ff; color: #4338ca; font-weight: 600; }
    main { flex: 1; min-width: 0; padding: 32px 48px; margin: 0; line-height: 1.75; }%s
    @media (max-width: 768px) { body { flex-direction: column; } .site-sidebar { width: 100%%; height: auto; position: static; border-right: 0; border-bottom: 1px solid #e2e8f0; } main { padding: 20px 16px; } }
  </style>
</head>
<body>
  <aside class="site-sidebar">
    <div class="site-brand">%s</div>
    <nav class="site-nav" aria-label="站點導覽">
      <ul>
%s      </ul>
    </nav>
  </aside>
  <main>
    %s<h1>%s</h1>
    <article>%s</article>
  </main>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/highlight.min.js"></script>
  <script>hljs.highlightAll();</script>
</body>
</html>`, html.EscapeString(currentDoc.Title), html.EscapeString(siteName), PublicHTMLRenderVersion, publishSharedBlockStyles, html.EscapeString(siteName), navItems.String(), coverHTML, html.EscapeString(currentDoc.Title), body.String())
}

func extractBlockIntMeta(meta map[string]interface{}, key string) (int, bool) {
	if meta == nil {
		return 0, false
	}
	raw, ok := meta[key]
	if !ok {
		return 0, false
	}
	switch v := raw.(type) {
	case float64:
		return int(v), true
	case int:
		return v, true
	case int64:
		return int(v), true
	case int32:
		return int(v), true
	default:
		return 0, false
	}
}

type orderedListStackEntry struct {
	indent int
	index  int
}

// computeOrderedListLabels 計算文件各有序清單區塊的多層階層顯示標籤（如 1., 2., 2.1, 2.2）
func computeOrderedListLabels(blocks []model.Block) map[int]string {
	labels := make(map[int]string)
	var stack []orderedListStackEntry

	for i, blk := range blocks {
		curIndent, _ := extractBlockIntMeta(blk.Meta, "indent")
		if curIndent < 0 {
			curIndent = 0
		}

		ordered, _ := blk.Meta["ordered"].(bool)
		if blk.Type != "list" || !ordered {
			for len(stack) > 0 && stack[len(stack)-1].indent >= curIndent {
				stack = stack[:len(stack)-1]
			}
			continue
		}

		for len(stack) > 0 && stack[len(stack)-1].indent > curIndent {
			stack = stack[:len(stack)-1]
		}

		if len(stack) > 0 && stack[len(stack)-1].indent == curIndent {
			stack[len(stack)-1].index++
		} else {
			startIndex := 1
			if len(stack) == 0 {
				if rawStart, ok := extractBlockIntMeta(blk.Meta, "orderIndex"); ok && rawStart > 1 {
					startIndex = rawStart
				}
			}
			stack = append(stack, orderedListStackEntry{indent: curIndent, index: startIndex})
		}

		parts := make([]string, len(stack))
		for k, entry := range stack {
			parts[k] = fmt.Sprintf("%d", entry.index)
		}
		if len(parts) == 1 {
			labels[i] = parts[0] + "."
		} else {
			labels[i] = strings.Join(parts, ".")
		}
	}

	return labels
}

func renderBlock(blk model.Block) string {
	return renderBlockWithContext(blk, "", "")
}

func renderBlockWithLabel(blk model.Block, orderedLabel string) string {
	return renderBlockWithContext(blk, orderedLabel, "")
}

var (
	reInlineCode             = regexp.MustCompile("`([^`\\n]+)`")
	reInlineMentionDoc       = regexp.MustCompile(`@\[([^\[\]\n\x00]*)\]\(([a-zA-Z0-9_\-]+)\)`)
	reInlineBracketDoc       = regexp.MustCompile(`\[\[([^\[\]\n|\x00]*)\|([a-zA-Z0-9_\-]+)\]\]`)
	reInlineDateChip         = regexp.MustCompile(`@\{date:([^|}\s\x00]+)(?:\|([^}\x00]+))?\}`)
	reInlineMemberChip       = regexp.MustCompile(`@\{member:([^|}\x00]+)(?:\|([^}\x00]+))?\}`)
	reInlineCommentChip      = regexp.MustCompile(`@\{cmt:[a-zA-Z0-9_-]+\|([^}]+)\}`)
	reInlinePlaceholder      = regexp.MustCompile("\x00PH_([0-9]+)\x00")
	reInlineLink             = regexp.MustCompile(`\[([^\[\]\n]+)\]\(([^\s\)\n]+)\)`)
	reInlineHighlightTyped   = regexp.MustCompile(`(?s)==\[hl:([a-z-]+)\](.+?)==`)
	reInlineHighlightDefault = regexp.MustCompile(`(?s)==(.+?)==`)
	reInlineTextColor        = regexp.MustCompile(`(?s)\[c:(#[0-9a-fA-F]{3,6})\](.+?)\[/c\]`)
	reInlineUnderline        = regexp.MustCompile(`(?s)\[u\](.+?)\[/u\]`)
	reInlineBold             = regexp.MustCompile(`(?s)\*\*(.+?)\*\*`)
	reInlineStrike           = regexp.MustCompile(`(?s)~~(.+?)~~`)
	reInlineItalic           = regexp.MustCompile(`\*([^\s*\n](?:[^*\n]*[^\s*\n])?)\*`)
	reSafeDataImageURL       = regexp.MustCompile(`(?i)^data:image/(?:png|jpe?g|gif|webp|avif|bmp|ico|x-icon);base64,[A-Za-z0-9+/=\s]+$`)
	reSafeHexColor           = regexp.MustCompile(`^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$`)
	publishHighlightStyles   = map[string]string{
		"yellow":       "background:#fef08a;color:#18181b;",
		"green":        "background:#d9f99d;color:#18181b;",
		"mint":         "background:#bbf7d0;color:#18181b;",
		"cyan":         "background:#a5f3fc;color:#18181b;",
		"blue":         "background:#bfdbfe;color:#18181b;",
		"lavender":     "background:#ede9fe;color:#4c1d95;",
		"purple":       "background:#e9d5ff;color:#18181b;",
		"pink":         "background:#fbcfe8;color:#18181b;",
		"rose":         "background:#fecdd3;color:#18181b;",
		"gradient":     "background:linear-gradient(90deg,#fef08a 0%,#bbf7d0 50%,#bfdbfe 100%);color:#18181b;",
		"vivid-blue":   "background:#2563eb;color:#ffffff;",
		"vivid-purple": "background:#7c3aed;color:#ffffff;",
		"vivid-green":  "background:#16a34a;color:#ffffff;",
		"vivid-orange": "background:#ea580c;color:#ffffff;",
		"vivid-pink":   "background:#db2777;color:#ffffff;",
		"vivid-red":    "background:#dc2626;color:#ffffff;",
		"vivid-amber":  "background:#d97706;color:#ffffff;",
	}
	validCalloutBgSet = map[string]bool{
		"sky":      true,
		"emerald":  true,
		"lavender": true,
		"rose":     true,
		"amber":    true,
		"gray":     true,
	}
)

func hasControlOrUnsafeURLChar(s string) bool {
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c <= 0x1f || c == 0x7f || c == '"' || c == '\'' || c == '<' || c == '>' {
			return true
		}
	}
	return false
}

// isSafePublishMediaURL 驗證靜態公開頁允許嵌入的圖片 URL（僅允許 http/https 與安全點陣 data:image/...;base64,）
func isSafePublishMediaURL(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || hasControlOrUnsafeURLChar(trimmed) {
		return false
	}
	if reSafeDataImageURL.MatchString(trimmed) {
		return true
	}
	if strings.ContainsAny(trimmed, " \t\r\n") {
		return false
	}
	lower := strings.ToLower(trimmed)
	return strings.HasPrefix(lower, "https://") || strings.HasPrefix(lower, "http://")
}

// isSafePublishHrefURL 驗證靜態公開頁允許的超連結協議（僅允許 https://、http://、mailto:、# 錨點）
func isSafePublishHrefURL(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || hasControlOrUnsafeURLChar(trimmed) || strings.ContainsAny(trimmed, " \t\r\n") {
		return false
	}
	lower := strings.ToLower(trimmed)
	if strings.HasPrefix(lower, "https://") || strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "mailto:") {
		return true
	}
	return strings.HasPrefix(trimmed, "#")
}

func sanitizeCSSHexColor(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if reSafeHexColor.MatchString(trimmed) {
		return strings.ToLower(trimmed)
	}
	return ""
}

func renderEscapedInlineStyles(escaped string) string {
	if escaped == "" {
		return ""
	}
	var protected []string
	stash := func(fragment string) string {
		idx := len(protected)
		protected = append(protected, fragment)
		return fmt.Sprintf("\x00PH_%d\x00", idx)
	}

	out := strings.ReplaceAll(escaped, "\x00", "")

	// 1. 優先保護行內代碼，避免內部的 **、*、~~、== 或 URL 被誤解析
	out = reInlineCode.ReplaceAllStringFunc(out, func(m string) string {
		sub := reInlineCode.FindStringSubmatch(m)
		if len(sub) != 2 {
			return m
		}
		return stash(fmt.Sprintf(`<code class="inline-code">%s</code>`, sub[1]))
	})

	// 2. 保護雙向連結、日期晶片與成員晶片，並剝除評論外殼保留可格式化內文
	out = reInlineMentionDoc.ReplaceAllStringFunc(out, func(m string) string {
		sub := reInlineMentionDoc.FindStringSubmatch(m)
		if len(sub) != 3 {
			return m
		}
		return stash(fmt.Sprintf(`<span class="mention-chip">@%s</span>`, sub[1]))
	})
	out = reInlineBracketDoc.ReplaceAllStringFunc(out, func(m string) string {
		sub := reInlineBracketDoc.FindStringSubmatch(m)
		if len(sub) != 3 {
			return m
		}
		return stash(fmt.Sprintf(`<span class="mention-chip">%s</span>`, sub[1]))
	})
	out = reInlineDateChip.ReplaceAllStringFunc(out, func(m string) string {
		sub := reInlineDateChip.FindStringSubmatch(m)
		if len(sub) < 2 {
			return m
		}
		label := sub[1]
		if len(sub) >= 3 && sub[2] != "" {
			label = sub[2]
		}
		return stash(fmt.Sprintf(`<span class="mention-chip">📅 %s</span>`, label))
	})
	out = reInlineMemberChip.ReplaceAllStringFunc(out, func(m string) string {
		sub := reInlineMemberChip.FindStringSubmatch(m)
		if len(sub) < 2 {
			return m
		}
		label := sub[1]
		if len(sub) >= 3 && sub[2] != "" {
			label = sub[2]
		}
		return stash(fmt.Sprintf(`<span class="mention-chip">@%s</span>`, label))
	})
	out = reInlineCommentChip.ReplaceAllString(out, `$1`)

	// 3. 安全 Markdown 超連結 [text](url)（嚴格協議白名單，僅保護開關標籤保留文字內行內格式）
	out = reInlineLink.ReplaceAllStringFunc(out, func(m string) string {
		sub := reInlineLink.FindStringSubmatch(m)
		if len(sub) != 3 {
			return m
		}
		rawURL := strings.ReplaceAll(sub[2], "&amp;", "&")
		if !isSafePublishHrefURL(rawURL) {
			return m
		}
		safeHref := html.EscapeString(rawURL)
		return stash(fmt.Sprintf(`<a class="inline-link" href="%s" target="_blank" rel="noopener noreferrer">`, safeHref)) + sub[1] + stash(`</a>`)
	})

	// 4. 螢光標示、行內文字顏色與底線（維持既有輸出格式完全向下相容）
	out = reInlineHighlightTyped.ReplaceAllStringFunc(out, func(m string) string {
		sub := reInlineHighlightTyped.FindStringSubmatch(m)
		if len(sub) != 3 {
			return m
		}
		st, ok := publishHighlightStyles[sub[1]]
		if !ok {
			st = publishHighlightStyles["yellow"]
		}
		return fmt.Sprintf(`<mark style="%spadding:0.06em 0.22em;border-radius:3px;">%s</mark>`, st, sub[2])
	})
	out = reInlineHighlightDefault.ReplaceAllString(out, `<mark style="background:#fef08a;color:#18181b;padding:0.06em 0.22em;border-radius:3px;">$1</mark>`)
	for i := 0; i < 4 && strings.Contains(out, "[c:#"); i++ {
		next := reInlineTextColor.ReplaceAllString(out, `<span style="color:$1;">$2</span>`)
		if next == out {
			break
		}
		out = next
	}
	for i := 0; i < 4 && strings.Contains(out, "[u]"); i++ {
		next := reInlineUnderline.ReplaceAllString(out, `<u>$1</u>`)
		if next == out {
			break
		}
		out = next
	}

	// 5. 常用行內 Markdown（先粗體再斜體，避免 ** 衝突）
	out = reInlineBold.ReplaceAllString(out, `<strong>$1</strong>`)
	out = reInlineStrike.ReplaceAllString(out, `<del>$1</del>`)
	out = reInlineItalic.ReplaceAllString(out, `<em>$1</em>`)

	// 6. 單趟正規式還原受保護片段（絕不重掃已替換內容，徹底防範佔位符指數級展開 DoS）
	if len(protected) > 0 {
		out = reInlinePlaceholder.ReplaceAllStringFunc(out, func(m string) string {
			idx, err := strconv.Atoi(m[4 : len(m)-1])
			if err != nil || idx < 0 || idx >= len(protected) {
				return m
			}
			return protected[idx]
		})
	}
	return out
}

// sanitizeCodeLanguage 僅允許純 ASCII 英數字、連字號與底線的語言名稱，徹底阻斷屬性跳脫與 Stored XSS
func sanitizeCodeLanguage(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > 32 {
		return ""
	}
	for i := 0; i < len(trimmed); i++ {
		c := trimmed[i]
		isAlphaNum := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
		if !isAlphaNum && c != '-' && c != '_' {
			return ""
		}
	}
	return html.EscapeString(trimmed)
}

func extractMetaString(meta map[string]interface{}, key string) string {
	if meta == nil {
		return ""
	}
	if s, ok := meta[key].(string); ok {
		return s
	}
	return ""
}

func extractMetaBool(meta map[string]interface{}, key string) bool {
	if meta == nil {
		return false
	}
	b, _ := meta[key].(bool)
	return b
}

func extractStringSlice(raw interface{}) []string {
	switch arr := raw.(type) {
	case []string:
		out := make([]string, len(arr))
		copy(out, arr)
		return out
	case []interface{}:
		out := make([]string, len(arr))
		for i, item := range arr {
			if item == nil {
				out[i] = ""
			} else if s, ok := item.(string); ok {
				out[i] = s
			} else {
				out[i] = fmt.Sprintf("%v", item)
			}
		}
		return out
	default:
		return nil
	}
}

func extractStringMatrix(raw interface{}) [][]string {
	switch rows := raw.(type) {
	case [][]string:
		out := make([][]string, len(rows))
		for i, r := range rows {
			cp := make([]string, len(r))
			copy(cp, r)
			out[i] = cp
		}
		return out
	case []interface{}:
		out := make([][]string, 0, len(rows))
		for _, r := range rows {
			out = append(out, extractStringSlice(r))
		}
		return out
	default:
		return nil
	}
}

// extractTableGrid 解析表格區塊（同時相容前端新版 tableHeaders/tableRows 與舊版 tableData）
func extractTableGrid(meta map[string]interface{}) (headers []string, rows [][]string) {
	if meta == nil {
		return nil, nil
	}
	rawHeaders := extractStringSlice(meta["tableHeaders"])
	rawRows := extractStringMatrix(meta["tableRows"])

	if len(rawHeaders) == 0 && len(rawRows) == 0 {
		if tableData := extractStringMatrix(meta["tableData"]); len(tableData) > 0 {
			rawHeaders = tableData[0]
			if len(tableData) > 1 {
				rawRows = tableData[1:]
			}
		}
	}

	colCount := len(rawHeaders)
	for _, r := range rawRows {
		if len(r) > colCount {
			colCount = len(r)
		}
	}
	if colCount == 0 {
		return nil, nil
	}

	headers = make([]string, colCount)
	for i := 0; i < colCount; i++ {
		if i < len(rawHeaders) && strings.TrimSpace(rawHeaders[i]) != "" {
			headers[i] = rawHeaders[i]
		} else {
			headers[i] = fmt.Sprintf("欄 %d", i+1)
		}
	}

	rows = make([][]string, len(rawRows))
	for ri, r := range rawRows {
		row := make([]string, colCount)
		for ci := 0; ci < colCount && ci < len(r); ci++ {
			row[ci] = r[ci]
		}
		rows[ri] = row
	}
	return headers, rows
}

func formatPublishFileSize(raw interface{}) string {
	switch v := raw.(type) {
	case string:
		return strings.TrimSpace(v)
	case float64:
		return formatBytesHuman(int64(v))
	case int:
		return formatBytesHuman(int64(v))
	case int64:
		return formatBytesHuman(v)
	default:
		return ""
	}
}

func formatBytesHuman(bytes int64) string {
	if bytes <= 0 {
		return ""
	}
	if bytes < 1024 {
		return fmt.Sprintf("%d B", bytes)
	}
	if bytes < 1024*1024 {
		return fmt.Sprintf("%.1f KB", float64(bytes)/1024.0)
	}
	return fmt.Sprintf("%.1f MB", float64(bytes)/(1024.0*1024.0))
}

// buildTextBlockAttrs 為一般文字型區塊組裝可選的 class 與 style 屬性；無附加樣式時回傳空字串維持簡潔 HTML
func buildTextBlockAttrs(meta map[string]interface{}) string {
	if meta == nil {
		return ""
	}
	var classes []string
	var styles []string

	switch extractMetaString(meta, "decoration") {
	case "focus":
		classes = append(classes, "block-dec-focus")
	case "block":
		classes = append(classes, "block-dec-block")
	}
	switch extractMetaString(meta, "contentLevel") {
	case "emphasis":
		classes = append(classes, "block-level-emphasis")
	case "caption":
		classes = append(classes, "block-level-caption")
	}
	switch extractMetaString(meta, "align") {
	case "center":
		styles = append(styles, "text-align:center;")
	case "right":
		styles = append(styles, "text-align:right;")
	case "justify":
		styles = append(styles, "text-align:justify;")
	}
	if c := sanitizeCSSHexColor(extractMetaString(meta, "color")); c != "" {
		styles = append(styles, fmt.Sprintf("color:%s;", c))
	}
	if bg := sanitizeCSSHexColor(extractMetaString(meta, "bgColor")); bg != "" {
		styles = append(styles, fmt.Sprintf("background-color:%s;padding:6px 10px;border-radius:6px;", bg))
	}
	if extractMetaBool(meta, "bold") {
		styles = append(styles, "font-weight:700;")
	}
	if extractMetaBool(meta, "italic") {
		styles = append(styles, "font-style:italic;")
	}
	if extractMetaBool(meta, "strike") {
		styles = append(styles, "text-decoration:line-through;")
	}
	if indent, ok := extractBlockIntMeta(meta, "indent"); ok && indent > 0 {
		styles = append(styles, fmt.Sprintf("padding-left:%dpx;", indent*24))
	}

	var attr strings.Builder
	if len(classes) > 0 {
		attr.WriteString(fmt.Sprintf(` class="%s"`, strings.Join(classes, " ")))
	}
	if len(styles) > 0 {
		attr.WriteString(fmt.Sprintf(` style="%s"`, strings.Join(styles, "")))
	}
	return attr.String()
}

func renderBlockWithContext(blk model.Block, orderedLabel string, docDividerStyle string) string {
	rawEscaped := html.EscapeString(blk.Content)
	content := rawEscaped
	if blk.Type != "code" && blk.Type != "math" && blk.Type != "mermaid" && blk.Type != "image" {
		content = renderEscapedInlineStyles(rawEscaped)
	}
	switch blk.Type {
	case "heading":
		level := 2
		switch l := blk.Meta["level"].(type) {
		case float64:
			if l >= 1 && l <= 6 {
				level = int(l)
			}
		case int:
			if l >= 1 && l <= 6 {
				level = l
			}
		case int64:
			if l >= 1 && l <= 6 {
				level = int(l)
			}
		case int32:
			if l >= 1 && l <= 6 {
				level = int(l)
			}
		}
		attrs := buildTextBlockAttrs(blk.Meta)
		return fmt.Sprintf("<h%d%s>%s</h%d>\n", level, attrs, content, level)
	case "paragraph":
		attrs := buildTextBlockAttrs(blk.Meta)
		return fmt.Sprintf("<p%s>%s</p>\n", attrs, content)
	case "code":
		lang, _ := blk.Meta["language"].(string)
		safeLang := sanitizeCodeLanguage(lang)
		return fmt.Sprintf("<pre><code class=\"language-%s\">%s</code></pre>\n", safeLang, content)
	case "quote":
		attrs := buildTextBlockAttrs(blk.Meta)
		return fmt.Sprintf("<blockquote%s>%s</blockquote>\n", attrs, content)
	case "todo":
		checked := extractMetaBool(blk.Meta, "checked")
		canceled := extractMetaBool(blk.Meta, "canceled") || extractMetaString(blk.Meta, "taskStatus") == "canceled"
		state := ""
		if checked {
			state = "checked"
		}
		textClass := ""
		if canceled {
			textClass = ` class="todo-canceled"`
		}
		subID := strings.TrimSpace(extractMetaString(blk.Meta, "subDocId"))
		if subID != "" && !strings.Contains(subID, ":") && isSafeDocID(subID) {
			excerptHTML := ""
			if ex := strings.TrimSpace(extractMetaString(blk.Meta, "cardExcerpt")); ex != "" && !isPlaceholderCardExcerpt(ex) {
				excerptHTML = fmt.Sprintf(`<div class="todo-item-excerpt" style="font-size:0.85em;color:#64748b;margin-top:2px;">%s</div>`, html.EscapeString(ex))
			}
			href := html.EscapeString(subID + ".html")
			return fmt.Sprintf("<div class=\"todo-item todo-item--detail\"><input type=\"checkbox\" %s disabled/> <div><a href=\"%s\"%s>%s</a>%s</div></div>\n", state, href, textClass, content, excerptHTML)
		}
		return fmt.Sprintf("<div class=\"todo-item\"><input type=\"checkbox\" %s disabled/> <span%s>%s</span></div>\n", state, textClass, content)
	case "list":
		ordered := extractMetaBool(blk.Meta, "ordered")

		indent, _ := extractBlockIntMeta(blk.Meta, "indent")
		if indent < 0 {
			indent = 0
		}

		style := ""
		if indent > 0 {
			style = fmt.Sprintf("padding-left: %dpx;", indent*24)
		}

		if ordered {
			if orderedLabel != "" {
				return fmt.Sprintf("<div class=\"list-item-ordered\" style=\"%s\"><span>%s</span> <span>%s</span></div>\n", style, html.EscapeString(orderedLabel), content)
			}
			orderIdx, _ := extractBlockIntMeta(blk.Meta, "orderIndex")
			if orderIdx < 1 {
				orderIdx = 1
			}
			return fmt.Sprintf("<div class=\"list-item-ordered\" style=\"%s\"><span>%d.</span> <span>%s</span></div>\n", style, orderIdx, content)
		}

		return fmt.Sprintf("<div class=\"list-item-bullet\" style=\"%s\"><span>•</span> <span>%s</span></div>\n", style, content)
	case "divider":
		variant := strings.TrimSpace(extractMetaString(blk.Meta, "dividerVariant"))
		if variant == "" {
			switch strings.TrimSpace(docDividerStyle) {
			case "pattern":
				variant = "dots"
			case "wave":
				variant = "wave"
			default:
				variant = "thin"
			}
		}
		switch variant {
		case "dots":
			return `<div class="divider-dots" role="separator" aria-label="分隔線"><span></span><span></span><span></span></div>` + "\n"
		case "dotted":
			return "<hr class=\"divider divider-dotted\"/>\n"
		case "thick":
			return "<hr class=\"divider divider-thick\"/>\n"
		case "wave":
			return `<div class="divider-wave" role="separator" aria-label="分隔線"><svg viewBox="0 0 120 8" preserveAspectRatio="none"><path d="M0,4 Q30,8 60,4 T120,4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg></div>` + "\n"
		default:
			return "<hr class=\"divider\"/>\n"
		}
	case "page_break":
		return `<div class="page-break" role="separator" aria-label="分頁符號"><span>分頁符號</span></div>` + "\n"
	case "image":
		src := strings.TrimSpace(blk.Content)
		if src == "" {
			src = strings.TrimSpace(extractMetaString(blk.Meta, "url"))
		}
		if src == "" {
			src = strings.TrimSpace(extractMetaString(blk.Meta, "fileData"))
		}
		if src == "" {
			return ""
		}
		if !isSafePublishMediaURL(src) {
			if strings.HasPrefix(src, "/api/") {
				return `<div class="attachment-card">🖼️ <span>站內私有圖片（請於 Nraft.do 主站檢視）</span></div>` + "\n"
			}
			return ""
		}
		alt := strings.TrimSpace(extractMetaString(blk.Meta, "alt"))
		if alt == "" {
			alt = "筆記圖片"
		}
		sizeClass := "doc-image-figure--auto"
		if extractMetaString(blk.Meta, "imageSize") == "large" {
			sizeClass = "doc-image-figure--large"
		}
		fitClass := "doc-image-figure--fit"
		if extractMetaString(blk.Meta, "imageFit") == "fill" {
			fitClass = "doc-image-figure--fill"
		}
		return fmt.Sprintf(
			`<figure class="doc-image-figure %s %s"><img src="%s" alt="%s" loading="lazy"/></figure>`+"\n",
			sizeClass,
			fitClass,
			html.EscapeString(src),
			html.EscapeString(alt),
		)
	case "table":
		headers, rows := extractTableGrid(blk.Meta)
		if len(headers) == 0 && len(rows) == 0 {
			if strings.TrimSpace(blk.Content) == "" {
				return ""
			}
			return fmt.Sprintf("<p>%s</p>\n", content)
		}
		var tb strings.Builder
		tb.WriteString(`<div class="table-wrap">`)
		if title := strings.TrimSpace(blk.Content); title != "" {
			tb.WriteString(fmt.Sprintf(`<div class="table-title">%s</div>`, content))
		}
		tb.WriteString(`<table class="doc-table"><thead><tr>`)
		for _, h := range headers {
			tb.WriteString(fmt.Sprintf(`<th>%s</th>`, renderEscapedInlineStyles(html.EscapeString(h))))
		}
		tb.WriteString(`</tr></thead><tbody>`)
		for _, row := range rows {
			tb.WriteString(`<tr>`)
			for _, cell := range row {
				tb.WriteString(fmt.Sprintf(`<td>%s</td>`, renderEscapedInlineStyles(html.EscapeString(cell))))
			}
			tb.WriteString(`</tr>`)
		}
		tb.WriteString(`</tbody></table></div>` + "\n")
		return tb.String()
	case "callout":
		bgKey := strings.TrimSpace(extractMetaString(blk.Meta, "calloutBg"))
		if !validCalloutBgSet[bgKey] {
			bgKey = "sky"
		}
		icon := strings.TrimSpace(extractMetaString(blk.Meta, "icon"))
		if icon == "" {
			icon = "💡"
		}
		customStyle := ""
		if customBg := sanitizeCSSHexColor(extractMetaString(blk.Meta, "customCalloutBg")); customBg != "" {
			customStyle = fmt.Sprintf(` style="background:%s;"`, customBg)
		}
		return fmt.Sprintf(
			`<div class="callout callout-%s"%s><span class="callout-icon">%s</span><div class="callout-body">%s</div></div>`+"\n",
			bgKey,
			customStyle,
			html.EscapeString(icon),
			content,
		)
	case "toggle":
		openAttr := " open"
		if extractMetaBool(blk.Meta, "collapsed") {
			openAttr = ""
		}
		return fmt.Sprintf(`<details class="toggle-block"%s><summary>%s</summary></details>`+"\n", openAttr, content)
	case "math":
		return fmt.Sprintf(`<div class="math-block"><span class="math-badge">TeX</span><code>%s</code></div>`+"\n", rawEscaped)
	case "mermaid":
		return fmt.Sprintf(`<div class="mermaid-block"><div class="mermaid-header"><span class="mermaid-badge">Mermaid 流程圖</span></div><pre><code class="language-mermaid">%s</code></pre></div>`+"\n", rawEscaped)
	case "whiteboard":
		title := strings.TrimSpace(blk.Content)
		if title == "" {
			title = "自由塗鴉白板"
		}
		preview := strings.TrimSpace(extractMetaString(blk.Meta, "previewImage"))
		if preview == "" {
			preview = strings.TrimSpace(extractMetaString(blk.Meta, "dataUrl"))
		}
		if isSafePublishMediaURL(preview) {
			return fmt.Sprintf(`<div class="whiteboard-card"><div style="font-weight:600;margin-bottom:10px;">🎨 %s</div><img src="%s" alt="%s" style="max-width:100%%;height:auto;border-radius:8px;display:block;"/></div>`+"\n", html.EscapeString(title), html.EscapeString(preview), html.EscapeString(title))
		}
		return fmt.Sprintf(`<div class="whiteboard-card">🎨 <span>%s</span></div>`+"\n", html.EscapeString(title))
	case "attachment":
		fileName := strings.TrimSpace(extractMetaString(blk.Meta, "fileName"))
		if fileName == "" {
			fileName = strings.TrimSpace(blk.Content)
		}
		if fileName == "" {
			fileName = "檔案附件"
		}
		sizeLabel := formatPublishFileSize(blk.Meta["fileSize"])
		sizeHTML := ""
		if sizeLabel != "" {
			sizeHTML = fmt.Sprintf(` <span class="attachment-size">(%s)</span>`, html.EscapeString(sizeLabel))
		}
		attURL := strings.TrimSpace(extractMetaString(blk.Meta, "url"))
		lowerAttURL := strings.ToLower(attURL)
		if isSafePublishHrefURL(attURL) && (strings.HasPrefix(lowerAttURL, "https://") || strings.HasPrefix(lowerAttURL, "http://")) {
			return fmt.Sprintf(`<a class="attachment-card" href="%s" target="_blank" rel="noopener noreferrer">📎 <span>%s</span>%s</a>`+"\n", html.EscapeString(attURL), html.EscapeString(fileName), sizeHTML)
		}
		return fmt.Sprintf(`<div class="attachment-card">📎 <span>%s</span>%s</div>`+"\n", html.EscapeString(fileName), sizeHTML)
	case "kanban":
		cols := extractKanbanColumns(blk.Meta)
		boardTitle := resolveKanbanTitle(blk)
		var kb strings.Builder
		kb.WriteString(`<div class="kanban-board" style="margin: 20px 0; padding: 16px; border: 1px solid #e2e8f0; border-radius: 12px; background: #f8fafc;">`)
		if boardTitle != "" {
			kb.WriteString(fmt.Sprintf(`<div style="font-weight: 700; font-size: 1.05rem; color: #0f172a; margin-bottom: 12px;">%s</div>`, html.EscapeString(boardTitle)))
		}
		kb.WriteString(`<div style="display: flex; gap: 12px; overflow-x: auto; align-items: flex-start;">`)
		for _, col := range cols {
			kb.WriteString(`<div style="flex: 1 0 210px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 10px;">`)
			kb.WriteString(fmt.Sprintf(`<div style="font-weight: 600; font-size: 0.9rem; color: #334155; margin-bottom: 8px; display: flex; justify-content: space-between;"><span>%s</span><span style="color: #94a3b8; font-size: 0.8rem;">%d</span></div>`, html.EscapeString(col.Title), len(col.Cards)))
			for _, card := range col.Cards {
				strikeStyle := ""
				if card.Done {
					strikeStyle = "text-decoration: line-through; color: #64748b;"
				}
				kb.WriteString(`<div style="border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px 10px; margin-bottom: 8px; background: #fcfdfe;">`)
				kb.WriteString(fmt.Sprintf(`<div style="font-weight: 500; font-size: 0.92rem; color: #0f172a; %s">%s</div>`, strikeStyle, html.EscapeString(card.Title)))
				if card.Description != "" {
					kb.WriteString(fmt.Sprintf(`<div style="font-size: 0.82rem; color: #64748b; margin-top: 4px; white-space: pre-wrap;">%s</div>`, html.EscapeString(card.Description)))
				}
				if card.Tag != "" {
					kb.WriteString(fmt.Sprintf(`<span style="display: inline-block; margin-top: 6px; padding: 2px 7px; border-radius: 999px; font-size: 0.72rem; background: #eff6ff; color: #2563eb;">%s</span>`, html.EscapeString(card.Tag)))
				}
				kb.WriteString(`</div>`)
			}
			kb.WriteString(`</div>`)
		}
		kb.WriteString(`</div></div>` + "\n")
		return kb.String()
	case "card", "page":
		title := content
		if t, ok := blk.Meta["cardTitle"].(string); ok && t != "" {
			title = html.EscapeString(t)
		}
		excerpt := ""
		if e, ok := blk.Meta["cardExcerpt"].(string); ok && e != "" {
			excerpt = html.EscapeString(e)
		}
		subID := ""
		if s, ok := blk.Meta["subDocId"].(string); ok {
			subID = strings.TrimSpace(s)
		}
		// 僅在 subDocId 嚴格通過 isSafeDocID 且不含協議前綴時才輸出 href，徹底阻斷 javascript: Stored XSS
		titleHTML := fmt.Sprintf(`<span style="font-weight: 600; font-size: 1.05rem; color: #1e293b;">🪪 %s</span>`, title)
		if isSafeDocID(subID) && !strings.Contains(subID, ":") {
			titleHTML = fmt.Sprintf(`<a href="%s.html" style="font-weight: 600; font-size: 1.05rem; color: #1e293b; text-decoration: none;">🪪 %s</a>`, html.EscapeString(subID), title)
		}
		return fmt.Sprintf(`<div class="card-subpage" style="margin: 16px 0; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,0.05);"><div style="background: linear-gradient(135deg, #4f46e5 0%%, #06b6d4 100%%); height: 28px;"></div><div style="padding: 12px 16px;">%s<div style="font-size: 0.88rem; color: #64748b; margin-top: 4px;">%s</div></div></div>`+"\n", titleHTML, excerpt)
	case "link":
		rawURL := strings.TrimSpace(blk.Content)
		title := ""
		desc := ""
		imgURL := ""
		faviconURL := ""
		layout := "regular"
		if blk.Meta != nil {
			if u, ok := blk.Meta["url"].(string); ok && strings.TrimSpace(u) != "" {
				rawURL = strings.TrimSpace(u)
			}
			if t, ok := blk.Meta["linkTitle"].(string); ok && strings.TrimSpace(t) != "" {
				title = strings.TrimSpace(t)
			}
			if d, ok := blk.Meta["linkDescription"].(string); ok && strings.TrimSpace(d) != "" {
				desc = strings.TrimSpace(d)
			}
			if im, ok := blk.Meta["linkImage"].(string); ok && strings.TrimSpace(im) != "" {
				imgURL = strings.TrimSpace(im)
			}
			if fv, ok := blk.Meta["linkFavicon"].(string); ok && strings.TrimSpace(fv) != "" {
				faviconURL = strings.TrimSpace(fv)
			}
			if ly, ok := blk.Meta["linkLayout"].(string); ok && (ly == "small" || ly == "regular" || ly == "card") {
				layout = ly
			}
		}
		if !isSafePublishHrefURL(rawURL) {
			return fmt.Sprintf("<p>%s</p>\n", html.EscapeString(rawURL))
		}
		if title == "" {
			title = rawURL
		}
		displayURL := strings.TrimPrefix(strings.TrimPrefix(rawURL, "https://"), "http://")
		escURL := html.EscapeString(rawURL)
		escTitle := html.EscapeString(title)
		escDesc := html.EscapeString(desc)
		escDisplayURL := html.EscapeString(displayURL)
		safeImg := ""
		if isSafePublishMediaURL(imgURL) {
			safeImg = html.EscapeString(imgURL)
		}
		safeFav := ""
		if isSafePublishMediaURL(faviconURL) {
			safeFav = html.EscapeString(faviconURL)
		}
		favImg := ""
		if safeFav != "" {
			favImg = fmt.Sprintf(`<img src="%s" alt="" style="width:14px;height:14px;border-radius:3px;object-fit:contain;flex-shrink:0;" />`, safeFav)
		}
		if layout == "small" {
			return fmt.Sprintf(`<a href="%s" target="_blank" rel="noopener noreferrer" style="display:flex;align-items:center;gap:10px;margin:12px 0;padding:10px 14px;border:1px solid #e2e8f0;border-radius:10px;background:#fff;text-decoration:none;color:#18181b;">%s<span style="font-weight:600;font-size:0.94rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">%s</span><span style="font-size:0.82rem;color:#64748b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-left:auto;">%s</span></a>`+"\n", escURL, favImg, escTitle, escDisplayURL)
		}
		if layout == "card" {
			coverHTML := ""
			if safeImg != "" {
				coverHTML = fmt.Sprintf(`<div style="width:100%%;height:180px;overflow:hidden;background:#f8fafc;"><img src="%s" alt="%s" style="width:100%%;height:100%%;object-fit:cover;display:block;" /></div>`, safeImg, escTitle)
			}
			descHTML := ""
			if escDesc != "" {
				descHTML = fmt.Sprintf(`<div style="font-size:0.86rem;color:#64748b;margin-top:4px;line-height:1.5;">%s</div>`, escDesc)
			}
			return fmt.Sprintf(`<a href="%s" target="_blank" rel="noopener noreferrer" style="display:block;margin:14px 0;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;background:#fff;text-decoration:none;color:#18181b;">%s<div style="padding:12px 14px;"><div style="font-weight:600;font-size:0.98rem;">%s</div>%s</div><div style="display:flex;align-items:center;gap:6px;padding:7px 14px;background:#f4f4f6;border-top:1px solid rgba(0,0,0,0.04);font-size:0.78rem;color:#64748b;">%s<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">%s</span></div></a>`+"\n", escURL, coverHTML, escTitle, descHTML, favImg, escDisplayURL)
		}
		thumbHTML := ""
		if safeImg != "" {
			thumbHTML = fmt.Sprintf(`<img src="%s" alt="%s" style="width:104px;height:62px;border-radius:8px;object-fit:cover;flex-shrink:0;background:#f1f5f9;" />`, safeImg, escTitle)
		} else if safeFav != "" {
			thumbHTML = fmt.Sprintf(`<div style="width:44px;height:44px;border-radius:10px;background:#f8fafc;display:flex;align-items:center;justify-content:center;flex-shrink:0;"><img src="%s" alt="" style="width:24px;height:24px;object-fit:contain;" /></div>`, safeFav)
		}
		descHTML := ""
		if escDesc != "" {
			descHTML = fmt.Sprintf(`<div style="font-size:0.84rem;color:#64748b;margin-top:3px;line-height:1.45;">%s</div>`, escDesc)
		}
		return fmt.Sprintf(`<a href="%s" target="_blank" rel="noopener noreferrer" style="display:block;margin:14px 0;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;background:#fff;text-decoration:none;color:#18181b;"><div style="display:flex;align-items:center;gap:12px;padding:10px 12px;">%s<div style="min-width:0;flex:1;"><div style="font-weight:600;font-size:0.95rem;color:#18181b;">%s</div>%s</div></div><div style="display:flex;align-items:center;gap:6px;padding:6px 12px;background:#f4f4f6;border-top:1px solid rgba(0,0,0,0.04);font-size:0.78rem;color:#64748b;">%s<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">%s</span></div></a>`+"\n", escURL, thumbHTML, escTitle, descHTML, favImg, escDisplayURL)
	default:
		attrs := buildTextBlockAttrs(blk.Meta)
		return fmt.Sprintf("<p%s>%s</p>\n", attrs, content)
	}
}
