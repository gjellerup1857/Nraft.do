package handler

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/email"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/publish"
	"nraft.do/backend/internal/storage"
)

type WorkspaceHandler struct {
	DataDir     string
	R2Publisher *publish.R2Publisher
	R2Queue     *storage.WriteBehindQueue
	Mailer      *email.Mailer
}

type CreateWorkspaceReq struct {
	Name string `json:"name"`
	Type string `json:"type"` // "personal" | "team"
}

type InviteMemberReq struct {
	Email string `json:"email"`
	Name  string `json:"name,omitempty"`
	Role  string `json:"role"` // "editor" | "viewer"
}

type SwitchWorkspaceReq struct {
	WorkspaceID string `json:"workspaceId"`
}

func (h *WorkspaceHandler) loadUsers() (map[string]model.User, error) {
	return readUsersSnapshot(h.DataDir)
}

func (h *WorkspaceHandler) findUserByID(userID string) (*model.User, string, error) {
	users, _ := h.loadUsers()
	if users == nil {
		users = make(map[string]model.User)
	}
	for email, u := range users {
		if u.ID == userID {
			userCopy := u
			return &userCopy, email, nil
		}
	}
	// 若伺服器清理後舊 JWT 仍有效，自動透過 ResolveUserByID 恢復
	u, email := ResolveUserByID(h.DataDir, userID)
	return u, email, nil
}

// ListWorkspaces 列出當前登入使用者所屬或具備存取權限的所有工作區空間
func (h *WorkspaceHandler) ListWorkspaces(w http.ResponseWriter, r *http.Request) {
	userID := auth.GetUserID(r)
	if userID == "" {
		http.Error(w, `{"error":"Unauthorized"}`, http.StatusUnauthorized)
		return
	}

	user, userEmail, err := h.findUserByID(userID)
	if err != nil || user == nil {
		http.Error(w, `{"error":"User not found"}`, http.StatusNotFound)
		return
	}
	userEmail = strings.ToLower(strings.TrimSpace(userEmail))

	// 收集候選工作區 ID (包含 user.Workspaces 以及所有受邀的工作區)
	candidateIDs := make([]string, 0, len(user.Workspaces))
	seenCandidate := make(map[string]bool)
	for _, wsID := range user.Workspaces {
		if wsID != "" && isSafeDocID(wsID) && !seenCandidate[wsID] {
			seenCandidate[wsID] = true
			candidateIDs = append(candidateIDs, wsID)
		}
	}

	// 掃描磁碟上的 workspaces 目錄，若該信箱在某個工作區的 Members 或單篇文檔 Collaborators 中，自動納入
	wsBaseDir := filepath.Join(h.DataDir, "workspaces")
	if entries, err := os.ReadDir(wsBaseDir); err == nil {
		for _, entry := range entries {
			if entry.IsDir() && isSafeDocID(entry.Name()) && !seenCandidate[entry.Name()] {
				wsID := entry.Name()
				role, _, meta := GetWorkspaceUserRole(h.DataDir, userID, wsID)
				if role != "" {
					seenCandidate[wsID] = true
					candidateIDs = append(candidateIDs, wsID)
				} else {
					_, hasSharedDoc := FilterMetaForUser(h.DataDir, wsID, "", userEmail, meta)
					if hasSharedDoc {
						seenCandidate[wsID] = true
						candidateIDs = append(candidateIDs, wsID)
					}
				}
			}
		}
	}

	var items []model.WorkspaceItem
	seen := make(map[string]bool)

	for _, wsID := range candidateIDs {
		if wsID == "" || seen[wsID] {
			continue
		}
		seen[wsID] = true

		metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
		var meta model.WorkspaceMeta
		rUnlock := rLockWorkspace(h.DataDir, wsID)
		readErr := storage.ReadJSON(metaPath, &meta)
		rUnlock()
		if readErr != nil {
			// 僅當該 wsID 確實屬於當前用戶時才自動建立（受全域工作區寫鎖保護）
			wUnlock := lockWorkspace(h.DataDir, wsID)
			if err := storage.ReadJSON(metaPath, &meta); err != nil {
				meta = model.WorkspaceMeta{
					WorkspaceID: wsID,
					Name:        "個人空間",
					Type:        "personal",
					OwnerEmail:  userEmail,
					Members: []model.WorkspaceMember{
						{
							Email:   userEmail,
							Name:    user.DisplayName,
							Role:    "owner",
							AddedAt: time.Now().UnixMilli(),
						},
					},
					Folders: []model.Folder{},
					DocMeta: make(map[string]model.DocSummary),
				}
				_ = storage.WriteJSONAtomic(metaPath, meta)
			}
			wUnlock()
		}

		// 嚴格驗證當前登入信箱是否擁有此空間的檢視或編輯權限
		wsRole, _, _ := GetWorkspaceUserRole(h.DataDir, userID, wsID)
		if wsRole == "" {
			_, hasSharedDoc := FilterMetaForUser(h.DataDir, wsID, "", userEmail, meta)
			if !hasSharedDoc {
				// 當前信箱對此工作區與其下所有文章均無任何檢視或編輯權限，嚴格隱藏
				continue
			}
			wsRole = "viewer"
		}

		wsType := meta.Type
		if wsType == "" {
			wsType = "personal"
		}

		items = append(items, model.WorkspaceItem{
			ID:          meta.WorkspaceID,
			Name:        meta.Name,
			Type:        wsType,
			OwnerEmail:  meta.OwnerEmail,
			Role:        wsRole,
			MemberCount: len(meta.Members),
			Members:     meta.Members,
		})
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": items,
	})
}

