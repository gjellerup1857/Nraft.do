package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/email"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/publish"
	"nraft.do/backend/internal/storage"
)

func setupWorkspaceDeleteTestRouter(t *testing.T) (*chi.Mux, string, *publish.R2Publisher, *MockS3ClientExtended) {
	t.Helper()
	tempDir, publisher, mockS3 := setupExtendedTestEnv(t)

	authH := &AuthHandler{DataDir: tempDir, R2Publisher: publisher}
	docH := &DocHandler{DataDir: tempDir, R2Publisher: publisher}
	pubH := &PublishHandler{DataDir: tempDir, R2Publisher: publisher}
	wsH := &WorkspaceHandler{
		DataDir:     tempDir,
		R2Publisher: publisher,
		Mailer:      &email.Mailer{AppBaseURL: "http://localhost:5173"},
	}

	r := chi.NewRouter()
	r.Post("/api/v1/auth/register", authH.Register)
	r.Post("/api/v1/auth/login", authH.Login)
	r.Post("/api/v1/workspaces/accept-invite", wsH.AcceptInvite)

	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddlewareWithRevocation(NewTokenVersionChecker(tempDir)))
		protected.Post("/api/v1/auth/revoke-sessions", authH.RevokeSessions)
		protected.Get("/api/v1/workspaces", wsH.ListWorkspaces)
		protected.Post("/api/v1/workspaces", wsH.CreateWorkspace)
		protected.Post("/api/v1/workspaces/switch", wsH.SwitchWorkspace)

		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(WorkspaceAccessMiddleware(tempDir))
			ws.Delete("/", wsH.DeleteWorkspace)
			ws.Get("/members", wsH.GetMembers)
			ws.Post("/invite", wsH.InviteMember)
			ws.Delete("/members/{email}", wsH.RemoveMember)
			ws.Get("/meta", docH.GetMeta)
			ws.Put("/docs/{id}", docH.SaveDoc)
			ws.Post("/docs/{id}/publish", pubH.PublishDoc)
		})
	})

	return r, tempDir, publisher, mockS3
}

type authTestResult struct {
	Token       string           `json:"token"`
	WorkspaceID string           `json:"workspaceId"`
	User        model.PublicUser `json:"user"`
}

func registerUserViaRouter(t *testing.T, r *chi.Mux, emailAddr, password string) authTestResult {
	t.Helper()
	body, _ := json.Marshal(map[string]string{
		"email":    emailAddr,
		"password": password,
	})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/register", bytes.NewReader(body))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("註冊 %s 失敗: status=%d body=%s", emailAddr, rec.Code, rec.Body.String())
	}
	var resp struct {
		Code int            `json:"code"`
		Data authTestResult `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("解析註冊回應失敗: %v", err)
	}
	return resp.Data
}

func loginUserViaRouter(t *testing.T, r *chi.Mux, emailAddr, password string) authTestResult {
	t.Helper()
	body, _ := json.Marshal(map[string]string{
		"email":    emailAddr,
		"password": password,
	})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", bytes.NewReader(body))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("登入 %s 失敗: status=%d body=%s", emailAddr, rec.Code, rec.Body.String())
	}
	var resp struct {
		Code int            `json:"code"`
		Data authTestResult `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("解析登入回應失敗: %v", err)
	}
	return resp.Data
}

