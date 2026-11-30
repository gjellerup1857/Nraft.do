package storage

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"nraft.do/backend/internal/model"
)

func TestResolveDeterministicISO_ChineseWeekdaysAndRelative(t *testing.T) {
	// 固定基準時間：2026-11-23T02:00:00Z（星期一）
	baseTime := time.Date(2026, 11, 23, 2, 0, 0, 0, time.UTC)
	baseMs := baseTime.UnixMilli()

	cases := []struct {
		name string
		raw  string
		want string
	}{
		{"標準 ISO", "2026-12-05", "2026-12-05"},
		{"斜線日期", "2026/12/5", "2026-12-05"},
		{"中文月日帶星期", "11月26日 星期四", "2026-11-26"},
		{"今天", "今天", "2026-11-23"},
		{"明天", "明天", "2026-11-24"},
		{"後天", "後天", "2026-11-25"},
		{"昨天", "昨天", "2026-11-22"},
		{"當週星期四", "星期四", "2026-11-26"},
		{"當週週日", "週日", "2026-11-29"},
		{"當週星期一即當日", "星期一", "2026-11-23"},
		{"下週一", "下週一", "2026-11-30"},
		{"下星期五", "下星期五", "2026-12-04"},
		{"無效文字", "待定排程", ""},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := ResolveDeterministicISO(tc.raw, baseMs)
			if got != tc.want {
				t.Fatalf("ResolveDeterministicISO(%q, base=2026-11-23) = %q, want %q", tc.raw, got, tc.want)
			}
			// 再次以同一基準時間解析，確認 100% 確定性、絕不依賴當前系統時間飄移
			got2 := ResolveDeterministicISO(tc.raw, baseMs)
			if got2 != got {
				t.Fatalf("解析結果不具確定性: %q vs %q", got, got2)
			}
		})
	}

	// 驗證 CreatedAt == 0 時 fallback UpdatedAt
	fallbackDoc := model.Document{
		ID:           "doc-fallback",
		IsTask:       true,
		Title:        "僅有 UpdatedAt 的舊任務",
		TaskSchedule: "星期四",
		UpdatedAt:    baseMs,
	}
	tasks := ExtractTasksFromDocument(fallbackDoc, "owner@example.com")
	if len(tasks) != 1 || tasks[0].ScheduledISO != "2026-11-26" {
		t.Fatalf("預期以 UpdatedAt 推算星期四為 2026-11-26，實際得到: %+v", tasks)
	}
}

func TestExtractTasksFromDocument_StandaloneNoDuplicateAndEmbeddedTodos(t *testing.T) {
	baseMs := time.Date(2026, 11, 23, 8, 0, 0, 0, time.UTC).UnixMilli()

	// 獨立任務內含 todo 區塊時，只應索引 __doc__ 一筆，避免重複計數
	standalone := model.Document{
		ID:           "task-standalone",
		Title:        "發布 Sprint 1",
		IsTask:       true,
		TaskSchedule: "星期四",
		TaskFlag:     true,
		CreatedAt:    baseMs,
		UpdatedAt:    baseMs,
		Blocks: []model.Block{
			{ID: "blk-inner-todo", Type: "todo", Content: "內嵌子步驟"},
		},
	}
	gotStandalone := ExtractTasksFromDocument(standalone, "a@example.com")
	if len(gotStandalone) != 1 {
		t.Fatalf("獨立任務預期僅輸出 1 筆任務，實際 %d 筆: %+v", len(gotStandalone), gotStandalone)
	}
	if gotStandalone[0].BlockID != "__doc__" || !gotStandalone[0].IsStandalone || gotStandalone[0].ScheduledISO != "2026-11-26" {
		t.Fatalf("獨立任務提取結果不符合預期: %+v", gotStandalone[0])
	}

	// 一般筆記內嵌多個 todo 與一般段落，僅提取非空 todo
	note := model.Document{
		ID:        "note-meeting",
		Title:     "週會紀錄",
		CreatedAt: baseMs,
		UpdatedAt: baseMs,
		Blocks: []model.Block{
			{ID: "p1", Type: "paragraph", Content: "背景說明"},
			{ID: "t1", Type: "todo", Content: "補齊 SQLite 索引", Meta: map[string]interface{}{"taskSchedule": "明天", "flag": true}},
			{ID: "t2", Type: "todo", Content: "   "},
			{ID: "t3", Type: "todo", Content: "確認完成項目", Meta: map[string]interface{}{"checked": true}},
		},
	}
	gotNote := ExtractTasksFromDocument(note, "a@example.com")
	if len(gotNote) != 2 {
		t.Fatalf("一般筆記預期提取 2 筆非空 todo，實際 %d 筆: %+v", len(gotNote), gotNote)
	}
	if gotNote[0].BlockID != "t1" || gotNote[0].ScheduledISO != "2026-11-24" || !gotNote[0].Flag || gotNote[0].Status != "todo" {
		t.Fatalf("t1 解析不符: %+v", gotNote[0])
	}
	if gotNote[1].BlockID != "t3" || gotNote[1].Status != "done" {
		t.Fatalf("t3 解析不符: %+v", gotNote[1])
	}
}

