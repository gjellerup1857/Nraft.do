import { Block } from '../types';

export const MAX_CARDS_PER_ROW = 3;

export interface BlockRowRange {
  start: number;
  end: number;
  rowGroupId?: string;
}

export type EditorRenderUnit =
  | {
      kind: 'block';
      block: Block;
      index: number;
    }
  | {
      kind: 'card-row';
      rowGroupId?: string;
      items: Array<{ block: Block; index: number }>;
    };

export type BlockDropPosition = 'before' | 'after' | 'left' | 'right';

export function isCardOrPageBlock(block?: Block | null): boolean {
  if (!block) return false;
  return block.type === 'card' || block.type === 'page' || block.meta?.group === 'card';
}

function createRowGroupId(): string {
  return 'row-' + Math.random().toString(36).substring(2, 9);
}

function stripRowGroupId(block: Block): Block {
  if (!block.meta || block.meta.rowGroupId === undefined) return block;
  const { rowGroupId: _removed, ...restMeta } = block.meta;
  return {
    ...block,
    meta: restMeta,
  };
}

function withRowGroupId(block: Block, rowGroupId?: string): Block {
  if (!rowGroupId) return stripRowGroupId(block);
  if (block.meta?.rowGroupId === rowGroupId) return block;
  return {
    ...block,
    meta: {
      ...(block.meta || {}),
      rowGroupId,
    },
  };
}

/**
 * 規範化所有區塊的水平並排群組 (rowGroupId)：
 * 1. 僅 card / page 可具備 rowGroupId，其餘區塊自動清除。
 * 2. 同一個 rowGroupId 必須在 blocks 中連續相鄰且 indent 一致。
 * 3. 每組上限嚴格限制為 MAX_CARDS_PER_ROW (3)，超過自動切割為下一組。
 * 4. 群組內僅剩 1 個元素時，自動移除孤單的 rowGroupId，恢復為普通單欄卡片/頁面。
 */
export function normalizeBlockRows(blocks: Block[]): Block[] {
  if (!blocks || blocks.length === 0) return [];

  const result: Block[] = blocks.map((b) => (isCardOrPageBlock(b) ? b : stripRowGroupId(b)));
  const usedIds = new Set<string>();

  let i = 0;
  while (i < result.length) {
    const blk = result[i];
    const rawGroupId = blk.meta?.rowGroupId;
    if (!isCardOrPageBlock(blk) || !rawGroupId) {
      i++;
      continue;
    }

    const baseIndent = blk.meta?.indent || 0;
    let runEnd = i;
    while (
      runEnd + 1 < result.length &&
      isCardOrPageBlock(result[runEnd + 1]) &&
      result[runEnd + 1].meta?.rowGroupId === rawGroupId &&
      (result[runEnd + 1].meta?.indent || 0) === baseIndent
    ) {
      runEnd++;
    }

    // 以 MAX_CARDS_PER_ROW 為單位切分連續區塊
    let cursor = i;
    let chunkIndex = 0;
    while (cursor <= runEnd) {
      const chunkLen = Math.min(MAX_CARDS_PER_ROW, runEnd - cursor + 1);
      if (chunkLen === 1) {
        result[cursor] = stripRowGroupId(result[cursor]);
      } else {
        let assignedId = rawGroupId;
        if (chunkIndex > 0 || usedIds.has(assignedId)) {
          do {
            assignedId = createRowGroupId();
          } while (usedIds.has(assignedId));
        }
        usedIds.add(assignedId);
        for (let k = 0; k < chunkLen; k++) {
          result[cursor + k] = withRowGroupId(result[cursor + k], assignedId);
        }
      }
      cursor += chunkLen;
      chunkIndex++;
    }

    i = runEnd + 1;
  }

  return result;
}

/**
 * 查詢指定索引區塊所屬的並排連續範圍 [start, end]。
 * 若未並排則回傳 { start: index, end: index }。
 */
export function findBlockRowRange(blocks: Block[], index: number): BlockRowRange {
  if (index < 0 || index >= blocks.length) {
    return { start: index, end: index };
  }
  const target = blocks[index];
  const groupId = target?.meta?.rowGroupId;
  if (!isCardOrPageBlock(target) || !groupId) {
    return { start: index, end: index };
  }

  const baseIndent = target.meta?.indent || 0;
  let start = index;
  while (
    start - 1 >= 0 &&
    isCardOrPageBlock(blocks[start - 1]) &&
    blocks[start - 1].meta?.rowGroupId === groupId &&
    (blocks[start - 1].meta?.indent || 0) === baseIndent
  ) {
    start--;
  }

  let end = index;
  while (
    end + 1 < blocks.length &&
    isCardOrPageBlock(blocks[end + 1]) &&
    blocks[end + 1].meta?.rowGroupId === groupId &&
    (blocks[end + 1].meta?.indent || 0) === baseIndent
  ) {
    end++;
  }

  return { start, end, rowGroupId: start === end ? undefined : groupId };
}

/**
 * 將扁平 blocks 轉換為編輯器視覺渲染單元（合併同排並排的 card/page）
 */
