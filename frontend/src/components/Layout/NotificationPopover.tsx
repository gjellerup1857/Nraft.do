import { h, Fragment } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { NotificationItem } from '../../types';
import { currentWorkspaceId, token } from '../../state/auth';
import { workspaceMeta } from '../../state/docs';
import {
  activeTaskInboxDocId,
  activeView,
  isSharedDocView,
  requestJumpToBlock,
  sidebarCollapsed,
  isMobile,
} from '../../state/ui';
import {
  notificationsList,
  unreadNotificationCount,
  activeReminderBanner,
  fetchWorkspaceNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  dismissReminderBanner,
} from '../../state/notifications';

function formatNotificationTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (sameDay) return `今天 ${hh}:${mm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

export function navigateFromNotification(
  item: NotificationItem,
  onSelectDoc?: (docId: string) => void
): void {
  const docId = item.docId;
  if (!docId) return;

  const metaEntry = workspaceMeta.value?.docMeta?.[docId];
  const isStandaloneTask =
    item.blockId === '__doc__' || Boolean(metaEntry?.isTask);

  if (isStandaloneTask) {
    activeTaskInboxDocId.value = docId;
    if (!isMobile.value) {
      sidebarCollapsed.value = true;
    }
    activeView.value = 'tasks';
    return;
  }

  if (item.blockId) {
    requestJumpToBlock(docId, item.blockId);
  }
  if (onSelectDoc) {
    onSelectDoc(docId);
  }
  activeView.value = 'editor';
}

interface NotificationBellProps {
  onSelectDoc?: (docId: string) => void;
}

export function NotificationBell({ onSelectDoc }: NotificationBellProps) {
  const [isOpen, setIsOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const items = notificationsList.value;
  const unreadCount = unreadNotificationCount.value;
  const wsId = currentWorkspaceId.value;

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [isOpen]);

  const handleToggle = () => {
    const next = !isOpen;
    setIsOpen(next);
    if (next && token.value && wsId && !isSharedDocView.value) {
      void fetchWorkspaceNotifications(wsId);
    }
  };

  const handleItemClick = async (item: NotificationItem) => {
    setIsOpen(false);
    if (!item.readAt || item.readAt <= 0) {
      await markNotificationRead(wsId, item.id);
    }
    navigateFromNotification(item, onSelectDoc);
  };

  const handleMarkAllRead = async (e: MouseEvent) => {
    e.stopPropagation();
    await markAllNotificationsRead(wsId);
  };

  return (
    <div ref={wrapRef} class="nraft-notification-wrap">
      <button
        type="button"
        class={`nui-header-icon-circle-btn nraft-tabbar__icon-btn nraft-notification-bell-btn ${isOpen ? 'active' : ''}`}
        title="通知與更新"
        aria-label={unreadCount > 0 ? `通知與更新（${unreadCount} 則未讀）` : '通知與更新'}
        aria-expanded={isOpen}
        aria-haspopup="true"
        data-testid="notification-bell-btn"
        onClick={handleToggle}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
        {unreadCount > 0 && (
          <span class="nraft-notification-badge" data-testid="notification-unread-badge">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <div
          class="nraft-notification-popover"
          role="dialog"
          aria-label="站內通知中心"
          data-testid="notification-popover"
        >
          <div class="nraft-notification-popover__header">
            <span class="nraft-notification-popover__title">
              通知中心{unreadCount > 0 ? ` (${unreadCount})` : ''}
            </span>
            {unreadCount > 0 && (
              <button
                type="button"
                class="nraft-notification-popover__mark-all"
                data-testid="notifications-mark-all-read-btn"
                onClick={(e) => {
                  void handleMarkAllRead(e as any);
                }}
              >
                全部標記已讀
              </button>
            )}
          </div>

          <div class="nraft-notification-popover__list">
            {items.length > 0 ? (
              items.map((item) => {
                const isUnread = !item.readAt || item.readAt <= 0;
                const title =
                  item.payload?.title ||
                  (item.kind === 'task_reminder'
                    ? '任務到期提醒'
                    : item.kind === 'comment_mention'
                    ? '評論提及'
                    : '文件共享通知');
                const body = item.payload?.content || item.payload?.message || '';
                const dateMeta = item.payload?.dueIso || item.payload?.scheduledIso || '';
                return (
                  <button
                    key={item.id}
                    type="button"
                    class={`nraft-notification-item ${isUnread ? 'nraft-notification-item--unread' : ''}`}
                    data-testid={`notification-item-${item.id}`}
                    onClick={() => {
                      void handleItemClick(item);
                    }}
                  >
                    <span class="nraft-notification-item__icon" aria-hidden="true">
                      {item.kind === 'task_reminder' ? (
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                          <circle cx="12" cy="13" r="8" />
                          <path d="M12 9v4l2 2" />
                          <path d="M5 3 2 6" />
                          <path d="m22 6-3-3" />
                        </svg>
                      ) : (
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                        </svg>
                      )}
                    </span>
                    <div class="nraft-notification-item__body">
                      <div class="nraft-notification-item__title-row">
                        <span class="nraft-notification-item__title">{title}</span>
                        {isUnread && <span class="nraft-notification-item__dot" aria-label="未讀" />}
                      </div>
                      {body && <div class="nraft-notification-item__content">{body}</div>}
                      <div class="nraft-notification-item__meta">
                        {dateMeta && <span class="nraft-notification-item__date">{dateMeta}</span>}
                        <span>{formatNotificationTime(item.createdAt)}</span>
                      </div>
                    </div>
                  </button>
                );
              })
            ) : (
              <div class="nraft-notification-popover__empty" data-testid="notification-empty-state">
                目前尚無新通知
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

interface TaskReminderBannerProps {
  onSelectDoc?: (docId: string) => void;
}

export function TaskReminderBanner({ onSelectDoc }: TaskReminderBannerProps) {
  const banner = activeReminderBanner.value;
  if (!banner) return null;

  const wsId = currentWorkspaceId.value;
  const title = banner.payload?.title || '任務到期提醒';
  const content = banner.payload?.content || banner.payload?.message || '';
  const dateTag = banner.payload?.dueIso || banner.payload?.scheduledIso || '';

  return (
    <div
      class="nraft-reminder-banner"
      role="status"
      aria-live="polite"
      data-testid="task-reminder-banner"
    >
      <span class="nraft-reminder-banner__icon" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="13" r="8" />
          <path d="M12 9v4l2 2" />
          <path d="M5 3 2 6" />
          <path d="m22 6-3-3" />
        </svg>
      </span>
      <div class="nraft-reminder-banner__body">
        <div class="nraft-reminder-banner__label">
          任務到期提醒{dateTag ? ` · ${dateTag}` : ''}
        </div>
        <div class="nraft-reminder-banner__title">{title}</div>
        {content && content !== title && (
          <div class="nraft-reminder-banner__content">{content}</div>
        )}
      </div>
      <div class="nraft-reminder-banner__actions">
        <Fragment>
          {banner.docId && (
            <button
              type="button"
              class="nraft-reminder-banner__view-btn"
              data-testid="reminder-banner-view-btn"
              onClick={() => {
                void markNotificationRead(wsId, banner.id);
                dismissReminderBanner();
                navigateFromNotification(banner, onSelectDoc);
              }}
            >
              查看
            </button>
          )}
          <button
            type="button"
            class="nraft-reminder-banner__close-btn"
            data-testid="reminder-banner-dismiss-btn"
            aria-label="關閉到期提醒"
            title="關閉"
            onClick={() => dismissReminderBanner()}
          >
            ✕
          </button>
        </Fragment>
      </div>
    </div>
  );
}
