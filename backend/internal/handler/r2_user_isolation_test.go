package handler

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/publish"
)

func setupIsolatedTestRouter(t *testing.T) (*chi.Mux, string, *MockS3ClientExtended) {
	tempDir, publisher, mockS3 := setupExtendedTestEnv(t)

	authHandler := &AuthHandler{DataDir: tempDir, R2Publisher: publisher}
	docHandler := &DocHandler{DataDir: tempDir, R2Publisher: publisher}
	wsHandler := &WorkspaceHandler{DataDir: tempDir, R2Publisher: publisher}
	graphHandler := &GraphHandler{DataDir: tempDir}
	syncHandler := &SyncHandler{DataDir: tempDir, DocHandler: docHandler}

	r := chi.NewRouter()
	r.Post("/api/v1/auth/register", authHandler.Register)
	r.Post("/api/v1/auth/login", authHandler.Login)
	r.Post("/api/v1/auth/sso", authHandler.SSOLogin)

	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddleware)
		protected.Get("/api/v1/workspaces", wsHandler.ListWorkspaces)
		protected.Post("/api/v1/workspaces", wsHandler.CreateWorkspace)
		protected.Post("/api/v1/workspaces/switch", wsHandler.SwitchWorkspace)

		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(WorkspaceAccessMiddleware(tempDir))
			ws.Get("/members", wsHandler.GetMembers)
			ws.Post("/invite", wsHandler.InviteMember)
			ws.Delete("/members/{email}", wsHandler.RemoveMember)
			ws.Get("/meta", docHandler.GetMeta)
			ws.Post("/folders", docHandler.CreateFolder)
			ws.Delete("/folders/{id}", docHandler.DeleteFolder)
			ws.Get("/docs/{id}", docHandler.GetDoc)
			ws.Put("/docs/{id}", docHandler.SaveDoc)
			ws.Post("/docs/quick-create", docHandler.QuickCreateDoc)
			ws.Delete("/docs/{id}", docHandler.DeleteDoc)
			ws.Get("/graph", graphHandler.GetGraph)
			ws.Get("/sync/recent", syncHandler.GetRecentDocs)
		})
	})

	_ = publish.SanitizeEmailKey("test")
	return r, tempDir, mockS3
}

