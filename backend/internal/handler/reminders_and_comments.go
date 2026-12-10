package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

func unescapeURLParam(raw string) string {
	decoded, err := url.PathUnescape(raw)
	if err != nil {
		return strings.TrimSpace(raw)
	}
	return strings.TrimSpace(decoded)
}

func canWriteDocForUser(wsRole, userEmail string, doc model.Document) bool {
	if wsRole == "owner" || wsRole == "editor" {
		return true
	}
	email := strings.ToLower(strings.TrimSpace(userEmail))
	if email == "" {
		return true
	}
	if strings.EqualFold(strings.TrimSpace(doc.OwnerEmail), email) {
		return true
	}
	for _, c := range doc.Collaborators {
		if strings.EqualFold(strings.TrimSpace(c.Email), email) && strings.EqualFold(strings.TrimSpace(c.Role), "editor") {
			return true
		}
	}
	return false
}

func resolveActorDisplayName(dataDir, userID, userEmail string) string {
	if strings.TrimSpace(userID) != "" {
		if user, ok := ResolveUserRecordByID(dataDir, userID); ok {
			if name := strings.TrimSpace(user.DisplayName); name != "" {
				return name
			}
			if mail := strings.TrimSpace(user.Email); mail != "" {
				return mail
			}
		}
	}
	if mail := strings.TrimSpace(userEmail); mail != "" {
		return mail
	}
	return "使用者"
}

// ResolveUserRecordByID 依 userID 查詢使用者完整資料（供評論顯示名稱使用）
// 相容磁碟標準 map[email]model.User 格式與舊版 []model.User 陣列格式
func ResolveUserRecordByID(dataDir, userID string) (model.User, bool) {
	usersPath := filepath.Join(dataDir, "users.json")
	var usersMap map[string]model.User
	if err := storage.ReadJSON(usersPath, &usersMap); err == nil && len(usersMap) > 0 {
		for _, u := range usersMap {
			if u.ID == userID {
				return u, true
			}
		}
		return model.User{}, false
	}
	var usersSlice []model.User
	if err := storage.ReadJSON(usersPath, &usersSlice); err == nil {
		for _, u := range usersSlice {
			if u.ID == userID {
				return u, true
			}
		}
	}
	return model.User{}, false
}

// ListReminders 取得工作區內當前使用者可見的所有提醒事項（獨立建立 + 任務提醒 + 區塊提醒）
// GET /api/v1/workspaces/{ws}/reminders?includeResolved=true|false
func (h *TaskHandler) ListReminders(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	if !isSafeDocID(wsID) {
		http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		return
	}

	_, userEmail, allowedDocIDs, isWorkspaceMember, allowed := h.resolveRequestAccess(r, wsID)
	if !allowed {
		http.Error(w, `{"error":"Forbidden: 您沒有此工作區的提醒檢視權限"}`, http.StatusForbidden)
		return
	}

	includeResolved := !strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("includeResolved")), "false")

	idx, err := storage.GetWorkspaceIndex(h.DataDir, wsID)
	if err != nil {
		http.Error(w, `{"error":"Failed to open workspace index"}`, http.StatusInternalServerError)
		return
	}

	allReminders, err := idx.ListWorkspaceReminders(userEmail, allowedDocIDs, isWorkspaceMember)
	if err != nil {
		http.Error(w, `{"error":"Failed to load reminders"}`, http.StatusInternalServerError)
		return
	}

	activeCount := 0
	resolvedCount := 0
	filtered := make([]model.ReminderItem, 0, len(allReminders))
	for _, item := range allReminders {
		if item.ResolvedAt > 0 {
			resolvedCount++
			if !includeResolved {
				continue
			}
		} else {
			activeCount++
		}
		filtered = append(filtered, item)
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"reminders":     filtered,
			"activeCount":   activeCount,
			"resolvedCount": resolvedCount,
		},
	})
}

