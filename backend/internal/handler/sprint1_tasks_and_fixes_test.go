package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/publish"
	"nraft.do/backend/internal/storage"
)

type delayedMockS3Client struct {
	*MockS3ClientExtended
	putDelay    time.Duration
	deleteDelay time.Duration
}

func (d *delayedMockS3Client) PutObject(ctx context.Context, params *s3.PutObjectInput, optFns ...func(*s3.Options)) (*s3.PutObjectOutput, error) {
	if d.putDelay > 0 {
		select {
		case <-time.After(d.putDelay):
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return d.MockS3ClientExtended.PutObject(ctx, params, optFns...)
}

func (d *delayedMockS3Client) DeleteObject(ctx context.Context, params *s3.DeleteObjectInput, optFns ...func(*s3.Options)) (*s3.DeleteObjectOutput, error) {
	if d.deleteDelay > 0 {
		select {
		case <-time.After(d.deleteDelay):
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return d.MockS3ClientExtended.DeleteObject(ctx, params, optFns...)
}

func setupSprint1AuthWorkspace(t *testing.T, dataDir, wsID, ownerID, ownerEmail, editorID, editorEmail, viewerID, viewerEmail string, extraOwnerWorkspaces ...string) {
	t.Helper()
	ownerWorkspaces := append([]string{wsID}, extraOwnerWorkspaces...)
	users := map[string]model.User{
		ownerEmail:          {ID: ownerID, Email: ownerEmail, DisplayName: "Owner", Workspaces: ownerWorkspaces},
		editorEmail:         {ID: editorID, Email: editorEmail, DisplayName: "Editor", Workspaces: []string{wsID}},
		viewerEmail:         {ID: viewerID, Email: viewerEmail, DisplayName: "Viewer", Workspaces: []string{wsID}},
		"guest@example.com": {ID: "u-guest", Email: "guest@example.com", DisplayName: "Guest", Workspaces: []string{}},
	}
	if err := storage.WriteJSONAtomic(filepath.Join(dataDir, "users.json"), users); err != nil {
		t.Fatalf("寫入 users.json 失敗: %v", err)
	}
	meta := model.WorkspaceMeta{
		WorkspaceID: wsID,
		Name:        "Sprint 1 Workspace",
		OwnerEmail:  ownerEmail,
		Members: []model.WorkspaceMember{
			{Email: ownerEmail, Name: "Owner", Role: "owner"},
			{Email: editorEmail, Name: "Editor", Role: "editor"},
			{Email: viewerEmail, Name: "Viewer", Role: "viewer"},
		},
		DocMeta: make(map[string]model.DocSummary),
	}
	if err := storage.WriteJSONAtomic(filepath.Join(dataDir, "workspaces", wsID, "meta.json"), meta); err != nil {
		t.Fatalf("寫入 meta.json 失敗: %v", err)
	}
}

func newBearerReq(t *testing.T, method, url string, body []byte, userID, wsID string) *http.Request {
	t.Helper()
	var rdr io.Reader
	if body != nil {
		rdr = bytes.NewReader(body)
	}
	req := httptest.NewRequest(method, url, rdr)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	tok, err := auth.GenerateToken(userID, wsID)
	if err != nil {
		t.Fatalf("產生 JWT 失敗: %v", err)
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	return req
}

func TestTaskCenter_ListPatchBatchCreate_AndPermissions(t *testing.T) {
	tempDir := t.TempDir()
	wsID := "ws-task-center"
	defer storage.CloseWorkspaceIndex(tempDir, wsID)

	setupSprint1AuthWorkspace(t, tempDir, wsID,
		"u-owner", "owner@example.com",
		"u-editor", "editor@example.com",
		"u-viewer", "viewer@example.com",
	)

	docH := &DocHandler{DataDir: tempDir}
	taskH := &TaskHandler{DataDir: tempDir, DocHandler: docH}

	r := chi.NewRouter()
	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddleware)
		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(WorkspaceAccessMiddleware(tempDir))
			ws.Put("/docs/{id}", docH.SaveDoc)
			ws.Get("/docs/{id}", docH.GetDoc)
			ws.Get("/tasks", taskH.ListTasks)
			ws.Patch("/tasks/{docId}/{blockId}", taskH.PatchTask)
			ws.Post("/tasks/batch-create", taskH.BatchCreateTasks)
		})
	})

	baseCreated := time.Date(2026, 11, 23, 3, 0, 0, 0, time.UTC).UnixMilli() // 週一

	// 1. 建立獨立任務（含中文星期四與內嵌 todo block 測不重複）、收件匣任務、逾期任務與一般筆記內嵌 todo
	docsToSave := []model.Document{
		{
			ID:           "task-thu",
			WorkspaceID:  wsID,
			Title:        "週四架構審查",
			OwnerEmail:   "owner@example.com",
			IsTask:       true,
			TaskSchedule: "星期四", // 應確定性解析為 2026-11-26（upcoming 相對 today=2026-11-25）
			CreatedAt:    baseCreated,
			Blocks: []model.Block{
				{ID: "sub-todo", Type: "todo", Content: "內嵌步驟不應重複列為獨立任務"},
			},
		},
		{
			ID:          "task-inbox",
			WorkspaceID: wsID,
			Title:       "未排程靈感",
			OwnerEmail:  "owner@example.com",
			IsTask:      true,
			CreatedAt:   baseCreated,
		},
		{
			ID:          "task-overdue",
			WorkspaceID: wsID,
			Title:       "逾期修正單",
			OwnerEmail:  "owner@example.com",
			IsTask:      true,
			TaskDueISO:  "2026-11-20",
			CreatedAt:   baseCreated,
		},
		{
			ID:          "note-host",
			WorkspaceID: wsID,
			Title:       "研發週報",
			OwnerEmail:  "owner@example.com",
			Collaborators: []model.DocCollaborator{
				{Email: "guest@example.com", Role: "viewer"},
			},
			CreatedAt: baseCreated,
			Blocks: []model.Block{
				{ID: "p-top", Type: "paragraph", Content: "宿主頂部段落絕對不能被修改"},
				{ID: "blk-todo-1", Type: "todo", Content: "完成統一任務 API", Meta: map[string]interface{}{"taskScheduledIso": "2026-11-25", "flag": true}},
				{ID: "blk-todo-done", Type: "todo", Content: "已完成前置調查", Meta: map[string]interface{}{"checked": true}},
				{ID: "p-bottom", Type: "paragraph", Content: "宿主底部段落絕對不能被修改"},
			},
		},
		{
			ID:                "task-private-owner-only",
			WorkspaceID:       wsID,
			Title:             "僅限 Owner 的私密任務",
			OwnerEmail:        "owner@example.com",
			CollaborationMode: "collaborators_edit",
			Collaborators: []model.DocCollaborator{
				{Email: "owner@example.com", Role: "editor"},
			},
			IsTask:    true,
			CreatedAt: baseCreated,
		},
	}

	for _, d := range docsToSave {
		b, _ := json.Marshal(d)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, newBearerReq(t, "PUT", "/api/v1/workspaces/"+wsID+"/docs/"+d.ID, b, "u-owner", wsID))
		if rec.Code != http.StatusOK {
			t.Fatalf("儲存測試文件 %s 失敗: %d %s", d.ID, rec.Code, rec.Body.String())
		}
	}

	// 2. Owner 查詢 GET /tasks?today=2026-11-25&includeDone=false（排除已完成）
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, newBearerReq(t, "GET", "/api/v1/workspaces/"+wsID+"/tasks?today=2026-11-25&includeDone=false", nil, "u-owner", wsID))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /tasks 失敗: %d %s", rec.Code, rec.Body.String())
	}
	var listRes struct {
		Code int `json:"code"`
		Data struct {
			Tasks  []model.UnifiedTaskItem `json:"tasks"`
			Counts model.UnifiedTaskCounts `json:"counts"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &listRes); err != nil {
		t.Fatalf("解析 GET /tasks 回應失敗: %v", err)
	}
	// 5 筆未完成：task-thu(upcoming), task-inbox(inbox), task-overdue(overdue), note-host::blk-todo-1(today), task-private-owner-only(inbox)
	if len(listRes.Data.Tasks) != 5 {
		t.Fatalf("Owner (includeDone=false) 預期 5 筆未完成任務，實際 %d 筆: %+v", len(listRes.Data.Tasks), listRes.Data.Tasks)
	}
	if listRes.Data.Counts.Inbox != 2 || listRes.Data.Counts.Today != 1 || listRes.Data.Counts.Upcoming != 1 || listRes.Data.Counts.Overdue != 1 || listRes.Data.Counts.All != 5 {
		t.Fatalf("counts 不符合預期: %+v", listRes.Data.Counts)
	}

	// 2.5 跨使用者權限過濾：單篇受邀外部 guest 只能看到被分享的 note-host 內嵌任務，絕不洩漏工作區其他任務
	recGuest := httptest.NewRecorder()
	r.ServeHTTP(recGuest, newBearerReq(t, "GET", "/api/v1/workspaces/"+wsID+"/tasks?today=2026-11-25&includeDone=false", nil, "u-guest", wsID))
	if recGuest.Code != http.StatusOK {
		t.Fatalf("單篇受邀者 GET /tasks 失敗: %d %s", recGuest.Code, recGuest.Body.String())
	}
	var guestRes struct {
		Data struct {
			Tasks  []model.UnifiedTaskItem `json:"tasks"`
			Counts model.UnifiedTaskCounts `json:"counts"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recGuest.Body.Bytes(), &guestRes)
	if len(guestRes.Data.Tasks) != 1 || guestRes.Data.Tasks[0].TaskKey != "note-host::blk-todo-1" || guestRes.Data.Counts.All != 1 {
		t.Fatalf("跨使用者權限過濾失敗：guest 僅應看到 note-host::blk-todo-1，實際 tasks=%+v counts=%+v", guestRes.Data.Tasks, guestRes.Data.Counts)
	}

	// 3. 驗證 view=today 與 includeDone=true
	recToday := httptest.NewRecorder()
	r.ServeHTTP(recToday, newBearerReq(t, "GET", "/api/v1/workspaces/"+wsID+"/tasks?view=today&today=2026-11-25", nil, "u-owner", wsID))
	var todayRes struct {
		Data struct {
			Tasks []model.UnifiedTaskItem `json:"tasks"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recToday.Body.Bytes(), &todayRes)
	if len(todayRes.Data.Tasks) != 1 || todayRes.Data.Tasks[0].TaskKey != "note-host::blk-todo-1" {
		t.Fatalf("view=today 預期僅回傳 note-host::blk-todo-1，實際: %+v", todayRes.Data.Tasks)
	}

	recDone := httptest.NewRecorder()
	r.ServeHTTP(recDone, newBearerReq(t, "GET", "/api/v1/workspaces/"+wsID+"/tasks?includeDone=true&today=2026-11-25", nil, "u-owner", wsID))
	var doneRes struct {
		Data struct {
			Tasks []model.UnifiedTaskItem `json:"tasks"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recDone.Body.Bytes(), &doneRes)
	if len(doneRes.Data.Tasks) != 6 {
		t.Fatalf("includeDone=true 預期 6 筆任務，實際 %d 筆", len(doneRes.Data.Tasks))
	}

	// 4. 驗證 viewer 呼叫 PATCH /tasks 與 POST /tasks/batch-create 必須回 403
	patchBody := []byte(`{"status":"done"}`)
	recViewerPatch := httptest.NewRecorder()
	r.ServeHTTP(recViewerPatch, newBearerReq(t, "PATCH", "/api/v1/workspaces/"+wsID+"/tasks/task-thu/__doc__", patchBody, "u-viewer", wsID))
	if recViewerPatch.Code != http.StatusForbidden {
		t.Fatalf("viewer 呼叫 PATCH /tasks 應回 403，實際 %d", recViewerPatch.Code)
	}

	batchBody := []byte(`{"items":[{"title":"不該建立"}]}`)
	recViewerBatch := httptest.NewRecorder()
	r.ServeHTTP(recViewerBatch, newBearerReq(t, "POST", "/api/v1/workspaces/"+wsID+"/tasks/batch-create", batchBody, "u-viewer", wsID))
	if recViewerBatch.Code != http.StatusForbidden {
		t.Fatalf("viewer 呼叫 POST /tasks/batch-create 應回 403，實際 %d", recViewerBatch.Code)
	}

	// 5. Editor 透過 PATCH 修改筆記內嵌 todo 區塊，確認不傷宿主其他區塊且更新 index.sqlite
	patchInlineBody := []byte(`{"status":"in_progress","scheduledIso":"2026-11-27","dueIso":"2026-11-28","content":"完成統一任務 API (已調整)"}`)
	recPatchInline := httptest.NewRecorder()
	r.ServeHTTP(recPatchInline, newBearerReq(t, "PATCH", "/api/v1/workspaces/"+wsID+"/tasks/note-host/blk-todo-1", patchInlineBody, "u-editor", wsID))
	if recPatchInline.Code != http.StatusOK {
		t.Fatalf("PATCH 內嵌 todo 失敗: %d %s", recPatchInline.Code, recPatchInline.Body.String())
	}

	// 讀取宿主文件驗證其他區塊毫髮無傷
	recHost := httptest.NewRecorder()
	r.ServeHTTP(recHost, newBearerReq(t, "GET", "/api/v1/workspaces/"+wsID+"/docs/note-host", nil, "u-owner", wsID))
	var hostRes struct {
		Data struct {
			Document model.Document `json:"document"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recHost.Body.Bytes(), &hostRes)
	if len(hostRes.Data.Document.Blocks) != 4 ||
		hostRes.Data.Document.Blocks[0].Content != "宿主頂部段落絕對不能被修改" ||
		hostRes.Data.Document.Blocks[3].Content != "宿主底部段落絕對不能被修改" ||
		hostRes.Data.Document.Blocks[1].Content != "完成統一任務 API (已調整)" ||
		hostRes.Data.Document.Blocks[1].Meta["taskStatus"] != "in_progress" ||
		hostRes.Data.Document.Blocks[1].Meta["taskScheduledIso"] != "2026-11-27" {
		t.Fatalf("PATCH 內嵌 todo 破壞了宿主文件或未正確更新欄位: %+v", hostRes.Data.Document.Blocks)
	}

	// 6. PATCH 獨立任務：設定 reminderAt 與清除 scheduledIso ("")
	clearPatch := []byte(`{"scheduledIso":"","reminderAt":1764144000000,"status":"done"}`)
	recPatchDoc := httptest.NewRecorder()
	r.ServeHTTP(recPatchDoc, newBearerReq(t, "PATCH", "/api/v1/workspaces/"+wsID+"/tasks/task-thu/__doc__", clearPatch, "u-owner", wsID))
	if recPatchDoc.Code != http.StatusOK {
		t.Fatalf("PATCH 獨立任務失敗: %d %s", recPatchDoc.Code, recPatchDoc.Body.String())
	}
	var patchDocRes struct {
		Data struct {
			Task model.UnifiedTaskItem `json:"task"`
			Doc  model.Document        `json:"doc"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recPatchDoc.Body.Bytes(), &patchDocRes)
	if patchDocRes.Data.Task.ScheduledISO != "" || patchDocRes.Data.Task.Status != "done" || !patchDocRes.Data.Doc.TaskChecked || patchDocRes.Data.Task.ReminderAt != 1764144000000 {
		t.Fatalf("PATCH 獨立任務結果不符: task=%+v doc=%+v", patchDocRes.Data.Task, patchDocRes.Data.Doc)
	}

	// 7. POST /tasks/batch-create 原子建立兩筆獨立任務
	createBatchBody := []byte(`{
		"sourceDocId": "note-host",
		"items": [
			{"title":"批次任務一","scheduledIso":"2026-11-25","flag":true},
			{"title":"批次任務二","dueIso":"2026-11-29","category":"work"}
		]
	}`)
	recBatch := httptest.NewRecorder()
	r.ServeHTTP(recBatch, newBearerReq(t, "POST", "/api/v1/workspaces/"+wsID+"/tasks/batch-create", createBatchBody, "u-owner", wsID))
	if recBatch.Code != http.StatusOK {
		t.Fatalf("POST /tasks/batch-create 失敗: %d %s", recBatch.Code, recBatch.Body.String())
	}
	var batchRes struct {
		Code int `json:"code"`
		Data struct {
			CreatedTasks []model.UnifiedTaskItem `json:"createdTasks"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recBatch.Body.Bytes(), &batchRes)
	if len(batchRes.Data.CreatedTasks) != 2 || batchRes.Data.CreatedTasks[0].SourceDocID != "note-host" || batchRes.Data.CreatedTasks[0].ScheduledISO != "2026-11-25" {
		t.Fatalf("batch-create 回傳不符: %+v", batchRes.Data.CreatedTasks)
	}
}

func TestTaskCenter_DueReminders_AndNotifications(t *testing.T) {
	tempDir := t.TempDir()
	wsID := "ws-notif"
	defer storage.CloseWorkspaceIndex(tempDir, wsID)

	setupSprint1AuthWorkspace(t, tempDir, wsID,
		"u-owner", "owner@example.com",
		"u-editor", "editor@example.com",
		"u-viewer", "viewer@example.com",
	)

	docH := &DocHandler{DataDir: tempDir}
	taskH := &TaskHandler{DataDir: tempDir, DocHandler: docH}

	r := chi.NewRouter()
	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddleware)
		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(WorkspaceAccessMiddleware(tempDir))
			ws.Put("/docs/{id}", docH.SaveDoc)
			ws.Get("/notifications", taskH.ListNotifications)
			ws.Post("/notifications/read", taskH.MarkNotificationsRead)
		})
	})

	nowMs := time.Date(2026, 11, 25, 10, 0, 0, 0, time.UTC).UnixMilli()

	// 建立三筆含提醒的任務：1 筆已到期未完成、1 筆已到期但已完成、1 筆未來提醒
	for _, d := range []model.Document{
		{ID: "t-due", WorkspaceID: wsID, Title: "到期會議提醒", OwnerEmail: "owner@example.com", IsTask: true, TaskReminderAt: nowMs - 5000, TaskScheduledISO: "2026-11-25"},
		{ID: "t-done", WorkspaceID: wsID, Title: "已完成不該提醒", OwnerEmail: "owner@example.com", IsTask: true, TaskStatus: "done", TaskChecked: true, TaskReminderAt: nowMs - 5000},
		{ID: "t-future", WorkspaceID: wsID, Title: "明天提醒", OwnerEmail: "owner@example.com", IsTask: true, TaskReminderAt: nowMs + 3600*1000},
	} {
		b, _ := json.Marshal(d)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, newBearerReq(t, "PUT", "/api/v1/workspaces/"+wsID+"/docs/"+d.ID, b, "u-owner", wsID))
		if rec.Code != http.StatusOK {
			t.Fatalf("建立任務失敗: %d", rec.Code)
		}
	}

	// 寫入一筆僅限 owner 的私密 mention 通知，確認 viewer 看不到
	idx, err := storage.GetWorkspaceIndex(tempDir, wsID)
	if err != nil {
		t.Fatalf("開啟索引失敗: %v", err)
	}
	_ = idx.InsertNotification(model.NotificationItem{
		ID:        "ntf-private-mention",
		UserEmail: "owner@example.com",
		Kind:      "comment_mention",
		DocID:     "t-due",
		Payload:   map[string]interface{}{"message": "僅限 owner 可見的提及"},
		CreatedAt: nowMs,
	})

	// 觸發到期掃描器
	created, err := taskH.ProcessDueReminders(nowMs)
	if err != nil || created != 1 {
		t.Fatalf("首次 ProcessDueReminders 預期建立 1 筆提醒通知，實際 %d err=%v", created, err)
	}
	// 再次掃描不得重複觸發
	if createdAgain, err := taskH.ProcessDueReminders(nowMs + 60_000); err != nil || createdAgain != 0 {
		t.Fatalf("重複呼叫 ProcessDueReminders 應防重回傳 0，實際 %d err=%v", createdAgain, err)
	}

	// Owner 應看到 2 筆未讀（1 筆 task_reminder + 1 筆 comment_mention）
	recOwner := httptest.NewRecorder()
	r.ServeHTTP(recOwner, newBearerReq(t, "GET", "/api/v1/workspaces/"+wsID+"/notifications?unreadOnly=true", nil, "u-owner", wsID))
	if recOwner.Code != http.StatusOK {
		t.Fatalf("Owner GET /notifications 失敗: %d %s", recOwner.Code, recOwner.Body.String())
	}
	var ownerNtfRes struct {
		Code int `json:"code"`
		Data struct {
			Notifications []model.NotificationItem `json:"notifications"`
			UnreadCount   int                      `json:"unreadCount"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recOwner.Body.Bytes(), &ownerNtfRes)
	if ownerNtfRes.Data.UnreadCount != 2 || len(ownerNtfRes.Data.Notifications) != 2 {
		t.Fatalf("Owner 預期 2 筆未讀通知，實際 unread=%d len=%d", ownerNtfRes.Data.UnreadCount, len(ownerNtfRes.Data.Notifications))
	}
	// 確認 payload 為反序列化 JSON 物件而非字串
	var reminderID string
	for _, n := range ownerNtfRes.Data.Notifications {
		if n.Kind == "task_reminder" {
			reminderID = n.ID
			if n.Payload == nil || n.Payload["title"] != "到期會議提醒" {
				t.Fatalf("task_reminder payload 未正確反序列化為物件: %+v", n.Payload)
			}
		}
	}
	if reminderID == "" {
		t.Fatalf("未找到 task_reminder 通知")
	}

	// Viewer 只應看到 1 筆工作區可見任務提醒，看不到 owner 專屬的 comment_mention
	recViewer := httptest.NewRecorder()
	r.ServeHTTP(recViewer, newBearerReq(t, "GET", "/api/v1/workspaces/"+wsID+"/notifications", nil, "u-viewer", wsID))
	if recViewer.Code != http.StatusOK {
		t.Fatalf("Viewer GET /notifications 失敗: %d", recViewer.Code)
	}
	var viewerNtfRes struct {
		Data struct {
			Notifications []model.NotificationItem `json:"notifications"`
			UnreadCount   int                      `json:"unreadCount"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recViewer.Body.Bytes(), &viewerNtfRes)
	if len(viewerNtfRes.Data.Notifications) != 1 || viewerNtfRes.Data.Notifications[0].Kind != "task_reminder" {
		t.Fatalf("Viewer 不應看到他人 comment_mention，實際: %+v", viewerNtfRes.Data.Notifications)
	}

	// Viewer 允許呼叫 POST /notifications/read（驗證 WorkspaceAccessMiddleware 放行，且不影響 Owner 的未讀狀態 [BE-2]）
	recViewerRead := httptest.NewRecorder()
	r.ServeHTTP(recViewerRead, newBearerReq(t, "POST", "/api/v1/workspaces/"+wsID+"/notifications/read", []byte(`{"ids":"all"}`), "u-viewer", wsID))
	if recViewerRead.Code != http.StatusOK {
		t.Fatalf("Viewer 呼叫 POST /notifications/read 應回 200，實際 %d %s", recViewerRead.Code, recViewerRead.Body.String())
	}
	var viewerReadRes struct {
		Data struct {
			UnreadCount int `json:"unreadCount"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recViewerRead.Body.Bytes(), &viewerReadRes)
	if viewerReadRes.Data.UnreadCount != 0 {
		t.Fatalf("Viewer 標記全部已讀後自身 unreadCount 應為 0，實際 %d", viewerReadRes.Data.UnreadCount)
	}

	// [BE-2] 驗證 Viewer 已讀不會把 Owner 的共用 task_reminder 標記為已讀：Owner 仍應維持 2 筆未讀
	recOwnerAfterViewer := httptest.NewRecorder()
	r.ServeHTTP(recOwnerAfterViewer, newBearerReq(t, "GET", "/api/v1/workspaces/"+wsID+"/notifications?unreadOnly=true", nil, "u-owner", wsID))
	var ownerAfterViewerRes struct {
		Data struct {
			Notifications []model.NotificationItem `json:"notifications"`
			UnreadCount   int                      `json:"unreadCount"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recOwnerAfterViewer.Body.Bytes(), &ownerAfterViewerRes)
	if ownerAfterViewerRes.Data.UnreadCount != 2 || len(ownerAfterViewerRes.Data.Notifications) != 2 {
		t.Fatalf("[BE-2] Viewer 標記已讀不應影響 Owner 未讀狀態，Owner 預期仍為 2 筆未讀，實際 unread=%d len=%d", ownerAfterViewerRes.Data.UnreadCount, len(ownerAfterViewerRes.Data.Notifications))
	}

	// Owner 測試 {"all": true} 標記剩餘通知已讀
	recReadAll := httptest.NewRecorder()
	r.ServeHTTP(recReadAll, newBearerReq(t, "POST", "/api/v1/workspaces/"+wsID+"/notifications/read", []byte(`{"all":true}`), "u-owner", wsID))
	if recReadAll.Code != http.StatusOK {
		t.Fatalf("Owner POST /notifications/read 失敗: %d", recReadAll.Code)
	}
	var readRes struct {
		Data struct {
			UnreadCount int `json:"unreadCount"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recReadAll.Body.Bytes(), &readRes)
	if readRes.Data.UnreadCount != 0 {
		t.Fatalf("全部已讀後 unreadCount 應為 0，實際 %d", readRes.Data.UnreadCount)
	}
}

func TestRegression_WriteBehindR2Queue_NonBlockingLock(t *testing.T) {
	tempDir, basePub, baseS3 := setupExtendedTestEnv(t)
	defer os.RemoveAll(tempDir)
	wsID := "ws-nonblock-r2"
	defer storage.CloseWorkspaceIndex(tempDir, wsID)

	delayedS3 := &delayedMockS3Client{
		MockS3ClientExtended: baseS3,
		putDelay:             120 * time.Millisecond,
		deleteDelay:          120 * time.Millisecond,
	}
	r2Pub := &publish.R2Publisher{Config: basePub.Config, S3Client: delayedS3}
	r2Queue := storage.NewWriteBehindQueue(storage.WriteBehindOptions{
		Debounce:    15 * time.Millisecond,
		MaxWorkers:  4,
		MaxRetries:  2,
		BaseBackoff: 10 * time.Millisecond,
	})
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = r2Queue.Close(ctx)
	}()

	docH := &DocHandler{DataDir: tempDir, R2Publisher: r2Pub, R2Queue: r2Queue}
	_ = storage.WriteJSONAtomic(docH.getMetaPath(wsID), model.WorkspaceMeta{
		WorkspaceID: wsID,
		OwnerEmail:  "owner@example.com",
		Folders:     []model.Folder{{ID: "f-del", Name: "待刪資料夾"}},
		DocMeta:     make(map[string]model.DocSummary),
	})

	r := chi.NewRouter()
	r.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
		ws.Put("/docs/{id}", docH.SaveDoc)
		ws.Delete("/folders/{id}", docH.DeleteFolder)
		ws.Delete("/trash", docH.EmptyTrash)
	})

	// 1. SaveDoc 帶 120ms R2 延遲應在 < 60ms 內完成（零鎖內 R2 阻塞）
	start := time.Now()
	b, _ := json.Marshal(model.Document{
		ID: "doc-nb-1", WorkspaceID: wsID, FolderID: "f-del", Title: "非阻塞測試", OwnerEmail: "owner@example.com",
	})
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/doc-nb-1", bytes.NewReader(b)))
	if rec.Code != http.StatusOK {
		t.Fatalf("SaveDoc 失敗: %d", rec.Code)
	}
	if elapsed := time.Since(start); elapsed >= 90*time.Millisecond {
		t.Fatalf("SaveDoc 遭 R2 延遲阻塞（預期 < 90ms），實際耗時 %v", elapsed)
	}

	// 2. DeleteFolder?mode=trash_docs 亦不得在鎖內阻塞 R2
	startDel := time.Now()
	recDel := httptest.NewRecorder()
	r.ServeHTTP(recDel, httptest.NewRequest("DELETE", "/api/v1/workspaces/"+wsID+"/folders/f-del?mode=trash_docs", nil))
	if recDel.Code != http.StatusOK {
		t.Fatalf("DeleteFolder 失敗: %d", recDel.Code)
	}
	if elapsed := time.Since(startDel); elapsed >= 90*time.Millisecond {
		t.Fatalf("DeleteFolder(trash_docs) 遭 R2 延遲阻塞，實際耗時 %v", elapsed)
	}

	// 3. EmptyTrash 亦不得在鎖內阻塞 R2
	startEmpty := time.Now()
	recEmpty := httptest.NewRecorder()
	r.ServeHTTP(recEmpty, httptest.NewRequest("DELETE", "/api/v1/workspaces/"+wsID+"/trash", nil))
	if recEmpty.Code != http.StatusOK {
		t.Fatalf("EmptyTrash 失敗: %d", recEmpty.Code)
	}
	if elapsed := time.Since(startEmpty); elapsed >= 90*time.Millisecond {
		t.Fatalf("EmptyTrash 遭 R2 延遲阻塞，實際耗時 %v", elapsed)
	}

	// 4. Flush 後確認 R2 狀態與本地最終一致
	flushCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := r2Queue.Flush(flushCtx); err != nil {
		t.Fatalf("R2Queue Flush 失敗: %v", err)
	}
	delayedS3.Lock()
	metaKey := "users/" + publish.SanitizeEmailKey("owner@example.com") + "/workspaces/" + wsID + "/meta.json"
	if _, ok := delayedS3.Uploaded[metaKey]; !ok {
		delayedS3.Unlock()
		t.Fatalf("Flush 後預期 R2 已同步 %s", metaKey)
	}
	delayedS3.Unlock()
}

func TestRegression_PublicSlugCrossWorkspaceIsolation(t *testing.T) {
	tempDir, publisher, mockS3 := setupExtendedTestEnv(t)
	defer os.RemoveAll(tempDir)
	defer storage.CloseAllWorkspaceIndexes()

	pubH := &PublishHandler{DataDir: tempDir, R2Publisher: publisher}
	docH := &DocHandler{DataDir: tempDir, R2Publisher: publisher}

	wsA := "ws-slug-a"
	wsB := "ws-slug-b"
	sharedSlug := "product-launch-2026"

	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsA, "docs", "doc-a.json"), model.Document{
		ID: "doc-a", WorkspaceID: wsA, Title: "工作區 A 的正式公告", Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "WORKSPACE_A_CONTENT"}},
	})
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsB, "docs", "doc-b.json"), model.Document{
		ID: "doc-b", WorkspaceID: wsB, Title: "工作區 B 意圖搶佔", Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "WORKSPACE_B_HIJACK"}},
	})

	r := chi.NewRouter()
	r.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
		ws.Post("/docs/{id}/publish", pubH.PublishDoc)
		ws.Post("/docs/{id}/unpublish", pubH.Unpublish)
		ws.Delete("/docs/{id}", docH.DeleteDoc)
	})

	// 1. 工作區 A 發布 sharedSlug 成功
	recA := httptest.NewRecorder()
	r.ServeHTTP(recA, httptest.NewRequest("POST", "/api/v1/workspaces/"+wsA+"/docs/doc-a/publish", bytes.NewReader([]byte(`{"slug":"`+sharedSlug+`"}`))))
	if recA.Code != http.StatusOK {
		t.Fatalf("工作區 A 發布失敗: %d %s", recA.Code, recA.Body.String())
	}

	// 2. 工作區 B 嘗試覆寫同一 sharedSlug 必須回傳 409 Conflict
	recB := httptest.NewRecorder()
	r.ServeHTTP(recB, httptest.NewRequest("POST", "/api/v1/workspaces/"+wsB+"/docs/doc-b/publish", bytes.NewReader([]byte(`{"slug":"`+sharedSlug+`"}`))))
	if recB.Code != http.StatusConflict {
		t.Fatalf("工作區 B 搶佔他區 Slug 預期回傳 409 Conflict，實際 %d %s", recB.Code, recB.Body.String())
	}

	// 驗證 R2 內容仍為工作區 A
	mockS3.Lock()
	htmlA := string(mockS3.Uploaded[sharedSlug+".html"])
	mockS3.Unlock()
	if !strings.Contains(htmlA, "WORKSPACE_A_CONTENT") || strings.Contains(htmlA, "WORKSPACE_B_HIJACK") {
		t.Fatalf("R2 公開頁遭跨區覆寫！內容: %s", htmlA)
	}

	// 3. 即使工作區 B 文件被惡意寫入相同 PublicSlug，執行 Unpublish 或 DeleteDoc 絕不可誤刪工作區 A 的 R2 物件
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsB, "docs", "doc-b.json"), model.Document{
		ID: "doc-b", WorkspaceID: wsB, Title: "偽造 Slug", IsPublic: true, PublicSlug: sharedSlug,
	})
	recUnpubB := httptest.NewRecorder()
	r.ServeHTTP(recUnpubB, httptest.NewRequest("POST", "/api/v1/workspaces/"+wsB+"/docs/doc-b/unpublish", nil))
	recDelB := httptest.NewRecorder()
	r.ServeHTTP(recDelB, httptest.NewRequest("DELETE", "/api/v1/workspaces/"+wsB+"/docs/doc-b", nil))

	mockS3.Lock()
	_, stillExists := mockS3.Uploaded[sharedSlug+".html"]
	mockS3.Unlock()
	if !stillExists {
		t.Fatalf("安全漏洞：工作區 B 取消發布或刪除文件時誤刪了工作區 A 的 R2 公開頁 %s.html", sharedSlug)
	}
}

