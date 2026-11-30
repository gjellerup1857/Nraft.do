package handler

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

const (
	AIConversationRetentionDays = 14
	aiConversationRetentionMs   = int64(AIConversationRetentionDays * 24 * time.Hour / time.Millisecond)
	aiConversationMaxCount      = 200
	aiConversationMaxMessages   = 200
)

var aiConvStoreLocks sync.Map // key: "<wsID>::<userKey>" -> *sync.Mutex

func getAIConvLock(wsID, userKey string) *sync.Mutex {
	k := wsID + "::" + userKey
	if existing, ok := aiConvStoreLocks.Load(k); ok {
		return existing.(*sync.Mutex)
	}
	mu := &sync.Mutex{}
	actual, _ := aiConvStoreLocks.LoadOrStore(k, mu)
	return actual.(*sync.Mutex)
}

func (h *AIHandler) nowMillis() int64 {
	if h.NowFunc != nil {
		return h.NowFunc().UnixMilli()
	}
	return time.Now().UnixMilli()
}

// isStrictSafeUserKey 驗證 userKey 僅由純安全檔名字元組成，且對 R2 SanitizeSlug 等冪（無碰撞、無後綴截斷）
func isStrictSafeUserKey(s string) bool {
	if len(s) == 0 || len(s) > 96 {
		return false
	}
	if s[0] == '-' || s[len(s)-1] == '-' || strings.Contains(s, "--") {
		return false
	}
	hasAlphaNum := false
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'):
			hasAlphaNum = true
		case c == '_' || c == '-':
			// allowed
		default:
			return false
		}
	}
	return hasAlphaNum && isSafeDocID(s)
}

func resolveAIConversationUserKey(r *http.Request) string {
	userID := strings.TrimSpace(auth.GetUserID(r))
	if userID == "" {
		return "default"
	}
	if isStrictSafeUserKey(userID) {
		return userID
	}
	sum := sha256.Sum256([]byte(userID))
	return "u-" + hex.EncodeToString(sum[:12])
}

func (h *AIHandler) aiConversationsFilePath(wsID, userKey string) string {
	return filepath.Join(h.DataDir, "workspaces", wsID, "ai_conversations", userKey+".json")
}

func normalizeTimestampMs(ts, fallbackMs int64) int64 {
	if ts <= 0 {
		return fallbackMs
	}
	// 相容若舊資料或外部呼叫誤傳秒級時間戳
	if ts < 1_000_000_000_000 {
		return ts * 1000
	}
	return ts
}

func isAIConversationExpired(conv model.AIConversation, nowMs int64) bool {
	ref := conv.LastOpenedAt
	if ref <= 0 {
		ref = conv.UpdatedAt
	}
	if ref <= 0 {
		ref = conv.CreatedAt
	}
	ref = normalizeTimestampMs(ref, nowMs)
	return nowMs-ref >= aiConversationRetentionMs
}

func pruneAndSortAIConversations(convs []model.AIConversation, nowMs int64) ([]model.AIConversation, bool) {
	kept := make([]model.AIConversation, 0, len(convs))
	changed := false
	for _, c := range convs {
		if !isSafeDocID(c.ID) {
			changed = true
			continue
		}
		if isAIConversationExpired(c, nowMs) {
			changed = true
			continue
		}
		kept = append(kept, c)
	}
	sort.Slice(kept, func(i, j int) bool {
		if kept[i].LastOpenedAt != kept[j].LastOpenedAt {
			return kept[i].LastOpenedAt > kept[j].LastOpenedAt
		}
		if kept[i].UpdatedAt != kept[j].UpdatedAt {
			return kept[i].UpdatedAt > kept[j].UpdatedAt
		}
		return kept[i].ID < kept[j].ID
	})
	if len(kept) > aiConversationMaxCount {
		kept = kept[:aiConversationMaxCount]
		changed = true
	}
	return kept, changed
}

func (h *AIHandler) loadAIConversationStore(wsID, userKey string) model.AIConversationStore {
	var store model.AIConversationStore
	path := h.aiConversationsFilePath(wsID, userKey)
	if err := storage.ReadJSON(path, &store); err != nil || store.Conversations == nil {
		return model.AIConversationStore{Conversations: []model.AIConversation{}}
	}
	return store
}

func (h *AIHandler) persistAIConversationStore(_ context.Context, wsID, userKey string, store model.AIConversationStore) error {
	path := h.aiConversationsFilePath(wsID, userKey)
	if err := storage.WriteJSONAtomic(path, store); err != nil {
		return err
	}
	if h.R2Publisher != nil {
		if ownerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID); ownerEmail != "" {
			r2Pub := h.R2Publisher
			storeCopy := store
			dispatchR2Job(h.R2Queue, "ai-conv:"+wsID+":"+userKey, func(ctx context.Context) error {
				err := r2Pub.SyncWorkspaceAIConversations(ctx, ownerEmail, wsID, userKey, storeCopy)
				logR2SyncErr("SyncWorkspaceAIConversations", wsID, userKey, err)
				return err
			})
		}
	}
	return nil
}

