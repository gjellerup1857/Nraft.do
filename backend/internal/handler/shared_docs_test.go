package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
)

func TestListSharedWithMeDocs(t *testing.T) {
	tempDir, publisher, _ := setupExtendedTestEnv(t)

	authHandler := &AuthHandler{DataDir: tempDir, R2Publisher: publisher}
	docHandler := &DocHandler{DataDir: tempDir, R2Publisher: publisher}

	r := chi.NewRouter()
	r.Post("/api/v1/auth/sso", authHandler.SSOLogin)

	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddleware)
		protected.Get("/api/v1/shared-docs", docHandler.ListSharedWithMeDocs)
		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(WorkspaceAccessMiddleware(tempDir))
			ws.Post("/docs/quick-create", docHandler.QuickCreateDoc)
			ws.Put("/docs/{id}", docHandler.SaveDoc)
		})
	})

	loginUser := func(email, name string) (string, string) {
		body, _ := json.Marshal(map[string]string{
			"provider":    "google",
			"email":       email,
			"displayName": name,
		})
		req := httptest.NewRequest("POST", "/api/v1/auth/sso", bytes.NewReader(body))
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("登入失敗: %s, code: %d", email, w.Code)
		}
		var res struct {
			Data struct {
				Token       string `json:"token"`
				WorkspaceID string `json:"workspaceId"`
			} `json:"data"`
		}
		_ = json.Unmarshal(w.Body.Bytes(), &res)
		return res.Data.Token, res.Data.WorkspaceID
	}

	// 1. 註冊 Alice、Bob 與 Charlie
	aliceToken, aliceWs := loginUser("alice@company.com", "Alice")
	bobToken, _ := loginUser("bob@company.com", "Bob")
	charlieToken, _ := loginUser("charlie@company.com", "Charlie")

	// 2. Alice 建立一篇文件
	docTitle := "2026 研發架構規格書"
	createBody, _ := json.Marshal(map[string]interface{}{"title": docTitle})
	req := httptest.NewRequest("POST", "/api/v1/workspaces/"+aliceWs+"/docs/quick-create", bytes.NewReader(createBody))
	req.Header.Set("Authorization", "Bearer "+aliceToken)
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("Alice 建立文檔失敗: %d, %s", w.Code, w.Body.String())
	}
	var createRes struct {
		Code int            `json:"code"`
		Data model.Document `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &createRes)
	createdDoc := createRes.Data

	// 3. Alice 將 Bob 加入協作者清單 (role: editor)
	createdDoc.Collaborators = []model.DocCollaborator{
		{Email: "bob@company.com", Role: "editor", Name: "Bob"},
	}
	createdDoc.Blocks = []model.Block{
		{ID: "b-1", Type: "text", Content: "這是由 Alice 分享給 Bob 共同編輯的專案架構文件。"},
	}
	updateBody, _ := json.Marshal(createdDoc)
	reqSave := httptest.NewRequest("PUT", "/api/v1/workspaces/"+aliceWs+"/docs/"+createdDoc.ID, bytes.NewReader(updateBody))
	reqSave.Header.Set("Authorization", "Bearer "+aliceToken)
	reqSave.Header.Set("Content-Type", "application/json")
	wSave := httptest.NewRecorder()
	r.ServeHTTP(wSave, reqSave)
	if wSave.Code != http.StatusOK {
		t.Fatalf("Alice 儲存協作者失敗: %d, %s", wSave.Code, wSave.Body.String())
	}

	// 4. Bob 查詢與我共享列表
	reqBob := httptest.NewRequest("GET", "/api/v1/shared-docs", nil)
	reqBob.Header.Set("Authorization", "Bearer "+bobToken)
	wBob := httptest.NewRecorder()
	r.ServeHTTP(wBob, reqBob)
	if wBob.Code != http.StatusOK {
		t.Fatalf("Bob 查詢與我共享失敗: %d, %s", wBob.Code, wBob.Body.String())
	}
	var bobResp struct {
		Code int             `json:"code"`
		Data []SharedDocItem `json:"data"`
	}
	_ = json.Unmarshal(wBob.Body.Bytes(), &bobResp)
	if len(bobResp.Data) != 1 {
		t.Fatalf("預期 Bob 看到 1 篇共享文檔，實際得到: %d", len(bobResp.Data))
	}
	item := bobResp.Data[0]
	if item.ID != createdDoc.ID {
		t.Errorf("文檔 ID 不匹配: expected %s, got %s", createdDoc.ID, item.ID)
	}
	if item.Title != docTitle {
		t.Errorf("文檔標題不匹配: expected %s, got %s", docTitle, item.Title)
	}
	if item.MyRole != "editor" {
		t.Errorf("權限不匹配: expected editor, got %s", item.MyRole)
	}
	if item.OwnerEmail != "alice@company.com" {
		t.Errorf("擁有者不匹配: expected alice@company.com, got %s", item.OwnerEmail)
	}

	// 5. Charlie 查詢與我共享列表 (未被分享任何文檔)
	reqCharlie := httptest.NewRequest("GET", "/api/v1/shared-docs", nil)
	reqCharlie.Header.Set("Authorization", "Bearer "+charlieToken)
	wCharlie := httptest.NewRecorder()
	r.ServeHTTP(wCharlie, reqCharlie)
	var charlieResp struct {
		Code int             `json:"code"`
		Data []SharedDocItem `json:"data"`
	}
	_ = json.Unmarshal(wCharlie.Body.Bytes(), &charlieResp)
	if len(charlieResp.Data) != 0 {
		t.Errorf("未被分享的 Charlie 不應看到任何共享文檔，實際得到: %d", len(charlieResp.Data))
	}

	// 6. Alice 自己查詢與我共享列表 (不應包含自己創建的文檔)
	reqAlice := httptest.NewRequest("GET", "/api/v1/shared-docs", nil)
	reqAlice.Header.Set("Authorization", "Bearer "+aliceToken)
	wAlice := httptest.NewRecorder()
	r.ServeHTTP(wAlice, reqAlice)
	var aliceResp struct {
		Code int             `json:"code"`
		Data []SharedDocItem `json:"data"`
	}
	_ = json.Unmarshal(wAlice.Body.Bytes(), &aliceResp)
	if len(aliceResp.Data) != 0 {
		t.Errorf("Alice 不應在與我共享中看到自己擁有的文檔，實際得到: %d", len(aliceResp.Data))
	}
}
