import type { Block, LinkCardLayout, LinkPreviewData } from '../types';
import { isSafeInlineUrl, isSafeMediaUrl } from './inlineMarkdown';

/**
 * 判斷剪貼簿貼上的純文字是否為「單一合法 HTTP/HTTPS 網頁連結」
 * - 僅當整段文字 trim 後為單一 URL（不含換行、不含空白）時回傳標準化 URL
 * - 手動輸入不會觸發貼上事件，因此天然保留純文字；複製連結貼上則轉為連結卡片
 */
export function extractStandaloneHttpUrl(rawText: string): string | null {
  if (!rawText) return null;
  const trimmed = rawText.trim();
  if (!trimmed || /[\s\r\n\x00-\x1f\x7f]/.test(trimmed)) return null;
  if (!/^https?:\/\//i.test(trimmed)) return null;
  if (!isSafeInlineUrl(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname;
    if (!host) return null;
    // 排除過於殘缺的無效主機名（允許 localhost 或含點的域名 / IPv6）
    if (host !== 'localhost' && !host.includes('.') && !host.includes(':')) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * 驗證連結卡片媒體網址（封面圖 / Favicon）安全協議白名單：
 * - 嚴格允許 https://、http:// 與單斜線站內相對路徑（如 /api/... 或 /...）
 * - 拒絕 javascript:、vbscript:、data:、協議相對 //evil.com 與控制字元
 * - 通過時回傳 trim 後網址，否則回傳空字串
 */
export function isSafeLinkMediaUrl(url?: string | null): string {
  const trimmed = (url || '').trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return '';
  if (/^data:/i.test(trimmed)) return '';
  if (/^https?:\/\/[^\s"'<>]+$/i.test(trimmed) && isSafeMediaUrl(trimmed)) {
    return trimmed;
  }
  if (/^\/(?![/\\])[^\s"'<>\\]*$/.test(trimmed) && isSafeMediaUrl(trimmed)) {
    return trimmed;
  }
  return '';
}

/**
 * 取得連結卡片區塊的統一展示標題（供縮圖預覽、卡片摘錄、看板摘要共用）
 * 優先順序：meta.linkTitle → deriveFallbackLinkMeta(rawUrl).title → meta.linkSiteName → formatLinkDisplayUrl(rawUrl)
 */
export function getLinkBlockDisplayTitle(block?: Block | null): string {
  if (!block) return '';
  const rawUrl = (
    (typeof block.meta?.url === 'string' ? block.meta.url : '') ||
    (typeof block.content === 'string' ? block.content : '')
  ).trim();
  const linkTitle = typeof block.meta?.linkTitle === 'string' ? block.meta.linkTitle.trim() : '';
  if (linkTitle) return linkTitle;
  if (rawUrl) {
    const fallbackTitle = deriveFallbackLinkMeta(rawUrl).title.trim();
    if (fallbackTitle) return fallbackTitle;
  }
  const siteName =
    typeof block.meta?.linkSiteName === 'string' ? block.meta.linkSiteName.trim() : '';
  if (siteName) return siteName;
  return formatLinkDisplayUrl(rawUrl);
}

/**
 * 將網址格式化為卡片底部顯示用的清爽文字（移除 https:// 與 http://）
 */
export function formatLinkDisplayUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  const withoutProto = trimmed.replace(/^https?:\/\//i, '');
  if (/^[^/?#]+\/$/.test(withoutProto)) {
    return withoutProto.slice(0, -1);
  }
  return withoutProto;
}

/**
 * 在後端 Metadata 尚未返回前（或目標站無法連線時），由 URL 立即推導預設卡片資訊
 */
export function deriveFallbackLinkMeta(rawUrl: string): {
  title: string;
  description: string;
  favicon: string;
  siteName: string;
} {
  try {
    const parsed = new URL(rawUrl);
    const displayHost = parsed.hostname.replace(/^www\./i, '');
    let title = displayHost || rawUrl;
    const cleanPath = parsed.pathname.replace(/^\/+|\/+$/g, '');
    if (cleanPath) {
      const segments = cleanPath.split('/').filter(Boolean);
      const last = segments[segments.length - 1] || '';
      let decoded = last;
      try {
        decoded = decodeURIComponent(last);
      } catch {
        // 忽略非法 percent encoding
      }
      if (decoded.length > 2 && decoded.length <= 80 && decoded !== 'index.html') {
        title = `${displayHost} — ${decoded}`;
      }
    }
    const favicon = parsed.origin && parsed.origin !== 'null' ? `${parsed.origin}/favicon.ico` : '';
    return {
      title,
      description: '',
      favicon,
      siteName: displayHost,
    };
  } catch {
    return {
      title: rawUrl,
      description: '',
      favicon: '',
      siteName: '',
    };
  }
}

/**
 * 建立新連結卡片區塊（預設採用「標準」佈局 regular）
 */
export function createLinkCardBlock(url: string, layout: LinkCardLayout = 'regular'): Block {
  const fallback = deriveFallbackLinkMeta(url);
  return {
    id: 'blk-' + Math.random().toString(36).substring(2, 9),
    type: 'link',
    content: url,
    meta: {
      url,
      linkLayout: layout,
      linkTitle: fallback.title,
      linkDescription: fallback.description,
      linkFavicon: fallback.favicon,
      linkSiteName: fallback.siteName,
      linkLoading: true,
    },
  };
}

/**
 * 將後端抓取回傳的 LinkPreviewData 合併至目標連結卡片區塊
 * - forceOverwrite=false（初次自動抓取）：若使用者在抓取期間已手動重新命名，保留使用者自訂標題與描述
 * - forceOverwrite=true（手動點擊「重新載入連結資訊」）：完整以最新網頁資訊覆蓋並重置自訂標記
 */
export function mergeLinkPreviewIntoBlock(
  block: Block,
  preview: LinkPreviewData,
  forceOverwrite = false
): Block {
  const meta = { ...(block.meta || {}) };
  const safeImage = preview.image && isSafeMediaUrl(preview.image) ? preview.image : undefined;
  const safeFavicon = preview.favicon && isSafeMediaUrl(preview.favicon) ? preview.favicon : undefined;
  const preserveCustom = !forceOverwrite && Boolean(meta.linkCustomRenamed);

  if (!preserveCustom) {
    if (preview.title && preview.title.trim()) {
      meta.linkTitle = preview.title.trim();
    }
    meta.linkDescription = (preview.description || '').trim();
    if (forceOverwrite) {
      meta.linkCustomRenamed = false;
    }
  }
  if (safeImage) {
    meta.linkImage = safeImage;
  } else if (forceOverwrite) {
    delete meta.linkImage;
  }
  if (safeFavicon) {
    meta.linkFavicon = safeFavicon;
  }
  if (preview.siteName) {
    meta.linkSiteName = preview.siteName;
  }
  meta.linkLoading = false;

  return {
    ...block,
    meta,
  };
}

/**
 * 將連結卡片區塊轉換為可點擊的文字連結 Markdown ([標題](網址))
 */
export function convertLinkBlockToTextMarkdown(block: Block): string {
  const url = (block.meta?.url || block.content || '').trim();
  const rawTitle = (block.meta?.linkTitle || '').trim();
  if (!url) return rawTitle;
  const label = (rawTitle || url).replace(/[\[\]]/g, '');
  if (!isSafeInlineUrl(url)) {
    return label || url;
  }
  return `[${label}](${url})`;
}

/**
 * 計算區塊「提醒我...」的實際毫秒時間戳與可讀標籤
 */
export function computeBlockReminder(
  preset: 'today' | 'tomorrow' | 'next_week' | 'clear' | 'custom',
  customDateTimeLocal?: string,
  nowDate: Date = new Date()
): { reminder: string; reminderAt?: number } {
  if (preset === 'clear') {
    return { reminder: '', reminderAt: undefined };
  }

  const pad = (n: number) => String(n).padStart(2, '0');
  const formatReadable = (d: Date) =>
    `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

  if (preset === 'today') {
    const target = new Date(nowDate);
    target.setHours(18, 0, 0, 0);
    if (target.getTime() <= nowDate.getTime()) {
      target.setTime(nowDate.getTime() + 60 * 60 * 1000);
      target.setSeconds(0, 0);
      return {
        reminder: `今天稍後 (${pad(target.getHours())}:${pad(target.getMinutes())})`,
        reminderAt: target.getTime(),
      };
    }
    return {
      reminder: '今天稍後 (18:00)',
      reminderAt: target.getTime(),
    };
  }

  if (preset === 'tomorrow') {
    const target = new Date(nowDate);
    target.setDate(target.getDate() + 1);
    target.setHours(9, 0, 0, 0);
    return {
      reminder: '明天上午 (09:00)',
      reminderAt: target.getTime(),
    };
  }

  if (preset === 'next_week') {
    const target = new Date(nowDate);
    const day = target.getDay(); // 0=Sun, 1=Mon, ...
    const daysUntilNextMon = day === 0 ? 1 : 8 - day;
    target.setDate(target.getDate() + daysUntilNextMon);
    target.setHours(9, 0, 0, 0);
    return {
      reminder: `下週一 (${target.getMonth() + 1}/${target.getDate()} 09:00)`,
      reminderAt: target.getTime(),
    };
  }

  if (preset === 'custom' && customDateTimeLocal) {
    const parsed = new Date(customDateTimeLocal);
    if (!Number.isNaN(parsed.getTime())) {
      return {
        reminder: formatReadable(parsed),
        reminderAt: parsed.getTime(),
      };
    }
  }

  return { reminder: '', reminderAt: undefined };
}
