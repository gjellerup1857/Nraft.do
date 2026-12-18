import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import { DocSummary, Folder, Document } from '../../types';
import {
  activeView,
  activeFolderId,
  activeTag,
  contextMenuState,
  searchQuery,
  sidebarCollapsed,
  showCreateWorkspaceModal,
  showWorkspaceMembersModal,
  showWorkspaceSettingsModal,
  toastMessage,
  isMobile,
  mobileExplorerView,
  starredDocsMap,
  toggleStarredDoc,
  syncStarredDocsFromStorage,
  openTabs,
  activeTabId,
} from '../../state/ui';
import {
  workspaceMeta,
  currentDoc,
  sharedDocsCache,
  knownSubDocIds,
  registerKnownSubDocIdsFromDocs,
  removeSharedDocs,
  applyLocalDocMove,
  normalizeFolderId,
} from '../../state/docs';
import { currentWorkspaceId, token } from '../../state/auth';
import { ApiService } from '../../services/api';
import { LocalDocStore } from '../../services/idb';
import { summarizeBlockForText } from '../../utils/cardDocHelper';
import {
  collectDescendantIdsInMeta,
  getActiveTopLevelDocs,
  isVisibleTrashDoc,
} from '../../utils/docFilter';
import { DocThumbnailPreview } from './DocThumbnailPreview';
import { MobileHomeView } from '../Mobile/MobileHomeView';
import { FolderIcon } from '../Common/FolderIcon';

interface FileExplorerProps {
  folders: Folder[];
  docMeta: Record<string, DocSummary>;
  activeFolderIdVal: string;
  onSelectDoc: (id: string) => void;
  onNewDoc: (folderId?: string) => void;
  onSelectFolder: (folderId: string) => void;
  onOpenPluginApp?: (pluginId: string, pluginName?: string) => void;
}

/**
 * 嚴格檢查快取文件是否歸屬當前工作區，防止跨工作區 IDB／記憶體污染（相容無 workspaceId 舊資料）
 */
function isSameWorkspaceDoc(doc: Document | null | undefined, activeWsId: string): doc is Document {
  if (!doc) return false;
  if (!activeWsId || !doc.workspaceId) return true;
  return doc.workspaceId === activeWsId;
}

/**
 * 於 docPreviews、currentDoc 與 sharedDocsCache 三來源中挑選同工作區、具 blocks 且 updatedAt 最新之完整文件
 * （同時間戳時優先序：currentDoc > sharedDocsCache > docPreviews）
 */
function resolveLatestFullDoc(
  docId: string,
  activeWsId: string,
  docPreviews: Record<string, Document>,
  activeDoc: Document | null | undefined,
  sharedCache: Record<string, Document>
): Document | undefined {
  const candidates = [
    activeDoc?.id === docId ? activeDoc : undefined,
    sharedCache[docId],
    docPreviews[docId],
  ];
  let best: Document | undefined;
  let bestUpdatedAt = -Infinity;
  for (const cand of candidates) {
    if (!isSameWorkspaceDoc(cand, activeWsId) || !Array.isArray(cand.blocks)) continue;
    const ts = typeof cand.updatedAt === 'number' && Number.isFinite(cand.updatedAt) ? cand.updatedAt : 0;
    if (!best || ts > bestUpdatedAt) {
      best = cand;
      bestUpdatedAt = ts;
    }
  }
  return best;
}

