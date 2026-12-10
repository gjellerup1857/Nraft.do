import { signal } from '@preact/signals';
import { BlockCommentItem, NotificationItem, ReminderItem, ReminderPreset } from '../types';
import { ApiService } from '../services/api';
import { currentWorkspaceId, token } from './auth';

export const notificationsList = signal<NotificationItem[]>([]);
export const unreadNotificationCount = signal<number>(0);
export const activeReminderBanner = signal<NotificationItem | null>(null);
export const remindersList = signal<ReminderItem[]>([]);
export const notificationsLoading = signal<boolean>(false);
export const remindersLoading = signal<boolean>(false);

export interface NotificationCenterCommand {
  open: boolean;
  tab?: 'activity' | 'reminders';
  view?: 'list' | 'create_reminder';
  focusDocId?: string;
  focusBlockId?: string;
  seq: number;
}

export interface CommentSyncEvent {
  type: 'deleted' | 'added';
  docId: string;
  blockId: string;
  commentId: string;
  comment?: BlockCommentItem;
  seq: number;
}

export const notificationCenterCommand = signal<NotificationCenterCommand | null>(null);
export const commentSyncEvent = signal<CommentSyncEvent | null>(null);

const seenReminderBannerIds = new Set<string>();
let commandSeq = 0;
let commentSyncSeq = 0;
let notificationsEpoch = 0;
let notificationsResetEpoch = 0;
let notifFetchSeq = 0;
let reminderFetchSeq = 0;

function isSameActiveWorkspaceSession(workspaceId: string): boolean {
  return Boolean(workspaceId) && currentWorkspaceId.value === workspaceId && Boolean(token.value);
}

export function resetNotificationsState(): void {
  notificationsEpoch += 1;
  notificationsResetEpoch += 1;
  notifFetchSeq += 1;
  reminderFetchSeq += 1;
  notificationsList.value = [];
  unreadNotificationCount.value = 0;
  activeReminderBanner.value = null;
  remindersList.value = [];
  notificationsLoading.value = false;
  remindersLoading.value = false;
  notificationCenterCommand.value = null;
  commentSyncEvent.value = null;
  seenReminderBannerIds.clear();
}

export function openNotificationCenter(options?: {
  tab?: 'activity' | 'reminders';
  view?: 'list' | 'create_reminder';
  focusDocId?: string;
  focusBlockId?: string;
}): void {
  commandSeq += 1;
  notificationCenterCommand.value = {
    open: true,
    tab: options?.tab ?? 'activity',
    view: options?.view ?? 'list',
    focusDocId: options?.focusDocId,
    focusBlockId: options?.focusBlockId,
    seq: commandSeq,
  };
}

export function dismissReminderBanner(): void {
  const cur = activeReminderBanner.value;
  if (cur?.id) {
    seenReminderBannerIds.add(cur.id);
  }
  activeReminderBanner.value = null;
}

export function resolveNotificationReminderTime(
  preset: ReminderPreset,
  customDatetimeLocal?: string,
  now = new Date()
): number {
  if (preset === 'later') {
    return now.getTime() + 60 * 60 * 1000;
  }
  if (preset === 'today_later') {
    const target = new Date(now.getTime());
    if (target.getHours() >= 17) {
      target.setHours(target.getHours() + 3, target.getMinutes(), 0, 0);
    } else {
      target.setHours(18, 0, 0, 0);
    }
    return target.getTime();
  }
  if (preset === 'tomorrow_morning') {
    const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0);
    return target.getTime();
  }
  if (preset === 'next_week') {
    const day = now.getDay();
    const daysUntilNextMon = day === 0 ? 1 : 8 - day;
    const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysUntilNextMon, 9, 0, 0, 0);
    return target.getTime();
  }
  if (preset === 'custom' && customDatetimeLocal) {
    const parsed = new Date(customDatetimeLocal);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.getTime();
    }
  }
  return now.getTime() + 60 * 60 * 1000;
}

