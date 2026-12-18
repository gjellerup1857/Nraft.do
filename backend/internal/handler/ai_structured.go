package handler

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	"nraft.do/backend/internal/auth"
)

const (
	structuredAIMaxImages     = 8
	structuredAIMaxImageBytes = 2 * 1024 * 1024 // 單張圖片解碼後上限 2MB
	structuredAIHTTPTimeout   = 60 * time.Second
	structuredAIMaxRespBytes  = 4 * 1024 * 1024
)

var (
	// ErrAIUnavailableManualOnly 表示無可用 BYOK 或託管環境變數金鑰，呼叫端應降級為純手動模式
	ErrAIUnavailableManualOnly = errors.New("AI_UNAVAILABLE_MANUAL_ONLY")
	// ErrAIImageTooLarge 表示單張圖片解碼後超過 2MB 大小上限
	ErrAIImageTooLarge = errors.New("AI_IMAGE_TOO_LARGE")
	// ErrAIStructuredInvalidJSON 表示上游模型回傳內容無法解析為合法 JSON Object
	ErrAIStructuredInvalidJSON = errors.New("AI_STRUCTURED_INVALID_JSON")
)

// StructuredAIRequest 定義共用結構化 JSON 輸出 AI 請求參數（支援多模態圖片與 JSON Schema）
type StructuredAIRequest struct {
	SystemPrompt string                 `json:"systemPrompt,omitempty"`
	UserPrompt   string                 `json:"userPrompt"`
	Images       []string               `json:"images,omitempty"` // data URL 或純 base64
	SchemaName   string                 `json:"schemaName,omitempty"`
	JSONSchema   map[string]interface{} `json:"jsonSchema,omitempty"`
	MaxTokens    int                    `json:"maxTokens,omitempty"`
	Temperature  *float64               `json:"temperature,omitempty"`
	Provider     string                 `json:"provider,omitempty"`
	APIKey       string                 `json:"apiKey,omitempty"`
	BaseURL      string                 `json:"baseUrl,omitempty"`
	Model        string                 `json:"model,omitempty"`
}

// StructuredAIResult 封裝結構化 AI 呼叫的驗證後 JSON 結果與計量元資料
type StructuredAIResult struct {
	RawJSON     json.RawMessage `json:"rawJson"`
	KeySource   string          `json:"keySource"`
	Model       string          `json:"model"`
	UsageTokens int             `json:"usageTokens"`
}

// ResolveKeySource 預先判定該請求將命中的金鑰來源（"byok" | "managed_env" | "none"），供雙軌扣點閘門在呼叫上游前決策
func (h *AIHandler) ResolveKeySource(r *http.Request, wsID string, req StructuredAIRequest) string {
	if h == nil {
		return AIKeySourceNone
	}
	cfg := h.resolveAIConfig(r, wsID, structuredReqToChatReq(req))
	if cfg.APIKey == "" {
		return AIKeySourceNone
	}
	return cfg.KeySource
}

func structuredReqToChatReq(req StructuredAIRequest) AIChatRequest {
	chatReq := AIChatRequest{
		Provider:     req.Provider,
		APIKey:       req.APIKey,
		BaseURL:      req.BaseURL,
		Model:        req.Model,
		Temperature:  req.Temperature,
		SystemPrompt: req.SystemPrompt,
	}
	if req.MaxTokens > 0 {
		mt := req.MaxTokens
		chatReq.MaxTokens = &mt
	}
	return chatReq
}

func decodeBase64Flexible(cleanB64 string) ([]byte, error) {
	decoded, err := base64.StdEncoding.DecodeString(cleanB64)
	if err == nil {
		return decoded, nil
	}
	return base64.RawStdEncoding.DecodeString(cleanB64)
}

