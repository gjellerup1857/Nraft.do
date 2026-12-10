package handler

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/publish"
	"nraft.do/backend/internal/storage"
)

var attachmentIDPattern = regexp.MustCompile(`att-[0-9a-fA-F]{8,64}`)

// AttachmentHandler 負責處理檔案附件的上傳與下載（含 Cloudflare R2 持久化與本地快取自動回源）
type AttachmentHandler struct {
	DataDir     string
	R2Publisher *publish.R2Publisher
	R2Queue     *storage.WriteBehindQueue
}

// AttachmentMeta 儲存附件的元資料
type AttachmentMeta struct {
	ID          string    `json:"id"`
	FileName    string    `json:"fileName"`
	FileSize    int64     `json:"fileSize"`
	ContentType string    `json:"contentType"`
	UploadedAt  time.Time `json:"uploadedAt"`
	WorkspaceID string    `json:"workspaceId"`
}

// isSafeAttachmentID 僅允許標準 att-<hex> 格式，徹底阻斷路徑穿越與 Glob 萬用字元 (*, ?, [)
func isSafeAttachmentID(id string) bool {
	if !strings.HasPrefix(id, "att-") {
		return false
	}
	hexPart := id[len("att-"):]
	if len(hexPart) < 8 || len(hexPart) > 64 {
		return false
	}
	for i := 0; i < len(hexPart); i++ {
		c := hexPart[i]
		isHex := (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')
		if !isHex {
			return false
		}
	}
	return true
}

// sanitizeAttachmentHeaderFilename 清洗附件下載檔名，徹底移除 CRLF、控制字元與路徑分隔符號
func sanitizeAttachmentHeaderFilename(raw string) string {
	clean := filepath.Base(strings.ReplaceAll(raw, "\\", "/"))
	var b strings.Builder
	for _, r := range clean {
		if r < 0x20 || r == 0x7f || r == '"' || r == '\\' || r == '/' || r == ';' {
			continue
		}
		b.WriteRune(r)
	}
	res := strings.TrimSpace(b.String())
	if res == "" || res == "." || res == ".." {
		return "attachment"
	}
	return res
}

// sanitizeAttachmentContentType 針對具瀏覽器主動執行風險的 MIME 類型強制降級為 application/octet-stream
func sanitizeAttachmentContentType(raw string) string {
	ct := strings.TrimSpace(raw)
	if ct == "" || strings.ContainsAny(ct, "\r\n\x00") {
		return "application/octet-stream"
	}
	baseType := strings.ToLower(strings.TrimSpace(strings.SplitN(ct, ";", 2)[0]))
	switch baseType {
	case "", "text/html", "application/xhtml+xml", "image/svg+xml", "text/javascript", "application/javascript", "text/ecmascript", "application/ecmascript", "text/xml", "application/xml":
		return "application/octet-stream"
	default:
		return baseType
	}
}

// attachmentsDir 返回指定工作區的附件存儲目錄
func (h *AttachmentHandler) attachmentsDir(wsID string) string {
	return filepath.Join(h.DataDir, "workspaces", wsID, "attachments")
}

// UploadAttachment 處理檔案上傳請求並同步持久化至 Cloudflare R2
// POST /api/v1/workspaces/{ws}/attachments
func (h *AttachmentHandler) UploadAttachment(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	if !isSafeDocID(wsID) {
		http.Error(w, "invalid workspace id", http.StatusBadRequest)
		return
	}

	// 限制請求體與檔案上限 (50MB)，並確保請求結束時清理 MultipartForm 暫存檔
	r.Body = http.MaxBytesReader(w, r.Body, 52<<20)
	parseErr := r.ParseMultipartForm(50 << 20)
	if r.MultipartForm != nil {
		defer r.MultipartForm.RemoveAll()
	}
	if parseErr != nil {
		http.Error(w, "file too large or invalid form data", http.StatusBadRequest)
		return
	}

	file, header, err := r.FormFile("file")
	if err != nil {
		http.Error(w, "missing file field", http.StatusBadRequest)
		return
	}
	defer file.Close()

	// 生成唯一附件 ID
	idBytes := make([]byte, 8)
	if _, err := rand.Read(idBytes); err != nil {
		http.Error(w, "failed to generate id", http.StatusInternalServerError)
		return
	}
	attachmentID := "att-" + hex.EncodeToString(idBytes)

	// 建立附件目錄
	dir := h.attachmentsDir(wsID)
	if err := os.MkdirAll(dir, 0755); err != nil {
		http.Error(w, "failed to create directory", http.StatusInternalServerError)
		return
	}

	safeDisplayName := sanitizeAttachmentHeaderFilename(header.Filename)

	// 安全的副檔名提取
	safeExt := filepath.Ext(safeDisplayName)
	safeExt = strings.Map(func(r rune) rune {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '.' {
			return r
		}
		return -1
	}, safeExt)
	if safeExt == "." || strings.Contains(safeExt, "..") {
		safeExt = ""
	}

	// 儲存檔案到磁碟；寫入或關閉失敗時立即移除半殘檔案
	storedFileName := attachmentID + safeExt
	destPath := filepath.Join(dir, storedFileName)
	dest, err := os.Create(destPath)
	if err != nil {
		http.Error(w, "failed to create file", http.StatusInternalServerError)
		return
	}

	written, copyErr := io.Copy(dest, file)
	closeErr := dest.Close()
	if copyErr != nil || closeErr != nil {
		_ = os.Remove(destPath)
		http.Error(w, "failed to write file", http.StatusInternalServerError)
		return
	}

	// 儲存元資料 JSON
	safeContentType := sanitizeAttachmentContentType(header.Header.Get("Content-Type"))
	meta := AttachmentMeta{
		ID:          attachmentID,
		FileName:    safeDisplayName,
		FileSize:    written,
		ContentType: safeContentType,
		UploadedAt:  time.Now(),
		WorkspaceID: wsID,
	}

	metaFileName := attachmentID + ".meta.json"
	metaPath := filepath.Join(dir, metaFileName)
	if err := storage.WriteJSONAtomic(metaPath, meta); err != nil {
		log.Printf("[AttachmentHandler] Warning: failed to write meta for %s: %v", attachmentID, err)
	}

	// 非同步將附件實體與元資料寫入 R2 users/{owner}/workspaces/{ws}/attachments/{id}{ext}
	if h.R2Publisher != nil {
		if ownerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID); ownerEmail != "" {
			r2Pub := h.R2Publisher
			filePathCopy := destPath
			storedNameCopy := storedFileName
			metaCopy := meta
			ctCopy := safeContentType
			dispatchR2Job(h.R2Queue, "att-put:"+wsID+":"+attachmentID, func(ctx context.Context) error {
				rawBytes, readErr := os.ReadFile(filePathCopy)
				if readErr != nil {
					return nil
				}
				if err := r2Pub.SyncWorkspaceAttachment(ctx, ownerEmail, wsID, storedNameCopy, ctCopy, rawBytes); err != nil {
					logR2SyncErr("SyncWorkspaceAttachment", wsID, storedNameCopy, err)
					return err
				}
				metaBytes, _ := json.MarshalIndent(metaCopy, "", "  ")
				if err := r2Pub.SyncWorkspaceAttachment(ctx, ownerEmail, wsID, metaFileName, "application/json; charset=utf-8", metaBytes); err != nil {
					logR2SyncErr("SyncWorkspaceAttachmentMeta", wsID, metaFileName, err)
					return err
				}
				return nil
			})
		}
	}

	log.Printf("[AttachmentHandler] Uploaded: ws=%s id=%s name=%s size=%d", wsID, attachmentID, safeDisplayName, written)

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"id":          attachmentID,
			"fileName":    safeDisplayName,
			"fileSize":    written,
			"contentType": meta.ContentType,
		},
	})
}