export async function fetchWorkspaceNotifications(
  workspaceId: string,
  options?: { limit?: number; unreadOnly?: boolean }
): Promise<{ notifications: NotificationItem[]; unreadCount: number } | null> {
  if (!isSameActiveWorkspaceSession(workspaceId) || typeof ApiService.getNotifications !== 'function') {
    return null;
  }
  const epoch = notificationsEpoch;
  const seq = ++notifFetchSeq;
  notificationsLoading.value = true;
  try {
    const res = await ApiService.getNotifications(workspaceId, {
      limit: options?.limit ?? 50,
      unreadOnly: options?.unreadOnly ?? false,
    });
    if (
      epoch !== notificationsEpoch ||
      seq !== notifFetchSeq ||
      currentWorkspaceId.value !== workspaceId ||
      !token.value
    ) {
      return null;
    }
    const list = Array.isArray(res?.notifications) ? res.notifications : [];
    const unreadCount =
      typeof res?.unreadCount === 'number'
        ? res.unreadCount
        : list.filter((n) => !n.readAt || n.readAt <= 0).length;

    notificationsList.value = list;
    unreadNotificationCount.value = unreadCount;

    // 偵測新抵達的未讀到期提醒，推送輕量站內浮動橫幅（同一 id 不重複打擾）
    const nextUnreadReminder = list.find(
      (n) =>
        n.kind === 'task_reminder' &&
        (!n.readAt || n.readAt <= 0) &&
        !seenReminderBannerIds.has(n.id)
    );
    if (nextUnreadReminder) {
      seenReminderBannerIds.add(nextUnreadReminder.id);
      activeReminderBanner.value = nextUnreadReminder;
    }

    return { notifications: list, unreadCount };
  } catch {
    return null;
  } finally {
    if (seq === notifFetchSeq) {
      notificationsLoading.value = false;
    }
  }
}

export async function fetchWorkspaceReminders(
  workspaceId: string
): Promise<ReminderItem[] | null> {
  if (!isSameActiveWorkspaceSession(workspaceId) || typeof ApiService.getReminders !== 'function') {
    return null;
  }
  const epoch = notificationsEpoch;
  const seq = ++reminderFetchSeq;
  remindersLoading.value = true;
  try {
    const res = await ApiService.getReminders(workspaceId, { includeResolved: true });
    if (
      epoch !== notificationsEpoch ||
      seq !== reminderFetchSeq ||
      currentWorkspaceId.value !== workspaceId ||
      !token.value
    ) {
      return null;
    }
    const list = Array.isArray(res?.reminders) ? res.reminders : [];
    remindersList.value = list;
    return list;
  } catch {
    return null;
  } finally {
    if (seq === reminderFetchSeq) {
      remindersLoading.value = false;
    }
  }
}

export async function createWorkspaceReminder(
  workspaceId: string,
  payload: {
    title: string;
    preset: ReminderPreset;
    reminderAt: number;
    docId?: string;
    blockId?: string;
    docTitle?: string;
  }
): Promise<ReminderItem> {
  const startResetEpoch = notificationsResetEpoch;
  notificationsEpoch += 1;
  const res = await ApiService.createReminder(workspaceId, payload);
  const created = res.reminder;
  if (startResetEpoch === notificationsResetEpoch && isSameActiveWorkspaceSession(workspaceId)) {
    notificationsEpoch += 1;
    remindersList.value = [created, ...remindersList.value.filter((r) => r.id !== created.id)];
  }
  return created;
}

