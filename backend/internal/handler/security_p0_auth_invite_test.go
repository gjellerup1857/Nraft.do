package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/email"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

func setupSecurityP0Router(t *testing.T, tempDir string, authH *AuthHandler, wsH *WorkspaceHandler) *chi.Mux {
	t.Helper()
	if authH == nil {
		authH = &AuthHandler{DataDir: tempDir}
	}
	if wsH == nil {
		wsH = &WorkspaceHandler{DataDir: tempDir}
	}
	docH := &DocHandler{DataDir: tempDir}
	syncH := &SyncHandler{DataDir: tempDir, DocHandler: docH}
	pluginH := &PluginHandler{DataDir: tempDir, AllowLoopbackForTest: true}
	mcpH := &MCPHandler{DataDir: tempDir}

	r := chi.NewRouter()
	r.Post("/api/v1/auth/register", authH.Register)
	r.Post("/api/v1/auth/login", authH.Login)
	r.Post("/api/v1/auth/sso", authH.SSOLogin)
	r.Post("/api/v1/auth/google", authH.GoogleLogin)
	r.Post("/api/v1/workspaces/accept-invite", wsH.AcceptInvite)

	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddlewareWithRevocation(NewTokenVersionChecker(tempDir)))
		protected.Post("/api/v1/auth/revoke-sessions", authH.RevokeSessions)
		protected.Handle("/api/v1/mcp", mcpH)
		protected.Get("/api/v1/workspaces", wsH.ListWorkspaces)
		protected.Post("/api/v1/workspaces", wsH.CreateWorkspace)
		protected.Post("/api/v1/workspaces/switch", wsH.SwitchWorkspace)

		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(WorkspaceAccessMiddleware(tempDir))
			ws.Get("/members", wsH.GetMembers)
			ws.Post("/invite", wsH.InviteMember)
			ws.Delete("/members/{email}", wsH.RemoveMember)
			ws.Get("/meta", docH.GetMeta)
			ws.Put("/settings", syncH.UpdateSettings)
			ws.Put("/plugins", pluginH.UpdatePlugins)
			ws.Get("/docs/{id}", docH.GetDoc)
			ws.Put("/docs/{id}", docH.SaveDoc)
		})
	})

	return r
}

func extractInviteTokenFromLink(t *testing.T, magicLink string) string {
	t.Helper()
	idx := strings.Index(magicLink, "token=")
	if idx == -1 {
		t.Fatalf("magicLink 缺少 token= 參數: %q", magicLink)
	}
	return magicLink[idx+len("token="):]
}

