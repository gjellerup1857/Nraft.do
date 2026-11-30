import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { createMockBlock, mountComponent, getEditableElement } from '../test_helpers';

describe('Tier 2 - F1 邊界: Markdown 行首自動轉換極端情境 (Markdown Prefix Edge Cases)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-F1-E01: 行中間輸入 "# " 不觸發轉型，保留原正文內容', () => {
    const onUpdate = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '這是正文' });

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
    editable.innerText = '這是正文 # ';
    editable.dispatchEvent(new Event('input', { bubbles: true }));

    // 只能以普通文字更新，不應轉型為 heading
    expect(onUpdate).toHaveBeenCalledWith(0, '這是正文 # ');
  });

  it('TC-F1-E02: 行首只有 "#" 未敲空格時不提前觸發轉換', () => {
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
    editable.innerText = '#';
    editable.dispatchEvent(new Event('input', { bubbles: true }));

    expect(onUpdate).toHaveBeenCalledWith(0, '#');
  });

  it('TC-F1-E03: 支援中文全形標記 "＃ " 與 "【】 " 自動轉換', () => {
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

    // 全形 ＃
    editable.innerText = '＃ ';
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onUpdate).toHaveBeenCalledWith(0, '', expect.objectContaining({ level: 1 }), 'heading');

    // 全形 【】
    editable.innerText = '【】 ';
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onUpdate).toHaveBeenCalledWith(0, '', expect.objectContaining({ checked: false }), 'todo');
  });

  it('TC-F1-E04: 超過三級的標記 (如 "#### ") 不轉型，維持普通段落', () => {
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
    editable.innerText = '#### ';
    editable.dispatchEvent(new Event('input', { bubbles: true }));

    expect(onUpdate).toHaveBeenCalledWith(0, '#### ');
  });

  it('TC-F1-E05: 含有分行符號的代碼塊標記 ("```\\n") 正確轉換為代碼塊', () => {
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
    editable.innerText = '```\n';
    editable.dispatchEvent(new Event('input', { bubbles: true }));

    expect(onUpdate).toHaveBeenCalledWith(0, '', block.meta, 'code');
  });

  it('TC-F1-E06: 分隔線標記帶換行 ("---\\n") 正確轉換為 divider 區塊', () => {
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
    editable.innerText = '---\n';
    editable.dispatchEvent(new Event('input', { bubbles: true }));

    expect(onUpdate).toHaveBeenCalledWith(0, '', block.meta, 'divider');
  });
});
