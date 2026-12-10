import { signal } from '@preact/signals';
import type { AIModelOption, AIProviderType, WorkspaceSettings } from '../types';

export type ActiveView = 'editor' | 'graph' | 'mindmap' | 'explorer' | 'folders' | 'settings' | 'tasks' | 'calendar' | 'shared';

export interface ContextMenuState {
  visible: boolean;
  x: number;
  y: number;
  type: 'doc' | 'folder';
  targetId: string;
  title: string;
  isPublic?: boolean;
  publicUrl?: string;
  folderId?: string;
  isRootFolder?: boolean;
  icon?: string;
  color?: string;
  parentId?: string;
}

export interface AppTab {
  id: string;
  title: string;
  type: 'all' | 'folders' | 'doc' | 'settings' | 'graph' | 'mindmap' | 'tasks' | 'calendar' | 'shared';
  docId?: string;
  workspaceId?: string;
  folderId?: string;
  closable?: boolean;
}

export const activeView = signal<ActiveView>('explorer'); // 預設為卡片視圖
export const sidebarCollapsed = signal<boolean>(false);
export const showAISidebar = signal<boolean>(false);
export const isSharedDocView = signal<boolean>(false);

// 側邊欄可伸縮寬度管理 (不持久化至 localStorage，重整頁面或切換頁面即自動恢復默認寬度)
export const DEFAULT_LEFT_SIDEBAR_WIDTH = 280;
export const DEFAULT_INSPECTOR_WIDTH = 288;
export const DEFAULT_AI_SIDEBAR_WIDTH = 356;

export const leftSidebarWidth = signal<number>(DEFAULT_LEFT_SIDEBAR_WIDTH);
export const inspectorSidebarWidth = signal<number>(DEFAULT_INSPECTOR_WIDTH);
export const aiSidebarWidth = signal<number>(DEFAULT_AI_SIDEBAR_WIDTH);

export const resetSidebarWidths = () => {
  leftSidebarWidth.value = DEFAULT_LEFT_SIDEBAR_WIDTH;
  inspectorSidebarWidth.value = DEFAULT_INSPECTOR_WIDTH;
  aiSidebarWidth.value = DEFAULT_AI_SIDEBAR_WIDTH;
};

