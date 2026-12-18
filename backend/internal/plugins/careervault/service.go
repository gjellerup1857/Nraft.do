package careervault

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"log"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"nraft.do/backend/internal/model"
)

var (
	reAttachmentRef = regexp.MustCompile(`att-[0-9a-fA-F]{8,64}`)
	reDataImageURL  = regexp.MustCompile(`data:image/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+`)
	reJSONLDScript  = regexp.MustCompile(`(?is)<script[^>]*type\s*=\s*["']application/ld\+json[^"']*["'][^>]*>(.*?)</script>`)
	reStripBlocks   = regexp.MustCompile(`(?is)<(?:script|style|noscript|svg|iframe)[^>]*>.*?</(?:script|style|noscript|svg|iframe)>`)
	reHTMLComment   = regexp.MustCompile(`(?is)<!--.*?-->`)
	reBlockEndTags  = regexp.MustCompile(`(?is)</?(?:p|div|li|br|tr|h[1-6]|section|article|header|footer|ul|ol)[^>]*>`)
	reAnyHTMLTag    = regexp.MustCompile(`(?is)<[^>]+>`)
	reMultiSpaces   = regexp.MustCompile(`[ \t\f\v]+`)
	reMultiNewlines = regexp.MustCompile(`\n{3,}`)
)

// ServiceOptions 設定職涯資產庫服務的可選參數（如併發上限）
type ServiceOptions struct {
	MaxConcurrentOps int
}

// Service 封裝職涯資產庫全部核心商業邏輯、雙軌計費、反爬解析與零幻覺編譯
type Service struct {
	dataDir  string
	registry *StoreRegistry
	bridge   HostBridge
	opSem    chan struct{}
}

// NewService 建立職涯資產庫核心服務實例
func NewService(dataDir string, registry *StoreRegistry, bridge HostBridge, opts ...ServiceOptions) *Service {
	maxOps := DefaultMaxConcurrentOps
	if len(opts) > 0 && opts[0].MaxConcurrentOps > 0 {
		maxOps = opts[0].MaxConcurrentOps
	}
	return &Service{
		dataDir:  dataDir,
		registry: registry,
		bridge:   bridge,
		opSem:    make(chan struct{}, maxOps),
	}
}

func (s *Service) acquireOpSlot() (func(), error) {
	select {
	case s.opSem <- struct{}{}:
		return func() { <-s.opSem }, nil
	default:
		return nil, ErrTooManyConcurrentOps
	}
}

func (s *Service) getStore(wsID string) (*VaultStore, error) {
	return s.registry.Get(s.dataDir, wsID)
}

// ---------------------------------------------------------------------------
// 1. 授權資格提供者（隱式實作宿主 PluginEntitlementProvider 介面）
// ---------------------------------------------------------------------------

// GetEntitlement 查詢工作區於本插件的授權方案、託管點數餘額與啟用資格
func (s *Service) GetEntitlement(dataDir, wsID string, user *model.User, hasBYOK bool) (*model.PluginEntitlementStatus, error) {
	if dataDir == "" {
		dataDir = s.dataDir
	}
	trialClaimed := user != nil && user.ClaimedPluginTrials != nil && user.ClaimedPluginTrials[PluginID] > 0

	// 若該工作區尚未建立 vault.sqlite 且未啟用插件，避免單純查詢造成磁碟寫出空 SQLite 檔
	if !s.registry.HasLocalOrOpenStore(dataDir, wsID) && (s.bridge == nil || !s.bridge.IsPluginEnabled(wsID, PluginID)) {
		canActivate := !trialClaimed || hasBYOK
		reason := ""
		if !canActivate {
			reason = "TRIAL_ALREADY_CLAIMED"
		}
		return &model.PluginEntitlementStatus{
			PluginID:           PluginID,
			WorkspaceID:        wsID,
			PlanTier:           "none",
			ManagedCreditsLeft: 0,
			CreditsUsedTotal:   0,
			TrialClaimedByUser: trialClaimed,
			HasBYOK:            hasBYOK,
			CanActivate:        canActivate,
			ReasonCode:         reason,
		}, nil
	}

	store, err := s.registry.Get(dataDir, wsID)
	if err != nil {
		return nil, err
	}
	rec, err := store.GetEntitlementRecord()
	if err != nil {
		return nil, err
	}

	isActive := rec.PlanTier == "pro_managed" || rec.PlanTier == "byok_license" || (rec.PlanTier == "trial" && rec.ManagedCreditsLeft > 0)
	canActivate := isActive || !trialClaimed || hasBYOK
	reason := ""
	if !canActivate {
		reason = "TRIAL_ALREADY_CLAIMED"
	}

	return &model.PluginEntitlementStatus{
		PluginID:           PluginID,
		WorkspaceID:        wsID,
		PlanTier:           rec.PlanTier,
		ManagedCreditsLeft: rec.ManagedCreditsLeft,
		CreditsUsedTotal:   rec.CreditsUsedTotal,
		TrialClaimedByUser: trialClaimed,
		HasBYOK:            hasBYOK,
		CanActivate:        canActivate,
		ReasonCode:         reason,
	}, nil
}

// ProvisionWorkspaceTrial 為首次領取試用的工作區初始化託管 AI 點數並排程 R2 備份
func (s *Service) ProvisionWorkspaceTrial(dataDir, wsID string, defaultCredits int) (*model.PluginEntitlementStatus, error) {
	if dataDir == "" {
		dataDir = s.dataDir
	}
	if defaultCredits <= 0 {
		defaultCredits = 20
	}
	store, err := s.registry.Get(dataDir, wsID)
	if err != nil {
		return nil, err
	}
	rec, err := store.UpsertEntitlementRecord(EntitlementRecord{
		WorkspaceID:        wsID,
		PlanTier:           "trial",
		ManagedCreditsLeft: defaultCredits,
		CreditsUsedTotal:   0,
	})
	if err != nil {
		return nil, err
	}
	store.ScheduleR2Backup()

	return &model.PluginEntitlementStatus{
		PluginID:           PluginID,
		WorkspaceID:        wsID,
		PlanTier:           rec.PlanTier,
		ManagedCreditsLeft: rec.ManagedCreditsLeft,
		CreditsUsedTotal:   rec.CreditsUsedTotal,
		TrialClaimedByUser: true,
		CanActivate:        true,
	}, nil
}

// ---------------------------------------------------------------------------
// 2. 筆記存檔鉤子與近期素材勾選池
// ---------------------------------------------------------------------------

// HandleDocSaved 對應宿主 PluginDocSavedHook：僅於該工作區已啟用插件時增量同步 source_marks
func (s *Service) HandleDocSaved(wsID string, doc model.Document) {
	if !isSafeIdentifier(wsID) || strings.TrimSpace(doc.ID) == "" {
		return
	}
	if s.bridge != nil && !s.bridge.IsPluginEnabled(wsID, PluginID) {
		return
	}
	marks := extractSourceMarksFromDocument(doc)
	// 若文件沒有任何標記且該工作區尚未建庫，不無故建立空庫
	if len(marks) == 0 && !s.registry.HasLocalOrOpenStore(s.dataDir, wsID) {
		return
	}
	store, err := s.getStore(wsID)
	if err != nil {
		log.Printf("[CareerVault HandleDocSaved] 開啟工作區 %s 儲存失敗: %v", wsID, err)
		return
	}
	if err := store.UpsertSourceMarksForDoc(doc.ID, doc.Title, marks, doc.DeletedAt > 0); err != nil {
		log.Printf("[CareerVault HandleDocSaved] 同步文件 %s 標記失敗: %v", doc.ID, err)
		return
	}
	store.ScheduleR2Backup()
}

// RescanWorkspaceMarks 全量重掃工作區文件補齊離線或舊版未觸發鉤子的區塊標記
func (s *Service) RescanWorkspaceMarks(wsID string) error {
	if s.bridge == nil {
		return nil
	}
	store, err := s.getStore(wsID)
	if err != nil {
		return err
	}
	docIDs, err := s.bridge.ListWorkspaceDocIDs(wsID)
	if err != nil {
		return err
	}
	activeDocs := make(map[string]bool, len(docIDs))
	for _, docID := range docIDs {
		doc, readErr := s.bridge.ReadDocSnapshot(wsID, docID)
		if readErr != nil || doc == nil {
			continue
		}
		if doc.ID == "" {
			doc.ID = docID
		}
		activeDocs[doc.ID] = true
		marks := extractSourceMarksFromDocument(*doc)
		if err := store.UpsertSourceMarksForDoc(doc.ID, doc.Title, marks, doc.DeletedAt > 0); err != nil {
			return err
		}
	}
	if err := store.MarkMissingDocsRemoved(activeDocs); err != nil {
		return err
	}
	_ = store.UpdateLastScanCursor(time.Now().UnixMilli())
	store.ScheduleR2Backup()
	return nil
}

