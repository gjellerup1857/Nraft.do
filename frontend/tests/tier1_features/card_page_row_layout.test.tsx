import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { h } from 'preact';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import {
  normalizeBlockRows,
  findBlockRowRange,
  canDropCardBeside,
  moveBlockWithRowLayout,
  getEditorRenderUnits,
} from '../../src/utils/cardRowLayout';
import { createMockBlock, createMockDocument, mountComponent, waitNextTick } from '../test_helpers';
import { LocalDocStore } from '../../src/services/idb';

describe('卡片與頁面橫向並排拖曳與上限控制 (Card & Page Row Layout)', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(null);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    vi.restoreAllMocks();
  });

  it('TC-CARD-ROW-01: 卡片與頁面可透過 left/right 混合並列為 2 欄與 3 欄', () => {
    const c1 = createMockBlock({ id: 'c1', type: 'card', content: '卡片 1', meta: { subDocId: 'd1' } });
    const p1 = createMockBlock({ id: 'p1', type: 'page', content: '頁面 1', meta: { subDocId: 'd2' } });
    const c2 = createMockBlock({ id: 'c2', type: 'card', content: '卡片 2', meta: { subDocId: 'd3' } });

    // 1. 將 p1 拖至 c1 右側 -> 形成 2 欄並排
    const step1 = moveBlockWithRowLayout([c1, p1, c2], 1, 0, 'right');
    expect(step1.map((b) => b.id)).toEqual(['c1', 'p1', 'c2']);
    expect(step1[0].meta?.rowGroupId).toBeTruthy();
    expect(step1[1].meta?.rowGroupId).toBe(step1[0].meta?.rowGroupId);
    expect(step1[2].meta?.rowGroupId).toBeUndefined();

    // 2. 再將 c2 拖至 c1 左側 -> 形成 3 欄並排 [c2, c1, p1]
    const step2 = moveBlockWithRowLayout(step1, 2, 0, 'left');
    expect(step2.map((b) => b.id)).toEqual(['c2', 'c1', 'p1']);
    const groupId = step2[0].meta?.rowGroupId;
    expect(groupId).toBeTruthy();
    expect(step2[1].meta?.rowGroupId).toBe(groupId);
    expect(step2[2].meta?.rowGroupId).toBe(groupId);
  });

  it('TC-CARD-ROW-02: 一排嚴格上限 3 個；已滿 3 個時禁止第 4 個左右加入，但允許同排 3 個互調順序', () => {
    const c1 = createMockBlock({ id: 'c1', type: 'card', meta: { rowGroupId: 'row-x' } });
    const p1 = createMockBlock({ id: 'p1', type: 'page', meta: { rowGroupId: 'row-x' } });
    const c2 = createMockBlock({ id: 'c2', type: 'card', meta: { rowGroupId: 'row-x' } });
    const p2 = createMockBlock({ id: 'p2', type: 'page', meta: { subDocId: 'd4' } });

    const list = [c1, p1, c2, p2];

    // 排外第 4 個禁止 left / right 加入 row-x
    expect(canDropCardBeside(list, 3, 0)).toBe(false);
    expect(canDropCardBeside(list, 3, 1)).toBe(false);
    expect(canDropCardBeside(list, 3, 2)).toBe(false);
    expect(moveBlockWithRowLayout(list, 3, 1, 'right')).toBe(list);

    // 排內項目互相換順序則必須允許（例如把 c2(2) 移至 c1(0) 左側）
    expect(canDropCardBeside(list, 2, 0)).toBe(true);
    const reordered = moveBlockWithRowLayout(list, 2, 0, 'left');
    expect(reordered.map((b) => b.id)).toEqual(['c2', 'c1', 'p1', 'p2']);
    expect(reordered[0].meta?.rowGroupId).toBe('row-x');
    expect(reordered[1].meta?.rowGroupId).toBe('row-x');
    expect(reordered[2].meta?.rowGroupId).toBe('row-x');
    expect(reordered[3].meta?.rowGroupId).toBeUndefined();
  });

  it('TC-CARD-ROW-03: 將並排群組中的卡片拖至上/下方拆行，自動清除該卡與孤單剩餘項的 rowGroupId', () => {
    const c1 = createMockBlock({ id: 'c1', type: 'card', meta: { rowGroupId: 'row-a' } });
    const p1 = createMockBlock({ id: 'p1', type: 'page', meta: { rowGroupId: 'row-a' } });
    const para = createMockBlock({ id: 'para', type: 'paragraph', content: '後續段落' });

    // 把左邊的 c1 拖到該排下方 ('after')，即使滑鼠在 c1 下緣 (toIdx=0, after) 也須精確插到整排之後、且在 para 之前
    const splitAfter = moveBlockWithRowLayout([c1, p1, para], 0, 0, 'after');
    expect(splitAfter.map((b) => b.id)).toEqual(['p1', 'c1', 'para']);
    expect(splitAfter[0].meta?.rowGroupId).toBeUndefined();
    expect(splitAfter[1].meta?.rowGroupId).toBeUndefined();
  });

  it('TC-CARD-ROW-04: 普通段落拖到並排群組時絕不插進並排中間，對齊整排邊界且無法左右並排', () => {
    const c1 = createMockBlock({ id: 'c1', type: 'card', meta: { rowGroupId: 'row-1' } });
    const c2 = createMockBlock({ id: 'c2', type: 'card', meta: { rowGroupId: 'row-1' } });
    const p = createMockBlock({ id: 'p1', type: 'paragraph', content: '普通文字' });

    // 普通段落禁止 left / right 塞入卡片排
    expect(canDropCardBeside([c1, c2, p], 2, 0)).toBe(false);

    // 把 p 拖到左卡 c1 (idx 0) 的 after -> 必須跳過 c2 插到整排之後，還是保持 [c1, c2, p]（不拆斷 row-1）
    const droppedOnLeftCellAfter = moveBlockWithRowLayout([c1, c2, p], 2, 0, 'after');
    expect(droppedOnLeftCellAfter.map((b) => b.id)).toEqual(['c1', 'c2', 'p1']);
    expect(droppedOnLeftCellAfter[0].meta?.rowGroupId).toBe('row-1');
    expect(droppedOnLeftCellAfter[1].meta?.rowGroupId).toBe('row-1');

    // 把 p 拖到右卡 c2 (idx 1) 的 before -> 必須跳過 c1 插到整排最前面 [p, c1, c2]
    const droppedOnRightCellBefore = moveBlockWithRowLayout([c1, c2, p], 2, 1, 'before');
    expect(droppedOnRightCellBefore.map((b) => b.id)).toEqual(['p1', 'c1', 'c2']);
    expect(droppedOnRightCellBefore[1].meta?.rowGroupId).toBe('row-1');
    expect(droppedOnRightCellBefore[2].meta?.rowGroupId).toBe('row-1');
  });

  it('TC-CARD-ROW-05: normalizeBlockRows 清除非卡/頁、非連續切段、超上限 3 筆切分及孤立群組 ID', () => {
    const dirty: any[] = [
      createMockBlock({ id: 'p-bad', type: 'paragraph', meta: { rowGroupId: 'bad-row' } }),
      createMockBlock({ id: 'c1', type: 'card', meta: { rowGroupId: 'row-big' } }),
      createMockBlock({ id: 'c2', type: 'page', meta: { rowGroupId: 'row-big' } }),
      createMockBlock({ id: 'c3', type: 'card', meta: { rowGroupId: 'row-big' } }),
      createMockBlock({ id: 'c4', type: 'page', meta: { rowGroupId: 'row-big' } }), // 超出第 4 個 -> 單獨剩 1 個應清除
      createMockBlock({ id: 'c5', type: 'card', meta: { rowGroupId: 'row-alone' } }),
    ];

    const normalized = normalizeBlockRows(dirty);
    expect(normalized[0].meta?.rowGroupId).toBeUndefined();
    expect(normalized[1].meta?.rowGroupId).toBe('row-big');
    expect(normalized[2].meta?.rowGroupId).toBe('row-big');
    expect(normalized[3].meta?.rowGroupId).toBe('row-big');
    expect(normalized[4].meta?.rowGroupId).toBeUndefined();
    expect(normalized[5].meta?.rowGroupId).toBeUndefined();

    const units = getEditorRenderUnits(normalized, new Set());
    expect(units.length).toBe(4); // p-bad + [c1,c2,c3] + [c4] + [c5]
    expect(units[1].kind).toBe('card-row');
    if (units[1].kind === 'card-row') {
      expect(units[1].items.length).toBe(3);
    }
  });

  it('TC-CARD-ROW-06 & 07 & 08 & 09: BlockEditor 完整 DOM 拖曳並排 (2 欄 -> 3 欄 -> 第 4 個阻擋並排 -> 拆行) 並觸發持久化', async () => {
    let latestSavedDoc: any = null;
    const doc = createMockDocument({
      blocks: [
        createMockBlock({ id: 'blk-c1', type: 'card', content: '卡一', meta: { subDocId: 's1', cardTitle: '卡一' } }),
        createMockBlock({ id: 'blk-p1', type: 'page', content: '頁一', meta: { subDocId: 's2', cardTitle: '頁一' } }),
        createMockBlock({ id: 'blk-c2', type: 'card', content: '卡二', meta: { subDocId: 's3', cardTitle: '卡二' } }),
        createMockBlock({ id: 'blk-p2', type: 'page', content: '頁二', meta: { subDocId: 's4', cardTitle: '頁二' } }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        onSave: (d) => {
          latestSavedDoc = d;
        },
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick(40);

    const mockRect = (el: Element, rect: { left: number; top: number; width: number; height: number }) => {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        ...rect,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height,
        x: rect.left,
        y: rect.top,
        toJSON: () => {},
      } as DOMRect);
    };

    const dragItemToCell = async (fromIdx: number, toIdx: number, relXRatio: number, relYRatio: number) => {
      const cells = container.querySelectorAll('.nraft-block-row');
      const fromCell = cells[fromIdx] as HTMLElement;
      const toCell = cells[toIdx] as HTMLElement;
      const fromHandle = fromCell.querySelector('.nui-block-handle-btn') as HTMLElement;

      const dragStartEvt = new Event('dragstart', { bubbles: true }) as any;
      dragStartEvt.dataTransfer = { setData: vi.fn(), effectAllowed: '' };
      fromHandle.dispatchEvent(dragStartEvt);
      await waitNextTick(15);

      const box = { left: 100, top: 200, width: 300, height: 120 };
      mockRect(toCell, box);
      if (toCell.parentElement) {
        mockRect(toCell.parentElement, { left: 100, top: 200, width: 620, height: 120 });
      }

      const dragOverEvt = new MouseEvent('dragover', { bubbles: true, cancelable: true }) as any;
      dragOverEvt.clientX = box.left + box.width * relXRatio;
      dragOverEvt.clientY = box.top + box.height * relYRatio;
      dragOverEvt.dataTransfer = { dropEffect: '' };
      toCell.dispatchEvent(dragOverEvt);
      await waitNextTick(15);
      return { toCell };
    };

    // 1. 拖曳頁一 (index 1) 至 卡一 (index 0) 右側 -> 顯示垂直線並合併成 2 欄
    const { toCell: cellAfterOver1 } = await dragItemToCell(1, 0, 0.85, 0.5);
    expect(container.querySelector('.nui-drop-indicator--right')).toBeTruthy();

    cellAfterOver1.dispatchEvent(new MouseEvent('drop', { bubbles: true, cancelable: true }));
    await waitNextTick(40);

    const rowCols2 = container.querySelectorAll('.nui-block-card-row--cols-2');
    expect(rowCols2.length).toBe(1);
    expect(rowCols2[0].querySelectorAll('.nraft-block-row').length).toBe(2);
    expect(rowCols2[0].classList.contains('nui-block-card-row--multi')).toBe(true);

    // 2. 拖曳 卡二 (index 2) 至 頁一 (index 1) 右側 -> 升級為 3 欄並排
    const { toCell: cellAfterOver2 } = await dragItemToCell(2, 1, 0.85, 0.5);
    expect(container.querySelector('.nui-drop-indicator--right')).toBeTruthy();
    cellAfterOver2.dispatchEvent(new MouseEvent('drop', { bubbles: true, cancelable: true }));
    await waitNextTick(40);

    const rowCols3 = container.querySelectorAll('.nui-block-card-row--cols-3');
    expect(rowCols3.length).toBe(1);
    expect(rowCols3[0].querySelectorAll('.nraft-block-row').length).toBe(3);

    // 3. 嘗試拖曳第 4 個 頁二 (index 3) 到已滿 3 個的排中項 (index 1) 右側中段 -> 不得出現左右線，必須改出水平線並放於該排下方
    const { toCell: cellOverFull } = await dragItemToCell(3, 1, 0.85, 0.6);
    expect(container.querySelector('.nui-drop-indicator--left')).toBeFalsy();
    expect(container.querySelector('.nui-drop-indicator--right')).toBeFalsy();
    expect(container.querySelector('.nui-drop-indicator--after')).toBeTruthy();
    cellOverFull.dispatchEvent(new MouseEvent('drop', { bubbles: true, cancelable: true }));
    await waitNextTick(40);

    // 仍維持一排上限 3 個 + 下方獨立 1 個
    expect(container.querySelectorAll('.nui-block-card-row--cols-3').length).toBe(1);
    expect(container.querySelectorAll('.nui-block-card-row--cols-1').length).toBe(1);

    // 4. 驗證拖曳拆行：把 3 欄中的 index 0 拖到整排下緣 (relY = 0.9) -> 應顯示跨排橫線且拆出變回 2 欄 + 獨立 1 欄 + 獨立 1 欄
    const { toCell: cellSplit } = await dragItemToCell(0, 0, 0.5, 0.9);
    expect(container.querySelector('.nui-drop-indicator--row.nui-drop-indicator--after')).toBeTruthy();
    cellSplit.dispatchEvent(new MouseEvent('drop', { bubbles: true, cancelable: true }));
    await waitNextTick(600);

    expect(container.querySelectorAll('.nui-block-card-row--cols-2').length).toBe(1);
    expect(container.querySelectorAll('.nui-block-card-row--cols-1').length).toBe(2);

    // 驗證最終真實持久化傳出的 blocks 資料完全一致且含共用 rowGroupId
    expect(latestSavedDoc).not.toBeNull();
    const savedBlocks = latestSavedDoc.blocks;
    expect(savedBlocks[0].meta?.rowGroupId).toBeTruthy();
    expect(savedBlocks[1].meta?.rowGroupId).toBe(savedBlocks[0].meta?.rowGroupId);
    expect(savedBlocks[2].meta?.rowGroupId).toBeUndefined();
    expect(savedBlocks[3].meta?.rowGroupId).toBeUndefined();
  });

  it('TC-CARD-ROW-10: 在並排卡片上刪除單卡自動解除孤立群組；在並排左側卡上透過右鍵選單「在下方插入」段落不劈斷群組', async () => {
    let latestSavedDoc: any = null;
    const doc = createMockDocument({
      blocks: [
        createMockBlock({ id: 'c1', type: 'card', content: '卡一', meta: { subDocId: 's1', rowGroupId: 'r-init' } }),
        createMockBlock({ id: 'p1', type: 'page', content: '頁一', meta: { subDocId: 's2', rowGroupId: 'r-init' } }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        onSave: (d) => {
          latestSavedDoc = d;
        },
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick(40);

    // 初始應為 2 欄
    expect(container.querySelectorAll('.nui-block-card-row--cols-2').length).toBe(1);

    // 點擊左邊卡片的 6 點把手打開 BlockContextMenu
    const firstHandle = container.querySelectorAll('.nui-block-handle-btn')[0] as HTMLElement;
    firstHandle.click();
    await waitNextTick(20);

    const menuItems = Array.from(document.querySelectorAll('.nui-block-context-menu__item'));
    const insertBelowItem = menuItems.find((el) => el.textContent?.includes('在下方插入')) as HTMLElement;
    expect(insertBelowItem).toBeTruthy();
    insertBelowItem.click();
    await waitNextTick(600);

    // 確認「在下方插入」是插入到整個並排群組 (index 2)，而不是卡在 c1 和 p1 中間！
    expect(container.querySelectorAll('.nui-block-card-row--cols-2').length).toBe(1);
    expect(latestSavedDoc.blocks.map((b: any) => b.type)).toEqual(['card', 'page', 'paragraph']);

    // 驗證範圍計算本身也是連續的
    expect(findBlockRowRange(latestSavedDoc.blocks, 0)).toEqual({ start: 0, end: 1, rowGroupId: 'r-init' });

    // 再刪除其中一張卡片 (透過左卡右上角 ✕ 取消卡片化按鈕 unwrap -> 轉回 paragraph)
    const unwrapBtn = container.querySelector('.nraft-subpage-card__action-btn[title="取消卡片化，還原為段落文字"]') as HTMLElement;
    expect(unwrapBtn).toBeTruthy();
    unwrapBtn.click();
    await waitNextTick(600);

    // 剩餘頁面應解除孤兒 rowGroupId 並恢復單欄
    expect(container.querySelectorAll('.nui-block-card-row--cols-2').length).toBe(0);
    expect(latestSavedDoc.blocks[0].meta?.rowGroupId).toBeUndefined();
    expect(latestSavedDoc.blocks[1].meta?.rowGroupId).toBeUndefined();
  });

  it('TC-CARD-ROW-11: 支援直接拖曳整張卡片外殼、同排內拖曳調換順序與卡片頁面互轉保留同排', async () => {
    let latestSavedDoc: any = null;
    const doc = createMockDocument({
      blocks: [
        createMockBlock({ id: 'c1', type: 'card', content: '卡一', meta: { subDocId: 's1', rowGroupId: 'r-mix' } }),
        createMockBlock({ id: 'p1', type: 'page', content: '頁一', meta: { subDocId: 's2', rowGroupId: 'r-mix' } }),
        createMockBlock({ id: 'c2', type: 'card', content: '卡二', meta: { subDocId: 's3', rowGroupId: 'r-mix' } }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        onSave: (d) => {
          latestSavedDoc = d;
        },
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick(40);

    // 1. 先透過 ContextMenu 將第 2 張「頁一」轉換為「卡片」，應依然保留在 3 欄並排中
    const pageHandle = container.querySelectorAll('.nui-block-handle-btn')[1] as HTMLElement;
    pageHandle.click();
    await waitNextTick(20);
    const convertBtn = Array.from(document.querySelectorAll('.nui-block-context-menu__item')).find((el) =>
      el.textContent?.includes('轉換為卡片')
    ) as HTMLElement;
    expect(convertBtn).toBeTruthy();
    convertBtn.click();
    await waitNextTick(30);
    expect(container.querySelectorAll('.nui-block-card-row--cols-3').length).toBe(1);

    // 2. 直接從第 3 張卡片外殼 (.nraft-block-item--card-wrapper) 起拖，移至第 1 張左側 (relX = 0.15)
    const wrappers = container.querySelectorAll('.nraft-block-item--card-wrapper');
    expect(wrappers.length).toBe(3);
    const dragCardEl = wrappers[2] as HTMLElement;
    const cells = container.querySelectorAll('.nraft-block-row');
    const firstCell = cells[0] as HTMLElement;

    const dragStartEvt = new Event('dragstart', { bubbles: true }) as any;
    dragStartEvt.dataTransfer = { setData: vi.fn(), setDragImage: vi.fn(), effectAllowed: '' };
    dragCardEl.dispatchEvent(dragStartEvt);
    await waitNextTick(15);

    vi.spyOn(firstCell, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 240,
      height: 120,
      right: 240,
      bottom: 120,
      x: 0,
      y: 0,
      toJSON: () => {},
    } as DOMRect);

    const dragOverEvt = new MouseEvent('dragover', { bubbles: true, cancelable: true }) as any;
    dragOverEvt.clientX = 30; // 左 12.5% -> left
    dragOverEvt.clientY = 60; // 中段 50%
    dragOverEvt.dataTransfer = { dropEffect: '' };
    firstCell.dispatchEvent(dragOverEvt);
    await waitNextTick(15);

    expect(container.querySelector('.nui-drop-indicator--left')).toBeTruthy();
    firstCell.dispatchEvent(new MouseEvent('drop', { bubbles: true, cancelable: true }));
    await waitNextTick(600);

    expect(container.querySelectorAll('.nui-block-card-row--cols-3').length).toBe(1);
    expect(latestSavedDoc).not.toBeNull();
    expect(latestSavedDoc.blocks.map((b: any) => b.id)).toEqual(['c2', 'c1', 'p1']);
    expect(latestSavedDoc.blocks[1].type).toBe('card');
    expect(latestSavedDoc.blocks[0].meta?.rowGroupId).toBe('r-mix');
    expect(latestSavedDoc.blocks[1].meta?.rowGroupId).toBe('r-mix');
    expect(latestSavedDoc.blocks[2].meta?.rowGroupId).toBe('r-mix');
  });
});
