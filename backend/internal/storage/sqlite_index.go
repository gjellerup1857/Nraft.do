package storage

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"

	"github.com/google/uuid"
	_ "modernc.org/sqlite"
	"nraft.do/backend/internal/model"
)

const (
	// CurrentIndexSchemaVersion 嵌入式工作區 SQLite 索引版本；遞增時自動觸發無痛自癒重建
	CurrentIndexSchemaVersion = 2
	// StandaloneTaskBlockID 獨立任務文件在 tasks_idx 中固定的虛擬 block_id
	StandaloneTaskBlockID = "__doc__"
)

var sqliteMagicHeader = []byte("SQLite format 3\x00")

// DocGraphMetaRow 供 GraphHandler 讀取的輕量文檔屬性摘要（免除每次請求全掃磁碟 docs/*.json）
type DocGraphMetaRow struct {
	DocID       string
	IsTask      bool
	IsSubDoc    bool
	ParentDocID string
	DeletedAt   int64
	SubDocIDs   []string
	UpdatedAt   int64
}

// WorkspaceIndex 封裝單一工作區的嵌入式無 CGO SQLite 索引實例
type WorkspaceIndex struct {
	dataDir string
	wsID    string
	dbPath  string

	mu       sync.Mutex
	db       *sql.DB
	fileInfo os.FileInfo
}

var (
	wsIndexRegistryMu sync.Mutex
	wsIndexRegistry   = make(map[string]*WorkspaceIndex)
)

func wsIndexKey(dataDir, wsID string) string {
	return filepath.Clean(dataDir) + "::" + wsID
}

// GetWorkspaceIndex 取得並確保指定工作區的嵌入式 index.sqlite 可用；
// 若檔案不存在、遭外部刪除/毀損或 schema_version 過舊，會自動刪除壞檔並依 docs/*.json 與 meta.json 自癒重建。
func GetWorkspaceIndex(dataDir, wsID string) (*WorkspaceIndex, error) {
	if strings.TrimSpace(dataDir) == "" || strings.TrimSpace(wsID) == "" {
		return nil, fmt.Errorf("invalid dataDir or workspaceId")
	}
	key := wsIndexKey(dataDir, wsID)

	wsIndexRegistryMu.Lock()
	idx, ok := wsIndexRegistry[key]
	if !ok {
		idx = &WorkspaceIndex{
			dataDir: filepath.Clean(dataDir),
			wsID:    wsID,
			dbPath:  filepath.Join(dataDir, "workspaces", wsID, "index.sqlite"),
		}
		wsIndexRegistry[key] = idx
	}
	wsIndexRegistryMu.Unlock()

	if err := idx.ensureReady(); err != nil {
		return nil, err
	}
	return idx, nil
}

// CloseWorkspaceIndex 關閉並移出指定工作區的索引快取（供測試清理或工作區移除使用）
func CloseWorkspaceIndex(dataDir, wsID string) {
	key := wsIndexKey(dataDir, wsID)
	wsIndexRegistryMu.Lock()
	idx, ok := wsIndexRegistry[key]
	if ok {
		delete(wsIndexRegistry, key)
	}
	wsIndexRegistryMu.Unlock()

	if ok && idx != nil {
		idx.Close()
	}
}

// CloseAllWorkspaceIndexes 優雅關閉所有已開啟的 SQLite 連線
func CloseAllWorkspaceIndexes() {
	wsIndexRegistryMu.Lock()
	all := make([]*WorkspaceIndex, 0, len(wsIndexRegistry))
	for k, idx := range wsIndexRegistry {
		all = append(all, idx)
		delete(wsIndexRegistry, k)
	}
	wsIndexRegistryMu.Unlock()

	for _, idx := range all {
		idx.Close()
	}
}

// Close 關閉底層 SQLite 連線
func (idx *WorkspaceIndex) Close() {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if idx.db != nil {
		_ = idx.db.Close()
		idx.db = nil
		idx.fileInfo = nil
	}
}

func hasValidSQLiteHeader(path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	header := make([]byte, len(sqliteMagicHeader))
	n, err := f.Read(header)
	if err != nil || n < len(sqliteMagicHeader) {
		return false
	}
	return bytes.Equal(header, sqliteMagicHeader)
}

func removeSQLiteFiles(dbPath string) {
	_ = os.Remove(dbPath)
	_ = os.Remove(dbPath + "-wal")
	_ = os.Remove(dbPath + "-shm")
	_ = os.Remove(dbPath + "-journal")
}

func (idx *WorkspaceIndex) ensureReady() error {
	idx.mu.Lock()
	defer idx.mu.Unlock()

	// 若已有快取連線，先檢查底層磁碟檔案是否仍為同一個健康 SQLite 檔（偵測外部刪除或毀損）
	if idx.db != nil {
		fi, statErr := os.Stat(idx.dbPath)
		if statErr == nil && idx.fileInfo != nil && os.SameFile(fi, idx.fileInfo) && hasValidSQLiteHeader(idx.dbPath) {
			return nil
		}
		_ = idx.db.Close()
		idx.db = nil
		idx.fileInfo = nil
	}

	return idx.openOrRebuildLocked()
}

func (idx *WorkspaceIndex) openOrRebuildLocked() error {
	wsDir := filepath.Dir(idx.dbPath)
	if err := os.MkdirAll(wsDir, 0755); err != nil {
		return fmt.Errorf("create workspace dir failed: %w", err)
	}

	needRebuild := false
	if _, err := os.Stat(idx.dbPath); os.IsNotExist(err) {
		needRebuild = true
	} else if !hasValidSQLiteHeader(idx.dbPath) {
		log.Printf("[SQLiteIndex] 偵測到 %s 標頭損壞，將刪除並自動自癒重建", idx.dbPath)
		removeSQLiteFiles(idx.dbPath)
		needRebuild = true
	}

	if !needRebuild {
		db, err := openSQLiteDB(idx.dbPath)
		if err != nil {
			log.Printf("[SQLiteIndex] 開啟 %s 失敗 (%v)，將刪除並自動自癒重建", idx.dbPath, err)
			removeSQLiteFiles(idx.dbPath)
			needRebuild = true
		} else {
			if healthy, reason := checkSQLiteHealth(db); !healthy {
				log.Printf("[SQLiteIndex] %s 健康檢查未通過 (%s)，將刪除並自動自癒重建", idx.dbPath, reason)
				_ = db.Close()
				removeSQLiteFiles(idx.dbPath)
				needRebuild = true
			} else {
				_ = ensureOptionalSQLiteTables(db)
				idx.db = db
				idx.fileInfo, _ = os.Stat(idx.dbPath)
				_ = idx.hydrateUserRemindersFromDiskIfEmptyLocked()
				return nil
			}
		}
	}

	// 建立全新資料庫並從磁碟 docs/*.json 與 meta.json 自癒重建
	removeSQLiteFiles(idx.dbPath)
	db, err := openSQLiteDB(idx.dbPath)
	if err != nil {
		return fmt.Errorf("open fresh sqlite failed: %w", err)
	}
	if err := initSQLiteSchema(db); err != nil {
		_ = db.Close()
		removeSQLiteFiles(idx.dbPath)
		return fmt.Errorf("init sqlite schema failed: %w", err)
	}
	idx.db = db
	idx.fileInfo, _ = os.Stat(idx.dbPath)

	if err := idx.rebuildFromDiskLocked(); err != nil {
		log.Printf("[SQLiteIndex] 重建工作區 %s 索引時發生警告: %v", idx.wsID, err)
	}
	return nil
}

func openSQLiteDB(dbPath string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		return nil, err
	}
	// 每工作區單連線序列化存取，搭配 WAL 與 busy_timeout 徹底避免 SQLITE_BUSY 與競態
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	pragmas := []string{
		"PRAGMA journal_mode = WAL;",
		"PRAGMA synchronous = NORMAL;",
		"PRAGMA busy_timeout = 5000;",
		"PRAGMA temp_store = MEMORY;",
	}
	for _, p := range pragmas {
		if _, err := db.Exec(p); err != nil {
			_ = db.Close()
			return nil, fmt.Errorf("exec %s failed: %w", p, err)
		}
	}
	return db, nil
}

func checkSQLiteHealth(db *sql.DB) (bool, string) {
	var checkRes string
	if err := db.QueryRow("PRAGMA quick_check;").Scan(&checkRes); err != nil {
		return false, fmt.Sprintf("quick_check error: %v", err)
	}
	if strings.ToLower(strings.TrimSpace(checkRes)) != "ok" {
		return false, fmt.Sprintf("quick_check=%s", checkRes)
	}

	var verStr string
	if err := db.QueryRow("SELECT value FROM schema_meta WHERE key = 'schema_version';").Scan(&verStr); err != nil {
		return false, fmt.Sprintf("missing schema_version: %v", err)
	}
	ver, err := strconv.Atoi(strings.TrimSpace(verStr))
	if err != nil || ver != CurrentIndexSchemaVersion {
		return false, fmt.Sprintf("schema_version mismatch: got=%q want=%d", verStr, CurrentIndexSchemaVersion)
	}

	// 驗證核心資料表皆存在
	requiredTables := []string{"tasks_idx", "daily_notes_idx", "date_mentions_idx", "notifications", "notification_reads", "doc_graph_meta"}
	for _, tbl := range requiredTables {
		var name string
		if err := db.QueryRow("SELECT name FROM sqlite_master WHERE type='table' AND name=?;", tbl).Scan(&name); err != nil || name != tbl {
			return false, fmt.Sprintf("missing table %s", tbl)
		}
	}
	return true, ""
}

