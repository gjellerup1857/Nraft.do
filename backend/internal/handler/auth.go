package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/mail"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/publish"
	"nraft.do/backend/internal/storage"
)

const (
	defaultGoogleTokenInfoURL = "https://oauth2.googleapis.com/tokeninfo"
	defaultGoogleUserInfoURL  = "https://www.googleapis.com/oauth2/v3/userinfo"
)

type ipRateWindow struct {
	count   int
	resetAt time.Time
}

type AuthHandler struct {
	DataDir              string
	R2Publisher          *publish.R2Publisher
	GoogleTokenInfoURL   string       // 選填：僅供測試注入本地 mock OAuth tokeninfo 端點
	GoogleUserInfoURL    string       // 選填：僅供測試注入本地 mock OAuth userinfo 端點
	GoogleClientID       string       // 選填：覆蓋 GOOGLE_CLIENT_ID 環境變數以校驗 aud/azp
	HTTPClient           *http.Client // 選填：預設 10s Timeout
	EnforceProdChecks    bool         // 選填：僅供測試於 go test 中強制啟用生產級安全檢核（非測試環境恆為開啟）
	LoginRateLimitPerMin int          // 選填：覆蓋單一 IP 每分鐘登入嘗試次數上限（生產預設 60）

	loginRateMu      sync.Mutex
	loginRateBuckets map[string]*ipRateWindow
}

var (
	dummyBcryptOnce sync.Once
	dummyBcryptHash []byte
)

func getDummyBcryptHash() []byte {
	dummyBcryptOnce.Do(func() {
		h, err := bcrypt.GenerateFromPassword([]byte("nraft-constant-time-dummy-password"), bcrypt.DefaultCost)
		if err == nil {
			dummyBcryptHash = h
		}
	})
	return dummyBcryptHash
}

func (h *AuthHandler) isStrictAuthMode() bool {
	return !testing.Testing() || h.EnforceProdChecks
}

func extractClientIP(r *http.Request) string {
	addr := strings.TrimSpace(r.RemoteAddr)
	if addr == "" {
		return "unknown"
	}
	if host, _, err := net.SplitHostPort(addr); err == nil && host != "" {
		return host
	}
	return addr
}

func (h *AuthHandler) allowLoginAttempt(r *http.Request) bool {
	limit := h.LoginRateLimitPerMin
	if limit <= 0 {
		if h.isStrictAuthMode() {
			limit = 60
		} else {
			limit = 600
		}
	}
	ip := extractClientIP(r)
	now := time.Now()

	h.loginRateMu.Lock()
	defer h.loginRateMu.Unlock()

	if h.loginRateBuckets == nil {
		h.loginRateBuckets = make(map[string]*ipRateWindow)
	}
	if len(h.loginRateBuckets) > 2048 {
		for k, win := range h.loginRateBuckets {
			if now.After(win.resetAt) {
				delete(h.loginRateBuckets, k)
			}
		}
	}
	win, exists := h.loginRateBuckets[ip]
	if !exists || now.After(win.resetAt) {
		h.loginRateBuckets[ip] = &ipRateWindow{
			count:   1,
			resetAt: now.Add(time.Minute),
		}
		return true
	}
	if win.count >= limit {
		return false
	}
	win.count++
	return true
}

func parseStrictEmail(raw string) (string, bool) {
	if strings.ContainsAny(raw, "\r\n\x00") {
		return "", false
	}
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == "" || len(trimmed) > 254 {
		return "", false
	}
	addr, err := mail.ParseAddress(trimmed)
	if err != nil || addr == nil {
		return "", false
	}
	normalized := strings.ToLower(strings.TrimSpace(addr.Address))
	if normalized == "" || normalized != trimmed {
		return "", false
	}
	atIdx := strings.LastIndex(normalized, "@")
	if atIdx <= 0 || atIdx >= len(normalized)-1 {
		return "", false
	}
	domain := normalized[atIdx+1:]
	if !strings.Contains(domain, ".") || strings.HasPrefix(domain, ".") || strings.HasSuffix(domain, ".") {
		return "", false
	}
	return normalized, true
}

func decodeAuthPayload(w http.ResponseWriter, r *http.Request, dst interface{}) (int, string) {
	if r.Body == nil {
		return http.StatusBadRequest, "Invalid request payload"
	}
	limited := http.MaxBytesReader(w, r.Body, 64<<10)
	if err := json.NewDecoder(limited).Decode(dst); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			return http.StatusRequestEntityTooLarge, "Request payload too large"
		}
		return http.StatusBadRequest, "Invalid request payload"
	}
	return http.StatusOK, ""
}

type RegisterRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

type LoginRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

func writeAuthErrorJSON(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{
		"error": msg,
	})
}

func (h *AuthHandler) httpClient() *http.Client {
	if h.HTTPClient != nil {
		return h.HTTPClient
	}
	return &http.Client{Timeout: 10 * time.Second}
}

func (h *AuthHandler) loadUsers() (map[string]model.User, error) {
	return readUsersSnapshot(h.DataDir)
}

