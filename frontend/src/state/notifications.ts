import { signal } from '@preact/signals';
import { NotificationItem } from '../types';
import { ApiService } from '../services/api';

export const notificationsList = signal<NotificationItem[]>([]);
export const unreadNotificationCount = signal<number>(0);
export const activeReminderBanner = signal<NotificationItem | null>(null);

const seenReminderBannerIds = new Set<string>();

export function resetNotificationsState(): void {
  notificationsList.value = [];
  unreadNotificationCount.value = 0;
  activeReminderBanner.value = null;
  seenReminderBannerIds.clear();
}

export function dismissReminderBanner(): void {
  const cur = activeReminderBanner.value;
  if (cur?.id) {
    seenReminderBannerIds.add(cur.id);
  }
  activeReminderBanner.value = null;
}

export async function fetchWorkspaceNotifications(
  workspaceId: string,
  options?: { limit?: number; unreadOnly?: boolean }
): Promise<{ notifications: NotificationItem[]; unreadCount: number } | null> {
  if (!workspaceId || typeof ApiService.getNotifications !== 'function') {
    return null;
  }
  try {
    const res = await ApiService.getNotifications(workspaceId, {
      limit: options?.limit ?? 50,
      unreadOnly: options?.unreadOnly ?? false,
    });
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
  }
}

export async function markNotificationRead(workspaceId: string, notificationId: string): Promise<void> {
  if (!notificationId) return;
  const now = Date.now();
  const prevList = notificationsList.value;
  const target = prevList.find((n) => n.id === notificationId);
  const wasUnread = Boolean(target && (!target.readAt || target.readAt <= 0));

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
    if (typeof res?.unreadCount === 'number') {
      unreadNotificationCount.value = res.unreadCount;
    }
  } catch {
    // 靜默容錯，避免離線或測試環境報錯
  }
}

export async function markAllNotificationsRead(workspaceId: string): Promise<void> {
  const now = Date.now();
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
    if (typeof res?.unreadCount === 'number') {
      unreadNotificationCount.value = res.unreadCount;
    }
  } catch {
    // 靜默容錯
  }
}
