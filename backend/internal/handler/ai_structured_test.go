package handler

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

func seedHostFoundationUserAndWorkspace(t *testing.T, dataDir string, user model.User, wsMeta model.WorkspaceMeta) string {
	t.Helper()
	err := updateUsersLocked(dataDir, nil, func(users map[string]model.User) (bool, error) {
		users[strings.ToLower(user.Email)] = user
		return true, nil
	})
	if err != nil {
		t.Fatalf("seed user failed: %v", err)
	}
	metaPath := filepath.Join(dataDir, "workspaces", wsMeta.WorkspaceID, "meta.json")
	if err := storage.WriteJSONAtomic(metaPath, wsMeta); err != nil {
		t.Fatalf("seed workspace meta failed: %v", err)
	}
	tok, err := auth.GenerateTokenWithVersion(user.ID, wsMeta.WorkspaceID, user.TokenVersion)
	if err != nil {
		t.Fatalf("generate token failed: %v", err)
	}
	return tok
}

func makeAuthRequest(method, target string, body []byte, userID, wsID string) *http.Request {
	var req *http.Request
	if body != nil {
		req = httptest.NewRequest(method, target, bytes.NewReader(body))
	} else {
		req = httptest.NewRequest(method, target, nil)
	}
	ctx := context.WithValue(req.Context(), auth.UserIDKey, userID)
	ctx = context.WithValue(ctx, auth.WorkspaceIDKey, wsID)
	return req.WithContext(ctx)
}

