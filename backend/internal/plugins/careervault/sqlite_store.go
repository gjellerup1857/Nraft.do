package careervault

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	_ "modernc.org/sqlite"
)

const (
	currentVaultSchemaVersion = 1
	defaultIdleTTL            = 10 * time.Minute
	defaultSweepInterval      = 2 * time.Minute
)

var sqliteMagicHeader = []byte("SQLite format 3\x00")

// RegistryOptions 設定 StoreRegistry 的閒置回收 TTL、掃描間隔與時鐘函式（便於單元測試加速驗證）
type RegistryOptions struct {
	IdleTTL       time.Duration
	SweepInterval time.Duration
	NowFunc       func() time.Time
}

// StoreRegistry 管理全進程內所有工作區的 vault.sqlite 連線與閒置自動回收
type StoreRegistry struct {
	bridge        HostBridge
	idleTTL       time.Duration
	sweepInterval time.Duration
	nowFunc       func() time.Time

	mu      sync.Mutex
	stores  map[string]*VaultStore
	closed  bool
	stopCh  chan struct{}
	stopped chan struct{}
}

// NewStoreRegistry 建立職涯資產庫獨立 SQLite 連線註冊表並啟動背景閒置連線回收器
func NewStoreRegistry(bridge HostBridge, opts ...RegistryOptions) *StoreRegistry {
	idleTTL := defaultIdleTTL
	sweepInterval := defaultSweepInterval
	nowFunc := time.Now
	if len(opts) > 0 {
		o := opts[0]
		if o.IdleTTL > 0 {
			idleTTL = o.IdleTTL
		}
		if o.SweepInterval > 0 {
			sweepInterval = o.SweepInterval
		}
		if o.NowFunc != nil {
			nowFunc = o.NowFunc
		}
	}

	r := &StoreRegistry{
		bridge:        bridge,
		idleTTL:       idleTTL,
		sweepInterval: sweepInterval,
		nowFunc:       nowFunc,
		stores:        make(map[string]*VaultStore),
		stopCh:        make(chan struct{}),
		stopped:       make(chan struct{}),
	}
	go r.sweepLoop()
	return r
}

func storeRegistryKey(dataDir, wsID string) string {
	return filepath.Clean(dataDir) + "::" + wsID
}

// VaultDBPath 回傳指定工作區獨立插件 SQLite 的磁碟路徑
func VaultDBPath(dataDir, wsID string) string {
	return filepath.Join(dataDir, "workspaces", wsID, "plugins", PluginID, "vault.sqlite")
}

// VaultR2Key 回傳指定工作區 vault.sqlite 於 Cloudflare R2 的標準隔離鍵值（與 DeleteWorkspace 前綴一致）
func VaultR2Key(ownerEmail, wsID string) string {
	return fmt.Sprintf("users/%s/workspaces/%s/plugins/%s/vault.sqlite", sanitizeEmailKey(ownerEmail), sanitizeSlug(wsID), PluginID)
}

func (r *StoreRegistry) sweepLoop() {
	defer close(r.stopped)
	ticker := time.NewTicker(r.sweepInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ticker.C:
			r.SweepIdle()
		case <-r.stopCh:
			return
		}
	}
}

// SweepIdle 掃描並關閉超過 idleTTL 未存取的 vault.sqlite 連線以節省記憶體
func (r *StoreRegistry) SweepIdle() int {
	now := r.nowFunc()
	var evicted []*VaultStore

	r.mu.Lock()
	for k, s := range r.stores {
		lastNs := s.lastAccessNs.Load()
		if lastNs > 0 && now.Sub(time.Unix(0, lastNs)) >= r.idleTTL {
			delete(r.stores, k)
			evicted = append(evicted, s)
		}
	}
	r.mu.Unlock()

	for _, s := range evicted {
		s.closeConnectionOnly()
	}
	return len(evicted)
}

// Get 取得（必要時開啟或由 R2 冷啟動回源還原）指定工作區的 VaultStore
func (r *StoreRegistry) Get(dataDir, wsID string) (*VaultStore, error) {
	if strings.TrimSpace(dataDir) == "" || !isSafeIdentifier(wsID) {
		return nil, fmt.Errorf("%w: 無效的資料目錄或工作區識別碼", ErrInvalidInput)
	}
	key := storeRegistryKey(dataDir, wsID)

	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return nil, errors.New("career vault store registry is closed")
	}
	s, ok := r.stores[key]
	if !ok {
		s = &VaultStore{
			dataDir: filepath.Clean(dataDir),
			wsID:    wsID,
			dbPath:  VaultDBPath(dataDir, wsID),
			bridge:  r.bridge,
			nowFunc: r.nowFunc,
		}
		s.touch()
		r.stores[key] = s
	} else {
		s.touch()
	}
	r.mu.Unlock()

	if err := s.ensureReady(); err != nil {
		return nil, err
	}
	s.touch()
	return s, nil
}

// HasLocalOrOpenStore 檢查工作區是否已有開啟連線或磁碟上已存在 vault.sqlite（供唯讀查詢免建空庫）
func (r *StoreRegistry) HasLocalOrOpenStore(dataDir, wsID string) bool {
	if strings.TrimSpace(dataDir) == "" || !isSafeIdentifier(wsID) {
		return false
	}
	key := storeRegistryKey(dataDir, wsID)
	r.mu.Lock()
	_, open := r.stores[key]
	r.mu.Unlock()
	if open {
		return true
	}
	_, err := os.Stat(VaultDBPath(dataDir, wsID))
	return err == nil
}

// IsOpen 回報指定工作區的 vault.sqlite 目前是否於 Registry 中維持開啟狀態
func (r *StoreRegistry) IsOpen(dataDir, wsID string) bool {
	key := storeRegistryKey(dataDir, wsID)
	r.mu.Lock()
	s, ok := r.stores[key]
	r.mu.Unlock()
	if !ok || s == nil {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.db != nil && !s.closed
}

// OpenCount 回傳目前開啟中的工作區連線數量
func (r *StoreRegistry) OpenCount() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.stores)
}

// CloseWorkspace 永久關閉指定工作區的 vault.sqlite 句柄並自註冊表移除（供 DeleteWorkspace 刪除前呼叫）
func (r *StoreRegistry) CloseWorkspace(dataDir, wsID string) {
	key := storeRegistryKey(dataDir, wsID)
	r.mu.Lock()
	s, ok := r.stores[key]
	if ok {
		delete(r.stores, key)
	}
	r.mu.Unlock()

	if ok && s != nil {
		s.Close()
	}
}

// CloseAll 優雅停機時停止閒置掃描器並關閉全部已開啟的 vault.sqlite 連線
func (r *StoreRegistry) CloseAll() {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return
	}
	r.closed = true
	all := make([]*VaultStore, 0, len(r.stores))
	for k, s := range r.stores {
		all = append(all, s)
		delete(r.stores, k)
	}
	close(r.stopCh)
	r.mu.Unlock()

	<-r.stopped
	for _, s := range all {
		s.Close()
	}
}

// VaultStore 封裝單一工作區的獨立 vault.sqlite 實例與交易操作
type VaultStore struct {
	dataDir string
	wsID    string
	dbPath  string
	bridge  HostBridge
	nowFunc func() time.Time

	lastAccessNs atomic.Int64

	mu       sync.Mutex
	db       *sql.DB
	fileInfo os.FileInfo
	closed   bool
}

func (s *VaultStore) touch() {
	now := time.Now()
	if s.nowFunc != nil {
		now = s.nowFunc()
	}
	s.lastAccessNs.Store(now.UnixNano())
}

func (s *VaultStore) nowMillis() int64 {
	if s.nowFunc != nil {
		return s.nowFunc().UnixMilli()
	}
	return time.Now().UnixMilli()
}

// Close 永久關閉連線（標記 closed 防止背景 R2 備份於刪除工作區後復活檔案）
func (s *VaultStore) Close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closed = true
	if s.db != nil {
		_ = s.db.Close()
		s.db = nil
		s.fileInfo = nil
	}
}

// closeConnectionOnly 僅因閒置 TTL 釋放檔案句柄，不阻斷後續重新開啟
func (s *VaultStore) closeConnectionOnly() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.db != nil {
		_ = s.db.Close()
		s.db = nil
		s.fileInfo = nil
	}
}

func hasValidSQLiteHeaderBytes(data []byte) bool {
	return len(data) >= len(sqliteMagicHeader) && bytes.Equal(data[:len(sqliteMagicHeader)], sqliteMagicHeader)
}

func hasValidSQLiteHeaderFile(path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	buf := make([]byte, len(sqliteMagicHeader))
	n, err := f.Read(buf)
	if err != nil || n < len(sqliteMagicHeader) {
		return false
	}
	return bytes.Equal(buf, sqliteMagicHeader)
}

func removeSQLiteSidecars(dbPath string) {
	_ = os.Remove(dbPath)
	_ = os.Remove(dbPath + "-wal")
	_ = os.Remove(dbPath + "-shm")
	_ = os.Remove(dbPath + "-journal")
}

func writeBytesAtomic(destPath string, data []byte) error {
	dir := filepath.Dir(destPath)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	tmpPath := fmt.Sprintf("%s.tmp-%d-%s", destPath, time.Now().UnixNano(), uuid.NewString()[:8])
	if err := os.WriteFile(tmpPath, data, 0600); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if err := os.Rename(tmpPath, destPath); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return nil
}

func (s *VaultStore) ensureReady() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.ensureReadyLocked()
}