// ListMarks 取得工作區活躍的近期標記素材勾選池
func (s *Service) ListMarks(wsID string, rescan bool) ([]SourceMark, error) {
	if rescan {
		if err := s.RescanWorkspaceMarks(wsID); err != nil {
			return nil, err
		}
	}
	store, err := s.getStore(wsID)
	if err != nil {
		return nil, err
	}
	return store.ListActiveSourceMarks()
}

func extractSourceMarksFromDocument(doc model.Document) []SourceMark {
	if doc.DeletedAt > 0 || len(doc.Blocks) == 0 {
		return nil
	}
	nowMs := time.Now().UnixMilli()
	var marks []SourceMark
	for _, blk := range doc.Blocks {
		marked, markedAt := extractBlockPluginMark(blk.Meta, PluginID)
		if !marked {
			continue
		}
		if markedAt <= 0 {
			markedAt = nowMs
		}
		imageRefs := extractImageRefsFromBlock(blk)
		contentText := cleanBlockContentText(blk)
		sourceHash := computeSourceMarkHash(blk.Type, contentText, imageRefs)
		marks = append(marks, SourceMark{
			DocID:       doc.ID,
			BlockID:     blk.ID,
			DocTitle:    doc.Title,
			BlockType:   blk.Type,
			ContentText: contentText,
			ImageRefs:   imageRefs,
			SourceHash:  sourceHash,
			MarkedAt:    markedAt,
			Status:      "active",
		})
	}
	return marks
}

func extractBlockPluginMark(meta map[string]interface{}, pluginID string) (bool, int64) {
	if len(meta) == 0 {
		return false, 0
	}
	rawMarks, ok := meta["pluginMarks"]
	if !ok || rawMarks == nil {
		return false, 0
	}
	marksMap, ok := rawMarks.(map[string]interface{})
	if !ok {
		return false, 0
	}
	entry, exists := marksMap[pluginID]
	if !exists || entry == nil {
		return false, 0
	}
	if boolVal, isBool := entry.(bool); isBool {
		return boolVal, 0
	}
	if obj, isObj := entry.(map[string]interface{}); isObj {
		var ts int64
		switch v := obj["markedAt"].(type) {
		case float64:
			ts = int64(v)
		case int64:
			ts = v
		case int:
			ts = int64(v)
		case json.Number:
			ts, _ = v.Int64()
		}
		return true, ts
	}
	return true, 0
}

func extractImageRefsFromBlock(blk model.Block) []string {
	refs := make([]string, 0)
	seen := make(map[string]bool)
	addRef := func(ref string) {
		trimmed := strings.TrimSpace(ref)
		if trimmed == "" || seen[trimmed] {
			return
		}
		seen[trimmed] = true
		refs = append(refs, trimmed)
	}

	if blk.Content != "" {
		for _, match := range reAttachmentRef.FindAllString(blk.Content, -1) {
			addRef(match)
		}
		for _, match := range reDataImageURL.FindAllString(blk.Content, -1) {
			addRef(match)
		}
	}
	if len(blk.Meta) > 0 {
		for _, key := range []string{"attachmentId", "imageRef", "imageUrl", "url", "src"} {
			if raw, ok := blk.Meta[key].(string); ok {
				for _, match := range reAttachmentRef.FindAllString(raw, -1) {
					addRef(match)
				}
				for _, match := range reDataImageURL.FindAllString(raw, -1) {
					addRef(match)
				}
			}
		}
		if arr, ok := blk.Meta["imageRefs"].([]interface{}); ok {
			for _, elem := range arr {
				if str, isStr := elem.(string); isStr {
					addRef(str)
				}
			}
		}
	}
	return refs
}

func cleanBlockContentText(blk model.Block) string {
	text := strings.TrimSpace(blk.Content)
	if blk.Type == "image" {
		if caption, ok := blk.Meta["caption"].(string); ok && strings.TrimSpace(caption) != "" {
			if strings.HasPrefix(text, "data:image/") || strings.Contains(text, "/attachments/") {
				return strings.TrimSpace(caption)
			}
			return strings.TrimSpace(caption + "\n" + text)
		}
		if strings.HasPrefix(text, "data:image/") {
			return "[內嵌圖片截圖]"
		}
	}
	return text
}

func computeSourceMarkHash(blockType, contentText string, imageRefs []string) string {
	h := sha256.New()
	h.Write([]byte(strings.TrimSpace(blockType)))
	h.Write([]byte{'\n'})
	h.Write([]byte(strings.TrimSpace(contentText)))
	h.Write([]byte{'\n'})
	for _, ref := range imageRefs {
		h.Write([]byte(strings.TrimSpace(ref)))
		h.Write([]byte{','})
	}
	return hex.EncodeToString(h.Sum(nil))
}

// ---------------------------------------------------------------------------
// 3. 批次多模態 STAR 提煉與候選草稿收件匣
// ---------------------------------------------------------------------------

// ExtractCandidates 對勾選素材執行雙軌計費與多模態 STAR 提煉（最多 10 筆、進程併發上限 2、單圖 >2MB 略過改純文字）
func (s *Service) ExtractCandidates(ctx context.Context, r *http.Request, wsID string, req ExtractCandidatesRequest) (ExtractCandidatesResponse, error) {
	if len(req.Items) == 0 {
		return ExtractCandidatesResponse{}, fmt.Errorf("%w: 請至少勾選 1 筆標記素材", ErrInvalidInput)
	}
	if len(req.Items) > MaxExtractBatchSize {
		return ExtractCandidatesResponse{}, fmt.Errorf("%w: 單次提煉批次最多 %d 筆（收到 %d 筆）", ErrInvalidInput, MaxExtractBatchSize, len(req.Items))
	}

	release, err := s.acquireOpSlot()
	if err != nil {
		return ExtractCandidatesResponse{}, err
	}
	defer release()

	if s.bridge == nil {
		return ExtractCandidatesResponse{}, ErrAIUnavailableManualOnly
	}
	keySource := s.bridge.ResolveAIKeySource(r, wsID)
	if keySource == KeySourceNone || keySource == "" {
		return ExtractCandidatesResponse{}, ErrAIUnavailableManualOnly
	}

	store, err := s.getStore(wsID)
	if err != nil {
		return ExtractCandidatesResponse{}, err
	}

	// 解析與去重待提煉素材
	var validMarks []SourceMark
	seenRefs := make(map[string]bool, len(req.Items))
	skippedCount := 0
	warnings := make([]string, 0)

	for _, ref := range req.Items {
		docID := strings.TrimSpace(ref.DocID)
		blockID := strings.TrimSpace(ref.BlockID)
		if docID == "" || blockID == "" {
			skippedCount++
			continue
		}
		key := docID + "\x00" + blockID
		if seenRefs[key] {
			continue
		}
		seenRefs[key] = true

		mark, mErr := store.GetSourceMark(docID, blockID)
		if mErr != nil {
			// 若索引尚未有該標記，嘗試即時讀取工作區文件補漏
			mark = s.fallbackReadMarkFromDoc(wsID, docID, blockID)
		}
		if mark == nil {
			skippedCount++
			warnings = append(warnings, fmt.Sprintf("找不到素材區塊 (%s / %s)，已略過", docID, blockID))
			continue
		}
		// 若該雜湊曾被明確忽略，不重複提名
		if ignored, igErr := store.HasIgnoredCandidateForHash(mark.DocID, mark.BlockID, mark.SourceHash); igErr == nil && ignored {
			skippedCount++
			warnings = append(warnings, fmt.Sprintf("區塊 %s 原文未變動且先前已忽略，已略過", mark.BlockID))
			continue
		}
		validMarks = append(validMarks, *mark)
	}

	entRec, _ := store.GetEntitlementRecord()
	if len(validMarks) == 0 {
		return ExtractCandidatesResponse{
			Candidates:         []AssetCandidate{},
			BillingMode:        keySource,
			CreditsCharged:     0,
			CreditsDeducted:    0,
			ManagedCreditsLeft: entRec.ManagedCreditsLeft,
			SkippedCount:       skippedCount,
			Warnings:           warnings,
		}, nil
	}

	// 雙軌計費：managed_env 預扣（1 筆 = 1 點），byok 免扣點
	totalReserved := 0
	creditsLeft := entRec.ManagedCreditsLeft
	if keySource == KeySourceManagedEnv {
		cost := len(validMarks)
		left, resErr := store.ReserveCredits(cost)
		if resErr != nil {
			return ExtractCandidatesResponse{}, resErr
		}
		totalReserved = cost
		creditsLeft = left
	}

	candidates := make([]AssetCandidate, 0, len(validMarks))
	refundNeeded := 0
	var lastErr error

	for _, mark := range validMarks {
		images, imgWarnings := s.loadSafeImagesForMark(ctx, wsID, mark)
		warnings = append(warnings, imgWarnings...)

		draft, followUp, aiErr := s.extractSingleMarkWithAI(ctx, r, wsID, mark, images)
		if aiErr != nil {
			lastErr = aiErr
			if keySource == KeySourceManagedEnv {
				refundNeeded++
			}
			continue
		}

		// 保底量化追問：若 metrics 為空且 AI 未提供追問，後端強制補 1 句具體量化追問
		if len(draft.Metrics) == 0 && strings.TrimSpace(followUp) == "" {
			topic := draft.Title
			if topic == "" {
				topic = mark.DocTitle
			}
			if topic == "" {
				topic = "這段工作成果"
			}
			followUp = fmt.Sprintf("關於「%s」，能否補充一項具體的量化數據（例如效能提升幅度、處理規模、節省時數或業務影響）？", topic)
		}

		saved, saveErr := store.InsertCandidate(AssetCandidate{
			SourceDocID:      mark.DocID,
			SourceBlockID:    mark.BlockID,
			SourceHash:       mark.SourceHash,
			DraftAsset:       draft,
			FollowUpQuestion: strings.TrimSpace(followUp),
			Status:           "pending",
		})
		if saveErr != nil {
			lastErr = saveErr
			if keySource == KeySourceManagedEnv {
				refundNeeded++
			}
			continue
		}
		candidates = append(candidates, saved)
	}

	if refundNeeded > 0 {
		if afterRefund, refErr := store.RefundCredits(refundNeeded); refErr == nil {
			creditsLeft = afterRefund
		}
	}

	if len(candidates) == 0 && lastErr != nil {
		store.ScheduleR2Backup()
		return ExtractCandidatesResponse{}, lastErr
	}

	creditsCharged := totalReserved - refundNeeded
	if creditsCharged < 0 {
		creditsCharged = 0
	}
	store.ScheduleR2Backup()

	return ExtractCandidatesResponse{
		Candidates:         candidates,
		BillingMode:        keySource,
		CreditsCharged:     creditsCharged,
		CreditsDeducted:    creditsCharged,
		ManagedCreditsLeft: creditsLeft,
		SkippedCount:       skippedCount,
		Warnings:           warnings,
	}, nil
}

