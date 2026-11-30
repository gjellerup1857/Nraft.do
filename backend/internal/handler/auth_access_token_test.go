package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"golang.org/x/crypto/bcrypt"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

func seedTestWorkspaceAndUser(t *testing.T, dataDir, userID, wsID, email, passwordHash string) {
	t.Helper()
	usersPath := filepath.Join(dataDir, "users.json")
	users := make(map[string]model.User)
	_ = storage.ReadJSON(usersPath, &users)
	users[email] = model.User{
		ID:           userID,
		Email:        email,
		PasswordHash: passwordHash,
		Workspaces:   []string{wsID},
		CreatedAt:    time.Now().UnixMilli(),
		Provider:     "google",
		DisplayName:  "Seed User",
	}
	if err := storage.WriteJSONAtomic(usersPath, users); err != nil {
		t.Fatalf("failed to write users.json: %v", err)
	}

	meta := model.WorkspaceMeta{
		WorkspaceID: wsID,
		Name:        "個人空間",
		Type:        "personal",
		OwnerEmail:  email,
		Members: []model.WorkspaceMember{
			{Email: email, Name: "Seed User", Role: "owner", AddedAt: time.Now().UnixMilli()},
		},
		Folders: []model.Folder{},
		DocMeta: map[string]model.DocSummary{
			"doc-seed-1": {
				ID:         "doc-seed-1",
				Title:      "Existing Note",
				OwnerEmail: email,
				CreatedAt:  time.Now().UnixMilli(),
				UpdatedAt:  time.Now().UnixMilli(),
			},
		},
		UpdatedAt: time.Now().UnixMilli(),
	}
	metaPath := filepath.Join(dataDir, "workspaces", wsID, "meta.json")
	if err := storage.WriteJSONAtomic(metaPath, meta); err != nil {
		t.Fatalf("failed to write meta.json: %v", err)
	}
}