func (h *AuthHandler) mergeExistingWorkspaces(current []string, existingWS []string) []string {
	mergedWS := append([]string(nil), current...)
	wsSeen := make(map[string]bool, len(mergedWS))
	for _, w := range mergedWS {
		wsSeen[w] = true
	}
	for _, w := range existingWS {
		if !wsSeen[w] {
			mergedWS = append(mergedWS, w)
			wsSeen[w] = true
		}
	}
	if len(existingWS) > 0 && len(mergedWS) > 0 && mergedWS[0] != existingWS[0] {
		reordered := make([]string, 0, len(mergedWS))
		reordered = append(reordered, existingWS[0])
		for _, w := range mergedWS {
			if w != existingWS[0] {
				reordered = append(reordered, w)
			}
		}
		mergedWS = reordered
	} else if len(mergedWS) == 0 && len(existingWS) > 0 {
		mergedWS = append([]string(nil), existingWS...)
	}
	return mergedWS
}

// initUserWorkspaceAndSyncR2 為新註冊或首次 SSO 登入的不同信箱用戶建立專屬隔離工作區、預設資料夾並同步至 R2
func (h *AuthHandler) initUserWorkspaceAndSyncR2(r *http.Request, user *model.User, workspaceID, wsName string, folders []model.Folder) model.WorkspaceMeta {
	now := time.Now().UnixMilli()
	email := strings.ToLower(strings.TrimSpace(user.Email))
	displayName := user.DisplayName
	if displayName == "" {
		displayName = strings.Split(email, "@")[0]
	}

	meta := model.WorkspaceMeta{
		WorkspaceID: workspaceID,
		Name:        wsName,
		Type:        "personal",
		OwnerEmail:  email,
		Members: []model.WorkspaceMember{
			{
				Email:   email,
				Name:    displayName,
				Role:    "owner",
				AddedAt: now,
			},
		},
		Folders:   folders,
		DocMeta:   make(map[string]model.DocSummary),
		UpdatedAt: now,
	}

	wUnlock := lockWorkspace(h.DataDir, workspaceID)
	metaPath := filepath.Join(h.DataDir, "workspaces", workspaceID, "meta.json")
	_ = storage.WriteJSONAtomic(metaPath, meta)

	graphPath := filepath.Join(h.DataDir, "workspaces", workspaceID, "graph.json")
	_ = storage.WriteJSONAtomic(graphPath, model.GraphData{
		Nodes:     []model.GraphNode{},
		Links:     []model.GraphLink{},
		Backlinks: make(map[string][]string),
	})
	wUnlock()

	if h.R2Publisher != nil {
		r2Ctx, r2Cancel := newR2SyncContext()
		defer r2Cancel()
		logR2SyncErr("SyncUserProfile", workspaceID, email, h.R2Publisher.SyncUserProfile(r2Ctx, email, map[string]interface{}{
			"id":          user.ID,
			"email":       email,
			"displayName": displayName,
			"provider":    user.Provider,
			"workspaces":  user.Workspaces,
			"createdAt":   user.CreatedAt,
		}))
		logR2SyncErr("SyncWorkspaceMeta", workspaceID, "meta.json", h.R2Publisher.SyncWorkspaceMeta(r2Ctx, email, workspaceID, meta))
		for _, f := range folders {
			logR2SyncErr("SyncWorkspaceFolder", workspaceID, f.ID, h.R2Publisher.SyncWorkspaceFolder(r2Ctx, email, workspaceID, f.ID, f))
		}
	}
	return meta
}

var errEmailAlreadyRegistered = errors.New("email already registered")

func (h *AuthHandler) Register(w http.ResponseWriter, r *http.Request) {
	var req RegisterRequest
	if status, msg := decodeAuthPayload(w, r, &req); status != http.StatusOK {
		writeAuthErrorJSON(w, status, msg)
		return
	}

	normalizedEmail, validEmail := parseStrictEmail(req.Email)
	if !validEmail {
		writeAuthErrorJSON(w, http.StatusBadRequest, "Invalid email format")
		return
	}
	req.Email = normalizedEmail

	pwLen := len([]byte(req.Password))
	if pwLen == 0 {
		writeAuthErrorJSON(w, http.StatusBadRequest, "Password is required")
		return
	}
	if pwLen > 72 {
		writeAuthErrorJSON(w, http.StatusBadRequest, "Password must not exceed 72 bytes")
		return
	}
	if h.isStrictAuthMode() && pwLen < 6 {
		writeAuthErrorJSON(w, http.StatusBadRequest, "Password must be at least 6 characters")
		return
	}

	// 先在鎖外計算 bcrypt 雜湊，避免持鎖執行高 CPU 運算阻塞其他帳號操作
	hash, err := bcrypt.GenerateFromPassword([]byte(req.Password), bcrypt.DefaultCost)
	if err != nil {
		writeAuthErrorJSON(w, http.StatusInternalServerError, "Failed to hash password")
		return
	}

	userID := "usr-" + uuid.New().String()[:8]
	workspaceID := "ws-" + uuid.New().String()[:8]
	newUser := model.User{
		ID:                 userID,
		Email:              req.Email,
		PasswordHash:       string(hash),
		Workspaces:         []string{workspaceID},
		DefaultWorkspaceID: workspaceID,
		CreatedAt:          time.Now().UnixMilli(),
	}

	err = updateUsersLocked(h.DataDir, h.R2Publisher, func(users map[string]model.User) (bool, error) {
		if _, exists := users[req.Email]; exists {
			return false, errEmailAlreadyRegistered
		}
		users[req.Email] = newUser
		return true, nil
	})
	if errors.Is(err, errEmailAlreadyRegistered) {
		writeAuthErrorJSON(w, http.StatusConflict, "Email already registered")
		return
	}
	if err != nil {
		writeAuthErrorJSON(w, http.StatusInternalServerError, "Failed to persist user")
		return
	}

	// 初始化使用者專屬工作區目錄與元資料並同步至 R2（無預設「根目錄」資料夾）
	h.initUserWorkspaceAndSyncR2(r, &newUser, workspaceID, "個人空間", []model.Folder{})

	token, err := auth.GenerateTokenWithVersion(userID, workspaceID, newUser.TokenVersion)
	if err != nil {
		writeAuthErrorJSON(w, http.StatusInternalServerError, "Failed to generate token")
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"token":       token,
			"user":        newUser.ToPublic(),
			"workspaceId": workspaceID,
		},
	})
}

