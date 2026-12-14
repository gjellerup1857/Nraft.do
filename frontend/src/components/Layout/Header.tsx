import { h } from 'preact';
import { currentDoc, isSaving, lastSavedAt } from '../../state/docs';
import {
  showAISidebar,
  showPublishModal,
  showSettingsModal,
  sidebarCollapsed,
  isPublishing,
} from '../../state/ui';

/**
 * @deprecated 單層極簡頂欄已全面由 `TabBar.tsx` 承擔。
 * 本元件僅保留作向後相容與既有關聯測試（含 `.nraft-header__public-link` 契約）使用，請勿於新功能中引入。
 */
export interface HeaderProps {
  onPublish: () => void;
  onNewDoc?: () => void;
}

/**
 * @deprecated 請改用 `TabBar`。保留全部既有 props 與 `.nraft-header__public-link` 公開連結渲染契約。
 */
export function Header({ onPublish, onNewDoc }: HeaderProps) {
  const formatTime = (ts: number | null) => {
    if (!ts) return '已儲存';
    const date = new Date(ts);
    return `已儲存於 ${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
  };

  const pubUrl = currentDoc.value?.isPublic ? currentDoc.value?.publicUrl : undefined;
  const isDocEmpty = !currentDoc.value;

  return (
    <header class="nraft-header">
      <div class="nraft-header__left" style={{ display: 'flex', alignItems: 'center', gap: '10px', overflow: 'hidden' }}>
        {/* 當側邊欄收起時，在頂部左側顯示展開按鈕 */}
        {sidebarCollapsed.value && (
          <button
            class="nraft-header__btn"
            style={{ padding: '4px 8px', display: 'flex', alignItems: 'center' }}
            title="展開側邊欄"
            onClick={() => (sidebarCollapsed.value = false)}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
              <line x1="9" y1="3" x2="9" y2="21" />
            </svg>
          </button>
        )}

        <div class="nraft-header__title" title={currentDoc.value?.title && currentDoc.value.title !== '未命名筆記' ? currentDoc.value.title : '未命名頁面'}>
          {currentDoc.value?.title && currentDoc.value.title !== '未命名筆記' ? currentDoc.value.title : '未命名頁面'}
        </div>

        <div class="nraft-header__status">
          {isSaving.value ? '儲存中...' : formatTime(lastSavedAt.value)}
        </div>

        {pubUrl && (
          <a
            href={pubUrl}
            target="_blank"
            rel="noreferrer"
            class="nraft-header__public-link"
            title={`在瀏覽器新分頁開啟 Cloudflare R2 公開存取頁面:\n${pubUrl}`}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <circle cx="12" cy="12" r="10" />
                <line x1="2" y1="12" x2="22" y2="12" />
                <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
              </svg>
              公開 URL: {pubUrl}
            </span>
          </a>
        )}
      </div>

      <div class="nraft-header__controls">
        {onNewDoc && (
          <button
            class="nraft-header__btn"
            title="新增筆記"
            onClick={onNewDoc}
          >
            + 新文件
          </button>
        )}

        <button
          class="nraft-header__btn"
          onClick={() => (showSettingsModal.value = true)}
          title="工作區與 AI 設定"
          style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
          設定 (BYOK)
        </button>

        {/* 滿足問題 1 & 2: 文案為「發佈」，補齊 默認、點擊中 (loading)、不可點擊 (disabled) 狀態 */}
        <button
          class={`nraft-header__btn nraft-header__btn--publish ${isPublishing.value ? 'nraft-header__btn--loading' : ''}`}
          disabled={isDocEmpty || isPublishing.value}
          onClick={onPublish}
          title={isPublishing.value ? '正在同步持久化至 Cloudflare R2...' : '發佈此筆記至 Cloudflare R2'}
        >
          {isPublishing.value ? (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <span class="nraft-spinner" />
              發佈中...
            </span>
          ) : (
            '發佈'
          )}
        </button>

        <button
          class={`nraft-header__btn ${showAISidebar.value ? 'nraft-header__btn--primary' : ''}`}
          onClick={() => (showAISidebar.value = !showAISidebar.value)}
          title="切換 AI 知識助手"
          style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="3" y="11" width="18" height="10" rx="2" />
            <circle cx="12" cy="5" r="2" />
            <path d="M12 7v4" />
            <line x1="8" y1="16" x2="8.01" y2="16" />
            <line x1="16" y1="16" x2="16.01" y2="16" />
          </svg>
          AI 助手
        </button>
      </div>
    </header>
  );
}
