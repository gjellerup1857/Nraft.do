package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

func TestFindExistingWorkspacesForOwner_PrioritizesDocCountAndPersonal(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-auth-test-*")
	if err != nil {
		t.Fatalf("Failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tempDir)

	h := &AuthHandler{DataDir: tempDir}
	owner := "rebeccajessica1989@gmail.com"

	// 建立工作區 1: 個人空間，無文檔
	ws1 := "ws-empty"
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", ws1, "meta.json"), model.WorkspaceMeta{
		WorkspaceID: ws1,
		Name:        "空空間",
		Type:        "personal",
		OwnerEmail:  owner,
	})

	// 建立工作區 2: 個人空間，有 3 篇文檔 (模擬真實「自己的房間」)
	ws2 := "ws-rich"
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", ws2, "meta.json"), model.WorkspaceMeta{
		WorkspaceID: ws2,
		Name:        "自己的房間",
		Type:        "personal",
		OwnerEmail:  owner,
	})
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", ws2, "docs", "doc-1.json"), map[string]string{"id": "doc-1"})
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", ws2, "docs", "doc-2.json"), map[string]string{"id": "doc-2"})
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", ws2, "docs", "doc-3.json"), map[string]string{"id": "doc-3"})

	// 建立工作區 3: 團隊空間
	ws3 := "ws-team"
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", ws3, "meta.json"), model.WorkspaceMeta{
		WorkspaceID: ws3,
		Name:        "團隊空間",
		Type:        "team",
		OwnerEmail:  owner,
	})

	workspaces := h.FindExistingWorkspacesForOwner(owner)
	if len(workspaces) != 3 {
		t.Fatalf("預期找到 3 個工作區，實際找到: %d", len(workspaces))
	}

	// 驗證首個工作區必須是擁有最多文檔的個人空間 ws2
	if workspaces[0] != ws2 {
		t.Errorf("預期首個工作區為 %s，實際為: %s", ws2, workspaces[0])
	}
}

func TestSSOLogin_BlocksUnverifiedAccountOrWorkspaceTakeover_AndAllowsVerifiedOAuthReconnect(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-sso-test-*")
	if err != nil {
		t.Fatalf("Failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tempDir)

	owner := "rebeccajessica1989@gmail.com"
	existingWsID := "ws-original"

	// 預先在硬碟建立名為「自己的房間」的工作區
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", existingWsID, "meta.json"), model.WorkspaceMeta{
		WorkspaceID: existingWsID,
		Name:        "自己的房間",
		Type:        "personal",
		OwnerEmail:  owner,
	})
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", existingWsID, "docs", "doc-1.json"), map[string]string{"id": "doc-1"})

	// Mock Google TokenInfo 驗證伺服器
	mockGoogle := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("id_token") != "valid-google-id-token" {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error_description":"Invalid Value"}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(GoogleTokenInfo{
			Aud:           "test-client-id",
			Sub:           "google-sub-001",
			Email:         owner,
			EmailVerified: "true",
			Name:          "耘子",
		})
	}))
	defer mockGoogle.Close()

	h := &AuthHandler{
		DataDir:            tempDir,
		GoogleTokenInfoURL: mockGoogle.URL,
		GoogleClientID:     "test-client-id",
	}

	// 1. 負向安全測試：未帶 OAuth Token 試圖直接以目標 Email 接管磁碟既有工作區 -> 必須回 401 拒絕
	unverifiedBody, _ := json.Marshal(map[string]string{
		"provider":    "google",
		"email":       owner,
		"displayName": "Attacker",
	})
	unauthReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/sso", bytes.NewReader(unverifiedBody))
	unauthW := httptest.NewRecorder()
	h.SSOLogin(unauthW, unauthReq)
	if unauthW.Code != http.StatusUnauthorized {
		t.Fatalf("未驗證 OAuth 憑證試圖接管既有工作區必須回 401，實際: %d (%s)", unauthW.Code, unauthW.Body.String())
	}

	// 2. 正向測試：攜帶經 Google TokenInfo 簽章驗證的 credential -> 合法重連既有工作區且不覆寫自訂名稱
	verifiedBody, _ := json.Marshal(map[string]string{
		"provider":   "google",
		"credential": "valid-google-id-token",
	})
	r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/sso", bytes.NewReader(verifiedBody))
	w := httptest.NewRecorder()
	h.SSOLogin(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("預期已驗證 OAuth 登入回 200，實際為: %d, body: %s", w.Code, w.Body.String())
	}
	if strings.Contains(w.Body.String(), "passwordHash") {
		t.Fatalf("認證回應不應暴露 passwordHash: %s", w.Body.String())
	}

	var resp struct {
		Code int `json:"code"`
		Data struct {
			WorkspaceID string     `json:"workspaceId"`
			User        model.User `json:"user"`
		} `json:"data"`
	}
	_ = json.NewDecoder(w.Body).Decode(&resp)

	if resp.Data.WorkspaceID != existingWsID {
		t.Errorf("預期重用既有工作區 %s，實際生成新工作區: %s", existingWsID, resp.Data.WorkspaceID)
	}
	if len(resp.Data.User.Workspaces) == 0 || resp.Data.User.Workspaces[0] != existingWsID {
		t.Errorf("使用者 Workspaces 未指向既有空間: %+v", resp.Data.User.Workspaces)
	}
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", existingWsID, "meta.json"), &meta)
	if meta.Name != "自己的房間" {
		t.Errorf("工作區名稱被篡改，預期「自己的房間」，實際為: %s", meta.Name)
	}

	// 3. 負向安全測試：帳號已存在於 users.json 後，免憑證再次打 /api/v1/auth/sso -> 必須回 401 絕不簽發 JWT
	takeoverReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/sso", bytes.NewReader(unverifiedBody))
	takeoverW := httptest.NewRecorder()
	h.SSOLogin(takeoverW, takeoverReq)
	if takeoverW.Code != http.StatusUnauthorized {
		t.Fatalf("對已存在帳號發送免憑證 SSO 必須回 401，實際: %d (%s)", takeoverW.Code, takeoverW.Body.String())
	}
}
