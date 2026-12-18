package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

func TestLinkBlockExcerpt_PriorityAndUTF8Safety(t *testing.T) {
	// 1. 優先順序：meta.linkTitle -> meta.linkSiteName -> Content
	titleBlock := model.Block{
		ID:      "blk-title",
		Type:    "link",
		Content: "https://drive.google.com/file/d/vip-doc/view",
		Meta: map[string]interface{}{
			"url":          "https://drive.google.com/file/d/vip-doc/view",
			"linkTitle":    "VIP項目產品文檔",
			"linkSiteName": "Google Drive",
		},
	}
	if got := extractDocPlainExcerpt([]model.Block{titleBlock}); got != "VIP項目產品文檔" {
		t.Fatalf("預期優先取 meta.linkTitle，got=%q", got)
	}

	siteNameBlock := model.Block{
		ID:      "blk-site",
		Type:    "link",
		Content: "https://drive.google.com/file/d/no-title/view",
		Meta: map[string]interface{}{
			"url":          "https://drive.google.com/file/d/no-title/view",
			"linkTitle":    "   ",
			"linkSiteName": "Google Drive 雲端文件",
		},
	}
	if got := extractDocPlainExcerpt([]model.Block{siteNameBlock}); got != "Google Drive 雲端文件" {
		t.Fatalf("預期 linkTitle 為空時回退 meta.linkSiteName，got=%q", got)
	}

	fallbackBlock := model.Block{
		ID:      "blk-fallback",
		Type:    "link",
		Content: "https://example.com/fallback-only",
		Meta:    map[string]interface{}{},
	}
	if got := extractDocPlainExcerpt([]model.Block{fallbackBlock}); got != "https://example.com/fallback-only" {
		t.Fatalf("預期 linkTitle 與 linkSiteName 皆空時回退 Content，got=%q", got)
	}

	// 2. 超長中文 linkTitle 必須以 rune 安全截斷（60 runes + "..."），維持合法 UTF-8
	longChineseTitle := strings.Repeat("產品架構規格書", 12) // 84 個中文字
	longTitleBlock := model.Block{
		ID:      "blk-long-zh",
		Type:    "link",
		Content: "https://example.com/long-zh",
		Meta: map[string]interface{}{
			"linkTitle": longChineseTitle,
		},
	}
	gotPlain := extractDocPlainExcerpt([]model.Block{longTitleBlock})
	if !utf8.ValidString(gotPlain) {
		t.Fatalf("extractDocPlainExcerpt 中文截斷後不是合法 UTF-8: %q", gotPlain)
	}
	if !strings.HasSuffix(gotPlain, "...") {
		t.Fatalf("預期長中文截斷附帶省略號，got=%q", gotPlain)
	}
	trimmedPlain := strings.TrimSuffix(gotPlain, "...")
	if utf8.RuneCountInString(trimmedPlain) != 60 {
		t.Fatalf("預期截斷前綴精確為 60 runes，got=%d (%q)", utf8.RuneCountInString(trimmedPlain), trimmedPlain)
	}

	// 3. extractTodoSubDocExcerpt 面對 link 區塊應取 linkTitle / linkSiteName 且長中文 90 runes UTF-8 安全
	todoBlocks := []model.Block{
		titleBlock,
		siteNameBlock,
		{ID: "blk-p", Type: "paragraph", Content: "補充待辦驗收條件"},
	}
	gotTodo := extractTodoSubDocExcerpt(todoBlocks)
	wantTodo := "VIP項目產品文檔 · Google Drive 雲端文件 · 補充待辦驗收條件"
	if gotTodo != wantTodo {
		t.Fatalf("extractTodoSubDocExcerpt 不符:\ngot:  %q\nwant: %q", gotTodo, wantTodo)
	}

	veryLongTodoBlocks := []model.Block{
		{
			ID:      "blk-todo-long",
			Type:    "link",
			Content: "https://example.com/todo-long",
			Meta: map[string]interface{}{
				"linkTitle": strings.Repeat("高並發任務詳情摘要", 15), // 135 runes
			},
		},
	}
	gotLongTodo := extractTodoSubDocExcerpt(veryLongTodoBlocks)
	if !utf8.ValidString(gotLongTodo) {
		t.Fatalf("extractTodoSubDocExcerpt 長中文截斷後不是合法 UTF-8: %q", gotLongTodo)
	}
	if !strings.HasSuffix(gotLongTodo, "...") || utf8.RuneCountInString(strings.TrimSuffix(gotLongTodo, "...")) != 90 {
		t.Fatalf("預期 extractTodoSubDocExcerpt 長中文截斷為 90 runes + '...'，got=%q", gotLongTodo)
	}

	// 4. populateDocDerivedFieldsWithPrevBlocks 亦應依 linkTitle 產生摘要且 UTF-8 安全並同步內文 #標籤
	derivedDoc := &model.Document{
		ID:     "doc-derived-link",
		Title:  "衍生欄位驗證",
		Blocks: []model.Block{longTitleBlock, {ID: "b-tag", Type: "paragraph", Content: "內文 #架構評審"}},
	}
	derivedExcerpt := populateDocDerivedFieldsWithPrevBlocks(derivedDoc, nil)
	if !utf8.ValidString(derivedExcerpt) || !strings.HasSuffix(derivedExcerpt, "...") || utf8.RuneCountInString(strings.TrimSuffix(derivedExcerpt, "...")) != 60 {
		t.Fatalf("populateDocDerivedFieldsWithPrevBlocks 長中文 linkTitle 截斷不符: %q", derivedExcerpt)
	}
	if len(derivedDoc.Tags) != 1 || derivedDoc.Tags[0] != "架構評審" {
		t.Fatalf("populateDocDerivedFieldsWithPrevBlocks 標籤萃取受影響: %#v", derivedDoc.Tags)
	}
}

