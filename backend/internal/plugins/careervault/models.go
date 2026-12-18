package careervault

// SourceMark 代表日常筆記中帶有 pluginMarks["career-asset-vault"] 標記的區塊索引項目
type SourceMark struct {
	DocID             string   `json:"docId"`
	BlockID           string   `json:"blockId"`
	DocTitle          string   `json:"docTitle"`
	BlockType         string   `json:"blockType"`
	ContentText       string   `json:"contentText"`
	ImageRefs         []string `json:"imageRefs"`
	SourceHash        string   `json:"sourceHash"`
	MarkedAt          int64    `json:"markedAt"`
	LastExtractedHash string   `json:"lastExtractedHash"`
	NeedsExtraction   bool     `json:"needsExtraction"`
	Status            string   `json:"status"` // "active" | "removed"
}

// SourceMarkRef 定位單一標記區塊的參考鍵
type SourceMarkRef struct {
	DocID   string `json:"docId"`
	BlockID string `json:"blockId"`
}

// STARPayload 結構化 STAR 行為描述（Situation / Task / Action / Result）
type STARPayload struct {
	Situation string `json:"situation"`
	Task      string `json:"task"`
	Action    string `json:"action"`
	Result    string `json:"result"`
}

// AssetEvidence 單向筆記區塊溯源證據（用於 L2_logged 可信等級與一鍵跳回原筆記區塊）
type AssetEvidence struct {
	DocID         string `json:"docId"`
	BlockID       string `json:"blockId"`
	ContentSha256 string `json:"contentSha256"`
	CapturedAt    int64  `json:"capturedAt"`
}

// CareerAssetDraft 職涯資產草稿與編輯載荷
type CareerAssetDraft struct {
	Category    string      `json:"category"` // "experience" | "project" | "skill" | "cert"
	Org         string      `json:"org"`
	Role        string      `json:"role"`
	Title       string      `json:"title"`
	StartISO    string      `json:"startIso"`
	EndISO      string      `json:"endIso"`
	Star        STARPayload `json:"star"`
	Metrics     []string    `json:"metrics"`
	Skills      []string    `json:"skills"`
	PrivacyTier string      `json:"privacyTier"` // "private_only" | "anonymized" | "public_ready"
}

// CareerAsset 職涯資產本體（Single Source of Truth）
type CareerAsset struct {
	ID          string         `json:"id"`
	Category    string         `json:"category"`
	Org         string         `json:"org"`
	Role        string         `json:"role"`
	Title       string         `json:"title"`
	StartISO    string         `json:"startIso"`
	EndISO      string         `json:"endIso"`
	Star        STARPayload    `json:"star"`
	Metrics     []string       `json:"metrics"`
	Skills      []string       `json:"skills"`
	PrivacyTier string         `json:"privacyTier"`
	TrustTier   string         `json:"trustTier"` // "L1_self" | "L2_logged" | "L3_public" | "L4_attested"
	Evidence    *AssetEvidence `json:"evidence,omitempty"`
	Version     int            `json:"version"`
	CreatedAt   int64          `json:"createdAt"`
	UpdatedAt   int64          `json:"updatedAt"`
	DeletedAt   int64          `json:"-"`
}

// AssetCandidate AI 提名待人類拍板的候選草稿
type AssetCandidate struct {
	ID               string           `json:"id"`
	SourceDocID      string           `json:"sourceDocId"`
	SourceBlockID    string           `json:"sourceBlockId"`
	SourceHash       string           `json:"sourceHash"`
	DraftAsset       CareerAssetDraft `json:"draftAsset"`
	FollowUpQuestion string           `json:"followUpQuestion"`
	Status           string           `json:"status"` // "pending" | "approved" | "ignored"
	CreatedAt        int64            `json:"createdAt"`
	UpdatedAt        int64            `json:"updatedAt"`
}

// AssetRevision Append-only 不可變資產版本快照
type AssetRevision struct {
	RevisionID   string      `json:"revisionId"`
	AssetID      string      `json:"assetId"`
	Version      int         `json:"version"`
	Snapshot     CareerAsset `json:"snapshot"`
	ChangeReason string      `json:"changeReason"`
	CreatedAt    int64       `json:"createdAt"`
}

// JDRequirements 結構化職缺需求分析結果
type JDRequirements struct {
	Title            string   `json:"title"`
	Company          string   `json:"company,omitempty"`
	MustHaveSkills   []string `json:"mustHaveSkills"`
	NiceToHaveSkills []string `json:"niceToHaveSkills"`
	Keywords         []string `json:"keywords"`
	Responsibilities []string `json:"responsibilities"`
	Summary          string   `json:"summary"`
}

