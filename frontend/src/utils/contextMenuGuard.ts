/**
 * 具備自訂右鍵選單的元素選擇器清單。
 * 在捕獲階段攔截瀏覽器預設右鍵選單，但不終止事件傳播，確保目標元件的 onContextMenu 能正常開啟自訂選單。
 */
export const CONTEXT_MENU_TARGET_SELECTOR = [
  '.nraft-block-item',
  '.nui-page-row-item',
  '.nui-rich-card',
  '.nui-document-card',
  '.nui-doc-card',
  '.nui-folder-card',
  '.doc-item',
  '.folder-item',
  '.nui-inbox-task-row',
  '.nui-task-row',
  '.nui-block-handle-btn',
  '.nui-task-more-menu-btn',
  '.nraft-context-menu',
  '.nui-block-context-menu',
  '.nui-task-context-menu',
  '.nraft-outline-item',
  '.nui-table-td',
  '.nui-table-th',
  '.nui-table-row',
  '.nui-card-block',
  '.nui-page-block',
  '.nraft-sidebar__folder-row',
  '.nraft-sidebar__doc-item',
  '.nraft-sidebar__doc-row',
  '.nraft-ai-history-item',
  '.nraft-ai-history-menu',
  '[data-has-context-menu]',
  '[oncontextmenu]',
].join(',');

/** 在捕獲階段隱藏瀏覽器預設右鍵選單，保留事件流向下抵達元件的 onContextMenu */
export function handleCaptureContextMenu(e: MouseEvent): void {
  const target = e.target as HTMLElement | null;
  if (!target?.closest) return;
  if (target.closest(CONTEXT_MENU_TARGET_SELECTOR)) {
    e.preventDefault();
  }
}

/** 安裝全域右鍵防護監聽器並回傳清理函式 */
export function installContextMenuGuard(): () => void {
  window.addEventListener('contextmenu', handleCaptureContextMenu, true);
  return () => {
    window.removeEventListener('contextmenu', handleCaptureContextMenu, true);
  };
}
