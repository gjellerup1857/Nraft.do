package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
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

func setupSubDocAndAIRegressionRouter(t *testing.T, tempDir string, authUserID string) http.Handler {
	t.Helper()
	docH := &DocHandler{DataDir: tempDir}
	syncH := &SyncHandler{DataDir: tempDir, DocHandler: docH}
	aiH := &AIHandler{DataDir: tempDir, AllowLocalhostForTest: true}

	r := chi.NewRouter()
	if authUserID != "" {
		r.Use(func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				ctx := context.WithValue(req.Context(), auth.UserIDKey, authUserID)
				next.ServeHTTP(w, req.WithContext(ctx))
			})
		})
	}
	r.Get("/api/v1/workspaces/{ws}/meta", docH.GetMeta)
	r.Put("/api/v1/workspaces/{ws}/docs/{id}", docH.SaveDoc)
	r.Delete("/api/v1/workspaces/{ws}/docs/{id}", docH.DeleteDoc)
	r.Post("/api/v1/workspaces/{ws}/docs/{id}/move", docH.MoveDoc)
	r.Get("/api/v1/workspaces/{ws}/trash", docH.GetTrash)
	r.Delete("/api/v1/workspaces/{ws}/trash", docH.EmptyTrash)
	r.Post("/api/v1/workspaces/{ws}/docs/{id}/restore", docH.RestoreDoc)
	r.Delete("/api/v1/workspaces/{ws}/trash/{id}", docH.PurgeTrashDoc)
	r.Get("/api/v1/workspaces/{ws}/sync/recent", syncH.GetRecentDocs)
	r.Post("/api/v1/workspaces/{ws}/ai/chat", aiH.StreamChat)
	return r
}

