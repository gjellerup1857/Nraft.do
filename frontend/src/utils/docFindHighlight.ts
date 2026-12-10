import type { DocFindHighlightState } from '../state/ui';

export const FIND_MATCHES_HIGHLIGHT_NAME = 'nraft-find-matches';
export const FIND_ACTIVE_HIGHLIGHT_NAME = 'nraft-find-active';
export const FIND_FALLBACK_OVERLAY_CLASS = 'nraft-find-fallback-overlay';

// ──────────────────────────────────────────
// 1. 共用搜尋分段、變音折疊與正則比對純函式
//    (OutlineSidebar 左側清單與 BlockEditor 主畫布共用同一套匹配規則)
// ──────────────────────────────────────────
export interface MarkdownSegment {
  text: string;
  searchable: boolean;
}

// 匹配需保護的 Markdown 語法外殼與目標區段：
// 1. ![alt](url) 或 @[title](docId) 或 [label](url) -> 保護外殼與 (target)，僅保留 label 可搜尋替換
// 2. [[title|docId]] -> 保護 [[ 與 |docId]]，僅保留 title 可搜尋替換
// 3. @{cmt:id|body} / @{date:id|label} / @{member:id|label} -> 保護前綴與 }，僅保留顯示文字可搜尋替換
// 4. [c:#hex], [/c], [u], [/u], ==[hl:id] -> 保護語法標籤
const PROTECTED_MD_TOKEN_RE =
  /(!?@?\[)([^\]]*?)(\]\([^\s\)]+\))|(\[\[)([^\]|]+?)(\|[a-zA-Z0-9_\-]+\]\])|(@\{(?:cmt|date|member):[^|}]+\|)([^}]+)(\})|(\[c:#[0-9a-fA-F]{3,6}\]|\[\/c\]|\[u\]|\[\/u\]|==\[hl:[a-z-]+\])/g;

export function splitMarkdownIntoSearchSegments(raw: string): MarkdownSegment[] {
  if (!raw) return [];
  const segments: MarkdownSegment[] = [];
  let lastIndex = 0;
  PROTECTED_MD_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = PROTECTED_MD_TOKEN_RE.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ text: raw.slice(lastIndex, match.index), searchable: true });
    }
    if (match[1] !== undefined) {
      // [label](url) / @[title](docId) / ![alt](url)
      segments.push({ text: match[1], searchable: false });
      if (match[2]) segments.push({ text: match[2], searchable: true });
      segments.push({ text: match[3], searchable: false });
    } else if (match[4] !== undefined) {
      // [[title|docId]]
      segments.push({ text: match[4], searchable: false });
      if (match[5]) segments.push({ text: match[5], searchable: true });
      segments.push({ text: match[6], searchable: false });
    } else if (match[7] !== undefined) {
      // @{cmt:...|body} / @{date:...|label} / @{member:...|label}
      segments.push({ text: match[7], searchable: false });
      if (match[8]) segments.push({ text: match[8], searchable: true });
      segments.push({ text: match[9], searchable: false });
    } else if (match[10] !== undefined) {
      segments.push({ text: match[10], searchable: false });
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < raw.length) {
    segments.push({ text: raw.slice(lastIndex), searchable: true });
  }
  return segments;
}

export function foldDiacriticsWithIndexMap(input: string): { folded: string; origIndexAt: number[] } {
  let folded = '';
  const origIndexAt: number[] = [];
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const stripped = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    for (let j = 0; j < stripped.length; j++) {
      folded += stripped[j];
      origIndexAt.push(i);
    }
  }
  origIndexAt.push(input.length);
  return { folded, origIndexAt };
}