func TestMultiEmail_R2FolderHierarchy_And_StrictPermissionIsolation(t *testing.T) {
	r, tempDir, mockS3 := setupIsolatedTestRouter(t)
	defer os.RemoveAll(tempDir)

	// 1. Alice 信箱登入/註冊
	aliceSSO, _ := json.Marshal(map[string]string{
		"provider":    "google",
		"email":       "alice@company.com",
		"displayName": "Alice",
	})
	reqAliceAuth := httptest.NewRequest("POST", "/api/v1/auth/sso", bytes.NewReader(aliceSSO))
	recAliceAuth := httptest.NewRecorder()
	r.ServeHTTP(recAliceAuth, reqAliceAuth)
	if recAliceAuth.Code != http.StatusOK {
		t.Fatalf("Alice 登入失敗: %d", recAliceAuth.Code)
	}
	var aliceAuthRes struct {
		Data struct {
			Token       string `json:"token"`
			WorkspaceID string `json:"workspaceId"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recAliceAuth.Body.Bytes(), &aliceAuthRes)
	aliceToken := aliceAuthRes.Data.Token
	aliceWs := aliceAuthRes.Data.WorkspaceID

	// 2. Bob 信箱登入/註冊 (不同信箱視為不同用戶)
	bobSSO, _ := json.Marshal(map[string]string{
		"provider":    "google",
		"email":       "bob@external.org",
		"displayName": "Bob",
	})
	reqBobAuth := httptest.NewRequest("POST", "/api/v1/auth/sso", bytes.NewReader(bobSSO))
	recBobAuth := httptest.NewRecorder()
	r.ServeHTTP(recBobAuth, reqBobAuth)
	if recBobAuth.Code != http.StatusOK {
		t.Fatalf("Bob 登入失敗: %d", recBobAuth.Code)
	}
	var bobAuthRes struct {
		Data struct {
			Token       string `json:"token"`
			WorkspaceID string `json:"workspaceId"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recBobAuth.Body.Bytes(), &bobAuthRes)
	bobToken := bobAuthRes.Data.Token
	bobWs := bobAuthRes.Data.WorkspaceID

	if aliceWs == bobWs {
		t.Fatalf("致命錯誤：不同信箱竟然分配到相同的工作區 ID: %s", aliceWs)
	}

	// 3. Alice 在自己的工作區建立專屬資料夾「核心機密專案」與文章「2026 財務預測」
	folderBody, _ := json.Marshal(map[string]string{"name": "核心機密專案"})
	reqFolder := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/folders", aliceWs), bytes.NewReader(folderBody))
	reqFolder.Header.Set("Authorization", "Bearer "+aliceToken)
	recFolder := httptest.NewRecorder()
	r.ServeHTTP(recFolder, reqFolder)
	if recFolder.Code != http.StatusOK {
		t.Fatalf("Alice 建立資料夾失敗: %d", recFolder.Code)
	}
	var folderRes struct {
		Data model.Folder `json:"data"`
	}
	_ = json.Unmarshal(recFolder.Body.Bytes(), &folderRes)
	aliceFolderID := folderRes.Data.ID

	docPayload := model.Document{
		ID:       "doc-secret-01",
		Title:    "2026 財務預測",
		FolderID: aliceFolderID,
		Blocks:   []model.Block{{ID: "b1", Type: "paragraph", Content: "機密營收數據"}},
	}
	docBytes, _ := json.Marshal(docPayload)
	reqSaveDoc := httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/workspaces/%s/docs/doc-secret-01", aliceWs), bytes.NewReader(docBytes))
	reqSaveDoc.Header.Set("Authorization", "Bearer "+aliceToken)
	recSaveDoc := httptest.NewRecorder()
	r.ServeHTTP(recSaveDoc, reqSaveDoc)
	if recSaveDoc.Code != http.StatusOK {
		t.Fatalf("Alice 儲存文章失敗: %d", recSaveDoc.Code)
	}

	// 4. 驗證 R2 儲存桶中已按不同用戶信箱、工作區、資料夾建立獨立階層目錄
	expectedAliceProfileKey := "users/alice@company.com/profile.json"
	expectedBobProfileKey := "users/bob@external.org/profile.json"
	expectedAliceMetaKey := fmt.Sprintf("users/alice@company.com/workspaces/%s/meta.json", aliceWs)
	expectedAliceFolderKey := fmt.Sprintf("users/alice@company.com/workspaces/%s/folders/%s/folder.json", aliceWs, aliceFolderID)
	expectedAliceDocKey := fmt.Sprintf("users/alice@company.com/workspaces/%s/folders/%s/docs/doc-secret-01.json", aliceWs, aliceFolderID)

	for _, key := range []string{
		expectedAliceProfileKey,
		expectedBobProfileKey,
		expectedAliceMetaKey,
		expectedAliceFolderKey,
		expectedAliceDocKey,
	} {
		if _, ok := mockS3.Uploaded[key]; !ok {
			t.Errorf("R2 缺少預期的用戶/資料夾隔離物件: %s", key)
		}
	}

	// 5. 驗證 Bob 預設登入後：
	// (a) Bob 的工作區列表絕對看不到 Alice 的工作區
	reqBobListWs := httptest.NewRequest("GET", "/api/v1/workspaces", nil)
	reqBobListWs.Header.Set("Authorization", "Bearer "+bobToken)
	recBobListWs := httptest.NewRecorder()
	r.ServeHTTP(recBobListWs, reqBobListWs)
	var bobWsList struct {
		Data []model.WorkspaceItem `json:"data"`
	}
	_ = json.Unmarshal(recBobListWs.Body.Bytes(), &bobWsList)
	for _, item := range bobWsList.Data {
		if item.ID == aliceWs {
			t.Fatalf("權限洩漏：Bob 在工作區列表中看到了未授權的 Alice 工作區 (%s)", aliceWs)
		}
	}

	// (b) Bob 嘗試直接讀取 Alice 的工作區資料夾與文章列表 -> 必須被攔截 (403 Forbidden)
	reqBobGetMeta := httptest.NewRequest("GET", fmt.Sprintf("/api/v1/workspaces/%s/meta", aliceWs), nil)
	reqBobGetMeta.Header.Set("Authorization", "Bearer "+bobToken)
	recBobGetMeta := httptest.NewRecorder()
	r.ServeHTTP(recBobGetMeta, reqBobGetMeta)
	if recBobGetMeta.Code != http.StatusForbidden {
		t.Errorf("預期 Bob 讀取無權限的工作區 Meta 回傳 403, 實際得到: %d", recBobGetMeta.Code)
	}

	// (c) Bob 嘗試直接讀取 Alice 的機密文章 -> 必須被攔截 (403 Forbidden)
	reqBobGetDoc := httptest.NewRequest("GET", fmt.Sprintf("/api/v1/workspaces/%s/docs/doc-secret-01", aliceWs), nil)
	reqBobGetDoc.Header.Set("Authorization", "Bearer "+bobToken)
	recBobGetDoc := httptest.NewRecorder()
	r.ServeHTTP(recBobGetDoc, reqBobGetDoc)
	if recBobGetDoc.Code != http.StatusForbidden {
		t.Errorf("預期 Bob 讀取無權限的文章回傳 403, 實際得到: %d", recBobGetDoc.Code)
	}

	// (d) Bob 嘗試修改 Alice 的文章或刪除 Alice 的資料夾 -> 必須被攔截 (403 Forbidden)
	reqBobHackDoc := httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/workspaces/%s/docs/doc-secret-01", aliceWs), bytes.NewReader(docBytes))
	reqBobHackDoc.Header.Set("Authorization", "Bearer "+bobToken)
	recBobHackDoc := httptest.NewRecorder()
	r.ServeHTTP(recBobHackDoc, reqBobHackDoc)
	if recBobHackDoc.Code != http.StatusForbidden {
		t.Errorf("預期 Bob 修改無權限的文章回傳 403, 實際得到: %d", recBobHackDoc.Code)
	}

	reqBobDelFolder := httptest.NewRequest("DELETE", fmt.Sprintf("/api/v1/workspaces/%s/folders/%s", aliceWs, aliceFolderID), nil)
	reqBobDelFolder.Header.Set("Authorization", "Bearer "+bobToken)
	recBobDelFolder := httptest.NewRecorder()
	r.ServeHTTP(recBobDelFolder, reqBobDelFolder)
	if recBobDelFolder.Code != http.StatusForbidden {
		t.Errorf("預期 Bob 刪除無權限的資料夾回傳 403, 實際得到: %d", recBobDelFolder.Code)
	}

	// 6. 驗證邀請 Bob 為「僅供檢視 (viewer)」後：可檢視 (200)，但不可修改文章或建立資料夾 (403)
	inviteViewerBody, _ := json.Marshal(map[string]string{
		"email": "bob@external.org",
		"role":  "viewer",
	})
	reqInviteViewer := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/invite", aliceWs), bytes.NewReader(inviteViewerBody))
	reqInviteViewer.Header.Set("Authorization", "Bearer "+aliceToken)
	recInviteViewer := httptest.NewRecorder()
	r.ServeHTTP(recInviteViewer, reqInviteViewer)
	if recInviteViewer.Code != http.StatusOK {
		t.Fatalf("邀請 Bob 為 viewer 失敗: %d", recInviteViewer.Code)
	}

	// Bob 現在可以檢視文章 (200 OK)
	reqBobViewDoc := httptest.NewRequest("GET", fmt.Sprintf("/api/v1/workspaces/%s/docs/doc-secret-01", aliceWs), nil)
	reqBobViewDoc.Header.Set("Authorization", "Bearer "+bobToken)
	recBobViewDoc := httptest.NewRecorder()
	r.ServeHTTP(recBobViewDoc, reqBobViewDoc)
	if recBobViewDoc.Code != http.StatusOK {
		t.Errorf("預期 Bob 成為 viewer 後可檢視文章 (200), 實際得到: %d", recBobViewDoc.Code)
	}

	// 但 Bob 嘗試修改文章仍須被攔截 (403 Forbidden)
	reqBobEditAsViewer := httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/workspaces/%s/docs/doc-secret-01", aliceWs), bytes.NewReader(docBytes))
	reqBobEditAsViewer.Header.Set("Authorization", "Bearer "+bobToken)
	recBobEditAsViewer := httptest.NewRecorder()
	r.ServeHTTP(recBobEditAsViewer, reqBobEditAsViewer)
	if recBobEditAsViewer.Code != http.StatusForbidden {
		t.Errorf("預期 viewer Bob 修改文章回傳 403, 實際得到: %d", recBobEditAsViewer.Code)
	}

	// 7. 驗證升級 Bob 為「可編輯修改 (editor)」後：可正常修改文章與建立資料夾 (200 OK)
	inviteEditorBody, _ := json.Marshal(map[string]string{
		"email": "bob@external.org",
		"role":  "editor",
	})
	reqInviteEditor := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/invite", aliceWs), bytes.NewReader(inviteEditorBody))
	reqInviteEditor.Header.Set("Authorization", "Bearer "+aliceToken)
	recInviteEditor := httptest.NewRecorder()
	r.ServeHTTP(recInviteEditor, reqInviteEditor)

	reqBobEditAsEditor := httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/workspaces/%s/docs/doc-secret-01", aliceWs), bytes.NewReader(docBytes))
	reqBobEditAsEditor.Header.Set("Authorization", "Bearer "+bobToken)
	recBobEditAsEditor := httptest.NewRecorder()
	r.ServeHTTP(recBobEditAsEditor, reqBobEditAsEditor)
	if recBobEditAsEditor.Code != http.StatusOK {
		t.Errorf("預期 editor Bob 修改文章回傳 200, 實際得到: %d", recBobEditAsEditor.Code)
	}
}

func TestNewUserRegistration_DefaultPersonalSpaceName_And_NoTeamOrLinkLeak(t *testing.T) {
	r, tempDir, _ := setupIsolatedTestRouter(t)
	defer os.RemoveAll(tempDir)

	// 1. Alice 註冊並建立一個「團隊工作區 (type: team)」以及一篇公開連結文章 (link_view)
	aliceReg, _ := json.Marshal(map[string]string{
		"email":    "alice@team.com",
		"password": "password123",
	})
	reqAlice := httptest.NewRequest("POST", "/api/v1/auth/register", bytes.NewReader(aliceReg))
	recAlice := httptest.NewRecorder()
	r.ServeHTTP(recAlice, reqAlice)
	var aliceRes struct {
		Data struct {
			Token       string `json:"token"`
			WorkspaceID string `json:"workspaceId"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recAlice.Body.Bytes(), &aliceRes)

	// Alice 建立團隊工作區「💻 研發小組」
	createTeamBody, _ := json.Marshal(map[string]string{
		"name": "💻 研發小組",
		"type": "team",
	})
	reqCreateTeam := httptest.NewRequest("POST", "/api/v1/workspaces", bytes.NewReader(createTeamBody))
	reqCreateTeam.Header.Set("Authorization", "Bearer "+aliceRes.Data.Token)
	recCreateTeam := httptest.NewRecorder()
	r.ServeHTTP(recCreateTeam, reqCreateTeam)
	if recCreateTeam.Code != http.StatusOK {
		t.Fatalf("Alice 建立團隊工作區失敗: %d", recCreateTeam.Code)
	}

	// Alice 在自己的個人空間儲存一篇 link_view 公開連結文章
	publicDoc := model.Document{
		ID:                "doc-link-view-1",
		Title:             "公開分享筆記",
		CollaborationMode: "link_view",
		IsPublic:          true,
		Blocks:            []model.Block{{ID: "b1", Type: "paragraph", Content: "公開內容"}},
	}
	docBytes, _ := json.Marshal(publicDoc)
	reqSaveDoc := httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/workspaces/%s/docs/doc-link-view-1", aliceRes.Data.WorkspaceID), bytes.NewReader(docBytes))
	reqSaveDoc.Header.Set("Authorization", "Bearer "+aliceRes.Data.Token)
	recSaveDoc := httptest.NewRecorder()
	r.ServeHTTP(recSaveDoc, reqSaveDoc)

	// 2. 全新帳號 Charlie 註冊
	charlieReg, _ := json.Marshal(map[string]string{
		"email":    "charlie@newuser.com",
		"password": "password123",
	})
	reqCharlie := httptest.NewRequest("POST", "/api/v1/auth/register", bytes.NewReader(charlieReg))
	recCharlie := httptest.NewRecorder()
	r.ServeHTTP(recCharlie, reqCharlie)
	if recCharlie.Code != http.StatusOK {
		t.Fatalf("Charlie 註冊失敗: %d", recCharlie.Code)
	}
	var charlieRes struct {
		Data struct {
			Token       string `json:"token"`
			WorkspaceID string `json:"workspaceId"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recCharlie.Body.Bytes(), &charlieRes)

	// 3. Charlie 查詢工作區清單：必須只有 1 個工作區，且名稱為「個人空間」
	reqList := httptest.NewRequest("GET", "/api/v1/workspaces", nil)
	reqList.Header.Set("Authorization", "Bearer "+charlieRes.Data.Token)
	recList := httptest.NewRecorder()
	r.ServeHTTP(recList, reqList)
	if recList.Code != http.StatusOK {
		t.Fatalf("Charlie 查詢工作區失敗: %d", recList.Code)
	}
	var wsList struct {
		Data []model.WorkspaceItem `json:"data"`
	}
	_ = json.Unmarshal(recList.Body.Bytes(), &wsList)

	if len(wsList.Data) != 1 {
		t.Fatalf("預期新註冊帳號 Charlie 只看到 1 個專屬工作區，實際看到 %d 個: %+v", len(wsList.Data), wsList.Data)
	}
	if wsList.Data[0].Name != "個人空間" {
		t.Errorf("預期新註冊帳號預設工作區名稱為「個人空間」，實際為「%s」", wsList.Data[0].Name)
	}
	if wsList.Data[0].ID != charlieRes.Data.WorkspaceID {
		t.Errorf("工作區 ID 不符，預期 %s，實際 %s", charlieRes.Data.WorkspaceID, wsList.Data[0].ID)
	}
}

func TestHomeContextMenuDelete_OrphanLocalOwnerDoc_And_QuickCreateSecurity(t *testing.T) {
	r, tempDir, mockS3 := setupIsolatedTestRouter(t)
	defer os.RemoveAll(tempDir)

	// 1. Rebecca 登入取得個人空間
	rebeccaSSO, _ := json.Marshal(map[string]string{
		"provider":    "google",
		"email":       "rebeccajessica1989@gmail.com",
		"displayName": "耘子",
	})
	reqAuth := httptest.NewRequest("POST", "/api/v1/auth/sso", bytes.NewReader(rebeccaSSO))
	recAuth := httptest.NewRecorder()
	r.ServeHTTP(recAuth, reqAuth)
	if recAuth.Code != http.StatusOK {
		t.Fatalf("Rebecca 登入失敗: %d", recAuth.Code)
	}
	var authRes struct {
		Data struct {
			Token       string `json:"token"`
			WorkspaceID string `json:"workspaceId"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recAuth.Body.Bytes(), &authRes)
	rebeccaToken := authRes.Data.Token
	rebeccaWs := authRes.Data.WorkspaceID

	// 2. 模擬歷史遺留一篇文章，其 OwnerEmail 為 usr-bff7fc6f@nraft.local 且 IsPublic=true，同時殘留於 R2 的 root 與 folder-root
	orphanDocID := "doc-2b0ad34f"
	orphanDoc := model.Document{
		ID:                orphanDocID,
		WorkspaceID:       rebeccaWs,
		FolderID:          "",
		Title:             "歷史殘留未命名筆記",
		OwnerEmail:        "usr-bff7fc6f@nraft.local",
		CollaborationMode: "collaborators_edit",
		IsPublic:          true,
		PublicSlug:        orphanDocID,
		Blocks:            []model.Block{{ID: "b1", Type: "paragraph", Content: "舊內容"}},
	}
	docBytes, _ := json.Marshal(orphanDoc)
	_ = os.MkdirAll(tempDir+"/workspaces/"+rebeccaWs+"/docs", 0755)
	_ = os.WriteFile(tempDir+"/workspaces/"+rebeccaWs+"/docs/"+orphanDocID+".json", docBytes, 0644)

	mockS3.Lock()
	if mockS3.Uploaded == nil {
		mockS3.Uploaded = make(map[string][]byte)
	}
	r2KeyRoot := fmt.Sprintf("users/rebeccajessica1989@gmail.com/workspaces/%s/folders/root/docs/%s.json", rebeccaWs, orphanDocID)
	r2KeyFolderRoot := fmt.Sprintf("users/rebeccajessica1989@gmail.com/workspaces/%s/folders/folder-root/docs/%s.json", rebeccaWs, orphanDocID)
	r2KeyOrphanUser := fmt.Sprintf("users/usr-bff7fc6f@nraft.local/workspaces/%s/folders/folder-root/docs/%s.json", rebeccaWs, orphanDocID)
	mockS3.Uploaded[r2KeyRoot] = docBytes
	mockS3.Uploaded[r2KeyFolderRoot] = docBytes
	mockS3.Uploaded[r2KeyOrphanUser] = docBytes
	mockS3.Unlock()

	// 3. Rebecca 在首頁右鍵刪除此文章 -> 必須成功回傳 200 OK（不可因 OwnerEmail 為 @nraft.local 且 IsPublic=true 而誤判為 viewer 403）
	reqDel := httptest.NewRequest("DELETE", fmt.Sprintf("/api/v1/workspaces/%s/docs/%s", rebeccaWs, orphanDocID), nil)
	reqDel.Header.Set("Authorization", "Bearer "+rebeccaToken)
	recDel := httptest.NewRecorder()
	r.ServeHTTP(recDel, reqDel)
	if recDel.Code != http.StatusOK {
		t.Fatalf("預期工作區 Owner 刪除孤兒文章回傳 200, 實際得到: %d (%s)", recDel.Code, recDel.Body.String())
	}

	// 驗證 R2 上的 root、folder-root 與 orphan user 路徑下的該文章均已被徹底清除
	for _, k := range []string{r2KeyRoot, r2KeyFolderRoot, r2KeyOrphanUser} {
		if _, exists := mockS3.Uploaded[k]; exists {
			t.Errorf("刪除文章後 R2 路徑仍殘留物件: %s", k)
		}
	}

	// 4. 驗證未授權外部用戶 (Stranger) 呼叫 /docs/quick-create 必須被攔截 (403 Forbidden)
	strangerSSO, _ := json.Marshal(map[string]string{
		"provider":    "google",
		"email":       "stranger@evil.org",
		"displayName": "Stranger",
	})
	reqStranger := httptest.NewRequest("POST", "/api/v1/auth/sso", bytes.NewReader(strangerSSO))
	recStranger := httptest.NewRecorder()
	r.ServeHTTP(recStranger, reqStranger)
	var strangerRes struct {
		Data struct {
			Token string `json:"token"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recStranger.Body.Bytes(), &strangerRes)

	qcBody, _ := json.Marshal(map[string]string{"title": "惡意植入筆記"})
	reqHackQC := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/docs/quick-create", rebeccaWs), bytes.NewReader(qcBody))
	reqHackQC.Header.Set("Authorization", "Bearer "+strangerRes.Data.Token)
	recHackQC := httptest.NewRecorder()
	r.ServeHTTP(recHackQC, reqHackQC)
	if recHackQC.Code != http.StatusForbidden {
		t.Errorf("預期未授權用戶呼叫 quick-create 回傳 403, 實際得到: %d", recHackQC.Code)
	}

	// 5. 驗證當 meta.OwnerEmail 被標記為 @nraft.local 時，ResolveWorkspaceOwnerEmail 能透過 users.json 反查出真實信箱
	metaPath := tempDir + "/workspaces/" + rebeccaWs + "/meta.json"
	var rawMeta model.WorkspaceMeta
	_ = json.Unmarshal(func() []byte { b, _ := os.ReadFile(metaPath); return b }(), &rawMeta)
	rawMeta.OwnerEmail = "usr-bff7fc6f@nraft.local"
	orphanMetaBytes, _ := json.Marshal(rawMeta)
	_ = os.WriteFile(metaPath, orphanMetaBytes, 0644)

	resolved := ResolveWorkspaceOwnerEmail(tempDir, rebeccaWs)
	if resolved != "rebeccajessica1989@gmail.com" {
		t.Errorf("預期 ResolveWorkspaceOwnerEmail 跳過 @nraft.local 並從 users.json 解析出 rebeccajessica1989@gmail.com, 實際得到: %s", resolved)
	}

	// 6. 驗證團隊工作區：建立 Editor 帳號並受邀加入後，Editor 執行 QuickCreateDoc 不會在 R2 產生 users/{editor}/workspaces/{ws}/meta.json 分裂備份，且可正常刪除
	editorReg, _ := json.Marshal(map[string]string{
		"email":    "editor@team.org",
		"password": "editor-password-123",
	})
	reqEditorAuth := httptest.NewRequest("POST", "/api/v1/auth/register", bytes.NewReader(editorReg))
	recEditorAuth := httptest.NewRecorder()
	r.ServeHTTP(recEditorAuth, reqEditorAuth)
	var editorRes struct {
		Data struct {
			Token string `json:"token"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recEditorAuth.Body.Bytes(), &editorRes)

	rawMeta.OwnerEmail = "rebeccajessica1989@gmail.com"
	rawMeta.Members = append(rawMeta.Members, model.WorkspaceMember{
		Email: "editor@team.org",
		Name:  "Team Editor",
		Role:  "editor",
	})
	restoredMetaBytes, _ := json.Marshal(rawMeta)
	_ = os.WriteFile(metaPath, restoredMetaBytes, 0644)

	editorQCBody, _ := json.Marshal(map[string]string{"title": "團隊成員新增筆記"})
	reqEditorQC := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/docs/quick-create", rebeccaWs), bytes.NewReader(editorQCBody))
	reqEditorQC.Header.Set("Authorization", "Bearer "+editorRes.Data.Token)
	recEditorQC := httptest.NewRecorder()
	r.ServeHTTP(recEditorQC, reqEditorQC)
	if recEditorQC.Code != http.StatusOK {
		t.Fatalf("預期團隊 Editor 呼叫 quick-create 回傳 200, 實際得到: %d (%s)", recEditorQC.Code, recEditorQC.Body.String())
	}
	var qcCreated struct {
		Data model.Document `json:"data"`
	}
	_ = json.Unmarshal(recEditorQC.Body.Bytes(), &qcCreated)
	createdDocID := qcCreated.Data.ID

	splitMetaKey := fmt.Sprintf("users/editor@team.org/workspaces/%s/meta.json", rebeccaWs)
	if _, exists := mockS3.Uploaded[splitMetaKey]; exists {
		t.Errorf("QuickCreateDoc 不應在非 Owner 團隊成員路徑下產生分裂的 R2 meta.json: %s", splitMetaKey)
	}
	ownerDocKey := fmt.Sprintf("users/rebeccajessica1989@gmail.com/workspaces/%s/folders/folder-root/docs/%s.json", rebeccaWs, createdDocID)
	if _, exists := mockS3.Uploaded[ownerDocKey]; !exists {
		t.Errorf("預期團隊 Editor 建立的文章應同步至工作區 Owner 的 R2 路徑: %s", ownerDocKey)
	}

	// Editor 從首頁右鍵刪除此文章 -> 200 OK 且 R2 物件被移除
	reqEditorDel := httptest.NewRequest("DELETE", fmt.Sprintf("/api/v1/workspaces/%s/docs/%s", rebeccaWs, createdDocID), nil)
	reqEditorDel.Header.Set("Authorization", "Bearer "+editorRes.Data.Token)
	recEditorDel := httptest.NewRecorder()
	r.ServeHTTP(recEditorDel, reqEditorDel)
	if recEditorDel.Code != http.StatusOK {
		t.Fatalf("預期團隊 Editor 刪除文章回傳 200, 實際得到: %d", recEditorDel.Code)
	}
	if _, exists := mockS3.Uploaded[ownerDocKey]; exists {
		t.Errorf("預期刪除後工作區 Owner R2 路徑下的文章已被移除: %s", ownerDocKey)
	}
}


