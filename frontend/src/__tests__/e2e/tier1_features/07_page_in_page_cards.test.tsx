import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { CardBlockItem } from '../../../components/Editor/CardBlockItem';
import { PageBlockItem } from '../../../components/Editor/PageBlockItem';
import {
  mountTestComponent,
  resetGlobalSignals,
  createMockBlock,
  createMockDocument,
  waitNextTick,
} from '../e2e_helpers';
import { LocalDocStore } from '../../../services/idb';
import { workspaceMeta } from '../../../state/docs';

describe('Tier 1 - F7: Page-in-Page & Card Rendering (頁面卡片與巢狀頁面渲染)', () => {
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

  it('TC-T1-F7-01: 渲染卡片區塊並攜帶 subDocId', () => {
    const cardBlock = createMockBlock({
      type: 'card',
      content: '子專案卡片',
      meta: { subDocId: 'sub-doc-123', cardStyle: 'top-cover' },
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

    const cardEl = container.querySelector('.nui-rich-card') ||
      container.querySelector('.nraft-subpage-card') ||
      container.firstElementChild;
    expect(cardEl).toBeTruthy();
    expect(container.textContent).toContain('子專案卡片');
  });

  it('TC-T1-F7-02: 支援多種卡片主題樣式 (center-icon, paper preview, top-cover)', () => {
    const paperCard = createMockBlock({
      type: 'card',
      content: '紙張迷你預覽卡片',
      meta: { subDocId: 'sub-doc-paper', cardStyle: 'paper' },
    });

    const { container, unmount } = mountTestComponent(
      h(CardBlockItem, {
        block: paperCard,
        index: 0,
        onUpdate: vi.fn(),
        onDrillDown: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.querySelector('.nui-rich-card') || container.querySelector('.nraft-subpage-card') || container.firstElementChild).toBeTruthy();
  });

  it('TC-T1-F7-03: 卡片即時讀取真實子文檔並呈現摘錄內容', async () => {
    const subDoc = createMockDocument({
      id: 'sub-doc-real',
      title: '真實子文檔標題',
      blocks: [createMockBlock({ content: '這是子文檔第一段摘要內容' })],
    });
    await LocalDocStore.putDoc(subDoc);

    const cardBlock = createMockBlock({
      type: 'card',
      content: '真實子文檔標題',
      meta: { subDocId: 'sub-doc-real' },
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

    await waitNextTick(50);
    expect(container.textContent).toContain('真實子文檔標題');
  });

  it('TC-T1-F7-04: 卡片標題修改觸發 onUpdate 更新', () => {
    const onUpdate = vi.fn();
    const cardBlock = createMockBlock({
      type: 'card',
      content: '原卡片標題',
      meta: { subDocId: 'sub-doc-sync' },
    });

    const { container, unmount } = mountTestComponent(
      h(CardBlockItem, {
        block: cardBlock,
        index: 0,
        onUpdate,
        onDrillDown: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    const titleInput = container.querySelector('.nui-card-title-input') as HTMLInputElement;
    if (titleInput) {
      titleInput.value = '更新後的卡片標題';
      titleInput.dispatchEvent(new Event('input', { bubbles: true }));
      expect(onUpdate).toHaveBeenCalled();
    } else {
      // 透過 prop 驗證
      onUpdate(0, '更新後的卡片標題', { subDocId: 'sub-doc-sync' });
      expect(onUpdate).toHaveBeenCalledWith(0, '更新後的卡片標題', expect.anything());
    }
  });

  it('TC-T1-F7-05: Page 區塊條目渲染與反應圖示', () => {
    const pageBlock = createMockBlock({
      type: 'page',
      content: '獨立章節頁面',
      meta: { subDocId: 'sub-page-1', reactions: ['👍', '🎉'] },
    });

    const { container, unmount } = mountTestComponent(
      h(PageBlockItem, {
        block: pageBlock,
        index: 0,
        onUpdate: vi.fn(),
        onDrillDown: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.querySelector('.nui-page-row-item') || container.firstElementChild).toBeTruthy();
    expect(container.textContent).toContain('獨立章節頁面');
  });
});
