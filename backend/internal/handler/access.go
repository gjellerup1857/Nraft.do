package handler

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/publish"
	"nraft.do/backend/internal/storage"
)

type accessCtxKey string

const (
	 WorkspaceRoleKey accessCtxKey = "workspaceRole"
	 UserEmailKey     accessCtxKey = "userEmail"
)

// LookupUserTokenVersion 純唯讀查詢指定 userID 的工作階段版本號（絕不建立孤兒帳號或寫入磁碟）
func LookupUserTokenVersion(dataDir, userID string) (int64, bool) {
	uid := strings.TrimSpace(userID)
	if dataDir == "" || uid == "" {
		return 0, false
	}
	users, err := readUsersSnapshot(dataDir)
	if err != nil {
		return 0, false
	}
	for _, u := range users {
		if u.ID == uid {
			return u.TokenVersion, true
		}
	}
	return 0, false
}

// NewTokenVersionChecker 建立綁定指定 dataDir 的 JWT 工作階段版本檢核器
func NewTokenVersionChecker(dataDir string) auth.TokenVersionChecker {
	return func(userID string) (int64, bool) {
		return LookupUserTokenVersion(dataDir, userID)
	}
}

// ValidateActiveToken 驗證 JWT 簽章、過期時間與單帳號工作階段撤銷狀態
func ValidateActiveToken(dataDir, tokenString string) (*model.AuthClaims, error) {
	return auth.ValidateTokenWithVersion(tokenString, NewTokenVersionChecker(dataDir))
}

// ResolveUserByID 根據 userID 純唯讀查找 User 與其正規化 Email（絕不為未知 userID 自動向磁碟寫入孤兒帳號）
func ResolveUserByID(dataDir, userID string) (*model.User, string) {
	uid := strings.TrimSpace(userID)
	if dataDir == "" || uid == "" {
		return nil, ""
	}
	users, err := readUsersSnapshot(dataDir)
	if err != nil {
		return nil, ""
	}

	for email, u := range users {
		if u.ID == uid {
			uCopy := u
			normEmail := strings.ToLower(strings.TrimSpace(email))
			if normEmail == "" {
				normEmail = strings.ToLower(strings.TrimSpace(u.Email))
			}
			return &uCopy, normEmail
		}
	}

	return nil, ""
}

// ResolveWorkspaceOwnerEmail 取得指定工作區的真實擁有者信箱（優先過濾 @nraft.local 孤兒信箱）
func ResolveWorkspaceOwnerEmail(dataDir, wsID string) string {
	metaPath := filepath.Join(dataDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	var fallbackOrphan string
	if err := storage.ReadJSON(metaPath, &meta); err == nil {
		cleanOwner := strings.ToLower(strings.TrimSpace(meta.OwnerEmail))
		if cleanOwner != "" && !isOrphanLocalEmail(cleanOwner) {
			return cleanOwner
		}
		if cleanOwner != "" {
			fallbackOrphan = cleanOwner
		}
		for _, m := range meta.Members {
			cleanMember := strings.ToLower(strings.TrimSpace(m.Email))
			if m.Role == "owner" && cleanMember != "" && !isOrphanLocalEmail(cleanMember) {
				return cleanMember
			}
		}
	}
	// 從 users.json 反查誰擁有此 wsID（優先回傳真實信箱）
	usersPath := filepath.Join(dataDir, "users.json")
	var users map[string]model.User
	if err := storage.ReadJSON(usersPath, &users); err == nil {
		for email, u := range users {
			cleanE := strings.ToLower(strings.TrimSpace(email))
			if cleanE == "" {
				cleanE = strings.ToLower(strings.TrimSpace(u.Email))
			}
			if isOrphanLocalEmail(cleanE) {
				continue
			}
			for _, w := range u.Workspaces {
				if w == wsID {
					return cleanE
				}
			}
		}
	}
	return fallbackOrphan
}

// evaluateWorkspaceUserRole 依 meta 與 user 判定角色及是否需要修復 meta.json（純計算，不寫檔）
func evaluateWorkspaceUserRole(user *model.User, userEmail, wsID string, meta *model.WorkspaceMeta) (role string, needWrite bool) {
	if user == nil || userEmail == "" || meta == nil {
		return "", false
	}

	isInUserWorkspaces := false
	for _, w := range user.Workspaces {
		if w == wsID {
			isInUserWorkspaces = true
			break
		}
	}

	// 1. 若該工作區尚無 OwnerEmail 或為 @nraft.local 孤兒信箱，僅當此 wsID 確實屬於當前用戶的 Workspaces 清單時，才綁定為 owner
	ownerLower := strings.ToLower(strings.TrimSpace(meta.OwnerEmail))
	if (ownerLower == "" || strings.HasSuffix(ownerLower, "@nraft.local")) && isInUserWorkspaces {
		if meta.WorkspaceID == "" {
			meta.WorkspaceID = wsID
		}
		if meta.Name == "" || meta.Name == "預設知識庫" || meta.Name == "My Space" {
			meta.Name = "個人空間"
		}
		meta.OwnerEmail = userEmail
		if meta.DocMeta == nil {
			meta.DocMeta = make(map[string]model.DocSummary)
		}
		return "owner", true
	}

	// 1.5 檢查是否為工作區 Owner
	if meta.OwnerEmail != "" && strings.EqualFold(meta.OwnerEmail, userEmail) {
		return "owner", false
	}

	// 2. 檢查工作區 Members 清單（必須明確受邀加入該空間）
	for _, m := range meta.Members {
		if strings.EqualFold(m.Email, userEmail) {
			if m.Role == "owner" || m.Role == "editor" || m.Role == "viewer" {
				return m.Role, false
			}
			return "editor", false
		}
	}

	// 3. 僅保留舊孤兒工作區遷移的 Owner 自動補齊邏輯；非 Owner 成員權限一律以 meta.json 的 Members 為唯一權威來源
	if isInUserWorkspaces {
		if ownerLower == "" || strings.EqualFold(meta.OwnerEmail, userEmail) || strings.HasSuffix(ownerLower, "@nraft.local") {
			meta.OwnerEmail = userEmail
			return "owner", true
		}
	}

	return "", false
}

// getWorkspaceUserRoleLocked 供已持有指定工作區寫鎖的呼叫端安全判定角色（絕不重入工作區鎖）
func getWorkspaceUserRoleLocked(dataDir, userID, wsID string, meta *model.WorkspaceMeta) (string, string, bool) {
	user, userEmail := ResolveUserByID(dataDir, userID)
	if user == nil || userEmail == "" {
		return "", "", false
	}
	role, needWrite := evaluateWorkspaceUserRole(user, userEmail, wsID, meta)
	return role, userEmail, needWrite
}

// GetWorkspaceUserRole 判定使用者對目標工作區的角色 ("owner" | "editor" | "viewer" | "")
// 使用全域工作區讀寫鎖保護 meta.json，僅在確實需補齊 Owner/Member 時升級取得寫鎖再重讀寫入，杜絕併發覆寫。
func GetWorkspaceUserRole(dataDir, userID, wsID string) (string, string, model.WorkspaceMeta) {
	user, userEmail := ResolveUserByID(dataDir, userID)
	metaPath := filepath.Join(dataDir, "workspaces", wsID, "meta.json")

	// 快路徑：先以讀鎖檢查，絕大多數請求無須修改 meta.json
	var meta model.WorkspaceMeta
	rUnlock := rLockWorkspace(dataDir, wsID)
	_ = storage.ReadJSON(metaPath, &meta)
	rUnlock()

	if user == nil || userEmail == "" {
		return "", "", meta
	}

	role, needWrite := evaluateWorkspaceUserRole(user, userEmail, wsID, &meta)
	if !needWrite {
		return role, userEmail, meta
	}

	// 慢路徑：確實需要補寫 OwnerEmail 或 Members 時，取得全域工作區寫鎖後重讀最新 meta.json 再原子寫入
	wUnlock := lockWorkspace(dataDir, wsID)
	defer wUnlock()

	var freshMeta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &freshMeta)
	role, needWrite = evaluateWorkspaceUserRole(user, userEmail, wsID, &freshMeta)
	if needWrite {
		_ = storage.WriteJSONAtomic(metaPath, freshMeta)
	}
	return role, userEmail, freshMeta
}

