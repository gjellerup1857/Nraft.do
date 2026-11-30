import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ShareExportModal } from '../../src/components/Editor/ShareExportModal';
import { ExportModal } from '../../src/components/Editor/ExportModal';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import {
  buildDocumentSvg,
  buildDocumentZip,
  buildTextBundleZip,
  exportDocumentAsImage,
  formatDocumentAsWordHtml,
  registerDocumentPrintLifecycle,
  sanitizeExportFilename,
  triggerDocumentPrint,
} from '../../src/utils/docExport';
import { toastMessage } from '../../src/state/ui';
import { ApiService } from '../../src/services/api';
import { createMockBlock, createMockDocument, mountComponent, waitNextTick } from '../test_helpers';

/** 解析標準 PKZIP (STORE) 檔案內容供斷言驗證 */
function parseStoreZip(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const files = new Map<string, Uint8Array>();

  // 驗證 End of Central Directory signature 位於尾端
  const eocdOffset = bytes.length - 22;
  expect(view.getUint32(eocdOffset, true)).toBe(0x06054b50);
  const entryCount = view.getUint16(eocdOffset + 8, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  let pos = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    expect(view.getUint32(pos, true)).toBe(0x02014b50);
    const flags = view.getUint16(pos + 8, true);
    expect(flags & 0x0800).toBe(0x0800); // UTF-8 旗標
    const method = view.getUint16(pos + 10, true);
    expect(method).toBe(0); // STORE
    const size = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));

    // 檢查對應 Local File Header
    expect(view.getUint32(localOffset, true)).toBe(0x04034b50);
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const payload = bytes.subarray(dataStart, dataStart + size);
    files.set(name, payload);

    pos += 46 + nameLen + extraLen + commentLen;
  }

  return files;
}

