import { h, Fragment } from 'preact';
import { useState, useEffect, useRef, useMemo } from 'preact/hooks';
import { Block, Document } from '../../types';
import { sidebarCollapsed, activeView, outlineActiveTab, docFindState, toastMessage } from '../../state/ui';
import { token } from '../../state/auth';
import { isTabletDown } from '../../state/responsive';
import {
  currentDoc,
  currentDocRole,
  workspaceMeta,
  sharedDocsCache,
  ensureSubDocLoaded,
  docBreadcrumbs,
  dedupeBreadcrumbs,
  markBreadcrumbNavTarget,
} from '../../state/docs';
import { cleanCardTitle } from '../../utils/cardDocHelper';
import { isSubDocCarrierBlock } from '../../utils/docFilter';
import { copyTextWithFallback, isSafeMediaUrl, stripInlineMarkdown } from '../../utils/inlineMarkdown';
import {
  splitMarkdownIntoSearchSegments,
  findMatchesInSegment,
  buildSearchRegex,
  extractSearchableText,
} from '../../utils/docFindHighlight';
import { ImageIcon, PaperclipIcon, LinkIcon, DownloadIcon, CloseIcon, ChevronDownIcon } from '../Common/LineIcons';

export { extractSearchableText };

interface OutlineSidebarProps {
  document?: Document | null;
  onJumpToBlock: (blockId: string) => void;
  onToggleTodo?: (blockId: string) => void;
  onToggleSubDocTodo?: (subDocId: string, blockId: string) => void;
  onNewDoc?: () => void;
  onToggleTaskChecked?: () => void;
  onSelectDoc?: (docId: string) => void;
  isSharedView?: boolean;
  onUpdateBlocks?: (blocks: Block[]) => void;
  onUpdateDocument?: (doc: Document) => void;
  renderBackdrop?: boolean;
}

export interface DocAttachmentItem {
  id: string;
  blockId?: string;
  type: 'image' | 'file' | 'cover';
  name: string;
  size?: string | number;
  url?: string;
  fileData?: string;
  contentType?: string;
}

function extractAttachments(doc?: Document | null): DocAttachmentItem[] {
  if (!doc) return [];
  const list: DocAttachmentItem[] = [];

  // 1. 文件封面（嚴格過濾非法協議，杜絕 javascript: / //evil.com XSS）
  if (doc.coverUrl && isSafeMediaUrl(doc.coverUrl)) {
    list.push({
      id: 'cover-attachment',
      type: 'cover',
      name: '文件封面',
      url: doc.coverUrl,
    });
  }

  // 2. 遍歷區塊
  (doc.blocks || []).forEach((b, idx) => {
    if (b.type === 'image') {
      const rawUrl = b.meta?.url || b.content;
      const safeUrl = rawUrl && isSafeMediaUrl(rawUrl) ? rawUrl : undefined;
      if (safeUrl || b.meta?.fileData) {
        list.push({
          id: `img-${b.id || idx}`,
          blockId: b.id,
          type: 'image',
          name: b.meta?.fileName || `圖片區塊 #${idx + 1}`,
          url: safeUrl,
          fileData: b.meta?.fileData,
          size: b.meta?.fileSize,
        });
      }
    } else if (b.type === 'attachment' || b.meta?.attachmentId || b.meta?.fileName) {
      const safeUrl = b.meta?.url && isSafeMediaUrl(b.meta.url) ? b.meta.url : undefined;
      list.push({
        id: b.meta?.attachmentId || `att-${b.id || idx}`,
        blockId: b.id,
        type: 'file',
        name: b.meta?.fileName || `附件檔案 #${idx + 1}`,
        size: b.meta?.fileSize,
        contentType: b.meta?.contentType,
        url: safeUrl,
        fileData: b.meta?.fileData,
      });
    } else if (b.content && /!\[(.*?)\]\((.*?)\)/.test(b.content)) {
      const matches = b.content.matchAll(/!\[(.*?)\]\((.*?)\)/g);
      for (const m of matches) {
        const candidateUrl = (m[2] || '').trim();
        if (!isSafeMediaUrl(candidateUrl)) continue;
        list.push({
          id: `md-img-${b.id || idx}-${m.index}`,
          blockId: b.id,
          type: 'image',
          name: m[1] || `內嵌圖片 #${idx + 1}`,
          url: candidateUrl,
        });
      }
    }
  });

  return list;
}