// [C-01] 工作區邀請 Magic Link 嚴禁免密接管既有帳號，且未授權嘗試絕不可消耗受害者邀請 Token
func TestSecurityP0Auth_C01_AcceptInviteBlocksExistingAccountTakeoverAndPreservesToken(t *testing.T) {
	tempDir := t.TempDir()
	r := setupSecurityP0Router(t, tempDir, nil, nil)

	victimTok, victimWs, _ := registerTestUser(t, r, "victim-c01@example.com", "VictimPass123!")
	attackerTok, attackerWs, _ := registerTestUser(t, r, "attacker-c01@evil.com", "AttackerPass123!")

	// 受害者在自己私有空間存入機密筆記
	secretDoc, _ := json.Marshal(model.Document{
		ID:     "doc-victim-secret",
		Title:  "受害者機密",
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "TOP_SECRET_VICTIM_NOTE"}},
	})
	reqSave := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+victimWs+"/docs/doc-victim-secret", bytes.NewReader(secretDoc))
	reqSave.Header.Set("Authorization", "Bearer "+victimTok)
	r.ServeHTTP(httptest.NewRecorder(), reqSave)

	// 攻擊者邀請受害者的已註冊信箱加入攻擊者工作區
	invBody, _ := json.Marshal(map[string]string{"email": "victim-c01@example.com", "role": "editor"})
	reqInv := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+attackerWs+"/invite", bytes.NewReader(invBody))
	reqInv.Header.Set("Authorization", "Bearer "+attackerTok)
	recInv := httptest.NewRecorder()
	r.ServeHTTP(recInv, reqInv)
	if recInv.Code != http.StatusOK {
		t.Fatalf("邀請失敗: %d %s", recInv.Code, recInv.Body.String())
	}

	var invResp struct {
		Data struct {
			MagicLink    string `json:"magicLink"`
			RequiresAuth bool   `json:"requiresAuth"`
		} `json:"data"`
	}
	if err := json.Unmarshal(recInv.Body.Bytes(), &invResp); err != nil {
		t.Fatalf("解析邀請回應失敗: %v", err)
	}
	if !invResp.Data.RequiresAuth {
		t.Errorf("對既有已註冊帳號發起邀請應回傳 requiresAuth=true")
	}
	inviteToken := extractInviteTokenFromLink(t, invResp.Data.MagicLink)
	acceptPayload, _ := json.Marshal(map[string]string{"token": inviteToken})

	// 1. 攻擊者未攜帶登入 JWT 直接呼叫 AcceptInvite -> 必回 401 且 requiresAuth: true
	reqUnauth := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/accept-invite", bytes.NewReader(acceptPayload))
	recUnauth := httptest.NewRecorder()
	r.ServeHTTP(recUnauth, reqUnauth)
	if recUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("未認證呼叫 AcceptInvite 接管既有帳號應回 401，實際: %d (%s)", recUnauth.Code, recUnauth.Body.String())
	}
	var errResp map[string]interface{}
	_ = json.Unmarshal(recUnauth.Body.Bytes(), &errResp)
	if reqAuth, _ := errResp["requiresAuth"].(bool); !reqAuth {
		t.Errorf("401 回應應含 requiresAuth=true，實際: %s", recUnauth.Body.String())
	}

	// 2. 攻擊者攜帶「自己的」有效 JWT 嘗試接受受害者邀請 -> 必回 401 且不可接管
	reqWrongUser := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/accept-invite", bytes.NewReader(acceptPayload))
	reqWrongUser.Header.Set("Authorization", "Bearer "+attackerTok)
	recWrongUser := httptest.NewRecorder()
	r.ServeHTTP(recWrongUser, reqWrongUser)
	if recWrongUser.Code != http.StatusUnauthorized {
		t.Fatalf("非本人攜帶自己 JWT 接受他人邀請應回 401，實際: %d (%s)", recWrongUser.Code, recWrongUser.Body.String())
	}

	// 3. 受害者撤銷舊工作階段後，攜帶已撤銷的舊 JWT 嘗試接受邀請 -> 必回 401
	reqRevoke := httptest.NewRequest(http.MethodPost, "/api/v1/auth/revoke-sessions", strings.NewReader(`{"keepCurrentSession":true}`))
	reqRevoke.Header.Set("Authorization", "Bearer "+victimTok)
	recRevoke := httptest.NewRecorder()
	r.ServeHTTP(recRevoke, reqRevoke)
	if recRevoke.Code != http.StatusOK {
		t.Fatalf("撤銷工作階段失敗: %d %s", recRevoke.Code, recRevoke.Body.String())
	}
	var revokeResp struct {
		Data struct {
			Token string `json:"token"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recRevoke.Body.Bytes(), &revokeResp)
	victimFreshTok := revokeResp.Data.Token

	reqStaleTok := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/accept-invite", bytes.NewReader(acceptPayload))
	reqStaleTok.Header.Set("Authorization", "Bearer "+victimTok)
	recStaleTok := httptest.NewRecorder()
	r.ServeHTTP(recStaleTok, reqStaleTok)
	if recStaleTok.Code != http.StatusUnauthorized {
		t.Fatalf("已撤銷 JWT 嘗試接受邀請應回 401，實際: %d (%s)", recStaleTok.Code, recStaleTok.Body.String())
	}

	// 4. 驗證前面三次非法嘗試均未消耗受害者的邀請 Token
	var metaBefore model.WorkspaceMeta
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", attackerWs, "meta.json"), &metaBefore)
	if len(metaBefore.ActiveInviteTokens) != 1 {
		t.Fatalf("未授權嘗試不得消耗邀請 Token，預期剩餘 1 筆 ActiveInviteTokens，實際: %+v", metaBefore.ActiveInviteTokens)
	}

	// 5. 受害者本人攜帶有效新 JWT 接受邀請 -> 回 200 並消耗邀請 Token
	reqOwnerAccept := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/accept-invite", bytes.NewReader(acceptPayload))
	reqOwnerAccept.Header.Set("Authorization", "Bearer "+victimFreshTok)
	recOwnerAccept := httptest.NewRecorder()
	r.ServeHTTP(recOwnerAccept, reqOwnerAccept)
	if recOwnerAccept.Code != http.StatusOK {
		t.Fatalf("受害者本人攜帶有效 JWT 接受邀請預期 200，實際: %d (%s)", recOwnerAccept.Code, recOwnerAccept.Body.String())
	}

	// 6. 已消耗之邀請 Token 再次重放 -> 必回 401
	reqReplay := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/accept-invite", bytes.NewReader(acceptPayload))
	reqReplay.Header.Set("Authorization", "Bearer "+victimFreshTok)
	recReplay := httptest.NewRecorder()
	r.ServeHTTP(recReplay, reqReplay)
	if recReplay.Code != http.StatusUnauthorized {
		t.Fatalf("已消耗的邀請 Token 重放應回 401，實際: %d (%s)", recReplay.Code, recReplay.Body.String())
	}
}

// [M-03] 成員降權／重發邀請立即撤銷舊未消耗邀請 Token，且 AcceptInvite 強制要求 ActiveInviteTokens 登記
func TestSecurityP0Auth_M03_InviteRoleDowngradeRevokesOldTokensAndRequiresActiveJTI(t *testing.T) {
	tempDir := t.TempDir()
	r := setupSecurityP0Router(t, tempDir, nil, nil)

	ownerTok, ownerWs, _ := registerTestUser(t, r, "owner-m03@example.com", "OwnerPass123!")
	inviteeEmail := "new-member-m03@example.com"

	// 1. 先邀請為 editor，取得舊邀請連結（不消耗）
	invEditorBody, _ := json.Marshal(map[string]string{"email": inviteeEmail, "role": "editor"})
	reqInv1 := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+ownerWs+"/invite", bytes.NewReader(invEditorBody))
	reqInv1.Header.Set("Authorization", "Bearer "+ownerTok)
	recInv1 := httptest.NewRecorder()
	r.ServeHTTP(recInv1, reqInv1)
	if recInv1.Code != http.StatusOK {
		t.Fatalf("第一次邀請失敗: %d %s", recInv1.Code, recInv1.Body.String())
	}
	var inv1Resp struct {
		Data struct {
			MagicLink string `json:"magicLink"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recInv1.Body.Bytes(), &inv1Resp)
	oldEditorToken := extractInviteTokenFromLink(t, inv1Resp.Data.MagicLink)

	// 2. Owner 將該成員降權為 viewer -> 必須立即撤銷舊 editor 邀請 Token
	invViewerBody, _ := json.Marshal(map[string]string{"email": inviteeEmail, "role": "viewer"})
	reqInv2 := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+ownerWs+"/invite", bytes.NewReader(invViewerBody))
	reqInv2.Header.Set("Authorization", "Bearer "+ownerTok)
	recInv2 := httptest.NewRecorder()
	r.ServeHTTP(recInv2, reqInv2)
	if recInv2.Code != http.StatusOK {
		t.Fatalf("降權邀請失敗: %d %s", recInv2.Code, recInv2.Body.String())
	}
	var inv2Resp struct {
		Data struct {
			MagicLink string `json:"magicLink"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recInv2.Body.Bytes(), &inv2Resp)
	newViewerToken := extractInviteTokenFromLink(t, inv2Resp.Data.MagicLink)

	// 3. 嘗試以舊 editor Token 繞過降權 -> 必回 401
	oldPayload, _ := json.Marshal(map[string]string{"token": oldEditorToken})
	reqOld := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/accept-invite", bytes.NewReader(oldPayload))
	recOld := httptest.NewRecorder()
	r.ServeHTTP(recOld, reqOld)
	if recOld.Code != http.StatusUnauthorized {
		t.Fatalf("降權後使用舊 editor 邀請 Token 必須回 401，實際: %d (%s)", recOld.Code, recOld.Body.String())
	}

	// 4. 嘗試以未登記於 ActiveInviteTokens 的有效簽章邀請 Token -> 必回 401
	unregisteredTok, err := auth.GenerateInviteToken(ownerWs, "空間", "owner-m03@example.com", "Owner", inviteeEmail, "editor")
	if err != nil {
		t.Fatalf("產生測試邀請 Token 失敗: %v", err)
	}
	unregPayload, _ := json.Marshal(map[string]string{"token": unregisteredTok})
	reqUnreg := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/accept-invite", bytes.NewReader(unregPayload))
	recUnreg := httptest.NewRecorder()
	r.ServeHTTP(recUnreg, reqUnreg)
	if recUnreg.Code != http.StatusUnauthorized {
		t.Fatalf("未登記於 ActiveInviteTokens 的邀請 Token 必須回 401，實際: %d (%s)", recUnreg.Code, recUnreg.Body.String())
	}

	// 5. 使用最新 viewer Token 接受邀請 -> 200 且成員角色必為 viewer
	newPayload, _ := json.Marshal(map[string]string{"token": newViewerToken})
	reqNew := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/accept-invite", bytes.NewReader(newPayload))
	recNew := httptest.NewRecorder()
	r.ServeHTTP(recNew, reqNew)
	if recNew.Code != http.StatusOK {
		t.Fatalf("最新 viewer Token 接受邀請預期 200，實際: %d (%s)", recNew.Code, recNew.Body.String())
	}

	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", ownerWs, "meta.json"), &meta)
	for _, m := range meta.Members {
		if strings.EqualFold(m.Email, inviteeEmail) && m.Role != "viewer" {
			t.Fatalf("成員角色預期維持 viewer，實際被提權為: %q", m.Role)
		}
	}
}

// [H-S11] RemoveMember 競態下絕不得透過 evaluateWorkspaceUserRole 復活成 editor，且支援 URL 編碼信箱移除
func TestSecurityP0Auth_HS11_RemoveMemberPreventsRoleResurrectionAndURLEncodedEmail(t *testing.T) {
	tempDir := t.TempDir()
	r := setupSecurityP0Router(t, tempDir, nil, nil)

	ownerTok, ownerWs, _ := registerTestUser(t, r, "owner-hs11@example.com", "OwnerPass123!")
	_, _, _ = registerTestUser(t, r, "bob+tag@example.com", "BobPass123!")

	// Owner 邀請 bob+tag@example.com 為 viewer
	invBody, _ := json.Marshal(map[string]string{"email": "bob+tag@example.com", "role": "viewer"})
	reqInv := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+ownerWs+"/invite", bytes.NewReader(invBody))
	reqInv.Header.Set("Authorization", "Bearer "+ownerTok)
	if rec := httptest.NewRecorder(); func() int { r.ServeHTTP(rec, reqInv); return rec.Code }() != http.StatusOK {
		t.Fatalf("邀請 bob+tag 失敗")
	}

	// 1. 透過 URL 編碼路徑移除含 '+' 與 '@' 的成員信箱
	encodedEmail := url.PathEscape("bob+tag@example.com")
	reqRm := httptest.NewRequest(http.MethodDelete, "/api/v1/workspaces/"+ownerWs+"/members/"+encodedEmail, nil)
	reqRm.Header.Set("Authorization", "Bearer "+ownerTok)
	recRm := httptest.NewRecorder()
	r.ServeHTTP(recRm, reqRm)
	if recRm.Code != http.StatusOK {
		t.Fatalf("移除 URL 編碼信箱成員預期 200，實際: %d (%s)", recRm.Code, recRm.Body.String())
	}

	// 確認 meta.Members 已徹底移除 bob+tag@example.com
	var metaAfterRm model.WorkspaceMeta
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", ownerWs, "meta.json"), &metaAfterRm)
	for _, m := range metaAfterRm.Members {
		if strings.EqualFold(m.Email, "bob+tag@example.com") {
			t.Fatalf("RemoveMember 未成功解碼並移除 bob+tag@example.com")
		}
	}

	// 2. 模擬競態窗口：meta.json 已移除 bob，但 users.json 中 bob.Workspaces 仍殘留 ownerWs
	users, _ := readUsersSnapshot(tempDir)
	bobUser := users["bob+tag@example.com"]
	bobUser.Workspaces = append(bobUser.Workspaces, ownerWs)
	users["bob+tag@example.com"] = bobUser
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "users.json"), users)

	// 判定角色必為 ""，絕不可復活進 meta.Members 或提權成 editor
	role, _, _ := GetWorkspaceUserRole(tempDir, bobUser.ID, ownerWs)
	if role != "" {
		t.Fatalf("嚴重權限復活漏洞：已被移出 meta.Members 的成員僅因 users.Workspaces 殘留竟復活取得角色 %q", role)
	}
	var metaAfterCheck model.WorkspaceMeta
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", ownerWs, "meta.json"), &metaAfterCheck)
	for _, m := range metaAfterCheck.Members {
		if strings.EqualFold(m.Email, "bob+tag@example.com") {
			t.Fatalf("嚴重漏洞：GetWorkspaceUserRole 竟將已移除成員自動補寫回 meta.Members！")
		}
	}
}

// [H-S02 & M-04] FilterMetaForUser 剝除敏感憑證與內部管理欄位；GetMembers / ListWorkspaces 隔離外部協作者
func TestSecurityP0Auth_HS02_And_M04_MetaSanitizationAndMemberIsolation(t *testing.T) {
	tempDir := t.TempDir()
	r := setupSecurityP0Router(t, tempDir, nil, nil)

	ownerTok, ownerWs, _ := registerTestUser(t, r, "owner-hs02@example.com", "OwnerPass123!")
	viewerTok, _, _ := registerTestUser(t, r, "viewer-hs02@example.com", "ViewerPass123!")
	extTok, _, _ := registerTestUser(t, r, "ext-collab@example.com", "ExtPass123!")

	// Owner 寫入敏感設定、自訂插件秘密、並邀請 viewer（使 ActiveInviteTokens 有值）
	settingsBody := `{"aiProvider":"openrouter","aiKey":"sk-or-top-secret-key","cfApiToken":"cf-secret-token-xyz"}`
	reqSet := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+ownerWs+"/settings", strings.NewReader(settingsBody))
	reqSet.Header.Set("Authorization", "Bearer "+ownerTok)
	r.ServeHTTP(httptest.NewRecorder(), reqSet)

	plugBody, _ := json.Marshal(map[string]interface{}{
		"customPlugins": []model.CustomPluginManifest{
			{
				ID: "p-secret", Name: "Hook", Version: "1.0.0", Category: "export",
				Description: "desc", WebhookURL: "https://example.com/hook", WebhookSecret: "WH_SECRET_999",
			},
		},
	})
	reqPlug := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+ownerWs+"/plugins", bytes.NewReader(plugBody))
	reqPlug.Header.Set("Authorization", "Bearer "+ownerTok)
	r.ServeHTTP(httptest.NewRecorder(), reqPlug)

	invBody, _ := json.Marshal(map[string]string{"email": "viewer-hs02@example.com", "role": "viewer"})
	reqInv := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+ownerWs+"/invite", bytes.NewReader(invBody))
	reqInv.Header.Set("Authorization", "Bearer "+ownerTok)
	r.ServeHTTP(httptest.NewRecorder(), reqInv)

	// 分享單篇文章給外部協作者 ext-collab@example.com
	docBody, _ := json.Marshal(model.Document{
		ID: "doc-ext-shared", Title: "對外共享單篇",
		CollaborationMode: "collaborators_edit",
		Collaborators:     []model.DocCollaborator{{Email: "ext-collab@example.com", Role: "viewer"}},
		Blocks:            []model.Block{{ID: "b1", Type: "paragraph", Content: "公開給 ext 的內容"}},
	})
	reqDoc := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+ownerWs+"/docs/doc-ext-shared", bytes.NewReader(docBody))
	reqDoc.Header.Set("Authorization", "Bearer "+ownerTok)
	r.ServeHTTP(httptest.NewRecorder(), reqDoc)

	// 1. Owner GET /meta：不得洩漏 activeInviteTokens / revokedInviteTokens / memberRevokedAfter，但保留自身設定
	reqOwnerMeta := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+ownerWs+"/meta", nil)
	reqOwnerMeta.Header.Set("Authorization", "Bearer "+ownerTok)
	recOwnerMeta := httptest.NewRecorder()
	r.ServeHTTP(recOwnerMeta, reqOwnerMeta)
	if recOwnerMeta.Code != http.StatusOK {
		t.Fatalf("Owner GET /meta 失敗: %d", recOwnerMeta.Code)
	}
	ownerBody := recOwnerMeta.Body.String()
	if strings.Contains(ownerBody, "activeInviteTokens") || strings.Contains(ownerBody, "revokedInviteTokens") || strings.Contains(ownerBody, "memberRevokedAfter") {
		t.Errorf("Owner GET /meta 不應洩漏伺服器內部邀請追蹤欄位: %s", ownerBody)
	}
	if !strings.Contains(ownerBody, "sk-or-top-secret-key") {
		t.Errorf("Owner 自身應可讀取工作區 AIKey")
	}

	// 2. Viewer GET /meta：必須剝除 AIKey、CFAPIToken、WebhookSecret 與內部邀請欄位
	reqViewerMeta := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+ownerWs+"/meta", nil)
	reqViewerMeta.Header.Set("Authorization", "Bearer "+viewerTok)
	recViewerMeta := httptest.NewRecorder()
	r.ServeHTTP(recViewerMeta, reqViewerMeta)
	if recViewerMeta.Code != http.StatusOK {
		t.Fatalf("Viewer GET /meta 失敗: %d", recViewerMeta.Code)
	}
	viewerBody := recViewerMeta.Body.String()
	for _, secret := range []string{"sk-or-top-secret-key", "cf-secret-token-xyz", "WH_SECRET_999", "activeInviteTokens"} {
		if strings.Contains(viewerBody, secret) {
			t.Errorf("嚴重外洩：Viewer GET /meta 暴露了敏感資訊 %q", secret)
		}
	}

	// 3. 外部單篇協作者 GET /meta：必須清空 Settings 與 Members
	reqExtMeta := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+ownerWs+"/meta", nil)
	reqExtMeta.Header.Set("Authorization", "Bearer "+extTok)
	recExtMeta := httptest.NewRecorder()
	r.ServeHTTP(recExtMeta, reqExtMeta)
	if recExtMeta.Code != http.StatusOK {
		t.Fatalf("外部單篇協作者 GET /meta 預期 200，實際: %d (%s)", recExtMeta.Code, recExtMeta.Body.String())
	}
	extBody := recExtMeta.Body.String()
	for _, leak := range []string{"sk-or-top-secret-key", "cf-secret-token-xyz", "WH_SECRET_999", "viewer-hs02@example.com", "activeInviteTokens"} {
		if strings.Contains(extBody, leak) {
			t.Errorf("嚴重外洩：外部協作者 GET /meta 暴露了 %q", leak)
		}
	}

	// 4. [M-04] 外部單篇協作者呼叫 GET /members 必回 403
	reqExtMembers := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+ownerWs+"/members", nil)
	reqExtMembers.Header.Set("Authorization", "Bearer "+extTok)
	recExtMembers := httptest.NewRecorder()
	r.ServeHTTP(recExtMembers, reqExtMembers)
	if recExtMembers.Code != http.StatusForbidden {
		t.Fatalf("外部單篇協作者呼叫 GET /members 預期 403，實際: %d (%s)", recExtMembers.Code, recExtMembers.Body.String())
	}

	// 5. [M-04] 外部單篇協作者呼叫 GET /api/v1/workspaces 不得看到目標工作區成員名單
	reqExtList := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces", nil)
	reqExtList.Header.Set("Authorization", "Bearer "+extTok)
	recExtList := httptest.NewRecorder()
	r.ServeHTTP(recExtList, reqExtList)
	var wsListResp struct {
		Data []model.WorkspaceItem `json:"data"`
	}
	_ = json.Unmarshal(recExtList.Body.Bytes(), &wsListResp)
	foundOwnerWs := false
	for _, item := range wsListResp.Data {
		if item.ID == ownerWs {
			foundOwnerWs = true
			if len(item.Members) != 0 || item.MemberCount != 0 {
				t.Errorf("外部單篇協作者在 ListWorkspaces 不應窺視成員名單，實際 count=%d members=%+v", item.MemberCount, item.Members)
			}
		}
	}
	if !foundOwnerWs {
		t.Errorf("外部單篇協作者在 ListWorkspaces 應可見受邀共享的工作區項目")
	}
}

// [H-S09] JWT Audience 隔離、演算法/exp/iss/userId 強檢，及 ResolveUserByID 禁止寫入孤兒帳號至磁碟
func TestSecurityP0Auth_HS09_JWTHardeningAndNoOrphanDiskWrite(t *testing.T) {
	// 1. Invite Token 絕不可當 Auth Token 使用
	invTok, _, err := auth.GenerateInviteTokenWithID("ws-1", "Space", "a@b.com", "A", "c@d.com", "editor")
	if err != nil {
		t.Fatalf("GenerateInviteTokenWithID 失敗: %v", err)
	}
	if _, err := auth.ValidateToken(invTok); err == nil {
		t.Fatalf("嚴重漏洞：Invite Token 竟然通過了 auth.ValidateToken！")
	}

	// 2. Auth Token 絕不可當 Invite Token 使用
	authTok, err := auth.GenerateToken("usr-123", "ws-1")
	if err != nil {
		t.Fatalf("GenerateToken 失敗: %v", err)
	}
	if _, err := auth.ValidateInviteToken(authTok); err == nil {
		t.Fatalf("嚴重漏洞：Auth Token 竟然通過了 auth.ValidateInviteToken！")
	}

	// 3. 空 userId Token 必被拒絕
	emptyUserTok, err := auth.GenerateToken("", "ws-1")
	if err != nil {
		t.Fatalf("GenerateToken('') 失敗: %v", err)
	}
	if _, err := auth.ValidateToken(emptyUserTok); err == nil {
		t.Fatalf("空 userId 的 Auth Token 應被拒絕")
	}

	// 4. 驗證錯誤演算法 (HS512)、無 exp、錯誤 iss 全數被拒絕
	secret := "test-jwt-hardening-secret-32-bytes-long!"
	auth.SetSecret(secret)
	badTokens := []struct {
		name   string
		method jwt.SigningMethod
		claims model.AuthClaims
	}{
		{
			name:   "HS512 algorithm rejected",
			method: jwt.SigningMethodHS512,
			claims: model.AuthClaims{
				UserID: "usr-1", WorkspaceID: "ws-1",
				RegisteredClaims: jwt.RegisteredClaims{
					Issuer: auth.JWTIssuer, Audience: jwt.ClaimStrings{auth.JWTAudienceAuth},
					ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour)),
				},
			},
		},
		{
			name:   "missing exp rejected",
			method: jwt.SigningMethodHS256,
			claims: model.AuthClaims{
				UserID: "usr-1", WorkspaceID: "ws-1",
				RegisteredClaims: jwt.RegisteredClaims{
					Issuer: auth.JWTIssuer, Audience: jwt.ClaimStrings{auth.JWTAudienceAuth},
				},
			},
		},
		{
			name:   "wrong issuer rejected",
			method: jwt.SigningMethodHS256,
			claims: model.AuthClaims{
				UserID: "usr-1", WorkspaceID: "ws-1",
				RegisteredClaims: jwt.RegisteredClaims{
					Issuer: "evil.issuer", Audience: jwt.ClaimStrings{auth.JWTAudienceAuth},
					ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour)),
				},
			},
		},
	}
	for _, tc := range badTokens {
		signed, signErr := jwt.NewWithClaims(tc.method, tc.claims).SignedString([]byte(secret))
		if signErr != nil {
			t.Fatalf("%s 簽署失敗: %v", tc.name, signErr)
		}
		if _, err := auth.ValidateToken(signed); err == nil {
			t.Errorf("%s: 預期 ValidateToken 拒絕，實際卻放行", tc.name)
		}
	}

	// 5. ResolveUserByID 查無 userID 時必回 nil 且絕不向磁碟 users.json 寫入孤兒帳號
	tempDir := t.TempDir()
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "users.json"), map[string]model.User{})
	u, emailOut := ResolveUserByID(tempDir, "usr-ghost-flood")
	if u != nil || emailOut != "" {
		t.Fatalf("未知 userID 應回 (nil, \"\")，實際: (%+v, %q)", u, emailOut)
	}
	usersAfter, _ := readUsersSnapshot(tempDir)
	if len(usersAfter) != 0 {
		t.Fatalf("ResolveUserByID 不得對磁碟 users.json 寫入孤兒帳號，實際: %+v", usersAfter)
	}
}

// [H-S10] Google OAuth iss 強檢、缺失 GOOGLE_CLIENT_ID 回 503、合併帳號防搶註、生產禁免憑證 SSO
func TestSecurityP0Auth_HS10_OAuthIssAudPreTakeoverAndProdSSOGuard(t *testing.T) {
	tempDir := t.TempDir()

	mockGoogle := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		tok := r.URL.Query().Get("id_token")
		switch tok {
		case "bad-iss":
			_ = json.NewEncoder(w).Encode(GoogleTokenInfo{
				Iss: "https://evil.example.com", Aud: "prod-client-id", Sub: "sub-1",
				Email: "victim-oauth@gmail.com", EmailVerified: "true", Name: "Victim",
			})
		case "missing-iss":
			_ = json.NewEncoder(w).Encode(GoogleTokenInfo{
				Iss: "", Aud: "prod-client-id", Sub: "sub-1",
				Email: "victim-oauth@gmail.com", EmailVerified: "true", Name: "Victim",
			})
		case "valid-victim-google":
			_ = json.NewEncoder(w).Encode(GoogleTokenInfo{
				Iss: "https://accounts.google.com", Aud: "prod-client-id", Sub: "sub-victim-real",
				Email: "victim-oauth@gmail.com", EmailVerified: "true", Name: "Real Victim",
			})
		default:
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error_description":"invalid"}`))
		}
	}))
	defer mockGoogle.Close()

	// 1. 生產嚴格模式且未設定 GOOGLE_CLIENT_ID -> 回 503
	strictNoClientAuth := &AuthHandler{
		DataDir:            tempDir,
		GoogleTokenInfoURL: mockGoogle.URL,
		EnforceProdChecks:  true,
	}
	t.Setenv("GOOGLE_CLIENT_ID", "")
	t.Setenv("ALLOW_UNVERIFIED_GOOGLE_AUD", "")
	rec503 := httptest.NewRecorder()
	strictNoClientAuth.GoogleLogin(rec503, httptest.NewRequest(http.MethodPost, "/api/v1/auth/google", strings.NewReader(`{"credential":"valid-victim-google"}`)))
	if rec503.Code != http.StatusServiceUnavailable {
		t.Fatalf("未設定 GOOGLE_CLIENT_ID 在嚴格模式應回 503，實際: %d (%s)", rec503.Code, rec503.Body.String())
	}

	// 2. 配置 GOOGLE_CLIENT_ID 後驗證 iss 強檢
	strictAuth := &AuthHandler{
		DataDir:            tempDir,
		GoogleTokenInfoURL: mockGoogle.URL,
		GoogleClientID:     "prod-client-id",
		EnforceProdChecks:  true,
	}
	r := setupSecurityP0Router(t, tempDir, strictAuth, nil)

	for _, cred := range []string{"bad-iss", "missing-iss"} {
		body, _ := json.Marshal(map[string]string{"credential": cred})
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/v1/auth/google", bytes.NewReader(body)))
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("GoogleLogin(%s) 預期 401，實際: %d (%s)", cred, rec.Code, rec.Body.String())
		}
	}

	// 3. 生產嚴格模式禁止無 OAuth Token 之 SSOLogin（即使為全新未註冊信箱）
	t.Setenv("ALLOW_DEV_UNVERIFIED_SSO", "")
	recNoTokSSO := httptest.NewRecorder()
	r.ServeHTTP(recNoTokSSO, httptest.NewRequest(http.MethodPost, "/api/v1/auth/sso", strings.NewReader(`{"provider":"google","email":"brandnew@example.com"}`)))
	if recNoTokSSO.Code != http.StatusUnauthorized {
		t.Fatalf("生產嚴格模式無 OAuth Token 的 SSOLogin 應回 401，實際: %d (%s)", recNoTokSSO.Code, recNoTokSSO.Body.String())
	}

	// 4. Pre-Account Takeover 防護：攻擊者先以密碼搶註 victim-oauth@gmail.com，受害者後以 Google OAuth 登入合併
	attackerOldTok, victimWs, _ := registerTestUser(t, r, "victim-oauth@gmail.com", "AttackerPass123!")

	recGoogle := httptest.NewRecorder()
	r.ServeHTTP(recGoogle, httptest.NewRequest(http.MethodPost, "/api/v1/auth/google", strings.NewReader(`{"credential":"valid-victim-google"}`)))
	if recGoogle.Code != http.StatusOK {
		t.Fatalf("受害者合法 GoogleLogin 預期 200，實際: %d (%s)", recGoogle.Code, recGoogle.Body.String())
	}
	var gResp struct {
		Data struct {
			Token string `json:"token"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recGoogle.Body.Bytes(), &gResp)
	victimNewTok := gResp.Data.Token

	// 4a. 攻擊者先前持有的舊 JWT 必須立即失效（401）
	reqStale := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+victimWs+"/meta", nil)
	reqStale.Header.Set("Authorization", "Bearer "+attackerOldTok)
	recStale := httptest.NewRecorder()
	r.ServeHTTP(recStale, reqStale)
	if recStale.Code != http.StatusUnauthorized {
		t.Fatalf("OAuth 合併帳號後，搶註者舊 JWT 必須回 401，實際: %d (%s)", recStale.Code, recStale.Body.String())
	}

	// 4b. 攻擊者事後以舊密碼登入必須回 401
	recOldPw := httptest.NewRecorder()
	r.ServeHTTP(recOldPw, httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", strings.NewReader(`{"email":"victim-oauth@gmail.com","password":"AttackerPass123!"}`)))
	if recOldPw.Code != http.StatusUnauthorized {
		t.Fatalf("OAuth 合併帳號後，搶註者舊密碼登入必須回 401，實際: %d (%s)", recOldPw.Code, recOldPw.Body.String())
	}

	// 4c. 受害者新 JWT 可正常存取
	reqFresh := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+victimWs+"/meta", nil)
	reqFresh.Header.Set("Authorization", "Bearer "+victimNewTok)
	recFresh := httptest.NewRecorder()
	r.ServeHTTP(recFresh, reqFresh)
	if recFresh.Code != http.StatusOK {
		t.Fatalf("受害者合併後新 JWT 存取工作區預期 200，實際: %d (%s)", recFresh.Code, recFresh.Body.String())
	}
}

// [Low] 認證輸入驗證、Login IP 速率限制、MCP UUID 文件 ID 與 Mailer 日誌/主旨安全加固
func TestSecurityP0Auth_Low_RegisterValidation_LoginRateLimit_MCPUUID_And_MailerHardening(t *testing.T) {
	tempDir := t.TempDir()
	authH := &AuthHandler{
		DataDir:              tempDir,
		EnforceProdChecks:    true,
		LoginRateLimitPerMin: 3,
	}
	r := setupSecurityP0Router(t, tempDir, authH, nil)

	// 1. Register 嚴格校驗 Email 格式與密碼長度（6~72 bytes）
	badRegs := []struct {
		name  string
		email string
		pw    string
	}{
		{"invalid email format", "not-an-email", "ValidPass123!"},
		{"display name email rejected", "Alice <alice@example.com>", "ValidPass123!"},
		{"short password in strict mode", "short@example.com", "12345"},
		{"over 72 bytes password rejected with 400 not 500", "long@example.com", strings.Repeat("A", 73)},
	}
	for _, tc := range badRegs {
		body, _ := json.Marshal(map[string]string{"email": tc.email, "password": tc.pw})
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/v1/auth/register", bytes.NewReader(body)))
		if rec.Code != http.StatusBadRequest {
			t.Errorf("%s: 預期 400，實際: %d (%s)", tc.name, rec.Code, rec.Body.String())
		}
	}

	// 超過 64KB body 必回 413
	hugeBody := `{"email":"big@example.com","password":"` + strings.Repeat("x", 70*1024) + `"}`
	recHuge := httptest.NewRecorder()
	r.ServeHTTP(recHuge, httptest.NewRequest(http.MethodPost, "/api/v1/auth/register", strings.NewReader(hugeBody)))
	if recHuge.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("超過 64KB 認證請求預期 413，實際: %d (%s)", recHuge.Code, recHuge.Body.String())
	}

	// 2. Login 速率限制（上限 3 次/分，第 4 次必回 429）
	for i := 1; i <= 4; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", strings.NewReader(`{"email":"nobody@example.com","password":"wrongpassword"}`))
		req.RemoteAddr = "203.0.113.10:54321"
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if i <= 3 && rec.Code != http.StatusUnauthorized {
			t.Fatalf("第 %d 次錯誤登入預期 401，實際: %d", i, rec.Code)
		}
		if i == 4 && rec.Code != http.StatusTooManyRequests {
			t.Fatalf("第 4 次登入應觸發速率限制 429，實際: %d (%s)", rec.Code, rec.Body.String())
		}
	}

	// 3. MCP create_document 應生成不可預測之 doc-<uuid> ID
	ownerTok, ownerWs, _ := registerTestUser(t, r, "mcp-uuid@example.com", "ValidPass123!")
	paramsBytes, _ := json.Marshal(map[string]interface{}{
		"name": "create_document",
		"arguments": map[string]interface{}{
			"workspace_id": ownerWs,
			"title":        "UUID 測試筆記",
			"content":      "hello",
		},
	})
	rpcBody, _ := json.Marshal(JSONRPCRequest{JSONRPC: "2.0", ID: 1, Method: "tools/call", Params: paramsBytes})
	reqMCP := httptest.NewRequest(http.MethodPost, "/api/v1/mcp", bytes.NewReader(rpcBody))
	reqMCP.Header.Set("Authorization", "Bearer "+ownerTok)
	recMCP := httptest.NewRecorder()
	r.ServeHTTP(recMCP, reqMCP)
	if recMCP.Code != http.StatusOK {
		t.Fatalf("MCP create_document 失敗: %d %s", recMCP.Code, recMCP.Body.String())
	}
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", ownerWs, "meta.json"), &meta)
	if len(meta.DocMeta) != 1 {
		t.Fatalf("預期建立 1 篇文件，實際: %d", len(meta.DocMeta))
	}
	for docID := range meta.DocMeta {
		if !strings.HasPrefix(docID, "doc-") {
			t.Fatalf("docID 缺少 doc- 前綴: %q", docID)
		}
		if _, parseErr := uuid.Parse(strings.TrimPrefix(docID, "doc-")); parseErr != nil {
			t.Fatalf("MCP create_document 應使用 UUID 作為 docID，實際為 %q (%v)", docID, parseErr)
		}
	}

	// 4. Mailer 主旨純文字不經 HTML 實體編碼、去換行，且未配置時日誌絕不明文印出 MagicLink
	secretLink := "https://nraft.do/invite?token=SUPER_SENSITIVE_MAGIC_LINK_TOKEN_999"
	subject, htmlBody := email.BuildInviteEmailHTML(email.InviteEmailData{
		InviterName:   "R&D\r\nAdmin",
		WorkspaceName: "Core & Infra\nTeam",
		Role:          "editor",
		MagicLink:     secretLink,
	})
	if strings.Contains(subject, "&amp;") || strings.ContainsAny(subject, "\r\n") {
		t.Errorf("郵件主旨不應包含 HTML 實體或換行字元，實際: %q", subject)
	}
	if !strings.Contains(subject, "R&D Admin") || !strings.Contains(subject, "Core & Infra Team") {
		t.Errorf("郵件主旨內容不符預期: %q", subject)
	}
	if !strings.Contains(htmlBody, "R&amp;D Admin") {
		t.Errorf("HTML 正文應對特殊字元做 HTML 跳脫")
	}

	var logBuf bytes.Buffer
	origOut := log.Writer()
	log.SetOutput(&logBuf)
	defer log.SetOutput(origOut)

	m := &email.Mailer{}
	_ = m.SendInviteEmail(context.Background(), email.InviteEmailData{
		InviterName:   "Owner",
		WorkspaceName: "研發小組",
		Role:          "editor",
		MagicLink:     secretLink,
	}, "member@example.com")
	if strings.Contains(logBuf.String(), "SUPER_SENSITIVE_MAGIC_LINK_TOKEN_999") {
		t.Fatalf("嚴重日誌外洩：Mailer 未配置時竟將完整 MagicLink 印到日誌：%s", logBuf.String())
	}
}

func TestSecurityP0Auth_GetPublicAuthConfig_ReturnsPublicGoogleClientIDOnly(t *testing.T) {
	t.Setenv("GOOGLE_CLIENT_ID", "156915013246-test-public.apps.googleusercontent.com,second-client.apps.googleusercontent.com")
	h := &AuthHandler{DataDir: t.TempDir()}

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/auth/config", nil)
	h.GetPublicAuthConfig(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("預期 200，實際 %d (%s)", rec.Code, rec.Body.String())
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("預期 Cache-Control: no-store，實際 %q", cc)
	}
	var payload struct {
		Code int                    `json:"code"`
		Data map[string]interface{} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("解析回應失敗: %v", err)
	}
	if payload.Code != 0 || payload.Data["googleClientId"] != "156915013246-test-public.apps.googleusercontent.com" {
		t.Fatalf("回傳內容不符預期: %+v", payload)
	}
	if len(payload.Data) != 1 {
		t.Fatalf("公開設定端點不可洩漏額外欄位，實際: %+v", payload.Data)
	}
}
