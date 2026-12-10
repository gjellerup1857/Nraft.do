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
	"time"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

func TestTodoDetailSubDoc_LifecycleSyncAndNoDuplicateTask(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-todo-subdoc-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tempDir)

	wsID := "ws-todo-sub"
	docsDir := filepath.Join(tempDir, "workspaces", wsID, "docs")
	if err := os.MkdirAll(docsDir, 0755); err != nil {
		t.Fatal(err)
	}

	now := time.Now().UnixMilli()
	meta := model.WorkspaceMeta{
		WorkspaceID: wsID,
		Name:        "任務詳情測試空間",
		OwnerEmail:  "owner@example.com",
		DocMeta: map[string]model.DocSummary{
			"doc-parent": {ID: "doc-parent", Title: "無標題頁面", UpdatedAt: now},
			"doc-sub-todo": {
				ID:          "doc-sub-todo",
				Title:       "我痕好",
				ParentDocID: "doc-parent",
				IsSubDoc:    true,
				UpdatedAt:   now,
			},
			"doc-secret-top": {
				ID:        "doc-secret-top",
				Title:     "機密頂層文件",
				UpdatedAt: now,
			},
		},
	}
	if err := storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "meta.json"), meta); err != nil {
		t.Fatal(err)
	}

	parentDoc := model.Document{
		ID:          "doc-parent",
		WorkspaceID: wsID,
		Title:       "無標題頁面",
		OwnerEmail:  "owner@example.com",
		CreatedAt:   now,
		UpdatedAt:   now,
		Blocks: []model.Block{
			{ID: "t1", Type: "todo", Content: "你好麻", Meta: map[string]interface{}{"checked": false}},
			{
				ID:      "t2",
				Type:    "todo",
				Content: "我痕好",
				Meta: map[string]interface{}{
					"checked":          false,
					"subDocId":         "doc-sub-todo",
					"cardTitle":        "我痕好",
					"cardExcerpt":      "",
					"taskScheduledIso": "2026-12-29",
					"taskDueIso":       "2026-12-22",
				},
			},
			// 惡意嘗試指向獨立頂層文件，不得被劫持隱藏
			{
				ID:      "t-atk",
				Type:    "todo",
				Content: "嘗試劫持",
				Meta:    map[string]interface{}{"subDocId": "doc-secret-top"},
			},
		},
	}
	subDoc := model.Document{
		ID:          "doc-sub-todo",
		WorkspaceID: wsID,
		ParentDocID: "doc-parent",
		IsSubDoc:    true,
		Title:       "我痕好",
		OwnerEmail:  "owner@example.com",
		CreatedAt:   now,
		UpdatedAt:   now,
		Blocks:      []model.Block{},
	}
	secretDoc := model.Document{
		ID:          "doc-secret-top",
		WorkspaceID: wsID,
		Title:       "機密頂層文件",
		OwnerEmail:  "owner@example.com",
		CreatedAt:   now,
		UpdatedAt:   now,
		Blocks:      []model.Block{{ID: "sb", Type: "paragraph", Content: "secret"}},
	}
	_ = storage.WriteJSONAtomic(filepath.Join(docsDir, "doc-parent.json"), parentDoc)
	_ = storage.WriteJSONAtomic(filepath.Join(docsDir, "doc-sub-todo.json"), subDoc)
	_ = storage.WriteJSONAtomic(filepath.Join(docsDir, "doc-secret-top.json"), secretDoc)

	docH := &DocHandler{DataDir: tempDir}
	r := chi.NewRouter()
	r.Put("/api/v1/workspaces/{ws}/docs/{id}", docH.SaveDoc)
	r.Get("/api/v1/public/docs/{id}", docH.GetPublicSharedDoc)

	// 1. 儲存母頁（含公開 link_view）
	parentDoc.CollaborationMode = "link_view"
	parentDoc.IsPublic = true
	body, _ := json.Marshal(parentDoc)
	req := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+wsID+"/docs/doc-parent", bytes.NewReader(body))
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("儲存母頁失敗: status=%d body=%s", w.Code, w.Body.String())
	}

	// 確認獨立頂層文件未被惡意 todo subDocId 劫持為子文檔
	var afterMeta model.WorkspaceMeta
	if err := storage.ReadJSON(filepath.Join(tempDir, "workspaces", wsID, "meta.json"), &afterMeta); err != nil {
		t.Fatal(err)
	}
	if afterMeta.DocMeta["doc-secret-top"].IsSubDoc || afterMeta.DocMeta["doc-secret-top"].ParentDocID != "" {
		t.Fatalf("頂層文件不應被 todo subDocId 劫持: %+v", afterMeta.DocMeta["doc-secret-top"])
	}

	// 2. 更新任務詳情子頁標題與內容（含一個段落與一個子待辦）
	subDoc.Title = "我很好"
	subDoc.Blocks = []model.Block{
		{ID: "c1", Type: "paragraph", Content: "吃屎啦"},
		{ID: "c2", Type: "todo", Content: "你好", Meta: map[string]interface{}{"checked": false}},
	}
	subBody, _ := json.Marshal(subDoc)
	reqSub := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+wsID+"/docs/doc-sub-todo", bytes.NewReader(subBody))
	wSub := httptest.NewRecorder()
	r.ServeHTTP(wSub, reqSub)
	if wSub.Code != http.StatusOK {
		t.Fatalf("儲存詳情子頁失敗: status=%d body=%s", wSub.Code, wSub.Body.String())
	}

	// 驗證母頁 todo 區塊自動回寫最新標題與多段摘要
	var updatedParent model.Document
	if err := storage.ReadJSON(filepath.Join(docsDir, "doc-parent.json"), &updatedParent); err != nil {
		t.Fatal(err)
	}
	todoBlk := updatedParent.Blocks[1]
	if todoBlk.Content != "我很好" {
		t.Fatalf("預期母頁 todo content 同步為「我很好」，實際為 %q", todoBlk.Content)
	}
	if ct, _ := todoBlk.Meta["cardTitle"].(string); ct != "我很好" {
		t.Fatalf("預期 cardTitle 同步為「我很好」，實際為 %q", ct)
	}
	if ex, _ := todoBlk.Meta["cardExcerpt"].(string); ex != "吃屎啦 · 你好" {
		t.Fatalf("預期 cardExcerpt 同步為「吃屎啦 · 你好」，實際為 %q", ex)
	}

	// 驗證 SQLite 任務索引不重複計數主任務，且有索引子待辦「你好」與同步後的「我很好」
	idx, err := storage.GetWorkspaceIndex(tempDir, wsID)
	if err != nil {
		t.Fatal(err)
	}
	tasks, err := idx.QueryTasks()
	if err != nil {
		t.Fatal(err)
	}
	foundMain := 0
	foundChild := 0
	for _, item := range tasks {
		if item.Content == "我很好" {
			foundMain++
		}
		if item.Content == "你好" && item.DocID == "doc-sub-todo" {
			foundChild++
		}
	}
	if foundMain != 1 {
		t.Fatalf("主任務「我很好」在索引中應剛好出現 1 次，實際=%d (tasks=%+v)", foundMain, tasks)
	}
	if foundChild != 1 {
		t.Fatalf("子待辦「你好」應被索引 1 次，實際=%d (tasks=%+v)", foundChild, tasks)
	}

	// 3. 公開分享 GetPublicDoc 應打包合法任務詳情子頁，但不洩漏機密頂層文件
	reqPub := httptest.NewRequest(http.MethodGet, "/api/v1/public/docs/doc-parent", nil)
	wPub := httptest.NewRecorder()
	r.ServeHTTP(wPub, reqPub)
	if wPub.Code != http.StatusOK {
		t.Fatalf("GetPublicDoc 失敗: status=%d body=%s", wPub.Code, wPub.Body.String())
	}
	var pubResp struct {
		Data struct {
			SubDocs map[string]model.Document `json:"subDocs"`
		} `json:"data"`
	}
	if err := json.Unmarshal(wPub.Body.Bytes(), &pubResp); err != nil {
		t.Fatal(err)
	}
	if _, ok := pubResp.Data.SubDocs["doc-sub-todo"]; !ok {
		t.Fatalf("GetPublicDoc 應附帶任務詳情子頁 doc-sub-todo")
	}
	if _, leaked := pubResp.Data.SubDocs["doc-secret-top"]; leaked {
		t.Fatalf("安全漏洞：GetPublicDoc 洩漏了機密頂層文件 doc-secret-top")
	}

	// 4. 刪除母頁 todo 區塊後，孤兒詳情子頁應自動軟刪除
	updatedParent.Blocks = []model.Block{updatedParent.Blocks[0]}
	delBody, _ := json.Marshal(updatedParent)
	reqDel := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+wsID+"/docs/doc-parent", bytes.NewReader(delBody))
	wDel := httptest.NewRecorder()
	r.ServeHTTP(wDel, reqDel)
	if wDel.Code != http.StatusOK {
		t.Fatalf("刪除 todo 後儲存母頁失敗: %d", wDel.Code)
	}
	var deletedSub model.Document
	if err := storage.ReadJSON(filepath.Join(docsDir, "doc-sub-todo.json"), &deletedSub); err != nil {
		t.Fatal(err)
	}
	if deletedSub.DeletedAt == 0 {
		t.Fatalf("移除具詳情頁 todo 區塊後，孤兒子頁 doc-sub-todo 應被軟刪除")
	}

	// 5. 靜態發布 renderBlockWithContext 對安全與惡意 todo subDocId 的防護
	safeHTML := renderBlockWithContext(model.Block{
		ID:      "p-safe",
		Type:    "todo",
		Content: "我很好",
		Meta:    map[string]interface{}{"subDocId": "doc-sub-todo", "cardExcerpt": "吃屎啦 · 你好"},
	}, "", "")
	if !strings.Contains(safeHTML, `href="doc-sub-todo.html"`) || !strings.Contains(safeHTML, "吃屎啦 · 你好") {
		t.Fatalf("靜態發布應輸出合法詳情頁連結與摘要，實際: %s", safeHTML)
	}
	xssHTML := renderBlockWithContext(model.Block{
		ID:      "p-xss",
		Type:    "todo",
		Content: "惡意任務",
		Meta:    map[string]interface{}{"subDocId": "javascript:alert(1)//"},
	}, "", "")
	if strings.Contains(xssHTML, "javascript:") || strings.Contains(xssHTML, "<a ") {
		t.Fatalf("靜態發布不得輸出非法 subDocId 連結: %s", xssHTML)
	}
}