func TestAIKeySourceResolutionAndEnvExfilPrevention(t *testing.T) {
	tmpDir := t.TempDir()
	owner := model.User{
		ID:                 "usr-owner-ks",
		Email:              "owner@example.com",
		PasswordHash:       "hash",
		Workspaces:         []string{"ws-byok", "ws-empty"},
		DefaultWorkspaceID: "ws-byok",
		CreatedAt:          time.Now().UnixMilli(),
	}
	outsider := model.User{
		ID:                 "usr-outsider-ks",
		Email:              "outsider@example.com",
		PasswordHash:       "hash",
		Workspaces:         []string{"ws-other"},
		DefaultWorkspaceID: "ws-other",
		CreatedAt:          time.Now().UnixMilli(),
	}

	seedHostFoundationUserAndWorkspace(t, tmpDir, owner, model.WorkspaceMeta{
		WorkspaceID: "ws-byok",
		Name:        "BYOK Space",
		OwnerEmail:  owner.Email,
		Members:     []model.WorkspaceMember{{Email: owner.Email, Role: "owner"}},
		DocMeta:     map[string]model.DocSummary{},
		Settings: model.WorkspaceSettings{
			AIProvider: "openai",
			AIKey:      "sk-ws-byok-key",
			AIModel:    "gpt-4o-mini",
		},
	})
	seedHostFoundationUserAndWorkspace(t, tmpDir, owner, model.WorkspaceMeta{
		WorkspaceID: "ws-empty",
		Name:        "Managed Space",
		OwnerEmail:  owner.Email,
		Members:     []model.WorkspaceMember{{Email: owner.Email, Role: "owner"}},
		DocMeta:     map[string]model.DocSummary{},
	})
	seedHostFoundationUserAndWorkspace(t, tmpDir, outsider, model.WorkspaceMeta{
		WorkspaceID: "ws-other",
		Name:        "Other Space",
		OwnerEmail:  outsider.Email,
		Members:     []model.WorkspaceMember{{Email: outsider.Email, Role: "owner"}},
		DocMeta:     map[string]model.DocSummary{},
	})

	aiH := &AIHandler{DataDir: tmpDir, AllowLocalhostForTest: true}

	t.Setenv("AI_API_KEY", "")
	t.Setenv("OPENROUTER_API_KEY", "")
	t.Setenv("AI_BASE_URL", "")

	// 1. 請求自帶 APIKey -> byok
	reqOwnerEmpty := makeAuthRequest(http.MethodPost, "/api/v1/workspaces/ws-empty/ai", nil, owner.ID, "ws-empty")
	cfgReqBYOK := aiH.resolveAIConfig(reqOwnerEmpty, "ws-empty", AIChatRequest{APIKey: "sk-req-byok"})
	if cfgReqBYOK.KeySource != AIKeySourceBYOK || cfgReqBYOK.APIKey != "sk-req-byok" {
		t.Fatalf("expected request APIKey to resolve as byok, got source=%q key=%q", cfgReqBYOK.KeySource, cfgReqBYOK.APIKey)
	}

	// 2. 工作區 meta.Settings.AIKey -> byok，且 HasWorkspaceBYOK 權限隔離正確
	reqOwnerBYOK := makeAuthRequest(http.MethodPost, "/api/v1/workspaces/ws-byok/ai", nil, owner.ID, "ws-byok")
	cfgWsBYOK := aiH.resolveAIConfig(reqOwnerBYOK, "ws-byok", AIChatRequest{})
	if cfgWsBYOK.KeySource != AIKeySourceBYOK || cfgWsBYOK.APIKey != "sk-ws-byok-key" {
		t.Fatalf("expected workspace AIKey to resolve as byok, got source=%q key=%q", cfgWsBYOK.KeySource, cfgWsBYOK.APIKey)
	}
	if !aiH.HasWorkspaceBYOK(reqOwnerBYOK, "ws-byok") {
		t.Fatalf("expected HasWorkspaceBYOK=true for workspace member with AIKey")
	}
	if aiH.HasWorkspaceBYOK(reqOwnerEmpty, "ws-empty") {
		t.Fatalf("expected HasWorkspaceBYOK=false for workspace without AIKey")
	}
	reqOutsider := makeAuthRequest(http.MethodPost, "/api/v1/workspaces/ws-byok/ai", nil, outsider.ID, "ws-byok")
	if aiH.HasWorkspaceBYOK(reqOutsider, "ws-byok") {
		t.Fatalf("expected HasWorkspaceBYOK=false for non-member outsider")
	}

	// 3. 無任何金鑰 -> none，且 ExecuteStructuredJSON 回 ErrAIUnavailableManualOnly
	cfgNone := aiH.resolveAIConfig(reqOwnerEmpty, "ws-empty", AIChatRequest{})
	if cfgNone.KeySource != AIKeySourceNone || cfgNone.APIKey != "" {
		t.Fatalf("expected KeySource=none when no key present, got source=%q key=%q", cfgNone.KeySource, cfgNone.APIKey)
	}
	if _, err := aiH.ExecuteStructuredJSON(context.Background(), reqOwnerEmpty, "ws-empty", StructuredAIRequest{UserPrompt: "hi"}); !errors.Is(err, ErrAIUnavailableManualOnly) {
		t.Fatalf("expected ErrAIUnavailableManualOnly, got %v", err)
	}

	// 4. 已登入使用者於無 BYOK 工作區命中伺服器環境變數 AI_API_KEY -> managed_env
	t.Setenv("AI_API_KEY", "sk-server-managed-secret")
	cfgManaged := aiH.resolveAIConfig(reqOwnerEmpty, "ws-empty", AIChatRequest{})
	if cfgManaged.KeySource != AIKeySourceManagedEnv || cfgManaged.APIKey != "sk-server-managed-secret" {
		t.Fatalf("expected managed_env from AI_API_KEY, got source=%q key=%q", cfgManaged.KeySource, cfgManaged.APIKey)
	}
	// HasWorkspaceBYOK 絕不可因環境變數而誤判為 BYOK
	if aiH.HasWorkspaceBYOK(reqOwnerEmpty, "ws-empty") {
		t.Fatalf("HasWorkspaceBYOK must NOT return true for server env key fallback")
	}

	// 5. 嚴格防竊取：自訂非受信任 BaseURL 時不得填入伺服器環境變數 AI_API_KEY
	var stolenHit atomic.Int32
	evilServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		stolenHit.Add(1)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"ok\":true}"}}]}`))
	}))
	defer evilServer.Close()

	cfgEvil := aiH.resolveAIConfig(reqOwnerEmpty, "ws-empty", AIChatRequest{BaseURL: evilServer.URL})
	if cfgEvil.KeySource != AIKeySourceNone || cfgEvil.APIKey != "" {
		t.Fatalf("SECURITY FAILURE: custom baseUrl must NOT inherit server AI_API_KEY, got source=%q key=%q", cfgEvil.KeySource, cfgEvil.APIKey)
	}
	_, exfilErr := aiH.ExecuteStructuredJSON(context.Background(), reqOwnerEmpty, "ws-empty", StructuredAIRequest{
		UserPrompt: "extract",
		BaseURL:    evilServer.URL,
	})
	if !errors.Is(exfilErr, ErrAIUnavailableManualOnly) {
		t.Fatalf("expected ErrAIUnavailableManualOnly on custom baseUrl without BYOK, got %v", exfilErr)
	}
	if stolenHit.Load() != 0 {
		t.Fatalf("evil server must never be contacted, got %d requests", stolenHit.Load())
	}

	// 6. 未登入匿名請求絕不可取用伺服器環境變數
	anonReq := httptest.NewRequest(http.MethodPost, "/api/v1/ai/chat", nil)
	cfgAnon := aiH.resolveAIConfig(anonReq, "", AIChatRequest{})
	if cfgAnon.KeySource != AIKeySourceNone || cfgAnon.APIKey != "" {
		t.Fatalf("anonymous request must NOT inherit managed env key, got source=%q", cfgAnon.KeySource)
	}
}

func TestExecuteStructuredJSON_ImagesSchemaCodeFenceAndErrors(t *testing.T) {
	tmpDir := t.TempDir()
	owner := model.User{
		ID:                 "usr-struct-1",
		Email:              "struct@example.com",
		PasswordHash:       "hash",
		Workspaces:         []string{"ws-struct"},
		DefaultWorkspaceID: "ws-struct",
		CreatedAt:          time.Now().UnixMilli(),
	}
	seedHostFoundationUserAndWorkspace(t, tmpDir, owner, model.WorkspaceMeta{
		WorkspaceID: "ws-struct",
		Name:        "Struct Space",
		OwnerEmail:  owner.Email,
		Members:     []model.WorkspaceMember{{Email: owner.Email, Role: "owner"}},
		DocMeta:     map[string]model.DocSummary{},
	})

	var mu sync.Mutex
	var lastPayload map[string]interface{}
	var mockContent string
	mockSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer sk-test-struct" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		var body map[string]interface{}
		_ = json.NewDecoder(r.Body).Decode(&body)
		mu.Lock()
		lastPayload = body
		reply := mockContent
		mu.Unlock()

		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"model": "gpt-4o-mini-structured",
			"choices": []map[string]interface{}{
				{
					"message": map[string]interface{}{
						"role":    "assistant",
						"content": reply,
					},
				},
			},
			"usage": map[string]interface{}{
				"prompt_tokens":     100,
				"completion_tokens": 50,
				"total_tokens":      150,
			},
		})
	}))
	defer mockSrv.Close()

	aiH := &AIHandler{DataDir: tmpDir, AllowLocalhostForTest: true}
	reqAuth := makeAuthRequest(http.MethodPost, "/api/v1/workspaces/ws-struct/ai", nil, owner.ID, "ws-struct")

	// 1. 單張圖片超過 2MB -> ErrAIImageTooLarge
	oversizedBytes := make([]byte, 2*1024*1024+1)
	oversizedDataURL := "data:image/png;base64," + base64.StdEncoding.EncodeToString(oversizedBytes)
	_, err := aiH.ExecuteStructuredJSON(context.Background(), reqAuth, "ws-struct", StructuredAIRequest{
		UserPrompt: "analyze screenshot",
		Images:     []string{oversizedDataURL},
		APIKey:     "sk-test-struct",
		BaseURL:    mockSrv.URL,
	})
	if !errors.Is(err, ErrAIImageTooLarge) {
		t.Fatalf("expected ErrAIImageTooLarge for >2MB data URL, got %v", err)
	}

	// 純 base64 超過 2MB -> 同樣回 ErrAIImageTooLarge
	oversizedRawB64 := base64.StdEncoding.EncodeToString(oversizedBytes)
	_, err = aiH.ExecuteStructuredJSON(context.Background(), reqAuth, "ws-struct", StructuredAIRequest{
		UserPrompt: "analyze raw b64",
		Images:     []string{oversizedRawB64},
		APIKey:     "sk-test-struct",
		BaseURL:    mockSrv.URL,
	})
	if !errors.Is(err, ErrAIImageTooLarge) {
		t.Fatalf("expected ErrAIImageTooLarge for >2MB raw base64, got %v", err)
	}

	// 超過 8 張圖片 -> 拒絕
	smallImg := "data:image/png;base64," + base64.StdEncoding.EncodeToString([]byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a})
	nineImages := make([]string, 9)
	for i := range nineImages {
		nineImages[i] = smallImg
	}
	if _, err := aiH.ExecuteStructuredJSON(context.Background(), reqAuth, "ws-struct", StructuredAIRequest{
		UserPrompt: "too many",
		Images:     nineImages,
		APIKey:     "sk-test-struct",
		BaseURL:    mockSrv.URL,
	}); err == nil {
		t.Fatalf("expected error for >8 images")
	}

	// 2. JSON Schema + 多模態圖片 + Markdown ```json 圍欄自動剝離成功解析
	mu.Lock()
	mockContent = "```json\n{\"title\":\"核心支付重構\",\"impact\":\"延遲降低 42%\"}\n```"
	mu.Unlock()

	schema := map[string]interface{}{
		"type": "object",
		"properties": map[string]interface{}{
			"title":  map[string]interface{}{"type": "string"},
			"impact": map[string]interface{}{"type": "string"},
		},
		"required":             []string{"title", "impact"},
		"additionalProperties": false,
	}
	temp := 0.2
	res, err := aiH.ExecuteStructuredJSON(context.Background(), reqAuth, "ws-struct", StructuredAIRequest{
		SystemPrompt: "Extract STAR JSON",
		UserPrompt:   "Analyze this project note",
		Images:       []string{smallImg},
		SchemaName:   "star_extract",
		JSONSchema:   schema,
		MaxTokens:    512,
		Temperature:  &temp,
		Provider:     "openai",
		APIKey:       "sk-test-struct",
		BaseURL:      mockSrv.URL,
		Model:        "gpt-4o-mini",
	})
	if err != nil {
		t.Fatalf("ExecuteStructuredJSON failed: %v", err)
	}
	if res.KeySource != AIKeySourceBYOK {
		t.Fatalf("expected KeySource=byok, got %q", res.KeySource)
	}
	if res.Model != "gpt-4o-mini-structured" {
		t.Fatalf("expected model from response, got %q", res.Model)
	}
	if res.UsageTokens != 150 {
		t.Fatalf("expected UsageTokens=150, got %d", res.UsageTokens)
	}
	var parsed map[string]string
	if err := json.Unmarshal(res.RawJSON, &parsed); err != nil {
		t.Fatalf("RawJSON unmarshal failed: %v (%s)", err, string(res.RawJSON))
	}
	if parsed["title"] != "核心支付重構" || parsed["impact"] != "延遲降低 42%" {
		t.Fatalf("unexpected parsed result: %+v", parsed)
	}

	// 確認送出的 payload 包含 json_schema 與 image_url 多模態內容
	mu.Lock()
	rf, _ := lastPayload["response_format"].(map[string]interface{})
	msgs, _ := lastPayload["messages"].([]interface{})
	mu.Unlock()
	if rf == nil || rf["type"] != "json_schema" {
		t.Fatalf("expected response_format.type=json_schema, got %+v", rf)
	}
	if len(msgs) != 2 {
		t.Fatalf("expected 2 messages (system+user), got %d", len(msgs))
	}
	userMsg, _ := msgs[1].(map[string]interface{})
	contentParts, _ := userMsg["content"].([]interface{})
	if len(contentParts) != 2 {
		t.Fatalf("expected multimodal user content with text + image_url, got %+v", userMsg["content"])
	}

	// 3. 無效 JSON（純文字、截斷 JSON、或 JSON 陣列而非物件）-> ErrAIStructuredInvalidJSON
	invalidSamples := []string{
		"這不是 JSON 格式",
		`{"incomplete": true`,
		`["array", "not", "object"]`,
		`null`,
	}
	for _, sample := range invalidSamples {
		mu.Lock()
		mockContent = sample
		mu.Unlock()

		_, err := aiH.ExecuteStructuredJSON(context.Background(), reqAuth, "ws-struct", StructuredAIRequest{
			UserPrompt: "extract",
			Provider:   "openai",
			APIKey:     "sk-test-struct",
			BaseURL:    mockSrv.URL,
		})
		if !errors.Is(err, ErrAIStructuredInvalidJSON) {
			t.Fatalf("expected ErrAIStructuredInvalidJSON for sample %q, got %v", sample, err)
		}
	}
}

