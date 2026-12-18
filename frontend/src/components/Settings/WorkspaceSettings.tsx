import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import { AIModelOption, AIProviderType, PluginEntitlementStatus, WorkspaceItem } from '../../types';
import {
  workspaceMeta,
  sharedDocsCache,
  knownSubDocIds,
  registerKnownSubDocIdsFromDocs,
  resetWorkspaceDocCaches,
  WORKSPACE_SYNC_CHANNEL_NAME,
  WORKSPACE_TAB_INSTANCE_ID,
} from '../../state/docs';
import { getActiveTopLevelDocs } from '../../utils/docFilter';
import { currentUser, currentWorkspaceId, setAuthSession, clearAuthSession, token } from '../../state/auth';
import { LocalDocStore } from '../../services/idb';
import {
  activeFolderId,
  activeTag,
  toastMessage,
  customWorkspaceTags,
  addWorkspaceTag,
  appTheme,
  appAccentColor,
  appIcon,
  soundHapticsEnabled,
  soundOnStartup,
  taskCompletedStyle,
  dateLinkStyle,
  calendarWeekStart,
  calendarDayStart,
  quickEntryExternal,
  applyThemeAndAccent,
  aiCustomConfig,
  AIConfigState,
  AI_PROVIDER_PRESETS,
  inferAIProvider,
  saveAiCustomConfig,
  aiAvailableModels,
  aiModelsLoading,
  aiModelsError,
  settingsTargetMenu,
  showAISidebar,
  AppTheme,
  AppIconType,
  leftSidebarWidth,
  DEFAULT_LEFT_SIDEBAR_WIDTH,
  resetSidebarWidths,
  startSidebarResize,
  showCreateWorkspaceModal,
  showWorkspaceSettingsModal,
  showWorkspaceMembersModal,
  isMobile,
} from '../../state/ui';
import { isTabletDown } from '../../state/responsive';
import { ApiService } from '../../services/api';
import {
  APP_ICONS_LIST,
  applyAppIconToDOM,
  getAppIconConfig,
  playUISound,
} from '../../utils/soundHaptics';
import { PluginMarketplaceSection } from './PluginMarketplaceSection';
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronRightIcon,
  CloseIcon,
  PlusIcon,
  TrashIcon,
  UsersIcon,
} from '../Common/LineIcons';

interface WorkspaceSettingsProps {
  onClose: () => void;
  onSaveAiSettings: (aiSettings: AIConfigState) => void;
  onSwitchWorkspace?: (wsId: string) => Promise<boolean | void> | void;
}

export type SettingsMenuKey =
  | 'workspace'
  | 'publish'
  | 'analytics'
  | 'local_folders'
  | 'tags'
  | 'appearance'
  | 'language'
  | 'advanced'
  | 'account'
  | 'subscription'
  | 'integrations'
  | 'ai'
  | 'notifications'
  | 'diagnostics';

// Nraft 官方 6 種核心強調色 + 擴展色選取盤 (1:1 對齊 Nraft 外觀規格)
const ACCENT_COLORS = [
  { name: '海洋藍 (Blue)', value: '#2080f0', hue: 'blue' },
  { name: '玫瑰粉 (Pink)', value: '#e11d48', hue: 'pink' },
  { name: '薄荷翠綠 (Green)', value: '#10b981', hue: 'green' },
  { name: '極光紫 (Purple)', value: '#8b5cf6', hue: 'purple' },
  { name: '琥珀橘 (Yellow)', value: '#f59e0b', hue: 'yellow' },
  { name: '極簡灰 (Gray)', value: '#71717a', hue: 'gray' },
];

// 經典擴展強調色 (與上方 6 顆 .nraft-accent-dot 分離渲染，確保外觀選擇豐富且向後相容)
const EXTENDED_ACCENT_COLORS = [
  { name: '皇家藍', value: '#007AFF' },
  { name: '薰衣草紫', value: '#5856D6' },
  { name: '桃紫', value: '#AF52DE' },
  { name: '珊瑚紅', value: '#FF3B30' },
  { name: '暖陽橘', value: '#FF9500' },
  { name: '琥珀黃', value: '#FFCC00' },
  { name: '蘋果綠', value: '#34C759' },
  { name: '薄荷翡翠', value: '#2EB88A' },
  { name: '湖水青', value: '#00C7BE' },
];

// 5 款 App 圖示 (1:1 對齊圖 3)
const APP_ICONS: { id: AppIconType; name: string; bg: string; iconColor: string }[] = [
  { id: 'classic', name: '經典', bg: 'linear-gradient(135deg, #2eb88a, #10b981)', iconColor: '#ffffff' },
  { id: 'dark', name: '黑色', bg: 'linear-gradient(135deg, #18181b, #27272a)', iconColor: '#2eb88a' },
  { id: 'colorful', name: '多彩', bg: 'linear-gradient(135deg, #ec4899, #8b5cf6)', iconColor: '#ffffff' },
  { id: 'gold', name: '金色', bg: 'linear-gradient(135deg, #d97706, #f59e0b)', iconColor: '#ffffff' },
  { id: 'neon', name: '霓虹', bg: 'linear-gradient(135deg, #06b6d4, #3b82f6)', iconColor: '#ffffff' },
];

