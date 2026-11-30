package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

// TestInitWorkspaceWithoutRootFolder 驗證初始化空間與註冊時，絕對不再生成名為「根目錄」或 ID 為「folder-root」的資料夾
func TestInitWorkspaceWithoutRootFolder(t *testing.T) {
	tmpDir, err := os.MkdirTemp("", "nraft-no-root-test-*")
	if err != nil {
		t.Fatalf("無法建立臨時目錄: %v", err)
	}
	defer os.RemoveAll(tmpDir)

	authHandler := &AuthHandler{DataDir: tmpDir}
	wsHandler := &WorkspaceHandler{DataDir: tmpDir}
	docHandler := &DocHandler{DataDir: tmpDir}

	// 1. 測試一般註冊 (Register)
	regBody := `{"email":"test_noroot@example.com","password":"password123","displayName":"NoRootUser"}`
	req := httptest.NewRequest("POST", "/api/auth/register", bytes.NewBufferString(regBody))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	authHandler.Register(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("註冊失敗，預期 200，得到 %d: %s", w.Code, w.Body.String())
	}

	var regResp struct {
		Data struct {
			Token       string     `json:"token"`
			WorkspaceID string     `json:"workspaceId"`
			User        model.User `json:"user"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &regResp); err != nil {
		t.Fatalf("無法解析註冊回應: %v", err)
	}

	wsID := regResp.Data.WorkspaceID
	userID := regResp.Data.User.ID
	metaPath := filepath.Join(tmpDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	if err := storage.ReadJSON(metaPath, &meta); err != nil {
		t.Fatalf("無法讀取工作區元資料: %v", err)
	}

	for _, f := range meta.Folders {
		if f.ID == "folder-root" || f.Name == "根目錄" {
			t.Errorf("註冊初始化空間時不應包含根目錄資料夾，但發現: %+v", f)
		}
	}

	// 2. 測試 SSO 登入初始化 (SSOLogin)
	ssoBody := `{"email":"sso_noroot@example.com","displayName":"SSO User"}`
	reqSSO := httptest.NewRequest("POST", "/api/auth/sso", bytes.NewBufferString(ssoBody))
	reqSSO.Header.Set("Content-Type", "application/json")
	wSSO := httptest.NewRecorder()
	authHandler.SSOLogin(wSSO, reqSSO)

	if wSSO.Code != http.StatusOK {
		t.Fatalf("SSO 登入失敗: %d: %s", wSSO.Code, wSSO.Body.String())
	}
	var ssoResp struct {
		Data struct {
			WorkspaceID string `json:"workspaceId"`
		} `json:"data"`
	}
	_ = json.Unmarshal(wSSO.Body.Bytes(), &ssoResp)
	var ssoMeta model.WorkspaceMeta
	_ = storage.ReadJSON(filepath.Join(tmpDir, "workspaces", ssoResp.Data.WorkspaceID, "meta.json"), &ssoMeta)
	for _, f := range ssoMeta.Folders {
		if f.ID == "folder-root" || f.Name == "根目錄" {
			t.Errorf("SSO 初始化空間時不應包含根目錄資料夾，但發現: %+v", f)
		}
	}

	// 3. 測試手動新建工作區 (CreateWorkspace)
	newWsBody := `{"name":"全新自訂工作區"}`
	reqWs := httptest.NewRequest("POST", "/api/workspaces", bytes.NewBufferString(newWsBody))
	ctx := context.WithValue(reqWs.Context(), auth.UserIDKey, userID)
	reqWs = reqWs.WithContext(ctx)
	wWs := httptest.NewRecorder()

	wsHandler.CreateWorkspace(wWs, reqWs)

	if wWs.Code != http.StatusOK {
		t.Fatalf("建立工作區失敗: %d: %s", wWs.Code, wWs.Body.String())
	}
	var newWsResp struct {
		Data struct {
			WorkspaceID string `json:"workspaceId"`
		} `json:"data"`
	}
	_ = json.Unmarshal(wWs.Body.Bytes(), &newWsResp)
	var createdMeta model.WorkspaceMeta
	_ = storage.ReadJSON(filepath.Join(tmpDir, "workspaces", newWsResp.Data.WorkspaceID, "meta.json"), &createdMeta)
	for _, f := range createdMeta.Folders {
		if f.ID == "folder-root" || f.Name == "根目錄" {
			t.Errorf("手動建立工作區時不應包含根目錄資料夾，但發現: %+v", f)
		}
	}

	// 4. 測試 GetMeta API 取得元資料，驗證自動過濾保證
	rDoc := chi.NewRouter()
	rDoc.Get("/api/workspaces/{ws}/meta", docHandler.GetMeta)

	reqGetMeta := httptest.NewRequest("GET", "/api/workspaces/"+wsID+"/meta", nil)
	wGetMeta := httptest.NewRecorder()
	rDoc.ServeHTTP(wGetMeta, reqGetMeta)

	if wGetMeta.Code != http.StatusOK {
		t.Fatalf("GetMeta 失敗: %d", wGetMeta.Code)
	}
	var getMetaResp struct {
		Data model.WorkspaceMeta `json:"data"`
	}
	_ = json.Unmarshal(wGetMeta.Body.Bytes(), &getMetaResp)
	for _, f := range getMetaResp.Data.Folders {
		if f.ID == "folder-root" || f.Name == "根目錄" {
			t.Errorf("GetMeta 回傳資料夾列表中不應包含根目錄，但發現: %+v", f)
		}
	}
}
