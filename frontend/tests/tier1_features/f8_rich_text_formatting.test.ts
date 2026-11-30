import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { createMockBlock, mountComponent } from '../test_helpers';

describe('Tier 1 - F8: 富文本格式化與快捷鍵 (Rich Text Formatting & Hotkeys)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-F8-01: 正確將 @[文件名稱](doc-id) 解析為可點擊之 mention chip', () => {
    const onDocLinkClick = vi.fn();
    const block = createMockBlock({
      type: 'paragraph',
      content: '請參閱 @[產品規格書](doc-prd-123) 內容',
    });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick,
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const chip = container.querySelector('.nraft-mention-chip');
    expect(chip).not.toBeNull();
    expect(chip?.getAttribute('data-doc-id')).toBe('doc-prd-123');
    expect(chip?.textContent).toContain('@產品規格書');
  });

  it('TC-F8-02: 正確將 [[雙向連結|doc-id]] 解析為關聯 chip', () => {
    const block = createMockBlock({
      type: 'paragraph',
      content: '關聯檔案：[[架構設計|doc-arch-999]]',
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

    const chip = container.querySelector('.nraft-mention-chip');
    expect(chip).not.toBeNull();
    expect(chip?.getAttribute('data-doc-id')).toBe('doc-arch-999');
  });

  it('TC-F8-03: 點擊 mention chip 觸發 onDocLinkClick 並傳遞正確 docId', () => {
    const onDocLinkClick = vi.fn();
    const block = createMockBlock({
      type: 'paragraph',
      content: '點擊 @[會議紀錄](doc-meet-456)',
    });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick,
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const chip = container.querySelector('.nraft-mention-chip') as HTMLElement;
    expect(chip).not.toBeNull();
    chip.click();

    expect(onDocLinkClick).toHaveBeenCalledWith('doc-meet-456');
  });

  it('TC-F8-04: 區塊正確套用 color 與 bgColor 樣式', () => {
    const block = createMockBlock({
      type: 'paragraph',
      content: '帶色彩段落',
      meta: {
        color: '#dc2626',
        bgColor: '#fee2e2',
      },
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

    const blockItem = container.querySelector('.nraft-block-item') as HTMLElement;
    expect(blockItem.style.color).toBe('#dc2626');
    expect(blockItem.style.backgroundColor).toBe('#fee2e2');
  });

  it('TC-F8-05: 區塊正確套用文字對齊樣式 (align)', () => {
    const block = createMockBlock({
      type: 'paragraph',
      content: '置中文字',
      meta: {
        align: 'center',
      },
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

    const blockItem = container.querySelector('.nraft-block-item') as HTMLElement;
    expect(blockItem.style.textAlign).toBe('center');
  });
});
