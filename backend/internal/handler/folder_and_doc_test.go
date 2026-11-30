package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/model"
)

func setupTestRouter(t *testing.T) (*chi.Mux, string) {
	tempDir, err := os.MkdirTemp("", "nraft-test-*")
	if err != nil {
		t.Fatalf("failed to create temp dir: %v", err)
	}

	h := &DocHandler{DataDir: tempDir}
	r := chi.NewRouter()

	r.Route("/api/v1/workspaces/{ws}", func(r chi.Router) {
		r.Get("/meta", h.GetMeta)
		r.Post("/docs/quick", h.QuickCreateDoc)
		r.Post("/folders", h.CreateFolder)
		r.Delete("/folders/{id}", h.DeleteFolder)
	})

	return r, tempDir
}

// 測試問題 11: QuickCreateDoc 不應在 blocks[0] 重複插入 heading block
func TestQuickCreateDoc_NoDuplicateHeading(t *testing.T) {
	router, tempDir := setupTestRouter(t)
	defer os.RemoveAll(tempDir)

	body, _ := json.Marshal(map[string]string{
		"title": "測試筆記標題",
	})
	req := httptest.NewRequest("POST", "/api/v1/workspaces/test-ws/docs/quick", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()

	router.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}

	var res struct {
		Code int            `json:"code"`
		Data model.Document `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}

	doc := res.Data
	if doc.Title != "測試筆記標題" {
		t.Errorf("expected doc.Title '測試筆記標題', got '%s'", doc.Title)
	}

	for i, b := range doc.Blocks {
		if b.Type == "heading" && b.Content == doc.Title {
			t.Errorf("block[%d] has duplicate heading with doc.Title", i)
		}
	}
}

// 測試問題 8: 建立資料夾與刪除資料夾
func TestFolderCRUD(t *testing.T) {
	router, tempDir := setupTestRouter(t)
	defer os.RemoveAll(tempDir)

	// 1. 建立資料夾
	createBody, _ := json.Marshal(map[string]string{
		"name": "專案企劃",
	})
	req := httptest.NewRequest("POST", "/api/v1/workspaces/test-ws/folders", bytes.NewReader(createBody))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("create folder expected 200, got %d: %s", w.Code, w.Body.String())
	}

	var createRes struct {
		Code int          `json:"code"`
		Data model.Folder `json:"data"`
	}
	json.Unmarshal(w.Body.Bytes(), &createRes)
	folder := createRes.Data

	if folder.Name != "專案企劃" {
		t.Errorf("expected folder.Name '專案企劃', got '%s'", folder.Name)
	}
	if folder.ID == "" {
		t.Errorf("expected non-empty folder.ID")
	}

	// 2. 檢查 Meta 包含該資料夾
	reqMeta := httptest.NewRequest("GET", "/api/v1/workspaces/test-ws/meta", nil)
	wMeta := httptest.NewRecorder()
	router.ServeHTTP(wMeta, reqMeta)

	var metaRes struct {
		Code int                `json:"code"`
		Data model.WorkspaceMeta `json:"data"`
	}
	json.Unmarshal(wMeta.Body.Bytes(), &metaRes)

	found := false
	for _, f := range metaRes.Data.Folders {
		if f.ID == folder.ID && f.Name == "專案企劃" {
			found = true
			break
		}
	}
	if !found {
		t.Errorf("created folder not found in workspace meta")
	}

	// 3. 刪除資料夾
	reqDel := httptest.NewRequest("DELETE", "/api/v1/workspaces/test-ws/folders/"+folder.ID, nil)
	wDel := httptest.NewRecorder()
	router.ServeHTTP(wDel, reqDel)

	if wDel.Code != http.StatusOK {
		t.Fatalf("delete folder expected 200, got %d: %s", wDel.Code, wDel.Body.String())
	}

	// 4. 再次檢查 Meta 已不包含該資料夾
	wMeta2 := httptest.NewRecorder()
	router.ServeHTTP(wMeta2, reqMeta)
	var metaRes2 struct {
		Code int                `json:"code"`
		Data model.WorkspaceMeta `json:"data"`
	}
	json.Unmarshal(wMeta2.Body.Bytes(), &metaRes2)
	for _, f := range metaRes2.Data.Folders {
		if f.ID == folder.ID {
			t.Errorf("deleted folder still exists in workspace meta")
		}
	}
}
