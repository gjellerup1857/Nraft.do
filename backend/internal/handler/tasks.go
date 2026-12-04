package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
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

// TaskHandler 負責 P0-1 全域統一任務引擎（獨立任務 + 筆記內嵌 todo 區塊）、站內通知中心與 60s 到期提醒掃描器
type TaskHandler struct {
	DataDir     string
	DocHandler  *DocHandler
	R2Publisher *publish.R2Publisher
	R2Queue     *storage.WriteBehindQueue
	NowFunc     func() time.Time
}

func (h *TaskHandler) now() time.Time {
	if h.NowFunc != nil {
		return h.NowFunc()
	}
	return time.Now()
}

func (h *TaskHandler) effectiveR2Publisher() *publish.R2Publisher {
	if h.R2Publisher != nil {
		return h.R2Publisher
	}
	if h.DocHandler != nil {
		return h.DocHandler.R2Publisher
	}
	return nil
}

func (h *TaskHandler) effectiveR2Queue() *storage.WriteBehindQueue {
	if h.R2Queue != nil {
		return h.R2Queue
	}
	if h.DocHandler != nil {
		return h.DocHandler.R2Queue
	}
	return nil
}

func (h *TaskHandler) resolveRequestAccess(r *http.Request, wsID string) (wsRole, userEmail string, allowedDocIDs map[string]bool, isWorkspaceMember bool, allowed bool) {
	userID := auth.GetUserID(r)
	if ctxRole, ok := r.Context().Value(WorkspaceRoleKey).(string); ok && ctxRole != "" {
		wsRole = ctxRole
	}
	if ctxEmail, ok := r.Context().Value(UserEmailKey).(string); ok && ctxEmail != "" {
		userEmail = ctxEmail
	}
	if userID != "" && wsRole == "" && userEmail == "" {
		wsRole, userEmail, _ = GetWorkspaceUserRole(h.DataDir, userID, wsID)
	} else if userID != "" && userEmail == "" {
		_, userEmail = ResolveUserByID(h.DataDir, userID)
	}
	userEmail = strings.ToLower(strings.TrimSpace(userEmail))

	rUnlock := rLockWorkspace(h.DataDir, wsID)
	defer rUnlock()

	metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &meta)
	if meta.DocMeta == nil {
		meta.DocMeta = make(map[string]model.DocSummary)
	}

	if userID != "" {
		filtered, ok := FilterMetaForUser(h.DataDir, wsID, wsRole, userEmail, meta)
		if !ok {
			return wsRole, userEmail, nil, false, false
		}
		meta = filtered
		isWorkspaceMember = wsRole == "owner" || wsRole == "editor" || wsRole == "viewer"
	} else {
		isWorkspaceMember = true
	}

	allowedDocIDs = make(map[string]bool, len(meta.DocMeta))
	for docID, summary := range meta.DocMeta {
		if summary.DeletedAt == 0 {
			allowedDocIDs[docID] = true
		}
	}
	return wsRole, userEmail, allowedDocIDs, isWorkspaceMember, true
}

func isValidTaskStatusInput(s string) bool {
	switch s {
	case "todo", "in_progress", "done", "canceled":
		return true
	default:
		return false
	}
}

func isTaskInactiveStatus(status string) bool {
	return status == "done" || status == "canceled"
}

func isTaskOverdue(t model.UnifiedTaskItem, todayISO string) bool {
	if isTaskInactiveStatus(t.Status) {
		return false
	}
	if t.DueISO != "" {
		return t.DueISO < todayISO
	}
	if t.ScheduledISO != "" {
		return t.ScheduledISO < todayISO
	}
	return false
}

func isTaskToday(t model.UnifiedTaskItem, todayISO string) bool {
	return t.ScheduledISO == todayISO || t.DueISO == todayISO
}

func isTaskInbox(t model.UnifiedTaskItem) bool {
	return t.ScheduledISO == "" && t.DueISO == ""
}

func isTaskUpcoming(t model.UnifiedTaskItem, todayISO string) bool {
	if isTaskToday(t, todayISO) || isTaskOverdue(t, todayISO) {
		return false
	}
	return t.ScheduledISO > todayISO || t.DueISO > todayISO
}

func taskMatchesDateRange(t model.UnifiedTaskItem, fromISO, toISO string) bool {
	matchDate := func(d string) bool {
		if d == "" {
			return false
		}
		if fromISO != "" && d < fromISO {
			return false
		}
		if toISO != "" && d > toISO {
			return false
		}
		return true
	}
	return matchDate(t.ScheduledISO) || matchDate(t.DueISO)
}

