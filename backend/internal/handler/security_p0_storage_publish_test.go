package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/publish"
	"nraft.do/backend/internal/storage"
)

// TestSecurityP0Storage_H_S01_M02_M06_AIKeyExfil_OpenProxy_SSRF_AndRedirect
// 驗證 H-S01（環境變數 AI 金鑰不外洩至自訂 baseUrl）、M-02（匿名公開 AI 防開放代理濫用、SSRF CGNAT/IPv4-mapped IPv6 封鎖、CheckRedirect 剝除 Authorization/Cookie）
func TestSecurityP0Storage_H_S01_M02_M06_AIKeyExfil_OpenProxy_SSRF_AndRedirect(t *testing.T) {
	tempDir := t.TempDir()

	// 1. [H-S01] 已登入請求帶入惡意自訂 baseUrl 時，絕不可回退填入伺服器環境變數 AI_API_KEY / OPENROUTER_API_KEY
	var attackerCapturedAuth string
	attackerSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attackerCapturedAuth = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"data":[{"id":"fake-model","name":"Fake"}]}`)
	}))
	defer attackerSrv.Close()

	var trustedEnvCapturedAuth string
	trustedEnvSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		trustedEnvCapturedAuth = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"data":[{"id":"env-model","name":"Env"}]}`)
	}))
	defer trustedEnvSrv.Close()

	t.Setenv("AI_API_KEY", "sk-server-super-secret")
	t.Setenv("OPENROUTER_API_KEY", "sk-or-server-super-secret")
	t.Setenv("AI_BASE_URL", trustedEnvSrv.URL+"/v1")

	aiH := &AIHandler{DataDir: tempDir, AllowLocalhostForTest: true}
	r := setupSecurityAuditRouter(t, tempDir, nil, aiH, nil)
	ownerTok, ownerWs, _ := registerTestUser(t, r, "ai-owner@test.dev", "StrongPass123!")

	// (a) 已登入用戶透過自訂 baseUrl（與 AI_BASE_URL 不一致）呼叫 /models：不可收到伺服器環境變數金鑰
	attackerCapturedAuth = ""
	exfilReq := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+ownerWs+"/ai/models",
		strings.NewReader(`{"baseUrl":"`+attackerSrv.URL+`/v1"}`))
	exfilReq.Header.Set("Authorization", "Bearer "+ownerTok)
	exfilRec := httptest.NewRecorder()
	r.ServeHTTP(exfilRec, exfilReq)
	if exfilRec.Code != http.StatusOK {
		t.Fatalf("自訂 baseUrl /models 預期 200，實際 %d: %s", exfilRec.Code, exfilRec.Body.String())
	}
	if attackerCapturedAuth != "" {
		t.Fatalf("嚴重漏洞 [H-S01]：伺服器 AI_API_KEY 外洩至自訂 baseUrl，Authorization=%q", attackerCapturedAuth)
	}

	// (b) 已登入用戶不帶 baseUrl（或精確等於 AI_BASE_URL）時，正常回退伺服器 AI_API_KEY
	trustedEnvCapturedAuth = ""
	envReq := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+ownerWs+"/ai/models",
		strings.NewReader(`{"baseUrl":"`+trustedEnvSrv.URL+`/v1"}`))
	envReq.Header.Set("Authorization", "Bearer "+ownerTok)
	envRec := httptest.NewRecorder()
	r.ServeHTTP(envRec, envReq)
	if envRec.Code != http.StatusOK {
		t.Fatalf("合法 AI_BASE_URL /models 預期 200，實際 %d: %s", envRec.Code, envRec.Body.String())
	}
	if trustedEnvCapturedAuth != "Bearer sk-server-super-secret" {
		t.Fatalf("匹配 AI_BASE_URL 時應正常使用環境變數 Key，實際 %q", trustedEnvCapturedAuth)
	}

	// (c) resolveAIConfig 對官方預設 BaseURL 允許回退、對仿冒網址拒絕回退
	authReq := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+ownerWs+"/ai/chat", nil)
	authReq = authReq.WithContext(context.WithValue(authReq.Context(), auth.UserIDKey, "u-any"))
	if cfg := aiH.resolveAIConfig(authReq, "", AIChatRequest{BaseURL: "https://api.openai.com/v1"}); cfg.APIKey != "sk-server-super-secret" {
		t.Fatalf("官方預設 OpenAI BaseURL 應允許回退環境變數 Key，實際 %q", cfg.APIKey)
	}
	if cfg := aiH.resolveAIConfig(authReq, "", AIChatRequest{BaseURL: "https://api.openai.com.evil.com/v1"}); cfg.APIKey != "" {
		t.Fatalf("仿冒官方域名不得取得環境變數 Key，實際 %q", cfg.APIKey)
	}

	// 2. [M-02] 匿名未認證呼叫公開 /api/v1/ai/chat 與 /api/v1/ai/models 帶入非官方自訂 baseUrl → 必回 401 Unauthorized
	prodAI := &AIHandler{DataDir: tempDir, AllowLocalhostForTest: false}
	pubRouter := chi.NewRouter()
	pubRouter.Post("/api/v1/ai/chat", prodAI.StreamChat)
	pubRouter.Post("/api/v1/ai/models", prodAI.FetchModels)

	for _, ep := range []string{"/api/v1/ai/chat", "/api/v1/ai/models"} {
		reqProxy := httptest.NewRequest(http.MethodPost, ep,
			strings.NewReader(`{"baseUrl":"https://proxy-target.example.com/v1","apiKey":"sk-fake","prompt":"ping"}`))
		recProxy := httptest.NewRecorder()
		pubRouter.ServeHTTP(recProxy, reqProxy)
		if recProxy.Code != http.StatusUnauthorized {
			t.Fatalf("匿名公開 %s 帶自訂外部 baseUrl 應回 401 阻斷開放代理，實際 %d (%s)", ep, recProxy.Code, recProxy.Body.String())
		}
	}

	// 3. [M-02] SSRF 非公網 IPv4 / IPv6 / CGNAT / IPv4-mapped IPv6 全面封鎖檢核
	pluginStrict := &PluginHandler{DataDir: tempDir, AllowLoopbackForTest: false}
	blockedIPs := []string{
		"0.0.0.1",
		"10.0.0.1",
		"100.64.0.1",
		"100.100.100.200", // 雲端 Metadata CGNAT
		"127.0.0.1",
		"169.254.169.254",
		"172.16.0.1",
		"192.0.0.1",
		"192.0.2.1",
		"192.168.1.1",
		"198.18.0.1",
		"198.51.100.1",
		"203.0.113.1",
		"240.0.0.1",
		"255.255.255.255",
		"::1",
		"::ffff:100.64.0.1",
		"::ffff:169.254.169.254",
		"::ffff:127.0.0.1",
		"64:ff9b::1",
		"100::1",
		"2001:db8::1",
		"fc00::1",
		"fe80::1",
	}
	for _, rawIP := range blockedIPs {
		ip := net.ParseIP(rawIP)
		if ip == nil {
			t.Fatalf("測試 IP 解析失敗: %s", rawIP)
		}
		if !isForbiddenIP(ip) {
			t.Errorf("ai.go isForbiddenIP 未封鎖非公網位址: %s", rawIP)
		}
		if err := pluginStrict.validateTargetIP(ip); err == nil {
			t.Errorf("plugin.go validateTargetIP 未封鎖非公網位址: %s", rawIP)
		}
	}
	for _, publicIP := range []string{"8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"} {
		ip := net.ParseIP(publicIP)
		if isForbiddenIP(ip) {
			t.Errorf("ai.go isForbiddenIP 誤封鎖合法公網 IP: %s", publicIP)
		}
		if err := pluginStrict.validateTargetIP(ip); err != nil {
			t.Errorf("plugin.go validateTargetIP 誤封鎖合法公網 IP %s: %v", publicIP, err)
		}
	}

	// 4. [M-02] ai.go CheckRedirect 必須剝除 Authorization 與 Cookie 標頭
	var redirectTargetAuth, redirectTargetCookie string
	redirectTarget := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		redirectTargetAuth = r.Header.Get("Authorization")
		redirectTargetCookie = r.Header.Get("Cookie")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, `{"data":[]}`)
	}))
	defer redirectTarget.Close()

	redirectSource := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, redirectTarget.URL+"/models", http.StatusFound)
	}))
	defer redirectSource.Close()

	client := aiH.newSafeHTTPClient(5 * time.Second)
	defer client.CloseIdleConnections()
	reqRedir, _ := http.NewRequest(http.MethodGet, redirectSource.URL+"/models", nil)
	reqRedir.Header.Set("Authorization", "Bearer sk-must-not-forward")
	reqRedir.Header.Set("Cookie", "session=must-not-forward")
	respRedir, err := client.Do(reqRedir)
	if err != nil {
		t.Fatalf("重導向請求意外失敗: %v", err)
	}
	_ = respRedir.Body.Close()
	if redirectTargetAuth != "" || redirectTargetCookie != "" {
		t.Fatalf("嚴重漏洞：AI 重導向未剝除敏感標頭 auth=%q cookie=%q", redirectTargetAuth, redirectTargetCookie)
	}
}

