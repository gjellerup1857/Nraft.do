import { AIChatMessage, AIConversation } from '../types';
import { ApiService } from './api';

export const AI_CONVERSATION_RETENTION_DAYS = 14;
export const AI_CONVERSATION_RETENTION_MS = AI_CONVERSATION_RETENTION_DAYS * 24 * 60 * 60 * 1000;
const STORAGE_PREFIX = 'nraft_ai_conversations_v1';
const PENDING_UPLOAD_PREFIX = 'nraft_ai_conv_pending_v1';
const PENDING_DELETE_PREFIX = 'nraft_ai_conv_pending_del_v1';
const PENDING_OPEN_PREFIX = 'nraft_ai_conv_pending_open_v1';
const MAX_LOCAL_CONVERSATIONS = 200;

function getStorageKey(workspaceId: string, userKey: string): string {
  const ws = (workspaceId || 'ws-default').trim() || 'ws-default';
  const uk = (userKey || 'local').trim() || 'local';
  return `${STORAGE_PREFIX}:${ws}:${uk}`;
}

function getPendingKey(workspaceId: string, userKey: string): string {
  const ws = (workspaceId || 'ws-default').trim() || 'ws-default';
  const uk = (userKey || 'local').trim() || 'local';
  return `${PENDING_UPLOAD_PREFIX}:${ws}:${uk}`;
}

function getPendingDeleteKey(workspaceId: string, userKey: string): string {
  const ws = (workspaceId || 'ws-default').trim() || 'ws-default';
  const uk = (userKey || 'local').trim() || 'local';
  return `${PENDING_DELETE_PREFIX}:${ws}:${uk}`;
}

function getPendingOpenKey(workspaceId: string, userKey: string): string {
  const ws = (workspaceId || 'ws-default').trim() || 'ws-default';
  const uk = (userKey || 'local').trim() || 'local';
  return `${PENDING_OPEN_PREFIX}:${ws}:${uk}`;
}

function loadIdSet(key: string): Set<string> {
  if (typeof localStorage === 'undefined') return new Set();
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

function saveIdSet(key: string, ids: Set<string>): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (ids.size === 0) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(Array.from(ids)));
    }
  } catch {
    // ignore storage quota errors
  }
}

function loadPendingUploadIds(workspaceId: string, userKey: string): Set<string> {
  return loadIdSet(getPendingKey(workspaceId, userKey));
}

function savePendingUploadIds(workspaceId: string, userKey: string, ids: Set<string>): void {
  saveIdSet(getPendingKey(workspaceId, userKey), ids);
}

function loadPendingDeleteIds(workspaceId: string, userKey: string): Set<string> {
  return loadIdSet(getPendingDeleteKey(workspaceId, userKey));
}

function savePendingDeleteIds(workspaceId: string, userKey: string, ids: Set<string>): void {
  saveIdSet(getPendingDeleteKey(workspaceId, userKey), ids);
}

function loadPendingOpenMap(workspaceId: string, userKey: string): Record<string, number> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(getPendingOpenKey(workspaceId, userKey));
    const parsed = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const res: Record<string, number> = {};
    for (const [id, ts] of Object.entries(parsed)) {
      if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
        res[id] = ts;
      }
    }
    return res;
  } catch {
    return {};
  }
}

function savePendingOpenMap(workspaceId: string, userKey: string, map: Record<string, number>): void {
  if (typeof localStorage === 'undefined') return;
  const key = getPendingOpenKey(workspaceId, userKey);
  try {
    if (Object.keys(map).length === 0) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(map));
    }
  } catch {
    // ignore storage quota errors
  }
}

export function markConversationPendingOpen(
  workspaceId: string,
  userKey: string,
  convId: string,
  openedAt = Date.now()
): void {
  const map = loadPendingOpenMap(workspaceId, userKey);
  map[convId] = Math.max(map[convId] || 0, openedAt);
  savePendingOpenMap(workspaceId, userKey, map);
}

export function clearConversationPendingOpen(workspaceId: string, userKey: string, convId: string): void {
  const map = loadPendingOpenMap(workspaceId, userKey);
  if (convId in map) {
    delete map[convId];
    savePendingOpenMap(workspaceId, userKey, map);
  }
}

