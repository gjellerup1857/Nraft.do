package careervault

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"nraft.do/backend/internal/model"
)

type mockStoreBridge struct {
	mu         sync.Mutex
	ownerEmail string
	r2Objects  map[string][]byte
	uploadCnt  atomic.Int32
}

func newMockStoreBridge(ownerEmail string) *mockStoreBridge {
	return &mockStoreBridge{
		ownerEmail: ownerEmail,
		r2Objects:  make(map[string][]byte),
	}
}

func (m *mockStoreBridge) ResolveWorkspaceID(r *http.Request) string               { return "" }
func (m *mockStoreBridge) IsPluginEnabled(wsID, pluginID string) bool              { return true }
func (m *mockStoreBridge) ResolveOwnerEmail(wsID string) string                    { return m.ownerEmail }
func (m *mockStoreBridge) ResolveWorkspaceRole(r *http.Request, wsID string) string { return "owner" }
func (m *mockStoreBridge) ResolveAIKeySource(r *http.Request, wsID string) string  { return KeySourceNone }
func (m *mockStoreBridge) HasWorkspaceBYOK(r *http.Request, wsID string) bool      { return false }
func (m *mockStoreBridge) ExecuteStructuredJSON(ctx context.Context, r *http.Request, wsID string, req StructuredAIRequest) (*StructuredAIResult, error) {
	return nil, ErrAIUnavailableManualOnly
}
func (m *mockStoreBridge) FetchSafePublicPage(ctx context.Context, rawURL string, maxBytes int64) ([]byte, string, int, error) {
	return nil, "", 0, ErrFetchBlockedUsePaste
}
func (m *mockStoreBridge) ReadDocSnapshot(wsID, docID string) (*model.Document, error) {
	return nil, os.ErrNotExist
}
func (m *mockStoreBridge) ListWorkspaceDocIDs(wsID string) ([]string, error) { return nil, nil }
func (m *mockStoreBridge) ReadWorkspaceAttachment(ctx context.Context, wsID, attachmentRef string, maxBytes int64) ([]byte, string, error) {
	return nil, "", os.ErrNotExist
}
func (m *mockStoreBridge) EnqueueR2Upload(jobKey string, fn func(ctx context.Context) error) {
	if fn != nil {
		_ = fn(context.Background())
	}
}
func (m *mockStoreBridge) PutR2Raw(ctx context.Context, key, contentType string, data []byte) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	cp := append([]byte(nil), data...)
	m.r2Objects[key] = cp
	m.uploadCnt.Add(1)
	return nil
}
func (m *mockStoreBridge) DownloadR2Raw(ctx context.Context, key string) ([]byte, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	data, ok := m.r2Objects[key]
	if !ok {
		return nil, os.ErrNotExist
	}
	return append([]byte(nil), data...), nil
}

