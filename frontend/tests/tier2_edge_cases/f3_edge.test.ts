import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { createMockBlock, mountComponent, setCaretPosition, setSelectionRange, getEditableElement } from '../test_helpers';

describe('Tier 2 - F3 邊界: 智能 Backspace 鍵行為極端情境 (Smart Backspace Edge Cases)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-F3-E01: 當文字有反白選取時 (Selection not collapsed)，按 Backspace 交由瀏覽器原生刪除，不觸發向上合併', () => {
    const onBackspace = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '選取這段文字測試' });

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
    // 選取 2~6 字元反白
    setSelectionRange(editable, 2, 6);

    const event = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true });
    editable.dispatchEvent(event);

    expect(onBackspace).not.toHaveBeenCalled();
  });

  it('TC-F3-E02: 待辦清單 (todo) 在開頭按 Backspace 退回為普通段落，清理 checked 屬性', () => {
    const onUpdate = vi.fn();
    const onBackspace = vi.fn();
    const block = createMockBlock({ type: 'todo', content: '買菜任務', meta: { checked: true } });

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

    expect(onUpdate).toHaveBeenCalledWith(1, '買菜任務', expect.not.objectContaining({ checked: true }), 'paragraph');
    expect(onBackspace).not.toHaveBeenCalled();
  });

  it('TC-F3-E03: 有序清單在開頭按 Backspace 退回為普通段落，清理 ordered 屬性', () => {
    const onUpdate = vi.fn();
    const onBackspace = vi.fn();
    const block = createMockBlock({ type: 'list', content: '有序步驟', meta: { ordered: true, orderIndex: 1 } });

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

    expect(onUpdate).toHaveBeenCalledWith(
      1,
      '有序步驟',
      expect.not.objectContaining({ ordered: true }),
      'paragraph'
    );
    expect(onBackspace).not.toHaveBeenCalled();
  });

  it('TC-F3-E04: 含有全形空格的空段落按 Backspace 正常觸發 onBackspace 刪除', () => {
    const onBackspace = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '　　' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 2,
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

    expect(onBackspace).toHaveBeenCalledWith(2);
  });

  it('TC-F3-E05: 連續快速按 Backspace 在開頭時不引發拋錯', () => {
    const onBackspace = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '連續測試' });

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

    expect(() => {
      for (let i = 0; i < 5; i++) {
        editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
      }
    }).not.toThrow();

    expect(onBackspace).toHaveBeenCalledTimes(5);
  });
});