export function markConversationPendingUpload(workspaceId: string, userKey: string, convId: string): void {
  clearConversationPendingDelete(workspaceId, userKey, convId);
  const ids = loadPendingUploadIds(workspaceId, userKey);
  ids.add(convId);
  savePendingUploadIds(workspaceId, userKey, ids);
}

export function clearConversationPendingUpload(workspaceId: string, userKey: string, convId: string): void {
  const ids = loadPendingUploadIds(workspaceId, userKey);
  if (ids.delete(convId)) {
    savePendingUploadIds(workspaceId, userKey, ids);
  }
}

export function markConversationPendingDelete(workspaceId: string, userKey: string, convId: string): void {
  clearConversationPendingUpload(workspaceId, userKey, convId);
  clearConversationPendingOpen(workspaceId, userKey, convId);
  const ids = loadPendingDeleteIds(workspaceId, userKey);
  ids.add(convId);
  savePendingDeleteIds(workspaceId, userKey, ids);
}

export function clearConversationPendingDelete(workspaceId: string, userKey: string, convId: string): void {
  const ids = loadPendingDeleteIds(workspaceId, userKey);
  if (ids.delete(convId)) {
    savePendingDeleteIds(workspaceId, userKey, ids);
  }
}

export function normalizeConversationTimestamp(ts: number | undefined, fallback: number): number {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return fallback;
  return ts < 1_000_000_000_000 ? ts * 1000 : ts;
}

export function isConversationExpired(conv: AIConversation, now = Date.now()): boolean {
  const ref = normalizeConversationTimestamp(
    conv.lastOpenedAt || conv.updatedAt || conv.createdAt,
    now
  );
  return now - ref >= AI_CONVERSATION_RETENTION_MS;
}

export function getConversationDaysRemaining(conv: AIConversation, now = Date.now()): number {
  const ref = normalizeConversationTimestamp(
    conv.lastOpenedAt || conv.updatedAt || conv.createdAt,
    now
  );
  const remainingMs = AI_CONVERSATION_RETENTION_MS - (now - ref);
  if (remainingMs <= 0) return 0;
  return Math.ceil(remainingMs / (24 * 60 * 60 * 1000));
}

export function pruneAndSortConversations(
  list: AIConversation[],
  now = Date.now()
): { conversations: AIConversation[]; changed: boolean } {
  let changed = false;
  const dedup = new Map<string, AIConversation>();

  for (const item of list) {
    if (!item || !item.id || !Array.isArray(item.messages)) {
      changed = true;
      continue;
    }
    if (isConversationExpired(item, now)) {
      changed = true;
      continue;
    }
    const existing = dedup.get(item.id);
    if (!existing || (item.updatedAt || 0) >= (existing.updatedAt || 0)) {
      dedup.set(item.id, {
        ...item,
        createdAt: normalizeConversationTimestamp(item.createdAt, now),
        updatedAt: normalizeConversationTimestamp(item.updatedAt, now),
        lastOpenedAt: normalizeConversationTimestamp(item.lastOpenedAt || item.updatedAt, now),
      });
    } else {
      changed = true;
    }
  }

  const kept = Array.from(dedup.values());
  kept.sort((a, b) => {
    if (b.lastOpenedAt !== a.lastOpenedAt) return b.lastOpenedAt - a.lastOpenedAt;
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
    return a.id.localeCompare(b.id);
  });

  if (kept.length > MAX_LOCAL_CONVERSATIONS) {
    kept.length = MAX_LOCAL_CONVERSATIONS;
    changed = true;
  }

  return { conversations: kept, changed };
}

export function deriveConversationTitle(userPrompt: string, actionLabel?: string): string {
  const cleanPrompt = userPrompt.replace(/\s+/g, ' ').trim();
  if (actionLabel) {
    return actionLabel;
  }
  if (!cleanPrompt) return '新對話';
  return cleanPrompt.length > 36 ? `${cleanPrompt.slice(0, 36)}…` : cleanPrompt;
}

