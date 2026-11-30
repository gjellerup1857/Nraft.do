package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

// GetTrash 取得工作區中已軟刪除 (DeletedAt > 0) 的頂層文件與資料夾列表（排除隨父文件或刪塊產生的子頁 SubDoc）
func (h *DocHandler) GetTrash(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	userID := auth.GetUserID(r)

	var wsRole, userEmail string
	if userID != "" {
		wsRole, userEmail, _ = GetWorkspaceUserRole(h.DataDir, userID, wsID)
	}

	unlock := h.rLockWorkspace(wsID)
	defer unlock()

	metaPath := h.getMetaPath(wsID)

	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &meta)

	if userID != "" {
		filtered, allowed := FilterMetaForUser(h.DataDir, wsID, wsRole, userEmail, meta)
		if !allowed {
			http.Error(w, `{"error":"Forbidden: 您沒有此工作區垃圾桶的檢視權限"}`, http.StatusForbidden)
			return
		}
		meta = filtered
	}

	// 收集工作區內所有文檔引用的 subDocId（含舊版未標記 IsSubDoc/ParentDocID 的歷史子頁）
	referencedSubIDs := make(map[string]bool)
	for docID := range meta.DocMeta {
		if !isSafeDocID(docID) {
			continue
		}
		var d model.Document
		if storage.ReadJSON(h.getDocPath(wsID, docID), &d) == nil {
			for _, subID := range extractBlockSubDocIDs(d) {
				referencedSubIDs[subID] = true
			}
		}
	}

	var trashDocs []model.DocSummary
	for docID, summary := range meta.DocMeta {
		if summary.DeletedAt > 0 && !summary.IsSubDoc && strings.TrimSpace(summary.ParentDocID) == "" && !referencedSubIDs[docID] {
			trashDocs = append(trashDocs, summary)
		}
	}

	// 依刪除時間倒序排列（統一將秒/毫秒時間戳正規化為毫秒後比較，相同時間以 ID 升序作為決定性 tie-breaker）
	sort.Slice(trashDocs, func(i, j int) bool {
		delI := storage.NormalizeTimestampMs(trashDocs[i].DeletedAt, 0)
		delJ := storage.NormalizeTimestampMs(trashDocs[j].DeletedAt, 0)
		if delI != delJ {
			return delI > delJ
		}
		return trashDocs[i].ID < trashDocs[j].ID
	})

	var trashFolders []model.Folder
	for _, f := range meta.Folders {
		if f.DeletedAt > 0 {
			trashFolders = append(trashFolders, f)
		}
	}
	sort.Slice(trashFolders, func(i, j int) bool {
		delI := storage.NormalizeTimestampMs(trashFolders[i].DeletedAt, 0)
		delJ := storage.NormalizeTimestampMs(trashFolders[j].DeletedAt, 0)
		if delI != delJ {
			return delI > delJ
		}
		return trashFolders[i].ID < trashFolders[j].ID
	})

	if trashDocs == nil {
		trashDocs = []model.DocSummary{}
	}
	if trashFolders == nil {
		trashFolders = []model.Folder{}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"docs":    trashDocs,
			"folders": trashFolders,
		},
	})
}

