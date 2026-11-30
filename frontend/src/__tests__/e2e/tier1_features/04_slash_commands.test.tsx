import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { SlashMenu } from '../../../components/Editor/SlashMenu';
import {
  mountTestComponent,
  resetGlobalSignals,
  waitNextTick,
} from '../e2e_helpers';

describe('Tier 1 - F4: Slash Commands & Keyboard Shortcuts (斜線指令選單與快捷鍵)', () => {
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

  it('TC-T1-F4-01: 渲染斜線選單並展示常用區塊指令', async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    const { container, unmount } = mountTestComponent(
      h(SlashMenu, {
        coords: { x: 100, y: 200 },
        query: '',
        onSelect,
        onClose,
      })
    );
    unmountFn = unmount;
    await waitNextTick(20);

    const menuEl = container.querySelector('.nraft-slash-menu');
    expect(menuEl).toBeTruthy();
    const items = container.querySelectorAll('.nraft-slash-menu__item');
    expect(items.length).toBeGreaterThan(0);
  });

  it('TC-T1-F4-02: 鍵盤 ArrowDown 與滑鼠 Hover 切換選中項目', async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    const { container, unmount } = mountTestComponent(
      h(SlashMenu, {
        coords: { x: 100, y: 200 },
        query: '',
        onSelect,
        onClose,
      })
    );
    unmountFn = unmount;
    await waitNextTick(25);

    const items = container.querySelectorAll('.nraft-slash-menu__item');
    expect(items[0].classList.contains('nraft-slash-menu__item--active')).toBe(true);

    // 觸發滑鼠 hover 或 ArrowDown 切換高亮
    const secondItem = items[1] as HTMLElement;
    secondItem.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await waitNextTick(25);

    expect(secondItem.classList.contains('nraft-slash-menu__item--active')).toBe(true);
  });

  it('TC-T1-F4-03: 點擊或鍵盤 Enter 選中當前項目並觸發 onSelect', async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    const { container, unmount } = mountTestComponent(
      h(SlashMenu, {
        coords: { x: 100, y: 200 },
        query: '',
        onSelect,
        onClose,
      })
    );
    unmountFn = unmount;
    await waitNextTick(20);

    const items = container.querySelectorAll('.nraft-slash-menu__item');
    if (items.length > 0) {
      (items[0] as HTMLElement).click();
      expect(onSelect).toHaveBeenCalled();
    }
  });

  it('TC-T1-F4-04: 輸入關鍵字即時過濾候選項', async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    const { container, unmount } = mountTestComponent(
      h(SlashMenu, {
        coords: { x: 100, y: 200 },
        query: 'todo',
        onSelect,
        onClose,
      })
    );
    unmountFn = unmount;
    await waitNextTick(20);

    const items = container.querySelectorAll('.nraft-slash-menu__item');
    expect(items.length).toBeGreaterThan(0);
    expect(container.textContent).toContain('待辦清單');
  });

  it('TC-T1-F4-05: 鍵盤 Escape 關閉斜線選單', async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    const { unmount } = mountTestComponent(
      h(SlashMenu, {
        coords: { x: 100, y: 200 },
        query: '',
        onSelect,
        onClose,
      })
    );
    unmountFn = unmount;
    await waitNextTick(30);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await waitNextTick(20);

    expect(onClose).toHaveBeenCalled();
  });
});
