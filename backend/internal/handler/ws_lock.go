package handler

import (
	"context"
	"errors"
	"hash/fnv"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/publish"
	"nraft.do/backend/internal/storage"
)

const defaultR2SyncTimeout = 20 * time.Second

// errPublicSlugConflict 表示目標公開 Slug 已被其他工作區或同工作區其他文件佔用
var errPublicSlugConflict = errors.New("public slug is already owned by another workspace or document")

const workspaceLockShardCount = 256

var (
	globalWorkspaceLocks [workspaceLockShardCount]sync.RWMutex
	globalUsersFileLocks sync.Map // "<cleanDataDir>" -> *sync.Mutex
	globalUsersR2Syncers sync.Map // "<cleanDataDir>" -> *usersR2Syncer
	globalSlugLocks      sync.Map // "<cleanDataDir>" -> *sync.Mutex
)

type usersR2Syncer struct {
	mu      sync.Mutex
	pending map[string]model.User
	r2Pub   *publish.R2Publisher
	running bool
}

func cloneUsersMap(users map[string]model.User) map[string]model.User {
	snap := make(map[string]model.User, len(users))
	for k, v := range users {
		if v.Workspaces != nil {
			v.Workspaces = append([]string(nil), v.Workspaces...)
		}
		snap[k] = v
	}
	return snap
}

func enqueueUsersR2Sync(dataDir string, r2Pub *publish.R2Publisher, snapshot map[string]model.User) {
	if r2Pub == nil || snapshot == nil {
		return
	}
	key := filepath.Clean(dataDir)
	val, _ := globalUsersR2Syncers.LoadOrStore(key, &usersR2Syncer{})
	syncer := val.(*usersR2Syncer)

	syncer.mu.Lock()
	syncer.pending = snapshot
	syncer.r2Pub = r2Pub
	if syncer.running {
		syncer.mu.Unlock()
		return
	}
	syncer.running = true
	syncer.mu.Unlock()

	go func() {
		for {
			syncer.mu.Lock()
			snap := syncer.pending
			pub := syncer.r2Pub
			syncer.pending = nil
			if snap == nil || pub == nil {
				syncer.running = false
				syncer.mu.Unlock()
				return
			}
			syncer.mu.Unlock()

			ctx, cancel := newR2SyncContext()
			logR2SyncErr("PutJSONObject", "", "system/users.json", pub.PutJSONObject(ctx, "system/users.json", snap))
			cancel()
		}
	}()
}

// readUsersSnapshot 在全域 users.json 互斥鎖保護下讀取最新帳號快照
func readUsersSnapshot(dataDir string) (map[string]model.User, error) {
	unlockUsers := lockUsersFile(dataDir)
	defer unlockUsers()

	users := make(map[string]model.User)
	path := filepath.Join(dataDir, "users.json")
	if !storage.FileExists(path) {
		return users, nil
	}
	err := storage.ReadJSON(path, &users)
	if users == nil {
		users = make(map[string]model.User)
	}
	return users, err
}

// updateUsersLocked 在單一全域 users.json 寫鎖內執行原子 Read-Modify-Write，徹底消除併發 Lost Update 與 R2 亂序覆寫
func updateUsersLocked(
	dataDir string,
	r2Pub *publish.R2Publisher,
	fn func(users map[string]model.User) (changed bool, err error),
) error {
	unlockUsers := lockUsersFile(dataDir)
	path := filepath.Join(dataDir, "users.json")
	users := make(map[string]model.User)
	if storage.FileExists(path) {
		if err := storage.ReadJSON(path, &users); err != nil {
			unlockUsers()
			return err
		}
	}
	if users == nil {
		users = make(map[string]model.User)
	}

	changed, err := fn(users)
	if err != nil {
		unlockUsers()
		return err
	}

	var snapshot map[string]model.User
	if changed {
		if err := storage.WriteJSONAtomic(path, users); err != nil {
			unlockUsers()
			return err
		}
		if r2Pub != nil {
			snapshot = cloneUsersMap(users)
		}
	}
	unlockUsers()

	if snapshot != nil {
		enqueueUsersR2Sync(dataDir, r2Pub, snapshot)
	}
	return nil
}

func workspaceLockKey(dataDir, wsID string) string {
	return filepath.Clean(dataDir) + "::" + wsID
}

