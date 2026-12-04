import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { h } from 'preact';
import { TableBlockItem } from '../../src/components/Editor/TableBlockItem';
import { OutlineSidebar } from '../../src/components/Editor/OutlineSidebar';
import { createMockBlock, createMockDocument, mountComponent, waitNextTick } from '../test_helpers';

function getDataCell(container: HTMLElement, rowIdx: number, colIdx: number): HTMLTableCellElement {
  const rows = container.querySelectorAll('.nui-mini-table tbody tr');
  const row = rows[rowIdx] as HTMLTableRowElement | undefined;
  if (!row) throw new Error(`Missing table row ${rowIdx}`);
  const tds = row.querySelectorAll('td');
  // col 0 是行號欄，資料欄從 index + 1 開始
  const td = tds[colIdx + 1] as HTMLTableCellElement | undefined;
  if (!td) throw new Error(`Missing table cell (${rowIdx}, ${colIdx})`);
  return td;
}

function dispatchPointerClick(el: Element) {
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
}

describe('TableBlockItem - 單擊選取 / 再點進入編輯 互動回歸測試', () => {
  let unmountFn: (() => void) | null = null;
  let extraCleanup: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    if (extraCleanup) {
      extraCleanup();
      extraCleanup = null;
    }
  });

  it('TC-TBL-CLICK-01: 第一下點擊僅選中儲存格，已選中狀態下再點一下立即進入編輯', async () => {
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['操作', '觸發條件', '優先級'],
        tableRows: [
          ['查看密鑰', '點擊顯示按鈕', '高'],
          ['匯出報表', '點擊下載', '中'],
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

    const targetCell = getDataCell(container, 0, 1);

    // 1. 第一下完整指標點擊：選中但尚未開啟編輯輸入框
    dispatchPointerClick(targetCell);
    await waitNextTick();

    expect(targetCell.classList.contains('nui-mini-table__cell--selected')).toBe(true);
    expect(container.querySelector('.nui-table-editing-card-input')).toBeNull();

    // 2. 在已選中的狀態下再點一下：立即進入編輯模式
    dispatchPointerClick(targetCell);
    await waitNextTick();

    const input = container.querySelector('.nui-table-editing-card-input') as HTMLInputElement | null;
    expect(input).not.toBeNull();
    expect(input!.value).toBe('點擊顯示按鈕');
    expect(document.activeElement).toBe(input);
  });

  it('TC-TBL-CLICK-02: 正在編輯 A 格時點擊不同的 B 格，會儲存 A 格並只選中 B 格而非直接編輯 B 格', async () => {
    const onUpdate = vi.fn();
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['A', 'B'],
        tableRows: [
          ['蘋果', '30'],
          ['香蕉', '20'],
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

    const cellA = getDataCell(container, 0, 0);
    const cellB = getDataCell(container, 1, 1);

    // 兩下點擊進入 A 格編輯
    dispatchPointerClick(cellA);
    await waitNextTick();
    dispatchPointerClick(cellA);
    await waitNextTick();

    const inputA = container.querySelector('.nui-table-editing-card-input') as HTMLInputElement;
    expect(inputA).not.toBeNull();
    inputA.value = '水蜜桃';
    inputA.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    // 點擊不同的 B 格：應先提交 A 格且只停留在選中 B 格
    dispatchPointerClick(cellB);
    await waitNextTick();

    expect(onUpdate).toHaveBeenCalled();
    expect(cellB.classList.contains('nui-mini-table__cell--selected')).toBe(true);
    expect(container.querySelector('.nui-table-editing-card-input')).toBeNull();

    // 再對 B 格點一下，才進入 B 格編輯
    dispatchPointerClick(cellB);
    await waitNextTick();

    const inputB = container.querySelector('.nui-table-editing-card-input') as HTMLInputElement | null;
    expect(inputB).not.toBeNull();
    expect(inputB!.value).toBe('20');
  });

  it('TC-TBL-CLICK-03: 直接呼叫 DOM .click()（無前導 mousedown）同樣遵循第一下選中、第二下編輯', async () => {
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['項目', '備註'],
        tableRows: [['項目一', '說明一']],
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

    const cell = getDataCell(container, 0, 0);

    cell.click();
    await waitNextTick();
    expect(cell.classList.contains('nui-mini-table__cell--selected')).toBe(true);
    expect(container.querySelector('.nui-table-editing-card-input')).toBeNull();

    cell.click();
    await waitNextTick();
    const input = container.querySelector('.nui-table-editing-card-input') as HTMLInputElement | null;
    expect(input).not.toBeNull();
    expect(input!.value).toBe('項目一');
  });

  it('TC-TBL-CLICK-04: 從已選中的儲存格開始拖曳框選範圍時，不會誤觸進入編輯模式', async () => {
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

    const cell00 = getDataCell(container, 0, 0);
    const cell11 = getDataCell(container, 1, 1);

    // 先選中 (0, 0)
    dispatchPointerClick(cell00);
    await waitNextTick();
    expect(cell00.classList.contains('nui-mini-table__cell--selected')).toBe(true);

    // 在已選中的 (0, 0) 按住並拖過 (1, 1) 框選多格
    cell00.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    cell11.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    cell00.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    await waitNextTick();

    expect(container.querySelector('.nui-table-editing-card-input')).toBeNull();
    expect(cell11.classList.contains('nui-mini-table__cell--in-range')).toBe(true);
  });

  it('TC-TBL-CLICK-05: 焦點移出表格外時清除選取，之後重新點擊須從第一下選中開始', async () => {
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['欄位'],
        tableRows: [['內容']],
      },
    });

    const outsideButton = document.createElement('button');
    outsideButton.textContent = 'outside';
    document.body.appendChild(outsideButton);
    extraCleanup = () => outsideButton.remove();

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    const cell = getDataCell(container, 0, 0);
    const tableWrap = container.querySelector('.nraft-block-item__table-wrap') as HTMLElement;

    dispatchPointerClick(cell);
    await waitNextTick();
    expect(cell.classList.contains('nui-mini-table__cell--selected')).toBe(true);

    // 焦點離開封裝容器前往表格外部元件
    tableWrap.dispatchEvent(new FocusEvent('blur', { bubbles: false, relatedTarget: outsideButton }));
    await waitNextTick();

    expect(cell.classList.contains('nui-mini-table__cell--selected')).toBe(false);

    // 再次點擊時應是第一下選中而非直接編輯
    dispatchPointerClick(cell);
    await waitNextTick();
    expect(cell.classList.contains('nui-mini-table__cell--selected')).toBe(true);
    expect(container.querySelector('.nui-table-editing-card-input')).toBeNull();
  });

  it('TC-TBL-EDIT-INLINE-01: 點開儲存格採用原地自適應 textarea 編輯並高亮儲存格本體（不再浮動卡片），Shift+Enter 不退出編輯', async () => {
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['類別', '支援內容'],
        tableRows: [
          ['指標', '筆數、成功率、完成時間、\n交易金額、樣本量、手續費'],
          ['維度', '商戶、通道、銀行、時段'],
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

    const targetCell = getDataCell(container, 0, 1);

    // 雙擊進入編輯態
    targetCell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await waitNextTick();

    // 1. 儲存格本體掛載 --editing 高亮類名且不顯示填滿控點
    expect(targetCell.classList.contains('nui-mini-table__cell--editing')).toBe(true);
    expect(targetCell.querySelector('.nui-table-fill-handle')).toBeNull();

    // 2. 編輯控點為原地 textarea + 鏡像撐高層，保留多行文字與游標尾端定位
    const editor = targetCell.querySelector('.nui-table-editing-card-input') as HTMLTextAreaElement | null;
    expect(editor).not.toBeNull();
    expect(editor!.tagName).toBe('TEXTAREA');
    expect(editor!.value).toBe('筆數、成功率、完成時間、\n交易金額、樣本量、手續費');
    expect(targetCell.querySelector('.nui-table-cell-editor-mirror')).not.toBeNull();
    expect(document.activeElement).toBe(editor);

    // 3. 按 Shift+Enter 留在原儲存格內換行，不退出編輯
    editor!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }));
    await waitNextTick();
    expect(targetCell.classList.contains('nui-mini-table__cell--editing')).toBe(true);
    expect(targetCell.querySelector('.nui-table-editing-card-input')).not.toBeNull();

    // 4. 點擊編輯中儲存格本身的留白區（td）仍維持編輯狀態
    targetCell.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    await waitNextTick();
    expect(targetCell.classList.contains('nui-mini-table__cell--editing')).toBe(true);

    // 5. 驗證 SCSS 契約：移除圓角浮動陰影卡片，改採原地透明零內距 textarea 與儲存格高亮
    const scssContent = readFileSync(resolve(__dirname, '../../src/styles/main.scss'), 'utf-8');
    const editingSectionStart = scssContent.indexOf('.nui-table-cell-editor-wrap,');
    expect(editingSectionStart).toBeGreaterThan(-1);
    const editingSection = scssContent.slice(editingSectionStart, editingSectionStart + 1200);
    expect(editingSection).toContain('border-radius: 0;');
    expect(editingSection).toContain('box-shadow: none;');
    expect(editingSection).toContain('background: transparent;');
    expect(editingSection).not.toContain('border-radius: 12px');
    expect(scssContent).toContain('&--editing');
    expect(scssContent).toContain('td.nui-mini-table__cell--editing');
  });

  it('TC-TBL-EDIT-STUCK-01: 編輯格按 Enter 跳往下一列後再點擊其他儲存格，前格必須正常保存並退出編輯樣式（不卡死）', async () => {
    const onUpdate = vi.fn();
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['類別', '支援內容'],
        tableRows: [
          ['指標', '筆數、成功率'],
          ['維度', '商戶、通道、銀行、時段'],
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

    const cellRow0 = getDataCell(container, 0, 1);
    const cellRow1 = getDataCell(container, 1, 1);

    // 1. 進入第 1 列編輯，修改後按 Enter 跳至第 2 列（此路徑原會殘留 editSessionHandledRef=true）
    cellRow0.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await waitNextTick();
    const input0 = cellRow0.querySelector('.nui-table-editing-card-input') as HTMLTextAreaElement;
    expect(input0).not.toBeNull();
    input0.value = '筆數、成功率、完成時間';
    input0.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    input0.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await waitNextTick();

    // 確認已切至第 2 列進入編輯態，第 1 列不再處於編輯態
    expect(cellRow0.classList.contains('nui-mini-table__cell--editing')).toBe(false);
    expect(cellRow1.classList.contains('nui-mini-table__cell--editing')).toBe(true);
    const input1 = cellRow1.querySelector('.nui-table-editing-card-input') as HTMLTextAreaElement | null;
    expect(input1).not.toBeNull();
    expect(input1!.value).toBe('商戶、通道、銀行、時段');

    // 2. 在第 2 列編輯後，直接點擊回第 1 列（截圖 2 的觸發情境）
    input1!.value = '商戶、通道、銀行、時段、幣別';
    input1!.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    dispatchPointerClick(cellRow0);
    await waitNextTick();

    // 3. 驗證第 2 列已完全退出編輯態並寫入新值，絕不殘留任何編輯框或 --editing 樣式
    expect(container.querySelector('.nui-table-editing-card-input')).toBeNull();
    expect(container.querySelector('.nui-mini-table__cell--editing')).toBeNull();
    expect(cellRow1.classList.contains('nui-mini-table__cell--editing')).toBe(false);
    expect(cellRow0.classList.contains('nui-mini-table__cell--selected')).toBe(true);
    expect(cellRow1.textContent?.trim()).toBe('商戶、通道、銀行、時段、幣別');

    const lastCallMeta = onUpdate.mock.calls[onUpdate.mock.calls.length - 1][2];
    expect(lastCallMeta.tableRows[0][1]).toBe('筆數、成功率、完成時間');
    expect(lastCallMeta.tableRows[1][1]).toBe('商戶、通道、銀行、時段、幣別');
  });

  it('TC-TBL-EDIT-STUCK-02: Tab 連續編輯後點擊外部被 preventDefault 攔截 blur 的元素，全域安全網仍能提交並清除編輯態', async () => {
    const onUpdate = vi.fn();
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['A', 'B'],
        tableRows: [['舊A', '舊B']],
      },
    });

    const outsidePreventBtn = document.createElement('button');
    outsidePreventBtn.textContent = 'prevent-blur-outside';
    outsidePreventBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    document.body.appendChild(outsidePreventBtn);
    extraCleanup = () => outsidePreventBtn.remove();

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block,
        index: 0,
        onUpdate,
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    const cellA = getDataCell(container, 0, 0);
    const cellB = getDataCell(container, 0, 1);

    cellA.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await waitNextTick();

    const inputA = cellA.querySelector('.nui-table-editing-card-input') as HTMLTextAreaElement;
    inputA.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    await waitNextTick();

    const inputB = cellB.querySelector('.nui-table-editing-card-input') as HTMLTextAreaElement;
    expect(inputB).not.toBeNull();
    inputB.value = '新B';
    inputB.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    // 點擊會阻止 blur 與冒泡的外部按鈕
    outsidePreventBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    await waitNextTick();

    expect(container.querySelector('.nui-table-editing-card-input')).toBeNull();
    expect(container.querySelector('.nui-mini-table__cell--editing')).toBeNull();
    expect(container.querySelector('.nui-mini-table__cell--selected')).toBeNull();
    expect(cellB.textContent?.trim()).toBe('新B');
    const lastMeta = onUpdate.mock.calls[onUpdate.mock.calls.length - 1][2];
    expect(lastMeta.tableRows[0][1]).toBe('新B');
  });

  it('TC-TBL-EDIT-STUCK-03: 正常結束或 Escape 取消後，選中儲存格直接鍵盤打字進入編輯再失焦不會卡死且完整保存', async () => {
    const onUpdate = vi.fn();
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['A', 'B'],
        tableRows: [['1', '2']],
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

    const cellA = getDataCell(container, 0, 0);
    const cellB = getDataCell(container, 0, 1);
    const tableWrap = container.querySelector('.nraft-block-item__table-wrap') as HTMLElement;

    // 1. 先編輯 A 格並按 Escape 取消
    cellA.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await waitNextTick();
    const inputA = cellA.querySelector('.nui-table-editing-card-input') as HTMLTextAreaElement;
    inputA.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await waitNextTick();
    expect(container.querySelector('.nui-table-editing-card-input')).toBeNull();

    // 2. 單擊選中 B 格，再直接鍵盤打字 'K' 進入編輯
    dispatchPointerClick(cellB);
    await waitNextTick();
    tableWrap.dispatchEvent(new KeyboardEvent('keydown', { key: 'K', bubbles: true, cancelable: true }));
    await waitNextTick();

    const inputB = cellB.querySelector('.nui-table-editing-card-input') as HTMLTextAreaElement | null;
    expect(inputB).not.toBeNull();
    expect(inputB!.value).toBe('K');
    inputB!.value = 'KPI';
    inputB!.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    // 3. 失焦（或點 A 格）後應正確儲存並退出編輯態
    inputB!.dispatchEvent(new FocusEvent('blur', { bubbles: false }));
    await waitNextTick();

    expect(container.querySelector('.nui-table-editing-card-input')).toBeNull();
    expect(cellB.classList.contains('nui-mini-table__cell--editing')).toBe(false);
    expect(cellB.textContent?.trim()).toBe('KPI');
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate.mock.calls[0][2].tableRows[0][1]).toBe('KPI');
  });

  it('TC-TBL-EDIT-STUCK-04: 編輯中按住 Shift 點擊其他儲存格時，先保存退出編輯再擴展範圍選取', async () => {
    const onUpdate = vi.fn();
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['A', 'B'],
        tableRows: [
          ['甲', '乙'],
          ['丙', '丁'],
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

    const cell00 = getDataCell(container, 0, 0);
    const cell11 = getDataCell(container, 1, 1);

    cell00.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await waitNextTick();
    const input = cell00.querySelector('.nui-table-editing-card-input') as HTMLTextAreaElement;
    input.value = '甲-改';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    // 按住 Shift 點擊 (1, 1)
    cell11.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, shiftKey: true }));
    await waitNextTick();

    expect(container.querySelector('.nui-table-editing-card-input')).toBeNull();
    expect(container.querySelector('.nui-mini-table__cell--editing')).toBeNull();
    expect(cell00.classList.contains('nui-mini-table__cell--in-range')).toBe(true);
    expect(cell11.classList.contains('nui-mini-table__cell--in-range')).toBe(true);
    expect(onUpdate).toHaveBeenCalled();
    expect(onUpdate.mock.calls[0][2].tableRows[0][0]).toBe('甲-改');
  });
});