func (s *VaultStore) ensureReadyLocked() error {
	if s.closed {
		return errors.New("career vault store is closed")
	}
	if s.db != nil {
		fi, statErr := os.Stat(s.dbPath)
		if statErr == nil && s.fileInfo != nil && os.SameFile(fi, s.fileInfo) && hasValidSQLiteHeaderFile(s.dbPath) {
			return nil
		}
		_ = s.db.Close()
		s.db = nil
		s.fileInfo = nil
	}

	dir := filepath.Dir(s.dbPath)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return fmt.Errorf("建立插件沙箱目錄失敗: %w", err)
	}

	// 冷啟動本機無檔時，先嘗試自 Cloudflare R2 回源下載並驗證 SQLite magic header
	if _, statErr := os.Stat(s.dbPath); os.IsNotExist(statErr) {
		s.tryRestoreFromR2Locked()
	}

	if _, statErr := os.Stat(s.dbPath); statErr == nil {
		if !hasValidSQLiteHeaderFile(s.dbPath) {
			log.Printf("[CareerVaultStore] 偵測到 %s 標頭無效，移除並重新初始化", s.dbPath)
			removeSQLiteSidecars(s.dbPath)
		} else {
			db, err := openVaultSQLiteDB(s.dbPath)
			if err == nil {
				if healthy, reason := checkVaultSQLiteHealth(db); healthy {
					if initErr := initVaultSchema(db); initErr == nil {
						s.db = db
						s.fileInfo, _ = os.Stat(s.dbPath)
						return nil
					}
				} else {
					log.Printf("[CareerVaultStore] %s 健康檢查未通過 (%s)，重新初始化", s.dbPath, reason)
				}
				_ = db.Close()
			}
			removeSQLiteSidecars(s.dbPath)
		}
	}

	db, err := openVaultSQLiteDB(s.dbPath)
	if err != nil {
		return fmt.Errorf("開啟 vault.sqlite 失敗: %w", err)
	}
	if err := initVaultSchema(db); err != nil {
		_ = db.Close()
		removeSQLiteSidecars(s.dbPath)
		return fmt.Errorf("初始化 vault.sqlite Schema 失敗: %w", err)
	}
	s.db = db
	s.fileInfo, _ = os.Stat(s.dbPath)
	return nil
}

func (s *VaultStore) tryRestoreFromR2Locked() {
	if s.bridge == nil {
		return
	}
	ownerEmail := strings.TrimSpace(s.bridge.ResolveOwnerEmail(s.wsID))
	if ownerEmail == "" || isOrphanEmail(ownerEmail) {
		return
	}
	r2Key := VaultR2Key(ownerEmail, s.wsID)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	rawBytes, err := s.bridge.DownloadR2Raw(ctx, r2Key)
	if err != nil || len(rawBytes) == 0 {
		return
	}
	if !hasValidSQLiteHeaderBytes(rawBytes) {
		log.Printf("[CareerVaultStore] R2 遠端備份 %s 非合法 SQLite 標頭，略過回源", r2Key)
		return
	}
	if err := writeBytesAtomic(s.dbPath, rawBytes); err != nil {
		log.Printf("[CareerVaultStore] 寫入 R2 回源檔案 %s 失敗: %v", s.dbPath, err)
		return
	}
	log.Printf("[CareerVaultStore] 已自 Cloudflare R2 成功冷啟動還原 %s (%d bytes)", r2Key, len(rawBytes))
}

func openVaultSQLiteDB(dbPath string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	pragmas := []string{
		"PRAGMA journal_mode = WAL;",
		"PRAGMA synchronous = NORMAL;",
		"PRAGMA busy_timeout = 5000;",
		"PRAGMA temp_store = MEMORY;",
		"PRAGMA foreign_keys = ON;",
	}
	for _, p := range pragmas {
		if _, err := db.Exec(p); err != nil {
			_ = db.Close()
			return nil, fmt.Errorf("exec %s failed: %w", p, err)
		}
	}
	return db, nil
}

func checkVaultSQLiteHealth(db *sql.DB) (bool, string) {
	var checkRes string
	if err := db.QueryRow("PRAGMA quick_check;").Scan(&checkRes); err != nil {
		return false, fmt.Sprintf("quick_check error: %v", err)
	}
	if strings.ToLower(strings.TrimSpace(checkRes)) != "ok" {
		return false, fmt.Sprintf("quick_check=%s", checkRes)
	}
	return true, ""
}

func initVaultSchema(db *sql.DB) error {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS schema_meta (
			key   TEXT PRIMARY KEY,
			value TEXT NOT NULL
		);`,
		`CREATE TABLE IF NOT EXISTS source_marks (
			doc_id              TEXT NOT NULL,
			block_id            TEXT NOT NULL,
			doc_title           TEXT NOT NULL DEFAULT '',
			block_type          TEXT NOT NULL DEFAULT 'paragraph',
			content_text        TEXT NOT NULL DEFAULT '',
			image_refs_json     TEXT NOT NULL DEFAULT '[]',
			source_hash         TEXT NOT NULL DEFAULT '',
			marked_at           INTEGER NOT NULL DEFAULT 0,
			last_extracted_hash TEXT NOT NULL DEFAULT '',
			status              TEXT NOT NULL DEFAULT 'active',
			PRIMARY KEY (doc_id, block_id)
		);`,
		`CREATE INDEX IF NOT EXISTS idx_source_marks_status ON source_marks(status, marked_at DESC);`,
		`CREATE TABLE IF NOT EXISTS asset_candidates (
			id                 TEXT PRIMARY KEY,
			source_doc_id      TEXT NOT NULL DEFAULT '',
			source_block_id    TEXT NOT NULL DEFAULT '',
			source_hash        TEXT NOT NULL DEFAULT '',
			draft_asset_json   TEXT NOT NULL,
			follow_up_question TEXT NOT NULL DEFAULT '',
			status             TEXT NOT NULL DEFAULT 'pending',
			created_at         INTEGER NOT NULL,
			updated_at         INTEGER NOT NULL
		);`,
		`CREATE INDEX IF NOT EXISTS idx_candidates_source ON asset_candidates(source_doc_id, source_block_id, source_hash);`,
		`CREATE INDEX IF NOT EXISTS idx_candidates_status ON asset_candidates(status, updated_at DESC);`,
		`CREATE TABLE IF NOT EXISTS career_assets (
			id            TEXT PRIMARY KEY,
			category      TEXT NOT NULL,
			org           TEXT NOT NULL DEFAULT '',
			role          TEXT NOT NULL DEFAULT '',
			title         TEXT NOT NULL,
			start_iso     TEXT NOT NULL DEFAULT '',
			end_iso       TEXT NOT NULL DEFAULT '',
			star_json     TEXT NOT NULL DEFAULT '{}',
			metrics_json  TEXT NOT NULL DEFAULT '[]',
			skills_json   TEXT NOT NULL DEFAULT '[]',
			privacy_tier  TEXT NOT NULL DEFAULT 'anonymized',
			trust_tier    TEXT NOT NULL DEFAULT 'L1_self',
			evidence_json TEXT NOT NULL DEFAULT '',
			version       INTEGER NOT NULL DEFAULT 1,
			created_at    INTEGER NOT NULL,
			updated_at    INTEGER NOT NULL,
			deleted_at    INTEGER NOT NULL DEFAULT 0
		);`,
		`CREATE INDEX IF NOT EXISTS idx_assets_active ON career_assets(deleted_at, privacy_tier, category, updated_at DESC);`,
		`CREATE VIRTUAL TABLE IF NOT EXISTS career_assets_fts USING fts5(
			asset_id UNINDEXED,
			title,
			org,
			role,
			star_text,
			metrics_text,
			skills_text,
			tokenize='trigram'
		);`,
		`CREATE TABLE IF NOT EXISTS asset_revisions (
			revision_id   TEXT PRIMARY KEY,
			asset_id      TEXT NOT NULL,
			version       INTEGER NOT NULL,
			snapshot_json TEXT NOT NULL,
			change_reason TEXT NOT NULL DEFAULT '',
			created_at    INTEGER NOT NULL
		);`,
		`CREATE INDEX IF NOT EXISTS idx_revisions_asset ON asset_revisions(asset_id, version DESC);`,
		`CREATE TRIGGER IF NOT EXISTS trg_asset_revisions_no_update
		BEFORE UPDATE ON asset_revisions
		BEGIN
			SELECT RAISE(ABORT, 'asset_revisions is append-only');
		END;`,
		`CREATE TRIGGER IF NOT EXISTS trg_asset_revisions_no_delete
		BEFORE DELETE ON asset_revisions
		BEGIN
			SELECT RAISE(ABORT, 'asset_revisions is append-only');
		END;`,
		`CREATE TABLE IF NOT EXISTS resume_templates (
			id                   TEXT PRIMARY KEY,
			name                 TEXT NOT NULL,
			kind                 TEXT NOT NULL DEFAULT 'role_preset',
			target_platform      TEXT NOT NULL DEFAULT 'ats_pdf',
			jd_url               TEXT NOT NULL DEFAULT '',
			jd_raw_text          TEXT NOT NULL DEFAULT '',
			jd_requirements_json TEXT NOT NULL DEFAULT '',
			selected_items_json  TEXT NOT NULL DEFAULT '[]',
			layout_variant       TEXT NOT NULL DEFAULT '104_ats',
			created_at           INTEGER NOT NULL,
			updated_at           INTEGER NOT NULL
		);`,
		`CREATE INDEX IF NOT EXISTS idx_templates_updated ON resume_templates(updated_at DESC);`,
		`CREATE TABLE IF NOT EXISTS plugin_entitlement (
			workspace_id         TEXT PRIMARY KEY,
			plan_tier            TEXT NOT NULL DEFAULT 'none',
			managed_credits_left INTEGER NOT NULL DEFAULT 0 CHECK (managed_credits_left >= 0),
			credits_used_total   INTEGER NOT NULL DEFAULT 0 CHECK (credits_used_total >= 0),
			last_scan_cursor_ms  INTEGER NOT NULL DEFAULT 0,
			updated_at           INTEGER NOT NULL DEFAULT 0
		);`,
	}

	for _, stmt := range stmts {
		if _, err := db.Exec(stmt); err != nil {
			return fmt.Errorf("init schema failed (%s): %w", stmt[:minInt(len(stmt), 60)], err)
		}
	}
	if _, err := db.Exec(
		`INSERT INTO schema_meta(key, value) VALUES('schema_version', ?)
		 ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
		fmt.Sprintf("%d", currentVaultSchemaVersion),
	); err != nil {
		return err
	}
	return nil
}

