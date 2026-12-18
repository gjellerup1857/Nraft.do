package handler

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/publish"
	"nraft.do/backend/internal/storage"
)

const (
	openRouterDefaultBaseURL = "https://openrouter.ai/api/v1"
	openAIDefaultBaseURL     = "https://api.openai.com/v1"
	geminiOpenAIBaseURL      = "https://generativelanguage.googleapis.com/v1beta/openai"

	AIKeySourceBYOK       = "byok"
	AIKeySourceManagedEnv = "managed_env"
	AIKeySourceNone       = "none"
)

type AIHandler struct {
	DataDir                   string
	R2Publisher               *publish.R2Publisher
	R2Queue                   *storage.WriteBehindQueue
	AllowLocalhostForTest     bool             // 僅供單元測試對接本地 httptest.Server 使用
	NowFunc                   func() time.Time // 可選：供測試注入時間驗證 14 天過期清理
	geminiNativeOriginForTest string           // 僅供 AllowLocalhostForTest 測試原生 Gemini 端點
}

type AIChatHistoryMessage struct {
	Role    string   `json:"role"`
	Content string   `json:"content"`
	Images  []string `json:"images,omitempty"`
}

type AIChatRequest struct {
	Prompt          string                 `json:"prompt"`
	Images          []string               `json:"images,omitempty"`
	Action          string                 `json:"action"`
	DocText         string                 `json:"docText,omitempty"`
	DocTitle        string                 `json:"docTitle,omitempty"`
	ContextScope    string                 `json:"contextScope,omitempty"` // "doc" | "workspace"
	Provider        string                 `json:"provider,omitempty"`     // "openrouter" | "openai" | "gemini" | "custom"
	APIKey          string                 `json:"apiKey,omitempty"`
	BaseURL         string                 `json:"baseUrl,omitempty"`
	Model           string                 `json:"model,omitempty"`
	Temperature     *float64               `json:"temperature,omitempty"`
	MaxTokens       *int                   `json:"maxTokens,omitempty"`
	TopP            *float64               `json:"topP,omitempty"`
	ReasoningEffort string                 `json:"reasoningEffort,omitempty"`
	SystemPrompt    string                 `json:"systemPrompt,omitempty"`
	History         []AIChatHistoryMessage `json:"history,omitempty"`
}

type AIModelsRequest struct {
	Provider string `json:"provider,omitempty"`
	APIKey   string `json:"apiKey,omitempty"`
	BaseURL  string `json:"baseUrl,omitempty"`
}

type AIModelPricing struct {
	PromptPerMillion     string `json:"promptPerMillion"`
	CompletionPerMillion string `json:"completionPerMillion"`
	IsFree               bool   `json:"isFree"`
}

type AIModelOption struct {
	ID                  string                 `json:"id"`
	Name                string                 `json:"name"`
	Description         string                 `json:"description,omitempty"`
	ContextLength       int                    `json:"contextLength,omitempty"`
	MaxCompletionTokens int                    `json:"maxCompletionTokens,omitempty"`
	Modality            string                 `json:"modality,omitempty"`
	InputModalities     []string               `json:"inputModalities,omitempty"`
	OutputModalities    []string               `json:"outputModalities,omitempty"`
	SupportedParameters []string               `json:"supportedParameters,omitempty"`
	DefaultParameters   map[string]interface{} `json:"defaultParameters,omitempty"`
	Pricing             *AIModelPricing        `json:"pricing,omitempty"`
}

type resolvedAIConfig struct {
	Provider        string
	APIKey          string
	KeySource       string
	BaseURL         string
	Model           string
	Temperature     *float64
	MaxTokens       *int
	TopP            *float64
	ReasoningEffort string
	SystemPrompt    string
}

func (h *AIHandler) resolveAIConfig(r *http.Request, wsID string, req AIChatRequest) resolvedAIConfig {
	reqBaseURL := strings.TrimSpace(req.BaseURL)
	cfg := resolvedAIConfig{
		Provider:        strings.ToLower(strings.TrimSpace(req.Provider)),
		APIKey:          strings.TrimSpace(req.APIKey),
		KeySource:       AIKeySourceNone,
		BaseURL:         reqBaseURL,
		Model:           strings.TrimSpace(req.Model),
		Temperature:     req.Temperature,
		MaxTokens:       req.MaxTokens,
		TopP:            req.TopP,
		ReasoningEffort: strings.ToLower(strings.TrimSpace(req.ReasoningEffort)),
		SystemPrompt:    strings.TrimSpace(req.SystemPrompt),
	}
	if cfg.APIKey != "" {
		cfg.KeySource = AIKeySourceBYOK
	}

	userID := ""
	if r != nil {
		userID = strings.TrimSpace(auth.GetUserID(r))
	}

	if wsID != "" && isSafeDocID(wsID) {
		var wsRole string
		if userID != "" {
			if ctxRole, ok := r.Context().Value(WorkspaceRoleKey).(string); ok && ctxRole != "" {
				wsRole = ctxRole
			} else {
				wsRole, _, _ = GetWorkspaceUserRole(h.DataDir, userID, wsID)
			}
		}

		metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
		var meta model.WorkspaceMeta
		rUnlock := rLockWorkspace(h.DataDir, wsID)
		readErr := storage.ReadJSON(metaPath, &meta)
		rUnlock()

		// 僅允許工作區授權成員（或無擁有者之本地測試空間）讀取工作區 AI 設定與金鑰，防跨租戶盜刷 AIKey
		canReadWorkspaceSettings := false
		if readErr == nil {
			if userID != "" {
				canReadWorkspaceSettings = wsRole == "owner" || wsRole == "editor" || wsRole == "viewer"
			} else if strings.TrimSpace(meta.OwnerEmail) == "" || isOrphanLocalEmail(meta.OwnerEmail) {
				canReadWorkspaceSettings = true
			}
		}

		if canReadWorkspaceSettings {
			s := meta.Settings
			savedProvider := strings.ToLower(strings.TrimSpace(s.AIProvider))
			if savedProvider == "" {
				lowerSavedURL := strings.ToLower(strings.TrimSpace(s.AIBaseURL))
				switch {
				case strings.Contains(lowerSavedURL, "openrouter.ai") || strings.HasPrefix(strings.TrimSpace(s.AIKey), "sk-or-"):
					savedProvider = "openrouter"
				case strings.HasPrefix(strings.TrimSpace(s.AIKey), "AIza") || strings.Contains(lowerSavedURL, "googleapis.com"):
					savedProvider = "gemini"
				case lowerSavedURL != "":
					savedProvider = "openai"
				}
			}

			sameProvider := cfg.Provider == "" || savedProvider == "" || cfg.Provider == savedProvider
			sameBaseURL := cfg.BaseURL == "" || strings.EqualFold(strings.TrimRight(cfg.BaseURL, "/"), strings.TrimRight(strings.TrimSpace(s.AIBaseURL), "/"))

			if cfg.Provider == "" {
				cfg.Provider = savedProvider
			}
			if cfg.APIKey == "" && sameProvider && sameBaseURL {
				if wsKey := strings.TrimSpace(s.AIKey); wsKey != "" {
					cfg.APIKey = wsKey
					cfg.KeySource = AIKeySourceBYOK
				}
			}
			if cfg.BaseURL == "" && (cfg.Provider == "" || cfg.Provider == savedProvider) {
				cfg.BaseURL = strings.TrimSpace(s.AIBaseURL)
			}
			if cfg.Model == "" && sameProvider {
				cfg.Model = strings.TrimSpace(s.AIModel)
			}
			if cfg.Temperature == nil && s.AITemperature != nil {
				cfg.Temperature = s.AITemperature
			}
			if cfg.MaxTokens == nil && s.AIMaxTokens != nil {
				cfg.MaxTokens = s.AIMaxTokens
			}
			if cfg.TopP == nil && s.AITopP != nil {
				cfg.TopP = s.AITopP
			}
			if cfg.ReasoningEffort == "" {
				cfg.ReasoningEffort = strings.ToLower(strings.TrimSpace(s.AIReasoningEffort))
			}
			if cfg.SystemPrompt == "" {
				cfg.SystemPrompt = strings.TrimSpace(s.AISystemPrompt)
			}
		}
	}

	// 嚴格禁止未登入匿名請求（包含公開 /api/v1/ai/*）取用伺服器環境變數 AI_API_KEY / OPENROUTER_API_KEY；
	// 且僅當請求與解析後之 BaseURL 為空、精確等於 AI_BASE_URL 或官方預設端點時，才允許回退填入伺服器環境變數金鑰，防止透過自訂 baseUrl 竊取金鑰。
	allowEnvKeyFallback := isTrustedEnvKeyBaseURL(reqBaseURL) && isTrustedEnvKeyBaseURL(cfg.BaseURL)
	if cfg.APIKey == "" && userID != "" && allowEnvKeyFallback {
		if envKey := strings.TrimSpace(os.Getenv("AI_API_KEY")); envKey != "" {
			cfg.APIKey = envKey
			cfg.KeySource = AIKeySourceManagedEnv
		} else if orKey := strings.TrimSpace(os.Getenv("OPENROUTER_API_KEY")); orKey != "" {
			cfg.APIKey = orKey
			cfg.KeySource = AIKeySourceManagedEnv
			if cfg.Provider == "" {
				cfg.Provider = "openrouter"
			}
		}
	}
	if cfg.APIKey == "" {
		cfg.KeySource = AIKeySourceNone
	}
	if cfg.BaseURL == "" && userID != "" {
		cfg.BaseURL = strings.TrimSpace(os.Getenv("AI_BASE_URL"))
	}
	if cfg.Model == "" && userID != "" {
		cfg.Model = strings.TrimSpace(os.Getenv("AI_MODEL"))
	}

	// 自動推斷供應商類型（顯式指定或 OpenRouter URL / sk-or- 前綴優先鎖定為 OpenRouter）
	lowerURL := strings.ToLower(cfg.BaseURL)
	if cfg.Provider == "" {
		switch {
		case strings.Contains(lowerURL, "openrouter.ai") || strings.HasPrefix(cfg.APIKey, "sk-or-"):
			cfg.Provider = "openrouter"
		case strings.HasPrefix(cfg.APIKey, "AIza") || strings.Contains(lowerURL, "googleapis.com"):
			cfg.Provider = "gemini"
		case lowerURL == "" && strings.HasPrefix(strings.ToLower(cfg.Model), "gemini"):
			cfg.Provider = "gemini"
		case lowerURL != "" && !strings.Contains(lowerURL, "api.openai.com"):
			cfg.Provider = "custom"
		default:
			cfg.Provider = "openai"
		}
	}

	cfg.BaseURL = normalizeAIBaseURL(cfg.Provider, cfg.BaseURL)

	if cfg.Model == "" {
		switch cfg.Provider {
		case "openrouter":
			cfg.Model = "openai/gpt-4o-mini"
		case "gemini":
			cfg.Model = "gemini-2.5-flash"
		default:
			cfg.Model = "gpt-4o-mini"
		}
	} else if isNonTextGenerationModel(cfg.Model, "", nil) {
		cfg.Model = fallbackTextModelForProvider(cfg.Provider)
	}

	return cfg
}

