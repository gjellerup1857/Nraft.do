import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { h } from 'preact';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mountComponent, createMockDocument, waitNextTick } from '../test_helpers';
import { TabBar } from '../../src/components/Layout/TabBar';
import {
  activeView,
  activeFolderId,
  activeTag,
  activeTabId,
  openTabs,
  isSharedDocView,
  searchQuery,
  sidebarCollapsed,
  showFormatPanel,
  showAISidebar,
  mobileExplorerView,
  viewportWidth,
  breakpoint,
  getBreakpoint,
} from '../../src/state/ui';
import {
  currentDoc,
  currentDocRole,
  docBreadcrumbs,
  workspaceMeta,
  clearBreadcrumbNavTarget,
} from '../../src/state/docs';
import { token, currentWorkspaceId, currentUser } from '../../src/state/auth';
import { WorkspaceMeta } from '../../src/types';

const CURRENT_DIR = dirname(fileURLToPath(import.meta.url));
const RWD_TABBAR_SCSS_PATH = resolve(CURRENT_DIR, '../../src/styles/_rwd_tabbar.scss');

function setViewport(width: number) {
  Object.defineProperty(window, 'innerWidth', {
    value: width,
    configurable: true,
    writable: true,
  });
  viewportWidth.value = width;
  breakpoint.value = getBreakpoint(width);
}

function createAiWorkspaceMeta(): WorkspaceMeta {
  return {
    workspaceId: 'ws-breadcrumb-test',
    name: '麵包屑回歸空間',
    type: 'personal',
    folders: [
      { id: 'folder-ai', name: 'AI', parentId: '', order: 1, icon: 'folder', color: '#0b57d0' },
      { id: 'folder-notes', name: '日常筆記', parentId: '', order: 2 },
    ],
    docMeta: {
      'doc-root': {
        id: 'doc-root',
        title: '專案首頁',
        folderId: 'folder-ai',
        updatedAt: Date.now(),
      },
      'doc-mid': {
        id: 'doc-mid',
        title: '設計規格',
        folderId: 'folder-ai',
        parentDocId: 'doc-root',
        updatedAt: Date.now(),
      },
      'doc-leaf': {
        id: 'doc-leaf',
        title: 'AI 實作筆記',
        folderId: 'folder-ai',
        parentDocId: 'doc-mid',
        updatedAt: Date.now(),
      },
    },
  };
}

/**
 * 依據大括號深度精準擷取 SCSS 指定選擇器之完整區塊內容
 */
function extractScssBlock(source: string, selector: string): string | null {
  const startIdx = source.indexOf(selector);
  if (startIdx < 0) return null;
  const openBraceIdx = source.indexOf('{', startIdx);
  if (openBraceIdx < 0) return null;

  let depth = 0;
  for (let i = openBraceIdx; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(startIdx, i + 1);
      }
    }
  }
  return null;
}

function resetBreadcrumbTestState() {
  vi.restoreAllMocks();
  localStorage.clear();
  window.location.hash = '';
  clearBreadcrumbNavTarget();

  token.value = null;
  currentUser.value = null;
  currentWorkspaceId.value = 'ws-breadcrumb-test';

  activeView.value = 'editor';
  activeFolderId.value = 'all';
  activeTag.value = null;
  openTabs.value = [{ id: 'tab-all', title: '所有文件', type: 'all', closable: false }];
  activeTabId.value = 'tab-all';
  isSharedDocView.value = false;
  searchQuery.value = '';
  sidebarCollapsed.value = false;
  showFormatPanel.value = false;
  showAISidebar.value = false;
  mobileExplorerView.value = 'home';

  workspaceMeta.value = createAiWorkspaceMeta();
  currentDocRole.value = 'owner';
  currentDoc.value = createMockDocument({
    id: 'doc-leaf',
    title: 'AI 實作筆記',
    workspaceId: 'ws-breadcrumb-test',
    folderId: 'folder-ai',
  });
  docBreadcrumbs.value = [];

  setViewport(1440);
}

