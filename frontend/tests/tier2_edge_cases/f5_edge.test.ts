import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { createMockBlock, mountComponent, setCaretPosition, getEditableElement } from '../test_helpers';

describe('Tier 2 - F5 邊界: 跨區塊方向鍵導航極端情境 (Cross-Block Arrow Navigation Edge Cases)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-F5-E01: 首個區塊 (index = 0) 在開頭按 ArrowUp 傳入 -1 由外層邊界防禦', () => {
    const onFocusBlock = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '首個區塊' });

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
    setCaretPosition(editable, 0);

    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(onFocusBlock).toHaveBeenCalledWith(-1, true);
  });

  it('TC-F5-E02: 游標未處於末尾時按 ArrowDown 不觸發 onFocusBlock', () => {
    const onFocusBlock = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '內容文字' });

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
    // 設置在 offset = 1 (非末尾)
    setCaretPosition(editable, 1);

    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(onFocusBlock).not.toHaveBeenCalled();
  });

  it('TC-F5-E03: 未傳入 onFocusBlock 回調時按方向鍵不引發例外', () => {
    const block = createMockBlock({ type: 'paragraph', content: '無回調' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const editable = getEditableElement(container);
    setCaretPosition(editable, 0);

    expect(() => {
      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    }).not.toThrow();
  });

  it('TC-F5-E04: 標題 (heading) 區塊開頭按 ArrowUp 支援向上導航', () => {
    const onFocusBlock = vi.fn();
    const block = createMockBlock({ type: 'heading', content: '大標題', meta: { level: 1 } });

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
    setCaretPosition(editable, 0);

    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(onFocusBlock).toHaveBeenCalledWith(1, true);
  });

  it('TC-F5-E05: 清單 (list) 區塊末尾按 ArrowDown 支援向下導航', () => {
    const onFocusBlock = vi.fn();
    const content = '列表內容';
    const block = createMockBlock({ type: 'list', content });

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
    setCaretPosition(editable, content.length);

    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(onFocusBlock).toHaveBeenCalledWith(2, false);
  });
});