// CompiledResumeItem 強制綁定真實資產 ID 的單條履歷編譯項目（防幻覺基石）
type CompiledResumeItem struct {
	ID            string   `json:"id"`
	SourceAssetID string   `json:"sourceAssetId"`
	Section       string   `json:"section"` // "summary" | "experience" | "project" | "skill" | "cert"
	Heading       string   `json:"heading"`
	Subheading    string   `json:"subheading,omitempty"`
	Period        string   `json:"period,omitempty"`
	Bullets       []string `json:"bullets"`
	Metrics       []string `json:"metrics,omitempty"`
	Skills        []string `json:"skills,omitempty"`
}

// ResumeTemplate 常駐角色模板或職缺客製履歷快照
type ResumeTemplate struct {
	ID             string               `json:"id"`
	Name           string               `json:"name"`
	Kind           string               `json:"kind"`           // "role_preset" | "jd_snapshot"
	TargetPlatform string               `json:"targetPlatform"` // "ats_pdf" | "104" | "1111" | "cake" | "en_cv"
	LayoutVariant  string               `json:"layoutVariant"`  // "104_ats" | "cake_dense" | "en_cv"
	JDURL          string               `json:"jdUrl"`
	JDRawText      string               `json:"jdRawText"`
	JDRequirements *JDRequirements      `json:"jdRequirements,omitempty"`
	SelectedItems  []CompiledResumeItem `json:"selectedItems"`
	CreatedAt      int64                `json:"createdAt"`
	UpdatedAt      int64                `json:"updatedAt"`
}

// EntitlementRecord 對應 vault.sqlite 中 plugin_entitlement 表的持久化授權與點數記錄
type EntitlementRecord struct {
	WorkspaceID        string `json:"workspaceId"`
	PlanTier           string `json:"planTier"` // "none" | "trial" | "pro_managed" | "byok_license"
	ManagedCreditsLeft int    `json:"managedCreditsLeft"`
	CreditsUsedTotal   int    `json:"creditsUsedTotal"`
	LastScanCursorMs   int64  `json:"lastScanCursorMs"`
	UpdatedAt          int64  `json:"updatedAt"`
}

// AssetQueryFilter 定義資產列表查詢與篩選條件
type AssetQueryFilter struct {
	Query       string
	Category    string
	Skill       string
	PrivacyTier string
	ExcludePriv bool // viewer 角色或履歷編譯強制排除 private_only
}

// ExtractCandidatesRequest POST /candidates/extract 請求體
type ExtractCandidatesRequest struct {
	Items []SourceMarkRef `json:"items"`
}

// ExtractCandidatesResponse POST /candidates/extract 回應資料
type ExtractCandidatesResponse struct {
	Candidates         []AssetCandidate `json:"candidates"`
	BillingMode        string           `json:"billingMode"` // "byok" | "managed_env" | "manual"
	CreditsCharged     int              `json:"creditsCharged"`
	CreditsDeducted    int              `json:"creditsDeducted"`
	ManagedCreditsLeft int              `json:"managedCreditsLeft"`
	SkippedCount       int              `json:"skippedCount,omitempty"`
	Warnings           []string         `json:"warnings,omitempty"`
}

// ApproveCandidateRequest POST /candidates/{id}/approve 請求體
type ApproveCandidateRequest struct {
	Asset          CareerAssetDraft `json:"asset"`
	FollowUpAnswer string           `json:"followUpAnswer,omitempty"`
	PrivacyTier    string           `json:"privacyTier"`
}

// UpdateAssetRequest PUT /assets/{id} 請求體
type UpdateAssetRequest struct {
	Category     string      `json:"category"`
	Org          string      `json:"org"`
	Role         string      `json:"role"`
	Title        string      `json:"title"`
	StartISO     string      `json:"startIso"`
	EndISO       string      `json:"endIso"`
	Star         STARPayload `json:"star"`
	Metrics      []string    `json:"metrics"`
	Skills       []string    `json:"skills"`
	PrivacyTier  string      `json:"privacyTier"`
	ChangeReason string      `json:"changeReason,omitempty"`
}

// ToDraft 將更新請求轉換為 CareerAssetDraft
func (u UpdateAssetRequest) ToDraft() CareerAssetDraft {
	return CareerAssetDraft{
		Category:    u.Category,
		Org:         u.Org,
		Role:        u.Role,
		Title:       u.Title,
		StartISO:    u.StartISO,
		EndISO:      u.EndISO,
		Star:        u.Star,
		Metrics:     u.Metrics,
		Skills:      u.Skills,
		PrivacyTier: u.PrivacyTier,
	}
}

