import { signal } from '@preact/signals';
import type { AIModelOption, AIProviderType, WorkspaceSettings } from '../types';
import {
  BREAKPOINTS,
  isInitialTabletDown,
  registerViewportChangeHandler,
} from './responsive';

export type ActiveView = 'editor' | 'graph' | 'mindmap' | 'explorer' | 'folders' | 'settings' | 'tasks' | 'calendar' | 'shared' | 'plugin';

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
  type: 'all' | 'folders' | 'doc' | 'settings' | 'graph' | 'mindmap' | 'tasks' | 'calendar' | 'shared' | 'plugin';
  docId?: string;
  workspaceId?: string;
  folderId?: string;
  pluginId?: string;
  closable?: boolean;
}

const INITIAL_TABLET_DOWN = isInitialTabletDown();

export const activeView = signal<ActiveView>('explorer'); // 預設為卡片視圖
export const activePluginId = signal<string | null>(null);
export const sidebarCollapsed = signal<boolean>(INITIAL_TABLET_DOWN);
export const showAISidebar = signal<boolean>(false);
export const isSharedDocView = signal<boolean>(false);

// 側邊欄可伸縮寬度管理 (不持久化至 localStorage，重整頁面或切換頁面即自動恢復默認寬度)
export const DEFAULT_LEFT_SIDEBAR_WIDTH = 280;
export const DESKTOP_SIDEBAR_RAIL_WIDTH = 68;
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