func TestSyncHandler_GetRecentDocs_ExcludesSoftDeletedDocs(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-sync-recent-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tempDir)

	wsID := "ws-sync-softdel"
	docsDir := filepath.Join(tempDir, "workspaces", wsID, "docs")
	_ = os.MkdirAll(docsDir, 0755)
	now := time.Now().UnixMilli()

	meta := model.WorkspaceMeta{
		WorkspaceID: wsID,
		Name:        "測試空間",
		DocMeta: map[string]model.DocSummary{
			"doc-active": {ID: "doc-active", Title: "活躍筆記", UpdatedAt: now, DeletedAt: 0},
			"doc-trash-meta": {
				ID:        "doc-trash-meta",
				Title:     "垃圾桶筆記",
				UpdatedAt: now,
				DeletedAt: time.Now().Unix(),
			},
			"doc-trash-disk": {
				ID:        "doc-trash-disk",
				Title:     "磁碟軟刪筆記",
				UpdatedAt: now,
				DeletedAt: 0, // 模擬 meta 與磁碟不同步時仍要擋下
			},
		},
	}
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "meta.json"), meta)
	_ = storage.WriteJSONAtomic(filepath.Join(docsDir, "doc-active.json"), model.Document{
		ID: "doc-active", WorkspaceID: wsID, Title: "活躍筆記", UpdatedAt: now,
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "保留內容"}},
	})
	_ = storage.WriteJSONAtomic(filepath.Join(docsDir, "doc-trash-meta.json"), model.Document{
		ID: "doc-trash-meta", WorkspaceID: wsID, Title: "垃圾桶筆記", UpdatedAt: now, DeletedAt: time.Now().Unix(),
	})
	_ = storage.WriteJSONAtomic(filepath.Join(docsDir, "doc-trash-disk.json"), model.Document{
		ID: "doc-trash-disk", WorkspaceID: wsID, Title: "磁碟軟刪筆記", UpdatedAt: now, DeletedAt: time.Now().Unix(),
	})

	router := setupSubDocAndAIRegressionRouter(t, tempDir, "")
	req := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/sync/recent?days=3", nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("預期 200，實際 %d: %s", rec.Code, rec.Body.String())
	}

	var resp struct {
		Code int `json:"code"`
		Data struct {
			Docs []model.Document `json:"docs"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("解析回應失敗: %v", err)
	}
	if len(resp.Data.Docs) != 1 || resp.Data.Docs[0].ID != "doc-active" {
		t.Fatalf("GetRecentDocs 應僅回傳 1 篇活躍文檔，實際回傳 %d 篇: %+v", len(resp.Data.Docs), resp.Data.Docs)
	}
}

func TestAIHandler_StreamChat_WorkspaceFallbackFilteringPermissionsAndEmbeddedSubDocs(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-ai-fallback-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tempDir)

	wsID := "ws-rebecca"
	docsDir := filepath.Join(tempDir, "workspaces", wsID, "docs")
	_ = os.MkdirAll(docsDir, 0755)
	now := time.Now().UnixMilli()
	delTs := time.Now().Unix()

	ownerID := "u-owner"
	ownerEmail := "owner@example.com"
	collabID := "u-collab"
	collabEmail := "collab@example.com"
	outsiderID := "u-outsider"
	outsiderEmail := "outsider@example.com"

	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "users.json"), map[string]model.User{
		ownerEmail:    {ID: ownerID, Email: ownerEmail, Workspaces: []string{wsID}},
		collabEmail:   {ID: collabID, Email: collabEmail, Workspaces: []string{"ws-other"}},
		outsiderEmail: {ID: outsiderID, Email: outsiderEmail, Workspaces: []string{"ws-outsider"}},
	})

	meta := model.WorkspaceMeta{
		WorkspaceID: wsID,
		Name:        "自己的房間",
		OwnerEmail:  ownerEmail,
		Members:     []model.WorkspaceMember{{Email: ownerEmail, Role: "owner"}},
		DocMeta: map[string]model.DocSummary{
			"doc-top-1":       {ID: "doc-top-1", Title: "後台導入AI", OwnerEmail: ownerEmail, UpdatedAt: now + 20},
			"doc-top-2":       {ID: "doc-top-2", Title: "自然語言查詢", OwnerEmail: ownerEmail, UpdatedAt: now + 10},
			"sub-card-1":      {ID: "sub-card-1", Title: "權限控管方案", OwnerEmail: ownerEmail, UpdatedAt: now, IsSubDoc: true, ParentDocID: "doc-top-1"},
			"sub-card-nested": {ID: "sub-card-nested", Title: "二層細部規格", OwnerEmail: ownerEmail, UpdatedAt: now, IsSubDoc: true, ParentDocID: "sub-card-1"},
			"sub-legacy":      {ID: "sub-legacy", Title: "舊版未標記卡片", OwnerEmail: ownerEmail, UpdatedAt: now}, // 未標 IsSubDoc 但被 doc-top-1 引用
			"sub-deleted":     {ID: "sub-deleted", Title: "已刪卡片機密", OwnerEmail: ownerEmail, UpdatedAt: now, DeletedAt: delTs, IsSubDoc: true, ParentDocID: "doc-top-1"},
			"doc-trash-1":     {ID: "doc-trash-1", Title: "垃圾桶機密", OwnerEmail: ownerEmail, UpdatedAt: now, DeletedAt: delTs},
			"doc-task-1":      {ID: "doc-task-1", Title: "買牛奶任務", OwnerEmail: ownerEmail, UpdatedAt: now, IsTask: true},
		},
	}
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "meta.json"), meta)

	// 頂層文件 1：含活躍卡片（帶二層子頁 + 循環回指測試）、舊版未標記卡片、已軟刪卡片
	_ = storage.WriteJSONAtomic(filepath.Join(docsDir, "doc-top-1.json"), model.Document{
		ID: "doc-top-1", WorkspaceID: wsID, Title: "後台導入AI", OwnerEmail: ownerEmail, UpdatedAt: now + 20,
		Blocks: []model.Block{
			{ID: "b1", Type: "paragraph", Content: "後台導入AI母文件總覽"},
			{ID: "b2", Type: "card", Content: "新卡片", Meta: map[string]interface{}{"subDocId": "sub-card-1", "cardTitle": "權限控管方案"}},
			{ID: "b3", Type: "page", Content: "舊版未標記卡片", Meta: map[string]interface{}{"subDocId": "sub-legacy"}},
			{ID: "b4", Type: "card", Content: "已刪卡片機密", Meta: map[string]interface{}{"subDocId": "sub-deleted"}},
		},
	})
	// 頂層文件 2：明確分享給 collabEmail
	_ = storage.WriteJSONAtomic(filepath.Join(docsDir, "doc-top-2.json"), model.Document{
		ID: "doc-top-2", WorkspaceID: wsID, Title: "自然語言查詢", OwnerEmail: ownerEmail, UpdatedAt: now + 10,
		Collaborators: []model.DocCollaborator{{Email: collabEmail, Role: "viewer"}},
		Blocks: []model.Block{
			{ID: "b1", Type: "paragraph", Content: "自然語言查詢目標：支援 SQL 自動生成"},
		},
	})
	// 活躍子卡片（指向二層子頁）
	_ = storage.WriteJSONAtomic(filepath.Join(docsDir, "sub-card-1.json"), model.Document{
		ID: "sub-card-1", WorkspaceID: wsID, Title: "權限控管方案", OwnerEmail: ownerEmail, IsSubDoc: true, ParentDocID: "doc-top-1",
		Blocks: []model.Block{
			{ID: "sb1", Type: "paragraph", Content: "RBAC 角色驗證細節"},
			{ID: "sb2", Type: "page", Content: "二層細部規格", Meta: map[string]interface{}{"subDocId": "sub-card-nested"}},
		},
	})
	// 二層子頁（並故意包含回指 sub-card-1 的循環引用，驗證防死循環）
	_ = storage.WriteJSONAtomic(filepath.Join(docsDir, "sub-card-nested.json"), model.Document{
		ID: "sub-card-nested", WorkspaceID: wsID, Title: "二層細部規格", OwnerEmail: ownerEmail, IsSubDoc: true, ParentDocID: "sub-card-1",
		Blocks: []model.Block{
			{ID: "nb1", Type: "paragraph", Content: "二層深層內文ABCDEF"},
			{ID: "nb2", Type: "card", Content: "循環回指", Meta: map[string]interface{}{"subDocId": "sub-card-1"}},
		},
	})
	// 舊版未標記子頁
	_ = storage.WriteJSONAtomic(filepath.Join(docsDir, "sub-legacy.json"), model.Document{
		ID: "sub-legacy", WorkspaceID: wsID, Title: "舊版未標記卡片", OwnerEmail: ownerEmail,
		Blocks: []model.Block{{ID: "lb1", Type: "paragraph", Content: "舊版卡片真實內文XYZ"}},
	})
	// 已軟刪子卡片
	_ = storage.WriteJSONAtomic(filepath.Join(docsDir, "sub-deleted.json"), model.Document{
		ID: "sub-deleted", WorkspaceID: wsID, Title: "已刪卡片機密", OwnerEmail: ownerEmail, DeletedAt: delTs, IsSubDoc: true, ParentDocID: "doc-top-1",
		Blocks: []model.Block{{ID: "db1", Type: "paragraph", Content: "不應出現的已刪卡片文字"}},
	})
	// 垃圾桶頂層文件
	_ = storage.WriteJSONAtomic(filepath.Join(docsDir, "doc-trash-1.json"), model.Document{
		ID: "doc-trash-1", WorkspaceID: wsID, Title: "垃圾桶機密", OwnerEmail: ownerEmail, DeletedAt: delTs,
		Blocks: []model.Block{{ID: "tb1", Type: "paragraph", Content: "不應出現的垃圾桶秘密"}},
	})
	// 任務文件
	_ = storage.WriteJSONAtomic(filepath.Join(docsDir, "doc-task-1.json"), model.Document{
		ID: "doc-task-1", WorkspaceID: wsID, Title: "買牛奶任務", OwnerEmail: ownerEmail, IsTask: true,
		Blocks: []model.Block{{ID: "tk1", Type: "todo", Content: "不應出現的任務內容"}},
	})
	// 不在 meta.json 中的孤兒磁碟檔
	_ = storage.WriteJSONAtomic(filepath.Join(docsDir, "doc-orphan-disk.json"), model.Document{
		ID: "doc-orphan-disk", WorkspaceID: wsID, Title: "孤兒磁碟機密", OwnerEmail: ownerEmail,
		Blocks: []model.Block{{ID: "ob1", Type: "paragraph", Content: "不應出現的磁碟孤兒秘密"}},
	})

	var capturedUserPrompt string
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var payload struct {
			Messages []struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"messages"`
		}
		_ = json.Unmarshal(body, &payload)
		capturedUserPrompt = ""
		if len(payload.Messages) > 0 {
			capturedUserPrompt = payload.Messages[len(payload.Messages)-1].Content
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"OK\"}}]}\n\ndata: [DONE]\n\n")
	}))
	defer mockLLM.Close()

	sendChat := func(userID string, bodyObj map[string]interface{}) string {
		capturedUserPrompt = ""
		bodyObj["provider"] = "openrouter"
		bodyObj["baseUrl"] = mockLLM.URL
		bodyObj["apiKey"] = "sk-or-test"
		bodyObj["model"] = "openai/gpt-4o-mini"
		b, _ := json.Marshal(bodyObj)
		router := setupSubDocAndAIRegressionRouter(t, tempDir, userID)
		req := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/ai/chat", bytes.NewReader(b))
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("預期 HTTP 200，實際 %d: %s", rec.Code, rec.Body.String())
		}
		return capturedUserPrompt
	}

	// A. Owner 請求全工作區上下文 fallback：僅 2 篇頂層文件，但附掛活躍卡片／二層子頁／舊未標記子頁內文
	ownerPrompt := sendChat(ownerID, map[string]interface{}{
		"action":       "qa",
		"prompt":       "整理全部重點",
		"contextScope": "workspace",
		"docTitle":     "",
		"docText":      "",
	})
	if !strings.Contains(ownerPrompt, "自己的房間 (2 篇文件)") {
		t.Errorf("預期標題為「自己的房間 (2 篇文件)」，實際:\n%s", ownerPrompt)
	}
	if strings.Count(ownerPrompt, "【文件《") != 2 {
		t.Errorf("頂層文件區塊數必須嚴格等於 2（不因附掛子頁膨脹篇數），實際=%d:\n%s", strings.Count(ownerPrompt, "【文件《"), ownerPrompt)
	}
	for _, mustHave := range []string{
		"後台導入AI母文件總覽",
		"RBAC 角色驗證細節",
		"二層深層內文ABCDEF",
		"舊版卡片真實內文XYZ",
		"自然語言查詢目標：支援 SQL 自動生成",
	} {
		if !strings.Contains(ownerPrompt, mustHave) {
			t.Errorf("全區上下文缺少應附掛內容 %q:\n%s", mustHave, ownerPrompt)
		}
	}
	for _, mustNotHave := range []string{
		"不應出現的已刪卡片文字",
		"不應出現的垃圾桶秘密",
		"不應出現的任務內容",
		"不應出現的磁碟孤兒秘密",
	} {
		if strings.Contains(ownerPrompt, mustNotHave) {
			t.Errorf("全區上下文洩漏了已排除內容 %q:\n%s", mustNotHave, ownerPrompt)
		}
	}

	// B1. 空白單篇文件（明確 contextScope: "doc"）絕不得誤掃全工作區
	blankSinglePrompt := sendChat(ownerID, map[string]interface{}{
		"action":       "qa",
		"prompt":       "幫我開頭",
		"contextScope": "doc",
		"docTitle":     "剛建立的空白文件",
		"docText":      "",
	})
	if strings.Contains(blankSinglePrompt, "後台導入AI") || strings.Contains(blankSinglePrompt, "自然語言查詢") {
		t.Errorf("空白單篇文件 (contextScope=doc) 誤掃了工作區其他文件:\n%s", blankSinglePrompt)
	}

	// B2. 舊版請求未傳 contextScope 但帶有具體單篇標題，空白時亦不得誤掃全工作區
	legacyBlankDocPrompt := sendChat(ownerID, map[string]interface{}{
		"action":   "qa",
		"prompt":   "幫我開頭",
		"docTitle": "會議紀錄草稿",
		"docText":  "",
	})
	if strings.Contains(legacyBlankDocPrompt, "後台導入AI") || strings.Contains(legacyBlankDocPrompt, "自然語言查詢") {
		t.Errorf("帶單篇標題的空白請求誤掃了全工作區:\n%s", legacyBlankDocPrompt)
	}

	// C1. 外部單篇協作者（僅受邀看 doc-top-2）透過 FilterMetaForUser 只看得到 doc-top-2，不可洩漏 doc-top-1
	collabPrompt := sendChat(collabID, map[string]interface{}{
		"action":       "qa",
		"prompt":       "看所有文件",
		"contextScope": "workspace",
		"docText":      "",
	})
	if !strings.Contains(collabPrompt, "自然語言查詢目標：支援 SQL 自動生成") {
		t.Errorf("單篇協作者應可讀取受邀文件 doc-top-2:\n%s", collabPrompt)
	}
	if strings.Contains(collabPrompt, "後台導入AI母文件總覽") || strings.Contains(collabPrompt, "RBAC 角色驗證細節") {
		t.Errorf("權限洩漏！單篇協作者不應看到未受邀的 doc-top-1:\n%s", collabPrompt)
	}

	// C2. 無權限外人絕不可掃描到工作區任何內容
	outsiderPrompt := sendChat(outsiderID, map[string]interface{}{
		"action":       "qa",
		"prompt":       "偷看資料",
		"contextScope": "workspace",
		"docText":      "",
	})
	if strings.Contains(outsiderPrompt, "後台導入AI") || strings.Contains(outsiderPrompt, "自然語言查詢") {
		t.Errorf("嚴重越權！無權限外人掃出了私有工作區內容:\n%s", outsiderPrompt)
	}

	// C3. 匿名未認證請求不可掃描有真實 Owner 的工作區
	anonPrompt := sendChat("", map[string]interface{}{
		"action":       "qa",
		"prompt":       "匿名偷看",
		"contextScope": "workspace",
		"docText":      "",
	})
	if strings.Contains(anonPrompt, "後台導入AI") || strings.Contains(anonPrompt, "自然語言查詢") {
		t.Errorf("嚴重越權！匿名請求掃出了私有工作區內容:\n%s", anonPrompt)
	}
}