func parseStructuredAIImage(raw string) (parsedAIImage, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return parsedAIImage{}, fmt.Errorf("圖片資料不得為空")
	}

	maxEncodedChars := base64.StdEncoding.EncodedLen(structuredAIMaxImageBytes) + 64
	mimeType := ""
	payload := ""

	if strings.HasPrefix(trimmed, "data:") {
		commaIdx := strings.IndexByte(trimmed, ',')
		if commaIdx <= 5 {
			return parsedAIImage{}, fmt.Errorf("無效的圖片 Data URL 格式")
		}
		header := trimmed[5:commaIdx]
		payload = strings.TrimSpace(trimmed[commaIdx+1:])

		parts := strings.Split(header, ";")
		mimeType = strings.ToLower(strings.TrimSpace(parts[0]))
		hasBase64 := false
		for _, p := range parts[1:] {
			if strings.EqualFold(strings.TrimSpace(p), "base64") {
				hasBase64 = true
				break
			}
		}
		if !hasBase64 {
			return parsedAIImage{}, fmt.Errorf("圖片 Data URL 必須為 Base64 編碼格式")
		}
		switch mimeType {
		case "image/jpg":
			mimeType = "image/jpeg"
		case "image/png", "image/jpeg", "image/webp", "image/gif":
		default:
			return parsedAIImage{}, fmt.Errorf("不支援的圖片格式 (%s)，僅支援 PNG、JPEG、WebP 或 GIF", mimeType)
		}
	} else {
		// 拒絕任意 HTTP/HTTPS 連結以防透過圖片欄位觸發上游 SSRF
		lower := strings.ToLower(trimmed)
		if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") || strings.HasPrefix(lower, "file://") {
			return parsedAIImage{}, fmt.Errorf("圖片僅支援 Base64 或 Data URL，禁止外部網址")
		}
		payload = trimmed
	}

	cleanB64 := strings.NewReplacer("\r", "", "\n", "", " ", "", "\t", "").Replace(payload)
	if cleanB64 == "" {
		return parsedAIImage{}, fmt.Errorf("圖片 Base64 資料不得為空")
	}
	if len(cleanB64) > maxEncodedChars {
		return parsedAIImage{}, fmt.Errorf("%w: 單張圖片解碼後不得超過 2MB", ErrAIImageTooLarge)
	}

	decoded, err := decodeBase64Flexible(cleanB64)
	if err != nil {
		return parsedAIImage{}, fmt.Errorf("圖片 Base64 編碼無效: %w", err)
	}
	if len(decoded) == 0 {
		return parsedAIImage{}, fmt.Errorf("圖片內容不得為空")
	}
	if len(decoded) > structuredAIMaxImageBytes {
		return parsedAIImage{}, fmt.Errorf("%w: 單張圖片解碼後大小 %d bytes 超過 2MB 上限", ErrAIImageTooLarge, len(decoded))
	}

	if mimeType == "" {
		detected := strings.ToLower(http.DetectContentType(decoded))
		switch {
		case strings.HasPrefix(detected, "image/png"):
			mimeType = "image/png"
		case strings.HasPrefix(detected, "image/jpeg"):
			mimeType = "image/jpeg"
		case strings.HasPrefix(detected, "image/webp"):
			mimeType = "image/webp"
		case strings.HasPrefix(detected, "image/gif"):
			mimeType = "image/gif"
		case strings.Contains(detected, "svg") || strings.Contains(detected, "html") || strings.Contains(detected, "xml"):
			return parsedAIImage{}, fmt.Errorf("不支援的圖片內容類型 (%s)", detected)
		default:
			// 針對非標準標頭（或單元測試簡短位元組），檢查開頭不含標籤注入後預設為 PNG
			trimmedPrefix := strings.ToLower(strings.TrimSpace(string(decoded[:minInt(len(decoded), 64)])))
			if strings.HasPrefix(trimmedPrefix, "<svg") || strings.HasPrefix(trimmedPrefix, "<html") || strings.HasPrefix(trimmedPrefix, "<!doctype") {
				return parsedAIImage{}, fmt.Errorf("禁止上傳 SVG 或 HTML 內容")
			}
			mimeType = "image/png"
		}
	}

	return parsedAIImage{
		MimeType:   mimeType,
		Base64Data: cleanB64,
		DataURL:    "data:" + mimeType + ";base64," + cleanB64,
	}, nil
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func parseStructuredAIImages(raw []string) ([]parsedAIImage, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	nonEmpty := make([]string, 0, len(raw))
	for _, item := range raw {
		if strings.TrimSpace(item) != "" {
			nonEmpty = append(nonEmpty, item)
		}
	}
	if len(nonEmpty) > structuredAIMaxImages {
		return nil, fmt.Errorf("圖片數量超過上限（最多 %d 張，收到 %d 張）", structuredAIMaxImages, len(nonEmpty))
	}

	out := make([]parsedAIImage, 0, len(nonEmpty))
	for _, item := range nonEmpty {
		parsed, err := parseStructuredAIImage(item)
		if err != nil {
			return nil, err
		}
		out = append(out, parsed)
	}
	return out, nil
}