func createWorkspaceViaRouter(t *testing.T, r *chi.Mux, token, name, wsType string) (string, string) {
	t.Helper()
	body, _ := json.Marshal(map[string]string{
		"name": name,
		"type": wsType,
	})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("建立工作區 %s 失敗: status=%d body=%s", name, rec.Code, rec.Body.String())
	}
	var resp struct {
		Code int `json:"code"`
		Data struct {
			WorkspaceID string `json:"workspaceId"`
			Token       string `json:"token"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("解析建立工作區回應失敗: %v", err)
	}
	return resp.Data.WorkspaceID, resp.Data.Token
}

func inviteAndAcceptViaRouter(t *testing.T, r *chi.Mux, ownerToken, wsID, inviteeEmail, role, inviteeToken string) string {
	t.Helper()
	invBody, _ := json.Marshal(map[string]string{
		"email": inviteeEmail,
		"role":  role,
	})
	invReq := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+wsID+"/invite", bytes.NewReader(invBody))
	invReq.Header.Set("Authorization", "Bearer "+ownerToken)
	invRec := httptest.NewRecorder()
	r.ServeHTTP(invRec, invReq)
	if invRec.Code != http.StatusOK {
		t.Fatalf("邀請 %s 加入 %s 失敗: status=%d body=%s", inviteeEmail, wsID, invRec.Code, invRec.Body.String())
	}
	var invResp struct {
		Data struct {
			MagicLink string `json:"magicLink"`
		} `json:"data"`
	}
	_ = json.Unmarshal(invRec.Body.Bytes(), &invResp)
	idx := strings.Index(invResp.Data.MagicLink, "token=")
	if idx == -1 {
		t.Fatalf("MagicLink 缺少 token: %s", invResp.Data.MagicLink)
	}
	inviteToken := invResp.Data.MagicLink[idx+len("token="):]

	accBody, _ := json.Marshal(map[string]string{"token": inviteToken})
	accReq := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/accept-invite", bytes.NewReader(accBody))
	if inviteeToken != "" {
		accReq.Header.Set("Authorization", "Bearer "+inviteeToken)
	}
	accRec := httptest.NewRecorder()
	r.ServeHTTP(accRec, accReq)
	if accRec.Code != http.StatusOK {
		t.Fatalf("接受邀請失敗: status=%d body=%s", accRec.Code, accRec.Body.String())
	}
	var accResp struct {
		Data struct {
			Token string `json:"token"`
		} `json:"data"`
	}
	_ = json.Unmarshal(accRec.Body.Bytes(), &accResp)
	return accResp.Data.Token
}

func listWorkspacesViaRouter(t *testing.T, r *chi.Mux, token string) ([]model.WorkspaceItem, string) {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("ListWorkspaces 失敗: status=%d body=%s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Code int                   `json:"code"`
		Data []model.WorkspaceItem `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("解析 ListWorkspaces 回應失敗: %v", err)
	}
	return resp.Data, rec.Body.String()
}