func workspaceLockShardIndex(dataDir, wsID string) uint32 {
	key := workspaceLockKey(dataDir, wsID)
	h := fnv.New32a()
	_, _ = h.Write([]byte(key))
	return h.Sum32() % workspaceLockShardCount
}

func getGlobalWorkspaceMutex(dataDir, wsID string) *sync.RWMutex {
	return &globalWorkspaceLocks[workspaceLockShardIndex(dataDir, wsID)]
}

// lockWorkspace 取得指定工作區的全域寫鎖（所有 Handler、中介層與背景同步共用，防 meta.json 併發覆寫）
func lockWorkspace(dataDir, wsID string) func() {
	mu := getGlobalWorkspaceMutex(dataDir, wsID)
	mu.Lock()
	return mu.Unlock
}

// rLockWorkspace 取得指定工作區的全域讀鎖
func rLockWorkspace(dataDir, wsID string) func() {
	mu := getGlobalWorkspaceMutex(dataDir, wsID)
	mu.RLock()
	return mu.RUnlock
}

// lockWorkspacesOrdered 依分片索引升序鎖定兩個工作區，同分片僅鎖一次，徹底避免跨工作區並發移動產生自鎖或死鎖
func lockWorkspacesOrdered(dataDir, ws1, ws2 string) func() {
	idx1 := workspaceLockShardIndex(dataDir, ws1)
	idx2 := workspaceLockShardIndex(dataDir, ws2)
	if idx1 == idx2 {
		mu := &globalWorkspaceLocks[idx1]
		mu.Lock()
		return mu.Unlock
	}
	if idx1 > idx2 {
		idx1, idx2 = idx2, idx1
	}
	mu1 := &globalWorkspaceLocks[idx1]
	mu2 := &globalWorkspaceLocks[idx2]
	mu1.Lock()
	mu2.Lock()
	return func() {
		mu2.Unlock()
		mu1.Unlock()
	}
}

// lockUsersFile 保護同一個 DataDir 下 users.json 的併發讀改寫
func lockUsersFile(dataDir string) func() {
	key := filepath.Clean(dataDir)
	if val, ok := globalUsersFileLocks.Load(key); ok {
		mu := val.(*sync.Mutex)
		mu.Lock()
		return mu.Unlock
	}
	actual, _ := globalUsersFileLocks.LoadOrStore(key, &sync.Mutex{})
	mu := actual.(*sync.Mutex)
	mu.Lock()
	return mu.Unlock
}

// newR2SyncContext 建立與 HTTP 請求脫鉤的獨立逾時背景 Context，避免客戶端取消連線中斷 R2 同步
func newR2SyncContext() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), defaultR2SyncTimeout)
}

func logR2SyncErr(op, wsID, target string, err error) {
	if err != nil {
		log.Printf("[R2 Sync Error] op=%s ws=%s target=%s err=%v", op, wsID, target, err)
	}
}

// normalizeFolderID 統一將 "folder-root" / "root" / 空白正規化為 ""（未分類）
func normalizeFolderID(folderID string) string {
	trimmed := strings.TrimSpace(folderID)
	if trimmed == "" || trimmed == "folder-root" || trimmed == "root" {
		return ""
	}
	return trimmed
}

// isValidActiveFolder 檢查 folderID 是否為未分類 ("") 或工作區內存在且未軟刪除之有效資料夾
func isValidActiveFolder(meta *model.WorkspaceMeta, folderID string) bool {
	norm := normalizeFolderID(folderID)
	if norm == "" {
		return true
	}
	if meta == nil {
		return false
	}
	for _, f := range meta.Folders {
		if f.ID == norm && f.DeletedAt == 0 && f.ID != "folder-root" && f.Name != "根目錄" {
			return true
		}
	}
	return false
}

// resolveAuthoritativeDocFolderID 統一以權威 meta.json 與有效活躍資料夾決定既有文檔的 FolderID：
// 1. 若 meta.DocMeta[docID] 存在且其 folderId 為未分類("")或有效活躍資料夾，以 meta 為準（修復所有方向的 Split-Brain）；
// 2. 否則若 diskFolderID 為未分類("")或有效活躍資料夾，保留 diskFolderID；
// 3. 若指向已刪除或不存在的無效資料夾，自動降級歸回 ""（未分類），杜絕隱形孤兒文件。
func resolveAuthoritativeDocFolderID(meta *model.WorkspaceMeta, docID, diskFolderID string) string {
	normDisk := normalizeFolderID(diskFolderID)
	if meta != nil {
		if summary, ok := meta.DocMeta[docID]; ok {
			normMeta := normalizeFolderID(summary.FolderID)
			if normMeta == "" || isValidActiveFolder(meta, normMeta) {
				return normMeta
			}
		}
		if normDisk != "" && !isValidActiveFolder(meta, normDisk) {
			return ""
		}
	}
	return normDisk
}

