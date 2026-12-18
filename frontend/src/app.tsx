import { h } from 'preact';
import { Suspense } from 'preact/compat';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  token,
  currentUser,
  currentWorkspaceId,
  setAuthSession,
  clearAuthSession,
  authNoticeMessage,
} from './state/auth';
import {
  workspaceMeta,
  currentDoc,
  currentDocRole,
  currentBacklinks,
  graphData,
  mindmapData,
  lastSavedAt,
  isSaving,
  docBreadcrumbs,
  dedupeBreadcrumbs,
  buildAncestryBreadcrumbs,
  sharedDocsCache,
  upsertSharedDoc,
  mergeSharedDocs,
  removeSharedDocs,
  registerKnownSubDocIdsFromDocs,
  consumeBreadcrumbNavTarget,
  markBreadcrumbNavTarget,
  clearBreadcrumbNavTarget,
  applyLocalDocMove,
  applyLocalDocsReorder,
  applyLocalFolderCreate,
  applyLocalFolderUpdate,
  applyLocalFolderDelete,
  normalizeFolderId,
  getWorkspaceFolderMutationSeq,
  getDocFolderMutationSeq,
  getDocContentMutationSeq,
  WORKSPACE_SYNC_CHANNEL_NAME,
  WORKSPACE_TAB_INSTANCE_ID,
} from './state/docs';
import {
  collectDescendantIdsInMeta,
  extractSubDocIdsFromBlocks,
} from './utils/docFilter';
import {
  isEditableKeyboardTarget,
  isHierarchyBackShortcut,
  resolveParentHierarchyTarget,
} from './utils/breadcrumbNav';
import {
  resolveBrowserDocumentTitle,
  syncBrowserDocumentTitle,
} from './utils/documentTitle';
import {
  ActiveView,
  activeView,
  activePluginId,
  showAISidebar,
  showFormatPanel,
  isSharedDocView,
  showSettingsModal,
  showWorkspaceSettingsModal,
  settingsTargetMenu,
  showCreateWorkspaceModal,
  showPublishModal,
  showShareModal,
  showExportModal,
  sidebarCollapsed,
  isPublishing,
  toastMessage,
  activeFolderId,
  contextMenuState,
  editingFolderId,
  creatingSubfolderParentId,
  folderTreeExpandCommand,
  openTabs,
  activeTabId,
  AppTab,
  ContextMenuState,
  editorLeftSidebarMode,
  appTheme,
  appAccentColor,
  appIcon,
  soundOnStartup,
  applyThemeAndAccent,
  leftSidebarWidth,
  saveAiCustomConfig,
  DEFAULT_LEFT_SIDEBAR_WIDTH,
  DESKTOP_SIDEBAR_RAIL_WIDTH,
  resetSidebarWidths,
  startSidebarResize,
  activeTag,
  removeWorkspaceTags,
  activeTaskInboxDocId,
  moveDocModalState,
  initResponsiveListener,
  isMobile,
  isTablet,
  isTabletDown,
  isDesktop,
  isWide,
  breakpoint,
  mobileExplorerView,
  toggleStarredDoc,
  requestJumpToBlock,
} from './state/ui';
import { ApiService } from './services/api';
import { isSafeInlineUrl } from './utils/inlineMarkdown';
import { applyAppIconToDOM, playUISound } from './utils/soundHaptics';
import { installContextMenuGuard } from './utils/contextMenuGuard';
import { LocalDocStore } from './services/idb';
import { Sidebar } from './components/Layout/Sidebar';
import { OutlineSidebar } from './components/Editor/OutlineSidebar';
import { ArrowLeftIcon } from './components/Common/LineIcons';
import { TabBar } from './components/Layout/TabBar';
import { TaskReminderBanner } from './components/Layout/NotificationPopover';
import {
  fetchWorkspaceNotifications,
  fetchWorkspaceReminders,
  resetNotificationsState,
} from './state/notifications';
import { BlockEditor } from './components/Editor/BlockEditor';
import { KnowledgeGraph } from './components/Graph/KnowledgeGraph';
import { MindMap } from './components/Mindmap/MindMap';
import { AIAssistant } from './components/AI/AIAssistant';
import { CalendarView } from './components/Calendar/CalendarView';
import { AIAssistantButton } from './components/Common/AIAssistantButton';
import { MobileFloatingDock } from './components/Mobile/MobileFloatingDock';
import { WorkspaceSettings } from './components/Settings/WorkspaceSettings';
import { CreateWorkspaceModal } from './components/Workspace/CreateWorkspaceModal';
import { Toast } from './components/Common/Toast';
import { ContextMenu } from './components/Common/ContextMenu';
import { MoveDocModal } from './components/Navigation/MoveDocModal';
import { MoveFolderModal } from './components/Navigation/MoveFolderModal';
import { DeleteFolderConfirmModal } from './components/Navigation/DeleteFolderConfirmModal';
import { FileExplorer } from './components/Explorer/FileExplorer';
import { TasksHub } from './components/Tasks/TasksHub';
import { SharedWithMeView } from './components/Shared/SharedWithMeView';
import { AuthPage } from './components/Auth/AuthPage';
import { SSOPopup } from './components/Auth/SSOPopup';
import { activeSlidesDoc, installedPlugins, isPluginActive } from './state/plugins';
import { getWorkspacePluginAppComponent } from './plugins/registry';
import { DocSummary, Document, Folder } from './types';

/**
 * 獨立 SSO 彈窗容器：在 App 早退分支中仍同步深淺色主題、強調色與應用程式圖示，
 * 且保持自身 Hook 順序獨立，避免違反 Preact Hooks 呼叫順序規則。
 */
function SSOPopupShell() {
  useLayoutEffect(() => {
    applyThemeAndAccent(appTheme.value, appAccentColor.value);
    applyAppIconToDOM(appIcon.value);

    if (typeof window !== 'undefined' && window.matchMedia) {
      const mql = window.matchMedia('(prefers-color-scheme: dark)');
      const handleSystemChange = () => {
        if (appTheme.value === 'system') {
          applyThemeAndAccent('system', appAccentColor.value);
        }
      };
      mql.addEventListener?.('change', handleSystemChange);
      return () => mql.removeEventListener?.('change', handleSystemChange);
    }
  }, []);

  return <SSOPopup />;
}

