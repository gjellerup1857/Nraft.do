import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { formatBlocksForClipboard, formatDocumentAsMarkdown } from '../../src/utils/inlineMarkdown';
import { parseMarkdownToBlocks } from '../../src/utils/markdownParser';
import { convertDocToMarkdown } from '../../src/components/Editor/ExportModal';
import { ShareExportModal } from '../../src/components/Editor/ShareExportModal';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { createMockBlock, createMockDocument, mountComponent, waitNextTick } from '../test_helpers';
import { Block } from '../../src/types';

describe('剪貼簿複製與匯出：空白行抑制、跨區塊選取與 Markdown 表格輸出測試', () => {
  let unmountFn: (() => void) | null = null;
  let clipboardMock = '';

  beforeEach(() => {
    clipboardMock = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async (txt: string) => {
          clipboardMock = txt;
        }),
      },
    });
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    window.getSelection()?.removeAllRanges();
    vi.restoreAllMocks();
  });

  it('TC-COPY-01: formatBlocksForClipboard 過濾空段落與 NBSP、緊湊串接清單，且絕不輸出連續 3 個以上換行', () => {
    const blocks: Block[] = [
      createMockBlock({ id: 'h1', type: 'heading', content: '1. 功能目標\u00A0  ', meta: { level: 2 } }),
      createMockBlock({ id: 'p0', type: 'paragraph', content: '' }),
      createMockBlock({ id: 'p0b', type: 'paragraph', content: '\u00A0  \u200B' }),
      createMockBlock({ id: 'p1', type: 'paragraph', content: '營運不需自行撰寫 SQL。   ' }),
      createMockBlock({ id: 'p2', type: 'paragraph', content: '' }),
      createMockBlock({ id: 'p3', type: 'paragraph', content: '設計原則：' }),
      createMockBlock({ id: 'l1', type: 'list', content: '模型僅輸出結構化查詢條件', meta: { ordered: true, orderIndex: 1 } }),
      createMockBlock({ id: 'l2', type: 'list', content: '僅支援白名單內的指標與維度', meta: { ordered: true, orderIndex: 2 } }),
      createMockBlock({ id: 'l3', type: 'list', content: '缺少必要條件應要求澄清', meta: { ordered: true, orderIndex: 3 } }),
      createMockBlock({ id: 't1', type: 'todo', content: '檢查前置權限', meta: { checked: true } }),
      createMockBlock({ id: 't2', type: 'todo', content: '輸出明細入口', meta: { checked: false } }),
      createMockBlock({ id: 'pEnd', type: 'paragraph', content: '' }),
    ];

    const out = formatBlocksForClipboard(blocks);

    // 不可存在連續超過 1 個空行（即不可出現 \n\n\n）與 NBSP / 零寬空白
    expect(out).not.toMatch(/\n{3,}/);
    expect(out).not.toContain('\u00A0');
    expect(out).not.toContain('\u200B');

    // 有序清單項目之間僅以單換行緊密連接
    expect(out).toContain(
      '1. 模型僅輸出結構化查詢條件\n2. 僅支援白名單內的指標與維度\n3. 缺少必要條件應要求澄清'
    );
    // 待辦清單緊密相連
    expect(out).toContain('- [x] 檢查前置權限\n- [ ] 輸出明細入口');
    // 標題與段落之間僅單一空行
    expect(out).toContain('## 1. 功能目標\n\n營運不需自行撰寫 SQL。');
    expect(out).toContain('營運不需自行撰寫 SQL。\n\n設計原則：');
  });

  it('TC-COPY-02: 表格複製完整輸出標準 GFM Markdown 表格，支援公式求值、儲存格換行收斂與往返解析', () => {
    const tableBlk = createMockBlock({
      id: 'tbl-1',
      type: 'table',
      content: '',
      meta: {
        tableHeaders: ['項目', '數值', '說明 | 備註'],
        tableRows: [
          ['單價', '100', '第一行\n第二行'],
          ['加總', '=B1+50', '公式結果'],
        ],
      },
    });

    const md = formatBlocksForClipboard([tableBlk]);
    expect(md).toBe(
      '| 項目 | 數值 | 說明 \\| 備註 |\n' +
        '| --- | --- | --- |\n' +
        '| 單價 | 100 | 第一行 第二行 |\n' +
        '| 加總 | 150 | 公式結果 |'
    );

    // 無 tableHeaders 僅有 tableRows 時仍能補齊預設欄位標題生成有效表格
    const noHeaderTable = createMockBlock({
      id: 'tbl-2',
      type: 'table',
      meta: {
        tableRows: [['US-1', '營運查詢趨勢']],
      },
    });
    const noHeadMd = formatBlocksForClipboard([noHeaderTable]);
    expect(noHeadMd).toContain('| 欄 1 | 欄 2 |');
    expect(noHeadMd).toContain('| US-1 | 營運查詢趨勢 |');

    // 再透過 parseMarkdownToBlocks 往返驗證可還原為結構化表格（轉義 \| 正確還原為 |）
    const parsed = parseMarkdownToBlocks(md);
    expect(parsed[0].type).toBe('table');
    expect(parsed[0].meta?.tableHeaders).toEqual(['項目', '數值', '說明 | 備註']);
    expect(parsed[0].meta?.tableRows?.[1]).toEqual(['加總', '150', '公式結果']);
  });

  it('TC-COPY-03: BlockEditor 原生滑鼠反白跨區塊選取（含表格）時攔截 copy 寫入乾淨 Markdown 表格，局部單段反白維持原樣', async () => {
    const doc = createMockDocument({
      id: 'doc-copy-1',
      title: '自然語言查詢',
      blocks: [
        createMockBlock({ id: 'b0', type: 'heading', content: '1. 功能目標', meta: { level: 2 } }),
        createMockBlock({ id: 'b-empty', type: 'paragraph', content: '' }),
        createMockBlock({
          id: 'b1',
          type: 'table',
          content: '',
          meta: {
            tableHeaders: ['項目', '內容'],
            tableRows: [
              ['功能名稱', '自然語言查詢'],
              ['版本', 'v0.1'],
            ],
          },
        }),
        createMockBlock({ id: 'b2', type: 'list', content: '模型僅輸出結構化條件', meta: { ordered: true, orderIndex: 1 } }),
        createMockBlock({ id: 'b3', type: 'list', content: '不支援時明確提示', meta: { ordered: true, orderIndex: 2 } }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        canEdit: true,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(async () => createMockDocument()),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const rows = container.querySelectorAll('.nraft-block-row');
    expect(rows.length).toBe(5);

    const firstHeadingText = rows[0].querySelector('.nraft-block-item__heading')?.firstChild;
    const lastListText = rows[4].querySelector('.nraft-block-item__list-content')?.firstChild;
    expect(firstHeadingText).toBeTruthy();
    expect(lastListText).toBeTruthy();

    // 1. 模擬瀏覽器原生選區從第 0 塊標題橫跨過空白塊與表格，選至最後一個列表結束
    const range = document.createRange();
    range.setStart(firstHeadingText!, 0);
    range.setEnd(lastListText!, (lastListText!.textContent || '').length);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    const setDataSpy = vi.fn();
    const clearDataSpy = vi.fn();
    const copyEvt = new Event('copy', { bubbles: true, cancelable: true }) as any;
    copyEvt.clipboardData = { setData: setDataSpy, clearData: clearDataSpy };
    (container.querySelector('.nraft-editor__blocks') as HTMLElement).dispatchEvent(copyEvt);

    expect(copyEvt.defaultPrevented).toBe(true);
    expect(clearDataSpy).toHaveBeenCalled();
    expect(setDataSpy).toHaveBeenCalledTimes(1);
    const copiedPayload = setDataSpy.mock.calls[0][1] as string;
    expect(copiedPayload).not.toMatch(/\n{3,}/);
    expect(copiedPayload).toContain('## 1. 功能目標');
    expect(copiedPayload).toContain('| 項目 | 內容 |\n| --- | --- |\n| 功能名稱 | 自然語言查詢 |\n| 版本 | v0.1 |');
    expect(copiedPayload).toContain('1. 模型僅輸出結構化條件\n2. 不支援時明確提示');

    // 2. 局部選取最後一列清單的其中 3 個字（不應誤轉成整段條列 Markdown）
    const partialRange = document.createRange();
    partialRange.setStart(lastListText!, 0);
    partialRange.setEnd(lastListText!, 3);
    sel.removeAllRanges();
    sel.addRange(partialRange);

    const partialSetData = vi.fn();
    const partialEvt = new Event('copy', { bubbles: true, cancelable: true }) as any;
    partialEvt.clipboardData = { setData: partialSetData, clearData: vi.fn() };
    (container.querySelector('.nraft-editor__blocks') as HTMLElement).dispatchEvent(partialEvt);

    expect(partialEvt.defaultPrevented).toBe(true);
    expect(partialSetData).toHaveBeenCalledWith('text/plain', '不支援');
  });

  it('TC-COPY-04: 唯讀模式下點擊畫布按 Cmd+A 全選與 Cmd+C 複製，完整輸出含 Markdown 表格內容', async () => {
    const doc = createMockDocument({
      id: 'doc-ro-copy',
      title: '唯讀分享文件',
      blocks: [
        createMockBlock({ id: 'b0', type: 'paragraph', content: '前置說明\u00A0' }),
        createMockBlock({
          id: 'b1',
          type: 'table',
          meta: {
            tableHeaders: ['編號', '情境'],
            tableRows: [['US-1', '比較七天成功率']],
          },
        }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        readOnly: true,
        canEdit: false,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(async () => createMockDocument()),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    // 焦點不在 input / contenteditable 上（body focus），按一次 Cmd+A 應全選本文件區塊
    (document.activeElement as HTMLElement | null)?.blur?.();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true }));
    await waitNextTick();

    const selectedRows = container.querySelectorAll('.nraft-block-row--multi-selected');
    expect(selectedRows.length).toBe(2);

    // 唯讀模式下按 Cmd+C 仍應成功寫入剪貼簿含表格內容
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 20));

    expect(clipboardMock).toBe(
      '前置說明\n\n| 編號 | 情境 |\n| --- | --- |\n| US-1 | 比較七天成功率 |'
    );
  });

  it('TC-COPY-05: ExportModal 與 ShareExportModal 匯出及複製全文完整包含 Markdown 表格且無多餘空行', async () => {
    const doc = createMockDocument({
      id: 'doc-export-1',
      title: '技術規格書',
      blocks: [
        createMockBlock({ id: 'p-empty', type: 'paragraph', content: '' }),
        createMockBlock({
          id: 'tbl-exp',
          type: 'table',
          meta: {
            tableHeaders: ['指標', '定義'],
            tableRows: [['成功率', '成功筆數 / 總筆數']],
          },
        }),
        createMockBlock({ id: 'l1', type: 'list', content: '條件 A', meta: { ordered: false } }),
        createMockBlock({ id: 'l2', type: 'list', content: '條件 B', meta: { ordered: false } }),
      ],
    });

    const md = convertDocToMarkdown(doc);
    expect(md).toBe(formatDocumentAsMarkdown(doc));
    expect(md).not.toMatch(/\n{3,}/);
    expect(md).toContain('| 指標 | 定義 |\n| --- | --- |\n| 成功率 | 成功筆數 / 總筆數 |');
    expect(md).toContain('- 條件 A\n- 條件 B');

    const { container, unmount } = mountComponent(
      h(ShareExportModal, {
        document: doc,
        initialTab: 'export',
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const copyBtn = Array.from(container.querySelectorAll('.nui-export-item')).find((el) =>
      el.textContent?.trim() === '複製'
    ) as HTMLElement | undefined;
    expect(copyBtn).toBeDefined();
    copyBtn!.click();
    await new Promise((r) => setTimeout(r, 20));

    expect(clipboardMock).toContain('| 指標 | 定義 |\n| --- | --- |\n| 成功率 | 成功筆數 / 總筆數 |');
    expect(clipboardMock).not.toMatch(/\n{3,}/);
  });

  it('TC-COPY-06: 在程式碼區塊 <textarea> 內貼上多行 Markdown 原文時，不會被編輯器全域 handlePaste 錯誤拆分', async () => {
    const doc = createMockDocument({
      id: 'doc-code-paste',
      title: '程式碼貼上隔離測試',
      blocks: [createMockBlock({ id: 'code-1', type: 'code', content: '', meta: { language: 'markdown' } })],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        canEdit: true,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(async () => createMockDocument()),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const codeWrap = container.querySelector('.nui-code-block-container') as HTMLElement;
    codeWrap.click();
    await new Promise((r) => setTimeout(r, 25));

    const textarea = container.querySelector('.nui-code-textarea') as HTMLTextAreaElement | null;
    expect(textarea).not.toBeNull();
    textarea!.focus();

    const pasteEvt = new Event('paste', { bubbles: true, cancelable: true }) as any;
    pasteEvt.clipboardData = {
      getData: () => '## 標題\n\n| A | B |\n| --- | --- |\n| 1 | 2 |',
    };
    textarea!.dispatchEvent(pasteEvt);
    await waitNextTick();

    // 全域 handlePaste 必須放行，不得攔截成多區塊插入
    expect(pasteEvt.defaultPrevented).toBe(false);
    expect(container.querySelectorAll('.nraft-block-row').length).toBe(1);
  });
});
