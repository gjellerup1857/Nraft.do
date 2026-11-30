import { h, Fragment } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import { DocSummary, Folder, WorkspaceItem } from '../../types';
import {
  activeView,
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
  starredDocsMap,
  toggleStarredDoc,
  syncStarredDocsFromStorage,
  toastMessage,
  AppTab,
} from '../../state/ui';
import { isTabletDown } from '../../state/responsive';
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
import { ApiService } from '../../services/api';
import { LocalDocStore } from '../../services/idb';
import { WorkspaceMembersModal } from '../Workspace/WorkspaceMembersModal';
import { AppBrandIcon, playUISound } from '../../utils/soundHaptics';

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
  renderBackdrop?: boolean;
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

  // 工作區下拉選單與彈窗狀態（建立新工作區彈窗統一由 app.tsx 全域 showCreateWorkspaceModal 控制）
  const [showWsMenu, setShowWsMenu] = useState(false);
  const [showMembersModal, setShowMembersModal] = useState(false);
  const [workspaceList, setWorkspaceList] = useState<WorkspaceItem[]>([]);

  useEffect(() => {
    loadWorkspaces();
  }, [currentWorkspaceId]);

  const loadWorkspaces = async () => {
    try {
      const list = await ApiService.listWorkspaces();
      setWorkspaceList(list);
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

  const currentWsObj = {
    ...(workspaceList.find((w) => w.id === currentWorkspaceId) || {
      id: currentWorkspaceId,
      name: meta?.name || '個人空間',
      type: (meta?.type as any) || 'personal',
      role: 'owner',
      memberCount: meta?.members?.length || 1,
      members: meta?.members || [],
    }),
    name: meta?.name || workspaceList.find((w) => w.id === currentWorkspaceId)?.name || '個人空間',
  };

  // 個人與團隊工作區列表（當前工作區名稱強制與即時響應式 meta.name 保持 100% 同步）
  const personalSpaces = workspaceList
    .filter((w) => w.type === 'personal')
    .map((w) => (w.id === currentWorkspaceId && meta?.name ? { ...w, name: meta.name } : w));
  if (personalSpaces.length === 0 && currentWsObj.type === 'personal') {
    personalSpaces.push(currentWsObj as any);
  }
  const teamSpaces = workspaceList
    .filter((w) => w.type === 'team')
    .map((w) => (w.id === currentWorkspaceId && meta?.name ? { ...w, name: meta.name } : w));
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

  const renderFolderIcon = (_name: string) => {
    return (
      <svg class="nui-nav-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
      </svg>
    );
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
            <span>{meta?.name || currentWsObj?.name || '個人空間'}</span>
          </div>
          <button
            type="button"
            class="nraft-sidebar-close-btn"
            onClick={() => (sidebarCollapsed.value = true)}
            title="關閉側邊欄"
            aria-label="關閉側邊欄"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {/* 頂部工作區頭像卡片：青綠圖示 + 工作區名稱 ⌵ */}
        <div class="nui-ws-header-container">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div
            class="nraft-sidebar__workspace-header"
            style={{ flex: 1, minWidth: 0, cursor: 'pointer' }}
            onClick={(e) => {
              e.stopPropagation();
              handleOpenSettings();
            }}
            title="點擊進入工作區設定 (對齊圖2)"
          >
            <div class="nui-ws-icon">
              <AppBrandIcon size={22} borderRadius={6} />
            </div>
            <div class="nui-ws-title">
              <span class="nui-ws-name">
                {meta?.name || currentWsObj?.name || '個人空間'}
              </span>
              <span
                class="nui-ws-chevron"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowWsMenu(!showWsMenu);
                  loadWorkspaces();
                }}
                title="切換空間"
              >
                ⌵
              </span>
            </div>
          </div>
        </div>

        {/* Nraft 官方風格的高質感毛玻璃空間切換選單 */}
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
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <circle cx="12" cy="12" r="3" />
                    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
                  </svg>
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
                    class={`ws-dropdown-item ${ws.id === currentWorkspaceId ? 'active' : ''}`}
                    onClick={() => {
                      if (onSwitchWorkspace && ws.id !== currentWorkspaceId) {
                        onSwitchWorkspace(ws.id);
                      }
                      setShowWsMenu(false);
                    }}
                  >
                    <span class="ws-item-icon">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                      </svg>
                    </span>
                    <span class="ws-item-name">{ws.name}</span>
                    {ws.id === currentWorkspaceId && <span class="ws-check">✓</span>}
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
                    class={`ws-dropdown-item ${ws.id === currentWorkspaceId ? 'active' : ''}`}
                    onClick={() => {
                      if (onSwitchWorkspace && ws.id !== currentWorkspaceId) {
                        onSwitchWorkspace(ws.id);
                      }
                      setShowWsMenu(false);
                    }}
                  >
                    <span class="ws-item-icon">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                        <circle cx="9" cy="7" r="4" />
                        <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                        <path d="M16 3.13a4 4 0 0 1 0 7.75" />
                      </svg>
                    </span>
                    <div class="ws-item-info">
                      <span class="ws-item-name">{ws.name}</span>
                      <span class="ws-item-members-hint">{ws.memberCount || 1} 位成員</span>
                    </div>
                    {ws.id === currentWorkspaceId && <span class="ws-check">✓</span>}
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
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <line x1="12" y1="5" x2="12" y2="19" />
                    <line x1="5" y1="12" x2="19" y2="12" />
                  </svg>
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
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" />
                      <polyline points="22,6 12,13 2,6" />
                    </svg>
                  </span>
                  <span>空間成員與 Email 邀請...</span>
                </button>
              ) : (
                <div
                  class="ws-action-btn"
                  style={{ opacity: 0.7, cursor: 'default', fontSize: '11px', padding: '6px 10px', color: '#6b7280' }}
                  title="個人空間不能邀請別人加入空間，只能在單篇文檔內使用「分享」共享檢視與編輯。如需整個工作區共享，請建立團隊工作區。"
                >
                  <span class="btn-icon">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                    </svg>
                  </span>
                  <span>個人空間不可邀請空間成員 (僅限單篇文件分享)</span>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 快捷「➕ 新增文件」膠囊按鈕 (100% 對齊原廠截圖) */}
      <button
        class="nraft-sidebar__new-doc-row"
        onClick={() => onNewDoc()}
        title="建立新文件"
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <line x1="12" y1="5" x2="12" y2="19" />
          <line x1="5" y1="12" x2="19" y2="12" />
        </svg>
        <span>新增文件</span>
      </button>

      {/* 核心導航清單：完全對齊 Nraft 官方極簡單色線條風格 */}
      <nav class="nraft-sidebar__nav-group">
        {/* 1. 所有文件 */}
        <div
          class={`nraft-sidebar__nav-item ${activeView.value === 'explorer' && activeFolderId.value === 'all' ? 'nraft-sidebar__nav-item--active' : ''}`}
          onClick={() => {
            activeTag.value = null;
            activeFolderId.value = 'all';
            activeView.value = 'explorer';
            activeTabId.value = 'tab-all';
            if (typeof window !== 'undefined') {
              window.location.hash = '';
              localStorage.setItem('nraft_last_view', 'explorer');
              localStorage.setItem('nraft_active_folder_id', 'all');
              localStorage.removeItem('nraft_active_doc_id');
            }
            closeSidebarIfMobile();
          }}
          title="所有文件"
        >
          <span class="nav-icon">
            <svg class="nui-nav-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="16" y1="13" x2="8" y2="13" />
              <line x1="16" y1="17" x2="8" y2="17" />
              <polyline points="10 9 9 9 8 9" />
            </svg>
          </span>
          <span class="nav-label">所有文件</span>
        </div>

        {/* 2. 任務 */}
        <div
          class={`nraft-sidebar__nav-item ${activeView.value === 'tasks' ? 'nraft-sidebar__nav-item--active' : ''}`}
          onClick={() => {
            activeView.value = 'tasks';
            closeSidebarIfMobile();
          }}
          title="任務"
        >
          <span class="nav-icon">
            <svg class="nui-nav-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <polyline points="9 12 11 14 15 10" />
            </svg>
          </span>
          <span class="nav-label">任務</span>
        </div>

        {/* 3. 日曆 */}
        <div
          class={`nraft-sidebar__nav-item ${activeView.value === 'calendar' ? 'nraft-sidebar__nav-item--active' : ''}`}
          onClick={() => {
            activeView.value = 'calendar';
            closeSidebarIfMobile();
          }}
          title="日曆"
        >
          <span class="nav-icon">
            <svg class="nui-nav-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
              <line x1="16" y1="2" x2="16" y2="6" />
              <line x1="8" y1="2" x2="8" y2="6" />
              <line x1="3" y1="10" x2="21" y2="10" />
            </svg>
          </span>
          <span class="nav-label">日曆</span>
        </div>

        {/* 4. 與我共享 (放置於日曆正下方，點擊展示所有被他人分享可編輯/閱讀的文件) */}
        <div
          class={`nraft-sidebar__nav-item ${activeView.value === 'shared' ? 'nraft-sidebar__nav-item--active active' : ''}`}
          onClick={handleOpenSharedWithMe}
          title="與我共享 (查看被他人分享可編輯/閱讀的文件)"
        >
          <span class="nav-icon">
            <svg class="nui-nav-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
              <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
              <path d="M16 3.13a4 4 0 0 1 0 7.75" />
            </svg>
          </span>
          <span class="nav-label">與我共享</span>
        </div>

        {/* 5. 垃圾桶 (Trash) */}
        <div
          class={`nraft-sidebar__nav-item ${activeView.value === 'explorer' && activeFolderId.value === 'trash' ? 'nraft-sidebar__nav-item--active' : ''}`}
          onClick={() => {
            activeTag.value = null;
            activeFolderId.value = 'trash';
            activeView.value = 'explorer';
            if (onSelectFolder) onSelectFolder('trash');
            closeSidebarIfMobile();
          }}
          title="垃圾桶 (保留 30 天內已軟刪除的文件)"
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
            <span class="nav-icon">
              <svg class="nui-nav-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
              </svg>
            </span>
            <span class="nav-label">垃圾桶</span>
          </div>
          {trashDocsCount > 0 && (
            <span
              class="trash-count-badge"
              style={{
                fontSize: '11px',
                color: '#71717a',
                background: 'rgba(113, 113, 122, 0.12)',
                borderRadius: '10px',
                padding: '1px 6px',
                fontWeight: 500,
              }}
            >
              {trashDocsCount}
            </span>
          )}
        </div>
      </nav>

      {/* 中間滾動區域：收藏 + 資料夾 + 標籤 (100% 吻合截圖) */}
      <div class="nraft-sidebar__scroll-area">
        {/* 收藏清單 (Starred Docs) */}
        <div class="nraft-sidebar__section">
          <div class="nraft-sidebar__section-header">
            <span class="section-title">收藏</span>
          </div>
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
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, flex: 1 }}>
                <span class="doc-icon">
                  <svg class="nui-nav-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                  </svg>
                </span>
                <span class="doc-title" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{doc.title || '無標題文件'}</span>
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
                <svg width="12" height="12" viewBox="0 0 24 24" fill="#f59e0b" stroke="#f59e0b" stroke-width="1.8">
                  <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                </svg>
              </button>
            </div>
          ))}
        </div>

        {/* 資料夾區塊 (對齊截圖：標題 + 提示 + 未分類 / How to use Nraft) */}
        <div class="nraft-sidebar__section">
          <div class="nraft-sidebar__section-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span class="section-title">資料夾</span>
            <button
              type="button"
              class="nraft-sidebar__section-action-btn"
              onClick={() => setShowNewFolderInput(!showNewFolderInput)}
              style={{
                background: 'none',
                border: 'none',
                fontSize: '11.5px',
                fontWeight: 600,
                cursor: 'pointer',
                padding: '2px 4px',
              }}
              title="新增資料夾"
            >
              + 新增資料夾
            </button>
          </div>
          <div class="section-hint">依資料夾整理您的文件以便快速存取</div>

          {showNewFolderInput && (
            <form
              onSubmit={handleCreateFolderSubmit}
              class="nraft-sidebar-new-folder-form"
              style={{ marginBottom: '8px', display: 'flex', gap: '4px' }}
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
                style={{
                  flex: 1,
                  padding: '5px 8px',
                  fontSize: '12px',
                  border: '1px solid #d4d4d8',
                  borderRadius: '6px',
                }}
              />
              <button
                type="button"
                class="nraft-sidebar-new-folder-btn"
                onClick={handleCreateFolderSubmit}
                style={{
                  padding: '5px 10px',
                  fontSize: '12px',
                  fontWeight: 500,
                  background: '#18181b',
                  color: '#fff',
                  border: 'none',
                  borderRadius: '6px',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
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
                    if (onSelectFolder) onSelectFolder('folder-root');
                    closeSidebarIfMobile();
                  }}
                  onContextMenu={(e) => handleFolderContextMenu(e, { id: 'folder-root', name: '未分類' }, true)}
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, flex: 1 }}>
                    <span
                      class={`folder-expand-chevron ${isRootExpanded ? 'expanded' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleFolder('folder-root');
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: '14px',
                        height: '14px',
                        fontSize: '10px',
                        opacity: 0.65,
                        cursor: 'pointer',
                        transform: isRootExpanded ? 'rotate(90deg)' : 'rotate(0deg)',
                        transition: 'transform 0.15s ease',
                      }}
                      title={isRootExpanded ? '收合資料夾' : '展開資料夾'}
                    >
                      ▸
                    </span>
                    <span class="folder-icon" style={{ display: 'inline-flex', alignItems: 'center' }}>
                      <FolderIcon size={16} />
                    </span>
                    <span class="folder-name" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>未分類</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
                    <button
                      type="button"
                      class="nraft-sidebar__folder-more-btn"
                      data-testid="folder-more-btn-folder-root"
                      title="更多操作"
                      aria-label="未分類資料夾更多操作"
                      onClick={(e) => handleFolderContextMenu(e as any, { id: 'folder-root', name: '未分類' }, true)}
                    >
                      ···
                    </button>
                    <span
                      class="folder-doc-count"
                      style={{
                        fontSize: '11px',
                        color: '#71717a',
                        background: 'rgba(113, 113, 122, 0.1)',
                        borderRadius: '10px',
                        padding: '1px 6px',
                        flexShrink: 0,
                      }}
                    >
                      {rootCount}
                    </span>
                  </div>
                </div>
                {isRootExpanded && rootDocs.length > 0 && (
                  <div class="nraft-sidebar__folder-children" style={{ paddingLeft: '20px' }}>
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
                          <svg class="nui-nav-svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                            <polyline points="14 2 14 8 20 8" />
                          </svg>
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
            const cleanFolders = folders
              .filter((f) => f.id !== 'folder-root' && f.name !== '根目錄' && (!f.deletedAt || f.deletedAt === 0))
              .sort((a, b) => (a.order || 0) - (b.order || 0));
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
                  style={depth > 0 ? { paddingLeft: `${depth * 14}px` } : undefined}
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
                    style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, flex: 1 }}>
                      <span
                        class={`folder-expand-chevron ${isExpanded ? 'expanded' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleFolder(f.id);
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: '14px',
                          height: '14px',
                          fontSize: '10px',
                          opacity: 0.65,
                          cursor: 'pointer',
                          transform: isExpanded ? 'rotate(90deg)' : 'rotate(0deg)',
                          transition: 'transform 0.15s ease',
                        }}
                        title={isExpanded ? '收合資料夾' : '展開資料夾'}
                      >
                        ▸
                      </span>
                      <span class="folder-icon" style={{ display: 'inline-flex', alignItems: 'center', color: f.color || undefined }}>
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
                          style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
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
                      <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
                        <button
                          type="button"
                          class="nraft-sidebar__folder-more-btn"
                          data-testid={`folder-more-btn-${f.id}`}
                          title="更多操作"
                          aria-label={`${f.name} 更多操作`}
                          onClick={(e) => handleFolderContextMenu(e as any, f)}
                        >
                          ···
                        </button>
                        <span
                          class="folder-doc-count"
                          style={{
                            fontSize: '11px',
                            color: '#71717a',
                            background: 'rgba(113, 113, 122, 0.1)',
                            borderRadius: '10px',
                            padding: '1px 6px',
                            flexShrink: 0,
                          }}
                        >
                          {fCount}
                        </span>
                      </div>
                    )}
                  </div>
                  {isExpanded && (isCreatingSubfolder || childFolders.length > 0 || folderDocs.length > 0) && (
                    <div class="nraft-sidebar__folder-children" style={{ paddingLeft: '20px' }}>
                      {isCreatingSubfolder && (
                        <form
                          class="nraft-sidebar-new-folder-form nraft-sidebar-new-subfolder-form"
                          onSubmit={(e) => handleCreateSubfolderSubmit(e, f.id)}
                          onClick={(e) => e.stopPropagation()}
                          style={{ margin: '4px 0 6px', display: 'flex', gap: '4px' }}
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
                            style={{
                              flex: 1,
                              minWidth: 0,
                              padding: '4px 7px',
                              fontSize: '12px',
                              border: '1px solid #d4d4d8',
                              borderRadius: '6px',
                            }}
                          />
                          <button
                            type="submit"
                            class="nraft-sidebar-new-folder-btn"
                            style={{
                              padding: '4px 8px',
                              fontSize: '11.5px',
                              fontWeight: 500,
                              background: '#18181b',
                              color: '#fff',
                              border: 'none',
                              borderRadius: '6px',
                              cursor: 'pointer',
                              flexShrink: 0,
                            }}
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
                            <svg class="nui-nav-svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                              <polyline points="14 2 14 8 20 8" />
                            </svg>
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

        {/* 標籤區塊 (100% 像素級對標 media_1793708283585_9d51ae15.png：提示文字、浮動搜尋標籤選單與 TabBar 分頁連動) */}
        <div class="nraft-sidebar__section" style={{ position: 'relative' }}>
          <div
            class="nraft-sidebar__section-header"
            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}
            onClick={() => setShowTagSearchPopover(!showTagSearchPopover)}
          >
            <span class="section-title">標籤</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setShowTagSearchPopover(!showTagSearchPopover);
              }}
              style={{
                background: 'none',
                border: 'none',
                color: '#52525b',
                fontSize: '11.5px',
                fontWeight: 600,
                cursor: 'pointer',
                padding: '2px 4px',
              }}
              title="搜尋或新增標籤"
            >
              +
            </button>
          </div>
          <div class="section-hint" onClick={() => setShowTagSearchPopover(!showTagSearchPopover)} style={{ cursor: 'pointer' }}>
            訂選你的重要標籤以便快速存取
          </div>

          {/* 對標 media_1793708283585_9d51ae15.png 的懸浮標籤搜尋/選擇面板 */}
          {showTagSearchPopover && (
            <div class="nui-tag-search-popover" onClick={(e) => e.stopPropagation()}>
              <div class="popover-drag-handle-bar" />
              <div class="popover-search-row">
                <span class="search-icon">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <circle cx="11" cy="11" r="8" />
                    <line x1="21" y1="21" x2="16.65" y2="16.65" />
                  </svg>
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

              {/* 標籤清單 (以 ☐ 勾選框樣式呈現，對齊 media_1793708283585_9d51ae15.png) */}
              <div class="popover-tags-list">
                {(() => {
                  const tagSet = new Set<string>(customWorkspaceTags.value);
                  activeDocsList.forEach((d) => {
                    (d.tags || []).forEach((t) => {
                      if (t) tagSet.add(t);
                    });
                  });
                  let allTags = Array.from(tagSet);
                  if (tagFilterQuery.trim()) {
                    const q = tagFilterQuery.trim().toLowerCase().replace(/^#+/, '');
                    allTags = allTags.filter((t) => t.toLowerCase().includes(q));
                  }

                  const queryTrimmed = tagFilterQuery.trim().replace(/^#+/, '');
                  const exactMatch = allTags.some((t) => t.toLowerCase() === queryTrimmed.toLowerCase());

                  return (
                    <>
                      {allTags.map((tag) => {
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

                      {allTags.length === 0 && !queryTrimmed && (
                        <div class="popover-empty-hint">尚無標籤，在上方輸入並按 Enter 建立</div>
                      )}
                    </>
                  );
                })()}
              </div>
            </div>
          )}

          {/* 既有標籤常駐列表 */}
          {(() => {
            const tagSet = new Set<string>(customWorkspaceTags.value);
            activeDocsList.forEach((d) => {
              (d.tags || []).forEach((t) => {
                if (t) tagSet.add(t);
              });
            });
            const allTags = Array.from(tagSet);
            return allTags.map((tag) => {
              const isTagActive =
                activeView.value === 'explorer' &&
                (activeFolderId.value === `tag:${tag}` || activeTag.value === tag);
              const count = activeDocsList.filter((d) => (d.tags || []).includes(tag)).length;
              return (
                <div
                  key={tag}
                  class={`nraft-sidebar__folder-row nraft-sidebar__tag-row ${isTagActive ? 'active' : ''}`}
                  onClick={() => handleSelectTag(tag)}
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                  title={`檢視所有套用 #${tag} 標籤的文件`}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                    <span class="tag-hash-icon" style={{ color: '#059669', fontWeight: 700, fontSize: '13px' }}>#</span>
                    <span class="folder-name" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {tag}
                    </span>
                  </div>
                  {count > 0 && (
                    <span
                      style={{
                        fontSize: '11px',
                        color: '#71717a',
                        background: 'rgba(0,0,0,0.05)',
                        borderRadius: '10px',
                        padding: '1px 6px',
                      }}
                    >
                      {count}
                    </span>
                  )}
                </div>
              );
            });
          })()}
        </div>

        {/* 知識視覺化入口 (知識圖譜 / 心智圖，使用獨立 class 以維護主導航列規範) */}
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
              <svg class="nui-nav-svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="6" cy="6" r="3" />
                <circle cx="18" cy="6" r="3" />
                <circle cx="12" cy="18" r="3" />
                <line x1="8.5" y1="7.5" x2="15.5" y2="6.5" />
                <line x1="7.2" y1="8.7" x2="10.8" y2="15.3" />
                <line x1="16.8" y1="8.7" x2="13.2" y2="15.3" />
              </svg>
              <span>知識圖譜</span>
            </button>
            <button
              type="button"
              class={`nraft-sidebar__viz-btn ${activeView.value === 'mindmap' ? 'active' : ''}`}
              data-testid="sidebar-viz-mindmap"
              onClick={() => handleOpenVisualizationView('mindmap')}
              title="開啟工作區層級心智圖"
            >
              <svg class="nui-nav-svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2" y="9" width="6" height="6" rx="1.5" />
                <rect x="16" y="3" width="6" height="5" rx="1.2" />
                <rect x="16" y="10" width="6" height="4" rx="1.2" />
                <rect x="16" y="16" width="6" height="5" rx="1.2" />
                <path d="M8 12h4m0-6.5v13m0-13h4m-4 6.5h4m-4 6.5h4" />
              </svg>
              <span>心智圖</span>
            </button>
          </div>
        </div>
      </div>

      {/* 側邊欄最底端：三個小工具圖示與登出按鈕 */}
      <div class="nraft-sidebar__nui-bottom-bar">
        <div class="nui-bottom-icons">
          <span
            class="tool-icon"
            title="電腦桌面版 (PWA 獨立視窗安裝)"
            data-testid="sidebar-desktop-app-btn"
            onClick={handleOpenDesktopApp}
            style={{ cursor: 'pointer' }}
          >
            <svg class="nui-nav-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
              <line x1="8" y1="21" x2="16" y2="21" />
              <line x1="12" y1="17" x2="12" y2="21" />
            </svg>
          </span>
          <span
            class="tool-icon"
            title={isBackingUp ? '正在產生工作區備份...' : '下載工作區完整 JSON 備份'}
            data-testid="sidebar-download-backup-btn"
            onClick={handleDownloadBackup}
            style={{ cursor: isBackingUp ? 'wait' : 'pointer', opacity: isBackingUp ? 0.55 : 1 }}
          >
            <svg class="nui-nav-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
          </span>
          <span
            class="tool-icon"
            title="團隊協作與邀請成員"
            onClick={() => {
              setShowMembersModal(true);
              showWorkspaceMembersModal.value = true;
            }}
            style={{ cursor: 'pointer' }}
          >
            <svg class="nui-nav-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
            </svg>
          </span>
        </div>
        <button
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
          class="nui-modal-overlay nui-modal-overlay--topmost"
          onClick={() => setShowDesktopAppModal(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 12000,
          }}
        >
          <div
            class="nraft-desktop-app-modal"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 'min(420px, 92vw)',
              borderRadius: '14px',
              padding: '20px 22px',
              background: 'var(--bg-elevated, #ffffff)',
              border: '1px solid var(--border-subtle, rgba(0,0,0,0.08))',
              boxShadow: '0 24px 64px rgba(0,0,0,0.24)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px' }}>
              <h3 style={{ margin: 0, fontSize: '15px', fontWeight: 700 }}>安裝 Nraft.do 電腦桌面版</h3>
              <button
                type="button"
                onClick={() => setShowDesktopAppModal(false)}
                style={{ border: 'none', background: 'transparent', cursor: 'pointer', fontSize: '15px', color: '#71717a' }}
                aria-label="關閉"
              >
                ✕
              </button>
            </div>
            <p style={{ fontSize: '13px', lineHeight: 1.6, color: '#64748b', margin: '0 0 12px' }}>
              將 Nraft.do 安裝為獨立桌面視窗應用程式，獲得無網址列專注寫作與離線快取體驗：
            </p>
            <ul style={{ margin: '0 0 16px', paddingLeft: '18px', fontSize: '12.5px', lineHeight: 1.7, color: 'inherit' }}>
              <li><strong>Chrome / Edge (macOS・Windows)：</strong>點擊網址列右側「安裝」圖示，或選單「儲存並分享 → 安裝 Nraft.do」。</li>
              <li><strong>Safari (macOS)：</strong>選單「檔案 → 加入 Dock」。</li>
            </ul>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button
                type="button"
                onClick={() => {
                  const url = window.location.origin;
                  navigator.clipboard?.writeText(url).then(() => {
                    toastMessage.value = { text: '已複製 Nraft.do 桌面安裝網址', url };
                  }).catch(() => {});
                }}
                style={{
                  padding: '7px 12px',
                  borderRadius: '8px',
                  border: '1px solid rgba(113,113,122,0.28)',
                  background: 'transparent',
                  cursor: 'pointer',
                  fontSize: '12.5px',
                }}
              >
                複製網址
              </button>
              <button
                type="button"
                onClick={() => setShowDesktopAppModal(false)}
                style={{
                  padding: '7px 14px',
                  borderRadius: '8px',
                  border: 'none',
                  background: 'var(--accent-color, #2080f0)',
                  color: '#ffffff',
                  cursor: 'pointer',
                  fontSize: '12.5px',
                  fontWeight: 600,
                }}
              >
                完成
              </button>
            </div>
          </div>
        </div>
      )}
      </aside>
    </Fragment>
  );
}
