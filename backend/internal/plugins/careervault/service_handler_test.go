package careervault_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/config"
	"nraft.do/backend/internal/handler"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/plugins/careervault"
	"nraft.do/backend/internal/publish"
	"nraft.do/backend/internal/storage"
)

// inMemoryS3Client 實作 publish.S3ClientAPI 供端對端測試驗證 R2 備份與工作區刪除清理
type inMemoryS3Client struct {
	mu      sync.Mutex
	objects map[string][]byte
}

func newInMemoryS3Client() *inMemoryS3Client {
	return &inMemoryS3Client{objects: make(map[string][]byte)}
}

func (c *inMemoryS3Client) PutObject(ctx context.Context, params *s3.PutObjectInput, optFns ...func(*s3.Options)) (*s3.PutObjectOutput, error) {
	data, err := io.ReadAll(params.Body)
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	c.objects[aws.ToString(params.Key)] = data
	c.mu.Unlock()
	return &s3.PutObjectOutput{}, nil
}

func (c *inMemoryS3Client) DeleteObject(ctx context.Context, params *s3.DeleteObjectInput, optFns ...func(*s3.Options)) (*s3.DeleteObjectOutput, error) {
	c.mu.Lock()
	delete(c.objects, aws.ToString(params.Key))
	c.mu.Unlock()
	return &s3.DeleteObjectOutput{}, nil
}

func (c *inMemoryS3Client) GetObject(ctx context.Context, params *s3.GetObjectInput, optFns ...func(*s3.Options)) (*s3.GetObjectOutput, error) {
	c.mu.Lock()
	data, ok := c.objects[aws.ToString(params.Key)]
	c.mu.Unlock()
	if !ok {
		return nil, os.ErrNotExist
	}
	return &s3.GetObjectOutput{Body: io.NopCloser(bytes.NewReader(append([]byte(nil), data...)))}, nil
}

func (c *inMemoryS3Client) ListObjectsV2(ctx context.Context, params *s3.ListObjectsV2Input, optFns ...func(*s3.Options)) (*s3.ListObjectsV2Output, error) {
	prefix := aws.ToString(params.Prefix)
	c.mu.Lock()
	var contents []types.Object
	for k := range c.objects {
		if strings.HasPrefix(k, prefix) {
			keyCopy := k
			contents = append(contents, types.Object{Key: &keyCopy})
		}
	}
	c.mu.Unlock()
	return &s3.ListObjectsV2Output{Contents: contents}, nil
}

func (c *inMemoryS3Client) HasKey(key string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	_, ok := c.objects[key]
	return ok
}

// testHostBridge 模擬 main.go 的薄轉接器，串接真實宿主 handler / publish / storage 能力
type testHostBridge struct {
	dataDir            string
	aiHandler          *handler.AIHandler
	linkPreviewHandler *handler.LinkPreviewHandler
	r2Publisher        *publish.R2Publisher
}

var testAttPattern = regexp.MustCompile(`att-[0-9a-fA-F]{8,64}`)

func (b *testHostBridge) ResolveWorkspaceID(r *http.Request) string {
	wsID := strings.TrimSpace(chi.URLParam(r, "ws"))
	if wsID == "default" || wsID == "ws-default" || wsID == "" {
		if userID := auth.GetUserID(r); userID != "" {
			if u, _ := handler.ResolveUserByID(b.dataDir, userID); u != nil && len(u.Workspaces) > 0 {
				if u.DefaultWorkspaceID != "" {
					return u.DefaultWorkspaceID
				}
				return u.Workspaces[0]
			}
		}
	}
	return wsID
}

func (b *testHostBridge) IsPluginEnabled(wsID, pluginID string) bool {
	var meta model.WorkspaceMeta
	if storage.ReadJSON(filepath.Join(b.dataDir, "workspaces", wsID, "meta.json"), &meta) != nil {
		return false
	}
	st, ok := meta.Settings.InstalledPlugins[pluginID]
	return ok && st.Enabled
}

func (b *testHostBridge) ResolveOwnerEmail(wsID string) string {
	return handler.ResolveWorkspaceOwnerEmail(b.dataDir, wsID)
}

func (b *testHostBridge) ResolveWorkspaceRole(r *http.Request, wsID string) string {
	if r != nil {
		if ctxRole, ok := r.Context().Value(handler.WorkspaceRoleKey).(string); ok && ctxRole != "" {
			return ctxRole
		}
		if userID := auth.GetUserID(r); userID != "" {
			role, _, _ := handler.GetWorkspaceUserRole(b.dataDir, userID, wsID)
			return role
		}
	}
	return ""
}

func (b *testHostBridge) ResolveAIKeySource(r *http.Request, wsID string) string {
	if b.aiHandler == nil {
		return careervault.KeySourceNone
	}
	return b.aiHandler.ResolveKeySource(r, wsID, handler.StructuredAIRequest{})
}

func (b *testHostBridge) HasWorkspaceBYOK(r *http.Request, wsID string) bool {
	if b.aiHandler == nil {
		return false
	}
	return b.aiHandler.HasWorkspaceBYOK(r, wsID)
}

func (b *testHostBridge) ExecuteStructuredJSON(ctx context.Context, r *http.Request, wsID string, req careervault.StructuredAIRequest) (*careervault.StructuredAIResult, error) {
	if b.aiHandler == nil {
		return nil, careervault.ErrAIUnavailableManualOnly
	}
	res, err := b.aiHandler.ExecuteStructuredJSON(ctx, r, wsID, handler.StructuredAIRequest{
		SystemPrompt: req.SystemPrompt,
		UserPrompt:   req.UserPrompt,
		Images:       req.Images,
		SchemaName:   req.SchemaName,
		JSONSchema:   req.JSONSchema,
		MaxTokens:    req.MaxTokens,
		Temperature:  req.Temperature,
	})
	if err != nil {
		switch {
		case errors.Is(err, handler.ErrAIUnavailableManualOnly):
			return nil, careervault.ErrAIUnavailableManualOnly
		case errors.Is(err, handler.ErrAIImageTooLarge):
			return nil, careervault.ErrAIImageTooLarge
		case errors.Is(err, handler.ErrAIStructuredInvalidJSON):
			return nil, fmt.Errorf("%w: %v", careervault.ErrAIStructuredInvalidJSON, err)
		default:
			return nil, err
		}
	}
	return &careervault.StructuredAIResult{
		RawJSON:     res.RawJSON,
		KeySource:   res.KeySource,
		Model:       res.Model,
		UsageTokens: res.UsageTokens,
	}, nil
}

func (b *testHostBridge) FetchSafePublicPage(ctx context.Context, rawURL string, maxBytes int64) ([]byte, string, int, error) {
	return b.linkPreviewHandler.FetchSafePublicPage(ctx, rawURL, maxBytes)
}

func (b *testHostBridge) ReadDocSnapshot(wsID, docID string) (*model.Document, error) {
	var doc model.Document
	if err := storage.ReadJSON(filepath.Join(b.dataDir, "workspaces", wsID, "docs", docID+".json"), &doc); err != nil {
		return nil, err
	}
	return &doc, nil
}

func (b *testHostBridge) ListWorkspaceDocIDs(wsID string) ([]string, error) {
	entries, err := os.ReadDir(filepath.Join(b.dataDir, "workspaces", wsID, "docs"))
	if err != nil {
		if os.IsNotExist(err) {
			return []string{}, nil
		}
		return nil, err
	}
	var ids []string
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(e.Name(), ".json") {
			ids = append(ids, strings.TrimSuffix(e.Name(), ".json"))
		}
	}
	return ids, nil
}

func (b *testHostBridge) ReadWorkspaceAttachment(ctx context.Context, wsID, attachmentRef string, maxBytes int64) ([]byte, string, error) {
	attID := testAttPattern.FindString(attachmentRef)
	if attID == "" {
		return nil, "", os.ErrNotExist
	}
	attDir := filepath.Join(b.dataDir, "workspaces", wsID, "attachments")
	entries, err := os.ReadDir(attDir)
	if err != nil {
		return nil, "", err
	}
	for _, e := range entries {
		if e.IsDir() || e.Name() == attID+".meta.json" {
			continue
		}
		if e.Name() == attID || strings.HasPrefix(e.Name(), attID+".") {
			full := filepath.Join(attDir, e.Name())
			if fi, statErr := os.Stat(full); statErr == nil && fi.Size() >= maxBytes {
				return nil, "image/png", careervault.ErrAIImageTooLarge
			}
			raw, readErr := os.ReadFile(full)
			if readErr != nil {
				return nil, "", readErr
			}
			if int64(len(raw)) >= maxBytes {
				return nil, "image/png", careervault.ErrAIImageTooLarge
			}
			return raw, "image/png", nil
		}
	}
	return nil, "", os.ErrNotExist
}

func (b *testHostBridge) EnqueueR2Upload(jobKey string, fn func(ctx context.Context) error) {
	if fn != nil {
		_ = fn(context.Background())
	}
}