// RestoreDoc 將指定文檔從垃圾桶還原至常規工作區列表，並級聯還原其目前仍引用的子孫 SubDocs（R2 同步移出寫鎖）
func (h *DocHandler) RestoreDoc(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	docID := chi.URLParam(r, "id")
	if !isSafeDocID(wsID) || !isSafeDocID(docID) {
		http.Error(w, `{"error":"Invalid workspace or document ID"}`, http.StatusBadRequest)
		return
	}

	unlock := h.lockWorkspace(wsID)

	docPath := h.getDocPath(wsID, docID)
	metaPath := h.getMetaPath(wsID)

	var doc model.Document
	var meta model.WorkspaceMeta
	docExists := storage.ReadJSON(docPath, &doc) == nil
	_ = storage.ReadJSON(metaPath, &meta)
	if meta.DocMeta == nil {
		meta.DocMeta = make(map[string]model.DocSummary)
	}

	summary, summaryExists := meta.DocMeta[docID]
	if !docExists && !summaryExists {
		unlock()
		http.Error(w, `{"error":"Document not found in trash"}`, http.StatusNotFound)
		return
	}

	// 檢查原所屬資料夾是否仍存在且未被軟刪除；若原資料夾已刪除，自動歸位至未分類 ("")
	activeFolders := make(map[string]bool)
	for _, f := range meta.Folders {
		if f.ID != "" && f.ID != "folder-root" && f.DeletedAt == 0 {
			activeFolders[f.ID] = true
		}
	}

	nowMs := time.Now().UnixMilli()
	oldDocFolder := ""
	oldSummaryFolder := ""

	// 1. 還原文檔實體檔案中的 DeletedAt 與驗證 FolderID
	if docExists {
		oldDocFolder = doc.FolderID
		doc.DeletedAt = 0
		doc.FolderID = normalizeFolderID(doc.FolderID)
		if doc.FolderID != "" && !activeFolders[doc.FolderID] {
			doc.FolderID = ""
		}
		doc.UpdatedAt = nowMs
		_ = storage.WriteJSONAtomic(docPath, doc)
	}

	// 2. 還原 meta.DocMeta 中的 DeletedAt 與驗證 FolderID
	if summaryExists {
		oldSummaryFolder = summary.FolderID
		summary.DeletedAt = 0
		summary.FolderID = normalizeFolderID(summary.FolderID)
		if summary.FolderID != "" && !activeFolders[summary.FolderID] {
			summary.FolderID = ""
		}
		summary.UpdatedAt = nowMs
		meta.DocMeta[docID] = summary
	} else if docExists {
		meta.DocMeta[docID] = model.DocSummary{
			ID:         doc.ID,
			FolderID:   doc.FolderID,
			Title:      doc.Title,
			OwnerEmail: doc.OwnerEmail,
			UpdatedAt:  nowMs,
			DeletedAt:  0,
		}
	}

	// 2.5 級聯還原父文件目前區塊仍引用著的子孫 SubDocs（鎖內零網路 I/O，收集鎖外 R2 任務）
	referencedSubIDs := h.collectDescendantSubDocIDs(wsID, docID, &meta, false)
	restoredSubDocIDs, restoredSubDocs := h.restoreSubDocsLocalLocked(wsID, referencedSubIDs, activeFolders, docID, &meta)

	meta.UpdatedAt = nowMs
	_ = storage.WriteJSONAtomic(metaPath, meta)

	// 3. 恢復知識圖譜 (Graph) 與 index.sqlite 索引（含已還原之子孫）
	if docExists {
		excerpt := ""
		if summaryExists {
			excerpt = summary.Excerpt
		}
		h.SyncMetaAndGraph(wsID, doc, excerpt)
	}
	for _, subDoc := range restoredSubDocs {
		subExcerpt := ""
		if s, ok := meta.DocMeta[subDoc.ID]; ok {
			subExcerpt = s.Excerpt
		}
		h.SyncMetaAndGraph(wsID, subDoc, subExcerpt)
	}

	ownerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
	docSnap := doc
	unlock()

	// 4. 鎖外分派 R2 同步任務
	if h.R2Publisher != nil && ownerEmail != "" {
		r2Pub := h.R2Publisher
		if docExists {
			oldF1, oldF2 := oldDocFolder, oldSummaryFolder
			dispatchR2Job(h.R2Queue, "doc:"+wsID+":"+docID, func(ctx context.Context) error {
				syncErr := r2Pub.SyncWorkspaceDoc(ctx, ownerEmail, wsID, docSnap.FolderID, docID, docSnap)
				logR2SyncErr("SyncWorkspaceDoc", wsID, docID, syncErr)
				if syncErr == nil {
					deleteDocOldR2Keys(ctx, r2Pub, ownerEmail, wsID, docID, docSnap.FolderID, false, oldF1, oldF2, "root")
				}
				return syncErr
			})
		}
		for _, subDoc := range restoredSubDocs {
			subSnap := subDoc
			dispatchR2Job(h.R2Queue, "doc:"+wsID+":"+subSnap.ID, func(ctx context.Context) error {
				err := r2Pub.SyncWorkspaceDoc(ctx, ownerEmail, wsID, subSnap.FolderID, subSnap.ID, subSnap)
				logR2SyncErr("SyncWorkspaceDoc", wsID, subSnap.ID, err)
				return err
			})
		}
		dispatchWorkspaceMetaR2Sync(h.R2Queue, r2Pub, h.DataDir, wsID, ownerEmail)
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code":              0,
		"message":           "restored",
		"data":              doc,
		"restoredSubDocIds": restoredSubDocIDs,
	})
}

