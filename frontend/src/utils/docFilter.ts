import { Block, DocSummary, Document } from '../types';
import { cleanCardTitle, isPlaceholderContent } from './cardDocHelper';
import { extractKanbanTextForAI } from './kanbanHelper';

export const AI_MAX_SUBDOC_DEPTH = 4;
export const AI_MAX_SUBDOCS_PER_DOC = 30;
export const AI_MAX_CONTEXT_CHARS = 120000;

export function truncateAIContextText(text: string, maxChars = AI_MAX_CONTEXT_CHARS): string {
  if (!text || text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n\n（…上下文超過長度上限，已自動截斷其餘內容…）`;
}

export interface ActiveTopLevelFilterOptions {
  referencedSubDocIds?: ReadonlySet<string> | null;
  cachedDocs?: Readonly<Record<string, Document>> | ReadonlyMap<string, Document> | null;
}

function lookupCachedDoc(
  id: string,
  cachedDocs?: Readonly<Record<string, Document>> | ReadonlyMap<string, Document> | null
): Document | undefined {
  if (!cachedDocs || !id) return undefined;
  if (cachedDocs instanceof Map) {
    return cachedDocs.get(id);
  }
  return (cachedDocs as Readonly<Record<string, Document>>)[id];
}

/**
 * 判斷單一區塊是否可攜帶子文檔（卡片、子頁面，或已轉換為具詳情頁的待辦任務）
 */
export function isSubDocCarrierBlock(blk?: Block | null): boolean {
  if (!blk) return false;
  const grp = blk.meta?.group;
  if (blk.type === 'card' || blk.type === 'page' || grp === 'card' || grp === 'page') {
    return true;
  }
  if (blk.type === 'todo') {
    const subId = typeof blk.meta?.subDocId === 'string' ? blk.meta.subDocId.trim() : '';
    return subId.length > 0;
  }
  return false;
}

/**
 * 提取單一文件區塊陣列中所有卡片 / 子頁面 / 任務詳情頁引用的有效 subDocId（去重並排除自身）
 */
export function extractSubDocIdsFromBlocks(
  blocks?: readonly Block[] | null,
  selfDocId?: string
): string[] {
  if (!Array.isArray(blocks) || blocks.length === 0) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const blk of blocks) {
    if (!isSubDocCarrierBlock(blk)) {
      continue;
    }
    const subId = typeof blk.meta?.subDocId === 'string' ? blk.meta.subDocId.trim() : '';
    if (!subId || (selfDocId && subId === selfDocId) || seen.has(subId)) {
      continue;
    }
    seen.add(subId);
    result.push(subId);
  }
  return result;
}

/**
 * 從一組文件實體中收集所有被引用的 subDocId 集合
 */
export function collectReferencedSubDocIds(
  docs: Iterable<Document | null | undefined>
): Set<string> {
  const result = new Set<string>();
  for (const doc of docs) {
    if (!doc?.blocks) continue;
    for (const subId of extractSubDocIdsFromBlocks(doc.blocks, doc.id)) {
      result.add(subId);
    }
  }
  return result;
}

/**
 * 統一判定單篇文件是否屬於「頂層活躍文件」：
 * 排除已軟刪除 (deletedAt > 0)、獨立任務 (isTask)、子頁/卡片 (isSubDoc || parentDocId) 以及被引用之 subDocId。
 */
export function isActiveTopLevelDoc(
  doc: DocSummary | Document | null | undefined,
  options?: ActiveTopLevelFilterOptions
): boolean {
  if (!doc || !doc.id) return false;
  if (doc.deletedAt && doc.deletedAt > 0) return false;
  if (doc.isTask) return false;
  if (doc.isSubDoc || Boolean(doc.parentDocId && doc.parentDocId.trim())) return false;
  if (options?.referencedSubDocIds?.has(doc.id)) return false;

  const cached = lookupCachedDoc(doc.id, options?.cachedDocs);
  if (cached) {
    if (cached.deletedAt && cached.deletedAt > 0) return false;
    if (cached.isTask) return false;
    if (cached.isSubDoc || Boolean(cached.parentDocId && cached.parentDocId.trim())) return false;
  }
  return true;
}

/**
 * 從 workspaceMeta.docMeta 篩選出全部「頂層活躍文件」
 */
export function getActiveTopLevelDocs(
  docMeta?: Record<string, DocSummary> | null,
  options?: ActiveTopLevelFilterOptions
): DocSummary[] {
  if (!docMeta) return [];
  return Object.values(docMeta).filter((d) => isActiveTopLevelDoc(d, options));
}

/**
 * 判定已軟刪除的文件是否應顯示於垃圾桶頂層清單與計數中（排除子頁／卡片 SubDoc）
 */
export function isVisibleTrashDoc(
  doc: DocSummary | Document | null | undefined,
  referencedSubDocIds?: ReadonlySet<string> | null
): boolean {
  if (!doc || !doc.id) return false;
  if (!doc.deletedAt || doc.deletedAt <= 0) return false;
  if (doc.isSubDoc || Boolean(doc.parentDocId && doc.parentDocId.trim())) return false;
  if (referencedSubDocIds?.has(doc.id)) return false;
  return true;
}

/**
 * 透過 docMeta 的 parentDocId 與已快取文件的 blocks.subDocId 雙向 BFS，找出目標文件的所有子孫 SubDoc IDs
 */
export function collectDescendantIdsInMeta(
  rootDocId: string,
  docMeta?: Record<string, DocSummary> | null,
  cachedDocs?: Readonly<Record<string, Document>> | ReadonlyMap<string, Document> | null
): string[] {
  if (!rootDocId) return [];
  const visited = new Set<string>([rootDocId]);
  const queue: string[] = [rootDocId];
  const result: string[] = [];

  while (queue.length > 0 && result.length < 500) {
    const currId = queue.shift()!;
    const cached = lookupCachedDoc(currId, cachedDocs);
    if (cached?.blocks) {
      for (const subId of extractSubDocIdsFromBlocks(cached.blocks, currId)) {
        if (!visited.has(subId)) {
          visited.add(subId);
          result.push(subId);
          queue.push(subId);
        }
      }
    }
    if (docMeta) {
      for (const summary of Object.values(docMeta)) {
        if (summary?.id && summary.parentDocId === currId && !visited.has(summary.id)) {
          visited.add(summary.id);
          result.push(summary.id);
          queue.push(summary.id);
        }
      }
    }
  }
  return result;
}

export interface ExtractDocTextForAIOptions {
  docMeta?: Record<string, DocSummary> | null;
  subDocsMap?: Readonly<Record<string, Document>> | ReadonlyMap<string, Document> | null;
  maxDepth?: number;
  maxSubDocs?: number;
  selfDocId?: string;
}

function extractTableLinesForAI(block: Block): string {
  const headers: string[] = Array.isArray(block.meta?.tableHeaders)
    ? block.meta!.tableHeaders
    : Array.isArray(block.meta?.tableData) && block.meta!.tableData.length > 0
    ? block.meta!.tableData[0]
    : [];
  const rows: string[][] = Array.isArray(block.meta?.tableRows)
    ? block.meta!.tableRows
    : Array.isArray(block.meta?.tableData) && block.meta!.tableData.length > 1
    ? block.meta!.tableData.slice(1)
    : Array.isArray((block.meta as any)?.rows)
    ? (block.meta as any).rows
    : [];
  const lines: string[] = [];
  if (headers.some(Boolean)) lines.push(headers.join(' | '));
  rows.forEach((r) => {
    if (Array.isArray(r) && r.some(Boolean)) lines.push(r.join(' | '));
  });
  return lines.join('\n');
}

function extractBlocksRecursiveForAI(
  blocks: readonly Block[],
  selfDocId: string,
  options: ExtractDocTextForAIOptions,
  depth: number,
  visited: Set<string>,
  budget: { remaining: number }
): string {
  const maxDepth = options.maxDepth ?? AI_MAX_SUBDOC_DEPTH;
  const lines: string[] = [];

  for (const b of blocks || []) {
    if (!b) continue;
    if (b.type === 'table') {
      const tableText = extractTableLinesForAI(b);
      if (tableText) lines.push(tableText);
      continue;
    }

    if (b.type === 'kanban') {
      const kanbanText = extractKanbanTextForAI(b);
      if (kanbanText) lines.push(kanbanText);
      continue;
    }

    const grp = b.meta?.group;
    const isCardOrPage = isSubDocCarrierBlock(b);
    if (isCardOrPage) {
      const subId = typeof b.meta?.subDocId === 'string' ? b.meta.subDocId.trim() : '';
      const subMeta = subId && options.docMeta ? options.docMeta[subId] : undefined;
      const isSubDeleted = Boolean(subMeta?.deletedAt && subMeta.deletedAt > 0);
      const cachedSub =
        subId && !isSubDeleted && subId !== selfDocId && !visited.has(subId) && depth < maxDepth && budget.remaining > 0
          ? lookupCachedDoc(subId, options.subDocsMap)
          : undefined;
      const activeSubDoc = cachedSub && !(cachedSub.deletedAt && cachedSub.deletedAt > 0) ? cachedSub : undefined;

      const rawTitle =
        (activeSubDoc?.title && cleanCardTitle(activeSubDoc.title) !== '無標題' ? activeSubDoc.title : '') ||
        (subMeta && !isSubDeleted && cleanCardTitle(subMeta.title) !== '無標題' ? subMeta.title : '') ||
        b.meta?.cardTitle ||
        b.content;
      const cardTitle = cleanCardTitle(rawTitle);
      const label =
        b.type === 'todo'
          ? `任務詳情(${b.meta?.checked ? '已完成' : '待辦'})`
          : b.type === 'page' || grp === 'page'
          ? '子頁面'
          : '卡片';

      let subBody = '';
      if (activeSubDoc) {
        visited.add(subId);
        budget.remaining -= 1;
        subBody = extractBlocksRecursiveForAI(
          activeSubDoc.blocks || [],
          activeSubDoc.id,
          options,
          depth + 1,
          visited,
          budget
        );
      }

      if (subBody.trim()) {
        const displayTitle = cardTitle !== '無標題' ? cardTitle : label;
        lines.push(`[${label}] ${displayTitle}`);
        for (const subLine of subBody.split('\n')) {
          if (subLine.trim()) {
            lines.push(`  > ${subLine}`);
          }
        }
      } else if (cardTitle !== '無標題') {
        const rawExcerpt = b.meta?.cardExcerpt || '';
        const excerpt = rawExcerpt && !isPlaceholderContent(rawExcerpt) ? ` (${rawExcerpt})` : '';
        lines.push(`[${label}] ${cardTitle}${excerpt}`);
      }
      continue;
    }

    if (b.content && b.content.trim()) {
      lines.push(b.content);
    }
  }

  return lines.join('\n');
}

/**
 * 將文件的 Block 陣列萃取為純文字供 AI 完整閱讀，並遞迴附掛嵌入的活躍卡片／子頁面內文（不增加頂層文件篇數）。
 */
export function extractDocTextForAI(
  docOrBlocks: Document | readonly Block[] | null | undefined,
  options: ExtractDocTextForAIOptions = {}
): string {
  if (!docOrBlocks) return '';
  const blocks = Array.isArray(docOrBlocks) ? docOrBlocks : (docOrBlocks as Document).blocks || [];
  const selfDocId = Array.isArray(docOrBlocks)
    ? options.selfDocId || ''
    : (docOrBlocks as Document).id || options.selfDocId || '';
  const visited = new Set<string>();
  if (selfDocId) visited.add(selfDocId);
  const budget = { remaining: options.maxSubDocs ?? AI_MAX_SUBDOCS_PER_DOC };
  return extractBlocksRecursiveForAI(blocks, selfDocId, options, 0, visited, budget);
}
