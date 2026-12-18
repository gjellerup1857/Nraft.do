package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/publish"
	"nraft.do/backend/internal/storage"
)

type SyncHandler struct {
	DataDir     string
	DocHandler  *DocHandler
	R2Publisher *publish.R2Publisher
	R2Queue     *storage.WriteBehindQueue
}

func (h *SyncHandler) effectiveR2Queue() *storage.WriteBehindQueue {
	if h.R2Queue != nil {
		return h.R2Queue
	}
	if h.DocHandler != nil {
		return h.DocHandler.R2Queue
	}
	return nil
}

func (h *SyncHandler) effectiveR2Publisher() *publish.R2Publisher {
	if h.R2Publisher != nil {
		return h.R2Publisher
	}
	if h.DocHandler != nil {
		return h.DocHandler.R2Publisher
	}
	return nil
}

// GetRecentDocs 取得最近 N 天有修改的文件資料
func (h *SyncHandler) GetRecentDocs(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	daysStr := r.URL.Query().Get("days")
	days := 3
	if d, err := strconv.Atoi(daysStr); err == nil && d > 0 {
		days = d
	}

	threshold := time.Now().AddDate(0, 0, -days).UnixMilli()

	userID := auth.GetUserID(r)
	var wsRole, userEmail string
	if userID != "" {
		wsRole, userEmail, _ = GetWorkspaceUserRole(h.DataDir, userID, wsID)
	}

	unlock := rLockWorkspace(h.DataDir, wsID)
	defer unlock()

	metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &meta)

	if userID != "" {
		filtered, allowed := FilterMetaForUser(h.DataDir, wsID, wsRole, userEmail, meta)
		if !allowed {
			http.Error(w, `{"error":"Forbidden: 您沒有此工作區的檢視權限"}`, http.StatusForbidden)
			return
		}
		meta = filtered
	}

	docs := make([]model.Document, 0)
	for docID, summary := range meta.DocMeta {
		if summary.DeletedAt > 0 {
			continue
		}
		if summary.UpdatedAt >= threshold {
			docPath := filepath.Join(h.DataDir, "workspaces", wsID, "docs", docID+".json")
			var d model.Document
			if err := storage.ReadJSON(docPath, &d); err == nil && d.DeletedAt == 0 {
				// 防禦性對齊 FolderID，避免快取預載帶入 Split-Brain 舊值
				d.FolderID = normalizeFolderID(d.FolderID)
				metaFolder := normalizeFolderID(summary.FolderID)
				if d.FolderID != metaFolder && (metaFolder == "" || isValidActiveFolder(&meta, metaFolder)) {
					d.FolderID = metaFolder
				}
				docs = append(docs, d)
			}
		}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"since": threshold,
			"docs":  docs,
		},
	})
}