func TestSSOLogin_GoogleAccessToken_ExistingUserAndWorkspaceReconnect(t *testing.T) {
	dataDir := t.TempDir()
	seedTestWorkspaceAndUser(t, dataDir, "usr-existing-1", "ws-existing-1", "alice@example.com", "google-oauth2-sub-alice")

	var gotBearer string
	var gotAccessTokenQuery string
	mockGoogle := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/tokeninfo":
			gotAccessTokenQuery = r.URL.Query().Get("access_token")
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"azp":            "test-client-id.apps.googleusercontent.com",
				"aud":            "test-client-id.apps.googleusercontent.com",
				"sub":            "sub-alice-123",
				"email":          "alice@example.com",
				"email_verified": "true",
				"expires_in":     "3599",
			})
		case "/userinfo":
			gotBearer = r.Header.Get("Authorization")
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"sub":            "sub-alice-123",
				"email":          "alice@example.com",
				"email_verified": true,
				"name":           "Alice Wang",
				"picture":        "https://example.com/alice.png",
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer mockGoogle.Close()

	authHandler := &AuthHandler{
		DataDir:            dataDir,
		GoogleTokenInfoURL: mockGoogle.URL + "/tokeninfo",
		GoogleUserInfoURL:  mockGoogle.URL + "/userinfo",
		GoogleClientID:     "test-client-id.apps.googleusercontent.com",
	}
	docHandler := &DocHandler{DataDir: dataDir}

	r := chi.NewRouter()
	r.Post("/api/v1/auth/sso", authHandler.SSOLogin)
	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddleware)
		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(WorkspaceAccessMiddleware(dataDir))
			ws.Get("/meta", docHandler.GetMeta)
		})
	})

	body := `{"provider":"google","email":"alice@example.com","accessToken":"ya29.valid-access-token"}`
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/sso", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK for valid Google accessToken, got %d: %s", rec.Code, rec.Body.String())
	}
	if gotAccessTokenQuery != "ya29.valid-access-token" {
		t.Fatalf("expected tokeninfo query access_token, got %q", gotAccessTokenQuery)
	}
	if gotBearer != "Bearer ya29.valid-access-token" {
		t.Fatalf("expected Authorization Bearer header to userinfo, got %q", gotBearer)
	}

	var resp struct {
		Code int `json:"code"`
		Data struct {
			Token       string     `json:"token"`
			WorkspaceID string     `json:"workspaceId"`
			User        model.User `json:"user"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to decode response: %v", err)
	}
	if resp.Code != 0 || resp.Data.Token == "" || resp.Data.WorkspaceID != "ws-existing-1" {
		t.Fatalf("unexpected SSO response: %+v", resp)
	}
	if resp.Data.User.Email != "alice@example.com" || resp.Data.User.DisplayName != "Alice Wang" {
		t.Fatalf("unexpected user profile in response: %+v", resp.Data.User)
	}

	// Verify returned JWT can immediately access existing workspace meta without 401
	metaReq := httptest.NewRequest(http.MethodGet, "/api/v1/workspaces/ws-existing-1/meta", nil)
	metaReq.Header.Set("Authorization", "Bearer "+resp.Data.Token)
	metaRec := httptest.NewRecorder()
	r.ServeHTTP(metaRec, metaReq)
	if metaRec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK accessing /meta with issued JWT, got %d: %s", metaRec.Code, metaRec.Body.String())
	}
}

func TestSSOLogin_GoogleAccessToken_IgnoresSpoofedRequestEmail(t *testing.T) {
	dataDir := t.TempDir()
	seedTestWorkspaceAndUser(t, dataDir, "usr-victim", "ws-victim", "victim@example.com", "hashed-pw")

	mockGoogle := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/tokeninfo":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"aud":            "test-client-id",
				"sub":            "sub-real-attacker",
				"email":          "attacker@example.com",
				"email_verified": "true",
				"expires_in":     "3600",
			})
		case "/userinfo":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"sub":            "sub-real-attacker",
				"email":          "attacker@example.com",
				"email_verified": true,
				"name":           "Attacker",
			})
		}
	}))
	defer mockGoogle.Close()

	authHandler := &AuthHandler{
		DataDir:            dataDir,
		GoogleTokenInfoURL: mockGoogle.URL + "/tokeninfo",
		GoogleUserInfoURL:  mockGoogle.URL + "/userinfo",
		GoogleClientID:     "test-client-id",
	}

	// Client attempts to spoof req.Email = victim@example.com while presenting attacker's token
	payload, _ := json.Marshal(map[string]string{
		"provider":    "google",
		"email":       "victim@example.com",
		"accessToken": "ya29.attacker-token",
	})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/sso", bytes.NewReader(payload))
	rec := httptest.NewRecorder()
	authHandler.SSOLogin(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK logging into token owner's account, got %d: %s", rec.Code, rec.Body.String())
	}

	var resp struct {
		Data struct {
			WorkspaceID string `json:"workspaceId"`
			User        struct {
				Email string `json:"email"`
			} `json:"user"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode failed: %v", err)
	}
	if resp.Data.User.Email != "attacker@example.com" {
		t.Fatalf("expected verified email attacker@example.com, got %q (spoofed email must never be trusted)", resp.Data.User.Email)
	}
	if resp.Data.WorkspaceID == "ws-victim" {
		t.Fatalf("spoofed email gained access to victim workspace %q", resp.Data.WorkspaceID)
	}
}