export const startSidebarResize = (
  e: MouseEvent,
  panelSide: 'left' | 'right',
  targetSignal: { value: number },
  minWidth = 180,
  maxWidth = 560
) => {
  e.preventDefault();
  e.stopPropagation();
  const startX = e.clientX;
  const startWidth = targetSignal.value;

  if (typeof document !== 'undefined') {
    document.body.classList.add('is-resizing-sidebar');
  }

  const onMouseMove = (moveEvent: MouseEvent) => {
    const deltaX = moveEvent.clientX - startX;
    const rawNext = panelSide === 'left' ? startWidth + deltaX : startWidth - deltaX;
    const clamped = Math.max(minWidth, Math.min(maxWidth, Math.round(rawNext)));
    targetSignal.value = clamped;
  };

  const onMouseUp = () => {
    if (typeof document !== 'undefined') {
      document.body.classList.remove('is-resizing-sidebar');
    }
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', onMouseUp);
  };

  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);
};
export const showSettingsModal = signal<boolean>(false);
export const showPublishModal = signal<boolean>(false);
export const isPublishing = signal<boolean>(false);
export const toastMessage = signal<{ text: string; url?: string } | null>(null);
export const activeFolderId = signal<string>('all'); // 'all' 為所有文件，或指定 folderId，或 'tag:標籤名'
export const activeTag = signal<string | null>(null); // 左側邊欄目前選中的 #標籤
export const activeTaskInboxDocId = signal<string | null>(null); // 點擊月曆任務時直接開啟任務收件匣目標 ID
export const pendingJumpBlockId = signal<{ docId: string; blockId: string; seq: number } | null>(null); // 跨視圖跳轉開啟筆記後捲動高亮對應區塊
export const requestJumpToBlock = (docId: string, blockId?: string) => {
  if (!docId || !blockId || blockId === '__doc__' || blockId.startsWith('task-doc-')) {
    pendingJumpBlockId.value = null;
    return;
  }
  pendingJumpBlockId.value = {
    docId,
    blockId,
    seq: (pendingJumpBlockId.value?.seq || 0) + 1,
  };
};
export const tasksRefreshTrigger = signal<number>(0); // 當 AI 助理或外部模組同步新增/更新待辦事項時觸發 TasksHub 即時重載
export const customWorkspaceTags = signal<string[]>(
  (() => {
    try {
      const saved = localStorage.getItem('nraft_workspace_tags');
      if (!saved) return [];
      const parsed = JSON.parse(saved);
      return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === 'string') : [];
    } catch {
      return [];
    }
  })()
);
export const addWorkspaceTag = (tag: string) => {
  const clean = tag.trim().replace(/^#+/, '');
  if (!clean) return;
  const next = Array.from(new Set([...customWorkspaceTags.value, clean]));
  customWorkspaceTags.value = next;
  try {
    localStorage.setItem('nraft_workspace_tags', JSON.stringify(next));
  } catch {
    // ignore
  }
};
export const searchQuery = signal<string>('');
export const contextMenuState = signal<ContextMenuState | null>(null);
export const editingFolderId = signal<string | null>(null);
export const creatingSubfolderParentId = signal<string | null>(null);
export const folderTreeExpandCommand = signal<{ folderId: string; expand: boolean; seq: number } | null>(null);

// Nraft 多頁籤列管理 (對應圖 1~4 頂部頁籤列)
export const openTabs = signal<AppTab[]>([
  { id: 'tab-all', title: '所有文件', type: 'all', closable: false },
]);
export const activeTabId = signal<string>('tab-all');

// 編輯器進階面板 (對應圖 4 格式面板、大綱目錄與右側評論側邊欄)
export type EditorRightSidebarMode = 'inspector' | 'comments';
export const showFormatPanel = signal<boolean>(true); // 右側邊欄是否展開（涵蓋樣式與檢閱器 / 評論）
export const editorRightSidebarMode = signal<EditorRightSidebarMode>('inspector');
export const openRightCommentsSidebar = () => {
  editorRightSidebarMode.value = 'comments';
  showFormatPanel.value = true;
};
export const showOutlineSidebar = signal<boolean>(true); // 左側「大綱目錄」
export const outlineActiveTab = signal<'outline' | 'todo' | 'files' | 'search'>('outline'); // 大綱側邊欄當前分頁
export interface DocFindHighlightState {
  docId: string;
  query: string;
  patternType: 'text' | 'regex';
  caseSensitive: boolean;
  ignoreDiacritics: boolean;
  activeBlockId: string | null;
  activeMatchIndexInBlock: number;
  activeFlatIndex: number;
  totalMatches: number;
  jumpSeq: number;
}
export const docFindState = signal<DocFindHighlightState | null>(null); // 文件內「尋找與取代」同步畫布螢光標記狀態
export const editorLeftSidebarMode = signal<'workspace' | 'document'>('document'); // 文件頁面左下角切換：'workspace' (空間側邊欄) | 'document' (文件側邊欄)
export const showHistoryPanel = signal<boolean>(false); // 版本歷史抽屜
export const showExportModal = signal<boolean>(false); // 導出面板 (Markdown & PDF)
export const showCreateWorkspaceModal = signal<boolean>(false); // 全域「建立新工作區」彈窗
export const showWorkspaceMembersModal = signal<boolean>(false); // 全域「空間成員與 Email 邀請」彈窗
export const showShareModal = signal<boolean>(false); // 全域「文件分享、發佈與匯出」彈窗
export const showWorkspaceSettingsModal = signal<boolean>(false); // 全域「工作區設定」彈窗 (對齊圖 1 浮動視窗)
export const activeBlockIndex = signal<number>(0); // 目前選中的區塊索引，供格式面板套用樣式
export const activeBlockFormat = signal<{
  type: string;
  color?: string;
  bgColor?: string;
  isBold?: boolean;
  isItalic?: boolean;
  isStrike?: boolean;
  align?: 'left' | 'center' | 'right' | 'justify';
  group?: 'page' | 'card';
}>({
  type: 'paragraph',
  group: 'page',
  align: 'left',
});

// 工作區與外觀偏好設定 (對標圖 1, 3, 4)
export type AppTheme = 'system' | 'light' | 'dark';
export type AppIconType = 'classic' | 'dark' | 'colorful' | 'gold' | 'neon';

export const appTheme = signal<AppTheme>(
  (localStorage.getItem('nraft_theme') as AppTheme) || 'light'
);
export const appAccentColor = signal<string>(
  (() => {
    try {
      const saved = localStorage.getItem('nraft_accent_color');
      const migratedFlag = localStorage.getItem('nraft_accent_v2_migrated');
      if (migratedFlag || (saved && ['#ff5e00', '#ff6b2b'].includes(saved.toLowerCase()))) {
        localStorage.removeItem('nraft_accent_v2_migrated');
        localStorage.setItem('nraft_accent_color', '#2eb88a');
        return '#2eb88a';
      }
      return saved || '#2eb88a';
    } catch {
      return '#2eb88a';
    }
  })()
);
export const appIcon = signal<AppIconType>(
  (localStorage.getItem('nraft_app_icon') as AppIconType) || 'classic'
);
export const soundHapticsEnabled = signal<boolean>(
  localStorage.getItem('nraft_sound_haptics') !== 'false'
);
export const soundOnStartup = signal<boolean>(
  localStorage.getItem('nraft_sound_startup') === 'true'
);
export const taskCompletedStyle = signal<'strikethrough' | 'hidden'>(
  (localStorage.getItem('nraft_task_completed') as any) || 'strikethrough'
);
export const dateLinkStyle = signal<'badge' | 'text'>(
  (localStorage.getItem('nraft_date_link') as any) || 'badge'
);
export const calendarWeekStart = signal<'monday' | 'sunday'>(
  (localStorage.getItem('nraft_week_start') as any) || 'sunday'
);
export const calendarDayStart = signal<string>(
  localStorage.getItem('nraft_day_start') || '09:00'
);
export const quickEntryExternal = signal<boolean>(
  localStorage.getItem('nraft_quick_entry_external') === 'true'
);

export const AI_PROVIDER_PRESETS: Record<
  AIProviderType,
  { label: string; baseUrl: string; defaultModel: string; keyHint: string }
> = {
  openrouter: {
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o-mini',
    keyHint: 'sk-or-v1-...',
  },
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    keyHint: 'sk-...',
  },
  gemini: {
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    keyHint: 'AIzaSy...',
  },
  custom: {
    label: '自訂端點',
    baseUrl: '',
    defaultModel: '',
    keyHint: '選填 API Key',
  },
};