// 測試 1：ListWorkspaces 正確回傳 isDefault；AcceptInvite 不會覆蓋既有帳號的默認根工作區；老帳號無 DefaultWorkspaceID 亦能正確排除他人受邀空間
func TestWorkspaceDefaultFlag_And_AcceptInvitePreservesRootWorkspace(t *testing.T) {
	r, tempDir, _, _ := setupWorkspaceDeleteTestRouter(t)
	defer os.RemoveAll(tempDir)

	owner := registerUserViaRouter(t, r, "owner@example.com", "secret123")
	invitee := registerUserViaRouter(t, r, "invitee@example.com", "secret123")

	if owner.User.DefaultWorkspaceID != owner.WorkspaceID {
		t.Fatalf("註冊應寫入 DefaultWorkspaceID=%s，實際=%s", owner.WorkspaceID, owner.User.DefaultWorkspaceID)
	}

	teamWsID, _ := createWorkspaceViaRouter(t, r, owner.Token, "團隊專案空間", "team")

	// Owner 列表檢查：根工作區 isDefault=true，新建工作區 isDefault=false（且 JSON 不省略 false）
	ownerList, rawJSON := listWorkspacesViaRouter(t, r, owner.Token)
	if !strings.Contains(rawJSON, `"isDefault":true`) || !strings.Contains(rawJSON, `"isDefault":false`) {
		t.Fatalf("ListWorkspaces JSON 必須明確輸出 isDefault true/false（禁止 omitempty），實際: %s", rawJSON)
	}
	seenOwnerRoot, seenOwnerTeam := false, false
	for _, item := range ownerList {
		switch item.ID {
		case owner.WorkspaceID:
			seenOwnerRoot = true
			if !item.IsDefault {
				t.Errorf("Owner 默認根工作區 %s 應回傳 isDefault=true", item.ID)
			}
		case teamWsID:
			seenOwnerTeam = true
			if item.IsDefault {
				t.Errorf("Owner 非默認團隊工作區 %s 應回傳 isDefault=false", item.ID)
			}
		}
	}
	if !seenOwnerRoot || !seenOwnerTeam {
		t.Fatalf("Owner 列表缺少預期工作區: %+v", ownerList)
	}

	// 模擬舊帳號情境：先把 invitee 的 DefaultWorkspaceID 清空，驗證 AcceptInvite 會先鎖定原根空間且將受邀空間加在尾端
	err := updateUsersLocked(tempDir, nil, func(users map[string]model.User) (bool, error) {
		u := users["invitee@example.com"]
		u.DefaultWorkspaceID = ""
		users["invitee@example.com"] = u
		return true, nil
	})
	if err != nil {
		t.Fatalf("更新測試使用者失敗: %v", err)
	}

	acceptedToken := inviteAndAcceptViaRouter(t, r, owner.Token, teamWsID, "invitee@example.com", "editor", invitee.Token)
	claims, err := ValidateActiveToken(tempDir, acceptedToken)
	if err != nil || claims.WorkspaceID != teamWsID {
		t.Fatalf("AcceptInvite 簽發 JWT 應指向受邀工作區 %s，實際 claims=%+v err=%v", teamWsID, claims, err)
	}

	// 檢查磁碟 users.json：受邀空間應在尾端，DefaultWorkspaceID 保持原根空間
	usersSnap, _ := readUsersSnapshot(tempDir)
	invUser := usersSnap["invitee@example.com"]
	if invUser.DefaultWorkspaceID != invitee.WorkspaceID {
		t.Errorf("AcceptInvite 後 DefaultWorkspaceID 應鎖定為原根工作區 %s，實際=%s", invitee.WorkspaceID, invUser.DefaultWorkspaceID)
	}
	if len(invUser.Workspaces) < 2 || invUser.Workspaces[0] != invitee.WorkspaceID || invUser.Workspaces[len(invUser.Workspaces)-1] != teamWsID {
		t.Errorf("AcceptInvite 應將受邀工作區附加在尾端而非覆蓋 index 0，實際=%v", invUser.Workspaces)
	}

	// Invitee 再次登入時預設進入仍是自己的根空間，ListWorkspaces 中也僅原根空間為 isDefault=true
	relogin := loginUserViaRouter(t, r, "invitee@example.com", "secret123")
	if relogin.WorkspaceID != invitee.WorkspaceID {
		t.Errorf("受邀者重新登入預設應進入原根工作區 %s，實際=%s", invitee.WorkspaceID, relogin.WorkspaceID)
	}
	invList, _ := listWorkspacesViaRouter(t, r, relogin.Token)
	for _, item := range invList {
		if item.ID == invitee.WorkspaceID && !item.IsDefault {
			t.Errorf("受邀者自己的根工作區 %s 應為 isDefault=true", item.ID)
		}
		if item.ID == teamWsID && item.IsDefault {
			t.Errorf("他人受邀工作區 %s 不應為 isDefault=true", item.ID)
		}
	}

	// 模擬歷史舊資料：無 DefaultWorkspaceID 且受邀空間曾被舊版置頂於 index 0，驗證 resolveUserDefaultWorkspaceID 仍指向自己為 owner 的根空間
	legacyUser := model.User{
		ID:                 invUser.ID,
		Email:              "invitee@example.com",
		Workspaces:         []string{teamWsID, invitee.WorkspaceID},
		DefaultWorkspaceID: "",
	}
	if got := resolveUserDefaultWorkspaceID(tempDir, &legacyUser, "invitee@example.com"); got != invitee.WorkspaceID {
		t.Errorf("歷史受邀置頂帳號應解析到自己為 owner 的根工作區 %s，實際=%s", invitee.WorkspaceID, got)
	}
}

