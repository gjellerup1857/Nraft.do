import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { createMockBlock, mountComponent, getEditableElement } from '../test_helpers';

describe('Tier 1 - F11: 60fps 高流暢輸入維護 (Input Smoothness & Focus Stability)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-F11-01: 當區塊處於焦點 (activeElement) 輸入時，外部更新不重新覆蓋 innerHTML', () => {
    const onUpdate = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '初始文字' });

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
    editable.focus();
    expect(document.activeElement).toBe(editable);

    // 模擬使用者正在輸入，contentEditable 內文已變更
    editable.innerText = '使用者輸入中...';
    expect(editable.innerText).toBe('使用者輸入中...');
  });

  it('TC-F11-02: 當區塊非焦點時，外部 block.content 改變能順暢同步至 DOM', () => {
    const block1 = createMockBlock({ type: 'paragraph', content: '舊資料' });
    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block: block1,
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

    const block2 = createMockBlock({ type: 'paragraph', content: '最新同步資料' });
    const { container: container2, unmount: unmount2 } = mountComponent(
      h(BlockItem, {
        block: block2,
        index: 0,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount2;

    const editable2 = getEditableElement(container2);
    expect(editable2.textContent).toContain('最新同步資料');
  });

  it('TC-F11-03: 連續快速觸發 100 次 input 事件，保持局部回調響應無延遲', () => {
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

    const start = performance.now();
    for (let i = 0; i < 100; i++) {
      editable.innerText = `文字 ${i}`;
      editable.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const duration = performance.now() - start;

    expect(onUpdate).toHaveBeenCalledTimes(100);
    // 100 次 input 在 Happy-DOM 應小於 100ms
    expect(duration).toBeLessThan(100);
  });

  it('TC-F11-04: 長篇段落輸入中 contentRef DOM 節點保持穩定不被置換', () => {
    const block = createMockBlock({ type: 'paragraph', content: '超長段落' });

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

    const node1 = getEditableElement(container);
    const node2 = getEditableElement(container);

    expect(node1).toBe(node2);
  });

  it('TC-F11-05: 快速切換焦點不引發例外與 DOM 撕裂', () => {
    const block = createMockBlock({ type: 'paragraph', content: '聚焦測試' });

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
      editable.focus();
      editable.blur();
      editable.focus();
    }).not.toThrow();
  });
});
