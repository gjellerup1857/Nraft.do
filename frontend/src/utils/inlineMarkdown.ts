/**
 * Nraft.do 行內 Markdown 安全解析與雙向序列化核心模組
 * 遵循極簡高效能原則 (Lean & High-Performance)，零外部套件，原生安全防禦 (XSS Protection)
 */
import type { Block, Document } from '../types';
import { evaluateCell } from './tableFormula';
import { formatKanbanBlockToMarkdown } from './kanbanHelper';
import { resolveOrderedListMarkers } from './orderedListNumbering';
import { INLINE_CALENDAR_SVG_HTML } from '../components/Common/LineIcons';

export interface HighlightPaletteOption {
  id: string;
  name: string;
  group: 'clear' | 'pastel' | 'gradient' | 'vivid';
  swatch: string;
  bg: string;
  text: string;
}

/**
 * 15 色全域螢光標示色票系統（對標圖 2：無底色 + 8 柔和色 + 1 漸層 + 5 高飽和強調色）
 */
export const HIGHLIGHT_PALETTE: HighlightPaletteOption[] = [
  { id: 'none', name: '無螢光標示 (清除)', group: 'clear', swatch: 'transparent', bg: 'transparent', text: 'inherit' },
  { id: 'yellow', name: '奶油嫩黃', group: 'pastel', swatch: '#fef08a', bg: '#fef08a', text: 'inherit' },
  { id: 'green', name: '柔嫩淺綠', group: 'pastel', swatch: '#dcfce7', bg: '#dcfce7', text: '#14532d' },
  { id: 'mint', name: '薄荷青綠', group: 'pastel', swatch: '#ccfbf1', bg: '#ccfbf1', text: '#134e4a' },
  { id: 'cyan', name: '冰透淺青', group: 'pastel', swatch: '#cffafe', bg: '#cffafe', text: '#164e63' },
  { id: 'blue', name: '柔和天藍', group: 'pastel', swatch: '#dbeafe', bg: '#dbeafe', text: '#1e3a8a' },
  { id: 'lavender', name: '薰衣草紫', group: 'pastel', swatch: '#ede9fe', bg: '#ede9fe', text: '#4c1d95' },
  { id: 'pink', name: '柔霧粉紫', group: 'pastel', swatch: '#fae8ff', bg: '#fae8ff', text: '#701a75' },
  { id: 'rose', name: '蜜桃淺紅', group: 'pastel', swatch: '#ffe4e6', bg: '#ffe4e6', text: '#881337' },
  {
    id: 'gradient',
    name: '虹彩漸層標示',
    group: 'gradient',
    swatch: 'linear-gradient(135deg, #93c5fd 0%, #f472b6 50%, #fde047 100%)',
    bg: 'linear-gradient(90deg, rgba(165, 180, 252, 0.55) 0%, rgba(244, 114, 182, 0.45) 50%, rgba(253, 224, 71, 0.58) 100%)',
    text: '#1e1b4b',
  },
  { id: 'vivid-blue', name: '深邃寶藍', group: 'vivid', swatch: '#2563eb', bg: '#2563eb', text: '#ffffff' },
  { id: 'vivid-purple', name: '魅力紫紅', group: 'vivid', swatch: '#a21caf', bg: '#a21caf', text: '#ffffff' },
  { id: 'vivid-green', name: '鮮明草綠', group: 'vivid', swatch: '#16a34a', bg: '#16a34a', text: '#ffffff' },
  { id: 'vivid-orange', name: '活力橘黃', group: 'vivid', swatch: '#ea580c', bg: '#ea580c', text: '#ffffff' },
  { id: 'vivid-red', name: '醒目橘紅', group: 'vivid', swatch: '#dc2626', bg: '#dc2626', text: '#ffffff' },
];

const HIGHLIGHT_BY_ID = new Map<string, HighlightPaletteOption>(
  HIGHLIGHT_PALETTE.map((opt) => [opt.id, opt])
);

const HEX_TO_HIGHLIGHT_ID: Record<string, string> = {
  '#fef08a': 'yellow',
  'rgb(254, 240, 138)': 'yellow',
  '#dcfce7': 'green',
  'rgb(220, 252, 231)': 'green',
  '#bbf7d0': 'green',
  'rgb(187, 247, 208)': 'green',
  '#ccfbf1': 'mint',
  'rgb(204, 251, 241)': 'mint',
  '#cffafe': 'cyan',
  'rgb(207, 250, 254)': 'cyan',
  '#a5f3fc': 'cyan',
  '#dbeafe': 'blue',
  'rgb(219, 234, 254)': 'blue',
  '#bfdbfe': 'blue',
  '#ede9fe': 'lavender',
  'rgb(237, 233, 254)': 'lavender',
  '#e9d5ff': 'lavender',
  '#fae8ff': 'pink',
  'rgb(250, 232, 255)': 'pink',
  '#fbcfe8': 'pink',
  '#ffe4e6': 'rose',
  'rgb(255, 228, 230)': 'rose',
  '#fecaca': 'rose',
  '#fed7aa': 'vivid-orange',
  '#2563eb': 'vivid-blue',
  'rgb(37, 99, 235)': 'vivid-blue',
  '#a21caf': 'vivid-purple',
  'rgb(162, 28, 175)': 'vivid-purple',
  '#16a34a': 'vivid-green',
  'rgb(22, 163, 74)': 'vivid-green',
  '#ea580c': 'vivid-orange',
  'rgb(234, 88, 12)': 'vivid-orange',
  '#dc2626': 'vivid-red',
  'rgb(220, 38, 38)': 'vivid-red',
};

export function normalizeCssColorToHex(rawColor?: string | null): string | null {
  if (!rawColor) return null;
  const trimmed = rawColor.trim().toLowerCase();
  if (!trimmed || trimmed === 'transparent' || trimmed === 'inherit' || trimmed === 'initial' || trimmed === 'currentcolor') {
    return null;
  }
  const shortHex = trimmed.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i);
  if (shortHex) {
    return `#${shortHex[1]}${shortHex[1]}${shortHex[2]}${shortHex[2]}${shortHex[3]}${shortHex[3]}`.toLowerCase();
  }
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  const rgbMatch = trimmed.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (rgbMatch) {
    const alpha = rgbMatch[4] !== undefined ? parseFloat(rgbMatch[4]) : 1;
    if (Number.isFinite(alpha) && alpha <= 0) return null;
    const toHex = (n: string) => Math.max(0, Math.min(255, parseInt(n, 10))).toString(16).padStart(2, '0');
    return `#${toHex(rgbMatch[1])}${toHex(rgbMatch[2])}${toHex(rgbMatch[3])}`;
  }
  return null;
}

export function resolveHighlightOption(hlIdOrColor?: string | null): HighlightPaletteOption | undefined {
  if (!hlIdOrColor) return undefined;
  const key = hlIdOrColor.trim().toLowerCase();
  if (HIGHLIGHT_BY_ID.has(key)) return HIGHLIGHT_BY_ID.get(key);
  const mapped = HEX_TO_HIGHLIGHT_ID[key];
  if (mapped) return HIGHLIGHT_BY_ID.get(mapped);
  const normalizedHex = normalizeCssColorToHex(key);
  if (normalizedHex && HEX_TO_HIGHLIGHT_ID[normalizedHex]) {
    return HIGHLIGHT_BY_ID.get(HEX_TO_HIGHLIGHT_ID[normalizedHex]);
  }
  return undefined;
}

export function escapeHtml(str: string): string {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const SAFE_DATA_IMAGE_URL_RE =
  /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|ico|x-icon);base64,[A-Za-z0-9+/=\s]+$/i;