// CreateReminder 在通知中心建立獨立提醒事項並持久化至磁碟與 SQLite 索引
// POST /api/v1/workspaces/{ws}/reminders
func (h *TaskHandler) CreateReminder(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	if !isSafeDocID(wsID) {
		http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		return
	}

	wsRole, userEmail, allowedDocIDs, _, allowed := h.resolveRequestAccess(r, wsID)
	if !allowed {
		http.Error(w, `{"error":"Forbidden: 您沒有此工作區的提醒操作權限"}`, http.StatusForbidden)
		return
	}
	if wsRole == "viewer" {
		http.Error(w, `{"error":"Forbidden: 唯讀檢視者無法建立提醒"}`, http.StatusForbidden)
		return
	}

	var req struct {
		Title      string `json:"title"`
		Preset     string `json:"preset"`
		ReminderAt int64  `json:"reminderAt"`
		DocID      string `json:"docId"`
		BlockID    string `json:"blockId"`
		DocTitle   string `json:"docTitle"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		http.Error(w, `{"error":"Invalid request payload"}`, http.StatusBadRequest)
		return
	}

	title := strings.TrimSpace(req.Title)
	if title == "" {
		http.Error(w, `{"error":"提醒標題不可為空白"}`, http.StatusBadRequest)
		return
	}
	if utf8.RuneCountInString(title) > 300 {
		http.Error(w, `{"error":"提醒標題過長（上限 300 字）"}`, http.StatusBadRequest)
		return
	}
	if req.ReminderAt < 0 {
		http.Error(w, `{"error":"Invalid reminderAt"}`, http.StatusBadRequest)
		return
	}

	docID := strings.TrimSpace(req.DocID)
	if docID != "" {
		if !isSafeDocID(docID) {
			http.Error(w, `{"error":"Invalid docId"}`, http.StatusBadRequest)
			return
		}
		if allowedDocIDs != nil && !allowedDocIDs[docID] {
			http.Error(w, `{"error":"Forbidden: 無權關聯此文件"}`, http.StatusForbidden)
			return
		}
	}

	nowMs := h.now().UnixMilli()
	reminderAt := req.ReminderAt
	if reminderAt == 0 {
		// 預設「稍後提醒」：1 小時後
		reminderAt = nowMs + 3600*1000
	}
	preset := strings.TrimSpace(req.Preset)
	if preset == "" {
		preset = "later"
	}

	ownerEmail := userEmail
	if ownerEmail == "" {
		ownerEmail = ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
	}

	idx, err := storage.GetWorkspaceIndex(h.DataDir, wsID)
	if err != nil {
		http.Error(w, `{"error":"Failed to open workspace index"}`, http.StatusInternalServerError)
		return
	}

	created, err := idx.UpsertUserReminder(model.ReminderItem{
		ID:         "rem-" + uuid.New().String()[:12],
		Source:     "custom",
		Title:      title,
		Preset:     preset,
		ReminderAt: reminderAt,
		RemindedAt: 0,
		ResolvedAt: 0,
		DocID:      docID,
		BlockID:    strings.TrimSpace(req.BlockID),
		DocTitle:   strings.TrimSpace(req.DocTitle),
		OwnerEmail: ownerEmail,
		CreatedAt:  nowMs,
		UpdatedAt:  nowMs,
	})
	if err != nil {
		http.Error(w, `{"error":"Failed to save reminder"}`, http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"reminder": created,
		},
	})
}

// PatchReminder 更新提醒事項（標記已解決／還原未解決、修改標題或提醒時間）
// PATCH /api/v1/workspaces/{ws}/reminders/{id}
func (h *TaskHandler) PatchReminder(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	remID := unescapeURLParam(chi.URLParam(r, "id"))
	if !isSafeDocID(wsID) || remID == "" {
		http.Error(w, `{"error":"Invalid workspace or reminder ID"}`, http.StatusBadRequest)
		return
	}

	wsRole, userEmail, allowedDocIDs, _, allowed := h.resolveRequestAccess(r, wsID)
	if !allowed {
		http.Error(w, `{"error":"Forbidden: 您沒有此工作區的提醒操作權限"}`, http.StatusForbidden)
		return
	}
	if wsRole == "viewer" {
		http.Error(w, `{"error":"Forbidden: 唯讀檢視者無法修改提醒"}`, http.StatusForbidden)
		return
	}

	var req struct {
		Title      *string `json:"title,omitempty"`
		Preset     *string `json:"preset,omitempty"`
		ReminderAt *int64  `json:"reminderAt,omitempty"`
		Resolved   *bool   `json:"resolved,omitempty"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		http.Error(w, `{"error":"Invalid request payload"}`, http.StatusBadRequest)
		return
	}
	if req.ReminderAt != nil && *req.ReminderAt < 0 {
		http.Error(w, `{"error":"Invalid reminderAt"}`, http.StatusBadRequest)
		return
	}

	nowMs := h.now().UnixMilli()

	// 1. 若為區塊提醒（blkrem::<docID>::<blockID>），解決時同步清除文件內該區塊之 reminder metadata
	if strings.HasPrefix(remID, "blkrem::") {
		parts := strings.SplitN(strings.TrimPrefix(remID, "blkrem::"), "::", 2)
		if len(parts) != 2 || !isSafeDocID(parts[0]) || strings.TrimSpace(parts[1]) == "" {
			http.Error(w, `{"error":"Invalid block reminder ID"}`, http.StatusBadRequest)
			return
		}
		docID, blockID := parts[0], parts[1]
		if allowedDocIDs != nil && !allowedDocIDs[docID] {
			http.Error(w, `{"error":"Forbidden: 無權操作此文件提醒"}`, http.StatusForbidden)
			return
		}
		unlock := lockWorkspace(h.DataDir, wsID)
		docPath := filepath.Join(h.DataDir, "workspaces", wsID, "docs", docID+".json")
		var doc model.Document
		if err := storage.ReadJSON(docPath, &doc); err != nil {
			unlock()
			http.Error(w, `{"error":"Document not found"}`, http.StatusNotFound)
			return
		}
		if !canWriteDocForUser(wsRole, userEmail, doc) {
			unlock()
			http.Error(w, `{"error":"Forbidden: 無權修改此文件"}`, http.StatusForbidden)
			return
		}
		found := false
		for i := range doc.Blocks {
			if doc.Blocks[i].ID != blockID {
				continue
			}
			found = true
			if doc.Blocks[i].Meta == nil {
				doc.Blocks[i].Meta = make(map[string]interface{})
			}
			if req.Resolved != nil && *req.Resolved {
				delete(doc.Blocks[i].Meta, "reminder")
				delete(doc.Blocks[i].Meta, "reminderAt")
				delete(doc.Blocks[i].Meta, "taskReminder")
				delete(doc.Blocks[i].Meta, "taskReminderAt")
			} else if req.ReminderAt != nil && *req.ReminderAt > 0 {
				doc.Blocks[i].Meta["reminderAt"] = *req.ReminderAt
			}
			break
		}
		if !found {
			unlock()
			http.Error(w, `{"error":"Block not found"}`, http.StatusNotFound)
			return
		}
		doc.UpdatedAt = nowMs
		doc.Revision++
		if err := storage.WriteJSONAtomic(docPath, doc); err != nil {
			unlock()
			http.Error(w, `{"error":"Failed to persist block reminder update"}`, http.StatusInternalServerError)
			return
		}
		wsOwnerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
		syncDocToIndex(h.DataDir, wsID, doc, wsOwnerEmail)
		unlock()

		if r2Pub := h.effectiveR2Publisher(); r2Pub != nil && wsOwnerEmail != "" {
			docSnap := doc
			dispatchR2Job(h.effectiveR2Queue(), "doc:"+wsID+":"+docSnap.ID, func(ctx context.Context) error {
				err := r2Pub.SyncWorkspaceDoc(ctx, wsOwnerEmail, wsID, docSnap.FolderID, docSnap.ID, docSnap)
				logR2SyncErr("SyncWorkspaceDoc", wsID, docSnap.ID, err)
				return err
			})
		}

		var resolvedAt int64
		if req.Resolved != nil && *req.Resolved {
			resolvedAt = nowMs
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"code": 0,
			"data": map[string]interface{}{
				"reminder": model.ReminderItem{
					ID:         remID,
					Source:     "block",
					DocID:      docID,
					BlockID:    blockID,
					ResolvedAt: resolvedAt,
					UpdatedAt:  nowMs,
				},
			},
		})
		return
	}

	// 2. 獨立自訂提醒（user_reminders）
	idx, err := storage.GetWorkspaceIndex(h.DataDir, wsID)
	if err != nil {
		http.Error(w, `{"error":"Failed to open workspace index"}`, http.StatusInternalServerError)
		return
	}

	existing, err := idx.GetUserReminder(remID)
	if err != nil {
		http.Error(w, `{"error":"Failed to query reminder"}`, http.StatusInternalServerError)
		return
	}
	if existing == nil {
		http.Error(w, `{"error":"Reminder not found"}`, http.StatusNotFound)
		return
	}
	if userEmail != "" && existing.OwnerEmail != "" && !strings.EqualFold(existing.OwnerEmail, userEmail) && wsRole != "owner" {
		http.Error(w, `{"error":"Forbidden: 僅能操作自己建立的提醒"}`, http.StatusForbidden)
		return
	}

	if req.Title != nil {
		trimmed := strings.TrimSpace(*req.Title)
		if trimmed == "" || utf8.RuneCountInString(trimmed) > 300 {
			http.Error(w, `{"error":"提醒標題不可為空且不可超過 300 字"}`, http.StatusBadRequest)
			return
		}
		existing.Title = trimmed
	}
	if req.Preset != nil {
		existing.Preset = strings.TrimSpace(*req.Preset)
	}
	if req.ReminderAt != nil {
		if *req.ReminderAt != existing.ReminderAt {
			existing.ReminderAt = *req.ReminderAt
			existing.RemindedAt = 0 // 變更提醒時間後重新允許到期觸發
		}
	}
	if req.Resolved != nil {
		if *req.Resolved {
			existing.ResolvedAt = nowMs
		} else {
			existing.ResolvedAt = 0
		}
	}
	existing.UpdatedAt = nowMs

	updated, err := idx.UpsertUserReminder(*existing)
	if err != nil {
		http.Error(w, `{"error":"Failed to update reminder"}`, http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"reminder": updated,
		},
	})
}