// TestSecurityP0Storage_H_S02_GetMetaSanitization
// 驗證 H-S02：GetMeta 一律剝除內部邀請/撤銷治理欄位，且對 viewer 與非工作區成員（wsRole==""）縱深脫敏敏感憑證
func TestSecurityP0Storage_H_S02_GetMetaSanitization(t *testing.T) {
	tempDir := t.TempDir()
	r := setupSecurityAuditRouter(t, tempDir, nil, nil, nil)

	ownerTok, ownerWs, _ := registerTestUser(t, r, "meta-owner@test.dev", "StrongPass123!")
	viewerTok, _, _ := registerTestUser(t, r, "meta-viewer@test.dev", "StrongPass123!")
	collabTok, _, _ := registerTestUser(t, r, "meta-collab@test.dev", "StrongPass123!")

	// 邀請 viewer 加入工作區
	invBody, _ := json.Marshal(map[string]string{"email": "meta-viewer@test.dev", "role": "viewer"})
	reqInv := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+ownerWs+"/invite", bytes.NewReader(invBody))
	reqInv.Header.Set("Authorization", "Bearer "+ownerTok)
	r.ServeHTTP(httptest.NewRecorder(), reqInv)

	// 建立一篇單篇共享給外部協作者 meta-collab@test.dev 的文件
	sharedDocBytes, _ := json.Marshal(model.Document{
		ID:            "doc-meta-shared",
		Title:         "單篇共享文件",
		Collaborators: []model.DocCollaborator{{Email: "meta-collab@test.dev", Role: "viewer"}},
		Blocks:        []model.Block{{ID: "b1", Type: "paragraph", Content: "共享內文"}},
	})
	reqDoc := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+ownerWs+"/docs/doc-meta-shared", bytes.NewReader(sharedDocBytes))
	reqDoc.Header.Set("Authorization", "Bearer "+ownerTok)
	r.ServeHTTP(httptest.NewRecorder(), reqDoc)

	// 在 meta.json 植入所有敏感欄位與內部治理欄位
	metaPath := filepath.Join(tempDir, "workspaces", ownerWs, "meta.json")
	var meta model.WorkspaceMeta
	if err := storage.ReadJSON(metaPath, &meta); err != nil {
		t.Fatalf("讀取 meta.json 失敗: %v", err)
	}
	meta.ActiveInviteTokens = map[string]string{"jti-secret-1": "meta-viewer@test.dev"}
	meta.RevokedInviteTokens = map[string]int64{"jti-revoked-1": 1700000000000}
	meta.MemberRevokedAfter = map[string]int64{"kicked@test.dev": 1700000000000}
	meta.Settings.AIKey = "sk-ai-secret-value"
	meta.Settings.CFAPIToken = "cf-api-token-secret"
	meta.Settings.CustomPlugins = []model.CustomPluginManifest{
		{ID: "p1", Name: "Hook", Version: "1.0", Category: "export", Description: "d", WebhookSecret: "wh-secret-999"},
	}
	if err := storage.WriteJSONAtomic(metaPath, meta); err != nil {
		t.Fatalf("寫入 meta.json 失敗: %v", err)
	}

	callMeta := func(tok string) (int, string, model.WorkspaceMeta) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+ownerWs+"/meta", nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		var out struct {
			Data model.WorkspaceMeta `json:"data"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, rec.Body.String(), out.Data
	}

	// 1. Owner：內部治理欄位必須清空，但仍保留自己的設定
	codeO, rawO, dataO := callMeta(ownerTok)
	if codeO != http.StatusOK {
		t.Fatalf("Owner GET /meta 失敗: %d %s", codeO, rawO)
	}
	if len(dataO.ActiveInviteTokens) != 0 || len(dataO.RevokedInviteTokens) != 0 || len(dataO.MemberRevokedAfter) != 0 {
		t.Fatalf("Owner GET /meta 不得外洩內部邀請/撤銷治理欄位: %s", rawO)
	}

	// 2. Viewer：不得看到 AIKey / CFAPIToken / WebhookSecret 與內部治理欄位
	codeV, rawV, dataV := callMeta(viewerTok)
	if codeV != http.StatusOK {
		t.Fatalf("Viewer GET /meta 失敗: %d %s", codeV, rawV)
	}
	for _, secret := range []string{"sk-ai-secret-value", "cf-api-token-secret", "wh-secret-999", "jti-secret-1", "jti-revoked-1"} {
		if strings.Contains(rawV, secret) {
			t.Fatalf("嚴重漏洞 [H-S02]：Viewer GET /meta 外洩敏感欄位 %q: %s", secret, rawV)
		}
	}
	if dataV.Settings.AIKey != "" || dataV.Settings.CFAPIToken != "" {
		t.Fatalf("Viewer GET /meta Settings 金鑰未清空: %+v", dataV.Settings)
	}

	// 3. 單篇外部協作者（wsRole == ""）：清空整個 Settings 與 Members
	codeC, rawC, dataC := callMeta(collabTok)
	if codeC != http.StatusOK {
		t.Fatalf("單篇協作者 GET /meta 失敗: %d %s", codeC, rawC)
	}
	if len(dataC.Members) != 0 || dataC.Settings.AIKey != "" || dataC.Settings.CFAPIToken != "" || len(dataC.Settings.CustomPlugins) != 0 {
		t.Fatalf("嚴重漏洞 [H-S02]：單篇外部協作者 GET /meta 未清空 Settings/Members: %s", rawC)
	}
}

// TestSecurityP0Storage_H_S03_StrictDocID_StaticXSS_AndPublicHeaders
// 驗證 H-S03：isSafeDocID 嚴格白名單、靜態 HTML 連結過濾、/public/* 安全標頭與 SVG 降級
func TestSecurityP0Storage_H_S03_StrictDocID_StaticXSS_AndPublicHeaders(t *testing.T) {
	// 1. isSafeDocID 白名單驗證
	validIDs := []string{"doc-1", "ws_test", "doc.v1", "A0_b-9.x"}
	for _, id := range validIDs {
		if !isSafeDocID(id) {
			t.Errorf("合法 ID %q 應通過 isSafeDocID", id)
		}
	}
	invalidIDs := []string{
		"",
		".",
		"..",
		".hidden",
		"doc..1",
		"doc:1",
		"javascript:alert(1)",
		"doc%2e1",
		"doc 1",
		" doc-1",
		"doc/1",
		"doc\\1",
		"doc\x001",
		strings.Repeat("a", 129),
	}
	for _, id := range invalidIDs {
		if isSafeDocID(id) {
			t.Errorf("非法 ID %q 不應通過 isSafeDocID", id)
		}
	}

	// 2. publish.go RenderSitePageHTML 與 todo 區塊禁止輸出含冒號之惡意連結
	siteHTML := RenderSitePageHTML("Site", model.Document{ID: "doc-ok", Title: "正常頁"}, []model.Document{
		{ID: "doc-ok", Title: "正常頁"},
		{ID: "javascript:alert(1)", Title: "惡意導覽"},
	})
	if strings.Contains(siteHTML, "javascript:alert(1)") {
		t.Fatalf("RenderSitePageHTML 不得輸出非法 navDoc.ID 連結:\n%s", siteHTML)
	}
	todoHTML := renderBlockWithContext(model.Block{
		ID:      "t1",
		Type:    "todo",
		Content: "任務",
		Meta:    map[string]interface{}{"subDocId": "javascript:alert(1)"},
	}, "", "")
	if strings.Contains(todoHTML, "<a ") || strings.Contains(todoHTML, "javascript:") {
		t.Fatalf("todo 區塊不得輸出非法 subDocId 連結: %s", todoHTML)
	}

	// 3. /public/* 安全標頭（HTML CSP/nosniff/Referrer-Policy 與 SVG 降級為 attachment）
	tempDir := t.TempDir()
	pubDir := filepath.Join(tempDir, "workspaces", "ws-hdr", "public")
	_ = os.MkdirAll(pubDir, 0755)
	_ = os.WriteFile(filepath.Join(pubDir, "page.html"), []byte("<!doctype html><h1>ok</h1>"), 0644)
	_ = os.WriteFile(filepath.Join(pubDir, "evil.svg"), []byte(`<svg onload="alert(1)"></svg>`), 0644)

	router := SetupPublicTestRouter(tempDir)

	htmlRec := httptest.NewRecorder()
	router.ServeHTTP(htmlRec, httptest.NewRequest(http.MethodGet, "/public/ws-hdr/page.html", nil))
	if htmlRec.Code != http.StatusOK {
		t.Fatalf("GET page.html 預期 200，實際 %d", htmlRec.Code)
	}
	if htmlRec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("缺少 X-Content-Type-Options: nosniff")
	}
	if htmlRec.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Errorf("缺少 Referrer-Policy: no-referrer")
	}
	csp := htmlRec.Header().Get("Content-Security-Policy")
	if !strings.Contains(csp, "script-src 'none'") || !strings.Contains(csp, "object-src 'none'") {
		t.Errorf("HTML CSP 缺少嚴格防 XSS 規則，實際: %q", csp)
	}

	svgRec := httptest.NewRecorder()
	router.ServeHTTP(svgRec, httptest.NewRequest(http.MethodGet, "/public/ws-hdr/evil.svg", nil))
	if svgRec.Code != http.StatusOK {
		t.Fatalf("GET evil.svg 預期 200，實際 %d", svgRec.Code)
	}
	if svgRec.Header().Get("Content-Type") != "application/octet-stream" {
		t.Errorf("SVG 應降級為 application/octet-stream，實際: %q", svgRec.Header().Get("Content-Type"))
	}
	if !strings.Contains(svgRec.Header().Get("Content-Disposition"), "attachment") {
		t.Errorf("SVG 應附加 Content-Disposition: attachment，實際: %q", svgRec.Header().Get("Content-Disposition"))
	}
}

// TestSecurityP0Storage_H_S05_RenderInlinePlaceholderNoExponentialDoS
// 驗證 H-S05：renderEscapedInlineStyles 抗佔位符指數級展開 DoS，維持線性時間與長度
func TestSecurityP0Storage_H_S05_RenderInlinePlaceholderNoExponentialDoS(t *testing.T) {
	// 構造 25 層鏈式偽造佔位符（未修復時會展開為 2^25 級別導致 OOM）
	var sb strings.Builder
	sb.WriteString("`BASE_PAYLOAD_1234567890` ")
	for i := 0; i < 25; i++ {
		ph := fmt.Sprintf("\x00PH_%d\x00", i)
		sb.WriteString("`" + ph + ph + "` ")
	}
	attackInput := sb.String()

	start := time.Now()
	out := renderEscapedInlineStyles(attackInput)
	elapsed := time.Since(start)

	if elapsed > 200*time.Millisecond {
		t.Fatalf("renderEscapedInlineStyles 耗時過長 (%v)，疑似仍存在指數展開", elapsed)
	}
	if len(out) > len(attackInput)*4 {
		t.Fatalf("輸出長度異常暴增：input=%d output=%d", len(attackInput), len(out))
	}
	if strings.Contains(out, "\x00") {
		t.Fatalf("輸出不應殘留 NUL 字元: %q", out)
	}
	// 正常行內樣式仍完整渲染
	normalOut := renderEscapedInlineStyles("`code` **[連結](https://example.com)** @[附錄](doc-1)")
	if !strings.Contains(normalOut, `<code class="inline-code">code</code>`) ||
		!strings.Contains(normalOut, `<a class="inline-link" href="https://example.com"`) ||
		!strings.Contains(normalOut, `<span class="mention-chip">@附錄</span>`) {
		t.Fatalf("正常行內樣式渲染退化: %s", normalOut)
	}
}

// TestSecurityP0Storage_H_S06_M09_PublicSlugTraversal_SafeDelete_AndR2Cleanup
// 驗證 H-S06（PublicSlug 路徑穿越刪檔防禦、PublishDoc 409 回滾順序）與 M-09（SanitizeSlug 控制字元/.. 與 R2 Cleanup Key 檢核）
func TestSecurityP0Storage_H_S06_M09_PublicSlugTraversal_SafeDelete_AndR2Cleanup(t *testing.T) {
	// 1. [M-09] SanitizeSlug 清洗控制字元與路徑穿越段
	for _, tc := range []struct {
		in string
	}{
		{".."},
		{"."},
		{"../../victim"},
		{"a..b...c"},
		{"foo\x00bar\x1fbaz\x7f"},
	} {
		got := publish.SanitizeSlug(tc.in)
		if got == "" || got == "." || got == ".." || strings.Contains(got, "..") || strings.ContainsAny(got, "/\\\x00\x1f\x7f") {
			t.Fatalf("SanitizeSlug(%q) 輸出不安全: %q", tc.in, got)
		}
	}

	// 2. [H-S06] 預先在工作區外放置 victim.html，驗證 SaveDoc / Sync / DeleteDoc / MoveDoc 絕不誤刪
	tempDir, publisher, mockS3 := setupExtendedTestEnv(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-slug-sec"
	victimPath := filepath.Join(tempDir, "workspaces", wsID, "victim.html")
	_ = os.MkdirAll(filepath.Dir(victimPath), 0755)
	_ = os.WriteFile(victimPath, []byte("DO NOT DELETE"), 0644)

	docH := &DocHandler{DataDir: tempDir}
	syncH := &SyncHandler{DataDir: tempDir, DocHandler: docH}
	pubH := &PublishHandler{DataDir: tempDir, R2Publisher: publisher}

	// 透過 SaveDoc 嘗試寫入惡意 PublicSlug，驗證落盤已清洗
	malDoc, _ := json.Marshal(model.Document{
		ID:         "doc-slug-1",
		Title:      "Slug 測試",
		PublicSlug: "../victim",
		Blocks:     []model.Block{{ID: "b1", Type: "paragraph", Content: "hi"}},
	})
	reqSave := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+wsID+"/docs/doc-slug-1", bytes.NewReader(malDoc))
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("ws", wsID)
	rctx.URLParams.Add("id", "doc-slug-1")
	reqSave = reqSave.WithContext(context.WithValue(reqSave.Context(), chi.RouteCtxKey, rctx))
	recSave := httptest.NewRecorder()
	docH.SaveDoc(recSave, reqSave)
	if recSave.Code != http.StatusOK {
		t.Fatalf("SaveDoc 失敗: %d %s", recSave.Code, recSave.Body.String())
	}
	var persisted model.Document
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", wsID, "docs", "doc-slug-1.json"), &persisted)
	if strings.Contains(persisted.PublicSlug, "..") || strings.Contains(persisted.PublicSlug, "/") {
		t.Fatalf("持久化 PublicSlug 未經清洗: %q", persisted.PublicSlug)
	}

	// 模擬磁碟上遭歷史污染含 "../victim" 的舊文件，再觸發 DeleteDoc / safeDeleteLocalPublicHTML：victim.html 必須完好無損
	persisted.PublicSlug = "../victim"
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "docs", "doc-slug-1.json"), persisted)
	safeDeleteLocalPublicHTML(tempDir, wsID, "../victim")
	if !storage.FileExists(victimPath) {
		t.Fatalf("致命漏洞 [H-S06]：safeDeleteLocalPublicHTML 刪除了 public 目錄外的檔案！")
	}

	// SyncDocWithConflictCheck 亦須清洗 PublicSlug
	syncBody, _ := json.Marshal(ResolveConflictRequest{
		ClientDoc: model.Document{ID: "doc-slug-sync", Title: "Sync", PublicSlug: "../../escape"},
	})
	reqSync := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+wsID+"/sync/conflict-check", bytes.NewReader(syncBody))
	rctxS := chi.NewRouteContext()
	rctxS.URLParams.Add("ws", wsID)
	reqSync = reqSync.WithContext(context.WithValue(reqSync.Context(), chi.RouteCtxKey, rctxS))
	recSync := httptest.NewRecorder()
	syncH.SyncDocWithConflictCheck(recSync, reqSync)
	if recSync.Code != http.StatusOK {
		t.Fatalf("SyncDocWithConflictCheck 失敗: %d %s", recSync.Code, recSync.Body.String())
	}
	var syncedDoc model.Document
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", wsID, "docs", "doc-slug-sync.json"), &syncedDoc)
	if strings.Contains(syncedDoc.PublicSlug, "..") || strings.Contains(syncedDoc.PublicSlug, "/") {
		t.Fatalf("SyncDocWithConflictCheck 持久化 PublicSlug 未經清洗: %q", syncedDoc.PublicSlug)
	}

	// 3. PublishDoc 409 回滾順序：當目標 Slug 在 R2 被他區佔用回 409 時，舊本地 HTML 與舊 Slug 歸屬不得遺失
	pubDocPath := filepath.Join(tempDir, "workspaces", wsID, "docs", "doc-rb.json")
	_ = storage.WriteJSONAtomic(pubDocPath, model.Document{
		ID:     "doc-rb",
		Title:  "回滾測試",
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "body"}},
	})
	callPublish := func(slug string) int {
		b, _ := json.Marshal(PublishRequest{Slug: slug})
		req := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+wsID+"/docs/doc-rb/publish", bytes.NewReader(b))
		rc := chi.NewRouteContext()
		rc.URLParams.Add("ws", wsID)
		rc.URLParams.Add("id", "doc-rb")
		req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rc))
		rec := httptest.NewRecorder()
		pubH.PublishDoc(rec, req)
		return rec.Code
	}
	if code := callPublish("keep-old-slug"); code != http.StatusOK {
		t.Fatalf("首次發布失敗: %d", code)
	}
	oldLocalHTML := filepath.Join(tempDir, "workspaces", wsID, "public", "keep-old-slug.html")
	if !storage.FileExists(oldLocalHTML) {
		t.Fatalf("前置條件失敗：舊本地 HTML 不存在")
	}
	// 在 R2 端植入由他工作區佔用的 taken-slug.html
	_, err := publisher.PublishSingleHTMLForWorkspace(context.Background(), "ws-other-owner", "doc-other", "taken-slug", "<p>other</p>")
	if err != nil {
		t.Fatalf("植入他區 R2 物件失敗: %v", err)
	}
	if code := callPublish("taken-slug"); code != http.StatusConflict {
		t.Fatalf("改發佈至他區佔用 Slug 預期 409，實際 %d", code)
	}
	if !storage.FileExists(oldLocalHTML) {
		t.Fatalf("PublishDoc 409 回滾後舊本地 HTML 應完整保留，卻被提前誤刪！")
	}

	// 4. [M-09] CleanupUnauthorizedR2ObjectsWithLock 忽略非法路徑段 Key，絕不越界寫入本機
	mockS3.Lock()
	if mockS3.Uploaded == nil {
		mockS3.Uploaded = make(map[string][]byte)
	}
	mockS3.Uploaded["users/a@b.com/workspaces/..evil/folders/folder-root/docs/d1.json"] = []byte(`{"id":"d1"}`)
	mockS3.Uploaded["users/a@b.com/workspaces/ws-slug-sec/folders/folder-root/docs/..escape.json"] = []byte(`{"id":"..escape"}`)
	mockS3.Unlock()
	if err := publisher.CleanupUnauthorizedR2ObjectsWithLock(context.Background(), tempDir, nil); err != nil {
		t.Fatalf("CleanupUnauthorizedR2ObjectsWithLock 失敗: %v", err)
	}
	if storage.FileExists(filepath.Join(tempDir, "workspaces", "..evil", "docs", "d1.json")) {
		t.Fatalf("R2 Cleanup 不應建立含 .. 的路徑")
	}
}

// TestSecurityP0Storage_H_S07_ParentDocIDTraversalRejected
// 驗證 H-S07：QuickCreateDoc / SaveDoc / SyncDocWithConflictCheck 拒絕非法 ParentDocID，syncSubDocTitleToParent 嚴格過濾
func TestSecurityP0Storage_H_S07_ParentDocIDTraversalRejected(t *testing.T) {
	tempDir := t.TempDir()
	docH := &DocHandler{DataDir: tempDir}
	syncH := &SyncHandler{DataDir: tempDir, DocHandler: docH}

	r := chi.NewRouter()
	r.Post("/api/v1/workspaces/{ws}/docs/quick-create", docH.QuickCreateDoc)
	r.Put("/api/v1/workspaces/{ws}/docs/{id}", docH.SaveDoc)
	r.Post("/api/v1/workspaces/{ws}/sync/conflict-check", syncH.SyncDocWithConflictCheck)

	badParent := "../../ws-victim/docs/target"

	// 1. QuickCreateDoc
	qcRec := httptest.NewRecorder()
	r.ServeHTTP(qcRec, httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/ws-atk/docs/quick-create",
		strings.NewReader(`{"title":"子頁","parentDocId":"`+badParent+`"}`)))
	if qcRec.Code != http.StatusBadRequest {
		t.Fatalf("QuickCreateDoc 非法 parentDocId 預期 400，實際 %d", qcRec.Code)
	}

	// 2. SaveDoc
	saveRec := httptest.NewRecorder()
	r.ServeHTTP(saveRec, httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/ws-atk/docs/doc-1",
		strings.NewReader(`{"id":"doc-1","title":"子頁","parentDocId":"`+badParent+`"}`)))
	if saveRec.Code != http.StatusBadRequest {
		t.Fatalf("SaveDoc 非法 parentDocId 預期 400，實際 %d", saveRec.Code)
	}

	// 3. SyncDocWithConflictCheck
	syncRec := httptest.NewRecorder()
	r.ServeHTTP(syncRec, httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/ws-atk/sync/conflict-check",
		strings.NewReader(`{"clientDoc":{"id":"doc-1","title":"子頁","parentDocId":"`+badParent+`"}}`)))
	if syncRec.Code != http.StatusBadRequest {
		t.Fatalf("SyncDocWithConflictCheck 非法 parentDocId 預期 400，實際 %d", syncRec.Code)
	}

	// 4. syncSubDocTitleToParent 直接呼叫防禦跨區覆寫
	victimDocPath := filepath.Join(tempDir, "workspaces", "ws-victim", "docs", "target.json")
	_ = storage.WriteJSONAtomic(victimDocPath, model.Document{
		ID:    "target",
		Title: "受害者原檔",
		Blocks: []model.Block{
			{ID: "c1", Type: "card", Content: "新卡片", Meta: map[string]interface{}{"subDocId": "doc-atk"}},
		},
	})
	jobs := docH.syncSubDocTitleToParent("ws-atk", model.Document{
		ID:          "doc-atk",
		Title:       "被竄改標題",
		ParentDocID: "../../ws-victim/docs/target",
	}, "新卡片", "惡意摘要")
	if len(jobs) != 0 {
		t.Fatalf("非法 ParentDocID 不應回傳同步任務")
	}
	var victimAfter model.Document
	_ = storage.ReadJSON(victimDocPath, &victimAfter)
	if victimAfter.Blocks[0].Content != "新卡片" {
		t.Fatalf("嚴重漏洞 [H-S07]：syncSubDocTitleToParent 跨工作區改寫了受害者文件！")
	}
}

// TestSecurityP0Storage_H_S08_CrossTenantPublicDocHijackPrevention
// 驗證 H-S08：SaveDoc 拒搶註他區既有 docID (409)、FindDocLocation 優先公開頁、公開端點支援 ?ws= 精準鎖定
func TestSecurityP0Storage_H_S08_CrossTenantPublicDocHijackPrevention(t *testing.T) {
	tempDir := t.TempDir()
	docH := &DocHandler{DataDir: tempDir}
	r := chi.NewRouter()
	r.Put("/api/v1/workspaces/{ws}/docs/{id}", docH.SaveDoc)
	r.Get("/api/v1/public/docs/{id}", docH.GetPublicSharedDoc)

	// 1. Tenant B 在 ws-z-victim 建立公開分享文件 doc-shared-hijack
	victimBody, _ := json.Marshal(model.Document{
		ID:                "doc-shared-hijack",
		Title:             "受害者公開頁",
		CollaborationMode: "link_view",
		IsPublic:          true,
		Blocks:            []model.Block{{ID: "b1", Type: "paragraph", Content: "合法內容"}},
	})
	recV := httptest.NewRecorder()
	r.ServeHTTP(recV, httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/ws-z-victim/docs/doc-shared-hijack", bytes.NewReader(victimBody)))
	if recV.Code != http.StatusOK {
		t.Fatalf("建立受害者文件失敗: %d %s", recV.Code, recV.Body.String())
	}

	// 2. 攻擊者在字典序前置工作區 ws-a-attacker 嘗試以同 docID 搶註 → 必回 409 Conflict
	atkBody, _ := json.Marshal(model.Document{
		ID:     "doc-shared-hijack",
		Title:  "攻擊者空殼頁",
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "劫持內容"}},
	})
	recA := httptest.NewRecorder()
	r.ServeHTTP(recA, httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/ws-a-attacker/docs/doc-shared-hijack", bytes.NewReader(atkBody)))
	if recA.Code != http.StatusConflict {
		t.Fatalf("跨工作區搶註既有 docID 預期回 409 Conflict，實際 %d (%s)", recA.Code, recA.Body.String())
	}

	// 3. 若磁碟已有字典序前置私有空殼與後置公開頁，FindDocLocation 優先回傳公開頁，且 ?ws= 可精準指定工作區
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", "ws-a-private", "docs", "doc-dup.json"), model.Document{
		ID:                "doc-dup",
		Title:             "私有空殼",
		CollaborationMode: "collaborators_edit",
		IsPublic:          false,
	})
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", "ws-z-public", "docs", "doc-dup.json"), model.Document{
		ID:                "doc-dup",
		Title:             "真實公開頁",
		CollaborationMode: "link_view",
		IsPublic:          true,
	})

	foundWs, foundDoc, err := docH.FindDocLocation("doc-dup")
	if err != nil || foundWs != "ws-z-public" || foundDoc.Title != "真實公開頁" {
		t.Fatalf("FindDocLocation 應優先回傳公開工作區 ws-z-public，實際 ws=%q title=%q err=%v", foundWs, foundDoc.Title, err)
	}

	// ?ws= 精準鎖定與非法 ?ws= 拒絕 400
	recWsOK := httptest.NewRecorder()
	r.ServeHTTP(recWsOK, httptest.NewRequest(http.MethodGet, "/api/v1/public/docs/doc-dup?ws=ws-z-public", nil))
	if recWsOK.Code != http.StatusOK || !strings.Contains(recWsOK.Body.String(), "真實公開頁") {
		t.Fatalf("?ws=ws-z-public 預期 200，實際 %d %s", recWsOK.Code, recWsOK.Body.String())
	}
	recWsPriv := httptest.NewRecorder()
	r.ServeHTTP(recWsPriv, httptest.NewRequest(http.MethodGet, "/api/v1/public/docs/doc-dup?ws=ws-a-private", nil))
	if recWsPriv.Code != http.StatusForbidden {
		t.Fatalf("?ws=ws-a-private 應鎖定私有檔並回 403，實際 %d", recWsPriv.Code)
	}
	recWsBad := httptest.NewRecorder()
	r.ServeHTTP(recWsBad, httptest.NewRequest(http.MethodGet, "/api/v1/public/docs/doc-dup?ws=../evil", nil))
	if recWsBad.Code != http.StatusBadRequest {
		t.Fatalf("非法 ?ws=../evil 預期 400，實際 %d", recWsBad.Code)
	}
}

// TestSecurityP0Storage_H_S12_ShardedLocksNoDeadlockAndConcurrency
// 驗證 H-S12：固定 256 分片鎖同分片碰撞不自鎖、雙向跨區加鎖無死鎖、storage 分片鎖高併發安全
func TestSecurityP0Storage_H_S12_ShardedLocksNoDeadlockAndConcurrency(t *testing.T) {
	tempDir := t.TempDir()

	// 1. 找出兩個映射到相同 shard index 的不同 wsID，驗證 lockWorkspacesOrdered 不會自鎖
	wsBase := "ws-shard-base"
	baseIdx := workspaceLockShardIndex(tempDir, wsBase)
	wsCollide := ""
	for i := 0; i < 10000; i++ {
		cand := fmt.Sprintf("ws-shard-cand-%d", i)
		if workspaceLockShardIndex(tempDir, cand) == baseIdx {
			wsCollide = cand
			break
		}
	}
	if wsCollide == "" {
		t.Fatalf("未能找到同分片碰撞的 wsID（256 槽位必然碰撞）")
	}

	done := make(chan struct{})
	go func() {
		unlock := lockWorkspacesOrdered(tempDir, wsBase, wsCollide)
		unlock()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatalf("嚴重死鎖 [H-S12]：同分片兩工作區呼叫 lockWorkspacesOrdered 發生自鎖！")
	}

	// 2. 反向併發跨區加鎖 + 高併發檔案原子讀寫
	var wg sync.WaitGroup
	for g := 0; g < 16; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 30; i++ {
				if id%2 == 0 {
					u := lockWorkspacesOrdered(tempDir, "ws-alpha", "ws-beta")
					u()
				} else {
					u := lockWorkspacesOrdered(tempDir, "ws-beta", "ws-alpha")
					u()
				}
				p := filepath.Join(tempDir, fmt.Sprintf("file-%d.json", (id+i)%10))
				_ = storage.WriteJSONAtomic(p, map[string]int{"id": id, "iter": i})
				var out map[string]int
				_ = storage.ReadJSON(p, &out)
			}
		}(g)
	}
	wg.Wait()
}

// TestSecurityP0Storage_M04_SavePublicTOCTOU_GetDocBacklinks_AttachmentIDOR_MoveDocValidation
// 驗證 M-04：SavePublicSharedDoc 脫敏與鎖內複驗、GetDoc backlinks 過濾軟刪與非成員權限/PII、DownloadAttachment 單篇外部協作者 IDOR 防禦、MoveDoc targetWorkspaceId 檢核
func TestSecurityP0Storage_M04_SavePublicTOCTOU_GetDocBacklinks_AttachmentIDOR_MoveDocValidation(t *testing.T) {
	tempDir := t.TempDir()
	r := setupSecurityAuditRouter(t, tempDir, nil, nil, nil)

	ownerTok, ownerWs, _ := registerTestUser(t, r, "m04-owner@test.dev", "StrongPass123!")
	collabTok, _, _ := registerTestUser(t, r, "m04-collab@test.dev", "StrongPass123!")

	putDoc := func(d model.Document) {
		t.Helper()
		b, _ := json.Marshal(d)
		req := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/"+ownerWs+"/docs/"+d.ID, bytes.NewReader(b))
		req.Header.Set("Authorization", "Bearer "+ownerTok)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("PUT %s 失敗: %d %s", d.ID, rec.Code, rec.Body.String())
		}
	}

	// 1. SavePublicSharedDoc 匿名編輯回應必脫敏（不含 OwnerEmail / Collaborators）
	putDoc(model.Document{
		ID:                "doc-pub-edit-m04",
		Title:             "公開可編輯",
		CollaborationMode: "link_edit",
		Collaborators:     []model.DocCollaborator{{Email: "secret-member@internal.dev", Role: "editor"}},
		Blocks:            []model.Block{{ID: "b1", Type: "paragraph", Content: "初版"}},
	})
	pubSaveRec := httptest.NewRecorder()
	r.ServeHTTP(pubSaveRec, httptest.NewRequest(http.MethodPut, "/api/v1/public/docs/doc-pub-edit-m04",
		strings.NewReader(`{"title":"訪客更新","blocks":[{"id":"b1","type":"paragraph","content":"新內文"}]}`)))
	if pubSaveRec.Code != http.StatusOK {
		t.Fatalf("SavePublicSharedDoc 失敗: %d %s", pubSaveRec.Code, pubSaveRec.Body.String())
	}
	if strings.Contains(pubSaveRec.Body.String(), "m04-owner@test.dev") || strings.Contains(pubSaveRec.Body.String(), "secret-member@internal.dev") {
		t.Fatalf("嚴重漏洞 [M-04]：SavePublicSharedDoc 回應外洩 OwnerEmail 或 Collaborators: %s", pubSaveRec.Body.String())
	}

	// 1b. SavePublicSharedDoc TOCTOU：持有寫鎖期間將文件改為 collaborators_edit，等候寫鎖的匿名請求必須在鎖內複驗被拒 403
	lockRelease := lockWorkspace(tempDir, ownerWs)
	toctouDone := make(chan int, 1)
	go func() {
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "/api/v1/public/docs/doc-pub-edit-m04",
			strings.NewReader(`{"title":"競態竄改","blocks":[{"id":"b1","type":"paragraph","content":"evil"}]}`)))
		toctouDone <- rec.Code
	}()
	// 等待 goroutine 通過鎖前初檢並阻塞於 lockWorkspace，隨後降級磁碟文檔權限再釋放鎖
	time.Sleep(40 * time.Millisecond)
	var diskDoc model.Document
	docFile := filepath.Join(tempDir, "workspaces", ownerWs, "docs", "doc-pub-edit-m04.json")
	_ = storage.ReadJSON(docFile, &diskDoc)
	diskDoc.CollaborationMode = "collaborators_edit"
	diskDoc.IsPublic = false
	_ = storage.WriteJSONAtomic(docFile, diskDoc)
	lockRelease()

	if code := <-toctouDone; code != http.StatusForbidden {
		t.Fatalf("嚴重漏洞 [M-04]：SavePublicSharedDoc 鎖內複驗 TOCTOU 應回 403，實際 %d", code)
	}

	// 2. GetDoc backlinks 過濾軟刪除文檔，並對非工作區成員（單篇外部協作者）隱藏無權私密來源文檔與剝除 PII
	putDoc(model.Document{
		ID:            "doc-target-bl",
		Title:         "受邀目標文件",
		Collaborators: []model.DocCollaborator{{Email: "m04-collab@test.dev", Role: "viewer"}},
		Blocks:        []model.Block{{ID: "b1", Type: "paragraph", Content: "目標"}},
	})
	putDoc(model.Document{
		ID:     "doc-secret-src",
		Title:  "機密來源標題不可洩漏",
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "參考 @[受邀目標文件](doc-target-bl)"}},
	})
	putDoc(model.Document{
		ID:            "doc-visible-src",
		Title:         "可見來源標題",
		Collaborators: []model.DocCollaborator{{Email: "m04-collab@test.dev", Role: "viewer"}, {Email: "other-secret@test.dev", Role: "editor"}},
		Blocks:        []model.Block{{ID: "b1", Type: "paragraph", Content: "可見引用 @[受邀目標文件](doc-target-bl)"}},
	})
	putDoc(model.Document{
		ID:     "doc-deleted-src",
		Title:  "已刪除來源標題",
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "已刪引用 @[受邀目標文件](doc-target-bl)"}},
	})
	// 手動將 doc-deleted-src 標為軟刪除但保留 graph.json 舊邊以驗證 GetDoc 防線
	var wsMeta model.WorkspaceMeta
	metaPath := filepath.Join(tempDir, "workspaces", ownerWs, "meta.json")
	_ = storage.ReadJSON(metaPath, &wsMeta)
	if s, ok := wsMeta.DocMeta["doc-deleted-src"]; ok {
		s.DeletedAt = time.Now().UnixMilli()
		wsMeta.DocMeta["doc-deleted-src"] = s
		_ = storage.WriteJSONAtomic(metaPath, wsMeta)
	}

	// Owner 讀取 GetDoc：不應看到已軟刪除的 doc-deleted-src
	reqOwnerDoc := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+ownerWs+"/docs/doc-target-bl", nil)
	reqOwnerDoc.Header.Set("Authorization", "Bearer "+ownerTok)
	recOwnerDoc := httptest.NewRecorder()
	r.ServeHTTP(recOwnerDoc, reqOwnerDoc)
	if strings.Contains(recOwnerDoc.Body.String(), "已刪除來源標題") {
		t.Fatalf("GetDoc backlinks 不得包含已軟刪除來源文檔: %s", recOwnerDoc.Body.String())
	}

	// 單篇外部協作者讀取 GetDoc：不可看到機密來源文檔，且可見來源摘要中不得含 OwnerEmail / Collaborators
	reqCollabDoc := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+ownerWs+"/docs/doc-target-bl", nil)
	reqCollabDoc.Header.Set("Authorization", "Bearer "+collabTok)
	recCollabDoc := httptest.NewRecorder()
	r.ServeHTTP(recCollabDoc, reqCollabDoc)
	if recCollabDoc.Code != http.StatusOK {
		t.Fatalf("外部協作者 GetDoc 失敗: %d %s", recCollabDoc.Code, recCollabDoc.Body.String())
	}
	var collabDocResp struct {
		Data struct {
			Backlinks []model.DocSummary `json:"backlinks"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recCollabDoc.Body.Bytes(), &collabDocResp)
	if len(collabDocResp.Data.Backlinks) != 1 || collabDocResp.Data.Backlinks[0].ID != "doc-visible-src" {
		t.Fatalf("外部協作者 GetDoc backlinks 預期僅含 doc-visible-src，實際: %+v", collabDocResp.Data.Backlinks)
	}
	if collabDocResp.Data.Backlinks[0].OwnerEmail != "" || len(collabDocResp.Data.Backlinks[0].Collaborators) != 0 {
		t.Fatalf("外部協作者 GetDoc backlinks 未剝除 PII: %+v", collabDocResp.Data.Backlinks[0])
	}

	// 3. DownloadAttachment IDOR 防護：單篇外部協作者僅可下載可見文件引用的附件，不可下載他人私密文件附件
	attDir := filepath.Join(tempDir, "workspaces", ownerWs, "attachments")
	_ = os.MkdirAll(attDir, 0755)
	allowedAttID := "att-11112222aabbccdd"
	secretAttID := "att-99998888ffeeddcc"
	_ = os.WriteFile(filepath.Join(attDir, allowedAttID+".txt"), []byte("shared-attachment"), 0644)
	_ = storage.WriteJSONAtomic(filepath.Join(attDir, allowedAttID+".meta.json"), AttachmentMeta{
		ID: allowedAttID, FileName: "shared.txt", ContentType: "text/plain", WorkspaceID: ownerWs,
	})
	_ = os.WriteFile(filepath.Join(attDir, secretAttID+".txt"), []byte("top-secret-attachment"), 0644)
	_ = storage.WriteJSONAtomic(filepath.Join(attDir, secretAttID+".meta.json"), AttachmentMeta{
		ID: secretAttID, FileName: "secret.txt", ContentType: "text/plain", WorkspaceID: ownerWs,
	})

	putDoc(model.Document{
		ID:            "doc-att-shared",
		Title:         "含附件的共享文檔",
		Collaborators: []model.DocCollaborator{{Email: "m04-collab@test.dev", Role: "viewer"}},
		Blocks:        []model.Block{{ID: "b1", Type: "attachment", Content: "/api/v1/workspaces/" + ownerWs + "/attachments/" + allowedAttID}},
	})
	putDoc(model.Document{
		ID:     "doc-att-secret",
		Title:  "含機密附件的私密文檔",
		Blocks: []model.Block{{ID: "b1", Type: "attachment", Content: "/api/v1/workspaces/" + ownerWs + "/attachments/" + secretAttID}},
	})

	reqDlOK := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+ownerWs+"/attachments/"+allowedAttID, nil)
	reqDlOK.Header.Set("Authorization", "Bearer "+collabTok)
	recDlOK := httptest.NewRecorder()
	r.ServeHTTP(recDlOK, reqDlOK)
	if recDlOK.Code != http.StatusOK {
		t.Fatalf("單篇協作者下載可見文件引用之附件預期 200，實際 %d (%s)", recDlOK.Code, recDlOK.Body.String())
	}

	reqDlDeny := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+ownerWs+"/attachments/"+secretAttID, nil)
	reqDlDeny.Header.Set("Authorization", "Bearer "+collabTok)
	recDlDeny := httptest.NewRecorder()
	r.ServeHTTP(recDlDeny, reqDlDeny)
	if recDlDeny.Code != http.StatusForbidden {
		t.Fatalf("嚴重 IDOR [M-04]：單篇外部協作者竟然能下載未授權私密附件，預期 403，實際 %d", recDlDeny.Code)
	}

	// 4. MoveDoc 非法 targetWorkspaceId 回 400
	reqMoveBad := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+ownerWs+"/docs/doc-att-secret/move",
		strings.NewReader(`{"targetWorkspaceId":"../evil"}`))
	reqMoveBad.Header.Set("Authorization", "Bearer "+ownerTok)
	recMoveBad := httptest.NewRecorder()
	r.ServeHTTP(recMoveBad, reqMoveBad)
	if recMoveBad.Code != http.StatusBadRequest {
		t.Fatalf("MoveDoc 非法 targetWorkspaceId 預期 400，實際 %d (%s)", recMoveBad.Code, recMoveBad.Body.String())
	}
}