// PurgeTrashDoc 永久清除指定垃圾桶文檔及其所有子孫 SubDocs，
// 徹底刪除磁碟檔案、公開靜態頁面、孤兒附件、圖譜拓撲、SQLite 索引與鎖外 R2 物件
func (h *DocHandler) PurgeTrashDoc(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	docID := chi.URLParam(r, "id")
	if !isSafeDocID(wsID) || !isSafeDocID(docID) {
		http.Error(w, `{"error":"Invalid workspace or document ID"}`, http.StatusBadRequest)
		return
	}

	unlock := h.lockWorkspace(wsID)

	metaPath := h.getMetaPath(wsID)
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &meta)
	if meta.DocMeta == nil {
		meta.DocMeta = make(map[string]model.DocSummary)
	}

	// 嚴格驗證目標文件確實存在且已處於垃圾桶軟刪除狀態 (DeletedAt > 0)，禁止直接硬刪活躍文件
	var targetDoc model.Document
	targetDocExists := storage.ReadJSON(h.getDocPath(wsID, docID), &targetDoc) == nil
	targetSummary, targetSummaryExists := meta.DocMeta[docID]
	if !targetDocExists && !targetSummaryExists {
		unlock()
		http.Error(w, `{"error":"Document not found in trash"}`, http.StatusNotFound)
		return
	}
	isSoftDeleted := (targetSummaryExists && targetSummary.DeletedAt > 0) || (targetDocExists && targetDoc.DeletedAt > 0)
	if !isSoftDeleted {
		unlock()
		http.Error(w, `{"error":"Document is not in trash; soft-delete it before purging"}`, http.StatusBadRequest)
		return
	}

	descendantIDs := h.collectDescendantSubDocIDs(wsID, docID, &meta, true)
	excludedIDs := make(map[string]bool, len(descendantIDs)+1)
	excludedIDs[docID] = true
	for _, id := range descendantIDs {
		excludedIDs[id] = true
	}

	graphRemoveIDs := map[string]bool{docID: true}
	purgedAllIDs := make([]string, 0, len(descendantIDs)+1)
	purgedSubIDs := make([]string, 0)
	candidateAttIDs := make([]string, 0)
	r2CleanupItems := make([]docR2CleanupItem, 0, len(descendantIDs)+1)

	purgeOne := func(targetID string) {
		docPath := h.getDocPath(wsID, targetID)
		var doc model.Document
		docExists := storage.ReadJSON(docPath, &doc) == nil
		summary := meta.DocMeta[targetID]
		if docExists {
			candidateAttIDs = append(candidateAttIDs, extractDocAttachmentIDs(doc)...)
		}

		_ = storage.DeleteFile(docPath)

		var docPtr *model.Document
		if docExists {
			docCopy := doc
			docPtr = &docCopy
		}
		item := h.stageDocLocalCleanupAndR2Item(wsID, targetID, docPtr, summary.FolderID, summary.OwnerEmail)
		if h.R2Publisher != nil {
			r2CleanupItems = append(r2CleanupItems, item)
		}
		delete(meta.DocMeta, targetID)
		graphRemoveIDs[targetID] = true
		purgedAllIDs = append(purgedAllIDs, targetID)
	}

	// 1. 永久清除主文檔
	purgeOne(docID)

	// 2. 級聯永久清除未被其他活躍文件引用的所有子孫 SubDocs
	for _, subID := range descendantIDs {
		if otherRef, otherParentID := h.isSubDocReferencedByOtherActiveDoc(wsID, subID, excludedIDs, &meta); otherRef {
			h.reassignSharedSubDocLocked(wsID, subID, otherParentID, &meta)
			continue
		}
		purgeOne(subID)
		purgedSubIDs = append(purgedSubIDs, subID)
	}

	meta.UpdatedAt = time.Now().UnixMilli()
	_ = storage.WriteJSONAtomic(metaPath, meta)

	// 3. 徹底清理 Graph 圖譜與 index.sqlite 索引
	graphPath := h.getGraphPath(wsID)
	var graph model.GraphData
	if err := storage.ReadJSON(graphPath, &graph); err == nil {
		removeDocIDsFromGraph(&graph, graphRemoveIDs)
		_ = storage.WriteJSONAtomic(graphPath, graph)
	}
	deleteDocsBatchFromIndex(h.DataDir, wsID, purgedAllIDs)

	// 4. 清理已無任何文件引用的本地孤兒附件，並取得鎖外 R2 附件清理任務
	ownerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
	attR2Jobs := cleanupOrphanAttachmentsLocked(h.DataDir, wsID, ownerEmail, candidateAttIDs, h.R2Publisher, h.R2Queue)
	metaSnap := meta
	unlock()

	// 5. 鎖外執行 R2 文件、公開頁、孤兒附件與 Meta 清理同步
	if h.R2Publisher != nil {
		h.dispatchBatchDocR2Cleanup(wsID, ownerEmail, metaSnap, r2CleanupItems)
	}
	for _, job := range attR2Jobs {
		job()
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code":            0,
		"message":         "permanently purged",
		"purgedSubDocIds": purgedSubIDs,
	})
}