export function getEditorRenderUnits(
  blocks: Block[],
  hiddenIndices: Set<number>
): EditorRenderUnit[] {
  const units: EditorRenderUnit[] = [];
  let i = 0;

  while (i < blocks.length) {
    if (hiddenIndices.has(i)) {
      i++;
      continue;
    }

    const blk = blocks[i];
    if (!isCardOrPageBlock(blk)) {
      units.push({ kind: 'block', block: blk, index: i });
      i++;
      continue;
    }

    const groupId = blk.meta?.rowGroupId;
    const baseIndent = blk.meta?.indent || 0;
    const items: Array<{ block: Block; index: number }> = [{ block: blk, index: i }];

    if (groupId) {
      let j = i + 1;
      while (j < blocks.length && items.length < MAX_CARDS_PER_ROW) {
        if (hiddenIndices.has(j)) {
          j++;
          continue;
        }
        const nextBlk = blocks[j];
        if (
          isCardOrPageBlock(nextBlk) &&
          nextBlk.meta?.rowGroupId === groupId &&
          (nextBlk.meta?.indent || 0) === baseIndent
        ) {
          items.push({ block: nextBlk, index: j });
          j++;
        } else {
          break;
        }
      }
      i = j;
    } else {
      i++;
    }

    units.push({
      kind: 'card-row',
      rowGroupId: items.length > 1 ? groupId : undefined,
      items,
    });
  }

  return units;
}

/**
 * 判斷 fromIdx 拖曳至 toIdx 時是否允許水平並列放在左/右側
 */
export function canDropCardBeside(blocks: Block[], fromIdx: number, toIdx: number): boolean {
  if (fromIdx === toIdx) return false;
  if (fromIdx < 0 || fromIdx >= blocks.length || toIdx < 0 || toIdx >= blocks.length) return false;

  const fromBlock = blocks[fromIdx];
  const toBlock = blocks[toIdx];
  if (!isCardOrPageBlock(fromBlock) || !isCardOrPageBlock(toBlock)) return false;

  const targetRange = findBlockRowRange(blocks, toIdx);
  const currentRowCount = targetRange.end - targetRange.start + 1;
  const fromInSameRow =
    Boolean(targetRange.rowGroupId) &&
    fromIdx >= targetRange.start &&
    fromIdx <= targetRange.end;

  return fromInSameRow || currentRowCount < MAX_CARDS_PER_ROW;
}

/**
 * 處理拖曳放置邏輯（同時支援一般上下重排、與卡片/頁面水平並排合併、同排換位、拆行獨立）
 */
export function moveBlockWithRowLayout(
  blocks: Block[],
  fromIdx: number,
  toIdx: number,
  position: BlockDropPosition
): Block[] {
  if (fromIdx < 0 || fromIdx >= blocks.length || toIdx < 0 || toIdx >= blocks.length) {
    return blocks;
  }

  // 分支 1：水平並排放入某張卡片/頁面的左側或右側
  if (position === 'left' || position === 'right') {
    if (fromIdx === toIdx || !canDropCardBeside(blocks, fromIdx, toIdx)) {
      return blocks;
    }

    const updated = [...blocks];
    const targetOriginal = updated[toIdx];
    const targetRowId = targetOriginal.meta?.rowGroupId || createRowGroupId();
    const targetIndent = targetOriginal.meta?.indent || 0;

    // 確保目標區塊具備該並排群組 ID
    updated[toIdx] = withRowGroupId(targetOriginal, targetRowId);

    // 建立移動後的來源區塊，納入該並排群組並同步縮排層級
    const sourceOriginal = updated[fromIdx];
    const nextMeta: Record<string, any> = {
      ...(sourceOriginal.meta || {}),
      rowGroupId: targetRowId,
    };
    if (targetIndent > 0) {
      nextMeta.indent = targetIndent;
    } else {
      delete nextMeta.indent;
    }
    const movedBlock: Block = {
      ...sourceOriginal,
      meta: nextMeta,
    };

    updated.splice(fromIdx, 1);
    let adjustedToIdx = toIdx;
    if (fromIdx < toIdx) {
      adjustedToIdx -= 1;
    }
    const insertIdx = position === 'left' ? adjustedToIdx : adjustedToIdx + 1;
    updated.splice(Math.max(0, insertIdx), 0, movedBlock);

    return normalizeBlockRows(updated);
  }

  // 分支 2：上下插入（before / after）
  const targetRowRange = findBlockRowRange(blocks, toIdx);
  const isSplittingOwnMultiRow =
    targetRowRange.end > targetRowRange.start &&
    fromIdx >= targetRowRange.start &&
    fromIdx <= targetRowRange.end;

  if (fromIdx === toIdx && !isSplittingOwnMultiRow) {
    return blocks;
  }

  const updated = [...blocks];
  const fromBlock = updated[fromIdx];
  const fromIndent = fromBlock?.meta?.indent || 0;

  let count = 1;
  while (fromIdx + count < updated.length && (updated[fromIdx + count]?.meta?.indent || 0) > fromIndent) {
    count++;
  }

  // 防止父區塊拖進其自身的子區塊範圍
  if (toIdx > fromIdx && toIdx < fromIdx + count) {
    return blocks;
  }

  // 若目標屬於某一並排群組，則對齊該整排的起訖邊界插入，絕不從中間劈斷既有一排
  let rawInsertIdx: number;
  if (position === 'before') {
    rawInsertIdx = targetRowRange.start;
  } else {
    rawInsertIdx = targetRowRange.end + 1;
    const endIndent = updated[targetRowRange.end]?.meta?.indent || 0;
    while (rawInsertIdx < updated.length && (updated[rawInsertIdx]?.meta?.indent || 0) > endIndent) {
      rawInsertIdx++;
    }
  }

  // 若拖曳單一卡片/頁面進行上下換行，清除其舊的並排群組 ID 以拆成獨立一排
  const movingBlocks = updated.splice(fromIdx, count).map((blk, i) =>
    i === 0 && count === 1 && isCardOrPageBlock(blk) ? stripRowGroupId(blk) : blk
  );

  const insertIdx =
    rawInsertIdx > fromIdx
      ? rawInsertIdx - Math.min(count, rawInsertIdx - fromIdx)
      : rawInsertIdx;

  updated.splice(Math.max(0, insertIdx), 0, ...movingBlocks);
  return normalizeBlockRows(updated);
}