func effectiveSortDate(t model.UnifiedTaskItem) string {
	if t.ScheduledISO != "" && t.DueISO != "" {
		if t.ScheduledISO <= t.DueISO {
			return t.ScheduledISO
		}
		return t.DueISO
	}
	if t.ScheduledISO != "" {
		return t.ScheduledISO
	}
	return t.DueISO
}

// ListTasks 查詢工作區內的全域統一任務清單（涵蓋獨立 isTask 文件與筆記內嵌 todo 區塊）
// GET /api/v1/workspaces/{ws}/tasks?view=inbox|today|upcoming|overdue|all&from=YYYY-MM-DD&to=YYYY-MM-DD&status=...&includeDone=true|false&today=YYYY-MM-DD
func (h *TaskHandler) ListTasks(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	if !isSafeDocID(wsID) {
		http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		return
	}

	_, _, allowedDocIDs, _, allowed := h.resolveRequestAccess(r, wsID)
	if !allowed {
		http.Error(w, `{"error":"Forbidden: 您沒有此工作區的任務檢視權限"}`, http.StatusForbidden)
		return
	}

	q := r.URL.Query()
	view := strings.ToLower(strings.TrimSpace(q.Get("view")))
	if view == "" {
		view = "all"
	}
	switch view {
	case "inbox", "today", "upcoming", "overdue", "all":
	default:
		http.Error(w, `{"error":"Invalid view parameter"}`, http.StatusBadRequest)
		return
	}

	todayISO := strings.TrimSpace(q.Get("today"))
	if todayISO == "" || !storage.IsValidISODate(todayISO) {
		todayISO = h.now().Format("2006-01-02")
	}

	fromISO := strings.TrimSpace(q.Get("from"))
	if fromISO != "" && !storage.IsValidISODate(fromISO) {
		http.Error(w, `{"error":"Invalid from date format (expected YYYY-MM-DD)"}`, http.StatusBadRequest)
		return
	}
	toISO := strings.TrimSpace(q.Get("to"))
	if toISO != "" && !storage.IsValidISODate(toISO) {
		http.Error(w, `{"error":"Invalid to date format (expected YYYY-MM-DD)"}`, http.StatusBadRequest)
		return
	}

	statusParam := strings.TrimSpace(q.Get("status"))
	var statusFilter map[string]bool
	if statusParam != "" {
		statusFilter = make(map[string]bool)
		for _, part := range strings.Split(statusParam, ",") {
			st := strings.ToLower(strings.TrimSpace(part))
			if st != "" {
				statusFilter[st] = true
			}
		}
	}

	includeDoneRaw := strings.ToLower(strings.TrimSpace(q.Get("includeDone")))
	excludeDone := includeDoneRaw == "false" || includeDoneRaw == "0"

	idx, err := storage.GetWorkspaceIndex(h.DataDir, wsID)
	if err != nil {
		http.Error(w, `{"error":"Failed to open workspace task index"}`, http.StatusInternalServerError)
		return
	}
	allIndexed, err := idx.QueryTasks()
	if err != nil {
		http.Error(w, `{"error":"Failed to query tasks"}`, http.StatusInternalServerError)
		return
	}

	counts := model.UnifiedTaskCounts{}
	filtered := make([]model.UnifiedTaskItem, 0, len(allIndexed))

	for _, t := range allIndexed {
		if !allowedDocIDs[t.DocID] {
			continue
		}

		// counts 統計所有權限可見的未完成活躍任務
		if !isTaskInactiveStatus(t.Status) {
			counts.All++
			if isTaskInbox(t) {
				counts.Inbox++
			}
			if isTaskOverdue(t, todayISO) {
				counts.Overdue++
			}
			if isTaskToday(t, todayISO) {
				counts.Today++
			}
			if isTaskUpcoming(t, todayISO) {
				counts.Upcoming++
			}
		}

		if len(statusFilter) > 0 {
			if !statusFilter[t.Status] {
				continue
			}
		} else if excludeDone && isTaskInactiveStatus(t.Status) {
			continue
		}

		switch view {
		case "inbox":
			if !isTaskInbox(t) {
				continue
			}
		case "today":
			if !isTaskToday(t, todayISO) {
				continue
			}
		case "upcoming":
			if !isTaskUpcoming(t, todayISO) {
				continue
			}
		case "overdue":
			if !isTaskOverdue(t, todayISO) {
				continue
			}
		}

		if fromISO != "" || toISO != "" {
			if !taskMatchesDateRange(t, fromISO, toISO) {
				continue
			}
		}

		filtered = append(filtered, t)
	}

	sort.Slice(filtered, func(i, j int) bool {
		doneI := isTaskInactiveStatus(filtered[i].Status)
		doneJ := isTaskInactiveStatus(filtered[j].Status)
		if doneI != doneJ {
			return !doneI
		}
		dI := effectiveSortDate(filtered[i])
		dJ := effectiveSortDate(filtered[j])
		if dI != dJ {
			if dI == "" {
				return false
			}
			if dJ == "" {
				return true
			}
			return dI < dJ
		}
		if filtered[i].Flag != filtered[j].Flag {
			return filtered[i].Flag
		}
		if filtered[i].UpdatedAt != filtered[j].UpdatedAt {
			return filtered[i].UpdatedAt > filtered[j].UpdatedAt
		}
		return filtered[i].TaskKey < filtered[j].TaskKey
	})

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"tasks":  filtered,
			"counts": counts,
		},
	})
}