var errWorkspaceUserNotFound = errors.New("user not found")

// CreateWorkspace 建立新工作區 (可為個人空間或團隊工作區)
func (h *WorkspaceHandler) CreateWorkspace(w http.ResponseWriter, r *http.Request) {
	userID := auth.GetUserID(r)
	if userID == "" {
		http.Error(w, `{"error":"Unauthorized"}`, http.StatusUnauthorized)
		return
	}

	var req CreateWorkspaceReq
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		http.Error(w, `{"error":"Invalid request payload"}`, http.StatusBadRequest)
		return
	}

	usersSnapshot, err := h.loadUsers()
	if err != nil {
		http.Error(w, `{"error":"Failed to load users"}`, http.StatusInternalServerError)
		return
	}

	var userEmail string
	var currentUser *model.User
	for emailKey, u := range usersSnapshot {
		if u.ID == userID {
			userEmail = emailKey
			uCopy := u
			currentUser = &uCopy
			break
		}
	}

	if currentUser == nil {
		http.Error(w, `{"error":"User not found"}`, http.StatusNotFound)
		return
	}

	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = "新工作區空間"
	}

	wsType := req.Type
	if wsType != "personal" && wsType != "team" {
		wsType = "team"
	}

	newWsID := "ws-" + uuid.New().String()[:8]
	now := time.Now().UnixMilli()

	meta := model.WorkspaceMeta{
		WorkspaceID: newWsID,
		Name:        name,
		Type:        wsType,
		OwnerEmail:  userEmail,
		Members: []model.WorkspaceMember{
			{
				Email:   userEmail,
				Name:    currentUser.DisplayName,
				Role:    "owner",
				AddedAt: now,
			},
		},
		Folders:   []model.Folder{},
		DocMeta:   make(map[string]model.DocSummary),
		UpdatedAt: now,
	}

	metaPath := filepath.Join(h.DataDir, "workspaces", newWsID, "meta.json")
	wUnlock := lockWorkspace(h.DataDir, newWsID)
	if err := storage.WriteJSONAtomic(metaPath, meta); err != nil {
		wUnlock()
		http.Error(w, `{"error":"Failed to create workspace meta"}`, http.StatusInternalServerError)
		return
	}

	// 初始化知識圖譜
	graphPath := filepath.Join(h.DataDir, "workspaces", newWsID, "graph.json")
	_ = storage.WriteJSONAtomic(graphPath, model.GraphData{
		Nodes:     []model.GraphNode{},
		Links:     []model.GraphLink{},
		Backlinks: make(map[string][]string),
	})
	wUnlock()

	// 以單一持鎖原子交易將新工作區加入使用者清單，防併發 Lost Update
	var updatedUser model.User
	err = updateUsersLocked(h.DataDir, h.R2Publisher, func(users map[string]model.User) (bool, error) {
		for emailKey, u := range users {
			if u.ID == userID {
				hasWs := false
				for _, existWs := range u.Workspaces {
					if existWs == newWsID {
						hasWs = true
						break
					}
				}
				if !hasWs {
					u.Workspaces = append(u.Workspaces, newWsID)
				}
				users[emailKey] = u
				updatedUser = u
				userEmail = emailKey
				return true, nil
			}
		}
		return false, errWorkspaceUserNotFound
	})
	if errors.Is(err, errWorkspaceUserNotFound) {
		http.Error(w, `{"error":"User not found"}`, http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, `{"error":"Failed to update user workspaces"}`, http.StatusInternalServerError)
		return
	}

	// 同步新工作區與初始資料夾至 Cloudflare R2 用戶專屬目錄（使用不含密碼雜湊的 PublicUser）
	if h.R2Publisher != nil {
		r2Ctx, r2Cancel := newR2SyncContext()
		defer r2Cancel()
		logR2SyncErr("SyncUserProfile", newWsID, userEmail, h.R2Publisher.SyncUserProfile(r2Ctx, userEmail, updatedUser.ToPublic()))
		logR2SyncErr("SyncWorkspaceMeta", newWsID, "meta.json", h.R2Publisher.SyncWorkspaceMeta(r2Ctx, userEmail, newWsID, meta))
		for _, f := range meta.Folders {
			logR2SyncErr("SyncWorkspaceFolder", newWsID, f.ID, h.R2Publisher.SyncWorkspaceFolder(r2Ctx, userEmail, newWsID, f.ID, f))
		}
	}

	// 為新工作區簽發 JWT Token（帶入最新工作階段版本號）
	token, _ := auth.GenerateTokenWithVersion(userID, newWsID, updatedUser.TokenVersion)

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"workspace": model.WorkspaceItem{
				ID:          newWsID,
				Name:        name,
				Type:        wsType,
				OwnerEmail:  userEmail,
				Role:        "owner",
				MemberCount: 1,
				Members:     meta.Members,
			},
			"token":       token,
			"workspaceId": newWsID,
		},
	})
}

