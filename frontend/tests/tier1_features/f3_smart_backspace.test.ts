import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { createMockBlock, mountComponent, setCaretPosition, getEditableElement } from '../test_helpers';

describe('Tier 1 - F3: 智能 Backspace 鍵行為 (Smart Backspace Handling)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-F3-01: 在大標題 (heading) 開頭按 Backspace 退回為普通段落並保留內容', () => {
    const onUpdate = vi.fn();
    const onBackspace = vi.fn();
    const block = createMockBlock({ type: 'heading', content: '重要章節', meta: { level: 1 } });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 0,
        onUpdate,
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

    expect(onUpdate).toHaveBeenCalledWith(0, '重要章節', expect.anything(), 'paragraph');
    expect(onBackspace).not.toHaveBeenCalled();
  });

  it('TC-F3-02: 在無序清單 (list) 開頭按 Backspace 退回為普通段落', () => {
    const onUpdate = vi.fn();
    const onBackspace = vi.fn();
    const block = createMockBlock({ type: 'list', content: '清單項目' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 1,
        onUpdate,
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

    expect(onUpdate).toHaveBeenCalledWith(1, '清單項目', block.meta, 'paragraph');
    expect(onBackspace).not.toHaveBeenCalled();
  });

  it('TC-F3-03: 在引言 (quote) 開頭按 Backspace 退回為普通段落', () => {
    const onUpdate = vi.fn();
    const onBackspace = vi.fn();
    const block = createMockBlock({ type: 'quote', content: '名人名言' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 2,
        onUpdate,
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

    expect(onUpdate).toHaveBeenCalledWith(2, '名人名言', block.meta, 'paragraph');
    expect(onBackspace).not.toHaveBeenCalled();
  });

  it('TC-F3-04: 在普通段落 (paragraph) 開頭按 Backspace 觸發 onBackspace 向上合併', () => {
    const onBackspace = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '這是第二段文字' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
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
    expect(onBackspace).toHaveBeenCalledWith(1);
  });

  it('TC-F3-05: 在完全空白的段落中按 Backspace 觸發 onBackspace 刪除', () => {
    const onBackspace = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 3,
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
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));

    expect(onBackspace).toHaveBeenCalledWith(3);
  });

  it('TC-F3-06: 在文字中間（非開頭）按 Backspace 不觸發 onBackspace', () => {
    const onBackspace = vi.fn();
    const onUpdate = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '一段長文字' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 0,
        onUpdate,
        onEnter: vi.fn(),
        onBackspace,
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const editable = getEditableElement(container);
    setCaretPosition(editable, 3); // 光標在 '一段長' 後面

    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));

    expect(onBackspace).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
  });
});