func TestVaultStoreSixTablesCRUDAndFTS5(t *testing.T) {
	tmpDir := t.TempDir()
	reg := NewStoreRegistry(nil)
	defer reg.CloseAll()

	store, err := reg.Get(tmpDir, "ws-crud")
	if err != nil {
		t.Fatalf("open vault store failed: %v", err)
	}

	// 1. source_marks CRUD 與變更比對
	err = store.UpsertSourceMarksForDoc("doc-1", "Q4 支付系統週報", []SourceMark{
		{
			DocID:       "doc-1",
			BlockID:     "blk-1",
			DocTitle:    "Q4 支付系統週報",
			BlockType:   "paragraph",
			ContentText: "重構跨國支付閘道快取層，P99 延遲從 420ms 降至 85ms",
			ImageRefs:   []string{"att-11223344"},
			SourceHash:  "hash-v1",
			MarkedAt:    1765770000000,
		},
		{
			DocID:       "doc-1",
			BlockID:     "blk-2",
			DocTitle:    "Q4 支付系統週報",
			BlockType:   "paragraph",
			ContentText: "移除舊版批次排程",
			SourceHash:  "hash-b2",
			MarkedAt:    1765770001000,
		},
	}, false)
	if err != nil {
		t.Fatalf("upsert source_marks failed: %v", err)
	}

	marks, err := store.ListActiveSourceMarks()
	if err != nil || len(marks) != 2 {
		t.Fatalf("expected 2 active marks, got %d err=%v", len(marks), err)
	}
	if !marks[0].NeedsExtraction || !marks[1].NeedsExtraction {
		t.Fatalf("expected newly marked blocks to have needsExtraction=true")
	}

	// 2. asset_candidates 插入、忽略去重與拍板入庫
	candIgnored, err := store.InsertCandidate(AssetCandidate{
		SourceDocID:   "doc-1",
		SourceBlockID: "blk-2",
		SourceHash:    "hash-b2",
		DraftAsset: CareerAssetDraft{
			Category: "project",
			Title:    "舊版排程清理",
		},
	})
	if err != nil {
		t.Fatalf("insert candidate failed: %v", err)
	}
	if err := store.IgnoreCandidate(candIgnored.ID); err != nil {
		t.Fatalf("ignore candidate failed: %v", err)
	}
	ignored, err := store.HasIgnoredCandidateForHash("doc-1", "blk-2", "hash-b2")
	if err != nil || !ignored {
		t.Fatalf("expected ignored=true for same hash, got %v err=%v", ignored, err)
	}
	// 被忽略且原文未變動的區塊不應再標記 needsExtraction=true
	marksAfterIgnore, err := store.ListActiveSourceMarks()
	if err != nil {
		t.Fatalf("list marks failed: %v", err)
	}
	for _, m := range marksAfterIgnore {
		if m.BlockID == "blk-2" && m.NeedsExtraction {
			t.Fatalf("ignored block with unchanged sourceHash must have needsExtraction=false")
		}
	}

	candApprove, err := store.InsertCandidate(AssetCandidate{
		SourceDocID:   "doc-1",
		SourceBlockID: "blk-1",
		SourceHash:    "hash-v1",
		DraftAsset: CareerAssetDraft{
			Category:    "project",
			Org:         "星雲金融科技",
			Role:        "Staff Backend Engineer",
			Title:       "跨國支付閘道極速快取重構",
			StartISO:    "2026-01",
			EndISO:      "2026-06",
			Star:        STARPayload{Situation: "尖峰延遲過高", Task: "降低 P99 延遲", Action: "導入 Go 零配置記憶體池與分層快取", Result: "P99 由 420ms 降至 85ms"},
			Metrics:     []string{"P99 延遲降低 79.8%", "支援每秒 12,000 筆交易"},
			Skills:      []string{"Go", "Redis", "SQLite"},
			PrivacyTier: "public_ready",
		},
		FollowUpQuestion: "",
	})
	if err != nil {
		t.Fatalf("insert approve candidate failed: %v", err)
	}

	approvedAsset, err := store.ApproveCandidateTx(candApprove.ID, CareerAsset{
		Category:    candApprove.DraftAsset.Category,
		Org:         candApprove.DraftAsset.Org,
		Role:        candApprove.DraftAsset.Role,
		Title:       candApprove.DraftAsset.Title,
		StartISO:    candApprove.DraftAsset.StartISO,
		EndISO:      candApprove.DraftAsset.EndISO,
		Star:        candApprove.DraftAsset.Star,
		Metrics:     candApprove.DraftAsset.Metrics,
		Skills:      candApprove.DraftAsset.Skills,
		PrivacyTier: "public_ready",
	}, "初版拍板")
	if err != nil {
		t.Fatalf("approve candidate tx failed: %v", err)
	}
	if approvedAsset.TrustTier != "L2_logged" || approvedAsset.Evidence == nil || approvedAsset.Evidence.DocID != "doc-1" || approvedAsset.Evidence.BlockID != "blk-1" {
		t.Fatalf("expected L2_logged evidence for doc-1/blk-1, got trust=%q ev=%+v", approvedAsset.TrustTier, approvedAsset.Evidence)
	}

	// source_marks 的 last_extracted_hash 應已同步，needsExtraction 應變為 false
	blk1Mark, err := store.GetSourceMark("doc-1", "blk-1")
	if err != nil || blk1Mark.LastExtractedHash != "hash-v1" || blk1Mark.NeedsExtraction {
		t.Fatalf("expected blk-1 lastExtractedHash=hash-v1 and needsExtraction=false, got %+v err=%v", blk1Mark, err)
	}

	// 3. 手動建立一筆 private_only 資產以驗證 FTS5 中文子字串檢索、短詞查詢與隱私過濾
	privAsset, err := store.CreateAsset(CareerAsset{
		Category:    "experience",
		Org:         "機密內部專案",
		Role:        "Tech Lead",
		Title:       "年度營收核心結算引擎",
		Star:        STARPayload{Action: "重寫清算核心", Result: "年營收 8.5 億零差錯"},
		Metrics:     []string{"年營收 8.5 億"},
		Skills:      []string{"Go", "PostgreSQL"},
		PrivacyTier: "private_only",
	}, "手動建立機密資產")
	if err != nil {
		t.Fatalf("create private asset failed: %v", err)
	}

	// FTS5 trigram 中文 4 字子字串檢索：「支付閘道」
	foundChinese, err := store.ListAssets(AssetQueryFilter{Query: "支付閘道"})
	if err != nil || len(foundChinese) != 1 || foundChinese[0].ID != approvedAsset.ID {
		t.Fatalf("expected FTS5 trigram match '支付閘道' -> 1 asset, got %d err=%v", len(foundChinese), err)
	}
	// 短詞（<3 rune）檢索：「Go」與「營收」
	foundShortGo, err := store.ListAssets(AssetQueryFilter{Query: "Go"})
	if err != nil || len(foundShortGo) != 2 {
		t.Fatalf("expected short query 'Go' -> 2 assets, got %d err=%v", len(foundShortGo), err)
	}
	// viewer 硬排除 private_only
	foundViewer, err := store.ListAssets(AssetQueryFilter{Query: "Go", ExcludePriv: true})
	if err != nil || len(foundViewer) != 1 || foundViewer[0].ID != approvedAsset.ID {
		t.Fatalf("expected ExcludePriv to filter out private_only, got %+v err=%v", foundViewer, err)
	}
	// ListCompilableAssets 即使顯式指定 privAsset.ID 也絕不可回傳 private_only
	compilable, err := store.ListCompilableAssets([]string{privAsset.ID, approvedAsset.ID})
	if err != nil || len(compilable) != 1 || compilable[0].ID != approvedAsset.ID {
		t.Fatalf("ListCompilableAssets must hard-exclude private_only even when explicitly requested, got %+v err=%v", compilable, err)
	}

	// 4. 驗證 asset_revisions 資料庫級 append-only trigger（禁止 UPDATE/DELETE）
	revs, err := store.ListAssetRevisions(approvedAsset.ID)
	if err != nil || len(revs) != 1 {
		t.Fatalf("expected 1 revision, got %d err=%v", len(revs), err)
	}
	store.mu.Lock()
	_, updateRevErr := store.db.Exec(`UPDATE asset_revisions SET change_reason = 'tampered' WHERE revision_id = ?`, revs[0].RevisionID)
	_, deleteRevErr := store.db.Exec(`DELETE FROM asset_revisions WHERE revision_id = ?`, revs[0].RevisionID)
	store.mu.Unlock()
	if updateRevErr == nil || deleteRevErr == nil {
		t.Fatalf("expected append-only triggers to block UPDATE/DELETE on asset_revisions, got update=%v delete=%v", updateRevErr, deleteRevErr)
	}

	// 5. 軟刪除保留歷史快照，但自 FTS5 與 ListAssets 移除
	if err := store.SoftDeleteAsset(privAsset.ID); err != nil {
		t.Fatalf("soft delete failed: %v", err)
	}
	afterDel, err := store.ListAssets(AssetQueryFilter{Query: "結算引擎"})
	if err != nil || len(afterDel) != 0 {
		t.Fatalf("soft-deleted asset must not appear in FTS5 search, got %d err=%v", len(afterDel), err)
	}
	delRevs, err := store.ListAssetRevisions(privAsset.ID)
	if err != nil || len(delRevs) != 1 {
		t.Fatalf("soft delete must preserve asset_revisions history, got %d err=%v", len(delRevs), err)
	}

	// 6. resume_templates CRUD
	tpl, err := store.CreateTemplate(ResumeTemplate{
		Name:           "後端架構師常駐版",
		Kind:           "role_preset",
		TargetPlatform: "104",
		LayoutVariant:  "104_ats",
		SelectedItems: []CompiledResumeItem{
			{SourceAssetID: approvedAsset.ID, Section: "project", Heading: approvedAsset.Title, Bullets: []string{"P99 降低 79.8%"}},
		},
	})
	if err != nil {
		t.Fatalf("create template failed: %v", err)
	}
	tpl.Name = "後端架構師更新版"
	updatedTpl, err := store.UpdateTemplate(tpl.ID, tpl)
	if err != nil || updatedTpl.Name != "後端架構師更新版" {
		t.Fatalf("update template failed: %+v err=%v", updatedTpl, err)
	}
	tplList, err := store.ListTemplates()
	if err != nil || len(tplList) != 1 {
		t.Fatalf("list templates expected 1, got %d err=%v", len(tplList), err)
	}
	if err := store.DeleteTemplate(tpl.ID); err != nil {
		t.Fatalf("delete template failed: %v", err)
	}

	// 7. plugin_entitlement 基本讀寫
	ent, err := store.UpsertEntitlementRecord(EntitlementRecord{
		WorkspaceID:        "ws-crud",
		PlanTier:           "trial",
		ManagedCreditsLeft: 20,
		CreditsUsedTotal:   0,
	})
	if err != nil || ent.ManagedCreditsLeft != 20 {
		t.Fatalf("upsert entitlement failed: %+v err=%v", ent, err)
	}
}

