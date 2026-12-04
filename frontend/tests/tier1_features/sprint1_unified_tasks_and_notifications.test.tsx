import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import fs from 'node:fs';
import path from 'node:path';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import { TasksHub } from '../../src/components/Tasks/TasksHub';
import { syncTaskDocMetadata } from '../../src/components/Tasks/NewTaskModal';
import { CalendarView } from '../../src/components/Calendar/CalendarView';
import { ShareExportModal } from '../../src/components/Editor/ShareExportModal';
import { Header } from '../../src/components/Layout/Header';
import { TabBar } from '../../src/components/Layout/TabBar';
import { TaskReminderBanner } from '../../src/components/Layout/NotificationPopover';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { App } from '../../src/app';
import {
  toLocalIsoDate,
  isTaskOverdue,
  isTaskScheduledForToday,
  isTaskUpcoming,
  doesTaskScheduleMatchCalendarDay,
  resolveSchedulePresetToIso,
  formatTaskScheduleLabel,
  resolveTaskIsoDates,
  toDatetimeLocalValue,
  fromDatetimeLocalValue,
} from '../../src/utils/taskOverdue';
import {
  activeView,
  activeTaskInboxDocId,
  pendingJumpBlockId,
  isSharedDocView,
  toastMessage,
  openTabs,
  activeTabId,
} from '../../src/state/ui';
import {
  fetchWorkspaceNotifications,
  resetNotificationsState,
  unreadNotificationCount,
} from '../../src/state/notifications';
import { currentDoc, currentDocRole, workspaceMeta } from '../../src/state/docs';
import { currentWorkspaceId, token, currentUser } from '../../src/state/auth';
import { breakpoint } from '../../src/state/responsive';
import { createMockBlock, createMockDocument, mountComponent, waitNextTick } from '../test_helpers';
import type { Document, NotificationItem, UnifiedTaskItem } from '../../src/types';

