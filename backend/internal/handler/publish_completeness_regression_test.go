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

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

func TestRenderSingleHTML_AllBlockTypesAndInlineStyles(t *testing.T) {
	samplePng := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII="
	doc := model.Document{
		ID:         "doc-full-render",
		Title:      "全區塊靜態公開頁測試",
		CoverImage: "https://example.com/cover.jpg",
		Blocks: []model.Block{
			{
				ID:      "p-inline",
				Type:    "paragraph",
				Content: "**粗體** *斜體* ~~刪除~~ `code **不轉粗**` [官網](https://example.com/path?a=1&b=2) @[附錄](doc-sub-1) @{date:2026-11-30|今天} @{member:u1|小芸}",
				Meta:    map[string]interface{}{"align": "center", "color": "#1d4ed8"},
			},
			{
				ID:      "tbl-new",
				Type:    "table",
				Content: "V2 調整清單",
				Meta: map[string]interface{}{
					"tableHeaders": []interface{}{"優先級", "涉及檔案", "改了什麼"},
					"tableRows": []interface{}{
						[]interface{}{"P0", "`publish.go`", "**補齊表格渲染**"},
						[]interface{}{"P1", "`r2.go`", "修正快取標頭"},
					},
				},
			},
			{
				ID:   "tbl-legacy",
				Type: "table",
				Meta: map[string]interface{}{
					"tableData": []interface{}{
						[]interface{}{"舊欄A", "舊欄B"},
						[]interface{}{"值1", "值2"},
					},
				},
			},
			{
				ID:      "img-data",
				Type:    "image",
				Content: samplePng,
				Meta:    map[string]interface{}{"imageSize": "large", "imageFit": "fill", "alt": "系統架構圖"},
			},
			{ID: "div-dots", Type: "divider", Meta: map[string]interface{}{"dividerVariant": "dots"}},
			{ID: "div-dotted", Type: "divider", Meta: map[string]interface{}{"dividerVariant": "dotted"}},
			{ID: "div-thin", Type: "divider", Meta: map[string]interface{}{"dividerVariant": "thin"}},
			{ID: "div-thick", Type: "divider", Meta: map[string]interface{}{"dividerVariant": "thick"}},
			{ID: "pb-1", Type: "page_break"},
			{
				ID:      "callout-1",
				Type:    "callout",
				Content: "重點提醒：**請確認 R2 狀態**",
				Meta:    map[string]interface{}{"icon": "🚨", "calloutBg": "amber"},
			},
			{
				ID:      "toggle-1",
				Type:    "toggle",
				Content: "折疊說明標題",
				Meta:    map[string]interface{}{"collapsed": true},
			},
			{ID: "math-1", Type: "math", Content: `E = mc^2 + a_1 * b_2`},
			{ID: "merm-1", Type: "mermaid", Content: "graph TD\nA[開始] --> B[結束]"},
			{ID: "wb-1", Type: "whiteboard", Content: "架構草圖白板"},
			{
				ID:   "att-1",
				Type: "attachment",
				Meta: map[string]interface{}{
					"fileName": "規格書.pdf",
					"fileSize": float64(20480),
					"url":      "https://files.example.com/spec.pdf",
				},
			},
			{
				ID:      "todo-cancel",
				Type:    "todo",
				Content: "已取消待辦",
				Meta:    map[string]interface{}{"canceled": true},
			},
		},
	}

	out := RenderSingleHTML(doc)

	expectedSnippets := []string{
		`<meta name="nraft-render-version" content="` + PublicHTMLRenderVersion + `">`,
		`<img class="doc-cover" src="https://example.com/cover.jpg"`,
		`<strong>粗體</strong>`,
		`<em>斜體</em>`,
		`<del>刪除</del>`,
		`<code class="inline-code">code **不轉粗**</code>`,
		`<a class="inline-link" href="https://example.com/path?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">官網</a>`,
		`<span class="mention-chip">@附錄</span>`,
		`<span class="mention-chip">📅 今天</span>`,
		`<span class="mention-chip">@小芸</span>`,
		`style="text-align:center;color:#1d4ed8;"`,
		`<div class="table-title">V2 調整清單</div>`,
		`<table class="doc-table"><thead><tr><th>優先級</th><th>涉及檔案</th><th>改了什麼</th></tr></thead>`,
		`<td><code class="inline-code">publish.go</code></td><td><strong>補齊表格渲染</strong></td>`,
		`<th>舊欄A</th><th>舊欄B</th>`,
		`<td>值1</td><td>值2</td>`,
		`class="doc-image-figure doc-image-figure--large doc-image-figure--fill"`,
		`<img src="` + samplePng + `" alt="系統架構圖" loading="lazy"/>`,
		`class="divider-dots"`,
		`<hr class="divider divider-dotted"/>`,
		`<hr class="divider"/>`,
		`<hr class="divider divider-thick"/>`,
		`<div class="page-break" role="separator" aria-label="分頁符號"><span>分頁符號</span></div>`,
		`<div class="callout callout-amber"><span class="callout-icon">🚨</span><div class="callout-body">重點提醒：<strong>請確認 R2 狀態</strong></div></div>`,
		`<details class="toggle-block"><summary>折疊說明標題</summary></details>`,
		`<div class="math-block"><span class="math-badge">TeX</span><code>E = mc^2 + a_1 * b_2</code></div>`,
		`<code class="language-mermaid">graph TD`,
		`<div class="whiteboard-card">🎨 <span>架構草圖白板</span></div>`,
		`<a class="attachment-card" href="https://files.example.com/spec.pdf" target="_blank" rel="noopener noreferrer">📎 <span>規格書.pdf</span> <span class="attachment-size">(20.0 KB)</span></a>`,
		`<span class="todo-canceled">已取消待辦</span>`,
	}

	for _, s := range expectedSnippets {
		if !strings.Contains(out, s) {
			t.Errorf("RenderSingleHTML 缺少預期輸出:\n預期包含: %s\n實際輸出:\n%s", s, out)
		}
	}
}