// 測試 2：Owner 成功刪除「非默認根工作區」——完整驗證本地磁碟、SQLite、公開 Slug、全體成員清單、新 JWT 與 R2 隔離清理
func TestDeleteWorkspace_OwnerDeletesNonDefaultWorkspace_Success(t *testing.T) {
	r, tempDir, publisher, mockS3 := setupWorkspaceDeleteTestRouter(t)
	defer os.RemoveAll(tempDir)

	owner := registerUserViaRouter(t, r, "owner@example.com", "secret123")
	editor := registerUserViaRouter(t, r, "editor@example.com", "secret123")
	stranger := registerUserViaRouter(t, r, "stranger@example.com", "secret123")

	// 遞增 owner TokenVersion（驗證刪除回傳的新 JWT 攜帶最新 TokenVersion）
	revokeBody, _ := json.Marshal(map[string]bool{"keepCurrentSession": true})
	revokeReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/revoke-sessions", bytes.NewReader(revokeBody))
	revokeReq.Header.Set("Authorization", "Bearer "+owner.Token)
	revokeRec := httptest.NewRecorder()
	r.ServeHTTP(revokeRec, revokeReq)
	if revokeRec.Code != http.StatusOK {
		t.Fatalf("RevokeSessions 失敗: %d %s", revokeRec.Code, revokeRec.Body.String())
	}
	var revokeResp struct {
		Data struct {
			Token        string `json:"token"`
			TokenVersion int64  `json:"tokenVersion"`
		} `json:"data"`
	}
	_ = json.Unmarshal(revokeRec.Body.Bytes(), &revokeResp)
	ownerToken := revokeResp.Data.Token
	expectedTokenVersion := revokeResp.Data.TokenVersion
	if expectedTokenVersion < 1 {
		t.Fatalf("預期 TokenVersion >= 1，實際=%d", expectedTokenVersion)
	}

	// Owner 建立額外團隊工作區 teamWs，並邀請 editor 加入
	teamWsID, teamToken := createWorkspaceViaRouter(t, r, ownerToken, "可刪除專案區", "team")
	_ = inviteAndAcceptViaRouter(t, r, teamToken, teamWsID, "editor@example.com", "editor", editor.Token)

	// 在 Owner 根工作區、teamWs、Stranger 工作區分別保存文件
	saveDoc := func(tok, wsID, docID, title string) {
		docPayload, _ := json.Marshal(model.Document{
			ID:          docID,
			WorkspaceID: wsID,
			Title:       title,
			Blocks:      []model.Block{{ID: "b1", Type: "paragraph", Content: "內容-" + title}},
		})
		req := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(docPayload))
		req.Header.Set("Authorization", "Bearer "+tok)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("保存文件 %s/%s 失敗: %d %s", wsID, docID, rec.Code, rec.Body.String())
		}
	}
	saveDoc(ownerToken, owner.WorkspaceID, "doc-root-keep", "根空間文件")
	saveDoc(teamToken, teamWsID, "doc-team-del", "待刪除團隊公開文")
	saveDoc(stranger.Token, stranger.WorkspaceID, "doc-stranger-keep", "他人空間公開文")

	// 發佈 teamWs 與 stranger 工作區的公開頁（驗證公開 Slug 歸屬釋放與跨區不誤刪）
	publishDoc := func(tok, wsID, docID, customSlug string) {
		pubBody, _ := json.Marshal(map[string]string{"slug": customSlug})
		req := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+wsID+"/docs/"+docID+"/publish", bytes.NewReader(pubBody))
		req.Header.Set("Authorization", "Bearer "+tok)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("發佈文件 %s/%s 失敗: %d %s", wsID, docID, rec.Code, rec.Body.String())
		}
	}
	publishDoc(teamToken, teamWsID, "doc-team-del", "team-public-slug")
	publishDoc(stranger.Token, stranger.WorkspaceID, "doc-stranger-keep", "stranger-public-slug")

	// 開啟 SQLite 索引並預放 R2 站點/系統檔案
	if _, err := storage.GetWorkspaceIndex(tempDir, teamWsID); err != nil {
		t.Fatalf("開啟 SQLite 索引失敗: %v", err)
	}
	ctx := context.Background()
	_ = publisher.PutRawObject(ctx, "sites/"+publish.SanitizeSlug(teamWsID)+"/index.html", "text/html", []byte("<h1>team site</h1>"))
	_ = publisher.PutRawObject(ctx, "sites/"+publish.SanitizeSlug(owner.WorkspaceID)+"/index.html", "text/html", []byte("<h1>root site</h1>"))
	_ = publisher.PutJSONObject(ctx, "system/users.json", map[string]string{"keep": "yes"})

	// 執行刪除：DELETE /api/v1/workspaces/{teamWsID}（刻意不帶尾斜線，驗證真實 Chi 路由匹配）
	delReq := httptest.NewRequest(http.MethodDelete, "/api/v1/workspaces/"+teamWsID, nil)
	delReq.Header.Set("Authorization", "Bearer "+teamToken)
	delRec := httptest.NewRecorder()
	r.ServeHTTP(delRec, delReq)

	if delRec.Code != http.StatusOK {
		t.Fatalf("Owner 刪除團隊工作區預期 200，實際=%d body=%s", delRec.Code, delRec.Body.String())
	}

	var delResp struct {
		Code int `json:"code"`
		Data struct {
			DeletedWorkspaceID    string           `json:"deletedWorkspaceId"`
			DeletedWorkspaceName  string           `json:"deletedWorkspaceName"`
			FallbackWorkspaceID   string           `json:"fallbackWorkspaceId"`
			FallbackWorkspaceName string           `json:"fallbackWorkspaceName"`
			Token                 string           `json:"token"`
			User                  model.PublicUser `json:"user"`
		} `json:"data"`
	}
	if err := json.Unmarshal(delRec.Body.Bytes(), &delResp); err != nil {
		t.Fatalf("解析刪除回應失敗: %v", err)
	}

	if delResp.Data.DeletedWorkspaceID != teamWsID {
		t.Errorf("deletedWorkspaceId 預期 %s，實際 %s", teamWsID, delResp.Data.DeletedWorkspaceID)
	}
	if delResp.Data.DeletedWorkspaceName != "可刪除專案區" {
		t.Errorf("deletedWorkspaceName 預期 可刪除專案區，實際 %s", delResp.Data.DeletedWorkspaceName)
	}
	if delResp.Data.FallbackWorkspaceID != owner.WorkspaceID {
		t.Errorf("fallbackWorkspaceId 預期 %s，實際 %s", owner.WorkspaceID, delResp.Data.FallbackWorkspaceID)
	}
	if delResp.Data.FallbackWorkspaceName == "" {
		t.Errorf("fallbackWorkspaceName 不應為空")
	}

	// 驗證新 JWT 指向回退根工作區且攜帶最新 TokenVersion
	newClaims, err := ValidateActiveToken(tempDir, delResp.Data.Token)
	if err != nil {
		t.Fatalf("刪除後簽發的新 JWT 驗證失敗: %v", err)
	}
	if newClaims.WorkspaceID != owner.WorkspaceID {
		t.Errorf("新 JWT WorkspaceID 預期 %s，實際 %s", owner.WorkspaceID, newClaims.WorkspaceID)
	}
	if newClaims.TokenVersion != expectedTokenVersion {
		t.Errorf("新 JWT TokenVersion 預期 %d，實際 %d", expectedTokenVersion, newClaims.TokenVersion)
	}

	// 驗證本地磁碟目錄已徹底刪除
	if _, statErr := os.Stat(filepath.Join(tempDir, "workspaces", teamWsID)); !os.IsNotExist(statErr) {
		t.Errorf("已刪除工作區磁碟目錄仍存在: statErr=%v", statErr)
	}

	// 驗證公開 Slug 歸屬已釋放（可供他人重新認領），且他人公開 Slug 完好無損
	if err := claimPublicSlug(tempDir, owner.WorkspaceID, "doc-root-keep", "team-public-slug"); err != nil {
		t.Errorf("已刪除工作區的公開 Slug 應已釋放，但重新認領失敗: %v", err)
	}
	if err := claimPublicSlug(tempDir, owner.WorkspaceID, "doc-root-keep", "stranger-public-slug"); err == nil {
		t.Errorf("他人工作區的公開 Slug 不應被誤釋放")
	}

	// 驗證全體成員（owner 與受邀 editor）的 users.json 皆已移除 teamWsID
	usersAfter, err := readUsersSnapshot(tempDir)
	if err != nil {
		t.Fatalf("讀取 users.json 失敗: %v", err)
	}
	for _, checkEmail := range []string{"owner@example.com", "editor@example.com"} {
		for _, ws := range usersAfter[checkEmail].Workspaces {
			if ws == teamWsID {
				t.Errorf("使用者 %s 的 Workspaces 仍殘留已刪除的 %s", checkEmail, teamWsID)
			}
		}
	}

	// 驗證以舊工作區路徑再查詢回 403/404
	metaReq := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+teamWsID+"/meta", nil)
	metaReq.Header.Set("Authorization", "Bearer "+delResp.Data.Token)
	metaRec := httptest.NewRecorder()
	r.ServeHTTP(metaRec, metaReq)
	if metaRec.Code != http.StatusForbidden && metaRec.Code != http.StatusNotFound {
		t.Errorf("查詢已刪除工作區應回 403 或 404，實際=%d body=%s", metaRec.Code, metaRec.Body.String())
	}

	// 驗證默認根工作區與他人工作區本地資料絲毫無損
	if !storage.FileExists(filepath.Join(tempDir, "workspaces", owner.WorkspaceID, "docs", "doc-root-keep.json")) {
		t.Errorf("Owner 默認根工作區文件不應受損")
	}
	if !storage.FileExists(filepath.Join(tempDir, "workspaces", stranger.WorkspaceID, "docs", "doc-stranger-keep.json")) {
		t.Errorf("Stranger 工作區文件不應受損")
	}

	// 等待背景 goroutine 完成 R2 清理並驗證隔離安全性
	ownerKey := publish.SanitizeEmailKey("owner@example.com")
	teamR2Prefix := "users/" + ownerKey + "/workspaces/" + publish.SanitizeSlug(teamWsID) + "/"
	teamSiteKey := "sites/" + publish.SanitizeSlug(teamWsID) + "/index.html"
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		mockS3.Lock()
		hasTeamObj := false
		for k := range mockS3.Uploaded {
			if strings.HasPrefix(k, teamR2Prefix) || k == teamSiteKey || k == "team-public-slug.html" {
				hasTeamObj = true
				break
			}
		}
		mockS3.Unlock()
		if !hasTeamObj {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}

	mockS3.Lock()
	defer mockS3.Unlock()
	for k := range mockS3.Uploaded {
		if strings.HasPrefix(k, teamR2Prefix) || k == teamSiteKey || k == "team-public-slug.html" {
			t.Errorf("R2 仍殘留已刪除工作區物件: %s", k)
		}
	}
	if _, ok := mockS3.Uploaded["system/users.json"]; !ok {
		t.Errorf("R2 系統檔 system/users.json 不應被刪除")
	}
	if _, ok := mockS3.Uploaded["sites/"+publish.SanitizeSlug(owner.WorkspaceID)+"/index.html"]; !ok {
		t.Errorf("R2 Owner 根工作區站點不應被刪除")
	}
	if _, ok := mockS3.Uploaded["stranger-public-slug.html"]; !ok {
		t.Errorf("R2 他人工作區公開頁不應被刪除")
	}
}