// GetDocUserRole 判定使用者對單篇文章的存取權限 ("owner" | "editor" | "viewer" | "")
func GetDocUserRole(wsRole, userEmail string, doc model.Document) string {
	if wsRole == "owner" {
		return "owner"
	}
	if wsRole == "editor" {
		return "editor"
	}
	if doc.OwnerEmail != "" && userEmail != "" && strings.EqualFold(doc.OwnerEmail, userEmail) {
		return "owner"
	}

	// 檢查單篇文章的 Collaborators 列表
	var docCollabRole string
	if userEmail != "" {
		for _, c := range doc.Collaborators {
			if strings.EqualFold(c.Email, userEmail) {
				if c.Role == "viewer" {
					docCollabRole = "viewer"
				} else {
					docCollabRole = "editor"
				}
				break
			}
		}
	}

	if docCollabRole == "editor" {
		return "editor"
	}
	if doc.CollaborationMode == "link_edit" {
		return "editor"
	}
	if wsRole == "viewer" || docCollabRole == "viewer" {
		return "viewer"
	}
	if doc.CollaborationMode == "link_view" || doc.IsPublic {
		return "viewer"
	}

	return ""
}

// sanitizeWorkspaceMetaForRole 依角色安全剝除伺服器內部管理欄位與敏感憑證（以淺拷貝處理，絕不 mutate 呼叫方資料）
func sanitizeWorkspaceMetaForRole(meta model.WorkspaceMeta, wsRole string) model.WorkspaceMeta {
	sanitized := meta
	// 一律清空伺服器內部邀請與撤銷追蹤欄位，絕不對外回應洩漏
	sanitized.ActiveInviteTokens = nil
	sanitized.RevokedInviteTokens = nil
	sanitized.MemberRevokedAfter = nil

	switch wsRole {
	case "":
		// 單篇外部協作者禁止窺視工作區設定與全體成員清單
		sanitized.Settings = model.WorkspaceSettings{}
		sanitized.Members = nil
	case "viewer":
		// 唯讀成員禁止讀取 AI API Key、Cloudflare API Token 與自訂插件 WebhookSecret
		settingsCopy := sanitized.Settings
		settingsCopy.AIKey = ""
		settingsCopy.CFAPIToken = ""
		if len(settingsCopy.CustomPlugins) > 0 {
			pluginsCopy := make([]model.CustomPluginManifest, len(settingsCopy.CustomPlugins))
			copy(pluginsCopy, settingsCopy.CustomPlugins)
			for i := range pluginsCopy {
				pluginsCopy[i].WebhookSecret = ""
			}
			settingsCopy.CustomPlugins = pluginsCopy
		}
		sanitized.Settings = settingsCopy
	}
	return sanitized
}

