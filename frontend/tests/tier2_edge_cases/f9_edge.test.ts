import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { createMockBlock, mountComponent, getEditableElement } from '../test_helpers';

describe('Tier 2 - F9 邊界: IME 中文輸入合成保護極端情境 (IME Defense Edge Cases)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-F9-E01: compositionend 剛結束 30ms 內 (小於 60ms 消抖期) 按 Enter 嚴格攔截換行', async () => {
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '剛選字完成' });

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

    editable.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    editable.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));

    // 僅等待 20ms (小於 60ms 防護消抖期)
    await new Promise((resolve) => setTimeout(resolve, 20));

    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onEnter).not.toHaveBeenCalled();
  });

  it('TC-F9-E02: 組字期間按 Tab / Shift+Tab 不觸發縮排', () => {
    const onIndent = vi.fn();
    const block = createMockBlock({ type: 'list', content: '清單' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onIndent,
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const editable = getEditableElement(container);
    editable.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));

    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(onIndent).not.toHaveBeenCalled();
  });

  it('TC-F9-E03: 組字期間按 ArrowUp / ArrowDown 不觸發跨區塊跳轉', () => {
    const onFocusBlock = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '導航測試' });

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
    editable.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));

    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));

    expect(onFocusBlock).not.toHaveBeenCalled();
  });

  it('TC-F9-E04: 帶有 nativeEvent.isComposing = true 的合成事件安全攔截', () => {
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '測試文字' });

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
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true });
    Object.defineProperty(event, 'nativeEvent', { value: { isComposing: true } });

    editable.dispatchEvent(event);
    expect(onEnter).not.toHaveBeenCalled();
  });

  it('TC-F9-E05: 連續觸發多次 compositionstart 不產生狀態錯亂', () => {
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '' });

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
    editable.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    editable.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));

    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onEnter).not.toHaveBeenCalled();
  });
});