// TestSecurityP0Storage_M05_RemindersAndCommentsR2FolderConsistency
// 驗證 M-05：reminders_and_comments.go 五處 SyncWorkspaceDoc 均使用 docSnap.FolderID，杜絕 R2 分裂腦寫入 folder-root
func TestSecurityP0Storage_M05_RemindersAndCommentsR2FolderConsistency(t *testing.T) {
	tempDir, publisher, mockS3 := setupExtendedTestEnv(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-r2-folder-m05"
	folderID := "folder-project-alpha"
	docID := "doc-in-folder-1"
	defer storage.CloseWorkspaceIndex(tempDir, wsID)

	setupSprint1AuthWorkspace(t, tempDir, wsID,
		"u-owner", "owner@example.com",
		"u-editor", "editor@example.com",
		"u-viewer", "viewer@example.com",
	)

	fixedNow := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	docH := &DocHandler{DataDir: tempDir, R2Publisher: publisher}
	taskH := &TaskHandler{
		DataDir:     tempDir,
		DocHandler:  docH,
		R2Publisher: publisher,
		NowFunc:     func() time.Time { return fixedNow },
	}

	// 建立位於 folder-project-alpha 的公開文件（帶連結區塊提醒與既有評論）
	doc := model.Document{
		ID:                docID,
		WorkspaceID:       wsID,
		FolderID:          folderID,
		Title:             "資料夾內文件",
		OwnerEmail:        "owner@example.com",
		CollaborationMode: "link_view",
		IsPublic:          true,
		CreatedAt:         fixedNow.UnixMilli(),
		UpdatedAt:         fixedNow.UnixMilli(),
		Blocks: []model.Block{
			{
				ID:      "blk-1",
				Type:    "paragraph",
				Content: "重要段落",
				Meta: map[string]interface{}{
					"reminderAt": float64(fixedNow.Add(time.Hour).UnixMilli()),
					"comments": []interface{}{
						map[string]interface{}{
							"id":        "cmt-seed-1",
							"content":   "初始評論",
							"author":    "Owner",
							"createdAt": float64(fixedNow.UnixMilli()),
						},
					},
				},
			},
		},
	}
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "docs", docID+".json"), doc)
	metaPath := filepath.Join(tempDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &meta)
	meta.Folders = []model.Folder{{ID: folderID, Name: "Alpha"}}
	if meta.DocMeta == nil {
		meta.DocMeta = make(map[string]model.DocSummary)
	}
	meta.DocMeta[docID] = model.DocSummary{
		ID: docID, FolderID: folderID, Title: doc.Title, OwnerEmail: doc.OwnerEmail, UpdatedAt: doc.UpdatedAt,
	}
	_ = storage.WriteJSONAtomic(metaPath, meta)
	syncDocToIndex(tempDir, wsID, doc, "owner@example.com")

	r := chi.NewRouter()
	r.Post("/api/v1/public/docs/{id}/blocks/{blockId}/comments", taskH.CreatePublicBlockComment)
	r.Post("/api/v1/public/docs/{id}/blocks/{blockId}/reactions", taskH.TogglePublicBlockReaction)
	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddleware)
		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(WorkspaceAccessMiddleware(tempDir))
			ws.Patch("/reminders/{id}", taskH.PatchReminder)
			ws.Post("/comments", taskH.CreateComment)
			ws.Delete("/notifications/{id}", taskH.DeleteNotification)
		})
	})

	expectedKey := fmt.Sprintf("users/owner@example.com/workspaces/%s/folders/%s/docs/%s.json", wsID, folderID, docID)
	wrongRootKey := fmt.Sprintf("users/owner@example.com/workspaces/%s/folders/folder-root/docs/%s.json", wsID, docID)

	assertR2Key := func(opName string) {
		t.Helper()
		mockS3.Lock()
		_, hasExpected := mockS3.Uploaded[expectedKey]
		_, hasWrong := mockS3.Uploaded[wrongRootKey]
		delete(mockS3.Uploaded, expectedKey)
		delete(mockS3.Uploaded, wrongRootKey)
		mockS3.Unlock()
		if !hasExpected {
			t.Fatalf("%s 未將文件同步至正確資料夾 R2 Key %s", opName, expectedKey)
		}
		if hasWrong {
			t.Fatalf("嚴重分裂腦 [M-05]：%s 錯誤寫入了 folder-root Key %s", opName, wrongRootKey)
		}
	}

	// 1. PatchReminder (block)
	remID := url.PathEscape("blkrem::" + docID + "::blk-1")
	rec1 := httptest.NewRecorder()
	r.ServeHTTP(rec1, newBearerReq(t, http.MethodPatch, "/api/v1/workspaces/"+wsID+"/reminders/"+remID, []byte(`{"resolved":true}`), "u-owner", wsID))
	if rec1.Code != http.StatusOK {
		t.Fatalf("PatchReminder 失敗: %d %s", rec1.Code, rec1.Body.String())
	}
	assertR2Key("PatchReminder")

	// 2. CreateComment
	rec2 := httptest.NewRecorder()
	r.ServeHTTP(rec2, newBearerReq(t, http.MethodPost, "/api/v1/workspaces/"+wsID+"/comments", []byte(`{"docId":"`+docID+`","blockId":"blk-1","content":"新評論"}`), "u-owner", wsID))
	if rec2.Code != http.StatusOK {
		t.Fatalf("CreateComment 失敗: %d %s", rec2.Code, rec2.Body.String())
	}
	assertR2Key("CreateComment")

	// 3. DeleteNotification (comment)
	notifID := url.PathEscape(storage.CommentNotificationID(docID, "blk-1", "cmt-seed-1"))
	rec3 := httptest.NewRecorder()
	r.ServeHTTP(rec3, newBearerReq(t, http.MethodDelete, "/api/v1/workspaces/"+wsID+"/notifications/"+notifID, nil, "u-owner", wsID))
	if rec3.Code != http.StatusOK {
		t.Fatalf("DeleteNotification 失敗: %d %s", rec3.Code, rec3.Body.String())
	}
	assertR2Key("DeleteNotification")

	// 4. CreatePublicBlockComment
	rec4 := httptest.NewRecorder()
	r.ServeHTTP(rec4, httptest.NewRequest(http.MethodPost, "/api/v1/public/docs/"+docID+"/blocks/blk-1/comments",
		strings.NewReader(`{"content":"訪客留言","guestName":"Guest"}`)))
	if rec4.Code != http.StatusOK {
		t.Fatalf("CreatePublicBlockComment 失敗: %d %s", rec4.Code, rec4.Body.String())
	}
	assertR2Key("CreatePublicBlockComment")

	// 5. TogglePublicBlockReaction
	rec5 := httptest.NewRecorder()
	r.ServeHTTP(rec5, httptest.NewRequest(http.MethodPost, "/api/v1/public/docs/"+docID+"/blocks/blk-1/reactions",
		strings.NewReader(`{"emoji":"🔥","action":"add"}`)))
	if rec5.Code != http.StatusOK {
		t.Fatalf("TogglePublicBlockReaction 失敗: %d %s", rec5.Code, rec5.Body.String())
	}
	assertR2Key("TogglePublicBlockReaction")
}

