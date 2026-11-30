import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { SlashMenu } from '../../src/components/Editor/SlashMenu';
import { mountComponent, waitNextTick } from '../test_helpers';

describe('Tier 2 - F6 邊界: Slash Command 快捷選單極端情境 (Slash Menu Edge Cases)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-F6-E01: 當輸入不存在的關鍵字時，選單不渲染任何項目並返回 null', async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    const { container, unmount } = mountComponent(
      h(SlashMenu, {
        coords: { x: 100, y: 150 },
        query: 'xyznonexistent123',
        onSelect,
        onClose,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const menu = container.querySelector('.nraft-slash-menu');
    expect(menu).toBeNull();
  });

  it('TC-F6-E02: 首項按 ArrowUp 自動循環至最末項', async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    const { container, unmount } = mountComponent(
      h(SlashMenu, {
        coords: { x: 100, y: 150 },
        query: '',
        onSelect,
        onClose,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const items = container.querySelectorAll('.nraft-slash-menu__item');
    const totalCount = items.length;

    // 當前在第 0 項，按 ArrowUp 應循環到 totalCount - 1
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    await waitNextTick();

    const updatedItems = container.querySelectorAll('.nraft-slash-menu__item');
    expect(updatedItems[totalCount - 1].classList.contains('nraft-slash-menu__item--active')).toBe(true);
  });

  it('TC-F6-E03: 最末項按 ArrowDown 自動循環回第 0 項', async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    const { container, unmount } = mountComponent(
      h(SlashMenu, {
        coords: { x: 100, y: 150 },
        query: '',
        onSelect,
        onClose,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const items = container.querySelectorAll('.nraft-slash-menu__item');
    const totalCount = items.length;

    // 連續下移至最末項後再按一次
    for (let i = 0; i < totalCount; i++) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    }
    await waitNextTick();

    const updatedItems = container.querySelectorAll('.nraft-slash-menu__item');
    // 循環回到第 0 項
    expect(updatedItems[0].classList.contains('nraft-slash-menu__item--active')).toBe(true);
  });

  it('TC-F6-E04: 坐標過大時，left 樣式受到 window.innerWidth - 280 的邊界防禦約束', async () => {
    const { container, unmount } = mountComponent(
      h(SlashMenu, {
        coords: { x: 5000, y: 200 }, // 超大 x 坐標
        query: '',
        onSelect: vi.fn(),
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const menu = container.querySelector('.nraft-slash-menu') as HTMLElement;
    expect(menu).not.toBeNull();
    const leftVal = parseInt(menu.style.left);
    expect(leftVal).toBeLessThanOrEqual(window.innerWidth - 280);
  });

  it('TC-F6-E05: 中文關鍵字過濾支援 (如 "清單"、"卡片"、"標題")', async () => {
    const { container, unmount } = mountComponent(
      h(SlashMenu, {
        coords: { x: 100, y: 100 },
        query: '卡片',
        onSelect: vi.fn(),
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const items = container.querySelectorAll('.nraft-slash-menu__item');
    expect(items.length).toBeGreaterThanOrEqual(1);
    expect(items[0].textContent).toContain('卡片');
  });
});