export function getConversationPreviewText(messages: AIChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || m.isWelcome || m.id === 'welcome' || m.id.startsWith('welcome-')) continue;
    const text = (m.content || '').replace(/[#*`>\-\[\]]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (text) {
      const prefix = m.images && m.images.length > 0 ? '[圖片] ' : '';
      const combined = `${prefix}${text}`;
      return combined.length > 64 ? `${combined.slice(0, 64)}…` : combined;
    }
    if (m.images && m.images.length > 0) {
      return `[圖片] 附帶 ${m.images.length} 張圖片`;
    }
  }
  return '尚無訊息預覽';
}

export function formatRelativeConversationTime(ts: number, now = Date.now()): string {
  const diffMs = Math.max(0, now - normalizeConversationTimestamp(ts, now));
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return '剛剛';
  if (mins < 60) return `${mins} 分鐘前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小時前`;
  const days = Math.floor(hours / 24);
  if (days < 14) return `${days} 天前`;
  return '即將清理';
}

export function loadLocalConversations(
  workspaceId: string,
  userKey = 'local',
  now = Date.now()
): AIConversation[] {
  if (typeof localStorage === 'undefined') return [];
  const key = getStorageKey(workspaceId, userKey);
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const { conversations, changed } = pruneAndSortConversations(parsed, now);
    if (changed) {
      saveLocalConversations(workspaceId, userKey, conversations);
    }
    return conversations;
  } catch {
    return [];
  }
}

export function saveLocalConversations(
  workspaceId: string,
  userKey: string,
  conversations: AIConversation[]
): void {
  if (typeof localStorage === 'undefined') return;
  const key = getStorageKey(workspaceId, userKey);
  try {
    localStorage.setItem(key, JSON.stringify(conversations));
  } catch {
    // 空間不足時嘗試裁減最舊的對話再寫入
    try {
      localStorage.setItem(key, JSON.stringify(conversations.slice(0, 30)));
    } catch {
      // 含多張附圖仍超額時，保留最新 6 筆完整對話，較舊對話僅保留文字以防止本地快取完全失效
      try {
        const trimmed = conversations.slice(0, 20).map((conv, idx) =>
          idx < 6
            ? conv
            : {
                ...conv,
                messages: conv.messages.map((m) =>
                  m.images && m.images.length > 0 ? { ...m, images: undefined } : m
                ),
              }
        );
        localStorage.setItem(key, JSON.stringify(trimmed));
      } catch {
        // ignore quota failure
      }
    }
  }
}

export function upsertLocalConversation(
  workspaceId: string,
  userKey: string,
  conv: AIConversation,
  now = Date.now()
): AIConversation[] {
  const existing = loadLocalConversations(workspaceId, userKey, now);
  const idx = existing.findIndex((c) => c.id === conv.id);
  const nextList = [...existing];
  if (idx >= 0) {
    nextList[idx] = {
      ...conv,
      createdAt: existing[idx].createdAt || conv.createdAt || now,
    };
  } else {
    nextList.unshift(conv);
  }
  const { conversations } = pruneAndSortConversations(nextList, now);
  saveLocalConversations(workspaceId, userKey, conversations);
  return conversations;
}

export function touchLocalConversationOpened(
  workspaceId: string,
  userKey: string,
  convId: string,
  now = Date.now()
): AIConversation[] {
  const existing = loadLocalConversations(workspaceId, userKey, now);
  const nextList = existing.map((c) => (c.id === convId ? { ...c, lastOpenedAt: now } : c));
  const { conversations } = pruneAndSortConversations(nextList, now);
  saveLocalConversations(workspaceId, userKey, conversations);
  return conversations;
}

export function deleteLocalConversation(
  workspaceId: string,
  userKey: string,
  convId: string,
  now = Date.now()
): AIConversation[] {
  clearConversationPendingUpload(workspaceId, userKey, convId);
  clearConversationPendingOpen(workspaceId, userKey, convId);
  const existing = loadLocalConversations(workspaceId, userKey, now);
  const nextList = existing.filter((c) => c.id !== convId);
  const { conversations } = pruneAndSortConversations(nextList, now);
  saveLocalConversations(workspaceId, userKey, conversations);
  return conversations;
}

