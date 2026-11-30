import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { OutlineSidebar } from '../../src/components/Editor/OutlineSidebar';
import { TabBar } from '../../src/components/Layout/TabBar';
import { currentDoc, workspaceMeta } from '../../src/state/docs';
import { activeView, activeTabId, showFormatPanel, openTabs } from '../../src/state/ui';
import { waitNextTick } from '../test_helpers';

describe('大綱搜尋與取代 (Find & Replace)、頁面預設標題與圖示樣式測試套件', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    vi.clearAllMocks();
    showFormatPanel.value = false;
    currentDoc.value = null;
    openTabs.value = [];
    workspaceMeta.value = {
      id: 'ws-default',
      name: '預設工作區',
      folders: [],
      docMeta: {},
    } as any;
  });

  afterEach(() => {
    render(null, container);
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
  });

  it('TC-REFINEMENT-01: 沒有標題的文件在 TabBar 與 OutlineSidebar 中均顯示為「未命名頁面」', () => {
    const mockDoc: any = {
      id: 'doc-empty-title',
      title: '',
      blocks: [],
      updatedAt: Date.now(),
    };
    currentDoc.value = mockDoc;
    activeView.value = 'editor';
    activeTabId.value = 'tab-doc-empty-title';
    openTabs.value = [
      { id: 'tab-doc-empty-title', title: '', type: 'doc', docId: 'doc-empty-title', closable: true },
    ];

    // 1. 測試 OutlineSidebar
    render(
      h(OutlineSidebar, {
        document: mockDoc,
        onJumpToBlock: vi.fn(),
      }),
      container
    );
    const docTitleEl = container.querySelector('.doc-title');
    expect(docTitleEl).toBeTruthy();
    expect(docTitleEl?.textContent).toBe('未命名頁面');

    const outlineDocTitleEl = container.querySelector('.nraft-outline-item--doc-title .nraft-outline-item__text');
    expect(outlineDocTitleEl?.textContent).toBe('未命名頁面');

    // 2. 測試 TabBar 麵包屑
    render(null, container);
    render(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      }),
      container
    );
    const currentBreadcrumb = container.querySelector('.nraft-breadcrumb-item--current .nraft-breadcrumb-item__text');
    expect(currentBreadcrumb?.textContent?.trim()).toBe('未命名頁面');
  });

  it('TC-REFINEMENT-02: 右側邊欄切換開關不包含突兀 caret 文字，且具備標準圖示尺寸', () => {
    const mockDoc: any = {
      id: 'doc-1',
      title: '測試頁面',
      blocks: [],
      updatedAt: Date.now(),
    };
    currentDoc.value = mockDoc;
    activeView.value = 'editor';

    render(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      }),
      container
    );

    const rightToggleBtn = container.querySelector('.nui-right-sidebar-toggle-btn');
    expect(rightToggleBtn).toBeTruthy();
    // 驗證按鈕內部不包含文字 caret
    const caretSpan = rightToggleBtn?.querySelector('.nui-caret');
    expect(caretSpan).toBeNull();
    // 驗證包含 SVG
    const svgEl = rightToggleBtn?.querySelector('svg');
    expect(svgEl).toBeTruthy();
  });

  it('TC-REFINEMENT-03: OutlineSidebar 放大鏡分頁呈現原廠搜尋面板 (尋找模式、過濾選項、沒有結果)', async () => {
    const mockDoc: any = {
      id: 'doc-search-test',
      title: '搜尋測試頁面',
      blocks: [
        { id: 'b1', type: 'text', content: '第一段內容包含關鍵字 Apple' },
        { id: 'b2', type: 'text', content: '第二段內容包含 Banana' },
      ],
      updatedAt: Date.now(),
    };

    render(
      h(OutlineSidebar, {
        document: mockDoc,
        onJumpToBlock: vi.fn(),
      }),
      container
    );

    // 切換至 search tab (第 4 個按鈕)
    const tabs = container.querySelectorAll('.nraft-outline-tab-btn');
    const searchTab = tabs[3] as HTMLButtonElement;
    searchTab.click();
    await waitNextTick();

    // 驗證呈現模式按鈕
    const modeBtn = container.querySelector('.nui-search-mode-btn');
    expect(modeBtn).toBeTruthy();
    expect(modeBtn?.textContent).toContain('尋找');

    // 驗證搜尋選項按鈕存在
    const optionsBtn = container.querySelector('.nui-search-options-btn');
    expect(optionsBtn).toBeTruthy();

    // 驗證搜尋輸入框存在且 placeholder 為「在頁面上尋找文字」
    const searchInput = container.querySelector('.nui-search-native-input') as HTMLInputElement;
    expect(searchInput).toBeTruthy();
    expect(searchInput.placeholder).toBe('在頁面上尋找文字');

    // 驗證初始狀態顯示「沒有結果」
    const statusText = container.querySelector('.nui-search-status-label');
    expect(statusText?.textContent).toBe('沒有結果');

    // 輸入搜尋字串「Apple」
    searchInput.value = 'Apple';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    // 驗證狀態列更新為找到 1 項
    expect(statusText?.textContent).toContain('第 1 項，共 1 項');

    // 驗證結果清單與高亮
    const resultItem = container.querySelector('.outline-search-result-item');
    expect(resultItem).toBeTruthy();
    const highlightMark = resultItem?.querySelector('.nui-search-highlight');
    expect(highlightMark?.textContent).toBe('Apple');
  });

  it('TC-REFINEMENT-04: OutlineSidebar 支援切換為「尋找與取代」模式並渲染取代按鈕列', async () => {
    const mockDoc: any = {
      id: 'doc-replace-test',
      title: '取代測試頁面',
      blocks: [
        { id: 'b1', type: 'text', content: '舊字串內容' },
      ],
      updatedAt: Date.now(),
    };
    const mockUpdateBlocks = vi.fn();

    render(
      h(OutlineSidebar, {
        document: mockDoc,
        onJumpToBlock: vi.fn(),
        onUpdateBlocks: mockUpdateBlocks,
      }),
      container
    );

    // 切換至 search tab
    const tabs = container.querySelectorAll('.nraft-outline-tab-btn');
    (tabs[3] as HTMLButtonElement).click();
    await waitNextTick();

    // 點擊模式下拉選單
    const modeBtn = container.querySelector('.nui-search-mode-btn') as HTMLButtonElement;
    modeBtn.click();
    await waitNextTick();

    // 點擊「尋找與取代」選項
    const menuItems = container.querySelectorAll('.nui-search-menu-item');
    const replaceMenuItem = Array.from(menuItems).find((el) => el.textContent?.includes('尋找與取代')) as HTMLButtonElement;
    expect(replaceMenuItem).toBeTruthy();
    replaceMenuItem.click();
    await waitNextTick();

    // 驗證按鈕文字切換
    expect(modeBtn.textContent).toContain('尋找與取代');

    // 驗證取代區塊出現
    const replaceBlock = container.querySelector('.nui-replace-block');
    expect(replaceBlock).toBeTruthy();

    const replaceButtons = container.querySelectorAll('.nui-replace-btn');
    expect(replaceButtons.length).toBe(2);
    expect(replaceButtons[0].textContent?.trim()).toBe('取代');
    expect(replaceButtons[1].textContent?.trim()).toBe('全部取代');
  });
});