export function findMatchesInSegment(
  segmentText: string,
  regex: RegExp,
  ignoreDiacritics = false
): Array<{ start: number; end: number; matchedText: string }> {
  const results: Array<{ start: number; end: number; matchedText: string }> = [];
  if (!segmentText) return results;

  const target = ignoreDiacritics ? foldDiacriticsWithIndexMap(segmentText) : null;
  const hay = target ? target.folded : segmentText;
  const localRe = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : `${regex.flags}g`);
  let m: RegExpExecArray | null;
  while ((m = localRe.exec(hay)) !== null) {
    if (m[0].length === 0) {
      localRe.lastIndex += 1;
      if (localRe.lastIndex > hay.length) break;
      continue;
    }
    const start = target ? target.origIndexAt[m.index] : m.index;
    const end = target ? target.origIndexAt[m.index + m[0].length] : m.index + m[0].length;
    results.push({ start, end, matchedText: segmentText.slice(start, end) });
  }
  return results;
}

export const MAX_SEARCH_REGEX_LENGTH = 200;

export function buildSearchRegex(
  query: string,
  patternType: 'text' | 'regex',
  caseSensitive: boolean,
  ignoreDiacritics: boolean
): RegExp | null {
  const q = query.trim();
  if (!q) return null;
  try {
    if (patternType === 'regex') {
      if (q.length > MAX_SEARCH_REGEX_LENGTH) return null;
      return new RegExp(q, caseSensitive ? 'g' : 'gi');
    }
    const normalizedQuery = ignoreDiacritics
      ? q.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      : q;
    const escaped = normalizedQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(escaped, caseSensitive ? 'g' : 'gi');
  } catch {
    return null;
  }
}

export function extractSearchableText(text?: string): string {
  if (!text) return '';
  const withoutHtml = text
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ');
  return splitMarkdownIntoSearchSegments(withoutHtml)
    .filter((s) => s.searchable)
    .map((s) => s.text)
    .join('');
}

// ──────────────────────────────────────────
// 2. 編輯器畫布螢光標記引擎（零 DOM 污染）
//    主路徑：原生 CSS Custom Highlight API（CSS.highlights + Highlight + ::highlight）
//    降級路徑：非侵入式絕對定位疊加層（Range.getClientRects，絕不改動 contentEditable DOM）
// ──────────────────────────────────────────
interface CustomHighlightLike {
  priority: number;
  add?(range: AbstractRange): void;
}

interface HighlightRegistryLike {
  set(name: string, highlight: CustomHighlightLike): unknown;
  delete(name: string): boolean;
  get?(name: string): CustomHighlightLike | undefined;
}

interface HighlightConstructorLike {
  new (...ranges: AbstractRange[]): CustomHighlightLike;
}

const BLOCK_TEXT_HOST_SELECTOR = [
  '.nraft-block-item__heading',
  '.nraft-block-item__paragraph',
  '.nraft-block-item__list-content',
  '.nraft-block-item__quote',
  '.nraft-block-item__todo-text',
  '.nraft-block-item__toggle-title',
  '.nraft-block-item__callout-content',
  '.math-content',
  '.nui-code-highlight-pre',
  '.whiteboard-title',
  '.nui-rich-card__title',
  '.nui-rich-card__paper-title',
  '.nui-page-row-item__title',
  '.nui-table-th-title',
  '.nui-table-cell-display',
  '.nui-kanban-block__title-text',
  '.nui-kanban-col__title-text',
  '.nui-kanban-card__title',
  '.nui-kanban-card__desc',
  '.nui-link-card__title',
  '.nui-link-card__desc',
  '.nui-link-card__url',
].join(', ');

const EXCLUDED_ANCESTOR_SELECTOR = [
  '.tok-placeholder',
  '.nui-table-cell-placeholder',
  `.${FIND_FALLBACK_OVERLAY_CLASS}`,
  '[aria-hidden="true"]',
  'button',
  'select',
  'option',
  'textarea',
  'input',
  'style',
  'script',
  'svg',
].join(', ');

function getHighlightRegistry(): HighlightRegistryLike | null {
  const cssObj = (globalThis as { CSS?: { highlights?: HighlightRegistryLike } }).CSS;
  if (!cssObj || !cssObj.highlights) return null;
  if (typeof cssObj.highlights.set !== 'function' || typeof cssObj.highlights.delete !== 'function') {
    return null;
  }
  return cssObj.highlights;
}

