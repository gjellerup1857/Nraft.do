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
}

export function FileExplorer({
  folders,
  docMeta,
  activeFolderIdVal,
  onSelectDoc,
  onNewDoc,
  onSelectFolder,
}: FileExplorerProps) {
  const [docPreviews, setDocPreviews] = useState<Record<string, Document>>({});
  const [subDocIdSet, setSubDocIdSet] = useState<Set<string>>(new Set());
  const [viewMode, setViewMode] = useState<'grid' | 'kanban' | 'list'>('grid');
  const [sortBy, setSortBy] = useState<'recent' | 'title'>('recent');
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showCardPreview, setShowCardPreview] = useState(true);
  const [showFolderBadge, setShowFolderBadge] = useState(true);
  const [dragDocId, setDragDocId] = useState<string | null>(null);
  const [dragOverColId, setDragOverColId] = useState<string | null>(null);
  const [sharedWithMeCount, setSharedWithMeCount] = useState<number>(0);
  const dragDocIdRef = useRef<string | null>(null);

  useEffect(() => {
    syncStarredDocsFromStorage();
  }, []);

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
          if (activeWsId && doc.workspaceId && doc.workspaceId !== activeWsId) continue;
          cachedMap.set(doc.id, doc);
          collectSubIds(doc);
        }
      } catch {
        // ignore
      }

      // 納入記憶體中目前剛編輯的文件，確保返回首頁立即反映最新內容
      const activeMemDoc = currentDoc.value;
      if (activeMemDoc?.id && (!activeWsId || !activeMemDoc.workspaceId || activeMemDoc.workspaceId === activeWsId)) {
        cachedMap.set(activeMemDoc.id, activeMemDoc);
        collectSubIds(activeMemDoc);
      }

      const metaValues = Object.values(docMeta || {});
      for (const d of metaValues.slice(0, 50)) {
        try {
          const cached = cachedMap.get(d.id) || (await LocalDocStore.getDoc(d.id));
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
          const subCached = cachedMap.get(subId) || (await LocalDocStore.getDoc(subId));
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

  // 篩選當前資料夾或標籤文件
  let currentDocs = isTrashView
    ? [...trashDocsList]
    : docsList.filter((d) => {
        if (d.isTask) return false;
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

  return (
    <div class="nui-all-docs-page">
      {/* ============================================================== */}
      {/* 所有文件 / 資料夾卡片內容區 (手機端圖 2 & 圖 3，桌面端多欄卡片網格) */}
      {/* ============================================================== */}
      <div class="nui-docs-main-container">
        {/* 標題與操作工具列 (100% 對齊原廠截圖) */}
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
            <h1
              class="nui-view-title"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}
            >
              {!isTrashView && !isAll && !isTagFilter && currentFolder && activeFolderIdVal !== 'folder-root' && (
                <FolderIcon icon={currentFolder.icon} color={currentFolder.color} size={22} />
              )}
              <span>{pageTitle}</span>
            </h1>
            {isTrashView && (
              <span
                class="nui-trash-subtitle"
                style={{ fontSize: '12px', color: '#71717a', marginLeft: '10px' }}
              >
                垃圾桶內的文件將在 30 天後自動永久移除
              </span>
            )}
            {isTagFilter && (
              <button
                class="nui-plus-pill-btn"
                onClick={() => {
                  activeTag.value = null;
                  activeFolderId.value = 'all';
                }}
                style={{ marginLeft: '10px', fontSize: '12px', padding: '4px 10px' }}
                title="清除標籤篩選，返回所有文件"
                aria-label="清除標籤篩選，返回所有文件"
              >
                ✕ 清除標籤篩選
              </button>
            )}
          </div>

          {/* 右側：手機端展示「取得 Nraft Plus」與「···」(對齊圖 2 與圖 3)；桌面端展示視圖切換器 */}
          <div class="nui-view-header-right" style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: '8px' }}>
            {isTrashView && currentDocs.length > 0 && (
              <button
                type="button"
                class="nui-empty-trash-btn"
                onClick={handleEmptyTrash}
                style={{
                  padding: '6px 12px',
                  fontSize: '12px',
                  fontWeight: 600,
                  color: '#ef4444',
                  background: 'rgba(239, 68, 68, 0.1)',
                  border: '1px solid rgba(239, 68, 68, 0.25)',
                  borderRadius: '8px',
                  cursor: 'pointer',
                }}
                title="永久清空垃圾桶內所有文件"
              >
                清空垃圾桶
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
                class="nui-explorer-more-menu"
                data-testid="nui-explorer-more-menu"
                style={{
                  position: 'absolute',
                  top: '42px',
                  right: 0,
                  width: '230px',
                  background: 'var(--bg-elevated, #ffffff)',
                  border: '1px solid var(--border-subtle, rgba(0,0,0,0.08))',
                  borderRadius: '12px',
                  boxShadow: '0 16px 40px rgba(0, 0, 0, 0.16)',
                  padding: '6px',
                  zIndex: 9200,
                }}
                onClick={(e) => e.stopPropagation()}
              >
                {/* Group 1: 檢視模式 */}
                <div class="nui-more-menu-group" data-group="view-mode">
                  <div style={{ fontSize: '10.5px', fontWeight: 600, color: '#71717a', padding: '4px 8px' }}>檢視模式</div>
                  <button
                    type="button"
                    class="nui-more-menu-item"
                    onClick={() => { setViewMode('grid'); setShowMoreMenu(false); }}
                    style={{ display: 'flex', justifyContent: 'space-between', width: '100%', padding: '6px 8px', border: 'none', background: 'none', fontSize: '12.5px', cursor: 'pointer', borderRadius: '6px' }}
                  >
                    <span>網格卡片 (Grid)</span>
                    {viewMode === 'grid' && <span>✓</span>}
                  </button>
                  <button
                    type="button"
                    class="nui-more-menu-item"
                    data-testid="more-menu-view-kanban"
                    onClick={() => { setViewMode('kanban'); setShowMoreMenu(false); }}
                    style={{ display: 'flex', justifyContent: 'space-between', width: '100%', padding: '6px 8px', border: 'none', background: 'none', fontSize: '12.5px', cursor: 'pointer', borderRadius: '6px' }}
                  >
                    <span>看板欄位 (Kanban)</span>
                    {viewMode === 'kanban' && <span>✓</span>}
                  </button>
                  <button
                    type="button"
                    class="nui-more-menu-item"
                    onClick={() => { setViewMode('list'); setShowMoreMenu(false); }}
                    style={{ display: 'flex', justifyContent: 'space-between', width: '100%', padding: '6px 8px', border: 'none', background: 'none', fontSize: '12.5px', cursor: 'pointer', borderRadius: '6px' }}
                  >
                    <span>清單列表 (List)</span>
                    {viewMode === 'list' && <span>✓</span>}
                  </button>
                </div>
                <div style={{ height: '1px', background: 'rgba(113,113,122,0.12)', margin: '4px 0' }} />

                {/* Group 2: 排序依據 */}
                <div class="nui-more-menu-group" data-group="sort-by">
                  <div style={{ fontSize: '10.5px', fontWeight: 600, color: '#71717a', padding: '4px 8px' }}>排序方式</div>
                  <button
                    type="button"
                    class="nui-more-menu-item"
                    onClick={() => { setSortBy('recent'); setShowMoreMenu(false); }}
                    style={{ display: 'flex', justifyContent: 'space-between', width: '100%', padding: '6px 8px', border: 'none', background: 'none', fontSize: '12.5px', cursor: 'pointer', borderRadius: '6px' }}
                  >
                    <span>依最後修改時間</span>
                    {sortBy === 'recent' && <span>✓</span>}
                  </button>
                  <button
                    type="button"
                    class="nui-more-menu-item"
                    onClick={() => { setSortBy('title'); setShowMoreMenu(false); }}
                    style={{ display: 'flex', justifyContent: 'space-between', width: '100%', padding: '6px 8px', border: 'none', background: 'none', fontSize: '12.5px', cursor: 'pointer', borderRadius: '6px' }}
                  >
                    <span>依文件標題名稱</span>
                    {sortBy === 'title' && <span>✓</span>}
                  </button>
                </div>
                <div style={{ height: '1px', background: 'rgba(113,113,122,0.12)', margin: '4px 0' }} />

                {/* Group 3: 顯示屬性 */}
                <div class="nui-more-menu-group" data-group="display-options">
                  <button
                    type="button"
                    class="nui-more-menu-item"
                    onClick={() => setShowCardPreview(!showCardPreview)}
                    style={{ display: 'flex', justifyContent: 'space-between', width: '100%', padding: '6px 8px', border: 'none', background: 'none', fontSize: '12.5px', cursor: 'pointer', borderRadius: '6px' }}
                  >
                    <span>顯示微縮紙張預覽</span>
                    <span>{showCardPreview ? '☑' : '☐'}</span>
                  </button>
                  <button
                    type="button"
                    class="nui-more-menu-item"
                    onClick={() => setShowFolderBadge(!showFolderBadge)}
                    style={{ display: 'flex', justifyContent: 'space-between', width: '100%', padding: '6px 8px', border: 'none', background: 'none', fontSize: '12.5px', cursor: 'pointer', borderRadius: '6px' }}
                  >
                    <span>顯示所屬資料夾標籤</span>
                    <span>{showFolderBadge ? '☑' : '☐'}</span>
                  </button>
                </div>
                <div style={{ height: '1px', background: 'rgba(113,113,122,0.12)', margin: '4px 0' }} />

                {/* Group 4: 快速建立 */}
                <div class="nui-more-menu-group" data-group="quick-create">
                  <button
                    type="button"
                    class="nui-more-menu-item"
                    onClick={() => { setShowMoreMenu(false); onNewDoc(isAll || isTagFilter || isTrashView ? undefined : activeFolderIdVal); }}
                    style={{ display: 'flex', justifyContent: 'space-between', width: '100%', padding: '6px 8px', border: 'none', background: 'none', fontSize: '12.5px', cursor: 'pointer', borderRadius: '6px' }}
                  >
                    <span>+ 新增空白文件</span>
                  </button>
                </div>
                <div style={{ height: '1px', background: 'rgba(113,113,122,0.12)', margin: '4px 0' }} />

                {/* Group 5: 工作區與垃圾桶 */}
                <div class="nui-more-menu-group" data-group="workspace-trash">
                  <button
                    type="button"
                    class="nui-more-menu-item"
                    onClick={() => { setShowMoreMenu(false); activeFolderId.value = 'trash'; onSelectFolder('trash'); }}
                    style={{ display: 'flex', justifyContent: 'space-between', width: '100%', padding: '6px 8px', border: 'none', background: 'none', fontSize: '12.5px', cursor: 'pointer', borderRadius: '6px' }}
                  >
                    <span>查看垃圾桶</span>
                  </button>
                  <button
                    type="button"
                    class="nui-more-menu-item"
                    onClick={() => { setShowMoreMenu(false); showWorkspaceSettingsModal.value = true; }}
                    style={{ display: 'flex', justifyContent: 'space-between', width: '100%', padding: '6px 8px', border: 'none', background: 'none', fontSize: '12.5px', cursor: 'pointer', borderRadius: '6px' }}
                  >
                    <span>工作區設定...</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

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
                          const fullDoc = docPreviews[doc.id];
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
          <div class={`nui-cards-grid ${viewMode === 'list' ? 'nui-cards-grid--list' : ''}`}>
            {currentDocs.map((doc) => {
              const fullDoc = docPreviews[doc.id];
              const folderName = getFolderName(doc.folderId);
              const cardBgColor = doc.docCardBg || fullDoc?.docCardBg;
              const isStarred = !!currentStarredMap[doc.id];

              return (
                <div
                  key={doc.id}
                  class="nui-document-card"
                  style={{ position: 'relative' }}
                  onClick={() => {
                    onSelectDoc(doc.id);
                    activeView.value = 'editor';
                  }}
                  onContextMenu={(e) => handleDocContextMenu(e, doc)}
                >
                  {/* 1. 核心即時內容縮圖預覽 (上部 78% 微縮排版) */}
                  {showCardPreview && (
                  <div
                    class="nui-card-body nui-card-thumbnail"
                    style={cardBgColor ? { background: cardBgColor, '--card-thumb-fade': 'transparent' } as any : undefined}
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

                  {/* 2. 卡片標題與所屬資料夾 / 更新時間 (下部 22% 資訊區) */}
                  <div class="nui-card-header nui-card-info">
                    <h2 class="nui-card-title" title={doc.title || '無標題文件'}>
                      {doc.title || '無標題文件'}
                    </h2>

                    <div class="nui-card-subtitle">
                      {showFolderBadge && folderName && (
                        <span class="folder-tag" style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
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
                        style={{ display: 'flex', gap: '6px', marginTop: '8px' }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          class="nui-trash-restore-btn"
                          onClick={(e) => handleRestoreDoc(doc, e as any)}
                          style={{
                            flex: 1,
                            padding: '4px 8px',
                            fontSize: '11.5px',
                            fontWeight: 600,
                            color: '#10b981',
                            background: 'rgba(16, 185, 129, 0.12)',
                            border: '1px solid rgba(16, 185, 129, 0.28)',
                            borderRadius: '6px',
                            cursor: 'pointer',
                          }}
                          title="還原此文件至原資料夾"
                        >
                          還原
                        </button>
                        <button
                          type="button"
                          class="nui-trash-purge-btn"
                          onClick={(e) => handlePurgeDoc(doc, e as any)}
                          style={{
                            flex: 1,
                            padding: '4px 8px',
                            fontSize: '11.5px',
                            fontWeight: 600,
                            color: '#ef4444',
                            background: 'rgba(239, 68, 68, 0.1)',
                            border: '1px solid rgba(239, 68, 68, 0.25)',
                            borderRadius: '6px',
                            cursor: 'pointer',
                          }}
                          title="永久刪除此文件（無法復原）"
                        >
                          永久刪除
                        </button>
                      </div>
                    )}
                    {(doc.tags && doc.tags.length > 0) && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginTop: '6px' }}>
                        {doc.tags.map((t) => (
                          <span
                            key={t}
                            onClick={(e) => {
                              e.stopPropagation();
                              activeTag.value = t;
                              activeFolderId.value = `tag:${t}`;
                            }}
                            style={{
                              fontSize: '11px',
                              fontWeight: 600,
                              color: '#059669',
                              background: 'rgba(16, 185, 129, 0.1)',
                              padding: '1px 6px',
                              borderRadius: '6px',
                              cursor: 'pointer',
                            }}
                          >
                            #{t}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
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
                      <svg width="14" height="14" viewBox="0 0 24 24" fill={isStarred ? '#f59e0b' : 'none'} stroke={isStarred ? '#f59e0b' : 'currentColor'} stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                      </svg>
                    </button>
                  )}
                </div>
              );
            })}

            {/* 空白時的提示 */}
            {currentDocs.length === 0 && (
              <div class="nui-cards-empty-state">
                <div class="empty-icon" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: '#71717a' }}>
                  <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                    <line x1="16" y1="13" x2="8" y2="13" />
                    <line x1="16" y1="17" x2="8" y2="17" />
                  </svg>
                </div>
                <div class="empty-title">{isTrashView ? '垃圾桶目前為空' : '尚無文件'}</div>
                <div class="empty-subtitle">
                  {isTrashView
                    ? '已刪除的文件會保留在這裡 30 天，隨時可還原'
                    : '點擊左上方「+」即可立即新增文件並開始編輯'}
                </div>
              </div>
            )}
          </div>
          )}
        </div>
      </div>

    </div>
  );
}