// 測試 3：Owner 嘗試刪除「帳號默認根工作區」被後端嚴格拒絕（400），資料完好無損
func TestDeleteWorkspace_OwnerCannotDeleteDefaultRootWorkspace(t *testing.T) {
	r, tempDir, _, _ := setupWorkspaceDeleteTestRouter(t)
	defer os.RemoveAll(tempDir)

	owner := registerUserViaRouter(t, r, "root-guard@example.com", "secret123")

	// 即使新建了另一個團隊工作區，仍嚴禁刪除帳號默認根工作區
	_, _ = createWorkspaceViaRouter(t, r, owner.Token, "第二工作區", "team")

	delReq := httptest.NewRequest(http.MethodDelete, "/api/v1/workspaces/"+owner.WorkspaceID, nil)
	delReq.Header.Set("Authorization", "Bearer "+owner.Token)
	delRec := httptest.NewRecorder()
	r.ServeHTTP(delRec, delReq)

	if delRec.Code != http.StatusBadRequest {
		t.Fatalf("刪除默認根工作區預期 400，實際=%d body=%s", delRec.Code, delRec.Body.String())
	}
	if !strings.Contains(delRec.Body.String(), "無法刪除帳號預設根工作區") {
		t.Errorf("預期錯誤訊息包含「無法刪除帳號預設根工作區」，實際=%s", delRec.Body.String())
	}

	// 確認磁碟目錄與 meta.json 完好無損
	if !storage.FileExists(filepath.Join(tempDir, "workspaces", owner.WorkspaceID, "meta.json")) {
		t.Fatalf("默認根工作區 meta.json 被意外刪除")
	}
}