func (h *AuthHandler) Login(w http.ResponseWriter, r *http.Request) {
	if !h.allowLoginAttempt(r) {
		w.Header().Set("Retry-After", "60")
		writeAuthErrorJSON(w, http.StatusTooManyRequests, "Too many login attempts, please try again later")
		return
	}

	var req LoginRequest
	if status, msg := decodeAuthPayload(w, r, &req); status != http.StatusOK {
		writeAuthErrorJSON(w, status, msg)
		return
	}

	req.Email = strings.ToLower(strings.TrimSpace(req.Email))
	users, err := h.loadUsers()
	if err != nil {
		writeAuthErrorJSON(w, http.StatusInternalServerError, "Internal storage error")
		return
	}

	user, exists := users[req.Email]
	isBcryptHash := exists && strings.HasPrefix(user.PasswordHash, "$2")
	hashToCompare := getDummyBcryptHash()
	if isBcryptHash {
		hashToCompare = []byte(user.PasswordHash)
	}
	cmpErr := bcrypt.CompareHashAndPassword(hashToCompare, []byte(req.Password))
	if !exists || !isBcryptHash || cmpErr != nil {
		writeAuthErrorJSON(w, http.StatusUnauthorized, "Invalid email or password")
		return
	}

	wsID := resolveUserDefaultWorkspaceID(h.DataDir, &user, req.Email)
	if wsID == "" {
		wsID = "default"
	}

	token, err := auth.GenerateTokenWithVersion(user.ID, wsID, user.TokenVersion)
	if err != nil {
		writeAuthErrorJSON(w, http.StatusInternalServerError, "Failed to generate token")
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"token":       token,
			"user":        user.ToPublic(),
			"workspaceId": wsID,
		},
	})
}

type GoogleAuthRequest struct {
	Credential string `json:"credential"` // Google ID Token
}

type GoogleTokenInfo struct {
	Iss              string `json:"iss"`
	Aud              string `json:"aud"`
	Sub              string `json:"sub"`
	Email            string `json:"email"`
	EmailVerified    string `json:"email_verified"`
	Name             string `json:"name"`
	Picture          string `json:"picture"`
	GivenName        string `json:"given_name"`
	FamilyName       string `json:"family_name"`
	ErrorDescription string `json:"error_description"`
}

func (h *AuthHandler) expectedGoogleClientIDs() []string {
	raw := strings.TrimSpace(h.GoogleClientID)
	if raw == "" {
		raw = strings.TrimSpace(os.Getenv("GOOGLE_CLIENT_ID"))
	}
	if raw == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if trimmed := strings.TrimSpace(p); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

// GetPublicAuthConfig 回傳前端登入頁所需之公開 OAuth Client ID（僅暴露非機密之公開識別碼）
func (h *AuthHandler) GetPublicAuthConfig(w http.ResponseWriter, r *http.Request) {
	clientID := ""
	if ids := h.expectedGoogleClientIDs(); len(ids) > 0 {
		clientID = ids[0]
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"googleClientId": clientID,
		},
	})
}

