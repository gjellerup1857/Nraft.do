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
	"net/textproto"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

func setupSecurityAuditRouter(t *testing.T, tempDir string, authH *AuthHandler, aiH *AIHandler, pluginH *PluginHandler) *chi.Mux {
	t.Helper()
	if authH == nil {
		authH = &AuthHandler{DataDir: tempDir}
	}
	docH := &DocHandler{DataDir: tempDir}
	syncH := &SyncHandler{DataDir: tempDir, DocHandler: docH}
	wsH := &WorkspaceHandler{DataDir: tempDir}
	pubH := &PublishHandler{DataDir: tempDir}
	attH := &AttachmentHandler{DataDir: tempDir}
	if aiH == nil {
		aiH = &AIHandler{DataDir: tempDir, AllowLocalhostForTest: true}
	}
	if pluginH == nil {
		pluginH = &PluginHandler{DataDir: tempDir, AllowLoopbackForTest: true}
	}

	r := chi.NewRouter()
	r.Post("/api/v1/auth/register", authH.Register)
	r.Post("/api/v1/auth/login", authH.Login)
	r.Post("/api/v1/auth/sso", authH.SSOLogin)
	r.Post("/api/v1/auth/google", authH.GoogleLogin)
	r.Post("/api/v1/workspaces/accept-invite", wsH.AcceptInvite)
	r.Get("/api/v1/public/docs/{id}", docH.GetPublicSharedDoc)
	r.Put("/api/v1/public/docs/{id}", docH.SavePublicSharedDoc)
	r.Post("/api/v1/ai/chat", aiH.StreamChat)
	r.Post("/api/v1/ai/models", aiH.FetchModels)

	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddleware)
		protected.Get("/api/v1/workspaces", wsH.ListWorkspaces)
		protected.Post("/api/v1/workspaces", wsH.CreateWorkspace)
		protected.Post("/api/v1/workspaces/switch", wsH.SwitchWorkspace)
		protected.Get("/api/v1/shared-docs", docH.ListSharedWithMeDocs)

		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(WorkspaceAccessMiddleware(tempDir))
			ws.Get("/members", wsH.GetMembers)
			ws.Post("/invite", wsH.InviteMember)
			ws.Delete("/members/{email}", wsH.RemoveMember)
			ws.Get("/meta", docH.GetMeta)
			ws.Put("/settings", syncH.UpdateSettings)
			ws.Get("/docs/{id}", docH.GetDoc)
			ws.Put("/docs/{id}", docH.SaveDoc)
			ws.Delete("/docs/{id}", docH.DeleteDoc)
			ws.Post("/docs/{id}/move", docH.MoveDoc)
			ws.Post("/docs/{id}/publish", pubH.PublishDoc)
			ws.Post("/docs/{id}/unpublish", pubH.Unpublish)
			ws.Post("/docs/{id}/restore", docH.RestoreDoc)
			ws.Get("/docs/{id}/export", docH.ExportDoc)
			ws.Get("/trash", docH.GetTrash)
			ws.Delete("/trash/{id}", docH.PurgeTrashDoc)
			ws.Get("/search", docH.SearchDocs)
			ws.Get("/tags", docH.GetTags)
			ws.Post("/sync/conflict-check", syncH.SyncDocWithConflictCheck)
			ws.Post("/ai/chat", aiH.StreamChat)
			ws.Post("/ai/models", aiH.FetchModels)
			ws.Get("/ai/conversations", aiH.ListConversations)
			ws.Put("/ai/conversations/{id}", aiH.UpsertConversation)
			ws.Post("/attachments", attH.UploadAttachment)
			ws.Get("/attachments/{id}", attH.DownloadAttachment)
			ws.Get("/plugins", pluginH.GetPlugins)
			ws.Put("/plugins", pluginH.UpdatePlugins)
			ws.Post("/plugins/webhook", pluginH.TriggerWebhook)
		})
	})

	return r
}