// r2DocFolderSegment 回傳 R2 key 中 folders/{seg}/docs/ 使用的資料夾路徑段（與 SyncWorkspaceDoc 一致）
func r2DocFolderSegment(folderID string) string {
	trimmed := strings.TrimSpace(folderID)
	if trimmed == "" {
		return "folder-root"
	}
	return publish.SanitizeSlug(trimmed)
}

// deleteDocOldR2Keys 刪除 R2 上某文檔在舊資料夾路徑的殘留物件，並跳過與 keepFolderID 對應 R2 段相同者。
// 若 skipKeepCheck 為 true（例如跨工作區搬移清空來源工作區），則連同所有候選段一律刪除。
func deleteDocOldR2Keys(
	ctx context.Context,
	r2Pub *publish.R2Publisher,
	ownerEmail, wsID, docID, keepFolderID string,
	skipKeepCheck bool,
	candidateFolders ...string,
) {
	if r2Pub == nil || strings.TrimSpace(ownerEmail) == "" {
		return
	}
	keepSeg := ""
	if !skipKeepCheck {
		keepSeg = r2DocFolderSegment(keepFolderID)
	}
	deletedSegs := make(map[string]bool)
	for _, cand := range candidateFolders {
		seg := r2DocFolderSegment(cand)
		if seg == "" || deletedSegs[seg] {
			continue
		}
		if !skipKeepCheck && seg == keepSeg {
			continue
		}
		deletedSegs[seg] = true
		logR2SyncErr("DeleteWorkspaceDoc", wsID, docID+"@"+seg, r2Pub.DeleteWorkspaceDoc(ctx, ownerEmail, wsID, cand, docID))
	}
}

// dispatchR2Job 將 R2 網路 I/O 任務分派至背景 Write-Behind 佇列（若已配置），
// 否則於呼叫端釋放工作區鎖之後以獨立背景逾時 Context 執行，確保工作區寫鎖內永遠零網路 I/O。
func dispatchR2Job(q *storage.WriteBehindQueue, key string, fn func(context.Context) error) {
	if fn == nil {
		return
	}
	if q != nil {
		q.Enqueue(key, fn)
		return
	}
	ctx, cancel := newR2SyncContext()
	defer cancel()
	_ = fn(ctx)
}

// dispatchWorkspaceMetaR2Sync 於鎖外（或 Write-Behind 佇列內）重讀磁碟最新 meta.json 並同步至 R2，
// 按 workspace 去重合併，杜絕舊快照倒蓋新 meta。
func dispatchWorkspaceMetaR2Sync(q *storage.WriteBehindQueue, r2Pub *publish.R2Publisher, dataDir, wsID, ownerEmail string) {
	if r2Pub == nil || strings.TrimSpace(ownerEmail) == "" {
		return
	}
	metaPath := filepath.Join(dataDir, "workspaces", wsID, "meta.json")
	dispatchR2Job(q, "meta:"+wsID, func(ctx context.Context) error {
		rUnlock := rLockWorkspace(dataDir, wsID)
		var latestMeta model.WorkspaceMeta
		err := storage.ReadJSON(metaPath, &latestMeta)
		rUnlock()
		if err != nil {
			return nil
		}
		syncErr := r2Pub.SyncWorkspaceMeta(ctx, ownerEmail, wsID, latestMeta)
		logR2SyncErr("SyncWorkspaceMeta", wsID, "meta.json", syncErr)
		return syncErr
	})
}

// syncDocToIndex 增量更新單篇文件至工作區嵌入式 index.sqlite
func syncDocToIndex(dataDir, wsID string, doc model.Document, wsOwnerEmail string) {
	if !isSafeDocID(wsID) || strings.TrimSpace(doc.ID) == "" {
		return
	}
	idx, err := storage.GetWorkspaceIndex(dataDir, wsID)
	if err != nil {
		log.Printf("[SQLiteIndex Warning] GetWorkspaceIndex(%s) failed: %v", wsID, err)
		return
	}
	if err := idx.UpsertDoc(doc, wsOwnerEmail); err != nil {
		log.Printf("[SQLiteIndex Warning] UpsertDoc(%s/%s) failed: %v", wsID, doc.ID, err)
	}
}