// verifyGoogleIDToken 請求 Google TokenInfo 驗證 ID Token（含 QueryEscape、10s Timeout、EmailVerified 與 GOOGLE_CLIENT_ID Aud 檢核）
func (h *AuthHandler) verifyGoogleIDToken(ctx context.Context, credential string) (*GoogleTokenInfo, int, string) {
	cred := strings.TrimSpace(credential)
	if cred == "" {
		return nil, http.StatusBadRequest, "Missing Google credential"
	}

	baseURL := strings.TrimSpace(h.GoogleTokenInfoURL)
	if baseURL == "" {
		baseURL = defaultGoogleTokenInfoURL
	}
	endpoint := baseURL + "?id_token=" + url.QueryEscape(cred)

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, http.StatusBadRequest, "無效的 Google 驗證請求"
	}

	resp, err := h.httpClient().Do(httpReq)
	if err != nil {
		return nil, http.StatusBadGateway, "無法連線至 Google 驗證伺服器: " + err.Error()
	}
	defer resp.Body.Close()

	var tokenInfo GoogleTokenInfo
	if err := json.NewDecoder(resp.Body).Decode(&tokenInfo); err != nil {
		return nil, http.StatusInternalServerError, "解析 Google 驗證回應失敗"
	}

	if resp.StatusCode != http.StatusOK || strings.TrimSpace(tokenInfo.Email) == "" {
		errMsg := strings.TrimSpace(tokenInfo.ErrorDescription)
		if errMsg == "" {
			errMsg = "無效或已過期的 Google 憑證"
		}
		return nil, http.StatusUnauthorized, "Google 認證失敗: " + errMsg
	}

	if !strings.EqualFold(strings.TrimSpace(tokenInfo.EmailVerified), "true") {
		return nil, http.StatusUnauthorized, "Google 認證失敗: 電子郵件尚未完成驗證"
	}

	// [H-S10] 強制檢核 Google ID Token 發行者 (iss)
	iss := strings.TrimSpace(tokenInfo.Iss)
	isValidGoogleIss := iss == "https://accounts.google.com" || iss == "accounts.google.com"
	if iss != "" {
		if !isValidGoogleIss {
			return nil, http.StatusUnauthorized, "Google 認證失敗: 無效的 Token 發行者 (iss)"
		}
	} else if h.isStrictAuthMode() || strings.TrimSpace(h.GoogleTokenInfoURL) == "" {
		return nil, http.StatusUnauthorized, "Google 認證失敗: 缺少有效的 Token 發行者 (iss)"
	}

	allowedAuds := h.expectedGoogleClientIDs()
	if len(allowedAuds) == 0 {
		if h.isStrictAuthMode() && !strings.EqualFold(strings.TrimSpace(os.Getenv("ALLOW_UNVERIFIED_GOOGLE_AUD")), "true") {
			return nil, http.StatusServiceUnavailable, "Google OAuth 未完成安全配置：請管理員設定 GOOGLE_CLIENT_ID"
		}
	} else {
		audMatched := false
		tokenAud := strings.TrimSpace(tokenInfo.Aud)
		for _, allowed := range allowedAuds {
			if tokenAud == allowed {
				audMatched = true
				break
			}
		}
		if !audMatched {
			return nil, http.StatusUnauthorized, "Google 認證失敗: Token 受眾 (aud) 與本應用程式不符"
		}
	}

	return &tokenInfo, http.StatusOK, ""
}

type googleAccessTokenInfo struct {
	Azp              string      `json:"azp"`
	Aud              string      `json:"aud"`
	Sub              string      `json:"sub"`
	Email            string      `json:"email"`
	EmailVerified    interface{} `json:"email_verified"`
	ExpiresIn        interface{} `json:"expires_in"`
	Error            string      `json:"error"`
	ErrorDescription string      `json:"error_description"`
}

type googleUserInfo struct {
	Sub              string      `json:"sub"`
	Email            string      `json:"email"`
	EmailVerified    interface{} `json:"email_verified"`
	Name             string      `json:"name"`
	Picture          string      `json:"picture"`
	Error            string      `json:"error"`
	ErrorDescription string      `json:"error_description"`
}

func parseFlexibleBool(v interface{}) (bool, bool) {
	switch val := v.(type) {
	case bool:
		return val, true
	case string:
		trimmed := strings.TrimSpace(val)
		if trimmed == "" {
			return false, false
		}
		if strings.EqualFold(trimmed, "true") {
			return true, true
		}
		if strings.EqualFold(trimmed, "false") {
			return false, true
		}
		return false, false
	default:
		return false, false
	}
}

func parseFlexibleInt64(v interface{}) (int64, bool) {
	switch val := v.(type) {
	case float64:
		return int64(val), true
	case int64:
		return val, true
	case int:
		return int64(val), true
	case json.Number:
		n, err := val.Int64()
		return n, err == nil
	case string:
		trimmed := strings.TrimSpace(val)
		if trimmed == "" {
			return 0, false
		}
		n, err := strconv.ParseInt(trimmed, 10, 64)
		return n, err == nil
	default:
		return 0, false
	}
}

func matchesAllowedClientID(allowedIDs []string, candidates ...string) bool {
	for _, cand := range candidates {
		trimmed := strings.TrimSpace(cand)
		if trimmed == "" {
			continue
		}
		for _, allowed := range allowedIDs {
			if trimmed == allowed {
				return true
			}
		}
	}
	return false
}