// ScheduleR2Backup 將 VACUUM INTO 一致性備份任務提交至宿主 Write-Behind 佇列（同工作區自動去重）
func (s *VaultStore) ScheduleR2Backup() {
	if s == nil || s.bridge == nil {
		return
	}
	ownerEmail := strings.TrimSpace(s.bridge.ResolveOwnerEmail(s.wsID))
	if ownerEmail == "" || isOrphanEmail(ownerEmail) {
		return
	}
	s.bridge.EnqueueR2Upload("plugin:career-vault:"+s.wsID, func(ctx context.Context) error {
		return s.BackupToR2(ctx)
	})
}

// BackupToR2 執行 SQLite VACUUM INTO 產出無 WAL 單檔一致性快照，上傳至 R2 後立即移除暫存檔
func (s *VaultStore) BackupToR2(ctx context.Context) error {
	if s == nil || s.bridge == nil {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	ownerEmail := strings.TrimSpace(s.bridge.ResolveOwnerEmail(s.wsID))
	if ownerEmail == "" || isOrphanEmail(ownerEmail) {
		return nil
	}

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil
	}
	if err := s.ensureReadyLocked(); err != nil {
		s.mu.Unlock()
		return err
	}

	tmpPath := filepath.Join(
		filepath.Dir(s.dbPath),
		fmt.Sprintf("vault.backup-%d-%s.sqlite", time.Now().UnixNano(), uuid.NewString()[:8]),
	)
	_, vacuumErr := s.db.ExecContext(ctx, "VACUUM INTO ?", tmpPath)
	if vacuumErr != nil {
		removeSQLiteSidecars(tmpPath)
		s.mu.Unlock()
		return fmt.Errorf("VACUUM INTO 產出一致性快照失敗: %w", vacuumErr)
	}

	snapshotBytes, readErr := os.ReadFile(tmpPath)
	removeSQLiteSidecars(tmpPath)
	s.mu.Unlock()

	if readErr != nil {
		return fmt.Errorf("讀取一致性快照暫存檔失敗: %w", readErr)
	}
	if !hasValidSQLiteHeaderBytes(snapshotBytes) {
		return errors.New("一致性快照標頭驗證失敗")
	}

	r2Key := VaultR2Key(ownerEmail, s.wsID)
	return s.bridge.PutR2Raw(ctx, r2Key, "application/x-sqlite3", snapshotBytes)
}

// ---------------------------------------------------------------------------
// 1. source_marks 操作
// ---------------------------------------------------------------------------

// UpsertSourceMarksForDoc 同步單篇文件中的所有職涯標記區塊（移除該文檔已取消或刪除的標記）
func (s *VaultStore) UpsertSourceMarksForDoc(docID, docTitle string, marks []SourceMark, docDeleted bool) error {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return err
	}

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if docDeleted || len(marks) == 0 {
		if _, err := tx.Exec(`UPDATE source_marks SET status = 'removed' WHERE doc_id = ? AND status != 'removed'`, docID); err != nil {
			return err
		}
		return tx.Commit()
	}

	activeBlockIDs := make(map[string]bool, len(marks))
	for _, m := range marks {
		activeBlockIDs[m.BlockID] = true
		refs := m.ImageRefs
		if refs == nil {
			refs = []string{}
		}
		refsJSON, _ := json.Marshal(refs)
		title := m.DocTitle
		if title == "" {
			title = docTitle
		}
		blockType := m.BlockType
		if blockType == "" {
			blockType = "paragraph"
		}
		if _, err := tx.Exec(`
			INSERT INTO source_marks (
				doc_id, block_id, doc_title, block_type, content_text, image_refs_json,
				source_hash, marked_at, last_extracted_hash, status
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', 'active')
			ON CONFLICT(doc_id, block_id) DO UPDATE SET
				doc_title       = excluded.doc_title,
				block_type      = excluded.block_type,
				content_text    = excluded.content_text,
				image_refs_json = excluded.image_refs_json,
				source_hash     = excluded.source_hash,
				marked_at       = CASE WHEN excluded.marked_at > 0 THEN excluded.marked_at ELSE source_marks.marked_at END,
				status          = 'active'
		`, docID, m.BlockID, title, blockType, m.ContentText, string(refsJSON), m.SourceHash, m.MarkedAt); err != nil {
			return err
		}
	}

	// 將同一文件內已取消標記的區塊標記為 removed
	rows, err := tx.Query(`SELECT block_id FROM source_marks WHERE doc_id = ? AND status = 'active'`, docID)
	if err != nil {
		return err
	}
	var staleBlocks []string
	for rows.Next() {
		var bid string
		if scanErr := rows.Scan(&bid); scanErr == nil && !activeBlockIDs[bid] {
			staleBlocks = append(staleBlocks, bid)
		}
	}
	_ = rows.Close()

	for _, bid := range staleBlocks {
		if _, err := tx.Exec(`UPDATE source_marks SET status = 'removed' WHERE doc_id = ? AND block_id = ?`, docID, bid); err != nil {
			return err
		}
	}

	return tx.Commit()
}

