import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { createMockBlock, mountComponent, setCaretPosition, getEditableElement } from '../test_helpers';

describe('Tier 1 - F2: 智能 Enter 鍵行為 (Smart Enter Handling)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-F2-01: 在普通段落末尾按下 Enter 呼叫 onEnter 建立新區塊', () => {
    const onEnter = vi.fn();
    const onUpdate = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '一段一般文字' });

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
    setCaretPosition(editable, '一段一般文字'.length);

    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onEnter).toHaveBeenCalledWith(0, undefined, undefined);
  });

  it('TC-F2-02: 在有內容的清單 (list) 中按下 Enter 延續區塊', () => {
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'list', content: '買牛奶' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 1,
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
    setCaretPosition(editable, '買牛奶'.length);

    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onEnter).toHaveBeenCalledWith(1, undefined, 'list');
  });

  it('TC-F2-03: 在空白清單 (list) 中按下 Enter 退回普通段落', () => {
    const onUpdate = vi.fn();
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'list', content: '' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 2,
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
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    expect(onUpdate).toHaveBeenCalledWith(2, '', block.meta, 'paragraph');
    expect(onEnter).not.toHaveBeenCalled();
  });

  it('TC-F2-04: 在空白待辦 (todo) 中按下 Enter 退回普通段落', () => {
    const onUpdate = vi.fn();
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'todo', content: '   ' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 3,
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
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    expect(onUpdate).toHaveBeenCalledWith(3, '', block.meta, 'paragraph');
    expect(onEnter).not.toHaveBeenCalled();
  });

  it('TC-F2-05: 在文字中途按下 Enter 拆分前後內容並傳遞 splitContent', () => {
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '前半段文字後半段文字' });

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
    // 設定光標在中間 (offset = 5: '前半段文字')
    setCaretPosition(editable, 5);

    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onEnter).toHaveBeenCalledWith(
      0,
      {
        before: '前半段文字',
        after: '後半段文字',
      },
      undefined
    );
  });

  it('TC-F2-06: 程式碼區塊 (code) 按下 Enter 不觸發區塊拆分', () => {
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'code', content: 'const x = 1;' });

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
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    // code 區塊不呼叫 onEnter，保留在同一個 code block 換行
    expect(onEnter).not.toHaveBeenCalled();
  });
});
