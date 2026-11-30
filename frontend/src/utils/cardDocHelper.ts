import { Block, DocSummary, Document } from '../types';
import { stripInlineMarkdown } from './inlineMarkdown';
import { summarizeKanbanBlock } from './kanbanHelper';

/**
 * 卡片主題漸層表（與編輯器 CardBlockItem 及首頁微縮預覽共用 Single Source of Truth）
 */
export const THEME_GRADIENTS: Record<string, string> = {
  // Nraft Official 5 Gradients
  blue: 'linear-gradient(108.9deg, rgba(40, 188, 190, 1) 0%, rgba(57, 53, 221, 1) 100%)',
  purple: 'linear-gradient(109.45deg, rgba(36, 73, 254, 1) 0%, rgba(202, 75, 167, 1) 100%)',
  pink: 'linear-gradient(108.9deg, rgba(255, 113, 0, 1) 0%, rgba(243, 0, 173, 1) 100%)',
  orange: 'linear-gradient(108.9deg, rgba(243, 169, 0, 1) 0%, rgba(228, 62, 41, 1) 100%)',
  gold: 'linear-gradient(108.9deg, rgba(177, 106, 77, 1) 0%, rgba(213, 166, 56, 1) 100%)',
  // Presets & Fallbacks
  gradient: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
  sunset: 'linear-gradient(135deg, #ff7e5f 0%, #feb47b 100%)',
  ocean: 'linear-gradient(135deg, #2b5876 0%, #4e4376 100%)',
  forest: 'linear-gradient(135deg, #11998e 0%, #38ef7d 100%)',
  lavender: 'linear-gradient(135deg, #8a2387 0%, #e94057 50%, #f27121 100%)',
  minimal: 'linear-gradient(135deg, #f8fafc 0%, #e2e8f0 100%)',
  default: 'linear-gradient(108.9deg, rgba(40, 188, 190, 1) 0%, rgba(57, 53, 221, 1) 100%)',
  amber: 'linear-gradient(108.9deg, rgba(177, 106, 77, 1) 0%, rgba(213, 166, 56, 1) 100%)',
  dark: 'linear-gradient(135deg, #0f172a 0%, #334155 100%)',
};

/**
 * 解析卡片背景樣式（自訂背景優先，其次依主題漸層表 fallback）
 */
export function resolveCardBackground(meta?: Record<string, any>): string {
  const theme = meta?.cardTheme || 'default';
  return meta?.backgroundValue || THEME_GRADIENTS[theme] || THEME_GRADIENTS.default;
}

