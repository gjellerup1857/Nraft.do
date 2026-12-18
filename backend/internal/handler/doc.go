package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/publish"
	"nraft.do/backend/internal/storage"
)

var (
	tagMentionRegex      = regexp.MustCompile(`@\[(.*?)\]\((doc-[a-zA-Z0-9\-]+)\)`)
	bracketMentionRegex  = regexp.MustCompile(`\[\[(.*?)\|(doc-[a-zA-Z0-9\-]+)\]\]`)
	unlinkedMentionRegex = regexp.MustCompile(`@\[(.*?)\](?:\((.*?)\))?`)
	hashTagRegex         = regexp.MustCompile(`(?:^|\s)#([^\s#@<>"'&]+)`)
)

type DocHandler struct {
	DataDir     string
	R2Publisher *publish.R2Publisher
	R2Queue     *storage.WriteBehindQueue
}

func (h *DocHandler) getWorkspaceLock(wsID string) *sync.RWMutex {
	return getGlobalWorkspaceMutex(h.DataDir, wsID)
}

func (h *DocHandler) lockWorkspace(wsID string) func() {
	return lockWorkspace(h.DataDir, wsID)
}

func (h *DocHandler) rLockWorkspace(wsID string) func() {
	return rLockWorkspace(h.DataDir, wsID)
}

// updateGraphNodesFolderLocked 在持有工作區寫鎖期間同步更新 graph.json 中已移動文件的 FolderID
func (h *DocHandler) updateGraphNodesFolderLocked(wsID string, folderByDocID map[string]string) {
	if len(folderByDocID) == 0 {
		return
	}
	graphPath := h.getGraphPath(wsID)
	var graph model.GraphData
	if storage.ReadJSON(graphPath, &graph) != nil {
		return
	}
	changed := false
	for i := range graph.Nodes {
		if newFolder, ok := folderByDocID[graph.Nodes[i].ID]; ok && graph.Nodes[i].FolderID != newFolder {
			graph.Nodes[i].FolderID = newFolder
			changed = true
		}
	}
	if changed {
		_ = storage.WriteJSONAtomic(graphPath, graph)
	}
}

func (h *DocHandler) getMetaPath(wsID string) string {
	return filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
}

func (h *DocHandler) getGraphPath(wsID string) string {
	return filepath.Join(h.DataDir, "workspaces", wsID, "graph.json")
}

func (h *DocHandler) getDocPath(wsID, docID string) string {
	return filepath.Join(h.DataDir, "workspaces", wsID, "docs", docID+".json")
}

// GetMeta 取得工作區元資料、資料夾樹與檔案列表
func (h *DocHandler) GetMeta(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	userID := auth.GetUserID(r)

	// 先在無鎖狀態下解析使用者對工作區之角色（GetWorkspaceUserRole 內部自行以全域鎖安全讀寫，避免讀鎖內重入寫鎖死鎖）
	var wsRole, userEmail string
	if userID != "" {
		wsRole, userEmail, _ = GetWorkspaceUserRole(h.DataDir, userID, wsID)
	}

	metaPath := h.getMetaPath(wsID)
	var meta model.WorkspaceMeta
	rUnlock := h.rLockWorkspace(wsID)
	readErr := storage.ReadJSON(metaPath, &meta)
	rUnlock()

	if readErr != nil {
		wUnlock := h.lockWorkspace(wsID)
		if err := storage.ReadJSON(metaPath, &meta); err != nil {
			meta = model.WorkspaceMeta{
				WorkspaceID: wsID,
				Name:        "個人空間",
				Folders:     []model.Folder{},
				DocMeta:     make(map[string]model.DocSummary),
			}
			_ = storage.WriteJSONAtomic(metaPath, meta)
		}
		wUnlock()
	}

	unlock := h.rLockWorkspace(wsID)
	defer unlock()

	// 確保過濾掉任何歷史遺留的「根目錄」資料夾實體以及軟刪除 (DeletedAt > 0) 的資料夾
	var cleanFolders []model.Folder
	for _, f := range meta.Folders {
		if f.ID != "folder-root" && f.Name != "根目錄" && f.DeletedAt == 0 {
			cleanFolders = append(cleanFolders, f)
		}
	}
	meta.Folders = cleanFolders

	// 若請求經過身分驗證，依使用者權限過濾可見的資料夾與文章
	if userID != "" {
		filtered, allowed := FilterMetaForUser(h.DataDir, wsID, wsRole, userEmail, meta)
		if !allowed {
			http.Error(w, `{"error":"Forbidden: 您沒有此工作區的檢視權限"}`, http.StatusForbidden)
			return
		}
		meta = filtered
	}

	// 常規目錄樹排除已軟刪除 (DeletedAt > 0) 的文件
	if meta.DocMeta != nil {
		activeDocs := make(map[string]model.DocSummary)
		for id, summary := range meta.DocMeta {
			if summary.DeletedAt == 0 {
				activeDocs[id] = summary
			}
		}
		meta.DocMeta = activeDocs
	}

	// 一律清空內部邀請與撤銷治理欄位，禁止對外暴露
	meta.ActiveInviteTokens = nil
	meta.RevokedInviteTokens = nil
	meta.MemberRevokedAfter = nil

	// 雙重縱深防線：對 viewer 與非工作區成員（wsRole == ""）嚴格脫敏敏感設定、金鑰與成員名單
	if wsRole == "" {
		meta.Settings = model.WorkspaceSettings{}
		meta.Members = nil
	} else if wsRole == "viewer" {
		meta.Settings.AIKey = ""
		meta.Settings.CFAPIToken = ""
		if len(meta.Settings.CustomPlugins) > 0 {
			sanitizedPlugins := make([]model.CustomPluginManifest, len(meta.Settings.CustomPlugins))
			copy(sanitizedPlugins, meta.Settings.CustomPlugins)
			for i := range sanitizedPlugins {
				sanitizedPlugins[i].WebhookSecret = ""
			}
			meta.Settings.CustomPlugins = sanitizedPlugins
		}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": meta,
	})
}

// GetDoc 取得指定文件詳細內容並附帶反向連結（防禦性對齊 doc.FolderID 與 meta.DocMeta，避免分裂腦進入編輯器）
func (h *DocHandler) GetDoc(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	docID := chi.URLParam(r, "id")
	if !isSafeDocID(wsID) || !isSafeDocID(docID) {
		http.Error(w, `{"error":"Invalid workspace or document ID"}`, http.StatusBadRequest)
		return
	}

	userID := auth.GetUserID(r)
	wsRole, _ := r.Context().Value(WorkspaceRoleKey).(string)
	userEmail, _ := r.Context().Value(UserEmailKey).(string)

	unlock := h.rLockWorkspace(wsID)
	defer unlock()

	docPath := h.getDocPath(wsID, docID)
	var doc model.Document
	if err := storage.ReadJSON(docPath, &doc); err != nil {
		http.Error(w, `{"error":"Document not found"}`, http.StatusNotFound)
		return
	}

	// 讀取反向連結列表
	var graph model.GraphData
	_ = storage.ReadJSON(h.getGraphPath(wsID), &graph)
	backlinkIDs := graph.Backlinks[docID]

	// 查閱反向連結文檔的標題與權威 FolderID（跳過已軟刪除文檔，並對非工作區成員嚴格過濾權限與脫敏 PII）
	var backlinks []model.DocSummary
	var meta model.WorkspaceMeta
	if storage.ReadJSON(h.getMetaPath(wsID), &meta) == nil {
		for _, blkID := range backlinkIDs {
			if !isSafeDocID(blkID) {
				continue
			}
			summary, ok := meta.DocMeta[blkID]
			if !ok || summary.DeletedAt > 0 {
				continue
			}
			if userID != "" && wsRole == "" {
				var srcDoc model.Document
				if storage.ReadJSON(h.getDocPath(wsID, blkID), &srcDoc) != nil || srcDoc.DeletedAt > 0 {
					continue
				}
				if GetDocUserRole(wsRole, userEmail, srcDoc) == "" {
					continue
				}
				summary.Collaborators = nil
				summary.OwnerEmail = ""
			}
			backlinks = append(backlinks, summary)
		}
		doc.FolderID = resolveAuthoritativeDocFolderID(&meta, docID, doc.FolderID)
	} else {
		doc.FolderID = normalizeFolderID(doc.FolderID)
	}

	effectiveRole := GetDocUserRole(wsRole, userEmail, doc)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"document":  doc,
			"backlinks": backlinks,
			"role":      effectiveRole,
		},
	})
}

// isIgnoredInlineTag 排除純數字與常見十六進位色碼（例如 #123、#fff、#ffffff、#ef4444），
// 同時保留一般英文單字標籤（例如 #add、#bad、#cafe）。
func isIgnoredInlineTag(rawTag string) bool {
	tag := strings.TrimSpace(strings.TrimLeft(rawTag, "#"))
	if tag == "" {
		return true
	}
	allDigits := true
	allHex := true
	hasDigit := false
	var firstLower rune
	allSameChar := true
	for i, r := range tag {
		if r < '0' || r > '9' {
			allDigits = false
		} else {
			hasDigit = true
		}
		lr := unicode.ToLower(r)
		if !((lr >= '0' && lr <= '9') || (lr >= 'a' && lr <= 'f')) {
			allHex = false
		}
		if i == 0 {
			firstLower = lr
		} else if lr != firstLower {
			allSameChar = false
		}
	}
	if allDigits {
		return true
	}
	if allHex && (len(tag) == 3 || len(tag) == 6 || len(tag) == 8) && (hasDigit || allSameChar) {
		return true
	}
	return false
}

// extractInlineTagsFromBlocks 統一由區塊正文萃取有效內文 #標籤（複用 hashTagRegex，排除純數字與色碼）
func extractInlineTagsFromBlocks(blocks []model.Block) map[string]bool {
	inlineTags := make(map[string]bool)
	for _, blk := range blocks {
		if blk.Content == "" {
			continue
		}
		hashMatches := hashTagRegex.FindAllStringSubmatch(blk.Content, -1)
		for _, m := range hashMatches {
			if len(m) >= 2 {
				cleanTag := strings.TrimSpace(strings.TrimLeft(m[1], "#"))
				if cleanTag != "" && !isIgnoredInlineTag(cleanTag) {
					inlineTags[cleanTag] = true
				}
			}
		}
	}
	return inlineTags
}

// populateDocDerivedFields 統一萃取文件摘要、雙向出邊連結 (OutgoingLinks) 與標籤 (Tags)
func populateDocDerivedFields(doc *model.Document) string {
	return populateDocDerivedFieldsWithPrevBlocks(doc, nil)
}

// populateDocDerivedFieldsWithPrevBlocks 統一萃取文件摘要、雙向出邊連結與標籤；
// 更新既有文件時會比對 prevBlocks 與 doc.Blocks 的內文 #標籤差異，凡從內文移除之標籤一律自 doc.Tags 剔除，
// 同時保留非內文來源的顯式 API 標籤。
func populateDocDerivedFieldsWithPrevBlocks(doc *model.Document, prevBlocks []model.Block) string {
	outgoingSet := make(map[string]bool)
	nextInlineTags := extractInlineTagsFromBlocks(doc.Blocks)

	var removedInlineTags map[string]bool
	if len(prevBlocks) > 0 {
		prevInlineTags := extractInlineTagsFromBlocks(prevBlocks)
		for tag := range prevInlineTags {
			if !nextInlineTags[tag] {
				if removedInlineTags == nil {
					removedInlineTags = make(map[string]bool)
				}
				removedInlineTags[tag] = true
			}
		}
	}

	tagSet := make(map[string]bool)
	for _, t := range doc.Tags {
		cleanTag := strings.TrimSpace(strings.TrimLeft(t, "#"))
		if cleanTag == "" || removedInlineTags[cleanTag] {
			continue
		}
		tagSet[cleanTag] = true
	}
	for tag := range nextInlineTags {
		tagSet[tag] = true
	}

	var excerpt string
	for _, blk := range doc.Blocks {
		if excerpt == "" {
			var candidate string
			if blk.Type == "link" {
				candidate = extractLinkBlockExcerpt(blk)
			} else {
				candidate = strings.TrimSpace(blk.Content)
				if candidate == "" && blk.Type == "kanban" {
					if kbLines := extractKanbanTextLines(blk); len(kbLines) > 0 {
						candidate = strings.Join(kbLines, " · ")
					}
				}
			}
			if candidate != "" {
				runes := []rune(candidate)
				if len(runes) > 60 {
					excerpt = string(runes[:60]) + "..."
				} else {
					excerpt = string(runes)
				}
			}
		}
		matches := tagMentionRegex.FindAllStringSubmatch(blk.Content, -1)
		for _, m := range matches {
			if len(m) >= 3 && m[2] != doc.ID {
				outgoingSet[m[2]] = true
			}
		}
		bracketMatches := bracketMentionRegex.FindAllStringSubmatch(blk.Content, -1)
		for _, m := range bracketMatches {
			if len(m) >= 3 && m[2] != doc.ID {
				outgoingSet[m[2]] = true
			}
		}
		// 若為嵌套卡片或子頁面，自動將合法 subDocId 加入雙向關聯鏈
		if blk.Meta != nil {
			if subDocID, ok := blk.Meta["subDocId"].(string); ok {
				subDocID = strings.TrimSpace(subDocID)
				if isSafeDocID(subDocID) && subDocID != doc.ID {
					outgoingSet[subDocID] = true
				}
			}
		}
	}

	doc.OutgoingLinks = make([]string, 0, len(outgoingSet))
	for tid := range outgoingSet {
		doc.OutgoingLinks = append(doc.OutgoingLinks, tid)
	}
	sort.Strings(doc.OutgoingLinks)

	doc.Tags = make([]string, 0, len(tagSet))
	for tg := range tagSet {
		doc.Tags = append(doc.Tags, tg)
	}
	sort.Strings(doc.Tags)
	return excerpt
}

