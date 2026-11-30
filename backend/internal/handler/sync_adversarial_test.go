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
	"time"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

func TestAdversarial_SyncDocWithConflictCheck_MustSyncMeta(t *testing.T) {
	tempDir, publisher, _ := setupTestEnvironment(t)
	defer os.RemoveAll(tempDir)

	docHandler := &DocHandler{
		DataDir:     tempDir,
		R2Publisher: publisher,
	}
	syncHandler := &SyncHandler{
		DataDir:    tempDir,
		DocHandler: docHandler,
	}

	wsID := "ws-sync-test"
	docID := "doc-sync-01"

	reqPayload := ResolveConflictRequest{
		ClientBaseVer: 0,
		ClientDoc: model.Document{
			ID:       docID,
			Title:    "離線同步文件標題",
			FolderID: "folder-root",
			IsPublic: true,
			Blocks: []model.Block{
				{ID: "b1", Type: "paragraph", Content: "離線編輯並同步的內容"},
			},
			UpdatedAt: time.Now().UnixMilli(),
		},
	}
	body, _ := json.Marshal(reqPayload)

	req := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/sync/conflict-check", bytes.NewReader(body))
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("ws", wsID)
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))

	rec := httptest.NewRecorder()
	syncHandler.SyncDocWithConflictCheck(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("預期 HTTP 200, 實際得到: %d", rec.Code)
	}

	// 檢查 meta.json 是否正確同步記錄了 PublicURL
	metaPath := filepath.Join(tempDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	if err := storage.ReadJSON(metaPath, &meta); err != nil {
		t.Fatalf("無法讀取 meta.json: %v", err)
	}

	summary, ok := meta.DocMeta[docID]
	if !ok {
		t.Fatalf("meta.DocMeta 未同步記錄該同步文檔: %s", docID)
	}
	if summary.PublicURL == "" {
		t.Errorf("meta.DocMeta 中的文檔 PublicURL 為空，離線同步未同步更新元資料")
	}
	if !summary.IsPublic {
		t.Errorf("meta.DocMeta 中的文檔 IsPublic 未更新為 true")
	}
}
