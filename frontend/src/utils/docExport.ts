import { Block, Document } from '../types';
import {
  cleanCopiedPlainText,
  escapeHtml,
  formatDocumentAsMarkdown,
  isSafeInlineUrl,
  isSafeMediaUrl,
  renderInlineMarkdown,
  stripInlineMarkdown,
} from './inlineMarkdown';
import { evaluateCell } from './tableFormula';
import { KANBAN_COLOR_OPTIONS, resolveKanbanData } from './kanbanHelper';
import { resolveOrderedListMarkers } from './orderedListNumbering';

const INVALID_FILENAME_RE = /[\x00-\x1f\x7f\\/:*?"<>|]+/g;
const MAX_FILENAME_LENGTH = 100;
const MAX_CANVAS_HEIGHT_PX = 15000;

export interface ResolvedTableGrid {
  headers: string[];
  rows: string[][];
}

export interface DocumentImageExportResult {
  filename: string;
  format: 'png' | 'svg';
  width: number;
  height: number;
}

/**
 * 淨化匯出檔名：移除跨平台非法字元並為空白/預設標題提供穩定回退
 */
export function sanitizeExportFilename(title?: string, fallback = '未命名頁面'): string {
  const trimmed = (title || '').trim();
  const base =
    !trimmed || trimmed === '未命名筆記' || trimmed === '未命名頁面'
      ? fallback
      : trimmed;
  const cleaned = base
    .replace(INVALID_FILENAME_RE, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[ ._]+|[ ._]+$/g, '')
    .slice(0, MAX_FILENAME_LENGTH)
    .trim();
  return cleaned || fallback;
}

/**
 * 取得列印／PDF 預設標題（用於頁首顯示與 Chrome 另存 PDF 預設檔名）
 */
export function getPrintableDocumentTitle(doc?: Pick<Document, 'title'> | null): string {
  return sanitizeExportFilename(doc?.title, '無標題文件');
}

/**
 * 透過安全 Blob URL 觸發瀏覽器檔案下載（延遲 revoke，避免 Safari/Firefox 中斷下載）
 */
export function triggerBlobDownload(blob: Blob, filename: string): void {
  if (typeof window === 'undefined' || typeof window.document === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const link = window.document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  window.document.body.appendChild(link);
  link.click();
  window.document.body.removeChild(link);
  setTimeout(() => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore revoke failures
    }
  }, 1500);
}

/**
 * 解析表格區塊資料並可選自動求值以 '=' 開頭的儲存格公式（統一相容 tableHeaders/tableRows 與 tableData）
 */
export function resolveTableGrid(
  block: Block,
  options?: { evaluateFormulas?: boolean; keepRawHeaders?: boolean }
): ResolvedTableGrid {
  const evaluateFormulas = options?.evaluateFormulas !== false;
  const keepRawHeaders = options?.keepRawHeaders === true;

  const rawHeaders = Array.isArray(block.meta?.tableHeaders)
    ? block.meta!.tableHeaders
    : Array.isArray(block.meta?.tableData?.[0])
      ? block.meta!.tableData![0]
      : [];
  const rawRows: string[][] = Array.isArray(block.meta?.tableRows)
    ? block.meta!.tableRows
    : Array.isArray(block.meta?.tableData)
      ? block.meta!.tableData!.slice(1)
      : [];

  const maxRowCols = rawRows.reduce(
    (max, row) => Math.max(max, Array.isArray(row) ? row.length : 0),
    0
  );
  const colCount = Math.max(rawHeaders.length, maxRowCols);
  if (colCount === 0) {
    return { headers: [], rows: [] };
  }

  const headers = Array.from({ length: colCount }, (_, idx) => {
    if (keepRawHeaders) {
      return String(rawHeaders[idx] ?? '');
    }
    const val = cleanCopiedPlainText(String(rawHeaders[idx] ?? ''));
    return val || `欄 ${idx + 1}`;
  });

  const rows = rawRows.map((row, rowIdx) =>
    Array.from({ length: colCount }, (_, colIdx) => {
      const rawCell = (Array.isArray(row) ? row[colIdx] : '') ?? '';
      if (!evaluateFormulas) {
        return String(rawCell);
      }
      const evaluated =
        typeof rawCell === 'string' && rawCell.startsWith('=')
          ? evaluateCell(rawCell, rawRows, new Set([`${rowIdx},${colIdx}`]))
          : String(rawCell);
      return cleanCopiedPlainText(evaluated);
    })
  );

  return { headers, rows };
}

function normalizeInlineTextForDisplay(raw: string): string {
  const normalized = (raw || '')
    .replace(/@\[(.*?)\]\(([a-zA-Z0-9_\-]+)\)/g, '$1')
    .replace(/\[\[(.*?)\|([a-zA-Z0-9_\-]+)\]\]/g, '$1');
  return cleanCopiedPlainText(stripInlineMarkdown(normalized));
}