func (b *testHostBridge) PutR2Raw(ctx context.Context, key, contentType string, data []byte) error {
	if b.r2Publisher == nil {
		return nil
	}
	return b.r2Publisher.PutRawObject(ctx, key, contentType, data)
}

func (b *testHostBridge) DownloadR2Raw(ctx context.Context, key string) ([]byte, error) {
	if b.r2Publisher == nil {
		return nil, os.ErrNotExist
	}
	return b.r2Publisher.GetRawObject(ctx, key)
}

type testEnv struct {
	dataDir            string
	router             chi.Router
	registry           *careervault.StoreRegistry
	service            *careervault.Service
	aiHandler          *handler.AIHandler
	linkPreviewHandler *handler.LinkPreviewHandler
	pluginHandler      *handler.PluginHandler
	workspaceHandler   *handler.WorkspaceHandler
	s3Mock             *inMemoryS3Client
	r2Pub              *publish.R2Publisher
}

func setupIntegrationEnv(t *testing.T, withR2 bool, allowLoopbackPreview bool) *testEnv {
	t.Helper()
	handler.ResetPluginHooksForTest()
	t.Cleanup(func() {
		handler.CloseAllWorkspacePluginStores()
		handler.ResetPluginHooksForTest()
		storage.CloseAllWorkspaceIndexes()
	})

	dataDir := t.TempDir()
	var s3Mock *inMemoryS3Client
	var r2Pub *publish.R2Publisher
	if withR2 {
		s3Mock = newInMemoryS3Client()
		r2Pub = &publish.R2Publisher{
			Config: &config.R2Config{
				AccountID:       "test-acc",
				AccessKeyID:     "test-ak",
				SecretAccessKey: "test-sk",
				BucketName:      "test-bucket",
			},
			S3Client: s3Mock,
		}
	}

	aiH := &handler.AIHandler{DataDir: dataDir, R2Publisher: r2Pub, AllowLocalhostForTest: true}
	lpH := &handler.LinkPreviewHandler{AllowLoopbackForTest: allowLoopbackPreview}
	pluginH := &handler.PluginHandler{DataDir: dataDir, R2Publisher: r2Pub, AIHandler: aiH}
	wsH := &handler.WorkspaceHandler{DataDir: dataDir, R2Publisher: r2Pub}

	bridge := &testHostBridge{
		dataDir:            dataDir,
		aiHandler:          aiH,
		linkPreviewHandler: lpH,
		r2Publisher:        r2Pub,
	}
	reg := careervault.NewStoreRegistry(bridge)
	svc := careervault.NewService(dataDir, reg, bridge)
	cvH := careervault.NewHandler(svc, bridge)
	cvH.EntitlementHandler = func(w http.ResponseWriter, r *http.Request) {
		if rctx := chi.RouteContext(r.Context()); rctx != nil {
			rctx.URLParams.Add("pluginId", careervault.PluginID)
		}
		pluginH.GetPluginEntitlement(w, r)
	}
	cvH.ActivateHandler = func(w http.ResponseWriter, r *http.Request) {
		if rctx := chi.RouteContext(r.Context()); rctx != nil {
			rctx.URLParams.Add("pluginId", careervault.PluginID)
		}
		pluginH.ActivatePlugin(w, r)
	}

	handler.RegisterPluginEntitlementProvider(careervault.PluginID, svc)
	handler.RegisterPluginDocSavedHook(svc.HandleDocSaved)
	handler.RegisterPluginWorkspaceCloseHook(reg.CloseWorkspace)
	handler.RegisterPluginCloseAllHook(reg.CloseAll)

	r := chi.NewRouter()
	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddlewareWithRevocation(handler.NewTokenVersionChecker(dataDir)))
		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(handler.WorkspaceAccessMiddleware(dataDir))
			ws.Delete("/", wsH.DeleteWorkspace)
			ws.Get("/plugins/{pluginId}/entitlement", pluginH.GetPluginEntitlement)
			ws.Post("/plugins/{pluginId}/activate", pluginH.ActivatePlugin)
			ws.Mount("/plugins/career-asset-vault", cvH.Routes())
		})
	})

	return &testEnv{
		dataDir:            dataDir,
		router:             r,
		registry:           reg,
		service:            svc,
		aiHandler:          aiH,
		linkPreviewHandler: lpH,
		pluginHandler:      pluginH,
		workspaceHandler:   wsH,
		s3Mock:             s3Mock,
		r2Pub:              r2Pub,
	}
}

func seedUser(t *testing.T, dataDir string, user model.User) string {
	t.Helper()
	usersPath := filepath.Join(dataDir, "users.json")
	users := make(map[string]model.User)
	_ = storage.ReadJSON(usersPath, &users)
	users[strings.ToLower(user.Email)] = user
	if err := storage.WriteJSONAtomic(usersPath, users); err != nil {
		t.Fatalf("write users.json failed: %v", err)
	}
	ws := user.DefaultWorkspaceID
	if ws == "" && len(user.Workspaces) > 0 {
		ws = user.Workspaces[0]
	}
	tok, err := auth.GenerateTokenWithVersion(user.ID, ws, user.TokenVersion)
	if err != nil {
		t.Fatalf("generate jwt failed: %v", err)
	}
	return tok
}

func seedWorkspace(t *testing.T, dataDir string, meta model.WorkspaceMeta) {
	t.Helper()
	if meta.DocMeta == nil {
		meta.DocMeta = map[string]model.DocSummary{}
	}
	metaPath := filepath.Join(dataDir, "workspaces", meta.WorkspaceID, "meta.json")
	if err := storage.WriteJSONAtomic(metaPath, meta); err != nil {
		t.Fatalf("write workspace meta failed: %v", err)
	}
}

func doJSONReq(t *testing.T, router http.Handler, method, target, jwtToken string, body interface{}) *httptest.ResponseRecorder {
	t.Helper()
	var bodyReader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal request failed: %v", err)
		}
		bodyReader = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, target, bodyReader)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if jwtToken != "" {
		req.Header.Set("Authorization", "Bearer "+jwtToken)
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

func TestIntegration_CrossWorkspaceTrialAntiAbuseAndBYOKBypass(t *testing.T) {
	env := setupIntegrationEnv(t, false, false)

	ownerTok := seedUser(t, env.dataDir, model.User{
		ID:                 "usr-owner-trial",
		Email:              "owner@example.com",
		PasswordHash:       "x",
		Workspaces:         []string{"ws-one", "ws-two"},
		DefaultWorkspaceID: "ws-one",
	})
	editorTok := seedUser(t, env.dataDir, model.User{
		ID:                 "usr-editor-trial",
		Email:              "editor@example.com",
		PasswordHash:       "x",
		Workspaces:         []string{"ws-one"},
		DefaultWorkspaceID: "ws-one",
	})

	seedWorkspace(t, env.dataDir, model.WorkspaceMeta{
		WorkspaceID: "ws-one",
		Name:        "Space One",
		OwnerEmail:  "owner@example.com",
		Members: []model.WorkspaceMember{
			{Email: "owner@example.com", Role: "owner"},
			{Email: "editor@example.com", Role: "editor"},
		},
	})
	seedWorkspace(t, env.dataDir, model.WorkspaceMeta{
		WorkspaceID: "ws-two",
		Name:        "Space Two",
		OwnerEmail:  "owner@example.com",
		Members:     []model.WorkspaceMember{{Email: "owner@example.com", Role: "owner"}},
	})

	// 1. 非 owner（editor）嘗試 activate 應回 403
	recForbidden := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-one/plugins/career-asset-vault/activate", editorTok, nil)
	if recForbidden.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for editor activate, got %d body=%s", recForbidden.Code, recForbidden.Body.String())
	}

	// 2. owner 於第 1 個工作區首次啟用：應發放 20 點試用額度
	recAct1 := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-one/plugins/career-asset-vault/activate", ownerTok, nil)
	if recAct1.Code != http.StatusOK {
		t.Fatalf("expected 200 on first workspace activate, got %d body=%s", recAct1.Code, recAct1.Body.String())
	}
	var act1Resp struct {
		Code int                           `json:"code"`
		Data model.PluginEntitlementStatus `json:"data"`
	}
	if err := json.Unmarshal(recAct1.Body.Bytes(), &act1Resp); err != nil {
		t.Fatalf("unmarshal act1 resp failed: %v", err)
	}
	if act1Resp.Data.PlanTier != "trial" || act1Resp.Data.ManagedCreditsLeft != 20 || !act1Resp.Data.TrialClaimedByUser {
		t.Fatalf("unexpected first trial status: %+v", act1Resp.Data)
	}

	// 驗證 GET /plugins/career-asset-vault/entitlement 透過靜態掛載子路由正確回傳
	recEnt1 := doJSONReq(t, env.router, http.MethodGet, "/api/v1/workspaces/ws-one/plugins/career-asset-vault/entitlement", ownerTok, nil)
	if recEnt1.Code != http.StatusOK {
		t.Fatalf("expected 200 on entitlement query, got %d body=%s", recEnt1.Code, recEnt1.Body.String())
	}

	// 3. 同帳號於第 2 個工作區（無 BYOK）啟用：應回 402 + TRIAL_ALREADY_CLAIMED 防重刷
	recAct2 := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-two/plugins/career-asset-vault/activate", ownerTok, nil)
	if recAct2.Code != http.StatusPaymentRequired {
		t.Fatalf("expected 402 on second workspace without BYOK, got %d body=%s", recAct2.Code, recAct2.Body.String())
	}
	var blockedResp struct {
		Code string `json:"code"`
	}
	_ = json.Unmarshal(recAct2.Body.Bytes(), &blockedResp)
	if blockedResp.Code != "TRIAL_ALREADY_CLAIMED" {
		t.Fatalf("expected code TRIAL_ALREADY_CLAIMED, got %q", blockedResp.Code)
	}

	// 4. 第 2 個工作區設定 BYOK 金鑰後可放行啟用（不額外發放免費點數）
	seedWorkspace(t, env.dataDir, model.WorkspaceMeta{
		WorkspaceID: "ws-two",
		Name:        "Space Two",
		OwnerEmail:  "owner@example.com",
		Members:     []model.WorkspaceMember{{Email: "owner@example.com", Role: "owner"}},
		Settings:    model.WorkspaceSettings{AIKey: "sk-byok-user-key"},
	})
	recAct2BYOK := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-two/plugins/career-asset-vault/activate", ownerTok, nil)
	if recAct2BYOK.Code != http.StatusOK {
		t.Fatalf("expected 200 on second workspace with BYOK, got %d body=%s", recAct2BYOK.Code, recAct2BYOK.Body.String())
	}
}

