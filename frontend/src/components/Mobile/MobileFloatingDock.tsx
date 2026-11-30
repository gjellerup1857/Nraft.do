import { h } from 'preact';
import {
  activeView,
  mobileExplorerView,
  showAISidebar,
  sidebarCollapsed,
  showFormatPanel,
  showWorkspaceSettingsModal,
  showShareModal,
  showExportModal,
  isMobile,
} from '../../state/ui';

interface MobileFloatingDockProps {
  onNewDoc: () => void;
}

export function MobileFloatingDock({ onNewDoc }: MobileFloatingDockProps) {
  if (!isMobile.value) {
    return null;
  }

  const isHomeActive = activeView.value === 'explorer';
  const isTasksActive = activeView.value === 'tasks';
  const isCalendarActive = activeView.value === 'calendar';

  // 當全螢幕側邊抽屜或模態窗開啟時，自動下潛避讓，防止遮擋抽屜底部輸入框與操作列
  const isOverlayOpen =
    showAISidebar.value ||
    (activeView.value === 'editor' && showFormatPanel.value) ||
    showWorkspaceSettingsModal.value ||
    showShareModal.value ||
    showExportModal.value;

  const handleHomeClick = () => {
    activeView.value = 'explorer';
    mobileExplorerView.value = 'home';
  };

  const handleTasksClick = () => {
    activeView.value = 'tasks';
  };

  const handleCalendarClick = () => {
    activeView.value = 'calendar';
  };

  const handleAssistantClick = () => {
    showAISidebar.value = !showAISidebar.value;
  };

  return (
    <div
      class={`nui-mobile-floating-dock-container ${isOverlayOpen ? 'nui-mobile-floating-dock-container--hidden' : ''}`}
      data-testid="nui-mobile-floating-dock"
    >
      {/* 左側膠囊：首頁、任務、日曆 (對齊圖 1~3 原廠設計) */}
      <div class="nui-dock-capsule nui-dock-capsule--left">
        {/* 首頁 */}
        <button
          class={`dock-btn ${isHomeActive ? 'dock-btn--active' : ''}`}
          onClick={handleHomeClick}
          title="首頁"
          aria-label="首頁"
          data-testid="dock-btn-home"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
            <polyline points="9 22 9 12 15 12 15 22" />
          </svg>
        </button>

        {/* 任務 */}
        <button
          class={`dock-btn ${isTasksActive ? 'dock-btn--active' : ''}`}
          onClick={handleTasksClick}
          title="任務"
          aria-label="任務"
          data-testid="dock-btn-tasks"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="9 11 12 14 22 4" />
            <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
          </svg>
        </button>

        {/* 日曆 */}
        <button
          class={`dock-btn ${isCalendarActive ? 'dock-btn--active' : ''}`}
          onClick={handleCalendarClick}
          title="日曆"
          aria-label="日曆"
          data-testid="dock-btn-calendar"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
            <line x1="16" y1="2" x2="16" y2="6" />
            <line x1="8" y1="2" x2="8" y2="6" />
            <line x1="3" y1="10" x2="21" y2="10" />
            <line x1="8" y1="14" x2="8.01" y2="14" />
            <line x1="12" y1="14" x2="12.01" y2="14" />
            <line x1="16" y1="14" x2="16.01" y2="14" />
          </svg>
        </button>
      </div>

      {/* 右側膠囊：助理、新增頁面 (對齊圖 1~3 原廠設計) */}
      <div class="nui-dock-capsule nui-dock-capsule--right">
        {/* 彩虹漸層同心圓 AI 助理按鈕 */}
        <button
          class="dock-btn dock-btn--ai"
          onClick={handleAssistantClick}
          title="AI 助理"
          aria-label="AI 助理"
          data-testid="dock-btn-ai"
        >
          <span class="nui-dock-rainbow-ring">
            <span class="rainbow-ring-inner" />
          </span>
        </button>

        {/* 白色實心圓黑十字 + 按鈕 */}
        <button
          class="dock-btn dock-btn--add"
          onClick={onNewDoc}
          title="新增文件"
          aria-label="新增文件"
          data-testid="dock-btn-add"
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#000000" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
        </button>
      </div>
    </div>
  );
}
