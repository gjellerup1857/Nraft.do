package model

import "github.com/golang-jwt/jwt/v5"

// Block 定義區塊式富文本中的單一區塊
// 支援標題 (heading)、段落 (paragraph)、清單 (list)、待辦 (todo)、
// 程式碼 (code)、圖片 (image)、引用 (quote)、分割線 (divider)
type Block struct {
	ID      string                 `json:"id"`
	Type    string                 `json:"type"`
	Content string                 `json:"content"`
	Meta    map[string]interface{} `json:"meta,omitempty"`
}

// DocCollaborator 單篇文件協作者權限設定
type DocCollaborator struct {
	Email string `json:"email"`
	Role  string `json:"role"` // "editor" | "viewer"
	Name  string `json:"name,omitempty"`
}

// PageStyleConfig 定義文檔排版樣式（寬度、字型、主題）
type PageStyleConfig struct {
	FullWidth  bool   `json:"fullWidth,omitempty"`
	FontFamily string `json:"fontFamily,omitempty"`
	Theme      string `json:"theme,omitempty"`
}

// Document 定義單一完整文件
type Document struct {
	ID                string            `json:"id"`
	WorkspaceID       string            `json:"workspaceId"`
	FolderID          string            `json:"folderId"`
	Title             string            `json:"title"`
	OwnerEmail        string            `json:"ownerEmail,omitempty"`
	Collaborators     []DocCollaborator `json:"collaborators,omitempty"`
	CollaborationMode string            `json:"collaborationMode,omitempty"` // "collaborators_edit" | "link_edit" | "link_view"
	CreatedAt         int64             `json:"createdAt"`
	UpdatedAt         int64             `json:"updatedAt"`
	IsPublic          bool              `json:"isPublic"`
	PublicSlug        string            `json:"publicSlug,omitempty"`
	PublicURL         string            `json:"publicUrl,omitempty"`
	Blocks            []Block           `json:"blocks"`
	OutgoingLinks     []string          `json:"outgoingLinks"` // 該文件引用的目標文件 ID 清單
	Tags              []string          `json:"tags,omitempty"`
	CoverImage        string            `json:"coverImage,omitempty"`
	CoverURL          string            `json:"coverUrl,omitempty"`
	Icon              string            `json:"icon,omitempty"`
	PageStyle         PageStyleConfig   `json:"pageStyle,omitempty"`
	DocBg             string            `json:"docBg,omitempty"`
	DocCardBg         string            `json:"docCardBg,omitempty"`
	DocTextColor      string            `json:"docTextColor,omitempty"`
	DocFont           string            `json:"docFont,omitempty"`
	DividerStyle      string            `json:"dividerStyle,omitempty"`
	ThemePreset       string            `json:"themePreset,omitempty"`
	FullWidth         bool              `json:"fullWidth,omitempty"`
	Order             float64           `json:"order,omitempty"`
	DeletedAt         int64             `json:"deletedAt,omitempty"`
	IsTask            bool              `json:"isTask,omitempty"`
	TaskChecked       bool              `json:"taskChecked,omitempty"`
	TaskCanceled      bool              `json:"taskCanceled,omitempty"`
	TaskCategory      string            `json:"taskCategory,omitempty"`
	TaskSchedule      string            `json:"taskSchedule,omitempty"`
	TaskDueDate       string            `json:"taskDueDate,omitempty"`
	TaskReminder      string            `json:"taskReminder,omitempty"`
	TaskFlag          bool              `json:"taskFlag,omitempty"`
	ParentDocID       string            `json:"parentDocId,omitempty"`
	IsSubDoc          bool              `json:"isSubDoc,omitempty"`
	Revision          int64             `json:"revision,omitempty"`
	DailyDate         string            `json:"dailyDate,omitempty"`
	SourceDocID       string            `json:"sourceDocId,omitempty"`
	SourceBlockID     string            `json:"sourceBlockId,omitempty"`
	TaskStatus        string            `json:"taskStatus,omitempty"`
	TaskScheduledISO  string            `json:"taskScheduledIso,omitempty"`
	TaskDueISO        string            `json:"taskDueIso,omitempty"`
	TaskReminderAt    int64             `json:"taskReminderAt,omitempty"`
}