func (s *Service) fallbackReadMarkFromDoc(wsID, docID, blockID string) *SourceMark {
	if s.bridge == nil {
		return nil
	}
	doc, err := s.bridge.ReadDocSnapshot(wsID, docID)
	if err != nil || doc == nil || doc.DeletedAt > 0 {
		return nil
	}
	for _, blk := range doc.Blocks {
		if blk.ID != blockID {
			continue
		}
		imageRefs := extractImageRefsFromBlock(blk)
		contentText := cleanBlockContentText(blk)
		hash := computeSourceMarkHash(blk.Type, contentText, imageRefs)
		return &SourceMark{
			DocID:       docID,
			BlockID:     blockID,
			DocTitle:    doc.Title,
			BlockType:   blk.Type,
			ContentText: contentText,
			ImageRefs:   imageRefs,
			SourceHash:  hash,
			MarkedAt:    time.Now().UnixMilli(),
			Status:      "active",
		}
	}
	return nil
}

func (s *Service) loadSafeImagesForMark(ctx context.Context, wsID string, mark SourceMark) ([]string, []string) {
	if len(mark.ImageRefs) == 0 {
		return nil, nil
	}
	images := make([]string, 0, len(mark.ImageRefs))
	warnings := make([]string, 0)

	for _, ref := range mark.ImageRefs {
		trimmed := strings.TrimSpace(ref)
		if trimmed == "" {
			continue
		}
		if strings.HasPrefix(trimmed, "data:image/") {
			commaIdx := strings.IndexByte(trimmed, ',')
			if commaIdx > 0 {
				b64 := strings.NewReplacer("\r", "", "\n", "", " ", "", "\t", "").Replace(trimmed[commaIdx+1:])
				decoded, decErr := base64.StdEncoding.DecodeString(b64)
				if decErr != nil {
					decoded, decErr = base64.RawStdEncoding.DecodeString(b64)
				}
				if decErr != nil || len(decoded) == 0 {
					warnings = append(warnings, "內嵌圖片編碼無效，已略過改以純文字提煉")
					continue
				}
				if len(decoded) > MaxImageBytes {
					warnings = append(warnings, "內嵌圖片超過 2MB 上限，已自動略過改以純文字摘要處理")
					continue
				}
				images = append(images, trimmed)
			}
			continue
		}

		data, ct, err := s.bridge.ReadWorkspaceAttachment(ctx, wsID, trimmed, MaxImageBytes+1)
		if err != nil {
			if errors.Is(err, ErrAIImageTooLarge) {
				warnings = append(warnings, fmt.Sprintf("附件圖片 %s 超過 2MB 上限，已自動略過改以純文字摘要處理", trimmed))
			} else {
				warnings = append(warnings, fmt.Sprintf("讀取附件圖片 %s 失敗，已改以純文字摘要處理", trimmed))
			}
			continue
		}
		if len(data) == 0 {
			continue
		}
		if len(data) > MaxImageBytes {
			warnings = append(warnings, fmt.Sprintf("附件圖片 %s 超過 2MB 上限，已自動略過改以純文字摘要處理", trimmed))
			continue
		}
		mimeType := strings.ToLower(strings.TrimSpace(strings.SplitN(ct, ";", 2)[0]))
		switch mimeType {
		case "image/jpg":
			mimeType = "image/jpeg"
		case "image/png", "image/jpeg", "image/webp", "image/gif":
		default:
			detected := strings.ToLower(http.DetectContentType(data))
			if strings.HasPrefix(detected, "image/png") {
				mimeType = "image/png"
			} else if strings.HasPrefix(detected, "image/jpeg") {
				mimeType = "image/jpeg"
			} else if strings.HasPrefix(detected, "image/webp") {
				mimeType = "image/webp"
			} else if strings.HasPrefix(detected, "image/gif") {
				mimeType = "image/gif"
			} else {
				warnings = append(warnings, fmt.Sprintf("附件 %s 非支援的圖片格式，已略過", trimmed))
				continue
			}
		}
		images = append(images, "data:"+mimeType+";base64,"+base64.StdEncoding.EncodeToString(data))
		if len(images) >= 4 {
			break
		}
	}
	return images, warnings
}

func (s *Service) extractSingleMarkWithAI(ctx context.Context, r *http.Request, wsID string, mark SourceMark, images []string) (CareerAssetDraft, string, error) {
	systemPrompt := `你是專業的職涯顧問與技術履歷專家。請將使用者提供的日常工作筆記段落（與選附的數據截圖）萃取為單筆結構化 STAR 職涯資產草稿。
嚴格規則：
1. 僅可根據原始筆記與圖片實際出現的事實提煉，嚴禁編造任何未出現的數據、公司名稱或頭銜。
2. 僅輸出合法 JSON 物件，結構必須包含：category ("experience"|"project"|"skill"|"cert")、org、role、title、startIso、endIso、star ({situation, task, action, result})、metrics (字串陣列)、skills (字串陣列)、suggestedPrivacyTier ("private_only"|"anonymized"|"public_ready")、followUpQuestion (字串)。
3. 若原文與圖片缺乏明確量化數據（metrics 為空），followUpQuestion 必須產生 1 句具體、好回答的中文量化追問。`

	userPrompt := fmt.Sprintf("來源文件標題：%s\n區塊類型：%s\n原始筆記內容：\n%s",
		strings.TrimSpace(mark.DocTitle), strings.TrimSpace(mark.BlockType), strings.TrimSpace(mark.ContentText))

	schema := map[string]interface{}{
		"type": "object",
		"properties": map[string]interface{}{
			"category": map[string]interface{}{"type": "string", "enum": []string{"experience", "project", "skill", "cert"}},
			"org":      map[string]interface{}{"type": "string"},
			"role":     map[string]interface{}{"type": "string"},
			"title":    map[string]interface{}{"type": "string"},
			"startIso": map[string]interface{}{"type": "string"},
			"endIso":   map[string]interface{}{"type": "string"},
			"star": map[string]interface{}{
				"type": "object",
				"properties": map[string]interface{}{
					"situation": map[string]interface{}{"type": "string"},
					"task":      map[string]interface{}{"type": "string"},
					"action":    map[string]interface{}{"type": "string"},
					"result":    map[string]interface{}{"type": "string"},
				},
				"required":             []string{"situation", "task", "action", "result"},
				"additionalProperties": false,
			},
			"metrics":              map[string]interface{}{"type": "array", "items": map[string]interface{}{"type": "string"}},
			"skills":               map[string]interface{}{"type": "array", "items": map[string]interface{}{"type": "string"}},
			"suggestedPrivacyTier": map[string]interface{}{"type": "string", "enum": []string{"private_only", "anonymized", "public_ready"}},
			"followUpQuestion":     map[string]interface{}{"type": "string"},
		},
		"required":             []string{"category", "org", "role", "title", "startIso", "endIso", "star", "metrics", "skills", "suggestedPrivacyTier", "followUpQuestion"},
		"additionalProperties": false,
	}

	temp := 0.2
	res, err := s.bridge.ExecuteStructuredJSON(ctx, r, wsID, StructuredAIRequest{
		SystemPrompt: systemPrompt,
		UserPrompt:   userPrompt,
		Images:       images,
		SchemaName:   "career_asset_star_extract",
		JSONSchema:   schema,
		MaxTokens:    1400,
		Temperature:  &temp,
	})
	if err != nil {
		return CareerAssetDraft{}, "", err
	}

	var parsed struct {
		Category             string      `json:"category"`
		Org                  string      `json:"org"`
		Role                 string      `json:"role"`
		Title                string      `json:"title"`
		StartISO             string      `json:"startIso"`
		EndISO               string      `json:"endIso"`
		Star                 STARPayload `json:"star"`
		Metrics              []string    `json:"metrics"`
		Skills               []string    `json:"skills"`
		PrivacyTier          string      `json:"privacyTier"`
		SuggestedPrivacyTier string      `json:"suggestedPrivacyTier"`
		FollowUpQuestion     string      `json:"followUpQuestion"`
	}
	if err := json.Unmarshal(res.RawJSON, &parsed); err != nil {
		return CareerAssetDraft{}, "", fmt.Errorf("%w: %v", ErrAIStructuredInvalidJSON, err)
	}

	priv := parsed.SuggestedPrivacyTier
	if priv == "" {
		priv = parsed.PrivacyTier
	}
	title := strings.TrimSpace(parsed.Title)
	if title == "" {
		title = strings.TrimSpace(mark.DocTitle)
	}
	if title == "" {
		title = "未命名職涯素材"
	}

	draft := normalizeAssetDraft(CareerAssetDraft{
		Category:    parsed.Category,
		Org:         parsed.Org,
		Role:        parsed.Role,
		Title:       title,
		StartISO:    parsed.StartISO,
		EndISO:      parsed.EndISO,
		Star:        parsed.Star,
		Metrics:     parsed.Metrics,
		Skills:      parsed.Skills,
		PrivacyTier: priv,
	})
	return draft, strings.TrimSpace(parsed.FollowUpQuestion), nil
}

