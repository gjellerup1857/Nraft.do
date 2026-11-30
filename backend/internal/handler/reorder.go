package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

var validDocIDRegex = regexp.MustCompile(`^[a-zA-Z0-9\-_]+$`)

// ReorderDocs 批次重新排序指定資料夾或頂層底下的文件清單；
// 以 *string 區分未傳 parentFolderId（僅改順序）與明確傳 ""/"folder-root"/"root"（移回未分類），
// 並級聯更新子孫 SubDocs、graph.json 與 Cloudflare R2 新舊路徑物件。
func (h *DocHandler) ReorderDocs(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")

	var req struct {
		ParentFolderID *string  `json:"parentFolderId"`
		OrderedDocIDs  []string `json:"orderedDocIds"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&req); err != nil {
		http.Error(w, `{"error":"Invalid request payload"}`, http.StatusBadRequest)
		return
	}

	unlock := h.lockWorkspace(wsID)

	metaPath := h.getMetaPath(wsID)
	var meta model.WorkspaceMeta
	if err := storage.ReadJSON(metaPath, &meta); err != nil {
		unlock()
		http.Error(w, `{"error":"Workspace meta not found"}`, http.StatusNotFound)
		return
	}

	if meta.DocMeta == nil {
		meta.DocMeta = make(map[string]model.DocSummary)
	}

	hasParentFolder := req.ParentFolderID != nil
	targetFolderID := ""
	if hasParentFolder {
		targetFolderID = normalizeFolderID(*req.ParentFolderID)
		if targetFolderID != "" && !isValidActiveFolder(&meta, targetFolderID) {
			unlock()
			http.Error(w, `{"error":"Parent folder does not exist"}`, http.StatusBadRequest)
			return
		}
	}

	// 檢查 docID 格式並去重，防止路徑遍歷、跳號與重複 R2 上傳
	seenOrdered := make(map[string]bool, len(req.OrderedDocIDs))
	uniqueDocIDs := make([]string, 0, len(req.OrderedDocIDs))
	for _, docID := range req.OrderedDocIDs {
		if strings.Contains(docID, "/") || strings.Contains(docID, "\\") || strings.Contains(docID, "..") || !validDocIDRegex.MatchString(docID) {
			unlock()
			http.Error(w, `{"error":"Invalid document ID format"}`, http.StatusBadRequest)
			return
		}
		if !seenOrdered[docID] {
			seenOrdered[docID] = true
			uniqueDocIDs = append(uniqueDocIDs, docID)
		}
	}

	type r2DocSyncItem struct {
		doc           model.Document
		oldFolders    []string
		folderChanged bool
	}
	r2SyncOrder := make([]string, 0, len(uniqueDocIDs))
	r2SyncByID := make(map[string]*r2DocSyncItem, len(uniqueDocIDs))
	enqueueR2Sync := func(doc model.Document, folderChanged bool, oldFolders ...string) {
		if existing, ok := r2SyncByID[doc.ID]; ok {
			existing.doc = doc
			if folderChanged {
				existing.folderChanged = true
			}
			existing.oldFolders = append(existing.oldFolders, oldFolders...)
			return
		}
		r2SyncOrder = append(r2SyncOrder, doc.ID)
		r2SyncByID[doc.ID] = &r2DocSyncItem{
			doc:           doc,
			oldFolders:    append([]string(nil), oldFolders...),
			folderChanged: folderChanged,
		}
	}

	graphFolderUpdates := make(map[string]string)
	now := time.Now().UnixMilli()

	// 依照傳入的 ID 順序更新 Order 權重（1.0, 2.0, 3.0...）與 FolderID（若明確傳入 parentFolderId）
	for i, docID := range uniqueDocIDs {
		orderVal := float64(i + 1)
		summary, exists := meta.DocMeta[docID]
		if !exists {
			// docID 不存在於當前工作區的 DocMeta 中，絕對不觸碰磁碟檔案
			continue
		}

		oldSummaryFolder := summary.FolderID
		summaryOrderChanged := summary.Order != orderVal
		summary.Order = orderVal
		summaryFolderChanged := false
		if hasParentFolder && (summary.FolderID != targetFolderID || normalizeFolderID(summary.FolderID) != targetFolderID) {
			summary.FolderID = targetFolderID
			summary.UpdatedAt = now
			summaryFolderChanged = true
		}
		meta.DocMeta[docID] = summary

		// 僅在 Order 或 FolderID 實際改變時重寫磁碟與同步 R2，避免大型資料夾排序觸發無謂全量上傳
		docPath := h.getDocPath(wsID, docID)
		var doc model.Document
		docFolderChanged := false
		if err := storage.ReadJSON(docPath, &doc); err == nil {
			oldDocFolder := doc.FolderID
			docOrderChanged := doc.Order != orderVal
			if hasParentFolder && (doc.FolderID != targetFolderID || normalizeFolderID(doc.FolderID) != targetFolderID) {
				doc.FolderID = targetFolderID
				doc.UpdatedAt = now
				docFolderChanged = true
			}
			if docOrderChanged {
				doc.Order = orderVal
			}
			if docOrderChanged || summaryOrderChanged || docFolderChanged || summaryFolderChanged {
				_ = storage.WriteJSONAtomic(docPath, doc)
				enqueueR2Sync(doc, docFolderChanged || summaryFolderChanged, oldDocFolder, oldSummaryFolder)
			}
		}

		if hasParentFolder && (summaryFolderChanged || docFolderChanged) {
			graphFolderUpdates[docID] = targetFolderID

			// 級聯更新子孫 SubDocs 之 FolderID（跳過仍被其他活躍文件共享引用的 SubDoc）
			descendantIDs := h.collectDescendantSubDocIDs(wsID, docID, &meta, true)
			if len(descendantIDs) > 0 {
				excludedIDs := make(map[string]bool, len(descendantIDs)+1)
				excludedIDs[docID] = true
				for _, id := range descendantIDs {
					excludedIDs[id] = true
				}
				for _, subID := range descendantIDs {
					if otherRef, _ := h.isSubDocReferencedByOtherActiveDoc(wsID, subID, excludedIDs, &meta); otherRef {
						continue
					}
					oldSubSummaryFolder := ""
					if subSummary, ok := meta.DocMeta[subID]; ok {
						oldSubSummaryFolder = subSummary.FolderID
						if subSummary.FolderID != targetFolderID {
							subSummary.FolderID = targetFolderID
							subSummary.UpdatedAt = now
							meta.DocMeta[subID] = subSummary
						}
					}
					subPath := h.getDocPath(wsID, subID)
					var subDoc model.Document
					if storage.ReadJSON(subPath, &subDoc) == nil {
						oldSubFolder := subDoc.FolderID
						if subDoc.FolderID != targetFolderID || oldSubSummaryFolder != targetFolderID {
							subDoc.FolderID = targetFolderID
							subDoc.UpdatedAt = now
							_ = storage.WriteJSONAtomic(subPath, subDoc)
							enqueueR2Sync(subDoc, true, oldSubFolder, oldSubSummaryFolder)
						}
					}
					graphFolderUpdates[subID] = targetFolderID
				}
			}
		}
	}

	meta.UpdatedAt = now
	if err := storage.WriteJSONAtomic(metaPath, meta); err != nil {
		unlock()
		http.Error(w, `{"error":"Failed to save reordered metadata"}`, http.StatusInternalServerError)
		return
	}
	if len(graphFolderUpdates) > 0 {
		h.updateGraphNodesFolderLocked(wsID, graphFolderUpdates)
	}
	ownerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
	unlock()

	if h.R2Publisher != nil && ownerEmail != "" {
		r2Pub := h.R2Publisher
		for _, id := range r2SyncOrder {
			item := r2SyncByID[id]
			dispatchR2Job(h.R2Queue, "doc:"+wsID+":"+item.doc.ID, func(ctx context.Context) error {
				syncErr := r2Pub.SyncWorkspaceDoc(ctx, ownerEmail, wsID, item.doc.FolderID, item.doc.ID, item.doc)
				logR2SyncErr("SyncWorkspaceDoc", wsID, item.doc.ID, syncErr)
				if syncErr == nil && item.folderChanged {
					cands := append(append([]string(nil), item.oldFolders...), "root")
					deleteDocOldR2Keys(ctx, r2Pub, ownerEmail, wsID, item.doc.ID, item.doc.FolderID, false, cands...)
				}
				return syncErr
			})
		}
		dispatchWorkspaceMetaR2Sync(h.R2Queue, r2Pub, h.DataDir, wsID, ownerEmail)
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"ok":   true,
	})
}
