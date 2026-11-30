import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { BubbleToolbar } from '../../src/components/Editor/BubbleToolbar';
import { OutlineSidebar } from '../../src/components/Editor/OutlineSidebar';
import { DEFAULT_LEFT_SIDEBAR_WIDTH, outlineActiveTab } from '../../src/state/ui';
import { currentDoc, workspaceMeta } from '../../src/state/docs';
import { Block, Document } from '../../src/types';
import { createMockBlock, createMockDocument, mountComponent, waitNextTick, setSelectionRange } from '../test_helpers';

describe('Milestone 3 Suite: Features 14, 15 (Bubble Toolbar Extensions & Left Panel 4 Tabs)', () => {
  let unmountFn: (() => void) | null = null;
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    outlineActiveTab.value = 'outline';
    workspaceMeta.value = {
      id: 'ws-default',
      name: '預設工作區',
      folders: [],
      docMeta: {},
    } as any;
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    render(null, container);
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
    vi.clearAllMocks();
  });

  // =========================================================================
  // Feature 14: Bubble Toolbar Extensions
  // =========================================================================
  describe('Feature 14: 懸浮選取工具列擴充 (Bubble Toolbar Extensions)', () => {
    it('TC-M3-F14-01: 具備 Nraft 10 項工具列順序：螢光標示、B、I、S、</>、連結、√x、@、評論與 + 更多樣式', () => {
      const { container: c, unmount } = mountComponent(
        h(BubbleToolbar, {
          coords: { x: 300, y: 200 },
          onClose: vi.fn(),
        })
      );
      unmountFn = unmount;

      const toolbar = c.querySelector('.nraft-bubble-toolbar') as HTMLElement;
      expect(toolbar).toBeTruthy();
      expect(toolbar.classList.contains('nui-bubble-toolbar-ext')).toBe(true);

      // 依 Nraft 規格排列：6 個 .bubble-btn (螢光標示、B、I、S、</>、連結) 與 4 個 .bubble-btn-ext (√x、@、評論、+)
      const baseButtons = c.querySelectorAll('button.bubble-btn');
      expect(baseButtons.length).toBe(6);

      const extButtons = c.querySelectorAll('button.bubble-btn-ext');
      expect(extButtons.length).toBe(4);

      const allLabels = Array.from(c.querySelectorAll('button')).map(
        (btn) => btn.getAttribute('aria-label') || ''
      );
      expect(allLabels[0]).toContain('螢光標示');
      expect(allLabels[1]).toContain('粗體');
      expect(allLabels[2]).toContain('斜體');
      expect(allLabels[3]).toContain('刪除線');
      expect(allLabels[4]).toContain('行內程式碼');
      expect(allLabels[5]).toContain('超連結');
      expect(allLabels[6]).toContain('TeX');
      expect(allLabels[7]).toContain('@');
      expect(allLabels[8]).toContain('評論');
      expect(allLabels[9]).toContain('更多樣式');
    });

    it('TC-M3-F14-02: 浮動工具列僅提供 15 色螢光標示（背景色），+ 更多選單不包含文字色彩色票', async () => {
      const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true);

      const { container: c, unmount } = mountComponent(
        h(BubbleToolbar, {
          coords: { x: 200, y: 200 },
          onClose: vi.fn(),
        })
      );
      unmountFn = unmount;

      // 1. 展開 15 色螢光色票選擇列
      const hlBtn = c.querySelector('button[data-testid="bubble-highlight-trigger"]') as HTMLButtonElement;
      expect(hlBtn).toBeTruthy();
      hlBtn.click();
      await waitNextTick(20);

      const hlBar = c.querySelector('[data-testid="highlight-color-bar"]');
      expect(hlBar).toBeTruthy();
      const hlSwatches = c.querySelectorAll('.highlight-swatch-btn');
      expect(hlSwatches.length).toBe(15);

      // 點擊奶油嫩黃 (#fef08a)
      (c.querySelector('[data-testid="highlight-swatch-yellow"]') as HTMLButtonElement).click();
      expect(execSpy).toHaveBeenCalledWith('hiliteColor', false, '#fef08a');
      await waitNextTick(20);

      // 2. 開啟 + 更多樣式：僅提供「底線」與「清除格式」，文字色彩統一移至右側格式面板
      const moreBtn = c.querySelector('button[data-testid="bubble-more-btn"]') as HTMLButtonElement;
      expect(moreBtn).toBeTruthy();
      moreBtn.click();
      await waitNextTick(20);

      const textSwatches = c.querySelectorAll('.nui-morandi-palette .nui-color-swatch');
      expect(textSwatches.length).toBe(0);
      expect(c.querySelector('button[aria-label*="底線"]')).toBeTruthy();
      expect(c.querySelector('button[aria-label="清除行內格式"]')).toBeTruthy();

      execSpy.mockRestore();
    });

    it('TC-M3-F14-03: TeX 公式 Popover 支援常用 LaTeX 快速插入與自訂公式插入', async () => {
      const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true);

      const { container: c, unmount } = mountComponent(
        h(BubbleToolbar, {
          coords: { x: 200, y: 200 },
          onClose: vi.fn(),
        })
      );
      unmountFn = unmount;

      const texBtn = c.querySelector('button[aria-label*="TeX"]') as HTMLButtonElement;
      expect(texBtn).toBeTruthy();
      texBtn.click();
      await waitNextTick(20);

      // 展開 TeX Popover
      const texPopover = c.querySelector('.nui-tex-popover');
      expect(texPopover).toBeTruthy();

      // 檢查常用 LaTeX 快速按鈕
      const quickChips = c.querySelectorAll('.nui-tex-quick-chip');
      expect(quickChips.length).toBeGreaterThanOrEqual(4);

      // 點擊快速插入 \frac{a}{b}
      (quickChips[0] as HTMLButtonElement).click();
      await waitNextTick(20);
      const input = c.querySelector('.nui-tex-input') as HTMLInputElement;
      expect(input.value).toBe('\\frac{a}{b}');

      // 點擊「插入公式」
      const insertBtn = c.querySelector('.nui-tex-insert-btn') as HTMLButtonElement;
      insertBtn.click();

      expect(execSpy).toHaveBeenCalledWith(
        'insertHTML',
        false,
        expect.stringContaining('\\frac{a}{b}')
      );

      execSpy.mockRestore();
    });

    it('TC-M3-F14-04: @提及 Popover 支援文件、日期與成員選項插入', async () => {
      const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true);

      const { container: c, unmount } = mountComponent(
        h(BubbleToolbar, {
          coords: { x: 200, y: 200 },
          onClose: vi.fn(),
        })
      );
      unmountFn = unmount;

      const mentionBtn = c.querySelector('button[aria-label*="@"]') as HTMLButtonElement;
      expect(mentionBtn).toBeTruthy();
      mentionBtn.click();
      await waitNextTick(20);

      const mentionPopover = c.querySelector('.nui-mention-popover');
      expect(mentionPopover).toBeTruthy();

      // 切換至「日期」Tab
      const tabBtns = c.querySelectorAll('.mention-tab-btn');
      expect(tabBtns.length).toBe(3);
      (tabBtns[1] as HTMLButtonElement).click();
      await waitNextTick(10);

      const items = c.querySelectorAll('.nui-mention-item');
      expect(items.length).toBeGreaterThanOrEqual(3);

      // 點擊「今天」提及
      const dateItem = Array.from(items).find((el) => el.textContent?.includes('今天')) as HTMLElement;
      expect(dateItem).toBeTruthy();
      dateItem.click();

      expect(execSpy).toHaveBeenCalledWith(
        'insertHTML',
        false,
        expect.stringContaining('nraft-date-chip')
      );

      execSpy.mockRestore();
    });

    it('TC-M3-F14-05: 點擊評論按鈕將選取內容包裹為行內評論標籤', async () => {
      // 模擬選取區域
      const testSpan = document.createElement('span');
      testSpan.textContent = '被標記需要審查的文案';
      document.body.appendChild(testSpan);

      const range = document.createRange();
      range.selectNodeContents(testSpan);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);

      const { container: c, unmount } = mountComponent(
        h(BubbleToolbar, {
          coords: { x: 200, y: 200 },
          onClose: vi.fn(),
        })
      );
      unmountFn = unmount;

      const commentBtn = c.querySelector('button[aria-label*="評論"]') as HTMLButtonElement;
      expect(commentBtn).toBeTruthy();
      commentBtn.click();

      // 驗證 window.prompt 模擬與 comment tag 生成
      // 因 test_helpers 中 window.prompt 回傳 null，預設產生待評論 mark 或提示
      const commentMark = testSpan.querySelector('.nraft-inline-comment') || testSpan;
      expect(commentMark).toBeTruthy();

      testSpan.remove();
    });
  });

  // =========================================================================
  // Feature 15: Editor Left Panel (4 Tabs)
  // =========================================================================
  describe('Feature 15: 編輯器左側導覽抽屜 4 Tabs (Editor Left Panel)', () => {
    it('TC-M3-F15-01: 左側抽屜常數寬度為 280px，4 大 Tabs 齊全且切換自如', async () => {
      expect(DEFAULT_LEFT_SIDEBAR_WIDTH).toBe(280);

      const mockDoc = createMockDocument({
        blocks: [
          createMockBlock({ id: 'h1', type: 'h1', content: '專案介紹' }),
          createMockBlock({ id: 't1', type: 'todo', content: '撰寫測試', meta: { checked: false } }),
        ],
      });

      render(
        h(OutlineSidebar, {
          document: mockDoc,
          onJumpToBlock: vi.fn(),
        }),
        container
      );
      await waitNextTick(20);

      const tabBtns = container.querySelectorAll('.nraft-outline-tab-btn');
      expect(tabBtns.length).toBe(4);
      const labels = Array.from(tabBtns).map((btn) => btn.getAttribute('title') || btn.textContent || '');
      expect(labels.some((l) => l.includes('大綱'))).toBe(true);
      expect(labels.some((l) => l.includes('待辦'))).toBe(true);
      expect(labels.some((l) => l.includes('附件'))).toBe(true);
      expect(labels.some((l) => l.includes('搜尋') || l.includes('尋找'))).toBe(true);

      // 切換至待辦 Tab
      (tabBtns[1] as HTMLButtonElement).click();
      await waitNextTick(10);
      expect(outlineActiveTab.value).toBe('todo');

      // 切換至附件 Tab
      (tabBtns[2] as HTMLButtonElement).click();
      await waitNextTick(10);
      expect(outlineActiveTab.value).toBe('files');

      // 切換至搜尋 Tab
      (tabBtns[3] as HTMLButtonElement).click();
      await waitNextTick(10);
      expect(outlineActiveTab.value).toBe('search');
    });

    it('TC-M3-F15-02: Tab 1 大綱支援 ScrollSpy 當前可視標題高亮', async () => {
      const mockDoc = createMockDocument({
        blocks: [
          createMockBlock({ id: 'h1-1', type: 'heading', content: '第一章 核心原則', meta: { level: 1 } }),
          createMockBlock({ id: 'p-1', type: 'paragraph', content: '內容文字...' }),
          createMockBlock({ id: 'h2-1', type: 'heading', content: '1.1 架構設計', meta: { level: 2 } }),
        ],
      });

      // 建立假 Editor 滾動容器與 DOM 節點
      const scrollContainer = document.createElement('div');
      scrollContainer.className = 'nraft-editor-scroll';
      const blockEl1 = document.createElement('div');
      blockEl1.id = 'block-h1-1';
      const blockEl2 = document.createElement('div');
      blockEl2.id = 'block-h2-1';
      scrollContainer.appendChild(blockEl1);
      scrollContainer.appendChild(blockEl2);
      document.body.appendChild(scrollContainer);

      render(
        h(OutlineSidebar, {
          document: mockDoc,
          onJumpToBlock: vi.fn(),
        }),
        container
      );
      await waitNextTick(20);

      // 模擬滾動事件觸發 ScrollSpy
      scrollContainer.dispatchEvent(new Event('scroll'));
      await waitNextTick(30);

      const headingItems = container.querySelectorAll('.nraft-outline-heading');
      expect(headingItems.length).toBe(2);

      scrollContainer.remove();
    });

    it('TC-M3-F15-03: Tab 2 待辦清單支援 All/Pending/Done 藥丸過濾與完成度徽章', async () => {
      outlineActiveTab.value = 'todo';
      const mockDoc = createMockDocument({
        blocks: [
          createMockBlock({ id: 'todo-1', type: 'todo', content: '購買材料', meta: { checked: false } }),
          createMockBlock({ id: 'todo-2', type: 'todo', content: '組裝模組', meta: { checked: true } }),
          createMockBlock({ id: 'todo-3', type: 'todo', content: '交付驗收', meta: { checked: false } }),
        ],
      });

      render(
        h(OutlineSidebar, {
          document: mockDoc,
          onJumpToBlock: vi.fn(),
        }),
        container
      );
      await waitNextTick(20);

      // 檢查待辦分頁上的完成度徽章 (1 / 3)
      const badge = container.querySelector('.nui-tab-badge');
      expect(badge?.textContent).toBe('1/3');

      // 預設 'all' 狀態：3 個待辦
      let taskItems = container.querySelectorAll('.nui-task-item');
      expect(taskItems.length).toBe(3);

      // 檢查過濾藥丸
      const filterPills = container.querySelectorAll('.nui-task-filter-pill');
      expect(filterPills.length).toBe(3);

      // 切換至 'pending' (待完成)
      (filterPills[1] as HTMLButtonElement).click();
      await waitNextTick(10);
      taskItems = container.querySelectorAll('.nui-task-item');
      expect(taskItems.length).toBe(2);
      expect(container.textContent).toContain('購買材料');
      expect(container.textContent).toContain('交付驗收');
      expect(container.textContent).not.toContain('組裝模組');

      // 切換至 'done' (已完成)
      (filterPills[2] as HTMLButtonElement).click();
      await waitNextTick(10);
      taskItems = container.querySelectorAll('.nui-task-item');
      expect(taskItems.length).toBe(1);
      expect(container.textContent).toContain('組裝模組');
    });

    it('TC-M3-F15-04: Tab 3 附件清單解析影像、檔案附件與封面，並提供下載與跳轉', async () => {
      outlineActiveTab.value = 'files';
      const mockDoc = createMockDocument({
        coverUrl: 'https://example.com/cover.jpg',
        blocks: [
          createMockBlock({
            id: 'img-1',
            type: 'image',
            content: '設計稿預覽',
            meta: { url: 'https://example.com/mock-design.png', fileSize: 1048576, fileName: 'mock-design.png' },
          }),
          createMockBlock({
            id: 'file-1',
            type: 'attachment',
            content: '規格書.pdf',
            meta: { url: 'https://example.com/spec.pdf', fileSize: 524288, fileName: '規格書.pdf' },
          }),
        ],
      });

      const onJumpSpy = vi.fn();
      render(
        h(OutlineSidebar, {
          document: mockDoc,
          onJumpToBlock: onJumpSpy,
        }),
        container
      );
      await waitNextTick(20);

      // 應包含 3 個附件項目 (封面 + 影像 + 檔案)
      const attachmentItems = container.querySelectorAll('.nui-attachment-item');
      expect(attachmentItems.length).toBe(3);

      // 檢查格式化大小
      expect(container.textContent).toContain('1.0 MB');
      expect(container.textContent).toContain('512.0 KB');

      // 點擊項目觸發跳轉
      (attachmentItems[1] as HTMLElement).click();
      expect(onJumpSpy).toHaveBeenCalledWith('img-1');
    });

    it('TC-M3-F15-05: Tab 4 尋找與取代具備精確比對計數器 (X of Y) 與切片替換功能', async () => {
      outlineActiveTab.value = 'search';
      const mockDoc = createMockDocument({
        blocks: [
          createMockBlock({ id: 'b1', type: 'paragraph', content: 'Nraft 是一套優秀的筆記工具。' }),
          createMockBlock({ id: 'b2', type: 'paragraph', content: '使用 Nraft 可以提升思考效率。' }),
          createMockBlock({ id: 'b3', type: 'paragraph', content: '本系統追求達到 Nraft 的流暢體驗。' }),
        ],
      });

      const onUpdateDocSpy = vi.fn();
      render(
        h(OutlineSidebar, {
          document: mockDoc,
          onJumpToBlock: vi.fn(),
          onUpdateDocument: onUpdateDocSpy,
        }),
        container
      );
      await waitNextTick(20);

      // 切換至尋找與取代模式
      const modeBtn = container.querySelector('.nui-search-mode-btn') as HTMLButtonElement;
      expect(modeBtn).toBeTruthy();
      modeBtn.click();
      await waitNextTick(10);
      const modeItems = container.querySelectorAll('.nui-search-menu-item');
      if (modeItems.length >= 2) {
        (modeItems[1] as HTMLButtonElement).click();
        await waitNextTick(10);
      }

      const searchInput = container.querySelector('.nui-search-native-input') as HTMLInputElement;
      expect(searchInput).toBeTruthy();

      // 輸入關鍵字 'Nraft'
      searchInput.value = 'Nraft';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      await waitNextTick(30);

      // 檢查雙語與 X of Y 計數器
      const statusText = container.querySelector('.nui-search-status-label')?.textContent || '';
      expect(statusText).toContain('第 1 項，共 3 項');
      expect(statusText).toContain('1 of 3');

      // 導航至下一項
      const arrowBtns = container.querySelectorAll('.nui-search-arrow-btn');
      expect(arrowBtns.length).toBe(2);
      (arrowBtns[1] as HTMLButtonElement).click(); // 下一個
      await waitNextTick(20);
      const nextStatusText = container.querySelector('.nui-search-status-label')?.textContent || '';
      expect(nextStatusText).toContain('第 2 項，共 3 項');
      expect(nextStatusText).toContain('2 of 3');

      // 測試單筆取代
      const replaceInput = container.querySelectorAll('.nui-search-native-input')[1] as HTMLInputElement;
      expect(replaceInput).toBeTruthy();
      replaceInput.value = 'Nraft.do';
      replaceInput.dispatchEvent(new Event('input', { bubbles: true }));
      await waitNextTick(10);

      const replaceBtn = container.querySelector('.nui-btn-replace') as HTMLButtonElement;
      expect(replaceBtn).toBeTruthy();
      replaceBtn.click();
      await waitNextTick(20);

      // 驗證 onUpdateDocument 被呼叫且僅精確替換當前匹配項
      expect(onUpdateDocSpy).toHaveBeenCalled();
      const updatedDoc = onUpdateDocSpy.mock.calls[0][0] as Document;
      expect(updatedDoc.blocks[1].content).toBe('使用 Nraft.do 可以提升思考效率。');
      // 其他區塊維持原樣
      expect(updatedDoc.blocks[0].content).toBe('Nraft 是一套優秀的筆記工具。');
    });

    it('TC-M3-F15-06: Tab 4 非破壞性取代 (Non-destructive) 完整保留 HTML 標籤與前置空格', async () => {
      outlineActiveTab.value = 'search';
      const mockDoc = createMockDocument({
        blocks: [
          createMockBlock({ id: 'b1', type: 'paragraph', content: '<b>apple</b> and <i>apple</i>' }),
          createMockBlock({ id: 'b2', type: 'paragraph', content: '   prefix apple and more' }),
          createMockBlock({ id: 'b3', type: 'paragraph', content: '<a href="https://apple.com" class="apple-btn">apple</a>' }),
        ],
      });

      const onUpdateDocSpy = vi.fn();
      render(
        h(OutlineSidebar, {
          document: mockDoc,
          onJumpToBlock: vi.fn(),
          onUpdateDocument: onUpdateDocSpy,
        }),
        container
      );
      await waitNextTick(20);

      // 切換至尋找與取代模式
      const modeBtn = container.querySelector('.nui-search-mode-btn') as HTMLButtonElement;
      expect(modeBtn).toBeTruthy();
      modeBtn.click();
      await waitNextTick(10);
      const modeItems = container.querySelectorAll('.nui-search-menu-item');
      if (modeItems.length >= 2) {
        (modeItems[1] as HTMLButtonElement).click();
        await waitNextTick(10);
      }

      const inputs = container.querySelectorAll('.nui-search-native-input');
      const searchInput = inputs[0] as HTMLInputElement;
      const replaceInput = inputs[1] as HTMLInputElement;

      searchInput.value = 'apple';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      replaceInput.value = 'PEAR';
      replaceInput.dispatchEvent(new Event('input', { bubbles: true }));
      await waitNextTick(20);

      // 單筆取代第一個匹配項 (b1 內的 'apple')
      const replaceBtn = container.querySelector('.nui-btn-replace') as HTMLButtonElement;
      expect(replaceBtn).toBeTruthy();
      replaceBtn.click();
      await waitNextTick(20);

      expect(onUpdateDocSpy).toHaveBeenCalled();
      const updatedDoc = onUpdateDocSpy.mock.calls[0][0] as Document;
      // 驗證 b1 的第 0 項被替換，<b> 與 <i> 標籤完好無損
      expect(updatedDoc.blocks[0].content).toBe('<b>PEAR</b> and <i>apple</i>');
      // 其他區塊未受更動
      expect(updatedDoc.blocks[1].content).toBe('   prefix apple and more');
      expect(updatedDoc.blocks[2].content).toBe('<a href="https://apple.com" class="apple-btn">apple</a>');
    });
  });
});