// fallbackTextModelForProvider 回傳各供應商安全可用的文字／多模態對話模型，用於非文字模型自動回退
func fallbackTextModelForProvider(provider string) string {
	switch strings.ToLower(strings.TrimSpace(provider)) {
	case "openrouter":
		return "google/gemini-2.5-flash"
	case "gemini":
		return "gemini-2.5-flash"
	default:
		return "gpt-4o-mini"
	}
}

// isNonTextGenerationModel 判定模型是否為純音訊／音樂／生圖／生影片／向量嵌入／審核等不支援標準文字對話與結構化 JSON 輸出的模型
func isNonTextGenerationModel(modelID string, modality string, outputModalities []string) bool {
	if len(outputModalities) > 0 {
		hasText := false
		for _, m := range outputModalities {
			if strings.EqualFold(strings.TrimSpace(m), "text") {
				hasText = true
				break
			}
		}
		if !hasText {
			return true
		}
	}

	if idx := strings.Index(modality, "->"); idx >= 0 {
		outPart := strings.ToLower(strings.TrimSpace(modality[idx+2:]))
		if outPart != "" && !strings.Contains(outPart, "text") {
			return true
		}
	}

	lowerID := strings.ToLower(strings.TrimSpace(modelID))
	if lowerID == "" {
		return false
	}

	nonTextSubstrings := []string{
		"stable-diffusion",
		"dall-e",
		"text-embedding",
		"text-moderation",
		"gpt-image",
		"gpt-audio",
		"audio-preview",
	}
	for _, sub := range nonTextSubstrings {
		if strings.Contains(lowerID, sub) {
			return true
		}
	}

	tokens := strings.FieldsFunc(lowerID, func(r rune) bool {
		return r == '/' || r == '-' || r == '_' || r == '.' || r == ':'
	})
	for _, tok := range tokens {
		switch tok {
		case "lyria", "imagen", "veo", "whisper", "tts", "dalle", "midjourney", "flux",
			"sora", "kling", "suno", "udio", "music", "musicgen", "audiogen",
			"embedding", "embeddings", "embed", "rerank", "reranker", "moderation",
			"transcribe", "transcription", "speech", "sdxl", "realtime":
			return true
		}
	}

	return false
}

// HasWorkspaceBYOK 安全檢查指定工作區是否已設定 BYOK 金鑰（嚴格限工作區成員，絕不含伺服器環境變數回退）
func (h *AIHandler) HasWorkspaceBYOK(r *http.Request, wsID string) bool {
	if h == nil || wsID == "" || !isSafeDocID(wsID) {
		return false
	}

	userID := ""
	if r != nil {
		userID = strings.TrimSpace(auth.GetUserID(r))
	}

	var wsRole string
	if userID != "" {
		if r != nil {
			if ctxRole, ok := r.Context().Value(WorkspaceRoleKey).(string); ok && ctxRole != "" {
				wsRole = ctxRole
			}
		}
		if wsRole == "" {
			wsRole, _, _ = GetWorkspaceUserRole(h.DataDir, userID, wsID)
		}
	}

	metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	rUnlock := rLockWorkspace(h.DataDir, wsID)
	readErr := storage.ReadJSON(metaPath, &meta)
	rUnlock()
	if readErr != nil {
		return false
	}

	if userID != "" {
		if wsRole != "owner" && wsRole != "editor" && wsRole != "viewer" {
			return false
		}
	} else if strings.TrimSpace(meta.OwnerEmail) != "" && !isOrphanLocalEmail(meta.OwnerEmail) {
		return false
	}

	return strings.TrimSpace(meta.Settings.AIKey) != ""
}

func normalizeAIBaseURL(provider, raw string) string {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	trimmed = strings.TrimSuffix(trimmed, "/chat/completions")
	trimmed = strings.TrimSuffix(trimmed, "/models")
	trimmed = strings.TrimRight(trimmed, "/")

	switch provider {
	case "openrouter":
		if trimmed == "" || strings.EqualFold(trimmed, "https://openrouter.ai") || strings.EqualFold(trimmed, "https://openrouter.ai/api") {
			return openRouterDefaultBaseURL
		}
		return trimmed
	case "gemini":
		if trimmed == "" || strings.Contains(strings.ToLower(trimmed), "api.openai.com") {
			return geminiOpenAIBaseURL
		}
		if strings.Contains(strings.ToLower(trimmed), "generativelanguage.googleapis.com") && !strings.Contains(strings.ToLower(trimmed), "/openai") {
			return geminiOpenAIBaseURL
		}
		return trimmed
	default:
		if trimmed == "" {
			return openAIDefaultBaseURL
		}
		return trimmed
	}
}

func normalizeBaseURLForCompare(raw string) string {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	trimmed = strings.TrimSuffix(trimmed, "/chat/completions")
	trimmed = strings.TrimSuffix(trimmed, "/models")
	trimmed = strings.TrimRight(trimmed, "/")
	return strings.ToLower(trimmed)
}