func TestWorkspaceIndex_SelfHealOnMissingCorruptAndOldSchema(t *testing.T) {
	tempDir := t.TempDir()
	wsID := "ws-self-heal"
	defer CloseWorkspaceIndex(tempDir, wsID)

	baseMs := time.Date(2026, 11, 23, 5, 0, 0, 0, time.UTC).UnixMilli()
	docsDir := filepath.Join(tempDir, "workspaces", wsID, "docs")
	if err := os.MkdirAll(docsDir, 0755); err != nil {
		t.Fatalf("建立 docs 目錄失敗: %v", err)
	}

	meta := model.WorkspaceMeta{
		WorkspaceID: wsID,
		OwnerEmail:  "owner@example.com",
		DocMeta: map[string]model.DocSummary{
			"doc-task": {ID: "doc-task", Title: "週四交付", IsTask: true, CreatedAt: baseMs, UpdatedAt: baseMs},
			"doc-note": {ID: "doc-note", Title: "2026-11-25 每日筆記", CreatedAt: baseMs, UpdatedAt: baseMs},
		},
	}
	if err := WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "meta.json"), meta); err != nil {
		t.Fatalf("寫入 meta.json 失敗: %v", err)
	}

	docTask := model.Document{
		ID:           "doc-task",
		WorkspaceID:  wsID,
		Title:        "週四交付",
		IsTask:       true,
		TaskSchedule: "星期四",
		CreatedAt:    baseMs,
		UpdatedAt:    baseMs,
	}
	docNote := model.Document{
		ID:          "doc-note",
		WorkspaceID: wsID,
		Title:       "2026-11-25 每日筆記",
		CreatedAt:   baseMs,
		UpdatedAt:   baseMs,
		Blocks: []model.Block{
			{ID: "b-todo", Type: "todo", Content: "檢查 2026-11-26 部署清單", Meta: map[string]interface{}{"taskDueIso": "2026-11-26"}},
		},
	}
	if err := WriteJSONAtomic(filepath.Join(docsDir, "doc-task.json"), docTask); err != nil {
		t.Fatalf("寫入 doc-task.json 失敗: %v", err)
	}
	if err := WriteJSONAtomic(filepath.Join(docsDir, "doc-note.json"), docNote); err != nil {
		t.Fatalf("寫入 doc-note.json 失敗: %v", err)
	}

	dbPath := filepath.Join(tempDir, "workspaces", wsID, "index.sqlite")

	// 場景 1：index.sqlite 不存在 -> 自動建立並依 docs/*.json 重建
	idx, err := GetWorkspaceIndex(tempDir, wsID)
	if err != nil {
		t.Fatalf("首次開啟 WorkspaceIndex 失敗: %v", err)
	}
	tasks, err := idx.QueryTasks()
	if err != nil {
		t.Fatalf("QueryTasks 失敗: %v", err)
	}
	if len(tasks) != 2 {
		t.Fatalf("首次重建預期 2 筆任務，實際 %d 筆: %+v", len(tasks), tasks)
	}
	foundLegacy := false
	for _, tk := range tasks {
		if tk.DocID == "doc-task" && tk.ScheduledISO == "2026-11-26" {
			foundLegacy = true
		}
	}
	if !foundLegacy {
		t.Fatalf("自癒重建未正確執行確定性中文星期懶遷移: %+v", tasks)
	}

	// 場景 2：寫入亂碼破壞 index.sqlite -> 重開自動刪壞檔並自癒重建
	CloseWorkspaceIndex(tempDir, wsID)
	if err := os.WriteFile(dbPath, []byte("THIS_IS_CORRUPTED_GARBAGE_NOT_SQLITE"), 0644); err != nil {
		t.Fatalf("模擬損壞檔案失敗: %v", err)
	}
	idx2, err := GetWorkspaceIndex(tempDir, wsID)
	if err != nil {
		t.Fatalf("損壞後自癒開啟失敗: %v", err)
	}
	tasks2, err := idx2.QueryTasks()
	if err != nil || len(tasks2) != 2 {
		t.Fatalf("損壞自癒重建後預期 2 筆任務，實際 len=%d err=%v", len(tasks2), err)
	}

	// 場景 3：手動將 schema_version 降級為舊版 "0" 並清空 tasks_idx -> 重開自動偵測舊版本並重建
	CloseWorkspaceIndex(tempDir, wsID)
	rawDB, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatalf("開啟原生 sqlite 失敗: %v", err)
	}
	if _, err := rawDB.Exec(`UPDATE schema_meta SET value = '0' WHERE key = 'schema_version'; DELETE FROM tasks_idx;`); err != nil {
		_ = rawDB.Close()
		t.Fatalf("降級 schema_version 失敗: %v", err)
	}
	_ = rawDB.Close()

	idx3, err := GetWorkspaceIndex(tempDir, wsID)
	if err != nil {
		t.Fatalf("舊 schema_version 自癒開啟失敗: %v", err)
	}
	tasks3, err := idx3.QueryTasks()
	if err != nil || len(tasks3) != 2 {
		t.Fatalf("舊 schema_version 重建後預期 2 筆任務，實際 len=%d err=%v", len(tasks3), err)
	}

	// 場景 4：執行期間外部刪除 index.sqlite -> 下次查詢自動偵測檔案遺失並重建
	_ = os.Remove(dbPath)
	tasks4, err := idx3.QueryTasks()
	if err != nil || len(tasks4) != 2 {
		t.Fatalf("外部刪檔後自動重建預期 2 筆任務，實際 len=%d err=%v", len(tasks4), err)
	}
}