// 測試 4：非 owner（editor、viewer、外部陌生帳號）呼叫 DELETE /api/v1/workspaces/{ws} 皆被嚴格拒絕（403）
func TestDeleteWorkspace_NonOwnerForbidden(t *testing.T) {
	r, tempDir, _, _ := setupWorkspaceDeleteTestRouter(t)
	defer os.RemoveAll(tempDir)

	owner := registerUserViaRouter(t, r, "owner-acl@example.com", "secret123")
	editor := registerUserViaRouter(t, r, "editor-acl@example.com", "secret123")
	viewer := registerUserViaRouter(t, r, "viewer-acl@example.com", "secret123")
	stranger := registerUserViaRouter(t, r, "stranger-acl@example.com", "secret123")

	teamWsID, teamToken := createWorkspaceViaRouter(t, r, owner.Token, "受保護團隊區", "team")
	editorTeamTok := inviteAndAcceptViaRouter(t, r, teamToken, teamWsID, "editor-acl@example.com", "editor", editor.Token)
	viewerTeamTok := inviteAndAcceptViaRouter(t, r, teamToken, teamWsID, "viewer-acl@example.com", "viewer", viewer.Token)

	cases := []struct {
		name  string
		token string
	}{
		{name: "editor 成員", token: editorTeamTok},
		{name: "viewer 成員", token: viewerTeamTok},
		{name: "外部陌生帳號", token: stranger.Token},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodDelete, "/api/v1/workspaces/"+teamWsID, nil)
			req.Header.Set("Authorization", "Bearer "+tc.token)
			rec := httptest.NewRecorder()
			r.ServeHTTP(rec, req)

			if rec.Code != http.StatusForbidden {
				t.Fatalf("%s 嘗試刪除工作區應回 403，實際=%d body=%s", tc.name, rec.Code, rec.Body.String())
			}
		})
	}

	// 驗證磁碟目錄完好無損
	if !storage.FileExists(filepath.Join(tempDir, "workspaces", teamWsID, "meta.json")) {
		t.Fatalf("非 owner 拒絕刪除後，工作區 meta.json 應保持完好無損")
	}
}

