import { h, render } from 'preact';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Document, Block } from '../../src/types';
import {
  renderInlineMarkdown,
  serializeDomToMarkdown,
  stripInlineMarkdown,
  hasInlineMarkdownSyntax,
} from '../../src/utils/inlineMarkdown';
import { parseMarkdownToBlocks } from '../../src/utils/markdownParser';
import { cleanCardTitle, getCardRealExcerpt } from '../../src/utils/cardDocHelper';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { InspectorPanel, deriveBlockFormatState } from '../../src/components/Editor/InspectorPanel';
import { FormatPanel } from '../../src/components/Editor/FormatPanel';
import { OutlineSidebar } from '../../src/components/Editor/OutlineSidebar';
import { CardBlockItem } from '../../src/components/Editor/CardBlockItem';
import { showFormatPanel, isSharedDocView, activeBlockIndex } from '../../src/state/ui';

function flushAsync(ms = 40): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function makeDoc(blocks: Block[], title = '技術與 AI 調用成本分析'): Document {
  return {
    id: 'doc-md-sync-test',
    workspaceId: 'ws-default',
    folderId: 'fld-default',
    title,
    blocks,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

describe('Markdown 全域貼上解析、富文本轉換防洩漏 與 檢查器標題選中互斥測試套件', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    isSharedDocView.value = false;
    showFormatPanel.value = true;
    activeBlockIndex.value = 0;
  });

  afterEach(() => {
    render(null, container);
    container.remove();
  });

  it('TC-MD-01: 行內 Markdown 渲染、XSS 防護、巢狀序列化與純文字語法剝離', () => {
    // 1. 使用者截圖同款案例：** AI 調用來源方案成本對比** 應轉換為 <strong>，絕不外露星號
    const html = renderInlineMarkdown('** AI 調用來源方案成本對比**');
    expect(html).toContain('<strong class="nraft-inline-bold"> AI 調用來源方案成本對比</strong>');
    expect(html).not.toContain('**');

    // 2. 安全超連結支援 https / mailto / # / 相對路徑，且嚴格攔截 javascript: XSS
    const safeLinks = renderInlineMarkdown(
      '[官網](https://nraft.do) [寄信](mailto:hi@nraft.do) [章節](#cost) [危](javascript:alert(1))'
    );
    expect(safeLinks).toContain('href="https://nraft.do"');
    expect(safeLinks).toContain('href="mailto:hi@nraft.do"');
    expect(safeLinks).toContain('href="#cost"');
    expect(safeLinks).not.toMatch(/<a[^>]+javascript:/i);

    // 3. 巢狀 DOM 雙向序列化無損還原
    const host = document.createElement('div');
    host.innerHTML = '<strong><em>重點</em> 與 <a href="https://nraft.do">文件</a></strong>';
    expect(serializeDomToMarkdown(host)).toBe('***重點* 與 [文件](https://nraft.do)**');

    // 4. stripInlineMarkdown 清理行內語法但保留合法章節序號
    expect(stripInlineMarkdown('** AI 調用來源方案成本對比**')).toBe('AI 調用來源方案成本對比');
    expect(stripInlineMarkdown('1. **核心指標** `API` [連結](https://nraft.do) ![架構圖](https://nraft.do/a.png)')).toBe(
      '1. 核心指標 API 連結 架構圖'
    );
    expect(stripInlineMarkdown('### **三級標題**')).toBe('三級標題');

    // 5. hasInlineMarkdownSyntax 精準區分 Markdown 語法與普通數學乘號
    expect(hasInlineMarkdownSyntax('**重點**')).toBe(true);
    expect(hasInlineMarkdownSyntax('[文字](https://nraft.do)')).toBe(true);
    expect(hasInlineMarkdownSyntax('執行 `npm test`')).toBe(true);
    expect(hasInlineMarkdownSyntax('2 * 3 * 4 = 24')).toBe(false);
  });

  it('TC-MD-02: parseMarkdownToBlocks 支援縮排子清單、子待辦與獨立圖片語法', () => {
    const md = [
      '### ** AI 調用來源方案成本對比**',
      '- 父項目',
      '  - 子項目 A',
      '    * 孫項目 B',
      '  1. 有序子項',
      '  - [x] 縮排已完成待辦',
      '![系統架構圖](https://example.com/arch.png)',
    ].join('\n');

    const blocks = parseMarkdownToBlocks(md);
    expect(blocks.map((b) => b.type)).toEqual([
      'heading',
      'list',
      'list',
      'list',
      'list',
      'todo',
      'image',
    ]);
    expect(blocks[0].meta?.level).toBe(3);
    expect(blocks[0].content).toBe('** AI 調用來源方案成本對比**');
    expect(blocks[1].meta?.indent).toBeUndefined();
    expect(blocks[2].meta?.indent).toBe(1);
    expect(blocks[3].meta?.indent).toBe(2);
    expect(blocks[4].meta?.ordered).toBe(true);
    expect(blocks[4].meta?.indent).toBe(1);
    expect(blocks[5].meta?.checked).toBe(true);
    expect(blocks[5].meta?.indent).toBe(1);
    expect(blocks[6].content).toBe('https://example.com/arch.png');
    expect(blocks[6].meta?.alt).toBe('系統架構圖');
  });

  it('TC-MD-03: BlockItem 針對 heading / toggle / callout / paragraph 全數轉換語法且 onBlur 自動渲染', async () => {
    const noop = () => {};
    const onUpdate = vi.fn();
    const onFocusSelect = vi.fn();

    for (const blockType of ['heading', 'toggle', 'callout', 'paragraph'] as const) {
      const blk: Block = {
        id: `blk-${blockType}`,
        type: blockType,
        content: '** AI 調用來源方案成本對比** 與 `v2`',
        meta: blockType === 'heading' ? { level: 3 } : undefined,
      };
      render(
        h(BlockItem, {
          block: blk,
          index: 2,
          onUpdate,
          onEnter: noop,
          onBackspace: noop,
          onKeyUp: noop,
          onDocLinkClick: noop,
          onDrillDown: noop,
          onFocusSelect,
        }),
        container
      );
      await flushAsync(20);

      const editable = container.querySelector('[contenteditable="true"]') as HTMLElement;
      expect(editable).not.toBeNull();
      // 不得保留原始 ** 或 ` 語法字元
      expect(editable.textContent).not.toContain('**');
      expect(editable.textContent).not.toContain('`');
      expect(editable.querySelector('strong.nraft-inline-bold')?.textContent).toContain('AI 調用來源方案成本對比');
      expect(editable.querySelector('code.nraft-inline-code')?.textContent).toBe('v2');

      // 驗證更新 block.content 後不會透過 innerText 退回原語法
      render(
        h(BlockItem, {
          block: { ...blk, content: '**更新後標題**' },
          index: 2,
          onUpdate,
          onEnter: noop,
          onBackspace: noop,
          onKeyUp: noop,
          onDocLinkClick: noop,
          onDrillDown: noop,
          onFocusSelect,
        }),
        container
      );
      await flushAsync(20);
      expect(editable.textContent).toBe('更新後標題');
      expect(editable.querySelector('strong.nraft-inline-bold')?.textContent).toBe('更新後標題');

      // 驗證 focus 與 blur 事件：聚焦回報 index，失焦把純打字的 **文字** 即時轉成 HTML
      editable.dispatchEvent(new FocusEvent('focus', { bubbles: true }));
      expect(onFocusSelect).toHaveBeenCalledWith(2);

      editable.textContent = '**失焦即轉粗體**';
      editable.dispatchEvent(new Event('blur'));
      await flushAsync(10);
      expect(editable.querySelector('strong.nraft-inline-bold')?.textContent).toBe('失焦即轉粗體');
      expect(editable.textContent).not.toContain('**');
    }
  });

  it('TC-MD-04: BlockEditor 貼上多行與單行 Markdown 均立即轉換樣式且不在畫布與左側目錄露出語法', async () => {
    const doc = makeDoc([{ id: 'b0', type: 'paragraph', content: '' }]);
    render(
      h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        canEdit: true,
        onDocLinkClick: () => {},
        onQuickCreateDoc: async (t) => makeDoc([], t),
      }),
      container
    );
    await flushAsync(30);

    // 1. 測試單行行內 Markdown 貼上（**單行粗體** 與 [官方文檔](https://nraft.do)）
    const pEditable = container.querySelector('.nraft-block-item__paragraph') as HTMLElement;
    expect(pEditable).not.toBeNull();
    pEditable.focus();

    const singlePaste = new Event('paste', { bubbles: true, cancelable: true });
    (singlePaste as any).clipboardData = {
      getData: (t: string) => (t === 'text/plain' ? '**單行粗體** 與 [官方文檔](https://nraft.do)' : ''),
    };
    pEditable.dispatchEvent(singlePaste);
    await flushAsync(40);

    expect(singlePaste.defaultPrevented).toBe(true);
    const updatedParagraph = container.querySelector('.nraft-block-item__paragraph') as HTMLElement;
    expect(updatedParagraph.textContent).not.toContain('**');
    expect(updatedParagraph.textContent).not.toContain('](');
    expect(updatedParagraph.querySelector('strong')?.textContent).toBe('單行粗體');
    expect(updatedParagraph.querySelector('a')?.textContent).toBe('官方文檔');

    // 2. 測試多行 Markdown 貼上（含標題內含 ** 語法與縮排清單）
    const multiPaste = new Event('paste', { bubbles: true, cancelable: true });
    (multiPaste as any).clipboardData = {
      getData: (t: string) =>
        t === 'text/plain'
          ? '### ** AI 調用來源方案成本對比**\n- 第一項\n  - 縮排子項'
          : '',
    };
    updatedParagraph.dispatchEvent(multiPaste);
    await flushAsync(50);

    const h3 = container.querySelector('.nraft-block-item__heading--h3') as HTMLElement;
    expect(h3).not.toBeNull();
    expect(h3.textContent).not.toContain('**');
    expect(h3.querySelector('strong.nraft-inline-bold')?.textContent).toContain('AI 調用來源方案成本對比');

    // 3. 聚焦或點擊該 H3 標題後，切換至右側檢查器「格式」分頁應只高亮「標題」，且「內文」與「卡片」皆不可高亮
    const formatTabBtn = (Array.from(container.querySelectorAll('button')) as HTMLButtonElement[]).find(
      (b) => b.textContent?.trim() === '格式'
    );
    expect(formatTabBtn).not.toBeNull();
    formatTabBtn?.click();
    await flushAsync(20);

    h3.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    h3.dispatchEvent(new FocusEvent('focus', { bubbles: true }));
    await flushAsync(30);

    const formatBtns = Array.from(container.querySelectorAll('.capsule-btn')) as HTMLButtonElement[];
    const findBtn = (label: string) =>
      formatBtns.find((b) => b.textContent?.trim() === label || b.querySelector('span')?.textContent?.trim() === label);

    expect(findBtn('標題')?.classList.contains('active')).toBe(true);
    expect(findBtn('大標題')?.classList.contains('active')).toBe(false);
    expect(findBtn('副標題')?.classList.contains('active')).toBe(false);
    expect(findBtn('內文')?.classList.contains('active')).toBe(false);
    expect(findBtn('強調')?.classList.contains('active')).toBe(false);
    expect(findBtn('說明')?.classList.contains('active')).toBe(false);
    expect(findBtn('卡片')?.classList.contains('active')).toBe(false);
    expect(findBtn('頁面')?.classList.contains('active')).toBe(false);
  });

  it('TC-MD-05: InspectorPanel 與 FormatPanel 切換塊類型後完全同步互斥狀態（絕無卡片/內文殘留亮起）', async () => {
    const onApplyFormat = vi.fn();
    const doc = makeDoc([
      { id: 'c1', type: 'card', content: '卡', meta: { group: 'card' } },
      { id: 'h3', type: 'heading', content: 'AI 成本對比', meta: { level: 3 } },
      { id: 'h2-legacy', type: 'h2' as any, content: '舊版副標題' },
    ]);

    // 1. 先選中 card 區塊 -> 只有「卡片」亮起，主題與內容均不亮
    render(
      h(InspectorPanel, {
        activeTab: 'format',
        onTabChange: () => {},
        document: doc,
        currentBlock: doc.blocks[0],
        onInsertItem: () => {},
        onApplyFormat,
      }),
      container
    );
    await flushAsync(10);

    const getBtn = (label: string) =>
      (Array.from(container.querySelectorAll('.capsule-btn')) as HTMLButtonElement[]).find(
        (b) => b.textContent?.trim() === label || b.querySelector('span')?.textContent?.trim() === label
      );

    expect(getBtn('卡片')?.classList.contains('active')).toBe(true);
    expect(getBtn('內文')?.classList.contains('active')).toBe(false);
    expect(getBtn('標題')?.classList.contains('active')).toBe(false);

    // 2. 接著選中 H3 標題區塊 -> 「卡片」與「內文」必須立即取消高亮，僅「標題」亮起
    render(
      h(InspectorPanel, {
        activeTab: 'format',
        onTabChange: () => {},
        document: doc,
        currentBlock: doc.blocks[1],
        onInsertItem: () => {},
        onApplyFormat,
      }),
      container
    );
    await flushAsync(10);

    expect(getBtn('標題')?.classList.contains('active')).toBe(true);
    expect(getBtn('標題')?.getAttribute('aria-pressed')).toBe('true');
    expect(getBtn('內文')?.classList.contains('active')).toBe(false);
    expect(getBtn('卡片')?.classList.contains('active')).toBe(false);

    // 點擊「內文」將標題轉回內文段落
    getBtn('內文')?.click();
    expect(onApplyFormat).toHaveBeenCalledWith({
      type: 'paragraph',
      style: { group: null, contentLevel: 'body' },
    });

    // 3. 驗證 Legacy h2 型別與 FormatPanel 獨立元件也同樣精確同步且互斥
    expect(deriveBlockFormatState(doc.blocks[2]).headingLevel).toBe(2);
    expect(deriveBlockFormatState(doc.blocks[2]).activeContentLevel).toBeNull();
    expect(deriveBlockFormatState(doc.blocks[2]).activeGroup).toBeNull();

    const formatPanelApply = vi.fn();
    render(
      h(FormatPanel, {
        currentBlock: doc.blocks[1],
        onApplyFormat: formatPanelApply,
      }),
      container
    );
    await flushAsync(10);
    expect(getBtn('標題')?.classList.contains('active')).toBe(true);
    expect(getBtn('卡片')?.classList.contains('active')).toBe(false);
    expect(getBtn('內文')?.classList.contains('active')).toBe(false);

    getBtn('強調')?.click();
    expect(formatPanelApply).toHaveBeenCalledWith({
      type: 'paragraph',
      style: { group: null, contentLevel: 'emphasis' },
    });
  });

  it('TC-MD-06: OutlineSidebar、cardDocHelper 與 CardBlockItem 全數清理/渲染 Markdown 語法', async () => {
    const docWithMdHeading = makeDoc([
      { id: 'h-md', type: 'heading', content: '** AI 調用來源方案成本對比**', meta: { level: 3 } },
      { id: 'c-md', type: 'card', content: '卡片內容', meta: { cardTitle: '**子頁 `API` 方案**' } },
    ]);

    render(
      h(OutlineSidebar, {
        document: docWithMdHeading,
        onJumpToBlock: () => {},
      }),
      container
    );
    await flushAsync(20);

    const h3Item = container.querySelector('.nraft-outline-item--h3');
    expect(h3Item?.textContent).toBe('AI 調用來源方案成本對比');
    expect(h3Item?.textContent).not.toContain('**');

    const outlineTexts = Array.from(container.querySelectorAll('.nraft-outline-item__text')).map((el) =>
      el.textContent?.trim()
    );
    expect(outlineTexts).toContain('AI 調用來源方案成本對比');
    expect(outlineTexts).toContain('子頁 API 方案');
    expect(outlineTexts.some((t) => t?.includes('**') || t?.includes('`'))).toBe(false);

    // cardDocHelper
    expect(cleanCardTitle('**新卡片標題**')).toBe('新卡片標題');
    expect(cleanCardTitle('實作實作文檔文')).toBe('實作實作文檔文');
    expect(getCardRealExcerpt(docWithMdHeading)).toBe('AI 調用來源方案成本對比');

    // CardBlockItem paper preview 預覽內文渲染 Markdown（無 ** 殘留）
    const cardBlk: Block = {
      id: 'card-paper',
      type: 'card',
      content: '紙張預覽',
      meta: {
        cardStyle: 'paper',
        cardTitle: '**卡片題目**',
        subDocId: '',
        cardExcerpt: '預設',
      },
    };
    render(
      h(CardBlockItem, {
        block: cardBlk,
        index: 0,
        onUpdate: () => {},
        onDrillDown: () => {},
        onDeleteBlock: () => {},
      }),
      container
    );
    await flushAsync(20);
    expect(container.querySelector('.nui-card-paper-title')?.textContent).toBe('卡片題目');
    expect(container.textContent).not.toContain('**');
  });

  it('TC-MD-07: 透過快速選單（氣泡工具列）加粗文字後，右側格式面板「B」按鈕即時同步選中態，選取或游標進入粗體文字（含行內代碼）皆維持高亮', async () => {
    const doc = makeDoc([
      { id: 'b-bold-1', type: 'paragraph', content: '1. 分組明細列 ( `rows[]` ) 與總計 ( `totals` )' },
      { id: 'b-plain-2', type: 'paragraph', content: '這是一段普通文字' },
    ]);

    render(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        onSave: () => {},
        onDocLinkClick: () => {},
        onQuickCreateDoc: async () => null,
      }),
      container
    );
    await flushAsync(20);

    // 切換右側檢查器至「格式」分頁
    const formatTabBtn = Array.from(container.querySelectorAll('.nui-inspector-tab-btn')).find(
      (b) => b.textContent?.trim() === '格式'
    ) as HTMLButtonElement | undefined;
    expect(formatTabBtn).toBeDefined();
    formatTabBtn!.click();
    await flushAsync(20);

    const boldBtn = container.querySelector('[data-testid="inspector-format-bold-btn"]') as HTMLButtonElement;
    expect(boldBtn).not.toBeNull();
    expect(boldBtn.classList.contains('active')).toBe(false);
    expect(boldBtn.getAttribute('aria-pressed')).toBe('false');

    // 1. 反白選取第一段整段文字（含行內代碼 rows[] 與 totals），模擬叫出氣泡快速選單
    const editables = container.querySelectorAll('.nraft-block-item__paragraph');
    const firstP = editables[0] as HTMLDivElement;
    const secondP = editables[1] as HTMLDivElement;
    firstP.focus();

    const sel = window.getSelection()!;
    const fullRange = document.createRange();
    fullRange.selectNodeContents(firstP);
    fullRange.getBoundingClientRect = () =>
      ({ left: 100, top: 120, right: 360, bottom: 144, width: 260, height: 24 } as DOMRect);
    sel.removeAllRanges();
    sel.addRange(fullRange);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    document.dispatchEvent(new Event('selectionchange'));
    await flushAsync(25);

    // 2. 點擊浮動氣泡快速選單的加粗按鈕
    const bubbleBoldBtn = container.querySelector(
      '[data-bubble-toolbar="true"] button[aria-label^="粗體"]'
    ) as HTMLButtonElement | null;
    expect(bubbleBoldBtn).not.toBeNull();
    bubbleBoldBtn!.click();
    await flushAsync(25);

    // 驗證：右側邊欄 B 按鈕立即呈現已選中態
    expect(boldBtn.classList.contains('active')).toBe(true);
    expect(boldBtn.getAttribute('aria-pressed')).toBe('true');

    // 3. 模擬將游標移至第二段（普通文字），確認右側 B 按鈕熄滅
    secondP.focus();
    const plainRange = document.createRange();
    plainRange.setStart(secondP.firstChild!, 2);
    plainRange.collapse(true);
    sel.removeAllRanges();
    sel.addRange(plainRange);
    document.dispatchEvent(new Event('selectionchange'));
    await flushAsync(40);
    expect(boldBtn.classList.contains('active')).toBe(false);

    // 4. 模擬使用者再次反白選取被加粗的文字（含行內代碼），右側 B 按鈕必須重新高亮
    firstP.focus();
    const reselectRange = document.createRange();
    reselectRange.selectNodeContents(firstP);
    reselectRange.getBoundingClientRect = () =>
      ({ left: 100, top: 120, right: 360, bottom: 144, width: 260, height: 24 } as DOMRect);
    sel.removeAllRanges();
    sel.addRange(reselectRange);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    document.dispatchEvent(new Event('selectionchange'));
    await flushAsync(30);
    expect(boldBtn.classList.contains('active')).toBe(true);
    expect(boldBtn.getAttribute('aria-pressed')).toBe('true');

    // 5. 模擬僅將折疊游標點入粗體字元中（如截圖游標停在「總計」中），右側 B 按鈕亦須保持高亮
    const strongEl = firstP.querySelector('strong, b') as HTMLElement | null;
    expect(strongEl).not.toBeNull();
    const caretRange = document.createRange();
    caretRange.setStart(strongEl!.firstChild || strongEl!, 1);
    caretRange.collapse(true);
    sel.removeAllRanges();
    sel.addRange(caretRange);
    document.dispatchEvent(new Event('selectionchange'));
    await flushAsync(40);
    expect(boldBtn.classList.contains('active')).toBe(true);

    // 6. 重新反白並點擊右側格式面板「B」取消加粗 -> 應立即熄滅
    const unboldRange = document.createRange();
    unboldRange.selectNodeContents(firstP);
    unboldRange.getBoundingClientRect = () =>
      ({ left: 100, top: 120, right: 360, bottom: 144, width: 260, height: 24 } as DOMRect);
    sel.removeAllRanges();
    sel.addRange(unboldRange);
    document.dispatchEvent(new Event('selectionchange'));
    await flushAsync(25);
    boldBtn.click();
    await flushAsync(25);
    expect(boldBtn.classList.contains('active')).toBe(false);
    expect(boldBtn.getAttribute('aria-pressed')).toBe('false');
  });

  it('TC-MD-08: 斜體 (I) 與刪除線 (S) 透過快捷鍵與快速選單切換時，右側格式面板按鈕同步高亮與熄滅', async () => {
    const doc = makeDoc([
      { id: 'b-is-1', type: 'paragraph', content: '測試斜體與刪除線同步' },
    ]);

    render(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        onSave: () => {},
        onDocLinkClick: () => {},
        onQuickCreateDoc: async () => null,
      }),
      container
    );
    await flushAsync(20);

    const formatTabBtn = Array.from(container.querySelectorAll('.nui-inspector-tab-btn')).find(
      (b) => b.textContent?.trim() === '格式'
    ) as HTMLButtonElement;
    formatTabBtn.click();
    await flushAsync(20);

    const italicBtn = container.querySelector('[data-testid="inspector-format-italic-btn"]') as HTMLButtonElement;
    const strikeBtn = container.querySelector('[data-testid="inspector-format-strike-btn"]') as HTMLButtonElement;
    expect(italicBtn.classList.contains('active')).toBe(false);
    expect(strikeBtn.classList.contains('active')).toBe(false);

    const pEl = container.querySelector('.nraft-block-item__paragraph') as HTMLDivElement;
    pEl.focus();
    const sel = window.getSelection()!;
    const range = document.createRange();
    range.setStart(pEl.firstChild!, 0);
    range.setEnd(pEl.firstChild!, 4);
    sel.removeAllRanges();
    sel.addRange(range);

    // 觸發 ⌘I 套用斜體
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', metaKey: true, bubbles: true }));
    await flushAsync(25);
    expect(italicBtn.classList.contains('active')).toBe(true);
    expect(italicBtn.getAttribute('aria-pressed')).toBe('true');

    // 觸發 ⌘⇧X 套用刪除線
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', metaKey: true, shiftKey: true, bubbles: true }));
    await flushAsync(25);
    expect(strikeBtn.classList.contains('active')).toBe(true);
    expect(strikeBtn.getAttribute('aria-pressed')).toBe('true');

    // 再按一次 ⌘I 取消斜體，I 熄滅而 S 保持亮起
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', metaKey: true, bubbles: true }));
    await flushAsync(25);
    expect(italicBtn.classList.contains('active')).toBe(false);
    expect(strikeBtn.classList.contains('active')).toBe(true);
  });
});
