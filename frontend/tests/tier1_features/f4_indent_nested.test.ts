import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { createMockBlock, mountComponent, getEditableElement } from '../test_helpers';

describe('Tier 1 - F4: Tab 縮排與巢狀清單 (Tab Indentation & Nesting)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-F4-01: 按下 Tab 鍵觸發 onIndent 並傳遞 delta = +1 且阻止預設跳焦', () => {
    const onIndent = vi.fn();
    const block = createMockBlock({ type: 'list', content: '第一層清單' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 2,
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
    const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: false, bubbles: true, cancelable: true });
    editable.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(onIndent).toHaveBeenCalledWith(2, 1);
  });

  it('TC-F4-02: 按下 Shift+Tab 鍵觸發 onIndent 並傳遞 delta = -1 凸排', () => {
    const onIndent = vi.fn();
    const block = createMockBlock({ type: 'list', content: '第二層清單', meta: { indent: 1 } });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 2,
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
    const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
    editable.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(onIndent).toHaveBeenCalledWith(2, -1);
  });

  it('TC-F4-03: 區塊根據 meta.indent 正確套用 paddingLeft 樣式', () => {
    const block = createMockBlock({ type: 'list', content: '縮排第 2 層', meta: { indent: 2 } });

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

    const blockItem = container.querySelector('.nraft-block-item') as HTMLElement;
    expect(blockItem).not.toBeNull();
    // indent = 2 -> 2 * 24px = 48px
    expect(blockItem.style.paddingLeft).toBe('48px');
  });

  it('TC-F4-04: 有序清單 (ordered) 區塊渲染正確序號標籤', () => {
    const block = createMockBlock({
      type: 'list',
      content: '有序清單第一項',
      meta: { ordered: true, orderIndex: 1 },
    });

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

    const bullet = container.querySelector('.nraft-block-item__list-bullet');
    expect(bullet).not.toBeNull();
    expect(bullet?.textContent).toContain('1.');
  });

  it('TC-F4-05: 待辦清單 (todo) 在縮排狀態下保留核取方塊與樣式', () => {
    const block = createMockBlock({
      type: 'todo',
      content: '縮排任務',
      meta: { indent: 1, checked: true },
    });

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

    const checkbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox).not.toBeNull();
    expect(checkbox.checked).toBe(true);

    const blockItem = container.querySelector('.nraft-block-item') as HTMLElement;
    expect(blockItem.style.paddingLeft).toBe('24px');
  });
});