// ListCandidates 列出待人類拍板的候選草稿
func (s *Service) ListCandidates(wsID string) ([]AssetCandidate, error) {
	store, err := s.getStore(wsID)
	if err != nil {
		return nil, err
	}
	return store.ListPendingCandidates()
}

// ApproveCandidate 人類拍板入庫候選草稿（綁定 L2_logged 溯源、寫入第 1 筆版本快照與更新 last_extracted_hash）
func (s *Service) ApproveCandidate(wsID, candidateID string, req ApproveCandidateRequest) (CareerAsset, error) {
	if strings.TrimSpace(candidateID) == "" {
		return CareerAsset{}, fmt.Errorf("%w: 缺少 candidateId", ErrInvalidInput)
	}
	privacyTier := strings.TrimSpace(req.PrivacyTier)
	if privacyTier == "" {
		privacyTier = strings.TrimSpace(req.Asset.PrivacyTier)
	}
	if !isValidPrivacyTier(privacyTier) {
		return CareerAsset{}, fmt.Errorf("%w: 無效的 privacyTier (%q)，限 private_only / anonymized / public_ready", ErrInvalidInput, privacyTier)
	}

	draft := normalizeAssetDraft(req.Asset)
	draft.PrivacyTier = privacyTier
	if draft.Title == "" {
		return CareerAsset{}, fmt.Errorf("%w: 資產標題不得為空", ErrInvalidInput)
	}

	if answer := strings.TrimSpace(req.FollowUpAnswer); answer != "" {
		draft.Metrics = normalizeStringSlice(append(draft.Metrics, answer))
		if draft.Star.Result == "" {
			draft.Star.Result = answer
		} else if !strings.Contains(draft.Star.Result, answer) {
			draft.Star.Result = strings.TrimSpace(draft.Star.Result) + "（補充數據：" + answer + "）"
		}
	}

	if draft.PrivacyTier == "anonymized" && draft.Org == "" {
		draft.Org = "某科技企業"
	}

	store, err := s.getStore(wsID)
	if err != nil {
		return CareerAsset{}, err
	}
	asset, err := store.ApproveCandidateTx(candidateID, CareerAsset{
		Category:    draft.Category,
		Org:         draft.Org,
		Role:        draft.Role,
		Title:       draft.Title,
		StartISO:    draft.StartISO,
		EndISO:      draft.EndISO,
		Star:        draft.Star,
		Metrics:     draft.Metrics,
		Skills:      draft.Skills,
		PrivacyTier: draft.PrivacyTier,
	}, "候選草稿拍板入庫")
	if err != nil {
		return CareerAsset{}, err
	}
	store.ScheduleR2Backup()
	return asset, nil
}

// IgnoreCandidate 忽略指定候選草稿並保留 source_hash 防止重複提名
func (s *Service) IgnoreCandidate(wsID, candidateID string) error {
	if strings.TrimSpace(candidateID) == "" {
		return fmt.Errorf("%w: 缺少 candidateId", ErrInvalidInput)
	}
	store, err := s.getStore(wsID)
	if err != nil {
		return err
	}
	if err := store.IgnoreCandidate(candidateID); err != nil {
		return err
	}
	store.ScheduleR2Backup()
	return nil
}

// ---------------------------------------------------------------------------
// 4. 職涯資產 CRUD 與版本回滾
// ---------------------------------------------------------------------------

// ListAssets 查詢資產清單（viewer 強制硬過濾排除 private_only）
func (s *Service) ListAssets(wsID string, filter AssetQueryFilter, isViewer bool) ([]CareerAsset, error) {
	if isViewer {
		filter.ExcludePriv = true
	}
	store, err := s.getStore(wsID)
	if err != nil {
		return nil, err
	}
	return store.ListAssets(filter)
}

// CreateAsset 手動新增職涯資產（trustTier = L1_self）
func (s *Service) CreateAsset(wsID string, draft CareerAssetDraft) (CareerAsset, error) {
	if draft.PrivacyTier != "" && !isValidPrivacyTier(draft.PrivacyTier) {
		return CareerAsset{}, fmt.Errorf("%w: 無效的 privacyTier", ErrInvalidInput)
	}
	norm := normalizeAssetDraft(draft)
	if norm.Title == "" {
		return CareerAsset{}, fmt.Errorf("%w: 資產標題不得為空", ErrInvalidInput)
	}
	store, err := s.getStore(wsID)
	if err != nil {
		return CareerAsset{}, err
	}
	asset, err := store.CreateAsset(CareerAsset{
		Category:    norm.Category,
		Org:         norm.Org,
		Role:        norm.Role,
		Title:       norm.Title,
		StartISO:    norm.StartISO,
		EndISO:      norm.EndISO,
		Star:        norm.Star,
		Metrics:     norm.Metrics,
		Skills:      norm.Skills,
		PrivacyTier: norm.PrivacyTier,
		TrustTier:   "L1_self",
	}, "手動建立職涯資產")
	if err != nil {
		return CareerAsset{}, err
	}
	store.ScheduleR2Backup()
	return asset, nil
}

// UpdateAsset 更新指定資產並寫入新 append-only 版本快照
func (s *Service) UpdateAsset(wsID, assetID string, req UpdateAssetRequest) (CareerAsset, error) {
	if strings.TrimSpace(assetID) == "" {
		return CareerAsset{}, fmt.Errorf("%w: 缺少 assetId", ErrInvalidInput)
	}
	if req.PrivacyTier != "" && !isValidPrivacyTier(req.PrivacyTier) {
		return CareerAsset{}, fmt.Errorf("%w: 無效的 privacyTier", ErrInvalidInput)
	}
	draft := normalizeAssetDraft(req.ToDraft())
	if draft.Title == "" {
		return CareerAsset{}, fmt.Errorf("%w: 資產標題不得為空", ErrInvalidInput)
	}
	store, err := s.getStore(wsID)
	if err != nil {
		return CareerAsset{}, err
	}
	updated, err := store.UpdateAsset(assetID, draft, req.ChangeReason)
	if err != nil {
		return CareerAsset{}, err
	}
	store.ScheduleR2Backup()
	return updated, nil
}

// DeleteAsset 軟刪除資產並保留不可變歷史快照
func (s *Service) DeleteAsset(wsID, assetID string) error {
	if strings.TrimSpace(assetID) == "" {
		return fmt.Errorf("%w: 缺少 assetId", ErrInvalidInput)
	}
	store, err := s.getStore(wsID)
	if err != nil {
		return err
	}
	if err := store.SoftDeleteAsset(assetID); err != nil {
		return err
	}
	store.ScheduleR2Backup()
	return nil
}

// ListAssetRevisions 查詢資產不可變版本歷史（viewer 不可查看 private_only 資產快照）
func (s *Service) ListAssetRevisions(wsID, assetID string, isViewer bool) ([]AssetRevision, error) {
	if strings.TrimSpace(assetID) == "" {
		return nil, fmt.Errorf("%w: 缺少 assetId", ErrInvalidInput)
	}
	store, err := s.getStore(wsID)
	if err != nil {
		return nil, err
	}
	if isViewer {
		if _, err := store.GetAsset(assetID, true); err != nil {
			return nil, err
		}
	}
	return store.ListAssetRevisions(assetID)
}

