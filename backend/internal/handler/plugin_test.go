package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/model"
)

func TestPluginGetAndUpdatePlugins(t *testing.T) {
	tmpDir := t.TempDir()
	pluginHandler := &PluginHandler{DataDir: tmpDir}
	syncHandler := &SyncHandler{DataDir: tmpDir}

	r := chi.NewRouter()
	r.Get("/api/v1/workspaces/{ws}/plugins", pluginHandler.GetPlugins)
	r.Put("/api/v1/workspaces/{ws}/plugins", pluginHandler.UpdatePlugins)
	r.Put("/api/v1/workspaces/{ws}/settings", syncHandler.UpdateSettings)

	// 1. 初始取得應為空 map 與空 slice
	getReq := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/ws-test/plugins", nil)
	getRec := httptest.NewRecorder()
	r.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d: %s", getRec.Code, getRec.Body.String())
	}

	var initResp struct {
		Code int `json:"code"`
		Data struct {
			InstalledPlugins map[string]model.InstalledPluginState `json:"installedPlugins"`
			CustomPlugins    []model.CustomPluginManifest          `json:"customPlugins"`
		} `json:"data"`
	}
	if err := json.Unmarshal(getRec.Body.Bytes(), &initResp); err != nil {
		t.Fatalf("failed to decode response: %v", err)
	}
	if len(initResp.Data.InstalledPlugins) != 0 || len(initResp.Data.CustomPlugins) != 0 {
		t.Fatalf("expected empty initial plugins, got %+v", initResp.Data)
	}

	// 2. 更新安裝插件與自訂插件
	updatePayload := map[string]interface{}{
		"installedPlugins": map[string]model.InstalledPluginState{
			"word-count-reading-time": {
				PluginID:    "word-count-reading-time",
				Enabled:     true,
				Config:      map[string]interface{}{"wpm": 320, "showBlocks": true},
				InstalledAt: 1700000000000,
			},
			"template-okr-weekly": {
				PluginID:    "template-okr-weekly",
				Enabled:     true,
				InstalledAt: 1700000001000,
			},
		},
		"customPlugins": []model.CustomPluginManifest{
			{
				ID:           "custom-weekly-sync",
				Name:         "團隊週會模板",
				Version:      "1.0.0",
				Category:     "templates",
				Description:  "插入部門週會與進度追蹤區塊",
				SlashCommand: "dept-sync",
				SlashTitle:   "插入部門週會",
				TemplateBlocks: []model.CustomPluginBlockTemplate{
					{Type: "heading", Content: "部門週會重點"},
					{Type: "todo", Content: "確認本週交付進度"},
				},
				CreatedAt: 1700000002000,
			},
		},
	}
	bodyBytes, _ := json.Marshal(updatePayload)
	putReq := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/ws-test/plugins", bytes.NewReader(bodyBytes))
	putRec := httptest.NewRecorder()
	r.ServeHTTP(putRec, putReq)
	if putRec.Code != http.StatusOK {
		t.Fatalf("expected status 200 on PUT /plugins, got %d: %s", putRec.Code, putRec.Body.String())
	}

	// 3. 驗證 SyncHandler.UpdateSettings 更新 AI 設定時不會洗掉已儲存的插件狀態
	settingsPayload := map[string]interface{}{
		"name": "測試工作區",
		"settings": map[string]interface{}{
			"aiProvider": "openai",
			"aiModel":    "gpt-4o",
		},
	}
	settingsBytes, _ := json.Marshal(settingsPayload)
	settingsReq := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/ws-test/settings", bytes.NewReader(settingsBytes))
	settingsRec := httptest.NewRecorder()
	r.ServeHTTP(settingsRec, settingsReq)
	if settingsRec.Code != http.StatusOK {
		t.Fatalf("expected status 200 on PUT /settings, got %d: %s", settingsRec.Code, settingsRec.Body.String())
	}

	// 4. 再次讀取插件狀態，確認完好保留
	getReq2 := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/ws-test/plugins", nil)
	getRec2 := httptest.NewRecorder()
	r.ServeHTTP(getRec2, getReq2)
	var afterResp struct {
		Code int `json:"code"`
		Data struct {
			InstalledPlugins map[string]model.InstalledPluginState `json:"installedPlugins"`
			CustomPlugins    []model.CustomPluginManifest          `json:"customPlugins"`
		} `json:"data"`
	}
	if err := json.Unmarshal(getRec2.Body.Bytes(), &afterResp); err != nil {
		t.Fatalf("failed to decode after response: %v", err)
	}
	if len(afterResp.Data.InstalledPlugins) != 2 {
		t.Fatalf("expected 2 installed plugins preserved after settings update, got %d", len(afterResp.Data.InstalledPlugins))
	}
	if !afterResp.Data.InstalledPlugins["word-count-reading-time"].Enabled {
		t.Fatalf("expected word-count-reading-time enabled")
	}
	if len(afterResp.Data.CustomPlugins) != 1 || afterResp.Data.CustomPlugins[0].ID != "custom-weekly-sync" {
		t.Fatalf("expected custom plugin preserved, got %+v", afterResp.Data.CustomPlugins)
	}
}

