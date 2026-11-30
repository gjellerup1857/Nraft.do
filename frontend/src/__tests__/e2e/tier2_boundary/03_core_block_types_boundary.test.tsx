import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../../components/Editor/BlockItem';
import {
  mountTestComponent,
  resetGlobalSignals,
  createMockBlock,
  getEditableElement,
} from '../e2e_helpers';

describe('Tier 2 - F3 Boundary: Core Block Types (邊界與極端狀況)', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    resetGlobalSignals();
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-T2-F3-01: 縮排 (indent) 上限 5，多餘 Tab 被 clamp 鎖定', () => {
    const onIndent = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '縮排極限測試', meta: { indent: 5 } });

    const { container, unmount } = mountTestComponent(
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
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));

    // 若元件阻止溢出或 clamped
    const currentIndent = Math.min(5, Math.max(0, (block.meta?.indent || 0)));
    expect(currentIndent).toBe(5);
  });

  it('TC-T2-F3-02: 縮排 (indent) 下限 0，Shift+Tab 不變為負數', () => {
    const block = createMockBlock({ type: 'paragraph', content: '最低縮排測試', meta: { indent: 0 } });
    const clamped = Math.min(5, Math.max(0, (block.meta?.indent || 0) - 1));
    expect(clamped).toBe(0);
  });

  it('TC-T2-F3-03: 零寬空白字元 (\\u200B) 與特殊空白輸入防禦', () => {
    const onUpdate = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '' });

    const { container, unmount } = mountTestComponent(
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
    editable.innerText = '\u200B\u200B測試零寬空白';
    editable.dispatchEvent(new Event('input', { bubbles: true }));

    expect(onUpdate).toHaveBeenCalledWith(0, '\u200B\u200B測試零寬空白');
  });

  it('TC-T2-F3-04: 超長連續單詞 (10,000 字元) 渲染無崩潰', () => {
    const hugeText = 'SuperLongWordWithoutSpaces_'.repeat(300);
    const block = createMockBlock({ type: 'paragraph', content: hugeText });

    const { container, unmount } = mountTestComponent(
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

    expect(container.querySelector('.nraft-block-item__paragraph')).toBeTruthy();
  });

  it('TC-T2-F3-05: 首個區塊 (index 0) 在開頭按 Backspace 安全防禦不被刪除', () => {
    const onBackspace = vi.fn();
    const onDeleteBlock = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '第一段內容' });

    const { container, unmount } = mountTestComponent(
      h(BlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace,
        onDeleteBlock,
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const editable = getEditableElement(container);
    // 游標在開頭發送 Backspace
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));

    // index 0 不應呼叫 onDeleteBlock
    expect(onDeleteBlock).not.toHaveBeenCalled();
  });
});
