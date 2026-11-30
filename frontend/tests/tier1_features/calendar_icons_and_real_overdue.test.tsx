import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { CalendarView } from '../../src/components/Calendar/CalendarView';
import {
  isTaskOverdue,
  parseTaskDateForOverdue,
  buildTodayScheduleString,
} from '../../src/utils/taskOverdue';
import { workspaceMeta } from '../../src/state/docs';
import { LocalDocStore } from '../../src/services/idb';
import { ApiService } from '../../src/services/api';
import { toastMessage } from '../../src/state/ui';
import { mountComponent, waitNextTick, createMockDocument } from '../test_helpers';
import type { DocSummary, Document } from '../../src/types';

describe('CalendarView 圖示尺寸置中優化、移除未排程與真實逾期任務功能回歸測試', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    toastMessage.value = null;
    workspaceMeta.value = null;
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 1. 純函式：日期解析與逾期條件邊界驗證
  // =========================================================================
  it('TC-OVERDUE-UTIL-01: 正確判定各類日期格式、跨年與狀態排除（已完成/取消/未來/純星期）', () => {
    const fixedNow = new Date(2026, 10, 24, 14, 0, 0); // 2026-11-24 週二

    // 過去日期應判定逾期
    expect(isTaskOverdue({ isTask: true, taskSchedule: '昨天' }, fixedNow)).toBe(true);
    expect(isTaskOverdue({ isTask: true, taskSchedule: '前天' }, fixedNow)).toBe(true);
    expect(isTaskOverdue({ isTask: true, taskSchedule: '11月19日 星期四' }, fixedNow)).toBe(true);
    expect(isTaskOverdue({ isTask: true, taskSchedule: '2026-11-20' }, fixedNow)).toBe(true);
    expect(isTaskOverdue({ isTask: true, taskDueDate: '2026-11-23' }, fixedNow)).toBe(true);

    // 跨年邊界：2027-01-05 看 12月28日 應推斷為 2026-12-28（已逾期）
    const janNow = new Date(2027, 0, 5);
    expect(parseTaskDateForOverdue('12月28日', janNow)?.getFullYear()).toBe(2026);
    expect(isTaskOverdue({ isTask: true, taskSchedule: '12月28日 星期一' }, janNow)).toBe(true);

    // 跨年邊界：2026-12-28 看 1月3日 應推斷為 2027-01-03（未逾期）
    const decNow = new Date(2026, 11, 28);
    expect(parseTaskDateForOverdue('1月3日', decNow)?.getFullYear()).toBe(2027);
    expect(isTaskOverdue({ isTask: true, taskSchedule: '1月3日' }, decNow)).toBe(false);

    // taskDueDate 優先於 taskSchedule
    expect(
      isTaskOverdue({ isTask: true, taskSchedule: '11月10日', taskDueDate: '明天' }, fixedNow)
    ).toBe(false);
    expect(
      isTaskOverdue({ isTask: true, taskSchedule: '今天', taskDueDate: '昨天' }, fixedNow)
    ).toBe(true);

    // 今日 / 未來 / 純星期 / 已完成 / 已取消 / 非任務 / 軟刪除 不可誤判為逾期
    expect(isTaskOverdue({ isTask: true, taskSchedule: '今天' }, fixedNow)).toBe(false);
    expect(isTaskOverdue({ isTask: true, taskSchedule: '11月24日 星期二' }, fixedNow)).toBe(false);
    expect(isTaskOverdue({ isTask: true, taskSchedule: '明天' }, fixedNow)).toBe(false);
    expect(isTaskOverdue({ isTask: true, taskSchedule: '12月1日' }, fixedNow)).toBe(false);
    expect(isTaskOverdue({ isTask: true, taskSchedule: '星期四' }, fixedNow)).toBe(false);
    expect(isTaskOverdue({ isTask: true, taskSchedule: '昨天', taskChecked: true }, fixedNow)).toBe(false);
    expect(isTaskOverdue({ isTask: true, taskSchedule: '昨天', taskCanceled: true }, fixedNow)).toBe(false);
    expect(isTaskOverdue({ isTask: false, taskSchedule: '昨天' }, fixedNow)).toBe(false);
    expect(isTaskOverdue({ isTask: true, taskSchedule: '昨天', deletedAt: 1700000000 }, fixedNow)).toBe(false);
  });

  // =========================================================================
  // 2. UI 圖示（放大與 SVG 置中）與移除「未排程」+ 0 逾期不顯示假 6
  // =========================================================================
  it('TC-CAL-UI-01: 導航/篩選/搜尋按鈕改用清晰的向量 SVG 圖示，且右側欄僅保留真實逾期 (0 時不顯示假 6)', async () => {
    const { container, unmount } = mountComponent(
      h(CalendarView, {
        docMeta: {},
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    // 1. 驗證三組圖示皆已置換為清晰的向量 SVG（不再是純文字 ⊖ 或空 span）
    const navTodayBtn = container.querySelector(
      'div[aria-label="月份切換導航"] > button[aria-label="回到今天"]'
    ) as HTMLButtonElement;
    const toolbarTodayBtn = container.querySelector(
      'div[aria-label="月曆項目篩選"] > button[aria-label="回到今天"]'
    ) as HTMLButtonElement;
    const searchBtn = container.querySelector('button[aria-label="搜尋日曆項目"]') as HTMLButtonElement;

    expect(navTodayBtn.querySelector('svg')).not.toBeNull();
    expect(navTodayBtn.textContent?.trim()).toBe('');
    expect(Number(navTodayBtn.querySelector('svg')?.getAttribute('width'))).toBeGreaterThanOrEqual(16);

    expect(toolbarTodayBtn.querySelector('svg')).not.toBeNull();
    expect(toolbarTodayBtn.textContent?.trim()).toBe('');
    expect(Number(toolbarTodayBtn.querySelector('svg')?.getAttribute('width'))).toBeGreaterThanOrEqual(17);

    expect(searchBtn.querySelector('.search-icon svg')).not.toBeNull();
    expect(searchBtn.querySelector('.chevron svg')).not.toBeNull();
    expect(Number(searchBtn.querySelector('.search-icon svg')?.getAttribute('width'))).toBeGreaterThanOrEqual(16);

    // 2. 右側欄不再包含 Unscheduled / 未排程，且真實計數顯示 0（無假 6）
    const asideText = container.querySelector('aside.nui-calendar-side-rail')?.textContent || '';
    expect(asideText).not.toContain('Unscheduled');
    expect(asideText).not.toContain('未排程');
    expect(container.querySelector('[data-testid="calendar-overdue-count"]')?.textContent?.trim()).toBe('0');
    expect(
      container.querySelector('[data-testid="calendar-overdue-rail-btn"]')?.classList.contains('side-rail-btn--has-overdue')
    ).toBe(false);
  });

  // =========================================================================
  // 3. 逾期抽屜實測互動：正確篩出、勾選完成、一鍵順延至今天
  // =========================================================================
  it('TC-OVERDUE-FLOW-01: 逾期抽屜實測支援勾選完成與一鍵「延至今天」，並同步更新日曆格與持久化', async () => {
    const now = new Date();
    const pastDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 3);
    const pastIso = `${pastDate.getFullYear()}-${String(pastDate.getMonth() + 1).padStart(2, '0')}-${String(
      pastDate.getDate()
    ).padStart(2, '0')}`;
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const tomorrowIso = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(
      tomorrow.getDate()
    ).padStart(2, '0')}`;

    const metaMap: Record<string, DocSummary> = {
      'over-1': {
        id: 'over-1',
        folderId: '',
        title: '補繳報表 (過期3天)',
        isTask: true,
        taskChecked: false,
        taskSchedule: pastIso,
        updatedAt: Date.now() - 10000,
      },
      'over-2': {
        id: 'over-2',
        folderId: '',
        title: '電話回覆客戶 (昨天到期)',
        isTask: true,
        taskChecked: false,
        taskDueDate: '昨天',
        updatedAt: Date.now() - 5000,
      },
      'done-old': {
        id: 'done-old',
        folderId: '',
        title: '已完成的舊任務',
        isTask: true,
        taskChecked: true,
        taskSchedule: pastIso,
        updatedAt: Date.now() - 20000,
      },
      'future-1': {
        id: 'future-1',
        folderId: '',
        title: '明天待辦',
        isTask: true,
        taskChecked: false,
        taskSchedule: tomorrowIso,
        updatedAt: Date.now(),
      },
    };

    workspaceMeta.value = {
      workspaceId: 'ws-test',
      folders: [],
      docMeta: { ...metaMap },
      settings: {},
    };

    vi.spyOn(LocalDocStore, 'getDoc').mockImplementation(async (id: string) =>
      createMockDocument({
        id,
        title: metaMap[id]?.title || id,
        isTask: true,
        taskChecked: !!metaMap[id]?.taskChecked,
        taskSchedule: metaMap[id]?.taskSchedule,
        taskDueDate: metaMap[id]?.taskDueDate,
        blocks: [{ id: `blk-${id}`, type: 'todo', content: metaMap[id]?.title || id, meta: { checked: false } }],
      })
    );
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    vi.spyOn(ApiService, 'getDoc').mockResolvedValue({ document: null as any });
    const onSaveDoc = vi.fn().mockImplementation(async (doc: Document) => {
      if (workspaceMeta.value) {
        workspaceMeta.value = {
          ...workspaceMeta.value,
          docMeta: {
            ...workspaceMeta.value.docMeta,
            [doc.id]: {
              ...workspaceMeta.value.docMeta[doc.id],
              taskChecked: doc.taskChecked,
              taskSchedule: doc.taskSchedule,
              taskDueDate: doc.taskDueDate,
              updatedAt: doc.updatedAt,
            },
          },
        };
      }
    });

    // 以動態 reactive 讀取最新 meta 重掛檢驗
    const { container, unmount } = mountComponent(
      h(CalendarView, {
        docMeta: workspaceMeta.value.docMeta,
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onSaveDoc,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    // 1. 應精確顯示 2 個逾期任務，帶紅字警示樣式
    const railBtn = container.querySelector('[data-testid="calendar-overdue-rail-btn"]') as HTMLButtonElement;
    expect(railBtn.classList.contains('side-rail-btn--has-overdue')).toBe(true);
    expect(container.querySelector('[data-testid="calendar-overdue-count"]')?.textContent?.trim()).toBe('2');

    // 2. 展開側抽屜檢查內容：包含 over-1 與 over-2，不含 done-old 與 future-1
    railBtn.click();
    await waitNextTick();
    const drawer = container.querySelector('[data-testid="calendar-overdue-drawer"]')!;
    expect(drawer).not.toBeNull();
    expect(drawer.textContent).toContain('補繳報表 (過期3天)');
    expect(drawer.textContent).toContain('電話回覆客戶 (昨天到期)');
    expect(drawer.textContent).not.toContain('已完成的舊任務');
    expect(drawer.textContent).not.toContain('明天待辦');

    // 3. 點擊 over-1 的「延至今天」按鈕
    const rescheduleBtn = container.querySelector('[data-testid="overdue-reschedule-today-btn-over-1"]') as HTMLButtonElement;
    rescheduleBtn.click();
    await waitNextTick();
    await waitNextTick();

    expect(onSaveDoc).toHaveBeenCalledTimes(1);
    const savedRescheduled = onSaveDoc.mock.calls[0][0] as Document;
    expect(savedRescheduled.id).toBe('over-1');
    expect(savedRescheduled.taskSchedule).toBe(buildTodayScheduleString(now));
    expect(isTaskOverdue(savedRescheduled, now)).toBe(false);

    // 4. 點擊 over-2 的勾選完成按鈕
    const completeBtn = container.querySelector('[data-testid="overdue-complete-btn-over-2"]') as HTMLButtonElement;
    completeBtn.click();
    await waitNextTick();
    await waitNextTick();

    expect(onSaveDoc).toHaveBeenCalledTimes(2);
    const savedCompleted = onSaveDoc.mock.calls[1][0] as Document;
    expect(savedCompleted.id).toBe('over-2');
    expect(savedCompleted.taskChecked).toBe(true);
    expect(isTaskOverdue(savedCompleted, now)).toBe(false);
  });
});