// isTrustedEnvKeyBaseURL 判斷 BaseURL 是否允許回退取用伺服器環境變數 AI_API_KEY / OPENROUTER_API_KEY
func isTrustedEnvKeyBaseURL(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return true
	}
	norm := normalizeBaseURLForCompare(trimmed)
	if envBase := strings.TrimSpace(os.Getenv("AI_BASE_URL")); envBase != "" {
		if norm == normalizeBaseURLForCompare(envBase) {
			return true
		}
	}
	switch norm {
	case openAIDefaultBaseURL,
		openRouterDefaultBaseURL,
		"https://openrouter.ai/api",
		"https://openrouter.ai",
		"https://generativelanguage.googleapis.com",
		"https://generativelanguage.googleapis.com/v1beta",
		geminiOpenAIBaseURL:
		return true
	default:
		return false
	}
}

// isTrustedOfficialAIBaseURL 判斷 URL 是否嚴格屬於官方受信任 AI 網域白名單（防匿名公開代理濫用）
func isTrustedOfficialAIBaseURL(raw string) bool {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed == nil || !strings.EqualFold(parsed.Scheme, "https") || parsed.User != nil {
		return false
	}
	port := parsed.Port()
	if port != "" && port != "443" {
		return false
	}
	switch strings.ToLower(parsed.Hostname()) {
	case "api.openai.com", "openrouter.ai", "generativelanguage.googleapis.com":
		return true
	default:
		return false
	}
}

func isLoopbackURL(raw string) bool {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed == nil {
		return false
	}
	host := strings.ToLower(parsed.Hostname())
	if host == "localhost" {
		return true
	}
	if ip := net.ParseIP(host); ip != nil {
		return isLoopbackIP(ip)
	}
	return false
}

var forbiddenSSRFPrefixes = func() []netip.Prefix {
	cidrs := []string{
		"0.0.0.0/8",
		"10.0.0.0/8",
		"100.64.0.0/10",
		"127.0.0.0/8",
		"169.254.0.0/16",
		"172.16.0.0/12",
		"192.0.0.0/24",
		"192.0.2.0/24",
		"192.168.0.0/16",
		"198.18.0.0/15",
		"198.51.100.0/24",
		"203.0.113.0/24",
		"224.0.0.0/4",
		"240.0.0.0/4",
		"255.255.255.255/32",
		"::/128",
		"::1/128",
		"64:ff9b::/96",
		"100::/64",
		"2001:db8::/32",
		"fc00::/7",
		"fe80::/10",
		"ff00::/8",
	}
	out := make([]netip.Prefix, 0, len(cidrs))
	for _, c := range cidrs {
		out = append(out, netip.MustParsePrefix(c))
	}
	return out
}()

func isLoopbackIP(ip net.IP) bool {
	if ip == nil {
		return false
	}
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return false
	}
	return addr.Unmap().IsLoopback()
}

// isNonPublicIP 以 net/netip 搭配 addr.Unmap() 嚴格封鎖所有非公網 IP（含 IPv4-mapped IPv6、CGNAT 100.64.0.0/10、保留與文件網段）
func isNonPublicIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return true
	}
	addr = addr.Unmap()
	if !addr.IsValid() ||
		addr.IsLoopback() ||
		addr.IsPrivate() ||
		addr.IsLinkLocalUnicast() ||
		addr.IsLinkLocalMulticast() ||
		addr.IsInterfaceLocalMulticast() ||
		addr.IsMulticast() ||
		addr.IsUnspecified() {
		return true
	}
	for _, pfx := range forbiddenSSRFPrefixes {
		if pfx.Contains(addr) {
			return true
		}
	}
	return false
}

func isForbiddenIP(ip net.IP) bool {
	return isNonPublicIP(ip)
}

// validateExternalAIBaseURL 驗證外部 AI API URL 與解析後位址，阻斷 SSRF 探測內網或雲端 Metadata
func (h *AIHandler) validateExternalAIBaseURL(rawURL string) (*url.URL, error) {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || parsed == nil || parsed.Host == "" {
		return nil, fmt.Errorf("無效的 API Base URL")
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "https" && !(h.AllowLocalhostForTest && scheme == "http") && !(os.Getenv("ALLOW_LOCAL_AI_URL") == "true" && scheme == "http") {
		return nil, fmt.Errorf("API Base URL 僅允許 HTTPS 協定")
	}

	host := strings.ToLower(parsed.Hostname())
	if host == "" {
		return nil, fmt.Errorf("API Base URL 缺少有效主機名稱")
	}
	if host == "metadata.google.internal" || strings.HasSuffix(host, ".internal") {
		return nil, fmt.Errorf("禁止存取內部網路主機")
	}

	allowLocal := h.AllowLocalhostForTest || os.Getenv("ALLOW_LOCAL_AI_URL") == "true"
	if ip := net.ParseIP(host); ip != nil {
		if isForbiddenIP(ip) && !(allowLocal && isLoopbackIP(ip)) {
			return nil, fmt.Errorf("禁止存取私有或保留 IP 位址")
		}
	} else if host == "localhost" && !allowLocal {
		return nil, fmt.Errorf("禁止在正式環境存取 localhost")
	}

	return parsed, nil
}

func (h *AIHandler) newSafeHTTPClient(timeout time.Duration) *http.Client {
	allowLocal := h.AllowLocalhostForTest || os.Getenv("ALLOW_LOCAL_AI_URL") == "true"
	dialer := &net.Dialer{
		Timeout:   10 * time.Second,
		KeepAlive: 30 * time.Second,
		Control: func(network, address string, c syscall.RawConn) error {
			host, _, err := net.SplitHostPort(address)
			if err != nil {
				return err
			}
			ip := net.ParseIP(host)
			if ip == nil {
				return fmt.Errorf("無法解析 IP 位址")
			}
			if isForbiddenIP(ip) && !(allowLocal && isLoopbackIP(ip)) {
				return fmt.Errorf("拒絕連線至受限制的內網 IP: %s", host)
			}
			return nil
		},
	}

	transport := &http.Transport{
		DialContext:           dialer.DialContext,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: timeout,
		IdleConnTimeout:       15 * time.Second,
	}

	return &http.Client{
		Timeout:   timeout,
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 3 {
				return fmt.Errorf("過多重新導向")
			}
			req.Header.Del("Authorization")
			req.Header.Del("Cookie")
			_, err := h.validateExternalAIBaseURL(req.URL.String())
			return err
		},
	}
}

func setOpenRouterHeaders(req *http.Request, r *http.Request) {
	referer := "https://nraft.do"
	if r != nil {
		if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
			referer = origin
		}
	}
	req.Header.Set("HTTP-Referer", referer)
	req.Header.Set("X-Title", "Nraft.do")
}

func extractUpstreamErrorMessage(statusCode int, body []byte) string {
	var errPayload struct {
		Error interface{} `json:"error"`
		Msg   string      `json:"message"`
	}
	if json.Unmarshal(body, &errPayload) == nil {
		switch v := errPayload.Error.(type) {
		case string:
			if strings.TrimSpace(v) != "" {
				return v
			}
		case map[string]interface{}:
			if msg, ok := v["message"].(string); ok && strings.TrimSpace(msg) != "" {
				return msg
			}
		}
		if strings.TrimSpace(errPayload.Msg) != "" {
			return errPayload.Msg
		}
	}
	raw := strings.TrimSpace(string(body))
	if len(raw) > 280 {
		raw = raw[:280] + "..."
	}
	if raw != "" {
		return raw
	}
	return http.StatusText(statusCode)
}

func writeAIErrorJSON(w http.ResponseWriter, status int, msg string, upstream bool) {
	if status < 400 || status > 599 {
		status = http.StatusBadGateway
	}
	w.Header().Set("Content-Type", "application/json")
	if upstream {
		w.Header().Set("X-AI-Upstream-Error", "1")
	}
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"error":          msg,
		"upstreamStatus": status,
	})
}

func formatPricePerMillion(perTokenStr string) (string, bool) {
	trimmed := strings.TrimSpace(perTokenStr)
	if trimmed == "" {
		return "", false
	}
	val, err := strconv.ParseFloat(trimmed, 64)
	if err != nil || val < 0 {
		return "", false
	}
	if val == 0 {
		return "$0", true
	}
	perMillion := val * 1_000_000
	if perMillion >= 10 {
		return fmt.Sprintf("$%.2f", perMillion), false
	}
	if perMillion >= 0.01 {
		return fmt.Sprintf("$%.3g", perMillion), false
	}
	return fmt.Sprintf("$%.4f", perMillion), false
}

