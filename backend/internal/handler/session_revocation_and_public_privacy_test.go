package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

func setupRevocationAndPublicPrivacyRouter(t *testing.T, tempDir string) *chi.Mux {
	t.Helper()
	authH := &AuthHandler{DataDir: tempDir}
	docH := &DocHandler{DataDir: tempDir}
	wsH := &WorkspaceHandler{DataDir: tempDir}
	pubH := &PublishHandler{DataDir: tempDir}
	mcpH := &MCPHandler{DataDir: tempDir}
	taskH := &TaskHandler{DataDir: tempDir, DocHandler: docH}

	r := chi.NewRouter()
	r.Post("/api/v1/auth/register", authH.Register)
	r.Post("/api/v1/auth/login", authH.Login)
	r.Get("/api/v1/public/docs/{id}", docH.GetPublicSharedDoc)
	r.Put("/api/v1/public/docs/{id}", docH.SavePublicSharedDoc)
	r.Post("/api/v1/public/docs/{id}/blocks/{blockId}/comments", taskH.CreatePublicBlockComment)

	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddlewareWithRevocation(NewTokenVersionChecker(tempDir)))
		protected.Post("/api/v1/auth/revoke-sessions", authH.RevokeSessions)
		protected.Handle("/api/v1/mcp", mcpH)
		protected.Get("/api/v1/workspaces", wsH.ListWorkspaces)
		protected.Post("/api/v1/workspaces", wsH.CreateWorkspace)
		protected.Post("/api/v1/workspaces/switch", wsH.SwitchWorkspace)

		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(WorkspaceAccessMiddleware(tempDir))
			ws.Get("/meta", docH.GetMeta)
			ws.Get("/docs/{id}", docH.GetDoc)
			ws.Put("/docs/{id}", docH.SaveDoc)
			ws.Post("/docs/{id}/publish", pubH.PublishDoc)
			ws.Post("/docs/{id}/unpublish", pubH.Unpublish)
		})
	})

	return r
}

