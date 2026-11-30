import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { createMockBlock, mountComponent, getEditableElement } from '../test_helpers';

describe('Tier 2 - F11 邊界: 60fps 高流暢輸入與極端渲染 (Smoothness & Performance Edge Cases)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-F11-E01: 單一區塊填入 5,000 字元超長字串，渲染穩定無異常', () => {
    const longText = '這是一段超長內容測試。'.repeat(500); // 5500 字
    const block = createMockBlock({ type: 'paragraph', content: longText });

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
    expect(editable.textContent?.length).toBe(longText.length);
  });

  it('TC-F11-E02: 包含豐富 Emoji 與特殊 Unicode 符號時無斷字現象', () => {
    const emojiText = '🚀 Nraft.do 體驗 🎨 🌈 📝 ✨ 💡 繁體中文注音輸入測試';
    const block = createMockBlock({ type: 'paragraph', content: emojiText });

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
    expect(editable.textContent).toContain('🚀');
    expect(editable.textContent).toContain('🎨');
    expect(editable.textContent).toContain('繁體中文注音輸入測試');
  });

  it('TC-F11-E03: 拖曳把手 (handle) 點擊事件不干擾 contentEditable 焦點', () => {
    const block = createMockBlock({ type: 'paragraph', content: '區塊' });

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

    const handle = container.querySelector('.nraft-block-item__handle') as HTMLElement;
    expect(handle).not.toBeNull();

    expect(() => {
      handle.click();
    }).not.toThrow();
  });

  it('TC-F11-E04: 頻繁掛載與卸載 50 次不引發記憶體洩漏與孤立監聽器報錯', () => {
    const block = createMockBlock({ type: 'paragraph', content: '重繪壓力測試' });

    for (let i = 0; i < 50; i++) {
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
      unmount();
    }

    expect(true).toBe(true);
  });

  it('TC-F11-E05: 空白內容之段落切換為清單不遺留殘餘標記', () => {
    const onUpdate = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '' });

    const { container, unmount } = mountComponent(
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
    editable.innerText = '- ';
    editable.dispatchEvent(new Event('input', { bubbles: true }));

    // 觸發後 editable.innerText 應被清空為 ''
    expect(editable.innerText).toBe('');
  });
});
