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

describe('Tier 1 - F6: IME Composition Shielding & Rapid Input (中文/日文 IME 組字屏蔽)', () => {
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

  it('TC-T1-F6-01: compositionstart 事件觸發時進入組字狀態', () => {
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '' });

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

    // 在組字過程中發送 Enter 鍵事件
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
    expect(onEnter).not.toHaveBeenCalled();
  });

  it('TC-T1-F6-02: IME 選字狀態下 keyCode=229 與 isComposing 阻止區塊拆分', () => {
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '輸入' });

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
    const event = new KeyboardEvent('keydown', {
      key: 'Enter',
      keyCode: 229, // IME composition
      bubbles: true,
      cancelable: true,
    });
    editable.dispatchEvent(event);

    expect(onEnter).not.toHaveBeenCalled();
  });

  it('TC-T1-F6-03: compositionend 觸發並解除鎖定', async () => {
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '繁體中文' });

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
    editable.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '繁體中文' }));

    // 等待 80ms 超過 60ms debounce 窗口
    await waitNextTick(80);

    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
    expect(onEnter).toHaveBeenCalled();
  });

  it('TC-T1-F6-04: 中文快速連續輸入文字無損保留', async () => {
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
    editable.innerText = '連續快速中文鍵入';
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    expect(onUpdate).toHaveBeenCalledWith(0, '連續快速中文鍵入');
  });

  it('TC-T1-F6-05: IME 完成後正常按 Enter 拆分段落', async () => {
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '前段內容' });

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
});