export const MIN_MAIN_CONTENT_WIDTH = 360;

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

  // 依據目前視口與另一側已展開側欄寬度動態夾緊上限，確保主工作區至少保留 360px
  const getDynamicMaxWidth = (): number => {
    if (typeof window === 'undefined' || !Number.isFinite(window.innerWidth) || window.innerWidth <= 0) {
      return maxWidth;
    }
    if (window.innerWidth < BREAKPOINTS.DESKTOP_MIN) {
      return Math.max(minWidth, Math.min(maxWidth, Math.floor(window.innerWidth - 48)));
    }

    const leftOccupied = sidebarCollapsed.value
      ? (isSharedDocView.value ? 0 : DESKTOP_SIDEBAR_RAIL_WIDTH)
      : leftSidebarWidth.value;
    const inspectorOccupied =
      activeView.value === 'editor' && showFormatPanel.value && !isSharedDocView.value
        ? inspectorSidebarWidth.value
        : 0;
    const aiOccupied =
      showAISidebar.value && !isSharedDocView.value
        ? aiSidebarWidth.value
        : 0;

    let otherOccupiedWidth = 0;
    if (targetSignal === leftSidebarWidth) {
      otherOccupiedWidth = inspectorOccupied + aiOccupied;
    } else if (targetSignal === inspectorSidebarWidth) {
      otherOccupiedWidth = leftOccupied + aiOccupied;
    } else if (targetSignal === aiSidebarWidth) {
      otherOccupiedWidth = leftOccupied + inspectorOccupied;
    } else if (panelSide === 'left') {
      otherOccupiedWidth = inspectorOccupied + aiOccupied;
    } else {
      otherOccupiedWidth = leftOccupied;
    }

    const availableForTarget = window.innerWidth - otherOccupiedWidth - MIN_MAIN_CONTENT_WIDTH;
    return Math.max(minWidth, Math.min(maxWidth, Math.floor(availableForTarget)));
  };

  const onMouseMove = (moveEvent: MouseEvent) => {
    const deltaX = moveEvent.clientX - startX;
    const rawNext = panelSide === 'left' ? startWidth + deltaX : startWidth - deltaX;
    const effectiveMaxWidth = getDynamicMaxWidth();
    const clamped = Math.max(minWidth, Math.min(effectiveMaxWidth, Math.round(rawNext)));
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
export const removeWorkspaceTags = (tags: string[]) => {
  const cleanSet = new Set(
    (tags || [])
      .map((t) => (typeof t === 'string' ? t.trim().replace(/^#+/, '') : ''))
      .filter(Boolean)
  );
  if (cleanSet.size === 0) return;
  const current = customWorkspaceTags.value;
  const next = current.filter((t) => !cleanSet.has((t || '').trim().replace(/^#+/, '')));
  if (next.length === current.length) return;
  customWorkspaceTags.value = next;
  try {
    localStorage.setItem('nraft_workspace_tags', JSON.stringify(next));
  } catch {
    // ignore
  }
};
export const removeWorkspaceTag = (tag: string) => {
  removeWorkspaceTags([tag]);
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
export const showFormatPanel = signal<boolean>(!INITIAL_TABLET_DOWN); // 右側邊欄是否展開（涵蓋樣式與檢閱器 / 評論）
export const editorRightSidebarMode = signal<EditorRightSidebarMode>('inspector');
export const openRightCommentsSidebar = () => {
  editorRightSidebarMode.value = 'comments';
  showFormatPanel.value = true;
};

// 單向訂閱 responsive.ts 視口切換事件：切入平板／手機或首次於小屏同步時，統一收合左右與 AI 側欄避免初始抽屜遮罩
registerViewportChangeHandler((payload) => {
  const shouldCollapseOnInitialSync =
    Boolean(payload.isInitialSync) &&
    (payload.width < BREAKPOINTS.TABLET_MIN ||
      (Boolean(payload.isFirstViewportSync) && payload.width < BREAKPOINTS.DESKTOP_MIN));
  if (payload.crossedIntoTabletDown || payload.crossedIntoMobile || shouldCollapseOnInitialSync) {
    sidebarCollapsed.value = true;
    showFormatPanel.value = false;
    showAISidebar.value = false;
  }
});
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

export const DEFAULT_ACCENT_COLOR = '#0b57d0';

export const NRAFT_ACCENT_COLORS = {
  blue: '#2080f0',
  pink: '#e11d48',
  green: '#10b981',
  purple: '#8b5cf6',
  yellow: '#f59e0b',
  gray: '#71717a',
} as const;

export type NraftAccentHue = keyof typeof NRAFT_ACCENT_COLORS;

const ACCENT_PRESET_LOOKUP: Record<string, NraftAccentHue> = {
  blue: 'blue',
  '#0b57d0': 'blue',
  '#2080f0': 'blue',
  '#2e6de9': 'blue',
  '#71b2ff': 'blue',
  '#a8c7fa': 'blue',
  green: 'green',
  '#2eb88a': 'green',
  '#10b981': 'green',
  '#146c2e': 'green',
  pink: 'pink',
  rose: 'pink',
  '#e11d48': 'pink',
  '#b3265a': 'pink',
  purple: 'purple',
  '#8b5cf6': 'purple',
  '#6750a4': 'purple',
  yellow: 'yellow',
  amber: 'yellow',
  '#f59e0b': 'yellow',
  '#945700': 'yellow',
  gray: 'gray',
  grey: 'gray',
  '#71717a': 'gray',
  '#444746': 'gray',
};

const SAFE_HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

export const mapAccentColorToName = (accent: string): NraftAccentHue | null => {
  if (typeof accent !== 'string') return null;
  const cleanAccent = accent.toLowerCase().trim();
  if (!cleanAccent) return null;
  return ACCENT_PRESET_LOOKUP[cleanAccent] ?? null;
};

function normalizeStoredAccent(raw: string | null | undefined): string {
  const clean = typeof raw === 'string' ? raw.trim() : '';
  if (!clean) return DEFAULT_ACCENT_COLOR;
  if (mapAccentColorToName(clean) || SAFE_HEX_COLOR_RE.test(clean)) {
    return clean;
  }
  return DEFAULT_ACCENT_COLOR;
}

function parseStoredTheme(raw: string | null | undefined): AppTheme {
  if (raw === 'system' || raw === 'light' || raw === 'dark') {
    return raw;
  }
  return 'light';
}

function readInitialTheme(): AppTheme {
  try {
    if (typeof localStorage === 'undefined') return 'light';
    return parseStoredTheme(localStorage.getItem('nraft_theme'));
  } catch {
    return 'light';
  }
}

function readInitialAccentColor(): string {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_ACCENT_COLOR;
    const saved = localStorage.getItem('nraft_accent_color') || localStorage.getItem('nraft_accent');
    const migratedFlag = localStorage.getItem('nraft_accent_v2_migrated');
    if (migratedFlag || (saved && ['#ff5e00', '#ff6b2b'].includes(saved.toLowerCase()))) {
      localStorage.removeItem('nraft_accent_v2_migrated');
      localStorage.setItem('nraft_accent_color', DEFAULT_ACCENT_COLOR);
      return DEFAULT_ACCENT_COLOR;
    }
    return normalizeStoredAccent(saved);
  } catch {
    return DEFAULT_ACCENT_COLOR;
  }
}

export const appTheme = signal<AppTheme>(readInitialTheme());
export const appAccentColor = signal<string>(readInitialAccentColor());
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

const INLINE_ACCENT_CSS_PROPS = [
  '--nui-accent',
  '--nui-accent-color',
  '--accent-color',
  '--gm-primary',
  '--gm-primary-container',
  '--gm-on-primary-container',
] as const;

function clearInlineAccentProperties(root: HTMLElement): void {
  for (const prop of INLINE_ACCENT_CSS_PROPS) {
    root.style.removeProperty(prop);
  }
}

export const applyThemeAndAccent = (theme: AppTheme, accent: string) => {
  if (typeof document === 'undefined') return;
  const normalizedTheme = parseStoredTheme(theme);
  const root = document.documentElement;
  root.setAttribute('data-theme', normalizedTheme);
  let isDark = false;
  if (normalizedTheme === 'dark') {
    isDark = true;
  } else if (normalizedTheme === 'light') {
    isDark = false;
  } else {
    isDark =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  const resolvedTheme: 'dark' | 'light' = isDark ? 'dark' : 'light';
  root.setAttribute('data-resolved-theme', resolvedTheme);
  root.style.colorScheme = resolvedTheme;
  root.classList.toggle('dark-theme', isDark);
  root.classList.toggle('light-theme', !isDark);
  if (document.body) {
    document.body.classList.toggle('dark-theme', isDark);
    document.body.classList.toggle('light-theme', !isDark);
  }

  // 同步 <meta name="color-scheme">（system 模式為 'light dark'，顯式模式為 resolvedTheme）
  let colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
  if (!colorSchemeMeta && document.head) {
    colorSchemeMeta = document.createElement('meta');
    colorSchemeMeta.setAttribute('name', 'color-scheme');
    document.head.appendChild(colorSchemeMeta);
  }
  if (colorSchemeMeta) {
    colorSchemeMeta.setAttribute(
      'content',
      normalizedTheme === 'system' ? 'light dark' : resolvedTheme
    );
  }

  // 同步 <meta name="theme-color">（對齊 Gemini 外殼色，確保行動瀏覽器狀態列與安全區即時同步）
  let themeColorMeta = document.querySelector('meta[name="theme-color"]');
  if (!themeColorMeta && document.head) {
    themeColorMeta = document.createElement('meta');
    themeColorMeta.setAttribute('name', 'theme-color');
    document.head.appendChild(themeColorMeta);
  }
  if (themeColorMeta) {
    themeColorMeta.setAttribute('content', isDark ? '#1E1F20' : '#F0F4F9');
  }

  // 命中 6 組預設強調色時清除 inline 覆寫，讓 CSS [data-accent][data-resolved-theme="dark"] 雙態色票正常生效
  const matchedAccent = mapAccentColorToName(accent);
  if (matchedAccent) {
    root.setAttribute('data-accent', matchedAccent);
    clearInlineAccentProperties(root);
    return;
  }

  // 非預設自訂色：嚴格驗證 hex 格式防止 CSS 注入，套用 custom inline 變數
  const cleanAccent = typeof accent === 'string' ? accent.trim() : '';
  if (SAFE_HEX_COLOR_RE.test(cleanAccent)) {
    root.setAttribute('data-accent', 'custom');
    clearInlineAccentProperties(root);
    root.style.setProperty('--gm-primary', cleanAccent);
    root.style.setProperty('--nui-accent', cleanAccent);
    root.style.setProperty('--nui-accent-color', cleanAccent);
    root.style.setProperty('--accent-color', cleanAccent);
    return;
  }

  // 非法或空白色碼安全降級回預設 blue
  root.setAttribute('data-accent', 'blue');
  clearInlineAccentProperties(root);
};

// 跨分頁同步 localStorage['nraft_theme'] / ['nraft_accent_color'] / ['nraft_accent']
const THEME_STORAGE_SYNC_KEY = '__nraft_theme_storage_sync_handler__';
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  const winRecord = window as unknown as Record<string, ((e: StorageEvent) => void) | undefined>;
  const prevHandler = winRecord[THEME_STORAGE_SYNC_KEY];
  if (prevHandler) {
    window.removeEventListener('storage', prevHandler);
  }
  const handleThemeStorageSync = (e: StorageEvent) => {
    if (e.key === null) {
      appTheme.value = 'light';
      appAccentColor.value = DEFAULT_ACCENT_COLOR;
      applyThemeAndAccent(appTheme.value, appAccentColor.value);
      return;
    }
    if (e.key === 'nraft_theme') {
      const nextTheme = parseStoredTheme(e.newValue);
      appTheme.value = nextTheme;
      applyThemeAndAccent(nextTheme, appAccentColor.value);
      return;
    }
    if (e.key === 'nraft_accent_color' || e.key === 'nraft_accent') {
      const nextAccent = normalizeStoredAccent(e.newValue);
      appAccentColor.value = nextAccent;
      applyThemeAndAccent(appTheme.value, nextAccent);
    }
  };
  winRecord[THEME_STORAGE_SYNC_KEY] = handleThemeStorageSync;
  window.addEventListener('storage', handleThemeStorageSync);
}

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