// FetchModels 即時獲取指定供應商（特別是 OpenRouter）當前可用模型與支援參數欄位
func (h *AIHandler) FetchModels(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")

	var req AIModelsRequest
	if r.Body != nil {
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil && err != io.EOF {
			writeAIErrorJSON(w, http.StatusBadRequest, "無效的模型查詢請求格式", false)
			return
		}
	}

	reqBaseURL := strings.TrimSpace(req.BaseURL)
	userID := strings.TrimSpace(auth.GetUserID(r))
	if userID == "" && reqBaseURL != "" {
		if _, err := h.validateExternalAIBaseURL(reqBaseURL); err != nil {
			writeAIErrorJSON(w, http.StatusBadRequest, err.Error(), false)
			return
		}
		if !isTrustedOfficialAIBaseURL(reqBaseURL) && !(h.AllowLocalhostForTest && isLoopbackURL(reqBaseURL)) {
			writeAIErrorJSON(w, http.StatusUnauthorized, "匿名公開 AI 端點禁止自訂外部 Base URL，請先登入後使用", false)
			return
		}
	}

	resolved := h.resolveAIConfig(r, wsID, AIChatRequest{
		Provider: req.Provider,
		APIKey:   req.APIKey,
		BaseURL:  req.BaseURL,
	})

	if _, err := h.validateExternalAIBaseURL(resolved.BaseURL); err != nil {
		writeAIErrorJSON(w, http.StatusBadRequest, err.Error(), false)
		return
	}

	modelsURL := strings.TrimRight(resolved.BaseURL, "/") + "/models"
	client := h.newSafeHTTPClient(15 * time.Second)
	defer client.CloseIdleConnections()

	apiReq, err := http.NewRequestWithContext(r.Context(), "GET", modelsURL, nil)
	if err != nil {
		writeAIErrorJSON(w, http.StatusBadRequest, fmt.Sprintf("建立模型查詢請求失敗: %v", err), false)
		return
	}
	if resolved.APIKey != "" {
		apiReq.Header.Set("Authorization", "Bearer "+resolved.APIKey)
	}
	apiReq.Header.Set("Accept", "application/json")
	if resolved.Provider == "openrouter" {
		setOpenRouterHeaders(apiReq, r)
	}

	resp, err := client.Do(apiReq)
	if err != nil {
		writeAIErrorJSON(w, http.StatusBadGateway, fmt.Sprintf("無法連線至 %s 取得可用模型: %v", resolved.BaseURL, err), true)
		return
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 12*1024*1024))
	if err != nil {
		writeAIErrorJSON(w, http.StatusBadGateway, "讀取模型列表回應失敗", true)
		return
	}

	if resp.StatusCode != http.StatusOK {
		upstreamMsg := extractUpstreamErrorMessage(resp.StatusCode, body)
		writeAIErrorJSON(w, resp.StatusCode, fmt.Sprintf("獲取模型失敗 (HTTP %d): %s", resp.StatusCode, upstreamMsg), true)
		return
	}

	var parsed struct {
		Data []struct {
			ID            string `json:"id"`
			Name          string `json:"name"`
			Description   string `json:"description"`
			ContextLength int    `json:"context_length"`
			Architecture  *struct {
				Modality         string   `json:"modality"`
				InputModalities  []string `json:"input_modalities"`
				OutputModalities []string `json:"output_modalities"`
			} `json:"architecture"`
			Pricing *struct {
				Prompt     string `json:"prompt"`
				Completion string `json:"completion"`
			} `json:"pricing"`
			TopProvider *struct {
				ContextLength       int `json:"context_length"`
				MaxCompletionTokens int `json:"max_completion_tokens"`
			} `json:"top_provider"`
			SupportedParameters []string               `json:"supported_parameters"`
			DefaultParameters   map[string]interface{} `json:"default_parameters"`
		} `json:"data"`
	}

	if err := json.Unmarshal(body, &parsed); err != nil {
		writeAIErrorJSON(w, http.StatusBadGateway, "無法解析供應商回傳的模型格式", true)
		return
	}

	models := make([]AIModelOption, 0, len(parsed.Data))
	for _, item := range parsed.Data {
		id := strings.TrimSpace(item.ID)
		if id == "" {
			continue
		}
		var itemModality string
		var itemOutModalities []string
		if item.Architecture != nil {
			itemModality = item.Architecture.Modality
			itemOutModalities = item.Architecture.OutputModalities
		}
		// 過濾純音樂（如 google/lyria-4）、生圖、生影片、向量嵌入等非文字生成模型，避免聊天與結構化 AI 誤選報錯
		if isNonTextGenerationModel(id, itemModality, itemOutModalities) {
			continue
		}
		displayName := strings.TrimSpace(item.Name)
		if displayName == "" {
			displayName = id
		}
		ctxLen := item.ContextLength
		if ctxLen == 0 && item.TopProvider != nil {
			ctxLen = item.TopProvider.ContextLength
		}
		maxOut := 0
		if item.TopProvider != nil {
			maxOut = item.TopProvider.MaxCompletionTokens
		}

		opt := AIModelOption{
			ID:                  id,
			Name:                displayName,
			Description:         strings.TrimSpace(item.Description),
			ContextLength:       ctxLen,
			MaxCompletionTokens: maxOut,
			SupportedParameters: item.SupportedParameters,
			DefaultParameters:   item.DefaultParameters,
		}
		if item.Architecture != nil {
			opt.Modality = item.Architecture.Modality
			opt.InputModalities = item.Architecture.InputModalities
			opt.OutputModalities = item.Architecture.OutputModalities
		}
		if item.Pricing != nil {
			pStr, pFree := formatPricePerMillion(item.Pricing.Prompt)
			cStr, cFree := formatPricePerMillion(item.Pricing.Completion)
			if pStr != "" || cStr != "" {
				opt.Pricing = &AIModelPricing{
					PromptPerMillion:     pStr,
					CompletionPerMillion: cStr,
					IsFree:               (pFree && cFree) || strings.HasSuffix(strings.ToLower(id), ":free"),
				}
			}
		} else if strings.HasSuffix(strings.ToLower(id), ":free") {
			opt.Pricing = &AIModelPricing{
				PromptPerMillion:     "$0",
				CompletionPerMillion: "$0",
				IsFree:               true,
			}
		}

		models = append(models, opt)
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"provider": resolved.Provider,
			"baseUrl":  resolved.BaseURL,
			"count":    len(models),
			"models":   models,
		},
	})
}

const (
	aiMaxSubDocDepth   = 4
	aiMaxSubDocsPerDoc = 30
	aiMaxContextRunes  = 120000
)

func extractAITableLines(meta map[string]interface{}) []string {
	if meta == nil {
		return nil
	}
	var lines []string
	var headers []interface{}
	if h, ok := meta["tableHeaders"].([]interface{}); ok && len(h) > 0 {
		headers = h
	} else if td, ok := meta["tableData"].([]interface{}); ok && len(td) > 0 {
		if row0, ok := td[0].([]interface{}); ok {
			headers = row0
		}
	}
	if len(headers) > 0 {
		cols := make([]string, 0, len(headers))
		hasVal := false
		for _, hVal := range headers {
			s := strings.TrimSpace(fmt.Sprint(hVal))
			if s != "" && s != "<nil>" {
				hasVal = true
			}
			cols = append(cols, s)
		}
		if hasVal {
			lines = append(lines, strings.Join(cols, " | "))
		}
	}

	var rows []interface{}
	if r, ok := meta["tableRows"].([]interface{}); ok && len(r) > 0 {
		rows = r
	} else if td, ok := meta["tableData"].([]interface{}); ok && len(td) > 1 {
		rows = td[1:]
	} else if r, ok := meta["rows"].([]interface{}); ok && len(r) > 0 {
		rows = r
	}
	for _, rVal := range rows {
		if rowSlice, ok := rVal.([]interface{}); ok {
			cells := make([]string, 0, len(rowSlice))
			hasVal := false
			for _, cVal := range rowSlice {
				s := strings.TrimSpace(fmt.Sprint(cVal))
				if s != "" && s != "<nil>" {
					hasVal = true
				}
				cells = append(cells, s)
			}
			if hasVal {
				lines = append(lines, strings.Join(cells, " | "))
			}
		}
	}
	return lines
}