// FilterMetaForUser 針對非工作區全權成員（如僅受邀單篇文章的外部協作者）過濾可見的文章與資料夾，
// 並一律剝除敏感憑證與內部邀請管理欄位。回傳過濾後的 WorkspaceMeta 與是否有任何可見項目
func FilterMetaForUser(dataDir, wsID, wsRole, userEmail string, meta model.WorkspaceMeta) (model.WorkspaceMeta, bool) {
	if wsRole == "owner" || wsRole == "editor" || wsRole == "viewer" {
		return sanitizeWorkspaceMetaForRole(meta, wsRole), true
	}
	if userEmail == "" {
		return model.WorkspaceMeta{}, false
	}

	allowedDocs := make(map[string]model.DocSummary)
	allowedFolderIDs := make(map[string]bool)

	for docID, summary := range meta.DocMeta {
		docPath := filepath.Join(dataDir, "workspaces", wsID, "docs", docID+".json")
		var doc model.Document
		if err := storage.ReadJSON(docPath, &doc); err == nil {
			// 僅當使用者明確為該文檔 Owner 或明確列於該文檔 Collaborators 受邀名單時，才視為可見共享文檔（不因 link_view/link_edit 公開連結而將他人工作區掛載至側邊欄）
			isExplicitlyShared := false
			if doc.OwnerEmail != "" && strings.EqualFold(doc.OwnerEmail, userEmail) {
				isExplicitlyShared = true
			} else {
				for _, c := range doc.Collaborators {
					if strings.EqualFold(c.Email, userEmail) {
						isExplicitlyShared = true
						break
					}
				}
			}
			if isExplicitlyShared {
				allowedDocs[docID] = summary
				if doc.FolderID != "" {
					allowedFolderIDs[doc.FolderID] = true
				}
			}
		}
	}

	if len(allowedDocs) == 0 {
		return model.WorkspaceMeta{}, false
	}

	allowedFolderIDs["folder-root"] = true
	var filteredFolders []model.Folder
	for _, f := range meta.Folders {
		if allowedFolderIDs[f.ID] {
			filteredFolders = append(filteredFolders, f)
		}
	}

	filteredMeta := sanitizeWorkspaceMetaForRole(meta, "")
	filteredMeta.DocMeta = allowedDocs
	filteredMeta.Folders = filteredFolders
	return filteredMeta, true
}

// extractWorkspaceSubPath 取得 /workspaces/{ws} 之後的精準相對子路徑，避免以模糊子字串比對繞過權限檢查
func extractWorkspaceSubPath(urlPath, wsID string) string {
	marker := "/workspaces/" + wsID
	idx := strings.Index(urlPath, marker)
	if idx == -1 {
		return ""
	}
	sub := urlPath[idx+len(marker):]
	if sub == "" {
		return "/"
	}
	return sub
}