export function App() {
  // 檢測是否為獨立第三方 SSO 彈窗視窗
  const isPopup = typeof window !== 'undefined' && (
    window.location.pathname.startsWith('/auth/sso/popup') ||
    window.location.search.includes('sso_popup=true')
  );
  if (isPopup) {
    return <SSOPopupShell />;
  }

  // 記錄最近一個有效的工作區視圖，確保工作區設定僅以彈窗開啟，永不跳入白屏或麵包屑
  const lastNonSettingsViewRef = useRef<Exclude<ActiveView, 'settings'>>('explorer');
  const getSafeBackgroundView = (): Exclude<ActiveView, 'settings'> => {
    if (lastNonSettingsViewRef.current === 'editor' && !currentDoc.value) {
      return 'explorer';
    }
    if (
      lastNonSettingsViewRef.current === 'plugin' &&
      (!activePluginId.value || !isPluginActive(activePluginId.value))
    ) {
      return 'explorer';
    }
    return lastNonSettingsViewRef.current;
  };
  if (activeView.value !== 'settings') {
    lastNonSettingsViewRef.current =
      activeView.value === 'editor' && !currentDoc.value ? 'explorer' : activeView.value;
  }
  const effectiveView: Exclude<ActiveView, 'settings'> =
    activeView.value === 'settings' ? getSafeBackgroundView() : activeView.value;

  const redirectSettingsViewToModal = (fallbackView: Exclude<ActiveView, 'settings'>) => {
    showWorkspaceSettingsModal.value = true;
    activeView.value = fallbackView;
    const cleanedTabs = openTabs.value.filter((t) => t.type !== 'settings');
    if (cleanedTabs.length !== openTabs.value.length) {
      openTabs.value = cleanedTabs;
      if (!cleanedTabs.some((t) => t.id === activeTabId.value)) {
        const fallbackTab = cleanedTabs.find((t) => t.type === 'all') || cleanedTabs[0];
        if (fallbackTab) activeTabId.value = fallbackTab.id;
      }
    }
    if (typeof window !== 'undefined') {
      if (window.location.hash === '#view=settings') {
        window.location.hash = fallbackView === 'explorer' ? '' : `#view=${fallbackView}`;
      }
      if (localStorage.getItem('nraft_last_view') === 'settings') {
        localStorage.setItem('nraft_last_view', fallbackView);
      }
    }
  };

  // Magic Link 邀請處理狀態
  const [isAcceptingInvite, setIsAcceptingInvite] = useState(false);

  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [isRegisterMode, setIsRegisterMode] = useState(false);
  const [authError, setAuthError] = useState('');

  // 發布彈窗狀態
  const [publishSlug, setPublishSlug] = useState('');
  const [publishResultURL, setPublishResultURL] = useState('');
  const [isPublishingFolder, setIsPublishingFolder] = useState(false);
  const [isCloudflareDeployed, setIsCloudflareDeployed] = useState(false);

  // 資料夾移動與安全刪除確認彈窗狀態
  const [moveFolderTarget, setMoveFolderTarget] = useState<Folder | null>(null);
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<Folder | null>(null);

  // 單調遞增請求序號：防止快速切換文件、切換視圖或切換工作區時舊非同步回應倒蓋最新狀態
  const initWorkspaceSeqRef = useRef<number>(0);
  const skipNextInitWorkspaceIdRef = useRef<string | null>(null);
  const loadDocSeqRef = useRef<number>(0);
  const saveDocReqSeqByDocRef = useRef<Map<string, number>>(new Map());
  const subDocTodoSaveQueueRef = useRef<Map<string, Promise<void>>>(new Map());
  const inFlightSaveCountRef = useRef<number>(0);
  const prevActiveViewRef = useRef(activeView.value);
  const allDocsSummaryList = useMemo(
    () => Object.values(workspaceMeta.value?.docMeta || {}),
    [workspaceMeta.value?.docMeta]
  );

  // 若請求飛行中主動切換至非編輯器視圖（如任務、月曆、探索器），使先前飛行中的 loadDoc 自動作廢；
  // 從編輯器離開唯讀分享或他人唯讀文件回到自身工作區時，同步清除唯讀上下文與殘留 viewer 角色
  useEffect(() => {
    const prevView = prevActiveViewRef.current;
    prevActiveViewRef.current = activeView.value;
    if (activeView.value !== 'editor') {
      loadDocSeqRef.current += 1;
      if (prevView === 'editor' && (isSharedDocView.value || currentDocRole.value === 'viewer')) {
        isSharedDocView.value = false;
        currentDoc.value = null;
        currentDocRole.value = 'owner';
      }
    }
  }, [activeView.value]);

  // 啟動時套用深淺色主題、強調色、應用程式圖示與啟動音效
  useEffect(() => {
    applyThemeAndAccent(appTheme.value, appAccentColor.value);
    applyAppIconToDOM(appIcon.value);

    if (soundOnStartup.value) {
      playUISound('startup');
    }

    if (typeof window !== 'undefined' && window.matchMedia) {
      const mql = window.matchMedia('(prefers-color-scheme: dark)');
      const handleSystemChange = () => {
        if (appTheme.value === 'system') {
          applyThemeAndAccent('system', appAccentColor.value);
        }
      };
      mql.addEventListener?.('change', handleSystemChange);
      return () => mql.removeEventListener?.('change', handleSystemChange);
    }
  }, []);

  // 防護機制：若任何路徑試圖將視圖切入 'settings'，立即導回背景視圖並以浮動彈窗顯示工作區設定
  useEffect(() => {
    if (activeView.value === 'settings') {
      redirectSettingsViewToModal(getSafeBackgroundView());
    }
  }, [activeView.value, currentDoc.value?.id]);

  // 登出或帳號清除時同步重置插件工作台狀態與插件分頁
  useEffect(() => {
    if (!token.value) {
      if (activePluginId.value !== null) {
        activePluginId.value = null;
      }
      const cleanedTabs = openTabs.value.filter((t) => t.type !== 'plugin');
      if (cleanedTabs.length !== openTabs.value.length) {
        openTabs.value = cleanedTabs;
      }
      if (activeView.value === 'plugin') {
        activeView.value = 'explorer';
      }
    }
  }, [token.value]);

  // 工作區切換或插件停用時防禦檢查：若目前停留在插件分頁但新空間未啟用該插件，立即重置回 explorer 零殘留
  useEffect(() => {
    const pid = activePluginId.value;
    if (activeView.value !== 'plugin' && !pid) return;
    if (activeView.value === 'plugin') {
      if (!pid || !isPluginActive(pid) || !getWorkspacePluginAppComponent(pid)) {
        activePluginId.value = null;
        activeView.value = 'explorer';
        const filtered = openTabs.value.filter((t) => t.type !== 'plugin' || (t.pluginId && isPluginActive(t.pluginId)));
        if (filtered.length !== openTabs.value.length) {
          openTabs.value = filtered;
        }
        const allTab = openTabs.value.find((t) => t.type === 'all');
        activeTabId.value = allTab ? allTab.id : 'tab-all';
      }
    }
  }, [activeView.value, activePluginId.value, currentWorkspaceId.value, installedPlugins.value]);

  // 即時同步瀏覽器分頁標題（document.title）與當前開啟的文件名稱／視圖
  const activeTaskInboxId = activeTaskInboxDocId.value;
  const activeTaskTitle = activeTaskInboxId
    ? sharedDocsCache.value[activeTaskInboxId]?.title ??
      workspaceMeta.value?.docMeta?.[activeTaskInboxId]?.title ??
      null
    : null;
  const activeFolderName =
    activeFolderId.value && activeFolderId.value !== '__trash__'
      ? workspaceMeta.value?.folders?.find((f) => f.id === activeFolderId.value)?.name ?? null
      : null;

  useEffect(() => {
    const nextTitle = resolveBrowserDocumentTitle({
      isAuthenticated: Boolean(token.value),
      isSharedDocView: isSharedDocView.value,
      effectiveView,
      currentDocTitle: currentDoc.value?.title,
      hasCurrentDoc: Boolean(currentDoc.value),
      activeTaskTitle,
      activeFolderId: activeFolderId.value,
      activeFolderName,
      activeTag: activeTag.value,
    });
    syncBrowserDocumentTitle(nextTitle);
  }, [
    token.value,
    isSharedDocView.value,
    effectiveView,
    currentDoc.value?.id,
    currentDoc.value?.title,
    activeTaskTitle,
    activeFolderId.value,
    activeFolderName,
    activeTag.value,
  ]);

  // 當切入知識圖譜或心智圖視圖時，背景刷新最新拓撲與樹狀資料，確保排除最新刪除/任務異動
  useEffect(() => {
    const wsId = currentWorkspaceId.value;
    if (!wsId || !token.value) return;
    if (effectiveView === 'graph') {
      ApiService.getGraph(wsId)
        .then((g) => (graphData.value = g))
        .catch(() => {});
    } else if (effectiveView === 'mindmap') {
      ApiService.getMindmap(wsId)
        .then((m) => (mindmapData.value = m))
        .catch(() => {});
    }
  }, [effectiveView, currentWorkspaceId.value]);

  // 站內通知與到期提醒低頻輪詢（登入且非唯讀分享模式才啟動，卸載或登出自動清除）
  useEffect(() => {
    const wsId = currentWorkspaceId.value;
    if (!token.value || !wsId || isSharedDocView.value) {
      if (!token.value) {
        resetNotificationsState();
      }
      return;
    }
    let timer: any = null;
    const pollNotifications = () => {
      if (!token.value || isSharedDocView.value || currentWorkspaceId.value !== wsId) return;
      void fetchWorkspaceNotifications(wsId);
      void fetchWorkspaceReminders(wsId);
    };
    pollNotifications();
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', pollNotifications);
      timer = setInterval(pollNotifications, 60000);
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', pollNotifications);
      }
      if (timer) clearInterval(timer);
    };
  }, [currentWorkspaceId.value, token.value, isSharedDocView.value]);

  // 當切換頁面視圖、分頁、資料夾、標籤或文檔時，自動將所有側邊欄恢復到默認寬度
  useEffect(() => {
    resetSidebarWidths();
  }, [
    activeView.value,
    activeTabId.value,
    activeFolderId.value,
    activeTag.value,
    currentDoc.value?.id,
    editorLeftSidebarMode.value,
  ]);

  // 多人工作區名稱與元資料即時同步 (包含視窗焦點事件、定期背景輪詢與跨標籤廣播)
  useEffect(() => {
    if (!token.value) return;
    let timer: any = null;
    let channel: BroadcastChannel | null = null;

    const hasMetaChanged = (prev: any, nextFolders: any[], nextDocMeta: Record<string, any>, nextName?: string) => {
      if (!prev) return true;
      if (nextName && prev.name !== nextName) return true;
      const prevFolders = Array.isArray(prev.folders) ? prev.folders : [];
      if (prevFolders.length !== nextFolders.length) return true;
      for (let i = 0; i < nextFolders.length; i++) {
        const pf = prevFolders[i];
        const nf = nextFolders[i];
        if (
          !pf ||
          !nf ||
          pf.id !== nf.id ||
          pf.name !== nf.name ||
          (pf.parentId || '') !== (nf.parentId || '') ||
          (pf.icon || '') !== (nf.icon || '') ||
          (pf.color || '') !== (nf.color || '') ||
          (pf.order || 0) !== (nf.order || 0)
        ) {
          return true;
        }
      }
      const prevDocMeta = prev.docMeta || {};
      const prevKeys = Object.keys(prevDocMeta);
      const nextKeys = Object.keys(nextDocMeta);
      if (prevKeys.length !== nextKeys.length) return true;
      for (const k of nextKeys) {
        const pd = prevDocMeta[k];
        const nd = nextDocMeta[k];
        if (
          !pd ||
          normalizeFolderId(pd.folderId) !== normalizeFolderId(nd.folderId) ||
          pd.title !== nd.title ||
          (pd.updatedAt || 0) !== (nd.updatedAt || 0) ||
          (pd.order || 0) !== (nd.order || 0) ||
          (pd.deletedAt || 0) !== (nd.deletedAt || 0)
        ) {
          return true;
        }
      }
      return false;
    };

    const syncLatestMeta = async () => {
      const wsId = currentWorkspaceId.value;
      if (!wsId || !token.value) return;
      const preFetchMutationSeq = getWorkspaceFolderMutationSeq();
      try {
        const latest = await ApiService.getMeta(wsId);
        if (!latest || typeof latest !== 'object' || !latest.docMeta) return;
        // 若請求期間已切換工作區，或本地剛完成新的資料夾移動/重排/刪除，跳過本次過期快照防止倒蓋
        if (currentWorkspaceId.value !== wsId) return;
        if (getWorkspaceFolderMutationSeq() !== preFetchMutationSeq) return;

        const prevMeta = workspaceMeta.value;
        const existingTrashEntries: Record<string, any> = {};
        for (const [k, v] of Object.entries(prevMeta?.docMeta || {})) {
          if (v && v.deletedAt && v.deletedAt > 0) {
            existingTrashEntries[k] = v;
          }
        }
        const mergedDocMeta: Record<string, any> = {
          ...existingTrashEntries,
          ...(latest.docMeta || {}),
        };
        const nextFolders = Array.isArray(latest.folders) ? latest.folders : (prevMeta?.folders || []);

        if (hasMetaChanged(prevMeta, nextFolders, mergedDocMeta, latest.name)) {
          workspaceMeta.value = {
            ...prevMeta,
            ...latest,
            folders: nextFolders,
            docMeta: mergedDocMeta,
          };
        }

        // 僅對齊編輯中文檔與本地快取的 folderId，絕不覆蓋正在編輯中的內容
        const latestDocMeta = latest.docMeta || {};
        if (currentDoc.value && latestDocMeta[currentDoc.value.id]) {
          const serverFolder = normalizeFolderId(latestDocMeta[currentDoc.value.id].folderId);
          if (normalizeFolderId(currentDoc.value.folderId) !== serverFolder || currentDoc.value.folderId !== serverFolder) {
            currentDoc.value = {
              ...currentDoc.value,
              folderId: serverFolder,
            };
          }
        }

        const prevCache = sharedDocsCache.value;
        let cacheChanged = false;
        const nextCache = { ...prevCache };
        for (const [docId, summary] of Object.entries(latestDocMeta)) {
          const serverFolder = normalizeFolderId((summary as any)?.folderId);
          if (nextCache[docId] && (normalizeFolderId(nextCache[docId].folderId) !== serverFolder || nextCache[docId].folderId !== serverFolder)) {
            nextCache[docId] = { ...nextCache[docId], folderId: serverFolder };
            cacheChanged = true;
          }
        }
        if (cacheChanged) {
          sharedDocsCache.value = nextCache;
        }

        // 同步校正 IndexedDB (LocalDocStore) 中該工作區全部快取文檔的 folderId（涵蓋尚未載入 sharedDocsCache 的文檔）
        if (typeof LocalDocStore.getAllDocs === 'function') {
          LocalDocStore.getAllDocs()
            .then((allCached) => {
              if (!Array.isArray(allCached)) return;
              if (currentWorkspaceId.value !== wsId) return;
              if (getWorkspaceFolderMutationSeq() !== preFetchMutationSeq) return;
              for (const cached of allCached) {
                if (!cached?.id) continue;
                if (cached.workspaceId && cached.workspaceId !== wsId) continue;
                const serverSummary = latestDocMeta[cached.id];
                if (!serverSummary) continue;
                const serverFolder = normalizeFolderId((serverSummary as any).folderId);
                if (cached.folderId !== serverFolder) {
                  LocalDocStore.putDoc({ ...cached, folderId: serverFolder }).catch(() => {});
                }
              }
            })
            .catch(() => {});
        }

        if (latest.name && latest.name !== prevMeta?.name && currentUser.value?.workspaces) {
          const updatedWorkspaces = (currentUser.value.workspaces as any[]).map((w: any) => {
            if (typeof w === 'object' && w.id === wsId) {
              return { ...w, name: latest.name };
            }
            return w;
          });
          currentUser.value = { ...currentUser.value, workspaces: updatedWorkspaces };
          localStorage.setItem('nraft_user', JSON.stringify(currentUser.value));
        }
      } catch {
        // 容錯靜默
      }
    };

    const onFocus = () => {
      syncLatestMeta();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onFocus);
      timer = setInterval(syncLatestMeta, 8000);
      if (typeof BroadcastChannel !== 'undefined') {
        try {
          channel = new BroadcastChannel(WORKSPACE_SYNC_CHANNEL_NAME);
          channel.onmessage = (event) => {
            const data = event.data;
            if (!data || data.senderId === WORKSPACE_TAB_INSTANCE_ID) return;
            const wsId = currentWorkspaceId.value;
            if (data.type === 'WORKSPACE_RENAMED') {
              if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
                window.dispatchEvent(new CustomEvent('nraft:workspace-list-changed', { detail: data }));
              }
              if (data.wsId === wsId) {
                syncLatestMeta();
              }
            } else if (data.type === 'WORKSPACE_DELETED') {
              if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
                window.dispatchEvent(new CustomEvent('nraft:workspace-list-changed', { detail: data }));
              }
              if (data.wsId === wsId && data.fallbackWorkspaceId && data.fallbackWorkspaceId !== wsId) {
                void handleSwitchWorkspace(data.fallbackWorkspaceId);
              }
            } else if (data.type === 'DOC_MOVED') {
              if (data.wsId === wsId) {
                const missingLocally = Boolean(data.docId && !workspaceMeta.value?.docMeta?.[data.docId]);
                void applyLocalDocMove({
                  docId: data.docId,
                  sourceWorkspaceId: data.wsId,
                  targetWorkspaceId: data.targetWsId || data.wsId,
                  targetFolderId: data.targetFolderId ?? '',
                  movedSubDocIds: data.movedSubDocIds,
                  updatedAt: data.updatedAt,
                  onCloseTab: handleCloseTab,
                  broadcast: false,
                });
                if (missingLocally) {
                  syncLatestMeta();
                }
              } else if (data.targetWsId === wsId) {
                syncLatestMeta();
              }
            } else if (data.type === 'DOC_REORDERED' && data.wsId === wsId) {
              void applyLocalDocsReorder({
                workspaceId: data.wsId,
                orderedDocIds: data.orderedDocIds || [],
                targetFolderId: data.targetFolderId ?? '',
                broadcast: false,
              });
            } else if (data.type === 'FOLDER_CREATED' && data.wsId === wsId && data.folder) {
              applyLocalFolderCreate(data.folder, data.wsId, false);
            } else if (data.type === 'FOLDER_UPDATED' && data.wsId === wsId && data.folder) {
              applyLocalFolderUpdate(data.folder, data.wsId, false);
            } else if (data.type === 'FOLDER_DELETED' && data.wsId === wsId) {
              void applyLocalFolderDelete(data.folderId, data.wsId, false, {
                mode: data.mode,
                deletedFolderIds: data.deletedFolderIds,
                trashedDocIds: data.trashedDocIds,
                onCloseTab: handleCloseTab,
              });
              const deletedSet = new Set<string>(
                Array.isArray(data.deletedFolderIds) && data.deletedFolderIds.length > 0
                  ? data.deletedFolderIds
                  : [data.folderId]
              );
              if (deletedSet.has(activeFolderId.value)) {
                activeFolderId.value = 'all';
              }
            }
          };
        } catch {}
      }
    }

    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onFocus);
      }
      if (timer) clearInterval(timer);
      if (channel) channel.close();
    };
  }, [currentWorkspaceId.value, token.value]);

  // 初始化拉取、Hash 路由與 Magic Link 邀請處理
  useEffect(() => {
    // 1. 檢測 URL 是否包含 Magic Link 邀請 Token
    if (typeof window !== 'undefined') {
      const urlParams = new URLSearchParams(window.location.search);
      const invToken = urlParams.get('token');
      if (invToken && (window.location.pathname.startsWith('/invite') || window.location.pathname === '/' || window.location.pathname === '')) {
        acceptMagicInvite(invToken);
        return;
      }
    }

    const onHistoryChange = () => {
      void handleHashRoute({ fromHistory: true });
    };
    if (
      token.value &&
      skipNextInitWorkspaceIdRef.current &&
      skipNextInitWorkspaceIdRef.current === currentWorkspaceId.value
    ) {
      // 由 initWorkspace 將 'default' 正規化為真實 meta.workspaceId 所觸發：沿用現正執行中的 initWorkspace 與 meta，避免重複拉取與洗掉狀態
      skipNextInitWorkspaceIdRef.current = null;
      if (typeof window !== 'undefined') {
        window.addEventListener('hashchange', onHistoryChange);
        window.addEventListener('popstate', onHistoryChange);
      }
      return () => {
        if (
          !skipNextInitWorkspaceIdRef.current ||
          skipNextInitWorkspaceIdRef.current !== currentWorkspaceId.value
        ) {
          initWorkspaceSeqRef.current += 1;
          loadDocSeqRef.current += 1;
        }
        if (typeof window !== 'undefined') {
          window.removeEventListener('hashchange', onHistoryChange);
          window.removeEventListener('popstate', onHistoryChange);
        }
      };
    }

    void handleHashRoute({ fromHistory: false });
    if (typeof window !== 'undefined') {
      window.addEventListener('hashchange', onHistoryChange);
      window.addEventListener('popstate', onHistoryChange);
    }
    if (token.value) {
      initWorkspace();
    }
    return () => {
      if (
        !skipNextInitWorkspaceIdRef.current ||
        skipNextInitWorkspaceIdRef.current !== currentWorkspaceId.value
      ) {
        initWorkspaceSeqRef.current += 1;
        loadDocSeqRef.current += 1;
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('hashchange', onHistoryChange);
        window.removeEventListener('popstate', onHistoryChange);
      }
    };
  }, [token.value, currentWorkspaceId.value]);

  // 統一的資訊階層返回執行器（供全域 Cmd+← 快捷鍵與編輯器返回按鈕共用）
  const handleNavigateHierarchyBack = (): boolean => {
    const target = resolveParentHierarchyTarget({
      activeView: activeView.value,
      activeFolderId: activeFolderId.value,
      currentDoc: currentDoc.value,
      docBreadcrumbs: docBreadcrumbs.value,
      folders: workspaceMeta.value?.folders,
      docMeta: workspaceMeta.value?.docMeta,
      isSharedDocView: isSharedDocView.value,
      isAuthenticated: Boolean(token.value),
    });
    if (!target) return false;

    if (target.type === 'doc') {
      docBreadcrumbs.value = target.nextBreadcrumbs;
      markBreadcrumbNavTarget(target.docId);
      void loadDoc(target.docId, true, { historyMode: 'push' });
    } else if (target.type === 'folder') {
      navigateToExplorerFolder(target.folderId, 'push');
    } else if (target.type === 'all') {
      navigateToExplorerFolder('all', 'push');
    } else if (target.type === 'exit-shared') {
      handleExitSharedView();
    }
    return true;
  };

  // 全域資訊階層返回快捷鍵（macOS: Cmd + ←；Windows/Linux: Alt + ←）
  // 嚴格沿頂部麵包屑往上一層跳轉（子頁 -> 父頁 -> 所屬資料夾 -> 父資料夾 -> 所有文件），
  // 避免瀏覽器原生 history.back() 跳往無關資料夾的舊文件；文字編輯中仍保留原生移至行首行為。
  const hierarchyBackHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  hierarchyBackHandlerRef.current = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    if (!isHierarchyBackShortcut(e)) return;
    if (isEditableKeyboardTarget(e.target) || isEditableKeyboardTarget(document.activeElement)) {
      return;
    }
    if (
      showWorkspaceSettingsModal.value ||
      showSettingsModal.value ||
      showCreateWorkspaceModal.value ||
      showPublishModal.value ||
      showShareModal.value ||
      showExportModal.value ||
      Boolean(activeSlidesDoc.value) ||
      Boolean(document.querySelector('dialog[open], .nui-modal-overlay, .nraft-modal-overlay, .nraft-settings-overlay'))
    ) {
      return;
    }

    if (handleNavigateHierarchyBack()) {
      e.preventDefault();
    }
  };
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const listener = (e: KeyboardEvent) => hierarchyBackHandlerRef.current(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  // 初始化 RWD 響應式視窗監聽器與斷點狀態
  useEffect(() => {
    const cleanup = initResponsiveListener();
    return cleanup;
  }, []);

  // 平板／手機左右抽屜嚴格互斥 + 1024–1279px 窄桌面開啟右側／AI 面板時自動收合左欄為 68px Mini Rail
  const prevDrawerStateRef = useRef({
    sidebarOpen: !sidebarCollapsed.value,
    aiOpen: showAISidebar.value && !isSharedDocView.value,
    formatOpen: effectiveView === 'editor' && showFormatPanel.value && !isSharedDocView.value,
    rawFormatOpen: showFormatPanel.value,
    tabletDown: isTabletDown.value,
    narrowDesktop: isDesktop.value && !isWide.value,
  });

  useEffect(() => {
    const tabletDown = isTabletDown.value;
    const narrowDesktop = isDesktop.value && !isWide.value;
    const sidebarOpen = !sidebarCollapsed.value;
    const aiOpen = showAISidebar.value && !isSharedDocView.value;
    const formatOpen = effectiveView === 'editor' && showFormatPanel.value && !isSharedDocView.value;
    const rawFormatOpen = showFormatPanel.value;
    const prev = prevDrawerStateRef.current;

    const sidebarJustOpened = sidebarOpen && !prev.sidebarOpen;
    const aiJustOpened = aiOpen && !prev.aiOpen;
    const formatJustOpened =
      rawFormatOpen && !prev.rawFormatOpen && effectiveView === 'editor' && !isSharedDocView.value;

    if (tabletDown) {
      if (aiJustOpened) {
        if (sidebarOpen) sidebarCollapsed.value = true;
        if (showFormatPanel.value) showFormatPanel.value = false;
      } else if (formatJustOpened) {
        if (sidebarOpen) sidebarCollapsed.value = true;
        if (showAISidebar.value) showAISidebar.value = false;
      } else if (sidebarJustOpened) {
        if (showAISidebar.value) showAISidebar.value = false;
        if (showFormatPanel.value) showFormatPanel.value = false;
      } else if (sidebarOpen && (aiOpen || formatOpen)) {
        if (showAISidebar.value) showAISidebar.value = false;
        if (showFormatPanel.value) showFormatPanel.value = false;
      }
    } else if (narrowDesktop) {
      const enteredNarrowDesktop = !prev.narrowDesktop && !prev.tabletDown;
      if (aiJustOpened || formatJustOpened || (enteredNarrowDesktop && (aiOpen || formatOpen))) {
        if (sidebarOpen) {
          sidebarCollapsed.value = true;
        }
      } else if (sidebarOpen && aiOpen) {
        if (sidebarJustOpened) {
          showAISidebar.value = false;
        } else {
          sidebarCollapsed.value = true;
        }
      }
    }

    prevDrawerStateRef.current = {
      sidebarOpen: !sidebarCollapsed.value,
      aiOpen: showAISidebar.value && !isSharedDocView.value,
      formatOpen: effectiveView === 'editor' && showFormatPanel.value && !isSharedDocView.value,
      rawFormatOpen: showFormatPanel.value,
      tabletDown,
      narrowDesktop,
    };
  }, [
    isTabletDown.value,
    isDesktop.value,
    isWide.value,
    sidebarCollapsed.value,
    showAISidebar.value,
    showFormatPanel.value,
    effectiveView,
    isSharedDocView.value,
  ]);

  // 需求 4: 任何元素只要點擊右鍵會有選單的元素，點擊右鍵的時候都不能跳出瀏覽器的右鍵選單，並確保元件的自訂右鍵選單正常開啟
  useEffect(() => installContextMenuGuard(), []);

  const acceptMagicInvite = async (invToken: string) => {
    setIsAcceptingInvite(true);
    try {
      const res = await ApiService.acceptInvite(invToken);
      if (res.code === 0 && res.data) {
        setAuthSession(res.data.token, res.data.user, res.data.workspaceId);
        // 清除網址列上的 token，保持乾淨
        if (typeof window !== 'undefined') {
          window.history.replaceState({}, document.title, '/');
        }
        playUISound('click');
        toastMessage.value = { text: `歡迎加入「${res.data.workspaceName}」！` };
        await initWorkspace();
      } else {
        toastMessage.value = { text: `${res.error || '無效或已過期的邀請連結'}` };
        if (typeof window !== 'undefined') {
          window.history.replaceState({}, document.title, '/');
        }
      }
    } catch (err: any) {
      toastMessage.value = { text: `加入空間失敗: ${err.message || '請稍後再試'}` };
      if (typeof window !== 'undefined') {
        window.history.replaceState({}, document.title, '/');
      }
    } finally {
      setIsAcceptingInvite(false);
    }
  };

  // 套用公開分享閱讀視圖狀態（預填子文件快取、祖先麵包屑，並於訪客未手動設定深色時採用乾淨淺色模式）
  const applySharedDocPayload = (
    publicData: {
      document: Document;
      role?: 'owner' | 'editor' | 'viewer';
      subDocs?: Record<string, Document>;
      ancestors?: Array<{ id: string; title: string }>;
    },
    preserveBreadcrumbs = false
  ) => {
    const docObj = publicData.document;
    upsertSharedDoc(docObj);
    if (publicData.subDocs) {
      mergeSharedDocs(publicData.subDocs);
    }
    LocalDocStore.putDoc(docObj).catch(() => {});

    const metaMap = workspaceMeta.value?.docMeta;
    if (preserveBreadcrumbs && docBreadcrumbs.value.length > 0) {
      docBreadcrumbs.value = dedupeBreadcrumbs(docBreadcrumbs.value, docObj.id, metaMap);
    } else if (publicData.ancestors && publicData.ancestors.length > 0) {
      docBreadcrumbs.value = dedupeBreadcrumbs(publicData.ancestors, docObj.id, metaMap);
    } else {
      docBreadcrumbs.value = buildAncestryBreadcrumbs(docObj.id, metaMap, docObj);
    }

    currentDoc.value = docObj;
    currentDocRole.value = !token.value
      ? (docObj.collaborationMode === 'link_edit' ? 'editor' : 'viewer')
      : (publicData.role || (docObj.collaborationMode === 'link_edit' ? 'editor' : 'viewer'));
    currentBacklinks.value = [];
    lastSavedAt.value = docObj.updatedAt;
    activeView.value = 'editor';
    isSharedDocView.value = !token.value || (currentDocRole.value !== 'owner' && currentDocRole.value !== 'editor');
    if (isSharedDocView.value) {
      sidebarCollapsed.value = isTabletDown.value;
      editorLeftSidebarMode.value = 'document';
      showFormatPanel.value = false;
      showAISidebar.value = false;
      const savedTheme = typeof window !== 'undefined' ? localStorage.getItem('nraft_theme') : null;
      if (!savedTheme) {
        appTheme.value = 'light';
        applyThemeAndAccent('light', appAccentColor.value);
      }
    }
  };

  // 已登入使用者於跨空間唯讀分享頁一鍵返回自身工作區
  const handleExitSharedView = () => {
    loadDocSeqRef.current += 1;
    isSharedDocView.value = false;
    currentDoc.value = null;
    currentDocRole.value = 'owner';
    currentBacklinks.value = [];
    docBreadcrumbs.value = [];
    clearBreadcrumbNavTarget();
    activeView.value = 'explorer';
    activeTabId.value = 'tab-all';
    sidebarCollapsed.value = isTabletDown.value;
    if (typeof window !== 'undefined') {
      if (window.location.hash.startsWith('#doc=')) {
        try {
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
        } catch {
          window.location.hash = '';
        }
      }
      localStorage.setItem('nraft_last_view', 'explorer');
      localStorage.removeItem('nraft_active_doc_id');
    }
  };

  // 解析 URL Hash 路由中的文件與可選區塊錨點 (#doc=xxxx 或 #doc=xxxx&block=yyyy)
  const parseDocHashRoute = (hash: string): { docId: string; blockId?: string } | null => {
    if (!hash) return null;
    const docMatch = hash.match(/#doc=([a-zA-Z0-9\-_]+)/);
    if (!docMatch || !docMatch[1]) return null;
    const blockMatch = hash.match(/(?:&|\?)block=([^&#]+)/);
    let blockId: string | undefined;
    if (blockMatch && blockMatch[1]) {
      try {
        const decoded = decodeURIComponent(blockMatch[1]).trim();
        if (/^[a-zA-Z0-9\-_]+$/.test(decoded)) {
          blockId = decoded;
        }
      } catch {
        // 忽略非法 URL 編碼
      }
    }
    return { docId: docMatch[1], blockId };
  };

  // 安全寫入瀏覽器網址 Hash（支援 push 保留資料夾／文件瀏覽歷程，或 replace 避免重複堆疊）
  const updateLocationHash = (nextHash: string, historyMode: 'push' | 'replace' = 'push') => {
    if (typeof window === 'undefined') return;
    const normalized = nextHash ? (nextHash.startsWith('#') ? nextHash : `#${nextHash}`) : '';
    if ((window.location.hash || '') === normalized) return;
    const nextUrl = `${window.location.pathname}${window.location.search}${normalized}`;
    try {
      if (historyMode === 'push') {
        window.history.pushState(null, '', nextUrl);
      } else {
        window.history.replaceState(null, '', nextUrl);
      }
    } catch {
      window.location.hash = normalized;
    }
  };

  // 統一跳轉至檔案總管指定資料夾或「所有文件」，同步 URL Hash 與本地記憶狀態
  const navigateToExplorerFolder = (
    folderId: string,
    historyMode: 'push' | 'replace' = 'push'
  ) => {
    const targetFolder = (folderId || '').trim() || 'all';
    loadDocSeqRef.current += 1;
    clearBreadcrumbNavTarget();
    docBreadcrumbs.value = [];
    if (isSharedDocView.value || currentDocRole.value === 'viewer') {
      currentDoc.value = null;
      currentDocRole.value = 'owner';
    }
    isSharedDocView.value = false;
    activeView.value = 'explorer';
    activeFolderId.value = targetFolder;
    if (isMobile.value) {
      mobileExplorerView.value = targetFolder === 'all' ? 'all' : 'folder';
    }
    if (!targetFolder.startsWith('tag:')) {
      activeTag.value = null;
      if (targetFolder !== 'trash') {
        activeTabId.value = 'tab-all';
      }
    }
    if (typeof window !== 'undefined') {
      if (targetFolder === 'all') {
        updateLocationHash('', historyMode);
      } else if (targetFolder !== 'trash' && targetFolder !== 'folder-root' && !targetFolder.startsWith('tag:')) {
        updateLocationHash(`#folder=${targetFolder}`, historyMode);
      } else {
        updateLocationHash('', historyMode);
      }
      localStorage.setItem('nraft_last_view', 'explorer');
      localStorage.setItem('nraft_active_folder_id', targetFolder);
      localStorage.removeItem('nraft_active_doc_id');
    }
  };

  // 安全更新網址 Hash：若目標為同一文件且原有/指定了 &block=，完整保留區塊錨點避免洗掉定位資訊；
  // 跨文件／由資料夾進入文件時預設採用 pushState，避免覆蓋掉上一層 #folder= 瀏覽歷程。
  const syncDocLocationHash = (
    docId: string,
    preserveBlockId?: string,
    historyMode: 'push' | 'replace' = 'push'
  ) => {
    if (typeof window === 'undefined') return;
    const currentParsed = parseDocHashRoute(window.location.hash || '');
    const isSameDoc = Boolean(currentParsed && currentParsed.docId === docId);
    const effectiveBlockId =
      preserveBlockId ||
      (isSameDoc ? currentParsed?.blockId : undefined);
    const nextHash = effectiveBlockId ? `#doc=${docId}&block=${encodeURIComponent(effectiveBlockId)}` : `#doc=${docId}`;
    const effectiveMode: 'push' | 'replace' = isSameDoc ? 'replace' : historyMode;
    updateLocationHash(nextHash, effectiveMode);
  };

  // 解析 URL Hash 路由 (#doc=xxxx(&block=yyyy)、#folder=xxxx 或 #view=xxxx)
  const handleHashRoute = async (routeOpts?: { fromHistory?: boolean }) => {
    if (typeof window === 'undefined') return;
    const fromHistory = Boolean(routeOpts?.fromHistory);
    const hash = window.location.hash;
    const parsedDocHash = parseDocHashRoute(hash);
    const folderMatch = hash ? hash.match(/#folder=([a-zA-Z0-9\-_]+)/) : null;
    const viewMatch = hash ? hash.match(/#view=([a-zA-Z0-9\-_]+)/) : null;

    if (viewMatch && viewMatch[1]) {
      const v = viewMatch[1];
      if (v === 'settings') {
        redirectSettingsViewToModal(getSafeBackgroundView());
        return;
      }
      if (['tasks', 'calendar', 'shared', 'graph', 'mindmap', 'explorer'].includes(v)) {
        if (fromHistory && activeView.value === v && !isSharedDocView.value) {
          return;
        }
        loadDocSeqRef.current += 1;
        clearBreadcrumbNavTarget();
        docBreadcrumbs.value = [];
        if (isSharedDocView.value || currentDocRole.value === 'viewer') {
          currentDoc.value = null;
          currentDocRole.value = 'owner';
        }
        activeView.value = v as any;
        isSharedDocView.value = false;
        localStorage.setItem('nraft_last_view', v);
        localStorage.removeItem('nraft_active_doc_id');
        return;
      }
    }

    if (folderMatch && folderMatch[1]) {
      const targetFolderId = folderMatch[1];
      if (
        fromHistory &&
        activeView.value === 'explorer' &&
        activeFolderId.value === targetFolderId &&
        !isSharedDocView.value
      ) {
        return;
      }
      loadDocSeqRef.current += 1;
      clearBreadcrumbNavTarget();
      docBreadcrumbs.value = [];
      if (isSharedDocView.value || currentDocRole.value === 'viewer') {
        currentDoc.value = null;
        currentDocRole.value = 'owner';
      }
      isSharedDocView.value = false;
      activeView.value = 'explorer';
      activeFolderId.value = targetFolderId;
      activeTabId.value = 'tab-all';
      localStorage.setItem('nraft_last_view', 'explorer');
      localStorage.setItem('nraft_active_folder_id', targetFolderId);
      localStorage.removeItem('nraft_active_doc_id');
      return;
    }

    if (!parsedDocHash) {
      clearBreadcrumbNavTarget();
      docBreadcrumbs.value = [];
      if (isSharedDocView.value) {
        currentDoc.value = null;
        currentDocRole.value = 'owner';
      } else if (!currentDoc.value && currentDocRole.value === 'viewer') {
        currentDocRole.value = 'owner';
      }
      isSharedDocView.value = false;
      if (fromHistory && token.value) {
        loadDocSeqRef.current += 1;
        activeView.value = 'explorer';
        activeFolderId.value = 'all';
        activeTag.value = null;
        activeTabId.value = 'tab-all';
        localStorage.setItem('nraft_last_view', 'explorer');
        localStorage.setItem('nraft_active_folder_id', 'all');
        localStorage.removeItem('nraft_active_doc_id');
      }
      return;
    }

    const { docId: targetDocId, blockId: targetBlockId } = parsedDocHash;

    // 防止 popstate + hashchange 同時觸發時對已開啟的同一篇文件重複重載
    if (fromHistory && !targetBlockId && currentDoc.value?.id === targetDocId && activeView.value === 'editor') {
      return;
    }

    // 若已開啟目標文件且 URL 指定區塊錨點，直接平滑捲動並高亮定位，無需重複向後端重載整篇文檔
    if (targetBlockId && currentDoc.value?.id === targetDocId && activeView.value === 'editor') {
      requestJumpToBlock(targetDocId, targetBlockId);
      return;
    }

    if (targetBlockId) {
      requestJumpToBlock(targetDocId, targetBlockId);
    }

    // 若使用者已登入，優先嘗試透過正常工作區端點載入
    if (token.value) {
      try {
        isSharedDocView.value = false;
        await loadDoc(targetDocId, true, { preserveBlockId: targetBlockId, historyMode: 'replace' });
        return;
      } catch (wsErr) {
        // 若當前工作區查無此文檔（例如點擊了其他人分享的跨工作區連結），降級嘗試公開端點
      }
    }

    // 未登入訪客或跨工作區公開分享文章，透過公開端點存取
    const pubReqSeq = ++loadDocSeqRef.current;
    try {
      const publicData = await ApiService.getPublicDoc(targetDocId);
      if (pubReqSeq !== loadDocSeqRef.current) {
        return;
      }
      // 若等待期間使用者已執行登出（URL Hash 已被清除），放棄套用公開文檔狀態，確保停留在登入頁
      const latestHash = typeof window !== 'undefined' ? window.location.hash : '';
      if (!latestHash.includes(`#doc=${targetDocId}`)) {
        return;
      }
      if (publicData && publicData.document) {
        const preserveBreadcrumbs = consumeBreadcrumbNavTarget(targetDocId);
        applySharedDocPayload(publicData, preserveBreadcrumbs);
        if (targetBlockId) {
          requestJumpToBlock(targetDocId, targetBlockId);
        }
        return;
      }
    } catch (err: any) {
      if (pubReqSeq !== loadDocSeqRef.current) {
        return;
      }
      // 若剛因憑證 401 過期被清除，且此文件亦無法以公開連結檢視，直接回到登入頁並顯示憑證過期橫幅
      if (authNoticeMessage.value) {
        clearAuthSession({ notice: authNoticeMessage.value });
        return;
      }
      console.warn('載入公開文檔失敗:', err);
      toastMessage.value = {
        text: `無法開啟此分享文章: ${err.message || '文件不存在或無權限'}`,
      };
    }
  };

  const initWorkspace = async () => {
    if (!token.value) return;
    const seq = ++initWorkspaceSeqRef.current;
    const wsId = currentWorkspaceId.value;
    let effectiveWsId = wsId;
    const isStaleInit = () =>
      seq !== initWorkspaceSeqRef.current || effectiveWsId !== currentWorkspaceId.value || !token.value;

    try {
      // 1. 清理過期快取
      LocalDocStore.pruneExpiredDocs(3)
        .then((n) => {
          if (n > 0) console.log(`[IndexedDB] 清理了 ${n} 篇過期快取筆記`);
        })
        .catch(() => {});

      // 2. 拉取工作區 Meta 與垃圾桶軟刪除文檔摘要（未獲伺服器有效 docMeta 回應前，絕不清空本地狀態與 IndexedDB）
      const meta = await ApiService.getMeta(wsId);
      if (isStaleInit()) return;
      if (!meta || typeof meta !== 'object' || !meta.docMeta || typeof meta.docMeta !== 'object') {
        return;
      }

      // 若啟動時工作區 ID 為 'default'，收到伺服器真實 workspaceId 後立即同步至 localStorage 與 Signal，避免下拉選單勾選失配
      if (wsId === 'default' && meta.workspaceId && meta.workspaceId !== 'default') {
        effectiveWsId = meta.workspaceId;
        try {
          localStorage.setItem('nraft_ws', meta.workspaceId);
        } catch {
          // ignore storage errors
        }
        skipNextInitWorkspaceIdRef.current = meta.workspaceId;
        currentWorkspaceId.value = meta.workspaceId;
      }

      const mergedDocMeta: Record<string, any> = { ...meta.docMeta };
      if (typeof ApiService.getTrash === 'function') {
        try {
          const trashData = await ApiService.getTrash(effectiveWsId);
          if (isStaleInit()) return;
          if (trashData && Array.isArray(trashData.docs)) {
            for (const td of trashData.docs) {
              if (td && td.id) {
                mergedDocMeta[td.id] = {
                  ...td,
                  deletedAt: td.deletedAt && td.deletedAt > 0 ? td.deletedAt : Math.floor(Date.now() / 1000),
                };
              }
            }
          }
        } catch {
          // 忽略離線或測試環境未 mock getTrash 之例外
        }
      }
      if (isStaleInit()) return;
      workspaceMeta.value = {
        ...meta,
        docMeta: mergedDocMeta,
      };
      if (meta?.settings && (meta.settings.aiKey || meta.settings.aiBaseUrl || meta.settings.aiModel || meta.settings.aiProvider)) {
        saveAiCustomConfig(meta.settings);
      }

      // 2.5 同步清理本地 IndexedDB 快取中已不在伺服器 docMeta 內的孤兒文檔或假任務
      const validIds = new Set<string>(Object.keys(mergedDocMeta));
      await LocalDocStore.pruneRemovedWorkspaceDocs(effectiveWsId, validIds);
      if (isStaleInit()) return;

      // 3. 快取最近 3 天的文件
      const recentDocs = await ApiService.getRecentDocs(effectiveWsId, 3);
      if (isStaleInit()) return;
      if (recentDocs && recentDocs.length > 0) {
        await LocalDocStore.putBatch(recentDocs);
        if (isStaleInit()) return;
        registerKnownSubDocIdsFromDocs(recentDocs);
        console.log(`[IndexedDB] 成功快取最近 3 天的 ${recentDocs.length} 篇筆記`);
      }

      // 4. 圖譜與心智圖
      const gData = await ApiService.getGraph(effectiveWsId);
      if (isStaleInit()) return;
      graphData.value = gData;

      const mMap = await ApiService.getMindmap(effectiveWsId);
      if (isStaleInit()) return;
      mindmapData.value = mMap;

      // 5. 頁面刷新狀態恢復 (Rehydration：保證刷新頁面載入當前頁面與區塊錨點，不要回到首頁)
      const hash = typeof window !== 'undefined' ? window.location.hash : '';
      const parsedDocHash = parseDocHashRoute(hash);
      const folderMatch = hash ? hash.match(/#folder=([a-zA-Z0-9\-_]+)/) : null;
      const viewMatch = hash ? hash.match(/#view=([a-zA-Z0-9\-_]+)/) : null;

      if (parsedDocHash) {
        if (parsedDocHash.blockId) {
          requestJumpToBlock(parsedDocHash.docId, parsedDocHash.blockId);
        }
        await loadDoc(parsedDocHash.docId, true, { preserveBlockId: parsedDocHash.blockId });
      } else if (folderMatch && folderMatch[1]) {
        activeView.value = 'explorer';
        activeFolderId.value = folderMatch[1];
      } else if (viewMatch && viewMatch[1]) {
        const v = viewMatch[1];
        if (v === 'settings') {
          redirectSettingsViewToModal('explorer');
        } else if (['tasks', 'calendar', 'shared', 'graph', 'mindmap', 'explorer'].includes(v)) {
          activeView.value = v as any;
        }
      } else {
        // 若無 Hash，檢查 localStorage
        const lastView = typeof window !== 'undefined' ? localStorage.getItem('nraft_last_view') : null;
        const lastDocId = typeof window !== 'undefined' ? localStorage.getItem('nraft_active_doc_id') : null;
        const lastFolderId = typeof window !== 'undefined' ? localStorage.getItem('nraft_active_folder_id') : null;

        if (lastView === 'settings') {
          if (lastDocId && meta.docMeta?.[lastDocId]) {
            await loadDoc(lastDocId, true);
            if (!isStaleInit()) redirectSettingsViewToModal('editor');
          } else {
            redirectSettingsViewToModal('explorer');
          }
        } else if (lastView === 'editor' && lastDocId && meta.docMeta?.[lastDocId]) {
          await loadDoc(lastDocId, true, { historyMode: 'replace' });
        } else if (lastView === 'explorer' && lastFolderId) {
          activeView.value = 'explorer';
          activeFolderId.value = lastFolderId;
          if (
            lastFolderId !== 'all' &&
            lastFolderId !== 'trash' &&
            lastFolderId !== 'folder-root' &&
            !lastFolderId.startsWith('tag:')
          ) {
            updateLocationHash(`#folder=${lastFolderId}`, 'replace');
          }
        } else if (lastView && ['tasks', 'calendar', 'shared', 'graph', 'mindmap'].includes(lastView)) {
          activeView.value = lastView as any;
        } else {
          activeView.value = 'explorer';
        }
      }
    } catch (err) {
      console.error('初始化失敗:', err);
    }
  };

  // 載入筆記並自動同步分頁 (Tab) 與麵包屑階層（支援跨工作區唯讀/協作開啟而不切換主工作區 Session）
  const loadDoc = async (
    docId: string,
    switchView = true,
    options?: { targetWorkspaceId?: string; preserveBlockId?: string; historyMode?: 'push' | 'replace' }
  ) => {
    const seq = ++loadDocSeqRef.current;
    const startWsId = currentWorkspaceId.value;
    const fetchWsId = options?.targetWorkspaceId || startWsId;
    const isCrossWorkspaceDoc = Boolean(
      options?.targetWorkspaceId && options.targetWorkspaceId !== startWsId
    );
    const isStaleLoad = () =>
      seq !== loadDocSeqRef.current || startWsId !== currentWorkspaceId.value;

    const preserveBreadcrumbs = consumeBreadcrumbNavTarget(docId);
    const syncBreadcrumbs = (docObj?: Document | null) => {
      const metaMap = isCrossWorkspaceDoc ? undefined : workspaceMeta.value?.docMeta;
      docBreadcrumbs.value = preserveBreadcrumbs
        ? dedupeBreadcrumbs(docBreadcrumbs.value, docId, metaMap)
        : buildAncestryBreadcrumbs(docId, metaMap, docObj || null);
    };

    const loadPublicFallback = async () => {
      const pub = await ApiService.getPublicDoc(docId);
      if (isStaleLoad()) return false;
      if (pub && pub.document) {
        applySharedDocPayload(pub, preserveBreadcrumbs);
        if (options?.preserveBlockId) {
          requestJumpToBlock(docId, options.preserveBlockId);
        }
        if (typeof window !== 'undefined') {
          syncDocLocationHash(docId, options?.preserveBlockId, options?.historyMode ?? 'push');
          localStorage.setItem('nraft_active_doc_id', docId);
          localStorage.setItem('nraft_last_view', 'editor');
        }
        return true;
      }
      return false;
    };

    try {
      // 未登入訪客或已處於公開分享閱讀視圖（且非主動從自身工作區開啟）時，直接走公開端點
      if (!token.value || (isSharedDocView.value && !options?.targetWorkspaceId)) {
        if (await loadPublicFallback()) return;
        if (isStaleLoad()) return;
      }

      syncBreadcrumbs(null);
      const cached = await LocalDocStore.getDoc(docId);
      if (isStaleLoad()) return;
      if (cached && (!cached.workspaceId || cached.workspaceId === fetchWsId)) {
        const metaSummary = isCrossWorkspaceDoc ? undefined : workspaceMeta.value?.docMeta?.[docId];
        const alignedCached =
          metaSummary && metaSummary.folderId !== undefined
            ? { ...cached, folderId: normalizeFolderId(metaSummary.folderId) }
            : { ...cached, folderId: normalizeFolderId(cached.folderId) };
        currentDoc.value = alignedCached;
        syncBreadcrumbs(alignedCached);
      }

      const res = await ApiService.getDoc(fetchWsId, docId);
      if (isStaleLoad()) return;

      const resolvedDoc: Document = {
        ...res.document,
        workspaceId: res.document.workspaceId || fetchWsId,
      };
      currentDoc.value = resolvedDoc;
      upsertSharedDoc(resolvedDoc);
      currentBacklinks.value = res.backlinks || [];
      lastSavedAt.value = resolvedDoc.updatedAt;
      syncBreadcrumbs(resolvedDoc);

      // 判定當前使用者對文檔之權限
      isSharedDocView.value = false;
      const userEmail = (currentUser.value?.email || '').toLowerCase();
      const docOwner = (resolvedDoc.ownerEmail || '').toLowerCase();
      const wsOwner = (workspaceMeta.value?.ownerEmail || '').toLowerCase();

      if (res.role) {
        currentDocRole.value = res.role;
      } else if (userEmail && (userEmail === docOwner || (!isCrossWorkspaceDoc && userEmail === wsOwner))) {
        currentDocRole.value = 'owner';
      } else if (userEmail && resolvedDoc.collaborators?.some(c => c.email.toLowerCase() === userEmail && c.role === 'editor')) {
        currentDocRole.value = 'editor';
      } else if (userEmail && resolvedDoc.collaborators?.some(c => c.email.toLowerCase() === userEmail && c.role === 'viewer')) {
        currentDocRole.value = 'viewer';
      } else if (!isCrossWorkspaceDoc && token.value && (!resolvedDoc.ownerEmail || resolvedDoc.workspaceId === currentWorkspaceId.value)) {
        // 在自己的工作區內部，已登入用戶預設具有 owner 權限
        currentDocRole.value = 'owner';
      } else if (resolvedDoc.collaborationMode === 'link_edit') {
        currentDocRole.value = 'editor';
      } else if (resolvedDoc.collaborationMode === 'link_view' || resolvedDoc.isPublic) {
        currentDocRole.value = 'viewer';
      } else if (!token.value || isCrossWorkspaceDoc) {
        currentDocRole.value = 'viewer';
      } else {
        currentDocRole.value = 'owner';
      }

      await LocalDocStore.putDoc(resolvedDoc);
      if (isStaleLoad()) return;

      // 分頁管理：在 TabBar 中新增或聚焦此筆記 Tab
      const tabId = `tab-doc-${docId}`;
      const existingTab = openTabs.value.find((t) => t.id === tabId);
      if (!existingTab) {
        const newTab: AppTab = {
          id: tabId,
          title: resolvedDoc.title || '未命名頁面',
          type: 'doc',
          docId: docId,
          workspaceId: isCrossWorkspaceDoc ? fetchWsId : undefined,
          closable: true,
        };
        openTabs.value = [...openTabs.value, newTab];
      }

      if (switchView) {
        activeTabId.value = tabId;
        activeView.value = 'editor';
        if (!isSharedDocView.value) {
          sidebarCollapsed.value = isTabletDown.value;
          editorLeftSidebarMode.value = 'document';
        }
      } else if (activeView.value === 'editor') {
        activeTabId.value = tabId;
      }

      if (typeof window !== 'undefined') {
        syncDocLocationHash(docId, options?.preserveBlockId, options?.historyMode ?? 'push');
        localStorage.setItem('nraft_active_doc_id', docId);
        localStorage.setItem('nraft_last_view', 'editor');
      }
    } catch (err) {
      if (isStaleLoad()) return;
      // 若工作區端點存取失敗（例如未登入或訪客存取跨空間分享文檔），降級嘗試公開端點
      try {
        if (await loadPublicFallback()) return;
      } catch (pubErr) {
        console.warn('載入文檔失敗，使用本機快照:', err, pubErr);
      }
    }
  };

  const normalizeDocTagList = (raw?: string[] | null): string[] =>
    Array.isArray(raw)
      ? Array.from(
          new Set(
            raw
              .map((t) => (typeof t === 'string' ? t.trim().replace(/^#+/, '') : ''))
              .filter(Boolean)
          )
        )
      : [];

  const cleanupOrphanWorkspaceTags = (
    candidateRemovedTags: string[],
    docMetaMap: Record<string, DocSummary> | undefined
  ) => {
    const cleanCandidates = normalizeDocTagList(candidateRemovedTags);
    if (cleanCandidates.length === 0) return;

    const activeReferencedTags = new Set<string>();
    for (const summary of Object.values(docMetaMap || {})) {
      if (!summary || (summary.deletedAt && summary.deletedAt > 0)) continue;
      for (const rawTag of summary.tags || []) {
        const clean = typeof rawTag === 'string' ? rawTag.trim().replace(/^#+/, '') : '';
        if (clean) activeReferencedTags.add(clean);
      }
    }

    const orphanTags = cleanCandidates.filter((tag) => !activeReferencedTags.has(tag));
    if (orphanTags.length === 0) return;

    removeWorkspaceTags(orphanTags);

    const currentActiveTag = activeTag.value ? activeTag.value.trim().replace(/^#+/, '') : null;
    const activeFolderTag = activeFolderId.value.startsWith('tag:')
      ? activeFolderId.value.slice(4).trim().replace(/^#+/, '')
      : null;
    if (
      (currentActiveTag && orphanTags.includes(currentActiveTag)) ||
      (activeFolderTag && orphanTags.includes(activeFolderTag))
    ) {
      activeTag.value = null;
      activeFolderId.value = 'all';
      if (typeof window !== 'undefined') {
        localStorage.setItem('nraft_active_folder_id', 'all');
      }
    }
  };

  const handleSaveDoc = async (doc: Document) => {
    if (currentDocRole.value === 'viewer') {
      console.warn('唯讀模式下禁止儲存文檔');
      return;
    }
    inFlightSaveCountRef.current += 1;
    if (!isSaving.value) {
      isSaving.value = true;
    }
    const preSaveWsId = currentWorkspaceId.value;
    const targetSaveWsId = doc.workspaceId || preSaveWsId;
    const isCrossWorkspaceSave = Boolean(targetSaveWsId && preSaveWsId && targetSaveWsId !== preSaveWsId);
    const preSaveFolderSeq = getDocFolderMutationSeq(doc.id);
    const preSaveContentSeq = getDocContentMutationSeq(doc.id);
    const saveReqSeq = (saveDocReqSeqByDocRef.current.get(doc.id) || 0) + 1;
    saveDocReqSeqByDocRef.current.set(doc.id, saveReqSeq);
    try {
      const prevDocSnapshot =
        sharedDocsCache.value[doc.id] || (currentDoc.value?.id === doc.id ? currentDoc.value : null);
      const prevSubIds = extractSubDocIdsFromBlocks(prevDocSnapshot?.blocks, doc.id);
      const prevMetaEntry = !isCrossWorkspaceSave ? workspaceMeta.value?.docMeta?.[doc.id] : undefined;
      // BlockEditor 在呼叫 onSave 前已先更新 sharedDocsCache，因此優先以 workspaceMeta.docMeta 紀錄本次存檔前的舊標籤
      const prevDocTags = prevMetaEntry
        ? normalizeDocTagList(prevMetaEntry.tags)
        : normalizeDocTagList(prevDocSnapshot?.tags);
      const incomingTags = normalizeDocTagList(doc.tags);
      const docToSave: Document = {
        ...doc,
        tags: incomingTags,
      };

      if (
        currentDoc.value?.id === docToSave.id &&
        getDocContentMutationSeq(docToSave.id) === preSaveContentSeq &&
        currentDoc.value !== docToSave
      ) {
        currentDoc.value = docToSave;
      }

      // 樂觀同步 workspaceMeta 標籤並清理歸零孤兒標籤，確保刪掉 #標籤 後卡片與側邊欄即時更新無殘留
      if (!isCrossWorkspaceSave && workspaceMeta.value?.docMeta?.[docToSave.id]) {
        const currentSummary = workspaceMeta.value.docMeta[docToSave.id];
        const currentSummaryTags = normalizeDocTagList(currentSummary.tags);
        const optimisticTagsChanged =
          currentSummaryTags.length !== incomingTags.length ||
          currentSummaryTags.some((t, idx) => t !== incomingTags[idx]);
        if (optimisticTagsChanged) {
          const optimisticDocMeta = {
            ...workspaceMeta.value.docMeta,
            [docToSave.id]: {
              ...currentSummary,
              tags: incomingTags,
            },
          };
          workspaceMeta.value = {
            ...workspaceMeta.value,
            docMeta: optimisticDocMeta,
          };
          const optimisticRemoved = prevDocTags.filter((t) => !incomingTags.includes(t));
          if (optimisticRemoved.length > 0) {
            cleanupOrphanWorkspaceTags(optimisticRemoved, optimisticDocMeta);
          }
        }
      }

      let saved: Document;
      try {
        saved = await ApiService.saveDoc(targetSaveWsId, docToSave);
      } catch (wsErr) {
        // 若空間無權限或跨空間公開協作，降級使用公開端點儲存
        saved = await ApiService.savePublicDoc(docToSave.id, docToSave);
      }

      // 防止切換工作區後的過期存檔回應污染新工作區狀態
      if (currentWorkspaceId.value !== preSaveWsId) {
        return;
      }

      // 核心競態防護：若網路存檔飛行期間使用者又繼續編輯標題或內文，或已有更新的存檔請求發出，
      // 絕不以舊的伺服器回應倒蓋正在編輯的 currentDoc / LocalDocStore / sharedDocsCache，杜絕游標跳動與文字回退！
      const contentMutatedInFlight = getDocContentMutationSeq(saved.id) !== preSaveContentSeq;
      const isStaleSaveResponse = saveDocReqSeqByDocRef.current.get(saved.id) !== saveReqSeq;
      if (contentMutatedInFlight || isStaleSaveResponse) {
        lastSavedAt.value = saved.updatedAt;
        return;
      }

      // 防止 in-flight 存檔回應把「存檔期間剛剛移動或移出工作區」的文件打回舊資料夾
      const folderMutatedInFlight = getDocFolderMutationSeq(saved.id) !== preSaveFolderSeq;
      if (!isCrossWorkspaceSave && folderMutatedInFlight) {
        const latestMetaEntry = workspaceMeta.value?.docMeta?.[saved.id];
        if (workspaceMeta.value?.docMeta && !latestMetaEntry) {
          // 文件已在存檔期間跨工作區移出，不再回寫至來源工作區快取
          return;
        }
        if (latestMetaEntry) {
          saved = {
            ...saved,
            folderId: normalizeFolderId(latestMetaEntry.folderId),
          };
        }
      } else {
        saved = {
          ...saved,
          folderId: normalizeFolderId(saved.folderId),
        };
      }

      // 後端 Go struct Tags 具 omitempty，空陣列會省略 JSON key；一律顯式正規化為 []，杜絕舊標籤殘留
      const savedTags = normalizeDocTagList(saved.tags);
      saved = {
        ...saved,
        tags: savedTags,
      };

      lastSavedAt.value = saved.updatedAt;
      upsertSharedDoc(saved);
      LocalDocStore.putDoc(saved).catch(() => {});
      if (currentDoc.value?.id === saved.id) {
        currentDoc.value = saved;
      }

      if (isCrossWorkspaceSave) {
        openTabs.value = openTabs.value.map((t) =>
          t.docId === saved.id ? { ...t, title: saved.title || '未命名頁面' } : t
        );
        return;
      }

      const nextSubIds = extractSubDocIdsFromBlocks(saved.blocks, saved.id);
      const nextSubSet = new Set(nextSubIds);
      const removedSubIds = prevSubIds.filter((id) => !nextSubSet.has(id));

      if (workspaceMeta.value) {
        const nextDocMeta = { ...(workspaceMeta.value.docMeta || {}) };
        const prevSummary = nextDocMeta[saved.id] || ({} as any);
        nextDocMeta[saved.id] = {
          ...prevSummary,
          id: saved.id,
          folderId: saved.folderId,
          title: saved.title,
          createdAt: saved.createdAt,
          updatedAt: saved.updatedAt,
          isPublic: saved.isPublic,
          publicSlug: saved.publicSlug,
          publicUrl: saved.publicUrl,
          tags: savedTags,
          coverImage: saved.coverImage || saved.coverUrl,
          coverUrl: saved.coverUrl || saved.coverImage,
          icon: saved.icon,
          pageStyle: saved.pageStyle,
          docBg: saved.docBg,
          docCardBg: saved.docCardBg,
          docTextColor: saved.docTextColor,
          docFont: saved.docFont,
          dividerStyle: saved.dividerStyle,
          themePreset: saved.themePreset,
          fullWidth: saved.fullWidth,
          order: saved.order ?? prevSummary.order,
          isTask: saved.isTask,
          taskChecked: saved.taskChecked,
          taskCanceled: saved.taskCanceled,
          taskCategory: saved.taskCategory,
          taskSchedule: saved.taskSchedule,
          taskDueDate: saved.taskDueDate,
          taskReminder: saved.taskReminder,
          taskFlag: saved.taskFlag,
          revision: saved.revision ?? prevSummary.revision,
          dailyDate: saved.dailyDate ?? prevSummary.dailyDate,
          sourceDocId: saved.sourceDocId ?? prevSummary.sourceDocId,
          sourceBlockId: saved.sourceBlockId ?? prevSummary.sourceBlockId,
          taskStatus: saved.taskStatus,
          taskScheduledIso: saved.taskScheduledIso,
          taskDueIso: saved.taskDueIso,
          taskReminderAt: saved.taskReminderAt,
          parentDocId: saved.parentDocId ?? prevSummary.parentDocId,
          isSubDoc: saved.isSubDoc ?? prevSummary.isSubDoc,
        };
        for (const subId of nextSubIds) {
          if (nextDocMeta[subId]) {
            nextDocMeta[subId] = {
              ...nextDocMeta[subId],
              isSubDoc: true,
              parentDocId: saved.id,
              // 若剛刪塊後透過 Undo 復原，將本地軟刪除標記清零
              deletedAt: 0,
            };
          }
        }
        // 同步將刪塊移除的 SubDoc（及其子孫）標記為軟刪除並清理快取，與後端級聯一致
        if (removedSubIds.length > 0) {
          const nowSec = Math.floor(Date.now() / 1000);
          const toSoftDelete = new Set<string>();
          for (const remId of removedSubIds) {
            toSoftDelete.add(remId);
            for (const descId of collectDescendantIdsInMeta(remId, nextDocMeta, sharedDocsCache.value)) {
              if (!nextSubSet.has(descId)) toSoftDelete.add(descId);
            }
          }
          // 檢查是否仍被其他已快取的活躍文件引用，避免誤清副本共享子頁
          const referencedElsewhere = new Set<string>();
          for (const [otherId, otherDoc] of Object.entries(sharedDocsCache.value)) {
            if (otherId === saved.id || toSoftDelete.has(otherId)) continue;
            if (otherDoc?.deletedAt && otherDoc.deletedAt > 0) continue;
            if (nextDocMeta[otherId]?.deletedAt && nextDocMeta[otherId].deletedAt! > 0) continue;
            for (const refId of extractSubDocIdsFromBlocks(otherDoc?.blocks, otherId)) {
              referencedElsewhere.add(refId);
            }
          }
          const cleanedIds: string[] = [];
          for (const delId of toSoftDelete) {
            if (referencedElsewhere.has(delId)) continue;
            if (nextDocMeta[delId]) {
              nextDocMeta[delId] = {
                ...nextDocMeta[delId],
                deletedAt: nowSec,
                isPublic: false,
                isSubDoc: true,
                parentDocId: nextDocMeta[delId].parentDocId || saved.id,
              };
            }
            cleanedIds.push(delId);
          }
          if (cleanedIds.length > 0) {
            removeSharedDocs(cleanedIds);
            for (const delId of cleanedIds) {
              LocalDocStore.deleteDoc(delId).catch(() => {});
            }
          }
        }
        workspaceMeta.value = {
          ...workspaceMeta.value,
          docMeta: nextDocMeta,
        };
        const removedTagsAfterSave = prevDocTags.filter((t) => !savedTags.includes(t));
        if (removedTagsAfterSave.length > 0) {
          cleanupOrphanWorkspaceTags(removedTagsAfterSave, nextDocMeta);
        }
      }

      // 同步更新 Tab 標題
      openTabs.value = openTabs.value.map((t) =>
        t.docId === saved.id ? { ...t, title: saved.title || '未命名頁面' } : t
      );

      // Pre-P0 消除存檔讀放大：僅於當前正檢視圖譜／心智圖時按需更新，切入該視圖時已由 useEffect 負責刷新
      if (activeView.value === 'graph') {
        ApiService.getGraph(currentWorkspaceId.value).then((g) => (graphData.value = g)).catch(() => {});
      } else if (activeView.value === 'mindmap') {
        ApiService.getMindmap(currentWorkspaceId.value).then((m) => (mindmapData.value = m)).catch(() => {});
      }
    } catch (err) {
      console.error('儲存文檔失敗:', err);
    } finally {
      inFlightSaveCountRef.current = Math.max(0, inFlightSaveCountRef.current - 1);
      if (inFlightSaveCountRef.current === 0 && isSaving.value) {
        isSaving.value = false;
      }
    }
  };

  const isVirtualExplorerFolder = (fId?: string | null): boolean => {
    const trimmed = (fId || '').trim();
    if (!trimmed) return true;
    return (
      trimmed === 'all' ||
      trimmed === 'folders-canvas' ||
      trimmed === 'folder-root' ||
      trimmed === 'root' ||
      trimmed === 'trash' ||
      trimmed.startsWith('tag:')
    );
  };

  const handleNewDoc = async (title = '無標題文件', folderId?: string) => {
    try {
      const candidateFolder = folderId !== undefined ? folderId : activeFolderId.value;
      const normalizedCandidate = normalizeFolderId(candidateFolder);
      const targetFolderId =
        normalizedCandidate && !isVirtualExplorerFolder(normalizedCandidate)
          ? normalizedCandidate
          : undefined;
      const newDoc = await ApiService.quickCreateDoc(currentWorkspaceId.value, title, targetFolderId);
      clearBreadcrumbNavTarget();
      docBreadcrumbs.value = [];
      isSharedDocView.value = false;
      currentDoc.value = newDoc;
      currentDocRole.value = 'owner';
      currentBacklinks.value = [];
      lastSavedAt.value = newDoc.updatedAt;

      if (workspaceMeta.value) {
        workspaceMeta.value = {
          ...workspaceMeta.value,
          docMeta: {
            ...(workspaceMeta.value.docMeta || {}),
            [newDoc.id]: {
              id: newDoc.id,
              folderId: newDoc.folderId,
              title: newDoc.title,
              createdAt: newDoc.createdAt,
              updatedAt: newDoc.updatedAt,
              isPublic: newDoc.isPublic,
              publicSlug: newDoc.publicSlug,
              publicUrl: newDoc.publicUrl,
            },
          },
        };
      }

      // 加入並切換到新 Tab
      const tabId = `tab-doc-${newDoc.id}`;
      const newTab: AppTab = {
        id: tabId,
        title: newDoc.title,
        type: 'doc',
        docId: newDoc.id,
        closable: true,
      };
      openTabs.value = [...openTabs.value, newTab];
      activeTabId.value = tabId;
      activeView.value = 'editor';
      sidebarCollapsed.value = isTabletDown.value;
      editorLeftSidebarMode.value = 'document';
      if (typeof window !== 'undefined') {
        syncDocLocationHash(newDoc.id, undefined, 'push');
        localStorage.setItem('nraft_active_doc_id', newDoc.id);
        localStorage.setItem('nraft_last_view', 'editor');
      }
    } catch (err) {
      console.error('新建筆記失敗:', err);
    }
  };

  // 資料夾新增
  const handleCreateFolder = async (name: string, explicitParentId?: string) => {
    try {
      const wsId = currentWorkspaceId.value;
      const candidateActive = activeFolderId.value;
      const isVirtual =
        !candidateActive ||
        candidateActive === 'all' ||
        candidateActive === 'folders-canvas' ||
        candidateActive === 'folder-root' ||
        candidateActive === 'root' ||
        candidateActive === 'trash' ||
        candidateActive.startsWith('tag:');
      const parentId =
        explicitParentId !== undefined
          ? normalizeFolderId(explicitParentId) || undefined
          : !isVirtual
          ? candidateActive
          : undefined;
      const res = await ApiService.createFolder(wsId, name, parentId);
      if (res.code === 0 && res.data) {
        applyLocalFolderCreate(res.data, wsId);
        toastMessage.value = { text: `已建立資料夾「${name}」` };
        ApiService.getMindmap(wsId).then((m) => (mindmapData.value = m)).catch(() => {});
      } else {
        toastMessage.value = { text: res.error || '建立資料夾失敗' };
      }
    } catch (err) {
      console.error('建立資料夾失敗:', err);
      toastMessage.value = { text: '建立資料夾時發生異常' };
    }
  };

  // 資料夾重新命名（支援局部欄位更新並同步跨分頁）
  const handleRenameFolder = async (folderId: string, nextName: string) => {
    const trimmed = nextName.trim();
    if (!trimmed) return;
    const wsId = currentWorkspaceId.value;
    const existing = workspaceMeta.value?.folders?.find((f) => f.id === folderId);
    if (!existing || existing.name === trimmed) return;

    applyLocalFolderUpdate({ ...existing, name: trimmed }, wsId, false);
    try {
      const updated = await ApiService.updateFolder(wsId, folderId, { name: trimmed });
      applyLocalFolderUpdate(updated || { ...existing, name: trimmed }, wsId, true);
      toastMessage.value = { text: `已重新命名為「${trimmed}」` };
      ApiService.getMindmap(wsId).then((m) => (mindmapData.value = m)).catch(() => {});
    } catch (err: any) {
      applyLocalFolderUpdate(existing, wsId, false);
      toastMessage.value = { text: `重新命名資料夾失敗：${err?.message || '請稍後再試'}` };
    }
  };

  // 資料夾外觀更新（圖示與顏色）
  const handleUpdateFolderAppearance = async (
    folderId: string,
    patch: { icon?: string; color?: string }
  ) => {
    const wsId = currentWorkspaceId.value;
    const existing = workspaceMeta.value?.folders?.find((f) => f.id === folderId);
    if (!existing) return;

    const optimistic = { ...existing, ...patch };
    applyLocalFolderUpdate(optimistic, wsId, false);
    try {
      const updated = await ApiService.updateFolder(wsId, folderId, patch);
      applyLocalFolderUpdate(updated || optimistic, wsId, true);
    } catch (err: any) {
      applyLocalFolderUpdate(existing, wsId, false);
      toastMessage.value = { text: `更新資料夾外觀失敗：${err?.message || '請稍後再試'}` };
    }
  };

  // 移動資料夾父層
  const handleMoveFolder = async (folder: Folder, targetParentId: string) => {
    const wsId = currentWorkspaceId.value;
    const normalizedParent = normalizeFolderId(targetParentId);
    const updated = await ApiService.updateFolder(wsId, folder.id, {
      parentId: normalizedParent,
    });
    applyLocalFolderUpdate(updated || { ...folder, parentId: normalizedParent }, wsId, true);
    const targetName = normalizedParent
      ? workspaceMeta.value?.folders?.find((f) => f.id === normalizedParent)?.name || '目標資料夾'
      : '頂層根目錄';
    toastMessage.value = { text: `已將「${folder.name}」移至「${targetName}」` };
    ApiService.getMindmap(wsId).then((m) => (mindmapData.value = m)).catch(() => {});
  };

  // 資料夾刪除（支援保留文件或連同移至垃圾桶雙模式）
  const handleDeleteFolder = async (
    folderId: string,
    mode: 'move_to_root' | 'trash_docs' = 'move_to_root'
  ) => {
    try {
      const wsId = currentWorkspaceId.value;
      const res = await ApiService.deleteFolder(wsId, folderId, mode);
      if (res.code === 0) {
        const deletedFolderIds =
          Array.isArray(res.deletedFolderIds) && res.deletedFolderIds.length > 0
            ? res.deletedFolderIds
            : [folderId];
        const trashedDocIds = Array.isArray(res.trashedDocIds) ? res.trashedDocIds : [];
        const wasCurrentDocTrashed = Boolean(
          currentDoc.value && trashedDocIds.includes(currentDoc.value.id)
        );

        await applyLocalFolderDelete(folderId, wsId, true, {
          mode,
          deletedFolderIds,
          trashedDocIds,
          onCloseTab: handleCloseTab,
        });

        if (deletedFolderIds.includes(activeFolderId.value)) {
          activeFolderId.value = 'all';
          if (typeof window !== 'undefined' && window.location.hash.startsWith('#folder=')) {
            window.location.hash = '';
            localStorage.setItem('nraft_active_folder_id', 'all');
          }
        }
        if (wasCurrentDocTrashed && activeView.value === 'editor') {
          const remainingDocTab = openTabs.value.find((t) => t.type === 'doc' && t.docId);
          if (remainingDocTab) {
            handleSelectTab(remainingDocTab);
          } else {
            activeView.value = 'explorer';
            activeTabId.value = 'tab-all';
          }
        }

        toastMessage.value = {
          text:
            mode === 'trash_docs'
              ? `資料夾與內部 ${trashedDocIds.length} 篇文件已移至垃圾桶`
              : '資料夾已刪除，內部文件已移至未分類',
        };
        ApiService.getGraph(wsId).then((g) => (graphData.value = g)).catch(() => {});
        ApiService.getMindmap(wsId).then((m) => (mindmapData.value = m)).catch(() => {});
      } else {
        toastMessage.value = { text: res.error || '刪除資料夾失敗' };
      }
    } catch (err: any) {
      console.error('刪除資料夾失敗:', err);
      toastMessage.value = { text: `刪除資料夾失敗：${err?.message || '發生異常'}` };
    }
  };

  // 開啟應用型插件工作台分頁（N-1 / N-2）
  const handleOpenPluginApp = (pluginId: string, pluginName?: string) => {
    if (!pluginId || !isPluginActive(pluginId)) return;
    const tabId = `tab-plugin-${pluginId}`;
    const existing = openTabs.value.find(
      (t) => t.id === tabId || (t.type === 'plugin' && t.pluginId === pluginId)
    );
    if (existing) {
      activeTabId.value = existing.id;
    } else {
      const newTab: AppTab = {
        id: tabId,
        title: pluginName || pluginId,
        type: 'plugin',
        pluginId,
        closable: true,
      };
      openTabs.value = [...openTabs.value, newTab];
      activeTabId.value = newTab.id;
    }
    loadDocSeqRef.current += 1;
    if (isSharedDocView.value || currentDocRole.value === 'viewer') {
      isSharedDocView.value = false;
      currentDoc.value = null;
      currentDocRole.value = 'owner';
    }
    activePluginId.value = pluginId;
    activeView.value = 'plugin';
    sidebarCollapsed.value = isTabletDown.value;
  };

  // TabBar 分頁操作
  const handleSelectTab = (tab: AppTab) => {
    const nextSidebarCollapsed = isTabletDown.value;
    if (tab.type === 'settings') {
      redirectSettingsViewToModal(getSafeBackgroundView());
      sidebarCollapsed.value = nextSidebarCollapsed;
      return;
    }
    activeTabId.value = tab.id;
    if (tab.type !== 'doc') {
      loadDocSeqRef.current += 1;
      if (isSharedDocView.value || currentDocRole.value === 'viewer') {
        isSharedDocView.value = false;
        currentDoc.value = null;
        currentDocRole.value = 'owner';
      }
    }
    if (tab.type === 'all') {
      activeView.value = 'explorer';
      activeFolderId.value = 'all';
      sidebarCollapsed.value = nextSidebarCollapsed;
      if (typeof window !== 'undefined') {
        window.location.hash = '';
        localStorage.setItem('nraft_last_view', 'explorer');
        localStorage.removeItem('nraft_active_doc_id');
      }
    } else if (tab.type === 'folders') {
      activeView.value = 'explorer';
      activeFolderId.value = 'folders-canvas';
      sidebarCollapsed.value = nextSidebarCollapsed;
    } else if (tab.type === 'graph') {
      activeView.value = 'graph';
      sidebarCollapsed.value = nextSidebarCollapsed;
      if (typeof window !== 'undefined') {
        window.location.hash = '#view=graph';
        localStorage.setItem('nraft_last_view', 'graph');
        localStorage.removeItem('nraft_active_doc_id');
      }
    } else if (tab.type === 'mindmap') {
      activeView.value = 'mindmap';
      sidebarCollapsed.value = nextSidebarCollapsed;
      if (typeof window !== 'undefined') {
        window.location.hash = '#view=mindmap';
        localStorage.setItem('nraft_last_view', 'mindmap');
        localStorage.removeItem('nraft_active_doc_id');
      }
    } else if (tab.type === 'tasks') {
      activeView.value = 'tasks';
      sidebarCollapsed.value = nextSidebarCollapsed;
      if (typeof window !== 'undefined') {
        window.location.hash = '#view=tasks';
        localStorage.setItem('nraft_last_view', 'tasks');
        localStorage.removeItem('nraft_active_doc_id');
      }
    } else if (tab.type === 'calendar') {
      activeView.value = 'calendar';
      sidebarCollapsed.value = nextSidebarCollapsed;
      if (typeof window !== 'undefined') {
        window.location.hash = '#view=calendar';
        localStorage.setItem('nraft_last_view', 'calendar');
        localStorage.removeItem('nraft_active_doc_id');
      }
    } else if (tab.type === 'shared') {
      activeView.value = 'shared';
      sidebarCollapsed.value = nextSidebarCollapsed;
      if (typeof window !== 'undefined') {
        window.location.hash = '#view=shared';
        localStorage.setItem('nraft_last_view', 'shared');
        localStorage.removeItem('nraft_active_doc_id');
      }
    } else if (tab.type === 'plugin' && tab.pluginId) {
      if (isPluginActive(tab.pluginId) && getWorkspacePluginAppComponent(tab.pluginId)) {
        activePluginId.value = tab.pluginId;
        activeView.value = 'plugin';
        sidebarCollapsed.value = nextSidebarCollapsed;
      } else {
        activePluginId.value = null;
        activeView.value = 'explorer';
        openTabs.value = openTabs.value.filter((t) => t.id !== tab.id);
        const allTab = openTabs.value.find((t) => t.type === 'all');
        activeTabId.value = allTab ? allTab.id : 'tab-all';
      }
    } else if (tab.type === 'doc' && tab.docId) {
      loadDoc(
        tab.docId,
        true,
        tab.workspaceId && tab.workspaceId !== currentWorkspaceId.value
          ? { targetWorkspaceId: tab.workspaceId }
          : undefined
      );
    }
  };

  const handleCloseTab = (tabId: string) => {
    const closedTab = openTabs.value.find((t) => t.id === tabId);
    const remaining = openTabs.value.filter((t) => t.id !== tabId);
    openTabs.value = remaining;

    if (closedTab?.type === 'plugin' && closedTab.pluginId && activePluginId.value === closedTab.pluginId) {
      activePluginId.value = null;
    }

    // 若關閉的是當前作用分頁：位於編輯器或插件工作台時切回下一個分頁；其餘視圖保持原視圖
    if (activeTabId.value === tabId) {
      const nextTab = remaining[remaining.length - 1] || { id: 'tab-all', title: '所有文件', type: 'all' as const };
      if (activeView.value === 'editor' || activeView.value === 'plugin') {
        handleSelectTab(nextTab);
      } else {
        const allTab = remaining.find((t) => t.type === 'all') || nextTab;
        activeTabId.value = allTab.id;
      }
    }
  };

  // 發布邏輯
  const handlePublishSubmit = async () => {
    const targetDocId = currentDoc.value?.id;
    const targetFolderId = currentDoc.value?.folderId;
    const targetWsId = currentWorkspaceId.value;
    if (!targetDocId || isPublishing.value) return;
    isPublishing.value = true;
    try {
      if (isPublishingFolder) {
        const res = await ApiService.publishFolder(targetWsId, targetFolderId || '');
        if (currentWorkspaceId.value !== targetWsId) return;
        if (res.code === 0 && res.data) {
          setPublishResultURL(res.data.siteUrl);
          setIsCloudflareDeployed(!!res.data.deployedToCloudflare);
          toastMessage.value = {
            text: '已發布整份站點至 Cloudflare R2',
            url: res.data.siteUrl,
          };
          showPublishModal.value = false;
        }
      } else {
        const res = await ApiService.publishDoc(targetWsId, targetDocId, publishSlug);
        if (currentWorkspaceId.value !== targetWsId) return;
        if (res.code === 0 && res.data) {
          const pubUrl = res.data.url;
          if (currentDoc.value?.id === targetDocId) {
            setPublishResultURL(pubUrl);
            setIsCloudflareDeployed(!!res.data.deployedToCloudflare);
            const nextDoc: Document = {
              ...currentDoc.value,
              publicUrl: pubUrl,
              publicSlug: res.data.slug,
              isPublic: true,
            };
            currentDoc.value = nextDoc;
            LocalDocStore.putDoc(nextDoc).catch(() => {});
          }
          if (workspaceMeta.value?.docMeta?.[targetDocId]) {
            workspaceMeta.value = {
              ...workspaceMeta.value,
              docMeta: {
                ...workspaceMeta.value.docMeta,
                [targetDocId]: {
                  ...workspaceMeta.value.docMeta[targetDocId],
                  isPublic: true,
                  publicUrl: pubUrl,
                  publicSlug: res.data.slug,
                },
              },
            };
          }
          toastMessage.value = {
            text: '已成功發布至 Cloudflare R2 (公開存取)',
            url: pubUrl,
          };
          showPublishModal.value = false;
        } else {
          toastMessage.value = { text: '發布失敗：' + (res.error || '伺服器未回應') };
        }
      }
    } catch (err: any) {
      if (currentWorkspaceId.value === targetWsId) {
        toastMessage.value = { text: '發布連線失敗：' + (err.message || '未知錯誤') };
      }
    } finally {
      isPublishing.value = false;
    }
  };

  // 取消公開（轉回私有狀態）
  const handleUnpublishDoc = async () => {
    const targetDocId = currentDoc.value?.id;
    const targetWsId = currentWorkspaceId.value;
    if (!targetDocId || isPublishing.value) return;
    isPublishing.value = true;
    try {
      const res = await ApiService.unpublishDoc(targetWsId, targetDocId);
      if (currentWorkspaceId.value !== targetWsId) return;
      if (!res || res.code === 0 || res.code === undefined) {
        if (currentDoc.value?.id === targetDocId) {
          setPublishResultURL('');
          setIsCloudflareDeployed(false);
          const nextDoc: Document = {
            ...currentDoc.value,
            isPublic: false,
            publicUrl: '',
            publicSlug: '',
          };
          currentDoc.value = nextDoc;
          LocalDocStore.putDoc(nextDoc).catch(() => {});
        }
        if (workspaceMeta.value?.docMeta?.[targetDocId]) {
          workspaceMeta.value = {
            ...workspaceMeta.value,
            docMeta: {
              ...workspaceMeta.value.docMeta,
              [targetDocId]: {
                ...workspaceMeta.value.docMeta[targetDocId],
                isPublic: false,
                publicUrl: '',
                publicSlug: '',
              },
            },
          };
        }
        toastMessage.value = { text: '已取消公開，文件本體完整保留於工作區中' };
      } else {
        toastMessage.value = { text: '取消公開失敗：' + (res.error || '請稍後再試') };
      }
    } catch (err: any) {
      if (currentWorkspaceId.value === targetWsId) {
        toastMessage.value = { text: '取消公開失敗：' + (err.message || '未知錯誤') };
      }
    } finally {
      isPublishing.value = false;
    }
  };

  // 右鍵選單操作
  const handleOpenInNewTab = (st: ContextMenuState) => {
    if (st.isPublic && st.publicUrl) {
      if (!isSafeInlineUrl(st.publicUrl)) {
        toastMessage.value = { text: '偵測到不安全的公開連結，已阻擋開啟' };
        return;
      }
      window.open(st.publicUrl, '_blank', 'noopener,noreferrer');
    } else {
      toastMessage.value = { text: '此文件目前為私有，尚未公開發佈' };
    }
  };

  const handleCopyLink = (st: ContextMenuState) => {
    const url =
      st.type === 'folder'
        ? `${window.location.origin}/#folder=${st.targetId}`
        : (st.isPublic && st.publicUrl) || `${window.location.origin}/#doc=${st.targetId}`;
    navigator.clipboard.writeText(url).then(() => {
      toastMessage.value = { text: '連結已複製至剪貼簿', url };
    });
  };

  const handleOpenFolderInNewTab = (st: ContextMenuState) => {
    const url = `${window.location.origin}/#folder=${st.targetId}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleTriggerRenameFolder = (st: ContextMenuState) => {
    if (!st.targetId || st.isRootFolder || st.targetId === 'folder-root') return;
    if (!(isMobile.value && mobileExplorerView.value === 'home')) {
      sidebarCollapsed.value = false;
      editorLeftSidebarMode.value = 'workspace';
    }
    editingFolderId.value = st.targetId;
  };

  const handleTriggerCreateSubfolder = (parentFolderId: string) => {
    sidebarCollapsed.value = false;
    editorLeftSidebarMode.value = 'workspace';
    creatingSubfolderParentId.value = parentFolderId;
  };

  const handleOpenMoveFolderModal = (st: ContextMenuState) => {
    const found = workspaceMeta.value?.folders?.find((f) => f.id === st.targetId);
    if (found) {
      setMoveFolderTarget(found);
    }
  };

  const handleToggleFolderTreeExpand = (folderId: string, expand: boolean) => {
    sidebarCollapsed.value = false;
    editorLeftSidebarMode.value = 'workspace';
    folderTreeExpandCommand.value = {
      folderId,
      expand,
      seq: (folderTreeExpandCommand.value?.seq || 0) + 1,
    };
  };

  const handlePublishFolderAction = async (st: ContextMenuState) => {
    if (isPublishing.value) return;
    isPublishing.value = true;
    try {
      const res = await ApiService.publishFolder(currentWorkspaceId.value, st.targetId);
      if (res.code === 0 && res.data?.siteUrl) {
        try {
          await navigator.clipboard.writeText(res.data.siteUrl);
        } catch {}
        toastMessage.value = {
          text: `已發佈「${st.title}」站點（共 ${res.data.pageCount || 0} 頁）`,
          url: res.data.siteUrl,
        };
      } else {
        toastMessage.value = { text: res.error || '發佈資料夾失敗' };
      }
    } catch (err: any) {
      toastMessage.value = { text: err?.message || '發佈資料夾失敗，請確認資料夾內已有文件' };
    } finally {
      isPublishing.value = false;
    }
  };

  const handleExportFolderZip = async (st: ContextMenuState) => {
    try {
      toastMessage.value = { text: `正在打包匯出「${st.title}」...` };
      const blob = await ApiService.downloadExportFolder(currentWorkspaceId.value, st.targetId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeTitle = (st.title || st.targetId).replace(/[\\/:*?"<>|]+/g, '_');
      a.download = `${safeTitle}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toastMessage.value = { text: `已匯出「${st.title}.zip」` };
    } catch (err: any) {
      toastMessage.value = { text: `匯出資料夾失敗：${err?.message || '請稍後再試'}` };
    }
  };

  const handleToggleFavorite = (st: ContextMenuState) => {
    const nextStarred = toggleStarredDoc(st.targetId);
    toastMessage.value = {
      text: nextStarred
        ? `已將「${st.title || '無標題文件'}」加入收藏`
        : `已從收藏中移除「${st.title || '無標題文件'}」`,
    };
  };

  const handleMoveToFolder = async (docId: string, folderId: string) => {
    const wsId = currentWorkspaceId.value;
    const normalizedTarget = normalizeFolderId(folderId);
    try {
      const res = await ApiService.moveDoc(wsId, docId, wsId, normalizedTarget);
      await applyLocalDocMove({
        docId,
        sourceWorkspaceId: wsId,
        targetWorkspaceId: wsId,
        targetFolderId: normalizedTarget,
        movedDoc: res?.document || null,
        movedSubDocIds: res?.movedSubDocIds,
        onCloseTab: handleCloseTab,
      });
      toastMessage.value = { text: '文件已成功移動' };
      ApiService.getGraph(wsId).then((g) => (graphData.value = g)).catch(() => {});
      ApiService.getMindmap(wsId).then((m) => (mindmapData.value = m)).catch(() => {});
    } catch (e: any) {
      console.error('移動文件失敗:', e);
      toastMessage.value = { text: `移動文件失敗：${e?.message || '請稍後再試'}` };
    }
  };

  const handleOpenMoveModal = (st: ContextMenuState) => {
    moveDocModalState.value = {
      isOpen: true,
      docId: st.targetId,
      docTitle: st.title,
      sourceWorkspaceId: currentWorkspaceId.value,
      currentFolderId: st.folderId || '',
    };
  };

  const handleQuickCreateDoc = async (
    title: string,
    folderId?: string,
    parentDocId?: string,
    isSubDoc?: boolean
  ) => {
    const newDoc = await ApiService.quickCreateDoc(
      currentWorkspaceId.value,
      title,
      folderId || '',
      parentDocId || '',
      isSubDoc || Boolean(parentDocId)
    );
    if (newDoc && workspaceMeta.value) {
      const updatedMeta = { ...workspaceMeta.value };
      updatedMeta.docMeta = {
        ...updatedMeta.docMeta,
        [newDoc.id]: {
          id: newDoc.id,
          folderId: newDoc.folderId,
          title: newDoc.title,
          createdAt: newDoc.createdAt,
          updatedAt: newDoc.updatedAt,
          isPublic: newDoc.isPublic,
          publicSlug: newDoc.publicSlug,
          publicUrl: newDoc.publicUrl,
          tags: newDoc.tags,
          isTask: newDoc.isTask,
          taskChecked: newDoc.taskChecked,
          taskSchedule: newDoc.taskSchedule,
          taskCategory: newDoc.taskCategory,
          taskFlag: newDoc.taskFlag,
          revision: newDoc.revision,
          dailyDate: newDoc.dailyDate,
          sourceDocId: newDoc.sourceDocId,
          sourceBlockId: newDoc.sourceBlockId,
          taskStatus: newDoc.taskStatus,
          taskScheduledIso: newDoc.taskScheduledIso,
          taskDueIso: newDoc.taskDueIso,
          taskReminderAt: newDoc.taskReminderAt,
          parentDocId: newDoc.parentDocId || parentDocId || undefined,
          isSubDoc: newDoc.isSubDoc || isSubDoc || Boolean(parentDocId) || undefined,
        },
      };
      workspaceMeta.value = updatedMeta;
    }
    return newDoc;
  };

  const handleMoveDocSuccess = (
    doc: any,
    targetWsId: string,
    targetFolderId: string,
    movedSubDocIds?: string[]
  ) => {
    toastMessage.value = { text: '文件已成功移動' };
    const normalizedTarget = normalizeFolderId(targetFolderId);
    void applyLocalDocMove({
      docId: doc.id,
      sourceWorkspaceId: currentWorkspaceId.value,
      targetWorkspaceId: targetWsId,
      targetFolderId: normalizedTarget,
      movedDoc: doc,
      movedSubDocIds,
      onCloseTab: handleCloseTab,
    });
    ApiService.getGraph(currentWorkspaceId.value).then((g) => (graphData.value = g)).catch(() => {});
    ApiService.getMindmap(currentWorkspaceId.value).then((m) => (mindmapData.value = m)).catch(() => {});
  };

  const handleDeleteItem = async (st: ContextMenuState) => {
    if (st.type === 'doc') {
      try {
        const cachedTarget = await LocalDocStore.getDoc(st.targetId).catch(() => null);
        const mergedCache: Record<string, Document> = { ...sharedDocsCache.value };
        if (cachedTarget?.id) mergedCache[cachedTarget.id] = cachedTarget;
        if (currentDoc.value?.id) mergedCache[currentDoc.value.id] = currentDoc.value;
        const descendantIds = collectDescendantIdsInMeta(
          st.targetId,
          workspaceMeta.value?.docMeta,
          mergedCache
        );
        const delRes = await ApiService.deleteDoc(currentWorkspaceId.value, st.targetId);
        const serverSubIds = Array.isArray(delRes?.deletedSubDocIds) ? delRes.deletedSubDocIds : [];
        const mergedDescendantIds = Array.from(new Set([...descendantIds, ...serverSubIds]));
        const allDeletedIds = [st.targetId, ...mergedDescendantIds];

        await Promise.allSettled(allDeletedIds.map((id) => LocalDocStore.deleteDoc(id)));
        removeSharedDocs(allDeletedIds);

        if (workspaceMeta.value) {
          const nowSec = Math.floor(Date.now() / 1000);
          const nextDocMeta = { ...(workspaceMeta.value.docMeta || {}) };
          const deletedDocTags = allDeletedIds.flatMap((id) =>
            normalizeDocTagList(nextDocMeta[id]?.tags)
          );
          if (nextDocMeta[st.targetId]) {
            nextDocMeta[st.targetId] = {
              ...nextDocMeta[st.targetId],
              deletedAt: nowSec,
              isPublic: false,
            };
          }
          for (const subId of mergedDescendantIds) {
            if (nextDocMeta[subId]) {
              nextDocMeta[subId] = {
                ...nextDocMeta[subId],
                deletedAt: nowSec,
                isPublic: false,
                isSubDoc: true,
                parentDocId: nextDocMeta[subId].parentDocId || st.targetId,
              };
            }
          }
          workspaceMeta.value = {
            ...workspaceMeta.value,
            docMeta: nextDocMeta,
          };
          if (deletedDocTags.length > 0) {
            cleanupOrphanWorkspaceTags(deletedDocTags, nextDocMeta);
          }
        }
        const wasCurrentDoc = Boolean(currentDoc.value && allDeletedIds.includes(currentDoc.value.id));
        if (wasCurrentDoc) {
          currentDoc.value = null;
          currentDocRole.value = 'owner';
          currentBacklinks.value = [];
        }
        for (const id of allDeletedIds) {
          handleCloseTab(`tab-doc-${id}`);
        }
        if (wasCurrentDoc && activeView.value === 'editor' && !currentDoc.value) {
          const remainingDocTab = openTabs.value.find((t) => t.type === 'doc' && t.docId);
          if (remainingDocTab) {
            handleSelectTab(remainingDocTab);
          } else {
            activeView.value = 'explorer';
            activeTabId.value = 'tab-all';
          }
        }
        toastMessage.value = { text: `筆記「${st.title || '無標題文件'}」已刪除` };
        ApiService.getGraph(currentWorkspaceId.value).then((g) => (graphData.value = g)).catch(() => {});
        ApiService.getMindmap(currentWorkspaceId.value).then((m) => (mindmapData.value = m)).catch(() => {});
      } catch (err: any) {
        console.error('刪除筆記失敗:', err);
        toastMessage.value = { text: `刪除筆記失敗：${err?.message || '權限不足或連線異常'}` };
      }
    } else {
      if (st.isRootFolder || st.targetId === 'folder-root') return;
      const targetFolder =
        workspaceMeta.value?.folders?.find((f) => f.id === st.targetId) ||
        ({ id: st.targetId, name: st.title, icon: st.icon, color: st.color, parentId: st.parentId } as Folder);
      setDeleteFolderTarget(targetFolder);
    }
  };

  const handleDuplicate = async (st: ContextMenuState) => {
    try {
      const res = await ApiService.getDoc(currentWorkspaceId.value, st.targetId);
      if (res && res.document) {
        const copyDoc = await ApiService.quickCreateDoc(
          currentWorkspaceId.value,
          `${res.document.title} (副本)`,
          res.document.folderId
        );
        copyDoc.blocks = res.document.blocks;
        await handleSaveDoc(copyDoc);
        toastMessage.value = { text: '已建立副本' };
      }
    } catch (e) {
      console.error('複製失敗:', e);
    }
  };

  // 切換空間 (個人空間 / 團隊工作區)
  const handleSwitchWorkspace = async (newWsId: string): Promise<boolean> => {
    const targetId = (newWsId || '').trim();
    if (!targetId) return false;
    try {
      const data = await ApiService.switchWorkspace(targetId);
      if (data && data.token && currentUser.value) {
        const resolvedWsId = data.workspaceId || targetId;
        setAuthSession(data.token, currentUser.value, resolvedWsId);
        currentDoc.value = null;
        activePluginId.value = null;
        openTabs.value = openTabs.value.filter((t) => t.type !== 'plugin');
        activeView.value = 'explorer';
        const allTab = openTabs.value.find((t) => t.type === 'all');
        if (allTab) activeTabId.value = allTab.id;
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(
            new CustomEvent('nraft:workspace-switched', {
              detail: { workspaceId: resolvedWsId, workspaceName: data.workspaceName },
            })
          );
        }
        toastMessage.value = { text: `已切換至「${data.workspaceName || '工作區'}」` };
        return true;
      }
      return false;
    } catch (err: any) {
      toastMessage.value = { text: '切換空間出錯：' + (err.message || '未知錯誤') };
      return false;
    }
  };

  const handleAuthSubmit = async (e: Event) => {
    e.preventDefault();
    setAuthError('');
    try {
      let res;
      if (isRegisterMode) {
        res = await ApiService.register(authEmail, authPassword);
      } else {
        res = await ApiService.login(authEmail, authPassword);
      }

      if (res.code === 0 && res.data) {
        setAuthSession(res.data.token, res.data.user, res.data.workspaceId);
      } else {
        setAuthError(res.error || '認證失敗，請檢查信箱或密碼');
      }
    } catch (err: any) {
      setAuthError(err.message || '連線伺服器失敗');
    }
  };

  // 處理 Magic Link 驗證中全螢幕過渡畫面
  if (isAcceptingInvite) {
    return (
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100vh',
        background: '#0d1117',
        color: '#f8fafc',
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
      }}>
        <div style={{
          width: '44px',
          height: '44px',
          border: '3px solid rgba(16, 185, 129, 0.2)',
          borderTop: '3px solid #10b981',
          borderRadius: '50%',
          animation: 'magic-spin 0.9s linear infinite',
          marginBottom: '20px'
        }} />
        <div style={{ fontSize: '18px', fontWeight: 600, letterSpacing: '-0.3px' }}>正在驗證 Magic Link 邀請函...</div>
        <div style={{ fontSize: '13px', color: '#8b949e', marginTop: '8px' }}>即將免密安全加入工作區，請稍候</div>
        <style>{`@keyframes magic-spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }`}</style>
      </div>
    );
  }

  // 未登入畫面 (若非存取公開協作文檔，顯示 Nraft 原廠登入頁)
  if (!token.value && !currentDoc.value) {
    return <AuthPage />;
  }

  // 桌面端側邊欄收合改為 68px Gemini Icon Mini Rail（D3），唯讀分享檢視與平板/手機維持完整隱藏
  const isDesktopRail = isDesktop.value && sidebarCollapsed.value && !isSharedDocView.value;

  return (
    <div
      class={`nraft-app ${isMobile.value ? 'nraft-app--mobile' : ''} ${isTablet.value ? 'nraft-app--tablet' : ''} ${isDesktop.value ? 'nraft-app--desktop' : ''} ${sidebarCollapsed.value ? 'nraft-app--sidebar-collapsed' : ''}`}
      data-screen-size={breakpoint.value}
    >
      {/* 頂部全域導航列：橫跨全螢幕 100% 寬度 (對齊圖 2 原廠頂部規格：Logo + 側邊欄開關 + 搜尋欄在同一 Container 內) */}
      {!isSharedDocView.value ? (
        <TabBar
          onSelectTab={handleSelectTab}
          onCloseTab={handleCloseTab}
          onNewTab={() => handleNewDoc('無標題文件')}
          onSelectDoc={(id) => loadDoc(id, true)}
          onNavigateFolder={(folderId) => navigateToExplorerFolder(folderId, 'push')}
        />
      ) : token.value ? (
        <div
          class="nraft-shared-return-bar"
          data-testid="shared-view-return-bar"
        >
          <button
            type="button"
            class="nraft-shared-return-btn"
            data-testid="shared-view-return-workspace-btn"
            onClick={handleExitSharedView}
          >
            <ArrowLeftIcon size={15} />
            <span>返回我的工作區</span>
          </button>
          {!isMobile.value && (
            <span class="nraft-shared-return-bar__meta">
              唯讀分享檢視{currentDoc.value?.title ? ` · ${currentDoc.value.title}` : ''}
            </span>
          )}
        </div>
      ) : null}

      {/* 頂部導覽列下方的內容區域 (左側側邊欄 + 右側主畫布) */}
      <div class="nraft-app__content-row">
        {/* 平板/手機抽屜背景遮罩：必須放在 .nraft-app__sidebar 外部作為同級節點，
            防止被側邊欄容器本身的 Stacking Context 與 overflow: hidden 裁剪並覆蓋側邊欄內容 */}
        {!sidebarCollapsed.value && isTabletDown.value && (
          <div
            class="nraft-sidebar-backdrop"
            onClick={() => (sidebarCollapsed.value = true)}
            aria-label="點擊關閉側邊欄"
          />
        )}
        {/* 側邊欄容器：工作區設定僅以浮動彈窗顯示，一般模式與分享閱讀模式均提供側邊欄 (預設開啟，桌面收合態切為 68px Gemini Icon Mini Rail) */}
          <div
            class={`nraft-app__sidebar ${isDesktopRail ? 'nraft-app__sidebar--rail' : sidebarCollapsed.value ? 'nraft-app__sidebar--collapsed' : ''} ${isSharedDocView.value ? 'nraft-app__sidebar--shared' : ''}`}
            style={
              isDesktopRail
                ? {
                    position: 'relative',
                    width: `${DESKTOP_SIDEBAR_RAIL_WIDTH}px`,
                    minWidth: `${DESKTOP_SIDEBAR_RAIL_WIDTH}px`,
                    maxWidth: `${DESKTOP_SIDEBAR_RAIL_WIDTH}px`,
                  }
                : sidebarCollapsed.value
                ? { width: '0px', minWidth: '0px', maxWidth: '0px', padding: '0px', borderRight: 'none', overflow: 'hidden' }
                : isMobile.value
                ? {
                    width: 'min(300px, 85vw)',
                    minWidth: 'min(300px, 85vw)',
                    maxWidth: 'min(300px, 85vw)',
                  }
                : {
                    position: 'relative',
                    width: `${leftSidebarWidth.value}px`,
                    minWidth: `${leftSidebarWidth.value}px`,
                    maxWidth: `${leftSidebarWidth.value}px`,
                  }
            }
          >
            {/* 左側側邊欄右邊緣伸縮拖曳手把 (僅在桌面端展開時可拖曳，平板抽屜不渲染) */}
            {!sidebarCollapsed.value && !isTabletDown.value && (
              <div
                class="nraft-sidebar-resizer nraft-sidebar-resizer--right"
                onMouseDown={(e) => startSidebarResize(e as any, 'left', leftSidebarWidth, 180, 520)}
                onDblClick={() => (leftSidebarWidth.value = DEFAULT_LEFT_SIDEBAR_WIDTH)}
                title="拖曳伸縮側邊欄寬度（雙擊恢復默認寬度）"
              />
            )}
            {!isDesktopRail && (isSharedDocView.value || (effectiveView === 'editor' && currentDoc.value && editorLeftSidebarMode.value === 'document')) ? (
              <OutlineSidebar
                document={currentDoc.value!}
                isSharedView={isSharedDocView.value}
                renderBackdrop={false}
                onJumpToBlock={(blockId) => {
                  const el = document.getElementById(`block-${blockId}`);
                  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }}
                onSelectDoc={(id) => loadDoc(id, true)}
                onToggleTodo={(blockId) => {
                  if (!currentDoc.value || currentDocRole.value === 'viewer') return;
                  const blocks = currentDoc.value.blocks || [];
                  const idx = blocks.findIndex((b) => b.id === blockId);
                  if (idx !== -1) {
                    const nextChecked = !blocks[idx].meta?.checked;
                    const updatedBlocks = [...blocks];
                    updatedBlocks[idx] = {
                      ...updatedBlocks[idx],
                      meta: {
                        ...updatedBlocks[idx].meta,
                        checked: nextChecked,
                        canceled: false,
                        taskStatus: nextChecked ? 'done' : 'todo',
                        status: nextChecked ? 'done' : 'todo',
                      },
                    };
                    handleSaveDoc({ ...currentDoc.value, blocks: updatedBlocks });
                  }
                }}
                onToggleSubDocTodo={async (subDocId, blockId) => {
                  if (!token.value || currentDocRole.value === 'viewer' || !subDocId || !blockId) return;
                  const capturedWsId = currentWorkspaceId.value;
                  const wsId = currentDoc.value?.workspaceId || capturedWsId;

                  const prevQueue = subDocTodoSaveQueueRef.current.get(subDocId) || Promise.resolve();
                  const taskPromise = prevQueue
                    .catch(() => {})
                    .then(async () => {
                      if (!token.value || currentDocRole.value === 'viewer' || currentWorkspaceId.value !== capturedWsId) {
                        return;
                      }
                      const targetDoc =
                        sharedDocsCache.value[subDocId] ||
                        (await LocalDocStore.getDoc(subDocId).catch(() => undefined)) ||
                        (token.value
                          ? (await ApiService.getDoc(wsId, subDocId).catch(() => null))?.document
                          : undefined);
                      if (!token.value || currentWorkspaceId.value !== capturedWsId) return;
                      if (!targetDoc || !Array.isArray(targetDoc.blocks)) return;

                      const childIdx = targetDoc.blocks.findIndex((b) => b.id === blockId);
                      if (childIdx === -1) return;

                      const prevMeta = targetDoc.blocks[childIdx].meta || {};
                      const prevChecked = Boolean(prevMeta.checked);
                      const prevCanceled = Boolean(prevMeta.canceled);
                      const prevTaskStatus = prevMeta.taskStatus;
                      const prevStatus = prevMeta.status;
                      const nextChecked = !prevChecked;

                      const nextBlocks = [...targetDoc.blocks];
                      nextBlocks[childIdx] = {
                        ...nextBlocks[childIdx],
                        meta: {
                          ...prevMeta,
                          checked: nextChecked,
                          canceled: false,
                          taskStatus: nextChecked ? 'done' : 'todo',
                          status: nextChecked ? 'done' : 'todo',
                        },
                      };
                      const updatedSub: Document = {
                        ...targetDoc,
                        blocks: nextBlocks,
                        updatedAt: Date.now(),
                      };
                      upsertSharedDoc(updatedSub);
                      LocalDocStore.putDoc(updatedSub).catch(() => {});

                      try {
                        const savedRes = await ApiService.saveDoc(updatedSub.workspaceId || wsId, updatedSub);
                        if (currentWorkspaceId.value !== capturedWsId || !token.value) return;
                        if (savedRes) {
                          upsertSharedDoc(savedRes);
                          LocalDocStore.putDoc(savedRes).catch(() => {});
                          if (workspaceMeta.value?.docMeta?.[subDocId]) {
                            workspaceMeta.value = {
                              ...workspaceMeta.value,
                              docMeta: {
                                ...workspaceMeta.value.docMeta,
                                [subDocId]: {
                                  ...workspaceMeta.value.docMeta[subDocId],
                                  updatedAt: savedRes.updatedAt || updatedSub.updatedAt,
                                },
                              },
                            };
                          }
                        }
                      } catch {
                        if (currentWorkspaceId.value !== capturedWsId || !token.value) return;
                        // 失敗時從最新快取僅精準反轉失敗的那筆 blockId，絕不以舊快照整包覆蓋擦除他項異動
                        const latestDoc = sharedDocsCache.value[subDocId] || updatedSub;
                        if (latestDoc && Array.isArray(latestDoc.blocks)) {
                          const rolledBackDoc: Document = {
                            ...latestDoc,
                            blocks: latestDoc.blocks.map((b) => {
                              if (b.id !== blockId) return b;
                              return {
                                ...b,
                                meta: {
                                  ...(b.meta || {}),
                                  checked: prevChecked,
                                  canceled: prevCanceled,
                                  taskStatus: prevTaskStatus ?? (prevChecked ? 'done' : 'todo'),
                                  status: prevStatus ?? (prevChecked ? 'done' : 'todo'),
                                },
                              };
                            }),
                            updatedAt: Date.now(),
                          };
                          upsertSharedDoc(rolledBackDoc);
                          LocalDocStore.putDoc(rolledBackDoc).catch(() => {});
                        }
                        toastMessage.value = { text: '同步子任務狀態失敗，請稍後再試' };
                      }
                    });

                  subDocTodoSaveQueueRef.current.set(subDocId, taskPromise);
                  try {
                    await taskPromise;
                  } finally {
                    if (subDocTodoSaveQueueRef.current.get(subDocId) === taskPromise) {
                      subDocTodoSaveQueueRef.current.delete(subDocId);
                    }
                  }
                }}
                onToggleTaskChecked={() => {
                  if (!currentDoc.value) return;
                  const isChecked = !currentDoc.value.taskChecked;
                  handleSaveDoc({ ...currentDoc.value, taskChecked: isChecked });
                }}
                onNewDoc={async () => {
                  await handleNewDoc('未命名頁面');
                }}
                onUpdateBlocks={(newBlocks) => {
                  if (!currentDoc.value) return;
                  handleSaveDoc({ ...currentDoc.value, blocks: newBlocks });
                }}
              />
            ) : (
              <Sidebar
                folders={workspaceMeta.value?.folders || []}
                docMeta={workspaceMeta.value?.docMeta || {}}
                currentDocId={currentDoc.value?.id}
                currentWorkspaceId={currentWorkspaceId.value}
                renderBackdrop={false}
                onSwitchWorkspace={handleSwitchWorkspace}
                onSelectDoc={(id) => loadDoc(id, true)}
                onNewDoc={(fId) => handleNewDoc('未命名頁面', fId)}
                onCreateFolder={handleCreateFolder}
                onRenameFolder={handleRenameFolder}
                onDeleteFolder={(id) => {
                  const found = workspaceMeta.value?.folders?.find((f) => f.id === id);
                  if (found) setDeleteFolderTarget(found);
                  else void handleDeleteFolder(id, 'move_to_root');
                }}
                onSelectFolder={(fId) => {
                  navigateToExplorerFolder(fId, 'push');
                }}
                onOpenPluginApp={handleOpenPluginApp}
              />
            )}

            {/* 側邊欄左下角：工作區 / 文件側邊欄切換膠囊 (僅在一般編輯器展開態下顯示，Mini Rail 與分享視圖下不顯示) */}
            {!sidebarCollapsed.value && !isSharedDocView.value && effectiveView === 'editor' && currentDoc.value && (
              <div class="nui-sidebar-mode-switcher-pill">
                <button
                  type="button"
                  class={`mode-pill-btn ${editorLeftSidebarMode.value === 'workspace' ? 'active' : ''}`}
                  onClick={() => (editorLeftSidebarMode.value = 'workspace')}
                  title="切換顯示工作區側邊欄"
                >
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                  </svg>
                </button>
                <button
                  type="button"
                  class={`mode-pill-btn ${editorLeftSidebarMode.value === 'document' ? 'active' : ''}`}
                  onClick={() => (editorLeftSidebarMode.value = 'document')}
                  title="切換顯示文件的側邊欄 (大綱目錄、文檔任務、附件)"
                >
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                    <line x1="16" y1="13" x2="8" y2="13" />
                    <line x1="16" y1="17" x2="8" y2="17" />
                    <polyline points="10 9 9 9 8 9" />
                  </svg>
                </button>
              </div>
            )}
          </div>

        <div class="nraft-app__body">
          <div class="nraft-app__main">
            <main class="nraft-app__view-container">
            {/* 1. Nraft.do 檔案總管、卡片瀑布流與資料夾大卡片畫布 (圖 2 & 圖 3) */}
            {effectiveView === 'explorer' && (
              <FileExplorer
                folders={workspaceMeta.value?.folders || []}
                docMeta={workspaceMeta.value?.docMeta || {}}
                activeFolderIdVal={activeFolderId.value}
                onSelectDoc={(id) => loadDoc(id, true)}
                onNewDoc={(fId) => handleNewDoc('未命名頁面', fId)}
                onSelectFolder={(fId) => {
                  navigateToExplorerFolder(fId, 'push');
                }}
                onOpenPluginApp={handleOpenPluginApp}
              />
            )}

            {/* 2. 沉浸式文檔編輯器 + 大綱目錄樹 + 右側懸浮格式面板 (圖 4) */}
            {effectiveView === 'editor' && currentDoc.value && (() => {
              const isReadOnly =
                !token.value ||
                currentDocRole.value === 'viewer' ||
                (isSharedDocView.value && currentDocRole.value !== 'owner' && currentDocRole.value !== 'editor');
              return (
                <BlockEditor
                  document={currentDoc.value}
                  allDocs={allDocsSummaryList}
                  backlinks={currentBacklinks.value}
                  readOnly={isReadOnly}
                  canEdit={!isReadOnly}
                  onSave={handleSaveDoc}
                  onDocLinkClick={(docId) => loadDoc(docId, true)}
                  onQuickCreateDoc={handleQuickCreateDoc}
                  onNavigateHierarchyBack={() => {
                    handleNavigateHierarchyBack();
                  }}
                />
              );
            })()}

            {/* 4. 知識關聯圖譜 */}
            {effectiveView === 'graph' && (
              <KnowledgeGraph
                data={graphData.value}
                folders={workspaceMeta.value?.folders || []}
                currentDocId={currentDoc.value?.id}
                onNodeClick={(docId) => loadDoc(docId, true)}
              />
            )}

            {/* 5. 層級心智圖 */}
            {effectiveView === 'mindmap' && (
              <MindMap
                data={mindmapData.value}
                onDocClick={(docId) => loadDoc(docId, true)}
              />
            )}

            {/* 6. 任務中心 (對標 Nraft Tasks & Kanban 看板) */}
            {effectiveView === 'tasks' && (
              <TasksHub
                docMeta={workspaceMeta.value?.docMeta || {}}
                onSelectDoc={(id) => loadDoc(id, true)}
                onSaveDoc={handleSaveDoc}
                onNewDoc={(fId) => handleNewDoc('未命名頁面', fId)}
                onQuickCreateDoc={handleQuickCreateDoc}
              />
            )}

            {/* 7. 月曆視圖 (對標截圖: 完全對齊 Nraft 官方月曆視圖、新增任務彈窗、建立每日筆記、任務收件匣) */}
            {effectiveView === 'calendar' && (
              <CalendarView
                docMeta={workspaceMeta.value?.docMeta || {}}
                onSelectDoc={(id) => loadDoc(id, true)}
                onNewDoc={(title) => handleNewDoc(title || '未命名頁面')}
                onSaveDoc={handleSaveDoc}
                onQuickCreateDoc={handleQuickCreateDoc}
              />
            )}

            {/* 8. 與我共享視圖 (展示所有使用者當前被其他帳戶分享可以編輯/閱讀的文件；跨區檢視不改寫主工作區 Session) */}
            {effectiveView === 'shared' && (
              <SharedWithMeView
                onSelectDoc={async (docId, wsId) => {
                  await loadDoc(
                    docId,
                    true,
                    wsId && wsId !== currentWorkspaceId.value
                      ? { targetWorkspaceId: wsId }
                      : undefined
                  );
                }}
              />
            )}

            {/* 9. 應用型工作台插件容器（N-2：採 Preact lazy() 動態分塊載入，關閉插件即時卸載零殘留） */}
            {effectiveView === 'plugin' && (() => {
              void installedPlugins.value;
              const pid = activePluginId.value;
              if (!pid || !isPluginActive(pid)) return null;
              const PluginAppComponent = getWorkspacePluginAppComponent(pid);
              if (!PluginAppComponent) return null;
              return (
                <div
                  class="nraft-plugin-workspace-host"
                  data-testid={`plugin-workspace-host-${pid}`}
                >
                  <Suspense
                    fallback={
                      <div
                        class="nraft-plugin-workspace-loading"
                        data-testid="plugin-workspace-loading"
                      >
                        載入插件工作台中...
                      </div>
                    }
                  >
                    <PluginAppComponent
                      workspaceId={currentWorkspaceId.value}
                      onNavigateToBlock={(docId, blockId) => {
                        void loadDoc(docId, true, { preserveBlockId: blockId });
                      }}
                      onOpenAiSettings={() => {
                        settingsTargetMenu.value = 'ai';
                        showWorkspaceSettingsModal.value = true;
                      }}
                    />
                  </Suspense>
                </div>
              );
            })()}
          </main>

          {/* AI 助手側欄 */}
          {showAISidebar.value && !isSharedDocView.value && <AIAssistant />}
        </div>
      </div>
    </div>

      {/* 圖 1~4 全域右下角懸浮漸層彩圈「助理」按鈕 (桌面與平板端) */}
      {!isSharedDocView.value && !isMobile.value && <AIAssistantButton />}

      {/* 手機版底部常駐懸浮導航欄 (Mobile Floating Dock，對齊圖 1~3 原廠設計) */}
      {!isSharedDocView.value && isMobile.value && (
        <MobileFloatingDock
          onNewDoc={() => {
            const fId =
              mobileExplorerView.value === 'home' || isVirtualExplorerFolder(activeFolderId.value)
                ? ''
                : activeFolderId.value;
            handleNewDoc('未命名頁面', fId);
          }}
        />
      )}

      {/* 自訂右鍵選單 */}
      <ContextMenu
        state={contextMenuState.value}
        folders={workspaceMeta.value?.folders || []}
        onOpenInNewTab={handleOpenInNewTab}
        onCopyLink={handleCopyLink}
        onToggleFavorite={handleToggleFavorite}
        onMoveToFolder={handleMoveToFolder}
        onOpenMoveModal={handleOpenMoveModal}
        onDelete={handleDeleteItem}
        onDuplicate={handleDuplicate}
        onOpenFolderInNewTab={handleOpenFolderInNewTab}
        onNewDocInFolder={(folderId) => handleNewDoc('未命名頁面', folderId)}
        onNewSubfolder={handleTriggerCreateSubfolder}
        onRenameFolder={handleTriggerRenameFolder}
        onOpenMoveFolderModal={handleOpenMoveFolderModal}
        onUpdateFolderAppearance={handleUpdateFolderAppearance}
        onToggleFolderTreeExpand={handleToggleFolderTreeExpand}
        onPublishFolder={handlePublishFolderAction}
        onExportFolder={handleExportFolderZip}
      />

      {/* 移動資料夾父層模態窗 */}
      {moveFolderTarget && (
        <MoveFolderModal
          isOpen={true}
          folder={moveFolderTarget}
          folders={workspaceMeta.value?.folders || []}
          onClose={() => setMoveFolderTarget(null)}
          onConfirmMove={handleMoveFolder}
        />
      )}

      {/* 刪除資料夾雙模式安全確認模態窗 */}
      {deleteFolderTarget && (
        <DeleteFolderConfirmModal
          isOpen={true}
          folder={deleteFolderTarget}
          folders={workspaceMeta.value?.folders || []}
          docMeta={workspaceMeta.value?.docMeta || {}}
          onClose={() => setDeleteFolderTarget(null)}
          onConfirmDelete={handleDeleteFolder}
        />
      )}

      {/* 原廠規格「移動至...」模態窗 (支援本工作區資料夾樹狀結構與跨工作區選擇，100% 對齊圖 2 與圖 3) */}
      {moveDocModalState.value?.isOpen && (
        <MoveDocModal
          isOpen={true}
          docId={moveDocModalState.value.docId}
          docTitle={moveDocModalState.value.docTitle}
          sourceWorkspaceId={moveDocModalState.value.sourceWorkspaceId}
          currentFolderId={moveDocModalState.value.currentFolderId}
          onClose={() => (moveDocModalState.value = null)}
          onSuccess={handleMoveDocSuccess}
        />
      )}

      {/* 工作區設定彈窗 (100% 像素級對齊圖 1 原廠 Nraft Modal 規格) */}
      {showWorkspaceSettingsModal.value && (
        <div
          class="nui-modal-overlay"
          onClick={() => (showWorkspaceSettingsModal.value = false)}
        >
          <div
            class="nui-settings-dialog-card"
            onClick={(e) => e.stopPropagation()}
          >
            <WorkspaceSettings
              onClose={() => (showWorkspaceSettingsModal.value = false)}
              onSaveAiSettings={async (aiSettings) => {
                const res = await ApiService.updateSettings(currentWorkspaceId.value, {
                  settings: {
                    ...(workspaceMeta.value?.settings || {}),
                    ...aiSettings,
                  },
                });
                if (res?.data?.workspaceId) {
                  workspaceMeta.value = {
                    ...(workspaceMeta.value || res.data),
                    settings: res.data.settings,
                  };
                } else if (workspaceMeta.value) {
                  workspaceMeta.value = {
                    ...workspaceMeta.value,
                    settings: {
                      ...(workspaceMeta.value.settings || {}),
                      ...aiSettings,
                    },
                  };
                }
              }}
              onSwitchWorkspace={handleSwitchWorkspace}
            />
          </div>
        </div>
      )}

      {/* 全域建立新工作區空間彈窗 (最高層級 z-index: 12000，保證在工作區設定 10000 之上) */}
      {showCreateWorkspaceModal.value && (
        <CreateWorkspaceModal
          onClose={() => {
            showCreateWorkspaceModal.value = false;
          }}
          onWorkspaceCreated={(newWs, newToken) => {
            showCreateWorkspaceModal.value = false;
            if (newToken && currentUser.value && newWs?.id) {
              const existingWsIds = Array.isArray(currentUser.value.workspaces)
                ? currentUser.value.workspaces
                : [];
              const nextUser = {
                ...currentUser.value,
                workspaces: existingWsIds.includes(newWs.id)
                  ? existingWsIds
                  : [...existingWsIds, newWs.id],
              };
              setAuthSession(newToken, nextUser, newWs.id);
              currentDoc.value = null;
              activePluginId.value = null;
              openTabs.value = openTabs.value.filter((t) => t.type !== 'plugin');
              activeView.value = 'explorer';
              const allTab = openTabs.value.find((t) => t.type === 'all');
              if (allTab) activeTabId.value = allTab.id;
              if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
                window.dispatchEvent(
                  new CustomEvent('nraft:workspace-switched', {
                    detail: { workspaceId: newWs.id, workspaceName: newWs.name },
                  })
                );
              }
            } else if (newWs?.id) {
              void handleSwitchWorkspace(newWs.id);
            }
          }}
        />
      )}

      {/* 詳細發布設定 Modal */}
      {showPublishModal.value && (
        <div class="nraft-modal-overlay">
          <div class="nraft-modal">
            <div class="nraft-modal__title">發佈至 Cloudflare R2</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '16px', fontSize: '0.9rem', marginBottom: '8px' }}>
              <label>
                <input
                  type="radio"
                  name="pubMode"
                  checked={!isPublishingFolder}
                  onChange={() => setIsPublishingFolder(false)}
                />{' '}
                發佈目前單篇文件
              </label>
              <label>
                <input
                  type="radio"
                  name="pubMode"
                  checked={isPublishingFolder}
                  onChange={() => setIsPublishingFolder(true)}
                />{' '}
                發佈整個資料夾站點
              </label>
            </div>

            {!isPublishingFolder && (
              <div class="nraft-modal__field">
                <label>自訂 URL Slug (選填)</label>
                <input
                  placeholder={currentDoc.value?.id}
                  value={publishSlug}
                  onInput={(e) => setPublishSlug((e.target as HTMLInputElement).value)}
                />
              </div>
            )}

            {(() => {
              const activePublicUrl =
                publishResultURL || (currentDoc.value?.isPublic ? currentDoc.value?.publicUrl : '');
              const safePublicUrl = activePublicUrl && isSafeInlineUrl(activePublicUrl) ? activePublicUrl : '';
              if (activePublicUrl) {
                return (
                  <div style={{ background: '#ecfdf5', padding: '14px', borderRadius: '6px', fontSize: '0.88rem', border: '1px solid #a7f3d0' }}>
                    <div style={{ fontWeight: 600, color: '#065f46', marginBottom: '6px' }}>
                      {isCloudflareDeployed || !activePublicUrl.startsWith('/public/')
                        ? '已成功持久化發佈至 Cloudflare R2 (公開存取)：'
                        : '已生成靜態發佈網址：'}
                    </div>
                    {safePublicUrl ? (
                      <a
                        href={safePublicUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ color: '#059669', wordBreak: 'break-all', fontWeight: 600 }}
                      >
                        {safePublicUrl}
                      </a>
                    ) : (
                      <span
                        data-testid="publish-modal-unsafe-url-warning"
                        style={{ color: '#dc2626', wordBreak: 'break-all', fontWeight: 600 }}
                      >
                        偵測到不安全的連結格式，已阻擋渲染超連結
                      </span>
                    )}
                  </div>
                );
              }
              return (
                <div
                  data-testid="publish-modal-private-hint"
                  style={{ background: 'rgba(113,113,122,0.08)', padding: '12px 14px', borderRadius: '6px', fontSize: '0.85rem', color: 'var(--text-secondary, #52525b)' }}
                >
                  此文件目前為私有狀態（未公開發佈），僅工作區授權成員可存取。
                </div>
              );
            })()}

            <div class="nraft-modal__actions">
              <button class="nraft-header__btn" onClick={() => (showPublishModal.value = false)}>
                關閉
              </button>
              {!isPublishingFolder && currentDoc.value?.isPublic && (
                <button
                  class="nraft-header__btn"
                  disabled={isPublishing.value}
                  onClick={handleUnpublishDoc}
                >
                  取消公開
                </button>
              )}
              <button
                class="nraft-header__btn nraft-header__btn--primary"
                disabled={isPublishing.value}
                onClick={handlePublishSubmit}
              >
                {isPublishing.value ? '發佈中...' : '確認發佈至 R2'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 站內到期提醒浮動橫幅（不干擾編輯打字，支援一鍵跳轉或關閉） */}
      {!isSharedDocView.value && token.value && (
        <TaskReminderBanner onSelectDoc={(id) => loadDoc(id, true)} />
      )}

      {/* 全域最頂層提示訊息 Toast (置於根節點最末位 + 全域最高 z-index，永不被模糊遮罩或任何彈窗擋住) */}
      <Toast
        message={toastMessage.value}
        onClose={() => (toastMessage.value = null)}
        autoFadeDelayMs={500}
      />
    </div>
  );
}