// SaveDoc 建立或更新文件，並自動解析 @ 雙向關聯（預設私有 IsPublic=false；所有 R2 網路 I/O 移出寫鎖改 Write-Behind 背景執行）
func (h *DocHandler) SaveDoc(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	docID := chi.URLParam(r, "id")
	if !isSafeDocID(wsID) {
		http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		return
	}
	if docID != "" && docID != "new" && !isSafeDocID(docID) {
		http.Error(w, `{"error":"Invalid document ID"}`, http.StatusBadRequest)
		return
	}

	var doc model.Document
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20)).Decode(&doc); err != nil {
		http.Error(w, `{"error":"Invalid request payload"}`, http.StatusBadRequest)
		return
	}
	doc.ParentDocID = strings.TrimSpace(doc.ParentDocID)
	if doc.ParentDocID != "" && !isSafeDocID(doc.ParentDocID) {
		http.Error(w, `{"error":"Invalid parent document ID"}`, http.StatusBadRequest)
		return
	}

	unlock := h.lockWorkspace(wsID)

	if docID == "new" || docID == "" {
		docID = "doc-" + uuid.New().String()[:8]
	}

	// 檢查磁碟上是否有既有文檔，繼承自訂 PublicSlug、權限清單、CreatedAt 與 FolderID（禁止一般編輯存檔覆寫或清空既有文件之資料夾歸屬）
	var existingDoc model.Document
	var oldSlug string
	var oldRawFolderID string
	var oldFolderID string
	var oldSubDocIDs []string
	hadExistingDoc := false
	var existingMeta model.WorkspaceMeta
	hasExistingMeta := storage.ReadJSON(h.getMetaPath(wsID), &existingMeta) == nil

	wsRole, _ := r.Context().Value(WorkspaceRoleKey).(string)
	userEmail, _ := r.Context().Value(UserEmailKey).(string)
	userID := auth.GetUserID(r)

	if err := storage.ReadJSON(h.getDocPath(wsID, docID), &existingDoc); err == nil {
		hadExistingDoc = true
		oldSubDocIDs = extractBlockSubDocIDs(existingDoc)
		oldSlug = existingDoc.PublicSlug
		oldRawFolderID = existingDoc.FolderID
		oldFolderID = normalizeFolderID(existingDoc.FolderID)

		// 強制保留既有文件的權威 FolderID（同時修復任意方向的 Split-Brain 與已刪除資料夾殘留）
		if hasExistingMeta {
			doc.FolderID = resolveAuthoritativeDocFolderID(&existingMeta, docID, existingDoc.FolderID)
		} else {
			doc.FolderID = oldFolderID
		}

		isSingleDocCollab := userID != "" && wsRole != "owner" && wsRole != "editor" && !strings.EqualFold(existingDoc.OwnerEmail, userEmail)
		if isSingleDocCollab {
			// 單篇外部協作者 / link_edit 不得竄改文件的擁有者、協作者名單、權限模式、公開設定或歸屬結構
			doc.OwnerEmail = existingDoc.OwnerEmail
			doc.Collaborators = existingDoc.Collaborators
			doc.CollaborationMode = existingDoc.CollaborationMode
			doc.PublicSlug = existingDoc.PublicSlug
			doc.PublicURL = existingDoc.PublicURL
			doc.IsPublic = existingDoc.IsPublic
			doc.IsSubDoc = existingDoc.IsSubDoc
			doc.ParentDocID = existingDoc.ParentDocID
			doc.DeletedAt = existingDoc.DeletedAt
		} else {
			if strings.TrimSpace(doc.PublicSlug) == "" && existingDoc.PublicSlug != "" {
				doc.PublicSlug = existingDoc.PublicSlug
				doc.PublicURL = existingDoc.PublicURL
				if !doc.IsPublic {
					doc.IsPublic = existingDoc.IsPublic
				}
			} else if !doc.IsPublic && existingDoc.IsPublic {
				// 既有已公開文件在一般自動存檔時維持公開（取消公開須走明確 Unpublish API）
				doc.IsPublic = true
			}
			if doc.OwnerEmail == "" && existingDoc.OwnerEmail != "" {
				doc.OwnerEmail = existingDoc.OwnerEmail
			}
			if doc.Collaborators == nil && len(existingDoc.Collaborators) > 0 {
				doc.Collaborators = existingDoc.Collaborators
			}
			if doc.CollaborationMode == "" && existingDoc.CollaborationMode != "" {
				doc.CollaborationMode = existingDoc.CollaborationMode
			}
			if !doc.IsSubDoc && existingDoc.IsSubDoc {
				doc.IsSubDoc = existingDoc.IsSubDoc
			}
			if doc.ParentDocID == "" && existingDoc.ParentDocID != "" {
				doc.ParentDocID = existingDoc.ParentDocID
			}
			if doc.DeletedAt == 0 && existingDoc.DeletedAt != 0 {
				doc.DeletedAt = existingDoc.DeletedAt
			}
		}
		if doc.CreatedAt == 0 && existingDoc.CreatedAt != 0 {
			doc.CreatedAt = existingDoc.CreatedAt
		}
		if doc.Order == 0 && existingDoc.Order != 0 {
			doc.Order = existingDoc.Order
		}
		doc.Revision = existingDoc.Revision + 1
	} else {
		// 建立全新文件時阻斷搶註已存在於其他工作區的 docID，防止跨租戶公開分享連結劫持
		if existingWsID, _, findErr := h.FindDocLocation(docID); findErr == nil && existingWsID != "" && existingWsID != wsID {
			unlock()
			http.Error(w, `{"error":"Conflict: document ID already exists in another workspace"}`, http.StatusConflict)
			return
		}
		doc.Revision = 1
	}

	ownerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
	if doc.OwnerEmail == "" && ownerEmail != "" {
		doc.OwnerEmail = ownerEmail
	}
	if doc.CollaborationMode == "" {
		doc.CollaborationMode = "collaborators_edit"
	}

	doc.ID = docID
	doc.WorkspaceID = wsID
	now := time.Now().UnixMilli()
	doc.UpdatedAt = now
	if doc.CreatedAt == 0 {
		doc.CreatedAt = now
	}
	doc.FolderID = normalizeFolderID(doc.FolderID)
	if !hadExistingDoc && doc.FolderID != "" && hasExistingMeta && !isValidActiveFolder(&existingMeta, doc.FolderID) {
		// 新建文檔若傳入不存在或已軟刪除的資料夾 ID（例如前端虛擬視圖 ID），自動歸回未分類防隱形孤兒
		doc.FolderID = ""
	}
	if strings.TrimSpace(doc.Title) == "" {
		doc.Title = "未命名文件"
	}

	// 雙向同步封面與頁面排版樣式欄位 (相容前端 coverUrl/docFont/themePreset/fullWidth 與後端 CoverImage/PageStyle)
	if doc.CoverImage == "" && doc.CoverURL != "" {
		doc.CoverImage = doc.CoverURL
	} else if doc.CoverURL == "" && doc.CoverImage != "" {
		doc.CoverURL = doc.CoverImage
	}
	if doc.FullWidth && !doc.PageStyle.FullWidth {
		doc.PageStyle.FullWidth = true
	} else if doc.PageStyle.FullWidth && !doc.FullWidth {
		doc.FullWidth = true
	}
	if doc.DocFont != "" && doc.PageStyle.FontFamily == "" {
		doc.PageStyle.FontFamily = doc.DocFont
	} else if doc.PageStyle.FontFamily != "" && doc.DocFont == "" {
		doc.DocFont = doc.PageStyle.FontFamily
	}
	if doc.ThemePreset != "" && doc.PageStyle.Theme == "" {
		doc.PageStyle.Theme = doc.ThemePreset
	} else if doc.PageStyle.Theme != "" && doc.ThemePreset == "" {
		doc.ThemePreset = doc.PageStyle.Theme
	}

	// 持久化前一律清洗非空 PublicSlug，徹底防範路徑穿越
	if strings.TrimSpace(doc.PublicSlug) != "" {
		doc.PublicSlug = publish.SanitizeSlug(doc.PublicSlug)
	} else {
		doc.PublicSlug = ""
	}

	// 解析出邊 (Outgoing Links)、內文 #標籤 (Tags) 與純文字摘錄（更新既有文件時同步剔除已自內文刪除的 #標籤）
	var prevBlocks []model.Block
	if hadExistingDoc {
		prevBlocks = existingDoc.Blocks
	}
	excerpt := populateDocDerivedFieldsWithPrevBlocks(&doc, prevBlocks)

	// 取消預設強制公開：僅當文件已顯式公開 (doc.IsPublic == true) 且未軟刪除時，才重渲染更新公開靜態頁
	var postR2Jobs []func()
	if doc.IsPublic && doc.DeletedAt == 0 {
		pubJob, pubErr := h.stageLocalPublicDocLocked(wsID, &doc)
		if pubErr != nil {
			unlock()
			http.Error(w, `{"error":"此公開網址 Slug 已被其他文件或工作區使用，請更換其他名稱"}`, http.StatusConflict)
			return
		}
		if pubJob != nil {
			postR2Jobs = append(postR2Jobs, pubJob)
		}
	}

	// 儲存文檔檔案
	if err := storage.WriteJSONAtomic(h.getDocPath(wsID, docID), doc); err != nil {
		unlock()
		http.Error(w, `{"error":"Failed to save document file"}`, http.StatusInternalServerError)
		return
	}

	// 若變更了 PublicSlug，在鎖內驗證歸屬並安全清理本地舊檔案，鎖外分派 R2 清理
	if oldSlug != "" && oldSlug != doc.PublicSlug {
		safeDeleteLocalPublicHTML(h.DataDir, wsID, oldSlug)
		if releasePublicSlugIfOwned(h.DataDir, wsID, docID, oldSlug) && h.R2Publisher != nil {
			r2Pub := h.R2Publisher
			oldSlugCopy := oldSlug
			postR2Jobs = append(postR2Jobs, func() {
				dispatchR2Job(h.R2Queue, "pub-del:"+wsID+":"+oldSlugCopy, func(ctx context.Context) error {
					err := r2Pub.DeleteSingleHTMLForWorkspace(ctx, wsID, docID, oldSlugCopy)
					if errors.Is(err, publish.ErrSlugOwnedByAnotherWorkspace) {
						return nil
					}
					logR2SyncErr("DeleteSingleHTML", wsID, oldSlugCopy, err)
					return err
				})
			})
		}
	}

	// 同步更新元資料、圖譜與嵌入式 index.sqlite
	h.SyncMetaAndGraph(wsID, doc, excerpt)
	if parentJobs := h.syncSubDocTitleToParent(wsID, doc, existingDoc.Title, excerpt); len(parentJobs) > 0 {
		postR2Jobs = append(postR2Jobs, parentJobs...)
	}
	// 級聯處理刪塊移除的 SubDoc（軟刪除防孤兒）與 Undo 復原的 SubDoc（自動還原）；鎖內零網路 I/O
	deletedSubDocIDs, restoredSubDocIDs, subR2Jobs := h.reconcileSavedDocSubDocsLocked(wsID, doc, hadExistingDoc, oldSubDocIDs)
	postR2Jobs = append(postR2Jobs, subR2Jobs...)

	docSnap := doc
	needDeleteOldFolder := hadExistingDoc && (oldRawFolderID != doc.FolderID || oldFolderID != doc.FolderID)
	unlock()

	// 釋放工作區鎖後非同步通知已註冊的插件存檔鉤子（深拷貝避免併發競態，具 recover 防護不影響主存檔）
	if HasPluginDocSavedHooks() {
		hookDocSnap := cloneDocumentForHook(docSnap)
		go func(targetWsID string, snap model.Document) {
			defer func() {
				if rec := recover(); rec != nil {
					log.Printf("[SaveDoc PluginHook Panic] ws=%s doc=%s recovered: %v", targetWsID, snap.ID, rec)
				}
			}()
			NotifyPluginDocSaved(targetWsID, snap)
		}(wsID, hookDocSnap)
	}

	// 釋放工作區鎖後再執行所有 R2 同步任務（透過 Write-Behind 去重佇列或鎖外背景 Context）
	for _, job := range postR2Jobs {
		job()
	}
	if h.R2Publisher != nil && ownerEmail != "" {
		r2Pub := h.R2Publisher
		oldRawCopy, oldNormCopy := oldRawFolderID, oldFolderID
		dispatchR2Job(h.R2Queue, "doc:"+wsID+":"+docID, func(ctx context.Context) error {
			syncErr := r2Pub.SyncWorkspaceDoc(ctx, ownerEmail, wsID, docSnap.FolderID, docID, docSnap)
			logR2SyncErr("SyncWorkspaceDoc", wsID, docID, syncErr)
			if syncErr == nil && needDeleteOldFolder {
				deleteDocOldR2Keys(ctx, r2Pub, ownerEmail, wsID, docID, docSnap.FolderID, false, oldRawCopy, oldNormCopy, "root")
			}
			return syncErr
		})
		dispatchWorkspaceMetaR2Sync(h.R2Queue, r2Pub, h.DataDir, wsID, ownerEmail)
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code":              0,
		"data":              doc,
		"deletedSubDocIds":  deletedSubDocIDs,
		"restoredSubDocIds": restoredSubDocIDs,
	})
}

// cloneDocumentForHook 深拷貝文件快照供背景插件存檔鉤子讀取，避免與 HTTP 回應或 R2 同步產生併發資料競態
func cloneDocumentForHook(doc model.Document) model.Document {
	snap := doc
	if doc.OutgoingLinks != nil {
		snap.OutgoingLinks = append([]string(nil), doc.OutgoingLinks...)
	}
	if doc.Tags != nil {
		snap.Tags = append([]string(nil), doc.Tags...)
	}
	if doc.Collaborators != nil {
		snap.Collaborators = append([]model.DocCollaborator(nil), doc.Collaborators...)
	}
	if doc.Blocks != nil {
		blocksCopy := make([]model.Block, len(doc.Blocks))
		for i, blk := range doc.Blocks {
			blocksCopy[i] = blk
			if blk.Meta != nil {
				blocksCopy[i].Meta = cloneMetaMapForHook(blk.Meta)
			}
		}
		snap.Blocks = blocksCopy
	}
	return snap
}

func cloneMetaMapForHook(src map[string]interface{}) map[string]interface{} {
	if src == nil {
		return nil
	}
	dst := make(map[string]interface{}, len(src))
	for k, v := range src {
		dst[k] = cloneMetaValueForHook(v)
	}
	return dst
}

func cloneMetaValueForHook(v interface{}) interface{} {
	switch tv := v.(type) {
	case map[string]interface{}:
		return cloneMetaMapForHook(tv)
	case []interface{}:
		cp := make([]interface{}, len(tv))
		for i := range tv {
			cp[i] = cloneMetaValueForHook(tv[i])
		}
		return cp
	default:
		return v
	}
}

// QuickCreateDoc 快速根據標題建立文件（預設私有 IsPublic=false；R2 寫入全面移出寫鎖）
func (h *DocHandler) QuickCreateDoc(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	if !isSafeDocID(wsID) {
		http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		return
	}

	var req struct {
		Title       string `json:"title"`
		FolderID    string `json:"folderId"`
		ParentDocID string `json:"parentDocId"`
		IsSubDoc    bool   `json:"isSubDoc"`
	}
	if r.Body != nil {
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&req)
	}
	req.ParentDocID = strings.TrimSpace(req.ParentDocID)
	if req.ParentDocID != "" && !isSafeDocID(req.ParentDocID) {
		http.Error(w, `{"error":"Invalid parent document ID"}`, http.StatusBadRequest)
		return
	}

	unlock := h.lockWorkspace(wsID)

	if req.Title == "" {
		req.Title = "新關聯筆記"
	}
	req.FolderID = normalizeFolderID(req.FolderID)
	if req.FolderID != "" {
		var existingMeta model.WorkspaceMeta
		if storage.ReadJSON(h.getMetaPath(wsID), &existingMeta) == nil && !isValidActiveFolder(&existingMeta, req.FolderID) {
			req.FolderID = ""
		}
	}

	docID := "doc-" + uuid.New().String()[:8]
	now := time.Now().UnixMilli()
	ownerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
	creatorEmail, _ := r.Context().Value(UserEmailKey).(string)
	if isOrphanLocalEmail(creatorEmail) && ownerEmail != "" {
		creatorEmail = ownerEmail
	}
	if creatorEmail == "" {
		creatorEmail = ownerEmail
	}
	doc := model.Document{
		ID:                docID,
		WorkspaceID:       wsID,
		FolderID:          req.FolderID,
		Title:             req.Title,
		OwnerEmail:        creatorEmail,
		CollaborationMode: "collaborators_edit",
		CreatedAt:         now,
		UpdatedAt:         now,
		IsPublic:          false,
		Revision:          1,
		Blocks: []model.Block{
			{ID: "blk-1", Type: "paragraph", Content: ""},
		},
		OutgoingLinks: []string{},
		ParentDocID:   req.ParentDocID,
		IsSubDoc:      req.IsSubDoc || req.ParentDocID != "",
	}

	_ = storage.WriteJSONAtomic(h.getDocPath(wsID, docID), doc)
	h.SyncMetaAndGraph(wsID, doc, "")

	syncEmail := ownerEmail
	if isOrphanLocalEmail(syncEmail) && !isOrphanLocalEmail(creatorEmail) {
		syncEmail = creatorEmail
	}
	docSnap := doc
	unlock()

	if h.R2Publisher != nil && syncEmail != "" {
		r2Pub := h.R2Publisher
		dispatchR2Job(h.R2Queue, "doc:"+wsID+":"+docID, func(ctx context.Context) error {
			err := r2Pub.SyncWorkspaceDoc(ctx, syncEmail, wsID, docSnap.FolderID, docID, docSnap)
			logR2SyncErr("SyncWorkspaceDoc", wsID, docID, err)
			return err
		})
		dispatchWorkspaceMetaR2Sync(h.R2Queue, r2Pub, h.DataDir, wsID, syncEmail)
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": doc,
	})
}

// stageLocalPublicDocLocked 在已持有工作區鎖時驗證 Slug 歸屬、渲染並原子寫入本機公開靜態 HTML（零網路 I/O），
// 並回傳待鎖釋放後執行的 R2 上傳閉包。
func (h *DocHandler) stageLocalPublicDocLocked(wsID string, doc *model.Document) (func(), error) {
	rawSlug := doc.PublicSlug
	if strings.TrimSpace(rawSlug) == "" {
		rawSlug = doc.ID
	}
	slug := publish.SanitizeSlug(rawSlug)
	if err := claimPublicSlug(h.DataDir, wsID, doc.ID, slug); err != nil {
		return nil, err
	}
	doc.PublicSlug = slug

	htmlContent := RenderSingleHTML(*doc)
	publicDir := filepath.Join(h.DataDir, "workspaces", wsID, "public")
	_ = os.MkdirAll(publicDir, 0755)
	_ = storage.WriteFileAtomic(filepath.Join(publicDir, slug+".html"), []byte(htmlContent))

	publicURL := fmt.Sprintf("/public/%s/%s.html", wsID, slug)
	var r2Job func()
	if h.R2Publisher != nil && h.R2Publisher.Config != nil {
		publicURL = h.R2Publisher.PublicSingleHTMLURL(slug)
		r2Pub := h.R2Publisher
		docIDCopy := doc.ID
		slugCopy := slug
		htmlCopy := htmlContent
		r2Job = func() {
			dispatchR2Job(h.R2Queue, "pub-put:"+wsID+":"+slugCopy, func(ctx context.Context) error {
				_, err := r2Pub.PublishSingleHTMLForWorkspace(ctx, wsID, docIDCopy, slugCopy, htmlCopy)
				if errors.Is(err, publish.ErrSlugOwnedByAnotherWorkspace) {
					log.Printf("[AutoPublish R2 Blocked] 文檔 %s 的 Slug %s 歸屬其他工作區，拒絕覆寫", docIDCopy, slugCopy)
					return nil
				}
				if err != nil {
					log.Printf("[AutoPublish R2 Warning] 文檔 %s 直傳 Cloudflare R2 失敗: %v", docIDCopy, err)
				}
				return err
			})
		}
	}

	doc.IsPublic = true
	doc.PublicURL = publicURL
	return r2Job, nil
}

// AutoPublishDoc 僅在文件已顯式設為公開 (doc.IsPublic == true) 時重渲染靜態 HTML 並分派 R2 發布
func (h *DocHandler) AutoPublishDoc(ctx context.Context, wsID string, doc *model.Document) string {
	if doc == nil || !doc.IsPublic {
		return ""
	}
	r2Job, err := h.stageLocalPublicDocLocked(wsID, doc)
	if err != nil {
		log.Printf("[AutoPublish Conflict] ws=%s doc=%s slug=%s err=%v", wsID, doc.ID, doc.PublicSlug, err)
		return ""
	}
	if r2Job != nil {
		r2Job()
	}
	return doc.PublicURL
}

type docR2CleanupItem struct {
	docID              string
	slug               string
	canDeleteR2Slug    bool
	canDeleteDocIDSlug bool
	doc                *model.Document
	metaFolderID       string
	metaOwnerEmail     string
}

// softDeleteDocCoreLocked 在已持有工作區寫鎖期間，執行單篇頂層文件軟刪除、本地公開資源清理、
// SQLite 索引更新與子孫 SubDocs 級聯軟刪除；所有 R2 清理項目僅收集至 r2Queue，鎖內零網路 I/O。
func (h *DocHandler) softDeleteDocCoreLocked(
	wsID, docID string,
	now int64,
	meta *model.WorkspaceMeta,
	graphRemoveIDs map[string]bool,
	extraExcludedIDs map[string]bool,
	r2Queue *[]docR2CleanupItem,
) (cascadedSubIDs []string, found bool) {
	if meta == nil || !isSafeDocID(docID) {
		return nil, false
	}
	if meta.DocMeta == nil {
		meta.DocMeta = make(map[string]model.DocSummary)
	}

	docPath := h.getDocPath(wsID, docID)
	var doc model.Document
	docExists := storage.ReadJSON(docPath, &doc) == nil
	_, summaryExists := meta.DocMeta[docID]
	if !docExists && !summaryExists {
		return nil, false
	}

	descendantIDs := h.collectDescendantSubDocIDs(wsID, docID, meta, true)
	excludedIDs := make(map[string]bool, len(descendantIDs)+len(extraExcludedIDs)+1)
	for id := range extraExcludedIDs {
		excludedIDs[id] = true
	}
	excludedIDs[docID] = true
	for _, id := range descendantIDs {
		excludedIDs[id] = true
	}
	if graphRemoveIDs != nil {
		graphRemoveIDs[docID] = true
	}

	// 1. 軟刪除主文件本體
	if docExists {
		if doc.DeletedAt == 0 {
			doc.DeletedAt = now
		}
		doc.IsPublic = false
		_ = storage.WriteJSONAtomic(docPath, doc)
		syncDocToIndex(h.DataDir, wsID, doc, meta.OwnerEmail)
	}

	// 2. 更新主文件 Meta
	var metaFolderID string
	var metaOwnerEmail string
	if summary, ok := meta.DocMeta[docID]; ok {
		metaFolderID = summary.FolderID
		metaOwnerEmail = summary.OwnerEmail
		if summary.DeletedAt == 0 {
			summary.DeletedAt = now
		}
		summary.IsPublic = false
		meta.DocMeta[docID] = summary
	} else if docExists {
		meta.DocMeta[docID] = model.DocSummary{
			ID:         doc.ID,
			FolderID:   doc.FolderID,
			Title:      doc.Title,
			OwnerEmail: doc.OwnerEmail,
			DeletedAt:  doc.DeletedAt,
		}
	}

	// 3. 僅清理本地公開 HTML 並收集鎖外 R2 清理項目（鎖內絕不執行 R2 網路 I/O）
	var docPtr *model.Document
	if docExists {
		docCopy := doc
		docPtr = &docCopy
	}
	item := h.stageDocLocalCleanupAndR2Item(wsID, docID, docPtr, metaFolderID, metaOwnerEmail)
	if r2Queue != nil && h.R2Publisher != nil {
		*r2Queue = append(*r2Queue, item)
	}

	// 4. 級聯軟刪除未被其他活躍文件引用的子孫 SubDocs
	cascadedSubIDs, _ = h.softDeleteSubDocsCoreLocked(wsID, descendantIDs, excludedIDs, docID, now, meta, graphRemoveIDs, r2Queue)
	return cascadedSubIDs, true
}

