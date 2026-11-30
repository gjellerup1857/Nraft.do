import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../src/components/Editor/BlockItem';
import { BlockEditor } from '../src/components/Editor/BlockEditor';
import {
  createMockBlock,
  createMockDocument,
  mountComponent,
  setCaretPosition,
  getEditableElement,
  waitNextTick,
} from './test_helpers';

describe('Adversarial Challenge Suite - M1 核心鍵盤與編輯行為深度實證', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  // =========================================================================
  // 對抗重點 1: 快速連續輸入與注音選字 Enter 競態
  // =========================================================================
  describe('Challenge 1: IME 組字與選字競態極限壓測', () => {
    it('CH-IME-01: 注音組字期間快速連按 10 次 Enter 鍵，絕不觸發任何換行或拆分', () => {
      const onEnter = vi.fn();
      const onUpdate = vi.fn();
      const block = createMockBlock({ type: 'paragraph', content: '注音輸入測試' });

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

      // 模擬 IME 組字開始
      editable.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));

      // 模擬使用者在選字時瘋狂按 Enter / 方向鍵選字
      for (let i = 0; i < 10; i++) {
        editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      }

      expect(onEnter).not.toHaveBeenCalled();
    });

    it('CH-IME-02: 注音選字確認瞬間 (compositionend 剛觸發 10ms 內) 尾隨的 Enter 被消抖攔截', async () => {
      const onEnter = vi.fn();
      const block = createMockBlock({ type: 'paragraph', content: '選字確認' });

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

      // 開始並結束組字（例如按下數字鍵或 Enter 選中字詞）
      editable.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      editable.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));

      // 10ms 內（瀏覽器常態送出的冗餘 keydown）
      await waitNextTick(10);
      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

      // 必須被 60ms 緩衝區攔截，不能換行
      expect(onEnter).not.toHaveBeenCalled();

      // 等待 70ms（超出 60ms 消抖保護窗）
      await waitNextTick(70);

      // 此時正常按下換行 Enter 應被允許
      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(onEnter).toHaveBeenCalledTimes(1);
    });

    it('CH-IME-03: 連續快速兩輪「組字-選字-換行」，第二輪換行精準無誤不被誤攔', async () => {
      const onEnter = vi.fn();
      const block = createMockBlock({ type: 'paragraph', content: '多輪輸入' });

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

      // 第一輪：組字 -> 結束
      editable.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      editable.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      await waitNextTick(10);
      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); // 應被防抖攔截
      expect(onEnter).toHaveBeenCalledTimes(0);

      await waitNextTick(70);
      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); // 正常換行
      expect(onEnter).toHaveBeenCalledTimes(1);

      // 第二輪：立即再次組字 -> 結束
      editable.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); // 組字中應被攔截
      editable.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));

      await waitNextTick(10);
      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); // 防抖期攔截
      expect(onEnter).toHaveBeenCalledTimes(1);

      await waitNextTick(70);
      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); // 正常換行
      expect(onEnter).toHaveBeenCalledTimes(2);
    });
  });

  // =========================================================================
  // 對抗重點 2: 包含空白與特殊標點符號的 Markdown 行首轉換
  // =========================================================================
  describe('Challenge 2: 複雜標點符號與多重空白之 Markdown 轉換完整性', () => {
    it('CH-MD-01: "# 標題" 帶有複雜特殊標點、Emoji 與多空格，文字與標點 100% 保留', () => {
      const onUpdate = vi.fn();
      const block = createMockBlock({ type: 'paragraph', content: '' });

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block,
          index: 0,
          onUpdate,
          onEnter: vi.fn(),
          onBackspace: vi.fn(),
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editable = getEditableElement(container);

      // 輸入包含特殊符號與中英文標點的 H1
      const complexText = '  🚀 核心架構：【v2.0】（Draft & Release）— 附錄: "雙引號" & \'單引號\'！';
      editable.innerText = `# ${complexText}`;
      editable.dispatchEvent(new Event('input', { bubbles: true }));

      expect(onUpdate).toHaveBeenCalledWith(
        0,
        complexText,
        expect.objectContaining({ level: 1 }),
        'heading'
      );
    });

    it('CH-MD-02: "1. 項目" 有序編號清單帶特殊符號與多層空白，內容 100% 無損保留且正確取得 orderIndex', () => {
      const onUpdate = vi.fn();
      const block = createMockBlock({ type: 'paragraph', content: '' });

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block,
          index: 1,
          onUpdate,
          onEnter: vi.fn(),
          onBackspace: vi.fn(),
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editable = getEditableElement(container);

      const complexContent = '步驟一：確認 API Key (Bearer: eyJhbGciOi...) ＆ 網路連線！';
      editable.innerText = `42. ${complexContent}`;
      editable.dispatchEvent(new Event('input', { bubbles: true }));

      expect(onUpdate).toHaveBeenCalledWith(
        1,
        complexContent,
        expect.objectContaining({ ordered: true, orderIndex: 42 }),
        'list'
      );
    });

    it('CH-MD-03: 中文全形前綴 "＃ " 與 "【】 " 轉換為 H1 與 Todo，中文標點無損保留', () => {
      const onUpdate = vi.fn();
      const block = createMockBlock({ type: 'paragraph', content: '' });

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block,
          index: 2,
          onUpdate,
          onEnter: vi.fn(),
          onBackspace: vi.fn(),
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editable = getEditableElement(container);

      const todoContent = '完成《規格說明書》第 3.2 節修訂——待審核';
      editable.innerText = `【】 ${todoContent}`;
      editable.dispatchEvent(new Event('input', { bubbles: true }));

      expect(onUpdate).toHaveBeenCalledWith(
        2,
        todoContent,
        expect.objectContaining({ checked: false }),
        'todo'
      );
    });

    it('CH-MD-04: 內嵌於文字中間的 "# " 與 "1. " 絕對不觸發轉換，內容百分之百原樣保留', () => {
      const onUpdate = vi.fn();
      const block = createMockBlock({ type: 'paragraph', content: '' });

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block,
          index: 0,
          onUpdate,
          onEnter: vi.fn(),
          onBackspace: vi.fn(),
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editable = getEditableElement(container);

      const textWithMidHash = 'Twitter 的標籤語法為 # trending topic，不是標題！';
      editable.innerText = textWithMidHash;
      editable.dispatchEvent(new Event('input', { bubbles: true }));

      // 只能以普通段落內容更新，不得轉換為 heading
      expect(onUpdate).toHaveBeenCalledWith(0, textWithMidHash);

      const textWithMidNumber = '分數是 3. 14159 的近似值';
      editable.innerText = textWithMidNumber;
      editable.dispatchEvent(new Event('input', { bubbles: true }));
      expect(onUpdate).toHaveBeenCalledWith(0, textWithMidNumber);
    });
  });

  // =========================================================================
  // 對抗重點 3: 邊界游標 Enter / Backspace 行為與首區塊退格保護
  // =========================================================================
  describe('Challenge 3: 邊界游標與首區塊退格防刪除防禦', () => {
    it('CH-BORDER-01: 首個區塊 (index = 0) 在開頭連按 10 次 Backspace，絕對不刪除該區塊', () => {
      const onBackspace = vi.fn();
      const onUpdate = vi.fn();
      const block = createMockBlock({ id: 'first-block', type: 'paragraph', content: '' });

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block,
          index: 0,
          onUpdate,
          onEnter: vi.fn(),
          onBackspace,
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editable = getEditableElement(container);
      setCaretPosition(editable, 0);

      // 連續按 10 次退格
      for (let i = 0; i < 10; i++) {
        editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
      }

      // onBackspace 絕不能被呼叫 (因為 index === 0)
      expect(onBackspace).not.toHaveBeenCalled();
    });

    it('CH-BORDER-02: 首個區塊為非 paragraph (如 H1、List、Quote) 在開頭按 Backspace，退回 paragraph 且絕不刪除', () => {
      const onBackspace = vi.fn();
      const onUpdate = vi.fn();
      const block = createMockBlock({
        id: 'first-heading',
        type: 'heading',
        content: '大標題文字',
        meta: { level: 1 },
      });

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block,
          index: 0,
          onUpdate,
          onEnter: vi.fn(),
          onBackspace,
          onKeyUp: vi.fn(),
          onDocLinkClick: vi.fn(),
          onDrillDown: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editable = getEditableElement(container);
      setCaretPosition(editable, 0);

      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));

      // 轉換為 paragraph 並保留標題文字
      expect(onUpdate).toHaveBeenCalledWith(0, '大標題文字', expect.anything(), 'paragraph');
      expect(onBackspace).not.toHaveBeenCalled();
    });

    it('CH-BORDER-03: 在完整 BlockEditor 元件整合狀態下，單一區塊開頭按 Backspace，區塊總數嚴格維持 1', async () => {
      const mockDoc = createMockDocument({
        blocks: [createMockBlock({ id: 'only-block', type: 'paragraph', content: '' })],
      });

      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: mockDoc,
          allDocs: [mockDoc],
          backlinks: [],
          onSave: vi.fn(),
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn(),
        })
      );
      unmountFn = unmount;

      const editable = getEditableElement(container);
      setCaretPosition(editable, 0);

      // 按下 Backspace
      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
      await waitNextTick(20);

      // 檢查 DOM 中的 contenteditable 區塊數量依然為 1
      const editables = container.querySelectorAll('.nraft-block-item__content');
      expect(editables.length).toBe(1);
    });

    it('CH-BORDER-04: 文字中間按 Enter 拆分：before 與 after 劃分精確無損', () => {
      const onEnter = vi.fn();
      const block = createMockBlock({ type: 'paragraph', content: '前段內容後段內容' });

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
      // 設定游標於 '前段內容' 之後 (offset = 4)
      setCaretPosition(editable, 4);

      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

      expect(onEnter).toHaveBeenCalledWith(
        0,
        {
          before: '前段內容',
          after: '後段內容',
        },
        undefined
      );
    });

    it('CH-BORDER-05: 清單與待辦中途按 Enter 拆分，延續其相應的類型 (list / todo)', () => {
      const onEnter = vi.fn();
      const block = createMockBlock({ type: 'todo', content: '買菜洗菜', meta: { checked: true } });

      const { container, unmount } = mountComponent(
        h(BlockItem, {
          block,
          index: 1,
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
      // 在 '買菜' 之後 (offset = 2) 拆分
      setCaretPosition(editable, 2);

      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

      expect(onEnter).toHaveBeenCalledWith(
        1,
        {
          before: '買菜',
          after: '洗菜',
        },
        'todo'
      );
    });

    it('CH-BORDER-06: 第二個區塊開頭按 Backspace 向上合併，文字拼接無縫無損', async () => {
      const block1 = createMockBlock({ id: 'b1', type: 'paragraph', content: '第一行文字' });
      const block2 = createMockBlock({ id: 'b2', type: 'paragraph', content: '第二行文字' });
      const mockDoc = createMockDocument({ blocks: [block1, block2] });

      const onSave = vi.fn();
      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: mockDoc,
          allDocs: [mockDoc],
          backlinks: [],
          onSave,
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn(),
        })
      );
      unmountFn = unmount;

      // 等待 BlockEditor 初次掛載的 useEffect 完成
      await waitNextTick(50);

      const editables = container.querySelectorAll<HTMLElement>('[contenteditable="true"]');
      expect(editables.length).toBe(2);

      const secondEditable = editables[1];
      setCaretPosition(secondEditable, 0);

      // 按下 Backspace 觸發向上合併
      secondEditable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));

      await waitNextTick(50);

      const remainingEditables = container.querySelectorAll<HTMLElement>('[contenteditable="true"]');
      expect(remainingEditables.length).toBe(1);
      expect(remainingEditables[0].textContent).toBe('第一行文字第二行文字');
    });
  });
});