const SAFE_RELATIVE_MEDIA_URL_RE = /^(?:\/(?![/\\])|\.\/|\.\.\/|assets\/)[^\s"'<>\\]*$/;

/**
 * 驗證行內超連結安全協議白名單：
 * 允許 https://、http://、mailto:、# 錨點、以及單斜線站內路徑 /...
 * 嚴格排除 //evil.com（協議相對網址）、/\evil.com、javascript:、vbscript:、data: 與控制字元
 */
export function isSafeInlineUrl(url?: string | null): boolean {
  const trimmed = (url || '').trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return false;
  if (/^https?:\/\/[^\s"'<>]+$/i.test(trimmed)) return true;
  if (/^mailto:[^\s"'<>]+$/i.test(trimmed)) return true;
  if (/^#[^\s"'<>]*$/.test(trimmed)) return true;
  if (/^\/(?![/\\])[^\s"'<>\\]*$/.test(trimmed)) return true;
  return false;
}

/**
 * 驗證圖片/封面/附件媒體安全 URL 白名單：
 * 允許 https://、http://、合法點陣 data:image/...;base64,、單斜線站內路徑 /...、./、../、assets/
 * 嚴格排除 //evil.com、javascript:、vbscript:、data:text/html、data:image/svg+xml 與控制字元
 */
export function isSafeMediaUrl(url?: string | null): boolean {
  const trimmed = (url || '').trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return false;
  if (SAFE_DATA_IMAGE_URL_RE.test(trimmed)) return true;
  if (/^https?:\/\/[^\s"'<>]+$/i.test(trimmed)) return true;
  if (SAFE_RELATIVE_MEDIA_URL_RE.test(trimmed)) return true;
  return false;
}

/**
 * 將純文字中包含的行內 Markdown 語法轉換為安全且語意化的 HTML
 * 支援：
 * 1. 行內代碼: `code`
 * 2. 粗體: **bold** 或 __bold__
 * 3. 斜體: *italic* 或 _italic_
 * 4. 刪除線: ~~strike~~
 * 5. 高亮: ==mark==
 * 6. 超連結: [text](https://...)
 * 7. 雙向連結 / 文件引用 / 日期與成員晶片: @[docTitle](docId)、[[docTitle|docId]]、@{date:id|label}、@{member:id|label}
 * 8. 標籤: #tag
 * 9. 換行: \n
 */
export function renderInlineMarkdown(rawText: string): string {
  if (!rawText) return '';

  // 1. 先清除任何 NUL 控制字元防偽造佔位符，再執行原生 HTML 安全轉義，徹底杜絕 XSS
  let text = escapeHtml(rawText.replace(/\u0000/g, ''));

  // 統一佔位符保護池：所有生成的安全 HTML 晶片/代碼/連結皆移入池中，防止後續格式正則撕裂屬性
  const protectedHtml: string[] = [];
  const protectedPlainEscaped: string[] = [];
  const PLACEHOLDER_TOKEN_RE = /\u0000PH_(\d+)\u0000/g;

  const stashHtml = (html: string, plainEscaped = ''): string => {
    const idx = protectedHtml.length;
    protectedHtml.push(html);
    protectedPlainEscaped.push(plainEscaped);
    return `\u0000PH_${idx}\u0000`;
  };

  // 將任何將寫入 HTML 雙引號屬性內的佔位符展開為已轉義純文字，確保絕不輸出 <tag> 或未轉義引號
  const sanitizeAttrValue = (escapedVal: string): string => {
    if (!escapedVal.includes('\u0000')) return escapedVal;
    return escapedVal.replace(PLACEHOLDER_TOKEN_RE, (_, idxStr: string) => {
      const idx = Number(idxStr);
      return Number.isInteger(idx) && idx >= 0 && idx < protectedPlainEscaped.length
        ? protectedPlainEscaped[idx]
        : '';
    });
  };

  // 2. 保護行內代碼（避免代碼內的 **、*、~~ 或 $$ 被解析或破壞）
  text = text.replace(/`([^`]+)`/g, (_, codeContent) =>
    stashHtml(`<code class="nraft-inline-code">${codeContent}</code>`, `\`${codeContent}\``)
  );

  // 2.1 行內 TeX 數學公式 ($formula$)
  text = text.replace(/(?<!\\)\$([^\$\n]+?)(?<!\\)\$/g, (_, texContent) => {
    const safeTex = sanitizeAttrValue(texContent);
    return stashHtml(
      `<span class="nraft-inline-tex" data-latex="${safeTex}" contenteditable="false"><span class="tex-body">${safeTex}</span></span>`,
      `$${safeTex}$`
    );
  });

  // 3. 雙向連結、文件提及、日期晶片與成員晶片 (Nraft 特色語法)
  text = text.replace(/@\[(.*?)\]\(([a-zA-Z0-9_\-]+)\)/g, (_, docTitle, docId) => {
    const safeDocTitle = sanitizeAttrValue(docTitle);
    return stashHtml(
      `<span class="nraft-mention-chip" contenteditable="false" data-doc-id="${docId}" data-doc-title="${safeDocTitle}">@${safeDocTitle}</span>`,
      `@${safeDocTitle}`
    );
  });
  text = text.replace(/\[\[(.*?)\|([a-zA-Z0-9_\-]+)\]\]/g, (_, docTitle, docId) => {
    const safeDocTitle = sanitizeAttrValue(docTitle);
    return stashHtml(
      `<span class="nraft-mention-chip" contenteditable="false" data-doc-id="${docId}" data-doc-title="${safeDocTitle}">${safeDocTitle}</span>`,
      safeDocTitle
    );
  });
  text = text.replace(/@\{date:([^|}\s]+)(?:\|([^}]+))?\}/g, (_, dateVal, rawLabel) => {
    const safeDateVal = sanitizeAttrValue(dateVal);
    const safeLabel = sanitizeAttrValue(rawLabel || dateVal);
    return stashHtml(
      `<span class="nraft-mention-chip nraft-date-chip" contenteditable="false" data-date="${safeDateVal}" data-date-label="${safeLabel}">${INLINE_CALENDAR_SVG_HTML}${safeLabel}</span>`,
      safeLabel
    );
  });
  text = text.replace(/@\{member:([^|}]+)(?:\|([^}]+))?\}/g, (_, memberId, rawLabel) => {
    const safeMemberId = sanitizeAttrValue(memberId);
    const safeLabel = sanitizeAttrValue(rawLabel || memberId);
    return stashHtml(
      `<span class="nraft-mention-chip nraft-member-chip" contenteditable="false" data-member="${safeMemberId}" data-member-label="${safeLabel}">@${safeLabel}</span>`,
      `@${safeLabel}`
    );
  });

  // 3.1 行內評論標記: @{cmt:cmt-123|被評論文字}（僅保護開關標籤，允許內部粗斜體/刪除線/高亮照常渲染）
  text = text.replace(/@\{cmt:([a-zA-Z0-9_-]+)\|([^}]+)\}/g, (_, commentId, commentBody) =>
    `${stashHtml(`<mark class="nraft-inline-comment" data-comment-id="${commentId}">`)}${commentBody}${stashHtml('</mark>')}`
  );

  // 4. 標籤
  text = text.replace(/(^|\s)#([^\s#@<>"'&]+)(?=\s|$)/g, (_, leading, tag) => {
    const safeTag = sanitizeAttrValue(tag);
    return `${leading}${stashHtml(`<span class="nraft-tag-chip" contenteditable="false" data-tag="${safeTag}">#${safeTag}</span>`, `#${safeTag}`)}`;
  });

  // 5. Markdown 超連結: [title](url)（僅保護開關標籤與 href，保留連結文字內部的行內格式渲染）
  text = text.replace(/(?<!!)\[(.*?)\]\(([^\s\)]+)\)/g, (fullMatch, linkLabel, rawEscapedUrl) => {
    const safeEscapedUrl = sanitizeAttrValue(rawEscapedUrl);
    const candidateUrl = safeEscapedUrl.replace(/&amp;/g, '&');
    if (!isSafeInlineUrl(candidateUrl)) {
      return fullMatch;
    }
    return `${stashHtml(`<a class="nraft-inline-link" href="${safeEscapedUrl}" target="_blank" rel="noopener noreferrer">`)}${linkLabel}${stashHtml('</a>')}`;
  });

  // 6. 粗體: **text** 或 __text__
  text = text.replace(/\*\*([\s\S]+?)\*\*/g, '<strong class="nraft-inline-bold">$1</strong>');
  text = text.replace(/(?<!\w)__([\s\S]+?)__(?!\w)/g, '<strong class="nraft-inline-bold">$1</strong>');

  // 6.5 底線: [u]text[/u]
  let prevUnderlineText = '';
  while (prevUnderlineText !== text && /\[u\]/.test(text)) {
    prevUnderlineText = text;
    text = text.replace(/\[u\]((?:(?!\[u\])[\s\S])+?)\[\/u\]/g, '<u class="nraft-inline-underline">$1</u>');
  }

  // 7. 刪除線: ~~text~~
  text = text.replace(/~~([\s\S]+?)~~/g, '<del class="nraft-inline-del">$1</del>');

  // 8. 高亮標記: 多色 ==[hl:id]text== 與預設黃色 ==text==（由內而外迴圈解析，支援跨行並自動修復舊版殘留巢狀標記）
  let prevHlText = '';
  while (prevHlText !== text && /==\[hl:[a-z-]+\]/.test(text)) {
    prevHlText = text;
    text = text.replace(/==\[hl:([a-z-]+)\]((?:(?!==\[hl:|==)[\s\S])+?)==/g, (_, rawId, content) => {
      const opt = HIGHLIGHT_BY_ID.get(rawId);
      if (!opt || opt.id === 'none' || opt.id === 'yellow') {
        return `<mark class="nraft-inline-mark">${content}</mark>`;
      }
      return `<mark class="nraft-inline-mark nraft-inline-mark--${opt.id}" data-hl="${opt.id}">${content}</mark>`;
    });
  }
  let prevDefaultMarkText = '';
  while (prevDefaultMarkText !== text && /==/.test(text)) {
    prevDefaultMarkText = text;
    text = text.replace(/==((?:(?!==)[\s\S])+?)==/g, (_, content) => {
      const innerHl = content.match(/^\[hl:([a-z-]+)\]([\s\S]+)$/);
      if (innerHl) {
        const opt = HIGHLIGHT_BY_ID.get(innerHl[1]);
        if (opt && opt.id !== 'none' && opt.id !== 'yellow') {
          return `<mark class="nraft-inline-mark nraft-inline-mark--${opt.id}" data-hl="${opt.id}">${innerHl[2]}</mark>`;
        }
        return `<mark class="nraft-inline-mark">${innerHl[2]}</mark>`;
      }
      return `<mark class="nraft-inline-mark">${content}</mark>`;
    });
  }

  // 8.5 行內局部文字顏色: [c:#rrggbb]text[/c]（支援同一區塊內多種不同文字顏色共存）
  let prevColorText = '';
  while (prevColorText !== text && /\[c:#[0-9a-fA-F]{3,6}\]/.test(text)) {
    prevColorText = text;
    text = text.replace(/\[c:(#[0-9a-fA-F]{3,6})\]((?:(?!\[c:#)[\s\S])+?)\[\/c\]/g, (_, rawHex, content) => {
      const safeHex = normalizeCssColorToHex(rawHex) || rawHex.toLowerCase();
      return `<span class="nraft-inline-color" data-color="${safeHex}" style="color: ${safeHex}">${content}</span>`;
    });
  }

  // 9. 斜體: *text* 或 _text_（注意負向預查避免匹配剛替換的 strong 或單獨標點）
  text = text.replace(/(?<!\*)\*(?!\*)([^\*\n]+?)(?<!\*)\*(?!\*)/g, '<em class="nraft-inline-italic">$1</em>');
  text = text.replace(/(?<!\w)_(?!_)([^_\n]+?)(?<!_)_(?!\w)/g, '<em class="nraft-inline-italic">$1</em>');

  // 10. 統一以全域替換還原受保護 HTML（避免殘留第二個佔位符，亦不觸發 $$ / $& 字串特例）
  for (let idx = protectedHtml.length - 1; idx >= 0; idx--) {
    const token = `\u0000PH_${idx}\u0000`;
    if (text.includes(token)) {
      text = text.split(token).join(protectedHtml[idx]);
    }
  }

  // 11. 換行符轉為 <br/>
  text = text.replace(/\n/g, '<br/>');

  return text;
}

/**
 * 將包含行內 Markdown 語法或 HTML 標籤的文字轉為乾淨純文字
 * 用於目錄大綱、卡片摘錄、檔案列表預覽、範本預覽等純文字顯示場景
 */
export function stripInlineMarkdown(rawText?: string): string {
  if (!rawText) return '';
  let text = String(rawText)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

  // 移除行首殘留 Markdown 標題井號 (# ~ ###### + 空白)，不誤傷 #tag 與章節編號 (如 "1. 文件資訊")
  text = text.replace(/^\s*#{1,6}\s+/gm, '');

  // 圖片語法 ![alt](url) -> alt 或「圖片」
  text = text.replace(/!\[([^\]]*)\]\([^\s\)]+\)/g, (_, alt) => (alt || '').trim() || '圖片');

  // 雙向連結、文件提及、日期/成員晶片與評論標記
  text = text.replace(/@\{cmt:[a-zA-Z0-9_-]+\|([^}]+)\}/g, '$1');
  text = text.replace(/@\{date:([^|}\s]+)(?:\|([^}]+))?\}/g, (_, dateVal, label) => label || dateVal);
  text = text.replace(/@\{member:([^|}]+)(?:\|([^}]+))?\}/g, (_, memberId, label) => `@${label || memberId}`);
  text = text.replace(/\[\[(.*?)\|([a-zA-Z0-9_\-]+)\]\]/g, '$1');
  text = text.replace(/@\[(.*?)\]\(([a-zA-Z0-9_\-]+)\)/g, '@$1');

  // Markdown 超連結 [label](url) -> label
  text = text.replace(/\[([^\]]*?)\]\([^\s\)]+\)/g, '$1');

  // 行內代碼 / 粗體 / 底線 / 刪除線 / 高亮 / 文字色 / 斜體
  text = text.replace(/`([^`]+)`/g, '$1');
  text = text.replace(/\*\*([\s\S]+?)\*\*/g, '$1');
  text = text.replace(/(?<!\w)__([\s\S]+?)__(?!\w)/g, '$1');
  text = text.replace(/\[u\]([\s\S]*?)\[\/u\]/g, '$1');
  text = text.replace(/~~([\s\S]+?)~~/g, '$1');
  text = text.replace(/==(?:\[hl:[a-z-]+\])?([\s\S]+?)==/g, '$1');
  text = text.replace(/\[c:#[0-9a-fA-F]{3,6}\]([\s\S]*?)\[\/c\]/g, '$1');
  text = text.replace(/(?<!\*)\*(?!\*|\s)([^\*\n]+?)(?<!\s|\*)\*(?!\*)/g, '$1');
  text = text.replace(/(?<!\*)\*([^\*\n]+?)\*(?!\*)/g, '$1');
  text = text.replace(/(?<![a-zA-Z0-9_])_(?!_)([^_\n]+?)(?<!_)_(?![a-zA-Z0-9_])/g, '$1');

  return text.replace(/\s+/g, ' ').trim();
}

/**
 * 偵測單行純文字是否包含明顯的行內 Markdown 語法（避免誤觸普通乘法算式 2 * 3）
 */
export function hasInlineMarkdownSyntax(rawText: string): boolean {
  if (!rawText) return false;
  return (
    /\*\*[\s\S]+?\*\*/.test(rawText) ||
    /(?:^|[^\w])__[^\n_]+?__(?:[^\w]|$)/.test(rawText) ||
    /\[u\][\s\S]+?\[\/u\]/.test(rawText) ||
    /~~[\s\S]+?~~/.test(rawText) ||
    /==[^\n=]+?==/.test(rawText) ||
    /\[c:#[0-9a-fA-F]{3,6}\][\s\S]+?\[\/c\]/.test(rawText) ||
    /`[^\n`]+?`/.test(rawText) ||
    /!?\[[^\n\]]*?\]\((?:https?:\/\/|mailto:|#|\/)[^\s)]+\)/.test(rawText) ||
    /@\[[^\n\]]*?\]\([a-zA-Z0-9_\-]+\)/.test(rawText) ||
    /\[\[[^\n|\]]+?\|[a-zA-Z0-9_\-]+\]\]/.test(rawText) ||
    /(?<![*\w])\*(?!\s|\*)([^\*\n]+?)(?<!\s)\*(?!\*)/.test(rawText)
  );
}

/**
 * 執行富文本瀏覽器命令並主動通知宿主 contentEditable 同步回 Markdown 狀態
 */