// verifyGoogleAccessToken 請求 Google tokeninfo 與 userinfo 端點雙重驗證 OAuth2 Access Token
// 絕不信任客戶端傳入的 email，完全以 Google 官方端點回傳之已驗證身分資訊為準。
func (h *AuthHandler) verifyGoogleAccessToken(ctx context.Context, accessToken string) (*GoogleTokenInfo, int, string) {
	tok := strings.TrimSpace(accessToken)
	if tok == "" {
		return nil, http.StatusBadRequest, "Missing Google access token"
	}

	tokenInfoBase := strings.TrimSpace(h.GoogleTokenInfoURL)
	if tokenInfoBase == "" {
		tokenInfoBase = defaultGoogleTokenInfoURL
	}
	tokenInfoEndpoint := tokenInfoBase + "?access_token=" + url.QueryEscape(tok)

	tiReq, err := http.NewRequestWithContext(ctx, http.MethodGet, tokenInfoEndpoint, nil)
	if err != nil {
		return nil, http.StatusBadRequest, "無效的 Google Access Token 驗證請求"
	}

	client := h.httpClient()
	tiResp, err := client.Do(tiReq)
	if err != nil {
		return nil, http.StatusBadGateway, "無法連線至 Google 驗證伺服器: " + err.Error()
	}
	defer tiResp.Body.Close()

	var ti googleAccessTokenInfo
	if err := json.NewDecoder(tiResp.Body).Decode(&ti); err != nil {
		return nil, http.StatusUnauthorized, "Google 認證失敗: 解析 TokenInfo 回應失敗"
	}

	if tiResp.StatusCode != http.StatusOK || strings.TrimSpace(ti.Error) != "" {
		errMsg := strings.TrimSpace(ti.ErrorDescription)
		if errMsg == "" {
			errMsg = strings.TrimSpace(ti.Error)
		}
		if errMsg == "" {
			errMsg = "無效或已過期的 Google Access Token"
		}
		return nil, http.StatusUnauthorized, "Google 認證失敗: " + errMsg
	}

	if ti.ExpiresIn != nil {
		expSec, ok := parseFlexibleInt64(ti.ExpiresIn)
		if !ok || expSec <= 0 {
			return nil, http.StatusUnauthorized, "Google 認證失敗: Access Token 已過期"
		}
	}

	if ti.EmailVerified != nil {
		if verified, present := parseFlexibleBool(ti.EmailVerified); present && !verified {
			return nil, http.StatusUnauthorized, "Google 認證失敗: 電子郵件尚未完成驗證"
		}
	}

	allowedAuds := h.expectedGoogleClientIDs()
	if len(allowedAuds) == 0 {
		if h.isStrictAuthMode() && !strings.EqualFold(strings.TrimSpace(os.Getenv("ALLOW_UNVERIFIED_GOOGLE_AUD")), "true") {
			return nil, http.StatusServiceUnavailable, "Google OAuth 未完成安全配置：請管理員設定 GOOGLE_CLIENT_ID"
		}
	} else if !matchesAllowedClientID(allowedAuds, ti.Aud, ti.Azp) {
		return nil, http.StatusUnauthorized, "Google 認證失敗: Token 受眾 (aud/azp) 與本應用程式不符"
	}

	userInfoEndpoint := strings.TrimSpace(h.GoogleUserInfoURL)
	if userInfoEndpoint == "" {
		userInfoEndpoint = defaultGoogleUserInfoURL
	}

	uiReq, err := http.NewRequestWithContext(ctx, http.MethodGet, userInfoEndpoint, nil)
	if err != nil {
		return nil, http.StatusBadRequest, "無效的 Google 使用者資訊請求"
	}
	uiReq.Header.Set("Authorization", "Bearer "+tok)

	uiResp, err := client.Do(uiReq)
	if err != nil {
		return nil, http.StatusBadGateway, "無法連線至 Google 使用者資訊伺服器: " + err.Error()
	}
	defer uiResp.Body.Close()

	var ui googleUserInfo
	if err := json.NewDecoder(uiResp.Body).Decode(&ui); err != nil {
		return nil, http.StatusUnauthorized, "Google 認證失敗: 解析使用者資訊回應失敗"
	}

	verifiedEmail := strings.ToLower(strings.TrimSpace(ui.Email))
	if uiResp.StatusCode != http.StatusOK || strings.TrimSpace(ui.Error) != "" || verifiedEmail == "" {
		errMsg := strings.TrimSpace(ui.ErrorDescription)
		if errMsg == "" {
			errMsg = strings.TrimSpace(ui.Error)
		}
		if errMsg == "" {
			errMsg = "無法取得已驗證的 Google 使用者資訊"
		}
		return nil, http.StatusUnauthorized, "Google 認證失敗: " + errMsg
	}

	emailVerified, hasVerifiedFlag := parseFlexibleBool(ui.EmailVerified)
	if !hasVerifiedFlag || !emailVerified {
		return nil, http.StatusUnauthorized, "Google 認證失敗: 電子郵件尚未完成驗證"
	}

	tiEmail := strings.ToLower(strings.TrimSpace(ti.Email))
	if tiEmail != "" && tiEmail != verifiedEmail {
		return nil, http.StatusUnauthorized, "Google 認證失敗: TokenInfo 與 UserInfo 信箱不一致"
	}

	sub := strings.TrimSpace(ui.Sub)
	tiSub := strings.TrimSpace(ti.Sub)
	if sub != "" && tiSub != "" && sub != tiSub {
		return nil, http.StatusUnauthorized, "Google 認證失敗: TokenInfo 與 UserInfo 身分識別不一致"
	}
	if sub == "" {
		sub = tiSub
	}

	return &GoogleTokenInfo{
		Aud:           strings.TrimSpace(ti.Aud),
		Sub:           sub,
		Email:         verifiedEmail,
		EmailVerified: "true",
		Name:          strings.TrimSpace(ui.Name),
		Picture:       strings.TrimSpace(ui.Picture),
	}, http.StatusOK, ""
}

