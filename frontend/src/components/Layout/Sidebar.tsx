import { h, Fragment } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import { DocSummary, Folder, PluginCatalogItem, WorkspaceItem } from '../../types';
import {
  activeView,
  activePluginId,
  sidebarCollapsed,
  activeFolderId,
  activeTag,
  customWorkspaceTags,
  addWorkspaceTag,
  contextMenuState,
  editingFolderId,
  creatingSubfolderParentId,
  folderTreeExpandCommand,
  openTabs,
  activeTabId,
  showCreateWorkspaceModal,
  showWorkspaceMembersModal,
  showWorkspaceSettingsModal,
  settingsTargetMenu,
  starredDocsMap,
  toggleStarredDoc,
  syncStarredDocsFromStorage,
  toastMessage,
  mobileExplorerView,
  AppTab,
} from '../../state/ui';
import {
  installedPlugins,
  customPlugins,
  getActiveSidebarPlugins,
} from '../../state/plugins';
import { isMobile, isDesktop, isTabletDown } from '../../state/responsive';
import { clearAuthSession, currentUser } from '../../state/auth';
import {
  workspaceMeta,
  knownSubDocIds,
  sharedDocsCache,
  applyLocalDocMove,
  applyLocalDocsReorder,
  applyLocalFolderUpdate,
  normalizeFolderId,
} from '../../state/docs';
import { getActiveTopLevelDocs, isVisibleTrashDoc } from '../../utils/docFilter';
import { collectDescendantFolderIds, getAncestorFolderIds } from '../../utils/folderUtils';
import { FolderIcon } from '../Common/FolderIcon';
import {
  PlusIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  MoreHorizontalIcon,
  CloseIcon,
  HomeIcon,
  FileTextIcon,
  CheckSquareIcon,
  CalendarIcon,
  UsersIcon,
  TrashIcon,
  GraphIcon,
  MindmapIcon,
  SettingsIcon,
  DownloadIcon,
  SearchIcon,
  StarIcon,
  LockIcon,
  CheckIcon,
  LineIcon,
} from '../Common/LineIcons';
import { ApiService } from '../../services/api';
import { LocalDocStore } from '../../services/idb';
import { WorkspaceMembersModal } from '../Workspace/WorkspaceMembersModal';
import { AppBrandIcon, playUISound } from '../../utils/soundHaptics';
import {
  SidebarResizableSectionKey,
  SIDEBAR_SECTION_HEIGHT_BOUNDS,
  sidebarSectionHeights,
  activeResizingSidebarSection,
  clampSidebarSectionHeight,
  setSidebarSectionHeight,
  syncSidebarSectionHeightsFromStorage,
  startSidebarSectionResize,
  resetSidebarSectionHeight,
} from '../../utils/sidebarSectionResize';

interface SidebarProps {
  folders: Folder[];
  docMeta: Record<string, DocSummary>;
  currentDocId?: string;
  currentWorkspaceId?: string;
  onSelectDoc: (id: string) => void;
  onNewDoc: (folderId?: string) => void;
  onCreateFolder: (name: string, parentId?: string) => void;
  onDeleteFolder: (id: string) => void;
  onRenameFolder?: (folderId: string, nextName: string) => Promise<void> | void;
  onSelectFolder?: (folderId: string) => void;
  onSwitchWorkspace?: (workspaceId: string) => void;
  onOpenPluginApp?: (pluginId: string, pluginName: string) => void;
  renderBackdrop?: boolean;
}

/**
 * 側邊欄分區摺疊線段箭頭：展開顯示向上尖角（＾），收起顯示向右尖角（>）。
 */
function SidebarAccordionChevron({ expanded }: { expanded: boolean }) {
  return (
    <svg
      class="nraft-sidebar__accordion-chevron"
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {expanded ? (
        <polyline points="18 15 12 9 6 15" />
      ) : (
        <polyline points="9 18 15 12 9 6" />
      )}
    </svg>
  );
}