func TestIntegration_ViewerPermissionsAndPrivateOnlyFiltering(t *testing.T) {
	env := setupIntegrationEnv(t, false, false)

	ownerTok := seedUser(t, env.dataDir, model.User{
		ID:                 "usr-owner-v",
		Email:              "owner-v@example.com",
		Workspaces:         []string{"ws-perm"},
		DefaultWorkspaceID: "ws-perm",
	})
	viewerTok := seedUser(t, env.dataDir, model.User{
		ID:                 "usr-viewer-v",
		Email:              "viewer-v@example.com",
		Workspaces:         []string{"ws-perm"},
		DefaultWorkspaceID: "ws-perm",
	})
	outsiderTok := seedUser(t, env.dataDir, model.User{
		ID:                 "usr-outsider-v",
		Email:              "outsider-v@example.com",
		Workspaces:         []string{"ws-other"},
		DefaultWorkspaceID: "ws-other",
	})

	seedWorkspace(t, env.dataDir, model.WorkspaceMeta{
		WorkspaceID: "ws-perm",
		Name:        "Perm Space",
		OwnerEmail:  "owner-v@example.com",
		Members: []model.WorkspaceMember{
			{Email: "owner-v@example.com", Role: "owner"},
			{Email: "viewer-v@example.com", Role: "viewer"},
		},
	})
	seedWorkspace(t, env.dataDir, model.WorkspaceMeta{
		WorkspaceID: "ws-other",
		Name:        "Other Space",
		OwnerEmail:  "outsider-v@example.com",
		Members:     []model.WorkspaceMember{{Email: "outsider-v@example.com", Role: "owner"}},
	})

	// owner 建立機密與公開兩筆資產
	recPriv := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-perm/plugins/career-asset-vault/assets", ownerTok, careervault.CareerAssetDraft{
		Category:    "project",
		Title:       "機密營收報表系統",
		Org:         "NDA Corp",
		PrivacyTier: "private_only",
	})
	if recPriv.Code != http.StatusOK {
		t.Fatalf("create private asset failed: %d %s", recPriv.Code, recPriv.Body.String())
	}
	var privResp struct {
		Data struct {
			Asset careervault.CareerAsset `json:"asset"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recPriv.Body.Bytes(), &privResp)

	recPub := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-perm/plugins/career-asset-vault/assets", ownerTok, careervault.CareerAssetDraft{
		Category:    "project",
		Title:       "開源分散式索引器",
		Org:         "OpenTech",
		PrivacyTier: "public_ready",
	})
	if recPub.Code != http.StatusOK {
		t.Fatalf("create public asset failed: %d %s", recPub.Code, recPub.Body.String())
	}

	// viewer 查詢全部資產與企圖指定 privacyTier=private_only，均不可洩漏機密資產
	recViewerList := doJSONReq(t, env.router, http.MethodGet, "/api/v1/workspaces/ws-perm/plugins/career-asset-vault/assets", viewerTok, nil)
	if recViewerList.Code != http.StatusOK {
		t.Fatalf("viewer list assets expected 200, got %d", recViewerList.Code)
	}
	var listResp struct {
		Data struct {
			Assets []careervault.CareerAsset `json:"assets"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recViewerList.Body.Bytes(), &listResp)
	if len(listResp.Data.Assets) != 1 || listResp.Data.Assets[0].PrivacyTier == "private_only" {
		t.Fatalf("viewer must never see private_only assets, got %+v", listResp.Data.Assets)
	}

	recViewerPrivFilter := doJSONReq(t, env.router, http.MethodGet, "/api/v1/workspaces/ws-perm/plugins/career-asset-vault/assets?privacyTier=private_only", viewerTok, nil)
	var listPrivResp struct {
		Data struct {
			Assets []careervault.CareerAsset `json:"assets"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recViewerPrivFilter.Body.Bytes(), &listPrivResp)
	if len(listPrivResp.Data.Assets) != 0 {
		t.Fatalf("viewer querying privacyTier=private_only must get 0 assets, got %d", len(listPrivResp.Data.Assets))
	}

	// viewer 查詢機密資產版本快照應被拒（404）
	recViewerRev := doJSONReq(t, env.router, http.MethodGet, "/api/v1/workspaces/ws-perm/plugins/career-asset-vault/assets/"+privResp.Data.Asset.ID+"/revisions", viewerTok, nil)
	if recViewerRev.Code != http.StatusNotFound {
		t.Fatalf("viewer must not access private_only asset revisions, got %d", recViewerRev.Code)
	}

	// viewer 所有寫入端點必須一律回 403
	writeChecks := []struct {
		method string
		path   string
		body   interface{}
	}{
		{http.MethodPost, "/api/v1/workspaces/ws-perm/plugins/career-asset-vault/assets", careervault.CareerAssetDraft{Title: "hack"}},
		{http.MethodPut, "/api/v1/workspaces/ws-perm/plugins/career-asset-vault/assets/" + privResp.Data.Asset.ID, careervault.UpdateAssetRequest{Title: "hack"}},
		{http.MethodDelete, "/api/v1/workspaces/ws-perm/plugins/career-asset-vault/assets/" + privResp.Data.Asset.ID, nil},
		{http.MethodPost, "/api/v1/workspaces/ws-perm/plugins/career-asset-vault/candidates/extract", careervault.ExtractCandidatesRequest{Items: []careervault.SourceMarkRef{{DocID: "d", BlockID: "b"}}}},
		{http.MethodPost, "/api/v1/workspaces/ws-perm/plugins/career-asset-vault/jd/parse", careervault.ParseJDRequest{RawText: "Go engineer"}},
		{http.MethodPost, "/api/v1/workspaces/ws-perm/plugins/career-asset-vault/templates/compile", careervault.CompileTemplateRequest{Name: "t"}},
		{http.MethodPost, "/api/v1/workspaces/ws-perm/plugins/career-asset-vault/templates", careervault.ResumeTemplateRequest{Name: "t"}},
	}
	for _, tc := range writeChecks {
		rec := doJSONReq(t, env.router, tc.method, tc.path, viewerTok, tc.body)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for viewer %s %s, got %d body=%s", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}

	// 非工作區成員（outsider）連讀取也被拒 403
	recOut := doJSONReq(t, env.router, http.MethodGet, "/api/v1/workspaces/ws-perm/plugins/career-asset-vault/assets", outsiderTok, nil)
	if recOut.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for outsider read, got %d", recOut.Code)
	}
}

func TestIntegration_JobDescriptionSSRFAndAntiBotFallback(t *testing.T) {
	// A. 嚴格 SSRF 防護驗證（不開啟 AllowLoopbackForTest）
	envStrict := setupIntegrationEnv(t, false, false)
	ownerTok := seedUser(t, envStrict.dataDir, model.User{
		ID:                 "usr-ssrf",
		Email:              "ssrf@example.com",
		Workspaces:         []string{"ws-ssrf"},
		DefaultWorkspaceID: "ws-ssrf",
	})
	seedWorkspace(t, envStrict.dataDir, model.WorkspaceMeta{
		WorkspaceID: "ws-ssrf",
		Name:        "SSRF Space",
		OwnerEmail:  "ssrf@example.com",
		Members:     []model.WorkspaceMember{{Email: "ssrf@example.com", Role: "owner"}},
	})

	t.Setenv("AI_API_KEY", "")
	t.Setenv("OPENROUTER_API_KEY", "")

	ssrfURLs := []string{
		"http://127.0.0.1:8080/internal",
		"http://169.254.169.254/latest/meta-data/",
		"http://10.0.0.5/secret",
		"http://metadata.google.internal/computeMetadata/v1/",
		"file:///etc/passwd",
	}
	for _, badURL := range ssrfURLs {
		rec := doJSONReq(t, envStrict.router, http.MethodPost, "/api/v1/workspaces/ws-ssrf/plugins/career-asset-vault/jd/parse", ownerTok, careervault.ParseJDRequest{
			URL: badURL,
		})
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 SSRF block for %s, got %d body=%s", badURL, rec.Code, rec.Body.String())
		}
	}

	// B. 反爬 403/429、SPA 空殼與 JobPosting JSON-LD 解析驗證（開啟測試用 loopback）
	envLoop := setupIntegrationEnv(t, false, true)
	tokLoop := seedUser(t, envLoop.dataDir, model.User{
		ID:                 "usr-jd",
		Email:              "jd@example.com",
		Workspaces:         []string{"ws-jd"},
		DefaultWorkspaceID: "ws-jd",
	})
	seedWorkspace(t, envLoop.dataDir, model.WorkspaceMeta{
		WorkspaceID: "ws-jd",
		Name:        "JD Space",
		OwnerEmail:  "jd@example.com",
		Members:     []model.WorkspaceMember{{Email: "jd@example.com", Role: "owner"}},
	})

	jdSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/blocked-403":
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte("Access Denied"))
		case "/blocked-429":
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte("Rate limited"))
		case "/spa-empty":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte(`<html><body><div id="root">Loading...</div><script>window.__APP__=1;</script></body></html>`))
		case "/valid-job":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte(`<html><head><script type="application/ld+json">{
				"@context": "https://schema.org",
				"@type": "JobPosting",
				"title": "Senior Go Backend Engineer",
				"hiringOrganization": {"@type": "Organization", "name": "Nraft Labs"},
				"description": "<p>Build low-latency Go services with SQLite, Docker, and Cloudflare R2.</p>",
				"skills": ["Go", "SQLite", "Docker"]
			}</script></head><body><h1>Senior Go Backend Engineer</h1></body></html>`))
		}
	}))
	defer jdSrv.Close()

	for _, path := range []string{"/blocked-403", "/blocked-429", "/spa-empty"} {
		rec := doJSONReq(t, envLoop.router, http.MethodPost, "/api/v1/workspaces/ws-jd/plugins/career-asset-vault/jd/parse", tokLoop, careervault.ParseJDRequest{
			URL: jdSrv.URL + path,
		})
		if rec.Code != http.StatusUnprocessableEntity {
			t.Fatalf("expected 422 FETCH_BLOCKED_USE_PASTE for %s, got %d body=%s", path, rec.Code, rec.Body.String())
		}
		var errBody struct {
			Code string `json:"code"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &errBody)
		if errBody.Code != "FETCH_BLOCKED_USE_PASTE" {
			t.Fatalf("expected code FETCH_BLOCKED_USE_PASTE for %s, got %q", path, errBody.Code)
		}
	}

	// 合法 JobPosting JSON-LD 離線拆解
	recOK := doJSONReq(t, envLoop.router, http.MethodPost, "/api/v1/workspaces/ws-jd/plugins/career-asset-vault/jd/parse", tokLoop, careervault.ParseJDRequest{
		URL: jdSrv.URL + "/valid-job",
	})
	if recOK.Code != http.StatusOK {
		t.Fatalf("expected 200 for valid JobPosting JSON-LD, got %d body=%s", recOK.Code, recOK.Body.String())
	}
	var jdResp struct {
		Data careervault.ParseJDResponse `json:"data"`
	}
	if err := json.Unmarshal(recOK.Body.Bytes(), &jdResp); err != nil {
		t.Fatalf("unmarshal jd resp failed: %v", err)
	}
	if jdResp.Data.Requirements.Title != "Senior Go Backend Engineer" || jdResp.Data.Requirements.Company != "Nraft Labs" || jdResp.Data.BillingMode != "manual" {
		t.Fatalf("unexpected parsed JD: %+v", jdResp.Data)
	}
}

