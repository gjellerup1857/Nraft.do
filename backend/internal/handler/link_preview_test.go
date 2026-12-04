package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

func TestLinkPreviewHandler_FetchPreviewSuccessAndRelativeAssets(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(`<!doctype html>
<html>
<head>
  <title>Fallback Title</title>
  <meta property="og:title" content="Craft &mdash; A fresh take on documents" />
  <meta content="Get started today, it&#39;s free." property="og:description" />
  <meta property="og:image" content="/assets/og-banner.png" />
  <meta property="og:site_name" content="Craft" />
  <link rel="icon" href="/icons/fav.png" />
</head>
<body><h1>Hello</h1></body>
</html>`))
	}))
	defer ts.Close()

	h := &LinkPreviewHandler{AllowLoopbackForTest: true}
	body, _ := json.Marshal(map[string]string{"url": ts.URL + "/editor/doc"})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/link-preview", bytes.NewReader(body))
	rec := httptest.NewRecorder()
	h.FetchPreview(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	var resp struct {
		Code int               `json:"code"`
		Data LinkPreviewResult `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response failed: %v", err)
	}
	if !resp.Data.Fetched {
		t.Fatalf("expected fetched=true, got false")
	}
	if resp.Data.Title != "Craft — A fresh take on documents" {
		t.Fatalf("unexpected title: %q", resp.Data.Title)
	}
	if resp.Data.Description != "Get started today, it's free." {
		t.Fatalf("unexpected description: %q", resp.Data.Description)
	}
	if resp.Data.Image != ts.URL+"/assets/og-banner.png" {
		t.Fatalf("unexpected image: %q", resp.Data.Image)
	}
	if resp.Data.Favicon != ts.URL+"/icons/fav.png" {
		t.Fatalf("unexpected favicon: %q", resp.Data.Favicon)
	}
	if resp.Data.SiteName != "Craft" {
		t.Fatalf("unexpected siteName: %q", resp.Data.SiteName)
	}
}

func TestLinkPreviewHandler_FallbackOnHTTPStatusError(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "Forbidden", http.StatusForbidden)
	}))
	defer ts.Close()

	h := &LinkPreviewHandler{AllowLoopbackForTest: true}
	body, _ := json.Marshal(map[string]string{"url": ts.URL + "/docs/my-guide"})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/link-preview", bytes.NewReader(body))
	rec := httptest.NewRecorder()
	h.FetchPreview(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected graceful fallback 200, got %d", rec.Code)
	}
	var resp struct {
		Code int               `json:"code"`
		Data LinkPreviewResult `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal failed: %v", err)
	}
	if resp.Data.Fetched {
		t.Fatalf("expected fetched=false on 403")
	}
	if resp.Data.Title == "" {
		t.Fatalf("expected fallback title, got empty")
	}
}

func TestLinkPreviewHandler_SSRFProtection(t *testing.T) {
	h := &LinkPreviewHandler{AllowLoopbackForTest: false}
	blockedURLs := []string{
		"javascript:alert(1)",
		"file:///etc/passwd",
		"http://127.0.0.1:8080/secret",
		"http://localhost:3000/",
		"http://169.254.169.254/latest/meta-data/",
		"http://10.0.0.5/internal",
		"http://192.168.1.1/admin",
		"http://100.64.0.1/cgnat",
		"http://metadata.google.internal/computeMetadata/v1/",
	}

	for _, u := range blockedURLs {
		body, _ := json.Marshal(map[string]string{"url": u})
		req := httptest.NewRequest(http.MethodPost, "/api/v1/link-preview", bytes.NewReader(body))
		rec := httptest.NewRecorder()
		h.FetchPreview(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("expected 400 SSRF block for %q, got %d (%s)", u, rec.Code, rec.Body.String())
		}
	}
}

func TestLinkBlockExportAndPublishAndReminder(t *testing.T) {
	doc := model.Document{
		ID:          "doc-link-1",
		WorkspaceID: "ws-link",
		Title:       "連結卡片測試",
		OwnerEmail:  "alice@example.com",
		UpdatedAt:   time.Now().UnixMilli(),
		Blocks: []model.Block{
			{
				ID:      "blk-link-ok",
				Type:    "link",
				Content: "https://example.com/article",
				Meta: map[string]interface{}{
					"url":             "https://example.com/article",
					"linkTitle":       "範例文章",
					"linkDescription": "一段描述文字",
					"linkLayout":      "regular",
					"reminderAt":      time.Now().Add(-1 * time.Minute).UnixMilli(),
				},
			},
			{
				ID:      "blk-link-xss",
				Type:    "link",
				Content: "javascript:alert(1)",
				Meta: map[string]interface{}{
					"url":       "javascript:alert(1)",
					"linkTitle": "惡意連結",
				},
			},
		},
	}

	// 1. Markdown 匯出
	md := BlocksToMarkdown(doc.Title, doc.Blocks)
	if !strings.Contains(md, "[範例文章](https://example.com/article) — 一段描述文字") {
		t.Fatalf("expected markdown link output, got:\n%s", md)
	}

	// 2. 靜態 HTML 發布（合法連結渲染卡片，惡意 javascript: 不可輸出 href）
	okHTML := renderBlock(doc.Blocks[0])
	if !strings.Contains(okHTML, `href="https://example.com/article"`) || !strings.Contains(okHTML, `target="_blank"`) {
		t.Fatalf("expected safe anchor card in publish HTML, got: %s", okHTML)
	}
	xssHTML := renderBlock(doc.Blocks[1])
	if strings.Contains(xssHTML, `href="javascript:`) {
		t.Fatalf("XSS vulnerability: javascript: href must be blocked, got: %s", xssHTML)
	}

	// 3. SQLite 區塊到期提醒掃描
	tmpDir := t.TempDir()
	idx, err := storage.GetWorkspaceIndex(tmpDir, "ws-link")
	if err != nil {
		t.Fatalf("open sqlite index failed: %v", err)
	}
	if err := idx.UpsertDoc(doc, "alice@example.com"); err != nil {
		t.Fatalf("upsert doc failed: %v", err)
	}
	nowMs := time.Now().UnixMilli()
	created, err := idx.ProcessDueReminders(nowMs, "alice@example.com")
	if err != nil {
		t.Fatalf("scan due reminders failed: %v", err)
	}
	if created != 1 {
		t.Fatalf("expected 1 due block reminder notification, got %d", created)
	}
	// 重複掃描不可重複發送
	createdAgain, err := idx.ProcessDueReminders(nowMs+1000, "alice@example.com")
	if err != nil {
		t.Fatalf("second scan failed: %v", err)
	}
	if createdAgain != 0 {
		t.Fatalf("expected 0 duplicate notifications, got %d", createdAgain)
	}
}
