package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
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

func writeWorkspaceErrorJSON(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{
		"error": msg,
	})
}

// resolveUserDefaultWorkspaceID 權威解析帳號「登入默認根工作區」ID，供 Auth、ListWorkspaces 與 DeleteWorkspace 單一來源共用。
// 全程僅唯讀檢視 user 與原子寫入之 meta.json（不加工作區鎖），可安全於鎖內或鎖外呼叫，絕不發生死鎖。
func resolveUserDefaultWorkspaceID(dataDir string, user *model.User, userEmail string) string {
	if user == nil {
		return ""
	}
	normEmail := strings.ToLower(strings.TrimSpace(userEmail))
	if normEmail == "" {
		normEmail = strings.ToLower(strings.TrimSpace(user.Email))
	}

	// 步驟 1：若 user.DefaultWorkspaceID 合法且存在於 user.Workspaces 或磁碟上具成員/擁有者資格，直接回傳
	candDefault := strings.TrimSpace(user.DefaultWorkspaceID)
	if candDefault != "" && isSafeDocID(candDefault) {
		for _, w := range user.Workspaces {
			if w == candDefault {
				return candDefault
			}
		}
		metaPath := filepath.Join(dataDir, "workspaces", candDefault, "meta.json")
		var meta model.WorkspaceMeta
		if storage.ReadJSON(metaPath, &meta) == nil && normEmail != "" {
			if strings.EqualFold(strings.TrimSpace(meta.OwnerEmail), normEmail) {
				return candDefault
			}
			for _, m := range meta.Members {
				if strings.EqualFold(strings.TrimSpace(m.Email), normEmail) {
					return candDefault
				}
			}
		}
	}

	// 步驟 2：遍歷 user.Workspaces，優先尋找第一個合法 ID 且使用者為 owner（或尚未建立 meta.json）的工作區
	firstValid := ""
	for _, rawWs := range user.Workspaces {
		wsID := strings.TrimSpace(rawWs)
		if wsID == "" || !isSafeDocID(wsID) {
			continue
		}
		if firstValid == "" {
			firstValid = wsID
		}
		metaPath := filepath.Join(dataDir, "workspaces", wsID, "meta.json")
		var meta model.WorkspaceMeta
		if err := storage.ReadJSON(metaPath, &meta); err != nil {
			// 目錄尚未建立 meta.json 時，視為該使用者自身清單中的工作區
			return wsID
		}
		ownerLower := strings.ToLower(strings.TrimSpace(meta.OwnerEmail))
		if ownerLower == "" || isOrphanLocalEmail(ownerLower) {
			return wsID
		}
		if normEmail != "" && strings.EqualFold(ownerLower, normEmail) {
			return wsID
		}
		if normEmail != "" {
			for _, m := range meta.Members {
				if m.Role == "owner" && strings.EqualFold(strings.TrimSpace(m.Email), normEmail) {
					return wsID
				}
			}
		}
	}

	// 步驟 3：若遍歷完沒有自己是 owner 的空間（例如純受邀建立帳號），退回第一個合法工作區 ID
	return firstValid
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
	defaultWsID := resolveUserDefaultWorkspaceID(h.DataDir, user, userEmail)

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
		isExternalDocCollab := false
		if wsRole == "" {
			_, hasSharedDoc := FilterMetaForUser(h.DataDir, wsID, "", userEmail, meta)
			if !hasSharedDoc {
				// 當前信箱對此工作區與其下所有文章均無任何檢視或編輯權限，嚴格隱藏
				continue
			}
			isExternalDocCollab = true
			wsRole = "viewer"
		}

		wsType := meta.Type
		if wsType == "" {
			wsType = "personal"
		}

		itemMembers := meta.Members
		itemMemberCount := len(meta.Members)
		if isExternalDocCollab {
			// 單篇外部協作者禁止窺視工作區全體成員清單與人數
			itemMembers = nil
			itemMemberCount = 0
		}

		itemName := strings.TrimSpace(meta.Name)
		if itemName == "" {
			itemName = "個人空間"
		}

		items = append(items, model.WorkspaceItem{
			ID:          wsID,
			Name:        itemName,
			Type:        wsType,
			OwnerEmail:  meta.OwnerEmail,
			Role:        wsRole,
			IsDefault:   wsID == defaultWsID,
			MemberCount: itemMemberCount,
			Members:     itemMembers,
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
	defaultWsID := resolveUserDefaultWorkspaceID(h.DataDir, &updatedUser, userEmail)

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
				IsDefault:   newWsID == defaultWsID,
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

	// [M-03] 針對同一受邀信箱發起新邀請或變更成員角色前，立即撤銷所有指向該信箱的未消耗舊邀請 Token（防降權繞過）
	if meta.ActiveInviteTokens != nil {
		if meta.RevokedInviteTokens == nil {
			meta.RevokedInviteTokens = make(map[string]int64)
		}
		for oldID, oldEmail := range meta.ActiveInviteTokens {
			if strings.EqualFold(oldEmail, inviteEmail) {
				meta.RevokedInviteTokens[oldID] = nowMs
				delete(meta.ActiveInviteTokens, oldID)
			}
		}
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

	// 若受邀成員已註冊在系統中，以單一持鎖原子交易將此 workspace 加入其 Workspaces 清單並標記 requiresAuth
	targetUserExists := false
	_ = updateUsersLocked(h.DataDir, h.R2Publisher, func(users map[string]model.User) (bool, error) {
		for emailKey, u := range users {
			if strings.EqualFold(emailKey, inviteEmail) || strings.EqualFold(u.Email, inviteEmail) {
				targetUserExists = true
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
			"members":      meta.Members,
			"magicLink":    magicLink,
			"requiresAuth": targetUserExists,
			"emailSent":    emailSent,
			"error":        errMsg,
		},
	})
}

var errInviteRequiresAuth = errors.New("invite requires authenticated owner of existing email")

func findUserInMapByEmail(users map[string]model.User, targetEmail string) (string, model.User, bool) {
	if u, ok := users[targetEmail]; ok {
		return targetEmail, u, true
	}
	for k, u := range users {
		if strings.EqualFold(k, targetEmail) || strings.EqualFold(u.Email, targetEmail) {
			return k, u, true
		}
	}
	return "", model.User{}, false
}

func extractBearerToken(r *http.Request) string {
	authHeader := strings.TrimSpace(r.Header.Get("Authorization"))
	if authHeader == "" {
		return ""
	}
	parts := strings.SplitN(authHeader, " ", 2)
	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") {
		return ""
	}
	return strings.TrimSpace(parts[1])
}

// AcceptInvite 接受工作區邀請並進入受邀工作區（既有帳號強制驗證本人登入 JWT、全新帳號免密建立，並強制檢核撤銷狀態與一次性消耗）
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

	// 若請求攜帶 Authorization: Bearer <token>，於工作區持鎖前先完成 JWT 簽章與版本號驗證
	var callerClaims *model.AuthClaims
	if bearerTok := extractBearerToken(r); bearerTok != "" {
		if validated, valErr := ValidateActiveToken(h.DataDir, bearerTok); valErr == nil && validated != nil {
			callerClaims = validated
		}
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

	// 1. 檢查邀請 Token 是否已被使用過或因成員移除／角色異動而被撤銷
	if inviteID != "" && meta.RevokedInviteTokens != nil {
		if _, revoked := meta.RevokedInviteTokens[inviteID]; revoked {
			wUnlock()
			http.Error(w, `{"error":"此邀請連結已失效或已被使用，請請發起人重新邀請"}`, http.StatusUnauthorized)
			return
		}
	}

	// 2. [M-03] 強制要求此邀請憑證必須存在於 ActiveInviteTokens（拒絕缺少 jti 或未登記的舊憑證覆寫角色）
	if !isActiveToken {
		wUnlock()
		http.Error(w, `{"error":"此邀請連結已失效、已被使用或已由新邀請取代，請請發起人重新邀請"}`, http.StatusUnauthorized)
		return
	}

	// 3. [C-01] 在消耗邀請 Token 與異動 meta.json 前，先驗證目標帳號是否已註冊：
	// 若目標信箱為既有已註冊帳號，嚴禁免密直接登入，必須驗證呼叫端為該帳號本人；驗證失敗絕不消耗邀請 Token！
	var user model.User
	err = updateUsersLocked(h.DataDir, h.R2Publisher, func(users map[string]model.User) (bool, error) {
		existingKey, existing, exists := findUserInMapByEmail(users, inviteEmail)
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
			users[inviteEmail] = existing
			user = existing
			return true, nil
		}

		// 目標信箱為既有帳號：強制驗證請求攜帶本人有效登入 JWT，且信箱與工作階段版本完全相符
		if callerClaims == nil {
			return false, errInviteRequiresAuth
		}
		var callerEmail string
		var callerUser *model.User
		for k, u := range users {
			if u.ID == callerClaims.UserID {
				uCopy := u
				callerUser = &uCopy
				callerEmail = strings.ToLower(strings.TrimSpace(k))
				if callerEmail == "" {
					callerEmail = strings.ToLower(strings.TrimSpace(u.Email))
				}
				break
			}
		}
		if callerUser == nil ||
			callerUser.ID != existing.ID ||
			!strings.EqualFold(callerEmail, inviteEmail) ||
			callerClaims.TokenVersion != existing.TokenVersion {
			return false, errInviteRequiresAuth
		}

		if existing.DefaultWorkspaceID == "" {
			existing.DefaultWorkspaceID = resolveUserDefaultWorkspaceID(h.DataDir, &existing, inviteEmail)
		}
		hasWs := false
		for _, wItem := range existing.Workspaces {
			if wItem == wsID {
				hasWs = true
				break
			}
		}
		if !hasWs {
			// 將受邀工作區附加在尾端，不覆蓋原預設根工作區順序（AcceptInvite 簽發的 JWT 已指向受邀的 wsID）
			existing.Workspaces = append(existing.Workspaces, wsID)
		}
		users[existingKey] = existing
		user = existing
		return true, nil
	})
	if errors.Is(err, errInviteRequiresAuth) {
		wUnlock()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"error":        "此信箱已註冊，請先登入本人帳號後再接受工作區邀請",
			"requiresAuth": true,
		})
		return
	}
	if err != nil {
		wUnlock()
		http.Error(w, `{"error":"更新使用者資料失敗"}`, http.StatusInternalServerError)
		return
	}

	// 4. 身分驗證與帳號更新皆成功後，再寫入成員清單並一次性消耗邀請 Token
	nowMs := time.Now().UnixMilli()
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
	if !found {
		displayName := user.DisplayName
		if displayName == "" {
			displayName = strings.Split(inviteEmail, "@")[0]
		}
		meta.Members = append(meta.Members, model.WorkspaceMember{
			Email:   inviteEmail,
			Name:    displayName,
			Role:    role,
			AddedAt: nowMs,
		})
	}

	if meta.ActiveInviteTokens != nil {
		delete(meta.ActiveInviteTokens, inviteID)
	}
	if meta.RevokedInviteTokens == nil {
		meta.RevokedInviteTokens = make(map[string]int64)
	}
	meta.RevokedInviteTokens[inviteID] = nowMs

	meta.UpdatedAt = nowMs
	_ = storage.WriteJSONAtomic(metaPath, meta)
	ownerEmail := meta.OwnerEmail
	wsName := meta.Name
	wUnlock()

	if h.R2Publisher != nil && ownerEmail != "" {
		dispatchWorkspaceMetaR2Sync(h.R2Queue, h.R2Publisher, h.DataDir, wsID, ownerEmail)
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
			"workspaceName": wsName,
		},
	})
}