func TestSSOLogin_GoogleAccessToken_ValidationCases(t *testing.T) {
	cases := []struct {
		name           string
		provider       string
		clientID       string
		tokenInfoStatus int
		tokenInfoBody  map[string]interface{}
		userInfoStatus int
		userInfoBody   map[string]interface{}
		wantStatus     int
	}{
		{
			name:            "rejects unverified email in userinfo",
			provider:        "google",
			tokenInfoStatus: http.StatusOK,
			tokenInfoBody: map[string]interface{}{
				"sub": "sub-1", "email": "u@example.com", "email_verified": "true", "expires_in": "3000",
			},
			userInfoStatus: http.StatusOK,
			userInfoBody: map[string]interface{}{
				"sub": "sub-1", "email": "u@example.com", "email_verified": false,
			},
			wantStatus: http.StatusUnauthorized,
		},
		{
			name:            "rejects expired access token (expires_in=0)",
			provider:        "google",
			tokenInfoStatus: http.StatusOK,
			tokenInfoBody: map[string]interface{}{
				"sub": "sub-1", "email": "u@example.com", "email_verified": "true", "expires_in": "0",
			},
			userInfoStatus: http.StatusOK,
			userInfoBody: map[string]interface{}{
				"sub": "sub-1", "email": "u@example.com", "email_verified": true,
			},
			wantStatus: http.StatusUnauthorized,
		},
		{
			name:            "rejects mismatched client ID (aud and azp mismatch)",
			provider:        "google",
			clientID:        "expected-client-id",
			tokenInfoStatus: http.StatusOK,
			tokenInfoBody: map[string]interface{}{
				"aud": "other-client", "azp": "other-azp", "sub": "sub-1", "email": "u@example.com", "email_verified": "true", "expires_in": 1200,
			},
			userInfoStatus: http.StatusOK,
			userInfoBody: map[string]interface{}{
				"sub": "sub-1", "email": "u@example.com", "email_verified": true,
			},
			wantStatus: http.StatusUnauthorized,
		},
		{
			name:            "allows matching azp when GOOGLE_CLIENT_ID is configured",
			provider:        "google",
			clientID:        "expected-client-id",
			tokenInfoStatus: http.StatusOK,
			tokenInfoBody: map[string]interface{}{
				"aud": "", "azp": "expected-client-id", "sub": "sub-1", "email": "u@example.com", "email_verified": "true", "expires_in": 1200,
			},
			userInfoStatus: http.StatusOK,
			userInfoBody: map[string]interface{}{
				"sub": "sub-1", "email": "u@example.com", "email_verified": true, "name": "AZP User",
			},
			wantStatus: http.StatusOK,
		},
		{
			name:            "rejects email mismatch between tokeninfo and userinfo",
			provider:        "google",
			tokenInfoStatus: http.StatusOK,
			tokenInfoBody: map[string]interface{}{
				"sub": "sub-1", "email": "a@example.com", "email_verified": "true", "expires_in": "1200",
			},
			userInfoStatus: http.StatusOK,
			userInfoBody: map[string]interface{}{
				"sub": "sub-1", "email": "b@example.com", "email_verified": true,
			},
			wantStatus: http.StatusUnauthorized,
		},
		{
			name:            "rejects non-google provider with accessToken",
			provider:        "apple",
			tokenInfoStatus: http.StatusOK,
			tokenInfoBody:   map[string]interface{}{},
			userInfoStatus:  http.StatusOK,
			userInfoBody:    map[string]interface{}{},
			wantStatus:      http.StatusUnauthorized,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dataDir := t.TempDir()
			mockGoogle := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch r.URL.Path {
				case "/tokeninfo":
					w.WriteHeader(tc.tokenInfoStatus)
					_ = json.NewEncoder(w).Encode(tc.tokenInfoBody)
				case "/userinfo":
					w.WriteHeader(tc.userInfoStatus)
					_ = json.NewEncoder(w).Encode(tc.userInfoBody)
				}
			}))
			defer mockGoogle.Close()

			authHandler := &AuthHandler{
				DataDir:            dataDir,
				GoogleTokenInfoURL: mockGoogle.URL + "/tokeninfo",
				GoogleUserInfoURL:  mockGoogle.URL + "/userinfo",
				GoogleClientID:     tc.clientID,
			}

			payload, _ := json.Marshal(map[string]string{
				"provider":    tc.provider,
				"email":       "u@example.com",
				"accessToken": "ya29.test-token",
			})
			req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/sso", bytes.NewReader(payload))
			rec := httptest.NewRecorder()
			authHandler.SSOLogin(rec, req)

			if rec.Code != tc.wantStatus {
				t.Fatalf("case %q: expected status %d, got %d (%s)", tc.name, tc.wantStatus, rec.Code, rec.Body.String())
			}
		})
	}
}

func TestSSOLogin_WithoutOAuthToken_StillBlocksExistingAccountAndWorkspace(t *testing.T) {
	dataDir := t.TempDir()
	hash, _ := bcrypt.GenerateFromPassword([]byte("Secret123!"), bcrypt.MinCost)
	seedTestWorkspaceAndUser(t, dataDir, "usr-guard", "ws-guard", "guarded@example.com", string(hash))

	authHandler := &AuthHandler{DataDir: dataDir}
	payload := `{"provider":"google","email":"guarded@example.com","displayName":"Imposter"}`
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/sso", strings.NewReader(payload))
	rec := httptest.NewRecorder()
	authHandler.SSOLogin(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 when calling SSO without OAuth token for existing account/workspace, got %d: %s", rec.Code, rec.Body.String())
	}
}