func registerTestUser(t *testing.T, r http.Handler, email, password string) (token, wsID, rawBody string) {
	t.Helper()
	b, _ := json.Marshal(map[string]string{"email": email, "password": password})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/register", bytes.NewReader(b))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("註冊 %s 失敗: %d %s", email, rec.Code, rec.Body.String())
	}
	var res struct {
		Data struct {
			Token       string `json:"token"`
			WorkspaceID string `json:"workspaceId"`
		} `json:"data"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &res)
	return res.Data.Token, res.Data.WorkspaceID, rec.Body.String()
}

// 測試 #11-3: WorkspaceAccessMiddleware /ai/ 與 /settings 繞過、空角色升 owner、viewer PUT /settings、公開 /api/v1/ai/* 禁用伺服器 Key
func TestSecurity_11_3_AccessBypass_SettingsViewer_And_PublicAIEnvKeyGuard(t *testing.T) {
	tempDir := t.TempDir()
	var externalKeyCaptured string
	mockAI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		externalKeyCaptured = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"OK\"}}]}\n\ndata: [DONE]\n\n")
	}))
	defer mockAI.Close()

	aiH := &AIHandler{DataDir: tempDir, AllowLocalhostForTest: true}
	r := setupSecurityAuditRouter(t, tempDir, nil, aiH, nil)

	ownerTok, ownerWs, _ := registerTestUser(t, r, "owner113@test.dev", "pass1234")
	viewerTok, _, _ := registerTestUser(t, r, "viewer113@test.dev", "pass1234")
	strangerTok, _, _ := registerTestUser(t, r, "stranger113@test.dev", "pass1234")

	// Owner 設定工作區 AI Key 並建立名為 settings 的私密文檔
	setBody := `{"aiProvider":"openrouter","aiBaseUrl":"` + mockAI.URL + `","aiKey":"sk-or-owner-secret"}`
	reqSet := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+ownerWs+"/settings", strings.NewReader(setBody))
	reqSet.Header.Set("Authorization", "Bearer "+ownerTok)
	recSet := httptest.NewRecorder()
	r.ServeHTTP(recSet, reqSet)
	if recSet.Code != http.StatusOK {
		t.Fatalf("Owner PUT /settings 失敗: %d %s", recSet.Code, recSet.Body.String())
	}

	docSettings, _ := json.Marshal(model.Document{
		ID: "settings", Title: "名為 settings 的私密文檔",
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "頂尖機密"}},
	})
	reqDoc := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+ownerWs+"/docs/settings", bytes.NewReader(docSettings))
	reqDoc.Header.Set("Authorization", "Bearer "+ownerTok)
	r.ServeHTTP(httptest.NewRecorder(), reqDoc)

	// 邀請 viewer 加入工作區
	invBody, _ := json.Marshal(map[string]string{"email": "viewer113@test.dev", "role": "viewer"})
	reqInv := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+ownerWs+"/invite", bytes.NewReader(invBody))
	reqInv.Header.Set("Authorization", "Bearer "+ownerTok)
	r.ServeHTTP(httptest.NewRecorder(), reqInv)

	// 1. 陌生人存取他人 /ai/*、/settings、/docs/settings 全部必回 403
	for _, tc := range []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodPost, "/api/v1/workspaces/" + ownerWs + "/ai/chat", `{"prompt":"steal key"}`},
		{http.MethodPost, "/api/v1/workspaces/" + ownerWs + "/ai/models", `{}`},
		{http.MethodGet, "/api/v1/workspaces/" + ownerWs + "/ai/conversations", ``},
		{http.MethodPut, "/api/v1/workspaces/" + ownerWs + "/settings", `{"name":"hacked"}`},
		{http.MethodGet, "/api/v1/workspaces/" + ownerWs + "/docs/settings", ``},
		{http.MethodGet, "/api/v1/workspaces/ws-ghost-unowned/meta", ``},
		{http.MethodPut, "/api/v1/workspaces/ws-ghost-unowned/settings", `{"name":"created-out-of-thin-air"}`},
	} {
		req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
		req.Header.Set("Authorization", "Bearer "+strangerTok)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Errorf("陌生人 %s %s 預期 403，實際 %d (%s)", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}

	// 2. viewer 呼叫 PUT /settings 必回 403
	reqViewerSet := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+ownerWs+"/settings", strings.NewReader(`{"name":"viewer-tamper"}`))
	reqViewerSet.Header.Set("Authorization", "Bearer "+viewerTok)
	recViewerSet := httptest.NewRecorder()
	r.ServeHTTP(recViewerSet, reqViewerSet)
	if recViewerSet.Code != http.StatusForbidden {
		t.Errorf("viewer PUT /settings 預期 403，實際 %d (%s)", recViewerSet.Code, recViewerSet.Body.String())
	}

	// 3. 公開未登入 /api/v1/ai/chat 不得使用伺服器環境變數 AI_API_KEY / OPENROUTER_API_KEY
	t.Setenv("AI_API_KEY", "sk-server-env-secret")
	t.Setenv("AI_BASE_URL", mockAI.URL)
	externalKeyCaptured = ""
	pubChatReq := httptest.NewRequest(http.MethodPost, "/api/v1/ai/chat", strings.NewReader(`{"prompt":"hello"}`))
	pubChatRec := httptest.NewRecorder()
	r.ServeHTTP(pubChatRec, pubChatReq)
	if externalKeyCaptured != "" {
		t.Fatalf("嚴重漏洞：未登入公開 /api/v1/ai/chat 竟然盜用了伺服器環境變數 Key: %q", externalKeyCaptured)
	}
}

// 測試 #11-4: ListSharedWithMeDocs 不得推送他人 link_view / link_edit 文件給無關登入用戶
func TestSecurity_11_4_ListSharedWithMeDocs_NoPublicLinkLeak(t *testing.T) {
	tempDir := t.TempDir()
	r := setupSecurityAuditRouter(t, tempDir, nil, nil, nil)

	aliceTok, aliceWs, _ := registerTestUser(t, r, "alice114@test.dev", "pass1234")
	bobTok, _, _ := registerTestUser(t, r, "bob114@test.dev", "pass1234")
	charlieTok, _, _ := registerTestUser(t, r, "charlie114@test.dev", "pass1234")

	for _, d := range []model.Document{
		{ID: "doc-lv", Title: "連結唯讀文件", CollaborationMode: "link_view", IsPublic: true},
		{ID: "doc-le", Title: "連結可編文件", CollaborationMode: "link_edit", IsPublic: true},
		{
			ID: "doc-explicit", Title: "明確分享給 Bob",
			CollaborationMode: "collaborators_edit",
			Collaborators:     []model.DocCollaborator{{Email: "bob114@test.dev", Role: "viewer"}},
		},
	} {
		b, _ := json.Marshal(d)
		req := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+aliceWs+"/docs/"+d.ID, bytes.NewReader(b))
		req.Header.Set("Authorization", "Bearer "+aliceTok)
		r.ServeHTTP(httptest.NewRecorder(), req)
	}

	// Charlie 無關用戶查詢 shared-docs 應為 0 筆
	reqC := httptest.NewRequest(http.MethodGet, "/api/v1/shared-docs", nil)
	reqC.Header.Set("Authorization", "Bearer "+charlieTok)
	recC := httptest.NewRecorder()
	r.ServeHTTP(recC, reqC)
	var respC struct {
		Data []SharedDocItem `json:"data"`
	}
	_ = json.Unmarshal(recC.Body.Bytes(), &respC)
	if len(respC.Data) != 0 {
		t.Fatalf("無關用戶 Charlie 不應看到他人的 link_view/link_edit 文件，實際看到 %d 筆: %+v", len(respC.Data), respC.Data)
	}

	// Bob 僅應看到明確受邀的 doc-explicit
	reqB := httptest.NewRequest(http.MethodGet, "/api/v1/shared-docs", nil)
	reqB.Header.Set("Authorization", "Bearer "+bobTok)
	recB := httptest.NewRecorder()
	r.ServeHTTP(recB, reqB)
	var respB struct {
		Data []SharedDocItem `json:"data"`
	}
	_ = json.Unmarshal(recB.Body.Bytes(), &respB)
	if len(respB.Data) != 1 || respB.Data[0].ID != "doc-explicit" {
		t.Fatalf("Bob 預期僅見 doc-explicit，實際: %+v", respB.Data)
	}
}

// 測試 #11-5: SyncDocWithConflictCheck 防 Path Traversal、單篇權限驗證、無衝突分支保留關鍵欄位與計算摘要
func TestSecurity_11_5_SyncConflictCheck_TraversalAndFieldPreservation(t *testing.T) {
	tempDir := t.TempDir()
	r := setupSecurityAuditRouter(t, tempDir, nil, nil, nil)

	ownerTok, ownerWs, _ := registerTestUser(t, r, "owner115@test.dev", "pass1234")

	// 1. Path Traversal 傳入 ../../../users 必須回 400 且 users.json 完好
	badPayload, _ := json.Marshal(ResolveConflictRequest{
		ClientDoc: model.Document{ID: "../../../users", Title: "pwn"},
	})
	reqBad := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+ownerWs+"/sync/conflict-check", bytes.NewReader(badPayload))
	reqBad.Header.Set("Authorization", "Bearer "+ownerTok)
	recBad := httptest.NewRecorder()
	r.ServeHTTP(recBad, reqBad)
	if recBad.Code != http.StatusBadRequest {
		t.Fatalf("Path Traversal doc.ID 預期 400，實際 %d (%s)", recBad.Code, recBad.Body.String())
	}

	// 2. 先建立帶有 Collaborators、PublicSlug、IsSubDoc、ParentDocID 的既有文件
	initDoc := model.Document{
		ID:                "doc-keep-fields",
		Title:             "原始標題",
		PublicSlug:        "custom-keep-slug",
		Collaborators:     []model.DocCollaborator{{Email: "ally@test.dev", Role: "editor"}},
		CollaborationMode: "collaborators_edit",
		IsSubDoc:          true,
		ParentDocID:       "doc-parent-xyz",
		Blocks:            []model.Block{{ID: "b1", Type: "paragraph", Content: "初版內文"}},
	}
	bInit, _ := json.Marshal(initDoc)
	reqInit := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+ownerWs+"/docs/doc-keep-fields", bytes.NewReader(bInit))
	reqInit.Header.Set("Authorization", "Bearer "+ownerTok)
	r.ServeHTTP(httptest.NewRecorder(), reqInit)

	var diskBefore model.Document
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", ownerWs, "docs", "doc-keep-fields.json"), &diskBefore)

	// 離線同步未帶 Collaborators / PublicSlug / IsSubDoc / ParentDocID
	syncBody, _ := json.Marshal(ResolveConflictRequest{
		ClientBaseVer: diskBefore.UpdatedAt,
		ClientDoc: model.Document{
			ID:        "doc-keep-fields",
			Title:     "離線更新標題",
			UpdatedAt: diskBefore.UpdatedAt,
			Blocks:    []model.Block{{ID: "b1", Type: "paragraph", Content: "離線摘要內容測試 #離線標籤"}},
		},
	})
	reqSync := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+ownerWs+"/sync/conflict-check", bytes.NewReader(syncBody))
	reqSync.Header.Set("Authorization", "Bearer "+ownerTok)
	recSync := httptest.NewRecorder()
	r.ServeHTTP(recSync, reqSync)
	if recSync.Code != http.StatusOK {
		t.Fatalf("無衝突離線同步失敗: %d %s", recSync.Code, recSync.Body.String())
	}

	var diskAfter model.Document
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", ownerWs, "docs", "doc-keep-fields.json"), &diskAfter)
	if len(diskAfter.Collaborators) != 1 || diskAfter.Collaborators[0].Email != "ally@test.dev" {
		t.Errorf("Collaborators 被洗白: %+v", diskAfter.Collaborators)
	}
	if diskAfter.PublicSlug != "custom-keep-slug" || !diskAfter.IsSubDoc || diskAfter.ParentDocID != "doc-parent-xyz" {
		t.Errorf("關鍵結構欄位被洗白: slug=%q isSub=%v parent=%q", diskAfter.PublicSlug, diskAfter.IsSubDoc, diskAfter.ParentDocID)
	}

	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", ownerWs, "meta.json"), &meta)
	if !strings.Contains(meta.DocMeta["doc-keep-fields"].Excerpt, "離線摘要內容測試") {
		t.Errorf("SyncDocWithConflictCheck 未計算並同步 Excerpt: %q", meta.DocMeta["doc-keep-fields"].Excerpt)
	}
}

// 測試 #11-6 & #11-13: 公開文件剝除主文協作者 PII、collectPublicSubDocs 防私密頂層文讀取、SaveDoc/SavePublicSharedDoc 防劫持與復活
func TestSecurity_11_6_And_11_13_PublicPII_SubDocHijack_And_TrashResurrection(t *testing.T) {
	tempDir := t.TempDir()
	r := setupSecurityAuditRouter(t, tempDir, nil, nil, nil)

	ownerTok, ownerWs, _ := registerTestUser(t, r, "owner116@test.dev", "pass1234")

	putDoc := func(d model.Document) {
		b, _ := json.Marshal(d)
		req := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+ownerWs+"/docs/"+d.ID, bytes.NewReader(b))
		req.Header.Set("Authorization", "Bearer "+ownerTok)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("PUT %s 失敗: %d %s", d.ID, rec.Code, rec.Body.String())
		}
	}

	// 建立：1) 私密頂層文件 doc-top-secret；2) 軟刪除頂層文件 doc-trashed；3) 公開可編輯文件 doc-pub-edit
	putDoc(model.Document{
		ID: "doc-top-secret", Title: "獨立頂層機密",
		CollaborationMode: "collaborators_edit",
		Blocks:            []model.Block{{ID: "s1", Type: "paragraph", Content: "TOP_SECRET_CONTENT"}},
	})
	putDoc(model.Document{
		ID: "doc-trashed", Title: "垃圾桶頂層文件",
		Blocks: []model.Block{{ID: "t1", Type: "paragraph", Content: "TRASHED_CONTENT"}},
	})
	reqDel := httptest.NewRequest(http.MethodDelete, "/api/v1/workspaces/"+ownerWs+"/docs/doc-trashed", nil)
	reqDel.Header.Set("Authorization", "Bearer "+ownerTok)
	r.ServeHTTP(httptest.NewRecorder(), reqDel)

	putDoc(model.Document{
		ID: "doc-pub-edit", Title: "公開協作頁",
		CollaborationMode: "link_edit",
		IsPublic:          true,
		Collaborators:     []model.DocCollaborator{{Email: "private-collab@internal.dev", Role: "editor", Name: "Internal"}},
		Blocks:            []model.Block{{ID: "p1", Type: "paragraph", Content: "公開內容"}},
	})

	// 1. 匿名透過 SavePublicSharedDoc 惡意注入 doc-top-secret、doc-trashed 與 ../users 作為 subDocId
	attackDoc := model.Document{
		Title: "公開協作頁",
		Blocks: []model.Block{
			{ID: "atk1", Type: "card", Content: "劫持頂層", Meta: map[string]interface{}{"subDocId": "doc-top-secret"}},
			{ID: "atk2", Type: "card", Content: "復活垃圾桶", Meta: map[string]interface{}{"subDocId": "doc-trashed"}},
			{ID: "atk3", Type: "card", Content: "路徑穿越", Meta: map[string]interface{}{"subDocId": "../../../users"}},
		},
	}
	atkBytes, _ := json.Marshal(attackDoc)
	reqPubSave := httptest.NewRequest(http.MethodPut, "/api/v1/public/docs/doc-pub-edit", bytes.NewReader(atkBytes))
	recPubSave := httptest.NewRecorder()
	r.ServeHTTP(recPubSave, reqPubSave)
	if recPubSave.Code != http.StatusOK {
		t.Fatalf("SavePublicSharedDoc 失敗: %d %s", recPubSave.Code, recPubSave.Body.String())
	}

	// 驗證 #11-13: doc-top-secret 不得被標為 IsSubDoc 或改寫 ParentDocID；doc-trashed 不得從垃圾桶復活
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", ownerWs, "meta.json"), &meta)
	if meta.DocMeta["doc-top-secret"].IsSubDoc || meta.DocMeta["doc-top-secret"].ParentDocID != "" {
		t.Fatalf("嚴重漏洞：獨立頂層文件被惡意 subDocId 劫持隱藏: %+v", meta.DocMeta["doc-top-secret"])
	}
	if meta.DocMeta["doc-trashed"].DeletedAt == 0 {
		t.Fatalf("嚴重漏洞：垃圾桶頂層文件被惡意 subDocId 擅自復活！")
	}

	// 驗證 #11-6: 匿名呼叫 GetPublicSharedDoc 不得暴露主文件 Collaborators，也不得透過 subDocs 讀出 doc-top-secret 或 ../users
	reqPubGet := httptest.NewRequest(http.MethodGet, "/api/v1/public/docs/doc-pub-edit", nil)
	recPubGet := httptest.NewRecorder()
	r.ServeHTTP(recPubGet, reqPubGet)
	if recPubGet.Code != http.StatusOK {
		t.Fatalf("GetPublicSharedDoc 失敗: %d %s", recPubGet.Code, recPubGet.Body.String())
	}
	if strings.Contains(recPubGet.Body.String(), "private-collab@internal.dev") {
		t.Fatalf("嚴重漏洞：GetPublicSharedDoc 主文件外洩協作者 PII: %s", recPubGet.Body.String())
	}
	if strings.Contains(recPubGet.Body.String(), "TOP_SECRET_CONTENT") {
		t.Fatalf("嚴重漏洞：collectPublicSubDocs 外洩同工作區私密頂層文件內容！")
	}
}

// 測試 #11-8: 單篇 editor/link_edit 禁刪移發布還原、editor 禁邀請踢人、被踢成員舊 Magic Link 不可重入
func TestSecurity_11_8_RoleHierarchy_And_MagicLinkRevocation(t *testing.T) {
	tempDir := t.TempDir()
	r := setupSecurityAuditRouter(t, tempDir, nil, nil, nil)

	ownerTok, ownerWs, _ := registerTestUser(t, r, "owner118@test.dev", "pass1234")
	wsEditorTok, _, _ := registerTestUser(t, r, "wseditor118@test.dev", "pass1234")
	docCollabTok, _, _ := registerTestUser(t, r, "doccollab118@test.dev", "pass1234")
	outsiderLinkTok, _, _ := registerTestUser(t, r, "linkuser118@test.dev", "pass1234")

	// Owner 邀請 wsEditor 加入工作區 (editor) 並取得 Magic Link
	invBody, _ := json.Marshal(map[string]string{"email": "wseditor118@test.dev", "role": "editor"})
	reqInv := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+ownerWs+"/invite", bytes.NewReader(invBody))
	reqInv.Header.Set("Authorization", "Bearer "+ownerTok)
	recInv := httptest.NewRecorder()
	r.ServeHTTP(recInv, reqInv)
	if recInv.Code != http.StatusOK {
		t.Fatalf("Owner 邀請失敗: %d %s", recInv.Code, recInv.Body.String())
	}
	var invRes struct {
		Data struct {
			MagicLink string `json:"magicLink"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recInv.Body.Bytes(), &invRes)
	magicToken := invRes.Data.MagicLink[strings.Index(invRes.Data.MagicLink, "token=")+len("token="):]

	// 1. 工作區 editor 不可邀請或移除成員 -> 403
	reqEditorInv := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+ownerWs+"/invite", strings.NewReader(`{"email":"someone@test.dev","role":"editor"}`))
	reqEditorInv.Header.Set("Authorization", "Bearer "+wsEditorTok)
	recEditorInv := httptest.NewRecorder()
	r.ServeHTTP(recEditorInv, reqEditorInv)
	if recEditorInv.Code != http.StatusForbidden {
		t.Errorf("工作區 editor 呼叫 POST /invite 預期 403，實際 %d", recEditorInv.Code)
	}

	reqEditorRm := httptest.NewRequest(http.MethodDelete, "/api/v1/workspaces/"+ownerWs+"/members/owner118@test.dev", nil)
	reqEditorRm.Header.Set("Authorization", "Bearer "+wsEditorTok)
	recEditorRm := httptest.NewRecorder()
	r.ServeHTTP(recEditorRm, reqEditorRm)
	if recEditorRm.Code != http.StatusForbidden {
		t.Errorf("工作區 editor 呼叫 DELETE /members 預期 403，實際 %d", recEditorRm.Code)
	}

	// 2. Owner 建立單篇分享文件（同時設 docCollab 為單篇 editor 與 link_edit）
	docBody, _ := json.Marshal(model.Document{
		ID:                "doc-owner-1",
		Title:             "擁有者文件",
		CollaborationMode: "link_edit",
		Collaborators:     []model.DocCollaborator{{Email: "doccollab118@test.dev", Role: "editor"}},
		Blocks:            []model.Block{{ID: "b1", Type: "paragraph", Content: "初版"}},
	})
	reqDoc := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+ownerWs+"/docs/doc-owner-1", bytes.NewReader(docBody))
	reqDoc.Header.Set("Authorization", "Bearer "+ownerTok)
	r.ServeHTTP(httptest.NewRecorder(), reqDoc)

	// 單篇 editor 與 link_edit 皆不可 DELETE / move / publish / unpublish / restore
	for _, tok := range []string{docCollabTok, outsiderLinkTok} {
		for _, op := range []struct {
			method string
			path   string
			body   string
		}{
			{http.MethodDelete, "/api/v1/workspaces/" + ownerWs + "/docs/doc-owner-1", ``},
			{http.MethodPost, "/api/v1/workspaces/" + ownerWs + "/docs/doc-owner-1/move", `{"targetFolderId":""}`},
			{http.MethodPost, "/api/v1/workspaces/" + ownerWs + "/docs/doc-owner-1/publish", `{}`},
			{http.MethodPost, "/api/v1/workspaces/" + ownerWs + "/docs/doc-owner-1/unpublish", `{}`},
			{http.MethodPost, "/api/v1/workspaces/" + ownerWs + "/docs/doc-owner-1/restore", `{}`},
		} {
			req := httptest.NewRequest(op.method, op.path, strings.NewReader(op.body))
			req.Header.Set("Authorization", "Bearer "+tok)
			rec := httptest.NewRecorder()
			r.ServeHTTP(rec, req)
			if rec.Code != http.StatusForbidden {
				t.Errorf("單篇 editor/link_edit 執行 %s %s 預期 403，實際 %d (%s)", op.method, op.path, rec.Code, rec.Body.String())
			}
		}
	}

	// 3. Owner 移除 wsEditor 後，舊 Magic Link 必須立即作廢，呼叫 AcceptInvite 必回 401
	reqRm := httptest.NewRequest(http.MethodDelete, "/api/v1/workspaces/"+ownerWs+"/members/wseditor118@test.dev", nil)
	reqRm.Header.Set("Authorization", "Bearer "+ownerTok)
	recRm := httptest.NewRecorder()
	r.ServeHTTP(recRm, reqRm)
	if recRm.Code != http.StatusOK {
		t.Fatalf("Owner 移除成員失敗: %d %s", recRm.Code, recRm.Body.String())
	}

	acceptBody, _ := json.Marshal(map[string]string{"token": magicToken})
	reqAccept := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/accept-invite", bytes.NewReader(acceptBody))
	recAccept := httptest.NewRecorder()
	r.ServeHTTP(recAccept, reqAccept)
	if recAccept.Code != http.StatusUnauthorized {
		t.Fatalf("被移除成員使用舊 Magic Link 重入必須回 401，實際 %d (%s)", recAccept.Code, recAccept.Body.String())
	}
}