func (h *AIHandler) extractDocTextWithActiveSubDocs(
	wsID string,
	doc model.Document,
	rawDocMeta map[string]model.DocSummary,
	visibleDocMeta map[string]model.DocSummary,
	isWorkspaceMember bool,
	depth int,
	visited map[string]bool,
	subDocBudget *int,
) string {
	var bodyLines []string
	for _, b := range doc.Blocks {
		if b.Type == "table" {
			bodyLines = append(bodyLines, extractAITableLines(b.Meta)...)
			continue
		}
		if b.Type == "kanban" {
			bodyLines = append(bodyLines, extractKanbanTextLines(b)...)
			continue
		}

		grp := ""
		if b.Meta != nil {
			grp, _ = b.Meta["group"].(string)
		}
		isCardOrPage := isSubDocCarrierBlock(b)
		if isCardOrPage {
			subID := ""
			cardTitle := ""
			cardExcerpt := ""
			if b.Meta != nil {
				subID, _ = b.Meta["subDocId"].(string)
				subID = strings.TrimSpace(subID)
				cardTitle, _ = b.Meta["cardTitle"].(string)
				cardExcerpt, _ = b.Meta["cardExcerpt"].(string)
			}

			var subDoc model.Document
			hasActiveSubDoc := false
			subAllowedForTitle := false
			if isSafeDocID(subID) && subID != doc.ID && !visited[subID] && depth < aiMaxSubDocDepth && *subDocBudget > 0 {
				rawSummary, rawSummaryExists := rawDocMeta[subID]
				if !rawSummaryExists || rawSummary.DeletedAt == 0 {
					subPath := filepath.Join(h.DataDir, "workspaces", wsID, "docs", subID+".json")
					if storage.ReadJSON(subPath, &subDoc) == nil && subDoc.DeletedAt == 0 {
						// 權限防護：非工作區成員（單篇外部協作者）僅能讀取已明確授權文件，或直屬於當前授權父樹的子頁，
						// 嚴格禁止藉由任意 subDocId 偷窺工作區內其他未授權頂層文件或他人文件之子頁。
						canAccessSub := isWorkspaceMember
						if !canAccessSub {
							if _, visible := visibleDocMeta[subID]; visible {
								canAccessSub = true
							} else {
								subParent := strings.TrimSpace(subDoc.ParentDocID)
								if subParent == "" && rawSummaryExists {
									subParent = strings.TrimSpace(rawSummary.ParentDocID)
								}
								if subParent == doc.ID || (subParent == "" && (subDoc.IsSubDoc || (rawSummaryExists && rawSummary.IsSubDoc))) {
									canAccessSub = true
								}
							}
						}
						if canAccessSub {
							hasActiveSubDoc = true
							subAllowedForTitle = true
						}
					}
				}
			}

			resolvedTitle := ""
			if hasActiveSubDoc && !isPlaceholderCardTitle(subDoc.Title) {
				resolvedTitle = strings.TrimSpace(subDoc.Title)
			} else if isSafeDocID(subID) && (isWorkspaceMember || subAllowedForTitle) {
				if summary, ok := rawDocMeta[subID]; ok && summary.DeletedAt == 0 && !isPlaceholderCardTitle(summary.Title) {
					resolvedTitle = strings.TrimSpace(summary.Title)
				}
			}
			if resolvedTitle == "" && !isPlaceholderCardTitle(cardTitle) {
				resolvedTitle = strings.TrimSpace(cardTitle)
			}
			if resolvedTitle == "" && !isPlaceholderCardTitle(b.Content) {
				resolvedTitle = strings.TrimSpace(b.Content)
			}

			label := "卡片"
			if b.Type == "todo" {
				label = "任務詳情"
			} else if b.Type == "page" || grp == "page" {
				label = "子頁面"
			}

			subBody := ""
			if hasActiveSubDoc {
				visited[subID] = true
				*subDocBudget--
				subBody = h.extractDocTextWithActiveSubDocs(wsID, subDoc, rawDocMeta, visibleDocMeta, isWorkspaceMember, depth+1, visited, subDocBudget)
			}

			if subBody != "" {
				headerTitle := resolvedTitle
				if headerTitle == "" {
					headerTitle = label
				}
				bodyLines = append(bodyLines, fmt.Sprintf("[%s] %s", label, headerTitle))
				for _, subLine := range strings.Split(subBody, "\n") {
					if strings.TrimSpace(subLine) != "" {
						bodyLines = append(bodyLines, "  > "+subLine)
					}
				}
			} else if resolvedTitle != "" {
				excerptPart := ""
				if !isPlaceholderCardExcerpt(cardExcerpt) {
					excerptPart = fmt.Sprintf(" (%s)", strings.TrimSpace(cardExcerpt))
				}
				bodyLines = append(bodyLines, fmt.Sprintf("[%s] %s%s", label, resolvedTitle, excerptPart))
			}
			continue
		}

		content := strings.TrimSpace(b.Content)
		if content != "" {
			bodyLines = append(bodyLines, content)
		}
	}
	return strings.Join(bodyLines, "\n")
}

// buildWorkspaceAIContext 在通過權限過濾的前提下，僅從頂層活躍文件建立知識庫上下文，
// 並將每篇頂層文件內嵌的活躍卡片／子頁面內文附掛於對應母文件下（不增加頂層文件篇數）。
func (h *AIHandler) buildWorkspaceAIContext(r *http.Request, wsID string) (string, int, string, bool) {
	if !isSafeDocID(wsID) {
		return "", 0, "", false
	}

	userID := auth.GetUserID(r)
	var wsRole, userEmail string
	if userID != "" {
		wsRole, userEmail, _ = GetWorkspaceUserRole(h.DataDir, userID, wsID)
	}

	rUnlock := rLockWorkspace(h.DataDir, wsID)
	defer rUnlock()

	metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
	var rawMeta model.WorkspaceMeta
	if err := storage.ReadJSON(metaPath, &rawMeta); err != nil {
		return "", 0, "", false
	}

	visibleMeta := rawMeta
	isWorkspaceMember := true
	if userID != "" {
		filtered, allowed := FilterMetaForUser(h.DataDir, wsID, wsRole, userEmail, rawMeta)
		if !allowed {
			return "", 0, "", false
		}
		visibleMeta = filtered
		isWorkspaceMember = wsRole == "owner" || wsRole == "editor" || wsRole == "viewer"
	} else if strings.TrimSpace(rawMeta.OwnerEmail) != "" && !isOrphanLocalEmail(rawMeta.OwnerEmail) {
		// 具有真實擁有者的工作區禁止匿名回退掃描
		return "", 0, "", false
	}

	// 1. 讀取所有可見且活躍的文件實體，同時收集被引用的 subDocId 集合以過濾未標記舊子頁
	loadedDocs := make(map[string]model.Document)
	referencedSubIDs := make(map[string]bool)
	for docID, summary := range visibleMeta.DocMeta {
		if !isSafeDocID(docID) || summary.DeletedAt > 0 || summary.IsTask {
			continue
		}
		docPath := filepath.Join(h.DataDir, "workspaces", wsID, "docs", docID+".json")
		var d model.Document
		if err := storage.ReadJSON(docPath, &d); err != nil {
			continue
		}
		if d.DeletedAt > 0 || d.IsTask {
			continue
		}
		loadedDocs[docID] = d
		for _, subID := range extractBlockSubDocIDs(d) {
			referencedSubIDs[subID] = true
		}
	}

	// 2. 篩選出頂層活躍文件（排除軟刪除、任務、isSubDoc / parentDocId 及被引用之 subDocId）
	var topDocs []model.Document
	for docID, summary := range visibleMeta.DocMeta {
		if summary.DeletedAt > 0 || summary.IsTask || summary.IsSubDoc || strings.TrimSpace(summary.ParentDocID) != "" {
			continue
		}
		if referencedSubIDs[docID] {
			continue
		}
		d, ok := loadedDocs[docID]
		if !ok {
			continue
		}
		if d.DeletedAt > 0 || d.IsTask || d.IsSubDoc || strings.TrimSpace(d.ParentDocID) != "" {
			continue
		}
		topDocs = append(topDocs, d)
	}

	if len(topDocs) == 0 {
		return "", 0, strings.TrimSpace(visibleMeta.Name), true
	}

	sort.Slice(topDocs, func(i, j int) bool {
		if topDocs[i].UpdatedAt != topDocs[j].UpdatedAt {
			return topDocs[i].UpdatedAt > topDocs[j].UpdatedAt
		}
		return topDocs[i].ID < topDocs[j].ID
	})

	docSections := make([]string, 0, len(topDocs))
	for _, d := range topDocs {
		visited := map[string]bool{d.ID: true}
		budget := aiMaxSubDocsPerDoc
		body := h.extractDocTextWithActiveSubDocs(wsID, d, rawMeta.DocMeta, visibleMeta.DocMeta, isWorkspaceMember, 0, visited, &budget)
		title := strings.TrimSpace(d.Title)
		if title == "" {
			title = "未命名文件"
		}
		if strings.TrimSpace(body) != "" {
			docSections = append(docSections, fmt.Sprintf("【文件《%s》】：\n%s", title, body))
		} else {
			docSections = append(docSections, fmt.Sprintf("【文件《%s》】：\n（目前沒有內容）", title))
		}
	}

	joined := strings.Join(docSections, "\n\n")
	runes := []rune(joined)
	if len(runes) > aiMaxContextRunes {
		joined = string(runes[:aiMaxContextRunes]) + "\n\n（…上下文超過長度上限，已自動截斷其餘內容…）"
	}

	return joined, len(topDocs), strings.TrimSpace(visibleMeta.Name), true
}