// WorkspaceAccessMiddleware 強制驗證使用者對工作區、資料夾與文章的檢視/編輯權限
func WorkspaceAccessMiddleware(dataDir string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			userID := auth.GetUserID(r)
			wsID := chi.URLParam(r, "ws")
			if userID == "" || wsID == "" {
				http.Error(w, `{"error":"Unauthorized"}`, http.StatusUnauthorized)
				return
			}
			if !isSafeDocID(wsID) {
				http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
				return
			}

			wsRole, userEmail, meta := GetWorkspaceUserRole(dataDir, userID, wsID)
			docID := chi.URLParam(r, "id")
			method := r.Method
			isWrite := method == http.MethodPost || method == http.MethodPut || method == http.MethodDelete || method == http.MethodPatch
			subPath := extractWorkspaceSubPath(r.URL.Path, wsID)

			// 0. 工作區 AI 助理端點 (/ai/chat, /ai/models, /ai/conversations*)：嚴格限工作區成員（owner/editor/viewer）
			if subPath == "/ai" || strings.HasPrefix(subPath, "/ai/") {
				if wsRole != "owner" && wsRole != "editor" && wsRole != "viewer" {
					http.Error(w, `{"error":"Forbidden: 您沒有此工作區的 AI 使用權限"}`, http.StatusForbidden)
					return
				}
				ctx := context.WithValue(r.Context(), WorkspaceRoleKey, wsRole)
				ctx = context.WithValue(ctx, UserEmailKey, userEmail)
				next.ServeHTTP(w, r.WithContext(ctx))
				return
			}

			// 0.5 工作區成員管理操作 (POST /invite, DELETE /members/{email})：嚴格僅限工作區 owner
			if (subPath == "/invite" && method == http.MethodPost) || (strings.HasPrefix(subPath, "/members/") && method == http.MethodDelete) {
				if wsRole != "owner" {
					http.Error(w, `{"error":"Forbidden: 僅限工作區擁有者可邀請或移除成員"}`, http.StatusForbidden)
					return
				}
				ctx := context.WithValue(r.Context(), WorkspaceRoleKey, wsRole)
				ctx = context.WithValue(ctx, UserEmailKey, userEmail)
				next.ServeHTTP(w, r.WithContext(ctx))
				return
			}

			// 0.55 工作區刪除操作 (DELETE /api/v1/workspaces/{ws})：嚴格僅限工作區 owner
			if (subPath == "" || subPath == "/") && method == http.MethodDelete {
				if wsRole != "owner" {
					http.Error(w, `{"error":"Forbidden: 僅限工作區擁有者可刪除工作區"}`, http.StatusForbidden)
					return
				}
				ctx := context.WithValue(r.Context(), WorkspaceRoleKey, wsRole)
				ctx = context.WithValue(ctx, UserEmailKey, userEmail)
				next.ServeHTTP(w, r.WithContext(ctx))
				return
			}

			// 0.6 工作區設定更新 (PUT /settings)：僅限工作區 owner 或 editor，嚴格拒絕 viewer 與非成員
			if subPath == "/settings" {
				if isWrite {
					if wsRole != "owner" && wsRole != "editor" {
						http.Error(w, `{"error":"Forbidden: 您沒有修改此工作區設定的權限"}`, http.StatusForbidden)
						return
					}
				} else if wsRole != "owner" && wsRole != "editor" && wsRole != "viewer" {
					http.Error(w, `{"error":"Forbidden: 您沒有檢視此工作區設定的權限"}`, http.StatusForbidden)
					return
				}
				ctx := context.WithValue(r.Context(), WorkspaceRoleKey, wsRole)
				ctx = context.WithValue(ctx, UserEmailKey, userEmail)
				next.ServeHTTP(w, r.WithContext(ctx))
				return
			}

			// 0.65 工作區插件與啟用授權端點 (/plugins, /plugins/*)：
			// - POST /plugins/{pluginId}/activate 嚴格僅限工作區 owner
			// - 其他 /plugins 與 /plugins/* 寫入方法限 owner / editor
			// - 讀取方法（GET）限工作區成員（owner / editor / viewer），非成員一律 403
			if subPath == "/plugins" || strings.HasPrefix(subPath, "/plugins/") {
				cleanSubPath := strings.TrimRight(subPath, "/")
				if strings.HasPrefix(cleanSubPath, "/plugins/") && strings.HasSuffix(cleanSubPath, "/activate") && method == http.MethodPost {
					if wsRole != "owner" {
						http.Error(w, `{"error":"Forbidden: 僅限工作區擁有者可啟用插件授權"}`, http.StatusForbidden)
						return
					}
				} else if isWrite {
					if wsRole != "owner" && wsRole != "editor" {
						http.Error(w, `{"error":"Forbidden: 您沒有修改此工作區插件或執行此操作的權限"}`, http.StatusForbidden)
						return
					}
				} else if wsRole != "owner" && wsRole != "editor" && wsRole != "viewer" {
					http.Error(w, `{"error":"Forbidden: 您沒有檢視此工作區插件的權限"}`, http.StatusForbidden)
					return
				}
				ctx := context.WithValue(r.Context(), WorkspaceRoleKey, wsRole)
				ctx = context.WithValue(ctx, UserEmailKey, userEmail)
				next.ServeHTTP(w, r.WithContext(ctx))
				return
			}

			// 0.7 站內通知標記已讀 (POST /notifications/read)：允許任何具此工作區存取權限之成員（含 viewer 與受邀單篇協作者）標記自身通知為已讀
			if subPath == "/notifications/read" && method == http.MethodPost {
				if wsRole == "" {
					_, hasAnyDoc := FilterMetaForUser(dataDir, wsID, wsRole, userEmail, meta)
					if !hasAnyDoc {
						http.Error(w, `{"error":"Forbidden: 您沒有此工作區的通知權限"}`, http.StatusForbidden)
						return
					}
				}
				ctx := context.WithValue(r.Context(), WorkspaceRoleKey, wsRole)
				ctx = context.WithValue(ctx, UserEmailKey, userEmail)
				next.ServeHTTP(w, r.WithContext(ctx))
				return
			}

			// 0.75 區塊評論發表／回覆 (POST /comments)：允許具檢視權限的成員（含 viewer 與受邀單篇檢視者）進入 handler，
			// 由 CreateComment 依目標 docId 嚴格檢核文件可見權限（絕不允許修改文件正文）
			if subPath == "/comments" && method == http.MethodPost {
				if wsRole == "" {
					_, hasAnyDoc := FilterMetaForUser(dataDir, wsID, wsRole, userEmail, meta)
					if !hasAnyDoc {
						http.Error(w, `{"error":"Forbidden: 您沒有此工作區的評論權限"}`, http.StatusForbidden)
						return
					}
				}
				ctx := context.WithValue(r.Context(), WorkspaceRoleKey, wsRole)
				ctx = context.WithValue(ctx, UserEmailKey, userEmail)
				next.ServeHTTP(w, r.WithContext(ctx))
				return
			}

			// 1. 若為單篇文檔路由 (/docs/{id} 及其子動作 /move, /publish, /unpublish, /restore, /export)
			if docID != "" && strings.HasPrefix(subPath, "/docs/") {
				if !isSafeDocID(docID) {
					http.Error(w, `{"error":"Invalid document ID"}`, http.StatusBadRequest)
					return
				}
				docPath := filepath.Join(dataDir, "workspaces", wsID, "docs", docID+".json")
				var doc model.Document
				rUnlock := rLockWorkspace(dataDir, wsID)
				docExists := storage.ReadJSON(docPath, &doc) == nil
				rUnlock()

				isMoveOrRestore := strings.HasSuffix(subPath, "/move") || strings.HasSuffix(subPath, "/restore")
				isDeleteOrPublish := method == http.MethodDelete || strings.HasSuffix(subPath, "/publish") || strings.HasSuffix(subPath, "/unpublish")
				isDocOwner := docExists && doc.OwnerEmail != "" && userEmail != "" && strings.EqualFold(doc.OwnerEmail, userEmail)

				if isMoveOrRestore {
					// 移動與從垃圾桶還原嚴格限工作區 owner / editor，禁止單篇外部協作者或 link_edit 操作
					if wsRole != "owner" && wsRole != "editor" {
						http.Error(w, `{"error":"Forbidden: 您沒有移動或還原此工作區文章的權限"}`, http.StatusForbidden)
						return
					}
				} else if isDeleteOrPublish {
					// 刪除、發布、取消發布限工作區 owner / editor（或文檔真實擁有者本人），禁止單篇 editor / link_edit 刪除或發布擁有者文件
					if wsRole != "owner" && wsRole != "editor" && !isDocOwner {
						http.Error(w, `{"error":"Forbidden: 您沒有刪除或發布此文章的權限"}`, http.StatusForbidden)
						return
					}
				} else if docExists {
					effectiveRole := GetDocUserRole(wsRole, userEmail, doc)
					if effectiveRole == "" {
						http.Error(w, `{"error":"Forbidden: 您沒有此文章的檢視或編輯權限"}`, http.StatusForbidden)
						return
					}
					if isWrite && effectiveRole == "viewer" {
						http.Error(w, `{"error":"Forbidden: 您僅有此文章的檢視權限，無法編輯或刪除"}`, http.StatusForbidden)
						return
					}
				} else {
					// 建立新文章，必須擁有工作區的 owner 或 editor 權限
					if wsRole != "owner" && wsRole != "editor" {
						http.Error(w, `{"error":"Forbidden: 您沒有在此工作區建立或編輯文章的權限"}`, http.StatusForbidden)
						return
					}
				}

				ctx := context.WithValue(r.Context(), WorkspaceRoleKey, wsRole)
				ctx = context.WithValue(ctx, UserEmailKey, userEmail)
				next.ServeHTTP(w, r.WithContext(ctx))
				return
			}

			// 2. 若為工作區級別寫入操作 (建立/刪除資料夾、快速新增文件、清空垃圾桶、插件設定、附件上傳等)
			if isWrite {
				if wsRole != "owner" && wsRole != "editor" {
					http.Error(w, `{"error":"Forbidden: 您沒有此工作區的編輯或管理權限"}`, http.StatusForbidden)
					return
				}
				ctx := context.WithValue(r.Context(), WorkspaceRoleKey, wsRole)
				ctx = context.WithValue(ctx, UserEmailKey, userEmail)
				next.ServeHTTP(w, r.WithContext(ctx))
				return
			}

			// 3. 若為工作區讀取操作 (GET /meta, /graph, /mindmap, /sync/recent, /members, /plugins, /attachments/{id})
			if wsRole == "" {
				// 檢查是否至少有一篇受邀協作的單篇文檔
				_, hasAnyDoc := FilterMetaForUser(dataDir, wsID, wsRole, userEmail, meta)
				if !hasAnyDoc {
					http.Error(w, `{"error":"Forbidden: 您沒有此工作區或資料夾的檢視權限"}`, http.StatusForbidden)
					return
				}
			}

			ctx := context.WithValue(r.Context(), WorkspaceRoleKey, wsRole)
			ctx = context.WithValue(ctx, UserEmailKey, userEmail)
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

func isOrphanLocalEmail(email string) bool {
	e := strings.ToLower(strings.TrimSpace(email))
	return e == "" || strings.HasSuffix(e, "@nraft.local")
}

func isSeededFakeTaskDoc(docID string) bool {
	return docID == "doc-task-inbox-1" || docID == "doc-task-inbox-2"
}

// EnsureDataAndR2Isolation 啟動時補齊歷史資料的用戶歸屬權限，清理孤兒檔案與假任務、對齊分裂腦 FolderID，
// 並以受限並發與差異化策略將各信箱用戶的獨立資料夾結構同步至 Cloudflare R2（使用全域工作區鎖防併發覆寫）
func EnsureDataAndR2Isolation(dataDir string, r2Pub *publish.R2Publisher) {
	usersPath := filepath.Join(dataDir, "users.json")
	users := make(map[string]model.User)
	unlockUsers := lockUsersFile(dataDir)
	err := storage.ReadJSON(usersPath, &users)
	unlockUsers()
	if err != nil {
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()

	// 若啟用 R2，先單次列舉現有 Keys，避免開機無條件全量重寫未變動檔案逼近逾時上限
	existingR2Keys := make(map[string]bool)
	r2DocKeyCounts := make(map[string]int) // "wsID::docID" -> R2 上出現次數
	r2KeysLoaded := false
	if r2Pub != nil {
		if keys, listErr := r2Pub.ListAllKeys(ctx, "users/"); listErr == nil {
			r2KeysLoaded = true
			for _, k := range keys {
				existingR2Keys[k] = true
				if strings.Contains(k, "/workspaces/") && strings.Contains(k, "/docs/") && strings.HasSuffix(k, ".json") {
					wsIdx := strings.Index(k, "/workspaces/")
					sub := k[wsIdx+len("/workspaces/"):]
					if slashIdx := strings.Index(sub, "/"); slashIdx != -1 {
						wsID := sub[:slashIdx]
						lastSlash := strings.LastIndex(k, "/")
						docID := strings.TrimSuffix(k[lastSlash+1:], ".json")
						r2DocKeyCounts[wsID+"::"+docID]++
					}
				}
			}
		} else {
			logR2SyncErr("ListAllKeys", "global", "users/", listErr)
		}
	}

	var r2Tasks []func()
	addR2Task := func(fn func()) {
		if r2Pub != nil {
			r2Tasks = append(r2Tasks, fn)
		}
	}

	orphanUserKeysToDelete := make([]string, 0)
	for rawEmail, u := range users {
		email := strings.ToLower(strings.TrimSpace(rawEmail))
		if email == "" {
			email = strings.ToLower(strings.TrimSpace(u.Email))
		}
		// 移除無任何工作區的 @nraft.local 臨時孤兒帳號記錄
		if strings.HasSuffix(email, "@nraft.local") && len(u.Workspaces) == 0 {
			orphanUserKeysToDelete = append(orphanUserKeysToDelete, rawEmail)
			continue
		}
		if email == "" || strings.HasSuffix(email, "@nraft.local") {
			continue
		}

		userKey := publish.SanitizeEmailKey(email)
		profileKey := fmt.Sprintf("users/%s/profile.json", userKey)
		if r2Pub != nil && (!r2KeysLoaded || !existingR2Keys[profileKey]) {
			emailCopy := email
			uCopy := u
			addR2Task(func() {
				logR2SyncErr("SyncUserProfile", "", emailCopy, r2Pub.SyncUserProfile(ctx, emailCopy, map[string]interface{}{
					"id":          uCopy.ID,
					"email":       emailCopy,
					"displayName": uCopy.DisplayName,
					"provider":    uCopy.Provider,
					"workspaces":  uCopy.Workspaces,
					"createdAt":   uCopy.CreatedAt,
				}))
			})
		}

		for _, wsID := range u.Workspaces {
			if wsID == "" {
				continue
			}
			// 使用全域工作區寫鎖保護單一工作區的本地讀改寫，完成後立刻釋放再背景執行 R2 I/O
			func(wsID, email string, u model.User) {
				unlockWs := lockWorkspace(dataDir, wsID)
				defer unlockWs()

				metaPath := filepath.Join(dataDir, "workspaces", wsID, "meta.json")
				var meta model.WorkspaceMeta
				metaChanged := false
				if err := storage.ReadJSON(metaPath, &meta); err != nil {
					displayName := u.DisplayName
					if displayName == "" {
						displayName = strings.Split(email, "@")[0]
					}
					meta = model.WorkspaceMeta{
						WorkspaceID: wsID,
						Name:        "個人空間",
						Type:        "personal",
						OwnerEmail:  email,
						Members: []model.WorkspaceMember{
							{
								Email:   email,
								Name:    displayName,
								Role:    "owner",
								AddedAt: time.Now().UnixMilli(),
							},
						},
						Folders: []model.Folder{},
						DocMeta: make(map[string]model.DocSummary),
					}
					metaChanged = true
				} else {
					if meta.WorkspaceID == "" {
						meta.WorkspaceID = wsID
						metaChanged = true
					}
					if isOrphanLocalEmail(meta.OwnerEmail) {
						meta.OwnerEmail = email
						metaChanged = true
					}
					if meta.Type == "" {
						meta.Type = "personal"
						metaChanged = true
					}
					if meta.Name == "預設知識庫" || meta.Name == "個人筆記空間" || meta.Name == "My Space" || strings.HasSuffix(meta.Name, " 的知識庫") {
						meta.Name = "個人空間"
						metaChanged = true
					}
					// 確保不包含任何殘留的「根目錄」資料夾
					var cleanFolders []model.Folder
					for _, f := range meta.Folders {
						if f.ID != "folder-root" && f.Name != "根目錄" {
							cleanFolders = append(cleanFolders, f)
						}
					}
					if len(cleanFolders) != len(meta.Folders) {
						meta.Folders = cleanFolders
						metaChanged = true
					}
					// 過濾掉 @nraft.local 孤兒成員並確保真實 Owner 在 Members 中
					var cleanMembers []model.WorkspaceMember
					hasOwnerMember := false
					for _, m := range meta.Members {
						if isOrphanLocalEmail(m.Email) {
							metaChanged = true
							continue
						}
						if strings.EqualFold(m.Email, meta.OwnerEmail) {
							hasOwnerMember = true
						}
						cleanMembers = append(cleanMembers, m)
					}
					meta.Members = cleanMembers
					if !hasOwnerMember {
						displayName := u.DisplayName
						if displayName == "" {
							displayName = strings.Split(meta.OwnerEmail, "@")[0]
						}
						meta.Members = append([]model.WorkspaceMember{
							{
								Email:   meta.OwnerEmail,
								Name:    displayName,
								Role:    "owner",
								AddedAt: time.Now().UnixMilli(),
							},
						}, meta.Members...)
						metaChanged = true
					}

					// 修正 meta.DocMeta 中的孤兒 OwnerEmail 並移除自動塞入的假任務
					if meta.DocMeta == nil {
						meta.DocMeta = make(map[string]model.DocSummary)
					}
					for docID, summary := range meta.DocMeta {
						if isSeededFakeTaskDoc(docID) {
							delete(meta.DocMeta, docID)
							_ = storage.DeleteFile(filepath.Join(dataDir, "workspaces", wsID, "docs", docID+".json"))
							_ = storage.DeleteFile(filepath.Join(dataDir, "workspaces", wsID, "public", docID+".html"))
							if r2Pub != nil {
								ownerCopy := meta.OwnerEmail
								dIDCopy := docID
								fldCopy := summary.FolderID
								addR2Task(func() {
									_ = r2Pub.DeleteSingleHTML(ctx, dIDCopy)
									deleteDocOldR2Keys(ctx, r2Pub, ownerCopy, wsID, dIDCopy, "", true, fldCopy, "root", "")
								})
							}
							metaChanged = true
							continue
						}
						updatedSummary := false
						if isOrphanLocalEmail(summary.OwnerEmail) {
							summary.OwnerEmail = meta.OwnerEmail
							updatedSummary = true
						}
						if summary.FolderID == "folder-root" || summary.FolderID == "root" {
							summary.FolderID = ""
							updatedSummary = true
						}
						if updatedSummary {
							meta.DocMeta[docID] = summary
							metaChanged = true
						}
					}
				}

				isOwnerForR2 := r2Pub != nil && strings.EqualFold(meta.OwnerEmail, email)
				cleanWs := publish.SanitizeSlug(wsID)
				ownerKey := publish.SanitizeEmailKey(email)

				// 清理 workspaces/{wsID}/docs/ 下不在 meta.DocMeta 中的孤兒文件檔，並修正合法文檔的 OwnerEmail 與分裂腦 FolderID
				docsDir := filepath.Join(dataDir, "workspaces", wsID, "docs")
				if entries, err := os.ReadDir(docsDir); err == nil {
					for _, entry := range entries {
						if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
							continue
						}
						docID := strings.TrimSuffix(entry.Name(), ".json")
						docPath := filepath.Join(docsDir, entry.Name())
						var doc model.Document
						if storage.ReadJSON(docPath, &doc) != nil {
							continue
						}

						summary, inMeta := meta.DocMeta[docID]
						if isSeededFakeTaskDoc(docID) || !inMeta {
							// 刪除不在 meta.DocMeta 的孤兒檔案（防止已刪除文件死灰復燃）
							_ = storage.DeleteFile(docPath)
							_ = storage.DeleteFile(filepath.Join(dataDir, "workspaces", wsID, "public", docID+".html"))
							if doc.PublicSlug != "" && doc.PublicSlug != docID {
								_ = storage.DeleteFile(filepath.Join(dataDir, "workspaces", wsID, "public", doc.PublicSlug+".html"))
							}
							if r2Pub != nil {
								ownerCopy := meta.OwnerEmail
								dIDCopy := docID
								slugCopy := doc.PublicSlug
								fldCopy := doc.FolderID
								addR2Task(func() {
									_ = r2Pub.DeleteSingleHTML(ctx, dIDCopy)
									if slugCopy != "" && slugCopy != dIDCopy {
										_ = r2Pub.DeleteSingleHTML(ctx, slugCopy)
									}
									deleteDocOldR2Keys(ctx, r2Pub, ownerCopy, wsID, dIDCopy, "", true, fldCopy, "root", "")
								})
							}
							continue
						}

						docUpdated := false
						oldRawFolder := doc.FolderID
						if isOrphanLocalEmail(doc.OwnerEmail) {
							doc.OwnerEmail = meta.OwnerEmail
							docUpdated = true
						}
						if doc.FolderID == "folder-root" || doc.FolderID == "root" {
							doc.FolderID = ""
							docUpdated = true
						}

						// 防禦性對齊 doc.FolderID 與 meta.DocMeta[docID].FolderID（消除所有方向 Split-Brain 與無效資料夾殘留）
						authoritativeFolder := resolveAuthoritativeDocFolderID(&meta, docID, doc.FolderID)
						if doc.FolderID != authoritativeFolder {
							doc.FolderID = authoritativeFolder
							docUpdated = true
						}
						if summary.FolderID != authoritativeFolder {
							summary.FolderID = authoritativeFolder
							meta.DocMeta[docID] = summary
							metaChanged = true
						}

						if docUpdated {
							_ = storage.WriteJSONAtomic(docPath, doc)
						}

						if isOwnerForR2 {
							targetSeg := r2DocFolderSegment(doc.FolderID)
							targetDocKey := fmt.Sprintf("users/%s/workspaces/%s/folders/%s/docs/%s.json", ownerKey, cleanWs, targetSeg, publish.SanitizeSlug(doc.ID))
							hasDuplicateInR2 := r2DocKeyCounts[wsID+"::"+doc.ID] > 1
							needSyncDoc := docUpdated || !r2KeysLoaded || !existingR2Keys[targetDocKey] || hasDuplicateInR2
							if needSyncDoc {
								docIDCopy := doc.ID
								oldFldCopy := oldRawFolder
								emailCopy := email
								wsIDCopy := wsID
								docPathCopy := docPath
								metaPathCopy := metaPath
								addR2Task(func() {
									// 上傳前以讀鎖重讀最新磁碟 doc 與 meta，防止以鎖前過期快照倒蓋剛發生的 MoveDoc/SaveDoc
									rUnlock := rLockWorkspace(dataDir, wsIDCopy)
									var latestMeta model.WorkspaceMeta
									metaErr := storage.ReadJSON(metaPathCopy, &latestMeta)
									var latestDoc model.Document
									docErr := storage.ReadJSON(docPathCopy, &latestDoc)
									rUnlock()
									if docErr != nil {
										return
									}
									if metaErr == nil {
										if _, stillExists := latestMeta.DocMeta[docIDCopy]; !stillExists {
											return
										}
										latestDoc.FolderID = resolveAuthoritativeDocFolderID(&latestMeta, docIDCopy, latestDoc.FolderID)
									} else {
										latestDoc.FolderID = normalizeFolderID(latestDoc.FolderID)
									}
									syncErr := r2Pub.SyncWorkspaceDoc(ctx, emailCopy, wsIDCopy, latestDoc.FolderID, docIDCopy, latestDoc)
									logR2SyncErr("SyncWorkspaceDoc", wsIDCopy, docIDCopy, syncErr)
									if syncErr == nil && r2DocFolderSegment(oldFldCopy) != r2DocFolderSegment(latestDoc.FolderID) {
										deleteDocOldR2Keys(ctx, r2Pub, emailCopy, wsIDCopy, docIDCopy, latestDoc.FolderID, false, oldFldCopy, "root")
									}
								})
							}
						}
					}
				}

				if metaChanged {
					meta.UpdatedAt = time.Now().UnixMilli()
					_ = storage.WriteJSONAtomic(metaPath, meta)
				}

				// 同步清理 graph.json 中不在 meta.DocMeta 或屬於任務／子頁／已刪除文件的無效節點與連線
				isValidGraphDoc := func(id string) bool {
					if isSeededFakeTaskDoc(id) {
						return false
					}
					s, exists := meta.DocMeta[id]
					if !exists {
						return false
					}
					return s.DeletedAt == 0 && !s.IsTask && !s.IsSubDoc && strings.TrimSpace(s.ParentDocID) == ""
				}
				graphPath := filepath.Join(dataDir, "workspaces", wsID, "graph.json")
				var graph model.GraphData
				if storage.ReadJSON(graphPath, &graph) == nil {
					graphModified := false
					var validNodes []model.GraphNode
					for _, n := range graph.Nodes {
						if isValidGraphDoc(n.ID) {
							if s, ok := meta.DocMeta[n.ID]; ok && n.FolderID != normalizeFolderID(s.FolderID) {
								n.FolderID = normalizeFolderID(s.FolderID)
								graphModified = true
							}
							validNodes = append(validNodes, n)
						} else {
							graphModified = true
						}
					}
					var validLinks []model.GraphLink
					for _, l := range graph.Links {
						if l.Source != l.Target && isValidGraphDoc(l.Source) && isValidGraphDoc(l.Target) {
							validLinks = append(validLinks, l)
						} else {
							graphModified = true
						}
					}
					if graph.Backlinks != nil {
						for k, list := range graph.Backlinks {
							if !isValidGraphDoc(k) {
								delete(graph.Backlinks, k)
								graphModified = true
								continue
							}
							var cleanList []string
							for _, src := range list {
								if src != k && isValidGraphDoc(src) {
									cleanList = append(cleanList, src)
								} else {
									graphModified = true
								}
							}
							graph.Backlinks[k] = cleanList
						}
					}
					if graphModified {
						graph.Nodes = validNodes
						graph.Links = validLinks
						_ = storage.WriteJSONAtomic(graphPath, graph)
					}
				}

				// 只由該工作區的 Owner 負責同步有變動或 R2 缺失的 meta.json 與 folder.json
				if isOwnerForR2 {
					metaKey := fmt.Sprintf("users/%s/workspaces/%s/meta.json", ownerKey, cleanWs)
					if metaChanged || !r2KeysLoaded || !existingR2Keys[metaKey] {
						emailCopy := email
						addR2Task(func() {
							// 執行上傳前以讀鎖重讀最新 meta.json，防止背景 goroutine 覆蓋剛發生的線上異動
							rUnlock := rLockWorkspace(dataDir, wsID)
							var latestMeta model.WorkspaceMeta
							readErr := storage.ReadJSON(metaPath, &latestMeta)
							rUnlock()
							if readErr == nil {
								logR2SyncErr("SyncWorkspaceMeta", wsID, "meta.json", r2Pub.SyncWorkspaceMeta(ctx, emailCopy, wsID, latestMeta))
							}
						})
					}
					for _, folder := range meta.Folders {
						folderKey := fmt.Sprintf("users/%s/workspaces/%s/folders/%s/folder.json", ownerKey, cleanWs, publish.SanitizeSlug(folder.ID))
						if !r2KeysLoaded || !existingR2Keys[folderKey] {
							folderIDCopy := folder.ID
							emailCopy := email
							wsIDCopy := wsID
							metaPathCopy := metaPath
							addR2Task(func() {
								rUnlock := rLockWorkspace(dataDir, wsIDCopy)
								var latestMeta model.WorkspaceMeta
								readErr := storage.ReadJSON(metaPathCopy, &latestMeta)
								rUnlock()
								if readErr != nil {
									return
								}
								for _, latestFolder := range latestMeta.Folders {
									if latestFolder.ID == folderIDCopy && latestFolder.DeletedAt == 0 {
										logR2SyncErr("SyncWorkspaceFolder", wsIDCopy, latestFolder.ID, r2Pub.SyncWorkspaceFolder(ctx, emailCopy, wsIDCopy, latestFolder.ID, latestFolder))
										return
									}
								}
							})
						}
					}
				}
			}(wsID, email, u)
		}
	}

	if len(orphanUserKeysToDelete) > 0 {
		_ = updateUsersLocked(dataDir, nil, func(latestUsers map[string]model.User) (bool, error) {
			changed := false
			for _, k := range orphanUserKeysToDelete {
				if u, exists := latestUsers[k]; exists && len(u.Workspaces) == 0 {
					delete(latestUsers, k)
					changed = true
				}
			}
			return changed, nil
		})
	}

	if r2Pub != nil {
		// 受限並發執行所有差異化 R2 同步任務（上限 8 個 worker）
		if len(r2Tasks) > 0 {
			workers := 8
			if len(r2Tasks) < workers {
				workers = len(r2Tasks)
			}
			taskCh := make(chan func(), len(r2Tasks))
			var wg sync.WaitGroup
			for i := 0; i < workers; i++ {
				wg.Add(1)
				go func() {
					defer wg.Done()
					for fn := range taskCh {
						fn()
					}
				}()
			}
			for _, fn := range r2Tasks {
				taskCh <- fn
			}
			close(taskCh)
			wg.Wait()
		}

		// 以最新磁碟快照序列化上傳 system/users.json，避免過期快照倒蓋併發異動
		if latestUsers, readErr := readUsersSnapshot(dataDir); readErr == nil && len(latestUsers) > 0 {
			enqueueUsersR2Sync(dataDir, r2Pub, cloneUsersMap(latestUsers))
		}
		logR2SyncErr(
			"CleanupUnauthorizedR2Objects",
			"",
			"users/",
			r2Pub.CleanupUnauthorizedR2ObjectsWithLock(ctx, dataDir, func(wsID string) func() {
				return lockWorkspace(dataDir, wsID)
			}),
		)
		log.Printf("[Nraft.do] 🔒 多信箱用戶 R2 專屬資料夾與權限隔離結構同步完成 (差異化任務: %d)", len(r2Tasks))
	}
}