func TestWriteBehindQueue_DedupeRetryFlushAndNonBlocking(t *testing.T) {
	q := NewWriteBehindQueue(WriteBehindOptions{
		Debounce:    25 * time.Millisecond,
		MaxWorkers:  3,
		MaxRetries:  3,
		BaseBackoff: 15 * time.Millisecond,
		JobTimeout:  5 * time.Second,
	})
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = q.Close(ctx)
	}()

	// 1. 去重合併：同一 key 在 debounce 期間連寫 5 次，最終只應執行最後一次寫入值
	var dedupeRuns int32
	var lastVal int32
	for i := 1; i <= 5; i++ {
		v := int32(i)
		q.Enqueue("doc:ws1:d1", func(ctx context.Context) error {
			atomic.AddInt32(&dedupeRuns, 1)
			atomic.StoreInt32(&lastVal, v)
			return nil
		})
	}

	// 2. 失敗指數退避重試：前 2 次回錯，第 3 次成功
	var retryAttempts int32
	q.Enqueue("doc:ws1:retry", func(ctx context.Context) error {
		n := atomic.AddInt32(&retryAttempts, 1)
		if n < 3 {
			return errors.New("temporary r2 503")
		}
		return nil
	})

	// 3. 非阻塞 Enqueue：耗時 80ms 的工作入隊時應立即返回
	start := time.Now()
	var slowDone int32
	q.Enqueue("doc:ws1:slow", func(ctx context.Context) error {
		time.Sleep(80 * time.Millisecond)
		atomic.StoreInt32(&slowDone, 1)
		return nil
	})
	if elapsed := time.Since(start); elapsed >= 40*time.Millisecond {
		t.Fatalf("Enqueue 不應阻塞呼叫端，耗時: %v", elapsed)
	}

	// 4. Flush 應等待所有排隊、重試與執行中的任務完成
	flushCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := q.Flush(flushCtx); err != nil {
		t.Fatalf("Flush 失敗: %v", err)
	}

	if got := atomic.LoadInt32(&lastVal); got != 5 {
		t.Fatalf("同 key 去重合併後最終值應為 5，實際 %d", got)
	}
	if runs := atomic.LoadInt32(&dedupeRuns); runs > 2 {
		t.Fatalf("debounce 內連續 5 次同 key 寫入應合併為 1~2 次，實際執行 %d 次", runs)
	}
	if attempts := atomic.LoadInt32(&retryAttempts); attempts != 3 {
		t.Fatalf("失敗退避重試預期執行 3 次直到成功，實際 %d 次", attempts)
	}
	if atomic.LoadInt32(&slowDone) != 1 {
		t.Fatalf("Flush 返回後慢任務應已完成")
	}

	// 5. 同 key 嚴格串行不重疊
	var mu sync.Mutex
	inFlight := false
	overlap := false
	for i := 0; i < 4; i++ {
		q.Enqueue("serial:key", func(ctx context.Context) error {
			mu.Lock()
			if inFlight {
				overlap = true
			}
			inFlight = true
			mu.Unlock()
			time.Sleep(10 * time.Millisecond)
			mu.Lock()
			inFlight = false
			mu.Unlock()
			return nil
		})
		time.Sleep(30 * time.Millisecond)
	}
	if err := q.Flush(flushCtx); err != nil {
		t.Fatalf("第二次 Flush 失敗: %v", err)
	}
	if overlap {
		t.Fatalf("同一 key 發生重疊執行，違反序列保證")
	}
}

func TestNormalizeTimestampMs(t *testing.T) {
	if got := NormalizeTimestampMs(1700000000, 0); got != 1700000000000 {
		t.Fatalf("秒級時間戳應正規化為毫秒，got=%d", got)
	}
	if got := NormalizeTimestampMs(1700000000123, 0); got != 1700000000123 {
		t.Fatalf("毫秒級時間戳應保持不變，got=%d", got)
	}
	if got := NormalizeTimestampMs(0, 999); got != 999 {
		t.Fatalf("0 應回傳 fallback，got=%d", got)
	}
}