// DeleteReminder 永久刪除獨立自訂提醒
// DELETE /api/v1/workspaces/{ws}/reminders/{id}
func (h *TaskHandler) DeleteReminder(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	remID := unescapeURLParam(chi.URLParam(r, "id"))
	if !isSafeDocID(wsID) || remID == "" {
		http.Error(w, `{"error":"Invalid workspace or reminder ID"}`, http.StatusBadRequest)
		return
	}

	wsRole, userEmail, _, _, allowed := h.resolveRequestAccess(r, wsID)
	if !allowed {
		http.Error(w, `{"error":"Forbidden: 您沒有此工作區的提醒操作權限"}`, http.StatusForbidden)
		return
	}
	if wsRole == "viewer" {
		http.Error(w, `{"error":"Forbidden: 唯讀檢視者無法刪除提醒"}`, http.StatusForbidden)
		return
	}

	idx, err := storage.GetWorkspaceIndex(h.DataDir, wsID)
	if err != nil {
		http.Error(w, `{"error":"Failed to open workspace index"}`, http.StatusInternalServerError)
		return
	}

	existing, err := idx.GetUserReminder(remID)
	if err != nil {
		http.Error(w, `{"error":"Failed to query reminder"}`, http.StatusInternalServerError)
		return
	}
	if existing == nil {
		http.Error(w, `{"error":"Reminder not found"}`, http.StatusNotFound)
		return
	}
	if userEmail != "" && existing.OwnerEmail != "" && !strings.EqualFold(existing.OwnerEmail, userEmail) && wsRole != "owner" {
		http.Error(w, `{"error":"Forbidden: 僅能刪除自己建立的提醒"}`, http.StatusForbidden)
		return
	}

	if err := idx.DeleteUserReminder(remID); err != nil {
		http.Error(w, `{"error":"Failed to delete reminder"}`, http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"deletedId": remID,
		},
	})
}

