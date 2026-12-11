import { h, render } from 'preact';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import '../test_helpers';
import { Document, Block } from '../../src/types';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { formatBlocksForClipboard } from '../../src/utils/inlineMarkdown';
import { showFormatPanel, isSharedDocView, activeBlockIndex } from '../../src/state/ui';

function flushAsync(ms = 40): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function makeDoc(blocks: Block[], title = '互動與刪除測試文件'): Document {
  return {
    id: 'doc-blk-interact',
    workspaceId: 'ws-default',
    folderId: 'fld-default',
    title,
    blocks,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

describe('空白區塊 Delete 刪除、雙擊全選、拖選複製、六圓點選取拖移與 >=8px 間距測試套件', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    isSharedDocView.value = false;
    showFormatPanel.value = false;
    activeBlockIndex.value = 0;
  });

  afterEach(() => {
    render(null, container);
    container.remove();
  });

  it('TC-BLK-DEL-01: 空白內容區塊（包含位於首行第 0 塊後面接著表格）可在編輯狀態透過 Delete 與 Backspace 刪除', async () => {
    let savedDoc: Document | null = null;
    const doc = makeDoc([
      { id: 'b-empty-0', type: 'paragraph', content: '' },
      {
        id: 'b-table-1',
        type: 'table',
        content: '',
        meta: { tableHeaders: ['項目', '內容'], tableRows: [['名稱', '查詢']] },
      },
      { id: 'b-empty-2', type: 'paragraph', content: '' },
      { id: 'b-text-3', type: 'paragraph', content: '保留末尾區塊' },
    ]);

    render(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        canEdit: true,
        onSave: (d) => {
          savedDoc = d;
        },
        onDocLinkClick: () => {},
        onQuickCreateDoc: async (t) => makeDoc([], t),
      }),
      container
    );
    await flushAsync(40);

    // 1. 先刪除 index 2 的空白段落（於編輯狀態下按下鍵盤 Delete）
    let pEditables = Array.from(container.querySelectorAll('.nraft-block-item__paragraph')) as HTMLElement[];
    expect(pEditables.length).toBe(3); // b-empty-0, b-empty-2, b-text-3

    const emptyMid = pEditables[1];
    emptyMid.focus();
    const delMidEvt = new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true });
    emptyMid.dispatchEvent(delMidEvt);
    await flushAsync(60);

    expect(delMidEvt.defaultPrevented).toBe(true);
    expect(container.querySelector('#block-b-empty-2')).toBeNull();
    expect(container.querySelectorAll('.nraft-block-row').length).toBe(3);

    // 2. 接著刪除 index 0（像截圖中在表格正上方的最頂部空白內容區塊）按 Delete 鍵
    pEditables = Array.from(container.querySelectorAll('.nraft-block-item__paragraph')) as HTMLElement[];
    const emptyTop = pEditables[0];
    emptyTop.focus();
    const delTopEvt = new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true });
    emptyTop.dispatchEvent(delTopEvt);
    await flushAsync(600);

    expect(delTopEvt.defaultPrevented).toBe(true);
    expect(container.querySelector('#block-b-empty-0')).toBeNull();
    const rowsAfter = Array.from(container.querySelectorAll('.nraft-block-row'));
    expect(rowsAfter.length).toBe(2);
    expect(rowsAfter[0].id).toBe('block-b-table-1');
    expect(savedDoc?.blocks.map((b) => b.id)).toEqual(['b-table-1', 'b-text-3']);
  });

  it('TC-BLK-DEL-02: 空首塊後面有其他區塊時，按 Backspace 鍵同樣可移除空首塊', async () => {
    const doc = makeDoc([
      { id: 'b-empty-first', type: 'paragraph', content: '' },
      { id: 'b-second', type: 'heading', content: '章節標題', meta: { level: 2 } },
    ]);

    render(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        canEdit: true,
        onDocLinkClick: () => {},
        onQuickCreateDoc: async (t) => makeDoc([], t),
      }),
      container
    );
    await flushAsync(40);

    const topP = container.querySelector('.nraft-block-item__paragraph') as HTMLElement;
    topP.focus();
    topP.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
    await flushAsync(50);

    expect(container.querySelector('#block-b-empty-first')).toBeNull();
    const rows = Array.from(container.querySelectorAll('.nraft-block-row'));
    expect(rows.length).toBe(1);
    expect(rows[0].id).toBe('block-b-second');
  });

  it('TC-BLK-DBL-03: 雙擊文字區塊保留瀏覽器原生詞彙斷詞選取，不攔截 dblclick 亦不強制全選整段文字', async () => {
    const doc = makeDoc([
      { id: 'b-para', type: 'paragraph', content: '自然語言查詢功能目標：透過對話直接產生報表與分析' },
      { id: 'b-head', type: 'heading', content: '第二章 系統架構設計', meta: { level: 2 } },
    ]);

    render(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        canEdit: true,
        onDocLinkClick: () => {},
        onQuickCreateDoc: async (t) => makeDoc([], t),
      }),
      container
    );
    await flushAsync(40);

    // 模擬瀏覽器原生雙擊先選取單一詞彙「功能目標」，接著觸發 dblclick
    const pEl = container.querySelector('.nraft-block-item__paragraph') as HTMLElement;
    const pTextNode = pEl.firstChild as Text;
    const sel = window.getSelection()!;
    const wordRange = document.createRange();
    wordRange.setStart(pTextNode, 6);
    wordRange.setEnd(pTextNode, 10); // 「功能目標」
    sel.removeAllRanges();
    sel.addRange(wordRange);

    const dblEvt = new MouseEvent('dblclick', { bubbles: true, cancelable: true });
    pEl.dispatchEvent(dblEvt);
    await flushAsync(20);

    // 絕不可呼叫 preventDefault() 或覆寫成整段文字全選
    expect(dblEvt.defaultPrevented).toBe(false);
    expect(window.getSelection()?.toString()).toBe('功能目標');

    // 再測試標題雙擊同樣保留原詞彙選取而不全選整行
    const hEl = container.querySelector('.nraft-block-item__heading--h2') as HTMLElement;
    const hTextNode = hEl.firstChild as Text;
    const headWordRange = document.createRange();
    headWordRange.setStart(hTextNode, 4);
    headWordRange.setEnd(hTextNode, 8); // 「系統架構」
    sel.removeAllRanges();
    sel.addRange(headWordRange);

    const hDblEvt = new MouseEvent('dblclick', { bubbles: true, cancelable: true });
    hEl.dispatchEvent(hDblEvt);
    await flushAsync(20);
    expect(hDblEvt.defaultPrevented).toBe(false);
    expect(window.getSelection()?.toString()).toBe('系統架構');
  });

  it('TC-BLK-HOVER-SOCIAL-03B: 內容區塊 hover 表情／留言操作列不因段落焦點 (:focus-within) 殘留，選完表情後收起並釋放焦點', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const scss = fs.readFileSync(path.resolve(process.cwd(), 'src/styles/main.scss'), 'utf8');

    // 1. 驗證 main.scss 已移除 .nraft-block-item:focus-within 顯示 .nui-block-social-hover-actions 的規則
    expect(scss).not.toContain('&:focus-within > .nraft-block-item__content > .nui-block-social-hover-actions');
    expect(scss).toContain('&:hover > .nraft-block-item__content > .nui-block-social-hover-actions');
    expect(scss).toContain('&:has(:focus-visible)');

    // 2. 驗證互動行為：未開彈窗時不帶 .is-visible；開啟表情選單後點選表情即收起 .is-visible 並釋放按鈕焦點
    const doc = makeDoc([
      { id: 'b-hover-1', type: 'paragraph', content: '測試 hover 社群懸浮列' },
    ]);
    render(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        canEdit: true,
        onSave: () => {},
        onDocLinkClick: () => {},
        onQuickCreateDoc: async (t) => makeDoc([], t),
      }),
      container
    );
    await flushAsync(40);

    const hoverActions = container.querySelector('[data-testid="block-social-hover-actions-b-hover-1"]') as HTMLElement;
    expect(hoverActions).not.toBeNull();
    expect(hoverActions.classList.contains('is-visible')).toBe(false);

    // 聚焦編輯段落時，不應替懸浮操作列加上 is-visible
    const pEl = container.querySelector('.nraft-block-item__paragraph') as HTMLElement;
    pEl.focus();
    await flushAsync(20);
    expect(hoverActions.classList.contains('is-visible')).toBe(false);

    // 點擊新增表情開啟選擇器 -> 顯示 .is-visible；選完表情後立即關閉 .is-visible 且按鈕不殘留焦點
    const reactBtn = container.querySelector('[data-testid="block-hover-add-reaction-b-hover-1"]') as HTMLButtonElement;
    reactBtn.click();
    await flushAsync(20);
    expect(hoverActions.classList.contains('is-visible')).toBe(true);

    const firstEmojiBtn = container.querySelector('[data-testid="block-hover-reaction-picker-b-hover-1"] button') as HTMLButtonElement;
    expect(firstEmojiBtn).not.toBeNull();
    firstEmojiBtn.click();
    await flushAsync(20);
    expect(hoverActions.classList.contains('is-visible')).toBe(false);
    expect(hoverActions.contains(document.activeElement)).toBe(false);
  });

  it('TC-BLK-DRAGSEL-04: 拖拽鼠標跨越多個內容區塊進行多選，並能複製全部內容至剪貼簿與一鍵刪除', async () => {
    let copiedText = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async (t: string) => {
          copiedText = t;
        }),
      },
    });

    const doc = makeDoc([
      { id: 'b0', type: 'heading', content: '功能目標', meta: { level: 2 } },
      { id: 'b1', type: 'paragraph', content: '支援多區塊選取與複製' },
      { id: 'b2', type: 'todo', content: '完成單元測試', meta: { checked: true } },
      { id: 'b3', type: 'paragraph', content: '不在選取範圍' },
    ]);

    render(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        canEdit: true,
        onDocLinkClick: () => {},
        onQuickCreateDoc: async (t) => makeDoc([], t),
      }),
      container
    );
    await flushAsync(40);

    const rows = Array.from(container.querySelectorAll('.nraft-block-row')) as HTMLElement[];
    expect(rows.length).toBe(4);

    // 模擬滑鼠從第 0 塊按住左鍵拖拽跨越進第 2 塊
    rows[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, buttons: 1 }));
    rows[2].dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, buttons: 1 }));
    window.dispatchEvent(new MouseEvent('mouseup'));
    await flushAsync(60);

    expect(rows[0].classList.contains('nraft-block-row--multi-selected')).toBe(true);
    expect(rows[1].classList.contains('nraft-block-row--multi-selected')).toBe(true);
    expect(rows[2].classList.contains('nraft-block-row--multi-selected')).toBe(true);
    expect(rows[3].classList.contains('nraft-block-row--multi-selected')).toBe(false);

    // 1. 觸發 Cmd/Ctrl + C 複製選中的 3 個區塊
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true, cancelable: true }));
    await flushAsync(30);

    const expectedMd = formatBlocksForClipboard(doc.blocks.slice(0, 3));
    expect(expectedMd).toContain('## 功能目標');
    expect(expectedMd).toContain('支援多區塊選取與複製');
    expect(expectedMd).toContain('- [x] 完成單元測試');
    expect(copiedText).toBe(expectedMd);

    // 2. 觸發原生 copy 事件亦寫入剪貼簿
    const containerEl = container.querySelector('.nraft-editor__blocks') as HTMLElement;
    const setClipboardData = vi.fn();
    const copyEvt = new Event('copy', { bubbles: true, cancelable: true }) as any;
    copyEvt.clipboardData = { setData: setClipboardData };
    containerEl.dispatchEvent(copyEvt);
    expect(copyEvt.defaultPrevented).toBe(true);
    expect(setClipboardData).toHaveBeenCalledWith('text/plain', expectedMd);
  });

  it('TC-BLK-HANDLE-05: Hover/點擊左側六圓點 icon 選取該區塊，並能拖曳將該區塊與內容移動到其他區塊位置', async () => {
    let savedDoc: Document | null = null;
    const doc = makeDoc([
      { id: 'blk-A', type: 'paragraph', content: '第一段內容 A' },
      { id: 'blk-B', type: 'heading', content: '中間標題 B', meta: { level: 3 } },
      { id: 'blk-C', type: 'paragraph', content: '最後段落 C' },
    ]);

    render(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        canEdit: true,
        onSave: (d) => {
          savedDoc = d;
        },
        onDocLinkClick: () => {},
        onQuickCreateDoc: async (t) => makeDoc([], t),
      }),
      container
    );
    await flushAsync(40);

    let rows = Array.from(container.querySelectorAll('.nraft-block-row')) as HTMLElement[];
    const handleA = rows[0].querySelector('.nraft-block-item__handle') as HTMLElement;
    expect(handleA).not.toBeNull();
    // 確認渲染的是 6 圓點 SVG icon
    expect(handleA.querySelectorAll('svg circle').length).toBe(6);

    // 1. 點擊左側六點 icon -> 選取該區塊（不打開會擋住操作的選單）
    handleA.click();
    await flushAsync(30);

    rows = Array.from(container.querySelectorAll('.nraft-block-row')) as HTMLElement[];
    expect(rows[0].classList.contains('nraft-block-row--multi-selected')).toBe(true);
    expect(rows[0].getAttribute('draggable')).toBe('true');
    expect(container.querySelector('.nraft-context-menu')).toBeNull();

    // 2. 用鼠標將已選取的區塊 A（透過拖動六點 icon 或該選取塊）移動到區塊 C 之後
    const dragStartEvt = new Event('dragstart', { bubbles: true }) as any;
    dragStartEvt.dataTransfer = { setData: vi.fn(), effectAllowed: '', setDragImage: vi.fn() };
    const activeHandleA = rows[0].querySelector('.nraft-block-item__handle') as HTMLElement;
    activeHandleA.dispatchEvent(dragStartEvt);
    await flushAsync(20);
    expect(dragStartEvt.dataTransfer.setData).toHaveBeenCalledWith('text/plain', '0');

    rows = Array.from(container.querySelectorAll('.nraft-block-row')) as HTMLElement[];
    const rowC = rows[2];
    vi.spyOn(rowC, 'getBoundingClientRect').mockReturnValue({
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

    const dragOverEvt = new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 235 }) as any;
    rowC.dispatchEvent(dragOverEvt);
    await flushAsync(20);
    expect(container.querySelector('.nui-drop-indicator--after')).not.toBeNull();

    rowC.dispatchEvent(new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 235 }));
    await flushAsync(600);

    const updatedRows = Array.from(container.querySelectorAll('.nraft-block-row')) as HTMLElement[];
    expect(updatedRows.map((r) => r.id)).toEqual(['block-blk-B', 'block-blk-C', 'block-blk-A']);
    // 內容也完整跟隨移動
    expect(updatedRows[2].textContent).toContain('第一段內容 A');
    // 移動後保持在新位置高亮選中
    expect(updatedRows[2].classList.contains('nraft-block-row--multi-selected')).toBe(true);
    expect(savedDoc?.blocks.map((b) => b.content)).toEqual(['中間標題 B', '最後段落 C', '第一段內容 A']);
  });

  it('TC-BLK-GAP-06: 驗證各區塊垂直與水平間距規範 >= 8px 且取消無選區時的灰白背景框', () => {
    const scssPath = resolve(__dirname, '../../src/styles/main.scss');
    const scssContent = readFileSync(scssPath, 'utf-8');

    const blocksSectionMatch = scssContent.match(/&__blocks\s*\{[\s\S]*?\}/);
    expect(blocksSectionMatch).not.toBeNull();
    const gapMatch = blocksSectionMatch![0].match(/gap:\s*(\d+)px/);
    expect(gapMatch).not.toBeNull();
    expect(Number(gapMatch![1])).toBeGreaterThanOrEqual(8);

    const activeRowMatch = scssContent.match(/\.nraft-block-row\s*\{[\s\S]*?&--active\s*\{[\s\S]*?\}/);
    expect(activeRowMatch).not.toBeNull();
    expect(activeRowMatch![0]).toContain('background: transparent');
  });

  it('TC-BLK-MOVE-07: 點選多個區塊或按住已選取區塊本身拖至 8px 間距容器處放手，均可成組或單塊搬移至目標位置', async () => {
    const doc = makeDoc([
      { id: 'm0', type: 'paragraph', content: '段落 M0' },
      { id: 'm1', type: 'paragraph', content: '段落 M1' },
      { id: 'm2', type: 'paragraph', content: '段落 M2' },
    ]);

    render(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        canEdit: true,
        onDocLinkClick: () => {},
        onQuickCreateDoc: async (t) => makeDoc([], t),
      }),
      container
    );
    await flushAsync(40);

    let rows = Array.from(container.querySelectorAll('.nraft-block-row')) as HTMLElement[];
    rows.forEach((r, idx) => {
      vi.spyOn(r, 'getBoundingClientRect').mockReturnValue({
        top: idx * 50,
        bottom: idx * 50 + 40,
        height: 40,
        left: 0,
        right: 500,
        width: 500,
        x: 0,
        y: idx * 50,
        toJSON: () => {},
      });
    });

    // 點擊 M0 把手 + Shift 點擊 M1 把手 -> 多選 M0 與 M1
    (rows[0].querySelector('.nraft-block-item__handle') as HTMLElement).click();
    await flushAsync(15);
    const shiftClickEvt = new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true });
    (rows[1].querySelector('.nraft-block-item__handle') as HTMLElement).dispatchEvent(shiftClickEvt);
    await flushAsync(20);

    rows = Array.from(container.querySelectorAll('.nraft-block-row')) as HTMLElement[];
    expect(rows[0].classList.contains('nraft-block-row--multi-selected')).toBe(true);
    expect(rows[1].classList.contains('nraft-block-row--multi-selected')).toBe(true);

    // 直接按住已選中的 row 0（非把手）拖往容器末尾（超過 M2 下半部 clientY = 145）
    const dragRowEvt = new Event('dragstart', { bubbles: true }) as any;
    dragRowEvt.dataTransfer = { setData: vi.fn(), effectAllowed: '', setDragImage: vi.fn() };
    rows[0].dispatchEvent(dragRowEvt);
    await flushAsync(20);

    const blocksWrap = container.querySelector('.nraft-editor__blocks') as HTMLElement;
    const gapDragOver = new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 145 }) as any;
    gapDragOver.dataTransfer = { dropEffect: '' };
    blocksWrap.dispatchEvent(gapDragOver);
    await flushAsync(20);

    blocksWrap.dispatchEvent(new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 145 }));
    await flushAsync(50);

    const finalRows = Array.from(container.querySelectorAll('.nraft-block-row')) as HTMLElement[];
    expect(finalRows.map((r) => r.id)).toEqual(['block-m2', 'block-m0', 'block-m1']);
  });
});