function formatAttachmentBytes(bytes?: number | string): string {
  const n = typeof bytes === 'string' ? parseFloat(bytes) : Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = n;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 10 || idx === 0 ? Math.round(val) : Math.round(val * 10) / 10} ${units[idx]}`;
}

function isDuplicateTitleHeading(block: Block | undefined, displayTitle: string): boolean {
  if (!block || block.type !== 'heading') return false;
  return normalizeInlineTextForDisplay(block.content || '') === displayTitle.trim();
}

// ============================================================================
// 1. 純淨列印／另存為 PDF 生命週期管理
// ============================================================================

let savedOriginalDocumentTitle: string | null = null;

function blurActiveEditorElement(): void {
  if (typeof window === 'undefined' || typeof window.document === 'undefined') return;
  const active = window.document.activeElement as HTMLElement | null;
  if (active && typeof active.blur === 'function' && active !== window.document.body) {
    try {
      active.blur();
    } catch {
      // ignore blur error in detached DOM
    }
  }
}

export function preparePageForPrint(docTitle: string): void {
  if (typeof window === 'undefined' || typeof window.document === 'undefined') return;
  blurActiveEditorElement();
  if (savedOriginalDocumentTitle === null) {
    savedOriginalDocumentTitle = window.document.title;
  }
  const cleanTitle = sanitizeExportFilename(docTitle, '無標題文件');
  window.document.title = cleanTitle;
  window.document.documentElement.classList.add('nraft-printing');
}

export function restorePageAfterPrint(): void {
  if (typeof window === 'undefined' || typeof window.document === 'undefined') return;
  window.document.documentElement.classList.remove('nraft-printing');
  if (savedOriginalDocumentTitle !== null) {
    window.document.title = savedOriginalDocumentTitle;
    savedOriginalDocumentTitle = null;
  }
}

/**
 * 掛載瀏覽器原生 beforeprint / afterprint 生命週期（覆蓋 Cmd+P / Ctrl+P 與瀏覽器選單直接列印）
 */
export function registerDocumentPrintLifecycle(getTitle: () => string): () => void {
  if (typeof window === 'undefined') return () => {};
  const handleBeforePrint = () => {
    preparePageForPrint(getTitle());
  };
  const handleAfterPrint = () => {
    restorePageAfterPrint();
  };
  window.addEventListener('beforeprint', handleBeforePrint);
  window.addEventListener('afterprint', handleAfterPrint);
  return () => {
    window.removeEventListener('beforeprint', handleBeforePrint);
    window.removeEventListener('afterprint', handleAfterPrint);
    restorePageAfterPrint();
  };
}

/**
 * 透過「分享 > 匯出 > PDF / 列印」或「導出面板」觸發純淨文件列印／另存為 PDF
 */
export function triggerDocumentPrint(
  doc: Pick<Document, 'title'>,
  options?: { onBeforePrint?: () => void; delayMs?: number }
): () => void {
  options?.onBeforePrint?.();
  const printTitle = getPrintableDocumentTitle(doc);
  preparePageForPrint(printTitle);

  let cancelled = false;
  let restored = false;
  let printMediaQuery: MediaQueryList | null = null;
  let focusRestoreTimer: ReturnType<typeof setTimeout> | null = null;

  const cleanupAndRestore = () => {
    if (restored) return;
    restored = true;
    if (focusRestoreTimer) {
      clearTimeout(focusRestoreTimer);
      focusRestoreTimer = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('afterprint', cleanupAndRestore);
      window.removeEventListener('focus', handleWindowFocusAfterPrint);
    }
    if (printMediaQuery) {
      try {
        printMediaQuery.removeEventListener?.('change', handlePrintMediaChange);
      } catch {
        // ignore legacy removeEventListener failure
      }
      printMediaQuery = null;
    }
    restorePageAfterPrint();
  };

  const handlePrintMediaChange = (e: MediaQueryListEvent) => {
    if (!e.matches) {
      cleanupAndRestore();
    }
  };

  const handleWindowFocusAfterPrint = () => {
    // 僅在列印預覽關閉且頁面重新取得焦點、且目前非 print 媒體時兜底還原（避免預覽開啟中過早還原檔名）
    if (focusRestoreTimer) clearTimeout(focusRestoreTimer);
    focusRestoreTimer = setTimeout(() => {
      const stillPrinting =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('print').matches;
      if (!stillPrinting) {
        cleanupAndRestore();
      }
    }, 300);
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('afterprint', cleanupAndRestore, { once: true });
    if (typeof window.matchMedia === 'function') {
      try {
        printMediaQuery = window.matchMedia('print');
        printMediaQuery.addEventListener?.('change', handlePrintMediaChange);
      } catch {
        printMediaQuery = null;
      }
    }
  }

  const delayMs = options?.delayMs ?? 120;
  const runPrint = () => {
    if (cancelled || typeof window === 'undefined') return;
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('focus', handleWindowFocusAfterPrint, { once: true });
    }
    if (typeof window.print === 'function') {
      window.print();
    }
  };

  const timerId = setTimeout(() => {
    if (cancelled) return;
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        if (!cancelled) runPrint();
      });
    } else {
      runPrint();
    }
  }, delayMs);

  return () => {
    cancelled = true;
    clearTimeout(timerId);
    cleanupAndRestore();
  };
}

// ============================================================================
// 2. Markdown 匯出
// ============================================================================

export function exportDocumentAsMarkdown(doc: Document): string {
  const filename = `${sanitizeExportFilename(doc.title, '未命名頁面')}.md`;
  const markdown = formatDocumentAsMarkdown(doc);
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  triggerBlobDownload(blob, filename);
  return filename;
}

// ============================================================================
// 3. MS Word (.doc) 完整格式化 HTML 匯出
// ============================================================================

function renderWordInline(raw: string): string {
  const normalized = (raw || '')
    .replace(/@\[(.*?)\]\(([a-zA-Z0-9_\-]+)\)/g, '[$1](#doc=$2)')
    .replace(/\[\[(.*?)\|([a-zA-Z0-9_\-]+)\]\]/g, '[$1](#doc=$2)');
  return renderInlineMarkdown(normalized).replace(/\n/g, '<br />');
}

export function formatDocumentAsWordHtml(doc: Document): string {
  const title = sanitizeExportFilename(doc.title, '無標題文件');
  const displayTitle =
    doc.title && doc.title.trim() && doc.title.trim() !== '未命名筆記'
      ? doc.title.trim()
      : '無標題文件';
  const blocks = doc.blocks || [];
  const bodyParts: string[] = [];

  const coverSrc = (doc.coverUrl || doc.coverImage || '').trim();
  if (isSafeMediaUrl(coverSrc)) {
    bodyParts.push(
      `<p class="doc-cover"><img src="${escapeHtml(coverSrc)}" alt="文件封面" style="max-width:100%;max-height:240px;height:auto;" /></p>`
    );
  }

  let i = isDuplicateTitleHeading(blocks[0], displayTitle) ? 1 : 0;
  while (i < blocks.length) {
    const b = blocks[i];
    if (!b) {
      i++;
      continue;
    }

    // 連續同類型列表自動包裹於 <ul> / <ol>
    if (b.type === 'list') {
      const isOrdered = Boolean(b.meta?.ordered);
      const tag = isOrdered ? 'ol' : 'ul';
      const items: string[] = [];
      while (i < blocks.length && blocks[i]?.type === 'list' && Boolean(blocks[i].meta?.ordered) === isOrdered) {
        const item = blocks[i];
        const indentPx = Math.max(0, Number(item.meta?.indent || 0)) * 20;
        const styleAttr = indentPx > 0 ? ` style="margin-left:${indentPx}px;"` : '';
        items.push(`<li${styleAttr}>${renderWordInline(item.content || '')}</li>`);
        i++;
      }
      bodyParts.push(`<${tag}>${items.join('')}</${tag}>`);
      continue;
    }

    i++;

    switch (b.type) {
      case 'heading': {
        const text = cleanCopiedPlainText(b.content || '');
        if (!text) break;
        const lv = Math.min(3, Math.max(1, Number(b.meta?.level || 1)));
        bodyParts.push(`<h${lv}>${renderWordInline(b.content || '')}</h${lv}>`);
        break;
      }

      case 'table': {
        const { headers, rows } = resolveTableGrid(b);
        if (headers.length === 0) break;
        const headHtml = headers
          .map((hText) => `<th>${renderWordInline(hText)}</th>`)
          .join('');
        const rowsHtml = rows
          .map(
            (r) =>
              `<tr>${r.map((cell) => `<td>${cell ? renderWordInline(cell) : '&nbsp;'}</td>`).join('')}</tr>`
          )
          .join('');
        bodyParts.push(
          `<table><thead><tr>${headHtml}</tr></thead><tbody>${rowsHtml}</tbody></table>`
        );
        break;
      }

      case 'kanban': {
        const { title: boardTitle, columns } = resolveKanbanData(b);
        if (columns.length === 0) break;
        const headHtml = columns
          .map(
            (col) =>
              `<th>${escapeHtml(col.title)} <span style="color:#64748b;font-weight:400;">(${col.cards.length})</span></th>`
          )
          .join('');
        const bodyCells = columns
          .map((col) => {
            if (col.cards.length === 0) {
              return `<td><span style="color:#94a3b8;font-size:9pt;">（無項目）</span></td>`;
            }
            const cardsHtml = col.cards
              .map((card) => {
                const box = card.done ? '&#9745;' : '&#9744;';
                const titleStyle = card.done
                  ? 'text-decoration:line-through;color:#64748b;'
                  : 'font-weight:600;color:#0f172a;';
                const tagHtml = card.tag
                  ? ` <span class="kanban-tag">${escapeHtml(card.tag)}</span>`
                  : '';
                const descHtml = card.description
                  ? `<div class="kanban-card-desc">${renderWordInline(card.description)}</div>`
                  : '';
                return `<div class="kanban-card"><div style="${titleStyle}">${box} ${escapeHtml(card.title || '未命名卡片')}${tagHtml}</div>${descHtml}</div>`;
              })
              .join('');
            return `<td>${cardsHtml}</td>`;
          })
          .join('');
        const titleHtml = boardTitle
          ? `<p class="kanban-title">${escapeHtml(boardTitle)}</p>`
          : '';
        bodyParts.push(
          `${titleHtml}<table class="kanban-table"><thead><tr>${headHtml}</tr></thead><tbody><tr>${bodyCells}</tr></tbody></table>`
        );
        break;
      }

      case 'todo': {
        const checked = Boolean(b.meta?.checked);
        const indentPx = Math.max(0, Number(b.meta?.indent || 0)) * 20;
        const textStyle = checked ? 'text-decoration:line-through;color:#64748b;' : '';
        const box = checked ? '&#9745;' : '&#9744;';
        bodyParts.push(
          `<p class="todo-item" style="margin-left:${indentPx}px;"><span class="todo-box">${box}</span> <span style="${textStyle}">${renderWordInline(b.content || '')}</span></p>`
        );
        break;
      }

      case 'code': {
        const lang = escapeHtml(String(b.meta?.language || '').trim());
        const codeText = escapeHtml((b.content || '').replace(/\r\n|\r/g, '\n'));
        const langBar = lang ? `<div class="code-lang">${lang.toUpperCase()}</div>` : '';
        bodyParts.push(`<div class="code-block">${langBar}<pre><code>${codeText}</code></pre></div>`);
        break;
      }

      case 'mermaid': {
        const diagram = escapeHtml((b.content || '').replace(/\r\n|\r/g, '\n').trim());
        if (!diagram) break;
        bodyParts.push(`<div class="code-block"><div class="code-lang">MERMAID</div><pre><code>${diagram}</code></pre></div>`);
        break;
      }

      case 'math': {
        const formula = escapeHtml((b.content || '').replace(/\r\n|\r/g, '\n').trim());
        if (!formula) break;
        bodyParts.push(`<div class="math-block"><span class="math-tag">TeX</span> <code>${formula}</code></div>`);
        break;
      }

      case 'attachment': {
        const fileName = cleanCopiedPlainText(String(b.meta?.fileName || ''));
        if (!fileName || fileName === '文件附件.pdf') break;
        const sizeLabel = formatAttachmentBytes(b.meta?.fileSize);
        bodyParts.push(
          `<div class="attachment-box"><strong>&#128206; ${escapeHtml(fileName)}</strong>${
            sizeLabel ? ` <span class="attachment-size">(${escapeHtml(sizeLabel)})</span>` : ''
          }</div>`
        );
        break;
      }

      case 'whiteboard': {
        const wbTitle = cleanCopiedPlainText(b.content || '') || '自由塗鴉白板';
        bodyParts.push(`<div class="subpage-card"><div class="subpage-title">${escapeHtml(wbTitle)}</div></div>`);
        break;
      }

      case 'quote': {
        const text = cleanCopiedPlainText(b.content || '');
        if (!text) break;
        bodyParts.push(`<blockquote>${renderWordInline(b.content || '')}</blockquote>`);
        break;
      }

      case 'callout': {
        const text = cleanCopiedPlainText(b.content || '');
        if (!text) break;
        const icon = escapeHtml(String(b.meta?.icon || '💡'));
        bodyParts.push(`<div class="callout">${icon} ${renderWordInline(b.content || '')}</div>`);
        break;
      }

      case 'toggle': {
        const text = cleanCopiedPlainText(b.content || '');
        if (!text) break;
        bodyParts.push(`<p class="toggle-item"><strong>&#9656; ${renderWordInline(b.content || '')}</strong></p>`);
        break;
      }

      case 'image': {
        const src = (b.content || '').trim();
        const alt = escapeHtml(String(b.meta?.alt || '圖片'));
        if (isSafeMediaUrl(src)) {
          bodyParts.push(
            `<p class="img-wrap"><img src="${escapeHtml(src)}" alt="${alt}" style="max-width:100%;height:auto;" /></p>`
          );
        }
        break;
      }

      case 'card':
      case 'page': {
        const cardTitle = escapeHtml(
          normalizeInlineTextForDisplay(String(b.meta?.cardTitle || b.content || '')) || '無標題頁面'
        );
        const excerpt = escapeHtml(
          cleanCopiedPlainText(String(b.meta?.cardExcerpt || ''))
        );
        bodyParts.push(
          `<div class="subpage-card"><div class="subpage-title">${cardTitle}</div>${
            excerpt ? `<div class="subpage-excerpt">${excerpt}</div>` : ''
          }</div>`
        );
        break;
      }

      case 'link': {
        const rawUrl = String(b.meta?.url || b.content || '').trim();
        const linkTitle = escapeHtml(
          cleanCopiedPlainText(String(b.meta?.linkTitle || '')) || rawUrl
        );
        const linkDesc = escapeHtml(
          cleanCopiedPlainText(String(b.meta?.linkDescription || ''))
        );
        const safeHref = isSafeInlineUrl(rawUrl) ? escapeHtml(rawUrl) : '';
        bodyParts.push(
          `<div class="subpage-card"><div class="subpage-title">${
            safeHref ? `<a href="${safeHref}">${linkTitle}</a>` : linkTitle
          }</div>${linkDesc ? `<div class="subpage-excerpt">${linkDesc}</div>` : ''}${
            rawUrl ? `<div class="subpage-excerpt">${escapeHtml(rawUrl)}</div>` : ''
          }</div>`
        );
        break;
      }

      case 'divider': {
        const variant = b.meta?.dividerVariant;
        if (variant === 'dots') {
          bodyParts.push('<p style="text-align:center;color:#94a3b8;letter-spacing:10pt;margin:12pt 0;">&bull; &bull; &bull;</p>');
        } else if (variant === 'dotted') {
          bodyParts.push('<hr style="border:none;border-top:1.5pt dotted #94a3b8;margin:12pt 0;" />');
        } else if (variant === 'thick') {
          bodyParts.push('<hr style="border:none;border-top:2pt solid #18181b;margin:12pt 0;" />');
        } else {
          bodyParts.push('<hr />');
        }
        break;
      }

      case 'page_break': {
        bodyParts.push('<br clear="all" style="page-break-before:always;mso-break-type:section-break" />');
        break;
      }

      default: {
        const text = cleanCopiedPlainText(b.content || '');
        if (!text) break;
        const indentPx = Math.max(0, Number(b.meta?.indent || 0)) * 20;
        const styleAttr = indentPx > 0 ? ` style="margin-left:${indentPx}px;"` : '';
        bodyParts.push(`<p${styleAttr}>${renderWordInline(b.content || '')}</p>`);
        break;
      }
    }
  }

  return `\uFEFF<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40" lang="zh-TW">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>
  @page { size: A4 portrait; margin: 20mm; }
  body { font-family: "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", -apple-system, sans-serif; font-size: 11pt; line-height: 1.65; color: #18181b; }
  h1.doc-title { font-size: 22pt; font-weight: 700; color: #0f172a; margin: 0 0 16pt 0; border-bottom: 1pt solid #e2e8f0; padding-bottom: 8pt; }
  h1 { font-size: 18pt; font-weight: 700; color: #0f172a; margin: 16pt 0 8pt; }
  h2 { font-size: 14.5pt; font-weight: 700; color: #0f172a; margin: 14pt 0 6pt; }
  h3 { font-size: 12pt; font-weight: 600; color: #1e293b; margin: 12pt 0 4pt; }
  p { margin: 0 0 8pt; }
  ul, ol { margin: 4pt 0 10pt 20pt; padding: 0; }
  li { margin: 2pt 0; }
  table { width: 100%; border-collapse: collapse; margin: 10pt 0; table-layout: auto; }
  th, td { border: 1pt solid #cbd5e1; padding: 6pt 8pt; text-align: left; vertical-align: top; font-size: 10pt; word-break: break-word; }
  th { background-color: #f1f5f9; font-weight: 600; color: #0f172a; }
  blockquote { border-left: 3pt solid #94a3b8; padding: 4pt 10pt; margin: 8pt 0; color: #475569; background-color: #f8fafc; }
  .callout { border-left: 3pt solid #3b82f6; background-color: #eff6ff; padding: 8pt 12pt; margin: 8pt 0; border-radius: 4pt; }
  .code-block { border: 1pt solid #e2e8f0; background-color: #f8fafc; margin: 8pt 0; }
  .code-lang { font-size: 8.5pt; font-weight: 600; color: #64748b; padding: 4pt 10pt; border-bottom: 1pt solid #e2e8f0; }
  .math-block { border: 1pt solid #e2e8f0; background-color: #f8fafc; padding: 8pt 12pt; margin: 8pt 0; }
  .math-tag { font-size: 8.5pt; font-weight: 600; color: #475569; background: #e2e8f0; padding: 1pt 5pt; border-radius: 3pt; margin-right: 6pt; }
  .attachment-box { border: 1pt solid #cbd5e1; background-color: #f8fafc; padding: 6pt 10pt; margin: 8pt 0; font-size: 10pt; }
  .attachment-size { color: #64748b; font-size: 9pt; }
  pre { margin: 0; padding: 8pt 10pt; font-family: "SFMono-Regular", Consolas, monospace; font-size: 9.5pt; white-space: pre-wrap; word-break: break-word; }
  .subpage-card { border: 1pt solid #cbd5e1; padding: 8pt 12pt; margin: 8pt 0; background-color: #fafafa; }
  .subpage-title { font-weight: 600; color: #0f172a; }
  .subpage-excerpt { font-size: 9.5pt; color: #475569; margin-top: 3pt; }
  .kanban-title { font-size: 11.5pt; font-weight: 700; color: #0f172a; margin: 10pt 0 4pt; }
  .kanban-table td { background-color: #f8fafc; vertical-align: top; }
  .kanban-card { border: 1pt solid #e2e8f0; background-color: #ffffff; padding: 5pt 7pt; margin-bottom: 5pt; }
  .kanban-card-desc { font-size: 9pt; color: #475569; margin-top: 3pt; }
  .kanban-tag { font-size: 8pt; color: #1d4ed8; background-color: #eff6ff; padding: 1pt 4pt; }
  hr { border: none; border-top: 1pt solid #cbd5e1; margin: 12pt 0; }
</style>
</head>
<body>
<h1 class="doc-title">${escapeHtml(displayTitle)}</h1>
${bodyParts.join('\n')}
</body>
</html>`;
}

