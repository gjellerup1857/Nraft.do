import type { ActiveView } from '../state/ui';

export const DEFAULT_BROWSER_TITLE = 'Nraft.do - 知識庫';
export const BROWSER_TITLE_BRAND = 'Nraft.do';

export interface BrowserTitleContext {
  isAuthenticated: boolean;
  isSharedDocView: boolean;
  effectiveView: Exclude<ActiveView, 'settings'>;
  currentDocTitle?: string | null;
  hasCurrentDoc: boolean;
  activeTaskTitle?: string | null;
  activeFolderId?: string | null;
  activeFolderName?: string | null;
  activeTag?: string | null;
}

/**
 * 清理文件或視圖標題中的換行與多餘空白，確保瀏覽器分頁顯示乾淨單行
 */
export function normalizeBrowserTitleText(raw?: string | null): string {
  if (!raw) return '';
  return raw.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

/**
 * 依當前應用狀態解析對應的瀏覽器分頁標題（document.title）
 * - 開啟文件／公開分享／任務詳情：前置文件名稱（如「單耘(Gjellerup / Yun Shan) - Nraft.do」），對齊發佈頁慣例與無障礙指引
 * - 其他工作區視圖：前置視圖／資料夾／標籤名稱（如「任務 - Nraft.do」、「月曆 - Nraft.do」）
 * - 未登入登入頁：維持「Nraft.do - 知識庫」
 */
export function resolveBrowserDocumentTitle(ctx: BrowserTitleContext): string {
  if (!ctx.isAuthenticated && !ctx.isSharedDocView) {
    return DEFAULT_BROWSER_TITLE;
  }

  if (ctx.isSharedDocView || (ctx.effectiveView === 'editor' && ctx.hasCurrentDoc)) {
    const docTitle = normalizeBrowserTitleText(ctx.currentDocTitle) || '未命名頁面';
    return `${docTitle} - ${BROWSER_TITLE_BRAND}`;
  }

  switch (ctx.effectiveView) {
    case 'tasks': {
      const taskTitle = normalizeBrowserTitleText(ctx.activeTaskTitle);
      return taskTitle ? `${taskTitle} - ${BROWSER_TITLE_BRAND}` : `任務 - ${BROWSER_TITLE_BRAND}`;
    }
    case 'calendar':
      return `月曆 - ${BROWSER_TITLE_BRAND}`;
    case 'graph':
      return `知識圖譜 - ${BROWSER_TITLE_BRAND}`;
    case 'mindmap':
      return `心智圖 - ${BROWSER_TITLE_BRAND}`;
    case 'shared':
      return `與我共享 - ${BROWSER_TITLE_BRAND}`;
    case 'explorer':
    default: {
      if (ctx.activeFolderId === '__trash__') {
        return `垃圾桶 - ${BROWSER_TITLE_BRAND}`;
      }
      const tag = normalizeBrowserTitleText(ctx.activeTag);
      if (tag) {
        return `#${tag} - ${BROWSER_TITLE_BRAND}`;
      }
      const folderName = normalizeBrowserTitleText(ctx.activeFolderName);
      if (ctx.activeFolderId && folderName) {
        return `${folderName} - ${BROWSER_TITLE_BRAND}`;
      }
      return `所有文件 - ${BROWSER_TITLE_BRAND}`;
    }
  }
}

/**
 * 將解析後的標題同步至 window.document.title（列印期間避讓，避免覆寫 PDF 匯出暫存檔名）
 */
export function syncBrowserDocumentTitle(nextTitle: string): void {
  if (typeof document === 'undefined') return;
  if (document.documentElement?.classList?.contains('nraft-printing')) return;
  if (document.title !== nextTitle) {
    document.title = nextTitle;
  }
}