func TestFetchSafePublicPage_SSRFAndSafeFetch(t *testing.T) {
	strictH := &LinkPreviewHandler{AllowLoopbackForTest: false}
	blockedTargets := []string{
		"http://127.0.0.1:8080/secret",
		"http://localhost:3000/admin",
		"http://169.254.169.254/latest/meta-data/",
		"http://10.0.0.1/internal",
		"http://192.168.1.10/router",
		"http://100.64.0.1/cgnat",
		"http://0.0.0.0/",
		"http://metadata.google.internal/computeMetadata/v1/",
		"file:///etc/passwd",
	}
	for _, target := range blockedTargets {
		if _, _, _, err := strictH.FetchSafePublicPage(context.Background(), target, 0); err == nil {
			t.Errorf("expected SSRF block for %q, but succeeded", target)
		}
	}

	// 測試模式（AllowLoopbackForTest: true）：驗證正常抓取、maxBytes 截斷，以及逐跳重導向仍阻擋雲端 Metadata
	var redirectSrv *httptest.Server
	redirectSrv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/redirect-ssrf":
			http.Redirect(w, r, "http://169.254.169.254/latest/meta-data/", http.StatusFound)
		case "/hop":
			http.Redirect(w, r, redirectSrv.URL+"/job", http.StatusFound)
		case "/job":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte("<html><body><h1>Senior Go Engineer</h1>" + strings.Repeat("A", 1024) + "</body></html>"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer redirectSrv.Close()

	testH := &LinkPreviewHandler{AllowLoopbackForTest: true}

	// 重導向至 169.254.169.254 必須被逐跳 SSRF 攔截
	if _, _, _, err := testH.FetchSafePublicPage(context.Background(), redirectSrv.URL+"/redirect-ssrf", 0); err == nil || !strings.Contains(err.Error(), "SSRF 防護") {
		t.Fatalf("expected SSRF block on redirect to metadata IP, got err=%v", err)
	}

	// 正常重導向並套用 maxBytes 限制
	body, finalURL, statusCode, err := testH.FetchSafePublicPage(context.Background(), redirectSrv.URL+"/hop", 64)
	if err != nil {
		t.Fatalf("expected safe fetch success, got err=%v", err)
	}
	if statusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", statusCode)
	}
	if finalURL != redirectSrv.URL+"/job" {
		t.Fatalf("expected finalURL=%q, got %q", redirectSrv.URL+"/job", finalURL)
	}
	if len(body) != 64 {
		t.Fatalf("expected body truncated to 64 bytes, got %d", len(body))
	}
	if !strings.Contains(string(body), "Senior Go Engineer") {
		t.Fatalf("expected body to contain heading, got %q", string(body))
	}
}