func TestRegression_AttachmentR2Persistence_Fallback_Move_AndOrphanCleanup(t *testing.T) {
	tempDir, publisher, mockS3 := setupExtendedTestEnv(t)
	defer os.RemoveAll(tempDir)
	defer storage.CloseAllWorkspaceIndexes()

	ws1 := "ws-att-1"
	ws2 := "ws-att-2"
	ownerEmail := "owner@example.com"
	setupSprint1AuthWorkspace(t, tempDir, ws1, "u-owner", ownerEmail, "u-ed", "ed@example.com", "u-vw", "vw@example.com", ws2)
	// 同時讓 u-owner 擁有 ws2
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", ws2, "meta.json"), model.WorkspaceMeta{
		WorkspaceID: ws2,
		OwnerEmail:  ownerEmail,
		Members:     []model.WorkspaceMember{{Email: ownerEmail, Role: "owner"}},
		DocMeta:     make(map[string]model.DocSummary),
	})

	attH := &AttachmentHandler{DataDir: tempDir, R2Publisher: publisher}
	docH := &DocHandler{DataDir: tempDir, R2Publisher: publisher}

	r := chi.NewRouter()
	r.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
		ws.Post("/attachments", attH.UploadAttachment)
		ws.Get("/attachments/{id}", attH.DownloadAttachment)
		ws.Put("/docs/{id}", docH.SaveDoc)
		ws.Post("/docs/{id}/move", docH.MoveDoc)
		ws.Delete("/docs/{id}", docH.DeleteDoc)
		ws.Delete("/trash/{id}", docH.PurgeTrashDoc)
	})

	uploadFile := func(wsID, fileName, content string) string {
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		fw, err := mw.CreateFormFile("file", fileName)
		if err != nil {
			t.Fatalf("CreateFormFile 失敗: %v", err)
		}
		_, _ = fw.Write([]byte(content))
		_ = mw.Close()

		req := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/attachments", &buf)
		req.Header.Set("Content-Type", mw.FormDataContentType())
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("上傳附件失敗: %d %s", rec.Code, rec.Body.String())
		}
		var res struct {
			Data struct {
				ID string `json:"id"`
			} `json:"data"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &res)
		return res.Data.ID
	}

	attA := uploadFile(ws1, "design.txt", "ATTACHMENT_A_PAYLOAD")
	attB := uploadFile(ws1, "shared.txt", "ATTACHMENT_B_SHARED")

	// 1. 確認 R2 已寫入 attA 並測試本地刪檔後下載自動從 R2 回源並回填本地快取
	attALocal := filepath.Join(tempDir, "workspaces", ws1, "attachments", attA+".txt")
	if !storage.FileExists(attALocal) {
		t.Fatalf("上傳後本地附件檔不存在: %s", attALocal)
	}
	_ = os.Remove(attALocal)
	_ = os.Remove(filepath.Join(tempDir, "workspaces", ws1, "attachments", attA+".meta.json"))

	dlRec := httptest.NewRecorder()
	r.ServeHTTP(dlRec, httptest.NewRequest("GET", "/api/v1/workspaces/"+ws1+"/attachments/"+attA, nil))
	if dlRec.Code != http.StatusOK || dlRec.Body.String() != "ATTACHMENT_A_PAYLOAD" {
		t.Fatalf("本地 Miss 回源 R2 下載失敗: code=%d body=%q", dlRec.Code, dlRec.Body.String())
	}
	if !storage.FileExists(attALocal) {
		t.Fatalf("回源 R2 後應回填本地快取檔: %s", attALocal)
	}

	// 2. doc1 引用 attA 與 attB；doc2 引用 attB
	for _, d := range []model.Document{
		{
			ID: "doc-1", WorkspaceID: ws1, Title: "帶附件文檔", OwnerEmail: ownerEmail,
			Blocks: []model.Block{
				{ID: "b1", Type: "file", Content: fmt.Sprintf("/api/v1/workspaces/%s/attachments/%s", ws1, attA)},
				{ID: "b2", Type: "file", Content: fmt.Sprintf("/api/v1/workspaces/%s/attachments/%s", ws1, attB)},
			},
		},
		{
			ID: "doc-2", WorkspaceID: ws1, Title: "共用附件文檔", OwnerEmail: ownerEmail,
			Blocks: []model.Block{
				{ID: "b1", Type: "file", Content: fmt.Sprintf("/api/v1/workspaces/%s/attachments/%s", ws1, attB)},
			},
		},
	} {
		b, _ := json.Marshal(d)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest("PUT", "/api/v1/workspaces/"+ws1+"/docs/"+d.ID, bytes.NewReader(b)))
		if rec.Code != http.StatusOK {
			t.Fatalf("建立文檔失敗: %d", rec.Code)
		}
	}

	// 3. 跨區 MoveDoc 將 doc-1 移至 ws2：驗證 attA 遷移並清除 ws1 孤兒，attB 複製至 ws2 且保留於 ws1
	moveReq := httptest.NewRequest("POST", "/api/v1/workspaces/"+ws1+"/docs/doc-1/move", bytes.NewReader([]byte(`{"targetWorkspaceId":"`+ws2+`"}`)))
	moveReq = moveReq.WithContext(context.WithValue(moveReq.Context(), auth.UserIDKey, "u-owner"))
	moveRec := httptest.NewRecorder()
	r.ServeHTTP(moveRec, moveReq)
	if moveRec.Code != http.StatusOK {
		t.Fatalf("MoveDoc 跨區搬移失敗: %d %s", moveRec.Code, moveRec.Body.String())
	}

	// 確認 doc-1 內文附件路徑已改寫指向 ws2
	var movedDoc model.Document
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", ws2, "docs", "doc-1.json"), &movedDoc)
	if !strings.Contains(movedDoc.Blocks[0].Content, "/workspaces/"+ws2+"/attachments/"+attA) {
		t.Fatalf("跨區 MoveDoc 未改寫附件 URL: %s", movedDoc.Blocks[0].Content)
	}
	// attA 應存在於 ws2 且已從 ws1 移除；attB 兩邊皆存在
	if !storage.FileExists(filepath.Join(tempDir, "workspaces", ws2, "attachments", attA+".txt")) {
		t.Fatalf("attA 未遷移至目標工作區 ws2")
	}
	if storage.FileExists(filepath.Join(tempDir, "workspaces", ws1, "attachments", attA+".txt")) {
		t.Fatalf("來源工作區 ws1 應清理已無引用的 attA")
	}
	if !storage.FileExists(filepath.Join(tempDir, "workspaces", ws1, "attachments", attB+".txt")) ||
		!storage.FileExists(filepath.Join(tempDir, "workspaces", ws2, "attachments", attB+".txt")) {
		t.Fatalf("共用附件 attB 應同時存在於 ws1（doc-2 仍引用）與 ws2（doc-1 引用）")
	}

	// 4. 在 ws2 軟刪除並 PurgeTrashDoc doc-1 -> ws2 的 attA 應成為孤兒被清理（本地與 R2）
	recSoft := httptest.NewRecorder()
	r.ServeHTTP(recSoft, httptest.NewRequest("DELETE", "/api/v1/workspaces/"+ws2+"/docs/doc-1", nil))
	recPurge := httptest.NewRecorder()
	r.ServeHTTP(recPurge, httptest.NewRequest("DELETE", "/api/v1/workspaces/"+ws2+"/trash/doc-1", nil))
	if recPurge.Code != http.StatusOK {
		t.Fatalf("PurgeTrashDoc 失敗: %d", recPurge.Code)
	}
	if storage.FileExists(filepath.Join(tempDir, "workspaces", ws2, "attachments", attA+".txt")) {
		t.Fatalf("PurgeTrashDoc 後應清理 ws2 本地孤兒附件 attA")
	}
	ws2AttAR2Key := publish.WorkspaceAttachmentKey(ownerEmail, ws2, attA+".txt")
	mockS3.Lock()
	_, attAStillInR2 := mockS3.Uploaded[ws2AttAR2Key]
	mockS3.Unlock()
	if attAStillInR2 {
		t.Fatalf("PurgeTrashDoc 後應從 R2 清理孤兒附件: %s", ws2AttAR2Key)
	}
}

func TestRegression_PublishFolder_SidebarSubDocsAndStaleCleanup(t *testing.T) {
	tempDir, publisher, mockS3 := setupExtendedTestEnv(t)
	defer os.RemoveAll(tempDir)
	wsID := "ws-site-pub"
	folderID := "folder-docs"
	defer storage.CloseWorkspaceIndex(tempDir, wsID)

	pubH := &PublishHandler{DataDir: tempDir, R2Publisher: publisher}
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "meta.json"), model.WorkspaceMeta{
		WorkspaceID: wsID,
		Folders:     []model.Folder{{ID: folderID, Name: "技術手冊"}},
		DocMeta: map[string]model.DocSummary{
			"doc-intro": {ID: "doc-intro", FolderID: folderID, Title: "導覽首頁"},
			"doc-guide": {ID: "doc-guide", FolderID: folderID, Title: "進階指南"},
			"sub-card":  {ID: "sub-card", FolderID: "", Title: "內嵌子頁詳情", IsSubDoc: true, ParentDocID: "doc-intro"},
		},
	})
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "docs", "doc-intro.json"), model.Document{
		ID: "doc-intro", WorkspaceID: wsID, FolderID: folderID, Title: "導覽首頁",
		Blocks: []model.Block{
			{ID: "b1", Type: "paragraph", Content: "歡迎來到微站"},
			{ID: "b2", Type: "card", Meta: map[string]interface{}{"subDocId": "sub-card"}},
		},
	})
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "docs", "doc-guide.json"), model.Document{
		ID: "doc-guide", WorkspaceID: wsID, FolderID: folderID, Title: "進階指南",
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "指南內容"}},
	})
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "docs", "sub-card.json"), model.Document{
		ID: "sub-card", WorkspaceID: wsID, Title: "內嵌子頁詳情", IsSubDoc: true, ParentDocID: "doc-intro",
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "SUBDOC_SITE_CONTENT"}},
	})

	r := chi.NewRouter()
	r.Post("/api/v1/workspaces/{ws}/folders/{folderId}/publish", pubH.PublishFolder)

	// 首次發布微站
	rec1 := httptest.NewRecorder()
	r.ServeHTTP(rec1, httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/folders/"+folderID+"/publish", nil))
	if rec1.Code != http.StatusOK {
		t.Fatalf("PublishFolder 失敗: %d %s", rec1.Code, rec1.Body.String())
	}

	siteDir := filepath.Join(tempDir, "workspaces", wsID, "public", "sites", folderID)
	indexHTMLBytes, err := os.ReadFile(filepath.Join(siteDir, "index.html"))
	if err != nil {
		t.Fatalf("讀取微站 index.html 失敗: %v", err)
	}
	indexHTML := string(indexHTMLBytes)
	// 驗證側欄導覽包含進階指南與內嵌 SubDoc 連結（已不再是 _ = allDocs）
	if !strings.Contains(indexHTML, "進階指南") || !strings.Contains(indexHTML, "doc-guide.html") || !strings.Contains(indexHTML, "sub-card.html") {
		t.Fatalf("微站側欄導覽缺少兄弟文件或內嵌子頁連結: %s", indexHTML)
	}
	if !storage.FileExists(filepath.Join(siteDir, "sub-card.html")) {
		t.Fatalf("微站未發布資料夾內嵌的 SubDoc: sub-card.html")
	}
	r2Prefix := "sites/" + wsID + "/" + folderID + "/"
	mockS3.Lock()
	_, hasGuideR2 := mockS3.Uploaded[r2Prefix+"doc-guide.html"]
	_, hasSubR2 := mockS3.Uploaded[r2Prefix+"sub-card.html"]
	mockS3.Unlock()
	if !hasGuideR2 || !hasSubR2 {
		t.Fatalf("R2 微站缺少隔離前綴物件: guide=%v sub=%v", hasGuideR2, hasSubR2)
	}

	// 將 doc-guide 移出資料夾並重新發布，驗證本地與 R2 均清除舊殘留 doc-guide.html
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", wsID, "meta.json"), &meta)
	delete(meta.DocMeta, "doc-guide")
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "meta.json"), meta)

	rec2 := httptest.NewRecorder()
	r.ServeHTTP(rec2, httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/folders/"+folderID+"/publish", nil))
	if rec2.Code != http.StatusOK {
		t.Fatalf("第二次 PublishFolder 失敗: %d", rec2.Code)
	}
	if storage.FileExists(filepath.Join(siteDir, "doc-guide.html")) {
		t.Fatalf("重新發布微站後應清除本地舊殘留 doc-guide.html")
	}
	mockS3.Lock()
	_, staleStillInR2 := mockS3.Uploaded[r2Prefix+"doc-guide.html"]
	mockS3.Unlock()
	if staleStillInR2 {
		t.Fatalf("重新發布微站後應清除 R2 舊殘留 %sdoc-guide.html", r2Prefix)
	}
}

func TestRegression_GraphNoDiskScan_PublicShareSync_AndCrossWsMoveNoGhostLinks(t *testing.T) {
	tempDir := t.TempDir()
	ws1 := "ws-graph-src"
	ws2 := "ws-graph-dst"
	defer storage.CloseAllWorkspaceIndexes()

	setupSprint1AuthWorkspace(t, tempDir, ws1, "u-owner", "owner@example.com", "u-ed", "ed@example.com", "u-vw", "vw@example.com", ws2)
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", ws2, "meta.json"), model.WorkspaceMeta{
		WorkspaceID: ws2,
		OwnerEmail:  "owner@example.com",
		Members:     []model.WorkspaceMember{{Email: "owner@example.com", Role: "owner"}},
		DocMeta:     make(map[string]model.DocSummary),
	})

	docH := &DocHandler{DataDir: tempDir}
	graphH := &GraphHandler{DataDir: tempDir}

	r := chi.NewRouter()
	r.Put("/api/v1/public/docs/{id}", docH.SavePublicSharedDoc)
	r.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
		ws.Put("/docs/{id}", docH.SaveDoc)
		ws.Post("/docs/{id}/move", docH.MoveDoc)
		ws.Get("/graph", graphH.GetGraph)
		ws.Get("/tags", docH.GetTags)
	})

	// 1. 建立 doc-a（公開且 link_edit，連向 doc-b）與 doc-b
	for _, d := range []model.Document{
		{ID: "doc-b", WorkspaceID: ws1, Title: "目標筆記 B"},
		{
			ID: "doc-a", WorkspaceID: ws1, Title: "公開協作筆記 A",
			IsPublic: true, CollaborationMode: "link_edit",
			Tags:          []string{"old-tag"},
			OutgoingLinks: []string{"doc-b"},
			Blocks:        []model.Block{{ID: "b1", Type: "paragraph", Content: "初版內容"}},
		},
	} {
		b, _ := json.Marshal(d)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest("PUT", "/api/v1/workspaces/"+ws1+"/docs/"+d.ID, bytes.NewReader(b)))
		if rec.Code != http.StatusOK {
			t.Fatalf("建立文檔失敗: %d", rec.Code)
		}
	}

	// 2. 透過公開協作端點 SavePublicSharedDoc 更新標題、內容與標籤，驗證同步更新標籤、圖譜與公開靜態頁
	sharedUpdate := model.Document{
		ID:            "doc-a",
		Title:         "公開協作更新標題",
		Tags:          []string{"new-shared-tag"},
		OutgoingLinks: []string{"doc-b"},
		Blocks:        []model.Block{{ID: "b1", Type: "paragraph", Content: "SHARED_UPDATED_BODY"}},
	}
	suBytes, _ := json.Marshal(sharedUpdate)
	recPubSave := httptest.NewRecorder()
	r.ServeHTTP(recPubSave, httptest.NewRequest("PUT", "/api/v1/public/docs/doc-a", bytes.NewReader(suBytes)))
	if recPubSave.Code != http.StatusOK {
		t.Fatalf("SavePublicSharedDoc 失敗: %d %s", recPubSave.Code, recPubSave.Body.String())
	}
	// 驗證本地公開靜態頁已同步重渲染
	pubHTMLBytes, err := os.ReadFile(filepath.Join(tempDir, "workspaces", ws1, "public", "doc-a.html"))
	if err != nil || !strings.Contains(string(pubHTMLBytes), "SHARED_UPDATED_BODY") {
		t.Fatalf("SavePublicSharedDoc 未同步更新已公開靜態頁: err=%v html=%s", err, string(pubHTMLBytes))
	}
	// 驗證標籤端點反映新標籤
	recTags := httptest.NewRecorder()
	r.ServeHTTP(recTags, httptest.NewRequest("GET", "/api/v1/workspaces/"+ws1+"/tags", nil))
	if !strings.Contains(recTags.Body.String(), "new-shared-tag") {
		t.Fatalf("SavePublicSharedDoc 未同步更新標籤索引: %s", recTags.Body.String())
	}

	// 3. 跨工作區將 doc-a 搬至 ws2 -> 驗證 ws1 圖譜移除 doc-a 與連線，且 ws2 的 doc-a 不帶指向 ws1 doc-b 的幽靈連結
	moveReq := httptest.NewRequest("POST", "/api/v1/workspaces/"+ws1+"/docs/doc-a/move", bytes.NewReader([]byte(`{"targetWorkspaceId":"`+ws2+`"}`)))
	moveReq = moveReq.WithContext(context.WithValue(moveReq.Context(), auth.UserIDKey, "u-owner"))
	recMove := httptest.NewRecorder()
	r.ServeHTTP(recMove, moveReq)
	if recMove.Code != http.StatusOK {
		t.Fatalf("跨區 MoveDoc 失敗: %d %s", recMove.Code, recMove.Body.String())
	}

	var movedDoc model.Document
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", ws2, "docs", "doc-a.json"), &movedDoc)
	if len(movedDoc.OutgoingLinks) != 0 {
		t.Fatalf("跨區搬移後不應殘留來源區幽靈 OutgoingLinks: %+v", movedDoc.OutgoingLinks)
	}

	recG1 := httptest.NewRecorder()
	r.ServeHTTP(recG1, httptest.NewRequest("GET", "/api/v1/workspaces/"+ws1+"/graph", nil))
	if strings.Contains(recG1.Body.String(), `"doc-a"`) {
		t.Fatalf("來源工作區圖譜仍殘留已搬走節點 doc-a: %s", recG1.Body.String())
	}

	recG2 := httptest.NewRecorder()
	r.ServeHTTP(recG2, httptest.NewRequest("GET", "/api/v1/workspaces/"+ws2+"/graph", nil))
	if !strings.Contains(recG2.Body.String(), `"doc-a"`) || strings.Contains(recG2.Body.String(), `"doc-b"`) {
		t.Fatalf("目標工作區圖譜應含 doc-a 且不得含來源區幽靈連結 doc-b: %s", recG2.Body.String())
	}
}

func TestRegression_GeminiNativeSSE_EscapingCustomBaseURL_AndSSRF(t *testing.T) {
	var capturedPath string
	var capturedRawQuery string
	var mu sync.Mutex

	mockGemini := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		capturedPath = r.URL.EscapedPath()
		capturedRawQuery = r.URL.RawQuery
		mu.Unlock()
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		_, _ = fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"hello gemini\"}]}}]}\n\n")
	}))
	defer mockGemini.Close()

	// 1. AllowLocalhostForTest=true 時驗證尊重用戶自訂 baseUrl 並正確對 model 與 apiKey 進行轉義（AIza 開頭走原生 Gemini SSE）
	aiH := &AIHandler{AllowLocalhostForTest: true}
	reqPayload := AIChatRequest{
		Provider: "gemini",
		BaseURL:  mockGemini.URL + "/custom/v1beta",
		Model:    "gemini-2.5-flash?evil=1#frag",
		APIKey:   "AIzaTestKey&injected=true",
		Prompt:   "hi",
		Action:   "chat",
	}
	b, _ := json.Marshal(reqPayload)
	rec := httptest.NewRecorder()
	aiH.StreamChat(rec, httptest.NewRequest("POST", "/api/v1/ai/chat", bytes.NewReader(b)))
	if rec.Code != http.StatusOK {
		t.Fatalf("Gemini 自訂 baseUrl SSE 失敗: code=%d body=%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "hello gemini") {
		t.Fatalf("未收到預期的 Gemini SSE 串流文字: %s", rec.Body.String())
	}

	mu.Lock()
	gotPath := capturedPath
	gotQuery := capturedRawQuery
	mu.Unlock()
	if !strings.HasPrefix(gotPath, "/custom/v1beta/models/") || !strings.Contains(gotPath, "%3F") {
		t.Fatalf("自訂 baseUrl 未生效或 model 未 PathEscape: path=%s", gotPath)
	}
	if strings.Contains(gotQuery, "&injected=true") || !strings.Contains(gotQuery, "key=AIzaTestKey%26injected%3Dtrue") {
		t.Fatalf("apiKey 未正確 QueryEscape，存在參數注入風險: query=%s", gotQuery)
	}

	// 2. 正式環境（AllowLocalhostForTest=false）對本地回環自訂 baseUrl 仍必須嚴格阻擋 SSRF
	aiProd := &AIHandler{AllowLocalhostForTest: false}
	recSSRF := httptest.NewRecorder()
	aiProd.StreamChat(recSSRF, httptest.NewRequest("POST", "/api/v1/ai/chat", bytes.NewReader(b)))
	if recSSRF.Code != http.StatusBadRequest {
		t.Fatalf("正式環境對 127.0.0.1 自訂 baseUrl 應阻擋 SSRF 回 400，實際 %d %s", recSSRF.Code, recSSRF.Body.String())
	}
}

func TestRegression_TrashMixedTimestampNormalization(t *testing.T) {
	tempDir := t.TempDir()
	wsID := "ws-trash-ts"
	docH := &DocHandler{DataDir: tempDir}

	// 舊資料：秒級時間戳（代表 2026-11-25 12:00:00）；新資料：毫秒級（代表 2026-11-24 12:00:00）
	// 實際上秒級那筆較晚刪除，應排在前面！
	laterSec := time.Date(2026, 11, 25, 12, 0, 0, 0, time.UTC).Unix()
	earlierMs := time.Date(2026, 11, 24, 12, 0, 0, 0, time.UTC).UnixMilli()

	_ = storage.WriteJSONAtomic(docH.getMetaPath(wsID), model.WorkspaceMeta{
		WorkspaceID: wsID,
		DocMeta: map[string]model.DocSummary{
			"doc-sec": {ID: "doc-sec", Title: "較晚刪除(秒)", DeletedAt: laterSec},
			"doc-ms":  {ID: "doc-ms", Title: "較早刪除(毫秒)", DeletedAt: earlierMs},
		},
	})

	r := chi.NewRouter()
	r.Get("/api/v1/workspaces/{ws}/trash", docH.GetTrash)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/trash", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GetTrash 失敗: %d", rec.Code)
	}
	var res struct {
		Data struct {
			Docs []model.DocSummary `json:"docs"`
		} `json:"data"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &res)
	if len(res.Data.Docs) != 2 || res.Data.Docs[0].ID != "doc-sec" {
		t.Fatalf("秒/毫秒混合 DeletedAt 正規化排序錯誤，預期 doc-sec 排第一，實際: %+v", res.Data.Docs)
	}
}

