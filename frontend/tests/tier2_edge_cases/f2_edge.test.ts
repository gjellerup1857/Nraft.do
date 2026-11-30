import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { createMockBlock, mountComponent, setCaretPosition, getEditableElement } from '../test_helpers';

describe('Tier 2 - F2 邊界: 智能 Enter 鍵行為極端情境 (Smart Enter Edge Cases)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-F2-E01: 游標在文字開頭 (offset = 0) 按 Enter 呼叫 onEnter(index)', () => {
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '一段文字' });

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
    setCaretPosition(editable, 0);

    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onEnter).toHaveBeenCalledWith(0, undefined, undefined);
  });

  it('TC-F2-E02: Shift+Enter 軟換行不觸發區塊拆分 (preventDefault 未被攔截)', () => {
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '多行文字' });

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
    const event = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true });
    editable.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(onEnter).not.toHaveBeenCalled();
  });

  it('TC-F2-E03: 在引言 (quote) 中按下 Enter 正確延續並觸發 onEnter', () => {
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'quote', content: '引用名言' });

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
    setCaretPosition(editable, '引用名言'.length);

    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onEnter).toHaveBeenCalledWith(0, undefined, undefined);
  });

  it('TC-F2-E04: 在只包含空白字元的清單 (list) 按 Enter 退回普通段落', () => {
    const onUpdate = vi.fn();
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'list', content: '     ' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 1,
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

    expect(onUpdate).toHaveBeenCalledWith(1, '', block.meta, 'paragraph');
    expect(onEnter).not.toHaveBeenCalled();
  });

  it('TC-F2-E05: 在代碼塊 (code) 中按下 Enter 不拆分區塊，允許內部自然換行', () => {
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'code', content: 'function hello() {\n  return true;\n}' });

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
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    editable.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(onEnter).not.toHaveBeenCalled();
  });
});