// dispatchBatchDocR2Cleanup 於工作區鎖釋放後執行多筆文件 R2 清理與單次工作區 Meta 同步：
// 配置了 R2Queue 時進入 Write-Behind 背景去重佇列；否則以限流 8-worker 並發執行（每項獨立逾時 Context）。
func (h *DocHandler) dispatchBatchDocR2Cleanup(wsID, wsOwnerEmail string, meta model.WorkspaceMeta, items []docR2CleanupItem) {
	if h.R2Publisher == nil {
		return
	}
	uniqueItems := make([]docR2CleanupItem, 0, len(items))
	seen := make(map[string]bool, len(items))
	for _, it := range items {
		if it.docID == "" || seen[it.docID] {
			continue
		}
		seen[it.docID] = true
		uniqueItems = append(uniqueItems, it)
	}

	if h.R2Queue != nil {
		for _, it := range uniqueItems {
			itemCopy := it
			dispatchR2Job(h.R2Queue, "doc:"+wsID+":"+itemCopy.docID, func(ctx context.Context) error {
				h.cleanupDocR2WithOwner(ctx, wsID, wsOwnerEmail, itemCopy)
				return nil
			})
		}
		if wsOwnerEmail != "" {
			dispatchWorkspaceMetaR2Sync(h.R2Queue, h.R2Publisher, h.DataDir, wsID, wsOwnerEmail)
		}
		return
	}

	if len(uniqueItems) > 0 {
		workerCount := 8
		if len(uniqueItems) < workerCount {
			workerCount = len(uniqueItems)
		}
		jobs := make(chan docR2CleanupItem, len(uniqueItems))
		for _, it := range uniqueItems {
			jobs <- it
		}
		close(jobs)

		var wg sync.WaitGroup
		wg.Add(workerCount)
		for i := 0; i < workerCount; i++ {
			go func() {
				defer wg.Done()
				for it := range jobs {
					itemCtx, cancel := newR2SyncContext()
					h.cleanupDocR2WithOwner(itemCtx, wsID, wsOwnerEmail, it)
					cancel()
				}
			}()
		}
		wg.Wait()
	}

	if wsOwnerEmail != "" {
		metaCtx, cancel := newR2SyncContext()
		logR2SyncErr("SyncWorkspaceMeta", wsID, "meta.json", h.R2Publisher.SyncWorkspaceMeta(metaCtx, wsOwnerEmail, wsID, meta))
		cancel()
	}
}

// BatchDeleteDocs 單次原子批量軟刪除多篇文件（單工作區鎖 + 單次 Meta/Graph/Index 寫入 + 鎖外並發/非同步 R2 清理）
func (h *DocHandler) BatchDeleteDocs(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	if role, ok := r.Context().Value(WorkspaceRoleKey).(string); ok && role == "viewer" {
		http.Error(w, `{"error":"Forbidden: viewer cannot delete documents"}`, http.StatusForbidden)
		return
	}

	var req struct {
		DocIDs []string `json:"docIds"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&req); err != nil {
		http.Error(w, `{"error":"Invalid request body"}`, http.StatusBadRequest)
		return
	}

	uniqueDocIDs := make([]string, 0, len(req.DocIDs))
	seenReq := make(map[string]bool, len(req.DocIDs))
	for _, rawID := range req.DocIDs {
		trimmed := strings.TrimSpace(rawID)
		if trimmed == "" {
			continue
		}
		if !isSafeDocID(trimmed) {
			http.Error(w, `{"error":"Invalid docId"}`, http.StatusBadRequest)
			return
		}
		if !seenReq[trimmed] {
			seenReq[trimmed] = true
			uniqueDocIDs = append(uniqueDocIDs, trimmed)
		}
	}
	if len(uniqueDocIDs) == 0 {
		http.Error(w, `{"error":"docIds is required"}`, http.StatusBadRequest)
		return
	}

	unlock := h.lockWorkspace(wsID)

	metaPath := h.getMetaPath(wsID)
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &meta)
	if meta.DocMeta == nil {
		meta.DocMeta = make(map[string]model.DocSummary)
	}

	nowMs := time.Now().UnixMilli()
	graphRemoveIDs := make(map[string]bool, len(uniqueDocIDs))
	r2Queue := make([]docR2CleanupItem, 0, len(uniqueDocIDs))
	deletedDocIDs := make([]string, 0, len(uniqueDocIDs))
	deletedSubDocIDs := make([]string, 0)
	subSeen := make(map[string]bool)

	for _, docID := range uniqueDocIDs {
		cascadedSubIDs, found := h.softDeleteDocCoreLocked(wsID, docID, nowMs, &meta, graphRemoveIDs, seenReq, &r2Queue)
		if !found {
			continue
		}
		deletedDocIDs = append(deletedDocIDs, docID)
		for _, subID := range cascadedSubIDs {
			if !subSeen[subID] {
				subSeen[subID] = true
				deletedSubDocIDs = append(deletedSubDocIDs, subID)
			}
		}
	}

	var wsOwnerEmail string
	if len(deletedDocIDs) > 0 {
		meta.UpdatedAt = nowMs
		_ = storage.WriteJSONAtomic(metaPath, meta)

		if len(graphRemoveIDs) > 0 {
			graphPath := h.getGraphPath(wsID)
			var graph model.GraphData
			if storage.ReadJSON(graphPath, &graph) == nil {
				removeDocIDsFromGraph(&graph, graphRemoveIDs)
				_ = storage.WriteJSONAtomic(graphPath, graph)
			}
		}
		wsOwnerEmail = ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
	}
	metaSnap := meta
	unlock()

	if len(deletedDocIDs) > 0 && h.R2Publisher != nil {
		h.dispatchBatchDocR2Cleanup(wsID, wsOwnerEmail, metaSnap, r2Queue)
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code":             0,
		"message":          "batch-soft-deleted",
		"deletedDocIds":    deletedDocIDs,
		"deletedSubDocIds": deletedSubDocIDs,
	})
}

// DeleteDoc 軟刪除文件（統一使用毫秒 DeletedAt），移入垃圾桶，並級聯軟刪除子孫 SubDocs；R2 清理全面移出寫鎖
func (h *DocHandler) DeleteDoc(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	docID := chi.URLParam(r, "id")

	unlock := h.lockWorkspace(wsID)

	metaPath := h.getMetaPath(wsID)
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &meta)
	if meta.DocMeta == nil {
		meta.DocMeta = make(map[string]model.DocSummary)
	}

	nowMs := time.Now().UnixMilli()
	graphRemoveIDs := make(map[string]bool)
	r2Queue := make([]docR2CleanupItem, 0, 2)
	cascadedSubIDs, found := h.softDeleteDocCoreLocked(wsID, docID, nowMs, &meta, graphRemoveIDs, nil, &r2Queue)
	if !found {
		unlock()
		http.Error(w, `{"error":"Document not found"}`, http.StatusNotFound)
		return
	}

	meta.UpdatedAt = nowMs
	_ = storage.WriteJSONAtomic(metaPath, meta)

	graphPath := h.getGraphPath(wsID)
	var graph model.GraphData
	if storage.ReadJSON(graphPath, &graph) == nil {
		removeDocIDsFromGraph(&graph, graphRemoveIDs)
		_ = storage.WriteJSONAtomic(graphPath, graph)
	}

	ownerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
	metaSnap := meta
	unlock()

	if h.R2Publisher != nil {
		h.dispatchBatchDocR2Cleanup(wsID, ownerEmail, metaSnap, r2Queue)
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code":             0,
		"message":          "soft-deleted",
		"deletedSubDocIds": cascadedSubIDs,
	})
}

func (h *DocHandler) SyncMetaAndGraph(wsID string, doc model.Document, excerpt string) {
	// 1. 更新 Meta
	metaPath := h.getMetaPath(wsID)
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &meta)
	if meta.DocMeta == nil {
		meta.DocMeta = make(map[string]model.DocSummary)
	}
	meta.DocMeta[doc.ID] = model.DocSummary{
		ID:                doc.ID,
		FolderID:          doc.FolderID,
		Title:             doc.Title,
		OwnerEmail:        doc.OwnerEmail,
		Collaborators:     doc.Collaborators,
		CollaborationMode: doc.CollaborationMode,
		CreatedAt:         doc.CreatedAt,
		UpdatedAt:         doc.UpdatedAt,
		IsPublic:          doc.IsPublic,
		PublicSlug:        doc.PublicSlug,
		PublicURL:         doc.PublicURL,
		Excerpt:           excerpt,
		Tags:              doc.Tags,
		CoverImage:        doc.CoverImage,
		CoverURL:          doc.CoverURL,
		Icon:              doc.Icon,
		PageStyle:         doc.PageStyle,
		DocBg:             doc.DocBg,
		DocCardBg:         doc.DocCardBg,
		DocTextColor:      doc.DocTextColor,
		DocFont:           doc.DocFont,
		DividerStyle:      doc.DividerStyle,
		ThemePreset:       doc.ThemePreset,
		FullWidth:         doc.FullWidth,
		Order:             doc.Order,
		DeletedAt:         doc.DeletedAt,
		IsTask:            doc.IsTask,
		TaskChecked:       doc.TaskChecked,
		TaskCanceled:      doc.TaskCanceled,
		TaskCategory:      doc.TaskCategory,
		TaskSchedule:      doc.TaskSchedule,
		TaskDueDate:       doc.TaskDueDate,
		TaskReminder:      doc.TaskReminder,
		TaskFlag:          doc.TaskFlag,
		ParentDocID:       doc.ParentDocID,
		IsSubDoc:          doc.IsSubDoc,
		Revision:          doc.Revision,
		DailyDate:         doc.DailyDate,
		TaskStatus:        doc.TaskStatus,
		TaskScheduledISO:  doc.TaskScheduledISO,
		TaskDueISO:        doc.TaskDueISO,
	}

	// 維護嵌入在當前文件內的已知卡片與子頁 (SubDocs) 歸屬：
	// 僅針對本身已經標記為子頁或已指向有效父頁的文件執行維護，嚴格禁止藉由任意 subDocId 將同工作區獨立頂層文件劫持隱藏或剔出圖譜。
	embeddedSubIDSet := make(map[string]bool)
	for _, subDocID := range extractBlockSubDocIDs(doc) {
		if subSummary, exists := meta.DocMeta[subDocID]; exists {
			existingParent := strings.TrimSpace(subSummary.ParentDocID)
			if !subSummary.IsSubDoc && existingParent == "" {
				continue
			}
			embeddedSubIDSet[subDocID] = true
			subSummary.IsSubDoc = true
			keepExistingParent := false
			if existingParent != "" && existingParent != doc.ID {
				if pSummary, pOk := meta.DocMeta[existingParent]; pOk && pSummary.DeletedAt == 0 {
					keepExistingParent = true
				}
			}
			if !keepExistingParent {
				subSummary.ParentDocID = doc.ID
			}
			meta.DocMeta[subDocID] = subSummary
		}
	}
	meta.UpdatedAt = time.Now().UnixMilli()
	_ = storage.WriteJSONAtomic(metaPath, meta)

	// 同步增量更新嵌入式 index.sqlite
	syncDocToIndex(h.DataDir, wsID, doc, meta.OwnerEmail)

	// 2. 更新 Graph（僅保留活躍頂層文件：排除任務 isTask、子頁/卡片 isSubDoc/parentDocId、已刪除 deletedAt > 0）
	graphPath := h.getGraphPath(wsID)
	var graph model.GraphData
	_ = storage.ReadJSON(graphPath, &graph)
	if graph.Backlinks == nil {
		graph.Backlinks = make(map[string][]string)
	}

	isGraphEligible := doc.DeletedAt == 0 && !doc.IsTask && !doc.IsSubDoc && strings.TrimSpace(doc.ParentDocID) == ""
	if !isGraphEligible {
		removeDocIDsFromGraph(&graph, map[string]bool{doc.ID: true})
		_ = storage.WriteJSONAtomic(graphPath, graph)
		return
	}

	// 若本次儲存將某些文件標記為子頁/卡片，從 graph.json 一併剔除避免殘留
	if len(embeddedSubIDSet) > 0 {
		removeDocIDsFromGraph(&graph, embeddedSubIDSet)
	}

	// 節點維護
	nodeFound := false
	for i, n := range graph.Nodes {
		if n.ID == doc.ID {
			graph.Nodes[i].Title = doc.Title
			graph.Nodes[i].FolderID = doc.FolderID
			graph.Nodes[i].Excerpt = excerpt
			nodeFound = true
			break
		}
	}
	if !nodeFound {
		graph.Nodes = append(graph.Nodes, model.GraphNode{
			ID:       doc.ID,
			Title:    doc.Title,
			FolderID: doc.FolderID,
			Excerpt:  excerpt,
		})
	}

	// 連線維護：剔除原源為 doc.ID 的連線，並過濾指向任務／子頁／已刪除文件的無效連線
	var preservedLinks []model.GraphLink
	for _, l := range graph.Links {
		if l.Source != doc.ID {
			preservedLinks = append(preservedLinks, l)
		}
	}
	seenTargets := make(map[string]bool)
	for _, target := range doc.OutgoingLinks {
		if target == "" || target == doc.ID || embeddedSubIDSet[target] || seenTargets[target] {
			continue
		}
		if tSummary, exists := meta.DocMeta[target]; exists {
			if tSummary.DeletedAt > 0 || tSummary.IsTask || tSummary.IsSubDoc || strings.TrimSpace(tSummary.ParentDocID) != "" {
				continue
			}
		}
		seenTargets[target] = true
		preservedLinks = append(preservedLinks, model.GraphLink{
			Source: doc.ID,
			Target: target,
			Label:  "mention",
		})
	}
	graph.Links = preservedLinks

	// 重新計算反向關聯表
	backlinksMap := make(map[string][]string)
	for _, l := range graph.Links {
		backlinksMap[l.Target] = append(backlinksMap[l.Target], l.Source)
	}
	graph.Backlinks = backlinksMap

	_ = storage.WriteJSONAtomic(graphPath, graph)
}

// CreateFolder 建立新資料夾
func (h *DocHandler) CreateFolder(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	if role, ok := r.Context().Value(WorkspaceRoleKey).(string); ok && role == "viewer" {
		http.Error(w, `{"error":"Forbidden: viewer cannot create folders"}`, http.StatusForbidden)
		return
	}

	var req struct {
		Name     string  `json:"name"`
		ParentID string  `json:"parentId,omitempty"`
		Icon     string  `json:"icon,omitempty"`
		Color    string  `json:"color,omitempty"`
		Order    float64 `json:"order,omitempty"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&req); err != nil || strings.TrimSpace(req.Name) == "" {
		http.Error(w, `{"error":"Invalid folder name"}`, http.StatusBadRequest)
		return
	}

	unlock := h.lockWorkspace(wsID)

	metaPath := h.getMetaPath(wsID)
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &meta)

	req.ParentID = normalizeFolderID(req.ParentID)
	// 若指定了 ParentID，驗證該父資料夾是否存在且未軟刪除
	if req.ParentID != "" {
		parentExists := false
		for _, f := range meta.Folders {
			if f.ID == req.ParentID && f.DeletedAt == 0 {
				parentExists = true
				break
			}
		}
		if !parentExists {
			unlock()
			http.Error(w, `{"error":"Parent folder does not exist"}`, http.StatusBadRequest)
			return
		}
	}

	folderID := "folder-" + uuid.New().String()[:8]
	newFolder := model.Folder{
		ID:       folderID,
		Name:     strings.TrimSpace(req.Name),
		ParentID: req.ParentID,
		Icon:     strings.TrimSpace(req.Icon),
		Color:    strings.TrimSpace(req.Color),
		Order:    req.Order,
	}
	meta.Folders = append(meta.Folders, newFolder)
	meta.UpdatedAt = time.Now().UnixMilli()
	_ = storage.WriteJSONAtomic(metaPath, meta)
	ownerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)

	// 鎖內零網路 I/O：先釋放工作區寫鎖再分派 R2 同步
	unlock()

	if h.R2Publisher != nil && ownerEmail != "" {
		r2Pub := h.R2Publisher
		folderCopy := newFolder
		dispatchR2Job(h.R2Queue, "folder:"+wsID+":"+folderCopy.ID, func(ctx context.Context) error {
			err := r2Pub.SyncWorkspaceFolder(ctx, ownerEmail, wsID, folderCopy.ID, folderCopy)
			logR2SyncErr("SyncWorkspaceFolder", wsID, folderCopy.ID, err)
			return err
		})
		dispatchWorkspaceMetaR2Sync(h.R2Queue, r2Pub, h.DataDir, wsID, ownerEmail)
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": newFolder,
	})
}

// collectFolderSubtreeIDs 收集目標資料夾及其所有子孫資料夾 ID（含防環保護）
func collectFolderSubtreeIDs(folders []model.Folder, rootFolderID string) []string {
	childrenByParent := make(map[string][]string)
	for _, f := range folders {
		if f.ID != "" && f.ID != "folder-root" && f.Name != "根目錄" && f.DeletedAt == 0 {
			pid := normalizeFolderID(f.ParentID)
			if pid != "" {
				childrenByParent[pid] = append(childrenByParent[pid], f.ID)
			}
		}
	}
	visited := make(map[string]bool)
	queue := []string{rootFolderID}
	var result []string
	for len(queue) > 0 {
		curr := queue[0]
		queue = queue[1:]
		if visited[curr] {
			continue
		}
		visited[curr] = true
		result = append(result, curr)
		for _, childID := range childrenByParent[curr] {
			if !visited[childID] {
				queue = append(queue, childID)
			}
		}
	}
	return result
}

