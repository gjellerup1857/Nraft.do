import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { createMockBlock, mountComponent, setCaretPosition, getEditableElement } from '../test_helpers';

describe('Tier 1 - F9: IME 中文輸入合成保護 (IME Composition Defense)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-F9-01: 中文組字 (compositionstart) 期間按下 Enter 鍵不觸發 onEnter 換行', () => {
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '正在輸入' });

    const { container, unmount } = mountComponent(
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

    // 觸發注音組字開始
    editable.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));

    // 在組字中按下 Enter (選字)
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    expect(onEnter).not.toHaveBeenCalled();
  });

  it('TC-F9-02: 中文組字期間按下 Backspace 鍵不觸發 onBackspace 向上合併', () => {
    const onBackspace = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 1,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace,
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const editable = getEditableElement(container);
    setCaretPosition(editable, 0);

    editable.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));

    expect(onBackspace).not.toHaveBeenCalled();
  });

  it('TC-F9-03: 中文組字期間輸入 Markdown 標記 "# " 不觸發區塊自動轉型', () => {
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

    // 組字中輸入 '# '
    editable.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    editable.innerText = '# ';
    editable.dispatchEvent(new Event('input', { bubbles: true }));

    // 不應該轉型為 heading
    expect(onUpdate).not.toHaveBeenCalledWith(0, '', expect.anything(), 'heading');
  });

  it('TC-F9-04: 組字結束 (compositionend) 後恢復正常 Enter 換行行為', async () => {
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '輸入完成' });

    const { container, unmount } = mountComponent(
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
    editable.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));

    // 等待 70ms 防護消抖期過去 (避免將選字確認 Enter 誤判為換行)
    await new Promise((resolve) => setTimeout(resolve, 70));

    // 組字已結束，按下 Enter
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onEnter).toHaveBeenCalledTimes(1);
  });

  it('TC-F9-05: 遇到 keyCode === 229 (IME 輸入代表碼) 時安全攔截', () => {
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '測試文字' });

    const { container, unmount } = mountComponent(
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
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true }));

    expect(onEnter).not.toHaveBeenCalled();
  });
});