// extractStructuredJSONObject 剝離模型輸出可能殘留的 Markdown code fence 並嚴格驗證必須為合法 JSON Object
func extractStructuredJSONObject(raw string) ([]byte, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, fmt.Errorf("%w: 模型回傳空內容", ErrAIStructuredInvalidJSON)
	}

	candidate := stripMarkdownCodeFence(trimmed)
	if objBytes, ok := validateJSONObjectBytes([]byte(candidate)); ok {
		return objBytes, nil
	}

	// 若前後帶有簡短說明文字但內含標準 ```json ... ``` 圍欄，僅提取第一個完整 fenced 區塊並嚴格校驗
	if fenced, found := extractFirstFencedBlock(trimmed); found {
		if objBytes, ok := validateJSONObjectBytes([]byte(fenced)); ok {
			return objBytes, nil
		}
	}

	return nil, fmt.Errorf("%w: 模型回應並非合法 JSON 物件", ErrAIStructuredInvalidJSON)
}

func stripMarkdownCodeFence(s string) string {
	trimmed := strings.TrimSpace(s)
	if !strings.HasPrefix(trimmed, "```") {
		return trimmed
	}
	rest := trimmed[3:]
	nl := strings.IndexByte(rest, '\n')
	if nl == -1 {
		return trimmed
	}
	// 第一行允許為空白、json、JSON 等語言標記
	firstLine := strings.TrimSpace(rest[:nl])
	if firstLine != "" && !strings.EqualFold(firstLine, "json") && !strings.EqualFold(firstLine, "jsonc") {
		return trimmed
	}
	body := rest[nl+1:]
	bodyTrimmed := strings.TrimSpace(body)
	if strings.HasSuffix(bodyTrimmed, "```") {
		bodyTrimmed = strings.TrimSpace(strings.TrimSuffix(bodyTrimmed, "```"))
	}
	return bodyTrimmed
}

func extractFirstFencedBlock(s string) (string, bool) {
	start := strings.Index(s, "```")
	if start == -1 {
		return "", false
	}
	rest := s[start+3:]
	nl := strings.IndexByte(rest, '\n')
	if nl == -1 {
		return "", false
	}
	lang := strings.TrimSpace(rest[:nl])
	if lang != "" && !strings.EqualFold(lang, "json") && !strings.EqualFold(lang, "jsonc") {
		return "", false
	}
	afterLang := rest[nl+1:]
	end := strings.Index(afterLang, "```")
	if end == -1 {
		return "", false
	}
	return strings.TrimSpace(afterLang[:end]), true
}

func validateJSONObjectBytes(raw []byte) ([]byte, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || !json.Valid(trimmed) {
		return nil, false
	}
	var obj map[string]interface{}
	if err := json.Unmarshal(trimmed, &obj); err != nil || obj == nil {
		return nil, false
	}
	return trimmed, true
}

func extractAssistantTextFromChoice(rawContent json.RawMessage) string {
	trimmed := bytes.TrimSpace(rawContent)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return ""
	}
	var asStr string
	if err := json.Unmarshal(trimmed, &asStr); err == nil {
		return asStr
	}
	var parts []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if err := json.Unmarshal(trimmed, &parts); err == nil {
		var sb strings.Builder
		for _, p := range parts {
			if p.Text != "" {
				sb.WriteString(p.Text)
			}
		}
		return sb.String()
	}
	return ""
}