// DocSummary 輕量元資料摘要，用於目錄樹與列表
type DocSummary struct {
	ID                string            `json:"id"`
	FolderID          string            `json:"folderId"`
	Title             string            `json:"title"`
	OwnerEmail        string            `json:"ownerEmail,omitempty"`
	Collaborators     []DocCollaborator `json:"collaborators,omitempty"`
	CollaborationMode string            `json:"collaborationMode,omitempty"`
	CreatedAt         int64             `json:"createdAt"`
	UpdatedAt         int64             `json:"updatedAt"`
	IsPublic          bool              `json:"isPublic"`
	PublicSlug        string            `json:"publicSlug,omitempty"`
	PublicURL         string            `json:"publicUrl,omitempty"`
	Excerpt           string            `json:"excerpt,omitempty"`
	Tags              []string          `json:"tags,omitempty"`
	CoverImage        string            `json:"coverImage,omitempty"`
	CoverURL          string            `json:"coverUrl,omitempty"`
	Icon              string            `json:"icon,omitempty"`
	PageStyle         PageStyleConfig   `json:"pageStyle,omitempty"`
	DocBg             string            `json:"docBg,omitempty"`
	DocCardBg         string            `json:"docCardBg,omitempty"`
	DocTextColor      string            `json:"docTextColor,omitempty"`
	DocFont           string            `json:"docFont,omitempty"`
	DividerStyle      string            `json:"dividerStyle,omitempty"`
	ThemePreset       string            `json:"themePreset,omitempty"`
	FullWidth         bool              `json:"fullWidth,omitempty"`
	Order             float64           `json:"order,omitempty"`
	DeletedAt         int64             `json:"deletedAt,omitempty"`
	IsTask            bool              `json:"isTask,omitempty"`
	TaskChecked       bool              `json:"taskChecked,omitempty"`
	TaskCanceled      bool              `json:"taskCanceled,omitempty"`
	TaskCategory      string            `json:"taskCategory,omitempty"`
	TaskSchedule      string            `json:"taskSchedule,omitempty"`
	TaskDueDate       string            `json:"taskDueDate,omitempty"`
	TaskReminder      string            `json:"taskReminder,omitempty"`
	TaskFlag          bool              `json:"taskFlag,omitempty"`
	ParentDocID       string            `json:"parentDocId,omitempty"`
	IsSubDoc          bool              `json:"isSubDoc,omitempty"`
	Revision          int64             `json:"revision,omitempty"`
	DailyDate         string            `json:"dailyDate,omitempty"`
	TaskStatus        string            `json:"taskStatus,omitempty"`
	TaskScheduledISO  string            `json:"taskScheduledIso,omitempty"`
	TaskDueISO        string            `json:"taskDueIso,omitempty"`
}

// UnifiedTaskItem 全域統一任務項目（涵蓋獨立任務文件與筆記內嵌 todo 區塊）
type UnifiedTaskItem struct {
	TaskKey      string `json:"taskKey"`
	DocID        string `json:"docId"`
	BlockID      string `json:"blockId"`
	IsStandalone bool   `json:"isStandalone"`
	DocTitle     string `json:"docTitle"`
	Content      string `json:"content"`
	Status       string `json:"status"`
	ScheduledISO string `json:"scheduledIso"`
	DueISO       string `json:"dueIso"`
	ReminderAt   int64  `json:"reminderAt"`
	Flag         bool   `json:"flag"`
	Category     string `json:"category"`
	SourceDocID  string `json:"sourceDocId"`
	OwnerEmail   string `json:"ownerEmail"`
	UpdatedAt    int64  `json:"updatedAt"`
}

// UnifiedTaskCounts 任務視圖計數統計（計入未完成活躍任務）
type UnifiedTaskCounts struct {
	Inbox    int `json:"inbox"`
	Today    int `json:"today"`
	Upcoming int `json:"upcoming"`
	Overdue  int `json:"overdue"`
	All      int `json:"all"`
}

// NotificationItem 工作區站內通知項目（到期提醒、評論、評論提及、文件分享）
type NotificationItem struct {
	ID        string                 `json:"id"`
	UserEmail string                 `json:"userEmail"`
	Kind      string                 `json:"kind"`
	DocID     string                 `json:"docId,omitempty"`
	BlockID   string                 `json:"blockId,omitempty"`
	Actor     string                 `json:"actor,omitempty"`
	Payload   map[string]interface{} `json:"payload"`
	ReadAt    int64                  `json:"readAt"`
	CreatedAt int64                  `json:"createdAt"`
}