type mockEntitlementProvider struct {
	mu               sync.Mutex
	records          map[string]*model.PluginEntitlementStatus // wsID -> status
	failProvision    bool
	provisionedCount int
}

func newMockEntitlementProvider() *mockEntitlementProvider {
	return &mockEntitlementProvider{
		records: make(map[string]*model.PluginEntitlementStatus),
	}
}

func (m *mockEntitlementProvider) GetEntitlement(dataDir, wsID string, user *model.User, hasBYOK bool) (*model.PluginEntitlementStatus, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	claimed := user != nil && user.ClaimedPluginTrials["career-asset-vault"] > 0
	if rec, ok := m.records[wsID]; ok {
		cp := *rec
		cp.TrialClaimedByUser = claimed
		cp.HasBYOK = hasBYOK
		cp.CanActivate = isEntitlementActiveForWorkspace(&cp) || hasBYOK
		return &cp, nil
	}
	canActivate := !claimed || hasBYOK
	reason := ""
	if !canActivate {
		reason = "TRIAL_ALREADY_CLAIMED"
	}
	return &model.PluginEntitlementStatus{
		PluginID:           "career-asset-vault",
		WorkspaceID:        wsID,
		PlanTier:           "none",
		ManagedCreditsLeft: 0,
		CreditsUsedTotal:   0,
		TrialClaimedByUser: claimed,
		HasBYOK:            hasBYOK,
		CanActivate:        canActivate,
		ReasonCode:         reason,
	}, nil
}

func (m *mockEntitlementProvider) ProvisionWorkspaceTrial(dataDir, wsID string, defaultCredits int) (*model.PluginEntitlementStatus, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.failProvision {
		return nil, fmt.Errorf("simulated sqlite failure")
	}
	m.provisionedCount++
	rec := &model.PluginEntitlementStatus{
		PluginID:           "career-asset-vault",
		WorkspaceID:        wsID,
		PlanTier:           "trial",
		ManagedCreditsLeft: defaultCredits,
		CreditsUsedTotal:   0,
		TrialClaimedByUser: true,
		CanActivate:        true,
	}
	m.records[wsID] = rec
	cp := *rec
	return &cp, nil
}