func (h *AIHandler) StreamChat(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")

	var req AIChatRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 24*1024*1024)).Decode(&req); err != nil {
		http.Error(w, `{"error":"Invalid payload"}`, http.StatusBadRequest)
		return
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, `{"error":"Streaming not supported by server"}`, http.StatusInternalServerError)
		return
	}

	currentImages, imgErr := sanitizeAIImages(req.Images, aiMaxImagesPerMessage)
	if imgErr != nil {
		writeAIErrorJSON(w, http.StatusBadRequest, imgErr.Error(), false)
		return
	}

	historyTurns, histErr := normalizeAIHistoryTurns(req.History, aiMaxTotalRequestImages-len(currentImages))
	if histErr != nil {
		writeAIErrorJSON(w, http.StatusBadRequest, histErr.Error(), false)
		return
	}

	// 0. 嚴格收緊工作區上下文回退條件：
	//    僅在明確請求 workspace 上下文（或舊版未指定具體單篇標題的全域請求）且 DocText 為空時，
	//    才透過 FilterMetaForUser 權限過濾與頂層活躍文件規則組裝上下文，避免空白單篇文件誤掃全工作區。
	scope := strings.ToLower(strings.TrimSpace(req.ContextScope))
	trimmedTitle := strings.TrimSpace(req.DocTitle)
	allowWorkspaceFallback := wsID != "" &&
		strings.TrimSpace(req.DocText) == "" &&
		(scope == "workspace" || (scope == "" && (trimmedTitle == "" || trimmedTitle == "全域知識庫")))

	if allowWorkspaceFallback {
		if ctxText, topCount, wsName, allowed := h.buildWorkspaceAIContext(r, wsID); allowed && topCount > 0 {
			req.DocText = ctxText
			if trimmedTitle == "" || trimmedTitle == "全域知識庫" {
				if wsName != "" {
					req.DocTitle = fmt.Sprintf("%s (%d 篇文件)", wsName, topCount)
				} else {
					req.DocTitle = fmt.Sprintf("知識庫 (%d 篇文件)", topCount)
				}
			}
		}
	}

	reqBaseURL := strings.TrimSpace(req.BaseURL)
	userID := strings.TrimSpace(auth.GetUserID(r))
	if userID == "" && reqBaseURL != "" {
		if _, err := h.validateExternalAIBaseURL(reqBaseURL); err != nil {
			writeAIErrorJSON(w, http.StatusBadRequest, err.Error(), false)
			return
		}
		if !isTrustedOfficialAIBaseURL(reqBaseURL) && !(h.AllowLocalhostForTest && isLoopbackURL(reqBaseURL)) {
			writeAIErrorJSON(w, http.StatusUnauthorized, "匿名公開 AI 端點禁止自訂外部 Base URL，請先登入後使用", false)
			return
		}
	}

	// 1. 解析完整 AI 配置（優先順序：請求自帶 > 授權工作區設定 > 已認證環境變數）
	cfg := h.resolveAIConfig(r, wsID, req)

	// 若未配置任何外部 API Key，啟用內建離線智慧分析模式
	if cfg.APIKey == "" {
		streamBuiltinNraftAI(w, flusher, req)
		return
	}

	if _, err := h.validateExternalAIBaseURL(cfg.BaseURL); err != nil {
		writeAIErrorJSON(w, http.StatusBadRequest, err.Error(), false)
		return
	}

	// 2. 構建 System Prompt、多輪對話歷史與當前使用者提問
	actionSystemPrompt := "你是 Nraft.do 知識庫的專業 AI 寫作與分析助理。請一律使用繁體中文清晰回答，善用 Markdown 標題與清單結構。"
	switch req.Action {
	case "summarize":
		actionSystemPrompt = "你是專業的文字摘要助理。請將使用者提供的內容精確提煉為結構化核心要點與關鍵結論，條理分明。"
	case "rewrite":
		actionSystemPrompt = "你是專業的文字重構編輯。請優化使用者的文句表達，使其邏輯清晰、文字精煉專業，並保持原意。"
	case "continue":
		actionSystemPrompt = "你是文章續寫助理。請根據現有文章脈絡自然向下延伸內容，保持語調與格式一致。"
	case "grammar":
		actionSystemPrompt = "你是專業校對編輯。請修正文中的錯別字、語病與標點符號，並提升專業可讀性。"
	case "action_items":
		actionSystemPrompt = "你是專案管理助理。請從文件中提取具體可執行的待辦事項，使用 `- [ ]` Markdown 清單格式輸出。"
	case "brainstorm":
		actionSystemPrompt = "你是創意策略顧問。請根據目前文件主題發散出 5 個具深度與創意的延伸構想與執行方向。"
	case "translate":
		actionSystemPrompt = "你是專業翻譯員。請根據使用者指示將內容精準翻譯為地道流暢的目標語言。"
	case "qa":
		actionSystemPrompt = "請根據目前文件內容與使用者的提問給予精準切題、結構清晰的解答。"
	}
	systemPrompt := actionSystemPrompt
	if cfg.SystemPrompt != "" {
		systemPrompt = cfg.SystemPrompt + "\n\n【當前任務指令】\n" + actionSystemPrompt
	}

	effectivePrompt := strings.TrimSpace(req.Prompt)
	if effectivePrompt == "" && len(currentImages) > 0 {
		effectivePrompt = "請仔細觀察並分析我上傳的圖片內容，以繁體中文清楚說明重點。"
	} else {
		effectivePrompt = req.Prompt
	}

	userContent := effectivePrompt
	if strings.TrimSpace(req.DocText) != "" {
		userContent = fmt.Sprintf("【文件標題】：%s\n【文件內容】：\n%s\n\n【使用者指示】：\n%s", req.DocTitle, req.DocText, effectivePrompt)
	}

	messages := []map[string]interface{}{
		{"role": "system", "content": systemPrompt},
	}
	for _, turn := range historyTurns {
		messages = append(messages, map[string]interface{}{
			"role":    turn.Role,
			"content": buildOpenAICompatibleContent(turn.Text, turn.Images),
		})
	}
	messages = append(messages, map[string]interface{}{
		"role":    "user",
		"content": buildOpenAICompatibleContent(userContent, currentImages),
	})

	client := h.newSafeHTTPClient(60 * time.Second)
	defer client.CloseIdleConnections()

	// Gemini 原生 Key (非 OpenRouter) 嘗試 Gemini 原生串流端點：
	// 若為預設 Google 端點則嘗試候選快速模型；若為用戶自訂合法代理 baseUrl，尊重該 baseUrl（若代理僅支援 OpenAI 相容協議則自動回退至下方 /chat/completions）。
	isDefaultGeminiOrigin := strings.Contains(strings.ToLower(cfg.BaseURL), "generativelanguage.googleapis.com")
	hasTestNativeOrigin := h.AllowLocalhostForTest && strings.TrimSpace(h.geminiNativeOriginForTest) != ""
	if cfg.Provider == "gemini" && strings.HasPrefix(cfg.APIKey, "AIza") {
		geminiTurns := append([]normalizedAIChatTurn{}, historyTurns...)
		geminiTurns = append(geminiTurns, normalizedAIChatTurn{
			Role:   "user",
			Text:   userContent,
			Images: currentImages,
		})
		cleanModel := strings.TrimPrefix(cfg.Model, "models/")
		candidateModels := []string{}
		if cleanModel != "" {
			candidateModels = append(candidateModels, cleanModel)
		}
		if isDefaultGeminiOrigin || hasTestNativeOrigin {
			for _, fastM := range []string{"gemini-2.5-flash", "gemini-2.0-flash"} {
				if !strings.EqualFold(cleanModel, fastM) {
					candidateModels = append(candidateModels, fastM)
				}
			}
		}
		for _, tryModel := range candidateModels {
			if h.streamGeminiNativeSSE(w, r, flusher, client, cfg.BaseURL, cfg.APIKey, tryModel, systemPrompt, geminiTurns) {
				return
			}
		}
	}

	targetURL := strings.TrimRight(cfg.BaseURL, "/") + "/chat/completions"
	payload := map[string]interface{}{
		"model":    cfg.Model,
		"messages": messages,
		"stream":   true,
	}
	// 依使用者配置注入模型執行參數
	if cfg.Temperature != nil && *cfg.Temperature >= 0 && *cfg.Temperature <= 2 {
		payload["temperature"] = *cfg.Temperature
	}
	if cfg.MaxTokens != nil && *cfg.MaxTokens > 0 {
		payload["max_tokens"] = *cfg.MaxTokens
	}
	if cfg.TopP != nil && *cfg.TopP > 0 && *cfg.TopP <= 1 {
		payload["top_p"] = *cfg.TopP
	}
	if cfg.ReasoningEffort == "low" || cfg.ReasoningEffort == "medium" || cfg.ReasoningEffort == "high" {
		if cfg.Provider == "openrouter" {
			payload["reasoning"] = map[string]string{"effort": cfg.ReasoningEffort}
		} else {
			payload["reasoning_effort"] = cfg.ReasoningEffort
		}
	}

	payloadBytes, _ := json.Marshal(payload)
	apiReq, err := http.NewRequestWithContext(r.Context(), "POST", targetURL, bytes.NewReader(payloadBytes))
	if err != nil {
		writeAIErrorJSON(w, http.StatusBadRequest, fmt.Sprintf("建立 AI API 請求失敗: %v", err), false)
		return
	}
	apiReq.Header.Set("Authorization", "Bearer "+cfg.APIKey)
	apiReq.Header.Set("Content-Type", "application/json")
	if cfg.Provider == "openrouter" {
		setOpenRouterHeaders(apiReq, r)
	}

	resp, err := client.Do(apiReq)
	if err != nil {
		writeAIErrorJSON(w, http.StatusBadGateway, fmt.Sprintf("無法連線至 AI 供應商 (%s): %v", cfg.BaseURL, err), true)
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		errBody, _ := io.ReadAll(io.LimitReader(resp.Body, 32*1024))
		errMsg := extractUpstreamErrorMessage(resp.StatusCode, errBody)
		writeAIErrorJSON(w, resp.StatusCode, fmt.Sprintf("AI API 呼叫失敗 (HTTP %d / %s): %s", resp.StatusCode, cfg.Model, errMsg), true)
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.WriteHeader(http.StatusOK)

	const maxSSELineBytes = 2 * 1024 * 1024 // 單行 SSE 上限 2MB，防惡意無換行大封包耗盡記憶體
	reader := bufio.NewReaderSize(resp.Body, 64*1024)
	for {
		line, readErr := readSSELineLimited(reader, maxSSELineBytes)
		if len(line) > 0 {
			trimmed := bytes.TrimSpace(line)
			// 過濾 OpenRouter SSE keepalive 註解行 (例如 ": OPENROUTER PROCESSING") 避免干擾資料流
			if len(trimmed) > 0 && trimmed[0] != ':' {
				_, _ = w.Write(line)
				flusher.Flush()
			}
		}
		if readErr != nil {
			break
		}
	}
}

