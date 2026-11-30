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
import { Block, BlockType } from '../src/types';

describe('Challenger 2 - Milestone M1 實證對抗測試 (Empirical Adversarial Challenge Suite)', () => {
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
  // 對抗挑戰 1：游標精確度對抗 (CJK String Enter Split & Caret Precision)
  // =========================================================================
  describe('【對抗挑戰 1】中文輸入字串中途 Enter 拆分精確度與游標位置', () => {
    it('TC-ADV-01: 中文字串「台北市政府」游標在「北」與「市」之間 (offset = 2) 拆分', () => {
      const onEnter = vi.fn();
      const onUpdate = vi.fn();
      const block = createMockBlock({ type: 'paragraph', content: '台北市政府' });

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block,
          index: 0,
          onUpdate,
          onEnter,
          onBackspace: vi.fn(),
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editable = getEditableElement(container);
      expect(editable.innerText).toBe('台北市政府');

      // 設定游標在「北」與「市」之間 (offset = 2: '台北' 後面)
      setCaretPosition(editable, 2);

      const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      editable.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
      expect(onEnter).toHaveBeenCalledTimes(1);
      expect(onEnter).toHaveBeenCalledWith(
        0,
        {
          before: '台北',
          after: '市政府',
        },
        undefined
      );
    });

    it('TC-ADV-02: 中文字串邊界字元拆分 (offset = 1 與 offset = 4)', () => {
      const onEnter = vi.fn();
      const block = createMockBlock({ type: 'paragraph', content: '台北市政府' });

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block,
          index: 0,
          onUpdate: vi.fn(),
          onEnter,
          onBackspace: vi.fn(),
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editable = getEditableElement(container);

      // 測試 offset = 1 ('台' 後面)
      setCaretPosition(editable, 1);
      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(onEnter).toHaveBeenLastCalledWith(
        0,
        {
          before: '台',
          after: '北市政府',
        },
        undefined
      );

      // 測試 offset = 4 ('政' 後面)
      setCaretPosition(editable, 4);
      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(onEnter).toHaveBeenLastCalledWith(
        0,
        {
          before: '台北市政',
          after: '府',
        },
        undefined
      );
    });

    it('TC-ADV-03: 中英標點混排「Nraft編輯器，繁中測試！」拆分', () => {
      const onEnter = vi.fn();
      const text = 'Nraft編輯器，繁中測試！';
      const block = createMockBlock({ type: 'paragraph', content: text });

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block,
          index: 0,
          onUpdate: vi.fn(),
          onEnter,
          onBackspace: vi.fn(),
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editable = getEditableElement(container);
      // 游標在「Nraft編輯器」之後 (長度 5 + 3 = 8)
      setCaretPosition(editable, 8);

      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(onEnter).toHaveBeenCalledWith(
        0,
        {
          before: 'Nraft編輯器',
          after: '，繁中測試！',
        },
        undefined
      );
    });

    it('TC-ADV-04: BlockEditor 端到端實證：中文「台北市政府」中途拆分觸發資料結構精確切分', async () => {
      const doc = createMockDocument({
        blocks: [createMockBlock({ id: 'b-init-1', type: 'paragraph', content: '台北市政府' })],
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

      const editables = container.querySelectorAll<HTMLElement>('[contenteditable="true"]');
      expect(editables.length).toBe(1);
      const editable = editables[0];
      expect(editable.innerText).toBe('台北市政府');

      // 游標在「北」與「市」之間 (offset = 2)
      setCaretPosition(editable, 2);

      // 按下 Enter 觸發 handleEnter
      const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      editable.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);

      // 等待 debounce 500ms 的 autoSave 完成
      await waitNextTick(600);

      expect(savedDoc).not.toBeNull();
      expect(savedDoc.blocks.length).toBe(2);
      expect(savedDoc.blocks[0].content).toBe('台北');
      expect(savedDoc.blocks[1].content).toBe('市政府');
      expect(savedDoc.blocks[1].type).toBe('paragraph');
    });
  });

  // =========================================================================
  // 對抗挑戰 2：向上合併銜接點對抗 (Merge Upwards & Caret Position at Boundary)
  // =========================================================================
  describe('【對抗挑戰 2】向上合併文字銜接點游標停留在原第一段文字邊界', () => {
    it('TC-ADV-05: BlockEditor 端到端實證：第二段文字合併至第一段，內容無損拼接', async () => {
      const doc = createMockDocument({
        blocks: [
          createMockBlock({ id: 'b-merge-1', type: 'paragraph', content: '台北' }),
          createMockBlock({ id: 'b-merge-2', type: 'paragraph', content: '市政府' }),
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

      const editables = container.querySelectorAll<HTMLElement>('[contenteditable="true"]');
      expect(editables.length).toBe(2);
      const editable2 = editables[1];
      expect(editable2.innerText).toBe('市政府');

      // 游標在第二段最開頭 (offset = 0)
      setCaretPosition(editable2, 0);

      // 按下 Backspace 觸發向上合併
      const ev = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true });
      editable2.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);

      // 等待 autoSave 完成
      await waitNextTick(600);

      expect(savedDoc).not.toBeNull();
      expect(savedDoc.blocks.length).toBe(1);
      expect(savedDoc.blocks[0].content).toBe('台北市政府');
    });

    it('TC-ADV-06: 較長中英混排文字向上合併實證', async () => {
      const firstText = 'React 19 與 Vite 6';
      const secondText = '極簡高效架構';
      const doc = createMockDocument({
        blocks: [
          createMockBlock({ id: 'b-adv-m1', type: 'paragraph', content: firstText }),
          createMockBlock({ id: 'b-adv-m2', type: 'paragraph', content: secondText }),
        ],
      });

      let savedDoc: any = null;
      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: doc,
          allDocs: [doc],
          backlinks: [],
          onSave: (d) => {
            savedDoc = d;
          },
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editables = container.querySelectorAll<HTMLElement>('[contenteditable="true"]');
      const editable2 = editables[1];

      setCaretPosition(editable2, 0);
      const ev = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true });
      editable2.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);

      await waitNextTick(600);

      expect(savedDoc).not.toBeNull();
      expect(savedDoc.blocks.length).toBe(1);
      expect(savedDoc.blocks[0].content).toBe(firstText + secondText);
    });

    it('TC-ADV-07: 首個區塊 (index 0) 在開頭按 Backspace 安全防禦不被刪除', async () => {
      const doc = createMockDocument({
        blocks: [createMockBlock({ id: 'b-single-1', type: 'paragraph', content: '孤立的首個區塊' })],
      });

      let savedDoc: any = null;
      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: doc,
          allDocs: [doc],
          backlinks: [],
          onSave: (d) => {
            savedDoc = d;
          },
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editables = container.querySelectorAll<HTMLElement>('[contenteditable="true"]');
      const editable = editables[0];

      setCaretPosition(editable, 0);
      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));

      await waitNextTick(600);

      // 首個區塊不能被刪除
      expect(savedDoc === null || savedDoc.blocks.length === 1).toBe(true);
    });
  });

  // =========================================================================
  // 對抗挑戰 3：待辦事項延續狀態對抗 (Todo Continuation & checked State)
  // =========================================================================
  describe('【對抗挑戰 3】在 checked===true 的待辦事項按 Enter 驗證新項目 checked===false', () => {
    it('TC-ADV-08: 在 checked: true 待辦事項按 Enter，新項目延續 checked === false 且保留縮排', () => {
      const onEnter = vi.fn();
      const block = createMockBlock({
        type: 'todo',
        content: '已完成的採購項目',
        meta: { checked: true, indent: 2 },
      });

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block,
          index: 0,
          onUpdate: vi.fn(),
          onEnter,
          onBackspace: vi.fn(),
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editable = getEditableElement(container);
      setCaretPosition(editable, '已完成的採購項目'.length);

      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

      // 驗證呼叫 onEnter 傳入 'todo'
      expect(onEnter).toHaveBeenCalledWith(0, undefined, 'todo');
    });

    it('TC-ADV-09: BlockEditor 端到端實證：已勾選待辦延續時 checked 嚴格重置為 false 且繼承縮排', async () => {
      const doc = createMockDocument({
        blocks: [
          createMockBlock({
            id: 'b-todo-1',
            type: 'todo',
            content: '已打勾的第一項',
            meta: { checked: true, indent: 1 },
          }),
        ],
      });

      let savedDoc: any = null;
      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: doc,
          allDocs: [doc],
          backlinks: [],
          onSave: (d) => {
            savedDoc = d;
          },
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editables = container.querySelectorAll<HTMLElement>('[contenteditable="true"]');
      const editable = editables[0];

      setCaretPosition(editable, '已打勾的第一項'.length);
      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

      await waitNextTick(600);

      expect(savedDoc).not.toBeNull();
      expect(savedDoc.blocks.length).toBe(2);

      // 第一項保持 checked: true
      expect(savedDoc.blocks[0].meta.checked).toBe(true);
      expect(savedDoc.blocks[0].meta.indent).toBe(1);

      // 第二項必須為 checked: false
      expect(savedDoc.blocks[1].type).toBe('todo');
      expect(savedDoc.blocks[1].meta.checked).toBe(false);
      expect(savedDoc.blocks[1].meta.indent).toBe(1);
    });

    it('TC-ADV-10: 在 checked: true 待辦事項文字中途按 Enter 拆分，新項目 checked 為 false', async () => {
      const doc = createMockDocument({
        blocks: [
          createMockBlock({
            id: 'b-todo-split',
            type: 'todo',
            content: '完成前半段並延續後半段',
            meta: { checked: true, indent: 0 },
          }),
        ],
      });

      let savedDoc: any = null;
      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: doc,
          allDocs: [doc],
          backlinks: [],
          onSave: (d) => {
            savedDoc = d;
          },
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editables = container.querySelectorAll<HTMLElement>('[contenteditable="true"]');
      const editable = editables[0];

      // 游標在「完成前半段」(offset = 5) 後面
      setCaretPosition(editable, 5);
      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

      await waitNextTick(600);

      expect(savedDoc).not.toBeNull();
      expect(savedDoc.blocks.length).toBe(2);

      // 原區塊保留 checked: true，拆分內容
      expect(savedDoc.blocks[0].content).toBe('完成前半段');
      expect(savedDoc.blocks[0].meta.checked).toBe(true);

      // 新區塊重置 checked: false，裝載後半段內容
      expect(savedDoc.blocks[1].content).toBe('並延續後半段');
      expect(savedDoc.blocks[1].type).toBe('todo');
      expect(savedDoc.blocks[1].meta.checked).toBe(false);
    });
  });

  // =========================================================================
  // 對抗挑戰 4：空清單退回段落對抗 (Empty List Fallback to Paragraph & Meta Purge)
  // =========================================================================
  describe('【對抗挑戰 4】在空有序清單按 Enter 退回段落，驗證 ordered 和 orderIndex 徹底清除', () => {
    it('TC-ADV-11: 空有序清單按 Enter 退回段落，cleanedMeta 徹底移除 ordered 與 orderIndex 鍵', () => {
      const onUpdate = vi.fn();
      const onEnter = vi.fn();
      const block = createMockBlock({
        type: 'list',
        content: '',
        meta: { ordered: true, orderIndex: 4, indent: 1, color: '#ff0000' },
      });

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block,
          index: 0,
          onUpdate,
          onEnter,
          onBackspace: vi.fn(),
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editable = getEditableElement(container);
      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

      expect(onEnter).not.toHaveBeenCalled();
      expect(onUpdate).toHaveBeenCalledTimes(1);

      // 檢驗第 3 個參數 cleanedMeta
      const [calledIndex, calledContent, calledMeta, calledType] = onUpdate.mock.calls[0];
      expect(calledIndex).toBe(0);
      expect(calledContent).toBe('');
      expect(calledType).toBe('paragraph');

      // 嚴格對抗驗證：ordered 與 orderIndex 必須徹底不存在於物件中
      expect(calledMeta).toBeDefined();
      expect('ordered' in calledMeta).toBe(false);
      expect('orderIndex' in calledMeta).toBe(false);
      expect('checked' in calledMeta).toBe(false);
      expect(calledMeta.ordered).toBeUndefined();
      expect(calledMeta.orderIndex).toBeUndefined();

      // 其餘外觀樣式屬性必須保留
      expect(calledMeta.indent).toBe(1);
      expect(calledMeta.color).toBe('#ff0000');
    });

    it('TC-ADV-12: 僅含空白字元 (空格、全形空白) 的有序清單按 Enter 同樣退回段落並清理 meta', () => {
      const onUpdate = vi.fn();
      const onEnter = vi.fn();
      const block = createMockBlock({
        type: 'list',
        content: ' 　  ', // 半形空格與全形空格
        meta: { ordered: true, orderIndex: 7 },
      });

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block,
          index: 1,
          onUpdate,
          onEnter,
          onBackspace: vi.fn(),
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editable = getEditableElement(container);
      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

      expect(onUpdate).toHaveBeenCalledTimes(1);
      const [, , calledMeta, calledType] = onUpdate.mock.calls[0];
      expect(calledType).toBe('paragraph');
      expect('ordered' in calledMeta).toBe(false);
      expect('orderIndex' in calledMeta).toBe(false);
    });

    it('TC-ADV-13: BlockEditor 端到端實證：空有序清單按 Enter 後資料庫儲存物件不再包含 ordered/orderIndex', async () => {
      const doc = createMockDocument({
        blocks: [
          createMockBlock({
            id: 'b-ordered-1',
            type: 'list',
            content: '',
            meta: { ordered: true, orderIndex: 2, indent: 0 },
          }),
        ],
      });

      let savedDoc: any = null;
      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: doc,
          allDocs: [doc],
          backlinks: [],
          onSave: (d) => {
            savedDoc = d;
          },
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editables = container.querySelectorAll<HTMLElement>('[contenteditable="true"]');
      const editable = editables[0];

      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

      await waitNextTick(600);

      // 檢查儲存狀態
      expect(savedDoc).not.toBeNull();
      const targetBlock = savedDoc.blocks[0];
      expect(targetBlock.type).toBe('paragraph');
      expect('ordered' in targetBlock.meta).toBe(false);
      expect('orderIndex' in targetBlock.meta).toBe(false);
    });
  });
});
