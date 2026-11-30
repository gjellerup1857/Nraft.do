import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { BubbleToolbar } from '../../src/components/Editor/BubbleToolbar';
import { mountComponent, waitNextTick } from '../test_helpers';

describe('Tier 1 - F7: Bubble Toolbar 選取工具列 (Bubble Toolbar)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-F7-01: 正確渲染 BubbleToolbar 並設定固定浮動坐標', () => {
    const onClose = vi.fn();
    const { container, unmount } = mountComponent(
      h(BubbleToolbar, {
        coords: { x: 250, y: 180 },
        onClose,
      })
    );
    unmountFn = unmount;

    const toolbar = container.querySelector('.nraft-bubble-toolbar') as HTMLElement;
    expect(toolbar).not.toBeNull();
    expect(toolbar.style.position).toBe('fixed');
    expect(toolbar.style.top).toBe('138px'); // 180 - 42
  });

  it('TC-F7-02: 完整包含螢光標示、粗體、斜體、刪除線、程式碼、連結與更多操作(底線)按鈕', () => {
    const { container, unmount } = mountComponent(
      h(BubbleToolbar, {
        coords: { x: 100, y: 100 },
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const buttons = container.querySelectorAll('button.bubble-btn');
    expect(buttons.length).toBe(6);

    const extButtons = container.querySelectorAll('button.bubble-btn-ext');
    expect(extButtons.length).toBe(4);

    const labels = Array.from(container.querySelectorAll('button')).map(
      (btn) => btn.getAttribute('aria-label') || ''
    );
    expect(labels.some((t) => t.includes('螢光標示'))).toBe(true);
    expect(labels.some((t) => t.includes('粗體'))).toBe(true);
    expect(labels.some((t) => t.includes('斜體'))).toBe(true);
    expect(labels.some((t) => t.includes('刪除線'))).toBe(true);
    expect(labels.some((t) => t.includes('行內程式碼'))).toBe(true);
    expect(labels.some((t) => t.includes('超連結'))).toBe(true);
    expect(labels.some((t) => t.includes('更多樣式'))).toBe(true);
  });

  it('TC-F7-03: 工具列在 mousedown 時阻止預設行為以防止丟失反白選取焦點', () => {
    const { container, unmount } = mountComponent(
      h(BubbleToolbar, {
        coords: { x: 100, y: 100 },
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const toolbar = container.querySelector('.nraft-bubble-toolbar') as HTMLElement;
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    toolbar.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
  });

  it('TC-F7-04: 點擊粗體按鈕呼叫 document.execCommand("bold")', () => {
    document.execCommand = vi.fn().mockReturnValue(true);
    const execSpy = vi.spyOn(document, 'execCommand');

    const { container, unmount } = mountComponent(
      h(BubbleToolbar, {
        coords: { x: 100, y: 100 },
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const boldBtn = container.querySelector('button[aria-label*="粗體"]') as HTMLButtonElement;
    boldBtn.click();

    expect(execSpy).toHaveBeenCalledWith('bold', false, undefined);
    execSpy.mockRestore();
  });

  it('TC-F7-05: 點擊斜體與更多樣式內的底線按鈕呼叫對應格式化命令', async () => {
    document.execCommand = vi.fn().mockReturnValue(true);
    const execSpy = vi.spyOn(document, 'execCommand');

    const { container, unmount } = mountComponent(
      h(BubbleToolbar, {
        coords: { x: 100, y: 100 },
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const italicBtn = container.querySelector('button[aria-label*="斜體"]') as HTMLButtonElement;
    italicBtn.click();
    expect(execSpy).toHaveBeenCalledWith('italic', false, undefined);

    const moreBtn = container.querySelector('button[data-testid="bubble-more-btn"]') as HTMLButtonElement;
    moreBtn.click();
    await waitNextTick(20);
    const underlineBtn = container.querySelector('button[aria-label*="底線"]') as HTMLButtonElement;
    underlineBtn.click();
    expect(execSpy).toHaveBeenCalledWith('underline', false, undefined);

    execSpy.mockRestore();
  });
});
