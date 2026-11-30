import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import fs from 'node:fs';
import path from 'node:path';
import { CalendarView } from '../../src/components/Calendar/CalendarView';
import { TasksHub } from '../../src/components/Tasks/TasksHub';
import { activeView, activeTaskInboxDocId, toastMessage, sidebarCollapsed } from '../../src/state/ui';
import { workspaceMeta, currentDocRole } from '../../src/state/docs';
import { token } from '../../src/state/auth';
import { breakpoint } from '../../src/state/responsive';
import { LocalDocStore } from '../../src/services/idb';
import { ApiService } from '../../src/services/api';
import { createMockDocument, mountComponent, waitNextTick } from '../test_helpers';
import type { Document } from '../../src/types';

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, '../..', relPath), 'utf8');
}

describe('全域 Popup 層級修正、深色日曆 UI 補強與收件匣建立並開啟修復回歸測試', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    token.value = 'test-token';
    currentDocRole.value = 'owner';
    activeView.value = 'tasks';
    activeTaskInboxDocId.value = null;
    sidebarCollapsed.value = false;
    toastMessage.value = null;
    breakpoint.value = 'desktop';
    workspaceMeta.value = {
      workspaceId: 'ws-test',
      folders: [],
      docMeta: {
        'unrelated-note': {
          id: 'unrelated-note',
          folderId: '',
          title: '不該被誤開的無關筆記',
          createdAt: Date.now() - 10000,
          updatedAt: Date.now() - 10000,
        },
      },
      settings: {},
    };
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 1. 全域 Popup / Toast Z-Index 階梯與 DOM 順序檢查
  // =========================================================================
  it('TC-UI-ZINDEX-01: app.tsx 中 Toast 置於所有 Modal 之後，且樣式層級嚴格高於模糊背景與右鍵選單', () => {
    const appSource = readProjectFile('src/app.tsx');
    const toastIdx = appSource.lastIndexOf('<Toast');
    const settingsModalIdx = appSource.lastIndexOf('showWorkspaceSettingsModal.value');
    const createWsModalIdx = appSource.lastIndexOf('showCreateWorkspaceModal.value');
    const publishModalIdx = appSource.lastIndexOf('showPublishModal.value');

    expect(toastIdx).toBeGreaterThan(settingsModalIdx);
    expect(toastIdx).toBeGreaterThan(createWsModalIdx);
    expect(toastIdx).toBeGreaterThan(publishModalIdx);

    const mainScss = readProjectFile('src/styles/main.scss');
    const rwdModalsScss = readProjectFile('src/styles/_rwd_modals.scss');

    // Toast 具備全站最高層級 (2147483000) 壓過所有模糊背景與彈窗卡片
    expect(mainScss).toMatch(/\.nraft-toast\s*\{[\s\S]*?z-index:\s*2147483000\s*!important;/);
    expect(rwdModalsScss).toMatch(/\.nraft-toast\s*\{[\s\S]*?z-index:\s*2147483000\s*!important;/);

    // 頂欄 TabBar 不再停留在 z-index: 50，避免 Quick Open 浮層被畫布遮擋
    expect(mainScss).toMatch(/\.nraft-tabbar\s*\{[\s\S]*?z-index:\s*5000;/);

    // nraft-modal-overlay 與其他彈窗維持統一階梯且全部遠低於 .nraft-toast
    expect(mainScss).toMatch(/\.nraft-modal-overlay\s*\{[\s\S]*?z-index:\s*10000;/);
    expect(mainScss).toMatch(/\.nui-modal-overlay\s*\{[\s\S]*?z-index:\s*10000;/);
    expect(mainScss).toMatch(/\.nui-new-task-overlay\s*\{[\s\S]*?z-index:\s*10000\s*!important;/);
    expect(mainScss).toMatch(/\.nui-new-doc-dropdown\s*\{[\s\S]*?z-index:\s*1500;/);
    expect(mainScss).toMatch(/\.nraft-nui-share-popover\s*\{[\s\S]*?z-index:\s*1600;/);
    expect(mainScss).toMatch(/\.nui-ws-switcher-dropdown\s*\{[\s\S]*?z-index:\s*1500;/);

    // 側欄容器本身不應設定 z-index: 20 將內部浮層鎖死於工作區之下
    const sidebarMatch = mainScss.match(/&__sidebar\s*\{[\s\S]*?&--collapsed/);
    expect(sidebarMatch?.[0] || '').not.toMatch(/z-index:\s*20;/);
  });

  // =========================================================================
  // 2. 深色模式下日曆頁面 UI 樣式補強與語意變數覆蓋檢查
  // =========================================================================
  it('TC-DARK-CAL-01: CSS 變數 (--bg-elevated 等) 與 15.6 月曆深色高對比樣式完整覆蓋', () => {
    const mainScss = readProjectFile('src/styles/main.scss');

    expect(mainScss).toContain('--bg-elevated: #232328;');
    expect(mainScss).toContain('--border-subtle: rgba(255, 255, 255, 0.12);');

    const calDarkStart = mainScss.indexOf('/* 15.6 月曆視圖');
    const calDarkEnd = mainScss.indexOf('/* 15.7 文件編輯器');
    expect(calDarkStart).toBeGreaterThan(-1);
    expect(calDarkEnd).toBeGreaterThan(calDarkStart);
    const calDarkBlock = mainScss.slice(calDarkStart, calDarkEnd);

    const requiredDarkSelectors = [
      '.nui-calendar-add-circle-btn',
      '.nui-calendar-month-nav',
      '.nui-cal-current-label',
      '.nui-cal-filter-pill',
      '&.active',
      '.nui-calendar-two-column-layout',
      '.nui-mini-calendar-picker',
      '.nui-timeline-note-card',
      '.nui-calendar-month-banner',
      '&--other-month',
      '&--today',
      '&--selected',
      '.cal-daily-note-chip',
      '.cal-quick-action-pill',
      '.floating-date-card',
      '.date-main',
      '.date-sub',
      '.nui-calendar-side-rail',
      '.nui-calendar-side-drawer',
      '.drawer-task-item',
    ];
    for (const sel of requiredDarkSelectors) {
      expect(calDarkBlock).toContain(sel);
    }
  });

  // =========================================================================
  // 3. CalendarView：切換分類與「建立並開啟」真實寫入與開啟任務收件匣
  // =========================================================================
  it('TC-CAL-CREATE-OPEN-01: CalendarView 彈窗支援切換分類，點擊建立並開啟可同步 meta 並切換至 TasksHub 詳細頁', async () => {
    activeView.value = 'calendar';
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    const createdDoc = createMockDocument({ id: 'task-cal-99', title: '季度預算盤點' });
    const onQuickCreateDoc = vi.fn().mockResolvedValue(createdDoc);
    const onSaveDoc = vi.fn().mockResolvedValue(undefined);

    const { container, unmount } = mountComponent(
      h(CalendarView, {
        docMeta: workspaceMeta.value!.docMeta,
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onSaveDoc,
        onQuickCreateDoc,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    // 點擊頂部 + 開啟快速新增任務彈窗
    const addBtn = container.querySelector('.nui-calendar-add-circle-btn') as HTMLButtonElement;
    addBtn.click();
    await waitNextTick();

    // 開啟左上角「收件匣 v」分類下拉選單，切換成「工作專案」
    const catBtn = container.querySelector('[data-testid="new-task-category-btn"]') as HTMLButtonElement;
    expect(catBtn).toBeTruthy();
    catBtn.click();
    await waitNextTick();

    const workOpt = container.querySelector('[data-testid="new-task-category-option-work"]') as HTMLButtonElement;
    expect(workOpt).toBeTruthy();
    workOpt.click();
    await waitNextTick();
    expect(catBtn.textContent).toContain('工作專案');

    // 輸入任務名稱並點擊「建立並開啟」
    const input = container.querySelector('.popover-text-input') as HTMLInputElement;
    input.value = '季度預算盤點';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    const submitBtn = container.querySelector('[data-testid="new-task-submit-btn"]') as HTMLButtonElement;
    expect(submitBtn.textContent).toContain('建立並開啟');
    submitBtn.click();
    await waitNextTick();
    await waitNextTick();

    expect(onQuickCreateDoc).toHaveBeenCalledWith('季度預算盤點');
    expect(onSaveDoc).toHaveBeenCalledTimes(1);
    const savedArg = onSaveDoc.mock.calls[0][0] as Document;
    expect(savedArg.isTask).toBe(true);
    expect(savedArg.taskCategory).toBe('work');
    expect(savedArg.blocks[0].meta?.category).toBe('工作專案');

    // 已立即寫入 meta 並切換到任務中心且指定開啟該任務
    expect(workspaceMeta.value?.docMeta['task-cal-99']?.isTask).toBe(true);
    expect(activeView.value).toBe('tasks');
    expect(activeTaskInboxDocId.value).toBe('task-cal-99');
  });

  it('TC-CAL-CREATE-OPEN-02: CalendarView 建立失敗 (Failed to fetch) 時在彈窗內清晰報錯並觸發 Toast，不靜默關閉', async () => {
    activeView.value = 'calendar';
    const onQuickCreateDoc = vi.fn().mockRejectedValue(new Error('Failed to fetch'));

    const { container, unmount } = mountComponent(
      h(CalendarView, {
        docMeta: workspaceMeta.value!.docMeta,
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onQuickCreateDoc,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    (container.querySelector('.nui-calendar-add-circle-btn') as HTMLButtonElement).click();
    await waitNextTick();

    const input = container.querySelector('.popover-text-input') as HTMLInputElement;
    input.value = 'Dennis會晚上班';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    (container.querySelector('[data-testid="new-task-submit-btn"]') as HTMLButtonElement).click();
    await waitNextTick();

    // 彈窗保持開啟並保留使用者輸入內容，錯誤訊息直接顯示於彈窗內及 Toast
    const overlay = container.querySelector('[data-testid="new-task-modal-overlay"]');
    expect(overlay).toBeTruthy();
    const errorBanner = container.querySelector('[data-testid="new-task-error-banner"]');
    expect(errorBanner?.textContent).toContain('Failed to fetch');
    expect((container.querySelector('.popover-text-input') as HTMLInputElement).value).toBe('Dennis會晚上班');
    expect(toastMessage.value?.text).toContain('Failed to fetch');
    expect(activeView.value).toBe('calendar');
  });

  // =========================================================================
  // 4. TasksHub：建立並開啟直達視圖 A、視圖 A 內建開窗、失敗拒絕假開無關筆記
  // =========================================================================
  it('TC-TASK-CREATE-OPEN-01: TasksHub 收件匣彈窗點擊「建立並開啟」即刻進入任務詳細頁，且在詳細頁內可再次開窗', async () => {
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(undefined);
    vi.spyOn(ApiService, 'getDoc').mockResolvedValue({ document: null as any });

    const createdDoc = createMockDocument({ id: 'task-hub-101', title: '預約年度健檢' });
    const onQuickCreateDoc = vi.fn().mockResolvedValue(createdDoc);
    const onSaveDoc = vi.fn().mockResolvedValue(undefined);

    const { container, unmount } = mountComponent(
      h(TasksHub, {
        docMeta: workspaceMeta.value!.docMeta,
        onSelectDoc: vi.fn(),
        onSaveDoc,
        onQuickCreateDoc,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    // 點擊 TasksHub 頂部 + 新增任務
    (container.querySelector('.nui-add-task-btn') as HTMLButtonElement).click();
    await waitNextTick();

    // 切換分類為「個人待辦」
    (container.querySelector('[data-testid="new-task-category-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    (container.querySelector('[data-testid="new-task-category-option-personal"]') as HTMLButtonElement).click();
    await waitNextTick();

    const input = container.querySelector('.popover-text-input') as HTMLInputElement;
    input.value = '預約年度健檢';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    (container.querySelector('[data-testid="new-task-submit-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    await waitNextTick();

    // 應已進入視圖 A：任務收件匣詳細頁 (.nraft-nui-task-detail-page)
    const detailPage = container.querySelector('.nraft-nui-task-detail-page');
    expect(detailPage).toBeTruthy();
    expect(container.querySelector('.topbar-center-title')?.textContent).toBe('預約年度健檢');
    expect(workspaceMeta.value?.docMeta['task-hub-101']?.taskCategory).toBe('personal');

    // 在視圖 A 內點擊左下角「新增收件匣任務」按鈕，也應能順利再次打開 NewTaskModal
    const innerNewTaskBtn = container.querySelector('[title="新增收件匣任務"]') as HTMLButtonElement;
    expect(innerNewTaskBtn).toBeTruthy();
    innerNewTaskBtn.click();
    await waitNextTick();
    expect(container.querySelector('[data-testid="new-task-modal-overlay"]')).toBeTruthy();
  });

  it('TC-TASK-CREATE-OPEN-02: TasksHub 建立任務失敗時禁止拿無關文件充數開頁，維持彈窗呈現明確錯誤', async () => {
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(undefined);
    const onQuickCreateDoc = vi.fn().mockRejectedValue(new Error('Network offline'));

    const { container, unmount } = mountComponent(
      h(TasksHub, {
        docMeta: workspaceMeta.value!.docMeta,
        onSelectDoc: vi.fn(),
        onSaveDoc: vi.fn(),
        onQuickCreateDoc,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    (container.querySelector('.nui-add-task-btn') as HTMLButtonElement).click();
    await waitNextTick();

    const input = container.querySelector('.popover-text-input') as HTMLInputElement;
    input.value = '不能假開的任務';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    (container.querySelector('[data-testid="new-task-submit-btn"]') as HTMLButtonElement).click();
    await waitNextTick();

    expect(container.querySelector('.nraft-nui-task-detail-page')).toBeNull();
    expect(container.querySelector('[data-testid="new-task-modal-overlay"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="new-task-error-banner"]')?.textContent).toContain('Network offline');
    expect(toastMessage.value?.text).toContain('Network offline');
  });
});
