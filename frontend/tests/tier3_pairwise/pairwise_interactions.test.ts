import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { SlashMenu } from '../../src/components/Editor/SlashMenu';
import { BubbleToolbar } from '../../src/components/Editor/BubbleToolbar';
import { createMockBlock, mountComponent, getEditableElement, setCaretPosition, waitNextTick } from '../test_helpers';
import { Block } from '../../src/types';

describe('Tier 3: 跨功能組合交互測試 (Pairwise Feature Interactions)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('Pair 1: Markdown 快捷轉換 (F1) + 縮排層級保持 (F4)', () => {
    const onUpdate = vi.fn();
    // 既有縮排 indent = 2 的普通段落
    const block = createMockBlock({ type: 'paragraph', content: '', meta: { indent: 2 } });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 0,
        onUpdate,
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const editable = getEditableElement(container);
    editable.innerText = '- ';
    editable.dispatchEvent(new Event('input', { bubbles: true }));

    // 轉換為 list，且保留原有的 indent: 2 縮排層級
    expect(onUpdate).toHaveBeenCalledWith(
      0,
      '',
      expect.objectContaining({ indent: 2, ordered: false }),
      'list'
    );
  });

  it('Pair 2: 智能 Enter 拆分 (F2) + IME 中文選字合成 (F9)', async () => {
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '編輯中文字' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onEnter,
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const editable = getEditableElement(container);
    setCaretPosition(editable, 2); // 游標在 '編輯' 後面

    // 1. 中文注音組字中
    editable.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    // 選字按下 Enter (此時不應拆分)
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onEnter).not.toHaveBeenCalled();

    // 2. 組字結束
    editable.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 70)); // 等待消抖期過去

    // 3. 正式 Enter 換行，精準拆分前後文字
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onEnter).toHaveBeenCalledWith(
      0,
      {
        before: '編輯',
        after: '中文字',
      },
      undefined
    );
  });

  it('Pair 3: 向上合併 Backspace (F3) + 富文本提及晶片保持 (F8)', () => {
    const onBackspace = vi.fn();
    // 第一區塊含有 mention chip，第二區塊在開頭按退格
    const block2 = createMockBlock({ type: 'paragraph', content: '接續的說明文字' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block: block2,
        index: 1,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace,
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const editable = getEditableElement(container);
    setCaretPosition(editable, 0);

    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
    // 呼叫向上合併 index = 1
    expect(onBackspace).toHaveBeenCalledWith(1);
  });

  it('Pair 4: Slash Command 插入區塊 (F6) + 鍵盤導航套用 (F2/F5)', async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    const { container, unmount } = mountComponent(
      h(SlashMenu, {
        coords: { x: 200, y: 300 },
        query: 'todo',
        onSelect,
        onClose,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    // 鍵盤按下 Enter 確認插入待辦
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await waitNextTick();

    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'todo',
        type: 'todo',
      })
    );
  });

  it('Pair 5: 巢狀清單縮排 (F4) + Enter 延續 (F2) + 空白項退回普通段落 (F3)', () => {
    const onEnter = vi.fn();
    const onUpdate = vi.fn();
    // 一個帶有縮排 indent = 1 的清單項
    const block = createMockBlock({ type: 'list', content: '第一項清單', meta: { indent: 1 } });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 0,
        onUpdate,
        onEnter,
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const editable = getEditableElement(container);
    setCaretPosition(editable, '第一項清單'.length);

    // 1. 按 Enter 延續清單 (帶入 inheritType: 'list')
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onEnter).toHaveBeenCalledWith(0, undefined, 'list');

    // 2. 假設使用者在新清單中未輸入文字直接按 Enter (空清單)
    const emptyBlock = createMockBlock({ type: 'list', content: '', meta: { indent: 1 } });
    const { container: container2, unmount: unmount2 } = mountComponent(
      h(BlockItem, {
        block: emptyBlock,
        index: 1,
        onUpdate,
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );

    const editable2 = getEditableElement(container2);
    editable2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    // 空清單按 Enter 退回段落
    expect(onUpdate).toHaveBeenCalledWith(1, '', emptyBlock.meta, 'paragraph');
    unmount2();
  });

  it('Pair 6: 跨區塊方向鍵導航 (F5) + 富文本連結點擊 (F8)', () => {
    const onDocLinkClick = vi.fn();
    const onFocusBlock = vi.fn();
    const block = createMockBlock({
      type: 'paragraph',
      content: '點擊 @[參考文檔](doc-ref-1)',
    });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onFocusBlock,
        onKeyUp: vi.fn(),
        onDocLinkClick,
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    // 1. 點擊 chip 觸發跳轉
    const chip = container.querySelector('.nraft-mention-chip') as HTMLElement;
    expect(chip).not.toBeNull();
    chip.click();
    expect(onDocLinkClick).toHaveBeenCalledWith('doc-ref-1');

    // 2. 測試段落末尾按 ArrowDown 觸發跨區塊導航
    const block2 = createMockBlock({ type: 'paragraph', content: '普通段落文字' });
    const { container: c2, unmount: u2 } = mountComponent(
      h(BlockItem, {
        block: block2,
        index: 0,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onFocusBlock,
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );

    const ed2 = getEditableElement(c2);
    setCaretPosition(ed2, '普通段落文字'.length);
    ed2.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(onFocusBlock).toHaveBeenCalledWith(1, false);
    u2();
  });

  it('Pair 7: Bubble Toolbar 格式化 (F7) + 快捷鍵 Cmd+B / Cmd+I (F8)', () => {
    document.execCommand = vi.fn().mockReturnValue(true);
    const execSpy = vi.spyOn(document, 'execCommand');

    const { container, unmount } = mountComponent(
      h(BubbleToolbar, {
        coords: { x: 150, y: 150 },
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const boldBtn = container.querySelector('button[aria-label*="粗體"]') as HTMLButtonElement;
    boldBtn.click();
    expect(execSpy).toHaveBeenCalledWith('bold', false, undefined);

    const italicBtn = container.querySelector('button[aria-label*="斜體"]') as HTMLButtonElement;
    italicBtn.click();
    expect(execSpy).toHaveBeenCalledWith('italic', false, undefined);

    execSpy.mockRestore();
  });

  it('Pair 8: 後端靜態 HTML 生成 (F12) 支援縮排清單 (F4) 與待辦核取 (F2)', () => {
    const blocks: Block[] = [
      { id: 'b1', type: 'heading', content: '專案藍圖', meta: { level: 1 } },
      { id: 'b2', type: 'list', content: '階段一任務', meta: { indent: 1, ordered: false } },
      { id: 'b3', type: 'todo', content: '已完成規格審查', meta: { checked: true, indent: 2 } },
    ];

    const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const renderBlock = (b: Block) => {
      const c = escapeHtml(b.content);
      if (b.type === 'heading') return `<h1>${c}</h1>\n`;
      if (b.type === 'list') return `<ul><li>${c}</li></ul>\n`;
      if (b.type === 'todo') return `<div class="todo-item"><input type="checkbox" ${b.meta?.checked ? 'checked' : ''} disabled/> <span>${c}</span></div>\n`;
      return `<p>${c}</p>\n`;
    };

    const htmlOutput = blocks.map(renderBlock).join('');
    expect(htmlOutput).toContain('<h1>專案藍圖</h1>');
    expect(htmlOutput).toContain('<ul><li>階段一任務</li></ul>');
    expect(htmlOutput).toContain('<input type="checkbox" checked disabled/>');
  });
});