export function FileExplorer({
  folders,
  docMeta,
  activeFolderIdVal,
  onSelectDoc,
  onNewDoc,
  onSelectFolder,
  onOpenPluginApp,
}: FileExplorerProps) {
  const [docPreviews, setDocPreviews] = useState<Record<string, Document>>({});
  const [subDocIdSet, setSubDocIdSet] = useState<Set<string>>(new Set());
  const [viewMode, setViewMode] = useState<'grid' | 'kanban' | 'list'>('grid');
  const [sortBy, setSortBy] = useState<'recent' | 'title'>('recent');
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showCardPreview, setShowCardPreview] = useState(true);
  const [showFolderBadge, setShowFolderBadge] = useState(true);
  const [onlyStarred, setOnlyStarred] = useState(false);
  const [selectedDocIds, setSelectedDocIds] = useState<Set<string>>(new Set());
  const [isBatchOperating, setIsBatchOperating] = useState(false);
  const [dragDocId, setDragDocId] = useState<string | null>(null);
  const [dragOverColId, setDragOverColId] = useState<string | null>(null);
  const [sharedWithMeCount, setSharedWithMeCount] = useState<number>(0);
  const dragDocIdRef = useRef<string | null>(null);

  useEffect(() => {
    syncStarredDocsFromStorage();
  }, []);

  // 切換資料夾或工作區時清空多選集合，避免跨視圖殘留無效選取
  useEffect(() => {
    setSelectedDocIds(new Set());
    if (activeFolderIdVal === 'trash') {
      setOnlyStarred(false);
    }
  }, [activeFolderIdVal, currentWorkspaceId.value]);

  // 手機首頁顯示真實「與我共享」數量，取代硬編碼 0
  useEffect(() => {
    if (!isMobile.value || mobileExplorerView.value !== 'home') return;
    if (!token.value || typeof ApiService?.getSharedWithMeDocs !== 'function') {
      setSharedWithMeCount(0);
      return;
    }
    let active = true;
    ApiService.getSharedWithMeDocs()
      .then((list) => {
        if (active) {
          setSharedWithMeCount(Array.isArray(list) ? list.length : 0);
        }
      })
      .catch(() => {
        if (active) setSharedWithMeCount(0);
      });
    return () => {
      active = false;
    };
  }, [isMobile.value, mobileExplorerView.value, token.value, currentWorkspaceId.value]);

  const currentStarredMap = starredDocsMap.value;

  const handleKanbanDropDoc = async (docId: string, targetFolderId: string) => {
    const wsId = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || 'ws-default';
    const existingMeta = workspaceMeta.value?.docMeta?.[docId];
    const currentNormalizedFolder = normalizeFolderId(existingMeta?.folderId);
    const targetNormalized = normalizeFolderId(targetFolderId);
    if (currentNormalizedFolder === targetNormalized) return;

    try {
      const res = await ApiService.moveDoc(wsId, docId, wsId, targetNormalized);
      await applyLocalDocMove({
        docId,
        sourceWorkspaceId: wsId,
        targetWorkspaceId: wsId,
        targetFolderId: targetNormalized,
        movedDoc: res?.document || null,
        movedSubDocIds: res?.movedSubDocIds,
      });
      const targetName = targetNormalized
        ? folders.find((f) => f.id === targetNormalized)?.name || '資料夾'
        : '未分類';
      const title = res?.document?.title || existingMeta?.title || '無標題文件';
      toastMessage.value = { text: `已將「${title}」移至「${targetName}」` };
    } catch (err: any) {
      console.error('看板拖放移動失敗:', err);
      toastMessage.value = { text: `移動失敗：${err?.message || '請檢查網路與權限設定'}` };
    }
  };

  const isTrashView = activeFolderIdVal === 'trash';

  // 當進入垃圾桶視圖時，主動向後端拉取最新軟刪除清單並同步至 workspaceMeta
  useEffect(() => {
    if (!isTrashView || typeof ApiService.getTrash !== 'function') return;
    let cancelled = false;
    const targetWsId = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || 'ws-default';
    ApiService.getTrash(targetWsId)
      .then((trashData) => {
        const activeWsId = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || 'ws-default';
        if (cancelled || activeWsId !== targetWsId || !trashData || !Array.isArray(trashData.docs)) return;
        if (workspaceMeta.value) {
          const nextDocMeta = { ...(workspaceMeta.value.docMeta || {}) };
          let changed = false;
          for (const td of trashData.docs) {
            if (td && td.id) {
              const deletedTs = td.deletedAt && td.deletedAt > 0 ? td.deletedAt : Math.floor(Date.now() / 1000);
              if (!nextDocMeta[td.id] || nextDocMeta[td.id].deletedAt !== deletedTs) {
                nextDocMeta[td.id] = { ...nextDocMeta[td.id], ...td, deletedAt: deletedTs };
                changed = true;
              }
            }
          }
          if (changed) {
            workspaceMeta.value = {
              ...workspaceMeta.value,
              docMeta: nextDocMeta,
            };
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isTrashView, currentWorkspaceId.value]);

  // 垃圾桶操作：還原單篇文件（若原所屬資料夾已被刪除，自動歸位至未分類 ""）
  const handleRestoreDoc = async (doc: DocSummary, e?: MouseEvent) => {
    if (e) e.stopPropagation();
    const wsId = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || 'ws-default';
    const activeFoldersList = workspaceMeta.value?.folders || folders || [];
    const folderStillExists =
      !doc.folderId ||
      doc.folderId === 'folder-root' ||
      activeFoldersList.some((f) => f.id === doc.folderId && (!f.deletedAt || f.deletedAt === 0));
    const safeFolderId = folderStillExists ? (doc.folderId === 'folder-root' ? '' : doc.folderId || '') : '';

    if (workspaceMeta.value && workspaceMeta.value.docMeta?.[doc.id]) {
      const nextDocMeta = {
        ...workspaceMeta.value.docMeta,
        [doc.id]: {
          ...workspaceMeta.value.docMeta[doc.id],
          deletedAt: 0,
          folderId: safeFolderId,
        },
      };
      // 同步還原本地已標記之直屬子頁摘要（僅當該文件有快取 blocks 仍引用它時）
      const cachedParent = docPreviews[doc.id] || sharedDocsCache.value[doc.id];
      if (cachedParent) {
        const subIds = collectDescendantIdsInMeta(doc.id, undefined, { ...docPreviews, ...sharedDocsCache.value });
        for (const subId of subIds) {
          if (nextDocMeta[subId] && nextDocMeta[subId].deletedAt && nextDocMeta[subId].deletedAt! > 0) {
            nextDocMeta[subId] = { ...nextDocMeta[subId], deletedAt: 0, folderId: safeFolderId };
          }
        }
      }
      workspaceMeta.value = {
        ...workspaceMeta.value,
        docMeta: nextDocMeta,
      };
    }
    try {
      const restored = await ApiService.restoreDoc(wsId, doc.id);
      if (restored && workspaceMeta.value && workspaceMeta.value.docMeta?.[doc.id]) {
        const finalFolderId = restored.folderId !== undefined ? restored.folderId : safeFolderId;
        const nextDocMeta = {
          ...workspaceMeta.value.docMeta,
          [doc.id]: {
            ...workspaceMeta.value.docMeta[doc.id],
            deletedAt: 0,
            folderId: finalFolderId,
          },
        };
        const mergedCache = { ...docPreviews, ...sharedDocsCache.value, [restored.id]: restored };
        const subIds = collectDescendantIdsInMeta(doc.id, undefined, mergedCache);
        for (const subId of subIds) {
          if (nextDocMeta[subId] && nextDocMeta[subId].deletedAt && nextDocMeta[subId].deletedAt! > 0) {
            nextDocMeta[subId] = { ...nextDocMeta[subId], deletedAt: 0, folderId: finalFolderId };
          }
        }
        workspaceMeta.value = {
          ...workspaceMeta.value,
          docMeta: nextDocMeta,
        };
      }
    } catch {
      // 本地狀態已優先更新
    }
    toastMessage.value = { text: `已從垃圾桶還原「${doc.title || '無標題文件'}」` };
  };

  // 垃圾桶操作：永久刪除單篇文件（含子孫 SubDocs 與 IndexedDB 快取清除）
  const handlePurgeDoc = async (doc: DocSummary, e?: MouseEvent) => {
    if (e) e.stopPropagation();
    const wsId = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || 'ws-default';
    const currentMetaMap = workspaceMeta.value?.docMeta || docMeta || {};
    const mergedCache = { ...docPreviews, ...sharedDocsCache.value };
    const descendantIds = collectDescendantIdsInMeta(doc.id, currentMetaMap, mergedCache);
    const allPurgeIds = [doc.id, ...descendantIds];

    if (workspaceMeta.value && workspaceMeta.value.docMeta) {
      const nextDocMeta = { ...workspaceMeta.value.docMeta };
      for (const id of allPurgeIds) {
        delete nextDocMeta[id];
      }
      workspaceMeta.value = {
        ...workspaceMeta.value,
        docMeta: nextDocMeta,
      };
    }
    removeSharedDocs(allPurgeIds);
    for (const id of allPurgeIds) {
      LocalDocStore.deleteDoc(id).catch(() => {});
    }
    try {
      await ApiService.purgeTrashDoc(wsId, doc.id);
    } catch {
      // 本地狀態已優先更新
    }
    toastMessage.value = { text: `已永久刪除「${doc.title || '無標題文件'}」` };
  };

  // 垃圾桶操作：清空垃圾桶（級聯清除所有軟刪除文件、隱藏子頁與本地 IndexedDB 快取）
  const handleEmptyTrash = async () => {
    const wsId = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || 'ws-default';
    const currentMetaMap = workspaceMeta.value?.docMeta || docMeta || {};
    const allSoftDeleted = Object.values(currentMetaMap).filter((d) => d.deletedAt && d.deletedAt > 0);
    if (allSoftDeleted.length === 0) return;

    const mergedSubIds = new Set<string>(knownSubDocIds.value);
    for (const id of subDocIdSet) mergedSubIds.add(id);
    const visibleTrashDocs = allSoftDeleted.filter((d) => isVisibleTrashDoc(d, mergedSubIds));
    const displayCount = visibleTrashDocs.length > 0 ? visibleTrashDocs.length : allSoftDeleted.length;

    const mergedCache = { ...docPreviews, ...sharedDocsCache.value };
    const allPurgeIdSet = new Set<string>();
    for (const td of allSoftDeleted) {
      allPurgeIdSet.add(td.id);
      for (const subId of collectDescendantIdsInMeta(td.id, currentMetaMap, mergedCache)) {
        allPurgeIdSet.add(subId);
      }
    }
    const allPurgeIds = Array.from(allPurgeIdSet);

    if (workspaceMeta.value && workspaceMeta.value.docMeta) {
      const nextDocMeta = { ...workspaceMeta.value.docMeta };
      for (const id of allPurgeIds) {
        delete nextDocMeta[id];
      }
      workspaceMeta.value = {
        ...workspaceMeta.value,
        docMeta: nextDocMeta,
      };
    }

    // 同步清理記憶體快取與 IndexedDB，杜絕已刪除文件殘留於本地快取
    removeSharedDocs(allPurgeIds);
    await Promise.allSettled(allPurgeIds.map((id) => LocalDocStore.deleteDoc(id)));

    // 已登入時僅呼叫單一 ApiService.emptyTrash 批次清空，消除 N+1 重複請求與競爭
    if (token.value && typeof ApiService.emptyTrash === 'function') {
      await ApiService.emptyTrash(wsId).catch(() => {});
    } else if (typeof ApiService.purgeTrashDoc === 'function') {
      await Promise.allSettled(allSoftDeleted.map((td) => ApiService.purgeTrashDoc(wsId, td.id)));
    }
    toastMessage.value = { text: `已清空垃圾桶 (${displayCount} 份文件)` };
  };

  // 文件多選切換
  const toggleSelectDoc = (docId: string) => {
    setSelectedDocIds((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) {
        next.delete(docId);
      } else {
        next.add(docId);
      }
      return next;
    });
  };

  // 批次收藏／取消收藏（真實持久化至 starredDocsMap 與 localStorage）
  const handleBatchToggleStar = (targetDocs: DocSummary[]) => {
    if (targetDocs.length === 0) return;
    const allStarred = targetDocs.every((d) => !!currentStarredMap[d.id]);
    let changedCount = 0;
    for (const d of targetDocs) {
      const isCurrentlyStarred = !!currentStarredMap[d.id];
      if (allStarred && isCurrentlyStarred) {
        toggleStarredDoc(d.id);
        changedCount++;
      } else if (!allStarred && !isCurrentlyStarred) {
        toggleStarredDoc(d.id);
        changedCount++;
      }
    }
    toastMessage.value = {
      text: allStarred
        ? `已取消收藏 ${changedCount || targetDocs.length} 份文件`
        : `已收藏 ${changedCount || targetDocs.length} 份文件`,
    };
  };

  // 批次移至垃圾桶（走真實後端 deleteDoc / batchDeleteDocs，失敗完整回滾）
  const handleBatchMoveToTrash = async (targetDocs: DocSummary[]) => {
    if (targetDocs.length === 0 || isBatchOperating) return;
    setIsBatchOperating(true);
    const wsId = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || 'ws-default';
    const currentMetaSnapshot = workspaceMeta.value;
    const docMetaMap = currentMetaSnapshot?.docMeta || docMeta || {};
    const mergedCache = { ...docPreviews, ...sharedDocsCache.value };
    const prevOpenTabs = openTabs.value;
    const prevActiveTabId = activeTabId.value;
    const prevCurrentDoc = currentDoc.value;
    const prevSelected = new Set(selectedDocIds);
    const targetIds = targetDocs.map((d) => d.id);
    const allDeletedIdSet = new Set<string>();
    for (const id of targetIds) {
      allDeletedIdSet.add(id);
      for (const subId of collectDescendantIdsInMeta(id, docMetaMap, mergedCache)) {
        allDeletedIdSet.add(subId);
      }
    }
    const allDeletedIds = Array.from(allDeletedIdSet);
    const cachedToRestore: Document[] = allDeletedIds
      .map((id) => mergedCache[id])
      .filter((d): d is Document => Boolean(d));

    let optimisticApplied = false;
    try {
      optimisticApplied = true;
      setSelectedDocIds(new Set());
      if (currentMetaSnapshot) {
        const nowSec = Math.floor(Date.now() / 1000);
        const nextDocMeta = { ...(currentMetaSnapshot.docMeta || {}) };
        for (const id of allDeletedIds) {
          if (nextDocMeta[id]) {
            nextDocMeta[id] = {
              ...nextDocMeta[id],
              deletedAt: nowSec,
              isPublic: false,
            };
          }
        }
        workspaceMeta.value = {
          ...currentMetaSnapshot,
          docMeta: nextDocMeta,
        };
      }
      removeSharedDocs(allDeletedIds);
      if (currentDoc.value && allDeletedIdSet.has(currentDoc.value.id)) {
        currentDoc.value = null;
      }
      const nextTabs = openTabs.value.filter((tab) => !tab.docId || !allDeletedIdSet.has(tab.docId));
      if (nextTabs.length !== openTabs.value.length) {
        openTabs.value = nextTabs;
        if (!nextTabs.some((t) => t.id === activeTabId.value)) {
          const fallbackTab = nextTabs.find((t) => t.type === 'all') || nextTabs[0];
          if (fallbackTab) activeTabId.value = fallbackTab.id;
        }
      }

      if (token.value) {
        if (targetIds.length === 1 && typeof ApiService.deleteDoc === 'function') {
          await ApiService.deleteDoc(wsId, targetIds[0]);
        } else if (targetIds.length > 1 && typeof ApiService.batchDeleteDocs === 'function') {
          await ApiService.batchDeleteDocs(wsId, targetIds);
        } else if (typeof ApiService.deleteDoc === 'function') {
          await Promise.all(targetIds.map((id) => ApiService.deleteDoc(wsId, id)));
        }
      }

      await Promise.allSettled(allDeletedIds.map((id) => LocalDocStore.deleteDoc(id)));
      toastMessage.value = { text: `已將 ${targetDocs.length} 份文件移至垃圾桶` };
    } catch (err: any) {
      if (optimisticApplied) {
        if (currentMetaSnapshot) {
          workspaceMeta.value = currentMetaSnapshot;
        }
        openTabs.value = prevOpenTabs;
        activeTabId.value = prevActiveTabId;
        currentDoc.value = prevCurrentDoc;
        setSelectedDocIds(prevSelected);
        await Promise.allSettled(cachedToRestore.map((d) => LocalDocStore.putDoc(d)));
      }
      toastMessage.value = { text: `移至垃圾桶失敗：${err?.message || '請稍後再試'}` };
    } finally {
      setIsBatchOperating(false);
    }
  };

  // 垃圾桶批次還原
  const handleBatchRestoreDocs = async (targetDocs: DocSummary[]) => {
    if (targetDocs.length === 0 || isBatchOperating) return;
    setIsBatchOperating(true);
    try {
      for (const doc of targetDocs) {
        await handleRestoreDoc(doc);
      }
      setSelectedDocIds(new Set());
      toastMessage.value = { text: `已還原 ${targetDocs.length} 份文件` };
    } finally {
      setIsBatchOperating(false);
    }
  };

  // 垃圾桶批次永久刪除
  const handleBatchPurgeDocs = async (targetDocs: DocSummary[]) => {
    if (targetDocs.length === 0 || isBatchOperating) return;
    setIsBatchOperating(true);
    try {
      for (const doc of targetDocs) {
        await handlePurgeDoc(doc);
      }
      setSelectedDocIds(new Set());
      toastMessage.value = { text: `已永久刪除 ${targetDocs.length} 份文件` };
    } finally {
      setIsBatchOperating(false);
    }
  };

  // 異步載入快取內容以呈現高傳真微縮預覽，偵測 SubDoc IDs，並在有登入狀態時自動補齊未快取的可見文件及子卡片
  useEffect(() => {
    let isMounted = true;
    const loadPreviews = async () => {
      const previews: Record<string, Document> = {};
      const cachedMap = new Map<string, Document>();
      const detectedSubDocIds = new Set<string>();

      const collectSubIds = (doc?: Document | null) => {
        if (!doc?.blocks) return;
        for (const b of doc.blocks) {
          if ((b.type === 'card' || b.type === 'page' || b.type === 'todo') && b.meta?.subDocId) {
            detectedSubDocIds.add(b.meta.subDocId);
          }
        }
      };

      const activeWsId = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || '';

      try {
        const allCached = await LocalDocStore.getAllDocs();
        for (const doc of allCached) {
          if (!doc?.id) continue;
          // 嚴格過濾工作區，防止跨空間快取污染（相容無 workspaceId 之舊快取）
          if (!isSameWorkspaceDoc(doc, activeWsId)) continue;
          cachedMap.set(doc.id, doc);
          collectSubIds(doc);
        }
      } catch {
        // ignore
      }

      // 納入記憶體中目前剛編輯的文件，確保返回首頁立即反映最新內容
      const activeMemDoc = currentDoc.value;
      if (activeMemDoc?.id && isSameWorkspaceDoc(activeMemDoc, activeWsId)) {
        cachedMap.set(activeMemDoc.id, activeMemDoc);
        collectSubIds(activeMemDoc);
      }

      const metaValues = Object.values(docMeta || {});
      const sortedMetaValues = [...metaValues].sort(
        (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
      );
      for (const d of sortedMetaValues.slice(0, 50)) {
        try {
          const rawCached = cachedMap.get(d.id) || (await LocalDocStore.getDoc(d.id));
          const cached = isSameWorkspaceDoc(rawCached, activeWsId) ? rawCached : undefined;
          if (cached && isMounted) {
            previews[d.id] = cached;
            cachedMap.set(d.id, cached);
            collectSubIds(cached);
          }
        } catch {
          // ignore
        }
      }

      // 從本地快取補充前幾塊引用的卡片/子頁面文檔（確保迷你卡片能直接呈現真實子文檔標題與摘錄）
      const previewSubIds = new Set<string>();
      for (const previewDoc of Object.values(previews)) {
        for (const b of (previewDoc.blocks || []).slice(0, 8)) {
          if ((b.type === 'card' || b.type === 'page' || b.type === 'todo') && b.meta?.subDocId) {
            previewSubIds.add(b.meta.subDocId);
          }
        }
      }
      for (const subId of previewSubIds) {
        try {
          const rawSubCached = cachedMap.get(subId) || (await LocalDocStore.getDoc(subId));
          const subCached = isSameWorkspaceDoc(rawSubCached, activeWsId) ? rawSubCached : undefined;
          if (subCached && isMounted) {
            previews[subId] = subCached;
            cachedMap.set(subId, subCached);
          }
        } catch {
          // ignore
        }
      }

      if (!isMounted) return;
      registerKnownSubDocIdsFromDocs(cachedMap.values());
      setDocPreviews(previews);
      setSubDocIdSet(new Set(detectedSubDocIds));

      // 若已登入但部分可見文件或卡片子頁尚未快取（例如 3 天前建立或跨裝置首次登入），分批向後端補抓實內容
      if (!token.value || typeof ApiService?.getDoc !== 'function') return;

      const missingTopIds = metaValues
        .filter((d) => !(d.deletedAt && d.deletedAt > 0) && !d.isTask && !d.isSubDoc && !d.parentDocId && !detectedSubDocIds.has(d.id))
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
        .slice(0, 24)
        .filter((d) => !previews[d.id] || !Array.isArray(previews[d.id].blocks))
        .map((d) => d.id);

      const missingSubIds = Array.from(previewSubIds)
        .filter((subId) => !previews[subId] || !Array.isArray(previews[subId].blocks))
        .slice(0, 24);

      const fetchBatch = async (ids: string[]) => {
        const fetchedDocs: Document[] = [];
        const CHUNK_SIZE = 4;
        for (let i = 0; i < ids.length && isMounted; i += CHUNK_SIZE) {
          const slice = ids.slice(i, i + CHUNK_SIZE);
          const results = await Promise.all(
            slice.map(async (id) => {
              const targetMeta = docMeta[id];
              const wsId =
                targetMeta?.workspaceId ||
                currentWorkspaceId.value ||
                workspaceMeta.value?.workspaceId ||
                'default';
              if (!wsId) return null;
              try {
                const res = await ApiService.getDoc(wsId, id);
                return res?.document || null;
              } catch {
                return null;
              }
            })
          );
          for (const doc of results) {
            if (doc?.id) {
              fetchedDocs.push(doc);
              collectSubIds(doc);
              LocalDocStore.putDoc(doc).catch(() => {});
            }
          }
        }
        return fetchedDocs;
      };

      const round1Queue = [...new Set([...missingTopIds, ...missingSubIds])].slice(0, 24);
      if (round1Queue.length === 0) return;

      const fetchedRound1 = await fetchBatch(round1Queue);
      if (!isMounted || fetchedRound1.length === 0) return;

      const extraSubIds = new Set<string>();
      const round1Map: Record<string, Document> = {};
      for (const doc of fetchedRound1) {
        round1Map[doc.id] = doc;
        for (const b of (doc.blocks || []).slice(0, 6)) {
          if (
            (b.type === 'card' || b.type === 'page' || b.type === 'todo') &&
            b.meta?.subDocId &&
            !previews[b.meta.subDocId] &&
            !round1Map[b.meta.subDocId]
          ) {
            extraSubIds.add(b.meta.subDocId);
          }
        }
      }

      registerKnownSubDocIdsFromDocs(fetchedRound1);
      setDocPreviews((prev) => ({ ...prev, ...round1Map }));
      setSubDocIdSet(new Set(detectedSubDocIds));

      if (extraSubIds.size > 0 && isMounted) {
        const fetchedRound2 = await fetchBatch(Array.from(extraSubIds).slice(0, 12));
        if (isMounted && fetchedRound2.length > 0) {
          const round2Map: Record<string, Document> = {};
          for (const doc of fetchedRound2) {
            round2Map[doc.id] = doc;
          }
          registerKnownSubDocIdsFromDocs(fetchedRound2);
          setDocPreviews((prev) => ({ ...prev, ...round2Map }));
          setSubDocIdSet(new Set(detectedSubDocIds));
        }
      }
    };
    loadPreviews();
    return () => {
      isMounted = false;
    };
  }, [docMeta, activeFolderIdVal, currentDoc.value?.id, currentDoc.value?.updatedAt]);

  // 核心規則：在文件裡面插入的卡片或是頁面，不應出現在「所有文件」中，因為它們是卡片跟頁面，不是獨立文件
  // 同時在常規視圖排除已軟刪除 (deletedAt > 0) 的文件；在垃圾桶視圖僅顯示頂層 deletedAt > 0 的文件
  const mergedSubDocIds = new Set<string>(knownSubDocIds.value);
  for (const id of subDocIdSet) mergedSubDocIds.add(id);

  const trashDocsList = Object.values(docMeta || {})
    .filter((d) => isVisibleTrashDoc(d, mergedSubDocIds))
    .sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));

  const docsList = getActiveTopLevelDocs(docMeta, {
    referencedSubDocIds: mergedSubDocIds,
    cachedDocs: { ...sharedDocsCache.value, ...docPreviews },
  });

  const isAll = activeFolderIdVal === 'all';
  const isTagFilter = activeFolderIdVal.startsWith('tag:');
  const activeTagName = isTagFilter ? activeFolderIdVal.slice(4) : '';
  const currentFolder = folders.find((f) => f.id === activeFolderIdVal);
  const activeFolders = folders.filter((f) => f.id !== 'folder-root' && (!f.deletedAt || f.deletedAt === 0));
  const nonTaskDocs = docsList.filter((d) => !d.isTask);
  const starredDocsCount = nonTaskDocs.filter((d) => !!currentStarredMap[d.id]).length;

  // 篩選當前資料夾、收藏或標籤文件
  let currentDocs = isTrashView
    ? [...trashDocsList]
    : nonTaskDocs.filter((d) => {
        if (onlyStarred && !currentStarredMap[d.id]) return false;
        if (isAll) return true;
        if (isTagFilter && activeTagName) {
          const hasMetaTag = (d.tags || []).includes(activeTagName);
          const previewDoc = docPreviews[d.id];
          const hasPreviewTag =
            (previewDoc?.tags || []).includes(activeTagName) ||
            (previewDoc?.blocks || []).some((b) => b.content?.includes(`#${activeTagName}`));
          return hasMetaTag || hasPreviewTag;
        }
        if (activeFolderIdVal === 'folder-root') {
          return !d.folderId || d.folderId === 'folder-root';
        }
        return d.folderId === activeFolderIdVal;
      });

  // 搜尋過濾
  if (searchQuery.value.trim()) {
    const q = searchQuery.value.toLowerCase().trim();
    currentDocs = currentDocs.filter(
      (d) =>
        d.title.toLowerCase().includes(q) ||
        (docPreviews[d.id]?.blocks || []).some((b) => b.content?.toLowerCase().includes(q))
    );
  }

  // 排序
  currentDocs.sort((a, b) => {
    if (sortBy === 'title') {
      return a.title.localeCompare(b.title, 'zh-Hant');
    }
    return b.updatedAt - a.updatedAt;
  });

  const getFolderName = (fId?: string) => {
    if (!fId || fId === 'folder-root') return '';
    const f = folders.find((item) => item.id === fId);
    return f ? f.name : '';
  };

  const formatRelativeTime = (ts: number) => {
    const diff = Math.max(0, Date.now() - ts);
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return '剛剛';
    if (mins < 60) return `${mins} 分鐘前`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours} 小時前`;
    const days = Math.floor(hours / 24);
    if (days < 30) return `${days} 天前`;
    if (days < 365) return `${Math.floor(days / 30)} 個月前`;
    return `${Math.floor(days / 365)} 年前`;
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
      title: doc.title || '無標題文件',
      isPublic: doc.isPublic,
      publicUrl: doc.publicUrl,
      folderId: doc.folderId,
    };
  };

  // 手機版首頁 (圖 1)：若在手機端且為首頁視圖，呈現手機端專屬階層首頁
  if (isMobile.value && mobileExplorerView.value === 'home') {
    return (
      <div class="nui-all-docs-page nui-all-docs-page--mobile-home">
        <MobileHomeView
          folders={folders}
          docMeta={docMeta}
          sharedCount={sharedWithMeCount}
          onSelectDoc={(id) => {
            onSelectDoc(id);
            activeView.value = 'editor';
          }}
          onOpenAllDocs={() => {
            onSelectFolder('all');
            mobileExplorerView.value = 'all';
          }}
          onSelectFolder={(fId) => {
            onSelectFolder(fId);
            mobileExplorerView.value = 'folder';
          }}
          onSelectTag={(tag) => {
            activeTag.value = tag;
            activeFolderId.value = `tag:${tag}`;
            mobileExplorerView.value = 'folder';
            onSelectFolder(`tag:${tag}`);
          }}
          onOpenPluginApp={onOpenPluginApp}
          onOpenShared={() => {
            activeView.value = 'shared';
          }}
          onNewDoc={(fId) => onNewDoc(fId)}
        />
      </div>
    );
  }

  const pageTitle = isTrashView
    ? '垃圾桶'
    : isAll
    ? '所有文件'
    : isTagFilter
    ? `#${activeTagName}`
    : activeFolderIdVal === 'folder-root'
    ? '未分類'
    : currentFolder?.name || '所有文件';

  const selectedDocs = currentDocs.filter((d) => selectedDocIds.has(d.id));
  const selectedVisibleCount = selectedDocs.length;
  const allVisibleSelected = currentDocs.length > 0 && selectedVisibleCount === currentDocs.length;
  const allSelectedStarred = selectedVisibleCount > 0 && selectedDocs.every((d) => !!currentStarredMap[d.id]);

  return (
    <div class="nui-all-docs-page">
      {/* ============================================================== */}
      {/* 所有文件 / 資料夾卡片內容區 (手機端圖 2 & 圖 3，桌面端多欄卡片網格) */}
      {/* ============================================================== */}
      <div class="nui-docs-main-container">
        {/* 標題與操作工具列 */}
        <div class="nui-view-header">
          {/* 左側：+ 所有文件 或 手機端純淨大標題 */}
          <div class="nui-view-header-left">
            {!isMobile.value && !isTrashView && (
              <button
                class="nui-add-doc-square-btn nui-add-doc-circle-btn"
                title="新增文件"
                aria-label="新增文件"
                onClick={() => onNewDoc(isAll || isTagFilter ? undefined : activeFolderIdVal)}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="12" y1="5" x2="12" y2="19" />
                  <line x1="5" y1="12" x2="19" y2="12" />
                </svg>
              </button>
            )}
            <h1 class="nui-view-title">
              {!isTrashView && !isAll && !isTagFilter && currentFolder && activeFolderIdVal !== 'folder-root' && (
                <FolderIcon icon={currentFolder.icon} color={currentFolder.color} size={22} />
              )}
              <span>{pageTitle}</span>
            </h1>
            <span class="ws-count-pill nui-explorer-count-pill" aria-label={`共 ${currentDocs.length} 份文件`}>
              {currentDocs.length}
            </span>
            {isTrashView && (
              <span class="nui-trash-subtitle">
                垃圾桶內的文件將在 30 天後自動永久移除
              </span>
            )}
            {isTagFilter && (
              <button
                type="button"
                class="nui-plus-pill-btn nui-tag-clear-pill"
                onClick={() => {
                  activeTag.value = null;
                  activeFolderId.value = 'all';
                }}
                title="清除標籤篩選，返回所有文件"
                aria-label="清除標籤篩選，返回所有文件"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
                <span>清除標籤篩選</span>
              </button>
            )}
          </div>

          {/* 右側：手機端展示「取得 Nraft Plus」與「···」；桌面端展示排序膠囊與視圖切換器 */}
          <div class="nui-view-header-right">
            {isTrashView && currentDocs.length > 0 && (
              <button
                type="button"
                class="nui-empty-trash-btn"
                onClick={handleEmptyTrash}
                title="永久清空垃圾桶內所有文件"
              >
                清空垃圾桶
              </button>
            )}
            {!isMobile.value && (
              <button
                type="button"
                class="ws-filter-pill nui-explorer-sort-pill"
                data-testid="explorer-sort-toggle-btn"
                onClick={() => setSortBy((prev) => (prev === 'recent' ? 'title' : 'recent'))}
                title={sortBy === 'recent' ? '目前依最近更新排序，點擊改依標題排序' : '目前依標題排序，點擊改依最近更新排序'}
                aria-label="切換排序方式"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="3" y1="6" x2="15" y2="6" />
                  <line x1="3" y1="12" x2="12" y2="12" />
                  <line x1="3" y1="18" x2="9" y2="18" />
                  <polyline points="16 15 19 18 22 15" />
                  <line x1="19" y1="6" x2="19" y2="18" />
                </svg>
                <span>{sortBy === 'recent' ? '最近更新' : '標題名稱'}</span>
              </button>
            )}
            {isMobile.value ? (
              <div class="nui-mobile-view-actions">
                <button class="nui-mobile-plus-pill-btn" title="取得 Nraft Plus" aria-label="取得 Nraft Plus">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M2 4l3 12h14l3-12-6 7-4-7-4 7-6-7zm3 16h14" />
                  </svg>
                  <span>取得 Nraft Plus</span>
                </button>
                <button
                  class="nui-mobile-more-btn"
                  title="更多選項"
                  aria-label="更多選項"
                  onClick={() => setShowMoreMenu(!showMoreMenu)}
                >
                  ···
                </button>
              </div>
            ) : (
              /* 桌面端視圖分段控制器 */
              <div class="nui-view-segmented-control" role="tablist" aria-label="視圖模式切換">
                {/* 網格卡片視圖 */}
                <button
                  class={`seg-btn ${viewMode === 'grid' ? 'active' : ''}`}
                  title="網格視圖"
                  aria-label="網格視圖"
                  role="tab"
                  aria-selected={viewMode === 'grid'}
                  onClick={() => setViewMode('grid')}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <rect x="3" y="3" width="7" height="7" rx="1.5" />
                    <rect x="14" y="3" width="7" height="7" rx="1.5" />
                    <rect x="14" y="14" width="7" height="7" rx="1.5" />
                    <rect x="3" y="14" width="7" height="7" rx="1.5" />
                  </svg>
                </button>

                {/* 看板欄位視圖 */}
                <button
                  class={`seg-btn ${viewMode === 'kanban' ? 'active' : ''}`}
                  title="看板視圖"
                  aria-label="看板視圖"
                  role="tab"
                  aria-selected={viewMode === 'kanban'}
                  onClick={() => setViewMode('kanban')}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <rect x="3" y="4" width="7" height="16" rx="1.5" />
                    <rect x="14" y="4" width="7" height="16" rx="1.5" />
                  </svg>
                </button>

                {/* 清單列表視圖 */}
                <button
                  class={`seg-btn ${viewMode === 'list' ? 'active' : ''}`}
                  title="列表視圖"
                  aria-label="列表視圖"
                  role="tab"
                  aria-selected={viewMode === 'list'}
                  onClick={() => setViewMode('list')}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <line x1="8" y1="6" x2="21" y2="6" />
                    <line x1="8" y1="12" x2="21" y2="12" />
                    <line x1="8" y1="18" x2="21" y2="18" />
                    <circle cx="4" cy="6" r="1.5" fill="currentColor" />
                    <circle cx="4" cy="12" r="1.5" fill="currentColor" />
                    <circle cx="4" cy="18" r="1.5" fill="currentColor" />
                  </svg>
                </button>

                {/* 更多按鈕 (展開 6 群組選單) */}
                <button
                  class={`seg-btn nui-explorer-more-btn ${showMoreMenu ? 'active' : ''}`}
                  title="更多選項"
                  aria-label="更多選項"
                  onClick={() => setShowMoreMenu(!showMoreMenu)}
                >
                  ···
                </button>
              </div>
            )}

            {/* ··· 6 群組更多選單 (Nraft 6-Group More Menu) */}
            {showMoreMenu && (
              <div
                class="nui-explorer-more-menu ws-popover-menu"
                data-testid="nui-explorer-more-menu"
                onClick={(e) => e.stopPropagation()}
              >
                {/* Group 1: 檢視模式 */}
                <div class="nui-more-menu-group" data-group="view-mode">
                  <div class="nui-more-menu-group-label ws-popover-menu__group-label">檢視模式</div>
                  <button
                    type="button"
                    class={`nui-more-menu-item ws-popover-menu__item ${viewMode === 'grid' ? 'is-active' : ''}`}
                    onClick={() => { setViewMode('grid'); setShowMoreMenu(false); }}
                  >
                    <span>網格卡片 (Grid)</span>
                    {viewMode === 'grid' && <span class="nui-more-menu-check">✓</span>}
                  </button>
                  <button
                    type="button"
                    class={`nui-more-menu-item ws-popover-menu__item ${viewMode === 'kanban' ? 'is-active' : ''}`}
                    data-testid="more-menu-view-kanban"
                    onClick={() => { setViewMode('kanban'); setShowMoreMenu(false); }}
                  >
                    <span>看板欄位 (Kanban)</span>
                    {viewMode === 'kanban' && <span class="nui-more-menu-check">✓</span>}
                  </button>
                  <button
                    type="button"
                    class={`nui-more-menu-item ws-popover-menu__item ${viewMode === 'list' ? 'is-active' : ''}`}
                    onClick={() => { setViewMode('list'); setShowMoreMenu(false); }}
                  >
                    <span>清單列表 (List)</span>
                    {viewMode === 'list' && <span class="nui-more-menu-check">✓</span>}
                  </button>
                </div>
                <div class="nui-more-menu-divider ws-popover-menu__divider" />

                {/* Group 2: 排序依據 */}
                <div class="nui-more-menu-group" data-group="sort-by">
                  <div class="nui-more-menu-group-label ws-popover-menu__group-label">排序方式</div>
                  <button
                    type="button"
                    class={`nui-more-menu-item ws-popover-menu__item ${sortBy === 'recent' ? 'is-active' : ''}`}
                    onClick={() => { setSortBy('recent'); setShowMoreMenu(false); }}
                  >
                    <span>依最後修改時間</span>
                    {sortBy === 'recent' && <span class="nui-more-menu-check">✓</span>}
                  </button>
                  <button
                    type="button"
                    class={`nui-more-menu-item ws-popover-menu__item ${sortBy === 'title' ? 'is-active' : ''}`}
                    onClick={() => { setSortBy('title'); setShowMoreMenu(false); }}
                  >
                    <span>依文件標題名稱</span>
                    {sortBy === 'title' && <span class="nui-more-menu-check">✓</span>}
                  </button>
                </div>
                <div class="nui-more-menu-divider ws-popover-menu__divider" />

                {/* Group 3: 顯示屬性 */}
                <div class="nui-more-menu-group" data-group="display-options">
                  <button
                    type="button"
                    class="nui-more-menu-item ws-popover-menu__item"
                    onClick={() => setShowCardPreview(!showCardPreview)}
                  >
                    <span>顯示微縮紙張預覽</span>
                    <span class={`nui-more-menu-toggle ${showCardPreview ? 'is-checked' : ''}`} aria-hidden="true">
                      {showCardPreview && (
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      )}
                    </span>
                  </button>
                  <button
                    type="button"
                    class="nui-more-menu-item ws-popover-menu__item"
                    onClick={() => setShowFolderBadge(!showFolderBadge)}
                  >
                    <span>顯示所屬資料夾標籤</span>
                    <span class={`nui-more-menu-toggle ${showFolderBadge ? 'is-checked' : ''}`} aria-hidden="true">
                      {showFolderBadge && (
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      )}
                    </span>
                  </button>
                </div>
                <div class="nui-more-menu-divider ws-popover-menu__divider" />

                {/* Group 4: 快速建立 */}
                <div class="nui-more-menu-group" data-group="quick-create">
                  <button
                    type="button"
                    class="nui-more-menu-item ws-popover-menu__item"
                    onClick={() => { setShowMoreMenu(false); onNewDoc(isAll || isTagFilter || isTrashView ? undefined : activeFolderIdVal); }}
                  >
                    <span>+ 新增空白文件</span>
                  </button>
                </div>
                <div class="nui-more-menu-divider ws-popover-menu__divider" />

                {/* Group 5: 工作區與垃圾桶 */}
                <div class="nui-more-menu-group" data-group="workspace-trash">
                  <button
                    type="button"
                    class="nui-more-menu-item ws-popover-menu__item"
                    onClick={() => { setShowMoreMenu(false); activeFolderId.value = 'trash'; onSelectFolder('trash'); }}
                  >
                    <span>查看垃圾桶</span>
                  </button>
                  <button
                    type="button"
                    class="nui-more-menu-item ws-popover-menu__item"
                    onClick={() => { setShowMoreMenu(false); showWorkspaceSettingsModal.value = true; }}
                  >
                    <span>工作區設定...</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* 第二列：橫向可滑動資料夾／收藏篩選膠囊列（非垃圾桶時顯示） */}
        {!isTrashView && (
          <div class="nui-explorer-filter-bar" role="toolbar" aria-label="資料夾與收藏篩選">
            <button
              type="button"
              class={`ws-filter-pill ${isAll && !onlyStarred ? 'is-active' : ''}`}
              aria-pressed={isAll && !onlyStarred}
              onClick={() => {
                setOnlyStarred(false);
                activeTag.value = null;
                onSelectFolder('all');
              }}
            >
              <span>全部</span>
              <span class="ws-count-pill">{nonTaskDocs.length}</span>
            </button>

            <button
              type="button"
              class={`ws-filter-pill ws-filter-pill--warning ${onlyStarred ? 'is-active' : ''}`}
              aria-pressed={onlyStarred}
              onClick={() => setOnlyStarred((prev) => !prev)}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill={onlyStarred ? 'currentColor' : 'none'} stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
              </svg>
              <span>已收藏</span>
              {starredDocsCount > 0 && <span class="ws-count-pill">{starredDocsCount}</span>}
            </button>

            {activeFolders.map((folder) => {
              const fCount = nonTaskDocs.filter((d) => d.folderId === folder.id).length;
              const isSelectedFolder = !onlyStarred && activeFolderIdVal === folder.id;
              return (
                <button
                  key={folder.id}
                  type="button"
                  class={`ws-filter-pill ${isSelectedFolder ? 'is-active' : ''}`}
                  aria-pressed={isSelectedFolder}
                  onClick={() => {
                    setOnlyStarred(false);
                    activeTag.value = null;
                    onSelectFolder(folder.id);
                  }}
                >
                  <FolderIcon icon={folder.icon} color={folder.color} size={13} />
                  <span>{folder.name}</span>
                  <span class="ws-count-pill">{fCount}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* 3. 核心 5 欄自適應卡片網格 / 看板分欄視圖 / 清單視圖 */}
        <div class="nui-cards-grid-scroll">
          {viewMode === 'kanban' ? (
            <div class="nui-kanban-board" data-testid="nui-explorer-kanban-board">
              {(() => {
                const columns = isTrashView
                  ? [{ id: 'trash', name: '垃圾桶待清理' }]
                  : isAll || isTagFilter
                  ? [
                      { id: '', name: '未分類' },
                      ...folders
                        .filter((f) => f.id !== 'folder-root' && (!f.deletedAt || f.deletedAt === 0))
                        .map((f) => ({ id: f.id, name: f.name })),
                    ]
                  : [
                      {
                        id: activeFolderIdVal === 'folder-root' ? '' : activeFolderIdVal,
                        name: activeFolderIdVal === 'folder-root' ? '未分類' : currentFolder?.name || '資料夾',
                      },
                    ];

                const validColIds = new Set(columns.map((c) => c.id));

                return columns.map((col) => {
                  const colDocs = currentDocs.filter((doc) => {
                    if (isTrashView) return true;
                    const normalized = !doc.folderId || doc.folderId === 'folder-root' ? '' : doc.folderId;
                    if (!validColIds.has(normalized)) return col.id === '';
                    return normalized === col.id;
                  });
                  const isDragTarget = dragOverColId === col.id;

                  return (
                    <div
                      key={col.id || 'uncategorized'}
                      class={`nui-kanban-column ${isDragTarget ? 'nui-kanban-column--drag-over' : ''}`}
                      data-kanban-col={col.id || 'uncategorized'}
                      onDragOver={(e) => {
                        if (isTrashView) return;
                        e.preventDefault();
                        if (dragOverColId !== col.id) setDragOverColId(col.id);
                      }}
                      onDragLeave={() => {
                        if (dragOverColId === col.id) setDragOverColId(null);
                      }}
                      onDrop={(e) => {
                        if (isTrashView) return;
                        e.preventDefault();
                        const droppedId = e.dataTransfer?.getData('text/plain') || dragDocIdRef.current || dragDocId;
                        setDragOverColId(null);
                        setDragDocId(null);
                        dragDocIdRef.current = null;
                        if (droppedId) {
                          handleKanbanDropDoc(droppedId, col.id);
                        }
                      }}
                    >
                      <div class="nui-kanban-column__header">
                        <span class="nui-kanban-column__title">{col.name}</span>
                        <span class="nui-kanban-column__count">{colDocs.length}</span>
                      </div>

                      <div class="nui-kanban-column__cards">
                        {colDocs.map((doc) => {
                          const activeWsId = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || '';
                          const fullDoc = resolveLatestFullDoc(
                            doc.id,
                            activeWsId,
                            docPreviews,
                            currentDoc.value,
                            sharedDocsCache.value
                          );
                          const previewBlocks = (fullDoc?.blocks || [])
                            .filter((b) => b.type !== 'paragraph' || b.content?.trim())
                            .slice(0, 2);
                          const isStarred = !!currentStarredMap[doc.id];
                          const cardBgColor = doc.docCardBg || fullDoc?.docCardBg;

                          return (
                            <div
                              key={doc.id}
                              class="nui-kanban-card"
                              draggable={!isTrashView}
                              onDragStart={(e) => {
                                dragDocIdRef.current = doc.id;
                                setDragDocId(doc.id);
                                e.dataTransfer?.setData('text/plain', doc.id);
                              }}
                              onDragEnd={() => {
                                dragDocIdRef.current = null;
                                setDragDocId(null);
                                setDragOverColId(null);
                              }}
                              onClick={() => {
                                onSelectDoc(doc.id);
                                activeView.value = 'editor';
                              }}
                              onContextMenu={(e) => handleDocContextMenu(e, doc)}
                              style={cardBgColor ? { borderTop: `3px solid ${cardBgColor}` } : undefined}
                            >
                              <div class="nui-kanban-card__top">
                                <h3 class="nui-kanban-card__title">{doc.title || '無標題文件'}</h3>
                                {!isTrashView && (
                                  <button
                                    type="button"
                                    class={`nui-card-star-btn ${isStarred ? 'is-starred' : ''}`}
                                    title={isStarred ? '取消收藏' : '加入收藏'}
                                    aria-label={isStarred ? '取消收藏' : '加入收藏'}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      const next = toggleStarredDoc(doc.id);
                                      toastMessage.value = {
                                        text: next
                                          ? `已將「${doc.title || '無標題文件'}」加入收藏`
                                          : `已從收藏中移除「${doc.title || '無標題文件'}」`,
                                      };
                                    }}
                                  >
                                    <svg width="13" height="13" viewBox="0 0 24 24" fill={isStarred ? '#f59e0b' : 'none'} stroke={isStarred ? '#f59e0b' : 'currentColor'} stroke-width="2">
                                      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                                    </svg>
                                  </button>
                                )}
                              </div>

                              {showCardPreview && previewBlocks.length > 0 && (
                                <p class="nui-kanban-card__preview">
                                  {previewBlocks
                                    .map((b) => summarizeBlockForText(b, docPreviews, docMeta))
                                    .filter(Boolean)
                                    .join(' · ') || '空白內容'}
                                </p>
                              )}

                              <div class="nui-kanban-card__meta">
                                <span>{isTrashView ? '已移至垃圾桶' : `已更新 ${formatRelativeTime(doc.updatedAt)}`}</span>
                                {(doc.tags || []).length > 0 && (
                                  <span class="nui-kanban-card__tag">#{doc.tags![0]}</span>
                                )}
                              </div>
                            </div>
                          );
                        })}

                        {colDocs.length === 0 && (
                          <div class="nui-kanban-column__empty">拖放文件至此欄</div>
                        )}
                      </div>

                      {!isTrashView && (
                        <button
                          type="button"
                          class="nui-kanban-column__add-btn"
                          onClick={() => onNewDoc(col.id || undefined)}
                        >
                          + 新增文件
                        </button>
                      )}
                    </div>
                  );
                });
              })()}
            </div>
          ) : (
          <div class={`nui-cards-grid ${viewMode === 'list' ? 'nui-cards-grid--list' : ''} ${selectedDocIds.size > 0 ? 'nui-cards-grid--selecting' : ''}`}>
            {currentDocs.map((doc) => {
              const activeWsId = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || '';
              const fullDoc = resolveLatestFullDoc(
                doc.id,
                activeWsId,
                docPreviews,
                currentDoc.value,
                sharedDocsCache.value
              );
              const folderName = getFolderName(doc.folderId);
              const cardBgColor = doc.docCardBg || fullDoc?.docCardBg;
              const isStarred = !!currentStarredMap[doc.id];
              const isSelected = selectedDocIds.has(doc.id);

              return (
                <div
                  key={doc.id}
                  class={`nui-document-card ${isSelected ? 'nui-document-card--selected' : ''}`}
                  onClick={(e) => {
                    if (selectedDocIds.size > 0 || e.metaKey || e.ctrlKey) {
                      e.preventDefault();
                      toggleSelectDoc(doc.id);
                      return;
                    }
                    onSelectDoc(doc.id);
                    activeView.value = 'editor';
                  }}
                  onContextMenu={(e) => handleDocContextMenu(e, doc)}
                >
                  {/* 1. 核心即時內容縮圖預覽 (上部 78% 微縮排版，children[0] 嚴格保留給 TC-M2-06) */}
                  {showCardPreview && (
                  <div
                    class="nui-card-body nui-card-thumbnail"
                    style={cardBgColor ? ({ background: cardBgColor, '--card-thumb-fade': 'transparent' } as any) : undefined}
                  >
                    <DocThumbnailPreview
                      doc={doc}
                      fullDoc={fullDoc}
                      docPreviews={docPreviews}
                      docMeta={docMeta}
                    />

                    {/* 卡片底部優雅淡出漸層遮罩 */}
                    <div class="nui-card-fade-mask" />
                  </div>
                  )}

                  {/* 2. 卡片標題與所屬資料夾 / 更新時間 (下部 22% 資訊區，children[1] 嚴格保留給 TC-M2-06) */}
                  <div class="nui-card-header nui-card-info">
                    <h2 class="nui-card-title" title={doc.title || '無標題文件'}>
                      {doc.title || '無標題文件'}
                    </h2>

                    <div class="nui-card-subtitle">
                      {showFolderBadge && folderName && (
                        <span class="folder-tag">
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                          </svg>
                          {folderName} •{' '}
                        </span>
                      )}
                      <span class="update-time">
                        {isTrashView ? '已移至垃圾桶' : `已更新 ${formatRelativeTime(doc.updatedAt)}`}
                      </span>
                    </div>
                    {isTrashView && (
                      <div
                        class="nui-trash-card-actions"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          class="nui-trash-restore-btn"
                          onClick={(e) => handleRestoreDoc(doc, e as any)}
                          title="還原此文件至原資料夾"
                        >
                          還原
                        </button>
                        <button
                          type="button"
                          class="nui-trash-purge-btn"
                          onClick={(e) => handlePurgeDoc(doc, e as any)}
                          title="永久刪除此文件（無法復原）"
                        >
                          永久刪除
                        </button>
                      </div>
                    )}
                    {(doc.tags && doc.tags.length > 0) && (
                      <div class="nui-card-tags">
                        {doc.tags.map((t) => (
                          <span
                            key={t}
                            class="nui-card-tag-chip"
                            onClick={(e) => {
                              e.stopPropagation();
                              activeTag.value = t;
                              activeFolderId.value = `tag:${t}`;
                              if (isMobile.value) {
                                mobileExplorerView.value = 'folder';
                              }
                            }}
                          >
                            #{t}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* 3. 多選圓點按鈕（嚴格渲染於 children[1] 之後以保護 TC-M2-06，絕對定位於左上角） */}
                  <button
                    type="button"
                    class={`nui-card-select-dot ${isSelected ? 'is-selected' : ''}`}
                    data-testid={`card-select-dot-${doc.id}`}
                    aria-pressed={isSelected}
                    aria-label={isSelected ? `取消選取「${doc.title || '無標題文件'}」` : `選取「${doc.title || '無標題文件'}」`}
                    title={isSelected ? '取消選取' : '選取文件'}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleSelectDoc(doc.id);
                    }}
                  >
                    {isSelected && (
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    )}
                  </button>

                  {!isTrashView && (
                    <button
                      type="button"
                      class={`nui-card-star-btn nui-card-star-btn--floating ${isStarred ? 'is-starred' : ''}`}
                      data-testid={`card-star-btn-${doc.id}`}
                      title={isStarred ? '取消收藏' : '加入收藏'}
                      aria-label={isStarred ? '取消收藏' : '加入收藏'}
                      onClick={(e) => {
                        e.stopPropagation();
                        const next = toggleStarredDoc(doc.id);
                        toastMessage.value = {
                          text: next
                            ? `已將「${doc.title || '無標題文件'}」加入收藏`
                            : `已從收藏中移除「${doc.title || '無標題文件'}」`,
                        };
                      }}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill={isStarred ? 'currentColor' : 'none'} stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                      </svg>
                    </button>
                  )}
                </div>
              );
            })}

            {/* 空白時的提示 */}
            {currentDocs.length === 0 && (
              <div class="nui-cards-empty-state ws-empty-state">
                <div class="empty-icon ws-empty-state__icon">
                  <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                    <line x1="16" y1="13" x2="8" y2="13" />
                    <line x1="16" y1="17" x2="8" y2="17" />
                  </svg>
                </div>
                <div class="empty-title ws-empty-state__title">{isTrashView ? '垃圾桶目前為空' : onlyStarred ? '尚無已收藏文件' : '尚無文件'}</div>
                <div class="empty-subtitle ws-empty-state__subtitle">
                  {isTrashView
                    ? '已刪除的文件會保留在這裡 30 天，隨時可還原'
                    : onlyStarred
                    ? '點擊文件卡片右上角的星號即可加入收藏，或點左上角「+」新增文件'
                    : '點擊左上方「+」即可立即新增文件並開始編輯'}
                </div>
              </div>
            )}
          </div>
          )}
        </div>
      </div>

      {/* 底部升起毛玻璃懸浮批次操作列 */}
      {selectedVisibleCount > 0 && (
        <div
          class="ws-floating-bar nui-explorer-floating-bar"
          data-testid="explorer-floating-bar"
          role="region"
          aria-label="文件批次操作列"
        >
          <span class="ws-floating-bar__count">
            已選取 <span class="ws-count-pill ws-count-pill--primary">{selectedVisibleCount}</span> 份文件
          </span>
          <span class="ws-floating-bar__divider" aria-hidden="true" />
          <div class="ws-floating-bar__actions">
            <button
              type="button"
              class="ws-floating-bar__btn ws-floating-bar__btn--ghost"
              onClick={() => {
                if (allVisibleSelected) {
                  setSelectedDocIds(new Set());
                } else {
                  setSelectedDocIds(new Set(currentDocs.map((d) => d.id)));
                }
              }}
            >
              {allVisibleSelected ? '取消全選' : `全選 (${currentDocs.length})`}
            </button>

            {isTrashView ? (
              <>
                <button
                  type="button"
                  class="ws-floating-bar__btn ws-floating-bar__btn--success"
                  disabled={isBatchOperating}
                  onClick={() => void handleBatchRestoreDocs(selectedDocs)}
                >
                  {isBatchOperating ? '處理中...' : '批次還原'}
                </button>
                <button
                  type="button"
                  class="ws-floating-bar__btn ws-floating-bar__btn--danger"
                  disabled={isBatchOperating}
                  onClick={() => void handleBatchPurgeDocs(selectedDocs)}
                >
                  {isBatchOperating ? '處理中...' : '永久刪除'}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  class="ws-floating-bar__btn ws-floating-bar__btn--primary"
                  disabled={isBatchOperating}
                  onClick={() => handleBatchToggleStar(selectedDocs)}
                >
                  {allSelectedStarred ? '取消收藏' : '批次收藏'}
                </button>
                <button
                  type="button"
                  class="ws-floating-bar__btn ws-floating-bar__btn--danger"
                  disabled={isBatchOperating}
                  onClick={() => void handleBatchMoveToTrash(selectedDocs)}
                >
                  {isBatchOperating ? '移動中...' : '移至垃圾桶'}
                </button>
              </>
            )}
          </div>
          <button
            type="button"
            class="ws-floating-bar__close"
            aria-label="取消選取"
            title="取消選取"
            onClick={() => setSelectedDocIds(new Set())}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      )}
    </div>
  );
}