// ExecuteStructuredJSON 呼叫 OpenAI 相容端點（OpenRouter / OpenAI / Gemini OpenAI compatible）並強制驗證合法 JSON Object 回應
func (h *AIHandler) ExecuteStructuredJSON(ctx context.Context, r *http.Request, wsID string, req StructuredAIRequest) (*StructuredAIResult, error) {
	if h == nil {
		return nil, ErrAIUnavailableManualOnly
	}
	if ctx == nil {
		if r != nil {
			ctx = r.Context()
		} else {
			ctx = context.Background()
		}
	}

	parsedImages, imgErr := parseStructuredAIImages(req.Images)
	if imgErr != nil {
		return nil, imgErr
	}

	reqBaseURL := strings.TrimSpace(req.BaseURL)
	userID := ""
	if r != nil {
		userID = strings.TrimSpace(auth.GetUserID(r))
	}
	if userID == "" && reqBaseURL != "" {
		if _, err := h.validateExternalAIBaseURL(reqBaseURL); err != nil {
			return nil, err
		}
		if !isTrustedOfficialAIBaseURL(reqBaseURL) && !(h.AllowLocalhostForTest && isLoopbackURL(reqBaseURL)) {
			return nil, fmt.Errorf("匿名請求禁止自訂外部 Base URL")
		}
	}

	cfg := h.resolveAIConfig(r, wsID, structuredReqToChatReq(req))
	if cfg.KeySource == AIKeySourceNone || cfg.APIKey == "" {
		return nil, ErrAIUnavailableManualOnly
	}

	if _, err := h.validateExternalAIBaseURL(cfg.BaseURL); err != nil {
		return nil, err
	}

	activeModel := strings.TrimSpace(cfg.Model)
	fallbackModel := fallbackTextModelForProvider(cfg.Provider)
	if isNonTextGenerationModel(activeModel, "", nil) {
		log.Printf("[AI Structured] 偵測到非文字模型 %q，自動回退至 %q (provider=%s)", activeModel, fallbackModel, cfg.Provider)
		activeModel = fallbackModel
	}

	systemPrompt := strings.TrimSpace(req.SystemPrompt)
	if systemPrompt == "" {
		systemPrompt = "你是一個嚴格遵守 JSON 格式輸出的資料萃取助理。請僅輸出合法的 JSON 物件，禁止附加任何額外說明。"
	}

	messages := []map[string]interface{}{
		{"role": "system", "content": systemPrompt},
		{"role": "user", "content": buildOpenAICompatibleContent(req.UserPrompt, parsedImages)},
	}

	// 依供應商與模型相容性建立 response_format 降級順序（json_schema -> json_object -> 純提示詞 JSON）
	formatModes := []string{"json_object", "none"}
	if len(req.JSONSchema) > 0 && cfg.Provider != "gemini" {
		formatModes = []string{"json_schema", "json_object", "none"}
	}
	schemaName := strings.TrimSpace(req.SchemaName)
	if schemaName == "" {
		schemaName = "structured_response"
	}

	targetURL := strings.TrimRight(cfg.BaseURL, "/") + "/chat/completions"
	client := h.newSafeHTTPClient(structuredAIHTTPTimeout)
	defer client.CloseIdleConnections()

	doStructuredRequest := func(modelID, formatMode string) (int, []byte, error) {
		payload := map[string]interface{}{
			"model":    modelID,
			"messages": messages,
			"stream":   false,
		}
		if cfg.Temperature != nil && *cfg.Temperature >= 0 && *cfg.Temperature <= 2 {
			payload["temperature"] = *cfg.Temperature
		}
		if cfg.MaxTokens != nil && *cfg.MaxTokens > 0 {
			payload["max_tokens"] = *cfg.MaxTokens
		}
		switch formatMode {
		case "json_schema":
			payload["response_format"] = map[string]interface{}{
				"type": "json_schema",
				"json_schema": map[string]interface{}{
					"name":   schemaName,
					"strict": true,
					"schema": req.JSONSchema,
				},
			}
		case "json_object":
			payload["response_format"] = map[string]interface{}{
				"type": "json_object",
			}
		}

		payloadBytes, err := json.Marshal(payload)
		if err != nil {
			return 0, nil, fmt.Errorf("序列化 AI 結構化請求失敗: %w", err)
		}

		apiReq, err := http.NewRequestWithContext(ctx, http.MethodPost, targetURL, bytes.NewReader(payloadBytes))
		if err != nil {
			return 0, nil, fmt.Errorf("建立 AI 結構化請求失敗: %w", err)
		}
		apiReq.Header.Set("Authorization", "Bearer "+cfg.APIKey)
		apiReq.Header.Set("Content-Type", "application/json")
		apiReq.Header.Set("Accept", "application/json")
		if cfg.Provider == "openrouter" {
			setOpenRouterHeaders(apiReq, r)
		}

		resp, err := client.Do(apiReq)
		if err != nil {
			return 0, nil, fmt.Errorf("呼叫 AI 供應商失敗 (%s): %w", cfg.BaseURL, err)
		}
		defer resp.Body.Close()

		body, err := io.ReadAll(io.LimitReader(resp.Body, structuredAIMaxRespBytes))
		if err != nil {
			return 0, nil, fmt.Errorf("讀取 AI 回應內容失敗: %w", err)
		}
		return resp.StatusCode, body, nil
	}

	var respBody []byte
	modelRetried := false
	modeIdx := 0
	for {
		statusCode, body, callErr := doStructuredRequest(activeModel, formatModes[modeIdx])
		if callErr != nil {
			return nil, callErr
		}
		if statusCode == http.StatusOK {
			respBody = body
			break
		}

		errMsg := extractUpstreamErrorMessage(statusCode, body)
		lowerErr := strings.ToLower(errMsg)

		// 若上游明確因非文字模態（例如音訊／生圖模型要求 modalities）回絕，且尚未回退，自動切換至安全文字模型重試
		if (statusCode == http.StatusBadRequest || statusCode == http.StatusUnprocessableEntity) &&
			!modelRetried &&
			isUpstreamModalityMismatchError(lowerErr) &&
			!strings.EqualFold(activeModel, fallbackModel) {
			log.Printf("[AI Structured] 模型 %q 回報模態不相容 (%s)，自動回退至 %q 重試", activeModel, errMsg, fallbackModel)
			activeModel = fallbackModel
			modelRetried = true
			modeIdx = 0
			continue
		}

		// 若上游模型不支援 strict json_schema 或 json_object，自動依序降級 response_format 重試
		if (statusCode == http.StatusBadRequest || statusCode == http.StatusUnprocessableEntity) &&
			modeIdx+1 < len(formatModes) &&
			isUpstreamResponseFormatUnsupported(lowerErr) {
			log.Printf("[AI Structured] 模型 %q 不支援 response_format=%s (%s)，降級至 %s 重試", activeModel, formatModes[modeIdx], errMsg, formatModes[modeIdx+1])
			modeIdx++
			continue
		}

		return nil, fmt.Errorf("AI API 呼叫失敗 (HTTP %d / %s): %s", statusCode, activeModel, errMsg)
	}

	var parsedResp struct {
		Model   string `json:"model"`
		Choices []struct {
			Message struct {
				Content json.RawMessage `json:"content"`
			} `json:"message"`
		} `json:"choices"`
		Usage struct {
			PromptTokens     int `json:"prompt_tokens"`
			CompletionTokens int `json:"completion_tokens"`
			TotalTokens      int `json:"total_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(respBody, &parsedResp); err != nil {
		return nil, fmt.Errorf("%w: 無法解析上游回應結構: %v", ErrAIStructuredInvalidJSON, err)
	}
	if len(parsedResp.Choices) == 0 {
		return nil, fmt.Errorf("%w: 上游未回傳任何候選內容", ErrAIStructuredInvalidJSON)
	}

	assistantText := extractAssistantTextFromChoice(parsedResp.Choices[0].Message.Content)
	validJSONBytes, err := extractStructuredJSONObject(assistantText)
	if err != nil {
		return nil, err
	}

	resolvedModel := strings.TrimSpace(parsedResp.Model)
	if resolvedModel == "" {
		resolvedModel = activeModel
	}
	usageTokens := parsedResp.Usage.TotalTokens
	if usageTokens == 0 {
		usageTokens = parsedResp.Usage.PromptTokens + parsedResp.Usage.CompletionTokens
	}

	return &StructuredAIResult{
		RawJSON:     json.RawMessage(validJSONBytes),
		KeySource:   cfg.KeySource,
		Model:       resolvedModel,
		UsageTokens: usageTokens,
	}, nil
}

func isUpstreamModalityMismatchError(lowerErr string) bool {
	return strings.Contains(lowerErr, "modalities") ||
		(strings.Contains(lowerErr, "audio") && strings.Contains(lowerErr, "require")) ||
		(strings.Contains(lowerErr, "image") && strings.Contains(lowerErr, "output") && strings.Contains(lowerErr, "require"))
}

func isUpstreamResponseFormatUnsupported(lowerErr string) bool {
	hints := []string{
		"response_format",
		"json_schema",
		"json_object",
		"structured output",
		"structured_output",
		"strict",
		"schema",
		"not support",
		"unsupported",
		"invalid parameter",
	}
	for _, h := range hints {
		if strings.Contains(lowerErr, h) {
			return true
		}
	}
	return false
}