export async function syncConversationsWithServer(
  workspaceId: string,
  userKey: string,
  hasAuthToken: boolean,
  now = Date.now()
): Promise<AIConversation[]> {
  const local = loadLocalConversations(workspaceId, userKey, now);
  if (!hasAuthToken || typeof ApiService?.listAIConversations !== 'function') {
    return local;
  }
  try {
    // 先補送先前離線未成功送達伺服器的刪除請求，避免已刪對話復活
    const pendingDeletes = loadPendingDeleteIds(workspaceId, userKey);
    if (pendingDeletes.size > 0 && typeof ApiService?.deleteAIConversation === 'function') {
      await Promise.all(
        Array.from(pendingDeletes).map((delId) =>
          ApiService.deleteAIConversation(workspaceId, delId)
            .then(() => {
              clearConversationPendingDelete(workspaceId, userKey, delId);
            })
            .catch(() => {})
        )
      );
    }

    // 補送先前離線或競態未送達的「已開啟」刷新請求，避免 14 天保留倒數被舊值覆蓋
    const pendingOpens = loadPendingOpenMap(workspaceId, userKey);
    const localOpenedFloor = new Map<string, number>();
    const pendingOpenEntries = Object.entries(pendingOpens);
    if (pendingOpenEntries.length > 0 && typeof ApiService?.markAIConversationOpened === 'function') {
      await Promise.all(
        pendingOpenEntries.map(async ([openId, openedAt]) => {
          if (pendingDeletes.has(openId) || now - openedAt >= AI_CONVERSATION_RETENTION_MS) {
            clearConversationPendingOpen(workspaceId, userKey, openId);
            return;
          }
          localOpenedFloor.set(openId, openedAt);
          try {
            const updated = await ApiService.markAIConversationOpened(workspaceId, openId);
            if (updated?.lastOpenedAt) {
              localOpenedFloor.set(
                openId,
                Math.max(openedAt, normalizeConversationTimestamp(updated.lastOpenedAt, openedAt))
              );
            }
            clearConversationPendingOpen(workspaceId, userKey, openId);
          } catch {
            // 保留在 pendingOpen 等待下次重試
          }
        })
      );
    }

    const remote = await ApiService.listAIConversations(workspaceId);
    const { conversations: remoteClean } = pruneAndSortConversations(remote, now);
    const pendingIds = loadPendingUploadIds(workspaceId, userKey);
    const stillPendingDeletes = loadPendingDeleteIds(workspaceId, userKey);

    const byId = new Map<string, AIConversation>();
    for (const c of remoteClean) {
      // 排除本次補刪或尚未補刪成功的對話，防止讀寫延遲造成剛刪對話復活
      if (pendingDeletes.has(c.id) || stillPendingDeletes.has(c.id)) continue;
      const openedFloor = localOpenedFloor.get(c.id);
      if (openedFloor && openedFloor > c.lastOpenedAt) {
        byId.set(c.id, { ...c, lastOpenedAt: openedFloor });
      } else {
        byId.set(c.id, c);
      }
    }

    // 僅補傳明確標記為 pendingUpload 的本地離線新/更新對話（絕不因遠端為空而復活他機已刪或伺服器過期對話）
    for (const c of local) {
      if (isConversationExpired(c, now)) continue;
      if (pendingDeletes.has(c.id) || stillPendingDeletes.has(c.id)) continue;
      if (!pendingIds.has(c.id)) continue;
      const remoteItem = byId.get(c.id);
      if (!remoteItem || c.updatedAt >= remoteItem.updatedAt) {
        byId.set(c.id, c);
        ApiService.saveAIConversation(workspaceId, c)
          .then(() => clearConversationPendingUpload(workspaceId, userKey, c.id))
          .catch(() => {});
      } else {
        clearConversationPendingUpload(workspaceId, userKey, c.id);
      }
    }

    const { conversations: merged } = pruneAndSortConversations(Array.from(byId.values()), now);
    saveLocalConversations(workspaceId, userKey, merged);
    return merged;
  } catch {
    return local;
  }
}
