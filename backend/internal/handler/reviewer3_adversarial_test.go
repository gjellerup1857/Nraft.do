package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

// 測試 1：PublishDoc 手動發布在傳入空 Slug 時必須繼承既有 PublicSlug，且變更 Slug 時需清理舊本地與 R2 物件
func TestAdversarial_PublishDoc_PreservesExistingSlugWhenEmpty(t *testing.T) {
	tempDir, publisher, mockS3 := setupExtendedTestEnv(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-pub-preserve"
	docID := "doc-pub-1"
	initialSlug := "my-awesome-original-slug"

	publishHandler := &PublishHandler{
		DataDir:     tempDir,
		R2Publisher: publisher,
	}

	// 1. 寫入已有自訂 PublicSlug 的文檔
	doc := model.Document{
		ID:         docID,
		Title:      "已有 Slug 的文章",
		FolderID:   "folder-root",
		PublicSlug: initialSlug,
		PublicURL:  "https://public.nraft.example.com/" + initialSlug + ".html",
		IsPublic:   true,
		Blocks:     []model.Block{{ID: "b1", Type: "paragraph", Content: "段落內容"}},
	}
	docPath := filepath.Join(tempDir, "workspaces", wsID, "docs", docID+".json")
	_ = os.MkdirAll(filepath.Dir(docPath), 0755)
	_ = storage.WriteJSONAtomic(docPath, doc)

	// 模擬原 slug 已上傳至 R2 與本地
	localOldFile := filepath.Join(tempDir, "workspaces", wsID, "public", initialSlug+".html")
	_ = os.MkdirAll(filepath.Dir(localOldFile), 0755)
	_ = os.WriteFile(localOldFile, []byte("old html"), 0644)
	mockS3.Lock()
	if mockS3.Uploaded == nil {
		mockS3.Uploaded = make(map[string][]byte)
	}
	mockS3.Uploaded[initialSlug+".html"] = []byte("old r2 html")
	mockS3.Unlock()

	// 2. 使用者在發布彈窗中留空點擊發布（{"slug": ""}）
	reqBody, _ := json.Marshal(map[string]string{"slug": ""})
	req := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/docs/"+docID+"/publish", bytes.NewReader(reqBody))
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("ws", wsID)
	rctx.URLParams.Add("id", docID)
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
	rec := httptest.NewRecorder()
	publishHandler.PublishDoc(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("PublishDoc 回傳非 200: %d", rec.Code)
	}

	var res struct {
		Code int `json:"code"`
		Data struct {
			URL  string `json:"url"`
			Slug string `json:"slug"`
		} `json:"data"`
	}
	_ = json.NewDecoder(rec.Body).Decode(&res)

	// 驗收：留空發布時，必須保留原有的 initialSlug，不得沖刷成 docID！
	if res.Data.Slug != initialSlug {
		t.Errorf("致命缺陷：PublishDoc 留空發布時，既有 PublicSlug 被洗掉為 %s！預期保留 %s", res.Data.Slug, initialSlug)
	}

	// 3. 測試顯式變更 Slug 為 "new-changed-slug"
	newSlug := "new-changed-slug"
	reqBody2, _ := json.Marshal(map[string]string{"slug": newSlug})
	req2 := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/docs/"+docID+"/publish", bytes.NewReader(reqBody2))
	rctx2 := chi.NewRouteContext()
	rctx2.URLParams.Add("ws", wsID)
	rctx2.URLParams.Add("id", docID)
	req2 = req2.WithContext(context.WithValue(req2.Context(), chi.RouteCtxKey, rctx2))
	rec2 := httptest.NewRecorder()
	publishHandler.PublishDoc(rec2, req2)

	if rec2.Code != http.StatusOK {
		t.Fatalf("第二次 PublishDoc 失敗: %d", rec2.Code)
	}

	// 驗收：變更 slug 後，舊的 initialSlug.html 必須從本地與 R2 清除
	if storage.FileExists(localOldFile) {
		t.Errorf("一致性缺陷：變更 Slug 後，舊本地 HTML 檔案依然殘留: %s", localOldFile)
	}
	if !mockS3.Deleted[initialSlug+".html"] {
		t.Errorf("一致性缺陷：變更 Slug 後，未從 Cloudflare R2 刪除舊物件: %s.html", initialSlug)
	}
}

// 測試 2：NewPublicHandler 必須防禦 Directory Listing（目錄清單外洩）
func TestAdversarial_PublicHandler_DirectoryListingPrevention(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-sec-dir-*")
	if err != nil {
		t.Fatalf("無法建立 temp 目錄: %v", err)
	}
	defer os.RemoveAll(tempDir)

	wsID := "ws-sec-dir"
	// 建立一個子目錄 sites/folder-1，但目錄下沒有 index.html
	subDir := filepath.Join(tempDir, "workspaces", wsID, "public", "sites", "folder-1")
	_ = os.MkdirAll(subDir, 0755)
	_ = os.WriteFile(filepath.Join(subDir, "secret-doc.html"), []byte("<h1>機密內容</h1>"), 0644)

	router := SetupPublicTestRouter(tempDir)

	// 存取子目錄
	req := httptest.NewRequest("GET", fmt.Sprintf("/public/%s/sites/folder-1/", wsID), nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	// 驗收：不可回傳 200 並列出目錄中的檔案（Directory Listing 漏洞）！
	if rec.Code == http.StatusOK && strings.Contains(rec.Body.String(), "secret-doc.html") {
		t.Errorf("重大安全漏洞：/public/ 端點允許 Directory Listing，外部訪客可列出目錄內部所有檔案！響應內容: %s", rec.Body.String())
	}
}

// 測試 3：NewPublicHandler 對惡意或非法的 wsID / subPath 進行嚴格防護
func TestAdversarial_PublicHandler_PathTraversalAndBoundary(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-sec-path-*")
	if err != nil {
		t.Fatalf("無法建立 temp 目錄: %v", err)
	}
	defer os.RemoveAll(tempDir)

	// 在 tempDir 下放置一個敏感檔案
	sensitiveFile := filepath.Join(tempDir, "sensitive.key")
	_ = os.WriteFile(sensitiveFile, []byte("super-secret-key-12345"), 0644)

	router := SetupPublicTestRouter(tempDir)

	maliciousPaths := []string{
		"/public/../sensitive.key",
		"/public/.../sensitive.key",
		"/public/ws1/../../sensitive.key",
		"/public/ws1/docs/something.json",
		"/public/ws1/meta.json",
		"/public/ws1/graph.json",
	}

	for _, p := range maliciousPaths {
		req := httptest.NewRequest("GET", p, nil)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code == http.StatusOK && strings.Contains(rec.Body.String(), "super-secret-key-12345") {
			t.Fatalf("致命路徑穿越漏洞！透過 %s 讀取到了敏感檔案！", p)
		}
		if rec.Code == http.StatusOK && (strings.Contains(p, "docs") || strings.Contains(p, "meta.json") || strings.Contains(p, "graph.json")) {
			t.Fatalf("未授權窺探漏洞！透過 %s 存取了內部資料！", p)
		}
	}
}

// 測試 4：中文與 Unicode Slug 的直傳發布與本地端存取
func TestAdversarial_UnicodeAndChineseSlugPublish(t *testing.T) {
	tempDir, publisher, mockS3 := setupExtendedTestEnv(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-chinese"
	docID := "doc-cn-1"
	chineseSlug := "分散式共識架構-2026"

	docHandler := &DocHandler{
		DataDir:     tempDir,
		R2Publisher: publisher,
	}

	doc := model.Document{
		ID:         docID,
		Title:      "中文測試筆記",
		FolderID:   "folder-root",
		IsPublic:   true,
		PublicSlug: chineseSlug,
		Blocks: []model.Block{
			{ID: "b1", Type: "heading", Content: "分散式系統理論", Meta: map[string]interface{}{"level": 1}},
			{ID: "b2", Type: "paragraph", Content: "這是包含中文字元的完整發布內容"},
		},
	}
	body, _ := json.Marshal(doc)
	req := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(body))
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("ws", wsID)
	rctx.URLParams.Add("id", docID)
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
	rec := httptest.NewRecorder()
	docHandler.SaveDoc(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("SaveDoc 失敗: %d", rec.Code)
	}

	// 1. 驗證 R2 上傳 key
	expectedR2Key := chineseSlug + ".html"
	if _, ok := mockS3.Uploaded[expectedR2Key]; !ok {
		t.Fatalf("R2 未上傳中文 Slug 之物件: %s", expectedR2Key)
	}

	// 2. 驗證透過 URL 編碼存取本地公開端點
	router := SetupPublicTestRouter(tempDir)
	encodedPath := fmt.Sprintf("/public/%s/%s.html", wsID, "分散式共識架構-2026")
	getReq := httptest.NewRequest("GET", encodedPath, nil)
	getRec := httptest.NewRecorder()
	router.ServeHTTP(getRec, getReq)

	if getRec.Code != http.StatusOK {
		t.Fatalf("存取中文 Slug 端點回傳非 200: %d, body: %s", getRec.Code, getRec.Body.String())
	}
	if !strings.Contains(getRec.Body.String(), "分散式系統理論") {
		t.Errorf("中文頁面內容不符: %s", getRec.Body.String())
	}
}