// RollbackAssetRevision Append-only 回滾資產至指定歷史快照
func (s *Service) RollbackAssetRevision(wsID, assetID, revisionID string) (CareerAsset, error) {
	if strings.TrimSpace(assetID) == "" || strings.TrimSpace(revisionID) == "" {
		return CareerAsset{}, fmt.Errorf("%w: 缺少 assetId 或 revisionId", ErrInvalidInput)
	}
	store, err := s.getStore(wsID)
	if err != nil {
		return CareerAsset{}, err
	}
	restored, err := store.RollbackAssetToRevision(assetID, revisionID)
	if err != nil {
		return CareerAsset{}, err
	}
	store.ScheduleR2Backup()
	return restored, nil
}

// ---------------------------------------------------------------------------
// 5. 職缺 URL 安全抓取（SSRF + JobPosting JSON-LD + 反爬降級）與需求拆解
// ---------------------------------------------------------------------------

type parsedJobPostingLD struct {
	Title            string
	Company          string
	Description      string
	Skills           []string
	Responsibilities []string
}

// ParseJobDescription 解析目標職缺 URL（經 SSRF 防護與 JSON-LD 萃取）或貼上純文字
func (s *Service) ParseJobDescription(ctx context.Context, r *http.Request, wsID string, req ParseJDRequest) (ParseJDResponse, error) {
	jdURL := strings.TrimSpace(req.URL)
	rawText := strings.TrimSpace(req.RawText)
	if jdURL == "" && rawText == "" {
		return ParseJDResponse{}, fmt.Errorf("%w: 請提供職缺網址 (url) 或職缺純文字內容 (rawText)", ErrInvalidInput)
	}

	release, err := s.acquireOpSlot()
	if err != nil {
		return ParseJDResponse{}, err
	}
	defer release()

	var jsonLD *parsedJobPostingLD
	source := "paste"

	if rawText == "" && jdURL != "" {
		if s.bridge == nil {
			return ParseJDResponse{}, ErrFetchBlockedUsePaste
		}
		body, finalURL, statusCode, fetchErr := s.bridge.FetchSafePublicPage(ctx, jdURL, MaxJobPageBytes)
		if fetchErr != nil {
			if isSSRFOrURLValidationError(fetchErr) {
				return ParseJDResponse{}, fmt.Errorf("%w: %v", ErrInvalidInput, fetchErr)
			}
			return ParseJDResponse{}, fmt.Errorf("%w: 無法自動讀取職缺頁面，請複製職缺內容貼上純文字 (%v)", ErrFetchBlockedUsePaste, fetchErr)
		}
		if finalURL != "" {
			jdURL = finalURL
		}
		if statusCode >= 400 {
			return ParseJDResponse{}, fmt.Errorf("%w: 目標網站回傳狀態碼 %d 限制自動讀取，請改貼職缺純文字", ErrFetchBlockedUsePaste, statusCode)
		}

		htmlStr := string(body)
		jsonLD = extractJobPostingJSONLD(htmlStr)
		cleanedBody := cleanHTMLToReadableText(htmlStr)

		if jsonLD != nil {
			source = "jsonld"
			rawText = composeRawTextFromJSONLD(jsonLD, cleanedBody)
		} else {
			source = "html"
			if isLikelyBlockedOrEmptySPA(cleanedBody) {
				return ParseJDResponse{}, fmt.Errorf("%w: 目標職缺頁疑為 SPA 動態載入或受反爬機制限制，請改貼職缺純文字", ErrFetchBlockedUsePaste)
			}
			rawText = cleanedBody
		}
	}

	if runes := []rune(rawText); len(runes) > 24000 {
		rawText = string(runes[:24000])
	}

	store, err := s.getStore(wsID)
	if err != nil {
		return ParseJDResponse{}, err
	}
	entRec, _ := store.GetEntitlementRecord()
	creditsLeft := entRec.ManagedCreditsLeft
	billingMode := "manual"

	keySource := KeySourceNone
	if s.bridge != nil {
		keySource = s.bridge.ResolveAIKeySource(r, wsID)
	}

	if keySource != KeySourceNone && keySource != "" {
		billingMode = keySource
		reserved := 0
		if keySource == KeySourceManagedEnv {
			left, resErr := store.ReserveCredits(1)
			if resErr != nil {
				return ParseJDResponse{}, resErr
			}
			reserved = 1
			creditsLeft = left
		}

		parsedReq, aiErr := s.parseJDWithAI(ctx, r, wsID, rawText, jsonLD)
		if aiErr != nil {
			if reserved > 0 {
				if after, refErr := store.RefundCredits(reserved); refErr == nil {
					creditsLeft = after
				}
				store.ScheduleR2Backup()
			}
			return ParseJDResponse{}, aiErr
		}
		if reserved > 0 {
			store.ScheduleR2Backup()
		}
		return ParseJDResponse{
			JDURL:              jdURL,
			RawText:            rawText,
			JDRawText:          rawText,
			Requirements:       parsedReq,
			BillingMode:        billingMode,
			ManagedCreditsLeft: creditsLeft,
			Source:             source,
		}, nil
	}

	// 無可用 AI 金鑰時以離線確定性規則拆解職缺需求
	offlineReq := parseJDRequirementsOffline(rawText, jsonLD)
	return ParseJDResponse{
		JDURL:              jdURL,
		RawText:            rawText,
		JDRawText:          rawText,
		Requirements:       offlineReq,
		BillingMode:        "manual",
		ManagedCreditsLeft: creditsLeft,
		Source:             source,
	}, nil
}

func isSSRFOrURLValidationError(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.Contains(msg, "SSRF") ||
		strings.Contains(msg, "僅允許 http 或 https") ||
		strings.Contains(msg, "無效的網址") ||
		strings.Contains(msg, "連結網址") ||
		strings.Contains(msg, "缺少有效的主機") ||
		strings.Contains(msg, "禁止存取")
}

func isLikelyBlockedOrEmptySPA(cleaned string) bool {
	trimmed := strings.TrimSpace(cleaned)
	runeCount := len([]rune(trimmed))
	if runeCount < 60 {
		return true
	}
	lower := strings.ToLower(trimmed)
	antiBotSignals := []string{
		"just a moment",
		"attention required",
		"enable javascript",
		"please turn javascript on",
		"access denied",
		"verify you are human",
		"checking your browser",
		"cloudflare ray id",
		"ddos protection by cloudflare",
		"captcha",
		"請開啟 javascript",
		"安全驗證",
		"存取遭拒",
	}
	if runeCount < 350 {
		for _, sig := range antiBotSignals {
			if strings.Contains(lower, sig) {
				return true
			}
		}
	}
	return false
}

func extractJobPostingJSONLD(rawHTML string) *parsedJobPostingLD {
	matches := reJSONLDScript.FindAllStringSubmatch(rawHTML, -1)
	for _, m := range matches {
		if len(m) < 2 {
			continue
		}
		payload := strings.TrimSpace(html.UnescapeString(m[1]))
		if payload == "" {
			continue
		}
		var doc interface{}
		if err := json.Unmarshal([]byte(payload), &doc); err != nil {
			continue
		}
		if found := findJobPostingNode(doc); found != nil {
			return found
		}
	}
	return nil
}

func findJobPostingNode(node interface{}) *parsedJobPostingLD {
	switch v := node.(type) {
	case []interface{}:
		for _, item := range v {
			if res := findJobPostingNode(item); res != nil {
				return res
			}
		}
	case map[string]interface{}:
		if isJobPostingType(v["@type"]) {
			out := &parsedJobPostingLD{
				Title:       strings.TrimSpace(stringValue(v["title"])),
				Description: cleanHTMLToReadableText(stringValue(v["description"])),
			}
			if orgObj, ok := v["hiringOrganization"].(map[string]interface{}); ok {
				out.Company = strings.TrimSpace(stringValue(orgObj["name"]))
			} else {
				out.Company = strings.TrimSpace(stringValue(v["hiringOrganization"]))
			}
			out.Skills = extractStringListFlexible(v["skills"])
			out.Skills = append(out.Skills, extractStringListFlexible(v["qualifications"])...)
			out.Skills = normalizeStringSlice(out.Skills)
			out.Responsibilities = normalizeStringSlice(extractStringListFlexible(v["responsibilities"]))
			if out.Title != "" || out.Description != "" || len(out.Skills) > 0 {
				return out
			}
		}
		if graph, ok := v["@graph"]; ok {
			if res := findJobPostingNode(graph); res != nil {
				return res
			}
		}
	}
	return nil
}