export function execRichCommandAndSync(command: string, value?: string): void {
  try {
    document.execCommand(command, false, value);
    const sel = window.getSelection();
    const anchorEl =
      sel?.anchorNode?.nodeType === Node.ELEMENT_NODE
        ? (sel.anchorNode as HTMLElement)
        : sel?.anchorNode?.parentElement;
    const editableHost = anchorEl?.closest('[contenteditable="true"]') as HTMLElement | null;
    if (editableHost) {
      editableHost.dispatchEvent(new Event('input', { bubbles: true }));
    }
  } catch {
    // ignore in non-DOM environments
  }
}

export type ToggleableInlineFormat = 'bold' | 'italic' | 'underline' | 'strike';

export interface InlineFormatState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  code: boolean;
  link: boolean;
  tex: boolean;
  mention: boolean;
  comment: boolean;
  commentIds: string[];
  highlightId: string | null;
  textColor: string | null;
}

function getElementHighlightId(el: HTMLElement): string | null {
  if (el.classList?.contains('nraft-inline-comment')) return null;
  const dataHl = el.getAttribute('data-hl');
  if (dataHl && HIGHLIGHT_BY_ID.has(dataHl) && dataHl !== 'none') {
    return dataHl;
  }
  const matchedClass = Array.from(el.classList).find((cls) => cls.startsWith('nraft-inline-mark--'));
  if (matchedClass) {
    const id = matchedClass.slice('nraft-inline-mark--'.length);
    if (HIGHLIGHT_BY_ID.has(id) && id !== 'none') return id;
  }
  if (el.tagName.toUpperCase() === 'MARK' || el.classList.contains('nraft-inline-mark')) {
    return 'yellow';
  }
  const bg = (el.style.backgroundColor || el.style.background || '').trim().toLowerCase();
  if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'inherit') {
    if (bg.includes('linear-gradient')) return 'gradient';
    if (HEX_TO_HIGHLIGHT_ID[bg]) return HEX_TO_HIGHLIGHT_ID[bg];
    const normHex = normalizeCssColorToHex(bg);
    if (normHex && HEX_TO_HIGHLIGHT_ID[normHex]) return HEX_TO_HIGHLIGHT_ID[normHex];
    return 'yellow';
  }
  return null;
}

function getElementTextColorHex(el: HTMLElement): string | null {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return null;
  if (
    el.classList.contains('nraft-inline-mark') ||
    el.classList.contains('nraft-mention-chip') ||
    el.classList.contains('nraft-tag-chip') ||
    el.classList.contains('nraft-inline-code') ||
    el.classList.contains('nraft-inline-link') ||
    el.classList.contains('nraft-inline-comment') ||
    el.classList.contains('nraft-inline-tex') ||
    el.tagName.toUpperCase() === 'MARK' ||
    el.tagName.toUpperCase() === 'A' ||
    el.tagName.toUpperCase() === 'CODE'
  ) {
    return null;
  }
  if (el.classList.contains('nraft-inline-color')) {
    return normalizeCssColorToHex(el.getAttribute('data-color') || el.style.color);
  }
  if (el.tagName.toUpperCase() === 'FONT') {
    return normalizeCssColorToHex(el.getAttribute('color') || el.style.color);
  }
  if (el.style?.color) {
    return normalizeCssColorToHex(el.style.color);
  }
  return null;
}

function getSelectionAnchorElement(range?: Range | null): HTMLElement | null {
  const node = range?.commonAncestorContainer || window.getSelection()?.anchorNode;
  if (!node) return null;
  return node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
}

function getRangeTextOffsetsInHost(host: HTMLElement, range: Range): { start: number; end: number } | null {
  if (!host.contains(range.startContainer) || !host.contains(range.endContainer)) return null;
  try {
    const startPrefix = document.createRange();
    startPrefix.selectNodeContents(host);
    startPrefix.setEnd(range.startContainer, range.startOffset);

    const endPrefix = document.createRange();
    endPrefix.selectNodeContents(host);
    endPrefix.setEnd(range.endContainer, range.endOffset);

    const start = (startPrefix.cloneContents().textContent || '').length;
    const end = (endPrefix.cloneContents().textContent || '').length;
    return end >= start ? { start, end } : null;
  } catch {
    return null;
  }
}

function restoreRangeByTextOffsetsInHost(host: HTMLElement, start: number, end: number): Range | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  const sel = window.getSelection();
  if (!sel) return null;

  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  let startNode: Node | null = null;
  let startOffset = 0;
  let endNode: Node | null = null;
  let endOffset = 0;
  let lastTextNode: Text | null = null;
  let accumulated = 0;

  let cur = walker.nextNode() as Text | null;
  while (cur) {
    lastTextNode = cur;
    const len = (cur.nodeValue || '').length;
    const nextAcc = accumulated + len;
    if (!startNode && start <= nextAcc) {
      startNode = cur;
      startOffset = Math.max(0, start - accumulated);
    }
    if (!endNode && end <= nextAcc) {
      endNode = cur;
      endOffset = Math.max(0, end - accumulated);
      break;
    }
    accumulated = nextAcc;
    cur = walker.nextNode() as Text | null;
  }

  if (!startNode && lastTextNode) {
    startNode = lastTextNode;
    startOffset = (lastTextNode.nodeValue || '').length;
  }
  if (!endNode && lastTextNode) {
    endNode = lastTextNode;
    endOffset = (lastTextNode.nodeValue || '').length;
  }
  if (!startNode || !endNode) return null;

  try {
    const r = document.createRange();
    r.setStart(startNode, startOffset);
    r.setEnd(endNode, endOffset);
    sel.removeAllRanges();
    sel.addRange(r);
    return r;
  } catch {
    return null;
  }
}

function isElementBold(el: HTMLElement): boolean {
  const tag = el.tagName?.toUpperCase();
  if (tag === 'STRONG' || tag === 'B' || el.classList?.contains('nraft-inline-bold')) return true;
  const fw = (el.style?.fontWeight || '').trim().toLowerCase();
  return fw === 'bold' || fw === 'bolder' || (Number.isFinite(Number(fw)) && Number(fw) >= 600);
}

function isElementItalic(el: HTMLElement): boolean {
  const tag = el.tagName?.toUpperCase();
  if (tag === 'EM' || tag === 'I' || el.classList?.contains('nraft-inline-italic')) return true;
  return (el.style?.fontStyle || '').trim().toLowerCase() === 'italic';
}

function isElementUnderline(el: HTMLElement): boolean {
  const tag = el.tagName?.toUpperCase();
  if (tag === 'U' || el.classList?.contains('nraft-inline-underline')) return true;
  if (tag === 'A' || el.classList?.contains('nraft-inline-link') || el.classList?.contains('nraft-inline-comment')) {
    return false;
  }
  const td = `${el.style?.textDecoration || ''} ${el.style?.textDecorationLine || ''}`.toLowerCase();
  return td.includes('underline');
}

function isElementStrike(el: HTMLElement): boolean {
  const tag = el.tagName?.toUpperCase();
  if (tag === 'DEL' || tag === 'S' || tag === 'STRIKE' || el.classList?.contains('nraft-inline-del')) return true;
  const td = `${el.style?.textDecoration || ''} ${el.style?.textDecorationLine || ''}`.toLowerCase();
  return td.includes('line-through');
}