describe('Sprint 1 前端整合回歸測試：Pre-P0 止血、統一任務引擎、看板持久化、月曆內嵌待辦與通知中心', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    token.value = 'test-token-s1';
    currentWorkspaceId.value = 'ws-s1';
    currentUser.value = { id: 'u-1', email: 'alice@nraft.do', workspaces: ['ws-s1'] };
    currentDocRole.value = 'owner';
    activeView.value = 'explorer';
    activeTaskInboxDocId.value = null;
    pendingJumpBlockId.value = null;
    isSharedDocView.value = false;
    toastMessage.value = null;
    currentDoc.value = null;
    workspaceMeta.value = {
      workspaceId: 'ws-s1',
      name: 'Sprint 1 空間',
      folders: [],
      docMeta: {},
    };
    openTabs.value = [{ id: 'tab-all', title: '所有文件', type: 'all', closable: false }];
    activeTabId.value = 'tab-all';
    breakpoint.value = 'desktop';
    resetNotificationsState();
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    resetNotificationsState();
    pendingJumpBlockId.value = null;
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 1. taskOverdue ISO 日期優先解析與跨週不飄移
  // =========================================================================
  it('TC-S1-ISO-01: taskOverdue 優先讀取標準 ISO 欄位，精準判定逾期/今日/未來與月曆落點且跨週不飄移', () => {
    const fixedNow = new Date(2026, 10, 25, 10, 0, 0); // 2026-11-25 週三
    expect(toLocalIsoDate(fixedNow)).toBe('2026-11-25');

    // ISO 優先於舊字串：taskScheduledIso 已逾期，即使舊欄位寫著「今天」也應判為逾期且不屬今日
    expect(
      isTaskOverdue(
        {
          isTask: true,
          taskSchedule: '今天',
          taskScheduledIso: '2026-11-20',
        },
        fixedNow
      )
    ).toBe(true);
    expect(isTaskScheduledForToday('今天', fixedNow, '2026-11-20')).toBe(false);
    expect(isTaskScheduledForToday('星期四', fixedNow, '2026-11-25')).toBe(true);

    // taskStatus 為 done / canceled 不算逾期
    expect(
      isTaskOverdue(
        { isTask: true, taskStatus: 'done', taskDueIso: '2026-11-01' },
        fixedNow
      )
    ).toBe(false);
    expect(
      isTaskOverdue(
        { isTask: true, taskStatus: 'canceled', taskDueIso: '2026-11-01' },
        fixedNow
      )
    ).toBe(false);

    // 月曆落點嚴格綁定 ISO：本週四 2026-11-26 命中，下週四 2026-12-03 絕不飄移命中
    expect(
      doesTaskScheduleMatchCalendarDay(
        '星期四',
        { year: 2026, month: 10, day: 26, dateStr: '2026-11-26' },
        fixedNow,
        '2026-11-26'
      )
    ).toBe(true);
    expect(
      doesTaskScheduleMatchCalendarDay(
        '星期四',
        { year: 2026, month: 11, day: 3, dateStr: '2026-12-03' },
        fixedNow,
        '2026-11-26'
      )
    ).toBe(false);

    // 快捷詞彙固化與友善標籤格式化
    expect(resolveSchedulePresetToIso('今天', fixedNow)).toBe('2026-11-25');
    expect(resolveSchedulePresetToIso('明天', fixedNow)).toBe('2026-11-26');
    expect(resolveSchedulePresetToIso('星期四', fixedNow)).toBe('2026-11-26');
    expect(formatTaskScheduleLabel('2026-11-25', undefined, fixedNow)).toBe('今天');
    expect(formatTaskScheduleLabel('2026-11-26', undefined, fixedNow)).toBe('明天');
    expect(formatTaskScheduleLabel('2026-11-30', undefined, fixedNow)).toBe('11月30日 週一');

    // isTaskUpcoming 僅含未來日期，排除今天與逾期
    expect(isTaskUpcoming({ scheduledIso: '2026-11-27' }, fixedNow)).toBe(true);
    expect(isTaskUpcoming({ scheduledIso: '2026-11-25' }, fixedNow)).toBe(false);
    expect(isTaskUpcoming({ scheduledIso: '2026-11-20' }, fixedNow)).toBe(false);

    // resolveTaskIsoDates 與 datetime-local 互轉
    const resolved = resolveTaskIsoDates(
      { taskScheduledIso: '2026-12-01', taskSchedule: '今天', taskDueDate: '2026-12-05' },
      fixedNow
    );
    expect(resolved).toEqual({ scheduledIso: '2026-12-01', dueIso: '2026-12-05' });

    const ts = new Date(2026, 10, 28, 9, 30, 0, 0).getTime();
    const dtVal = toDatetimeLocalValue(ts);
    expect(dtVal).toBe('2026-11-28T09:30');
    expect(fromDatetimeLocalValue(dtVal)).toBe(ts);
    expect(fromDatetimeLocalValue('')).toBe(0);
  });

  // =========================================================================
  // 2. ApiService 統一任務與通知契約驗證（含 encodeURIComponent）
  // =========================================================================
  it('TC-S1-API-01: ApiService 正確呼叫 5 支 Sprint 1 端點並對路徑參數執行 encodeURIComponent', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/tasks/batch-create')) {
        return new Response(JSON.stringify({ code: 0, data: { createdTasks: [] } }), { status: 200 });
      }
      if (url.includes('/tasks/')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              task: {
                taskKey: 'd1:__doc__',
                docId: 'd1',
                blockId: '__doc__',
                isStandalone: true,
                docTitle: '任務',
                content: '測試',
                status: 'in_progress',
                updatedAt: 100,
              },
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/tasks')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: { tasks: [], counts: { inbox: 1, today: 2, upcoming: 3, overdue: 0, all: 6 } },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/notifications/read')) {
        return new Response(JSON.stringify({ code: 0, data: { unreadCount: 0 } }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ code: 0, data: { notifications: [], unreadCount: 2 } }),
        { status: 200 }
      );
    });

    const listRes = await ApiService.getWorkspaceTasks('ws/a b', {
      view: 'today',
      from: '2026-11-01',
      to: '2026-11-30',
      includeDone: true,
      today: '2026-11-25',
    });
    expect(listRes.counts.today).toBe(2);
    expect(String(fetchSpy.mock.calls[0][0])).toContain(
      '/api/v1/workspaces/ws%2Fa%20b/tasks?view=today&from=2026-11-01&to=2026-11-30&includeDone=true&today=2026-11-25'
    );

    const patchRes = await ApiService.patchWorkspaceTask('ws/a', 'doc/1', '__doc__', {
      status: 'in_progress',
      scheduledIso: '',
      reminderAt: 0,
    });
    expect(patchRes.task.status).toBe('in_progress');
    expect(String(fetchSpy.mock.calls[1][0])).toContain(
      '/api/v1/workspaces/ws%2Fa/tasks/doc%2F1/__doc__'
    );
    expect(fetchSpy.mock.calls[1][1]?.method).toBe('PATCH');
    expect(JSON.parse(String(fetchSpy.mock.calls[1][1]?.body))).toEqual({
      status: 'in_progress',
      scheduledIso: '',
      reminderAt: 0,
    });

    await ApiService.batchCreateTasks('ws-1', {
      sourceDocId: 'note-1',
      items: [{ title: '補齊文件', scheduledIso: '2026-11-26' }],
    });
    expect(String(fetchSpy.mock.calls[2][0])).toContain('/api/v1/workspaces/ws-1/tasks/batch-create');

    const notifRes = await ApiService.getNotifications('ws-1', { unreadOnly: true, limit: 20 });
    expect(notifRes.unreadCount).toBe(2);
    expect(String(fetchSpy.mock.calls[3][0])).toContain(
      '/api/v1/workspaces/ws-1/notifications?unreadOnly=true&limit=20'
    );

    const readRes = await ApiService.markNotificationsRead('ws-1', { all: true });
    expect(readRes.unreadCount).toBe(0);
    expect(String(fetchSpy.mock.calls[4][0])).toContain('/api/v1/workspaces/ws-1/notifications/read');
  });

  // =========================================================================
  // 3. TasksHub：統一任務（獨立 + 筆記內嵌）、看板持久化/失敗回滾、ISO 與提醒回寫、來源跳轉高亮
  // =========================================================================
  it('TC-S1-TASKS-01: TasksHub 接入統一任務引擎、顯示來源筆記膠囊跳轉高亮、持久化看板狀態並在失敗時回滾', async () => {
    const todayIso = toLocalIsoDate();
    const unifiedList: UnifiedTaskItem[] = [
      {
        taskKey: 'task-standalone::__doc__',
        docId: 'task-standalone',
        blockId: '__doc__',
        isStandalone: true,
        docTitle: '任務收件匣',
        content: '完成架構評審',
        status: 'todo',
        scheduledIso: todayIso,
        category: 'inbox',
        updatedAt: 3000,
      },
      {
        taskKey: 'note-prd::blk-todo-99',
        docId: 'note-prd',
        blockId: 'blk-todo-99',
        isStandalone: false,
        docTitle: 'Q4 產品規格書',
        content: '補齊 API 錯誤碼清單',
        status: 'in_progress',
        scheduledIso: '2026-12-01',
        category: '收件匣',
        updatedAt: 2000,
      },
    ];

    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    const getTasksSpy = vi.spyOn(ApiService, 'getWorkspaceTasks').mockResolvedValue({
      tasks: unifiedList,
      counts: { inbox: 2, today: 1, upcoming: 1, overdue: 0, all: 2 },
    });
    const patchTaskSpy = vi.spyOn(ApiService, 'patchWorkspaceTask').mockImplementation(
      async (_ws, docId, blockId, patch) => ({
        task: {
          ...unifiedList[0],
          docId,
          blockId,
          status: patch.status || 'in_progress',
          scheduledIso: patch.scheduledIso,
          dueIso: patch.dueIso,
          reminderAt: patch.reminderAt,
        },
      })
    );
    const onSelectDoc = vi.fn();

    const { container, unmount } = mountComponent(
      h(TasksHub, {
        docMeta: {},
        onSelectDoc,
        onSaveDoc: vi.fn(),
        onNewDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick(30);

    // 1. 即使 IndexedDB 為空，仍從統一任務引擎載入「獨立任務 + 筆記內嵌 todo」
    expect(getTasksSpy).toHaveBeenCalledWith(
      'ws-s1',
      expect.objectContaining({ view: 'all', includeDone: true, today: todayIso })
    );
    expect(container.textContent).toContain('完成架構評審');
    expect(container.textContent).toContain('補齊 API 錯誤碼清單');

    // 2. 筆記內嵌 todo 顯示「來源筆記」膠囊徽章，點擊觸發 onSelectDoc 並設定 pendingJumpBlockId
    const sourcePill = container.querySelector(
      '[data-testid="task-source-pill-note-prd-blk-todo-99"]'
    ) as HTMLButtonElement;
    expect(sourcePill).not.toBeNull();
    expect(sourcePill.textContent).toContain('Q4 產品規格書');
    sourcePill.click();
    await waitNextTick();
    expect(onSelectDoc).toHaveBeenCalledWith('note-prd');
    expect(pendingJumpBlockId.value?.docId).toBe('note-prd');
    expect(pendingJumpBlockId.value?.blockId).toBe('blk-todo-99');

    // 3. 透過行內排程／提醒編輯器設定筆記內嵌 todo 的 ISO 日期與提醒，精準呼叫 patchWorkspaceTask
    const schedBtn = container.querySelector(
      '[data-testid="task-inline-schedule-btn-note-prd-blk-todo-99"]'
    ) as HTMLButtonElement;
    expect(schedBtn).not.toBeNull();
    schedBtn.click();
    await waitNextTick();

    const schedInput = container.querySelector('[data-testid="inline-schedule-date-input"]') as HTMLInputElement;
    const dueInput = container.querySelector('[data-testid="inline-due-date-input"]') as HTMLInputElement;
    const remInput = container.querySelector('[data-testid="inline-reminder-datetime-input"]') as HTMLInputElement;
    schedInput.value = '2026-12-02';
    schedInput.dispatchEvent(new Event('input', { bubbles: true }));
    dueInput.value = '2026-12-04';
    dueInput.dispatchEvent(new Event('input', { bubbles: true }));
    remInput.value = '2026-12-02T10:00';
    remInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    (container.querySelector('[data-testid="inline-schedule-save-btn"]') as HTMLButtonElement).click();
    await waitNextTick(20);

    expect(patchTaskSpy).toHaveBeenCalledWith(
      'ws-s1',
      'note-prd',
      'blk-todo-99',
      expect.objectContaining({
        scheduledIso: '2026-12-02',
        dueIso: '2026-12-04',
        reminderAt: fromDatetimeLocalValue('2026-12-02T10:00'),
      })
    );

    // 4. 切換至看板模式：驗證從後端還原的 status（獨立任務在 todo，內嵌任務在 in_progress）
    (container.querySelector('.nui-kanban-toggle-btn') as HTMLButtonElement).click();
    await waitNextTick();

    const todoCol = container.querySelector('.nui-kanban-column--todo')!;
    const inProgressCol = container.querySelector('.nui-kanban-column--in_progress')!;
    expect(todoCol.textContent).toContain('完成架構評審');
    expect(inProgressCol.textContent).toContain('補齊 API 錯誤碼清單');

    // 將獨立任務移至 in_progress -> 呼叫 patchWorkspaceTask(..., '__doc__', { status: 'in_progress' })
    const statusSelect = container.querySelector(
      '[data-testid="kanban-status-select-task-standalone-task-doc-task-standalone"]'
    ) as HTMLSelectElement;
    expect(statusSelect).not.toBeNull();
    statusSelect.value = 'in_progress';
    statusSelect.dispatchEvent(new Event('change', { bubbles: true }));
    await waitNextTick(20);

    expect(patchTaskSpy).toHaveBeenCalledWith('ws-s1', 'task-standalone', '__doc__', {
      status: 'in_progress',
    });
    expect(container.querySelector('.nui-kanban-column--in_progress')?.textContent).toContain(
      '完成架構評審'
    );

    // 5. 模擬 patchWorkspaceTask 失敗 -> 必須回滾樂觀狀態並提示錯誤
    patchTaskSpy.mockRejectedValueOnce(new Error('500 Server Error'));
    const statusSelectAfter = container.querySelector(
      '[data-testid="kanban-status-select-task-standalone-task-doc-task-standalone"]'
    ) as HTMLSelectElement;
    statusSelectAfter.value = 'done';
    statusSelectAfter.dispatchEvent(new Event('change', { bubbles: true }));
    await waitNextTick(25);

    expect(container.querySelector('.nui-kanban-column--done')?.textContent).not.toContain(
      '完成架構評審'
    );
    expect(container.querySelector('.nui-kanban-column--in_progress')?.textContent).toContain(
      '完成架構評審'
    );
    expect(toastMessage.value?.text).toContain('更新看板狀態失敗');
  });

  // =========================================================================
  // 4. CalendarView：涵蓋筆記內嵌 todo、雙向回寫與 filterEvents 真實過濾
  // =========================================================================
  it('TC-S1-CAL-01: CalendarView 透過統一任務引擎呈現筆記內嵌 todo、支援雙向回寫且活動篩選真實生效', async () => {
    const now = new Date();
    const todayIso = toLocalIsoDate(now);
    const pastDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 2);
    const pastIso = toLocalIsoDate(pastDate);
    const todayReminderTs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 14, 30, 0).getTime();

    const rangeTasks: UnifiedTaskItem[] = [
      {
        taskKey: 'note-meet::blk-todo-1',
        docId: 'note-meet',
        blockId: 'blk-todo-1',
        isStandalone: false,
        docTitle: '週會記錄',
        content: '寄送會議紀要',
        status: 'todo',
        scheduledIso: todayIso,
        reminderAt: todayReminderTs,
        updatedAt: Date.now(),
      },
    ];
    const overdueTasks: UnifiedTaskItem[] = [
      {
        taskKey: 'note-meet::blk-overdue-2',
        docId: 'note-meet',
        blockId: 'blk-overdue-2',
        isStandalone: false,
        docTitle: '週會記錄',
        content: '補交專案排期表',
        status: 'todo',
        scheduledIso: pastIso,
        updatedAt: Date.now() - 1000,
      },
    ];

    const getTasksSpy = vi.spyOn(ApiService, 'getWorkspaceTasks').mockImplementation(
      async (_ws, params) => {
        if (params?.view === 'overdue') {
          return { tasks: overdueTasks, counts: { inbox: 0, today: 1, upcoming: 0, overdue: 1, all: 2 } };
        }
        return { tasks: rangeTasks, counts: { inbox: 0, today: 1, upcoming: 0, overdue: 1, all: 2 } };
      }
    );
    const patchSpy = vi.spyOn(ApiService, 'patchWorkspaceTask').mockResolvedValue({
      task: { ...rangeTasks[0], status: 'done' },
    });
    const onSelectDoc = vi.fn();

    const { container, unmount } = mountComponent(
      h(CalendarView, {
        docMeta: {},
        onSelectDoc,
        onNewDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick(30);

    expect(getTasksSpy).toHaveBeenCalledWith(
      'ws-s1',
      expect.objectContaining({ includeDone: true, today: todayIso })
    );

    // 1. 月曆格子內顯示筆記內嵌 todo（附來源筆記標籤）
    const inlineChip = container.querySelector('[data-testid="cal-task-chip-note-meet-blk-todo-1"]') as HTMLElement;
    expect(inlineChip).not.toBeNull();
    expect(inlineChip.getAttribute('data-task-kind')).toBe('inline-todo');
    expect(inlineChip.textContent).toContain('寄送會議紀要');
    expect(inlineChip.textContent).toContain('週會記錄');

    // 2. 直接在月曆格子勾選完成 -> 呼叫 patchWorkspaceTask 精準回寫該 blockId
    const toggleBtn = container.querySelector('[data-testid="cal-task-toggle-note-meet-blk-todo-1"]') as HTMLButtonElement;
    toggleBtn.click();
    await waitNextTick(20);
    expect(patchSpy).toHaveBeenCalledWith('ws-s1', 'note-meet', 'blk-todo-1', { status: 'done' });

    // 3. 活動篩選鈕（filterEvents）真實控制提醒事件晶片（14:30）顯示與隱藏
    expect(container.querySelectorAll('[data-testid="cal-event-chip"]').length).toBe(1);
    expect(container.querySelector('[data-testid="cal-event-chip"]')?.textContent).toContain('14:30');

    const eventFilterBtn = Array.from(container.querySelectorAll('.nui-cal-filter-pill')).find((el) =>
      el.textContent?.includes('活動')
    ) as HTMLButtonElement;
    expect(eventFilterBtn).toBeTruthy();
    eventFilterBtn.click();
    await waitNextTick();
    expect(container.querySelectorAll('[data-testid="cal-event-chip"]').length).toBe(0);

    // 4. 逾期抽屜涵蓋筆記內嵌 todo，且點擊「延至今天」透過 patchWorkspaceTask 雙向回寫
    expect(container.querySelector('[data-testid="calendar-overdue-count"]')?.textContent?.trim()).toBe('1');
    (container.querySelector('[data-testid="calendar-overdue-rail-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    const drawer = container.querySelector('[data-testid="calendar-overdue-drawer"]')!;
    expect(drawer.textContent).toContain('補交專案排期表');
    expect(drawer.textContent).toContain('週會記錄');

    const rescheduleBtn = container.querySelector(
      '[data-testid="overdue-reschedule-today-btn-note-meet-blk-overdue-2"]'
    ) as HTMLButtonElement;
    rescheduleBtn.click();
    await waitNextTick(20);
    expect(patchSpy).toHaveBeenCalledWith('ws-s1', 'note-meet', 'blk-overdue-2', {
      scheduledIso: todayIso,
    });
  });

  // =========================================================================
  // 5. 站內通知鈴鐺、單筆/全部標記已讀與到期提醒橫幅
  // =========================================================================
  it('TC-S1-NOTIF-01: 通知鈴鐺讀取未讀數、展開清單、單筆點擊已讀跳轉高亮、全部已讀及到期橫幅顯示', async () => {
    const sampleNotifs: NotificationItem[] = [
      {
        id: 'notif-1',
        userEmail: 'alice@nraft.do',
        kind: 'task_reminder',
        docId: 'doc-plan',
        blockId: 'blk-rem-1',
        payload: {
          title: '提交月報',
          content: '記得附上 KPI 圖表',
          dueIso: '2026-11-25',
        },
        readAt: 0,
        createdAt: Date.now(),
      },
      {
        id: 'notif-2',
        userEmail: 'alice@nraft.do',
        kind: 'task_reminder',
        docId: 'task-standalone-2',
        blockId: '__doc__',
        payload: {
          title: '續約網域',
          scheduledIso: '2026-11-26',
        },
        readAt: 0,
        createdAt: Date.now() - 60000,
      },
    ];

    vi.spyOn(ApiService, 'getNotifications').mockResolvedValue({
      notifications: sampleNotifs,
      unreadCount: 2,
    });
    vi.spyOn(ApiService, 'getReminders').mockResolvedValue({
      reminders: [],
      activeCount: 0,
      resolvedCount: 0,
    });
    const markReadSpy = vi.spyOn(ApiService, 'markNotificationsRead').mockImplementation(
      async (_ws, payload) => ({
        unreadCount: payload.all ? 0 : 1,
      })
    );
    const onSelectDoc = vi.fn();

    await fetchWorkspaceNotifications('ws-s1');
    expect(unreadNotificationCount.value).toBe(2);

    const { container, unmount } = mountComponent(
      h('div', null, [
        h(TabBar, {
          onSelectTab: vi.fn(),
          onCloseTab: vi.fn(),
          onNewTab: vi.fn(),
          onSelectDoc,
        }),
        h(TaskReminderBanner, { onSelectDoc }),
      ])
    );
    unmountFn = unmount;
    await waitNextTick();

    // 1. 鈴鐺顯示未讀徽章 "2"，且畫面上方顯示到期提醒橫幅
    expect(container.querySelector('[data-testid="notification-unread-badge"]')?.textContent?.trim()).toBe('2');
    const banner = container.querySelector('[data-testid="task-reminder-banner"]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('提交月報');

    // 2. 點擊鈴鐺展開通知清單
    (container.querySelector('[data-testid="notification-bell-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    const popover = container.querySelector('[data-testid="notification-popover"]');
    expect(popover).not.toBeNull();
    expect(popover?.textContent).toContain('提交月報');
    expect(popover?.textContent).toContain('續約網域');

    // 3. 點擊第一筆通知 -> 單筆標記已讀並跳轉至文件 + 設定 pendingJumpBlockId
    (container.querySelector('[data-testid="notification-item-notif-1"]') as HTMLButtonElement).click();
    await waitNextTick(20);
    expect(markReadSpy).toHaveBeenCalledWith('ws-s1', { ids: ['notif-1'] });
    expect(onSelectDoc).toHaveBeenCalledWith('doc-plan');
    expect(pendingJumpBlockId.value?.docId).toBe('doc-plan');
    expect(pendingJumpBlockId.value?.blockId).toBe('blk-rem-1');
    expect(container.querySelector('[data-testid="notification-unread-badge"]')?.textContent?.trim()).toBe('1');

    // 4. 再度展開並點右上角「⋯」選單內的「全部標記為已讀」 -> 呼叫 { all: true } 並清除未讀紅點
    (container.querySelector('[data-testid="notification-bell-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    (container.querySelector('[data-testid="notifications-more-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    (container.querySelector('[data-testid="notifications-mark-all-read-btn"]') as HTMLButtonElement).click();
    await waitNextTick(20);
    expect(markReadSpy).toHaveBeenCalledWith('ws-s1', { all: true });
    expect(container.querySelector('[data-testid="notification-unread-badge"]')).toBeNull();
  });

  // =========================================================================
  // 6. Pre-P0：存檔不再無條件拉取 getGraph/getMindmap & 私有筆記 UI 適配 & BlockEditor 跳轉高亮
  // =========================================================================
  it('TC-S1-PRE-P0-01: 私有筆記在 ShareExportModal 與 Header 不誤顯示「已公開」或無效公開連結', async () => {
    vi.spyOn(ApiService, 'getWorkspaceMembers').mockResolvedValue([]);

    const privateDoc = createMockDocument({
      id: 'doc-private-1',
      title: '內部會議草稿',
      isPublic: false,
      publicUrl: 'https://stale.example.com/old-slug',
      collaborationMode: 'collaborators_edit',
    });
    currentDoc.value = privateDoc;

    const { container, unmount } = mountComponent(
      h('div', null, [
        h(Header, { onPublish: vi.fn() }),
        h(ShareExportModal, {
          document: privateDoc,
          onClose: vi.fn(),
        }),
      ])
    );
    unmountFn = unmount;
    await waitNextTick();

    // 私有筆記不得在 Header 顯示殘留公開 URL，也不得在 ShareExportModal 顯示公開連結盒
    expect(container.querySelector('.nraft-header__public-link')).toBeNull();
    expect(container.querySelector('[data-testid="share-public-url-box"]')).toBeNull();
    const statusBar = container.querySelector('[data-testid="share-privacy-status"]');
    expect(statusBar?.getAttribute('data-privacy-state')).toBe('private');
    expect(statusBar?.textContent).toContain('私有狀態');

    // 切換為已顯式公開筆記時才顯示公開連結
    unmount();
    const publicDoc = createMockDocument({
      id: 'doc-public-1',
      title: '對外產品手冊',
      isPublic: true,
      publicUrl: 'https://pub.nraft.do/manual',
    });
    currentDoc.value = publicDoc;

    const m2 = mountComponent(
      h('div', null, [
        h(Header, { onPublish: vi.fn() }),
        h(ShareExportModal, {
          document: publicDoc,
          onClose: vi.fn(),
        }),
      ])
    );
    unmountFn = m2.unmount;
    await waitNextTick();
    expect(m2.container.querySelector('.nraft-header__public-link')).not.toBeNull();
    expect(m2.container.querySelector('[data-testid="share-public-url-box"]')?.textContent).toContain(
      'https://pub.nraft.do/manual'
    );
  });

  it('TC-S1-PRE-P0-02: handleSaveDoc 在編輯器視圖存檔不再無條件呼叫 getGraph 與 getMindmap，且 BlockEditor 支援區塊高亮', async () => {
    const sampleDoc: Document = createMockDocument({
      id: 'doc-save-perf',
      workspaceId: 'ws-s1',
      title: '效能驗證文檔',
      blocks: [
        createMockBlock({ id: 'blk-jump-target', type: 'todo', content: '高亮測試待辦', meta: { checked: false } }),
      ],
    });

    vi.spyOn(LocalDocStore, 'pruneExpiredDocs').mockResolvedValue(0);
    vi.spyOn(LocalDocStore, 'pruneRemovedWorkspaceDocs').mockResolvedValue(0 as any);
    vi.spyOn(LocalDocStore, 'putBatch').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(sampleDoc);
    vi.spyOn(LocalDocStore, 'getAllDocs').mockResolvedValue([sampleDoc]);
    vi.spyOn(ApiService, 'getMeta').mockResolvedValue({
      workspaceId: 'ws-s1',
      name: 'Sprint 1',
      folders: [],
      docMeta: {
        [sampleDoc.id]: {
          id: sampleDoc.id,
          folderId: '',
          title: sampleDoc.title,
          updatedAt: Date.now(),
        },
      },
    });
    vi.spyOn(ApiService, 'getTrash').mockResolvedValue({ docs: [], folders: [] });
    vi.spyOn(ApiService, 'getRecentDocs').mockResolvedValue([sampleDoc]);
    const getGraphSpy = vi.spyOn(ApiService, 'getGraph').mockResolvedValue({ nodes: [], links: [], backlinks: {} });
    const getMindmapSpy = vi.spyOn(ApiService, 'getMindmap').mockResolvedValue({ id: 'root', name: 'root', type: 'folder', children: [] });
    vi.spyOn(ApiService, 'getDoc').mockResolvedValue({ document: sampleDoc, backlinks: [], role: 'owner' });
    vi.spyOn(ApiService, 'getNotifications').mockResolvedValue({ notifications: [], unreadCount: 0 });
    vi.spyOn(ApiService, 'getReminders').mockResolvedValue({ reminders: [], activeCount: 0, resolvedCount: 0 });
    const saveDocSpy = vi.spyOn(ApiService, 'saveDoc').mockImplementation(async (_ws, d) => ({
      ...d,
      updatedAt: Date.now(),
    }));

    activeView.value = 'editor';
    currentDoc.value = sampleDoc;
    window.location.hash = `#doc=${sampleDoc.id}`;
    localStorage.setItem('nraft_last_view', 'editor');
    localStorage.setItem('nraft_active_doc_id', sampleDoc.id);

    const { container, unmount } = mountComponent(h(App, {}));
    unmountFn = unmount;
    await waitNextTick(120);

    // 清空初始化呼叫次數，專注驗證存檔（handleSaveDoc）本身是否觸發 getGraph/getMindmap
    getGraphSpy.mockClear();
    getMindmapSpy.mockClear();

    // 在編輯器內修改文字觸發自動存檔（500ms debounce）
    const titleInput = container.querySelector('.nraft-editor__title-input') as HTMLInputElement | null;
    expect(titleInput).not.toBeNull();
    titleInput!.value = '效能驗證文檔 (已更新)';
    titleInput!.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick(700);

    expect(saveDocSpy).toHaveBeenCalled();
    expect(getGraphSpy).not.toHaveBeenCalled();
    expect(getMindmapSpy).not.toHaveBeenCalled();

    // 清理 hash 與 localStorage 避免污染後續測試
    window.location.hash = '';
    localStorage.removeItem('nraft_last_view');
    localStorage.removeItem('nraft_active_doc_id');

    // 額外確認原始碼中 handleSaveDoc 僅在 graph / mindmap 視圖下條件刷新
    const appSrc = fs.readFileSync(path.resolve(__dirname, '../../src/app.tsx'), 'utf-8');
    expect(appSrc).toContain("if (activeView.value === 'graph')");
    expect(appSrc).toContain("else if (activeView.value === 'mindmap')");

    // 驗證 BlockEditor 監聽 pendingJumpBlockId 執行捲動與套用高亮 class
    unmount();
    pendingJumpBlockId.value = { docId: sampleDoc.id, blockId: 'blk-jump-target', seq: 99 };
    const edMount = mountComponent(
      h(BlockEditor, {
        document: sampleDoc,
        allDocs: [],
        backlinks: [],
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
      })
    );
    unmountFn = edMount.unmount;
    await waitNextTick(80);
    const blockEl = document.getElementById('block-blk-jump-target');
    expect(blockEl).not.toBeNull();
    expect(blockEl?.classList.contains('nraft-block-row--jump-highlight')).toBe(true);
    expect(pendingJumpBlockId.value).toBeNull();
  });

  // =========================================================================
  // 7. Verifier 回歸：FE-1 Go omitempty 清除不復活 + FE-2 HTTP 403 不吞錯不誤報成功
  // =========================================================================
  it('TC-S1-FE1-OMITEMPTY: Go omitempty 省略已清除的 ISO 日期與提醒後，syncTaskDocMetadata 與 TasksHub 不得讓舊值幽靈復活', async () => {
    // 預先存在帶有舊排程、截止日與提醒的 workspaceMeta
    workspaceMeta.value = {
      workspaceId: 'ws-s1',
      name: 'Sprint 1 空間',
      folders: [],
      docMeta: {
        'task-clear-1': {
          id: 'task-clear-1',
          title: '待清除排程任務',
          isTask: true,
          taskStatus: 'in_progress',
          taskSchedule: '11月25日 星期三',
          taskScheduledIso: '2026-11-25',
          taskDueDate: '2026-11-26',
          taskDueIso: '2026-11-26',
          taskReminder: '11/25 09:00',
          taskReminderAt: 1795482000000,
          updatedAt: 1000,
        },
      },
    };

    // 模擬 Go 後端回傳清除後之 Document（omitempty 省略 taskScheduledIso / taskDueIso / taskReminderAt / taskSchedule）
    const clearedDocFromGo: Document = {
      id: 'task-clear-1',
      workspaceId: 'ws-s1',
      folderId: '',
      title: '待清除排程任務',
      isTask: true,
      taskStatus: 'todo',
      createdAt: 500,
      updatedAt: 2000,
      blocks: [],
    };
    syncTaskDocMetadata(clearedDocFromGo);

    const syncedMeta = workspaceMeta.value.docMeta['task-clear-1'];
    expect(syncedMeta.taskStatus).toBe('todo');
    expect(syncedMeta.taskScheduledIso).toBeUndefined();
    expect(syncedMeta.taskDueIso).toBeUndefined();
    expect(syncedMeta.taskReminderAt).toBeUndefined();
    expect(syncedMeta.taskSchedule).toBeUndefined();

    // 即使 docMeta 殘留舊 taskSchedule / taskDueDate / taskReminder，TasksHub 取得權威空值 UnifiedTaskItem 時亦不得復活舊日期
    workspaceMeta.value.docMeta['task-clear-1'].taskSchedule = '2026-11-25';
    workspaceMeta.value.docMeta['task-clear-1'].taskDueDate = '2026-11-26';
    workspaceMeta.value.docMeta['task-clear-1'].taskReminder = '09:00';

    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(undefined);
    vi.spyOn(ApiService, 'getWorkspaceTasks').mockResolvedValue({
      tasks: [
        {
          taskKey: 'task-clear-1::__doc__',
          docId: 'task-clear-1',
          blockId: '__doc__',
          isStandalone: true,
          docTitle: '任務收件匣',
          content: '待清除排程任務',
          status: 'todo',
          updatedAt: 2000,
        },
      ],
      counts: { inbox: 1, today: 0, upcoming: 0, overdue: 0, all: 1 },
    });

    const { container, unmount } = mountComponent(
      h(TasksHub, {
        docMeta: workspaceMeta.value.docMeta,
        onSelectDoc: vi.fn(),
        onSaveDoc: vi.fn(),
        onNewDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick(30);

    expect(container.textContent).toContain('待清除排程任務');
    expect(container.querySelector('.nui-task-schedule-badge')).toBeNull();
    expect(container.querySelector('.nui-task-schedule-badge--due')).toBeNull();
    expect(container.querySelector('.nui-task-schedule-badge--reminder')).toBeNull();
  });

  it('TC-S1-FE2-HTTP403: 後端回傳 HTTP 403 Forbidden 時，TasksHub 與 CalendarView 均維持原狀態並顯示錯誤提示（絕不吞錯誤報成功）', async () => {
    const todayIso = toLocalIsoDate();
    const pastIso = toLocalIsoDate(new Date(Date.now() - 2 * 86400000));

    // 透過真實 fetch 403 驗證 ApiService.handleErrorResponse 會正確掛載 status = 403
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'viewer cannot modify tasks' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    let capturedErr: any = null;
    try {
      await ApiService.patchWorkspaceTask('ws-s1', 'task-ro-1', '__doc__', { status: 'done' });
    } catch (e) {
      capturedErr = e;
    }
    expect(capturedErr).toBeInstanceOf(Error);
    expect(capturedErr.status).toBe(403);

    // 1. 驗證 TasksHub 勾選與修改排程遇到 HTTP 403 時，不誤改勾選態、不彈成功提示
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(undefined);
    vi.spyOn(ApiService, 'getWorkspaceTasks').mockResolvedValue({
      tasks: [
        {
          taskKey: 'task-ro-1::__doc__',
          docId: 'task-ro-1',
          blockId: '__doc__',
          isStandalone: true,
          docTitle: '任務收件匣',
          content: '唯讀成員測試任務',
          status: 'todo',
          scheduledIso: todayIso,
          updatedAt: 2000,
        },
      ],
      counts: { inbox: 1, today: 1, upcoming: 0, overdue: 0, all: 1 },
    });
    const forbiddenErr = Object.assign(new Error('viewer cannot modify tasks'), { status: 403 });
    vi.spyOn(ApiService, 'patchWorkspaceTask').mockRejectedValue(forbiddenErr);
    const onSaveDoc = vi.fn();

    const hubMount = mountComponent(
      h(TasksHub, {
        docMeta: {},
        onSelectDoc: vi.fn(),
        onSaveDoc,
        onNewDoc: vi.fn(),
      })
    );
    unmountFn = hubMount.unmount;
    await waitNextTick(30);

    const checkBtn = hubMount.container.querySelector('.nui-task-check') as HTMLElement;
    expect(checkBtn).not.toBeNull();
    expect(checkBtn.classList.contains('checked')).toBe(false);
    checkBtn.click();
    await waitNextTick(25);

    expect(checkBtn.classList.contains('checked')).toBe(false);
    expect(onSaveDoc).not.toHaveBeenCalled();
    expect(toastMessage.value?.text).toContain('失敗');
    expect(toastMessage.value?.text).not.toContain('已標記為完成');

    // 行內排程遇到 403 也應報錯且不變動日期
    toastMessage.value = null;
    (
      hubMount.container.querySelector(
        '[data-testid="task-inline-schedule-btn-task-ro-1-task-doc-task-ro-1"]'
      ) as HTMLButtonElement
    ).click();
    await waitNextTick();
    const schedInput = hubMount.container.querySelector(
      '[data-testid="inline-schedule-date-input"]'
    ) as HTMLInputElement;
    schedInput.value = '2026-12-10';
    schedInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    (
      hubMount.container.querySelector('[data-testid="inline-schedule-save-btn"]') as HTMLButtonElement
    ).click();
    await waitNextTick(25);
    expect(toastMessage.value?.text).toContain('失敗');
    expect(toastMessage.value?.text).not.toContain('已更新任務排程與提醒設定');

    hubMount.unmount();

    // 2. 驗證 CalendarView 勾選與逾期順延遇到 HTTP 403 時，維持原狀並提示失敗
    toastMessage.value = null;
    vi.spyOn(ApiService, 'getWorkspaceTasks').mockImplementation(async (_ws, params) => {
      if (params?.view === 'overdue') {
        return {
          tasks: [
            {
              taskKey: 'note-ro::blk-ro-2',
              docId: 'note-ro',
              blockId: 'blk-ro-2',
              isStandalone: false,
              docTitle: '唯讀筆記',
              content: '不可修改的逾期待辦',
              status: 'todo',
              scheduledIso: pastIso,
              updatedAt: 1000,
            },
          ],
          counts: { inbox: 0, today: 1, upcoming: 0, overdue: 1, all: 2 },
        };
      }
      return {
        tasks: [
          {
            taskKey: 'note-ro::blk-ro-1',
            docId: 'note-ro',
            blockId: 'blk-ro-1',
            isStandalone: false,
            docTitle: '唯讀筆記',
            content: '不可勾選的今日待辦',
            status: 'todo',
            scheduledIso: todayIso,
            updatedAt: 2000,
          },
        ],
        counts: { inbox: 0, today: 1, upcoming: 0, overdue: 1, all: 2 },
      };
    });

    const calMount = mountComponent(
      h(CalendarView, {
        docMeta: {},
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onSaveDoc,
      })
    );
    unmountFn = calMount.unmount;
    await waitNextTick(30);

    const calToggle = calMount.container.querySelector(
      '[data-testid="cal-task-toggle-note-ro-blk-ro-1"]'
    ) as HTMLButtonElement;
    expect(calToggle).not.toBeNull();
    expect(calToggle.textContent?.trim()).toBe('☐');
    calToggle.click();
    await waitNextTick(25);

    expect(calToggle.textContent?.trim()).toBe('☐');
    expect(onSaveDoc).not.toHaveBeenCalled();
    expect(toastMessage.value?.text).toContain('失敗');

    // 逾期抽屜按「延至今天」遇到 403 -> 逾期計數仍為 1 且提示失敗
    toastMessage.value = null;
    (calMount.container.querySelector('[data-testid="calendar-overdue-rail-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    (
      calMount.container.querySelector(
        '[data-testid="overdue-reschedule-today-btn-note-ro-blk-ro-2"]'
      ) as HTMLButtonElement
    ).click();
    await waitNextTick(25);

    expect(calMount.container.querySelector('[data-testid="calendar-overdue-count"]')?.textContent?.trim()).toBe('1');
    expect(toastMessage.value?.text).toContain('失敗');
  });
});
