package storage

import (
	"context"
	"log"
	"sync"
	"time"
)

// WriteBehindOptions 設定非同步 Write-Behind 佇列的去重延遲、並發度與重試退避策略
type WriteBehindOptions struct {
	Debounce    time.Duration
	MaxWorkers  int
	MaxRetries  int
	BaseBackoff time.Duration
	JobTimeout  time.Duration
}

type writeBehindEntry struct {
	fn      func(context.Context) error
	readyAt time.Time
	attempt int
	seq     uint64
}

// WriteBehindQueue 提供按 key 去重合併、短暫 debounce、同 key 序列執行、
// 失敗指數退避重試與 Flush(ctx) 排空的輕量背景非同步佇列（用於將 R2 網路 I/O 移出工作區寫鎖）。
type WriteBehindQueue struct {
	debounce    time.Duration
	maxWorkers  int
	maxRetries  int
	baseBackoff time.Duration
	jobTimeout  time.Duration

	mu            sync.Mutex
	pending       map[string]*writeBehindEntry
	inFlight      map[string]bool
	activeCount   int
	nextSeq       uint64
	closed        bool
	flushingCount int

	wakeupCh chan struct{}
	idleCh   chan struct{}
	doneCh   chan struct{}
	baseCtx  context.Context
	cancel   context.CancelFunc
	wg       sync.WaitGroup
}

// NewWriteBehindQueue 建立並啟動背景 Write-Behind 佇列
func NewWriteBehindQueue(opts WriteBehindOptions) *WriteBehindQueue {
	if opts.Debounce <= 0 {
		opts.Debounce = 150 * time.Millisecond
	}
	if opts.MaxWorkers <= 0 {
		opts.MaxWorkers = 4
	}
	if opts.MaxRetries < 0 {
		opts.MaxRetries = 0
	} else if opts.MaxRetries == 0 {
		opts.MaxRetries = 3
	}
	if opts.BaseBackoff <= 0 {
		opts.BaseBackoff = 100 * time.Millisecond
	}
	if opts.JobTimeout <= 0 {
		opts.JobTimeout = 20 * time.Second
	}

	ctx, cancel := context.WithCancel(context.Background())
	q := &WriteBehindQueue{
		debounce:    opts.Debounce,
		maxWorkers:  opts.MaxWorkers,
		maxRetries:  opts.MaxRetries,
		baseBackoff: opts.BaseBackoff,
		jobTimeout:  opts.JobTimeout,
		pending:     make(map[string]*writeBehindEntry),
		inFlight:    make(map[string]bool),
		wakeupCh:    make(chan struct{}, 1),
		idleCh:      make(chan struct{}),
		doneCh:      make(chan struct{}),
		baseCtx:     ctx,
		cancel:      cancel,
	}
	close(q.idleCh) // 初始狀態為閒置

	go q.schedulerLoop()
	return q
}

func (q *WriteBehindQueue) signalWakeup() {
	select {
	case q.wakeupCh <- struct{}{}:
	default:
	}
}

func (q *WriteBehindQueue) resetIdleLocked() {
	if len(q.pending) == 0 && q.activeCount == 0 {
		select {
		case <-q.idleCh:
		default:
			close(q.idleCh)
		}
		return
	}
	select {
	case <-q.idleCh:
		q.idleCh = make(chan struct{})
	default:
	}
}

// Enqueue 將指定 key 的背景 I/O 任務入隊；相同 key 在尚未執行前自動去重合併為最新任務。
func (q *WriteBehindQueue) Enqueue(key string, fn func(context.Context) error) {
	if q == nil || key == "" || fn == nil {
		return
	}

	q.mu.Lock()
	if q.closed {
		q.mu.Unlock()
		return
	}
	q.nextSeq++
	readyAt := time.Now().Add(q.debounce)
	if q.flushingCount > 0 {
		readyAt = time.Now()
	}
	q.pending[key] = &writeBehindEntry{
		fn:      fn,
		readyAt: readyAt,
		attempt: 0,
		seq:     q.nextSeq,
	}
	q.resetIdleLocked()
	q.mu.Unlock()

	q.signalWakeup()
}