func TestRenderSingleHTML_BlockAndInlineXSSDefense(t *testing.T) {
	doc := model.Document{
		ID:         "doc-xss-all",
		Title:      "XSS 防護全面驗收",
		CoverImage: "javascript:alert(1)",
		Blocks: []model.Block{
			{ID: "i1", Type: "image", Content: "javascript:alert(1)"},
			{ID: "i2", Type: "image", Content: "data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+"},
			{ID: "i3", Type: "image", Content: "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=="},
			{ID: "i4", Type: "image", Content: "/api/v1/workspaces/ws-1/attachments/att-private"},
			{ID: "p1", Type: "paragraph", Content: `[危險](javascript:alert(1)) [協議相對](//evil.com/x) <script>alert(2)</script>`},
			{
				ID:   "t1",
				Type: "table",
				Meta: map[string]interface{}{
					"tableHeaders": []interface{}{`<script>alert("h")</script>`},
					"tableRows":    []interface{}{[]interface{}{`<img src=x onerror=alert(1)>`}},
				},
			},
			{
				ID:      "c1",
				Type:    "callout",
				Content: "安全檢查",
				Meta: map[string]interface{}{
					"calloutBg":       `sky" onclick="alert(1)`,
					"customCalloutBg": `red;background:url(javascript:alert(1))`,
				},
			},
			{
				ID:   "a1",
				Type: "attachment",
				Meta: map[string]interface{}{
					"fileName": "bad.pdf",
					"url":      "javascript:alert(9)",
				},
			},
		},
	}

	out := RenderSingleHTML(doc)

	forbidden := []string{
		`src="javascript:`,
		`src="data:image/svg+xml`,
		`src="data:text/html`,
		`src="/api/v1/`,
		`href="javascript:`,
		`href="//evil.com`,
		`<script>alert(`,
		`onerror=alert(1)>`,
		`onclick="alert(1)`,
	}
	for _, bad := range forbidden {
		if strings.Contains(out, bad) {
			t.Fatalf("嚴重資安缺陷：RenderSingleHTML 輸出未攔截之危險字串 %q:\n%s", bad, out)
		}
	}
	if !strings.Contains(out, "站內私有圖片（請於 Nraft.do 主站檢視）") {
		t.Errorf("站內私有圖片應降級顯示提示文字而非輸出破圖 img")
	}
	if !strings.Contains(out, `class="callout callout-sky"`) {
		t.Errorf("非法 calloutBg 應回退為預設 callout-sky")
	}
	if !strings.Contains(out, `<div class="attachment-card">📎 <span>bad.pdf</span></div>`) {
		t.Errorf("非法附件 URL 不應渲染為 <a>，應降級為純 <div> 卡片")
	}
}

