import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { TabBar } from '../../src/components/Layout/TabBar';
import {
  activeView,
  activeTabId,
  openTabs,
  activeFolderId,
  searchQuery,
  sidebarCollapsed,
} from '../../src/state/ui';
import { currentDoc, docBreadcrumbs } from '../../src/state/docs';

describe('Worker 2: 頂部導航列全解析度適配測試套件 (RWD TabBar Responsive)', () => {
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
    currentDoc.value = null;
    docBreadcrumbs.value = [];
  });

  afterEach(() => {
    render(null, container);
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
    vi.clearAllMocks();
  });

  it('TC-RWD-TAB-01: 側邊欄開關按鈕（漢堡鈕）具備完整無障礙標籤與自適應類別，點擊能正確切換收折狀態', () => {
    render(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      }),
      container
    );

    const toggleBtn = container.querySelector('.nui-sidebar-toggle-btn--tabbar') as HTMLButtonElement;
    expect(toggleBtn).not.toBeNull();
    // 驗證無障礙屬性
    expect(toggleBtn.getAttribute('aria-label')).toBe('收起側邊欄');

    // 點擊觸發切換
    toggleBtn.click();
    expect(sidebarCollapsed.value).toBe(true);
  });

  it('TC-RWD-TAB-02: 搜尋膠囊在聚焦 (focus) 與失焦 (blur) 時，能動態觸發 focused class 自適應擴展', () => {
    render(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      }),
      container
    );

    const centerContainer = container.querySelector('.nui-topbar-center') as HTMLElement;
    const searchPill = container.querySelector('.nui-search-pill') as HTMLElement;
    const input = container.querySelector('.nui-search-pill-input') as HTMLInputElement;

    expect(centerContainer).not.toBeNull();
    expect(searchPill).not.toBeNull();
    expect(input).not.toBeNull();

    // 初始狀態未聚焦
    expect(centerContainer.classList.contains('nui-topbar-center--focused')).toBe(false);
    expect(searchPill.classList.contains('nui-search-pill--focused')).toBe(false);

    // 觸發 focus
    input.dispatchEvent(new Event('focus'));
    render(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      }),
      container
    );
    expect(centerContainer.classList.contains('nui-topbar-center--focused')).toBe(true);
    expect(searchPill.classList.contains('nui-search-pill--focused')).toBe(true);

    // 觸發 blur
    input.dispatchEvent(new Event('blur'));
    render(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      }),
      container
    );
    expect(centerContainer.classList.contains('nui-topbar-center--focused')).toBe(false);
    expect(searchPill.classList.contains('nui-search-pill--focused')).toBe(false);
  });

  it('TC-RWD-TAB-03: 分享按鈕文字包含 nui-header-share-text，支援行動端極窄螢幕自動隱藏文字保留圖示', () => {
    // 切換為編輯器模式
    activeView.value = 'editor';
    currentDoc.value = { id: 'doc-1', title: '測試文檔', content: '' } as any;

    render(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      }),
      container
    );

    const shareBtn = container.querySelector('.nui-header-share-pill-btn') as HTMLButtonElement;
    expect(shareBtn).not.toBeNull();
    const shareText = shareBtn.querySelector('.nui-header-share-text');
    expect(shareText).not.toBeNull();
    expect(shareText!.textContent).toBe('分享');
  });

  it('TC-RWD-TAB-04: 說明與支援按鈕具備 nui-header-help-btn 類別，能在手機端自適應隱藏以釋放寶貴寬度', () => {
    activeView.value = 'explorer';

    render(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      }),
      container
    );

    const helpBtn = container.querySelector('.nui-header-help-btn');
    expect(helpBtn).not.toBeNull();
  });

  it('TC-RWD-TAB-05: 編輯模式下麵包屑包含階層與當前文檔節點，結構支援橫向自適應截斷', () => {
    activeView.value = 'editor';
    currentDoc.value = { id: 'doc-nested', title: '超長文檔標題自適應測試', content: '' } as any;
    docBreadcrumbs.value = [
      { id: 'parent-doc', title: '父層文檔' } as any,
    ];

    render(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      }),
      container
    );

    const breadcrumbNav = container.querySelector('.nraft-breadcrumb-nav');
    expect(breadcrumbNav).not.toBeNull();

    const items = container.querySelectorAll('.nraft-breadcrumb-item');
    expect(items.length).toBeGreaterThanOrEqual(2);

    const currentItem = container.querySelector('.nraft-breadcrumb-item--current');
    expect(currentItem).not.toBeNull();
    expect(currentItem!.textContent).toContain('超長文檔標題自適應測試');
  });
});