func findLocalAttachmentFile(dir, attachmentID string) string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return ""
	}
	metaFileName := attachmentID + ".meta.json"
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		if name == metaFileName {
			continue
		}
		if name == attachmentID || strings.HasPrefix(name, attachmentID+".") {
			return filepath.Join(dir, name)
		}
	}
	return ""
}

// fetchAttachmentFromR2 在本地磁碟 Miss 且 R2 已啟用時自動回源下載並回填本地快取
func fetchAttachmentFromR2(ctx context.Context, dataDir string, r2Pub *publish.R2Publisher, wsID, attachmentID string) (filePath string, meta AttachmentMeta, found bool) {
	if r2Pub == nil {
		return "", AttachmentMeta{}, false
	}
	ownerEmail := ResolveWorkspaceOwnerEmail(dataDir, wsID)
	if ownerEmail == "" {
		return "", AttachmentMeta{}, false
	}

	dir := filepath.Join(dataDir, "workspaces", wsID, "attachments")
	metaFileName := attachmentID + ".meta.json"

	// 1. 嘗試拉回 .meta.json 並快取至本地
	if metaBytes, err := r2Pub.GetWorkspaceAttachment(ctx, ownerEmail, wsID, metaFileName); err == nil && len(metaBytes) > 0 {
		if json.Unmarshal(metaBytes, &meta) == nil {
			_ = storage.WriteFileAtomic(filepath.Join(dir, metaFileName), metaBytes)
		}
	}

	// 2. 列出 R2 附件目錄下以 attachmentID 開頭的物件，找出實體檔名 ({id}{ext})
	keys, err := r2Pub.ListWorkspaceAttachmentKeys(ctx, ownerEmail, wsID, attachmentID)
	if err != nil {
		return "", meta, false
	}
	var targetFileName string
	for _, k := range keys {
		base := filepath.Base(k)
		if base == metaFileName {
			continue
		}
		if base == attachmentID || strings.HasPrefix(base, attachmentID+".") {
			targetFileName = base
			break
		}
	}
	if targetFileName == "" {
		return "", meta, false
	}

	rawBytes, err := r2Pub.GetWorkspaceAttachment(ctx, ownerEmail, wsID, targetFileName)
	if err != nil {
		return "", meta, false
	}

	localPath := filepath.Join(dir, targetFileName)
	if err := storage.WriteFileAtomic(localPath, rawBytes); err != nil {
		log.Printf("[AttachmentHandler] Warning: failed to backfill local cache %s: %v", localPath, err)
		return "", meta, false
	}
	return localPath, meta, true
}