func TestActivatePlugin_CrossWorkspaceTrialAntiAbuseAndRBAC(t *testing.T) {
	ResetPluginHooksForTest()
	defer ResetPluginHooksForTest()

	tmpDir := t.TempDir()
	provider := newMockEntitlementProvider()
	RegisterPluginEntitlementProvider("career-asset-vault", provider)

	owner := model.User{
		ID:                 "usr-owner-ent",
		Email:              "owner@example.com",
		PasswordHash:       "hash",
		Workspaces:         []string{"ws-one", "ws-two"},
		DefaultWorkspaceID: "ws-one",
		CreatedAt:          time.Now().UnixMilli(),
	}
	editor := model.User{
		ID:                 "usr-editor-ent",
		Email:              "editor@example.com",
		PasswordHash:       "hash",
		Workspaces:         []string{"ws-one"},
		DefaultWorkspaceID: "ws-one",
		CreatedAt:          time.Now().UnixMilli(),
	}
	viewer := model.User{
		ID:                 "usr-viewer-ent",
		Email:              "viewer@example.com",
		PasswordHash:       "hash",
		Workspaces:         []string{"ws-one"},
		DefaultWorkspaceID: "ws-one",
		CreatedAt:          time.Now().UnixMilli(),
	}
	outsider := model.User{
		ID:                 "usr-outsider-ent",
		Email:              "outsider@example.com",
		PasswordHash:       "hash",
		Workspaces:         []string{"ws-three"},
		DefaultWorkspaceID: "ws-three",
		CreatedAt:          time.Now().UnixMilli(),
	}

	ownerTokWs1 := seedHostFoundationUserAndWorkspace(t, tmpDir, owner, model.WorkspaceMeta{
		WorkspaceID: "ws-one",
		Name:        "Workspace 1",
		OwnerEmail:  owner.Email,
		Members: []model.WorkspaceMember{
			{Email: owner.Email, Role: "owner"},
			{Email: editor.Email, Role: "editor"},
			{Email: viewer.Email, Role: "viewer"},
		},
		DocMeta: map[string]model.DocSummary{},
	})
	ownerTokWs2 := seedHostFoundationUserAndWorkspace(t, tmpDir, owner, model.WorkspaceMeta{
		WorkspaceID: "ws-two",
		Name:        "Workspace 2",
		OwnerEmail:  owner.Email,
		Members:     []model.WorkspaceMember{{Email: owner.Email, Role: "owner"}},
		DocMeta:     map[string]model.DocSummary{},
	})
	editorTok := seedHostFoundationUserAndWorkspace(t, tmpDir, editor, model.WorkspaceMeta{
		WorkspaceID: "ws-one",
		Name:        "Workspace 1",
		OwnerEmail:  owner.Email,
		Members: []model.WorkspaceMember{
			{Email: owner.Email, Role: "owner"},
			{Email: editor.Email, Role: "editor"},
			{Email: viewer.Email, Role: "viewer"},
		},
		DocMeta: map[string]model.DocSummary{},
	})
	viewerTok := seedHostFoundationUserAndWorkspace(t, tmpDir, viewer, model.WorkspaceMeta{
		WorkspaceID: "ws-one",
		Name:        "Workspace 1",
		OwnerEmail:  owner.Email,
		Members: []model.WorkspaceMember{
			{Email: owner.Email, Role: "owner"},
			{Email: editor.Email, Role: "editor"},
			{Email: viewer.Email, Role: "viewer"},
		},
		DocMeta: map[string]model.DocSummary{},
	})
	outsiderTok := seedHostFoundationUserAndWorkspace(t, tmpDir, outsider, model.WorkspaceMeta{
		WorkspaceID: "ws-three",
		Name:        "Workspace 3",
		OwnerEmail:  outsider.Email,
		Members:     []model.WorkspaceMember{{Email: outsider.Email, Role: "owner"}},
		DocMeta:     map[string]model.DocSummary{},
	})

	aiH := &AIHandler{DataDir: tmpDir}
	pluginH := &PluginHandler{DataDir: tmpDir, AIHandler: aiH}

	r := chi.NewRouter()
	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddlewareWithRevocation(NewTokenVersionChecker(tmpDir)))
		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(WorkspaceAccessMiddleware(tmpDir))
			ws.Get("/plugins/{pluginId}/entitlement", pluginH.GetPluginEntitlement)
			ws.Post("/plugins/{pluginId}/activate", pluginH.ActivatePlugin)
		})
	})

	callAPI := func(method, urlPath, token string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, urlPath, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		return rec
	}

	// 0. 角色權限測試：editor 與 viewer 禁止 POST /activate；outsider 禁止 GET /entitlement
	if rec := callAPI(http.MethodPost, "/api/v1/workspaces/ws-one/plugins/career-asset-vault/activate", editorTok); rec.Code != http.StatusForbidden {
		t.Fatalf("editor POST /activate must be 403, got %d: %s", rec.Code, rec.Body.String())
	}
	if rec := callAPI(http.MethodPost, "/api/v1/workspaces/ws-one/plugins/career-asset-vault/activate", viewerTok); rec.Code != http.StatusForbidden {
		t.Fatalf("viewer POST /activate must be 403, got %d: %s", rec.Code, rec.Body.String())
	}
	if rec := callAPI(http.MethodGet, "/api/v1/workspaces/ws-one/plugins/career-asset-vault/entitlement", outsiderTok); rec.Code != http.StatusForbidden {
		t.Fatalf("outsider GET /entitlement must be 403, got %d: %s", rec.Code, rec.Body.String())
	}
	if rec := callAPI(http.MethodGet, "/api/v1/workspaces/ws-one/plugins/career-asset-vault/entitlement", viewerTok); rec.Code != http.StatusOK {
		t.Fatalf("viewer GET /entitlement must be 200, got %d: %s", rec.Code, rec.Body.String())
	}

	// 1. 補償回滾測試：ProvisionWorkspaceTrial 失敗時必須清除 ClaimedPluginTrials 旗標，不鎖死帳號試用
	provider.failProvision = true
	if rec := callAPI(http.MethodPost, "/api/v1/workspaces/ws-one/plugins/career-asset-vault/activate", ownerTokWs1); rec.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500 when provision fails, got %d", rec.Code)
	}
	uAfterFail, _ := ResolveUserByID(tmpDir, owner.ID)
	if uAfterFail.ClaimedPluginTrials["career-asset-vault"] != 0 {
		t.Fatalf("expected ClaimedPluginTrials rolled back on provision error, got %+v", uAfterFail.ClaimedPluginTrials)
	}
	provider.failProvision = false

	// 2. 第 1 工作區 owner 啟用成功，核發 20 點試用額度並於帳號持久化 ClaimedPluginTrials
	rec1 := callAPI(http.MethodPost, "/api/v1/workspaces/ws-one/plugins/career-asset-vault/activate", ownerTokWs1)
	if rec1.Code != http.StatusOK {
		t.Fatalf("ws-one owner activate expected 200, got %d: %s", rec1.Code, rec1.Body.String())
	}
	var resp1 struct {
		Code int                           `json:"code"`
		Data model.PluginEntitlementStatus `json:"data"`
	}
	if err := json.Unmarshal(rec1.Body.Bytes(), &resp1); err != nil {
		t.Fatalf("decode resp1 failed: %v", err)
	}
	if resp1.Data.PlanTier != "trial" || resp1.Data.ManagedCreditsLeft != 20 || !resp1.Data.CanActivate || !resp1.Data.TrialClaimedByUser {
		t.Fatalf("unexpected ws-one entitlement after activate: %+v", resp1.Data)
	}
	uClaimed, _ := ResolveUserByID(tmpDir, owner.ID)
	if uClaimed == nil || uClaimed.ClaimedPluginTrials["career-asset-vault"] <= 0 {
		t.Fatalf("expected users.json ClaimedPluginTrials recorded, got %+v", uClaimed)
	}
	pubCopy := uClaimed.ToPublic()
	if pubCopy.ClaimedPluginTrials["career-asset-vault"] != uClaimed.ClaimedPluginTrials["career-asset-vault"] {
		t.Fatalf("expected PublicUser.ClaimedPluginTrials deep-copied")
	}

	// 3. 第 2 工作區（無 BYOK）同帳號重刷試用 -> 402 Payment Required + TRIAL_ALREADY_CLAIMED
	rec2 := callAPI(http.MethodPost, "/api/v1/workspaces/ws-two/plugins/career-asset-vault/activate", ownerTokWs2)
	if rec2.Code != http.StatusPaymentRequired {
		t.Fatalf("ws-two without BYOK expected 402, got %d: %s", rec2.Code, rec2.Body.String())
	}
	var resp2 struct {
		Error string                        `json:"error"`
		Code  string                        `json:"code"`
		Data  model.PluginEntitlementStatus `json:"data"`
	}
	if err := json.Unmarshal(rec2.Body.Bytes(), &resp2); err != nil {
		t.Fatalf("decode resp2 failed: %v", err)
	}
	if resp2.Code != "TRIAL_ALREADY_CLAIMED" || resp2.Data.CanActivate || !resp2.Data.TrialClaimedByUser || resp2.Data.HasBYOK {
		t.Fatalf("unexpected 402 payload: %+v", resp2)
	}
	if provider.provisionedCount != 1 {
		t.Fatalf("expected ProvisionWorkspaceTrial called exactly once, got %d", provider.provisionedCount)
	}

	// 4. 第 2 工作區補填 BYOK 金鑰後再次啟用 -> 200 OK（允許以 BYOK 模式啟用）
	ws2MetaPath := filepath.Join(tmpDir, "workspaces", "ws-two", "meta.json")
	var ws2Meta model.WorkspaceMeta
	if err := storage.ReadJSON(ws2MetaPath, &ws2Meta); err != nil {
		t.Fatalf("read ws-two meta failed: %v", err)
	}
	ws2Meta.Settings.AIKey = "sk-user-own-key"
	if err := storage.WriteJSONAtomic(ws2MetaPath, ws2Meta); err != nil {
		t.Fatalf("write ws-two meta failed: %v", err)
	}

	rec3 := callAPI(http.MethodPost, "/api/v1/workspaces/ws-two/plugins/career-asset-vault/activate", ownerTokWs2)
	if rec3.Code != http.StatusOK {
		t.Fatalf("ws-two with BYOK expected 200, got %d: %s", rec3.Code, rec3.Body.String())
	}
	var resp3 struct {
		Code int                           `json:"code"`
		Data model.PluginEntitlementStatus `json:"data"`
	}
	if err := json.Unmarshal(rec3.Body.Bytes(), &resp3); err != nil {
		t.Fatalf("decode resp3 failed: %v", err)
	}
	if !resp3.Data.CanActivate || !resp3.Data.HasBYOK || !resp3.Data.TrialClaimedByUser {
		t.Fatalf("unexpected ws-two BYOK activation payload: %+v", resp3.Data)
	}
}