// PatchTaskRequest 統一任務局部更新請求（nil 代表不變更，空字串 "" 或 0 代表清除）
type PatchTaskRequest struct {
	Status       *string `json:"status,omitempty"`
	ScheduledISO *string `json:"scheduledIso,omitempty"`
	DueISO       *string `json:"dueIso,omitempty"`
	ReminderAt   *int64  `json:"reminderAt,omitempty"`
	Flag         *bool   `json:"flag,omitempty"`
	Category     *string `json:"category,omitempty"`
	Content      *string `json:"content,omitempty"`
}

// PatchTask 增量精準更新單一任務（獨立任務 blockId="__doc__" 或筆記內嵌 todo 區塊，絕不破壞宿主文檔其他區塊）
// PATCH /api/v1/workspaces/{ws}/tasks/{docId}/{blockId}
func (h *TaskHandler) PatchTask(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	docID := chi.URLParam(r, "docId")
	blockID := strings.TrimSpace(chi.URLParam(r, "blockId"))
	if !isSafeDocID(wsID) || !isSafeDocID(docID) || blockID == "" || strings.ContainsAny(blockID, "/\\") || strings.Contains(blockID, "..") {
		http.Error(w, `{"error":"Invalid workspace, docId or blockId"}`, http.StatusBadRequest)
		return
	}

	// 嚴格檢查角色，拒絕 viewer
	userID := auth.GetUserID(r)
	wsRole, _ := r.Context().Value(WorkspaceRoleKey).(string)
	userEmail, _ := r.Context().Value(UserEmailKey).(string)
	if wsRole == "viewer" {
		http.Error(w, `{"error":"Forbidden: viewer cannot modify tasks"}`, http.StatusForbidden)
		return
	}
	if userID != "" && wsRole == "" {
		wsRole, userEmail, _ = GetWorkspaceUserRole(h.DataDir, userID, wsID)
		if wsRole == "viewer" {
			http.Error(w, `{"error":"Forbidden: viewer cannot modify tasks"}`, http.StatusForbidden)
			return
		}
	}

	var req PatchTaskRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&req); err != nil {
		http.Error(w, `{"error":"Invalid request payload"}`, http.StatusBadRequest)
		return
	}

	if req.Status != nil {
		normSt := strings.ToLower(strings.TrimSpace(*req.Status))
		if !isValidTaskStatusInput(normSt) {
			http.Error(w, `{"error":"Invalid status (must be todo, in_progress, done, or canceled)"}`, http.StatusBadRequest)
			return
		}
		*req.Status = normSt
	}
	if req.ScheduledISO != nil {
		trimmed := strings.TrimSpace(*req.ScheduledISO)
		if trimmed != "" && !storage.IsValidISODate(trimmed) {
			http.Error(w, `{"error":"Invalid scheduledIso (expected YYYY-MM-DD or empty string)"}`, http.StatusBadRequest)
			return
		}
		*req.ScheduledISO = trimmed
	}
	if req.DueISO != nil {
		trimmed := strings.TrimSpace(*req.DueISO)
		if trimmed != "" && !storage.IsValidISODate(trimmed) {
			http.Error(w, `{"error":"Invalid dueIso (expected YYYY-MM-DD or empty string)"}`, http.StatusBadRequest)
			return
		}
		*req.DueISO = trimmed
	}
	if req.ReminderAt != nil && *req.ReminderAt < 0 {
		http.Error(w, `{"error":"Invalid reminderAt"}`, http.StatusBadRequest)
		return
	}

	unlock := lockWorkspace(h.DataDir, wsID)

	docPath := filepath.Join(h.DataDir, "workspaces", wsID, "docs", docID+".json")
	var doc model.Document
	if err := storage.ReadJSON(docPath, &doc); err != nil || doc.DeletedAt > 0 {
		unlock()
		http.Error(w, `{"error":"Document not found"}`, http.StatusNotFound)
		return
	}

	if userID != "" {
		effectiveRole := GetDocUserRole(wsRole, userEmail, doc)
		if effectiveRole != "owner" && effectiveRole != "editor" {
			unlock()
			http.Error(w, `{"error":"Forbidden: 您沒有編輯此任務的權限"}`, http.StatusForbidden)
			return
		}
	}

	nowMs := h.now().UnixMilli()
	if blockID == storage.StandaloneTaskBlockID {
		if !doc.IsTask {
			unlock()
			http.Error(w, `{"error":"Target document is not a standalone task"}`, http.StatusBadRequest)
			return
		}
		if req.Status != nil {
			doc.TaskStatus = *req.Status
			doc.TaskChecked = *req.Status == "done"
			doc.TaskCanceled = *req.Status == "canceled"
		}
		if req.ScheduledISO != nil {
			doc.TaskScheduledISO = *req.ScheduledISO
			doc.TaskSchedule = *req.ScheduledISO
		}
		if req.DueISO != nil {
			doc.TaskDueISO = *req.DueISO
			doc.TaskDueDate = *req.DueISO
		}
		if req.ReminderAt != nil {
			doc.TaskReminderAt = *req.ReminderAt
			if *req.ReminderAt == 0 {
				doc.TaskReminder = ""
			} else {
				doc.TaskReminder = time.UnixMilli(*req.ReminderAt).UTC().Format(time.RFC3339)
			}
		}
		if req.Flag != nil {
			doc.TaskFlag = *req.Flag
		}
		if req.Category != nil {
			doc.TaskCategory = strings.TrimSpace(*req.Category)
		}
		if req.Content != nil {
			trimmedTitle := strings.TrimSpace(*req.Content)
			if trimmedTitle != "" {
				doc.Title = trimmedTitle
			}
		}
	} else {
		targetIdx := -1
		for i := range doc.Blocks {
			if doc.Blocks[i].ID == blockID {
				targetIdx = i
				break
			}
		}
		if targetIdx == -1 {
			unlock()
			http.Error(w, `{"error":"Task block not found"}`, http.StatusNotFound)
			return
		}
		blk := &doc.Blocks[targetIdx]
		if blk.Type != "todo" {
			unlock()
			http.Error(w, `{"error":"Target block is not a todo block"}`, http.StatusBadRequest)
			return
		}
		if blk.Meta == nil {
			blk.Meta = make(map[string]interface{})
		}
		if req.Content != nil {
			blk.Content = *req.Content
		}
		if req.Status != nil {
			blk.Meta["taskStatus"] = *req.Status
			blk.Meta["status"] = *req.Status
			blk.Meta["checked"] = *req.Status == "done"
			blk.Meta["canceled"] = *req.Status == "canceled"
			delete(blk.Meta, "taskChecked")
			delete(blk.Meta, "taskCanceled")
		}
		if req.ScheduledISO != nil {
			if *req.ScheduledISO == "" {
				delete(blk.Meta, "taskScheduledIso")
				delete(blk.Meta, "scheduledIso")
				delete(blk.Meta, "taskSchedule")
				delete(blk.Meta, "schedule")
			} else {
				blk.Meta["taskScheduledIso"] = *req.ScheduledISO
				blk.Meta["scheduledIso"] = *req.ScheduledISO
				blk.Meta["taskSchedule"] = *req.ScheduledISO
				blk.Meta["schedule"] = *req.ScheduledISO
			}
		}
		if req.DueISO != nil {
			if *req.DueISO == "" {
				delete(blk.Meta, "taskDueIso")
				delete(blk.Meta, "dueIso")
				delete(blk.Meta, "taskDueDate")
				delete(blk.Meta, "dueDate")
			} else {
				blk.Meta["taskDueIso"] = *req.DueISO
				blk.Meta["dueIso"] = *req.DueISO
				blk.Meta["taskDueDate"] = *req.DueISO
				blk.Meta["dueDate"] = *req.DueISO
			}
		}
		if req.ReminderAt != nil {
			if *req.ReminderAt == 0 {
				delete(blk.Meta, "taskReminderAt")
				delete(blk.Meta, "reminderAt")
				delete(blk.Meta, "taskReminder")
				delete(blk.Meta, "reminder")
			} else {
				remISO := time.UnixMilli(*req.ReminderAt).UTC().Format(time.RFC3339)
				blk.Meta["taskReminderAt"] = *req.ReminderAt
				blk.Meta["reminderAt"] = *req.ReminderAt
				blk.Meta["taskReminder"] = remISO
				blk.Meta["reminder"] = remISO
			}
		}
		if req.Flag != nil {
			blk.Meta["flag"] = *req.Flag
			delete(blk.Meta, "taskFlag")
		}
		if req.Category != nil {
			cat := strings.TrimSpace(*req.Category)
			if cat == "" {
				delete(blk.Meta, "category")
			} else {
				blk.Meta["category"] = cat
			}
			delete(blk.Meta, "taskCategory")
		}
	}

	doc.Revision++
	doc.UpdatedAt = nowMs

	var pubR2Job func()
	if h.DocHandler != nil && doc.IsPublic && doc.DeletedAt == 0 {
		if job, pubErr := h.DocHandler.stageLocalPublicDocLocked(wsID, &doc); pubErr == nil && job != nil {
			pubR2Job = job
		}
	}

	if err := storage.WriteJSONAtomic(docPath, doc); err != nil {
		unlock()
		http.Error(w, `{"error":"Failed to persist task update"}`, http.StatusInternalServerError)
		return
	}

	// 同步更新 meta.json 與 index.sqlite
	metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	if storage.ReadJSON(metaPath, &meta) == nil {
		if meta.DocMeta == nil {
			meta.DocMeta = make(map[string]model.DocSummary)
		}
		summary := meta.DocMeta[docID]
		summary.ID = doc.ID
		summary.FolderID = doc.FolderID
		summary.Title = doc.Title
		summary.OwnerEmail = doc.OwnerEmail
		summary.UpdatedAt = doc.UpdatedAt
		summary.Revision = doc.Revision
		summary.IsTask = doc.IsTask
		summary.TaskChecked = doc.TaskChecked
		summary.TaskCanceled = doc.TaskCanceled
		summary.TaskCategory = doc.TaskCategory
		summary.TaskSchedule = doc.TaskSchedule
		summary.TaskDueDate = doc.TaskDueDate
		summary.TaskReminder = doc.TaskReminder
		summary.TaskFlag = doc.TaskFlag
		summary.TaskStatus = doc.TaskStatus
		summary.TaskScheduledISO = doc.TaskScheduledISO
		summary.TaskDueISO = doc.TaskDueISO
		meta.DocMeta[docID] = summary
		meta.UpdatedAt = nowMs
		_ = storage.WriteJSONAtomic(metaPath, meta)
	}

	ownerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
	syncDocToIndex(h.DataDir, wsID, doc, ownerEmail)

	var updatedTask model.UnifiedTaskItem
	if idx, idxErr := storage.GetWorkspaceIndex(h.DataDir, wsID); idxErr == nil {
		if item, found, _ := idx.GetTask(docID, blockID); found {
			updatedTask = item
		}
	}
	if updatedTask.TaskKey == "" {
		// 確保即使內容被清空為空字串也能組出正確回應 DTO
		for _, t := range storage.ExtractTasksFromDocument(doc, ownerEmail) {
			if t.BlockID == blockID {
				updatedTask = t
				break
			}
		}
	}

	docSnap := doc
	unlock()

	// 鎖外透過 Write-Behind 佇列同步公開靜態頁與工作區文件至 R2
	if pubR2Job != nil {
		pubR2Job()
	}
	if r2Pub := h.effectiveR2Publisher(); r2Pub != nil && ownerEmail != "" {
		r2Q := h.effectiveR2Queue()
		dispatchR2Job(r2Q, "doc:"+wsID+":"+docID, func(ctx context.Context) error {
			err := r2Pub.SyncWorkspaceDoc(ctx, ownerEmail, wsID, docSnap.FolderID, docID, docSnap)
			logR2SyncErr("SyncWorkspaceDoc", wsID, docID, err)
			return err
		})
		dispatchWorkspaceMetaR2Sync(r2Q, r2Pub, h.DataDir, wsID, ownerEmail)
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"task": updatedTask,
			"doc":  doc,
		},
	})
}

