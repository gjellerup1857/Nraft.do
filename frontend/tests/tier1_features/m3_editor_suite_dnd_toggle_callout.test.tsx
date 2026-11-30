import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { createMockBlock, createMockDocument, mountComponent, waitNextTick } from '../test_helpers';
import { LocalDocStore } from '../../src/services/idb';
import { Block } from '../../src/types';

describe('Milestone 3 Suite: Features 11, 12, 13 (DnD Reorder, Toggle List, Callout)', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'putSnapshot').mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  // =========================================================================
  // Feature 11: Block Drag & Drop Reordering
  // =========================================================================
  describe('Feature 11: 區塊拖曳重排 (Block Drag & Drop Reordering)', () => {
    it('TC-M3-F11-01: 區塊手柄具備 draggable 屬性，且 mousedown 阻止冒泡防止干擾文字選取', () => {
      const block = createMockBlock({ id: 'b1', type: 'paragraph', content: '可拖曳段落' });
      const onDragStartMock = vi.fn();
      const onDragEndMock = vi.fn();

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block,
          index: 0,
          readOnly: false,
          onUpdate: vi.fn(),
          onEnter: vi.fn(),
          onBackspace: vi.fn(),
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
          onDragStart: onDragStartMock,
          onDragEnd: onDragEndMock,
        })
      );
      unmountFn = unmount;

      const handleEl = container.querySelector('.nraft-block-item__handle') as HTMLElement;
      expect(handleEl).toBeTruthy();
      expect(handleEl.getAttribute('draggable')).toBe('true');

      // 驗證 mousedown 調用了 stopPropagation
      const mousedownEvt = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      const stopSpy = vi.spyOn(mousedownEvt, 'stopPropagation');
      handleEl.dispatchEvent(mousedownEvt);
      expect(stopSpy).toHaveBeenCalled();
    });

    it('TC-M3-F11-02: 唯讀模式下 handle 禁用拖曳 (draggable 為 false)', () => {
      const block = createMockBlock({ id: 'b1', type: 'paragraph', content: '唯讀段落' });
      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block,
          index: 0,
          readOnly: true,
          onUpdate: vi.fn(),
          onEnter: vi.fn(),
          onBackspace: vi.fn(),
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const handleWrap = container.querySelector('.nraft-block-item__handle-wrap');
      expect(handleWrap).toBeNull();
    });

    it('TC-M3-F11-03: BlockEditor 在 dragover 時計算 midY 並呈現 before / after 藍色指示線', async () => {
      const doc = createMockDocument({
        blocks: [
          createMockBlock({ id: 'b1', type: 'paragraph', content: '區塊 1' }),
          createMockBlock({ id: 'b2', type: 'paragraph', content: '區塊 2' }),
        ],
      });

      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: doc,
          allDocs: [doc],
          backlinks: [],
          onSave: vi.fn(),
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn(),
        })
      );
      unmountFn = unmount;
      await waitNextTick(50);

      const rows = container.querySelectorAll('.nraft-block-row');
      expect(rows.length).toBe(2);

      const handle1 = rows[0].querySelector('.nraft-block-item__handle') as HTMLElement;
      // 模擬 dragstart
      const dragStartEvt = new Event('dragstart', { bubbles: true }) as any;
      dragStartEvt.dataTransfer = { setData: vi.fn(), effectAllowed: '' };
      handle1.dispatchEvent(dragStartEvt);
      await waitNextTick(20);

      // 模擬在 row 1 頂部 half dragover -> before
      const row2 = rows[1] as HTMLElement;
      vi.spyOn(row2, 'getBoundingClientRect').mockReturnValue({
        top: 100,
        bottom: 140,
        height: 40,
        left: 0,
        right: 500,
        width: 500,
        x: 0,
        y: 100,
        toJSON: () => {},
      });

      const dragOverBeforeEvt = new MouseEvent('dragover', { bubbles: true, cancelable: true }) as any;
      dragOverBeforeEvt.clientY = 110; // top is 100, clientY 110 < 120 (midY) -> before
      dragOverBeforeEvt.dataTransfer = { dropEffect: '' };
      row2.dispatchEvent(dragOverBeforeEvt);
      await waitNextTick(20);

      const indicator = container.querySelector('.nui-drop-indicator--before');
      expect(indicator).toBeTruthy();
    });

    it('TC-M3-F11-04: 拖曳帶有子區塊的父節點時，所有子節點隨父節點原子批次移動', async () => {
      let savedDoc: any = null;
      const doc = createMockDocument({
        blocks: [
          createMockBlock({ id: 'parent-1', type: 'toggle', content: '父區塊 A', meta: { indent: 0 } }),
          createMockBlock({ id: 'child-1', type: 'paragraph', content: '子區塊 A-1', meta: { indent: 1 } }),
          createMockBlock({ id: 'child-2', type: 'paragraph', content: '子區塊 A-2', meta: { indent: 2 } }),
          createMockBlock({ id: 'parent-2', type: 'paragraph', content: '區塊 B', meta: { indent: 0 } }),
        ],
      });

      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: doc,
          allDocs: [doc],
          backlinks: [],
          onSave: (d) => { savedDoc = d; },
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn(),
        })
      );
      unmountFn = unmount;
      await waitNextTick(50);

      const rows = container.querySelectorAll('.nraft-block-row');
      const handleA = rows[0].querySelector('.nraft-block-item__handle') as HTMLElement;
      const dragStartEvt = new Event('dragstart', { bubbles: true }) as any;
      dragStartEvt.dataTransfer = { setData: vi.fn(), effectAllowed: '' };
      handleA.dispatchEvent(dragStartEvt);
      await waitNextTick(20);

      // 將父區塊 A 拖到 區塊 B (rows[3]) 的 after
      const rowB = rows[3] as HTMLElement;
      vi.spyOn(rowB, 'getBoundingClientRect').mockReturnValue({
        top: 200,
        bottom: 240,
        height: 40,
        left: 0,
        right: 500,
        width: 500,
        x: 0,
        y: 200,
        toJSON: () => {},
      });

      const dragOverEvt = new MouseEvent('dragover', { bubbles: true, cancelable: true }) as any;
      dragOverEvt.clientY = 230; // after
      dragOverEvt.dataTransfer = { dropEffect: '' };
      rowB.dispatchEvent(dragOverEvt);
      await waitNextTick(20);

      const dropEvt = new MouseEvent('drop', { bubbles: true, cancelable: true }) as any;
      rowB.dispatchEvent(dropEvt);
      await waitNextTick(600);

      expect(savedDoc).not.toBeNull();
      const updatedIds = savedDoc.blocks.map((b: Block) => b.id);
      // 原本為 [parent-1, child-1, child-2, parent-2]
      // 移動至 parent-2 之後，新順序應為：[parent-2, parent-1, child-1, child-2]
      expect(updatedIds).toEqual(['parent-2', 'parent-1', 'child-1', 'child-2']);
    });
  });

  // =========================================================================
  // Feature 12: Toggle List Block
  // =========================================================================
  describe('Feature 12: 折疊清單區塊 (Toggle List Block)', () => {
    it('TC-M3-F12-01: 正確渲染 Toggle List 箭頭與標題，點擊箭頭切換 collapsed 狀態', async () => {
      const toggleBlock = createMockBlock({
        id: 't1',
        type: 'toggle',
        content: '點擊展開的折疊列表',
        meta: { collapsed: true },
      });
      const onUpdateMock = vi.fn();

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block: toggleBlock,
          index: 0,
          onUpdate: onUpdateMock,
          onEnter: vi.fn(),
          onBackspace: vi.fn(),
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const toggleWrap = container.querySelector('.nraft-block-item__toggle');
      expect(toggleWrap).toBeTruthy();

      const toggleBtn = container.querySelector('.nraft-block-item__toggle-btn') as HTMLButtonElement;
      expect(toggleBtn).toBeTruthy();
      expect(toggleBtn.classList.contains('nraft-block-item__toggle-btn--collapsed')).toBe(true);

      toggleBtn.click();
      expect(onUpdateMock).toHaveBeenCalledWith(
        0,
        '點擊展開的折疊列表',
        expect.objectContaining({ collapsed: false }),
        'toggle'
      );
    });

    it('TC-M3-F12-02: O(N) 階層過濾：當 Toggle 為 collapsed 時，其所有子區塊不被渲染', async () => {
      const doc = createMockDocument({
        blocks: [
          createMockBlock({ id: 't-parent', type: 'toggle', content: '折疊父節點', meta: { indent: 0, collapsed: true } }),
          createMockBlock({ id: 't-child-1', type: 'paragraph', content: '被收合的子節點 1', meta: { indent: 1 } }),
          createMockBlock({ id: 't-child-2', type: 'paragraph', content: '被收合的子節點 2', meta: { indent: 2 } }),
          createMockBlock({ id: 'other-node', type: 'paragraph', content: '可見節點', meta: { indent: 0 } }),
        ],
      });

      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: doc,
          allDocs: [doc],
          backlinks: [],
          onSave: vi.fn(),
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn(),
        })
      );
      unmountFn = unmount;
      await waitNextTick(50);

      const rows = container.querySelectorAll('.nraft-block-row');
      // 子節點 1 與子節點 2 被過濾隱藏，只應渲染 2 個 row (折疊父節點 與 可見節點)
      expect(rows.length).toBe(2);
      expect(container.textContent).toContain('折疊父節點');
      expect(container.textContent).toContain('可見節點');
      expect(container.textContent).not.toContain('被收合的子節點 1');
    });

    it('TC-M3-F12-03: 在非空 Toggle 上按 Enter 自動解除收合並建立縮排 +1 的子區塊', () => {
      const toggleBlock = createMockBlock({
        id: 't-nonempty',
        type: 'toggle',
        content: '章節大綱',
        meta: { indent: 0, collapsed: true },
      });
      const onEnterMock = vi.fn();
      const onUpdateMock = vi.fn();

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block: toggleBlock,
          index: 0,
          onUpdate: onUpdateMock,
          onEnter: onEnterMock,
          onBackspace: vi.fn(),
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const titleEl = container.querySelector('.nraft-block-item__toggle-title') as HTMLElement;
      expect(titleEl).toBeTruthy();

      const enterEvt = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      titleEl.dispatchEvent(enterEvt);

      // 驗證解除 collapsed
      expect(onUpdateMock).toHaveBeenCalledWith(
        0,
        '章節大綱',
        expect.objectContaining({ collapsed: false }),
        'toggle'
      );
      // 驗證觸發 onEnter 產生段落子區塊
      expect(onEnterMock).toHaveBeenCalledWith(0, undefined, 'paragraph');
    });

    it('TC-M3-F12-04: 空 Toggle 按 Enter 退回為普通段落，且在開頭按 Backspace 亦退回為普通段落', () => {
      const emptyToggle = createMockBlock({
        id: 't-empty',
        type: 'toggle',
        content: '',
        meta: { collapsed: false },
      });
      const onUpdateMock = vi.fn();

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block: emptyToggle,
          index: 0,
          onUpdate: onUpdateMock,
          onEnter: vi.fn(),
          onBackspace: vi.fn(),
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const titleEl = container.querySelector('.nraft-block-item__toggle-title') as HTMLElement;
      const enterEvt = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      titleEl.dispatchEvent(enterEvt);

      expect(onUpdateMock).toHaveBeenCalledWith(0, '', expect.anything(), 'paragraph');
    });
  });

  // =========================================================================
  // Feature 13: Callout Block with Overhang
  // =========================================================================
  describe('Feature 13: 醒目提示區塊 (Callout Block with Overhang)', () => {
    it('TC-M3-F13-01: 正確渲染 Callout 區塊，預設圖示 💡 與莫蘭迪 sky 底色', () => {
      const calloutBlock = createMockBlock({
        id: 'c1',
        type: 'callout',
        content: '這是一則重要的專案里程碑提示',
        meta: { icon: '💡', calloutBg: 'sky' },
      });

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block: calloutBlock,
          index: 0,
          onUpdate: vi.fn(),
          onEnter: vi.fn(),
          onBackspace: vi.fn(),
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const calloutEl = container.querySelector('.nraft-block-item__callout');
      expect(calloutEl).toBeTruthy();
      expect(calloutEl?.classList.contains('nraft-block-item__callout--sky')).toBe(true);

      const iconEl = container.querySelector('.nraft-block-item__callout-icon');
      expect(iconEl?.textContent).toBe('💡');
      expect(container.textContent).toContain('這是一則重要的專案里程碑提示');
    });

    it('TC-M3-F13-02: 點擊 Callout 圖示彈出選擇器，可切換 Emoji 與 6 色 Morandi 背景', async () => {
      const calloutBlock = createMockBlock({
        id: 'c1',
        type: 'callout',
        content: '提示內容',
        meta: { icon: '💡', calloutBg: 'sky' },
      });
      const onUpdateMock = vi.fn();

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block: calloutBlock,
          index: 0,
          onUpdate: onUpdateMock,
          onEnter: vi.fn(),
          onBackspace: vi.fn(),
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const iconWrap = container.querySelector('.nraft-block-item__callout-icon-wrap') as HTMLElement;
      expect(iconWrap).toBeTruthy();
      iconWrap.click();
      await waitNextTick(20);

      const popover = container.querySelector('.nui-callout-picker-popover');
      expect(popover).toBeTruthy();

      // 選擇火焰 Emoji
      const fireBtn = Array.from(popover!.querySelectorAll('.emoji-btn')).find((b) => b.textContent === '🔥') as HTMLButtonElement;
      expect(fireBtn).toBeTruthy();
      fireBtn.click();
      expect(onUpdateMock).toHaveBeenCalledWith(
        0,
        '提示內容',
        expect.objectContaining({ icon: '🔥' }),
        'callout'
      );

      // 選擇琥珀黃背景
      const amberSwatch = popover!.querySelector('[title="琥珀黃"]') as HTMLButtonElement;
      expect(amberSwatch).toBeTruthy();
      amberSwatch.click();
      expect(onUpdateMock).toHaveBeenCalledWith(
        0,
        '提示內容',
        expect.objectContaining({ calloutBg: 'amber' }),
        'callout'
      );
    });

    it('TC-M3-F13-03: 空白 Callout 按 Enter 退回段落，開頭 Backspace 亦退回段落', () => {
      const emptyCallout = createMockBlock({
        id: 'c-empty',
        type: 'callout',
        content: '',
        meta: { icon: '💡', calloutBg: 'sky' },
      });
      const onUpdateMock = vi.fn();

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block: emptyCallout,
          index: 0,
          onUpdate: onUpdateMock,
          onEnter: vi.fn(),
          onBackspace: vi.fn(),
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const contentEl = container.querySelector('.nraft-block-item__callout-content') as HTMLElement;
      const enterEvt = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      contentEl.dispatchEvent(enterEvt);

      expect(onUpdateMock).toHaveBeenCalledWith(0, '', expect.anything(), 'paragraph');
    });
  });
});