func TestIntegration_ZeroHallucinationResumeCompileAndManagedCredits(t *testing.T) {
	env := setupIntegrationEnv(t, false, false)

	var lastPrompt atomic.Value
	var llmMode atomic.Value
	llmMode.Store("mixed_hallucination")

	var pubAssetID, secretAssetID string

	aiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rawReq, _ := io.ReadAll(r.Body)
		lastPrompt.Store(string(rawReq))

		mode := llmMode.Load().(string)
		var content string
		switch mode {
		case "mixed_hallucination":
			content = fmt.Sprintf(`{"items":[
				{"sourceAssetId":"%s","section":"project","heading":"高併發支付架構","bullets":["QPS 提升 3 倍"]},
				{"sourceAssetId":"asset-fake-hallucinated","section":"experience","heading":"捏造經歷","bullets":["營收暴增 900%%"]},
				{"sourceAssetId":"%s","section":"experience","heading":"偷渡機密","bullets":["機密數字"]}
			]}`, pubAssetID, secretAssetID)
		case "all_hallucinated":
			content = `{"items":[{"sourceAssetId":"asset-completely-fake","section":"experience","heading":"完全虛構","bullets":["不存在的數據"]}]}`
		case "invalid_json":
			content = `這不是合法的 JSON 回應`
		case "star_no_metrics":
			content = `{"category":"project","org":"CloudTW","role":"Backend Engineer","title":"資料庫查詢優化","startIso":"2026-01","endIso":"2026-03","star":{"situation":"查詢慢","task":"優化索引","action":"導入 FTS5 trigram","result":"檢索變快"},"metrics":[],"skills":["Go","SQLite"],"suggestedPrivacyTier":"anonymized","followUpQuestion":""}`
		}

		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"model": "mock-gpt",
			"choices": []map[string]interface{}{
				{"message": map[string]interface{}{"content": content}},
			},
			"usage": map[string]interface{}{"total_tokens": 120},
		})
	}))
	defer aiSrv.Close()

	// 設定 managed_env 測試環境變數（導向本地 mock LLM）
	t.Setenv("AI_API_KEY", "sk-managed-server-key")
	t.Setenv("AI_BASE_URL", aiSrv.URL)
	t.Setenv("AI_MODEL", "mock-gpt")

	ownerTok := seedUser(t, env.dataDir, model.User{
		ID:                 "usr-compile",
		Email:              "compile@example.com",
		Workspaces:         []string{"ws-compile"},
		DefaultWorkspaceID: "ws-compile",
	})
	seedWorkspace(t, env.dataDir, model.WorkspaceMeta{
		WorkspaceID: "ws-compile",
		Name:        "Compile Space",
		OwnerEmail:  "compile@example.com",
		Members:     []model.WorkspaceMember{{Email: "compile@example.com", Role: "owner"}},
		Settings: model.WorkspaceSettings{
			InstalledPlugins: map[string]model.InstalledPluginState{
				careervault.PluginID: {PluginID: careervault.PluginID, Enabled: true},
			},
		},
	})

	// 啟用試用取得 20 點託管額度
	recAct := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-compile/plugins/career-asset-vault/activate", ownerTok, nil)
	if recAct.Code != http.StatusOK {
		t.Fatalf("activate failed: %d %s", recAct.Code, recAct.Body.String())
	}

	// 建立 1 筆 private_only 與 1 筆 public_ready 資產
	recSecret := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-compile/plugins/career-asset-vault/assets", ownerTok, careervault.CareerAssetDraft{
		Category:    "project",
		Title:       "SECRET_NDA_ALPHA_999",
		Org:         "TopSecretBank",
		Metrics:     []string{"SECRET_REVENUE_123456"},
		PrivacyTier: "private_only",
	})
	var secResp struct {
		Data struct {
			Asset careervault.CareerAsset `json:"asset"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recSecret.Body.Bytes(), &secResp)
	secretAssetID = secResp.Data.Asset.ID

	recPub := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-compile/plugins/career-asset-vault/assets", ownerTok, careervault.CareerAssetDraft{
		Category:    "project",
		Title:       "高併發支付架構",
		Org:         "FinTech",
		Metrics:     []string{"QPS 提升 3 倍"},
		Skills:      []string{"Go"},
		PrivacyTier: "public_ready",
	})
	var pubResp struct {
		Data struct {
			Asset careervault.CareerAsset `json:"asset"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recPub.Body.Bytes(), &pubResp)
	pubAssetID = pubResp.Data.Asset.ID

	// 1. 編譯時故意把 secretAssetID 塞進 assetIds，且 LLM 夾帶 2 筆幻覺／越權 ID
	recComp := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-compile/plugins/career-asset-vault/templates/compile", ownerTok, careervault.CompileTemplateRequest{
		Name:           "Go 資深工程師客製版",
		TargetPlatform: "ats_pdf",
		LayoutVariant:  "104_ats",
		AssetIDs:       []string{secretAssetID, pubAssetID},
	})
	if recComp.Code != http.StatusOK {
		t.Fatalf("compile expected 200, got %d body=%s", recComp.Code, recComp.Body.String())
	}
	// 驗證送往 LLM 的 Prompt 絕對沒有洩漏機密資產內容或 ID
	sentPrompt, _ := lastPrompt.Load().(string)
	if strings.Contains(sentPrompt, "SECRET_NDA_ALPHA_999") || strings.Contains(sentPrompt, "SECRET_REVENUE_123456") || strings.Contains(sentPrompt, secretAssetID) {
		t.Fatalf("CRITICAL PRIVACY LEAK: private_only asset leaked into LLM prompt!")
	}

	var compResp struct {
		Data careervault.CompileTemplateResponse `json:"data"`
	}
	_ = json.Unmarshal(recComp.Body.Bytes(), &compResp)
	if compResp.Data.RejectedHallucinatedCount != 2 {
		t.Fatalf("expected 2 rejected hallucinated items, got %d", compResp.Data.RejectedHallucinatedCount)
	}
	if len(compResp.Data.Template.SelectedItems) != 1 || compResp.Data.Template.SelectedItems[0].SourceAssetID != pubAssetID {
		t.Fatalf("expected only grounded pubAssetID item to remain, got %+v", compResp.Data.Template.SelectedItems)
	}
	if compResp.Data.ManagedCreditsLeft != 19 {
		t.Fatalf("expected 19 managed credits left, got %d", compResp.Data.ManagedCreditsLeft)
	}

	// 2. 全數幻覺回應：應回 422 拒絕儲存且自動退還預扣點數（維持 19 點）
	llmMode.Store("all_hallucinated")
	recAllFake := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-compile/plugins/career-asset-vault/templates/compile", ownerTok, careervault.CompileTemplateRequest{
		Name: "不該被存下的幻覺模板",
	})
	if recAllFake.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for all-hallucinated output, got %d body=%s", recAllFake.Code, recAllFake.Body.String())
	}
	store, _ := env.registry.Get(env.dataDir, "ws-compile")
	entAfterFake, _ := store.GetEntitlementRecord()
	if entAfterFake.ManagedCreditsLeft != 19 {
		t.Fatalf("expected credit refund after all-hallucinated rejection (19 left), got %d", entAfterFake.ManagedCreditsLeft)
	}

	// 3. 測試標記區塊包含 >2MB 附件圖片 + AI 無效 JSON 退點 + 正常提煉保底追問
	attDir := filepath.Join(env.dataDir, "workspaces", "ws-compile", "attachments")
	_ = os.MkdirAll(attDir, 0755)
	oversized := bytes.Repeat([]byte{0x89, 0x50, 0x4e, 0x47}, (careervault.MaxImageBytes/4)+64)
	_ = os.WriteFile(filepath.Join(attDir, "att-aabbccdd1122.png"), oversized, 0600)

	handler.NotifyPluginDocSaved("ws-compile", model.Document{
		ID:    "doc-worklog",
		Title: "週報",
		Blocks: []model.Block{
			{
				ID:      "blk-img-big",
				Type:    "paragraph",
				Content: "本週完成了資料庫 FTS5 搜尋優化，詳見截圖 /api/v1/workspaces/ws-compile/attachments/att-aabbccdd1122",
				Meta: map[string]interface{}{
					"pluginMarks": map[string]interface{}{
						careervault.PluginID: map[string]interface{}{"markedAt": time.Now().UnixMilli()},
					},
				},
			},
		},
	})

	// 先模擬 AI 回傳無效 JSON：必須退點，維持 19 點
	llmMode.Store("invalid_json")
	recInvalid := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-compile/plugins/career-asset-vault/candidates/extract", ownerTok, careervault.ExtractCandidatesRequest{
		Items: []careervault.SourceMarkRef{{DocID: "doc-worklog", BlockID: "blk-img-big"}},
	})
	if recInvalid.Code != http.StatusBadGateway {
		t.Fatalf("expected 502 on invalid structured JSON, got %d body=%s", recInvalid.Code, recInvalid.Body.String())
	}
	entAfterInv, _ := store.GetEntitlementRecord()
	if entAfterInv.ManagedCreditsLeft != 19 {
		t.Fatalf("expected refund on invalid JSON (19 left), got %d", entAfterInv.ManagedCreditsLeft)
	}

	// 模擬正常提煉但 metrics 與 followUpQuestion 皆空 + 附件超過 2MB：應略過大圖不報 500 並保底補上 1 句追問
	llmMode.Store("star_no_metrics")
	recExt := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-compile/plugins/career-asset-vault/candidates/extract", ownerTok, careervault.ExtractCandidatesRequest{
		Items: []careervault.SourceMarkRef{{DocID: "doc-worklog", BlockID: "blk-img-big"}},
	})
	if recExt.Code != http.StatusOK {
		t.Fatalf("expected 200 with oversized image skipped, got %d body=%s", recExt.Code, recExt.Body.String())
	}
	var extResp struct {
		Data careervault.ExtractCandidatesResponse `json:"data"`
	}
	_ = json.Unmarshal(recExt.Body.Bytes(), &extResp)
	if len(extResp.Data.Candidates) != 1 || strings.TrimSpace(extResp.Data.Candidates[0].FollowUpQuestion) == "" {
		t.Fatalf("expected 1 candidate with fallback followUpQuestion, got %+v", extResp.Data)
	}
	if len(extResp.Data.Warnings) == 0 || extResp.Data.CreditsCharged != 1 || extResp.Data.ManagedCreditsLeft != 18 {
		t.Fatalf("expected oversized image warning and 1 credit charged (18 left), got %+v", extResp.Data)
	}
}

