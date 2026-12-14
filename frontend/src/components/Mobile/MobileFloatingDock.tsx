import { h } from 'preact';
import {
  activeView,
  mobileExplorerView,
  showAISidebar,
  showFormatPanel,
  showWorkspaceSettingsModal,
  showShareModal,
  showExportModal,
  isMobile,
} from '../../state/ui';
import {
  CalendarIcon,
  CheckSquareIcon,
  GeminiSparkleIcon,
  HomeIcon,
  PlusIcon,
} from '../Common/LineIcons';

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
      {/* 左側膠囊：首頁、任務、日曆 */}
      <div class="nui-dock-capsule nui-dock-capsule--left">
        {/* 首頁 */}
        <button
          type="button"
          class={`dock-btn ${isHomeActive ? 'dock-btn--active' : ''}`}
          onClick={handleHomeClick}
          title="首頁"
          aria-label="首頁"
          data-testid="dock-btn-home"
        >
          <HomeIcon size={20} />
        </button>

        {/* 任務 */}
        <button
          type="button"
          class={`dock-btn ${isTasksActive ? 'dock-btn--active' : ''}`}
          onClick={handleTasksClick}
          title="任務"
          aria-label="任務"
          data-testid="dock-btn-tasks"
        >
          <CheckSquareIcon size={20} />
        </button>

        {/* 日曆 */}
        <button
          type="button"
          class={`dock-btn ${isCalendarActive ? 'dock-btn--active' : ''}`}
          onClick={handleCalendarClick}
          title="日曆"
          aria-label="日曆"
          data-testid="dock-btn-calendar"
        >
          <CalendarIcon size={20} />
        </button>
      </div>

      {/* 右側膠囊：AI 助理、新增文件 */}
      <div class="nui-dock-capsule nui-dock-capsule--right">
        {/* Gemini 四芒星 AI 助理按鈕 */}
        <button
          type="button"
          class="dock-btn dock-btn--ai"
          onClick={handleAssistantClick}
          title="AI 助理"
          aria-label="AI 助理"
          data-testid="dock-btn-ai"
        >
          <GeminiSparkleIcon size={18} />
        </button>

        {/* 主色實心圓 + 新增文件按鈕 */}
        <button
          type="button"
          class="dock-btn dock-btn--add"
          onClick={onNewDoc}
          title="新增文件"
          aria-label="新增文件"
          data-testid="dock-btn-add"
        >
          <PlusIcon size={20} strokeWidth={2.2} />
        </button>
      </div>
    </div>
  );
}