// PendingCount 回傳目前等待或執行中的任務總數（供監控與測試使用）
func (q *WriteBehindQueue) PendingCount() int {
	if q == nil {
		return 0
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	return len(q.pending) + q.activeCount
}

// Flush 立刻跳過剩餘 debounce，等待目前所有已入隊與執行中的任務完成（或直到 ctx 取消）
func (q *WriteBehindQueue) Flush(ctx context.Context) error {
	if q == nil {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}

	q.mu.Lock()
	q.flushingCount++
	q.mu.Unlock()
	defer func() {
		q.mu.Lock()
		if q.flushingCount > 0 {
			q.flushingCount--
		}
		q.mu.Unlock()
	}()

	for {
		q.mu.Lock()
		if len(q.pending) == 0 && q.activeCount == 0 {
			q.mu.Unlock()
			return nil
		}
		now := time.Now()
		for _, entry := range q.pending {
			if entry.readyAt.After(now) {
				entry.readyAt = now
			}
		}
		idleCh := q.idleCh
		q.mu.Unlock()

		q.signalWakeup()

		select {
		case <-idleCh:
			// 二次確認期間無新入隊或重試任務
			continue
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

// Close 嘗試於 ctx 期限內排空所有任務後停止背景排程器
func (q *WriteBehindQueue) Close(ctx context.Context) error {
	if q == nil {
		return nil
	}
	flushErr := q.Flush(ctx)

	q.mu.Lock()
	if q.closed {
		q.mu.Unlock()
		<-q.doneCh
		return flushErr
	}
	q.closed = true
	q.mu.Unlock()

	q.cancel()
	q.signalWakeup()
	<-q.doneCh
	return flushErr
}

func (q *WriteBehindQueue) schedulerLoop() {
	defer close(q.doneCh)
	var timer *time.Timer
	stopTimer := func() {
		if timer != nil {
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
			timer = nil
		}
	}
	defer stopTimer()

	for {
		q.mu.Lock()
		if q.closed {
			q.mu.Unlock()
			q.wg.Wait()
			return
		}

		now := time.Now()
		var nextWake time.Time
		dispatched := 0

		for q.activeCount < q.maxWorkers {
			var chosenKey string
			var chosenEntry *writeBehindEntry
			for k, entry := range q.pending {
				if q.inFlight[k] {
					continue
				}
				if !entry.readyAt.After(now) {
					if chosenEntry == nil || entry.seq < chosenEntry.seq {
						chosenKey = k
						chosenEntry = entry
					}
				} else if nextWake.IsZero() || entry.readyAt.Before(nextWake) {
					nextWake = entry.readyAt
				}
			}
			if chosenEntry == nil {
				break
			}
			delete(q.pending, chosenKey)
			q.inFlight[chosenKey] = true
			q.activeCount++
			q.resetIdleLocked()
			q.wg.Add(1)
			dispatched++
			go q.runWorker(chosenKey, chosenEntry)
		}

		// 若 worker 已滿或無立即可執行項，計算下一次到期時間
		if dispatched == 0 && nextWake.IsZero() {
			for k, entry := range q.pending {
				if q.inFlight[k] {
					continue
				}
				if nextWake.IsZero() || entry.readyAt.Before(nextWake) {
					nextWake = entry.readyAt
				}
			}
		}

		isClosed := q.closed
		q.mu.Unlock()

		if isClosed {
			if dispatched > 0 {
				continue
			}
			q.wg.Wait()
			return
		}

		stopTimer()
		var timerCh <-chan time.Time
		if !nextWake.IsZero() {
			waitDur := time.Until(nextWake)
			if waitDur < time.Millisecond {
				waitDur = time.Millisecond
			}
			timer = time.NewTimer(waitDur)
			timerCh = timer.C
		}

		select {
		case <-q.wakeupCh:
		case <-timerCh:
		case <-q.baseCtx.Done():
			q.wg.Wait()
			return
		}
	}
}

func (q *WriteBehindQueue) runWorker(key string, entry *writeBehindEntry) {
	defer q.wg.Done()

	var err error
	var panicked bool
	defer func() {
		q.mu.Lock()
		delete(q.inFlight, key)
		q.activeCount--

		if !panicked && err != nil && !q.closed {
			// 若執行期間已有更新的同 key 任務排隊，直接執行新任務，不重試舊版
			if _, hasNewer := q.pending[key]; !hasNewer {
				if entry.attempt < q.maxRetries {
					nextAttempt := entry.attempt + 1
					backoff := q.baseBackoff << (nextAttempt - 1)
					if q.flushingCount > 0 && backoff > 20*time.Millisecond {
						backoff = 20 * time.Millisecond
					}
					q.nextSeq++
					q.pending[key] = &writeBehindEntry{
						fn:      entry.fn,
						readyAt: time.Now().Add(backoff),
						attempt: nextAttempt,
						seq:     q.nextSeq,
					}
					log.Printf("[R2 WriteBehind Retry] key=%s attempt=%d/%d backoff=%v err=%v", key, nextAttempt, q.maxRetries, backoff, err)
				} else {
					log.Printf("[R2 WriteBehind Failed] key=%s retries=%d err=%v", key, q.maxRetries, err)
				}
			}
		}

		q.resetIdleLocked()
		q.mu.Unlock()

		q.signalWakeup()
	}()

	jobCtx, cancel := context.WithTimeout(q.baseCtx, q.jobTimeout)
	defer cancel()
	defer func() {
		if r := recover(); r != nil {
			panicked = true
			log.Printf("[R2 WriteBehind Panic] key=%s recovered=%v", key, r)
		}
	}()
	err = entry.fn(jobCtx)
}