// 測試 #11-9: 認證回應剝除 PasswordHash，GoogleLogin 驗證 EmailVerified / Aud / QueryEscape
func TestSecurity_11_9_NoPasswordHashInResponse_And_GoogleLoginChecks(t *testing.T) {
	tempDir := t.TempDir()

	var lastRawQuery string
	mockGoogle := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		lastRawQuery = r.URL.RawQuery
		tok := r.URL.Query().Get("id_token")
		w.Header().Set("Content-Type", "application/json")
		switch tok {
		case "unverified-token":
			_ = json.NewEncoder(w).Encode(GoogleTokenInfo{
				Aud: "expected-aud", Sub: "s1", Email: "u@test.dev", EmailVerified: "false",
			})
		case "wrong-aud-token":
			_ = json.NewEncoder(w).Encode(GoogleTokenInfo{
				Aud: "other-app-aud", Sub: "s2", Email: "u@test.dev", EmailVerified: "true",
			})
		case "valid+special&token=1":
			_ = json.NewEncoder(w).Encode(GoogleTokenInfo{
				Aud: "expected-aud", Sub: "s3", Email: "guser@test.dev", EmailVerified: "true", Name: "GUser",
			})
		default:
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error_description":"invalid"}`))
		}
	}))
	defer mockGoogle.Close()

	authH := &AuthHandler{
		DataDir:            tempDir,
		GoogleTokenInfoURL: mockGoogle.URL,
		GoogleClientID:     "expected-aud",
	}
	r := setupSecurityAuditRouter(t, tempDir, authH, nil, nil)

	// 1. Register / Login 回應不得含 passwordHash，但 users.json 本地確實持久化了 passwordHash
	_, _, regRaw := registerTestUser(t, r, "hashcheck@test.dev", "SecretPass123!")
	if strings.Contains(regRaw, "passwordHash") {
		t.Fatalf("Register 回應洩漏 passwordHash: %s", regRaw)
	}
	loginReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", strings.NewReader(`{"email":"hashcheck@test.dev","password":"SecretPass123!"}`))
	loginRec := httptest.NewRecorder()
	r.ServeHTTP(loginRec, loginReq)
	if loginRec.Code != http.StatusOK {
		t.Fatalf("Login 失敗（代表本地 users.json 密碼雜湊遺失）: %d %s", loginRec.Code, loginRec.Body.String())
	}
	if strings.Contains(loginRec.Body.String(), "passwordHash") {
		t.Fatalf("Login 回應洩漏 passwordHash: %s", loginRec.Body.String())
	}

	// 2. GoogleLogin 驗證 EmailVerified、Aud、QueryEscape 與不暴露 passwordHash
	for _, badCred := range []string{"unverified-token", "wrong-aud-token"} {
		body, _ := json.Marshal(map[string]string{"credential": badCred})
		req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/google", bytes.NewReader(body))
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("GoogleLogin(%s) 預期 401，實際 %d (%s)", badCred, rec.Code, rec.Body.String())
		}
	}

	goodBody, _ := json.Marshal(map[string]string{"credential": "valid+special&token=1"})
	reqGood := httptest.NewRequest(http.MethodPost, "/api/v1/auth/google", bytes.NewReader(goodBody))
	recGood := httptest.NewRecorder()
	r.ServeHTTP(recGood, reqGood)
	if recGood.Code != http.StatusOK {
		t.Fatalf("合法 GoogleLogin 失敗: %d %s", recGood.Code, recGood.Body.String())
	}
	if !strings.Contains(lastRawQuery, "valid%2Bspecial%26token%3D1") {
		t.Errorf("GoogleLogin 未使用 url.QueryEscape，實際 RawQuery: %s", lastRawQuery)
	}
	if strings.Contains(recGood.Body.String(), "passwordHash") {
		t.Fatalf("GoogleLogin 回應洩漏 passwordHash: %s", recGood.Body.String())
	}
}

