import { h, Fragment } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { NotificationItem, ReminderItem, ReminderPreset } from '../../types';
import { currentWorkspaceId, token } from '../../state/auth';
import { currentDoc, workspaceMeta } from '../../state/docs';
import {
  activeTaskInboxDocId,
  activeView,
  isSharedDocView,
  requestJumpToBlock,
  sidebarCollapsed,
  isMobile,
  toastMessage,
} from '../../state/ui';
import {
  notificationsList,
  unreadNotificationCount,
  activeReminderBanner,
  remindersList,
  notificationsLoading,
  notificationCenterCommand,
  fetchWorkspaceNotifications,
  fetchWorkspaceReminders,
  createWorkspaceReminder,
  toggleReminderResolved,
  deleteWorkspaceReminder,
  deleteCommentNotification,
  replyCommentNotification,
  markNotificationRead,
  markAllNotificationsRead,
  dismissReminderBanner,
  resolveNotificationReminderTime,
} from '../../state/notifications';
import { toDatetimeLocalValue } from '../../utils/taskOverdue';

function formatNotificationTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  if (diffMs >= 0 && diffMs < 60 * 1000) return '剛剛';
  if (diffMs >= 0 && diffMs < 60 * 60 * 1000) {
    return `${Math.floor(diffMs / 60000)} 分鐘前`;
  }
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (sameDay) return `今天 ${hh}:${mm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

function formatReminderSchedule(ts?: number): { label: string; isPast: boolean } {
  if (!ts || !Number.isFinite(ts) || ts <= 0) {
    return { label: '稍後提醒', isPast: false };
  }
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return { label: '稍後提醒', isPast: false };
  const now = new Date();
  const isPast = ts < now.getTime();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const isTomorrow =
    d.getFullYear() === tomorrow.getFullYear() &&
    d.getMonth() === tomorrow.getMonth() &&
    d.getDate() === tomorrow.getDate();
  if (sameDay) return { label: `今天 ${hh}:${mm}`, isPast };
  if (isTomorrow) return { label: `明天 ${hh}:${mm}`, isPast };
  return { label: `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm}`, isPast };
}

const REMINDER_PRESET_OPTIONS: Array<{
  value: ReminderPreset;
  label: string;
  hint: (now: Date) => string;
}> = [
  {
    value: 'later',
    label: '稍後提醒',
    hint: (now) => {
      const t = new Date(resolveNotificationReminderTime('later', undefined, now));
      return `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
    },
  },
  {
    value: 'today_later',
    label: '今天稍晚',
    hint: (now) => {
      const t = new Date(resolveNotificationReminderTime('today_later', undefined, now));
      return `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
    },
  },
  {
    value: 'tomorrow_morning',
    label: '明天上午',
    hint: () => '09:00',
  },
  {
    value: 'next_week',
    label: '下週一',
    hint: (now) => {
      const t = new Date(resolveNotificationReminderTime('next_week', undefined, now));
      return `${t.getMonth() + 1}/${t.getDate()} 09:00`;
    },
  },
  {
    value: 'custom',
    label: '自訂時間…',
    hint: () => '選擇日期',
  },
];

export function navigateFromNotification(
  item: Pick<NotificationItem, 'docId' | 'blockId'>,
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
  const [activeTab, setActiveTab] = useState<'activity' | 'reminders'>('activity');
  const [viewMode, setViewMode] = useState<'list' | 'create_reminder'>('list');
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showResolvedReminders, setShowResolvedReminders] = useState(false);
  const [showActivityGuide, setShowActivityGuide] = useState(false);
  const [showReminderGuide, setShowReminderGuide] = useState(false);

  // 建立提醒表單狀態（對齊圖片 4）
  const [reminderTitle, setReminderTitle] = useState('');
  const [reminderPreset, setReminderPreset] = useState<ReminderPreset>('later');
  const [customReminderLocal, setCustomReminderLocal] = useState('');
  const [showPresetDropdown, setShowPresetDropdown] = useState(false);
  const [submittingReminder, setSubmittingReminder] = useState(false);

  // 活動紀錄內聚焦指定區塊評論／行內回覆狀態（對齊圖片 5 遷移至通知中心）
  const [focusFilter, setFocusFilter] = useState<{ docId?: string; blockId?: string } | null>(null);
  const [replyingNotifId, setReplyingNotifId] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [submittingReply, setSubmittingReply] = useState(false);

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const createInputRef = useRef<HTMLInputElement | null>(null);
  const lastCommandSeqRef = useRef<number>(0);

  const items = notificationsList.value;
  const unreadCount = unreadNotificationCount.value;
  const reminders = remindersList.value;
  const isLoading = notificationsLoading.value;
  const wsId = currentWorkspaceId.value;
  const command = notificationCenterCommand.value;

  const refreshAll = (targetWsId: string) => {
    if (!token.value || !targetWsId || isSharedDocView.value) return;
    void fetchWorkspaceNotifications(targetWsId);
    void fetchWorkspaceReminders(targetWsId);
  };

  // 接收來自連結卡片「N 則評論」或資訊面板的外部喚起指令
  useEffect(() => {
    if (!command || command.seq === lastCommandSeqRef.current) return;
    lastCommandSeqRef.current = command.seq;
    if (command.open) {
      setIsOpen(true);
      setActiveTab(command.tab || 'activity');
      setViewMode(command.view || 'list');
      setShowMoreMenu(false);
      setShowActivityGuide(false);
      setShowReminderGuide(false);
      if (command.focusDocId || command.focusBlockId) {
        setFocusFilter({ docId: command.focusDocId, blockId: command.focusBlockId });
      } else {
        setFocusFilter(null);
      }
      refreshAll(wsId);
    }
  }, [command, wsId]);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (wrapRef.current && !wrapRef.current.contains(target)) {
        setIsOpen(false);
        setShowMoreMenu(false);
        setShowPresetDropdown(false);
        return;
      }
      if (showMoreMenu && moreMenuRef.current && !moreMenuRef.current.contains(target)) {
        setShowMoreMenu(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showMoreMenu) {
          setShowMoreMenu(false);
          return;
        }
        if (showPresetDropdown) {
          setShowPresetDropdown(false);
          return;
        }
        if (viewMode === 'create_reminder') {
          setViewMode('list');
          return;
        }
        setIsOpen(false);
      }
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [isOpen, showMoreMenu, showPresetDropdown, viewMode]);

  useEffect(() => {
    if (isOpen && viewMode === 'create_reminder') {
      requestAnimationFrame(() => createInputRef.current?.focus());
    }
  }, [isOpen, viewMode]);

  const activeReminders = useMemo(
    () => reminders.filter((r) => !r.resolvedAt || r.resolvedAt <= 0),
    [reminders]
  );
  const resolvedReminders = useMemo(
    () => reminders.filter((r) => Boolean(r.resolvedAt && r.resolvedAt > 0)),
    [reminders]
  );

  const displayedNotifications = useMemo(() => {
    if (!focusFilter?.blockId && !focusFilter?.docId) return items;
    const matched = items.filter((n) => {
      if (focusFilter.blockId && n.blockId !== focusFilter.blockId) return false;
      if (focusFilter.docId && n.docId !== focusFilter.docId) return false;
      return true;
    });
    return matched.length > 0 ? matched : items;
  }, [items, focusFilter]);

  const isFilteredByFocus = Boolean(
    focusFilter &&
      (focusFilter.blockId || focusFilter.docId) &&
      items.some(
        (n) =>
          (!focusFilter.blockId || n.blockId === focusFilter.blockId) &&
          (!focusFilter.docId || n.docId === focusFilter.docId)
      )
  );

  const handleToggle = () => {
    const next = !isOpen;
    setIsOpen(next);
    setShowMoreMenu(false);
    setShowPresetDropdown(false);
    if (next) {
      setViewMode('list');
      setFocusFilter(null);
      refreshAll(wsId);
    }
  };

  const handleItemClick = async (item: NotificationItem) => {
    setIsOpen(false);
    setShowMoreMenu(false);
    if (!item.readAt || item.readAt <= 0) {
      await markNotificationRead(wsId, item.id);
    }
    navigateFromNotification(item, onSelectDoc);
  };

  const handleMarkAllRead = async (e: MouseEvent) => {
    e.stopPropagation();
    setShowMoreMenu(false);
    await markAllNotificationsRead(wsId);
  };

  const handleReloadNotifications = async (e: MouseEvent) => {
    e.stopPropagation();
    setShowMoreMenu(false);
    if (!token.value || !wsId || isSharedDocView.value) return;
    await Promise.all([
      fetchWorkspaceNotifications(wsId),
      fetchWorkspaceReminders(wsId),
    ]);
    toastMessage.value = { text: '已重新載入通知' };
  };

  const handleOpenCreateReminder = () => {
    setActiveTab('reminders');
    setViewMode('create_reminder');
    setShowMoreMenu(false);
    setShowPresetDropdown(false);
    setReminderTitle('');
    setReminderPreset('later');
    setCustomReminderLocal(toDatetimeLocalValue(Date.now() + 2 * 60 * 60 * 1000));
  };

  const handleSubmitCreateReminder = async (e: Event) => {
    e.preventDefault();
    const cleaned = reminderTitle.trim();
    if (!cleaned || submittingReminder) return;
    if (!wsId) {
      toastMessage.value = { text: '目前無可用工作區，無法建立提醒' };
      return;
    }
    const reminderAt = resolveNotificationReminderTime(reminderPreset, customReminderLocal);
    const activeDoc = currentDoc.value;
    setSubmittingReminder(true);
    try {
      await createWorkspaceReminder(wsId, {
        title: cleaned,
        preset: reminderPreset,
        reminderAt,
        docId: activeDoc?.id || undefined,
        docTitle: activeDoc?.title || undefined,
      });
      setReminderTitle('');
      setReminderPreset('later');
      setShowPresetDropdown(false);
      setViewMode('list');
      setActiveTab('reminders');
      toastMessage.value = { text: '已建立提醒事項' };
    } catch (err: any) {
      toastMessage.value = { text: err?.message || '建立提醒失敗，請稍後再試' };
    } finally {
      setSubmittingReminder(false);
    }
  };

  const handleToggleReminderDone = async (rem: ReminderItem, resolved: boolean) => {
    try {
      await toggleReminderResolved(wsId, rem, resolved);
      toastMessage.value = { text: resolved ? '已將提醒標記為已解決' : '已還原為待辦提醒' };
    } catch (err: any) {
      toastMessage.value = { text: err?.message || '更新提醒狀態失敗' };
    }
  };

  const handleDeleteReminderItem = async (rem: ReminderItem) => {
    try {
      await deleteWorkspaceReminder(wsId, rem);
      toastMessage.value = { text: '已刪除提醒事項' };
    } catch (err: any) {
      toastMessage.value = { text: err?.message || '刪除提醒失敗' };
    }
  };

  const handleDeleteCommentItem = async (item: NotificationItem, e: MouseEvent) => {
    e.stopPropagation();
    try {
      await deleteCommentNotification(wsId, item);
      toastMessage.value = { text: item.kind === 'comment' ? '已刪除評論' : '已移除通知' };
    } catch (err: any) {
      toastMessage.value = { text: err?.message || '刪除失敗，請確認權限' };
    }
  };

  const handleSubmitReply = async (item: NotificationItem, e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    const cleaned = replyDraft.trim();
    if (!cleaned || submittingReply) return;
    setSubmittingReply(true);
    try {
      await replyCommentNotification(wsId, item, cleaned);
      setReplyDraft('');
      setReplyingNotifId(null);
      toastMessage.value = { text: '已回覆評論並同步至文件' };
    } catch (err: any) {
      toastMessage.value = { text: err?.message || '回覆評論失敗' };
    } finally {
      setSubmittingReply(false);
    }
  };

  const selectedPresetOption =
    REMINDER_PRESET_OPTIONS.find((opt) => opt.value === reminderPreset) || REMINDER_PRESET_OPTIONS[0];
  const presetTriggerLabel =
    reminderPreset === 'custom' && customReminderLocal
      ? formatReminderSchedule(resolveNotificationReminderTime('custom', customReminderLocal)).label
      : selectedPresetOption.label;

  return (
    <div ref={wrapRef} class="nraft-notification-wrap">
      <button
        type="button"
        class={`nui-header-icon-circle-btn nraft-tabbar__icon-btn nraft-notification-bell-btn ${isOpen ? 'active' : ''}`}
        title="通知"
        aria-label={unreadCount > 0 ? `通知（${unreadCount} 則未讀）` : '通知'}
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
          class={`nraft-notification-popover ${viewMode === 'create_reminder' ? 'nraft-notification-popover--compact' : ''}`}
          role="dialog"
          aria-label={viewMode === 'create_reminder' ? '建立提醒' : '通知'}
          data-testid="notification-popover"
        >
          {viewMode === 'create_reminder' ? (
            /* 圖片 4：建立提醒精巧卡片視圖 */
            <form
              class="nraft-reminder-create-view"
              data-testid="create-reminder-view"
              onSubmit={(e) => {
                void handleSubmitCreateReminder(e);
              }}
            >
              <div class="nraft-reminder-create-view__header">
                <span class="nraft-reminder-create-view__title">建立提醒</span>
                <button
                  type="button"
                  class="nraft-reminder-create-view__close"
                  aria-label="關閉建立提醒"
                  title="返回提醒事項"
                  data-testid="create-reminder-close-btn"
                  onClick={() => {
                    setShowPresetDropdown(false);
                    setViewMode('list');
                  }}
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>

              <div class="nraft-reminder-create-view__fields">
                <input
                  ref={createInputRef}
                  type="text"
                  class="nraft-reminder-create-view__input"
                  placeholder="提醒標題"
                  maxLength={300}
                  value={reminderTitle}
                  data-testid="create-reminder-title-input"
                  onInput={(e) => setReminderTitle((e.target as HTMLInputElement).value)}
                />

                <div class="nraft-reminder-create-view__select-wrap">
                  <button
                    type="button"
                    class="nraft-reminder-create-view__select-btn"
                    aria-haspopup="listbox"
                    aria-expanded={showPresetDropdown}
                    data-testid="create-reminder-time-trigger"
                    onClick={() => setShowPresetDropdown((prev) => !prev)}
                  >
                    <span class="nraft-reminder-create-view__select-left">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <circle cx="12" cy="13" r="8" />
                        <path d="M12 9v4l2 2" />
                        <path d="M5 3 2 6" />
                        <path d="m22 6-3-3" />
                      </svg>
                      <span>{presetTriggerLabel}</span>
                    </span>
                    <svg class="nraft-reminder-create-view__chevrons" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="m7 15 5 5 5-5" />
                      <path d="m7 9 5-5 5 5" />
                    </svg>
                  </button>

                  {showPresetDropdown && (
                    <div
                      class="nraft-reminder-preset-menu"
                      role="listbox"
                      data-testid="create-reminder-preset-menu"
                    >
                      {REMINDER_PRESET_OPTIONS.map((opt) => {
                        const selected = opt.value === reminderPreset;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            class={`nraft-reminder-preset-menu__item ${selected ? 'is-selected' : ''}`}
                            data-testid={`reminder-preset-${opt.value}`}
                            onClick={() => {
                              setReminderPreset(opt.value);
                              if (opt.value !== 'custom') {
                                setShowPresetDropdown(false);
                              }
                            }}
                          >
                            <span>{opt.label}</span>
                            <span class="nraft-reminder-preset-menu__hint">{opt.hint(new Date())}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {reminderPreset === 'custom' && (
                  <input
                    type="datetime-local"
                    class="nraft-reminder-create-view__datetime"
                    value={customReminderLocal}
                    data-testid="create-reminder-custom-datetime"
                    onInput={(e) => setCustomReminderLocal((e.target as HTMLInputElement).value)}
                  />
                )}
              </div>

              <button
                type="submit"
                class="nraft-reminder-create-view__submit"
                disabled={!reminderTitle.trim() || submittingReminder}
                data-testid="create-reminder-submit-btn"
              >
                {submittingReminder ? '建立中…' : '建立'}
              </button>
            </form>
          ) : (
            /* 圖片 1、2、3：通知中心主面板（活動紀錄 + 提醒事項雙分頁） */
            <Fragment>
              <div class="nraft-notification-popover__header">
                <span class="nraft-notification-popover__title">通知</span>

                <div class="nraft-notification-popover__header-actions">
                  {activeTab === 'activity' ? (
                    <div ref={moreMenuRef} class="nraft-notification-more-wrap">
                      <button
                        type="button"
                        class={`nraft-notification-header-icon-btn ${showMoreMenu ? 'is-active' : ''}`}
                        title="更多通知選項"
                        aria-label="更多通知選項"
                        aria-haspopup="menu"
                        aria-expanded={showMoreMenu}
                        data-testid="notifications-more-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setShowMoreMenu((prev) => !prev);
                        }}
                      >
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                          <circle cx="5" cy="12" r="1.8" />
                          <circle cx="12" cy="12" r="1.8" />
                          <circle cx="19" cy="12" r="1.8" />
                        </svg>
                      </button>

                      {/* 圖片 1：⋯ 選單（全部標記為已讀 / 重新載入通知） */}
                      {showMoreMenu && (
                        <div
                          class="nraft-notification-more-menu"
                          role="menu"
                          data-testid="notifications-more-menu"
                        >
                          <button
                            type="button"
                            role="menuitem"
                            class="nraft-notification-more-menu__item"
                            data-testid="notifications-mark-all-read-btn"
                            onClick={(e) => {
                              void handleMarkAllRead(e as any);
                            }}
                          >
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <path d="M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5" />
                              <path d="M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7" />
                              <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
                              <line x1="2" y1="2" x2="22" y2="22" />
                            </svg>
                            <span>全部標記為已讀</span>
                          </button>
                          <div class="nraft-notification-more-menu__divider" />
                          <button
                            type="button"
                            role="menuitem"
                            class="nraft-notification-more-menu__item"
                            data-testid="notifications-reload-btn"
                            onClick={(e) => {
                              void handleReloadNotifications(e as any);
                            }}
                          >
                            <svg class={isLoading ? 'nraft-spin' : ''} width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
                              <path d="M21 3v5h-5" />
                            </svg>
                            <span>重新載入通知</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    /* 圖片 3：提醒事項右上角「+」按鈕 */
                    <button
                      type="button"
                      class="nraft-notification-header-icon-btn"
                      title="建立提醒"
                      aria-label="建立提醒"
                      data-testid="reminders-header-add-btn"
                      onClick={handleOpenCreateReminder}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <line x1="12" y1="5" x2="12" y2="19" />
                        <line x1="5" y1="12" x2="19" y2="12" />
                      </svg>
                    </button>
                  )}
                </div>
              </div>

              {/* 圖片 2 & 3：分段膠囊頁籤（活動紀錄 / 提醒事項） */}
              <div class="nraft-notification-tabs" role="tablist" aria-label="通知分頁">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'activity'}
                  class={`nraft-notification-tabs__btn ${activeTab === 'activity' ? 'is-active' : ''}`}
                  data-testid="notification-tab-activity"
                  onClick={() => {
                    setActiveTab('activity');
                    setShowMoreMenu(false);
                  }}
                >
                  <span>活動紀錄</span>
                  {unreadCount > 0 && (
                    <span class="nraft-notification-tabs__count">{unreadCount > 99 ? '99+' : unreadCount}</span>
                  )}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'reminders'}
                  class={`nraft-notification-tabs__btn ${activeTab === 'reminders' ? 'is-active' : ''}`}
                  data-testid="notification-tab-reminders"
                  onClick={() => {
                    setActiveTab('reminders');
                    setShowMoreMenu(false);
                    if (token.value && wsId && !isSharedDocView.value) {
                      void fetchWorkspaceReminders(wsId);
                    }
                  }}
                >
                  <span>提醒事項</span>
                  {activeReminders.length > 0 && (
                    <span class="nraft-notification-tabs__count nraft-notification-tabs__count--subtle">
                      {activeReminders.length}
                    </span>
                  )}
                </button>
              </div>

              {/* Tab 1：活動紀錄（含評論訊息、到期提醒、文件分享） */}
              {activeTab === 'activity' ? (
                <div class="nraft-notification-panel" role="tabpanel" aria-label="活動紀錄">
                  {isFilteredByFocus && (
                    <div class="nraft-notification-filter-bar" data-testid="notification-focus-filter-bar">
                      <span>正在顯示此區塊的評論訊息</span>
                      <button
                        type="button"
                        class="nraft-notification-filter-bar__clear"
                        onClick={() => setFocusFilter(null)}
                      >
                        顯示全部
                      </button>
                    </div>
                  )}

                  {displayedNotifications.length > 0 ? (
                    <div class="nraft-notification-popover__list" data-testid="notification-activity-list">
                      {displayedNotifications.map((item) => {
                        const isUnread = !item.readAt || item.readAt <= 0;
                        const isComment = item.kind === 'comment' || item.kind === 'comment_mention';
                        const authorName =
                          (typeof item.payload?.author === 'string' && item.payload.author) ||
                          item.actor ||
                          '使用者';
                        const docTitle =
                          (typeof item.payload?.docTitle === 'string' && item.payload.docTitle) || '';
                        const quoteText =
                          (typeof item.payload?.quote === 'string' && item.payload.quote) || '';
                        const title = isComment
                          ? `${authorName}${docTitle ? ` · ${docTitle}` : ''}`
                          : item.payload?.title ||
                            (item.kind === 'task_reminder' ? '任務到期提醒' : '文件共享通知');
                        const body = item.payload?.content || item.payload?.message || '';
                        const dateMeta = item.payload?.dueIso || item.payload?.scheduledIso || '';
                        const isResolvedComment =
                          isComment && Number(item.payload?.resolvedAt || 0) > 0;
                        const isReplying = replyingNotifId === item.id;

                        return (
                          <div
                            key={item.id}
                            class={`nraft-notification-item-card ${isUnread ? 'nraft-notification-item-card--unread' : ''} ${
                              focusFilter?.blockId && item.blockId === focusFilter.blockId
                                ? 'nraft-notification-item-card--focused'
                                : ''
                            }`}
                          >
                            <button
                              type="button"
                              class={`nraft-notification-item ${isUnread ? 'nraft-notification-item--unread' : ''}`}
                              data-testid={`notification-item-${item.id}`}
                              onClick={() => {
                                void handleItemClick(item);
                              }}
                            >
                              <span
                                class={`nraft-notification-item__icon ${isComment ? 'nraft-notification-item__icon--comment' : ''}`}
                                aria-hidden="true"
                              >
                                {isComment ? (
                                  <span class="nraft-notification-item__avatar">
                                    {authorName.slice(0, 1).toUpperCase()}
                                  </span>
                                ) : item.kind === 'task_reminder' ? (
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
                                  {isResolvedComment && (
                                    <span class="nraft-notification-item__resolved-badge">已解決</span>
                                  )}
                                  {isUnread && <span class="nraft-notification-item__dot" aria-label="未讀" />}
                                </div>
                                {isComment && quoteText && (
                                  <div class="nraft-notification-item__quote">{quoteText}</div>
                                )}
                                {body && (
                                  <div class={`nraft-notification-item__content ${isComment ? 'nraft-notification-item__content--comment' : ''}`}>
                                    {body}
                                  </div>
                                )}
                                <div class="nraft-notification-item__meta">
                                  {dateMeta && <span class="nraft-notification-item__date">{dateMeta}</span>}
                                  <span>{formatNotificationTime(item.createdAt)}</span>
                                </div>
                              </div>
                            </button>

                            {/* 圖片 5 遷移：評論通知內建回覆與刪除操作 */}
                            {item.kind === 'comment' && (
                              <div class="nraft-notification-comment-actions">
                                {item.docId && item.blockId && (
                                  <button
                                    type="button"
                                    class="nraft-notification-comment-actions__btn"
                                    data-testid={`notification-reply-btn-${item.id}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setReplyingNotifId((prev) => (prev === item.id ? null : item.id));
                                      setReplyDraft('');
                                    }}
                                  >
                                    回覆
                                  </button>
                                )}
                                <button
                                  type="button"
                                  class="nraft-notification-comment-actions__btn nraft-notification-comment-actions__btn--danger"
                                  data-testid={`notification-delete-btn-${item.id}`}
                                  onClick={(e) => {
                                    void handleDeleteCommentItem(item, e as any);
                                  }}
                                >
                                  刪除
                                </button>
                              </div>
                            )}

                            {isReplying && (
                              <form
                                class="nraft-notification-reply-form"
                                data-testid={`notification-reply-form-${item.id}`}
                                onSubmit={(e) => {
                                  void handleSubmitReply(item, e);
                                }}
                                onClick={(e) => e.stopPropagation()}
                              >
                                <input
                                  type="text"
                                  class="nraft-notification-reply-form__input"
                                  placeholder="輸入回覆內容…"
                                  value={replyDraft}
                                  autoFocus
                                  data-testid="notification-reply-input"
                                  onInput={(e) => setReplyDraft((e.target as HTMLInputElement).value)}
                                />
                                <button
                                  type="submit"
                                  class="nraft-notification-reply-form__submit"
                                  disabled={!replyDraft.trim() || submittingReply}
                                  data-testid="notification-reply-submit"
                                >
                                  送出
                                </button>
                              </form>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    /* 圖片 2：活動紀錄空狀態插圖與 CTA */
                    <div class="nraft-notification-empty-card" data-testid="notification-empty-state">
                      <div class="nraft-notification-empty-illustration" aria-hidden="true">
                        <div class="nraft-notification-empty-glow" />
                        <div class="nraft-notification-skeleton-stack">
                          <div class="nraft-notification-skeleton-row">
                            <span class="nraft-notification-skeleton-dot" />
                            <div class="nraft-notification-skeleton-lines">
                              <span class="line-long" />
                              <span class="line-short" />
                            </div>
                          </div>
                          <div class="nraft-notification-skeleton-row">
                            <span class="nraft-notification-skeleton-dot" />
                            <div class="nraft-notification-skeleton-lines">
                              <span class="line-long" />
                              <span class="line-mid" />
                            </div>
                          </div>
                          <div class="nraft-notification-skeleton-row">
                            <span class="nraft-notification-skeleton-dot" />
                            <div class="nraft-notification-skeleton-lines">
                              <span class="line-long" />
                              <span class="line-short" />
                            </div>
                          </div>
                        </div>
                      </div>

                      <div class="nraft-notification-empty-card__title">還沒有通知</div>
                      <p class="nraft-notification-empty-card__desc">
                        當有人提及你、對你的文件發表評論或回覆你的評論時，你會在此處收到通知。
                      </p>

                      {showActivityGuide ? (
                        <div class="nraft-notification-guide-box" data-testid="activity-learn-more-box">
                          <ul>
                            <li>對文件文字或連結卡片發表評論時，訊息會自動集中於此。</li>
                            <li>點擊通知可直接跳轉至對應文件區塊，並支援快速回覆與刪除。</li>
                            <li>已設定的提醒事項到期時，也會於此處收到站內推播通知。</li>
                          </ul>
                          <button
                            type="button"
                            class="nraft-notification-guide-box__close"
                            onClick={() => setShowActivityGuide(false)}
                          >
                            知道了
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          class="nraft-notification-primary-cta"
                          data-testid="notification-learn-more-btn"
                          onClick={() => setShowActivityGuide(true)}
                        >
                          瞭解更多
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                /* Tab 2：圖片 3 提醒事項分頁 */
                <div class="nraft-notification-panel nraft-notification-panel--reminders" role="tabpanel" aria-label="提醒事項">
                  <div class="nraft-reminders-content">
                    {activeReminders.length > 0 ? (
                      <div class="nraft-reminders-list" data-testid="reminders-active-list">
                        {activeReminders.map((rem) => {
                          const sched = formatReminderSchedule(rem.reminderAt);
                          return (
                            <div
                              key={rem.id}
                              class="nraft-reminder-row"
                              data-testid={`reminder-item-${rem.id}`}
                            >
                              <button
                                type="button"
                                class="nraft-reminder-row__check"
                                title="標記為已解決"
                                aria-label={`將「${rem.title}」標記為已解決`}
                                data-testid={`reminder-resolve-btn-${rem.id}`}
                                onClick={() => {
                                  void handleToggleReminderDone(rem, true);
                                }}
                              />
                              <div class="nraft-reminder-row__body">
                                <div class="nraft-reminder-row__title">{rem.title}</div>
                                <div class="nraft-reminder-row__meta">
                                  <span class={`nraft-reminder-row__time ${sched.isPast ? 'is-overdue' : ''}`}>
                                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                                      <circle cx="12" cy="13" r="8" />
                                      <path d="M12 9v4l2 2" />
                                    </svg>
                                    <span>{sched.label}</span>
                                  </span>
                                  {rem.docId && (
                                    <button
                                      type="button"
                                      class="nraft-reminder-row__doc-link"
                                      onClick={() => {
                                        setIsOpen(false);
                                        navigateFromNotification(
                                          { docId: rem.docId, blockId: rem.blockId },
                                          onSelectDoc
                                        );
                                      }}
                                    >
                                      {rem.docTitle || '開啟文件'}
                                    </button>
                                  )}
                                </div>
                              </div>
                              <button
                                type="button"
                                class="nraft-reminder-row__delete"
                                title="刪除提醒"
                                aria-label={`刪除提醒「${rem.title}」`}
                                data-testid={`reminder-delete-btn-${rem.id}`}
                                onClick={() => {
                                  void handleDeleteReminderItem(rem);
                                }}
                              >
                                ×
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      /* 圖片 3：提醒事項空狀態插圖與按鈕 */
                      <div class="nraft-notification-empty-card nraft-notification-empty-card--reminders" data-testid="reminders-empty-state">
                        <div class="nraft-reminder-empty-illustration" aria-hidden="true">
                          <div class="nraft-reminder-empty-glow" />
                          <div class="nraft-reminder-tilt-card">
                            <div class="nraft-reminder-tilt-card__lines">
                              <svg viewBox="0 0 110 42" fill="none" xmlns="http://www.w3.org/2000/svg">
                                <path d="M4 12C14 6 24 18 35 12C46 6 56 17 67 11C77 6 88 15 102 10" stroke="#e4e4e7" stroke-width="3" stroke-linecap="round" />
                                <path d="M4 30C15 24 26 35 38 29C50 23 60 33 74 28" stroke="#ececef" stroke-width="3" stroke-linecap="round" />
                              </svg>
                            </div>
                            <span class="nraft-reminder-tilt-card__clock">
                              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#3b82f6" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                <circle cx="12" cy="12" r="9" />
                                <polyline points="12 7 12 12 15 14" />
                              </svg>
                            </span>
                          </div>
                        </div>

                        <div class="nraft-notification-empty-card__title">建立提醒，不再遺忘任務或想法</div>

                        <button
                          type="button"
                          class="nraft-notification-primary-cta"
                          data-testid="reminders-empty-add-btn"
                          onClick={handleOpenCreateReminder}
                        >
                          新增提醒
                        </button>

                        <button
                          type="button"
                          class="nraft-reminder-how-it-works-btn"
                          data-testid="reminders-how-it-works-btn"
                          onClick={() => setShowReminderGuide((prev) => !prev)}
                        >
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true">
                            <circle cx="12" cy="12" r="10" />
                            <line x1="12" y1="16" x2="12" y2="12" />
                            <line x1="12" y1="8" x2="12.01" y2="8" />
                          </svg>
                          <span>提醒功能如何運作？</span>
                        </button>

                        {showReminderGuide && (
                          <div class="nraft-notification-guide-box" data-testid="reminders-guide-box">
                            <ul>
                              <li>點右上角「+」或「新增提醒」即可快速排程提醒並自動關聯目前文件。</li>
                              <li>到達預定時間時，系統會自動於「活動紀錄」與站內橫幅通知你。</li>
                              <li>完成後勾選圓框即可移入下方「已解決的提醒」，隨時可檢視或還原。</li>
                            </ul>
                          </div>
                        )}
                      </div>
                    )}

                    {/* 已解決的提醒展開區塊 */}
                    {showResolvedReminders && (
                      <div class="nraft-reminders-resolved-section" data-testid="reminders-resolved-list">
                        <div class="nraft-reminders-resolved-section__header">
                          已解決的提醒 ({resolvedReminders.length})
                        </div>
                        {resolvedReminders.length > 0 ? (
                          resolvedReminders.map((rem) => {
                            const sched = formatReminderSchedule(rem.reminderAt);
                            return (
                              <div
                                key={rem.id}
                                class="nraft-reminder-row nraft-reminder-row--resolved"
                                data-testid={`reminder-resolved-item-${rem.id}`}
                              >
                                <button
                                  type="button"
                                  class="nraft-reminder-row__check is-checked"
                                  title="還原為未解決"
                                  aria-label={`還原提醒「${rem.title}」`}
                                  data-testid={`reminder-unresolve-btn-${rem.id}`}
                                  onClick={() => {
                                    void handleToggleReminderDone(rem, false);
                                  }}
                                >
                                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                                    <polyline points="20 6 9 17 4 12" />
                                  </svg>
                                </button>
                                <div class="nraft-reminder-row__body">
                                  <div class="nraft-reminder-row__title">{rem.title}</div>
                                  <div class="nraft-reminder-row__meta">
                                    <span>{sched.label}</span>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  class="nraft-reminder-row__delete"
                                  title="永久刪除"
                                  aria-label={`刪除提醒「${rem.title}」`}
                                  onClick={() => {
                                    void handleDeleteReminderItem(rem);
                                  }}
                                >
                                  ×
                                </button>
                              </div>
                            );
                          })
                        ) : (
                          <div class="nraft-reminders-resolved-section__empty">
                            尚無已解決的提醒
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* 圖片 3：底部「顯示已解決的提醒」固定操作欄 */}
                  <button
                    type="button"
                    class="nraft-reminders-footer-btn"
                    data-testid="reminders-toggle-resolved-btn"
                    onClick={() => setShowResolvedReminders((prev) => !prev)}
                  >
                    {showResolvedReminders
                      ? '隱藏已解決的提醒'
                      : `顯示已解決的提醒${resolvedReminders.length > 0 ? ` (${resolvedReminders.length})` : ''}`}
                  </button>
                </div>
              )}
            </Fragment>
          )}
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