export function Sidebar({
  folders,
  docMeta,
  currentDocId,
  currentWorkspaceId = '',
  onSelectDoc,
  onNewDoc,
  onCreateFolder,
  onDeleteFolder,
  onRenameFolder,
  onSelectFolder,
  onSwitchWorkspace,
  onOpenPluginApp,
  renderBackdrop = true,
}: SidebarProps) {
  const [showNewFolderInput, setShowNewFolderInput] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renameDraft, setRenameDraft] = useState('');
  const [subfolderDraft, setSubfolderDraft] = useState('');
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const subfolderInputRef = useRef<HTMLInputElement | null>(null);
  const isRenameComposingRef = useRef(false);
  const isSubfolderComposingRef = useRef(false);
  const cancelRenameRef = useRef(false);
  const committedRenameRef = useRef(false);
  const [showNewTagInput, setShowNewTagInput] = useState(false);
  const [newTagName, setNewTagName] = useState('');
  const [showTagSearchPopover, setShowTagSearchPopover] = useState(false);
  const [tagFilterQuery, setTagFilterQuery] = useState('');
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({ 'folder-root': true });
  const [isFavoritesExpanded, setIsFavoritesExpanded] = useState(true);
  const [isPluginsExpanded, setIsPluginsExpanded] = useState(false);

  // 側邊欄四個可垂直拉伸分區內容容器 Refs 與拖拉清理追蹤
  const favoritesBodyRef = useRef<HTMLDivElement | null>(null);
  const pluginsBodyRef = useRef<HTMLDivElement | null>(null);
  const foldersBodyRef = useRef<HTMLDivElement | null>(null);
  const tagsBodyRef = useRef<HTMLDivElement | null>(null);
  const activeSectionResizeCleanupRef = useRef<(() => void) | null>(null);

  // 卸載時主動中止任何殘留中的垂直拖拉全域監聽器
  useEffect(() => {
    return () => {
      if (activeSectionResizeCleanupRef.current) {
        activeSectionResizeCleanupRef.current();
        activeSectionResizeCleanupRef.current = null;
      }
    };
  }, []);

  // 工作區下拉選單與彈窗狀態（建立新工作區彈窗統一由 app.tsx 全域 showCreateWorkspaceModal 控制）
  const [showWsMenu, setShowWsMenu] = useState(false);
  const [showMembersModal, setShowMembersModal] = useState(false);
  const [workspaceList, setWorkspaceList] = useState<WorkspaceItem[]>([]);

  useEffect(() => {
    loadWorkspaces();
  }, [currentWorkspaceId]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleWorkspaceSync = () => {
      void loadWorkspaces();
    };
    window.addEventListener('nraft:workspace-switched', handleWorkspaceSync);
    window.addEventListener('nraft:workspace-list-changed', handleWorkspaceSync);
    return () => {
      window.removeEventListener('nraft:workspace-switched', handleWorkspaceSync);
      window.removeEventListener('nraft:workspace-list-changed', handleWorkspaceSync);
    };
  }, []);

  const loadWorkspaces = async () => {
    try {
      const list = await ApiService.listWorkspaces();
      setWorkspaceList(Array.isArray(list) ? list : []);
    } catch (e) {
      console.warn('載入工作區列表失敗:', e);
    }
  };

  const docsList = Object.values(docMeta);
  const meta = workspaceMeta.value;

  // 手勢向左滑動關閉側邊欄 (Swipe left to close drawer)
  const touchStartX = useRef<number | null>(null);
  const touchStartY = useRef<number | null>(null);

  const handleTouchStart = (e: TouchEvent) => {
    if (activeResizingSidebarSection.value !== null) {
      touchStartX.current = null;
      touchStartY.current = null;
      return;
    }
    touchStartX.current = e.touches[0].clientX;
    touchStartY.current = e.touches[0].clientY;
  };

  const handleTouchEnd = (e: TouchEvent) => {
    if (touchStartX.current === null || touchStartY.current === null) return;
    const deltaX = e.changedTouches[0].clientX - touchStartX.current;
    const deltaY = e.changedTouches[0].clientY - touchStartY.current;
    // 水平向左滑動超過 45px 且垂直位移小於 70px，觸發收合
    if (deltaX < -45 && Math.abs(deltaY) < 70 && isTabletDown.value) {
      sidebarCollapsed.value = true;
    }
    touchStartX.current = null;
    touchStartY.current = null;
  };

  // ESC 鍵關閉側邊欄
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !sidebarCollapsed.value && isTabletDown.value) {
        sidebarCollapsed.value = true;
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const closeSidebarIfMobile = () => {
    if (isTabletDown.value) {
      sidebarCollapsed.value = true;
    }
  };

  const [showDesktopAppModal, setShowDesktopAppModal] = useState(false);
  const [isBackingUp, setIsBackingUp] = useState(false);
  const deferredInstallPromptRef = useRef<any>(null);

  useEffect(() => {
    syncStarredDocsFromStorage();
    syncSidebarSectionHeightsFromStorage();
    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      deferredInstallPromptRef.current = e;
    };
    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    return () => window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
  }, []);

  const handleOpenVisualizationView = (view: 'graph' | 'mindmap') => {
    const tabId = view === 'graph' ? 'tab-graph' : 'tab-mindmap';
    const title = view === 'graph' ? '知識圖譜' : '心智圖';
    const existing = openTabs.value.find((t) => t.id === tabId || t.type === view);
    if (!existing) {
      openTabs.value = [
        ...openTabs.value,
        { id: tabId, title, type: view, closable: true } as AppTab,
      ];
      activeTabId.value = tabId;
    } else {
      activeTabId.value = existing.id;
    }
    activeView.value = view;
    if (typeof window !== 'undefined') {
      window.location.hash = `#view=${view}`;
      localStorage.setItem('nraft_last_view', view);
      localStorage.removeItem('nraft_active_doc_id');
    }
    playUISound('click');
    closeSidebarIfMobile();
  };

  const handleDownloadBackup = async () => {
    if (isBackingUp) return;
    setIsBackingUp(true);
    try {
      const wsId = currentWorkspaceId || 'ws-default';
      const activeToExport = activeDocsList;
      const exportedDocs = await Promise.all(
        activeToExport.map(async (metaItem) => {
          try {
            const res = await ApiService.getDoc(wsId, metaItem.id);
            if (res && res.document) return res.document;
          } catch {
            // fallback 到本地 IndexedDB
          }
          try {
            const local = await LocalDocStore.getDoc(metaItem.id);
            if (local) return local;
          } catch {
            // ignore
          }
          return metaItem;
        })
      );
      const backupPayload = {
        exportedAt: new Date().toISOString(),
        app: 'Nraft.do',
        workspaceId: wsId,
        workspaceName: currentWsObj?.name || workspaceMeta.value?.name || '我的工作區',
        folders: folders || [],
        tags: customWorkspaceTags.value || [],
        starredDocs: starredDocsMap.value || {},
        documentsCount: exportedDocs.length,
        documents: exportedDocs,
      };
      const blob = new Blob([JSON.stringify(backupPayload, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = window.document.createElement('a');
      const dateStr = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `nraft-backup-${dateStr}.json`;
      window.document.body.appendChild(a);
      a.click();
      window.document.body.removeChild(a);
      URL.revokeObjectURL(url);
      playUISound('complete');
      toastMessage.value = { text: `已下載完整工作區備份（共 ${exportedDocs.length} 份文件）` };
    } catch (e) {
      console.error('匯出備份失敗:', e);
      toastMessage.value = { text: '工作區備份下載失敗，請稍後再試' };
    } finally {
      setIsBackingUp(false);
    }
  };

  const handleOpenDesktopApp = async () => {
    const promptEvt = deferredInstallPromptRef.current;
    if (promptEvt && typeof promptEvt.prompt === 'function') {
      try {
        await promptEvt.prompt();
        await promptEvt.userChoice;
        deferredInstallPromptRef.current = null;
        return;
      } catch {
        // 若使用者取消或瀏覽器拒絕，退回顯示桌面安裝說明
      }
    }
    setShowDesktopAppModal(true);
  };

  const resolvedWorkspaceId =
    currentWorkspaceId && currentWorkspaceId !== 'default'
      ? currentWorkspaceId
      : meta?.workspaceId || currentWorkspaceId;
  const matchedMeta = meta && meta.workspaceId === resolvedWorkspaceId ? meta : null;
  const listedCurrentWs = workspaceList.find((w) => w.id === resolvedWorkspaceId);
  const resolvedCurrentWsName =
    matchedMeta?.name ||
    listedCurrentWs?.name ||
    (currentWorkspaceId === 'default' ? meta?.name : undefined) ||
    '個人空間';

  const currentWsObj = {
    ...(listedCurrentWs || {
      id: resolvedWorkspaceId,
      name: resolvedCurrentWsName,
      type: (matchedMeta?.type as any) || 'personal',
      role: 'owner',
      memberCount: matchedMeta?.members?.length || 1,
      members: matchedMeta?.members || [],
    }),
    name: resolvedCurrentWsName,
  };

  // 個人與團隊工作區列表（僅當 workspaceMeta 與當前工作區 ID 完全一致時才套用即時 meta.name，杜絕切換瞬態名稱錯置）
  const personalSpaces = workspaceList
    .filter((w) => w.type === 'personal')
    .map((w) => (w.id === resolvedWorkspaceId && matchedMeta?.name ? { ...w, name: matchedMeta.name } : w));
  if (personalSpaces.length === 0 && currentWsObj.type === 'personal') {
    personalSpaces.push(currentWsObj as any);
  }
  const teamSpaces = workspaceList
    .filter((w) => w.type === 'team')
    .map((w) => (w.id === resolvedWorkspaceId && matchedMeta?.name ? { ...w, name: matchedMeta.name } : w));
  if (teamSpaces.length === 0 && currentWsObj.type === 'team') {
    teamSpaces.push(currentWsObj as any);
  }

  // 讀取星標收藏（響應式連動全域 starredDocsMap，統一頂層活躍文件過濾並排除子頁面/卡片與已軟刪除文檔）
  const activeDocsList = docsList.filter((d) => !d.deletedAt || d.deletedAt === 0);
  const topLevelActiveDocs = getActiveTopLevelDocs(docMeta, {
    referencedSubDocIds: knownSubDocIds.value,
    cachedDocs: sharedDocsCache.value,
  });
  const trashDocsCount = docsList.filter((d) => isVisibleTrashDoc(d, knownSubDocIds.value)).length;

  const currentStarredMap = starredDocsMap.value;
  const starredDocs = topLevelActiveDocs.filter((d) => !!currentStarredMap[d.id]);

  // 側邊欄拖放排序與跨資料夾移動狀態（同步以 ref 追蹤防止高速拖放或同幀派發時的閉包陳舊值）
  const [dragItem, setDragItem] = useState<{ type: 'doc' | 'folder'; id: string; folderId?: string } | null>(null);
  const dragItemRef = useRef<{ type: 'doc' | 'folder'; id: string; folderId?: string } | null>(null);
  const updateDragItem = (next: { type: 'doc' | 'folder'; id: string; folderId?: string } | null) => {
    dragItemRef.current = next;
    setDragItem(next);
  };
  const [dragOverTargetId, setDragOverTargetId] = useState<string | null>(null);

  const countFolderDocs = (folderId: string) => {
    if (folderId === 'folder-root' || folderId === '') {
      return topLevelActiveDocs.filter((d) => !d.folderId || d.folderId === 'folder-root').length;
    }
    return topLevelActiveDocs.filter((d) => d.folderId === folderId).length;
  };

  const getFolderDocs = (folderId: string) => {
    const list = topLevelActiveDocs.filter((d) => {
      if (folderId === 'folder-root' || folderId === '') {
        return !d.folderId || d.folderId === 'folder-root';
      }
      return d.folderId === folderId;
    });
    return list.sort((a, b) => {
      if ((a.order || 0) !== (b.order || 0)) return (a.order || 0) - (b.order || 0);
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
  };

  const handleDropOnFolder = async (e: DragEvent, targetFolderId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverTargetId(null);
    const normalizedTarget = normalizeFolderId(targetFolderId);

    let item = dragItemRef.current || dragItem;
    if (!item && e.dataTransfer) {
      const raw = e.dataTransfer.getData('text/plain');
      if (raw && raw.startsWith('doc:')) {
        item = { type: 'doc', id: raw.slice(4) };
      } else if (raw && raw.startsWith('folder:')) {
        item = { type: 'folder', id: raw.slice(7) };
      }
    }
    updateDragItem(null);
    if (!item) return;

    if (item.type === 'doc') {
      const prevMeta = workspaceMeta.value;
      const prevDocEntry = prevMeta?.docMeta?.[item.id];
      const prevDocFolder = normalizeFolderId(prevDocEntry?.folderId);
      if (prevDocEntry && prevDocFolder === normalizedTarget) {
        return;
      }

      // Optimistic UI 先更新側邊欄目錄
      if (prevMeta && prevDocEntry) {
        workspaceMeta.value = {
          ...prevMeta,
          docMeta: {
            ...prevMeta.docMeta,
            [item.id]: {
              ...prevDocEntry,
              folderId: normalizedTarget,
            },
          },
        };
      }

      const wsId = currentWorkspaceId || prevMeta?.workspaceId || '';
      if (wsId) {
        try {
          const res = await ApiService.moveDoc(wsId, item.id, wsId, normalizedTarget);
          await applyLocalDocMove({
            docId: item.id,
            sourceWorkspaceId: wsId,
            targetWorkspaceId: wsId,
            targetFolderId: normalizedTarget,
            movedDoc: res?.document || null,
            movedSubDocIds: res?.movedSubDocIds,
          });
        } catch (err: any) {
          // API 移動失敗時僅精準回滾受影響的單筆文檔 folderId，避免覆蓋期間其他併發更新
          const latestMeta = workspaceMeta.value;
          if (latestMeta && prevDocEntry && latestMeta.docMeta?.[item.id]) {
            workspaceMeta.value = {
              ...latestMeta,
              docMeta: {
                ...latestMeta.docMeta,
                [item.id]: {
                  ...latestMeta.docMeta[item.id],
                  folderId: prevDocFolder,
                },
              },
            };
          }
          toastMessage.value = { text: `移動文件失敗：${err?.message || '請稍後再試'}` };
        }
      } else {
        await applyLocalDocMove({
          docId: item.id,
          sourceWorkspaceId: '',
          targetWorkspaceId: '',
          targetFolderId: normalizedTarget,
        });
      }
    } else if (item.type === 'folder' && item.id !== targetFolderId && targetFolderId !== 'folder-root') {
      const prevMeta = workspaceMeta.value;
      const prevFolders = prevMeta?.folders ? [...prevMeta.folders] : null;
      const allSourceFolders = prevMeta?.folders || folders;
      const customFolders = allSourceFolders.filter(
        (f) => f.id !== 'folder-root' && f.name !== '根目錄'
      );
      const draggedFolder = customFolders.find((f) => f.id === item!.id);
      const targetFolder = customFolders.find((f) => f.id === targetFolderId);
      if (draggedFolder && targetFolder) {
        const draggedParent = normalizeFolderId(draggedFolder.parentId);
        const targetParent = normalizeFolderId(targetFolder.parentId);
        const isSameParent = draggedParent === targetParent;

        const targetList = isSameParent
          ? customFolders.filter((f) => normalizeFolderId(f.parentId) === targetParent)
          : customFolders;
        const fromIdx = targetList.findIndex((f) => f.id === item!.id);
        const toIdx = targetList.findIndex((f) => f.id === targetFolderId);

        if (fromIdx !== -1 && toIdx !== -1) {
          const reordered = [...targetList];
          const [moved] = reordered.splice(fromIdx, 1);
          reordered.splice(toIdx, 0, moved);
          const reorderedOrderMap = new Map<string, number>();
          reordered.forEach((f, idx) => reorderedOrderMap.set(f.id, idx + 1));

          const prevOrderById = new Map<string, number>();
          customFolders.forEach((f) => prevOrderById.set(f.id, f.order ?? 0));

          const nextFolders = isSameParent
            ? customFolders
                .map((f) =>
                  reorderedOrderMap.has(f.id) ? { ...f, order: reorderedOrderMap.get(f.id)! } : f
                )
                .sort((a, b) => {
                  if (normalizeFolderId(a.parentId) === targetParent && normalizeFolderId(b.parentId) === targetParent) {
                    return (a.order || 0) - (b.order || 0);
                  }
                  return 0;
                })
            : reordered.map((f, idx) => ({ ...f, order: idx + 1 }));

          const changedFolders = reordered
            .map((f, idx) => ({ ...f, order: idx + 1 }))
            .filter((f) => prevOrderById.get(f.id) !== f.order);

          if (prevMeta) {
            workspaceMeta.value = {
              ...prevMeta,
              folders: nextFolders,
            };
          }
          if (currentWorkspaceId && changedFolders.length > 0) {
            try {
              const updatedList = await Promise.all(
                changedFolders.map((f) =>
                  ApiService.updateFolder(currentWorkspaceId, f.id, { order: f.order })
                )
              );
              for (const updated of updatedList) {
                if (updated) {
                  applyLocalFolderUpdate(updated, currentWorkspaceId);
                }
              }
            } catch (err: any) {
              const latestMeta = workspaceMeta.value;
              if (latestMeta && prevFolders) {
                workspaceMeta.value = {
                  ...latestMeta,
                  folders: prevFolders,
                };
              }
              toastMessage.value = { text: `更新資料夾順序失敗：${err?.message || '請稍後再試'}` };
            }
          }
        }
      }
    }
  };

  const handleDropOnDoc = async (e: DragEvent, targetDoc: DocSummary) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverTargetId(null);
    let activeDrag = dragItemRef.current || dragItem;
    if (!activeDrag && e.dataTransfer) {
      const raw = e.dataTransfer.getData('text/plain');
      if (raw && raw.startsWith('doc:')) {
        activeDrag = { type: 'doc', id: raw.slice(4) };
      }
    }
    if (!activeDrag || activeDrag.type !== 'doc' || activeDrag.id === targetDoc.id) {
      updateDragItem(null);
      return;
    }
    const draggedDocId = activeDrag.id;
    updateDragItem(null);

    const prevMeta = workspaceMeta.value;
    const targetFolder = normalizeFolderId(targetDoc.folderId);
    const folderDocs = getFolderDocs(targetFolder || 'folder-root');
    const orderedIds = folderDocs.map((d) => d.id).filter((id) => id !== draggedDocId);
    const targetIdx = orderedIds.indexOf(targetDoc.id);
    if (targetIdx !== -1) {
      orderedIds.splice(targetIdx, 0, draggedDocId);
    } else {
      orderedIds.push(draggedDocId);
    }

    // 記錄受影響文件的原始 { folderId, order } 供失敗時精準回滾
    const prevAffectedSnapshot = new Map<string, { folderId: string; order?: number }>();
    if (prevMeta?.docMeta) {
      const nextDocMeta = { ...prevMeta.docMeta };
      orderedIds.forEach((id, idx) => {
        if (nextDocMeta[id]) {
          prevAffectedSnapshot.set(id, {
            folderId: normalizeFolderId(nextDocMeta[id].folderId),
            order: nextDocMeta[id].order,
          });
          nextDocMeta[id] = { ...nextDocMeta[id], folderId: targetFolder, order: idx + 1 };
        }
      });
      workspaceMeta.value = { ...prevMeta, docMeta: nextDocMeta };
    }

    const wsId = currentWorkspaceId || prevMeta?.workspaceId || '';
    if (wsId) {
      try {
        await ApiService.reorderDocs(wsId, orderedIds, targetFolder);
        await applyLocalDocsReorder({
          workspaceId: wsId,
          orderedDocIds: orderedIds,
          targetFolderId: targetFolder,
        });
      } catch (err: any) {
        const latestMeta = workspaceMeta.value;
        if (latestMeta?.docMeta && prevAffectedSnapshot.size > 0) {
          const rolledBackDocMeta = { ...latestMeta.docMeta };
          for (const [id, snap] of prevAffectedSnapshot.entries()) {
            if (rolledBackDocMeta[id]) {
              rolledBackDocMeta[id] = {
                ...rolledBackDocMeta[id],
                folderId: snap.folderId,
                order: snap.order,
              };
            }
          }
          workspaceMeta.value = { ...latestMeta, docMeta: rolledBackDocMeta };
        }
        toastMessage.value = { text: `調整文件順序失敗：${err?.message || '請稍後再試'}` };
      }
    } else {
      await applyLocalDocsReorder({
        workspaceId: '',
        orderedDocIds: orderedIds,
        targetFolderId: targetFolder,
      });
    }
  };

  const toggleFolder = (folderId: string) => {
    setExpandedFolders((prev) => ({
      ...prev,
      [folderId]: !prev[folderId],
    }));
  };

  const handleCreateFolderSubmit = (e: Event) => {
    e.preventDefault();
    if (newFolderName.trim()) {
      onCreateFolder(newFolderName.trim(), '');
      setNewFolderName('');
      setShowNewFolderInput(false);
    }
  };

  // 監聽原地重新命名啟動狀態：自動展開祖先資料夾並選取輸入框
  const activeEditingFolderId = editingFolderId.value;
  useEffect(() => {
    if (!activeEditingFolderId) return;
    const target = folders.find((f) => f.id === activeEditingFolderId);
    if (!target) return;
    cancelRenameRef.current = false;
    committedRenameRef.current = false;
    isRenameComposingRef.current = false;
    setRenameDraft(target.name || '');

    const ancestors = getAncestorFolderIds(folders, activeEditingFolderId);
    if (ancestors.length > 0) {
      setExpandedFolders((prev) => {
        const next = { ...prev };
        for (const aid of ancestors) next[aid] = true;
        return next;
      });
    }
    const timer = setTimeout(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }, 0);
    return () => clearTimeout(timer);
  }, [activeEditingFolderId]);

  // 監聽原地新增子資料夾啟動狀態
  const activeSubfolderParentId = creatingSubfolderParentId.value;
  useEffect(() => {
    if (activeSubfolderParentId === null) return;
    if (activeSubfolderParentId === '' || activeSubfolderParentId === 'folder-root') {
      setShowNewFolderInput(true);
      creatingSubfolderParentId.value = null;
      return;
    }
    isSubfolderComposingRef.current = false;
    setSubfolderDraft('');
    const ancestors = getAncestorFolderIds(folders, activeSubfolderParentId);
    setExpandedFolders((prev) => {
      const next = { ...prev, [activeSubfolderParentId]: true };
      for (const aid of ancestors) next[aid] = true;
      return next;
    });
    const timer = setTimeout(() => {
      subfolderInputRef.current?.focus();
    }, 0);
    return () => clearTimeout(timer);
  }, [activeSubfolderParentId]);

  // 監聽全部展開 / 收合子項指令
  const expandCmd = folderTreeExpandCommand.value;
  useEffect(() => {
    if (!expandCmd) return;
    if (expandCmd.folderId === 'folder-root') {
      setExpandedFolders((prev) => ({ ...prev, 'folder-root': expandCmd.expand }));
      return;
    }
    const descendants = collectDescendantFolderIds(folders, expandCmd.folderId);
    setExpandedFolders((prev) => {
      const next = { ...prev, [expandCmd.folderId]: expandCmd.expand };
      for (const did of descendants) {
        next[did] = expandCmd.expand;
      }
      return next;
    });
  }, [expandCmd?.seq]);

  // 支援選中資料夾時按 F2 進入原地重新命名
  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'F2') return;
      if (editingFolderId.value || contextMenuState.value) return;
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.isContentEditable)
      ) {
        return;
      }
      const currFolderId = activeFolderId.value;
      if (
        activeView.value === 'explorer' &&
        currFolderId &&
        currFolderId !== 'all' &&
        currFolderId !== 'folder-root' &&
        currFolderId !== 'trash' &&
        currFolderId !== 'folders-canvas' &&
        !currFolderId.startsWith('tag:') &&
        folders.some((f) => f.id === currFolderId && (!f.deletedAt || f.deletedAt === 0))
      ) {
        e.preventDefault();
        editingFolderId.value = currFolderId;
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, [folders]);

  const commitFolderRename = async (folder: Folder) => {
    if (cancelRenameRef.current || committedRenameRef.current) return;
    committedRenameRef.current = true;
    const rawValue = renameInputRef.current ? renameInputRef.current.value : renameDraft;
    const trimmed = rawValue.trim();
    editingFolderId.value = null;
    if (!trimmed || trimmed === folder.name) {
      return;
    }
    if (onRenameFolder) {
      await onRenameFolder(folder.id, trimmed);
      return;
    }
    if (currentWorkspaceId) {
      try {
        const updated = await ApiService.updateFolder(currentWorkspaceId, folder.id, { name: trimmed });
        applyLocalFolderUpdate(updated || { ...folder, name: trimmed }, currentWorkspaceId);
      } catch (err: any) {
        toastMessage.value = { text: `重新命名失敗：${err?.message || '請稍後再試'}` };
      }
    } else {
      applyLocalFolderUpdate({ ...folder, name: trimmed }, '');
    }
  };

  const handleCreateSubfolderSubmit = (e: Event, parentId: string) => {
    e.preventDefault();
    const rawValue = subfolderInputRef.current ? subfolderInputRef.current.value : subfolderDraft;
    const trimmed = rawValue.trim();
    if (!trimmed) return;
    onCreateFolder(trimmed, parentId);
    setSubfolderDraft('');
    creatingSubfolderParentId.value = null;
  };

  // 開啟工作區設定彈窗 (對齊圖 1 規格)
  const handleOpenSettings = () => {
    showWorkspaceSettingsModal.value = true;
  };

  // 開啟「工作區設定 ＞ 整合與插件市場」
  const handleOpenPluginsMarketplace = () => {
    settingsTargetMenu.value = 'integrations';
    showWorkspaceSettingsModal.value = true;
    playUISound('click');
    closeSidebarIfMobile();
  };

  // 點擊側邊欄已啟用插件：應用型工作台開啟主畫布插件分頁，工具型開啟插件市場設定
  const handleClickSidebarPlugin = (plugin: PluginCatalogItem) => {
    if (plugin.surfaceKind === 'workspace_app') {
      playUISound('click');
      if (onOpenPluginApp) {
        onOpenPluginApp(plugin.id, plugin.name);
      } else {
        const tabId = `tab-plugin-${plugin.id}`;
        const existing = openTabs.value.find(
          (t) => t.id === tabId || (t.type === 'plugin' && t.pluginId === plugin.id)
        );
        if (existing) {
          activeTabId.value = existing.id;
        } else {
          const newTab: AppTab = {
            id: tabId,
            title: plugin.name,
            type: 'plugin',
            pluginId: plugin.id,
            closable: true,
          };
          openTabs.value = [...openTabs.value, newTab];
          activeTabId.value = newTab.id;
        }
        activePluginId.value = plugin.id;
        activeView.value = 'plugin';
      }
      closeSidebarIfMobile();
      return;
    }
    handleOpenPluginsMarketplace();
  };

  // 開啟所有資料夾畫布 Tab
  const handleOpenFoldersCanvas = () => {
    activeFolderId.value = 'folders-canvas';
    activeView.value = 'explorer';
    const existing = openTabs.value.find((t) => t.type === 'folders');
    if (existing) {
      activeTabId.value = existing.id;
    } else {
      const newTab = { id: 'tab-folders', title: '資料夾', type: 'folders' as const, closable: true };
      openTabs.value = [...openTabs.value, newTab];
      activeTabId.value = newTab.id;
    }
    closeSidebarIfMobile();
  };

  // 開啟「與我共享」Tab (展示被他人分享可編輯/閱讀的文件)
  const handleOpenSharedWithMe = () => {
    activeView.value = 'shared';
    const existing = openTabs.value.find((t) => t.type === 'shared');
    if (existing) {
      activeTabId.value = existing.id;
    } else {
      const newTab: AppTab = {
        id: 'tab-shared',
        title: '與我共享',
        type: 'shared',
        closable: true,
      };
      openTabs.value = [...openTabs.value, newTab];
      activeTabId.value = newTab.id;
    }
    closeSidebarIfMobile();
  };

  // 點擊標籤：在 TabBar 新增/聚焦該標籤分頁，並在右側過濾顯示 (1:1 對齊 media_1793708283585_9d51ae15.png)
  const handleSelectTag = (tag: string) => {
    activeTag.value = tag;
    activeFolderId.value = `tag:${tag}`;
    activeView.value = 'explorer';
    if (isMobile.value) {
      mobileExplorerView.value = 'folder';
    }

    const tabId = `tab-tag-${tag}`;
    const existing = openTabs.value.find((t) => t.id === tabId);
    if (!existing) {
      const newTab: AppTab = {
        id: tabId,
        title: `# ${tag}`,
        type: 'all',
        closable: true,
      };
      openTabs.value = [...openTabs.value, newTab];
    }
    activeTabId.value = tabId;
    setShowTagSearchPopover(false);
    if (onSelectFolder) onSelectFolder(`tag:${tag}`);
    closeSidebarIfMobile();
  };

  // 右鍵選單
  const handleDocContextMenu = (e: MouseEvent, doc: DocSummary) => {
    e.preventDefault();
    e.stopPropagation();
    contextMenuState.value = {
      visible: true,
      x: e.clientX,
      y: e.clientY,
      type: 'doc',
      targetId: doc.id,
      title: (!doc.title || doc.title === '未命名筆記') ? '未命名頁面' : doc.title,
      isPublic: doc.isPublic,
      publicUrl: doc.publicUrl,
      folderId: doc.folderId,
    };
  };

  const handleFolderContextMenu = (e: MouseEvent, f: Folder, isRoot = false) => {
    e.preventDefault();
    e.stopPropagation();
    contextMenuState.value = {
      visible: true,
      x: e.clientX,
      y: e.clientY,
      type: 'folder',
      targetId: f.id,
      title: f.name,
      isRootFolder: isRoot || f.id === 'folder-root',
      icon: f.icon,
      color: f.color,
      parentId: f.parentId,
    };
  };

  // 核心主視圖切換共用處理器（供展開態側欄與桌面 68px Mini Rail 共用）
  const handleOpenAllDocs = () => {
    activeTag.value = null;
    activeFolderId.value = 'all';
    activeView.value = 'explorer';
    activeTabId.value = 'tab-all';
    if (isMobile.value) {
      mobileExplorerView.value = 'all';
    }
    if (typeof window !== 'undefined') {
      window.location.hash = '';
      localStorage.setItem('nraft_last_view', 'explorer');
      localStorage.setItem('nraft_active_folder_id', 'all');
      localStorage.removeItem('nraft_active_doc_id');
    }
    closeSidebarIfMobile();
  };

  const handleOpenTasks = () => {
    activeView.value = 'tasks';
    closeSidebarIfMobile();
  };

  const handleOpenCalendar = () => {
    activeView.value = 'calendar';
    closeSidebarIfMobile();
  };

  const handleOpenTrash = () => {
    activeTag.value = null;
    activeFolderId.value = 'trash';
    activeView.value = 'explorer';
    if (isMobile.value) {
      mobileExplorerView.value = 'folder';
    }
    if (onSelectFolder) onSelectFolder('trash');
    closeSidebarIfMobile();
  };

  // 桌面端側欄收合態為 68px Gemini Icon Mini Rail（D3）
  const isRailMode = isDesktop.value && sidebarCollapsed.value;

  // 切入桌面 Mini Rail 收合態時亦安全釋放進行中的垂直拖拉
  useEffect(() => {
    if (isRailMode && activeSectionResizeCleanupRef.current) {
      activeSectionResizeCleanupRef.current();
      activeSectionResizeCleanupRef.current = null;
    }
  }, [isRailMode]);

  // 訂閱側邊欄各分區垂直高度與當前拖拉中分區狀態
  const sectionHeights = sidebarSectionHeights.value;
  const resizingSection = activeResizingSidebarSection.value;

  const getSectionBodyEl = (key: SidebarResizableSectionKey): HTMLDivElement | null => {
    switch (key) {
      case 'favorites':
        return favoritesBodyRef.current;
      case 'plugins':
        return pluginsBodyRef.current;
      case 'folders':
        return foldersBodyRef.current;
      case 'tags':
        return tagsBodyRef.current;
    }
  };

  const handleSectionResizeStart = (
    key: SidebarResizableSectionKey,
    e: PointerEvent | MouseEvent,
    source: 'pointer' | 'mouse'
  ) => {
    if (typeof e.button === 'number' && e.button !== 0) return;
    // 防止瀏覽器在同一次按下手勢中於 pointerdown 後補發相容 mousedown 重複啟動拖拉
    if (source === 'mouse' && activeSectionResizeCleanupRef.current !== null) {
      return;
    }

    e.preventDefault();
    e.stopPropagation();

    // 智慧自動展開：對收起中的收藏或插件分隔線按下拖拉時立即展開
    const wasCollapsed =
      (key === 'favorites' && !isFavoritesExpanded) ||
      (key === 'plugins' && !isPluginsExpanded);

    if (key === 'favorites' && !isFavoritesExpanded) {
      setIsFavoritesExpanded(true);
    } else if (key === 'plugins' && !isPluginsExpanded) {
      setIsPluginsExpanded(true);
    }

    const bodyEl = getSectionBodyEl(key);
    const measuredHeight = bodyEl ? bodyEl.getBoundingClientRect().height : 0;
    const storedHeight = sidebarSectionHeights.value[key];
    const fallbackHeight = SIDEBAR_SECTION_HEIGHT_BOUNDS[key].defaultHeight;
    const initialHeight = wasCollapsed
      ? (typeof storedHeight === 'number' ? storedHeight : fallbackHeight)
      : (measuredHeight > 0
          ? measuredHeight
          : (typeof storedHeight === 'number' ? storedHeight : fallbackHeight));

    if (activeSectionResizeCleanupRef.current) {
      activeSectionResizeCleanupRef.current();
      activeSectionResizeCleanupRef.current = null;
    }

    const cleanup = startSidebarSectionResize({
      key,
      startY: e.clientY,
      initialHeight,
      onEnd: () => {
        if (activeSectionResizeCleanupRef.current === cleanup) {
          activeSectionResizeCleanupRef.current = null;
        }
      },
    });
    activeSectionResizeCleanupRef.current = cleanup;
  };

  const renderSectionResizeHandle = (key: SidebarResizableSectionKey, label: string) => {
    const isResizing = resizingSection === key;
    const currentHeight = sectionHeights[key];
    const bounds = SIDEBAR_SECTION_HEIGHT_BOUNDS[key];
    return (
      <div
        role="separator"
        tabIndex={0}
        aria-orientation="horizontal"
        aria-label={`上下拖拉調整${label}高度`}
        aria-valuemin={bounds.min}
        aria-valuemax={bounds.max}
        aria-valuenow={typeof currentHeight === 'number' ? currentHeight : undefined}
        data-testid={`sidebar-resize-handle-${key}`}
        data-resizing={isResizing ? 'true' : undefined}
        class={`nraft-sidebar__section-resize-handle ${isResizing ? 'is-resizing' : ''}`}
        title="上下拖拉調整高度（雙擊重設）"
        onPointerDown={(e) => handleSectionResizeStart(key, e as unknown as PointerEvent, 'pointer')}
        onMouseDown={(e) => handleSectionResizeStart(key, e as unknown as MouseEvent, 'mouse')}
        onDblClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          resetSidebarSectionHeight(key);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            e.stopPropagation();
            if (key === 'favorites' && !isFavoritesExpanded) setIsFavoritesExpanded(true);
            if (key === 'plugins' && !isPluginsExpanded) setIsPluginsExpanded(true);
            const bodyEl = getSectionBodyEl(key);
            const measured = bodyEl ? bodyEl.getBoundingClientRect().height : 0;
            const base =
              typeof currentHeight === 'number'
                ? currentHeight
                : (measured > 0 ? measured : bounds.defaultHeight);
            const step = e.shiftKey ? 32 : 16;
            const next = clampSidebarSectionHeight(key, base + (e.key === 'ArrowDown' ? step : -step));
            setSidebarSectionHeight(key, next, true);
          } else if (e.key === 'Backspace' || e.key === 'Delete') {
            e.preventDefault();
            e.stopPropagation();
            resetSidebarSectionHeight(key);
          }
        }}
      />
    );
  };

  const renderModals = () => (
    <Fragment>
      {/* 空間成員管理與 Email 邀請彈窗 */}
      {(showMembersModal || showWorkspaceMembersModal.value) && (
        <WorkspaceMembersModal
          workspace={currentWsObj || null}
          currentWorkspaceId={currentWorkspaceId}
          onClose={() => {
            setShowMembersModal(false);
            showWorkspaceMembersModal.value = false;
          }}
          onMembersUpdated={() => loadWorkspaces()}
        />
      )}

      {/* 電腦桌面版安裝引導彈窗 (PWA / 獨立視窗快捷方式) */}
      {showDesktopAppModal && (
        <div
          class="nui-modal-overlay nui-modal-overlay--topmost nraft-desktop-app-overlay"
          onClick={() => setShowDesktopAppModal(false)}
        >
          <div
            class="nraft-desktop-app-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div class="nraft-desktop-app-modal__header">
              <h3 class="nraft-desktop-app-modal__title">安裝 Nraft.do 電腦桌面版</h3>
              <button
                type="button"
                class="nraft-desktop-app-modal__close"
                onClick={() => setShowDesktopAppModal(false)}
                aria-label="關閉"
              >
                <CloseIcon size={16} />
              </button>
            </div>
            <p class="nraft-desktop-app-modal__desc">
              將 Nraft.do 安裝為獨立桌面視窗應用程式，獲得無網址列專注寫作與離線快取體驗：
            </p>
            <ul class="nraft-desktop-app-modal__list">
              <li><strong>Chrome / Edge (macOS・Windows)：</strong>點擊網址列右側「安裝」圖示，或選單「儲存並分享 → 安裝 Nraft.do」。</li>
              <li><strong>Safari (macOS)：</strong>選單「檔案 → 加入 Dock」。</li>
            </ul>
            <div class="nraft-desktop-app-modal__actions">
              <button
                type="button"
                class="nraft-desktop-app-modal__btn nraft-desktop-app-modal__btn--secondary"
                onClick={() => {
                  const url = window.location.origin;
                  navigator.clipboard?.writeText(url).then(() => {
                    toastMessage.value = { text: '已複製 Nraft.do 桌面安裝網址', url };
                  }).catch(() => {});
                }}
              >
                複製網址
              </button>
              <button
                type="button"
                class="nraft-desktop-app-modal__btn nraft-desktop-app-modal__btn--primary"
                onClick={() => setShowDesktopAppModal(false)}
              >
                完成
              </button>
            </div>
          </div>
        </div>
      )}
    </Fragment>
  );

  if (isRailMode) {
    return (
      <aside
        class="nraft-sidebar nraft-sidebar--rail"
        data-sidebar-mode="rail"
        aria-label="快捷導航列"
      >
        <button
          type="button"
          class="nraft-sidebar__rail-fab nraft-sidebar__new-doc-row"
          onClick={() => onNewDoc()}
          title="新增文件"
          aria-label="新增文件"
        >
          <PlusIcon size={20} />
        </button>

        <nav class="nraft-sidebar__rail-nav" aria-label="主要視圖">
          <button
            type="button"
            class={`nraft-sidebar__rail-btn nraft-sidebar__nav-item ${activeView.value === 'explorer' && activeFolderId.value === 'all' ? 'nraft-sidebar__nav-item--active' : ''}`}
            onClick={handleOpenAllDocs}
            title="所有文件"
            aria-label="所有文件"
          >
            <FileTextIcon size={18} class="nui-nav-svg" />
          </button>

          <button
            type="button"
            class={`nraft-sidebar__rail-btn nraft-sidebar__nav-item ${activeView.value === 'tasks' ? 'nraft-sidebar__nav-item--active' : ''}`}
            onClick={handleOpenTasks}
            title="任務"
            aria-label="任務"
          >
            <CheckSquareIcon size={18} class="nui-nav-svg" />
          </button>

          <button
            type="button"
            class={`nraft-sidebar__rail-btn nraft-sidebar__nav-item ${activeView.value === 'calendar' ? 'nraft-sidebar__nav-item--active' : ''}`}
            onClick={handleOpenCalendar}
            title="日曆"
            aria-label="日曆"
          >
            <CalendarIcon size={18} class="nui-nav-svg" />
          </button>

          <button
            type="button"
            class={`nraft-sidebar__rail-btn nraft-sidebar__nav-item ${activeView.value === 'shared' ? 'nraft-sidebar__nav-item--active active' : ''}`}
            onClick={handleOpenSharedWithMe}
            title="與我共享"
            aria-label="與我共享"
          >
            <UsersIcon size={18} class="nui-nav-svg" />
          </button>

          <button
            type="button"
            class={`nraft-sidebar__rail-btn nraft-sidebar__nav-item ${activeView.value === 'graph' ? 'nraft-sidebar__nav-item--active active' : ''}`}
            data-testid="sidebar-viz-graph"
            onClick={() => handleOpenVisualizationView('graph')}
            title="知識圖譜"
            aria-label="知識圖譜"
          >
            <GraphIcon size={18} class="nui-nav-svg" />
          </button>
        </nav>

        <div class="nraft-sidebar__rail-footer">
          <button
            type="button"
            class="nraft-sidebar__rail-btn nraft-sidebar__rail-settings-btn"
            onClick={handleOpenSettings}
            title="工作區設定"
            aria-label="工作區設定"
          >
            <SettingsIcon size={18} class="nui-nav-svg" />
          </button>
        </div>

        {renderModals()}
      </aside>
    );
  }

  // 計算自訂資料夾與全工作區標籤清單（供空態提示與列表渲染共用）
  const cleanFolders = folders
    .filter((f) => f.id !== 'folder-root' && f.name !== '根目錄' && (!f.deletedAt || f.deletedAt === 0))
    .sort((a, b) => (a.order || 0) - (b.order || 0));
  const hasCustomFolders = cleanFolders.length > 0;

  const workspaceTagSet = new Set<string>(customWorkspaceTags.value);
  activeDocsList.forEach((d) => {
    (d.tags || []).forEach((t) => {
      if (t) workspaceTagSet.add(t);
    });
  });
  const allWorkspaceTags = Array.from(workspaceTagSet);

  // 讀取目前工作區真實已安裝且啟用中的內建與自訂插件清單
  void installedPlugins.value;
  void customPlugins.value;
  const activePlugins = getActiveSidebarPlugins();

  return (
    <Fragment>
      {renderBackdrop && !sidebarCollapsed.value && isTabletDown.value && (
        <div
          class="nraft-sidebar-backdrop"
          onClick={() => (sidebarCollapsed.value = true)}
          aria-label="點擊關閉側邊欄"
        />
      )}
      <aside
        class="nraft-sidebar"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
      >
        {/* 移動端頂部標題與關閉按鈕 */}
        <div class="nraft-sidebar-mobile-header">
          <div class="nraft-sidebar-mobile-title">
            <AppBrandIcon size={20} borderRadius={5} />
            <span>{currentWsObj?.name || '個人空間'}</span>
          </div>
          <button
            type="button"
            class="nraft-sidebar-close-btn"
            onClick={() => (sidebarCollapsed.value = true)}
            title="關閉側邊欄"
            aria-label="關閉側邊欄"
          >
            <CloseIcon size={18} />
          </button>
        </div>

        {/* 頂部工作區切換器：單行圓角膠囊（禁止放置 .nui-sidebar-toggle-btn） */}
        <div class="nui-ws-header-container">
          <div class="nraft-sidebar__ws-pill-row">
            <div
              class="nraft-sidebar__workspace-header"
              onClick={(e) => {
                e.stopPropagation();
                handleOpenSettings();
              }}
              title="點擊進入工作區設定"
            >
              <div class="nui-ws-icon">
                <AppBrandIcon size={22} borderRadius={6} />
              </div>
              <div class="nui-ws-title">
                <span class="nui-ws-name">
                  {currentWsObj?.name || '個人空間'}
                </span>
              </div>
            </div>
            <button
              type="button"
              class={`nui-ws-chevron nraft-sidebar__ws-trigger ${showWsMenu ? 'is-open' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                setShowWsMenu(!showWsMenu);
                loadWorkspaces();
              }}
              title="切換空間"
              aria-label="切換工作區空間"
              aria-expanded={showWsMenu}
            >
              <ChevronDownIcon size={14} />
            </button>
          </div>

          {/* Gemini 質感浮層工作區切換選單 */}
          {showWsMenu && (
            <div class="nui-ws-switcher-dropdown">
              <div class="ws-dropdown-header">
                <div class="ws-dropdown-title-row">
                  <span class="ws-current-badge">{currentWsObj?.type === 'team' ? '團隊工作區' : '個人空間'}</span>
                  <button
                    type="button"
                    class="ws-settings-btn"
                    onClick={() => {
                      handleOpenSettings();
                      setShowWsMenu(false);
                    }}
                    title="空間設定"
                    aria-label="空間設定"
                  >
                    <SettingsIcon size={14} />
                  </button>
                </div>
                <div class="ws-current-name">{currentWsObj?.name || '個人空間'}</div>
              </div>

              {/* 1. 個人空間列表 */}
              {personalSpaces.length > 0 && (
                <div class="ws-dropdown-section">
                  <div class="ws-section-label">個人空間 (Personal)</div>
                  {personalSpaces.map((ws) => (
                    <div
                      key={ws.id}
                      class={`ws-dropdown-item ${ws.id === resolvedWorkspaceId ? 'active' : ''}`}
                      onClick={() => {
                        if (onSwitchWorkspace && ws.id !== resolvedWorkspaceId) {
                          onSwitchWorkspace(ws.id);
                        }
                        setShowWsMenu(false);
                      }}
                    >
                      <span class="ws-item-icon">
                        <HomeIcon size={14} />
                      </span>
                      <span class="ws-item-name">{ws.name}</span>
                      {ws.id === resolvedWorkspaceId && (
                        <span class="ws-check" aria-hidden="true">
                          <CheckIcon size={14} strokeWidth={2.1} />
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* 2. 團隊工作區空間列表 */}
              {teamSpaces.length > 0 && (
                <div class="ws-dropdown-section">
                  <div class="ws-section-label">團隊工作區 (Team Workspaces)</div>
                  {teamSpaces.map((ws) => (
                    <div
                      key={ws.id}
                      class={`ws-dropdown-item ${ws.id === resolvedWorkspaceId ? 'active' : ''}`}
                      onClick={() => {
                        if (onSwitchWorkspace && ws.id !== resolvedWorkspaceId) {
                          onSwitchWorkspace(ws.id);
                        }
                        setShowWsMenu(false);
                      }}
                    >
                      <span class="ws-item-icon">
                        <UsersIcon size={14} />
                      </span>
                      <div class="ws-item-info">
                        <span class="ws-item-name">{ws.name}</span>
                        <span class="ws-item-members-hint">{ws.memberCount || 1} 位成員</span>
                      </div>
                      {ws.id === resolvedWorkspaceId && (
                        <span class="ws-check" aria-hidden="true">
                          <CheckIcon size={14} strokeWidth={2.1} />
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <div class="ws-dropdown-divider" />

              {/* 3. 快捷操作按鈕 */}
              <div class="ws-dropdown-actions">
                <button
                  type="button"
                  class="ws-action-btn"
                  onClick={() => {
                    showCreateWorkspaceModal.value = true;
                    setShowWsMenu(false);
                  }}
                >
                  <span class="btn-icon">
                    <PlusIcon size={14} />
                  </span>
                  <span>建立新工作區空間...</span>
                </button>

                {currentWsObj?.type === 'team' ? (
                  <button
                    type="button"
                    class="ws-action-btn"
                    onClick={() => {
                      setShowMembersModal(true);
                      showWorkspaceMembersModal.value = true;
                      setShowWsMenu(false);
                    }}
                    title="邀請成員加入此團隊工作區（整個工作區所有文件均可檢視與編輯）"
                  >
                    <span class="btn-icon">
                      <UsersIcon size={14} />
                    </span>
                    <span>空間成員與 Email 邀請...</span>
                  </button>
                ) : (
                  <div
                    class="ws-action-btn ws-action-note"
                    title="個人空間不能邀請別人加入空間，只能在單篇文檔內使用「分享」共享檢視與編輯。如需整個工作區共享，請建立團隊工作區。"
                  >
                    <span class="btn-icon">
                      <LockIcon size={14} />
                    </span>
                    <span>個人空間不可邀請空間成員 (僅限單篇文件分享)</span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* 標誌性 Gemini 膠囊主 CTA「+ 新增文件」 */}
        <button
          type="button"
          class="nraft-sidebar__new-doc-row"
          onClick={() => onNewDoc()}
          title="建立新文件"
        >
          <PlusIcon size={16} />
          <span>新增文件</span>
        </button>

        {/* 五大主導航全圓角膠囊清單 */}
        <nav class="nraft-sidebar__nav-group">
          {/* 1. 所有文件 */}
          <div
            class={`nraft-sidebar__nav-item ${activeView.value === 'explorer' && activeFolderId.value === 'all' ? 'nraft-sidebar__nav-item--active' : ''}`}
            onClick={handleOpenAllDocs}
            title="所有文件"
          >
            <span class="nav-icon">
              <FileTextIcon size={16} class="nui-nav-svg" />
            </span>
            <span class="nav-label">所有文件</span>
          </div>

          {/* 2. 任務 */}
          <div
            class={`nraft-sidebar__nav-item ${activeView.value === 'tasks' ? 'nraft-sidebar__nav-item--active' : ''}`}
            onClick={handleOpenTasks}
            title="任務"
          >
            <span class="nav-icon">
              <CheckSquareIcon size={16} class="nui-nav-svg" />
            </span>
            <span class="nav-label">任務</span>
          </div>

          {/* 3. 日曆 */}
          <div
            class={`nraft-sidebar__nav-item ${activeView.value === 'calendar' ? 'nraft-sidebar__nav-item--active' : ''}`}
            onClick={handleOpenCalendar}
            title="日曆"
          >
            <span class="nav-icon">
              <CalendarIcon size={16} class="nui-nav-svg" />
            </span>
            <span class="nav-label">日曆</span>
          </div>

          {/* 4. 與我共享 */}
          <div
            class={`nraft-sidebar__nav-item ${activeView.value === 'shared' ? 'nraft-sidebar__nav-item--active active' : ''}`}
            onClick={handleOpenSharedWithMe}
            title="與我共享 (查看被他人分享可編輯/閱讀的文件)"
          >
            <span class="nav-icon">
              <UsersIcon size={16} class="nui-nav-svg" />
            </span>
            <span class="nav-label">與我共享</span>
          </div>

          {/* 5. 垃圾桶 (Trash) */}
          <div
            class={`nraft-sidebar__nav-item nraft-sidebar__nav-item--with-badge ${activeView.value === 'explorer' && activeFolderId.value === 'trash' ? 'nraft-sidebar__nav-item--active' : ''}`}
            onClick={handleOpenTrash}
            title="垃圾桶 (保留 30 天內已軟刪除的文件)"
          >
            <div class="nraft-sidebar__nav-item-main">
              <span class="nav-icon">
                <TrashIcon size={16} class="nui-nav-svg" />
              </span>
              <span class="nav-label">垃圾桶</span>
            </div>
            {trashDocsCount > 0 && (
              <span class="trash-count-badge">{trashDocsCount}</span>
            )}
          </div>
        </nav>

        {/* 中間滾動區域：收藏 + 插件 + 資料夾 + 標籤 + 知識視覺化 */}
        <div class="nraft-sidebar__scroll-area">
          {/* 收藏清單 (Starred Docs) — 預設展開 */}
          <div
            class="nraft-sidebar__section nraft-sidebar__section--favorites"
            data-testid="sidebar-favorites-section"
          >
            <div class="nraft-sidebar__section-header nraft-sidebar__section-header--accordion">
              <button
                type="button"
                class="nraft-sidebar__accordion-toggle"
                data-testid="sidebar-favorites-toggle"
                data-chevron-state={isFavoritesExpanded ? 'up' : 'right'}
                aria-expanded={isFavoritesExpanded}
                onClick={() => setIsFavoritesExpanded((prev) => !prev)}
                title={isFavoritesExpanded ? '收起收藏清單' : '展開收藏清單'}
              >
                <SidebarAccordionChevron expanded={isFavoritesExpanded} />
                <span class="section-title">收藏</span>
                {starredDocs.length > 0 && (
                  <span class="nraft-sidebar__section-count">{starredDocs.length}</span>
                )}
              </button>
            </div>
            {isFavoritesExpanded && (
              <div
                ref={favoritesBodyRef}
                class={`nraft-sidebar__section-body ${typeof sectionHeights.favorites === 'number' ? 'nraft-sidebar__section-body--resizable' : ''}`}
                data-testid="sidebar-favorites-content"
                style={typeof sectionHeights.favorites === 'number' ? { height: `${sectionHeights.favorites}px` } : undefined}
              >
                {starredDocs.length === 0 && <div class="section-hint">收藏文件以便快速存取</div>}
                {starredDocs.map((doc) => (
                  <div
                    key={doc.id}
                    class={`nraft-sidebar__doc-item nraft-sidebar__starred-item ${doc.id === currentDocId && activeView.value === 'editor' ? 'nraft-sidebar__doc-item--active' : ''}`}
                    onClick={() => {
                      onSelectDoc(doc.id);
                      activeView.value = 'editor';
                      closeSidebarIfMobile();
                    }}
                    onContextMenu={(e) => handleDocContextMenu(e, doc)}
                    title={doc.title}
                  >
                    <div class="nraft-sidebar__doc-item-main">
                      <span class="doc-icon">
                        <FileTextIcon size={14} class="nui-nav-svg" />
                      </span>
                      <span class="doc-title">{doc.title || '無標題文件'}</span>
                    </div>
                    <button
                      type="button"
                      class="nraft-sidebar__unstar-btn"
                      title="取消收藏"
                      aria-label={`取消收藏 ${doc.title || '無標題文件'}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleStarredDoc(doc.id);
                        toastMessage.value = { text: `已從收藏中移除「${doc.title || '無標題文件'}」` };
                      }}
                    >
                      <StarIcon size={13} class="nraft-sidebar__star-svg" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {renderSectionResizeHandle('favorites', '收藏')}
          </div>

          {/* 插件區塊 (Workspace Active Plugins) — 預設收起 */}
          <div
            class="nraft-sidebar__section nraft-sidebar__section--plugins"
            data-testid="sidebar-plugins-section"
          >
            <div class="nraft-sidebar__section-header nraft-sidebar__section-header--accordion">
              <button
                type="button"
                class="nraft-sidebar__accordion-toggle"
                data-testid="sidebar-plugins-toggle"
                data-chevron-state={isPluginsExpanded ? 'up' : 'right'}
                aria-expanded={isPluginsExpanded}
                onClick={() => setIsPluginsExpanded((prev) => !prev)}
                title={isPluginsExpanded ? '收起插件選單' : '展開插件選單'}
              >
                <SidebarAccordionChevron expanded={isPluginsExpanded} />
                <span class="section-title">插件</span>
                {activePlugins.length > 0 && (
                  <span class="nraft-sidebar__section-count">{activePlugins.length}</span>
                )}
              </button>
              <button
                type="button"
                class="nraft-sidebar__section-action-btn"
                data-testid="sidebar-plugins-manage-btn"
                onClick={handleOpenPluginsMarketplace}
                title="開啟整合與插件市場"
                aria-label="開啟整合與插件市場"
              >
                插件市場
              </button>
            </div>
            {isPluginsExpanded && (
              <div
                ref={pluginsBodyRef}
                class={`nraft-sidebar__section-body ${typeof sectionHeights.plugins === 'number' ? 'nraft-sidebar__section-body--resizable' : ''}`}
                data-testid="sidebar-plugins-content"
                style={typeof sectionHeights.plugins === 'number' ? { height: `${sectionHeights.plugins}px` } : undefined}
              >
                {activePlugins.length === 0 ? (
                  <div class="nraft-sidebar__plugins-empty" data-testid="sidebar-plugins-empty">
                    <div class="section-hint">尚未啟用插件</div>
                    <button
                      type="button"
                      class="nraft-sidebar__plugins-empty-btn"
                      data-testid="sidebar-plugins-empty-marketplace-btn"
                      onClick={handleOpenPluginsMarketplace}
                    >
                      開啟插件市場
                    </button>
                  </div>
                ) : (
                  <div class="nraft-sidebar__plugins-list" data-testid="sidebar-plugins-list">
                    {activePlugins.map((plugin) => {
                      const isActiveWorkspaceApp =
                        plugin.surfaceKind === 'workspace_app' &&
                        activeView.value === 'plugin' &&
                        activePluginId.value === plugin.id;
                      return (
                        <button
                          key={plugin.id}
                          type="button"
                          class={`nraft-sidebar__plugin-item ${isActiveWorkspaceApp ? 'is-active' : ''}`}
                          data-testid={`sidebar-plugin-item-${plugin.id}`}
                          data-plugin-id={plugin.id}
                          onClick={() => handleClickSidebarPlugin(plugin)}
                          title={
                            plugin.mountLocationHint
                              ? `${plugin.name}（${plugin.mountLocationHint}）`
                              : plugin.name
                          }
                        >
                          <span class="nraft-sidebar__plugin-icon" aria-hidden="true">
                            <LineIcon value={plugin.icon} size={14} class="nui-nav-svg" />
                          </span>
                          <span class="nraft-sidebar__plugin-name">{plugin.name}</span>
                          {plugin.isCustom && (
                            <span class="nraft-sidebar__plugin-badge">自訂</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
            {renderSectionResizeHandle('plugins', '插件')}
          </div>

          {/* 資料夾樹區塊（僅在無自訂資料夾的空態顯示 .section-hint） */}
          <div class="nraft-sidebar__section nraft-sidebar__section--folders">
            <div class="nraft-sidebar__section-header">
              <span class="section-title">資料夾</span>
              <button
                type="button"
                class="nraft-sidebar__section-action-btn"
                onClick={() => setShowNewFolderInput(!showNewFolderInput)}
                title="新增資料夾"
              >
                + 新增資料夾
              </button>
            </div>
            <div
              ref={foldersBodyRef}
              class={`nraft-sidebar__section-body ${typeof sectionHeights.folders === 'number' ? 'nraft-sidebar__section-body--resizable' : ''}`}
              data-testid="sidebar-folders-content"
              style={typeof sectionHeights.folders === 'number' ? { height: `${sectionHeights.folders}px` } : undefined}
            >
            {!hasCustomFolders && (
              <div class="section-hint">依資料夾整理您的文件以便快速存取</div>
            )}

            {showNewFolderInput && (
              <form
                onSubmit={handleCreateFolderSubmit}
                class="nraft-sidebar-new-folder-form"
              >
                <input
                  type="text"
                  class="nraft-sidebar-new-folder-input"
                  placeholder="輸入資料夾名稱..."
                  value={newFolderName}
                  onInput={(e) => setNewFolderName((e.target as HTMLInputElement).value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleCreateFolderSubmit(e);
                    } else if (e.key === 'Escape') {
                      setShowNewFolderInput(false);
                      setNewFolderName('');
                    }
                  }}
                  autoFocus
                />
                <button
                  type="button"
                  class="nraft-sidebar-new-folder-btn"
                  onClick={handleCreateFolderSubmit}
                >
                  建立
                </button>
              </form>
            )}

            {/* 未分類資料夾項 */}
            {(() => {
              const rootCount = countFolderDocs('folder-root');
              const isRootExpanded = !!expandedFolders['folder-root'];
              const rootDocs = isRootExpanded ? getFolderDocs('folder-root') : [];
              return (
                <div class="nraft-sidebar__folder-tree-node">
                  <div
                    class={`nraft-sidebar__folder-row ${activeView.value === 'explorer' && activeFolderId.value === 'folder-root' ? 'active' : ''} ${dragOverTargetId === 'folder-root' ? 'drag-over' : ''}`}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragOverTargetId('folder-root');
                    }}
                    onDragLeave={() => setDragOverTargetId(null)}
                    onDrop={(e) => handleDropOnFolder(e as any, 'folder-root')}
                    onClick={() => {
                      activeTag.value = null;
                      activeFolderId.value = 'folder-root';
                      activeView.value = 'explorer';
                      activeTabId.value = 'tab-all';
                      if (isMobile.value) {
                        mobileExplorerView.value = 'folder';
                      }
                      if (onSelectFolder) onSelectFolder('folder-root');
                      closeSidebarIfMobile();
                    }}
                    onContextMenu={(e) => handleFolderContextMenu(e, { id: 'folder-root', name: '未分類' }, true)}
                  >
                    <div class="nraft-sidebar__folder-row-main">
                      <span
                        class={`folder-expand-chevron ${isRootExpanded ? 'expanded' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleFolder('folder-root');
                        }}
                        title={isRootExpanded ? '收合資料夾' : '展開資料夾'}
                      >
                        <ChevronRightIcon size={12} />
                      </span>
                      <span class="folder-icon">
                        <FolderIcon size={16} />
                      </span>
                      <span class="folder-name">未分類</span>
                    </div>
                    <div class="nraft-sidebar__folder-row-actions">
                      <button
                        type="button"
                        class="nraft-sidebar__folder-more-btn"
                        data-testid="folder-more-btn-folder-root"
                        title="更多操作"
                        aria-label="未分類資料夾更多操作"
                        onClick={(e) => handleFolderContextMenu(e as any, { id: 'folder-root', name: '未分類' }, true)}
                      >
                        <MoreHorizontalIcon size={14} />
                      </button>
                      <span class="folder-doc-count">{rootCount}</span>
                    </div>
                  </div>
                  {isRootExpanded && rootDocs.length > 0 && (
                    <div class="nraft-sidebar__folder-children">
                      {rootDocs.map((doc) => (
                        <div
                          key={doc.id}
                          draggable={true}
                          onDragStart={(e) => {
                            updateDragItem({ type: 'doc', id: doc.id, folderId: 'folder-root' });
                            e.dataTransfer?.setData('text/plain', `doc:${doc.id}`);
                          }}
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={(e) => handleDropOnDoc(e as any, doc)}
                          class={`nraft-sidebar__doc-item ${doc.id === currentDocId && activeView.value === 'editor' ? 'nraft-sidebar__doc-item--active' : ''}`}
                          onClick={() => {
                            onSelectDoc(doc.id);
                            activeView.value = 'editor';
                            closeSidebarIfMobile();
                          }}
                          onContextMenu={(e) => handleDocContextMenu(e, doc)}
                          title={doc.title || '無標題文件'}
                        >
                          <span class="doc-icon">
                            <FileTextIcon size={13} class="nui-nav-svg" />
                          </span>
                          <span class="doc-title">{doc.title || '無標題文件'}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* 自訂資料夾列表（支援多層樹狀縮排、循環參照防禦與過濾 folder-root / 已軟刪除 /「根目錄」） */}
            {(() => {
              const folderIdSet = new Set(cleanFolders.map((f) => f.id));

              const renderFolderNode = (f: Folder, depth: number, pathVisited: Set<string>): any => {
                if (pathVisited.has(f.id) || depth > 8) return null;
                const nextVisited = new Set(pathVisited);
                nextVisited.add(f.id);

                const isFolderActive = activeView.value === 'explorer' && activeFolderId.value === f.id;
                const isRenaming = editingFolderId.value === f.id;
                const isCreatingSubfolder = creatingSubfolderParentId.value === f.id;
                const fCount = countFolderDocs(f.id);
                const isExpanded = !!expandedFolders[f.id] || isCreatingSubfolder;
                const folderDocs = isExpanded ? getFolderDocs(f.id) : [];
                const childFolders = cleanFolders.filter(
                  (cf) => cf.parentId === f.id && cf.id !== f.id && !nextVisited.has(cf.id)
                );

                return (
                  <div
                    key={f.id}
                    class="nraft-sidebar__folder-tree-node"
                    data-folder-id={f.id}
                    style={depth > 0 ? ({ '--folder-depth': depth } as any) : undefined}
                  >
                    <div
                      draggable={(isRenaming ? 'false' : 'true') as any}
                      onDragStart={(e) => {
                        if (isRenaming) {
                          e.preventDefault();
                          return;
                        }
                        updateDragItem({ type: 'folder', id: f.id });
                        e.dataTransfer?.setData('text/plain', `folder:${f.id}`);
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragOverTargetId(f.id);
                      }}
                      onDragLeave={() => setDragOverTargetId(null)}
                      onDrop={(e) => handleDropOnFolder(e as any, f.id)}
                      class={`nraft-sidebar__folder-row ${isFolderActive ? 'active' : ''} ${dragOverTargetId === f.id ? 'drag-over' : ''} ${isRenaming ? 'is-renaming' : ''}`}
                      onClick={() => {
                        if (isRenaming) return;
                        activeTag.value = null;
                        activeFolderId.value = f.id;
                        activeView.value = 'explorer';
                        activeTabId.value = 'tab-all';
                        if (isMobile.value) {
                          mobileExplorerView.value = 'folder';
                        }
                        if (typeof window !== 'undefined') {
                          window.location.hash = `#folder=${f.id}`;
                          localStorage.setItem('nraft_last_view', 'explorer');
                          localStorage.setItem('nraft_active_folder_id', f.id);
                          localStorage.removeItem('nraft_active_doc_id');
                        }
                        if (onSelectFolder) onSelectFolder(f.id);
                        closeSidebarIfMobile();
                      }}
                      onContextMenu={(e) => handleFolderContextMenu(e, f)}
                    >
                      <div class="nraft-sidebar__folder-row-main">
                        <span
                          class={`folder-expand-chevron ${isExpanded ? 'expanded' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleFolder(f.id);
                          }}
                          title={isExpanded ? '收合資料夾' : '展開資料夾'}
                        >
                          <ChevronRightIcon size={12} />
                        </span>
                        <span class="folder-icon">
                          <FolderIcon icon={f.icon} color={f.color} size={16} />
                        </span>
                        {isRenaming ? (
                          <input
                            ref={renameInputRef}
                            type="text"
                            class="nraft-sidebar__folder-rename-input"
                            data-testid={`folder-rename-input-${f.id}`}
                            value={renameDraft}
                            onClick={(e) => e.stopPropagation()}
                            onDblClick={(e) => e.stopPropagation()}
                            onContextMenu={(e) => e.stopPropagation()}
                            onCompositionStart={() => {
                              isRenameComposingRef.current = true;
                            }}
                            onCompositionEnd={() => {
                              isRenameComposingRef.current = false;
                            }}
                            onInput={(e) => setRenameDraft((e.target as HTMLInputElement).value)}
                            onKeyDown={(e) => {
                              e.stopPropagation();
                              if (e.key === 'Enter') {
                                if (isRenameComposingRef.current || (e as any).isComposing || e.keyCode === 229) {
                                  return;
                                }
                                e.preventDefault();
                                void commitFolderRename(f);
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                cancelRenameRef.current = true;
                                editingFolderId.value = null;
                              }
                            }}
                            onBlur={() => {
                              void commitFolderRename(f);
                            }}
                            aria-label={`重新命名資料夾 ${f.name}`}
                            autoFocus
                          />
                        ) : (
                          <span
                            class="folder-name"
                            onDblClick={(e) => {
                              e.stopPropagation();
                              editingFolderId.value = f.id;
                            }}
                            title={f.name}
                          >
                            {f.name}
                          </span>
                        )}
                      </div>
                      {!isRenaming && (
                        <div class="nraft-sidebar__folder-row-actions">
                          <button
                            type="button"
                            class="nraft-sidebar__folder-more-btn"
                            data-testid={`folder-more-btn-${f.id}`}
                            title="更多操作"
                            aria-label={`${f.name} 更多操作`}
                            onClick={(e) => handleFolderContextMenu(e as any, f)}
                          >
                            <MoreHorizontalIcon size={14} />
                          </button>
                          <span class="folder-doc-count">{fCount}</span>
                        </div>
                      )}
                    </div>
                    {isExpanded && (isCreatingSubfolder || childFolders.length > 0 || folderDocs.length > 0) && (
                      <div class="nraft-sidebar__folder-children">
                        {isCreatingSubfolder && (
                          <form
                            class="nraft-sidebar-new-folder-form nraft-sidebar-new-subfolder-form"
                            onSubmit={(e) => handleCreateSubfolderSubmit(e, f.id)}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              ref={subfolderInputRef}
                              type="text"
                              class="nraft-sidebar-new-folder-input nraft-sidebar-new-subfolder-input"
                              data-testid={`subfolder-create-input-${f.id}`}
                              placeholder="輸入子資料夾名稱..."
                              value={subfolderDraft}
                              onCompositionStart={() => {
                                isSubfolderComposingRef.current = true;
                              }}
                              onCompositionEnd={() => {
                                isSubfolderComposingRef.current = false;
                              }}
                              onInput={(e) => setSubfolderDraft((e.target as HTMLInputElement).value)}
                              onKeyDown={(e) => {
                                e.stopPropagation();
                                if (e.key === 'Enter') {
                                  if (isSubfolderComposingRef.current || (e as any).isComposing || e.keyCode === 229) {
                                    return;
                                  }
                                  e.preventDefault();
                                  handleCreateSubfolderSubmit(e, f.id);
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  creatingSubfolderParentId.value = null;
                                  setSubfolderDraft('');
                                }
                              }}
                              autoFocus
                            />
                            <button
                              type="submit"
                              class="nraft-sidebar-new-folder-btn"
                            >
                              建立
                            </button>
                          </form>
                        )}
                        {childFolders.map((cf) => renderFolderNode(cf, depth + 1, nextVisited))}
                        {folderDocs.map((doc) => (
                          <div
                            key={doc.id}
                            draggable={true}
                            onDragStart={(e) => {
                              updateDragItem({ type: 'doc', id: doc.id, folderId: f.id });
                              e.dataTransfer?.setData('text/plain', `doc:${doc.id}`);
                            }}
                            onDragOver={(e) => e.preventDefault()}
                            onDrop={(e) => handleDropOnDoc(e as any, doc)}
                            class={`nraft-sidebar__doc-item ${doc.id === currentDocId && activeView.value === 'editor' ? 'nraft-sidebar__doc-item--active' : ''}`}
                            onClick={() => {
                              onSelectDoc(doc.id);
                              activeView.value = 'editor';
                              closeSidebarIfMobile();
                            }}
                            onContextMenu={(e) => handleDocContextMenu(e, doc)}
                            title={doc.title || '無標題文件'}
                          >
                            <span class="doc-icon">
                              <FileTextIcon size={13} class="nui-nav-svg" />
                            </span>
                            <span class="doc-title">{doc.title || '無標題文件'}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              };

              const topLevelFolders = cleanFolders.filter(
                (f) => !f.parentId || f.parentId === 'folder-root' || !folderIdSet.has(f.parentId)
              );
              const nodes = topLevelFolders.map((f) => renderFolderNode(f, 0, new Set()));

              // 標記所有從頂層可達的資料夾，區分「正常收合未渲染的子資料夾」與「真正無法連回頂層的環狀孤島」
              const reachableFromTop = new Set<string>();
              const markReachable = (startIds: string[]) => {
                const queue = [...startIds];
                while (queue.length > 0) {
                  const currId = queue.shift()!;
                  if (reachableFromTop.has(currId)) continue;
                  reachableFromTop.add(currId);
                  for (const cf of cleanFolders) {
                    if (cf.parentId === currId && !reachableFromTop.has(cf.id)) {
                      queue.push(cf.id);
                    }
                  }
                }
              };
              markReachable(topLevelFolders.map((f) => f.id));

              for (const f of cleanFolders) {
                if (!reachableFromTop.has(f.id)) {
                  nodes.push(renderFolderNode(f, 0, new Set()));
                }
              }
              return nodes;
            })()}
            </div>
            {renderSectionResizeHandle('folders', '資料夾')}
          </div>

          {/* 標籤區塊 */}
          <div class="nraft-sidebar__section nraft-sidebar__section--tags">
            <div
              class="nraft-sidebar__section-header nraft-sidebar__section-header--clickable"
              onClick={() => setShowTagSearchPopover(!showTagSearchPopover)}
            >
              <span class="section-title">標籤</span>
              <button
                type="button"
                class="nraft-sidebar__section-action-btn nraft-sidebar__section-plus-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowTagSearchPopover(!showTagSearchPopover);
                }}
                title="搜尋或新增標籤"
                aria-label="搜尋或新增標籤"
              >
                <PlusIcon size={13} />
              </button>
            </div>

            {/* 懸浮標籤搜尋/選擇面板（保留於捲動容器外避免被 overflow 裁切） */}
            {showTagSearchPopover && (
              <div class="nui-tag-search-popover" onClick={(e) => e.stopPropagation()}>
                <div class="popover-drag-handle-bar" />
                <div class="popover-search-row">
                  <span class="search-icon">
                    <SearchIcon size={14} />
                  </span>
                  <input
                    type="text"
                    autoFocus
                    placeholder="搜尋標籤"
                    value={tagFilterQuery}
                    onInput={(e) => setTagFilterQuery((e.target as HTMLInputElement).value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const cleaned = tagFilterQuery.trim().replace(/^#+/, '');
                        if (cleaned) {
                          addWorkspaceTag(cleaned);
                          handleSelectTag(cleaned);
                          setTagFilterQuery('');
                        }
                      } else if (e.key === 'Escape') {
                        setShowTagSearchPopover(false);
                      }
                    }}
                    class="popover-search-input"
                  />
                </div>

                <div class="popover-tags-list">
                  {(() => {
                    let filteredTags = allWorkspaceTags;
                    if (tagFilterQuery.trim()) {
                      const q = tagFilterQuery.trim().toLowerCase().replace(/^#+/, '');
                      filteredTags = filteredTags.filter((t) => t.toLowerCase().includes(q));
                    }

                    const queryTrimmed = tagFilterQuery.trim().replace(/^#+/, '');
                    const exactMatch = filteredTags.some((t) => t.toLowerCase() === queryTrimmed.toLowerCase());

                    return (
                      <Fragment>
                        {filteredTags.map((tag) => {
                          const isCurrent = activeTag.value === tag;
                          return (
                            <div
                              key={tag}
                              class={`popover-tag-item ${isCurrent ? 'popover-tag-item--active' : ''}`}
                              onClick={() => handleSelectTag(tag)}
                            >
                              <span class="popover-checkbox-icon">{isCurrent ? '☑' : '☐'}</span>
                              <span class="popover-tag-name">{tag}</span>
                            </div>
                          );
                        })}

                        {queryTrimmed && !exactMatch && (
                          <div
                            class="popover-tag-item popover-tag-item--create"
                            onClick={() => {
                              addWorkspaceTag(queryTrimmed);
                              handleSelectTag(queryTrimmed);
                              setTagFilterQuery('');
                            }}
                          >
                            <span class="popover-checkbox-icon">+</span>
                            <span class="popover-tag-name">建立 #{queryTrimmed}</span>
                          </div>
                        )}

                        {filteredTags.length === 0 && !queryTrimmed && (
                          <div class="popover-empty-hint">尚無標籤，在上方輸入並按 Enter 建立</div>
                        )}
                      </Fragment>
                    );
                  })()}
                </div>
              </div>
            )}

            <div
              ref={tagsBodyRef}
              class={`nraft-sidebar__section-body ${typeof sectionHeights.tags === 'number' ? 'nraft-sidebar__section-body--resizable' : ''}`}
              data-testid="sidebar-tags-content"
              style={typeof sectionHeights.tags === 'number' ? { height: `${sectionHeights.tags}px` } : undefined}
            >
              {allWorkspaceTags.length === 0 && (
                <div
                  class="section-hint section-hint--clickable"
                  onClick={() => setShowTagSearchPopover(!showTagSearchPopover)}
                >
                  訂選你的重要標籤以便快速存取
                </div>
              )}

              {/* 既有標籤常駐列表 */}
              {allWorkspaceTags.map((tag) => {
                const isTagActive =
                  activeView.value === 'explorer' &&
                  (activeFolderId.value === `tag:${tag}` || activeTag.value === tag);
                const count = activeDocsList.filter((d) => (d.tags || []).includes(tag)).length;
                return (
                  <div
                    key={tag}
                    class={`nraft-sidebar__folder-row nraft-sidebar__tag-row ${isTagActive ? 'active' : ''}`}
                    onClick={() => handleSelectTag(tag)}
                    title={`檢視所有套用 #${tag} 標籤的文件`}
                  >
                    <div class="nraft-sidebar__folder-row-main">
                      <span class="tag-hash-icon">#</span>
                      <span class="folder-name">{tag}</span>
                    </div>
                    {count > 0 && (
                      <span class="folder-doc-count">{count}</span>
                    )}
                  </div>
                );
              })}
            </div>
            {renderSectionResizeHandle('tags', '標籤')}
          </div>

          {/* 知識視覺化入口 (知識圖譜 / 心智圖) */}
          <div class="nraft-sidebar__section nraft-sidebar__viz-tools">
            <div class="nraft-sidebar__section-header">
              <span class="section-title">知識視覺化</span>
            </div>
            <div class="nraft-sidebar__viz-grid">
              <button
                type="button"
                class={`nraft-sidebar__viz-btn ${activeView.value === 'graph' ? 'active' : ''}`}
                data-testid="sidebar-viz-graph"
                onClick={() => handleOpenVisualizationView('graph')}
                title="開啟工作區雙向連結知識圖譜"
              >
                <GraphIcon size={15} class="nui-nav-svg" />
                <span>知識圖譜</span>
              </button>
              <button
                type="button"
                class={`nraft-sidebar__viz-btn ${activeView.value === 'mindmap' ? 'active' : ''}`}
                data-testid="sidebar-viz-mindmap"
                onClick={() => handleOpenVisualizationView('mindmap')}
                title="開啟工作區層級心智圖"
              >
                <MindmapIcon size={15} class="nui-nav-svg" />
                <span>心智圖</span>
              </button>
            </div>
          </div>
        </div>

        {/* 側邊欄最底端：精緻工具列（保留工作區設定／桌面版／備份／邀請／登出） */}
        <div class="nraft-sidebar__nui-bottom-bar">
          <div class="nui-bottom-icons">
            <button
              type="button"
              class="tool-icon"
              title="工作區設定"
              aria-label="工作區設定"
              onClick={handleOpenSettings}
            >
              <SettingsIcon size={16} class="nui-nav-svg" />
            </button>
            <button
              type="button"
              class="tool-icon"
              title="電腦桌面版 (PWA 獨立視窗安裝)"
              aria-label="電腦桌面版"
              data-testid="sidebar-desktop-app-btn"
              onClick={handleOpenDesktopApp}
            >
              <svg class="nui-nav-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
                <line x1="8" y1="21" x2="16" y2="21" />
                <line x1="12" y1="17" x2="12" y2="21" />
              </svg>
            </button>
            <button
              type="button"
              class={`tool-icon ${isBackingUp ? 'is-loading' : ''}`}
              title={isBackingUp ? '正在產生工作區備份...' : '下載工作區完整 JSON 備份'}
              aria-label="下載工作區完整備份"
              data-testid="sidebar-download-backup-btn"
              onClick={handleDownloadBackup}
            >
              <DownloadIcon size={16} class="nui-nav-svg" />
            </button>
            <button
              type="button"
              class="tool-icon"
              title="團隊協作與邀請成員"
              aria-label="團隊協作與邀請成員"
              onClick={() => {
                setShowMembersModal(true);
                showWorkspaceMembersModal.value = true;
              }}
            >
              <UsersIcon size={16} class="nui-nav-svg" />
            </button>
          </div>
          <button
            type="button"
            class="nui-logout-btn"
            title="登出"
            onClick={(e) => {
              e.preventDefault();
              clearAuthSession();
            }}
          >
            登出
          </button>
        </div>

        {renderModals()}
      </aside>
    </Fragment>
  );
}