export function exportDocumentAsWord(doc: Document): string {
  const filename = `${sanitizeExportFilename(doc.title, '未命名頁面')}.doc`;
  const html = formatDocumentAsWordHtml(doc);
  const blob = new Blob([html], { type: 'application/msword;charset=utf-8' });
  triggerBlobDownload(blob, filename);
  return filename;
}

// ============================================================================
// 4. 零依賴標準 PKZIP (STORE + IEEE 802.3 CRC32) 與 TextBundle v2 (.textpack)
// ============================================================================

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function getDosDateTime(date = new Date()): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((date.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
}

/**
 * 打包符合標準 PKZIP 2.0 (UTF-8 flag 0x0800, STORE) 的二進位 ZIP 歸檔
 */
export function createZipArchive(entries: ZipEntryInput[], now = new Date()): Uint8Array {
  const encoder = new TextEncoder();
  const { dosTime, dosDate } = getDosDateTime(now);

  interface PreparedEntry {
    nameBytes: Uint8Array;
    data: Uint8Array;
    crc: number;
    localOffset: number;
  }

  const prepared: PreparedEntry[] = [];
  let localSectionSize = 0;
  let centralDirSize = 0;

  for (const entry of entries) {
    const cleanName = entry.name.replace(/^\/+/, '');
    const nameBytes = encoder.encode(cleanName);
    const crc = computeCrc32(entry.data);
    prepared.push({
      nameBytes,
      data: entry.data,
      crc,
      localOffset: localSectionSize,
    });
    localSectionSize += 30 + nameBytes.length + entry.data.length;
    centralDirSize += 46 + nameBytes.length;
  }

  const totalSize = localSectionSize + centralDirSize + 22;
  const output = new Uint8Array(totalSize);
  const view = new DataView(output.buffer);

  let offset = 0;

  // 1. Local file headers + file payloads
  for (const item of prepared) {
    view.setUint32(offset, 0x04034b50, true); // Local file header signature
    view.setUint16(offset + 4, 20, true); // Version needed to extract (2.0)
    view.setUint16(offset + 6, 0x0800, true); // General purpose bit flag (UTF-8)
    view.setUint16(offset + 8, 0, true); // Compression method (0 = STORE)
    view.setUint16(offset + 10, dosTime, true);
    view.setUint16(offset + 12, dosDate, true);
    view.setUint32(offset + 14, item.crc, true);
    view.setUint32(offset + 18, item.data.length, true); // Compressed size
    view.setUint32(offset + 22, item.data.length, true); // Uncompressed size
    view.setUint16(offset + 26, item.nameBytes.length, true);
    view.setUint16(offset + 28, 0, true); // Extra field length
    offset += 30;

    output.set(item.nameBytes, offset);
    offset += item.nameBytes.length;

    output.set(item.data, offset);
    offset += item.data.length;
  }

  const centralDirOffset = offset;

  // 2. Central directory headers
  for (const item of prepared) {
    view.setUint32(offset, 0x02014b50, true); // Central file header signature
    view.setUint16(offset + 4, 20, true); // Version made by
    view.setUint16(offset + 6, 20, true); // Version needed
    view.setUint16(offset + 8, 0x0800, true); // UTF-8 flag
    view.setUint16(offset + 10, 0, true); // STORE
    view.setUint16(offset + 12, dosTime, true);
    view.setUint16(offset + 14, dosDate, true);
    view.setUint32(offset + 16, item.crc, true);
    view.setUint32(offset + 20, item.data.length, true);
    view.setUint32(offset + 24, item.data.length, true);
    view.setUint16(offset + 28, item.nameBytes.length, true);
    view.setUint16(offset + 30, 0, true); // Extra length
    view.setUint16(offset + 32, 0, true); // Comment length
    view.setUint16(offset + 34, 0, true); // Disk number start
    view.setUint16(offset + 36, 0, true); // Internal attrs
    view.setUint32(offset + 38, 0, true); // External attrs
    view.setUint32(offset + 42, item.localOffset, true);
    offset += 46;

    output.set(item.nameBytes, offset);
    offset += item.nameBytes.length;
  }

  // 3. End of central directory record
  view.setUint32(offset, 0x06054b50, true);
  view.setUint16(offset + 4, 0, true);
  view.setUint16(offset + 6, 0, true);
  view.setUint16(offset + 8, prepared.length, true);
  view.setUint16(offset + 10, prepared.length, true);
  view.setUint32(offset + 12, centralDirSize, true);
  view.setUint32(offset + 16, centralDirOffset, true);
  view.setUint16(offset + 20, 0, true);

  return output;
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  const BufferCtor = (globalThis as any).Buffer;
  if (BufferCtor) {
    return new Uint8Array(BufferCtor.from(base64, 'base64'));
  }
  return new Uint8Array(0);
}

const SAFE_TEXTBUNDLE_IMAGE_EXT: Record<string, string> = {
  png: 'png',
  jpeg: 'jpg',
  jpg: 'jpg',
  gif: 'gif',
  webp: 'webp',
  avif: 'avif',
  bmp: 'bmp',
  ico: 'ico',
  'x-icon': 'ico',
};

/**
 * 打包符合 TextBundle v2 規範的標準 .textpack ZIP 檔案（含 info.json、text.markdown 與內嵌安全點陣 assets，禁止 SVG）
 */
export function buildTextBundleZip(doc: Document): Uint8Array {
  const encoder = new TextEncoder();
  const entries: ZipEntryInput[] = [];
  let assetIndex = 0;

  const rewrittenBlocks: Block[] = (doc.blocks || []).map((blk) => {
    if (blk?.type === 'image' && typeof blk.content === 'string') {
      const trimmedContent = blk.content.trim();
      if (!isSafeMediaUrl(trimmedContent)) {
        return blk;
      }
      const match = trimmedContent.match(/^data:image\/([a-zA-Z0-9.+-]+);base64,([\s\S]+)$/i);
      if (match) {
        const rawSubtype = match[1].toLowerCase();
        const ext = SAFE_TEXTBUNDLE_IMAGE_EXT[rawSubtype];
        if (!ext) {
          return blk;
        }
        assetIndex += 1;
        const assetPath = `assets/image-${assetIndex}.${ext}`;
        try {
          const binary = decodeBase64ToBytes(match[2].replace(/\s+/g, ''));
          if (binary.length > 0) {
            entries.push({ name: assetPath, data: binary });
            return { ...blk, content: assetPath };
          }
        } catch {
          // 保留原始圖片連結
        }
      }
    }
    return blk;
  });

  const markdown = formatDocumentAsMarkdown({ ...doc, blocks: rewrittenBlocks });
  const infoJson = JSON.stringify(
    {
      version: 2,
      type: 'net.daringfireball.markdown',
      transient: false,
      creatorIdentifier: 'do.nraft.app',
      creatorURL: 'https://nraft.do',
      'do.nraft.meta': {
        id: doc.id,
        title: doc.title || '無標題文件',
        tags: doc.tags || [],
        updatedAt: doc.updatedAt || Date.now(),
      },
    },
    null,
    2
  );

  entries.unshift(
    { name: 'info.json', data: encoder.encode(infoJson) },
    { name: 'text.markdown', data: encoder.encode(markdown) }
  );

  return createZipArchive(entries);
}

export function exportDocumentAsTextBundle(doc: Document): string {
  const filename = `${sanitizeExportFilename(doc.title, '未命名頁面')}.textpack`;
  const zipBytes = buildTextBundleZip(doc);
  const blob = new Blob([zipBytes as unknown as BlobPart], { type: 'application/zip' });
  triggerBlobDownload(blob, filename);
  return filename;
}

/**
 * 本地打包標準文件 ZIP（含 <title>.md 與 meta.json，供 ExportModal 在無網路或唯讀公開連結下無縫降級）
 */
export function buildDocumentZip(doc: Document): Uint8Array {
  const encoder = new TextEncoder();
  const safeName = sanitizeExportFilename(doc.title, doc.id || '未命名頁面');
  const markdown = formatDocumentAsMarkdown(doc);
  const metaJson = JSON.stringify(
    {
      id: doc.id,
      title: doc.title,
      coverImage: doc.coverImage || doc.coverUrl || '',
      icon: doc.icon || '',
      tags: doc.tags || [],
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    },
    null,
    2
  );
  return createZipArchive([
    { name: `${safeName}.md`, data: encoder.encode(markdown) },
    { name: 'meta.json', data: encoder.encode(metaJson) },
  ]);
}

// ============================================================================
// 5. 純淨長圖匯出（Canvas 2D 原生排版渲染 PNG，並提供純向量 SVG 兜底）
// ============================================================================

type WrappedMeasureFn = (text: string) => number;

function truncateTextToWidth(text: string, maxWidth: number, measure: WrappedMeasureFn): string {
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (measure(clean) <= maxWidth) return clean;
  const ellipsis = '…';
  const ellipsisW = measure(ellipsis);
  let out = '';
  for (const ch of Array.from(clean)) {
    const next = out + ch;
    if (out && measure(next) + ellipsisW > maxWidth) {
      return `${out.trimEnd()}${ellipsis}`;
    }
    out = next;
  }
  return out;
}

function wrapTextLines(text: string, maxWidth: number, measure: WrappedMeasureFn): string[] {
  const normalized = (text || '').replace(/\r\n|\r/g, '\n');
  const paragraphs = normalized.split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (!para) {
      lines.push('');
      continue;
    }
    let current = '';
    for (const ch of Array.from(para)) {
      const next = current + ch;
      if (current && measure(next) > maxWidth) {
        lines.push(current);
        current = ch === ' ' ? '' : ch;
      } else {
        current = next;
      }
    }
    if (current) {
      lines.push(current);
    }
  }

  return lines.length > 0 ? lines : [''];
}