// 測試 5：R2Publisher.DeleteKeysByPrefix 安全防呆與精準前綴隔離（絕不傷及系統鍵與兄弟工作區）
func TestR2DeleteKeysByPrefix_SafetyGuards(t *testing.T) {
	tempDir, publisher, mockS3 := setupExtendedTestEnv(t)
	defer os.RemoveAll(tempDir)

	ctx := context.Background()
	seedKeys := []string{
		"system/users.json",
		"users/alice@test.com/profile.json",
		"users/alice@test.com/workspaces/ws-a/meta.json",
		"users/alice@test.com/workspaces/ws-a/docs/d1.json",
		"users/alice@test.com/workspaces/ws-a2/meta.json",
		"sites/ws-a/index.html",
		"sites/ws-a2/index.html",
	}
	for _, k := range seedKeys {
		_ = publisher.PutRawObject(ctx, k, "application/octet-stream", []byte("data"))
	}

	dangerousPrefixes := []string{
		"",
		"/",
		"   ",
		"users",
		"/users/",
		"sites",
		"system",
		"system/users.json",
		"SYSTEM/backups",
		"users/../sites/ws-a",
		"users/ /workspaces/ws-a",
	}
	for _, p := range dangerousPrefixes {
		if err := publisher.DeleteKeysByPrefix(ctx, p); err == nil {
			t.Errorf("危險前綴 %q 應被 DeleteKeysByPrefix 拒絕，但卻回傳 nil", p)
		}
	}

	// 合法精準刪除 ws-a，不得影響 ws-a2、profile.json 或 system/users.json
	if err := publisher.DeleteKeysByPrefix(ctx, "users/alice@test.com/workspaces/ws-a"); err != nil {
		t.Fatalf("合法刪除 ws-a 前綴失敗: %v", err)
	}
	if err := publisher.DeleteKeysByPrefix(ctx, "sites/ws-a"); err != nil {
		t.Fatalf("合法刪除 sites/ws-a 前綴失敗: %v", err)
	}

	mockS3.Lock()
	defer mockS3.Unlock()
	for _, mustGone := range []string{
		"users/alice@test.com/workspaces/ws-a/meta.json",
		"users/alice@test.com/workspaces/ws-a/docs/d1.json",
		"sites/ws-a/index.html",
	} {
		if _, exists := mockS3.Uploaded[mustGone]; exists {
			t.Errorf("預期已被刪除的 R2 Key 仍存在: %s", mustGone)
		}
	}
	for _, mustStay := range []string{
		"system/users.json",
		"users/alice@test.com/profile.json",
		"users/alice@test.com/workspaces/ws-a2/meta.json",
		"sites/ws-a2/index.html",
	} {
		if _, exists := mockS3.Uploaded[mustStay]; !exists {
			t.Errorf("不應受影響的 R2 Key 被誤刪: %s", mustStay)
		}
	}
}