func TestSaveDoc_LinkBlockExcerptDoesNotBreakInlineTagsSync(t *testing.T) {
	tempDir := t.TempDir()
	docH := &DocHandler{DataDir: tempDir}
	wsID := "ws-link-excerpt-tags"

	r := chi.NewRouter()
	r.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
		ws.Put("/docs/{id}", docH.SaveDoc)
		ws.Get("/tags", docH.GetTags)
	})

	longZhTitle := strings.Repeat("核心商務需求書", 11) // 77 個中文字 (> 60 runes)
	doc := model.Document{
		ID:    "doc-link-vip",
		Title: "VIP 文件集",
		Blocks: []model.Block{
			{
				ID:      "b-link-1",
				Type:    "link",
				Content: "https://drive.google.com/file/d/abc12345/view",
				Meta: map[string]interface{}{
					"url":          "https://drive.google.com/file/d/abc12345/view",
					"linkTitle":    longZhTitle,
					"linkSiteName": "Google Drive",
				},
			},
			{
				ID:      "b-p-2",
				Type:    "paragraph",
				Content: "相關討論請參考 #產品設計 與 #VIP專案",
			},
		},
	}

	payload, _ := json.Marshal(doc)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/doc-link-vip", bytes.NewReader(payload)))
	if rec.Code != http.StatusOK {
		t.Fatalf("SaveDoc 失敗: %d %s", rec.Code, rec.Body.String())
	}

	var meta model.WorkspaceMeta
	if err := storage.ReadJSON(docH.getMetaPath(wsID), &meta); err != nil {
		t.Fatalf("讀取 meta.json 失敗: %v", err)
	}
	summary, ok := meta.DocMeta["doc-link-vip"]
	if !ok {
		t.Fatalf("meta.json 缺少 doc-link-vip 摘要")
	}
	if strings.Contains(summary.Excerpt, "https://") {
		t.Fatalf("link 區塊摘要不應退化為裸網址，got=%q", summary.Excerpt)
	}
	if !utf8.ValidString(summary.Excerpt) {
		t.Fatalf("持久化 meta Excerpt 不是合法 UTF-8: %q", summary.Excerpt)
	}
	if !strings.HasSuffix(summary.Excerpt, "...") || utf8.RuneCountInString(strings.TrimSuffix(summary.Excerpt, "...")) != 60 {
		t.Fatalf("預期持久化 Excerpt 截斷為 60 runes + '...'，got=%q", summary.Excerpt)
	}

	// 確認內文 #標籤仍正確同步
	tagSet := make(map[string]bool)
	for _, tg := range summary.Tags {
		tagSet[tg] = true
	}
	if !tagSet["產品設計"] || !tagSet["VIP專案"] {
		t.Fatalf("預期 meta.Tags 完整包含 產品設計 與 VIP專案，got=%#v", summary.Tags)
	}

	// 更新文件移除 #VIP專案 後，仍應精準剔除該標籤且 Excerpt 維持 linkSiteName 回退
	docUpdated := model.Document{
		ID:    "doc-link-vip",
		Title: "VIP 文件集",
		Tags:  summary.Tags,
		Blocks: []model.Block{
			{
				ID:      "b-link-1",
				Type:    "link",
				Content: "https://drive.google.com/file/d/abc12345/view",
				Meta: map[string]interface{}{
					"url":          "https://drive.google.com/file/d/abc12345/view",
					"linkSiteName": "Google Drive 雲端資料夾",
				},
			},
			{
				ID:      "b-p-2",
				Type:    "paragraph",
				Content: "僅保留 #產品設計",
			},
		},
	}
	payload2, _ := json.Marshal(docUpdated)
	rec2 := httptest.NewRecorder()
	r.ServeHTTP(rec2, httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/doc-link-vip", bytes.NewReader(payload2)))
	if rec2.Code != http.StatusOK {
		t.Fatalf("二次 SaveDoc 失敗: %d %s", rec2.Code, rec2.Body.String())
	}

	var metaAfter model.WorkspaceMeta
	if err := storage.ReadJSON(docH.getMetaPath(wsID), &metaAfter); err != nil {
		t.Fatalf("讀取更新後 meta.json 失敗: %v", err)
	}
	afterSummary := metaAfter.DocMeta["doc-link-vip"]
	if afterSummary.Excerpt != "Google Drive 雲端資料夾" {
		t.Fatalf("預期無 linkTitle 時 Excerpt 回退 linkSiteName，got=%q", afterSummary.Excerpt)
	}
	if len(afterSummary.Tags) != 1 || afterSummary.Tags[0] != "產品設計" {
		t.Fatalf("預期剔除已刪 #VIP專案 僅保留 產品設計，got=%#v", afterSummary.Tags)
	}
}