func isJobPostingType(raw interface{}) bool {
	switch t := raw.(type) {
	case string:
		return strings.EqualFold(strings.TrimSpace(t), "JobPosting")
	case []interface{}:
		for _, elem := range t {
			if s, ok := elem.(string); ok && strings.EqualFold(strings.TrimSpace(s), "JobPosting") {
				return true
			}
		}
	}
	return false
}

func stringValue(v interface{}) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

func extractStringListFlexible(v interface{}) []string {
	switch val := v.(type) {
	case string:
		cleaned := cleanHTMLToReadableText(val)
		if cleaned == "" {
			return nil
		}
		parts := strings.FieldsFunc(cleaned, func(r rune) bool {
			return r == '\n' || r == ',' || r == '、' || r == ';' || r == '；'
		})
		return normalizeStringSlice(parts)
	case []interface{}:
		out := make([]string, 0, len(val))
		for _, item := range val {
			if s, ok := item.(string); ok && strings.TrimSpace(s) != "" {
				out = append(out, strings.TrimSpace(s))
			}
		}
		return normalizeStringSlice(out)
	}
	return nil
}

func cleanHTMLToReadableText(rawHTML string) string {
	s := reHTMLComment.ReplaceAllString(rawHTML, " ")
	s = reStripBlocks.ReplaceAllString(s, "\n")
	s = reBlockEndTags.ReplaceAllString(s, "\n")
	s = reAnyHTMLTag.ReplaceAllString(s, " ")
	s = html.UnescapeString(s)
	lines := strings.Split(s, "\n")
	cleanedLines := make([]string, 0, len(lines))
	for _, line := range lines {
		c := strings.TrimSpace(reMultiSpaces.ReplaceAllString(line, " "))
		if c != "" {
			cleanedLines = append(cleanedLines, c)
		}
	}
	joined := strings.Join(cleanedLines, "\n")
	return strings.TrimSpace(reMultiNewlines.ReplaceAllString(joined, "\n\n"))
}

func composeRawTextFromJSONLD(ld *parsedJobPostingLD, fallbackBody string) string {
	var parts []string
	if ld.Title != "" {
		parts = append(parts, "職稱："+ld.Title)
	}
	if ld.Company != "" {
		parts = append(parts, "公司："+ld.Company)
	}
	if len(ld.Skills) > 0 {
		parts = append(parts, "技能需求："+strings.Join(ld.Skills, ", "))
	}
	if len(ld.Responsibilities) > 0 {
		parts = append(parts, "工作職責：\n- "+strings.Join(ld.Responsibilities, "\n- "))
	}
	if ld.Description != "" {
		parts = append(parts, "職缺說明：\n"+ld.Description)
	} else if fallbackBody != "" {
		parts = append(parts, fallbackBody)
	}
	return strings.TrimSpace(strings.Join(parts, "\n\n"))
}

func (s *Service) parseJDWithAI(ctx context.Context, r *http.Request, wsID, rawText string, ld *parsedJobPostingLD) (JDRequirements, error) {
	systemPrompt := `你是資深技術招募專家。請從職缺說明萃取結構化需求 JSON 物件，嚴格包含：title、company、mustHaveSkills (陣列)、niceToHaveSkills (陣列)、keywords (陣列)、responsibilities (陣列)、summary (精簡 1-2 句重點摘要)。禁止捏造未出現的條件。`
	schema := map[string]interface{}{
		"type": "object",
		"properties": map[string]interface{}{
			"title":            map[string]interface{}{"type": "string"},
			"company":          map[string]interface{}{"type": "string"},
			"mustHaveSkills":   map[string]interface{}{"type": "array", "items": map[string]interface{}{"type": "string"}},
			"niceToHaveSkills": map[string]interface{}{"type": "array", "items": map[string]interface{}{"type": "string"}},
			"keywords":         map[string]interface{}{"type": "array", "items": map[string]interface{}{"type": "string"}},
			"responsibilities": map[string]interface{}{"type": "array", "items": map[string]interface{}{"type": "string"}},
			"summary":          map[string]interface{}{"type": "string"},
		},
		"required":             []string{"title", "company", "mustHaveSkills", "niceToHaveSkills", "keywords", "responsibilities", "summary"},
		"additionalProperties": false,
	}
	temp := 0.1
	res, err := s.bridge.ExecuteStructuredJSON(ctx, r, wsID, StructuredAIRequest{
		SystemPrompt: systemPrompt,
		UserPrompt:   "請解析以下職缺說明：\n\n" + rawText,
		SchemaName:   "job_description_requirements",
		JSONSchema:   schema,
		MaxTokens:    1200,
		Temperature:  &temp,
	})
	if err != nil {
		return JDRequirements{}, err
	}

	var out JDRequirements
	if err := json.Unmarshal(res.RawJSON, &out); err != nil {
		return JDRequirements{}, fmt.Errorf("%w: %v", ErrAIStructuredInvalidJSON, err)
	}
	out = normalizeJDRequirements(out)
	if ld != nil {
		if out.Title == "" {
			out.Title = ld.Title
		}
		if out.Company == "" {
			out.Company = ld.Company
		}
	}
	if out.Title == "" {
		out.Title = extractFirstLineTitle(rawText)
	}
	return out, nil
}

var offlineSkillCatalog = []string{
	"Go", "Golang", "TypeScript", "JavaScript", "React", "Preact", "Vue", "Next.js", "Node.js",
	"Python", "Java", "Kotlin", "Swift", "Rust", "C++", "C#", "PHP", "Ruby",
	"SQL", "SQLite", "PostgreSQL", "MySQL", "MongoDB", "Redis", "Kafka", "RabbitMQ",
	"Docker", "Kubernetes", "AWS", "GCP", "Azure", "Cloudflare", "Terraform", "CI/CD",
	"GraphQL", "gRPC", "REST", "Microservices", "System Design", "Linux", "Git",
	"HTML", "CSS", "SCSS", "Tailwind", "Figma", "LLM", "AI", "RAG", "Machine Learning",
	"PyTorch", "TensorFlow", "Product Management", "Agile", "Scrum", "SEO", "ATS",
}

func parseJDRequirementsOffline(rawText string, ld *parsedJobPostingLD) JDRequirements {
	req := JDRequirements{
		MustHaveSkills:   []string{},
		NiceToHaveSkills: []string{},
		Keywords:         []string{},
		Responsibilities: []string{},
	}
	if ld != nil {
		req.Title = ld.Title
		req.Company = ld.Company
		req.MustHaveSkills = append(req.MustHaveSkills, ld.Skills...)
		req.Responsibilities = append(req.Responsibilities, ld.Responsibilities...)
	}
	if req.Title == "" {
		req.Title = extractFirstLineTitle(rawText)
	}

	lower := strings.ToLower(rawText)
	for _, skill := range offlineSkillCatalog {
		sl := strings.ToLower(skill)
		if len(sl) <= 2 {
			// 短技術名（如 Go / AI / C#）以邊界匹配防誤判
			re := regexp.MustCompile(`(?i)(?:^|[^a-z0-9])` + regexp.QuoteMeta(skill) + `(?:$|[^a-z0-9])`)
			if re.MatchString(rawText) {
				req.MustHaveSkills = append(req.MustHaveSkills, skill)
			}
		} else if strings.Contains(lower, sl) {
			req.MustHaveSkills = append(req.MustHaveSkills, skill)
		}
	}

	// 萃取條列行作為職責或關鍵詞
	for _, line := range strings.Split(rawText, "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "- ") || strings.HasPrefix(trimmed, "• ") || strings.HasPrefix(trimmed, "* ") {
			bullet := strings.TrimSpace(trimmed[2:])
			if bullet != "" && len(req.Responsibilities) < 8 {
				req.Responsibilities = append(req.Responsibilities, bullet)
			}
		}
	}

	req.MustHaveSkills = normalizeStringSlice(req.MustHaveSkills)
	req.Keywords = normalizeStringSlice(append([]string{req.Title}, req.MustHaveSkills...))
	req.Responsibilities = normalizeStringSlice(req.Responsibilities)

	summaryRunes := []rune(strings.ReplaceAll(strings.TrimSpace(rawText), "\n", " "))
	if len(summaryRunes) > 160 {
		req.Summary = string(summaryRunes[:160]) + "..."
	} else {
		req.Summary = string(summaryRunes)
	}
	return normalizeJDRequirements(req)
}

func extractFirstLineTitle(rawText string) string {
	for _, line := range strings.Split(rawText, "\n") {
		t := strings.TrimSpace(strings.TrimPrefix(strings.TrimPrefix(line, "職稱："), "Title:"))
		if t != "" {
			runes := []rune(t)
			if len(runes) > 80 {
				return string(runes[:80])
			}
			return t
		}
	}
	return "目標職缺"
}

// ---------------------------------------------------------------------------
// 6. 雙關卡零幻覺履歷編譯與模板 CRUD
// ---------------------------------------------------------------------------