describe('頂部導航列麵包屑點擊導航、模式隔離、鍵盤無障礙與層疊防遮擋回歸測試', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    resetBreadcrumbTestState();
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    resetBreadcrumbTestState();
  });

  // ==========================================================================
  // 1. 桌面／平板編輯模式 modifier class 與非編輯／手機模式隔離
  // ==========================================================================
  it('TC-BC-01: 桌面(1440)與平板(820)編輯模式套用 --editor-centered 且渲染置中麵包屑；切換回 explorer 或手機(390)不帶該 modifier', async () => {
    // 1) 桌面端 1440px 編輯模式
    setViewport(1440);
    activeView.value = 'editor';

    const { container, unmount } = mountComponent(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
        onSelectDoc: vi.fn(),
        onNavigateFolder: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const getTabBarEl = () => container.querySelector('.nraft-tabbar') as HTMLElement | null;

    expect(getTabBarEl()?.classList.contains('nraft-tabbar--editor-centered')).toBe(true);
    const desktopCenteredNav = container.querySelector('.nraft-breadcrumb-nav--centered') as HTMLElement | null;
    expect(desktopCenteredNav).not.toBeNull();
    expect(desktopCenteredNav?.textContent).toContain('所有文件');
    expect(desktopCenteredNav?.textContent).toContain('AI');
    expect(desktopCenteredNav?.textContent).toContain('AI 實作筆記');

    // 2) 平板端 820px 編輯模式
    setViewport(820);
    await waitNextTick();

    expect(getTabBarEl()?.classList.contains('nraft-tabbar--editor-centered')).toBe(true);
    const tabletCenteredNav = container.querySelector('.nraft-breadcrumb-nav--centered') as HTMLElement | null;
    expect(tabletCenteredNav).not.toBeNull();
    expect(tabletCenteredNav?.textContent).toContain('所有文件');
    expect(tabletCenteredNav?.textContent).toContain('AI');
    expect(tabletCenteredNav?.textContent).toContain('AI 實作筆記');

    // 3) 切回非編輯模式 (explorer)：不帶 --editor-centered 且改顯示搜尋列
    activeView.value = 'explorer';
    await waitNextTick();

    expect(getTabBarEl()?.classList.contains('nraft-tabbar--editor-centered')).toBe(false);
    expect(container.querySelector('.nraft-breadcrumb-nav--centered')).toBeNull();
    expect(container.querySelector('.nui-topbar-center')).not.toBeNull();

    // 4) 手機寬度 390px 編輯模式：不帶 --editor-centered，麵包屑保留在左側流式區而非置中覆層
    activeView.value = 'editor';
    setViewport(390);
    await waitNextTick();

    expect(getTabBarEl()?.classList.contains('nraft-tabbar--editor-centered')).toBe(false);
    expect(container.querySelector('.nraft-breadcrumb-nav--centered')).toBeNull();
    expect(container.querySelector('.nraft-tabbar__left .nraft-breadcrumb-nav')).not.toBeNull();
  });

  // ==========================================================================
  // 2. 點擊「所屬資料夾（如 AI）」麵包屑（含傳入 onNavigateFolder 與未傳入 fallback）
  // ==========================================================================
  it('TC-BC-02A: 傳入 onNavigateFolder 時點擊資料夾麵包屑觸發回呼並清空殘留標籤、麵包屑與分享視圖狀態', async () => {
    activeView.value = 'editor';
    activeTag.value = '可愛';
    docBreadcrumbs.value = [{ id: 'doc-root', title: '專案首頁' }];
    isSharedDocView.value = true;

    const onNavigateFolder = vi.fn();
    const onSelectTab = vi.fn();

    const { container, unmount } = mountComponent(
      h(TabBar, {
        onSelectTab,
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
        onSelectDoc: vi.fn(),
        onNavigateFolder,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const folderCrumb = container.querySelector('[data-testid="breadcrumb-folder"]') as HTMLElement | null;
    expect(folderCrumb).not.toBeNull();
    expect(folderCrumb?.getAttribute('data-folder-id')).toBe('folder-ai');
    expect(folderCrumb?.textContent).toContain('AI');

    folderCrumb!.click();
    await waitNextTick();

    expect(onNavigateFolder).toHaveBeenCalledTimes(1);
    expect(onNavigateFolder).toHaveBeenCalledWith('folder-ai');
    expect(activeTag.value).toBeNull();
    expect(docBreadcrumbs.value).toEqual([]);
    expect(isSharedDocView.value).toBe(false);
  });

  it('TC-BC-02B: 未傳入 onNavigateFolder 時點擊資料夾麵包屑執行 fallback 同步視圖、hash 與 localStorage', async () => {
    activeView.value = 'editor';
    activeFolderId.value = 'all';
    activeTag.value = '可愛';
    activeTabId.value = 'tab-doc-leaf';
    docBreadcrumbs.value = [{ id: 'doc-root', title: '專案首頁' }];
    isSharedDocView.value = true;
    localStorage.setItem('nraft_active_doc_id', 'doc-leaf');

    const { container, unmount } = mountComponent(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
        onSelectDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const folderCrumb = container.querySelector('[data-testid="breadcrumb-folder"]') as HTMLElement | null;
    expect(folderCrumb).not.toBeNull();

    folderCrumb!.click();
    await waitNextTick();

    expect(activeView.value).toBe('explorer');
    expect(activeFolderId.value).toBe('folder-ai');
    expect(activeTag.value).toBeNull();
    expect(activeTabId.value).toBe('tab-all');
    expect(docBreadcrumbs.value).toEqual([]);
    expect(isSharedDocView.value).toBe(false);
    expect(window.location.hash).toBe('#folder=folder-ai');
    expect(localStorage.getItem('nraft_active_folder_id')).toBe('folder-ai');
    expect(localStorage.getItem('nraft_last_view')).toBe('explorer');
    expect(localStorage.getItem('nraft_active_doc_id')).toBeNull();
  });

  // ==========================================================================
  // 3. 點擊「所有文件」麵包屑（含傳入 onNavigateFolder 與未傳入 fallback）
  // ==========================================================================
  it('TC-BC-03A: 傳入 onNavigateFolder 時點擊「所有文件」呼叫 onNavigateFolder("all") 且不重複呼叫 onSelectTab', async () => {
    activeView.value = 'editor';
    activeTag.value = '可愛';
    docBreadcrumbs.value = [
      { id: 'doc-root', title: '專案首頁' },
      { id: 'doc-mid', title: '設計規格' },
    ];
    isSharedDocView.value = true;

    const onNavigateFolder = vi.fn();
    const onSelectTab = vi.fn();

    const { container, unmount } = mountComponent(
      h(TabBar, {
        onSelectTab,
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
        onSelectDoc: vi.fn(),
        onNavigateFolder,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const allDocsCrumb = container.querySelector('[data-testid="breadcrumb-all-docs"]') as HTMLElement | null;
    expect(allDocsCrumb).not.toBeNull();

    allDocsCrumb!.click();
    await waitNextTick();

    expect(onNavigateFolder).toHaveBeenCalledTimes(1);
    expect(onNavigateFolder).toHaveBeenCalledWith('all');
    expect(onSelectTab).not.toHaveBeenCalled();
    expect(activeTag.value).toBeNull();
    expect(docBreadcrumbs.value).toEqual([]);
    expect(isSharedDocView.value).toBe(false);
  });

  it('TC-BC-03B: 未傳入 onNavigateFolder 時點擊「所有文件」呼叫 onSelectTab 並切換至 explorer / all', async () => {
    activeView.value = 'editor';
    activeFolderId.value = 'folder-ai';
    activeTag.value = '可愛';
    activeTabId.value = 'tab-doc-leaf';
    docBreadcrumbs.value = [{ id: 'doc-root', title: '專案首頁' }];
    window.location.hash = '#folder=folder-ai';
    localStorage.setItem('nraft_active_doc_id', 'doc-leaf');

    const onSelectTab = vi.fn();

    const { container, unmount } = mountComponent(
      h(TabBar, {
        onSelectTab,
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
        onSelectDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const allDocsCrumb = container.querySelector('[data-testid="breadcrumb-all-docs"]') as HTMLElement | null;
    expect(allDocsCrumb).not.toBeNull();

    allDocsCrumb!.click();
    await waitNextTick();

    expect(onSelectTab).toHaveBeenCalledTimes(1);
    expect(onSelectTab).toHaveBeenCalledWith({ id: 'tab-all', title: '所有文件', type: 'all' });
    expect(activeView.value).toBe('explorer');
    expect(activeFolderId.value).toBe('all');
    expect(activeTag.value).toBeNull();
    expect(activeTabId.value).toBe('tab-all');
    expect(docBreadcrumbs.value).toEqual([]);
    expect(window.location.hash).toBe('');
    expect(localStorage.getItem('nraft_active_folder_id')).toBe('all');
    expect(localStorage.getItem('nraft_last_view')).toBe('explorer');
    expect(localStorage.getItem('nraft_active_doc_id')).toBeNull();
  });

  // ==========================================================================
  // 4. 點擊多層下鑽「父層文件」麵包屑
  // ==========================================================================
  it('TC-BC-04: 點擊多層下鑽的父層文件麵包屑觸發 onSelectDoc 並精準截斷 docBreadcrumbs', async () => {
    activeView.value = 'editor';
    currentDoc.value = createMockDocument({
      id: 'doc-leaf',
      title: 'AI 實作筆記',
      workspaceId: 'ws-breadcrumb-test',
      folderId: 'folder-ai',
    });
    docBreadcrumbs.value = [
      { id: 'doc-root', title: '專案首頁' },
      { id: 'doc-mid', title: '設計規格' },
    ];

    const onSelectDoc = vi.fn();

    const { container, unmount } = mountComponent(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
        onSelectDoc,
        onNavigateFolder: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    // 先驗證點擊中層節點會保留根節點
    const midCrumb = container.querySelector('[data-testid="breadcrumb-doc-doc-mid"]') as HTMLElement | null;
    expect(midCrumb).not.toBeNull();
    midCrumb!.click();
    await waitNextTick();

    expect(onSelectDoc).toHaveBeenCalledTimes(1);
    expect(onSelectDoc).toHaveBeenLastCalledWith('doc-mid');
    expect(docBreadcrumbs.value).toEqual([{ id: 'doc-root', title: '專案首頁' }]);

    // 還原兩層麵包屑，點擊根層父文件驗證精準截斷為 []
    docBreadcrumbs.value = [
      { id: 'doc-root', title: '專案首頁' },
      { id: 'doc-mid', title: '設計規格' },
    ];
    await waitNextTick();

    const rootCrumb = container.querySelector('[data-testid="breadcrumb-doc-doc-root"]') as HTMLElement | null;
    expect(rootCrumb).not.toBeNull();
    rootCrumb!.click();
    await waitNextTick();

    expect(onSelectDoc).toHaveBeenCalledTimes(2);
    expect(onSelectDoc).toHaveBeenLastCalledWith('doc-root');
    expect(docBreadcrumbs.value).toEqual([]);
  });

  // ==========================================================================
  // 5. 鍵盤無障礙導航（Enter 與 Space 觸發麵包屑跳轉）
  // ==========================================================================
  it('TC-BC-05: 麵包屑節點具備 role="button" 與 tabIndex=0，並支援 Enter 與 Space 鍵盤導航', async () => {
    activeView.value = 'editor';
    docBreadcrumbs.value = [
      { id: 'doc-root', title: '專案首頁' },
      { id: 'doc-mid', title: '設計規格' },
    ];

    const onNavigateFolder = vi.fn();
    const onSelectDoc = vi.fn();

    const { container, unmount } = mountComponent(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
        onSelectDoc,
        onNavigateFolder,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const allDocsCrumb = container.querySelector('[data-testid="breadcrumb-all-docs"]') as HTMLElement | null;
    const folderCrumb = container.querySelector('[data-testid="breadcrumb-folder"]') as HTMLElement | null;
    const rootDocCrumb = container.querySelector('[data-testid="breadcrumb-doc-doc-root"]') as HTMLElement | null;

    for (const el of [allDocsCrumb, folderCrumb, rootDocCrumb]) {
      expect(el).not.toBeNull();
      expect(el!.getAttribute('role')).toBe('button');
      expect(el!.getAttribute('tabindex')).toBe('0');
      expect(el!.tabIndex).toBe(0);
    }

    // 非啟動鍵（如 ArrowRight）不應誤觸回呼
    const ignoredEvent = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
    folderCrumb!.dispatchEvent(ignoredEvent);
    expect(onNavigateFolder).not.toHaveBeenCalled();

    // 以 Space 鍵觸發父層文件麵包屑（先測父層，避免先清掉 docBreadcrumbs）
    const spaceEvent = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    rootDocCrumb!.dispatchEvent(spaceEvent);
    await waitNextTick();

    expect(spaceEvent.defaultPrevented).toBe(true);
    expect(onSelectDoc).toHaveBeenCalledTimes(1);
    expect(onSelectDoc).toHaveBeenCalledWith('doc-root');
    expect(docBreadcrumbs.value).toEqual([]);

    // 以 Enter 鍵觸發所屬資料夾麵包屑
    const enterEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    folderCrumb!.dispatchEvent(enterEvent);
    await waitNextTick();

    expect(enterEvent.defaultPrevented).toBe(true);
    expect(onNavigateFolder).toHaveBeenCalledTimes(1);
    expect(onNavigateFolder).toHaveBeenCalledWith('folder-ai');

    // 以 Enter 鍵觸發「所有文件」麵包屑
    const allDocsEnterEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    allDocsCrumb!.dispatchEvent(allDocsEnterEvent);
    await waitNextTick();

    expect(allDocsEnterEvent.defaultPrevented).toBe(true);
    expect(onNavigateFolder).toHaveBeenCalledTimes(2);
    expect(onNavigateFolder).toHaveBeenLastCalledWith('all');
  });

  // ==========================================================================
  // 6. CSS 防透明遮擋層疊契約測試（杜絕歷史 Bug 回潮）
  // ==========================================================================
  it('TC-BC-06: _rwd_tabbar.scss 嚴格維持 &--editor-centered 防遮擋層疊契約', () => {
    const scssContent = readFileSync(RWD_TABBAR_SCSS_PATH, 'utf-8');

    // 確認存在 &--editor-centered 規則區塊
    const editorCenteredBlock = extractScssBlock(scssContent, '&--editor-centered');
    expect(editorCenteredBlock).not.toBeNull();

    // 確認 .nraft-tabbar__left 收縮為 flex: 0 0 auto，絕不以 flex: 1 透明覆蓋中央麵包屑
    const leftBlock = extractScssBlock(editorCenteredBlock!, '.nraft-tabbar__left');
    expect(leftBlock).not.toBeNull();
    expect(leftBlock!).toMatch(/flex\s*:\s*0\s+0\s+auto\s*;/);
    expect(leftBlock!).not.toMatch(/flex\s*:\s*1\b/);

    // 確認 .nraft-breadcrumb-nav--centered 具備 pointer-events: auto 且 z-index 嚴格為 15（介於舊層 12 與左右按鈕 20 之間）
    const centeredNavBlock = extractScssBlock(editorCenteredBlock!, '.nraft-breadcrumb-nav--centered');
    expect(centeredNavBlock).not.toBeNull();
    expect(centeredNavBlock!).toMatch(/pointer-events\s*:\s*auto\s*;/);

    const zIndexMatch = centeredNavBlock!.match(/z-index\s*:\s*(\d+)\s*;/);
    expect(zIndexMatch).not.toBeNull();
    const zIndexValue = Number(zIndexMatch![1]);
    expect(zIndexValue).toBe(15);
    expect(zIndexValue).toBeGreaterThan(12);
    expect(zIndexValue).toBeLessThan(20);
  });
});
