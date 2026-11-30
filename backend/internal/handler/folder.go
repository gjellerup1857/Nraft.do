package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

// UpdateFolder 修改資料夾名稱、父層 ID、圖示、顏色與自訂順序（支援局部欄位更新）
func (h *DocHandler) UpdateFolder(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	folderID := chi.URLParam(r, "id")

	if role, ok := r.Context().Value(WorkspaceRoleKey).(string); ok && role == "viewer" {
		http.Error(w, `{"error":"Forbidden: viewer cannot modify folders"}`, http.StatusForbidden)
		return
	}

	if folderID == "" || folderID == "folder-root" {
		http.Error(w, `{"error":"Cannot modify root folder"}`, http.StatusBadRequest)
		return
	}

	var req struct {
		Name     *string  `json:"name"`
		ParentID *string  `json:"parentId"`
		Icon     *string  `json:"icon"`
		Color    *string  `json:"color"`
		Order    *float64 `json:"order"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&req); err != nil {
		http.Error(w, `{"error":"Invalid request payload"}`, http.StatusBadRequest)
		return
	}

	var targetParentID string
	if req.ParentID != nil {
		targetParentID = normalizeFolderID(*req.ParentID)
		if targetParentID == folderID {
			http.Error(w, `{"error":"Folder cannot be its own parent"}`, http.StatusBadRequest)
			return
		}
	}

	if req.Name != nil && strings.TrimSpace(*req.Name) == "" {
		http.Error(w, `{"error":"Folder name cannot be empty"}`, http.StatusBadRequest)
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

	foundIdx := -1
	folderMap := make(map[string]model.Folder)
	for i, f := range meta.Folders {
		folderMap[f.ID] = f
		if f.ID == folderID {
			foundIdx = i
		}
	}

	if foundIdx == -1 {
		unlock()
		http.Error(w, `{"error":"Folder not found"}`, http.StatusNotFound)
		return
	}

	// 多跳資料夾成環防護與父資料夾合法性檢查
	if req.ParentID != nil && targetParentID != "" {
		targetParent, exists := folderMap[targetParentID]
		if !exists || targetParent.DeletedAt > 0 {
			unlock()
			http.Error(w, `{"error":"Parent folder does not exist"}`, http.StatusBadRequest)
			return
		}

		// 回溯祖先鏈，防範間接循環依賴（A -> B -> C -> A）
		curr := targetParentID
		visited := make(map[string]bool)
		for curr != "" && curr != "folder-root" && curr != "root" {
			if curr == folderID {
				unlock()
				http.Error(w, `{"error":"Cannot move folder into its own descendant"}`, http.StatusBadRequest)
				return
			}
			if visited[curr] {
				break
			}
			visited[curr] = true
			parent, ok := folderMap[curr]
			if !ok {
				break
			}
			curr = parent.ParentID
		}
	}

	// 僅更新有明確傳入的資料夾屬性，避免局部更新意外清空既有欄位
	if req.Name != nil {
		meta.Folders[foundIdx].Name = strings.TrimSpace(*req.Name)
	}
	if req.ParentID != nil {
		meta.Folders[foundIdx].ParentID = targetParentID
	}
	if req.Icon != nil {
		meta.Folders[foundIdx].Icon = strings.TrimSpace(*req.Icon)
	}
	if req.Color != nil {
		meta.Folders[foundIdx].Color = strings.TrimSpace(*req.Color)
	}
	if req.Order != nil {
		meta.Folders[foundIdx].Order = *req.Order
	}

	updatedFolder := meta.Folders[foundIdx]
	meta.UpdatedAt = time.Now().UnixMilli()
	if err := storage.WriteJSONAtomic(metaPath, meta); err != nil {
		unlock()
		http.Error(w, `{"error":"Failed to save folder update"}`, http.StatusInternalServerError)
		return
	}
	ownerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
	unlock()

	// 鎖外透過背景 Write-Behind 佇列同步資料夾與 Meta 至 Cloudflare R2
	if h.R2Publisher != nil && ownerEmail != "" {
		r2Pub := h.R2Publisher
		folderCopy := updatedFolder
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
		"data": updatedFolder,
	})
}