func initSQLiteSchema(db *sql.DB) error {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS schema_meta (
			key   TEXT PRIMARY KEY,
			value TEXT NOT NULL
		);`,
		`CREATE TABLE IF NOT EXISTS tasks_idx (
			task_key       TEXT PRIMARY KEY,
			doc_id         TEXT NOT NULL,
			block_id       TEXT NOT NULL,
			is_standalone  INTEGER NOT NULL,
			doc_title      TEXT NOT NULL,
			content        TEXT NOT NULL,
			status         TEXT NOT NULL,
			scheduled_iso  TEXT NOT NULL DEFAULT '',
			due_iso        TEXT NOT NULL DEFAULT '',
			reminder_at    INTEGER NOT NULL DEFAULT 0,
			reminded_at    INTEGER NOT NULL DEFAULT 0,
			category       TEXT NOT NULL DEFAULT '',
			flag           INTEGER NOT NULL DEFAULT 0,
			source_doc_id  TEXT NOT NULL DEFAULT '',
			owner_email    TEXT NOT NULL DEFAULT '',
			updated_at     INTEGER NOT NULL
		);`,
		`CREATE INDEX IF NOT EXISTS idx_tasks_sched ON tasks_idx(scheduled_iso, status);`,
		`CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks_idx(due_iso, status);`,
		`CREATE INDEX IF NOT EXISTS idx_tasks_rem ON tasks_idx(reminder_at, reminded_at);`,
		`CREATE INDEX IF NOT EXISTS idx_tasks_doc ON tasks_idx(doc_id);`,
		`CREATE TABLE IF NOT EXISTS daily_notes_idx (
			daily_date TEXT PRIMARY KEY,
			doc_id     TEXT NOT NULL UNIQUE,
			title      TEXT NOT NULL,
			updated_at INTEGER NOT NULL
		);`,
		`CREATE TABLE IF NOT EXISTS date_mentions_idx (
			target_date   TEXT NOT NULL,
			source_doc_id TEXT NOT NULL,
			block_id      TEXT NOT NULL,
			snippet       TEXT NOT NULL,
			PRIMARY KEY (target_date, source_doc_id, block_id)
		);`,
		`CREATE TABLE IF NOT EXISTS notifications (
			id         TEXT PRIMARY KEY,
			user_email TEXT NOT NULL,
			kind       TEXT NOT NULL,
			doc_id     TEXT NOT NULL DEFAULT '',
			block_id   TEXT NOT NULL DEFAULT '',
			actor      TEXT NOT NULL DEFAULT '',
			payload    TEXT NOT NULL,
			read_at    INTEGER NOT NULL DEFAULT 0,
			created_at INTEGER NOT NULL
		);`,
		`CREATE INDEX IF NOT EXISTS idx_notif_user_read ON notifications(user_email, read_at, created_at);`,
		`CREATE TABLE IF NOT EXISTS notification_reads (
			notification_id TEXT NOT NULL,
			user_email      TEXT NOT NULL,
			read_at         INTEGER NOT NULL,
			PRIMARY KEY (notification_id, user_email)
		);`,
		`CREATE INDEX IF NOT EXISTS idx_notif_reads_user ON notification_reads(user_email, notification_id);`,
		`CREATE TABLE IF NOT EXISTS doc_graph_meta (
			doc_id           TEXT PRIMARY KEY,
			is_task          INTEGER NOT NULL DEFAULT 0,
			is_sub_doc       INTEGER NOT NULL DEFAULT 0,
			parent_doc_id    TEXT NOT NULL DEFAULT '',
			deleted_at       INTEGER NOT NULL DEFAULT 0,
			sub_doc_ids_json TEXT NOT NULL DEFAULT '[]',
			updated_at       INTEGER NOT NULL DEFAULT 0
		);`,
	}
	for _, stmt := range stmts {
		if _, err := db.Exec(stmt); err != nil {
			return err
		}
	}
	if err := ensureOptionalSQLiteTables(db); err != nil {
		return err
	}
	_, err := db.Exec(
		`INSERT OR REPLACE INTO schema_meta(key, value) VALUES('schema_version', ?);`,
		strconv.Itoa(CurrentIndexSchemaVersion),
	)
	return err
}

func ensureOptionalSQLiteTables(db *sql.DB) error {
	optionalStmts := []string{
		`CREATE TABLE IF NOT EXISTS block_reminders_idx (
			reminder_key TEXT PRIMARY KEY,
			doc_id       TEXT NOT NULL,
			block_id     TEXT NOT NULL,
			doc_title    TEXT NOT NULL,
			label        TEXT NOT NULL,
			reminder_at  INTEGER NOT NULL DEFAULT 0,
			reminded_at  INTEGER NOT NULL DEFAULT 0,
			owner_email  TEXT NOT NULL DEFAULT '',
			updated_at   INTEGER NOT NULL DEFAULT 0
		);`,
		`CREATE INDEX IF NOT EXISTS idx_block_rem_due ON block_reminders_idx(reminder_at, reminded_at);`,
		`CREATE INDEX IF NOT EXISTS idx_block_rem_doc ON block_reminders_idx(doc_id);`,
		`CREATE TABLE IF NOT EXISTS user_reminders (
			id          TEXT PRIMARY KEY,
			title       TEXT NOT NULL,
			preset      TEXT NOT NULL DEFAULT 'later',
			reminder_at INTEGER NOT NULL DEFAULT 0,
			reminded_at INTEGER NOT NULL DEFAULT 0,
			resolved_at INTEGER NOT NULL DEFAULT 0,
			doc_id      TEXT NOT NULL DEFAULT '',
			block_id    TEXT NOT NULL DEFAULT '',
			doc_title   TEXT NOT NULL DEFAULT '',
			owner_email TEXT NOT NULL DEFAULT '',
			created_at  INTEGER NOT NULL DEFAULT 0,
			updated_at  INTEGER NOT NULL DEFAULT 0
		);`,
		`CREATE INDEX IF NOT EXISTS idx_user_rem_owner ON user_reminders(owner_email, resolved_at, reminder_at);`,
		`CREATE INDEX IF NOT EXISTS idx_user_rem_due ON user_reminders(resolved_at, reminder_at, reminded_at);`,
	}
	for _, stmt := range optionalStmts {
		if _, err := db.Exec(stmt); err != nil {
			return err
		}
	}
	return nil
}

func (idx *WorkspaceIndex) remindersFilePath() string {
	return filepath.Join(filepath.Dir(idx.dbPath), "reminders.json")
}

func (idx *WorkspaceIndex) hydrateUserRemindersFromDiskIfEmptyLocked() error {
	if idx.db == nil {
		return nil
	}
	var count int
	if err := idx.db.QueryRow(`SELECT COUNT(*) FROM user_reminders;`).Scan(&count); err != nil || count > 0 {
		return err
	}
	var diskReminders []model.ReminderItem
	if err := ReadJSON(idx.remindersFilePath(), &diskReminders); err != nil || len(diskReminders) == 0 {
		return nil
	}
	tx, err := idx.db.Begin()
	if err != nil {
		return err
	}
	for _, r := range diskReminders {
		if strings.TrimSpace(r.ID) == "" || strings.TrimSpace(r.Title) == "" {
			continue
		}
		if _, err := tx.Exec(
			`INSERT OR REPLACE INTO user_reminders(
				id, title, preset, reminder_at, reminded_at, resolved_at, doc_id, block_id, doc_title, owner_email, created_at, updated_at
			) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
			r.ID, r.Title, r.Preset, r.ReminderAt, r.RemindedAt, r.ResolvedAt,
			r.DocID, r.BlockID, r.DocTitle, strings.ToLower(strings.TrimSpace(r.OwnerEmail)), r.CreatedAt, r.UpdatedAt,
		); err != nil {
			_ = tx.Rollback()
			return err
		}
	}
	return tx.Commit()
}

func (idx *WorkspaceIndex) persistUserRemindersLocked() error {
	if idx.db == nil {
		return nil
	}
	rows, err := idx.db.Query(
		`SELECT id, title, preset, reminder_at, reminded_at, resolved_at, doc_id, block_id, doc_title, owner_email, created_at, updated_at
		 FROM user_reminders
		 ORDER BY created_at DESC, id ASC;`,
	)
	if err != nil {
		return err
	}
	defer rows.Close()

	list := make([]model.ReminderItem, 0)
	for rows.Next() {
		var r model.ReminderItem
		if scanErr := rows.Scan(
			&r.ID, &r.Title, &r.Preset, &r.ReminderAt, &r.RemindedAt, &r.ResolvedAt,
			&r.DocID, &r.BlockID, &r.DocTitle, &r.OwnerEmail, &r.CreatedAt, &r.UpdatedAt,
		); scanErr != nil {
			return scanErr
		}
		r.Source = "custom"
		list = append(list, r)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return WriteJSONAtomic(idx.remindersFilePath(), list)
}

func (idx *WorkspaceIndex) rebuildFromDiskLocked() error {
	wsDir := filepath.Join(idx.dataDir, "workspaces", idx.wsID)
	metaPath := filepath.Join(wsDir, "meta.json")
	var meta model.WorkspaceMeta
	hasMeta := ReadJSON(metaPath, &meta) == nil

	docsDir := filepath.Join(wsDir, "docs")
	entries, err := os.ReadDir(docsDir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}

	tx, err := idx.db.Begin()
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			_ = tx.Rollback()
		}
	}()

	for _, table := range []string{"tasks_idx", "daily_notes_idx", "date_mentions_idx", "doc_graph_meta", "block_reminders_idx"} {
		if _, err = tx.Exec("DELETE FROM " + table); err != nil {
			return err
		}
	}

	wsOwner := strings.ToLower(strings.TrimSpace(meta.OwnerEmail))
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		docID := strings.TrimSuffix(e.Name(), ".json")
		var doc model.Document
		if readErr := ReadJSON(filepath.Join(docsDir, e.Name()), &doc); readErr != nil {
			continue
		}
		if doc.ID == "" {
			doc.ID = docID
		}
		if hasMeta && meta.DocMeta != nil {
			if summary, ok := meta.DocMeta[doc.ID]; ok {
				if doc.DeletedAt == 0 && summary.DeletedAt > 0 {
					doc.DeletedAt = summary.DeletedAt
				}
				if !doc.IsTask && summary.IsTask {
					doc.IsTask = true
				}
				if !doc.IsSubDoc && summary.IsSubDoc {
					doc.IsSubDoc = true
				}
				if strings.TrimSpace(doc.ParentDocID) == "" && strings.TrimSpace(summary.ParentDocID) != "" {
					doc.ParentDocID = summary.ParentDocID
				}
			}
		}
		if err = upsertDocTx(tx, doc, wsOwner); err != nil {
			return err
		}
	}

	if err = tx.Commit(); err != nil {
		return err
	}
	_, _ = idx.db.Exec(`INSERT OR REPLACE INTO schema_meta(key, value) VALUES('comments_backfilled_v1', '1');`)
	_ = idx.hydrateUserRemindersFromDiskIfEmptyLocked()
	return nil
}

