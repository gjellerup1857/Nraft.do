package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/publish"
	"nraft.do/backend/internal/storage"
)

type batchCountingS3Client struct {
	*MockS3ClientExtended
	metaPutCount int64
	deleteDelay  time.Duration
}

func (c *batchCountingS3Client) PutObject(ctx context.Context, params *s3.PutObjectInput, optFns ...func(*s3.Options)) (*s3.PutObjectOutput, error) {
	if strings.HasSuffix(aws.ToString(params.Key), "/meta.json") {
		atomic.AddInt64(&c.metaPutCount, 1)
	}
	return c.MockS3ClientExtended.PutObject(ctx, params, optFns...)
}

func (c *batchCountingS3Client) DeleteObject(ctx context.Context, params *s3.DeleteObjectInput, optFns ...func(*s3.Options)) (*s3.DeleteObjectOutput, error) {
	if c.deleteDelay > 0 {
		time.Sleep(c.deleteDelay)
	}
	return c.MockS3ClientExtended.DeleteObject(ctx, params, optFns...)
}

func setupBatchDeleteTestRouter(t *testing.T, r2Pub *publish.R2Publisher) (*chi.Mux, string, *DocHandler) {
	t.Helper()
	tempDir, err := os.MkdirTemp("", "nraft-batch-delete-test-*")
	if err != nil {
		t.Fatalf("建立臨時目錄失敗: %v", err)
	}
	h := &DocHandler{DataDir: tempDir, R2Publisher: r2Pub}
	r := chi.NewRouter()
	r.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
		ws.Put("/docs/{id}", h.SaveDoc)
		ws.Post("/docs/batch-delete", h.BatchDeleteDocs)
		ws.Get("/meta", h.GetMeta)
		ws.Get("/trash", h.GetTrash)
	})
	return r, tempDir, h
}

func saveTestDoc(t *testing.T, router *chi.Mux, wsID string, doc model.Document) {
	t.Helper()
	body, _ := json.Marshal(doc)
	req := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+doc.ID, bytes.NewReader(body))
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("建立測試文件 %s 失敗: %d %s", doc.ID, w.Code, w.Body.String())
	}
}

