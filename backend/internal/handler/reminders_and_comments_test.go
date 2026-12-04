package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

func TestNotificationCenter_CommentsSyncReplyDelete_AndRemindersCRUD(t *testing.T) {
	tempDir := t.TempDir()
	wsID := "ws-notif-center"
	defer storage.CloseWorkspaceIndex(tempDir, wsID)

	setupSprint1AuthWorkspace(t, tempDir, wsID,
		"u-owner", "owner@example.com",
		"u-editor", "editor@example.com",
		"u-viewer", "viewer@example.com",
	)

	fixedNow := time.Date(2026, 12, 4, 16, 0, 0, 0, time.UTC)
	docH := &DocHandler{DataDir: tempDir}
	taskH := &TaskHandler{
		DataDir:    tempDir,
		DocHandler: docH,
		NowFunc:    func() time.Time { return fixedNow },
	}

	r := chi.NewRouter()
	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddleware)
		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(WorkspaceAccessMiddleware(tempDir))
			ws.Get("/docs/{id}", docH.GetDoc)
			ws.Put("/docs/{id}", docH.SaveDoc)
			ws.Get("/notifications", taskH.ListNotifications)
			ws.Post("/notifications/read", taskH.MarkNotificationsRead)
			ws.Delete("/notifications/{id}", taskH.DeleteNotification)
			ws.Post("/comments", taskH.CreateComment)
			ws.Get("/reminders", taskH.ListReminders)
			ws.Post("/reminders", taskH.CreateReminder)
			ws.Patch("/reminders/{id}", taskH.PatchReminder)
			ws.Delete("/reminders/{id}", taskH.DeleteReminder)
		})
	})

	// 1. 模擬既有歷史文件已存在於磁碟（帶有一筆連結卡片評論「耘子：你好」），驗證 ListNotifications 自動回填
	legacyDoc := model.Document{
		ID:          "doc-legacy-cmt",
		WorkspaceID: wsID,
		Title:       "自然語言查詢",
		OwnerEmail:  "owner@example.com",
		CreatedAt:   fixedNow.Add(-time.Hour).UnixMilli(),
		UpdatedAt:   fixedNow.Add(-time.Minute).UnixMilli(),
		Blocks: []model.Block{
			{
				ID:      "blk-link-1",
				Type:    "link",
				Content: "https://myaccount.google.com/details",
				Meta: map[string]interface{}{
					"url":       "https://myaccount.google.com/details",
					"linkTitle": "myaccount.google.com — details",
					"comments": []interface{}{
						map[string]interface{}{
							"id":        "cmt-legacy-1",
							"quote":     "myaccount.google.com — details",
							"content":   "你好",
							"author":    "耘子",
							"createdAt": fixedNow.Add(-30 * time.Minute).UnixMilli(),
						},
					},
				},
			},
		},
	}
	if err := storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "docs", legacyDoc.ID+".json"), legacyDoc); err != nil {
		t.Fatalf("寫入歷史文件失敗: %v", err)
	}
	// 更新 meta.json 讓 doc-legacy-cmt 可見
	metaPath := filepath.Join(tempDir, "workspaces", wsID, "meta.json")
	var wsMeta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &wsMeta)
	if wsMeta.DocMeta == nil {
		wsMeta.DocMeta = map[string]model.DocSummary{}
	}
	wsMeta.DocMeta[legacyDoc.ID] = model.DocSummary{
		ID:         legacyDoc.ID,
		Title:      legacyDoc.Title,
		OwnerEmail: legacyDoc.OwnerEmail,
		UpdatedAt:  legacyDoc.UpdatedAt,
	}
	_ = storage.WriteJSONAtomic(metaPath, wsMeta)

	// Owner 查詢通知，應自動回填歷史評論 cmt-legacy-1
	recNotif := httptest.NewRecorder()
	r.ServeHTTP(recNotif, newBearerReq(t, "GET", "/api/v1/workspaces/"+wsID+"/notifications", nil, "u-owner", wsID))
	if recNotif.Code != http.StatusOK {
		t.Fatalf("GET /notifications 失敗: %d %s", recNotif.Code, recNotif.Body.String())
	}
	var notifRes struct {
		Data struct {
			Notifications []model.NotificationItem `json:"notifications"`
			UnreadCount   int                      `json:"unreadCount"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recNotif.Body.Bytes(), &notifRes)
	if len(notifRes.Data.Notifications) != 1 || notifRes.Data.UnreadCount != 1 {
		t.Fatalf("預期回填 1 筆評論通知且未讀 1，實際 len=%d unread=%d", len(notifRes.Data.Notifications), notifRes.Data.UnreadCount)
	}
	firstNotif := notifRes.Data.Notifications[0]
	if firstNotif.Kind != "comment" || firstNotif.Payload["content"] != "你好" || firstNotif.Payload["author"] != "耘子" {
		t.Fatalf("評論通知內容不符: %+v", firstNotif)
	}

	// 2. 在通知中心回覆該區塊評論（POST /comments），驗證 viewer 亦可對可見文件發表評論（最新規格），且文件與通知皆同步新增
	replyPayload := []byte(`{"docId":"doc-legacy-cmt","blockId":"blk-link-1","content":"收到，已排入本週確認"}`)
	recViewerReply := httptest.NewRecorder()
	r.ServeHTTP(recViewerReply, newBearerReq(t, "POST", "/api/v1/workspaces/"+wsID+"/comments", []byte(`{"docId":"doc-legacy-cmt","blockId":"blk-link-1","content":"檢視者補充意見"}`), "u-viewer", wsID))
	if recViewerReply.Code != http.StatusOK {
		t.Fatalf("viewer 呼叫 POST /comments 應允許對可見文件評論，實際 %d %s", recViewerReply.Code, recViewerReply.Body.String())
	}

	recReply := httptest.NewRecorder()
	r.ServeHTTP(recReply, newBearerReq(t, "POST", "/api/v1/workspaces/"+wsID+"/comments", replyPayload, "u-editor", wsID))
	if recReply.Code != http.StatusOK {
		t.Fatalf("editor 呼叫 POST /comments 失敗: %d %s", recReply.Code, recReply.Body.String())
	}

	// 確認文件本體已新增至 3 條評論（原 1 + viewer 1 + editor 1）
	recDocAfterReply := httptest.NewRecorder()
	r.ServeHTTP(recDocAfterReply, newBearerReq(t, "GET", "/api/v1/workspaces/"+wsID+"/docs/"+legacyDoc.ID, nil, "u-owner", wsID))
	var docAfterReply struct {
		Data struct {
			Document model.Document `json:"document"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recDocAfterReply.Body.Bytes(), &docAfterReply)
	cmtsAfterReply, _ := docAfterReply.Data.Document.Blocks[0].Meta["comments"].([]interface{})
	if len(cmtsAfterReply) != 3 {
		t.Fatalf("回覆評論後文件應有 3 則評論，實際 %d", len(cmtsAfterReply))
	}

	// 3. 在通知中心刪除原本的評論通知（DELETE /notifications/{id}），驗證 viewer 403 且 owner 成功連同文件評論一併移除
	delURL := "/api/v1/workspaces/" + wsID + "/notifications/" + url.PathEscape(firstNotif.ID)
	recViewerDel := httptest.NewRecorder()
	r.ServeHTTP(recViewerDel, newBearerReq(t, "DELETE", delURL, nil, "u-viewer", wsID))
	if recViewerDel.Code != http.StatusForbidden {
		t.Fatalf("viewer 刪除評論通知應回 403，實際 %d", recViewerDel.Code)
	}

	recDel := httptest.NewRecorder()
	r.ServeHTTP(recDel, newBearerReq(t, "DELETE", delURL, nil, "u-owner", wsID))
	if recDel.Code != http.StatusOK {
		t.Fatalf("owner 刪除評論通知失敗: %d %s", recDel.Code, recDel.Body.String())
	}

	recDocAfterDel := httptest.NewRecorder()
	r.ServeHTTP(recDocAfterDel, newBearerReq(t, "GET", "/api/v1/workspaces/"+wsID+"/docs/"+legacyDoc.ID, nil, "u-owner", wsID))
	var docAfterDel struct {
		Data struct {
			Document model.Document `json:"document"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recDocAfterDel.Body.Bytes(), &docAfterDel)
	cmtsAfterDel, _ := docAfterDel.Data.Document.Blocks[0].Meta["comments"].([]interface{})
	if len(cmtsAfterDel) != 2 {
		t.Fatalf("刪除評論通知後文件應剩 2 則評論，實際 %d", len(cmtsAfterDel))
	}

	// 3.5 驗證區塊評論標記已解決（resolvedAt > 0）存檔後，SQLite 通知 payload 寫入 resolvedAt 並自動標記已讀
	resolvedTs := fixedNow.Add(5 * time.Minute).UnixMilli()
	for _, rawCmt := range cmtsAfterDel {
		if remainingCmt, ok := rawCmt.(map[string]interface{}); ok {
			remainingCmt["resolvedAt"] = resolvedTs
		}
	}
	if len(cmtsAfterDel) > 0 {
		saveBody, _ := json.Marshal(docAfterDel.Data.Document)
		recSaveResolved := httptest.NewRecorder()
		r.ServeHTTP(recSaveResolved, newBearerReq(t, "PUT", "/api/v1/workspaces/"+wsID+"/docs/"+legacyDoc.ID, saveBody, "u-owner", wsID))
		if recSaveResolved.Code != http.StatusOK {
			t.Fatalf("儲存已解決評論失敗: %d %s", recSaveResolved.Code, recSaveResolved.Body.String())
		}
		recNotifAfterResolve := httptest.NewRecorder()
		r.ServeHTTP(recNotifAfterResolve, newBearerReq(t, "GET", "/api/v1/workspaces/"+wsID+"/notifications", nil, "u-owner", wsID))
		var resolvedNotifRes struct {
			Data struct {
				Notifications []model.NotificationItem `json:"notifications"`
				UnreadCount   int                      `json:"unreadCount"`
			} `json:"data"`
		}
		_ = json.Unmarshal(recNotifAfterResolve.Body.Bytes(), &resolvedNotifRes)
		if resolvedNotifRes.Data.UnreadCount != 0 {
			t.Fatalf("討論串解決後未讀評論通知應歸零，實際 unread=%d", resolvedNotifRes.Data.UnreadCount)
		}
		if len(resolvedNotifRes.Data.Notifications) == 0 || resolvedNotifRes.Data.Notifications[0].Payload["resolvedAt"] == nil {
			t.Fatalf("通知 payload 應包含 resolvedAt，實際 %+v", resolvedNotifRes.Data.Notifications)
		}
	}

	// 4. 提醒事項 CRUD：建立 -> 查詢 -> 到期自動觸發站內通知 -> 標記已解決 -> 還原 -> SQLite 重建還原 -> 刪除
	dueTs := fixedNow.Add(30 * time.Minute).UnixMilli()
	createRemBody, _ := json.Marshal(map[string]interface{}{
		"title":      "確認上線規格文件",
		"preset":     "later",
		"reminderAt": dueTs,
		"docId":      legacyDoc.ID,
		"docTitle":   legacyDoc.Title,
	})
	recCreateRem := httptest.NewRecorder()
	r.ServeHTTP(recCreateRem, newBearerReq(t, "POST", "/api/v1/workspaces/"+wsID+"/reminders", createRemBody, "u-owner", wsID))
	if recCreateRem.Code != http.StatusOK {
		t.Fatalf("POST /reminders 失敗: %d %s", recCreateRem.Code, recCreateRem.Body.String())
	}
	var createRemRes struct {
		Data struct {
			Reminder model.ReminderItem `json:"reminder"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recCreateRem.Body.Bytes(), &createRemRes)
	remID := createRemRes.Data.Reminder.ID
	if remID == "" || createRemRes.Data.Reminder.Title != "確認上線規格文件" {
		t.Fatalf("建立提醒回傳異常: %+v", createRemRes.Data.Reminder)
	}

	// 時間推進至到期後：ProcessDueReminders 應產生 1 筆 task_reminder 通知且防重
	triggered, err := taskH.ProcessDueReminders(dueTs + 1000)
	if err != nil || triggered != 1 {
		t.Fatalf("自訂提醒到期預期觸發 1 筆通知，實際 %d err=%v", triggered, err)
	}
	triggeredAgain, _ := taskH.ProcessDueReminders(dueTs + 60_000)
	if triggeredAgain != 0 {
		t.Fatalf("自訂提醒到期不得重複觸發，實際 %d", triggeredAgain)
	}

	// 標記已解決（PATCH /reminders/{id}）
	recResolve := httptest.NewRecorder()
	r.ServeHTTP(recResolve, newBearerReq(t, "PATCH", "/api/v1/workspaces/"+wsID+"/reminders/"+remID, []byte(`{"resolved":true}`), "u-owner", wsID))
	if recResolve.Code != http.StatusOK {
		t.Fatalf("PATCH /reminders resolved=true 失敗: %d %s", recResolve.Code, recResolve.Body.String())
	}

	// 查詢 reminders 驗證 activeCount=0, resolvedCount=1
	recListRem := httptest.NewRecorder()
	r.ServeHTTP(recListRem, newBearerReq(t, "GET", "/api/v1/workspaces/"+wsID+"/reminders", nil, "u-owner", wsID))
	var listRemRes struct {
		Data struct {
			Reminders     []model.ReminderItem `json:"reminders"`
			ActiveCount   int                  `json:"activeCount"`
			ResolvedCount int                  `json:"resolvedCount"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recListRem.Body.Bytes(), &listRemRes)
	if listRemRes.Data.ActiveCount != 0 || listRemRes.Data.ResolvedCount != 1 || len(listRemRes.Data.Reminders) != 1 {
		t.Fatalf("提醒列表統計不符: %+v", listRemRes.Data)
	}

	// 驗證跨人隔離：editor 不得修改或刪除 owner 建立的個人自訂提醒
	recOtherPatch := httptest.NewRecorder()
	r.ServeHTTP(recOtherPatch, newBearerReq(t, "PATCH", "/api/v1/workspaces/"+wsID+"/reminders/"+remID, []byte(`{"resolved":false}`), "u-editor", wsID))
	if recOtherPatch.Code != http.StatusForbidden {
		t.Fatalf("其他成員修改他人自訂提醒應回 403，實際 %d", recOtherPatch.Code)
	}

	// 驗證磁碟持久化抗 SQLite 自癒重建：關閉並重新開啟/重建索引後提醒仍保留
	storage.CloseWorkspaceIndex(tempDir, wsID)
	idxReopened, err := storage.GetWorkspaceIndex(tempDir, wsID)
	if err != nil {
		t.Fatalf("重新開啟 SQLite 失敗: %v", err)
	}
	remReloaded, err := idxReopened.GetUserReminder(remID)
	if err != nil || remReloaded == nil || remReloaded.ResolvedAt == 0 {
		t.Fatalf("重開索引後提醒應完整保留，實際 %+v err=%v", remReloaded, err)
	}

	// 刪除提醒
	recDelRem := httptest.NewRecorder()
	r.ServeHTTP(recDelRem, newBearerReq(t, "DELETE", "/api/v1/workspaces/"+wsID+"/reminders/"+remID, nil, "u-owner", wsID))
	if recDelRem.Code != http.StatusOK {
		t.Fatalf("DELETE /reminders 失敗: %d %s", recDelRem.Code, recDelRem.Body.String())
	}
}

func TestPublicAndViewerBlockSocial_CommentsAndReactions_SecurityAndSync(t *testing.T) {
	tempDir := t.TempDir()
	wsID := "ws-public-social"
	defer storage.CloseWorkspaceIndex(tempDir, wsID)

	setupSprint1AuthWorkspace(t, tempDir, wsID,
		"u-owner", "owner@example.com",
		"u-editor", "editor@example.com",
		"u-viewer", "viewer@example.com",
	)

	// 補寫一個同系統但不在該工作區的外部路人帳號 + 補全 u-viewer 的 DisplayName（users.json 為 map[email]model.User）
	usersPath := filepath.Join(tempDir, "users.json")
	var usersMap map[string]model.User
	_ = storage.ReadJSON(usersPath, &usersMap)
	if usersMap == nil {
		usersMap = map[string]model.User{}
	}
	if v, ok := usersMap["viewer@example.com"]; ok {
		v.DisplayName = "僅查看小美"
		usersMap["viewer@example.com"] = v
	}
	usersMap["outsider@example.com"] = model.User{
		ID:          "u-outsider",
		Email:       "outsider@example.com",
		DisplayName: "外部路人",
		Workspaces:  []string{"ws-other"},
	}
	_ = storage.WriteJSONAtomic(usersPath, usersMap)

	fixedNow := time.Date(2026, 12, 4, 17, 0, 0, 0, time.UTC)
	docH := &DocHandler{DataDir: tempDir}
	taskH := &TaskHandler{
		DataDir:    tempDir,
		DocHandler: docH,
		NowFunc:    func() time.Time { return fixedNow },
	}

	r := chi.NewRouter()
	r.Get("/api/v1/public/docs/{id}", docH.GetPublicSharedDoc)
	r.Put("/api/v1/public/docs/{id}", docH.SavePublicSharedDoc)
	r.Post("/api/v1/public/docs/{id}/blocks/{blockId}/comments", taskH.CreatePublicBlockComment)
	r.Post("/api/v1/public/docs/{id}/blocks/{blockId}/reactions", taskH.TogglePublicBlockReaction)
	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddleware)
		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(WorkspaceAccessMiddleware(tempDir))
			ws.Get("/notifications", taskH.ListNotifications)
			ws.Put("/docs/{id}", docH.SaveDoc)
		})
	})

	// 建立三份測試文件：1) 公開僅檢視文件 doc-link-view（掛載子頁 doc-sub-view）；2) 單篇受邀 viewer 的私密文件 doc-private-viewer；3) 完全私密文件 doc-secret
	linkViewDoc := model.Document{
		ID:                "doc-link-view",
		WorkspaceID:       wsID,
		Title:             "公開閱讀手冊",
		OwnerEmail:        "owner@example.com",
		CollaborationMode: "link_view",
		CreatedAt:         fixedNow.UnixMilli(),
		UpdatedAt:         fixedNow.UnixMilli(),
		Blocks: []model.Block{
			{ID: "blk-p1", Type: "paragraph", Content: "建立商品並切換類型"},
			{ID: "blk-sub", Type: "page", Content: "子頁", Meta: map[string]interface{}{"subDocId": "doc-sub-view"}},
		},
	}
	subViewDoc := model.Document{
		ID:                "doc-sub-view",
		WorkspaceID:       wsID,
		Title:             "公開附屬子頁",
		OwnerEmail:        "owner@example.com",
		ParentDocID:       "doc-link-view",
		IsSubDoc:          true,
		CollaborationMode: "collaborators_edit",
		CreatedAt:         fixedNow.UnixMilli(),
		UpdatedAt:         fixedNow.UnixMilli(),
		Blocks: []model.Block{
			{ID: "blk-sub-p1", Type: "paragraph", Content: "子頁說明文字"},
		},
	}
	privateViewerDoc := model.Document{
		ID:                "doc-private-viewer",
		WorkspaceID:       wsID,
		Title:             "僅查看受邀機密報告",
		OwnerEmail:        "owner@example.com",
		CollaborationMode: "collaborators_edit",
		Collaborators:     []model.DocCollaborator{{Email: "viewer@example.com", Role: "viewer", Name: "僅查看小美"}},
		CreatedAt:         fixedNow.UnixMilli(),
		UpdatedAt:         fixedNow.UnixMilli(),
		Blocks: []model.Block{
			{ID: "blk-pv-1", Type: "paragraph", Content: "核心數據指標", Meta: map[string]interface{}{"reactions": []string{"😄"}}},
		},
	}
	secretDoc := model.Document{
		ID:                "doc-secret-only",
		WorkspaceID:       wsID,
		Title:             "純私密草稿",
		OwnerEmail:        "owner@example.com",
		CollaborationMode: "collaborators_edit",
		CreatedAt:         fixedNow.UnixMilli(),
		UpdatedAt:         fixedNow.UnixMilli(),
		Blocks: []model.Block{
			{ID: "blk-sec-1", Type: "paragraph", Content: "機密內容"},
		},
	}

	metaPath := filepath.Join(tempDir, "workspaces", wsID, "meta.json")
	var wsMeta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &wsMeta)
	if wsMeta.DocMeta == nil {
		wsMeta.DocMeta = map[string]model.DocSummary{}
	}
	for _, d := range []model.Document{linkViewDoc, subViewDoc, privateViewerDoc, secretDoc} {
		if err := storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "docs", d.ID+".json"), d); err != nil {
			t.Fatalf("寫入文件 %s 失敗: %v", d.ID, err)
		}
		wsMeta.DocMeta[d.ID] = model.DocSummary{
			ID:                d.ID,
			Title:             d.Title,
			OwnerEmail:        d.OwnerEmail,
			ParentDocID:       d.ParentDocID,
			IsSubDoc:          d.IsSubDoc,
			CollaborationMode: d.CollaborationMode,
			Collaborators:     d.Collaborators,
			UpdatedAt:         d.UpdatedAt,
		}
	}
	_ = storage.WriteJSONAtomic(metaPath, wsMeta)

	// 1. 未登入匿名訪客在公開 link_view 文件新增評論 + 表情，並驗證擁有者通知中心立即收到
	anonCmtReq := httptest.NewRequest(
		http.MethodPost,
		"/api/v1/public/docs/doc-link-view/blocks/blk-p1/comments",
		strings.NewReader(`{"content":"烏已","guestName":"Olive Hippo"}`),
	)
	anonCmtReq.Header.Set("Content-Type", "application/json")
	recAnonCmt := httptest.NewRecorder()
	r.ServeHTTP(recAnonCmt, anonCmtReq)
	if recAnonCmt.Code != http.StatusOK {
		t.Fatalf("未登入訪客對 link_view 文件發表評論失敗: %d %s", recAnonCmt.Code, recAnonCmt.Body.String())
	}
	var anonCmtResp struct {
		Data struct {
			Comment map[string]interface{} `json:"comment"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recAnonCmt.Body.Bytes(), &anonCmtResp)
	if anonCmtResp.Data.Comment["author"] != "Olive Hippo" || anonCmtResp.Data.Comment["content"] != "烏已" {
		t.Fatalf("匿名訪客評論欄位異常: %+v", anonCmtResp.Data.Comment)
	}

	// 檢查擁有者通知中心已自動收到 Olive Hippo 的評論通知
	recOwnerNotif := httptest.NewRecorder()
	r.ServeHTTP(recOwnerNotif, newBearerReq(t, "GET", "/api/v1/workspaces/"+wsID+"/notifications", nil, "u-owner", wsID))
	if !strings.Contains(recOwnerNotif.Body.String(), "Olive Hippo") || !strings.Contains(recOwnerNotif.Body.String(), "烏已") {
		t.Fatalf("擁有者通知中心應立即收到匿名訪客評論，實際: %s", recOwnerNotif.Body.String())
	}

	// 未登入訪客新增表情 2 次後收回 1 次，驗證剩下 1 個 😄
	for _, body := range []string{`{"emoji":"😄","action":"add"}`, `{"emoji":"😄","action":"add"}`, `{"emoji":"😄","action":"remove"}`} {
		reqR := httptest.NewRequest(http.MethodPost, "/api/v1/public/docs/doc-link-view/blocks/blk-p1/reactions", strings.NewReader(body))
		reqR.Header.Set("Content-Type", "application/json")
		recR := httptest.NewRecorder()
		r.ServeHTTP(recR, reqR)
		if recR.Code != http.StatusOK {
			t.Fatalf("未登入訪客表情操作失敗: %d %s", recR.Code, recR.Body.String())
		}
	}
	var savedLinkDoc model.Document
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", wsID, "docs", "doc-link-view.json"), &savedLinkDoc)
	savedReactions, _ := savedLinkDoc.Blocks[0].Meta["reactions"].([]interface{})
	if len(savedReactions) != 1 || savedReactions[0] != "😄" {
		t.Fatalf("預期落盤剩 1 個 😄，實際 %+v", savedReactions)
	}

	// 2. 公開子頁面繼承：未登入訪客也可對 doc-sub-view 發表評論
	subCmtReq := httptest.NewRequest(
		http.MethodPost,
		"/api/v1/public/docs/doc-sub-view/blocks/blk-sub-p1/comments",
		strings.NewReader(`{"content":"子頁留言測試","guestName":"Sunny Otter"}`),
	)
	subCmtReq.Header.Set("Content-Type", "application/json")
	recSubCmt := httptest.NewRecorder()
	r.ServeHTTP(recSubCmt, subCmtReq)
	if recSubCmt.Code != http.StatusOK {
		t.Fatalf("未登入訪客對公開子頁評論應成功，實際 %d %s", recSubCmt.Code, recSubCmt.Body.String())
	}

	// 3. 安全邊界：未登入訪客不得修改 link_view 正文（403），也不得對純私密文件評論或加表情（403）
	recAnonPut := httptest.NewRecorder()
	r.ServeHTTP(recAnonPut, httptest.NewRequest(http.MethodPut, "/api/v1/public/docs/doc-link-view", strings.NewReader(`{"title":"竄改"}`)))
	if recAnonPut.Code != http.StatusForbidden {
		t.Fatalf("未登入訪客竄改 link_view 文件正文必須回 403，實際 %d", recAnonPut.Code)
	}
	recAnonSecret := httptest.NewRecorder()
	r.ServeHTTP(recAnonSecret, httptest.NewRequest(http.MethodPost, "/api/v1/public/docs/doc-secret-only/blocks/blk-sec-1/comments", strings.NewReader(`{"content":"偷留言"}`)))
	if recAnonSecret.Code != http.StatusForbidden {
		t.Fatalf("未登入訪客對私密文件留言必須回 403，實際 %d", recAnonSecret.Code)
	}

	// 4. 已登入但僅查看權限（viewer）：可對受邀私密文件新增評論（且強制取伺服器真實姓名防偽造）與 +1 表情，但嚴禁修改正文
	recViewerCmt := httptest.NewRecorder()
	r.ServeHTTP(recViewerCmt, newBearerReq(
		t,
		http.MethodPost,
		"/api/v1/public/docs/doc-private-viewer/blocks/blk-pv-1/comments",
		[]byte(`{"content":"這段指標很有幫助","guestName":"假冒管理員"}`),
		"u-viewer",
		wsID,
	))
	if recViewerCmt.Code != http.StatusOK {
		t.Fatalf("已登入 viewer 對受邀僅查看文件評論失敗: %d %s", recViewerCmt.Code, recViewerCmt.Body.String())
	}
	var viewerCmtResp struct {
		Data struct {
			Comment map[string]interface{} `json:"comment"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recViewerCmt.Body.Bytes(), &viewerCmtResp)
	if viewerCmtResp.Data.Comment["author"] != "僅查看小美" {
		t.Fatalf("已登入 viewer 必須以真實名稱落盤防偽造，實際 author=%v", viewerCmtResp.Data.Comment["author"])
	}

	recViewerReact := httptest.NewRecorder()
	r.ServeHTTP(recViewerReact, newBearerReq(
		t,
		http.MethodPost,
		"/api/v1/public/docs/doc-private-viewer/blocks/blk-pv-1/reactions",
		[]byte(`{"emoji":"😄","action":"add"}`),
		"u-viewer",
		wsID,
	))
	if recViewerReact.Code != http.StatusOK {
		t.Fatalf("已登入 viewer 加表情失敗: %d %s", recViewerReact.Code, recViewerReact.Body.String())
	}
	var viewerReactResp struct {
		Data struct {
			Reactions []string `json:"reactions"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recViewerReact.Body.Bytes(), &viewerReactResp)
	if len(viewerReactResp.Data.Reactions) != 2 {
		t.Fatalf("viewer 點擊既有 😄 應追加為 2 個，實際 %+v", viewerReactResp.Data.Reactions)
	}

	// 驗證已登入 viewer 仍無法竄改文件正文，且外部路人對私密文件評論回 403
	recViewerPut := httptest.NewRecorder()
	r.ServeHTTP(recViewerPut, newBearerReq(t, http.MethodPut, "/api/v1/public/docs/doc-private-viewer", []byte(`{"title":"竄改"}`), "u-viewer", wsID))
	if recViewerPut.Code != http.StatusForbidden {
		t.Fatalf("viewer 呼叫 PUT /public/docs 必須回 403，實際 %d", recViewerPut.Code)
	}
	recOutsiderCmt := httptest.NewRecorder()
	r.ServeHTTP(recOutsiderCmt, newBearerReq(t, http.MethodPost, "/api/v1/public/docs/doc-private-viewer/blocks/blk-pv-1/comments", []byte(`{"content":"越權留言"}`), "u-outsider", "ws-other"))
	if recOutsiderCmt.Code != http.StatusForbidden {
		t.Fatalf("外部無權限帳號對私密文件評論必須回 403，實際 %d", recOutsiderCmt.Code)
	}
}