func TestSaveDoc_PublicDocIncrementalAppendSyncsToR2WithZeroMaxAge(t *testing.T) {
	tempDir, publisher, mockS3 := setupExtendedTestEnv(t)
	defer os.RemoveAll(tempDir)

	docHandler := &DocHandler{
		DataDir:     tempDir,
		R2Publisher: publisher,
	}

	wsID := "ws-sync-pub"
	docID := "doc-live-01"

	// 1. 首次建立並公開文件
	initialDoc := model.Document{
		ID:       docID,
		Title:    "自然語言查詢",
		IsPublic: true,
		Blocks: []model.Block{
			{ID: "b1", Type: "paragraph", Content: "第一版段落內容"},
		},
	}
	sendSave := func(d model.Document) {
		t.Helper()
		body, _ := json.Marshal(d)
		req := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(body))
		rctx := chi.NewRouteContext()
		rctx.URLParams.Add("ws", wsID)
		rctx.URLParams.Add("id", docID)
		req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
		rec := httptest.NewRecorder()
		docHandler.SaveDoc(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("SaveDoc 失敗: HTTP %d body=%s", rec.Code, rec.Body.String())
		}
	}

	sendSave(initialDoc)

	key := docID + ".html"
	putInput, ok := mockS3.PutInputs[key]
	if !ok {
		t.Fatalf("首次 SaveDoc 未上傳 %s 至 R2", key)
	}
	if gotCC := aws.ToString(putInput.CacheControl); gotCC != "public, max-age=0, must-revalidate" {
		t.Fatalf("R2 Cache-Control 應為 public, max-age=0, must-revalidate，實際為: %q", gotCC)
	}

	// 2. 模擬使用者編輯並新增文字、表格、圖片、分隔線、分頁符號（前端存檔時即使漏帶 isPublic 也應保留公開並重傳 R2）
	samplePng := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII="
	updatedDoc := model.Document{
		ID:       docID,
		Title:    "自然語言查詢",
		IsPublic: false, // 故意省略，確認後端保留既有 IsPublic=true 並重傳 R2
		Blocks: []model.Block{
			{ID: "b1", Type: "paragraph", Content: "第一版段落內容"},
			{ID: "b2", Type: "paragraph", Content: "剛剛新增的最新文字與 **加粗重點**"},
			{
				ID:   "b3",
				Type: "table",
				Meta: map[string]interface{}{
					"tableHeaders": []interface{}{"優先級", "說明"},
					"tableRows":    []interface{}{[]interface{}{"P0", "新增表格內容"}},
				},
			},
			{ID: "b4", Type: "image", Content: samplePng},
			{ID: "b5", Type: "divider", Meta: map[string]interface{}{"dividerVariant": "dots"}},
			{ID: "b6", Type: "page_break"},
		},
	}

	sendSave(updatedDoc)

	latestHTML := string(mockS3.Uploaded[key])
	for _, want := range []string{
		"剛剛新增的最新文字與 <strong>加粗重點</strong>",
		"<th>優先級</th><th>說明</th>",
		"<td>P0</td><td>新增表格內容</td>",
		`<img src="` + samplePng + `"`,
		`class="divider-dots"`,
		`class="page-break"`,
	} {
		if !strings.Contains(latestHTML, want) {
			t.Errorf("二次 SaveDoc 上傳至 R2 的 HTML 缺少新增內容 %q:\n%s", want, latestHTML)
		}
	}
}