// DownloadAttachment 處理檔案下載請求（本地磁碟 Miss 時自動回源 Cloudflare R2 並回填快取）
// GET /api/v1/workspaces/{ws}/attachments/{id}
func (h *AttachmentHandler) DownloadAttachment(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	attachmentID := strings.TrimSpace(chi.URLParam(r, "id"))

	if !isSafeDocID(wsID) || !isSafeAttachmentID(attachmentID) {
		http.Error(w, "invalid workspace id or attachment id", http.StatusBadRequest)
		return
	}

	// IDOR 防護：非工作區成員（例如僅受邀單篇文章的外部協作者）僅可下載至少被一篇可見文件引用的附件
	if userID := strings.TrimSpace(auth.GetUserID(r)); userID != "" {
		wsRole, _ := r.Context().Value(WorkspaceRoleKey).(string)
		userEmail, _ := r.Context().Value(UserEmailKey).(string)
		if wsRole == "" && userEmail == "" {
			wsRole, userEmail, _ = GetWorkspaceUserRole(h.DataDir, userID, wsID)
		}
		if wsRole == "" {
			rUnlock := rLockWorkspace(h.DataDir, wsID)
			var wsMeta model.WorkspaceMeta
			metaErr := storage.ReadJSON(filepath.Join(h.DataDir, "workspaces", wsID, "meta.json"), &wsMeta)
			hasAccess := false
			if metaErr == nil {
				filteredMeta, allowed := FilterMetaForUser(h.DataDir, wsID, wsRole, userEmail, wsMeta)
				if allowed {
					for docID, summary := range filteredMeta.DocMeta {
						if summary.DeletedAt > 0 || !isSafeDocID(docID) {
							continue
						}
						var doc model.Document
						if storage.ReadJSON(filepath.Join(h.DataDir, "workspaces", wsID, "docs", docID+".json"), &doc) != nil || doc.DeletedAt > 0 {
							continue
						}
						for _, refID := range extractDocAttachmentIDs(doc) {
							if refID == attachmentID {
								hasAccess = true
								break
							}
						}
						if hasAccess {
							break
						}
					}
				}
			}
			rUnlock()
			if !hasAccess {
				http.Error(w, `{"error":"Forbidden: 您沒有此附件的下載權限"}`, http.StatusForbidden)
				return
			}
		}
	}

	dir := h.attachmentsDir(wsID)

	// 讀取元資料以取得原始檔名與 Content-Type
	metaPath := filepath.Join(dir, attachmentID+".meta.json")
	var meta AttachmentMeta
	if metaBytes, err := os.ReadFile(metaPath); err == nil {
		_ = json.Unmarshal(metaBytes, &meta)
	}

	// 以目錄列舉精確檔名比對取代 filepath.Glob，徹底阻斷萬用字元越權下載 (如 GET /attachments/*)
	filePath := findLocalAttachmentFile(dir, attachmentID)
	if filePath == "" && h.R2Publisher != nil {
		r2Ctx, cancel := context.WithTimeout(r.Context(), defaultR2SyncTimeout)
		fetchedPath, fetchedMeta, ok := fetchAttachmentFromR2(r2Ctx, h.DataDir, h.R2Publisher, wsID, attachmentID)
		cancel()
		if ok {
			filePath = fetchedPath
			if meta.FileName == "" && fetchedMeta.FileName != "" {
				meta = fetchedMeta
			}
		}
	}

	if filePath == "" {
		http.Error(w, "attachment not found", http.StatusNotFound)
		return
	}

	f, err := os.Open(filePath)
	if err != nil {
		http.Error(w, "failed to open attachment", http.StatusInternalServerError)
		return
	}
	defer f.Close()

	fi, _ := f.Stat()

	// 設定防嗅探、防 CRLF 注入的安全下載標頭
	fileName := sanitizeAttachmentHeaderFilename(meta.FileName)
	if meta.FileName == "" {
		fileName = sanitizeAttachmentHeaderFilename(filepath.Base(filePath))
	}
	contentType := sanitizeAttachmentContentType(meta.ContentType)

	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, fileName))
	if fi != nil {
		w.Header().Set("Content-Length", strconv.FormatInt(fi.Size(), 10))
	}
	w.Header().Set("Cache-Control", "private, max-age=3600")

	_, _ = io.Copy(w, f)
}