function estimateTextWidthFallback(text: string, fontSize: number): number {
  let width = 0;
  for (const ch of Array.from(text)) {
    // CJK 與全形字元約 1.0em，拉丁字元約 0.56em
    width += /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch)
      ? fontSize * 1.02
      : fontSize * 0.56;
  }
  return width;
}

type RenderCommand =
  | { kind: 'title'; lines: string[]; y: number; height: number }
  | { kind: 'heading'; level: number; lines: string[]; y: number; height: number }
  | { kind: 'paragraph'; lines: string[]; indentX: number; y: number; height: number }
  | { kind: 'list'; marker: string; lines: string[]; indentX: number; y: number; height: number }
  | { kind: 'todo'; checked: boolean; lines: string[]; indentX: number; y: number; height: number }
  | { kind: 'toggle'; lines: string[]; indentX: number; y: number; height: number }
  | { kind: 'quote'; lines: string[]; y: number; height: number }
  | { kind: 'callout'; icon: string; lines: string[]; y: number; height: number }
  | { kind: 'code'; language: string; lines: string[]; y: number; height: number }
  | { kind: 'math'; lines: string[]; y: number; height: number }
  | { kind: 'attachment'; fileName: string; sizeLabel: string; y: number; height: number }
  | { kind: 'divider'; y: number; height: number }
  | { kind: 'card'; title: string; excerptLines: string[]; y: number; height: number }
  | {
      kind: 'table';
      headers: string[];
      fontSize: number;
      cellPadX: number;
      cellPadY: number;
      colWidths: number[];
      headerLines: string[][];
      headerHeight: number;
      rows: Array<{ cellLines: string[][]; rowHeight: number }>;
      y: number;
      height: number;
    }
  | {
      kind: 'kanban';
      title: string;
      rows: Array<{
        yOffset: number;
        rowHeight: number;
        cols: Array<{
          xOffset: number;
          width: number;
          title: string;
          count: number;
          dotColor: string;
          cards: Array<{
            yOffset: number;
            height: number;
            done: boolean;
            titleLines: string[];
            descLines: string[];
            tag?: string;
          }>;
        }>;
      }>;
      y: number;
      height: number;
    }
  | { kind: 'image'; src: string; alt: string; drawWidth: number; drawHeight: number; y: number; height: number };

interface ComputedImageLayout {
  width: number;
  height: number;
  paddingX: number;
  contentWidth: number;
  commands: RenderCommand[];
}

const FONT_SANS = "'PingFang TC', 'Noto Sans TC', 'Microsoft JhengHei', -apple-system, BlinkMacSystemFont, sans-serif";
const FONT_MONO = "'SFMono-Regular', Menlo, Monaco, Consolas, monospace";

function computeSafeColumnWidths(
  headers: string[],
  rows: string[][],
  contentWidth: number
): number[] {
  const colCount = headers.length;
  if (colCount <= 0) return [];
  const rawWeights = headers.map((hText, colIdx) => {
    let sampleMax = Math.max(4, hText.length * 1.2);
    for (const row of rows.slice(0, 12)) {
      sampleMax = Math.max(sampleMax, Math.min(48, (row[colIdx] || '').length));
    }
    return sampleMax;
  });
  const totalWeight = rawWeights.reduce((a, bVal) => a + bVal, 0) || colCount;
  const maxMinColW = Math.max(16, Math.floor(contentWidth / colCount));
  const minColW = Math.min(colCount >= 8 ? 36 : 72, maxMinColW);

  let colWidths = rawWeights.map((w) =>
    Math.max(minColW, Math.floor((w / totalWeight) * contentWidth))
  );
  const sumW = colWidths.reduce((a, bVal) => a + bVal, 0);
  if (sumW !== contentWidth) {
    const ratio = contentWidth / Math.max(1, sumW);
    const floorW = Math.min(minColW, Math.max(12, Math.floor(contentWidth / colCount)));
    colWidths = colWidths.map((w) => Math.max(floorW, Math.floor(w * ratio)));
    let diff = contentWidth - colWidths.reduce((a, bVal) => a + bVal, 0);
    // 將誤差均勻分配於較寬欄位，確保每欄恆為正值且總寬嚴格等於 contentWidth
    if (diff > 0) {
      let idx = 0;
      while (diff > 0) {
        colWidths[idx % colCount] += 1;
        diff -= 1;
        idx += 1;
      }
    } else if (diff < 0) {
      let guard = 0;
      while (diff < 0 && guard < contentWidth * 2) {
        let widestIdx = 0;
        for (let i = 1; i < colCount; i++) {
          if (colWidths[i] > colWidths[widestIdx]) widestIdx = i;
        }
        if (colWidths[widestIdx] <= 12) break;
        colWidths[widestIdx] -= 1;
        diff += 1;
        guard += 1;
      }
    }
  }
  return colWidths;
}

