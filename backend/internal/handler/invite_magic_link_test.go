package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/email"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

func TestInviteMemberAndAcceptMagicLinkFlow(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-invite-test-*")
	if err != nil {
		t.Fatalf("Failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tempDir)

	mailer := &email.Mailer{
		AppBaseURL: "http://localhost:5173",
	}
	h := &WorkspaceHandler{
		DataDir: tempDir,
		Mailer:  mailer,
	}

	wsID := "ws-team-test"
	ownerEmail := "owner@example.com"
	inviteeEmail := "invitee@example.com"

	// 1. 初始化團隊工作區與擁有者帳號
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "users.json"), map[string]model.User{
		ownerEmail: {
			ID:         "usr-owner-123",
			Email:      ownerEmail,
			Workspaces: []string{wsID},
		},
	})
	metaPath := filepath.Join(tempDir, "workspaces", wsID, "meta.json")
	_ = storage.WriteJSONAtomic(metaPath, model.WorkspaceMeta{
		WorkspaceID: wsID,
		Name:        "🚀 核心研發小組",
		Type:        "team",
		OwnerEmail:  ownerEmail,
		Members: []model.WorkspaceMember{
			{
				Email: ownerEmail,
				Name:  "Owner",
				Role:  "owner",
			},
		},
	})

	// 2. 呼叫 InviteMember 發送邀請
	inviteReqBody, _ := json.Marshal(map[string]string{
		"email": inviteeEmail,
		"role":  "editor",
		"name":  "Invitee",
	})

	r := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/"+wsID+"/invite", bytes.NewReader(inviteReqBody))
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("ws", wsID)
	r = r.WithContext(context.WithValue(r.Context(), auth.UserIDKey, "usr-owner-123"))
	r = r.WithContext(httpContextWithRoute(r.Context(), rctx))
	w := httptest.NewRecorder()

	h.InviteMember(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("InviteMember 預期 200，實際: %d, body: %s", w.Code, w.Body.String())
	}

	var inviteResp struct {
		Code int `json:"code"`
		Data struct {
			MagicLink string                 `json:"magicLink"`
			Members   []model.WorkspaceMember `json:"members"`
		} `json:"data"`
	}
	_ = json.NewDecoder(w.Body).Decode(&inviteResp)

	if inviteResp.Data.MagicLink == "" {
		t.Fatalf("預期返回 Magic Link，實際為空")
	}
	if !strings.Contains(inviteResp.Data.MagicLink, "token=") {
		t.Fatalf("Magic Link 格式不正確: %s", inviteResp.Data.MagicLink)
	}

	// 提取 token
	tokenIdx := strings.Index(inviteResp.Data.MagicLink, "token=")
	token := inviteResp.Data.MagicLink[tokenIdx+len("token="):]

	// 3. 測試 AcceptInvite: 受邀者透過 Magic Link 接受邀請
	acceptReqBody, _ := json.Marshal(map[string]string{
		"token": token,
	})

	acceptR := httptest.NewRequest(http.MethodPost, "/api/v1/workspaces/accept-invite", bytes.NewReader(acceptReqBody))
	acceptW := httptest.NewRecorder()

	h.AcceptInvite(acceptW, acceptR)

	if acceptW.Code != http.StatusOK {
		t.Fatalf("AcceptInvite 預期 200，實際: %d, body: %s", acceptW.Code, acceptW.Body.String())
	}

	var acceptResp struct {
		Code int `json:"code"`
		Data struct {
			Token         string     `json:"token"`
			WorkspaceID   string     `json:"workspaceId"`
			WorkspaceName string     `json:"workspaceName"`
			User          model.User `json:"user"`
		} `json:"data"`
	}
	_ = json.NewDecoder(acceptW.Body).Decode(&acceptResp)

	// 4. 驗證登入憑證與空間自動切換
	if acceptResp.Data.Token == "" {
		t.Errorf("AcceptInvite 應簽發合法免密登入 Token")
	}
	if acceptResp.Data.WorkspaceID != wsID {
		t.Errorf("AcceptInvite 應直接綁定目標空間 %s，實際為 %s", wsID, acceptResp.Data.WorkspaceID)
	}
	if acceptResp.Data.WorkspaceName != "🚀 核心研發小組" {
		t.Errorf("WorkspaceName 不正確: %s", acceptResp.Data.WorkspaceName)
	}
	if acceptResp.Data.User.Email != inviteeEmail {
		t.Errorf("使用者 Email 應為受邀信箱 %s，實際為 %s", inviteeEmail, acceptResp.Data.User.Email)
	}

	// 5. 驗證該成員已被正式寫入工作區 meta.json
	var updatedMeta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &updatedMeta)
	hasInvitee := false
	for _, m := range updatedMeta.Members {
		if strings.EqualFold(m.Email, inviteeEmail) && m.Role == "editor" {
			hasInvitee = true
			break
		}
	}
	if !hasInvitee {
		t.Errorf("受邀成員未成功持久化至工作區 members 清單")
	}
}

func httpContextWithRoute(ctx context.Context, rctx *chi.Context) context.Context {
	return context.WithValue(ctx, chi.RouteCtxKey, rctx)
}