// DeleteFolder 刪除資料夾：支援 mode=move_to_root（預設，保留文件移至未分類）與 mode=trash_docs（連同子樹內文件一併移至垃圾桶）
// 所有 R2 同步與刪除作業皆在釋放工作區寫鎖後執行，確保鎖內零網路 I/O。
func (h *DocHandler) DeleteFolder(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	folderID := chi.URLParam(r, "id")

	if role, ok := r.Context().Value(WorkspaceRoleKey).(string); ok && role == "viewer" {
		http.Error(w, `{"error":"Forbidden: viewer cannot delete folders"}`, http.StatusForbidden)
		return
	}

	if folderID == "folder-root" || folderID == "" {
		http.Error(w, `{"error":"Cannot delete root folder"}`, http.StatusBadRequest)
		return
	}

	mode := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("mode")))
	if mode != "trash_docs" {
		mode = "move_to_root"
	}

	type movedFolderDocR2 struct {
		doc           model.Document
		oldFolderID   string
		extraOldPaths []string
	}

	unlock := h.lockWorkspace(wsID)

	metaPath := h.getMetaPath(wsID)
	var meta model.WorkspaceMeta
	deletedFolderIDs := []string{folderID}
	trashedDocIDs := make([]string, 0)
	var r2CleanupItems []docR2CleanupItem
	var movedDocsForR2 []movedFolderDocR2
	var metaLoaded bool
	ownerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)

	if err := storage.ReadJSON(metaPath, &meta); err == nil {
		metaLoaded = true
		nowMs := time.Now().UnixMilli()

		if mode == "trash_docs" {
			deletedFolderIDs = collectFolderSubtreeIDs(meta.Folders, folderID)
			targetFolderSet := make(map[string]bool, len(deletedFolderIDs))
			for _, id := range deletedFolderIDs {
				targetFolderSet[id] = true
			}

			var newFolders []model.Folder
			for _, f := range meta.Folders {
				if !targetFolderSet[f.ID] && f.ID != "folder-root" && f.Name != "根目錄" {
					if targetFolderSet[f.ParentID] {
						f.ParentID = ""
					}
					newFolders = append(newFolders, f)
				}
			}
			meta.Folders = newFolders

			// 收集屬於目標資料夾子樹的頂層活躍文件（保留確定性順序；SubDoc 由 softDeleteDocCoreLocked 級聯處理）
			var candidateDocIDs []string
			for docID, summary := range meta.DocMeta {
				if summary.DeletedAt > 0 {
					continue
				}
				docPath := h.getDocPath(wsID, docID)
				var d model.Document
				docLoaded := storage.ReadJSON(docPath, &d) == nil
				inTargetFolder := targetFolderSet[normalizeFolderID(summary.FolderID)] || (docLoaded && targetFolderSet[normalizeFolderID(d.FolderID)])
				if !inTargetFolder {
					continue
				}
				if summary.IsSubDoc || strings.TrimSpace(summary.ParentDocID) != "" || (docLoaded && (d.IsSubDoc || strings.TrimSpace(d.ParentDocID) != "")) {
					continue
				}
				candidateDocIDs = append(candidateDocIDs, docID)
			}
			sort.Strings(candidateDocIDs)

			graphRemoveIDs := make(map[string]bool)
			trashedSet := make(map[string]bool)
			for _, docID := range candidateDocIDs {
				cascadedSubIDs, found := h.softDeleteDocCoreLocked(wsID, docID, nowMs, &meta, graphRemoveIDs, nil, &r2CleanupItems)
				if found {
					if !trashedSet[docID] {
						trashedDocIDs = append(trashedDocIDs, docID)
						trashedSet[docID] = true
					}
					for _, sid := range cascadedSubIDs {
						if !trashedSet[sid] {
							trashedDocIDs = append(trashedDocIDs, sid)
							trashedSet[sid] = true
						}
					}
				}
			}

			// 清理仍指向被刪除資料夾的剩餘文件／外部引用 SubDoc 之 FolderID，避免留下幽靈資料夾關聯
			movedFolderByDocID := make(map[string]string)
			for docID, summary := range meta.DocMeta {
				if summary.DeletedAt > 0 {
					continue
				}
				docPath := h.getDocPath(wsID, docID)
				var d model.Document
				docLoaded := storage.ReadJSON(docPath, &d) == nil
				if targetFolderSet[normalizeFolderID(summary.FolderID)] || (docLoaded && targetFolderSet[normalizeFolderID(d.FolderID)]) {
					summary.FolderID = ""
					summary.UpdatedAt = nowMs
					meta.DocMeta[docID] = summary
					movedFolderByDocID[docID] = ""
					if docLoaded {
						oldDocFolder := d.FolderID
						d.FolderID = ""
						d.UpdatedAt = nowMs
						_ = storage.WriteJSONAtomic(docPath, d)
						syncDocToIndex(h.DataDir, wsID, d, meta.OwnerEmail)
						movedDocsForR2 = append(movedDocsForR2, movedFolderDocR2{
							doc:           d,
							oldFolderID:   oldDocFolder,
							extraOldPaths: []string{"root"},
						})
					}
				}
			}

			meta.UpdatedAt = nowMs
			_ = storage.WriteJSONAtomic(metaPath, meta)
			h.updateGraphNodesFolderLocked(wsID, movedFolderByDocID)

			if len(graphRemoveIDs) > 0 {
				graphPath := h.getGraphPath(wsID)
				var graph model.GraphData
				if storage.ReadJSON(graphPath, &graph) == nil {
					removeDocIDsFromGraph(&graph, graphRemoveIDs)
					_ = storage.WriteJSONAtomic(graphPath, graph)
				}
			}
		} else {
			var newFolders []model.Folder
			for _, f := range meta.Folders {
				if f.ID != folderID && f.ID != "folder-root" && f.Name != "根目錄" {
					// 避免子資料夾懸空指向已刪除的父資料夾
					if f.ParentID == folderID {
						f.ParentID = ""
					}
					newFolders = append(newFolders, f)
				}
			}
			meta.Folders = newFolders

			movedFolderByDocID := make(map[string]string)
			// 將該資料夾內（含 Split-Brain 殘留於 doc.json）的文件重設至頂層（未分類），並刷新時間戳防止重啟被舊 R2 倒蓋
			for docID, summary := range meta.DocMeta {
				docPath := h.getDocPath(wsID, docID)
				var d model.Document
				docLoaded := storage.ReadJSON(docPath, &d) == nil
				inSummaryFolder := summary.FolderID == folderID
				inDocFolder := docLoaded && d.FolderID == folderID
				if inSummaryFolder || inDocFolder {
					summary.FolderID = ""
					summary.UpdatedAt = nowMs
					meta.DocMeta[docID] = summary
					movedFolderByDocID[docID] = ""

					if docLoaded {
						oldDocFolder := d.FolderID
						d.FolderID = ""
						d.UpdatedAt = nowMs
						_ = storage.WriteJSONAtomic(docPath, d)
						syncDocToIndex(h.DataDir, wsID, d, meta.OwnerEmail)
						movedDocsForR2 = append(movedDocsForR2, movedFolderDocR2{
							doc:           d,
							oldFolderID:   oldDocFolder,
							extraOldPaths: []string{folderID, "root"},
						})
					}
				}
			}
			meta.UpdatedAt = nowMs
			_ = storage.WriteJSONAtomic(metaPath, meta)
			h.updateGraphNodesFolderLocked(wsID, movedFolderByDocID)
		}
	}

	// 鎖內零網路 I/O：先釋放工作區鎖，再分派 R2 清理與同步
	unlock()

	if metaLoaded && h.R2Publisher != nil {
		r2Pub := h.R2Publisher
		if len(r2CleanupItems) > 0 {
			h.dispatchBatchDocR2Cleanup(wsID, ownerEmail, meta, r2CleanupItems)
		}
		if ownerEmail != "" {
			for _, mv := range movedDocsForR2 {
				mvCopy := mv
				dispatchR2Job(h.R2Queue, "doc:"+wsID+":"+mvCopy.doc.ID, func(ctx context.Context) error {
					syncErr := r2Pub.SyncWorkspaceDoc(ctx, ownerEmail, wsID, "", mvCopy.doc.ID, mvCopy.doc)
					logR2SyncErr("SyncWorkspaceDoc", wsID, mvCopy.doc.ID, syncErr)
					if syncErr == nil {
						oldCandidates := append([]string{mvCopy.oldFolderID}, mvCopy.extraOldPaths...)
						deleteDocOldR2Keys(ctx, r2Pub, ownerEmail, wsID, mvCopy.doc.ID, "", false, oldCandidates...)
					}
					return syncErr
				})
			}
			for _, delFID := range deletedFolderIDs {
				delFIDCopy := delFID
				dispatchR2Job(h.R2Queue, "folder-del:"+wsID+":"+delFIDCopy, func(ctx context.Context) error {
					err := r2Pub.DeleteWorkspaceFolder(ctx, ownerEmail, wsID, delFIDCopy)
					logR2SyncErr("DeleteWorkspaceFolder", wsID, delFIDCopy, err)
					return err
				})
			}
			if len(r2CleanupItems) == 0 {
				dispatchWorkspaceMetaR2Sync(h.R2Queue, r2Pub, h.DataDir, wsID, ownerEmail)
			}
		}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code":             0,
		"message":          "folder deleted",
		"mode":             mode,
		"deletedFolderIds": deletedFolderIDs,
		"trashedDocIds":    trashedDocIDs,
	})
}

// FindDocLocation 在全域所有工作區中檢索指定文檔；優先回傳活躍且已設為公開／具協作模式之匹配工作區，避免字典序前置私有檔遮蔽真正公開檔
func (h *DocHandler) FindDocLocation(docID string) (string, model.Document, error) {
	if !isSafeDocID(docID) {
		return "", model.Document{}, fmt.Errorf("invalid document id")
	}
	wsDir := filepath.Join(h.DataDir, "workspaces")
	entries, err := os.ReadDir(wsDir)
	if err != nil {
		return "", model.Document{}, err
	}

	var bestWsID string
	var bestDoc model.Document
	bestScore := -1

	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		wsID := entry.Name()
		if !isSafeDocID(wsID) {
			continue
		}
		docPath := h.getDocPath(wsID, docID)
		var doc model.Document
		if err := storage.ReadJSON(docPath, &doc); err != nil {
			continue
		}
		score := 0
		if doc.DeletedAt == 0 {
			score = 1
			if len(doc.Collaborators) > 0 {
				score = 2
			}
			if doc.IsPublic || doc.CollaborationMode == "link_edit" || doc.CollaborationMode == "link_view" {
				score = 3
			}
		}
		if score > bestScore {
			bestScore = score
			bestWsID = wsID
			bestDoc = doc
			if bestScore == 3 {
				break
			}
		}
	}
	if bestScore >= 0 {
		return bestWsID, bestDoc, nil
	}
	return "", model.Document{}, fmt.Errorf("document not found")
}

// findDocLocationForRequest 支援公開路由透過可選 ?ws=<wsID> 精準鎖定目標工作區；未指定時回退 FindDocLocation
func (h *DocHandler) findDocLocationForRequest(r *http.Request, docID string) (string, model.Document, int, error) {
	if r != nil {
		if reqWs := strings.TrimSpace(r.URL.Query().Get("ws")); reqWs != "" {
			if !isSafeDocID(reqWs) {
				return "", model.Document{}, http.StatusBadRequest, fmt.Errorf("invalid workspace id")
			}
			var doc model.Document
			if err := storage.ReadJSON(h.getDocPath(reqWs, docID), &doc); err != nil {
				return "", model.Document{}, http.StatusNotFound, err
			}
			return reqWs, doc, 0, nil
		}
	}
	wsID, doc, err := h.FindDocLocation(docID)
	if err != nil {
		return "", model.Document{}, http.StatusNotFound, err
	}
	return wsID, doc, 0, nil
}

func isPlaceholderCardTitle(raw string) bool {
	s := strings.TrimSpace(raw)
	switch s {
	case "", "新卡片", "未命名卡片", "未命名頁面", "未命名文件", "頁面標題", "無標題", "新關聯筆記", "卡片", "頁面":
		return true
	default:
		return false
	}
}

func isPlaceholderCardExcerpt(raw string) bool {
	s := strings.TrimSpace(raw)
	return s == "" ||
		strings.Contains(s, "頁面預覽將顯示在此處") ||
		strings.Contains(s, "按一下以新增內容") ||
		strings.Contains(s, "點擊深入進入")
}

func extractLinkBlockExcerpt(blk model.Block) string {
	if blk.Meta != nil {
		if title, ok := blk.Meta["linkTitle"].(string); ok {
			if trimmed := strings.TrimSpace(title); trimmed != "" {
				return trimmed
			}
		}
		if siteName, ok := blk.Meta["linkSiteName"].(string); ok {
			if trimmed := strings.TrimSpace(siteName); trimmed != "" {
				return trimmed
			}
		}
	}
	if content := strings.TrimSpace(blk.Content); content != "" {
		return content
	}
	if blk.Meta != nil {
		if rawURL, ok := blk.Meta["url"].(string); ok {
			if trimmed := strings.TrimSpace(rawURL); trimmed != "" {
				return trimmed
			}
		}
	}
	return ""
}

func extractDocPlainExcerpt(blocks []model.Block) string {
	for _, blk := range blocks {
		c := strings.TrimSpace(blk.Content)
		if blk.Type == "link" {
			c = extractLinkBlockExcerpt(blk)
		}
		if c != "" && !isPlaceholderCardExcerpt(c) {
			runes := []rune(c)
			if len(runes) > 60 {
				return string(runes[:60]) + "..."
			}
			return string(runes)
		}
	}
	return ""
}

// extractTodoSubDocExcerpt 從任務詳情子頁萃取最多 3 段非空區塊摘要並以「 · 」串接
func extractTodoSubDocExcerpt(blocks []model.Block) string {
	var parts []string
	for _, blk := range blocks {
		if blk.Type == "divider" || blk.Type == "page_break" {
			continue
		}
		var text string
		if blk.Type == "card" || blk.Type == "page" {
			if blk.Meta != nil {
				if ct, ok := blk.Meta["cardTitle"].(string); ok {
					text = strings.TrimSpace(ct)
				}
			}
			if text == "" {
				text = strings.TrimSpace(blk.Content)
			}
			if isPlaceholderCardTitle(text) {
				text = ""
			}
		} else if blk.Type == "link" {
			text = extractLinkBlockExcerpt(blk)
			if isPlaceholderCardExcerpt(text) {
				text = ""
			}
		} else {
			text = strings.TrimSpace(blk.Content)
			if isPlaceholderCardExcerpt(text) {
				text = ""
			}
		}
		if text == "" {
			continue
		}
		parts = append(parts, text)
		if len(parts) >= 3 {
			break
		}
	}
	if len(parts) == 0 {
		return ""
	}
	joined := strings.Join(parts, " · ")
	runes := []rune(joined)
	if len(runes) > 90 {
		return string(runes[:90]) + "..."
	}
	return joined
}

// isSubDocCarrierBlock 判斷區塊是否可攜帶真實子文檔（卡片、子頁面，或轉換為詳情頁的待辦任務）
func isSubDocCarrierBlock(blk model.Block) bool {
	if blk.Meta == nil {
		return false
	}
	grp, _ := blk.Meta["group"].(string)
	if blk.Type == "card" || blk.Type == "page" || grp == "card" || grp == "page" {
		return true
	}
	if blk.Type == "todo" {
		subID, _ := blk.Meta["subDocId"].(string)
		return strings.TrimSpace(subID) != ""
	}
	return false
}

// syncSubDocTitleToParent 在工作區鎖定期間將子頁/卡片/任務詳情頁的最新標題與摘錄回寫父文件對應區塊；
// 若父文件本身已公開，同步重渲染靜態公開頁並回傳待鎖釋放後執行的 R2 上傳任務。
func (h *DocHandler) syncSubDocTitleToParent(wsID string, childDoc model.Document, prevTitle, excerpt string) []func() {
	parentID := strings.TrimSpace(childDoc.ParentDocID)
	if parentID == "" {
		var meta model.WorkspaceMeta
		if storage.ReadJSON(h.getMetaPath(wsID), &meta) == nil {
			if summary, ok := meta.DocMeta[childDoc.ID]; ok {
				parentID = strings.TrimSpace(summary.ParentDocID)
			}
		}
	}
	if parentID == "" || parentID == childDoc.ID || !isSafeDocID(parentID) {
		return nil
	}

	parentPath := h.getDocPath(wsID, parentID)
	var parentDoc model.Document
	if storage.ReadJSON(parentPath, &parentDoc) != nil {
		return nil
	}

	hasValidTitle := !isPlaceholderCardTitle(childDoc.Title)
	cleanPrev := strings.TrimSpace(prevTitle)
	todoExcerpt := extractTodoSubDocExcerpt(childDoc.Blocks)
	changed := false
	for i := range parentDoc.Blocks {
		blk := &parentDoc.Blocks[i]
		if !isSubDocCarrierBlock(*blk) {
			continue
		}
		subID, _ := blk.Meta["subDocId"].(string)
		if subID != childDoc.ID {
			continue
		}
		if hasValidTitle {
			if isPlaceholderCardTitle(blk.Content) || (cleanPrev != "" && strings.TrimSpace(blk.Content) == cleanPrev) {
				if blk.Content != childDoc.Title {
					blk.Content = childDoc.Title
					changed = true
				}
			}
			currCardTitle, _ := blk.Meta["cardTitle"].(string)
			if isPlaceholderCardTitle(currCardTitle) || (cleanPrev != "" && strings.TrimSpace(currCardTitle) == cleanPrev) {
				if currCardTitle != childDoc.Title {
					blk.Meta["cardTitle"] = childDoc.Title
					changed = true
				}
			}
		}
		if blk.Type == "todo" {
			currExcerpt, _ := blk.Meta["cardExcerpt"].(string)
			if currExcerpt != todoExcerpt {
				blk.Meta["cardExcerpt"] = todoExcerpt
				changed = true
			}
		} else if hasValidTitle && excerpt != "" {
			currExcerpt, _ := blk.Meta["cardExcerpt"].(string)
			if isPlaceholderCardExcerpt(currExcerpt) {
				blk.Meta["cardExcerpt"] = excerpt
				changed = true
			}
		}
	}

	if !changed {
		return nil
	}

	parentDoc.UpdatedAt = time.Now().UnixMilli()
	var postJobs []func()
	if parentDoc.IsPublic && parentDoc.DeletedAt == 0 {
		if pubJob, pubErr := h.stageLocalPublicDocLocked(wsID, &parentDoc); pubErr == nil && pubJob != nil {
			postJobs = append(postJobs, pubJob)
		}
	}
	_ = storage.WriteJSONAtomic(parentPath, parentDoc)
	syncDocToIndex(h.DataDir, wsID, parentDoc, ResolveWorkspaceOwnerEmail(h.DataDir, wsID))
	if h.R2Publisher != nil {
		if ownerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID); ownerEmail != "" {
			r2Pub := h.R2Publisher
			parentSnap := parentDoc
			postJobs = append(postJobs, func() {
				dispatchR2Job(h.R2Queue, "doc:"+wsID+":"+parentSnap.ID, func(ctx context.Context) error {
					syncErr := r2Pub.SyncWorkspaceDoc(ctx, ownerEmail, wsID, parentSnap.FolderID, parentSnap.ID, parentSnap)
					logR2SyncErr("SyncWorkspaceDoc", wsID, parentSnap.ID, syncErr)
					return syncErr
				})
			})
		}
	}
	return postJobs
}