// BatchCreateTasksRequest 批次建立獨立任務請求
type BatchCreateTasksRequest struct {
	SourceDocID string `json:"sourceDocId,omitempty"`
	Items       []struct {
		Title        string `json:"title"`
		ScheduledISO string `json:"scheduledIso,omitempty"`
		DueISO       string `json:"dueIso,omitempty"`
		ReminderAt   int64  `json:"reminderAt,omitempty"`
		Flag         bool   `json:"flag,omitempty"`
		Category     string `json:"category,omitempty"`
	} `json:"items"`
}

// BatchCreateTasks 單次工作區寫鎖內原子批次建立多個獨立任務文件，更新 meta.json 與 tasks_idx，鎖外入隊 R2 Sync
// POST /api/v1/workspaces/{ws}/tasks/batch-create
func (h *TaskHandler) BatchCreateTasks(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	if !isSafeDocID(wsID) {
		http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		return
	}

	userID := auth.GetUserID(r)
	wsRole, _ := r.Context().Value(WorkspaceRoleKey).(string)
	userEmail, _ := r.Context().Value(UserEmailKey).(string)
	if wsRole == "viewer" {
		http.Error(w, `{"error":"Forbidden: viewer cannot create tasks"}`, http.StatusForbidden)
		return
	}
	if userID != "" && wsRole == "" {
		wsRole, userEmail, _ = GetWorkspaceUserRole(h.DataDir, userID, wsID)
	}
	if userID != "" && wsRole != "owner" && wsRole != "editor" {
		http.Error(w, `{"error":"Forbidden: 您沒有在此工作區建立任務的權限"}`, http.StatusForbidden)
		return
	}

	var req BatchCreateTasksRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&req); err != nil {
		http.Error(w, `{"error":"Invalid request payload"}`, http.StatusBadRequest)
		return
	}
	if len(req.Items) == 0 || len(req.Items) > 100 {
		http.Error(w, `{"error":"items must contain between 1 and 100 items"}`, http.StatusBadRequest)
		return
	}
	sourceDocID := strings.TrimSpace(req.SourceDocID)
	if sourceDocID != "" && !isSafeDocID(sourceDocID) {
		http.Error(w, `{"error":"Invalid sourceDocId"}`, http.StatusBadRequest)
		return
	}

	for _, it := range req.Items {
		if strings.TrimSpace(it.Title) == "" {
			http.Error(w, `{"error":"Task title cannot be empty"}`, http.StatusBadRequest)
			return
		}
		if s := strings.TrimSpace(it.ScheduledISO); s != "" && !storage.IsValidISODate(s) {
			http.Error(w, fmt.Sprintf(`{"error":"Invalid scheduledIso: %s"}`, s), http.StatusBadRequest)
			return
		}
		if d := strings.TrimSpace(it.DueISO); d != "" && !storage.IsValidISODate(d) {
			http.Error(w, fmt.Sprintf(`{"error":"Invalid dueIso: %s"}`, d), http.StatusBadRequest)
			return
		}
		if it.ReminderAt < 0 {
			http.Error(w, `{"error":"Invalid reminderAt"}`, http.StatusBadRequest)
			return
		}
	}

	unlock := lockWorkspace(h.DataDir, wsID)

	metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	if storage.ReadJSON(metaPath, &meta) != nil {
		meta = model.WorkspaceMeta{
			WorkspaceID: wsID,
			Name:        "個人空間",
			Folders:     []model.Folder{},
			DocMeta:     make(map[string]model.DocSummary),
		}
	}
	if meta.DocMeta == nil {
		meta.DocMeta = make(map[string]model.DocSummary)
	}

	wsOwnerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
	taskOwner := strings.ToLower(strings.TrimSpace(userEmail))
	if taskOwner == "" || isOrphanLocalEmail(taskOwner) {
		taskOwner = wsOwnerEmail
	}

	nowMs := h.now().UnixMilli()
	createdDocs := make([]model.Document, 0, len(req.Items))
	createdTasks := make([]model.UnifiedTaskItem, 0, len(req.Items))

	for _, it := range req.Items {
		docID := "doc-" + uuid.New().String()[:8]
		title := strings.TrimSpace(it.Title)
		schedISO := strings.TrimSpace(it.ScheduledISO)
		dueISO := strings.TrimSpace(it.DueISO)
		cat := strings.TrimSpace(it.Category)
		if cat == "" {
			cat = "inbox"
		}
		remStr := ""
		if it.ReminderAt > 0 {
			remStr = time.UnixMilli(it.ReminderAt).UTC().Format(time.RFC3339)
		}

		doc := model.Document{
			ID:                docID,
			WorkspaceID:       wsID,
			FolderID:          "",
			Title:             title,
			OwnerEmail:        taskOwner,
			CollaborationMode: "collaborators_edit",
			CreatedAt:         nowMs,
			UpdatedAt:         nowMs,
			IsPublic:          false,
			Revision:          1,
			Blocks: []model.Block{
				{ID: "blk-1", Type: "paragraph", Content: ""},
			},
			OutgoingLinks:    []string{},
			IsTask:           true,
			TaskChecked:      false,
			TaskCanceled:     false,
			TaskCategory:     cat,
			TaskSchedule:     schedISO,
			TaskDueDate:      dueISO,
			TaskReminder:     remStr,
			TaskFlag:         it.Flag,
			SourceDocID:      sourceDocID,
			TaskStatus:       "todo",
			TaskScheduledISO: schedISO,
			TaskDueISO:       dueISO,
			TaskReminderAt:   it.ReminderAt,
		}

		docPath := filepath.Join(h.DataDir, "workspaces", wsID, "docs", docID+".json")
		if err := storage.WriteJSONAtomic(docPath, doc); err != nil {
			unlock()
			http.Error(w, `{"error":"Failed to create task document"}`, http.StatusInternalServerError)
			return
		}

		meta.DocMeta[docID] = model.DocSummary{
			ID:                doc.ID,
			FolderID:          "",
			Title:             doc.Title,
			OwnerEmail:        doc.OwnerEmail,
			CollaborationMode: doc.CollaborationMode,
			CreatedAt:         doc.CreatedAt,
			UpdatedAt:         doc.UpdatedAt,
			IsPublic:          false,
			IsTask:            true,
			TaskChecked:       false,
			TaskCanceled:      false,
			TaskCategory:      doc.TaskCategory,
			TaskSchedule:      doc.TaskSchedule,
			TaskDueDate:       doc.TaskDueDate,
			TaskReminder:      doc.TaskReminder,
			TaskFlag:          doc.TaskFlag,
			Revision:          doc.Revision,
			TaskStatus:        doc.TaskStatus,
			TaskScheduledISO:  doc.TaskScheduledISO,
			TaskDueISO:        doc.TaskDueISO,
		}
		createdDocs = append(createdDocs, doc)
		createdTasks = append(createdTasks, model.UnifiedTaskItem{
			TaskKey:      doc.ID + "::" + storage.StandaloneTaskBlockID,
			DocID:        doc.ID,
			BlockID:      storage.StandaloneTaskBlockID,
			IsStandalone: true,
			DocTitle:     doc.Title,
			Content:      doc.Title,
			Status:       "todo",
			ScheduledISO: schedISO,
			DueISO:       dueISO,
			ReminderAt:   it.ReminderAt,
			Flag:         it.Flag,
			Category:     cat,
			SourceDocID:  sourceDocID,
			OwnerEmail:   taskOwner,
			UpdatedAt:    nowMs,
		})
	}

	meta.UpdatedAt = nowMs
	_ = storage.WriteJSONAtomic(metaPath, meta)
	syncDocsBatchToIndex(h.DataDir, wsID, createdDocs, wsOwnerEmail)
	unlock()

	// 鎖外透過 Write-Behind 佇列同步 R2
	if r2Pub := h.effectiveR2Publisher(); r2Pub != nil && wsOwnerEmail != "" {
		r2Q := h.effectiveR2Queue()
		for _, doc := range createdDocs {
			docSnap := doc
			dispatchR2Job(r2Q, "doc:"+wsID+":"+docSnap.ID, func(ctx context.Context) error {
				err := r2Pub.SyncWorkspaceDoc(ctx, wsOwnerEmail, wsID, "", docSnap.ID, docSnap)
				logR2SyncErr("SyncWorkspaceDoc", wsID, docSnap.ID, err)
				return err
			})
		}
		dispatchWorkspaceMetaR2Sync(r2Q, r2Pub, h.DataDir, wsID, wsOwnerEmail)
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"createdTasks": createdTasks,
		},
	})
}

