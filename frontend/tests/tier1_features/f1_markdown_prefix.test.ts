import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { createMockBlock, mountComponent, getEditableElement } from '../test_helpers';

describe('Tier 1 - F1: Markdown 行首自動轉換 (Markdown Prefix Triggering)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-F1-01: 輸入 "# " 自動轉換為一級大標題 (H1) 並清空觸發標記', () => {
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
    editable.innerText = '# ';
    editable.dispatchEvent(new Event('input', { bubbles: true }));

    expect(onUpdate).toHaveBeenCalledWith(0, '', expect.objectContaining({ level: 1 }), 'heading');
  });

  it('TC-F1-02: 輸入 "## " 與 "### " 分別轉換為二級與三級標題 (H2, H3)', () => {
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

    // H2
    editable.innerText = '## ';
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onUpdate).toHaveBeenCalledWith(0, '', expect.objectContaining({ level: 2 }), 'heading');

    // H3
    editable.innerText = '### ';
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onUpdate).toHaveBeenCalledWith(0, '', expect.objectContaining({ level: 3 }), 'heading');
  });

  it('TC-F1-03: 輸入 "- " 或 "* " 自動轉換為無序清單 (Bulleted List)', () => {
    const onUpdate = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 1,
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
    expect(onUpdate).toHaveBeenCalledWith(1, '', expect.objectContaining({ ordered: false }), 'list');

    editable.innerText = '* ';
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onUpdate).toHaveBeenCalledWith(1, '', expect.objectContaining({ ordered: false }), 'list');
  });

  it('TC-F1-04: 輸入 "1. " 自動轉換為有序編號清單 (Numbered List)', () => {
    const onUpdate = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 2,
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
    editable.innerText = '1. ';
    editable.dispatchEvent(new Event('input', { bubbles: true }));

    expect(onUpdate).toHaveBeenCalledWith(2, '', expect.objectContaining({ ordered: true }), 'list');
  });

  it('TC-F1-05: 輸入 "[] " 或 "[ ] " 切換為待辦清單 (Todo / Checklist)', () => {
    const onUpdate = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 3,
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
    editable.innerText = '[] ';
    editable.dispatchEvent(new Event('input', { bubbles: true }));

    expect(onUpdate).toHaveBeenCalledWith(3, '', expect.objectContaining({ checked: false }), 'todo');

    editable.innerText = '[ ] ';
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onUpdate).toHaveBeenCalledWith(3, '', expect.objectContaining({ checked: false }), 'todo');
  });

  it('TC-F1-06: 輸入 "> ", "```", "---" 分別切換為引言、代碼塊與分隔線', () => {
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

    // Quote
    editable.innerText = '> ';
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onUpdate).toHaveBeenCalledWith(0, '', block.meta, 'quote');

    // Code
    editable.innerText = '```';
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onUpdate).toHaveBeenCalledWith(0, '', block.meta, 'code');

    // Divider
    editable.innerText = '---';
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onUpdate).toHaveBeenCalledWith(0, '', block.meta, 'divider');
  });
});
