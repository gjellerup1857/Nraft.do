import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { BubbleToolbar } from '../../../components/Editor/BubbleToolbar';
import {
  mountTestComponent,
  resetGlobalSignals,
} from '../e2e_helpers';

describe('Tier 1 - F5: Bubble Toolbar & Inline Formatting (選取文字浮動工具列與行內樣式)', () => {
  let unmountFn: (() => void) | null = null;
  let execCommandSpy: any;

  beforeEach(() => {
    resetGlobalSignals();
    execCommandSpy = vi.spyOn(document, 'execCommand').mockImplementation(() => true);
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    execCommandSpy?.mockRestore();
  });

  it('TC-T1-F5-01: 浮動氣泡工具列渲染與指定坐標定位', () => {
    const { container, unmount } = mountTestComponent(
      h(BubbleToolbar, {
        coords: { x: 300, y: 150 },
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const toolbar = container.querySelector('.nraft-bubble-toolbar') as HTMLElement;
    expect(toolbar).toBeTruthy();
    expect(toolbar.style.position).toBe('fixed');
    expect(toolbar.style.top).toBe('108px'); // 150 - 42
  });

  it('TC-T1-F5-02: 點擊粗體按鈕觸發 execCommand("bold")', () => {
    const { container, unmount } = mountTestComponent(
      h(BubbleToolbar, {
        coords: { x: 200, y: 100 },
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const boldBtn = container.querySelector('[aria-label*="粗體"]') as HTMLButtonElement;
    expect(boldBtn).toBeTruthy();
    boldBtn.click();

    expect(execCommandSpy).toHaveBeenCalledWith('bold', false, undefined);
  });

  it('TC-T1-F5-03: 點擊斜體與更多樣式內的底線按鈕分別觸發 italic 與 underline', async () => {
    const { container, unmount } = mountTestComponent(
      h(BubbleToolbar, {
        coords: { x: 200, y: 100 },
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const italicBtn = container.querySelector('button[aria-label*="斜體"]') as HTMLButtonElement;
    italicBtn?.click();
    expect(execCommandSpy).toHaveBeenCalledWith('italic', false, undefined);

    const moreBtn = container.querySelector('button[data-testid="bubble-more-btn"]') as HTMLButtonElement;
    moreBtn?.click();
    await new Promise((r) => setTimeout(r, 20));
    const underlineBtn = container.querySelector('button[aria-label*="底線"]') as HTMLButtonElement;
    underlineBtn?.click();
    expect(execCommandSpy).toHaveBeenCalledWith('underline', false, undefined);
  });

  it('TC-T1-F5-04: 點擊螢光標示展開色票並選取奶油嫩黃套用高亮色彩', async () => {
    const { container, unmount } = mountTestComponent(
      h(BubbleToolbar, {
        coords: { x: 200, y: 100 },
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const hiliteBtn = container.querySelector('button[data-testid="bubble-highlight-trigger"]') as HTMLButtonElement;
    expect(hiliteBtn).toBeTruthy();
    hiliteBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    const yellowSwatch = container.querySelector('button[data-testid="highlight-swatch-yellow"]') as HTMLButtonElement;
    expect(yellowSwatch).toBeTruthy();
    yellowSwatch.click();

    expect(execCommandSpy).toHaveBeenCalledWith('hiliteColor', false, '#fef08a');
  });

  it('TC-T1-F5-05: 點擊超連結按鈕觸發輸入並建立連結', () => {
    const promptSpy = vi.spyOn(window, 'prompt').mockReturnValue('https://nraft.do');

    const { container, unmount } = mountTestComponent(
      h(BubbleToolbar, {
        coords: { x: 200, y: 100 },
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const linkBtn = container.querySelector('button[aria-label*="連結"]') as HTMLButtonElement;
    expect(linkBtn).toBeTruthy();
    linkBtn.click();

    expect(promptSpy).toHaveBeenCalled();
    expect(execCommandSpy).toHaveBeenCalledWith('createLink', false, 'https://nraft.do');

    promptSpy.mockRestore();
  });
});