// RollbackRevisionRequest POST /assets/{id}/rollback 請求體
type RollbackRevisionRequest struct {
	RevisionID string `json:"revisionId"`
}

// ParseJDRequest POST /jd/parse 請求體
type ParseJDRequest struct {
	URL     string `json:"url,omitempty"`
	RawText string `json:"rawText,omitempty"`
}

// ParseJDResponse POST /jd/parse 回應資料
type ParseJDResponse struct {
	JDURL              string         `json:"jdUrl"`
	RawText            string         `json:"rawText"`
	JDRawText          string         `json:"jdRawText"`
	Requirements       JDRequirements `json:"requirements"`
	BillingMode        string         `json:"billingMode"`
	ManagedCreditsLeft int            `json:"managedCreditsLeft"`
	Source             string         `json:"source,omitempty"`
}

// CompileTemplateRequest POST /templates/compile 請求體
type CompileTemplateRequest struct {
	Name           string          `json:"name,omitempty"`
	Kind           string          `json:"kind,omitempty"`
	TargetPlatform string          `json:"targetPlatform,omitempty"`
	LayoutVariant  string          `json:"layoutVariant,omitempty"`
	JDURL          string          `json:"jdUrl,omitempty"`
	JDRawText      string          `json:"jdRawText,omitempty"`
	JDRequirements *JDRequirements `json:"jdRequirements,omitempty"`
	TargetRole     string          `json:"targetRole,omitempty"`
	RoleFocus      string          `json:"roleFocus,omitempty"`
	AssetIDs       []string        `json:"assetIds,omitempty"`
	SaveTemplate   *bool           `json:"saveTemplate,omitempty"`
}

// CompileTemplateResponse POST /templates/compile 回應資料
type CompileTemplateResponse struct {
	Template                  ResumeTemplate `json:"template"`
	BillingMode               string         `json:"billingMode"`
	ManagedCreditsLeft        int            `json:"managedCreditsLeft"`
	RejectedHallucinatedCount int            `json:"rejectedHallucinatedCount"`
}

// ResumeTemplateRequest POST /templates 與 PUT /templates/{id} 請求體
type ResumeTemplateRequest struct {
	Name           string               `json:"name"`
	Kind           string               `json:"kind"`
	TargetPlatform string               `json:"targetPlatform"`
	LayoutVariant  string               `json:"layoutVariant"`
	JDURL          string               `json:"jdUrl"`
	JDRawText      string               `json:"jdRawText"`
	JDRequirements *JDRequirements      `json:"jdRequirements,omitempty"`
	SelectedItems  []CompiledResumeItem `json:"selectedItems"`
}

// VerifiableAssetClaim 預留 W3C VC 2.0 / LER 單一職涯資產聲明結構
type VerifiableAssetClaim struct {
	ClaimID       string         `json:"claimId"`
	SourceAssetID string         `json:"sourceAssetId"`
	ItemIDs       []string       `json:"itemIds"`
	Category      string         `json:"category"`
	Title         string         `json:"title"`
	TrustTier     string         `json:"trustTier"`
	PrivacyTier   string         `json:"privacyTier"`
	AssetVersion  int            `json:"assetVersion,omitempty"`
	Evidence      *AssetEvidence `json:"evidence"`
}

// VerifiableCredentialSubject W3C VC 2.0 credentialSubject 預留結構
type VerifiableCredentialSubject struct {
	ID     string                 `json:"id"`
	Name   string                 `json:"name,omitempty"`
	Claims []VerifiableAssetClaim `json:"claims"`
}

// NraftVerifiableClaimsPayload 預留 W3C VC 2.0 / Learning and Employment Record (LER) 頂層載荷
type NraftVerifiableClaimsPayload struct {
	Context           []string                    `json:"@context"`
	Type              []string                    `json:"type"`
	Issuer            string                      `json:"issuer"`
	ValidFrom         string                      `json:"validFrom"`
	CredentialSubject VerifiableCredentialSubject `json:"credentialSubject"`
}

// JSONResumeExport 符合 JSON Resume 規範並內嵌 x-nraft-verifiable-claims 的匯出結構
type JSONResumeExport struct {
	Schema           string                       `json:"$schema"`
	Basics           map[string]interface{}       `json:"basics"`
	Work             []map[string]interface{}     `json:"work"`
	Projects         []map[string]interface{}     `json:"projects"`
	Skills           []map[string]interface{}     `json:"skills"`
	Certificates     []map[string]interface{}     `json:"certificates"`
	Meta             map[string]interface{}       `json:"meta"`
	VerifiableClaims NraftVerifiableClaimsPayload `json:"x-nraft-verifiable-claims"`
}