// MarkMissingDocsRemoved 將重掃後已不存在於工作區磁碟的文件標記全部改為 removed
func (s *VaultStore) MarkMissingDocsRemoved(existingDocIDs map[string]bool) error {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return err
	}

	rows, err := s.db.Query(`SELECT DISTINCT doc_id FROM source_marks WHERE status = 'active'`)
	if err != nil {
		return err
	}
	var missing []string
	for rows.Next() {
		var did string
		if scanErr := rows.Scan(&did); scanErr == nil && !existingDocIDs[did] {
			missing = append(missing, did)
		}
	}
	_ = rows.Close()

	if len(missing) == 0 {
		return nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	for _, did := range missing {
		if _, err := tx.Exec(`UPDATE source_marks SET status = 'removed' WHERE doc_id = ?`, did); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// ListActiveSourceMarks 列出所有活躍的標記素材，並結合 ignored 雜湊判定 needsExtraction
func (s *VaultStore) ListActiveSourceMarks() ([]SourceMark, error) {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return nil, err
	}

	// 預查已忽略雜湊集合，確保已被忽略且原文未變動的區塊不預設勾選
	ignoredKeys := make(map[string]bool)
	igRows, err := s.db.Query(`SELECT source_doc_id, source_block_id, source_hash FROM asset_candidates WHERE status = 'ignored'`)
	if err == nil {
		for igRows.Next() {
			var d, b, h string
			if igRows.Scan(&d, &b, &h) == nil {
				ignoredKeys[d+"\x00"+b+"\x00"+h] = true
			}
		}
		_ = igRows.Close()
	}

	rows, err := s.db.Query(`
		SELECT doc_id, block_id, doc_title, block_type, content_text, image_refs_json,
		       source_hash, marked_at, last_extracted_hash, status
		FROM source_marks
		WHERE status = 'active'
		ORDER BY marked_at DESC, doc_id ASC, block_id ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]SourceMark, 0)
	for rows.Next() {
		var m SourceMark
		var imgJSON string
		if err := rows.Scan(
			&m.DocID, &m.BlockID, &m.DocTitle, &m.BlockType, &m.ContentText, &imgJSON,
			&m.SourceHash, &m.MarkedAt, &m.LastExtractedHash, &m.Status,
		); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(imgJSON), &m.ImageRefs)
		if m.ImageRefs == nil {
			m.ImageRefs = []string{}
		}
		alreadyExtracted := m.LastExtractedHash != "" && m.LastExtractedHash == m.SourceHash
		isIgnored := ignoredKeys[m.DocID+"\x00"+m.BlockID+"\x00"+m.SourceHash]
		m.NeedsExtraction = !alreadyExtracted && !isIgnored
		out = append(out, m)
	}
	return out, rows.Err()
}

// GetSourceMark 查詢單一標記區塊
func (s *VaultStore) GetSourceMark(docID, blockID string) (*SourceMark, error) {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return nil, err
	}

	var m SourceMark
	var imgJSON string
	err := s.db.QueryRow(`
		SELECT doc_id, block_id, doc_title, block_type, content_text, image_refs_json,
		       source_hash, marked_at, last_extracted_hash, status
		FROM source_marks
		WHERE doc_id = ? AND block_id = ?
	`, docID, blockID).Scan(
		&m.DocID, &m.BlockID, &m.DocTitle, &m.BlockType, &m.ContentText, &imgJSON,
		&m.SourceHash, &m.MarkedAt, &m.LastExtractedHash, &m.Status,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	_ = json.Unmarshal([]byte(imgJSON), &m.ImageRefs)
	if m.ImageRefs == nil {
		m.ImageRefs = []string{}
	}
	m.NeedsExtraction = m.LastExtractedHash == "" || m.LastExtractedHash != m.SourceHash
	return &m, nil
}

// ---------------------------------------------------------------------------
// 2. asset_candidates 操作
// ---------------------------------------------------------------------------

// HasIgnoredCandidateForHash 檢查該區塊於相同 sourceHash 下是否曾被使用者忽略
func (s *VaultStore) HasIgnoredCandidateForHash(docID, blockID, sourceHash string) (bool, error) {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return false, err
	}
	var count int
	err := s.db.QueryRow(`
		SELECT COUNT(1) FROM asset_candidates
		WHERE source_doc_id = ? AND source_block_id = ? AND source_hash = ? AND status = 'ignored'
	`, docID, blockID, sourceHash).Scan(&count)
	if err != nil {
		return false, err
	}
	return count > 0, nil
}

// InsertCandidate 寫入待人類拍板的 AI 提名草稿
func (s *VaultStore) InsertCandidate(cand AssetCandidate) (AssetCandidate, error) {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return AssetCandidate{}, err
	}

	nowMs := s.nowMillis()
	if cand.ID == "" {
		cand.ID = "cand-" + uuid.NewString()
	}
	if cand.Status == "" {
		cand.Status = "pending"
	}
	if cand.CreatedAt == 0 {
		cand.CreatedAt = nowMs
	}
	cand.UpdatedAt = nowMs
	cand.DraftAsset = normalizeAssetDraft(cand.DraftAsset)

	draftJSON, err := json.Marshal(cand.DraftAsset)
	if err != nil {
		return AssetCandidate{}, err
	}

	_, err = s.db.Exec(`
		INSERT INTO asset_candidates (
			id, source_doc_id, source_block_id, source_hash,
			draft_asset_json, follow_up_question, status, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, cand.ID, cand.SourceDocID, cand.SourceBlockID, cand.SourceHash,
		string(draftJSON), cand.FollowUpQuestion, cand.Status, cand.CreatedAt, cand.UpdatedAt)
	if err != nil {
		return AssetCandidate{}, err
	}
	return cand, nil
}

// ListPendingCandidates 列出所有待審核（status='pending'）的候選草稿
func (s *VaultStore) ListPendingCandidates() ([]AssetCandidate, error) {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return nil, err
	}

	rows, err := s.db.Query(`
		SELECT id, source_doc_id, source_block_id, source_hash,
		       draft_asset_json, follow_up_question, status, created_at, updated_at
		FROM asset_candidates
		WHERE status = 'pending'
		ORDER BY updated_at DESC, created_at DESC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]AssetCandidate, 0)
	for rows.Next() {
		var c AssetCandidate
		var draftJSON string
		if err := rows.Scan(
			&c.ID, &c.SourceDocID, &c.SourceBlockID, &c.SourceHash,
			&draftJSON, &c.FollowUpQuestion, &c.Status, &c.CreatedAt, &c.UpdatedAt,
		); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(draftJSON), &c.DraftAsset)
		c.DraftAsset = normalizeAssetDraft(c.DraftAsset)
		out = append(out, c)
	}
	return out, rows.Err()
}

// GetCandidate 查詢單一候選草稿
func (s *VaultStore) GetCandidate(id string) (*AssetCandidate, error) {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return nil, err
	}

	var c AssetCandidate
	var draftJSON string
	err := s.db.QueryRow(`
		SELECT id, source_doc_id, source_block_id, source_hash,
		       draft_asset_json, follow_up_question, status, created_at, updated_at
		FROM asset_candidates
		WHERE id = ?
	`, id).Scan(
		&c.ID, &c.SourceDocID, &c.SourceBlockID, &c.SourceHash,
		&draftJSON, &c.FollowUpQuestion, &c.Status, &c.CreatedAt, &c.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	_ = json.Unmarshal([]byte(draftJSON), &c.DraftAsset)
	c.DraftAsset = normalizeAssetDraft(c.DraftAsset)
	return &c, nil
}

// IgnoreCandidate 將指定候選標記為 ignored（保留 source_hash 以免原文未變動前重複提名）
func (s *VaultStore) IgnoreCandidate(id string) error {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return err
	}

	res, err := s.db.Exec(`
		UPDATE asset_candidates
		SET status = 'ignored', updated_at = ?
		WHERE id = ?
	`, s.nowMillis(), id)
	if err != nil {
		return err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return ErrNotFound
	}
	return nil
}

// ApproveCandidateTx 單交易完成：入庫 career_assets + FTS5 索引 + 第 1 筆 append-only revision + 更新 source_marks + 候選設為 approved
func (s *VaultStore) ApproveCandidateTx(candidateID string, asset CareerAsset, changeReason string) (CareerAsset, error) {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return CareerAsset{}, err
	}

	tx, err := s.db.Begin()
	if err != nil {
		return CareerAsset{}, err
	}
	defer func() { _ = tx.Rollback() }()

	var srcDocID, srcBlockID, srcHash, status string
	err = tx.QueryRow(`
		SELECT source_doc_id, source_block_id, source_hash, status
		FROM asset_candidates WHERE id = ?
	`, candidateID).Scan(&srcDocID, &srcBlockID, &srcHash, &status)
	if errors.Is(err, sql.ErrNoRows) {
		return CareerAsset{}, ErrNotFound
	}
	if err != nil {
		return CareerAsset{}, err
	}
	if status != "pending" {
		return CareerAsset{}, fmt.Errorf("%w: 候選草稿已處理 (status=%s)", ErrInvalidInput, status)
	}

	nowMs := s.nowMillis()
	if asset.ID == "" {
		asset.ID = "asset-" + uuid.NewString()
	}
	asset.Version = 1
	asset.CreatedAt = nowMs
	asset.UpdatedAt = nowMs
	asset.DeletedAt = 0

	if srcDocID != "" && srcBlockID != "" {
		asset.TrustTier = "L2_logged"
		asset.Evidence = &AssetEvidence{
			DocID:         srcDocID,
			BlockID:       srcBlockID,
			ContentSha256: srcHash,
			CapturedAt:    nowMs,
		}
	} else {
		if asset.TrustTier == "" {
			asset.TrustTier = "L1_self"
		}
		asset.Evidence = nil
	}
	asset = normalizeCareerAsset(asset)

	if err := insertAssetAndFTSLocked(tx, asset); err != nil {
		return CareerAsset{}, err
	}
	if err := appendAssetRevisionLocked(tx, asset, changeReason); err != nil {
		return CareerAsset{}, err
	}
	if _, err := tx.Exec(`UPDATE asset_candidates SET status = 'approved', updated_at = ? WHERE id = ?`, nowMs, candidateID); err != nil {
		return CareerAsset{}, err
	}
	if srcDocID != "" && srcBlockID != "" && srcHash != "" {
		if _, err := tx.Exec(`
			UPDATE source_marks
			SET last_extracted_hash = ?
			WHERE doc_id = ? AND block_id = ?
		`, srcHash, srcDocID, srcBlockID); err != nil {
			return CareerAsset{}, err
		}
	}

	if err := tx.Commit(); err != nil {
		return CareerAsset{}, err
	}
	return asset, nil
}

// ---------------------------------------------------------------------------
// 3. career_assets、career_assets_fts 與 append-only asset_revisions 操作
// ---------------------------------------------------------------------------

func insertAssetAndFTSLocked(tx *sql.Tx, asset CareerAsset) error {
	starJSON, _ := json.Marshal(asset.Star)
	metricsJSON, _ := json.Marshal(asset.Metrics)
	skillsJSON, _ := json.Marshal(asset.Skills)
	evidenceJSON := ""
	if asset.Evidence != nil {
		b, _ := json.Marshal(asset.Evidence)
		evidenceJSON = string(b)
	}

	if _, err := tx.Exec(`
		INSERT INTO career_assets (
			id, category, org, role, title, start_iso, end_iso,
			star_json, metrics_json, skills_json,
			privacy_tier, trust_tier, evidence_json,
			version, created_at, updated_at, deleted_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
	`, asset.ID, asset.Category, asset.Org, asset.Role, asset.Title, asset.StartISO, asset.EndISO,
		string(starJSON), string(metricsJSON), string(skillsJSON),
		asset.PrivacyTier, asset.TrustTier, evidenceJSON,
		asset.Version, asset.CreatedAt, asset.UpdatedAt); err != nil {
		return err
	}
	return syncAssetFTSLocked(tx, asset)
}

func syncAssetFTSLocked(tx *sql.Tx, asset CareerAsset) error {
	if _, err := tx.Exec(`DELETE FROM career_assets_fts WHERE asset_id = ?`, asset.ID); err != nil {
		return err
	}
	if asset.DeletedAt > 0 {
		return nil
	}
	starText := strings.TrimSpace(strings.Join([]string{
		asset.Star.Situation, asset.Star.Task, asset.Star.Action, asset.Star.Result,
	}, " "))
	metricsText := strings.Join(asset.Metrics, " ")
	skillsText := strings.Join(asset.Skills, " ")

	_, err := tx.Exec(`
		INSERT INTO career_assets_fts (asset_id, title, org, role, star_text, metrics_text, skills_text)
		VALUES (?, ?, ?, ?, ?, ?, ?)
	`, asset.ID, asset.Title, asset.Org, asset.Role, starText, metricsText, skillsText)
	return err
}

func appendAssetRevisionLocked(tx *sql.Tx, asset CareerAsset, changeReason string) error {
	snapBytes, err := json.Marshal(asset)
	if err != nil {
		return err
	}
	revID := "rev-" + uuid.NewString()
	_, err = tx.Exec(`
		INSERT INTO asset_revisions (revision_id, asset_id, version, snapshot_json, change_reason, created_at)
		VALUES (?, ?, ?, ?, ?, ?)
	`, revID, asset.ID, asset.Version, string(snapBytes), strings.TrimSpace(changeReason), asset.UpdatedAt)
	return err
}

func scanCareerAssetRow(scanner interface{ Scan(dest ...interface{}) error }) (CareerAsset, error) {
	var a CareerAsset
	var starJSON, metricsJSON, skillsJSON, evidenceJSON string
	err := scanner.Scan(
		&a.ID, &a.Category, &a.Org, &a.Role, &a.Title, &a.StartISO, &a.EndISO,
		&starJSON, &metricsJSON, &skillsJSON,
		&a.PrivacyTier, &a.TrustTier, &evidenceJSON,
		&a.Version, &a.CreatedAt, &a.UpdatedAt, &a.DeletedAt,
	)
	if err != nil {
		return CareerAsset{}, err
	}
	_ = json.Unmarshal([]byte(starJSON), &a.Star)
	_ = json.Unmarshal([]byte(metricsJSON), &a.Metrics)
	_ = json.Unmarshal([]byte(skillsJSON), &a.Skills)
	if strings.TrimSpace(evidenceJSON) != "" {
		var ev AssetEvidence
		if json.Unmarshal([]byte(evidenceJSON), &ev) == nil && ev.DocID != "" {
			a.Evidence = &ev
		}
	}
	return normalizeCareerAsset(a), nil
}

// CreateAsset 手動新增一筆職涯資產並寫入 FTS5 索引與第 1 筆版本快照
func (s *VaultStore) CreateAsset(asset CareerAsset, changeReason string) (CareerAsset, error) {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return CareerAsset{}, err
	}

	tx, err := s.db.Begin()
	if err != nil {
		return CareerAsset{}, err
	}
	defer func() { _ = tx.Rollback() }()

	nowMs := s.nowMillis()
	if asset.ID == "" {
		asset.ID = "asset-" + uuid.NewString()
	}
	if asset.TrustTier == "" {
		asset.TrustTier = "L1_self"
	}
	asset.Version = 1
	asset.CreatedAt = nowMs
	asset.UpdatedAt = nowMs
	asset.DeletedAt = 0
	asset = normalizeCareerAsset(asset)

	if err := insertAssetAndFTSLocked(tx, asset); err != nil {
		return CareerAsset{}, err
	}
	if strings.TrimSpace(changeReason) == "" {
		changeReason = "手動建立職涯資產"
	}
	if err := appendAssetRevisionLocked(tx, asset, changeReason); err != nil {
		return CareerAsset{}, err
	}
	if err := tx.Commit(); err != nil {
		return CareerAsset{}, err
	}
	return asset, nil
}

// GetAsset 讀取單一未軟刪除資產（excludePrivate=true 時不可讀取 private_only）
func (s *VaultStore) GetAsset(assetID string, excludePrivate bool) (*CareerAsset, error) {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return nil, err
	}

	query := `
		SELECT id, category, org, role, title, start_iso, end_iso,
		       star_json, metrics_json, skills_json,
		       privacy_tier, trust_tier, evidence_json,
		       version, created_at, updated_at, deleted_at
		FROM career_assets
		WHERE id = ? AND deleted_at = 0
	`
	if excludePrivate {
		query += ` AND privacy_tier != 'private_only'`
	}
	row := s.db.QueryRow(query, assetID)
	a, err := scanCareerAssetRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &a, nil
}

// UpdateAsset 更新現有資產並遞增版本號、同步 FTS5 與寫入新 append-only 快照
func (s *VaultStore) UpdateAsset(assetID string, draft CareerAssetDraft, changeReason string) (CareerAsset, error) {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return CareerAsset{}, err
	}

	tx, err := s.db.Begin()
	if err != nil {
		return CareerAsset{}, err
	}
	defer func() { _ = tx.Rollback() }()

	existing, err := scanCareerAssetRow(tx.QueryRow(`
		SELECT id, category, org, role, title, start_iso, end_iso,
		       star_json, metrics_json, skills_json,
		       privacy_tier, trust_tier, evidence_json,
		       version, created_at, updated_at, deleted_at
		FROM career_assets
		WHERE id = ? AND deleted_at = 0
	`, assetID))
	if errors.Is(err, sql.ErrNoRows) {
		return CareerAsset{}, ErrNotFound
	}
	if err != nil {
		return CareerAsset{}, err
	}

	normDraft := normalizeAssetDraft(draft)
	updated := CareerAsset{
		ID:          existing.ID,
		Category:    normDraft.Category,
		Org:         normDraft.Org,
		Role:        normDraft.Role,
		Title:       normDraft.Title,
		StartISO:    normDraft.StartISO,
		EndISO:      normDraft.EndISO,
		Star:        normDraft.Star,
		Metrics:     normDraft.Metrics,
		Skills:      normDraft.Skills,
		PrivacyTier: normDraft.PrivacyTier,
		TrustTier:   existing.TrustTier,
		Evidence:    existing.Evidence,
		Version:     existing.Version + 1,
		CreatedAt:   existing.CreatedAt,
		UpdatedAt:   s.nowMillis(),
		DeletedAt:   0,
	}

	starJSON, _ := json.Marshal(updated.Star)
	metricsJSON, _ := json.Marshal(updated.Metrics)
	skillsJSON, _ := json.Marshal(updated.Skills)

	if _, err := tx.Exec(`
		UPDATE career_assets
		SET category = ?, org = ?, role = ?, title = ?, start_iso = ?, end_iso = ?,
		    star_json = ?, metrics_json = ?, skills_json = ?,
		    privacy_tier = ?, version = ?, updated_at = ?
		WHERE id = ? AND deleted_at = 0
	`, updated.Category, updated.Org, updated.Role, updated.Title, updated.StartISO, updated.EndISO,
		string(starJSON), string(metricsJSON), string(skillsJSON),
		updated.PrivacyTier, updated.Version, updated.UpdatedAt, updated.ID); err != nil {
		return CareerAsset{}, err
	}

	if err := syncAssetFTSLocked(tx, updated); err != nil {
		return CareerAsset{}, err
	}
	if strings.TrimSpace(changeReason) == "" {
		changeReason = "更新職涯資產內容"
	}
	if err := appendAssetRevisionLocked(tx, updated, changeReason); err != nil {
		return CareerAsset{}, err
	}
	if err := tx.Commit(); err != nil {
		return CareerAsset{}, err
	}
	return updated, nil
}

// SoftDeleteAsset 軟刪除資產並自 FTS5 索引移除，同時完整保留 asset_revisions 不可變快照
func (s *VaultStore) SoftDeleteAsset(assetID string) error {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return err
	}

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	nowMs := s.nowMillis()
	res, err := tx.Exec(`
		UPDATE career_assets
		SET deleted_at = ?, updated_at = ?
		WHERE id = ? AND deleted_at = 0
	`, nowMs, nowMs, assetID)
	if err != nil {
		return err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return ErrNotFound
	}
	if _, err := tx.Exec(`DELETE FROM career_assets_fts WHERE asset_id = ?`, assetID); err != nil {
		return err
	}
	return tx.Commit()
}

func buildSafeFTS5TrigramQuery(raw string) string {
	fields := strings.Fields(strings.TrimSpace(raw))
	if len(fields) == 0 {
		return ""
	}
	parts := make([]string, 0, len(fields))
	for _, f := range fields {
		cleaned := strings.ReplaceAll(f, `"`, "")
		if cleaned == "" {
			continue
		}
		parts = append(parts, `"`+cleaned+`"`)
	}
	return strings.Join(parts, " ")
}

func escapeSQLLike(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return r.Replace(s)
}

// ListAssets 查詢與篩選職涯資產（支援 FTS5 trigram 中英文子字串搜尋、短詞 LIKE 補齊與 viewer 硬排除 private_only）
func (s *VaultStore) ListAssets(filter AssetQueryFilter) ([]CareerAsset, error) {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return nil, err
	}

	var conds []string
	var args []interface{}
	conds = append(conds, "a.deleted_at = 0")

	if filter.ExcludePriv {
		conds = append(conds, "a.privacy_tier != 'private_only'")
	}
	if cat := strings.TrimSpace(filter.Category); cat != "" && cat != "all" {
		conds = append(conds, "a.category = ?")
		args = append(args, cat)
	}
	if priv := strings.TrimSpace(filter.PrivacyTier); priv != "" && priv != "all" {
		if filter.ExcludePriv && priv == "private_only" {
			return []CareerAsset{}, nil
		}
		conds = append(conds, "a.privacy_tier = ?")
		args = append(args, priv)
	}
	if skill := strings.TrimSpace(filter.Skill); skill != "" {
		conds = append(conds, "LOWER(a.skills_json) LIKE ? ESCAPE '\\'")
		args = append(args, "%"+escapeSQLLike(strings.ToLower(skill))+"%")
	}

	if q := strings.TrimSpace(filter.Query); q != "" {
		// FTS5 trigram 對 >= 3 個 Unicode 字元可走毫秒級倒排索引；1~2 字短查詢（如 "Go"、"AI"、"效能"）以參數化 LIKE 精準命中
		fields := strings.Fields(q)
		allFieldsTrigramReady := len(fields) > 0
		for _, f := range fields {
			if len([]rune(strings.ReplaceAll(f, `"`, ""))) < 3 {
				allFieldsTrigramReady = false
				break
			}
		}
		if allFieldsTrigramReady {
			ftsQuery := buildSafeFTS5TrigramQuery(q)
			if ftsQuery != "" {
				conds = append(conds, "a.id IN (SELECT asset_id FROM career_assets_fts WHERE career_assets_fts MATCH ?)")
				args = append(args, ftsQuery)
			}
		} else {
			likePat := "%" + escapeSQLLike(strings.ToLower(q)) + "%"
			conds = append(conds, `(
				LOWER(a.title) LIKE ? ESCAPE '\' OR
				LOWER(a.org) LIKE ? ESCAPE '\' OR
				LOWER(a.role) LIKE ? ESCAPE '\' OR
				LOWER(a.star_json) LIKE ? ESCAPE '\' OR
				LOWER(a.metrics_json) LIKE ? ESCAPE '\' OR
				LOWER(a.skills_json) LIKE ? ESCAPE '\'
			)`)
			args = append(args, likePat, likePat, likePat, likePat, likePat, likePat)
		}
	}

	querySQL := `
		SELECT a.id, a.category, a.org, a.role, a.title, a.start_iso, a.end_iso,
		       a.star_json, a.metrics_json, a.skills_json,
		       a.privacy_tier, a.trust_tier, a.evidence_json,
		       a.version, a.created_at, a.updated_at, a.deleted_at
		FROM career_assets a
		WHERE ` + strings.Join(conds, " AND ") + `
		ORDER BY a.updated_at DESC, a.created_at DESC
	`

	rows, err := s.db.Query(querySQL, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]CareerAsset, 0)
	for rows.Next() {
		a, scanErr := scanCareerAssetRow(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// ListCompilableAssets 履歷編譯專用第一道安全關卡：SQL 層硬寫死排除全部 deleted 與 private_only 資產，
// 即使呼叫端顯式傳入 private_only 資產的 assetIDs 亦絕對無法繞過此隔離條件。
func (s *VaultStore) ListCompilableAssets(assetIDs []string) ([]CareerAsset, error) {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return nil, err
	}

	var args []interface{}
	querySQL := `
		SELECT id, category, org, role, title, start_iso, end_iso,
		       star_json, metrics_json, skills_json,
		       privacy_tier, trust_tier, evidence_json,
		       version, created_at, updated_at, deleted_at
		FROM career_assets
		WHERE deleted_at = 0 AND privacy_tier != 'private_only'
	`
	if len(assetIDs) > 0 {
		cleanIDs := make([]string, 0, len(assetIDs))
		seen := make(map[string]bool, len(assetIDs))
		for _, id := range assetIDs {
			trimmed := strings.TrimSpace(id)
			if trimmed != "" && !seen[trimmed] {
				seen[trimmed] = true
				cleanIDs = append(cleanIDs, trimmed)
			}
		}
		if len(cleanIDs) > 0 {
			placeholders := make([]string, len(cleanIDs))
			for i, id := range cleanIDs {
				placeholders[i] = "?"
				args = append(args, id)
			}
			querySQL += " AND id IN (" + strings.Join(placeholders, ",") + ")"
		}
	}
	querySQL += " ORDER BY updated_at DESC, created_at DESC"

	rows, err := s.db.Query(querySQL, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]CareerAsset, 0)
	for rows.Next() {
		a, scanErr := scanCareerAssetRow(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// HasPrivateAssetIDs 檢查給定資產 ID 列表中是否包含任何 private_only 機密資產
func (s *VaultStore) HasPrivateAssetIDs(assetIDs []string) (bool, error) {
	if len(assetIDs) == 0 {
		return false, nil
	}
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return false, err
	}

	placeholders := make([]string, 0, len(assetIDs))
	args := make([]interface{}, 0, len(assetIDs))
	for _, id := range assetIDs {
		trimmed := strings.TrimSpace(id)
		if trimmed != "" {
			placeholders = append(placeholders, "?")
			args = append(args, trimmed)
		}
	}
	if len(placeholders) == 0 {
		return false, nil
	}
	var cnt int
	err := s.db.QueryRow(
		`SELECT COUNT(1) FROM career_assets WHERE privacy_tier = 'private_only' AND id IN (`+strings.Join(placeholders, ",")+`)`,
		args...,
	).Scan(&cnt)
	if err != nil {
		return false, err
	}
	return cnt > 0, nil
}

// ListAssetRevisions 依版本降序回傳指定資產的全部不可變版本歷史
func (s *VaultStore) ListAssetRevisions(assetID string) ([]AssetRevision, error) {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return nil, err
	}

	rows, err := s.db.Query(`
		SELECT revision_id, asset_id, version, snapshot_json, change_reason, created_at
		FROM asset_revisions
		WHERE asset_id = ?
		ORDER BY version DESC, created_at DESC
	`, assetID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]AssetRevision, 0)
	for rows.Next() {
		var rev AssetRevision
		var snapJSON string
		if err := rows.Scan(&rev.RevisionID, &rev.AssetID, &rev.Version, &snapJSON, &rev.ChangeReason, &rev.CreatedAt); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(snapJSON), &rev.Snapshot)
		rev.Snapshot = normalizeCareerAsset(rev.Snapshot)
		out = append(out, rev)
	}
	return out, rows.Err()
}