func collectAttachmentIDsFromAny(v interface{}, seen map[string]bool) {
	switch val := v.(type) {
	case string:
		for _, m := range attachmentIDPattern.FindAllString(val, -1) {
			if isSafeAttachmentID(m) {
				seen[m] = true
			}
		}
	case map[string]interface{}:
		for _, item := range val {
			collectAttachmentIDsFromAny(item, seen)
		}
	case []interface{}:
		for _, item := range val {
			collectAttachmentIDsFromAny(item, seen)
		}
	}
}

// extractDocAttachmentIDs 提取單篇文件所有區塊與封面中引用的合法附件 ID (att-<hex>)
func extractDocAttachmentIDs(doc model.Document) []string {
	seen := make(map[string]bool)
	collectAttachmentIDsFromAny(doc.CoverImage, seen)
	collectAttachmentIDsFromAny(doc.CoverURL, seen)
	for _, blk := range doc.Blocks {
		collectAttachmentIDsFromAny(blk.Content, seen)
		if blk.Meta != nil {
			collectAttachmentIDsFromAny(blk.Meta, seen)
		}
	}
	if len(seen) == 0 {
		return nil
	}
	out := make([]string, 0, len(seen))
	for id := range seen {
		out = append(out, id)
	}
	return out
}

func rewriteStringWorkspaceAttachmentURL(s, srcWsID, dstWsID string) (string, bool) {
	oldSeg := "/workspaces/" + srcWsID + "/attachments/"
	newSeg := "/workspaces/" + dstWsID + "/attachments/"
	if !strings.Contains(s, oldSeg) {
		return s, false
	}
	return strings.ReplaceAll(s, oldSeg, newSeg), true
}