// FindExistingWorkspacesForOwner 掃描磁碟以尋找指定信箱所擁有的工作區，優先返回個人工作區且文檔數量最多者
func (h *AuthHandler) FindExistingWorkspacesForOwner(email string) []string {
	email = strings.ToLower(strings.TrimSpace(email))
	if email == "" {
		return nil
	}

	wsBaseDir := filepath.Join(h.DataDir, "workspaces")
	entries, err := os.ReadDir(wsBaseDir)
	if err != nil {
		return nil
	}

	type wsCandidate struct {
		id       string
		docCount int
		isPerson bool
	}

	var candidates []wsCandidate

	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		wsID := entry.Name()
		metaPath := filepath.Join(wsBaseDir, wsID, "meta.json")
		var meta model.WorkspaceMeta
		rUnlock := rLockWorkspace(h.DataDir, wsID)
		readErr := storage.ReadJSON(metaPath, &meta)
		rUnlock()
		if readErr == nil {
			if strings.EqualFold(meta.OwnerEmail, email) {
				docsDir := filepath.Join(wsBaseDir, wsID, "docs")
				docEntries, _ := os.ReadDir(docsDir)
				docCnt := 0
				for _, de := range docEntries {
					if !de.IsDir() && strings.HasSuffix(de.Name(), ".json") {
						docCnt++
					}
				}
				isPerson := (meta.Type == "personal" || meta.Type == "")
				candidates = append(candidates, wsCandidate{
					id:       wsID,
					docCount: docCnt,
					isPerson: isPerson,
				})
			}
		}
	}

	sort.SliceStable(candidates, func(i, j int) bool {
		if candidates[i].isPerson != candidates[j].isPerson {
			return candidates[i].isPerson
		}
		if candidates[i].docCount != candidates[j].docCount {
			return candidates[i].docCount > candidates[j].docCount
		}
		return candidates[i].id < candidates[j].id
	})

	var result []string
	seen := make(map[string]bool)
	for _, c := range candidates {
		if !seen[c.id] {
			seen[c.id] = true
			result = append(result, c.id)
		}
	}
	return result
}

// hasExistingWorkspaceAssociation 檢查該信箱在磁碟上是否已是任一工作區的擁有者或成員（防止無憑證 SSO 冒名接管或搶註）
func (h *AuthHandler) hasExistingWorkspaceAssociation(email string) bool {
	email = strings.ToLower(strings.TrimSpace(email))
	if email == "" {
		return false
	}
	wsBaseDir := filepath.Join(h.DataDir, "workspaces")
	entries, err := os.ReadDir(wsBaseDir)
	if err != nil {
		return false
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		wsID := entry.Name()
		metaPath := filepath.Join(wsBaseDir, wsID, "meta.json")
		var meta model.WorkspaceMeta
		rUnlock := rLockWorkspace(h.DataDir, wsID)
		readErr := storage.ReadJSON(metaPath, &meta)
		rUnlock()
		if readErr != nil {
			continue
		}
		if strings.EqualFold(meta.OwnerEmail, email) {
			return true
		}
		for _, m := range meta.Members {
			if strings.EqualFold(m.Email, email) {
				return true
			}
		}
		for _, docSummary := range meta.DocMeta {
			for _, c := range docSummary.Collaborators {
				if strings.EqualFold(c.Email, email) {
					return true
				}
			}
		}
	}
	return false
}

// completeVerifiedOAuthLogin 在 OAuth 憑證完成伺服器端簽章驗證後，安全登入既有帳號或建立新帳號並重連其既有工作區
func (h *AuthHandler) completeVerifiedOAuthLogin(w http.ResponseWriter, r *http.Request, provider, sub, email, displayName, avatarURL string) {
	email = strings.ToLower(strings.TrimSpace(email))
	if displayName == "" {
		displayName = strings.Split(email, "@")[0]
	}

	existingWS := h.FindExistingWorkspacesForOwner(email)
	var finalUser model.User
	var finalWsID string
	needInitWorkspace := false

	err := updateUsersLocked(h.DataDir, h.R2Publisher, func(users map[string]model.User) (bool, error) {
		user, exists := users[email]
		if exists {
			normProvider := strings.ToLower(strings.TrimSpace(provider))
			prevProvider := strings.ToLower(strings.TrimSpace(user.Provider))
			isPreviouslyVerifiedSameOAuth := prevProvider == normProvider &&
				(strings.HasPrefix(user.PasswordHash, normProvider+"-oauth2-") || user.PasswordHash == "oauth-verified-locked")
			if !isPreviouslyVerifiedSameOAuth {
				// [H-S10] 合併既有未經此 OAuth 驗證的帳號時，強制遞增 TokenVersion 撤銷搶註者可能持有的所有舊 JWT
				user.TokenVersion++
				if prevProvider == "" || prevProvider == "password" || prevProvider == "sso" ||
					strings.HasPrefix(user.PasswordHash, "$2") || strings.HasPrefix(user.PasswordHash, "sso-oauth-") {
					// 鎖定舊密碼雜湊，阻斷搶註者事後以舊密碼登入
					user.PasswordHash = "oauth-verified-locked"
				}
			}

			user.Workspaces = h.mergeExistingWorkspaces(user.Workspaces, existingWS)
			wsID := resolveUserDefaultWorkspaceID(h.DataDir, &user, email)
			if wsID == "" {
				wsID = "default"
			}
			if user.DefaultWorkspaceID == "" && wsID != "default" {
				user.DefaultWorkspaceID = wsID
			}
			user.DisplayName = displayName
			if avatarURL != "" {
				user.AvatarURL = avatarURL
			}
			user.Provider = provider
			users[email] = user
			finalUser = user
			finalWsID = wsID
			return true, nil
		}

		userID := "usr-" + uuid.New().String()[:8]
		var workspaceID string
		var workspaces []string
		if len(existingWS) > 0 {
			workspaceID = existingWS[0]
			workspaces = existingWS
		} else {
			workspaceID = "ws-" + uuid.New().String()[:8]
			workspaces = []string{workspaceID}
			needInitWorkspace = true
		}

		newUser := model.User{
			ID:                 userID,
			Email:              email,
			PasswordHash:       provider + "-oauth2-" + sub,
			Workspaces:         workspaces,
			DefaultWorkspaceID: workspaceID,
			CreatedAt:          time.Now().UnixMilli(),
			Provider:           provider,
			DisplayName:        displayName,
			AvatarURL:          avatarURL,
		}
		users[email] = newUser
		finalUser = newUser
		finalWsID = workspaceID
		return true, nil
	})
	if err != nil {
		writeAuthErrorJSON(w, http.StatusInternalServerError, "無法持久化使用者")
		return
	}

	if needInitWorkspace {
		h.initUserWorkspaceAndSyncR2(r, &finalUser, finalWsID, "個人空間", []model.Folder{})
	}

	token, err := auth.GenerateTokenWithVersion(finalUser.ID, finalWsID, finalUser.TokenVersion)
	if err != nil {
		writeAuthErrorJSON(w, http.StatusInternalServerError, "簽發 Token 失敗")
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"token":       token,
			"user":        finalUser.ToPublic(),
			"workspaceId": finalWsID,
		},
	})
}