// EmptyTrash 一鍵清空整個工作區的垃圾桶，包含所有已軟刪除的頂層文件、子頁、資料夾與無引用孤兒附件，
// 所有 R2 清理全面移出工作區寫鎖並採限流並發 / Write-Behind 執行
func (h *DocHandler) EmptyTrash(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")

	unlock := h.lockWorkspace(wsID)

	metaPath := h.getMetaPath(wsID)
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &meta)
	if meta.DocMeta == nil {
		meta.DocMeta = make(map[string]model.DocSummary)
	}

	toPurgeSet := make(map[string]bool)
	for id, summary := range meta.DocMeta {
		if summary.DeletedAt > 0 {
			toPurgeSet[id] = true
			for _, descID := range h.collectDescendantSubDocIDs(wsID, id, &meta, true) {
				toPurgeSet[descID] = true
			}
		}
	}

	purgedIDs := make([]string, 0, len(toPurgeSet))
	graphRemoveIDs := make(map[string]bool, len(toPurgeSet))
	candidateAttIDs := make([]string, 0)
	r2CleanupItems := make([]docR2CleanupItem, 0, len(toPurgeSet))

	for targetID := range toPurgeSet {
		summary := meta.DocMeta[targetID]
		// 無論是否曾被標記軟刪除，只要仍被工作區內其他不在清除集合中的活躍文件引用，一律轉掛保護不誤刪
		if otherRef, otherParentID := h.isSubDocReferencedByOtherActiveDoc(wsID, targetID, toPurgeSet, &meta); otherRef {
			h.reassignSharedSubDocLocked(wsID, targetID, otherParentID, &meta)
			continue
		}

		docPath := h.getDocPath(wsID, targetID)
		var doc model.Document
		docExists := storage.ReadJSON(docPath, &doc) == nil
		if docExists {
			candidateAttIDs = append(candidateAttIDs, extractDocAttachmentIDs(doc)...)
		}
		_ = storage.DeleteFile(docPath)

		var docPtr *model.Document
		if docExists {
			docCopy := doc
			docPtr = &docCopy
		}
		item := h.stageDocLocalCleanupAndR2Item(wsID, targetID, docPtr, summary.FolderID, summary.OwnerEmail)
		if h.R2Publisher != nil {
			r2CleanupItems = append(r2CleanupItems, item)
		}
		delete(meta.DocMeta, targetID)
		graphRemoveIDs[targetID] = true
		purgedIDs = append(purgedIDs, targetID)
	}

	// 同步永久清除所有已軟刪除的資料夾 (f.DeletedAt > 0)
	purgedFolderIDs := make([]string, 0)
	if len(meta.Folders) > 0 {
		remainingFolders := make([]model.Folder, 0, len(meta.Folders))
		for _, f := range meta.Folders {
			if f.DeletedAt > 0 {
				purgedFolderIDs = append(purgedFolderIDs, f.ID)
				continue
			}
			remainingFolders = append(remainingFolders, f)
		}
		meta.Folders = remainingFolders
	}

	meta.UpdatedAt = time.Now().UnixMilli()
	_ = storage.WriteJSONAtomic(metaPath, meta)

	if len(graphRemoveIDs) > 0 {
		graphPath := h.getGraphPath(wsID)
		var graph model.GraphData
		if storage.ReadJSON(graphPath, &graph) == nil {
			removeDocIDsFromGraph(&graph, graphRemoveIDs)
			_ = storage.WriteJSONAtomic(graphPath, graph)
		}
	}
	deleteDocsBatchFromIndex(h.DataDir, wsID, purgedIDs)

	ownerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
	attR2Jobs := cleanupOrphanAttachmentsLocked(h.DataDir, wsID, ownerEmail, candidateAttIDs, h.R2Publisher, h.R2Queue)
	metaSnap := meta
	unlock()

	// 鎖外執行並發/非同步 R2 清理（每項獨立 timeout，不阻塞工作區寫鎖）
	if h.R2Publisher != nil {
		if len(purgedFolderIDs) > 0 && ownerEmail != "" {
			r2Pub := h.R2Publisher
			if h.R2Queue != nil {
				for _, fid := range purgedFolderIDs {
					if fid == "" {
						continue
					}
					fidCopy := fid
					dispatchR2Job(h.R2Queue, "folder-del:"+wsID+":"+fidCopy, func(ctx context.Context) error {
						err := r2Pub.DeleteWorkspaceFolder(ctx, ownerEmail, wsID, fidCopy)
						logR2SyncErr("DeleteWorkspaceFolder", wsID, fidCopy, err)
						return err
					})
				}
			} else {
				var wg sync.WaitGroup
				sem := make(chan struct{}, 8)
				for _, fid := range purgedFolderIDs {
					if fid == "" {
						continue
					}
					wg.Add(1)
					sem <- struct{}{}
					go func(folderID string) {
						defer wg.Done()
						defer func() { <-sem }()
						ctx, cancel := newR2SyncContext()
						defer cancel()
						logR2SyncErr("DeleteWorkspaceFolder", wsID, folderID, r2Pub.DeleteWorkspaceFolder(ctx, ownerEmail, wsID, folderID))
					}(fid)
				}
				wg.Wait()
			}
		}
		h.dispatchBatchDocR2Cleanup(wsID, ownerEmail, metaSnap, r2CleanupItems)
	}
	for _, job := range attR2Jobs {
		job()
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code":            0,
		"message":         "trash emptied",
		"purgedDocIds":    purgedIDs,
		"purgedFolderIds": purgedFolderIDs,
	})
}