func TestVaultStoreAppendOnlyRollback(t *testing.T) {
	tmpDir := t.TempDir()
	reg := NewStoreRegistry(nil)
	defer reg.CloseAll()

	store, err := reg.Get(tmpDir, "ws-rev")
	if err != nil {
		t.Fatalf("open store failed: %v", err)
	}

	v1, err := store.CreateAsset(CareerAsset{
		Category:    "project",
		Title:       "搜尋引擎重構 v1",
		Org:         "Alpha",
		Metrics:     []string{"查詢加速 2x"},
		Skills:      []string{"Go"},
		PrivacyTier: "public_ready",
	}, "建立初版")
	if err != nil {
		t.Fatalf("create v1 failed: %v", err)
	}
	v2, err := store.UpdateAsset(v1.ID, CareerAssetDraft{
		Category:    "project",
		Title:       "搜尋引擎重構 v2",
		Org:         "Alpha",
		Metrics:     []string{"查詢加速 5x"},
		Skills:      []string{"Go", "SQLite"},
		PrivacyTier: "public_ready",
	}, "更新數據為 5x")
	if err != nil || v2.Version != 2 {
		t.Fatalf("update v2 failed: %+v err=%v", v2, err)
	}
	v3, err := store.UpdateAsset(v1.ID, CareerAssetDraft{
		Category:    "project",
		Title:       "搜尋引擎重構 v3（誤改）",
		Org:         "Beta",
		Metrics:     []string{"誤填數據"},
		Skills:      []string{"Go"},
		PrivacyTier: "anonymized",
	}, "誤修改")
	if err != nil || v3.Version != 3 {
		t.Fatalf("update v3 failed: %+v err=%v", v3, err)
	}

	revsBefore, err := store.ListAssetRevisions(v1.ID)
	if err != nil || len(revsBefore) != 3 {
		t.Fatalf("expected 3 revisions before rollback, got %d err=%v", len(revsBefore), err)
	}
	// revsBefore 按 version DESC 排列，revsBefore[2] 為 v1
	v1Rev := revsBefore[2]
	if v1Rev.Version != 1 || v1Rev.Snapshot.Title != "搜尋引擎重構 v1" {
		t.Fatalf("unexpected v1 revision: %+v", v1Rev)
	}

	rolled, err := store.RollbackAssetToRevision(v1.ID, v1Rev.RevisionID)
	if err != nil {
		t.Fatalf("rollback failed: %v", err)
	}
	if rolled.Version != 4 {
		t.Fatalf("expected append-only rollback version=4, got %d", rolled.Version)
	}
	if rolled.Title != "搜尋引擎重構 v1" || rolled.Org != "Alpha" || len(rolled.Metrics) != 1 || rolled.Metrics[0] != "查詢加速 2x" {
		t.Fatalf("rolled back content mismatch: %+v", rolled)
	}

	revsAfter, err := store.ListAssetRevisions(v1.ID)
	if err != nil || len(revsAfter) != 4 {
		t.Fatalf("expected 4 immutable revisions after rollback, got %d err=%v", len(revsAfter), err)
	}
	if revsAfter[0].Version != 4 || !strings.Contains(revsAfter[0].ChangeReason, "回滾至 v1") {
		t.Fatalf("unexpected latest revision metadata: %+v", revsAfter[0])
	}
	if revsAfter[1].Version != 3 || revsAfter[2].Version != 2 || revsAfter[3].Version != 1 {
		t.Fatalf("historical revisions were unexpectedly mutated: %+v", revsAfter)
	}
}