func TestIntegration_ConcurrencyLimit429(t *testing.T) {
	env := setupIntegrationEnv(t, false, true)

	startedCh := make(chan struct{}, 4)
	releaseCh := make(chan struct{})

	slowSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		startedCh <- struct{}{}
		<-releaseCh
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(`<html><body><h1>Backend Engineer</h1><p>We are hiring a senior Go and SQLite backend engineer to build high performance local-first note taking tools with Cloudflare R2 sync and distributed caching.</p></body></html>`))
	}))
	defer slowSrv.Close()

	t.Setenv("AI_API_KEY", "")
	t.Setenv("OPENROUTER_API_KEY", "")

	tok := seedUser(t, env.dataDir, model.User{
		ID:                 "usr-conc",
		Email:              "conc@example.com",
		Workspaces:         []string{"ws-conc"},
		DefaultWorkspaceID: "ws-conc",
	})
	seedWorkspace(t, env.dataDir, model.WorkspaceMeta{
		WorkspaceID: "ws-conc",
		Name:        "Conc Space",
		OwnerEmail:  "conc@example.com",
		Members:     []model.WorkspaceMember{{Email: "conc@example.com", Role: "owner"}},
	})

	// 啟動 2 個慢請求佔滿進程級併發信號量（上限 2）
	var wg sync.WaitGroup
	firstTwoCodes := make([]int, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		idx := i
		go func() {
			defer wg.Done()
			rec := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-conc/plugins/career-asset-vault/jd/parse", tok, careervault.ParseJDRequest{
				URL: slowSrv.URL,
			})
			firstTwoCodes[idx] = rec.Code
		}()
	}

	// 等待前 2 個確實進入上游呼叫
	for i := 0; i < 2; i++ {
		select {
		case <-startedCh:
		case <-time.After(3 * time.Second):
			t.Fatalf("timed out waiting for slot %d to start", i)
		}
	}

	// 第 3 個併發請求應立即觸發 429 + Retry-After: 3 + TOO_MANY_CONCURRENT_OPS
	recThird := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-conc/plugins/career-asset-vault/jd/parse", tok, careervault.ParseJDRequest{
		URL: slowSrv.URL,
	})
	if recThird.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 when concurrent ops > 2, got %d body=%s", recThird.Code, recThird.Body.String())
	}
	if recThird.Header().Get("Retry-After") != "3" {
		t.Fatalf("expected Retry-After: 3, got %q", recThird.Header().Get("Retry-After"))
	}
	var err429 struct {
		Code string `json:"code"`
	}
	_ = json.Unmarshal(recThird.Body.Bytes(), &err429)
	if err429.Code != "TOO_MANY_CONCURRENT_OPS" {
		t.Fatalf("expected code TOO_MANY_CONCURRENT_OPS, got %q", err429.Code)
	}

	close(releaseCh)
	wg.Wait()
	if firstTwoCodes[0] != http.StatusOK || firstTwoCodes[1] != http.StatusOK {
		t.Fatalf("expected first two requests to finish with 200, got %v", firstTwoCodes)
	}
}