func (h *AuthHandler) GoogleLogin(w http.ResponseWriter, r *http.Request) {
	var req GoogleAuthRequest
	if status, msg := decodeAuthPayload(w, r, &req); status != http.StatusOK {
		writeAuthErrorJSON(w, status, msg)
		return
	}
	if strings.TrimSpace(req.Credential) == "" {
		writeAuthErrorJSON(w, http.StatusBadRequest, "Missing Google credential")
		return
	}

	tokenInfo, errStatus, errMsg := h.verifyGoogleIDToken(r.Context(), req.Credential)
	if errStatus != http.StatusOK || tokenInfo == nil {
		writeAuthErrorJSON(w, errStatus, errMsg)
		return
	}

	h.completeVerifiedOAuthLogin(w, r, "google", tokenInfo.Sub, tokenInfo.Email, tokenInfo.Name, tokenInfo.Picture)
}

type SSORequest struct {
	Provider    string `json:"provider"` // "google" | "apple" | "microsoft"
	Email       string `json:"email"`
	DisplayName string `json:"displayName"`
	AvatarURL   string `json:"avatarUrl"`
	Credential  string `json:"credential,omitempty"`  // Google ID Token (已驗證 OAuth 憑證)
	IDToken     string `json:"idToken,omitempty"`     // Credential 別名
	AccessToken string `json:"accessToken,omitempty"` // Google OAuth2 Access Token
}

var errSSORequiresVerifiedToken = errors.New("sso requires verified oauth token")