const SAFE_MEDIA_URL_RE =
  /^((https?:|\/)[^\s"'<>]+|data:image\/(png|jpe?g|gif|webp|avif);base64,[a-zA-Z0-9+/=]+)$/i;

/**
 * 檢查圖片 / 封面網址是否符合安全白名單協定，防止 XSS
 */
export function isSafeMediaUrl(raw?: string): boolean {
  if (!raw) return false;
  return SAFE_MEDIA_URL_RE.test(raw.trim());
}

const PLACEHOLDER_TITLES = new Set([
  '未命名卡片',
  '新卡片',
  '頁面標題',
  '未命名頁面',
  '未命名子頁面',
  '頁面',
  '卡片',
  '目前沒有內容',
]);

/**
 * 檢查文字是否為佔位預設文字而非真實內容
 */
export function isPlaceholderContent(raw?: string): boolean {
  const s = stripInlineMarkdown(raw).trim();
  if (!s) return true;
  if (PLACEHOLDER_TITLES.has(s)) return true;
  return (
    s.includes('頁面預覽將顯示在此處') ||
    s.includes('按一下以新增內容') ||
    s.includes('點擊深入進入')
  );
}

/**
 * 清理卡片與頁面的標題，徹底杜絕 IME 重複字段、Markdown 語法外露、假預設佔位文字，無標題時統一回傳「無標題」
 */
export function cleanCardTitle(raw?: string): string {
  let s = stripInlineMarkdown(raw);
  if (!s) return '無標題';

  // 過濾舊版假預設文字
  if (PLACEHOLDER_TITLES.has(s)) {
    return '無標題';
  }

  // 杜絕字串重複問題 (例如 "文檔文檔" -> "文檔", "標題標題" -> "標題")
  if (s.length >= 2 && s.length % 2 === 0) {
    const half = s.slice(0, s.length / 2);
    if (half === s.slice(s.length / 2)) {
      s = half;
    }
  }

  return s.trim() || '無標題';
}

/**
 * 獲取卡片與頁面的真實第一行內文預覽，無內文時統一回傳「目前沒有內容」
 */
export function getCardRealExcerpt(realDoc: Document | null, fallbackExcerpt?: string): string {
  // 1. 優先從子文檔中尋找第一個有實質文字內容的區塊
  if (realDoc?.blocks && realDoc.blocks.length > 0) {
    for (const b of realDoc.blocks) {
      if (b.type === 'card' || b.type === 'page') {
        const subTitle = cleanCardTitle(b.meta?.cardTitle || b.content);
        if (subTitle !== '無標題') {
          return subTitle;
        }
        continue;
      }
      if (b.type === 'table') {
        const headers = Array.isArray(b.meta?.tableHeaders)
          ? b.meta!.tableHeaders
          : Array.isArray(b.meta?.tableData) && b.meta!.tableData.length > 0
          ? b.meta!.tableData[0]
          : [];
        const cleanHeaders = headers.map((h) => stripInlineMarkdown(String(h || ''))).filter(Boolean);
        if (cleanHeaders.length > 0) {
          return cleanHeaders.slice(0, 3).join(' · ');
        }
        continue;
      }
      if (b.type === 'kanban') {
        const summary = summarizeKanbanBlock(b);
        if (summary) return summary;
        continue;
      }
      const c = stripInlineMarkdown(b.content);
      if (c && !isPlaceholderContent(c)) {
        return c;
      }
    }
  }

  // 2. 備援自訂的 excerpt (過濾假文與佔位字)
  if (fallbackExcerpt) {
    const ex = stripInlineMarkdown(fallbackExcerpt);
    if (ex && !isPlaceholderContent(ex)) {
      return ex;
    }
  }

  // 3. 無真實內容時嚴格回傳「目前沒有內容」
  return '目前沒有內容';
}

/**
 * 將任意 Block 轉換為乾淨的摘要純文字（用於看板卡片預覽與文字索引）
 */
export function summarizeBlockForText(
  block: Block,
  docPreviews: Record<string, Document> = {},
  docMeta: Record<string, DocSummary> = {}
): string {
  if (!block) return '';

  if (block.type === 'card' || block.type === 'page') {
    const subId = block.meta?.subDocId || '';
    const subDoc = subId ? docPreviews[subId] : undefined;
    const raw =
      subDoc?.title ||
      (subId ? docMeta[subId]?.title : '') ||
      block.meta?.cardTitle ||
      block.content ||
      '';
    const title = cleanCardTitle(raw);
    return title === '無標題' ? (block.type === 'page' ? '子頁面' : '卡片') : title;
  }

  if (block.type === 'table') {
    const headers = Array.isArray(block.meta?.tableHeaders)
      ? block.meta!.tableHeaders
      : Array.isArray(block.meta?.tableData) && block.meta!.tableData.length > 0
      ? block.meta!.tableData[0]
      : [];
    const cleanHeaders = headers.map((h) => stripInlineMarkdown(String(h || ''))).filter(Boolean);
    if (cleanHeaders.length > 0) {
      return `表格: ${cleanHeaders.slice(0, 3).join(' · ')}`;
    }
    const rows = Array.isArray(block.meta?.tableRows)
      ? block.meta!.tableRows
      : Array.isArray(block.meta?.tableData) && block.meta!.tableData.length > 1
      ? block.meta!.tableData.slice(1)
      : [];
    const firstRowText = (rows[0] || [])
      .map((cell) => stripInlineMarkdown(String(cell || '')))
      .filter(Boolean)
      .slice(0, 3)
      .join(' · ');
    return firstRowText ? `表格: ${firstRowText}` : '表格';
  }

  if (block.type === 'kanban') {
    return summarizeKanbanBlock(block);
  }

  if (block.type === 'image') {
    return block.meta?.alt ? `[圖片] ${stripInlineMarkdown(block.meta.alt)}` : '[圖片]';
  }

  if (block.type === 'code') {
    const firstLine = (block.content || '').split('\n')[0]?.trim() || '';
    const lang = block.meta?.language ? `${block.meta.language}` : '代碼';
    return firstLine ? `[${lang}] ${firstLine}` : `[${lang}]`;
  }

  if (block.type === 'attachment') {
    return block.meta?.fileName ? `[附件] ${block.meta.fileName}` : '[附件]';
  }

  if (block.type === 'divider' || block.type === 'page_break') {
    return '';
  }

  const text = stripInlineMarkdown(block.content);
  return isPlaceholderContent(text) ? '' : text;
}
