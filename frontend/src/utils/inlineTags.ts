import type { Block } from '../types';

// 與後端 backend/internal/handler/doc.go 的 hashTagRegex 規則 100% 對齊：
// 僅匹配位於行首或空白字元後的 #標籤，自動排除 URL 中的 #anchor 與「# 標題」語法。
const INLINE_HASH_TAG_REGEX = /(?:^|\s)#([^\s#@<>"'&]+)/g;
const PURE_DIGITS_REGEX = /^\d+$/;
const HEX_COLOR_CHARS_REGEX = /^[0-9a-f]+$/i;
const REPEATED_SINGLE_HEX_CHAR_REGEX = /^([0-9a-f])\1+$/;

export function normalizeInlineTag(raw: string): string {
  return (raw || '').trim().replace(/^#+/, '').trim();
}

/**
 * 排除純數字（如 #123）與常見十六進位色碼（如 #fff、#ffffff、#ef4444、#1d4ed8），
 * 同時保留一般英文單字標籤（如 #add、#bad、#cafe）。
 */
export function isIgnoredInlineTag(rawTag: string): boolean {
  const tag = normalizeInlineTag(rawTag);
  if (!tag) return true;
  if (PURE_DIGITS_REGEX.test(tag)) return true;
  if ((tag.length === 3 || tag.length === 6 || tag.length === 8) && HEX_COLOR_CHARS_REGEX.test(tag)) {
    const lower = tag.toLowerCase();
    const hasDigit = /\d/.test(lower);
    const isRepeatedSingleChar = REPEATED_SINGLE_HEX_CHAR_REGEX.test(lower);
    if (hasDigit || isRepeatedSingleChar) {
      return true;
    }
  }
  return false;
}

export function extractInlineTagsFromText(text: string): string[] {
  if (!text) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  INLINE_HASH_TAG_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_HASH_TAG_REGEX.exec(text)) !== null) {
    const candidate = normalizeInlineTag(match[1] || '');
    if (!candidate || isIgnoredInlineTag(candidate) || seen.has(candidate)) {
      continue;
    }
    seen.add(candidate);
    result.push(candidate);
  }
  return result;
}

export function extractInlineTagsFromBlocks(blocks: Block[] | null | undefined): string[] {
  if (!Array.isArray(blocks) || blocks.length === 0) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const blk of blocks) {
    if (!blk || typeof blk.content !== 'string' || !blk.content) continue;
    for (const tag of extractInlineTagsFromText(blk.content)) {
      if (!seen.has(tag)) {
        seen.add(tag);
        result.push(tag);
      }
    }
  }
  return result;
}

/**
 * 依據區塊變更後的內文 #標籤重算文件權威標籤清單。
 * 專案全盤查證結果：目前系統不存在獨立於內文 #標籤的手動文件 doc.tags 編輯 UI，
 * 因此直接以 nextBlocks 萃取結果作為權威 nextDocTags，既能即時反映刪除最後一個 #標籤，
 * 也能在開啟歷史殘留檔重新微調存檔時自動自癒清空過期殘留標籤。
 */
export function reconcileDocTagsOnBlocksChange(
  _currentTags: string[],
  _prevBlocks: Block[],
  nextBlocks: Block[]
): string[] {
  return extractInlineTagsFromBlocks(nextBlocks);
}

export function areTagListsEqual(
  a: string[] | null | undefined,
  b: string[] | null | undefined
): boolean {
  const listA = Array.isArray(a) ? a : [];
  const listB = Array.isArray(b) ? b : [];
  if (listA.length !== listB.length) return false;
  for (let i = 0; i < listA.length; i += 1) {
    if (listA[i] !== listB[i]) return false;
  }
  return true;
}

export interface WorkspaceTagEntry {
  tag: string;
  count: number;
}

/**
 * 動態聚合工作區自訂標籤與活躍文件之標籤清單，去重排序並統計各標籤在活躍文件中的引用數。
 * 純讀取函式：絕不將內文 #標籤寫回 customWorkspaceTags。
 */
export function collectWorkspaceTags(
  customTags: readonly string[] | null | undefined,
  activeDocs: ReadonlyArray<{ tags?: string[] | null }> | null | undefined
): WorkspaceTagEntry[] {
  const counts = new Map<string, number>();

  if (Array.isArray(customTags)) {
    for (const raw of customTags) {
      if (typeof raw !== 'string') continue;
      const clean = normalizeInlineTag(raw);
      if (!clean) continue;
      if (!counts.has(clean)) {
        counts.set(clean, 0);
      }
    }
  }

  if (Array.isArray(activeDocs)) {
    for (const doc of activeDocs) {
      if (!doc || !Array.isArray(doc.tags) || doc.tags.length === 0) continue;
      const seenInDoc = new Set<string>();
      for (const raw of doc.tags) {
        if (typeof raw !== 'string') continue;
        const clean = normalizeInlineTag(raw);
        if (!clean || seenInDoc.has(clean)) continue;
        seenInDoc.add(clean);
        counts.set(clean, (counts.get(clean) || 0) + 1);
      }
    }
  }

  return Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return a.tag.localeCompare(b.tag, 'zh-Hant');
    });
}