func TestListSharedWithMeDocs_LinkBlockExcerptAndUTF8Truncation(t *testing.T) {
	tempDir, publisher, _ := setupExtendedTestEnv(t)

	authHandler := &AuthHandler{DataDir: tempDir, R2Publisher: publisher}
	docHandler := &DocHandler{DataDir: tempDir, R2Publisher: publisher}

	r := chi.NewRouter()
	r.Post("/api/v1/auth/sso", authHandler.SSOLogin)
	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddleware)
		protected.Get("/api/v1/shared-docs", docHandler.ListSharedWithMeDocs)
		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(WorkspaceAccessMiddleware(tempDir))
			ws.Post("/docs/quick-create", docHandler.QuickCreateDoc)
			ws.Put("/docs/{id}", docHandler.SaveDoc)
		})
	})

	loginUser := func(email, name string) (string, string) {
		body, _ := json.Marshal(map[string]string{
			"provider":    "google",
			"email":       email,
			"displayName": name,
		})
		req := httptest.NewRequest("POST", "/api/v1/auth/sso", bytes.NewReader(body))
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("登入失敗 %s: %d", email, w.Code)
		}
		var res struct {
			Data struct {
				Token       string `json:"token"`
				WorkspaceID string `json:"workspaceId"`
			} `json:"data"`
		}
		_ = json.Unmarshal(w.Body.Bytes(), &res)
		return res.Data.Token, res.Data.WorkspaceID
	}

	aliceToken, aliceWs := loginUser("alice-link@company.com", "Alice")
	bobToken, _ := loginUser("bob-link@company.com", "Bob")

	createBody, _ := json.Marshal(map[string]interface{}{"title": "共享連結卡片文件"})
	reqCreate := httptest.NewRequest("POST", "/api/v1/workspaces/"+aliceWs+"/docs/quick-create", bytes.NewReader(createBody))
	reqCreate.Header.Set("Authorization", "Bearer "+aliceToken)
	reqCreate.Header.Set("Content-Type", "application/json")
	wCreate := httptest.NewRecorder()
	r.ServeHTTP(wCreate, reqCreate)
	if wCreate.Code != http.StatusOK {
		t.Fatalf("建立文件失敗: %d %s", wCreate.Code, wCreate.Body.String())
	}
	var createdResp struct {
		Data model.Document `json:"data"`
	}
	_ = json.Unmarshal(wCreate.Body.Bytes(), &createdResp)
	sharedDoc := createdResp.Data

	longLinkTitle := strings.Repeat("共享雲端簡報與專案計劃書", 10) // 120 個中文字 (> 100 runes)
	sharedDoc.Collaborators = []model.DocCollaborator{
		{Email: "bob-link@company.com", Role: "viewer", Name: "Bob"},
	}
	sharedDoc.Blocks = []model.Block{
		{
			ID:      "blk-shared-link",
			Type:    "link",
			Content: "https://docs.google.com/presentation/d/secret-slide/edit",
			Meta: map[string]interface{}{
				"url":          "https://docs.google.com/presentation/d/secret-slide/edit",
				"linkTitle":    longLinkTitle,
				"linkSiteName": "Google Slides",
			},
		},
	}
	updateBytes, _ := json.Marshal(sharedDoc)
	reqSave := httptest.NewRequest("PUT", "/api/v1/workspaces/"+aliceWs+"/docs/"+sharedDoc.ID, bytes.NewReader(updateBytes))
	reqSave.Header.Set("Authorization", "Bearer "+aliceToken)
	reqSave.Header.Set("Content-Type", "application/json")
	wSave := httptest.NewRecorder()
	r.ServeHTTP(wSave, reqSave)
	if wSave.Code != http.StatusOK {
		t.Fatalf("儲存共享文件失敗: %d %s", wSave.Code, wSave.Body.String())
	}

	reqList := httptest.NewRequest("GET", "/api/v1/shared-docs", nil)
	reqList.Header.Set("Authorization", "Bearer "+bobToken)
	wList := httptest.NewRecorder()
	r.ServeHTTP(wList, reqList)
	if wList.Code != http.StatusOK {
		t.Fatalf("查詢與我共享失敗: %d %s", wList.Code, wList.Body.String())
	}
	var listResp struct {
		Code int             `json:"code"`
		Data []SharedDocItem `json:"data"`
	}
	_ = json.Unmarshal(wList.Body.Bytes(), &listResp)
	if len(listResp.Data) != 1 {
		t.Fatalf("預期 Bob 看到 1 筆共享文件，got=%d", len(listResp.Data))
	}
	gotExcerpt := listResp.Data[0].Excerpt
	if strings.Contains(gotExcerpt, "https://") {
		t.Fatalf("與我共享摘要不應外露裸網址，got=%q", gotExcerpt)
	}
	if !strings.HasPrefix(gotExcerpt, "共享雲端簡報與專案計劃書") {
		t.Fatalf("預期與我共享摘要優先萃取 linkTitle，got=%q", gotExcerpt)
	}
	if !utf8.ValidString(gotExcerpt) {
		t.Fatalf("與我共享摘要長中文截斷後不是合法 UTF-8: %q", gotExcerpt)
	}
	if !strings.HasSuffix(gotExcerpt, "...") || utf8.RuneCountInString(strings.TrimSuffix(gotExcerpt, "...")) != 100 {
		t.Fatalf("預期與我共享摘要截斷為 100 runes + '...'，got=%q", gotExcerpt)
	}
}