// InviteMember 透過 Email 真實發送包含 Magic Link 的電子郵件邀請新成員加入工作區（嚴格僅限 Owner）
func (h *WorkspaceHandler) InviteMember(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	if !isSafeDocID(wsID) {
		http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		return
	}

	var req InviteMemberReq
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		http.Error(w, `{"error":"Invalid payload"}`, http.StatusBadRequest)
		return
	}

	inviteEmail := strings.TrimSpace(strings.ToLower(req.Email))
	if inviteEmail == "" || !strings.Contains(inviteEmail, "@") || strings.ContainsAny(inviteEmail, "\r\n") {
		http.Error(w, `{"error":"Valid email required"}`, http.StatusBadRequest)
		return
	}

	role := req.Role
	if role != "editor" && role != "viewer" {
		role = "editor"
	}

	userID := auth.GetUserID(r)
	inviterName := "團隊夥伴"
	var inviterEmail string
	if userID != "" {
		if u, uEmail, _ := h.findUserByID(userID); u != nil {
			inviterEmail = uEmail
			if u.DisplayName != "" {
				inviterName = u.DisplayName
			} else if uEmail != "" {
				inviterName = strings.Split(uEmail, "@")[0]
			}
		}
	}

	metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	wUnlock := lockWorkspace(h.DataDir, wsID)
	if err := storage.ReadJSON(metaPath, &meta); err != nil {
		wUnlock()
		http.Error(w, `{"error":"Workspace not found"}`, http.StatusNotFound)
		return
	}

	// 嚴格驗證呼叫者必為工作區 Owner（禁止 editor / viewer 邀請或升降成員權限）
	if userID != "" {
		wsRole, _ := r.Context().Value(WorkspaceRoleKey).(string)
		if wsRole == "" {
			wsRole, _, _ = getWorkspaceUserRoleLocked(h.DataDir, userID, wsID, &meta)
		}
		if wsRole != "owner" {
			wUnlock()
			http.Error(w, `{"error":"Forbidden: 僅限工作區擁有者可邀請成員"}`, http.StatusForbidden)
			return
		}
	}

	if inviterEmail == "" {
		inviterEmail = meta.OwnerEmail
	}

	// 檢查是否已在成員清單中（且不得改寫 Owner 自身角色）
	found := false
	for i, m := range meta.Members {
		if strings.EqualFold(m.Email, inviteEmail) {
			if !strings.EqualFold(meta.OwnerEmail, inviteEmail) {
				meta.Members[i].Role = role
			}
			found = true
			break
		}
	}

	displayName := req.Name
	if displayName == "" {
		displayName = strings.Split(inviteEmail, "@")[0]
	}

	nowMs := time.Now().UnixMilli()
	if !found {
		meta.Members = append(meta.Members, model.WorkspaceMember{
			Email:   inviteEmail,
			Name:    displayName,
			Role:    role,
			AddedAt: nowMs,
		})
	}

	// 生成帶唯一 nonce (jti) 的 7 天有效期 Magic Link，並於 meta.json 登記有效邀請 ID
	inviteToken, inviteID, err := auth.GenerateInviteTokenWithID(wsID, meta.Name, inviterEmail, inviterName, inviteEmail, role)
	if err != nil {
		wUnlock()
		http.Error(w, `{"error":"Failed to generate invite token"}`, http.StatusInternalServerError)
		return
	}
	if meta.ActiveInviteTokens == nil {
		meta.ActiveInviteTokens = make(map[string]string)
	}
	meta.ActiveInviteTokens[inviteID] = inviteEmail

	// 空間自動標註為 team 多人工作區
	meta.Type = "team"
	meta.UpdatedAt = nowMs
	_ = storage.WriteJSONAtomic(metaPath, meta)
	ownerEmail := meta.OwnerEmail
	wUnlock()

	if h.R2Publisher != nil && ownerEmail != "" {
		dispatchWorkspaceMetaR2Sync(h.R2Queue, h.R2Publisher, h.DataDir, wsID, ownerEmail)
	}

	// 若受邀成員已註冊在系統中，以單一持鎖原子交易將此 workspace 加入其 Workspaces 清單
	_ = updateUsersLocked(h.DataDir, h.R2Publisher, func(users map[string]model.User) (bool, error) {
		for emailKey, u := range users {
			if strings.EqualFold(emailKey, inviteEmail) {
				for _, existWs := range u.Workspaces {
					if existWs == wsID {
						return false, nil
					}
				}
				u.Workspaces = append(u.Workspaces, wsID)
				users[emailKey] = u
				return true, nil
			}
		}
		return false, nil
	})

	appBaseURL := "https://nraft-docs-rebecca.fly.dev"
	if h.Mailer != nil && h.Mailer.AppBaseURL != "" {
		appBaseURL = h.Mailer.AppBaseURL
	}
	magicLink := fmt.Sprintf("%s/invite?token=%s", appBaseURL, inviteToken)

	// 透過 Mailer 真實發送電子郵件（自動路由 Resend API 或 SMTP 傳輸）
	emailSent := false
	var sendErr error
	if h.Mailer != nil {
		sendErr = h.Mailer.SendInviteEmail(r.Context(), email.InviteEmailData{
			InviterName:   inviterName,
			InviterEmail:  inviterEmail,
			WorkspaceName: meta.Name,
			Role:          role,
			MagicLink:     magicLink,
		}, inviteEmail)
		if sendErr == nil {
			emailSent = true
		}
	}

	errMsg := ""
	if sendErr != nil {
		errMsg = sendErr.Error()
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"members":   meta.Members,
			"magicLink": magicLink,
			"emailSent": emailSent,
			"error":     errMsg,
		},
	})
}