// syncDocsBatchToIndex 單交易批次更新多篇文件至工作區嵌入式 index.sqlite
func syncDocsBatchToIndex(dataDir, wsID string, docs []model.Document, wsOwnerEmail string) {
	if !isSafeDocID(wsID) || len(docs) == 0 {
		return
	}
	idx, err := storage.GetWorkspaceIndex(dataDir, wsID)
	if err != nil {
		log.Printf("[SQLiteIndex Warning] GetWorkspaceIndex(%s) failed: %v", wsID, err)
		return
	}
	if err := idx.UpsertDocsBatch(docs, wsOwnerEmail); err != nil {
		log.Printf("[SQLiteIndex Warning] UpsertDocsBatch(%s) failed: %v", wsID, err)
	}
}

// deleteDocFromIndex 自工作區嵌入式 index.sqlite 移除單篇文件之所有索引紀錄
func deleteDocFromIndex(dataDir, wsID, docID string) {
	deleteDocsBatchFromIndex(dataDir, wsID, []string{docID})
}

// deleteDocsBatchFromIndex 自工作區嵌入式 index.sqlite 批次移除多篇文件之索引紀錄
func deleteDocsBatchFromIndex(dataDir, wsID string, docIDs []string) {
	if !isSafeDocID(wsID) || len(docIDs) == 0 {
		return
	}
	idx, err := storage.GetWorkspaceIndex(dataDir, wsID)
	if err != nil {
		log.Printf("[SQLiteIndex Warning] GetWorkspaceIndex(%s) failed: %v", wsID, err)
		return
	}
	if err := idx.DeleteDocsBatch(docIDs); err != nil {
		log.Printf("[SQLiteIndex Warning] DeleteDocsBatch(%s) failed: %v", wsID, err)
	}
}

// publicSlugOwner 紀錄全域公開單頁 Slug 的歸屬工作區與文件
type publicSlugOwner struct {
	WorkspaceID string `json:"workspaceId"`
	DocID       string `json:"docId"`
	UpdatedAt   int64  `json:"updatedAt"`
}

func lockSlugRegistry(dataDir string) func() {
	key := filepath.Clean(dataDir)
	if val, ok := globalSlugLocks.Load(key); ok {
		mu := val.(*sync.Mutex)
		mu.Lock()
		return mu.Unlock
	}
	actual, _ := globalSlugLocks.LoadOrStore(key, &sync.Mutex{})
	mu := actual.(*sync.Mutex)
	mu.Lock()
	return mu.Unlock
}

func loadOrBootstrapSlugRegistryLocked(dataDir string) (map[string]publicSlugOwner, string) {
	regPath := filepath.Join(dataDir, "public_slugs.json")
	reg := make(map[string]publicSlugOwner)
	if storage.FileExists(regPath) {
		if err := storage.ReadJSON(regPath, &reg); err == nil && reg != nil {
			return reg, regPath
		}
		reg = make(map[string]publicSlugOwner)
	}

	// 冷啟動首次不存在時，掃描現有工作區 meta.json 建立既有公開 Slug 歸屬表
	wsDir := filepath.Join(dataDir, "workspaces")
	if entries, err := os.ReadDir(wsDir); err == nil {
		for _, entry := range entries {
			if !entry.IsDir() || !isSafeDocID(entry.Name()) {
				continue
			}
			wID := entry.Name()
			var meta model.WorkspaceMeta
			if storage.ReadJSON(filepath.Join(wsDir, wID, "meta.json"), &meta) != nil {
				continue
			}
			for dID, summary := range meta.DocMeta {
				if summary.DeletedAt == 0 && summary.IsPublic && strings.TrimSpace(summary.PublicSlug) != "" {
					clean := publish.SanitizeSlug(summary.PublicSlug)
					if _, exists := reg[clean]; !exists {
						reg[clean] = publicSlugOwner{
							WorkspaceID: wID,
							DocID:       dID,
							UpdatedAt:   summary.UpdatedAt,
						}
					}
				}
			}
		}
	}
	return reg, regPath
}

