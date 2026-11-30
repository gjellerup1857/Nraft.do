package handler

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

func setupAIHandlerTestRouter(t *testing.T, tempDir string, allowLocalhost bool) http.Handler {
	t.Helper()
	aiH := &AIHandler{
		DataDir:               tempDir,
		AllowLocalhostForTest: allowLocalhost,
	}
	syncH := &SyncHandler{DataDir: tempDir}
	r := chi.NewRouter()
	r.Post("/api/v1/workspaces/{ws}/ai/models", aiH.FetchModels)
	r.Post("/api/v1/workspaces/{ws}/ai/chat", aiH.StreamChat)
	r.Put("/api/v1/workspaces/{ws}/settings", syncH.UpdateSettings)
	return r
}

func TestAIHandler_FetchModels_OpenRouterCatalogAndHeaders(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-ai-models-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tempDir)

	var capturedAuth string
	var capturedTitle string
	mockOpenRouter := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/models" {
			t.Fatalf("預期路徑 /api/v1/models，實際: %s", r.URL.Path)
		}
		capturedAuth = r.Header.Get("Authorization")
		capturedTitle = r.Header.Get("X-Title")
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{
			"data": [
				{
					"id": "anthropic/claude-3.5-sonnet",
					"name": "Anthropic: Claude 3.5 Sonnet",
					"description": "Fast flagship reasoning & coding model",
					"context_length": 200000,
					"architecture": {
						"modality": "text+image->text",
						"input_modalities": ["text", "image"],
						"output_modalities": ["text"]
					},
					"pricing": {
						"prompt": "0.000003",
						"completion": "0.000015"
					},
					"top_provider": {
						"context_length": 200000,
						"max_completion_tokens": 8192
					},
					"supported_parameters": ["temperature", "top_p", "max_tokens", "tools"]
				},
				{
					"id": "google/gemini-2.5-flash:free",
					"name": "Google: Gemini 2.5 Flash (free)",
					"context_length": 1000000,
					"pricing": { "prompt": "0", "completion": "0" },
					"supported_parameters": ["temperature", "reasoning"]
				}
			]
		}`)
	}))
	defer mockOpenRouter.Close()

	router := setupAIHandlerTestRouter(t, tempDir, true)
	reqBody := `{"provider":"openrouter","baseUrl":"` + mockOpenRouter.URL + `/api/v1","apiKey":"sk-or-v1-test123"}`
	req := httptest.NewRequest("POST", "/api/v1/workspaces/ws-1/ai/models", strings.NewReader(reqBody))
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("預期 HTTP 200，實際: %d, body: %s", rec.Code, rec.Body.String())
	}
	if capturedAuth != "Bearer sk-or-v1-test123" {
		t.Errorf("未正確傳送 Bearer Token，實際: %q", capturedAuth)
	}
	if capturedTitle != "Nraft.do" {
		t.Errorf("未正確傳送 X-Title 標頭，實際: %q", capturedTitle)
	}

	var resp struct {
		Code int `json:"code"`
		Data struct {
			Provider string          `json:"provider"`
			Count    int             `json:"count"`
			Models   []AIModelOption `json:"models"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("解析 JSON 失敗: %v", err)
	}
	if resp.Data.Count != 2 || len(resp.Data.Models) != 2 {
		t.Fatalf("預期回傳 2 個模型，實際: %d", resp.Data.Count)
	}
	if resp.Data.Models[0].ID != "anthropic/claude-3.5-sonnet" || resp.Data.Models[0].MaxCompletionTokens != 8192 {
		t.Errorf("模型欄位解析不符預期: %+v", resp.Data.Models[0])
	}
	if resp.Data.Models[0].Pricing == nil || resp.Data.Models[0].Pricing.PromptPerMillion != "$3" || resp.Data.Models[0].Pricing.IsFree {
		t.Errorf("付費模型定價換算錯誤: %+v", resp.Data.Models[0].Pricing)
	}
	if resp.Data.Models[1].Pricing == nil || !resp.Data.Models[1].Pricing.IsFree {
		t.Errorf("免費模型標記錯誤: %+v", resp.Data.Models[1].Pricing)
	}
}