function getHighlightConstructor(): HighlightConstructorLike | null {
  const ctor = (globalThis as { Highlight?: HighlightConstructorLike }).Highlight;
  return typeof ctor === 'function' ? ctor : null;
}

export function supportsCustomHighlightApi(): boolean {
  return Boolean(getHighlightRegistry() && getHighlightConstructor());
}

interface TextNodeSlice {
  node: Text;
  start: number;
  end: number;
}

function collectTextSlicesInHost(hostEl: HTMLElement): { fullText: string; slices: TextNodeSlice[] } {
  const ownerDoc = hostEl.ownerDocument || document;
  const nodeFilterShowText =
    typeof NodeFilter !== 'undefined' ? NodeFilter.SHOW_TEXT : 4;
  const walker = ownerDoc.createTreeWalker(hostEl, nodeFilterShowText);

  const slices: TextNodeSlice[] = [];
  let fullText = '';
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const val = textNode.nodeValue || '';
    if (val.length > 0) {
      const parentEl = textNode.parentElement;
      const isExcluded =
        parentEl &&
        typeof parentEl.closest === 'function' &&
        Boolean(parentEl.closest(EXCLUDED_ANCESTOR_SELECTOR));
      if (!isExcluded) {
        const start = fullText.length;
        fullText += val;
        slices.push({ node: textNode, start, end: fullText.length });
      }
    }
    current = walker.nextNode();
  }
  return { fullText, slices };
}

function locateSliceForOffset(
  slices: TextNodeSlice[],
  offset: number,
  isEnd: boolean
): { node: Text; localOffset: number } | null {
  let lo = 0;
  let hi = slices.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = slices[mid];
    if (isEnd) {
      if (offset <= s.start) {
        hi = mid - 1;
      } else if (offset > s.end) {
        lo = mid + 1;
      } else {
        return { node: s.node, localOffset: offset - s.start };
      }
    } else {
      if (offset < s.start) {
        hi = mid - 1;
      } else if (offset >= s.end) {
        lo = mid + 1;
      } else {
        return { node: s.node, localOffset: offset - s.start };
      }
    }
  }
  return null;
}

export interface CollectedFindRanges {
  matchRanges: Range[];
  activeRanges: Range[];
  totalRanges: number;
  primaryActiveRange: Range | null;
}

export function collectDocumentFindRanges(
  containerEl: HTMLElement,
  findState: DocFindHighlightState
): CollectedFindRanges {
  const empty: CollectedFindRanges = {
    matchRanges: [],
    activeRanges: [],
    totalRanges: 0,
    primaryActiveRange: null,
  };
  const effectiveIgnoreDiacritics =
    findState.ignoreDiacritics && findState.patternType === 'text';
  const regex = buildSearchRegex(
    findState.query,
    findState.patternType,
    findState.caseSensitive,
    effectiveIgnoreDiacritics
  );
  if (!regex) return empty;

  const ownerDoc = containerEl.ownerDocument || document;
  const rows = containerEl.querySelectorAll('.nraft-block-row[id^="block-"]');
  const matchRanges: Range[] = [];
  const activeRanges: Range[] = [];
  let primaryActiveRange: Range | null = null;

  rows.forEach((rowNode) => {
    const rowEl = rowNode as HTMLElement;
    const blockId = rowEl.id.startsWith('block-') ? rowEl.id.slice('block-'.length) : '';
    const hostEls = rowEl.querySelectorAll(BLOCK_TEXT_HOST_SELECTOR);
    if (hostEls.length === 0) return;

    let matchIndexInBlock = 0;
    const isTargetActiveBlock = Boolean(blockId && findState.activeBlockId === blockId);

    hostEls.forEach((hostNode) => {
      const hostEl = hostNode as HTMLElement;
      const { fullText, slices } = collectTextSlicesInHost(hostEl);
      if (!fullText || slices.length === 0) return;

      const hits = findMatchesInSegment(fullText, regex, effectiveIgnoreDiacritics);
      for (const hit of hits) {
        if (hit.end <= hit.start) continue;
        const startPos = locateSliceForOffset(slices, hit.start, false);
        const endPos = locateSliceForOffset(slices, hit.end, true);
        if (!startPos || !endPos) {
          matchIndexInBlock++;
          continue;
        }

        try {
          const range = ownerDoc.createRange();
          range.setStart(startPos.node, startPos.localOffset);
          range.setEnd(endPos.node, endPos.localOffset);

          const isCurrentActive =
            isTargetActiveBlock && matchIndexInBlock === findState.activeMatchIndexInBlock;
          if (isCurrentActive) {
            activeRanges.push(range);
            if (!primaryActiveRange) primaryActiveRange = range;
          } else {
            matchRanges.push(range);
          }
        } catch {
          // DOM 瞬時變動期間略過無效 Range，待下一幀自動重算
        }
        matchIndexInBlock++;
      }
    });
  });

  return {
    matchRanges,
    activeRanges,
    totalRanges: matchRanges.length + activeRanges.length,
    primaryActiveRange,
  };
}