func TestIntegration_DeleteWorkspaceClosesVaultAndCleansLocalAndR2(t *testing.T) {
	env := setupIntegrationEnv(t, true, false)

	ownerTok := seedUser(t, env.dataDir, model.User{
		ID:                 "usr-del",
		Email:              "delowner@example.com",
		Workspaces:         []string{"ws-root", "ws-temp"},
		DefaultWorkspaceID: "ws-root",
	})
	seedWorkspace(t, env.dataDir, model.WorkspaceMeta{
		WorkspaceID: "ws-root",
		Name:        "Root Space",
		OwnerEmail:  "delowner@example.com",
		Members:     []model.WorkspaceMember{{Email: "delowner@example.com", Role: "owner"}},
	})
	seedWorkspace(t, env.dataDir, model.WorkspaceMeta{
		WorkspaceID: "ws-temp",
		Name:        "Temp Space",
		OwnerEmail:  "delowner@example.com",
		Members:     []model.WorkspaceMember{{Email: "delowner@example.com", Role: "owner"}},
	})

	// 在 ws-temp 與 ws-root 皆建立資產並備份至 Mock R2
	for _, ws := range []string{"ws-root", "ws-temp"} {
		recCreate := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/"+ws+"/plugins/career-asset-vault/assets", ownerTok, careervault.CareerAssetDraft{
			Category:    "project",
			Title:       "工作區測試資產 " + ws,
			PrivacyTier: "public_ready",
		})
		if recCreate.Code != http.StatusOK {
			t.Fatalf("create asset in %s failed: %d %s", ws, recCreate.Code, recCreate.Body.String())
		}
	}

	tempR2Key := careervault.VaultR2Key("delowner@example.com", "ws-temp")
	rootR2Key := careervault.VaultR2Key("delowner@example.com", "ws-root")
	tempLocalPath := careervault.VaultDBPath(env.dataDir, "ws-temp")

	if !env.s3Mock.HasKey(tempR2Key) || !env.s3Mock.HasKey(rootR2Key) {
		t.Fatalf("expected both ws-temp and ws-root vault.sqlite backed up in Mock R2")
	}
	if _, err := os.Stat(tempLocalPath); err != nil {
		t.Fatalf("expected local ws-temp vault.sqlite to exist before delete: %v", err)
	}
	if !env.registry.IsOpen(env.dataDir, "ws-temp") {
		t.Fatalf("expected ws-temp vault store open before delete")
	}

	// 永久刪除 ws-temp：觸發 DeleteWorkspace -> CloseWorkspacePluginStores -> os.RemoveAll -> R2 DeleteKeysByPrefix
	recDel := doJSONReq(t, env.router, http.MethodDelete, "/api/v1/workspaces/ws-temp", ownerTok, nil)
	if recDel.Code != http.StatusOK {
		t.Fatalf("DeleteWorkspace ws-temp expected 200, got %d body=%s", recDel.Code, recDel.Body.String())
	}

	// 1. vault.sqlite 連線已關閉並自 Registry 移除
	if env.registry.IsOpen(env.dataDir, "ws-temp") {
		t.Fatalf("expected ws-temp vault store closed by CloseWorkspacePluginStores")
	}
	// 2. 本地工作區與插件目錄已徹底刪除
	if _, err := os.Stat(filepath.Join(env.dataDir, "workspaces", "ws-temp")); !os.IsNotExist(err) {
		t.Fatalf("expected local ws-temp directory removed completely, err=%v", err)
	}
	// 3. 等待非同步背景 R2 DeleteKeysByPrefix 清理完成，確認 ws-temp 雲端備份消失而 ws-root 完好無缺
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if !env.s3Mock.HasKey(tempR2Key) {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if env.s3Mock.HasKey(tempR2Key) {
		t.Fatalf("expected R2 key %s to be deleted after DeleteWorkspace", tempR2Key)
	}
	if !env.s3Mock.HasKey(rootR2Key) {
		t.Fatalf("ws-root R2 key %s must remain intact!", rootR2Key)
	}
}