function computeDocumentImageLayout(
  doc: Document,
  measureCtx?: CanvasRenderingContext2D | null,
  loadedImages?: Map<string, HTMLImageElement | null>
): ComputedImageLayout {
  const width = 860;
  const paddingX = 56;
  const paddingTop = 52;
  const paddingBottom = 56;
  const contentWidth = width - paddingX * 2;
  const commands: RenderCommand[] = [];

  const measureWithFont = (font: string, fontSize: number): WrappedMeasureFn => {
    if (measureCtx) {
      return (t: string) => {
        if (measureCtx.font !== font) {
          measureCtx.font = font;
        }
        return measureCtx.measureText(t).width;
      };
    }
    return (t: string) => estimateTextWidthFallback(t, fontSize);
  };

  let cursorY = paddingTop;

  // 文件大標題
  const displayTitle =
    doc.title && doc.title.trim() && doc.title.trim() !== '未命名筆記'
      ? doc.title.trim()
      : '無標題文件';
  const titleLines = wrapTextLines(
    displayTitle,
    contentWidth,
    measureWithFont(`700 32px ${FONT_SANS}`, 32)
  );
  const titleHeight = titleLines.length * 42 + 16;
  commands.push({ kind: 'title', lines: titleLines, y: cursorY, height: titleHeight });
  cursorY += titleHeight + 12;

  const allBlocks = doc.blocks || [];
  const startIdx = isDuplicateTitleHeading(allBlocks[0], displayTitle) ? 1 : 0;
  const orderedMarkers = resolveOrderedListMarkers(allBlocks);

  for (let bIdx = startIdx; bIdx < allBlocks.length; bIdx++) {
    const b = allBlocks[bIdx];
    if (!b) continue;

    const indentX = Math.min(4, Math.max(0, Number(b.meta?.indent || 0))) * 24;

    switch (b.type) {
      case 'heading': {
        const text = normalizeInlineTextForDisplay(b.content || '');
        if (!text) break;
        const level = Math.min(3, Math.max(1, Number(b.meta?.level || 1)));
        const fontSize = level === 1 ? 24 : level === 2 ? 20 : 17;
        const lineHeight = Math.round(fontSize * 1.4);
        const lines = wrapTextLines(
          text,
          contentWidth,
          measureWithFont(`700 ${fontSize}px ${FONT_SANS}`, fontSize)
        );
        cursorY += 10;
        const height = lines.length * lineHeight;
        commands.push({ kind: 'heading', level, lines, y: cursorY, height });
        cursorY += height + 10;
        break;
      }

      case 'table': {
        const { headers, rows } = resolveTableGrid(b);
        if (headers.length === 0) break;
        const colCount = headers.length;
        const cellPadX = colCount >= 8 ? 5 : colCount >= 5 ? 8 : 12;
        const cellPadY = colCount >= 8 ? 7 : 10;
        const fontSize = colCount >= 10 ? 10.5 : colCount >= 7 ? 11.5 : colCount >= 5 ? 12.5 : 13.5;
        const lineHeight = Math.round(fontSize * 1.48);
        const measureHead = measureWithFont(`600 ${fontSize}px ${FONT_SANS}`, fontSize);
        const measureBody = measureWithFont(`400 ${fontSize}px ${FONT_SANS}`, fontSize);

        const colWidths = computeSafeColumnWidths(headers, rows, contentWidth);

        const headerLines = headers.map((hText, idx) =>
          wrapTextLines(
            normalizeInlineTextForDisplay(hText),
            Math.max(10, colWidths[idx] - cellPadX * 2),
            measureHead
          )
        );
        const maxHeadLineCount = Math.max(1, ...headerLines.map((l) => l.length));
        const headerHeight = maxHeadLineCount * lineHeight + cellPadY * 2;

        const computedRows = rows.map((row) => {
          const cellLines = row.map((cell, idx) =>
            wrapTextLines(
              normalizeInlineTextForDisplay(cell),
              Math.max(10, colWidths[idx] - cellPadX * 2),
              measureBody
            )
          );
          const maxLines = Math.max(1, ...cellLines.map((l) => l.length));
          return {
            cellLines,
            rowHeight: maxLines * lineHeight + cellPadY * 2,
          };
        });

        const totalTableH =
          headerHeight + computedRows.reduce((sum, r) => sum + r.rowHeight, 0);
        cursorY += 6;
        commands.push({
          kind: 'table',
          headers,
          fontSize,
          cellPadX,
          cellPadY,
          colWidths,
          headerLines,
          headerHeight,
          rows: computedRows,
          y: cursorY,
          height: totalTableH,
        });
        cursorY += totalTableH + 14;
        break;
      }

      case 'kanban': {
        const { title: boardTitle, columns } = resolveKanbanData(b);
        if (columns.length === 0) break;

        const maxColsPerRow = Math.min(3, columns.length);
        const colGap = 12;
        const colPad = 10;
        const cardGap = 8;
        const measureColHead = measureWithFont(`600 13px ${FONT_SANS}`, 13);
        const measureCardTitle = measureWithFont(`600 13px ${FONT_SANS}`, 13);
        const measureCardDesc = measureWithFont(`400 11.5px ${FONT_SANS}`, 11.5);
        const measureCardTag = measureWithFont(`600 10.5px ${FONT_SANS}`, 10.5);

        let localY = boardTitle ? 30 : 0;
        const layoutRows: Array<{
          yOffset: number;
          rowHeight: number;
          cols: Array<{
            xOffset: number;
            width: number;
            title: string;
            count: number;
            dotColor: string;
            cards: Array<{
              yOffset: number;
              height: number;
              done: boolean;
              titleLines: string[];
              descLines: string[];
              tag?: string;
            }>;
          }>;
        }> = [];

        for (let rStart = 0; rStart < columns.length; rStart += maxColsPerRow) {
          const slice = columns.slice(rStart, rStart + maxColsPerRow);
          const colCount = slice.length;
          const colW = Math.floor((contentWidth - colGap * (colCount - 1)) / colCount);
          const innerCardW = Math.max(60, colW - colPad * 2 - 16);
          const colHeaderMaxW = Math.max(40, colW - 56);

          let maxRowH = 68;
          const builtCols = slice.map((col, idx) => {
            const dotColor =
              KANBAN_COLOR_OPTIONS.find((c) => c.id === col.color)?.dot || '#64748b';
            const displayColTitle = truncateTextToWidth(col.title || `欄位 ${idx + 1}`, colHeaderMaxW, measureColHead);
            let cardY = 34;
            const builtCards = col.cards.map((card) => {
              const titleLines = wrapTextLines(
                `${card.done ? '☑' : '☐'} ${normalizeInlineTextForDisplay(card.title || '未命名卡片')}`,
                innerCardW,
                measureCardTitle
              );
              const descLines = card.description
                ? wrapTextLines(
                    normalizeInlineTextForDisplay(card.description),
                    innerCardW,
                    measureCardDesc
                  ).slice(0, 3)
                : [];
              const displayTag = card.tag
                ? truncateTextToWidth(card.tag, Math.max(40, innerCardW - 10), measureCardTag)
                : undefined;
              const tagH = displayTag ? 18 : 0;
              const cardH = 14 + titleLines.length * 18 + descLines.length * 16 + tagH;
              const entry = {
                yOffset: cardY,
                height: cardH,
                done: Boolean(card.done),
                titleLines,
                descLines,
                tag: displayTag,
              };
              cardY += cardH + cardGap;
              return entry;
            });

            const colH = Math.max(68, cardY + colPad);
            if (colH > maxRowH) maxRowH = colH;

            return {
              xOffset: idx * (colW + colGap),
              width: colW,
              title: displayColTitle,
              count: col.cards.length,
              dotColor,
              cards: builtCards,
            };
          });

          layoutRows.push({
            yOffset: localY,
            rowHeight: maxRowH,
            cols: builtCols,
          });
          localY += maxRowH + 12;
        }

        const totalKanbanH = Math.max(80, localY);
        cursorY += 6;
        commands.push({
          kind: 'kanban',
          title: boardTitle,
          rows: layoutRows,
          y: cursorY,
          height: totalKanbanH,
        });
        cursorY += totalKanbanH + 14;
        break;
      }

      case 'list': {
        const text = normalizeInlineTextForDisplay(b.content || '');
        if (!text) break;
        const marker = b.meta?.ordered
          ? orderedMarkers.get(bIdx)?.label || `${b.meta?.orderIndex || 1}.`
          : '•';
        const markerOffset = Math.max(24, marker.length * 8 + 8);
        const lines = wrapTextLines(
          text,
          Math.max(160, contentWidth - indentX - markerOffset),
          measureWithFont(`400 15px ${FONT_SANS}`, 15)
        );
        const height = lines.length * 24;
        commands.push({ kind: 'list', marker, lines, indentX, y: cursorY, height });
        cursorY += height + 6;
        break;
      }

      case 'todo': {
        const text = normalizeInlineTextForDisplay(b.content || '');
        if (!text) break;
        const lines = wrapTextLines(
          text,
          Math.max(160, contentWidth - indentX - 28),
          measureWithFont(`400 15px ${FONT_SANS}`, 15)
        );
        const height = lines.length * 24;
        commands.push({
          kind: 'todo',
          checked: Boolean(b.meta?.checked),
          lines,
          indentX,
          y: cursorY,
          height,
        });
        cursorY += height + 6;
        break;
      }

      case 'toggle': {
        const text = normalizeInlineTextForDisplay(b.content || '');
        if (!text) break;
        const lines = wrapTextLines(
          text,
          Math.max(160, contentWidth - indentX - 24),
          measureWithFont(`600 15px ${FONT_SANS}`, 15)
        );
        const height = lines.length * 24;
        commands.push({ kind: 'toggle', lines, indentX, y: cursorY, height });
        cursorY += height + 6;
        break;
      }

      case 'quote': {
        const text = normalizeInlineTextForDisplay(b.content || '');
        if (!text) break;
        const lines = wrapTextLines(
          text,
          contentWidth - 28,
          measureWithFont(`400 15px ${FONT_SANS}`, 15)
        );
        const height = lines.length * 24 + 12;
        commands.push({ kind: 'quote', lines, y: cursorY, height });
        cursorY += height + 10;
        break;
      }

      case 'callout': {
        const text = normalizeInlineTextForDisplay(b.content || '');
        if (!text) break;
        const icon = String(b.meta?.icon || '💡');
        const lines = wrapTextLines(
          text,
          contentWidth - 52,
          measureWithFont(`400 15px ${FONT_SANS}`, 15)
        );
        const height = lines.length * 24 + 24;
        commands.push({ kind: 'callout', icon, lines, y: cursorY, height });
        cursorY += height + 12;
        break;
      }

      case 'code': {
        const codeRaw = (b.content || '').replace(/\r\n|\r/g, '\n');
        const lines = wrapTextLines(
          codeRaw,
          contentWidth - 32,
          measureWithFont(`400 13px ${FONT_MONO}`, 13)
        );
        const lang = String(b.meta?.language || '').trim();
        const headerH = lang ? 28 : 0;
        const height = headerH + lines.length * 20 + 24;
        commands.push({ kind: 'code', language: lang, lines, y: cursorY, height });
        cursorY += height + 12;
        break;
      }

      case 'mermaid': {
        const diagramRaw = (b.content || '').replace(/\r\n|\r/g, '\n').trim();
        if (!diagramRaw) break;
        const lines = wrapTextLines(
          diagramRaw,
          contentWidth - 32,
          measureWithFont(`400 13px ${FONT_MONO}`, 13)
        );
        const height = 28 + lines.length * 20 + 24;
        commands.push({ kind: 'code', language: 'MERMAID', lines, y: cursorY, height });
        cursorY += height + 12;
        break;
      }

      case 'math': {
        const formulaRaw = (b.content || '').replace(/\r\n|\r/g, '\n').trim();
        if (!formulaRaw) break;
        const lines = wrapTextLines(
          formulaRaw,
          contentWidth - 70,
          measureWithFont(`400 13.5px ${FONT_MONO}`, 13.5)
        );
        const height = lines.length * 22 + 24;
        commands.push({ kind: 'math', lines, y: cursorY, height });
        cursorY += height + 12;
        break;
      }

      case 'attachment': {
        const fileName = cleanCopiedPlainText(String(b.meta?.fileName || ''));
        if (!fileName || fileName === '文件附件.pdf') break;
        const sizeLabel = formatAttachmentBytes(b.meta?.fileSize);
        const height = 46;
        commands.push({ kind: 'attachment', fileName, sizeLabel, y: cursorY, height });
        cursorY += height + 10;
        break;
      }

      case 'whiteboard': {
        const wbTitle = cleanCopiedPlainText(b.content || '') || '自由塗鴉白板';
        const height = 46;
        commands.push({ kind: 'card', title: wbTitle, excerptLines: [], y: cursorY, height });
        cursorY += height + 12;
        break;
      }

      case 'divider':
      case 'page_break': {
        commands.push({ kind: 'divider', y: cursorY, height: b.type === 'page_break' ? 28 : 20 });
        cursorY += b.type === 'page_break' ? 28 : 20;
        break;
      }

      case 'card':
      case 'page': {
        const cardTitle =
          normalizeInlineTextForDisplay(String(b.meta?.cardTitle || b.content || '')) ||
          '無標題頁面';
        const excerpt = cleanCopiedPlainText(String(b.meta?.cardExcerpt || ''));
        const excerptLines = excerpt
          ? wrapTextLines(excerpt, contentWidth - 36, measureWithFont(`400 13.5px ${FONT_SANS}`, 13.5)).slice(0, 3)
          : [];
        const height = 46 + excerptLines.length * 20;
        commands.push({ kind: 'card', title: cardTitle, excerptLines, y: cursorY, height });
        cursorY += height + 12;
        break;
      }

      case 'link': {
        const rawUrl = String(b.meta?.url || b.content || '').trim();
        const linkTitle = cleanCopiedPlainText(String(b.meta?.linkTitle || '')) || rawUrl || '網頁連結';
        const linkDesc = cleanCopiedPlainText(String(b.meta?.linkDescription || ''));
        const subText = [linkDesc, rawUrl].filter(Boolean).join(' — ');
        const excerptLines = subText
          ? wrapTextLines(subText, contentWidth - 36, measureWithFont(`400 13.5px ${FONT_SANS}`, 13.5)).slice(0, 3)
          : [];
        const height = 46 + excerptLines.length * 20;
        commands.push({ kind: 'card', title: linkTitle, excerptLines, y: cursorY, height });
        cursorY += height + 12;
        break;
      }

      case 'image': {
        const src = (b.content || '').trim();
        if (!src || !isSafeMediaUrl(src)) break;
        const alt = String(b.meta?.alt || '圖片');
        const imgEl = loadedImages?.get(src) || null;
        let drawWidth = contentWidth;
        let drawHeight = 160;
        if (imgEl && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
          const maxImgH = 420;
          const ratio = Math.min(contentWidth / imgEl.naturalWidth, maxImgH / imgEl.naturalHeight, 1);
          drawWidth = Math.round(imgEl.naturalWidth * ratio);
          drawHeight = Math.max(40, Math.round(imgEl.naturalHeight * ratio));
        }
        const height = drawHeight;
        commands.push({ kind: 'image', src, alt, drawWidth, drawHeight, y: cursorY, height });
        cursorY += height + 14;
        break;
      }

      default: {
        const text = normalizeInlineTextForDisplay(b.content || '');
        if (!text) break;
        const lines = wrapTextLines(
          text,
          Math.max(160, contentWidth - indentX),
          measureWithFont(`400 15px ${FONT_SANS}`, 15)
        );
        const height = lines.length * 25;
        commands.push({ kind: 'paragraph', lines, indentX, y: cursorY, height });
        cursorY += height + 10;
        break;
      }
    }
  }

  return {
    width,
    height: Math.max(240, cursorY + paddingBottom),
    paddingX,
    contentWidth,
    commands,
  };
}