func TestPluginWebhookSSRFProtectionAndForwarding(t *testing.T) {
	tmpDir := t.TempDir()
	strictHandler := &PluginHandler{DataDir: tmpDir, AllowLoopbackForTest: false}

	r := chi.NewRouter()
	r.Post("/api/v1/workspaces/{ws}/plugins/webhook", strictHandler.TriggerWebhook)

	blockedTargets := []string{
		"http://127.0.0.1:8080/internal",
		"http://localhost:8080/admin",
		"http://169.254.169.254/latest/meta-data/",
		"http://10.0.0.1/secret",
		"http://192.168.1.1/router",
		"http://172.16.0.5/service",
		"http://0.0.0.0:8080/",
		"file:///etc/passwd",
		"ftp://example.com/file",
	}

	for _, target := range blockedTargets {
		payload, _ := json.Marshal(map[string]interface{}{
			"pluginId":   "webhook-mcp-connector",
			"webhookUrl": target,
			"title":      "Test Doc",
			"docId":      "doc-1",
			"markdown":   "# Hello",
		})
		req := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/ws-test/plugins/webhook", bytes.NewReader(payload))
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected SSRF block (400) for target %q, got %d: %s", target, rec.Code, rec.Body.String())
		}
	}

	// 測試合法目標轉發（開啟 AllowLoopbackForTest 僅允許 httptest 本地 Server，仍阻擋 169.254.169.254）
	var receivedSecret, receivedTitle string
	mockWebhookSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		receivedSecret = req.Header.Get("X-Nraft-Webhook-Secret")
		var body map[string]interface{}
		_ = json.NewDecoder(req.Body).Decode(&body)
		if title, ok := body["title"].(string); ok {
			receivedTitle = title
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer mockWebhookSrv.Close()

	testHandler := &PluginHandler{DataDir: tmpDir, AllowLoopbackForTest: true}
	rTest := chi.NewRouter()
	rTest.Post("/api/v1/workspaces/{ws}/plugins/webhook", testHandler.TriggerWebhook)

	// 即使開啟 AllowLoopbackForTest，雲端 Metadata IP 169.254.169.254 依然必須被阻擋
	metaPayload, _ := json.Marshal(map[string]interface{}{
		"pluginId":   "webhook-mcp-connector",
		"webhookUrl": "http://169.254.169.254/latest/meta-data/",
		"title":      "Blocked Meta",
	})
	metaReq := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/ws-test/plugins/webhook", bytes.NewReader(metaPayload))
	metaRec := httptest.NewRecorder()
	rTest.ServeHTTP(metaRec, metaReq)
	if metaRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 169.254.169.254 to remain blocked even in test mode, got %d", metaRec.Code)
	}

	// 合法 Webhook 推送成功
	validPayload, _ := json.Marshal(map[string]interface{}{
		"pluginId":      "webhook-mcp-connector",
		"webhookUrl":    mockWebhookSrv.URL,
		"webhookSecret": "sec-token-123",
		"title":         "架構設計規格書",
		"docId":         "doc-arch-1",
		"markdown":      "# 架構設計規格書\n\n內容段落",
	})
	validReq := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/ws-test/plugins/webhook", bytes.NewReader(validPayload))
	validRec := httptest.NewRecorder()
	rTest.ServeHTTP(validRec, validReq)
	if validRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for valid webhook forward, got %d: %s", validRec.Code, validRec.Body.String())
	}
	if receivedSecret != "sec-token-123" {
		t.Fatalf("expected secret header 'sec-token-123', got %q", receivedSecret)
	}
	if receivedTitle != "架構設計規格書" {
		t.Fatalf("expected received title '架構設計規格書', got %q", receivedTitle)
	}
}