// RebuildFromDisk 強制依磁碟 docs/*.json 與 meta.json 重建索引（供維護或測試呼叫）
func (idx *WorkspaceIndex) RebuildFromDisk() error {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if idx.db == nil {
		if err := idx.openOrRebuildLocked(); err != nil {
			return err
		}
		return nil
	}
	return idx.rebuildFromDiskLocked()
}

// NormalizeTaskStatus 正規化任務狀態字串
func NormalizeTaskStatus(raw string, checked, canceled bool) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "todo", "in_progress", "done", "canceled":
		return strings.ToLower(strings.TrimSpace(raw))
	}
	if canceled {
		return "canceled"
	}
	if checked {
		return "done"
	}
	return "todo"
}

func extractMetaString(meta map[string]interface{}, keys ...string) string {
	if meta == nil {
		return ""
	}
	for _, k := range keys {
		if v, ok := meta[k].(string); ok && strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func extractMetaBool(meta map[string]interface{}, keys ...string) bool {
	if meta == nil {
		return false
	}
	for _, k := range keys {
		if v, ok := meta[k].(bool); ok {
			return v
		}
	}
	return false
}

func extractMetaInt64(meta map[string]interface{}, keys ...string) int64 {
	if meta == nil {
		return 0
	}
	for _, k := range keys {
		raw, ok := meta[k]
		if !ok || raw == nil {
			continue
		}
		switch v := raw.(type) {
		case float64:
			if v > 0 {
				return int64(v)
			}
		case int64:
			if v > 0 {
				return v
			}
		case int:
			if v > 0 {
				return int64(v)
			}
		case json.Number:
			if n, err := v.Int64(); err == nil && n > 0 {
				return n
			}
		case string:
			if n, err := strconv.ParseInt(strings.TrimSpace(v), 10, 64); err == nil && n > 0 {
				return n
			}
		}
	}
	return 0
}

func extractSubDocIDsFromBlocks(doc model.Document) []string {
	seen := make(map[string]bool)
	var ids []string
	for _, blk := range doc.Blocks {
		if blk.Meta == nil {
			continue
		}
		grp, _ := blk.Meta["group"].(string)
		if blk.Type != "card" && blk.Type != "page" && blk.Type != "todo" && grp != "card" && grp != "page" {
			continue
		}
		subID, _ := blk.Meta["subDocId"].(string)
		subID = strings.TrimSpace(subID)
		if subID == "" || subID == doc.ID || strings.ContainsAny(subID, "/\\") || strings.Contains(subID, "..") || seen[subID] {
			continue
		}
		seen[subID] = true
		ids = append(ids, subID)
	}
	return ids
}

// ExtractTasksFromDocument 從單篇文檔萃取統一任務項目（獨立任務為 __doc__，普通筆記為內嵌 todo 區塊）
func ExtractTasksFromDocument(doc model.Document, fallbackOwnerEmail string) []model.UnifiedTaskItem {
	if doc.ID == "" || doc.DeletedAt > 0 {
		return nil
	}
	baseMs := DocBaseTimestampMs(doc)
	owner := strings.ToLower(strings.TrimSpace(doc.OwnerEmail))
	if owner == "" {
		owner = strings.ToLower(strings.TrimSpace(fallbackOwnerEmail))
	}
	updatedAt := NormalizeTimestampMs(doc.UpdatedAt, baseMs)
	title := strings.TrimSpace(doc.Title)
	if title == "" {
		title = "未命名文件"
	}

	if doc.IsTask {
		status := NormalizeTaskStatus(doc.TaskStatus, doc.TaskChecked, doc.TaskCanceled)
		schedISO := ResolveDeterministicISO(doc.TaskScheduledISO, baseMs)
		if schedISO == "" {
			schedISO = ResolveDeterministicISO(doc.TaskSchedule, baseMs)
		}
		dueISO := ResolveDeterministicISO(doc.TaskDueISO, baseMs)
		if dueISO == "" {
			dueISO = ResolveDeterministicISO(doc.TaskDueDate, baseMs)
		}
		remAt := doc.TaskReminderAt
		if remAt > 0 {
			remAt = NormalizeTimestampMs(remAt, 0)
		} else if strings.TrimSpace(doc.TaskReminder) != "" {
			remAt = ParseReminderTimestampMs(doc.TaskReminder)
		}
		content := title
		if content == "未命名文件" {
			for _, blk := range doc.Blocks {
				if c := strings.TrimSpace(blk.Content); c != "" {
					content = c
					break
				}
			}
		}
		return []model.UnifiedTaskItem{
			{
				TaskKey:      doc.ID + "::" + StandaloneTaskBlockID,
				DocID:        doc.ID,
				BlockID:      StandaloneTaskBlockID,
				IsStandalone: true,
				DocTitle:     title,
				Content:      content,
				Status:       status,
				ScheduledISO: schedISO,
				DueISO:       dueISO,
				ReminderAt:   remAt,
				Flag:         doc.TaskFlag,
				Category:     strings.TrimSpace(doc.TaskCategory),
				SourceDocID:  strings.TrimSpace(doc.SourceDocID),
				OwnerEmail:   owner,
				UpdatedAt:    updatedAt,
			},
		}
	}

	var tasks []model.UnifiedTaskItem
	seenBlocks := make(map[string]bool)
	for _, blk := range doc.Blocks {
		if blk.Type != "todo" || strings.TrimSpace(blk.ID) == "" || seenBlocks[blk.ID] {
			continue
		}
		content := strings.TrimSpace(blk.Content)
		schedISO := ResolveDeterministicISO(extractMetaString(blk.Meta, "taskScheduledIso", "scheduledIso"), baseMs)
		if schedISO == "" {
			schedISO = ResolveDeterministicISO(extractMetaString(blk.Meta, "taskSchedule", "schedule"), baseMs)
		}
		dueISO := ResolveDeterministicISO(extractMetaString(blk.Meta, "taskDueIso", "dueIso"), baseMs)
		if dueISO == "" {
			dueISO = ResolveDeterministicISO(extractMetaString(blk.Meta, "taskDueDate", "dueDate"), baseMs)
		}
		remAt := extractMetaInt64(blk.Meta, "taskReminderAt", "reminderAt")
		if remAt > 0 {
			remAt = NormalizeTimestampMs(remAt, 0)
		} else if remStr := extractMetaString(blk.Meta, "taskReminder", "reminder"); remStr != "" {
			remAt = ParseReminderTimestampMs(remStr)
		}
		flag := extractMetaBool(blk.Meta, "flag", "taskFlag")
		category := extractMetaString(blk.Meta, "category", "taskCategory")

		// 略過無文字且無任何排程/提醒/旗標的空佔位 todo 行
		if content == "" && schedISO == "" && dueISO == "" && remAt == 0 && !flag {
			continue
		}

		seenBlocks[blk.ID] = true
		checked := extractMetaBool(blk.Meta, "checked", "taskChecked")
		canceled := extractMetaBool(blk.Meta, "canceled", "taskCanceled")
		status := NormalizeTaskStatus(extractMetaString(blk.Meta, "taskStatus", "status"), checked, canceled)

		tasks = append(tasks, model.UnifiedTaskItem{
			TaskKey:      doc.ID + "::" + blk.ID,
			DocID:        doc.ID,
			BlockID:      blk.ID,
			IsStandalone: false,
			DocTitle:     title,
			Content:      content,
			Status:       status,
			ScheduledISO: schedISO,
			DueISO:       dueISO,
			ReminderAt:   remAt,
			Flag:         flag,
			Category:     category,
			SourceDocID:  doc.ID,
			OwnerEmail:   owner,
			UpdatedAt:    updatedAt,
		})
	}
	return tasks
}

type existingReminderState struct {
	reminderAt int64
	remindedAt int64
}

// CommentNotificationID 回傳文件區塊評論對應的確定性通知 ID
func CommentNotificationID(docID, blockID, commentID string) string {
	return fmt.Sprintf("cmtnotif::%s::%s::%s", docID, blockID, commentID)
}

func syncDocCommentsToNotificationsTx(tx *sql.Tx, doc model.Document, docTitle, blockOwner string) error {
	if doc.DeletedAt > 0 {
		_, _ = tx.Exec(`DELETE FROM notification_reads WHERE notification_id IN (SELECT id FROM notifications WHERE kind = 'comment' AND doc_id = ?);`, doc.ID)
		_, _ = tx.Exec(`DELETE FROM notifications WHERE kind = 'comment' AND doc_id = ?;`, doc.ID)
		return nil
	}

	activeIDs := make(map[string]bool)
	docUpdatedAt := NormalizeTimestampMs(doc.UpdatedAt, 0)

	for _, blk := range doc.Blocks {
		if strings.TrimSpace(blk.ID) == "" || blk.Meta == nil {
			continue
		}
		rawComments, ok := blk.Meta["comments"]
		if !ok || rawComments == nil {
			continue
		}
		arr, ok := rawComments.([]interface{})
		if !ok {
			continue
		}
		for _, entry := range arr {
			m, ok := entry.(map[string]interface{})
			if !ok {
				continue
			}
			cmtID := extractMetaString(m, "id")
			content := extractMetaString(m, "content")
			if cmtID == "" || content == "" {
				continue
			}
			quote := extractMetaString(m, "quote")
			author := extractMetaString(m, "author")
			if author == "" {
				author = "使用者"
			}
			createdAt := extractMetaInt64(m, "createdAt")
			if createdAt <= 0 {
				createdAt = docUpdatedAt
			}
			if createdAt <= 0 {
				createdAt = 1
			}
			resolvedAt := extractMetaInt64(m, "resolvedAt")

			notifID := CommentNotificationID(doc.ID, blk.ID, cmtID)
			activeIDs[notifID] = true

			payloadObj := map[string]interface{}{
				"commentId":  cmtID,
				"author":     author,
				"content":    content,
				"quote":      quote,
				"docTitle":   docTitle,
				"blockType":  blk.Type,
				"resolvedAt": resolvedAt,
				"title":      fmt.Sprintf("%s 發表了評論", author),
				"message":    content,
			}
			payloadBytes, _ := json.Marshal(payloadObj)

			var existingID string
			scanErr := tx.QueryRow(`SELECT id FROM notifications WHERE id = ?;`, notifID).Scan(&existingID)
			if scanErr == sql.ErrNoRows {
				initialReadAt := int64(0)
				if resolvedAt > 0 {
					initialReadAt = resolvedAt
				}
				if _, err := tx.Exec(
					`INSERT INTO notifications(id, user_email, kind, doc_id, block_id, actor, payload, read_at, created_at)
					 VALUES(?, ?, 'comment', ?, ?, ?, ?, ?, ?);`,
					notifID, blockOwner, doc.ID, blk.ID, author, string(payloadBytes), initialReadAt, createdAt,
				); err != nil {
					return err
				}
			} else if scanErr == nil {
				// 僅刷新文案與引文（若評論標記已解決則順手標為已讀，絕不覆蓋未解決評論之既讀狀態）
				if resolvedAt > 0 {
					if _, err := tx.Exec(
						`UPDATE notifications SET actor = ?, payload = ?, read_at = CASE WHEN read_at = 0 THEN ? ELSE read_at END WHERE id = ?;`,
						author, string(payloadBytes), resolvedAt, notifID,
					); err != nil {
						return err
					}
				} else {
					if _, err := tx.Exec(
						`UPDATE notifications SET actor = ?, payload = ? WHERE id = ?;`,
						author, string(payloadBytes), notifID,
					); err != nil {
						return err
					}
				}
			}
		}
	}

	// 清除該文件內已被刪除的舊評論通知
	existingRows, qErr := tx.Query(`SELECT id FROM notifications WHERE kind = 'comment' AND doc_id = ?;`, doc.ID)
	if qErr == nil {
		var staleIDs []string
		for existingRows.Next() {
			var eid string
			if scanErr := existingRows.Scan(&eid); scanErr == nil && !activeIDs[eid] {
				staleIDs = append(staleIDs, eid)
			}
		}
		_ = existingRows.Close()
		for _, sid := range staleIDs {
			_, _ = tx.Exec(`DELETE FROM notification_reads WHERE notification_id = ?;`, sid)
			_, _ = tx.Exec(`DELETE FROM notifications WHERE id = ?;`, sid)
		}
	}
	return nil
}

// EnsureCommentsBackfilled 一次性將磁碟上既有文件的歷史評論同步進 notifications 表（冪等、不重複掃描）
func (idx *WorkspaceIndex) EnsureCommentsBackfilled() error {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if idx.db == nil {
		if err := idx.openOrRebuildLocked(); err != nil {
			return err
		}
	}
	var marker string
	if err := idx.db.QueryRow(`SELECT value FROM schema_meta WHERE key = 'comments_backfilled_v1';`).Scan(&marker); err == nil && marker == "1" {
		return nil
	}

	wsDir := filepath.Dir(idx.dbPath)
	var meta model.WorkspaceMeta
	_ = ReadJSON(filepath.Join(wsDir, "meta.json"), &meta)
	wsOwner := strings.ToLower(strings.TrimSpace(meta.OwnerEmail))

	docsDir := filepath.Join(wsDir, "docs")
	entries, err := os.ReadDir(docsDir)
	if err != nil {
		if os.IsNotExist(err) {
			_, _ = idx.db.Exec(`INSERT OR REPLACE INTO schema_meta(key, value) VALUES('comments_backfilled_v1', '1');`)
			return nil
		}
		return err
	}

	tx, err := idx.db.Begin()
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			_ = tx.Rollback()
		}
	}()

	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		docID := strings.TrimSuffix(e.Name(), ".json")
		var doc model.Document
		if readErr := ReadJSON(filepath.Join(docsDir, e.Name()), &doc); readErr != nil {
			continue
		}
		if doc.ID == "" {
			doc.ID = docID
		}
		if doc.DeletedAt > 0 {
			continue
		}
		if meta.DocMeta != nil {
			if summary, ok := meta.DocMeta[doc.ID]; ok && summary.DeletedAt > 0 {
				continue
			}
		}
		docTitle := strings.TrimSpace(doc.Title)
		if docTitle == "" {
			docTitle = "無標題頁面"
		}
		blockOwner := strings.ToLower(strings.TrimSpace(doc.OwnerEmail))
		if blockOwner == "" {
			blockOwner = wsOwner
		}
		if err = syncDocCommentsToNotificationsTx(tx, doc, docTitle, blockOwner); err != nil {
			return err
		}
	}
	if _, err = tx.Exec(`INSERT OR REPLACE INTO schema_meta(key, value) VALUES('comments_backfilled_v1', '1');`); err != nil {
		return err
	}
	err = tx.Commit()
	return err
}