export interface AIConfigState {
  aiProvider: AIProviderType;
  aiBaseUrl: string;
  aiKey: string;
  aiModel: string;
  aiTemperature?: number;
  aiMaxTokens?: number;
  aiTopP?: number;
  aiReasoningEffort?: '' | 'low' | 'medium' | 'high';
  aiSystemPrompt?: string;
}

export function inferAIProvider(raw?: Partial<AIConfigState | WorkspaceSettings>): AIProviderType {
  if (raw?.aiProvider) return raw.aiProvider;
  const key = (raw?.aiKey || '').trim();
  const url = (raw?.aiBaseUrl || '').trim().toLowerCase();
  if (url.includes('openrouter.ai') || key.startsWith('sk-or-')) return 'openrouter';
  if (key.startsWith('AIza') || url.includes('googleapis.com')) return 'gemini';
  if (url && !url.includes('api.openai.com')) return 'custom';
  if (key || url.includes('api.openai.com')) return 'openai';
  return 'openrouter';
}

export function normalizeAiConfig(raw?: Partial<AIConfigState | WorkspaceSettings> | null): AIConfigState {
  const provider = inferAIProvider(raw || undefined);
  return {
    aiProvider: provider,
    aiBaseUrl: (raw?.aiBaseUrl || '').trim(),
    aiKey: (raw?.aiKey || '').trim(),
    aiModel: (raw?.aiModel || '').trim(),
    aiTemperature:
      typeof raw?.aiTemperature === 'number' && Number.isFinite(raw.aiTemperature)
        ? Math.min(2, Math.max(0, raw.aiTemperature))
        : undefined,
    aiMaxTokens:
      typeof raw?.aiMaxTokens === 'number' && Number.isFinite(raw.aiMaxTokens) && raw.aiMaxTokens > 0
        ? Math.round(raw.aiMaxTokens)
        : undefined,
    aiTopP:
      typeof raw?.aiTopP === 'number' && Number.isFinite(raw.aiTopP)
        ? Math.min(1, Math.max(0, raw.aiTopP))
        : undefined,
    aiReasoningEffort: raw?.aiReasoningEffort || '',
    aiSystemPrompt: (raw?.aiSystemPrompt || '').trim() || undefined,
  };
}

export const aiCustomConfig = signal<AIConfigState>(
  (() => {
    try {
      const saved = localStorage.getItem('nraft_ai_config');
      return saved ? normalizeAiConfig(JSON.parse(saved)) : normalizeAiConfig({});
    } catch {
      return normalizeAiConfig({});
    }
  })()
);

export function saveAiCustomConfig(next: Partial<AIConfigState>): AIConfigState {
  const normalized = normalizeAiConfig(next);
  aiCustomConfig.value = normalized;
  try {
    localStorage.setItem('nraft_ai_config', JSON.stringify(normalized));
  } catch {
    // ignore
  }
  return normalized;
}