func (h *AIHandler) verifyWorkspaceAIConvAccess(w http.ResponseWriter, r *http.Request, wsID string) bool {
	userID := strings.TrimSpace(auth.GetUserID(r))
	if userID == "" {
		return true
	}
	wsRole, _ := r.Context().Value(WorkspaceRoleKey).(string)
	if wsRole == "" {
		wsRole, _, _ = GetWorkspaceUserRole(h.DataDir, userID, wsID)
	}
	if wsRole != "owner" && wsRole != "editor" && wsRole != "viewer" {
		writeAIErrorJSON(w, http.StatusForbidden, "Forbidden: 您沒有此工作區的 AI 對話權限", false)
		return false
	}
	return true
}

// ListConversations 取得當前使用者在該工作區的 AI 對話紀錄，並自動刪除 14 天未開啟的紀錄
func (h *AIHandler) ListConversations(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	if !isSafeDocID(wsID) {
		writeAIErrorJSON(w, http.StatusBadRequest, "無效的工作區 ID", false)
		return
	}
	if !h.verifyWorkspaceAIConvAccess(w, r, wsID) {
		return
	}
	userKey := resolveAIConversationUserKey(r)
	mu := getAIConvLock(wsID, userKey)
	mu.Lock()
	defer mu.Unlock()

	nowMs := h.nowMillis()
	store := h.loadAIConversationStore(wsID, userKey)
	pruned, changed := pruneAndSortAIConversations(store.Conversations, nowMs)
	if changed {
		store.Conversations = pruned
		_ = h.persistAIConversationStore(r.Context(), wsID, userKey, store)
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code":          0,
		"retentionDays": AIConversationRetentionDays,
		"data":          pruned,
	})
}

// UpsertConversation 新增或更新一筆 AI 對話紀錄（同步清理超過 14 天未開啟紀錄）
func (h *AIHandler) UpsertConversation(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	convID := strings.TrimSpace(chi.URLParam(r, "id"))
	if !isSafeDocID(wsID) || !isSafeDocID(convID) {
		writeAIErrorJSON(w, http.StatusBadRequest, "無效的工作區或對話 ID", false)
		return
	}
	if !h.verifyWorkspaceAIConvAccess(w, r, wsID) {
		return
	}

	var incoming model.AIConversation
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 20*1024*1024)).Decode(&incoming); err != nil {
		writeAIErrorJSON(w, http.StatusBadRequest, "無效的對話資料格式", false)
		return
	}

	// 清洗每則訊息附帶的圖片資產，僅保留白名單安全 Base64 Data URL 與張數上限
	for i := range incoming.Messages {
		if len(incoming.Messages[i].Images) == 0 {
			continue
		}
		cleanImgs := make([]model.AIChatImage, 0, aiMaxImagesPerMessage)
		for _, img := range incoming.Messages[i].Images {
			parsed, err := parseSafeAIDataURLImage(img.DataURL)
			if err != nil {
				continue
			}
			cleanImgs = append(cleanImgs, model.AIChatImage{
				ID:       strings.TrimSpace(img.ID),
				Name:     strings.TrimSpace(img.Name),
				MimeType: parsed.MimeType,
				DataURL:  parsed.DataURL,
			})
			if len(cleanImgs) >= aiMaxImagesPerMessage {
				break
			}
		}
		incoming.Messages[i].Images = cleanImgs
	}

	// 確保不儲存空白無互動對話（支援純附圖片的使用者訊息）
	hasInteraction := false
	for _, m := range incoming.Messages {
		if m.Role == "user" && (strings.TrimSpace(m.Content) != "" || len(m.Images) > 0) {
			hasInteraction = true
			break
		}
	}
	if !hasInteraction {
		writeAIErrorJSON(w, http.StatusBadRequest, "對話至少需包含一則使用者訊息", false)
		return
	}

	if len(incoming.Messages) > aiConversationMaxMessages {
		incoming.Messages = incoming.Messages[len(incoming.Messages)-aiConversationMaxMessages:]
	}

	userKey := resolveAIConversationUserKey(r)
	mu := getAIConvLock(wsID, userKey)
	mu.Lock()
	defer mu.Unlock()

	nowMs := h.nowMillis()
	store := h.loadAIConversationStore(wsID, userKey)
	pruned, _ := pruneAndSortAIConversations(store.Conversations, nowMs)

	title := strings.TrimSpace(incoming.Title)
	if title == "" {
		title = "新對話"
	}
	if runes := []rune(title); len(runes) > 80 {
		title = string(runes[:80])
	}

	var existing *model.AIConversation
	existingIdx := -1
	for i := range pruned {
		if pruned[i].ID == convID {
			existing = &pruned[i]
			existingIdx = i
			break
		}
	}

	createdAt := nowMs
	if existing != nil && existing.CreatedAt > 0 {
		createdAt = existing.CreatedAt
	} else if incoming.CreatedAt > 0 {
		cand := normalizeTimestampMs(incoming.CreatedAt, nowMs)
		if cand <= nowMs+5*60*1000 {
			createdAt = cand
		}
	}

	lastOpenedAt := nowMs
	if existing == nil && incoming.LastOpenedAt > 0 {
		cand := normalizeTimestampMs(incoming.LastOpenedAt, nowMs)
		if cand <= nowMs+5*60*1000 && nowMs-cand < aiConversationRetentionMs {
			lastOpenedAt = cand
		}
	}

	saved := model.AIConversation{
		ID:           convID,
		WorkspaceID:  wsID,
		Title:        title,
		Model:        strings.TrimSpace(incoming.Model),
		Messages:     incoming.Messages,
		CreatedAt:    createdAt,
		UpdatedAt:    nowMs,
		LastOpenedAt: lastOpenedAt,
	}

	if existingIdx >= 0 {
		pruned[existingIdx] = saved
	} else {
		pruned = append(pruned, saved)
	}

	pruned, _ = pruneAndSortAIConversations(pruned, nowMs)
	store.Conversations = pruned
	if err := h.persistAIConversationStore(r.Context(), wsID, userKey, store); err != nil {
		writeAIErrorJSON(w, http.StatusInternalServerError, "儲存對話紀錄失敗", false)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": saved,
	})
}