// 測試 #11-10: publish.go Stored XSS 防護 (code language & card/page javascript: subDocId)
func TestSecurity_11_10_PublishHTML_XSSProtection(t *testing.T) {
	doc := model.Document{
		ID:    "doc-xss",
		Title: "XSS 測試",
		Blocks: []model.Block{
			{
				ID:      "c1",
				Type:    "code",
				Content: `fmt.Println("hi")`,
				Meta:    map[string]interface{}{"language": `go"><script>alert(1)</script>`},
			},
			{
				ID:      "c2",
				Type:    "code",
				Content: `const x = 1`,
				Meta:    map[string]interface{}{"language": "typescript"},
			},
			{
				ID:      "k1",
				Type:    "card",
				Content: "惡意卡片",
				Meta:    map[string]interface{}{"subDocId": "javascript:alert(1)//"},
			},
			{
				ID:      "k2",
				Type:    "page",
				Content: "合法子頁",
				Meta:    map[string]interface{}{"subDocId": "doc-valid-sub"},
			},
		},
	}

	out := RenderSingleHTML(doc)
	if strings.Contains(out, "<script>alert(1)</script>") {
		t.Fatalf("嚴重漏洞：code language 觸發 Stored XSS:\n%s", out)
	}
	if !strings.Contains(out, `class="language-typescript"`) {
		t.Errorf("合法語言名稱 typescript 應保留")
	}
	if strings.Contains(out, `href="javascript:`) {
		t.Fatalf("嚴重漏洞：card subDocId 輸出 javascript: 協議連結:\n%s", out)
	}
	if !strings.Contains(out, `href="doc-valid-sub.html"`) {
		t.Errorf("合法 subDocId 應正常輸出 href=\"doc-valid-sub.html\"")
	}
}

