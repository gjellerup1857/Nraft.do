import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { h } from 'preact';
import { BlockEditor } from '../src/components/Editor/BlockEditor';
import {
  createMockBlock,
  createMockDocument,
  mountComponent,
  getEditableElement,
  waitNextTick,
} from './test_helpers';
import { LocalDocStore } from '../src/services/idb';
import { Block } from '../src/types';

describe('Milestone M2 實證對抗挑戰套件：F4 縮排極限與有序清單序號 (Adversarial M2 Indent & Ordered List)', () => {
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
  // 對抗挑戰 1：連續 10 次 Tab 鍵縮排極限壓測（上限 5 鎖定）
  // =========================================================================
  describe('【對抗挑戰 1】連續按 10 次 Tab 鍵，縮排層級嚴格鎖定在上限 5（不溢出）', () => {
    it('TC-M2-ADV-01: BlockEditor 端到端實證：從 indent 0 連續按 10 次 Tab，層級嚴格止步於 5，paddingLeft 嚴格鎖定 120px', async () => {
      const doc = createMockDocument({
        blocks: [createMockBlock({ id: 'b-tab-limit', type: 'paragraph', content: '測試 Tab 連續縮排極限' })],
      });

      let savedDoc: any = null;
      const onSaveMock = vi.fn((d) => {
        savedDoc = d;
      });

      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: doc,
          allDocs: [doc],
          backlinks: [],
          onSave: onSaveMock,
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn(),
        })
      );
      unmountFn = unmount;

      // 等待 BlockEditor 初次掛載的 useEffect 完成
      await waitNextTick(50);

      // 連續觸發 10 次 Tab
      for (let i = 1; i <= 10; i++) {
        const editable = getEditableElement(container);
        const tabEvent = new KeyboardEvent('keydown', {
          key: 'Tab',
          shiftKey: false,
          bubbles: true,
          cancelable: true,
        });
        editable.dispatchEvent(tabEvent);
        expect(tabEvent.defaultPrevented).toBe(true);

        // 等待 Preact 渲染 DOM
        await waitNextTick(30);

        const expectedIndent = Math.min(5, i);
        const blockItem = container.querySelector('.nraft-block-item') as HTMLElement;
        const expectedPadding = `${expectedIndent * 24}px`;
        expect(blockItem.style.paddingLeft).toBe(expectedPadding);
      }

      // 等待 debounce 500ms autoSave
      await waitNextTick(600);

      expect(savedDoc).not.toBeNull();
      const targetBlock = savedDoc.blocks.find((b: Block) => b.id === 'b-tab-limit');
      expect(targetBlock).toBeDefined();
      expect(targetBlock.meta?.indent).toBe(5);
      expect(targetBlock.meta?.indent).not.toBeGreaterThan(5);
    });

    it('TC-M2-ADV-02: 多種區塊類型（標題、引言、待辦、清單）連續 10 次 Tab，上限均為 5', async () => {
      const blockTypes: Block['type'][] = ['heading', 'quote', 'todo', 'list'];

      for (const type of blockTypes) {
        const doc = createMockDocument({
          blocks: [createMockBlock({ id: `b-${type}`, type, content: `${type} 區塊` })],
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

        await waitNextTick(50);

        for (let i = 1; i <= 10; i++) {
          const editable = getEditableElement(container);
          editable.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Tab', shiftKey: false, bubbles: true, cancelable: true })
          );
          await waitNextTick(20);
        }

        const blockItem = container.querySelector('.nraft-block-item') as HTMLElement;
        expect(blockItem.style.paddingLeft).toBe('120px');

        unmount();
      }
    });
  });

  // =========================================================================
  // 對抗挑戰 2：連續 10 次 Shift+Tab 鍵凸排極限壓測（下限 0 鎖定）
  // =========================================================================
  describe('【對抗挑戰 2】連續按 10 次 Shift+Tab 鍵，縮排層級嚴格鎖定在下限 0（不小於 0）', () => {
    it('TC-M2-ADV-03: BlockEditor 端到端實證：從 indent 5 連續按 10 次 Shift+Tab，層級嚴格止步於 0，不變負數', async () => {
      const doc = createMockDocument({
        blocks: [
          createMockBlock({
            id: 'b-shifttab-limit',
            type: 'paragraph',
            content: '測試 Shift+Tab 連續凸排極限',
            meta: { indent: 5 },
          }),
        ],
      });

      let savedDoc: any = null;
      const onSaveMock = vi.fn((d) => {
        savedDoc = d;
      });

      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: doc,
          allDocs: [doc],
          backlinks: [],
          onSave: onSaveMock,
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn(),
        })
      );
      unmountFn = unmount;

      await waitNextTick(50);

      // 連續觸發 10 次 Shift+Tab
      for (let i = 1; i <= 10; i++) {
        const editable = getEditableElement(container);
        const shiftTabEvent = new KeyboardEvent('keydown', {
          key: 'Tab',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        });
        editable.dispatchEvent(shiftTabEvent);
        expect(shiftTabEvent.defaultPrevented).toBe(true);

        // 等待 Preact 渲染 DOM
        await waitNextTick(30);

        const expectedIndent = Math.max(0, 5 - i);
        const blockItem = container.querySelector('.nraft-block-item') as HTMLElement;
        const expectedPadding = expectedIndent > 0 ? `${expectedIndent * 24}px` : '';
        expect(blockItem.style.paddingLeft).toBe(expectedPadding);
      }

      // 等待 debounce 500ms autoSave
      await waitNextTick(600);

      expect(savedDoc).not.toBeNull();
      const targetBlock = savedDoc.blocks.find((b: Block) => b.id === 'b-shifttab-limit');
      expect(targetBlock).toBeDefined();
      expect(targetBlock.meta?.indent).toBe(0);
      expect(targetBlock.meta?.indent).not.toBeLessThan(0);
    });

    it('TC-M2-ADV-04: 從 indent 0 直接連續按 10 次 Shift+Tab，全程維持 0 且 paddingLeft 為空', async () => {
      const doc = createMockDocument({
        blocks: [
          createMockBlock({
            id: 'b-zero-shifttab',
            type: 'paragraph',
            content: '本來就是 0 縮排',
            meta: { indent: 0 },
          }),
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

      for (let i = 1; i <= 10; i++) {
        const editable = getEditableElement(container);
        const shiftTabEvent = new KeyboardEvent('keydown', {
          key: 'Tab',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        });
        editable.dispatchEvent(shiftTabEvent);
        await waitNextTick(20);
        const blockItem = container.querySelector('.nraft-block-item') as HTMLElement;
        expect(blockItem.style.paddingLeft).toBe('');
      }
    });
  });

  // =========================================================================
  // 對抗挑戰 3：有序清單按 Tab 縮排，驗證序號渲染與縮排樣式
  // =========================================================================
  describe('【對抗挑戰 3】有序清單按 Tab 縮排，驗證序號依然正確渲染且帶有正確縮排 style', () => {
    it('TC-M2-ADV-05: 有序清單從 indent 0 縮排至 5，序號「1.」始終正確渲染，且 paddingLeft 隨 indent 精確更新', async () => {
      const doc = createMockDocument({
        blocks: [
          createMockBlock({
            id: 'b-ordered-1',
            type: 'list',
            content: '有序清單項目一',
            meta: { ordered: true, orderIndex: 1, indent: 0 },
          }),
        ],
      });

      let savedDoc: any = null;
      const onSaveMock = vi.fn((d) => {
        savedDoc = d;
      });

      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: doc,
          allDocs: [doc],
          backlinks: [],
          onSave: onSaveMock,
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn(),
        })
      );
      unmountFn = unmount;

      await waitNextTick(50);

      // 初態：indent 0
      const initialBullet = container.querySelector('.nraft-block-item__list-number');
      expect(initialBullet).not.toBeNull();
      expect(initialBullet?.textContent?.trim()).toBe('1.');
      let blockItem = container.querySelector('.nraft-block-item') as HTMLElement;
      expect(blockItem.style.paddingLeft).toBe('');

      // 逐步按 Tab 1 到 5 次
      for (let i = 1; i <= 5; i++) {
        const editable = getEditableElement(container);
        editable.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Tab', shiftKey: false, bubbles: true, cancelable: true })
        );

        await waitNextTick(30);

        blockItem = container.querySelector('.nraft-block-item') as HTMLElement;
        const numberSpan = container.querySelector('.nraft-block-item__list-number');

        // 驗證序號依然正確渲染
        expect(numberSpan).not.toBeNull();
        expect(numberSpan?.textContent?.trim()).toBe('1.');
        // 驗證縮排 style
        expect(blockItem.style.paddingLeft).toBe(`${i * 24}px`);
      }

      await waitNextTick(600);
      expect(savedDoc.blocks[0].meta.ordered).toBe(true);
      expect(savedDoc.blocks[0].meta.orderIndex).toBe(1);
      expect(savedDoc.blocks[0].meta.indent).toBe(5);
    });

    it('TC-M2-ADV-06: 連續多項有序清單（1., 2., 3.）在不同縮排層級下，自動計算階層序號（1. -> 1.1 -> 1.1.1）且 paddingLeft 精確渲染', async () => {
      const doc = createMockDocument({
        blocks: [
          createMockBlock({
            id: 'b-list-item-1',
            type: 'list',
            content: '第一章 緒論',
            meta: { ordered: true, orderIndex: 1, indent: 0 },
          }),
          createMockBlock({
            id: 'b-list-item-2',
            type: 'list',
            content: '第二章 文獻探討',
            meta: { ordered: true, orderIndex: 2, indent: 0 },
          }),
          createMockBlock({
            id: 'b-list-item-3',
            type: 'list',
            content: '第三章 研究方法',
            meta: { ordered: true, orderIndex: 3, indent: 0 },
          }),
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

      let editables = container.querySelectorAll<HTMLElement>('[contenteditable="true"]');
      expect(editables.length).toBe(3);

      // 項目 2 (index 1) 按 Tab 縮排 1 次 -> indent 1 (24px)
      editables[1].dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', shiftKey: false, bubbles: true, cancelable: true })
      );
      await waitNextTick(30);

      // 重新取得 editables
      editables = container.querySelectorAll<HTMLElement>('[contenteditable="true"]');
      // 項目 3 (index 2) 連續按 Tab 縮排 2 次 -> indent 2 (48px)
      editables[2].dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', shiftKey: false, bubbles: true, cancelable: true })
      );
      await waitNextTick(30);

      editables = container.querySelectorAll<HTMLElement>('[contenteditable="true"]');
      editables[2].dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', shiftKey: false, bubbles: true, cancelable: true })
      );
      await waitNextTick(30);

      const items = container.querySelectorAll('.nraft-block-item');
      expect(items.length).toBe(3);

      // 檢驗項目 1: 頂層 1., indent 0
      const num1 = items[0].querySelector('.nraft-block-item__list-number');
      expect(num1?.textContent?.trim()).toBe('1.');
      expect((items[0] as HTMLElement).style.paddingLeft).toBe('');

      // 檢驗項目 2: 在 1. 之下縮排 1 層 -> 1.1, indent 1 (24px)
      const num2 = items[1].querySelector('.nraft-block-item__list-number');
      expect(num2?.textContent?.trim()).toBe('1.1');
      expect((items[1] as HTMLElement).style.paddingLeft).toBe('24px');

      // 檢驗項目 3: 在 1.1 之下再縮排 1 層 -> 1.1.1, indent 2 (48px)
      const num3 = items[2].querySelector('.nraft-block-item__list-number');
      expect(num3?.textContent?.trim()).toBe('1.1.1');
      expect((items[2] as HTMLElement).style.paddingLeft).toBe('48px');
    });

    it('TC-M2-ADV-07: 有序清單在縮排 5 層（120px）狀態下，按 Shift+Tab 逐步凸排回 0 層，序號標籤始終完整無損', async () => {
      const doc = createMockDocument({
        blocks: [
          createMockBlock({
            id: 'b-list-item-max',
            type: 'list',
            content: '深層巢狀項目',
            meta: { ordered: true, orderIndex: 42, indent: 5 },
          }),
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

      let blockItem = container.querySelector('.nraft-block-item') as HTMLElement;
      let numberSpan = container.querySelector('.nraft-block-item__list-number');

      expect(numberSpan?.textContent?.trim()).toBe('42.');
      expect(blockItem.style.paddingLeft).toBe('120px');

      for (let i = 1; i <= 5; i++) {
        const editable = getEditableElement(container);
        editable.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
        );

        await waitNextTick(30);

        blockItem = container.querySelector('.nraft-block-item') as HTMLElement;
        numberSpan = container.querySelector('.nraft-block-item__list-number');

        expect(numberSpan?.textContent?.trim()).toBe('42.');
        const remainingIndent = 5 - i;
        expect(blockItem.style.paddingLeft).toBe(remainingIndent > 0 ? `${remainingIndent * 24}px` : '');
      }
    });
  });

  // =========================================================================
  // 對抗挑戰 4：高頻交錯縮排與凸排突波對抗 (Interleaved Tab / Shift+Tab Stress)
  // =========================================================================
  describe('【對抗挑戰 4】高頻隨機交錯 Tab / Shift+Tab 突波壓測', () => {
    it('TC-M2-ADV-08: 執行 +3, -5, +7, -2, -10, +10 按鍵突波，縮排層級全程落在 [0, 5] 閉區間，無任何 NaN 或溢出', async () => {
      const doc = createMockDocument({
        blocks: [createMockBlock({ id: 'b-stress', type: 'paragraph', content: '高頻交錯縮排壓測' })],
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

      // 突波指令：正數代表按 Tab，負數代表按 Shift+Tab
      const waveDeltas = [3, -5, 7, -2, -10, 10];
      let simulatedIndent = 0;

      for (const wave of waveDeltas) {
        const count = Math.abs(wave);
        const isShift = wave < 0;

        for (let j = 0; j < count; j++) {
          const editable = getEditableElement(container);
          editable.dispatchEvent(
            new KeyboardEvent('keydown', {
              key: 'Tab',
              shiftKey: isShift,
              bubbles: true,
              cancelable: true,
            })
          );
          await waitNextTick(20);

          simulatedIndent = Math.max(0, Math.min(5, simulatedIndent + (isShift ? -1 : 1)));

          const blockItem = container.querySelector('.nraft-block-item') as HTMLElement;
          const expectedStyle = simulatedIndent > 0 ? `${simulatedIndent * 24}px` : '';
          expect(blockItem.style.paddingLeft).toBe(expectedStyle);
        }
      }

      // 最後狀態驗證：最後一波為 +10，故最終必然為 5 (120px)
      const finalBlockItem = container.querySelector('.nraft-block-item') as HTMLElement;
      expect(finalBlockItem.style.paddingLeft).toBe('120px');
    });
  });
});