// RefreshStalePublicDocs 掃描所有工作區中已公開且未刪除的文件，若本機靜態 HTML 缺失、
// 渲染版本落後於 PublicHTMLRenderVersion，或修改時間早於文件 UpdatedAt，
// 即以最新渲染引擎重編並於鎖外推送至 Cloudflare R2（同時刷新 Cache-Control）。
func (h *DocHandler) RefreshStalePublicDocs(ctx context.Context) int {
	wsBaseDir := filepath.Join(h.DataDir, "workspaces")
	wsEntries, err := os.ReadDir(wsBaseDir)
	if err != nil {
		return 0
	}

	versionMarker := fmt.Sprintf(`content="%s"`, PublicHTMLRenderVersion)
	refreshed := 0

	for _, wsEntry := range wsEntries {
		if ctx != nil && ctx.Err() != nil {
			break
		}
		if !wsEntry.IsDir() || !isSafeDocID(wsEntry.Name()) {
			continue
		}
		wsID := wsEntry.Name()
		docsDir := filepath.Join(wsBaseDir, wsID, "docs")

		// 先以讀鎖篩選需要重新渲染的公開文件 ID，避免長時間持有寫鎖
		var staleDocIDs []string
		rUnlock := h.rLockWorkspace(wsID)
		docEntries, readErr := os.ReadDir(docsDir)
		if readErr == nil {
			for _, de := range docEntries {
				if de.IsDir() || !strings.HasSuffix(de.Name(), ".json") {
					continue
				}
				docID := strings.TrimSuffix(de.Name(), ".json")
				if !isSafeDocID(docID) {
					continue
				}
				var doc model.Document
				if storage.ReadJSON(filepath.Join(docsDir, de.Name()), &doc) != nil {
					continue
				}
				if !doc.IsPublic || doc.DeletedAt > 0 {
					continue
				}
				rawSlug := strings.TrimSpace(doc.PublicSlug)
				if rawSlug == "" {
					rawSlug = doc.ID
				}
				slug := publish.SanitizeSlug(rawSlug)
				htmlPath := filepath.Join(wsBaseDir, wsID, "public", slug+".html")
				needsRefresh := false
				info, statErr := os.Stat(htmlPath)
				if statErr != nil {
					needsRefresh = true
				} else if doc.UpdatedAt > 0 && info.ModTime().UnixMilli() < doc.UpdatedAt {
					needsRefresh = true
				} else if htmlBytes, err := os.ReadFile(htmlPath); err != nil || !strings.Contains(string(htmlBytes), versionMarker) {
					needsRefresh = true
				}
				if needsRefresh {
					staleDocIDs = append(staleDocIDs, docID)
				}
			}
		}
		rUnlock()

		for _, docID := range staleDocIDs {
			if ctx != nil && ctx.Err() != nil {
				break
			}
			var pubJob func()
			wUnlock := h.lockWorkspace(wsID)
			docPath := h.getDocPath(wsID, docID)
			var freshDoc model.Document
			if storage.ReadJSON(docPath, &freshDoc) == nil && freshDoc.IsPublic && freshDoc.DeletedAt == 0 {
				prevSlug := freshDoc.PublicSlug
				prevURL := freshDoc.PublicURL
				job, stageErr := h.stageLocalPublicDocLocked(wsID, &freshDoc)
				if stageErr == nil {
					pubJob = job
					refreshed++
					if freshDoc.PublicSlug != prevSlug || freshDoc.PublicURL != prevURL {
						_ = storage.WriteJSONAtomic(docPath, freshDoc)
					}
				} else {
					log.Printf("[RefreshStalePublicDocs Warning] ws=%s doc=%s err=%v", wsID, docID, stageErr)
				}
			}
			wUnlock()

			if pubJob != nil {
				pubJob()
			}
		}
	}

	if refreshed > 0 {
		log.Printf("[Nraft.do] 🔄 公開靜態頁自動升級同步完成：已重新渲染 %d 篇公開文件 (%s)", refreshed, PublicHTMLRenderVersion)
	}
	return refreshed
}

// sanitizeDocForPublicView 對外回傳公開檢視副本時剝除敏感元資料（不動磁碟原始文件）
// 始終移除 Collaborators；若請求者非工作區成員或擁有者，亦剝除 OwnerEmail
func sanitizeDocForPublicView(d model.Document, stripOwnerEmail bool) model.Document {
	d.Collaborators = nil
	if stripOwnerEmail {
		d.OwnerEmail = ""
	}
	return d
}

// resolvePublicAncestorChain 沿 ParentDocID 與 workspace meta 往上查找未軟刪除的可見祖先鏈，
// 並判定目標文檔是否可從公開分享的祖先文檔繼承檢視權限
func (h *DocHandler) resolvePublicAncestorChain(wsID string, targetDoc model.Document, reqWsRole, reqUserEmail string) (bool, []map[string]string) {
	if targetDoc.DeletedAt > 0 {
		return false, nil
	}
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(h.getMetaPath(wsID), &meta)

	visited := map[string]bool{targetDoc.ID: true}
	var rawChain []model.Document
	currParentID := strings.TrimSpace(targetDoc.ParentDocID)
	if currParentID == "" {
		if summary, ok := meta.DocMeta[targetDoc.ID]; ok {
			currParentID = strings.TrimSpace(summary.ParentDocID)
		}
	}

	hasPublicAncestor := false
	for steps := 0; currParentID != "" && isSafeDocID(currParentID) && !visited[currParentID] && steps < 16; steps++ {
		visited[currParentID] = true
		var parentDoc model.Document
		if storage.ReadJSON(h.getDocPath(wsID, currParentID), &parentDoc) != nil {
			break
		}
		if parentDoc.DeletedAt > 0 {
			break
		}
		rawChain = append(rawChain, parentDoc)
		if GetDocUserRole(reqWsRole, reqUserEmail, parentDoc) != "" {
			hasPublicAncestor = true
		}
		nextParentID := strings.TrimSpace(parentDoc.ParentDocID)
		if nextParentID == "" {
			if summary, ok := meta.DocMeta[parentDoc.ID]; ok {
				nextParentID = strings.TrimSpace(summary.ParentDocID)
			}
		}
		currParentID = nextParentID
	}

	// 由頂層祖先往下只保留連續可見（含自身或上層已授權）的麵包屑鏈
	ancestors := make([]map[string]string, 0, len(rawChain))
	seenVisible := false
	for i := len(rawChain) - 1; i >= 0; i-- {
		anc := rawChain[i]
		if !seenVisible && GetDocUserRole(reqWsRole, reqUserEmail, anc) == "" {
			continue
		}
		seenVisible = true
		title := strings.TrimSpace(anc.Title)
		if title == "" {
			title = "無標題"
		}
		ancestors = append(ancestors, map[string]string{
			"id":    anc.ID,
			"title": title,
		})
	}
	return hasPublicAncestor, ancestors
}

// collectPublicSubDocs 收集授權公開主文件內嵌 card/page 所指涉的子文件預覽資料（最多 2 層、上限 50 篇）
// 嚴格校驗 isSafeDocID 與子母歸屬或公開權限，防範以任意 subDocId 讀取同工作區私密頂層文件。
func (h *DocHandler) collectPublicSubDocs(wsID string, rootDoc model.Document, meta model.WorkspaceMeta, reqWsRole, reqUserEmail string, stripOwnerEmail bool) map[string]model.Document {
	subDocs := make(map[string]model.Document)
	type queueItem struct {
		doc   model.Document
		depth int
	}
	visited := map[string]bool{rootDoc.ID: true}
	queue := []queueItem{{doc: rootDoc, depth: 0}}

	for len(queue) > 0 && len(subDocs) < 50 {
		curr := queue[0]
		queue = queue[1:]
		if curr.depth >= 2 {
			continue
		}
		for _, blk := range curr.doc.Blocks {
			if !isSubDocCarrierBlock(blk) {
				continue
			}
			subID, _ := blk.Meta["subDocId"].(string)
			subID = strings.TrimSpace(subID)
			if !isSafeDocID(subID) || visited[subID] {
				continue
			}
			visited[subID] = true

			var child model.Document
			if storage.ReadJSON(h.getDocPath(wsID, subID), &child) != nil {
				continue
			}
			if child.DeletedAt > 0 {
				continue
			}

			// 權限與子母歸屬檢查：
			// 僅允許 (1) 工作區成員、(2) 明確受邀協作者／擁有者、(3) 明確設為 link_view/link_edit 的公開連結文件，
			// 或 (4) 確實隸屬於當前父文件之子頁（嚴格禁止僅因 AutoPublishDoc 預設 IsPublic=true 就透過任意 subDocId 偷窺同區頂層文件）
			canAccess := reqWsRole == "owner" || reqWsRole == "editor" || reqWsRole == "viewer"
			if !canAccess && reqUserEmail != "" {
				if child.OwnerEmail != "" && strings.EqualFold(child.OwnerEmail, reqUserEmail) {
					canAccess = true
				} else {
					for _, c := range child.Collaborators {
						if strings.EqualFold(c.Email, reqUserEmail) {
							canAccess = true
							break
						}
					}
				}
			}
			if !canAccess && (child.CollaborationMode == "link_view" || child.CollaborationMode == "link_edit") {
				canAccess = true
			}
			if !canAccess {
				summary, hasSummary := meta.DocMeta[subID]
				childParent := strings.TrimSpace(child.ParentDocID)
				if childParent == "" && hasSummary {
					childParent = strings.TrimSpace(summary.ParentDocID)
				}
				isSub := child.IsSubDoc || (hasSummary && summary.IsSubDoc)
				if childParent == curr.doc.ID || (childParent == "" && isSub) {
					canAccess = true
				}
			}
			if !canAccess {
				continue
			}

			cleanChild := sanitizeDocForPublicView(child, stripOwnerEmail)
			subDocs[subID] = cleanChild
			if len(subDocs) >= 50 {
				break
			}
			queue = append(queue, queueItem{doc: cleanChild, depth: curr.depth + 1})
		}
	}
	return subDocs
}

// GetPublicSharedDoc 公開協作/分享連結讀取端點 (支援 link_edit 與 link_view)
func (h *DocHandler) GetPublicSharedDoc(w http.ResponseWriter, r *http.Request) {
	docID := chi.URLParam(r, "id")
	if !isSafeDocID(docID) {
		http.Error(w, `{"error":"Invalid document ID"}`, http.StatusBadRequest)
		return
	}

	wsID, doc, statusCode, err := h.findDocLocationForRequest(r, docID)
	if err != nil {
		if statusCode == http.StatusBadRequest {
			http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		} else {
			http.Error(w, `{"error":"Document not found"}`, http.StatusNotFound)
		}
		return
	}
	if doc.DeletedAt > 0 {
		http.Error(w, `{"error":"Document not found"}`, http.StatusNotFound)
		return
	}

	// 嘗試從 Authorization Header 取得使用者資訊 (選用；嚴格檢核工作階段撤銷版本)
	var reqUserEmail string
	var reqWsRole string
	authHeader := r.Header.Get("Authorization")
	if strings.HasPrefix(authHeader, "Bearer ") {
		tokenStr := strings.TrimPrefix(authHeader, "Bearer ")
		if claims, err := ValidateActiveToken(h.DataDir, tokenStr); err == nil && claims != nil {
			reqWsRole, reqUserEmail, _ = GetWorkspaceUserRole(h.DataDir, claims.UserID, wsID)
		}
	}

	rUnlock := h.rLockWorkspace(wsID)
	defer rUnlock()

	// 加鎖後重讀並防禦性對齊權威 FolderID
	var freshDoc model.Document
	if storage.ReadJSON(h.getDocPath(wsID, docID), &freshDoc) == nil {
		doc = freshDoc
	}
	if doc.DeletedAt > 0 {
		http.Error(w, `{"error":"Document not found"}`, http.StatusNotFound)
		return
	}
	var pubMeta model.WorkspaceMeta
	if storage.ReadJSON(h.getMetaPath(wsID), &pubMeta) == nil {
		doc.FolderID = resolveAuthoritativeDocFolderID(&pubMeta, docID, doc.FolderID)
	} else {
		doc.FolderID = normalizeFolderID(doc.FolderID)
	}

	// 權限檢查 (透過 GetDocUserRole 綜合判定；若子頁面未獨立開啟公開，則檢查是否掛載於公開祖先下)
	effectiveRole := GetDocUserRole(reqWsRole, reqUserEmail, doc)
	hasPublicAncestor, ancestors := h.resolvePublicAncestorChain(wsID, doc, reqWsRole, reqUserEmail)
	if effectiveRole == "" && hasPublicAncestor {
		effectiveRole = "viewer"
	}

	if effectiveRole == "" {
		http.Error(w, `{"error":"Forbidden: 此文章僅限受邀成員檢視或編輯"}`, http.StatusForbidden)
		return
	}

	isPrivilegedViewer := reqWsRole == "owner" || reqWsRole == "editor" || reqWsRole == "viewer" ||
		(reqUserEmail != "" && doc.OwnerEmail != "" && strings.EqualFold(doc.OwnerEmail, reqUserEmail))
	stripOwnerEmail := !isPrivilegedViewer

	subDocs := h.collectPublicSubDocs(wsID, doc, pubMeta, reqWsRole, reqUserEmail, stripOwnerEmail)
	cleanDoc := sanitizeDocForPublicView(doc, stripOwnerEmail)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"document":    cleanDoc,
			"workspaceId": wsID,
			"role":        effectiveRole,
			"subDocs":     subDocs,
			"ancestors":   ancestors,
		},
	})
}

// SavePublicSharedDoc 公開協作/分享連結內文更新端點 (支援 link_edit)，同步重算標籤、圖譜、SQLite 索引與已公開靜態頁
func (h *DocHandler) SavePublicSharedDoc(w http.ResponseWriter, r *http.Request) {
	docID := chi.URLParam(r, "id")
	if !isSafeDocID(docID) {
		http.Error(w, `{"error":"Invalid document ID"}`, http.StatusBadRequest)
		return
	}

	wsID, existingDoc, statusCode, err := h.findDocLocationForRequest(r, docID)
	if err != nil {
		if statusCode == http.StatusBadRequest {
			http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		} else {
			http.Error(w, `{"error":"Document not found"}`, http.StatusNotFound)
		}
		return
	}

	// 嘗試從 Authorization Header 取得使用者資訊 (選用；嚴格檢核工作階段撤銷版本)
	var reqUserEmail string
	var reqWsRole string
	authHeader := r.Header.Get("Authorization")
	if strings.HasPrefix(authHeader, "Bearer ") {
		tokenStr := strings.TrimPrefix(authHeader, "Bearer ")
		if claims, err := ValidateActiveToken(h.DataDir, tokenStr); err == nil && claims != nil {
			reqWsRole, reqUserEmail, _ = GetWorkspaceUserRole(h.DataDir, claims.UserID, wsID)
		}
	}

	effectiveRole := GetDocUserRole(reqWsRole, reqUserEmail, existingDoc)
	if effectiveRole != "owner" && effectiveRole != "editor" {
		http.Error(w, `{"error":"Forbidden: 您沒有編輯此文章的權限"}`, http.StatusForbidden)
		return
	}

	var payload model.Document
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20)).Decode(&payload); err != nil {
		http.Error(w, `{"error":"Invalid request payload"}`, http.StatusBadRequest)
		return
	}

	unlock := h.lockWorkspace(wsID)

	// 加鎖後重新讀取磁碟最新文件並複驗寫入權限（防止權限降級或刪除造成的 TOCTOU 越權寫入）
	docPath := h.getDocPath(wsID, docID)
	var freshDoc model.Document
	if err := storage.ReadJSON(docPath, &freshDoc); err != nil {
		unlock()
		http.Error(w, `{"error":"Document not found"}`, http.StatusNotFound)
		return
	}
	existingDoc = freshDoc
	if existingDoc.DeletedAt > 0 {
		unlock()
		http.Error(w, `{"error":"Document not found"}`, http.StatusNotFound)
		return
	}
	if freshRole := GetDocUserRole(reqWsRole, reqUserEmail, existingDoc); freshRole != "owner" && freshRole != "editor" {
		unlock()
		http.Error(w, `{"error":"Forbidden: 您沒有編輯此文章的權限"}`, http.StatusForbidden)
		return
	}

	// 保留關鍵欄位，並對齊權威 FolderID 防 Split-Brain 回寫，更新內文與標題
	oldRawFolder := existingDoc.FolderID
	var existingMeta model.WorkspaceMeta
	if storage.ReadJSON(h.getMetaPath(wsID), &existingMeta) == nil {
		existingDoc.FolderID = resolveAuthoritativeDocFolderID(&existingMeta, docID, existingDoc.FolderID)
	} else {
		existingDoc.FolderID = normalizeFolderID(existingDoc.FolderID)
	}
	prevTitle := existingDoc.Title
	prevBlocks := existingDoc.Blocks
	oldSubDocIDs := extractBlockSubDocIDs(existingDoc)
	existingDoc.Title = payload.Title
	existingDoc.Blocks = payload.Blocks
	existingDoc.Tags = payload.Tags
	existingDoc.UpdatedAt = time.Now().UnixMilli()
	existingDoc.Revision++
	existingDoc.IsTask = payload.IsTask
	existingDoc.TaskChecked = payload.TaskChecked
	if payload.TaskCategory != "" {
		existingDoc.TaskCategory = payload.TaskCategory
	}

	// 重新解析出邊 (OutgoingLinks)、內文 #標籤 (Tags) 與摘錄（修復 #11-20；同步剔除已自內文移除之 #標籤）
	excerpt := populateDocDerivedFieldsWithPrevBlocks(&existingDoc, prevBlocks)

	// 若該文件已顯式發佈 (IsPublic == true)，同步重渲染本地靜態頁並排入鎖外 R2 更新
	var postR2Jobs []func()
	if existingDoc.IsPublic && existingDoc.DeletedAt == 0 {
		if pubJob, pubErr := h.stageLocalPublicDocLocked(wsID, &existingDoc); pubErr == nil && pubJob != nil {
			postR2Jobs = append(postR2Jobs, pubJob)
		}
	}

	// 儲存至磁碟
	if err := storage.WriteJSONAtomic(docPath, existingDoc); err != nil {
		unlock()
		http.Error(w, `{"error":"Failed to save document"}`, http.StatusInternalServerError)
		return
	}

	// 同步更新 WorkspaceMeta、圖譜、SQLite 索引、新引用之 SubDoc 標記與父文件子卡片標題
	h.SyncMetaAndGraph(wsID, existingDoc, excerpt)
	if parentJobs := h.syncSubDocTitleToParent(wsID, existingDoc, prevTitle, excerpt); len(parentJobs) > 0 {
		postR2Jobs = append(postR2Jobs, parentJobs...)
	}
	deletedSubDocIDs, restoredSubDocIDs, subR2Jobs := h.reconcileSavedDocSubDocsLocked(wsID, existingDoc, true, oldSubDocIDs)
	postR2Jobs = append(postR2Jobs, subR2Jobs...)

	ownerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
	docSnap := existingDoc
	unlock()

	// 鎖外執行所有 R2 同步任務
	for _, job := range postR2Jobs {
		job()
	}
	if h.R2Publisher != nil && ownerEmail != "" {
		r2Pub := h.R2Publisher
		oldFolderCopy := oldRawFolder
		dispatchR2Job(h.R2Queue, "doc:"+wsID+":"+docID, func(ctx context.Context) error {
			syncErr := r2Pub.SyncWorkspaceDoc(ctx, ownerEmail, wsID, docSnap.FolderID, docID, docSnap)
			logR2SyncErr("SyncWorkspaceDoc", wsID, docID, syncErr)
			if syncErr == nil && r2DocFolderSegment(oldFolderCopy) != r2DocFolderSegment(docSnap.FolderID) {
				deleteDocOldR2Keys(ctx, r2Pub, ownerEmail, wsID, docID, docSnap.FolderID, false, oldFolderCopy, "root")
			}
			return syncErr
		})
		dispatchWorkspaceMetaR2Sync(h.R2Queue, r2Pub, h.DataDir, wsID, ownerEmail)
	}

	isPrivilegedViewer := reqWsRole == "owner" || reqWsRole == "editor" || reqWsRole == "viewer" ||
		(reqUserEmail != "" && existingDoc.OwnerEmail != "" && strings.EqualFold(existingDoc.OwnerEmail, reqUserEmail))
	respDoc := sanitizeDocForPublicView(existingDoc, !isPrivilegedViewer)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code":              0,
		"data":              respDoc,
		"deletedSubDocIds":  deletedSubDocIDs,
		"restoredSubDocIds": restoredSubDocIDs,
	})
}