// DeleteNotification 刪除通知；若該通知為評論類型，同步原子移除文件對應區塊中的評論與行內標記
// DELETE /api/v1/workspaces/{ws}/notifications/{id}
func (h *TaskHandler) DeleteNotification(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	notifID := unescapeURLParam(chi.URLParam(r, "id"))
	if !isSafeDocID(wsID) || notifID == "" {
		http.Error(w, `{"error":"Invalid workspace or notification ID"}`, http.StatusBadRequest)
		return
	}

	wsRole, userEmail, allowedDocIDs, isWorkspaceMember, allowed := h.resolveRequestAccess(r, wsID)
	if !allowed {
		http.Error(w, `{"error":"Forbidden: 您沒有此工作區的通知操作權限"}`, http.StatusForbidden)
		return
	}

	idx, err := storage.GetWorkspaceIndex(h.DataDir, wsID)
	if err != nil {
		http.Error(w, `{"error":"Failed to open workspace index"}`, http.StatusInternalServerError)
		return
	}

	notif, err := idx.GetNotificationByID(notifID)
	if err != nil {
		http.Error(w, `{"error":"Failed to query notification"}`, http.StatusInternalServerError)
		return
	}
	if notif == nil {
		http.Error(w, `{"error":"Notification not found"}`, http.StatusNotFound)
		return
	}

	if notif.DocID != "" && allowedDocIDs != nil && !allowedDocIDs[notif.DocID] {
		http.Error(w, `{"error":"Forbidden: 無權操作此文件的通知"}`, http.StatusForbidden)
		return
	}

	var deletedCommentInfo map[string]string
	if notif.Kind == "comment" && notif.DocID != "" && notif.BlockID != "" && isSafeDocID(notif.DocID) {
		if wsRole == "viewer" {
			http.Error(w, `{"error":"Forbidden: 唯讀檢視者無法刪除評論"}`, http.StatusForbidden)
			return
		}
		commentID, _ := notif.Payload["commentId"].(string)
		commentID = strings.TrimSpace(commentID)
		if commentID == "" {
			parts := strings.Split(notif.ID, "::")
			if len(parts) >= 4 {
				commentID = parts[3]
			}
		}

		unlock := lockWorkspace(h.DataDir, wsID)
		docPath := filepath.Join(h.DataDir, "workspaces", wsID, "docs", notif.DocID+".json")
		var doc model.Document
		if readErr := storage.ReadJSON(docPath, &doc); readErr == nil {
			if !canWriteDocForUser(wsRole, userEmail, doc) {
				unlock()
				http.Error(w, `{"error":"Forbidden: 您沒有此文件的評論刪除權限"}`, http.StatusForbidden)
				return
			}
			modified := false
			var inlinePattern *regexp.Regexp
			if commentID != "" {
				inlinePattern = regexp.MustCompile(`@\{cmt:` + regexp.QuoteMeta(commentID) + `\|([^}]+)\}`)
			}
			for i := range doc.Blocks {
				if doc.Blocks[i].ID != notif.BlockID {
					continue
				}
				if doc.Blocks[i].Meta != nil {
					if rawList, ok := doc.Blocks[i].Meta["comments"].([]interface{}); ok {
						nextList := make([]interface{}, 0, len(rawList))
						for _, entry := range rawList {
							if m, ok := entry.(map[string]interface{}); ok {
								eid, _ := m["id"].(string)
								if eid == commentID {
									modified = true
									continue
								}
							}
							nextList = append(nextList, entry)
						}
						doc.Blocks[i].Meta["comments"] = nextList
					}
				}
				if inlinePattern != nil && strings.Contains(doc.Blocks[i].Content, "@{cmt:") {
					cleaned := inlinePattern.ReplaceAllString(doc.Blocks[i].Content, "$1")
					if cleaned != doc.Blocks[i].Content {
						doc.Blocks[i].Content = cleaned
						modified = true
					}
				}
				break
			}
			if modified {
				doc.UpdatedAt = h.now().UnixMilli()
				doc.Revision++
				if writeErr := storage.WriteJSONAtomic(docPath, doc); writeErr != nil {
					unlock()
					http.Error(w, `{"error":"Failed to persist comment deletion"}`, http.StatusInternalServerError)
					return
				}
				wsOwnerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
				syncDocToIndex(h.DataDir, wsID, doc, wsOwnerEmail)
				unlock()

				if r2Pub := h.effectiveR2Publisher(); r2Pub != nil && wsOwnerEmail != "" {
					docSnap := doc
					dispatchR2Job(h.effectiveR2Queue(), "doc:"+wsID+":"+docSnap.ID, func(ctx context.Context) error {
						err := r2Pub.SyncWorkspaceDoc(ctx, wsOwnerEmail, wsID, docSnap.FolderID, docSnap.ID, docSnap)
						logR2SyncErr("SyncWorkspaceDoc", wsID, docSnap.ID, err)
						return err
					})
				}
				deletedCommentInfo = map[string]string{
					"docId":     notif.DocID,
					"blockId":   notif.BlockID,
					"commentId": commentID,
				}
			} else {
				unlock()
			}
		} else {
			unlock()
		}
	} else {
		// 非評論通知僅允許收件人本人或工作區 owner 刪除
		if userEmail != "" && notif.UserEmail != "" && !strings.EqualFold(notif.UserEmail, userEmail) && wsRole != "owner" {
			http.Error(w, `{"error":"Forbidden: 無權刪除此通知"}`, http.StatusForbidden)
			return
		}
	}

	if err := idx.DeleteNotificationByID(notifID); err != nil {
		http.Error(w, `{"error":"Failed to delete notification"}`, http.StatusInternalServerError)
		return
	}

	_, unreadCount, _ := idx.ListNotifications(userEmail, allowedDocIDs, isWorkspaceMember, true, 1)

	respData := map[string]interface{}{
		"deletedId":   notifID,
		"unreadCount": unreadCount,
	}
	if deletedCommentInfo != nil {
		respData["deletedComment"] = deletedCommentInfo
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": respData,
	})
}