function removeFallbackOverlay(containerEl?: HTMLElement | null): void {
  if (!containerEl) return;
  const existing = containerEl.querySelector(`:scope > .${FIND_FALLBACK_OVERLAY_CLASS}`);
  if (existing) existing.remove();
}

function renderFallbackOverlay(
  containerEl: HTMLElement,
  matchRanges: Range[],
  activeRanges: Range[]
): void {
  const ownerDoc = containerEl.ownerDocument || document;
  let overlay = containerEl.querySelector(
    `:scope > .${FIND_FALLBACK_OVERLAY_CLASS}`
  ) as HTMLDivElement | null;

  if (matchRanges.length === 0 && activeRanges.length === 0) {
    if (overlay) overlay.remove();
    return;
  }

  if (!overlay) {
    overlay = ownerDoc.createElement('div');
    overlay.className = FIND_FALLBACK_OVERLAY_CLASS;
    overlay.setAttribute('aria-hidden', 'true');
    overlay.setAttribute('data-testid', 'doc-find-fallback-overlay');
    containerEl.appendChild(overlay);
  }

  const containerRect = containerEl.getBoundingClientRect();
  const frag = ownerDoc.createDocumentFragment();

  const appendRectsForRanges = (ranges: Range[], isActive: boolean) => {
    for (const range of ranges) {
      const rects =
        typeof range.getClientRects === 'function' ? Array.from(range.getClientRects()) : [];
      const effectiveRects =
        rects.length > 0
          ? rects
          : typeof range.getBoundingClientRect === 'function'
            ? [range.getBoundingClientRect()]
            : [];

      let addedAnyRect = false;
      for (const rect of effectiveRects) {
        if (!rect || (rect.width === 0 && rect.height === 0)) continue;
        const box = ownerDoc.createElement('span');
        box.className = isActive
          ? 'nraft-find-fallback-rect nraft-find-fallback-rect--active'
          : 'nraft-find-fallback-rect';
        box.style.left = `${rect.left - containerRect.left}px`;
        box.style.top = `${rect.top - containerRect.top}px`;
        box.style.width = `${rect.width}px`;
        box.style.height = `${rect.height}px`;
        frag.appendChild(box);
        addedAnyRect = true;
      }

      // 針對無實際版面幾何的測試環境（如 happy-dom）仍寫入可驗證標記節點
      if (!addedAnyRect && typeof range.toString === 'function' && range.toString().length > 0) {
        const box = ownerDoc.createElement('span');
        box.className = isActive
          ? 'nraft-find-fallback-rect nraft-find-fallback-rect--active'
          : 'nraft-find-fallback-rect';
        box.setAttribute('data-match-text', range.toString());
        frag.appendChild(box);
      }
    }
  };

  appendRectsForRanges(matchRanges, false);
  appendRectsForRanges(activeRanges, true);

  overlay.replaceChildren(frag);
}