func TestBatchDeleteDocs_SoftDeleteCascadeGraphAndTrash(t *testing.T) {
	router, tempDir, h := setupBatchDeleteTestRouter(t, nil)
	defer os.RemoveAll(tempDir)
	wsID := "ws-batch-del"

	// 建立子頁：sub-exclusive 僅被 task-1 引用，sub-shared 同時被 task-1 與 keeper 引用
	saveTestDoc(t, router, wsID, model.Document{
		ID: "sub-exclusive", WorkspaceID: wsID, Title: "獨佔子頁", IsSubDoc: true, ParentDocID: "task-1",
	})
	saveTestDoc(t, router, wsID, model.Document{
		ID: "sub-shared", WorkspaceID: wsID, Title: "共用子頁", IsSubDoc: true, ParentDocID: "task-1",
	})
	saveTestDoc(t, router, wsID, model.Document{
		ID: "task-1", WorkspaceID: wsID, Title: "獨立任務1", IsTask: true, IsPublic: true,
		Blocks: []model.Block{
			{ID: "b1", Type: "card", Meta: map[string]interface{}{"group": "card", "subDocId": "sub-exclusive"}},
			{ID: "b2", Type: "page", Meta: map[string]interface{}{"group": "page", "subDocId": "sub-shared"}},
		},
	})
	saveTestDoc(t, router, wsID, model.Document{
		ID: "task-2", WorkspaceID: wsID, Title: "獨立任務2", IsTask: true, IsPublic: true,
	})
	saveTestDoc(t, router, wsID, model.Document{
		ID: "keeper", WorkspaceID: wsID, Title: "保留文件",
		Blocks: []model.Block{
			{ID: "b3", Type: "card", Meta: map[string]interface{}{"group": "card", "subDocId": "sub-shared"}},
		},
	})

	// 寫入圖譜資料以驗證單次原子移除
	_ = storage.WriteJSONAtomic(h.getGraphPath(wsID), model.GraphData{
		Nodes: []model.GraphNode{{ID: "task-1"}, {ID: "task-2"}, {ID: "sub-exclusive"}, {ID: "keeper"}},
		Links: []model.GraphLink{{Source: "task-1", Target: "keeper"}, {Source: "keeper", Target: "sub-shared"}},
	})

	reqBody, _ := json.Marshal(map[string]interface{}{
		"docIds": []string{"task-1", "task-2", "task-1", "doc-missing"},
	})
	req := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/docs/batch-delete", bytes.NewReader(reqBody))
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("BatchDeleteDocs 回傳非 200: %d %s", w.Code, w.Body.String())
	}
	var res struct {
		Code             int      `json:"code"`
		DeletedDocIDs    []string `json:"deletedDocIds"`
		DeletedSubDocIDs []string `json:"deletedSubDocIds"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
		t.Fatalf("解析回應失敗: %v", err)
	}
	if len(res.DeletedDocIDs) != 2 || res.DeletedDocIDs[0] != "task-1" || res.DeletedDocIDs[1] != "task-2" {
		t.Fatalf("期望刪除 [task-1, task-2]，實際得到 %v", res.DeletedDocIDs)
	}
	if len(res.DeletedSubDocIDs) != 1 || res.DeletedSubDocIDs[0] != "sub-exclusive" {
		t.Fatalf("期望僅級聯刪除 [sub-exclusive] 並保留共用 sub-shared，實際得到 %v", res.DeletedSubDocIDs)
	}

	// 驗證磁碟、Meta、公開檔、圖譜與垃圾桶
	var meta model.WorkspaceMeta
	if err := storage.ReadJSON(h.getMetaPath(wsID), &meta); err != nil {
		t.Fatalf("讀取 Meta 失敗: %v", err)
	}
	if meta.DocMeta["task-1"].DeletedAt == 0 || meta.DocMeta["task-2"].DeletedAt == 0 || meta.DocMeta["sub-exclusive"].DeletedAt == 0 {
		t.Fatalf("目標或獨佔子頁應已標記 DeletedAt")
	}
	if meta.DocMeta["keeper"].DeletedAt != 0 || meta.DocMeta["sub-shared"].DeletedAt != 0 || meta.DocMeta["sub-shared"].ParentDocID != "keeper" {
		t.Fatalf("保留文件與共用子頁不應受影響且應轉掛 keeper，實際: keeper=%+v subShared=%+v", meta.DocMeta["keeper"], meta.DocMeta["sub-shared"])
	}
	if _, err := os.Stat(filepath.Join(tempDir, "workspaces", wsID, "public", "task-1.html")); !os.IsNotExist(err) {
		t.Fatalf("task-1 本機公開 HTML 應已清理")
	}

	var graph model.GraphData
	_ = storage.ReadJSON(h.getGraphPath(wsID), &graph)
	if len(graph.Nodes) != 1 || graph.Nodes[0].ID != "keeper" || len(graph.Links) != 1 {
		t.Fatalf("圖譜應移除已刪節點與連結並保留 keeper，實際: %+v", graph)
	}

	reqTrash := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/trash", nil)
	wTrash := httptest.NewRecorder()
	router.ServeHTTP(wTrash, reqTrash)
	if !strings.Contains(wTrash.Body.String(), "獨立任務1") || !strings.Contains(wTrash.Body.String(), "獨立任務2") {
		t.Fatalf("垃圾桶列表應包含被批量軟刪除之任務: %s", wTrash.Body.String())
	}
}

func TestBatchDeleteDocs_ValidationAndViewerGuard(t *testing.T) {
	router, tempDir, _ := setupBatchDeleteTestRouter(t, nil)
	defer os.RemoveAll(tempDir)
	wsID := "ws-batch-guard"

	// 1. viewer 權限阻擋
	body, _ := json.Marshal(map[string]interface{}{"docIds": []string{"doc-1"}})
	reqViewer := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/docs/batch-delete", bytes.NewReader(body))
	reqViewer = reqViewer.WithContext(context.WithValue(reqViewer.Context(), WorkspaceRoleKey, "viewer"))
	wViewer := httptest.NewRecorder()
	router.ServeHTTP(wViewer, reqViewer)
	if wViewer.Code != http.StatusForbidden {
		t.Fatalf("viewer 應回傳 403 Forbidden，實際 %d", wViewer.Code)
	}

	// 2. 空陣列拒絕
	emptyBody, _ := json.Marshal(map[string]interface{}{"docIds": []string{"  ", ""}})
	reqEmpty := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/docs/batch-delete", bytes.NewReader(emptyBody))
	wEmpty := httptest.NewRecorder()
	router.ServeHTTP(wEmpty, reqEmpty)
	if wEmpty.Code != http.StatusBadRequest {
		t.Fatalf("空 docIds 應回傳 400 Bad Request，實際 %d", wEmpty.Code)
	}

	// 3. 目錄穿越拒絕
	traversalBody, _ := json.Marshal(map[string]interface{}{"docIds": []string{"../etc/passwd"}})
	reqTrav := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/docs/batch-delete", bytes.NewReader(traversalBody))
	wTrav := httptest.NewRecorder()
	router.ServeHTTP(wTrav, reqTrav)
	if wTrav.Code != http.StatusBadRequest {
		t.Fatalf("非法目錄穿越 ID 應回傳 400 Bad Request，實際 %d", wTrav.Code)
	}
}

func TestBatchDeleteDocs_ConcurrentR2CleanupAndSingleMetaSync(t *testing.T) {
	tempDir, basePub, baseS3 := setupExtendedTestEnv(t)
	defer os.RemoveAll(tempDir)

	countingS3 := &batchCountingS3Client{
		MockS3ClientExtended: baseS3,
		deleteDelay:          15 * time.Millisecond,
	}
	r2Pub := &publish.R2Publisher{
		Config:   basePub.Config,
		S3Client: countingS3,
	}
	h := &DocHandler{DataDir: tempDir, R2Publisher: r2Pub}
	r := chi.NewRouter()
	r.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
		ws.Put("/docs/{id}", h.SaveDoc)
		ws.Post("/docs/batch-delete", h.BatchDeleteDocs)
	})

	wsID := "ws-r2-batch"
	// 建立擁有者工作區 meta 以觸發 SyncWorkspaceMeta
	_ = storage.WriteJSONAtomic(h.getMetaPath(wsID), model.WorkspaceMeta{
		WorkspaceID: wsID,
		OwnerEmail:  "owner@example.com",
	})

	docIDs := make([]string, 0, 16)
	for i := 0; i < 16; i++ {
		id := "task-r2-" + string(rune('a'+i))
		docIDs = append(docIDs, id)
		saveTestDoc(t, r, wsID, model.Document{
			ID:          id,
			WorkspaceID: wsID,
			Title:       "R2 任務 " + id,
			OwnerEmail:  "owner@example.com",
			IsTask:      true,
		})
	}

	// 重置 SaveDoc 期間產生的 meta.json 上傳計數，專測 BatchDeleteDocs
	atomic.StoreInt64(&countingS3.metaPutCount, 0)

	start := time.Now()
	body, _ := json.Marshal(map[string]interface{}{"docIds": docIDs})
	req := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/docs/batch-delete", bytes.NewReader(body))
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	elapsed := time.Since(start)

	if w.Code != http.StatusOK {
		t.Fatalf("BatchDeleteDocs R2 失敗: %d %s", w.Code, w.Body.String())
	}
	if metaPuts := atomic.LoadInt64(&countingS3.metaPutCount); metaPuts != 1 {
		t.Fatalf("期望整批 BatchDeleteDocs 僅同步 1 次 meta.json 至 R2，實際同步 %d 次", metaPuts)
	}
	// 確認所有 16 篇公開單頁 HTML 與工作區 JSON 皆有進 R2 Deleted
	countingS3.Lock()
	for _, id := range docIDs {
		expectedSingleHTMLKey := id + ".html"
		if !countingS3.Deleted[expectedSingleHTMLKey] {
			countingS3.Unlock()
			t.Fatalf("缺少 R2 單頁清理物件: %s", expectedSingleHTMLKey)
		}
		expectedWsDocKey := "users/" + publish.SanitizeEmailKey("owner@example.com") + "/workspaces/" + wsID + "/folders/folder-root/docs/" + id + ".json"
		if !countingS3.Deleted[expectedWsDocKey] {
			countingS3.Unlock()
			t.Fatalf("缺少 R2 工作區文件清理物件: %s", expectedWsDocKey)
		}
	}
	countingS3.Unlock()

	// 16 篇每篇約 3 個 R2 key * 15ms 串行至少需 ~720ms；8 worker 並發應大幅低於 550ms
	if elapsed >= 550*time.Millisecond {
		t.Fatalf("並發 R2 清理效能未達預期：耗時 %v (>= 550ms)", elapsed)
	}
}