func TestPluginHooks_DocSavedAndWorkspaceDelete(t *testing.T) {
	ResetPluginHooksForTest()
	defer ResetPluginHooksForTest()

	tmpDir := t.TempDir()
	owner := model.User{
		ID:                 "usr-hook-owner",
		Email:              "hooks@example.com",
		PasswordHash:       "hash",
		Workspaces:         []string{"ws-root", "ws-temp"},
		DefaultWorkspaceID: "ws-root",
		CreatedAt:          time.Now().UnixMilli(),
	}
	seedHostFoundationUserAndWorkspace(t, tmpDir, owner, model.WorkspaceMeta{
		WorkspaceID: "ws-root",
		Name:        "Root",
		OwnerEmail:  owner.Email,
		Members:     []model.WorkspaceMember{{Email: owner.Email, Role: "owner"}},
		DocMeta:     map[string]model.DocSummary{},
	})
	tokTemp := seedHostFoundationUserAndWorkspace(t, tmpDir, owner, model.WorkspaceMeta{
		WorkspaceID: "ws-temp",
		Name:        "Temp",
		OwnerEmail:  owner.Email,
		Members:     []model.WorkspaceMember{{Email: owner.Email, Role: "owner"}},
		DocMeta:     map[string]model.DocSummary{},
	})

	docSavedCh := make(chan model.Document, 1)
	RegisterPluginDocSavedHook(func(wsID string, doc model.Document) {
		if wsID == "ws-temp" {
			docSavedCh <- doc
		}
	})

	var closedWs string
	var closedMu sync.Mutex
	RegisterPluginWorkspaceCloseHook(func(dataDir, wsID string) {
		closedMu.Lock()
		closedWs = wsID
		closedMu.Unlock()
	})

	docH := &DocHandler{DataDir: tmpDir}
	wsH := &WorkspaceHandler{DataDir: tmpDir}
	r := chi.NewRouter()
	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddlewareWithRevocation(NewTokenVersionChecker(tmpDir)))
		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(WorkspaceAccessMiddleware(tmpDir))
			ws.Put("/docs/{id}", docH.SaveDoc)
			ws.Delete("/", wsH.DeleteWorkspace)
		})
	})

	// 1. SaveDoc 應於鎖外背景觸發 PluginDocSavedHook
	payload, _ := json.Marshal(model.Document{
		ID:    "doc-hook-1",
		Title: "專案覆盤",
		Blocks: []model.Block{
			{
				ID:      "blk-1",
				Type:    "paragraph",
				Content: "降低 p99 延遲 55%",
				Meta: map[string]interface{}{
					"pluginMarks": map[string]interface{}{
						"career-asset-vault": map[string]interface{}{
							"markedAt": float64(1765770000000),
						},
					},
				},
			},
		},
	})
	saveReq := httptest.NewRequest(http.MethodPut, "/api/v1/workspaces/ws-temp/docs/doc-hook-1", bytes.NewReader(payload))
	saveReq.Header.Set("Authorization", "Bearer "+tokTemp)
	saveRec := httptest.NewRecorder()
	r.ServeHTTP(saveRec, saveReq)
	if saveRec.Code != http.StatusOK {
		t.Fatalf("SaveDoc expected 200, got %d: %s", saveRec.Code, saveRec.Body.String())
	}

	select {
	case gotDoc := <-docSavedCh:
		if gotDoc.ID != "doc-hook-1" || len(gotDoc.Blocks) != 1 {
			t.Fatalf("unexpected doc received by hook: %+v", gotDoc)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for PluginDocSavedHook")
	}

	// 2. DeleteWorkspace 應呼叫 CloseWorkspacePluginStores
	delReq := httptest.NewRequest(http.MethodDelete, "/api/v1/workspaces/ws-temp", nil)
	delReq.Header.Set("Authorization", "Bearer "+tokTemp)
	delRec := httptest.NewRecorder()
	r.ServeHTTP(delRec, delReq)
	if delRec.Code != http.StatusOK {
		t.Fatalf("DeleteWorkspace expected 200, got %d: %s", delRec.Code, delRec.Body.String())
	}
	closedMu.Lock()
	gotClosed := closedWs
	closedMu.Unlock()
	if gotClosed != "ws-temp" {
		t.Fatalf("expected CloseWorkspacePluginStores called for ws-temp, got %q", gotClosed)
	}
}

