import { h } from 'preact';
import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'preact/hooks';
import { Document, DocSummary, Block, BlockType, DocSnapshot, LinkCardLayout } from '../../types';
import { parseMarkdownToBlocks } from '../../utils/markdownParser';
import {
  extractImageFilesFromDataTransfer,
  extractImageSrcsFromClipboardHtml,
  processEditorImageFile,
} from '../../utils/aiImageHelper';
import {
  createDefaultKanbanColumns,
  createKanbanBlock,
  KANBAN_DRAG_MIME,
} from '../../utils/kanbanHelper';
import {
  renderInlineMarkdown,
  stripInlineMarkdown,
  hasInlineMarkdownSyntax,
  isSafeInlineUrl,
  isSafeMediaUrl,
  serializeDomToMarkdown,
  formatBlocksForClipboard,
  copyTextWithFallback,
  extractEditorSelectionAsMarkdown,
  execRichCommandAndSync,
  toggleInlineCodeSelection,
  toggleInlineFormatSelection,
  applyInlineLinkSelection,
  removeInlineLinkSelection,
  applyTextColorToSelection,
  getActiveInlineFormats,
  InlineFormatState,
  ToggleableInlineFormat,
} from '../../utils/inlineMarkdown';
import { BlockItem } from './BlockItem';
import {
  getOrCreateGuestDisplayName,
  hasLocalViewerReacted,
  setLocalViewerReacted,
} from './BlockSocialFooter';
import {
  normalizeBlockRows,
  findBlockRowRange,
  getEditorRenderUnits,
  canDropCardBeside,
  moveBlockWithRowLayout,
  isCardOrPageBlock,
  BlockDropPosition,
} from '../../utils/cardRowLayout';
import { resolveOrderedListMarkers, syncOrderedListMeta } from '../../utils/orderedListNumbering';
import { isSubDocCarrierBlock } from '../../utils/docFilter';

const normalizeAndSyncBlocks = (list: Block[]): Block[] =>
  syncOrderedListMeta(normalizeBlockRows(list));
import { TagMentionPopover } from './TagMention';
import { OutlineSidebar } from './OutlineSidebar';
import { InspectorPanel, InspectorTab } from './InspectorPanel';
import { CommentsSidebar } from './CommentsSidebar';
import { ShareExportModal } from './ShareExportModal';
import { SlashMenu, SlashMenuItem } from './SlashMenu';
import { BubbleToolbar, BubblePopoverType } from './BubbleToolbar';
import { HistorySidebar } from './HistorySidebar';
import { ExportModal } from './ExportModal';
import { BlockContextMenu } from './BlockContextMenu';
import { LinkBlockMenu } from './LinkBlockMenu';
import { LinkRenameModal } from './LinkRenameModal';
import { CardStyleModal, CardStyleConfig } from './CardStyleModal';
import { EditorPluginWidgetsBar } from './EditorPluginWidgetsBar';
import { SlidesPresentationModal } from './SlidesPresentationModal';
import {
  activeSlidesDoc,
  customPlugins,
  getActiveBlockMarkPlugins,
  installedPlugins,
  pendingAISkillPrompt,
} from '../../state/plugins';
import { LocalDocStore } from '../../services/idb';
import { ApiService } from '../../services/api';
import {
  extractStandaloneHttpUrl,
  createLinkCardBlock,
  mergeLinkPreviewIntoBlock,
  convertLinkBlockToTextMarkdown,
  computeBlockReminder,
} from '../../utils/linkCardHelper';
import { currentUser, token, clearAuthSession } from '../../state/auth';
import {
  openNotificationCenter,
  pushLocalCommentNotification,
  syncLocalCommentRemoved,
  syncLocalBlockCommentsRemoved,
  syncLocalBlockCommentsResolved,
  syncLocalCommentReopened,
  commentSyncEvent,
} from '../../state/notifications';
import {
  showFormatPanel,
  editorRightSidebarMode,
  openRightCommentsSidebar,
  showOutlineSidebar,
  showAISidebar,
  showHistoryPanel,
  showExportModal,
  showShareModal,
  isSharedDocView,
  activeBlockIndex,
  showPublishModal,
  toastMessage,
  activeView,
  sidebarCollapsed,
  editorLeftSidebarMode,
  customWorkspaceTags,
  activeTaskInboxDocId,
  pendingJumpBlockId,
  docFindState,
} from '../../state/ui';
import {
  reconcileDocTagsOnBlocksChange,
  areTagListsEqual,
} from '../../utils/inlineTags';
import {
  applyDocumentFindHighlights,
  clearDocumentFindHighlights,
  scrollActiveFindRangeIntoView,
  supportsCustomHighlightApi,
  FIND_FALLBACK_OVERLAY_CLASS,
} from '../../utils/docFindHighlight';
import {
  currentDoc,
  docBreadcrumbs,
  previewSnapshot,
  currentDocRole,
  syncSubDocTitle,
  dedupeBreadcrumbs,
  markBreadcrumbNavTarget,
  sharedDocsCache,
  upsertSharedDoc,
  workspaceMeta,
  normalizeFolderId,
  bumpDocContentMutationSeq,
} from '../../state/docs';
import { breakpoint, isMobile, isTablet, isTabletDown, isDesktop } from '../../state/responsive';
import { MaximizeIcon, MinimizeIcon } from '../Common/LineIcons';
import { AppBrandIcon, playUISound } from '../../utils/soundHaptics';
import { registerDocumentPrintLifecycle } from '../../utils/docExport';

interface BlockEditorProps {
  document: Document;
  allDocs: DocSummary[];
  backlinks: DocSummary[];
  readOnly?: boolean;
  canEdit?: boolean;
  onSave?: (doc: Document) => void;
  onDocLinkClick: (docId: string) => void;
  onQuickCreateDoc: (title: string, folderId?: string, parentDocId?: string, isSubDoc?: boolean) => Promise<Document>;
  onNavigateHierarchyBack?: () => void;
}

/**
 * 原生 DOM TreeWalker 文字節點游標精確設置工具
 * 依據字元長度精準定位文字節點，相容任何富文本、標籤或多個文字節點
 */
