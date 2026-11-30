import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { PageBlockItem } from '../../src/components/Editor/PageBlockItem';
import { CardBlockItem } from '../../src/components/Editor/CardBlockItem';
import { BlockContextMenu } from '../../src/components/Editor/BlockContextMenu';
import { CardStyleModal } from '../../src/components/Editor/CardStyleModal';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { FileExplorer } from '../../src/components/Explorer/FileExplorer';
import { createMockBlock, mountComponent } from '../test_helpers';

describe('頁面/卡片元件 Hover 把手與 9 項右鍵選單功能測試套件', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  // ──────────────────────────────────────────
  // 1. PageBlockItem 渲染與互動測試
  // ──────────────────────────────────────────
  it('TC-PC-01: PageBlockItem 正常渲染文件樣式且不含預設 Emoji，支援點擊鑽入與右鍵', () => {
    const onDrillDown = vi.fn();
    const onContextMenu = vi.fn();
    const block = createMockBlock({
      type: 'page',
      content: '核心產品規格',
      meta: {
        subDocId: 'doc-sub-123',
        cardTitle: '核心產品規格',
        cardExcerpt: '包含詳細架構說明',
      },
    });

    const { container, unmount } = mountComponent(
      h(PageBlockItem, {
        block,
        index: 0,
        readOnly: false,
        onDrillDown,
        onContextMenu,
      })
    );
    unmountFn = unmount;

    const pageItem = container.querySelector('.nui-page-row-item');
    expect(pageItem).not.toBeNull();
    expect(container.textContent).toContain('核心產品規格');
    expect(container.textContent).toContain('包含詳細架構說明');

    // 驗證無裝飾 Emoji
    expect(container.innerHTML).not.toContain('📄');
    expect(container.innerHTML).not.toContain('🪪');

    // 點擊觸發 drilldown
    (pageItem as HTMLElement).click();
    expect(onDrillDown).toHaveBeenCalledWith('doc-sub-123', '核心產品規格');

    // 右鍵觸發 onContextMenu
    const event = new MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 200 });
    pageItem?.dispatchEvent(event);
    expect(onContextMenu).toHaveBeenCalled();
  });

  // ──────────────────────────────────────────
  // 2. CardBlockItem 渲染與互動測試
  // ──────────────────────────────────────────
  it('TC-PC-02: CardBlockItem 正常渲染 6 款版型樣式且不含預設 Emoji，支援點擊鑽入與右鍵', () => {
    const onDrillDown = vi.fn();
    const onContextMenu = vi.fn();
    const block = createMockBlock({
      type: 'card',
      content: '營運風險手冊',
      meta: {
        subDocId: 'doc-sub-456',
        cardTitle: '營運風險手冊',
        cardExcerpt: '點擊深入檢視',
        cardLayout: 'top-cover',
        cardBg: 'linear-gradient(135deg, #2563eb, #1e40af)',
      },
    });

    const { container, unmount } = mountComponent(
      h(CardBlockItem, {
        block,
        index: 1,
        readOnly: false,
        onDrillDown,
        onContextMenu,
      })
    );
    unmountFn = unmount;

    const cardItem = container.querySelector('.nui-rich-card');
    expect(cardItem).not.toBeNull();
    expect(container.textContent).toContain('營運風險手冊');
    expect(container.textContent).toContain('點擊深入檢視');

    // 驗證無預設 Emoji
    expect(container.innerHTML).not.toContain('🪪');

    // 點擊觸發 drilldown
    (cardItem as HTMLElement).click();
    expect(onDrillDown).toHaveBeenCalledWith('doc-sub-456', '營運風險手冊');

    // 右鍵觸發 onContextMenu
    const event = new MouseEvent('contextmenu', { bubbles: true, clientX: 120, clientY: 240 });
    cardItem?.dispatchEvent(event);
    expect(onContextMenu).toHaveBeenCalled();
  });

  // ──────────────────────────────────────────
  // 3. BlockItem 為 page / card 時呈現 hover 把手
  // ──────────────────────────────────────────
  it('TC-PC-03: BlockItem 在 page 或 card 區塊上提供 6 圓點線段把手按鈕', () => {
    const onOpenContextMenu = vi.fn();
    const block = createMockBlock({
      type: 'card',
      content: '待辦卡片',
      meta: { subDocId: 'doc-sub-789', cardTitle: '待辦卡片' },
    });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 0,
        isSelected: false,
        isFocused: false,
        readOnly: false,
        activeSearchQuery: '',
        onUpdate: vi.fn(),
        onSplit: vi.fn(),
        onMergeWithPrevious: vi.fn(),
        onSelect: vi.fn(),
        onKeyDownNav: vi.fn(),
        onOpenContextMenu,
      })
    );
    unmountFn = unmount;

    const handleBtn = container.querySelector('.nui-block-handle-btn');
    expect(handleBtn).not.toBeNull();

    // 點擊把手按鈕應開啟 BlockContextMenu
    (handleBtn as HTMLElement).click();
    expect(onOpenContextMenu).toHaveBeenCalled();
  });

  // ──────────────────────────────────────────
  // 4. BlockContextMenu 9 項選單完整性與觸發回呼
  // ──────────────────────────────────────────
  it('TC-PC-04: BlockContextMenu 包含完整的 9 項功能項目，點擊能正確觸發對應行為', () => {
    const onOpenCardStyle = vi.fn();
    const onConvertType = vi.fn();
    const onAddComment = vi.fn();
    const onAddReaction = vi.fn();
    const onSetReminder = vi.fn();
    const onInsertAbove = vi.fn();
    const onInsertBelow = vi.fn();
    const onCopyLink = vi.fn();
    const onDelete = vi.fn();
    const onClose = vi.fn();

    const block = createMockBlock({
      type: 'card',
      content: '測試區塊選單',
      meta: { cardTitle: '測試區塊選單' },
    });

    const { container, unmount } = mountComponent(
      h(BlockContextMenu, {
        x: 300,
        y: 400,
        block,
        index: 2,
        onClose,
        onOpenCardStyle,
        onConvertType,
        onAddComment,
        onAddReaction,
        onSetReminder,
        onInsertAbove,
        onInsertBelow,
        onCopyLink,
        onDelete,
      })
    );
    unmountFn = unmount;

    const menu = container.querySelector('.nui-block-context-menu');
    expect(menu).not.toBeNull();

    // 驗證 9 項文字均出現在選單中
    expect(container.textContent).toContain('卡片樣式');
    expect(container.textContent).toContain('轉換為頁面');
    expect(container.textContent).toContain('新增評論');
    expect(container.textContent).toContain('表情回應');
    expect(container.textContent).toContain('提醒我...');
    expect(container.textContent).toContain('在上方插入區塊');
    expect(container.textContent).toContain('在下方插入區塊');
    expect(container.textContent).toContain('複製區塊連結');
    expect(container.textContent).toContain('刪除');

    // 點擊「卡片樣式」
    const styleItem = Array.from(container.querySelectorAll('.nui-block-context-menu__item')).find(
      (el) => el.textContent?.includes('卡片樣式')
    );
    (styleItem as HTMLElement)?.click();
    expect(onOpenCardStyle).toHaveBeenCalledWith(block, 2);

    // 點擊「轉換為頁面」
    const toggleItem = Array.from(container.querySelectorAll('.nui-block-context-menu__item')).find(
      (el) => el.textContent?.includes('轉換為頁面')
    );
    (toggleItem as HTMLElement)?.click();
    expect(onConvertType).toHaveBeenCalledWith(2, 'page');

    // 點擊「在上方插入區塊」
    const insertAboveItem = Array.from(container.querySelectorAll('.nui-block-context-menu__item')).find(
      (el) => el.textContent?.includes('在上方插入區塊')
    );
    (insertAboveItem as HTMLElement)?.click();
    expect(onInsertAbove).toHaveBeenCalledWith(2);

    // 點擊「在下方插入區塊」
    const insertBelowItem = Array.from(container.querySelectorAll('.nui-block-context-menu__item')).find(
      (el) => el.textContent?.includes('在下方插入區塊')
    );
    (insertBelowItem as HTMLElement)?.click();
    expect(onInsertBelow).toHaveBeenCalledWith(2);

    // 點擊「複製區塊連結」
    const copyLinkItem = Array.from(container.querySelectorAll('.nui-block-context-menu__item')).find(
      (el) => el.textContent?.includes('複製區塊連結')
    );
    (copyLinkItem as HTMLElement)?.click();
    expect(onCopyLink).toHaveBeenCalledWith(block);

    // 點擊「刪除」
    const deleteItem = Array.from(container.querySelectorAll('.nui-block-context-menu__item')).find(
      (el) => el.textContent?.includes('刪除')
    );
    (deleteItem as HTMLElement)?.click();
    expect(onDelete).toHaveBeenCalledWith(2);
  });

  // ──────────────────────────────────────────
  // 5. CardStyleModal 支援 6 款版型與套用樣式
  // ──────────────────────────────────────────
  it('TC-PC-05: CardStyleModal 正確包含 6 大版型且能套用樣式變更', () => {
    const onApply = vi.fn();
    const onClose = vi.fn();
    const block = createMockBlock({
      type: 'card',
      content: '樣式測試卡片',
      meta: {
        cardTitle: '樣式測試卡片',
        cardExcerpt: '副標題說明',
        cardLayout: 'top-cover',
      },
    });

    const { container, unmount } = mountComponent(
      h(CardStyleModal, {
        block,
        onClose,
        onApply,
      })
    );
    unmountFn = unmount;

    const modal = container.querySelector('.nui-card-style-modal');
    expect(modal).not.toBeNull();

    // 驗證 6 款版型標籤全部存在
    expect(container.textContent).toContain('頂部封面');
    expect(container.textContent).toContain('置中圖示');
    expect(container.textContent).toContain('左右對開');
    expect(container.textContent).toContain('全幅背景');
    expect(container.textContent).toContain('簡約純粹');
    expect(container.textContent).toContain('純文字');

    // 點擊「套用樣式」按鈕
    const applyBtn = container.querySelector('.nui-card-style-modal__apply-btn');
    expect(applyBtn).not.toBeNull();
    (applyBtn as HTMLElement).click();

    expect(onApply).toHaveBeenCalled();
    const appliedConfig = onApply.mock.calls[0][0];
    expect(appliedConfig.style).toBe('top-cover');
    expect(appliedConfig.backgroundValue).toContain('linear-gradient');
  });

  it('TC-PC-06: CardStyleModal 具備全螢幕浮動遮罩（nui-modal-backdrop / nraft-modal-overlay），以彈窗呈現而非側邊欄', () => {
    const onClose = vi.fn();
    const { container, unmount } = mountComponent(
      h(CardStyleModal, {
        initialTitle: '卡片彈窗驗證',
        onClose,
        onApply: vi.fn(),
      })
    );
    unmountFn = unmount;

    const backdrop = container.querySelector('.nui-modal-backdrop');
    expect(backdrop).not.toBeNull();
    expect(backdrop!.classList.contains('nraft-modal-overlay')).toBe(true);

    // 點擊背景遮罩觸發關閉
    (backdrop as HTMLElement).click();
    expect(onClose).toHaveBeenCalled();

    // 點擊彈窗主體阻止冒泡，不觸發關閉
    onClose.mockClear();
    const modalContent = container.querySelector('.nui-card-style-modal');
    expect(modalContent).not.toBeNull();
    (modalContent as HTMLElement).click();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('TC-PC-07: CardBlockItem 與 PageBlockItem 展示真實標題與真實首行內文，無 contentEditable 杜絕輸入法重複組字', () => {
    const onUpdateCard = vi.fn();
    const onUpdatePage = vi.fn();

    const cardBlock = createMockBlock({
      type: 'card',
      content: '實作文檔',
      meta: {
        cardTitle: '實作文檔',
        cardExcerpt: '真實第一行內文摘要',
        cardLayout: 'top-cover',
      },
    });

    const { container: cardContainer, unmount: unmountCard } = mountComponent(
      h(CardBlockItem, {
        block: cardBlock,
        index: 0,
        readOnly: false,
        onUpdate: onUpdateCard,
        onDrillDown: vi.fn(),
      })
    );

    const cardTitleEl = cardContainer.querySelector('.nui-rich-card__title') as HTMLDivElement;
    expect(cardTitleEl).not.toBeNull();
    expect(cardTitleEl.innerText.trim()).toBe('實作文檔');
    expect(cardTitleEl.getAttribute('contenteditable')).toBeNull();

    const cardExcerptEl = cardContainer.querySelector('.nui-rich-card__excerpt') as HTMLDivElement;
    expect(cardExcerptEl.innerText.trim()).toBe('真實第一行內文摘要');

    unmountCard();

    // 驗證 PageBlockItem 同樣機制
    const pageBlock = createMockBlock({
      type: 'page',
      content: '專案藍圖',
      meta: {
        cardTitle: '專案藍圖',
        cardExcerpt: '藍圖摘要第一行',
      },
    });

    const { container: pageContainer, unmount: unmountPage } = mountComponent(
      h(PageBlockItem, {
        block: pageBlock,
        index: 1,
        readOnly: false,
        onUpdate: onUpdatePage,
        onDrillDown: vi.fn(),
      })
    );

    const pageTitleEl = pageContainer.querySelector('.nui-page-row-item__title') as HTMLDivElement;
    expect(pageTitleEl).not.toBeNull();
    expect(pageTitleEl.innerText.trim()).toBe('專案藍圖');
    expect(pageTitleEl.getAttribute('contenteditable')).toBeNull();

    const pageExcerptEl = pageContainer.querySelector('.nui-page-row-item__excerpt') as HTMLDivElement;
    expect(pageExcerptEl.innerText.trim()).toBe('藍圖摘要第一行');

    unmountPage();
  });

  it('TC-PC-08: 點擊卡片跳轉，即時以真實子文檔最新標題鑽入', () => {
    const onUpdate = vi.fn();
    const onDrillDown = vi.fn();

    const cardBlock = createMockBlock({
      type: 'card',
      content: '實作文檔',
      meta: {
        subDocId: 'doc-sub-888',
        cardTitle: '實作文檔',
        cardLayout: 'top-cover',
      },
    });

    const { container, unmount } = mountComponent(
      h(CardBlockItem, {
        block: cardBlock,
        index: 0,
        readOnly: false,
        onUpdate,
        onDrillDown,
      })
    );

    const titleEl = container.querySelector('.nui-rich-card__title') as HTMLDivElement;
    expect(titleEl).not.toBeNull();
    expect(titleEl.innerText.trim()).toBe('實作文檔');

    // 點擊卡片鑽入
    const cardEl = container.querySelector('.nui-rich-card') as HTMLDivElement;
    cardEl.click();

    // 驗證以真實標題「實作文檔」鑽入
    expect(onDrillDown).toHaveBeenCalledWith('doc-sub-888', '實作文檔');

    unmount();
  });

  it('TC-PC-09: FileExplorer 正確過濾卡片與子頁面，不讓其出現在「所有文件」列表中', () => {
    const docMeta: Record<string, any> = {
      'doc-parent': {
        id: 'doc-parent',
        title: '後台導入AI',
        folderId: 'folder-root',
        createdAt: 1000,
        updatedAt: 2000,
      },
      'doc-sub-1': {
        id: 'doc-sub-1',
        title: '實作文檔',
        folderId: 'folder-root',
        isSubDoc: true,
        parentDocId: 'doc-parent',
        createdAt: 1000,
        updatedAt: 2000,
      },
      'doc-sub-2': {
        id: 'doc-sub-2',
        title: '架構細節子頁面',
        folderId: 'folder-root',
        parentDocId: 'doc-parent',
        createdAt: 1000,
        updatedAt: 2000,
      },
      'doc-task': {
        id: 'doc-task',
        title: '排程任務',
        folderId: 'folder-root',
        isTask: true,
        createdAt: 1000,
        updatedAt: 2000,
      },
    };

    const { container, unmount } = mountComponent(
      h(FileExplorer, {
        folders: [{ id: 'folder-root', name: '根目錄' }],
        docMeta,
        activeFolderIdVal: 'all',
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onSelectFolder: vi.fn(),
      })
    );

    // 驗證只有獨立頂層文件「後台導入AI」出現在「所有文件」視圖
    expect(container.textContent).toContain('後台導入AI');
    // 驗證卡片「實作文檔」與「架構細節子頁面」以及任務文檔被嚴格過濾，不出現
    expect(container.textContent).not.toContain('實作文檔');
    expect(container.textContent).not.toContain('架構細節子頁面');
    expect(container.textContent).not.toContain('排程任務');

    unmount();
  });
});