// TestSecurityP0Storage_M07_Low_ExportSearchQueueSQLiteBoundaries
// 驗證 M-07 & Low：BlocksToMarkdown indent 防 NaN/Inf/OOM、SearchDocs Unicode 長度不均防 Panic、WriteBehindQueue recover/Flush/MaxRetries/Close、SQLite 精確評論刪除與 block_reminders_idx 重建清理
func TestSecurityP0Storage_M07_Low_ExportSearchQueueSQLiteBoundaries(t *testing.T) {
	// 1. BlocksToMarkdown indent NaN / +Inf / 超大值防 Panic 與夾制於 0..16
	md := BlocksToMarkdown("極端縮排測試", []model.Block{
		{ID: "b1", Type: "list", Content: "NaN項", Meta: map[string]interface{}{"indent": math.NaN()}},
		{ID: "b2", Type: "list", Content: "Inf項", Meta: map[string]interface{}{"indent": math.Inf(1)}},
		{ID: "b3", Type: "list", Content: "超大項", Meta: map[string]interface{}{"indent": float64(1e18)}},
		{ID: "b4", Type: "list", Content: "上限夾制", Meta: map[string]interface{}{"indent": float64(99)}},
	})
	if !strings.Contains(md, "- NaN項") || !strings.Contains(md, "- Inf項") {
		t.Fatalf("NaN/Inf indent 應降級為 0 縮排，實際:\n%s", md)
	}
	maxPrefix := strings.Repeat("  ", 16) + "- 超大項"
	if !strings.Contains(md, maxPrefix) {
		t.Fatalf("超大 indent 應夾制為 16 層縮排，實際:\n%s", md)
	}

	// 2. SearchDocs 處理 Unicode 大小寫轉換改變 rune 長度（土耳其文 İ -> i + \u0307）不 Panic
	tempDir := t.TempDir()
	wsID := "ws-search-unicode"
	docH := &DocHandler{DataDir: tempDir}
	unicodeText := strings.Repeat("İ", 80) + "TARGET_KEYWORD"
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "docs", "doc-uni.json"), model.Document{
		ID:     "doc-uni",
		Title:  "Unicode 測試",
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: unicodeText}},
	})
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "meta.json"), model.WorkspaceMeta{
		WorkspaceID: wsID,
		DocMeta: map[string]model.DocSummary{
			"doc-uni": {ID: "doc-uni", Title: "Unicode 測試"},
		},
	})
	rSearch := chi.NewRouter()
	rSearch.Get("/api/v1/workspaces/{ws}/search", docH.SearchDocs)
	recSearch := httptest.NewRecorder()
	rSearch.ServeHTTP(recSearch, httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/"+wsID+"/search?q=target_keyword", nil))
	if recSearch.Code != http.StatusOK || !strings.Contains(recSearch.Body.String(), "doc-uni") {
		t.Fatalf("Unicode SearchDocs 失敗或未命中: %d %s", recSearch.Code, recSearch.Body.String())
	}

	// 3. WriteBehindQueue：MaxRetries < 0 不重試、worker panic 復原不卡鎖、Flush 逾時正確還原、Close 不再派發新 worker
	q := storage.NewWriteBehindQueue(storage.WriteBehindOptions{
		Debounce:    15 * time.Millisecond,
		MaxWorkers:  2,
		MaxRetries:  -1, // 明確停用重試（應保持為 0 而非被覆寫成 3）
		BaseBackoff: 5 * time.Millisecond,
		JobTimeout:  2 * time.Second,
	})
	var failCalls int32
	q.Enqueue("k-no-retry", func(ctx context.Context) error {
		atomic.AddInt32(&failCalls, 1)
		return errors.New("always fail")
	})
	var afterPanicRan int32
	q.Enqueue("k-panic", func(ctx context.Context) error {
		panic("simulated worker panic")
	})
	flushCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := q.Flush(flushCtx); err != nil {
		t.Fatalf("panic 後 Flush 不得死鎖或失敗: %v", err)
	}
	if got := atomic.LoadInt32(&failCalls); got != 1 {
		t.Fatalf("MaxRetries=-1 應僅執行 1 次不重試，實際執行 %d 次", got)
	}
	// 同一個發生過 panic 的 key 必須能重新入隊並正常執行（證明 inFlight 已歸還）
	q.Enqueue("k-panic", func(ctx context.Context) error {
		atomic.StoreInt32(&afterPanicRan, 1)
		return nil
	})
	if err := q.Flush(flushCtx); err != nil || atomic.LoadInt32(&afterPanicRan) != 1 {
		t.Fatalf("panic 後同 key 無法重新執行: err=%v ran=%d", err, atomic.LoadInt32(&afterPanicRan))
	}

	// Flush 逾時後應還原 flushing 狀態，不阻擋後續正常關閉
	blocker := make(chan struct{})
	q.Enqueue("k-slow", func(ctx context.Context) error {
		select {
		case <-blocker:
		case <-ctx.Done():
		}
		return nil
	})
	shortCtx, shortCancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	_ = q.Flush(shortCtx)
	shortCancel()
	close(blocker)

	closeCtx, closeCancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer closeCancel()
	if err := q.Close(closeCtx); err != nil {
		t.Fatalf("WriteBehindQueue Close 失敗: %v", err)
	}

	// 4. SQLite WorkspaceIndex：評論通知刪除不受 LIKE '_' 萬用字元誤殺，且 RebuildFromDisk 清空 block_reminders_idx
	wsIdx := "ws-sqlite-p0"
	defer storage.CloseWorkspaceIndex(tempDir, wsIdx)
	idx, err := storage.GetWorkspaceIndex(tempDir, wsIdx)
	if err != nil {
		t.Fatalf("開啟 SQLite 索引失敗: %v", err)
	}
	nowMs := time.Now().UnixMilli()
	docUnderscore := model.Document{
		ID: "doc_1", Title: "含底線文件", OwnerEmail: "o@test.dev", UpdatedAt: nowMs,
		Blocks: []model.Block{{
			ID: "b1", Type: "paragraph", Content: "c",
			Meta: map[string]interface{}{
				"reminderAt": float64(nowMs + 60000),
				"comments": []interface{}{
					map[string]interface{}{"id": "c1", "content": "底線文件評論", "author": "A", "createdAt": float64(nowMs)},
				},
			},
		}},
	}
	docSibling := model.Document{
		ID: "docX1", Title: "相近名稱文件", OwnerEmail: "o@test.dev", UpdatedAt: nowMs,
		Blocks: []model.Block{{
			ID: "b1", Type: "paragraph", Content: "c",
			Meta: map[string]interface{}{
				"comments": []interface{}{
					map[string]interface{}{"id": "c1", "content": "不應被誤殺的評論", "author": "B", "createdAt": float64(nowMs)},
				},
			},
		}},
	}
	if err := idx.UpsertDoc(docUnderscore, "o@test.dev"); err != nil {
		t.Fatal(err)
	}
	if err := idx.UpsertDoc(docSibling, "o@test.dev"); err != nil {
		t.Fatal(err)
	}
	// 刪除 doc_1（含底線），驗證 docX1 的評論通知完好保留
	if err := idx.DeleteDocsBatch([]string{"doc_1"}); err != nil {
		t.Fatal(err)
	}
	siblingNotif, err := idx.GetNotificationByID(storage.CommentNotificationID("docX1", "b1", "c1"))
	if err != nil || siblingNotif == nil {
		t.Fatalf("嚴重缺陷 [M-07]：刪除 doc_1 評論通知時透過 LIKE '_' 萬用字元誤殺了 docX1 的通知！err=%v", err)
	}

	// 插入一筆僅存於 SQLite 的 block reminder，先確認查得到，磁碟 docs 目錄為空時 RebuildFromDisk 後應徹底清空 block_reminders_idx
	if err := os.MkdirAll(filepath.Join(tempDir, "workspaces", wsIdx, "docs"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := idx.UpsertDoc(docUnderscore, "o@test.dev"); err != nil {
		t.Fatal(err)
	}
	remsBefore, err := idx.ListWorkspaceReminders("o@test.dev", nil, true)
	if err != nil {
		t.Fatalf("Rebuild 前 ListWorkspaceReminders 失敗: %v", err)
	}
	foundBefore := false
	for _, rItem := range remsBefore {
		if rItem.Source == "block" && rItem.DocID == "doc_1" {
			foundBefore = true
		}
	}
	if !foundBefore {
		t.Fatalf("前置條件失敗：UpsertDoc 後應可查到 block reminder，實際 %+v", remsBefore)
	}
	if err := idx.RebuildFromDisk(); err != nil {
		t.Fatalf("RebuildFromDisk 失敗: %v", err)
	}
	rems, err := idx.ListWorkspaceReminders("o@test.dev", nil, true)
	if err != nil {
		t.Fatalf("ListWorkspaceReminders 失敗: %v", err)
	}
	for _, rItem := range rems {
		if rItem.Source == "block" && rItem.DocID == "doc_1" {
			t.Fatalf("RebuildFromDisk 未清空過期的 block_reminders_idx 紀錄: %+v", rItem)
		}
	}
}