// TouchConversationOpened 標記對話紀錄已被使用者開啟，刷新 14 天保留倒數
func (h *AIHandler) TouchConversationOpened(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	convID := strings.TrimSpace(chi.URLParam(r, "id"))
	if !isSafeDocID(wsID) || !isSafeDocID(convID) {
		writeAIErrorJSON(w, http.StatusBadRequest, "無效的工作區或對話 ID", false)
		return
	}
	if !h.verifyWorkspaceAIConvAccess(w, r, wsID) {
		return
	}

	userKey := resolveAIConversationUserKey(r)
	mu := getAIConvLock(wsID, userKey)
	mu.Lock()
	defer mu.Unlock()

	nowMs := h.nowMillis()
	store := h.loadAIConversationStore(wsID, userKey)
	pruned, changed := pruneAndSortAIConversations(store.Conversations, nowMs)

	targetIdx := -1
	for i := range pruned {
		if pruned[i].ID == convID {
			targetIdx = i
			break
		}
	}
	if targetIdx == -1 {
		if changed {
			store.Conversations = pruned
			_ = h.persistAIConversationStore(r.Context(), wsID, userKey, store)
		}
		writeAIErrorJSON(w, http.StatusNotFound, "對話紀錄不存在或已超過 14 天自動刪除", false)
		return
	}

	pruned[targetIdx].LastOpenedAt = nowMs
	updated := pruned[targetIdx]
	pruned, _ = pruneAndSortAIConversations(pruned, nowMs)
	store.Conversations = pruned
	if err := h.persistAIConversationStore(r.Context(), wsID, userKey, store); err != nil {
		writeAIErrorJSON(w, http.StatusInternalServerError, "更新對話開啟時間失敗", false)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": updated,
	})
}

// DeleteConversation 刪除指定的 AI 對話紀錄
func (h *AIHandler) DeleteConversation(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	convID := strings.TrimSpace(chi.URLParam(r, "id"))
	if !isSafeDocID(wsID) || !isSafeDocID(convID) {
		writeAIErrorJSON(w, http.StatusBadRequest, "無效的工作區或對話 ID", false)
		return
	}
	if !h.verifyWorkspaceAIConvAccess(w, r, wsID) {
		return
	}

	userKey := resolveAIConversationUserKey(r)
	mu := getAIConvLock(wsID, userKey)
	mu.Lock()
	defer mu.Unlock()

	nowMs := h.nowMillis()
	store := h.loadAIConversationStore(wsID, userKey)
	pruned, changed := pruneAndSortAIConversations(store.Conversations, nowMs)

	next := make([]model.AIConversation, 0, len(pruned))
	deleted := false
	for _, c := range pruned {
		if c.ID == convID {
			deleted = true
			continue
		}
		next = append(next, c)
	}

	if deleted || changed {
		store.Conversations = next
		if err := h.persistAIConversationStore(r.Context(), wsID, userKey, store); err != nil {
			writeAIErrorJSON(w, http.StatusInternalServerError, "刪除對話紀錄失敗", false)
			return
		}
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code":    0,
		"deleted": deleted,
	})
}