func TestRefreshStalePublicDocs_UpgradesLegacyPublicHTMLToR2(t *testing.T) {
	tempDir, publisher, mockS3 := setupExtendedTestEnv(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-upgrade"
	docsDir := filepath.Join(tempDir, "workspaces", wsID, "docs")
	pubDir := filepath.Join(tempDir, "workspaces", wsID, "public")
	_ = os.MkdirAll(docsDir, 0755)
	_ = os.MkdirAll(pubDir, 0755)

	now := time.Now().UnixMilli()
	pubDoc := model.Document{
		ID:         "doc-legacy-pub",
		WorkspaceID: wsID,
		Title:      "舊版已公開文件",
		IsPublic:   true,
		PublicSlug: "doc-legacy-pub",
		UpdatedAt:  now,
		Blocks: []model.Block{
			{ID: "b1", Type: "paragraph", Content: "最新段落"},
			{
				ID:   "b2",
				Type: "table",
				Meta: map[string]interface{}{
					"tableHeaders": []interface{}{"欄位一"},
					"tableRows":    []interface{}{[]interface{}{"最新表格列"}},
				},
			},
		},
	}
	privDoc := model.Document{
		ID:         "doc-private-01",
		WorkspaceID: wsID,
		Title:      "私有筆記",
		IsPublic:   false,
		UpdatedAt:  now,
		Blocks:     []model.Block{{ID: "p1", Type: "paragraph", Content: "機密"}},
	}
	deletedPubDoc := model.Document{
		ID:         "doc-deleted-pub",
		WorkspaceID: wsID,
		Title:      "已刪除公開筆記",
		IsPublic:   true,
		PublicSlug: "doc-deleted-pub",
		DeletedAt:  now,
		UpdatedAt:  now,
		Blocks:     []model.Block{{ID: "d1", Type: "paragraph", Content: "不應發布"}},
	}

	_ = storage.WriteJSONAtomic(filepath.Join(docsDir, pubDoc.ID+".json"), pubDoc)
	_ = storage.WriteJSONAtomic(filepath.Join(docsDir, privDoc.ID+".json"), privDoc)
	_ = storage.WriteJSONAtomic(filepath.Join(docsDir, deletedPubDoc.ID+".json"), deletedPubDoc)
	// 寫入無版本號的舊版殘缺 HTML
	_ = storage.WriteFileAtomic(filepath.Join(pubDir, "doc-legacy-pub.html"), []byte("<html><body><p></p></body></html>"))

	docHandler := &DocHandler{
		DataDir:     tempDir,
		R2Publisher: publisher,
	}

	count1 := docHandler.RefreshStalePublicDocs(context.Background())
	if count1 != 1 {
		t.Fatalf("預期重新渲染 1 篇舊版公開文件，實際為 %d", count1)
	}

	uploaded, ok := mockS3.Uploaded["doc-legacy-pub.html"]
	if !ok {
		t.Fatalf("未將升級後的公開頁推送至 R2")
	}
	if !strings.Contains(string(uploaded), "<td>最新表格列</td>") || !strings.Contains(string(uploaded), PublicHTMLRenderVersion) {
		t.Fatalf("升級後推送至 R2 的 HTML 缺少表格或版本標記:\n%s", string(uploaded))
	}
	if _, leaked := mockS3.Uploaded["doc-private-01.html"]; leaked {
		t.Fatalf("私有文件不應被 RefreshStalePublicDocs 公開至 R2")
	}
	if _, leaked := mockS3.Uploaded["doc-deleted-pub.html"]; leaked {
		t.Fatalf("已軟刪除文件不應被 RefreshStalePublicDocs 公開至 R2")
	}

	// 二次執行應為冪等（0 篇需刷新）
	count2 := docHandler.RefreshStalePublicDocs(context.Background())
	if count2 != 0 {
		t.Fatalf("二次呼叫 RefreshStalePublicDocs 應回傳 0，實際為 %d", count2)
	}
}

func TestPatchTask_UpdatesPublicDocHTMLInR2(t *testing.T) {
	tempDir, publisher, mockS3 := setupExtendedTestEnv(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-task-pub"
	docID := "doc-task-pub"
	docHandler := &DocHandler{DataDir: tempDir, R2Publisher: publisher}
	taskHandler := &TaskHandler{DataDir: tempDir, DocHandler: docHandler, R2Publisher: publisher}

	// 建立一篇已公開且含待辦事項的文件
	doc := model.Document{
		ID:       docID,
		Title:    "公開待辦清單",
		IsPublic: true,
		Blocks: []model.Block{
			{ID: "todo-1", Type: "todo", Content: "原始待辦事項", Meta: map[string]interface{}{"checked": false}},
		},
	}
	body, _ := json.Marshal(doc)
	saveReq := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(body))
	saveRctx := chi.NewRouteContext()
	saveRctx.URLParams.Add("ws", wsID)
	saveRctx.URLParams.Add("id", docID)
	saveReq = saveReq.WithContext(context.WithValue(saveReq.Context(), chi.RouteCtxKey, saveRctx))
	saveRec := httptest.NewRecorder()
	docHandler.SaveDoc(saveRec, saveReq)
	if saveRec.Code != http.StatusOK {
		t.Fatalf("建立公開文件失敗: %d", saveRec.Code)
	}

	// 透過 PatchTask 更新待辦狀態與文字
	patchBody := `{"content":"已完成之公開待辦","status":"done"}`
	patchReq := httptest.NewRequest(http.MethodPatch, "/api/v1/workspaces/"+wsID+"/tasks/"+docID+"/todo-1", strings.NewReader(patchBody))
	patchRctx := chi.NewRouteContext()
	patchRctx.URLParams.Add("ws", wsID)
	patchRctx.URLParams.Add("docId", docID)
	patchRctx.URLParams.Add("blockId", "todo-1")
	patchReq = patchReq.WithContext(context.WithValue(patchReq.Context(), chi.RouteCtxKey, patchRctx))
	patchRec := httptest.NewRecorder()
	taskHandler.PatchTask(patchRec, patchReq)
	if patchRec.Code != http.StatusOK {
		t.Fatalf("PatchTask 失敗: %d body=%s", patchRec.Code, patchRec.Body.String())
	}

	r2HTML := string(mockS3.Uploaded[docID+".html"])
	if !strings.Contains(r2HTML, "已完成之公開待辦") || !strings.Contains(r2HTML, `type="checkbox" checked disabled`) {
		t.Fatalf("PatchTask 後 R2 公開頁未同步最新待辦內容與勾選狀態:\n%s", r2HTML)
	}
}