// UpdateSettings 更新工作區自訂設定 (包含工作區名稱、BYOK AI 金鑰等，並同步至 Cloudflare R2 雲端儲存)
func (h *SyncHandler) UpdateSettings(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	userID := auth.GetUserID(r)

	// 若 wsID 為 default 或空，自動映射為使用者擁有的主工作區
	if wsID == "default" || wsID == "ws-default" || wsID == "" {
		if userID != "" {
			if u, _ := ResolveUserByID(h.DataDir, userID); u != nil && len(u.Workspaces) > 0 {
				wsID = u.Workspaces[0]
			}
		}
	}
	if !isSafeDocID(wsID) {
		http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		return
	}

	var payload struct {
		Name              string                   `json:"name,omitempty"`
		Settings          *model.WorkspaceSettings `json:"settings,omitempty"`
		AIProvider        string                   `json:"aiProvider,omitempty"`
		AIBaseURL         string                   `json:"aiBaseUrl,omitempty"`
		AIKey             string                   `json:"aiKey,omitempty"`
		AIModel           string                   `json:"aiModel,omitempty"`
		AITemperature     *float64                 `json:"aiTemperature,omitempty"`
		AIMaxTokens       *int                     `json:"aiMaxTokens,omitempty"`
		AITopP            *float64                 `json:"aiTopP,omitempty"`
		AIReasoningEffort string                   `json:"aiReasoningEffort,omitempty"`
		AISystemPrompt    string                   `json:"aiSystemPrompt,omitempty"`
	}
	bodyBytes, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 4<<20))
	if err != nil {
		http.Error(w, `{"error":"Invalid payload"}`, http.StatusBadRequest)
		return
	}
	_ = json.Unmarshal(bodyBytes, &payload)

	var rawMap map[string]json.RawMessage
	_ = json.Unmarshal(bodyBytes, &rawMap)

	unlock := lockWorkspace(h.DataDir, wsID)

	metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &meta)
	if meta.WorkspaceID == "" {
		meta.WorkspaceID = wsID
	}
	if meta.DocMeta == nil {
		meta.DocMeta = make(map[string]model.DocSummary)
	}

	if userID != "" {
		wsRole, userEmail, _ := getWorkspaceUserRoleLocked(h.DataDir, userID, wsID, &meta)
		if wsRole != "owner" && wsRole != "editor" {
			unlock()
			http.Error(w, `{"error":"Forbidden: 您沒有此工作區的設定權限"}`, http.StatusForbidden)
			return
		}
		if meta.OwnerEmail == "" && userEmail != "" {
			meta.OwnerEmail = userEmail
		}
	}

	if payload.Name != "" {
		meta.Name = strings.TrimSpace(payload.Name)
	}
	_, hasSettingsObj := rawMap["settings"]
	hasFlatAISettings := false
	for _, k := range []string{"aiProvider", "aiBaseUrl", "aiKey", "aiModel", "aiTemperature", "aiMaxTokens", "aiTopP", "aiReasoningEffort", "aiSystemPrompt"} {
		if _, ok := rawMap[k]; ok {
			hasFlatAISettings = true
			break
		}
	}
	if hasSettingsObj && payload.Settings != nil {
		existingInstalled := meta.Settings.InstalledPlugins
		existingCustom := meta.Settings.CustomPlugins
		var settingsRawMap map[string]json.RawMessage
		_ = json.Unmarshal(rawMap["settings"], &settingsRawMap)
		meta.Settings = *payload.Settings
		if _, hasInstalled := settingsRawMap["installedPlugins"]; !hasInstalled && existingInstalled != nil {
			meta.Settings.InstalledPlugins = existingInstalled
		}
		if _, hasCustom := settingsRawMap["customPlugins"]; !hasCustom && existingCustom != nil {
			meta.Settings.CustomPlugins = existingCustom
		}
	} else if hasFlatAISettings {
		if _, ok := rawMap["aiProvider"]; ok {
			meta.Settings.AIProvider = payload.AIProvider
		}
		if _, ok := rawMap["aiBaseUrl"]; ok {
			meta.Settings.AIBaseURL = payload.AIBaseURL
		}
		if _, ok := rawMap["aiKey"]; ok {
			meta.Settings.AIKey = payload.AIKey
		}
		if _, ok := rawMap["aiModel"]; ok {
			meta.Settings.AIModel = payload.AIModel
		}
		if _, ok := rawMap["aiTemperature"]; ok {
			meta.Settings.AITemperature = payload.AITemperature
		}
		if _, ok := rawMap["aiMaxTokens"]; ok {
			meta.Settings.AIMaxTokens = payload.AIMaxTokens
		}
		if _, ok := rawMap["aiTopP"]; ok {
			meta.Settings.AITopP = payload.AITopP
		}
		if _, ok := rawMap["aiReasoningEffort"]; ok {
			meta.Settings.AIReasoningEffort = payload.AIReasoningEffort
		}
		if _, ok := rawMap["aiSystemPrompt"]; ok {
			meta.Settings.AISystemPrompt = payload.AISystemPrompt
		}
	}
	meta.UpdatedAt = time.Now().UnixMilli()
	_ = storage.WriteJSONAtomic(metaPath, meta)

	ownerEmail := meta.OwnerEmail
	if isOrphanLocalEmail(ownerEmail) {
		ownerEmail = ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
	}
	unlock()

	// 鎖外透過背景 Write-Behind 佇列同步最新工作區元資料至 Cloudflare R2
	if r2Pub := h.effectiveR2Publisher(); r2Pub != nil && ownerEmail != "" {
		dispatchWorkspaceMetaR2Sync(h.effectiveR2Queue(), r2Pub, h.DataDir, wsID, ownerEmail)
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": meta,
	})
}

// ResolveConflictRequest 客戶端離線同步比對請求
type ResolveConflictRequest struct {
	ClientDoc     model.Document `json:"clientDoc"`
	ClientBaseVer int64          `json:"clientBaseVer"` // 客戶端編輯前的版本時間戳
}

