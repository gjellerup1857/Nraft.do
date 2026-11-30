import type { Block } from '../types';

export interface OrderedListMarker {
  segments: number[];
  localIndex: number;
  label: string;
}

/**
 * 依據區塊順序與縮排層級計算多層次階層有序清單編號：
 * - 頂層有序項目顯示 `1.`、`2.`；
 * - 位於有序項目之下縮排的子項目自動生成複合階層編號（如 `2.` 下縮排為 `2.1`、`2.2`，再縮排為 `2.1.1`）；
 * - 深於當前有序祖先層級的非有序內容（如內文或無序子項）不打斷上層父級序號；同層或更淺層非有序區塊會重設對應層級計數；
 * - 若當前沒有任何上層有序祖先且顯式設定 `orderIndex > 1`（例如獨立從 `5.` 或 `42.` 起始），保留該起點值。
 */
export function resolveOrderedListMarkers(blocks: Block[]): Map<number, OrderedListMarker> {
  const markers = new Map<number, OrderedListMarker>();
  if (!blocks || blocks.length === 0) return markers;

  const stack: Array<{ indent: number; index: number }> = [];

  for (let i = 0; i < blocks.length; i++) {
    const blk = blocks[i];
    if (!blk) continue;

    const curIndent = Math.max(0, Math.floor(Number(blk.meta?.indent || 0)));

    if (blk.type !== 'list' || !blk.meta?.ordered) {
      while (stack.length > 0 && stack[stack.length - 1].indent >= curIndent) {
        stack.pop();
      }
      continue;
    }

    while (stack.length > 0 && stack[stack.length - 1].indent > curIndent) {
      stack.pop();
    }

    if (stack.length > 0 && stack[stack.length - 1].indent === curIndent) {
      stack[stack.length - 1].index += 1;
    } else {
      const rawStart = Number(blk.meta?.orderIndex);
      const startIndex =
        stack.length === 0 && Number.isFinite(rawStart) && rawStart > 1
          ? Math.floor(rawStart)
          : 1;
      stack.push({ indent: curIndent, index: startIndex });
    }

    const segments = stack.map((entry) => entry.index);
    const localIndex = segments[segments.length - 1];
    const label = segments.length === 1 ? `${segments[0]}.` : segments.join('.');

    markers.set(i, { segments, localIndex, label });
  }

  return markers;
}

/**
 * 將計算後的層級內部序號 (`localIndex`) 同步至各有序清單區塊的 `meta.orderIndex`；
 * 若所有序號皆已一致則直接回傳原陣列參考，避免不必要重繪。
 */
export function syncOrderedListMeta(blocks: Block[]): Block[] {
  if (!blocks || blocks.length === 0) return blocks;
  const markers = resolveOrderedListMarkers(blocks);
  let changed = false;

  const next = blocks.map((blk, idx) => {
    const marker = markers.get(idx);
    if (!marker) return blk;
    if (blk.meta?.orderIndex === marker.localIndex) return blk;
    changed = true;
    return {
      ...blk,
      meta: {
        ...(blk.meta || {}),
        orderIndex: marker.localIndex,
      },
    };
  });

  return changed ? next : blocks;
}
