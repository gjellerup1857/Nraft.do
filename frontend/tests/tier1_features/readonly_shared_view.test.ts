import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { h } from 'preact';
import { TableBlockItem } from '../../src/components/Editor/TableBlockItem';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { isSharedDocView } from '../../src/state/ui';
import { token } from '../../src/state/auth';
import { currentDocRole } from '../../src/state/docs';
import { createMockBlock, createMockDocument, mountComponent, waitNextTick } from '../test_helpers';

describe('唯讀與分享模式防寫控制項測試套件 (Read-Only & Shared View Protection)', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    isSharedDocView.value = false;
    currentDocRole.value = 'owner';
    token.value = 'test-mock-token';
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    isSharedDocView.value = false;
    currentDocRole.value = 'owner';
    token.value = null;
  });

  // ──────────────────────────────────────────
  // 1. TableBlockItem 唯讀模式下控制項全面隱藏與防寫
  // ──────────────────────────────────────────
  it('TC-RO-01: TableBlockItem 在 readOnly={true} 下徹底移除垃圾桶刪除、更多選項、新增欄列與底部按鈕', () => {
    const onUpdate = vi.fn();
    const onDeleteBlock = vi.fn();
    const onInsertBlockBelow = vi.fn();

    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['品名', '單價', '數量'],
        tableRows: [
          ['蘋果', '30', '5'],
          ['香蕉', '20', '10'],
        ],
      },
    });

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block,
        index: 0,
        readOnly: true,
        onUpdate,
        onDeleteBlock,
        onInsertBlockBelow,
      })
    );
    unmountFn = unmount;

    // 1. 右上角操作按鈕全面不存在：垃圾桶刪除、更多按鈕、快速新增列按鈕
    expect(container.querySelector('.nui-table-delete-action-btn')).toBeNull();
    expect(container.querySelector('.nui-table-btn--more')).toBeNull();
    expect(container.querySelector('.nui-table-header-bar__right')).toBeNull();

    // 2. 左側標籤旁新增欄位按鈕「+」徹底隱藏
    expect(container.querySelector('.nui-table-add-view-btn')).toBeNull();

    // 3. 標頭最右側 hover 新增欄位「+」徹底隱藏
    expect(container.querySelector('.nui-table-th--add-col')).toBeNull();
    expect(container.querySelector('.nui-table-add-col-btn')).toBeNull();

    // 4. 表頭刪除欄按鈕「×」與欄寬拖曳把手隱藏
    expect(container.querySelector('.nui-table-col-del-btn')).toBeNull();
    expect(container.querySelector('.nui-table-col-resizer')).toBeNull();

    // 5. 標頭文字不可編輯 contentEditable === 'false'
    const thTitles = container.querySelectorAll('.nui-table-th-title');
    expect(thTitles.length).toBe(3);
    thTitles.forEach((th) => {
      expect(th.getAttribute('contenteditable')).toBe('false');
    });

    // 6. 列序號 hover 操作列（插入列「+」、刪除列「×」）徹底隱藏
    expect(container.querySelector('.nui-table-row-actions')).toBeNull();

    // 7. 表格底部列（「+ 新增一列」、「+ 在下方新增區塊」）徹底隱藏
    expect(container.querySelector('.nui-table-bottom-bar')).toBeNull();
    expect(container.querySelector('.nui-table-bottom-add-btn')).toBeNull();
  });

  it('TC-RO-02: TableBlockItem 在 readOnly={true} 下禁止雙擊編輯、鍵盤輸入與智慧填滿拖曳', async () => {
    const onUpdate = vi.fn();
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['A', 'B'],
        tableRows: [['100', '200']],
      },
    });

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block,
        index: 0,
        readOnly: true,
        onUpdate,
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    const firstCell = container.querySelector('td.nui-mini-table__cell') as HTMLElement;
    expect(firstCell).not.toBeNull();

    // 雙擊儲存格
    firstCell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await waitNextTick();

    // 驗證絕不出現浮起編輯卡片輸入框
    expect(container.querySelector('.nui-table-editing-card-input')).toBeNull();

    // 嘗試在 table wrap 按下 Enter 鍵或字元鍵
    const tableWrap = container.querySelector('.nraft-block-item__table-wrap') as HTMLElement;
    tableWrap.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    tableWrap.dispatchEvent(new KeyboardEvent('keydown', { key: 'X', bubbles: true }));
    await waitNextTick();
    expect(container.querySelector('.nui-table-editing-card-input')).toBeNull();

    // 驗證不出現 Excel 智慧填滿把手
    expect(container.querySelector('.nui-table-fill-handle')).toBeNull();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  // ──────────────────────────────────────────
  // 2. BlockItem 唯讀模式下握把隱藏與 contentEditable=false
  // ──────────────────────────────────────────
  it('TC-RO-03: BlockItem 在 readOnly={true} 下隱藏行首拖曳握把 (:::) 且所有文本 contentEditable 為 false', () => {
    const onUpdate = vi.fn();
    const onDeleteBlock = vi.fn();

    // 測試段落
    const pBlock = createMockBlock({ type: 'paragraph', content: '唯讀內文測試' });
    const { container: pCont, unmount: pUnmount } = mountComponent(
      h(BlockItem, {
        block: pBlock,
        index: 0,
        readOnly: true,
        onUpdate,
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onDeleteBlock,
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );

    // 驗證無握把與刪除選單
    expect(pCont.querySelector('.nraft-block-item__handle-wrap')).toBeNull();
    expect(pCont.querySelector('.nraft-block-item__handle')).toBeNull();

    // 驗證 paragraph 的 contenteditable 為 false
    const pEl = pCont.querySelector('.nraft-block-item__paragraph');
    expect(pEl?.getAttribute('contenteditable')).toBe('false');

    pUnmount();

    // 測試待辦事項 (Todo)
    const todoBlock = createMockBlock({ type: 'todo', content: '唯讀待辦事項', meta: { checked: false } });
    const { container: tCont, unmount: tUnmount } = mountComponent(
      h(BlockItem, {
        block: todoBlock,
        index: 0,
        readOnly: true,
        onUpdate,
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onDeleteBlock,
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );

    // 待辦 checkbox 必須為 disabled
    const checkbox = tCont.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox.disabled).toBe(true);
    // 待辦文字 contenteditable 為 false
    const todoText = tCont.querySelector('.nraft-block-item__todo-text');
    expect(todoText?.getAttribute('contenteditable')).toBe('false');

    tUnmount();
  });

  // ──────────────────────────────────────────
  // 3. BlockEditor 端到端唯讀模式驗證
  // ──────────────────────────────────────────
  it('TC-RO-04: BlockEditor 在 readOnly={true} 下，標題防寫、底端新增區塊隱藏、浮動選單禁用', async () => {
    const doc = createMockDocument({
      title: '公開唯讀分享筆記',
      blocks: [
        createMockBlock({ id: 'b1', type: 'heading', content: '唯讀大標題', meta: { level: 1 } }),
        createMockBlock({
          id: 'b2',
          type: 'table',
          meta: {
            tableHeaders: ['標題 1', '標題 2'],
            tableRows: [['A', 'B']],
          },
        }),
      ],
    });

    const onSave = vi.fn();

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        readOnly: true,
        onSave,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
      })
    );
    unmountFn = unmount;

    // 1. 文檔標題 input 具備 readOnly 且 disabled
    const titleInput = container.querySelector('.nraft-editor__title-input') as HTMLInputElement;
    expect(titleInput).not.toBeNull();
    expect(titleInput.readOnly).toBe(true);
    expect(titleInput.disabled).toBe(true);

    // 2. 表格所有修改/刪除按鈕皆不存在
    expect(container.querySelector('.nui-table-delete-action-btn')).toBeNull();
    expect(container.querySelector('.nui-table-btn--more')).toBeNull();
    expect(container.querySelector('.nui-table-action-icon-btn')).toBeNull();
    expect(container.querySelector('.nui-table-bottom-bar')).toBeNull();

    // 3. 行首握把皆不存在
    expect(container.querySelectorAll('.nraft-block-item__handle-wrap').length).toBe(0);

    // 4. 畫布底端追加段落感應區隱藏
    expect(container.querySelector('.nui-canvas-bottom-append-zone')).toBeNull();

    // 5. 驗證容器帶有 .nraft-editor--readonly 樣式類別
    expect(container.querySelector('.nraft-editor--readonly')).not.toBeNull();
  });

  it('TC-RO-05: 訪客開啟分享連結 (isSharedDocView=true 且無 token 或 currentDocRole=viewer) 自動啟動唯讀防禦', async () => {
    isSharedDocView.value = true;
    token.value = ''; // 未登入
    currentDocRole.value = 'viewer';

    const doc = createMockDocument({
      title: '外部訪客分享頁面',
      blocks: [
        createMockBlock({
          id: 't-1',
          type: 'table',
          meta: {
            tableHeaders: ['項目', '備註'],
            tableRows: [['測試資料', '唯讀']],
          },
        }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
      })
    );
    unmountFn = unmount;

    // 自動依 currentDocRole.value === 'viewer' 或 !token.value 啟用唯讀
    expect(container.querySelector('.nui-table-delete-action-btn')).toBeNull();
    expect(container.querySelector('.nui-table-bottom-bar')).toBeNull();

    const titleInput = container.querySelector('.nraft-editor__title-input') as HTMLInputElement;
    expect(titleInput.readOnly).toBe(true);
  });

  it('TC-RO-06: 傳入 canEdit={false} 亦能等效啟動唯讀防護', async () => {
    const doc = createMockDocument({
      title: '唯讀權限測試',
      blocks: [
        createMockBlock({
          id: 't-2',
          type: 'table',
          meta: {
            tableHeaders: ['X', 'Y'],
            tableRows: [['1', '2']],
          },
        }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        canEdit: false,
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.querySelector('.nui-table-delete-action-btn')).toBeNull();
    expect(container.querySelector('.nui-table-bottom-bar')).toBeNull();
    expect(container.querySelector('.nui-canvas-bottom-append-zone')).toBeNull();
    const titleInput = container.querySelector('.nraft-editor__title-input') as HTMLInputElement;
    expect(titleInput.readOnly).toBe(true);
  });

  // ──────────────────────────────────────────
  // 4. 訪客分享視圖縱深防護極限驗證 (Defense-in-Depth)
  // ──────────────────────────────────────────
  it('TC-RO-07: TableBlockItem 縱深防禦：未登入訪問分享網址時，即便傳入 readOnly={false} 仍強制唯讀並隱藏刪除與修改工具', () => {
    isSharedDocView.value = true;
    token.value = null; // 訪客未登入
    currentDocRole.value = 'viewer';

    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['項目', '內容'],
        tableRows: [['產品名稱', 'Relate']],
      },
    });

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block,
        index: 0,
        readOnly: false, // 刻意傳入 false 考驗組件自身信號防護
        onUpdate: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    // 1. 垃圾桶按鈕與整組右上角控制列絕不渲染
    expect(container.querySelector('.nui-table-delete-action-btn')).toBeNull();
    expect(container.querySelector('.nui-table-header-bar__right')).toBeNull();

    // 2. 左上與右上新增欄位「+」按鈕絕不渲染
    expect(container.querySelector('.nui-table-add-view-btn')).toBeNull();
    expect(container.querySelector('.nui-table-th--add-col')).toBeNull();

    // 3. 欄位標頭不可編輯且無 hover 修改提示
    const thTitle = container.querySelector('.nui-table-th-title') as HTMLElement;
    expect(thTitle.getAttribute('contenteditable')).toBe('false');
    const thWrapper = container.querySelector('.nui-table-th-item') as HTMLElement;
    expect(thWrapper.getAttribute('title')).toBeNull();

    // 4. 表格底部新增列控制欄絕不渲染
    expect(container.querySelector('.nui-table-bottom-bar')).toBeNull();
  });

  it('TC-RO-08: BlockItem 縱深防禦：未登入訪問分享網址時，標題、段落、卡片、頁面 contentEditable 嚴格為 false', () => {
    isSharedDocView.value = true;
    token.value = null; // 訪客未登入
    currentDocRole.value = 'viewer';

    // 測試段落
    const pBlock = createMockBlock({ type: 'paragraph', content: '這是訪客閱讀的段落' });
    const { container: pCont, unmount: pUnmount } = mountComponent(
      h(BlockItem, {
        block: pBlock,
        index: 0,
        readOnly: false, // 刻意傳入 false
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
      })
    );
    const pText = pCont.querySelector('.nraft-block-item__paragraph');
    expect(pText?.getAttribute('contenteditable')).toBe('false');
    pUnmount();

    // 測試大標題
    const hBlock = createMockBlock({ type: 'heading', content: '這是訪客閱讀的大標題', meta: { level: 1 } });
    const { container: hCont, unmount: hUnmount } = mountComponent(
      h(BlockItem, {
        block: hBlock,
        index: 0,
        readOnly: false, // 刻意傳入 false
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
      })
    );
    const hText = hCont.querySelector('.nraft-block-item__heading');
    expect(hText?.getAttribute('contenteditable')).toBe('false');
    hUnmount();
  });
});
