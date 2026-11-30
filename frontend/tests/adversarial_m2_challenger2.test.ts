import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../src/components/Editor/BlockItem';
import { BlockEditor } from '../src/components/Editor/BlockEditor';
import {
  createMockBlock,
  createMockDocument,
  mountComponent,
  getEditableElement,
  setCaretPosition,
  waitNextTick,
} from './test_helpers';
import { LocalDocStore } from '../src/services/idb';
import { activeBlockIndex } from '../src/state/ui';

describe('Challenger 2 - Milestone M2 實證對抗測試 (Empirical Adversarial Challenge Suite)', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'putSnapshot').mockResolvedValue(undefined);
    activeBlockIndex.value = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  // 輔助函式：在 HappyDOM 環境下精確模擬包含換行符之多行段落
  function setupMultiLineEditable(editable: HTMLElement, content: string) {
    editable.textContent = content;
    Object.defineProperty(editable, 'innerText', {
      get: () => content,
      configurable: true,
    });
  }

  // =========================================================================
  // 對抗挑戰 1：多行段落行間移動 vs 跨區塊切換邊界對抗
  // =========================================================================
  describe('【對抗挑戰 1】多行段落中途按 ArrowUp/Down 不提前切換區塊，首行/尾行平滑跳轉', () => {
    const multiLineContent = '第一行標題文字\n第二行中間說明段落\n第三行結尾總結文字';

    it('TC-ADV-M2-01: 多行段落第二行中途按 ArrowUp/Down，嚴格不觸發 onFocusBlock 且不阻止預設行為', () => {
      const onFocusBlock = vi.fn();
      const block = createMockBlock({ type: 'paragraph', content: '待替換多行內容' });

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block,
          index: 1,
          onUpdate: vi.fn(),
          onEnter: vi.fn(),
          onBackspace: vi.fn(),
          onFocusBlock,
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editable = getEditableElement(container);
      setupMultiLineEditable(editable, multiLineContent);
      expect(editable.innerText).toBe(multiLineContent);

      // 第一行長度 7，換行符在 index 7。第二行開始於 8，長度 9。
      // 設定游標於第二行中間 (offset = 12: '第二行中' 之後)
      setCaretPosition(editable, 12);

      // 1. 測試在第二行按 ArrowUp -> 應保留原生行為在行間移動，不可觸發跨區塊
      const upEvent = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true });
      editable.dispatchEvent(upEvent);
      expect(upEvent.defaultPrevented).toBe(false);
      expect(onFocusBlock).not.toHaveBeenCalled();

      // 2. 測試在第二行按 ArrowDown -> 應保留原生行為在行間移動，不可觸發跨區塊
      const downEvent = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
      editable.dispatchEvent(downEvent);
      expect(downEvent.defaultPrevented).toBe(false);
      expect(onFocusBlock).not.toHaveBeenCalled();
    });

    it('TC-ADV-M2-02: 多行段落第一行中途按 ArrowUp 判定為首行，觸發跳至前一區塊末尾 (atEnd: true)', () => {
      const onFocusBlock = vi.fn();
      const block = createMockBlock({ type: 'paragraph', content: '待替換' });

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block,
          index: 1,
          onUpdate: vi.fn(),
          onEnter: vi.fn(),
          onBackspace: vi.fn(),
          onFocusBlock,
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editable = getEditableElement(container);
      setupMultiLineEditable(editable, multiLineContent);

      // 設定游標在第一行中途 (offset = 3: '第一行' 之後，在 firstNewline index 7 之前)
      setCaretPosition(editable, 3);

      const upEvent = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true });
      editable.dispatchEvent(upEvent);

      expect(upEvent.defaultPrevented).toBe(true);
      expect(onFocusBlock).toHaveBeenCalledTimes(1);
      expect(onFocusBlock).toHaveBeenCalledWith(0, true);
    });

    it('TC-ADV-M2-03: 多行段落第一行中途按 ArrowDown 判定非尾行，不觸發向下跳轉', () => {
      const onFocusBlock = vi.fn();
      const block = createMockBlock({ type: 'paragraph', content: '待替換' });

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block,
          index: 1,
          onUpdate: vi.fn(),
          onEnter: vi.fn(),
          onBackspace: vi.fn(),
          onFocusBlock,
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editable = getEditableElement(container);
      setupMultiLineEditable(editable, multiLineContent);

      // 設定游標在第一行中途 (offset = 3)
      setCaretPosition(editable, 3);

      const downEvent = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
      editable.dispatchEvent(downEvent);

      expect(downEvent.defaultPrevented).toBe(false);
      expect(onFocusBlock).not.toHaveBeenCalled();
    });

    it('TC-ADV-M2-04: 多行段落第三行 (尾行) 中途按 ArrowDown 判定為尾行，觸發跳至後一區塊開頭 (atEnd: false)', () => {
      const onFocusBlock = vi.fn();
      const block = createMockBlock({ type: 'paragraph', content: '待替換' });

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block,
          index: 1,
          onUpdate: vi.fn(),
          onEnter: vi.fn(),
          onBackspace: vi.fn(),
          onFocusBlock,
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editable = getEditableElement(container);
      setupMultiLineEditable(editable, multiLineContent);

      // 第三行開始於 lastNewline (index 17) 之後。設定 offset = 21 ('第三行結' 之後)
      setCaretPosition(editable, 21);

      const downEvent = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
      editable.dispatchEvent(downEvent);

      expect(downEvent.defaultPrevented).toBe(true);
      expect(onFocusBlock).toHaveBeenCalledTimes(1);
      expect(onFocusBlock).toHaveBeenCalledWith(2, false);
    });

    it('TC-ADV-M2-05: 多行段落第三行 (尾行) 中途按 ArrowUp 判定非首行，不觸發向上跳轉', () => {
      const onFocusBlock = vi.fn();
      const block = createMockBlock({ type: 'paragraph', content: '待替換' });

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block,
          index: 1,
          onUpdate: vi.fn(),
          onEnter: vi.fn(),
          onBackspace: vi.fn(),
          onFocusBlock,
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editable = getEditableElement(container);
      setupMultiLineEditable(editable, multiLineContent);

      // 第三行中途 (offset = 21)
      setCaretPosition(editable, 21);

      const upEvent = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true });
      editable.dispatchEvent(upEvent);

      expect(upEvent.defaultPrevented).toBe(false);
      expect(onFocusBlock).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 對抗挑戰 2：第一個區塊首行 ArrowUp 與最後一個區塊尾行 ArrowDown 邊界防禦
  // =========================================================================
  describe('【對抗挑戰 2】首區塊向上與尾區塊向下邊界安全攔截實證', () => {
    it('TC-ADV-M2-06: BlockItem 在 index 0 首行按 ArrowUp，傳入 index = -1 並阻止預設行為', () => {
      const onFocusBlock = vi.fn();
      const block = createMockBlock({ type: 'heading', content: '第一篇大標題', meta: { level: 1 } });

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block,
          index: 0,
          onUpdate: vi.fn(),
          onEnter: vi.fn(),
          onBackspace: vi.fn(),
          onFocusBlock,
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editable = getEditableElement(container);
      setCaretPosition(editable, 0);

      const upEvent = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true });
      editable.dispatchEvent(upEvent);

      expect(upEvent.defaultPrevented).toBe(true);
      expect(onFocusBlock).toHaveBeenCalledWith(-1, true);
    });

    it('TC-ADV-M2-07: BlockEditor 端到端：第一個區塊首行按 ArrowUp 安全防禦不越界不報錯', async () => {
      const mockDoc = createMockDocument({
        blocks: [
          createMockBlock({ id: 'b0', type: 'paragraph', content: '頂層段落文字' }),
          createMockBlock({ id: 'b1', type: 'paragraph', content: '第二區塊內容' }),
        ],
      });

      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: mockDoc,
          onUpdateDoc: vi.fn(),
        })
      );
      unmountFn = unmount;
      await waitNextTick();

      const editables = container.querySelectorAll<HTMLElement>('.nraft-block-row [contenteditable]');
      expect(editables.length).toBeGreaterThanOrEqual(2);

      const firstEditable = editables[0];
      setCaretPosition(firstEditable, 0);

      // 觸發 ArrowUp
      expect(() => {
        const upEvent = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true });
        firstEditable.dispatchEvent(upEvent);
      }).not.toThrow();

      await waitNextTick(50);

      // 驗證 activeBlockIndex 仍然安全維持在 0，未溢出為 -1
      expect(activeBlockIndex.value).toBe(0);
    });

    it('TC-ADV-M2-08: BlockEditor 端到端：最後一個區塊尾行按 ArrowDown 安全防禦不越界不報錯', async () => {
      const mockDoc = createMockDocument({
        blocks: [
          createMockBlock({ id: 'b0', type: 'paragraph', content: '第一區塊' }),
          createMockBlock({ id: 'b1', type: 'paragraph', content: '末尾區塊' }),
        ],
      });

      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: mockDoc,
          onUpdateDoc: vi.fn(),
        })
      );
      unmountFn = unmount;
      await waitNextTick();

      const editables = container.querySelectorAll<HTMLElement>('.nraft-block-row [contenteditable]');
      expect(editables.length).toBeGreaterThanOrEqual(2);
      const lastEditable = editables[1];
      setCaretPosition(lastEditable, (lastEditable.innerText || '').length);

      // 觸發 ArrowDown
      expect(() => {
        const downEvent = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
        lastEditable.dispatchEvent(downEvent);
      }).not.toThrow();

      await waitNextTick(50);

      // 驗證 activeBlockIndex 保持合法，不會溢出為 2
      expect(activeBlockIndex.value).toBeLessThanOrEqual(1);
    });
  });

  // =========================================================================
  // 對抗挑戰 3：BlockEditor 端到端跨區塊方向鍵平滑導航與游標落點精確度
  // =========================================================================
  describe('【對抗挑戰 3】BlockEditor 端到端跨區塊平滑跳轉至相鄰區塊末尾或開頭', () => {
    it('TC-ADV-M2-09: 在 Block 1 首行按 ArrowUp，焦點切換至 Block 0 且游標跳至末尾', async () => {
      const b0Content = '區塊零的完整內容';
      const mockDoc = createMockDocument({
        blocks: [
          createMockBlock({ id: 'b0', type: 'paragraph', content: b0Content }),
          createMockBlock({ id: 'b1', type: 'paragraph', content: '區塊一的首行文字' }),
          createMockBlock({ id: 'b2', type: 'paragraph', content: '區塊二的內容' }),
        ],
      });

      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: mockDoc,
          onUpdateDoc: vi.fn(),
        })
      );
      unmountFn = unmount;
      await waitNextTick();

      const editables = container.querySelectorAll<HTMLElement>('.nraft-block-row [contenteditable]');
      expect(editables.length).toBe(3);

      const block1Editable = editables[1];
      // 設置游標於 Block 1 開頭 (offset = 0)
      setCaretPosition(block1Editable, 0);

      // 模擬 ArrowUp
      const upEvent = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true });
      block1Editable.dispatchEvent(upEvent);

      expect(upEvent.defaultPrevented).toBe(true);
      await waitNextTick(50);

      // 驗證 activeBlockIndex 切換為 0
      expect(activeBlockIndex.value).toBe(0);

      // 驗證 Block 0 游標落點在字元末尾 (atEnd: true)
      const sel = window.getSelection();
      expect(sel).not.toBeNull();
      if (sel && sel.anchorNode) {
        expect(sel.anchorOffset).toBe(b0Content.length);
      }
    });

    it('TC-ADV-M2-10: 在 Block 1 尾行按 ArrowDown，焦點切換至 Block 2 且游標跳至開頭', async () => {
      const mockDoc = createMockDocument({
        blocks: [
          createMockBlock({ id: 'b0', type: 'paragraph', content: '區塊零' }),
          createMockBlock({ id: 'b1', type: 'paragraph', content: '區塊一尾行' }),
          createMockBlock({ id: 'b2', type: 'paragraph', content: '區塊二開頭' }),
        ],
      });

      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: mockDoc,
          onUpdateDoc: vi.fn(),
        })
      );
      unmountFn = unmount;
      await waitNextTick();

      const editables = container.querySelectorAll<HTMLElement>('.nraft-block-row [contenteditable]');
      expect(editables.length).toBe(3);
      const block1Editable = editables[1];
      const b1Len = (block1Editable.innerText || '').length;
      setCaretPosition(block1Editable, b1Len);

      // 模擬 ArrowDown
      const downEvent = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
      block1Editable.dispatchEvent(downEvent);

      expect(downEvent.defaultPrevented).toBe(true);
      await waitNextTick(50);

      // 驗證 activeBlockIndex 切換為 2
      expect(activeBlockIndex.value).toBe(2);

      // 驗證 Block 2 游標落點在字元開頭 (offset = 0)
      const sel = window.getSelection();
      expect(sel).not.toBeNull();
      if (sel && sel.anchorNode) {
        expect(sel.anchorOffset).toBe(0);
      }
    });
  });

  // =========================================================================
  // 對抗挑戰 4：異質區塊（List、Todo、Heading）與縮排樣式跨區塊導航
  // =========================================================================
  describe('【對抗挑戰 4】異質區塊與多級縮排導航相容性', () => {
    it('TC-ADV-M2-11: List 區塊帶縮排 (indent: 3) 在首行按 ArrowUp 正確導航至前一個 Todo 區塊', async () => {
      const todoContent = '待辦項目文字';
      const mockDoc = createMockDocument({
        blocks: [
          createMockBlock({ id: 'b0', type: 'todo', content: todoContent, meta: { checked: false } }),
          createMockBlock({ id: 'b1', type: 'list', content: '縮排清單項', meta: { ordered: true, orderIndex: 1, indent: 3 } }),
        ],
      });

      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: mockDoc,
          onUpdateDoc: vi.fn(),
        })
      );
      unmountFn = unmount;
      await waitNextTick();

      const editables = container.querySelectorAll<HTMLElement>('.nraft-block-row [contenteditable]');
      expect(editables.length).toBe(2);
      const listEditable = editables[1];
      setCaretPosition(listEditable, 0);

      const upEvent = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true });
      listEditable.dispatchEvent(upEvent);

      expect(upEvent.defaultPrevented).toBe(true);
      await waitNextTick(50);

      expect(activeBlockIndex.value).toBe(0);
      const sel = window.getSelection();
      if (sel && sel.anchorNode) {
        expect(sel.anchorOffset).toBe(todoContent.length);
      }
    });

    it('TC-ADV-M2-12: 空白清單區塊 (list, content: "") 按 ArrowDown 順暢跳轉下一區塊', async () => {
      const mockDoc = createMockDocument({
        blocks: [
          createMockBlock({ id: 'b0', type: 'list', content: '', meta: { ordered: false } }),
          createMockBlock({ id: 'b1', type: 'paragraph', content: '接續段落' }),
        ],
      });

      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: mockDoc,
          onUpdateDoc: vi.fn(),
        })
      );
      unmountFn = unmount;
      await waitNextTick();

      const editables = container.querySelectorAll<HTMLElement>('.nraft-block-row [contenteditable]');
      expect(editables.length).toBe(2);
      const emptyListEditable = editables[0];
      setCaretPosition(emptyListEditable, 0);

      const downEvent = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
      emptyListEditable.dispatchEvent(downEvent);

      expect(downEvent.defaultPrevented).toBe(true);
      await waitNextTick(50);

      expect(activeBlockIndex.value).toBe(1);
    });
  });
});