// SharedDocItem 與我共享的文檔項目結構
type SharedDocItem struct {
	ID                string   `json:"id"`
	WorkspaceID       string   `json:"workspaceId"`
	WorkspaceName     string   `json:"workspaceName"`
	Title             string   `json:"title"`
	OwnerEmail        string   `json:"ownerEmail"`
	OwnerName         string   `json:"ownerName"`
	MyRole            string   `json:"myRole"` // "editor" | "viewer"
	CollaborationMode string   `json:"collaborationMode"`
	CreatedAt         int64    `json:"createdAt"`
	UpdatedAt         int64    `json:"updatedAt"`
	Excerpt           string   `json:"excerpt,omitempty"`
	Tags              []string `json:"tags,omitempty"`
	IsPublic          bool     `json:"isPublic"`
	PublicURL         string   `json:"publicUrl,omitempty"`
}

// ListSharedWithMeDocs 取得當前使用者被其他帳戶分享、可編輯或閱讀的所有文件
func (h *DocHandler) ListSharedWithMeDocs(w http.ResponseWriter, r *http.Request) {
	userID := auth.GetUserID(r)
	if userID == "" {
		http.Error(w, `{"error":"Unauthorized"}`, http.StatusUnauthorized)
		return
	}

	user, userEmail := ResolveUserByID(h.DataDir, userID)
	if user == nil || userEmail == "" {
		http.Error(w, `{"error":"User not found"}`, http.StatusNotFound)
		return
	}
	userEmail = strings.ToLower(strings.TrimSpace(userEmail))

	var sharedDocs []SharedDocItem
	seenDocs := make(map[string]bool)

	// 遍歷磁碟上所有的工作區目錄
	wsBaseDir := filepath.Join(h.DataDir, "workspaces")
	entries, err := os.ReadDir(wsBaseDir)
	if err == nil {
		for _, entry := range entries {
			if !entry.IsDir() {
				continue
			}
			wsID := entry.Name()
			if !isSafeDocID(wsID) {
				continue
			}

			// 先於無鎖下解析工作區角色，避免 rLockWorkspace 內重入寫鎖造成死鎖
			wsRole, _, _ := GetWorkspaceUserRole(h.DataDir, userID, wsID)

			rUnlock := h.rLockWorkspace(wsID)
			metaPath := filepath.Join(wsBaseDir, wsID, "meta.json")
			var meta model.WorkspaceMeta
			if err := storage.ReadJSON(metaPath, &meta); err != nil {
				rUnlock()
				continue
			}

			wsName := meta.Name
			if wsName == "" {
				wsName = "工作區"
			}

			isOtherUserWorkspace := meta.OwnerEmail != "" && !strings.EqualFold(meta.OwnerEmail, userEmail)

			// 讀取該工作區下的所有文檔
			docsDir := filepath.Join(wsBaseDir, wsID, "docs")
			docEntries, dErr := os.ReadDir(docsDir)
			if dErr != nil {
				rUnlock()
				continue
			}

			for _, dEntry := range docEntries {
				if !strings.HasSuffix(dEntry.Name(), ".json") {
					continue
				}
				docID := strings.TrimSuffix(dEntry.Name(), ".json")
				if seenDocs[docID] {
					continue
				}

				docPath := filepath.Join(docsDir, dEntry.Name())
				var doc model.Document
				if err := storage.ReadJSON(docPath, &doc); err != nil {
					continue
				}

				// 排除已軟刪除文件與嵌入式子頁／卡片（不讓垃圾桶與子卡片混入與我共享清單）
				if doc.DeletedAt > 0 || doc.IsSubDoc || strings.TrimSpace(doc.ParentDocID) != "" {
					continue
				}
				if summary, ok := meta.DocMeta[docID]; ok && (summary.DeletedAt > 0 || summary.IsSubDoc || strings.TrimSpace(summary.ParentDocID) != "") {
					continue
				}

				// 排除自己擁有的文檔（自己是擁有者不是「被他人分享」）
				if doc.OwnerEmail != "" && strings.EqualFold(doc.OwnerEmail, userEmail) {
					continue
				}

				// 判斷當前使用者對此文檔的明確受邀共享權限 (editor / viewer)
				// 嚴禁向無關登入用戶主動推送他人工作區的 link_view / link_edit 公開連結文件
				myRole := ""

				// 1. 檢查 doc.Collaborators 中是否有當前使用者的 Email
				for _, c := range doc.Collaborators {
					if strings.EqualFold(c.Email, userEmail) {
						myRole = c.Role
						if myRole == "" {
							myRole = "editor"
						}
						break
					}
				}

				// 2. 若不在單篇協作者清單，但使用者是該他人工作區的受邀成員 (wsRole != "")
				if myRole == "" && isOtherUserWorkspace && wsRole != "" {
					if wsRole == "viewer" {
						myRole = "viewer"
					} else {
						myRole = "editor"
					}
				}

				// 若有被分享的權限，納入清單
				if myRole != "" {
					seenDocs[docID] = true
					ownerEmail := doc.OwnerEmail
					if ownerEmail == "" {
						ownerEmail = meta.OwnerEmail
					}
					ownerName := ownerEmail
					if atIdx := strings.Index(ownerName, "@"); atIdx > 0 {
						ownerName = ownerName[:atIdx]
					}

					// 內文摘要萃取
					excerpt := ""
					var sb strings.Builder
					for _, b := range doc.Blocks {
						piece := b.Content
						if b.Type == "link" {
							piece = extractLinkBlockExcerpt(b)
						}
						if piece != "" {
							sb.WriteString(piece)
							sb.WriteString(" ")
							if sb.Len() > 120 {
								break
							}
						}
					}
					raw := strings.TrimSpace(sb.String())
					runes := []rune(raw)
					if len(runes) > 100 {
						excerpt = string(runes[:100]) + "..."
					} else {
						excerpt = raw
					}

					title := doc.Title
					if strings.TrimSpace(title) == "" || strings.TrimSpace(title) == "未命名筆記" {
						title = "未命名頁面"
					}

					sharedDocs = append(sharedDocs, SharedDocItem{
						ID:                doc.ID,
						WorkspaceID:       wsID,
						WorkspaceName:     wsName,
						Title:             title,
						OwnerEmail:        ownerEmail,
						OwnerName:         ownerName,
						MyRole:            myRole,
						CollaborationMode: doc.CollaborationMode,
						CreatedAt:         doc.CreatedAt,
						UpdatedAt:         doc.UpdatedAt,
						Excerpt:           excerpt,
						Tags:              doc.Tags,
						IsPublic:          doc.IsPublic,
						PublicURL:         doc.PublicURL,
					})
				}
			}
			rUnlock()
		}
	}

	// 按 UpdatedAt 降序排列，相同時間以 ID 升序作為決定性 tie-breaker
	sort.Slice(sharedDocs, func(i, j int) bool {
		if sharedDocs[i].UpdatedAt != sharedDocs[j].UpdatedAt {
			return sharedDocs[i].UpdatedAt > sharedDocs[j].UpdatedAt
		}
		return sharedDocs[i].ID < sharedDocs[j].ID
	})

	if sharedDocs == nil {
		sharedDocs = []SharedDocItem{}
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": sharedDocs,
	})
}

// isSafeDocID 嚴格白名單驗證識別字：僅允許 ASCII 英數字、'_'、'-' 及單點 '.'（長度 1..128，不以 '.' 開頭，禁止 ".."、':'、'/'、'\'、'%'、空白與控制字元）
func isSafeDocID(id string) bool {
	if len(id) == 0 || len(id) > 128 {
		return false
	}
	if id[0] == '.' || strings.Contains(id, "..") {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		isAlphaNum := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
		if !isAlphaNum && c != '_' && c != '-' && c != '.' {
			return false
		}
	}
	return true
}

// isSafePublicSlugSegment 驗證本地公開靜態頁檔名段（嚴格白名單：允許安全 ASCII 識別字或經清洗之 Unicode 字母/數字與 '_-.', 徹底禁止路徑穿越與控制字元）
func isSafePublicSlugSegment(slug string) bool {
	if isSafeDocID(slug) {
		return true
	}
	if slug == "" || len(slug) > 240 || slug[0] == '.' || strings.Contains(slug, "..") {
		return false
	}
	if strings.ContainsAny(slug, "/\\:%*?\"<>|\x00 \t\r\n") {
		return false
	}
	runeCount := 0
	for _, r := range slug {
		runeCount++
		if runeCount > 128 {
			return false
		}
		if r < 0x20 || r == 0x7f {
			return false
		}
		if !(unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_' || r == '-' || r == '.') {
			return false
		}
	}
	return filepath.Base(slug) == slug
}

// safeDeleteLocalPublicHTML 安全刪除指定工作區 public 目錄下之單一靜態 .html 檔，徹底防範透過未清洗 PublicSlug 達成任意路徑穿越刪檔
func safeDeleteLocalPublicHTML(dataDir, wsID, slug string) {
	if !isSafeDocID(wsID) || !isSafePublicSlugSegment(slug) {
		return
	}
	publicDir := filepath.Clean(filepath.Join(dataDir, "workspaces", wsID, "public"))
	targetPath := filepath.Clean(filepath.Join(publicDir, slug+".html"))
	rel, err := filepath.Rel(publicDir, targetPath)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, "..") || strings.ContainsAny(rel, "/\\") {
		return
	}
	_ = storage.DeleteFile(targetPath)
}

// extractBlockSubDocIDs 提取文檔區塊中所有卡片/子頁/任務詳情頁引用的有效 subDocId（去重、安全驗證且排除自身）
func extractBlockSubDocIDs(doc model.Document) []string {
	seen := make(map[string]bool)
	var ids []string
	for _, blk := range doc.Blocks {
		if !isSubDocCarrierBlock(blk) {
			continue
		}
		subID, _ := blk.Meta["subDocId"].(string)
		subID = strings.TrimSpace(subID)
		if !isSafeDocID(subID) || subID == doc.ID || seen[subID] {
			continue
		}
		seen[subID] = true
		ids = append(ids, subID)
	}
	return ids
}

// collectDescendantSubDocIDs 以 BFS 遞迴收集某文檔的所有子孫 SubDocs（防循環、上限 500）。
// includeMetaParentLink=true 時同時追查 meta.DocMeta 中 ParentDocID == currID 的條目（供刪除／清除／移動使用）；
// includeMetaParentLink=false 時僅追蹤目前 blocks 仍引用的子鏈（供還原使用，不復活已刪塊的孤兒卡片）。
func (h *DocHandler) collectDescendantSubDocIDs(wsID, rootDocID string, meta *model.WorkspaceMeta, includeMetaParentLink bool) []string {
	const maxDescendants = 500
	visited := map[string]bool{rootDocID: true}
	queue := []string{rootDocID}
	var result []string

	for len(queue) > 0 && len(result) < maxDescendants {
		currID := queue[0]
		queue = queue[1:]

		var currDoc model.Document
		if storage.ReadJSON(h.getDocPath(wsID, currID), &currDoc) == nil {
			for _, subID := range extractBlockSubDocIDs(currDoc) {
				if !visited[subID] && len(result) < maxDescendants {
					visited[subID] = true
					result = append(result, subID)
					queue = append(queue, subID)
				}
			}
		}

		if includeMetaParentLink && meta != nil && meta.DocMeta != nil {
			for id, summary := range meta.DocMeta {
				if strings.TrimSpace(summary.ParentDocID) == currID && !visited[id] && len(result) < maxDescendants {
					visited[id] = true
					result = append(result, id)
					queue = append(queue, id)
				}
			}
		}
	}
	return result
}

// isSubDocReferencedByOtherActiveDoc 檢查某 SubDoc 是否仍被工作區內其他不在 excludedIDs 且未軟刪除的活躍文檔引用
func (h *DocHandler) isSubDocReferencedByOtherActiveDoc(wsID, subDocID string, excludedIDs map[string]bool, meta *model.WorkspaceMeta) (bool, string) {
	if meta == nil || meta.DocMeta == nil {
		return false, ""
	}
	for otherID, summary := range meta.DocMeta {
		if excludedIDs[otherID] || otherID == subDocID || summary.DeletedAt > 0 {
			continue
		}
		var otherDoc model.Document
		if storage.ReadJSON(h.getDocPath(wsID, otherID), &otherDoc) != nil || otherDoc.DeletedAt > 0 {
			continue
		}
		for _, refID := range extractBlockSubDocIDs(otherDoc) {
			if refID == subDocID {
				return true, otherID
			}
		}
	}
	return false, ""
}

func removeDocIDsFromGraph(graph *model.GraphData, removeIDs map[string]bool) {
	if graph == nil || len(removeIDs) == 0 {
		return
	}
	newNodes := make([]model.GraphNode, 0, len(graph.Nodes))
	for _, n := range graph.Nodes {
		if !removeIDs[n.ID] {
			newNodes = append(newNodes, n)
		}
	}
	graph.Nodes = newNodes

	newLinks := make([]model.GraphLink, 0, len(graph.Links))
	for _, l := range graph.Links {
		if !removeIDs[l.Source] && !removeIDs[l.Target] {
			newLinks = append(newLinks, l)
		}
	}
	graph.Links = newLinks

	if graph.Backlinks != nil {
		for id := range removeIDs {
			delete(graph.Backlinks, id)
		}
		for k, list := range graph.Backlinks {
			filtered := make([]string, 0, len(list))
			for _, item := range list {
				if !removeIDs[item] {
					filtered = append(filtered, item)
				}
			}
			graph.Backlinks[k] = filtered
		}
	}
}

func (h *DocHandler) cleanupDocLocalPublic(wsID, docID string, doc *model.Document) string {
	slug := ""
	if doc != nil && strings.TrimSpace(doc.PublicSlug) != "" {
		slug = strings.TrimSpace(doc.PublicSlug)
	}
	if slug != "" {
		safeDeleteLocalPublicHTML(h.DataDir, wsID, slug)
	}
	if slug != docID {
		safeDeleteLocalPublicHTML(h.DataDir, wsID, docID)
	}
	if slug == "" {
		return docID
	}
	return slug
}

// stageDocLocalCleanupAndR2Item 鎖內清理本地公開 HTML 並透過全域 Slug 註冊表檢核歸屬，組裝鎖外 R2 清理任務（零網路 I/O）
func (h *DocHandler) stageDocLocalCleanupAndR2Item(wsID, docID string, doc *model.Document, metaFolderID, metaOwnerEmail string) docR2CleanupItem {
	slug := h.cleanupDocLocalPublic(wsID, docID, doc)
	canDelSlug := false
	canDelDocIDSlug := false
	if slug != "" {
		canDelSlug = releasePublicSlugIfOwned(h.DataDir, wsID, docID, slug)
	}
	if slug != docID && docID != "" {
		canDelDocIDSlug = releasePublicSlugIfOwned(h.DataDir, wsID, docID, docID)
	}
	return docR2CleanupItem{
		docID:              docID,
		slug:               slug,
		canDeleteR2Slug:    canDelSlug,
		canDeleteDocIDSlug: canDelDocIDSlug,
		doc:                doc,
		metaFolderID:       metaFolderID,
		metaOwnerEmail:     metaOwnerEmail,
	}
}

func (h *DocHandler) cleanupDocR2WithOwner(ctx context.Context, wsID, wsOwnerEmail string, item docR2CleanupItem) {
	if h.R2Publisher == nil {
		return
	}
	slug := item.slug
	if slug == "" {
		slug = item.docID
	}
	if item.canDeleteR2Slug && slug != "" {
		if err := h.R2Publisher.DeleteSingleHTMLForWorkspace(ctx, wsID, item.docID, slug); err != nil && !errors.Is(err, publish.ErrSlugOwnedByAnotherWorkspace) {
			log.Printf("[CleanupDoc R2 Warning] 文檔 %s 自 Cloudflare R2 刪除物件失敗: %v", slug, err)
		}
	}
	if item.canDeleteDocIDSlug && slug != item.docID && item.docID != "" {
		_ = h.R2Publisher.DeleteSingleHTMLForWorkspace(ctx, wsID, item.docID, item.docID)
	}

	docOwnerEmail := ""
	docFolderID := ""
	if item.doc != nil {
		docOwnerEmail = item.doc.OwnerEmail
		docFolderID = item.doc.FolderID
	}
	emailSet := make(map[string]bool)
	for _, e := range []string{wsOwnerEmail, docOwnerEmail, item.metaOwnerEmail} {
		cleanE := strings.ToLower(strings.TrimSpace(e))
		if cleanE != "" {
			emailSet[cleanE] = true
		}
	}
	// 以實際 R2 路徑段去重，避免 "" 與 "folder-root" 重複發送相同 DELETE 請求
	segmentFolders := make(map[string]string, 4)
	for _, fld := range []string{"folder-root", "root", docFolderID, item.metaFolderID} {
		seg := r2DocFolderSegment(fld)
		if seg != "" {
			if _, exists := segmentFolders[seg]; !exists {
				segmentFolders[seg] = fld
			}
		}
	}
	for em := range emailSet {
		for seg, fld := range segmentFolders {
			logR2SyncErr("DeleteWorkspaceDoc", wsID, item.docID+"@"+seg, h.R2Publisher.DeleteWorkspaceDoc(ctx, em, wsID, fld, item.docID))
		}
	}
}

