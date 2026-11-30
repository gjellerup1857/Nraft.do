import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { createMockBlock, mountComponent, setCaretPosition, getEditableElement } from '../test_helpers';

describe('Tier 1 - F5: 跨區塊方向鍵導航 (Cross-Block Arrow Navigation)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-F5-01: 游標在區塊首位 (offset = 0) 按 ArrowUp 移動至前一區塊末尾', () => {
    const onFocusBlock = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '第二個區塊文字' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 1,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onFocusBlock,
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const editable = getEditableElement(container);
    setCaretPosition(editable, 0);

    const event = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true });
    editable.dispatchEvent(event);

    expect(onFocusBlock).toHaveBeenCalledWith(0, true);
  });

  it('TC-F5-02: 游標在區塊末尾按 ArrowDown 移動至下一區塊開頭', () => {
    const onFocusBlock = vi.fn();
    const content = '第一個區塊文字';
    const block = createMockBlock({ type: 'paragraph', content });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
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
    unmountFn = unmount;

    const editable = getEditableElement(container);
    setCaretPosition(editable, content.length);

    const event = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    editable.dispatchEvent(event);

    expect(onFocusBlock).toHaveBeenCalledWith(1, false);
  });

  it('TC-F5-03: 游標在文字中間時按 ArrowUp 不觸發跨區塊跳轉', () => {
    const onFocusBlock = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '這是一段很長很長的段落文字' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 2,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onFocusBlock,
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const editable = getEditableElement(container);
    setCaretPosition(editable, 5);

    const event = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true });
    editable.dispatchEvent(event);

    expect(onFocusBlock).not.toHaveBeenCalled();
  });

  it('TC-F5-04: 游標在文字中間時按 ArrowDown 不觸發跨區塊跳轉', () => {
    const onFocusBlock = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '這是一段很長很長的段落文字' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 2,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onFocusBlock,
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const editable = getEditableElement(container);
    setCaretPosition(editable, 3);

    const event = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    editable.dispatchEvent(event);

    expect(onFocusBlock).not.toHaveBeenCalled();
  });

  it('TC-F5-05: 空白區塊按 ArrowUp / ArrowDown 皆能觸發前後區塊導航', () => {
    const onFocusBlock = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 1,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onFocusBlock,
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const editable = getEditableElement(container);
    setCaretPosition(editable, 0);

    // Up
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(onFocusBlock).toHaveBeenCalledWith(0, true);

    // Down
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(onFocusBlock).toHaveBeenCalledWith(2, false);
  });
});
