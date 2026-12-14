import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { FileExplorer } from '../../src/components/Explorer/FileExplorer';
import { MobileHomeView } from '../../src/components/Mobile/MobileHomeView';
import { MobileFloatingDock } from '../../src/components/Mobile/MobileFloatingDock';
import { TabBar } from '../../src/components/Layout/TabBar';
import {
  activeView,
  activeFolderId,
  mobileExplorerView,
  sidebarCollapsed,
  showAISidebar,
  openTabs,
  activeTabId,
} from '../../src/state/ui';
import { breakpoint } from '../../src/state/responsive';
import { workspaceMeta } from '../../src/state/docs';
import { waitNextTick } from '../test_helpers';

describe('手機端原廠階層導航、首頁、雙欄卡片網格與底部懸浮 Dock 測試套件 (圖 1, 圖 2, 圖 3)', () => {
  let container: HTMLDivElement;

  const mockFolders = [
    { id: 'f-ai', name: '1 ai skill' },
    { id: 'f-gas', name: '1.GasZoos' },
    { id: 'f-104', name: '104' },
    { id: 'f-trip', name: '2026TripBaa' },
    { id: 'f-unclass', name: '未分類' },
  ];

  const mockDocMeta = {
    'doc-1': { id: 'doc-1', title: '黑箱逆向 API', folderId: 'f-ai', updatedAt: 1000 },
    'doc-2': { id: 'doc-2', title: 'Frida skill', folderId: 'f-ai', updatedAt: 2000 },
    'doc-3': { id: 'doc-3', title: '風控防禦規則', folderId: 'f-gas', updatedAt: 3000 },
    'doc-4': { id: 'doc-4', title: '全域所有文件1', folderId: 'f-unclass', updatedAt: 4000 },
  } as any;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    vi.clearAllMocks();

    breakpoint.value = 'mobile'; // 鎖定手機端斷點 (< 768px)
    sidebarCollapsed.value = true; // 模擬手機常態：左側側邊欄抽屜收合
    activeView.value = 'explorer';
    activeFolderId.value = 'all';
    mobileExplorerView.value = 'home';
    showAISidebar.value = false;
    openTabs.value = [{ id: 'tab-all', title: '所有文件', type: 'all', closable: false }];
    activeTabId.value = 'tab-all';

    workspaceMeta.value = {
      id: 'ws-default',
      name: '預設空間',
      folders: mockFolders,
      docMeta: mockDocMeta,
    } as any;
  });

  afterEach(() => {
    render(null, container);
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
    breakpoint.value = 'desktop';
    sidebarCollapsed.value = false;
    showAISidebar.value = false;
  });

  it('TC-MOBILE-01: 手機端首頁渲染（對標圖 1）：渲染大標題「首頁」、主要導航清單與資料夾文件數量計數', async () => {
    const onOpenAllDocs = vi.fn();
    const onSelectFolder = vi.fn();
    const onSelectDoc = vi.fn();
    const onOpenShared = vi.fn();

    render(
      h(MobileHomeView, {
        folders: mockFolders,
        docMeta: mockDocMeta,
        sharedCount: 3,
        onSelectDoc,
        onOpenAllDocs,
        onSelectFolder,
        onOpenShared,
        onNewDoc: vi.fn(),
      }),
      container
    );
    await waitNextTick();

    // 1. 驗證大標題「首頁」
    const titleEl = container.querySelector('.nui-mobile-home-title');
    expect(titleEl).toBeTruthy();
    expect(titleEl?.textContent).toBe('首頁');

    // 2. 驗證主要導航項
    const allDocsItem = container.querySelector('[data-testid="mobile-nav-all-docs"]');
    expect(allDocsItem).toBeTruthy();
    expect(allDocsItem?.textContent).toContain('所有文件');

    const sharedItem = container.querySelector('[data-testid="mobile-nav-shared-docs"]');
    expect(sharedItem).toBeTruthy();
    expect(sharedItem?.textContent).toContain('與我共享');
    expect(sharedItem?.textContent).toContain('3'); // sharedCount

    const templatesItem = container.querySelector('[data-testid="mobile-nav-templates"]');
    expect(templatesItem).toBeNull();
    const navGroup = container.querySelector('.nui-mobile-nav-group');
    expect(navGroup).toBeTruthy();
    expect(container.querySelectorAll('.nui-mobile-nav-item').length).toBe(2);
    expect(navGroup?.textContent).not.toContain('我的範本');
    expect(navGroup?.textContent).not.toContain('21');

    // 3. 驗證資料夾清單與動態文件計數
    const folderAiItem = container.querySelector('[data-testid="mobile-folder-f-ai"]');
    expect(folderAiItem).toBeTruthy();
    expect(folderAiItem?.textContent).toContain('1 ai skill');
    expect(folderAiItem?.textContent).toContain('2'); // doc-1, doc-2

    const folderGasItem = container.querySelector('[data-testid="mobile-folder-f-gas"]');
    expect(folderGasItem).toBeTruthy();
    expect(folderGasItem?.textContent).toContain('1.GasZoos');
    expect(folderGasItem?.textContent).toContain('1'); // doc-3
  });

  it('TC-MOBILE-02: 手機端首頁點擊切換（圖 1 -> 圖 2 與 圖 3）：點擊所有文件進入所有文件，點擊資料夾進入資料夾', async () => {
    const handleSelectFolder = vi.fn((fId: string) => {
      activeFolderId.value = fId;
      mobileExplorerView.value = fId === 'all' ? 'all' : 'folder';
    });

    render(
      h(FileExplorer, {
        folders: mockFolders,
        docMeta: mockDocMeta,
        activeFolderIdVal: activeFolderId.value,
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onSelectFolder: handleSelectFolder,
      }),
      container
    );
    await waitNextTick();

    // 初始狀態：渲染圖 1 首頁
    expect(container.querySelector('.nui-mobile-home-title')).toBeTruthy();

    // 點擊「所有文件」
    const allDocsBtn = container.querySelector('[data-testid="mobile-nav-all-docs"]') as HTMLElement;
    allDocsBtn.click();
    await waitNextTick();

    expect(handleSelectFolder).toHaveBeenCalledWith('all');
    expect(mobileExplorerView.value).toBe('all');
  });

  it('TC-MOBILE-03: 手機端卡片頁標題與操作按鈕（對標圖 2 與 圖 3）：標題、取得 Nraft Plus 與 ··· 更多選項', async () => {
    // 模擬切換到資料夾視圖 (圖 2)
    mobileExplorerView.value = 'folder';
    activeFolderId.value = 'f-ai';

    render(
      h(FileExplorer, {
        folders: mockFolders,
        docMeta: mockDocMeta,
        activeFolderIdVal: 'f-ai',
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onSelectFolder: vi.fn(),
      }),
      container
    );
    await waitNextTick();

    // 驗證大標題為該資料夾名稱
    const titleEl = container.querySelector('.nui-view-title');
    expect(titleEl?.textContent?.trim()).toBe('1 ai skill');

    // 驗證手機端操作按鈕：取得 Nraft Plus 與 ··· (對標圖 2 & 3)
    const plusBtn = container.querySelector('.nui-mobile-plus-pill-btn');
    expect(plusBtn).toBeTruthy();
    expect(plusBtn?.textContent).toContain('取得 Nraft Plus');

    const moreBtn = container.querySelector('.nui-mobile-more-btn');
    expect(moreBtn).toBeTruthy();
  });

  it('TC-MOBILE-04: 手機端頂部導航列 (TabBar) 自適應（圖 1 / 圖 2 / 圖 3）：首頁呈現立體圓球頭像；子視圖呈現返回首頁 ‹ 按鈕', async () => {
    // 1. 首頁模式 (圖 1)
    mobileExplorerView.value = 'home';
    render(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      }),
      container
    );
    await waitNextTick();

    // 首頁左側：渲染立體圓球頭像按鈕
    const sphereAvatarBtn = container.querySelector('[data-testid="mobile-home-avatar-btn"]');
    expect(sphereAvatarBtn).toBeTruthy();

    // 首頁搜尋膠囊：placeholder 為「開啟」
    const searchInput = container.querySelector('.nui-search-pill-input') as HTMLInputElement;
    expect(searchInput.getAttribute('placeholder')).toBe('開啟');

    // 2. 切換到資料夾檢視模式 (圖 2)
    render(null, container);
    mobileExplorerView.value = 'folder';
    activeFolderId.value = 'f-ai';

    render(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      }),
      container
    );
    await waitNextTick();

    // 資料夾頁左側：渲染返回首頁按鈕 ‹
    const backBtn = container.querySelector('[data-testid="mobile-back-to-home-btn"]') as HTMLElement;
    expect(backBtn).toBeTruthy();

    // 資料夾搜尋膠囊：placeholder 顯示資料夾名稱「1 ai skill」
    const folderSearchInput = container.querySelector('.nui-search-pill-input') as HTMLInputElement;
    expect(folderSearchInput.getAttribute('placeholder')).toBe('1 ai skill');

    // 點擊返回首頁按鈕
    backBtn.click();
    await waitNextTick();
    expect(mobileExplorerView.value).toBe('home');
  });

  it('TC-MOBILE-05: 手機端常駐底部懸浮導航欄 (MobileFloatingDock)：左膠囊（首頁/任務/日曆）與右膠囊（AI助理/新增）點擊聯動', async () => {
    const handleNewDoc = vi.fn();

    render(
      h(MobileFloatingDock, {
        onNewDoc: handleNewDoc,
      }),
      container
    );
    await waitNextTick();

    const homeBtn = container.querySelector('[data-testid="dock-btn-home"]') as HTMLElement;
    const tasksBtn = container.querySelector('[data-testid="dock-btn-tasks"]') as HTMLElement;
    const calendarBtn = container.querySelector('[data-testid="dock-btn-calendar"]') as HTMLElement;
    const aiBtn = container.querySelector('[data-testid="dock-btn-ai"]') as HTMLElement;
    const addBtn = container.querySelector('[data-testid="dock-btn-add"]') as HTMLElement;

    expect(homeBtn).toBeTruthy();
    expect(tasksBtn).toBeTruthy();
    expect(calendarBtn).toBeTruthy();
    expect(aiBtn).toBeTruthy();
    expect(addBtn).toBeTruthy();

    // 1. 點擊「任務」切換視圖
    tasksBtn.click();
    await waitNextTick();
    expect(activeView.value).toBe('tasks');

    // 2. 點擊「首頁」返回 explorer 且 mobileExplorerView 為 home
    homeBtn.click();
    await waitNextTick();
    expect(activeView.value).toBe('explorer');
    expect(mobileExplorerView.value).toBe('home');

    // 3. 點擊「日曆」切換視圖
    calendarBtn.click();
    await waitNextTick();
    expect(activeView.value).toBe('calendar');

    // 4. 點擊「AI 助理」開關
    expect(showAISidebar.value).toBe(false);
    aiBtn.click();
    await waitNextTick();
    expect(showAISidebar.value).toBe(true);

    // 5. 點擊「新增文件」
    addBtn.click();
    expect(handleNewDoc).toHaveBeenCalledTimes(1);
  });

  it('TC-MOBILE-06: 手機端 UI 優化驗證：消除重複雙灰球、補齊編輯器返回/大綱/格式面板/分享導航，以及全螢幕抽屜開啟時 Dock 自動避讓', async () => {
    // 1. 首頁模式下驗證頂部只有 1 顆首字母頭像、左側有側邊欄開關、右側有深淺色切換
    activeView.value = 'explorer';
    mobileExplorerView.value = 'home';
    render(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      }),
      container
    );
    await waitNextTick();

    const avatarBtns = container.querySelectorAll('.nui-mobile-avatar-btn');
    expect(avatarBtns.length).toBe(1);
    expect(container.querySelector('.nui-mobile-sphere-avatar--letter')).not.toBeNull();
    expect(container.querySelector('[data-testid="mobile-sidebar-drawer-btn"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="mobile-theme-toggle-btn"]')).not.toBeNull();

    // 2. 切換至文件編輯器模式 (editor)，驗證左側出現「返回文件列表」與「切換文件大綱目錄」，右側出現「分享」與「格式檢查器面板」
    render(null, container);
    activeView.value = 'editor';
    render(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      }),
      container
    );
    await waitNextTick();

    const editorBackBtn = container.querySelector('[data-testid="mobile-editor-back-btn"]') as HTMLElement;
    const editorOutlineBtn = container.querySelector('[data-testid="mobile-editor-outline-btn"]') as HTMLElement;
    const editorShareBtn = container.querySelector('[data-testid="mobile-editor-share-btn"]') as HTMLElement;
    const editorInspectorBtn = container.querySelector('[data-testid="mobile-editor-inspector-btn"]') as HTMLElement;
    expect(editorBackBtn).not.toBeNull();
    expect(editorOutlineBtn).not.toBeNull();
    expect(editorShareBtn).not.toBeNull();
    expect(editorInspectorBtn).not.toBeNull();

    // 2.5 切換至「任務 (tasks)」視圖時，手機端維持統一搜尋膠囊而隱藏桌面多餘分頁條
    render(null, container);
    activeView.value = 'tasks';
    render(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      }),
      container
    );
    await waitNextTick();
    expect(container.querySelector('.nraft-tabbar__list')).toBeNull();
    expect(container.querySelector('.nui-search-pill')).not.toBeNull();

    // 3. 驗證 MobileFloatingDock 在全螢幕抽屜 (如左側側邊欄抽屜 !sidebarCollapsed 或 AI 助理 showAISidebar) 開啟時自動加上 --hidden 避讓
    render(null, container);
    activeView.value = 'explorer';
    sidebarCollapsed.value = true;
    showAISidebar.value = false;
    render(h(MobileFloatingDock, { onNewDoc: vi.fn() }), container);
    await waitNextTick();
    const dockEl = container.querySelector('[data-testid="nui-mobile-floating-dock"]') as HTMLElement;
    expect(dockEl.classList.contains('nui-mobile-floating-dock-container--hidden')).toBe(false);

    // 展開左側側邊欄抽屜 (!sidebarCollapsed) 時 Dock 自動下潛避讓
    sidebarCollapsed.value = false;
    render(h(MobileFloatingDock, { onNewDoc: vi.fn() }), container);
    await waitNextTick();
    expect(
      container
        .querySelector('[data-testid="nui-mobile-floating-dock"]')
        ?.classList.contains('nui-mobile-floating-dock-container--hidden')
    ).toBe(true);
    sidebarCollapsed.value = true;

    showAISidebar.value = true;
    render(h(MobileFloatingDock, { onNewDoc: vi.fn() }), container);
    await waitNextTick();
    expect(
      container
        .querySelector('[data-testid="nui-mobile-floating-dock"]')
        ?.classList.contains('nui-mobile-floating-dock-container--hidden')
    ).toBe(true);
    showAISidebar.value = false;
  });
});