func (h *AuthHandler) SSOLogin(w http.ResponseWriter, r *http.Request) {
	var req SSORequest
	if status, msg := decodeAuthPayload(w, r, &req); status != http.StatusOK {
		writeAuthErrorJSON(w, status, msg)
		return
	}

	req.Provider = strings.ToLower(strings.TrimSpace(req.Provider))
	if req.Provider == "" {
		req.Provider = "google"
	}

	// 若提供真實 Google OAuth ID Token 或 Access Token，優先透過 Google 官方驗證後再允許登入既有帳號或重連工作區
	cred := strings.TrimSpace(req.Credential)
	if cred == "" {
		cred = strings.TrimSpace(req.IDToken)
	}
	if cred != "" {
		if req.Provider != "google" {
			writeAuthErrorJSON(w, http.StatusUnauthorized, "不支援的 OAuth 憑證提供者")
			return
		}
		tokenInfo, errStatus, errMsg := h.verifyGoogleIDToken(r.Context(), cred)
		if errStatus != http.StatusOK || tokenInfo == nil {
			writeAuthErrorJSON(w, errStatus, errMsg)
			return
		}
		displayName := tokenInfo.Name
		if displayName == "" {
			displayName = req.DisplayName
		}
		avatarURL := tokenInfo.Picture
		if avatarURL == "" {
			avatarURL = req.AvatarURL
		}
		h.completeVerifiedOAuthLogin(w, r, "google", tokenInfo.Sub, tokenInfo.Email, displayName, avatarURL)
		return
	}

	accessTok := strings.TrimSpace(req.AccessToken)
	if accessTok != "" {
		if req.Provider != "google" {
			writeAuthErrorJSON(w, http.StatusUnauthorized, "不支援的 OAuth 憑證提供者")
			return
		}
		tokenInfo, errStatus, errMsg := h.verifyGoogleAccessToken(r.Context(), accessTok)
		if errStatus != http.StatusOK || tokenInfo == nil {
			writeAuthErrorJSON(w, errStatus, errMsg)
			return
		}
		displayName := tokenInfo.Name
		if displayName == "" {
			displayName = req.DisplayName
		}
		avatarURL := tokenInfo.Picture
		if avatarURL == "" {
			avatarURL = req.AvatarURL
		}
		h.completeVerifiedOAuthLogin(w, r, "google", tokenInfo.Sub, tokenInfo.Email, displayName, avatarURL)
		return
	}

	// [H-S10] 生產環境（未顯式設置 ALLOW_DEV_UNVERIFIED_SSO=true）一律拒絕無 OAuth 憑證之 SSO 請求
	if h.isStrictAuthMode() && !strings.EqualFold(strings.TrimSpace(os.Getenv("ALLOW_DEV_UNVERIFIED_SSO")), "true") {
		writeAuthErrorJSON(w, http.StatusUnauthorized, "SSO 登入必須提供經官方驗證的 OAuth 憑證")
		return
	}

	// 無 OAuth 憑證模式（僅限測試或顯式開啟開發旗標）：嚴格禁止登入或接管任何既有帳號、既有工作區或已受邀工作區成員
	req.Email = strings.ToLower(strings.TrimSpace(req.Email))
	if req.Email == "" {
		req.Email = req.Provider + "_" + uuid.New().String()[:8] + "@sso.nraft.do"
	}

	if req.DisplayName == "" {
		req.DisplayName = strings.ToUpper(req.Provider[:1]) + req.Provider[1:] + " 使用者"
	}

	if h.hasExistingWorkspaceAssociation(req.Email) {
		writeAuthErrorJSON(w, http.StatusUnauthorized, "此信箱已關聯既有工作區或成員權限，請改用密碼登入或提供已驗證的 OAuth 憑證")
		return
	}

	userID := "usr-" + uuid.New().String()[:8]
	workspaceID := "ws-" + uuid.New().String()[:8]
	newUser := model.User{
		ID:                 userID,
		Email:              req.Email,
		PasswordHash:       "sso-oauth-" + req.Provider,
		Workspaces:         []string{workspaceID},
		DefaultWorkspaceID: workspaceID,
		CreatedAt:          time.Now().UnixMilli(),
		Provider:           req.Provider,
		DisplayName:        req.DisplayName,
		AvatarURL:          req.AvatarURL,
	}

	err := updateUsersLocked(h.DataDir, h.R2Publisher, func(users map[string]model.User) (bool, error) {
		if _, exists := users[req.Email]; exists {
			return false, errSSORequiresVerifiedToken
		}
		users[req.Email] = newUser
		return true, nil
	})
	if errors.Is(err, errSSORequiresVerifiedToken) {
		writeAuthErrorJSON(w, http.StatusUnauthorized, "此帳號已存在，禁止免憑證 SSO 直接登入；請使用密碼登入或通過官方 OAuth 驗證")
		return
	}
	if err != nil {
		writeAuthErrorJSON(w, http.StatusInternalServerError, "Failed to persist user")
		return
	}

	// 僅為全新且無任何既有工作區關聯的帳號建立全新隔離空白工作區，絕不重連他人既有工作區
	h.initUserWorkspaceAndSyncR2(r, &newUser, workspaceID, "個人空間", []model.Folder{})

	token, err := auth.GenerateTokenWithVersion(userID, workspaceID, newUser.TokenVersion)
	if err != nil {
		writeAuthErrorJSON(w, http.StatusInternalServerError, "Failed to generate token")
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"token":       token,
			"user":        newUser.ToPublic(),
			"workspaceId": workspaceID,
		},
	})
}

type RevokeSessionsRequest struct {
	KeepCurrentSession bool `json:"keepCurrentSession,omitempty"`
}

var errAuthUserNotFound = errors.New("auth user not found")

// RevokeSessions 撤銷當前登入帳號所有已簽發的工作階段 JWT（遞增該帳號 TokenVersion，不動任何筆記、資料夾或他人工作階段）
func (h *AuthHandler) RevokeSessions(w http.ResponseWriter, r *http.Request) {
	userID := strings.TrimSpace(auth.GetUserID(r))
	if userID == "" {
		writeAuthErrorJSON(w, http.StatusUnauthorized, "Unauthorized")
		return
	}

	var req RevokeSessionsRequest
	if r.Body != nil {
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&req)
	}

	var newVersion int64
	var updatedUser model.User
	var updatedEmail string
	err := updateUsersLocked(h.DataDir, h.R2Publisher, func(users map[string]model.User) (bool, error) {
		for emailKey, u := range users {
			if u.ID == userID {
				u.TokenVersion++
				users[emailKey] = u
				newVersion = u.TokenVersion
				updatedUser = u
				updatedEmail = emailKey
				return true, nil
			}
		}
		return false, errAuthUserNotFound
	})
	if errors.Is(err, errAuthUserNotFound) {
		writeAuthErrorJSON(w, http.StatusNotFound, "User not found")
		return
	}
	if err != nil {
		writeAuthErrorJSON(w, http.StatusInternalServerError, "Failed to revoke sessions")
		return
	}

	respData := map[string]interface{}{
		"revoked":      true,
		"tokenVersion": newVersion,
	}

	if req.KeepCurrentSession {
		wsID := strings.TrimSpace(auth.GetWorkspaceID(r))
		if wsID == "" {
			wsID = resolveUserDefaultWorkspaceID(h.DataDir, &updatedUser, updatedEmail)
		}
		if wsID == "" {
			wsID = "default"
		}
		newToken, tokErr := auth.GenerateTokenWithVersion(userID, wsID, newVersion)
		if tokErr != nil {
			writeAuthErrorJSON(w, http.StatusInternalServerError, "Failed to reissue token")
			return
		}
		respData["token"] = newToken
		respData["workspaceId"] = wsID
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": respData,
	})
}