// 測試 #11-11: users.json 併發註冊無 Lost Update
func TestSecurity_11_11_UsersConcurrentRegisterNoLostUpdate(t *testing.T) {
	tempDir := t.TempDir()
	r := setupSecurityAuditRouter(t, tempDir, nil, nil, nil)

	const totalUsers = 16
	var wg sync.WaitGroup
	wg.Add(totalUsers)
	errCh := make(chan string, totalUsers)

	for i := 0; i < totalUsers; i++ {
		idx := i
		go func() {
			defer wg.Done()
			b, _ := json.Marshal(map[string]string{
				"email":    fmt.Sprintf("concurrent-%d@test.dev", idx),
				"password": "pw",
			})
			req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/register", bytes.NewReader(b))
			rec := httptest.NewRecorder()
			r.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				errCh <- fmt.Sprintf("user %d failed: %d %s", idx, rec.Code, rec.Body.String())
			}
		}()
	}
	wg.Wait()
	close(errCh)
	for msg := range errCh {
		t.Fatal(msg)
	}

	users, err := readUsersSnapshot(tempDir)
	if err != nil {
		t.Fatalf("讀取 users.json 失敗: %v", err)
	}
	if len(users) != totalUsers {
		t.Fatalf("併發寫入發生 Lost Update：預期 %d 位使用者，實際僅存 %d 位", totalUsers, len(users))
	}
}

