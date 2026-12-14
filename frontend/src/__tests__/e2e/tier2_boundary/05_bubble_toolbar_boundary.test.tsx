import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { BubbleToolbar } from '../../../components/Editor/BubbleToolbar';
import {
  mountTestComponent,
  resetGlobalSignals,
} from '../e2e_helpers';

describe('Tier 2 - F5 Boundary: Bubble Toolbar & Inline Formatting (邊界與極端狀況)', () => {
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

  it('TC-T2-F5-01: 視窗極端最左側 (x < 100) 時 left 自動保底 10px', () => {
    const { container, unmount } = mountTestComponent(
      h(BubbleToolbar, {
        coords: { x: 20, y: 100 },
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const toolbar = container.querySelector('.nraft-bubble-toolbar') as HTMLElement;
    expect(toolbar.style.left).toBe('10px');
  });

  it('TC-T2-F5-02: 視窗近頂端 (y = 10) 時自動翻轉至選區下方且 top >= 56px 不產生負值', () => {
    const { container, unmount } = mountTestComponent(
      h(BubbleToolbar, {
        coords: { x: 200, y: 10 },
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const toolbar = container.querySelector('.nraft-bubble-toolbar') as HTMLElement;
    const topPx = parseInt(toolbar.style.top, 10);
    expect(topPx).toBeGreaterThanOrEqual(56);
    expect(topPx).toBeGreaterThan(10);
    expect(toolbar.style.top).toBe('56px');
  });

  it('TC-T2-F5-03: 超連結取消輸入 (prompt 返回 null) 不執行 createLink', () => {
    const promptSpy = vi.spyOn(window, 'prompt').mockReturnValue(null);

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

    expect(execCommandSpy).not.toHaveBeenCalledWith('createLink', false, expect.anything());
    promptSpy.mockRestore();
  });

  it('TC-T2-F5-04: 連續快速點擊多種格式按鈕不發生錯誤', () => {
    const { container, unmount } = mountTestComponent(
      h(BubbleToolbar, {
        coords: { x: 200, y: 100 },
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const buttons = container.querySelectorAll('.bubble-btn');
    buttons.forEach((btn) => {
      (btn as HTMLButtonElement).click();
    });

    expect(execCommandSpy).toHaveBeenCalled();
  });

  it('TC-T2-F5-05: onMouseDown 呼叫 preventDefault 防止選取焦點丟失', () => {
    const { container, unmount } = mountTestComponent(
      h(BubbleToolbar, {
        coords: { x: 200, y: 100 },
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const toolbar = container.querySelector('.nraft-bubble-toolbar') as HTMLElement;
    const evt = new MouseEvent('mousedown', { cancelable: true });
    const preventSpy = vi.spyOn(evt, 'preventDefault');

    toolbar.dispatchEvent(evt);
    expect(preventSpy).toHaveBeenCalled();
  });
});
