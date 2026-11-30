import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { createMockBlock, mountComponent } from '../test_helpers';

describe('Tier 2 - F8 邊界: 富文本格式化極端情境 (Rich Text Formatting Edge Cases)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-F8-E01: 一行中含有多個 @ 與 [[ 標籤時均能完整解析', () => {
    const block = createMockBlock({
      type: 'paragraph',
      content: '參見 @[文檔A](doc-a) 與 @[文檔B](doc-b) 及 [[文檔C|doc-c]]',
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

    const chips = container.querySelectorAll('.nraft-mention-chip');
    expect(chips.length).toBe(3);
    expect(chips[0].getAttribute('data-doc-id')).toBe('doc-a');
    expect(chips[1].getAttribute('data-doc-id')).toBe('doc-b');
    expect(chips[2].getAttribute('data-doc-id')).toBe('doc-c');
  });

  it('TC-F8-E02: 含有未閉合的 @ 標記時安全渲染不崩潰', () => {
    const block = createMockBlock({
      type: 'paragraph',
      content: '這是一個未閉合的 @[未完成標籤 沒有括號結尾',
    });

    expect(() => {
      const { unmount } = mountComponent(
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
    }).not.toThrow();
  });

  it('TC-F8-E03: 支援區塊焦點裝飾樣式 (decoration: "focus")', () => {
    const block = createMockBlock({
      type: 'paragraph',
      content: '聚焦強調區塊',
      meta: { decoration: 'focus' },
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

    const item = container.querySelector('.nraft-block-item');
    expect(item?.classList.contains('nraft-block-item--decoration-focus')).toBe(true);
  });

  it('TC-F8-E04: 支援區塊獨立背景卡片裝飾樣式 (decoration: "block")', () => {
    const block = createMockBlock({
      type: 'paragraph',
      content: '卡片外觀區塊',
      meta: { decoration: 'block' },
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

    const item = container.querySelector('.nraft-block-item');
    expect(item?.classList.contains('nraft-block-item--decoration-block')).toBe(true);
  });

  it('TC-F8-E05: 支援內容層級縮放標記 (contentLevel: 2)', () => {
    const block = createMockBlock({
      type: 'paragraph',
      content: '小字級內容',
      meta: { contentLevel: 2 },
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

    const item = container.querySelector('.nraft-block-item');
    expect(item?.classList.contains('nraft-block-item--level-2')).toBe(true);
  });
});