// reassignSharedSubDocLocked 將仍被其他活躍文件引用的共享 SubDoc 轉掛至活躍父文件，
// 同時確保 meta.DocMeta 與磁碟 docs/<subID>.json 的 IsSubDoc / ParentDocID / DeletedAt 狀態一致
func (h *DocHandler) reassignSharedSubDocLocked(wsID, subID, newParentID string, meta *model.WorkspaceMeta) bool {
	if !isSafeDocID(subID) || newParentID == "" || meta == nil {
		return false
	}
	if meta.DocMeta == nil {
		meta.DocMeta = make(map[string]model.DocSummary)
	}
	changed := false
	if summary, ok := meta.DocMeta[subID]; ok {
		if !summary.IsSubDoc || summary.ParentDocID != newParentID || summary.DeletedAt != 0 {
			summary.IsSubDoc = true
			summary.ParentDocID = newParentID
			summary.DeletedAt = 0
			meta.DocMeta[subID] = summary
			changed = true
		}
	}
	var subDoc model.Document
	subPath := h.getDocPath(wsID, subID)
	if storage.ReadJSON(subPath, &subDoc) == nil {
		if !subDoc.IsSubDoc || subDoc.ParentDocID != newParentID || subDoc.DeletedAt != 0 {
			subDoc.IsSubDoc = true
			subDoc.ParentDocID = newParentID
			subDoc.DeletedAt = 0
			_ = storage.WriteJSONAtomic(subPath, subDoc)
			syncDocToIndex(h.DataDir, wsID, subDoc, meta.OwnerEmail)
		}
	}
	return changed
}

func (h *DocHandler) softDeleteSubDocsCoreLocked(
	wsID string,
	subIDs []string,
	excludedIDs map[string]bool,
	fallbackParentID string,
	now int64,
	meta *model.WorkspaceMeta,
	graphRemoveIDs map[string]bool,
	r2Queue *[]docR2CleanupItem,
) ([]string, bool) {
	cascaded := make([]string, 0)
	metaDirty := false
	if meta.DocMeta == nil {
		meta.DocMeta = make(map[string]model.DocSummary)
	}
	for _, subID := range subIDs {
		if !isSafeDocID(subID) {
			continue
		}
		if otherRef, otherParentID := h.isSubDocReferencedByOtherActiveDoc(wsID, subID, excludedIDs, meta); otherRef {
			// 若該子頁仍被其他活躍文檔引用（例如副本共享），將其歸屬轉掛至活躍引用者，不誤刪
			if h.reassignSharedSubDocLocked(wsID, subID, otherParentID, meta) {
				metaDirty = true
			}
			continue
		}

		subPath := h.getDocPath(wsID, subID)
		var subDoc model.Document
		subExists := storage.ReadJSON(subPath, &subDoc) == nil
		summary, summaryExists := meta.DocMeta[subID]
		if !subExists && !summaryExists {
			continue
		}

		metaFolderID := summary.FolderID
		metaOwnerEmail := summary.OwnerEmail

		if subExists {
			if subDoc.DeletedAt == 0 {
				subDoc.DeletedAt = now
			}
			subDoc.IsPublic = false
			subDoc.IsSubDoc = true
			if strings.TrimSpace(subDoc.ParentDocID) == "" {
				subDoc.ParentDocID = fallbackParentID
			}
			_ = storage.WriteJSONAtomic(subPath, subDoc)
			syncDocToIndex(h.DataDir, wsID, subDoc, meta.OwnerEmail)
		}

		if summaryExists {
			if summary.DeletedAt == 0 {
				summary.DeletedAt = now
			}
			summary.IsPublic = false
			summary.IsSubDoc = true
			if strings.TrimSpace(summary.ParentDocID) == "" {
				summary.ParentDocID = fallbackParentID
			}
			meta.DocMeta[subID] = summary
		} else if subExists {
			meta.DocMeta[subID] = model.DocSummary{
				ID:          subDoc.ID,
				FolderID:    subDoc.FolderID,
				Title:       subDoc.Title,
				OwnerEmail:  subDoc.OwnerEmail,
				DeletedAt:   subDoc.DeletedAt,
				IsSubDoc:    true,
				ParentDocID: subDoc.ParentDocID,
			}
		}

		var subPtr *model.Document
		if subExists {
			subCopy := subDoc
			subPtr = &subCopy
		}
		item := h.stageDocLocalCleanupAndR2Item(wsID, subID, subPtr, metaFolderID, metaOwnerEmail)
		if r2Queue != nil && h.R2Publisher != nil {
			*r2Queue = append(*r2Queue, item)
		}
		if graphRemoveIDs != nil {
			graphRemoveIDs[subID] = true
		}
		metaDirty = true
		cascaded = append(cascaded, subID)
	}
	return cascaded, metaDirty
}

// restoreSubDocsLocalLocked 在持鎖期間還原子頁之本地狀態（零網路 I/O），回傳已還原 ID 與完整文件供鎖外同步 R2
func (h *DocHandler) restoreSubDocsLocalLocked(
	wsID string,
	subIDs []string,
	activeFolders map[string]bool,
	fallbackParentID string,
	meta *model.WorkspaceMeta,
) ([]string, []model.Document) {
	restoredIDs := make([]string, 0)
	restoredDocs := make([]model.Document, 0)
	if meta.DocMeta == nil {
		meta.DocMeta = make(map[string]model.DocSummary)
	}

	for _, subID := range subIDs {
		subPath := h.getDocPath(wsID, subID)
		var subDoc model.Document
		subExists := storage.ReadJSON(subPath, &subDoc) == nil
		summary, summaryExists := meta.DocMeta[subID]
		if !subExists && !summaryExists {
			continue
		}
		if (!subExists || subDoc.DeletedAt == 0) && (!summaryExists || summary.DeletedAt == 0) {
			continue
		}

		if subExists {
			subDoc.DeletedAt = 0
			subDoc.IsSubDoc = true
			if strings.TrimSpace(subDoc.ParentDocID) == "" {
				subDoc.ParentDocID = fallbackParentID
			}
			if subDoc.FolderID != "" && !activeFolders[subDoc.FolderID] {
				subDoc.FolderID = ""
			}
			_ = storage.WriteJSONAtomic(subPath, subDoc)
			syncDocToIndex(h.DataDir, wsID, subDoc, meta.OwnerEmail)
			restoredDocs = append(restoredDocs, subDoc)
		}

		if summaryExists {
			summary.DeletedAt = 0
			summary.IsSubDoc = true
			if strings.TrimSpace(summary.ParentDocID) == "" {
				summary.ParentDocID = fallbackParentID
			}
			if summary.FolderID != "" && !activeFolders[summary.FolderID] {
				summary.FolderID = ""
			}
			meta.DocMeta[subID] = summary
		} else if subExists {
			meta.DocMeta[subID] = model.DocSummary{
				ID:          subDoc.ID,
				FolderID:    subDoc.FolderID,
				Title:       subDoc.Title,
				OwnerEmail:  subDoc.OwnerEmail,
				DeletedAt:   0,
				IsSubDoc:    true,
				ParentDocID: subDoc.ParentDocID,
			}
		}

		restoredIDs = append(restoredIDs, subID)
	}
	return restoredIDs, restoredDocs
}

// reconcileSavedDocSubDocsLocked 在 SaveDoc 工作區鎖內比對儲存前後的 SubDoc 引用差異（零網路 I/O），
// 並回傳待鎖釋放後執行的 R2 清理與同步閉包清單。
func (h *DocHandler) reconcileSavedDocSubDocsLocked(wsID string, savedDoc model.Document, hadExisting bool, oldSubIDs []string) ([]string, []string, []func()) {
	deletedSubDocIDs := make([]string, 0)
	restoredSubDocIDs := make([]string, 0)
	var postR2Jobs []func()

	newSubIDs := extractBlockSubDocIDs(savedDoc)
	newSubSet := make(map[string]bool, len(newSubIDs))
	for _, id := range newSubIDs {
		newSubSet[id] = true
	}

	var removedRoots []string
	if hadExisting {
		for _, oldID := range oldSubIDs {
			if !newSubSet[oldID] {
				removedRoots = append(removedRoots, oldID)
			}
		}
	}

	metaPath := h.getMetaPath(wsID)
	var meta model.WorkspaceMeta
	if err := storage.ReadJSON(metaPath, &meta); err != nil {
		return deletedSubDocIDs, restoredSubDocIDs, nil
	}
	if meta.DocMeta == nil {
		meta.DocMeta = make(map[string]model.DocSummary)
	}

	metaChanged := false
	graphRemoveIDs := make(map[string]bool)
	r2CleanupItems := make([]docR2CleanupItem, 0)
	ownerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)

	// 1. 處理刪塊移除的 SubDocs（級聯軟刪除其自身與子孫；若仍被他處共享引用則轉掛並持久化 meta）
	if len(removedRoots) > 0 {
		candidateOrder := make([]string, 0, len(removedRoots))
		candidateSet := make(map[string]bool)
		for _, rootSubID := range removedRoots {
			if !candidateSet[rootSubID] {
				candidateSet[rootSubID] = true
				candidateOrder = append(candidateOrder, rootSubID)
			}
			for _, descID := range h.collectDescendantSubDocIDs(wsID, rootSubID, &meta, true) {
				if !newSubSet[descID] && !candidateSet[descID] {
					candidateSet[descID] = true
					candidateOrder = append(candidateOrder, descID)
				}
			}
		}
		excludedIDs := make(map[string]bool, len(candidateSet))
		for id := range candidateSet {
			excludedIDs[id] = true
		}
		nowMs := time.Now().UnixMilli()
		cascaded, dirty := h.softDeleteSubDocsCoreLocked(wsID, candidateOrder, excludedIDs, savedDoc.ID, nowMs, &meta, graphRemoveIDs, &r2CleanupItems)
		deletedSubDocIDs = append(deletedSubDocIDs, cascaded...)
		if dirty {
			metaChanged = true
		}
	}

	// 2. 處理 Undo 復原卡片塊時，僅自動還原確屬本文件 (ParentDocID == savedDoc.ID) 且處於軟刪除狀態的 SubDoc 及其子頁
	var restoredDocs []model.Document
	if len(newSubIDs) > 0 {
		toRestore := make([]string, 0)
		seenRestore := make(map[string]bool)
		isOwnedSoftDeletedSub := func(candidateID, expectedParentID string) bool {
			summary, hasSummary := meta.DocMeta[candidateID]
			var d model.Document
			hasDoc := storage.ReadJSON(h.getDocPath(wsID, candidateID), &d) == nil
			isSoftDeleted := (hasSummary && summary.DeletedAt > 0) || (hasDoc && d.DeletedAt > 0)
			if !isSoftDeleted {
				return false
			}
			isSub := (hasSummary && summary.IsSubDoc) || (hasDoc && d.IsSubDoc)
			parentID := ""
			if hasSummary {
				parentID = strings.TrimSpace(summary.ParentDocID)
			}
			if parentID == "" && hasDoc {
				parentID = strings.TrimSpace(d.ParentDocID)
			}
			if expectedParentID != "" {
				return isSub && parentID == expectedParentID
			}
			return isSub || parentID != ""
		}

		for _, subID := range newSubIDs {
			if isOwnedSoftDeletedSub(subID, savedDoc.ID) {
				if !seenRestore[subID] {
					seenRestore[subID] = true
					toRestore = append(toRestore, subID)
				}
				for _, descID := range h.collectDescendantSubDocIDs(wsID, subID, &meta, false) {
					if !seenRestore[descID] && isOwnedSoftDeletedSub(descID, "") {
						seenRestore[descID] = true
						toRestore = append(toRestore, descID)
					}
				}
			}
		}
		if len(toRestore) > 0 {
			activeFolders := make(map[string]bool)
			for _, f := range meta.Folders {
				if f.ID != "" && f.ID != "folder-root" && f.DeletedAt == 0 {
					activeFolders[f.ID] = true
				}
			}
			restored, docs := h.restoreSubDocsLocalLocked(wsID, toRestore, activeFolders, savedDoc.ID, &meta)
			if len(restored) > 0 {
				restoredSubDocIDs = append(restoredSubDocIDs, restored...)
				restoredDocs = append(restoredDocs, docs...)
				metaChanged = true
			}
		}
	}

	if metaChanged {
		_ = storage.WriteJSONAtomic(metaPath, meta)
	}
	if len(graphRemoveIDs) > 0 {
		graphPath := h.getGraphPath(wsID)
		var graph model.GraphData
		if storage.ReadJSON(graphPath, &graph) == nil {
			removeDocIDsFromGraph(&graph, graphRemoveIDs)
			_ = storage.WriteJSONAtomic(graphPath, graph)
		}
	}
	for _, subDoc := range restoredDocs {
		subExcerpt := ""
		if s, ok := meta.DocMeta[subDoc.ID]; ok {
			subExcerpt = s.Excerpt
		}
		h.SyncMetaAndGraph(wsID, subDoc, subExcerpt)
	}

	if h.R2Publisher != nil {
		r2Pub := h.R2Publisher
		for _, it := range r2CleanupItems {
			itemCopy := it
			postR2Jobs = append(postR2Jobs, func() {
				dispatchR2Job(h.R2Queue, "doc:"+wsID+":"+itemCopy.docID, func(ctx context.Context) error {
					h.cleanupDocR2WithOwner(ctx, wsID, ownerEmail, itemCopy)
					return nil
				})
			})
		}
		if ownerEmail != "" {
			for _, subDoc := range restoredDocs {
				subSnap := subDoc
				postR2Jobs = append(postR2Jobs, func() {
					dispatchR2Job(h.R2Queue, "doc:"+wsID+":"+subSnap.ID, func(ctx context.Context) error {
						err := r2Pub.SyncWorkspaceDoc(ctx, ownerEmail, wsID, subSnap.FolderID, subSnap.ID, subSnap)
						logR2SyncErr("SyncWorkspaceDoc", wsID, subSnap.ID, err)
						return err
					})
				})
			}
		}
	}

	return deletedSubDocIDs, restoredSubDocIDs, postR2Jobs
}

func buildDocSummaryForMove(doc model.Document, existing *model.DocSummary, now int64) model.DocSummary {
	excerpt := ""
	if existing != nil {
		excerpt = existing.Excerpt
	}
	return model.DocSummary{
		ID:                doc.ID,
		FolderID:          doc.FolderID,
		Title:             doc.Title,
		OwnerEmail:        doc.OwnerEmail,
		Collaborators:     doc.Collaborators,
		CollaborationMode: doc.CollaborationMode,
		CreatedAt:         doc.CreatedAt,
		UpdatedAt:         now,
		IsPublic:          doc.IsPublic,
		PublicSlug:        doc.PublicSlug,
		PublicURL:         doc.PublicURL,
		Excerpt:           excerpt,
		Tags:              doc.Tags,
		CoverImage:        doc.CoverImage,
		CoverURL:          doc.CoverURL,
		Icon:              doc.Icon,
		PageStyle:         doc.PageStyle,
		DocBg:             doc.DocBg,
		DocCardBg:         doc.DocCardBg,
		DocTextColor:      doc.DocTextColor,
		DocFont:           doc.DocFont,
		DividerStyle:      doc.DividerStyle,
		ThemePreset:       doc.ThemePreset,
		FullWidth:         doc.FullWidth,
		Order:             doc.Order,
		DeletedAt:         doc.DeletedAt,
		IsTask:            doc.IsTask,
		TaskChecked:       doc.TaskChecked,
		TaskCanceled:      doc.TaskCanceled,
		TaskCategory:      doc.TaskCategory,
		TaskSchedule:      doc.TaskSchedule,
		TaskDueDate:       doc.TaskDueDate,
		TaskReminder:      doc.TaskReminder,
		TaskFlag:          doc.TaskFlag,
		ParentDocID:       doc.ParentDocID,
		IsSubDoc:          doc.IsSubDoc,
		Revision:          doc.Revision,
		DailyDate:         doc.DailyDate,
		TaskStatus:        doc.TaskStatus,
		TaskScheduledISO:  doc.TaskScheduledISO,
		TaskDueISO:        doc.TaskDueISO,
	}
}

// filterCrossWorkspaceOutgoingLinks 跨工作區搬移文件時過濾僅屬於來源工作區的幽靈連結，
// 僅保留同批搬移文件或目標工作區既有文件的連結，防止跨區 Split-Brain 幽靈邊。
func filterCrossWorkspaceOutgoingLinks(links []string, movedSet map[string]bool, targetMeta *model.WorkspaceMeta) []string {
	if len(links) == 0 {
		return nil
	}
	filtered := make([]string, 0, len(links))
	seen := make(map[string]bool, len(links))
	for _, targetID := range links {
		if targetID == "" || seen[targetID] {
			continue
		}
		if movedSet[targetID] {
			seen[targetID] = true
			filtered = append(filtered, targetID)
			continue
		}
		if targetMeta != nil && targetMeta.DocMeta != nil {
			if _, exists := targetMeta.DocMeta[targetID]; exists {
				seen[targetID] = true
				filtered = append(filtered, targetID)
			}
		}
	}
	return filtered
}