function setCaretPosition(el: HTMLElement, targetOffset: number) {
  const sel = window.getSelection();
  if (!sel) return;

  el.focus();
  if (targetOffset <= 0) {
    try {
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {
      // 容錯防護
    }
    return;
  }

  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
  let currentOffset = 0;
  let node: Text | null = null;
  let foundNode: Text | null = null;
  let nodeOffset = 0;

  while ((node = walker.nextNode() as Text | null)) {
    const textLen = node.nodeValue?.length || 0;
    if (currentOffset + textLen >= targetOffset) {
      foundNode = node;
      nodeOffset = targetOffset - currentOffset;
      break;
    }
    currentOffset += textLen;
  }

  const range = document.createRange();
  if (foundNode) {
    range.setStart(foundNode, Math.min(nodeOffset, foundNode.nodeValue?.length || 0));
    range.collapse(true);
  } else {
    range.selectNodeContents(el);
    range.collapse(false);
  }

  sel.removeAllRanges();
  sel.addRange(range);
}


/**
 * 計算因收合的 toggle 區塊而被隱藏的子區塊索引集合（供渲染與鍵盤聚焦導航共用）
 */
export function computeHiddenBlockIndices(list: Block[]): Set<number> {
  const hidden = new Set<number>();
  const collapseStack: number[] = [];
  list.forEach((b, i) => {
    const curIndent = b.meta?.indent || 0;
    while (collapseStack.length > 0 && collapseStack[collapseStack.length - 1] >= curIndent) {
      collapseStack.pop();
    }
    if (collapseStack.length > 0) {
      hidden.add(i);
    }
    if (b.type === 'toggle' && b.meta?.collapsed) {
      collapseStack.push(curIndent);
    }
  });
  return hidden;
}

/**
 * 依真實 Date 計算每日筆記前後日標題（正確跨月/跨年/閏年與星期幾）及標準 YYYY-MM-DD
 */
export function shiftDailyNoteTitle(
  currentTitle: string,
  deltaDays: number,
  baseYear?: number
): { datePrefix: string; fullTitle: string; isoDate: string; month: number; day: number } | null {
  const m = (currentTitle || '').trim().match(/^(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日/);
  if (!m) return null;
  const year = m[1] ? parseInt(m[1], 10) : (baseYear ?? new Date().getFullYear());
  const month = parseInt(m[2], 10);
  const day = parseInt(m[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const d = new Date(year, month - 1, day);
  d.setDate(d.getDate() + deltaDays);
  const nextYear = d.getFullYear();
  const nextMonth = d.getMonth() + 1;
  const nextDay = d.getDate();
  const weekNames = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
  const datePrefix = `${nextMonth}月${nextDay}日`;
  const fullTitle = `${datePrefix}${weekNames[d.getDay()]}`;
  const isoDate = `${nextYear}-${String(nextMonth).padStart(2, '0')}-${String(nextDay).padStart(2, '0')}`;
  return { datePrefix, fullTitle, isoDate, month: nextMonth, day: nextDay };
}

function escapeRegExpLiteral(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 將文件標題轉為標題輸入框顯示值（哨兵值「未命名筆記 / 未命名頁面」映射為空字串顯示 placeholder）
 */
function toEditableTitleValue(raw?: string | null): string {
  if (!raw || raw === '未命名筆記' || raw === '未命名頁面') return '';
  return raw;
}

/**
 * 輕量深比較兩個 Block 的 meta 欄位（用於避免後端存檔回傳同內容新陣列觸發無謂重設與游標跳動）
 */
function areBlockMetasEqual(a?: Record<string, any>, b?: Record<string, any>): boolean {
  if (a === b) return true;
  if (!a || !b) {
    const obj = a || b;
    return !obj || Object.keys(obj).length === 0;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    const va = a[k];
    const vb = b[k];
    if (va === vb) continue;
    if (typeof va === 'object' && typeof vb === 'object' && va !== null && vb !== null) {
      try {
        if (JSON.stringify(va) !== JSON.stringify(vb)) return false;
      } catch {
        return false;
      }
    } else {
      return false;
    }
  }
  return true;
}

function areBlocksSemanticallyEqual(a?: Block[] | null, b?: Block[] | null): boolean {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const ba = a[i];
    const bb = b[i];
    if (ba === bb) continue;
    if (!ba || !bb) return false;
    if (ba.id !== bb.id || ba.type !== bb.type || (ba.content || '') !== (bb.content || '')) {
      return false;
    }
    if (!areBlockMetasEqual(ba.meta, bb.meta)) return false;
  }
  return true;
}

/**
 * 高效能 Undo 快照複製：對不可變大型字串（如附件/圖片 Base64 fileData）共用參考，
 * 僅對可能包含巢狀陣列/物件之 meta 進行淺/結構化拷貝，消除打字每 800ms 同步 JSON.stringify 整篇文件的卡頓
 */
function cloneBlocksForUndo(list: Block[]): Block[] {
  return list.map((b) => {
    if (!b.meta) {
      return { id: b.id, type: b.type, content: b.content };
    }
    const nextMeta: Record<string, any> = { ...b.meta };
    if (Array.isArray(b.meta.tableData)) {
      nextMeta.tableData = b.meta.tableData.map((r: any) => (Array.isArray(r) ? [...r] : r));
    }
    if (Array.isArray(b.meta.tableHeaders)) {
      nextMeta.tableHeaders = [...b.meta.tableHeaders];
    }
    if (Array.isArray(b.meta.tableRows)) {
      nextMeta.tableRows = b.meta.tableRows.map((r: any) => (Array.isArray(r) ? [...r] : r));
    }
    if (Array.isArray(b.meta.columnWidths)) {
      nextMeta.columnWidths = [...b.meta.columnWidths];
    }
    if (Array.isArray(b.meta.kanbanColumns)) {
      nextMeta.kanbanColumns =
        typeof structuredClone === 'function'
          ? structuredClone(b.meta.kanbanColumns)
          : JSON.parse(JSON.stringify(b.meta.kanbanColumns));
    }
    if (Array.isArray(b.meta.reactions)) {
      nextMeta.reactions = [...b.meta.reactions];
    }
    if (Array.isArray(b.meta.comments)) {
      nextMeta.comments = b.meta.comments.map((c: any) => ({ ...c }));
    }
    return {
      ...b,
      meta: nextMeta,
    };
  });
}

/**
 * 基於游標偏移量替換句中或句尾的 Slash / Mention / Tag 觸發詞，保留游標後方文字
 */
function replaceTriggerAtCursor(
  content: string,
  cursorOffset: number | undefined,
  beforeEndPattern: RegExp,
  makeReplacement: (afterCursor: string, match: RegExpMatchArray) => string,
  fallbackLiteral?: string
): string {
  const raw = content || '';
  const hasValidOffset =
    typeof cursorOffset === 'number' && cursorOffset >= 0 && cursorOffset <= raw.length;
  const splitAt = hasValidOffset ? cursorOffset : raw.length;
  const before = raw.slice(0, splitAt);
  const after = raw.slice(splitAt);

  const m = before.match(beforeEndPattern);
  if (m && m.index !== undefined) {
    const prefix = before.slice(0, m.index);
    const rep = makeReplacement(after, m);
    return `${prefix}${rep}${after}`;
  }

  // Fallback：當游標偏移與 Markdown 序列化長度有細微差異時，以確切觸發片段匹配取代
  if (fallbackLiteral) {
    const fallbackRe = new RegExp(escapeRegExpLiteral(fallbackLiteral));
    const fm = raw.match(fallbackRe);
    if (fm && fm.index !== undefined) {
      const prefix = raw.slice(0, fm.index);
      const suffix = raw.slice(fm.index + fm[0].length);
      const rep = makeReplacement(suffix, fm);
      return `${prefix}${rep}${suffix}`;
    }
  }

  return raw;
}

const SLASH_SUPPORTED_BLOCK_TYPES = new Set<BlockType>([
  'paragraph',
  'heading',
  'list',
  'todo',
  'quote',
  'toggle',
  'callout',
]);

/**
 * 透過原生 DOM Range 精準擷取 contentEditable 容器內游標之前的純文字：
 * 避免手機軟鍵盤（iOS Safari / Android Chrome）下 selection.focusNode 為 Element 時，
 * 把子節點索引誤當成字元偏移量切片（textContent.slice(0, focusOffset)）導致漏抓 `/` 或 `／`。
 */
function serializeNodeWithLineBreaks(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent || '';
  }
  if (node.nodeType === Node.ELEMENT_NODE && (node as Element).tagName === 'BR') {
    return '\n';
  }
  let acc = '';
  for (let child = node.firstChild; child; child = child.nextSibling) {
    acc += serializeNodeWithLineBreaks(child);
  }
  return acc;
}

export function getTextBeforeCaretInEditable(
  editableEl: HTMLElement | null,
  selection: Selection | null
): string {
  if (!selection || !selection.focusNode) return '';
  const focusNode = selection.focusNode;
  const focusOffset = selection.focusOffset;

  const anchorEl =
    focusNode.nodeType === Node.ELEMENT_NODE
      ? (focusNode as HTMLElement)
      : focusNode.parentElement;
  const resolvedEditable =
    editableEl ||
    (anchorEl?.closest?.('[contenteditable="true"], [contenteditable=""]') as HTMLElement | null);

  if (resolvedEditable && resolvedEditable.contains(focusNode)) {
    try {
      const ownerDoc = resolvedEditable.ownerDocument || window.document;
      const range = ownerDoc.createRange();
      range.setStart(resolvedEditable, 0);
      range.setEnd(focusNode, focusOffset);
      const hasLineBreak = resolvedEditable.getElementsByTagName('br').length > 0;
      const rangeText = hasLineBreak
        ? serializeNodeWithLineBreaks(range.cloneContents())
        : range.toString();
      if (rangeText.length > 0 || focusOffset === 0) {
        return rangeText;
      }
    } catch {
      // 安全降級至節點層回退
    }
  }

  if (focusNode.nodeType === Node.TEXT_NODE) {
    return (focusNode.textContent || '').slice(0, focusOffset);
  }
  if (focusNode.nodeType === Node.ELEMENT_NODE) {
    let acc = '';
    const childCount = Math.min(focusOffset, focusNode.childNodes.length);
    for (let i = 0; i < childCount; i++) {
      acc += serializeNodeWithLineBreaks(focusNode.childNodes[i]);
    }
    return acc;
  }
  return (focusNode.textContent || '').slice(0, focusOffset);
}

/**
 * 精準移除 Slash 指令觸發詞（僅移除該次觸發的 `/`、`／` 或 `/+...`、`／+...` 字面），
 * 絕不以貪婪正則誤刪游標後方既有中文／英文正文，並避開網址中的 `://`、`//` 與 `／／`
 */
export function stripSlashTriggerFromContent(
  content: string,
  cursorOffset: number | undefined,
  query: string
): string {
  const raw = content || '';
  if (!raw) return '';

  const q = query || '';
  const triggerCandidates = [`/${q}`, `／${q}`];
  const hasValidOffset =
    typeof cursorOffset === 'number' && cursorOffset >= 0 && cursorOffset <= raw.length;

  if (hasValidOffset) {
    const before = raw.slice(0, cursorOffset);
    const after = raw.slice(cursorOffset);
    for (const triggerLiteral of triggerCandidates) {
      if (before.endsWith(triggerLiteral)) {
        return `${before.slice(0, before.length - triggerLiteral.length)}${after}`;
      }
    }
  }

  // Fallback：當游標偏移未取得或與序列化長度略有偏差時，僅精準移除最後一次觸發字面
  if (q) {
    let bestIdx = -1;
    let bestLen = 0;
    for (const triggerLiteral of triggerCandidates) {
      const idx = raw.lastIndexOf(triggerLiteral);
      if (idx > bestIdx) {
        bestIdx = idx;
        bestLen = triggerLiteral.length;
      }
    }
    if (bestIdx !== -1) {
      return `${raw.slice(0, bestIdx)}${raw.slice(bestIdx + bestLen)}`;
    }
    return raw;
  }

  // 單獨 `/` 或 `／` 觸發：從右往左找最後一個獨立斜線（排除 https://、http://、// 與 ／／）
  for (let i = raw.length - 1; i >= 0; i--) {
    const ch = raw[i];
    if (ch !== '/' && ch !== '／') continue;
    const prev = i > 0 ? raw[i - 1] : '';
    const next = i + 1 < raw.length ? raw[i + 1] : '';
    if (prev === ':' || prev === '/' || prev === '／' || next === '/' || next === '／') continue;
    return `${raw.slice(0, i)}${raw.slice(i + 1)}`;
  }

  return raw;
}

export function BlockEditor({
  document,
  allDocs,
  backlinks,
  readOnly,
  canEdit,
  onSave,
  onDocLinkClick,
  onQuickCreateDoc,
  onNavigateHierarchyBack,
}: BlockEditorProps) {
  const forceReadOnly =
    (isSharedDocView.value && (!token.value || (currentDocRole.value !== 'owner' && currentDocRole.value !== 'editor'))) ||
    currentDocRole.value === 'viewer';

  const isReadOnly =
    forceReadOnly ||
    (readOnly !== undefined
      ? readOnly
      : (canEdit !== undefined
          ? !canEdit
          : false));
  const canSocialInteract = !previewSnapshot.value;
  const isGuestViewer = !token.value;

  const [docTitle, setDocTitle] = useState(document.title && document.title !== '未命名筆記' ? document.title : '未命名頁面');
  const [activeRightPanel, setActiveRightPanel] = useState<'inspector' | 'share' | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('insert');

  // 掛載瀏覽器列印生命週期（涵蓋 Cmd+P / Ctrl+P 與瀏覽器選單直接列印，確保 PDF 標題正確且編輯框退焦）
  const printTitleRef = useRef(docTitle);
  printTitleRef.current = docTitle || document.title || '無標題文件';
  useEffect(() => {
    return registerDocumentPrintLifecycle(() => printTitleRef.current);
  }, []);

  // 任務狀態 (對標圖 5: ○ 早上吃飯 [收件匣 ⌵] [排程] [⚑])
  const [isTask, setIsTask] = useState(document.isTask ?? false);
  const [taskChecked, setTaskChecked] = useState(document.taskChecked ?? false);
  const [taskCategory, setTaskCategory] = useState(document.taskCategory || '收件匣');
  const [taskSchedule, setTaskSchedule] = useState(document.taskSchedule || '');
  const [taskFlag, setTaskFlag] = useState(document.taskFlag ?? false);
  const [showCategoryMenu, setShowCategoryMenu] = useState(false);

  // 清理舊版初始化時重複出現在首塊的文檔大標題（絕不誤刪非首塊或執行期的同名章節 heading）
  const sanitizeInitialBlocks = (rawBlocks: Block[]): Block[] => {
    let clean = rawBlocks.filter((b, idx) => !(idx === 0 && b.type === 'heading' && b.content === document.title));
    if (clean.length === 0) {
      clean = [{ id: 'blk-1', type: 'paragraph', content: '' }];
    }
    return normalizeAndSyncBlocks(clean);
  };

  const [blocks, setBlocks] = useState<Block[]>(sanitizeInitialBlocks(document.blocks));
  const [hasInteracted, setHasInteracted] = useState(false);
  const [currentSelectedBlockIdx, setCurrentSelectedBlockIdx] = useState(0);
  // 跨區塊選取狀態 (Multi-block Selection & Dual-stage Command+A)
  const [selectedBlockIndices, setSelectedBlockIndices] = useState<Set<number>>(new Set());
  const dragStartIdxRef = useRef<number | null>(null);

  // 頁面與卡片 9 大功能選單與樣式設定彈窗狀態 (TRANSFER_REQUESTS #3)
  const [blockContextMenu, setBlockContextMenu] = useState<{ x: number; y: number; block: Block; index: number } | null>(null);
  const [linkBlockMenu, setLinkBlockMenu] = useState<{ x: number; y: number; blockId: string; index: number } | null>(null);
  const [openCommentBlockId, setOpenCommentBlockId] = useState<string | null>(null);
  const [linkRenameTarget, setLinkRenameTarget] = useState<{
    blockId: string;
    index: number;
    initialTitle: string;
    initialDescription: string;
  } | null>(null);
  const [reloadingLinkIds, setReloadingLinkIds] = useState<Set<string>>(new Set());
  const activeDocIdRef = useRef<string>(document.id);
  activeDocIdRef.current = document.id;
  const [cardStyleModalTarget, setCardStyleModalTarget] = useState<{ block: Block; index: number } | null>(null);
  const [showNewCardModal, setShowNewCardModal] = useState(false);
  const isDraggingBlocksRef = useRef<boolean>(false);
  const isDrillingDownRef = useRef<boolean>(false);
  const convertingTodoBlockIdsRef = useRef<Set<string>>(new Set());
  const blocksContainerRef = useRef<HTMLDivElement | null>(null);
  const [lassoBox, setLassoBox] = useState<{ startX: number; startY: number; currentX: number; currentY: number } | null>(null);

  // 區塊拖曳重排狀態 (Feature 11: Block Drag & Drop Reordering + Card/Page Row Grouping)
  const [draggedBlockIdx, setDraggedBlockIdx] = useState<number | null>(null);
  const draggedBlockIdxRef = useRef<number | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{ index: number; position: BlockDropPosition } | null>(null);
  const dropIndicatorRef = useRef<{ index: number; position: BlockDropPosition } | null>(null);

  // 全域頁面樣式與風格設定
  const [docCover, setDocCover] = useState<string | undefined>(document.coverUrl || document.coverImage);
  const [docBg, setDocBg] = useState<string | undefined>(document.docBg);
  const [docCardBg, setDocCardBg] = useState<string | undefined>(document.docCardBg);
  const [docTextColor, setDocTextColor] = useState<string | undefined>(document.docTextColor);
  const [docFont, setDocFont] = useState<'System' | 'Serif' | 'Mono' | 'Rounded'>(
    document.docFont || (document.pageStyle?.fontFamily as any) || 'System'
  );
  const [dividerStyle, setDividerStyle] = useState<'line' | 'pattern' | 'wave'>(document.dividerStyle || 'line');
  const [themePreset, setThemePreset] = useState<string>(
    document.themePreset || document.pageStyle?.theme || 'Original'
  );
  const [docFullWidth, setDocFullWidth] = useState<boolean>(
    document.fullWidth ?? document.pageStyle?.fullWidth ?? false
  );
  const [docTags, setDocTags] = useState<string[]>(document.tags || []);
  const docTagsRef = useRef<string[]>(document.tags || []);
  const [dailyTasksCollapsed, setDailyTasksCollapsed] = useState<boolean>(false);
  const dailyActionBusyRef = useRef<boolean>(false);

  // @、[[ 與 # 標籤提及彈窗狀態
  const [mentionState, setMentionState] = useState<{
    visible: boolean;
    blockIndex: number;
    triggerPrefix: '@' | '[[' | '#';
    query: string;
    coords: { x: number; y: number };
    cursorOffset?: number;
  }>({ visible: false, blockIndex: -1, triggerPrefix: '@', query: '', coords: { x: 0, y: 0 } });

  // / Slash 快速指令選單狀態 (對標 Nraft Slash Menu)
  const [slashState, setSlashState] = useState<{
    visible: boolean;
    blockIndex: number;
    query: string;
    coords: { x: number; y: number };
    cursorOffset?: number;
  }>({ visible: false, blockIndex: -1, query: '', coords: { x: 0, y: 0 } });
  const slashStateRef = useRef(slashState);
  slashStateRef.current = slashState;
  const isEditorComposingRef = useRef<boolean>(false);
  const interactingWithSlashMenuRef = useRef<boolean>(false);
  const slashMenuInteractTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 嚴格判定游標前是否剛輸入獨立「/」「／」或已啟用區塊標記插件之「/+...」「／+...」指令（排除網址 https://、http:/、//、／／ 與一般 /文字）
  const extractSlashTrigger = (textBeforeCursor: string): { query: string } | null => {
    if (/(?:^|[^:/／])[\/／]$/.test(textBeforeCursor)) {
      return { query: '' };
    }
    const plusMatch = textBeforeCursor.match(/(?:^|[^:/／])[\/／](\+[^\s/／]*)$/);
    if (plusMatch && getActiveBlockMarkPlugins().length > 0) {
      return { query: plusMatch[1] };
    }
    return null;
  };

  const closeSlashMenuIfOpen = useCallback(() => {
    if (slashMenuInteractTimerRef.current) {
      clearTimeout(slashMenuInteractTimerRef.current);
      slashMenuInteractTimerRef.current = null;
    }
    interactingWithSlashMenuRef.current = false;
    if (slashStateRef.current.visible) {
      setSlashState((s) => (s.visible ? { ...s, visible: false, query: '' } : s));
    }
  }, []);

  const markSlashMenuInteraction = useCallback(() => {
    interactingWithSlashMenuRef.current = true;
    if (slashMenuInteractTimerRef.current) {
      clearTimeout(slashMenuInteractTimerRef.current);
    }
    slashMenuInteractTimerRef.current = setTimeout(() => {
      interactingWithSlashMenuRef.current = false;
      slashMenuInteractTimerRef.current = null;
    }, 400);
  }, []);

  const handleBlocksCompositionStart = useCallback(() => {
    isEditorComposingRef.current = true;
    closeSlashMenuIfOpen();
  }, [closeSlashMenuIfOpen]);

  const handleBlocksCompositionEnd = useCallback(() => {
    isEditorComposingRef.current = false;
  }, []);

  // Capture 階段優先追蹤編輯器 IME 組字狀態：確保 compositionend 在子元件 BlockItem 呼叫 handleUpdateBlock 前已將旗標復位
  useLayoutEffect(() => {
    const container = blocksContainerRef.current;
    isEditorComposingRef.current = false;
    if (!container) return;

    const onCaptureCompositionStart = () => {
      isEditorComposingRef.current = true;
      closeSlashMenuIfOpen();
    };
    const onCaptureCompositionEnd = () => {
      isEditorComposingRef.current = false;
    };

    container.addEventListener('compositionstart', onCaptureCompositionStart, true);
    container.addEventListener('compositionend', onCaptureCompositionEnd, true);
    return () => {
      container.removeEventListener('compositionstart', onCaptureCompositionStart, true);
      container.removeEventListener('compositionend', onCaptureCompositionEnd, true);
      isEditorComposingRef.current = false;
    };
  }, [document.id, closeSlashMenuIfOpen]);

  const resolveSlashCaretCoords = (
    selection: Selection | null,
    fallbackEl: HTMLElement | null
  ): { x: number; y: number } => {
    if (selection && selection.rangeCount > 0) {
      try {
        const range = selection.getRangeAt(0);
        const rect = range.getBoundingClientRect();
        if (rect && (rect.left > 0 || rect.bottom > 0 || rect.width > 0 || rect.height > 0)) {
          return { x: rect.left, y: rect.bottom + 6 };
        }
        const clientRects = range.getClientRects?.();
        if (clientRects && clientRects.length > 0) {
          const firstRect = clientRects[0];
          if (
            firstRect &&
            (firstRect.left > 0 || firstRect.bottom > 0 || firstRect.width > 0 || firstRect.height > 0)
          ) {
            return { x: firstRect.left, y: firstRect.bottom + 6 };
          }
        }
      } catch {
        // 游標 Range 異常時安全回退至元素外框
      }
    }
    if (fallbackEl && typeof fallbackEl.getBoundingClientRect === 'function') {
      const elRect = fallbackEl.getBoundingClientRect();
      if (elRect.left > 0 || elRect.bottom > 0 || elRect.width > 0 || elRect.height > 0) {
        return { x: elRect.left, y: elRect.bottom + 6 };
      }
    }
    return { x: 16, y: 80 };
  };

  const openOrUpdateSlashMenu = (
    blockIndex: number,
    query: string,
    selection: Selection | null,
    fallbackEl: HTMLElement | null
  ) => {
    const coords = resolveSlashCaretCoords(selection, fallbackEl);
    const cursorOffset = selection ? computeCaretMarkdownOffset(selection, fallbackEl) : undefined;
    const cur = slashStateRef.current;

    if (cur.visible && cur.blockIndex === blockIndex && cur.query === query) {
      const sameOffset = cursorOffset === undefined || cursorOffset === cur.cursorOffset;
      const sameCoords =
        Math.abs(coords.x - cur.coords.x) <= 1 && Math.abs(coords.y - cur.coords.y) <= 1;
      if (sameOffset && sameCoords) {
        return;
      }
      setSlashState((s) =>
        s.visible && s.blockIndex === blockIndex && s.query === query
          ? {
              ...s,
              coords,
              cursorOffset: cursorOffset !== undefined ? cursorOffset : s.cursorOffset,
            }
          : s
      );
      return;
    }

    setSlashState({
      visible: true,
      blockIndex,
      query,
      coords,
      cursorOffset,
    });
  };

  // 當 Slash 選單開啟時，若點擊選單外部或游標移離「/」「／」或「/+...」位置，立即關閉選單（採 useLayoutEffect 同步掛載，消除 RAF 16ms 空窗）
  useLayoutEffect(() => {
    if (!slashState.visible) {
      if (slashMenuInteractTimerRef.current) {
        clearTimeout(slashMenuInteractTimerRef.current);
        slashMenuInteractTimerRef.current = null;
      }
      interactingWithSlashMenuRef.current = false;
      return;
    }

    const handleOutsidePointerOrMouseDown = (ev: Event) => {
      const target = ev.target as HTMLElement | null;
      if (target?.closest?.('.nraft-slash-menu')) {
        // 觸控／點擊落於選單內部：建立短暫保護旗標，避免緊接著觸發的 blur / selectionchange 在 click 到達前搶先關閉選單
        markSlashMenuInteraction();
        return;
      }
      closeSlashMenuIfOpen();
    };

    const handleSlashSelectionChange = () => {
      if (interactingWithSlashMenuRef.current) return;
      const sel = window.getSelection();
      if (!sel || !sel.focusNode) return;
      if (blocksContainerRef.current && !blocksContainerRef.current.contains(sel.focusNode)) {
        return;
      }
      if (!sel.isCollapsed) {
        closeSlashMenuIfOpen();
        return;
      }
      const focusEl =
        sel.focusNode.nodeType === Node.ELEMENT_NODE
          ? (sel.focusNode as HTMLElement)
          : sel.focusNode.parentElement;
      const editableEl = focusEl?.closest?.('[contenteditable="true"], [contenteditable=""]') as HTMLElement | null;
      const textBefore = getTextBeforeCaretInEditable(editableEl, sel);
      if (!extractSlashTrigger(textBefore)) {
        closeSlashMenuIfOpen();
      }
    };

    window.document.addEventListener('pointerdown', handleOutsidePointerOrMouseDown, true);
    window.document.addEventListener('mousedown', handleOutsidePointerOrMouseDown, true);
    window.document.addEventListener('selectionchange', handleSlashSelectionChange);
    return () => {
      window.document.removeEventListener('pointerdown', handleOutsidePointerOrMouseDown, true);
      window.document.removeEventListener('mousedown', handleOutsidePointerOrMouseDown, true);
      window.document.removeEventListener('selectionchange', handleSlashSelectionChange);
      if (slashMenuInteractTimerRef.current) {
        clearTimeout(slashMenuInteractTimerRef.current);
        slashMenuInteractTimerRef.current = null;
      }
      interactingWithSlashMenuRef.current = false;
    };
  }, [slashState.visible, closeSlashMenuIfOpen, markSlashMenuInteraction]);

  // 反白文字浮動氣泡工具列狀態 (對標 Nraft Floating Selection Toolbar)
  const [bubbleCoords, setBubbleCoords] = useState<{ x: number; y: number } | null>(null);
  const [bubbleInitialPopover, setBubbleInitialPopover] = useState<BubblePopoverType>(null);
  const [bubbleRefreshTick, setBubbleRefreshTick] = useState(0);

  // 全畫面黑底圖片檢視器（原生 <dialog> Top Layer，雙擊圖片觸發，支援右上角 × 關閉與多圖切換）
  const [lightboxImageBlockId, setLightboxImageBlockId] = useState<string | null>(null);
  const imageLightboxDialogRef = useRef<HTMLDialogElement | null>(null);
  const lightboxBackdropPressedRef = useRef(false);
  const [jumpHighlightBlockId, setJumpHighlightBlockId] = useState<string | null>(null);
  const jumpHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastInlineSelectionRangeRef = useRef<Range | null>(null);
  const [activeInlineTextColor, setActiveInlineTextColor] = useState<string | null>(null);
  const [activeInlineFormats, setActiveInlineFormats] = useState<{
    bold: boolean;
    italic: boolean;
    strike: boolean;
  }>({ bold: false, italic: false, strike: false });
  const blocksRef = useRef<Block[]>(blocks);
  blocksRef.current = blocks;
  const docTitleRef = useRef<string>(docTitle);
  docTitleRef.current = docTitle;
  const selectedBlockIndicesRef = useRef<Set<number>>(selectedBlockIndices);
  selectedBlockIndicesRef.current = selectedBlockIndices;
  const lassoBoxRef = useRef(lassoBox);
  lassoBoxRef.current = lassoBox;
  const didDragLassoRef = useRef(false);
  const activeSelectionBlockIdxRef = useRef<number>(currentSelectedBlockIdx);
  activeSelectionBlockIdxRef.current = currentSelectedBlockIdx;

  const saveTimerRef = useRef<any>(null);
  const liveSyncTimerRef = useRef<any>(null);
  const pendingSaveFlushRef = useRef<(() => void) | null>(null);
  const latestDocRef = useRef<Document>(document);
  latestDocRef.current = document;
  const lastSyncedBlocksRef = useRef<Block[] | null>(document.blocks || null);
  const lastSyncedTitleRef = useRef<string>(document.title || '');
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const lastMountedTitleElRef = useRef<HTMLInputElement | null>(null);
  const isTitleComposingRef = useRef<boolean>(false);
  const lastTitleCompositionEndTsRef = useRef<number | null>(null);
  const lastTitleCompositionEndTimeRef = useRef<number>(0);
  const lastLocalTitleRef = useRef<string>(docTitle);
  const bubbleCoordsRef = useRef<{ x: number; y: number } | null>(bubbleCoords);
  bubbleCoordsRef.current = bubbleCoords;
  const activeRightPanelRef = useRef<'inspector' | 'share' | null>(activeRightPanel);
  activeRightPanelRef.current = activeRightPanel;
  const inspectorTabRef = useRef<InspectorTab>(inspectorTab);
  inspectorTabRef.current = inspectorTab;
  const activeInlineTextColorRef = useRef<string | null>(activeInlineTextColor);
  activeInlineTextColorRef.current = activeInlineTextColor;
  const activeInlineFormatsRef = useRef(activeInlineFormats);
  activeInlineFormatsRef.current = activeInlineFormats;

  // 統一同步行內文字樣式狀態（粗體／斜體／刪除線／文字色）至右側格式面板，僅在值真實變化時觸發更新以維持打字零卡頓
  const applyInlineFormatSnapshot = useCallback((snapshot: InlineFormatState) => {
    if (snapshot.textColor !== activeInlineTextColorRef.current) {
      activeInlineTextColorRef.current = snapshot.textColor;
      setActiveInlineTextColor(snapshot.textColor);
    }
    const prev = activeInlineFormatsRef.current;
    if (
      prev.bold !== snapshot.bold ||
      prev.italic !== snapshot.italic ||
      prev.strike !== snapshot.strike
    ) {
      const next = {
        bold: snapshot.bold,
        italic: snapshot.italic,
        strike: snapshot.strike,
      };
      activeInlineFormatsRef.current = next;
      setActiveInlineFormats(next);
    }
  }, []);

  const syncInlineFormatState = useCallback(
    (overrideRange?: Range | null) => {
      const snap = getActiveInlineFormats(overrideRange);
      applyInlineFormatSnapshot(snap);
    },
    [applyInlineFormatSnapshot]
  );
  const flushPendingSave = useCallback(() => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (liveSyncTimerRef.current) {
      clearTimeout(liveSyncTimerRef.current);
      liveSyncTimerRef.current = null;
    }
    const flush = pendingSaveFlushRef.current;
    pendingSaveFlushRef.current = null;
    if (flush) {
      flush();
    }
  }, []);

  const prevDocIdRef = useRef<string>(document.id);
  if (prevDocIdRef.current !== document.id) {
    flushPendingSave();
    prevDocIdRef.current = document.id;
  }

  // 頁面關閉／背景化時立刻 Flush 尚未送出的 500ms 防抖存檔
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleBeforeUnload = () => {
      flushPendingSave();
    };
    const handleVisibilityChange = () => {
      if (window.document.visibilityState === 'hidden') {
        flushPendingSave();
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    window.document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [flushPendingSave]);
  const lastSnapshotTimeRef = useRef<number>(Date.now());
  const collabChannelRef = useRef<BroadcastChannel | null>(null);
  const undoStackRef = useRef<Array<{ title: string; blocks: Block[] }>>([]);
  const redoStackRef = useRef<Array<{ title: string; blocks: Block[] }>>([]);
  const lastTextUndoPushRef = useRef<{ blockIndex: number; ts: number }>({ blockIndex: -1, ts: 0 });
  const docStyleRef = useRef({
    docBg,
    docCardBg,
    docTextColor,
    docCover,
    dividerStyle,
    themePreset,
    docFont,
    docFullWidth,
  });
  docStyleRef.current = {
    docBg,
    docCardBg,
    docTextColor,
    docCover,
    dividerStyle,
    themePreset,
    docFont,
    docFullWidth,
  };
  const prevDocIdForUndoRef = useRef<string>(document.id);
  if (prevDocIdForUndoRef.current !== document.id) {
    undoStackRef.current = [];
    redoStackRef.current = [];
    lastTextUndoPushRef.current = { blockIndex: -1, ts: 0 };
    prevDocIdForUndoRef.current = document.id;
  }
  const [activeCollaborators, setActiveCollaborators] = useState<Array<{ name: string; avatar: string; color: string }>>([]);

  // 本地軟刪除標記失去引用的孤兒子文檔（不搶發 ApiService.deleteDoc，後端持久化統一交由 triggerAutoSave -> onSave -> SaveDoc 單一權威路徑對帳）
  const cleanupOrphanSubDocs = (prevBlocks: Block[], nextBlocks: Block[]) => {
    if (isReadOnly || !workspaceMeta.value?.docMeta) return;
    const activeSubDocIds = new Set<string>();
    for (const blk of nextBlocks) {
      if (isSubDocCarrierBlock(blk) && blk.meta?.subDocId) {
        activeSubDocIds.add(blk.meta.subDocId);
      }
    }
    const orphanIds = new Set<string>();
    for (const blk of prevBlocks) {
      const subId = blk.meta?.subDocId;
      if (subId && subId !== document.id && !activeSubDocIds.has(subId)) {
        orphanIds.add(subId);
      }
    }
    if (orphanIds.size === 0) return;

    const currentMetaMap = workspaceMeta.value.docMeta;
    // 檢查是否仍被其他已快取之活躍文件引用，避免誤軟刪跨頁共用子文檔
    const referencedElsewhere = new Set<string>();
    for (const [otherId, otherDoc] of Object.entries(sharedDocsCache.value || {})) {
      if (otherId === document.id || orphanIds.has(otherId)) continue;
      if (otherDoc?.deletedAt && otherDoc.deletedAt > 0) continue;
      if (currentMetaMap[otherId]?.deletedAt && currentMetaMap[otherId].deletedAt! > 0) continue;
      for (const blk of otherDoc?.blocks || []) {
        const refId = blk?.meta?.subDocId;
        if (refId && refId !== otherId && isSubDocCarrierBlock(blk)) {
          referencedElsewhere.add(refId);
        }
      }
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const nextDocMeta = { ...currentMetaMap };
    let changed = false;
    for (const subId of orphanIds) {
      if (referencedElsewhere.has(subId)) continue;
      const entry = nextDocMeta[subId];
      if (entry) {
        nextDocMeta[subId] = {
          ...entry,
          deletedAt: nowSec,
          isPublic: false,
          isSubDoc: true,
          parentDocId: entry.parentDocId || document.id,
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
  };

  // Undo / Redo 還原卡片或子頁面區塊時，將本地軟刪除標記 deletedAt 清零以即時復原
  const restoreSubDocMetaForBlocks = (restoredBlocks: Block[]) => {
    if (isReadOnly || !workspaceMeta.value?.docMeta) return;
    const nextDocMeta = { ...workspaceMeta.value.docMeta };
    let changed = false;
    for (const blk of restoredBlocks) {
      const subId = blk.meta?.subDocId;
      if (
        subId &&
        subId !== document.id &&
        isSubDocCarrierBlock(blk) &&
        nextDocMeta[subId]?.deletedAt &&
        nextDocMeta[subId].deletedAt! > 0
      ) {
        nextDocMeta[subId] = {
          ...nextDocMeta[subId],
          deletedAt: 0,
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
  };

  const resolveLatestFolderId = (docObj: Document): string => {
    const metaFolder = workspaceMeta.value?.docMeta?.[docObj.id]?.folderId;
    return normalizeFolderId(metaFolder !== undefined ? metaFolder : docObj.folderId);
  };

  // 多人協作即時廣播通道監聽 (BroadcastChannel 多人即時同步)
  useEffect(() => {
    if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
      const channel = new BroadcastChannel(`nraft_collab_${document.id}`);
      collabChannelRef.current = channel;

      channel.onmessage = (event) => {
        const data = event.data;
        if (data?.type === 'COLLAB_UPDATE' && data.blocks) {
          lastSyncedBlocksRef.current = data.blocks;
          blocksRef.current = data.blocks;
          setBlocks(data.blocks);
          if (data.docTitle) {
            lastSyncedTitleRef.current = data.docTitle;
            lastLocalTitleRef.current = data.docTitle;
            docTitleRef.current = data.docTitle;
            setDocTitle(data.docTitle);
          }
          if (currentDoc.value && currentDoc.value.id === document.id) {
            currentDoc.value = {
              ...currentDoc.value,
              title: data.docTitle || currentDoc.value.title,
              blocks: data.blocks,
            };
          }
          toastMessage.value = {
            text: `協作者 ${data.author || '在線成員'} 正在即時編輯內文...`,
          };
        }
      };

      return () => {
        channel.close();
      };
    }
  }, [document.id]);

  // 初次掛載與切換 document.id 時採 useLayoutEffect 同步重置狀態，防止非同步 RAF useEffect 延遲執行並倒蓋掛載初期使用者插入/輸入的區塊
  useLayoutEffect(() => {
    isDrillingDownRef.current = false;
    undoStackRef.current = [];
    redoStackRef.current = [];
    lastTextUndoPushRef.current = { blockIndex: -1, ts: 0 };
    lastSyncedTitleRef.current = document.title;
    lastSyncedBlocksRef.current = document.blocks;
    lastLocalTitleRef.current = document.title;
    isTitleComposingRef.current = false;
    setDocTitle(document.title);
    const sanitized = sanitizeInitialBlocks(document.blocks);
    blocksRef.current = sanitized;
    docTitleRef.current = document.title;
    setBlocks(sanitized);
    setHasInteracted(false);
    setSelectedBlockIndices(new Set());
    setCurrentSelectedBlockIdx(0);
    setBlockContextMenu(null);
    setLinkBlockMenu(null);
    setLinkRenameTarget(null);
    setOpenCommentBlockId(null);
    setCardStyleModalTarget(null);
    setShowNewCardModal(false);
    setSlashState({ visible: false, blockIndex: -1, query: '', coords: { x: 0, y: 0 } });
    setMentionState({ visible: false, blockIndex: -1, triggerPrefix: '@', query: '', coords: { x: 0, y: 0 } });
    setBubbleCoords(null);
    lastInlineSelectionRangeRef.current = null;
    setActiveInlineTextColor(null);
    activeInlineFormatsRef.current = { bold: false, italic: false, strike: false };
    setActiveInlineFormats({ bold: false, italic: false, strike: false });
    previewSnapshot.value = null; // 切換筆記時重設歷史預覽
    setIsTask(document.isTask ?? false);
    setTaskChecked(document.taskChecked ?? false);
    setTaskCategory(document.taskCategory || '收件匣');
    setTaskSchedule(document.taskSchedule || '');
    setTaskFlag(document.taskFlag ?? false);
    const nextCover = document.coverUrl || document.coverImage;
    const nextFont = document.docFont || (document.pageStyle?.fontFamily as any) || 'System';
    const nextDivider = document.dividerStyle || 'line';
    const nextPreset = document.themePreset || document.pageStyle?.theme || 'Original';
    const nextFullWidth = document.fullWidth ?? document.pageStyle?.fullWidth ?? false;
    setDocCover(nextCover);
    setDocBg(document.docBg);
    setDocCardBg(document.docCardBg);
    setDocTextColor(document.docTextColor);
    setDocFont(nextFont);
    setDividerStyle(nextDivider);
    setThemePreset(nextPreset);
    setDocFullWidth(nextFullWidth);
    docStyleRef.current = {
      docBg: document.docBg,
      docCardBg: document.docCardBg,
      docTextColor: document.docTextColor,
      docCover: nextCover,
      dividerStyle: nextDivider,
      themePreset: nextPreset,
      docFont: nextFont,
      docFullWidth: nextFullWidth,
    };
    const initialTags = Array.isArray(document.tags) ? document.tags : [];
    docTagsRef.current = initialTags;
    setDocTags(initialTags);

    return () => {
      flushPendingSave();
      if (jumpHighlightTimerRef.current) {
        clearTimeout(jumpHighlightTimerRef.current);
        jumpHighlightTimerRef.current = null;
      }
    };
  }, [document.id, flushPendingSave]);

  // 同步外部對同一篇文件的 blocks / title 更新（採語義等價比對，杜絕自動存檔回傳同內容新陣列觸發重繪與游標跳動）
  useEffect(() => {
    if (
      Array.isArray(document.blocks) &&
      document.blocks !== lastSyncedBlocksRef.current
    ) {
      lastSyncedBlocksRef.current = document.blocks;
      const normalizedExternal =
        document.blocks.length > 0
          ? normalizeAndSyncBlocks(document.blocks)
          : [{ id: 'blk-1', type: 'paragraph' as BlockType, content: '' }];
      if (!areBlocksSemanticallyEqual(normalizedExternal, blocksRef.current)) {
        blocksRef.current = normalizedExternal;
        setBlocks(normalizedExternal);
      }
    }
    if (Array.isArray(document.tags) && !areTagListsEqual(document.tags, docTagsRef.current)) {
      const normalizedDocBlocks =
        Array.isArray(document.blocks) && document.blocks.length > 0
          ? normalizeAndSyncBlocks(document.blocks)
          : [{ id: 'blk-1', type: 'paragraph' as BlockType, content: '' }];
      if (areBlocksSemanticallyEqual(normalizedDocBlocks, blocksRef.current)) {
        docTagsRef.current = document.tags;
        setDocTags(document.tags);
      }
    }
    if (
      typeof document.title === 'string' &&
      document.title !== lastSyncedTitleRef.current
    ) {
      lastSyncedTitleRef.current = document.title;
      if (toEditableTitleValue(document.title) !== toEditableTitleValue(docTitleRef.current)) {
        docTitleRef.current = document.title;
        lastLocalTitleRef.current = document.title;
        setDocTitle(document.title);
      }
    }
  }, [document.blocks, document.title, document.tags]);

  // 判斷目前原生 Selection 是否為「單一編輯區塊內的有效文字反白」（明確排除直接選取整個區塊與跨區塊選取）
  const resolveInlineSelectionCoords = (): { coords: { x: number; y: number }; blockIndex: number } | null => {
    if (
      isReadOnly ||
      previewSnapshot.value ||
      selectedBlockIndicesRef.current.size > 0 ||
      isDraggingBlocksRef.current ||
      Boolean(lassoBoxRef.current)
    ) {
      return null;
    }

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed || sel.toString().trim().length === 0) {
      return null;
    }

    try {
      const range = sel.getRangeAt(0);
      const getEditableHost = (n: Node | null) =>
        (n?.nodeType === Node.ELEMENT_NODE ? (n as HTMLElement) : n?.parentElement)?.closest?.(
          '[contenteditable="true"]'
        ) as HTMLElement | null;
      const getBlockRow = (n: Node | null) =>
        (n?.nodeType === Node.ELEMENT_NODE ? (n as HTMLElement) : n?.parentElement)?.closest?.(
          '.nraft-block-row'
        ) as HTMLElement | null;

      const startHost = getEditableHost(range.startContainer);
      const endHost = getEditableHost(range.endContainer);
      const startRow = getBlockRow(range.startContainer);
      const endRow = getBlockRow(range.endContainer);

      // 必須嚴格位於編輯畫布內同一個區塊、同一個 contenteditable 宿主，且不是整塊 outer row 節點選取
      if (
        !startHost ||
        startHost !== endHost ||
        !startRow ||
        startRow !== endRow ||
        startRow.classList.contains('nraft-block-row--multi-selected') ||
        range.startContainer === startRow ||
        range.endContainer === startRow ||
        !blocksContainerRef.current?.contains(startRow)
      ) {
        return null;
      }

      const rawIdx = startRow.getAttribute('data-block-index');
      const parsedIdx = rawIdx !== null ? parseInt(rawIdx, 10) : currentSelectedBlockIdx;
      const resolvedBlockIdx = Number.isFinite(parsedIdx) ? parsedIdx : currentSelectedBlockIdx;

      // 預先保存單一區塊內的反白 Range，讓右側「格式」面板（加粗/斜體/刪除線/顏色）即時反映選取狀態並可雙向操作
      lastInlineSelectionRangeRef.current = range.cloneRange();
      syncInlineFormatState(range);

      const rect = range.getBoundingClientRect();
      if (rect.width <= 0 && rect.height <= 0) {
        return null;
      }

      return {
        coords: { x: rect.left + rect.width / 2, y: rect.top },
        blockIndex: resolvedBlockIdx,
      };
    } catch {
      return null;
    }
  };

  // 當進入區塊多選、框選或清空選取時，立刻關閉行內文字浮動工具列
  useEffect(() => {
    if (selectedBlockIndices.size > 0 || lassoBox) {
      setBubbleCoords(null);
      setBubbleInitialPopover(null);
    }
  }, [selectedBlockIndices, lassoBox]);

  // 反白文字選取監聽（涵蓋滑鼠拖選、點擊取消、鍵盤 Shift+Arrow 選字與防操作工具列時誤關）
  // 效能優化：純打字游標移動（sel.isCollapsed）或焦點於標題輸入框時直接 O(1) 早退，杜絕每鍵盤按鍵觸發 4 次 queryCommandState 與 re-render
  useEffect(() => {
    let colorSyncRaf: number | null = null;
    const clearBubbleIfOpen = () => {
      if (bubbleCoordsRef.current !== null) {
        bubbleCoordsRef.current = null;
        setBubbleCoords(null);
        setBubbleInitialPopover(null);
      }
    };

    const syncBubbleToolbarWithSelection = (e?: Event) => {
      const evtTarget = e?.target instanceof Node ? e.target : null;
      const activeEl = window.document.activeElement as HTMLElement | null;

      // 在標題輸入框或一般表單輸入框打字時，若浮動工具列本就未開啟，直接 O(1) 早退
      if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')) {
        clearBubbleIfOpen();
        return;
      }

      const isInsideToolbar = (node: Node | null) => {
        if (!node) return false;
        const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
        return Boolean(el?.closest?.('[data-bubble-toolbar="true"]'));
      };
      const isInsideInspector = (node: Node | null) => {
        if (!node) return false;
        const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
        return Boolean(el?.closest?.('[data-inspector-panel="true"]'));
      };
      if (isInsideToolbar(evtTarget) || isInsideToolbar(activeEl)) {
        return;
      }
      // 操作右側「格式」面板（如點擊色票或開啟原生選色器）時，保留已記錄的反白選區供局部上色使用
      if (isInsideInspector(evtTarget) || isInsideInspector(activeEl)) {
        clearBubbleIfOpen();
        return;
      }

      const sel = window.getSelection();
      // 一般打字與游標移動（未反白選字）走極速路徑，不執行昂貴的 getBoundingClientRect / queryCommandState
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        if (!sel || sel.rangeCount === 0) {
          lastInlineSelectionRangeRef.current = null;
          if (
            activeInlineFormatsRef.current.bold ||
            activeInlineFormatsRef.current.italic ||
            activeInlineFormatsRef.current.strike ||
            activeInlineTextColorRef.current !== null
          ) {
            activeInlineTextColorRef.current = null;
            setActiveInlineTextColor(null);
            activeInlineFormatsRef.current = { bold: false, italic: false, strike: false };
            setActiveInlineFormats({ bold: false, italic: false, strike: false });
          }
        } else if (sel.isCollapsed) {
          const anchorNode = sel.anchorNode;
          if (!anchorNode || blocksContainerRef.current?.contains(anchorNode)) {
            lastInlineSelectionRangeRef.current = null;
            if (
              (activeRightPanelRef.current === 'inspector' || showFormatPanel.value) &&
              inspectorTabRef.current === 'format'
            ) {
              if (colorSyncRaf !== null) cancelAnimationFrame(colorSyncRaf);
              colorSyncRaf = requestAnimationFrame(() => {
                colorSyncRaf = null;
                syncInlineFormatState();
              });
            }
          }
        }
        clearBubbleIfOpen();
        return;
      }

      const resolved = resolveInlineSelectionCoords();
      if (resolved) {
        activeSelectionBlockIdxRef.current = resolved.blockIndex;
        bubbleCoordsRef.current = resolved.coords;
        setBubbleCoords(resolved.coords);
        setBubbleRefreshTick((t) => t + 1);
      } else {
        clearBubbleIfOpen();
      }
    };

    const handleMouseUp = (e: MouseEvent) => syncBubbleToolbarWithSelection(e);
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      syncBubbleToolbarWithSelection(e);
    };
    const handleSelectionChange = () => syncBubbleToolbarWithSelection();

    window.document.addEventListener('mouseup', handleMouseUp);
    window.document.addEventListener('keyup', handleKeyUp);
    window.document.addEventListener('selectionchange', handleSelectionChange);
    return () => {
      if (colorSyncRaf !== null) cancelAnimationFrame(colorSyncRaf);
      window.document.removeEventListener('mouseup', handleMouseUp);
      window.document.removeEventListener('keyup', handleKeyUp);
      window.document.removeEventListener('selectionchange', handleSelectionChange);
    };
  }, [isReadOnly]);

  // 當切換至右側「格式」分頁或展開檢查器時，立即同步目前選區／游標處的行內格式狀態（B / I / S / 文字色）
  useEffect(() => {
    if ((activeRightPanel !== 'inspector' && !showFormatPanel.value) || inspectorTab !== 'format') return;
    const sel = window.getSelection();
    const liveRange = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    const isLiveInEditor =
      Boolean(liveRange) &&
      Boolean(blocksContainerRef.current?.contains(liveRange!.commonAncestorContainer));
    const targetRange = isLiveInEditor ? liveRange : lastInlineSelectionRangeRef.current;
    if (targetRange && blocksContainerRef.current?.contains(targetRange.commonAncestorContainer)) {
      syncInlineFormatState(targetRange);
    } else {
      syncInlineFormatState();
    }
  }, [activeRightPanel, showFormatPanel.value, inspectorTab, currentSelectedBlockIdx, document.id, syncInlineFormatState]);

  // 編輯器行內快捷鍵：⌘ B / ⌘ I / ⌘ U / ⌘ ⇧ X(S) / ⌘ E / ⌘ K / ⌘ ⇧ M
  useEffect(() => {
    const handleInlineShortcutKeyDown = (e: KeyboardEvent) => {
      if (isReadOnly || previewSnapshot.value || e.isComposing || e.keyCode === 229) return;
      if (selectedBlockIndicesRef.current.size > 0) return;

      const isMod = (e.metaKey || e.ctrlKey) && !e.altKey;
      if (!isMod) return;

      const activeEl = window.document.activeElement as HTMLElement | null;
      const editableHost = activeEl?.closest?.('[contenteditable="true"]') as HTMLElement | null;
      if (!editableHost || !blocksContainerRef.current?.contains(editableHost)) return;

      const key = e.key.toLowerCase();
      if (!e.shiftKey && key === 'b') {
        e.preventDefault();
        toggleInlineFormatSelection('bold');
        syncInlineFormatState();
        setBubbleRefreshTick((t) => t + 1);
        return;
      }
      if (!e.shiftKey && key === 'i') {
        e.preventDefault();
        toggleInlineFormatSelection('italic');
        syncInlineFormatState();
        setBubbleRefreshTick((t) => t + 1);
        return;
      }
      if (!e.shiftKey && key === 'u') {
        e.preventDefault();
        toggleInlineFormatSelection('underline');
        syncInlineFormatState();
        setBubbleRefreshTick((t) => t + 1);
        return;
      }
      if (e.shiftKey && (key === 'x' || key === 's')) {
        e.preventDefault();
        toggleInlineFormatSelection('strike');
        syncInlineFormatState();
        setBubbleRefreshTick((t) => t + 1);
        return;
      }
      if (!e.shiftKey && key === 'e') {
        e.preventDefault();
        toggleInlineCodeSelection();
        setBubbleRefreshTick((t) => t + 1);
        return;
      }
      if (!e.shiftKey && key === 'k') {
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
          e.preventDefault();
          const currentRange = sel.getRangeAt(0);
          if (getActiveInlineFormats(currentRange).link) {
            removeInlineLinkSelection(currentRange);
            setBubbleRefreshTick((t) => t + 1);
          } else {
            const url = prompt('輸入連結 URL (https://...):');
            if (url && isSafeInlineUrl(url)) {
              applyInlineLinkSelection(url.trim(), currentRange);
              setBubbleRefreshTick((t) => t + 1);
            }
          }
        }
        return;
      }
      if (e.shiftKey && key === 'm') {
        e.preventDefault();
        const resolved = resolveInlineSelectionCoords();
        if (resolved) {
          activeSelectionBlockIdxRef.current = resolved.blockIndex;
          setBubbleCoords(resolved.coords);
          setBubbleInitialPopover('comment');
          setBubbleRefreshTick((t) => t + 1);
        } else {
          setActiveRightPanel('inspector');
          setInspectorTab('info');
          toastMessage.value = { text: '已開啟評論面板' };
        }
      }
    };

    window.addEventListener('keydown', handleInlineShortcutKeyDown, true);
    return () => window.removeEventListener('keydown', handleInlineShortcutKeyDown, true);
  }, [isReadOnly]);

  // 全選整個文件所有區塊 (雙階 Command+A 觸發)
  const handleSelectAllBlocks = () => {
    window.getSelection()?.removeAllRanges();
    (window.document.activeElement as HTMLElement)?.blur();
    const allIndices = new Set(blocks.map((_, i) => i));
    setSelectedBlockIndices(allIndices);
    toastMessage.value = { text: `已全選文件所有區塊 (${blocks.length} 個區塊)` };
  };

  // 全域滑鼠框選移動與釋放監聽（支援從白紙外灰底或分頁隱形間隙拖曳框選，放開後穩定保留選中態供 Delete 移除）
  useEffect(() => {
    const computeLassoIntersected = (box: { startX: number; startY: number; currentX: number; currentY: number }) => {
      if (!blocksContainerRef.current) return new Set<number>();
      const boxLeft = Math.min(box.startX, box.currentX);
      const boxTop = Math.min(box.startY, box.currentY);
      const boxRight = Math.max(box.startX, box.currentX);
      const boxBottom = Math.max(box.startY, box.currentY);

      const rows = blocksContainerRef.current.querySelectorAll('.nraft-block-row');
      const intersected = new Set<number>();
      rows.forEach((row, i) => {
        const rRect = row.getBoundingClientRect();
        if (
          rRect.height > 0 &&
          boxRight >= rRect.left &&
          boxLeft <= rRect.right &&
          boxBottom >= rRect.top &&
          boxTop <= rRect.bottom
        ) {
          const blockIdxAttr = row.getAttribute('data-block-index');
          const parsedIdx = blockIdxAttr !== null ? parseInt(blockIdxAttr, 10) : i;
          if (!isNaN(parsedIdx)) intersected.add(parsedIdx);
        }
      });
      return intersected;
    };

    const handleGlobalMouseMove = (e: MouseEvent) => {
      const currentLasso = lassoBoxRef.current;
      if (!currentLasso || previewSnapshot.value) return;
      const nextBox = { ...currentLasso, currentX: e.clientX, currentY: e.clientY };
      lassoBoxRef.current = nextBox;
      setLassoBox(nextBox);

      const dist = Math.hypot(e.clientX - currentLasso.startX, e.clientY - currentLasso.startY);
      if (dist >= 3) {
        didDragLassoRef.current = true;
        window.getSelection()?.removeAllRanges();
        (window.document.activeElement as HTMLElement)?.blur();
        setSelectedBlockIndices(computeLassoIntersected(nextBox));
      }
    };

    const handleGlobalMouseUp = () => {
      dragStartIdxRef.current = null;
      if (lassoBoxRef.current) {
        setLassoBox(null);
      }
      setTimeout(() => {
        isDraggingBlocksRef.current = false;
        didDragLassoRef.current = false;
      }, 0);
    };

    if (lassoBox) {
      window.addEventListener('mousemove', handleGlobalMouseMove);
    }
    window.addEventListener('mouseup', handleGlobalMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleGlobalMouseMove);
      window.removeEventListener('mouseup', handleGlobalMouseUp);
    };
  }, [lassoBox]);

  // 跨區塊選取狀態下的鍵盤事件監聽 (刪除、複製、剪下、取消選取、打字覆蓋、Shift+上下箭頭、空白處 Cmd+A)
  // 效能優化：透過 ref 保持單次綁定，避免每次按鍵打字重複 removeEventListener / addEventListener
  const globalKeyDownLatestRef = useRef<(e: KeyboardEvent) => void>(() => {});
  globalKeyDownLatestRef.current = (e: KeyboardEvent) => {
      // 0a. 當焦點未停在輸入控制項內時按 Cmd/Ctrl + A：全選本文件所有區塊，避免瀏覽器把側邊欄一起全選
      if ((e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A')) {
        const activeEl = window.document.activeElement as HTMLElement | null;
        const isTypingTarget =
          activeEl &&
          (activeEl.tagName === 'INPUT' ||
            activeEl.tagName === 'TEXTAREA' ||
            activeEl.isContentEditable ||
            activeEl.getAttribute('contenteditable') === 'true');
        const insideEditorArea =
          !activeEl ||
          activeEl === window.document.body ||
          Boolean(blocksContainerRef.current?.contains(activeEl));
        const hasOpenModal = Boolean(window.document.querySelector('.nui-modal-overlay, .nraft-modal-overlay'));
        if (!isTypingTarget && insideEditorArea && !hasOpenModal && blocks.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          handleSelectAllBlocks();
          return;
        }
      }

      // 0b. 多選區塊複製（唯讀與編輯模式皆支援）
      if (selectedBlockIndices.size > 0 && (e.metaKey || e.ctrlKey) && (e.key === 'c' || e.key === 'C')) {
        e.preventDefault();
        e.stopPropagation();
        const selectedBlocksList = blocks.filter((_, idx) => selectedBlockIndices.has(idx));
        const selectedText = formatBlocksForClipboard(selectedBlocksList);
        void copyTextWithFallback(selectedText);
        toastMessage.value = { text: `已複製 ${selectedBlockIndices.size} 個區塊的內容` };
        return;
      }

      if (isReadOnly) return;

      // 0. 無多選狀態下按 Delete / Backspace：
      // (a) 若瀏覽器原生 Selection Range 跨越多個 .nraft-block-row，自動將被反白跨越的所有區塊一併刪除
      // (b) 若焦點不在輸入控制項內，直接刪除目前選中塊 (支援空塊/圖片/分隔線/表格；排除看板內部互動與二次確認彈窗)
      if (selectedBlockIndices.size === 0 && (e.key === 'Backspace' || e.key === 'Delete')) {
        const activeEl = window.document.activeElement as HTMLElement | null;
        const targetEl = e.target as HTMLElement | null;
        const originEl = targetEl || activeEl;
        const insideProtectedCollection = Boolean(
          typeof originEl?.closest === 'function' &&
            originEl.closest('.nui-kanban-block, .nraft-table-delete-overlay, .nui-modal-overlay, .nraft-modal-overlay')
        );

        const sel = window.getSelection();
        if (
          !insideProtectedCollection &&
          sel &&
          !sel.isCollapsed &&
          sel.rangeCount > 0 &&
          blocksContainerRef.current
        ) {
          const range = sel.getRangeAt(0);
          const rows = Array.from(
            blocksContainerRef.current.querySelectorAll('.nraft-block-row[data-block-index]')
          ) as HTMLElement[];
          const hitIndices: number[] = [];
          for (const row of rows) {
            try {
              if (range.intersectsNode(row)) {
                const idxAttr = row.getAttribute('data-block-index');
                const parsed = idxAttr !== null ? parseInt(idxAttr, 10) : -1;
                if (!isNaN(parsed) && parsed >= 0) hitIndices.push(parsed);
              }
            } catch {
              // ignore range intersection error
            }
          }
          if (hitIndices.length > 1) {
            e.preventDefault();
            e.stopPropagation();
            sel.removeAllRanges();
            const hitSet = new Set(hitIndices);
            pushUndoState();
            const firstSelected = Math.min(...hitIndices);
            const remainingBlocks = blocks.filter((_, idx) => !hitSet.has(idx));
            const finalBlocks = normalizeAndSyncBlocks(
              remainingBlocks.length > 0
                ? remainingBlocks
                : [
                    {
                      id: 'blk-' + Math.random().toString(36).substring(2, 9),
                      type: 'paragraph' as BlockType,
                      content: '',
                    },
                  ]
            );
            const nextIdx = Math.max(0, Math.min(finalBlocks.length - 1, firstSelected > 0 ? firstSelected - 1 : 0));
            cleanupOrphanSubDocs(blocks, finalBlocks);
            setBlocks(finalBlocks);
            setSelectedBlockIndices(new Set());
            setCurrentSelectedBlockIdx(nextIdx);
            activeBlockIndex.value = nextIdx;
            triggerAutoSave(docTitle, finalBlocks);
            toastMessage.value = { text: '已刪除選取的區塊' };
            setTimeout(() => {
              handleFocusBlock(nextIdx, false);
            }, 30);
            return;
          }
        }

        const isTypingTarget =
          activeEl &&
          (activeEl.tagName === 'INPUT' ||
            activeEl.tagName === 'TEXTAREA' ||
            activeEl.isContentEditable ||
            activeEl.getAttribute('contenteditable') === 'true');
        const insideEditorArea =
          !activeEl ||
          activeEl === window.document.body ||
          Boolean(blocksContainerRef.current?.contains(activeEl));
        const selectedBlk =
          currentSelectedBlockIdx >= 0 && currentSelectedBlockIdx < blocks.length
            ? blocks[currentSelectedBlockIdx]
            : null;
        const isNonEmptyInlineTextBlock =
          Boolean(selectedBlk) &&
          isRichInlineBlockType(selectedBlk?.type) &&
          (selectedBlk?.content || '').trim() !== '';
        if (
          !isTypingTarget &&
          !insideProtectedCollection &&
          insideEditorArea &&
          selectedBlk &&
          selectedBlk.type !== 'kanban' &&
          !isNonEmptyInlineTextBlock
        ) {
          e.preventDefault();
          e.stopPropagation();
          handleDeleteBlock(currentSelectedBlockIdx);
        }
        return;
      }

      if (selectedBlockIndices.size === 0) return;

      // 若焦點正位於畫布外輸入框（如側邊欄搜尋）、彈窗或看板內部編輯控制項中，不劫持原生輸入與刪除事件；
      // 但若已處於跨區塊多選狀態 (selectedBlockIndices.size > 1) 且焦點僅是殘留在畫布內某個區塊（例如表格儲存格 INPUT/TEXTAREA），仍允許一鍵刪除選中區塊！
      const multiActiveEl = window.document.activeElement as HTMLElement | null;
      const isInsideEditorCanvas = Boolean(
        multiActiveEl && blocksContainerRef.current?.contains(multiActiveEl)
      );
      const isProtectedOverlayOrKanban = Boolean(
        typeof multiActiveEl?.closest === 'function' &&
          multiActiveEl.closest('.nui-kanban-block, .nraft-table-delete-overlay, .nui-modal-overlay, .nraft-modal-overlay')
      );
      if (isProtectedOverlayOrKanban) {
        return;
      }
      if (
        multiActiveEl &&
        (multiActiveEl.tagName === 'INPUT' || multiActiveEl.tagName === 'TEXTAREA') &&
        (!isInsideEditorCanvas || selectedBlockIndices.size <= 1)
      ) {
        return;
      }

      // 1. Backspace / Delete：一鍵刪除所有選中的區塊
      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        e.stopPropagation();

        pushUndoState();
        const firstSelected = Math.min(...Array.from(selectedBlockIndices));
        const remainingBlocks = blocks.filter((_, idx) => !selectedBlockIndices.has(idx));
        const finalBlocks = normalizeAndSyncBlocks(
          remainingBlocks.length > 0
            ? remainingBlocks
            : [
                {
                  id: 'blk-' + Math.random().toString(36).substring(2, 9),
                  type: 'paragraph' as BlockType,
                  content: '',
                },
              ]
        );

        const nextIdx = Math.max(0, Math.min(finalBlocks.length - 1, firstSelected > 0 ? firstSelected - 1 : 0));
        cleanupOrphanSubDocs(blocks, finalBlocks);
        blocksRef.current = finalBlocks;
        setBlocks(finalBlocks);
        setSelectedBlockIndices(new Set());
        didDragLassoRef.current = false;
        isDraggingBlocksRef.current = false;
        setCurrentSelectedBlockIdx(nextIdx);
        activeBlockIndex.value = nextIdx;
        triggerAutoSave(docTitleRef.current, finalBlocks);
        toastMessage.value = { text: '已刪除選取的區塊' };

        setTimeout(() => {
          handleFocusBlock(nextIdx, false);
        }, 30);
        return;
      }

      // 2. Command + X / Ctrl + X：剪下所有選中區塊
      if ((e.metaKey || e.ctrlKey) && (e.key === 'x' || e.key === 'X')) {
        e.preventDefault();
        e.stopPropagation();
        const latestBlocks = blocksRef.current;
        const selectedBlocksList = latestBlocks.filter((_, idx) => selectedBlockIndices.has(idx));
        const selectedText = formatBlocksForClipboard(selectedBlocksList);
        void copyTextWithFallback(selectedText);

        pushUndoState();
        const remainingBlocks = latestBlocks.filter((_, idx) => !selectedBlockIndices.has(idx));
        const finalBlocks = normalizeAndSyncBlocks(
          remainingBlocks.length > 0
            ? remainingBlocks
            : [
                {
                  id: 'blk-' + Math.random().toString(36).substring(2, 9),
                  type: 'paragraph' as BlockType,
                  content: '',
                },
              ]
        );

        cleanupOrphanSubDocs(latestBlocks, finalBlocks);
        blocksRef.current = finalBlocks;
        setBlocks(finalBlocks);
        setSelectedBlockIndices(new Set());
        didDragLassoRef.current = false;
        isDraggingBlocksRef.current = false;
        setCurrentSelectedBlockIdx(0);
        activeBlockIndex.value = 0;
        triggerAutoSave(docTitleRef.current, finalBlocks);
        toastMessage.value = { text: `已剪下 ${selectedBlockIndices.size} 個區塊` };
        return;
      }

      // 4. Shift + ArrowDown / ArrowUp：擴展/縮減選取範圍
      if (e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        e.stopPropagation();
        const currentArr = Array.from(selectedBlockIndices).sort((a, b) => a - b);
        const minIdx = currentArr[0];
        const maxIdx = currentArr[currentArr.length - 1];
        const newSet = new Set(selectedBlockIndices);
        if (e.key === 'ArrowDown' && maxIdx + 1 < blocks.length) {
          newSet.add(maxIdx + 1);
        } else if (e.key === 'ArrowUp' && minIdx - 1 >= 0) {
          newSet.add(minIdx - 1);
        }
        setSelectedBlockIndices(newSet);
        return;
      }

      // 5. Escape / 方向鍵：取消跨區塊選取
      if (
        e.key === 'Escape' ||
        (!e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight'))
      ) {
        setSelectedBlockIndices(new Set());
        return;
      }

      // 6. 打字覆蓋 (Type-to-overwrite)：若在多選狀態下直接輸入字元，刪除選中區塊並替換為新輸入文字
      if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        pushUndoState();
        const currentArr = Array.from(selectedBlockIndices).sort((a, b) => a - b);
        const replaceIdx = currentArr[0] ?? 0;

        const newBlock: Block = {
          id: 'blk-' + Math.random().toString(36).substring(2, 9),
          type: 'paragraph',
          content: e.key,
        };

        const remainingRaw = blocks.filter((_, idx) => !selectedBlockIndices.has(idx));
        remainingRaw.splice(Math.min(remainingRaw.length, replaceIdx), 0, newBlock);
        const remaining = normalizeAndSyncBlocks(remainingRaw);

        cleanupOrphanSubDocs(blocks, remaining);
        blocksRef.current = remaining;
        setBlocks(remaining);
        setSelectedBlockIndices(new Set());
        setCurrentSelectedBlockIdx(replaceIdx);
        activeBlockIndex.value = replaceIdx;
        triggerAutoSave(docTitleRef.current, remaining);

        setTimeout(() => {
          focusBlockStart(replaceIdx);
        }, 30);
        return;
      }
  };

  useEffect(() => {
    const listener = (e: KeyboardEvent) => globalKeyDownLatestRef.current(e);
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, [isReadOnly]);

  // 防抖自動儲存與快照紀錄
  const triggerAutoSave = (
    newTitle: string,
    newBlocks: Block[],
    taskOverrides?: {
      isTask?: boolean;
      taskChecked?: boolean;
      taskCategory?: string;
      taskSchedule?: string;
      taskFlag?: boolean;
    },
    styleOverrides?: {
      docBg?: string;
      docCardBg?: string;
      docTextColor?: string;
      docCover?: string;
      dividerStyle?: 'line' | 'pattern' | 'wave';
      themePreset?: string;
      docFont?: 'System' | 'Serif' | 'Mono' | 'Rounded';
      fullWidth?: boolean;
    },
    options?: {
      immediateCurrentDocSync?: boolean;
      immediateSave?: boolean;
    }
  ) => {
    if (isReadOnly) return;
    const scheduledDocId = latestDocRef.current.id;
    // 遞增本地編輯序號，徹底阻止先前飛行中的舊 saveDoc HTTP 回應倒蓋正在輸入的標題與內文
    bumpDocContentMutationSeq(scheduledDocId);

    const finalImmediateTitle = newTitle.trim() ? newTitle : '未命名頁面';
    lastSyncedBlocksRef.current = newBlocks;
    lastSyncedTitleRef.current = finalImmediateTitle;

    // 節流同步至全域 currentDoc Signal：連續打字時避免每敲一鍵就觸發整個 App / TabBar / OutlineSidebar 整樹同步重繪；
    // 結構性操作（增刪區塊、切換類型、Undo/Redo、樣式變更、或將大綱標題清空）立即同步，其餘一般打字於 160ms 後同步大綱與麵包屑
    const prevDocBlocks = currentDoc.value?.id === scheduledDocId ? currentDoc.value.blocks : null;
    const prevBlocksForTags = prevDocBlocks || latestDocRef.current.blocks || [];
    const resolvedDocTags = reconcileDocTagsOnBlocksChange(
      docTagsRef.current,
      prevBlocksForTags,
      newBlocks
    );
    const tagsChanged = !areTagListsEqual(docTagsRef.current, resolvedDocTags);
    if (tagsChanged) {
      docTagsRef.current = resolvedDocTags;
      setDocTags(resolvedDocTags);
    }

    const blockCountChanged = Boolean(prevDocBlocks && prevDocBlocks.length !== newBlocks.length);
    const headingEmptied = Boolean(
      prevDocBlocks &&
        !blockCountChanged &&
        newBlocks.some(
          (blk, idx) =>
            blk.type === 'heading' &&
            (blk.content || '').trim() === '' &&
            (prevDocBlocks[idx]?.content || '').trim() !== ''
        )
    );
    const syncCurrentDocSignal = () => {
      if (currentDoc.value && currentDoc.value.id === scheduledDocId) {
        currentDoc.value = {
          ...currentDoc.value,
          title: finalImmediateTitle,
          blocks: newBlocks,
          tags: resolvedDocTags,
        };
      }
    };
    if (liveSyncTimerRef.current) {
      clearTimeout(liveSyncTimerRef.current);
      liveSyncTimerRef.current = null;
    }
    if (
      options?.immediateCurrentDocSync ||
      options?.immediateSave ||
      blockCountChanged ||
      headingEmptied ||
      tagsChanged ||
      taskOverrides ||
      styleOverrides
    ) {
      syncCurrentDocSignal();
    } else {
      liveSyncTimerRef.current = setTimeout(() => {
        liveSyncTimerRef.current = null;
        if (latestDocRef.current?.id === scheduledDocId) {
          syncCurrentDocSignal();
        }
      }, 160);
    }

    const scheduledDocSnapshot = latestDocRef.current;
    const scheduledStyleSnapshot = { ...docStyleRef.current };
    const scheduledTaskState = {
      isTask,
      taskChecked,
      taskCategory,
      taskSchedule,
      taskFlag,
    };

    const executePersistSave = (isForcedFlush = false) => {
      if (liveSyncTimerRef.current) {
        clearTimeout(liveSyncTimerRef.current);
        liveSyncTimerRef.current = null;
      }
      const isSameActiveDoc = Boolean(latestDocRef.current && latestDocRef.current.id === scheduledDocId);
      const activeDoc = isSameActiveDoc
        ? latestDocRef.current
        : isForcedFlush
          ? scheduledDocSnapshot
          : null;
      if (!activeDoc || activeDoc.id !== scheduledDocId) {
        return;
      }
      const now = Date.now();
      const mergedTags = resolvedDocTags;

      const finalSavedTitle = newTitle.trim() ? newTitle : '未命名頁面';
      const latestStyle = isSameActiveDoc ? docStyleRef.current : scheduledStyleSnapshot;
      const resolvedCover = styleOverrides?.docCover !== undefined ? styleOverrides.docCover : latestStyle.docCover;
      const resolvedFont = styleOverrides?.docFont !== undefined ? styleOverrides.docFont : latestStyle.docFont;
      const resolvedTheme = styleOverrides?.themePreset !== undefined ? styleOverrides.themePreset : latestStyle.themePreset;
      const resolvedFullWidth = styleOverrides?.fullWidth !== undefined ? styleOverrides.fullWidth : latestStyle.docFullWidth;
      const updatedDoc: Document = {
        ...activeDoc,
        folderId: resolveLatestFolderId(activeDoc),
        title: finalSavedTitle,
        blocks: newBlocks,
        updatedAt: now,
        tags: mergedTags,
        isTask: taskOverrides?.isTask !== undefined ? taskOverrides.isTask : scheduledTaskState.isTask,
        taskChecked: taskOverrides?.taskChecked !== undefined ? taskOverrides.taskChecked : scheduledTaskState.taskChecked,
        taskCategory: taskOverrides?.taskCategory !== undefined ? taskOverrides.taskCategory : scheduledTaskState.taskCategory,
        taskSchedule: taskOverrides?.taskSchedule !== undefined ? taskOverrides.taskSchedule : scheduledTaskState.taskSchedule,
        taskFlag: taskOverrides?.taskFlag !== undefined ? taskOverrides.taskFlag : scheduledTaskState.taskFlag,
        coverUrl: resolvedCover,
        coverImage: resolvedCover,
        docBg: styleOverrides?.docBg !== undefined ? styleOverrides.docBg : latestStyle.docBg,
        docCardBg: styleOverrides?.docCardBg !== undefined ? styleOverrides.docCardBg : latestStyle.docCardBg,
        docTextColor: styleOverrides?.docTextColor !== undefined ? styleOverrides.docTextColor : latestStyle.docTextColor,
        docFont: resolvedFont,
        dividerStyle: styleOverrides?.dividerStyle !== undefined ? styleOverrides.dividerStyle : latestStyle.dividerStyle,
        themePreset: resolvedTheme,
        fullWidth: resolvedFullWidth,
        pageStyle: {
          fullWidth: resolvedFullWidth,
          fontFamily: resolvedFont,
          theme: resolvedTheme,
        },
      };
      upsertSharedDoc(updatedDoc);
      LocalDocStore.putDoc(updatedDoc);
      onSave?.(updatedDoc);

      // 多人即時同步廣播 (BroadcastChannel 即時通知其他分頁或在線協作者，僅在仍位於原文件時送出)
      if (isSameActiveDoc && collabChannelRef.current) {
        try {
          collabChannelRef.current.postMessage({
            type: 'COLLAB_UPDATE',
            blocks: newBlocks,
            docTitle: newTitle,
            author: '我 (線上)',
            timestamp: now,
          });
        } catch (e) {
          // ignore channel error
        }
      }

      // 若離上次自動快照超過 60 秒且有內容，自動儲存快照
      if (now - lastSnapshotTimeRef.current > 60000 && newBlocks.length > 0) {
        lastSnapshotTimeRef.current = now;
        LocalDocStore.putSnapshot({
          id: 'snap-' + now.toString(36) + '-' + Math.random().toString(36).substring(2, 6),
          docId: scheduledDocId,
          title: newTitle,
          blocks: cloneBlocksForUndo(newBlocks),
          timestamp: now,
          summary: `自動快照 (${newBlocks.length} 個區塊)`,
          isManual: false,
        });
      }
    };

    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (options?.immediateSave) {
      pendingSaveFlushRef.current = null;
      executePersistSave(false);
    } else {
      const flushFn = () => executePersistSave(true);
      pendingSaveFlushRef.current = flushFn;
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        if (pendingSaveFlushRef.current === flushFn) {
          pendingSaveFlushRef.current = null;
        }
        executePersistSave(false);
      }, 500);
    }
  };

  // 全域頁面樣式與風格套用（同步寫入 docStyleRef 防止同 tick 連續套用發生 Stale Closure 覆寫）
  const handleApplyDocStyle = (updates: {
    docBg?: string;
    docCardBg?: string;
    docTextColor?: string;
    docCover?: string;
    dividerStyle?: 'line' | 'pattern' | 'wave';
    themePreset?: string;
    docFont?: 'System' | 'Serif' | 'Mono' | 'Rounded';
    fullWidth?: boolean;
  }) => {
    const safeUpdates = { ...updates };
    if (safeUpdates.docCover !== undefined && safeUpdates.docCover !== '' && !isSafeMediaUrl(safeUpdates.docCover)) {
      toastMessage.value = { text: '不支援的封面圖片網址協議' };
      delete safeUpdates.docCover;
    }

    const nextStyle = { ...docStyleRef.current };
    if (safeUpdates.docBg !== undefined) {
      setDocBg(safeUpdates.docBg);
      nextStyle.docBg = safeUpdates.docBg;
    }
    if (safeUpdates.docCardBg !== undefined) {
      setDocCardBg(safeUpdates.docCardBg);
      nextStyle.docCardBg = safeUpdates.docCardBg;
    }
    if (safeUpdates.docTextColor !== undefined) {
      setDocTextColor(safeUpdates.docTextColor);
      nextStyle.docTextColor = safeUpdates.docTextColor;
    }
    if (safeUpdates.docCover !== undefined) {
      setDocCover(safeUpdates.docCover);
      nextStyle.docCover = safeUpdates.docCover;
    }
    if (safeUpdates.dividerStyle !== undefined) {
      setDividerStyle(safeUpdates.dividerStyle);
      nextStyle.dividerStyle = safeUpdates.dividerStyle;
    }
    if (safeUpdates.themePreset !== undefined) {
      setThemePreset(safeUpdates.themePreset);
      nextStyle.themePreset = safeUpdates.themePreset;
    }
    if (safeUpdates.docFont !== undefined) {
      setDocFont(safeUpdates.docFont);
      nextStyle.docFont = safeUpdates.docFont;
    }
    if (safeUpdates.fullWidth !== undefined) {
      setDocFullWidth(safeUpdates.fullWidth);
      nextStyle.docFullWidth = safeUpdates.fullWidth;
    }
    docStyleRef.current = nextStyle;

    triggerAutoSave(docTitle, blocks, undefined, safeUpdates);
  };

  // Undo / Redo 歷史棧操作
  const pushUndoState = () => {
    undoStackRef.current.push({
      title: docTitleRef.current,
      blocks: cloneBlocksForUndo(blocksRef.current),
    });
    if (undoStackRef.current.length > 50) {
      undoStackRef.current.shift();
    }
    redoStackRef.current = [];
  };

  const handleUndo = () => {
    if (isReadOnly || previewSnapshot.value) return;
    if (undoStackRef.current.length === 0) return;
    const prev = undoStackRef.current.pop()!;
    const currentSnapshotBlocks = cloneBlocksForUndo(blocksRef.current);
    redoStackRef.current.push({
      title: docTitleRef.current,
      blocks: currentSnapshotBlocks,
    });
    lastTextUndoPushRef.current = { blockIndex: -1, ts: 0 };
    restoreSubDocMetaForBlocks(prev.blocks);
    cleanupOrphanSubDocs(currentSnapshotBlocks, prev.blocks);
    docTitleRef.current = prev.title;
    blocksRef.current = prev.blocks;
    setDocTitle(prev.title);
    setBlocks(prev.blocks);
    triggerAutoSave(prev.title, prev.blocks, undefined, undefined, { immediateCurrentDocSync: true });
    toastMessage.value = { text: '↩ 已撤銷 (Undo)' };
  };

  const handleRedo = () => {
    if (isReadOnly || previewSnapshot.value) return;
    if (redoStackRef.current.length === 0) return;
    const next = redoStackRef.current.pop()!;
    const currentSnapshotBlocks = cloneBlocksForUndo(blocksRef.current);
    undoStackRef.current.push({
      title: docTitleRef.current,
      blocks: currentSnapshotBlocks,
    });
    lastTextUndoPushRef.current = { blockIndex: -1, ts: 0 };
    restoreSubDocMetaForBlocks(next.blocks);
    cleanupOrphanSubDocs(currentSnapshotBlocks, next.blocks);
    docTitleRef.current = next.title;
    blocksRef.current = next.blocks;
    setDocTitle(next.title);
    setBlocks(next.blocks);
    triggerAutoSave(next.title, next.blocks, undefined, undefined, { immediateCurrentDocSync: true });
    toastMessage.value = { text: '↪ 已重做 (Redo)' };
  };

  const undoRedoHandlersRef = useRef({ handleUndo, handleRedo });
  undoRedoHandlersRef.current = { handleUndo, handleRedo };

  // 監聽全域快捷鍵 Cmd/Ctrl+Z (Undo) 與 Cmd/Ctrl+Shift+Z / Cmd/Ctrl+Y (Redo)
  // 透過 ref 存取最新處理函式，避免每次按鍵都拆裝 window keydown 監聽器
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (isReadOnly || previewSnapshot.value || e.isComposing || e.keyCode === 229) return;
      const isMod = e.metaKey || e.ctrlKey;
      if (!isMod) return;
      const lowerKey = e.key.toLowerCase();
      if (lowerKey !== 'z' && lowerKey !== 'y') return;

      // 放行畫布外部的原生輸入控制項（側邊欄搜尋框、標題輸入框、彈窗輸入框等）
      const activeEl = window.document.activeElement as HTMLElement | null;
      const isNativeInput = Boolean(
        activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')
      );
      const isInsideCanvas = Boolean(activeEl && blocksContainerRef.current?.contains(activeEl));
      if (isNativeInput && !isInsideCanvas) {
        return;
      }

      if (lowerKey === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          undoRedoHandlersRef.current.handleRedo();
        } else {
          undoRedoHandlersRef.current.handleUndo();
        }
      } else if (lowerKey === 'y') {
        e.preventDefault();
        undoRedoHandlersRef.current.handleRedo();
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [isReadOnly]);

  const handleTitleChange = (val: string) => {
    if (val === docTitleRef.current) return;
    docTitleRef.current = val;
    lastLocalTitleRef.current = val;
    setDocTitle(val);
    triggerAutoSave(val, blocksRef.current);
  };

  const handleUpdateBlock = (index: number, content: string, meta?: any, newType?: BlockType) => {
    const currentBlocks = blocksRef.current;
    const targetBlock = currentBlocks[index];
    if (!targetBlock) return;

    const isStructuralChange = newType !== undefined || meta !== undefined;
    // 若純文字內容完全未變化，跳過無意義的狀態更新與重繪
    if (!isStructuralChange && content === (targetBlock.content || '')) {
      return;
    }

    // Slash 選單同步與開啟（打通手機軟鍵盤 input / compositionend 路徑，並於非觸發文字或組字中立即關閉）
    const targetRowForSlash = findBlockRowElement(index);
    const editableElForSlash = (targetRowForSlash?.querySelector('[contenteditable="true"]') ||
      targetRowForSlash?.querySelector('.nraft-block-item__content [contenteditable]')) as HTMLElement | null;
    const selForSlash = window.getSelection();

    if (slashStateRef.current.visible) {
      if (!interactingWithSlashMenuRef.current) {
        const hasFocusInEditable = Boolean(
          selForSlash?.focusNode &&
            (!editableElForSlash || editableElForSlash.contains(selForSlash.focusNode))
        );
        const textBefore = hasFocusInEditable
          ? getTextBeforeCaretInEditable(editableElForSlash, selForSlash)
          : content;
        const slashTrigger = extractSlashTrigger(textBefore);
        if (
          isEditorComposingRef.current ||
          slashStateRef.current.blockIndex !== index ||
          !slashTrigger
        ) {
          closeSlashMenuIfOpen();
        } else {
          const nextCursorOffset =
            hasFocusInEditable && selForSlash
              ? computeCaretMarkdownOffset(selForSlash, editableElForSlash)
              : undefined;
          if (
            slashTrigger.query !== slashStateRef.current.query ||
            (nextCursorOffset !== undefined && nextCursorOffset !== slashStateRef.current.cursorOffset)
          ) {
            setSlashState((s) =>
              s.visible
                ? {
                    ...s,
                    query: slashTrigger.query,
                    cursorOffset: nextCursorOffset !== undefined ? nextCursorOffset : s.cursorOffset,
                  }
                : s
            );
          }
        }
      }
    } else if (
      !isStructuralChange &&
      !isReadOnly &&
      !previewSnapshot.value &&
      !isEditorComposingRef.current &&
      SLASH_SUPPORTED_BLOCK_TYPES.has(targetBlock.type) &&
      editableElForSlash
    ) {
      const activeEl = window.document.activeElement as HTMLElement | null;
      const isDirectlyFocused =
        activeEl === editableElForSlash ||
        Boolean(activeEl && editableElForSlash.contains(activeEl));
      const isBodyFallbackFocused =
        (!activeEl ||
          activeEl === window.document.body ||
          activeEl === window.document.documentElement) &&
        Boolean(selForSlash?.focusNode && editableElForSlash.contains(selForSlash.focusNode));
      const isSelectionCollapsed = !selForSlash || selForSlash.isCollapsed;

      if ((isDirectlyFocused || isBodyFallbackFocused) && isSelectionCollapsed) {
        const textBefore =
          selForSlash && selForSlash.focusNode
            ? getTextBeforeCaretInEditable(editableElForSlash, selForSlash)
            : content;
        const slashTrigger = extractSlashTrigger(textBefore);
        if (slashTrigger) {
          openOrUpdateSlashMenu(index, slashTrigger.query, selForSlash, editableElForSlash);
        }
      }
    }

    if (!hasInteracted) setHasInteracted(true);
    if (activeSelectionBlockIdxRef.current !== index) {
      activeSelectionBlockIdxRef.current = index;
      setCurrentSelectedBlockIdx(index);
    }
    if (activeBlockIndex.value !== index) {
      activeBlockIndex.value = index;
    }

    if (isStructuralChange) {
      pushUndoState();
      lastTextUndoPushRef.current = { blockIndex: -1, ts: 0 };
    } else if (content !== targetBlock.content) {
      // 純文字輸入：以 800ms 防抖分段快照，避免按 Cmd/Ctrl+Z 抹除整段文字
      const now = Date.now();
      const last = lastTextUndoPushRef.current;
      if (last.blockIndex !== index || now - last.ts > 800) {
        pushUndoState();
        lastTextUndoPushRef.current = { blockIndex: index, ts: now };
      }
    }

    const nextType = newType || targetBlock.type;
    const isImageContentSave =
      nextType === 'image' && content !== (targetBlock.content || '') && Boolean(content);

    const updated = [...currentBlocks];
    updated[index] = {
      ...targetBlock,
      type: nextType,
      content,
      meta: meta !== undefined ? meta : targetBlock.meta,
    };

    let normalized: Block[];
    if (isStructuralChange) {
      normalized = normalizeAndSyncBlocks(updated);
      cleanupOrphanSubDocs(currentBlocks, normalized);
    } else {
      // 純文字更新不會改變區塊型別或卡片並排結構，直接跳過 O(N) normalizeBlockRows 與孤兒子頁掃描
      normalized = updated;
    }

    blocksRef.current = normalized;
    setBlocks(normalized);
    triggerAutoSave(docTitleRef.current, normalized, undefined, undefined, {
      immediateCurrentDocSync: isStructuralChange || isImageContentSave,
      immediateSave: isImageContentSave,
    });

    // 關鍵同步：僅在標題文字實質變動時才同步更新子文檔標題；
    // 單純勾選完成或修改排程／截止日等中繼欄位絕不可用母頁舊標題倒蓋詳情頁最新標題
    const targetSubDocId = normalized[index]?.meta?.subDocId;
    const nextCardTitle = meta !== undefined ? meta?.cardTitle : targetBlock.meta?.cardTitle;
    const titleChanged =
      content !== targetBlock.content ||
      nextCardTitle !== targetBlock.meta?.cardTitle;
    const newCardTitle = normalized[index]?.meta?.cardTitle || content;
    if (titleChanged && targetSubDocId && newCardTitle && isSubDocCarrierBlock(normalized[index])) {
      syncSubDocTitle(targetSubDocId, newCardTitle);
    }
  };

  const findBlockRowElement = (targetIndex: number): HTMLElement | null => {
    const scope = blocksContainerRef.current || window.document;
    return scope.querySelector(`.nraft-block-row[data-block-index="${targetIndex}"]`) as HTMLElement | null;
  };

  // 記錄非同步 DOM 渲染後的焦點與游標目標 (F3 向上合併銜接處還原)
  const pendingFocusRef = useRef<{ blockIndex: number; cursorOffset?: number; atEnd?: boolean } | null>(null);

  useLayoutEffect(() => {
    if (pendingFocusRef.current) {
      const { blockIndex, cursorOffset, atEnd } = pendingFocusRef.current;
      pendingFocusRef.current = null;

      const targetRow = findBlockRowElement(blockIndex);
      if (targetRow) {
        const editable = (targetRow.querySelector('[contenteditable="true"]') ||
          targetRow.querySelector('.nraft-block-item__content [contenteditable]')) as HTMLElement;
        if (editable) {
          if (cursorOffset !== undefined) {
            setCaretPosition(editable, cursorOffset);
          } else if (atEnd) {
            setCaretPosition(editable, (editable.innerText || '').length);
          } else {
            setCaretPosition(editable, 0);
          }
        }
      }
    }
  }, [blocks]);

  /**
   * 透過 requestAnimationFrame 與原生 Selection/Range API
   * 精確將焦點與游標錨定在目標區塊的開頭 (collapse to start)
   */
  const focusBlockStart = (targetIndex: number) => {
    requestAnimationFrame(() => {
      const targetRow = findBlockRowElement(targetIndex);
      if (!targetRow) return;

      const editable = (targetRow.querySelector('[contenteditable="true"]') ||
        targetRow.querySelector('.nraft-block-item__content [contenteditable]')) as HTMLElement;
      if (!editable) return;

      editable.focus();
      const sel = window.getSelection();
      if (!sel) return;

      try {
        const range = window.document.createRange();
        range.selectNodeContents(editable);
        range.collapse(true); // true: 折疊到起點 (Start)
        sel.removeAllRanges();
        sel.addRange(range);
      } catch {
        sel.selectAllChildren(editable);
        sel.collapseToStart();
      }
    });
  };

  // 標題欄位鍵盤事件：按下 Enter 跳至下方內容區塊第一個並直接聚焦打字
  // 嚴格遵守 IME 安全防呆（isComposing / keyCode=229 / isTitleComposingRef / event.timeStamp 視窗），避免選字確認誤跳離開標題欄
  const handleTitleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      const withinCompWindow =
        (lastTitleCompositionEndTsRef.current !== null &&
          typeof e.timeStamp === 'number' &&
          e.timeStamp > 0 &&
          Math.abs(e.timeStamp - lastTitleCompositionEndTsRef.current) < 50) ||
        Date.now() - lastTitleCompositionEndTimeRef.current < 60;
      if (
        e.isComposing ||
        (e as any).nativeEvent?.isComposing ||
        e.keyCode === 229 ||
        isTitleComposingRef.current ||
        withinCompWindow
      ) {
        return;
      }
      e.preventDefault();
      if (isReadOnly || previewSnapshot.value) return;

      if (blocks.length === 0) {
        const newBlock: Block = {
          id: 'blk-' + Math.random().toString(36).substring(2, 9),
          type: 'paragraph',
          content: '',
        };
        const updated = [newBlock];
        setBlocks(updated);
        triggerAutoSave(docTitle, updated);
        setCurrentSelectedBlockIdx(0);
        activeBlockIndex.value = 0;
        setTimeout(() => focusBlockStart(0), 30);
      } else {
        const firstBlock = blocks[0];
        const isNonText = firstBlock.type === 'divider' || firstBlock.type === 'image' || firstBlock.type === 'link';
        if (isNonText) {
          const newBlock: Block = {
            id: 'blk-' + Math.random().toString(36).substring(2, 9),
            type: 'paragraph',
            content: '',
          };
          const updated = [newBlock, ...blocks];
          setBlocks(updated);
          triggerAutoSave(docTitle, updated);
          setCurrentSelectedBlockIdx(0);
          activeBlockIndex.value = 0;
          setTimeout(() => focusBlockStart(0), 30);
        } else {
          setCurrentSelectedBlockIdx(0);
          activeBlockIndex.value = 0;
          focusBlockStart(0);
        }
      }
    }
  };

  const handleEnter = (
    index: number,
    splitContent?: { before: string; after: string },
    inheritType?: BlockType
  ) => {
    setHasInteracted(true);
    pushUndoState();

    const currentBlock = blocks[index];
    const updated = [...blocks];

    // 決定新區塊類型與 meta (支援 list 序號自增、todo checked 重置為 false、保留縮排 indent)
    const targetType = inheritType || (currentBlock.type === 'list' || currentBlock.type === 'todo' ? currentBlock.type : 'paragraph');
    let nextType: BlockType = 'paragraph';
    let nextMeta: any = undefined;

    if (targetType === 'list') {
      nextType = 'list';
      if (currentBlock.meta?.ordered) {
        nextMeta = {
          ...currentBlock.meta,
          ordered: true,
          orderIndex: (currentBlock.meta?.orderIndex || 1) + 1,
        };
      } else {
        nextMeta = {
          ...currentBlock.meta,
          ordered: false,
        };
      }
    } else if (targetType === 'todo') {
      nextType = 'todo';
      // 待辦事項延續時，僅保留縮排並重置 checked；絕不將上一個任務的 subDocId / 日期 / 表情 / 評論誤複製到新列
      nextMeta = {
        checked: false,
      };
    }

    // 折疊清單產生子區塊時縮排 +1，並確保 toggle 展開
    if (currentBlock.type === 'toggle') {
      const curIndent = currentBlock.meta?.indent || 0;
      nextMeta = {
        ...(nextMeta || {}),
        indent: Math.min(5, curIndent + 1),
      };
      if (currentBlock.meta?.collapsed) {
        updated[index] = {
          ...currentBlock,
          meta: {
            ...currentBlock.meta,
            collapsed: false,
          },
        };
      }
    } else if (currentBlock.meta?.indent) {
      nextMeta = {
        ...(nextMeta || {}),
        indent: currentBlock.meta.indent,
      };
    }

    // 若有拆分內容，當前區塊保留 before
    if (splitContent) {
      updated[index] = {
        ...currentBlock,
        content: splitContent.before,
      };
    }

    const newBlock: Block = {
      id: 'blk-' + Math.random().toString(36).substring(2, 9),
      type: nextType,
      content: splitContent ? splitContent.after : '',
      meta: nextMeta,
    };

    updated.splice(index + 1, 0, newBlock);
    const synced = syncOrderedListMeta(updated);
    setBlocks(synced);
    setCurrentSelectedBlockIdx(index + 1);
    activeBlockIndex.value = index + 1;
    triggerAutoSave(docTitle, synced);

    // 透過 requestAnimationFrame 與 DOM Range 精確聚焦新區塊開頭
    focusBlockStart(index + 1);
  };

  // 區塊拖曳重排邏輯 (支援多選/單選區塊與父子群組移動 + 卡片/頁面同排並排與上限3個控制)
  const handleDropBlock = (fromIdx: number, toIdx: number, position: BlockDropPosition) => {
    if (
      selectedBlockIndices.size > 1 &&
      selectedBlockIndices.has(fromIdx) &&
      (position === 'before' || position === 'after')
    ) {
      if (selectedBlockIndices.has(toIdx)) return;
      const selectedSorted = Array.from(selectedBlockIndices).sort((a, b) => a - b);
      const selectedSet = new Set(selectedSorted);
      const moving = selectedSorted.map((idx) => blocks[idx]).filter(Boolean);
      if (moving.length === 0) return;

      pushUndoState();
      const targetAnchorIdx = position === 'before' ? toIdx : toIdx + 1;
      const precedingSelectedCount = selectedSorted.filter((i) => i < targetAnchorIdx).length;
      const adjustedInsertIdx = Math.max(0, targetAnchorIdx - precedingSelectedCount);
      const remaining = blocks.filter((_, idx) => !selectedSet.has(idx));
      remaining.splice(adjustedInsertIdx, 0, ...moving);

      const normalized = normalizeAndSyncBlocks(remaining);
      setBlocks(normalized);
      const nextSelected = new Set<number>();
      for (let k = 0; k < moving.length; k++) {
        nextSelected.add(adjustedInsertIdx + k);
      }
      setSelectedBlockIndices(nextSelected);
      setCurrentSelectedBlockIdx(adjustedInsertIdx);
      activeBlockIndex.value = adjustedInsertIdx;
      triggerAutoSave(docTitle, normalized);
      return;
    }

    const movingId = blocks[fromIdx]?.id;
    const updated = moveBlockWithRowLayout(blocks, fromIdx, toIdx, position);
    if (updated === blocks) return;

    pushUndoState();
    const normalized = normalizeAndSyncBlocks(updated);
    setBlocks(normalized);
    if (movingId) {
      const nextIdx = normalized.findIndex((b) => b.id === movingId);
      if (nextIdx !== -1) {
        if (selectedBlockIndices.has(fromIdx)) {
          setSelectedBlockIndices(new Set([nextIdx]));
        }
        setCurrentSelectedBlockIdx(nextIdx);
        activeBlockIndex.value = nextIdx;
      }
    }
    triggerAutoSave(docTitle, normalized);
  };

  const handleBackspace = (index: number) => {
    setHasInteracted(true);
    // 當首個區塊為空且下方還有其他區塊時，直接刪除該空白首塊並聚焦新首塊
    if (index === 0) {
      if (blocks.length > 1 && (!blocks[0]?.content || blocks[0].content.trim() === '')) {
        handleDeleteBlock(0);
      }
      return;
    }
    if (index < 0 || blocks.length <= 1) return;

    pushUndoState();
    const currentBlock = blocks[index];
    const prevBlock = blocks[index - 1];
    const updated = [...blocks];

    // 支援文字合併的區塊類型（具詳情頁的子頁載體如含 subDocId 的 todo 不可合併，防吞噬下方文字）
    const mergeableTypes: BlockType[] = ['paragraph', 'heading', 'list', 'quote', 'todo', 'toggle', 'callout'];
    const canMerge = mergeableTypes.includes(prevBlock.type) && !isSubDocCarrierBlock(prevBlock);

    if (canMerge) {
      const prevContent = prevBlock.content || '';
      const currentContent = currentBlock.content || '';
      const cursorOffset = prevContent.length; // 游標精確停在銜接處
      const mergedText = prevContent + currentContent;

      updated[index - 1] = {
        ...prevBlock,
        content: mergedText,
      };
      updated.splice(index, 1);
      const synced = syncOrderedListMeta(updated);
      blocksRef.current = synced;
      setBlocks(synced);

      const targetIdx = index - 1;
      setCurrentSelectedBlockIdx(targetIdx);
      activeBlockIndex.value = targetIdx;
      triggerAutoSave(docTitleRef.current, synced);

      // 排程游標精確定位至銜接點
      pendingFocusRef.current = {
        blockIndex: targetIdx,
        cursorOffset: cursorOffset,
      };
    } else {
      // 前一個區塊非文字區塊（如 divider, image, 詳情頁任務等）：若當前區塊為空則直接移除
      if (!currentBlock.content || currentBlock.content.trim() === '') {
        updated.splice(index, 1);
        const synced = syncOrderedListMeta(updated);
        blocksRef.current = synced;
        setBlocks(synced);
        const targetIdx = index - 1;
        setCurrentSelectedBlockIdx(targetIdx);
        activeBlockIndex.value = targetIdx;
        triggerAutoSave(docTitleRef.current, synced);

        pendingFocusRef.current = {
          blockIndex: targetIdx,
          atEnd: true,
        };
      }
    }
  };

  // 刪除指定區塊（支援空白首塊、表格、卡片、附件等所有區塊類型；若該區塊位於多選集合中，一併刪除所有選中區塊）
  const handleDeleteBlock = (index: number) => {
    if (index < 0 || index >= blocks.length) return;

    pushUndoState();
    const isBatchDelete = selectedBlockIndices.size > 1 && selectedBlockIndices.has(index);
    const indicesToRemove = isBatchDelete ? selectedBlockIndices : new Set([index]);
    const firstRemoved = isBatchDelete ? Math.min(...Array.from(selectedBlockIndices)) : index;
    const remaining = blocks.filter((_, idx) => !indicesToRemove.has(idx));

    if (remaining.length === 0) {
      const emptyBlock: Block = {
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'paragraph',
        content: '',
      };
      cleanupOrphanSubDocs(blocks, [emptyBlock]);
      blocksRef.current = [emptyBlock];
      setBlocks([emptyBlock]);
      setSelectedBlockIndices(new Set());
      setCurrentSelectedBlockIdx(0);
      activeBlockIndex.value = 0;
      triggerAutoSave(docTitle, [emptyBlock]);
      pendingFocusRef.current = { blockIndex: 0, atEnd: false };
      toastMessage.value = { text: isBatchDelete ? '已刪除選取的區塊' : '已刪除區塊' };
      return;
    }

    const normalized = normalizeAndSyncBlocks(remaining);
    cleanupOrphanSubDocs(blocks, normalized);
    blocksRef.current = normalized;
    setBlocks(normalized);
    setSelectedBlockIndices(new Set());

    const targetIdx = firstRemoved === 0 ? 0 : Math.max(0, Math.min(normalized.length - 1, firstRemoved - 1));
    setCurrentSelectedBlockIdx(targetIdx);
    activeBlockIndex.value = targetIdx;
    triggerAutoSave(docTitle, normalized);
    toastMessage.value = { text: isBatchDelete ? '已刪除選取的區塊' : '已刪除區塊' };

    pendingFocusRef.current = {
      blockIndex: targetIdx,
      atEnd: firstRemoved > 0,
    };
  };

  const isRichInlineBlockType = (t?: string) =>
    t === 'heading' ||
    t === 'paragraph' ||
    t === 'list' ||
    t === 'todo' ||
    t === 'quote' ||
    t === 'toggle' ||
    t === 'callout';

  const openImageFormatInspector = () => {
    setInspectorTab('format');
    if (!isReadOnly && isDesktop.value) {
      openInspectorDrawer('format');
    }
  };

  // 將剪貼簿或拖放的圖片檔案安全轉為圖片區塊（默認尺寸「自動」、適應「適應」），
  // 採用佔位 blockId + 非同步壓縮 + 按 blockId 精準回填 + 立即落盤存檔，徹底杜絕撐爆版面與偶發消失！
  const insertImageFilesAsBlocks = async (files: File[], targetIdxOverride?: number) => {
    if (previewSnapshot.value || isReadOnly || !files || files.length === 0) return;
    const pasteDocId = latestDocRef.current.id;
    const currentBlocks = blocksRef.current;
    const baseIdx =
      targetIdxOverride !== undefined
        ? Math.max(0, Math.min(currentBlocks.length - 1, targetIdxOverride))
        : activeSelectionBlockIdxRef.current >= 0 && activeSelectionBlockIdxRef.current < currentBlocks.length
          ? activeSelectionBlockIdxRef.current
          : Math.max(0, currentBlocks.length - 1);

    setHasInteracted(true);
    pushUndoState();

    const placeholders: Array<{ id: string; file: File; block: Block }> = files.map((file, i) => {
      const id = `blk-img-${Date.now().toString(36)}-${i}-${Math.random().toString(36).slice(2, 6)}`;
      return {
        id,
        file,
        block: {
          id,
          type: 'image',
          content: '',
          meta: {
            imageSize: 'auto',
            imageFit: 'fit',
            uploading: true,
            alt: (file.name || '').trim() || '筆記圖片',
          },
        },
      };
    });

    const curBlock = currentBlocks[baseIdx];
    const replaceCurrentEmpty =
      Boolean(curBlock) &&
      ((curBlock.type === 'paragraph' && (!curBlock.content || curBlock.content.trim() === '')) ||
        (curBlock.type === 'image' && (!curBlock.content || curBlock.content.trim() === '')));

    const updated = [...currentBlocks];
    const insertStartIdx = replaceCurrentEmpty ? baseIdx : baseIdx + 1;
    const newImageBlocks = placeholders.map((p) => p.block);

    if (replaceCurrentEmpty) {
      updated.splice(baseIdx, 1, ...newImageBlocks);
    } else {
      updated.splice(insertStartIdx, 0, ...newImageBlocks);
    }

    // 確保圖片區塊之後有可繼續打字的段落
    const afterLastImageIdx = insertStartIdx + newImageBlocks.length;
    if (afterLastImageIdx >= updated.length || updated[afterLastImageIdx]?.type !== 'paragraph') {
      updated.splice(afterLastImageIdx, 0, {
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'paragraph',
        content: '',
      });
    }

    const syncedInitial = normalizeAndSyncBlocks(updated);
    blocksRef.current = syncedInitial;
    setBlocks(syncedInitial);
    activeSelectionBlockIdxRef.current = insertStartIdx;
    setCurrentSelectedBlockIdx(insertStartIdx);
    activeBlockIndex.value = insertStartIdx;
    openImageFormatInspector();

    let successCount = 0;
    const errors: string[] = [];

    for (const item of placeholders) {
      const processed = await processEditorImageFile(item.file);
      // 若轉碼期間已切換文件，放棄寫回
      if (latestDocRef.current.id !== pasteDocId) return;

      const latestList = [...blocksRef.current];
      const liveIdx = latestList.findIndex((b) => b.id === item.id);
      if (liveIdx === -1) continue;

      if (!processed.error && processed.dataUrl && isSafeMediaUrl(processed.dataUrl)) {
        const prevMeta = { ...(latestList[liveIdx].meta || {}) };
        delete prevMeta.uploading;
        latestList[liveIdx] = {
          ...latestList[liveIdx],
          type: 'image',
          content: processed.dataUrl,
          meta: {
            ...prevMeta,
            imageSize: prevMeta.imageSize || 'auto',
            imageFit: prevMeta.imageFit || 'fit',
            alt: processed.fileName || prevMeta.alt || '筆記圖片',
          },
        };
        const synced = normalizeAndSyncBlocks(latestList);
        blocksRef.current = synced;
        setBlocks(synced);
        activeSelectionBlockIdxRef.current = liveIdx;
        setCurrentSelectedBlockIdx(liveIdx);
        activeBlockIndex.value = liveIdx;
        // 圖片就緒後立即同步並落盤存檔，避免使用者貼完圖立刻刷新或切頁導致圖片消失
        triggerAutoSave(docTitleRef.current, synced, undefined, undefined, {
          immediateCurrentDocSync: true,
          immediateSave: true,
        });
        successCount += 1;
      } else {
        latestList.splice(liveIdx, 1);
        const fallbackList =
          latestList.length > 0
            ? latestList
            : [{ id: 'blk-' + Math.random().toString(36).substring(2, 9), type: 'paragraph' as BlockType, content: '' }];
        const synced = normalizeAndSyncBlocks(fallbackList);
        blocksRef.current = synced;
        setBlocks(synced);
        errors.push(processed.error || '圖片格式不支援或讀取失敗');
      }
    }

    if (errors.length > 0) {
      toastMessage.value = { text: errors[0] };
    } else if (successCount > 0) {
      toastMessage.value = { text: successCount > 1 ? `已貼上 ${successCount} 張圖片` : '已貼上圖片' };
    }
  };

  // 將合法安全圖片 URL 清單插入為獨立圖片區塊（用於剪貼簿 text/html 內嵌 <img>）
  const insertImageUrlsAsBlocks = (urls: string[], targetIdxOverride?: number) => {
    if (previewSnapshot.value || isReadOnly || urls.length === 0) return;
    const safeUrls = urls.filter((u) => isSafeMediaUrl(u));
    if (safeUrls.length === 0) return;

    const currentBlocks = blocksRef.current;
    const baseIdx =
      targetIdxOverride !== undefined
        ? Math.max(0, Math.min(currentBlocks.length - 1, targetIdxOverride))
        : activeSelectionBlockIdxRef.current >= 0 && activeSelectionBlockIdxRef.current < currentBlocks.length
          ? activeSelectionBlockIdxRef.current
          : Math.max(0, currentBlocks.length - 1);

    setHasInteracted(true);
    pushUndoState();

    const newImageBlocks: Block[] = safeUrls.map((url, i) => ({
      id: `blk-img-${Date.now().toString(36)}-${i}-${Math.random().toString(36).slice(2, 6)}`,
      type: 'image',
      content: url,
      meta: {
        imageSize: 'auto',
        imageFit: 'fit',
        alt: '筆記圖片',
      },
    }));

    const curBlock = currentBlocks[baseIdx];
    const replaceCurrentEmpty =
      Boolean(curBlock) &&
      ((curBlock.type === 'paragraph' && (!curBlock.content || curBlock.content.trim() === '')) ||
        (curBlock.type === 'image' && (!curBlock.content || curBlock.content.trim() === '')));

    const updated = [...currentBlocks];
    const insertStartIdx = replaceCurrentEmpty ? baseIdx : baseIdx + 1;
    if (replaceCurrentEmpty) {
      updated.splice(baseIdx, 1, ...newImageBlocks);
    } else {
      updated.splice(insertStartIdx, 0, ...newImageBlocks);
    }

    const afterLastImageIdx = insertStartIdx + newImageBlocks.length;
    if (afterLastImageIdx >= updated.length || updated[afterLastImageIdx]?.type !== 'paragraph') {
      updated.splice(afterLastImageIdx, 0, {
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'paragraph',
        content: '',
      });
    }

    const synced = normalizeAndSyncBlocks(updated);
    blocksRef.current = synced;
    setBlocks(synced);
    activeSelectionBlockIdxRef.current = insertStartIdx;
    setCurrentSelectedBlockIdx(insertStartIdx);
    activeBlockIndex.value = insertStartIdx;
    openImageFormatInspector();
    triggerAutoSave(docTitleRef.current, synced, undefined, undefined, {
      immediateCurrentDocSync: true,
      immediateSave: true,
    });
    toastMessage.value = { text: safeUrls.length > 1 ? `已貼上 ${safeUrls.length} 張圖片` : '已貼上圖片' };
  };

  // 向後端抓取真實網頁 Metadata（OG title / description / image / favicon）並安全回填至指定連結卡片區塊
  const fetchAndApplyLinkPreview = async (
    blockId: string,
    targetUrl: string,
    forceOverwrite = false
  ) => {
    const requestDocId = activeDocIdRef.current;
    setReloadingLinkIds((prev) => {
      const next = new Set(prev);
      next.add(blockId);
      return next;
    });

    try {
      const preview = await ApiService.fetchLinkPreview(targetUrl);
      if (activeDocIdRef.current !== requestDocId) return;

      const latest = blocksRef.current;
      const idx = latest.findIndex((b) => b.id === blockId && b.type === 'link');
      if (idx === -1) return;

      const updated = [...latest];
      updated[idx] = mergeLinkPreviewIntoBlock(latest[idx], preview, forceOverwrite);
      blocksRef.current = updated;
      setBlocks(updated);
      triggerAutoSave(docTitleRef.current, updated, undefined, undefined, {
        immediateCurrentDocSync: true,
        immediateSave: true,
      });

      if (forceOverwrite) {
        toastMessage.value = {
          text: preview.fetched
            ? '已重新載入連結資訊'
            : preview.error || '目標網頁無法讀取，已使用網址預設資訊',
        };
      }
    } catch (err: any) {
      if (activeDocIdRef.current !== requestDocId) return;
      const latest = blocksRef.current;
      const idx = latest.findIndex((b) => b.id === blockId && b.type === 'link');
      if (idx !== -1 && latest[idx].meta?.linkLoading) {
        const updated = [...latest];
        updated[idx] = {
          ...latest[idx],
          meta: {
            ...(latest[idx].meta || {}),
            linkLoading: false,
          },
        };
        blocksRef.current = updated;
        setBlocks(updated);
        triggerAutoSave(docTitleRef.current, updated);
      }
      if (forceOverwrite) {
        toastMessage.value = { text: err?.message || '重新載入連結資訊失敗' };
      }
    } finally {
      setReloadingLinkIds((prev) => {
        if (!prev.has(blockId)) return prev;
        const next = new Set(prev);
        next.delete(blockId);
        return next;
      });
    }
  };

  // 支援貼上圖片（剪貼簿檔案 / HTML 內嵌圖）、貼上網頁連結轉為連結卡片與 Markdown 格式文字
  const handlePaste = (e: ClipboardEvent) => {
    if (previewSnapshot.value || isReadOnly) return;

    const targetEl = e.target as HTMLElement | null;
    const activeEl = window.document.activeElement as HTMLElement | null;
    const pasteOrigin = targetEl || activeEl;
    const isInsideProtectedSubEditor = Boolean(
      pasteOrigin?.closest(
        '.nui-code-block-container, .nui-code-block, .nui-math-block, .nui-mermaid-block, .nui-table-floating-card-wrap'
      )
    );
    const isInsideImageUrlInput = Boolean(pasteOrigin?.closest('.nraft-block-item__image-box'));
    const isNativeTextField =
      targetEl?.tagName === 'TEXTAREA' ||
      targetEl?.tagName === 'INPUT' ||
      activeEl?.tagName === 'TEXTAREA' ||
      activeEl?.tagName === 'INPUT';

    if (isInsideProtectedSubEditor) {
      return;
    }

    // 0. 優先攔截剪貼簿中的圖片檔案（截圖 / 複製圖片），徹底杜絕瀏覽器原生把超大 <img> 裸貼進 contentEditable 撐爆版面與失焦消失！
    const pastedImages = extractImageFilesFromDataTransfer(e.clipboardData);
    if (pastedImages.length > 0 && (!isNativeTextField || isInsideImageUrlInput)) {
      e.preventDefault();
      e.stopPropagation();
      void insertImageFilesAsBlocks(pastedImages);
      return;
    }

    if (isNativeTextField) {
      return;
    }

    const text = e.clipboardData?.getData('text/plain') || '';
    const html = e.clipboardData?.getData('text/html') || '';

    // 0.5 若無純文字但 HTML 剪貼簿內嵌合法 <img>（例如右鍵複製網頁圖片），轉為獨立圖片區塊並立即持久化
    if (!text.trim() && html) {
      const htmlImgSrcs = extractImageSrcsFromClipboardHtml(html).filter((src) => isSafeMediaUrl(src));
      if (htmlImgSrcs.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        insertImageUrlsAsBlocks(htmlImgSrcs);
        return;
      }
    }

    if (!text) return;

    // 0.8 貼上單一合法 HTTP/HTTPS 網頁連結時，預設轉為可點擊在新視窗開啟的網頁連結卡片（手動輸入網址不受影響保留純文字）
    const standaloneUrl = extractStandaloneHttpUrl(text);
    if (standaloneUrl) {
      const editableHost =
        (pasteOrigin?.closest?.('[contenteditable="true"]') as HTMLElement | null) ||
        (activeEl?.isContentEditable ? activeEl : null);
      const sel = window.getSelection();
      const hasNonEmptySelection = Boolean(
        editableHost &&
          sel &&
          sel.rangeCount > 0 &&
          !sel.isCollapsed &&
          sel.toString().trim().length > 0 &&
          editableHost.contains(sel.getRangeAt(0).commonAncestorContainer)
      );

      // 若使用者先反白選中文字再貼上連結，為該選取文字套用行內超連結而非覆蓋為卡片
      if (hasNonEmptySelection && editableHost) {
        const applied = applyInlineLinkSelection(standaloneUrl);
        if (applied) {
          e.preventDefault();
          e.stopPropagation();
          const ownerRow = editableHost.closest('.nraft-block-row') as HTMLElement | null;
          const attrIdx = ownerRow?.getAttribute('data-block-index');
          const parsedIdx = attrIdx !== null && attrIdx !== undefined ? parseInt(attrIdx, 10) : currentSelectedBlockIdx;
          const targetIdx = Number.isFinite(parsedIdx) && parsedIdx >= 0 && parsedIdx < blocksRef.current.length
            ? parsedIdx
            : currentSelectedBlockIdx;
          const curBlk = blocksRef.current[targetIdx];
          if (curBlk) {
            pushUndoState();
            const serialized = serializeDomToMarkdown(editableHost);
            const updated = [...blocksRef.current];
            updated[targetIdx] = { ...curBlk, content: serialized };
            blocksRef.current = updated;
            setBlocks(updated);
            triggerAutoSave(docTitleRef.current, updated);
            toastMessage.value = { text: '已為選取文字套用超連結' };
            return;
          }
        }
      }

      e.preventDefault();
      e.stopPropagation();
      pushUndoState();

      const ownerRow = pasteOrigin?.closest?.('.nraft-block-row') as HTMLElement | null;
      const attrIdx = ownerRow?.getAttribute('data-block-index');
      const parsedIdx = attrIdx !== null && attrIdx !== undefined ? parseInt(attrIdx, 10) : -1;
      const latestBlocks = blocksRef.current;
      const insertIdx =
        Number.isFinite(parsedIdx) && parsedIdx >= 0 && parsedIdx < latestBlocks.length
          ? parsedIdx
          : currentSelectedBlockIdx >= 0 && currentSelectedBlockIdx < latestBlocks.length
            ? currentSelectedBlockIdx
            : Math.max(0, latestBlocks.length - 1);

      const curBlock = latestBlocks[insertIdx];
      const updated = [...latestBlocks];

      // 先同步目前聚焦區塊未失焦的最新 DOM 文字，避免剛輸入的前綴文字遺失
      let effectiveCurContent = curBlock?.content || '';
      if (curBlock && editableHost && isRichInlineBlockType(curBlock.type)) {
        effectiveCurContent = serializeDomToMarkdown(editableHost);
        if (effectiveCurContent !== curBlock.content) {
          updated[insertIdx] = { ...curBlock, content: effectiveCurContent };
        }
      }

      const newLinkBlock = createLinkCardBlock(standaloneUrl, 'regular');
      const isCurEmptyParagraph =
        curBlock &&
        curBlock.type === 'paragraph' &&
        effectiveCurContent.replace(/[\r\n\u200b\u00a0]/g, '').trim() === '';

      let insertedIndex = insertIdx;
      if (isCurEmptyParagraph) {
        updated.splice(insertIdx, 1, newLinkBlock);
        insertedIndex = insertIdx;
      } else if (updated.length === 0) {
        updated.push(newLinkBlock);
        insertedIndex = 0;
      } else {
        updated.splice(insertIdx + 1, 0, newLinkBlock);
        insertedIndex = insertIdx + 1;
      }

      const synced = normalizeAndSyncBlocks(updated);
      blocksRef.current = synced;
      setBlocks(synced);
      setCurrentSelectedBlockIdx(insertedIndex);
      activeSelectionBlockIdxRef.current = insertedIndex;
      activeBlockIndex.value = insertedIndex;
      triggerAutoSave(docTitleRef.current, synced, undefined, undefined, {
        immediateCurrentDocSync: true,
        immediateSave: true,
      });

      // 非同步從後端安全抓取網頁標題、描述、縮圖與 Favicon 並回填卡片
      void fetchAndApplyLinkPreview(newLinkBlock.id, standaloneUrl, false);
      return;
    }

    // 1. 檢查是否為多行或具有區塊級 Markdown 特徵語法
    const hasBlockMarkdownFeatures =
      text.includes('\n') ||
      /^\s{0,3}#{1,6}\s+/m.test(text) ||
      /^\s*[-*+]\s+/m.test(text) ||
      /^\s*\d+\.\s+/m.test(text) ||
      /^\s*[-*+]\s+\[[ xX]\]/m.test(text) ||
      /^\|.*\|.*\|/m.test(text) ||
      /^```/m.test(text) ||
      /^\s*>/m.test(text) ||
      /^\s*(?:\*{3,}|-{3,}|_{3,})\s*$/m.test(text) ||
      /^\s*!\[[^\]]*\]\((?:https?:\/\/|\/|data:image\/)[^\s\)]+(?:\s+"[^"]*")?\)\s*$/m.test(text);

    if (!hasBlockMarkdownFeatures) {
      // 2. 檢查單行貼上是否包含行內 Markdown 語法 (**粗體**、*斜體*、~~刪除~~、==高亮==、`code`、[link](url))
      if (!hasInlineMarkdownSyntax(text)) {
        return;
      }

      const insertIdx = currentSelectedBlockIdx >= 0 ? currentSelectedBlockIdx : blocks.length - 1;
      const curBlock = blocks[insertIdx];
      if (!curBlock || !isRichInlineBlockType(curBlock.type)) {
        return;
      }

      e.preventDefault();
      pushUndoState();

      const updated = [...blocks];
      let nextContent = !curBlock.content ? text : `${curBlock.content}${text}`;

      if (activeEl && activeEl.isContentEditable) {
        const inlineHtml = renderInlineMarkdown(text);
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0);
          if (activeEl.contains(range.commonAncestorContainer)) {
            range.deleteContents();
            const tpl = window.document.createElement('template');
            tpl.innerHTML = inlineHtml;
            const frag = tpl.content;
            const lastInserted = frag.lastChild;
            range.insertNode(frag);
            if (lastInserted) {
              const afterRange = window.document.createRange();
              afterRange.setStartAfter(lastInserted);
              afterRange.collapse(true);
              sel.removeAllRanges();
              sel.addRange(afterRange);
            }
            nextContent = serializeDomToMarkdown(activeEl);
          }
        }
        const fullHtml = renderInlineMarkdown(nextContent);
        if (activeEl.innerHTML !== fullHtml) {
          activeEl.innerHTML = fullHtml;
        }
      }

      updated[insertIdx] = {
        ...curBlock,
        content: nextContent,
      };
      setBlocks(updated);
      triggerAutoSave(docTitle, updated);
      toastMessage.value = { text: '已轉換並貼上 Markdown 樣式' };
      return;
    }

    // 解析區塊級 Markdown 為結構化 Block 陣列（圖片區塊預設帶入 auto + fit）
    const parsedBlocks = parseMarkdownToBlocks(text).map((blk) =>
      blk.type === 'image'
        ? {
            ...blk,
            meta: {
              ...(blk.meta || {}),
              imageSize: blk.meta?.imageSize || 'auto',
              imageFit: blk.meta?.imageFit || 'fit',
            },
          }
        : blk
    );
    if (!parsedBlocks || parsedBlocks.length === 0) return;

    // 攔截原生貼上，防止富文本被當作單行字串插入
    e.preventDefault();
    pushUndoState();

    const insertIdx = currentSelectedBlockIdx >= 0 ? currentSelectedBlockIdx : blocks.length - 1;
    const curBlock = blocks[insertIdx];
    const updated = [...blocks];

    if (curBlock && curBlock.type === 'paragraph' && (!curBlock.content || curBlock.content.trim() === '')) {
      updated.splice(insertIdx, 1, ...parsedBlocks);
    } else {
      updated.splice(insertIdx + 1, 0, ...parsedBlocks);
    }

    const synced = syncOrderedListMeta(updated);
    setBlocks(synced);
    const newFocusIdx = Math.min(synced.length - 1, insertIdx + parsedBlocks.length - 1);
    setCurrentSelectedBlockIdx(newFocusIdx);
    activeBlockIndex.value = newFocusIdx;
    triggerAutoSave(docTitle, synced);
    toastMessage.value = { text: `已轉換並貼上 Markdown (${parsedBlocks.length} 個區塊)` };

    pendingFocusRef.current = {
      blockIndex: newFocusIdx,
      atEnd: true,
    };
  };

  // 區塊層級 Tab / Shift+Tab 縮排與凸排
  const handleIndent = (index: number, delta: number) => {
    if (index < 0 || index >= blocks.length) return;
    pushUndoState();
    const updated = [...blocks];
    const curIndent = updated[index].meta?.indent || 0;
    const newIndent = Math.max(0, Math.min(5, curIndent + delta));
    updated[index] = {
      ...updated[index],
      meta: {
        ...(updated[index].meta || {}),
        indent: newIndent,
      },
    };
    const normalized = normalizeAndSyncBlocks(updated);
    setBlocks(normalized);
    triggerAutoSave(docTitle, normalized);
  };

  // 上下方向鍵跨區塊聚焦（自動跳過已收合 toggle 的隱藏子區塊，並精確以 data-block-index 查詢 DOM）
  const handleFocusBlock = (targetIndex: number, atEnd?: boolean) => {
    const currentBlocks = blocksRef.current;
    if (targetIndex < 0 || targetIndex >= currentBlocks.length) return;

    const hiddenSet = computeHiddenBlockIndices(currentBlocks);
    let resolvedIndex = targetIndex;
    if (hiddenSet.has(resolvedIndex)) {
      const step = targetIndex >= currentSelectedBlockIdx ? 1 : -1;
      while (resolvedIndex >= 0 && resolvedIndex < currentBlocks.length && hiddenSet.has(resolvedIndex)) {
        resolvedIndex += step;
      }
      if (resolvedIndex < 0 || resolvedIndex >= currentBlocks.length) {
        return;
      }
    }

    pendingFocusRef.current = { blockIndex: resolvedIndex, atEnd: atEnd };
    setCurrentSelectedBlockIdx(resolvedIndex);
    activeBlockIndex.value = resolvedIndex;

    requestAnimationFrame(() => {
      const targetRow = findBlockRowElement(resolvedIndex);
      if (targetRow) {
        const editable = (targetRow.querySelector('[contenteditable="true"]') ||
          targetRow.querySelector('.nraft-block-item__content [contenteditable]')) as HTMLElement;
        if (editable) {
          if (atEnd) {
            setCaretPosition(editable, (editable.innerText || '').length);
          } else {
            setCaretPosition(editable, 0);
          }
        }
      }
    });
  };

  // 計算游標在所屬 contentEditable 區塊序列化 Markdown 中的偏移量（支援句中 Slash / Mention 替換）
  const computeCaretMarkdownOffset = (selection: Selection, targetEl?: HTMLElement | null): number | undefined => {
    if (!selection || selection.rangeCount === 0) return undefined;
    try {
      const range = selection.getRangeAt(0);
      const anchorNode = range.startContainer;
      const anchorEl =
        anchorNode.nodeType === Node.ELEMENT_NODE
          ? (anchorNode as HTMLElement)
          : anchorNode.parentElement;
      const editable =
        (anchorEl?.closest?.('[contenteditable="true"]') as HTMLElement | null) ||
        (targetEl?.closest?.('[contenteditable="true"]') as HTMLElement | null);
      if (!editable || !editable.contains(anchorNode)) return undefined;
      const ownerDoc = editable.ownerDocument || window.document;
      const beforeRange = ownerDoc.createRange();
      beforeRange.selectNodeContents(editable);
      beforeRange.setEnd(range.startContainer, range.startOffset);
      const host = ownerDoc.createElement('div');
      host.appendChild(beforeRange.cloneContents());
      return serializeDomToMarkdown(host).length;
    } catch {
      return undefined;
    }
  };

  // 鍵盤輸入監聽：同時支援 @ 與 [[ 關聯觸發，以及 /、／ Slash 選單
  // 效能優化：IME 組字期間早退；僅於真正命中觸發語法時才執行 DOM Range 複製與 Markdown 偏移計算
  const handleKeyUp = (e: KeyboardEvent, index: number) => {
    const isActivelyComposing = Boolean(
      e.isComposing || (e as any).nativeEvent?.isComposing || isEditorComposingRef.current
    );
    if (isActivelyComposing) {
      // 使用者在輸入「/」後立即進入中文/日韓 IME 組字，視同已開始輸入後續內容，立刻關閉快速選單避免殘留遮擋
      closeSlashMenuIfOpen();
      return;
    }

    if (e.key === 'Escape') {
      closeSlashMenuIfOpen();
      return;
    }

    // Android Gboard / Samsung 等軟鍵盤於非組字狀態下亦會在 input 後補發 keyup(Unidentified, 229)；
    // 不可無條件秒關剛由 handleUpdateBlock 開啟的選單，改依當前游標前實際文字決定
    if (e.keyCode === 229) {
      const sel229 = window.getSelection();
      if (!sel229 || !sel229.focusNode) return;
      const targetEl229 = (e.currentTarget || e.target) as HTMLElement | null;
      if (!sel229.isCollapsed || (targetEl229 && !targetEl229.contains(sel229.focusNode))) {
        closeSlashMenuIfOpen();
        return;
      }
      const textBefore229 = getTextBeforeCaretInEditable(targetEl229, sel229);
      const trigger229 = extractSlashTrigger(textBefore229);
      if (!trigger229) {
        closeSlashMenuIfOpen();
      } else if (
        !slashStateRef.current.visible ||
        slashStateRef.current.blockIndex !== index ||
        slashStateRef.current.query !== trigger229.query
      ) {
        openOrUpdateSlashMenu(index, trigger229.query, sel229, targetEl229);
      }
      return;
    }

    if (!hasInteracted) setHasInteracted(true);
    if (activeSelectionBlockIdxRef.current !== index) {
      activeSelectionBlockIdxRef.current = index;
      setCurrentSelectedBlockIdx(index);
    }
    if (activeBlockIndex.value !== index) {
      activeBlockIndex.value = index;
    }

    const selection = window.getSelection();
    if (!selection || !selection.focusNode) return;

    const targetEl = (e.currentTarget || e.target) as HTMLElement | null;
    if (!selection.isCollapsed || (targetEl && !targetEl.contains(selection.focusNode))) {
      closeSlashMenuIfOpen();
      return;
    }
    const textBeforeCursor = getTextBeforeCaretInEditable(targetEl, selection);

    // 1. 偵測 @+文字 或 [[+文字 或 #+文字 雙向關聯與標籤彈窗
    // 注意：單純打 @ 不彈窗，必須打 @+文字 (至少 1 個非空白字元) 才彈出符合文字的相關文件
    const atMatch = textBeforeCursor.match(/@([^\s@#]+)$/);
    const bracketMatch = textBeforeCursor.match(/\[\[([^\[\]]+)$/);
    const hashMatch = textBeforeCursor.match(/(?:^|\s)#([^\s#@]+)$/);

    if (hashMatch) {
      closeSlashMenuIfOpen();
      const query = hashMatch[1];
      const cursorOffset = computeCaretMarkdownOffset(selection, targetEl);
      setMentionState({
        visible: true,
        blockIndex: index,
        triggerPrefix: '#',
        query,
        coords: resolveSlashCaretCoords(selection, targetEl),
        cursorOffset,
      });
      return;
    } else if (atMatch || bracketMatch) {
      closeSlashMenuIfOpen();
      const isBracket = !!bracketMatch;
      const query = isBracket ? bracketMatch![1] : atMatch![1];
      const cursorOffset = computeCaretMarkdownOffset(selection, targetEl);
      setMentionState({
        visible: true,
        blockIndex: index,
        triggerPrefix: isBracket ? '[[' : '@',
        query,
        coords: resolveSlashCaretCoords(selection, targetEl),
        cursorOffset,
      });
      return;
    } else {
      if (mentionState.visible) {
        setMentionState((s) => ({ ...s, visible: false }));
      }
    }

    // 2. 偵測 / 與全形 ／ Slash 指令：支援獨立「/」「／」與已啟用區塊標記插件之「/+...」「／+...」指令；輸入一般字元時即刻關閉
    const slashTrigger = extractSlashTrigger(textBeforeCursor);
    if (slashTrigger) {
      openOrUpdateSlashMenu(index, slashTrigger.query, selection, targetEl);
    } else {
      closeSlashMenuIfOpen();
    }
  };

  // 平滑鑽入 (Drill-down) 進入子頁面卡片
  const handleDrillDown = async (subDocId: string, cardTitle: string) => {
    if (isDrillingDownRef.current) return;
    const originDocId = latestDocRef.current.id;
    if (subDocId && subDocId === originDocId) return;

    isDrillingDownRef.current = true;
    try {
      let targetDocId = subDocId;
      if (!targetDocId) {
        if (isReadOnly) return;
        // 若尚未建立子文檔，自動快速建立並立即補寫 subDocId 到對應卡片/頁面區塊，避免重複建立孤兒文檔
        const newSub = await onQuickCreateDoc(cardTitle || '', '', originDocId, true);
        if (latestDocRef.current.id !== originDocId) return;
        if (!newSub?.id || newSub.id === originDocId) return;
        targetDocId = newSub.id;

        const latestBlocks = blocksRef.current;
        const matchTitle = (cardTitle || '').trim();
        const patchedIdx = latestBlocks.findIndex(
          (b) =>
            (b.type === 'card' || b.type === 'page' || b.type === 'todo') &&
            !b.meta?.subDocId &&
            (!matchTitle || (b.meta?.cardTitle || b.content || '').trim() === matchTitle)
        );
        if (patchedIdx !== -1 && !isReadOnly) {
          const nextBlocks = [...latestBlocks];
          nextBlocks[patchedIdx] = {
            ...nextBlocks[patchedIdx],
            meta: { ...(nextBlocks[patchedIdx].meta || {}), subDocId: targetDocId },
          };
          blocksRef.current = nextBlocks;
          setBlocks(nextBlocks);
          if (saveTimerRef.current) {
            clearTimeout(saveTimerRef.current);
            saveTimerRef.current = null;
          }
          pendingSaveFlushRef.current = null;
          const activeDoc = latestDocRef.current;
          const liveTitle = docTitleRef.current;
          onSave?.({
            ...activeDoc,
            folderId: resolveLatestFolderId(activeDoc),
            title: liveTitle.trim() ? liveTitle : activeDoc.title,
            blocks: nextBlocks,
            updatedAt: Date.now(),
          });
        }
      }
      // 已存在的 subDocId 僅導航不回推母頁舊 cardTitle，避免倒蓋詳情頁最新標題

      flushPendingSave();

      if (workspaceMeta.value?.docMeta?.[targetDocId]) {
        const prevMeta = workspaceMeta.value.docMeta[targetDocId];
        if (prevMeta.parentDocId !== originDocId || !prevMeta.isSubDoc) {
          workspaceMeta.value = {
            ...workspaceMeta.value,
            docMeta: {
              ...workspaceMeta.value.docMeta,
              [targetDocId]: {
                ...prevMeta,
                parentDocId: originDocId,
                isSubDoc: true,
              },
            },
          };
        }
      }

      // 將當前文檔記錄到 breadcrumbs 麵包屑並嚴格去重與截斷回環，防止出現重複同階層
      const metaMap = workspaceMeta.value?.docMeta;
      const existingIdx = docBreadcrumbs.value.findIndex((c) => c.id === targetDocId);
      docBreadcrumbs.value =
        existingIdx >= 0
          ? dedupeBreadcrumbs(docBreadcrumbs.value.slice(0, existingIdx), targetDocId, metaMap)
          : dedupeBreadcrumbs(
              [...docBreadcrumbs.value, { id: originDocId, title: docTitleRef.current || '無標題' }],
              targetDocId,
              metaMap
            );

      markBreadcrumbNavTarget(targetDocId);
      onDocLinkClick(targetDocId);
      // 維持同 tick 連點防重入，於微任務結尾釋放鎖定
      await Promise.resolve();
    } finally {
      isDrillingDownRef.current = false;
    }
  };

  // 將預設待辦清單（todo）轉換為「具有詳情頁的任務」（建立真實持久化子文檔並寫回 subDocId）
  const handleConvertTodoToDetailPage = async (index: number) => {
    if (isReadOnly || previewSnapshot.value) return;
    const originDocId = latestDocRef.current.id;
    const currentBlocks = blocksRef.current;
    const targetBlock = currentBlocks[index];
    if (!targetBlock || targetBlock.type !== 'todo') return;
    const existingSubId = typeof targetBlock.meta?.subDocId === 'string' ? targetBlock.meta.subDocId.trim() : '';
    if (existingSubId) return;

    const blockId = targetBlock.id;
    if (convertingTodoBlockIdsRef.current.has(blockId)) return;
    convertingTodoBlockIdsRef.current.add(blockId);

    try {
      const initialTitle = stripInlineMarkdown(targetBlock.content || '').trim();
      const subDoc = await onQuickCreateDoc(initialTitle, '', originDocId, true);
      if (latestDocRef.current.id !== originDocId) return;
      if (!subDoc?.id || subDoc.id === originDocId) {
        toastMessage.value = { text: '建立任務詳情頁失敗，請稍後再試' };
        return;
      }

      const normalizedSubDoc: Document = {
        ...subDoc,
        parentDocId: subDoc.parentDocId || originDocId,
        isSubDoc: true,
        blocks: Array.isArray(subDoc.blocks) ? subDoc.blocks : [],
      };
      upsertSharedDoc(normalizedSubDoc);
      LocalDocStore.putDoc(normalizedSubDoc).catch(() => {});

      if (workspaceMeta.value?.docMeta?.[subDoc.id]) {
        const prevMeta = workspaceMeta.value.docMeta[subDoc.id];
        if (prevMeta.parentDocId !== originDocId || !prevMeta.isSubDoc) {
          workspaceMeta.value = {
            ...workspaceMeta.value,
            docMeta: {
              ...workspaceMeta.value.docMeta,
              [subDoc.id]: {
                ...prevMeta,
                parentDocId: originDocId,
                isSubDoc: true,
              },
            },
          };
        }
      }

      // 非同步建立期間可能發生區塊插入／刪除，改以 blockId 重新定位最新索引防競態覆寫
      const latestBlocks = blocksRef.current;
      const liveIdx = latestBlocks.findIndex((b) => b.id === blockId);
      if (liveIdx === -1) return;
      const liveBlock = latestBlocks[liveIdx];
      if (liveBlock.type !== 'todo' || (typeof liveBlock.meta?.subDocId === 'string' && liveBlock.meta.subDocId.trim())) {
        return;
      }

      const latestTitle = stripInlineMarkdown(liveBlock.content || '').trim();
      if (latestTitle && latestTitle !== initialTitle) {
        void syncSubDocTitle(subDoc.id, latestTitle);
      }

      setHasInteracted(true);
      pushUndoState();
      const updated = [...latestBlocks];
      updated[liveIdx] = {
        ...liveBlock,
        meta: {
          ...(liveBlock.meta || {}),
          subDocId: subDoc.id,
          cardTitle: latestTitle,
          cardExcerpt: '',
        },
      };
      blocksRef.current = updated;
      setBlocks(updated);
      triggerAutoSave(docTitleRef.current, updated, undefined, undefined, {
        immediateCurrentDocSync: true,
        immediateSave: true,
      });
      toastMessage.value = { text: '已轉換為含詳情頁的任務，點擊標題即可進入編輯' };
    } catch (err: any) {
      if (latestDocRef.current.id === originDocId) {
        toastMessage.value = { text: err?.message || '建立任務詳情頁失敗，請稍後再試' };
      }
    } finally {
      convertingTodoBlockIdsRef.current.delete(blockId);
    }
  };

  // 麵包屑導航跳轉
  const handleBreadcrumbClick = (targetDocId: string, crumbIndex: number) => {
    flushPendingSave();
    docBreadcrumbs.value = dedupeBreadcrumbs(
      docBreadcrumbs.value.slice(0, crumbIndex),
      targetDocId,
      workspaceMeta.value?.docMeta
    );
    markBreadcrumbNavTarget(targetDocId);
    onDocLinkClick(targetDocId);
  };

  // 返回上一層 (優先走外部統一的階層返回邏輯，確保頂部 < 與 Cmd + ← 行為一致)
  const handleBack = () => {
    flushPendingSave();
    if (onNavigateHierarchyBack) {
      onNavigateHierarchyBack();
      return;
    }
    const cleaned = dedupeBreadcrumbs(
      docBreadcrumbs.value,
      document.id,
      workspaceMeta.value?.docMeta
    );
    if (cleaned.length > 0) {
      const parent = cleaned[cleaned.length - 1];
      docBreadcrumbs.value = cleaned.slice(0, cleaned.length - 1);
      markBreadcrumbNavTarget(parent.id);
      onDocLinkClick(parent.id);
    } else {
      docBreadcrumbs.value = [];
      activeView.value = 'explorer';
      // 僅桌面端自動展開側邊欄，手機與平板端保持收起避免覆蓋檔案總管內容
      if (isDesktop.value) {
        sidebarCollapsed.value = false;
      }
    }
  };

  // 切換任務完成狀態 (對標圖 5: ○ 早上吃飯)
  const handleToggleTaskChecked = () => {
    const nextVal = !taskChecked;
    setTaskChecked(nextVal);
    triggerAutoSave(docTitle, blocks, { isTask: true, taskChecked: nextVal });
    toastMessage.value = {
      text: nextVal ? '任務已標記為完成' : '已重設任務為進行中',
    };
  };

  // 快捷排程設定 (今天 / 明天 / 本週末)
  const handleQuickSchedule = (val?: string) => {
    const targetSchedule = val || (taskSchedule ? '' : '今天');
    setTaskSchedule(targetSchedule);
    triggerAutoSave(docTitle, blocks, { isTask: true, taskSchedule: targetSchedule });
    toastMessage.value = { text: targetSchedule ? `已排程至 ${targetSchedule}` : '已取消排程' };
  };

  // 切換旗標
  const handleToggleFlag = () => {
    const nextFlag = !taskFlag;
    setTaskFlag(nextFlag);
    triggerAutoSave(docTitle, blocks, { isTask: true, taskFlag: nextFlag });
    toastMessage.value = { text: nextFlag ? '已加上優先級旗標' : '已移除旗標' };
  };

  // 切換收件匣分類
  const handleSelectCategory = (cat: string) => {
    setTaskCategory(cat);
    setShowCategoryMenu(false);
    triggerAutoSave(docTitle, blocks, { isTask: true, taskCategory: cat });
    toastMessage.value = { text: `已移動至 ${cat}` };
  };

  // 在指定區塊下方插入新段落
  const handleInsertBlockBelow = (targetIndex: number) => {
    setHasInteracted(true);
    pushUndoState();
    const newBlock: Block = {
      id: 'blk-' + Math.random().toString(36).substring(2, 9),
      type: 'paragraph',
      content: '',
    };
    const updated = [...blocks];
    const insertPos = targetIndex >= 0 && targetIndex < updated.length ? targetIndex + 1 : updated.length;
    updated.splice(insertPos, 0, newBlock);
    setBlocks(updated);
    setCurrentSelectedBlockIdx(insertPos);
    activeBlockIndex.value = insertPos;
    triggerAutoSave(docTitle, updated);
    setTimeout(() => {
      const el = window.document.getElementById(`block-${newBlock.id}`);
      if (el) {
        const editable = el.querySelector('[contenteditable="true"]') as HTMLElement;
        if (editable) editable.focus();
      }
    }, 50);
  };

  const handleInsertKanbanBlockBelow = (targetIndex: number, kanbanBlock: Block) => {
    setHasInteracted(true);
    pushUndoState();
    const updated = [...blocks];
    const insertPos = targetIndex >= 0 && targetIndex < updated.length ? targetIndex + 1 : updated.length;
    const nextExisting = updated[insertPos];
    const inserted: Block[] = [kanbanBlock];
    if (!nextExisting || nextExisting.type !== 'paragraph') {
      inserted.push({
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'paragraph',
        content: '',
      });
    }
    updated.splice(insertPos, 0, ...inserted);
    setBlocks(updated);
    setCurrentSelectedBlockIdx(insertPos);
    activeBlockIndex.value = insertPos;
    triggerAutoSave(docTitle, updated);
  };

    // 區塊選單 9 大功能操作與卡片樣式設定 (TRANSFER_REQUESTS #3)
    const handleConvertBlockType = (index: number, newType: 'card' | 'page') => {
      const targetBlock = blocks[index];
      if (!targetBlock) return;
      pushUndoState();
      const updated = [...blocks];
      const updatedMeta = { ...targetBlock.meta, group: newType };
      if (newType === 'card' && !updatedMeta.cardStyle) {
        updatedMeta.cardStyle = 'top-cover';
      }
      updated[index] = {
        ...targetBlock,
        type: newType,
        meta: updatedMeta,
      };
      setBlocks(updated);
      triggerAutoSave(docTitle, updated);
      toastMessage.value = { text: `已轉換為${newType === 'card' ? '卡片' : '頁面'}` };
    };

    const handleAddBlockComment = (index: number) => {
      const targetBlock = blocksRef.current[index];
      if (!targetBlock) {
        openNotificationCenter({
          tab: 'activity',
          focusDocId: document.id,
        });
        return;
      }
      setBlockContextMenu(null);
      setLinkBlockMenu(null);
      setOpenCommentBlockId(targetBlock.id);
    };

    const handleAddInlineComment = (payload: { id: string; text: string; comment: string }) => {
      pushUndoState();
      const targetIdx = Math.min(
        Math.max(0, activeSelectionBlockIdxRef.current),
        Math.max(0, blocksRef.current.length - 1)
      );
      let createdCommentInfo: {
        blockId: string;
        blockType: string;
        comment: { id: string; quote: string; content: string; author: string; createdAt: number };
      } | null = null;
      setBlocks((prev) => {
        const target = prev[targetIdx];
        if (!target) return prev;
        const rowEl = blocksContainerRef.current?.querySelector(
          `.nraft-block-row[data-block-index="${targetIdx}"]`
        ) as HTMLElement | null;
        const editable = rowEl?.querySelector('[contenteditable="true"]') as HTMLElement | null;
        const latestContent = editable ? serializeDomToMarkdown(editable) : target.content;
        const newComment = {
          id: payload.id,
          quote: payload.text,
          content: payload.comment,
          author: currentUser.value?.displayName || currentUser.value?.email || '使用者',
          createdAt: Date.now(),
        };
        createdCommentInfo = { blockId: target.id, blockType: target.type, comment: newComment };
        const nextComments = [
          ...(target.meta?.comments || []),
          newComment,
        ];
        const next = [...prev];
        next[targetIdx] = {
          ...target,
          content: latestContent,
          meta: {
            ...target.meta,
            comments: nextComments,
          },
        };
        triggerAutoSave(docTitleRef.current, next, undefined, undefined, {
          immediateCurrentDocSync: true,
          immediateSave: true,
        });
        return next;
      });
      if (createdCommentInfo) {
        const info = createdCommentInfo as {
          blockId: string;
          blockType: string;
          comment: { id: string; quote: string; content: string; author: string; createdAt: number };
        };
        pushLocalCommentNotification({
          docId: document.id,
          docTitle: docTitleRef.current || document.title || '無標題頁面',
          blockId: info.blockId,
          blockType: info.blockType,
          userEmail: currentUser.value?.email,
          comment: info.comment,
        });
      }
      setBubbleInitialPopover(null);
      toastMessage.value = { text: '已新增評論並同步至通知中心' };
    };

    const handleRemoveInlineComment = (blockIdx: number, commentId: string) => {
      pushUndoState();
      let removedBlockId = '';
      setBlocks((prev) => {
        const target = prev[blockIdx];
        if (!target) return prev;
        removedBlockId = target.id;
        const filteredComments = (target.meta?.comments || []).filter((c) => c.id !== commentId);
        const escapedId = commentId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const cleanedContent = (target.content || '').replace(
          new RegExp(`@\\{cmt:${escapedId}\\|([^}]+)\\}`, 'g'),
          '$1'
        );
        const next = [...prev];
        next[blockIdx] = {
          ...target,
          content: cleanedContent,
          meta: {
            ...target.meta,
            comments: filteredComments,
          },
        };
        triggerAutoSave(docTitleRef.current, next, undefined, undefined, {
          immediateCurrentDocSync: true,
          immediateSave: true,
        });
        return next;
      });
      if (removedBlockId) {
        syncLocalCommentRemoved(document.id, removedBlockId, commentId);
      }
      toastMessage.value = { text: '已移除該條評論' };
    };

    const handleAddBlockReaction = (index: number, reaction: string) => {
      handleToggleLinkReaction(index, reaction);
    };

    const handleSetBlockReminder = (index: number, reminder: string) => {
      const target = blocks[index];
      if (!target) return;
      pushUndoState();
      const updated = [...blocks];
      updated[index] = {
        ...target,
        meta: {
          ...target.meta,
          reminder,
        },
      };
      setBlocks(updated);
      triggerAutoSave(docTitle, updated);
      toastMessage.value = { text: reminder ? `已設定提醒：${reminder}` : '已清除提醒' };
    };

    const handleInsertBlockAbove = (index: number) => {
      pushUndoState();
      const range = findBlockRowRange(blocks, index);
      const insertAt = Math.max(0, range.start);
      const newBlock: Block = {
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'paragraph',
        content: '',
      };
      const updated = [...blocks];
      updated.splice(insertAt, 0, newBlock);
      setBlocks(updated);
      setCurrentSelectedBlockIdx(insertAt);
      triggerAutoSave(docTitle, updated);
      setTimeout(() => {
        const el = window.document.getElementById(`block-${newBlock.id}`);
        el?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus();
      }, 50);
    };

    const handleInsertBlockBelowFromMenu = (index: number) => {
      pushUndoState();
      const range = findBlockRowRange(blocks, index);
      const insertAt = Math.min(blocks.length, range.end + 1);
      const newBlock: Block = {
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'paragraph',
        content: '',
      };
      const updated = [...blocks];
      updated.splice(insertAt, 0, newBlock);
      setBlocks(updated);
      setCurrentSelectedBlockIdx(insertAt);
      triggerAutoSave(docTitle, updated);
      setTimeout(() => {
        const el = window.document.getElementById(`block-${newBlock.id}`);
        el?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus();
      }, 50);
    };

    const handleCopyBlockLink = (block: Block) => {
      const url = `${window.location.origin}${window.location.pathname}#doc=${document.id}&block=${encodeURIComponent(block.id)}`;
      void copyTextWithFallback(url).then((ok) => {
        if (ok) {
          toastMessage.value = { text: '已複製區塊連結至剪貼簿', url };
        } else {
          toastMessage.value = { text: '複製區塊連結失敗，請手動從網址列複製' };
        }
      });
    };

    const handleDeleteBlockByIndex = (index: number) => {
      handleDeleteBlock(index);
    };

    // ──────────────────────────────────────────
    // 網頁連結卡片（Link Card）完整功能處理器
    // ──────────────────────────────────────────
    const handleChangeLinkLayout = (index: number, layout: LinkCardLayout) => {
      const latest = blocksRef.current;
      const target = latest[index];
      if (!target || target.type !== 'link') return;
      pushUndoState();
      const updated = [...latest];
      updated[index] = {
        ...target,
        meta: {
          ...(target.meta || {}),
          linkLayout: layout,
        },
      };
      blocksRef.current = updated;
      setBlocks(updated);
      triggerAutoSave(docTitleRef.current, updated, undefined, undefined, {
        immediateCurrentDocSync: true,
        immediateSave: true,
      });
    };

    const handleOpenLinkRename = (block: Block, index: number) => {
      setLinkRenameTarget({
        blockId: block.id,
        index,
        initialTitle: (block.meta?.linkTitle || block.content || '').trim(),
        initialDescription: (block.meta?.linkDescription || '').trim(),
      });
    };

    const handleConfirmLinkRename = (newTitle: string, newDescription: string) => {
      if (!linkRenameTarget) return;
      const latest = blocksRef.current;
      const idx = latest.findIndex((b) => b.id === linkRenameTarget.blockId);
      const targetIdx = idx >= 0 ? idx : linkRenameTarget.index;
      const target = latest[targetIdx];
      if (!target || target.type !== 'link') {
        setLinkRenameTarget(null);
        return;
      }
      pushUndoState();
      const updated = [...latest];
      updated[targetIdx] = {
        ...target,
        meta: {
          ...(target.meta || {}),
          linkTitle: newTitle || target.meta?.url || target.content,
          linkDescription: newDescription,
          linkCustomRenamed: true,
        },
      };
      blocksRef.current = updated;
      setBlocks(updated);
      setLinkRenameTarget(null);
      triggerAutoSave(docTitleRef.current, updated, undefined, undefined, {
        immediateCurrentDocSync: true,
        immediateSave: true,
      });
      toastMessage.value = { text: '已重新命名連結' };
    };

    const handleReloadLinkInfo = (block: Block, index: number) => {
      const targetUrl = (block.meta?.url || block.content || '').trim();
      if (!targetUrl || !isSafeInlineUrl(targetUrl)) {
        toastMessage.value = { text: '無效的連結網址，無法重新載入' };
        return;
      }
      const latest = blocksRef.current;
      const target = latest[index];
      if (target && target.type === 'link') {
        const updated = [...latest];
        updated[index] = {
          ...target,
          meta: {
            ...(target.meta || {}),
            linkLoading: true,
          },
        };
        blocksRef.current = updated;
        setBlocks(updated);
      }
      void fetchAndApplyLinkPreview(block.id, targetUrl, true);
    };

    const handleConvertLinkToText = (block: Block, index: number) => {
      const latest = blocksRef.current;
      const target = latest[index];
      if (!target || target.type !== 'link') return;
      pushUndoState();
      const markdownText = convertLinkBlockToTextMarkdown(target);
      const {
        url: _u,
        linkLayout: _ll,
        linkTitle: _lt,
        linkDescription: _ld,
        linkImage: _li,
        linkFavicon: _lf,
        linkSiteName: _ls,
        linkLoading: _lload,
        linkCustomRenamed: _lcr,
        ...restMeta
      } = target.meta || {};
      const updated = [...latest];
      updated[index] = {
        ...target,
        type: 'paragraph',
        content: markdownText,
        meta: Object.keys(restMeta).length > 0 ? restMeta : undefined,
      };
      const synced = normalizeAndSyncBlocks(updated);
      blocksRef.current = synced;
      setBlocks(synced);
      triggerAutoSave(docTitleRef.current, synced, undefined, undefined, {
        immediateCurrentDocSync: true,
        immediateSave: true,
      });
      toastMessage.value = { text: '已轉換為文字連結' };
    };

    const handleSetLinkReminder = (
      index: number,
      preset: 'today' | 'tomorrow' | 'next_week' | 'clear' | 'custom',
      customDateTimeLocal?: string
    ) => {
      const latest = blocksRef.current;
      const target = latest[index];
      if (!target) return;
      const { reminder, reminderAt } = computeBlockReminder(preset, customDateTimeLocal);
      pushUndoState();
      const nextMeta = { ...(target.meta || {}) };
      if (!reminder || !reminderAt) {
        delete nextMeta.reminder;
        delete nextMeta.reminderAt;
      } else {
        nextMeta.reminder = reminder;
        nextMeta.reminderAt = reminderAt;
      }
      const updated = [...latest];
      updated[index] = {
        ...target,
        meta: nextMeta,
      };
      blocksRef.current = updated;
      setBlocks(updated);
      triggerAutoSave(docTitleRef.current, updated, undefined, undefined, {
        immediateCurrentDocSync: true,
        immediateSave: true,
      });
      toastMessage.value = { text: reminder ? `已設定提醒：${reminder}` : '已清除提醒' };
    };

    const handleClearBlockReminder = (index: number) => {
      handleSetLinkReminder(index, 'clear');
    };

    const syncSocialBlockMetaToDocCache = (nextBlocks: Block[]) => {
      const updatedDoc: Document = {
        ...document,
        title: docTitleRef.current || document.title,
        blocks: nextBlocks,
        updatedAt: Date.now(),
      };
      if (currentDoc.value?.id === document.id) {
        currentDoc.value = updatedDoc;
      }
      upsertSharedDoc(updatedDoc);
    };

    const handleToggleLinkReaction = (index: number, emoji: string) => {
      const latest = blocksRef.current;
      const target = latest[index];
      if (!target) return;

      // 唯讀／未登入訪客模式：走專屬細粒度公開表情端點（不觸碰文件正文，絕不觸發 PUT /docs）
      if (isReadOnly) {
        if (!canSocialInteract) return;
        const targetBlockId = target.id;
        const targetDocId = document.id;
        const prevReactions = Array.isArray(target.meta?.reactions) ? [...target.meta!.reactions!] : [];
        const alreadyReacted = hasLocalViewerReacted(targetDocId, targetBlockId, emoji);
        const action: 'add' | 'remove' = alreadyReacted ? 'remove' : 'add';

        const optimisticReactions = [...prevReactions];
        if (action === 'add') {
          optimisticReactions.push(emoji);
        } else {
          for (let i = optimisticReactions.length - 1; i >= 0; i--) {
            if (optimisticReactions[i] === emoji) {
              optimisticReactions.splice(i, 1);
              break;
            }
          }
        }
        const optimisticBlocks = latest.map((b) =>
          b.id === targetBlockId
            ? { ...b, meta: { ...(b.meta || {}), reactions: optimisticReactions } }
            : b
        );
        blocksRef.current = optimisticBlocks;
        setBlocks(optimisticBlocks);

        void ApiService.togglePublicBlockReaction(targetDocId, targetBlockId, { emoji, action })
          .then((res) => {
            if (activeDocIdRef.current !== targetDocId) return;
            const authoritativeReactions = Array.isArray(res?.reactions)
              ? res.reactions
              : optimisticReactions;
            setLocalViewerReacted(targetDocId, targetBlockId, emoji, Boolean(res?.added));
            const syncedBlocks = blocksRef.current.map((b) =>
              b.id === targetBlockId
                ? { ...b, meta: { ...(b.meta || {}), reactions: authoritativeReactions } }
                : b
            );
            blocksRef.current = syncedBlocks;
            setBlocks(syncedBlocks);
            syncSocialBlockMetaToDocCache(syncedBlocks);
            toastMessage.value = {
              text: res?.added ? `已新增表情回應 ${emoji}` : `已收回表情回應 ${emoji}`,
            };
          })
          .catch((err: any) => {
            if (activeDocIdRef.current !== targetDocId) return;
            const rolledBack = blocksRef.current.map((b) =>
              b.id === targetBlockId
                ? { ...b, meta: { ...(b.meta || {}), reactions: prevReactions } }
                : b
            );
            blocksRef.current = rolledBack;
            setBlocks(rolledBack);
            toastMessage.value = { text: err?.message || '更新表情回應失敗，請稍後再試' };
          });
        return;
      }

      pushUndoState();
      const currentReactions = Array.isArray(target.meta?.reactions) ? [...target.meta!.reactions!] : [];
      const existingIdx = currentReactions.indexOf(emoji);
      let removed = false;
      if (existingIdx >= 0) {
        currentReactions.splice(existingIdx, 1);
        removed = true;
      } else {
        currentReactions.push(emoji);
      }
      const updated = [...latest];
      updated[index] = {
        ...target,
        meta: {
          ...(target.meta || {}),
          reactions: currentReactions,
        },
      };
      blocksRef.current = updated;
      setBlocks(updated);
      triggerAutoSave(docTitleRef.current, updated, undefined, undefined, {
        immediateCurrentDocSync: true,
        immediateSave: true,
      });
      toastMessage.value = { text: removed ? `已移除表情回應 ${emoji}` : `已新增表情回應 ${emoji}` };
    };

    const handleAddLinkComment = (index: number, commentText: string) => {
      const cleaned = commentText.trim();
      if (!cleaned) return;
      const latest = blocksRef.current;
      const target = latest[index];
      if (!target) return;
      const plainContent = (target.content || '')
        .replace(/@\{cmt:[^|]+\|([^}]+)\}/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
      const quoteLabel = (
        target.meta?.linkTitle ||
        target.meta?.cardTitle ||
        plainContent ||
        target.meta?.url ||
        docTitleRef.current ||
        '內容區塊'
      )
        .trim()
        .slice(0, 80);

      // 唯讀／未登入訪客模式：走專屬公開／唯讀區塊評論端點，寫盤並同步通知給文件擁有者
      if (isReadOnly) {
        if (!canSocialInteract) return;
        const targetDocId = document.id;
        const targetBlockId = target.id;
        const targetBlockType = target.type;
        const guestName = isGuestViewer ? getOrCreateGuestDisplayName() : undefined;

        void ApiService.addPublicBlockComment(targetDocId, targetBlockId, {
          content: cleaned,
          quote: quoteLabel,
          guestName,
        })
          .then((res) => {
            if (activeDocIdRef.current !== targetDocId) return;
            const createdComment = res?.comment;
            const syncedBlocks = blocksRef.current.map((b) => {
              if (b.id !== targetBlockId) return b;
              const nextComments = Array.isArray(res?.comments)
                ? res.comments
                : [...(b.meta?.comments || []), ...(createdComment ? [createdComment] : [])];
              return {
                ...b,
                meta: {
                  ...(b.meta || {}),
                  comments: nextComments,
                },
              };
            });
            blocksRef.current = syncedBlocks;
            setBlocks(syncedBlocks);
            syncSocialBlockMetaToDocCache(syncedBlocks);
            if (!isGuestViewer && createdComment) {
              pushLocalCommentNotification({
                docId: targetDocId,
                docTitle: docTitleRef.current || document.title || '無標題頁面',
                blockId: targetBlockId,
                blockType: targetBlockType,
                userEmail: currentUser.value?.email,
                comment: createdComment,
              });
            }
            toastMessage.value = { text: '已發表評論' };
          })
          .catch((err: any) => {
            toastMessage.value = { text: err?.message || '發表評論失敗，請稍後再試' };
          });
        return;
      }

      pushUndoState();
      const newComment = {
        id: 'cmt-' + Math.random().toString(36).substring(2, 9),
        quote: quoteLabel,
        content: cleaned,
        author: currentUser.value?.displayName || currentUser.value?.email || '使用者',
        createdAt: Date.now(),
      };
      const nextComments = [
        ...(target.meta?.comments || []),
        newComment,
      ];
      const updated = [...latest];
      updated[index] = {
        ...target,
        meta: {
          ...(target.meta || {}),
          comments: nextComments,
        },
      };
      blocksRef.current = updated;
      setBlocks(updated);
      triggerAutoSave(docTitleRef.current, updated, undefined, undefined, {
        immediateCurrentDocSync: true,
        immediateSave: true,
      });
      pushLocalCommentNotification({
        docId: document.id,
        docTitle: docTitleRef.current || document.title || '無標題頁面',
        blockId: target.id,
        blockType: target.type,
        userEmail: currentUser.value?.email,
        comment: newComment,
      });
      toastMessage.value = { text: '已新增評論並同步至通知中心' };
    };

    const handleResolveBlockComments = (index: number) => {
      const latest = blocksRef.current;
      const target = latest[index];
      if (!target) return;
      const existing = target.meta?.comments || [];
      const activeIds = existing
        .filter((c) => !c.resolvedAt || c.resolvedAt <= 0)
        .map((c) => c.id);
      if (activeIds.length === 0) return;

      pushUndoState();
      const now = Date.now();
      const nextComments = existing.map((c) =>
        !c.resolvedAt || c.resolvedAt <= 0 ? { ...c, resolvedAt: now } : c
      );
      const updated = [...latest];
      updated[index] = {
        ...target,
        meta: {
          ...(target.meta || {}),
          comments: nextComments,
        },
      };
      blocksRef.current = updated;
      setBlocks(updated);
      triggerAutoSave(docTitleRef.current, updated, undefined, undefined, {
        immediateCurrentDocSync: true,
        immediateSave: true,
      });
      syncLocalBlockCommentsResolved(document.id, target.id, activeIds, now);
      toastMessage.value = { text: '已解決此討論串' };
    };

    const handleReopenBlockComment = (index: number, commentId: string) => {
      const latest = blocksRef.current;
      const target = latest[index];
      if (!target) return;
      const existing = target.meta?.comments || [];
      if (!existing.some((c) => c.id === commentId)) return;

      pushUndoState();
      const nextComments = existing.map((c) => {
        if (c.id !== commentId) return c;
        const { resolvedAt: _removed, ...rest } = c;
        return rest;
      });
      const updated = [...latest];
      updated[index] = {
        ...target,
        meta: {
          ...(target.meta || {}),
          comments: nextComments,
        },
      };
      blocksRef.current = updated;
      setBlocks(updated);
      triggerAutoSave(docTitleRef.current, updated, undefined, undefined, {
        immediateCurrentDocSync: true,
        immediateSave: true,
      });
      syncLocalCommentReopened(document.id, target.id, commentId);
      toastMessage.value = { text: '已重新開啟評論主題' };
    };

    const handleDeleteBlockCommentThread = (index: number) => {
      const latest = blocksRef.current;
      const target = latest[index];
      if (!target) return;
      const existing = target.meta?.comments || [];
      const activeIds = existing
        .filter((c) => !c.resolvedAt || c.resolvedAt <= 0)
        .map((c) => c.id);
      if (activeIds.length === 0) return;

      pushUndoState();
      const activeIdSet = new Set(activeIds);
      const remainingComments = existing.filter((c) => !activeIdSet.has(c.id));
      let cleanedContent = target.content || '';
      activeIds.forEach((cid) => {
        const escapedId = cid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        cleanedContent = cleanedContent.replace(
          new RegExp(`@\\{cmt:${escapedId}\\|([^}]+)\\}`, 'g'),
          '$1'
        );
      });
      const updated = [...latest];
      updated[index] = {
        ...target,
        content: cleanedContent,
        meta: {
          ...(target.meta || {}),
          comments: remainingComments,
        },
      };
      blocksRef.current = updated;
      setBlocks(updated);
      triggerAutoSave(docTitleRef.current, updated, undefined, undefined, {
        immediateCurrentDocSync: true,
        immediateSave: true,
      });
      syncLocalBlockCommentsRemoved(document.id, target.id, activeIds);
      toastMessage.value = { text: '已刪除討論串' };
    };

    const handleOpenLinkInNewTab = (block: Block) => {
      const targetUrl = (block.meta?.url || block.content || '').trim();
      if (!targetUrl || !isSafeInlineUrl(targetUrl)) {
        toastMessage.value = { text: '無效或不安全的連結網址' };
        return;
      }
      window.open(targetUrl, '_blank', 'noopener,noreferrer');
    };

    const handleCopyLinkUrl = (block: Block) => {
      const targetUrl = (block.meta?.url || block.content || '').trim();
      if (!targetUrl) return;
      void copyTextWithFallback(targetUrl).then((ok) => {
        if (ok) {
          toastMessage.value = { text: '已複製連結至剪貼簿', url: targetUrl };
        } else {
          toastMessage.value = { text: '複製連結失敗，請手動複製' };
        }
      });
    };

    const handleApplyCardStyle = (config: CardStyleConfig) => {
      if (!cardStyleModalTarget) return;
      const { index } = cardStyleModalTarget;
      const target = blocks[index];
      if (!target) return;
      pushUndoState();
      const updated = [...blocks];
      updated[index] = {
        ...target,
        type: 'card',
        meta: {
          ...target.meta,
          group: 'card',
          cardStyle: config.style,
          cardTheme: config.theme,
          backgroundType: config.backgroundType,
          backgroundValue: config.backgroundValue,
        },
      };
      setBlocks(updated);
      triggerAutoSave(docTitle, updated);
      setCardStyleModalTarget(null);
      toastMessage.value = { text: '已套用卡片樣式' };
    };

    const handleApplyNewCardModal = async (config: CardStyleConfig) => {
      setShowNewCardModal(false);
      if (isReadOnly) return;
      const originDocId = latestDocRef.current.id;
      const cardTitle = config.title?.trim() || '';
      const subDoc = await onQuickCreateDoc(cardTitle, '', originDocId, true);
      if (latestDocRef.current.id !== originDocId || !subDoc?.id) return;
      pushUndoState();
      const newBlock: Block = {
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'card',
        content: cardTitle,
        meta: {
          subDocId: subDoc.id,
          cardTitle: cardTitle,
          cardExcerpt: '',
          cardStyle: config.style,
          cardTheme: config.theme,
          backgroundType: config.backgroundType,
          backgroundValue: config.backgroundValue,
          group: 'card',
        },
      };
      const latestBlocks = blocksRef.current;
      const curSelectedIdx = activeSelectionBlockIdxRef.current;
      const insertPos =
        curSelectedIdx < latestBlocks.length
          ? Math.min(latestBlocks.length, findBlockRowRange(latestBlocks, curSelectedIdx).end + 1)
          : latestBlocks.length;
      const updated = [...latestBlocks];
      updated.splice(insertPos, 0, newBlock);
      const normalized = normalizeAndSyncBlocks(updated);
      blocksRef.current = normalized;
      setBlocks(normalized);
      triggerAutoSave(docTitleRef.current, normalized);
      toastMessage.value = { text: '已建立新卡片' };
    };

  // 插入面板直接點選插入區塊 (對標圖 5: 插入面板)
  const handleInsertItem = async (type: BlockType, extra?: any) => {
    if (isReadOnly) return;
    setHasInteracted(true);

    // 點擊卡片彈出 CardStyleModal (TRANSFER_REQUESTS #2B)
    if (type === 'card') {
      setShowNewCardModal(true);
      return;
    }

    const originDocId = latestDocRef.current.id;
    let newBlock: Block;
    if (type === 'page') {
      const pageTitle = extra?.cardTitle?.trim() || '';
      const subDoc = await onQuickCreateDoc(pageTitle, '', originDocId, true);
      if (latestDocRef.current.id !== originDocId || !subDoc?.id) return;
      newBlock = {
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'page',
        content: pageTitle,
        meta: {
          subDocId: subDoc.id,
          cardTitle: pageTitle,
          cardExcerpt: '',
          cardTheme: 'default',
          group: 'page',
        },
      };
    } else if (type === 'image') {
      newBlock = {
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'image',
        content: extra?.url && isSafeMediaUrl(extra.url) ? extra.url : '',
        meta: {
          imageSize: 'auto',
          imageFit: 'fit',
        },
      };
    } else if (type === 'attachment') {
      newBlock = {
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'attachment',
        content: '',
        meta: extra?.fileName
          ? {
              fileName: extra.fileName,
              fileSize: extra.fileSize,
              attachmentId: extra.attachmentId,
              fileData: extra.fileData,
            }
          : {},
      };
    } else if (type === 'table') {
      newBlock = {
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'table',
        content: '',
      };
    } else if (type === 'kanban') {
      newBlock = createKanbanBlock({
        title: extra?.title || '專案看板',
        columns: extra?.columns,
      });
    } else if (type === 'math') {
      newBlock = {
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'math',
        content: extra?.content || 'f(x) = \\int_{-\\infty}^\\infty \\hat f(\\xi)\\,e^{2 \\pi i \\xi x}\\,d\\xi',
      };
    } else if (type === 'mermaid') {
      newBlock = {
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'mermaid',
        content: extra?.content || 'graph TD\nA[開始] --> B(處理)\nB --> C{判斷}\nC -->|是| D[完成]\nC -->|否| B',
      };
    } else if (type === 'whiteboard') {
      newBlock = {
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'whiteboard',
        content: '自由塗鴉白板',
      };
    } else if (type === 'divider') {
      newBlock = {
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'divider',
        content: '',
        meta: extra?.dividerVariant ? { dividerVariant: extra.dividerVariant } : extra?.meta,
      };
    } else if (type === 'page_break') {
      newBlock = {
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'page_break',
        content: '',
      };
    } else {
      newBlock = {
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: type,
        content: extra?.content || '',
        meta: extra?.meta,
      };
    }

    pushUndoState();
    const latestBlocks = blocksRef.current;
    const curSelectedIdx = activeSelectionBlockIdxRef.current;
    const rawTargetIdx = curSelectedIdx < latestBlocks.length ? curSelectedIdx : latestBlocks.length - 1;
    const targetIdx = rawTargetIdx >= 0 ? findBlockRowRange(latestBlocks, rawTargetIdx).end : -1;

    const isSpecialBlock =
      type === 'table' ||
      type === 'kanban' ||
      type === 'divider' ||
      type === 'page_break' ||
      type === 'math' ||
      type === 'mermaid' ||
      type === 'whiteboard';
    const isAtEnd = targetIdx >= latestBlocks.length - 1;
    const nextBlock = latestBlocks[targetIdx + 1];

    const insertedBlocks = [newBlock];
    const shouldAppendFollowUpParagraph =
      type === 'page_break'
        ? isAtEnd
        : isSpecialBlock && (isAtEnd || (nextBlock && nextBlock.type !== 'paragraph'));
    if (shouldAppendFollowUpParagraph) {
      const followUpParagraph: Block = {
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'paragraph',
        content: '',
      };
      insertedBlocks.push(followUpParagraph);
    }

    const updated = [
      ...latestBlocks.slice(0, targetIdx + 1),
      ...insertedBlocks,
      ...latestBlocks.slice(targetIdx + 1),
    ];
    blocksRef.current = updated;
    setBlocks(updated);
    if (type === 'page_break') {
      setSelectedBlockIndices(new Set());
    }
    setCurrentSelectedBlockIdx(targetIdx + 1);
    activeBlockIndex.value = targetIdx + 1;
    if (type === 'image') {
      openImageFormatInspector();
    }
    triggerAutoSave(docTitleRef.current, updated, undefined, undefined, {
      immediateCurrentDocSync: true,
      immediateSave: type === 'image' || type === 'divider' || type === 'page_break',
    });
    const toastLabel =
      type === 'kanban'
        ? 'Kanban 看板'
        : type === 'divider'
          ? '分隔線'
          : type === 'page_break'
            ? '分頁符號'
            : type;
    toastMessage.value = { text: `已插入「${toastLabel}」區塊` };
  };

  // 格式面板操作套用
  const handleApplyFormat = (updates: {
    type?: BlockType | 'h1' | 'h2' | 'h3';
    level?: number;
    style?: {
      color?: string;
      bgColor?: string;
      bold?: boolean;
      italic?: boolean;
      strike?: boolean;
      align?: 'left' | 'center' | 'right' | 'justify';
      decoration?: 'focus' | 'block' | 'none';
      group?: 'page' | 'card' | null;
      contentLevel?: 'emphasis' | 'body' | 'caption';
      indent?: number;
      imageSize?: 'auto' | 'large';
      imageFit?: 'fill' | 'fit';
      linkLayout?: LinkCardLayout;
    };
  }) => {
    const latestBlocks = blocksRef.current;
    if (latestBlocks.length === 0) return;
    pushUndoState();
    const targetIdx = currentSelectedBlockIdx < latestBlocks.length ? currentSelectedBlockIdx : 0;
    const target = latestBlocks[targetIdx];

    const updated = [...latestBlocks];
    const newMeta: Record<string, any> = { ...(target.meta || {}) };

    let normalizedType = updates.type as BlockType | undefined;
    let normalizedLevel = updates.level;
    if (updates.type === 'h1' || updates.type === 'h2' || updates.type === 'h3') {
      normalizedType = 'heading';
      normalizedLevel = normalizedLevel ?? Number(updates.type[1]);
    }

    // 從標題或卡片/頁面套用內容層級時，自動轉回一般內文段落，確保格式面板狀態互斥
    if (
      updates.style?.contentLevel !== undefined &&
      !normalizedType &&
      (target.type === 'heading' ||
        (target.type as string) === 'h1' ||
        (target.type as string) === 'h2' ||
        (target.type as string) === 'h3' ||
        target.type === 'card' ||
        target.type === 'page')
    ) {
      normalizedType = 'paragraph';
    }

    const targetType: BlockType = normalizedType || target.type;

    if (updates.style?.color !== undefined) {
      newMeta.color = updates.style.color;
    }
    if (updates.style?.bgColor !== undefined) {
      newMeta.bgColor = updates.style.bgColor;
    }
    if (updates.style?.contentLevel !== undefined) {
      newMeta.contentLevel = updates.style.contentLevel;
    }
    if (updates.style?.decoration !== undefined) {
      newMeta.decoration = updates.style.decoration;
    }
    if (updates.style?.group === null) {
      delete newMeta.group;
    } else if (updates.style?.group !== undefined) {
      newMeta.group = updates.style.group;
    }
    if (updates.style?.align !== undefined) {
      newMeta.align = updates.style.align;
    }
    if (updates.style?.indent !== undefined) {
      newMeta.indent = updates.style.indent;
    }
    if (updates.style?.imageSize !== undefined) {
      newMeta.imageSize = updates.style.imageSize;
    }
    if (updates.style?.imageFit !== undefined) {
      newMeta.imageFit = updates.style.imageFit;
    }
    if (updates.style?.linkLayout !== undefined) {
      newMeta.linkLayout = updates.style.linkLayout;
    }

    if (targetType === 'heading') {
      delete newMeta.group;
      delete newMeta.contentLevel;
      delete newMeta.subDocId;
      delete newMeta.cardTitle;
      delete newMeta.cardExcerpt;
      if (normalizedLevel !== undefined) {
        newMeta.level = normalizedLevel;
      } else if (!newMeta.level) {
        newMeta.level = 1;
      }
    } else if (targetType === 'card' || targetType === 'page') {
      delete newMeta.level;
      delete newMeta.contentLevel;
      newMeta.group = targetType;
      if (!newMeta.cardTitle) {
        newMeta.cardTitle = target.content || '';
        newMeta.cardTheme = newMeta.cardTheme || 'default';
        newMeta.cardIcon = '';
        newMeta.cardExcerpt = newMeta.cardExcerpt || '';
      }
    } else {
      // 一般文本 / 清單 / 待辦 / 引用 / 代碼等類型：清除殘留的卡片群組與標題層級；
      // 僅當目標類型不屬於子頁載體（card / page / todo）時才清除 subDocId / cardTitle / cardExcerpt
      delete newMeta.group;
      delete newMeta.level;
      if (targetType !== 'todo') {
        delete newMeta.subDocId;
        delete newMeta.cardTitle;
        delete newMeta.cardExcerpt;
      }
      if (targetType === 'list' && normalizedType === 'list') {
        const isOrdered = normalizedLevel === 1;
        newMeta.ordered = isOrdered;
        if (isOrdered) {
          newMeta.orderIndex = newMeta.orderIndex || 1;
        } else {
          delete newMeta.orderIndex;
        }
      }
    }

    updated[targetIdx] = {
      ...target,
      type: targetType,
      meta: newMeta,
    };

    const normalized = normalizeAndSyncBlocks(updated);
    cleanupOrphanSubDocs(latestBlocks, normalized);
    blocksRef.current = normalized;
    setBlocks(normalized);
    activeBlockIndex.value = targetIdx;
    const isImageFormatMutation =
      updates.style?.imageSize !== undefined ||
      updates.style?.imageFit !== undefined ||
      updates.style?.linkLayout !== undefined;
    triggerAutoSave(docTitleRef.current, normalized, undefined, undefined, {
      immediateCurrentDocSync: true,
      immediateSave: isImageFormatMutation,
    });
  };

  // 右側「格式 -> 顏色」：僅變更反白選中的局部文字顏色（同一內容區塊支援多色文字共存，絕不整塊染色或拆塊）
  const handleApplyInlineTextColor = (colorVal: string) => {
    if (isReadOnly || previewSnapshot.value) return;

    const getBlockRow = (n: Node | null) =>
      (n?.nodeType === Node.ELEMENT_NODE ? (n as HTMLElement) : n?.parentElement)?.closest?.(
        '.nraft-block-row'
      ) as HTMLElement | null;

    const isValidEditorRange = (r: Range | null): r is Range => {
      if (!r || r.collapsed || !(r.toString() || '').trim()) return false;
      const startRow = getBlockRow(r.startContainer);
      const endRow = getBlockRow(r.endContainer);
      return Boolean(
        startRow &&
          startRow === endRow &&
          r.startContainer.isConnected &&
          r.endContainer.isConnected &&
          blocksContainerRef.current?.contains(startRow)
      );
    };

    const sel = window.getSelection();
    const liveRange = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    const targetRange = isValidEditorRange(liveRange)
      ? liveRange
      : isValidEditorRange(lastInlineSelectionRangeRef.current)
        ? lastInlineSelectionRangeRef.current
        : null;

    if (targetRange) {
      const ownerRow = getBlockRow(targetRange.startContainer);
      const rawIdx = ownerRow?.getAttribute('data-block-index');
      const parsedIdx = rawIdx !== null && rawIdx !== undefined ? parseInt(rawIdx, 10) : currentSelectedBlockIdx;
      const ownerBlock = blocksRef.current[Number.isFinite(parsedIdx) ? parsedIdx : currentSelectedBlockIdx];

      pushUndoState();
      const applied = applyTextColorToSelection(colorVal, targetRange, {
        keepDefaultExplicit: Boolean(ownerBlock?.meta?.color),
      });
      if (applied) {
        const updatedSel = window.getSelection();
        if (updatedSel && updatedSel.rangeCount > 0 && !updatedSel.isCollapsed) {
          lastInlineSelectionRangeRef.current = updatedSel.getRangeAt(0).cloneRange();
        }
        setActiveInlineTextColor(getActiveInlineFormats(lastInlineSelectionRangeRef.current).textColor);
        return;
      }
    }

    // 無選取文字時：若該區塊曾有舊版整塊染色且點選預設深黑，協助復原舊版整塊染色；否則絕不染整塊
    const fallbackIdx = currentSelectedBlockIdx < blocksRef.current.length ? currentSelectedBlockIdx : 0;
    const fallbackBlock = blocksRef.current[fallbackIdx];
    if (fallbackBlock?.meta?.color && colorVal.toLowerCase() === '#18181b') {
      pushUndoState();
      const updated = [...blocksRef.current];
      const nextMeta = { ...(fallbackBlock.meta || {}) };
      delete nextMeta.color;
      updated[fallbackIdx] = { ...fallbackBlock, meta: nextMeta };
      const normalized = normalizeAndSyncBlocks(updated);
      setBlocks(normalized);
      triggerAutoSave(docTitleRef.current, normalized);
      setActiveInlineTextColor(null);
      return;
    }

    toastMessage.value = { text: '請先反白選取要變更顏色的文字' };
  };

  // 右側「格式」面板切換行內樣式（B / I / S）：優先作用於目前或最近記錄的選區，並 0ms 雙向同步選中態
  const handleApplyInlineFormat = (fmt: ToggleableInlineFormat) => {
    if (previewSnapshot.value || isReadOnly) return;
    const sel = window.getSelection();
    const liveRange = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    const isRangeInEditor = (r: Range | null): r is Range =>
      Boolean(r && blocksContainerRef.current?.contains(r.commonAncestorContainer));

    const targetRange =
      isRangeInEditor(liveRange) && !liveRange.collapsed
        ? liveRange
        : isRangeInEditor(lastInlineSelectionRangeRef.current) && !lastInlineSelectionRangeRef.current.collapsed
          ? lastInlineSelectionRangeRef.current
          : isRangeInEditor(liveRange)
            ? liveRange
            : null;

    toggleInlineFormatSelection(fmt, targetRange);
    const updatedSel = window.getSelection();
    const updatedRange =
      updatedSel && updatedSel.rangeCount > 0 ? updatedSel.getRangeAt(0) : null;
    if (updatedRange && !updatedRange.collapsed && blocksContainerRef.current?.contains(updatedRange.commonAncestorContainer)) {
      lastInlineSelectionRangeRef.current = updatedRange.cloneRange();
    }
    syncInlineFormatState(updatedRange);
    setBubbleRefreshTick((t) => t + 1);
  };

  // 計算當前工作區已啟用且支援通用區塊標記協議（N-5）的插件清單
  const installedPluginsSnapshot = installedPlugins.value;
  const customPluginsSnapshot = customPlugins.value;
  const activeMarkPlugins = useMemo(
    () =>
      getActiveBlockMarkPlugins().map((p) => ({
        id: p.id,
        name: p.name,
        label: p.blockMarkLabel || p.name,
      })),
    [installedPluginsSnapshot, customPluginsSnapshot]
  );

  // 同步計算區塊內容指紋供 Block.meta.pluginMarks[pluginId].contentHash 寫入
  const computeBlockMarkContentHash = (blk: Block): string => {
    const raw = `${blk.type}|${blk.content || ''}|${blk.meta?.url || ''}|${blk.meta?.fileName || ''}`;
    let h1 = 0x811c9dc5;
    let h2 = 0x811c9dc5 ^ 0x9e3779b9;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw.charCodeAt(i);
      h1 ^= ch;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= ch + (i & 0xff);
      h2 = Math.imul(h2, 0x01000193);
    }
    return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
  };

  // 切換指定區塊的插件標記（新增寫入 markedAt + contentHash；取消時徹底清除空鍵零殘留）
  const handleToggleBlockPluginMark = (
    blockId: string,
    pluginId: string,
    overrideContent?: string
  ) => {
    if (isReadOnly || !blockId || !pluginId) return;
    const latestBlocks = blocksRef.current;
    const idx = latestBlocks.findIndex((b) => b.id === blockId);
    if (idx === -1) return;

    pushUndoState();
    const target = latestBlocks[idx];
    const nextContent = overrideContent !== undefined ? overrideContent : target.content;
    const nextMeta: Record<string, any> = { ...(target.meta || {}) };
    const nextMarks: Record<string, { markedAt: number; contentHash?: string }> = {
      ...(nextMeta.pluginMarks || {}),
    };
    const wasMarked = Boolean(nextMarks[pluginId]);
    if (wasMarked) {
      delete nextMarks[pluginId];
      if (Object.keys(nextMarks).length === 0) {
        delete nextMeta.pluginMarks;
      } else {
        nextMeta.pluginMarks = nextMarks;
      }
    } else {
      const candidateBlock: Block = { ...target, content: nextContent };
      nextMarks[pluginId] = {
        markedAt: Date.now(),
        contentHash: computeBlockMarkContentHash(candidateBlock),
      };
      nextMeta.pluginMarks = nextMarks;
    }

    const updated = [...latestBlocks];
    updated[idx] = {
      ...target,
      content: nextContent,
      meta: Object.keys(nextMeta).length > 0 ? nextMeta : undefined,
    };
    blocksRef.current = updated;
    setBlocks(updated);
    // 標記切換後立即同步並落盤，避免使用者立刻切往插件工作台時後端掃描到舊版或空內容
    triggerAutoSave(docTitleRef.current, updated, undefined, undefined, {
      immediateCurrentDocSync: true,
      immediateSave: true,
    });

    const matchedPlugin = activeMarkPlugins.find((p) => p.id === pluginId);
    const pluginLabel = matchedPlugin?.label || matchedPlugin?.name || pluginId;
    toastMessage.value = {
      text: wasMarked
        ? `已取消「${pluginLabel}」標記`
        : `已標記此區塊至「${pluginLabel}」`,
    };
  };

  // 選擇 Slash 項目時的轉換動作
  const handleSelectSlashItem = async (item: SlashMenuItem) => {
    const { blockIndex, query, cursorOffset } = slashStateRef.current;
    const latestBlocks = blocksRef.current;
    if (blockIndex === -1 || blockIndex >= latestBlocks.length) return;

    const currentBlock = latestBlocks[blockIndex];
    const sel = window.getSelection();
    const resolvedCursorOffset =
      cursorOffset !== undefined
        ? cursorOffset
        : sel
          ? computeCaretMarkdownOffset(sel)
          : undefined;

    // 精準清除觸發的 / 或 /+... 關鍵字，完整保留游標前後正文（杜絕誤刪句首／句中中文原文）
    const cleanedContent = stripSlashTriggerFromContent(
      currentBlock.content,
      resolvedCursorOffset,
      query
    )
      .replace(/[ \t]{2,}/g, ' ')
      .trim();

    if (item.pluginAction === 'mark_block' && item.pluginId) {
      handleToggleBlockPluginMark(currentBlock.id, item.pluginId, cleanedContent);
      setSlashState({ visible: false, blockIndex: -1, query: '', coords: { x: 0, y: 0 } });
      return;
    }

    if (item.pluginAction === 'slides') {
      pushUndoState();
      const updated = [...latestBlocks];
      updated[blockIndex] = { ...currentBlock, content: cleanedContent };
      blocksRef.current = updated;
      setBlocks(updated);
      triggerAutoSave(docTitleRef.current, updated);
      activeSlidesDoc.value = {
        ...document,
        title: docTitleRef.current,
        blocks: updated,
      };
      setSlashState({ visible: false, blockIndex: -1, query: '', coords: { x: 0, y: 0 } });
      return;
    }

    if (item.pluginAction === 'ai_skill') {
      pushUndoState();
      const updated = [...latestBlocks];
      updated[blockIndex] = { ...currentBlock, content: cleanedContent };
      blocksRef.current = updated;
      setBlocks(updated);
      triggerAutoSave(docTitleRef.current, updated);
      pendingAISkillPrompt.value = {
        id: item.id,
        label: item.aiSkillLabel || item.title,
        prompt: item.aiSkillPrompt || '',
      };
      openAIDrawer();
      setSlashState({ visible: false, blockIndex: -1, query: '', coords: { x: 0, y: 0 } });
      return;
    }

    if (Array.isArray(item.insertBlocks) && item.insertBlocks.length > 0) {
      pushUndoState();
      const clonedBlocks: Block[] = item.insertBlocks.map((b, idx) => ({
        ...JSON.parse(JSON.stringify(b)),
        id: `blk-plg-${Date.now().toString(36)}-${idx}-${Math.random().toString(36).substring(2, 6)}`,
      }));
      const updated = [...latestBlocks];
      if (!cleanedContent) {
        updated.splice(blockIndex, 1, ...clonedBlocks);
      } else {
        updated[blockIndex] = { ...currentBlock, content: cleanedContent };
        updated.splice(blockIndex + 1, 0, ...clonedBlocks);
      }
      const normalized = normalizeAndSyncBlocks(updated);
      blocksRef.current = normalized;
      setBlocks(normalized);
      triggerAutoSave(docTitleRef.current, normalized);
      toastMessage.value = { text: `已插入插件範本「${item.pluginName || item.title}」` };
      setSlashState({ visible: false, blockIndex: -1, query: '', coords: { x: 0, y: 0 } });
      return;
    }

    if (item.action === 'ai') {
      openAIDrawer();
      setSlashState({ visible: false, blockIndex: -1, query: '', coords: { x: 0, y: 0 } });
      return;
    }

    if (item.action === 'history') {
      openHistoryDrawer();
      setSlashState({ visible: false, blockIndex: -1, query: '', coords: { x: 0, y: 0 } });
      return;
    }

    if (item.action === 'export') {
      showExportModal.value = true;
      setSlashState({ visible: false, blockIndex: -1, query: '', coords: { x: 0, y: 0 } });
      return;
    }

    // 若選擇建立 Card 或 Page (Cards as Subpages 核心體驗)
    if (item.type === 'card' || item.type === 'page' || item.group === 'card') {
      const originDocId = latestDocRef.current.id;
      const targetBlockId = currentBlock.id;
      const cardTitle = cleanedContent?.trim() || '';
      try {
        const subDoc = await onQuickCreateDoc(cardTitle, '', originDocId, true);
        if (latestDocRef.current.id !== originDocId || !subDoc?.id) return;
        const latestBlocks = blocksRef.current;
        const liveIdx = latestBlocks.findIndex((b) => b.id === targetBlockId);
        const resolvedIdx = liveIdx !== -1 ? liveIdx : blockIndex;
        if (resolvedIdx < 0 || resolvedIdx >= latestBlocks.length) return;
        pushUndoState();
        const updated = [...latestBlocks];
        updated[resolvedIdx] = {
          id: latestBlocks[resolvedIdx].id,
          type: item.type,
          content: cardTitle,
          meta: {
            subDocId: subDoc.id,
            cardTitle: cardTitle,
            cardExcerpt: '',
            cardTheme: 'default',
            cardIcon: '',
          },
        };
        blocksRef.current = updated;
        setBlocks(updated);
        triggerAutoSave(docTitleRef.current, updated);
        toastMessage.value = { text: `已建立子頁面「${cardTitle || '無標題'}」！點擊可鑽入編輯` };
      } catch (err) {
        console.error('建立子頁面失敗:', err);
      }
      if (latestDocRef.current.id === originDocId) {
        setSlashState({ visible: false, blockIndex: -1, query: '', coords: { x: 0, y: 0 } });
      }
      return;
    }

    pushUndoState();
    const updated = [...latestBlocks];
    const newMeta: Record<string, any> = { ...(currentBlock.meta || {}) };
    if (item.level) newMeta.level = item.level;
    if (item.group) newMeta.group = item.group;
    let nextContent = cleanedContent;
    if (item.type === 'kanban') {
      nextContent = cleanedContent.trim() || '專案看板';
      newMeta.kanbanTitle = nextContent;
      if (!Array.isArray(newMeta.kanbanColumns) || newMeta.kanbanColumns.length === 0) {
        newMeta.kanbanColumns = createDefaultKanbanColumns();
      }
    }

    updated[blockIndex] = {
      ...currentBlock,
      type: item.type,
      content: nextContent,
      meta: newMeta,
    };

    const isSpecialBlock = item.type === 'table' || item.type === 'kanban' || item.type === 'divider' || item.type === 'math' || item.type === 'mermaid' || item.type === 'whiteboard';
    const isAtEnd = blockIndex >= latestBlocks.length - 1;
    const nextBlock = latestBlocks[blockIndex + 1];

    if (isSpecialBlock && (isAtEnd || (nextBlock && nextBlock.type !== 'paragraph'))) {
      const followUpParagraph: Block = {
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'paragraph',
        content: '',
      };
      updated.splice(blockIndex + 1, 0, followUpParagraph);
    }

    const synced = syncOrderedListMeta(updated);
    blocksRef.current = synced;
    setBlocks(synced);
    triggerAutoSave(docTitleRef.current, synced);
    setSlashState({ visible: false, blockIndex: -1, query: '', coords: { x: 0, y: 0 } });
  };

  // 還原歷史快照
  const handleRestoreSnapshot = (snap: DocSnapshot) => {
    pushUndoState();
    const restoredBlocks: Block[] = JSON.parse(JSON.stringify(snap.blocks));
    docTitleRef.current = snap.title;
    blocksRef.current = restoredBlocks;
    setDocTitle(snap.title);
    setBlocks(restoredBlocks);
    triggerAutoSave(snap.title, restoredBlocks, undefined, undefined, { immediateCurrentDocSync: true });
    previewSnapshot.value = null;
    toastMessage.value = { text: '已成功還原至所選歷史版本！' };
  };

  // 跳轉到指定區塊（同步選中目標區塊、精準置中捲動與高亮脈衝回饋）
  const handleJumpToBlock = (blockId: string) => {
    const el = window.document.getElementById(`block-${blockId}`);
    if (!el) return;

    const foundIdx = blocksRef.current.findIndex((b) => b.id === blockId);
    if (foundIdx >= 0) {
      activeSelectionBlockIdxRef.current = foundIdx;
      setCurrentSelectedBlockIdx(foundIdx);
      activeBlockIndex.value = foundIdx;
    }

    const scrollContainer = el.closest('.nraft-editor-scroll') as HTMLElement | null;
    if (scrollContainer && scrollContainer.scrollHeight > scrollContainer.clientHeight) {
      const containerRect = scrollContainer.getBoundingClientRect();
      const targetRect = el.getBoundingClientRect();
      const targetTop =
        scrollContainer.scrollTop +
        (targetRect.top - containerRect.top) -
        Math.max(0, (scrollContainer.clientHeight - targetRect.height) / 2);
      if (typeof scrollContainer.scrollTo === 'function') {
        scrollContainer.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
      } else {
        scrollContainer.scrollTop = Math.max(0, targetTop);
      }
    } else if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    if (jumpHighlightTimerRef.current) {
      clearTimeout(jumpHighlightTimerRef.current);
      jumpHighlightTimerRef.current = null;
    }
    // 透過響應式 state 套用高亮 class，避免 setCurrentSelectedBlockIdx 觸發 re-render 將手動 classList 洗掉
    setJumpHighlightBlockId(blockId);
    el.classList.remove('nraft-block-row--jump-highlight');
    void el.offsetWidth;
    el.classList.add('nraft-block-row--jump-highlight');
    jumpHighlightTimerRef.current = setTimeout(() => {
      setJumpHighlightBlockId((curr) => (curr === blockId ? null : curr));
      el.classList.remove('nraft-block-row--jump-highlight');
      jumpHighlightTimerRef.current = null;
    }, 1800);
    el.focus?.({ preventScroll: true });
  };

  const activeDocFind = docFindState.value;
  const lastFindJumpSeqRef = useRef<number>(0);

  // 文件內「尋找與取代」同步主畫布文字螢光標記（優先原生 CSS Custom Highlight API，零 DOM 污染）
  useEffect(() => {
    const containerEl = blocksContainerRef.current;
    const isMatchForCurrentDoc = Boolean(
      activeDocFind &&
        activeDocFind.docId === document.id &&
        activeDocFind.query.trim().length > 0
    );

    if (!containerEl || !isMatchForCurrentDoc || !activeDocFind) {
      clearDocumentFindHighlights(containerEl);
      lastFindJumpSeqRef.current = 0;
      return;
    }

    let rafId: number | null = null;
    const shouldScrollToActive =
      activeDocFind.jumpSeq > 0 && activeDocFind.jumpSeq !== lastFindJumpSeqRef.current;
    if (shouldScrollToActive) {
      lastFindJumpSeqRef.current = activeDocFind.jumpSeq;
    }

    const syncHighlights = (allowScroll: boolean) => {
      const targetContainer = blocksContainerRef.current;
      if (!targetContainer) return;
      const result = applyDocumentFindHighlights(targetContainer, activeDocFind);
      if (allowScroll && result.primaryActiveRange) {
        const scrollEl = targetContainer.closest('.nraft-editor-scroll') as HTMLElement | null;
        scrollActiveFindRangeIntoView(scrollEl, result.primaryActiveRange);
      }
    };

    // 先同步套用一次，再於下一動畫幀待子區塊內容與排版就緒後更新（兼顧即時性與精準位置）
    syncHighlights(false);
    rafId = window.requestAnimationFrame(() => {
      rafId = null;
      syncHighlights(shouldScrollToActive);
    });

    const scheduleResync = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        syncHighlights(false);
      });
    };

    const isInsideFallbackOverlay = (node: Node | null): boolean => {
      if (!node) return false;
      const el =
        node.nodeType === 1
          ? (node as HTMLElement)
          : (node.parentElement as HTMLElement | null);
      return Boolean(el?.closest(`.${FIND_FALLBACK_OVERLAY_CLASS}`));
    };

    let observer: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver((records) => {
        const hasRealContentChange = records.some((rec) => !isInsideFallbackOverlay(rec.target));
        if (hasRealContentChange) {
          scheduleResync();
        }
      });
      observer.observe(containerEl, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    }

    const handleResize = !supportsCustomHighlightApi() ? () => scheduleResync() : null;
    if (handleResize) {
      window.addEventListener('resize', handleResize, { passive: true });
    }

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      observer?.disconnect();
      if (handleResize) {
        window.removeEventListener('resize', handleResize);
      }
    };
  }, [
    document.id,
    blocks,
    previewSnapshot.value,
    activeDocFind?.docId,
    activeDocFind?.query,
    activeDocFind?.patternType,
    activeDocFind?.caseSensitive,
    activeDocFind?.ignoreDiacritics,
    activeDocFind?.activeBlockId,
    activeDocFind?.activeMatchIndexInBlock,
    activeDocFind?.jumpSeq,
  ]);

  // 離開編輯器或元件卸載時清除全域 Highlight Registry，避免跨頁殘留螢光標記
  useEffect(() => {
    return () => {
      clearDocumentFindHighlights(blocksContainerRef.current);
    };
  }, []);

  // 監聽跨視圖（區塊連結 #doc=xxx&block=yyy / 任務中心 / 月曆 / 通知中心）指定的區塊跳轉與高亮請求
  useEffect(() => {
    const pending = pendingJumpBlockId.value;
    if (!pending || pending.docId !== document.id || !pending.blockId) return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const tryJump = (retries: number) => {
      if (cancelled) return;
      const el = window.document.getElementById(`block-${pending.blockId}`);
      if (el) {
        handleJumpToBlock(pending.blockId);
        if (pendingJumpBlockId.value?.seq === pending.seq) {
          pendingJumpBlockId.value = null;
        }
      } else if (retries > 0) {
        retryTimer = setTimeout(() => tryJump(retries - 1), 80);
      }
    };
    tryJump(15);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [document.id, blocks, pendingJumpBlockId.value?.seq]);

  const lastCommentSyncSeqRef = useRef<number>(0);

  // 監聽通知中心發出的評論刪除／回覆同步事件，零延遲同步目前開啟的文件畫布
  useEffect(() => {
    const evt = commentSyncEvent.value;
    if (!evt || evt.seq === lastCommentSyncSeqRef.current || evt.docId !== document.id) return;
    lastCommentSyncSeqRef.current = evt.seq;

    setBlocks((prev) => {
      let changed = false;
      const next = prev.map((blk) => {
        if (blk.id !== evt.blockId) return blk;
        if (evt.type === 'deleted') {
          const existing = blk.meta?.comments || [];
          const filtered = existing.filter((c) => c.id !== evt.commentId);
          const escapedId = evt.commentId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const cleanedContent = (blk.content || '').replace(
            new RegExp(`@\\{cmt:${escapedId}\\|([^}]+)\\}`, 'g'),
            '$1'
          );
          if (filtered.length !== existing.length || cleanedContent !== blk.content) {
            changed = true;
            return {
              ...blk,
              content: cleanedContent,
              meta: {
                ...(blk.meta || {}),
                comments: filtered,
              },
            };
          }
          return blk;
        }
        if (evt.type === 'added' && evt.comment) {
          const existing = blk.meta?.comments || [];
          if (existing.some((c) => c.id === evt.comment!.id)) return blk;
          changed = true;
          return {
            ...blk,
            meta: {
              ...(blk.meta || {}),
              comments: [...existing, evt.comment!],
            },
          };
        }
        return blk;
      });
      if (!changed) return prev;
      blocksRef.current = next;
      if (currentDoc.value?.id === document.id) {
        const syncedDoc: Document = {
          ...currentDoc.value,
          blocks: next,
          updatedAt: Date.now(),
        };
        currentDoc.value = syncedDoc;
        void LocalDocStore.putDoc(syncedDoc).catch(() => {});
      }
      return next;
    });
  }, [document.id, commentSyncEvent.value?.seq]);

  const handleCopyDocLink = () => {
    const url = `${window.location.origin}/#doc=${document.id}`;
    navigator.clipboard.writeText(url).then(() => {
      toastMessage.value = { text: '已複製筆記專屬連結至剪貼簿', url };
    });
  };

  const isPureBlank = !hasInteracted && blocks.length === 1 && blocks[0].content.trim() === '';

  // 決定渲染的區塊：若處於快照預覽模式，渲染快照內容
  const displayBlocks = previewSnapshot.value ? previewSnapshot.value.blocks : blocks;
  const displayTitle = previewSnapshot.value ? previewSnapshot.value.title : docTitle;
  const displayTitleRef = useRef<string>(displayTitle);
  displayTitleRef.current = displayTitle;

  // 標題 <input> Unmanaged DOM 同步：掛載時同步初始化，僅於外部變更（切換文件、Undo/Redo、預覽快照等）才寫入 el.value，
  // 聚焦打字與中文 IME 組字期間完全不覆寫 el.value，徹底消除游標左右亂跳與組字重複！
  const attachTitleInputRef = useCallback((el: HTMLInputElement | null) => {
    titleInputRef.current = el;
    if (el && el !== lastMountedTitleElRef.current) {
      lastMountedTitleElRef.current = el;
      const initialVal = toEditableTitleValue(displayTitleRef.current);
      if (el.value !== initialVal) {
        el.value = initialVal;
      }
      lastLocalTitleRef.current = displayTitleRef.current;
    }
  }, []);

  useLayoutEffect(() => {
    const el = titleInputRef.current;
    if (!el || isTitleComposingRef.current) return;
    const nextVal = toEditableTitleValue(displayTitle);
    const isFocused = window.document.activeElement === el;
    // 若使用者正聚焦在標題欄且狀態與上次本地輸入一致，絕不覆寫 el.value 干擾游標
    if (isFocused && displayTitle === lastLocalTitleRef.current) {
      return;
    }
    if (el.value !== nextVal) {
      el.value = nextVal;
    }
    lastLocalTitleRef.current = displayTitle;
  }, [displayTitle, document.id, previewSnapshot.value, isReadOnly]);

  // 快取區塊列表衍生計算，避免非 blocks 變動時重複掃描整份文件
  const orderedListMarkers = useMemo(() => resolveOrderedListMarkers(displayBlocks), [displayBlocks]);
  const hiddenIndices = useMemo(() => computeHiddenBlockIndices(displayBlocks), [displayBlocks]);
  const hasPageBreak = useMemo(() => displayBlocks.some((b) => b.type === 'page_break'), [displayBlocks]);
  const renderUnits = useMemo(
    () => getEditorRenderUnits(displayBlocks, hiddenIndices),
    [displayBlocks, hiddenIndices]
  );

  const commitDropIndicator = (next: { index: number; position: BlockDropPosition } | null) => {
    dropIndicatorRef.current = next;
    setDropIndicator((prev) => {
      if (!prev && !next) return prev;
      if (prev && next && prev.index === next.index && prev.position === next.position) return prev;
      return next;
    });
  };

  const clearDragState = () => {
    draggedBlockIdxRef.current = null;
    setDraggedBlockIdx(null);
    commitDropIndicator(null);
  };

  const resolveDragFromIndex = (e: DragEvent): number | null => {
    if (e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes(KANBAN_DRAG_MIME)) {
      return null;
    }
    if (draggedBlockIdxRef.current !== null) return draggedBlockIdxRef.current;
    if (draggedBlockIdx !== null) return draggedBlockIdx;
    const payload = e.dataTransfer?.getData('text/plain');
    if (payload) {
      const parsed = parseInt(payload, 10);
      if (!isNaN(parsed)) return parsed;
    }
    return null;
  };

  const computeCellDropTarget = (
    e: DragEvent,
    targetEl: HTMLElement,
    toIdx: number,
    inCardRow: boolean,
    rowContainerEl?: HTMLElement | null
  ): { index: number; position: BlockDropPosition } | null => {
    const fromIdx = resolveDragFromIndex(e);
    const rowRange = inCardRow ? findBlockRowRange(displayBlocks, toIdx) : { start: toIdx, end: toIdx };
    const isMultiRow = rowRange.end > rowRange.start;

    if (
      inCardRow &&
      fromIdx !== null &&
      isCardOrPageBlock(displayBlocks[toIdx]) &&
      canDropCardBeside(displayBlocks, fromIdx, toIdx)
    ) {
      const rect = targetEl.getBoundingClientRect();
      const relY = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
      const relX = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;

      let position: BlockDropPosition;
      if (relY < 0.22) {
        position = 'before';
      } else if (relY > 0.78) {
        position = 'after';
      } else {
        position = relX < 0.5 ? 'left' : 'right';
      }

      if (fromIdx === toIdx && (position === 'left' || position === 'right' || !isMultiRow)) {
        return null;
      }
      if (
        rowRange.rowGroupId &&
        fromIdx >= rowRange.start &&
        fromIdx <= rowRange.end &&
        ((position === 'left' && fromIdx === toIdx - 1) || (position === 'right' && fromIdx === toIdx + 1))
      ) {
        return null;
      }
      return { index: toIdx, position };
    }

    const measureEl = isMultiRow && rowContainerEl ? rowContainerEl : targetEl;
    const rect = measureEl.getBoundingClientRect();
    const midY = rect.height > 0 ? rect.top + rect.height / 2 : rect.top + 20;
    const position: 'before' | 'after' = e.clientY < midY ? 'before' : 'after';
    return { index: toIdx, position };
  };

  const resolveBlocksGapDropTarget = (e: DragEvent): { index: number; position: BlockDropPosition } | null => {
    const containerEl = blocksContainerRef.current;
    if (!containerEl) return null;
    const rows = Array.from(containerEl.querySelectorAll('.nraft-block-row')) as HTMLElement[];
    if (rows.length === 0) return null;

    let closestIdx = 0;
    let closestDist = Infinity;
    let chosenPos: 'before' | 'after' = 'after';

    rows.forEach((rowEl) => {
      const idxAttr = rowEl.getAttribute('data-block-index');
      const idxVal = idxAttr !== null ? parseInt(idxAttr, 10) : -1;
      if (isNaN(idxVal) || idxVal < 0) return;
      const rect = rowEl.getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      const dist = Math.abs(e.clientY - midY);
      if (dist < closestDist) {
        closestDist = dist;
        closestIdx = idxVal;
        chosenPos = e.clientY < midY ? 'before' : 'after';
      }
    });

    return { index: closestIdx, position: chosenPos };
  };

  const handleSelectBlockFromHandle = (idx: number, shiftKey = false) => {
    if (previewSnapshot.value) return;
    window.getSelection()?.removeAllRanges();
    (window.document.activeElement as HTMLElement)?.blur();

    if (shiftKey && currentSelectedBlockIdx >= 0) {
      const start = Math.min(currentSelectedBlockIdx, idx);
      const end = Math.max(currentSelectedBlockIdx, idx);
      const rangeSet = new Set<number>();
      for (let i = start; i <= end; i++) rangeSet.add(i);
      setSelectedBlockIndices(rangeSet);
    } else {
      setSelectedBlockIndices(new Set([idx]));
    }
    setCurrentSelectedBlockIdx(idx);
    activeBlockIndex.value = idx;
  };

  const handleCopyBlocks = (e: ClipboardEvent) => {
    if (selectedBlockIndices.size > 0) {
      const selectedBlocksList = blocks.filter((_, idx) => selectedBlockIndices.has(idx));
      const selectedText = formatBlocksForClipboard(selectedBlocksList);
      if (!selectedText) return;
      e.preventDefault();
      e.clipboardData?.clearData?.();
      e.clipboardData?.setData('text/plain', selectedText);
      toastMessage.value = { text: `已複製 ${selectedBlockIndices.size} 個區塊的內容` };
      return;
    }

    // 未啟用多區塊框選時，攔截編輯器內跨區塊或含表格的瀏覽器選區，改以純淨 Markdown 寫入剪貼簿
    const sel = typeof window !== 'undefined' ? window.getSelection() : null;
    const extracted = extractEditorSelectionAsMarkdown(sel, blocksContainerRef.current, blocks);
    if (extracted !== null) {
      e.preventDefault();
      e.clipboardData?.clearData?.();
      e.clipboardData?.setData('text/plain', extracted);
    }
  };

  // 檢查拖放事件是否攜帶本機檔案，並擷取圖片檔案清單
  const hasExternalDraggedFiles = (e: DragEvent): boolean => {
    const dt = e.dataTransfer;
    if (!dt) return false;
    if (dt.files && dt.files.length > 0) return true;
    const types = Array.from(dt.types || []);
    return types.includes('Files');
  };

  const extractDroppedImageFiles = (e: DragEvent): File[] => {
    const dt = e.dataTransfer;
    if (!dt?.files || dt.files.length === 0) return [];
    return Array.from(dt.files).filter(
      (f) => f.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(f.name || '')
    );
  };

  // 穩定化傳入 BlockItem 的回呼參考，讓 BlockItem memo 100% 命中：打字時僅重繪正在編輯的單一區塊
  const blockItemHandlersRef = useRef({
    handleUpdateBlock,
    handleEnter,
    handleBackspace,
    handleDeleteBlock,
    handleIndent,
    handleFocusBlock,
    handleKeyUp,
    onDocLinkClick,
    handleDrillDown,
    handleConvertTodoToDetailPage,
    handleSelectAllBlocks,
    handleInsertBlockBelow,
    handleInsertKanbanBlockBelow,
    handleSelectBlockFromHandle,
    openImageFormatInspector,
    handleToggleLinkReaction,
    handleAddLinkComment,
    handleRemoveInlineComment,
    handleResolveBlockComments,
    handleReopenBlockComment,
    handleDeleteBlockCommentThread,
    handleClearBlockReminder,
    handleToggleBlockPluginMark,
  });
  blockItemHandlersRef.current = {
    handleUpdateBlock,
    handleEnter,
    handleBackspace,
    handleDeleteBlock,
    handleIndent,
    handleFocusBlock,
    handleKeyUp,
    onDocLinkClick,
    handleDrillDown,
    handleConvertTodoToDetailPage,
    handleSelectAllBlocks,
    handleInsertBlockBelow,
    handleInsertKanbanBlockBelow,
    handleSelectBlockFromHandle,
    openImageFormatInspector,
    handleToggleLinkReaction,
    handleAddLinkComment,
    handleRemoveInlineComment,
    handleResolveBlockComments,
    handleReopenBlockComment,
    handleDeleteBlockCommentThread,
    handleClearBlockReminder,
    handleToggleBlockPluginMark,
  };

  const stableOnUpdate = useCallback(
    (index: number, content: string, meta?: any, newType?: BlockType) =>
      blockItemHandlersRef.current.handleUpdateBlock(index, content, meta, newType),
    []
  );
  const stableOnEnter = useCallback(
    (index: number, splitContent?: { before: string; after: string }, inheritType?: BlockType) =>
      blockItemHandlersRef.current.handleEnter(index, splitContent, inheritType),
    []
  );
  const stableOnBackspace = useCallback(
    (index: number) => blockItemHandlersRef.current.handleBackspace(index),
    []
  );
  const stableOnDeleteBlock = useCallback(
    (index: number) => blockItemHandlersRef.current.handleDeleteBlock(index),
    []
  );
  const stableOnIndent = useCallback(
    (index: number, delta: number) => blockItemHandlersRef.current.handleIndent(index, delta),
    []
  );
  const stableOnFocusBlock = useCallback(
    (index: number, atEnd?: boolean) => blockItemHandlersRef.current.handleFocusBlock(index, atEnd),
    []
  );
  const stableOnKeyUp = useCallback(
    (e: KeyboardEvent, index: number) => blockItemHandlersRef.current.handleKeyUp(e, index),
    []
  );
  const stableOnDocLinkClick = useCallback(
    (docId: string) => blockItemHandlersRef.current.onDocLinkClick(docId),
    []
  );
  const stableOnDrillDown = useCallback(
    (subDocId: string, title: string) => blockItemHandlersRef.current.handleDrillDown(subDocId, title),
    []
  );
  const stableOnConvertTodoToDetailPage = useCallback(
    (index: number) => blockItemHandlersRef.current.handleConvertTodoToDetailPage(index),
    []
  );
  const stableOnSelectAll = useCallback(
    () => blockItemHandlersRef.current.handleSelectAllBlocks(),
    []
  );
  const stableOnInsertBlockBelow = useCallback(
    (index: number) => blockItemHandlersRef.current.handleInsertBlockBelow(index),
    []
  );
  const stableOnInsertKanbanBlockBelow = useCallback(
    (index: number, kanbanBlock: Block) =>
      blockItemHandlersRef.current.handleInsertKanbanBlockBelow(index, kanbanBlock),
    []
  );
  const stableOnFocusSelect = useCallback((blockIdx: number) => {
    if (previewSnapshot.value) return;
    if (activeSelectionBlockIdxRef.current !== blockIdx) {
      activeSelectionBlockIdxRef.current = blockIdx;
      setCurrentSelectedBlockIdx(blockIdx);
    }
    if (activeBlockIndex.value !== blockIdx) {
      activeBlockIndex.value = blockIdx;
    }
    if (blocksRef.current[blockIdx]?.type === 'image') {
      blockItemHandlersRef.current.openImageFormatInspector();
    }
  }, []);
  const stableOnSelectBlock = useCallback(
    (idx: number, shiftKey?: boolean) =>
      blockItemHandlersRef.current.handleSelectBlockFromHandle(idx, shiftKey),
    []
  );
  const stableOnOpenContextMenu = useCallback((e: MouseEvent, b: Block, i: number) => {
    e.preventDefault();
    e.stopPropagation();
    setBlockContextMenu({ x: e.clientX, y: e.clientY, block: b, index: i });
  }, []);
  const stableOnDragStart = useCallback((e: DragEvent, i: number) => {
    draggedBlockIdxRef.current = i;
    setDraggedBlockIdx(i);
    e.dataTransfer?.setData('text/plain', String(i));
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  }, []);
  const stableOnDragEnd = useCallback(() => {
    draggedBlockIdxRef.current = null;
    setDraggedBlockIdx(null);
    dropIndicatorRef.current = null;
    setDropIndicator(null);
  }, []);
  const stableOnOpenImageLightbox = useCallback((blockId: string) => {
    setLightboxImageBlockId(blockId);
  }, []);
  const stableOnOpenLinkMenu = useCallback(
    (anchor: { x: number; y: number }, blk: Block, idx: number) => {
      setBlockContextMenu(null);
      setLinkBlockMenu({ x: anchor.x, y: anchor.y, blockId: blk.id, index: idx });
    },
    []
  );
  const stableOnOpenCommentPopover = useCallback((blockId: string) => {
    setBlockContextMenu(null);
    setLinkBlockMenu(null);
    setOpenCommentBlockId(blockId);
  }, []);
  const stableOnCloseCommentPopover = useCallback(() => {
    setOpenCommentBlockId(null);
  }, []);
  const stableOnToggleLinkReaction = useCallback(
    (idx: number, emoji: string) => blockItemHandlersRef.current.handleToggleLinkReaction(idx, emoji),
    []
  );
  const stableOnAddLinkComment = useCallback(
    (idx: number, commentText: string) =>
      blockItemHandlersRef.current.handleAddLinkComment(idx, commentText),
    []
  );
  const stableOnRemoveBlockComment = useCallback(
    (idx: number, commentId: string) =>
      blockItemHandlersRef.current.handleRemoveInlineComment(idx, commentId),
    []
  );
  const stableOnResolveBlockComments = useCallback(
    (idx: number) => blockItemHandlersRef.current.handleResolveBlockComments(idx),
    []
  );
  const stableOnReopenBlockComment = useCallback(
    (idx: number, commentId: string) =>
      blockItemHandlersRef.current.handleReopenBlockComment(idx, commentId),
    []
  );
  const stableOnDeleteBlockCommentThread = useCallback(
    (idx: number) => blockItemHandlersRef.current.handleDeleteBlockCommentThread(idx),
    []
  );
  const stableOnClearBlockReminder = useCallback(
    (idx: number) => blockItemHandlersRef.current.handleClearBlockReminder(idx),
    []
  );
  const stableOnTogglePluginMark = useCallback(
    (blockId: string, pluginId: string) =>
      blockItemHandlersRef.current.handleToggleBlockPluginMark(blockId, pluginId),
    []
  );

  // 彙整目前文件中所有合法圖片供全畫面黑底燈箱瀏覽（編輯、唯讀與歷史快照預覽皆支援）
  const lightboxImages = useMemo(
    () => displayBlocks.filter((b) => b.type === 'image' && Boolean(b.content) && isSafeMediaUrl(b.content)),
    [displayBlocks]
  );
  const activeLightboxIndex = useMemo(() => {
    if (!lightboxImageBlockId) return -1;
    return lightboxImages.findIndex((b) => b.id === lightboxImageBlockId);
  }, [lightboxImageBlockId, lightboxImages]);
  const activeLightboxImage = activeLightboxIndex >= 0 ? lightboxImages[activeLightboxIndex] : null;

  const closeImageLightbox = useCallback(() => {
    setLightboxImageBlockId(null);
  }, []);

  const stepImageLightbox = useCallback(
    (delta: number) => {
      if (lightboxImages.length <= 1 || activeLightboxIndex < 0) return;
      const nextIdx = (activeLightboxIndex + delta + lightboxImages.length) % lightboxImages.length;
      setLightboxImageBlockId(lightboxImages[nextIdx].id);
    },
    [lightboxImages, activeLightboxIndex]
  );

  // 原生 <dialog> showModal() 生命週期同步
  useEffect(() => {
    const dialog = imageLightboxDialogRef.current;
    if (!dialog) return;
    if (activeLightboxImage) {
      try {
        if (!dialog.open) {
          if (typeof dialog.showModal === 'function') {
            dialog.showModal();
          } else {
            dialog.setAttribute('open', '');
          }
        }
      } catch {
        dialog.setAttribute('open', '');
      }
    } else if (dialog.open || dialog.hasAttribute('open')) {
      try {
        if (typeof dialog.close === 'function') {
          dialog.close();
        } else {
          dialog.removeAttribute('open');
        }
      } catch {
        dialog.removeAttribute('open');
      }
    }
  }, [activeLightboxImage]);

  // 切換文件時自動關閉圖片全畫面檢視器、連結卡片選單與重新命名彈窗
  useEffect(() => {
    setLightboxImageBlockId(null);
    setLinkBlockMenu(null);
    setOpenCommentBlockId(null);
    setLinkRenameTarget(null);
    setReloadingLinkIds(new Set());
  }, [document.id]);

  // 多圖左右鍵瀏覽（原生 <dialog> 已內建 Esc 關閉，不重複攔截 Esc）
  useEffect(() => {
    if (!activeLightboxImage || lightboxImages.length <= 1) return;
    const handleLightboxNav = (ev: KeyboardEvent) => {
      if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        stepImageLightbox(-1);
      } else if (ev.key === 'ArrowRight') {
        ev.preventDefault();
        stepImageLightbox(1);
      }
    };
    window.addEventListener('keydown', handleLightboxNav);
    return () => window.removeEventListener('keydown', handleLightboxNav);
  }, [activeLightboxImage, lightboxImages.length, stepImageLightbox]);

  const handleDownloadLightboxImage = useCallback(() => {
    if (!activeLightboxImage?.content) return;
    const rawName = (activeLightboxImage.meta?.alt || '').trim();
    const fallbackExt = activeLightboxImage.content.startsWith('data:image/webp')
      ? 'webp'
      : activeLightboxImage.content.startsWith('data:image/jpeg')
        ? 'jpg'
        : 'png';
    const fileName = rawName && /\.[a-z0-9]{2,5}$/i.test(rawName)
      ? rawName
      : `${rawName || 'nraft-image'}.${fallbackExt}`;
    const a = window.document.createElement('a');
    a.href = activeLightboxImage.content;
    a.download = fileName;
    a.rel = 'noopener noreferrer';
    window.document.body.appendChild(a);
    a.click();
    a.remove();
  }, [activeLightboxImage]);

  // 右側編輯器抽屜互斥協調輔助函式（不於 signal setter 硬阻斷，保護測試直接寫入 signal）
  const closeAiDrawerIfCompactViewport = useCallback(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 1680) {
      showAISidebar.value = false;
    }
  }, []);

  const openInspectorDrawer = useCallback(
    (tab?: InspectorTab) => {
      showHistoryPanel.value = false;
      closeAiDrawerIfCompactViewport();
      editorRightSidebarMode.value = 'inspector';
      showFormatPanel.value = true;
      setActiveRightPanel('inspector');
      if (tab) {
        setInspectorTab(tab);
      }
    },
    [closeAiDrawerIfCompactViewport]
  );

  const openCommentsDrawer = useCallback(() => {
    showHistoryPanel.value = false;
    closeAiDrawerIfCompactViewport();
    setActiveRightPanel(null);
    openRightCommentsSidebar();
  }, [closeAiDrawerIfCompactViewport]);

  const openHistoryDrawer = useCallback(() => {
    setActiveRightPanel(null);
    showFormatPanel.value = false;
    closeAiDrawerIfCompactViewport();
    showHistoryPanel.value = true;
  }, [closeAiDrawerIfCompactViewport]);

  const openAIDrawer = useCallback(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 1680) {
      setActiveRightPanel(null);
      showFormatPanel.value = false;
      showHistoryPanel.value = false;
    }
    showAISidebar.value = true;
  }, []);

  const toggleAIDrawer = useCallback(() => {
    if (showAISidebar.value) {
      showAISidebar.value = false;
    } else {
      openAIDrawer();
    }
  }, [openAIDrawer]);

  // 視口寬度 < 1680px 時，無論由哪個入口（含右下角浮動「助理」按鈕）開啟 AI 抽屜，皆同步收合右側檢查器與歷史面板
  useEffect(() => {
    if (showAISidebar.value && typeof window !== 'undefined' && window.innerWidth < 1680) {
      setActiveRightPanel((prev) => (prev === 'inspector' ? null : prev));
      showFormatPanel.value = false;
      showHistoryPanel.value = false;
    }
  }, [showAISidebar.value]);

  // 桌面端收合左側欄時的左緣極簡細線大綱軌項目（獨立 class，絕不複用 .nraft-outline-item）
  const minimapHeadings = useMemo(() => {
    const items: Array<{ id: string; level: 1 | 2 | 3; text: string }> = [];
    for (const blk of displayBlocks) {
      const t = blk.type as string;
      const isHeading = t === 'heading' || t === 'h1' || t === 'h2' || t === 'h3';
      if (!isHeading) continue;
      const text = stripInlineMarkdown(blk.content || '').trim();
      if (!text) continue;
      const rawLevel =
        t === 'h1' ? 1 : t === 'h2' ? 2 : t === 'h3' ? 3 : Number(blk.meta?.level || 1);
      const level = (rawLevel <= 1 ? 1 : rawLevel === 2 ? 2 : 3) as 1 | 2 | 3;
      items.push({ id: blk.id, level, text });
    }
    return items;
  }, [displayBlocks]);

  const handleMinimapJump = useCallback((blockId: string) => {
    if (typeof window === 'undefined') return;
    const el = window.document.getElementById(`block-${blockId}`);
    el?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  }, []);

  const isRightCommentsOpen =
    showFormatPanel.value &&
    (isReadOnly || isSharedDocView.value || editorRightSidebarMode.value === 'comments');
  const isRightInspectorOpen =
    !isRightCommentsOpen &&
    !isSharedDocView.value &&
    !isReadOnly &&
    (activeRightPanel === 'inspector' || showFormatPanel.value);
  const activeBlockCommentsCount = useMemo(
    () =>
      blocks.reduce((sum, blk) => {
        const list = Array.isArray(blk.meta?.comments) ? blk.meta!.comments! : [];
        return sum + list.filter((c) => !c.resolvedAt || c.resolvedAt <= 0).length;
      }, 0),
    [blocks]
  );

  return (
    <div
      class={`nraft-editor-container ${isSharedDocView.value ? 'nraft-editor-container--shared' : ''} rwd-editor--${breakpoint.value}`}
      data-screen-size={breakpoint.value}
    >
      {/* 編輯器主要中島 (左側側邊欄已由外層統一管理，無縫切換工作區與文件大綱) */}
      <div class="nraft-editor-workspace">
        {/* 頂部 Header：一般模式渲染 nui-editor-global-header，分享閱讀視圖下渲染 nui-shared-global-header (完全對齊附圖 2) */}
        {isSharedDocView.value ? (
          <div class="nui-shared-global-header">
            <div class="nui-shared-global-header__left">
              <button
                class="nui-sidebar-toggle-btn nui-sidebar-toggle-btn--floating"
                onClick={() => (sidebarCollapsed.value = !sidebarCollapsed.value)}
                title={sidebarCollapsed.value ? "展開側邊欄" : "收起側邊欄"}
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="3" ry="3" />
                  <line x1="9" y1="3" x2="9" y2="21" />
                </svg>
                <span class="nui-caret">⌵</span>
              </button>
            </div>

            <div class="nui-shared-global-header__center">
              <span class="nui-header-doc-title">
                {docTitle || '無標題文件'}
              </span>
            </div>

            <div class="nui-shared-global-header__right">
              {!token.value && (
                <button
                  class="nui-shared-login-btn"
                  onClick={() => {
                    const currentUrl = window.location.href;
                    sessionStorage.setItem('redirect_after_login', currentUrl);
                    clearAuthSession();
                  }}
                  title="登入帳戶"
                >
                  登入
                </button>
              )}

              <button
                class="nui-shared-action-btn nui-shared-share-pill"
                onClick={() => {
                  setActiveRightPanel('share');
                  showShareModal.value = true;
                }}
                title="分享與匯出此文件"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="18" cy="5" r="3" />
                  <circle cx="6" cy="12" r="3" />
                  <circle cx="18" cy="19" r="3" />
                  <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
                  <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
                </svg>
                <span>分享</span>
              </button>

              {/* 未登入與分享檢視頁最右側：開啟／收合右側「評論」側邊欄 */}
              <button
                type="button"
                class={`nraft-editor-round-btn nui-shared-comments-toggle-btn ${isRightCommentsOpen ? 'active' : ''}`}
                data-testid="shared-header-comments-btn"
                title={isRightCommentsOpen ? '收起評論側邊欄' : '展開評論側邊欄'}
                aria-label={isRightCommentsOpen ? '收起評論側邊欄' : '展開評論側邊欄'}
                onClick={() => {
                  if (isRightCommentsOpen) {
                    showFormatPanel.value = false;
                  } else {
                    openCommentsDrawer();
                  }
                }}
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="3" ry="3" />
                  <line x1="15" y1="3" x2="15" y2="21" />
                </svg>
                {activeBlockCommentsCount > 0 && (
                  <span class="nui-shared-comments-toggle-btn__badge">
                    {activeBlockCommentsCount > 99 ? '99+' : activeBlockCommentsCount}
                  </span>
                )}
              </button>
            </div>
          </div>
        ) : (
          <div class="nui-editor-global-header">
            <div class="nui-editor-global-header__left" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <button
                class="nraft-editor-round-btn nui-back-btn"
                onClick={handleBack}
                title="返回檔案列表"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="15 18 9 12 15 6" />
                </svg>
              </button>

              {/* 280px 側邊面板開關按鈕 */}
              <button
                class={`nraft-editor-round-btn nui-drawer-toggle-btn ${!sidebarCollapsed.value && editorLeftSidebarMode.value === 'document' ? 'active' : ''}`}
                onClick={() => {
                  if (sidebarCollapsed.value) {
                    sidebarCollapsed.value = false;
                    editorLeftSidebarMode.value = 'document';
                  } else if (editorLeftSidebarMode.value !== 'document') {
                    editorLeftSidebarMode.value = 'document';
                  } else {
                    sidebarCollapsed.value = true;
                  }
                }}
                title={sidebarCollapsed.value ? "展開文件側邊面板 (大綱/任務/附件/搜尋)" : "收起文件側邊面板"}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <line x1="9" y1="3" x2="9" y2="21" />
                </svg>
              </button>
            </div>

            {/* 居中文檔標題 (對齊截圖 1、4、5 頂部居中: 無標題頁面) */}
            <div class="nui-editor-global-header__center">
              <span class="nui-header-doc-title">
                {docTitle || '無標題頁面'}
              </span>
            </div>

            {/* 右側佔位保持中間標題幾何居中 (頭像、分享與通知已移至全域右上角) */}
            <div class="nui-editor-global-header__right" style={{ width: '28px' }} />
          </div>
        )}

        {/* 歷史版本預覽橫條提示 */}
        {previewSnapshot.value && (
          <div class="nraft-snapshot-preview-banner">
            <div class="nraft-snapshot-preview-banner__text">
              正在預覽歷史版本快照（{new Date(previewSnapshot.value.timestamp).toLocaleString('zh-TW')}）• 唯讀預覽模式
            </div>
            <div class="nraft-snapshot-preview-banner__actions">
              <button
                class="nraft-btn nraft-btn--sm nraft-btn--primary"
                onClick={() => handleRestoreSnapshot(previewSnapshot.value!)}
              >
                還原此版本
              </button>
              <button
                class="nraft-btn nraft-btn--sm nraft-btn--secondary"
                onClick={() => (previewSnapshot.value = null)}
              >
                退出預覽
              </button>
            </div>
          </div>
        )}

        {/* 編輯器主文檔畫布（含分頁雙頁切分模式與全域空白區滑鼠拖拽框選） */}
        <div
          class={`nraft-editor-scroll ${hasPageBreak ? 'nraft-editor-scroll--paginated' : ''}`}
          style={
            docBg
              ? ({
                  backgroundColor: docBg,
                  '--nraft-page-canvas-bg': docBg,
                } as any)
              : undefined
          }
          onMouseDown={(e) => {
            if (previewSnapshot.value || e.button !== 0) return;
            const targetEl = e.target as HTMLElement | null;
            if (!targetEl) return;
            // 排除點擊在容器右側原生捲動條上的拖曳操作，避免誤觸框選矩形
            if (targetEl === e.currentTarget) {
              const scrollEl = e.currentTarget as HTMLElement;
              if (scrollEl.clientWidth > 0 && scrollEl.scrollHeight > scrollEl.clientHeight) {
                const scrollRect = scrollEl.getBoundingClientRect();
                if (e.clientX > scrollRect.left + scrollEl.clientWidth) {
                  return;
                }
              }
            }
            const isBlankCanvasTarget =
              targetEl.classList.contains('nraft-editor-scroll') ||
              targetEl.classList.contains('nraft-editor') ||
              targetEl === blocksContainerRef.current ||
              targetEl.classList.contains('nui-block-card-row') ||
              targetEl.classList.contains('nui-canvas-bottom-append-zone');
            const pageBreakHost = targetEl.closest?.('.nraft-block-item__page-break') as HTMLElement | null;
            if (!isBlankCanvasTarget && !pageBreakHost) return;

            didDragLassoRef.current = false;
            const nextLasso = {
              startX: e.clientX,
              startY: e.clientY,
              currentX: e.clientX,
              currentY: e.clientY,
            };
            lassoBoxRef.current = nextLasso;
            setLassoBox(nextLasso);
            if (!e.shiftKey && !pageBreakHost) {
              setSelectedBlockIndices(new Set());
            }
          }}
        >
          <div
            onCopy={handleCopyBlocks}
            class={`nraft-editor ${hasPageBreak ? 'nraft-editor--paginated' : ''} nraft-font-${docFont.toLowerCase()} ${docFullWidth ? 'nraft-editor--fullwidth' : ''} ${isSharedDocView.value ? 'nraft-editor--shared-view' : ''} ${isReadOnly ? 'nraft-editor--readonly' : ''}`}
            style={{
              ...(docCardBg ? { backgroundColor: docCardBg, '--nraft-page-card-bg': docCardBg } : {}),
              ...(docTextColor ? { color: docTextColor } : {}),
            } as any}
          >
            {/* 頁首微工具列：一鍵切換標準閱讀寬（780px）與寬版模式（1180px） */}
            {!isReadOnly && !isSharedDocView.value && !previewSnapshot.value && (
              <div class="nui-doc-header-meta-bar">
                <button
                  type="button"
                  class={`nui-editor-width-toggle-btn ${docFullWidth ? 'is-fullwidth' : ''}`}
                  data-testid="editor-width-toggle-btn"
                  aria-pressed={docFullWidth}
                  title={docFullWidth ? '切換為標準閱讀寬（780px）' : '切換為寬版閱讀模式（1180px）'}
                  onClick={() => handleApplyDocStyle({ fullWidth: !docFullWidth })}
                >
                  {docFullWidth ? <MinimizeIcon size={13} /> : <MaximizeIcon size={13} />}
                  <span>{docFullWidth ? '標準寬' : '寬版'}</span>
                </button>
              </div>
            )}

            {/* 封面圖片 (Hero Cover) */}
            {docCover && isSafeMediaUrl(docCover) && (
              <div class="nui-document-cover">
                <img src={docCover} alt="文檔封面" />
                {!isReadOnly && (
                  <div class="cover-actions">
                    <button
                      type="button"
                      class="cover-btn"
                      onClick={() => openInspectorDrawer('style')}
                    >
                      更換封面
                    </button>
                    <button
                      type="button"
                      class="cover-btn"
                      onClick={() => handleApplyDocStyle({ docCover: '' })}
                    >
                      移除封面
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* 文檔大標題 (純淨標題輸入框，Unmanaged DOM + IME 合成保護，另提供列印專用可自動換行標題節點避免長標題於 <input> 遭裁切) */}
            <div class="nui-doc-title-row">
              <input
                ref={attachTitleInputRef}
                class={`nraft-editor__title-input ${taskChecked ? 'title-done' : ''}`}
                disabled={!!previewSnapshot.value || isReadOnly}
                readOnly={isReadOnly}
                placeholder={isTask ? '新任務...' : '頁面標題'}
                onCompositionStart={() => {
                  if (isReadOnly) return;
                  isTitleComposingRef.current = true;
                }}
                onCompositionEnd={(e) => {
                  if (isReadOnly) return;
                  isTitleComposingRef.current = false;
                  lastTitleCompositionEndTimeRef.current = Date.now();
                  lastTitleCompositionEndTsRef.current =
                    typeof e.timeStamp === 'number' && e.timeStamp > 0 ? e.timeStamp : null;
                  const val = (e.currentTarget as HTMLInputElement).value;
                  handleTitleChange(val);
                }}
                onInput={(e) => {
                  if (isReadOnly) return;
                  const inputEvt = e as InputEvent;
                  // IME 組字期間完全交由瀏覽器原生管理緩衝，不中斷組字、不重設游標
                  if (
                    isTitleComposingRef.current ||
                    inputEvt.isComposing ||
                    (inputEvt as any).nativeEvent?.isComposing
                  ) {
                    return;
                  }
                  handleTitleChange((e.currentTarget as HTMLInputElement).value);
                }}
                onBlur={(e) => {
                  if (isReadOnly || isTitleComposingRef.current) return;
                  handleTitleChange((e.currentTarget as HTMLInputElement).value);
                }}
                onKeyDown={handleTitleKeyDown}
              />
              {displayTitle && displayTitle !== '未命名筆記' && displayTitle !== '未命名頁面' && (
                <div
                  class={`nraft-editor__title-print ${taskChecked ? 'title-done' : ''}`}
                  aria-hidden="true"
                >
                  {displayTitle}
                </div>
              )}
            </div>

            {/* 插件市場：編輯器狀態微件列（僅於工作區編輯模式顯示，公開分享連結檢視隱藏） */}
            {!isSharedDocView.value && (
              <EditorPluginWidgetsBar
                title={displayTitle}
                blocks={displayBlocks}
                onOpenSlides={() => {
                  activeSlidesDoc.value = {
                    ...document,
                    title: displayTitle,
                    blocks: displayBlocks,
                  };
                }}
              />
            )}

            {/* 每日筆記專屬頂部導航列與當日任務卡片 */}
            {/^\d+月\d+日/.test(displayTitle) && (() => {
              const baseYear = document.createdAt ? new Date(document.createdAt).getFullYear() : undefined;
              const currentDayInfo = shiftDailyNoteTitle(displayTitle, 0, baseYear);
              const datePrefix = currentDayInfo?.datePrefix || displayTitle.match(/^\d+月\d+日/)?.[0] || '';
              const dailyTasks = allDocs.filter((d) => {
                if (!d.isTask || d.deletedAt) return false;
                return (
                  (currentDayInfo?.isoDate &&
                    (d.taskScheduledIso === currentDayInfo.isoDate || d.taskSchedule === currentDayInfo.isoDate)) ||
                  (datePrefix && (d.taskSchedule || '').includes(datePrefix)) ||
                  d.taskSchedule === displayTitle
                );
              });

              const handleStepDailyNote = async (deltaDays: number) => {
                if (dailyActionBusyRef.current) return;
                const shifted = shiftDailyNoteTitle(displayTitle, deltaDays, baseYear);
                if (!shifted) return;
                const prefixRe = new RegExp(`^${shifted.month}月${shifted.day}日(?:\\D|$)`);
                const existing = allDocs.find(
                  (d) => !d.isTask && !d.deletedAt && (d.dailyDate === shifted.isoDate || prefixRe.test(d.title || ''))
                );
                if (existing) {
                  onDocLinkClick(existing.id);
                  return;
                }
                dailyActionBusyRef.current = true;
                try {
                  const created = await onQuickCreateDoc(shifted.fullTitle);
                  if (!created?.id) return;
                  const updatedDaily: Document = {
                    ...created,
                    title: shifted.fullTitle,
                    dailyDate: shifted.isoDate,
                  };
                  await onSave?.(updatedDaily);
                  onDocLinkClick(created.id);
                } catch (err: any) {
                  toastMessage.value = { text: `切換每日筆記失敗：${err?.message || '請稍後再試'}` };
                } finally {
                  dailyActionBusyRef.current = false;
                }
              };

              return (
                <div class="nui-daily-note-header-area">
                  <div class="daily-date-nav-row">
                    <button
                      type="button"
                      class="daily-cal-icon-btn"
                      onClick={() => {
                        if (!isTabletDown.value) {
                          sidebarCollapsed.value = false;
                        }
                        activeView.value = 'calendar';
                      }}
                      title="返回月曆視圖"
                      aria-label="返回月曆視圖"
                    >
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                        <line x1="16" y1="2" x2="16" y2="6" />
                        <line x1="8" y1="2" x2="8" y2="6" />
                        <line x1="3" y1="10" x2="21" y2="10" />
                      </svg>
                    </button>
                    <div class="daily-date-stepper-pill">
                      <button
                        type="button"
                        class="stepper-arrow"
                        onClick={() => handleStepDailyNote(-1)}
                        title="前一天"
                        aria-label="前一天"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <polyline points="15 18 9 12 15 6" />
                        </svg>
                      </button>
                      <span class="stepper-date-text">{displayTitle}</span>
                      <button
                        type="button"
                        class="stepper-arrow"
                        onClick={() => handleStepDailyNote(1)}
                        title="後一天"
                        aria-label="後一天"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <polyline points="9 18 15 12 9 6" />
                        </svg>
                      </button>
                    </div>
                  </div>

                  {/* 每日筆記內嵌「任務」卡片區塊 */}
                  <div class="daily-note-tasks-card">
                    <div class="daily-tasks-card-header">
                      <button
                        type="button"
                        class={`header-left ${dailyTasksCollapsed ? 'is-collapsed' : ''}`}
                        onClick={() => setDailyTasksCollapsed(!dailyTasksCollapsed)}
                        aria-expanded={!dailyTasksCollapsed}
                      >
                        <span class="chevron" aria-hidden="true">
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                            <polyline points="6 9 12 15 18 9" />
                          </svg>
                        </span>
                        <span class="title">今日任務</span>
                        {dailyTasks.length > 0 && (
                          <span class="daily-tasks-count">{dailyTasks.length}</span>
                        )}
                      </button>
                      {!isReadOnly && (
                        <button
                          type="button"
                          class="add-daily-task-btn"
                          onClick={async () => {
                            if (dailyActionBusyRef.current) return;
                            dailyActionBusyRef.current = true;
                            try {
                              const defaultTaskTitle = '新任務';
                              const scheduleLabel = datePrefix || displayTitle;
                              const isoDate = currentDayInfo?.isoDate;
                              const taskScheduleValue = isoDate || displayTitle;
                              const newTaskDoc = await onQuickCreateDoc(defaultTaskTitle);
                              if (!newTaskDoc?.id) return;
                              const taskBlockId = 'blk-task-' + Math.random().toString(36).substring(2, 9);
                              const updatedTask: Document = {
                                ...newTaskDoc,
                                title: defaultTaskTitle,
                                isTask: true,
                                taskStatus: 'todo',
                                taskChecked: false,
                                taskCategory: '收件匣',
                                taskSchedule: taskScheduleValue,
                                taskScheduledIso: isoDate,
                                blocks: [
                                  {
                                    id: taskBlockId,
                                    type: 'todo',
                                    content: defaultTaskTitle,
                                    meta: {
                                      checked: false,
                                      taskStatus: 'todo',
                                      schedule: taskScheduleValue,
                                      scheduledIso: isoDate,
                                      category: '收件匣',
                                    },
                                  },
                                ],
                              };
                              await onSave?.(updatedTask);
                              toastMessage.value = { text: `已為 ${scheduleLabel} 新增任務` };
                            } catch (err: any) {
                              toastMessage.value = { text: `新增任務失敗：${err?.message || '請稍後再試'}` };
                            } finally {
                              dailyActionBusyRef.current = false;
                            }
                          }}
                          title="在此日期新增任務"
                          aria-label="在此日期新增任務"
                        >
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <line x1="12" y1="5" x2="12" y2="19" />
                            <line x1="5" y1="12" x2="19" y2="12" />
                          </svg>
                        </button>
                      )}
                    </div>

                    {!dailyTasksCollapsed && (
                      <div class="daily-tasks-card-body">
                        {dailyTasks.length === 0 ? (
                          <div class="daily-tasks-empty">今日尚無排程任務</div>
                        ) : (
                          dailyTasks.map((taskDoc) => (
                            <button
                              key={taskDoc.id}
                              type="button"
                              class={`daily-task-item-row ${taskDoc.taskChecked ? 'is-checked' : ''}`}
                              onClick={() => {
                                activeTaskInboxDocId.value = taskDoc.id;
                                activeView.value = 'tasks';
                              }}
                              title="點擊進入任務收件匣頁面"
                            >
                              <span
                                class={`task-sq-check ${taskDoc.taskChecked ? 'checked' : ''}`}
                                aria-hidden="true"
                              >
                                {taskDoc.taskChecked ? (
                                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                                    <polyline points="20 6 9 17 4 12" />
                                  </svg>
                                ) : null}
                              </span>
                              <span class="task-name">{taskDoc.title || '新任務'}</span>
                              <span class="task-inbox-badge">{taskDoc.taskCategory || '收件匣'}</span>
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* 任務元資料標籤條 */}
            {isTask && (
              <div class="nui-task-meta-bar">
                <div
                  class="meta-tag meta-tag-inbox"
                  onClick={isReadOnly ? undefined : () => setShowCategoryMenu(!showCategoryMenu)}
                  title={isReadOnly ? undefined : "選擇收件匣或分類"}
                >
                  <span class="icon">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" />
                      <polyline points="22,6 12,13 2,6" />
                    </svg>
                  </span>
                  <span>{taskCategory}</span>
                  {!isReadOnly && <span class="chevron">⌵</span>}
                </div>

                {!isReadOnly && showCategoryMenu && (
                  <div class="nui-category-dropdown">
                    {['收件匣', '今天', '即將到來', '工作', '生活', '已封存'].map((cat) => (
                      <div
                        key={cat}
                        class={`dropdown-item ${taskCategory === cat ? 'selected' : ''}`}
                        onClick={() => handleSelectCategory(cat)}
                      >
                        {cat}
                      </div>
                    ))}
                  </div>
                )}

                <div
                  class={`meta-tag ${taskSchedule ? 'active' : ''}`}
                  onClick={isReadOnly ? undefined : () => handleQuickSchedule()}
                  title={isReadOnly ? undefined : "設定排程"}
                >
                  <span class="icon">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                      <line x1="16" y1="2" x2="16" y2="6" />
                      <line x1="8" y1="2" x2="8" y2="6" />
                      <line x1="3" y1="10" x2="21" y2="10" />
                    </svg>
                  </span>
                  <span>{taskSchedule || '排程'}</span>
                </div>

                <div
                  class={`meta-tag ${taskFlag ? 'active-flag' : ''}`}
                  onClick={isReadOnly ? undefined : handleToggleFlag}
                  title={isReadOnly ? undefined : "優先級旗標"}
                >
                  <span class="icon">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
                      <line x1="4" y1="22" x2="4" y2="15" />
                    </svg>
                  </span>
                </div>
              </div>
            )}


            {/* 各段落區塊清單 (支援 Markdown 貼上、滑鼠跨區塊拖選、空白處 Lasso 框選與複製) */}
            <div
              ref={blocksContainerRef}
              class="nraft-editor__blocks"
              onPaste={handlePaste}
              onCompositionStart={handleBlocksCompositionStart}
              onCompositionEnd={handleBlocksCompositionEnd}
              onDragOver={(e) => {
                if (isReadOnly || previewSnapshot.value) return;
                if (hasExternalDraggedFiles(e as unknown as DragEvent)) {
                  e.preventDefault();
                  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
                  return;
                }
                if (e.target !== blocksContainerRef.current) return;
                const fromIdx = resolveDragFromIndex(e as unknown as DragEvent);
                if (fromIdx === null) return;
                e.preventDefault();
                if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
                const target = resolveBlocksGapDropTarget(e as unknown as DragEvent);
                if (target) commitDropIndicator(target);
              }}
              onDrop={(e) => {
                if (isReadOnly || previewSnapshot.value) return;
                const droppedImages = extractDroppedImageFiles(e as unknown as DragEvent);
                if (droppedImages.length > 0) {
                  e.preventDefault();
                  e.stopPropagation();
                  clearDragState();
                  void insertImageFilesAsBlocks(droppedImages);
                  return;
                }
                if (e.target !== blocksContainerRef.current) return;
                e.preventDefault();
                const fromIdx = resolveDragFromIndex(e as unknown as DragEvent);
                if (fromIdx !== null) {
                  const target = dropIndicatorRef.current || resolveBlocksGapDropTarget(e as unknown as DragEvent);
                  if (target) handleDropBlock(fromIdx, target.index, target.position);
                }
                clearDragState();
              }}
              onMouseMove={(e) => {
                if (previewSnapshot.value || !blocksContainerRef.current) return;
                if (lassoBox) {
                  // 統一由 window mousemove 處理框選；此處僅於極少數未冒泡至 window 的事件作為同步兜底
                  if (e.bubbles) return;
                  const nextBox = { ...lassoBox, currentX: e.clientX, currentY: e.clientY };
                  lassoBoxRef.current = nextBox;
                  setLassoBox(nextBox);
                  const dist = Math.hypot(e.clientX - lassoBox.startX, e.clientY - lassoBox.startY);
                  if (dist >= 3) {
                    didDragLassoRef.current = true;
                  }
                  const boxLeft = Math.min(nextBox.startX, nextBox.currentX);
                  const boxTop = Math.min(nextBox.startY, nextBox.currentY);
                  const boxRight = Math.max(nextBox.startX, nextBox.currentX);
                  const boxBottom = Math.max(nextBox.startY, nextBox.currentY);

                  const rows = blocksContainerRef.current.querySelectorAll('.nraft-block-row');
                  const intersected = new Set<number>();
                  rows.forEach((row, i) => {
                    const rRect = row.getBoundingClientRect();
                    if (
                      rRect.height > 0 &&
                      boxRight >= rRect.left &&
                      boxLeft <= rRect.right &&
                      boxBottom >= rRect.top &&
                      boxTop <= rRect.bottom
                    ) {
                      const blockIdxAttr = row.getAttribute('data-block-index');
                      const parsedIdx = blockIdxAttr !== null ? parseInt(blockIdxAttr, 10) : i;
                      if (!isNaN(parsedIdx)) intersected.add(parsedIdx);
                    }
                  });
                  setSelectedBlockIndices(intersected);
                  return;
                }

                // 在區塊內按住左鍵垂直跨越進入相鄰其他區塊時（含經由 8px 間距縫隙），升級為跨區塊多選
                if (
                  (e.buttons === 1 || isDraggingBlocksRef.current) &&
                  dragStartIdxRef.current !== null &&
                  draggedBlockIdxRef.current === null
                ) {
                  const rows = Array.from(blocksContainerRef.current.querySelectorAll('.nraft-block-row')) as HTMLElement[];
                  let hitIdx: number | null = null;
                  for (const row of rows) {
                    const rRect = row.getBoundingClientRect();
                    if (rRect.height > 0 && e.clientY >= rRect.top && e.clientY <= rRect.bottom) {
                      const attr = row.getAttribute('data-block-index');
                      const parsed = attr !== null ? parseInt(attr, 10) : -1;
                      if (!isNaN(parsed) && parsed >= 0) {
                        hitIdx = parsed;
                        break;
                      }
                    }
                  }
                  if (hitIdx !== null && hitIdx !== dragStartIdxRef.current) {
                    isDraggingBlocksRef.current = true;
                    window.getSelection()?.removeAllRanges();
                    (window.document.activeElement as HTMLElement)?.blur();
                    const start = Math.min(dragStartIdxRef.current, hitIdx);
                    const end = Math.max(dragStartIdxRef.current, hitIdx);
                    const nextSelected = new Set<number>();
                    for (let i = start; i <= end; i++) nextSelected.add(i);
                    setSelectedBlockIndices(nextSelected);
                  }
                }
              }}
            >
              {lassoBox && (
                <div
                  class="nraft-lasso-box"
                  style={{
                    position: 'fixed',
                    left: `${Math.min(lassoBox.startX, lassoBox.currentX)}px`,
                    top: `${Math.min(lassoBox.startY, lassoBox.currentY)}px`,
                    width: `${Math.abs(lassoBox.currentX - lassoBox.startX)}px`,
                    height: `${Math.abs(lassoBox.currentY - lassoBox.startY)}px`,
                  }}
                />
              )}
              {(() => {
                const renderBlockCell = (
                  blk: Block,
                  idx: number,
                  inCardRow: boolean,
                  isMultiCardRow: boolean
                ) => {
                  const isSelected = idx === currentSelectedBlockIdx;
                  const isMultiSelected = selectedBlockIndices.has(idx);
                  const bgColor = blk.meta?.bgColor;
                  const isFocus = blk.meta?.decoration === 'focus';
                  const isSubpageCard = blk.type === 'card' || blk.type === 'page';
                  const isCard = !isSubpageCard && blk.meta?.group === 'card';
                  const isDragging = draggedBlockIdx === idx;
                  const showCellDropLine =
                    dropIndicator?.index === idx &&
                    (!inCardRow || dropIndicator.position === 'left' || dropIndicator.position === 'right');

                  return (
                    <div
                      key={blk.id}
                      id={`block-${blk.id}`}
                      data-block-index={idx}
                      draggable={!isReadOnly && isMultiSelected && blk.type !== 'page_break'}
                      class={`nraft-block-row ${blk.type === 'page_break' ? 'nraft-block-row--page-break' : ''} ${isSelected ? 'nraft-block-row--active' : ''} ${jumpHighlightBlockId === blk.id ? 'nraft-block-row--jump-highlight' : ''} ${openCommentBlockId === blk.id ? 'nraft-block-row--comment-open' : ''} ${isMultiSelected ? 'nraft-block-row--multi-selected' : ''} ${isFocus ? 'nraft-block-row--focus' : ''} ${isSubpageCard ? 'nraft-block-row--subpage-card' : ''} ${isCard ? 'nraft-block-row--card' : ''} ${isDragging ? 'nraft-block-row--dragging' : ''}`}
                      style={{
                        position: 'relative',
                        ...(bgColor ? { backgroundColor: bgColor, borderRadius: '8px', padding: '4px 8px' } : {}),
                      }}
                      onDragStart={(e) => {
                        if (isReadOnly || !isMultiSelected) return;
                        e.stopPropagation();
                        draggedBlockIdxRef.current = idx;
                        setDraggedBlockIdx(idx);
                        e.dataTransfer?.setData('text/plain', String(idx));
                        if (e.dataTransfer) {
                          e.dataTransfer.effectAllowed = 'move';
                          if (typeof e.dataTransfer.setDragImage === 'function') {
                            e.dataTransfer.setDragImage(e.currentTarget as HTMLElement, 24, 16);
                          }
                        }
                      }}
                      onDragEnd={() => {
                        if (isMultiSelected) clearDragState();
                      }}
                      onDragOver={(e) => {
                        if (isReadOnly) return;
                        if (hasExternalDraggedFiles(e as unknown as DragEvent)) {
                          e.preventDefault();
                          e.stopPropagation();
                          if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
                          return;
                        }
                        const fromIdx = resolveDragFromIndex(e as unknown as DragEvent);
                        if (fromIdx === null) return;
                        e.preventDefault();
                        e.stopPropagation();
                        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
                        const rowContainerEl = inCardRow ? (e.currentTarget as HTMLElement).parentElement : null;
                        const target = computeCellDropTarget(
                          e as unknown as DragEvent,
                          e.currentTarget as HTMLElement,
                          idx,
                          inCardRow,
                          rowContainerEl
                        );
                        commitDropIndicator(target);
                      }}
                      onDragLeave={(e) => {
                        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                        if (e.clientX < rect.left || e.clientX >= rect.right || e.clientY < rect.top || e.clientY >= rect.bottom) {
                          if (dropIndicator?.index === idx && (!isMultiCardRow || dropIndicator.position === 'left' || dropIndicator.position === 'right')) {
                            commitDropIndicator(null);
                          }
                        }
                      }}
                      onDrop={(e) => {
                        if (isReadOnly) return;
                        const droppedImages = extractDroppedImageFiles(e as unknown as DragEvent);
                        if (droppedImages.length > 0) {
                          e.preventDefault();
                          e.stopPropagation();
                          clearDragState();
                          void insertImageFilesAsBlocks(droppedImages, idx);
                          return;
                        }
                        e.preventDefault();
                        e.stopPropagation();
                        const fromIdx = resolveDragFromIndex(e as unknown as DragEvent);
                        if (fromIdx !== null) {
                          const rowContainerEl = inCardRow ? (e.currentTarget as HTMLElement).parentElement : null;
                          const computed =
                            (dropIndicatorRef.current?.index === idx ? dropIndicatorRef.current : null) ||
                            (dropIndicator?.index === idx ? dropIndicator : null) ||
                            computeCellDropTarget(
                              e as unknown as DragEvent,
                              e.currentTarget as HTMLElement,
                              idx,
                              inCardRow,
                              rowContainerEl
                            );
                          if (computed) {
                            handleDropBlock(fromIdx, computed.index, computed.position);
                          }
                        }
                        clearDragState();
                      }}
                      onMouseDown={(e) => {
                        if (previewSnapshot.value) return;
                        // 右鍵開啟選單時，若點擊在已多選的區塊上，保留多選範圍不清空
                        if (e.button === 2 && selectedBlockIndices.has(idx)) {
                          return;
                        }
                        const targetEl = e.target as HTMLElement | null;
                        const insideCollection = Boolean(
                          targetEl?.closest('.nui-kanban-block, .nraft-block-item__table-wrap')
                        );
                        if (e.shiftKey) {
                          e.preventDefault();
                          window.getSelection()?.removeAllRanges();
                          (window.document.activeElement as HTMLElement)?.blur();
                          const start = Math.min(currentSelectedBlockIdx, idx);
                          const end = Math.max(currentSelectedBlockIdx, idx);
                          const newSelected = new Set<number>();
                          for (let i = start; i <= end; i++) newSelected.add(i);
                          setSelectedBlockIndices(newSelected);
                          return;
                        }
                        if (blk.type === 'page_break') {
                          // 分頁間隔區塊不啟動普通文字行拖曳，交由外層畫布 Lasso 框選與點擊選取邏輯處理
                          dragStartIdxRef.current = null;
                          isDraggingBlocksRef.current = false;
                          window.getSelection()?.removeAllRanges();
                          (window.document.activeElement as HTMLElement)?.blur();
                          activeSelectionBlockIdxRef.current = idx;
                          setCurrentSelectedBlockIdx(idx);
                          activeBlockIndex.value = idx;
                          return;
                        }
                        dragStartIdxRef.current = insideCollection ? null : idx;
                        isDraggingBlocksRef.current = false;
                        if (!previewSnapshot.value) {
                          if (selectedBlockIndices.size > 0 && (insideCollection || !selectedBlockIndices.has(idx))) {
                            setSelectedBlockIndices(new Set());
                          }
                          activeSelectionBlockIdxRef.current = idx;
                          setCurrentSelectedBlockIdx(idx);
                          activeBlockIndex.value = idx;
                          if (blk.type === 'image') {
                            openImageFormatInspector();
                          }
                        }
                      }}
                      onMouseEnter={(e) => {
                        if (previewSnapshot.value) return;
                        // 滑鼠按住左鍵跨越進入其他 block 時，自動升級為跨區塊多選 (Nraft.do 規格)
                        if (e.buttons === 1 && dragStartIdxRef.current !== null && dragStartIdxRef.current !== idx) {
                          isDraggingBlocksRef.current = true;
                          window.getSelection()?.removeAllRanges();
                          (window.document.activeElement as HTMLElement)?.blur();
                          const start = Math.min(dragStartIdxRef.current, idx);
                          const end = Math.max(dragStartIdxRef.current, idx);
                          const newSelected = new Set<number>();
                          for (let i = start; i <= end; i++) newSelected.add(i);
                          setSelectedBlockIndices(newSelected);
                        }
                      }}
                      onClick={(e) => {
                        if (previewSnapshot.value) return;
                        if (isDraggingBlocksRef.current || didDragLassoRef.current) return;
                        if (e.shiftKey) {
                          // Shift + 點擊：連續跨區塊範圍選取
                          window.getSelection()?.removeAllRanges();
                          (window.document.activeElement as HTMLElement)?.blur();
                          const start = Math.min(currentSelectedBlockIdx, idx);
                          const end = Math.max(currentSelectedBlockIdx, idx);
                          const newSelected = new Set<number>();
                          for (let i = start; i <= end; i++) {
                            newSelected.add(i);
                          }
                          setSelectedBlockIndices(newSelected);
                        } else if (blk.type === 'page_break') {
                          // 單擊看不見的分頁間隔區塊亦直接選中高亮，便於按 Delete / Backspace 移除合併
                          e.stopPropagation();
                          window.getSelection()?.removeAllRanges();
                          (window.document.activeElement as HTMLElement)?.blur();
                          setSelectedBlockIndices(new Set([idx]));
                          activeSelectionBlockIdxRef.current = idx;
                          setCurrentSelectedBlockIdx(idx);
                          activeBlockIndex.value = idx;
                        } else {
                          if (selectedBlockIndices.size > 0) {
                            setSelectedBlockIndices(new Set());
                          }
                          activeSelectionBlockIdxRef.current = idx;
                          setCurrentSelectedBlockIdx(idx);
                          activeBlockIndex.value = idx;
                          if (blk.type === 'card' || blk.type === 'page') {
                            setInspectorTab('style');
                          } else if (blk.type === 'image') {
                            openImageFormatInspector();
                          }
                        }
                      }}
                    >
                      {showCellDropLine && dropIndicator && (
                        <div class={`nui-drop-indicator nui-drop-indicator--${dropIndicator.position}`} />
                      )}
                      <BlockItem
                        block={blk}
                        index={idx}
                        orderedLabel={orderedListMarkers.get(idx)?.label}
                        readOnly={isReadOnly}
                        dividerStyle={dividerStyle}
                        showPlaceholder={idx === 0 && isPureBlank && !isReadOnly}
                        onUpdate={stableOnUpdate}
                        onEnter={stableOnEnter}
                        onBackspace={stableOnBackspace}
                        onDeleteBlock={stableOnDeleteBlock}
                        onIndent={stableOnIndent}
                        onFocusBlock={stableOnFocusBlock}
                        onKeyUp={stableOnKeyUp}
                        onDocLinkClick={stableOnDocLinkClick}
                        onDrillDown={stableOnDrillDown}
                        onConvertTodoToDetailPage={stableOnConvertTodoToDetailPage}
                        onSelectAll={stableOnSelectAll}
                        onInsertBlockBelow={stableOnInsertBlockBelow}
                        onInsertKanbanBlockBelow={stableOnInsertKanbanBlockBelow}
                        onFocusSelect={stableOnFocusSelect}
                        onSelectBlock={stableOnSelectBlock}
                        isMultiSelected={isMultiSelected}
                        onOpenContextMenu={stableOnOpenContextMenu}
                        onDragStart={stableOnDragStart}
                        onDragEnd={stableOnDragEnd}
                        onOpenImageLightbox={stableOnOpenImageLightbox}
                        isLinkMenuOpen={linkBlockMenu?.blockId === blk.id}
                        onOpenLinkMenu={stableOnOpenLinkMenu}
                        docId={document.id}
                        canSocialInteract={canSocialInteract}
                        isGuest={isGuestViewer}
                        isCommentPopoverOpen={openCommentBlockId === blk.id}
                        onOpenCommentPopover={stableOnOpenCommentPopover}
                        onCloseCommentPopover={stableOnCloseCommentPopover}
                        onToggleLinkReaction={stableOnToggleLinkReaction}
                        onAddLinkComment={stableOnAddLinkComment}
                        onRemoveBlockComment={stableOnRemoveBlockComment}
                        onResolveBlockComments={stableOnResolveBlockComments}
                        onReopenBlockComment={stableOnReopenBlockComment}
                        onDeleteBlockCommentThread={stableOnDeleteBlockCommentThread}
                        onClearBlockReminder={stableOnClearBlockReminder}
                        activeMarkPlugins={activeMarkPlugins}
                        onTogglePluginMark={stableOnTogglePluginMark}
                      />
                    </div>
                  );
                };

                return renderUnits.map((unit) => {
                  if (unit.kind === 'block') {
                    return renderBlockCell(unit.block, unit.index, false, false);
                  }

                  const colCount = unit.items.length;
                  const isMulti = colCount > 1;
                  const firstItemIdx = unit.items[0].index;
                  const lastItemIdx = unit.items[colCount - 1].index;
                  const rowKey = unit.rowGroupId ? `card-row-${unit.rowGroupId}` : `card-row-single-${unit.items[0].block.id}`;
                  const rowIndicatorMatches =
                    dropIndicator &&
                    (dropIndicator.position === 'before' || dropIndicator.position === 'after') &&
                    unit.items.some((it) => it.index === dropIndicator.index);

                  // 處理游標落於並排卡片間縫隙 (gap) 的 fallback 判定
                  const resolveGapDropTarget = (
                    e: DragEvent,
                    rowEl: HTMLElement
                  ): { index: number; position: BlockDropPosition } | null => {
                    const rowRect = rowEl.getBoundingClientRect();
                    const fromIdx = resolveDragFromIndex(e);
                    const rowCells = Array.from(rowEl.querySelectorAll(':scope > .nraft-block-row')) as HTMLElement[];
                    const relY = rowRect.height > 0 ? (e.clientY - rowRect.top) / rowRect.height : 0.5;

                    if (relY < 0.22 || relY > 0.78 || fromIdx === null || !canDropCardBeside(displayBlocks, fromIdx, firstItemIdx)) {
                      const midY = rowRect.height > 0 ? rowRect.top + rowRect.height / 2 : rowRect.top + 20;
                      return { index: firstItemIdx, position: e.clientY < midY ? 'before' : 'after' };
                    }

                    for (let k = 0; k < rowCells.length - 1; k++) {
                      const leftRect = rowCells[k].getBoundingClientRect();
                      const rightRect = rowCells[k + 1].getBoundingClientRect();
                      if (e.clientX >= leftRect.right - 2 && e.clientX <= rightRect.left + 2) {
                        const targetIdx = unit.items[k].index;
                        if (fromIdx === targetIdx || fromIdx === unit.items[k + 1].index) return null;
                        return { index: targetIdx, position: 'right' };
                      }
                    }

                    const fallbackIdx = e.clientX <= rowRect.left + rowRect.width / 2 ? firstItemIdx : lastItemIdx;
                    if (fromIdx === fallbackIdx) return null;
                    return {
                      index: fallbackIdx,
                      position: e.clientX <= rowRect.left + rowRect.width / 2 ? 'left' : 'right',
                    };
                  };

                  return (
                    <div
                      key={rowKey}
                      class={`nui-block-card-row nui-block-card-row--cols-${colCount} ${isMulti ? 'nui-block-card-row--multi' : ''}`}
                      onDragOver={(e) => {
                        if (isReadOnly || e.target !== e.currentTarget) return;
                        if (resolveDragFromIndex(e as unknown as DragEvent) === null) return;
                        e.preventDefault();
                        e.stopPropagation();
                        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
                        const target = resolveGapDropTarget(e as unknown as DragEvent, e.currentTarget as HTMLElement);
                        commitDropIndicator(target);
                      }}
                      onDragLeave={(e) => {
                        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                        if (e.clientX < rect.left || e.clientX >= rect.right || e.clientY < rect.top || e.clientY >= rect.bottom) {
                          if (dropIndicator && unit.items.some((it) => it.index === dropIndicator.index)) {
                            commitDropIndicator(null);
                          }
                        }
                      }}
                      onDrop={(e) => {
                        if (isReadOnly || e.target !== e.currentTarget) return;
                        e.preventDefault();
                        e.stopPropagation();
                        const fromIdx = resolveDragFromIndex(e as unknown as DragEvent);
                        if (fromIdx !== null) {
                          const computed =
                            (dropIndicatorRef.current && unit.items.some((it) => it.index === dropIndicatorRef.current?.index)
                              ? dropIndicatorRef.current
                              : null) ||
                            resolveGapDropTarget(e as unknown as DragEvent, e.currentTarget as HTMLElement);
                          if (computed) {
                            handleDropBlock(fromIdx, computed.index, computed.position);
                          }
                        }
                        clearDragState();
                      }}
                    >
                      {rowIndicatorMatches && dropIndicator && (
                        <div class={`nui-drop-indicator nui-drop-indicator--row nui-drop-indicator--${dropIndicator.position}`} />
                      )}
                      {unit.items.map((item) => renderBlockCell(item.block, item.index, true, isMulti))}
                    </div>
                  );
                });
              })()}

              {/* 畫布底端點擊追加段落感應區 (保證任何表格/卡片下方均可一鍵點擊繼續打字，唯讀時隱藏) */}
              {!isReadOnly && (
                <div
                  class="nui-canvas-bottom-append-zone"
                  onClick={() => {
                    if (previewSnapshot.value || didDragLassoRef.current) return;
                    const lastBlock = blocks[blocks.length - 1];
                    if (!lastBlock || lastBlock.type !== 'paragraph' || lastBlock.content.trim() !== '') {
                      handleInsertBlockBelow(blocks.length - 1);
                    } else {
                      setCurrentSelectedBlockIdx(blocks.length - 1);
                      activeBlockIndex.value = blocks.length - 1;
                      const el = window.document.getElementById(`block-${lastBlock.id}`);
                      if (el) {
                        const editable = el.querySelector('[contenteditable="true"]') as HTMLElement;
                        if (editable) editable.focus();
                      }
                    }
                  }}
                  title="點擊此處繼續編輯"
                />
              )}
            </div>

            {/* 底部即時雙向反向連結區塊 (Backlinks - 對標 Nraft.do 雙向知識庫) */}
            {backlinks && backlinks.length > 0 && (
              <div class="nraft-backlinks">
                <div class="nraft-backlinks__header">
                  <div class="nraft-backlinks__title" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                    </svg>
                    參照此筆記的反向連結 ({backlinks.length})
                  </div>
                  <span class="nraft-backlinks__badge">雙向即時索引</span>
                </div>
                <div class="nraft-backlinks__grid">
                  {backlinks.map((bl) => (
                    <div
                      key={bl.id}
                      class="nraft-backlink-card"
                      onClick={() => onDocLinkClick(bl.id)}
                      title={`跳轉至引用筆記：${bl.title}`}
                    >
                      <div class="nraft-backlink-card__top">
                        <span class="nraft-backlink-card__icon" style={{ display: 'inline-flex', alignItems: 'center' }}>
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                            <polyline points="14 2 14 8 20 8" />
                          </svg>
                        </span>
                        <span class="nraft-backlink-card__title">{bl.title}</span>
                      </div>
                      {bl.excerpt && (
                        <div class="nraft-backlink-card__excerpt">
                          「{bl.excerpt}」
                        </div>
                      )}
                      <div class="nraft-backlink-card__footer">
                        <span>點擊前往此關聯筆記</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>


        {/* 桌面端收合左側欄時：左緣極簡細線大綱軌（Hover 展開毛玻璃目錄浮卡） */}
        {sidebarCollapsed.value && isDesktop.value && !isSharedDocView.value && minimapHeadings.length > 0 && (
          <nav
            class="nraft-outline-minimap-rail"
            data-testid="editor-outline-minimap-rail"
            aria-label="文件章節快速導航"
          >
            <div class="nraft-outline-minimap-bars" aria-hidden="true">
              {minimapHeadings.slice(0, 24).map((item) => (
                <span
                  key={`bar-${item.id}`}
                  class={`nraft-outline-minimap-bar nraft-outline-minimap-bar--h${item.level}`}
                />
              ))}
            </div>
            <div class="nraft-outline-minimap-popover">
              <div class="nraft-outline-minimap-header">章節導覽</div>
              <div class="nraft-outline-minimap-list">
                {minimapHeadings.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    class={`nraft-outline-minimap-item nraft-outline-minimap-item--h${item.level}`}
                    onClick={() => handleMinimapJump(item.id)}
                    title={item.text}
                  >
                    <span class="nraft-outline-minimap-item__text">{item.text}</span>
                  </button>
                ))}
              </div>
            </div>
          </nav>
        )}

        {/* 右側極簡縱向浮動工具條 (統一 16x16 單色線段 SVG，分享閱讀視圖與抽屜展開時隱藏) */}
        {!isSharedDocView.value && !isReadOnly && !isRightInspectorOpen && !isRightCommentsOpen && !showHistoryPanel.value && (
          <div class="nui-inspector-collapsed-strip">
            <button
              type="button"
              class="strip-icon-btn"
              onClick={() => openInspectorDrawer('insert')}
              title="插入區塊"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </button>
            <button
              type="button"
              class="strip-icon-btn"
              onClick={() => openInspectorDrawer('format')}
              title="文字與段落格式"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M3 18L7.5 6L12 18" />
                <line x1="4.7" y1="14" x2="10.3" y2="14" />
                <path d="M15.2 12.2c.7-.8 1.7-1.2 2.9-1.2 1.8 0 2.9 1 2.9 2.7V18" />
                <path d="M21 14.8c-1.8-.3-5.8-.1-5.8 1.8 0 1 1 1.6 2.3 1.6 1.6 0 2.9-.8 3.5-2" />
              </svg>
            </button>
            <button
              type="button"
              class="strip-icon-btn"
              onClick={() => openInspectorDrawer('style')}
              title="文檔樣式與風格"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 3a9 9 0 0 1 9 9h-9V3z" />
              </svg>
            </button>
            <button
              type="button"
              class="strip-icon-btn"
              onClick={() => openInspectorDrawer('info')}
              title="文檔資訊"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="16" x2="12" y2="12" />
                <line x1="12" y1="8" x2="12.01" y2="8" stroke-width="2.5" />
              </svg>
            </button>
            <button
              type="button"
              class="strip-icon-btn"
              data-testid="collapsed-strip-comments-btn"
              onClick={openCommentsDrawer}
              title="展開評論側邊欄"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              </svg>
            </button>
          </div>
        )}
      </div>

      {/* 右側：評論側邊欄（1:1 對齊附圖 1–3：支援「文件 / 此頁面」切換、已解決主題與未登入／僅查看回覆） */}
      {isRightCommentsOpen && (
        <CommentsSidebar
          document={{
            ...document,
            title: docTitle,
            blocks,
          }}
          allDocs={allDocs}
          readOnly={isReadOnly}
          canSocialInteract={canSocialInteract}
          isGuest={isGuestViewer}
          activeBlockId={openCommentBlockId}
          onJumpToBlock={(idx, bid) => {
            handleFocusBlock(idx, true);
            setOpenCommentBlockId(bid);
          }}
          onSelectDoc={onDocLinkClick}
          onAddComment={handleAddLinkComment}
          onResolveThread={handleResolveBlockComments}
          onReopenComment={handleReopenBlockComment}
          onDeleteThread={handleDeleteBlockCommentThread}
          onClose={() => {
            setActiveRightPanel(null);
            showFormatPanel.value = false;
          }}
        />
      )}

      {/* 右側：一體化 Nraft Inspector 抽屜面板 (完全對齊圖 1、4: 插入 / 格式 / 樣式 / 資訊，分享閱讀視圖下隱藏) */}
      {isRightInspectorOpen && (
        <InspectorPanel
          activeTab={inspectorTab}
          onTabChange={setInspectorTab}
          document={{
            ...document,
            title: docTitle,
            blocks,
            coverUrl: docCover,
            docBg,
            docCardBg,
            docTextColor,
            docFont,
            dividerStyle,
            themePreset,
            fullWidth: docFullWidth,
          }}
          currentBlock={blocks[Math.min(currentSelectedBlockIdx, Math.max(0, blocks.length - 1))]}
          onInsertItem={handleInsertItem}
          onApplyFormat={handleApplyFormat}
          onApplyInlineFormat={handleApplyInlineFormat}
          activeInlineFormats={activeInlineFormats}
          onApplyInlineTextColor={handleApplyInlineTextColor}
          activeInlineColor={activeInlineTextColor}
          onApplyFont={(font) => {
            handleApplyDocStyle({ docFont: font });
            toastMessage.value = { text: `已切換字型至 ${font}` };
          }}
          onApplyDocStyle={handleApplyDocStyle}
          onJumpToBlock={(idx) => handleFocusBlock(idx, true)}
          onRemoveComment={handleRemoveInlineComment}
          onOpenAI={toggleAIDrawer}
          onClose={() => {
            setActiveRightPanel(null);
            showFormatPanel.value = false;
          }}
        />
      )}

      {/* 全功能分享、發佈與匯出彈窗 (完全 1:1 對齊截圖 1、2、3) */}
      {(activeRightPanel === 'share' || showShareModal.value) && (
        <ShareExportModal
          document={{
            ...latestDocRef.current,
            folderId: resolveLatestFolderId(latestDocRef.current),
            title: docTitle,
            blocks,
            coverUrl: docCover,
            coverImage: docCover || document.coverImage,
            tags: docTags,
            isPublic: document.isPublic,
            publicUrl: document.publicUrl,
            publicSlug: document.publicSlug,
            collaborators: document.collaborators,
            collaborationMode: document.collaborationMode,
            ownerEmail: document.ownerEmail,
            workspaceId: document.workspaceId,
          }}
          initialTab={isSharedDocView.value ? 'export' : 'share'}
          readOnly={isReadOnly}
          onClose={() => {
            setActiveRightPanel(null);
            showShareModal.value = false;
          }}
          onDocUpdated={(updated) => {
            onSave?.({
              ...updated,
              folderId: resolveLatestFolderId(updated),
            });
          }}
          onDocUnpublished={(docId) => {
            if (latestDocRef.current?.id === docId) {
              latestDocRef.current = {
                ...latestDocRef.current,
                isPublic: false,
                publicUrl: '',
                publicSlug: '',
              };
            }
          }}
        />
      )}

      {/* 右側：版本歷史抽屜 (History Sidebar，分享閱讀視圖下隱藏) */}
      {!isSharedDocView.value && showHistoryPanel.value && (
        <HistorySidebar
          document={document}
          onRestore={handleRestoreSnapshot}
          onClose={() => (showHistoryPanel.value = false)}
        />
      )}

      {/* 導出彈窗 (Export Modal) */}
      {showExportModal.value && (
        <ExportModal
          document={{
            ...document,
            title: docTitle,
            blocks,
            coverUrl: docCover,
            coverImage: docCover || document.coverImage,
            tags: docTags,
          }}
          onClose={() => (showExportModal.value = false)}
        />
      )}

      {/* 反白文字浮動氣泡工具列 (Floating Selection Toolbar，唯讀時隱藏) */}
      {!isReadOnly && bubbleCoords && !previewSnapshot.value && (
        <BubbleToolbar
          coords={bubbleCoords}
          allDocs={allDocs.map((d) => ({ id: d.id, title: d.title }))}
          onAddComment={handleAddInlineComment}
          onRemoveComments={(commentIds) => {
            const targetIdx = activeSelectionBlockIdxRef.current;
            commentIds.forEach((cid) => handleRemoveInlineComment(targetIdx, cid));
          }}
          onInlineFormatChange={(snap) => {
            const sel = window.getSelection();
            if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
              const r = sel.getRangeAt(0);
              if (blocksContainerRef.current?.contains(r.commonAncestorContainer)) {
                lastInlineSelectionRangeRef.current = r.cloneRange();
              }
            }
            applyInlineFormatSnapshot(snap);
          }}
          initialPopover={bubbleInitialPopover}
          refreshTick={bubbleRefreshTick}
          onClose={() => {
            setBubbleCoords(null);
            setBubbleInitialPopover(null);
          }}
        />
      )}

      {/* 斜線指令選單 (Slash Menu，唯讀時隱藏) */}
      {!isReadOnly && slashState.visible && !previewSnapshot.value && (
        <SlashMenu
          coords={slashState.coords}
          query={slashState.query}
          onSelect={handleSelectSlashItem}
          onClose={() => setSlashState((s) => ({ ...s, visible: false }))}
        />
      )}

      {/* @+文字 文件連結 與 #+文字 標籤動態彈出層 (唯讀時隱藏) */}
      {!isReadOnly && mentionState.visible && !previewSnapshot.value && (
        <TagMentionPopover
          query={mentionState.query}
          triggerPrefix={mentionState.triggerPrefix}
          allDocs={allDocs}
          allTags={Array.from(
            new Set([
              ...customWorkspaceTags.value,
              ...docTags,
              ...allDocs.flatMap((d) => d.tags || []),
            ])
          )}
          coords={mentionState.coords}
          onSelectDoc={(targetDoc) => {
            const { blockIndex, triggerPrefix, query, cursorOffset } = mentionState;
            if (blockIndex === -1 || blockIndex >= blocks.length) return;
            const currentContent = blocks[blockIndex].content;
            const replaced = replaceTriggerAtCursor(
              currentContent,
              cursorOffset,
              triggerPrefix === '[[' ? /\[\[([^\[\]]*)$/ : /@([^\s@#]*)$/,
              (after) => `@[${targetDoc.title}](${targetDoc.id})${after.startsWith(' ') ? '' : ' '}`,
              `${triggerPrefix}${query}`
            );
            handleUpdateBlock(blockIndex, replaced);
            setMentionState((s) => ({ ...s, visible: false, blockIndex: -1 }));
          }}
          onCreateNewDoc={async (title) => {
            const originDocId = latestDocRef.current.id;
            const { blockIndex, triggerPrefix, query, cursorOffset } = mentionState;
            const newDoc = await onQuickCreateDoc(title);
            if (latestDocRef.current.id !== originDocId || !newDoc?.id) return;
            const latestBlocks = blocksRef.current;
            if (blockIndex === -1 || blockIndex >= latestBlocks.length) return;
            const currentContent = latestBlocks[blockIndex].content;
            const replaced = replaceTriggerAtCursor(
              currentContent,
              cursorOffset,
              triggerPrefix === '[[' ? /\[\[([^\[\]]*)$/ : /@([^\s@#]*)$/,
              (after) => `@[${newDoc.title}](${newDoc.id})${after.startsWith(' ') ? '' : ' '}`,
              `${triggerPrefix}${query}`
            );
            handleUpdateBlock(blockIndex, replaced);
            setMentionState((s) => ({ ...s, visible: false, blockIndex: -1 }));
          }}
          onSelectTag={(selectedTag) => {
            const cleanTag = selectedTag.trim().replace(/^#+/, '');
            if (!cleanTag) return;
            const { blockIndex, query, cursorOffset } = mentionState;
            if (blockIndex === -1 || blockIndex >= blocks.length) return;
            pushUndoState();
            const currentContent = blocks[blockIndex].content;
            const replaced = replaceTriggerAtCursor(
              currentContent,
              cursorOffset,
              /(^|\s)#([^\s#@]*)$/,
              (after, m) => `${m[1] || ''}#${cleanTag}${after.startsWith(' ') ? '' : ' '}`,
              `#${query}`
            );
            const updated = [...blocks];
            updated[blockIndex] = {
              ...updated[blockIndex],
              content: replaced,
            };
            blocksRef.current = updated;
            setBlocks(updated);
            triggerAutoSave(docTitleRef.current, updated);
            setMentionState((s) => ({ ...s, visible: false, blockIndex: -1 }));
            toastMessage.value = { text: `已套用標籤 #${cleanTag}` };
          }}
          onClose={() => setMentionState((s) => ({ ...s, visible: false }))}
        />
      )}

      {/* 區塊 9 項功能右鍵選單 (TRANSFER_REQUESTS #3) */}
      {blockContextMenu && !isReadOnly && (
        <BlockContextMenu
          x={blockContextMenu.x}
          y={blockContextMenu.y}
          block={blockContextMenu.block}
          index={blockContextMenu.index}
          onClose={() => setBlockContextMenu(null)}
          onOpenCardStyle={(blk, idx) => {
            setCardStyleModalTarget({ block: blk, index: idx });
          }}
          onConvertType={handleConvertBlockType}
          onConvertTodoToDetail={(idx) => {
            void handleConvertTodoToDetailPage(idx);
          }}
          onOpenTodoDetail={(subId, title) => {
            void handleDrillDown(subId, title);
          }}
          onAddComment={handleAddBlockComment}
          onAddReaction={handleAddBlockReaction}
          onSetReminder={handleSetBlockReminder}
          onInsertAbove={handleInsertBlockAbove}
          onInsertBelow={handleInsertBlockBelowFromMenu}
          onCopyLink={handleCopyBlockLink}
          onDelete={handleDeleteBlockByIndex}
          activeMarkPlugins={activeMarkPlugins}
          onTogglePluginMark={handleToggleBlockPluginMark}
        />
      )}

      {/* 網頁連結卡片完整操作選單（對標附圖 3 + 附圖 4） */}
      {linkBlockMenu && !isReadOnly && (() => {
        const liveIdx = blocks.findIndex((b) => b.id === linkBlockMenu.blockId);
        const resolvedIdx = liveIdx >= 0 ? liveIdx : linkBlockMenu.index;
        const liveBlock = blocks[resolvedIdx];
        if (!liveBlock || liveBlock.type !== 'link') return null;
        return (
          <LinkBlockMenu
            x={linkBlockMenu.x}
            y={linkBlockMenu.y}
            block={liveBlock}
            index={resolvedIdx}
            isReloading={reloadingLinkIds.has(liveBlock.id)}
            onClose={() => setLinkBlockMenu(null)}
            onChangeLayout={handleChangeLinkLayout}
            onRenameLink={handleOpenLinkRename}
            onReloadLinkInfo={handleReloadLinkInfo}
            onConvertToTextLink={handleConvertLinkToText}
            onSetReminder={handleSetLinkReminder}
            onInsertAbove={handleInsertBlockAbove}
            onInsertBelow={handleInsertBlockBelowFromMenu}
            onOpenInNewTab={handleOpenLinkInNewTab}
            onCopyUrl={handleCopyLinkUrl}
            onCopyBlockLink={handleCopyBlockLink}
            onDelete={handleDeleteBlockByIndex}
          />
        );
      })()}

      {/* 網頁連結卡片「重新命名」原生 <dialog> 彈窗（對標附圖 5） */}
      {!isReadOnly && (
        <LinkRenameModal
          open={Boolean(linkRenameTarget)}
          initialTitle={linkRenameTarget?.initialTitle || ''}
          initialDescription={linkRenameTarget?.initialDescription || ''}
          onConfirm={handleConfirmLinkRename}
          onClose={() => setLinkRenameTarget(null)}
        />
      )}

      {/* 既有卡片樣式調整彈窗 */}
      {cardStyleModalTarget && !isReadOnly && (
        <CardStyleModal
          initialTitle={cardStyleModalTarget.block.meta?.cardTitle || cardStyleModalTarget.block.content}
          initialStyle={cardStyleModalTarget.block.meta?.cardStyle || 'top-cover'}
          initialTheme={cardStyleModalTarget.block.meta?.cardTheme || 'default'}
          onApply={handleApplyCardStyle}
          onClose={() => setCardStyleModalTarget(null)}
        />
      )}

      {/* 新增卡片樣式彈窗 (從右側抽屜插入「卡片」觸發) */}
      {showNewCardModal && !isReadOnly && (
        <CardStyleModal
          initialTitle="新卡片"
          initialStyle="top-cover"
          initialTheme="default"
          onApply={handleApplyNewCardModal}
          onClose={() => setShowNewCardModal(false)}
        />
      )}

      {/* 網頁投影片簡報模式全螢幕預覽彈窗 */}
      {activeSlidesDoc.value && (
        <SlidesPresentationModal
          document={activeSlidesDoc.value}
          onClose={() => {
            activeSlidesDoc.value = null;
          }}
        />
      )}

      {/* 原生 <dialog> 全畫面黑底圖片檢視器（雙擊圖片開啟，右上角提供 × 關閉按鈕，對標 Nraft.do 圖 2） */}
      <dialog
        ref={imageLightboxDialogRef}
        class="nraft-editor-image-lightbox"
        data-testid="image-fullscreen-lightbox"
        aria-label="全畫面圖片檢視"
        {...({ closedby: 'any' } as any)}
        onClose={(e) => {
          const dlg = e.currentTarget as HTMLDialogElement;
          dlg.returnValue = '';
          setLightboxImageBlockId(null);
        }}
        onPointerDown={(e) => {
          const target = e.target as HTMLElement | null;
          lightboxBackdropPressedRef.current =
            target === e.currentTarget || Boolean(target?.classList.contains('nraft-editor-image-lightbox__stage'));
        }}
        onPointerUp={(e) => {
          const target = e.target as HTMLElement | null;
          const releasedOnBackdrop =
            target === e.currentTarget || Boolean(target?.classList.contains('nraft-editor-image-lightbox__stage'));
          if (lightboxBackdropPressedRef.current && releasedOnBackdrop) {
            closeImageLightbox();
          }
          lightboxBackdropPressedRef.current = false;
        }}
      >
        {activeLightboxImage && (
          <div class="nraft-editor-image-lightbox__stage">
            <button
              type="button"
              autoFocus
              class="nraft-editor-image-lightbox__close"
              data-testid="image-lightbox-close-btn"
              aria-label="關閉全畫面圖片檢視"
              title="關閉 (Esc)"
              onClick={closeImageLightbox}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>

            <img
              class="nraft-editor-image-lightbox__img"
              data-testid="image-lightbox-img"
              src={activeLightboxImage.content}
              alt={activeLightboxImage.meta?.alt || '筆記圖片'}
              draggable={false}
            />

            <div class="nraft-editor-image-lightbox__bar" data-testid="image-lightbox-bar">
              {lightboxImages.length > 1 && (
                <button
                  type="button"
                  class="nraft-editor-image-lightbox__bar-btn"
                  data-testid="image-lightbox-prev-btn"
                  aria-label="上一張圖片"
                  title="上一張 (←)"
                  onClick={() => stepImageLightbox(-1)}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <polyline points="15 18 9 12 15 6" />
                  </svg>
                </button>
              )}

              <span class="nraft-editor-image-lightbox__counter" data-testid="image-lightbox-counter">
                {activeLightboxIndex + 1} / {lightboxImages.length}
              </span>

              {lightboxImages.length > 1 && (
                <button
                  type="button"
                  class="nraft-editor-image-lightbox__bar-btn"
                  data-testid="image-lightbox-next-btn"
                  aria-label="下一張圖片"
                  title="下一張 (→)"
                  onClick={() => stepImageLightbox(1)}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <polyline points="9 18 15 12 9 6" />
                  </svg>
                </button>
              )}

              <span class="nraft-editor-image-lightbox__sep" aria-hidden="true" />

              <button
                type="button"
                class="nraft-editor-image-lightbox__bar-btn"
                data-testid="image-lightbox-download-btn"
                aria-label="下載圖片"
                title="下載圖片"
                onClick={handleDownloadLightboxImage}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="9.5" />
                  <polyline points="8.5 12.5 12 16 15.5 12.5" />
                  <line x1="12" y1="8" x2="12" y2="16" />
                </svg>
              </button>
            </div>
          </div>
        )}
      </dialog>
    </div>
  );
}