func TestAIHandler_CrossProviderKeyIsolationAndSSRFGuard(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-ai-ssrf-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tempDir)

	// 預先儲存 Gemini Key 於工作區設定
	wsDir := filepath.Join(tempDir, "workspaces", "ws-1")
	_ = os.MkdirAll(wsDir, 0755)
	_ = storage.WriteJSONAtomic(filepath.Join(wsDir, "meta.json"), model.WorkspaceMeta{
		WorkspaceID: "ws-1",
		Name:        "Test",
		Settings: model.WorkspaceSettings{
			AIProvider: "gemini",
			AIBaseURL:  "https://generativelanguage.googleapis.com/v1beta/openai",
			AIKey:      "AIzaSy-secret-gemini-key",
			AIModel:    "gemini-2.5-flash",
		},
	})

	var gotAuthHeader string
	mockOR := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuthHeader = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"data":[{"id":"openai/gpt-4o","name":"GPT-4o"}]}`)
	}))
	defer mockOR.Close()

	// 1. 切換到 OpenRouter 且未填 Key 時，不得洩漏舊儲存的 Gemini Key
	routerWithLoopback := setupAIHandlerTestRouter(t, tempDir, true)
	req := httptest.NewRequest("POST", "/api/v1/workspaces/ws-1/ai/models", strings.NewReader(`{"provider":"openrouter","baseUrl":"`+mockOR.URL+`"}`))
	rec := httptest.NewRecorder()
	routerWithLoopback.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("預期 HTTP 200，實際: %d (%s)", rec.Code, rec.Body.String())
	}
	if gotAuthHeader != "" {
		t.Fatalf("跨供應商切換不應洩漏其他供應商之金鑰，實際取得 Authorization: %q", gotAuthHeader)
	}

	// 2. 生產預設模式 (AllowLocalhostForTest=false) 必須攔截 Cloud Metadata / 內網 IP SSRF
	prodRouter := setupAIHandlerTestRouter(t, tempDir, false)
	for _, badURL := range []string{
		"http://169.254.169.254/latest/meta-data",
		"https://169.254.169.254/latest/meta-data",
		"http://127.0.0.1:8080/api/v1",
		"https://10.0.0.1/v1",
	} {
		ssrfReq := httptest.NewRequest("POST", "/api/v1/workspaces/ws-1/ai/models", strings.NewReader(`{"baseUrl":"`+badURL+`"}`))
		ssrfRec := httptest.NewRecorder()
		prodRouter.ServeHTTP(ssrfRec, ssrfReq)
		if ssrfRec.Code != http.StatusBadRequest {
			t.Errorf("預期封鎖危險 URL %s 回傳 400，實際得到: %d (%s)", badURL, ssrfRec.Code, ssrfRec.Body.String())
		}
	}
}

func TestAIHandler_StreamChat_OpenRouterParamsHistoryAndErrorTransparency(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-ai-stream-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tempDir)

	var receivedPayload map[string]interface{}
	mockOpenRouter := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/chat/completions" {
			t.Fatalf("預期 /api/v1/chat/completions，實際: %s", r.URL.Path)
		}
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &receivedPayload)

		if r.Header.Get("Authorization") == "Bearer sk-or-invalid" {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = io.WriteString(w, `{"error":{"message":"Invalid OpenRouter API key"}}`)
			return
		}

		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, ": OPENROUTER PROCESSING\n\n")
		_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"你好 OpenRouter\"}}]}\n\n")
		_, _ = io.WriteString(w, "data: [DONE]\n\n")
	}))
	defer mockOpenRouter.Close()

	router := setupAIHandlerTestRouter(t, tempDir, true)

	// 1. 驗證模型配置欄位、History 與 google/gemini 模型走 OpenRouter 而非被轉送到 googleapis
	chatReqBody := `{
		"provider": "openrouter",
		"baseUrl": "` + mockOpenRouter.URL + `/api/v1",
		"apiKey": "sk-or-v1-valid",
		"model": "google/gemini-2.5-flash",
		"prompt": "請問第二點是什麼",
		"action": "qa",
		"docTitle": "架構文檔",
		"docText": "重點一\n重點二",
		"temperature": 0.3,
		"maxTokens": 1024,
		"topP": 0.9,
		"reasoningEffort": "high",
		"systemPrompt": "請保持簡潔工程師語氣",
		"history": [
			{"role": "user", "content": "先看這份文檔"},
			{"role": "ai", "content": "好的，已讀取。"}
		]
	}`
	req := httptest.NewRequest("POST", "/api/v1/workspaces/ws-1/ai/chat", strings.NewReader(chatReqBody))
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("預期串流 200，實際: %d, body: %s", rec.Code, rec.Body.String())
	}
	out := rec.Body.String()
	if strings.Contains(out, ": OPENROUTER PROCESSING") {
		t.Errorf("SSE 註解保持行不應透傳入有效資料流: %s", out)
	}
	if !strings.Contains(out, "你好 OpenRouter") {
		t.Errorf("應完整收到 OpenRouter 串流文字，實際: %s", out)
	}

	if receivedPayload["model"] != "google/gemini-2.5-flash" {
		t.Errorf("model 傳遞錯誤: %v", receivedPayload["model"])
	}
	if receivedPayload["temperature"] != 0.3 || receivedPayload["max_tokens"] != float64(1024) || receivedPayload["top_p"] != 0.9 {
		t.Errorf("模型配置參數未正確注入 payload: %+v", receivedPayload)
	}
	reasoningMap, _ := receivedPayload["reasoning"].(map[string]interface{})
	if reasoningMap["effort"] != "high" {
		t.Errorf("OpenRouter reasoning.effort 未正確注入: %+v", receivedPayload["reasoning"])
	}
	msgs, _ := receivedPayload["messages"].([]interface{})
	if len(msgs) != 4 { // system + 2 history + user
		t.Errorf("預期 4 則對話訊息 (system + 2 history + user)，實際 %d", len(msgs))
	}

	// 2. 驗證有外部 API Key 失敗時不得回退假成功，必須回傳真實上游錯誤
	errReqBody := `{
		"provider": "openrouter",
		"baseUrl": "` + mockOpenRouter.URL + `/api/v1",
		"apiKey": "sk-or-invalid",
		"model": "openai/gpt-4o",
		"prompt": "hello"
	}`
	errReq := httptest.NewRequest("POST", "/api/v1/workspaces/ws-1/ai/chat", strings.NewReader(errReqBody))
	errRec := httptest.NewRecorder()
	router.ServeHTTP(errRec, errReq)
	if errRec.Code != http.StatusUnauthorized {
		t.Fatalf("預期回傳上游 HTTP 401，實際: %d (%s)", errRec.Code, errRec.Body.String())
	}
	if errRec.Header().Get("X-AI-Upstream-Error") != "1" {
		t.Errorf("預期包含 X-AI-Upstream-Error 標頭")
	}
	if !strings.Contains(errRec.Body.String(), "Invalid OpenRouter API key") {
		t.Errorf("應回傳真實上游錯誤訊息，實際: %s", errRec.Body.String())
	}
}

func TestSyncHandler_UpdateSettings_FullModelConfigPersistence(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-ai-settings-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tempDir)

	router := setupAIHandlerTestRouter(t, tempDir, true)
	req := httptest.NewRequest(
		"PUT",
		"/api/v1/workspaces/ws-1/settings",
		strings.NewReader(`{"aiProvider":"openrouter","aiBaseUrl":"https://openrouter.ai/api/v1","aiKey":"sk-or-test","aiModel":"anthropic/claude-3.5-sonnet","aiTemperature":0.4,"aiMaxTokens":4096,"aiTopP":0.95,"aiReasoningEffort":"medium","aiSystemPrompt":"專家模式"}`),
	).WithContext(context.Background())
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("UpdateSettings 預期 200，實際: %d (%s)", rec.Code, rec.Body.String())
	}

	var meta model.WorkspaceMeta
	if err := storage.ReadJSON(filepath.Join(tempDir, "workspaces", "ws-1", "meta.json"), &meta); err != nil {
		t.Fatalf("讀取儲存後的 meta.json 失敗: %v", err)
	}
	if meta.Settings.AIProvider != "openrouter" || meta.Settings.AIModel != "anthropic/claude-3.5-sonnet" {
		t.Errorf("工作區 AI 設定未完整寫入: %+v", meta.Settings)
	}
	if meta.Settings.AITemperature == nil || *meta.Settings.AITemperature != 0.4 ||
		meta.Settings.AIMaxTokens == nil || *meta.Settings.AIMaxTokens != 4096 ||
		meta.Settings.AITopP == nil || *meta.Settings.AITopP != 0.95 ||
		meta.Settings.AIReasoningEffort != "medium" ||
		meta.Settings.AISystemPrompt != "專家模式" {
		t.Errorf("模型參數配置欄位未完整保存: %+v", meta.Settings)
	}

	// 檢查可覆蓋清空欄位
	clearReq := httptest.NewRequest(
		"PUT",
		"/api/v1/workspaces/ws-1/settings",
		strings.NewReader(`{"settings":{"aiProvider":"","aiBaseUrl":"","aiKey":"","aiModel":""}}`),
	)
	clearRec := httptest.NewRecorder()
	router.ServeHTTP(clearRec, clearReq)
	if clearRec.Code != http.StatusOK {
		t.Fatalf("清空設定失敗: %d", clearRec.Code)
	}
	var cleared model.WorkspaceMeta
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", "ws-1", "meta.json"), &cleared)
	if cleared.Settings.AIKey != "" || cleared.Settings.AIModel != "" {
		t.Errorf("清空設定未生效: %+v", cleared.Settings)
	}
}

func TestAIHandler_BuiltinAndSystemPrompt_ConsistentNraftBrand(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-ai-brand-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tempDir)

	// 1. 內建離線引擎覆蓋所有 action（空文件與有內容文件），均應產出非空且語意一致之繁體中文回覆
	actions := []string{"", "qa", "summarize", "rewrite", "continue", "grammar", "action_items", "brainstorm", "translate"}
	docTexts := []string{"", "這是測試段落一。這是測試段落二。"}
	for _, action := range actions {
		for _, text := range docTexts {
			out := buildSmartNraftResponse(AIChatRequest{
				Action:   action,
				Prompt:   "請幫我處理這份文件",
				DocTitle: "測試文件",
				DocText:  text,
			})
			if strings.TrimSpace(out) == "" {
				t.Errorf("內建回覆 (action=%q, empty=%v) 不應為空", action, text == "")
			}
		}
	}

	// 2. 透過真實 HTTP SSE 端點驗證空文件摘要串流輸出使用一致文案「助理」
	// 確保此測試不受環境變數 AI_API_KEY / OPENROUTER_API_KEY 干擾，強制走內建離線模式
	t.Setenv("AI_API_KEY", "")
	t.Setenv("OPENROUTER_API_KEY", "")

	router := setupAIHandlerTestRouter(t, tempDir, true)
	req := httptest.NewRequest(
		"POST",
		"/api/v1/workspaces/ws-1/ai/chat",
		strings.NewReader(`{"action":"summarize","prompt":"請摘要","docTitle":"空白筆記","docText":"","contextScope":"doc"}`),
	)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("內建離線 SSE 預期 200，實際: %d (%s)", rec.Code, rec.Body.String())
	}

	var assembled strings.Builder
	for _, line := range strings.Split(rec.Body.String(), "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if payload == "" || payload == "[DONE]" {
			continue
		}
		var chunk struct {
			Choices []struct {
				Delta struct {
					Content string `json:"content"`
				} `json:"delta"`
			} `json:"choices"`
		}
		if err := json.Unmarshal([]byte(payload), &chunk); err == nil && len(chunk.Choices) > 0 {
			assembled.WriteString(chunk.Choices[0].Delta.Content)
		}
	}

	streamText := assembled.String()
	if !strings.Contains(streamText, "助理即可為您即時提煉結構化重點與行動清單") {
		t.Errorf("空文件摘要 SSE 回覆應包含更新後的「助理」文案，實際: %q", streamText)
	}

	// 3. 驗證外部 LLM 預設 system prompt 正確標示為 Nraft.do 助理
	var capturedSystemPrompt string
	mockUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		for _, m := range body.Messages {
			if m.Role == "system" {
				capturedSystemPrompt = m.Content
				break
			}
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"OK\"}}]}\n\n")
		_, _ = io.WriteString(w, "data: [DONE]\n\n")
	}))
	defer mockUpstream.Close()

	extReq := httptest.NewRequest(
		"POST",
		"/api/v1/workspaces/ws-1/ai/chat",
		strings.NewReader(`{"provider":"openrouter","baseUrl":"`+mockUpstream.URL+`/api/v1","apiKey":"sk-or-test","model":"openai/gpt-4o-mini","prompt":"你是誰？"}`),
	)
	extRec := httptest.NewRecorder()
	router.ServeHTTP(extRec, extReq)
	if extRec.Code != http.StatusOK {
		t.Fatalf("外部模型串流預期 200，實際: %d (%s)", extRec.Code, extRec.Body.String())
	}
	if !strings.Contains(capturedSystemPrompt, "Nraft.do") {
		t.Errorf("預設 system prompt 應正確標示 Nraft.do，實際: %q", capturedSystemPrompt)
	}
}

func TestAIHandler_StreamChat_MultimodalImagesOpenRouterAndHistory(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-ai-vision-or-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tempDir)

	const samplePNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII="
	const sampleJPG = "data:image/jpg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA="

	var receivedPayload map[string]interface{}
	mockOpenRouter := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &receivedPayload)
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"圖表分析完成\"}}]}\n\n")
		_, _ = io.WriteString(w, "data: [DONE]\n\n")
	}))
	defer mockOpenRouter.Close()

	router := setupAIHandlerTestRouter(t, tempDir, true)
	reqBody, _ := json.Marshal(map[string]interface{}{
		"provider": "openrouter",
		"baseUrl":  mockOpenRouter.URL + "/api/v1",
		"apiKey":   "sk-or-v1-vision",
		"model":    "openai/gpt-4o",
		"action":   "qa",
		"prompt":   "",
		"images":   []string{samplePNG},
		"history": []map[string]interface{}{
			{
				"role":    "user",
				"content": "請比較這張舊圖",
				"images":  []string{sampleJPG},
			},
			{
				"role":    "ai",
				"content": "我已查看舊圖。",
			},
		},
	})

	req := httptest.NewRequest("POST", "/api/v1/workspaces/ws-1/ai/chat", strings.NewReader(string(reqBody)))
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("預期 HTTP 200，實際 %d: %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "圖表分析完成") {
		t.Errorf("應回傳 SSE 解析文字，實際: %s", rec.Body.String())
	}

	msgs, _ := receivedPayload["messages"].([]interface{})
	if len(msgs) != 4 {
		t.Fatalf("預期 4 則 messages (system + 2 history + current user)，實際 %d", len(msgs))
	}

	// 1. 歷史第 1 則帶圖 user 訊息：檢查 MIME image/jpg 標準化為 image/jpeg
	histUser := msgs[1].(map[string]interface{})
	histParts, ok := histUser["content"].([]interface{})
	if !ok || len(histParts) != 2 {
		t.Fatalf("歷史帶圖訊息應轉換為 2-part multimodal content，實際: %#v", histUser["content"])
	}
	histImgPart := histParts[1].(map[string]interface{})["image_url"].(map[string]interface{})
	if !strings.HasPrefix(histImgPart["url"].(string), "data:image/jpeg;base64,") {
		t.Errorf("image/jpg 應被標準化為 data:image/jpeg;base64,...，實際: %v", histImgPart["url"])
	}

	// 2. 歷史第 2 則純文字 ai 訊息：必須維持純字串以兼顧最大相容性
	histAI := msgs[2].(map[string]interface{})
	if contentStr, ok := histAI["content"].(string); !ok || contentStr != "我已查看舊圖。" {
		t.Errorf("純文字歷史訊息應維持字串格式，實際: %#v", histAI["content"])
	}

	// 3. 當前使用者僅上傳圖片無文字提示詞：自動補足視覺引導 text + image_url
	currUser := msgs[3].(map[string]interface{})
	currParts, ok := currUser["content"].([]interface{})
	if !ok || len(currParts) != 2 {
		t.Fatalf("當前帶圖訊息應轉換為 2-part multimodal content，實際: %#v", currUser["content"])
	}
	textPart := currParts[0].(map[string]interface{})
	if textPart["type"] != "text" || strings.TrimSpace(textPart["text"].(string)) == "" {
		t.Errorf("純圖提問應自動生成非空 text 引導指令，實際: %#v", textPart)
	}
	currImgPart := currParts[1].(map[string]interface{})
	if currImgPart["type"] != "image_url" {
		t.Errorf("第二個 part 應為 image_url，實際: %#v", currImgPart)
	}
	imgURLMap := currImgPart["image_url"].(map[string]interface{})
	if imgURLMap["url"] != samplePNG {
		t.Errorf("image_url.url 與傳入不符: %v", imgURLMap["url"])
	}
}

func TestAIHandler_StreamChat_GeminiNativeInlineDataMultimodal(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-ai-vision-gemini-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tempDir)

	const pngRawB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII="
	const samplePNG = "data:image/png;base64," + pngRawB64

	var geminiPayload map[string]interface{}
	mockGemini := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.URL.Path, ":streamGenerateContent") {
			t.Fatalf("預期呼叫 Gemini streamGenerateContent，實際: %s", r.URL.Path)
		}
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &geminiPayload)

		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Gemini 已看懂這張圖\"}]}}]}\n\n")
	}))
	defer mockGemini.Close()

	aiH := &AIHandler{
		DataDir:                   tempDir,
		AllowLocalhostForTest:     true,
		geminiNativeOriginForTest: mockGemini.URL,
	}
	r := chi.NewRouter()
	r.Post("/api/v1/workspaces/{ws}/ai/chat", aiH.StreamChat)

	reqBody, _ := json.Marshal(map[string]interface{}{
		"provider": "gemini",
		"apiKey":   "AIzaSyNativeVisionTest",
		"model":    "gemini-2.5-flash",
		"action":   "qa",
		"prompt":   "這張圖有什麼內容？",
		"images":   []string{samplePNG},
		"history": []map[string]interface{}{
			{"role": "user", "content": "哈囉"},
			{"role": "ai", "content": "你好！"},
		},
	})
	req := httptest.NewRequest("POST", "/api/v1/workspaces/ws-1/ai/chat", strings.NewReader(string(reqBody)))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("Gemini 原生多模態預期 HTTP 200，實際 %d: %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "Gemini 已看懂這張圖") {
		t.Errorf("未收到轉換後的 SSE 文字，實際: %s", rec.Body.String())
	}

	if _, ok := geminiPayload["systemInstruction"]; !ok {
		t.Errorf("Gemini 原生 payload 應包含 systemInstruction")
	}
	contents, _ := geminiPayload["contents"].([]interface{})
	if len(contents) != 3 {
		t.Fatalf("預期 3 個 Gemini turns (user + model + current user)，實際 %d", len(contents))
	}
	if contents[1].(map[string]interface{})["role"] != "model" {
		t.Errorf("assistant 歷史應映射為 Gemini model role，實際: %v", contents[1].(map[string]interface{})["role"])
	}
	currParts := contents[2].(map[string]interface{})["parts"].([]interface{})
	if len(currParts) != 2 {
		t.Fatalf("預期當前 user turn 包含 text 與 inlineData 兩項，實際: %d", len(currParts))
	}
	inlineData := currParts[1].(map[string]interface{})["inlineData"].(map[string]interface{})
	if inlineData["mimeType"] != "image/png" || inlineData["data"] != pngRawB64 {
		t.Errorf("Gemini inlineData 格式不符預期: %#v", inlineData)
	}
}

func TestAIHandler_StreamChat_ImageSecurityValidationAndBuiltinMode(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-ai-vision-guard-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tempDir)
	router := setupAIHandlerTestRouter(t, tempDir, true)

	const samplePNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII="

	// 1. 阻斷非 Data URL / SSRF 圖片位址
	ssrfReq := httptest.NewRequest("POST", "/api/v1/workspaces/ws-1/ai/chat", strings.NewReader(`{
		"prompt":"看看",
		"images":["http://169.254.169.254/latest/meta-data"]
	}`))
	ssrfRec := httptest.NewRecorder()
	router.ServeHTTP(ssrfRec, ssrfReq)
	if ssrfRec.Code != http.StatusBadRequest {
		t.Errorf("SSRF URL 應回傳 HTTP 400，實際: %d", ssrfRec.Code)
	}

	// 2. 阻斷不安全 SVG 圖片 Data URL
	svgReq := httptest.NewRequest("POST", "/api/v1/workspaces/ws-1/ai/chat", strings.NewReader(`{
		"prompt":"看看",
		"images":["data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIj48L3N2Zz4="]
	}`))
	svgRec := httptest.NewRecorder()
	router.ServeHTTP(svgRec, svgReq)
	if svgRec.Code != http.StatusBadRequest {
		t.Errorf("SVG 圖片應被白名單拒絕回 400，實際: %d", svgRec.Code)
	}

	// 3. 阻斷超過 4 張圖片
	tooManyBody, _ := json.Marshal(map[string]interface{}{
		"prompt": "5張",
		"images": []string{samplePNG, samplePNG, samplePNG, samplePNG, samplePNG},
	})
	tooManyReq := httptest.NewRequest("POST", "/api/v1/workspaces/ws-1/ai/chat", strings.NewReader(string(tooManyBody)))
	tooManyRec := httptest.NewRecorder()
	router.ServeHTTP(tooManyRec, tooManyReq)
	if tooManyRec.Code != http.StatusBadRequest {
		t.Errorf("超過 4 張圖片應回傳 HTTP 400，實際: %d", tooManyRec.Code)
	}

	// 4. 驗證離線無 Key 內建 AI 誠實提示使用者需要設定視覺模型 Key
	t.Setenv("AI_API_KEY", "")
	t.Setenv("OPENROUTER_API_KEY", "")
	builtinBody, _ := json.Marshal(map[string]interface{}{
		"prompt": "分析這張圖",
		"images": []string{samplePNG},
	})
	builtinReq := httptest.NewRequest("POST", "/api/v1/workspaces/ws-1/ai/chat", strings.NewReader(string(builtinBody)))
	builtinRec := httptest.NewRecorder()
	router.ServeHTTP(builtinRec, builtinReq)
	if builtinRec.Code != http.StatusOK {
		t.Fatalf("內建模式帶圖應回傳 HTTP 200，實際: %d", builtinRec.Code)
	}
	var assembled strings.Builder
	for _, line := range strings.Split(builtinRec.Body.String(), "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if payload == "" || payload == "[DONE]" {
			continue
		}
		var chunk struct {
			Choices []struct {
				Delta struct {
					Content string `json:"content"`
				} `json:"delta"`
			} `json:"choices"`
		}
		if err := json.Unmarshal([]byte(payload), &chunk); err == nil && len(chunk.Choices) > 0 {
			assembled.WriteString(chunk.Choices[0].Delta.Content)
		}
	}
	if !strings.Contains(assembled.String(), "已收到 1 張附帶圖片") {
		t.Errorf("內建模式帶圖 SSE 應包含收到圖片的友善提示，實際: %q", assembled.String())
	}
}

func TestAIConversations_UpsertAllowsImageOnlyAndSanitizesUnsafeImages(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-ai-conv-img-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tempDir)

	aiH := &AIHandler{DataDir: tempDir}
	r := chi.NewRouter()
	r.Put("/api/v1/workspaces/{ws}/ai/conversations/{id}", aiH.UpsertConversation)
	r.Get("/api/v1/workspaces/{ws}/ai/conversations", aiH.ListConversations)

	const samplePNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII="
	payload, _ := json.Marshal(model.AIConversation{
		ID:    "conv-img-1",
		Title: "圖片分析對話",
		Messages: []model.AIChatMessage{
			{
				ID:      "user-1",
				Role:    "user",
				Content: "",
				Images: []model.AIChatImage{
					{ID: "img-safe", Name: "ok.png", MimeType: "image/png", DataURL: samplePNG},
					{ID: "img-xss", Name: "bad.svg", MimeType: "image/svg+xml", DataURL: "data:image/svg+xml;base64,PHN2Zz4="},
				},
				Timestamp: "12:00",
			},
			{
				ID:        "ai-1",
				Role:      "ai",
				Content:   "這是圖片分析結果",
				Timestamp: "12:00",
			},
		},
	})

	putReq := httptest.NewRequest("PUT", "/api/v1/workspaces/ws-1/ai/conversations/conv-img-1", strings.NewReader(string(payload)))
	putRec := httptest.NewRecorder()
	r.ServeHTTP(putRec, putReq)
	if putRec.Code != http.StatusOK {
		t.Fatalf("僅附圖的使用者訊息對話應允許儲存 (200)，實際: %d (%s)", putRec.Code, putRec.Body.String())
	}

	getReq := httptest.NewRequest("GET", "/api/v1/workspaces/ws-1/ai/conversations", nil)
	getRec := httptest.NewRecorder()
	r.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("GET 對話清單失敗: %d", getRec.Code)
	}

	var listResp struct {
		Code          int                    `json:"code"`
		RetentionDays int                    `json:"retentionDays"`
		Data          []model.AIConversation `json:"data"`
	}
	if err := json.Unmarshal(getRec.Body.Bytes(), &listResp); err != nil {
		t.Fatal(err)
	}
	if len(listResp.Data) != 1 || len(listResp.Data[0].Messages) != 2 {
		t.Fatalf("還原對話數量不符: %+v", listResp.Data)
	}
	savedImgs := listResp.Data[0].Messages[0].Images
	if len(savedImgs) != 1 || savedImgs[0].ID != "img-safe" {
		t.Errorf("儲存對話應只保留白名單安全圖片並過濾 svg+xml，實際: %+v", savedImgs)
	}
}