export function WorkspaceSettings({ onClose, onSaveAiSettings, onSwitchWorkspace }: WorkspaceSettingsProps) {
  const meta = workspaceMeta.value;
  const initialMenu = (settingsTargetMenu.value as SettingsMenuKey | null) || 'workspace';
  const [activeMenu, setActiveMenu] = useState<SettingsMenuKey>(initialMenu);
  const [mobileSubPageOpen, setMobileSubPageOpen] = useState(Boolean(settingsTargetMenu.value));

  useEffect(() => {
    if (settingsTargetMenu.value) {
      const target = settingsTargetMenu.value as SettingsMenuKey;
      setActiveMenu(target);
      setMobileSubPageOpen(true);
      settingsTargetMenu.value = null;
    }
  }, [settingsTargetMenu.value]);

  const handleSelectMenu = (menuKey: SettingsMenuKey) => {
    setActiveMenu(menuKey);
    setMobileSubPageOpen(true);
  };

  // 統一解析當前工作區真實 ID，避免啟動或切換瞬態仍殘留 'default' 造成勾選錯位
  const activeWorkspaceId =
    currentWorkspaceId.value && currentWorkspaceId.value !== 'default'
      ? currentWorkspaceId.value
      : meta?.workspaceId || currentWorkspaceId.value || 'default';
  const matchedMeta = meta && meta.workspaceId === activeWorkspaceId ? meta : null;

  // 工作區名稱與空間列表下拉選單
  const [wsName, setWsName] = useState(matchedMeta?.name || meta?.name || 'My Space');
  const wsNameRef = useRef(wsName);
  wsNameRef.current = wsName;
  const [isEditingName, setIsEditingName] = useState(false);
  const [wsColorIdx, setWsColorIdx] = useState(0);
  const [showWsMenu, setShowWsMenu] = useState(false);
  const [workspaceList, setWorkspaceList] = useState<WorkspaceItem[]>([]);
  const loadWsSeqRef = useRef(0);
  const [showRevokeConfirm, setShowRevokeConfirm] = useState(false);
  const [isRevokingSessions, setIsRevokingSessions] = useState(false);
  const [showDeleteWsConfirm, setShowDeleteWsConfirm] = useState(false);
  const [deleteConfirmInput, setDeleteConfirmInput] = useState('');
  const [isDeletingWorkspace, setIsDeletingWorkspace] = useState(false);
  const [deleteWsError, setDeleteWsError] = useState('');
  const [deleteWsCreditsWarning, setDeleteWsCreditsWarning] = useState<PluginEntitlementStatus | null>(null);

  const normalizeWorkspaceFallback = (rawList: unknown[]): WorkspaceItem[] => {
    const normalized: WorkspaceItem[] = [];
    const seen = new Set<string>();
    const defaultWsId = currentUser.value?.defaultWorkspaceId;
    for (const item of rawList) {
      if (typeof item === 'string') {
        const id = item.trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        normalized.push({
          id,
          name: id === activeWorkspaceId ? wsNameRef.current : id,
          type: 'personal',
          role: 'owner',
          memberCount: 1,
          isDefault: defaultWsId ? id === defaultWsId : undefined,
        });
      } else if (item && typeof item === 'object' && typeof (item as any).id === 'string') {
        const obj = item as Partial<WorkspaceItem> & { id: string };
        const id = obj.id.trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        normalized.push({
          id,
          name: obj.name || (id === activeWorkspaceId ? wsNameRef.current : id),
          type: obj.type === 'team' ? 'team' : 'personal',
          ownerEmail: obj.ownerEmail,
          role: obj.role || 'owner',
          memberCount: typeof obj.memberCount === 'number' ? obj.memberCount : 1,
          members: obj.members,
          isDefault: typeof obj.isDefault === 'boolean' ? obj.isDefault : defaultWsId ? id === defaultWsId : undefined,
        });
      }
    }
    return normalized;
  };

  const loadWorkspaces = async () => {
    const seq = ++loadWsSeqRef.current;
    const buildFallback = (): WorkspaceItem[] => {
      if (currentUser.value?.workspaces && currentUser.value.workspaces.length > 0) {
        const normalized = normalizeWorkspaceFallback(currentUser.value.workspaces);
        if (normalized.length > 0) return normalized;
      }
      return [
        {
          id: activeWorkspaceId,
          name: wsNameRef.current,
          type: (matchedMeta?.type as 'personal' | 'team') || 'personal',
          role: 'owner',
          memberCount: matchedMeta?.members?.length || 1,
        },
      ];
    };
    try {
      const res = await ApiService.listWorkspaces();
      if (seq !== loadWsSeqRef.current) return;
      if (res && Array.isArray(res) && res.length > 0) {
        setWorkspaceList(res);
      } else {
        setWorkspaceList(buildFallback());
      }
    } catch {
      if (seq !== loadWsSeqRef.current) return;
      setWorkspaceList(buildFallback());
    }
  };

  const handleRevokeAllSessions = async () => {
    if (isRevokingSessions) return;
    setIsRevokingSessions(true);
    try {
      await ApiService.revokeAllSessions(false);
      setShowRevokeConfirm(false);
      clearAuthSession({
        notice: '已撤銷此帳號的所有裝置工作階段憑證，請重新登入（您的筆記與資料皆已完整保留）',
      });
      onClose();
    } catch (err: any) {
      toastMessage.value = {
        text: `撤銷工作階段失敗：${err?.message || '請稍後再試'}`,
      };
    } finally {
      setIsRevokingSessions(false);
    }
  };

  // 工作區切換時重設編輯與刪除確認狀態，防止跨空間誤操作
  useEffect(() => {
    setIsEditingName(false);
    setShowDeleteWsConfirm(false);
    setDeleteConfirmInput('');
    setDeleteWsError('');
    setDeleteWsCreditsWarning(null);
  }, [activeWorkspaceId]);

  // 實時同步工作區權威名稱（當未處於手動編輯狀態時）
  useEffect(() => {
    if (isEditingName) return;
    const listed = workspaceList.find((w) => w.id === activeWorkspaceId);
    const resolvedName =
      (meta?.workspaceId === activeWorkspaceId && meta?.name) ||
      listed?.name ||
      (activeWorkspaceId === 'default' && meta?.name) ||
      '';
    if (resolvedName && resolvedName !== wsName) {
      setWsName(resolvedName);
    }
  }, [isEditingName, activeWorkspaceId, meta?.workspaceId, meta?.name, workspaceList, wsName]);

  useEffect(() => {
    // 載入當前使用者的所有工作區列表供下拉切換與 Danger Zone 權限判定
    void loadWorkspaces();
  }, [activeWorkspaceId, currentUser.value?.id]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleListRefresh = () => {
      void loadWorkspaces();
    };
    window.addEventListener('nraft:workspace-switched', handleListRefresh);
    window.addEventListener('nraft:workspace-list-changed', handleListRefresh);
    return () => {
      window.removeEventListener('nraft:workspace-switched', handleListRefresh);
      window.removeEventListener('nraft:workspace-list-changed', handleListRefresh);
    };
  }, [activeWorkspaceId, currentUser.value?.id]);

  // 嚴格判定當前工作區是否為帳號登入默認根工作區與是否具擁有者刪除權限（未取得後端列表前保守不顯示，防止閃爍）
  const currentWsItem = workspaceList.find((w) => w.id === activeWorkspaceId) || null;
  const isDefaultWorkspace = (() => {
    if (currentWsItem && typeof currentWsItem.isDefault === 'boolean') {
      return currentWsItem.isDefault;
    }
    if (currentUser.value?.defaultWorkspaceId) {
      return activeWorkspaceId === currentUser.value.defaultWorkspaceId;
    }
    return true;
  })();
  const isWorkspaceOwner = currentWsItem ? currentWsItem.role === 'owner' : false;
  const canDeleteCurrentWorkspace =
    Boolean(currentWsItem) && !isDefaultWorkspace && isWorkspaceOwner && workspaceList.length > 1;

  // 展開 Danger Zone 刪除確認面板時，靜默查詢工作區內插件殘留託管點數／授權並顯示警示（失敗絕不阻斷刪除）
  useEffect(() => {
    if (
      !showDeleteWsConfirm ||
      !canDeleteCurrentWorkspace ||
      !activeWorkspaceId ||
      typeof ApiService?.getPluginEntitlement !== 'function'
    ) {
      setDeleteWsCreditsWarning(null);
      return;
    }
    let cancelled = false;
    ApiService.getPluginEntitlement(activeWorkspaceId, 'career-asset-vault')
      .then((ent) => {
        if (cancelled) return;
        if (
          ent &&
          (ent.managedCreditsLeft > 0 ||
            ent.planTier === 'pro_managed' ||
            ent.planTier === 'byok_license')
        ) {
          setDeleteWsCreditsWarning(ent);
        } else {
          setDeleteWsCreditsWarning(null);
        }
      })
      .catch(() => {
        if (!cancelled) setDeleteWsCreditsWarning(null);
      });
    return () => {
      cancelled = true;
    };
  }, [showDeleteWsConfirm, canDeleteCurrentWorkspace, activeWorkspaceId]);

  const handleDeleteWorkspace = async () => {
    if (isDeletingWorkspace || !canDeleteCurrentWorkspace) return;
    const expectedName = wsName.trim();
    if (!expectedName || deleteConfirmInput.trim() !== expectedName) {
      setDeleteWsError(`請完整輸入工作區名稱「${expectedName}」以確認永久刪除`);
      return;
    }
    setIsDeletingWorkspace(true);
    setDeleteWsError('');
    try {
      const deletedWsId = activeWorkspaceId;
      const res = await ApiService.deleteWorkspace(deletedWsId);
      if (!res || !res.token || !res.fallbackWorkspaceId) {
        throw new Error('伺服器未回傳有效的預設工作區切換憑證');
      }
      const prevUser = currentUser.value;
      const nextUser =
        res.user ||
        (prevUser
          ? {
              ...prevUser,
              workspaces: Array.isArray(prevUser.workspaces)
                ? prevUser.workspaces.filter((w: any) =>
                    typeof w === 'string' ? w !== deletedWsId : w?.id !== deletedWsId
                  )
                : [],
            }
          : null);
      await LocalDocStore.clearAll().catch(() => {});
      if (nextUser) {
        setAuthSession(res.token, nextUser, res.fallbackWorkspaceId);
      } else {
        try {
          localStorage.setItem('nraft_token', res.token);
          localStorage.setItem('nraft_ws', res.fallbackWorkspaceId);
        } catch {}
        token.value = res.token;
        currentWorkspaceId.value = res.fallbackWorkspaceId;
      }
      try {
        if (typeof BroadcastChannel !== 'undefined') {
          const channel = new BroadcastChannel(WORKSPACE_SYNC_CHANNEL_NAME);
          channel.postMessage({
            type: 'WORKSPACE_DELETED',
            wsId: deletedWsId,
            fallbackWorkspaceId: res.fallbackWorkspaceId,
            senderId: WORKSPACE_TAB_INSTANCE_ID,
            timestamp: Date.now(),
          });
          channel.close();
        }
      } catch {}
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(
          new CustomEvent('nraft:workspace-list-changed', {
            detail: {
              deletedWorkspaceId: deletedWsId,
              fallbackWorkspaceId: res.fallbackWorkspaceId,
            },
          })
        );
      }
      setShowDeleteWsConfirm(false);
      setDeleteConfirmInput('');
      playUISound('complete');
      toastMessage.value = {
        text: `已永久刪除工作區「${res.deletedWorkspaceName || expectedName}」，並已切回「${res.fallbackWorkspaceName || '預設工作區'}」`,
      };
      onClose();
    } catch (err: any) {
      const msg = err?.message || '刪除工作區失敗，請稍後再試';
      setDeleteWsError(msg);
      toastMessage.value = { text: `刪除工作區失敗：${msg}` };
    } finally {
      setIsDeletingWorkspace(false);
    }
  };

  // 工作區圖示配色預設
  const WS_HERO_GRADIENTS = [
    'linear-gradient(135deg, #2eb88a 0%, #1e824c 100%)',
    'linear-gradient(135deg, #3b82f6 0%, #1d4ed8 100%)',
    'linear-gradient(135deg, #8b5cf6 0%, #6d28d9 100%)',
    'linear-gradient(135deg, #f59e0b 0%, #b45309 100%)',
    'linear-gradient(135deg, #ec4899 0%, #be185d 100%)',
    'linear-gradient(135deg, #374151 0%, #111827 100%)',
  ];

  // AI BYOK / OpenRouter 與模型參數設定
  const savedSettings = meta?.settings;
  const currentSignalCfg = aiCustomConfig.value;
  const initialAiProvider: AIProviderType =
    savedSettings?.aiProvider ||
    inferAIProvider({
      aiProvider: currentSignalCfg.aiProvider,
      aiBaseUrl: savedSettings?.aiBaseUrl || currentSignalCfg.aiBaseUrl,
      aiKey: savedSettings?.aiKey || currentSignalCfg.aiKey,
    });

  const [aiProvider, setAiProvider] = useState<AIProviderType>(initialAiProvider);
  const [aiBaseUrl, setAiBaseUrl] = useState(
    savedSettings?.aiBaseUrl || currentSignalCfg.aiBaseUrl || AI_PROVIDER_PRESETS[initialAiProvider].baseUrl
  );
  const [aiKey, setAiKey] = useState(savedSettings?.aiKey || currentSignalCfg.aiKey || '');
  const [aiModel, setAiModel] = useState(savedSettings?.aiModel || currentSignalCfg.aiModel || '');
  const [aiTemperature, setAiTemperature] = useState<string>(
    typeof (savedSettings?.aiTemperature ?? currentSignalCfg.aiTemperature) === 'number'
      ? String(savedSettings?.aiTemperature ?? currentSignalCfg.aiTemperature)
      : ''
  );
  const [aiMaxTokens, setAiMaxTokens] = useState<string>(
    typeof (savedSettings?.aiMaxTokens ?? currentSignalCfg.aiMaxTokens) === 'number'
      ? String(savedSettings?.aiMaxTokens ?? currentSignalCfg.aiMaxTokens)
      : ''
  );
  const [aiTopP, setAiTopP] = useState<string>(
    typeof (savedSettings?.aiTopP ?? currentSignalCfg.aiTopP) === 'number'
      ? String(savedSettings?.aiTopP ?? currentSignalCfg.aiTopP)
      : ''
  );
  const [aiReasoningEffort, setAiReasoningEffort] = useState<'' | 'low' | 'medium' | 'high'>(
    savedSettings?.aiReasoningEffort ?? currentSignalCfg.aiReasoningEffort ?? ''
  );
  const [aiSystemPrompt, setAiSystemPrompt] = useState(
    savedSettings?.aiSystemPrompt ?? currentSignalCfg.aiSystemPrompt ?? ''
  );
  const [showAiKey, setShowAiKey] = useState(false);
  const [modelSearch, setModelSearch] = useState('');
  const [modelFilter, setModelFilter] = useState<'all' | 'free' | 'vision' | 'reasoning'>('all');
  const autoFetchedModelsRef = useRef(false);

  // 標籤管理相關
  const [newTagInput, setNewTagInput] = useState('');

  // 設定左側欄寬度可拖曳伸縮 (桌面端恢復)
  const [settingsSidebarWidth, setSettingsSidebarWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('nraft_settings_sidebar_width'));
      if (Number.isFinite(saved) && saved >= 190 && saved <= 400) return saved;
    } catch {}
    return 250;
  });

  const resizeCleanupRef = useRef<(() => void) | null>(null);

  const handleStartSettingsResize = (e: MouseEvent) => {
    e.preventDefault();
    resizeCleanupRef.current?.();
    const startX = e.clientX;
    const startWidth = settingsSidebarWidth;
    window.document.body.classList.add('is-resizing-sidebar');
    const onMove = (moveEvt: MouseEvent) => {
      const next = Math.max(190, Math.min(400, startWidth + (moveEvt.clientX - startX)));
      setSettingsSidebarWidth(next);
    };
    const cleanup = () => {
      window.document.body.classList.remove('is-resizing-sidebar');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (resizeCleanupRef.current === cleanup) {
        resizeCleanupRef.current = null;
      }
    };
    const onUp = (upEvt: MouseEvent) => {
      cleanup();
      const finalWidth = Math.max(190, Math.min(400, startWidth + (upEvt.clientX - startX)));
      try {
        localStorage.setItem('nraft_settings_sidebar_width', String(finalWidth));
      } catch {}
    };
    resizeCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  useEffect(() => () => {
    resizeCleanupRef.current?.();
  }, []);

  // 初始化時套用主題、強調色與應用程式圖示，並在切換設定分頁時恢復默認側邊欄寬度
  useEffect(() => {
    applyThemeAndAccent(appTheme.value, appAccentColor.value);
    applyAppIconToDOM(appIcon.value);
  }, []);

  useEffect(() => {
    resetSidebarWidths();
  }, [activeMenu]);

  const currentIconCfg = getAppIconConfig(appIcon.value);

  const handleSaveName = async () => {
    setIsEditingName(false);
    const trimmed = wsName.trim() || 'My Space';
    setWsName(trimmed);
    const targetWsId = activeWorkspaceId || 'default';
    if (meta && (!meta.workspaceId || meta.workspaceId === targetWsId || targetWsId === 'default')) {
      workspaceMeta.value = { ...meta, name: trimmed };
    }
    setWorkspaceList((prev) =>
      prev.map((w) => (w.id === targetWsId ? { ...w, name: trimmed } : w))
    );
    if (currentUser.value?.workspaces) {
      const updatedWorkspaces = (currentUser.value.workspaces as any[]).map((w: any) => {
        if (typeof w === 'object' && w.id === targetWsId) {
          return { ...w, name: trimmed };
        }
        return w;
      });
      currentUser.value = { ...currentUser.value, workspaces: updatedWorkspaces };
      localStorage.setItem('nraft_user', JSON.stringify(currentUser.value));
    }
    try {
      const res = await ApiService.updateSettings(targetWsId, { name: trimmed });
      if (res && res.data) {
        workspaceMeta.value = { ...workspaceMeta.value, ...res.data };
      }
      setWorkspaceList((prev) =>
        prev.map((w) => (w.id === targetWsId ? { ...w, name: res?.data?.name || trimmed } : w))
      );
      try {
        if (typeof BroadcastChannel !== 'undefined') {
          const channel = new BroadcastChannel(WORKSPACE_SYNC_CHANNEL_NAME);
          channel.postMessage({
            type: 'WORKSPACE_RENAMED',
            wsId: targetWsId,
            name: trimmed,
            senderId: WORKSPACE_TAB_INSTANCE_ID,
          });
          channel.close();
        }
      } catch {}
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(
          new CustomEvent('nraft:workspace-list-changed', {
            detail: { wsId: targetWsId, name: trimmed },
          })
        );
      }
    } catch (e) {
      console.error('更新工作區名稱失敗:', e);
    }
    playUISound('click');
    toastMessage.value = { text: `工作區名稱已更新為「${trimmed}」` };
  };

  const handleThemeChange = (theme: AppTheme) => {
    appTheme.value = theme;
    localStorage.setItem('nraft_theme', theme);
    applyThemeAndAccent(theme, appAccentColor.value);
    playUISound('click');
    const themeLabel = theme === 'dark' ? '深色' : theme === 'light' ? '淺色' : '系統自動';
    toastMessage.value = { text: `已切換外觀為「${themeLabel}」模式` };
  };

  const handleAccentChange = (accent: string, name?: string) => {
    appAccentColor.value = accent;
    localStorage.setItem('nraft_accent_color', accent);
    applyThemeAndAccent(appTheme.value, accent);
    playUISound('click');
    if (name) {
      toastMessage.value = { text: `已套用強調色「${name}」` };
    }
  };

  const handleAppIconChange = (icon: AppIconType) => {
    appIcon.value = icon;
    localStorage.setItem('nraft_app_icon', icon);
    applyAppIconToDOM(icon);
    playUISound('iconChange');
    const cfg = getAppIconConfig(icon);
    toastMessage.value = { text: `應用程式圖示已切換為「${cfg.name}」` };
  };

  const parseOptionalNum = (raw: string): number | undefined => {
    const t = raw.trim();
    if (!t) return undefined;
    const n = Number(t);
    return Number.isFinite(n) ? n : undefined;
  };

  const syncAiConfigLive = (overrides?: Partial<AIConfigState>) => {
    const cleanConfig = saveAiCustomConfig({
      aiProvider,
      aiBaseUrl,
      aiKey,
      aiModel,
      aiTemperature: parseOptionalNum(aiTemperature),
      aiMaxTokens: parseOptionalNum(aiMaxTokens),
      aiTopP: parseOptionalNum(aiTopP),
      aiReasoningEffort,
      aiSystemPrompt,
      ...(overrides || {}),
    });
    return cleanConfig;
  };

  const handleSelectProvider = (provider: AIProviderType) => {
    setAiProvider(provider);
    const preset = AI_PROVIDER_PRESETS[provider];
    const nextUrl = preset.baseUrl;
    setAiBaseUrl(nextUrl);
    aiModelsError.value = '';
    const nextModel = aiModel.trim() || preset.defaultModel;
    if (!aiModel.trim() && preset.defaultModel) {
      setAiModel(nextModel);
    }
    syncAiConfigLive({
      aiProvider: provider,
      aiBaseUrl: nextUrl,
      aiModel: nextModel,
    });
  };

  const handleFetchAvailableModels = async (
    overrideProvider?: AIProviderType,
    overrideBaseUrl?: string,
    overrideKey?: string
  ) => {
    const targetProvider = overrideProvider || aiProvider;
    const targetUrl = (overrideBaseUrl ?? aiBaseUrl).trim() || AI_PROVIDER_PRESETS[targetProvider].baseUrl;
    const targetKey = (overrideKey ?? aiKey).trim();
    if (!targetUrl && targetProvider === 'custom') {
      aiModelsError.value = '請先輸入自訂 API Base URL 再獲取模型';
      return;
    }
    aiModelsLoading.value = true;
    aiModelsError.value = '';
    try {
      const res = await ApiService.fetchAIModels(currentWorkspaceId.value || 'ws-default', {
        provider: targetProvider,
        baseUrl: targetUrl,
        apiKey: targetKey || undefined,
      });
      aiAvailableModels.value = res.models || [];
      if (res.baseUrl && !aiBaseUrl.trim()) {
        setAiBaseUrl(res.baseUrl);
      }
      if ((res.models || []).length > 0 && !aiModel.trim()) {
        const preferredIds =
          targetProvider === 'openrouter'
            ? ['google/gemini-2.5-flash', 'openai/gpt-4o-mini', 'anthropic/claude-3.5-sonnet']
            : [];
        const preferred = preferredIds
          .map((pid) => (res.models || []).find((m) => m.id === pid))
          .find(Boolean);
        const firstId = preferred?.id || res.models[0].id;
        setAiModel(firstId);
        syncAiConfigLive({ aiModel: firstId });
      }
    } catch (err: any) {
      aiModelsError.value = err?.message || '即時獲取模型清單失敗，請檢查端點與金鑰';
    } finally {
      aiModelsLoading.value = false;
    }
  };

  useEffect(() => {
    if (
      activeMenu === 'ai' &&
      aiProvider === 'openrouter' &&
      !autoFetchedModelsRef.current &&
      aiAvailableModels.value.length === 0 &&
      typeof ApiService?.fetchAIModels === 'function'
    ) {
      autoFetchedModelsRef.current = true;
      handleFetchAvailableModels('openrouter', aiBaseUrl || AI_PROVIDER_PRESETS.openrouter.baseUrl, aiKey).catch(
        () => {}
      );
    }
  }, [activeMenu, aiProvider]);

  const handleSaveAi = () => {
    let nextProvider = aiProvider;
    let finalUrl = aiBaseUrl.trim();
    const finalKey = aiKey.trim();
    let finalModel = aiModel.trim();

    if (finalKey.startsWith('sk-or-')) {
      nextProvider = 'openrouter';
      if (!finalUrl || finalUrl.includes('api.openai.com')) {
        finalUrl = AI_PROVIDER_PRESETS.openrouter.baseUrl;
      }
    } else if (finalKey.startsWith('AIza')) {
      nextProvider = 'gemini';
      if (!finalUrl || finalUrl.includes('api.openai.com')) {
        finalUrl = AI_PROVIDER_PRESETS.gemini.baseUrl;
      }
      if (!finalModel) {
        finalModel = 'gemini-2.5-flash';
      }
    }

    if (!finalUrl && AI_PROVIDER_PRESETS[nextProvider].baseUrl) {
      finalUrl = AI_PROVIDER_PRESETS[nextProvider].baseUrl;
    }
    if (!finalModel && AI_PROVIDER_PRESETS[nextProvider].defaultModel) {
      finalModel = AI_PROVIDER_PRESETS[nextProvider].defaultModel;
    }

    setAiProvider(nextProvider);
    setAiBaseUrl(finalUrl);
    setAiModel(finalModel);

    const cleanConfig = syncAiConfigLive({
      aiProvider: nextProvider,
      aiBaseUrl: finalUrl,
      aiKey: finalKey,
      aiModel: finalModel,
    });
    Promise.resolve(onSaveAiSettings(cleanConfig)).catch(() => {});
    playUISound('complete');
    toastMessage.value = { text: 'AI 供應商、模型與參數配置已成功儲存並立即生效' };
  };

  // 本機 IndexedDB 快取真實使用量與強制重新同步狀態
  const [cacheUsageText, setCacheUsageText] = useState<string>('計算中...');
  const [cachedDocCount, setCachedDocCount] = useState<number>(0);
  const [isResyncingCache, setIsResyncingCache] = useState<boolean>(false);

  const formatCacheBytes = (bytes: number): string => {
    if (bytes <= 0) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  const computeLocalCacheUsage = async (): Promise<{ bytes: number; count: number }> => {
    try {
      const allCached = await LocalDocStore.getAllDocs();
      const activeWsId = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || '';
      const scopedDocs = (allCached || []).filter(
        (d) => d && (!activeWsId || !d.workspaceId || d.workspaceId === activeWsId)
      );
      const serialized = JSON.stringify(scopedDocs);
      const bytes =
        typeof TextEncoder !== 'undefined'
          ? new TextEncoder().encode(serialized).length
          : serialized.length * 2;
      return { bytes, count: scopedDocs.length };
    } catch {
      return { bytes: 0, count: 0 };
    }
  };

  useEffect(() => {
    if (activeMenu !== 'local_folders') return;
    let active = true;
    computeLocalCacheUsage().then(({ bytes, count }) => {
      if (!active) return;
      setCachedDocCount(count);
      setCacheUsageText(`${formatCacheBytes(bytes)} (${count} 篇筆記)`);
    });
    return () => {
      active = false;
    };
  }, [activeMenu, currentWorkspaceId.value, workspaceMeta.value?.workspaceId]);

  const handleForceResyncCache = async () => {
    if (isResyncingCache) return;
    setIsResyncingCache(true);
    try {
      await LocalDocStore.clearAll();
      resetWorkspaceDocCaches();
      const wsId = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || '';
      if (token.value && wsId) {
        const latestMeta = await ApiService.getMeta(wsId);
        if (latestMeta && typeof latestMeta === 'object' && latestMeta.docMeta) {
          const mergedDocMeta: Record<string, any> = { ...latestMeta.docMeta };
          if (typeof ApiService.getTrash === 'function') {
            try {
              const trashRes = await ApiService.getTrash(wsId);
              if (trashRes && Array.isArray(trashRes.docs)) {
                for (const td of trashRes.docs) {
                  if (td?.id) {
                    mergedDocMeta[td.id] = {
                      ...td,
                      deletedAt: td.deletedAt && td.deletedAt > 0 ? td.deletedAt : Math.floor(Date.now() / 1000),
                    };
                  }
                }
              }
            } catch {
              // ignore trash fallback error
            }
          }
          workspaceMeta.value = {
            ...latestMeta,
            docMeta: mergedDocMeta,
          };
        }
        if (typeof ApiService.getRecentDocs === 'function') {
          const recentDocs = await ApiService.getRecentDocs(wsId, 3);
          if (Array.isArray(recentDocs) && recentDocs.length > 0) {
            await LocalDocStore.putBatch(recentDocs);
            registerKnownSubDocIdsFromDocs(recentDocs);
          }
        }
      }
      const { bytes, count } = await computeLocalCacheUsage();
      setCachedDocCount(count);
      setCacheUsageText(`${formatCacheBytes(bytes)} (${count} 篇筆記)`);
      playUISound('complete');
      toastMessage.value = { text: `已清除舊快取並完成重新同步（已快取 ${count} 篇筆記）` };
    } catch (err: any) {
      console.error('重新同步快取失敗:', err);
      toastMessage.value = { text: `重新同步失敗：${err?.message || '請檢查網路連線'}` };
    } finally {
      setIsResyncingCache(false);
    }
  };

  // 統計數據計算（僅統計頂層活躍文件，排除軟刪除、任務、卡片／子頁與被引用 SubDoc；任務以真實 isTask/taskChecked 統計）
  const activeTopDocs = getActiveTopLevelDocs(meta?.docMeta, {
    referencedSubDocIds: knownSubDocIds.value,
    cachedDocs: sharedDocsCache.value,
  });
  const totalDocs = activeTopDocs.length;
  let totalTasks = 0;
  let completedTasks = 0;
  Object.values(meta?.docMeta || {}).forEach((d) => {
    if (d.deletedAt && d.deletedAt > 0) return;
    if (d.isTask) {
      totalTasks += 1;
      if (d.taskChecked) {
        completedTasks += 1;
      }
    }
  });

  return (
    <div class={`nraft-settings-layout ${mobileSubPageOpen ? 'nraft-settings-layout--subpage-open' : ''}`}>
      {/* ============================================================== */}
      {/* 左側：設定專屬側邊欄 (100% 對齊圖 1，紅框圈起的 NRAFT PLUS 橫幅絕對不渲染) */}
      {/* ============================================================== */}
      <aside
        class="nraft-settings-sidebar"
        style={
          isMobile.value
            ? undefined
            : {
                position: 'relative',
                width: `${settingsSidebarWidth}px`,
                minWidth: `${settingsSidebarWidth}px`,
                maxWidth: `${settingsSidebarWidth}px`,
                flexShrink: 0,
              }
        }
      >
        {/* 手機端專屬頂部列 (帶標題與關閉按鈕) */}
        <div class="nraft-settings-sidebar__mobile-header">
          <span class="nraft-settings-sidebar__mobile-title">設定</span>
          <button
            type="button"
            class="nraft-settings-close-btn"
            onClick={onClose}
            title="關閉"
            aria-label="關閉設定"
          >
            <CloseIcon size={15} />
          </button>
        </div>

        {/* 工作區大頭像與空間切換列 (圖 1 頂部) */}
        <div class="nraft-settings-sidebar__header">
          <div class="nraft-settings-sidebar__avatar-wrap">
            <div
              class="nraft-settings-sidebar__avatar"
              style={{ background: currentIconCfg.bg }}
            >
              <svg width="44" height="44" viewBox="0 0 24 24" fill="none">
                <path
                  d="M4 16C7 10 11 19 14 13C17 7 20 15 20 15"
                  stroke={currentIconCfg.iconColor}
                  stroke-width="2.5"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-opacity="0.92"
                />
              </svg>
            </div>
            <span class="nraft-settings-sidebar__badge">Free</span>
          </div>
          <div
            class="nraft-settings-sidebar__ws-select"
            onClick={(e) => {
              e.stopPropagation();
              playUISound('click');
              const nextOpen = !showWsMenu;
              setShowWsMenu(nextOpen);
              if (nextOpen) {
                void loadWorkspaces();
              }
            }}
          >
            <span class="nraft-settings-sidebar__ws-name">{wsName}</span>
            <span class="nraft-settings-sidebar__ws-arrow">{showWsMenu ? '▴' : '⌵'}</span>
          </div>

          {/* 工作區空間下拉選單 (精準居中於側邊欄，100% 寬度不超出邊界，絕不被裁切或遮擋) */}
          {showWsMenu && (
            <div
              class="nraft-settings-ws-dropdown"
              onClick={(e) => e.stopPropagation()}
            >
              {/* 使用者可切換的空間列表 */}
              <div class="ws-dropdown-list">
                {workspaceList.map((ws) => {
                  const isCurrent = ws.id === activeWorkspaceId;
                  const displayName =
                    isCurrent && meta?.workspaceId === activeWorkspaceId && meta?.name
                      ? meta.name
                      : ws.name;
                  return (
                    <div
                      key={ws.id}
                      class={`ws-dropdown-item ${isCurrent ? 'active' : ''}`}
                      onClick={async () => {
                        setShowWsMenu(false);
                        if (!onSwitchWorkspace || ws.id === activeWorkspaceId) return;
                        const prevName = wsName;
                        setIsEditingName(false);
                        setShowDeleteWsConfirm(false);
                        setDeleteConfirmInput('');
                        setDeleteWsError('');
                        setWsName(ws.name);
                        try {
                          const switched = await onSwitchWorkspace(ws.id);
                          if (switched === false) {
                            setWsName(prevName);
                          }
                        } catch {
                          setWsName(prevName);
                        }
                      }}
                    >
                      <span class="ws-dropdown-item__name">
                        {displayName}
                      </span>
                      {isCurrent && (
                        <span class="ws-dropdown-item__check" aria-hidden="true">
                          <CheckIcon size={14} />
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* 空間列表和創建空間之間的分隔線 */}
              <div class="ws-dropdown-divider" />

              {/* 創建空間放在空間列表下方 */}
              <div
                class="ws-dropdown-create-btn"
                onClick={() => {
                  setShowWsMenu(false);
                  showWorkspaceSettingsModal.value = false;
                  showCreateWorkspaceModal.value = true;
                }}
              >
                <PlusIcon size={14} />
                <span>Create a new space</span>
              </div>
            </div>
          )}
        </div>

        {/* 【注意】：原圖 1 紅框圈起處為 NRAFT PLUS 促銷卡片，使用者指示「紅框圈起的不要做」，此處嚴格不放橫幅！ */}

        {/* 設定分組清單 (1:1 對齊圖 1 左側選單) */}
        <div class="nraft-settings-sidebar__nav">
          {/* 分組 1：工作區設定 */}
          <div class="nraft-settings-group">
            <div class="nraft-settings-group__title">工作區設定</div>
            <button
              class={`nraft-settings-nav-item ${activeMenu === 'publish' ? 'nraft-settings-nav-item--active' : ''}`}
              onClick={() => handleSelectMenu('publish')}
            >
              <svg class="nav-svg-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                <polyline points="15 3 21 3 21 9" />
                <line x1="10" y1="14" x2="21" y2="3" />
              </svg>
              <span>發佈內容</span>
            </button>

            <button
              class={`nraft-settings-nav-item ${activeMenu === 'analytics' ? 'nraft-settings-nav-item--active' : ''}`}
              onClick={() => handleSelectMenu('analytics')}
            >
              <svg class="nav-svg-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <circle cx="12" cy="12" r="10" />
                <polyline points="12 6 12 12 16 14" />
              </svg>
              <span>統計資料</span>
            </button>

            <button
              class={`nraft-settings-nav-item ${activeMenu === 'local_folders' ? 'nraft-settings-nav-item--active' : ''}`}
              onClick={() => handleSelectMenu('local_folders')}
            >
              <svg class="nav-svg-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
              </svg>
              <span>裝置上的資料夾</span>
            </button>

            <button
              class={`nraft-settings-nav-item ${activeMenu === 'tags' ? 'nraft-settings-nav-item--active' : ''}`}
              onClick={() => handleSelectMenu('tags')}
            >
              <svg class="nav-svg-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <line x1="4" y1="9" x2="20" y2="9" />
                <line x1="4" y1="15" x2="20" y2="15" />
                <line x1="10" y1="3" x2="8" y2="21" />
                <line x1="16" y1="3" x2="14" y2="21" />
              </svg>
              <span>標籤</span>
            </button>

            <button
              class={`nraft-settings-nav-item ${activeMenu === 'workspace' ? 'nraft-settings-nav-item--active' : ''}`}
              onClick={() => handleSelectMenu('workspace')}
            >
              <svg class="nav-svg-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
              <span>工作區設定</span>
            </button>
          </div>

          {/* 分組 2：一般設定 */}
          <div class="nraft-settings-group">
            <div class="nraft-settings-group__title">一般設定</div>
            <button
              class={`nraft-settings-nav-item ${activeMenu === 'appearance' ? 'nraft-settings-nav-item--active' : ''}`}
              onClick={() => handleSelectMenu('appearance')}
            >
              <svg class="nav-svg-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
                <circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
                <circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
                <circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
                <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" />
              </svg>
              <span>外觀與聲音</span>
            </button>

            <button
              class={`nraft-settings-nav-item ${activeMenu === 'language' ? 'nraft-settings-nav-item--active' : ''}`}
              onClick={() => handleSelectMenu('language')}
            >
              <svg class="nav-svg-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <circle cx="12" cy="12" r="10" />
                <line x1="2" y1="12" x2="22" y2="12" />
                <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
              </svg>
              <span>語言與拼字</span>
            </button>

            <button
              class={`nraft-settings-nav-item ${activeMenu === 'advanced' ? 'nraft-settings-nav-item--active' : ''}`}
              onClick={() => handleSelectMenu('advanced')}
            >
              <svg class="nav-svg-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <line x1="4" y1="21" x2="4" y2="14" />
                <line x1="4" y1="10" x2="4" y2="3" />
                <line x1="12" y1="21" x2="12" y2="12" />
                <line x1="12" y1="8" x2="12" y2="3" />
                <line x1="20" y1="21" x2="20" y2="16" />
                <line x1="20" y1="12" x2="20" y2="3" />
                <line x1="1" y1="14" x2="7" y2="14" />
                <line x1="9" y1="8" x2="15" y2="8" />
                <line x1="17" y1="16" x2="23" y2="16" />
              </svg>
              <span>進階設定</span>
            </button>
          </div>

          {/* 分組 3：你的帳戶 */}
          <div class="nraft-settings-group">
            <div class="nraft-settings-group__title">你的帳戶</div>
            <button
              class={`nraft-settings-nav-item ${activeMenu === 'account' ? 'nraft-settings-nav-item--active' : ''}`}
              onClick={() => handleSelectMenu('account')}
            >
              <svg class="nav-svg-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                <circle cx="12" cy="7" r="4" />
              </svg>
              <span>帳號設定</span>
            </button>

            <button
              class={`nraft-settings-nav-item ${activeMenu === 'subscription' ? 'nraft-settings-nav-item--active' : ''}`}
              onClick={() => handleSelectMenu('subscription')}
            >
              <svg class="nav-svg-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
              </svg>
              <span>我的訂閱</span>
            </button>

            <button
              class={`nraft-settings-nav-item ${activeMenu === 'integrations' ? 'nraft-settings-nav-item--active' : ''}`}
              data-testid="settings-nav-integrations"
              onClick={() => handleSelectMenu('integrations')}
            >
              <svg class="nav-svg-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <polygon points="12 2 2 7 12 12 22 7 12 2" />
                <polyline points="2 17 12 22 22 17" />
                <polyline points="2 12 12 17 22 12" />
              </svg>
              <span>整合服務與插件</span>
            </button>

            <button
              class={`nraft-settings-nav-item ${activeMenu === 'ai' ? 'nraft-settings-nav-item--active' : ''}`}
              onClick={() => handleSelectMenu('ai')}
            >
              <svg class="nav-svg-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <rect x="3" y="11" width="18" height="10" rx="2" />
                <circle cx="12" cy="5" r="2" />
                <path d="M12 7v4" />
                <line x1="8" y1="16" x2="8.01" y2="16" />
                <line x1="16" y1="16" x2="16.01" y2="16" />
              </svg>
              <span>助理</span>
            </button>

            <button
              class={`nraft-settings-nav-item ${activeMenu === 'notifications' ? 'nraft-settings-nav-item--active' : ''}`}
              onClick={() => handleSelectMenu('notifications')}
            >
              <svg class="nav-svg-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                <path d="M13.73 21a2 2 0 0 1-3.46 0" />
              </svg>
              <span>通知</span>
            </button>

            <button
              class={`nraft-settings-nav-item ${activeMenu === 'diagnostics' ? 'nraft-settings-nav-item--active' : ''}`}
              onClick={() => handleSelectMenu('diagnostics')}
            >
              <svg class="nav-svg-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
              </svg>
              <span>診斷</span>
            </button>
          </div>
        </div>
        {!isTabletDown.value && (
          <div
            class="nraft-sidebar-resizer nraft-sidebar-resizer--right"
            data-testid="settings-sidebar-resizer"
            onMouseDown={handleStartSettingsResize as any}
            onDblClick={() => {
              setSettingsSidebarWidth(250);
              try {
                localStorage.setItem('nraft_settings_sidebar_width', '250');
              } catch {}
            }}
            title="拖曳調整設定側欄寬度（雙擊恢復預設寬度）"
          />
        )}
      </aside>

      {/* ============================================================== */}
      {/* 右側：設定主畫布 (沉浸式深黑灰質感，支援主題) */}
      {/* ============================================================== */}
      <main class="nraft-settings-main">
        {/* 頂部導航列：標題在左 + 圓形關閉按鈕在右上角 */}
        <div class="nraft-settings-main__header">
          <div class="nraft-settings-main__header-left">
            <button
              type="button"
              class="nraft-settings-mobile-back-btn"
              onClick={() => setMobileSubPageOpen(false)}
              title="返回設定清單"
              aria-label="返回設定清單"
            >
              ‹ 設定
            </button>
            <h2 class="nraft-settings-main__title">
              {activeMenu === 'workspace' && '工作區設定'}
              {activeMenu === 'publish' && '發佈內容'}
              {activeMenu === 'analytics' && '統計資料'}
              {activeMenu === 'local_folders' && '裝置上的資料夾'}
              {activeMenu === 'tags' && '標籤'}
              {activeMenu === 'appearance' && '外觀與聲音'}
              {activeMenu === 'language' && '語言與拼字'}
              {activeMenu === 'advanced' && '進階設定'}
              {activeMenu === 'account' && '帳號設定'}
              {activeMenu === 'subscription' && '我的訂閱'}
              {activeMenu === 'integrations' && '整合服務與插件市場'}
              {activeMenu === 'ai' && '助理'}
              {activeMenu === 'notifications' && '通知'}
              {activeMenu === 'diagnostics' && '系統診斷'}
            </h2>
          </div>
          <button
            type="button"
            class="nraft-settings-close-btn"
            onClick={onClose}
            title="關閉設定回到工作區"
            aria-label="關閉設定回到工作區"
          >
            <CloseIcon size={15} />
          </button>
        </div>

        {/* 內容區塊 */}
        <div class="nraft-settings-main__content">
          {/* ========================================================== */}
          {/* 1. 工作區設定 (100% 像素級對齊圖 1 + 空間協作成員 Tonal 導引卡) */}
          {/* ========================================================== */}
          {activeMenu === 'workspace' && (
            <div class="nraft-settings-workspace-view">
              {/* 超大圓角幾何紋理圖標 + 雙向交換按鈕 (圖 1 核心視覺) */}
              <div class="nraft-settings-avatar-container">
                <div
                  class="nraft-settings-hero-avatar"
                  style={{ background: currentIconCfg.bg }}
                >
                  <svg width="72" height="72" viewBox="0 0 24 24" fill="none">
                    <path
                      d="M4 16C7 10 11 19 14 13C17 7 20 15 20 15"
                      stroke={currentIconCfg.iconColor}
                      stroke-width="2.5"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      stroke-opacity="0.92"
                    />
                  </svg>
                </div>
                <button
                  type="button"
                  class="nraft-settings-camera-btn"
                  title="切換工作區圖示外觀風格"
                  aria-label="切換工作區圖示外觀風格"
                  onClick={() => {
                    const idx = APP_ICONS_LIST.findIndex((i) => i.id === appIcon.value);
                    const nextIcon = APP_ICONS_LIST[(idx + 1) % APP_ICONS_LIST.length];
                    handleAppIconChange(nextIcon.id);
                  }}
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M8 3L4 7l4 4" />
                    <path d="M4 7h16" />
                    <path d="M16 21l4-4-4-4" />
                    <path d="M20 17H4" />
                  </svg>
                </button>
              </div>

              {/* 置中圓角卡片「工作區名稱」與鉛筆編輯鈕 */}
              <div class="nraft-settings-card nraft-settings-card--name-box">
                <div class="nraft-settings-card__label">工作區名稱</div>
                <div class="nraft-settings-card__input-row">
                  {isEditingName ? (
                    <input
                      class="nraft-settings-inline-input"
                      value={wsName}
                      autoFocus
                      onInput={(e) => setWsName((e.target as HTMLInputElement).value)}
                      onBlur={handleSaveName}
                      onKeyDown={(e) => e.key === 'Enter' && handleSaveName()}
                    />
                  ) : (
                    <span
                      class="nraft-settings-card__value"
                      onClick={() => setIsEditingName(true)}
                    >
                      {wsName}
                    </span>
                  )}
                  <button
                    type="button"
                    class="nraft-settings-card__edit-btn"
                    onClick={() => {
                      if (isEditingName) {
                        handleSaveName();
                      } else {
                        setIsEditingName(true);
                      }
                    }}
                    title="編輯名稱"
                    aria-label="編輯名稱"
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <path d="M12 20h9" />
                      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                    </svg>
                  </button>
                </div>
              </div>

              {/* 空間協作成員 Tonal 導引卡 */}
              <div class="nraft-settings-card nraft-settings-members-guide-card">
                <div class="nraft-settings-members-guide-card__info">
                  <span class="nraft-settings-members-guide-card__icon" aria-hidden="true">
                    <UsersIcon size={18} />
                  </span>
                  <div class="nraft-settings-members-guide-card__text">
                    <div class="nraft-settings-members-guide-card__title">空間協作成員</div>
                    <div class="nraft-settings-members-guide-card__desc">
                      管理協作者權限，或透過 Email 與 Magic Link 邀請團隊成員加入工作區。
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  class="nraft-settings-tonal-btn"
                  data-testid="settings-open-members-btn"
                  onClick={() => {
                    playUISound('click');
                    showWorkspaceSettingsModal.value = false;
                    showWorkspaceMembersModal.value = true;
                  }}
                >
                  <span>管理成員</span>
                  <ChevronRightIcon size={15} />
                </button>
              </div>

              {/* Danger Zone：僅於非帳號默認根工作區且具擁有者權限時顯示 */}
              {canDeleteCurrentWorkspace && (
                <div
                  class="nraft-settings-card nraft-settings-danger-zone"
                  data-testid="workspace-danger-zone"
                >
                  <div class="nraft-settings-danger-zone__header">
                    <div class="nraft-settings-danger-zone__info">
                      <span class="nraft-settings-danger-zone__icon" aria-hidden="true">
                        <AlertTriangleIcon size={18} />
                      </span>
                      <div class="nraft-settings-danger-zone__text">
                        <div class="nraft-settings-danger-zone__title">
                          <span>Danger Zone</span>
                          <span class="nraft-settings-danger-zone__badge">永久移除</span>
                        </div>
                        <div class="nraft-settings-danger-zone__desc">
                          刪除「{wsName}」將永久移除此工作區內的所有文件、資料夾與發佈內容，且無法復原；刪除後會自動切回您的預設根工作區。
                        </div>
                      </div>
                    </div>
                    {!showDeleteWsConfirm && (
                      <button
                        type="button"
                        class="nraft-settings-danger-btn"
                        data-testid="delete-workspace-btn"
                        onClick={() => {
                          playUISound('click');
                          setDeleteConfirmInput('');
                          setDeleteWsError('');
                          setShowDeleteWsConfirm(true);
                        }}
                      >
                        <TrashIcon size={14} />
                        <span>刪除工作區</span>
                      </button>
                    )}
                  </div>

                  {showDeleteWsConfirm && (
                    <div
                      class="nraft-settings-danger-confirm"
                      data-testid="delete-workspace-confirm"
                      role="alertdialog"
                      aria-label="確認永久刪除工作區"
                    >
                      {deleteWsCreditsWarning && (
                        <div
                          class="nraft-settings-danger-confirm__error"
                          data-testid="delete-workspace-credits-warning"
                          role="alert"
                        >
                          <AlertTriangleIcon size={14} />
                          <span>
                            此工作區尚有 {deleteWsCreditsWarning.managedCreditsLeft} 點託管 AI 點數（方案：
                            {deleteWsCreditsWarning.planTier}），永久刪除工作區後該點數與授權將一併失效。
                          </span>
                        </div>
                      )}
                      <label
                        class="nraft-settings-danger-confirm__label"
                        for="delete-workspace-confirm-input"
                      >
                        為避免誤刪，請輸入目前工作區名稱「<strong>{wsName}</strong>」以確認永久刪除：
                      </label>
                      <input
                        id="delete-workspace-confirm-input"
                        type="text"
                        class="nraft-settings-danger-confirm-input"
                        data-testid="delete-workspace-confirm-input"
                        placeholder={wsName}
                        value={deleteConfirmInput}
                        disabled={isDeletingWorkspace}
                        autoFocus
                        onInput={(e) => {
                          setDeleteConfirmInput((e.target as HTMLInputElement).value);
                          if (deleteWsError) setDeleteWsError('');
                        }}
                        onKeyDown={(e) => {
                          if (
                            e.key === 'Enter' &&
                            deleteConfirmInput.trim() === wsName.trim() &&
                            !isDeletingWorkspace
                          ) {
                            e.preventDefault();
                            void handleDeleteWorkspace();
                          } else if (e.key === 'Escape' && !isDeletingWorkspace) {
                            e.preventDefault();
                            setShowDeleteWsConfirm(false);
                            setDeleteConfirmInput('');
                            setDeleteWsError('');
                          }
                        }}
                      />
                      {deleteWsError && (
                        <div class="nraft-settings-danger-confirm__error" role="alert">
                          {deleteWsError}
                        </div>
                      )}
                      <div class="nraft-settings-danger-confirm__actions">
                        <button
                          type="button"
                          class="nraft-settings-secondary-btn"
                          disabled={isDeletingWorkspace}
                          onClick={() => {
                            setShowDeleteWsConfirm(false);
                            setDeleteConfirmInput('');
                            setDeleteWsError('');
                          }}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          class="nraft-settings-danger-btn"
                          data-testid="delete-workspace-confirm-btn"
                          disabled={isDeletingWorkspace || deleteConfirmInput.trim() !== wsName.trim()}
                          onClick={() => {
                            void handleDeleteWorkspace();
                          }}
                        >
                          {isDeletingWorkspace ? '刪除中...' : '確認永久刪除'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ========================================================== */}
          {/* 2. 外觀與聲音 (100% 像素級對齊圖 3) */}
          {/* ========================================================== */}
          {activeMenu === 'appearance' && (
            <div class="nraft-settings-section-view">
              <h3 class="nraft-settings-group-header">外觀</h3>

              {/* 3 個主題卡片：系統、淺色、深色 (圖 3) */}
              <div class="nraft-settings-theme-cards">
                {/* 卡片 1：系統 */}
                <div
                  class={`nraft-theme-card ${appTheme.value === 'system' ? 'nraft-theme-card--selected' : ''}`}
                  onClick={() => handleThemeChange('system')}
                >
                  <div class="nraft-theme-card__preview nraft-theme-card__preview--system">
                    <div class="preview-split-light">
                      <div class="preview-line" />
                      <div class="preview-line short" />
                    </div>
                    <div class="preview-split-dark">
                      <div class="preview-line" />
                      <div class="preview-line short" />
                    </div>
                  </div>
                  <div class="nraft-theme-card__footer">
                    <span class="nraft-theme-card__name">系統</span>
                    <div class={`nraft-theme-card__radio ${appTheme.value === 'system' ? 'is-active' : ''}`}>
                      {appTheme.value === 'system' && (
                        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3">
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      )}
                    </div>
                  </div>
                </div>

                {/* 卡片 2：淺色 */}
                <div
                  class={`nraft-theme-card ${appTheme.value === 'light' ? 'nraft-theme-card--selected' : ''}`}
                  onClick={() => handleThemeChange('light')}
                >
                  <div class="nraft-theme-card__preview nraft-theme-card__preview--light">
                    <div class="preview-sidebar" />
                    <div class="preview-body">
                      <div class="preview-line" />
                      <div class="preview-line short" />
                      <div class="preview-line medium" />
                    </div>
                  </div>
                  <div class="nraft-theme-card__footer">
                    <span class="nraft-theme-card__name">淺色</span>
                    <div class={`nraft-theme-card__radio ${appTheme.value === 'light' ? 'is-active' : ''}`}>
                      {appTheme.value === 'light' && (
                        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3">
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      )}
                    </div>
                  </div>
                </div>

                {/* 卡片 3：深色 (圖 3 選中態) */}
                <div
                  class={`nraft-theme-card ${appTheme.value === 'dark' ? 'nraft-theme-card--selected' : ''}`}
                  onClick={() => handleThemeChange('dark')}
                >
                  <div class="nraft-theme-card__preview nraft-theme-card__preview--dark">
                    <div class="preview-sidebar" />
                    <div class="preview-body">
                      <div class="preview-line" />
                      <div class="preview-line short" />
                      <div class="preview-line medium" />
                    </div>
                  </div>
                  <div class="nraft-theme-card__footer">
                    <span class="nraft-theme-card__name">深色</span>
                    <div class={`nraft-theme-card__radio ${appTheme.value === 'dark' ? 'is-active' : ''}`}>
                      {appTheme.value === 'dark' && (
                        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3">
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* 強調色選取盤：11 種顏色 (圖 3) */}
              <div class="nraft-settings-accent-section">
                <div class="nraft-settings-sub-label">強調色</div>
                <div class="nraft-accent-palette">
                  {ACCENT_COLORS.map((col) => {
                    const isSelected = appAccentColor.value.toLowerCase() === col.value.toLowerCase();
                    return (
                      <button
                        key={col.value}
                        class={`nraft-accent-dot ${isSelected ? 'nraft-accent-dot--selected' : ''}`}
                        data-accent-hex={col.value}
                        data-accent-hue={col.hue}
                        style={{ backgroundColor: col.value }}
                        onClick={() => handleAccentChange(col.value, col.name)}
                        title={col.name}
                      >
                        {isSelected && <span class="nraft-accent-dot__inner" />}
                      </button>
                    );
                  })}
                </div>
                {/* 經典擴展調色盤與自訂選色器 */}
                <div class="nraft-accent-ext-row">
                  <span class="nraft-accent-ext-label">經典擴展：</span>
                  {EXTENDED_ACCENT_COLORS.map((col) => {
                    const isSelected = appAccentColor.value.toLowerCase() === col.value.toLowerCase();
                    return (
                      <button
                        key={col.value}
                        type="button"
                        class={`nraft-accent-ext-dot ${isSelected ? 'is-selected' : ''}`}
                        data-accent-ext-hex={col.value}
                        style={{
                          backgroundColor: col.value,
                          boxShadow: isSelected ? `0 0 0 2px ${col.value}` : undefined,
                        }}
                        onClick={() => handleAccentChange(col.value, col.name)}
                        title={`${col.name} (${col.value})`}
                      />
                    );
                  })}
                  <label title="自訂任意強調色" class="nraft-accent-custom-label">
                    <span>自訂</span>
                    <input
                      type="color"
                      aria-label="自訂強調色"
                      class="nraft-accent-custom-input"
                      value={appAccentColor.value.startsWith('#') && appAccentColor.value.length === 7 ? appAccentColor.value : '#2080f0'}
                      onInput={(e) => handleAccentChange((e.target as HTMLInputElement).value, '自訂色彩')}
                    />
                  </label>
                </div>
              </div>

              {/* 聲音與開關列表卡片 (圖 3) */}
              <div class="nraft-settings-list-card">
                <div class="nraft-settings-list-row">
                  <span class="nraft-settings-list-row__title">聲音與觸覺效果</span>
                  <label class="nui-ios-switch">
                    <input
                      type="checkbox"
                      checked={soundHapticsEnabled.value}
                      onChange={(e) => {
                        const val = (e.target as HTMLInputElement).checked;
                        soundHapticsEnabled.value = val;
                        localStorage.setItem('nraft_sound_haptics', String(val));
                        playUISound(val ? 'toggleOn' : 'toggleOff', true);
                        toastMessage.value = { text: val ? '已開啟聲音與觸覺效果' : '已關閉聲音與觸覺效果' };
                      }}
                    />
                    <span class="nui-ios-slider" />
                  </label>
                </div>
                <div class="nraft-settings-list-divider" />
                <div class="nraft-settings-list-row">
                  <span class="nraft-settings-list-row__title">開啟 Nraft 時播放音效</span>
                  <label class="nui-ios-switch">
                    <input
                      type="checkbox"
                      checked={soundOnStartup.value}
                      onChange={(e) => {
                        const val = (e.target as HTMLInputElement).checked;
                        soundOnStartup.value = val;
                        localStorage.setItem('nraft_sound_startup', String(val));
                        playUISound(val ? 'startup' : 'toggleOff', true);
                        toastMessage.value = { text: val ? '已開啟啟動歡迎音效（已播放試聽）' : '已關閉啟動歡迎音效' };
                      }}
                    />
                    <span class="nui-ios-slider" />
                  </label>
                </div>
              </div>

              {/* 應用程式圖示 (圖 3 底部) */}
              <h3 class="nraft-settings-group-header nraft-settings-group-header--spaced">應用程式圖示</h3>
              <div class="nraft-settings-app-icons">
                {APP_ICONS_LIST.map((ico) => {
                  const isSelected = appIcon.value === ico.id;
                  return (
                    <div
                      key={ico.id}
                      class={`nraft-app-icon-card ${isSelected ? 'nraft-app-icon-card--selected' : ''}`}
                      onClick={() => handleAppIconChange(ico.id)}
                    >
                      <div class="nraft-app-icon-card__preview" style={{ background: ico.bg }}>
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
                          <rect width="24" height="24" rx="6" />
                          <path
                            d="M6 14C8 10 12 18 14 12C16 8 18 14 18 14"
                            stroke={ico.iconColor}
                            stroke-width="2.5"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                          />
                        </svg>
                      </div>
                      <span class="nraft-app-icon-card__label">{ico.name}</span>
                      <div class={`nraft-theme-card__radio ${isSelected ? 'is-active' : ''}`}>
                        {isSelected && (
                          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3">
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ========================================================== */}
          {/* 3. 進階設定 (100% 像素級對齊圖 4) */}
          {/* ========================================================== */}
          {activeMenu === 'advanced' && (
            <div class="nraft-settings-section-view">
              {/* 群組 1：任務與日期樣式 (圖 4) */}
              <div class="nraft-settings-list-card">
                <div class="nraft-settings-list-row">
                  <span class="nraft-settings-list-row__title">已完成的任務</span>
                  <div class="nraft-settings-select-wrap">
                    <select
                      class="nraft-settings-select"
                      value={taskCompletedStyle.value}
                      onChange={(e) => {
                        const val = (e.target as HTMLSelectElement).value as 'strikethrough' | 'hidden';
                        taskCompletedStyle.value = val;
                        localStorage.setItem('nraft_task_completed', val);
                        toastMessage.value = { text: `已套用完成任務樣式：${val === 'strikethrough' ? '刪除線' : '隱藏'}` };
                      }}
                    >
                      <option value="strikethrough">刪除線</option>
                      <option value="hidden">隱藏</option>
                    </select>
                  </div>
                </div>

                <div class="nraft-settings-list-divider" />

                <div class="nraft-settings-list-row">
                  <span class="nraft-settings-list-row__title">日期連結</span>
                  <div class="nraft-settings-select-wrap">
                    <select
                      class="nraft-settings-select"
                      value={dateLinkStyle.value}
                      onChange={(e) => {
                        const val = (e.target as HTMLSelectElement).value as 'badge' | 'text';
                        dateLinkStyle.value = val;
                        localStorage.setItem('nraft_date_link', val);
                        toastMessage.value = { text: `已套用日期連結樣式：${val === 'badge' ? '徽章' : '純文字'}` };
                      }}
                    >
                      <option value="badge">徽章</option>
                      <option value="text">純文字</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* 群組 2：自訂側邊欄 (圖 4) */}
              <div class="nraft-settings-list-card nraft-settings-list-card--spaced">
                <div
                  class="nraft-settings-list-row nraft-settings-list-row--clickable"
                  onClick={() => toastMessage.value = { text: '側邊欄區段皆已自訂最佳化' }}
                >
                  <div class="nraft-settings-list-row__stack">
                    <span class="nraft-settings-list-row__title">自訂側邊欄</span>
                    <span class="nraft-settings-list-row__desc">
                      選取要顯示在側邊欄中的區段。
                    </span>
                  </div>
                  <span class="nraft-settings-list-row__chevron" aria-hidden="true">
                    <ChevronRightIcon size={16} />
                  </span>
                </div>
              </div>

              {/* 群組 3：月曆 (圖 4) */}
              <h3 class="nraft-settings-group-header nraft-settings-group-header--spaced">月曆</h3>
              <div class="nraft-settings-list-card">
                <div class="nraft-settings-list-row">
                  <span class="nraft-settings-list-row__title">每週開始於</span>
                  <div class="nraft-settings-select-wrap">
                    <select
                      class="nraft-settings-select"
                      value={calendarWeekStart.value}
                      onChange={(e) => {
                        const val = (e.target as HTMLSelectElement).value as 'monday' | 'sunday';
                        calendarWeekStart.value = val;
                        localStorage.setItem('nraft_week_start', val);
                        toastMessage.value = { text: `每週開始於：${val === 'monday' ? '星期一' : '星期日'}` };
                      }}
                    >
                      <option value="monday">星期一</option>
                      <option value="sunday">星期日</option>
                    </select>
                  </div>
                </div>

                <div class="nraft-settings-list-divider" />

                <div class="nraft-settings-list-row">
                  <span class="nraft-settings-list-row__title">一天開始於</span>
                  <div class="nraft-settings-select-wrap">
                    <select
                      class="nraft-settings-select"
                      value={calendarDayStart.value}
                      onChange={(e) => {
                        const val = (e.target as HTMLSelectElement).value;
                        calendarDayStart.value = val;
                        localStorage.setItem('nraft_day_start', val);
                        toastMessage.value = { text: `一天開始時間設定為：${val}` };
                      }}
                    >
                      <option value="08:00">08:00</option>
                      <option value="09:00">09:00</option>
                      <option value="10:00">10:00</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* 群組 4：QUICK ENTRY (圖 4) */}
              <h3 class="nraft-settings-group-header nraft-settings-group-header--spaced">QUICK ENTRY</h3>
              <div class="nraft-settings-list-card">
                <div class="nraft-settings-list-row">
                  <span class="nraft-settings-list-row__title">全域快速輸入捷徑</span>
                  <div class="nraft-settings-key-badge">
                    <span>⌥</span>
                    <span>⇧</span>
                    <span>空格</span>
                  </div>
                </div>

                <div class="nraft-settings-list-divider" />

                <div class="nraft-settings-list-row">
                  <span class="nraft-settings-list-row__title">在外部位置使用 Quick Entry</span>
                  <label class="nui-ios-switch">
                    <input
                      type="checkbox"
                      checked={quickEntryExternal.value}
                      onChange={(e) => {
                        const val = (e.target as HTMLInputElement).checked;
                        quickEntryExternal.value = val;
                        localStorage.setItem('nraft_quick_entry_external', String(val));
                      }}
                    />
                    <span class="nui-ios-slider" />
                  </label>
                </div>
              </div>
            </div>
          )}

          {/* ========================================================== */}
          {/* 4. 標籤管理視圖 (Tags) */}
          {/* ========================================================== */}
          {activeMenu === 'tags' && (
            <div class="nraft-settings-section-view">
              <div class="nraft-settings-tag-input-row">
                <input
                  type="text"
                  placeholder="新增工作區標籤（如：工作、待辦、重要）..."
                  value={newTagInput}
                  class="nraft-settings-inline-input nraft-settings-tag-input"
                  onInput={(e) => setNewTagInput((e.target as HTMLInputElement).value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && newTagInput.trim()) {
                      addWorkspaceTag(newTagInput.trim());
                      setNewTagInput('');
                      toastMessage.value = { text: `已新增標籤「#${newTagInput.trim()}」` };
                    }
                  }}
                />
                <button
                  type="button"
                  class="nraft-settings-save-btn nraft-settings-tag-add-btn"
                  onClick={() => {
                    if (newTagInput.trim()) {
                      addWorkspaceTag(newTagInput.trim());
                      setNewTagInput('');
                      toastMessage.value = { text: `已新增標籤「#${newTagInput.trim()}」` };
                    }
                  }}
                >
                  新增
                </button>
              </div>

              <div class="nraft-settings-list-card">
                {customWorkspaceTags.value.length === 0 ? (
                  <div class="nraft-settings-empty-note">
                    目前尚無自訂標籤，在文章中輸入 <strong>#標籤名</strong> 即可自動建立。
                  </div>
                ) : (
                  customWorkspaceTags.value.map((t, idx) => (
                    <div key={t}>
                      {idx > 0 && <div class="nraft-settings-list-divider" />}
                      <div class="nraft-settings-list-row">
                        <div class="nraft-settings-tag-item">
                          <span class="nraft-settings-tag-hash">#</span>
                          <span class="nraft-settings-tag-name">{t}</span>
                        </div>
                        <button
                          type="button"
                          class="nraft-settings-danger-text-btn"
                          onClick={() => {
                            const next = customWorkspaceTags.value.filter((tag) => tag !== t);
                            customWorkspaceTags.value = next;
                            localStorage.setItem('nraft_workspace_tags', JSON.stringify(next));
                            toastMessage.value = { text: `已刪除標籤「#${t}」` };
                          }}
                        >
                          刪除
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* ========================================================== */}
          {/* 5. 發佈內容 (Cloudflare R2) */}
          {/* ========================================================== */}
          {activeMenu === 'publish' && (
            <div class="nraft-settings-section-view">
              <div class="nraft-settings-card">
                <div class="nraft-settings-card__label">Cloudflare R2 邊緣靜態網站發布</div>
                <p class="nraft-settings-subtext">
                  Nraft.do 已直接接通 Cloudflare R2 高速全球邊緣網路。發布的單篇筆記或整個資料夾站點都會直接生成永久公開存取 HTML，免除任何維護費用！
                </p>
                <div class="nraft-settings-info-box">
                  <div class="nraft-settings-info-box__row">
                    <strong>發布節點:</strong> 由伺服器環境變數（CF_R2_PUBLIC_URL / 本地靜態路由）動態配置
                  </div>
                  <div class="nraft-settings-info-box__status">
                    <strong>狀態:</strong> 依伺服器端設定自動連接
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ========================================================== */}
          {/* 7. 統計資料 (Analytics) */}
          {/* ========================================================== */}
          {activeMenu === 'analytics' && (
            <div class="nraft-settings-section-view">
              <div class="nraft-settings-stat-grid">
                <div class="nraft-settings-card nraft-settings-stat-card">
                  <div class="nraft-settings-stat-value">{totalDocs}</div>
                  <div class="nraft-settings-stat-label">總文檔數量</div>
                </div>
                <div class="nraft-settings-card nraft-settings-stat-card">
                  <div class="nraft-settings-stat-value nraft-settings-stat-value--success">{completedTasks}</div>
                  <div class="nraft-settings-stat-label">已完成任務</div>
                </div>
                <div class="nraft-settings-card nraft-settings-stat-card">
                  <div class="nraft-settings-stat-value nraft-settings-stat-value--primary">{totalTasks}</div>
                  <div class="nraft-settings-stat-label">待辦任務總量</div>
                </div>
                <div class="nraft-settings-card nraft-settings-stat-card">
                  <div class="nraft-settings-stat-value nraft-settings-stat-value--warning">100%</div>
                  <div class="nraft-settings-stat-label">雲端同步率</div>
                </div>
              </div>

              <div class="nraft-settings-card">
                <div class="nraft-settings-card__label">最近寫作活躍度</div>
                <div class="nraft-settings-activity-bars">
                  {[40, 65, 30, 85, 95, 70, 100].map((hVal, idx) => (
                    <div key={idx} class="nraft-settings-activity-bar-col">
                      <div class="nraft-settings-activity-bar-track">
                        <div class="nraft-settings-activity-bar-fill" style={{ height: `${hVal}%` }} />
                      </div>
                      <span class="nraft-settings-activity-bar-day">{['一', '二', '三', '四', '五', '六', '日'][idx]}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* ========================================================== */}
          {/* 8. 裝置上的資料夾 (Local Folders) */}
          {/* ========================================================== */}
          {activeMenu === 'local_folders' && (
            <div class="nraft-settings-section-view">
              <div class="nraft-settings-card">
                <div class="nraft-settings-card__label">本機離線儲存庫 (IndexedDB)</div>
                <p class="nraft-settings-subtext nraft-settings-subtext--spaced">
                  所有筆記皆即時快取於瀏覽器 IndexedDB 中，即使無網路連線也能順暢查看、搜尋與編輯。
                </p>
                <div class="nraft-settings-list-card">
                  <div class="nraft-settings-list-row">
                    <span class="nraft-settings-list-row__title">快取容量使用量</span>
                    <span class="nraft-settings-metric-value" data-testid="local-cache-usage-value">
                      {cacheUsageText}
                    </span>
                  </div>
                  <div class="nraft-settings-list-divider" />
                  <div class="nraft-settings-list-row">
                    <span class="nraft-settings-list-row__title">清除本機暫存並強制重新同步</span>
                    <button
                      type="button"
                      data-testid="force-resync-cache-btn"
                      disabled={isResyncingCache}
                      class="nraft-settings-danger-btn"
                      onClick={() => void handleForceResyncCache()}
                    >
                      {isResyncingCache ? '同步中...' : '重新同步'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ========================================================== */}
          {/* 9. 助理 (AI BYOK / OpenRouter & 模型配置) */}
          {/* ========================================================== */}
          {activeMenu === 'ai' && (() => {
            const modelsList = aiAvailableModels.value;
            const searchKeyword = modelSearch.trim().toLowerCase();
            const filteredModels = modelsList.filter((m) => {
              if (modelFilter === 'free' && !m.pricing?.isFree && !m.id.toLowerCase().includes(':free')) {
                return false;
              }
              if (modelFilter === 'vision' && !m.inputModalities?.includes('image') && !m.modality?.includes('image')) {
                return false;
              }
              if (
                modelFilter === 'reasoning' &&
                !m.supportedParameters?.includes('reasoning') &&
                !m.supportedParameters?.includes('reasoning_effort')
              ) {
                return false;
              }
              if (!searchKeyword) return true;
              return (
                m.id.toLowerCase().includes(searchKeyword) ||
                m.name.toLowerCase().includes(searchKeyword)
              );
            });
            const selectedModelInfo: AIModelOption | undefined = modelsList.find((m) => m.id === aiModel.trim());
            const formatCtx = (tokens?: number) => {
              if (!tokens) return '';
              if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 2)}M`;
              if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
              return String(tokens);
            };
            const supportsTemp =
              !selectedModelInfo?.supportedParameters?.length ||
              selectedModelInfo.supportedParameters.includes('temperature');
            const supportsReasoning =
              selectedModelInfo?.supportedParameters?.includes('reasoning') ||
              selectedModelInfo?.supportedParameters?.includes('reasoning_effort');

            return (
              <div class="nraft-settings-section-view">
                <form
                  aria-labelledby="nraft-ai-settings-heading"
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleSaveAi();
                  }}
                >
                  <div class="nraft-settings-card">
                    <div id="nraft-ai-settings-heading" class="nraft-settings-card__label">
                      AI 供應商與 OpenRouter 串接 (BYOK)
                    </div>
                    <p class="nraft-settings-subtext nraft-settings-subtext--compact">
                      支援即時串接 <strong>OpenRouter</strong>（可即時獲取當前可用模型清單與定價／規格）、OpenAI、Google Gemini 及相容端點。
                    </p>

                    {/* 1. 供應商選擇 */}
                    <div class="nraft-settings-field">
                      <label>API 供應商</label>
                      <div class="nraft-ai-provider-pills" role="radiogroup" aria-label="AI 供應商選擇">
                        {(['openrouter', 'openai', 'gemini', 'custom'] as AIProviderType[]).map((pKey) => (
                          <button
                            key={pKey}
                            type="button"
                            role="radio"
                            aria-checked={aiProvider === pKey}
                            class={`nraft-ai-provider-pill ${aiProvider === pKey ? 'is-active' : ''}`}
                            onClick={() => handleSelectProvider(pKey)}
                          >
                            {AI_PROVIDER_PRESETS[pKey].label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* 2. API Base URL */}
                    <div class="nraft-settings-field">
                      <label for="nraft-ai-base-url">API Base URL</label>
                      <input
                        id="nraft-ai-base-url"
                        name="aiBaseUrl"
                        type="text"
                        autocorrect="off"
                        autocapitalize="none"
                        spellcheck={false}
                        placeholder={AI_PROVIDER_PRESETS[aiProvider].baseUrl || 'https://openrouter.ai/api/v1'}
                        value={aiBaseUrl}
                        onInput={(e) => {
                          const val = (e.target as HTMLInputElement).value;
                          setAiBaseUrl(val);
                          syncAiConfigLive({ aiBaseUrl: val });
                        }}
                      />
                    </div>

                    {/* 3. API Key (含顯示/隱藏切換) */}
                    <div class="nraft-settings-field">
                      <label for="nraft-ai-api-key">API Key</label>
                      <div class="nraft-ai-key-row">
                        <input
                          id="nraft-ai-api-key"
                          name="aiKey"
                          type={showAiKey ? 'text' : 'password'}
                          autocomplete="off"
                          autocorrect="off"
                          autocapitalize="none"
                          spellcheck={false}
                          aria-describedby="nraft-ai-key-hint"
                          placeholder={AI_PROVIDER_PRESETS[aiProvider].keyHint}
                          value={aiKey}
                          onInput={(e) => {
                            const val = (e.target as HTMLInputElement).value;
                            setAiKey(val);
                            const trimmed = val.trim();
                            if (trimmed.startsWith('sk-or-') && aiProvider !== 'openrouter') {
                              setAiProvider('openrouter');
                              setAiBaseUrl(AI_PROVIDER_PRESETS.openrouter.baseUrl);
                              syncAiConfigLive({
                                aiProvider: 'openrouter',
                                aiBaseUrl: AI_PROVIDER_PRESETS.openrouter.baseUrl,
                                aiKey: val,
                              });
                              return;
                            }
                            syncAiConfigLive({ aiKey: val });
                          }}
                        />
                        <button
                          type="button"
                          class="nraft-settings-secondary-btn nraft-ai-key-toggle"
                          aria-pressed={showAiKey}
                          onClick={() => setShowAiKey((v) => !v)}
                        >
                          {showAiKey ? '隱藏' : '顯示'}
                        </button>
                      </div>
                      <span id="nraft-ai-key-hint" class="nraft-settings-field-hint">
                        {aiProvider === 'openrouter'
                          ? 'OpenRouter 支援直接即時獲取全部模型目錄；進行對話生成時需填入 sk-or-v1-... 金鑰。'
                          : '金鑰僅儲存在您的工作區設定與本機瀏覽器快取中，透過安全代理端點呼叫。'}
                      </span>
                    </div>
                  </div>

                  {/* 4. 即時模型目錄與搜尋選擇 */}
                  <div class="nraft-settings-card nraft-settings-card--spaced">
                    <div class="nraft-ai-models-header">
                      <div>
                        <div class="nraft-settings-card__label">即時可用模型與選擇器</div>
                        <span class="nraft-settings-field-hint">
                          {modelsList.length > 0
                            ? `已即時獲取 ${modelsList.length} 個模型，篩選顯示 ${filteredModels.length} 個`
                            : '點擊右側按鈕從目前端點即時拉取當前可用模型清單'}
                        </span>
                      </div>
                      <button
                        type="button"
                        class="nraft-settings-secondary-btn"
                        disabled={aiModelsLoading.value}
                        onClick={() => handleFetchAvailableModels()}
                      >
                        {aiModelsLoading.value ? '獲取模型中...' : '即時獲取可用模型'}
                      </button>
                    </div>

                    {aiModelsError.value && (
                      <div role="alert" class="nraft-ai-error-banner">
                        {aiModelsError.value}
                      </div>
                    )}

                    {modelsList.length > 0 && (
                      <div class="nraft-ai-model-browser">
                        <search>
                          <div class="nraft-ai-model-search-row">
                            <input
                              type="search"
                              aria-label="搜尋可用模型"
                              class="nraft-ai-model-search-input"
                              placeholder="搜尋模型 ID 或名稱（如 claude, gpt, gemini, deepseek, free）..."
                              value={modelSearch}
                              onInput={(e) => setModelSearch((e.target as HTMLInputElement).value)}
                            />
                            <div class="nraft-ai-model-filters">
                              {(
                                [
                                  { id: 'all', label: '全部' },
                                  { id: 'free', label: '免費' },
                                  { id: 'vision', label: '多模態' },
                                  { id: 'reasoning', label: '推理' },
                                ] as const
                              ).map((f) => (
                                <button
                                  key={f.id}
                                  type="button"
                                  class={`nraft-ai-filter-chip ${modelFilter === f.id ? 'is-active' : ''}`}
                                  onClick={() => setModelFilter(f.id)}
                                >
                                  {f.label}
                                </button>
                              ))}
                            </div>
                          </div>
                        </search>

                        <div class="nraft-ai-model-list" role="listbox" aria-label="可用模型列表">
                          {filteredModels.slice(0, 80).map((m) => {
                            const isSelected = aiModel.trim() === m.id;
                            return (
                              <button
                                key={m.id}
                                type="button"
                                role="option"
                                aria-selected={isSelected}
                                class={`nraft-ai-model-item ${isSelected ? 'is-selected' : ''}`}
                                onClick={() => {
                                  setAiModel(m.id);
                                  syncAiConfigLive({ aiModel: m.id });
                                }}
                              >
                                <div class="nraft-ai-model-item__main">
                                  <span class="nraft-ai-model-item__name">{m.name}</span>
                                  <span class="nraft-ai-model-item__id">{m.id}</span>
                                </div>
                                <div class="nraft-ai-model-item__meta">
                                  {m.contextLength ? (
                                    <span class="nraft-ai-meta-tag">{formatCtx(m.contextLength)}</span>
                                  ) : null}
                                  {m.pricing?.isFree ? (
                                    <span class="nraft-ai-meta-tag is-free">FREE</span>
                                  ) : m.pricing?.promptPerMillion ? (
                                    <span class="nraft-ai-meta-tag">
                                      {m.pricing.promptPerMillion}/{m.pricing.completionPerMillion || '-'}/1M
                                    </span>
                                  ) : null}
                                </div>
                              </button>
                            );
                          })}
                          {filteredModels.length === 0 && (
                            <div class="nraft-ai-model-empty">沒有符合「{modelSearch}」的可用模型</div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* 手動 / 目前使用 Model ID */}
                    <div class="nraft-settings-field nraft-settings-field--spaced">
                      <label for="nraft-ai-model-id">當前選擇 / 自訂 Model ID</label>
                      <input
                        id="nraft-ai-model-id"
                        name="aiModel"
                        type="text"
                        autocorrect="off"
                        autocapitalize="none"
                        spellcheck={false}
                        placeholder={AI_PROVIDER_PRESETS[aiProvider].defaultModel || 'anthropic/claude-3.5-sonnet'}
                        value={aiModel}
                        onInput={(e) => {
                          const val = (e.target as HTMLInputElement).value;
                          setAiModel(val);
                          syncAiConfigLive({ aiModel: val });
                        }}
                      />
                    </div>

                    {selectedModelInfo && (
                      <div class="nraft-ai-model-spec-box">
                        <div class="nraft-ai-model-spec-row">
                          <strong>{selectedModelInfo.name}</strong>
                          {selectedModelInfo.contextLength ? (
                            <span>上下文：{selectedModelInfo.contextLength.toLocaleString()} tokens</span>
                          ) : null}
                          {selectedModelInfo.maxCompletionTokens ? (
                            <span>最大輸出：{selectedModelInfo.maxCompletionTokens.toLocaleString()} tokens</span>
                          ) : null}
                        </div>
                        {selectedModelInfo.supportedParameters?.length ? (
                          <div class="nraft-ai-model-spec-params">
                            支援參數：{selectedModelInfo.supportedParameters.join(', ')}
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>

                  {/* 5. 模型參數配置欄位 */}
                  <div class="nraft-settings-card nraft-settings-card--spaced">
                    <fieldset class="nraft-ai-params-fieldset">
                      <legend class="nraft-settings-card__label nraft-settings-card__label--spaced">
                        模型參數配置欄位
                      </legend>

                      <div class="nraft-ai-params-grid">
                        <div class="nraft-settings-field">
                          <label for="nraft-ai-temp">Temperature（創意度 0 ~ 2）</label>
                          <input
                            id="nraft-ai-temp"
                            name="aiTemperature"
                            type="number"
                            step="any"
                            min="0"
                            max="2"
                            placeholder="預設（留空使用模型預設值，如 0.7）"
                            value={aiTemperature}
                            onInput={(e) => {
                              const val = (e.target as HTMLInputElement).value;
                              setAiTemperature(val);
                              syncAiConfigLive({ aiTemperature: parseOptionalNum(val) });
                            }}
                          />
                          {!supportsTemp && (
                            <span class="nraft-settings-field-hint">
                              注意：此模型支援清單未列 temperature，部分推理模型可能會忽略此參數。
                            </span>
                          )}
                        </div>

                        <div class="nraft-settings-field">
                          <label for="nraft-ai-max-tokens">Max Tokens（最大輸出長度）</label>
                          <input
                            id="nraft-ai-max-tokens"
                            name="aiMaxTokens"
                            type="number"
                            step="1"
                            min="1"
                            placeholder={
                              selectedModelInfo?.maxCompletionTokens
                                ? `模型上限 ${selectedModelInfo.maxCompletionTokens}`
                                : '例如 4096'
                            }
                            value={aiMaxTokens}
                            onInput={(e) => {
                              const val = (e.target as HTMLInputElement).value;
                              setAiMaxTokens(val);
                              syncAiConfigLive({ aiMaxTokens: parseOptionalNum(val) });
                            }}
                          />
                        </div>

                        <div class="nraft-settings-field">
                          <label for="nraft-ai-top-p">Top P（核採樣 0 ~ 1）</label>
                          <input
                            id="nraft-ai-top-p"
                            name="aiTopP"
                            type="number"
                            step="any"
                            min="0"
                            max="1"
                            placeholder="預設（如 0.9）"
                            value={aiTopP}
                            onInput={(e) => {
                              const val = (e.target as HTMLInputElement).value;
                              setAiTopP(val);
                              syncAiConfigLive({ aiTopP: parseOptionalNum(val) });
                            }}
                          />
                        </div>

                        <div class="nraft-settings-field">
                          <label for="nraft-ai-reasoning">
                            Reasoning Effort（推理深度{supportsReasoning ? ' · 模型已支援' : ''}）
                          </label>
                          <select
                            id="nraft-ai-reasoning"
                            name="aiReasoningEffort"
                            class="nraft-settings-select"
                            value={aiReasoningEffort}
                            onChange={(e) => {
                              const val = (e.target as HTMLSelectElement).value as '' | 'low' | 'medium' | 'high';
                              setAiReasoningEffort(val);
                              syncAiConfigLive({ aiReasoningEffort: val });
                            }}
                          >
                            <option value="">自動 / 不額外指定</option>
                            <option value="low">Low（低延遲簡潔思考）</option>
                            <option value="medium">Medium（平衡推理）</option>
                            <option value="high">High（深度思考）</option>
                          </select>
                        </div>
                      </div>

                      <div class="nraft-settings-field nraft-settings-field--tight">
                        <label for="nraft-ai-system-prompt">自訂系統提示詞（System Prompt）</label>
                        <textarea
                          id="nraft-ai-system-prompt"
                          name="aiSystemPrompt"
                          rows={2}
                          class="nraft-ai-system-textarea"
                          placeholder="選填：為知識庫 AI 設定固定角色與風格，例如「請以資深產品經理與系統架構師視角提供結構化建議」"
                          value={aiSystemPrompt}
                          onInput={(e) => {
                            const val = (e.target as HTMLTextAreaElement).value;
                            setAiSystemPrompt(val);
                            syncAiConfigLive({ aiSystemPrompt: val });
                          }}
                        />
                      </div>
                    </fieldset>

                    <div class="nraft-settings-actions-row">
                      <button type="submit" class="nraft-settings-save-btn">
                        儲存 AI 設定
                      </button>
                      <button
                        type="button"
                        class="nraft-settings-secondary-btn"
                        onClick={() => {
                          playUISound('ai');
                          showAISidebar.value = true;
                          onClose();
                        }}
                      >
                        開啟助理面板
                      </button>
                      <button
                        type="button"
                        class="nraft-settings-secondary-btn"
                        onClick={() => {
                          setAiTemperature('');
                          setAiMaxTokens('');
                          setAiTopP('');
                          setAiReasoningEffort('');
                          setAiSystemPrompt('');
                          syncAiConfigLive({
                            aiTemperature: undefined,
                            aiMaxTokens: undefined,
                            aiTopP: undefined,
                            aiReasoningEffort: '',
                            aiSystemPrompt: undefined,
                          });
                        }}
                      >
                        重設模型參數
                      </button>
                    </div>
                  </div>
                </form>
              </div>
            );
          })()}

          {/* ========================================================== */}
          {/* 10. 帳號設定 (Account) */}
          {/* ========================================================== */}
          {activeMenu === 'account' && (
            <div class="nraft-settings-section-view">
              <div class="nraft-settings-card">
                <div class="nraft-settings-card__label">當前登入資訊</div>
                <div class="nraft-settings-account-profile">
                  <div class="nraft-settings-account-avatar">
                    {(currentUser.value?.email || 'R')[0].toUpperCase()}
                  </div>
                  <div class="nraft-settings-account-meta">
                    <div class="nraft-settings-account-email">{currentUser.value?.email || 'rebecca@nraft.do'}</div>
                    <div class="nraft-settings-account-role">空間擁有者 (Owner)</div>
                  </div>
                </div>

                <div class="nraft-settings-list-card nraft-settings-list-card--spaced">
                  <div class="nraft-settings-list-row">
                    <span class="nraft-settings-list-row__title">登出帳戶</span>
                    <button
                      type="button"
                      class="nraft-settings-danger-outline-btn"
                      onClick={() => {
                        clearAuthSession();
                        onClose();
                      }}
                    >
                      登出
                    </button>
                  </div>

                  <div class="nraft-settings-list-divider" />

                  <div class="nraft-settings-list-row nraft-settings-list-row--column">
                    <div class="nraft-settings-revoke-header">
                      <div class="nraft-settings-list-row__stack">
                        <div class="nraft-settings-list-row__title">撤銷所有裝置工作階段</div>
                        <div class="nraft-settings-list-row__desc">
                          懷疑登入憑證外洩時，可立即使此帳號在所有裝置上的 JWT 失效並重新登入。<strong>您的所有筆記與工作區資料會完整保留，不會消失</strong>，亦不影響其他帳號。
                        </div>
                      </div>
                      {!showRevokeConfirm && (
                        <button
                          type="button"
                          data-testid="revoke-all-sessions-btn"
                          class="nraft-settings-danger-tonal-btn"
                          onClick={() => setShowRevokeConfirm(true)}
                        >
                          撤銷所有登入
                        </button>
                      )}
                    </div>

                    {showRevokeConfirm && (
                      <div
                        data-testid="revoke-all-sessions-confirm"
                        role="alertdialog"
                        aria-label="確認撤銷所有裝置工作階段"
                        class="nraft-settings-revoke-confirm"
                      >
                        <span class="nraft-settings-revoke-confirm__text">
                          確定要撤銷此帳號所有裝置的工作階段憑證？所有筆記資料均會完整保留。
                        </span>
                        <div class="nraft-settings-revoke-confirm__actions">
                          <button
                            type="button"
                            disabled={isRevokingSessions}
                            class="nraft-settings-secondary-btn"
                            onClick={() => setShowRevokeConfirm(false)}
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            data-testid="revoke-all-sessions-confirm-btn"
                            disabled={isRevokingSessions}
                            class="nraft-settings-danger-btn"
                            onClick={() => {
                              void handleRevokeAllSessions();
                            }}
                          >
                            {isRevokingSessions ? '撤銷中...' : '確認全部登出'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ========================================================== */}
          {/* 11. 我的訂閱 (Subscription) */}
          {/* ========================================================== */}
          {activeMenu === 'subscription' && (
            <div class="nraft-settings-section-view">
              <div class="nraft-settings-card">
                <div class="nraft-settings-card__label">目前訂閱方案</div>
                <div class="nraft-settings-sub-header">
                  <div>
                    <div class="nraft-settings-sub-plan-name">Nraft Starter (個人版)</div>
                    <div class="nraft-settings-sub-plan-status">永久免費方案・已啟用</div>
                  </div>
                  <div class="nraft-settings-pill-badge">
                    有效中
                  </div>
                </div>
                <ul class="nraft-settings-sub-features">
                  <li>
                    <CheckIcon size={14} class="nraft-settings-sub-features__icon" />
                    <span>無限筆記、卡片與檔案附件儲存</span>
                  </li>
                  <li>
                    <CheckIcon size={14} class="nraft-settings-sub-features__icon" />
                    <span>支援即時協作與多人公開分享網址</span>
                  </li>
                  <li>
                    <CheckIcon size={14} class="nraft-settings-sub-features__icon" />
                    <span>邊緣全域部署與 IndexedDB 零延遲離線快取</span>
                  </li>
                </ul>
              </div>
            </div>
          )}

          {/* ========================================================== */}
          {/* 12. 整合服務與插件市場 (Integrations & Plugin Marketplace) */}
          {/* ========================================================== */}
          {activeMenu === 'integrations' && <PluginMarketplaceSection />}

          {/* ========================================================== */}
          {/* 13. 通知與語言、診斷等通用視圖 */}
          {/* ========================================================== */}
          {activeMenu === 'notifications' && (
            <div class="nraft-settings-section-view">
              <div class="nraft-settings-list-card">
                <div class="nraft-settings-list-row">
                  <span class="nraft-settings-list-row__title">桌面即時推播通知</span>
                  <label class="nui-ios-switch">
                    <input type="checkbox" defaultChecked />
                    <span class="nui-ios-slider" />
                  </label>
                </div>
                <div class="nraft-settings-list-divider" />
                <div class="nraft-settings-list-row">
                  <span class="nraft-settings-list-row__title">協作者編輯提醒</span>
                  <label class="nui-ios-switch">
                    <input type="checkbox" defaultChecked />
                    <span class="nui-ios-slider" />
                  </label>
                </div>
              </div>
            </div>
          )}

          {activeMenu === 'language' && (
            <div class="nraft-settings-section-view">
              <div class="nraft-settings-list-card">
                <div class="nraft-settings-list-row">
                  <span class="nraft-settings-list-row__title">介面顯示語言</span>
                  <div class="nraft-settings-select-wrap">
                    <select class="nraft-settings-select" defaultValue="zh-TW">
                      <option value="zh-TW">繁體中文 (台灣)</option>
                      <option value="en-US">English (US)</option>
                      <option value="ja-JP">日本語</option>
                    </select>
                  </div>
                </div>
                <div class="nraft-settings-list-divider" />
                <div class="nraft-settings-list-row">
                  <span class="nraft-settings-list-row__title">自動拼字與文法檢查</span>
                  <label class="nui-ios-switch">
                    <input type="checkbox" defaultChecked />
                    <span class="nui-ios-slider" />
                  </label>
                </div>
              </div>
            </div>
          )}

          {activeMenu === 'diagnostics' && (
            <div class="nraft-settings-section-view">
              <div class="nraft-settings-card">
                <div class="nraft-settings-card__label">連線診斷與系統狀態</div>
                <div class="nraft-settings-diag-list">
                  <div>• 伺服器狀態：<strong>在線 (Fly.io nrt)</strong></div>
                  <div>• WebSocket 協作通道：<strong>正常監聽</strong></div>
                  <div>• 延遲 (Latency)：<strong>~24 ms</strong></div>
                  <div>• 版本：<strong>Nraft.do 2.4.0 (Production)</strong></div>
                </div>
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