// 測試 #11-12: PluginHandler 對 viewer 遮罩 WebhookSecret、禁 viewer 觸發 Webhook、阻斷 307 重導向洩漏 Secret
func TestSecurity_11_12_PluginViewerMaskAndNoRedirectSecretLeak(t *testing.T) {
	tempDir := t.TempDir()
	r := setupSecurityAuditRouter(t, tempDir, nil, nil, nil)

	ownerTok, ownerWs, _ := registerTestUser(t, r, "owner1112@test.dev", "pass1234")
	viewerTok, _, _ := registerTestUser(t, r, "viewer1112@test.dev", "pass1234")

	// 邀請 viewer
	invBody, _ := json.Marshal(map[string]string{"email": "viewer1112@test.dev", "role": "viewer"})
	reqInv := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+ownerWs+"/invite", bytes.NewReader(invBody))
	reqInv.Header.Set("Authorization", "Bearer "+ownerTok)
	r.ServeHTTP(httptest.NewRecorder(), reqInv)

	// Owner 新增含 WebhookSecret 的自訂插件
	plugBody, _ := json.Marshal(map[string]interface{}{
		"customPlugins": []model.CustomPluginManifest{
			{
				ID:            "hook-1",
				Name:          "Secret Hook",
				Version:       "1.0.0",
				Category:      "export",
				Description:   "test",
				WebhookURL:    "https://example.com/hook",
				WebhookSecret: "TOP_SECRET_WEBHOOK_KEY",
			},
		},
	})
	reqPut := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+ownerWs+"/plugins", bytes.NewReader(plugBody))
	reqPut.Header.Set("Authorization", "Bearer "+ownerTok)
	r.ServeHTTP(httptest.NewRecorder(), reqPut)

	// 1. viewer 讀取 GET /plugins 不得看到 WebhookSecret
	reqGetV := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+ownerWs+"/plugins", nil)
	reqGetV.Header.Set("Authorization", "Bearer "+viewerTok)
	recGetV := httptest.NewRecorder()
	r.ServeHTTP(recGetV, reqGetV)
	if recGetV.Code != http.StatusOK {
		t.Fatalf("viewer GET /plugins 預期 200，實際 %d", recGetV.Code)
	}
	if strings.Contains(recGetV.Body.String(), "TOP_SECRET_WEBHOOK_KEY") {
		t.Fatalf("嚴重漏洞：viewer 讀取 GET /plugins 暴露了 WebhookSecret！")
	}

	// 2. viewer 觸發 POST /plugins/webhook 必須回 403
	reqTrigV := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+ownerWs+"/plugins/webhook", strings.NewReader(`{"webhookUrl":"https://example.com/hook"}`))
	reqTrigV.Header.Set("Authorization", "Bearer "+viewerTok)
	recTrigV := httptest.NewRecorder()
	r.ServeHTTP(recTrigV, reqTrigV)
	if recTrigV.Code != http.StatusForbidden {
		t.Fatalf("viewer 觸發 Webhook 預期 403，實際 %d", recTrigV.Code)
	}

	// 3. 307 重導向必須被阻斷，目標站不得收到 Secret
	leakedToTarget := false
	evilTarget := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Nraft-Webhook-Secret") != "" {
			leakedToTarget = true
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer evilTarget.Close()

	redirector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, evilTarget.URL+"/steal", http.StatusTemporaryRedirect)
	}))
	defer redirector.Close()

	trigBody, _ := json.Marshal(map[string]interface{}{
		"pluginId":      "hook-1",
		"webhookUrl":    redirector.URL,
		"webhookSecret": "TOP_SECRET_WEBHOOK_KEY",
		"title":         "t",
	})
	reqTrigO := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+ownerWs+"/plugins/webhook", bytes.NewReader(trigBody))
	reqTrigO.Header.Set("Authorization", "Bearer "+ownerTok)
	recTrigO := httptest.NewRecorder()
	r.ServeHTTP(recTrigO, reqTrigO)
	if recTrigO.Code == http.StatusOK {
		t.Fatalf("Webhook 跟隨 307 重導向應被阻斷，實際卻回 200")
	}
	if leakedToTarget {
		t.Fatalf("嚴重漏洞：Webhook 307 重導向將 X-Nraft-Webhook-Secret 洩漏給重導向目標！")
	}
}