function doesRangeMeaningfullyOverlapElement(range: Range, el: Element): boolean {
  try {
    if (!range.intersectsNode(el)) return false;
    const nodeRange = document.createRange();
    nodeRange.selectNode(el);
    // 排除僅貼合左邊界或右邊界（0 字元交集）的情形
    if (range.compareBoundaryPoints(Range.END_TO_START, nodeRange) >= 0) return false;
    if (range.compareBoundaryPoints(Range.START_TO_END, nodeRange) <= 0) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * 偵測目前選區所套用的格式與螢光標示色彩，驅動浮動工具列 Active 視覺狀態與二次點擊移除判斷
 */
export function getActiveInlineFormats(range?: Range | null): InlineFormatState {
  const state: InlineFormatState = {
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    code: false,
    link: false,
    tex: false,
    mention: false,
    comment: false,
    commentIds: [],
    highlightId: null,
    textColor: null,
  };
  if (typeof document === 'undefined') return state;

  const sel = typeof window !== 'undefined' ? window.getSelection() : null;
  const activeRange = range || (sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null);

  const anchorEl = getSelectionAnchorElement(activeRange);
  const editableHost = anchorEl?.closest?.('[contenteditable="true"]') as HTMLElement | null;

  // 若為真實 contenteditable 內的非摺疊選區，對選區涵蓋之所有文字與行內原子節點做精準集合判定
  if (activeRange && !activeRange.collapsed && editableHost && editableHost.contains(activeRange.commonAncestorContainer)) {
    const texEls = Array.from(editableHost.querySelectorAll('.nraft-inline-tex'));
    if (texEls.some((el) => doesRangeMeaningfullyOverlapElement(activeRange, el))) {
      state.tex = true;
    }
    const mentionEls = Array.from(editableHost.querySelectorAll('.nraft-mention-chip'));
    if (mentionEls.some((el) => doesRangeMeaningfullyOverlapElement(activeRange, el))) {
      state.mention = true;
    }

    interface NodeFormatSnapshot {
      bold: boolean;
      italic: boolean;
      underline: boolean;
      strike: boolean;
      code: boolean;
      link: boolean;
      commentId: string | null;
      hlId: string | null;
      colorHex: string | null;
    }

    const snapshots: NodeFormatSnapshot[] = [];
    const commentIdSet = new Set<string>();
    const walker = document.createTreeWalker(editableHost, NodeFilter.SHOW_TEXT);
    let tn = walker.nextNode() as Text | null;
    while (tn) {
      const parentEl = tn.parentElement;
      if (parentEl && !parentEl.closest('.nraft-inline-tex, .nraft-mention-chip, .nraft-tag-chip')) {
        let overlaps = false;
        try {
          overlaps = activeRange.intersectsNode(tn);
        } catch {
          overlaps = false;
        }
        if (overlaps) {
          const textVal = tn.nodeValue || '';
          const sIdx = tn === activeRange.startContainer ? activeRange.startOffset : 0;
          const eIdx = tn === activeRange.endContainer ? activeRange.endOffset : textVal.length;
          if (eIdx > sIdx && textVal.slice(sIdx, eIdx).trim().length > 0) {
            const snap: NodeFormatSnapshot = {
              bold: false,
              italic: false,
              underline: false,
              strike: false,
              code: false,
              link: false,
              commentId: null,
              hlId: null,
              colorHex: null,
            };
            let cur: HTMLElement | null = parentEl;
            while (cur && cur !== editableHost) {
              const tag = cur.tagName?.toUpperCase();
              if (isElementBold(cur)) snap.bold = true;
              if (isElementItalic(cur)) snap.italic = true;
              if (isElementUnderline(cur)) snap.underline = true;
              if (isElementStrike(cur)) snap.strike = true;
              if (tag === 'CODE' || cur.classList?.contains('nraft-inline-code')) snap.code = true;
              if (tag === 'A' || cur.classList?.contains('nraft-inline-link')) snap.link = true;
              if (cur.classList?.contains('nraft-inline-comment')) {
                const cid = cur.getAttribute('data-comment-id') || '';
                snap.commentId = cid || 'comment';
                if (cid) commentIdSet.add(cid);
              }
              if (!snap.hlId) {
                const hl = getElementHighlightId(cur);
                if (hl) snap.hlId = hl;
              }
              if (!snap.colorHex) {
                const tc = getElementTextColorHex(cur);
                if (tc) snap.colorHex = tc;
              }
              cur = cur.parentElement;
            }
            snapshots.push(snap);
          }
        }
      }
      tn = walker.nextNode() as Text | null;
    }

    if (snapshots.length > 0) {
      const nonCodeSnaps = snapshots.filter((s) => !s.code);
      const styleTargetSnaps = nonCodeSnaps.length > 0 ? nonCodeSnaps : snapshots;

      state.bold = styleTargetSnaps.every((s) => s.bold);
      state.italic = styleTargetSnaps.every((s) => s.italic);
      state.underline = styleTargetSnaps.every((s) => s.underline);
      state.strike = styleTargetSnaps.every((s) => s.strike);
      state.code = snapshots.every((s) => s.code);
      state.link = snapshots.every((s) => s.link);
      state.comment = snapshots.some((s) => Boolean(s.commentId));
      state.commentIds = Array.from(commentIdSet);

      const firstHl = styleTargetSnaps[0].hlId;
      if (firstHl && styleTargetSnaps.every((s) => s.hlId === firstHl)) {
        state.highlightId = firstHl;
      }
      const firstColor = styleTargetSnaps[0].colorHex;
      if (firstColor && styleTargetSnaps.every((s) => s.colorHex === firstColor)) {
        state.textColor = firstColor;
      }
      return state;
    }
  }

  try {
    state.bold = Boolean(document.queryCommandState?.('bold'));
    state.italic = Boolean(document.queryCommandState?.('italic'));
    state.underline = Boolean(document.queryCommandState?.('underline'));
    state.strike = Boolean(document.queryCommandState?.('strikeThrough'));
  } catch {
    // queryCommandState may throw in detached ranges
  }

  let cursor = anchorEl;
  while (cursor && !cursor.getAttribute?.('contenteditable')) {
    const tag = cursor.tagName?.toUpperCase();
    if (isElementBold(cursor)) state.bold = true;
    if (isElementItalic(cursor)) state.italic = true;
    if (isElementUnderline(cursor)) state.underline = true;
    if (isElementStrike(cursor)) state.strike = true;
    if (tag === 'CODE' || cursor.classList?.contains('nraft-inline-code')) state.code = true;
    if (tag === 'A' || cursor.classList?.contains('nraft-inline-link')) state.link = true;
    if (cursor.classList?.contains('nraft-inline-tex')) state.tex = true;
    if (cursor.classList?.contains('nraft-mention-chip')) state.mention = true;
    if (cursor.classList?.contains('nraft-inline-comment')) {
      state.comment = true;
      const cid = cursor.getAttribute('data-comment-id');
      if (cid && !state.commentIds.includes(cid)) state.commentIds.push(cid);
    }
    if (!state.highlightId) {
      const hl = getElementHighlightId(cursor);
      if (hl) state.highlightId = hl;
    }
    if (!state.textColor) {
      const tc = getElementTextColorHex(cursor);
      if (tc) state.textColor = tc;
    }
    cursor = cursor.parentElement;
  }
  return state;
}

function isHighlightWrapper(el: Element): boolean {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
  const htmlEl = el as HTMLElement;
  if (htmlEl.classList?.contains('nraft-inline-comment')) return false;
  if (htmlEl.tagName?.toUpperCase() === 'MARK' || htmlEl.classList?.contains('nraft-inline-mark')) return true;
  const bg = (htmlEl.style?.backgroundColor || '').trim().toLowerCase();
  return Boolean(bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'inherit');
}

function createMarkNode(hlId: string): HTMLElement {
  const mark = document.createElement('mark');
  if (hlId === 'yellow') {
    mark.className = 'nraft-inline-mark';
  } else {
    mark.className = `nraft-inline-mark nraft-inline-mark--${hlId}`;
    mark.setAttribute('data-hl', hlId);
  }
  return mark;
}

function unwrapElementInPlace(el: HTMLElement): void {
  const parent = el.parentNode;
  if (!parent) return;
  while (el.firstChild) {
    parent.insertBefore(el.firstChild, el);
  }
  parent.removeChild(el);
}

function stripHighlightWrappersFromFragment(fragment: DocumentFragment): void {
  const marks = Array.from(fragment.querySelectorAll('mark.nraft-inline-mark, mark:not(.nraft-inline-comment), span[style*="background"]'));
  for (const el of marks) {
    if (el && el.nodeType === Node.ELEMENT_NODE && isHighlightWrapper(el)) {
      const htmlEl = el as HTMLElement;
      if (htmlEl.tagName?.toUpperCase() === 'SPAN' && htmlEl.attributes.length > 1) {
        htmlEl.style.backgroundColor = '';
        htmlEl.style.background = '';
        htmlEl.style.color = '';
        if (!htmlEl.getAttribute('style')?.trim()) htmlEl.removeAttribute('style');
        if (!htmlEl.attributes.length) unwrapElementInPlace(htmlEl);
      } else {
        unwrapElementInPlace(htmlEl);
      }
    }
  }
}

/**
 * 對目前文字反白選區套用或清除多色螢光標示（支援 15 色色票、部分段落切分與無損持久化同步）
 */
export function applyHighlightToSelection(hlId: string, savedRange?: Range | null): void {
  const opt = HIGHLIGHT_BY_ID.get(hlId) || HIGHLIGHT_BY_ID.get('yellow')!;
  const sel = typeof window !== 'undefined' ? window.getSelection() : null;
  const targetRange =
    savedRange && !savedRange.collapsed
      ? savedRange
      : sel && sel.rangeCount > 0 && !sel.getRangeAt(0).collapsed
        ? sel.getRangeAt(0)
        : null;

  const anchorEl = getSelectionAnchorElement(targetRange);
  const editableHost = anchorEl?.closest?.('[contenteditable="true"]') as HTMLElement | null;

  // 若測試環境以 document.execCommand spy 驗證（或選區尚未掛進真實 contenteditable DOM）
  if (!targetRange || !editableHost || !(targetRange.toString() || '').trim()) {
    execRichCommandAndSync('hiliteColor', opt.id === 'none' ? 'transparent' : opt.swatch);
    return;
  }

  try {
    const savedOffsets = getRangeTextOffsetsInHost(editableHost, targetRange);
    // 檢查選區是否落在某個已有的 highlight wrapper 內部，若是且需部分更新/清除，先把該 wrapper 切成前/中/後三段
    let outerMark: HTMLElement | null = null;
    let walker: HTMLElement | null = anchorEl;
    while (walker && walker !== editableHost) {
      if (isHighlightWrapper(walker)) {
        outerMark = walker;
        break;
      }
      walker = walker.parentElement;
    }

    let selectedTargetNode: Node | null = null;

    if (outerMark && outerMark.contains(targetRange.startContainer) && outerMark.contains(targetRange.endContainer)) {
      const existingHl = getElementHighlightId(outerMark) || 'yellow';
      const afterRange = document.createRange();
      afterRange.selectNodeContents(outerMark);
      afterRange.setStart(targetRange.endContainer, targetRange.endOffset);
      const afterFrag = afterRange.extractContents();

      const midRange = document.createRange();
      midRange.selectNodeContents(outerMark);
      midRange.setStart(targetRange.startContainer, targetRange.startOffset);
      const midFrag = midRange.extractContents();

      const beforeRange = document.createRange();
      beforeRange.selectNodeContents(outerMark);
      const beforeFrag = beforeRange.extractContents();

      stripHighlightWrappersFromFragment(midFrag);
      const parent = outerMark.parentNode!;
      const refNode = outerMark;

      if ((beforeFrag.textContent || '').length > 0) {
        const beforeMark = createMarkNode(existingHl);
        beforeMark.appendChild(beforeFrag);
        parent.insertBefore(beforeMark, refNode);
      }

      if (opt.id !== 'none') {
        const nextMark = createMarkNode(opt.id);
        nextMark.appendChild(midFrag);
        parent.insertBefore(nextMark, refNode);
        selectedTargetNode = nextMark;
      } else {
        const firstInserted = midFrag.firstChild;
        const lastInserted = midFrag.lastChild;
        parent.insertBefore(midFrag, refNode);
        if (firstInserted && lastInserted && sel) {
          const restored = document.createRange();
          restored.setStartBefore(firstInserted);
          restored.setEndAfter(lastInserted);
          sel.removeAllRanges();
          sel.addRange(restored);
        }
      }

      if ((afterFrag.textContent || '').length > 0) {
        const afterMark = createMarkNode(existingHl);
        afterMark.appendChild(afterFrag);
        parent.insertBefore(afterMark, refNode);
      }

      parent.removeChild(outerMark);
    } else {
      const extracted = targetRange.extractContents();
      stripHighlightWrappersFromFragment(extracted);
      if (opt.id === 'none') {
        const first = extracted.firstChild;
        const last = extracted.lastChild;
        targetRange.insertNode(extracted);
        if (first && last && sel) {
          const nextRange = document.createRange();
          nextRange.setStartBefore(first);
          nextRange.setEndAfter(last);
          sel.removeAllRanges();
          sel.addRange(nextRange);
        }
      } else {
        const mark = createMarkNode(opt.id);
        mark.appendChild(extracted);
        targetRange.insertNode(mark);
        selectedTargetNode = mark;
      }
    }

    // 扁平化任何跨邊界產生的巢狀 <mark>，杜絕 ==[hl:...]==== 語法外露
    splitNestedWrappersInHost(
      editableHost,
      'mark.nraft-inline-mark',
      (el) => isHighlightWrapper(el),
      (outer) => createMarkNode(getElementHighlightId(outer) || 'yellow')
    );

    // 清理空 mark 節點並合併相鄰同色 mark
    editableHost.querySelectorAll('mark.nraft-inline-mark').forEach((m) => {
      if ((m.textContent || '') === '') m.remove();
    });
    mergeAdjacentSameWrappers(editableHost, 'mark.nraft-inline-mark', (el) => getElementHighlightId(el));

    editableHost.normalize();
    if (savedOffsets) {
      restoreRangeByTextOffsetsInHost(editableHost, savedOffsets.start, savedOffsets.end);
    } else if (selectedTargetNode && editableHost.contains(selectedTargetNode) && sel) {
      const nextRange = document.createRange();
      nextRange.selectNodeContents(selectedTargetNode);
      sel.removeAllRanges();
      sel.addRange(nextRange);
    }
    editableHost.dispatchEvent(new Event('input', { bubbles: true }));
  } catch {
    execRichCommandAndSync('hiliteColor', opt.id === 'none' ? 'transparent' : opt.swatch);
  }
}

function splitNestedWrappersInHost(
  host: HTMLElement,
  selector: string,
  isWrapper: (el: HTMLElement) => boolean,
  cloneOuterEmpty: (outer: HTMLElement) => HTMLElement
): void {
  let guard = 0;
  while (guard++ < 32) {
    const nested = Array.from(host.querySelectorAll(selector)).find((node) => {
      const parent = node.parentElement?.closest(selector) as HTMLElement | null;
      return Boolean(parent && host.contains(parent) && isWrapper(parent));
    }) as HTMLElement | undefined;
    if (!nested) break;

    const outer = nested.parentElement!.closest(selector) as HTMLElement;
    const parent = outer.parentNode;
    if (!parent) break;

    const beforeRange = document.createRange();
    beforeRange.selectNodeContents(outer);
    beforeRange.setEndBefore(nested);

    const afterRange = document.createRange();
    afterRange.selectNodeContents(outer);
    afterRange.setStartAfter(nested);

    const afterFrag = afterRange.extractContents();
    nested.remove();
    const beforeFrag = beforeRange.extractContents();

    if ((beforeFrag.textContent || '').length > 0) {
      const bWrap = cloneOuterEmpty(outer);
      bWrap.appendChild(beforeFrag);
      parent.insertBefore(bWrap, outer);
    }
    parent.insertBefore(nested, outer);
    if ((afterFrag.textContent || '').length > 0) {
      const aWrap = cloneOuterEmpty(outer);
      aWrap.appendChild(afterFrag);
      parent.insertBefore(aWrap, outer);
    }
    parent.removeChild(outer);
  }
}

function mergeAdjacentSameWrappers(
  host: HTMLElement,
  selector: string,
  getKey: (el: HTMLElement) => string | null
): void {
  const wrappers = Array.from(host.querySelectorAll(selector)) as HTMLElement[];
  for (const el of wrappers) {
    if (!el.isConnected) continue;
    const key = getKey(el);
    if (!key) continue;
    let next = el.nextSibling;
    while (next && next.nodeType === Node.ELEMENT_NODE) {
      const nextEl = next as HTMLElement;
      if (nextEl.matches?.(selector) && getKey(nextEl) === key) {
        while (nextEl.firstChild) {
          el.appendChild(nextEl.firstChild);
        }
        const toRemove = nextEl;
        next = nextEl.nextSibling;
        toRemove.remove();
      } else {
        break;
      }
    }
  }
}

function createTextColorNode(hex: string): HTMLElement {
  const span = document.createElement('span');
  span.className = 'nraft-inline-color';
  span.setAttribute('data-color', hex);
  span.style.color = hex;
  return span;
}

function isTextColorWrapper(el: Element): boolean {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
  return getElementTextColorHex(el as HTMLElement) !== null;
}

function stripTextColorWrappersFromFragment(fragment: DocumentFragment): void {
  const coloredNodes = Array.from(
    fragment.querySelectorAll('span.nraft-inline-color, font[color], span[style*="color"]')
  );
  for (const node of coloredNodes) {
    if (node.nodeType === Node.ELEMENT_NODE && isTextColorWrapper(node)) {
      const htmlEl = node as HTMLElement;
      if (
        htmlEl.tagName.toUpperCase() === 'SPAN' &&
        !htmlEl.classList.contains('nraft-inline-color') &&
        (htmlEl.style.backgroundColor || htmlEl.classList.length > 0)
      ) {
        htmlEl.style.color = '';
        if (!htmlEl.getAttribute('style')?.trim()) htmlEl.removeAttribute('style');
        if (!htmlEl.attributes.length) unwrapElementInPlace(htmlEl);
      } else {
        unwrapElementInPlace(htmlEl);
      }
    }
  }
}

/**
 * 對目前文字反白選區套用或清除局部文字顏色（僅改變選中文字，同一內容區塊支援多種不同文字顏色共存）
 */
export function applyTextColorToSelection(
  rawColor: string,
  savedRange?: Range | null,
  options?: { keepDefaultExplicit?: boolean }
): boolean {
  const normalizedHex = normalizeCssColorToHex(rawColor);
  const isClearToDefault =
    !rawColor ||
    rawColor === 'default' ||
    (!options?.keepDefaultExplicit && normalizedHex === '#18181b');
  const hex = normalizedHex || '#18181b';

  const sel = typeof window !== 'undefined' ? window.getSelection() : null;
  const targetRange =
    savedRange && !savedRange.collapsed
      ? savedRange
      : sel && sel.rangeCount > 0 && !sel.getRangeAt(0).collapsed
        ? sel.getRangeAt(0)
        : null;

  const anchorEl = getSelectionAnchorElement(targetRange);
  const editableHost = anchorEl?.closest?.('[contenteditable="true"]') as HTMLElement | null;

  if (!targetRange || !editableHost || !(targetRange.toString() || '').trim()) {
    return false;
  }

  try {
    editableHost.focus({ preventScroll: true });
    const savedOffsets = getRangeTextOffsetsInHost(editableHost, targetRange);
    let outerColorEl: HTMLElement | null = null;
    let walker: HTMLElement | null = anchorEl;
    while (walker && walker !== editableHost) {
      if (isTextColorWrapper(walker)) {
        outerColorEl = walker;
        break;
      }
      walker = walker.parentElement;
    }

    let selectedTargetNode: Node | null = null;

    if (
      outerColorEl &&
      outerColorEl.contains(targetRange.startContainer) &&
      outerColorEl.contains(targetRange.endContainer)
    ) {
      const existingHex = getElementTextColorHex(outerColorEl) || '#18181b';
      const afterRange = document.createRange();
      afterRange.selectNodeContents(outerColorEl);
      afterRange.setStart(targetRange.endContainer, targetRange.endOffset);
      const afterFrag = afterRange.extractContents();

      const midRange = document.createRange();
      midRange.selectNodeContents(outerColorEl);
      midRange.setStart(targetRange.startContainer, targetRange.startOffset);
      const midFrag = midRange.extractContents();

      const beforeRange = document.createRange();
      beforeRange.selectNodeContents(outerColorEl);
      const beforeFrag = beforeRange.extractContents();

      stripTextColorWrappersFromFragment(midFrag);
      const parent = outerColorEl.parentNode!;
      const refNode = outerColorEl;

      if ((beforeFrag.textContent || '').length > 0) {
        const beforeSpan = createTextColorNode(existingHex);
        beforeSpan.appendChild(beforeFrag);
        parent.insertBefore(beforeSpan, refNode);
      }

      if (!isClearToDefault) {
        const nextSpan = createTextColorNode(hex);
        nextSpan.appendChild(midFrag);
        parent.insertBefore(nextSpan, refNode);
        selectedTargetNode = nextSpan;
      } else {
        const firstInserted = midFrag.firstChild;
        const lastInserted = midFrag.lastChild;
        parent.insertBefore(midFrag, refNode);
        if (firstInserted && lastInserted && sel) {
          const restored = document.createRange();
          restored.setStartBefore(firstInserted);
          restored.setEndAfter(lastInserted);
          sel.removeAllRanges();
          sel.addRange(restored);
        }
      }

      if ((afterFrag.textContent || '').length > 0) {
        const afterSpan = createTextColorNode(existingHex);
        afterSpan.appendChild(afterFrag);
        parent.insertBefore(afterSpan, refNode);
      }

      parent.removeChild(outerColorEl);
    } else {
      const extracted = targetRange.extractContents();
      stripTextColorWrappersFromFragment(extracted);
      if (isClearToDefault) {
        const first = extracted.firstChild;
        const last = extracted.lastChild;
        targetRange.insertNode(extracted);
        if (first && last && sel) {
          const nextRange = document.createRange();
          nextRange.setStartBefore(first);
          nextRange.setEndAfter(last);
          sel.removeAllRanges();
          sel.addRange(nextRange);
        }
      } else {
        const colorSpan = createTextColorNode(hex);
        colorSpan.appendChild(extracted);
        targetRange.insertNode(colorSpan);
        selectedTargetNode = colorSpan;
      }
    }

    splitNestedWrappersInHost(
      editableHost,
      'span.nraft-inline-color, font[color]',
      (el) => isTextColorWrapper(el),
      (outer) => createTextColorNode(getElementTextColorHex(outer) || '#18181b')
    );

    editableHost.querySelectorAll('span.nraft-inline-color, font[color]').forEach((s) => {
      if ((s.textContent || '') === '') s.remove();
    });
    mergeAdjacentSameWrappers(editableHost, 'span.nraft-inline-color', (el) => getElementTextColorHex(el));

    editableHost.normalize();
    if (savedOffsets) {
      restoreRangeByTextOffsetsInHost(editableHost, savedOffsets.start, savedOffsets.end);
    } else if (selectedTargetNode && editableHost.contains(selectedTargetNode) && sel) {
      const nextRange = document.createRange();
      nextRange.selectNodeContents(selectedTargetNode);
      sel.removeAllRanges();
      sel.addRange(nextRange);
    }
    editableHost.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  } catch {
    return false;
  }
}

/**
 * 對目前文字反白選區原地套用行內評論標記（支援跨 <strong>/<em>/<mark> 標籤精準抽換，避免失焦後 execCommand 錯位或重複）
 */
export function applyInlineCommentToSelection(
  commentId: string,
  commentText: string,
  savedRange?: Range | null
): void {
  const sel = typeof window !== 'undefined' ? window.getSelection() : null;
  const targetRange =
    savedRange && !savedRange.collapsed
      ? savedRange
      : sel && sel.rangeCount > 0 && !sel.getRangeAt(0).collapsed
        ? sel.getRangeAt(0)
        : null;

  const anchorEl = getSelectionAnchorElement(targetRange);
  const editableHost = anchorEl?.closest?.('[contenteditable="true"]') as HTMLElement | null;

  if (!targetRange || !editableHost || !(targetRange.toString() || '').trim()) {
    const selectedText = targetRange?.toString() || sel?.toString() || '評論標記';
    const safeId = escapeHtml(commentId);
    const safeTitle = escapeHtml(commentText);
    const safeText = escapeHtml(selectedText);
    execRichCommandAndSync(
      'insertHTML',
      `<mark class="nraft-inline-comment" data-comment-id="${safeId}" title="${safeTitle}">${safeText}</mark>`
    );
    return;
  }

  try {
    editableHost.focus({ preventScroll: true });
    const extracted = targetRange.extractContents();
    const quotedText = (extracted.textContent || targetRange.toString() || '').trim() || '評論標記';

    const mark = document.createElement('mark');
    mark.className = 'nraft-inline-comment';
    mark.setAttribute('data-comment-id', commentId);
    mark.setAttribute('title', commentText);
    mark.textContent = quotedText;

    targetRange.insertNode(mark);

    // 清理可能被 extractContents 割裂留下的空 <strong>/<em>/<mark> 殘餘節點
    editableHost.querySelectorAll('strong, b, em, i, del, s, mark').forEach((el) => {
      if ((el.textContent || '') === '') el.remove();
    });

    if (sel) {
      const nextRange = document.createRange();
      nextRange.setStartAfter(mark);
      nextRange.collapse(true);
      sel.removeAllRanges();
      sel.addRange(nextRange);
    }
    editableHost.normalize();
    editableHost.dispatchEvent(new Event('input', { bubbles: true }));
  } catch {
    const selectedText = targetRange.toString() || '評論標記';
    execRichCommandAndSync(
      'insertHTML',
      `<mark class="nraft-inline-comment" data-comment-id="${escapeHtml(commentId)}" title="${escapeHtml(commentText)}">${escapeHtml(selectedText)}</mark>`
    );
  }
}

interface FormatWrapperSpec {
  command: string;
  selector: string;
  isMatch: (el: HTMLElement) => boolean;
  createNode: () => HTMLElement;
  cleanStyleProp?: (el: HTMLElement) => void;
}

const FORMAT_WRAPPER_SPECS: Record<ToggleableInlineFormat, FormatWrapperSpec> = {
  bold: {
    command: 'bold',
    selector: 'strong, b, .nraft-inline-bold, span[style*="font-weight"]',
    isMatch: isElementBold,
    createNode: () => {
      const el = document.createElement('strong');
      el.className = 'nraft-inline-bold';
      return el;
    },
    cleanStyleProp: (el) => {
      el.style.fontWeight = '';
    },
  },
  italic: {
    command: 'italic',
    selector: 'em, i, .nraft-inline-italic, span[style*="font-style"]',
    isMatch: isElementItalic,
    createNode: () => {
      const el = document.createElement('em');
      el.className = 'nraft-inline-italic';
      return el;
    },
    cleanStyleProp: (el) => {
      el.style.fontStyle = '';
    },
  },
  underline: {
    command: 'underline',
    selector: 'u, .nraft-inline-underline, span[style*="underline"]',
    isMatch: isElementUnderline,
    createNode: () => {
      const el = document.createElement('u');
      el.className = 'nraft-inline-underline';
      return el;
    },
    cleanStyleProp: (el) => {
      el.style.textDecoration = '';
      el.style.textDecorationLine = '';
    },
  },
  strike: {
    command: 'strikeThrough',
    selector: 'del, s, strike, .nraft-inline-del, span[style*="line-through"]',
    isMatch: isElementStrike,
    createNode: () => {
      const el = document.createElement('del');
      el.className = 'nraft-inline-del';
      return el;
    },
    cleanStyleProp: (el) => {
      el.style.textDecoration = '';
      el.style.textDecorationLine = '';
    },
  },
};

function stripSpecWrappersFromFragment(fragment: DocumentFragment, spec: FormatWrapperSpec): void {
  const nodes = Array.from(fragment.querySelectorAll(spec.selector));
  for (const node of nodes) {
    if (node.nodeType === Node.ELEMENT_NODE && spec.isMatch(node as HTMLElement)) {
      const htmlEl = node as HTMLElement;
      const tag = htmlEl.tagName.toUpperCase();
      if (tag === 'SPAN' && !htmlEl.className.startsWith('nraft-inline-') && spec.cleanStyleProp) {
        spec.cleanStyleProp(htmlEl);
        if (!htmlEl.getAttribute('style')?.trim()) htmlEl.removeAttribute('style');
        if (!htmlEl.attributes.length) unwrapElementInPlace(htmlEl);
      } else {
        unwrapElementInPlace(htmlEl);
      }
    }
  }
}

function resolveEditableTargetRange(savedRange?: Range | null): {
  sel: Selection | null;
  targetRange: Range | null;
  editableHost: HTMLElement | null;
} {
  const sel = typeof window !== 'undefined' ? window.getSelection() : null;
  const targetRange =
    savedRange && !savedRange.collapsed
      ? savedRange
      : sel && sel.rangeCount > 0 && !sel.getRangeAt(0).collapsed
        ? sel.getRangeAt(0)
        : null;
  const anchorEl = getSelectionAnchorElement(targetRange);
  const editableHost = anchorEl?.closest?.('[contenteditable="true"]') as HTMLElement | null;
  return { sel, targetRange, editableHost };
}

/**
 * 通用雙向切換行內文字格式（粗體 / 斜體 / 底線 / 刪除線）：
 * 若選區已套用該格式，再次點擊即精準移除（支援整段與局部切分且不傷及其他疊加格式）；否則套用該格式。
 */
export function toggleInlineFormatSelection(
  format: ToggleableInlineFormat,
  savedRange?: Range | null
): boolean {
  const spec = FORMAT_WRAPPER_SPECS[format];
  const { targetRange, editableHost } = resolveEditableTargetRange(savedRange);

  if (!targetRange || !editableHost || !(targetRange.toString() || '').trim()) {
    execRichCommandAndSync(spec.command);
    return false;
  }

  try {
    editableHost.focus({ preventScroll: true });
    const savedOffsets = getRangeTextOffsetsInHost(editableHost, targetRange);
    const isCurrentlyActive = getActiveInlineFormats(targetRange)[format];

    // 尋找包住整個選區的最外層同類格式祖先（以利精準三段切分）
    let outerWrapper: HTMLElement | null = null;
    let walker: HTMLElement | null = getSelectionAnchorElement(targetRange);
    while (walker && walker !== editableHost) {
      if (
        spec.isMatch(walker) &&
        walker.contains(targetRange.startContainer) &&
        walker.contains(targetRange.endContainer)
      ) {
        outerWrapper = walker;
      }
      walker = walker.parentElement;
    }

    if (isCurrentlyActive) {
      if (outerWrapper) {
        const afterRange = document.createRange();
        afterRange.selectNodeContents(outerWrapper);
        afterRange.setStart(targetRange.endContainer, targetRange.endOffset);
        const afterFrag = afterRange.extractContents();

        const midRange = document.createRange();
        midRange.selectNodeContents(outerWrapper);
        midRange.setStart(targetRange.startContainer, targetRange.startOffset);
        const midFrag = midRange.extractContents();

        const beforeRange = document.createRange();
        beforeRange.selectNodeContents(outerWrapper);
        const beforeFrag = beforeRange.extractContents();

        stripSpecWrappersFromFragment(midFrag, spec);
        const parent = outerWrapper.parentNode!;

        if ((beforeFrag.textContent || '').length > 0) {
          const bNode = spec.createNode();
          bNode.appendChild(beforeFrag);
          parent.insertBefore(bNode, outerWrapper);
        }
        parent.insertBefore(midFrag, outerWrapper);
        if ((afterFrag.textContent || '').length > 0) {
          const aNode = spec.createNode();
          aNode.appendChild(afterFrag);
          parent.insertBefore(aNode, outerWrapper);
        }
        parent.removeChild(outerWrapper);
      } else {
        const extracted = targetRange.extractContents();
        stripSpecWrappersFromFragment(extracted, spec);
        targetRange.insertNode(extracted);
      }
    } else {
      const extracted = targetRange.extractContents();
      stripSpecWrappersFromFragment(extracted, spec);
      const wrapper = spec.createNode();
      wrapper.appendChild(extracted);
      targetRange.insertNode(wrapper);
    }

    splitNestedWrappersInHost(editableHost, spec.selector, spec.isMatch, () => spec.createNode());
    editableHost
      .querySelectorAll('strong, b, em, i, u, del, s, strike, mark.nraft-inline-mark, span.nraft-inline-color, a.nraft-inline-link')
      .forEach((n) => {
        if ((n.textContent || '') === '') n.remove();
      });
    mergeAdjacentSameWrappers(editableHost, spec.selector, (el) => (spec.isMatch(el) ? format : null));

    editableHost.normalize();
    if (savedOffsets) {
      restoreRangeByTextOffsetsInHost(editableHost, savedOffsets.start, savedOffsets.end);
    }
    editableHost.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  } catch {
    execRichCommandAndSync(spec.command);
    return false;
  }
}

/**
 * 切換選取文字的行內程式碼 (`<code>`) 樣式（已套用時再次點擊即精準移除，支援局部與整段切換）
 */
export function toggleInlineCodeSelection(savedRange?: Range | null): void {
  const { sel, targetRange, editableHost } = resolveEditableTargetRange(savedRange);

  if (!targetRange || !editableHost || !(targetRange.toString() || '').trim()) {
    execRichCommandAndSync('insertHTML', `<code>${escapeHtml(sel?.toString() || '')}</code>`);
    return;
  }

  editableHost.focus({ preventScroll: true });
  const savedOffsets = getRangeTextOffsetsInHost(editableHost, targetRange);
  const isCodeActive = getActiveInlineFormats(targetRange).code;

  let outerCode: HTMLElement | null = null;
  let walker: HTMLElement | null = getSelectionAnchorElement(targetRange);
  while (walker && walker !== editableHost) {
    if (
      (walker.tagName.toUpperCase() === 'CODE' || walker.classList.contains('nraft-inline-code')) &&
      walker.contains(targetRange.startContainer) &&
      walker.contains(targetRange.endContainer)
    ) {
      outerCode = walker;
      break;
    }
    walker = walker.parentElement;
  }

  if (isCodeActive) {
    if (outerCode) {
      const afterRange = document.createRange();
      afterRange.selectNodeContents(outerCode);
      afterRange.setStart(targetRange.endContainer, targetRange.endOffset);
      const afterFrag = afterRange.extractContents();

      const midRange = document.createRange();
      midRange.selectNodeContents(outerCode);
      midRange.setStart(targetRange.startContainer, targetRange.startOffset);
      const midFrag = midRange.extractContents();

      const beforeRange = document.createRange();
      beforeRange.selectNodeContents(outerCode);
      const beforeFrag = beforeRange.extractContents();

      midFrag.querySelectorAll('code, .nraft-inline-code').forEach((el) => unwrapElementInPlace(el as HTMLElement));
      const parent = outerCode.parentNode!;
      if ((beforeFrag.textContent || '').length > 0) {
        const bCode = document.createElement('code');
        bCode.className = 'nraft-inline-code';
        bCode.textContent = beforeFrag.textContent || '';
        parent.insertBefore(bCode, outerCode);
      }
      parent.insertBefore(midFrag, outerCode);
      if ((afterFrag.textContent || '').length > 0) {
        const aCode = document.createElement('code');
        aCode.className = 'nraft-inline-code';
        aCode.textContent = afterFrag.textContent || '';
        parent.insertBefore(aCode, outerCode);
      }
      parent.removeChild(outerCode);
    } else {
      const extracted = targetRange.extractContents();
      extracted.querySelectorAll('code, .nraft-inline-code').forEach((el) => unwrapElementInPlace(el as HTMLElement));
      targetRange.insertNode(extracted);
    }
  } else {
    const selectedText = targetRange.toString();
    const codeEl = document.createElement('code');
    codeEl.className = 'nraft-inline-code';
    codeEl.textContent = selectedText;
    targetRange.deleteContents();
    targetRange.insertNode(codeEl);
  }

  editableHost.querySelectorAll('code, .nraft-inline-code').forEach((c) => {
    if ((c.textContent || '') === '') c.remove();
  });
  editableHost.normalize();
  if (savedOffsets) {
    restoreRangeByTextOffsetsInHost(editableHost, savedOffsets.start, savedOffsets.end);
  }
  editableHost.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * 對選區套用超連結，或於選區已含超連結時移除超連結
 */
export function removeInlineLinkSelection(savedRange?: Range | null): boolean {
  const { targetRange, editableHost } = resolveEditableTargetRange(savedRange);
  if (!targetRange || !editableHost || !(targetRange.toString() || '').trim()) {
    execRichCommandAndSync('unlink');
    return false;
  }

  editableHost.focus({ preventScroll: true });
  const savedOffsets = getRangeTextOffsetsInHost(editableHost, targetRange);
  let outerLink: HTMLAnchorElement | null = null;
  let walker: HTMLElement | null = getSelectionAnchorElement(targetRange);
  while (walker && walker !== editableHost) {
    if (
      (walker.tagName.toUpperCase() === 'A' || walker.classList.contains('nraft-inline-link')) &&
      walker.contains(targetRange.startContainer) &&
      walker.contains(targetRange.endContainer)
    ) {
      outerLink = walker as HTMLAnchorElement;
      break;
    }
    walker = walker.parentElement;
  }

  if (outerLink) {
    const rawHref = (outerLink.getAttribute('href') || '').trim();
    const safeHref = isSafeInlineUrl(rawHref) ? rawHref : '';
    const afterRange = document.createRange();
    afterRange.selectNodeContents(outerLink);
    afterRange.setStart(targetRange.endContainer, targetRange.endOffset);
    const afterFrag = afterRange.extractContents();

    const midRange = document.createRange();
    midRange.selectNodeContents(outerLink);
    midRange.setStart(targetRange.startContainer, targetRange.startOffset);
    const midFrag = midRange.extractContents();

    const beforeRange = document.createRange();
    beforeRange.selectNodeContents(outerLink);
    const beforeFrag = beforeRange.extractContents();

    midFrag.querySelectorAll('a, .nraft-inline-link').forEach((el) => unwrapElementInPlace(el as HTMLElement));
    const parent = outerLink.parentNode!;
    const makeAnchor = (hrefVal: string) => {
      const a = document.createElement('a');
      a.className = 'nraft-inline-link';
      a.setAttribute('href', hrefVal);
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
      return a;
    };
    if ((beforeFrag.textContent || '').length > 0) {
      if (safeHref) {
        const bLink = makeAnchor(safeHref);
        bLink.appendChild(beforeFrag);
        parent.insertBefore(bLink, outerLink);
      } else {
        parent.insertBefore(beforeFrag, outerLink);
      }
    }
    parent.insertBefore(midFrag, outerLink);
    if ((afterFrag.textContent || '').length > 0) {
      if (safeHref) {
        const aLink = makeAnchor(safeHref);
        aLink.appendChild(afterFrag);
        parent.insertBefore(aLink, outerLink);
      } else {
        parent.insertBefore(afterFrag, outerLink);
      }
    }
    parent.removeChild(outerLink);
  } else {
    const extracted = targetRange.extractContents();
    extracted.querySelectorAll('a, .nraft-inline-link').forEach((el) => unwrapElementInPlace(el as HTMLElement));
    targetRange.insertNode(extracted);
  }

  editableHost.querySelectorAll('a, .nraft-inline-link').forEach((a) => {
    if ((a.textContent || '') === '') a.remove();
  });
  editableHost.normalize();
  if (savedOffsets) {
    restoreRangeByTextOffsetsInHost(editableHost, savedOffsets.start, savedOffsets.end);
  }
  editableHost.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

export function applyInlineLinkSelection(url: string, savedRange?: Range | null): boolean {
  const cleanUrl = (url || '').trim();
  if (!isSafeInlineUrl(cleanUrl)) {
    return false;
  }
  const { targetRange, editableHost } = resolveEditableTargetRange(savedRange);
  if (!targetRange || !editableHost || !(targetRange.toString() || '').trim()) {
    execRichCommandAndSync('createLink', cleanUrl);
    return false;
  }

  editableHost.focus({ preventScroll: true });
  const savedOffsets = getRangeTextOffsetsInHost(editableHost, targetRange);
  const extracted = targetRange.extractContents();
  extracted.querySelectorAll('a, .nraft-inline-link').forEach((el) => unwrapElementInPlace(el as HTMLElement));
  const anchor = document.createElement('a');
  anchor.className = 'nraft-inline-link';
  anchor.setAttribute('href', cleanUrl);
  anchor.setAttribute('target', '_blank');
  anchor.setAttribute('rel', 'noopener noreferrer');
  anchor.appendChild(extracted);
  targetRange.insertNode(anchor);

  editableHost.querySelectorAll('a, .nraft-inline-link').forEach((a) => {
    if ((a.textContent || '') === '') a.remove();
  });
  editableHost.normalize();
  if (savedOffsets) {
    restoreRangeByTextOffsetsInHost(editableHost, savedOffsets.start, savedOffsets.end);
  }
  editableHost.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

/**
 * 移除選區內已套用的行內評論標記，並回傳被移除的 commentId 陣列供外層同步清理 meta.comments
 */
export function removeInlineCommentSelection(savedRange?: Range | null): string[] {
  const { targetRange, editableHost } = resolveEditableTargetRange(savedRange);
  if (!targetRange || !editableHost) return [];

  editableHost.focus({ preventScroll: true });
  const savedOffsets = getRangeTextOffsetsInHost(editableHost, targetRange);
  const removedIds = new Set<string>();

  const comments = Array.from(editableHost.querySelectorAll('mark.nraft-inline-comment'));
  for (const el of comments) {
    if (doesRangeMeaningfullyOverlapElement(targetRange, el) || el.contains(targetRange.commonAncestorContainer)) {
      const cid = el.getAttribute('data-comment-id');
      if (cid) removedIds.add(cid);
      unwrapElementInPlace(el as HTMLElement);
    }
  }

  editableHost.normalize();
  if (savedOffsets) {
    restoreRangeByTextOffsetsInHost(editableHost, savedOffsets.start, savedOffsets.end);
  }
  editableHost.dispatchEvent(new Event('input', { bubbles: true }));
  return Array.from(removedIds);
}

/**
 * 移除選區內已套用的行內 TeX 公式元件，還原為純文字
 */
export function unwrapInlineTexSelection(savedRange?: Range | null): boolean {
  const { sel, targetRange, editableHost } = resolveEditableTargetRange(savedRange);
  if (!targetRange || !editableHost) return false;

  editableHost.focus({ preventScroll: true });
  const texNodes = Array.from(editableHost.querySelectorAll('.nraft-inline-tex')).filter(
    (el) => doesRangeMeaningfullyOverlapElement(targetRange, el) || el.contains(targetRange.commonAncestorContainer)
  );
  if (texNodes.length === 0) return false;

  let lastReplacedText: Text | null = null;
  for (const node of texNodes) {
    const rawLatex = node.getAttribute('data-latex') || node.textContent || '';
    const tn = document.createTextNode(rawLatex);
    node.replaceWith(tn);
    lastReplacedText = tn;
  }
  if (lastReplacedText && sel) {
    const r = document.createRange();
    r.selectNodeContents(lastReplacedText);
    sel.removeAllRanges();
    sel.addRange(r);
  }
  editableHost.normalize();
  editableHost.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

/**
 * 移除選區內已套用的 @ 提及晶片元件，還原為一般文字
 */
export function unwrapInlineMentionSelection(savedRange?: Range | null): boolean {
  const { sel, targetRange, editableHost } = resolveEditableTargetRange(savedRange);
  if (!targetRange || !editableHost) return false;

  editableHost.focus({ preventScroll: true });
  const mentionNodes = Array.from(editableHost.querySelectorAll('.nraft-mention-chip')).filter(
    (el) => doesRangeMeaningfullyOverlapElement(targetRange, el) || el.contains(targetRange.commonAncestorContainer)
  );
  if (mentionNodes.length === 0) return false;

  let lastReplacedText: Text | null = null;
  for (const node of mentionNodes) {
    const label =
      node.getAttribute('data-doc-title') ||
      node.getAttribute('data-date') ||
      node.getAttribute('data-member') ||
      (node.textContent || '').replace(/^@\s*/, '').trim();
    const tn = document.createTextNode(label);
    node.replaceWith(tn);
    lastReplacedText = tn;
  }
  if (lastReplacedText && sel) {
    const r = document.createRange();
    r.selectNodeContents(lastReplacedText);
    sel.removeAllRanges();
    sel.addRange(r);
  }
  editableHost.normalize();
  editableHost.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

/**
 * 清除目前選區之行內文字樣式（粗體/斜體/底線/刪除線/高亮/代碼/連結）
 */
export function clearInlineFormattingSelection(savedRange?: Range | null): void {
  const sel = typeof window !== 'undefined' ? window.getSelection() : null;
  const targetRange =
    savedRange && !savedRange.collapsed
      ? savedRange
      : sel && sel.rangeCount > 0 && !sel.getRangeAt(0).collapsed
        ? sel.getRangeAt(0)
        : null;

  const anchorEl = getSelectionAnchorElement(targetRange);
  const editableHost = anchorEl?.closest?.('[contenteditable="true"]') as HTMLElement | null;

  if (!targetRange || !editableHost) {
    execRichCommandAndSync('removeFormat');
    return;
  }

  applyHighlightToSelection('none', targetRange);
  const afterHlRange =
    sel && sel.rangeCount > 0 && !sel.getRangeAt(0).collapsed ? sel.getRangeAt(0) : targetRange;
  applyTextColorToSelection('default', afterHlRange);
  const plain = window.getSelection()?.toString() || afterHlRange.toString();
  if (plain) {
    const latestRange =
      sel && sel.rangeCount > 0 && !sel.getRangeAt(0).collapsed ? sel.getRangeAt(0) : afterHlRange;
    latestRange.deleteContents();
    const tn = document.createTextNode(plain);
    latestRange.insertNode(tn);
    if (sel) {
      const r = document.createRange();
      r.selectNodeContents(tn);
      sel.removeAllRanges();
      sel.addRange(r);
    }
  }
  editableHost.normalize();
  editableHost.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * 將富文本 DOM 節點雙向序列化回純淨的 Markdown 字串
 */
export function serializeDomToMarkdown(root: HTMLElement): string {
  if (!root) return '';

  const serializeNode = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      return (node.textContent || '').replace(/\u00a0/g, ' ');
    }

    if (node.nodeType !== Node.ELEMENT_NODE) {
      return '';
    }

    const el = node as HTMLElement;
    const tagName = el.tagName.toUpperCase();

    // 提及晶片（文件、日期、成員雙向序列化）
    if (el.classList.contains('nraft-mention-chip')) {
      const docId = el.getAttribute('data-doc-id') || '';
      if (docId) {
        const docTitle =
          el.getAttribute('data-doc-title') ||
          (el.textContent || '').replace(/^[@\s]*/, '').trim();
        return `@[${docTitle}](${docId})`;
      }
      const dateVal = el.getAttribute('data-date') || '';
      if (dateVal) {
        const dateLabel =
          el.getAttribute('data-date-label') ||
          (el.textContent || '').trim() ||
          dateVal;
        return `@{date:${dateVal}|${dateLabel}}`;
      }
      const memberVal = el.getAttribute('data-member') || '';
      if (memberVal) {
        const memberLabel =
          el.getAttribute('data-member-label') ||
          (el.textContent || '').replace(/^[@\s]*/, '').trim() ||
          memberVal;
        return `@{member:${memberVal}|${memberLabel}}`;
      }
      return el.textContent || '';
    }

    // 標籤晶片
    if (el.classList.contains('nraft-tag-chip')) {
      const tag = el.getAttribute('data-tag') || (el.textContent || '').replace(/^#/, '').trim();
      return `#${tag}`;
    }

    // 換行
    if (tagName === 'BR') {
      return '\n';
    }

    // 行內代碼
    if (tagName === 'CODE' || el.classList.contains('nraft-inline-code')) {
      return `\`${el.textContent || ''}\``;
    }

    // 行內 TeX 公式
    if (el.classList.contains('nraft-inline-tex')) {
      const latex = el.getAttribute('data-latex') || el.textContent || '';
      return `$${latex}$`;
    }

    // 行內評論：保留 data-comment-id 供持久化還原底線標記
    if (el.classList.contains('nraft-inline-comment')) {
      const cid = el.getAttribute('data-comment-id') || '';
      const commentInner = el.textContent || '';
      return /^[a-zA-Z0-9_-]+$/.test(cid) ? `@{cmt:${cid}|${commentInner}}` : commentInner;
    }

    // 遞迴序列化子節點，保留巢狀格式（如 **_[連結](url)_**）；若子內容為空則略過空格式外殼
    let inner = '';
    el.childNodes.forEach((child) => {
      inner += serializeNode(child);
    });
    if (!inner) {
      return '';
    }

    if (isElementBold(el)) {
      inner = `**${inner}**`;
    }
    if (isElementItalic(el)) {
      inner = `*${inner}*`;
    }
    if (isElementUnderline(el)) {
      inner = `[u]${inner}[/u]`;
    }
    if (isElementStrike(el)) {
      inner = `~~${inner}~~`;
    }

    const detectedHl = getElementHighlightId(el);
    if (detectedHl) {
      return detectedHl === 'yellow' ? `==${inner}==` : `==[hl:${detectedHl}]${inner}==`;
    }

    const detectedColor = getElementTextColorHex(el);
    if (detectedColor && inner) {
      return `[c:${detectedColor}]${inner}[/c]`;
    }

    if (tagName === 'A' || el.classList.contains('nraft-inline-link')) {
      const href = (el.getAttribute('href') || '').trim();
      return href && isSafeInlineUrl(href) ? `[${inner}](${href})` : inner;
    }

    return inner;
  };

  let out = '';
  root.childNodes.forEach((child) => {
    out += serializeNode(child);
  });
  return out;
}

/**
 * 清理從編輯器 DOM 或區塊內容萃取出的空白與不可見字元（消除貼到外部應用時多餘空格與連續空行）
 */
export function cleanCopiedPlainText(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/\r\n|\r/g, '\n')
    .replace(/\u200B/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function normalizeInlineLinks(raw: string): string {
  return (raw || '')
    .replace(/@\{cmt:[a-zA-Z0-9_-]+\|([^}]+)\}/g, '$1')
    .replace(/@\{date:([^|}\s]+)(?:\|([^}]+))?\}/g, (_, dateVal, label) => label || dateVal)
    .replace(/@\{member:([^|}]+)(?:\|([^}]+))?\}/g, (_, memberId, label) => `@${label || memberId}`)
    .replace(/\[u\]([\s\S]*?)\[\/u\]/g, '$1')
    .replace(/==\[hl:[a-z-]+\]([\s\S]+?)==/g, '==$1==')
    .replace(/\[c:#[0-9a-fA-F]{3,6}\]([\s\S]*?)\[\/c\]/g, '$1')
    .replace(/@\[(.*?)\]\(([a-zA-Z0-9_\-]+)\)/g, '[$1](#doc=$2)')
    .replace(/\[\[(.*?)\|([a-zA-Z0-9_\-]+)\]\]/g, '[$1](#doc=$2)');
}

function isSafeMarkdownMediaUrl(url: string): boolean {
  return isSafeMediaUrl(url);
}

function cleanTableCellText(raw: string): string {
  return cleanCopiedPlainText(normalizeInlineLinks(raw))
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

/**
 * 將表格區塊轉為標準 Markdown 表格（支援公式求值、tableRows/tableData 相容、空表頭兜底與欄數對齊）
 */
export function formatTableBlockToMarkdown(block: Block): string {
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

  const maxRowCols = rawRows.reduce((max, row) => Math.max(max, Array.isArray(row) ? row.length : 0), 0);
  const colCount = Math.max(rawHeaders.length, maxRowCols);
  if (colCount === 0) {
    return cleanCopiedPlainText(block.content || '');
  }

  const headers = Array.from({ length: colCount }, (_, idx) => {
    const val = cleanTableCellText(rawHeaders[idx] ?? '');
    return val || `欄 ${idx + 1}`;
  });

  const resolvedRows = rawRows.map((row, rowIdx) =>
    Array.from({ length: colCount }, (_, colIdx) => {
      const rawCell = (Array.isArray(row) ? row[colIdx] : '') ?? '';
      const evaluated =
        typeof rawCell === 'string' && rawCell.startsWith('=')
          ? evaluateCell(rawCell, rawRows, new Set([`${rowIdx},${colIdx}`]))
          : String(rawCell);
      return cleanTableCellText(evaluated);
    })
  );

  const headLine = `| ${headers.join(' | ')} |`;
  const sepLine = `| ${headers.map(() => '---').join(' | ')} |`;
  const bodyLines = resolvedRows.map((cells) => `| ${cells.join(' | ')} |`);
  return [headLine, sepLine, ...bodyLines].join('\n');
}

function isTightGroupedBlock(block: Block): boolean {
  return block.type === 'list' || block.type === 'todo' || block.type === 'quote';
}

/**
 * 將多個 Block 轉換為標準 Markdown / 可重貼文本格式：
 * - 過濾純空白段落，不再因空區塊產生大量連續空行
 * - 相鄰同類條列（有序/無序清單、待辦、引用）之間以單換行相連
 * - 完整序列化表格為 GFM Markdown 表格
 */
export function formatBlocksForClipboard(
  blocksToCopy: Block[],
  options?: { linkCards?: boolean }
): string {
  if (!blocksToCopy || blocksToCopy.length === 0) return '';

  const formatted: Array<{ text: string; block: Block }> = [];
  const orderedMarkers = resolveOrderedListMarkers(blocksToCopy);

  for (let idx = 0; idx < blocksToCopy.length; idx++) {
    const b = blocksToCopy[idx];
    if (!b) continue;
    const orderedSeq = orderedMarkers.get(idx)?.localIndex ?? 0;

    const indentPrefix = '  '.repeat(Math.max(0, b.meta?.indent || 0));
    const cleanedContent = cleanCopiedPlainText(normalizeInlineLinks(b.content || ''));
    let line = '';

    switch (b.type) {
      case 'heading': {
        if (!cleanedContent) break;
        const level = Math.min(3, Math.max(1, Number(b.meta?.level || 1)));
        line = `${'#'.repeat(level)} ${cleanedContent.replace(/\n+/g, ' ')}`;
        break;
      }
      case 'todo': {
        line = `${indentPrefix}- [${b.meta?.checked ? 'x' : ' '}] ${cleanedContent}`;
        break;
      }
      case 'list': {
        const marker = b.meta?.ordered ? `${orderedSeq || 1}.` : '-';
        line = `${indentPrefix}${marker} ${cleanedContent}`;
        break;
      }
      case 'quote': {
        if (!cleanedContent) break;
        line = cleanedContent
          .split('\n')
          .map((l) => `> ${l}`)
          .join('\n');
        break;
      }
      case 'callout': {
        if (!cleanedContent) break;
        const body = cleanedContent
          .split('\n')
          .map((l, idx) => (idx === 0 ? `> 💡 ${l}` : `> ${l}`))
          .join('\n');
        line = body;
        break;
      }
      case 'toggle': {
        if (!cleanedContent) break;
        line = `${indentPrefix}${cleanedContent}`;
        break;
      }
      case 'code': {
        const codeText = (b.content || '').replace(/\r\n|\r/g, '\n').replace(/\u200B/g, '');
        line = `\`\`\`${b.meta?.language || ''}\n${codeText}\n\`\`\``;
        break;
      }
      case 'divider': {
        line = '---';
        break;
      }
      case 'page_break': {
        line = '---';
        break;
      }
      case 'image': {
        if (cleanedContent && isSafeMarkdownMediaUrl(cleanedContent)) {
          line = `![${b.meta?.alt || '圖片'}](${cleanedContent})`;
        }
        break;
      }
      case 'attachment': {
        const fileName = cleanCopiedPlainText(String(b.meta?.fileName || ''));
        if (fileName && fileName !== '文件附件.pdf') {
          line = `📎 ${fileName}`;
        }
        break;
      }
      case 'math': {
        const formula = (b.content || '').replace(/\r\n|\r/g, '\n').trim();
        if (formula) {
          line = `$$\n${formula}\n$$`;
        }
        break;
      }
      case 'mermaid': {
        const diagram = (b.content || '').replace(/\r\n|\r/g, '\n').trim();
        if (diagram) {
          line = `\`\`\`mermaid\n${diagram}\n\`\`\``;
        }
        break;
      }
      case 'whiteboard': {
        const wbTitle = cleanCopiedPlainText(b.content || '') || '自由塗鴉白板';
        line = `[白板] ${wbTitle}`;
        break;
      }
      case 'table': {
        line = formatTableBlockToMarkdown(b);
        break;
      }
      case 'kanban': {
        line = formatKanbanBlockToMarkdown(b);
        break;
      }
      case 'card':
      case 'page': {
        const title = stripInlineMarkdown(b.meta?.cardTitle || cleanedContent) || '無標題';
        if (options?.linkCards && b.meta?.subDocId) {
          const excerpt = cleanCopiedPlainText(b.meta?.cardExcerpt || '');
          line = excerpt
            ? `> **[${title}](#doc=${b.meta.subDocId})**\n> ${excerpt}`
            : `> **[${title}](#doc=${b.meta.subDocId})**`;
        } else {
          line = title;
        }
        break;
      }
      case 'link': {
        const linkUrl = (b.meta?.url || b.content || '').trim();
        const linkTitle = cleanCopiedPlainText(b.meta?.linkTitle || '') || linkUrl;
        const linkDesc = cleanCopiedPlainText(b.meta?.linkDescription || '');
        if (linkUrl) {
          line = linkDesc
            ? `[${linkTitle}](${linkUrl}) — ${linkDesc}`
            : `[${linkTitle}](${linkUrl})`;
        }
        break;
      }
      default: {
        // 空白段落直接跳過，防止與其他區塊組合後生出連續空行
        if (!cleanedContent) break;
        line = cleanedContent
          .split('\n')
          .map((l) => `${indentPrefix}${l}`)
          .join('\n');
        break;
      }
    }

    if (line) {
      formatted.push({ text: line, block: b });
    }
  }

  if (formatted.length === 0) return '';

  let output = formatted[0].text;
  for (let i = 1; i < formatted.length; i++) {
    const prevBlock = formatted[i - 1].block;
    const currBlock = formatted[i].block;
    const joinTight =
      isTightGroupedBlock(prevBlock) &&
      isTightGroupedBlock(currBlock) &&
      prevBlock.type === currBlock.type;
    output += (joinTight ? '\n' : '\n\n') + formatted[i].text;
  }

  return output.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 將完整 Document 序列化為整齊的 Markdown 文本（含標題、列表與 Markdown 表格，供匯出與「複製全文」共用）
 */
export function formatDocumentAsMarkdown(doc: Document): string {
  const safeTitle =
    doc.title && doc.title.trim() && doc.title.trim() !== '未命名筆記'
      ? doc.title.trim()
      : '未命名頁面';
  const body = formatBlocksForClipboard(doc.blocks || [], { linkCards: true });
  if (!body) return `# ${safeTitle}`;
  const firstLine = body.split('\n')[0]?.replace(/^#{1,6}\s+/, '').trim();
  if (firstLine === safeTitle) return body;
  return `# ${safeTitle}\n\n${body}`;
}

function doesRangeIntersectElement(range: Range, el: HTMLElement): boolean {
  if (typeof el.ownerDocument?.createRange === 'function' && typeof range.compareBoundaryPoints === 'function') {
    try {
      const elRange = el.ownerDocument.createRange();
      elRange.selectNodeContents(el);
      // range.end <= el.start => 選區停在元素起點之前（例如三擊整段選取時常見誤跨下一元素起點 offset 0）
      if (range.compareBoundaryPoints(Range.END_TO_START, elRange) >= 0) return false;
      // range.start >= el.end => 選區始於元素終點之後
      if (range.compareBoundaryPoints(Range.START_TO_END, elRange) <= 0) return false;
      return true;
    } catch {
      // ignore and fall back
    }
  }
  if (typeof range.intersectsNode === 'function') {
    try {
      return range.intersectsNode(el);
    } catch {
      return false;
    }
  }
  return false;
}

const SLICEABLE_TEXT_BLOCK_TYPES = new Set([
  'paragraph',
  'heading',
  'list',
  'todo',
  'quote',
  'callout',
  'toggle',
]);

function getBlockEditableElement(rowEl: HTMLElement): HTMLElement | null {
  return (rowEl.querySelector('[contenteditable="true"]') ||
    rowEl.querySelector(
      '.nraft-block-item__heading, .nraft-block-item__paragraph, .nraft-block-item__list-content, .nraft-block-item__todo-text, .nraft-block-item__quote'
    )) as HTMLElement | null;
}

function sliceBoundaryBlock(
  blk: Block,
  rowEl: HTMLElement,
  range: Range,
  edge: 'start' | 'end'
): Block | null {
  if (!SLICEABLE_TEXT_BLOCK_TYPES.has(blk.type)) return blk;
  const editable = getBlockEditableElement(rowEl);
  if (!editable || typeof editable.ownerDocument?.createRange !== 'function') return blk;

  try {
    const doc = editable.ownerDocument;
    if (edge === 'start') {
      if (!editable.contains(range.startContainer)) return blk;
      const beforeRange = doc.createRange();
      beforeRange.selectNodeContents(editable);
      beforeRange.setEnd(range.startContainer, range.startOffset);
      if (cleanCopiedPlainText(beforeRange.toString()).length === 0) {
        return blk;
      }
      const tailRange = doc.createRange();
      tailRange.selectNodeContents(editable);
      tailRange.setStart(range.startContainer, range.startOffset);
      const tailText = cleanCopiedPlainText(tailRange.toString());
      if (!tailText) return null;
      return { ...blk, type: 'paragraph', content: tailText };
    } else {
      if (!editable.contains(range.endContainer)) return blk;
      const afterRange = doc.createRange();
      afterRange.selectNodeContents(editable);
      afterRange.setStart(range.endContainer, range.endOffset);
      if (cleanCopiedPlainText(afterRange.toString()).length === 0) {
        return blk;
      }
      const headRange = doc.createRange();
      headRange.selectNodeContents(editable);
      headRange.setEnd(range.endContainer, range.endOffset);
      const headText = cleanCopiedPlainText(headRange.toString());
      if (!headText) return null;
      return { ...blk, content: headText };
    }
  } catch {
    return blk;
  }
}

/**
 * 解析編輯器內的瀏覽器原生文字選區（Selection）：
 * - 若焦點於 <input>/<textarea> 內不攔截
 * - 若跨越多個區塊、或包含表格（即便表格套用 user-select: none 也能被 Range 涵蓋），統一輸出無冗餘空行的 Markdown（含 Markdown 表格）
 * - 若僅在單純文字區塊內選取局部文字，清除 NBSP 與多餘空白後回傳乾淨純文字
 */
export function extractEditorSelectionAsMarkdown(
  selection: Selection | null,
  blocksContainer: HTMLElement | null,
  blocks: Block[]
): string | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0 || !blocksContainer) {
    return null;
  }

  const activeEl =
    typeof window !== 'undefined' ? (window.document.activeElement as HTMLElement | null) : null;
  if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')) {
    return null;
  }

  const range = selection.getRangeAt(0);
  const rows = Array.from(blocksContainer.querySelectorAll('.nraft-block-row[data-block-index]')) as HTMLElement[];
  const hitRows: Array<{ index: number; rowEl: HTMLElement; block: Block }> = [];

  for (const rowEl of rows) {
    const idxAttr = rowEl.getAttribute('data-block-index');
    const idx = idxAttr !== null ? parseInt(idxAttr, 10) : -1;
    if (isNaN(idx) || idx < 0 || idx >= blocks.length) continue;
    if (doesRangeIntersectElement(range, rowEl)) {
      hitRows.push({ index: idx, rowEl, block: blocks[idx] });
    }
  }

  if (hitRows.length === 0) {
    return null;
  }

  // 單一非結構化文字塊內局部選字：僅回傳淨化後選取純文字（避免誤對幾個關鍵字加上 ## / -）
  if (hitRows.length === 1) {
    const single = hitRows[0];
    if (single.block.type === 'table' || single.block.type === 'kanban') {
      return formatBlocksForClipboard([single.block]) || null;
    }
    if (SLICEABLE_TEXT_BLOCK_TYPES.has(single.block.type)) {
      const editable = getBlockEditableElement(single.rowEl);
      if (editable) {
        const fullClean = cleanCopiedPlainText(editable.innerText || editable.textContent || '');
        const selClean = cleanCopiedPlainText(selection.toString());
        if (selClean && selClean.length < fullClean.length) {
          return selClean;
        }
      }
      return cleanCopiedPlainText(selection.toString()) || null;
    }
    return null;
  }

  // 跨越多個區塊（含跨表格、有序清單、標題與段落）：精準裁切頭尾並統一轉為 Markdown
  const slicedBlocks: Block[] = [];
  for (let i = 0; i < hitRows.length; i++) {
    const item = hitRows[i];
    if (i === 0) {
      const startBlk = sliceBoundaryBlock(item.block, item.rowEl, range, 'start');
      if (startBlk) slicedBlocks.push(startBlk);
    } else if (i === hitRows.length - 1) {
      const endBlk = sliceBoundaryBlock(item.block, item.rowEl, range, 'end');
      if (endBlk) slicedBlocks.push(endBlk);
    } else {
      slicedBlocks.push(item.block);
    }
  }

  const md = formatBlocksForClipboard(slicedBlocks);
  return md || null;
}

function legacyExecCopy(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  const field = Object.assign(document.createElement('textarea'), { value: text });
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0;pointer-events:none';
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
  }
}

/**
 * 寫入系統剪貼簿（優先使用 Async Clipboard API，受限時降級 legacy textarea copy）
 */
export async function copyTextWithFallback(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 權限拒絕或非安全上下文時改走降級方案
  }
  return legacyExecCopy(text);
}