// RollbackAssetToRevision 以 append-only 方式回滾至指定快照（遞增 version 並新增一筆新 revision，原歷史絕不竄改）
func (s *VaultStore) RollbackAssetToRevision(assetID, revisionID string) (CareerAsset, error) {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return CareerAsset{}, err
	}

	tx, err := s.db.Begin()
	if err != nil {
		return CareerAsset{}, err
	}
	defer func() { _ = tx.Rollback() }()

	var targetVer int
	var snapJSON string
	err = tx.QueryRow(`
		SELECT version, snapshot_json
		FROM asset_revisions
		WHERE revision_id = ? AND asset_id = ?
	`, revisionID, assetID).Scan(&targetVer, &snapJSON)
	if errors.Is(err, sql.ErrNoRows) {
		return CareerAsset{}, ErrNotFound
	}
	if err != nil {
		return CareerAsset{}, err
	}

	var targetSnap CareerAsset
	if err := json.Unmarshal([]byte(snapJSON), &targetSnap); err != nil {
		return CareerAsset{}, fmt.Errorf("解析歷史快照失敗: %w", err)
	}

	var currentVersion int
	var createdAt int64
	err = tx.QueryRow(`SELECT version, created_at FROM career_assets WHERE id = ?`, assetID).Scan(&currentVersion, &createdAt)
	if errors.Is(err, sql.ErrNoRows) {
		return CareerAsset{}, ErrNotFound
	}
	if err != nil {
		return CareerAsset{}, err
	}

	nowMs := s.nowMillis()
	restored := normalizeCareerAsset(targetSnap)
	restored.ID = assetID
	restored.Version = currentVersion + 1
	restored.CreatedAt = createdAt
	restored.UpdatedAt = nowMs
	restored.DeletedAt = 0

	starJSON, _ := json.Marshal(restored.Star)
	metricsJSON, _ := json.Marshal(restored.Metrics)
	skillsJSON, _ := json.Marshal(restored.Skills)
	evidenceJSON := ""
	if restored.Evidence != nil {
		b, _ := json.Marshal(restored.Evidence)
		evidenceJSON = string(b)
	}

	if _, err := tx.Exec(`
		UPDATE career_assets
		SET category = ?, org = ?, role = ?, title = ?, start_iso = ?, end_iso = ?,
		    star_json = ?, metrics_json = ?, skills_json = ?,
		    privacy_tier = ?, trust_tier = ?, evidence_json = ?,
		    version = ?, updated_at = ?, deleted_at = 0
		WHERE id = ?
	`, restored.Category, restored.Org, restored.Role, restored.Title, restored.StartISO, restored.EndISO,
		string(starJSON), string(metricsJSON), string(skillsJSON),
		restored.PrivacyTier, restored.TrustTier, evidenceJSON,
		restored.Version, restored.UpdatedAt, restored.ID); err != nil {
		return CareerAsset{}, err
	}

	if err := syncAssetFTSLocked(tx, restored); err != nil {
		return CareerAsset{}, err
	}
	reason := fmt.Sprintf("回滾至 v%d (%s)", targetVer, revisionID)
	if err := appendAssetRevisionLocked(tx, restored, reason); err != nil {
		return CareerAsset{}, err
	}
	if err := tx.Commit(); err != nil {
		return CareerAsset{}, err
	}
	return restored, nil
}

