import { signal } from '@preact/signals';
import { Document, WorkspaceMeta, GraphData, MindmapNode, DocSummary, DocSnapshot, Folder } from '../types';
import { LocalDocStore } from '../services/idb';
import { ApiService } from '../services/api';
import { currentWorkspaceId, token } from './auth';
import { cleanCardTitle } from '../utils/cardDocHelper';
import { collectDescendantIdsInMeta, extractSubDocIdsFromBlocks } from '../utils/docFilter';

export const WORKSPACE_SYNC_CHANNEL_NAME = 'nraft_workspace_sync';
export const WORKSPACE_TAB_INSTANCE_ID = `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export function normalizeFolderId(folderId?: string | null): string {
  if (!folderId) return '';
  const trimmed = folderId.trim();
  if (!trimmed || trimmed === 'folder-root' || trimmed === 'root') return '';
  return trimmed;
}

// 單調遞增的工作區快取世代計數器，用於防止切換工作區／登出後飛行中請求回寫污染新工作區快取
let workspaceCacheEpoch = 0;

// 單調遞增的資料夾異動序號，用於防止 in-flight 的 saveDoc / getMeta 舊回應倒蓋剛剛完成的本地移動或刪除資料夾
let workspaceFolderMutationSeq = 0;
const docFolderMutationSeqMap = new Map<string, number>();

// 單調遞增的文件內容/標題編輯序號，用於防止 in-flight 的舊 saveDoc 伺服器回應倒蓋使用者正在輸入的標題與內文
const docContentMutationSeqMap = new Map<string, number>();

export function getWorkspaceFolderMutationSeq(): number {
  return workspaceFolderMutationSeq;
}

export function getDocFolderMutationSeq(docId: string): number {
  return docFolderMutationSeqMap.get(docId) || 0;
}

export function getDocContentMutationSeq(docId: string): number {
  return docContentMutationSeqMap.get(docId) || 0;
}

export function bumpDocContentMutationSeq(docId: string): number {
  if (!docId) return 0;
  const next = (docContentMutationSeqMap.get(docId) || 0) + 1;
  docContentMutationSeqMap.set(docId, next);
  return next;
}

export function bumpDocFolderMutationSeq(docIds?: Iterable<string>): number {
  workspaceFolderMutationSeq += 1;
  if (docIds) {
    for (const id of docIds) {
      if (id) {
        docFolderMutationSeqMap.set(id, workspaceFolderMutationSeq);
      }
    }
  }
  return workspaceFolderMutationSeq;
}

export function broadcastWorkspaceSyncEvent(payload: Record<string, any>): void {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
  try {
    const ch = new BroadcastChannel(WORKSPACE_SYNC_CHANNEL_NAME);
    ch.postMessage({
      ...payload,
      senderId: WORKSPACE_TAB_INSTANCE_ID,
      timestamp: Date.now(),
    });
    ch.close();
  } catch {
    // 忽略不支援 BroadcastChannel 的環境
  }
}

export interface BreadcrumbItem {
  id: string;
  title: string;
}

export const workspaceMeta = signal<WorkspaceMeta | null>(null);
export const currentDoc = signal<Document | null>(null);
export const currentDocRole = signal<'owner' | 'editor' | 'viewer'>('owner');
export const currentBacklinks = signal<DocSummary[]>([]);
export const sharedDocsCache = signal<Record<string, Document>>({});
export const knownSubDocIds = signal<Set<string>>(new Set());
export const graphData = signal<GraphData>({ nodes: [], links: [], backlinks: {} });
export const mindmapData = signal<MindmapNode | null>(null);
export const isSaving = signal<boolean>(false);
export const isSyncing = signal<boolean>(false);
export const lastSavedAt = signal<number | null>(null);

// Nraft 平滑鑽入導航與麵包屑路徑 (Breadcrumb path)
export const docBreadcrumbs = signal<BreadcrumbItem[]>([]);

// 短暫標記由「卡片/頁面鑽入」或「麵包屑回跳」觸發的預期目標，讓 loadDoc 區別於一般切換入口
let pendingBreadcrumbNavTarget: { targetDocId: string; timestamp: number } | null = null;

export function markBreadcrumbNavTarget(targetDocId: string): void {
  if (!targetDocId) return;
  pendingBreadcrumbNavTarget = { targetDocId, timestamp: Date.now() };
}

export function consumeBreadcrumbNavTarget(docId: string): boolean {
  if (!pendingBreadcrumbNavTarget) return false;
  const isMatch =
    pendingBreadcrumbNavTarget.targetDocId === docId &&
    Date.now() - pendingBreadcrumbNavTarget.timestamp < 5000;
  pendingBreadcrumbNavTarget = null;
  return isMatch;
}

export function clearBreadcrumbNavTarget(): void {
  pendingBreadcrumbNavTarget = null;
}

function resolveBreadcrumbTitle(
  id: string,
  fallbackTitle?: string,
  docMeta?: Record<string, DocSummary>
): string {
  const metaTitle = docMeta?.[id]?.title?.trim();
  if (metaTitle && metaTitle !== '未命名筆記') return metaTitle;
  const raw = fallbackTitle?.trim();
  if (raw && raw !== '未命名筆記') return raw;
  return '無標題';
}

/**
 * 清洗與去重麵包屑路徑：
 * - 若 excludeDocId（例如當前正要進入或已在的文檔）出現在路徑中，直接截斷至該位置之前，防止回到祖先頁後疊加自身
 * - 依序以 id 去重，確保任何階層 id 最多出現一次
 */
export function dedupeBreadcrumbs(
  crumbs: BreadcrumbItem[],
  excludeDocId?: string,
  docMeta?: Record<string, DocSummary>
): BreadcrumbItem[] {
  if (!Array.isArray(crumbs) || crumbs.length === 0) return [];
  const cutIdx = excludeDocId ? crumbs.findIndex((c) => c && c.id === excludeDocId) : -1;
  const bounded = cutIdx >= 0 ? crumbs.slice(0, cutIdx) : crumbs;

  const seen = new Set<string>();
  const result: BreadcrumbItem[] = [];
  for (const crumb of bounded) {
    if (!crumb || !crumb.id) continue;
    if (excludeDocId && crumb.id === excludeDocId) continue;
    if (seen.has(crumb.id)) continue;
    seen.add(crumb.id);
    result.push({
      id: crumb.id,
      title: resolveBreadcrumbTitle(crumb.id, crumb.title, docMeta),
    });
  }
  return result;
}

/**
 * 依據文檔真實 parentDocId 關聯由下往上重建無環、不重複的祖先麵包屑鏈
 */
export function buildAncestryBreadcrumbs(
  targetDocId: string,
  docMeta?: Record<string, DocSummary>,
  targetDoc?: Pick<Document, 'id' | 'parentDocId'> | null
): BreadcrumbItem[] {
  if (!targetDocId) return [];
  const metaMap = docMeta || {};
  const chain: BreadcrumbItem[] = [];
  const visited = new Set<string>([targetDocId]);

  let currentParentId = targetDoc?.parentDocId || metaMap[targetDocId]?.parentDocId || '';
  let steps = 0;
  while (currentParentId && !visited.has(currentParentId) && steps < 32) {
    visited.add(currentParentId);
    const parentMeta = metaMap[currentParentId];
    if (!parentMeta || (parentMeta.deletedAt && parentMeta.deletedAt > 0)) {
      break;
    }
    chain.unshift({
      id: currentParentId,
      title: resolveBreadcrumbTitle(currentParentId, parentMeta.title, metaMap),
    });
    currentParentId = parentMeta.parentDocId || '';
    steps += 1;
  }
  return chain;
}

// 文件版本歷史快照狀態
export const docSnapshots = signal<DocSnapshot[]>([]);
export const previewSnapshot = signal<DocSnapshot | null>(null);

/**
 * 同步卡片/頁面 Proxy 區塊與子文檔 (subDoc) 實體標題，確保雙向同步一致
 */
export async function syncSubDocTitle(subDocId: string, newTitle: string): Promise<void> {
  if (!subDocId) return;
  const cleaned = cleanCardTitle(newTitle);
  const targetTitle = cleaned === '無標題' ? '' : cleaned;
  const epoch = workspaceCacheEpoch;
  const capturedWsId = currentWorkspaceId.value;
  const wsId = capturedWsId || 'ws-default';

  // 1. 同步更新 workspaceMeta 中的文檔摘要
  if (workspaceMeta.value?.docMeta?.[subDocId]) {
    const prev = workspaceMeta.value.docMeta[subDocId];
    if (prev.title !== targetTitle) {
      workspaceMeta.value = {
        ...workspaceMeta.value,
        docMeta: {
          ...workspaceMeta.value.docMeta,
          [subDocId]: {
            ...prev,
            title: targetTitle,
          },
        },
      };
    }
  }

  // 2. 比對記憶體快取 sharedDocsCache 與本地 IndexedDB，擇 updatedAt 較新者為基底避免舊快取覆蓋新內容
  try {
    const initialMemDoc = sharedDocsCache.value[subDocId];
    const idbDoc = await LocalDocStore.getDoc(subDocId).catch(() => undefined);
    if (epoch !== workspaceCacheEpoch || currentWorkspaceId.value !== capturedWsId) {
      return;
    }

    const latestMemDoc = sharedDocsCache.value[subDocId] || initialMemDoc;
    let baseDoc: Document | undefined;
    if (latestMemDoc && idbDoc) {
      const memTs = typeof latestMemDoc.updatedAt === 'number' ? latestMemDoc.updatedAt : 0;
      const idbTs = typeof idbDoc.updatedAt === 'number' ? idbDoc.updatedAt : 0;
      baseDoc = memTs >= idbTs ? latestMemDoc : idbDoc;
    } else {
      baseDoc = latestMemDoc || idbDoc;
    }

    if (!baseDoc) {
      // 兩者皆無快取時，僅在有工作區 ID 下先從後端拉取完整文檔再更新，絕不以空白內容覆蓋後端
      if (!wsId) return;
      const res = await ApiService.getDoc(wsId, subDocId).catch(() => null);
      if (epoch !== workspaceCacheEpoch || currentWorkspaceId.value !== capturedWsId) {
        return;
      }
      if (!res?.document || !res.document.id) {
        return;
      }
      baseDoc = res.document;
    }

    if (baseDoc.title !== targetTitle) {
      const updatedDoc: Document = {
        ...baseDoc,
        title: targetTitle,
        updatedAt: Math.max(Date.now(), (baseDoc.updatedAt || 0) + 1),
      };
      await LocalDocStore.putDoc(updatedDoc);
      if (epoch !== workspaceCacheEpoch || currentWorkspaceId.value !== capturedWsId) {
        return;
      }
      upsertSharedDoc(updatedDoc);
      await ApiService.saveDoc(updatedDoc.workspaceId || wsId, updatedDoc).catch(() => {});
    } else if (!latestMemDoc || latestMemDoc.title !== targetTitle) {
      upsertSharedDoc(baseDoc);
    }
  } catch (err) {
    console.warn('[syncSubDocTitle] 同步子文檔標題失敗:', err);
  }
}

export function resetWorkspaceDocCaches(): void {
  workspaceCacheEpoch += 1;
  sharedDocsCache.value = {};
  knownSubDocIds.value = new Set();
  inFlightSubDocLoads.clear();
  workspaceFolderMutationSeq += 1;
  docFolderMutationSeqMap.clear();
  docContentMutationSeqMap.clear();
}

export function registerKnownSubDocIdsFromDocs(docs?: Iterable<Document | null | undefined> | null): void {
  if (!docs) return;
  const curr = knownSubDocIds.value;
  let next: Set<string> | null = null;
  for (const doc of docs) {
    if (!doc?.blocks) continue;
    for (const subId of extractSubDocIdsFromBlocks(doc.blocks, doc.id)) {
      if (!curr.has(subId) && !(next && next.has(subId))) {
        if (!next) next = new Set(curr);
        next.add(subId);
      }
    }
  }
  if (next) {
    knownSubDocIds.value = next;
  }
}

export function upsertSharedDoc(doc?: Document | null): void {
  if (!doc?.id) return;
  sharedDocsCache.value = {
    ...sharedDocsCache.value,
    [doc.id]: doc,
  };
  registerKnownSubDocIdsFromDocs([doc]);
}

export function removeSharedDocs(docIds?: Iterable<string> | null): void {
  if (!docIds) return;
  const idsToRemove = Array.from(docIds).filter(Boolean);
  if (idsToRemove.length === 0) return;

  const prev = sharedDocsCache.value;
  let cacheChanged = false;
  const next = { ...prev };
  for (const id of idsToRemove) {
    if (id in next) {
      delete next[id];
      cacheChanged = true;
    }
  }
  if (cacheChanged) {
    sharedDocsCache.value = next;
  }
}

export function mergeSharedDocs(docs?: Record<string, Document> | Document[] | null): void {
  if (!docs) return;
  const entries = Array.isArray(docs)
    ? docs.filter((d): d is Document => !!d?.id).map((d) => [d.id, d] as const)
    : Object.entries(docs).filter(([id, d]) => !!id && !!d?.id);
  if (entries.length === 0) return;

  const next = { ...sharedDocsCache.value };
  const addedDocs: Document[] = [];
  for (const [id, d] of entries) {
    next[id] = d;
    addedDocs.push(d);
    LocalDocStore.putDoc(d).catch(() => {});
  }
  sharedDocsCache.value = next;
  registerKnownSubDocIdsFromDocs(addedDocs);
}

const inFlightSubDocLoads = new Map<string, Promise<Document | null>>();

/**
 * 統一抓取並快取關聯卡片 / 子頁面文檔（兼顧已登入工作區與未登入公開分享訪客）
 */
export function ensureSubDocLoaded(subDocId: string, wsIdHint?: string): Promise<Document | null> {
  if (!subDocId) return Promise.resolve(null);
  const existing = sharedDocsCache.value[subDocId];
  if (existing && Array.isArray(existing.blocks)) {
    return Promise.resolve(existing);
  }
  const inflight = inFlightSubDocLoads.get(subDocId);
  if (inflight) return inflight;

  const epoch = workspaceCacheEpoch;
  const capturedWsId = currentWorkspaceId.value;
  const isCacheSessionValid = () =>
    epoch === workspaceCacheEpoch && currentWorkspaceId.value === capturedWsId;

  let task: Promise<Document | null> | null = null;
  task = (async (): Promise<Document | null> => {
    try {
      const cached = await LocalDocStore.getDoc(subDocId).catch(() => undefined);
      if (!isCacheSessionValid()) {
        return null;
      }
      if (cached && Array.isArray(cached.blocks)) {
        upsertSharedDoc(cached);
        return cached;
      }

      const wsId = wsIdHint || capturedWsId || localStorage.getItem('nraft_ws') || 'default';
      if (token.value) {
        try {
          const res = await ApiService.getDoc(wsId, subDocId);
          if (!isCacheSessionValid()) {
            return null;
          }
          if (res?.document) {
            upsertSharedDoc(res.document);
            LocalDocStore.putDoc(res.document).catch(() => {});
            return res.document;
          }
        } catch {
          // 跨空間或無工作區權限時降級走公開分享端點
        }
      }

      if (!isCacheSessionValid()) {
        return null;
      }
      const pub = await ApiService.getPublicDoc(subDocId);
      if (!isCacheSessionValid()) {
        return null;
      }
      if (pub?.subDocs) {
        mergeSharedDocs(pub.subDocs);
      }
      if (pub?.document) {
        upsertSharedDoc(pub.document);
        LocalDocStore.putDoc(pub.document).catch(() => {});
        return pub.document;
      }
    } catch {
      // 忽略無權限或尚未建立的子文檔錯誤
    } finally {
      if (inFlightSubDocLoads.get(subDocId) === task) {
        inFlightSubDocLoads.delete(subDocId);
      }
    }
    return null;
  })();

  inFlightSubDocLoads.set(subDocId, task);
  return task;
}

/**
 * 統一的本地文件移動同步 Helper：
 * 原子同步更新 workspaceMeta、currentDoc.value、sharedDocsCache、LocalDocStore（含所有子孫 SubDocs），
 * 並透過 BroadcastChannel 通知同瀏覽器其他分頁更新，杜絕快取分裂腦與舊 folderId 回寫。
 */
export async function applyLocalDocMove(params: {
  docId: string;
  sourceWorkspaceId: string;
  targetWorkspaceId: string;
  targetFolderId: string;
  movedDoc?: Document | null;
  movedSubDocIds?: string[];
  updatedAt?: number;
  onCloseTab?: (tabId: string) => void;
  broadcast?: boolean;
}): Promise<string[]> {
  const {
    docId,
    sourceWorkspaceId,
    targetWorkspaceId,
    movedDoc,
    movedSubDocIds,
    onCloseTab,
    broadcast = true,
  } = params;
  if (!docId) return [];

  const normalizedTarget = normalizeFolderId(params.targetFolderId);
  const effectiveWsId = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || sourceWorkspaceId;
  const metaMap = workspaceMeta.value?.docMeta || {};

  const descendantSet = new Set<string>(Array.isArray(movedSubDocIds) ? movedSubDocIds.filter(Boolean) : []);
  const combinedCache: Record<string, Document> = { ...sharedDocsCache.value };
  if (movedDoc?.id) combinedCache[movedDoc.id] = movedDoc;
  if (currentDoc.value?.id) combinedCache[currentDoc.value.id] = currentDoc.value;
  for (const subId of collectDescendantIdsInMeta(docId, metaMap, combinedCache)) {
    descendantSet.add(subId);
  }
  const allMovedIds = [docId, ...Array.from(descendantSet)];
  bumpDocFolderMutationSeq(allMovedIds);
  const nowTs = params.updatedAt || movedDoc?.updatedAt || Date.now();
  const isCrossWorkspaceOut = Boolean(targetWorkspaceId && sourceWorkspaceId && targetWorkspaceId !== sourceWorkspaceId && sourceWorkspaceId === effectiveWsId);

  if (isCrossWorkspaceOut) {
    if (workspaceMeta.value) {
      const nextDocMeta = { ...(workspaceMeta.value.docMeta || {}) };
      for (const id of allMovedIds) {
        delete nextDocMeta[id];
      }
      workspaceMeta.value = {
        ...workspaceMeta.value,
        docMeta: nextDocMeta,
      };
    }
    removeSharedDocs(allMovedIds);
    await Promise.allSettled(allMovedIds.map((id) => LocalDocStore.deleteDoc(id)));
    if (onCloseTab) {
      for (const id of allMovedIds) {
        onCloseTab(`tab-doc-${id}`);
      }
    }
    if (currentDoc.value && allMovedIds.includes(currentDoc.value.id)) {
      currentDoc.value = null;
    }
  } else if (!targetWorkspaceId || targetWorkspaceId === effectiveWsId) {
    // 同工作區移動：同步更新 workspaceMeta、currentDoc、sharedDocsCache 與 LocalDocStore
    if (workspaceMeta.value?.docMeta) {
      const nextDocMeta = { ...workspaceMeta.value.docMeta };
      let metaChanged = false;
      for (const id of allMovedIds) {
        if (nextDocMeta[id]) {
          nextDocMeta[id] = {
            ...nextDocMeta[id],
            folderId: normalizedTarget,
            updatedAt: Math.max(nextDocMeta[id].updatedAt || 0, nowTs),
          };
          metaChanged = true;
        }
      }
      if (metaChanged) {
        workspaceMeta.value = {
          ...workspaceMeta.value,
          docMeta: nextDocMeta,
        };
      }
    }

    if (currentDoc.value && allMovedIds.includes(currentDoc.value.id)) {
      if (normalizeFolderId(currentDoc.value.folderId) !== normalizedTarget || currentDoc.value.folderId !== normalizedTarget) {
        currentDoc.value = {
          ...currentDoc.value,
          folderId: normalizedTarget,
        };
      }
    }

    const prevCache = sharedDocsCache.value;
    let cacheChanged = false;
    const nextCache = { ...prevCache };
    for (const id of allMovedIds) {
      if (nextCache[id]) {
        nextCache[id] = {
          ...nextCache[id],
          folderId: normalizedTarget,
          updatedAt: Math.max(nextCache[id].updatedAt || 0, nowTs),
        };
        cacheChanged = true;
      } else if (id === docId && movedDoc?.id) {
        nextCache[id] = {
          ...movedDoc,
          folderId: normalizedTarget,
        };
        cacheChanged = true;
      }
    }
    if (cacheChanged) {
      sharedDocsCache.value = nextCache;
    }

    await Promise.allSettled(
      allMovedIds.map(async (id) => {
        const cached = await LocalDocStore.getDoc(id).catch(() => null);
        if (cached) {
          await LocalDocStore.putDoc({
            ...cached,
            folderId: normalizedTarget,
            updatedAt: Math.max(cached.updatedAt || 0, nowTs),
          });
        } else if (id === docId && movedDoc?.id) {
          await LocalDocStore.putDoc({
            ...movedDoc,
            folderId: normalizedTarget,
          });
        }
      })
    );
  }

  if (broadcast) {
    broadcastWorkspaceSyncEvent({
      type: 'DOC_MOVED',
      wsId: sourceWorkspaceId || effectiveWsId,
      targetWsId: targetWorkspaceId || effectiveWsId,
      docId,
      targetFolderId: normalizedTarget,
      movedSubDocIds: Array.from(descendantSet),
      updatedAt: nowTs,
    });
  }

  return allMovedIds;
}

/**
 * 統一的本地文件排序／跨資料夾拖放同步 Helper
 */
export async function applyLocalDocsReorder(params: {
  workspaceId: string;
  orderedDocIds: string[];
  targetFolderId: string;
  broadcast?: boolean;
}): Promise<void> {
  const { workspaceId, orderedDocIds, broadcast = true } = params;
  if (!Array.isArray(orderedDocIds) || orderedDocIds.length === 0) return;

  const normalizedTarget = normalizeFolderId(params.targetFolderId);
  const metaMap = workspaceMeta.value?.docMeta || {};
  const combinedCache: Record<string, Document> = { ...sharedDocsCache.value };
  if (currentDoc.value?.id) combinedCache[currentDoc.value.id] = currentDoc.value;

  const orderByDocId = new Map<string, number>();
  const allAffectedIds = new Set<string>();
  orderedDocIds.forEach((id, idx) => {
    orderByDocId.set(id, idx + 1);
    allAffectedIds.add(id);
    for (const subId of collectDescendantIdsInMeta(id, metaMap, combinedCache)) {
      allAffectedIds.add(subId);
    }
  });
  bumpDocFolderMutationSeq(allAffectedIds);

  if (workspaceMeta.value?.docMeta) {
    const nextDocMeta = { ...workspaceMeta.value.docMeta };
    let changed = false;
    for (const id of allAffectedIds) {
      if (nextDocMeta[id]) {
        const nextOrder = orderByDocId.has(id) ? orderByDocId.get(id)! : nextDocMeta[id].order;
        nextDocMeta[id] = {
          ...nextDocMeta[id],
          folderId: normalizedTarget,
          order: nextOrder,
        };
        changed = true;
      }
    }
    if (changed) {
      workspaceMeta.value = {
        ...workspaceMeta.value,
        docMeta: nextDocMeta,
      };
    }
  }

  if (currentDoc.value && allAffectedIds.has(currentDoc.value.id)) {
    const nextOrder = orderByDocId.has(currentDoc.value.id)
      ? orderByDocId.get(currentDoc.value.id)!
      : currentDoc.value.order;
    currentDoc.value = {
      ...currentDoc.value,
      folderId: normalizedTarget,
      order: nextOrder,
    };
  }

  const nextCache = { ...sharedDocsCache.value };
  let cacheChanged = false;
  for (const id of allAffectedIds) {
    if (nextCache[id]) {
      const nextOrder = orderByDocId.has(id) ? orderByDocId.get(id)! : nextCache[id].order;
      nextCache[id] = {
        ...nextCache[id],
        folderId: normalizedTarget,
        order: nextOrder,
      };
      cacheChanged = true;
    }
  }
  if (cacheChanged) {
    sharedDocsCache.value = nextCache;
  }

  await Promise.allSettled(
    Array.from(allAffectedIds).map(async (id) => {
      const cached = await LocalDocStore.getDoc(id).catch(() => null);
      if (cached) {
        const nextOrder = orderByDocId.has(id) ? orderByDocId.get(id)! : cached.order;
        if (cached.folderId !== normalizedTarget || cached.order !== nextOrder) {
          await LocalDocStore.putDoc({
            ...cached,
            folderId: normalizedTarget,
            order: nextOrder,
          });
        }
      }
    })
  );

  if (broadcast) {
    broadcastWorkspaceSyncEvent({
      type: 'DOC_REORDERED',
      wsId: workspaceId,
      orderedDocIds,
      targetFolderId: normalizedTarget,
    });
  }
}

/**
 * 統一的本地資料夾新增同步 Helper：將資料夾寫入 workspaceMeta 並廣播至其他分頁。
 */
export function applyLocalFolderCreate(
  folder: Folder,
  workspaceId: string,
  broadcast = true
): void {
  if (!folder?.id) return;
  if (workspaceMeta.value) {
    const existingFolders = Array.isArray(workspaceMeta.value.folders) ? workspaceMeta.value.folders : [];
    const exists = existingFolders.some((f) => f.id === folder.id);
    workspaceMeta.value = {
      ...workspaceMeta.value,
      folders: exists
        ? existingFolders.map((f) => (f.id === folder.id ? { ...f, ...folder } : f))
        : [...existingFolders, folder],
    };
  }
  if (broadcast) {
    broadcastWorkspaceSyncEvent({
      type: 'FOLDER_CREATED',
      wsId: workspaceId,
      folder,
    });
  }
}

/**
 * 統一的本地資料夾更新同步 Helper（重命名、移動父層、圖示/顏色、排序）：
 * 同步更新 workspaceMeta.folders 並廣播至其他分頁。
 */
export function applyLocalFolderUpdate(
  updatedFolder: Folder,
  workspaceId: string,
  broadcast = true
): void {
  if (!updatedFolder?.id) return;
  if (workspaceMeta.value) {
    const existingFolders = Array.isArray(workspaceMeta.value.folders) ? workspaceMeta.value.folders : [];
    const found = existingFolders.some((f) => f.id === updatedFolder.id);
    workspaceMeta.value = {
      ...workspaceMeta.value,
      folders: found
        ? existingFolders.map((f) => (f.id === updatedFolder.id ? { ...f, ...updatedFolder } : f))
        : [...existingFolders, updatedFolder],
    };
  }
  if (broadcast) {
    broadcastWorkspaceSyncEvent({
      type: 'FOLDER_UPDATED',
      wsId: workspaceId,
      folder: updatedFolder,
    });
  }
}

/**
 * 統一的本地資料夾刪除同步 Helper：
 * - mode='move_to_root' (預設)：清理 workspaceMeta、currentDoc、sharedDocsCache 與 LocalDocStore 中所有指向被刪資料夾的 folderId。
 * - mode='trash_docs'：連同資料夾樹內所有文件級聯標記軟刪除 (deletedAt)，清理快取並關閉分頁，最後廣播至其他分頁。
 */
export async function applyLocalFolderDelete(
  folderId: string,
  workspaceId: string,
  broadcast = true,
  options?: {
    mode?: 'move_to_root' | 'trash_docs';
    deletedFolderIds?: string[];
    trashedDocIds?: string[];
    onCloseTab?: (tabId: string) => void;
  }
): Promise<void> {
  if (!folderId) return;

  const mode = options?.mode === 'trash_docs' ? 'trash_docs' : 'move_to_root';
  const deletedFolderIds =
    Array.isArray(options?.deletedFolderIds) && options.deletedFolderIds.length > 0
      ? Array.from(new Set(options.deletedFolderIds.filter(Boolean)))
      : [folderId];
  const deletedFolderSet = new Set<string>(deletedFolderIds);
  const trashedDocIds =
    mode === 'trash_docs' && Array.isArray(options?.trashedDocIds)
      ? Array.from(new Set(options.trashedDocIds.filter(Boolean)))
      : [];
  const trashedSet = new Set<string>(trashedDocIds);

  const affectedDocIds: string[] = [...trashedDocIds];
  const nowSec = Math.floor(Date.now() / 1000);

  if (workspaceMeta.value) {
    const existingFolders = Array.isArray(workspaceMeta.value.folders) ? workspaceMeta.value.folders : [];
    const nextDocMeta = { ...(workspaceMeta.value.docMeta || {}) };
    for (const dId of Object.keys(nextDocMeta)) {
      const entry = nextDocMeta[dId];
      if (!entry) continue;
      if (trashedSet.has(dId)) {
        nextDocMeta[dId] = {
          ...entry,
          deletedAt: entry.deletedAt && entry.deletedAt > 0 ? entry.deletedAt : nowSec,
          isPublic: false,
        };
      } else if (entry.folderId && deletedFolderSet.has(entry.folderId)) {
        nextDocMeta[dId] = { ...entry, folderId: '' };
        affectedDocIds.push(dId);
      }
    }
    workspaceMeta.value = {
      ...workspaceMeta.value,
      folders: existingFolders
        .filter((f) => !deletedFolderSet.has(f.id))
        .map((f) => (f.parentId && deletedFolderSet.has(f.parentId) ? { ...f, parentId: '' } : f)),
      docMeta: nextDocMeta,
    };
  }
  bumpDocFolderMutationSeq(affectedDocIds);

  if (currentDoc.value) {
    if (trashedSet.has(currentDoc.value.id)) {
      currentDoc.value = null;
      currentBacklinks.value = [];
    } else if (currentDoc.value.folderId && deletedFolderSet.has(currentDoc.value.folderId)) {
      currentDoc.value = {
        ...currentDoc.value,
        folderId: '',
      };
    }
  }

  if (trashedDocIds.length > 0) {
    removeSharedDocs(trashedDocIds);
    if (options?.onCloseTab) {
      for (const id of trashedDocIds) {
        options.onCloseTab(`tab-doc-${id}`);
      }
    }
  }

  const nextCache = { ...sharedDocsCache.value };
  let cacheChanged = false;
  for (const [id, doc] of Object.entries(nextCache)) {
    if (doc && doc.folderId && deletedFolderSet.has(doc.folderId)) {
      nextCache[id] = { ...doc, folderId: '' };
      cacheChanged = true;
    }
  }
  if (cacheChanged) {
    sharedDocsCache.value = nextCache;
  }

  try {
    if (trashedDocIds.length > 0) {
      await Promise.allSettled(trashedDocIds.map((id) => LocalDocStore.deleteDoc(id)));
    }
    const allCached = await LocalDocStore.getAllDocs();
    const toUpdate = allCached.filter(
      (d) =>
        d &&
        !trashedSet.has(d.id) &&
        d.folderId &&
        deletedFolderSet.has(d.folderId) &&
        (!d.workspaceId || !workspaceId || d.workspaceId === workspaceId)
    );
    await Promise.allSettled(
      toUpdate.map((d) => LocalDocStore.putDoc({ ...d, folderId: '' }))
    );
  } catch {
    // ignore IDB errors
  }

  if (broadcast) {
    broadcastWorkspaceSyncEvent({
      type: 'FOLDER_DELETED',
      wsId: workspaceId,
      folderId,
      mode,
      deletedFolderIds,
      trashedDocIds,
    });
  }
}