export async function toggleReminderResolved(
  workspaceId: string,
  reminder: ReminderItem,
  resolved: boolean
): Promise<void> {
  const now = Date.now();
  const prev = remindersList.value;
  const startResetEpoch = notificationsResetEpoch;
  notificationsEpoch += 1;

  // 樂觀更新清單狀態
  remindersList.value = prev.map((item) =>
    item.id === reminder.id ? { ...item, resolvedAt: resolved ? now : 0, updatedAt: now } : item
  );

  try {
    if (reminder.source === 'task' && reminder.docId && reminder.blockId) {
      await ApiService.patchWorkspaceTask(workspaceId, reminder.docId, reminder.blockId, {
        status: resolved ? 'done' : 'todo',
      });
    } else {
      const res = await ApiService.patchReminder(workspaceId, reminder.id, { resolved });
      if (startResetEpoch !== notificationsResetEpoch || !isSameActiveWorkspaceSession(workspaceId)) {
        return;
      }
      if (reminder.source === 'block' && resolved) {
        remindersList.value = remindersList.value.filter((item) => item.id !== reminder.id);
      } else if (res?.reminder) {
        remindersList.value = remindersList.value.map((item) =>
          item.id === reminder.id ? { ...item, ...res.reminder } : item
        );
      }
    }
  } catch (err) {
    // 失敗回滾（僅限未切換工作區／未重置時回滾）
    if (startResetEpoch === notificationsResetEpoch && isSameActiveWorkspaceSession(workspaceId)) {
      notificationsEpoch += 1;
      remindersList.value = prev;
    }
    throw err;
  }
}

export async function deleteWorkspaceReminder(
  workspaceId: string,
  reminder: ReminderItem
): Promise<void> {
  const prev = remindersList.value;
  const startResetEpoch = notificationsResetEpoch;
  notificationsEpoch += 1;
  remindersList.value = prev.filter((item) => item.id !== reminder.id);
  try {
    if (reminder.source === 'custom') {
      await ApiService.deleteReminder(workspaceId, reminder.id);
    } else if (reminder.source === 'block') {
      await ApiService.patchReminder(workspaceId, reminder.id, { resolved: true });
    } else if (reminder.source === 'task' && reminder.docId && reminder.blockId) {
      await ApiService.patchWorkspaceTask(workspaceId, reminder.docId, reminder.blockId, {
        reminderAt: 0,
      });
    }
  } catch (err) {
    if (startResetEpoch === notificationsResetEpoch && isSameActiveWorkspaceSession(workspaceId)) {
      notificationsEpoch += 1;
      remindersList.value = prev;
    }
    throw err;
  }
}

export function pushLocalCommentNotification(params: {
  docId: string;
  docTitle: string;
  blockId: string;
  blockType?: string;
  userEmail?: string;
  comment: BlockCommentItem;
}): void {
  const id = `cmtnotif::${params.docId}::${params.blockId}::${params.comment.id}`;
  const author = params.comment.author || '使用者';
  const item: NotificationItem = {
    id,
    userEmail: params.userEmail || '',
    kind: 'comment',
    docId: params.docId,
    blockId: params.blockId,
    actor: author,
    payload: {
      commentId: params.comment.id,
      author,
      content: params.comment.content,
      quote: params.comment.quote || '',
      docTitle: params.docTitle || '無標題頁面',
      blockType: params.blockType || 'paragraph',
      title: `${author} 發表了評論`,
      message: params.comment.content,
    },
    readAt: 0,
    createdAt: params.comment.createdAt || Date.now(),
  };

  notificationsEpoch += 1;
  const exists = notificationsList.value.some((n) => n.id === id);
  notificationsList.value = [item, ...notificationsList.value.filter((n) => n.id !== id)];
  if (!exists) {
    unreadNotificationCount.value = unreadNotificationCount.value + 1;
  }
}

export function syncLocalCommentRemoved(docId: string, blockId: string, commentId: string): void {
  const targetId = `cmtnotif::${docId}::${blockId}::${commentId}`;
  const target = notificationsList.value.find(
    (n) =>
      n.id === targetId ||
      (n.kind === 'comment' &&
        n.docId === docId &&
        n.blockId === blockId &&
        n.payload?.commentId === commentId)
  );
  if (!target) return;
  notificationsEpoch += 1;
  const wasUnread = !target.readAt || target.readAt <= 0;
  notificationsList.value = notificationsList.value.filter((n) => n.id !== target.id);
  if (wasUnread) {
    unreadNotificationCount.value = Math.max(0, unreadNotificationCount.value - 1);
  }
}