function loadImageWithTimeout(src: string, timeoutMs = 3000): Promise<HTMLImageElement | null> {
  if (typeof Image === 'undefined' || !isSafeMediaUrl(src)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const img = new Image();
    let settled = false;
    const done = (result: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    if (!src.startsWith('data:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => done(img);
    img.onerror = () => done(null);
    img.src = src;
  });
}

/**
 * 產生乾淨純向量文件 SVG（同時作為無 Canvas 2D 環境的高保真兜底方案）
 */
export function buildDocumentSvg(doc: Document): { svg: string; width: number; height: number } {
  const layout = computeDocumentImageLayout(doc, null);
  const parts: string[] = [
    `<rect x="0" y="0" width="${layout.width}" height="${layout.height}" fill="#ffffff" />`,
  ];
  const x0 = layout.paddingX;
  const cw = layout.contentWidth;

  for (const cmd of layout.commands) {
    switch (cmd.kind) {
      case 'title': {
        cmd.lines.forEach((line, idx) => {
          parts.push(
            `<text x="${x0}" y="${cmd.y + 30 + idx * 42}" font-family="${FONT_SANS}" font-size="32" font-weight="700" fill="#0f172a">${escapeHtml(line)}</text>`
          );
        });
        const lineY = cmd.y + cmd.height - 4;
        parts.push(
          `<line x1="${x0}" y1="${lineY}" x2="${x0 + cw}" y2="${lineY}" stroke="#e2e8f0" stroke-width="1" />`
        );
        break;
      }

      case 'heading': {
        const fontSize = cmd.level === 1 ? 24 : cmd.level === 2 ? 20 : 17;
        const lh = Math.round(fontSize * 1.4);
        cmd.lines.forEach((line, idx) => {
          parts.push(
            `<text x="${x0}" y="${cmd.y + fontSize + idx * lh}" font-family="${FONT_SANS}" font-size="${fontSize}" font-weight="700" fill="#0f172a">${escapeHtml(line)}</text>`
          );
        });
        break;
      }

      case 'paragraph': {
        cmd.lines.forEach((line, idx) => {
          parts.push(
            `<text x="${x0 + cmd.indentX}" y="${cmd.y + 18 + idx * 25}" font-family="${FONT_SANS}" font-size="15" fill="#1e293b">${escapeHtml(line)}</text>`
          );
        });
        break;
      }

      case 'list': {
        const markerOffset = Math.max(22, cmd.marker.length * 8 + 8);
        parts.push(
          `<text x="${x0 + cmd.indentX}" y="${cmd.y + 18}" font-family="${FONT_SANS}" font-size="15" font-weight="600" fill="#475569">${escapeHtml(cmd.marker)}</text>`
        );
        cmd.lines.forEach((line, idx) => {
          parts.push(
            `<text x="${x0 + cmd.indentX + markerOffset}" y="${cmd.y + 18 + idx * 24}" font-family="${FONT_SANS}" font-size="15" fill="#1e293b">${escapeHtml(line)}</text>`
          );
        });
        break;
      }

      case 'todo': {
        const boxY = cmd.y + 5;
        parts.push(
          `<rect x="${x0 + cmd.indentX}" y="${boxY}" width="15" height="15" rx="3" fill="${cmd.checked ? '#10b981' : '#ffffff'}" stroke="${cmd.checked ? '#10b981' : '#94a3b8'}" stroke-width="1.5" />`
        );
        if (cmd.checked) {
          parts.push(
            `<path d="M ${x0 + cmd.indentX + 3.5} ${boxY + 7.5} L ${x0 + cmd.indentX + 6.5} ${boxY + 10.8} L ${x0 + cmd.indentX + 11.8} ${boxY + 4.5}" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />`
          );
        }
        cmd.lines.forEach((line, idx) => {
          parts.push(
            `<text x="${x0 + cmd.indentX + 24}" y="${cmd.y + 18 + idx * 24}" font-family="${FONT_SANS}" font-size="15" fill="${cmd.checked ? '#64748b' : '#1e293b'}"${cmd.checked ? ' text-decoration="line-through"' : ''}>${escapeHtml(line)}</text>`
          );
        });
        break;
      }

      case 'toggle': {
        parts.push(
          `<text x="${x0 + cmd.indentX}" y="${cmd.y + 18}" font-family="${FONT_SANS}" font-size="14" font-weight="600" fill="#475569">▸</text>`
        );
        cmd.lines.forEach((line, idx) => {
          parts.push(
            `<text x="${x0 + cmd.indentX + 18}" y="${cmd.y + 18 + idx * 24}" font-family="${FONT_SANS}" font-size="15" font-weight="600" fill="#0f172a">${escapeHtml(line)}</text>`
          );
        });
        break;
      }

      case 'quote': {
        parts.push(
          `<rect x="${x0}" y="${cmd.y}" width="4" height="${cmd.height}" rx="2" fill="#94a3b8" />`
        );
        cmd.lines.forEach((line, idx) => {
          parts.push(
            `<text x="${x0 + 18}" y="${cmd.y + 22 + idx * 24}" font-family="${FONT_SANS}" font-size="15" fill="#475569">${escapeHtml(line)}</text>`
          );
        });
        break;
      }

      case 'callout': {
        parts.push(
          `<rect x="${x0}" y="${cmd.y}" width="${cw}" height="${cmd.height}" rx="8" fill="#eff6ff" stroke="#bfdbfe" stroke-width="1" />`
        );
        parts.push(
          `<rect x="${x0}" y="${cmd.y}" width="4" height="${cmd.height}" rx="2" fill="#3b82f6" />`
        );
        parts.push(
          `<text x="${x0 + 14}" y="${cmd.y + 28}" font-family="${FONT_SANS}" font-size="16" fill="#1e3a8a">${escapeHtml(cmd.icon)}</text>`
        );
        cmd.lines.forEach((line, idx) => {
          parts.push(
            `<text x="${x0 + 40}" y="${cmd.y + 28 + idx * 24}" font-family="${FONT_SANS}" font-size="15" fill="#1e3a8a">${escapeHtml(line)}</text>`
          );
        });
        break;
      }

      case 'code': {
        parts.push(
          `<rect x="${x0}" y="${cmd.y}" width="${cw}" height="${cmd.height}" rx="8" fill="#f8fafc" stroke="#e2e8f0" stroke-width="1" />`
        );
        let codeTop = cmd.y + 26;
        if (cmd.language) {
          parts.push(
            `<text x="${x0 + 14}" y="${cmd.y + 19}" font-family="${FONT_SANS}" font-size="11" font-weight="600" fill="#64748b">${escapeHtml(cmd.language.toUpperCase())}</text>`
          );
          parts.push(
            `<line x1="${x0}" y1="${cmd.y + 28}" x2="${x0 + cw}" y2="${cmd.y + 28}" stroke="#e2e8f0" stroke-width="1" />`
          );
          codeTop = cmd.y + 48;
        }
        cmd.lines.forEach((line, idx) => {
          parts.push(
            `<text x="${x0 + 16}" y="${codeTop + idx * 20}" font-family="${FONT_MONO}" font-size="13" fill="#0f172a" xml:space="preserve">${escapeHtml(line)}</text>`
          );
        });
        break;
      }

      case 'math': {
        parts.push(
          `<rect x="${x0}" y="${cmd.y}" width="${cw}" height="${cmd.height}" rx="8" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1" />`
        );
        parts.push(
          `<rect x="${x0 + 12}" y="${cmd.y + 10}" width="34" height="20" rx="4" fill="#e2e8f0" />`
        );
        parts.push(
          `<text x="${x0 + 29}" y="${cmd.y + 24}" text-anchor="middle" font-family="${FONT_SANS}" font-size="11" font-weight="600" fill="#334155">TeX</text>`
        );
        cmd.lines.forEach((line, idx) => {
          parts.push(
            `<text x="${x0 + 56}" y="${cmd.y + 25 + idx * 22}" font-family="${FONT_MONO}" font-size="13.5" fill="#0f172a">${escapeHtml(line)}</text>`
          );
        });
        break;
      }

      case 'attachment': {
        parts.push(
          `<rect x="${x0}" y="${cmd.y}" width="${cw}" height="${cmd.height}" rx="8" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1" />`
        );
        parts.push(
          `<text x="${x0 + 16}" y="${cmd.y + 28}" font-family="${FONT_SANS}" font-size="14" font-weight="600" fill="#0f172a">${escapeHtml(`📎 ${cmd.fileName}`)}</text>`
        );
        if (cmd.sizeLabel) {
          parts.push(
            `<text x="${x0 + cw - 16}" y="${cmd.y + 28}" text-anchor="end" font-family="${FONT_SANS}" font-size="12" fill="#64748b">${escapeHtml(cmd.sizeLabel)}</text>`
          );
        }
        break;
      }

      case 'table': {
        const fontSize = cmd.fontSize;
        const lh = Math.round(fontSize * 1.48);
        parts.push(
          `<rect x="${x0}" y="${cmd.y}" width="${cw}" height="${cmd.headerHeight}" fill="#f1f5f9" />`
        );
        parts.push(
          `<rect x="${x0}" y="${cmd.y}" width="${cw}" height="${cmd.height}" fill="none" stroke="#cbd5e1" stroke-width="1" />`
        );
        let colX = x0;
        cmd.colWidths.forEach((colW, colIdx) => {
          if (colIdx > 0) {
            parts.push(
              `<line x1="${colX}" y1="${cmd.y}" x2="${colX}" y2="${cmd.y + cmd.height}" stroke="#cbd5e1" stroke-width="1" />`
            );
          }
          cmd.headerLines[colIdx].forEach((line, lIdx) => {
            parts.push(
              `<text x="${colX + cmd.cellPadX}" y="${cmd.y + cmd.cellPadY + fontSize + lIdx * lh}" font-family="${FONT_SANS}" font-size="${fontSize}" font-weight="600" fill="#0f172a">${escapeHtml(line)}</text>`
            );
          });
          colX += colW;
        });

        let rowY = cmd.y + cmd.headerHeight;
        cmd.rows.forEach((row) => {
          parts.push(
            `<line x1="${x0}" y1="${rowY}" x2="${x0 + cw}" y2="${rowY}" stroke="#cbd5e1" stroke-width="1" />`
          );
          let cx = x0;
          cmd.colWidths.forEach((colW, colIdx) => {
            (row.cellLines[colIdx] || []).forEach((line, lIdx) => {
              parts.push(
                `<text x="${cx + cmd.cellPadX}" y="${rowY + cmd.cellPadY + fontSize + lIdx * lh}" font-family="${FONT_SANS}" font-size="${fontSize}" fill="#1e293b">${escapeHtml(line)}</text>`
              );
            });
            cx += colW;
          });
          rowY += row.rowHeight;
        });
        break;
      }

      case 'kanban': {
        if (cmd.title) {
          parts.push(
            `<text x="${x0}" y="${cmd.y + 18}" font-family="${FONT_SANS}" font-size="16" font-weight="700" fill="#0f172a">${escapeHtml(cmd.title)}</text>`
          );
        }
        for (const row of cmd.rows) {
          const ry = cmd.y + row.yOffset;
          for (const col of row.cols) {
            const cx = x0 + col.xOffset;
            parts.push(
              `<rect x="${cx}" y="${ry}" width="${col.width}" height="${row.rowHeight}" rx="8" fill="#f8fafc" stroke="#e2e8f0" stroke-width="1" />`
            );
            parts.push(`<circle cx="${cx + 14}" cy="${ry + 18}" r="4" fill="${escapeHtml(col.dotColor)}" />`);
            parts.push(
              `<text x="${cx + 24}" y="${ry + 22}" font-family="${FONT_SANS}" font-size="13" font-weight="600" fill="#1e293b">${escapeHtml(col.title)}</text>`
            );
            parts.push(
              `<text x="${cx + col.width - 12}" y="${ry + 22}" text-anchor="end" font-family="${FONT_SANS}" font-size="11.5" fill="#64748b">${col.count}</text>`
            );
            for (const card of col.cards) {
              const ky = ry + card.yOffset;
              const kw = col.width - 20;
              parts.push(
                `<rect x="${cx + 10}" y="${ky}" width="${kw}" height="${card.height}" rx="6" fill="#ffffff" stroke="#e2e8f0" stroke-width="1" />`
              );
              card.titleLines.forEach((line, lIdx) => {
                parts.push(
                  `<text x="${cx + 18}" y="${ky + 18 + lIdx * 18}" font-family="${FONT_SANS}" font-size="12.5" font-weight="600" fill="${card.done ? '#64748b' : '#0f172a'}"${card.done ? ' text-decoration="line-through"' : ''}>${escapeHtml(line)}</text>`
                );
              });
              const descStart = ky + 18 + card.titleLines.length * 18;
              card.descLines.forEach((line, lIdx) => {
                parts.push(
                  `<text x="${cx + 18}" y="${descStart + lIdx * 16}" font-family="${FONT_SANS}" font-size="11.5" fill="#475569">${escapeHtml(line)}</text>`
                );
              });
              if (card.tag) {
                const tagY = descStart + card.descLines.length * 16;
                parts.push(
                  `<text x="${cx + 18}" y="${tagY}" font-family="${FONT_SANS}" font-size="10.5" font-weight="600" fill="#2563eb">#${escapeHtml(card.tag)}</text>`
                );
              }
            }
          }
        }
        break;
      }

      case 'card': {
        parts.push(
          `<rect x="${x0}" y="${cmd.y}" width="${cw}" height="${cmd.height}" rx="8" fill="#fafafa" stroke="#cbd5e1" stroke-width="1" />`
        );
        parts.push(
          `<text x="${x0 + 16}" y="${cmd.y + 28}" font-family="${FONT_SANS}" font-size="15" font-weight="600" fill="#0f172a">${escapeHtml(cmd.title)}</text>`
        );
        cmd.excerptLines.forEach((line, idx) => {
          parts.push(
            `<text x="${x0 + 16}" y="${cmd.y + 48 + idx * 20}" font-family="${FONT_SANS}" font-size="13.5" fill="#475569">${escapeHtml(line)}</text>`
          );
        });
        break;
      }

      case 'divider': {
        parts.push(
          `<line x1="${x0}" y1="${cmd.y + 10}" x2="${x0 + cw}" y2="${cmd.y + 10}" stroke="#cbd5e1" stroke-width="1" />`
        );
        break;
      }

      case 'image': {
        if (/^data:image\/[a-zA-Z0-9.+-]+;base64,/i.test(cmd.src)) {
          parts.push(
            `<image x="${x0}" y="${cmd.y}" width="${cmd.drawWidth}" height="${cmd.drawHeight}" href="${escapeHtml(cmd.src)}" preserveAspectRatio="xMinYMid meet" />`
          );
        } else {
          parts.push(
            `<rect x="${x0}" y="${cmd.y}" width="${cw}" height="${cmd.height}" rx="8" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1" />`
          );
          parts.push(
            `<text x="${x0 + cw / 2}" y="${cmd.y + cmd.height / 2}" text-anchor="middle" font-family="${FONT_SANS}" font-size="14" fill="#64748b">${escapeHtml(`[圖片] ${cmd.alt}`)}</text>`
          );
        }
        break;
      }
    }
  }

  const svg = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}">\n${parts.join('\n')}\n</svg>`;
  return { svg, width: layout.width, height: layout.height };
}

/**
 * 匯出純淨文件長圖（優先 Canvas 2D 高清 2x PNG，不支援 Canvas 2D 時優雅降級為 SVG）
 */
export async function exportDocumentAsImage(doc: Document): Promise<DocumentImageExportResult> {
  const safeBase = sanitizeExportFilename(doc.title, '未命名頁面');

  const canUseCanvas =
    typeof window !== 'undefined' &&
    typeof window.document !== 'undefined' &&
    typeof window.document.createElement === 'function';

  let canvas: HTMLCanvasElement | null = null;
  let ctx: CanvasRenderingContext2D | null = null;
  if (canUseCanvas) {
    try {
      canvas = window.document.createElement('canvas');
      ctx = canvas.getContext ? canvas.getContext('2d') : null;
    } catch {
      ctx = null;
    }
  }

  if (!canvas || !ctx) {
    const { svg, width, height } = buildDocumentSvg(doc);
    const filename = `${safeBase}.svg`;
    triggerBlobDownload(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), filename);
    return { filename, format: 'svg', width, height };
  }

  // 預先並行載入安全圖片以取得真實寬高比，避免圖片被寫死高度擠壓或留白
  const loadedImages = new Map<string, HTMLImageElement | null>();
  const uniqueImageSrcs = Array.from(
    new Set(
      (doc.blocks || [])
        .filter((b) => b?.type === 'image' && typeof b.content === 'string')
        .map((b) => b.content.trim())
        .filter((src) => isSafeMediaUrl(src))
    )
  );
  if (uniqueImageSrcs.length > 0) {
    await Promise.all(
      uniqueImageSrcs.map(async (src) => {
        const img = await loadImageWithTimeout(src);
        loadedImages.set(src, img);
      })
    );
  }

  const layout = computeDocumentImageLayout(doc, ctx, loadedImages);
  const scale = Math.min(2, MAX_CANVAS_HEIGHT_PX / Math.max(1, layout.height));
  canvas.width = Math.round(layout.width * scale);
  canvas.height = Math.round(layout.height * scale);

  ctx.save();
  ctx.scale(scale, scale);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, layout.width, layout.height);
  ctx.textBaseline = 'top';

  const x0 = layout.paddingX;
  const cw = layout.contentWidth;

  for (const cmd of layout.commands) {
    switch (cmd.kind) {
      case 'title': {
        ctx.font = `700 32px ${FONT_SANS}`;
        ctx.fillStyle = '#0f172a';
        cmd.lines.forEach((line, idx) => {
          ctx!.fillText(line, x0, cmd.y + idx * 42);
        });
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x0, cmd.y + cmd.height - 4);
        ctx.lineTo(x0 + cw, cmd.y + cmd.height - 4);
        ctx.stroke();
        break;
      }

      case 'heading': {
        const fontSize = cmd.level === 1 ? 24 : cmd.level === 2 ? 20 : 17;
        const lh = Math.round(fontSize * 1.4);
        ctx.font = `700 ${fontSize}px ${FONT_SANS}`;
        ctx.fillStyle = '#0f172a';
        cmd.lines.forEach((line, idx) => {
          ctx!.fillText(line, x0, cmd.y + idx * lh);
        });
        break;
      }

      case 'paragraph': {
        ctx.font = `400 15px ${FONT_SANS}`;
        ctx.fillStyle = '#1e293b';
        cmd.lines.forEach((line, idx) => {
          ctx!.fillText(line, x0 + cmd.indentX, cmd.y + idx * 25);
        });
        break;
      }

      case 'list': {
        const markerOffset = Math.max(22, cmd.marker.length * 8 + 8);
        ctx.font = `600 15px ${FONT_SANS}`;
        ctx.fillStyle = '#475569';
        ctx.fillText(cmd.marker, x0 + cmd.indentX, cmd.y);
        ctx.font = `400 15px ${FONT_SANS}`;
        ctx.fillStyle = '#1e293b';
        cmd.lines.forEach((line, idx) => {
          ctx!.fillText(line, x0 + cmd.indentX + markerOffset, cmd.y + idx * 24);
        });
        break;
      }

      case 'todo': {
        const bx = x0 + cmd.indentX;
        const by = cmd.y + 3;
        ctx.fillStyle = cmd.checked ? '#10b981' : '#ffffff';
        ctx.strokeStyle = cmd.checked ? '#10b981' : '#94a3b8';
        ctx.lineWidth = 1.5;
        ctx.fillRect(bx, by, 15, 15);
        ctx.strokeRect(bx, by, 15, 15);
        if (cmd.checked) {
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(bx + 3.5, by + 7.5);
          ctx.lineTo(bx + 6.5, by + 11);
          ctx.lineTo(bx + 12, by + 4.5);
          ctx.stroke();
        }
        ctx.font = `400 15px ${FONT_SANS}`;
        ctx.fillStyle = cmd.checked ? '#64748b' : '#1e293b';
        cmd.lines.forEach((line, idx) => {
          const ly = cmd.y + 2 + idx * 24;
          ctx!.fillText(line, bx + 24, ly);
          if (cmd.checked) {
            const w = ctx!.measureText(line).width;
            ctx!.strokeStyle = '#64748b';
            ctx!.lineWidth = 1;
            ctx!.beginPath();
            ctx!.moveTo(bx + 24, ly + 8.5);
            ctx!.lineTo(bx + 24 + w, ly + 8.5);
            ctx!.stroke();
          }
        });
        break;
      }

      case 'toggle': {
        ctx.font = `600 14px ${FONT_SANS}`;
        ctx.fillStyle = '#475569';
        ctx.fillText('▸', x0 + cmd.indentX, cmd.y + 1);
        ctx.font = `600 15px ${FONT_SANS}`;
        ctx.fillStyle = '#0f172a';
        cmd.lines.forEach((line, idx) => {
          ctx!.fillText(line, x0 + cmd.indentX + 18, cmd.y + idx * 24);
        });
        break;
      }

      case 'quote': {
        ctx.fillStyle = '#94a3b8';
        ctx.fillRect(x0, cmd.y, 4, cmd.height);
        ctx.font = `400 15px ${FONT_SANS}`;
        ctx.fillStyle = '#475569';
        cmd.lines.forEach((line, idx) => {
          ctx!.fillText(line, x0 + 18, cmd.y + 6 + idx * 24);
        });
        break;
      }

      case 'callout': {
        ctx.fillStyle = '#eff6ff';
        ctx.strokeStyle = '#bfdbfe';
        ctx.lineWidth = 1;
        ctx.fillRect(x0, cmd.y, cw, cmd.height);
        ctx.strokeRect(x0, cmd.y, cw, cmd.height);
        ctx.fillStyle = '#3b82f6';
        ctx.fillRect(x0, cmd.y, 4, cmd.height);
        ctx.font = `400 16px ${FONT_SANS}`;
        ctx.fillStyle = '#1e3a8a';
        ctx.fillText(cmd.icon, x0 + 14, cmd.y + 11);
        ctx.font = `400 15px ${FONT_SANS}`;
        cmd.lines.forEach((line, idx) => {
          ctx!.fillText(line, x0 + 40, cmd.y + 12 + idx * 24);
        });
        break;
      }

      case 'code': {
        ctx.fillStyle = '#f8fafc';
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1;
        ctx.fillRect(x0, cmd.y, cw, cmd.height);
        ctx.strokeRect(x0, cmd.y, cw, cmd.height);
        let codeTop = cmd.y + 12;
        if (cmd.language) {
          ctx.font = `600 11px ${FONT_SANS}`;
          ctx.fillStyle = '#64748b';
          ctx.fillText(cmd.language.toUpperCase(), x0 + 14, cmd.y + 8);
          ctx.beginPath();
          ctx.moveTo(x0, cmd.y + 28);
          ctx.lineTo(x0 + cw, cmd.y + 28);
          ctx.stroke();
          codeTop = cmd.y + 38;
        }
        ctx.font = `400 13px ${FONT_MONO}`;
        ctx.fillStyle = '#0f172a';
        cmd.lines.forEach((line, idx) => {
          ctx!.fillText(line, x0 + 16, codeTop + idx * 20);
        });
        break;
      }

      case 'math': {
        ctx.fillStyle = '#f8fafc';
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1;
        ctx.fillRect(x0, cmd.y, cw, cmd.height);
        ctx.strokeRect(x0, cmd.y, cw, cmd.height);
        ctx.fillStyle = '#e2e8f0';
        ctx.fillRect(x0 + 12, cmd.y + 11, 34, 20);
        ctx.font = `600 11px ${FONT_SANS}`;
        ctx.fillStyle = '#334155';
        ctx.fillText('TeX', x0 + 19, cmd.y + 15);
        ctx.font = `400 13.5px ${FONT_MONO}`;
        ctx.fillStyle = '#0f172a';
        cmd.lines.forEach((line, idx) => {
          ctx!.fillText(line, x0 + 56, cmd.y + 12 + idx * 22);
        });
        break;
      }

      case 'attachment': {
        ctx.fillStyle = '#f8fafc';
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1;
        ctx.fillRect(x0, cmd.y, cw, cmd.height);
        ctx.strokeRect(x0, cmd.y, cw, cmd.height);
        ctx.font = `600 14px ${FONT_SANS}`;
        ctx.fillStyle = '#0f172a';
        ctx.fillText(`📎 ${cmd.fileName}`, x0 + 16, cmd.y + 15);
        if (cmd.sizeLabel) {
          ctx.font = `400 12px ${FONT_SANS}`;
          ctx.fillStyle = '#64748b';
          const sizeW = ctx.measureText(cmd.sizeLabel).width;
          ctx.fillText(cmd.sizeLabel, x0 + cw - 16 - sizeW, cmd.y + 16);
        }
        break;
      }

      case 'table': {
        const fontSize = cmd.fontSize;
        const lh = Math.round(fontSize * 1.48);
        ctx.fillStyle = '#f1f5f9';
        ctx.fillRect(x0, cmd.y, cw, cmd.headerHeight);
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1;
        ctx.strokeRect(x0, cmd.y, cw, cmd.height);

        let colX = x0;
        ctx.font = `600 ${fontSize}px ${FONT_SANS}`;
        ctx.fillStyle = '#0f172a';
        cmd.colWidths.forEach((colW, colIdx) => {
          if (colIdx > 0) {
            ctx!.beginPath();
            ctx!.moveTo(colX, cmd.y);
            ctx!.lineTo(colX, cmd.y + cmd.height);
            ctx!.stroke();
          }
          ctx!.save();
          ctx!.beginPath();
          ctx!.rect(colX + 1, cmd.y + 1, Math.max(0, colW - 2), Math.max(0, cmd.headerHeight - 2));
          ctx!.clip();
          cmd.headerLines[colIdx].forEach((line, lIdx) => {
            ctx!.fillText(line, colX + cmd.cellPadX, cmd.y + cmd.cellPadY + lIdx * lh);
          });
          ctx!.restore();
          colX += colW;
        });

        let rowY = cmd.y + cmd.headerHeight;
        ctx.font = `400 ${fontSize}px ${FONT_SANS}`;
        ctx.fillStyle = '#1e293b';
        cmd.rows.forEach((row) => {
          ctx!.beginPath();
          ctx!.moveTo(x0, rowY);
          ctx!.lineTo(x0 + cw, rowY);
          ctx!.stroke();
          let cx = x0;
          cmd.colWidths.forEach((colW, colIdx) => {
            ctx!.save();
            ctx!.beginPath();
            ctx!.rect(cx + 1, rowY + 1, Math.max(0, colW - 2), Math.max(0, row.rowHeight - 2));
            ctx!.clip();
            (row.cellLines[colIdx] || []).forEach((line, lIdx) => {
              ctx!.fillText(line, cx + cmd.cellPadX, rowY + cmd.cellPadY + lIdx * lh);
            });
            ctx!.restore();
            cx += colW;
          });
          rowY += row.rowHeight;
        });
        break;
      }

      case 'kanban': {
        if (cmd.title) {
          ctx.font = `700 16px ${FONT_SANS}`;
          ctx.fillStyle = '#0f172a';
          ctx.fillText(cmd.title, x0, cmd.y + 4);
        }
        for (const row of cmd.rows) {
          const ry = cmd.y + row.yOffset;
          for (const col of row.cols) {
            const cx = x0 + col.xOffset;
            ctx.fillStyle = '#f8fafc';
            ctx.strokeStyle = '#e2e8f0';
            ctx.lineWidth = 1;
            ctx.fillRect(cx, ry, col.width, row.rowHeight);
            ctx.strokeRect(cx, ry, col.width, row.rowHeight);

            ctx.fillStyle = col.dotColor;
            ctx.beginPath();
            ctx.arc(cx + 14, ry + 18, 4, 0, Math.PI * 2);
            ctx.fill();

            ctx.save();
            ctx.beginPath();
            ctx.rect(cx + 22, ry + 4, Math.max(20, col.width - 52), 26);
            ctx.clip();
            ctx.font = `600 13px ${FONT_SANS}`;
            ctx.fillStyle = '#1e293b';
            ctx.fillText(col.title, cx + 24, ry + 11);
            ctx.restore();

            ctx.font = `400 11.5px ${FONT_SANS}`;
            ctx.fillStyle = '#64748b';
            const cntStr = String(col.count);
            ctx.fillText(cntStr, cx + col.width - 12 - ctx.measureText(cntStr).width, ry + 12);

            for (const card of col.cards) {
              const ky = ry + card.yOffset;
              const kw = col.width - 20;
              ctx.fillStyle = '#ffffff';
              ctx.strokeStyle = '#e2e8f0';
              ctx.fillRect(cx + 10, ky, kw, card.height);
              ctx.strokeRect(cx + 10, ky, kw, card.height);

              ctx.save();
              ctx.beginPath();
              ctx.rect(cx + 12, ky + 1, Math.max(10, kw - 4), Math.max(10, card.height - 2));
              ctx.clip();

              ctx.font = `600 12.5px ${FONT_SANS}`;
              ctx.fillStyle = card.done ? '#64748b' : '#0f172a';
              card.titleLines.forEach((line, lIdx) => {
                const ly = ky + 7 + lIdx * 18;
                ctx!.fillText(line, cx + 18, ly);
                if (card.done) {
                  const lineW = Math.min(kw - 16, ctx!.measureText(line).width);
                  ctx!.strokeStyle = '#64748b';
                  ctx!.lineWidth = 1;
                  ctx!.beginPath();
                  ctx!.moveTo(cx + 18, ly + 7);
                  ctx!.lineTo(cx + 18 + lineW, ly + 7);
                  ctx!.stroke();
                }
              });
              const descStart = ky + 7 + card.titleLines.length * 18;
              ctx.font = `400 11.5px ${FONT_SANS}`;
              ctx.fillStyle = '#475569';
              card.descLines.forEach((line, lIdx) => {
                ctx!.fillText(line, cx + 18, descStart + lIdx * 16);
              });
              if (card.tag) {
                const tagY = descStart + card.descLines.length * 16;
                ctx.font = `600 10.5px ${FONT_SANS}`;
                ctx.fillStyle = '#2563eb';
                ctx.fillText(`#${card.tag}`, cx + 18, tagY);
              }
              ctx.restore();
            }
          }
        }
        break;
      }

      case 'card': {
        ctx.fillStyle = '#fafafa';
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1;
        ctx.fillRect(x0, cmd.y, cw, cmd.height);
        ctx.strokeRect(x0, cmd.y, cw, cmd.height);
        ctx.font = `600 15px ${FONT_SANS}`;
        ctx.fillStyle = '#0f172a';
        ctx.fillText(cmd.title, x0 + 16, cmd.y + 14);
        ctx.font = `400 13.5px ${FONT_SANS}`;
        ctx.fillStyle = '#475569';
        cmd.excerptLines.forEach((line, idx) => {
          ctx!.fillText(line, x0 + 16, cmd.y + 38 + idx * 20);
        });
        break;
      }

      case 'divider': {
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x0, cmd.y + 10);
        ctx.lineTo(x0 + cw, cmd.y + 10);
        ctx.stroke();
        break;
      }

      case 'image': {
        const loaded = loadedImages.get(cmd.src) || null;
        if (loaded && loaded.naturalWidth > 0 && loaded.naturalHeight > 0) {
          try {
            ctx.drawImage(loaded, x0, cmd.y, cmd.drawWidth, cmd.drawHeight);
          } catch {
            ctx.fillStyle = '#f8fafc';
            ctx.strokeStyle = '#cbd5e1';
            ctx.fillRect(x0, cmd.y, cw, cmd.height);
            ctx.strokeRect(x0, cmd.y, cw, cmd.height);
          }
        } else {
          ctx.fillStyle = '#f8fafc';
          ctx.strokeStyle = '#cbd5e1';
          ctx.lineWidth = 1;
          ctx.fillRect(x0, cmd.y, cw, cmd.height);
          ctx.strokeRect(x0, cmd.y, cw, cmd.height);
          ctx.font = `400 14px ${FONT_SANS}`;
          ctx.fillStyle = '#64748b';
          ctx.fillText(`[圖片] ${cmd.alt}`, x0 + 20, cmd.y + cmd.height / 2 - 8);
        }
        break;
      }
    }
  }

  ctx.restore();

  const pngBlob = await new Promise<Blob | null>((resolve) => {
    try {
      if (typeof canvas!.toBlob === 'function') {
        canvas!.toBlob((blob) => resolve(blob), 'image/png');
      } else {
        resolve(null);
      }
    } catch {
      resolve(null);
    }
  });

  if (pngBlob) {
    const filename = `${safeBase}.png`;
    triggerBlobDownload(pngBlob, filename);
    return { filename, format: 'png', width: layout.width, height: layout.height };
  }

  // 若 Canvas 被跨源污染或 toBlob 不可用，降級為純向量 SVG 確保仍可下載真實圖片檔
  const { svg, width, height } = buildDocumentSvg(doc);
  const filename = `${safeBase}.svg`;
  triggerBlobDownload(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), filename);
  return { filename, format: 'svg', width, height };
}
