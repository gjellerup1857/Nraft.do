import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import fs from 'node:fs';
import path from 'node:path';
import '../test_helpers';
import { getBreakpoint, updateViewportDimensions } from '../../src/state/responsive';
import {
  activeTaskInboxDocId,
  activeView,
  showAISidebar,
  sidebarCollapsed,
} from '../../src/state/ui';
import { currentWorkspaceId, token } from '../../src/state/auth';
import { workspaceMeta } from '../../src/state/docs';
import { LocalDocStore } from '../../src/services/idb';
import { ApiService } from '../../src/services/api';
import { TasksHub } from '../../src/components/Tasks/TasksHub';
import { CalendarView } from '../../src/components/Calendar/CalendarView';
import type { DocSummary } from '../../src/types';

const SRC_DIR = path.resolve(__dirname, '../../src');

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: height });
  updateViewportDimensions();
}

describe('全站 RWD 審計專項回歸測試套件 (RWD Full Audit Regression)', () => {
  const originalInnerWidth = window.innerWidth;
  const originalInnerHeight = window.innerHeight;
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    vi.restoreAllMocks();
    token.value = null;
    currentWorkspaceId.value = 'ws-rwd-audit';
    activeView.value = 'explorer';
    activeTaskInboxDocId.value = null;
    showAISidebar.value = false;
    sidebarCollapsed.value = true;
    vi.spyOn(LocalDocStore, 'getAllDocs').mockResolvedValue([]);
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(undefined);
    vi.spyOn(ApiService, 'getWorkspaceTasks').mockResolvedValue([]);
  });

  afterEach(() => {
    render(null, container);
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
    activeTaskInboxDocId.value = null;
    showAISidebar.value = false;
    vi.restoreAllMocks();
    setViewport(originalInnerWidth, originalInnerHeight);
    sidebarCollapsed.value = false;
  });

  it('TC-RWD-AUDIT-01: responsive.ts 零匯入 ./ui 防 TDZ 白屏，且亞像素邊界斷點精準無死區', () => {
    const responsivePath = path.join(SRC_DIR, 'state', 'responsive.ts');
    const responsiveSrc = fs.readFileSync(responsivePath, 'utf8');

    // 嚴禁 responsive.ts 反向匯入 ./ui，杜絕手機／平板冷啟動循環相依 TDZ
    expect(responsiveSrc).not.toMatch(
      /from\s+['"]\.\/ui['"]|import\s+['"]\.\/ui['"]|require\(\s*['"]\.\/ui['"]\s*\)/
    );

    // 消除 767.98~768 與 1023.98~1024 亞像素死區
    expect(getBreakpoint(767.99)).toBe('mobile');
    expect(getBreakpoint(768)).toBe('tablet');
    expect(getBreakpoint(1023.99)).toBe('tablet');
    expect(getBreakpoint(1024)).toBe('desktop');
  });

  it('TC-RWD-AUDIT-02: main.scss 全部 6 份 _rwd_* 模組皆於所有 *_gemini 模組之後、@media print 之前載入', () => {
    const mainScssPath = path.join(SRC_DIR, 'styles', 'main.scss');
    const mainScss = fs.readFileSync(mainScssPath, 'utf8');

    const geminiMatches = Array.from(
      mainScss.matchAll(/@include\s+meta\.load-css\(['"]\.\/[^'"]*_gemini['"]\)/g)
    );
    expect(geminiMatches.length).toBeGreaterThanOrEqual(6);
    const lastGeminiIndex = Math.max(...geminiMatches.map((m) => m.index ?? -1));
    expect(lastGeminiIndex).toBeGreaterThan(0);

    const printIndex = mainScss.search(/^@media\s+print\s*\{/m);
    expect(printIndex).toBeGreaterThan(lastGeminiIndex);

    const requiredRwdModules = [
      'rwd_layout',
      'rwd_tabbar',
      'rwd_sidebar',
      'rwd_explorer',
      'rwd_editor',
      'rwd_modals',
    ];

    for (const modName of requiredRwdModules) {
      const match = mainScss.match(
        new RegExp(`@include\\s+meta\\.load-css\\(['"]\\.\\/${modName}['"]\\)`)
      );
      expect(match, `main.scss 缺少載入 ./${modName}`).not.toBeNull();
      const modIndex = match!.index!;
      expect(modIndex, `${modName} 必須位於所有 *_gemini 模組之後`).toBeGreaterThan(lastGeminiIndex);
      expect(modIndex, `${modName} 必須位於 @media print 之前`).toBeLessThan(printIndex);
    }
  });

  it('TC-RWD-AUDIT-03: 任務收件匣詳細頁（視圖 A）具備折行防直排樣式，且 768px 平板預設收合檢查器與支援左欄抽屜切換', async () => {
    // 1. 靜態樣式契約：.task-canvas-metadata-bar 具備 flex-wrap: wrap 與標籤 white-space: nowrap
    const rwdExplorerScss = fs.readFileSync(
      path.join(SRC_DIR, 'styles', '_rwd_explorer.scss'),
      'utf8'
    );
    const metadataBarStart = rwdExplorerScss.indexOf('.task-canvas-metadata-bar');
    expect(metadataBarStart).toBeGreaterThan(-1);
    const metadataBarSlice = rwdExplorerScss.slice(metadataBarStart, metadataBarStart + 1100);
    expect(metadataBarSlice).toMatch(/flex-wrap\s*:\s*wrap/);
    expect(metadataBarSlice).toMatch(/white-space\s*:\s*nowrap/);

    // 2. 768px 平板真實渲染契約
    setViewport(768, 1024);
    activeView.value = 'tasks';
    sidebarCollapsed.value = true;

    const now = Date.now();
    const taskDocId = 'task-rwd-tablet-1';
    const docMeta: Record<string, DocSummary> = {
      [taskDocId]: {
        id: taskDocId,
        title: '平板任務詳情抽屜與檢查器驗證',
        folderId: '',
        createdAt: now - 5000,
        updatedAt: now,
        isTask: true,
        taskCategory: 'inbox',
        taskStatus: 'todo',
        taskChecked: false,
      },
    };
    workspaceMeta.value = {
      workspaceId: 'ws-rwd-audit',
      name: 'RWD 測試工作區',
      folders: [],
      docMeta,
    } as any;
    activeTaskInboxDocId.value = taskDocId;

    await act(async () => {
      render(
        h(TasksHub, {
          docMeta,
          onSelectDoc: vi.fn(),
          onSaveDoc: vi.fn(),
          onNewDoc: vi.fn(),
        }),
        container
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });

    // 確認進入視圖 A 詳情頁
    expect(container.querySelector('.nraft-nui-task-detail-page')).not.toBeNull();

    // 768px 平板下右側格式檢查器預設收合
    const inspectorToggleBtn = container.querySelector(
      'button[title="切換右側檢查器面板"]'
    ) as HTMLButtonElement | null;
    expect(inspectorToggleBtn).not.toBeNull();
    expect(inspectorToggleBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(inspectorToggleBtn?.classList.contains('active')).toBe(false);
    expect(container.querySelector('[data-inspector-panel="true"]')).toBeNull();

    // 左側收件匣在 768px 預設以隱藏抽屜態呈現，點擊開關可展開抽屜與遮罩，再次點擊可收合
    const inboxSidebar = container.querySelector('.task-inbox-sidebar') as HTMLElement | null;
    const inboxToggleBtn = container.querySelector(
      '[data-testid="task-detail-inbox-toggle-btn"]'
    ) as HTMLButtonElement | null;
    expect(inboxSidebar).not.toBeNull();
    expect(inboxToggleBtn).not.toBeNull();
    expect(inboxSidebar?.classList.contains('task-inbox-sidebar--mobile-hidden')).toBe(true);
    expect(container.querySelector('.task-inbox-mobile-backdrop')).toBeNull();

    await act(async () => {
      inboxToggleBtn!.click();
    });
    expect(inboxSidebar?.classList.contains('task-inbox-sidebar--mobile-hidden')).toBe(false);
    expect(inboxToggleBtn?.getAttribute('aria-pressed')).toBe('true');
    const backdrop = container.querySelector('.task-inbox-mobile-backdrop') as HTMLElement | null;
    expect(backdrop).not.toBeNull();

    // 點擊遮罩收合左欄抽屜
    await act(async () => {
      backdrop!.click();
    });
    expect(inboxSidebar?.classList.contains('task-inbox-sidebar--mobile-hidden')).toBe(true);
    expect(container.querySelector('.task-inbox-mobile-backdrop')).toBeNull();

    // 點擊返回任務中心時，平板下不可誤將全域左側欄強行展開
    const backBtn = container.querySelector('.topbar-back-btn') as HTMLButtonElement | null;
    expect(backBtn).not.toBeNull();
    await act(async () => {
      backBtn!.click();
    });
    expect(sidebarCollapsed.value).toBe(true);
  });

  it('TC-RWD-AUDIT-04: CalendarView 於 375px 手機渲染逾期入口鈕與底部選中日期操作列', async () => {
    setViewport(375, 812);
    activeView.value = 'calendar';

    const docMeta: Record<string, DocSummary> = {
      'doc-cal-1': {
        id: 'doc-cal-1',
        title: '測試文件',
        folderId: '',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        isTask: false,
      },
    };

    await act(async () => {
      render(
        h(CalendarView, {
          docMeta,
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
        }),
        container
      );
      await new Promise((r) => setTimeout(r, 30));
    });

    const mobileOverdueBtn = container.querySelector(
      '[data-testid="calendar-mobile-overdue-btn"]'
    ) as HTMLButtonElement | null;
    expect(mobileOverdueBtn).not.toBeNull();
    expect(mobileOverdueBtn?.getAttribute('aria-expanded')).toBe('false');

    const mobileDayBar = container.querySelector('.nui-cal-mobile-day-bar') as HTMLElement | null;
    expect(mobileDayBar).not.toBeNull();
    expect(mobileDayBar?.querySelector('[data-testid="calendar-mobile-add-task-btn"]')).not.toBeNull();
    expect(mobileDayBar?.querySelector('[data-testid="calendar-mobile-daily-note-btn"]')).not.toBeNull();

    // 點擊逾期入口鈕應開啟逾期任務抽屜
    await act(async () => {
      mobileOverdueBtn!.click();
    });
    expect(mobileOverdueBtn?.getAttribute('aria-expanded')).toBe('true');
  });

  it('TC-RWD-AUDIT-05: 視覺化畫布控制條上移避讓 AI FAB、共享頁啟用容器查詢，且區塊右鍵選單桌面不裁切子選單', () => {
    const visualSharedScss = fs.readFileSync(
      path.join(SRC_DIR, 'styles', '_hubs_visual_shared.scss'),
      'utf8'
    );

    const controlsStart = visualSharedScss.indexOf('&__controls');
    expect(controlsStart).toBeGreaterThan(-1);
    const controlsBlock = visualSharedScss.slice(controlsStart, controlsStart + 600);
    expect(controlsBlock).toMatch(/bottom\s*:\s*calc\(\s*76px\b/);

    const sharedViewStart = visualSharedScss.indexOf('.nui-shared-view');
    expect(sharedViewStart).toBeGreaterThan(-1);
    const sharedViewBlock = visualSharedScss.slice(sharedViewStart, sharedViewStart + 500);
    expect(sharedViewBlock).toMatch(/container-type\s*:\s*inline-size/);

    // 同步守護 Step 1 跨檔微調：.nui-block-context-menu 的 overflow-y: auto 必須限定於矮視口或手機端
    const rwdModalsScss = fs.readFileSync(
      path.join(SRC_DIR, 'styles', '_rwd_modals.scss'),
      'utf8'
    );
    const blockMenuStart = rwdModalsScss.indexOf('.nui-block-context-menu {');
    expect(blockMenuStart).toBeGreaterThan(-1);
    const blockMenuSlice = rwdModalsScss.slice(blockMenuStart, blockMenuStart + 420);
    expect(blockMenuSlice).toMatch(
      /@media\s*\(max-height:\s*540px\),\s*(?:\(width\s*<\s*768px\)|\(max-width:\s*767\.98px\))\s*\{[^}]*overflow-y:\s*auto/s
    );
  });

  it('TC-RWD-AUDIT-06: 樣式斷點零 .99px（根治 Blink 1/64px 進位重疊），且 _breakpoints.scss 與 responsive.ts 常數同步', () => {
    const forbiddenSubpixelRegex = /(?:767|1023|1279)\.99px/;
    const styleFilesToAudit = [
      '_breakpoints.scss',
      '_rwd_modals.scss',
      '_hubs_visual_shared.scss',
      'main.scss',
    ];

    for (const fileName of styleFilesToAudit) {
      const fullPath = path.join(SRC_DIR, 'styles', fileName);
      const cssSource = fs.readFileSync(fullPath, 'utf8');
      expect(
        cssSource,
        `${fileName} 不得包含 767.99px / 1023.99px / 1279.99px，避免 Blink 1/64px 定點量化向上進位導致斷點重疊`
      ).not.toMatch(forbiddenSubpixelRegex);
    }

    const breakpointsScss = fs.readFileSync(path.join(SRC_DIR, 'styles', '_breakpoints.scss'), 'utf8');
    expect(breakpointsScss).toMatch(/\$breakpoint-mobile-max:\s*767\.98px\s*;/);
    expect(breakpointsScss).toMatch(/\$breakpoint-tablet-max:\s*1023\.98px\s*;/);
  });
});