func TestIntegration_FullWorkflowMarksApproveRollbackAndTemplates(t *testing.T) {
	env := setupIntegrationEnv(t, false, false)

	aiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"model": "mock-byok",
			"choices": []map[string]interface{}{
				{"message": map[string]interface{}{
					"content": `{"category":"experience","org":"","role":"Tech Lead","title":"雲端遷移架構升級","startIso":"2025-01","endIso":"2025-12","star":{"situation":"舊架構維護成本高","task":"遷移至雲原生架構","action":"主導微服務切分與自動化部署","result":"部署速度顯著提升"},"metrics":[],"skills":["Go","Docker","Kubernetes"],"suggestedPrivacyTier":"anonymized","followUpQuestion":"部署速度具體提升幾倍？"}`,
				}},
			},
			"usage": map[string]interface{}{"total_tokens": 80},
		})
	}))
	defer aiSrv.Close()

	t.Setenv("AI_API_KEY", "")
	t.Setenv("OPENROUTER_API_KEY", "")

	tok := seedUser(t, env.dataDir, model.User{
		ID:                 "usr-full",
		Email:              "full@example.com",
		Workspaces:         []string{"ws-full"},
		DefaultWorkspaceID: "ws-full",
	})
	seedWorkspace(t, env.dataDir, model.WorkspaceMeta{
		WorkspaceID: "ws-full",
		Name:        "Full Flow Space",
		OwnerEmail:  "full@example.com",
		Members:     []model.WorkspaceMember{{Email: "full@example.com", Role: "owner"}},
		Settings: model.WorkspaceSettings{
			InstalledPlugins: map[string]model.InstalledPluginState{
				careervault.PluginID: {PluginID: careervault.PluginID, Enabled: true},
			},
		},
	})

	// 在磁碟直接寫入 1 篇帶標記的日常筆記，測試 ?rescan=true 補漏重掃
	docPath := filepath.Join(env.dataDir, "workspaces", "ws-full", "docs", "doc-rescan.json")
	if err := storage.WriteJSONAtomic(docPath, model.Document{
		ID:          "doc-rescan",
		WorkspaceID: "ws-full",
		Title:       "年度架構回顧",
		Blocks: []model.Block{
			{
				ID:      "blk-a",
				Type:    "paragraph",
				Content: "主導微服務切分與 CI/CD 自動化部署",
				Meta: map[string]interface{}{
					"pluginMarks": map[string]interface{}{
						careervault.PluginID: map[string]interface{}{"markedAt": 1765770000000},
					},
				},
			},
			{
				ID:      "blk-b",
				Type:    "paragraph",
				Content: "協助新人環境建置指南",
				Meta: map[string]interface{}{
					"pluginMarks": map[string]interface{}{
						careervault.PluginID: map[string]interface{}{"markedAt": 1765770005000},
					},
				},
			},
		},
	}); err != nil {
		t.Fatalf("seed doc failed: %v", err)
	}

	// 1. GET /marks?rescan=true
	recMarks := doJSONReq(t, env.router, http.MethodGet, "/api/v1/workspaces/ws-full/plugins/career-asset-vault/marks?rescan=true", tok, nil)
	if recMarks.Code != http.StatusOK {
		t.Fatalf("marks rescan expected 200, got %d body=%s", recMarks.Code, recMarks.Body.String())
	}
	var marksResp struct {
		Data struct {
			Marks []careervault.SourceMark `json:"marks"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recMarks.Body.Bytes(), &marksResp)
	if len(marksResp.Data.Marks) != 2 {
		t.Fatalf("expected 2 rescanned marks, got %d", len(marksResp.Data.Marks))
	}

	// 2. 無金鑰時 POST /candidates/extract -> 422 AI_UNAVAILABLE_MANUAL_ONLY
	recNoAI := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-full/plugins/career-asset-vault/candidates/extract", tok, careervault.ExtractCandidatesRequest{
		Items: []careervault.SourceMarkRef{{DocID: "doc-rescan", BlockID: "blk-a"}},
	})
	if recNoAI.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 AI_UNAVAILABLE_MANUAL_ONLY, got %d body=%s", recNoAI.Code, recNoAI.Body.String())
	}

	// 超過批次上限 10 筆 -> 400
	tooMany := make([]careervault.SourceMarkRef, 11)
	for i := range tooMany {
		tooMany[i] = careervault.SourceMarkRef{DocID: "doc-rescan", BlockID: fmt.Sprintf("blk-%d", i)}
	}
	recTooMany := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-full/plugins/career-asset-vault/candidates/extract", tok, careervault.ExtractCandidatesRequest{
		Items: tooMany,
	})
	if recTooMany.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for >10 items batch, got %d", recTooMany.Code)
	}

	// 3. 啟用試用 (20 點) 後設定 BYOK：驗證 BYOK 免扣點直通！
	_ = doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-full/plugins/career-asset-vault/activate", tok, nil)
	seedWorkspace(t, env.dataDir, model.WorkspaceMeta{
		WorkspaceID: "ws-full",
		Name:        "Full Flow Space",
		OwnerEmail:  "full@example.com",
		Members:     []model.WorkspaceMember{{Email: "full@example.com", Role: "owner"}},
		Settings: model.WorkspaceSettings{
			AIProvider: "openai",
			AIKey:      "sk-byok-secret",
			AIBaseURL:  aiSrv.URL,
			AIModel:    "mock-byok",
			InstalledPlugins: map[string]model.InstalledPluginState{
				careervault.PluginID: {PluginID: careervault.PluginID, Enabled: true},
			},
		},
	})

	recBYOK := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-full/plugins/career-asset-vault/candidates/extract", tok, careervault.ExtractCandidatesRequest{
		Items: []careervault.SourceMarkRef{
			{DocID: "doc-rescan", BlockID: "blk-a"},
			{DocID: "doc-rescan", BlockID: "blk-b"},
		},
	})
	if recBYOK.Code != http.StatusOK {
		t.Fatalf("BYOK extract expected 200, got %d body=%s", recBYOK.Code, recBYOK.Body.String())
	}
	var byokResp struct {
		Data careervault.ExtractCandidatesResponse `json:"data"`
	}
	_ = json.Unmarshal(recBYOK.Body.Bytes(), &byokResp)
	if byokResp.Data.BillingMode != "byok" || byokResp.Data.CreditsCharged != 0 || byokResp.Data.ManagedCreditsLeft != 20 || len(byokResp.Data.Candidates) != 2 {
		t.Fatalf("expected BYOK free pass with 2 candidates and 20 credits untouched, got %+v", byokResp.Data)
	}

	// 4. 查詢 GET /candidates，拍板第 1 筆並忽略第 2 筆
	recListCand := doJSONReq(t, env.router, http.MethodGet, "/api/v1/workspaces/ws-full/plugins/career-asset-vault/candidates", tok, nil)
	if recListCand.Code != http.StatusOK {
		t.Fatalf("list candidates failed: %d", recListCand.Code)
	}
	var candA, candB careervault.AssetCandidate
	for _, c := range byokResp.Data.Candidates {
		if c.SourceBlockID == "blk-a" {
			candA = c
		} else {
			candB = c
		}
	}

	recApp := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-full/plugins/career-asset-vault/candidates/"+candA.ID+"/approve", tok, careervault.ApproveCandidateRequest{
		Asset:          candA.DraftAsset,
		FollowUpAnswer: "部署時間從 45 分鐘縮短至 6 分鐘（提升 7.5 倍）",
		PrivacyTier:    "anonymized",
	})
	if recApp.Code != http.StatusOK {
		t.Fatalf("approve candidate expected 200, got %d body=%s", recApp.Code, recApp.Body.String())
	}
	var appResp struct {
		Data struct {
			Asset careervault.CareerAsset `json:"asset"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recApp.Body.Bytes(), &appResp)
	approved := appResp.Data.Asset
	if approved.TrustTier != "L2_logged" || approved.Evidence == nil || approved.Evidence.BlockID != "blk-a" || approved.Org != "某科技企業" || len(approved.Metrics) == 0 {
		t.Fatalf("unexpected approved asset: %+v", approved)
	}

	recIgn := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-full/plugins/career-asset-vault/candidates/"+candB.ID+"/ignore", tok, nil)
	if recIgn.Code != http.StatusOK {
		t.Fatalf("ignore candidate expected 200, got %d", recIgn.Code)
	}
	// 再次提煉已忽略區塊（原文未變）應自動略過不產生重複候選
	recReExt := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-full/plugins/career-asset-vault/candidates/extract", tok, careervault.ExtractCandidatesRequest{
		Items: []careervault.SourceMarkRef{{DocID: "doc-rescan", BlockID: "blk-b"}},
	})
	var reExtResp struct {
		Data careervault.ExtractCandidatesResponse `json:"data"`
	}
	_ = json.Unmarshal(recReExt.Body.Bytes(), &reExtResp)
	if len(reExtResp.Data.Candidates) != 0 || reExtResp.Data.SkippedCount != 1 {
		t.Fatalf("ignored block must be skipped when content hash unchanged, got %+v", reExtResp.Data)
	}

	// 5. PUT /assets/{id} -> GET /revisions -> POST /rollback -> DELETE /assets/{id}
	recUpd := doJSONReq(t, env.router, http.MethodPut, "/api/v1/workspaces/ws-full/plugins/career-asset-vault/assets/"+approved.ID, tok, careervault.UpdateAssetRequest{
		Category:     approved.Category,
		Org:          approved.Org,
		Role:         "Principal Architect",
		Title:        "雲端遷移架構升級 v2",
		Star:         approved.Star,
		Metrics:      approved.Metrics,
		Skills:       approved.Skills,
		PrivacyTier:  "public_ready",
		ChangeReason: "補充架構師職責",
	})
	if recUpd.Code != http.StatusOK {
		t.Fatalf("update asset expected 200, got %d body=%s", recUpd.Code, recUpd.Body.String())
	}

	recRevs := doJSONReq(t, env.router, http.MethodGet, "/api/v1/workspaces/ws-full/plugins/career-asset-vault/assets/"+approved.ID+"/revisions", tok, nil)
	var revsResp struct {
		Data struct {
			Revisions []careervault.AssetRevision `json:"revisions"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recRevs.Body.Bytes(), &revsResp)
	if len(revsResp.Data.Revisions) != 2 {
		t.Fatalf("expected 2 revisions, got %d", len(revsResp.Data.Revisions))
	}
	v1RevID := revsResp.Data.Revisions[1].RevisionID
	recRb := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-full/plugins/career-asset-vault/assets/"+approved.ID+"/rollback", tok, careervault.RollbackRevisionRequest{
		RevisionID: v1RevID,
	})
	if recRb.Code != http.StatusOK {
		t.Fatalf("rollback expected 200, got %d body=%s", recRb.Code, recRb.Body.String())
	}

	// 6. 移除 BYOK 後測離線確定性 compile + 模板 CRUD + 機密資產防夾帶
	seedWorkspace(t, env.dataDir, model.WorkspaceMeta{
		WorkspaceID: "ws-full",
		Name:        "Full Flow Space",
		OwnerEmail:  "full@example.com",
		Members:     []model.WorkspaceMember{{Email: "full@example.com", Role: "owner"}},
	})
	recPriv := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-full/plugins/career-asset-vault/assets", tok, careervault.CareerAssetDraft{
		Category:    "project",
		Title:       "機密不外洩",
		PrivacyTier: "private_only",
	})
	var privCreateResp struct {
		Data struct {
			Asset careervault.CareerAsset `json:"asset"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recPriv.Body.Bytes(), &privCreateResp)

	recOfflineCompile := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-full/plugins/career-asset-vault/templates/compile", tok, careervault.CompileTemplateRequest{
		Name:           "離線靜態模板",
		TargetPlatform: "104",
		LayoutVariant:  "104_ats",
		TargetRole:     "Go Tech Lead",
	})
	if recOfflineCompile.Code != http.StatusOK {
		t.Fatalf("offline deterministic compile expected 200, got %d body=%s", recOfflineCompile.Code, recOfflineCompile.Body.String())
	}
	var offCompResp struct {
		Data careervault.CompileTemplateResponse `json:"data"`
	}
	_ = json.Unmarshal(recOfflineCompile.Body.Bytes(), &offCompResp)
	if offCompResp.Data.BillingMode != "manual" || len(offCompResp.Data.Template.SelectedItems) != 1 || offCompResp.Data.Template.SelectedItems[0].SourceAssetID != approved.ID {
		t.Fatalf("unexpected offline compiled template: %+v", offCompResp.Data)
	}

	// 手動 POST /templates 若企圖塞入 private_only 資產必須回 422 拒絕
	recHackTpl := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-full/plugins/career-asset-vault/templates", tok, careervault.ResumeTemplateRequest{
		Name:           "企圖夾帶機密",
		TargetPlatform: "ats_pdf",
		LayoutVariant:  "104_ats",
		SelectedItems: []careervault.CompiledResumeItem{
			{SourceAssetID: privCreateResp.Data.Asset.ID, Section: "project", Heading: "hack", Bullets: []string{"leak"}},
		},
	})
	if recHackTpl.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 blocking private_only asset in manual template, got %d", recHackTpl.Code)
	}

	// GET / PUT / DELETE /templates
	tplID := offCompResp.Data.Template.ID
	recTpls := doJSONReq(t, env.router, http.MethodGet, "/api/v1/workspaces/ws-full/plugins/career-asset-vault/templates", tok, nil)
	if recTpls.Code != http.StatusOK {
		t.Fatalf("list templates expected 200, got %d", recTpls.Code)
	}
	recPutTpl := doJSONReq(t, env.router, http.MethodPut, "/api/v1/workspaces/ws-full/plugins/career-asset-vault/templates/"+tplID, tok, careervault.ResumeTemplateRequest{
		Name:           "已微調 104 模板",
		Kind:           "role_preset",
		TargetPlatform: "104",
		LayoutVariant:  "104_ats",
		SelectedItems:  offCompResp.Data.Template.SelectedItems,
	})
	if recPutTpl.Code != http.StatusOK {
		t.Fatalf("update template expected 200, got %d body=%s", recPutTpl.Code, recPutTpl.Body.String())
	}
	recDelTpl := doJSONReq(t, env.router, http.MethodDelete, "/api/v1/workspaces/ws-full/plugins/career-asset-vault/templates/"+tplID, tok, nil)
	if recDelTpl.Code != http.StatusOK {
		t.Fatalf("delete template expected 200, got %d", recDelTpl.Code)
	}
	recDelAsset := doJSONReq(t, env.router, http.MethodDelete, "/api/v1/workspaces/ws-full/plugins/career-asset-vault/assets/"+approved.ID, tok, nil)
	if recDelAsset.Code != http.StatusOK {
		t.Fatalf("delete asset expected 200, got %d", recDelAsset.Code)
	}
}