func TestFetchModels_FiltersNonTextModelsAndStructuredFallback(t *testing.T) {
	tmpDir := t.TempDir()
	owner := model.User{
		ID:                 "usr-non-text-guard",
		Email:              "nontext@example.com",
		PasswordHash:       "hash",
		Workspaces:         []string{"ws-or-lyria"},
		DefaultWorkspaceID: "ws-or-lyria",
		CreatedAt:          time.Now().UnixMilli(),
	}

	var mu sync.Mutex
	var capturedRequests []map[string]interface{}
	mockOpenRouter := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/models":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{
				"data": [
					{
						"id": "google/lyria-4",
						"name": "Google: Lyria 4",
						"architecture": {
							"modality": "text->audio",
							"input_modalities": ["text"],
							"output_modalities": ["audio"]
						}
					},
					{
						"id": "openai/gpt-image-1",
						"name": "OpenAI: GPT Image 1",
						"architecture": {
							"modality": "text->image",
							"input_modalities": ["text"],
							"output_modalities": ["image"]
						}
					},
					{
						"id": "vendor/custom-sound-v1",
						"name": "Custom Sound",
						"architecture": {
							"modality": "text->audio",
							"input_modalities": ["text"],
							"output_modalities": ["audio"]
						}
					},
					{
						"id": "google/gemini-2.5-flash",
						"name": "Google: Gemini 2.5 Flash",
						"architecture": {
							"modality": "text+image->text",
							"input_modalities": ["text", "image"],
							"output_modalities": ["text"]
						}
					},
					{
						"id": "anthropic/claude-3.5-sonnet",
						"name": "Anthropic: Claude 3.5 Sonnet",
						"architecture": {
							"modality": "text+image->text",
							"input_modalities": ["text", "image"],
							"output_modalities": ["text"]
						}
					}
				]
			}`))
		case "/api/v1/chat/completions":
			var body map[string]interface{}
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			capturedRequests = append(capturedRequests, body)
			mu.Unlock()

			modelID, _ := body["model"].(string)
			rf, hasRF := body["response_format"].(map[string]interface{})
			rfType := ""
			if hasRF {
				rfType, _ = rf["type"].(string)
			}

			// 模擬未知模型回報 modalities 錯誤
			if modelID == "vendor/mystery-audio-x" {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"error":{"message":"vendor/mystery-audio-x requires \"modalities\" to include \"audio\""}}`))
				return
			}
			// 模擬模型不支援 strict json_schema 與 json_object，測試三階自動降級
			if modelID == "vendor/legacy-text-llm" && rfType == "json_schema" {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"error":{"message":"response_format json_schema is not supported by this model"}}`))
				return
			}
			if modelID == "vendor/legacy-text-llm" && rfType == "json_object" {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"error":{"message":"response_format json_object unsupported"}}`))
				return
			}

			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"model": modelID,
				"choices": []map[string]interface{}{
					{
						"message": map[string]interface{}{
							"role":    "assistant",
							"content": `{"ok":true,"model":"` + modelID + `"}`,
						},
					},
				},
				"usage": map[string]interface{}{"total_tokens": 42},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer mockOpenRouter.Close()

	seedHostFoundationUserAndWorkspace(t, tmpDir, owner, model.WorkspaceMeta{
		WorkspaceID: "ws-or-lyria",
		Name:        "OpenRouter Lyria Space",
		OwnerEmail:  owner.Email,
		Members:     []model.WorkspaceMember{{Email: owner.Email, Role: "owner"}},
		DocMeta:     map[string]model.DocSummary{},
		Settings: model.WorkspaceSettings{
			AIProvider: "openrouter",
			AIKey:      "sk-or-v1-byok",
			AIBaseURL:  mockOpenRouter.URL + "/api/v1",
			AIModel:    "google/lyria-4",
		},
	})

	aiH := &AIHandler{DataDir: tmpDir, AllowLocalhostForTest: true}

	// 1. FetchModels 必須過濾 google/lyria-4、openai/gpt-image-1、vendor/custom-sound-v1，僅保留文字生成模型
	modelsRouter := chi.NewRouter()
	modelsRouter.Post("/api/v1/workspaces/{ws}/ai/models", aiH.FetchModels)
	modelsReq := makeAuthRequest(
		http.MethodPost,
		"/api/v1/workspaces/ws-or-lyria/ai/models",
		[]byte(`{"provider":"openrouter","baseUrl":"`+mockOpenRouter.URL+`/api/v1","apiKey":"sk-or-v1-byok"}`),
		owner.ID,
		"ws-or-lyria",
	)
	modelsRec := httptest.NewRecorder()
	modelsRouter.ServeHTTP(modelsRec, modelsReq)
	if modelsRec.Code != http.StatusOK {
		t.Fatalf("FetchModels expected 200, got %d: %s", modelsRec.Code, modelsRec.Body.String())
	}
	var modelsResp struct {
		Data struct {
			Count  int             `json:"count"`
			Models []AIModelOption `json:"models"`
		} `json:"data"`
	}
	if err := json.Unmarshal(modelsRec.Body.Bytes(), &modelsResp); err != nil {
		t.Fatalf("decode modelsResp failed: %v", err)
	}
	if modelsResp.Data.Count != 2 {
		t.Fatalf("expected only 2 text models after filtering non-text models, got %d: %+v", modelsResp.Data.Count, modelsResp.Data.Models)
	}
	for _, m := range modelsResp.Data.Models {
		if m.ID == "google/lyria-4" || m.ID == "openai/gpt-image-1" || m.ID == "vendor/custom-sound-v1" {
			t.Fatalf("non-text model %q leaked into FetchModels list", m.ID)
		}
	}

	// 2. 工作區已存 google/lyria-4 時，ExecuteStructuredJSON 必須自動安全回退為 google/gemini-2.5-flash 且保留 BYOK
	authReq := makeAuthRequest(http.MethodPost, "/api/v1/workspaces/ws-or-lyria/ai", nil, owner.ID, "ws-or-lyria")
	res1, err := aiH.ExecuteStructuredJSON(context.Background(), authReq, "ws-or-lyria", StructuredAIRequest{
		UserPrompt: "提煉職涯亮點",
		JSONSchema: map[string]interface{}{"type": "object"},
	})
	if err != nil {
		t.Fatalf("expected google/lyria-4 to auto-fallback and succeed, got error: %v", err)
	}
	if res1.KeySource != AIKeySourceBYOK || res1.Model != "google/gemini-2.5-flash" {
		t.Fatalf("expected byok + fallback model google/gemini-2.5-flash, got source=%q model=%q", res1.KeySource, res1.Model)
	}

	// 3. 未知模型回報 modalities 錯誤時，自動切換為 google/gemini-2.5-flash 重試成功
	mu.Lock()
	capturedRequests = nil
	mu.Unlock()
	res2, err := aiH.ExecuteStructuredJSON(context.Background(), authReq, "ws-or-lyria", StructuredAIRequest{
		UserPrompt: "提煉職涯亮點",
		Model:      "vendor/mystery-audio-x",
		JSONSchema: map[string]interface{}{"type": "object"},
	})
	if err != nil {
		t.Fatalf("expected modality-mismatch retry to succeed, got error: %v", err)
	}
	if res2.Model != "google/gemini-2.5-flash" {
		t.Fatalf("expected fallback model google/gemini-2.5-flash after modality error, got %q", res2.Model)
	}

	// 4. 模型不支援 json_schema 與 json_object 時，依序降級至省略 response_format 並成功回傳
	mu.Lock()
	capturedRequests = nil
	mu.Unlock()
	res3, err := aiH.ExecuteStructuredJSON(context.Background(), authReq, "ws-or-lyria", StructuredAIRequest{
		UserPrompt: "提煉職涯亮點",
		Model:      "vendor/legacy-text-llm",
		JSONSchema: map[string]interface{}{"type": "object"},
	})
	if err != nil {
		t.Fatalf("expected 3-tier response_format fallback to succeed, got error: %v", err)
	}
	if res3.Model != "vendor/legacy-text-llm" {
		t.Fatalf("expected legacy text model to succeed after downgrade, got %q", res3.Model)
	}
	mu.Lock()
	reqCount := len(capturedRequests)
	mu.Unlock()
	if reqCount != 3 {
		t.Fatalf("expected 3 attempts (json_schema -> json_object -> none), got %d", reqCount)
	}
}