func rewriteAnyWorkspaceAttachmentURL(v interface{}, srcWsID, dstWsID string) (interface{}, bool) {
	switch val := v.(type) {
	case string:
		return rewriteStringWorkspaceAttachmentURL(val, srcWsID, dstWsID)
	case map[string]interface{}:
		changed := false
		for k, item := range val {
			if updated, ok := rewriteAnyWorkspaceAttachmentURL(item, srcWsID, dstWsID); ok {
				val[k] = updated
				changed = true
			}
		}
		return val, changed
	case []interface{}:
		changed := false
		for i, item := range val {
			if updated, ok := rewriteAnyWorkspaceAttachmentURL(item, srcWsID, dstWsID); ok {
				val[i] = updated
				changed = true
			}
		}
		return val, changed
	default:
		return v, false
	}
}

// rewriteDocAttachmentWorkspaceURLs 跨工作區搬移文件時改寫內嵌附件 URL 的 workspaceId
func rewriteDocAttachmentWorkspaceURLs(doc *model.Document, srcWsID, dstWsID string) bool {
	if doc == nil || srcWsID == dstWsID {
		return false
	}
	changed := false
	if s, ok := rewriteStringWorkspaceAttachmentURL(doc.CoverImage, srcWsID, dstWsID); ok {
		doc.CoverImage = s
		changed = true
	}
	if s, ok := rewriteStringWorkspaceAttachmentURL(doc.CoverURL, srcWsID, dstWsID); ok {
		doc.CoverURL = s
		changed = true
	}
	for i := range doc.Blocks {
		if s, ok := rewriteStringWorkspaceAttachmentURL(doc.Blocks[i].Content, srcWsID, dstWsID); ok {
			doc.Blocks[i].Content = s
			changed = true
		}
		if doc.Blocks[i].Meta != nil {
			if _, ok := rewriteAnyWorkspaceAttachmentURL(doc.Blocks[i].Meta, srcWsID, dstWsID); ok {
				changed = true
			}
		}
	}
	return changed
}

// collectWorkspaceReferencedAttachmentIDsLocked 掃描工作區內所有剩餘磁碟文件所引用的附件 ID 集合
func collectWorkspaceReferencedAttachmentIDsLocked(dataDir, wsID string) map[string]bool {
	referenced := make(map[string]bool)
	docsDir := filepath.Join(dataDir, "workspaces", wsID, "docs")
	entries, err := os.ReadDir(docsDir)
	if err != nil {
		return referenced
	}
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		var d model.Document
		if storage.ReadJSON(filepath.Join(docsDir, entry.Name()), &d) == nil {
			for _, attID := range extractDocAttachmentIDs(d) {
				referenced[attID] = true
			}
		}
	}
	return referenced
}

func deleteLocalAttachmentFiles(dir, attID string) []string {
	var deletedNames []string
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	metaName := attID + ".meta.json"
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		if name == attID || name == metaName || strings.HasPrefix(name, attID+".") {
			if err := storage.DeleteFile(filepath.Join(dir, name)); err == nil {
				deletedNames = append(deletedNames, name)
			}
		}
	}
	return deletedNames
}