// ---------------------------------------------------------------------------
// 4. resume_templates 操作
// ---------------------------------------------------------------------------

func scanResumeTemplateRow(scanner interface{ Scan(dest ...interface{}) error }) (ResumeTemplate, error) {
	var t ResumeTemplate
	var jdReqJSON, itemsJSON string
	err := scanner.Scan(
		&t.ID, &t.Name, &t.Kind, &t.TargetPlatform,
		&t.JDURL, &t.JDRawText, &jdReqJSON, &itemsJSON,
		&t.LayoutVariant, &t.CreatedAt, &t.UpdatedAt,
	)
	if err != nil {
		return ResumeTemplate{}, err
	}
	if strings.TrimSpace(jdReqJSON) != "" {
		var req JDRequirements
		if json.Unmarshal([]byte(jdReqJSON), &req) == nil {
			req = normalizeJDRequirements(req)
			t.JDRequirements = &req
		}
	}
	_ = json.Unmarshal([]byte(itemsJSON), &t.SelectedItems)
	t.SelectedItems = normalizeCompiledItems(t.SelectedItems)
	return t, nil
}

// CreateTemplate 建立新的履歷模板或職缺客製快照
func (s *VaultStore) CreateTemplate(tpl ResumeTemplate) (ResumeTemplate, error) {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return ResumeTemplate{}, err
	}

	nowMs := s.nowMillis()
	if tpl.ID == "" {
		tpl.ID = "tpl-" + uuid.NewString()
	}
	tpl = normalizeResumeTemplate(tpl)
	tpl.CreatedAt = nowMs
	tpl.UpdatedAt = nowMs

	jdReqJSON := ""
	if tpl.JDRequirements != nil {
		b, _ := json.Marshal(normalizeJDRequirements(*tpl.JDRequirements))
		jdReqJSON = string(b)
	}
	itemsJSON, _ := json.Marshal(tpl.SelectedItems)

	_, err := s.db.Exec(`
		INSERT INTO resume_templates (
			id, name, kind, target_platform, jd_url, jd_raw_text,
			jd_requirements_json, selected_items_json, layout_variant,
			created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, tpl.ID, tpl.Name, tpl.Kind, tpl.TargetPlatform, tpl.JDURL, tpl.JDRawText,
		jdReqJSON, string(itemsJSON), tpl.LayoutVariant, tpl.CreatedAt, tpl.UpdatedAt)
	if err != nil {
		return ResumeTemplate{}, err
	}
	return tpl, nil
}

// UpdateTemplate 更新既有履歷模板
func (s *VaultStore) UpdateTemplate(tplID string, tpl ResumeTemplate) (ResumeTemplate, error) {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return ResumeTemplate{}, err
	}

	var createdAt int64
	err := s.db.QueryRow(`SELECT created_at FROM resume_templates WHERE id = ?`, tplID).Scan(&createdAt)
	if errors.Is(err, sql.ErrNoRows) {
		return ResumeTemplate{}, ErrNotFound
	}
	if err != nil {
		return ResumeTemplate{}, err
	}

	tpl.ID = tplID
	tpl = normalizeResumeTemplate(tpl)
	tpl.CreatedAt = createdAt
	tpl.UpdatedAt = s.nowMillis()

	jdReqJSON := ""
	if tpl.JDRequirements != nil {
		b, _ := json.Marshal(normalizeJDRequirements(*tpl.JDRequirements))
		jdReqJSON = string(b)
	}
	itemsJSON, _ := json.Marshal(tpl.SelectedItems)

	_, err = s.db.Exec(`
		UPDATE resume_templates
		SET name = ?, kind = ?, target_platform = ?, jd_url = ?, jd_raw_text = ?,
		    jd_requirements_json = ?, selected_items_json = ?, layout_variant = ?, updated_at = ?
		WHERE id = ?
	`, tpl.Name, tpl.Kind, tpl.TargetPlatform, tpl.JDURL, tpl.JDRawText,
		jdReqJSON, string(itemsJSON), tpl.LayoutVariant, tpl.UpdatedAt, tpl.ID)
	if err != nil {
		return ResumeTemplate{}, err
	}
	return tpl, nil
}

// DeleteTemplate 刪除指定履歷模板
func (s *VaultStore) DeleteTemplate(tplID string) error {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return err
	}

	res, err := s.db.Exec(`DELETE FROM resume_templates WHERE id = ?`, tplID)
	if err != nil {
		return err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return ErrNotFound
	}
	return nil
}

// ListTemplates 依更新時間降序回傳全部履歷模板
func (s *VaultStore) ListTemplates() ([]ResumeTemplate, error) {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return nil, err
	}

	rows, err := s.db.Query(`
		SELECT id, name, kind, target_platform, jd_url, jd_raw_text,
		       jd_requirements_json, selected_items_json, layout_variant,
		       created_at, updated_at
		FROM resume_templates
		ORDER BY updated_at DESC, created_at DESC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]ResumeTemplate, 0)
	for rows.Next() {
		t, scanErr := scanResumeTemplateRow(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// ---------------------------------------------------------------------------
// 5. plugin_entitlement 原子預扣與失敗補償退點
// ---------------------------------------------------------------------------

// GetEntitlementRecord 讀取工作區授權與託管點數餘額（若無紀錄回傳預設 plan_tier='none'）
func (s *VaultStore) GetEntitlementRecord() (EntitlementRecord, error) {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return EntitlementRecord{}, err
	}

	var rec EntitlementRecord
	err := s.db.QueryRow(`
		SELECT workspace_id, plan_tier, managed_credits_left, credits_used_total, last_scan_cursor_ms, updated_at
		FROM plugin_entitlement
		WHERE workspace_id = ?
	`, s.wsID).Scan(
		&rec.WorkspaceID, &rec.PlanTier, &rec.ManagedCreditsLeft,
		&rec.CreditsUsedTotal, &rec.LastScanCursorMs, &rec.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return EntitlementRecord{
			WorkspaceID: s.wsID,
			PlanTier:    "none",
		}, nil
	}
	if err != nil {
		return EntitlementRecord{}, err
	}
	return rec, nil
}

// UpsertEntitlementRecord 建立或更新工作區授權方案與點數紀錄
func (s *VaultStore) UpsertEntitlementRecord(rec EntitlementRecord) (EntitlementRecord, error) {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return EntitlementRecord{}, err
	}

	if rec.WorkspaceID == "" {
		rec.WorkspaceID = s.wsID
	}
	if rec.PlanTier == "" {
		rec.PlanTier = "none"
	}
	if rec.ManagedCreditsLeft < 0 {
		return EntitlementRecord{}, fmt.Errorf("%w: managedCreditsLeft 不得小於 0", ErrInvalidInput)
	}
	if rec.CreditsUsedTotal < 0 {
		rec.CreditsUsedTotal = 0
	}
	rec.UpdatedAt = s.nowMillis()

	_, err := s.db.Exec(`
		INSERT INTO plugin_entitlement (
			workspace_id, plan_tier, managed_credits_left, credits_used_total, last_scan_cursor_ms, updated_at
		) VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(workspace_id) DO UPDATE SET
			plan_tier            = excluded.plan_tier,
			managed_credits_left = excluded.managed_credits_left,
			credits_used_total   = excluded.credits_used_total,
			last_scan_cursor_ms  = CASE WHEN excluded.last_scan_cursor_ms > 0 THEN excluded.last_scan_cursor_ms ELSE plugin_entitlement.last_scan_cursor_ms END,
			updated_at           = excluded.updated_at
	`, rec.WorkspaceID, rec.PlanTier, rec.ManagedCreditsLeft, rec.CreditsUsedTotal, rec.LastScanCursorMs, rec.UpdatedAt)
	if err != nil {
		return EntitlementRecord{}, err
	}
	return rec, nil
}