func TestIntegration_JDParseAIWithCreditsAndImageExtraction(t *testing.T) {
	env := setupIntegrationEnv(t, false, false)

	var aiMode atomic.Value
	aiMode.Store("jd_ok")
	var gotImageCount atomic.Int32

	aiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rawBody, _ := io.ReadAll(r.Body)
		if strings.Contains(string(rawBody), "image_url") {
			gotImageCount.Add(1)
		}
		mode := aiMode.Load().(string)
		w.Header().Set("Content-Type", "application/json")
		switch mode {
		case "jd_fail":
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"error":"upstream failed"}`))
			return
		case "jd_ok":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"model": "mock-jd",
				"choices": []map[string]interface{}{
					{"message": map[string]interface{}{
						"content": `{"title":"Staff Go Engineer","company":"FinTech Corp","mustHaveSkills":["Go","SQLite"],"niceToHaveSkills":["Cloudflare"],"keywords":["Go","ATS"],"responsibilities":["Design storage engine"],"summary":"Lead backend architecture"}`,
					}},
				},
				"usage": map[string]interface{}{"total_tokens": 90},
			})
		case "extract_ok":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"model": "mock-vision",
				"choices": []map[string]interface{}{
					{"message": map[string]interface{}{
						"content": `{"category":"project","org":"FinTech","role":"Staff","title":"效能監控儀表板","startIso":"2026-01","endIso":"2026-06","star":{"situation":"缺乏觀測","task":"建置監控","action":"導入指標收集","result":"異常定位快 5 倍"},"metrics":["MTTR 縮短 80%"],"skills":["Go","SQLite"],"suggestedPrivacyTier":"public_ready","followUpQuestion":""}`,
					}},
				},
				"usage": map[string]interface{}{"total_tokens": 110},
			})
		}
	}))
	defer aiSrv.Close()

	t.Setenv("AI_API_KEY", "sk-managed-jd-key")
	t.Setenv("AI_BASE_URL", aiSrv.URL)
	t.Setenv("AI_MODEL", "mock-jd")

	tok := seedUser(t, env.dataDir, model.User{
		ID:                 "usr-jdai",
		Email:              "jdai@example.com",
		Workspaces:         []string{"ws-jdai"},
		DefaultWorkspaceID: "ws-jdai",
	})
	seedWorkspace(t, env.dataDir, model.WorkspaceMeta{
		WorkspaceID: "ws-jdai",
		Name:        "JD AI Space",
		OwnerEmail:  "jdai@example.com",
		Members:     []model.WorkspaceMember{{Email: "jdai@example.com", Role: "owner"}},
	})

	// 僅給予 1 點託管額度測試扣點、退點與餘額不足 402
	store, err := env.registry.Get(env.dataDir, "ws-jdai")
	if err != nil {
		t.Fatalf("get store failed: %v", err)
	}
	_, _ = store.UpsertEntitlementRecord(careervault.EntitlementRecord{
		WorkspaceID:        "ws-jdai",
		PlanTier:           "trial",
		ManagedCreditsLeft: 1,
	})

	// 1. JD AI 上游 500 失敗 -> 必須自動退還點數（仍剩 1 點）
	aiMode.Store("jd_fail")
	recFail := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-jdai/plugins/career-asset-vault/jd/parse", tok, careervault.ParseJDRequest{
		RawText: "Hiring Staff Go Engineer with SQLite and Cloudflare experience.",
	})
	if recFail.Code == http.StatusOK {
		t.Fatalf("expected error on upstream 500, got 200")
	}
	entAfterFail, _ := store.GetEntitlementRecord()
	if entAfterFail.ManagedCreditsLeft != 1 {
		t.Fatalf("expected 1 credit refunded after JD AI failure, got %d", entAfterFail.ManagedCreditsLeft)
	}

	// 2. JD AI 成功 -> 扣除 1 點（剩 0 點）並回傳結構化 JDRequirements
	aiMode.Store("jd_ok")
	recOK := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-jdai/plugins/career-asset-vault/jd/parse", tok, careervault.ParseJDRequest{
		RawText: "Hiring Staff Go Engineer with SQLite and Cloudflare experience.",
	})
	if recOK.Code != http.StatusOK {
		t.Fatalf("expected 200 for JD AI parse, got %d body=%s", recOK.Code, recOK.Body.String())
	}
	var jdResp struct {
		Data careervault.ParseJDResponse `json:"data"`
	}
	_ = json.Unmarshal(recOK.Body.Bytes(), &jdResp)
	if jdResp.Data.BillingMode != "managed_env" || jdResp.Data.ManagedCreditsLeft != 0 || jdResp.Data.Requirements.Title != "Staff Go Engineer" {
		t.Fatalf("unexpected JD AI parse response: %+v", jdResp.Data)
	}

	// 3. 點數已歸零，再次呼叫應回 402 INSUFFICIENT_CREDITS
	recZero := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-jdai/plugins/career-asset-vault/jd/parse", tok, careervault.ParseJDRequest{
		RawText: "Another JD",
	})
	if recZero.Code != http.StatusPaymentRequired {
		t.Fatalf("expected 402 INSUFFICIENT_CREDITS when credits=0, got %d body=%s", recZero.Code, recZero.Body.String())
	}

	// 4. 補充 2 點並測試 fallbackReadMarkFromDoc + 合法小圖附件 + 合法手動 CreateTemplate
	_, _ = store.RefundCredits(2)
	attDir := filepath.Join(env.dataDir, "workspaces", "ws-jdai", "attachments")
	_ = os.MkdirAll(attDir, 0755)
	// 寫入 1x1 合法 PNG 小圖（<2MB）
	tinyPNG := []byte{
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
		0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
		0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
		0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
		0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
		0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
		0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
		0x42, 0x60, 0x82,
	}
	_ = os.WriteFile(filepath.Join(attDir, "att-11223344aabb.png"), tinyPNG, 0600)
	_ = storage.WriteJSONAtomic(filepath.Join(env.dataDir, "workspaces", "ws-jdai", "docs", "doc-direct.json"), model.Document{
		ID:    "doc-direct",
		Title: "截圖週報",
		Blocks: []model.Block{
			{
				ID:      "blk-img-small",
				Type:    "image",
				Content: "/api/v1/workspaces/ws-jdai/attachments/att-11223344aabb",
				Meta:    map[string]interface{}{"caption": "監控延遲下降截圖"},
			},
		},
	})

	aiMode.Store("extract_ok")
	recImg := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-jdai/plugins/career-asset-vault/candidates/extract", tok, careervault.ExtractCandidatesRequest{
		Items: []careervault.SourceMarkRef{{DocID: "doc-direct", BlockID: "blk-img-small"}},
	})
	if recImg.Code != http.StatusOK {
		t.Fatalf("expected 200 extracting valid small image via fallback doc read, got %d body=%s", recImg.Code, recImg.Body.String())
	}
	if gotImageCount.Load() == 0 {
		t.Fatalf("expected valid small attachment image to be sent to multimodal LLM")
	}

	// 手動建立合法常駐模板 (POST /templates)
	recTpl := doJSONReq(t, env.router, http.MethodPost, "/api/v1/workspaces/ws-jdai/plugins/career-asset-vault/templates", tok, careervault.ResumeTemplateRequest{
		Name:           "手動建立常駐模板",
		Kind:           "role_preset",
		TargetPlatform: "1111",
		LayoutVariant:  "cake_dense",
		SelectedItems:  []careervault.CompiledResumeItem{},
	})
	if recTpl.Code != http.StatusOK {
		t.Fatalf("manual create template expected 200, got %d body=%s", recTpl.Code, recTpl.Body.String())
	}
}