// migrateWorkspaceAttachmentsLocked 在跨工作區 MoveDoc 持雙鎖期間完成附件本地遷移（零鎖內 R2 網路 I/O），
// 並回傳待鎖釋放後執行的 R2 上傳與來源孤兒清理閉包清單。
func migrateWorkspaceAttachmentsLocked(
	dataDir, srcWsID, dstWsID, srcOwnerEmail, dstOwnerEmail string,
	candidateAttIDs []string,
	r2Pub *publish.R2Publisher,
	r2Queue *storage.WriteBehindQueue,
) []func() {
	if len(candidateAttIDs) == 0 || srcWsID == dstWsID {
		return nil
	}
	uniqueAtts := make([]string, 0, len(candidateAttIDs))
	seen := make(map[string]bool, len(candidateAttIDs))
	for _, id := range candidateAttIDs {
		if isSafeAttachmentID(id) && !seen[id] {
			seen[id] = true
			uniqueAtts = append(uniqueAtts, id)
		}
	}
	if len(uniqueAtts) == 0 {
		return nil
	}

	srcDir := filepath.Join(dataDir, "workspaces", srcWsID, "attachments")
	dstDir := filepath.Join(dataDir, "workspaces", dstWsID, "attachments")
	_ = os.MkdirAll(dstDir, 0755)

	stillRefInSrc := collectWorkspaceReferencedAttachmentIDsLocked(dataDir, srcWsID)
	var postJobs []func()

	for _, attID := range uniqueAtts {
		srcFilePath := findLocalAttachmentFile(srcDir, attID)
		srcMetaPath := filepath.Join(srcDir, attID+".meta.json")
		var meta AttachmentMeta
		hasMeta := storage.ReadJSON(srcMetaPath, &meta) == nil

		copiedFileName := ""
		copiedContentType := "application/octet-stream"
		if hasMeta {
			meta.WorkspaceID = dstWsID
			copiedContentType = sanitizeAttachmentContentType(meta.ContentType)
			_ = storage.WriteJSONAtomic(filepath.Join(dstDir, attID+".meta.json"), meta)
		}
		if srcFilePath != "" {
			if raw, err := os.ReadFile(srcFilePath); err == nil {
				copiedFileName = filepath.Base(srcFilePath)
				_ = storage.WriteFileAtomic(filepath.Join(dstDir, copiedFileName), raw)
			}
		}

		// 若來源區已無任何文件引用此附件，刪除來源本地附件檔
		shouldDeleteSrc := !stillRefInSrc[attID]
		var deletedSrcNames []string
		if shouldDeleteSrc {
			deletedSrcNames = deleteLocalAttachmentFiles(srcDir, attID)
		}

		if r2Pub != nil {
			attIDCopy := attID
			fileNameCopy := copiedFileName
			ctCopy := copiedContentType
			hasMetaCopy := hasMeta
			metaCopy := meta
			delSrcCopy := shouldDeleteSrc
			delSrcNamesCopy := deletedSrcNames
			postJobs = append(postJobs, func() {
				dispatchR2Job(r2Queue, "att-move:"+dstWsID+":"+attIDCopy, func(ctx context.Context) error {
					// 若來源本地缺檔但 R2 存在，先從來源 R2 回源再寫入目標本地與目標 R2
					if fileNameCopy == "" && srcOwnerEmail != "" {
						keys, listErr := r2Pub.ListWorkspaceAttachmentKeys(ctx, srcOwnerEmail, srcWsID, attIDCopy)
						if listErr == nil {
							for _, k := range keys {
								base := filepath.Base(k)
								if base == attIDCopy+".meta.json" {
									if mBytes, err := r2Pub.GetWorkspaceAttachment(ctx, srcOwnerEmail, srcWsID, base); err == nil {
										if json.Unmarshal(mBytes, &metaCopy) == nil {
											metaCopy.WorkspaceID = dstWsID
											hasMetaCopy = true
											ctCopy = sanitizeAttachmentContentType(metaCopy.ContentType)
											_ = storage.WriteJSONAtomic(filepath.Join(dstDir, base), metaCopy)
										}
									}
									continue
								}
								if base == attIDCopy || strings.HasPrefix(base, attIDCopy+".") {
									if data, err := r2Pub.GetWorkspaceAttachment(ctx, srcOwnerEmail, srcWsID, base); err == nil {
										fileNameCopy = base
										_ = storage.WriteFileAtomic(filepath.Join(dstDir, base), data)
									}
								}
							}
						}
					}

					// 上傳目標工作區附件至 R2
					if dstOwnerEmail != "" {
						if fileNameCopy != "" {
							if data, err := os.ReadFile(filepath.Join(dstDir, fileNameCopy)); err == nil {
								if err := r2Pub.SyncWorkspaceAttachment(ctx, dstOwnerEmail, dstWsID, fileNameCopy, ctCopy, data); err != nil {
									logR2SyncErr("SyncWorkspaceAttachment", dstWsID, fileNameCopy, err)
									return err
								}
							}
						}
						if hasMetaCopy {
							metaBytes, _ := json.MarshalIndent(metaCopy, "", "  ")
							if err := r2Pub.SyncWorkspaceAttachment(ctx, dstOwnerEmail, dstWsID, attIDCopy+".meta.json", "application/json; charset=utf-8", metaBytes); err != nil {
								logR2SyncErr("SyncWorkspaceAttachmentMeta", dstWsID, attIDCopy+".meta.json", err)
								return err
							}
						}
					}

					// 清理來源工作區 R2 孤兒附件
					if delSrcCopy && srcOwnerEmail != "" {
						namesToDelete := make(map[string]bool)
						for _, n := range delSrcNamesCopy {
							namesToDelete[n] = true
						}
						if fileNameCopy != "" {
							namesToDelete[fileNameCopy] = true
						}
						namesToDelete[attIDCopy+".meta.json"] = true
						for n := range namesToDelete {
							_ = r2Pub.DeleteWorkspaceAttachment(ctx, srcOwnerEmail, srcWsID, n)
						}
					}
					return nil
				})
			})
		}
	}

	return postJobs
}

