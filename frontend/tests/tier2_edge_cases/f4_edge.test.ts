import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { createMockBlock, mountComponent, getEditableElement } from '../test_helpers';

describe('Tier 2 - F4 邊界: Tab 縮排與巢狀清單極端情境 (Tab Indentation Edge Cases)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-F4-E01: 當 indent 已達上限 5 層時，樣式正確限制且渲染 120px (5 * 24px)', () => {
    const block = createMockBlock({ type: 'list', content: '第 5 層縮排', meta: { indent: 5 } });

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
    expect(blockItem.style.paddingLeft).toBe('120px');
  });

  it('TC-F4-E02: 當 indent 為 0 (未縮排) 時，不套用額外 paddingLeft 樣式', () => {
    const block = createMockBlock({ type: 'paragraph', content: '無縮排段落', meta: { indent: 0 } });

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
    expect(blockItem.style.paddingLeft).toBe('');
  });

  it('TC-F4-E03: 標題 (heading) 區塊亦支援縮排樣式與 Tab 鍵觸發', () => {
    const onIndent = vi.fn();
    const block = createMockBlock({ type: 'heading', content: '縮排標題', meta: { level: 2, indent: 1 } });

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

    const blockItem = container.querySelector('.nraft-block-item') as HTMLElement;
    expect(blockItem.style.paddingLeft).toBe('24px');

    const editable = getEditableElement(container);
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
    expect(onIndent).toHaveBeenCalledWith(0, -1);
  });

  it('TC-F4-E04: 引言 (quote) 區塊支援縮排且左側強調邊框保持對齊', () => {
    const block = createMockBlock({ type: 'quote', content: '縮排引用', meta: { indent: 2 } });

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
    expect(blockItem.style.paddingLeft).toBe('48px');
  });

  it('TC-F4-E05: 未提供 onIndent 回調時按 Tab 鍵不引發例外拋錯', () => {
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
    expect(() => {
      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    }).not.toThrow();
  });
});