// readSSELineLimited 帶單行位元組上限讀取一行 SSE 資料，避免上游傳送無換行超大封包引發 OOM
func readSSELineLimited(r *bufio.Reader, maxBytes int) ([]byte, error) {
	var line []byte
	for {
		frag, err := r.ReadSlice('\n')
		if len(line)+len(frag) > maxBytes {
			return nil, fmt.Errorf("SSE line exceeds limit (%d bytes)", maxBytes)
		}
		line = append(line, frag...)
		if err != bufio.ErrBufferFull {
			return line, err
		}
	}
}

const (
	aiMaxImagesPerMessage   = 4
	aiMaxTotalRequestImages = 12
	aiMaxImageBase64Chars   = 7 * 1024 * 1024 // 約對應 5MB 原始二進位圖片
)

type parsedAIImage struct {
	MimeType   string
	Base64Data string
	DataURL    string
}

type normalizedAIChatTurn struct {
	Role   string
	Text   string
	Images []parsedAIImage
}

// parseSafeAIDataURLImage 嚴格校驗並標準化 Data URL Base64 圖片（阻斷 SSRF URL 與 SVG/HTML 等非預期內容）
func parseSafeAIDataURLImage(raw string) (parsedAIImage, error) {
	trimmed := strings.TrimSpace(raw)
	if !strings.HasPrefix(trimmed, "data:") {
		return parsedAIImage{}, fmt.Errorf("僅支援安全的 Base64 Data URL 圖片格式")
	}
	commaIdx := strings.IndexByte(trimmed, ',')
	if commaIdx <= 5 {
		return parsedAIImage{}, fmt.Errorf("無效的圖片資料格式")
	}
	header := trimmed[5:commaIdx]
	payload := strings.TrimSpace(trimmed[commaIdx+1:])
	if payload == "" || len(payload) > aiMaxImageBase64Chars {
		return parsedAIImage{}, fmt.Errorf("圖片資料為空或超過單張大小上限")
	}

	parts := strings.Split(header, ";")
	mimeType := strings.ToLower(strings.TrimSpace(parts[0]))
	hasBase64 := false
	for _, p := range parts[1:] {
		if strings.EqualFold(strings.TrimSpace(p), "base64") {
			hasBase64 = true
			break
		}
	}
	if !hasBase64 {
		return parsedAIImage{}, fmt.Errorf("圖片必須為 Base64 編碼格式")
	}

	switch mimeType {
	case "image/jpg":
		mimeType = "image/jpeg"
	case "image/png", "image/jpeg", "image/webp", "image/gif":
	default:
		return parsedAIImage{}, fmt.Errorf("不支援的圖片格式 (%s)，僅支援 PNG、JPEG、WebP 或 GIF", mimeType)
	}

	cleanB64 := strings.NewReplacer("\r", "", "\n", "", " ", "").Replace(payload)
	if _, err := base64.StdEncoding.DecodeString(cleanB64); err != nil {
		if _, rawErr := base64.RawStdEncoding.DecodeString(cleanB64); rawErr != nil {
			return parsedAIImage{}, fmt.Errorf("圖片 Base64 編碼無效")
		}
	}

	return parsedAIImage{
		MimeType:   mimeType,
		Base64Data: cleanB64,
		DataURL:    "data:" + mimeType + ";base64," + cleanB64,
	}, nil
}

func sanitizeAIImages(raw []string, maxCount int) ([]parsedAIImage, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	if len(raw) > maxCount {
		return nil, fmt.Errorf("單則訊息最多僅能附帶 %d 張圖片", maxCount)
	}
	res := make([]parsedAIImage, 0, len(raw))
	for _, item := range raw {
		if strings.TrimSpace(item) == "" {
			continue
		}
		parsed, err := parseSafeAIDataURLImage(item)
		if err != nil {
			return nil, err
		}
		res = append(res, parsed)
	}
	return res, nil
}