// UpdateLastScanCursor 記錄最新工作區標記重掃時間戳
func (s *VaultStore) UpdateLastScanCursor(tsMs int64) error {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return err
	}
	_, err := s.db.Exec(`
		INSERT INTO plugin_entitlement (workspace_id, plan_tier, managed_credits_left, credits_used_total, last_scan_cursor_ms, updated_at)
		VALUES (?, 'none', 0, 0, ?, ?)
		ON CONFLICT(workspace_id) DO UPDATE SET
			last_scan_cursor_ms = excluded.last_scan_cursor_ms,
			updated_at          = excluded.updated_at
	`, s.wsID, tsMs, tsMs)
	return err
}

// ReserveCredits 以 SQLite 單交易條件扣點（防併發超扣成負數）；餘額不足時回傳 ErrInsufficientCredits
func (s *VaultStore) ReserveCredits(amount int) (int, error) {
	if amount <= 0 {
		rec, err := s.GetEntitlementRecord()
		return rec.ManagedCreditsLeft, err
	}
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return 0, err
	}

	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()

	nowMs := s.nowMillis()
	res, err := tx.Exec(`
		UPDATE plugin_entitlement
		SET managed_credits_left = managed_credits_left - ?,
		    credits_used_total   = credits_used_total + ?,
		    updated_at           = ?
		WHERE workspace_id = ? AND managed_credits_left >= ?
	`, amount, amount, nowMs, s.wsID, amount)
	if err != nil {
		return 0, err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		var left int
		_ = tx.QueryRow(`SELECT managed_credits_left FROM plugin_entitlement WHERE workspace_id = ?`, s.wsID).Scan(&left)
		return left, ErrInsufficientCredits
	}

	var remaining int
	if err := tx.QueryRow(`SELECT managed_credits_left FROM plugin_entitlement WHERE workspace_id = ?`, s.wsID).Scan(&remaining); err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return remaining, nil
}

// RefundCredits 在上游 AI 呼叫失敗或結構化輸出無效時，原子退還先前預扣的託管點數
func (s *VaultStore) RefundCredits(amount int) (int, error) {
	if amount <= 0 {
		rec, err := s.GetEntitlementRecord()
		return rec.ManagedCreditsLeft, err
	}
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureReadyLocked(); err != nil {
		return 0, err
	}

	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()

	nowMs := s.nowMillis()
	_, err = tx.Exec(`
		UPDATE plugin_entitlement
		SET managed_credits_left = managed_credits_left + ?,
		    credits_used_total   = CASE WHEN credits_used_total >= ? THEN credits_used_total - ? ELSE 0 END,
		    updated_at           = ?
		WHERE workspace_id = ?
	`, amount, amount, amount, nowMs, s.wsID)
	if err != nil {
		return 0, err
	}

	var remaining int
	if err := tx.QueryRow(`SELECT managed_credits_left FROM plugin_entitlement WHERE workspace_id = ?`, s.wsID).Scan(&remaining); err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return remaining, nil
}