export function syncLocalBlockCommentsRemoved(
  docId: string,
  blockId: string,
  commentIds: string[]
): void {
  if (!commentIds.length) return;
  const idSet = new Set(commentIds);
  const fullIdSet = new Set(commentIds.map((cid) => `cmtnotif::${docId}::${blockId}::${cid}`));
  let removedUnread = 0;
  const nextList = notificationsList.value.filter((n) => {
    const matched =
      fullIdSet.has(n.id) ||
      (n.kind === 'comment' &&
        n.docId === docId &&
        n.blockId === blockId &&
        typeof n.payload?.commentId === 'string' &&
        idSet.has(n.payload.commentId));
    if (matched) {
      if (!n.readAt || n.readAt <= 0) removedUnread += 1;
      return false;
    }
    return true;
  });
  if (nextList.length !== notificationsList.value.length) {
    notificationsEpoch += 1;
    notificationsList.value = nextList;
    if (removedUnread > 0) {
      unreadNotificationCount.value = Math.max(0, unreadNotificationCount.value - removedUnread);
    }
  }
}

export function syncLocalBlockCommentsResolved(
  docId: string,
  blockId: string,
  commentIds: string[],
  resolvedAt: number
): void {
  if (!commentIds.length) return;
  const idSet = new Set(commentIds);
  const fullIdSet = new Set(commentIds.map((cid) => `cmtnotif::${docId}::${blockId}::${cid}`));
  let newlyRead = 0;
  let changed = false;
  const nextList = notificationsList.value.map((n) => {
    const matched =
      fullIdSet.has(n.id) ||
      (n.kind === 'comment' &&
        n.docId === docId &&
        n.blockId === blockId &&
        typeof n.payload?.commentId === 'string' &&
        idSet.has(n.payload.commentId));
    if (!matched) return n;
    changed = true;
    const wasUnread = !n.readAt || n.readAt <= 0;
    if (wasUnread && resolvedAt > 0) newlyRead += 1;
    return {
      ...n,
      readAt: resolvedAt > 0 ? n.readAt || resolvedAt : n.readAt,
      payload: {
        ...(n.payload || {}),
        resolvedAt,
      },
    };
  });
  if (changed) {
    notificationsEpoch += 1;
    notificationsList.value = nextList;
    if (newlyRead > 0) {
      unreadNotificationCount.value = Math.max(0, unreadNotificationCount.value - newlyRead);
    }
  }
}

export function syncLocalCommentReopened(
  docId: string,
  blockId: string,
  commentId: string
): void {
  syncLocalBlockCommentsResolved(docId, blockId, [commentId], 0);
}

export async function deleteCommentNotification(
  workspaceId: string,
  item: NotificationItem
): Promise<void> {
  const prevList = notificationsList.value;
  const prevUnread = unreadNotificationCount.value;
  const wasUnread = !item.readAt || item.readAt <= 0;
  const startResetEpoch = notificationsResetEpoch;
  const opEpoch = ++notificationsEpoch;

  notificationsList.value = prevList.filter((n) => n.id !== item.id);
  if (wasUnread) {
    unreadNotificationCount.value = Math.max(0, prevUnread - 1);
  }

  try {
    const res = await ApiService.deleteNotification(workspaceId, item.id);
    if (startResetEpoch !== notificationsResetEpoch || !isSameActiveWorkspaceSession(workspaceId)) {
      return;
    }
    if (opEpoch === notificationsEpoch && typeof res?.unreadCount === 'number') {
      unreadNotificationCount.value = res.unreadCount;
    }
    const delInfo = res?.deletedComment || (
      item.kind === 'comment' && item.docId && item.blockId && item.payload?.commentId
        ? { docId: item.docId, blockId: item.blockId, commentId: String(item.payload.commentId) }
        : undefined
    );
    if (delInfo) {
      commentSyncSeq += 1;
      commentSyncEvent.value = {
        type: 'deleted',
        docId: delInfo.docId,
        blockId: delInfo.blockId,
        commentId: delInfo.commentId,
        seq: commentSyncSeq,
      };
    }
  } catch (err) {
    if (startResetEpoch === notificationsResetEpoch && isSameActiveWorkspaceSession(workspaceId)) {
      notificationsEpoch += 1;
      notificationsList.value = prevList;
      unreadNotificationCount.value = prevUnread;
    }
    throw err;
  }
}