// AcceptInvite 透過 Magic Link 憑證一鍵免密接受邀請並進入受邀工作區（強制檢核撤銷狀態與一次性消耗）
func (h *WorkspaceHandler) AcceptInvite(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Token string `json:"token"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil || req.Token == "" {
		http.Error(w, `{"error":"Invite token required"}`, http.StatusBadRequest)
		return
	}

	claims, err := auth.ValidateInviteToken(req.Token)
	if err != nil {
		http.Error(w, `{"error":"無效或已過期的邀請連結，請請發起人重新發送"}`, http.StatusUnauthorized)
		return
	}

	wsID := strings.TrimSpace(claims.WorkspaceID)
	if !isSafeDocID(wsID) {
		http.Error(w, `{"error":"無效的工作區 ID"}`, http.StatusBadRequest)
		return
	}
	inviteEmail := strings.ToLower(strings.TrimSpace(claims.InviteEmail))
	if inviteEmail == "" {
		http.Error(w, `{"error":"無效的邀請信箱"}`, http.StatusUnauthorized)
		return
	}
	role := claims.Role
	if role != "editor" && role != "viewer" {
		role = "editor"
	}

	metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	wUnlock := lockWorkspace(h.DataDir, wsID)
	if err := storage.ReadJSON(metaPath, &meta); err != nil {
		wUnlock()
		http.Error(w, `{"error":"受邀的工作區不存在或已被刪除"}`, http.StatusNotFound)
		return
	}

	inviteID := strings.TrimSpace(claims.ID)
	isActiveToken := inviteID != "" && meta.ActiveInviteTokens != nil && strings.EqualFold(meta.ActiveInviteTokens[inviteID], inviteEmail)

	// 1. 檢查邀請 Token 是否已被使用過或因成員移除而被撤銷
	if inviteID != "" && meta.RevokedInviteTokens != nil {
		if _, revoked := meta.RevokedInviteTokens[inviteID]; revoked {
			wUnlock()
			http.Error(w, `{"error":"此邀請連結已失效或已被使用，請請發起人重新邀請"}`, http.StatusUnauthorized)
			return
		}
	}

	// 2. 檢查該成員是否曾在簽發後被移出工作區（除非此 Token 為重新邀請登記之有效 ActiveInviteTokens）
	if !isActiveToken && meta.MemberRevokedAfter != nil {
		if revokedAfter, exists := meta.MemberRevokedAfter[inviteEmail]; exists && revokedAfter > 0 {
			issuedMs := int64(0)
			if claims.IssuedAt != nil {
				issuedMs = claims.IssuedAt.Time.UnixMilli()
			}
			if issuedMs == 0 || issuedMs <= revokedAfter {
				wUnlock()
				http.Error(w, `{"error":"您的工作區權限已被撤銷，舊邀請連結無法再次使用"}`, http.StatusUnauthorized)
				return
			}
		}
	}

	// 3. 檢查受邀者是否仍在成員清單中，或持有尚未撤銷之有效邀請 Token；若已被踢出且無有效新邀請，嚴格拒絕重入
	found := false
	for i, m := range meta.Members {
		if strings.EqualFold(m.Email, inviteEmail) {
			if !strings.EqualFold(meta.OwnerEmail, inviteEmail) {
				meta.Members[i].Role = role
			}
			found = true
			break
		}
	}
	if !found && !isActiveToken {
		wUnlock()
		http.Error(w, `{"error":"此邀請連結已失效或成員已被移除"}`, http.StatusUnauthorized)
		return
	}

	nowMs := time.Now().UnixMilli()
	if !found {
		meta.Members = append(meta.Members, model.WorkspaceMember{
			Email:   inviteEmail,
			Name:    strings.Split(inviteEmail, "@")[0],
			Role:    role,
			AddedAt: nowMs,
		})
	}

	// 一次性消耗邀請 Token：從 ActiveInviteTokens 移除並加入 RevokedInviteTokens，杜絕舊連結重放
	if inviteID != "" {
		if meta.ActiveInviteTokens != nil {
			delete(meta.ActiveInviteTokens, inviteID)
		}
		if meta.RevokedInviteTokens == nil {
			meta.RevokedInviteTokens = make(map[string]int64)
		}
		meta.RevokedInviteTokens[inviteID] = nowMs
	}

	meta.UpdatedAt = nowMs
	_ = storage.WriteJSONAtomic(metaPath, meta)
	ownerEmail := meta.OwnerEmail
	wUnlock()

	if h.R2Publisher != nil && ownerEmail != "" {
		dispatchWorkspaceMetaR2Sync(h.R2Queue, h.R2Publisher, h.DataDir, wsID, ownerEmail)
	}

	// 以單一持鎖原子交易載入或建立使用者帳號（Magic Link 授權登入）
	var user model.User
	err = updateUsersLocked(h.DataDir, h.R2Publisher, func(users map[string]model.User) (bool, error) {
		existing, exists := users[inviteEmail]
		if !exists {
			userID := "usr-" + uuid.New().String()[:8]
			existing = model.User{
				ID:           userID,
				Email:        inviteEmail,
				DisplayName:  strings.Split(inviteEmail, "@")[0],
				PasswordHash: "magic-link-authenticated",
				Provider:     "magic-link",
				Workspaces:   []string{wsID},
				CreatedAt:    time.Now().UnixMilli(),
			}
		} else {
			hasWs := false
			for _, wItem := range existing.Workspaces {
				if wItem == wsID {
					hasWs = true
					break
				}
			}
			if !hasWs {
				// 將受邀工作區置頂，讓受邀者一進入就切換進去
				existing.Workspaces = append([]string{wsID}, existing.Workspaces...)
			}
		}
		users[inviteEmail] = existing
		user = existing
		return true, nil
	})
	if err != nil {
		http.Error(w, `{"error":"更新使用者資料失敗"}`, http.StatusInternalServerError)
		return
	}

	// 簽發有效登入 Token，目標空間精確指向 wsID（帶入最新工作階段版本號）
	token, err := auth.GenerateTokenWithVersion(user.ID, wsID, user.TokenVersion)
	if err != nil {
		http.Error(w, `{"error":"簽發登入憑證失敗"}`, http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"token":         token,
			"user":          user.ToPublic(),
			"workspaceId":   wsID,
			"workspaceName": meta.Name,
		},
	})
}

// GetMembers 取得工作區成員列表
func (h *WorkspaceHandler) GetMembers(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	if !isSafeDocID(wsID) {
		http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		return
	}

	rUnlock := rLockWorkspace(h.DataDir, wsID)
	metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	err := storage.ReadJSON(metaPath, &meta)
	rUnlock()
	if err != nil {
		http.Error(w, `{"error":"Workspace not found"}`, http.StatusNotFound)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": meta.Members,
	})
}

// RemoveMember 移除成員並立即撤銷其所有舊 Magic Link（嚴格僅限 Owner）
func (h *WorkspaceHandler) RemoveMember(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	if !isSafeDocID(wsID) {
		http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		return
	}
	targetEmail := strings.ToLower(strings.TrimSpace(chi.URLParam(r, "email")))
	if targetEmail == "" {
		http.Error(w, `{"error":"Member email required"}`, http.StatusBadRequest)
		return
	}

	userID := auth.GetUserID(r)

	metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	wUnlock := lockWorkspace(h.DataDir, wsID)
	if err := storage.ReadJSON(metaPath, &meta); err != nil {
		wUnlock()
		http.Error(w, `{"error":"Workspace not found"}`, http.StatusNotFound)
		return
	}

	// 嚴格驗證呼叫者必為工作區 Owner（禁止 editor / viewer 踢出成員）
	if userID != "" {
		wsRole, _ := r.Context().Value(WorkspaceRoleKey).(string)
		if wsRole == "" {
			wsRole, _, _ = getWorkspaceUserRoleLocked(h.DataDir, userID, wsID, &meta)
		}
		if wsRole != "owner" {
			wUnlock()
			http.Error(w, `{"error":"Forbidden: 僅限工作區擁有者可移除成員"}`, http.StatusForbidden)
			return
		}
	}

	// 不得移除 Owner
	if strings.EqualFold(meta.OwnerEmail, targetEmail) {
		wUnlock()
		http.Error(w, `{"error":"Cannot remove workspace owner"}`, http.StatusBadRequest)
		return
	}

	nowMs := time.Now().UnixMilli()
	var updatedMembers []model.WorkspaceMember
	for _, m := range meta.Members {
		if !strings.EqualFold(m.Email, targetEmail) {
			updatedMembers = append(updatedMembers, m)
		}
	}
	meta.Members = updatedMembers

	// 撤銷該被移除成員所有未使用的邀請 Token 並記錄撤銷時間戳，徹底阻斷舊 Magic Link 重入
	if meta.RevokedInviteTokens == nil {
		meta.RevokedInviteTokens = make(map[string]int64)
	}
	for inviteID, emailVal := range meta.ActiveInviteTokens {
		if strings.EqualFold(emailVal, targetEmail) {
			meta.RevokedInviteTokens[inviteID] = nowMs
			delete(meta.ActiveInviteTokens, inviteID)
		}
	}
	if meta.MemberRevokedAfter == nil {
		meta.MemberRevokedAfter = make(map[string]int64)
	}
	meta.MemberRevokedAfter[targetEmail] = nowMs

	meta.UpdatedAt = nowMs
	_ = storage.WriteJSONAtomic(metaPath, meta)
	ownerEmail := meta.OwnerEmail
	wUnlock()

	if h.R2Publisher != nil && ownerEmail != "" {
		dispatchWorkspaceMetaR2Sync(h.R2Queue, h.R2Publisher, h.DataDir, wsID, ownerEmail)
	}

	// 以單一持鎖原子交易從該使用者的 Workspaces 清單中移除
	_ = updateUsersLocked(h.DataDir, h.R2Publisher, func(users map[string]model.User) (bool, error) {
		for emailKey, u := range users {
			if strings.EqualFold(emailKey, targetEmail) {
				var filteredWs []string
				removed := false
				for _, wItem := range u.Workspaces {
					if wItem == wsID {
						removed = true
						continue
					}
					filteredWs = append(filteredWs, wItem)
				}
				if !removed {
					return false, nil
				}
				u.Workspaces = filteredWs
				users[emailKey] = u
				return true, nil
			}
		}
		return false, nil
	})

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": meta.Members,
	})
}

// SwitchWorkspace 切換空間重新簽發 JWT Token
func (h *WorkspaceHandler) SwitchWorkspace(w http.ResponseWriter, r *http.Request) {
	userID := auth.GetUserID(r)
	if userID == "" {
		http.Error(w, `{"error":"Unauthorized"}`, http.StatusUnauthorized)
		return
	}

	var req SwitchWorkspaceReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || strings.TrimSpace(req.WorkspaceID) == "" {
		http.Error(w, `{"error":"Invalid payload"}`, http.StatusBadRequest)
		return
	}
	req.WorkspaceID = strings.TrimSpace(req.WorkspaceID)
	if !isSafeDocID(req.WorkspaceID) {
		http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		return
	}

	user, userEmail, err := h.findUserByID(userID)
	if err != nil || user == nil {
		http.Error(w, `{"error":"User not found"}`, http.StatusNotFound)
		return
	}

	// 嚴格檢查使用者是否擁有此工作區（或其內部受邀單篇文章）的存取權限
	wsRole, _, meta := GetWorkspaceUserRole(h.DataDir, userID, req.WorkspaceID)
	if wsRole == "" {
		_, hasSharedDoc := FilterMetaForUser(h.DataDir, req.WorkspaceID, "", userEmail, meta)
		if !hasSharedDoc {
			http.Error(w, `{"error":"Forbidden: No access to this workspace"}`, http.StatusForbidden)
			return
		}
		wsRole = "viewer"
	}

	token, err := auth.GenerateTokenWithVersion(userID, req.WorkspaceID, user.TokenVersion)
	if err != nil {
		http.Error(w, `{"error":"Failed to sign token"}`, http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"token":         token,
			"workspaceId":   req.WorkspaceID,
			"workspaceName": meta.Name,
			"role":          wsRole,
		},
	})
}