// CreateComment 在指定文件的指定區塊新增／回覆評論，寫入文件並同步通知中心
// POST /api/v1/workspaces/{ws}/comments
func (h *TaskHandler) CreateComment(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	if !isSafeDocID(wsID) {
		http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		return
	}

	wsRole, userEmail, allowedDocIDs, _, allowed := h.resolveRequestAccess(r, wsID)
	if !allowed {
		http.Error(w, `{"error":"Forbidden: 您沒有此工作區的評論權限"}`, http.StatusForbidden)
		return
	}

	var req struct {
		DocID   string `json:"docId"`
		BlockID string `json:"blockId"`
		Content string `json:"content"`
		Quote   string `json:"quote"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		http.Error(w, `{"error":"Invalid request payload"}`, http.StatusBadRequest)
		return
	}

	docID := strings.TrimSpace(req.DocID)
	blockID := strings.TrimSpace(req.BlockID)
	content := strings.TrimSpace(req.Content)
	if !isSafeDocID(docID) || blockID == "" || content == "" {
		http.Error(w, `{"error":"docId、blockId 與評論內容不可為空"}`, http.StatusBadRequest)
		return
	}
	if utf8.RuneCountInString(content) > 2000 {
		http.Error(w, `{"error":"評論內容過長（上限 2000 字）"}`, http.StatusBadRequest)
		return
	}
	if allowedDocIDs != nil && !allowedDocIDs[docID] {
		http.Error(w, `{"error":"Forbidden: 您沒有此文件的評論權限"}`, http.StatusForbidden)
		return
	}

	userID := auth.GetUserID(r)
	author := resolveActorDisplayName(h.DataDir, userID, userEmail)
	nowMs := h.now().UnixMilli()
	commentID := "cmt-" + uuid.New().String()[:8]

	unlock := lockWorkspace(h.DataDir, wsID)
	docPath := filepath.Join(h.DataDir, "workspaces", wsID, "docs", docID+".json")
	var doc model.Document
	if err := storage.ReadJSON(docPath, &doc); err != nil {
		unlock()
		http.Error(w, `{"error":"Document not found"}`, http.StatusNotFound)
		return
	}
	if GetDocUserRole(wsRole, userEmail, doc) == "" {
		unlock()
		http.Error(w, `{"error":"Forbidden: 您沒有此文件的評論權限"}`, http.StatusForbidden)
		return
	}

	var targetIdx = -1
	for i := range doc.Blocks {
		if doc.Blocks[i].ID == blockID {
			targetIdx = i
			break
		}
	}
	if targetIdx < 0 {
		unlock()
		http.Error(w, `{"error":"Block not found"}`, http.StatusNotFound)
		return
	}

	quote := strings.TrimSpace(req.Quote)
	if quote == "" {
		if doc.Blocks[targetIdx].Meta != nil {
			if lt, ok := doc.Blocks[targetIdx].Meta["linkTitle"].(string); ok && strings.TrimSpace(lt) != "" {
				quote = strings.TrimSpace(lt)
			} else if lu, ok := doc.Blocks[targetIdx].Meta["url"].(string); ok && strings.TrimSpace(lu) != "" {
				quote = strings.TrimSpace(lu)
			}
		}
		if quote == "" {
			quote = strings.TrimSpace(doc.Blocks[targetIdx].Content)
		}
		if quote == "" {
			quote = strings.TrimSpace(doc.Title)
		}
	}

	if doc.Blocks[targetIdx].Meta == nil {
		doc.Blocks[targetIdx].Meta = make(map[string]interface{})
	}
	var nextComments []interface{}
	if existing, ok := doc.Blocks[targetIdx].Meta["comments"].([]interface{}); ok {
		nextComments = append(nextComments, existing...)
	}
	commentObj := map[string]interface{}{
		"id":        commentID,
		"quote":     quote,
		"content":   content,
		"author":    author,
		"createdAt": nowMs,
	}
	nextComments = append(nextComments, commentObj)
	doc.Blocks[targetIdx].Meta["comments"] = nextComments
	doc.UpdatedAt = nowMs
	doc.Revision++

	if err := storage.WriteJSONAtomic(docPath, doc); err != nil {
		unlock()
		http.Error(w, `{"error":"Failed to save comment"}`, http.StatusInternalServerError)
		return
	}
	wsOwnerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
	syncDocToIndex(h.DataDir, wsID, doc, wsOwnerEmail)
	unlock()

	if r2Pub := h.effectiveR2Publisher(); r2Pub != nil && wsOwnerEmail != "" {
		docSnap := doc
		dispatchR2Job(h.effectiveR2Queue(), "doc:"+wsID+":"+docSnap.ID, func(ctx context.Context) error {
			err := r2Pub.SyncWorkspaceDoc(ctx, wsOwnerEmail, wsID, docSnap.FolderID, docSnap.ID, docSnap)
			logR2SyncErr("SyncWorkspaceDoc", wsID, docSnap.ID, err)
			return err
		})
	}

	notifID := storage.CommentNotificationID(docID, blockID, commentID)
	var notifItem *model.NotificationItem
	if idx, err := storage.GetWorkspaceIndex(h.DataDir, wsID); err == nil {
		notifItem, _ = idx.GetNotificationByID(notifID)
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"comment":      commentObj,
			"notification": notifItem,
		},
	})
}

func sanitizeGuestDisplayName(raw string) string {
	cleaned := strings.TrimSpace(raw)
	if cleaned == "" {
		return "訪客"
	}
	var b strings.Builder
	count := 0
	for _, r := range cleaned {
		if r < 32 || r == 127 || r == '<' || r == '>' {
			continue
		}
		b.WriteRune(r)
		count++
		if count >= 40 {
			break
		}
	}
	out := strings.TrimSpace(b.String())
	if out == "" {
		return "訪客"
	}
	return out
}

func sanitizeBlockReactionEmoji(raw string) (string, bool) {
	cleaned := strings.TrimSpace(raw)
	if cleaned == "" {
		return "", false
	}
	if utf8.RuneCountInString(cleaned) > 16 {
		return "", false
	}
	for _, r := range cleaned {
		if r < 32 || r == 127 || r == '<' || r == '>' || r == '"' || r == '\'' {
			return "", false
		}
	}
	return cleaned, true
}

func (h *TaskHandler) resolvePublicDocActor(r *http.Request, wsID string) (wsRole, userID, userEmail string) {
	authHeader := r.Header.Get("Authorization")
	if !strings.HasPrefix(authHeader, "Bearer ") {
		return "", "", ""
	}
	tokenStr := strings.TrimSpace(strings.TrimPrefix(authHeader, "Bearer "))
	if tokenStr == "" {
		return "", "", ""
	}
	claims, err := ValidateActiveToken(h.DataDir, tokenStr)
	if err != nil || claims == nil {
		return "", "", ""
	}
	role, email, _ := GetWorkspaceUserRole(h.DataDir, claims.UserID, wsID)
	return role, claims.UserID, email
}

func (h *TaskHandler) canReadPublicOrSharedDoc(wsID string, doc model.Document, wsRole, userEmail string) bool {
	if doc.DeletedAt > 0 {
		return false
	}
	if GetDocUserRole(wsRole, userEmail, doc) != "" {
		return true
	}
	if h.DocHandler != nil {
		if hasPubAncestor, _ := h.DocHandler.resolvePublicAncestorChain(wsID, doc, wsRole, userEmail); hasPubAncestor {
			return true
		}
	}
	return false
}

// CreatePublicBlockComment 允許未登入訪客、僅查看權限（viewer）與編輯者在可見文件的任意區塊新增評論，
// 僅限修改目標區塊之 comments metadata（絕不改動文件正文），並即時同步寫入擁有者通知中心。
// POST /api/v1/public/docs/{id}/blocks/{blockId}/comments
func (h *TaskHandler) CreatePublicBlockComment(w http.ResponseWriter, r *http.Request) {
	docID := chi.URLParam(r, "id")
	blockID := unescapeURLParam(chi.URLParam(r, "blockId"))
	if !isSafeDocID(docID) || blockID == "" {
		http.Error(w, `{"error":"Invalid document or block ID"}`, http.StatusBadRequest)
		return
	}
	if h.DocHandler == nil {
		http.Error(w, `{"error":"Document handler unavailable"}`, http.StatusInternalServerError)
		return
	}

	wsID, foundDoc, statusCode, err := h.DocHandler.findDocLocationForRequest(r, docID)
	if err != nil {
		if statusCode == http.StatusBadRequest {
			http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		} else {
			http.Error(w, `{"error":"Document not found"}`, http.StatusNotFound)
		}
		return
	}
	if foundDoc.DeletedAt > 0 {
		http.Error(w, `{"error":"Document not found"}`, http.StatusNotFound)
		return
	}

	var req struct {
		Content   string `json:"content"`
		Quote     string `json:"quote"`
		GuestName string `json:"guestName"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil {
		http.Error(w, `{"error":"Invalid request payload"}`, http.StatusBadRequest)
		return
	}
	content := strings.TrimSpace(req.Content)
	if content == "" {
		http.Error(w, `{"error":"評論內容不可為空"}`, http.StatusBadRequest)
		return
	}
	if utf8.RuneCountInString(content) > 2000 {
		http.Error(w, `{"error":"評論內容過長（上限 2000 字）"}`, http.StatusBadRequest)
		return
	}

	wsRole, userID, userEmail := h.resolvePublicDocActor(r, wsID)

	unlock := lockWorkspace(h.DataDir, wsID)
	docPath := filepath.Join(h.DataDir, "workspaces", wsID, "docs", docID+".json")
	var doc model.Document
	if err := storage.ReadJSON(docPath, &doc); err != nil || doc.DeletedAt > 0 {
		unlock()
		http.Error(w, `{"error":"Document not found"}`, http.StatusNotFound)
		return
	}
	if !h.canReadPublicOrSharedDoc(wsID, doc, wsRole, userEmail) {
		unlock()
		http.Error(w, `{"error":"Forbidden: 您沒有此文件的評論權限"}`, http.StatusForbidden)
		return
	}

	targetIdx := -1
	for i := range doc.Blocks {
		if doc.Blocks[i].ID == blockID {
			targetIdx = i
			break
		}
	}
	if targetIdx < 0 {
		unlock()
		http.Error(w, `{"error":"Block not found"}`, http.StatusNotFound)
		return
	}

	var nextComments []interface{}
	if doc.Blocks[targetIdx].Meta != nil {
		if existing, ok := doc.Blocks[targetIdx].Meta["comments"].([]interface{}); ok {
			nextComments = append(nextComments, existing...)
		}
	}
	if len(nextComments) >= 500 {
		unlock()
		http.Error(w, `{"error":"此區塊評論數已達上限（500 則）"}`, http.StatusBadRequest)
		return
	}

	var author string
	if strings.TrimSpace(userID) != "" {
		author = resolveActorDisplayName(h.DataDir, userID, userEmail)
	} else {
		author = sanitizeGuestDisplayName(req.GuestName)
	}

	quote := strings.TrimSpace(req.Quote)
	if quote == "" {
		if doc.Blocks[targetIdx].Meta != nil {
			if lt, ok := doc.Blocks[targetIdx].Meta["linkTitle"].(string); ok && strings.TrimSpace(lt) != "" {
				quote = strings.TrimSpace(lt)
			} else if ct, ok := doc.Blocks[targetIdx].Meta["cardTitle"].(string); ok && strings.TrimSpace(ct) != "" {
				quote = strings.TrimSpace(ct)
			} else if lu, ok := doc.Blocks[targetIdx].Meta["url"].(string); ok && strings.TrimSpace(lu) != "" {
				quote = strings.TrimSpace(lu)
			}
		}
		if quote == "" {
			quote = strings.TrimSpace(doc.Blocks[targetIdx].Content)
		}
		if quote == "" {
			quote = strings.TrimSpace(doc.Title)
		}
	}
	if utf8.RuneCountInString(quote) > 120 {
		quote = string([]rune(quote)[:120])
	}

	nowMs := h.now().UnixMilli()
	commentID := "cmt-" + uuid.New().String()[:8]
	commentObj := map[string]interface{}{
		"id":        commentID,
		"quote":     quote,
		"content":   content,
		"author":    author,
		"createdAt": nowMs,
	}

	if doc.Blocks[targetIdx].Meta == nil {
		doc.Blocks[targetIdx].Meta = make(map[string]interface{})
	}
	nextComments = append(nextComments, commentObj)
	doc.Blocks[targetIdx].Meta["comments"] = nextComments
	doc.UpdatedAt = nowMs
	doc.Revision++

	if err := storage.WriteJSONAtomic(docPath, doc); err != nil {
		unlock()
		http.Error(w, `{"error":"Failed to save comment"}`, http.StatusInternalServerError)
		return
	}
	wsOwnerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
	syncDocToIndex(h.DataDir, wsID, doc, wsOwnerEmail)
	unlock()

	if r2Pub := h.effectiveR2Publisher(); r2Pub != nil && wsOwnerEmail != "" {
		docSnap := doc
		dispatchR2Job(h.effectiveR2Queue(), "doc:"+wsID+":"+docSnap.ID, func(ctx context.Context) error {
			err := r2Pub.SyncWorkspaceDoc(ctx, wsOwnerEmail, wsID, docSnap.FolderID, docSnap.ID, docSnap)
			logR2SyncErr("SyncWorkspaceDoc", wsID, docSnap.ID, err)
			return err
		})
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"comment":  commentObj,
			"comments": nextComments,
		},
	})
}