func TestDocHandler_SubDocCascadeLifecycle_DeleteRestorePurgeEmptyTrashSaveUndoMove(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-subdoc-cascade-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tempDir)

	ws1 := "ws-cascade-1"
	ws2 := "ws-cascade-2"
	userID := "u-tester"
	userEmail := "tester@example.com"

	_ = os.MkdirAll(filepath.Join(tempDir, "workspaces", ws1, "docs"), 0755)
	_ = os.MkdirAll(filepath.Join(tempDir, "workspaces", ws2, "docs"), 0755)
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "users.json"), map[string]model.User{
		userEmail: {ID: userID, Email: userEmail, Workspaces: []string{ws1, ws2}},
	})
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", ws1, "meta.json"), model.WorkspaceMeta{
		WorkspaceID: ws1, Name: "空間一", OwnerEmail: userEmail,
		Members: []model.WorkspaceMember{{Email: userEmail, Role: "owner"}},
		DocMeta: make(map[string]model.DocSummary),
	})
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", ws2, "meta.json"), model.WorkspaceMeta{
		WorkspaceID: ws2, Name: "空間二", OwnerEmail: userEmail,
		Members: []model.WorkspaceMember{{Email: userEmail, Role: "owner"}},
		Folders: []model.Folder{{ID: "f-dst", Name: "目標夾"}},
		DocMeta: make(map[string]model.DocSummary),
	})

	router := setupSubDocAndAIRegressionRouter(t, tempDir, userID)

	putDoc := func(ws string, d model.Document) {
		t.Helper()
		b, _ := json.Marshal(d)
		req := httptest.NewRequest("PUT", "/api/v1/workspaces/"+ws+"/docs/"+d.ID, bytes.NewReader(b))
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("PUT %s 失敗: %d %s", d.ID, rec.Code, rec.Body.String())
		}
	}

	readMeta := func(ws string) model.WorkspaceMeta {
		var m model.WorkspaceMeta
		_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", ws, "meta.json"), &m)
		return m
	}

	// 建立：parent -> card1 -> nested1, parent -> card2
	putDoc(ws1, model.Document{
		ID: "nested-1", Title: "二層卡片", IsSubDoc: true, ParentDocID: "card-1",
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "二層內容"}},
	})
	putDoc(ws1, model.Document{
		ID: "card-1", Title: "卡片一", IsSubDoc: true, ParentDocID: "doc-parent",
		Blocks: []model.Block{
			{ID: "b1", Type: "paragraph", Content: "卡片一內容"},
			{ID: "b2", Type: "page", Content: "二層卡片", Meta: map[string]interface{}{"subDocId": "nested-1"}},
		},
	})
	putDoc(ws1, model.Document{
		ID: "card-2", Title: "卡片二", IsSubDoc: true, ParentDocID: "doc-parent",
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "卡片二內容"}},
	})
	parentFull := model.Document{
		ID: "doc-parent", Title: "主文件",
		Blocks: []model.Block{
			{ID: "p1", Type: "card", Content: "卡片一", Meta: map[string]interface{}{"subDocId": "card-1"}},
			{ID: "p2", Type: "card", Content: "卡片二", Meta: map[string]interface{}{"subDocId": "card-2"}},
		},
	}
	putDoc(ws1, parentFull)

	// 1. 刪塊：儲存 doc-parent 時移除 card-1 -> card-1 與 nested-1 應級聯軟刪除，card-2 維持活躍
	parentWithoutCard1 := model.Document{
		ID: "doc-parent", Title: "主文件",
		Blocks: []model.Block{
			{ID: "p2", Type: "card", Content: "卡片二", Meta: map[string]interface{}{"subDocId": "card-2"}},
		},
	}
	putDoc(ws1, parentWithoutCard1)

	m := readMeta(ws1)
	if m.DocMeta["card-1"].DeletedAt == 0 || m.DocMeta["nested-1"].DeletedAt == 0 {
		t.Fatalf("刪塊後 card-1 與 nested-1 應已級聯軟刪除，實際: card-1=%d, nested-1=%d", m.DocMeta["card-1"].DeletedAt, m.DocMeta["nested-1"].DeletedAt)
	}
	if m.DocMeta["card-2"].DeletedAt != 0 {
		t.Fatalf("未刪除的 card-2 不應被誤刪")
	}

	// 2. Undo 復原：再次把 card-1 放回 doc-parent -> card-1 與 nested-1 應自動還原
	putDoc(ws1, parentFull)
	m = readMeta(ws1)
	if m.DocMeta["card-1"].DeletedAt != 0 || m.DocMeta["nested-1"].DeletedAt != 0 {
		t.Fatalf("Undo 還原卡片塊後，card-1 與 nested-1 應自動恢復活躍: card-1=%d, nested-1=%d", m.DocMeta["card-1"].DeletedAt, m.DocMeta["nested-1"].DeletedAt)
	}

	// 3. 再次刪掉 card-1，接著軟刪除父文件 doc-parent
	putDoc(ws1, parentWithoutCard1)
	delRec := httptest.NewRecorder()
	router.ServeHTTP(delRec, httptest.NewRequest("DELETE", "/api/v1/workspaces/"+ws1+"/docs/doc-parent", nil))
	if delRec.Code != http.StatusOK {
		t.Fatalf("DeleteDoc 失敗: %d %s", delRec.Code, delRec.Body.String())
	}

	m = readMeta(ws1)
	if m.DocMeta["doc-parent"].DeletedAt == 0 || m.DocMeta["card-2"].DeletedAt == 0 {
		t.Fatalf("刪除父文件後，doc-parent 與 card-2 應一併軟刪除")
	}

	// 驗證 GET /trash 僅回傳頂層 doc-parent（不把子頁 card-1 / card-2 / nested-1 灌水計入垃圾桶列表）
	trashRec := httptest.NewRecorder()
	router.ServeHTTP(trashRec, httptest.NewRequest("GET", "/api/v1/workspaces/"+ws1+"/trash", nil))
	var trashResp struct {
		Data struct {
			Docs []model.DocSummary `json:"docs"`
		} `json:"data"`
	}
	_ = json.Unmarshal(trashRec.Body.Bytes(), &trashResp)
	if len(trashResp.Data.Docs) != 1 || trashResp.Data.Docs[0].ID != "doc-parent" {
		t.Fatalf("GET /trash 應僅列出 1 篇頂層垃圾桶文件 doc-parent，實際 %d 篇: %+v", len(trashResp.Data.Docs), trashResp.Data.Docs)
	}

	// 4. 還原父文件 doc-parent -> card-2 應隨之還原，但早先刪塊的 card-1 / nested-1 不應復活
	resRec := httptest.NewRecorder()
	router.ServeHTTP(resRec, httptest.NewRequest("POST", "/api/v1/workspaces/"+ws1+"/docs/doc-parent/restore", nil))
	if resRec.Code != http.StatusOK {
		t.Fatalf("RestoreDoc 失敗: %d %s", resRec.Code, resRec.Body.String())
	}
	m = readMeta(ws1)
	if m.DocMeta["doc-parent"].DeletedAt != 0 || m.DocMeta["card-2"].DeletedAt != 0 {
		t.Fatalf("還原父文件後，doc-parent 與 card-2 應恢復活躍")
	}
	if m.DocMeta["card-1"].DeletedAt == 0 || m.DocMeta["nested-1"].DeletedAt == 0 {
		t.Fatalf("早先刪塊的 card-1 與 nested-1 不應因還原父文件而復活")
	}

	// 5. 再次軟刪 doc-parent 後執行 PurgeTrashDoc -> 所有子孫（含 card-1, nested-1, card-2）徹底物理刪除
	router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("DELETE", "/api/v1/workspaces/"+ws1+"/docs/doc-parent", nil))
	purgeRec := httptest.NewRecorder()
	router.ServeHTTP(purgeRec, httptest.NewRequest("DELETE", "/api/v1/workspaces/"+ws1+"/trash/doc-parent", nil))
	if purgeRec.Code != http.StatusOK {
		t.Fatalf("PurgeTrashDoc 失敗: %d %s", purgeRec.Code, purgeRec.Body.String())
	}
	m = readMeta(ws1)
	for _, id := range []string{"doc-parent", "card-1", "nested-1", "card-2"} {
		if _, exists := m.DocMeta[id]; exists {
			t.Errorf("PurgeTrashDoc 後 meta.DocMeta 仍殘留 %s", id)
		}
		if storage.FileExists(filepath.Join(tempDir, "workspaces", ws1, "docs", id+".json")) {
			t.Errorf("PurgeTrashDoc 後磁碟仍殘留 %s.json", id)
		}
	}

	// 6. 測試清空垃圾桶 (DELETE /trash)：保留活躍文件與其活躍卡片，清光頂層垃圾桶文件與隱藏刪塊子頁
	putDoc(ws1, model.Document{
		ID: "sub-keep", Title: "保留卡片", IsSubDoc: true, ParentDocID: "doc-keep",
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "保留"}},
	})
	putDoc(ws1, model.Document{
		ID: "sub-removed", Title: "刪塊隱藏卡片", IsSubDoc: true, ParentDocID: "doc-keep",
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "舊塊"}},
	})
	putDoc(ws1, model.Document{
		ID: "doc-keep", Title: "保留母文件",
		Blocks: []model.Block{
			{ID: "b1", Type: "card", Content: "保留卡片", Meta: map[string]interface{}{"subDocId": "sub-keep"}},
			{ID: "b2", Type: "card", Content: "刪塊隱藏卡片", Meta: map[string]interface{}{"subDocId": "sub-removed"}},
		},
	})
	// 移除 sub-removed 使其變為隱藏軟刪除子頁
	putDoc(ws1, model.Document{
		ID: "doc-keep", Title: "保留母文件",
		Blocks: []model.Block{
			{ID: "b1", Type: "card", Content: "保留卡片", Meta: map[string]interface{}{"subDocId": "sub-keep"}},
		},
	})
	putDoc(ws1, model.Document{ID: "doc-trash-top", Title: "待清空文件", Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "bye"}}})
	router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("DELETE", "/api/v1/workspaces/"+ws1+"/docs/doc-trash-top", nil))

	emptyRec := httptest.NewRecorder()
	router.ServeHTTP(emptyRec, httptest.NewRequest("DELETE", "/api/v1/workspaces/"+ws1+"/trash", nil))
	if emptyRec.Code != http.StatusOK {
		t.Fatalf("EmptyTrash 失敗: %d %s", emptyRec.Code, emptyRec.Body.String())
	}
	m = readMeta(ws1)
	if _, ok := m.DocMeta["doc-trash-top"]; ok {
		t.Errorf("EmptyTrash 後 doc-trash-top 應徹底清除")
	}
	if _, ok := m.DocMeta["sub-removed"]; ok {
		t.Errorf("EmptyTrash 後隱藏軟刪除子頁 sub-removed 應徹底清除")
	}
	if _, ok := m.DocMeta["doc-keep"]; !ok {
		t.Errorf("EmptyTrash 不應誤刪活躍母文件 doc-keep")
	}
	if _, ok := m.DocMeta["sub-keep"]; !ok {
		t.Errorf("EmptyTrash 不應誤刪活躍子卡片 sub-keep")
	}

	// 7. 測試跨工作區移動 (MoveDoc) 級聯搬移子孫 SubDocs，來源空間不留孤兒
	putDoc(ws1, model.Document{
		ID: "sub-m2", Title: "搬移二層子頁", IsSubDoc: true, ParentDocID: "sub-m1",
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "深層搬移"}},
	})
	putDoc(ws1, model.Document{
		ID: "sub-m1", Title: "搬移卡片", IsSubDoc: true, ParentDocID: "doc-move-parent",
		Blocks: []model.Block{{ID: "b1", Type: "page", Content: "搬移二層子頁", Meta: map[string]interface{}{"subDocId": "sub-m2"}}},
	})
	putDoc(ws1, model.Document{
		ID: "doc-move-parent", Title: "跨區移動母文件",
		Blocks: []model.Block{{ID: "b1", Type: "card", Content: "搬移卡片", Meta: map[string]interface{}{"subDocId": "sub-m1"}}},
	})

	moveBody, _ := json.Marshal(map[string]string{"targetWorkspaceId": ws2, "targetFolderId": "f-dst"})
	moveRec := httptest.NewRecorder()
	router.ServeHTTP(moveRec, httptest.NewRequest("POST", "/api/v1/workspaces/"+ws1+"/docs/doc-move-parent/move", bytes.NewReader(moveBody)))
	if moveRec.Code != http.StatusOK {
		t.Fatalf("跨區 MoveDoc 失敗: %d %s", moveRec.Code, moveRec.Body.String())
	}

	m1 := readMeta(ws1)
	m2 := readMeta(ws2)
	for _, id := range []string{"doc-move-parent", "sub-m1", "sub-m2"} {
		if _, exists := m1.DocMeta[id]; exists {
			t.Errorf("跨區移動後來源空間 %s meta.DocMeta 不應殘留孤兒 %s", ws1, id)
		}
		if storage.FileExists(filepath.Join(tempDir, "workspaces", ws1, "docs", id+".json")) {
			t.Errorf("跨區移動後來源空間 %s 磁碟不應殘留 %s.json", ws1, id)
		}
		s2, exists2 := m2.DocMeta[id]
		if !exists2 {
			t.Errorf("跨區移動後目標空間 %s meta.DocMeta 應包含 %s", ws2, id)
		} else if s2.FolderID != "f-dst" {
			t.Errorf("目標空間 %s 的 %s FolderID 預期 f-dst，實際 %s", ws2, id, s2.FolderID)
		}
		var dstDoc model.Document
		if err := storage.ReadJSON(filepath.Join(tempDir, "workspaces", ws2, "docs", id+".json"), &dstDoc); err != nil {
			t.Errorf("目標空間缺少搬移後的檔案 %s.json: %v", id, err)
		} else if dstDoc.WorkspaceID != ws2 {
			t.Errorf("目標空間檔案 %s WorkspaceID 預期 %s，實際 %s", id, ws2, dstDoc.WorkspaceID)
		}
	}
	if !m2.DocMeta["sub-m1"].IsSubDoc || m2.DocMeta["sub-m1"].ParentDocID != "doc-move-parent" {
		t.Errorf("搬移後 sub-m1 應保留 SubDoc 關聯: %+v", m2.DocMeta["sub-m1"])
	}

	// 8. 共享引用保護：doc-A 與 doc-B 共用 shared-sub，刪除 doc-A 不應誤刪 shared-sub
	putDoc(ws1, model.Document{
		ID: "shared-sub", Title: "共用子卡", IsSubDoc: true, ParentDocID: "doc-A",
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "共用內容"}},
	})
	putDoc(ws1, model.Document{
		ID: "doc-A", Title: "副本A",
		Blocks: []model.Block{{ID: "b1", Type: "card", Content: "共用子卡", Meta: map[string]interface{}{"subDocId": "shared-sub"}}},
	})
	putDoc(ws1, model.Document{
		ID: "doc-B", Title: "副本B",
		Blocks: []model.Block{{ID: "b1", Type: "card", Content: "共用子卡", Meta: map[string]interface{}{"subDocId": "shared-sub"}}},
	})
	router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("DELETE", "/api/v1/workspaces/"+ws1+"/docs/doc-A", nil))
	m1 = readMeta(ws1)
	if m1.DocMeta["shared-sub"].DeletedAt != 0 {
		t.Errorf("仍被 doc-B 引用的 shared-sub 不應被誤刪")
	}
	if m1.DocMeta["shared-sub"].ParentDocID != "doc-B" {
		t.Errorf("刪除 doc-A 後 shared-sub 的 ParentDocID 應轉掛至 doc-B，實際 %q", m1.DocMeta["shared-sub"].ParentDocID)
	}
}