func TestVaultStoreConcurrentReserveAndRefundCredits(t *testing.T) {
	tmpDir := t.TempDir()
	reg := NewStoreRegistry(nil)
	defer reg.CloseAll()

	store, err := reg.Get(tmpDir, "ws-credits")
	if err != nil {
		t.Fatalf("open store failed: %v", err)
	}
	if _, err := store.UpsertEntitlementRecord(EntitlementRecord{
		WorkspaceID:        "ws-credits",
		PlanTier:           "trial",
		ManagedCreditsLeft: 10,
		CreditsUsedTotal:   0,
	}); err != nil {
		t.Fatalf("seed credits failed: %v", err)
	}

	const workers = 30
	var successCnt atomic.Int32
	var insufficientCnt atomic.Int32
	var otherErrCnt atomic.Int32

	var wg sync.WaitGroup
	startCh := make(chan struct{})
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-startCh
			_, rErr := store.ReserveCredits(1)
			if rErr == nil {
				successCnt.Add(1)
			} else if rErr == ErrInsufficientCredits {
				insufficientCnt.Add(1)
			} else {
				otherErrCnt.Add(1)
			}
		}()
	}
	close(startCh)
	wg.Wait()

	if otherErrCnt.Load() != 0 {
		t.Fatalf("unexpected errors during concurrent ReserveCredits: %d", otherErrCnt.Load())
	}
	if successCnt.Load() != 10 || insufficientCnt.Load() != 20 {
		t.Fatalf("expected exactly 10 successes and 20 insufficient, got ok=%d insufficient=%d", successCnt.Load(), insufficientCnt.Load())
	}

	rec, err := store.GetEntitlementRecord()
	if err != nil {
		t.Fatalf("get entitlement failed: %v", err)
	}
	if rec.ManagedCreditsLeft != 0 || rec.CreditsUsedTotal != 10 {
		t.Fatalf("expected left=0 used=10, got left=%d used=%d", rec.ManagedCreditsLeft, rec.CreditsUsedTotal)
	}

	// 補償退還 3 點
	afterRefund, err := store.RefundCredits(3)
	if err != nil || afterRefund != 3 {
		t.Fatalf("expected refund remaining=3, got %d err=%v", afterRefund, err)
	}
	recAfter, _ := store.GetEntitlementRecord()
	if recAfter.ManagedCreditsLeft != 3 || recAfter.CreditsUsedTotal != 7 {
		t.Fatalf("expected left=3 used=7 after refund, got %+v", recAfter)
	}

	// 驗證 SQLite CHECK (managed_credits_left >= 0) 硬約束
	store.mu.Lock()
	_, negErr := store.db.Exec(`UPDATE plugin_entitlement SET managed_credits_left = -1 WHERE workspace_id = 'ws-credits'`)
	store.mu.Unlock()
	if negErr == nil {
		t.Fatalf("expected CHECK constraint to reject negative managed_credits_left")
	}
}