// CompileResumeTemplate 依職缺需求或目標角色編譯零幻覺履歷模板：
// 關卡 1：SQL 層硬寫死排除所有 private_only 與已刪除資產（即使 assetIds 顯式指定亦不可繞過）。
// 關卡 2：逐條驗證 LLM 輸出之 sourceAssetId 必須存在於允許資產白名單集合，偽造 ID 一律剔除並計入 rejectedHallucinatedCount；
// 若剔除後全空則拒絕儲存並退還預扣點數（HTTP 422）。
func (s *Service) CompileResumeTemplate(ctx context.Context, r *http.Request, wsID string, req CompileTemplateRequest) (CompileTemplateResponse, error) {
	store, err := s.getStore(wsID)
	if err != nil {
		return CompileTemplateResponse{}, err
	}

	// 關卡 1：SQL 硬隔離 private_only
	allowedAssets, err := store.ListCompilableAssets(req.AssetIDs)
	if err != nil {
		return CompileTemplateResponse{}, err
	}
	if len(allowedAssets) == 0 {
		return CompileTemplateResponse{}, fmt.Errorf("%w: 目前工作區沒有可用於履歷編譯的公開或脫敏職涯資產（private_only 資產已自動排除）", ErrInvalidInput)
	}

	allowedMap := make(map[string]CareerAsset, len(allowedAssets))
	for _, a := range allowedAssets {
		// 雙重防禦斷言：任何情境皆不可放行 private_only
		if a.PrivacyTier == "private_only" {
			continue
		}
		allowedMap[a.ID] = a
	}
	if len(allowedMap) == 0 {
		return CompileTemplateResponse{}, fmt.Errorf("%w: 沒有符合隱私授權的可編譯職涯資產", ErrInvalidInput)
	}

	targetRole := strings.TrimSpace(req.TargetRole)
	if targetRole == "" {
		targetRole = strings.TrimSpace(req.RoleFocus)
	}
	tplName := strings.TrimSpace(req.Name)
	if tplName == "" {
		if req.JDRequirements != nil && strings.TrimSpace(req.JDRequirements.Title) != "" {
			tplName = strings.TrimSpace(req.JDRequirements.Title) + " 客製履歷"
		} else if targetRole != "" {
			tplName = targetRole + " 角色履歷模板"
		} else {
			tplName = "職涯履歷模板"
		}
	}

	entRec, _ := store.GetEntitlementRecord()
	creditsLeft := entRec.ManagedCreditsLeft
	billingMode := "manual"
	rejectedHallucinated := 0
	var compiledItems []CompiledResumeItem

	keySource := KeySourceNone
	if s.bridge != nil {
		keySource = s.bridge.ResolveAIKeySource(r, wsID)
	}

	if keySource != KeySourceNone && keySource != "" {
		release, semErr := s.acquireOpSlot()
		if semErr != nil {
			return CompileTemplateResponse{}, semErr
		}
		defer release()

		billingMode = keySource
		reserved := 0
		if keySource == KeySourceManagedEnv {
			left, resErr := store.ReserveCredits(1)
			if resErr != nil {
				return CompileTemplateResponse{}, resErr
			}
			reserved = 1
			creditsLeft = left
		}

		rawItems, aiErr := s.compileResumeWithAI(ctx, r, wsID, allowedAssets, req, targetRole)
		if aiErr != nil {
			if reserved > 0 {
				if after, refErr := store.RefundCredits(reserved); refErr == nil {
					creditsLeft = after
				}
				store.ScheduleR2Backup()
			}
			return CompileTemplateResponse{}, aiErr
		}

		// 關卡 2：強制白名單校驗每筆條目的 sourceAssetId，杜絕任何 AI 幻覺或捏造引用
		verified := make([]CompiledResumeItem, 0, len(rawItems))
		for _, item := range rawItems {
			srcID := strings.TrimSpace(item.SourceAssetID)
			srcAsset, ok := allowedMap[srcID]
			if srcID == "" || !ok {
				rejectedHallucinated++
				continue
			}
			if item.ID == "" {
				item.ID = "item-" + uuid.NewString()
			}
			item.SourceAssetID = srcAsset.ID
			if item.Section == "" {
				item.Section = mapCategoryToSection(srcAsset.Category)
			}
			if strings.TrimSpace(item.Heading) == "" {
				item.Heading = srcAsset.Title
			}
			if strings.TrimSpace(item.Subheading) == "" {
				item.Subheading = formatAssetSubheading(srcAsset)
			}
			if strings.TrimSpace(item.Period) == "" {
				item.Period = formatAssetPeriod(srcAsset)
			}
			item.Bullets = normalizeStringSlice(item.Bullets)
			if len(item.Bullets) == 0 {
				item.Bullets = buildDeterministicBullets(srcAsset)
			}
			if len(item.Metrics) == 0 && len(srcAsset.Metrics) > 0 {
				item.Metrics = append([]string(nil), srcAsset.Metrics...)
			}
			if len(item.Skills) == 0 && len(srcAsset.Skills) > 0 {
				item.Skills = append([]string(nil), srcAsset.Skills...)
			}
			verified = append(verified, item)
		}

		if len(verified) == 0 {
			if reserved > 0 {
				if after, refErr := store.RefundCredits(reserved); refErr == nil {
					creditsLeft = after
				}
				store.ScheduleR2Backup()
			}
			return CompileTemplateResponse{}, fmt.Errorf("%w: AI 產出共 %d 筆無效或捏造的資產引用已全數剔除，拒絕儲存", ErrHallucinatedOutput, rejectedHallucinated)
		}
		compiledItems = normalizeCompiledItems(verified)
	} else {
		// 無可用 AI：確定性組裝 100% 綁定真實資產 ID 的靜態模板
		compiledItems = compileDeterministicItems(allowedAssets, req.JDRequirements, targetRole)
	}

	tpl := normalizeResumeTemplate(ResumeTemplate{
		Name:           tplName,
		Kind:           req.Kind,
		TargetPlatform: req.TargetPlatform,
		LayoutVariant:  req.LayoutVariant,
		JDURL:          req.JDURL,
		JDRawText:      req.JDRawText,
		JDRequirements: req.JDRequirements,
		SelectedItems:  compiledItems,
	})

	shouldSave := req.SaveTemplate == nil || *req.SaveTemplate
	if shouldSave {
		saved, saveErr := store.CreateTemplate(tpl)
		if saveErr != nil {
			return CompileTemplateResponse{}, saveErr
		}
		tpl = saved
		store.ScheduleR2Backup()
	} else {
		nowMs := time.Now().UnixMilli()
		tpl.ID = "tpl-preview-" + uuid.NewString()
		tpl.CreatedAt = nowMs
		tpl.UpdatedAt = nowMs
	}

	return CompileTemplateResponse{
		Template:                  tpl,
		BillingMode:               billingMode,
		ManagedCreditsLeft:        creditsLeft,
		RejectedHallucinatedCount: rejectedHallucinated,
	}, nil
}

func (s *Service) compileResumeWithAI(ctx context.Context, r *http.Request, wsID string, allowedAssets []CareerAsset, req CompileTemplateRequest, targetRole string) ([]CompiledResumeItem, error) {
	assetsPayload, _ := json.Marshal(allowedAssets)
	jdPayload := ""
	if req.JDRequirements != nil {
		b, _ := json.Marshal(req.JDRequirements)
		jdPayload = string(b)
	} else if strings.TrimSpace(req.JDRawText) != "" {
		jdPayload = strings.TrimSpace(req.JDRawText)
	}

	systemPrompt := `你是零幻覺專業履歷編譯引擎。你只能從使用者提供的 allowedAssets 陣列中挑選並改寫履歷條目。
絕對紅線：
1. 每一條輸出項目都必須填寫 sourceAssetId，且該 ID 必須精確等於 allowedAssets 中某筆資產的 id。
2. 嚴禁捏造未出現在 allowedAssets 中的數據、專案、公司或職稱。
3. 僅輸出合法 JSON 物件：{ "items": [ { "sourceAssetId": "...", "section": "summary|experience|project|skill|cert", "heading": "...", "subheading": "...", "period": "...", "bullets": ["..."], "metrics": ["..."], "skills": ["..."] } ] }。`

	userPrompt := fmt.Sprintf(
		"目標平台：%s\n版型：%s\n目標角色：%s\n職缺需求：\n%s\n\n允許使用的已拍板職涯資產（白名單）：\n%s",
		req.TargetPlatform, req.LayoutVariant, targetRole, jdPayload, string(assetsPayload),
	)

	schema := map[string]interface{}{
		"type": "object",
		"properties": map[string]interface{}{
			"items": map[string]interface{}{
				"type": "array",
				"items": map[string]interface{}{
					"type": "object",
					"properties": map[string]interface{}{
						"sourceAssetId": map[string]interface{}{"type": "string"},
						"section":       map[string]interface{}{"type": "string", "enum": []string{"summary", "experience", "project", "skill", "cert"}},
						"heading":       map[string]interface{}{"type": "string"},
						"subheading":    map[string]interface{}{"type": "string"},
						"period":        map[string]interface{}{"type": "string"},
						"bullets":       map[string]interface{}{"type": "array", "items": map[string]interface{}{"type": "string"}},
						"metrics":       map[string]interface{}{"type": "array", "items": map[string]interface{}{"type": "string"}},
						"skills":        map[string]interface{}{"type": "array", "items": map[string]interface{}{"type": "string"}},
					},
					"required":             []string{"sourceAssetId", "section", "heading", "bullets"},
					"additionalProperties": false,
				},
			},
		},
		"required":             []string{"items"},
		"additionalProperties": false,
	}

	temp := 0.2
	res, err := s.bridge.ExecuteStructuredJSON(ctx, r, wsID, StructuredAIRequest{
		SystemPrompt: systemPrompt,
		UserPrompt:   userPrompt,
		SchemaName:   "grounded_resume_compile",
		JSONSchema:   schema,
		MaxTokens:    2400,
		Temperature:  &temp,
	})
	if err != nil {
		return nil, err
	}

	var parsed struct {
		Items         []CompiledResumeItem `json:"items"`
		SelectedItems []CompiledResumeItem `json:"selectedItems"`
	}
	if err := json.Unmarshal(res.RawJSON, &parsed); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrAIStructuredInvalidJSON, err)
	}
	if len(parsed.Items) > 0 {
		return parsed.Items, nil
	}
	return parsed.SelectedItems, nil
}