// MoveDoc 移動文件至指定資料夾或跨工作區移動（跨區時級聯搬移子孫 SubDocs、遷移引用附件、清除跨區幽靈連結與來源 R2 殘留；鎖內零網路 I/O）
func (h *DocHandler) MoveDoc(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	docID := chi.URLParam(r, "id")
	userID := auth.GetUserID(r)

	if role, ok := r.Context().Value(WorkspaceRoleKey).(string); ok && role == "viewer" {
		http.Error(w, `{"error":"Forbidden: viewer cannot move documents"}`, http.StatusForbidden)
		return
	}

	var req struct {
		TargetWorkspaceID string `json:"targetWorkspaceId"`
		TargetFolderID    string `json:"targetFolderId"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&req); err != nil {
		http.Error(w, `{"error":"Invalid request payload"}`, http.StatusBadRequest)
		return
	}

	if req.TargetWorkspaceID == "" {
		req.TargetWorkspaceID = wsID
	}
	if !isSafeDocID(wsID) || !isSafeDocID(docID) || !isSafeDocID(req.TargetWorkspaceID) {
		http.Error(w, `{"error":"Invalid workspace or document ID"}`, http.StatusBadRequest)
		return
	}
	req.TargetFolderID = normalizeFolderID(req.TargetFolderID)

	// 檢查目標工作區權限 (如果跨工作區)
	if req.TargetWorkspaceID != wsID {
		targetRole, _, _ := GetWorkspaceUserRole(h.DataDir, userID, req.TargetWorkspaceID)
		if targetRole != "owner" && targetRole != "editor" {
			http.Error(w, `{"error":"Permission denied on target workspace"}`, http.StatusForbidden)
			return
		}
	}

	// 依字典序加鎖避免跨工作區並發移動產生死鎖；所有 R2 網路 I/O 一律延遲至釋放鎖後執行
	unlock := lockWorkspacesOrdered(h.DataDir, wsID, req.TargetWorkspaceID)
	unlocked := false
	releaseLock := func() {
		if !unlocked {
			unlocked = true
			unlock()
		}
	}
	defer releaseLock()

	// 檢查來源文檔是否存在
	srcDocPath := h.getDocPath(wsID, docID)
	var doc model.Document
	if err := storage.ReadJSON(srcDocPath, &doc); err != nil {
		http.Error(w, `{"error":"Document not found"}`, http.StatusNotFound)
		return
	}

	var srcMeta model.WorkspaceMeta
	_ = storage.ReadJSON(h.getMetaPath(wsID), &srcMeta)
	if srcMeta.DocMeta == nil {
		srcMeta.DocMeta = make(map[string]model.DocSummary)
	}

	// 同工作區移動：驗證 targetFolderId 存在且未軟刪除
	if req.TargetWorkspaceID == wsID && req.TargetFolderID != "" {
		if !isValidActiveFolder(&srcMeta, req.TargetFolderID) {
			http.Error(w, `{"error":"Target folder does not exist"}`, http.StatusBadRequest)
			return
		}
	}

	descendantIDs := h.collectDescendantSubDocIDs(wsID, docID, &srcMeta, true)
	excludedIDs := make(map[string]bool, len(descendantIDs)+1)
	excludedIDs[docID] = true
	for _, id := range descendantIDs {
		excludedIDs[id] = true
	}

	now := time.Now().UnixMilli()
	oldFolderID := doc.FolderID
	oldSummaryFolderID := ""
	if summary, exists := srcMeta.DocMeta[docID]; exists {
		oldSummaryFolderID = summary.FolderID
	}
	doc.FolderID = req.TargetFolderID
	doc.UpdatedAt = now
	movedSubDocIDs := make([]string, 0)
	var postR2Jobs []func()

	if req.TargetWorkspaceID == wsID {
		// 同工作區移動：更新主文檔與子孫 SubDocs 的 FolderID 並更新來源工作區 meta.json、graph.json 與 index.sqlite
		if err := storage.WriteJSONAtomic(srcDocPath, doc); err != nil {
			http.Error(w, `{"error":"Failed to save document"}`, http.StatusInternalServerError)
			return
		}
		syncDocToIndex(h.DataDir, wsID, doc, srcMeta.OwnerEmail)
		if summary, exists := srcMeta.DocMeta[docID]; exists {
			summary.FolderID = doc.FolderID
			summary.UpdatedAt = now
			srcMeta.DocMeta[docID] = summary
		} else {
			srcMeta.DocMeta[docID] = buildDocSummaryForMove(doc, nil, now)
		}

		graphFolderUpdates := map[string]string{docID: doc.FolderID}
		srcOwnerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
		if h.R2Publisher != nil && srcOwnerEmail != "" {
			r2Pub := h.R2Publisher
			docSnap := doc
			oldFID := oldFolderID
			oldSFID := oldSummaryFolderID
			postR2Jobs = append(postR2Jobs, func() {
				dispatchR2Job(h.R2Queue, "doc:"+wsID+":"+docSnap.ID, func(ctx context.Context) error {
					syncErr := r2Pub.SyncWorkspaceDoc(ctx, srcOwnerEmail, wsID, docSnap.FolderID, docSnap.ID, docSnap)
					logR2SyncErr("SyncWorkspaceDoc", wsID, docSnap.ID, syncErr)
					if syncErr == nil {
						deleteDocOldR2Keys(ctx, r2Pub, srcOwnerEmail, wsID, docSnap.ID, docSnap.FolderID, false, oldFID, oldSFID, "root")
					}
					return syncErr
				})
			})
		}

		for _, subID := range descendantIDs {
			if otherRef, _ := h.isSubDocReferencedByOtherActiveDoc(wsID, subID, excludedIDs, &srcMeta); otherRef {
				continue
			}
			oldSubSummaryFolder := ""
			if subSummary, ok := srcMeta.DocMeta[subID]; ok {
				oldSubSummaryFolder = subSummary.FolderID
			}
			subPath := h.getDocPath(wsID, subID)
			var subDoc model.Document
			if storage.ReadJSON(subPath, &subDoc) == nil {
				oldSubFolder := subDoc.FolderID
				subDoc.FolderID = req.TargetFolderID
				subDoc.UpdatedAt = now
				_ = storage.WriteJSONAtomic(subPath, subDoc)
				syncDocToIndex(h.DataDir, wsID, subDoc, srcMeta.OwnerEmail)
				if h.R2Publisher != nil && srcOwnerEmail != "" {
					r2Pub := h.R2Publisher
					subSnap := subDoc
					oldSF := oldSubFolder
					oldSSF := oldSubSummaryFolder
					postR2Jobs = append(postR2Jobs, func() {
						dispatchR2Job(h.R2Queue, "doc:"+wsID+":"+subSnap.ID, func(ctx context.Context) error {
							syncErr := r2Pub.SyncWorkspaceDoc(ctx, srcOwnerEmail, wsID, subSnap.FolderID, subSnap.ID, subSnap)
							logR2SyncErr("SyncWorkspaceDoc", wsID, subSnap.ID, syncErr)
							if syncErr == nil {
								deleteDocOldR2Keys(ctx, r2Pub, srcOwnerEmail, wsID, subSnap.ID, subSnap.FolderID, false, oldSF, oldSSF, "root")
							}
							return syncErr
						})
					})
				}
			}
			if subSummary, ok := srcMeta.DocMeta[subID]; ok {
				subSummary.FolderID = req.TargetFolderID
				subSummary.UpdatedAt = now
				srcMeta.DocMeta[subID] = subSummary
			}
			graphFolderUpdates[subID] = req.TargetFolderID
			movedSubDocIDs = append(movedSubDocIDs, subID)
		}
		srcMeta.UpdatedAt = now
		_ = storage.WriteJSONAtomic(h.getMetaPath(wsID), srcMeta)
		h.updateGraphNodesFolderLocked(wsID, graphFolderUpdates)
		if h.R2Publisher != nil && srcOwnerEmail != "" {
			r2Pub := h.R2Publisher
			postR2Jobs = append(postR2Jobs, func() {
				dispatchWorkspaceMetaR2Sync(h.R2Queue, r2Pub, h.DataDir, wsID, srcOwnerEmail)
			})
		}
	} else {
		// 跨工作區移動：連同未被來源工作區其他活躍文件引用的所有子孫 SubDocs 與附件一併搬移
		var targetMeta model.WorkspaceMeta
		if storage.ReadJSON(h.getMetaPath(req.TargetWorkspaceID), &targetMeta) != nil {
			targetMeta = model.WorkspaceMeta{
				WorkspaceID: req.TargetWorkspaceID,
				Name:        "個人空間",
				Folders:     []model.Folder{},
				DocMeta:     make(map[string]model.DocSummary),
			}
		}
		if targetMeta.WorkspaceID == "" {
			targetMeta.WorkspaceID = req.TargetWorkspaceID
		}
		if targetMeta.DocMeta == nil {
			targetMeta.DocMeta = make(map[string]model.DocSummary)
		}
		if req.TargetFolderID != "" && !isValidActiveFolder(&targetMeta, req.TargetFolderID) {
			http.Error(w, `{"error":"Target folder does not exist"}`, http.StatusBadRequest)
			return
		}

		// 預先篩選本批實際會隨主文檔一起搬移的 SubDocs 集合，以便正確過濾跨區幽靈 OutgoingLinks
		movableSubIDs := make([]string, 0, len(descendantIDs))
		movedSet := map[string]bool{docID: true}
		for _, subID := range descendantIDs {
			if otherRef, otherParentID := h.isSubDocReferencedByOtherActiveDoc(wsID, subID, excludedIDs, &srcMeta); otherRef {
				h.reassignSharedSubDocLocked(wsID, subID, otherParentID, &srcMeta)
				continue
			}
			movableSubIDs = append(movableSubIDs, subID)
			movedSet[subID] = true
		}

		srcOwnerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
		targetOwnerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, req.TargetWorkspaceID)
		graphRemoveIDs := map[string]bool{docID: true}
		removedFromSrcIndex := []string{docID}
		movedDocsForTargetGraph := make([]model.Document, 0, len(movableSubIDs)+1)
		var candidateAttIDs []string

		// 1. 準備主文檔：收集附件引用、改寫附件 URL、清除跨區幽靈連結、處理公開頁歸屬轉移
		candidateAttIDs = append(candidateAttIDs, extractDocAttachmentIDs(doc)...)
		rewriteDocAttachmentWorkspaceURLs(&doc, wsID, req.TargetWorkspaceID)
		doc.OutgoingLinks = filterCrossWorkspaceOutgoingLinks(doc.OutgoingLinks, movedSet, &targetMeta)
		doc.WorkspaceID = req.TargetWorkspaceID

		// 先安全清理來源本地公開 HTML，並若為公開文件則轉移全域 Slug 歸屬與重建目標區公開頁
		safeDeleteLocalPublicHTML(h.DataDir, wsID, docID)
		if doc.PublicSlug != "" && doc.PublicSlug != docID {
			safeDeleteLocalPublicHTML(h.DataDir, wsID, doc.PublicSlug)
		}
		if doc.IsPublic {
			slug := doc.PublicSlug
			if strings.TrimSpace(slug) == "" {
				slug = doc.ID
			}
			slug = publish.SanitizeSlug(slug)
			transferPublicSlugOwnership(h.DataDir, wsID, req.TargetWorkspaceID, doc.ID, slug)
			if pubJob, err := h.stageLocalPublicDocLocked(req.TargetWorkspaceID, &doc); err == nil && pubJob != nil {
				postR2Jobs = append(postR2Jobs, pubJob)
			}
		}

		targetDocPath := h.getDocPath(req.TargetWorkspaceID, docID)
		if err := storage.WriteJSONAtomic(targetDocPath, doc); err != nil {
			http.Error(w, `{"error":"Failed to move document to target workspace"}`, http.StatusInternalServerError)
			return
		}
		var existingMainSummary *model.DocSummary
		if s, ok := srcMeta.DocMeta[docID]; ok {
			sCopy := s
			existingMainSummary = &sCopy
		}
		targetMeta.DocMeta[docID] = buildDocSummaryForMove(doc, existingMainSummary, now)
		movedDocsForTargetGraph = append(movedDocsForTargetGraph, doc)
		delete(srcMeta.DocMeta, docID)
		_ = os.Remove(srcDocPath)

		if h.R2Publisher != nil {
			r2Pub := h.R2Publisher
			docSnap := doc
			oldFID := oldFolderID
			oldSFID := oldSummaryFolderID
			targetWsID := req.TargetWorkspaceID
			postR2Jobs = append(postR2Jobs, func() {
				dispatchR2Job(h.R2Queue, "doc-move:"+targetWsID+":"+docSnap.ID, func(ctx context.Context) error {
					targetSyncOK := true
					if targetOwnerEmail != "" {
						syncErr := r2Pub.SyncWorkspaceDoc(ctx, targetOwnerEmail, targetWsID, docSnap.FolderID, docSnap.ID, docSnap)
						logR2SyncErr("SyncWorkspaceDoc", targetWsID, docSnap.ID, syncErr)
						if syncErr != nil {
							targetSyncOK = false
							return syncErr
						}
					}
					if srcOwnerEmail != "" && targetSyncOK {
						deleteDocOldR2Keys(ctx, r2Pub, srcOwnerEmail, wsID, docSnap.ID, "", true, oldFID, oldSFID, "", "root")
					}
					return nil
				})
			})
		}

		// 2. 級聯搬移子孫 SubDocs
		for _, subID := range movableSubIDs {
			srcSubPath := h.getDocPath(wsID, subID)
			var subDoc model.Document
			subExists := storage.ReadJSON(srcSubPath, &subDoc) == nil
			subSummary, subSummaryExists := srcMeta.DocMeta[subID]
			if !subExists && !subSummaryExists {
				continue
			}

			oldSubSummaryFolder := subSummary.FolderID
			oldSubFolder := oldSubSummaryFolder
			if subExists {
				oldSubFolder = subDoc.FolderID
				candidateAttIDs = append(candidateAttIDs, extractDocAttachmentIDs(subDoc)...)
				rewriteDocAttachmentWorkspaceURLs(&subDoc, wsID, req.TargetWorkspaceID)
				subDoc.OutgoingLinks = filterCrossWorkspaceOutgoingLinks(subDoc.OutgoingLinks, movedSet, &targetMeta)
				subDoc.WorkspaceID = req.TargetWorkspaceID
				subDoc.FolderID = req.TargetFolderID
				subDoc.UpdatedAt = now
				subDoc.IsSubDoc = true
				if strings.TrimSpace(subDoc.ParentDocID) == "" {
					subDoc.ParentDocID = docID
				}

				safeDeleteLocalPublicHTML(h.DataDir, wsID, subID)
				if subDoc.PublicSlug != "" && subDoc.PublicSlug != subID {
					safeDeleteLocalPublicHTML(h.DataDir, wsID, subDoc.PublicSlug)
				}
				if subDoc.IsPublic {
					subSlug := subDoc.PublicSlug
					if strings.TrimSpace(subSlug) == "" {
						subSlug = subDoc.ID
					}
					subSlug = publish.SanitizeSlug(subSlug)
					transferPublicSlugOwnership(h.DataDir, wsID, req.TargetWorkspaceID, subDoc.ID, subSlug)
					if pubJob, err := h.stageLocalPublicDocLocked(req.TargetWorkspaceID, &subDoc); err == nil && pubJob != nil {
						postR2Jobs = append(postR2Jobs, pubJob)
					}
				}

				dstSubPath := h.getDocPath(req.TargetWorkspaceID, subID)
				_ = storage.WriteJSONAtomic(dstSubPath, subDoc)
				var existingSubSummary *model.DocSummary
				if subSummaryExists {
					sCopy := subSummary
					existingSubSummary = &sCopy
				}
				targetMeta.DocMeta[subID] = buildDocSummaryForMove(subDoc, existingSubSummary, now)
				movedDocsForTargetGraph = append(movedDocsForTargetGraph, subDoc)
				_ = os.Remove(srcSubPath)

				if h.R2Publisher != nil {
					r2Pub := h.R2Publisher
					subSnap := subDoc
					oldSF := oldSubFolder
					oldSSF := oldSubSummaryFolder
					targetWsID := req.TargetWorkspaceID
					postR2Jobs = append(postR2Jobs, func() {
						dispatchR2Job(h.R2Queue, "doc-move:"+targetWsID+":"+subSnap.ID, func(ctx context.Context) error {
							targetSubSyncOK := true
							if targetOwnerEmail != "" {
								syncErr := r2Pub.SyncWorkspaceDoc(ctx, targetOwnerEmail, targetWsID, subSnap.FolderID, subSnap.ID, subSnap)
								logR2SyncErr("SyncWorkspaceDoc", targetWsID, subSnap.ID, syncErr)
								if syncErr != nil {
									targetSubSyncOK = false
									return syncErr
								}
							}
							if srcOwnerEmail != "" && targetSubSyncOK {
								deleteDocOldR2Keys(ctx, r2Pub, srcOwnerEmail, wsID, subSnap.ID, "", true, oldSF, oldSSF, "", "root")
							}
							return nil
						})
					})
				}
			} else if subSummaryExists {
				subSummary.FolderID = req.TargetFolderID
				subSummary.UpdatedAt = now
				subSummary.IsSubDoc = true
				if strings.TrimSpace(subSummary.ParentDocID) == "" {
					subSummary.ParentDocID = docID
				}
				targetMeta.DocMeta[subID] = subSummary
			}

			delete(srcMeta.DocMeta, subID)
			graphRemoveIDs[subID] = true
			removedFromSrcIndex = append(removedFromSrcIndex, subID)
			movedSubDocIDs = append(movedSubDocIDs, subID)
		}

		// 3. 遷移所有引用附件至目標工作區（若來源工作區已無其他文件引用則清理來源孤兒附件）
		attPostJobs := migrateWorkspaceAttachmentsLocked(
			h.DataDir, wsID, req.TargetWorkspaceID,
			srcOwnerEmail, targetOwnerEmail,
			candidateAttIDs, h.R2Publisher, h.R2Queue,
		)
		postR2Jobs = append(postR2Jobs, attPostJobs...)

		targetMeta.UpdatedAt = now
		srcMeta.UpdatedAt = now
		_ = storage.WriteJSONAtomic(h.getMetaPath(req.TargetWorkspaceID), targetMeta)
		_ = storage.WriteJSONAtomic(h.getMetaPath(wsID), srcMeta)

		// 4. 清理來源工作區 Graph 與 index.sqlite，並同步更新目標工作區 Graph 與 index.sqlite
		deleteDocsBatchFromIndex(h.DataDir, wsID, removedFromSrcIndex)

		srcGraphPath := h.getGraphPath(wsID)
		var srcGraph model.GraphData
		if storage.ReadJSON(srcGraphPath, &srcGraph) == nil {
			removeDocIDsFromGraph(&srcGraph, graphRemoveIDs)
			_ = storage.WriteJSONAtomic(srcGraphPath, srcGraph)
		}
		for _, movedDoc := range movedDocsForTargetGraph {
			if movedDoc.DeletedAt == 0 {
				ex := ""
				if s, ok := targetMeta.DocMeta[movedDoc.ID]; ok {
					ex = s.Excerpt
				}
				h.SyncMetaAndGraph(req.TargetWorkspaceID, movedDoc, ex)
			} else {
				syncDocToIndex(h.DataDir, req.TargetWorkspaceID, movedDoc, targetMeta.OwnerEmail)
			}
		}

		if h.R2Publisher != nil {
			r2Pub := h.R2Publisher
			targetWsID := req.TargetWorkspaceID
			if srcOwnerEmail != "" {
				postR2Jobs = append(postR2Jobs, func() {
					dispatchWorkspaceMetaR2Sync(h.R2Queue, r2Pub, h.DataDir, wsID, srcOwnerEmail)
				})
			}
			if targetOwnerEmail != "" {
				postR2Jobs = append(postR2Jobs, func() {
					dispatchWorkspaceMetaR2Sync(h.R2Queue, r2Pub, h.DataDir, targetWsID, targetOwnerEmail)
				})
			}
		}
	}

	// 鎖內零網路 I/O：先釋放所有工作區寫鎖，再執行 R2 同步與清理
	releaseLock()
	for _, fn := range postR2Jobs {
		fn()
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"success":           true,
		"document":          doc,
		"targetWorkspaceId": req.TargetWorkspaceID,
		"targetFolderId":    req.TargetFolderID,
		"movedSubDocIds":    movedSubDocIDs,
	})
}
