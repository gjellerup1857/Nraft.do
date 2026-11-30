import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { TabBar } from '../../src/components/Layout/TabBar';
import { Sidebar } from '../../src/components/Layout/Sidebar';
import { FileExplorer } from '../../src/components/Explorer/FileExplorer';
import {
  activeView,
  activeTabId,
  openTabs,
  activeFolderId,
  searchQuery,
  sidebarCollapsed,
} from '../../src/state/ui';

describe('頂部導覽列、側邊欄與文件總管精緻化視覺測試 (Topbar, Sidebar & Explorer)', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    searchQuery.value = '';
    activeView.value = 'explorer';
    activeFolderId.value = 'all';
    openTabs.value = [
      { id: 'tab-all', title: '所有文件', type: 'all', closable: false },
    ];
    activeTabId.value = 'tab-all';
    sidebarCollapsed.value = false;
  });

  afterEach(() => {
    render(null, container);
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
    vi.clearAllMocks();
  });

  it('TC-UI-01: 側邊欄頂部工作區 header 右上角之收折切換按鈕已被移除', () => {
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

    const wsHeader = container.querySelector('.nui-ws-header-container');
    expect(wsHeader).not.toBeNull();
    // 驗證工作區 header 內部不再包含收折按鈕
    const toggleBtnInWsHeader = wsHeader!.querySelector('.nui-sidebar-toggle-btn');
    expect(toggleBtnInWsHeader).toBeNull();
  });

  it('TC-UI-02: TabBar 左上角品牌 Logo 呈現為官方品牌 Logo (/logo.png)', () => {
    render(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      }),
      container
    );

    const logoBtn = container.querySelector('.nraft-tabbar__logo-btn');
    expect(logoBtn).not.toBeNull();
    // 驗證包含品牌 Logo 圖示元件，且路徑指向 /logo.png
    const brandLogoImg = logoBtn!.querySelector('img.nraft-tabbar__logo-img') as HTMLImageElement;
    expect(brandLogoImg).not.toBeNull();
    expect(brandLogoImg.src).toContain('/logo.png');
  });

  it('TC-UI-03: TabBar 搜尋列回滾為膠囊風格 [ 🔍 開啟 ⌘K ]，支援輸入與清除', async () => {
    render(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      }),
      container
    );

    // 驗證居中膠囊容器與輸入框
    const searchPill = container.querySelector('.nui-search-pill') as HTMLElement;
    expect(searchPill).not.toBeNull();
    const input = searchPill.querySelector('.nui-search-pill-input') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.placeholder).toBe('開啟');

    // 驗證初始顯示 ⌘K 快捷鍵標籤
    const shortcutBadge = searchPill.querySelector('.nui-search-shortcut');
    expect(shortcutBadge).not.toBeNull();
    expect(shortcutBadge!.textContent).toContain('⌘K');

    // 輸入搜尋字串
    searchQuery.value = '測試筆記';
    render(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      }),
      container
    );

    // 驗證 ⌘K 隱藏，顯示清空按鈕
    expect(searchPill.querySelector('.nui-search-shortcut')).toBeNull();
    const clearBtn = searchPill.querySelector('.nui-search-clear') as HTMLButtonElement;
    expect(clearBtn).not.toBeNull();

    // 點擊清空按鈕
    clearBtn.click();
    expect(searchQuery.value).toBe('');
  });

  it('TC-UI-04: 按下鍵盤 Cmd+K / Ctrl+K 快捷鍵能精確聚焦搜尋膠囊輸入框', async () => {
    render(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      }),
      container
    );

    await new Promise((resolve) => setTimeout(resolve, 20));

    const input = container.querySelector('.nui-search-pill-input') as HTMLInputElement;
    expect(input).not.toBeNull();

    const focusSpy = vi.spyOn(input, 'focus');
    const selectSpy = vi.spyOn(input, 'select');

    // 觸發 Meta+K
    const event = new KeyboardEvent('keydown', {
      key: 'k',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(event);

    expect(focusSpy).toHaveBeenCalled();
    expect(selectSpy).toHaveBeenCalled();
  });

  it('TC-UI-05: Explorer「所有文件」標題左側為白底微陰影方形 + 按鈕', () => {
    render(
      h(FileExplorer, {
        folders: [],
        docMeta: {},
        activeFolderIdVal: 'all',
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onSelectFolder: vi.fn(),
      }),
      container
    );

    const viewHeader = container.querySelector('.nui-view-header-left');
    expect(viewHeader).not.toBeNull();

    // 驗證新增按鈕帶有 square-btn 類別
    const addBtn = viewHeader!.querySelector('.nui-add-doc-square-btn');
    expect(addBtn).not.toBeNull();

    // 驗證內部 SVG 為簡潔線段加號（line 標籤）
    const lines = addBtn!.querySelectorAll('line');
    expect(lines.length).toBe(2);

    // 驗證右側包含視圖切換器
    const segControl = container.querySelector('.nui-view-segmented-control');
    expect(segControl).not.toBeNull();
  });

  it('TC-UI-06: 按下 Escape 鍵能清空搜尋關鍵字並取消聚焦 (blur)', async () => {
    render(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      }),
      container
    );

    const input = container.querySelector('.nui-search-pill-input') as HTMLInputElement;
    expect(input).not.toBeNull();

    input.focus();
    searchQuery.value = '待清空字串';

    const blurSpy = vi.spyOn(input, 'blur');

    // 觸發 Escape 鍵
    const escEvent = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(escEvent);

    expect(searchQuery.value).toBe('');
    expect(blurSpy).toHaveBeenCalled();
  });

  it('TC-UI-07: FileExplorer 空狀態提示文字已同步更新為「+」', () => {
    render(
      h(FileExplorer, {
        folders: [],
        docMeta: {},
        activeFolderIdVal: 'all',
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onSelectFolder: vi.fn(),
      }),
      container
    );

    const emptySubtitle = container.querySelector('.empty-subtitle');
    expect(emptySubtitle).not.toBeNull();
    expect(emptySubtitle!.textContent).toContain('「+」');
    expect(emptySubtitle!.textContent).not.toContain('「⊕」');
  });

  it('TC-UI-08: SCSS 樣式規格靜態檢驗：確認鈴鐺右緣 26px 對齊與導航列無底線', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const scssPath = path.resolve(__dirname, '../../src/styles/main.scss');
    const scssContent = fs.readFileSync(scssPath, 'utf-8');

    // 1. 驗證所有文件主容器右側 padding 為 26px 對齊鈴鐺
    expect(scssContent).toMatch(/\.nui-docs-main-container\s*\{[^}]*padding:\s*32px\s+26px\s+48px\s+48px/);

    // 2. 驗證頂部 TabBar 無底線且與側邊欄背景色統一
    expect(scssContent).toMatch(/\.nraft-tabbar\s*\{[^}]*border-bottom:\s*none\s*!important/);
    expect(scssContent).toMatch(/\.nraft-tabbar\s*\{[^}]*background:\s*\$bg-sidebar\s*!important/);

    // 3. 驗證搜尋膠囊為絕對居中
    expect(scssContent).toMatch(/\.nui-topbar-center\s*\{[^}]*position:\s*absolute/);
    expect(scssContent).toMatch(/\.nui-topbar-center\s*\{[^}]*left:\s*50%/);
  });

  it('TC-UI-09: 全域導航列高度設定為 48px 且內容區域聯動適配 calc(100vh - 48px)', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const scssPath = path.resolve(__dirname, '../../src/styles/main.scss');
    const scssContent = fs.readFileSync(scssPath, 'utf-8');

    // 1. 驗證頂部 TabBar 高度設定為 48px
    expect(scssContent).toMatch(/\.nraft-tabbar\s*\{[^}]*height:\s*48px\s*!important/);

    // 2. 驗證內容容器高度聯動適配 calc(100vh - 48px)
    expect(scssContent).toMatch(/height:\s*calc\(100vh\s*-\s*48px\)/);
  });
});