// ReminderItem 通知中心「提醒事項」項目（涵蓋獨立建立的自訂提醒、任務提醒與連結/區塊提醒）
type ReminderItem struct {
	ID         string `json:"id"`
	Source     string `json:"source"`               // "custom" | "task" | "block"
	Title      string `json:"title"`
	Preset     string `json:"preset,omitempty"`     // "later" | "today_later" | "tomorrow_morning" | "next_week" | "custom"
	ReminderAt int64  `json:"reminderAt"`           // 到期提醒時間戳 (ms)
	RemindedAt int64  `json:"remindedAt,omitempty"` // 已觸發站內通知時間戳 (ms)
	ResolvedAt int64  `json:"resolvedAt"`           // > 0 表示已解決（顯示於「已解決的提醒」）
	DocID      string `json:"docId,omitempty"`
	BlockID    string `json:"blockId,omitempty"`
	DocTitle   string `json:"docTitle,omitempty"`
	OwnerEmail string `json:"ownerEmail,omitempty"`
	CreatedAt  int64  `json:"createdAt"`
	UpdatedAt  int64  `json:"updatedAt"`
}

// Folder 資料夾結構
type Folder struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	ParentID  string  `json:"parentId,omitempty"`
	Icon      string  `json:"icon,omitempty"`
	Color     string  `json:"color,omitempty"`
	Order     float64 `json:"order,omitempty"`
	DeletedAt int64   `json:"deletedAt,omitempty"`
}

// WorkspaceMember 工作區成員
type WorkspaceMember struct {
	Email   string `json:"email"`
	Name    string `json:"name,omitempty"`
	Role    string `json:"role"` // "owner", "editor", "viewer"
	AddedAt int64  `json:"addedAt"`
}

// WorkspaceItem 工作區列表摘要項目
type WorkspaceItem struct {
	ID          string            `json:"id"`
	Name        string            `json:"name"`
	Type        string            `json:"type"` // "personal" | "team"
	OwnerEmail  string            `json:"ownerEmail,omitempty"`
	Role        string            `json:"role"` // 當前使用者的角色
	IsDefault   bool              `json:"isDefault"`
	MemberCount int               `json:"memberCount"`
	Members     []WorkspaceMember `json:"members,omitempty"`
}

// WorkspaceMeta 工作區全域元資料
type WorkspaceMeta struct {
	WorkspaceID         string                `json:"workspaceId"`
	Name                string                `json:"name"`
	Type                string                `json:"type,omitempty"` // "personal" | "team"
	OwnerEmail          string                `json:"ownerEmail,omitempty"`
	Members             []WorkspaceMember     `json:"members,omitempty"`
	Folders             []Folder              `json:"folders"`
	DocMeta             map[string]DocSummary `json:"docMeta"`
	Settings            WorkspaceSettings     `json:"settings"`
	UpdatedAt           int64                 `json:"updatedAt,omitempty"`
	ActiveInviteTokens  map[string]string     `json:"activeInviteTokens,omitempty"`  // inviteTokenID(jti) -> normalized email
	RevokedInviteTokens map[string]int64      `json:"revokedInviteTokens,omitempty"` // inviteTokenID(jti) -> revokedAtMs
	MemberRevokedAfter  map[string]int64      `json:"memberRevokedAfter,omitempty"`  // normalized email -> removedAtMs
}

// InstalledPluginState 記錄工作區內單一插件的安裝、啟用狀態與自訂參數
type InstalledPluginState struct {
	PluginID    string                 `json:"pluginId"`
	Enabled     bool                   `json:"enabled"`
	Config      map[string]interface{} `json:"config,omitempty"`
	InstalledAt int64                  `json:"installedAt"`
	UpdatedAt   int64                  `json:"updatedAt,omitempty"`
}

// CustomPluginBlockTemplate 定義自訂插件插入的單一區塊模板
type CustomPluginBlockTemplate struct {
	Type    string                 `json:"type"`
	Content string                 `json:"content"`
	Meta    map[string]interface{} `json:"meta,omitempty"`
}