describe('OutlineSidebar - 視窗區塊 ScrollSpy 高亮與側邊欄自動位移測試', () => {
  let unmountFn: (() => void) | null = null;
  let scrollContainer: HTMLDivElement | null = null;

  beforeEach(() => {
    scrollContainer = document.createElement('div');
    scrollContainer.className = 'nraft-editor-scroll';
    document.body.appendChild(scrollContainer);
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    if (scrollContainer) {
      scrollContainer.remove();
      scrollContainer = null;
    }
    vi.restoreAllMocks();
  });

  function mockRect(el: Element, top: number, height: number) {
    Object.defineProperty(el, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        top,
        bottom: top + height,
        left: 0,
        right: 240,
        width: 240,
        height,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }),
    });
  }

  function makeScrollableEditorBlocks(idsAndTypes: Array<{ id: string; type: string; content: string; level?: number }>) {
    return idsAndTypes.map((spec, idx) => {
      const block = createMockBlock({
        id: spec.id,
        type: spec.type as any,
        content: spec.content,
        meta: spec.level ? { level: spec.level } : spec.type === 'card' ? { cardTitle: spec.content } : {},
      });

      const row = document.createElement('div');
      row.className = 'nraft-block-row';
      row.id = `block-${spec.id}`;
      row.setAttribute('data-block-index', String(idx));

      const focusTarget = document.createElement('div');
      focusTarget.tabIndex = 0;
      row.appendChild(focusTarget);

      scrollContainer!.appendChild(row);
      return { block, row, focusTarget };
    });
  }

  async function flushAnimationFrames() {
    await new Promise((resolve) => setTimeout(resolve, 40));
    await waitNextTick();
  }

  it('TC-OUTLINE-SPY-01: 視窗捲動時高亮對應標題與卡片區塊（含 aria-current 與底端短章節）', async () => {
    const specs = [
      { id: 'h-1', type: 'heading', content: '一、總覽', level: 1 },
      { id: 'c-1', type: 'card', content: '關鍵需求卡片' },
      { id: 'h-2', type: 'heading', content: '二、操作日誌', level: 2 },
      { id: 'p-1', type: 'paragraph', content: '內文說明' },
      { id: 'h-3', type: 'heading', content: '三、日誌儲存與查詢規範', level: 3 },
    ];
    const domList = makeScrollableEditorBlocks(specs);
    const doc = createMockDocument({
      title: '通道管理規格書',
      blocks: domList.map((d) => d.block),
    });

    // 設定捲動容器初始幾何
    let currentScrollTop = 0;
    Object.defineProperty(scrollContainer!, 'scrollTop', {
      configurable: true,
      get: () => currentScrollTop,
      set: (v) => {
        currentScrollTop = v;
      },
    });
    Object.defineProperty(scrollContainer!, 'clientHeight', { configurable: true, value: 600 });
    Object.defineProperty(scrollContainer!, 'scrollHeight', { configurable: true, value: 2400 });
    mockRect(scrollContainer!, 100, 600);

    // 初始位置：第一個標題在容器頂端下方 120px (> 48px)
    mockRect(domList[0].row, 220, 48);
    mockRect(domList[1].row, 520, 120);
    mockRect(domList[2].row, 950, 48);
    mockRect(domList[3].row, 1100, 80);
    mockRect(domList[4].row, 1650, 40);

    const { container, unmount } = mountComponent(
      h(OutlineSidebar, {
        document: doc,
        onJumpToBlock: vi.fn(),
      })
    );
    unmountFn = unmount;
    await flushAnimationFrames();

    // 1. 頂端狀態應高亮文件 root 標題
    const rootItem = container.querySelector('[data-outline-id="root"]') as HTMLElement;
    expect(rootItem.classList.contains('nraft-outline-item--active')).toBe(true);
    expect(rootItem.getAttribute('aria-current')).toBe('true');

    // 2. 捲動使卡片 c-1 進入頂部觸發區（triggerY = 100 + 150 = 250）
    currentScrollTop = 500;
    mockRect(domList[0].row, -120, 48);
    mockRect(domList[1].row, 180, 120);
    mockRect(domList[2].row, 560, 48);
    mockRect(domList[4].row, 1200, 40);
    scrollContainer!.dispatchEvent(new Event('scroll'));
    await flushAnimationFrames();

    const cardItem = container.querySelector('[data-outline-id="c-1"]') as HTMLElement;
    expect(cardItem.classList.contains('nraft-outline-item--active')).toBe(true);
    expect(cardItem.getAttribute('aria-current')).toBe('true');
    expect(rootItem.getAttribute('aria-current')).toBeNull();

    // 3. 捲動至文件底端：即使最後短標題 h-3 在視窗中段 (top: 500 <= bottom - 20)，仍正確高亮
    currentScrollTop = 1800;
    mockRect(domList[0].row, -1400, 48);
    mockRect(domList[1].row, -1000, 120);
    mockRect(domList[2].row, 120, 48);
    mockRect(domList[4].row, 500, 40);
    scrollContainer!.dispatchEvent(new Event('scroll'));
    await flushAnimationFrames();

    const h3Item = container.querySelector('[data-outline-id="h-3"]') as HTMLElement;
    expect(h3Item.classList.contains('nraft-outline-item--active')).toBe(true);
    expect(h3Item.getAttribute('aria-current')).toBe('true');
  });

  it('TC-OUTLINE-SPY-02: 編輯區內聚焦某個非標題區塊（如內文或表格）時，高亮所屬上層章節', async () => {
    const specs = [
      { id: 'h-1', type: 'heading', content: '一、總覽', level: 1 },
      { id: 'h-2', type: 'heading', content: '二、操作日誌', level: 2 },
      { id: 't-1', type: 'table', content: '' },
    ];
    const domList = makeScrollableEditorBlocks(specs);
    const doc = createMockDocument({
      title: '規格',
      blocks: domList.map((d) => d.block),
    });

    mockRect(scrollContainer!, 0, 600);
    mockRect(domList[0].row, 80, 40);
    mockRect(domList[1].row, 300, 40);
    mockRect(domList[2].row, 360, 200);

    const { container, unmount } = mountComponent(
      h(OutlineSidebar, {
        document: doc,
        onJumpToBlock: vi.fn(),
      })
    );
    unmountFn = unmount;
    await flushAnimationFrames();

    // 在第二章底下的 table row 派發 focusin 事件
    domList[2].focusTarget.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await waitNextTick();

    const h2Item = container.querySelector('[data-outline-id="h-2"]') as HTMLElement;
    expect(h2Item.classList.contains('nraft-outline-item--active')).toBe(true);
    expect(h2Item.getAttribute('aria-current')).toBe('true');
  });

  it('TC-OUTLINE-SPY-03: 當前高亮的大綱項目超出左側邊欄可視範圍時，觸發側邊欄平滑位移至可視區', async () => {
    const specs = Array.from({ length: 10 }, (_, idx) => ({
      id: `sec-${idx + 1}`,
      type: 'heading',
      content: `${idx + 1}. 條目章節 ${idx + 1}`,
      level: 2,
    }));
    const domList = makeScrollableEditorBlocks(specs);
    const doc = createMockDocument({
      title: '長文件目錄測試',
      blocks: domList.map((d) => d.block),
    });

    let editorScrollTop = 0;
    Object.defineProperty(scrollContainer!, 'scrollTop', {
      configurable: true,
      get: () => editorScrollTop,
      set: (v) => {
        editorScrollTop = v;
      },
    });
    Object.defineProperty(scrollContainer!, 'clientHeight', { configurable: true, value: 600 });
    Object.defineProperty(scrollContainer!, 'scrollHeight', { configurable: true, value: 3000 });
    mockRect(scrollContainer!, 0, 600);
    domList.forEach((d, idx) => mockRect(d.row, 100 + idx * 250, 40));

    const { container, unmount } = mountComponent(
      h(OutlineSidebar, {
        document: doc,
        onJumpToBlock: vi.fn(),
      })
    );
    unmountFn = unmount;
    await flushAnimationFrames();

    const sidebarBody = container.querySelector('.nraft-outline-sidebar__body') as HTMLDivElement;
    let sidebarScrollTop = 0;
    Object.defineProperty(sidebarBody, 'scrollTop', {
      configurable: true,
      get: () => sidebarScrollTop,
      set: (v) => {
        sidebarScrollTop = v;
      },
    });
    const scrollToSpy = vi.fn((opts: ScrollToOptions | number) => {
      if (typeof opts === 'object' && typeof opts.top === 'number') {
        sidebarScrollTop = opts.top;
      }
    });
    sidebarBody.scrollTo = scrollToSpy as any;

    // 模擬側邊欄可視區高 160px，第 9 個大綱項目位於下方可視區外 (top=340, bottom=368)
    mockRect(sidebarBody, 40, 160);
    const sec9SidebarEl = container.querySelector('[data-outline-id="sec-9"]') as HTMLElement;
    const sec1SidebarEl = container.querySelector('[data-outline-id="sec-1"]') as HTMLElement;
    mockRect(sec1SidebarEl, 60, 28);
    mockRect(sec9SidebarEl, 340, 28);

    // 1. 主編輯區捲動至 sec-9 -> 側邊欄必須向下自動位移
    editorScrollTop = 2000;
    domList.forEach((d, idx) => mockRect(d.row, 100 + (idx - 8) * 250, 40));
    scrollContainer!.dispatchEvent(new Event('scroll'));
    await flushAnimationFrames();

    expect(sec9SidebarEl.classList.contains('nraft-outline-item--active')).toBe(true);
    expect(scrollToSpy).toHaveBeenCalled();
    const downCall = scrollToSpy.mock.calls[scrollToSpy.mock.calls.length - 1][0] as ScrollToOptions;
    expect(downCall.top).toBeGreaterThan(200);
    expect(downCall.behavior).toBe('smooth');

    // 2. 接著模擬 sec-1 在上方可視區外 (top=10 < bodyRect.top + 28)，往回捲動回 sec-1 -> 側邊欄應往上回調
    const prevScrollTop = sidebarScrollTop;
    scrollToSpy.mockClear();
    mockRect(sec1SidebarEl, 10, 28);
    editorScrollTop = 80;
    domList.forEach((d, idx) => mockRect(d.row, 10 + idx * 250, 40));
    scrollContainer!.dispatchEvent(new Event('scroll'));
    await flushAnimationFrames();

    expect(sec1SidebarEl.classList.contains('nraft-outline-item--active')).toBe(true);
    expect(scrollToSpy).toHaveBeenCalled();
    const upCall = scrollToSpy.mock.calls[scrollToSpy.mock.calls.length - 1][0] as ScrollToOptions;
    expect(upCall.top).toBeLessThan(prevScrollTop);
  });

  it('TC-OUTLINE-SPY-04: 左側大綱高亮指示條改採灰色 scrollbar 圓潤細滑塊樣式（移除紫色 inset 框線）', () => {
    const scssPath = resolve(__dirname, '../../src/styles/main.scss');
    const scssContent = readFileSync(scssPath, 'utf-8');

    // 不應殘留會貼邊彎曲的紫色 inset box-shadow 標記
    expect(scssContent).not.toContain('inset 2.5px 0 0 #7c5cff');
    expect(scssContent).not.toContain('inset 2.5px 0 0 #9b82ff');

    // 確認使用獨立圓角膠囊型 scrollbar thumb 偽元素與中性灰色彩
    const lightOutlineSection = scssContent.slice(
      scssContent.indexOf('.nraft-outline-item {'),
      scssContent.indexOf('.nraft-outline-item {') + 900
    );
    expect(lightOutlineSection).toContain('&::before');
    expect(lightOutlineSection).toContain('border-radius: 999px;');
    expect(lightOutlineSection).toContain('background: #a1a1aa;');
  });
});
