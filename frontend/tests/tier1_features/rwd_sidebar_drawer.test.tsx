import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { App } from '../../src/app';
import { Sidebar } from '../../src/components/Layout/Sidebar';
import { OutlineSidebar } from '../../src/components/Editor/OutlineSidebar';
import { AIAssistant } from '../../src/components/AI/AIAssistant';
import { token } from '../../src/state/auth';
import { currentDoc, currentDocRole, workspaceMeta } from '../../src/state/docs';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import {
  sidebarCollapsed,
  showAISidebar,
  activeView,
  activeFolderId,
  openTabs,
  activeTabId,
  editorLeftSidebarMode,
  isSharedDocView,
  showWorkspaceSettingsModal,
} from '../../src/state/ui';
import {
  isMobile,
  isTablet,
  isTabletDown,
  isDesktop,
  updateViewportDimensions,
} from '../../src/state/responsive';
import { Document } from '../../src/types';

describe('Worker 3: 左右側邊欄抽屜化與手勢遮罩測試套件 (RWD Sidebar & Drawer)', () => {
  let container: HTMLDivElement;
  const originalInnerWidth = window.innerWidth;
  const originalInnerHeight = window.innerHeight;

  const mockDoc: Document = {
    id: 'doc-test-1',
    title: '響應式測試文件',
    blocks: [
      { id: 'b-1', type: 'heading', content: '章節大綱一' },
      { id: 'b-2', type: 'todo', content: '完成側邊欄 RWD 抽屜化', meta: { checked: false } },
      { id: 'b-3', type: 'paragraph', content: '內容段落測試' },
    ],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    sidebarCollapsed.value = false;
    showAISidebar.value = false;
    activeView.value = 'explorer';
    activeFolderId.value = 'all';
    openTabs.value = [{ id: 'tab-all', title: '所有文件', type: 'all', closable: false }];
    activeTabId.value = 'tab-all';

    // 模擬移動端環境 (<768px)
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: 844 });
    updateViewportDimensions();
  });

  afterEach(() => {
    render(null, container);
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: originalInnerWidth });
    Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: originalInnerHeight });
    updateViewportDimensions();
    vi.clearAllMocks();
  });

  it('TC-RWD-SIDEBAR-01: 移動端下展開左側邊欄時，應呈現 .nraft-sidebar-backdrop 遮罩，點擊遮罩應關閉側邊欄', () => {
    sidebarCollapsed.value = false;
    expect(isTabletDown.value).toBe(true);

    render(
      h(Sidebar, {
        folders: [],
        docMeta: {},
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onCreateFolder: vi.fn(),
        onDeleteFolder: vi.fn(),
      }),
      container
    );

    const backdrop = container.querySelector('.nraft-sidebar-backdrop') as HTMLDivElement;
    expect(backdrop).toBeTruthy();

    // 點擊背景遮罩
    backdrop.click();
    expect(sidebarCollapsed.value).toBe(true);
  });

  it('TC-RWD-SIDEBAR-02: 移動端側邊欄具備頂部關閉按鈕 (.nraft-sidebar-close-btn)，點擊正確收折', () => {
    sidebarCollapsed.value = false;

    render(
      h(Sidebar, {
        folders: [],
        docMeta: {},
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onCreateFolder: vi.fn(),
        onDeleteFolder: vi.fn(),
      }),
      container
    );

    const closeBtn = container.querySelector('.nraft-sidebar-close-btn') as HTMLButtonElement;
    expect(closeBtn).toBeTruthy();

    closeBtn.click();
    expect(sidebarCollapsed.value).toBe(true);
  });

  it('TC-RWD-SIDEBAR-03: 側邊欄支援觸控向左滑動手勢關閉 (Swipe Left to dismiss)', () => {
    sidebarCollapsed.value = false;

    render(
      h(Sidebar, {
        folders: [],
        docMeta: {},
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onCreateFolder: vi.fn(),
        onDeleteFolder: vi.fn(),
      }),
      container
    );

    const aside = container.querySelector('aside.nraft-sidebar') as HTMLElement;
    expect(aside).toBeTruthy();

    // 模擬向左滑動手勢 (startX: 200 -> endX: 120, deltaX = -80px)
    const touchStartEvent = new Event('touchstart', { bubbles: true }) as any;
    touchStartEvent.touches = [{ clientX: 200, clientY: 100 }];
    aside.dispatchEvent(touchStartEvent);

    const touchEndEvent = new Event('touchend', { bubbles: true }) as any;
    touchEndEvent.changedTouches = [{ clientX: 120, clientY: 105 }];
    aside.dispatchEvent(touchEndEvent);

    expect(sidebarCollapsed.value).toBe(true);
  });

  it('TC-RWD-SIDEBAR-04: 支援鍵盤 ESC 鍵關閉側邊欄', async () => {
    sidebarCollapsed.value = false;

    render(
      h(Sidebar, {
        folders: [],
        docMeta: {},
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onCreateFolder: vi.fn(),
        onDeleteFolder: vi.fn(),
      }),
      container
    );

    // 等待 useEffect 掛載
    await new Promise((r) => setTimeout(r, 10));

    expect(sidebarCollapsed.value).toBe(false);

    // 觸發 ESC 鍵
    const escEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
    window.dispatchEvent(escEvent);

    expect(sidebarCollapsed.value).toBe(true);
  });

  it('TC-RWD-SIDEBAR-05: 移動端點擊導覽項目（如任務、日曆、所有文件）自動關閉側邊欄', () => {
    sidebarCollapsed.value = false;

    render(
      h(Sidebar, {
        folders: [],
        docMeta: {},
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onCreateFolder: vi.fn(),
        onDeleteFolder: vi.fn(),
      }),
      container
    );

    const navItems = container.querySelectorAll('.nraft-sidebar__nav-item');
    expect(navItems.length).toBeGreaterThan(0);

    // 點擊「任務」導覽項
    const taskNav = navItems[1] as HTMLDivElement;
    taskNav.click();

    expect(activeView.value).toBe('tasks');
    expect(sidebarCollapsed.value).toBe(true);
  });

  it('TC-RWD-SIDEBAR-06: OutlineSidebar 大綱側邊欄在移動端具備遮罩、關閉按鈕與點選跳轉自動收折', async () => {
    sidebarCollapsed.value = false;
    const onJumpSpy = vi.fn();

    render(
      h(OutlineSidebar, {
        document: mockDoc,
        onJumpToBlock: onJumpSpy,
      }),
      container
    );

    await new Promise((r) => setTimeout(r, 10));

    // 驗證遮罩存在
    const backdrop = container.querySelector('.nraft-sidebar-backdrop') as HTMLDivElement;
    expect(backdrop).toBeTruthy();

    // 驗證關閉按鈕
    const closeBtn = container.querySelector('.nraft-sidebar-close-btn') as HTMLButtonElement;
    expect(closeBtn).toBeTruthy();

    // 驗證大綱條目點擊跳轉並自動收合側邊欄
    const outlineItems = container.querySelectorAll('.nraft-outline-item');
    expect(outlineItems.length).toBeGreaterThan(1);
    const headingItem = outlineItems[1] as HTMLDivElement;
    headingItem.click();

    expect(onJumpSpy).toHaveBeenCalledWith('b-1');
    expect(sidebarCollapsed.value).toBe(true);
  });

  it('TC-RWD-SIDEBAR-07: AIAssistant 右側助理抽屜在移動端呈現遮罩、支援向右滑動關閉與 ESC 鍵關閉', () => {
    showAISidebar.value = true;

    render(h(AIAssistant, {}), container);

    // 驗證背景遮罩
    const backdrop = container.querySelector('.nraft-drawer-backdrop') as HTMLDivElement;
    expect(backdrop).toBeTruthy();

    // 點擊遮罩關閉
    backdrop.click();
    expect(showAISidebar.value).toBe(false);

    // 重新開啟並測試向右滑動手勢 (startX: 100 -> endX: 180, deltaX = +80px)
    showAISidebar.value = true;
    render(h(AIAssistant, {}), container);

    const aside = container.querySelector('aside.nraft-ai-assistant') as HTMLElement;
    expect(aside).toBeTruthy();

    const touchStartEvent = new Event('touchstart', { bubbles: true }) as any;
    touchStartEvent.touches = [{ clientX: 100, clientY: 100 }];
    aside.dispatchEvent(touchStartEvent);

    const touchEndEvent = new Event('touchend', { bubbles: true }) as any;
    touchEndEvent.changedTouches = [{ clientX: 180, clientY: 105 }];
    aside.dispatchEvent(touchEndEvent);

    expect(showAISidebar.value).toBe(false);
  });

  it('TC-RWD-SIDEBAR-08: 傳入 renderBackdrop={false} 時，Sidebar 與 OutlineSidebar 元件內部不應重複輸出遮罩', () => {
    sidebarCollapsed.value = false;
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 900 });
    Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: 900 });
    updateViewportDimensions();
    expect(isTablet.value).toBe(true);
    expect(isTabletDown.value).toBe(true);

    render(
      h(Sidebar, {
        folders: [],
        docMeta: {},
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onCreateFolder: vi.fn(),
        onDeleteFolder: vi.fn(),
        renderBackdrop: false,
      }),
      container
    );
    expect(container.querySelectorAll('.nraft-sidebar-backdrop').length).toBe(0);

    render(
      h(OutlineSidebar, {
        document: mockDoc,
        onJumpToBlock: vi.fn(),
        renderBackdrop: false,
      }),
      container
    );
    expect(container.querySelectorAll('.nraft-sidebar-backdrop').length).toBe(0);
  });

  it('TC-RWD-SIDEBAR-09: App 平板斷點下渲染側邊欄時，.nraft-sidebar-backdrop 必須位於 .nraft-app__sidebar 外側前序兄弟節點，不得覆蓋側邊欄本體', async () => {
    // 模擬平板窄桌面寬度 (900x900)
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 900 });
    Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: 900 });
    updateViewportDimensions();
    expect(isTablet.value).toBe(true);
    expect(isTabletDown.value).toBe(true);

    const prevToken = token.value;
    const prevDoc = currentDoc.value;
    const prevRole = currentDocRole.value;
    const prevMeta = workspaceMeta.value;
    const prevShared = isSharedDocView.value;
    const prevSidebarMode = editorLeftSidebarMode.value;
    const prevSettingsModal = showWorkspaceSettingsModal.value;

    vi.spyOn(LocalDocStore, 'pruneExpiredDocs').mockResolvedValue(0);
    vi.spyOn(LocalDocStore, 'pruneRemovedWorkspaceDocs').mockResolvedValue(0);
    vi.spyOn(LocalDocStore, 'putBatch').mockResolvedValue(undefined);
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getMeta').mockResolvedValue({ name: 'Test WS', folders: [], docMeta: {} } as any);
    vi.spyOn(ApiService, 'getTrash').mockResolvedValue({ docs: [] } as any);
    vi.spyOn(ApiService, 'getRecentDocs').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getGraph').mockResolvedValue({ nodes: [], edges: [] } as any);
    vi.spyOn(ApiService, 'getMindmap').mockResolvedValue(null as any);

    try {
      token.value = '';
      currentDoc.value = mockDoc;
      currentDocRole.value = 'editor';
      workspaceMeta.value = { name: 'Test WS', folders: [], docMeta: {} } as any;
      isSharedDocView.value = false;
      activeView.value = 'editor';
      editorLeftSidebarMode.value = 'document';
      sidebarCollapsed.value = false;

      render(h(App, {}), container);
      await new Promise((r) => setTimeout(r, 20));

      const contentRow = container.querySelector('.nraft-app__content-row') as HTMLElement;
      const sidebarWrap = container.querySelector('.nraft-app__sidebar') as HTMLElement;
      const backdrop = container.querySelector('.nraft-sidebar-backdrop') as HTMLElement;
      const outlineAside = container.querySelector('aside.nraft-outline-sidebar') as HTMLElement;

      expect(contentRow).toBeTruthy();
      expect(sidebarWrap).toBeTruthy();
      expect(backdrop).toBeTruthy();
      expect(outlineAside).toBeTruthy();

      // 關鍵防迴歸斷言 1：遮罩絕不可位於 .nraft-app__sidebar 內部（否則會被 overflow:hidden 與 Stacking Context 困住而糊住側邊欄）
      expect(sidebarWrap.querySelectorAll('.nraft-sidebar-backdrop').length).toBe(0);

      // 關鍵防迴歸斷言 2：遮罩必須與 .nraft-app__sidebar 同在 .nraft-app__content-row 內且緊鄰於其前方
      expect(backdrop.parentElement).toBe(contentRow);
      expect(sidebarWrap.parentElement).toBe(contentRow);
      expect(backdrop.nextElementSibling).toBe(sidebarWrap);

      // 驗證點擊外側遮罩可正常收合側邊欄並移除遮罩
      backdrop.click();
      await new Promise((r) => setTimeout(r, 10));
      expect(sidebarCollapsed.value).toBe(true);
      expect(container.querySelector('.nraft-sidebar-backdrop')).toBeFalsy();

      // 切回工作區導覽側邊欄展開狀態，亦須符合相同外層兄弟結構
      sidebarCollapsed.value = false;
      editorLeftSidebarMode.value = 'workspace';
      activeView.value = 'explorer';
      await new Promise((r) => setTimeout(r, 10));

      const wsBackdrop = container.querySelector('.nraft-sidebar-backdrop') as HTMLElement;
      const wsSidebarWrap = container.querySelector('.nraft-app__sidebar') as HTMLElement;
      expect(wsBackdrop).toBeTruthy();
      expect(wsSidebarWrap).toBeTruthy();
      expect(wsSidebarWrap.querySelectorAll('.nraft-sidebar-backdrop').length).toBe(0);
      expect(wsBackdrop.nextElementSibling).toBe(wsSidebarWrap);

      // 若任何路徑試圖切到 activeView = 'settings'，不得隱藏側邊欄變全白，應自動保持有效視圖、以彈窗開啟設定且不出現在麵包屑
      activeView.value = 'settings';
      await new Promise((r) => setTimeout(r, 20));
      expect(showWorkspaceSettingsModal.value).toBe(true);
      expect(activeView.value).toBe('explorer');
      expect(container.querySelector('.nui-settings-dialog-card')).toBeTruthy();
      expect(container.querySelector('.nraft-app__sidebar')).toBeTruthy();
      expect(container.querySelector('nav[aria-label="Settings breadcrumbs"]')).toBeFalsy();
    } finally {
      token.value = prevToken;
      currentDoc.value = prevDoc;
      currentDocRole.value = prevRole;
      workspaceMeta.value = prevMeta;
      isSharedDocView.value = prevShared;
      editorLeftSidebarMode.value = prevSidebarMode;
      showWorkspaceSettingsModal.value = prevSettingsModal;
      activeView.value = 'explorer';
      sidebarCollapsed.value = false;
      vi.restoreAllMocks();
    }
  });
});