export const aiAvailableModels = signal<AIModelOption[]>([]);
export const aiModelsLoading = signal<boolean>(false);
export const aiModelsError = signal<string>('');
export const settingsTargetMenu = signal<string | null>(null);

export const NRAFT_ACCENT_COLORS = {
  blue: '#2080f0',
  pink: '#e11d48',
  green: '#10b981',
  purple: '#8b5cf6',
  yellow: '#f59e0b',
  gray: '#71717a',
} as const;

export type NraftAccentHue = keyof typeof NRAFT_ACCENT_COLORS;

export const applyThemeAndAccent = (theme: AppTheme, accent: string) => {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.setAttribute('data-theme', theme);
  let isDark = false;
  if (theme === 'dark') {
    isDark = true;
  } else if (theme === 'light') {
    isDark = false;
  } else {
    isDark =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  root.setAttribute('data-resolved-theme', isDark ? 'dark' : 'light');
  root.classList.toggle('dark-theme', isDark);
  root.classList.toggle('light-theme', !isDark);
  if (document.body) {
    document.body.classList.toggle('dark-theme', isDark);
    document.body.classList.toggle('light-theme', !isDark);
  }

  // 解析 6 種 Accent Hue
  let matchedAccent: NraftAccentHue = 'blue';
  const cleanAccent = accent.toLowerCase().trim();
  if (cleanAccent in NRAFT_ACCENT_COLORS) {
    matchedAccent = cleanAccent as NraftAccentHue;
  } else {
    const entry = Object.entries(NRAFT_ACCENT_COLORS).find(([_, hex]) => hex.toLowerCase() === cleanAccent);
    if (entry) {
      matchedAccent = entry[0] as NraftAccentHue;
    } else if (cleanAccent.includes('green') || cleanAccent === '#2eb88a') {
      matchedAccent = 'green';
    } else if (cleanAccent.includes('pink') || cleanAccent.includes('rose') || cleanAccent === '#e11d48') {
      matchedAccent = 'pink';
    } else if (cleanAccent.includes('purple')) {
      matchedAccent = 'purple';
    } else if (cleanAccent.includes('yellow') || cleanAccent.includes('amber')) {
      matchedAccent = 'yellow';
    } else if (cleanAccent.includes('gray') || cleanAccent.includes('grey')) {
      matchedAccent = 'gray';
    }
  }

  root.setAttribute('data-accent', matchedAccent);
  root.style.setProperty('--nui-accent', accent);
  root.style.setProperty('--nui-accent-color', accent);
  root.style.setProperty('--accent-color', accent);
};

// 全域收藏文件響應式狀態 (雙向同步 localStorage['nraft_starred_docs']，驅動右鍵選單 / 卡片星標 / 側邊欄 / 手機首頁)
export const STARRED_STORAGE_KEY = 'nraft_starred_docs';

function readStarredFromStorage(): Record<string, boolean> {
  try {
    const saved = localStorage.getItem(STARRED_STORAGE_KEY);
    if (!saved) return { 'doc-0': true };
    const parsed = JSON.parse(saved);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
    return { 'doc-0': true };
  } catch {
    return { 'doc-0': true };
  }
}

export const starredDocsMap = signal<Record<string, boolean>>(readStarredFromStorage());

export const syncStarredDocsFromStorage = (): void => {
  starredDocsMap.value = readStarredFromStorage();
};

export const toggleStarredDoc = (docId: string): boolean => {
  const latest = readStarredFromStorage();
  const nextStarred = !latest[docId];
  const updated: Record<string, boolean> = { ...latest };
  if (nextStarred) {
    updated[docId] = true;
  } else {
    delete updated[docId];
  }
  starredDocsMap.value = updated;
  try {
    localStorage.setItem(STARRED_STORAGE_KEY, JSON.stringify(updated));
  } catch {
    // 忽略隱私模式或儲存空間限制
  }
  return nextStarred;
};

export interface MoveDocModalState {
  isOpen: boolean;
  docId: string;
  docTitle: string;
  sourceWorkspaceId: string;
  currentFolderId?: string;
}

export const moveDocModalState = signal<MoveDocModalState | null>(null);

// 手機端原廠階層導航狀態 (對應圖 1 首頁、圖 2 資料夾卡片頁、圖 3 所有文件卡片頁)
export type MobileExplorerViewType = 'home' | 'all' | 'folder';
export const mobileExplorerView = signal<MobileExplorerViewType>('home');

// RWD 視窗狀態與響應式斷點系統
export * from './responsive';



