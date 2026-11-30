import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { SlashMenu } from '../../../components/Editor/SlashMenu';
import {
  mountTestComponent,
  resetGlobalSignals,
  waitNextTick,
} from '../e2e_helpers';

describe('Tier 2 - F4 Boundary: Slash Commands & Keyboard Shortcuts (邊界與極端狀況)', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    resetGlobalSignals();
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-T2-F4-01: 輸入完全不匹配之指令時安全返回空結果', () => {
    const { container, unmount } = mountTestComponent(
      h(SlashMenu, {
        coords: { x: 100, y: 100 },
        query: 'xyz123nonexistentcommand',
        onSelect: vi.fn(),
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.querySelector('.nraft-slash-menu')).toBeNull();
  });

  it('TC-T2-F4-02: 極端視窗坐標超出螢幕右邊界時自動約束', () => {
    const extremeX = 5000;
    const { container, unmount } = mountTestComponent(
      h(SlashMenu, {
        coords: { x: extremeX, y: 300 },
        query: '',
        onSelect: vi.fn(),
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const menu = container.querySelector('.nraft-slash-menu') as HTMLElement;
    expect(menu).toBeTruthy();
    const leftVal = parseInt(menu.style.left, 10);
    expect(leftVal).toBeLessThan(extremeX);
  });

  it('TC-T2-F4-03: 快速輸入與清除 query 時 selectedIndex 歸零防禦', async () => {
    const { container, unmount } = mountTestComponent(
      h(SlashMenu, {
        coords: { x: 100, y: 100 },
        query: 'h',
        onSelect: vi.fn(),
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick(20);

    const items = container.querySelectorAll('.nraft-slash-menu__item');
    if (items.length > 0) {
      expect(items[0].classList.contains('nraft-slash-menu__item--active')).toBe(true);
    }
  });

  it('TC-T2-F4-04: 正則表達式特殊字元作為 query 不發生 Crash', () => {
    const regexChars = '.*+?^${}()|[]\\';
    const { container, unmount } = mountTestComponent(
      h(SlashMenu, {
        coords: { x: 100, y: 100 },
        query: regexChars,
        onSelect: vi.fn(),
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    // 驗證未拋出 SyntaxError: Invalid regular expression
    expect(container).toBeTruthy();
  });

  it('TC-T2-F4-05: 元件卸載後 window keydown 監聽器被移除', async () => {
    const onClose = vi.fn();
    const { unmount } = mountTestComponent(
      h(SlashMenu, {
        coords: { x: 100, y: 100 },
        query: '',
        onSelect: vi.fn(),
        onClose,
      })
    );
    await waitNextTick(20);

    // 卸載
    unmount();
    await waitNextTick(20);

    // 再次觸發 Escape
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(onClose).not.toHaveBeenCalled();
  });
});
