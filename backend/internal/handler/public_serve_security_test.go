package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/model"
)

// SetupPublicTestRouter 建立比照 main.go 中 /public/* 的路由器
func SetupPublicTestRouter(absDataDir string) http.Handler {
	r := chi.NewRouter()
	r.Handle("/public/*", NewPublicHandler(absDataDir))
	return r
}

func TestPublicRoute_AutoPublishURLAndSecurity(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-public-sec-*")
	if err != nil {
		t.Fatalf("無法建立 temp 目錄: %v", err)
	}
	defer os.RemoveAll(tempDir)

	wsID := "ws-secure"
	docID := "doc-sec-01"

	docHandler := &DocHandler{
		DataDir: tempDir,
	}

	doc := model.Document{
		ID:       docID,
		Title:    "機密內部文件與公開摘要",
		FolderID: "folder-root",
		IsPublic: true,
		Blocks: []model.Block{
			{ID: "b1", Type: "heading", Content: "公開展示標題", Meta: map[string]interface{}{"level": 1.0}},
			{ID: "b2", Type: "paragraph", Content: "公開展示內容"},
		},
	}
	body, _ := json.Marshal(doc)

	// 1. 執行 SaveDoc
	req := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(body))
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("ws", wsID)
	rctx.URLParams.Add("id", docID)
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
	rec := httptest.NewRecorder()
	docHandler.SaveDoc(rec, req)

	var savedRes struct {
		Code int            `json:"code"`
		Data model.Document `json:"data"`
	}
	_ = json.NewDecoder(rec.Body).Decode(&savedRes)
	pubURL := savedRes.Data.PublicURL

	expectedLocalURL := fmt.Sprintf("/public/%s/%s.html", wsID, docID)
	if pubURL != expectedLocalURL {
		t.Fatalf("預期 local publicURL 為 %s, 實際為 %s", expectedLocalURL, pubURL)
	}

	router := SetupPublicTestRouter(tempDir)

	// 2. 測試正常讀取公開 URL
	getReq := httptest.NewRequest("GET", pubURL, nil)
	getRec := httptest.NewRecorder()
	router.ServeHTTP(getRec, getReq)

	if getRec.Code != http.StatusOK {
		t.Fatalf("公開 URL %s 請求回傳非 200: %d", pubURL, getRec.Code)
	}
	bodyText, _ := io.ReadAll(getRec.Body)
	if !strings.Contains(string(bodyText), "公開展示標題") {
		t.Errorf("回傳內容不正確: %s", string(bodyText))
	}

	// 3. 安全性測試：嘗試從公開端點讀取工作區內部私密 json 檔案 (防止資訊洩漏)
	leakReq := httptest.NewRequest("GET", fmt.Sprintf("/public/%s/docs/%s.json", wsID, docID), nil)
	leakRec := httptest.NewRecorder()
	router.ServeHTTP(leakRec, leakReq)

	if leakRec.Code == http.StatusOK {
		t.Fatalf("致命安全性漏洞！未授權使用者成功透過 /public/ 端點下載了私密內部文件！內容: %s", leakRec.Body.String())
	}
}