// GetMembers 取得工作區成員列表（嚴格僅限工作區成員，拒絕單篇外部協作者窺視全體成員）
func (h *WorkspaceHandler) GetMembers(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	if !isSafeDocID(wsID) {
		http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		return
	}

	userID := auth.GetUserID(r)
	wsRole, _ := r.Context().Value(WorkspaceRoleKey).(string)
	if wsRole == "" && userID != "" {
		wsRole, _, _ = GetWorkspaceUserRole(h.DataDir, userID, wsID)
	}
	if wsRole != "owner" && wsRole != "editor" && wsRole != "viewer" {
		http.Error(w, `{"error":"Forbidden: 您沒有檢視此工作區成員名單的權限"}`, http.StatusForbidden)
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
	rawEmail := chi.URLParam(r, "email")
	if unescaped, err := url.PathUnescape(rawEmail); err == nil {
		rawEmail = unescaped
	}
	targetEmail := strings.ToLower(strings.TrimSpace(rawEmail))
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
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil || strings.TrimSpace(req.WorkspaceID) == "" {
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

type publicSlugCandidate struct {
	docID string
	slug  string
}

// DeleteWorkspace 永久刪除指定工作區（嚴格僅限工作區 Owner，且禁止刪除帳號預設根工作區或唯一工作區）
func (h *WorkspaceHandler) DeleteWorkspace(w http.ResponseWriter, r *http.Request) {
	userID := auth.GetUserID(r)
	if userID == "" {
		writeWorkspaceErrorJSON(w, http.StatusUnauthorized, "Unauthorized")
		return
	}

	wsID := strings.TrimSpace(chi.URLParam(r, "ws"))
	if !isSafeDocID(wsID) {
		writeWorkspaceErrorJSON(w, http.StatusBadRequest, "Invalid workspace ID")
		return
	}

	user, userEmail, err := h.findUserByID(userID)
	if err != nil || user == nil {
		writeWorkspaceErrorJSON(w, http.StatusNotFound, "User not found")
		return
	}
	userEmail = strings.ToLower(strings.TrimSpace(userEmail))

	defaultWsID := resolveUserDefaultWorkspaceID(h.DataDir, user, userEmail)
	if wsID == defaultWsID {
		writeWorkspaceErrorJSON(w, http.StatusBadRequest, "無法刪除帳號預設根工作區")
		return
	}

	// 嚴格鎖順序：先取工作區寫鎖，完成磁碟/索引/Slug 釋放並釋放工作區鎖，再進入 updateUsersLocked 與 R2 清理
	wUnlock := lockWorkspace(h.DataDir, wsID)

	metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	if err := storage.ReadJSON(metaPath, &meta); err != nil {
		wUnlock()
		writeWorkspaceErrorJSON(w, http.StatusNotFound, "Workspace not found")
		return
	}

	// 雙重權限驗證：必須為該工作區 owner
	role, _, _ := getWorkspaceUserRoleLocked(h.DataDir, userID, wsID, &meta)
	if role != "owner" {
		wUnlock()
		writeWorkspaceErrorJSON(w, http.StatusForbidden, "Forbidden: 僅限工作區擁有者可刪除工作區")
		return
	}

	// 確認該使用者尚有其他可回退工作區
	hasFallback := defaultWsID != "" && defaultWsID != wsID
	if !hasFallback {
		for _, wItem := range user.Workspaces {
			cand := strings.TrimSpace(wItem)
			if cand != "" && isSafeDocID(cand) && cand != wsID {
				hasFallback = true
				break
			}
		}
	}
	if !hasFallback {
		wUnlock()
		writeWorkspaceErrorJSON(w, http.StatusBadRequest, "無法刪除帳號唯一的工作區")
		return
	}

	deletedWsName := strings.TrimSpace(meta.Name)
	if deletedWsName == "" {
		deletedWsName = wsID
	}
	ownerEmail := strings.ToLower(strings.TrimSpace(meta.OwnerEmail))
	if ownerEmail == "" {
		ownerEmail = userEmail
	}

	// 收集所有已發佈文件之公開 Slug（從 meta.DocMeta 與磁碟 docs/*.json 補漏）
	var slugCandidates []publicSlugCandidate
	seenSlugs := make(map[string]bool)
	addSlugCandidate := func(docID, rawSlug string) {
		cleanDocID := strings.TrimSpace(docID)
		cleanRawSlug := strings.TrimSpace(rawSlug)
		if cleanDocID == "" || cleanRawSlug == "" {
			return
		}
		dedupKey := cleanDocID + "\x00" + publish.SanitizeSlug(cleanRawSlug)
		if seenSlugs[dedupKey] {
			return
		}
		seenSlugs[dedupKey] = true
		slugCandidates = append(slugCandidates, publicSlugCandidate{
			docID: cleanDocID,
			slug:  cleanRawSlug,
		})
	}

	for docID, summary := range meta.DocMeta {
		if summary.IsPublic || strings.TrimSpace(summary.PublicSlug) != "" {
			if strings.TrimSpace(summary.PublicSlug) != "" {
				addSlugCandidate(docID, summary.PublicSlug)
			}
			addSlugCandidate(docID, docID)
		}
	}

	docsDir := filepath.Join(h.DataDir, "workspaces", wsID, "docs")
	if entries, readDirErr := os.ReadDir(docsDir); readDirErr == nil {
		for _, entry := range entries {
			if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
				continue
			}
			fileDocID := strings.TrimSuffix(entry.Name(), ".json")
			var doc model.Document
			if storage.ReadJSON(filepath.Join(docsDir, entry.Name()), &doc) != nil {
				continue
			}
			dID := strings.TrimSpace(doc.ID)
			if dID == "" {
				dID = fileDocID
			}
			if doc.IsPublic || strings.TrimSpace(doc.PublicSlug) != "" {
				if strings.TrimSpace(doc.PublicSlug) != "" {
					addSlugCandidate(dID, doc.PublicSlug)
				}
				addSlugCandidate(dID, dID)
			}
		}
	}

	// 關閉該工作區 SQLite 索引（避免 WAL/檔案鎖殘留）
	storage.CloseWorkspaceIndex(h.DataDir, wsID)
	// 關閉該工作區所有插件獨立儲存連線（避免移除目錄時殘留檔案句柄）
	CloseWorkspacePluginStores(h.DataDir, wsID)

	// 僅釋放確實歸屬於本工作區與該文件的公開 Slug，並記錄可安全自 R2 刪除的清單
	var releasableSlugs []publicSlugCandidate
	for _, cand := range slugCandidates {
		if releasePublicSlugIfOwned(h.DataDir, wsID, cand.docID, cand.slug) {
			releasableSlugs = append(releasableSlugs, cand)
		}
	}

	// 徹底刪除本地工作區磁碟目錄
	wsDir := filepath.Join(h.DataDir, "workspaces", wsID)
	if err := os.RemoveAll(wsDir); err != nil {
		log.Printf("[DeleteWorkspace Error] 移除本地工作區目錄 %s 失敗: %v", wsDir, err)
		wUnlock()
		writeWorkspaceErrorJSON(w, http.StatusInternalServerError, "刪除工作區資料失敗")
		return
	}

	// 立即釋放工作區鎖，再進入 users.json 原子更新與背景 R2 清理
	wUnlock()

	// 原子更新 users.json（含同步 R2 system/users.json）：移除全體成員清單中的 wsID
	var updatedUser model.User
	foundCaller := false
	err = updateUsersLocked(h.DataDir, h.R2Publisher, func(users map[string]model.User) (bool, error) {
		anyChanged := false
		for emailKey, u := range users {
			userChanged := false
			if len(u.Workspaces) > 0 {
				filtered := make([]string, 0, len(u.Workspaces))
				for _, wItem := range u.Workspaces {
					if wItem == wsID {
						userChanged = true
						continue
					}
					filtered = append(filtered, wItem)
				}
				if userChanged {
					u.Workspaces = filtered
				}
			}
			if u.DefaultWorkspaceID == wsID {
				u.DefaultWorkspaceID = ""
				u.DefaultWorkspaceID = resolveUserDefaultWorkspaceID(h.DataDir, &u, emailKey)
				userChanged = true
			}
			if userChanged {
				users[emailKey] = u
				anyChanged = true
			}
			if u.ID == userID {
				updatedUser = u
				foundCaller = true
			}
		}
		if !foundCaller {
			return anyChanged, errWorkspaceUserNotFound
		}
		return anyChanged, nil
	})
	if errors.Is(err, errWorkspaceUserNotFound) {
		writeWorkspaceErrorJSON(w, http.StatusNotFound, "User not found")
		return
	}
	if err != nil {
		log.Printf("[DeleteWorkspace Error] 更新 users.json 失敗 (ws=%s): %v", wsID, err)
		writeWorkspaceErrorJSON(w, http.StatusInternalServerError, "更新使用者工作區清單失敗")
		return
	}

	// 決定回退工作區與名稱
	fallbackWsID := resolveUserDefaultWorkspaceID(h.DataDir, &updatedUser, userEmail)
	if fallbackWsID == "" && defaultWsID != "" && defaultWsID != wsID {
		fallbackWsID = defaultWsID
	}
	if fallbackWsID == "" && len(updatedUser.Workspaces) > 0 {
		fallbackWsID = updatedUser.Workspaces[0]
	}

	fallbackWsName := "個人空間"
	if fallbackWsID != "" && isSafeDocID(fallbackWsID) {
		fbMetaPath := filepath.Join(h.DataDir, "workspaces", fallbackWsID, "meta.json")
		var fbMeta model.WorkspaceMeta
		fbUnlock := rLockWorkspace(h.DataDir, fallbackWsID)
		readErr := storage.ReadJSON(fbMetaPath, &fbMeta)
		fbUnlock()
		if readErr == nil && strings.TrimSpace(fbMeta.Name) != "" {
			fallbackWsName = strings.TrimSpace(fbMeta.Name)
		}
	}

	// 背景清理 R2 該工作區物件（絕不影響其他工作區與他人 Slug）
	if h.R2Publisher != nil {
		r2Pub := h.R2Publisher
		cleanWsSlug := publish.SanitizeSlug(wsID)
		ownerEmailCopy := ownerEmail
		slugsToDelete := append([]publicSlugCandidate(nil), releasableSlugs...)
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()

			if ownerEmailCopy != "" {
				wsPrefix := fmt.Sprintf("users/%s/workspaces/%s", publish.SanitizeEmailKey(ownerEmailCopy), cleanWsSlug)
				logR2SyncErr("DeleteKeysByPrefix", wsID, wsPrefix, r2Pub.DeleteKeysByPrefix(ctx, wsPrefix))
			}
			sitePrefix := fmt.Sprintf("sites/%s", cleanWsSlug)
			logR2SyncErr("DeleteKeysByPrefix", wsID, sitePrefix, r2Pub.DeleteKeysByPrefix(ctx, sitePrefix))
			for _, item := range slugsToDelete {
				logR2SyncErr("DeleteSingleHTMLForWorkspace", wsID, item.slug, r2Pub.DeleteSingleHTMLForWorkspace(ctx, wsID, item.docID, item.slug))
			}
		}()
	}

	// 簽發回退根工作區新 JWT（攜帶最新 TokenVersion）
	newToken, err := auth.GenerateTokenWithVersion(userID, fallbackWsID, updatedUser.TokenVersion)
	if err != nil {
		writeWorkspaceErrorJSON(w, http.StatusInternalServerError, "Failed to sign fallback token")
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"deletedWorkspaceId":    wsID,
			"deletedWorkspaceName":  deletedWsName,
			"fallbackWorkspaceId":   fallbackWsID,
			"fallbackWorkspaceName": fallbackWsName,
			"token":                 newToken,
			"user":                  updatedUser.ToPublic(),
		},
	})
}