export async function replyCommentNotification(
  workspaceId: string,
  item: NotificationItem,
  content: string
): Promise<void> {
  const cleaned = content.trim();
  if (!cleaned || !item.docId || !item.blockId) return;
  const startResetEpoch = notificationsResetEpoch;
  const res = await ApiService.createBlockComment(workspaceId, {
    docId: item.docId,
    blockId: item.blockId,
    content: cleaned,
    quote: typeof item.payload?.quote === 'string' ? item.payload.quote : undefined,
  });
  if (startResetEpoch !== notificationsResetEpoch || !isSameActiveWorkspaceSession(workspaceId)) {
    return;
  }
  if (res.notification) {
    notificationsEpoch += 1;
    const createdNotif = res.notification;
    const exists = notificationsList.value.some((n) => n.id === createdNotif.id);
    notificationsList.value = [
      createdNotif,
      ...notificationsList.value.filter((n) => n.id !== createdNotif.id),
    ];
    if (!exists && (!createdNotif.readAt || createdNotif.readAt <= 0)) {
      unreadNotificationCount.value += 1;
    }
  }
  if (res.comment) {
    commentSyncSeq += 1;
    commentSyncEvent.value = {
      type: 'added',
      docId: item.docId,
      blockId: item.blockId,
      commentId: res.comment.id,
      comment: res.comment,
      seq: commentSyncSeq,
    };
  }
}

export async function markNotificationRead(workspaceId: string, notificationId: string): Promise<void> {
  if (!notificationId) return;
  const now = Date.now();
  const prevList = notificationsList.value;
  const target = prevList.find((n) => n.id === notificationId);
  const wasUnread = Boolean(target && (!target.readAt || target.readAt <= 0));
  const opEpoch = ++notificationsEpoch;

  if (wasUnread) {
    notificationsList.value = prevList.map((n) =>
      n.id === notificationId ? { ...n, readAt: now } : n
    );
    unreadNotificationCount.value = Math.max(0, unreadNotificationCount.value - 1);
  }
  if (activeReminderBanner.value?.id === notificationId) {
    activeReminderBanner.value = null;
  }

  if (!workspaceId || typeof ApiService.markNotificationsRead !== 'function') {
    return;
  }
  try {
    const res = await ApiService.markNotificationsRead(workspaceId, { ids: [notificationId] });
    if (
      opEpoch === notificationsEpoch &&
      isSameActiveWorkspaceSession(workspaceId) &&
      typeof res?.unreadCount === 'number'
    ) {
      unreadNotificationCount.value = res.unreadCount;
    }
  } catch {
    // 靜默容錯，避免離線或測試環境報錯
  }
}

export async function markAllNotificationsRead(workspaceId: string): Promise<void> {
  const now = Date.now();
  const opEpoch = ++notificationsEpoch;
  notificationsList.value = notificationsList.value.map((n) =>
    !n.readAt || n.readAt <= 0 ? { ...n, readAt: now } : n
  );
  unreadNotificationCount.value = 0;
  activeReminderBanner.value = null;

  if (!workspaceId || typeof ApiService.markNotificationsRead !== 'function') {
    return;
  }
  try {
    const res = await ApiService.markNotificationsRead(workspaceId, { all: true });
    if (
      opEpoch === notificationsEpoch &&
      isSameActiveWorkspaceSession(workspaceId) &&
      typeof res?.unreadCount === 'number'
    ) {
      unreadNotificationCount.value = res.unreadCount;
    }
  } catch {
    // 靜默容錯
  }
}