// ListNotifications 取得工作區內當前使用者可見的通知列表與未讀數量
// GET /api/v1/workspaces/{ws}/notifications?unreadOnly=true|false&limit=50
func (h *TaskHandler) ListNotifications(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	if !isSafeDocID(wsID) {
		http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		return
	}

	_, userEmail, allowedDocIDs, isWorkspaceMember, allowed := h.resolveRequestAccess(r, wsID)
	if !allowed {
		http.Error(w, `{"error":"Forbidden: 您沒有此工作區的通知檢視權限"}`, http.StatusForbidden)
		return
	}

	q := r.URL.Query()
	unreadOnly := strings.EqualFold(strings.TrimSpace(q.Get("unreadOnly")), "true") || strings.TrimSpace(q.Get("unreadOnly")) == "1"
	limit := 50
	if rawLimit := strings.TrimSpace(q.Get("limit")); rawLimit != "" {
		if n, err := strconv.Atoi(rawLimit); err == nil && n > 0 {
			limit = n
		}
	}

	idx, err := storage.GetWorkspaceIndex(h.DataDir, wsID)
	if err != nil {
		http.Error(w, `{"error":"Failed to open workspace index"}`, http.StatusInternalServerError)
		return
	}
	// 確保磁碟上既有文件的歷史評論皆已回填至通知中心（冪等且僅首次執行掃描）
	_ = idx.EnsureCommentsBackfilled()

	items, unreadCount, err := idx.ListNotifications(userEmail, allowedDocIDs, isWorkspaceMember, unreadOnly, limit)
	if err != nil {
		http.Error(w, `{"error":"Failed to load notifications"}`, http.StatusInternalServerError)
		return
	}
	if items == nil {
		items = []model.NotificationItem{}
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"notifications": items,
			"unreadCount":   unreadCount,
		},
	})
}