// isPublicSlugStillActiveInOwner 檢查既有歸屬記錄是否仍為有效未刪除之公開文件（防止舊殘留永久卡死 Slug）
func isPublicSlugStillActiveInOwner(dataDir string, owner publicSlugOwner, cleanSlug string) bool {
	if owner.WorkspaceID == "" || owner.DocID == "" {
		return false
	}
	var doc model.Document
	docPath := filepath.Join(dataDir, "workspaces", owner.WorkspaceID, "docs", owner.DocID+".json")
	if storage.ReadJSON(docPath, &doc) == nil {
		if doc.DeletedAt > 0 || !doc.IsPublic {
			return false
		}
		if strings.TrimSpace(doc.PublicSlug) == "" {
			return false
		}
		return publish.SanitizeSlug(doc.PublicSlug) == cleanSlug
	}
	var meta model.WorkspaceMeta
	if storage.ReadJSON(filepath.Join(dataDir, "workspaces", owner.WorkspaceID, "meta.json"), &meta) == nil {
		if s, ok := meta.DocMeta[owner.DocID]; ok && s.DeletedAt == 0 && s.IsPublic {
			return publish.SanitizeSlug(s.PublicSlug) == cleanSlug
		}
	}
	return false
}

// claimPublicSlug 驗證並登記公開單頁 Slug 的全域歸屬，阻止他區或同區其他活躍文件覆寫碰撞。
func claimPublicSlug(dataDir, wsID, docID, slug string) error {
	cleanSlug := publish.SanitizeSlug(slug)
	unlock := lockSlugRegistry(dataDir)
	defer unlock()

	reg, regPath := loadOrBootstrapSlugRegistryLocked(dataDir)
	if existing, exists := reg[cleanSlug]; exists {
		if existing.WorkspaceID != wsID || existing.DocID != docID {
			if isPublicSlugStillActiveInOwner(dataDir, existing, cleanSlug) {
				return errPublicSlugConflict
			}
		}
	}
	reg[cleanSlug] = publicSlugOwner{
		WorkspaceID: wsID,
		DocID:       docID,
		UpdatedAt:   time.Now().UnixMilli(),
	}
	_ = storage.WriteJSONAtomic(regPath, reg)
	return nil
}

// releasePublicSlugIfOwned 僅在該 Slug 確屬 (wsID, docID) 或無其他活躍擁有者時釋放歸屬並回傳 true；
// 若屬於其他工作區或他篇活躍文件，回傳 false 阻止跨區誤刪 R2 公開頁。
func releasePublicSlugIfOwned(dataDir, wsID, docID, slug string) bool {
	if strings.TrimSpace(slug) == "" {
		return false
	}
	cleanSlug := publish.SanitizeSlug(slug)
	unlock := lockSlugRegistry(dataDir)
	defer unlock()

	reg, regPath := loadOrBootstrapSlugRegistryLocked(dataDir)
	if existing, exists := reg[cleanSlug]; exists {
		if existing.WorkspaceID != wsID || existing.DocID != docID {
			if isPublicSlugStillActiveInOwner(dataDir, existing, cleanSlug) {
				return false
			}
		}
		delete(reg, cleanSlug)
		_ = storage.WriteJSONAtomic(regPath, reg)
	}
	return true
}

// transferPublicSlugOwnership 在跨工作區 MoveDoc 時將既有 Slug 的歸屬原子轉移至目標工作區。
func transferPublicSlugOwnership(dataDir, srcWsID, dstWsID, docID, slug string) {
	if strings.TrimSpace(slug) == "" {
		return
	}
	cleanSlug := publish.SanitizeSlug(slug)
	unlock := lockSlugRegistry(dataDir)
	defer unlock()

	reg, regPath := loadOrBootstrapSlugRegistryLocked(dataDir)
	if existing, exists := reg[cleanSlug]; exists {
		if existing.WorkspaceID != srcWsID && existing.WorkspaceID != dstWsID {
			if isPublicSlugStillActiveInOwner(dataDir, existing, cleanSlug) {
				return
			}
		}
	}
	reg[cleanSlug] = publicSlugOwner{
		WorkspaceID: dstWsID,
		DocID:       docID,
		UpdatedAt:   time.Now().UnixMilli(),
	}
	_ = storage.WriteJSONAtomic(regPath, reg)
}