func upsertDocTx(tx *sql.Tx, doc model.Document, fallbackOwnerEmail string) error {
	if strings.TrimSpace(doc.ID) == "" {
		return nil
	}

	// 1. 維護 doc_graph_meta（供 GraphHandler 毫秒查詢，不掃磁碟）
	subIDs := extractSubDocIDsFromBlocks(doc)
	subIDsBytes, _ := json.Marshal(subIDs)
	if _, err := tx.Exec(
		`INSERT OR REPLACE INTO doc_graph_meta(doc_id, is_task, is_sub_doc, parent_doc_id, deleted_at, sub_doc_ids_json, updated_at)
		 VALUES(?, ?, ?, ?, ?, ?, ?);`,
		doc.ID,
		boolToInt(doc.IsTask),
		boolToInt(doc.IsSubDoc),
		strings.TrimSpace(doc.ParentDocID),
		NormalizeTimestampMs(doc.DeletedAt, 0),
		string(subIDsBytes),
		NormalizeTimestampMs(doc.UpdatedAt, 0),
	); err != nil {
		return err
	}

	// 2. 先保留該文件既有任務的 reminded_at（避免普通存檔導致已觸發過的提醒重複發送）
	prevReminders := make(map[string]existingReminderState)
	rows, err := tx.Query(`SELECT task_key, reminder_at, reminded_at FROM tasks_idx WHERE doc_id = ?;`, doc.ID)
	if err == nil {
		for rows.Next() {
			var tk string
			var rAt, rdAt int64
			if scanErr := rows.Scan(&tk, &rAt, &rdAt); scanErr == nil {
				prevReminders[tk] = existingReminderState{reminderAt: rAt, remindedAt: rdAt}
			}
		}
		_ = rows.Close()
	}

	if _, err := tx.Exec(`DELETE FROM tasks_idx WHERE doc_id = ?;`, doc.ID); err != nil {
		return err
	}
	prevBlockReminders := make(map[string]existingReminderState)
	if bRows, bErr := tx.Query(`SELECT reminder_key, reminder_at, reminded_at FROM block_reminders_idx WHERE doc_id = ?;`, doc.ID); bErr == nil {
		for bRows.Next() {
			var rk string
			var rAt, rdAt int64
			if scanErr := bRows.Scan(&rk, &rAt, &rdAt); scanErr == nil {
				prevBlockReminders[rk] = existingReminderState{reminderAt: rAt, remindedAt: rdAt}
			}
		}
		_ = bRows.Close()
	}
	_, _ = tx.Exec(`DELETE FROM block_reminders_idx WHERE doc_id = ?;`, doc.ID)
	if _, err := tx.Exec(`DELETE FROM daily_notes_idx WHERE doc_id = ?;`, doc.ID); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM date_mentions_idx WHERE source_doc_id = ?;`, doc.ID); err != nil {
		return err
	}

	docTitle := strings.TrimSpace(doc.Title)
	if docTitle == "" {
		docTitle = "無標題頁面"
	}
	blockOwner := strings.ToLower(strings.TrimSpace(doc.OwnerEmail))
	if blockOwner == "" {
		blockOwner = strings.ToLower(strings.TrimSpace(fallbackOwnerEmail))
	}

	// 同步文件區塊／連結卡片評論至站內通知活動紀錄（軟刪除文件則清理該文件評論通知）
	if err := syncDocCommentsToNotificationsTx(tx, doc, docTitle, blockOwner); err != nil {
		return err
	}

	// 軟刪除文件不進活躍任務/每日筆記/日期提及索引
	if doc.DeletedAt > 0 {
		return nil
	}

	// 3.5 寫入非 todo 區塊（連結卡片、子頁卡片等）的到期提醒索引
	docUpdatedAt := NormalizeTimestampMs(doc.UpdatedAt, 0)
	for _, blk := range doc.Blocks {
		if blk.Type == "todo" || strings.TrimSpace(blk.ID) == "" || blk.Meta == nil {
			continue
		}
		remAt := extractMetaInt64(blk.Meta, "reminderAt", "taskReminderAt")
		if remAt > 0 {
			remAt = NormalizeTimestampMs(remAt, 0)
		} else if remStr := extractMetaString(blk.Meta, "reminder", "taskReminder"); remStr != "" {
			remAt = ParseReminderTimestampMs(remStr)
		}
		if remAt <= 0 {
			continue
		}
		label := extractMetaString(blk.Meta, "linkTitle", "cardTitle")
		if label == "" {
			label = strings.TrimSpace(blk.Content)
		}
		if label == "" {
			label = docTitle
		}
		rk := doc.ID + "::" + blk.ID
		var remindedAt int64
		if prev, ok := prevBlockReminders[rk]; ok && prev.reminderAt == remAt {
			remindedAt = prev.remindedAt
		}
		_, _ = tx.Exec(
			`INSERT OR REPLACE INTO block_reminders_idx(
				reminder_key, doc_id, block_id, doc_title, label, reminder_at, reminded_at, owner_email, updated_at
			) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?);`,
			rk, doc.ID, blk.ID, docTitle, label, remAt, remindedAt, blockOwner, docUpdatedAt,
		)
	}

	// 3. 寫入 tasks_idx
	tasks := ExtractTasksFromDocument(doc, fallbackOwnerEmail)
	for _, t := range tasks {
		var remindedAt int64
		if prev, ok := prevReminders[t.TaskKey]; ok && prev.reminderAt == t.ReminderAt && t.ReminderAt > 0 {
			remindedAt = prev.remindedAt
		}
		if _, err := tx.Exec(
			`INSERT OR REPLACE INTO tasks_idx(
				task_key, doc_id, block_id, is_standalone, doc_title, content, status,
				scheduled_iso, due_iso, reminder_at, reminded_at, category, flag,
				source_doc_id, owner_email, updated_at
			) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
			t.TaskKey, t.DocID, t.BlockID, boolToInt(t.IsStandalone), t.DocTitle, t.Content, t.Status,
			t.ScheduledISO, t.DueISO, t.ReminderAt, remindedAt, t.Category, boolToInt(t.Flag),
			t.SourceDocID, t.OwnerEmail, t.UpdatedAt,
		); err != nil {
			return err
		}
	}

	// 4. 寫入 daily_notes_idx
	if dailyDate := InferDailyDateFromDoc(doc); dailyDate != "" {
		_, _ = tx.Exec(
			`INSERT OR REPLACE INTO daily_notes_idx(daily_date, doc_id, title, updated_at) VALUES(?, ?, ?, ?);`,
			dailyDate, doc.ID, doc.Title, NormalizeTimestampMs(doc.UpdatedAt, 0),
		)
	}

	// 5. 寫入 date_mentions_idx
	for _, dm := range ExtractDateMentions(doc) {
		if _, err := tx.Exec(
			`INSERT OR REPLACE INTO date_mentions_idx(target_date, source_doc_id, block_id, snippet) VALUES(?, ?, ?, ?);`,
			dm.TargetDate, dm.SourceDocID, dm.BlockID, dm.Snippet,
		); err != nil {
			return err
		}
	}
	return nil
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