func TestSessionRevocation_BackwardCompat_SingleAccountOnly_AndDocsPreserved(t *testing.T) {
	tempDir := t.TempDir()
	r := setupRevocationAndPublicPrivacyRouter(t, tempDir)

	// 1. 模擬線上既有舊資料（無 tokenVersion 欄位）與既有舊 JWT（無 tv 欄位）
	legacyUsers := map[string]model.User{
		"legacy@example.com": {
			ID:           "usr-legacy01",
			Email:        "legacy@example.com",
			PasswordHash: "unused",
			Workspaces:   []string{"ws-legacy01"},
		},
	}
	if err := storage.WriteJSONAtomic(filepath.Join(tempDir, "users.json"), legacyUsers); err != nil {
		t.Fatalf("寫入 legacy users.json 失敗: %v", err)
	}
	if err := storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", "ws-legacy01", "meta.json"), model.WorkspaceMeta{
		WorkspaceID: "ws-legacy01",
		Name:        "既有線上空間",
		OwnerEmail:  "legacy@example.com",
		Members:     []model.WorkspaceMember{{Email: "legacy@example.com", Role: "owner"}},
		DocMeta:     map[string]model.DocSummary{},
	}); err != nil {
		t.Fatalf("寫入 legacy meta.json 失敗: %v", err)
	}
	legacyTok, err := auth.GenerateToken("usr-legacy01", "ws-legacy01")
	if err != nil {
		t.Fatalf("簽發 legacy token 失敗: %v", err)
	}
	reqLegacy := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/ws-legacy01/meta", nil)
	reqLegacy.Header.Set("Authorization", "Bearer "+legacyTok)
	recLegacy := httptest.NewRecorder()
	r.ServeHTTP(recLegacy, reqLegacy)
	if recLegacy.Code != http.StatusOK {
		t.Fatalf("既有線上使用者無 tokenVersion 欄位時應向後相容回 200，實際: %d (%s)", recLegacy.Code, recLegacy.Body.String())
	}

	// 2. 註冊 Alice 與 Bob，各建立一篇私密筆記
	aliceTok, aliceWs, _ := registerTestUser(t, r, "alice-rev@example.com", "StrongPass123!")
	bobTok, bobWs, _ := registerTestUser(t, r, "bob-rev@example.com", "StrongPass123!")

	aliceDocBytes, _ := json.Marshal(model.Document{
		ID:    "doc-alice-keep",
		Title: "Alice 重要筆記",
		Blocks: []model.Block{
			{ID: "b1", Type: "paragraph", Content: "這份筆記內容在撤銷登入後必須完整保留"},
		},
	})
	reqSaveA := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+aliceWs+"/docs/doc-alice-keep", bytes.NewReader(aliceDocBytes))
	reqSaveA.Header.Set("Authorization", "Bearer "+aliceTok)
	recSaveA := httptest.NewRecorder()
	r.ServeHTTP(recSaveA, reqSaveA)
	if recSaveA.Code != http.StatusOK {
		t.Fatalf("Alice 存檔失敗: %d %s", recSaveA.Code, recSaveA.Body.String())
	}

	bobDocBytes, _ := json.Marshal(model.Document{
		ID:     "doc-bob-keep",
		Title:  "Bob 筆記",
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "Bob 正常工作內容"}},
	})
	reqSaveB := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+bobWs+"/docs/doc-bob-keep", bytes.NewReader(bobDocBytes))
	reqSaveB.Header.Set("Authorization", "Bearer "+bobTok)
	recSaveB := httptest.NewRecorder()
	r.ServeHTTP(recSaveB, reqSaveB)
	if recSaveB.Code != http.StatusOK {
		t.Fatalf("Bob 存檔失敗: %d %s", recSaveB.Code, recSaveB.Body.String())
	}

	// 3. Alice 主動撤銷自己所有裝置的工作階段
	reqRevoke := httptest.NewRequest(http.MethodPost, "/api/v1/auth/revoke-sessions", strings.NewReader(`{}`))
	reqRevoke.Header.Set("Authorization", "Bearer "+aliceTok)
	recRevoke := httptest.NewRecorder()
	r.ServeHTTP(recRevoke, reqRevoke)
	if recRevoke.Code != http.StatusOK {
		t.Fatalf("Alice 撤銷工作階段失敗: %d %s", recRevoke.Code, recRevoke.Body.String())
	}

	// 4. Alice 舊 JWT 應於受保護 API、公開端點降權、MCP 端點全數失效
	reqOldMeta := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+aliceWs+"/meta", nil)
	reqOldMeta.Header.Set("Authorization", "Bearer "+aliceTok)
	recOldMeta := httptest.NewRecorder()
	r.ServeHTTP(recOldMeta, reqOldMeta)
	if recOldMeta.Code != http.StatusUnauthorized {
		t.Fatalf("Alice 舊 JWT 存取 /meta 應回 401，實際: %d (%s)", recOldMeta.Code, recOldMeta.Body.String())
	}

	reqOldPub := httptest.NewRequest(http.MethodGet, "/api/v1/public/docs/doc-alice-keep", nil)
	reqOldPub.Header.Set("Authorization", "Bearer "+aliceTok)
	recOldPub := httptest.NewRecorder()
	r.ServeHTTP(recOldPub, reqOldPub)
	if recOldPub.Code != http.StatusForbidden {
		t.Fatalf("Alice 已撤銷 JWT 不得透過 /public/docs 讀取私有文檔，預期 403，實際: %d (%s)", recOldPub.Code, recOldPub.Body.String())
	}

	reqOldMCP := httptest.NewRequest(http.MethodPost, "/api/v1/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"initialize"}`))
	reqOldMCP.Header.Set("Authorization", "Bearer "+aliceTok)
	recOldMCP := httptest.NewRecorder()
	r.ServeHTTP(recOldMCP, reqOldMCP)
	if recOldMCP.Code != http.StatusUnauthorized {
		t.Fatalf("Alice 已撤銷 JWT 存取 /mcp 應回 401，實際: %d", recOldMCP.Code)
	}

	// 5. Bob 與 legacy 用戶完全不受影響（零誤傷其他線上使用者）
	reqBobDoc := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+bobWs+"/docs/doc-bob-keep", nil)
	reqBobDoc.Header.Set("Authorization", "Bearer "+bobTok)
	recBobDoc := httptest.NewRecorder()
	r.ServeHTTP(recBobDoc, reqBobDoc)
	if recBobDoc.Code != http.StatusOK {
		t.Fatalf("撤銷 Alice 不得影響 Bob 既有 JWT，預期 200，實際: %d", recBobDoc.Code)
	}

	reqLegacy2 := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/ws-legacy01/meta", nil)
	reqLegacy2.Header.Set("Authorization", "Bearer "+legacyTok)
	recLegacy2 := httptest.NewRecorder()
	r.ServeHTTP(recLegacy2, reqLegacy2)
	if recLegacy2.Code != http.StatusOK {
		t.Fatalf("撤銷 Alice 不得影響既有線上使用者，預期 200，實際: %d", recLegacy2.Code)
	}

	// 6. Alice 重新登入取得新版本 Token，原筆記本體 100% 完整保留
	loginBody, _ := json.Marshal(map[string]string{"email": "alice-rev@example.com", "password": "StrongPass123!"})
	reqLogin := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", bytes.NewReader(loginBody))
	recLogin := httptest.NewRecorder()
	r.ServeHTTP(recLogin, reqLogin)
	if recLogin.Code != http.StatusOK {
		t.Fatalf("Alice 重新登入失敗: %d %s", recLogin.Code, recLogin.Body.String())
	}
	var loginRes struct {
		Data struct {
			Token string `json:"token"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recLogin.Body.Bytes(), &loginRes)
	newAliceTok := loginRes.Data.Token
	if newAliceTok == "" {
		t.Fatal("Alice 重新登入未取得新 Token")
	}

	reqReadDoc := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+aliceWs+"/docs/doc-alice-keep", nil)
	reqReadDoc.Header.Set("Authorization", "Bearer "+newAliceTok)
	recReadDoc := httptest.NewRecorder()
	r.ServeHTTP(recReadDoc, reqReadDoc)
	if recReadDoc.Code != http.StatusOK {
		t.Fatalf("Alice 重新登入後讀取原筆記應為 200，實際: %d (%s)", recReadDoc.Code, recReadDoc.Body.String())
	}
	if !strings.Contains(recReadDoc.Body.String(), "這份筆記內容在撤銷登入後必須完整保留") {
		t.Fatalf("Alice 筆記內容異常遺失: %s", recReadDoc.Body.String())
	}

	// 7. 使用新 Token 建立新工作區與切換工作區所簽發的衍生 Token 皆攜帶最新 tokenVersion，可正常存取
	reqCreateWs := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces", strings.NewReader(`{"name":"第二空間","type":"personal"}`))
	reqCreateWs.Header.Set("Authorization", "Bearer "+newAliceTok)
	recCreateWs := httptest.NewRecorder()
	r.ServeHTTP(recCreateWs, reqCreateWs)
	if recCreateWs.Code != http.StatusOK {
		t.Fatalf("建立工作區失敗: %d %s", recCreateWs.Code, recCreateWs.Body.String())
	}
	var createWsRes struct {
		Data struct {
			Token       string `json:"token"`
			WorkspaceID string `json:"workspaceId"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recCreateWs.Body.Bytes(), &createWsRes)

	reqNewWsMeta := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+createWsRes.Data.WorkspaceID+"/meta", nil)
	reqNewWsMeta.Header.Set("Authorization", "Bearer "+createWsRes.Data.Token)
	recNewWsMeta := httptest.NewRecorder()
	r.ServeHTTP(recNewWsMeta, reqNewWsMeta)
	if recNewWsMeta.Code != http.StatusOK {
		t.Fatalf("建立工作區簽發的新 Token 應帶最新 tokenVersion 並通過驗證，實際: %d (%s)", recNewWsMeta.Code, recNewWsMeta.Body.String())
	}

	// 8. 測試 keepCurrentSession=true：撤銷舊裝置同時核發當下可用新 Token
	reqKeep := httptest.NewRequest(http.MethodPost, "/api/v1/auth/revoke-sessions", strings.NewReader(`{"keepCurrentSession":true}`))
	reqKeep.Header.Set("Authorization", "Bearer "+newAliceTok)
	recKeep := httptest.NewRecorder()
	r.ServeHTTP(recKeep, reqKeep)
	if recKeep.Code != http.StatusOK {
		t.Fatalf("keepCurrentSession 撤銷失敗: %d %s", recKeep.Code, recKeep.Body.String())
	}
	var keepRes struct {
		Data struct {
			Token        string `json:"token"`
			TokenVersion int64  `json:"tokenVersion"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recKeep.Body.Bytes(), &keepRes)
	if keepRes.Data.Token == "" || keepRes.Data.TokenVersion != 2 {
		t.Fatalf("預期回傳新 Token 且 tokenVersion=2，實際: %+v", keepRes.Data)
	}

	// 舊的 newAliceTok 應已失效，keepRes.Data.Token 應有效
	reqStale := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+aliceWs+"/meta", nil)
	reqStale.Header.Set("Authorization", "Bearer "+newAliceTok)
	recStale := httptest.NewRecorder()
	r.ServeHTTP(recStale, reqStale)
	if recStale.Code != http.StatusUnauthorized {
		t.Fatalf("舊 Token 預期 401，實際: %d", recStale.Code)
	}

	reqFresh := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+aliceWs+"/meta", nil)
	reqFresh.Header.Set("Authorization", "Bearer "+keepRes.Data.Token)
	recFresh := httptest.NewRecorder()
	r.ServeHTTP(recFresh, reqFresh)
	if recFresh.Code != http.StatusOK {
		t.Fatalf("keepCurrentSession 核發的新 Token 預期 200，實際: %d (%s)", recFresh.Code, recFresh.Body.String())
	}
}

func TestPublicDocAPI_StripsOwnerEmailForGuests_AndUnpublishPreservesDocument(t *testing.T) {
	tempDir := t.TempDir()
	r := setupRevocationAndPublicPrivacyRouter(t, tempDir)

	aliceTok, aliceWs, _ := registerTestUser(t, r, "owner-private@example.com", "StrongPass123!")

	// 建立內嵌子頁與主文件
	childBody, _ := json.Marshal(model.Document{
		ID:          "doc-sub-privacy",
		Title:       "子頁內容",
		IsSubDoc:    true,
		ParentDocID: "doc-pub-privacy",
		Blocks:      []model.Block{{ID: "sb1", Type: "paragraph", Content: "子頁公開內文"}},
	})
	reqChild := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+aliceWs+"/docs/doc-sub-privacy", bytes.NewReader(childBody))
	reqChild.Header.Set("Authorization", "Bearer "+aliceTok)
	r.ServeHTTP(httptest.NewRecorder(), reqChild)

	parentBody, _ := json.Marshal(model.Document{
		ID:                "doc-pub-privacy",
		Title:             "對外公開說明",
		CollaborationMode: "link_view",
		Collaborators:     []model.DocCollaborator{{Email: "secret-collab@example.com", Role: "viewer"}},
		Blocks: []model.Block{
			{ID: "pb1", Type: "paragraph", Content: "主文件公開內文"},
			{ID: "pb2", Type: "page", Content: "子頁內容", Meta: map[string]interface{}{"subDocId": "doc-sub-privacy"}},
		},
	})
	reqParent := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+aliceWs+"/docs/doc-pub-privacy", bytes.NewReader(parentBody))
	reqParent.Header.Set("Authorization", "Bearer "+aliceTok)
	r.ServeHTTP(httptest.NewRecorder(), reqParent)

	// 顯式發佈公開
	reqPub := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+aliceWs+"/docs/doc-pub-privacy/publish", strings.NewReader(`{}`))
	reqPub.Header.Set("Authorization", "Bearer "+aliceTok)
	recPub := httptest.NewRecorder()
	r.ServeHTTP(recPub, reqPub)
	if recPub.Code != http.StatusOK {
		t.Fatalf("發佈失敗: %d %s", recPub.Code, recPub.Body.String())
	}

	// 1. 未登入訪客讀取公開 API：應正常回 200，但主文件與子文件皆不得洩露 ownerEmail 與 collaborators
	reqGuest := httptest.NewRequest(http.MethodGet, "/api/v1/public/docs/doc-pub-privacy", nil)
	recGuest := httptest.NewRecorder()
	r.ServeHTTP(recGuest, reqGuest)
	if recGuest.Code != http.StatusOK {
		t.Fatalf("未登入訪客讀取公開頁應為 200，實際: %d (%s)", recGuest.Code, recGuest.Body.String())
	}
	var guestRes struct {
		Data struct {
			Document model.Document            `json:"document"`
			SubDocs  map[string]model.Document `json:"subDocs"`
		} `json:"data"`
	}
	if err := json.Unmarshal(recGuest.Body.Bytes(), &guestRes); err != nil {
		t.Fatalf("解析公開頁回應失敗: %v", err)
	}
	if guestRes.Data.Document.OwnerEmail != "" {
		t.Fatalf("未登入公開 API 不得洩露主文件 ownerEmail，實際得到: %q", guestRes.Data.Document.OwnerEmail)
	}
	if len(guestRes.Data.Document.Collaborators) != 0 {
		t.Fatalf("未登入公開 API 不得洩露 collaborators")
	}
	subDoc, ok := guestRes.Data.SubDocs["doc-sub-privacy"]
	if !ok {
		t.Fatalf("預期回傳內嵌子頁 doc-sub-privacy")
	}
	if subDoc.OwnerEmail != "" {
		t.Fatalf("未登入公開 API 不得洩露子文件 ownerEmail，實際得到: %q", subDoc.OwnerEmail)
	}

	// 2. 驗證磁碟原始文件的 OwnerEmail 原封不動
	var diskDoc model.Document
	if err := storage.ReadJSON(filepath.Join(tempDir, "workspaces", aliceWs, "docs", "doc-pub-privacy.json"), &diskDoc); err != nil {
		t.Fatalf("讀取磁碟原檔失敗: %v", err)
	}
	if diskDoc.OwnerEmail != "owner-private@example.com" {
		t.Fatalf("磁碟原始文件 OwnerEmail 不應被改動，實際: %q", diskDoc.OwnerEmail)
	}

	// 3. 擁有者本人以 JWT 存取仍保留 ownerEmail
	reqOwnerPub := httptest.NewRequest(http.MethodGet, "/api/v1/public/docs/doc-pub-privacy", nil)
	reqOwnerPub.Header.Set("Authorization", "Bearer "+aliceTok)
	recOwnerPub := httptest.NewRecorder()
	r.ServeHTTP(recOwnerPub, reqOwnerPub)
	var ownerRes struct {
		Data struct {
			Document model.Document `json:"document"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recOwnerPub.Body.Bytes(), &ownerRes)
	if ownerRes.Data.Document.OwnerEmail != "owner-private@example.com" {
		t.Fatalf("擁有者本人應仍可見 ownerEmail，實際: %q", ownerRes.Data.Document.OwnerEmail)
	}

	// 4. 改回 collaborators_edit 並呼叫 Unpublish：未登入存取變 403，但擁有者文件本體完整保留
	privBody, _ := json.Marshal(model.Document{
		ID:                "doc-pub-privacy",
		Title:             "對外公開說明",
		CollaborationMode: "collaborators_edit",
		Blocks:            diskDoc.Blocks,
	})
	reqPriv := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+aliceWs+"/docs/doc-pub-privacy", bytes.NewReader(privBody))
	reqPriv.Header.Set("Authorization", "Bearer "+aliceTok)
	r.ServeHTTP(httptest.NewRecorder(), reqPriv)

	reqUnpub := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+aliceWs+"/docs/doc-pub-privacy/unpublish", nil)
	reqUnpub.Header.Set("Authorization", "Bearer "+aliceTok)
	recUnpub := httptest.NewRecorder()
	r.ServeHTTP(recUnpub, reqUnpub)
	if recUnpub.Code != http.StatusOK {
		t.Fatalf("取消公開失敗: %d %s", recUnpub.Code, recUnpub.Body.String())
	}

	reqGuestAfter := httptest.NewRequest(http.MethodGet, "/api/v1/public/docs/doc-pub-privacy", nil)
	recGuestAfter := httptest.NewRecorder()
	r.ServeHTTP(recGuestAfter, reqGuestAfter)
	if recGuestAfter.Code != http.StatusForbidden {
		t.Fatalf("取消公開並轉回僅限合作者後，未登入存取應回 403，實際: %d", recGuestAfter.Code)
	}

	reqOwnerDoc := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+aliceWs+"/docs/doc-pub-privacy", nil)
	reqOwnerDoc.Header.Set("Authorization", "Bearer "+aliceTok)
	recOwnerDoc := httptest.NewRecorder()
	r.ServeHTTP(recOwnerDoc, reqOwnerDoc)
	if recOwnerDoc.Code != http.StatusOK || !strings.Contains(recOwnerDoc.Body.String(), "主文件公開內文") {
		t.Fatalf("取消公開後擁有者文件本體必須完整保留，實際: %d (%s)", recOwnerDoc.Code, recOwnerDoc.Body.String())
	}
}
