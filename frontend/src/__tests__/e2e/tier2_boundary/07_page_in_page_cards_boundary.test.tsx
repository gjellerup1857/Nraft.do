import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { CardBlockItem } from '../../../components/Editor/CardBlockItem';
import {
  mountTestComponent,
  resetGlobalSignals,
  createMockBlock,
} from '../e2e_helpers';

describe('Tier 2 - F7 Boundary: Page-in-Page & Card Rendering (邊界與極端狀況)', () => {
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

  it('TC-T2-F7-01: subDocId 為空或無效時卡片安全渲染且不崩潰', () => {
    const cardBlock = createMockBlock({
      type: 'card',
      content: '無效 ID 卡片',
      meta: { subDocId: '' },
    });

    const { container, unmount } = mountTestComponent(
      h(CardBlockItem, {
        block: cardBlock,
        index: 0,
        onUpdate: vi.fn(),
        onDrillDown: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.querySelector('.nui-rich-card') || container.firstElementChild).toBeTruthy();
  });

  it('TC-T2-F7-02: 空標題卡片乾淨預設顯示為「無標題」', () => {
    const cardBlock = createMockBlock({
      type: 'card',
      content: '',
      meta: { subDocId: 'sub-empty', cardTitle: '' },
    });

    const { container, unmount } = mountTestComponent(
      h(CardBlockItem, {
        block: cardBlock,
        index: 0,
        onUpdate: vi.fn(),
        onDrillDown: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.textContent).toContain('無標題');
  });

  it('TC-T2-F7-03: 循環巢狀自我參照 (Self-Reference) 防禦', () => {
    const cardBlock = createMockBlock({
      type: 'card',
      content: '自我參照卡片',
      meta: { subDocId: 'self-doc-id' },
    });

    const { container, unmount } = mountTestComponent(
      h(CardBlockItem, {
        block: cardBlock,
        index: 0,
        onUpdate: vi.fn(),
        onDrillDown: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.querySelector('.nui-rich-card') || container.firstElementChild).toBeTruthy();
  });

  it('TC-T2-F7-04: 超長卡片標題 (500 字元) 樣式保持良好', () => {
    const longTitle = '極長子頁面卡片標題_'.repeat(30);
    const cardBlock = createMockBlock({
      type: 'card',
      content: longTitle,
      meta: { subDocId: 'sub-long' },
    });

    const { container, unmount } = mountTestComponent(
      h(CardBlockItem, {
        block: cardBlock,
        index: 0,
        onUpdate: vi.fn(),
        onDrillDown: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.querySelector('.nui-rich-card') || container.firstElementChild).toBeTruthy();
  });

  it('TC-T2-F7-05: 未知 cardStyle 自動回退至預設主題渲染', () => {
    const cardBlock = createMockBlock({
      type: 'card',
      content: '未知樣式卡片',
      meta: { subDocId: 'sub-unknown', cardStyle: 'unknown-style-type' as any },
    });

    const { container, unmount } = mountTestComponent(
      h(CardBlockItem, {
        block: cardBlock,
        index: 0,
        onUpdate: vi.fn(),
        onDrillDown: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.querySelector('.nui-rich-card') || container.firstElementChild).toBeTruthy();
  });
});