describe('分享 > 匯出全功能與純淨列印／PDF 測試套件', () => {
  let unmountFn: (() => void) | null = null;
  let capturedDownloads: Array<{ filename: string; blob: Blob }> = [];
  let createdBlobMap: Map<string, Blob> = new Map();
  let clipboardText = '';
  let printSpy: ReturnType<typeof vi.fn> | null = null;
  let origPrint: typeof window.print | undefined;
  let origCreateObjectURL: typeof URL.createObjectURL;
  let origRevokeObjectURL: typeof URL.revokeObjectURL;
  let origAnchorClick: typeof HTMLAnchorElement.prototype.click;

  const richSampleDoc = createMockDocument({
    id: 'doc-8daee90b',
    workspaceId: 'ws-test',
    title: '指標變動分析',
    blocks: [
      createMockBlock({
        id: 'tbl-1',
        type: 'table',
        meta: {
          tableHeaders: ['項目', '內容', '數量'],
          tableRows: [
            ['功能名稱', '智能異常指標變動歸因分析', '10'],
            ['版本', 'v2.1 (正式上線)', '25'],
            ['合計', '公式自動求值驗證', '=SUM(C1:C2)'],
          ],
        },
      }),
      createMockBlock({ id: 'h-1', type: 'heading', content: '1. 背景與目標', meta: { level: 1 } }),
      createMockBlock({ id: 'p-1', type: 'paragraph', content: '這是一段包含 **粗體** 與 `行內代碼` 的分析說明。' }),
      createMockBlock({ id: 'l-1', type: 'list', content: '第一點無序項目', meta: { ordered: false, indent: 0 } }),
      createMockBlock({ id: 'l-2', type: 'list', content: '第二點縮排項目', meta: { ordered: false, indent: 1 } }),
      createMockBlock({ id: 'ol-1', type: 'list', content: '有序步驟一', meta: { ordered: true, orderIndex: 1 } }),
      createMockBlock({ id: 'ol-2', type: 'list', content: '有序步驟二', meta: { ordered: true, orderIndex: 2 } }),
      createMockBlock({ id: 'todo-1', type: 'todo', content: '完成列印樣式修復', meta: { checked: true } }),
      createMockBlock({ id: 'todo-2', type: 'todo', content: '驗證多頁 PDF 分頁', meta: { checked: false } }),
      createMockBlock({ id: 'q-1', type: 'quote', content: '只列印文件本體，不混入任何介面雜訊。' }),
      createMockBlock({ id: 'c-1', type: 'callout', content: '注意：深色模式下亦須輸出白底黑字。' }),
      createMockBlock({
        id: 'code-1',
        type: 'code',
        content: 'const html = "<script>alert(1)</script>";',
        meta: { language: 'typescript' },
      }),
      createMockBlock({
        id: 'img-1',
        type: 'image',
        content: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        meta: { alt: '透明測試像素' },
      }),
      createMockBlock({
        id: 'img-bad',
        type: 'image',
        content: 'javascript:alert(1)',
        meta: { alt: '惡意連結' },
      }),
      createMockBlock({
        id: 'card-1',
        type: 'card',
        content: '子頁面詳細數據',
        meta: { subDocId: 'sub-999', cardTitle: '子頁面詳細數據', cardExcerpt: '涵蓋 7 日成功率與異常指標。' },
      }),
      createMockBlock({ id: 'div-1', type: 'divider', content: '' }),
    ],
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    capturedDownloads = [];
    createdBlobMap = new Map();
    clipboardText = '';
    toastMessage.value = null;
    document.title = 'Nraft.do - 知識庫';

    origCreateObjectURL = URL.createObjectURL;
    origRevokeObjectURL = URL.revokeObjectURL;
    origAnchorClick = HTMLAnchorElement.prototype.click;

    let blobCounter = 0;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      const id = `blob:test-${++blobCounter}`;
      createdBlobMap.set(id, blob);
      return id;
    }) as any;
    URL.revokeObjectURL = vi.fn();

    HTMLAnchorElement.prototype.click = vi.fn(function (this: HTMLAnchorElement) {
      const blob = createdBlobMap.get(this.href);
      if (blob) {
        capturedDownloads.push({ filename: this.download, blob });
      }
    });

    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: vi.fn(async (text: string) => {
          clipboardText = text;
        }),
      },
      configurable: true,
    });

    origPrint = window.print;
    printSpy = vi.fn();
    (window as any).print = printSpy;
    vi.spyOn(ApiService, 'getWorkspaceMembers').mockResolvedValue([]);
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
    HTMLAnchorElement.prototype.click = origAnchorClick;
    (window as any).print = origPrint;
    document.title = 'Nraft.do - 知識庫';
    document.documentElement.classList.remove('nraft-printing');
    vi.useRealTimers();
  });

  it('TC-EXPORT-01: sanitizeExportFilename 正確處理空白、預設標題、非法字元與超長名稱', () => {
    expect(sanitizeExportFilename('')).toBe('未命名頁面');
    expect(sanitizeExportFilename('   ')).toBe('未命名頁面');
    expect(sanitizeExportFilename('未命名筆記')).toBe('未命名頁面');
    expect(sanitizeExportFilename('指標/變動:分析*?<>"|')).toBe('指標_變動_分析');
    expect(sanitizeExportFilename('...前後點與空白... ')).toBe('前後點與空白');
    expect(sanitizeExportFilename('A'.repeat(150)).length).toBeLessThanOrEqual(100);
  });

  it('TC-EXPORT-02: MS Word 匯出完整包含表格（含公式求值）、清單、待辦、程式碼轉義、安全過濾與卡片', () => {
    const html = formatDocumentAsWordHtml(richSampleDoc);
    expect(html.startsWith('\uFEFF<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('<h1 class="doc-title">指標變動分析</h1>');
    // 表格結構與公式求值 =SUM(C1:C2) => 35
    expect(html).toContain('<table><thead><tr><th>項目</th><th>內容</th><th>數量</th></tr></thead>');
    expect(html).toContain('<td>智能異常指標變動歸因分析</td>');
    expect(html).toContain('<td>35</td>');
    // 有序與無序清單分組
    expect(html).toContain('<ul><li>第一點無序項目</li><li style="margin-left:20px;">第二點縮排項目</li></ul>');
    expect(html).toContain('<ol><li>有序步驟一</li><li>有序步驟二</li></ol>');
    // 待辦事項
    expect(html).toContain('&#9745;');
    expect(html).toContain('&#9744;');
    // 程式碼塊安全轉義（防 XSS）
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
    // 圖片安全協議過濾：允許 data:image/png，阻擋 javascript:
    expect(html).toContain('data:image/png;base64,');
    expect(html).not.toContain('javascript:alert(1)');
    // 引述、Callout、卡片、分隔線
    expect(html).toContain('<blockquote>只列印文件本體，不混入任何介面雜訊。</blockquote>');
    expect(html).toContain('<div class="callout">');
    expect(html).toContain('子頁面詳細數據');
    expect(html).toContain('<hr />');
  });

  it('TC-EXPORT-03: TextBundle (.textpack) 與本機 ZIP 產出 100% 合法標準 PKZIP 並正確提取內嵌圖片資產', () => {
    const textbundleBytes = buildTextBundleZip(richSampleDoc);
    const files = parseStoreZip(textbundleBytes);

    expect(files.has('info.json')).toBe(true);
    expect(files.has('text.markdown')).toBe(true);
    expect(files.has('assets/image-1.png')).toBe(true);

    const decoder = new TextDecoder();
    const info = JSON.parse(decoder.decode(files.get('info.json')!));
    expect(info.version).toBe(2);
    expect(info.type).toBe('net.daringfireball.markdown');
    expect(info.creatorIdentifier).toBe('do.nraft.app');

    const md = decoder.decode(files.get('text.markdown')!);
    expect(md).toContain('# 指標變動分析');
    expect(md).toContain('| 項目 | 內容 | 數量 |');
    expect(md).toContain('| 合計 | 公式自動求值驗證 | 35 |');
    expect(md).toContain('![透明測試像素](assets/image-1.png)');

    // PNG 魔術位元組 (89 50 4E 47)
    const pngBytes = files.get('assets/image-1.png')!;
    expect(Array.from(pngBytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);

    // 驗證本機標準文件 ZIP (含 <title>.md 與 meta.json)
    const docZipBytes = buildDocumentZip(richSampleDoc);
    const docZipFiles = parseStoreZip(docZipBytes);
    expect(docZipFiles.has('指標變動分析.md')).toBe(true);
    expect(docZipFiles.has('meta.json')).toBe(true);
    const meta = JSON.parse(decoder.decode(docZipFiles.get('meta.json')!));
    expect(meta.id).toBe('doc-8daee90b');

    // 使用系統原生 unzip -t 進行真實 PKZIP CRC32 與標頭完整性校驗（確保非僅能被自寫 parser 讀取）
    const tmpTextpack = path.join(os.tmpdir(), `nraft-test-${Date.now()}.textpack`);
    const tmpDocZip = path.join(os.tmpdir(), `nraft-test-${Date.now()}.zip`);
    try {
      fs.writeFileSync(tmpTextpack, textbundleBytes);
      fs.writeFileSync(tmpDocZip, docZipBytes);
      const out1 = execFileSync('unzip', ['-t', tmpTextpack], { encoding: 'utf-8' });
      expect(out1).toContain('No errors detected');
      const out2 = execFileSync('unzip', ['-t', tmpDocZip], { encoding: 'utf-8' });
      expect(out2).toContain('No errors detected');
    } finally {
      try { fs.unlinkSync(tmpTextpack); } catch {}
      try { fs.unlinkSync(tmpDocZip); } catch {}
    }
  });

  it('TC-EXPORT-04: 圖片匯出生成純淨文件圖檔（不含側邊欄/導航欄），於無 Canvas 2D 環境優雅降級為合法 SVG', async () => {
    const svgResult = buildDocumentSvg(richSampleDoc);
    expect(svgResult.width).toBe(860);
    expect(svgResult.height).toBeGreaterThan(400);
    expect(svgResult.svg).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(svgResult.svg).toContain('指標變動分析');
    expect(svgResult.svg).toContain('智能異常指標變動歸因分析');
    expect(svgResult.svg).toContain('35');
    // 不可出現未轉義的 <script> 或雙引號破壞 XML 屬性
    expect(svgResult.svg).not.toContain('<script>');
    expect(svgResult.svg).not.toContain('font-family=""');

    const res = await exportDocumentAsImage(richSampleDoc);
    expect(['png', 'svg']).toContain(res.format);
    expect(res.filename).toBe(`指標變動分析.${res.format}`);
    expect(capturedDownloads.length).toBe(1);
    expect(capturedDownloads[0].filename).toBe(res.filename);
  });

  it('TC-EXPORT-05: ShareExportModal 匯出分頁 8 項入口均正確執行真實匯出、無假 PLUS 或空殼 toast', async () => {
    const onClose = vi.fn();
    const { container, unmount } = mountComponent(
      h(ShareExportModal, {
        document: richSampleDoc,
        initialTab: 'export',
        onClose,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    // 不應再出現假 PLUS 標籤
    expect(container.querySelector('.nui-badge-plus')).toBeNull();

    const getBtn = (action: string) =>
      container.querySelector(`[data-export-action="${action}"]`) as HTMLElement;

    // 1. Markdown
    getBtn('markdown').click();
    expect(capturedDownloads.some((d) => d.filename === '指標變動分析.md')).toBe(true);

    // 2. MS Word
    getBtn('word').click();
    const wordDl = capturedDownloads.find((d) => d.filename === '指標變動分析.doc');
    expect(wordDl).toBeDefined();
    const wordText = await wordDl!.blob.text();
    expect(wordText).toContain('<table>');
    expect(wordText).toContain('<td>35</td>');

    // 3. TextBundle
    getBtn('textbundle').click();
    const tbDl = capturedDownloads.find((d) => d.filename === '指標變動分析.textpack');
    expect(tbDl).toBeDefined();
    const tbBuf = new Uint8Array(await tbDl!.blob.arrayBuffer());
    const tbFiles = parseStoreZip(tbBuf);
    expect(tbFiles.has('info.json')).toBe(true);
    expect(tbFiles.has('text.markdown')).toBe(true);

    // 4. 圖片
    getBtn('image').click();
    await new Promise((r) => setTimeout(r, 30));
    expect(
      capturedDownloads.some(
        (d) => d.filename === '指標變動分析.png' || d.filename === '指標變動分析.svg'
      )
    ).toBe(true);

    // 5. 複製全文
    getBtn('copy').click();
    await new Promise((r) => setTimeout(r, 20));
    expect(clipboardText).toContain('# 指標變動分析');
    expect(clipboardText).toContain('| 項目 | 內容 | 數量 |');

    // 6. 複製連結
    getBtn('copy-link').click();
    await new Promise((r) => setTimeout(r, 20));
    expect(clipboardText).toContain('#doc=doc-8daee90b');

    // 7. PDF 與 8. 列印：立即關閉彈窗、清空 toast、切換文件標題並呼叫 window.print()
    toastMessage.value = { text: '殘留提示不應被印出' };
    getBtn('pdf').click();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(toastMessage.value).toBeNull();
    expect(document.title).toBe('指標變動分析');

    await new Promise((r) => setTimeout(r, 200));
    expect(printSpy).toHaveBeenCalledTimes(1);

    // 模擬列印完成觸發 afterprint -> 還原原本瀏覽器標題
    window.dispatchEvent(new Event('afterprint'));
    expect(document.title).toBe('Nraft.do - 知識庫');
  });

  it('TC-EXPORT-06: 直接觸發瀏覽器列印（Cmd+P / beforeprint）會自動退焦編輯框並切換／還原文件標題', () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    const blurSpy = vi.spyOn(input, 'blur');

    const cleanup = registerDocumentPrintLifecycle(() => '指標變動分析');
    window.dispatchEvent(new Event('beforeprint'));
    expect(blurSpy).toHaveBeenCalled();
    expect(document.title).toBe('指標變動分析');
    expect(document.documentElement.classList.contains('nraft-printing')).toBe(true);

    window.dispatchEvent(new Event('afterprint'));
    expect(document.title).toBe('Nraft.do - 知識庫');
    expect(document.documentElement.classList.contains('nraft-printing')).toBe(false);

    cleanup();
    document.body.removeChild(input);
  });

  it('TC-EXPORT-07: ExportModal 下載 ZIP 透過帶認證 API 下載，成功時直接下載後端檔案、失敗時以本機合法 ZIP 降級', async () => {
    const serverZipBytes = buildDocumentZip(richSampleDoc);
    const downloadSpy = vi
      .spyOn(ApiService, 'downloadExportDoc')
      .mockResolvedValueOnce(new Blob([serverZipBytes as unknown as BlobPart], { type: 'application/zip' }))
      .mockRejectedValueOnce(new Error('HTTP 401'));

    const { container, unmount } = mountComponent(
      h(ExportModal, {
        document: richSampleDoc,
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const zipBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('下載 ZIP')
    ) as HTMLButtonElement;
    expect(zipBtn).toBeDefined();

    // 1. 後端認證下載成功路徑
    zipBtn.click();
    await new Promise((r) => setTimeout(r, 30));
    expect(downloadSpy).toHaveBeenNthCalledWith(1, 'ws-test', 'doc-8daee90b', 'zip');
    expect(capturedDownloads.length).toBe(1);
    expect(capturedDownloads[0].filename).toBe('指標變動分析.zip');

    // 2. 後端失敗時本機降級路徑
    zipBtn.click();
    await new Promise((r) => setTimeout(r, 30));
    expect(downloadSpy).toHaveBeenNthCalledWith(2, 'ws-test', 'doc-8daee90b', 'zip');
    expect(capturedDownloads.length).toBe(2);
    const parsed = parseStoreZip(new Uint8Array(await capturedDownloads[1].blob.arrayBuffer()));
    expect(parsed.has('指標變動分析.md')).toBe(true);
    expect(parsed.has('meta.json')).toBe(true);
  });

  it('TC-EXPORT-08: BlockEditor 渲染列印專用自動換行標題節點，且 main.scss @media print 置於所有深色模式覆寫之後並覆蓋全部 UI Chrome 與側邊欄', async () => {
    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: richSampleDoc,
        allDocs: [richSampleDoc],
        backlinks: [],
        canEdit: true,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(async () => createMockDocument()),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const printTitleEl = container.querySelector('.nraft-editor__title-print');
    expect(printTitleEl).not.toBeNull();
    expect(printTitleEl!.textContent).toBe('指標變動分析');

    // 靜態驗證 main.scss 的 @media print 位於檔案最末尾（所有深色主題與 RWD 樣式之後）且涵蓋所有關鍵選擇器
    const scssPath = path.resolve(__dirname, '../../src/styles/main.scss');
    const scss = fs.readFileSync(scssPath, 'utf-8');
    const lastPrintIdx = scss.lastIndexOf('@media print');
    const lastDarkOverrideIdx = scss.lastIndexOf('/* Dark Theme Overrides for Restored Components */');
    expect(lastPrintIdx).toBeGreaterThan(lastDarkOverrideIdx);
    expect(scss.trimEnd().endsWith('}')).toBe(true);

    // 驗證從 @media print 開始的大括號平衡，確認它是檔案最後一個頂層區塊
    const printBlock = scss.slice(lastPrintIdx);
    let depth = 0;
    let firstCloseAt = -1;
    for (let idx = 0; idx < printBlock.length; idx++) {
      if (printBlock[idx] === '{') depth++;
      else if (printBlock[idx] === '}') {
        depth--;
        if (depth === 0) {
          firstCloseAt = idx;
          break;
        }
      }
    }
    expect(firstCloseAt).toBe(printBlock.trimEnd().length - 1);

    const mustHideSelectors = [
      '.nraft-app__sidebar',
      '.nui-sidebar-mode-switcher-pill',
      '.nraft-assistant-fab',
      '.nraft-tabbar',
      '.nui-editor-global-header',
      '.nui-shared-global-header',
      '.nui-inspector-collapsed-strip',
      '.nraft-nui-inspector-panel',
      '.nraft-ai-assistant',
      '.nui-mobile-floating-dock-container',
      '.nraft-toast',
      '.nui-table-header-bar',
      '.nui-table-bottom-bar',
      '.nui-table-cell-placeholder',
    ];
    for (const sel of mustHideSelectors) {
      expect(printBlock).toContain(sel);
    }

    const mustExpandContainers = [
      '.nraft-app',
      '.nraft-app__content-row',
      '.nraft-app__body',
      '.nraft-app__main',
      '.nraft-app__view-container',
      '.nraft-editor-container',
      '.nraft-editor-workspace',
      '.nraft-editor-scroll',
      '.nraft-editor',
      '.nui-table-scroll-frame',
      '.nui-table-scroll-container',
    ];
    for (const sel of mustExpandContainers) {
      expect(printBlock).toContain(sel);
    }

    // 確認列印停用過渡動畫並覆寫深色主題表格與文字顏色
    expect(printBlock).toContain('transition: none !important;');
    expect(printBlock).toContain('animation: none !important;');
    expect(printBlock).toContain('html[data-theme="dark"]');
    expect(printBlock).toContain('html.dark-theme body');
    expect(printBlock).toContain('body.dark-theme');
    expect(printBlock).toContain('.nraft-block-item__image-box button');
    expect(printBlock).toContain('.nraft-attachment-uploader');
    expect(printBlock).toContain('.mermaid-code-print');
    expect(printBlock).toContain('[data-placeholder]:empty::before');
    expect(printBlock).toContain('.nui-table-th--index');
    expect(printBlock).toContain('.nui-table-th-type-icon');
  });

  it('TC-EXPORT-09: 擴充區塊（attachment / math / mermaid / whiteboard / toggle）與 14 欄超寬表在 Markdown / Word / SVG 圖片匯出皆完整正確且不阻斷／不產生負欄寬', () => {
    const extendedDoc = createMockDocument({
      id: 'doc-ext-01',
      title: '全方位匯出驗證',
      coverImage: 'https://cdn.example.com/cover.png',
      blocks: [
        // 首塊與文件標題同名，應自動去重不重複輸出兩次大標題
        createMockBlock({ id: 'dup-h1', type: 'heading', content: '全方位匯出驗證', meta: { level: 1 } }),
        createMockBlock({ id: 'att-1', type: 'attachment', content: '', meta: { attachmentId: 'a1', fileName: 'Q4_指標報表.xlsx', fileSize: 245760 } }),
        createMockBlock({ id: 'math-1', type: 'math', content: 'E = mc^2' }),
        createMockBlock({ id: 'mer-1', type: 'mermaid', content: 'graph TD\nA[開始] --> B[結束]' }),
        createMockBlock({ id: 'wb-1', type: 'whiteboard', content: '系統白板' }),
        createMockBlock({ id: 'tog-1', type: 'toggle', content: '折疊細節標題' }),
        createMockBlock({ id: 'bad-img', type: 'image', content: 'javascript:alert(1)', meta: { alt: 'XSS' } }),
        createMockBlock({
          id: 'wide-tbl',
          type: 'table',
          meta: {
            tableHeaders: Array.from({ length: 14 }, (_, i) => `欄位${i + 1}`),
            tableRows: [Array.from({ length: 14 }, (_, i) => `數值${i + 1}`)],
          },
        }),
      ],
    });

    // 1. MS Word HTML：含封面、附件、TeX、Mermaid、白板、折疊，且標題不重複、惡意圖片被過濾
    const wordHtml = formatDocumentAsWordHtml(extendedDoc);
    expect(wordHtml).toContain('https://cdn.example.com/cover.png');
    expect(wordHtml).toContain('Q4_指標報表.xlsx');
    expect(wordHtml).toContain('240 KB');
    expect(wordHtml).toContain('E = mc^2');
    expect(wordHtml).toContain('MERMAID');
    expect(wordHtml).toContain('graph TD\nA[開始] --&gt; B[結束]');
    expect(wordHtml).toContain('系統白板');
    expect(wordHtml).not.toContain('javascript:alert(1)');
    expect((wordHtml.match(/全方位匯出驗證/g) || []).length).toBe(2); // <title> + <h1 class="doc-title">，不再被 dup-h1 重複第三次

    // 2. TextBundle 內含之 Markdown 過濾惡意圖片並完整序列化附件/Math/Mermaid
    const tbBytes = buildTextBundleZip(extendedDoc);
    const tbFiles = parseStoreZip(tbBytes);
    const mdText = new TextDecoder().decode(tbFiles.get('text.markdown')!);
    expect(mdText).toContain('📎 Q4_指標報表.xlsx');
    expect(mdText).toContain('$$\nE = mc^2\n$$');
    expect(mdText).toContain('```mermaid\ngraph TD\nA[開始] --> B[結束]\n```');
    expect(mdText).not.toContain('javascript:alert(1)');

    // 3. SVG 圖片匯出含附件/TeX/Mermaid/折疊與 14 欄超寬表（所有分隔線 X 座標嚴格遞增且不超過紙寬 804）
    const svgRes = buildDocumentSvg(extendedDoc);
    expect(svgRes.svg).toContain('Q4_指標報表.xlsx');
    expect(svgRes.svg).toContain('E = mc^2');
    expect(svgRes.svg).toContain('MERMAID');
    expect(svgRes.svg).toContain('折疊細節標題');
    expect(svgRes.svg).toContain('欄位14');
    const vLines = Array.from(svgRes.svg.matchAll(/<line x1="(\d+)" y1="\d+" x2="(\d+)" y2="\d+" stroke="#cbd5e1"/g))
      .filter((m) => m[1] === m[2])
      .map((m) => Number(m[1]));
    expect(vLines.length).toBe(13); // 14 欄有 13 條垂直分隔線
    for (let i = 0; i < vLines.length; i++) {
      expect(vLines[i]).toBeGreaterThan(56);
      expect(vLines[i]).toBeLessThan(804);
      if (i > 0) expect(vLines[i]).toBeGreaterThan(vLines[i - 1]);
    }
  });

  it('TC-EXPORT-10: 公開唯讀分享視圖下點擊「分享」開啟 ShareExportModal 匯出分頁並完整支援列印與匯出，且不呼叫受保護成員 API', async () => {
    const memberSpy = vi.spyOn(ApiService, 'getWorkspaceMembers').mockResolvedValue([]);
    const onClose = vi.fn();
    const { container, unmount } = mountComponent(
      h(ShareExportModal, {
        document: richSampleDoc,
        initialTab: 'export',
        readOnly: true,
        onClose,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    // 唯讀訪客不應發出受保護的 getWorkspaceMembers 請求
    expect(memberSpy).not.toHaveBeenCalled();

    // 匯出分頁 8 項動作均存在且可用
    expect(container.querySelector('[data-export-action="pdf"]')).not.toBeNull();
    expect(container.querySelector('[data-export-action="print"]')).not.toBeNull();
    expect(container.querySelector('[data-export-action="markdown"]')).not.toBeNull();
    expect(container.querySelector('[data-export-action="word"]')).not.toBeNull();
    expect(container.querySelector('[data-export-action="textbundle"]')).not.toBeNull();

    // 切回分享分頁時只顯示唯讀複製連結介面，不顯示邀請協作者表單
    const shareTabBtn = Array.from(container.querySelectorAll('.segment-tab-btn')).find(
      (b) => b.textContent?.trim() === '分享'
    ) as HTMLButtonElement;
    shareTabBtn.click();
    await waitNextTick();
    expect(container.querySelector('.nui-invite-form')).toBeNull();
    expect(container.querySelector('.nui-primary-blue-btn')?.textContent?.trim()).toBe('複製連結');
  });

  it('TC-EXPORT-11: triggerDocumentPrint 在列印預覽尚未關閉前不會於 500ms 過早還原標題，僅於 afterprint 後還原', async () => {
    vi.useFakeTimers();
    const cancel = triggerDocumentPrint(richSampleDoc, { delayMs: 50 });
    expect(document.title).toBe('指標變動分析');

    vi.advanceTimersByTime(100);
    // requestAnimationFrame fallback 跑完並呼叫 window.print
    vi.advanceTimersByTime(1000);
    // 超過 1 秒且尚未觸發 afterprint：標題仍應保持文件標題供另存 PDF 作為預設檔名
    expect(document.title).toBe('指標變動分析');
    expect(document.documentElement.classList.contains('nraft-printing')).toBe(true);

    // 使用者關閉列印對話框觸發 afterprint -> 立刻還原
    window.dispatchEvent(new Event('afterprint'));
    expect(document.title).toBe('Nraft.do - 知識庫');
    expect(document.documentElement.classList.contains('nraft-printing')).toBe(false);
    cancel();
  });
});
