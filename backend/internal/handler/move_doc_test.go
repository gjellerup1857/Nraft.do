package handler_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/handler"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

func TestMoveDoc_SameWorkspaceAndCrossWorkspace(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-test-movedoc-*")
	if err != nil {
		t.Fatalf("無法建立暫存目錄: %v", err)
	}
	defer os.RemoveAll(tempDir)

	ws1 := "ws-source"
	ws2 := "ws-target"
	userID := "user-tester-001"
	userEmail := "tester@example.com"

	// 建立兩個工作區與使用者資訊
	_ = os.MkdirAll(filepath.Join(tempDir, "workspaces", ws1, "docs"), 0755)
	_ = os.MkdirAll(filepath.Join(tempDir, "workspaces", ws2, "docs"), 0755)
	usersMap := map[string]model.User{
		userEmail: {
			ID:          userID,
			Email:       userEmail,
			Workspaces:  []string{ws1, ws2},
			DisplayName: "Tester",
		},
	}
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "users.json"), usersMap)

	meta1 := model.WorkspaceMeta{
		WorkspaceID: ws1,
		Name:        "來源工作區",
		OwnerEmail:  userEmail,
		Folders: []model.Folder{
			{ID: "f-1", Name: "資料夾一"},
			{ID: "f-2", Name: "資料夾二"},
		},
		DocMeta: map[string]model.DocSummary{
			"doc-move-1": {
				ID:        "doc-move-1",
				Title:     "測試待移動文檔",
				FolderID:  "f-1",
				UpdatedAt: time.Now().UnixMilli(),
			},
		},
		Members: []model.WorkspaceMember{
			{Email: userEmail, Role: "owner"},
		},
	}
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", ws1, "meta.json"), meta1)

	meta2 := model.WorkspaceMeta{
		WorkspaceID: ws2,
		Name:        "目標工作區",
		OwnerEmail:  userEmail,
		Folders: []model.Folder{
			{ID: "f-target", Name: "目標資料夾"},
		},
		DocMeta: make(map[string]model.DocSummary),
		Members: []model.WorkspaceMember{
			{Email: userEmail, Role: "owner"},
		},
	}
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", ws2, "meta.json"), meta2)

	initialDoc := model.Document{
		ID:          "doc-move-1",
		WorkspaceID: ws1,
		FolderID:    "f-1",
		Title:       "測試待移動文檔",
		Blocks: []model.Block{
			{ID: "b-1", Type: "text", Content: "內文段落一"},
		},
	}
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", ws1, "docs", "doc-move-1.json"), initialDoc)

	docHandler := &handler.DocHandler{DataDir: tempDir}

	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			ctx := context.WithValue(req.Context(), auth.UserIDKey, userID)
			next.ServeHTTP(w, req.WithContext(ctx))
		})
	})
	r.Post("/api/v1/workspaces/{ws}/docs/{id}/move", docHandler.MoveDoc)

	// 1. 測試同工作區內移動至資料夾二 (f-2)
	moveSameReq := map[string]string{
		"targetWorkspaceId": ws1,
		"targetFolderId":    "f-2",
	}
	bodyBytes, _ := json.Marshal(moveSameReq)
	req1 := httptest.NewRequest("POST", "/api/v1/workspaces/"+ws1+"/docs/doc-move-1/move", bytes.NewReader(bodyBytes))
	rec1 := httptest.NewRecorder()
	r.ServeHTTP(rec1, req1)

	if rec1.Code != http.StatusOK {
		t.Fatalf("同工作區移動失敗，HTTP 狀態碼: %d，內容: %s", rec1.Code, rec1.Body.String())
	}

	var updatedDoc model.Document
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", ws1, "docs", "doc-move-1.json"), &updatedDoc)
	if updatedDoc.FolderID != "f-2" {
		t.Errorf("預期 FolderID 為 f-2，實際為: %s", updatedDoc.FolderID)
	}

	var updatedMeta1 model.WorkspaceMeta
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", ws1, "meta.json"), &updatedMeta1)
	if updatedMeta1.DocMeta["doc-move-1"].FolderID != "f-2" {
		t.Errorf("預期 meta1 中的 docMeta FolderID 為 f-2，實際為: %s", updatedMeta1.DocMeta["doc-move-1"].FolderID)
	}

	// 2. 測試跨工作區移動至 ws2 的 f-target
	moveCrossReq := map[string]string{
		"targetWorkspaceId": ws2,
		"targetFolderId":    "f-target",
	}
	bodyCrossBytes, _ := json.Marshal(moveCrossReq)
	req2 := httptest.NewRequest("POST", "/api/v1/workspaces/"+ws1+"/docs/doc-move-1/move", bytes.NewReader(bodyCrossBytes))
	rec2 := httptest.NewRecorder()
	r.ServeHTTP(rec2, req2)

	if rec2.Code != http.StatusOK {
		t.Fatalf("跨工作區移動失敗，HTTP 狀態碼: %d，內容: %s", rec2.Code, rec2.Body.String())
	}

	// 驗證原工作區已無此文檔
	if _, err := os.Stat(filepath.Join(tempDir, "workspaces", ws1, "docs", "doc-move-1.json")); !os.IsNotExist(err) {
		t.Errorf("預期原工作區文檔已被刪除，但檔案仍存在")
	}
	var refreshedMeta1 model.WorkspaceMeta
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", ws1, "meta.json"), &refreshedMeta1)
	if _, exists := refreshedMeta1.DocMeta["doc-move-1"]; exists {
		t.Errorf("預期原工作區 meta.json 已移除該文檔摘要，但仍存在")
	}

	// 驗證目標工作區已有此文檔且 folderId 正確
	var targetDoc model.Document
	if err := storage.ReadJSON(filepath.Join(tempDir, "workspaces", ws2, "docs", "doc-move-1.json"), &targetDoc); err != nil {
		t.Fatalf("目標工作區文檔讀取失敗: %v", err)
	}
	if targetDoc.WorkspaceID != ws2 {
		t.Errorf("預期目標文檔 WorkspaceID 為 %s，實際為 %s", ws2, targetDoc.WorkspaceID)
	}
	if targetDoc.FolderID != "f-target" {
		t.Errorf("預期目標文檔 FolderID 為 f-target，實際為 %s", targetDoc.FolderID)
	}

	var updatedMeta2 model.WorkspaceMeta
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", ws2, "meta.json"), &updatedMeta2)
	if summary, exists := updatedMeta2.DocMeta["doc-move-1"]; !exists {
		t.Errorf("預期目標工作區 meta.json 包含該文檔摘要")
	} else if summary.FolderID != "f-target" {
		t.Errorf("預期目標工作區 meta.json docMeta FolderID 為 f-target，實際為 %s", summary.FolderID)
	}
}
