import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { BubbleToolbar } from '../../src/components/Editor/BubbleToolbar';
import { mountComponent, waitNextTick } from '../test_helpers';

describe('Tier 2 - F7 邊界: Bubble Toolbar 選取工具列極端情境 (Bubble Toolbar Edge Cases)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-F7-E01: 當 coords.x 極小時 (x < 100)，left 自動保底至至少 10px 防出界', () => {
    const { container, unmount } = mountComponent(
      h(BubbleToolbar, {
        coords: { x: 20, y: 150 }, // 20 - 100 = -80 -> 保底 10px
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const toolbar = container.querySelector('.nraft-bubble-toolbar') as HTMLElement;
    expect(toolbar.style.left).toBe('10px');
  });

  it('TC-F7-E02: 點擊刪除線按鈕正確呼叫 document.execCommand("strikeThrough")', () => {
    document.execCommand = vi.fn().mockReturnValue(true);
    const execSpy = vi.spyOn(document, 'execCommand');

    const { container, unmount } = mountComponent(
      h(BubbleToolbar, {
        coords: { x: 200, y: 200 },
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const strikeBtn = container.querySelector('button[aria-label*="刪除線"]') as HTMLButtonElement;
    strikeBtn.click();

    expect(execSpy).toHaveBeenCalledWith('strikeThrough', false, undefined);
    execSpy.mockRestore();
  });

  it('TC-F7-E03: 點擊螢光標示按鈕展開色票列並選黃色呼叫 document.execCommand("hiliteColor", false, "#fef08a")', async () => {
    document.execCommand = vi.fn().mockReturnValue(true);
    const execSpy = vi.spyOn(document, 'execCommand');

    const { container, unmount } = mountComponent(
      h(BubbleToolbar, {
        coords: { x: 200, y: 200 },
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const hiliteBtn = container.querySelector('button[data-testid="bubble-highlight-trigger"]') as HTMLButtonElement;
    hiliteBtn.click();
    await waitNextTick(20);
    const yellowSwatch = container.querySelector('button[data-testid="highlight-swatch-yellow"]') as HTMLButtonElement;
    yellowSwatch.click();

    expect(execSpy).toHaveBeenCalledWith('hiliteColor', false, '#fef08a');
    execSpy.mockRestore();
  });

  it('TC-F7-E04: 點擊超連結按鈕彈出 prompt，若使用者取消輸入則不執行 createLink', () => {
    document.execCommand = vi.fn().mockReturnValue(true);
    const execSpy = vi.spyOn(document, 'execCommand');
    window.prompt = vi.fn().mockReturnValue(null); // 取消輸入
    const promptSpy = vi.spyOn(window, 'prompt');

    const { container, unmount } = mountComponent(
      h(BubbleToolbar, {
        coords: { x: 200, y: 200 },
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const linkBtn = container.querySelector('button[aria-label*="超連結"]') as HTMLButtonElement;
    linkBtn.click();

    expect(promptSpy).toHaveBeenCalled();
    expect(execSpy).not.toHaveBeenCalledWith('createLink', false, expect.anything());

    promptSpy.mockRestore();
    execSpy.mockRestore();
  });

  it('TC-F7-E05: 點擊行內程式碼按鈕呼叫 insertHTML 插入 code 標籤', () => {
    document.execCommand = vi.fn().mockReturnValue(true);
    const execSpy = vi.spyOn(document, 'execCommand');

    const { container, unmount } = mountComponent(
      h(BubbleToolbar, {
        coords: { x: 200, y: 200 },
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const codeBtn = container.querySelector('button[aria-label*="行內程式碼"]') as HTMLButtonElement;
    codeBtn.click();

    expect(execSpy).toHaveBeenCalledWith('insertHTML', false, expect.stringContaining('<code>'));
    execSpy.mockRestore();
  });
});