// CustomPluginManifest 定義使用者自建或匯入的宣告式插件
type CustomPluginManifest struct {
	ID             string                      `json:"id"`
	Name           string                      `json:"name"`
	Version        string                      `json:"version"`
	Author         string                      `json:"author,omitempty"`
	Category       string                      `json:"category"` // "editor" | "ai" | "export" | "templates"
	Icon           string                      `json:"icon,omitempty"`
	Description    string                      `json:"description"`
	SlashCommand   string                      `json:"slashCommand,omitempty"`   // 例如 "weekly-report"
	SlashTitle     string                      `json:"slashTitle,omitempty"`     // 例如 "插入部門週報"
	TemplateBlocks []CustomPluginBlockTemplate `json:"templateBlocks,omitempty"` // 斜線指令展開的區塊列表
	AISkillLabel   string                      `json:"aiSkillLabel,omitempty"`   // AI 助理快捷按鈕名稱
	AISkillPrompt  string                      `json:"aiSkillPrompt,omitempty"`  // AI 助理執行 Prompt
	WebhookURL     string                      `json:"webhookUrl,omitempty"`     // 外部 Webhook URL
	WebhookSecret  string                      `json:"webhookSecret,omitempty"`  // 選填 X-Nraft-Webhook-Secret / Bearer
	CreatedAt      int64                       `json:"createdAt"`
}

// WorkspaceSettings 工作區自訂設定 (支援 BYOK AI Key、OpenRouter 與模型參數配置、Cloudflare Pages 發布、插件市場狀態)
type WorkspaceSettings struct {
	AIProvider        string                          `json:"aiProvider,omitempty"`
	AIBaseURL         string                          `json:"aiBaseUrl,omitempty"`
	AIKey             string                          `json:"aiKey,omitempty"`
	AIModel           string                          `json:"aiModel,omitempty"`
	AITemperature     *float64                        `json:"aiTemperature,omitempty"`
	AIMaxTokens       *int                            `json:"aiMaxTokens,omitempty"`
	AITopP            *float64                        `json:"aiTopP,omitempty"`
	AIReasoningEffort string                          `json:"aiReasoningEffort,omitempty"`
	AISystemPrompt    string                          `json:"aiSystemPrompt,omitempty"`
	CFAccountID       string                          `json:"cfAccountId,omitempty"`
	CFAPIToken        string                          `json:"cfApiToken,omitempty"`
	CFProjectName     string                          `json:"cfProjectName,omitempty"`
	InstalledPlugins  map[string]InstalledPluginState `json:"installedPlugins,omitempty"`
	CustomPlugins     []CustomPluginManifest          `json:"customPlugins,omitempty"`
}

// GraphNode 知識圖譜節點
type GraphNode struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	FolderID string `json:"folderId"`
	Excerpt  string `json:"excerpt,omitempty"`
}

// GraphLink 知識圖譜有向邊
type GraphLink struct {
	Source string `json:"source"`
	Target string `json:"target"`
	Label  string `json:"label,omitempty"`
}

// GraphData 包含全域圖譜拓撲與反向連結索引
type GraphData struct {
	Nodes     []GraphNode         `json:"nodes"`
	Links     []GraphLink         `json:"links"`
	Backlinks map[string][]string `json:"backlinks"` // docID -> []sourceDocIDs
}

// PluginEntitlementStatus 描述單一插件在指定工作區的授權狀態、託管點數餘額與啟用資格
type PluginEntitlementStatus struct {
	PluginID           string `json:"pluginId"`
	WorkspaceID        string `json:"workspaceId"`
	PlanTier           string `json:"planTier"`           // "none" | "trial" | "pro_managed" | "byok_license"
	ManagedCreditsLeft int    `json:"managedCreditsLeft"`
	CreditsUsedTotal   int    `json:"creditsUsedTotal"`
	TrialClaimedByUser bool   `json:"trialClaimedByUser"`
	HasBYOK            bool   `json:"hasByok"`
	CanActivate        bool   `json:"canActivate"`
	ReasonCode         string `json:"reasonCode,omitempty"`
}