// TogglePublicBlockReaction 允許未登入訪客、僅查看權限（viewer）與編輯者在可見文件的任意區塊新增或收回表情回應，
// 僅限修改目標區塊之 reactions metadata（絕不改動文件正文）。
// POST /api/v1/public/docs/{id}/blocks/{blockId}/reactions
func (h *TaskHandler) TogglePublicBlockReaction(w http.ResponseWriter, r *http.Request) {
	docID := chi.URLParam(r, "id")
	blockID := unescapeURLParam(chi.URLParam(r, "blockId"))
	if !isSafeDocID(docID) || blockID == "" {
		http.Error(w, `{"error":"Invalid document or block ID"}`, http.StatusBadRequest)
		return
	}
	if h.DocHandler == nil {
		http.Error(w, `{"error":"Document handler unavailable"}`, http.StatusInternalServerError)
		return
	}

	wsID, foundDoc, statusCode, err := h.DocHandler.findDocLocationForRequest(r, docID)
	if err != nil {
		if statusCode == http.StatusBadRequest {
			http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		} else {
			http.Error(w, `{"error":"Document not found"}`, http.StatusNotFound)
		}
		return
	}
	if foundDoc.DeletedAt > 0 {
		http.Error(w, `{"error":"Document not found"}`, http.StatusNotFound)
		return
	}

	var req struct {
		Emoji  string `json:"emoji"`
		Action string `json:"action"` // "add" | "remove" | "toggle"
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&req); err != nil {
		http.Error(w, `{"error":"Invalid request payload"}`, http.StatusBadRequest)
		return
	}
	emoji, ok := sanitizeBlockReactionEmoji(req.Emoji)
	if !ok {
		http.Error(w, `{"error":"無效的表情符號"}`, http.StatusBadRequest)
		return
	}
	action := strings.ToLower(strings.TrimSpace(req.Action))
	if action == "" {
		action = "toggle"
	}
	if action != "add" && action != "remove" && action != "toggle" {
		http.Error(w, `{"error":"Invalid action"}`, http.StatusBadRequest)
		return
	}

	wsRole, _, userEmail := h.resolvePublicDocActor(r, wsID)

	unlock := lockWorkspace(h.DataDir, wsID)
	docPath := filepath.Join(h.DataDir, "workspaces", wsID, "docs", docID+".json")
	var doc model.Document
	if err := storage.ReadJSON(docPath, &doc); err != nil || doc.DeletedAt > 0 {
		unlock()
		http.Error(w, `{"error":"Document not found"}`, http.StatusNotFound)
		return
	}
	if !h.canReadPublicOrSharedDoc(wsID, doc, wsRole, userEmail) {
		unlock()
		http.Error(w, `{"error":"Forbidden: 您沒有此文件的表情回應權限"}`, http.StatusForbidden)
		return
	}

	targetIdx := -1
	for i := range doc.Blocks {
		if doc.Blocks[i].ID == blockID {
			targetIdx = i
			break
		}
	}
	if targetIdx < 0 {
		unlock()
		http.Error(w, `{"error":"Block not found"}`, http.StatusNotFound)
		return
	}

	var reactions []string
	if doc.Blocks[targetIdx].Meta != nil {
		switch raw := doc.Blocks[targetIdx].Meta["reactions"].(type) {
		case []interface{}:
			for _, item := range raw {
				if s, ok := item.(string); ok && strings.TrimSpace(s) != "" {
					reactions = append(reactions, s)
				}
			}
		case []string:
			reactions = append(reactions, raw...)
		}
	}

	findLastIdx := func(list []string, target string) int {
		for i := len(list) - 1; i >= 0; i-- {
			if list[i] == target {
				return i
			}
		}
		return -1
	}

	added := false
	switch action {
	case "add":
		if len(reactions) >= 200 {
			unlock()
			http.Error(w, `{"error":"此區塊表情回應已達上限（200 個）"}`, http.StatusBadRequest)
			return
		}
		reactions = append(reactions, emoji)
		added = true
	case "remove":
		if idx := findLastIdx(reactions, emoji); idx >= 0 {
			reactions = append(reactions[:idx], reactions[idx+1:]...)
		}
		added = false
	default: // toggle
		if idx := findLastIdx(reactions, emoji); idx >= 0 {
			reactions = append(reactions[:idx], reactions[idx+1:]...)
			added = false
		} else {
			if len(reactions) >= 200 {
				unlock()
				http.Error(w, `{"error":"此區塊表情回應已達上限（200 個）"}`, http.StatusBadRequest)
				return
			}
			reactions = append(reactions, emoji)
			added = true
		}
	}

	if doc.Blocks[targetIdx].Meta == nil {
		doc.Blocks[targetIdx].Meta = make(map[string]interface{})
	}
	doc.Blocks[targetIdx].Meta["reactions"] = reactions
	doc.UpdatedAt = h.now().UnixMilli()
	doc.Revision++

	if err := storage.WriteJSONAtomic(docPath, doc); err != nil {
		unlock()
		http.Error(w, `{"error":"Failed to save reaction"}`, http.StatusInternalServerError)
		return
	}
	wsOwnerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
	syncDocToIndex(h.DataDir, wsID, doc, wsOwnerEmail)
	unlock()

	if r2Pub := h.effectiveR2Publisher(); r2Pub != nil && wsOwnerEmail != "" {
		docSnap := doc
		dispatchR2Job(h.effectiveR2Queue(), "doc:"+wsID+":"+docSnap.ID, func(ctx context.Context) error {
			err := r2Pub.SyncWorkspaceDoc(ctx, wsOwnerEmail, wsID, docSnap.FolderID, docSnap.ID, docSnap)
			logR2SyncErr("SyncWorkspaceDoc", wsID, docSnap.ID, err)
			return err
		})
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"emoji":     emoji,
			"added":     added,
			"reactions": reactions,
		},
	})
}