// MarkNotificationsRead 將指定或全部通知標記為已讀（容錯 {"all":true}、{"ids":[...]} 與 {"ids":"all"}）
// POST /api/v1/workspaces/{ws}/notifications/read
func (h *TaskHandler) MarkNotificationsRead(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	if !isSafeDocID(wsID) {
		http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		return
	}

	_, userEmail, allowedDocIDs, isWorkspaceMember, allowed := h.resolveRequestAccess(r, wsID)
	if !allowed {
		http.Error(w, `{"error":"Forbidden: 您沒有此工作區的通知操作權限"}`, http.StatusForbidden)
		return
	}

	var rawReq struct {
		IDs json.RawMessage `json:"ids"`
		All bool            `json:"all"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&rawReq); err != nil {
		http.Error(w, `{"error":"Invalid request payload"}`, http.StatusBadRequest)
		return
	}

	markAll := rawReq.All
	var ids []string
	if len(rawReq.IDs) > 0 && string(rawReq.IDs) != "null" {
		var strVal string
		if json.Unmarshal(rawReq.IDs, &strVal) == nil {
			if strings.EqualFold(strings.TrimSpace(strVal), "all") {
				markAll = true
			} else if strings.TrimSpace(strVal) != "" {
				ids = []string{strings.TrimSpace(strVal)}
			}
		} else {
			var listVal []string
			if err := json.Unmarshal(rawReq.IDs, &listVal); err != nil {
				http.Error(w, `{"error":"Invalid ids field"}`, http.StatusBadRequest)
				return
			}
			ids = listVal
		}
	}

	idx, err := storage.GetWorkspaceIndex(h.DataDir, wsID)
	if err != nil {
		http.Error(w, `{"error":"Failed to open workspace index"}`, http.StatusInternalServerError)
		return
	}

	unreadCount, err := idx.MarkNotificationsRead(userEmail, allowedDocIDs, isWorkspaceMember, ids, markAll, h.now().UnixMilli())
	if err != nil {
		http.Error(w, `{"error":"Failed to mark notifications as read"}`, http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"unreadCount": unreadCount,
		},
	})
}

// ProcessWorkspaceDueReminders 掃描單一工作區的到期未提醒任務並建立 task_reminder 通知
func (h *TaskHandler) ProcessWorkspaceDueReminders(wsID string, nowMs int64) (int, error) {
	if !isSafeDocID(wsID) {
		return 0, fmt.Errorf("invalid workspace id")
	}
	idx, err := storage.GetWorkspaceIndex(h.DataDir, wsID)
	if err != nil {
		return 0, err
	}
	ownerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
	return idx.ProcessDueReminders(nowMs, ownerEmail)
}

// ProcessDueReminders 遍歷全部工作區掃描到期提醒並寫入 notifications（暴露供 60s 背景排程與單元測試確定性驗證）
func (h *TaskHandler) ProcessDueReminders(nowMs int64) (int, error) {
	wsBase := filepath.Join(h.DataDir, "workspaces")
	entries, err := os.ReadDir(wsBase)
	if err != nil {
		if os.IsNotExist(err) {
			return 0, nil
		}
		return 0, err
	}

	totalCreated := 0
	var firstErr error
	for _, entry := range entries {
		if !entry.IsDir() || !isSafeDocID(entry.Name()) {
			continue
		}
		wsID := entry.Name()
		n, scanErr := h.ProcessWorkspaceDueReminders(wsID, nowMs)
		if scanErr != nil {
			if firstErr == nil {
				firstErr = scanErr
			}
			continue
		}
		totalCreated += n
	}
	return totalCreated, firstErr
}

// StartReminderScanner 啟動背景到期提醒掃描器（預設每 60 秒執行一次），隨 ctx 取消安全退出無 goroutine 洩漏
func (h *TaskHandler) StartReminderScanner(ctx context.Context, interval time.Duration) {
	if interval <= 0 {
		interval = 60 * time.Second
	}
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if created, err := h.ProcessDueReminders(h.now().UnixMilli()); err != nil {
					log.Printf("[ReminderScanner Warning] scan error: %v", err)
				} else if created > 0 {
					log.Printf("[ReminderScanner] 已觸發 %d 筆到期任務提醒通知", created)
				}
			}
		}
	}()
}
