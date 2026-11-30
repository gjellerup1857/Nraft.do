import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { ShareExportModal } from '../../src/components/Editor/ShareExportModal';
import { OutlineSidebar } from '../../src/components/Editor/OutlineSidebar';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { isSharedDocView, sidebarCollapsed, activeView, activeFolderId, openTabs, activeTabId } from '../../src/state/ui';
import { token } from '../../src/state/auth';
import { currentDoc } from '../../src/state/docs';
import { TabBar } from '../../src/components/Layout/TabBar';
import { LocalDocStore } from '../../src/services/idb';
import { createMockBlock, createMockDocument, mountComponent, waitNextTick } from '../test_helpers';

describe('文件資訊架構階層、分享側邊欄與模態窗測試套件', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    isSharedDocView.value = false;
    sidebarCollapsed.value = false;
  });

  // ──────────────────────────────────────────
  // 1. ShareExportModal: 移除發佈，僅保留分享與匯出
  // ──────────────────────────────────────────
  it('TC-MODAL-01: ShareExportModal 嚴格僅保留「分享」與「匯出」，徹底移除「發佈」', async () => {
    const doc = createMockDocument({ title: '專案需求文檔 BRD' });
    const { container, unmount } = mountComponent(
      h(ShareExportModal, {
        document: doc,
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const tabButtons = Array.from(container.querySelectorAll('.segment-tab-btn')) as HTMLButtonElement[];
    const tabTexts = tabButtons.map((btn) => btn.textContent?.trim());

    // 驗證按鈕個數恰好為 2 個，且文字包含「分享」與「匯出」，無「發佈」
    expect(tabButtons.length).toBe(2);
    expect(tabTexts).toContain('分享');
    expect(tabTexts).toContain('匯出');
    expect(tabTexts).not.toContain('發佈');

    // 驗證畫面中無「發佈到網路」區塊
    expect(container.textContent).not.toContain('發佈到網路');

    // 點擊「匯出」
    const exportBtn = tabButtons.find((btn) => btn.textContent?.trim() === '匯出');
    expect(exportBtn).toBeDefined();
    exportBtn!.click();
    await waitNextTick();

    // 驗證進入匯出分頁
    expect(container.querySelector('.nui-export-options-list')).not.toBeNull();
  });

  // ──────────────────────────────────────────
  // 2. OutlineSidebar 資訊架構階層與縮排
  // ──────────────────────────────────────────
  it('TC-OUTLINE-01: 文件名稱置頂加粗（不縮排），大標題/副標題/標題階層樣式正確', async () => {
    const onJumpToBlock = vi.fn();
    const doc = createMockDocument({
      title: 'Relate 對話式關係分析工具',
      blocks: [
        createMockBlock({ id: 'b-h1', type: 'heading', content: '1. 文件資訊', meta: { level: 1 } }),
        createMockBlock({ id: 'b-h2', type: 'heading', content: '2.1 背景說明', meta: { level: 2 } }),
        createMockBlock({ id: 'b-h3', type: 'heading', content: '2.1.1 細節條目', meta: { level: 3 } }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(OutlineSidebar, {
        document: doc,
        onJumpToBlock,
      })
    );
    unmountFn = unmount;

    // 1. 驗證文件名稱加粗 (不縮排)
    const docTitleItem = container.querySelector('.nraft-outline-item--doc-title');
    expect(docTitleItem).not.toBeNull();
    const boldText = docTitleItem!.querySelector('.nraft-outline-item__text--bold');
    expect(boldText).not.toBeNull();
    expect(boldText!.textContent).toBe('Relate 對話式關係分析工具');

    // 2. 驗證大標題 (H1) 具有 nraft-outline-item--h1 class
    const h1Item = container.querySelector('.nraft-outline-item--h1');
    expect(h1Item).not.toBeNull();
    expect(h1Item!.textContent).toContain('1. 文件資訊');

    // 3. 驗證副標題 (H2) 具有 nraft-outline-item--h2 class
    const h2Item = container.querySelector('.nraft-outline-item--h2');
    expect(h2Item).not.toBeNull();
    expect(h2Item!.textContent).toContain('2.1 背景說明');

    // 4. 驗證標題 (H3) 具有 nraft-outline-item--h3 class
    const h3Item = container.querySelector('.nraft-outline-item--h3');
    expect(h3Item).not.toBeNull();
    expect(h3Item!.textContent).toContain('2.1.1 細節條目');

    // 5. 點擊大標題，驗證觸發 onJumpToBlock
    (h1Item as HTMLElement).click();
    await waitNextTick();
    expect(onJumpToBlock).toHaveBeenCalledWith('b-h1');
  });

  // ──────────────────────────────────────────
  // 3. 卡片、頁面的線段圖標與展開收合「>」
  // ──────────────────────────────────────────
  it('TC-OUTLINE-02: 卡片與頁面前方具有線段 SVG icon，且具有資訊架構時提供「>」展開按鈕', async () => {
    const onJumpToBlock = vi.fn();
    const onSelectDoc = vi.fn();

    const doc = createMockDocument({
      title: '風險管理架構',
      blocks: [
        createMockBlock({
          id: 'blk-page-1',
          type: 'page',
          content: '輪詢 tron.usdt 合約',
          meta: { subDocId: 'doc-sub-001', cardTitle: '輪詢 tron.usdt 合約' },
        }),
        createMockBlock({
          id: 'blk-card-1',
          type: 'card',
          content: '標籤管理模組',
          meta: { subDocId: 'doc-sub-002', cardTitle: '標籤管理模組' },
        }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(OutlineSidebar, {
        document: doc,
        onJumpToBlock,
        onSelectDoc,
      })
    );
    unmountFn = unmount;

    // 驗證卡片與頁面區塊渲染
    const cardPageItems = container.querySelectorAll('.nraft-outline-item--card-page');
    expect(cardPageItems.length).toBe(2);

    // 驗證包含線段式 SVG icon，且無表情符號
    const svgIcons = container.querySelectorAll('.nraft-outline-type-icon');
    expect(svgIcons.length).toBeGreaterThanOrEqual(2);
    expect(container.textContent).not.toContain('📄');
    expect(container.textContent).not.toContain('🪪');

    // 驗證有資訊架構時提供「>」線段展開按鈕
    const chevronBtns = container.querySelectorAll('.nraft-outline-chevron-btn');
    expect(chevronBtns.length).toBe(2);

    // 驗證預設默認不展開 (子結構未呈現)
    expect(container.querySelector('.nraft-outline-children-list')).toBeNull();

    // 點擊卡片本體在當前視窗跳轉進入
    const firstItem = cardPageItems[0] as HTMLElement;
    firstItem.click();
    await waitNextTick();
    expect(onSelectDoc).toHaveBeenCalledWith('doc-sub-001');

    // 點擊「>」按鈕切換展開
    const firstChevron = chevronBtns[0] as HTMLButtonElement;
    firstChevron.click();
    await waitNextTick();

    // 展開後箭頭會加上旋轉
    const chevronSvg = firstChevron.querySelector('svg');
    expect(chevronSvg?.getAttribute('style')).toContain('rotate(90deg)');
  });

  // ──────────────────────────────────────────
  // 4. 防禦性驗證：document 為 null 時 OutlineSidebar 不崩潰
  // ──────────────────────────────────────────
  it('TC-OUTLINE-03: document 為 null 或載入中時，OutlineSidebar 安全防禦不拋出例外', async () => {
    const { container, unmount } = mountComponent(
      h(OutlineSidebar, {
        document: null as any,
        onJumpToBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.textContent).toContain('正在載入目錄');
  });

  // ──────────────────────────────────────────
  // 5. HTML 標籤過濾驗證：大綱標題自動清洗 HTML tags
  // ──────────────────────────────────────────
  it('TC-OUTLINE-04: 標題內容包含 HTML tags (如 <b> 或 &nbsp;) 時乾淨過濾', async () => {
    const doc = createMockDocument({
      title: '<b>格式化標題文檔</b>',
      blocks: [
        createMockBlock({
          id: 'blk-html-h1',
          type: 'heading',
          content: '<span style="color:red">1. 核心指標&nbsp;Overview</span>',
          meta: { level: 1 },
        }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(OutlineSidebar, {
        document: doc,
        onJumpToBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    // 驗證標題不包含 HTML 標籤
    const docTitleText = container.querySelector('.nraft-outline-item--doc-title')?.textContent;
    expect(docTitleText).toBe('格式化標題文檔');
    expect(docTitleText).not.toContain('<b>');

    const h1Text = container.querySelector('.nraft-outline-item--h1')?.textContent;
    expect(h1Text).toContain('1. 核心指標 Overview');
    expect(h1Text).not.toContain('<span');
    expect(h1Text).not.toContain('&nbsp;');
  });

  // ──────────────────────────────────────────
  // 6. 點擊文件名稱平滑滾動到頂部
  // ──────────────────────────────────────────
  it('TC-OUTLINE-05: 點擊加粗文件名稱時，平滑滾動 .nraft-editor-scroll 至頂部', async () => {
    const doc = createMockDocument({
      title: '長篇產品設計指南',
      blocks: [createMockBlock({ type: 'heading', content: '第一章', meta: { level: 1 } })],
    });

    const scrollMock = vi.fn();
    const fakeScrollContainer = document.createElement('div');
    fakeScrollContainer.className = 'nraft-editor-scroll';
    fakeScrollContainer.scrollTo = scrollMock;
    document.body.appendChild(fakeScrollContainer);

    try {
      const { container, unmount } = mountComponent(
        h(OutlineSidebar, {
          document: doc,
          onJumpToBlock: vi.fn(),
        })
      );
      unmountFn = unmount;

      const titleItem = container.querySelector('.nraft-outline-item--doc-title') as HTMLElement;
      expect(titleItem).not.toBeNull();
      titleItem.click();
      await waitNextTick();

      expect(scrollMock).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    } finally {
      document.body.removeChild(fakeScrollContainer);
    }
  });

  // ──────────────────────────────────────────
  // 7. 多層巢狀卡片與頁面展開
  // ──────────────────────────────────────────
  it('TC-OUTLINE-06: 支援多層巢狀子卡片/頁面，子卡片亦有資訊架構時提供展開與縮排', async () => {
    const subDocId = 'sub-child-doc-999';
    // 預先在 LocalDocStore 快取子頁面
    await LocalDocStore.putDoc(
      createMockDocument({
        id: subDocId,
        title: '深入子頁面',
        blocks: [
          createMockBlock({
            id: 'nested-h1',
            type: 'heading',
            content: '子頁面大標題',
            meta: { level: 1 },
          }),
        ],
      })
    );

    const doc = createMockDocument({
      title: '父級專案文檔',
      blocks: [
        createMockBlock({
          id: 'blk-parent-card',
          type: 'card',
          content: '子卡片區塊',
          meta: { subDocId, cardTitle: '子卡片區塊' },
        }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(OutlineSidebar, {
        document: doc,
        onJumpToBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    const chevronBtn = container.querySelector('.nraft-outline-chevron-btn') as HTMLButtonElement;
    expect(chevronBtn).not.toBeNull();

    // 展開第一層卡片
    chevronBtn.click();
    await waitNextTick();

    // 驗證子頁面的大標題在展開後正確呈現，且帶有子層縮排
    const subH1 = container.querySelector('.nraft-outline-item--h1');
    expect(subH1).not.toBeNull();
    expect(subH1?.textContent).toContain('子頁面大標題');
  });

  // ──────────────────────────────────────────
  // 8. 分享閱讀模式下的側邊欄預設開啟與 Header 側邊欄切換
  // ──────────────────────────────────────────
  it('TC-SHARED-01: 分享網址閱讀模式下，提供預設開啟的側邊欄與 Header 側邊欄開關按鈕', async () => {
    isSharedDocView.value = true;
    sidebarCollapsed.value = false;
    token.value = ''; // 模擬未登入訪客

    const doc = createMockDocument({
      title: '公開協作評估手冊',
      blocks: [createMockBlock({ type: 'heading', content: '引言', meta: { level: 1 } })],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
      })
    );
    unmountFn = unmount;

    // 驗證渲染了專屬分享導覽列 .nui-shared-global-header
    const sharedHeader = container.querySelector('.nui-shared-global-header');
    expect(sharedHeader).not.toBeNull();

    // 依使用者最新要求：Header 左側常駐固定側邊欄開關按鈕，右側無假按鈕
    expect(sidebarCollapsed.value).toBe(false);
    const fixedToggleBtn = sharedHeader!.querySelector('.nui-sidebar-toggle-btn--floating') as HTMLButtonElement;
    expect(fixedToggleBtn).not.toBeNull();
    expect(sharedHeader!.querySelector('.nui-right-panel-toggle-btn')).toBeNull();

    // 驗證未登入時呈現「登入」按鈕與「分享」按鈕
    expect(sharedHeader!.querySelector('.nui-shared-login-btn')).not.toBeNull();
    expect(sharedHeader!.querySelector('.nui-shared-share-pill')).not.toBeNull();

    // 點擊固定按鈕，切換側邊欄收起 (sidebarCollapsed = true)
    fixedToggleBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(sidebarCollapsed.value).toBe(true);

    // 再次點擊固定按鈕，側邊欄恢復展開 (sidebarCollapsed = false)
    fixedToggleBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(sidebarCollapsed.value).toBe(false);
  });

  // ──────────────────────────────────────────
  // 9. TabBar: 左上角 Logo 按鈕、麵包屑文件標題與圖示清理
  // ──────────────────────────────────────────
  it('TC-TABBAR-01: 左上角常駐 Logo，點擊跳轉到主界面（所有文件首頁）', async () => {
    activeView.value = 'editor';
    activeFolderId.value = 'folder-123';
    openTabs.value = [
      { id: 'tab-all', title: '所有文件', type: 'all', closable: false },
      { id: 'tab-doc', title: '後台導入AI', type: 'doc', closable: true },
    ];
    activeTabId.value = 'tab-doc';

    const { container, unmount } = mountComponent(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      })
    );
    unmountFn = unmount;

    // 驗證左上角有 Logo 按鈕與官方品牌 Logo (/logo.png)
    const logoBtn = container.querySelector('.nraft-tabbar__logo-btn') as HTMLButtonElement;
    expect(logoBtn).not.toBeNull();
    const brandIcon = logoBtn.querySelector('img.nraft-tabbar__logo-img') as HTMLImageElement;
    expect(brandIcon).not.toBeNull();
    expect(brandIcon.src).toContain('/logo.png');

    // 點擊 Logo 按鈕
    logoBtn.click();
    await waitNextTick();

    // 驗證跳轉到主界面 explorer 與 all 視圖
    expect(activeView.value).toBe('explorer');
    expect(activeFolderId.value).toBe('all');
    expect(activeTabId.value).toBe('tab-all');
  });

  it('TC-TABBAR-02: 麵包屑導航徹底移除房屋 icon，且徹底移除「+」按鈕', async () => {
    activeView.value = 'editor';
    currentDoc.value = createMockDocument({ title: '後台導入AI' });
    openTabs.value = [
      { id: 'tab-doc', title: '後台導入AI', type: 'doc', closable: true },
    ];
    activeTabId.value = 'tab-doc';

    const { container, unmount } = mountComponent(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      })
    );
    unmountFn = unmount;

    // 驗證無房屋 icon
    expect(container.querySelector('.nraft-tabbar__home-btn')).toBeNull();

    // 驗證麵包屑中無「+」新增按鈕
    const breadcrumbNav = container.querySelector('.nraft-breadcrumb-nav');
    expect(breadcrumbNav).not.toBeNull();
    expect(breadcrumbNav!.querySelector('.nraft-tabbar__add-btn')).toBeNull();
  });

  it('TC-TABBAR-03: 麵包屑導航中，當前文件名稱正常渲染並加粗', async () => {
    activeView.value = 'editor';
    currentDoc.value = createMockDocument({ title: '後台導入AI' });
    openTabs.value = [
      { id: 'tab-doc', title: '後台導入AI', type: 'doc', closable: true },
    ];
    activeTabId.value = 'tab-doc';

    const { container, unmount } = mountComponent(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      })
    );
    unmountFn = unmount;

    // 驗證當前文件名稱渲染為「後台導入AI」
    const currentItem = container.querySelector('.nraft-breadcrumb-item--current');
    expect(currentItem).not.toBeNull();
    expect(currentItem!.textContent).toContain('後台導入AI');
  });

  // ──────────────────────────────────────────
  // 7. 編輯器刪除內容與左側文件架構導覽 (OutlineSidebar) 0ms 即時同步
  // ──────────────────────────────────────────
  it('TC-OUTLINE-SYNC-01: 在編輯器將標題文字清空或刪除區塊時，左側文件架構導覽無須等待 500ms 存檔即刻同步移除', async () => {
    const doc = createMockDocument({
      id: 'doc-sync-01',
      title: '自然語言查詢',
      blocks: [
        createMockBlock({ id: 'h-keep', type: 'heading', content: '1. 功能目標', meta: { level: 2 } }),
        createMockBlock({ id: 'h-del', type: 'heading', content: '自然語言查詢功能 — 核心要點與關鍵結論', meta: { level: 1 } }),
      ],
    });
    currentDoc.value = doc;

    const LiveShell = () =>
      h('div', null, [
        h(OutlineSidebar, {
          document: currentDoc.value!,
          onJumpToBlock: vi.fn(),
        }),
        h(BlockEditor, {
          document: currentDoc.value!,
          allDocs: [],
          backlinks: [],
          onSave: vi.fn(),
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn(),
        }),
      ]);

    const { container, unmount } = mountComponent(h(LiveShell, null));
    unmountFn = unmount;
    await waitNextTick(40);

    expect(container.querySelector('[data-outline-id="h-keep"]')?.textContent).toContain('1. 功能目標');
    expect(container.querySelector('[data-outline-id="h-del"]')?.textContent).toContain('自然語言查詢功能 — 核心要點與關鍵結論');

    // 在第二個標題區塊將文字刪空並觸發 input 事件（不等待 500ms debounce）
    const rows = container.querySelectorAll('.nraft-block-row');
    const secondEditable = rows[1]?.querySelector('[contenteditable="true"]') as HTMLElement;
    expect(secondEditable).not.toBeNull();
    secondEditable.innerText = '';
    secondEditable.textContent = '';
    secondEditable.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    // 左側目錄應立即移除已被清空的標題，不殘留空「大標題」也不殘留舊文字
    expect(container.querySelector('[data-outline-id="h-del"]')).toBeNull();
    expect(container.querySelector('[data-outline-id="h-keep"]')?.textContent).toContain('1. 功能目標');
  });

  it('TC-OUTLINE-SYNC-02: 焦點曾停在表格儲存格 input 時，Shift+Click 跨區塊多選並按 Backspace 能刪除所有選中區塊並同步移除左側目錄', async () => {
    const doc = createMockDocument({
      id: 'doc-sync-02',
      title: '自然語言查詢',
      blocks: [
        createMockBlock({ id: 'h-1', type: 'heading', content: '本次修改摘要', meta: { level: 2 } }),
        createMockBlock({
          id: 'tbl-1',
          type: 'table',
          content: '',
          meta: { rows: [['欄位', '說明'], ['A', 'B']] },
        }),
        createMockBlock({ id: 'h-2', type: 'heading', content: '自然語言查詢功能 — 核心要點與關鍵結論', meta: { level: 1 } }),
        createMockBlock({ id: 'h-3', type: 'heading', content: '一、文件定位與核心結論', meta: { level: 2 } }),
      ],
    });
    currentDoc.value = doc;

    const LiveShell = () =>
      h('div', null, [
        h(OutlineSidebar, {
          document: currentDoc.value!,
          onJumpToBlock: vi.fn(),
        }),
        h(BlockEditor, {
          document: currentDoc.value!,
          allDocs: [],
          backlinks: [],
          onSave: vi.fn(),
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn(),
        }),
      ]);

    const { container, unmount } = mountComponent(h(LiveShell, null));
    unmountFn = unmount;
    await waitNextTick(40);

    const rows = Array.from(container.querySelectorAll('.nraft-block-row')) as HTMLElement[];
    expect(rows.length).toBe(4);

    // 1. 先點擊並聚焦於第 2 個區塊（index 1 表格）內的 <input> 或點擊 index 2，再 Shift+Click index 3
    const tableInput = rows[1].querySelector('input, textarea') as HTMLElement | null;
    if (tableInput) {
      tableInput.focus();
    }
    rows[2].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    rows[2].dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
    await waitNextTick();

    // 模擬焦點殘留在表格 input 上時執行 Shift+Click 跨區塊選取 index 2 ~ 3
    if (tableInput) {
      tableInput.focus();
    }
    rows[3].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, shiftKey: true, button: 0 }));
    await waitNextTick();

    // 按下 Backspace 一鍵刪除選中的 index 2 與 index 3
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
    await waitNextTick();

    expect(currentDoc.value?.blocks.map((b) => b.id)).toEqual(['h-1', 'tbl-1']);
    // 驗證 index 2 (h-2) 與 index 3 (h-3) 已從編輯器與左側目錄同步刪除
    expect(container.querySelector('[data-outline-id="h-2"]')).toBeNull();
    expect(container.querySelector('[data-outline-id="h-3"]')).toBeNull();
    expect(container.querySelector('[data-outline-id="h-1"]')).not.toBeNull();
  });
});