// SyncDocWithConflictCheck 帶有衝突副本保險機制的文件同步（受全域工作區鎖保護並完整同步至 R2）
func (h *SyncHandler) SyncDocWithConflictCheck(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	if !isSafeDocID(wsID) {
		http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		return
	}

	var req ResolveConflictRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20)).Decode(&req); err != nil {
		http.Error(w, `{"error":"Invalid payload"}`, http.StatusBadRequest)
		return
	}
	req.ClientDoc.ID = strings.TrimSpace(req.ClientDoc.ID)
	if !isSafeDocID(req.ClientDoc.ID) {
		http.Error(w, `{"error":"Invalid document ID"}`, http.StatusBadRequest)
		return
	}
	req.ClientDoc.ParentDocID = strings.TrimSpace(req.ClientDoc.ParentDocID)
	if req.ClientDoc.ParentDocID != "" && !isSafeDocID(req.ClientDoc.ParentDocID) {
		http.Error(w, `{"error":"Invalid parent document ID"}`, http.StatusBadRequest)
		return
	}

	userID := auth.GetUserID(r)

	unlock := lockWorkspace(h.DataDir, wsID)

	metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
	var existingMeta model.WorkspaceMeta
	hasExistingMeta := storage.ReadJSON(metaPath, &existingMeta) == nil

	docPath := filepath.Join(h.DataDir, "workspaces", wsID, "docs", req.ClientDoc.ID+".json")
	var serverDoc model.Document
	hasServerDoc := false
	hasConflict := false

	if storage.FileExists(docPath) {
		if err := storage.ReadJSON(docPath, &serverDoc); err == nil {
			hasServerDoc = true
			// 如果伺服器時間戳大於客戶端基礎版本，且內容有所不同，代表發生並發編輯衝突
			if serverDoc.UpdatedAt > req.ClientBaseVer && serverDoc.UpdatedAt != req.ClientDoc.UpdatedAt {
				hasConflict = true
			}
		}
	}

	var wsRole, userEmail string
	if userID != "" {
		wsRole, userEmail, _ = getWorkspaceUserRoleLocked(h.DataDir, userID, wsID, &existingMeta)
		if hasServerDoc {
			effectiveRole := GetDocUserRole(wsRole, userEmail, serverDoc)
			if effectiveRole != "owner" && effectiveRole != "editor" {
				unlock()
				http.Error(w, `{"error":"Forbidden: 您沒有同步寫入此文件的權限"}`, http.StatusForbidden)
				return
			}
		} else if wsRole != "owner" && wsRole != "editor" {
			unlock()
			http.Error(w, `{"error":"Forbidden: 您沒有在此工作區建立文件的權限"}`, http.StatusForbidden)
			return
		}
	}

	now := time.Now().UnixMilli()
	r2Pub := h.effectiveR2Publisher()
	r2Queue := h.effectiveR2Queue()
	ownerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)

	if hasConflict {
		// 1. 保留伺服器版本
		// 2. 將客戶端離線修改存為獨立的「[衝突副本]」檔案（預設私有 IsPublic: false）
		conflictID := fmt.Sprintf("doc-%s", uuid.New().String()[:8])
		conflictDoc := req.ClientDoc
		conflictDoc.ID = conflictID
		conflictDoc.WorkspaceID = wsID
		conflictDoc.IsPublic = false
		conflictDoc.PublicSlug = ""
		conflictDoc.PublicURL = ""
		if hasExistingMeta {
			conflictDoc.FolderID = resolveAuthoritativeDocFolderID(&existingMeta, req.ClientDoc.ID, serverDoc.FolderID)
		} else {
			conflictDoc.FolderID = normalizeFolderID(serverDoc.FolderID)
		}
		if conflictDoc.OwnerEmail == "" && ownerEmail != "" {
			conflictDoc.OwnerEmail = ownerEmail
		}
		conflictDoc.Title = fmt.Sprintf("%s (離線衝突副本 %s)", req.ClientDoc.Title, time.Now().Format("01-02 15:04"))
		conflictDoc.UpdatedAt = now
		conflictDoc.Revision = 1
		conflictExcerpt := populateDocDerivedFieldsWithPrevBlocks(&conflictDoc, serverDoc.Blocks)

		_ = storage.WriteJSONAtomic(filepath.Join(h.DataDir, "workspaces", wsID, "docs", conflictID+".json"), conflictDoc)

		// 註冊衝突副本至 Meta 與 index.sqlite
		if hasExistingMeta {
			if existingMeta.DocMeta == nil {
				existingMeta.DocMeta = make(map[string]model.DocSummary)
			}
			existingMeta.DocMeta[conflictID] = model.DocSummary{
				ID:         conflictID,
				FolderID:   conflictDoc.FolderID,
				Title:      conflictDoc.Title,
				OwnerEmail: conflictDoc.OwnerEmail,
				Excerpt:    conflictExcerpt,
				Tags:       conflictDoc.Tags,
				UpdatedAt:  now,
				Revision:   conflictDoc.Revision,
			}
			existingMeta.UpdatedAt = now
			_ = storage.WriteJSONAtomic(metaPath, existingMeta)
		}
		syncDocToIndex(h.DataDir, wsID, conflictDoc, ownerEmail)
		unlock()

		if hasExistingMeta && r2Pub != nil && ownerEmail != "" {
			conflictSnap := conflictDoc
			dispatchR2Job(r2Queue, "doc:"+wsID+":"+conflictID, func(ctx context.Context) error {
				err := r2Pub.SyncWorkspaceDoc(ctx, ownerEmail, wsID, conflictSnap.FolderID, conflictID, conflictSnap)
				logR2SyncErr("SyncWorkspaceDoc", wsID, conflictID, err)
				return err
			})
			dispatchWorkspaceMetaR2Sync(r2Queue, r2Pub, h.DataDir, wsID, ownerEmail)
		}

		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]interface{}{
			"code": 0,
			"data": map[string]interface{}{
				"conflict":    true,
				"serverDoc":   serverDoc,
				"conflictDoc": conflictDoc,
			},
		})
		return
	}

	// 無衝突，正常儲存客戶端版本（既有文檔比照 SaveDoc 繼承敏感權限、Slug、SubDoc 結構、刪除狀態與權威 FolderID）
	oldServerFolder := ""
	var oldSubDocIDs []string
	if hasServerDoc {
		oldServerFolder = serverDoc.FolderID
		oldSubDocIDs = extractBlockSubDocIDs(serverDoc)
		if hasExistingMeta {
			req.ClientDoc.FolderID = resolveAuthoritativeDocFolderID(&existingMeta, req.ClientDoc.ID, serverDoc.FolderID)
		} else {
			req.ClientDoc.FolderID = normalizeFolderID(serverDoc.FolderID)
		}

		isSingleDocCollab := userID != "" && wsRole != "owner" && wsRole != "editor" && !strings.EqualFold(serverDoc.OwnerEmail, userEmail)
		if isSingleDocCollab {
			req.ClientDoc.OwnerEmail = serverDoc.OwnerEmail
			req.ClientDoc.Collaborators = serverDoc.Collaborators
			req.ClientDoc.CollaborationMode = serverDoc.CollaborationMode
			req.ClientDoc.PublicSlug = serverDoc.PublicSlug
			req.ClientDoc.PublicURL = serverDoc.PublicURL
			req.ClientDoc.IsPublic = serverDoc.IsPublic
			req.ClientDoc.IsSubDoc = serverDoc.IsSubDoc
			req.ClientDoc.ParentDocID = serverDoc.ParentDocID
			req.ClientDoc.DeletedAt = serverDoc.DeletedAt
		} else {
			if strings.TrimSpace(req.ClientDoc.PublicSlug) == "" && serverDoc.PublicSlug != "" {
				req.ClientDoc.PublicSlug = serverDoc.PublicSlug
				req.ClientDoc.PublicURL = serverDoc.PublicURL
				if !req.ClientDoc.IsPublic {
					req.ClientDoc.IsPublic = serverDoc.IsPublic
				}
			} else if !req.ClientDoc.IsPublic && serverDoc.IsPublic {
				// 既有已公開文件在離線同步時維持公開（取消公開須走明確 Unpublish API）
				req.ClientDoc.IsPublic = true
			}
			if req.ClientDoc.OwnerEmail == "" && serverDoc.OwnerEmail != "" {
				req.ClientDoc.OwnerEmail = serverDoc.OwnerEmail
			}
			if req.ClientDoc.Collaborators == nil && len(serverDoc.Collaborators) > 0 {
				req.ClientDoc.Collaborators = serverDoc.Collaborators
			}
			if req.ClientDoc.CollaborationMode == "" && serverDoc.CollaborationMode != "" {
				req.ClientDoc.CollaborationMode = serverDoc.CollaborationMode
			}
			if !req.ClientDoc.IsSubDoc && serverDoc.IsSubDoc {
				req.ClientDoc.IsSubDoc = serverDoc.IsSubDoc
			}
			if req.ClientDoc.ParentDocID == "" && serverDoc.ParentDocID != "" {
				req.ClientDoc.ParentDocID = serverDoc.ParentDocID
			}
			if req.ClientDoc.DeletedAt == 0 && serverDoc.DeletedAt != 0 {
				req.ClientDoc.DeletedAt = serverDoc.DeletedAt
			}
		}
		if req.ClientDoc.CreatedAt == 0 && serverDoc.CreatedAt != 0 {
			req.ClientDoc.CreatedAt = serverDoc.CreatedAt
		}
		if req.ClientDoc.Order == 0 && serverDoc.Order != 0 {
			req.ClientDoc.Order = serverDoc.Order
		}
	} else {
		req.ClientDoc.FolderID = normalizeFolderID(req.ClientDoc.FolderID)
		if req.ClientDoc.FolderID != "" && hasExistingMeta && !isValidActiveFolder(&existingMeta, req.ClientDoc.FolderID) {
			req.ClientDoc.FolderID = ""
		}
	}
	req.ClientDoc.WorkspaceID = wsID
	if req.ClientDoc.OwnerEmail == "" && ownerEmail != "" {
		req.ClientDoc.OwnerEmail = ownerEmail
	}
	if req.ClientDoc.CollaborationMode == "" {
		req.ClientDoc.CollaborationMode = "collaborators_edit"
	}
	if req.ClientDoc.CreatedAt == 0 {
		req.ClientDoc.CreatedAt = now
	}
	req.ClientDoc.UpdatedAt = now
	if hasServerDoc {
		req.ClientDoc.Revision = serverDoc.Revision + 1
	} else {
		req.ClientDoc.Revision = 1
	}
	// 持久化前一律清洗非空 PublicSlug，徹底防範路徑穿越
	if strings.TrimSpace(req.ClientDoc.PublicSlug) != "" {
		req.ClientDoc.PublicSlug = publish.SanitizeSlug(req.ClientDoc.PublicSlug)
	} else {
		req.ClientDoc.PublicSlug = ""
	}
	var prevServerBlocks []model.Block
	if hasServerDoc {
		prevServerBlocks = serverDoc.Blocks
	}
	excerpt := populateDocDerivedFieldsWithPrevBlocks(&req.ClientDoc, prevServerBlocks)

	// 取消預設強制公開：僅當文件已顯式發佈 (IsPublic == true) 且未軟刪除時，重渲染公開靜態頁並排入鎖外 R2 上傳
	var postR2Jobs []func()
	if h.DocHandler != nil && req.ClientDoc.IsPublic && req.ClientDoc.DeletedAt == 0 {
		pubJob, pubErr := h.DocHandler.stageLocalPublicDocLocked(wsID, &req.ClientDoc)
		if pubErr != nil {
			unlock()
			http.Error(w, `{"error":"此公開網址 Slug 已被其他文件或工作區使用"}`, http.StatusConflict)
			return
		}
		if pubJob != nil {
			postR2Jobs = append(postR2Jobs, pubJob)
		}
	}
	_ = storage.WriteJSONAtomic(docPath, req.ClientDoc)
	if h.DocHandler != nil {
		h.DocHandler.SyncMetaAndGraph(wsID, req.ClientDoc, excerpt)
		_, _, subR2Jobs := h.DocHandler.reconcileSavedDocSubDocsLocked(wsID, req.ClientDoc, hasServerDoc, oldSubDocIDs)
		postR2Jobs = append(postR2Jobs, subR2Jobs...)
	} else {
		syncDocToIndex(h.DataDir, wsID, req.ClientDoc, ownerEmail)
	}
	savedSnap := req.ClientDoc
	unlock()

	// 鎖外執行所有 R2 同步任務
	for _, job := range postR2Jobs {
		job()
	}
	if r2Pub != nil && ownerEmail != "" {
		oldFolderCopy := oldServerFolder
		dispatchR2Job(r2Queue, "doc:"+wsID+":"+savedSnap.ID, func(ctx context.Context) error {
			syncErr := r2Pub.SyncWorkspaceDoc(ctx, ownerEmail, wsID, savedSnap.FolderID, savedSnap.ID, savedSnap)
			logR2SyncErr("SyncWorkspaceDoc", wsID, savedSnap.ID, syncErr)
			if syncErr == nil && hasServerDoc && r2DocFolderSegment(oldFolderCopy) != r2DocFolderSegment(savedSnap.FolderID) {
				deleteDocOldR2Keys(ctx, r2Pub, ownerEmail, wsID, savedSnap.ID, savedSnap.FolderID, false, oldFolderCopy, "root")
			}
			return syncErr
		})
		dispatchWorkspaceMetaR2Sync(r2Queue, r2Pub, h.DataDir, wsID, ownerEmail)
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"conflict": false,
			"savedDoc": req.ClientDoc,
		},
	})
}
