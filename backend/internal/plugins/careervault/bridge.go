package careervault

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"nraft.do/backend/internal/model"
)

const (
	// PluginID 為職涯資產庫原生插件的唯一識別碼
	PluginID = "career-asset-vault"

	// KeySourceBYOK 表示工作區或請求自備 AI API Key（免扣平台點數直通）
	KeySourceBYOK = "byok"
	// KeySourceManagedEnv 表示使用平台環境變數託管 AI API Key（走原子扣點與失敗退點）
	KeySourceManagedEnv = "managed_env"
	// KeySourceNone 表示無任何可用 AI 金鑰（降級為手動／離線模式）
	KeySourceNone = "none"

	// MaxExtractBatchSize 單次批次 AI 提煉最大區塊數
	MaxExtractBatchSize = 10
	// MaxImageBytes 單張內嵌圖片上限 2MB（避免 256MB 主機 Base64 OOM）
	MaxImageBytes = 2 * 1024 * 1024
	// MaxJobPageBytes 職缺網頁抓取位元組上限 512KB
	MaxJobPageBytes = 512 * 1024
	// DefaultMaxConcurrentOps 進程級 AI 提煉與外部職缺抓取預設最大併發數
	DefaultMaxConcurrentOps = 2
)

var (
	// ErrAIUnavailableManualOnly 表示無可用 BYOK 或託管環境變數金鑰
	ErrAIUnavailableManualOnly = errors.New("AI_UNAVAILABLE_MANUAL_ONLY")
	// ErrAIImageTooLarge 表示單張圖片超過 2MB 上限
	ErrAIImageTooLarge = errors.New("AI_IMAGE_TOO_LARGE")
	// ErrAIStructuredInvalidJSON 表示上游 AI 回傳內容非合法 JSON 結構
	ErrAIStructuredInvalidJSON = errors.New("AI_STRUCTURED_INVALID_JSON")
	// ErrInsufficientCredits 表示工作區託管 AI 點數餘額不足
	ErrInsufficientCredits = errors.New("INSUFFICIENT_CREDITS")
	// ErrTooManyConcurrentOps 表示進程級併發信號量已達上限
	ErrTooManyConcurrentOps = errors.New("TOO_MANY_CONCURRENT_OPS")
	// ErrFetchBlockedUsePaste 表示目標職缺網站反爬阻擋或 SPA 無正文，應引導使用者改貼純文字
	ErrFetchBlockedUsePaste = errors.New("FETCH_BLOCKED_USE_PASTE")
	// ErrHallucinatedOutput 表示 AI 編譯履歷全部項目均無法對應至允許的資產白名單
	ErrHallucinatedOutput = errors.New("HALLUCINATED_OUTPUT_REJECTED")
	// ErrNotFound 表示目標資源不存在
	ErrNotFound = errors.New("NOT_FOUND")
	// ErrForbidden 表示目前角色無權執行該操作
	ErrForbidden = errors.New("FORBIDDEN")
	// ErrInvalidInput 表示請求參數驗證失敗
	ErrInvalidInput = errors.New("INVALID_INPUT")
)

// StructuredAIRequest 定義插件向宿主請求結構化 JSON AI 輸出的無領域相依 DTO
type StructuredAIRequest struct {
	SystemPrompt string                 `json:"systemPrompt,omitempty"`
	UserPrompt   string                 `json:"userPrompt"`
	Images       []string               `json:"images,omitempty"`
	SchemaName   string                 `json:"schemaName,omitempty"`
	JSONSchema   map[string]interface{} `json:"jsonSchema,omitempty"`
	MaxTokens    int                    `json:"maxTokens,omitempty"`
	Temperature  *float64               `json:"temperature,omitempty"`
}

// StructuredAIResult 封裝宿主結構化 AI 呼叫回傳結果與計費來源
type StructuredAIResult struct {
	RawJSON     json.RawMessage `json:"rawJson"`
	KeySource   string          `json:"keySource"`
	Model       string          `json:"model"`
	UsageTokens int             `json:"usageTokens"`
}

// HostBridge 定義職涯資產庫插件與 Nraft.do 宿主之間的單向隔離橋接介面。
// 插件套件嚴禁反向引用宿主 HTTP 處理層，所有宿主能力一律透過此介面由 main.go 轉接注入。
type HostBridge interface {
	// ResolveWorkspaceID 從請求解析實際工作區 ID（處理 "default" / "ws-default" 映射）
	ResolveWorkspaceID(r *http.Request) string
	// IsPluginEnabled 查詢指定工作區是否已啟用指定插件
	IsPluginEnabled(wsID, pluginID string) bool
	// ResolveOwnerEmail 查詢工作區擁有者信箱（用於組裝 R2 隔離前綴）
	ResolveOwnerEmail(wsID string) string
	// ResolveWorkspaceRole 解析當前請求使用者於目標工作區的角色 ("owner" | "editor" | "viewer" | "")
	ResolveWorkspaceRole(r *http.Request, wsID string) string
	// ResolveAIKeySource 預先判定當前請求對指定工作區的 AI 金鑰來源 ("byok" | "managed_env" | "none")
	ResolveAIKeySource(r *http.Request, wsID string) string
	// HasWorkspaceBYOK 檢查指定工作區是否設定了 BYOK 自備金鑰
	HasWorkspaceBYOK(r *http.Request, wsID string) bool
	// ExecuteStructuredJSON 透過宿主共用 AI 層呼叫結構化 JSON 輸出（支援多模態圖片）
	ExecuteStructuredJSON(ctx context.Context, r *http.Request, wsID string, req StructuredAIRequest) (*StructuredAIResult, error)
	// FetchSafePublicPage 複用宿主 SSRF 防護抓取公開網頁
	FetchSafePublicPage(ctx context.Context, rawURL string, maxBytes int64) (body []byte, finalURL string, statusCode int, err error)
	// ReadDocSnapshot 唯讀取得指定工作區文件快照
	ReadDocSnapshot(wsID, docID string) (*model.Document, error)
	// ListWorkspaceDocIDs 列出指定工作區下所有文件 ID
	ListWorkspaceDocIDs(wsID string) ([]string, error)
	// ReadWorkspaceAttachment 安全讀取工作區附件位元組（超出 maxBytes 回傳 ErrAIImageTooLarge）
	ReadWorkspaceAttachment(ctx context.Context, wsID, attachmentRef string, maxBytes int64) (data []byte, contentType string, err error)
	// EnqueueR2Upload 透過宿主背景 Write-Behind 佇列排程 R2 上傳任務（相同 jobKey 自動去重合併）
	EnqueueR2Upload(jobKey string, fn func(ctx context.Context) error)
	// PutR2Raw 將原始位元組上傳至 Cloudflare R2 指定鍵值
	PutR2Raw(ctx context.Context, key, contentType string, data []byte) error
	// DownloadR2Raw 自 Cloudflare R2 下載指定鍵值的原始位元組（冷啟動回源使用）
	DownloadR2Raw(ctx context.Context, key string) ([]byte, error)
}