// cleanupOrphanAttachmentsLocked 在 PurgeTrashDoc / EmptyTrash 持鎖永久刪除文檔後，
// 檢查並刪除本地已無任何剩餘文檔引用的孤兒附件，並回傳待鎖釋放後非同步清理 R2 的閉包清單。
func cleanupOrphanAttachmentsLocked(
	dataDir, wsID, ownerEmail string,
	candidateAttIDs []string,
	r2Pub *publish.R2Publisher,
	r2Queue *storage.WriteBehindQueue,
) []func() {
	if len(candidateAttIDs) == 0 {
		return nil
	}
	uniqueAtts := make([]string, 0, len(candidateAttIDs))
	seen := make(map[string]bool, len(candidateAttIDs))
	for _, id := range candidateAttIDs {
		if isSafeAttachmentID(id) && !seen[id] {
			seen[id] = true
			uniqueAtts = append(uniqueAtts, id)
		}
	}
	if len(uniqueAtts) == 0 {
		return nil
	}

	stillReferenced := collectWorkspaceReferencedAttachmentIDsLocked(dataDir, wsID)
	attDir := filepath.Join(dataDir, "workspaces", wsID, "attachments")
	var postJobs []func()

	for _, attID := range uniqueAtts {
		if stillReferenced[attID] {
			continue
		}
		deletedNames := deleteLocalAttachmentFiles(attDir, attID)
		if r2Pub != nil && ownerEmail != "" {
			attIDCopy := attID
			deletedCopy := deletedNames
			postJobs = append(postJobs, func() {
				dispatchR2Job(r2Queue, "att-del:"+wsID+":"+attIDCopy, func(ctx context.Context) error {
					names := make(map[string]bool)
					for _, n := range deletedCopy {
						names[n] = true
					}
					names[attIDCopy+".meta.json"] = true
					if keys, err := r2Pub.ListWorkspaceAttachmentKeys(ctx, ownerEmail, wsID, attIDCopy); err == nil {
						for _, k := range keys {
							names[filepath.Base(k)] = true
						}
					}
					for name := range names {
						logR2SyncErr("DeleteWorkspaceAttachment", wsID, name, r2Pub.DeleteWorkspaceAttachment(ctx, ownerEmail, wsID, name))
					}
					return nil
				})
			})
		}
	}
	return postJobs
}