export function clearDocumentFindHighlights(containerEl?: HTMLElement | null): void {
  const registry = getHighlightRegistry();
  if (registry) {
    registry.delete(FIND_MATCHES_HIGHLIGHT_NAME);
    registry.delete(FIND_ACTIVE_HIGHLIGHT_NAME);
  }
  removeFallbackOverlay(containerEl);
}

export interface ApplyFindHighlightsResult {
  mode: 'css-highlight' | 'overlay' | 'cleared';
  matchCount: number;
  activeCount: number;
  totalCount: number;
  primaryActiveRange: Range | null;
}

export function applyDocumentFindHighlights(
  containerEl: HTMLElement | null,
  findState: DocFindHighlightState | null
): ApplyFindHighlightsResult {
  if (!containerEl || !findState || !findState.query.trim()) {
    clearDocumentFindHighlights(containerEl);
    return {
      mode: 'cleared',
      matchCount: 0,
      activeCount: 0,
      totalCount: 0,
      primaryActiveRange: null,
    };
  }

  const collected = collectDocumentFindRanges(containerEl, findState);
  const registry = getHighlightRegistry();
  const HighlightCtor = getHighlightConstructor();

  if (registry && HighlightCtor) {
    removeFallbackOverlay(containerEl);

    if (collected.matchRanges.length > 0) {
      const allHl = new HighlightCtor(...collected.matchRanges);
      allHl.priority = 1;
      registry.set(FIND_MATCHES_HIGHLIGHT_NAME, allHl);
    } else {
      registry.delete(FIND_MATCHES_HIGHLIGHT_NAME);
    }

    if (collected.activeRanges.length > 0) {
      const activeHl = new HighlightCtor(...collected.activeRanges);
      activeHl.priority = 2;
      registry.set(FIND_ACTIVE_HIGHLIGHT_NAME, activeHl);
    } else {
      registry.delete(FIND_ACTIVE_HIGHLIGHT_NAME);
    }

    return {
      mode: 'css-highlight',
      matchCount: collected.matchRanges.length,
      activeCount: collected.activeRanges.length,
      totalCount: collected.totalRanges,
      primaryActiveRange: collected.primaryActiveRange,
    };
  }

  renderFallbackOverlay(containerEl, collected.matchRanges, collected.activeRanges);
  return {
    mode: 'overlay',
    matchCount: collected.matchRanges.length,
    activeCount: collected.activeRanges.length,
    totalCount: collected.totalRanges,
    primaryActiveRange: collected.primaryActiveRange,
  };
}

export function scrollActiveFindRangeIntoView(
  scrollContainerEl: HTMLElement | null,
  activeRange: Range | null
): boolean {
  if (!activeRange || typeof activeRange.getBoundingClientRect !== 'function') return false;
  const rangeRect = activeRange.getBoundingClientRect();
  if (!rangeRect || (rangeRect.width === 0 && rangeRect.height === 0)) return false;

  if (scrollContainerEl && scrollContainerEl.scrollHeight > scrollContainerEl.clientHeight) {
    const containerRect = scrollContainerEl.getBoundingClientRect();
    const safePadding = 64;
    const isAbove = rangeRect.top < containerRect.top + safePadding;
    const isBelow = rangeRect.bottom > containerRect.bottom - safePadding;
    if (isAbove || isBelow) {
      const nextTop = Math.max(
        0,
        scrollContainerEl.scrollTop +
          (rangeRect.top - containerRect.top) -
          Math.max(0, (scrollContainerEl.clientHeight - rangeRect.height) / 2)
      );
      if (typeof scrollContainerEl.scrollTo === 'function') {
        scrollContainerEl.scrollTo({ top: nextTop, behavior: 'smooth' });
      } else {
        scrollContainerEl.scrollTop = nextTop;
      }
    }
    return true;
  }
  return false;
}