function formatBytes(bytes?: string | number): string {
  if (!bytes) return '';
  const num = typeof bytes === 'string' ? parseInt(bytes, 10) : bytes;
  if (isNaN(num) || num <= 0) return typeof bytes === 'string' ? bytes : '';
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(1)} MB`;
}

// ──────────────────────────────────────────
// 清洗 HTML 標籤與實體字元，獲取純文字
// ──────────────────────────────────────────
function cleanContent(text?: string): string {
  return stripInlineMarkdown(text);
}

// ──────────────────────────────────────────
// 保護 Markdown 連結目標 / 雙向連結 docId / 評論與晶片元資料的分段器
// 僅在可編輯可見文字區段內搜尋與取代，絕不撕毀 URL、docId 與內嵌標記語法
// ──────────────────────────────────────────
// 搜尋分段與正則比對核心純函式已抽離至 ../../utils/docFindHighlight 供主畫布螢光標記共用

// ──────────────────────────────────────────
// 非破壞性第 N 個匹配項替換 (純文字／Markdown 區段替換，保護連結目標且絕不經由 innerHTML 解析)
// ──────────────────────────────────────────
export function replaceNthMatch(
  raw: string,
  regex: RegExp,
  matchIndexInBlock: number,
  replacement: string,
  _startOffset?: number,
  _endOffset?: number,
  ignoreDiacritics = false
): string {
  if (!raw) return raw;

  const segments = splitMarkdownIntoSearchSegments(raw);
  let curr = 0;
  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx];
    if (!seg.searchable) continue;
    const segMatches = findMatchesInSegment(seg.text, regex, ignoreDiacritics);
    for (const hit of segMatches) {
      if (curr === matchIndexInBlock) {
        segments[sIdx] = {
          ...seg,
          text: seg.text.slice(0, hit.start) + replacement + seg.text.slice(hit.end),
        };
        return segments.map((s) => s.text).join('');
      }
      curr++;
    }
  }
  return raw;
}

// ──────────────────────────────────────────
// 非破壞性全部替換 (純文字／Markdown 區段替換，保護連結目標與 docId，免疫 DOM XSS 與 $1 injection)
// ──────────────────────────────────────────
export function replaceAllMatches(
  raw: string,
  regex: RegExp,
  replacement: string,
  ignoreDiacritics = false
): string {
  if (!raw) return raw;

  const segments = splitMarkdownIntoSearchSegments(raw);
  return segments
    .map((seg) => {
      if (!seg.searchable) return seg.text;
      const hits = findMatchesInSegment(seg.text, regex, ignoreDiacritics);
      if (hits.length === 0) return seg.text;
      let out = '';
      let cursor = 0;
      for (const hit of hits) {
        out += seg.text.slice(cursor, hit.start) + replacement;
        cursor = hit.end;
      }
      out += seg.text.slice(cursor);
      return out;
    })
    .join('');
}

const MAX_OUTLINE_DEPTH = 8;

// ──────────────────────────────────────────
// 線段樣式圖示：頁面 (Page)
// 嚴格使用 SVG 線條圖示，不使用文字或表情符號
// ──────────────────────────────────────────
function OutlinePageIcon() {
  return (
    <svg
      class="nraft-outline-type-icon"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="16" y1="13" x2="8" y2="13" />
      <line x1="16" y1="17" x2="8" y2="17" />
      <polyline points="10 9 9 9 8 9" />
    </svg>
  );
}

// ──────────────────────────────────────────
// 線段樣式圖示：卡片 (Card)
// 嚴格使用 SVG 線條圖示，不使用文字或表情符號
// ──────────────────────────────────────────
function OutlineCardIcon() {
  return (
    <svg
      class="nraft-outline-type-icon"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <line x1="3" y1="10" x2="21" y2="10" />
    </svg>
  );
}

// ──────────────────────────────────────────
// 線段樣式圖示：展開折疊箭頭 (>)
// 點擊後旋轉展開，預設指向右邊
// ──────────────────────────────────────────
function OutlineChevronIcon({ isExpanded }: { isExpanded: boolean }) {
  return (
    <svg
      class="nraft-outline-chevron-icon"
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2.2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      style={{
        transform: isExpanded ? 'rotate(90deg)' : 'rotate(0deg)',
        transition: 'transform 0.15s ease',
      }}
    >
      <polyline points="9 18 15 12 9 6" />
    </svg>
  );
}

export function OutlineSidebar({
  document: propDocument,
  onJumpToBlock,
  onToggleTodo,
  onToggleSubDocTodo,
  onNewDoc,
  onToggleTaskChecked,
  onSelectDoc,
  isSharedView = false,
  onUpdateBlocks,
  onUpdateDocument,
  renderBackdrop = true,
}: OutlineSidebarProps) {
  const document =
    propDocument && currentDoc.value && currentDoc.value.id === propDocument.id
      ? currentDoc.value
      : propDocument;
  const [activeTab, setActiveTabState] = useState<'outline' | 'todo' | 'files' | 'search'>(outlineActiveTab.value);

  const setActiveTab = (tab: 'outline' | 'todo' | 'files' | 'search') => {
    setActiveTabState(tab);
    outlineActiveTab.value = tab;
  };

  useEffect(() => {
    if (outlineActiveTab.value !== activeTab) {
      setActiveTabState(outlineActiveTab.value);
    }
  }, [outlineActiveTab.value]);

  const [activeOutlineId, setActiveOutlineId] = useState<string>('root');
  const sidebarBodyRef = useRef<HTMLDivElement>(null);
  const manualJumpUntilRef = useRef<number>(0);
  const tryScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const isMountedRef = useRef<boolean>(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (tryScrollTimerRef.current) {
        clearTimeout(tryScrollTimerRef.current);
        tryScrollTimerRef.current = null;
      }
      if (scrollRafRef.current !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, []);
  
  // ── 搜尋與取代進階狀態 (對齊圖 2、圖 3、圖 4 原廠設計) ──
  const [searchMode, setSearchMode] = useState<'find' | 'find_replace'>('find');
  const [showSearchModeMenu, setShowSearchModeMenu] = useState(false);
  const [showSearchOptionsMenu, setShowSearchOptionsMenu] = useState(false);

  // 搜尋過濾條件 (圖 3)
  const [searchScope, setSearchScope] = useState<'full' | 'current_page'>('full');
  const [searchPatternType, setSearchPatternType] = useState<'text' | 'regex'>('text');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [ignoreDiacritics, setIgnoreDiacritics] = useState(true);

  // 搜尋關鍵字與取代字串
  const [searchDocQuery, setSearchDocQuery] = useState('');
  const [replaceQuery, setReplaceQuery] = useState('');
  const [currentResultIdx, setCurrentResultIdx] = useState(0);
  const [findJumpSeq, setFindJumpSeq] = useState(0);

  const [showTaskMenu, setShowTaskMenu] = useState(false);
  const [showCompletedTasks, setShowCompletedTasks] = useState(true);
  const [taskFilter, setTaskFilter] = useState<'all' | 'pending' | 'done'>('all');

  // 子文檔快取 (儲存 subDocId 對應的文檔)
  const [subDocsCache, setSubDocsCache] = useState<Record<string, Document>>({});
  // 記錄展開的卡片/頁面 block id，預設默認不展開
  const [expandedCardIds, setExpandedCardIds] = useState<Set<string>>(new Set());

  // 安全防禦：如果 document 尚未載入或為空，安全保護避免崩潰
  const blocks = document?.blocks || [];
  const todoBlocks = blocks.filter((b) => b.type === 'todo');
  // 與 BlockEditor 一致：分享視圖下未登入訪客或非 owner/editor 一律鎖定為唯讀
  const isReadOnlyTasks =
    (isSharedView && (!token.value || (currentDocRole.value !== 'owner' && currentDocRole.value !== 'editor'))) ||
    currentDocRole.value === 'viewer';

  const getLatestSubDoc = (subId?: string): Document | undefined => {
    if (!subId) return undefined;
    const shared = sharedDocsCache.value[subId];
    const local = subDocsCache[subId];
    if (shared && local) {
      return (shared.updatedAt || 0) >= (local.updatedAt || 0) ? shared : local;
    }
    return shared || local;
  };

  // 收集當前文件所有具子文檔之區塊（具詳情頁任務 todo、page、card），於「任務」分頁預先載入以列出子任務分組
  const subDocCarriers = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ block: Block; subDocId: string }> = [];
    for (const blk of blocks) {
      if (!isSubDocCarrierBlock(blk)) continue;
      const sid = typeof blk.meta?.subDocId === 'string' ? blk.meta.subDocId.trim() : '';
      if (!sid || sid === document?.id || seen.has(sid)) continue;
      seen.add(sid);
      list.push({ block: blk, subDocId: sid });
    }
    return list;
  }, [blocks, document?.id]);

  const subDocCarrierKey = subDocCarriers.map((c) => c.subDocId).join(',');

  useEffect(() => {
    if (activeTab !== 'todo' || subDocCarriers.length === 0) return;
    let isMounted = true;
    for (const { subDocId } of subDocCarriers) {
      if (sharedDocsCache.value[subDocId] || subDocsCache[subDocId]) continue;
      ensureSubDocLoaded(subDocId, document?.workspaceId)
        .then((loaded) => {
          if (loaded && isMounted) {
            setSubDocsCache((prev) =>
              prev[subDocId]?.updatedAt === loaded.updatedAt ? prev : { ...prev, [subDocId]: loaded }
            );
          }
        })
        .catch(() => {});
    }
    return () => {
      isMounted = false;
    };
  }, [activeTab, subDocCarrierKey, document?.workspaceId]);

  const subDocTaskGroups = useMemo(() => {
    const shared = sharedDocsCache.value;
    const docMetaMap = workspaceMeta.value?.docMeta;
    const groups: Array<{ subDocId: string; title: string; todos: Block[] }> = [];
    for (const { block, subDocId } of subDocCarriers) {
      const sharedDoc = shared[subDocId];
      const localDoc = subDocsCache[subDocId];
      const subDoc =
        sharedDoc && localDoc
          ? (sharedDoc.updatedAt || 0) >= (localDoc.updatedAt || 0)
            ? sharedDoc
            : localDoc
          : sharedDoc || localDoc;
      if (!subDoc || (subDoc.deletedAt && subDoc.deletedAt > 0)) continue;
      const childTodos = (subDoc.blocks || []).filter((cb) => cb.type === 'todo');
      if (childTodos.length === 0) continue;
      const rawTitle =
        (subDoc.title && cleanCardTitle(subDoc.title) !== '無標題' ? subDoc.title : '') ||
        (docMetaMap?.[subDocId]?.title && cleanCardTitle(docMetaMap[subDocId].title) !== '無標題'
          ? docMetaMap[subDocId].title
          : '') ||
        block.meta?.cardTitle ||
        block.content ||
        '';
      const cleanedTitle = cleanCardTitle(rawTitle);
      groups.push({
        subDocId,
        title: cleanedTitle === '無標題' ? '無標題頁面' : cleanedTitle,
        todos: childTodos,
      });
    }
    return groups;
  }, [subDocCarriers, subDocsCache, sharedDocsCache.value, workspaceMeta.value?.docMeta]);

  const navigateToSubDocWithBreadcrumb = (subDocId: string, childBlockId?: string) => {
    if (document?.id && subDocId && subDocId !== document.id) {
      const metaMap = workspaceMeta.value?.docMeta;
      const existingIdx = docBreadcrumbs.value.findIndex((c) => c.id === subDocId);
      docBreadcrumbs.value =
        existingIdx >= 0
          ? dedupeBreadcrumbs(docBreadcrumbs.value.slice(0, existingIdx), subDocId, metaMap)
          : dedupeBreadcrumbs(
              [...docBreadcrumbs.value, { id: document.id, title: document.title || '無標題' }],
              subDocId,
              metaMap
            );
      markBreadcrumbNavTarget(subDocId);
    }
    if (childBlockId) {
      handleSubDocHeadingClick(subDocId, childBlockId);
    } else {
      handleCardPageClick(subDocId);
    }
  };

  // 檔案附件萃取 (Tab 3: Attachments)
  const attachments = useMemo(() => extractAttachments(document), [document?.coverUrl, blocks]);

  const isStructuralOutlineBlock = (b: Block): boolean => {
    const t = b.type as string;
    const isCardOrPage =
      t === 'card' ||
      t === 'page' ||
      b.meta?.group === 'card' ||
      b.meta?.group === 'page';
    if (isCardOrPage) return true;
    const isHeading = t === 'heading' || t === 'h1' || t === 'h2' || t === 'h3';
    if (!isHeading) return false;
    return cleanContent(b.content).trim().length > 0;
  };

  // Tab 1: ScrollSpy 視窗滾動與編輯聚焦聯動高亮左側目錄
  useEffect(() => {
    if (activeTab !== 'outline' || typeof window === 'undefined') return;

    let attachedContainer: Element | null = null;
    let ticking = false;
    let retryRaf: number | null = null;

    const computeAndSyncActiveOutline = () => {
      if (Date.now() < manualJumpUntilRef.current) return;
      const scrollContainer = attachedContainer || window.document.querySelector('.nraft-editor-scroll');
      if (!scrollContainer) return;

      const targets = blocks.filter(isStructuralOutlineBlock);
      if (targets.length === 0) {
        setActiveOutlineId('root');
        return;
      }

      const containerRect = scrollContainer.getBoundingClientRect();
      const triggerOffset = Math.min(180, Math.max(96, containerRect.height * 0.25));
      const triggerY = containerRect.top + triggerOffset;

      // 位於文件最頂端且第一個標題尚未接近頂部時維持高亮文件標題
      const firstEl = window.document.getElementById(`block-${targets[0].id}`);
      if (
        (scrollContainer as HTMLElement).scrollTop <= 16 &&
        firstEl &&
        firstEl.getBoundingClientRect().top - containerRect.top > 48
      ) {
        setActiveOutlineId('root');
        return;
      }

      let currentActive = 'root';
      for (const blk of targets) {
        const el = window.document.getElementById(`block-${blk.id}`);
        if (el) {
          const r = el.getBoundingClientRect();
          if (r.top <= triggerY) {
            currentActive = blk.id;
          }
        }
      }

      // 滾動到底端時的短章節補償：選取視窗內最下方可見的章節標題
      const sc = scrollContainer as HTMLElement;
      if (sc.scrollHeight > sc.clientHeight && sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 20) {
        for (let i = targets.length - 1; i >= 0; i--) {
          const el = window.document.getElementById(`block-${targets[i].id}`);
          if (el) {
            const r = el.getBoundingClientRect();
            if (r.top >= containerRect.top && r.top <= containerRect.bottom - 20) {
              currentActive = targets[i].id;
              break;
            }
          }
        }
      }

      setActiveOutlineId(currentActive);
    };

    const handleScroll = () => {
      if (!ticking) {
        ticking = true;
        scrollRafRef.current = window.requestAnimationFrame(() => {
          scrollRafRef.current = null;
          computeAndSyncActiveOutline();
          ticking = false;
        });
      }
    };

    const handleEditorFocusIn = (e: Event) => {
      const targetEl = e.target as HTMLElement | null;
      const rowEl = targetEl?.closest('.nraft-block-row[data-block-index]') as HTMLElement | null;
      if (!rowEl) return;
      const idxAttr = rowEl.getAttribute('data-block-index');
      const idx = idxAttr !== null ? parseInt(idxAttr, 10) : -1;
      if (isNaN(idx) || idx < 0 || idx >= blocks.length) return;

      for (let i = idx; i >= 0; i--) {
        if (isStructuralOutlineBlock(blocks[i])) {
          setActiveOutlineId(blocks[i].id);
          return;
        }
      }
      setActiveOutlineId('root');
    };

    const bindScrollTarget = () => {
      const scrollContainer = window.document.querySelector('.nraft-editor-scroll');
      if (!scrollContainer) return false;
      attachedContainer = scrollContainer;
      scrollContainer.addEventListener('scroll', handleScroll, { passive: true });
      scrollContainer.addEventListener('focusin', handleEditorFocusIn);
      computeAndSyncActiveOutline();
      return true;
    };

    if (!bindScrollTarget()) {
      retryRaf = window.requestAnimationFrame(() => {
        bindScrollTarget();
      });
    }

    return () => {
      if (retryRaf !== null) window.cancelAnimationFrame(retryRaf);
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
      if (attachedContainer) {
        attachedContainer.removeEventListener('scroll', handleScroll);
        attachedContainer.removeEventListener('focusin', handleEditorFocusIn);
      }
    };
  }, [activeTab, blocks, document?.id]);

  // 左側邊欄自動位移：當 activeOutlineId 改變時，平滑捲動目錄清單使高亮項目維持於可視區內
  useEffect(() => {
    if (activeTab !== 'outline' || typeof window === 'undefined') return;
    const bodyEl = sidebarBodyRef.current;
    if (!bodyEl) return;

    const outlineItems = Array.from(bodyEl.querySelectorAll('[data-outline-id]')) as HTMLElement[];
    const activeEl = outlineItems.find((el) => el.getAttribute('data-outline-id') === activeOutlineId);
    if (!activeEl) return;

    const bodyRect = bodyEl.getBoundingClientRect();
    const itemRect = activeEl.getBoundingClientRect();

    if (bodyRect.height > 0 && itemRect.height > 0) {
      const margin = 28;
      const isAbove = itemRect.top < bodyRect.top + margin;
      const isBelow = itemRect.bottom > bodyRect.bottom - margin;
      if (isAbove || isBelow) {
        const nextScrollTop = Math.max(
          0,
          bodyEl.scrollTop + (itemRect.top - bodyRect.top) - bodyRect.height * 0.35
        );
        if (typeof bodyEl.scrollTo === 'function') {
          bodyEl.scrollTo({ top: nextScrollTop, behavior: 'smooth' });
        } else {
          bodyEl.scrollTop = nextScrollTop;
        }
      }
    } else if (typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [activeOutlineId, activeTab]);

  // 扁平化搜尋匹配模型 (Tab 4: Find & Replace 精確計數與切片取代)
  interface FlatSearchMatch {
    matchId: string;
    block: Block;
    blockIdx: number;
    matchIndexInBlock: number;
    startOffset: number;
    endOffset: number;
    matchedText: string;
  }

  const effectiveIgnoreDiacritics = ignoreDiacritics && searchPatternType === 'text';

  const flatSearchMatches = useMemo(() => {
    const regex = buildSearchRegex(
      searchDocQuery,
      searchPatternType,
      caseSensitive,
      effectiveIgnoreDiacritics
    );
    if (!regex) return [];

    const matches: FlatSearchMatch[] = [];
    blocks.forEach((b, blockIdx) => {
      const raw =
        b.type === 'link'
          ? [b.meta?.linkTitle, b.meta?.linkDescription, b.meta?.url || b.content]
              .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
              .join(' ')
          : b.content || '';
      if (!raw.trim()) return;

      const hasHtml = /<[a-z/][\s\S]*>/i.test(raw);
      let mIdx = 0;

      if (hasHtml) {
        const plain = raw.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ');
        const hits = findMatchesInSegment(plain, regex, effectiveIgnoreDiacritics);
        for (const hit of hits) {
          matches.push({
            matchId: `${b.id || blockIdx}-${hit.start}-${mIdx}`,
            block: b,
            blockIdx,
            matchIndexInBlock: mIdx++,
            startOffset: hit.start,
            endOffset: hit.end,
            matchedText: hit.matchedText,
          });
        }
      } else {
        const segments = splitMarkdownIntoSearchSegments(raw);
        let segBaseOffset = 0;
        for (const seg of segments) {
          if (seg.searchable) {
            const hits = findMatchesInSegment(seg.text, regex, effectiveIgnoreDiacritics);
            for (const hit of hits) {
              matches.push({
                matchId: `${b.id || blockIdx}-${segBaseOffset + hit.start}-${mIdx}`,
                block: b,
                blockIdx,
                matchIndexInBlock: mIdx++,
                startOffset: segBaseOffset + hit.start,
                endOffset: segBaseOffset + hit.end,
                matchedText: hit.matchedText,
              });
            }
          }
          segBaseOffset += seg.text.length;
        }
      }
    });

    return matches;
  }, [searchDocQuery, blocks, searchPatternType, caseSensitive, effectiveIgnoreDiacritics]);

  // 計算搜尋結果清單（保留每個區塊對應之扁平索引範圍 firstFlatIdx..lastFlatIdx，徹底消除 idx 混淆）
  const searchResults = useMemo(() => {
    const q = searchDocQuery.trim();
    if (!q) return [];
    const list: Array<{
      block: Block;
      blockIdx: number;
      matchesCount: number;
      firstFlatIdx: number;
      lastFlatIdx: number;
    }> = [];
    const blockMap = new Map<
      number,
      {
        block: Block;
        blockIdx: number;
        matchesCount: number;
        firstFlatIdx: number;
        lastFlatIdx: number;
      }
    >();
    flatSearchMatches.forEach((m, flatIdx) => {
      if (!blockMap.has(m.blockIdx)) {
        const entry = {
          block: m.block,
          blockIdx: m.blockIdx,
          matchesCount: 1,
          firstFlatIdx: flatIdx,
          lastFlatIdx: flatIdx,
        };
        blockMap.set(m.blockIdx, entry);
        list.push(entry);
      } else {
        const existing = blockMap.get(m.blockIdx)!;
        existing.matchesCount++;
        existing.lastFlatIdx = flatIdx;
      }
    });
    return list;
  }, [flatSearchMatches, searchDocQuery]);

  const totalMatchesCount = flatSearchMatches.length;

  useEffect(() => {
    if (totalMatchesCount === 0 && currentResultIdx !== 0) {
      setCurrentResultIdx(0);
    } else if (totalMatchesCount > 0 && currentResultIdx >= totalMatchesCount) {
      setCurrentResultIdx(totalMatchesCount - 1);
    }
  }, [totalMatchesCount, currentResultIdx]);

  // 同步「尋找與取代」搜尋條件與當前聚焦項至全域 Signal，驅動主編輯畫布螢光標記
  useEffect(() => {
    const trimmed = searchDocQuery.trim();
    if (activeTab !== 'search' || !trimmed || !document?.id) {
      if (docFindState.value !== null) {
        docFindState.value = null;
      }
      return;
    }

    const safeIdx =
      totalMatchesCount > 0 ? Math.min(currentResultIdx, totalMatchesCount - 1) : 0;
    const activeMatch = flatSearchMatches[safeIdx] || null;
    docFindState.value = {
      docId: document.id,
      query: searchDocQuery,
      patternType: searchPatternType,
      caseSensitive,
      ignoreDiacritics,
      activeBlockId: activeMatch?.block?.id || null,
      activeMatchIndexInBlock: activeMatch?.matchIndexInBlock ?? 0,
      activeFlatIndex: safeIdx,
      totalMatches: totalMatchesCount,
      jumpSeq: findJumpSeq,
    };
  }, [
    activeTab,
    searchDocQuery,
    searchPatternType,
    caseSensitive,
    ignoreDiacritics,
    document?.id,
    flatSearchMatches,
    currentResultIdx,
    totalMatchesCount,
    findJumpSeq,
  ]);

  // 側邊欄卸載（切回工作區資料夾列或離開編輯器）時立即清除畫布螢光標記
  useEffect(() => {
    return () => {
      if (docFindState.value !== null) {
        docFindState.value = null;
      }
    };
  }, []);

  // 上一個 / 下一個匹配項切換
  const handlePrevResult = () => {
    if (totalMatchesCount === 0) return;
    const nextIdx = (currentResultIdx - 1 + totalMatchesCount) % totalMatchesCount;
    setCurrentResultIdx(nextIdx);
    setFindJumpSeq((s) => s + 1);
    if (flatSearchMatches[nextIdx]) {
      onJumpToBlock(flatSearchMatches[nextIdx].block.id);
    }
  };

  const handleNextResult = () => {
    if (totalMatchesCount === 0) return;
    const nextIdx = (currentResultIdx + 1) % totalMatchesCount;
    setCurrentResultIdx(nextIdx);
    setFindJumpSeq((s) => s + 1);
    if (flatSearchMatches[nextIdx]) {
      onJumpToBlock(flatSearchMatches[nextIdx].block.id);
    }
  };

  // 取代當前聚焦項 (保護 Markdown 連結與 docId)
  const handleReplaceCurrent = () => {
    if ((!onUpdateBlocks && !onUpdateDocument) || totalMatchesCount === 0) return;
    const current = flatSearchMatches[currentResultIdx] || flatSearchMatches[0];
    if (!current) return;

    const targetBlock = blocks[current.blockIdx];
    if (!targetBlock) return;
    // 保護連結卡片與圖片的原始 URL，避免取代破壞超連結位址
    if (targetBlock.type === 'link' || targetBlock.type === 'image') return;

    const raw = targetBlock.content || '';
    const regex = buildSearchRegex(
      searchDocQuery,
      searchPatternType,
      caseSensitive,
      effectiveIgnoreDiacritics
    );
    if (!regex) return;

    const newContent = replaceNthMatch(
      raw,
      regex,
      current.matchIndexInBlock,
      replaceQuery,
      undefined,
      undefined,
      effectiveIgnoreDiacritics
    );

    const newBlocks = blocks.map((b, idx) => {
      if (idx !== current.blockIdx) return b;
      return {
        ...b,
        content: newContent,
      };
    });
    if (onUpdateBlocks) onUpdateBlocks(newBlocks);
    if (onUpdateDocument && document) onUpdateDocument({ ...document, blocks: newBlocks });
  };

  // 全部取代 (保護 Markdown 連結與 docId，使用切片組裝杜絕 $1 injection)
  const handleReplaceAll = () => {
    if ((!onUpdateBlocks && !onUpdateDocument) || totalMatchesCount === 0) return;
    const regex = buildSearchRegex(
      searchDocQuery,
      searchPatternType,
      caseSensitive,
      effectiveIgnoreDiacritics
    );
    if (!regex) return;

    const newBlocks = blocks.map((b) => {
      if (b.type === 'link' || b.type === 'image') return b;
      return {
        ...b,
        content: b.content ? replaceAllMatches(b.content, regex, replaceQuery, effectiveIgnoreDiacritics) : b.content,
      };
    });
    if (onUpdateBlocks) onUpdateBlocks(newBlocks);
    if (onUpdateDocument && document) onUpdateDocument({ ...document, blocks: newBlocks });
  };

  // 匹配文字高亮 Snippet（徹底避免共用 'g' flag regex.test 的 lastIndex 錯亂，並完整支援 Regex 與忽略變音符號）
  const renderHighlightedSnippet = (text: string, query: string) => {
    const regex = buildSearchRegex(query, searchPatternType, caseSensitive, effectiveIgnoreDiacritics);
    if (!regex || !text) return text;
    const hits = findMatchesInSegment(text, regex, effectiveIgnoreDiacritics);
    if (hits.length === 0) return text;

    const nodes: Array<string | h.JSX.Element> = [];
    let cursor = 0;
    hits.forEach((hit, idx) => {
      if (hit.start > cursor) {
        nodes.push(text.slice(cursor, hit.start));
      }
      nodes.push(
        <mark key={`hl-${idx}-${hit.start}`} class="nui-search-highlight">
          {text.slice(hit.start, hit.end)}
        </mark>
      );
      cursor = hit.end;
    });
    if (cursor < text.length) {
      nodes.push(text.slice(cursor));
    }
    return nodes;
  };

  // 手勢向左滑動關閉大綱抽屜 (Swipe left to close drawer)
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
    if (deltaX < -45 && Math.abs(deltaY) < 70 && isTabletDown.value) {
      sidebarCollapsed.value = true;
    }
    touchStartX.current = null;
    touchStartY.current = null;
  };

  // ESC 鍵關閉大綱側邊欄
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

  const formatRelativeTime = (ts?: number) => {
    if (!ts) return '剛剛';
    const diff = Date.now() - ts;
    const mins = Math.floor(diff / 60000);
    if (mins < 60) return `${Math.max(1, mins)} 分鐘前`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours} 小時前`;
    const days = Math.floor(hours / 24);
    if (days < 365) return `${days} 天前`;
    const years = Math.floor(days / 365);
    return `${years} 年前`;
  };

  const filteredSearchBlocks = searchDocQuery.trim()
    ? blocks.filter((b) =>
        b.content?.toLowerCase().includes(searchDocQuery.toLowerCase())
      )
    : [];

  // 自動預加載所有子頁面/卡片的文檔資訊（優先採用全域最新快取，避免過期局部快取遮蔽更新）
  useEffect(() => {
    if (!document) return;
    let isMounted = true;
    const cardPageBlocks = blocks.filter(
      (b) =>
        b.type === 'card' ||
        b.type === 'page' ||
        b.meta?.group === 'card' ||
        b.meta?.group === 'page'
    );

    cardPageBlocks.forEach(async (b) => {
      const subId = b.meta?.subDocId;
      if (!subId || subId === document.id) return;
      const preloaded = sharedDocsCache.value[subId];
      const existingLocal = subDocsCache[subId];
      if (preloaded) {
        if (!existingLocal || (preloaded.updatedAt || 0) > (existingLocal.updatedAt || 0)) {
          setSubDocsCache((prev) =>
            prev[subId] === preloaded ? prev : { ...prev, [subId]: preloaded }
          );
        }
        return;
      }
      if (existingLocal) return;
      const loaded = await ensureSubDocLoaded(subId, document.workspaceId);
      if (loaded && isMounted) {
        setSubDocsCache((prev) => ({ ...prev, [subId]: loaded }));
      }
    });

    return () => {
      isMounted = false;
    };
  }, [document?.id, blocks, sharedDocsCache.value]);

  // 切換卡片/頁面的展開收合
  const toggleCardExpand = async (blockId: string, subDocId?: string) => {
    const next = new Set(expandedCardIds);
    const willExpand = !next.has(blockId);
    if (willExpand) {
      next.add(blockId);
    } else {
      next.delete(blockId);
    }
    setExpandedCardIds(next);

    // 若尚未快取子文檔，立即嘗試載入
    if (willExpand && subDocId && !getLatestSubDoc(subDocId)) {
      const loaded = await ensureSubDocLoaded(subDocId, document?.workspaceId);
      if (loaded && isMountedRef.current) {
        setSubDocsCache((prev) => ({ ...prev, [subDocId]: loaded }));
      }
    }
  };

  // 點擊文件名稱：加粗（不縮排），平滑定位滾動至視窗最頂端
  const handleDocTitleClick = () => {
    manualJumpUntilRef.current = Date.now() + 650;
    setActiveOutlineId('root');
    if (typeof window !== 'undefined') {
      const scrollContainer = window.document.querySelector('.nraft-editor-scroll');
      if (scrollContainer) {
        scrollContainer.scrollTo({ top: 0, behavior: 'smooth' });
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    closeSidebarIfMobile();
  };

  // 點擊卡片/頁面：統一交由 onSelectDoc 管理 Hash 與歷史，絕不直接改寫 window.location.hash 觸發競態
  const handleCardPageClick = (subDocId?: string, blockId?: string) => {
    if (blockId) {
      manualJumpUntilRef.current = Date.now() + 650;
      setActiveOutlineId(blockId);
    }
    if (subDocId) {
      if (onSelectDoc) {
        onSelectDoc(subDocId);
      }
    } else if (blockId) {
      onJumpToBlock(blockId);
    }
    closeSidebarIfMobile();
  };

  // 點擊展開的子頁面內的大標題：先經由 onSelectDoc 進入子頁面，再安全重試定位捲動
  const handleSubDocHeadingClick = (subDocId: string, childBlockId: string) => {
    manualJumpUntilRef.current = Date.now() + 650;
    setActiveOutlineId(childBlockId);
    if (onSelectDoc) {
      onSelectDoc(subDocId);
    }
    if (tryScrollTimerRef.current) {
      clearTimeout(tryScrollTimerRef.current);
      tryScrollTimerRef.current = null;
    }
    const tryScroll = (attempts = 0) => {
      if (typeof window === 'undefined' || !isMountedRef.current) return;
      const el = window.document.getElementById(`block-${childBlockId}`);
      if (el) {
        tryScrollTimerRef.current = null;
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else if (attempts < 6) {
        tryScrollTimerRef.current = setTimeout(() => {
          tryScrollTimerRef.current = null;
          tryScroll(attempts + 1);
        }, 80);
      }
    };
    tryScroll();
    closeSidebarIfMobile();
  };

  // 檢查卡片/頁面是否擁有內部資訊架構（防循環參照與超深遞迴）
  const checkHasStructure = (
    b: Block,
    visited: Set<string> = new Set(document?.id ? [document.id] : []),
    depth = 0
  ): boolean => {
    if (depth >= MAX_OUTLINE_DEPTH) return false;
    const subId = b.meta?.subDocId;
    if (!subId || visited.has(subId)) return false;
    const cachedDoc = getLatestSubDoc(subId);
    if (cachedDoc) {
      const subBlocks = cachedDoc.blocks || [];
      return subBlocks.some((child) => isStructuralOutlineBlock(child));
    }
    // 若有 subDocId，在非同步載入完成前預設支持展開
    return true;
  };

  // ──────────────────────────────────────────
  // 遞迴渲染資訊架構樹狀層級（含 visited 循環參照與最大深度 MAX_OUTLINE_DEPTH 防護）
  // ──────────────────────────────────────────
  const renderOutlineTree = (
    itemList: Block[],
    parentSubId?: string,
    depth = 0,
    visited: Set<string> = new Set(document?.id ? [document.id] : [])
  ) => {
    if (depth > MAX_OUTLINE_DEPTH) return null;
    const structuralBlocks = itemList.filter((b) => isStructuralOutlineBlock(b));

    if (structuralBlocks.length === 0) {
      if (depth === 0) {
        return (
          <div class="nraft-outline-empty">
            使用標題、頁面或卡片建立目錄。
          </div>
        );
      }
      return null;
    }

    return (
      <div class={`nraft-outline-tree ${depth > 0 ? 'nraft-outline-children-list' : ''}`}>
        {structuralBlocks.map((blk) => {
          const isSelected = activeOutlineId === blk.id;
          const isCardOrPage =
            blk.type === 'card' ||
            blk.type === 'page' ||
            blk.meta?.group === 'card' ||
            blk.meta?.group === 'page';

          if (!isCardOrPage) {
            // Heading: 階層縮排規則
            // 大標題（level 1）: 不縮排
            // 副標題（level 2）: 縮排一個全型中文字元 (1em)
            // 標題（level 3）: 縮排兩個全型中文字元 (2em)
            const level = (blk as any).type === 'h1' ? 1 : (blk as any).type === 'h2' ? 2 : (blk as any).type === 'h3' ? 3 : (blk.meta?.level || 1);
            const levelClass =
              level === 1
                ? 'nraft-outline-item--h1'
                : level === 2
                ? 'nraft-outline-item--h2'
                : 'nraft-outline-item--h3';

            // 若處於巢狀子頁面內，在原縮排基礎上加上深度 offset，並夾緊上限 5em 防止深層子頁擠扁標題
            const indentEm = Math.min((level === 1 ? 0 : level === 2 ? 1 : 2) + depth, 5);
            const paddingLeft = indentEm > 0 ? `calc(8px + ${indentEm}em)` : '8px';

            const rawText = cleanContent(blk.content);
            const defaultLabel = level === 1 ? '大標題' : level === 2 ? '副標題' : '標題';
            const displayTitle = rawText || defaultLabel;

            return (
              <div
                key={blk.id}
                data-outline-id={blk.id}
                aria-current={isSelected ? 'true' : undefined}
                class={`nraft-outline-item nraft-outline-heading ${levelClass} ${isSelected ? 'nraft-outline-item--active nraft-outline-heading--active' : ''}`}
                style={{ paddingLeft }}
                onClick={() => {
                  if (parentSubId) {
                    navigateToSubDocWithBreadcrumb(parentSubId, blk.id);
                  } else {
                    manualJumpUntilRef.current = Date.now() + 650;
                    setActiveOutlineId(blk.id);
                    onJumpToBlock(blk.id);
                    closeSidebarIfMobile();
                  }
                }}
                title={displayTitle}
              >
                <span class="nraft-outline-item__text">{displayTitle}</span>
              </div>
            );
          }

          // 卡片或頁面（優先讀取最新全域快取，遇循環參照或超深停止展開）
          const subDocId = blk.meta?.subDocId;
          const isCyclicRef = Boolean(subDocId && visited.has(subDocId));
          const cachedSubDoc = getLatestSubDoc(subDocId);
          const metaTitle = subDocId ? workspaceMeta.value?.docMeta?.[subDocId]?.title : undefined;
          const rawTitle = cleanContent(cachedSubDoc?.title || metaTitle || blk.meta?.cardTitle || blk.content);
          const cardTitle = cleanCardTitle(rawTitle);
          const isPage = blk.type === 'page' || blk.meta?.group === 'page';
          const hasStructure = !isCyclicRef && depth < MAX_OUTLINE_DEPTH && checkHasStructure(blk, visited, depth);
          const isExpanded = expandedCardIds.has(blk.id);

          const cardIndentEm = Math.min(depth, 5);
          const cardPaddingLeft = cardIndentEm > 0 ? `calc(8px + ${cardIndentEm}em)` : '8px';

          return (
            <Fragment key={blk.id}>
              <div
                data-outline-id={blk.id}
                aria-current={isSelected ? 'true' : undefined}
                class={`nraft-outline-item nraft-outline-item--card-page ${isSelected ? 'nraft-outline-item--active' : ''}`}
                style={{ paddingLeft: cardPaddingLeft }}
                onClick={() => {
                  if (subDocId) {
                    manualJumpUntilRef.current = Date.now() + 650;
                    setActiveOutlineId(blk.id);
                    navigateToSubDocWithBreadcrumb(subDocId);
                  } else {
                    handleCardPageClick(undefined, blk.id);
                  }
                }}
                title={cardTitle}
              >
                {/* 如果卡片或是頁面裡面也有資訊架構的話，icon前面提供一個">"線段樣式的icon，點擊後展開卡片/頁面的資訊架構。預設默認不展開 */}
                {hasStructure ? (
                  <button
                    type="button"
                    class="nraft-outline-chevron-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleCardExpand(blk.id, subDocId);
                    }}
                    title={isExpanded ? '收合資訊架構' : '展開資訊架構'}
                  >
                    <OutlineChevronIcon isExpanded={isExpanded} />
                  </button>
                ) : (
                  <span class="nraft-outline-chevron-spacer" />
                )}

                {/* 卡片、頁面的前面需要增加icon（線段樣式的icon，不使用表情符號） */}
                {isPage ? <OutlinePageIcon /> : <OutlineCardIcon />}

                <span class="nraft-outline-item__text">{cardTitle}</span>
              </div>

              {/* 展開的子資訊架構（防循環參照與超深堆疊溢位） */}
              {isExpanded && subDocId && !isCyclicRef && depth < MAX_OUTLINE_DEPTH && cachedSubDoc && (() => {
                const nextVisited = new Set(visited);
                nextVisited.add(subDocId);
                return renderOutlineTree(
                  cachedSubDoc.blocks || [],
                  subDocId,
                  depth + 1,
                  nextVisited
                );
              })()}
            </Fragment>
          );
        })}
      </div>
    );
  };

  // 安全防禦：若未傳入 document
  if (!document) {
    return (
      <aside class={`nraft-outline-sidebar ${isSharedView ? 'nraft-outline-sidebar--shared' : ''}`}>
        <div class="nraft-outline-sidebar__header">
          <span class="nraft-outline-sidebar__loading">正在載入目錄...</span>
        </div>
      </aside>
    );
  }

  return (
    <Fragment>
      {renderBackdrop && !sidebarCollapsed.value && isTabletDown.value && (
        <div
          class="nraft-sidebar-backdrop"
          onClick={() => (sidebarCollapsed.value = true)}
          aria-label="點擊關閉大綱側邊欄"
        />
      )}
      <aside
        class={`nraft-outline-sidebar ${isSharedView ? 'nraft-outline-sidebar--shared' : ''}`}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
      >
        {/* 移動端頂部標題與關閉按鈕 */}
        <div class="nraft-sidebar-mobile-header">
          <div class="nraft-sidebar-mobile-title">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <line x1="8" y1="6" x2="21" y2="6" />
              <line x1="8" y1="12" x2="21" y2="12" />
              <line x1="8" y1="18" x2="21" y2="18" />
              <line x1="3" y1="6" x2="3.01" y2="6" />
              <line x1="3" y1="12" x2="3.01" y2="12" />
              <line x1="3" y1="18" x2="3.01" y2="18" />
            </svg>
            <span>文件大綱</span>
          </div>
          <button
            type="button"
            class="nraft-sidebar-close-btn"
            onClick={() => (sidebarCollapsed.value = true)}
            title="關閉大綱"
            aria-label="關閉大綱"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>


        {/* 頂部文檔資訊 (文檔名稱與時間) */}
        <div class="nraft-outline-sidebar__header">
          <div class="nraft-outline-sidebar__icon">
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.75"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
            </svg>
          </div>
          <div class="nraft-outline-sidebar__doc-info">
            {(() => {
              const raw = cleanContent(document?.title);
              const safeTitle = (!raw || raw === '未命名筆記' || raw === '無標題文件') ? '未命名頁面' : raw;
              return (
                <Fragment>
                  <span class="doc-title">{safeTitle}</span>
                  <span class="doc-time">
                    {isSharedView
                      ? `公開分享 • ${formatRelativeTime(document?.updatedAt)}`
                      : formatRelativeTime(document?.updatedAt)}
                  </span>
                </Fragment>
              );
            })()}
          </div>
        </div>

      {/* 4 個大綱功能按鈕列 (清單 / 任務 / 附件 / 搜尋，統一 18x18px 單色線段 SVG) */}
      <div class="nraft-outline-tabs">
        <button
          class={`nraft-outline-tab-btn ${activeTab === 'outline' ? 'nraft-outline-tab-btn--active' : ''}`}
          onClick={() => setActiveTab('outline')}
          title="文件目錄大綱"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <line x1="8" y1="6" x2="21" y2="6" />
            <line x1="8" y1="12" x2="21" y2="12" />
            <line x1="8" y1="18" x2="21" y2="18" />
            <line x1="3" y1="6" x2="3.01" y2="6" />
            <line x1="3" y1="12" x2="3.01" y2="12" />
            <line x1="3" y1="18" x2="3.01" y2="18" />
          </svg>
        </button>
        <button
          class={`nraft-outline-tab-btn ${activeTab === 'todo' ? 'nraft-outline-tab-btn--active' : ''}`}
          onClick={() => setActiveTab('todo')}
          title="任務待辦清單"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="9 11 12 14 22 4" />
            <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
          </svg>
          {(() => {
            const subTodos = subDocTaskGroups.flatMap((g) => g.todos);
            const badgeTotal = (document?.isTask ? 1 : 0) + todoBlocks.length + subTodos.length;
            if (badgeTotal === 0) return null;
            const badgeDone =
              (document?.isTask && document.taskChecked ? 1 : 0) +
              todoBlocks.filter((b) => b.meta?.checked).length +
              subTodos.filter((b) => b.meta?.checked).length;
            return (
              <span class="nui-tab-badge">
                {badgeDone}/{badgeTotal}
              </span>
            );
          })()}
        </button>
        <button
          class={`nraft-outline-tab-btn ${activeTab === 'files' ? 'nraft-outline-tab-btn--active' : ''}`}
          onClick={() => setActiveTab('files')}
          title="檔案附件"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
          </svg>
        </button>
        <button
          class={`nraft-outline-tab-btn ${activeTab === 'search' ? 'nraft-outline-tab-btn--active' : ''}`}
          onClick={() => setActiveTab('search')}
          title="文檔內搜尋"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
        </button>
      </div>

      {/* 目錄本體清單 */}
      <div ref={sidebarBodyRef} class="nraft-outline-sidebar__body">
        {/* 1. 大綱目錄 (完全對齊附圖 1 與附圖 2：加粗文件名稱、階層縮排、線段 icon 與展開收合) */}
        {activeTab === 'outline' && (
          <div class="nraft-outline-list">
            <div class="nraft-outline-section-label">目錄</div>

            <div>
              {/* 需求規定：文件名稱需要加粗（不縮排，無標題時顯示未命名頁面） */}
              {(() => {
                const raw = cleanContent(document?.title);
                const safeTitle = (!raw || raw === '未命名筆記' || raw === '無標題文件') ? '未命名頁面' : raw;
                return (
                  <div
                    data-outline-id="root"
                    aria-current={activeOutlineId === 'root' ? 'true' : undefined}
                    class={`nraft-outline-item nraft-outline-item--doc-title ${activeOutlineId === 'root' ? 'nraft-outline-item--active' : ''}`}
                    onClick={handleDocTitleClick}
                    title={safeTitle}
                  >
                    <span class="nraft-outline-item__text nraft-outline-item__text--bold">
                      {safeTitle}
                    </span>
                  </div>
                );
              })()}

              {/* 資訊架構階層項目 (大標題不縮排、副標題縮排1個全型中文字元、標題縮排2個全型中文字元、卡片/頁面線段icon與展開">") */}
              {renderOutlineTree(blocks, undefined, 0)}
            </div>
          </div>
        )}

        {/* 2. 任務列表 */}
        {activeTab === 'todo' && (() => {
          const allSubTodos = subDocTaskGroups.flatMap((g) => g.todos);
          const totalTasksCount = (document?.isTask ? 1 : 0) + todoBlocks.length + allSubTodos.length;
          const completedTasksCount =
            (document?.isTask && document.taskChecked ? 1 : 0) +
            todoBlocks.filter((b) => b.meta?.checked).length +
            allSubTodos.filter((b) => b.meta?.checked).length;

          const matchesTaskFilter = (isDone: boolean) => {
            if (taskFilter === 'pending') return !isDone;
            if (taskFilter === 'done') return isDone;
            return showCompletedTasks || !isDone;
          };

          const isDocTaskVisible = document?.isTask && matchesTaskFilter(!!document.taskChecked);
          const filteredTodos = todoBlocks.filter((blk) => matchesTaskFilter(!!blk.meta?.checked));
          const filteredSubGroups = subDocTaskGroups
            .map((g) => ({
              ...g,
              todos: g.todos.filter((cb) => matchesTaskFilter(!!cb.meta?.checked)),
            }))
            .filter((g) => g.todos.length > 0);
          const hasAnySubGroup = filteredSubGroups.length > 0;
          const rootGroupTitle = cleanContent(document?.title || '') || '無標題頁面';

          const resolveTodoDisplayTitle = (blk: Block): string => {
            const sid = typeof blk.meta?.subDocId === 'string' ? blk.meta.subDocId.trim() : '';
            if (sid) {
              const cachedSub = getLatestSubDoc(sid);
              const metaTitle = workspaceMeta.value?.docMeta?.[sid]?.title;
              const candidate =
                (cachedSub?.title && cleanCardTitle(cachedSub.title) !== '無標題' ? cachedSub.title : '') ||
                (metaTitle && cleanCardTitle(metaTitle) !== '無標題' ? metaTitle : '') ||
                blk.meta?.cardTitle ||
                blk.content ||
                '';
              const cleaned = cleanCardTitle(candidate);
              return cleaned === '無標題' ? '待辦事項' : cleaned;
            }
            return cleanContent(blk.content) || '待辦事項';
          };

          return (
            <div class="nraft-outline-task-view">
              <div class="outline-task-heading-row">
                <div class="outline-task-heading-left">
                  <span class="heading-label">任務</span>
                  {totalTasksCount > 0 && (
                    <span class="outline-task-badge">
                      {completedTasksCount} / {totalTasksCount} 完成
                    </span>
                  )}
                </div>
                <div class="heading-more-wrap">
                  <button
                    class="heading-more-btn"
                    onClick={() => setShowTaskMenu(!showTaskMenu)}
                    title="更多操作"
                  >
                    ···
                  </button>
                  {showTaskMenu && (
                    <div class="outline-task-dropdown-menu">
                      <label class="dropdown-menu-item">
                        <input
                          type="checkbox"
                          checked={showCompletedTasks}
                          onChange={(e) =>
                            setShowCompletedTasks((e.target as HTMLInputElement).checked)
                          }
                        />
                        <span>顯示已完成的任務</span>
                      </label>
                    </div>
                  )}
                </div>
              </div>

              {/* All / Pending / Done 快速過濾膠囊 */}
              <div class="outline-task-filter-pills">
                <button
                  type="button"
                  class={`task-filter-pill nui-task-filter-pill ${taskFilter === 'all' ? 'active' : ''}`}
                  onClick={() => setTaskFilter('all')}
                >
                  全部 ({totalTasksCount})
                </button>
                <button
                  type="button"
                  class={`task-filter-pill nui-task-filter-pill ${taskFilter === 'pending' ? 'active' : ''}`}
                  onClick={() => setTaskFilter('pending')}
                >
                  待辦 ({totalTasksCount - completedTasksCount})
                </button>
                <button
                  type="button"
                  class={`task-filter-pill nui-task-filter-pill ${taskFilter === 'done' ? 'active' : ''}`}
                  onClick={() => setTaskFilter('done')}
                >
                  已完成 ({completedTasksCount})
                </button>
              </div>

              {/* 母頁分組標題（存在任務時顯示目前頁面標題，與下方詳情頁子分組形成清楚階層） */}
              {(isDocTaskVisible || filteredTodos.length > 0) && hasAnySubGroup && (
                <div
                  class="outline-task-subgroup"
                  data-testid="outline-task-group-root"
                  onClick={handleDocTitleClick}
                >
                  {rootGroupTitle}
                </div>
              )}

              {/* 若當前文檔本身就是任務 */}
              {isDocTaskVisible && (
                <div
                  class="outline-task-row nui-task-item outline-task-row--active"
                  onClick={handleDocTitleClick}
                >
                  <span
                    class={`task-round-checkbox ${document.taskChecked ? 'checked' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!isReadOnlyTasks && onToggleTaskChecked) onToggleTaskChecked();
                    }}
                    title="切換任務完成狀態"
                  >
                    {document.taskChecked ? (
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    ) : ''}
                  </span>
                  <span class={`task-row-text ${document.taskChecked ? 'done' : ''}`}>
                    {cleanContent(document.title) || '早上去吃飯'}
                  </span>
                </div>
              )}

              {/* 文檔內的待辦區塊 (支援過濾已完成任務；含詳情頁任務自動顯示子頁最新標題) */}
              {filteredTodos.map((blk) => (
                <div
                  key={blk.id}
                  class="outline-task-row nui-task-item"
                  onClick={() => {
                    onJumpToBlock(blk.id);
                    closeSidebarIfMobile();
                  }}
                >
                  <span
                    class={`task-round-checkbox ${blk.meta?.checked ? 'checked' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!isReadOnlyTasks && onToggleTodo) onToggleTodo(blk.id);
                    }}
                    title="切換待辦狀態"
                  >
                    {blk.meta?.checked ? (
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    ) : ''}
                  </span>
                  <span class={`task-row-text ${blk.meta?.checked ? 'done' : ''}`}>
                    {resolveTodoDisplayTitle(blk)}
                  </span>
                </div>
              ))}

              {/* 具詳情頁任務／子頁面內的子任務分組（對標 Craft.do 左側分組清單） */}
              {filteredSubGroups.map((group) => (
                <div
                  key={group.subDocId}
                  class="outline-task-subdoc-group"
                  data-testid={`outline-task-subgroup-${group.subDocId}`}
                >
                  <button
                    type="button"
                    class="outline-task-subgroup outline-task-subgroup--clickable"
                    onClick={() => navigateToSubDocWithBreadcrumb(group.subDocId)}
                    title={`開啟「${group.title}」詳情頁`}
                  >
                    {group.title}
                  </button>
                  {group.todos.map((childBlk) => (
                    <div
                      key={`${group.subDocId}-${childBlk.id}`}
                      class="outline-task-row nui-task-item outline-task-row--sub"
                      data-testid={`outline-subtask-row-${group.subDocId}-${childBlk.id}`}
                      onClick={() => navigateToSubDocWithBreadcrumb(group.subDocId, childBlk.id)}
                    >
                      <span
                        class={`task-round-checkbox ${childBlk.meta?.checked ? 'checked' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (!isReadOnlyTasks && onToggleSubDocTodo) {
                            onToggleSubDocTodo(group.subDocId, childBlk.id);
                          }
                        }}
                        title="切換子待辦狀態"
                      >
                        {childBlk.meta?.checked ? (
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                        ) : ''}
                      </span>
                      <span class={`task-row-text ${childBlk.meta?.checked ? 'done' : ''}`}>
                        {cleanContent(childBlk.content) || '待辦事項'}
                      </span>
                    </div>
                  ))}
                </div>
              ))}

              {!isDocTaskVisible && filteredTodos.length === 0 && !hasAnySubGroup && (
                <div class="nraft-outline-empty">此文件中的任務將會顯示在這裡。</div>
              )}
            </div>
          );
        })()}

        {/* 3. 檔案附件 (Tab 3: Attachments) */}
        {activeTab === 'files' && (
          <div class="nraft-outline-list outline-attachments-tab">
            <div class="nraft-outline-section-label nraft-outline-section-label--split">
              <span>檔案附件</span>
              {attachments.length > 0 && (
                <span class="attachments-count-badge">{attachments.length} 個附件</span>
              )}
            </div>
            {attachments.length === 0 ? (
              <div class="nraft-outline-empty">暫無檔案附件</div>
            ) : (
              <div class="outline-attachments-list">
                {attachments.map((att) => (
                  <div
                    key={att.id}
                    class="outline-attachment-item nui-attachment-item"
                    onClick={() => {
                      if (att.blockId) {
                        onJumpToBlock(att.blockId);
                        closeSidebarIfMobile();
                      }
                    }}
                    title="點擊定位至該區塊"
                  >
                    <div class="attachment-thumb-wrap">
                      {att.type === 'cover' || att.type === 'image' ? (
                        att.url ? (
                          <img src={att.url} alt={att.name} class="attachment-thumb-img" />
                        ) : (
                          <span class="attachment-type-icon">
                            <ImageIcon size={15} />
                          </span>
                        )
                      ) : (
                        <span class="attachment-type-icon">
                          <PaperclipIcon size={15} />
                        </span>
                      )}
                    </div>
                    <div class="attachment-meta-info">
                      <div class="attachment-name" title={att.name}>{att.name}</div>
                      <div class="attachment-sub">
                        {att.size ? formatBytes(att.size) : (att.type === 'cover' ? '封面圖' : '附件')}
                      </div>
                    </div>
                    <div class="attachment-actions" onClick={(e) => e.stopPropagation()}>
                      {att.url && isSafeMediaUrl(att.url) && (
                        <button
                          type="button"
                          class="attachment-action-btn"
                          title="下載檔案"
                          aria-label="下載檔案"
                          onClick={() => {
                            if (!att.url || !isSafeMediaUrl(att.url)) return;
                            const a = window.document.createElement('a');
                            a.href = att.url;
                            a.rel = 'noopener noreferrer';
                            a.download = att.name;
                            a.click();
                          }}
                        >
                          <DownloadIcon size={13} />
                        </button>
                      )}
                      {att.url && isSafeMediaUrl(att.url) && (
                        <button
                          type="button"
                          class="attachment-action-btn"
                          title="複製連結"
                          aria-label="複製連結"
                          onClick={() => {
                            if (!att.url || !isSafeMediaUrl(att.url)) return;
                            void copyTextWithFallback(att.url).then((ok) => {
                              toastMessage.value = {
                                text: ok ? '已複製檔案連結至剪貼簿' : '複製檔案連結失敗，請稍後再試',
                              };
                            });
                          }}
                        >
                          <LinkIcon size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 4. 文檔內全文搜尋 (100% 像素級對齊圖 2、圖 3、圖 4 原廠設計) */}
        {activeTab === 'search' && (
          <div class="nraft-outline-search-view">
            {/* 模式切換與選項列 (圖 2、圖 3) */}
            <div class="nui-search-toolbar-row">
              <div class="nui-search-mode-dropdown-wrap">
                <button
                  type="button"
                  class="nui-search-mode-btn"
                  onClick={() => {
                    setShowSearchModeMenu(!showSearchModeMenu);
                    setShowSearchOptionsMenu(false);
                  }}
                >
                  <span>{searchMode === 'find' ? '尋找' : '尋找與取代'}</span>
                  <span class="mode-arrow"><ChevronDownIcon size={13} /></span>
                </button>

                {showSearchModeMenu && (
                  <div class="nui-search-menu-popover">
                    <button
                      type="button"
                      class={`nui-search-menu-item ${searchMode === 'find' ? 'active' : ''}`}
                      onClick={() => {
                        setSearchMode('find');
                        setShowSearchModeMenu(false);
                      }}
                    >
                      <span>尋找</span>
                      {searchMode === 'find' && <span class="check-icon">✓</span>}
                    </button>
                    <button
                      type="button"
                      class={`nui-search-menu-item ${searchMode === 'find_replace' ? 'active' : ''}`}
                      onClick={() => {
                        setSearchMode('find_replace');
                        setShowSearchModeMenu(false);
                      }}
                    >
                      <span>尋找與取代</span>
                      {searchMode === 'find_replace' && <span class="check-icon">✓</span>}
                    </button>
                  </div>
                )}
              </div>

              {/* 過濾設定選項按鈕 (圖 3) */}
              <div class="nui-search-options-dropdown-wrap">
                <button
                  type="button"
                  class={`nui-search-options-btn ${showSearchOptionsMenu ? 'active' : ''}`}
                  onClick={() => {
                    setShowSearchOptionsMenu(!showSearchOptionsMenu);
                    setShowSearchModeMenu(false);
                  }}
                  title="搜尋設定"
                  aria-label="搜尋設定"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <line x1="4" y1="21" x2="4" y2="14" />
                    <line x1="4" y1="10" x2="4" y2="3" />
                    <line x1="12" y1="21" x2="12" y2="12" />
                    <line x1="12" y1="8" x2="12" y2="3" />
                    <line x1="20" y1="21" x2="20" y2="16" />
                    <line x1="20" y1="12" x2="20" y2="3" />
                    <line x1="1" y1="14" x2="7" y2="14" />
                    <line x1="9" y1="8" x2="15" y2="8" />
                    <line x1="17" y1="16" x2="23" y2="16" />
                  </svg>
                </button>

                {showSearchOptionsMenu && (
                  <div class="nui-search-menu-popover nui-search-menu-popover--options">
                    <button
                      type="button"
                      class="nui-search-menu-item"
                      onClick={() => setSearchScope('full')}
                    >
                      <span>完整文件</span>
                      {searchScope === 'full' && <span class="check-icon">✓</span>}
                    </button>
                    <button
                      type="button"
                      class="nui-search-menu-item"
                      onClick={() => setSearchScope('current_page')}
                    >
                      <span>這一頁</span>
                      {searchScope === 'current_page' && <span class="check-icon">✓</span>}
                    </button>

                    <div class="nui-search-menu-divider" />

                    <button
                      type="button"
                      class="nui-search-menu-item"
                      onClick={() => setSearchPatternType('text')}
                    >
                      <span>文字</span>
                      {searchPatternType === 'text' && <span class="check-icon">✓</span>}
                    </button>
                    <button
                      type="button"
                      class="nui-search-menu-item"
                      onClick={() => setSearchPatternType('regex')}
                    >
                      <span>正規表示式</span>
                      {searchPatternType === 'regex' && <span class="check-icon">✓</span>}
                    </button>

                    <div class="nui-search-menu-divider" />

                    <button
                      type="button"
                      class="nui-search-menu-item"
                      onClick={() => setCaseSensitive(!caseSensitive)}
                    >
                      <span>區分大小寫</span>
                      {caseSensitive && <span class="check-icon">✓</span>}
                    </button>
                    <button
                      type="button"
                      class="nui-search-menu-item"
                      onClick={() => setIgnoreDiacritics(!ignoreDiacritics)}
                    >
                      <span>忽略變音符號（例如 ä = a）</span>
                      {ignoreDiacritics && <span class="check-icon">✓</span>}
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* 搜尋輸入框 (帶紫色細外框，Placeholder: 在頁面上尋找文字) */}
            <div class="nui-search-inputs-area">
              <div class="nui-search-box-pill">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="search-lens">
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
                <input
                  type="text"
                  placeholder="在頁面上尋找文字"
                  value={searchDocQuery}
                  onInput={(e) => {
                    setSearchDocQuery((e.target as HTMLInputElement).value);
                    setCurrentResultIdx(0);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      if (e.shiftKey) {
                        handlePrevResult();
                      } else {
                        handleNextResult();
                      }
                    }
                  }}
                  class="nui-search-native-input"
                  autoFocus
                />
                {searchDocQuery && (
                  <button
                    type="button"
                    class="nui-search-clear-inline"
                    onClick={() => {
                      setSearchDocQuery('');
                      setCurrentResultIdx(0);
                    }}
                    title="清空"
                    aria-label="清空搜尋關鍵字"
                  >
                    <CloseIcon size={12} />
                  </button>
                )}
              </div>

              {/* 取代輸入框 (僅在尋找與取代模式下出現 - 圖 4) */}
              {searchMode === 'find_replace' && (
                <div class="nui-replace-block">
                  <div class="nui-search-box-pill nui-replace-box-pill">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="replace-arrow">
                      <line x1="5" y1="12" x2="19" y2="12" />
                      <polyline points="12 5 19 12 12 19" />
                    </svg>
                    <input
                      type="text"
                      placeholder="取代為..."
                      value={replaceQuery}
                      onInput={(e) => setReplaceQuery((e.target as HTMLInputElement).value)}
                      class="nui-search-native-input"
                    />
                    {replaceQuery && (
                      <button
                        type="button"
                        class="nui-search-clear-inline"
                        onClick={() => setReplaceQuery('')}
                        title="清空取代文字"
                        aria-label="清空取代文字"
                      >
                        <CloseIcon size={12} />
                      </button>
                    )}
                  </div>

                  {/* 取代按鈕列 (圖 4) */}
                  <div class="nui-replace-btn-group">
                    <button
                      type="button"
                      class="nui-replace-btn nui-btn-replace"
                      disabled={totalMatchesCount === 0}
                      onClick={handleReplaceCurrent}
                    >
                      取代
                    </button>
                    <button
                      type="button"
                      class="nui-replace-btn nui-btn-replace-all"
                      disabled={totalMatchesCount === 0}
                      onClick={handleReplaceAll}
                    >
                      全部取代
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* 結果狀態列 (左邊：沒有結果 / 筆數；右邊：↑ ↓ 導航按鈕) */}
            <div class="nui-search-status-bar">
              <div class="nui-search-status-label">
                {!searchDocQuery.trim() || totalMatchesCount === 0 ? (
                  <span>沒有結果</span>
                ) : (
                  <span>{`第 ${currentResultIdx + 1} 項，共 ${totalMatchesCount} 項 (${currentResultIdx + 1} of ${totalMatchesCount})`}</span>
                )}
              </div>

              <div class="nui-search-arrow-controls">
                <button
                  type="button"
                  class="nui-search-arrow-btn"
                  disabled={totalMatchesCount === 0}
                  onClick={handlePrevResult}
                  title="上一個符合項目"
                  aria-label="上一個符合項目"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <line x1="12" y1="19" x2="12" y2="5" />
                    <polyline points="5 12 12 5 19 12" />
                  </svg>
                </button>
                <button
                  type="button"
                  class="nui-search-arrow-btn"
                  disabled={totalMatchesCount === 0}
                  onClick={handleNextResult}
                  title="下一個符合項目"
                  aria-label="下一個符合項目"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <line x1="12" y1="5" x2="12" y2="19" />
                    <polyline points="19 12 12 19 5 12" />
                  </svg>
                </button>
              </div>
            </div>

            {/* 符合清單列表 */}
            {searchResults.length > 0 && (
              <div class="outline-search-results">
                {searchResults.map((item) => {
                  const isActive =
                    currentResultIdx >= item.firstFlatIdx && currentResultIdx <= item.lastFlatIdx;
                  return (
                    <div
                      key={item.block.id}
                      class={`outline-search-result-item ${isActive ? 'active' : ''}`}
                      onClick={() => {
                        setCurrentResultIdx(item.firstFlatIdx);
                        setFindJumpSeq((s) => s + 1);
                        onJumpToBlock(item.block.id);
                        closeSidebarIfMobile();
                      }}
                    >
                      <span class="result-type-badge">{item.block.type}</span>
                      <span class="result-content-snippet">
                        {renderHighlightedSnippet(cleanContent(item.block.content), searchDocQuery)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
    </Fragment>
  );
}