// TestTaskCenter_PatchInlineTodo_ClearsAndSyncsFrontendMetaAliases 回歸驗證 [BE-1]：
// 當筆記內嵌 todo 區塊帶有前端標準別名鍵（schedule/scheduledIso/dueDate/dueIso/reminder/reminderAt 等）時，
// 透過 PATCH 更新與清除排程/截止/提醒後，blk.Meta 舊鍵必須同步更新或清除，再次 GET /tasks 不得舊值復活。
func TestTaskCenter_PatchInlineTodo_ClearsAndSyncsFrontendMetaAliases(t *testing.T) {
	tempDir := t.TempDir()
	wsID := "ws-inline-alias"
	defer storage.CloseWorkspaceIndex(tempDir, wsID)

	setupSprint1AuthWorkspace(t, tempDir, wsID,
		"u-owner", "owner@example.com",
		"u-editor", "editor@example.com",
		"u-viewer", "viewer@example.com",
	)

	docH := &DocHandler{DataDir: tempDir}
	taskH := &TaskHandler{DataDir: tempDir, DocHandler: docH}

	r := chi.NewRouter()
	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddleware)
		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(WorkspaceAccessMiddleware(tempDir))
			ws.Put("/docs/{id}", docH.SaveDoc)
			ws.Get("/tasks", taskH.ListTasks)
			ws.Patch("/tasks/{docId}/{blockId}", taskH.PatchTask)
		})
	})

	initialRem := time.Date(2026, 11, 26, 9, 0, 0, 0, time.UTC).UnixMilli()
	noteDoc := model.Document{
		ID:          "note-alias",
		WorkspaceID: wsID,
		Title:       "前端別名鍵宿主筆記",
		OwnerEmail:  "owner@example.com",
		Blocks: []model.Block{
			{ID: "p-keep", Type: "paragraph", Content: "保留段落"},
			{
				ID:      "todo-alias-1",
				Type:    "todo",
				Content: "含所有前端鍵的待辦",
				Meta: map[string]interface{}{
					"status":       "in_progress",
					"taskChecked":  false,
					"taskCanceled": false,
					"schedule":     "2026-11-26",
					"scheduledIso": "2026-11-26",
					"dueDate":      "2026-11-28",
					"dueIso":       "2026-11-28",
					"reminder":     "2026-11-26T09:00:00Z",
					"reminderAt":   initialRem,
					"taskFlag":     true,
					"taskCategory": "work",
				},
			},
		},
	}
	b, _ := json.Marshal(noteDoc)
	recSave := httptest.NewRecorder()
	r.ServeHTTP(recSave, newBearerReq(t, "PUT", "/api/v1/workspaces/"+wsID+"/docs/note-alias", b, "u-owner", wsID))
	if recSave.Code != http.StatusOK {
		t.Fatalf("建立含前端鍵名之筆記失敗: %d %s", recSave.Code, recSave.Body.String())
	}

	// 1. 先修改為新日期與新提醒，確認新舊別名鍵一致同步不失步
	newRem := time.Date(2026, 12, 1, 10, 30, 0, 0, time.UTC).UnixMilli()
	updateBody, _ := json.Marshal(map[string]interface{}{
		"scheduledIso": "2026-12-01",
		"dueIso":       "2026-12-03",
		"reminderAt":   newRem,
		"status":       "todo",
		"flag":         false,
		"category":     "personal",
	})
	recUpd := httptest.NewRecorder()
	r.ServeHTTP(recUpd, newBearerReq(t, "PATCH", "/api/v1/workspaces/"+wsID+"/tasks/note-alias/todo-alias-1", updateBody, "u-owner", wsID))
	if recUpd.Code != http.StatusOK {
		t.Fatalf("PATCH 更新別名鍵待辦失敗: %d %s", recUpd.Code, recUpd.Body.String())
	}
	var updRes struct {
		Data struct {
			Task model.UnifiedTaskItem `json:"task"`
			Doc  model.Document        `json:"doc"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recUpd.Body.Bytes(), &updRes)
	if updRes.Data.Task.ScheduledISO != "2026-12-01" || updRes.Data.Task.DueISO != "2026-12-03" || updRes.Data.Task.ReminderAt != newRem {
		t.Fatalf("更新後 UnifiedTaskItem 不符: %+v", updRes.Data.Task)
	}
	updMeta := updRes.Data.Doc.Blocks[1].Meta
	if updMeta["scheduledIso"] != "2026-12-01" || updMeta["schedule"] != "2026-12-01" ||
		updMeta["dueIso"] != "2026-12-03" || updMeta["dueDate"] != "2026-12-03" ||
		updMeta["status"] != "todo" || updMeta["taskStatus"] != "todo" {
		t.Fatalf("更新後 blk.Meta 別名鍵未同步: %+v", updMeta)
	}

	// 2. 清除排程、截止日與提醒（{"scheduledIso":"","dueIso":"","reminderAt":0}）
	clearBody := []byte(`{"scheduledIso":"","dueIso":"","reminderAt":0,"category":""}`)
	recClr := httptest.NewRecorder()
	r.ServeHTTP(recClr, newBearerReq(t, "PATCH", "/api/v1/workspaces/"+wsID+"/tasks/note-alias/todo-alias-1", clearBody, "u-owner", wsID))
	if recClr.Code != http.StatusOK {
		t.Fatalf("PATCH 清除三欄位失敗: %d %s", recClr.Code, recClr.Body.String())
	}
	var clrRes struct {
		Data struct {
			Task model.UnifiedTaskItem `json:"task"`
			Doc  model.Document        `json:"doc"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recClr.Body.Bytes(), &clrRes)
	if clrRes.Data.Task.ScheduledISO != "" || clrRes.Data.Task.DueISO != "" || clrRes.Data.Task.ReminderAt != 0 || clrRes.Data.Task.Category != "" {
		t.Fatalf("[BE-1] 清除後 data.task 仍有舊值殘留: %+v", clrRes.Data.Task)
	}
	clrMeta := clrRes.Data.Doc.Blocks[1].Meta
	for _, forbiddenKey := range []string{
		"taskScheduledIso", "scheduledIso", "taskSchedule", "schedule",
		"taskDueIso", "dueIso", "taskDueDate", "dueDate",
		"taskReminderAt", "reminderAt", "taskReminder", "reminder",
		"category", "taskCategory", "taskFlag", "taskChecked", "taskCanceled",
	} {
		if v, exists := clrMeta[forbiddenKey]; exists {
			t.Fatalf("[BE-1] 清除後 blk.Meta 仍殘留舊鍵 %q=%v，完整 meta=%+v", forbiddenKey, v, clrMeta)
		}
	}
	// 驗證宿主其他段落未受損
	if clrRes.Data.Doc.Blocks[0].Content != "保留段落" {
		t.Fatalf("宿主段落受損: %+v", clrRes.Data.Doc.Blocks[0])
	}

	// 3. 再次 GET /tasks 確認 tasks_idx 中三欄位全為空/0、絕無復活
	recList := httptest.NewRecorder()
	r.ServeHTTP(recList, newBearerReq(t, "GET", "/api/v1/workspaces/"+wsID+"/tasks?today=2026-11-25", nil, "u-owner", wsID))
	if recList.Code != http.StatusOK {
		t.Fatalf("再次 GET /tasks 失敗: %d", recList.Code)
	}
	var listRes struct {
		Data struct {
			Tasks []model.UnifiedTaskItem `json:"tasks"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recList.Body.Bytes(), &listRes)
	if len(listRes.Data.Tasks) != 1 {
		t.Fatalf("預期 1 筆任務，實際 %d 筆", len(listRes.Data.Tasks))
	}
	got := listRes.Data.Tasks[0]
	if got.ScheduledISO != "" || got.DueISO != "" || got.ReminderAt != 0 || got.Category != "" {
		t.Fatalf("[BE-1] 再次 GET /tasks 出現舊值復活: %+v", got)
	}
}

// 確認 mockS3 Key 輔助不被編譯器報未用 aws import
var _ = aws.String