func TestStoreRegistryIdleTTLReclamation(t *testing.T) {
	tmpDir := t.TempDir()
	reg := NewStoreRegistry(nil, RegistryOptions{
		IdleTTL:       60 * time.Millisecond,
		SweepInterval: 20 * time.Millisecond,
	})
	defer reg.CloseAll()

	store, err := reg.Get(tmpDir, "ws-ttl")
	if err != nil {
		t.Fatalf("open store failed: %v", err)
	}
	created, err := store.CreateAsset(CareerAsset{
		Category:    "skill",
		Title:       "Go 併發與效能調校",
		PrivacyTier: "public_ready",
	}, "建立測試")
	if err != nil {
		t.Fatalf("create asset failed: %v", err)
	}
	if !reg.IsOpen(tmpDir, "ws-ttl") || reg.OpenCount() != 1 {
		t.Fatalf("expected ws-ttl open before idle TTL")
	}

	// 等待背景掃描器回收閒置連線
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if !reg.IsOpen(tmpDir, "ws-ttl") && reg.OpenCount() == 0 {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if reg.IsOpen(tmpDir, "ws-ttl") || reg.OpenCount() != 0 {
		t.Fatalf("expected idle connection to be reclaimed by TTL sweep, open=%v count=%d", reg.IsOpen(tmpDir, "ws-ttl"), reg.OpenCount())
	}

	// 再次存取可無痛重新開啟並讀回先前持久化資料
	reopened, err := reg.Get(tmpDir, "ws-ttl")
	if err != nil {
		t.Fatalf("reopen store after TTL failed: %v", err)
	}
	got, err := reopened.GetAsset(created.ID, false)
	if err != nil || got.Title != "Go 併發與效能調校" {
		t.Fatalf("expected persisted asset after TTL reopen, got %+v err=%v", got, err)
	}
}

func TestVaultStoreVacuumIntoR2BackupAndColdStartRestore(t *testing.T) {
	hotDir := t.TempDir()
	bridge := newMockStoreBridge("alice@example.com")
	regHot := NewStoreRegistry(bridge)
	defer regHot.CloseAll()

	storeHot, err := regHot.Get(hotDir, "ws-r2-sync")
	if err != nil {
		t.Fatalf("open hot store failed: %v", err)
	}
	if _, err := storeHot.UpsertEntitlementRecord(EntitlementRecord{
		WorkspaceID:        "ws-r2-sync",
		PlanTier:           "pro_managed",
		ManagedCreditsLeft: 88,
		CreditsUsedTotal:   12,
	}); err != nil {
		t.Fatalf("upsert entitlement failed: %v", err)
	}
	created, err := storeHot.CreateAsset(CareerAsset{
		Category:    "project",
		Org:         "CloudCorp",
		Title:       "分散式快取高可用架構",
		Metrics:     []string{"可用性 99.99%"},
		Skills:      []string{"Go", "Cloudflare"},
		PrivacyTier: "public_ready",
	}, "初始化備份測試資產")
	if err != nil {
		t.Fatalf("create asset failed: %v", err)
	}

	// 執行 VACUUM INTO 一致性備份上傳至 Mock R2
	storeHot.ScheduleR2Backup()

	expectedKey := VaultR2Key("alice@example.com", "ws-r2-sync")
	if expectedKey != "users/alice@example.com/workspaces/ws-r2-sync/plugins/career-asset-vault/vault.sqlite" {
		t.Fatalf("unexpected R2 key: %s", expectedKey)
	}
	uploadedBytes, err := bridge.DownloadR2Raw(context.Background(), expectedKey)
	if err != nil || !hasValidSQLiteHeaderBytes(uploadedBytes) {
		t.Fatalf("expected valid SQLite bytes in Mock R2, len=%d err=%v", len(uploadedBytes), err)
	}

	// 確認本地插件目錄無殘留 vault.backup-*.sqlite 暫存檔
	pluginDir := filepath.Dir(VaultDBPath(hotDir, "ws-r2-sync"))
	entries, _ := os.ReadDir(pluginDir)
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "vault.backup-") {
			t.Fatalf("temporary VACUUM INTO backup file leaked on disk: %s", e.Name())
		}
	}

	// 模擬冷啟動（全新空本地目錄，僅從 Mock R2 回源還原）
	coldDir := t.TempDir()
	regCold := NewStoreRegistry(bridge)
	defer regCold.CloseAll()

	storeCold, err := regCold.Get(coldDir, "ws-r2-sync")
	if err != nil {
		t.Fatalf("cold start store open failed: %v", err)
	}
	restoredAsset, err := storeCold.GetAsset(created.ID, false)
	if err != nil || restoredAsset.Title != "分散式快取高可用架構" {
		t.Fatalf("expected asset restored from R2 on cold start, got %+v err=%v", restoredAsset, err)
	}
	restoredEnt, err := storeCold.GetEntitlementRecord()
	if err != nil || restoredEnt.ManagedCreditsLeft != 88 || restoredEnt.PlanTier != "pro_managed" {
		t.Fatalf("expected entitlement restored from R2, got %+v err=%v", restoredEnt, err)
	}
	revs, err := storeCold.ListAssetRevisions(created.ID)
	if err != nil || len(revs) != 1 {
		t.Fatalf("expected revision restored from R2, got %d err=%v", len(revs), err)
	}

	// 模擬 R2 上存有非 SQLite 毀損檔案：冷啟動應拒絕該檔並乾淨初始化空庫不報錯
	corruptDir := t.TempDir()
	corruptBridge := newMockStoreBridge("bob@example.com")
	_ = corruptBridge.PutR2Raw(context.Background(), VaultR2Key("bob@example.com", "ws-corrupt"), "application/octet-stream", []byte("not-a-sqlite-file"))
	regCorrupt := NewStoreRegistry(corruptBridge)
	defer regCorrupt.CloseAll()

	storeCorrupt, err := regCorrupt.Get(corruptDir, "ws-corrupt")
	if err != nil {
		t.Fatalf("expected graceful empty init when R2 object has invalid header, got err=%v", err)
	}
	listEmpty, err := storeCorrupt.ListAssets(AssetQueryFilter{})
	if err != nil || len(listEmpty) != 0 {
		t.Fatalf("expected 0 assets in cleanly initialized store, got %d err=%v", len(listEmpty), err)
	}
}
