import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { TableBlockItem } from '../../src/components/Editor/TableBlockItem';
import { shiftFormula } from '../../src/utils/tableFormula';
import { createMockBlock, mountComponent, waitNextTick } from '../test_helpers';

describe('TableBlockItem - 表格互動與深化功能測試', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-TBL-01: 正確渲染預設表頭與儲存格', () => {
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
        onUpdate: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    const ths = container.querySelectorAll('.nui-mini-table th');
    expect(ths.length).toBeGreaterThanOrEqual(4); // 序號 + 3 個欄位 + 尾端按鈕

    const rows = container.querySelectorAll('.nui-mini-table tbody tr');
    expect(rows.length).toBe(2);
  });

  it('TC-TBL-02: 儲存格支援公式計算，如 =SUM 與四則運算', () => {
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['A', 'B'],
        tableRows: [
          ['10', '20'],
          ['=A1+B1', '=SUM(A1:B1)'],
        ],
      },
    });

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    const cells = container.querySelectorAll('.nui-mini-table tbody tr:nth-child(2) td.nui-mini-table__cell');
    expect(cells[0].textContent?.trim()).toBe('30');
    expect(cells[1].textContent?.trim()).toBe('30');
  });

  it('TC-TBL-03: 點擊刪除按鈕觸發二次確認對話框，取消不刪除，確認始刪除', async () => {
    const onDeleteBlock = vi.fn();
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['A'],
        tableRows: [['測試']],
      },
    });

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onDeleteBlock,
      })
    );
    unmountFn = unmount;

    // 初始狀態無確認框
    expect(container.querySelector('.nraft-table-delete-dialog')).toBeNull();

    // 點擊垃圾桶觸發二次確認
    const delBtn = container.querySelector('.nui-table-delete-action-btn') as HTMLButtonElement;
    delBtn.click();
    await waitNextTick();
    expect(container.querySelector('.nraft-table-delete-dialog')).not.toBeNull();

    // 點擊取消
    const cancelBtn = container.querySelector('.nraft-table-delete-dialog__cancel') as HTMLButtonElement;
    cancelBtn.click();
    await waitNextTick();
    expect(container.querySelector('.nraft-table-delete-dialog')).toBeNull();
    expect(onDeleteBlock).not.toHaveBeenCalled();

    // 再次點擊並點擊確認刪除
    delBtn.click();
    await waitNextTick();
    const confirmBtn = container.querySelector('.nraft-table-delete-dialog__confirm') as HTMLButtonElement;
    confirmBtn.click();
    await waitNextTick();
    expect(onDeleteBlock).toHaveBeenCalledWith(0);
  });

  it('TC-TBL-04: 點選儲存格呈現選中外框，按方向鍵可平滑導航', async () => {
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['A', 'B'],
        tableRows: [
          ['1', '2'],
          ['3', '4'],
        ],
      },
    });

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    const cells = container.querySelectorAll('td.nui-mini-table__cell');
    // 點選第 1 格 (0, 0)
    (cells[0] as HTMLElement).click();
    await waitNextTick();
    expect(cells[0].classList.contains('nui-mini-table__cell--selected')).toBe(true);

    // 模擬在 table wrap 按 ArrowRight 向右導航至 (0, 1)
    const wrap = container.querySelector('.nraft-block-item__table-wrap') as HTMLElement;
    wrap.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await waitNextTick();

    const updatedCells = container.querySelectorAll('td.nui-mini-table__cell');
    expect(updatedCells[1].classList.contains('nui-mini-table__cell--selected')).toBe(true);
  });

  it('TC-TBL-05: 表頭欄位字母圖示依序動態生成 A, B, C, D... 序號列維持 #', async () => {
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['標題 1', '標題 2', '標題 3', '標題 4'],
        tableRows: [['1', '2', '3', '4']],
      },
    });

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    // 檢查序號列標頭
    const indexTh = container.querySelector('th.nui-table-th--index');
    expect(indexTh?.textContent?.trim()).toBe('#');

    // 檢查各標題欄位的字母序號圖示
    const typeIcons = container.querySelectorAll('.nui-table-th-type-icon');
    expect(typeIcons.length).toBe(4);
    expect(typeIcons[0].textContent?.trim()).toBe('A');
    expect(typeIcons[1].textContent?.trim()).toBe('B');
    expect(typeIcons[2].textContent?.trim()).toBe('C');
    expect(typeIcons[3].textContent?.trim()).toBe('D');
  });

  it('TC-TBL-06: 輸入公式時（以 = 開頭），滑鼠拖曳儲存格自動動態帶入單一座標或區域範圍', async () => {
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['項目', '數量', '小計'],
        tableRows: [
          ['10', '20', '0'],
          ['30', '40', '0'],
        ],
      },
    });

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    // 雙擊第 2 列第 3 欄 (row 1, col 2) 進入編輯模式
    const cells = container.querySelectorAll('td.nui-mini-table__cell');
    const targetCell = cells[5] as HTMLElement; // row 1, col 2
    targetCell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await waitNextTick();

    const input = container.querySelector('.nui-table-editing-card-input') as HTMLInputElement;
    expect(input).not.toBeNull();

    // 模擬使用者輸入 =SUM(
    input.value = '=SUM(';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    // 1. 在 row 0, col 0 (A1) 按下滑鼠左鍵
    const cellA1 = cells[0] as HTMLElement;
    cellA1.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    await waitNextTick();

    // 驗證立即帶入 A1
    expect(input.value).toBe('=SUM(A1)');
    expect(cells[0].classList.contains('nui-mini-table__cell--formula-selecting')).toBe(true);

    // 2. 滑鼠拖曳滑入 row 1, col 1 (B2)
    const cellB2 = cells[4] as HTMLElement;
    cellB2.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await waitNextTick();

    // 驗證動態展開為矩形範圍 A1:B2
    expect(input.value).toBe('=SUM(A1:B2)');
    // A1, B1, A2, B2 都應具備 formula-selecting 樣式
    expect(cells[0].classList.contains('nui-mini-table__cell--formula-selecting')).toBe(true);
    expect(cells[1].classList.contains('nui-mini-table__cell--formula-selecting')).toBe(true);
    expect(cells[3].classList.contains('nui-mini-table__cell--formula-selecting')).toBe(true);
    expect(cells[4].classList.contains('nui-mini-table__cell--formula-selecting')).toBe(true);

    // 3. 放開滑鼠
    window.dispatchEvent(new MouseEvent('mouseup'));
    await waitNextTick();

    expect(input.value).toBe('=SUM(A1:B2)');
  });

  it('TC-TBL-07: shiftFormula 支援單一座標、範圍與四則運算之公式智慧相對位移', () => {
    // 向下移動 1 列
    expect(shiftFormula('=A1+B1', 1, 0)).toBe('=A2+B2');
    // 向下移動 2 列
    expect(shiftFormula('=A1*2', 2, 0)).toBe('=A3*2');
    // 向右移動 1 欄
    expect(shiftFormula('=A1+10', 0, 1)).toBe('=B1+10');
    // 範圍向下移動 1 列
    expect(shiftFormula('=SUM(A1:B2)', 1, 0)).toBe('=SUM(A2:B3)');
    // 範圍同時向右 1 欄向下 1 列
    expect(shiftFormula('=AVERAGE(A1:A5)', 1, 1)).toBe('=AVERAGE(B2:B6)');
    // 越界防護（向上移動超出第 1 列）
    expect(shiftFormula('=A1+1', -2, 0)).toBe('=#REF!+1');
    // 普通文字維持原樣
    expect(shiftFormula('純文字內容', 1, 1)).toBe('純文字內容');
  });

  it('TC-TBL-08: 選中儲存格時顯示右下角填滿控點，向下拖曳可智慧位移複製公式', async () => {
    const onUpdate = vi.fn();
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['數量', '單價', '小計'],
        tableRows: [
          ['10', '5', '=A1*B1'],
          ['20', '8', ''],
          ['30', '10', ''],
        ],
      },
    });

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block,
        index: 0,
        onUpdate,
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    const cells = container.querySelectorAll('td.nui-mini-table__cell');
    // 點選第 1 列第 3 欄 (row 0, col 2)，即小計格 '=A1*B1'
    const targetCell = cells[2] as HTMLElement;
    targetCell.click();
    await waitNextTick();

    // 檢查儲存格處於 selected 狀態且出現填滿控點
    expect(targetCell.classList.contains('nui-mini-table__cell--selected')).toBe(true);
    const fillHandle = targetCell.querySelector('.nui-table-fill-handle') as HTMLElement;
    expect(fillHandle).not.toBeNull();

    // 1. 在 fill handle 按下滑鼠左鍵啟動拖曳填滿
    fillHandle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    await waitNextTick();

    // 2. 拖曳滑入第 3 列第 3 欄 (row 2, col 2)
    const cellRow2Col2 = cells[8] as HTMLElement;
    cellRow2Col2.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await waitNextTick();

    // 驗證覆蓋範圍內的儲存格都帶有 auto-filling 樣式
    expect(cells[2].classList.contains('nui-mini-table__cell--auto-filling')).toBe(true);
    expect(cells[5].classList.contains('nui-mini-table__cell--auto-filling')).toBe(true);
    expect(cells[8].classList.contains('nui-mini-table__cell--auto-filling')).toBe(true);

    // 3. 放開滑鼠完成填滿
    window.dispatchEvent(new MouseEvent('mouseup'));
    await waitNextTick();
    await waitNextTick();

    // 驗證 onUpdate 是否收到智慧位移後的公式
    expect(onUpdate).toHaveBeenCalled();
    const updatedMeta = onUpdate.mock.calls[0][2];
    const newRows = updatedMeta.tableRows;
    expect(newRows[0][2]).toBe('=A1*B1'); // 來源原公式
    expect(newRows[1][2]).toBe('=A2*B2'); // 向下位移 1 列智慧計算為 =A2*B2
    expect(newRows[2][2]).toBe('=A3*B3'); // 向下位移 2 列智慧計算為 =A3*B3
  });

  it('TC-TBL-09: 點擊表格底部的「+ 在下方新增區塊」，觸發 onInsertBlockBelow 回調', async () => {
    const onInsertBlockBelow = vi.fn();
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['A'],
        tableRows: [['測試']],
      },
    });

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block,
        index: 2,
        onUpdate: vi.fn(),
        onDeleteBlock: vi.fn(),
        onInsertBlockBelow,
      })
    );
    unmountFn = unmount;

    const insertBelowBtn = container.querySelector('.nui-table-bottom-add-btn--below') as HTMLButtonElement;
    expect(insertBelowBtn).not.toBeNull();
    insertBelowBtn.click();
    await waitNextTick();

    expect(onInsertBlockBelow).toHaveBeenCalledWith(2);
  });

  it('TC-TBL-10: 表格第一排徹底移除「表格」字樣與「+」按鈕，僅保留右側操作按鈕', () => {
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['A'],
        tableRows: [['測試']],
      },
    });

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    const headerBar = container.querySelector('.nui-table-header-bar');
    expect(headerBar).not.toBeNull();

    // 驗證第一排沒有「表格」與「+」按鈕
    expect(headerBar!.querySelector('.nui-table-view-tab')).toBeNull();
    expect(headerBar!.querySelector('.nui-table-add-view-btn')).toBeNull();

    // 驗證右側功能列仍然完整保留 (⊕, ⊶, 刪除按鈕)
    const rightBar = headerBar!.querySelector('.nui-table-header-bar__right');
    expect(rightBar).not.toBeNull();
    expect(rightBar!.querySelector('.nui-table-action-icon-btn')).not.toBeNull();
    expect(rightBar!.querySelector('.nui-table-btn--more')).not.toBeNull();
    expect(rightBar!.querySelector('.nui-table-delete-action-btn')).not.toBeNull();
  });

  it('TC-TBL-11: 點擊更多選項按鈕開啟選單時，table-wrap 帶有 has-active-menu class', async () => {
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['A'],
        tableRows: [['測試']],
      },
    });

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    const tableWrap = container.querySelector('.nraft-block-item__table-wrap');
    expect(tableWrap).not.toBeNull();
    expect(tableWrap!.classList.contains('has-active-menu')).toBe(false);

    // 點擊更多選項按鈕
    const moreBtn = container.querySelector('.nui-table-btn--more') as HTMLButtonElement;
    expect(moreBtn).not.toBeNull();
    moreBtn.click();
    await waitNextTick();

    // 驗證選單展開且 table-wrap 帶有 has-active-menu class
    expect(tableWrap!.classList.contains('has-active-menu')).toBe(true);
    expect(container.querySelector('.nraft-table-more-menu')).not.toBeNull();
  });

  it('TC-TBL-12: 滑鼠拖曳多個儲存格，形成矩形多選範圍並呈現 in-range 與邊界樣式', async () => {
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['A', 'B', 'C'],
        tableRows: [
          ['1', '2', '3'],
          ['4', '5', '6'],
          ['7', '8', '9'],
        ],
      },
    });

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    const cells = container.querySelectorAll('.nui-mini-table tbody td.nui-mini-table__cell');
    expect(cells.length).toBe(9);

    // 1. 在第 1 列第 1 欄 (0, 0) 按下滑鼠左鍵啟動多性格框選
    const cell00 = cells[0] as HTMLElement;
    cell00.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    await waitNextTick();

    // 2. 拖曳滑入第 2 列第 2 欄 (1, 1)
    const cell11 = cells[4] as HTMLElement;
    cell11.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await waitNextTick();

    // 3. 放開滑鼠完成框選
    window.dispatchEvent(new MouseEvent('mouseup'));
    await waitNextTick();

    // 驗證 (0,0), (0,1), (1,0), (1,1) 這四格都帶有 in-range 樣式
    expect(cells[0].classList.contains('nui-mini-table__cell--in-range')).toBe(true);
    expect(cells[1].classList.contains('nui-mini-table__cell--in-range')).toBe(true);
    expect(cells[3].classList.contains('nui-mini-table__cell--in-range')).toBe(true);
    expect(cells[4].classList.contains('nui-mini-table__cell--in-range')).toBe(true);

    // 驗證範圍外 (0,2), (2,2) 等不帶有 in-range
    expect(cells[2].classList.contains('nui-mini-table__cell--in-range')).toBe(false);
    expect(cells[8].classList.contains('nui-mini-table__cell--in-range')).toBe(false);
  });

  it('TC-TBL-13: 按住 Shift 鍵點擊儲存格，自動擴展為連續矩形多選範圍', async () => {
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['A', 'B'],
        tableRows: [
          ['1', '2'],
          ['3', '4'],
        ],
      },
    });

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    const cells = container.querySelectorAll('.nui-mini-table tbody td.nui-mini-table__cell');

    // 先點擊 (0, 0)
    (cells[0] as HTMLElement).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    window.dispatchEvent(new MouseEvent('mouseup'));
    await waitNextTick();

    // 按住 Shift 點擊 (1, 1)
    (cells[3] as HTMLElement).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, shiftKey: true }));
    await waitNextTick();

    // 驗證全部 4 格都在多選範圍內
    expect(cells[0].classList.contains('nui-mini-table__cell--in-range')).toBe(true);
    expect(cells[1].classList.contains('nui-mini-table__cell--in-range')).toBe(true);
    expect(cells[2].classList.contains('nui-mini-table__cell--in-range')).toBe(true);
    expect(cells[3].classList.contains('nui-mini-table__cell--in-range')).toBe(true);
  });

  it('TC-TBL-14: 在多選狀態下按 Backspace/Delete，批量清空範圍內所有儲存格', async () => {
    const onUpdate = vi.fn();
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['A', 'B'],
        tableRows: [
          ['10', '20'],
          ['30', '40'],
        ],
      },
    });

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block,
        index: 0,
        onUpdate,
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    const cells = container.querySelectorAll('.nui-mini-table tbody td.nui-mini-table__cell');

    // 框選 (0,0) 至 (1,1)
    (cells[0] as HTMLElement).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    (cells[3] as HTMLElement).dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    window.dispatchEvent(new MouseEvent('mouseup'));
    await waitNextTick();

    // 按 Backspace 鍵
    const tableWrap = container.querySelector('.nraft-block-item__table-wrap') as HTMLElement;
    tableWrap.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
    await waitNextTick();

    // 驗證 onUpdate 被調用且內容全部被清空
    expect(onUpdate).toHaveBeenCalled();
    const updatedRows = onUpdate.mock.calls[0][2].tableRows;
    expect(updatedRows).toEqual([
      ['', ''],
      ['', ''],
    ]);
  });

  it('TC-TBL-15: 支援 Shift + 方向鍵擴展多選區域，並支援鍵盤複製 TSV 格式', async () => {
    let copiedText = '';
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: vi.fn(async (text: string) => {
          copiedText = text;
        }),
      },
      configurable: true,
      writable: true,
    });

    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['A', 'B'],
        tableRows: [
          ['蘋果', '100'],
          ['香蕉', '200'],
        ],
      },
    });

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = () => {
      unmount();
      Object.assign(navigator, { clipboard: originalClipboard });
    };

    const cells = container.querySelectorAll('.nui-mini-table tbody td.nui-mini-table__cell');
    // 點擊 (0, 0)
    (cells[0] as HTMLElement).click();
    await waitNextTick();

    const tableWrap = container.querySelector('.nraft-block-item__table-wrap') as HTMLElement;

    // 按 Shift + ArrowRight 向右擴展選取至第 1 欄 (0, 1)
    tableWrap.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
    await waitNextTick();

    // 按 Shift + ArrowDown 向下擴展選取至第 2 列 (1, 1)
    tableWrap.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true }));
    await waitNextTick();

    // 驗證 4 格都在多選範圍中
    expect(cells[0].classList.contains('nui-mini-table__cell--in-range')).toBe(true);
    expect(cells[1].classList.contains('nui-mini-table__cell--in-range')).toBe(true);
    expect(cells[2].classList.contains('nui-mini-table__cell--in-range')).toBe(true);
    expect(cells[3].classList.contains('nui-mini-table__cell--in-range')).toBe(true);

    // 觸發 Cmd+C
    tableWrap.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true }));
    await waitNextTick();

    // 驗證 TSV 剪貼簿文字為 "蘋果\t100\n香蕉\t200"
    expect(copiedText).toBe('蘋果\t100\n香蕉\t200');
  });

  it('TC-TBL-16: 表格儲存格支援 Markdown 樣式渲染（如 **粗體**、`行內代碼`）', () => {
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['功能', '說明'],
        tableRows: [
          ['**自然語言查詢**', '請參閱 `README.md` 文件'],
          ['~~舊版通道~~', '重點 ==指標== 追蹤'],
        ],
      },
    });

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    const displays = container.querySelectorAll('.nui-table-cell-display');
    expect(displays.length).toBe(4);

    // 驗證第一格渲染出 <strong> 粗體
    expect(displays[0].querySelector('strong.nraft-inline-bold')).not.toBeNull();
    expect(displays[0].querySelector('strong.nraft-inline-bold')!.textContent).toBe('自然語言查詢');

    // 驗證第二格渲染出 <code> 行內代碼
    expect(displays[1].querySelector('code.nraft-inline-code')).not.toBeNull();
    expect(displays[1].querySelector('code.nraft-inline-code')!.textContent).toBe('README.md');

    // 驗證第三格渲染出 <del> 刪除線
    expect(displays[2].querySelector('del.nraft-inline-del')).not.toBeNull();
    expect(displays[2].querySelector('del.nraft-inline-del')!.textContent).toBe('舊版通道');

    // 驗證第四格渲染出 <mark> 高亮
    expect(displays[3].querySelector('mark.nraft-inline-mark')).not.toBeNull();
    expect(displays[3].querySelector('mark.nraft-inline-mark')!.textContent).toBe('指標');
  });
});