// UpsertDoc 增量同步單篇文件至 index.sqlite
func (idx *WorkspaceIndex) UpsertDoc(doc model.Document, fallbackOwnerEmail string) error {
	return idx.UpsertDocsBatch([]model.Document{doc}, fallbackOwnerEmail)
}

// UpsertDocsBatch 單交易批次增量同步多篇文件至 index.sqlite
func (idx *WorkspaceIndex) UpsertDocsBatch(docs []model.Document, fallbackOwnerEmail string) error {
	if len(docs) == 0 {
		return nil
	}
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if idx.db == nil {
		if err := idx.openOrRebuildLocked(); err != nil {
			return err
		}
	}
	tx, err := idx.db.Begin()
	if err != nil {
		return err
	}
	for _, doc := range docs {
		if err := upsertDocTx(tx, doc, fallbackOwnerEmail); err != nil {
			_ = tx.Rollback()
			return err
		}
	}
	return tx.Commit()
}

// DeleteDoc 從 index.sqlite 移除指定文件的所有索引紀錄（永久清除或跨工作區移出時呼叫）
func (idx *WorkspaceIndex) DeleteDoc(docID string) error {
	return idx.DeleteDocsBatch([]string{docID})
}

// DeleteDocsBatch 單交易批次從 index.sqlite 移除多篇文件之索引
func (idx *WorkspaceIndex) DeleteDocsBatch(docIDs []string) error {
	if len(docIDs) == 0 {
		return nil
	}
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if idx.db == nil {
		if err := idx.openOrRebuildLocked(); err != nil {
			return err
		}
	}
	tx, err := idx.db.Begin()
	if err != nil {
		return err
	}
	for _, id := range docIDs {
		if strings.TrimSpace(id) == "" {
			continue
		}
		if _, err := tx.Exec(`DELETE FROM tasks_idx WHERE doc_id = ?;`, id); err != nil {
			_ = tx.Rollback()
			return err
		}
		_, _ = tx.Exec(`DELETE FROM block_reminders_idx WHERE doc_id = ?;`, id)
		if _, err := tx.Exec(`DELETE FROM daily_notes_idx WHERE doc_id = ?;`, id); err != nil {
			_ = tx.Rollback()
			return err
		}
		if _, err := tx.Exec(`DELETE FROM date_mentions_idx WHERE source_doc_id = ?;`, id); err != nil {
			_ = tx.Rollback()
			return err
		}
		if _, err := tx.Exec(`DELETE FROM doc_graph_meta WHERE doc_id = ?;`, id); err != nil {
			_ = tx.Rollback()
			return err
		}
		_, _ = tx.Exec(`DELETE FROM notification_reads WHERE notification_id IN (SELECT id FROM notifications WHERE kind = 'comment' AND doc_id = ?);`, id)
		_, _ = tx.Exec(`DELETE FROM notifications WHERE kind = 'comment' AND doc_id = ?;`, id)
	}
	return tx.Commit()
}