// User 帳號資料模型（含本地 users.json 持久化用 PasswordHash）
type User struct {
	ID                  string           `json:"id"`
	Email               string           `json:"email"`
	PasswordHash        string           `json:"passwordHash"`
	Workspaces          []string         `json:"workspaces"`
	DefaultWorkspaceID  string           `json:"defaultWorkspaceId,omitempty"`
	CreatedAt           int64            `json:"createdAt"`
	Provider            string           `json:"provider,omitempty"`
	DisplayName         string           `json:"displayName,omitempty"`
	AvatarURL           string           `json:"avatarUrl,omitempty"`
	TokenVersion        int64            `json:"tokenVersion,omitempty"`
	ClaimedPluginTrials map[string]int64 `json:"claimedPluginTrials,omitempty"`
}

// PublicUser 對外 API 回應專用的使用者 DTO，嚴格剝除 PasswordHash
type PublicUser struct {
	ID                  string           `json:"id"`
	Email               string           `json:"email"`
	Workspaces          []string         `json:"workspaces"`
	DefaultWorkspaceID  string           `json:"defaultWorkspaceId,omitempty"`
	CreatedAt           int64            `json:"createdAt"`
	Provider            string           `json:"provider,omitempty"`
	DisplayName         string           `json:"displayName,omitempty"`
	AvatarURL           string           `json:"avatarUrl,omitempty"`
	ClaimedPluginTrials map[string]int64 `json:"claimedPluginTrials,omitempty"`
}

// ToPublic 將 User 轉換為不含密碼雜湊的對外安全 DTO
func (u User) ToPublic() PublicUser {
	var wsCopy []string
	if u.Workspaces != nil {
		wsCopy = append([]string(nil), u.Workspaces...)
	}
	var trialsCopy map[string]int64
	if len(u.ClaimedPluginTrials) > 0 {
		trialsCopy = make(map[string]int64, len(u.ClaimedPluginTrials))
		for k, v := range u.ClaimedPluginTrials {
			trialsCopy[k] = v
		}
	}
	return PublicUser{
		ID:                  u.ID,
		Email:               u.Email,
		Workspaces:          wsCopy,
		DefaultWorkspaceID:  u.DefaultWorkspaceID,
		CreatedAt:           u.CreatedAt,
		Provider:            u.Provider,
		DisplayName:         u.DisplayName,
		AvatarURL:           u.AvatarURL,
		ClaimedPluginTrials: trialsCopy,
	}
}

// AuthClaims JWT 載荷
type AuthClaims struct {
	UserID       string `json:"userId"`
	WorkspaceID  string `json:"workspaceId"`
	TokenVersion int64  `json:"tv,omitempty"`
	jwt.RegisteredClaims
}

// AIChatImage AI 對話訊息附帶的圖片資產
type AIChatImage struct {
	ID       string `json:"id,omitempty"`
	Name     string `json:"name,omitempty"`
	MimeType string `json:"mimeType,omitempty"`
	DataURL  string `json:"dataUrl"`
}

// AIChatMessage 單則 AI 助理對話訊息
type AIChatMessage struct {
	ID               string        `json:"id"`
	Role             string        `json:"role"` // "user" | "ai"
	Content          string        `json:"content"`
	Images           []AIChatImage `json:"images,omitempty"`
	Action           string        `json:"action,omitempty"`
	PromptUsed       string        `json:"promptUsed,omitempty"`
	IsError          bool          `json:"isError,omitempty"`
	IsWelcome        bool          `json:"isWelcome,omitempty"`
	ShowQuickActions bool          `json:"showQuickActions,omitempty"`
	Timestamp        string        `json:"timestamp"`
}

// AIConversation AI 助理歷史對話紀錄（預設 14 天未開啟自動清理）
type AIConversation struct {
	ID           string          `json:"id"`
	WorkspaceID  string          `json:"workspaceId"`
	Title        string          `json:"title"`
	Model        string          `json:"model,omitempty"`
	Messages     []AIChatMessage `json:"messages"`
	CreatedAt    int64           `json:"createdAt"`
	UpdatedAt    int64           `json:"updatedAt"`
	LastOpenedAt int64           `json:"lastOpenedAt"`
}

// AIConversationStore 單一使用者在工作區內的 AI 對話紀錄集合
type AIConversationStore struct {
	Conversations []AIConversation `json:"conversations"`
}
