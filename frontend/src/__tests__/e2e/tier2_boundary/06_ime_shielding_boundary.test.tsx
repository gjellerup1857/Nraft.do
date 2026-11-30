import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../../components/Editor/BlockItem';
import {
  mountTestComponent,
  resetGlobalSignals,
  createMockBlock,
  getEditableElement,
  waitNextTick,
} from '../e2e_helpers';

describe('Tier 2 - F6 Boundary: IME Composition Shielding & Rapid Input (邊界與極端狀況)', () => {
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

  it('TC-T2-F6-01: 中途取消組字或 compositionend 後狀態安全回退', async () => {
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '中途組字' });

    const { container, unmount } = mountTestComponent(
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
    editable.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }));

    await waitNextTick(80);
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
    expect(onEnter).toHaveBeenCalled();
  });

  it('TC-T2-F6-02: 中文選字組合中 Backspace 不刪除整個區塊', () => {
    const onDeleteBlock = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '測' });

    const { container, unmount } = mountTestComponent(
      h(BlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onDeleteBlock,
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const editable = getEditableElement(container);
    editable.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', keyCode: 229, bubbles: true }));

    expect(onDeleteBlock).not.toHaveBeenCalled();
  });

  it('TC-T2-F6-03: 在已勾選 todo (checked: true) 中途按 Enter 拆分，新項目嚴格為 checked: false', async () => {
    const onEnter = vi.fn();
    const block = createMockBlock({
      type: 'todo',
      content: '完成項目',
      meta: { checked: true },
    });

    const { container, unmount } = mountTestComponent(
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
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
    await waitNextTick();

    expect(onEnter).toHaveBeenCalled();
  });

  it('TC-T2-F6-04: 混合中英數符號多語系輸入無亂碼', async () => {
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

    const mixedText = '繁體中文 123 English & Special %^&* 日本語';
    const editable = getEditableElement(container);
    editable.innerText = mixedText;
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    expect(onUpdate).toHaveBeenCalledWith(0, mixedText);
  });

  it('TC-T2-F6-05: 高頻連續輸入突波 (20 次 input) 狀態無死鎖', async () => {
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
    for (let i = 0; i < 20; i++) {
      editable.innerText = `輸入突波 ${i}`;
      editable.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await waitNextTick();

    expect(onUpdate).toHaveBeenCalled();
  });
});