// ---------------------------------------------------------------------------
// 內部正規化與 R2 Key 工具（與宿主 r2.go 路徑規則 100% 一致，無需反向 import publish）
// ---------------------------------------------------------------------------

func isSafeIdentifier(id string) bool {
	trimmed := strings.TrimSpace(id)
	if trimmed == "" || len(trimmed) > 128 || trimmed == "." || trimmed == ".." {
		return false
	}
	if strings.Contains(trimmed, "..") || strings.ContainsAny(trimmed, `/\`) {
		return false
	}
	for _, r := range trimmed {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

func isOrphanEmail(email string) bool {
	e := strings.ToLower(strings.TrimSpace(email))
	return e == "" || strings.HasSuffix(e, "@nraft.local")
}

func sanitizeEmailKey(email string) string {
	s := strings.ToLower(strings.TrimSpace(email))
	if s == "" {
		return "anonymous"
	}
	var b strings.Builder
	for _, r := range s {
		switch {
		case r == '/' || r == '\\' || r == '#' || r == '?' || r == '&' || r == '%' || r == ' ' || r == '\t' || r == '\r' || r == '\n':
			b.WriteRune('_')
		default:
			b.WriteRune(r)
		}
	}
	res := strings.Trim(b.String(), ".")
	if res == "" {
		return "anonymous"
	}
	return res
}

func sanitizeSlug(slug string) string {
	s := strings.TrimSpace(slug)
	if s == "" {
		return "workspace"
	}
	lower := strings.ToLower(s)
	if strings.HasSuffix(lower, ".html") {
		s = s[:len(s)-5]
	} else if strings.HasSuffix(lower, ".htm") {
		s = s[:len(s)-4]
	}
	var b strings.Builder
	for _, r := range s {
		switch {
		case r == '/' || r == '\\' || r == '#' || r == '?' || r == '&' || r == '%' || r == '+' || r == '=' || r == ' ' || r == '\t' || r == '\r' || r == '\n':
			b.WriteRune('-')
		case r < 0x20 || r == 0x7f:
			continue
		case r == ':' || r == '*' || r == '"' || r == '<' || r == '>' || r == '|' || r == '\'' || r == '`':
			b.WriteRune('-')
		default:
			b.WriteRune(r)
		}
	}
	raw := b.String()
	for strings.Contains(raw, "..") {
		raw = strings.ReplaceAll(raw, "..", "-")
	}
	var cleaned strings.Builder
	lastDash := false
	for _, r := range raw {
		if r == '-' {
			if !lastDash {
				cleaned.WriteRune('-')
				lastDash = true
			}
		} else {
			cleaned.WriteRune(r)
			lastDash = false
		}
	}
	res := strings.Trim(cleaned.String(), "-.")
	if res == "" || res == "." || res == ".." {
		return "workspace"
	}
	return res
}

func normalizeStringSlice(in []string) []string {
	if len(in) == 0 {
		return []string{}
	}
	out := make([]string, 0, len(in))
	seen := make(map[string]bool, len(in))
	for _, item := range in {
		trimmed := strings.TrimSpace(item)
		if trimmed == "" || seen[trimmed] {
			continue
		}
		seen[trimmed] = true
		out = append(out, trimmed)
	}
	return out
}

func normalizeCategory(cat string) string {
	switch strings.ToLower(strings.TrimSpace(cat)) {
	case "experience", "project", "skill", "cert":
		return strings.ToLower(strings.TrimSpace(cat))
	default:
		return "project"
	}
}

func normalizePrivacyTier(tier string) string {
	switch strings.ToLower(strings.TrimSpace(tier)) {
	case "private_only", "anonymized", "public_ready":
		return strings.ToLower(strings.TrimSpace(tier))
	default:
		return "anonymized"
	}
}

func isValidPrivacyTier(tier string) bool {
	switch strings.ToLower(strings.TrimSpace(tier)) {
	case "private_only", "anonymized", "public_ready":
		return true
	default:
		return false
	}
}

func normalizeTrustTier(tier string) string {
	switch strings.TrimSpace(tier) {
	case "L1_self", "L2_logged", "L3_public", "L4_attested":
		return strings.TrimSpace(tier)
	default:
		return "L1_self"
	}
}

func normalizeAssetDraft(d CareerAssetDraft) CareerAssetDraft {
	d.Category = normalizeCategory(d.Category)
	d.Org = strings.TrimSpace(d.Org)
	d.Role = strings.TrimSpace(d.Role)
	d.Title = strings.TrimSpace(d.Title)
	d.StartISO = strings.TrimSpace(d.StartISO)
	d.EndISO = strings.TrimSpace(d.EndISO)
	d.Star = STARPayload{
		Situation: strings.TrimSpace(d.Star.Situation),
		Task:      strings.TrimSpace(d.Star.Task),
		Action:    strings.TrimSpace(d.Star.Action),
		Result:    strings.TrimSpace(d.Star.Result),
	}
	d.Metrics = normalizeStringSlice(d.Metrics)
	d.Skills = normalizeStringSlice(d.Skills)
	d.PrivacyTier = normalizePrivacyTier(d.PrivacyTier)
	return d
}

func normalizeCareerAsset(a CareerAsset) CareerAsset {
	a.Category = normalizeCategory(a.Category)
	a.Org = strings.TrimSpace(a.Org)
	a.Role = strings.TrimSpace(a.Role)
	a.Title = strings.TrimSpace(a.Title)
	a.StartISO = strings.TrimSpace(a.StartISO)
	a.EndISO = strings.TrimSpace(a.EndISO)
	a.Star = STARPayload{
		Situation: strings.TrimSpace(a.Star.Situation),
		Task:      strings.TrimSpace(a.Star.Task),
		Action:    strings.TrimSpace(a.Star.Action),
		Result:    strings.TrimSpace(a.Star.Result),
	}
	a.Metrics = normalizeStringSlice(a.Metrics)
	a.Skills = normalizeStringSlice(a.Skills)
	a.PrivacyTier = normalizePrivacyTier(a.PrivacyTier)
	a.TrustTier = normalizeTrustTier(a.TrustTier)
	if a.Version <= 0 {
		a.Version = 1
	}
	return a
}

func normalizeJDRequirements(r JDRequirements) JDRequirements {
	r.Title = strings.TrimSpace(r.Title)
	r.Company = strings.TrimSpace(r.Company)
	r.MustHaveSkills = normalizeStringSlice(r.MustHaveSkills)
	r.NiceToHaveSkills = normalizeStringSlice(r.NiceToHaveSkills)
	r.Keywords = normalizeStringSlice(r.Keywords)
	r.Responsibilities = normalizeStringSlice(r.Responsibilities)
	r.Summary = strings.TrimSpace(r.Summary)
	return r
}

func normalizeCompiledItems(items []CompiledResumeItem) []CompiledResumeItem {
	if len(items) == 0 {
		return []CompiledResumeItem{}
	}
	out := make([]CompiledResumeItem, 0, len(items))
	for _, it := range items {
		if strings.TrimSpace(it.ID) == "" {
			it.ID = "item-" + uuid.NewString()
		}
		it.SourceAssetID = strings.TrimSpace(it.SourceAssetID)
		switch strings.ToLower(strings.TrimSpace(it.Section)) {
		case "summary", "experience", "project", "skill", "cert":
			it.Section = strings.ToLower(strings.TrimSpace(it.Section))
		default:
			it.Section = "experience"
		}
		it.Heading = strings.TrimSpace(it.Heading)
		it.Subheading = strings.TrimSpace(it.Subheading)
		it.Period = strings.TrimSpace(it.Period)
		it.Bullets = normalizeStringSlice(it.Bullets)
		if len(it.Metrics) > 0 {
			it.Metrics = normalizeStringSlice(it.Metrics)
		}
		if len(it.Skills) > 0 {
			it.Skills = normalizeStringSlice(it.Skills)
		}
		out = append(out, it)
	}
	return out
}

func normalizeResumeTemplate(t ResumeTemplate) ResumeTemplate {
	t.Name = strings.TrimSpace(t.Name)
	if t.Name == "" {
		t.Name = "未命名履歷模板"
	}
	switch strings.TrimSpace(t.Kind) {
	case "role_preset", "jd_snapshot":
	default:
		if strings.TrimSpace(t.JDURL) != "" || strings.TrimSpace(t.JDRawText) != "" || t.JDRequirements != nil {
			t.Kind = "jd_snapshot"
		} else {
			t.Kind = "role_preset"
		}
	}
	switch strings.TrimSpace(t.TargetPlatform) {
	case "ats_pdf", "104", "1111", "cake", "en_cv":
	default:
		t.TargetPlatform = "ats_pdf"
	}
	switch strings.TrimSpace(t.LayoutVariant) {
	case "104_ats", "cake_dense", "en_cv":
	default:
		if t.TargetPlatform == "en_cv" {
			t.LayoutVariant = "en_cv"
		} else if t.TargetPlatform == "cake" {
			t.LayoutVariant = "cake_dense"
		} else {
			t.LayoutVariant = "104_ats"
		}
	}
	t.JDURL = strings.TrimSpace(t.JDURL)
	t.JDRawText = strings.TrimSpace(t.JDRawText)
	if t.JDRequirements != nil {
		norm := normalizeJDRequirements(*t.JDRequirements)
		t.JDRequirements = &norm
	}
	t.SelectedItems = normalizeCompiledItems(t.SelectedItems)
	return t
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