func compileDeterministicItems(assets []CareerAsset, jd *JDRequirements, targetRole string) []CompiledResumeItem {
	type scoredAsset struct {
		asset CareerAsset
		score int
	}
	keywords := make([]string, 0)
	if jd != nil {
		keywords = append(keywords, jd.MustHaveSkills...)
		keywords = append(keywords, jd.NiceToHaveSkills...)
		keywords = append(keywords, jd.Keywords...)
		if jd.Title != "" {
			keywords = append(keywords, jd.Title)
		}
	}
	if targetRole != "" {
		keywords = append(keywords, targetRole)
	}
	lowerKeywords := make([]string, 0, len(keywords))
	for _, kw := range keywords {
		if t := strings.ToLower(strings.TrimSpace(kw)); t != "" {
			lowerKeywords = append(lowerKeywords, t)
		}
	}

	scored := make([]scoredAsset, 0, len(assets))
	for _, a := range assets {
		if a.PrivacyTier == "private_only" {
			continue
		}
		haystack := strings.ToLower(strings.Join([]string{
			a.Title, a.Org, a.Role, a.Star.Situation, a.Star.Task, a.Star.Action, a.Star.Result,
			strings.Join(a.Skills, " "), strings.Join(a.Metrics, " "),
		}, " "))
		sc := 0
		for _, kw := range lowerKeywords {
			if strings.Contains(haystack, kw) {
				sc += 2
			}
		}
		if len(a.Metrics) > 0 {
			sc++
		}
		scored = append(scored, scoredAsset{asset: a, score: sc})
	}

	sort.SliceStable(scored, func(i, j int) bool {
		if scored[i].score != scored[j].score {
			return scored[i].score > scored[j].score
		}
		return scored[i].asset.UpdatedAt > scored[j].asset.UpdatedAt
	})

	items := make([]CompiledResumeItem, 0, len(scored))
	for _, sa := range scored {
		a := sa.asset
		items = append(items, CompiledResumeItem{
			ID:            "item-" + uuid.NewString(),
			SourceAssetID: a.ID,
			Section:       mapCategoryToSection(a.Category),
			Heading:       a.Title,
			Subheading:    formatAssetSubheading(a),
			Period:        formatAssetPeriod(a),
			Bullets:       buildDeterministicBullets(a),
			Metrics:       append([]string(nil), a.Metrics...),
			Skills:        append([]string(nil), a.Skills...),
		})
	}
	return normalizeCompiledItems(items)
}

func mapCategoryToSection(category string) string {
	switch category {
	case "experience", "project", "skill", "cert":
		return category
	default:
		return "project"
	}
}

func formatAssetSubheading(a CareerAsset) string {
	parts := make([]string, 0, 2)
	if a.Org != "" {
		parts = append(parts, a.Org)
	}
	if a.Role != "" {
		parts = append(parts, a.Role)
	}
	return strings.Join(parts, " · ")
}

func formatAssetPeriod(a CareerAsset) string {
	if a.StartISO == "" && a.EndISO == "" {
		return ""
	}
	if a.EndISO == "" {
		return a.StartISO + " ~ 至今"
	}
	if a.StartISO == "" {
		return a.EndISO
	}
	return a.StartISO + " ~ " + a.EndISO
}

func buildDeterministicBullets(a CareerAsset) []string {
	var bullets []string
	if a.Star.Action != "" && a.Star.Result != "" {
		bullets = append(bullets, a.Star.Action+"，"+a.Star.Result)
	} else {
		if a.Star.Action != "" {
			bullets = append(bullets, a.Star.Action)
		}
		if a.Star.Result != "" {
			bullets = append(bullets, a.Star.Result)
		}
	}
	if a.Star.Task != "" {
		bullets = append(bullets, a.Star.Task)
	}
	for _, m := range a.Metrics {
		if m != "" {
			bullets = append(bullets, "量化成果："+m)
		}
	}
	if len(bullets) == 0 && a.Star.Situation != "" {
		bullets = append(bullets, a.Star.Situation)
	}
	if len(bullets) == 0 {
		bullets = append(bullets, a.Title)
	}
	return normalizeStringSlice(bullets)
}

// ListTemplates 列出工作區全部履歷模板
func (s *Service) ListTemplates(wsID string) ([]ResumeTemplate, error) {
	store, err := s.getStore(wsID)
	if err != nil {
		return nil, err
	}
	return store.ListTemplates()
}

// CreateTemplate 手動建立履歷模板（阻擋引用 private_only 資產）
func (s *Service) CreateTemplate(wsID string, req ResumeTemplateRequest) (ResumeTemplate, error) {
	store, err := s.getStore(wsID)
	if err != nil {
		return ResumeTemplate{}, err
	}
	if err := s.verifyTemplateItemsPrivacy(store, req.SelectedItems); err != nil {
		return ResumeTemplate{}, err
	}
	tpl, err := store.CreateTemplate(ResumeTemplate{
		Name:           req.Name,
		Kind:           req.Kind,
		TargetPlatform: req.TargetPlatform,
		LayoutVariant:  req.LayoutVariant,
		JDURL:          req.JDURL,
		JDRawText:      req.JDRawText,
		JDRequirements: req.JDRequirements,
		SelectedItems:  req.SelectedItems,
	})
	if err != nil {
		return ResumeTemplate{}, err
	}
	store.ScheduleR2Backup()
	return tpl, nil
}

// UpdateTemplate 更新既有履歷模板（阻擋引用 private_only 資產）
func (s *Service) UpdateTemplate(wsID, tplID string, req ResumeTemplateRequest) (ResumeTemplate, error) {
	if strings.TrimSpace(tplID) == "" {
		return ResumeTemplate{}, fmt.Errorf("%w: 缺少 templateId", ErrInvalidInput)
	}
	store, err := s.getStore(wsID)
	if err != nil {
		return ResumeTemplate{}, err
	}
	if err := s.verifyTemplateItemsPrivacy(store, req.SelectedItems); err != nil {
		return ResumeTemplate{}, err
	}
	tpl, err := store.UpdateTemplate(tplID, ResumeTemplate{
		Name:           req.Name,
		Kind:           req.Kind,
		TargetPlatform: req.TargetPlatform,
		LayoutVariant:  req.LayoutVariant,
		JDURL:          req.JDURL,
		JDRawText:      req.JDRawText,
		JDRequirements: req.JDRequirements,
		SelectedItems:  req.SelectedItems,
	})
	if err != nil {
		return ResumeTemplate{}, err
	}
	store.ScheduleR2Backup()
	return tpl, nil
}

// DeleteTemplate 刪除指定履歷模板
func (s *Service) DeleteTemplate(wsID, tplID string) error {
	if strings.TrimSpace(tplID) == "" {
		return fmt.Errorf("%w: 缺少 templateId", ErrInvalidInput)
	}
	store, err := s.getStore(wsID)
	if err != nil {
		return err
	}
	if err := store.DeleteTemplate(tplID); err != nil {
		return err
	}
	store.ScheduleR2Backup()
	return nil
}

func (s *Service) verifyTemplateItemsPrivacy(store *VaultStore, items []CompiledResumeItem) error {
	if len(items) == 0 {
		return nil
	}
	ids := make([]string, 0, len(items))
	for _, it := range items {
		if id := strings.TrimSpace(it.SourceAssetID); id != "" {
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	hasPriv, err := store.HasPrivateAssetIDs(ids)
	if err != nil {
		return err
	}
	if hasPriv {
		return fmt.Errorf("%w: 履歷模板禁止納入 private_only 機密資產", ErrHallucinatedOutput)
	}
	return nil
}