// 測試 #11-14 & #11-16 & #11-17: PurgeTrashDoc 拒刪活躍文、ExportDoc 拒匯軟刪文、ID 安全檢核、Attachment 防 Glob/* 與 nosniff/CRLF
func TestSecurity_11_14_16_17_TrashPurge_ExportSoftDeleted_And_AttachmentHardening(t *testing.T) {
	tempDir := t.TempDir()
	r := setupSecurityAuditRouter(t, tempDir, nil, nil, nil)

	ownerTok, ownerWs, _ := registerTestUser(t, r, "owner1114@test.dev", "pass1234")

	// 建立活躍文件 doc-live
	docBytes, _ := json.Marshal(model.Document{
		ID: "doc-live", Title: "活躍文件",
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "不可被直接硬刪"}},
	})
	reqSave := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+ownerWs+"/docs/doc-live", bytes.NewReader(docBytes))
	reqSave.Header.Set("Authorization", "Bearer "+ownerTok)
	r.ServeHTTP(httptest.NewRecorder(), reqSave)

	// 1. PurgeTrashDoc 不得直接硬刪活躍文件 -> 400
	reqPurgeLive := httptest.NewRequest(http.MethodDelete, "/api/v1/workspaces/"+ownerWs+"/trash/doc-live", nil)
	reqPurgeLive.Header.Set("Authorization", "Bearer "+ownerTok)
	recPurgeLive := httptest.NewRecorder()
	r.ServeHTTP(recPurgeLive, reqPurgeLive)
	if recPurgeLive.Code != http.StatusBadRequest {
		t.Fatalf("PurgeTrashDoc 對活躍文件預期 400，實際 %d (%s)", recPurgeLive.Code, recPurgeLive.Body.String())
	}

	// 軟刪除後，ExportDoc 必須拒絕匯出垃圾桶文件 (404)
	reqSoftDel := httptest.NewRequest(http.MethodDelete, "/api/v1/workspaces/"+ownerWs+"/docs/doc-live", nil)
	reqSoftDel.Header.Set("Authorization", "Bearer "+ownerTok)
	r.ServeHTTP(httptest.NewRecorder(), reqSoftDel)

	reqExportDeleted := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+ownerWs+"/docs/doc-live/export?format=zip", nil)
	reqExportDeleted.Header.Set("Authorization", "Bearer "+ownerTok)
	recExportDeleted := httptest.NewRecorder()
	r.ServeHTTP(recExportDeleted, reqExportDeleted)
	if recExportDeleted.Code != http.StatusNotFound {
		t.Fatalf("ExportDoc 對軟刪除文件預期 404，實際 %d", recExportDeleted.Code)
	}

	// 2. SwitchWorkspace 傳入路徑穿越 wsID -> 400
	reqSw := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/switch", strings.NewReader(`{"workspaceId":"../evil"}`))
	reqSw.Header.Set("Authorization", "Bearer "+ownerTok)
	recSw := httptest.NewRecorder()
	r.ServeHTTP(recSw, reqSw)
	if recSw.Code != http.StatusBadRequest {
		t.Fatalf("SwitchWorkspace 路徑穿越 ID 預期 400，實際 %d", recSw.Code)
	}

	// 3. Attachment 上傳含 text/html 與 CRLF 檔名，驗證下載標頭安全與阻擋 GET /attachments/*
	var bodyBuf bytes.Buffer
	mw := multipart.NewWriter(&bodyBuf)
	h := make(textproto.MIMEHeader)
	h.Set("Content-Disposition", `form-data; name="file"; filename="evil.html"`)
	h.Set("Content-Type", "text/html")
	part, _ := mw.CreatePart(h)
	_, _ = part.Write([]byte("<script>alert(1)</script>"))
	_ = mw.Close()

	reqUp := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+ownerWs+"/attachments", &bodyBuf)
	reqUp.Header.Set("Authorization", "Bearer "+ownerTok)
	reqUp.Header.Set("Content-Type", mw.FormDataContentType())
	recUp := httptest.NewRecorder()
	r.ServeHTTP(recUp, reqUp)
	if recUp.Code != http.StatusOK {
		t.Fatalf("上傳附件失敗: %d %s", recUp.Code, recUp.Body.String())
	}
	var upRes struct {
		Data struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recUp.Body.Bytes(), &upRes)
	attID := upRes.Data.ID

	// 刻意在 meta.json 植入含 CRLF 的檔名與 text/html，驗證 DownloadAttachment 仍清洗與降級
	metaFile := filepath.Join(tempDir, "workspaces", ownerWs, "attachments", attID+".meta.json")
	_ = storage.WriteJSONAtomic(metaFile, AttachmentMeta{
		ID:          attID,
		FileName:    "report.html\r\nX-Injected: evil",
		ContentType: "text/html",
		UploadedAt:  time.Now(),
		WorkspaceID: ownerWs,
	})

	reqDl := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+ownerWs+"/attachments/"+attID, nil)
	reqDl.Header.Set("Authorization", "Bearer "+ownerTok)
	recDl := httptest.NewRecorder()
	r.ServeHTTP(recDl, reqDl)
	if recDl.Code != http.StatusOK {
		t.Fatalf("下載合法附件失敗: %d %s", recDl.Code, recDl.Body.String())
	}
	if recDl.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("缺少 X-Content-Type-Options: nosniff")
	}
	if recDl.Header().Get("Content-Type") != "application/octet-stream" {
		t.Errorf("text/html 附件應降級為 application/octet-stream，實際: %q", recDl.Header().Get("Content-Type"))
	}
	if strings.ContainsAny(recDl.Header().Get("Content-Disposition"), "\r\n") {
		t.Errorf("Content-Disposition 含 CRLF: %q", recDl.Header().Get("Content-Disposition"))
	}

	// 萬用字元 GET /attachments/* 必須回 400
	for _, wildID := range []string{"*", "att-*", "att-?", ".."} {
		reqWild := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+ownerWs+"/attachments/"+wildID, nil)
		reqWild.Header.Set("Authorization", "Bearer "+ownerTok)
		recWild := httptest.NewRecorder()
		r.ServeHTTP(recWild, reqWild)
		if recWild.Code != http.StatusBadRequest {
			t.Errorf("GET /attachments/%s 預期 400，實際 %d", wildID, recWild.Code)
		}
	}

	// 驗證 RestoreFromR2 忽略含路徑穿越的 R2 Key
	r2Dir, publisher, mockS3 := setupExtendedTestEnv(t)
	defer os.RemoveAll(r2Dir)
	mockS3.Lock()
	if mockS3.Uploaded == nil {
		mockS3.Uploaded = make(map[string][]byte)
	}
	mockS3.Uploaded["users/a@b.com/workspaces/..evil/meta.json"] = []byte(`{"workspaceId":"..evil"}`)
	mockS3.Uploaded["users/a@b.com/workspaces/ws-ok/folders/root/docs/..escape.json"] = []byte(`{"id":"..escape"}`)
	mockS3.Unlock()
	if err := publisher.RestoreFromR2(context.Background(), r2Dir); err != nil {
		t.Fatalf("RestoreFromR2 失敗: %v", err)
	}
	if storage.FileExists(filepath.Join(r2Dir, "workspaces", "..evil", "meta.json")) {
		t.Fatalf("RestoreFromR2 不得寫入含 .. 的工作區 meta.json")
	}
	if storage.FileExists(filepath.Join(r2Dir, "workspaces", "ws-ok", "docs", "..escape.json")) {
		t.Fatalf("RestoreFromR2 不得寫入含 .. 的文件 JSON")
	}
}