// QueryTasks 查詢工作區內所有已索引的任務（後續由 Handler 依使用者權限與視圖參數精準過濾）
func (idx *WorkspaceIndex) QueryTasks() ([]model.UnifiedTaskItem, error) {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if idx.db == nil {
		if err := idx.openOrRebuildLocked(); err != nil {
			return nil, err
		}
	}

	rows, err := idx.db.Query(
		`SELECT task_key, doc_id, block_id, is_standalone, doc_title, content, status,
		        scheduled_iso, due_iso, reminder_at, flag, category, source_doc_id, owner_email, updated_at
		 FROM tasks_idx
		 ORDER BY updated_at DESC, task_key ASC;`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var result []model.UnifiedTaskItem
	for rows.Next() {
		var item model.UnifiedTaskItem
		var isStandaloneInt, flagInt int
		if err := rows.Scan(
			&item.TaskKey,
			&item.DocID,
			&item.BlockID,
			&isStandaloneInt,
			&item.DocTitle,
			&item.Content,
			&item.Status,
			&item.ScheduledISO,
			&item.DueISO,
			&item.ReminderAt,
			&flagInt,
			&item.Category,
			&item.SourceDocID,
			&item.OwnerEmail,
			&item.UpdatedAt,
		); err != nil {
			return nil, err
		}
		item.IsStandalone = isStandaloneInt != 0
		item.Flag = flagInt != 0
		result = append(result, item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return result, nil
}

// GetTask 依 (docID, blockID) 讀取單一已索引任務
func (idx *WorkspaceIndex) GetTask(docID, blockID string) (model.UnifiedTaskItem, bool, error) {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if idx.db == nil {
		if err := idx.openOrRebuildLocked(); err != nil {
			return model.UnifiedTaskItem{}, false, err
		}
	}
	taskKey := docID + "::" + blockID
	var item model.UnifiedTaskItem
	var isStandaloneInt, flagInt int
	err := idx.db.QueryRow(
		`SELECT task_key, doc_id, block_id, is_standalone, doc_title, content, status,
		        scheduled_iso, due_iso, reminder_at, flag, category, source_doc_id, owner_email, updated_at
		 FROM tasks_idx WHERE task_key = ?;`,
		taskKey,
	).Scan(
		&item.TaskKey,
		&item.DocID,
		&item.BlockID,
		&isStandaloneInt,
		&item.DocTitle,
		&item.Content,
		&item.Status,
		&item.ScheduledISO,
		&item.DueISO,
		&item.ReminderAt,
		&flagInt,
		&item.Category,
		&item.SourceDocID,
		&item.OwnerEmail,
		&item.UpdatedAt,
	)
	if err == sql.ErrNoRows {
		return model.UnifiedTaskItem{}, false, nil
	}
	if err != nil {
		return model.UnifiedTaskItem{}, false, err
	}
	item.IsStandalone = isStandaloneInt != 0
	item.Flag = flagInt != 0
	return item, true, nil
}

// QueryDocGraphMeta 查詢所有文件的圖譜元資料標記（替代每次請求全掃磁碟 docs/*.json）
func (idx *WorkspaceIndex) QueryDocGraphMeta() (map[string]DocGraphMetaRow, error) {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if idx.db == nil {
		if err := idx.openOrRebuildLocked(); err != nil {
			return nil, err
		}
	}

	rows, err := idx.db.Query(
		`SELECT doc_id, is_task, is_sub_doc, parent_doc_id, deleted_at, sub_doc_ids_json, updated_at
		 FROM doc_graph_meta;`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	res := make(map[string]DocGraphMetaRow)
	for rows.Next() {
		var row DocGraphMetaRow
		var isTaskInt, isSubInt int
		var subJSON string
		if err := rows.Scan(
			&row.DocID,
			&isTaskInt,
			&isSubInt,
			&row.ParentDocID,
			&row.DeletedAt,
			&subJSON,
			&row.UpdatedAt,
		); err != nil {
			return nil, err
		}
		row.IsTask = isTaskInt != 0
		row.IsSubDoc = isSubInt != 0
		if subJSON != "" {
			_ = json.Unmarshal([]byte(subJSON), &row.SubDocIDs)
		}
		res[row.DocID] = row
	}
	return res, rows.Err()
}

// ProcessDueReminders 掃描到期且尚未提醒的活躍任務，於單一交易內寫入 notifications 並標記 reminded_at = nowMs（防重複提醒）
func (idx *WorkspaceIndex) ProcessDueReminders(nowMs int64, fallbackOwnerEmail string) (int, error) {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if idx.db == nil {
		if err := idx.openOrRebuildLocked(); err != nil {
			return 0, err
		}
	}

	tx, err := idx.db.Begin()
	if err != nil {
		return 0, err
	}
	defer func() {
		if err != nil {
			_ = tx.Rollback()
		}
	}()

	type dueRow struct {
		taskKey      string
		docID        string
		blockID      string
		docTitle     string
		content      string
		scheduledISO string
		dueISO       string
		ownerEmail   string
	}

	rows, err := tx.Query(
		`SELECT task_key, doc_id, block_id, doc_title, content, scheduled_iso, due_iso, owner_email
		 FROM tasks_idx
		 WHERE reminder_at > 0 AND reminder_at <= ? AND reminded_at = 0 AND status NOT IN ('done', 'canceled')
		 ORDER BY reminder_at ASC, task_key ASC;`,
		nowMs,
	)
	if err != nil {
		return 0, err
	}

	var dueList []dueRow
	for rows.Next() {
		var d dueRow
		if scanErr := rows.Scan(&d.taskKey, &d.docID, &d.blockID, &d.docTitle, &d.content, &d.scheduledISO, &d.dueISO, &d.ownerEmail); scanErr != nil {
			_ = rows.Close()
			err = scanErr
			return 0, err
		}
		dueList = append(dueList, d)
	}
	if closeErr := rows.Close(); closeErr != nil {
		err = closeErr
		return 0, err
	}
	type dueBlockRow struct {
		reminderKey string
		docID       string
		blockID     string
		docTitle    string
		label       string
		ownerEmail  string
	}
	var dueBlockList []dueBlockRow
	if bRows, bErr := tx.Query(
		`SELECT reminder_key, doc_id, block_id, doc_title, label, owner_email
		 FROM block_reminders_idx
		 WHERE reminder_at > 0 AND reminder_at <= ? AND reminded_at = 0
		 ORDER BY reminder_at ASC, reminder_key ASC;`,
		nowMs,
	); bErr == nil {
		for bRows.Next() {
			var b dueBlockRow
			if scanErr := bRows.Scan(&b.reminderKey, &b.docID, &b.blockID, &b.docTitle, &b.label, &b.ownerEmail); scanErr == nil {
				dueBlockList = append(dueBlockList, b)
			}
		}
		_ = bRows.Close()
	}

	type dueUserReminderRow struct {
		id         string
		title      string
		docID      string
		blockID    string
		docTitle   string
		ownerEmail string
	}
	var dueUserList []dueUserReminderRow
	if uRows, uErr := tx.Query(
		`SELECT id, title, doc_id, block_id, doc_title, owner_email
		 FROM user_reminders
		 WHERE resolved_at = 0 AND reminder_at > 0 AND reminder_at <= ? AND reminded_at = 0
		 ORDER BY reminder_at ASC, id ASC;`,
		nowMs,
	); uErr == nil {
		for uRows.Next() {
			var u dueUserReminderRow
			if scanErr := uRows.Scan(&u.id, &u.title, &u.docID, &u.blockID, &u.docTitle, &u.ownerEmail); scanErr == nil {
				dueUserList = append(dueUserList, u)
			}
		}
		_ = uRows.Close()
	}

	if len(dueList) == 0 && len(dueBlockList) == 0 && len(dueUserList) == 0 {
		_ = tx.Rollback()
		return 0, nil
	}

	fallbackOwner := strings.ToLower(strings.TrimSpace(fallbackOwnerEmail))
	created := 0
	for _, d := range dueList {
		targetEmail := strings.ToLower(strings.TrimSpace(d.ownerEmail))
		if targetEmail == "" {
			targetEmail = fallbackOwner
		}
		displayTitle := strings.TrimSpace(d.content)
		if displayTitle == "" {
			displayTitle = strings.TrimSpace(d.docTitle)
		}
		payloadObj := map[string]interface{}{
			"title":        d.docTitle,
			"content":      d.content,
			"scheduledIso": d.scheduledISO,
			"dueIso":       d.dueISO,
			"message":      fmt.Sprintf("任務到期提醒：%s", displayTitle),
		}
		payloadBytes, _ := json.Marshal(payloadObj)
		notifID := "notif-" + uuid.New().String()[:12]

		if _, err = tx.Exec(
			`INSERT INTO notifications(id, user_email, kind, doc_id, block_id, actor, payload, read_at, created_at)
			 VALUES(?, ?, 'task_reminder', ?, ?, 'system', ?, 0, ?);`,
			notifID, targetEmail, d.docID, d.blockID, string(payloadBytes), nowMs,
		); err != nil {
			return 0, err
		}
		if _, err = tx.Exec(
			`UPDATE tasks_idx SET reminded_at = ? WHERE task_key = ?;`,
			nowMs, d.taskKey,
		); err != nil {
			return 0, err
		}
		created++
	}

	for _, b := range dueBlockList {
		targetEmail := strings.ToLower(strings.TrimSpace(b.ownerEmail))
		if targetEmail == "" {
			targetEmail = fallbackOwner
		}
		displayTitle := strings.TrimSpace(b.label)
		if displayTitle == "" {
			displayTitle = strings.TrimSpace(b.docTitle)
		}
		payloadObj := map[string]interface{}{
			"title":   b.docTitle,
			"content": b.label,
			"message": fmt.Sprintf("連結與區塊提醒：%s", displayTitle),
		}
		payloadBytes, _ := json.Marshal(payloadObj)
		notifID := "notif-" + uuid.New().String()[:12]

		if _, err = tx.Exec(
			`INSERT INTO notifications(id, user_email, kind, doc_id, block_id, actor, payload, read_at, created_at)
			 VALUES(?, ?, 'task_reminder', ?, ?, 'system', ?, 0, ?);`,
			notifID, targetEmail, b.docID, b.blockID, string(payloadBytes), nowMs,
		); err != nil {
			return 0, err
		}
		if _, err = tx.Exec(
			`UPDATE block_reminders_idx SET reminded_at = ? WHERE reminder_key = ?;`,
			nowMs, b.reminderKey,
		); err != nil {
			return 0, err
		}
		created++
	}

	for _, u := range dueUserList {
		targetEmail := strings.ToLower(strings.TrimSpace(u.ownerEmail))
		if targetEmail == "" {
			targetEmail = fallbackOwner
		}
		payloadObj := map[string]interface{}{
			"title":      u.title,
			"content":    u.docTitle,
			"reminderId": u.id,
			"message":    fmt.Sprintf("提醒事項：%s", u.title),
		}
		payloadBytes, _ := json.Marshal(payloadObj)
		notifID := "notif-" + uuid.New().String()[:12]

		if _, err = tx.Exec(
			`INSERT INTO notifications(id, user_email, kind, doc_id, block_id, actor, payload, read_at, created_at)
			 VALUES(?, ?, 'task_reminder', ?, ?, 'system', ?, 0, ?);`,
			notifID, targetEmail, u.docID, u.blockID, string(payloadBytes), nowMs,
		); err != nil {
			return 0, err
		}
		if _, err = tx.Exec(
			`UPDATE user_reminders SET reminded_at = ?, updated_at = ? WHERE id = ?;`,
			nowMs, nowMs, u.id,
		); err != nil {
			return 0, err
		}
		created++
	}

	if err = tx.Commit(); err != nil {
		return 0, err
	}
	if len(dueUserList) > 0 {
		_ = idx.persistUserRemindersLocked()
	}
	return created, nil
}

// InsertNotification 寫入單筆站內通知（供評論提及、分享或測試使用）
func (idx *WorkspaceIndex) InsertNotification(item model.NotificationItem) error {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if idx.db == nil {
		if err := idx.openOrRebuildLocked(); err != nil {
			return err
		}
	}
	if item.ID == "" {
		item.ID = "notif-" + uuid.New().String()[:12]
	}
	if item.Payload == nil {
		item.Payload = map[string]interface{}{}
	}
	payloadBytes, _ := json.Marshal(item.Payload)
	_, err := idx.db.Exec(
		`INSERT OR REPLACE INTO notifications(id, user_email, kind, doc_id, block_id, actor, payload, read_at, created_at)
		 VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?);`,
		item.ID,
		strings.ToLower(strings.TrimSpace(item.UserEmail)),
		item.Kind,
		item.DocID,
		item.BlockID,
		item.Actor,
		string(payloadBytes),
		item.ReadAt,
		item.CreatedAt,
	)
	return err
}

func isNotificationVisibleToUser(notifUserEmail, kind, docID, reqUserEmail string, allowedDocIDs map[string]bool, isWorkspaceMember bool) bool {
	reqEmail := strings.ToLower(strings.TrimSpace(reqUserEmail))
	nEmail := strings.ToLower(strings.TrimSpace(notifUserEmail))

	// 若通知綁定了 docID，使用者必須具備該文件存取權
	if docID != "" && allowedDocIDs != nil {
		if !allowedDocIDs[docID] {
			return false
		}
	}
	if reqEmail == "" {
		return true
	}
	// 屬於自己、或為工作區內無指定收件人之提醒
	if nEmail == reqEmail {
		return true
	}
	if nEmail == "" && isWorkspaceMember {
		return true
	}
	// 團隊工作區內，成員對自己有權存取的文件之任務到期提醒可見；文件評論對具該文件存取權者可見；私密評論提及仍嚴格限收件人本人
	if kind == "task_reminder" && isWorkspaceMember && docID != "" && allowedDocIDs != nil && allowedDocIDs[docID] {
		return true
	}
	if kind == "comment" && docID != "" && allowedDocIDs != nil && allowedDocIDs[docID] {
		return true
	}
	return false
}

func effectiveNotificationReadAt(notifUserEmail, reqEmail string, baseReadAt, userReadAt int64) int64 {
	if userReadAt > 0 {
		return userReadAt
	}
	nEmail := strings.ToLower(strings.TrimSpace(notifUserEmail))
	if reqEmail == "" || nEmail == reqEmail {
		return baseReadAt
	}
	return 0
}

// ListNotifications 查詢使用者在工作區內可見的通知列表與總未讀數（每人已讀狀態獨立隔離）
func (idx *WorkspaceIndex) ListNotifications(
	reqUserEmail string,
	allowedDocIDs map[string]bool,
	isWorkspaceMember bool,
	unreadOnly bool,
	limit int,
) ([]model.NotificationItem, int, error) {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if idx.db == nil {
		if err := idx.openOrRebuildLocked(); err != nil {
			return nil, 0, err
		}
	}
	if limit <= 0 {
		limit = 50
	}
	if limit > 200 {
		limit = 200
	}

	reqEmail := strings.ToLower(strings.TrimSpace(reqUserEmail))
	rows, err := idx.db.Query(
		`SELECT n.id, n.user_email, n.kind, n.doc_id, n.block_id, n.actor, n.payload, n.read_at, COALESCE(r.read_at, 0), n.created_at
		 FROM notifications n
		 LEFT JOIN notification_reads r ON r.notification_id = n.id AND r.user_email = ?
		 ORDER BY n.created_at DESC, n.id ASC;`,
		reqEmail,
	)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	list := make([]model.NotificationItem, 0)
	unreadCount := 0
	for rows.Next() {
		var item model.NotificationItem
		var payloadRaw string
		var baseReadAt, userReadAt int64
		if err := rows.Scan(
			&item.ID,
			&item.UserEmail,
			&item.Kind,
			&item.DocID,
			&item.BlockID,
			&item.Actor,
			&payloadRaw,
			&baseReadAt,
			&userReadAt,
			&item.CreatedAt,
		); err != nil {
			return nil, 0, err
		}
		if !isNotificationVisibleToUser(item.UserEmail, item.Kind, item.DocID, reqEmail, allowedDocIDs, isWorkspaceMember) {
			continue
		}
		item.ReadAt = effectiveNotificationReadAt(item.UserEmail, reqEmail, baseReadAt, userReadAt)
		if item.ReadAt == 0 {
			unreadCount++
		}
		if unreadOnly && item.ReadAt > 0 {
			continue
		}
		if len(list) < limit {
			payloadMap := make(map[string]interface{})
			if strings.TrimSpace(payloadRaw) != "" {
				_ = json.Unmarshal([]byte(payloadRaw), &payloadMap)
			}
			item.Payload = payloadMap
			list = append(list, item)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}
	return list, unreadCount, nil
}

// MarkNotificationsRead 將指定或全部該使用者可見通知標記為已讀，並回傳該使用者剩餘未讀數（團隊成員間已讀狀態完全隔離）
func (idx *WorkspaceIndex) MarkNotificationsRead(
	reqUserEmail string,
	allowedDocIDs map[string]bool,
	isWorkspaceMember bool,
	ids []string,
	markAll bool,
	nowMs int64,
) (int, error) {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if idx.db == nil {
		if err := idx.openOrRebuildLocked(); err != nil {
			return 0, err
		}
	}

	reqEmail := strings.ToLower(strings.TrimSpace(reqUserEmail))
	idSet := make(map[string]bool, len(ids))
	for _, id := range ids {
		if trimmed := strings.TrimSpace(id); trimmed != "" {
			idSet[trimmed] = true
		}
	}

	tx, err := idx.db.Begin()
	if err != nil {
		return 0, err
	}
	defer func() {
		if err != nil {
			_ = tx.Rollback()
		}
	}()

	rows, err := tx.Query(
		`SELECT n.id, n.user_email, n.kind, n.doc_id, n.read_at, COALESCE(r.read_at, 0)
		 FROM notifications n
		 LEFT JOIN notification_reads r ON r.notification_id = n.id AND r.user_email = ?;`,
		reqEmail,
	)
	if err != nil {
		return 0, err
	}

	type markTarget struct {
		id         string
		ownerEmail string
	}
	var toMark []markTarget
	remainingUnread := 0
	for rows.Next() {
		var id, uEmail, kind, docID string
		var baseReadAt, userReadAt int64
		if scanErr := rows.Scan(&id, &uEmail, &kind, &docID, &baseReadAt, &userReadAt); scanErr != nil {
			_ = rows.Close()
			err = scanErr
			return 0, err
		}
		if !isNotificationVisibleToUser(uEmail, kind, docID, reqEmail, allowedDocIDs, isWorkspaceMember) {
			continue
		}
		if effectiveNotificationReadAt(uEmail, reqEmail, baseReadAt, userReadAt) > 0 {
			continue
		}
		if markAll || idSet[id] {
			toMark = append(toMark, markTarget{id: id, ownerEmail: strings.ToLower(strings.TrimSpace(uEmail))})
		} else {
			remainingUnread++
		}
	}
	if closeErr := rows.Close(); closeErr != nil {
		err = closeErr
		return 0, err
	}

	sort.Slice(toMark, func(i, j int) bool { return toMark[i].id < toMark[j].id })
	for _, target := range toMark {
		if reqEmail != "" {
			if _, err = tx.Exec(
				`INSERT OR REPLACE INTO notification_reads (notification_id, user_email, read_at) VALUES (?, ?, ?);`,
				target.id, reqEmail, nowMs,
			); err != nil {
				return 0, err
			}
			// 僅當該通知原收件人即為本人（或無指定收件人）時同步更新主表 read_at，絕不影響團隊工作區其他成員之未讀狀態
			if target.ownerEmail == reqEmail {
				if _, err = tx.Exec(`UPDATE notifications SET read_at = ? WHERE id = ? AND read_at = 0;`, nowMs, target.id); err != nil {
					return 0, err
				}
			}
		} else {
			if _, err = tx.Exec(`UPDATE notifications SET read_at = ? WHERE id = ? AND read_at = 0;`, nowMs, target.id); err != nil {
				return 0, err
			}
		}
	}

	if err = tx.Commit(); err != nil {
		return 0, err
	}
	return remainingUnread, nil
}

// GetNotificationByID 查詢單筆通知詳情（供刪除與權限檢查使用）
func (idx *WorkspaceIndex) GetNotificationByID(notificationID string) (*model.NotificationItem, error) {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if idx.db == nil {
		if err := idx.openOrRebuildLocked(); err != nil {
			return nil, err
		}
	}
	var item model.NotificationItem
	var payloadRaw string
	err := idx.db.QueryRow(
		`SELECT id, user_email, kind, doc_id, block_id, actor, payload, read_at, created_at
		 FROM notifications WHERE id = ?;`,
		strings.TrimSpace(notificationID),
	).Scan(
		&item.ID, &item.UserEmail, &item.Kind, &item.DocID, &item.BlockID,
		&item.Actor, &payloadRaw, &item.ReadAt, &item.CreatedAt,
	)
	if err != nil {
		if err == sql.ErrNoRows {
			return nil, nil
		}
		return nil, err
	}
	payloadMap := make(map[string]interface{})
	if strings.TrimSpace(payloadRaw) != "" {
		_ = json.Unmarshal([]byte(payloadRaw), &payloadMap)
	}
	item.Payload = payloadMap
	return &item, nil
}

// DeleteNotificationByID 刪除指定通知與其個人已讀紀錄
func (idx *WorkspaceIndex) DeleteNotificationByID(notificationID string) error {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if idx.db == nil {
		if err := idx.openOrRebuildLocked(); err != nil {
			return err
		}
	}
	nid := strings.TrimSpace(notificationID)
	tx, err := idx.db.Begin()
	if err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM notification_reads WHERE notification_id = ?;`, nid); err != nil {
		_ = tx.Rollback()
		return err
	}
	if _, err := tx.Exec(`DELETE FROM notifications WHERE id = ?;`, nid); err != nil {
		_ = tx.Rollback()
		return err
	}
	return tx.Commit()
}

// ListWorkspaceReminders 彙整使用者在工作區內可見的所有提醒事項（獨立自訂提醒 + 任務提醒 + 區塊提醒）
func (idx *WorkspaceIndex) ListWorkspaceReminders(
	reqUserEmail string,
	allowedDocIDs map[string]bool,
	isWorkspaceMember bool,
) ([]model.ReminderItem, error) {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if idx.db == nil {
		if err := idx.openOrRebuildLocked(); err != nil {
			return nil, err
		}
	}

	reqEmail := strings.ToLower(strings.TrimSpace(reqUserEmail))
	result := make([]model.ReminderItem, 0)

	// 1. 獨立建立的自訂提醒（user_reminders）
	uRows, err := idx.db.Query(
		`SELECT id, title, preset, reminder_at, reminded_at, resolved_at, doc_id, block_id, doc_title, owner_email, created_at, updated_at
		 FROM user_reminders
		 ORDER BY resolved_at ASC, reminder_at ASC, created_at DESC;`,
	)
	if err != nil {
		return nil, err
	}
	for uRows.Next() {
		var r model.ReminderItem
		if scanErr := uRows.Scan(
			&r.ID, &r.Title, &r.Preset, &r.ReminderAt, &r.RemindedAt, &r.ResolvedAt,
			&r.DocID, &r.BlockID, &r.DocTitle, &r.OwnerEmail, &r.CreatedAt, &r.UpdatedAt,
		); scanErr != nil {
			_ = uRows.Close()
			return nil, scanErr
		}
		r.Source = "custom"
		owner := strings.ToLower(strings.TrimSpace(r.OwnerEmail))
		if reqEmail != "" && owner != "" && owner != reqEmail {
			continue
		}
		if r.DocID != "" && allowedDocIDs != nil && !allowedDocIDs[r.DocID] {
			continue
		}
		result = append(result, r)
	}
	if closeErr := uRows.Close(); closeErr != nil {
		return nil, closeErr
	}

	// 2. 文件內嵌任務／獨立任務中設有 reminder_at 的提醒（tasks_idx）
	if isWorkspaceMember || len(allowedDocIDs) > 0 {
		tRows, tErr := idx.db.Query(
			`SELECT task_key, doc_id, block_id, doc_title, content, status, reminder_at, reminded_at, owner_email, updated_at
			 FROM tasks_idx
			 WHERE reminder_at > 0
			 ORDER BY reminder_at ASC, task_key ASC;`,
		)
		if tErr == nil {
			for tRows.Next() {
				var taskKey, docID, blockID, docTitle, content, status, ownerEmail string
				var reminderAt, remindedAt, updatedAt int64
				if scanErr := tRows.Scan(
					&taskKey, &docID, &blockID, &docTitle, &content, &status,
					&reminderAt, &remindedAt, &ownerEmail, &updatedAt,
				); scanErr != nil {
					continue
				}
				if allowedDocIDs != nil && !allowedDocIDs[docID] {
					continue
				}
				title := strings.TrimSpace(content)
				if title == "" {
					title = strings.TrimSpace(docTitle)
				}
				var resolvedAt int64
				if status == "done" || status == "canceled" {
					if updatedAt > 0 {
						resolvedAt = updatedAt
					} else {
						resolvedAt = 1
					}
				}
				result = append(result, model.ReminderItem{
					ID:         "taskrem::" + taskKey,
					Source:     "task",
					Title:      title,
					ReminderAt: reminderAt,
					RemindedAt: remindedAt,
					ResolvedAt: resolvedAt,
					DocID:      docID,
					BlockID:    blockID,
					DocTitle:   docTitle,
					OwnerEmail: ownerEmail,
					CreatedAt:  updatedAt,
					UpdatedAt:  updatedAt,
				})
			}
			_ = tRows.Close()
		}

		// 3. 連結卡片／非 todo 區塊設定的提醒（block_reminders_idx）
		bRows, bErr := idx.db.Query(
			`SELECT reminder_key, doc_id, block_id, doc_title, label, reminder_at, reminded_at, owner_email, updated_at
			 FROM block_reminders_idx
			 WHERE reminder_at > 0
			 ORDER BY reminder_at ASC, reminder_key ASC;`,
		)
		if bErr == nil {
			for bRows.Next() {
				var rk, docID, blockID, docTitle, label, ownerEmail string
				var reminderAt, remindedAt, updatedAt int64
				if scanErr := bRows.Scan(
					&rk, &docID, &blockID, &docTitle, &label,
					&reminderAt, &remindedAt, &ownerEmail, &updatedAt,
				); scanErr != nil {
					continue
				}
				if allowedDocIDs != nil && !allowedDocIDs[docID] {
					continue
				}
				title := strings.TrimSpace(label)
				if title == "" {
					title = strings.TrimSpace(docTitle)
				}
				result = append(result, model.ReminderItem{
					ID:         "blkrem::" + rk,
					Source:     "block",
					Title:      title,
					ReminderAt: reminderAt,
					RemindedAt: remindedAt,
					ResolvedAt: 0,
					DocID:      docID,
					BlockID:    blockID,
					DocTitle:   docTitle,
					OwnerEmail: ownerEmail,
					CreatedAt:  updatedAt,
					UpdatedAt:  updatedAt,
				})
			}
			_ = bRows.Close()
		}
	}

	sort.SliceStable(result, func(i, j int) bool {
		iRes := result[i].ResolvedAt > 0
		jRes := result[j].ResolvedAt > 0
		if iRes != jRes {
			return !iRes
		}
		if !iRes {
			if result[i].ReminderAt != result[j].ReminderAt {
				if result[i].ReminderAt == 0 {
					return false
				}
				if result[j].ReminderAt == 0 {
					return true
				}
				return result[i].ReminderAt < result[j].ReminderAt
			}
		} else {
			if result[i].ResolvedAt != result[j].ResolvedAt {
				return result[i].ResolvedAt > result[j].ResolvedAt
			}
		}
		return result[i].CreatedAt > result[j].CreatedAt
	})

	return result, nil
}

// GetUserReminder 查詢單筆獨立自訂提醒
func (idx *WorkspaceIndex) GetUserReminder(id string) (*model.ReminderItem, error) {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if idx.db == nil {
		if err := idx.openOrRebuildLocked(); err != nil {
			return nil, err
		}
	}
	var r model.ReminderItem
	err := idx.db.QueryRow(
		`SELECT id, title, preset, reminder_at, reminded_at, resolved_at, doc_id, block_id, doc_title, owner_email, created_at, updated_at
		 FROM user_reminders WHERE id = ?;`,
		strings.TrimSpace(id),
	).Scan(
		&r.ID, &r.Title, &r.Preset, &r.ReminderAt, &r.RemindedAt, &r.ResolvedAt,
		&r.DocID, &r.BlockID, &r.DocTitle, &r.OwnerEmail, &r.CreatedAt, &r.UpdatedAt,
	)
	if err != nil {
		if err == sql.ErrNoRows {
			return nil, nil
		}
		return nil, err
	}
	r.Source = "custom"
	return &r, nil
}

// UpsertUserReminder 新增或更新獨立自訂提醒，並同步持久化至 reminders.json
func (idx *WorkspaceIndex) UpsertUserReminder(r model.ReminderItem) (model.ReminderItem, error) {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if idx.db == nil {
		if err := idx.openOrRebuildLocked(); err != nil {
			return r, err
		}
	}
	if strings.TrimSpace(r.ID) == "" {
		r.ID = "rem-" + uuid.New().String()[:12]
	}
	r.Source = "custom"
	r.OwnerEmail = strings.ToLower(strings.TrimSpace(r.OwnerEmail))
	if r.Preset == "" {
		r.Preset = "later"
	}

	if _, err := idx.db.Exec(
		`INSERT OR REPLACE INTO user_reminders(
			id, title, preset, reminder_at, reminded_at, resolved_at, doc_id, block_id, doc_title, owner_email, created_at, updated_at
		) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
		r.ID, r.Title, r.Preset, r.ReminderAt, r.RemindedAt, r.ResolvedAt,
		r.DocID, r.BlockID, r.DocTitle, r.OwnerEmail, r.CreatedAt, r.UpdatedAt,
	); err != nil {
		return r, err
	}
	if err := idx.persistUserRemindersLocked(); err != nil {
		return r, err
	}
	return r, nil
}

// DeleteUserReminder 永久移除指定獨立自訂提醒並同步寫入 reminders.json
func (idx *WorkspaceIndex) DeleteUserReminder(id string) error {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if idx.db == nil {
		if err := idx.openOrRebuildLocked(); err != nil {
			return err
		}
	}
	if _, err := idx.db.Exec(`DELETE FROM user_reminders WHERE id = ?;`, strings.TrimSpace(id)); err != nil {
		return err
	}
	return idx.persistUserRemindersLocked()
}