func normalizeAIHistoryTurns(history []AIChatHistoryMessage, maxTotalImages int) ([]normalizedAIChatTurn, error) {
	if len(history) == 0 {
		return nil, nil
	}
	if len(history) > 8 {
		history = history[len(history)-8:]
	}

	turns := make([]normalizedAIChatTurn, 0, len(history))
	for _, hMsg := range history {
		role := strings.ToLower(strings.TrimSpace(hMsg.Role))
		if role == "ai" {
			role = "assistant"
		}
		if role != "user" && role != "assistant" {
			continue
		}
		content := strings.TrimSpace(hMsg.Content)
		imgs, err := sanitizeAIImages(hMsg.Images, aiMaxImagesPerMessage)
		if err != nil {
			return nil, err
		}
		if content == "" && len(imgs) == 0 {
			continue
		}
		turns = append(turns, normalizedAIChatTurn{
			Role:   role,
			Text:   content,
			Images: imgs,
		})
	}

	// 由最新歷史輪次往回保留圖片，確保整體請求不超過圖片總預算
	budget := maxTotalImages
	if budget < 0 {
		budget = 0
	}
	for i := len(turns) - 1; i >= 0; i-- {
		if len(turns[i].Images) == 0 {
			continue
		}
		if budget <= 0 {
			turns[i].Images = nil
			if turns[i].Text == "" {
				turns[i].Text = "（先前附帶的圖片）"
			}
			continue
		}
		if len(turns[i].Images) > budget {
			turns[i].Images = turns[i].Images[len(turns[i].Images)-budget:]
		}
		budget -= len(turns[i].Images)
	}

	return turns, nil
}

func buildOpenAICompatibleContent(text string, images []parsedAIImage) interface{} {
	if len(images) == 0 {
		return text
	}
	effectiveText := strings.TrimSpace(text)
	if effectiveText == "" {
		effectiveText = "（附帶圖片）"
	}
	parts := make([]map[string]interface{}, 0, 1+len(images))
	parts = append(parts, map[string]interface{}{
		"type": "text",
		"text": effectiveText,
	})
	for _, img := range images {
		parts = append(parts, map[string]interface{}{
			"type": "image_url",
			"image_url": map[string]string{
				"url": img.DataURL,
			},
		})
	}
	return parts
}

func buildGeminiNativePayload(systemPrompt string, turns []normalizedAIChatTurn, modelName string) map[string]interface{} {
	contents := make([]map[string]interface{}, 0, len(turns))
	for _, turn := range turns {
		geminiRole := "user"
		if turn.Role == "assistant" || turn.Role == "model" {
			geminiRole = "model"
		}
		parts := make([]map[string]interface{}, 0, 1+len(turn.Images))
		if strings.TrimSpace(turn.Text) != "" {
			parts = append(parts, map[string]interface{}{"text": turn.Text})
		} else if len(turn.Images) > 0 {
			parts = append(parts, map[string]interface{}{"text": "請分析附帶圖片"})
		}
		for _, img := range turn.Images {
			parts = append(parts, map[string]interface{}{
				"inlineData": map[string]string{
					"mimeType": img.MimeType,
					"data":     img.Base64Data,
				},
			})
		}
		if len(parts) > 0 {
			contents = append(contents, map[string]interface{}{
				"role":  geminiRole,
				"parts": parts,
			})
		}
	}

	nativePayload := map[string]interface{}{
		"contents": contents,
	}
	if strings.TrimSpace(systemPrompt) != "" {
		nativePayload["systemInstruction"] = map[string]interface{}{
			"parts": []map[string]string{
				{"text": systemPrompt},
			},
		}
	}
	if strings.Contains(strings.ToLower(modelName), "2.5-flash") {
		nativePayload["generationConfig"] = map[string]interface{}{
			"thinkingConfig": map[string]interface{}{
				"thinkingBudget": 0,
			},
		}
	}
	return nativePayload
}

// streamGeminiNativeSSE 呼叫 Google Gemini 原生 v1beta streamGenerateContent?alt=sse 極速即時串流 API
// 並將每一塊 Gemini SSE chunk 即時轉換為前端支援的 OpenAI SSE delta 格式推送；
// 嚴格轉義 modelName 與 apiKey 並驗證目標 URL 通過 SSRF 檢查。
func (h *AIHandler) streamGeminiNativeSSE(w http.ResponseWriter, r *http.Request, flusher http.Flusher, client *http.Client, baseURL, apiKey, modelName, systemPrompt string, turns []normalizedAIChatTurn) bool {
	cleanModel := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(modelName), "models/"))
	if cleanModel == "" || strings.Contains(cleanModel, "..") || strings.ContainsAny(cleanModel, "\r\n\x00") {
		return false
	}

	origin := "https://generativelanguage.googleapis.com"
	if h.AllowLocalhostForTest && strings.TrimSpace(h.geminiNativeOriginForTest) != "" {
		origin = strings.TrimRight(strings.TrimSpace(h.geminiNativeOriginForTest), "/")
	} else if parsedBase, err := url.Parse(strings.TrimSpace(baseURL)); err == nil && parsedBase != nil && parsedBase.Scheme != "" && parsedBase.Host != "" {
		// 尊重使用者自訂合法 baseUrl（保留其自訂路徑前綴，僅去除尾端 /v1beta/openai 或 /v1beta 或 /openai）
		cleanPath := strings.TrimRight(parsedBase.Path, "/")
		lowerPath := strings.ToLower(cleanPath)
		switch {
		case strings.HasSuffix(lowerPath, "/v1beta/openai"):
			cleanPath = cleanPath[:len(cleanPath)-len("/v1beta/openai")]
		case strings.HasSuffix(lowerPath, "/v1beta"):
			cleanPath = cleanPath[:len(cleanPath)-len("/v1beta")]
		case strings.HasSuffix(lowerPath, "/openai"):
			cleanPath = cleanPath[:len(cleanPath)-len("/openai")]
		}
		origin = parsedBase.Scheme + "://" + parsedBase.Host + strings.TrimRight(cleanPath, "/")
	}

	sseURL := fmt.Sprintf(
		"%s/v1beta/models/%s:streamGenerateContent?alt=sse&key=%s",
		origin,
		url.PathEscape(cleanModel),
		url.QueryEscape(strings.TrimSpace(apiKey)),
	)
	if _, err := h.validateExternalAIBaseURL(sseURL); err != nil {
		return false
	}

	nativePayload := buildGeminiNativePayload(systemPrompt, turns, cleanModel)

	b, _ := json.Marshal(nativePayload)
	req, err := http.NewRequestWithContext(r.Context(), "POST", sseURL, bytes.NewReader(b))
	if err != nil {
		return false
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := client.Do(req)
	if err != nil || resp == nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false
	}

	headersSent := false
	wroteText := false
	scanner := bufio.NewScanner(resp.Body)
	buf := make([]byte, 0, 64*1024)
	scanner.Buffer(buf, 512*1024)

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		jsonStr := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if jsonStr == "" || jsonStr == "[DONE]" {
			continue
		}

		var chunk struct {
			Candidates []struct {
				Content struct {
					Parts []struct {
						Text string `json:"text"`
					} `json:"parts"`
				} `json:"content"`
			} `json:"candidates"`
		}
		if err := json.Unmarshal([]byte(jsonStr), &chunk); err != nil {
			continue
		}

		for _, c := range chunk.Candidates {
			for _, p := range c.Content.Parts {
				if p.Text != "" {
					if !headersSent {
						w.Header().Set("Content-Type", "text/event-stream")
						w.Header().Set("Cache-Control", "no-cache")
						w.Header().Set("Connection", "keep-alive")
						headersSent = true
					}
					outChunk := map[string]interface{}{
						"choices": []map[string]interface{}{
							{
								"delta": map[string]string{
									"content": p.Text,
								},
							},
						},
					}
					outBytes, _ := json.Marshal(outChunk)
					fmt.Fprintf(w, "data: %s\n\n", string(outBytes))
					flusher.Flush()
					wroteText = true
				}
			}
		}
	}

	if wroteText {
		fmt.Fprintf(w, "data: [DONE]\n\n")
		flusher.Flush()
		return true
	}
	return false
}
