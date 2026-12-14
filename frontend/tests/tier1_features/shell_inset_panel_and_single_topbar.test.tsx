import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import fs from 'node:fs';
import path from 'node:path';
import { TabBar } from '../../src/components/Layout/TabBar';
import { TasksHub } from '../../src/components/Tasks/TasksHub';
import { App } from '../../src/app';
import {
  activeView,
  activeTabId,
  activeFolderId,
  openTabs,
  sidebarCollapsed,
  searchQuery,
} from '../../src/state/ui';
import { currentDoc, workspaceMeta } from '../../src/state/docs';
import { token } from '../../src/state/auth';
import { breakpoint } from '../../src/state/responsive';
import { LocalDocStore } from '../../src/services/idb';
import { ApiService } from '../../src/services/api';
import { createMockDocument, mountComponent, waitNextTick } from '../test_helpers';

describe('Nraft 單層極簡導航欄與懸浮圓角主面板架構回歸測試', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    token.value = 'test-token';
    breakpoint.value = 'desktop';
    sidebarCollapsed.value = false;
    searchQuery.value = '';
    activeView.value = 'explorer';
    activeFolderId.value = 'all';
    openTabs.value = [{ id: 'tab-all', title: '所有文件', type: 'all', closable: false }];
    activeTabId.value = 'tab-all';
    currentDoc.value = null;
    workspaceMeta.value = {
      workspaceId: 'ws-shell-test',
      name: '我的空間',
      folders: [],
      docMeta: {},
    };
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    vi.restoreAllMocks();
  });

  it('所有瀏覽模式（所有文件、任務、日曆、圖譜、心智圖）統一呈現單層置中搜尋導航欄，僅編輯模式切為麵包屑與分享鈕', async () => {
    const browseViews: Array<'explorer' | 'tasks' | 'calendar' | 'graph' | 'mindmap'> = [
      'explorer',
      'tasks',
      'calendar',
      'graph',
      'mindmap',
    ];

    for (const view of browseViews) {
      activeView.value = view;
      const { container, unmount } = mountComponent(
        h(TabBar, {
          onSelectTab: vi.fn(),
          onCloseTab: vi.fn(),
          onNewTab: vi.fn(),
        })
      );
      await waitNextTick();

      expect(container.querySelector('.nui-search-pill')).not.toBeNull();
      expect(container.querySelector('.nraft-tabbar__list')).toBeNull();
      expect(container.querySelector('.nui-header-share-pill-btn')).toBeNull();
      expect(container.querySelector('.nui-user-avatar-badge')).toBeNull();
      expect(container.querySelector('.nui-header-help-btn')).not.toBeNull();
      expect(container.querySelector('.nui-header-theme-toggle')).not.toBeNull();
      unmount();
    }

    // 切換為編輯模式後，應回復麵包屑、分享按鈕與右側檢查器開關
    activeView.value = 'editor';
    currentDoc.value = createMockDocument({ id: 'doc-editor-check', title: '編輯中文件' });
    const { container, unmount } = mountComponent(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    expect(container.querySelector('.nraft-breadcrumb-nav')).not.toBeNull();
    expect(container.querySelector('.nui-search-pill')).toBeNull();
    expect(container.querySelector('.nui-header-share-pill-btn')).not.toBeNull();
    expect(container.querySelector('.nui-user-avatar-badge')).not.toBeNull();
    expect(container.querySelector('.nui-right-sidebar-toggle-btn')).not.toBeNull();
    expect(container.querySelector('.nui-header-help-btn')).toBeNull();
  });

  it('TasksHub 移除重複的第二層頂欄並將任務即時篩選輸入整合至標題列', async () => {
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(undefined);
    const docMetaMap = {
      'task-a': {
        id: 'task-a',
        title: '整理架構文件',
        isTask: true,
        taskCategory: 'inbox',
        taskSchedule: '星期四',
        updatedAt: 2000,
      },
      'task-b': {
        id: 'task-b',
        title: '採買咖啡豆',
        isTask: true,
        taskCategory: 'inbox',
        taskSchedule: '今天',
        updatedAt: 1000,
      },
    };
    workspaceMeta.value = {
      workspaceId: 'ws-tasks-header',
      name: '測試空間',
      folders: [],
      docMeta: docMetaMap as any,
    };

    const { container, unmount } = mountComponent(
      h(TasksHub, {
        docMeta: docMetaMap as any,
        onSelectDoc: vi.fn(),
        onSaveDoc: vi.fn(),
        onNewDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();
    await waitNextTick();

    expect(container.querySelector('.nraft-nui-tasks-topbar')).toBeNull();
    const filterInput = container.querySelector('.nraft-nui-tasks-header .nui-tasks-filter-pill .topbar-search-input') as HTMLInputElement;
    expect(filterInput).not.toBeNull();
    expect(container.querySelectorAll('.nui-inbox-task-row').length).toBe(2);

    // 驗證內嵌篩選確實過濾列表
    filterInput.value = '咖啡豆';
    filterInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    const visibleRows = container.querySelectorAll('.nui-inbox-task-row');
    expect(visibleRows.length).toBe(1);
    expect(visibleRows[0].textContent).toContain('採買咖啡豆');
  });

  it('App 主外殼正確聯動 sidebarCollapsed 狀態類別，且 SCSS 落實懸浮圓角與對稱留白規格', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ code: 0, data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    vi.spyOn(ApiService, 'getMeta').mockResolvedValue({
      workspaceId: 'ws-shell-test',
      name: '我的空間',
      folders: [],
      docMeta: {},
    } as any);
    vi.spyOn(ApiService, 'getGraph').mockResolvedValue({ nodes: [], links: [], backlinks: {} });
    vi.spyOn(ApiService, 'getMindmap').mockResolvedValue({ id: 'root', label: 'root', children: [] } as any);

    const { container, unmount } = mountComponent(h(App, {}));
    unmountFn = unmount;
    await waitNextTick();

    const appRoot = container.querySelector('.nraft-app') as HTMLElement;
    expect(appRoot).not.toBeNull();
    expect(appRoot.classList.contains('nraft-app--sidebar-collapsed')).toBe(false);

    // 點擊頂部側欄切換按鈕收起側欄，應同步掛載 nraft-app--sidebar-collapsed
    const toggleBtn = container.querySelector('.nui-sidebar-toggle-btn--tabbar') as HTMLButtonElement;
    expect(toggleBtn).not.toBeNull();
    toggleBtn.click();
    await waitNextTick();
    expect(appRoot.classList.contains('nraft-app--sidebar-collapsed')).toBe(true);

    // 靜態檢查 SCSS 樣式關鍵架構屬性
    const stylesDir = path.resolve(__dirname, '../../src/styles');
    const varsScss = fs.readFileSync(path.join(stylesDir, '_variables.scss'), 'utf-8');
    const rwdLayoutScss = fs.readFileSync(path.join(stylesDir, '_rwd_layout.scss'), 'utf-8');
    const mainScss = fs.readFileSync(path.join(stylesDir, 'main.scss'), 'utf-8');

    // 依已核准設計決策 D1：淺色外殼升級為 #f0f4f9，主面板圓角升級為 24px（var(--gm-radius-panel, 24px)）
    expect(varsScss).toMatch(/\$nui-light-sidebar:\s*#f0f4f9/i);
    expect(varsScss).toMatch(/\$bg-app:\s*\$nui-light-sidebar/);
    expect(mainScss).toMatch(/\.nraft-app[\s\S]*?&__body\s*\{[^}]*margin:\s*2px\s+12px\s+12px\s+6px[^}]*border-radius:\s*(?:var\(--gm-radius-panel,\s*)?24px\)?/);
    expect(mainScss).toMatch(/&--sidebar-collapsed\s+&__body\s*\{[^}]*margin-left:\s*12px/);
    expect(mainScss).toMatch(/\.nui-all-docs-page\s*\{[^}]*height:\s*100%/);
    expect(rwdLayoutScss).toMatch(/@include\s+mobile\s*\{[^}]*margin:\s*0\s*!important[^}]*border-radius:\s*0\s*!important/);
  });
});
