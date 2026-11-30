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
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

func setupKanbanAndGraphRouter(t *testing.T, tempDir string, authUserID string) http.Handler {
	t.Helper()
	docH := &DocHandler{DataDir: tempDir}
	graphH := &GraphHandler{DataDir: tempDir}

	r := chi.NewRouter()
	if authUserID != "" {
		r.Use(func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				ctx := context.WithValue(req.Context(), auth.UserIDKey, authUserID)
				next.ServeHTTP(w, req.WithContext(ctx))
			})
		})
	}
	r.Put("/api/v1/workspaces/{ws}/docs/{id}", docH.SaveDoc)
	r.Get("/api/v1/workspaces/{ws}/docs/{id}", docH.GetDoc)
	r.Get("/api/v1/workspaces/{ws}/graph", graphH.GetGraph)
	r.Get("/api/v1/workspaces/{ws}/mindmap", graphH.GetMindmap)
	r.Get("/api/v1/workspaces/{ws}/search", docH.SearchDocs)
	r.Get("/api/v1/workspaces/{ws}/docs/{id}/export", docH.ExportDoc)
	return r
}

func TestGraphHandler_GetGraph_FiltersTasksTrashSubDocsAndBackfillsMissingTopLevel(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-graph-clean-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tempDir)

	wsID := "ws-graph-clean"
	docsDir := filepath.Join(tempDir, "workspaces", wsID, "docs")
	_ = os.MkdirAll(docsDir, 0755)
	now := time.Now().UnixMilli()

	meta := model.WorkspaceMeta{
		WorkspaceID: wsID,
		Name:        "我的空間",
		OwnerEmail:  "owner@example.com",
		Folders: []model.Folder{
			{ID: "folder-nativepay", Name: "NativePay"},
			{ID: "folder-trash", Name: "已刪資料夾", DeletedAt: time.Now().Unix()},
		},
		DocMeta: map[string]model.DocSummary{
			"doc-note-1": {ID: "doc-note-1", FolderID: "folder-nativepay", Title: "後台導入AI", UpdatedAt: now},
			"doc-note-2": {ID: "doc-note-2", FolderID: "folder-nativepay", Title: "指標變動分析", UpdatedAt: now},
			"doc-note-3": {ID: "doc-note-3", FolderID: "", Title: "尚未寫入圖譜的新筆記", UpdatedAt: now},
			"task-ai-1": {
				ID:        "task-ai-1",
				Title:     "Document route history, candidate channels, capacity constraints, and cost structures",
				IsTask:    true,
				UpdatedAt: now,
			},
			"doc-deleted": {
				ID:        "doc-deleted",
				Title:     "垃圾桶文件",
				DeletedAt: time.Now().Unix(),
				UpdatedAt: now,
			},
			"doc-sub-explicit": {
				ID:          "doc-sub-explicit",
				Title:       "顯式子頁卡片",
				IsSubDoc:    true,
				ParentDocID: "doc-note-1",
				UpdatedAt:   now,
			},
			"doc-sub-legacy": {
				ID:        "doc-sub-legacy",
				Title:     "舊版未標記子頁",
				UpdatedAt: now,
			},
		},
	}
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "meta.json"), meta)

	// doc-note-1 引用了舊版未標記子頁 doc-sub-legacy
	_ = storage.WriteJSONAtomic(filepath.Join(docsDir, "doc-note-1.json"), model.Document{
		ID: "doc-note-1", WorkspaceID: wsID, FolderID: "folder-nativepay", Title: "後台導入AI", UpdatedAt: now,
		Blocks: []model.Block{
			{ID: "b1", Type: "card", Content: "舊版子頁", Meta: map[string]interface{}{"subDocId": "doc-sub-legacy"}},
		},
	})

	// 模擬歷史殘留污染的 graph.json（含任務、已刪除、子頁、自連與無效連線，且漏掉 doc-note-3）
	pollutedGraph := model.GraphData{
		Nodes: []model.GraphNode{
			{ID: "doc-note-1", Title: "後台導入AI", FolderID: "folder-nativepay", Excerpt: "摘要1"},
			{ID: "doc-note-2", Title: "指標變動分析", FolderID: "folder-nativepay", Excerpt: "摘要2"},
			{ID: "task-ai-1", Title: "Document route history, candidate channels, capacity constraints", FolderID: ""},
			{ID: "doc-deleted", Title: "垃圾桶文件", FolderID: ""},
			{ID: "doc-sub-explicit", Title: "顯式子頁卡片", FolderID: ""},
			{ID: "doc-sub-legacy", Title: "舊版未標記子頁", FolderID: ""},
			{ID: "doc-ghost", Title: "孤兒殘留節點", FolderID: ""},
		},
		Links: []model.GraphLink{
			{Source: "doc-note-1", Target: "doc-note-2", Label: "mention"},
			{Source: "doc-note-1", Target: "doc-note-2", Label: "mention"}, // 重複連線應去重
			{Source: "doc-note-1", Target: "doc-note-1", Label: "self"},    // 自連應移除
			{Source: "doc-note-1", Target: "doc-sub-explicit", Label: "mention"},
			{Source: "doc-note-1", Target: "task-ai-1", Label: "mention"},
			{Source: "doc-deleted", Target: "doc-note-2", Label: "mention"},
		},
	}
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "graph.json"), pollutedGraph)

	router := setupKanbanAndGraphRouter(t, tempDir, "")

	// 1. 全工作區查詢
	req := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/graph", nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("預期 200，實際 %d: %s", rec.Code, rec.Body.String())
	}

	var resp struct {
		Code int             `json:"code"`
		Data model.GraphData `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("解析回應失敗: %v", err)
	}

	if len(resp.Data.Nodes) != 3 {
		t.Fatalf("預期僅回傳 3 篇活躍頂層筆記（含自動補齊的 doc-note-3），實際 %d: %+v", len(resp.Data.Nodes), resp.Data.Nodes)
	}
	nodeIDs := map[string]bool{}
	for _, n := range resp.Data.Nodes {
		nodeIDs[n.ID] = true
	}
	for _, want := range []string{"doc-note-1", "doc-note-2", "doc-note-3"} {
		if !nodeIDs[want] {
			t.Errorf("缺少應保留的活躍頂層筆記 %s", want)
		}
	}
	for _, forbidden := range []string{"task-ai-1", "doc-deleted", "doc-sub-explicit", "doc-sub-legacy", "doc-ghost"} {
		if nodeIDs[forbidden] {
			t.Errorf("不應出現非頂層活躍節點 %s", forbidden)
		}
	}

	if len(resp.Data.Links) != 1 || resp.Data.Links[0].Source != "doc-note-1" || resp.Data.Links[0].Target != "doc-note-2" {
		t.Fatalf("預期僅保留 1 條有效去重連線 doc-note-1 -> doc-note-2，實際 %+v", resp.Data.Links)
	}
	if len(resp.Data.Backlinks["doc-note-2"]) != 1 || resp.Data.Backlinks["doc-note-2"][0] != "doc-note-1" {
		t.Fatalf("預期 Backlinks 正確重建，實際 %+v", resp.Data.Backlinks)
	}

	// 2. 依資料夾篩選
	reqFolder := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/graph?folderId=folder-nativepay", nil)
	recFolder := httptest.NewRecorder()
	router.ServeHTTP(recFolder, reqFolder)
	var respFolder struct {
		Data model.GraphData `json:"data"`
	}
	_ = json.Unmarshal(recFolder.Body.Bytes(), &respFolder)
	if len(respFolder.Data.Nodes) != 2 {
		t.Fatalf("依 folder-nativepay 篩選預期 2 筆，實際 %d", len(respFolder.Data.Nodes))
	}

	// 3. 篩選未分類筆記
	reqUncat := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/graph?folderId=__uncategorized__", nil)
	recUncat := httptest.NewRecorder()
	router.ServeHTTP(recUncat, reqUncat)
	var respUncat struct {
		Data model.GraphData `json:"data"`
	}
	_ = json.Unmarshal(recUncat.Body.Bytes(), &respUncat)
	if len(respUncat.Data.Nodes) != 1 || respUncat.Data.Nodes[0].ID != "doc-note-3" {
		t.Fatalf("依 __uncategorized__ 篩選預期僅回傳 doc-note-3，實際 %+v", respUncat.Data.Nodes)
	}
}

func TestGraphHandler_GetGraph_EnforcesUserPermissions(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-graph-perm-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tempDir)

	wsID := "ws-perm"
	_ = os.MkdirAll(filepath.Join(tempDir, "workspaces", wsID, "docs"), 0755)
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "users.json"), []model.User{
		{ID: "u-owner", Email: "owner@example.com", Workspaces: []string{wsID}},
		{ID: "u-stranger", Email: "stranger@example.com", Workspaces: []string{}},
	})
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "meta.json"), model.WorkspaceMeta{
		WorkspaceID: wsID,
		Name:        "私密空間",
		OwnerEmail:  "owner@example.com",
		DocMeta: map[string]model.DocSummary{
			"doc-secret": {ID: "doc-secret", Title: "機密文件", OwnerEmail: "owner@example.com"},
		},
	})

	strangerRouter := setupKanbanAndGraphRouter(t, tempDir, "u-stranger")
	req := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/graph", nil)
	rec := httptest.NewRecorder()
	strangerRouter.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("無權限使用者預期回傳 403 Forbidden，實際 %d: %s", rec.Code, rec.Body.String())
	}
}

func TestDocHandler_SyncMetaAndGraph_ExcludesTasksSubDocsAndDeletedDocs(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-sync-graph-clean-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tempDir)

	wsID := "ws-sync-graph"
	_ = os.MkdirAll(filepath.Join(tempDir, "workspaces", wsID, "docs"), 0755)
	router := setupKanbanAndGraphRouter(t, tempDir, "")

	saveDoc := func(doc model.Document) {
		body, _ := json.Marshal(doc)
		req := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+doc.ID, bytes.NewReader(body))
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("儲存文件 %s 失敗 (%d): %s", doc.ID, rec.Code, rec.Body.String())
		}
	}

	// 1. 儲存頂層筆記 A、B（A mention B 且內嵌子頁 sub-1）
	saveDoc(model.Document{
		ID:    "doc-b",
		Title: "目標筆記B",
		Blocks: []model.Block{
			{ID: "b1", Type: "paragraph", Content: "內文B"},
		},
	})
	saveDoc(model.Document{
		ID:          "doc-sub-1",
		Title:       "卡片子頁",
		IsSubDoc:    true,
		ParentDocID: "doc-a",
		Blocks:      []model.Block{{ID: "s1", Type: "paragraph", Content: "子頁內容"}},
	})
	saveDoc(model.Document{
		ID:     "task-1",
		Title:  "Long English AI generated task title that should never enter graph.json",
		IsTask: true,
		Blocks: []model.Block{{ID: "t1", Type: "todo", Content: "任務內容"}},
	})
	saveDoc(model.Document{
		ID:    "doc-a",
		Title: "主筆記A",
		Blocks: []model.Block{
			{ID: "a1", Type: "paragraph", Content: "參考 @[目標筆記B](doc-b)"},
			{ID: "a2", Type: "card", Content: "卡片子頁", Meta: map[string]interface{}{"subDocId": "doc-sub-1"}},
		},
	})

	var graph model.GraphData
	if err := storage.ReadJSON(filepath.Join(tempDir, "workspaces", wsID, "graph.json"), &graph); err != nil {
		t.Fatalf("讀取 graph.json 失敗: %v", err)
	}

	if len(graph.Nodes) != 2 {
		t.Fatalf("graph.json 預期僅有 doc-a 與 doc-b 共 2 個節點，實際 %d: %+v", len(graph.Nodes), graph.Nodes)
	}
	for _, n := range graph.Nodes {
		if n.ID == "task-1" || n.ID == "doc-sub-1" {
			t.Fatalf("不應將任務或子頁寫入 graph.json: %+v", n)
		}
	}
	if len(graph.Links) != 1 || graph.Links[0].Source != "doc-a" || graph.Links[0].Target != "doc-b" {
		t.Fatalf("預期僅保留頂層雙向連結 doc-a -> doc-b（不含子頁連結），實際 %+v", graph.Links)
	}
}

func TestKanbanBlock_PersistenceExportHTMLSearchAndAIExtraction(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-kanban-e2e-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tempDir)

	wsID := "ws-kanban"
	_ = os.MkdirAll(filepath.Join(tempDir, "workspaces", wsID, "docs"), 0755)
	router := setupKanbanAndGraphRouter(t, tempDir, "")

	kanbanBlock := model.Block{
		ID:      "blk-kb-1",
		Type:    "kanban",
		Content: "Q4 產品看板",
		Meta: map[string]interface{}{
			"kanbanTitle": "Q4 產品看板",
			"kanbanColumns": []interface{}{
				map[string]interface{}{
					"id":    "col-todo",
					"title": "待辦",
					"color": "slate",
					"cards": []interface{}{
						map[string]interface{}{
							"id":          "card-1",
							"title":       "整合支付通道 <script>alert(1)</script>",
							"description": "評估手續費與風控",
							"tag":         "高優先",
							"done":        false,
						},
					},
				},
				map[string]interface{}{
					"id":    "col-done",
					"title": "已完成",
					"color": "emerald",
					"cards": []interface{}{
						map[string]interface{}{
							"id":    "card-2",
							"title": "上線看板區塊",
							"done":  true,
						},
					},
				},
			},
		},
	}

	payload, _ := json.Marshal(model.Document{
		ID:     "doc-kb",
		Title:  "季度執行計畫",
		Blocks: []model.Block{kanbanBlock},
	})
	putReq := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/doc-kb", bytes.NewReader(payload))
	putRec := httptest.NewRecorder()
	router.ServeHTTP(putRec, putReq)
	if putRec.Code != http.StatusOK {
		t.Fatalf("儲存含 Kanban 區塊文件失敗: %d %s", putRec.Code, putRec.Body.String())
	}

	// 1. 讀回驗證完整持久化
	getReq := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/docs/doc-kb", nil)
	getRec := httptest.NewRecorder()
	router.ServeHTTP(getRec, getReq)
	var getResp struct {
		Data struct {
			Document model.Document `json:"document"`
		} `json:"data"`
	}
	_ = json.Unmarshal(getRec.Body.Bytes(), &getResp)
	if len(getResp.Data.Document.Blocks) != 1 || getResp.Data.Document.Blocks[0].Type != "kanban" {
		t.Fatalf("讀回 Kanban 區塊型別不符: %+v", getResp.Data.Document.Blocks)
	}
	cols := extractKanbanColumns(getResp.Data.Document.Blocks[0].Meta)
	if len(cols) != 2 || len(cols[0].Cards) != 1 || !cols[1].Cards[0].Done {
		t.Fatalf("讀回 Kanban 欄位與卡片資料遺失: %+v", cols)
	}

	// 2. Markdown 匯出
	expReq := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/docs/doc-kb/export?format=markdown", nil)
	expRec := httptest.NewRecorder()
	router.ServeHTTP(expRec, expReq)
	md := expRec.Body.String()
	for _, want := range []string{"### Q4 產品看板", "#### 待辦", "- [ ] 整合支付通道", "(`高優先`)", "#### 已完成", "- [x] 上線看板區塊"} {
		if !strings.Contains(md, want) {
			t.Errorf("匯出 Markdown 缺少預期片段 %q:\n%s", want, md)
		}
	}

	// 3. 公開單頁 HTML 渲染與 XSS 轉義防護
	htmlOut := RenderSingleHTML(getResp.Data.Document)
	if strings.Contains(htmlOut, "<script>alert(1)</script>") {
		t.Fatalf("RenderSingleHTML 未轉義看板卡片中的 script 標籤！")
	}
	if !strings.Contains(htmlOut, "Q4 產品看板") || !strings.Contains(htmlOut, "上線看板區塊") {
		t.Errorf("RenderSingleHTML 缺少看板標題或卡片內容")
	}

	// 4. 全文搜尋能搜到看板卡片文字
	searchReq := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/search?q=%E9%A2%A8%E6%8E%A7", nil)
	searchRec := httptest.NewRecorder()
	router.ServeHTTP(searchRec, searchReq)
	if !strings.Contains(searchRec.Body.String(), "doc-kb") {
		t.Errorf("SearchDocs 應能搜尋到看板卡片描述中的「風控」，實際回傳: %s", searchRec.Body.String())
	}

	// 5. AI 上下文提取完整讀取看板欄位與卡片
	aiH := &AIHandler{DataDir: tempDir}
	budget := 10
	extracted := aiH.extractDocTextWithActiveSubDocs(wsID, getResp.Data.Document, nil, nil, true, 0, map[string]bool{"doc-kb": true}, &budget)
	for _, want := range []string{"[看板] Q4 產品看板", "整合支付通道", "高優先", "上線看板區塊"} {
		if !strings.Contains(extracted, want) {
			t.Errorf("AI 上下文提取缺少看板片段 %q:\n%s", want, extracted)
		}
	}
}

func TestGraphHandler_ExcludesDirtyMetaTasks_NormalizesDeletedFolderDocs_AndGuardsFolderCycles(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-graph-dirty-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tempDir)

	wsID := "ws-dirty"
	docsDir := filepath.Join(tempDir, "workspaces", wsID, "docs")
	_ = os.MkdirAll(docsDir, 0755)
	now := time.Now().UnixMilli()

	// 歷史髒資料：
	// 1) task-dirty-meta 在 meta.json 漏標 IsTask=true，但實體檔 docs/task-dirty-meta.json 為 IsTask=true
	// 2) doc-orphan-folder 屬於已軟刪除資料夾 folder-del，應正規化為未分類並於 Mindmap 正常出現
	// 3) folder-cyc-a <-> folder-cyc-b 形成循環資料夾，GetMindmap 不得堆疊溢位
	meta := model.WorkspaceMeta{
		WorkspaceID: wsID,
		Name:        "修復空間",
		Folders: []model.Folder{
			{ID: "folder-del", Name: "已刪除資料夾", DeletedAt: time.Now().Unix()},
			{ID: "folder-cyc-a", Name: "循環A", ParentID: "folder-cyc-b"},
			{ID: "folder-cyc-b", Name: "循環B", ParentID: "folder-cyc-a"},
		},
		DocMeta: map[string]model.DocSummary{
			"task-dirty-meta":   {ID: "task-dirty-meta", Title: "Legacy English Task Missing Meta Flag", UpdatedAt: now},
			"doc-orphan-folder": {ID: "doc-orphan-folder", FolderID: "folder-del", Title: "已刪資料夾內的筆記", UpdatedAt: now},
		},
	}
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "meta.json"), meta)
	_ = storage.WriteJSONAtomic(filepath.Join(docsDir, "task-dirty-meta.json"), model.Document{
		ID: "task-dirty-meta", WorkspaceID: wsID, Title: "Legacy English Task Missing Meta Flag", IsTask: true, UpdatedAt: now,
	})
	_ = storage.WriteJSONAtomic(filepath.Join(docsDir, "doc-orphan-folder.json"), model.Document{
		ID: "doc-orphan-folder", WorkspaceID: wsID, FolderID: "folder-del", Title: "已刪資料夾內的筆記", UpdatedAt: now,
	})

	router := setupKanbanAndGraphRouter(t, tempDir, "")

	// 1. GetGraph 應排除 task-dirty-meta，且把 doc-orphan-folder 正規化為 folderId=""
	reqGraph := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/graph", nil)
	recGraph := httptest.NewRecorder()
	router.ServeHTTP(recGraph, reqGraph)
	if recGraph.Code != http.StatusOK {
		t.Fatalf("GetGraph 失敗: %d %s", recGraph.Code, recGraph.Body.String())
	}
	var graphResp struct {
		Data model.GraphData `json:"data"`
	}
	_ = json.Unmarshal(recGraph.Body.Bytes(), &graphResp)
	if len(graphResp.Data.Nodes) != 1 || graphResp.Data.Nodes[0].ID != "doc-orphan-folder" {
		t.Fatalf("預期僅回傳 doc-orphan-folder（排除實體為任務之 task-dirty-meta），實際: %+v", graphResp.Data.Nodes)
	}
	if graphResp.Data.Nodes[0].FolderID != "" {
		t.Fatalf("指向已刪除資料夾的活躍文件預期正規化為未分類 FolderID=\"\"，實際 %q", graphResp.Data.Nodes[0].FolderID)
	}

	// 2. GetMindmap 不得包含 task-dirty-meta、不得因循環資料夾崩潰，且應包含已正規化的 doc-orphan-folder
	reqMind := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/mindmap", nil)
	recMind := httptest.NewRecorder()
	router.ServeHTTP(recMind, reqMind)
	if recMind.Code != http.StatusOK {
		t.Fatalf("GetMindmap 失敗: %d %s", recMind.Code, recMind.Body.String())
	}
	mindBody := recMind.Body.String()
	if strings.Contains(mindBody, "task-dirty-meta") {
		t.Fatalf("GetMindmap 不得洩漏實體為任務的歷史髒資料: %s", mindBody)
	}
	if !strings.Contains(mindBody, "doc-orphan-folder") {
		t.Fatalf("GetMindmap 應保留原所屬已刪資料夾的活躍文件（歸入根層未分類）: %s", mindBody)
	}
}
