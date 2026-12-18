import { h, Component } from 'preact';
import { useRef, useEffect, useLayoutEffect, useState, useCallback } from 'preact/hooks';
import { Block, BlockType } from '../../types';
import { CardBlockItem } from './CardBlockItem';
import { PageBlockItem } from './PageBlockItem';
import { TodoBlockItem } from './TodoBlockItem';
import { LinkBlockItem } from './LinkBlockItem';
import { BlockSocialFooter, BlockSocialHoverActions } from './BlockSocialFooter';
import { TableBlockItem } from './TableBlockItem';
import { KanbanBlockItem } from './KanbanBlockItem';
import { CodeBlockItem } from './CodeBlockItem';
import { AttachmentUploader, formatFileSize } from './AttachmentUploader';
import { activeView, activeFolderId, activeTag, sidebarCollapsed, isSharedDocView, toastMessage } from '../../state/ui';
import { currentWorkspaceId, token } from '../../state/auth';
import { currentDocRole } from '../../state/docs';
import { getAllCatalogPlugins, installedPlugins, isPluginActive } from '../../state/plugins';
import { ApiService } from '../../services/api';
import { isSafeMediaUrl, renderInlineMarkdown, serializeDomToMarkdown } from '../../utils/inlineMarkdown';
import { processEditorImageFile } from '../../utils/aiImageHelper';
import { CloseIcon, DownloadIcon, SparklesIcon } from '../Common/LineIcons';

interface BlockItemProps {
  block: Block;
  index: number;
  orderedLabel?: string;
  readOnly?: boolean;
  showPlaceholder?: boolean;
  dividerStyle?: 'line' | 'pattern' | 'wave';
  onUpdate: (index: number, content: string, meta?: any, newType?: BlockType) => void;
  onEnter: (
    index: number,
    splitContent?: { before: string; after: string },
    inheritType?: BlockType
  ) => void;
  onBackspace: (index: number) => void;
  onDeleteBlock?: (index: number) => void;
  onIndent?: (index: number, delta: number) => void;
  onFocusBlock?: (index: number, atEnd?: boolean) => void;
  onKeyUp: (e: KeyboardEvent, index: number) => void;
  onDocLinkClick: (docId: string) => void;
  onDrillDown: (subDocId: string, title: string) => void;
  onConvertTodoToDetailPage?: (index: number) => Promise<void> | void;
  onSelectAll?: () => void;
  onInsertBlockBelow?: (index: number) => void;
  onInsertKanbanBlockBelow?: (index: number, kanbanBlock: Block) => void;
  onFocusSelect?: (index: number) => void;
  onSelectBlock?: (index: number, shiftKey?: boolean) => void;
  isMultiSelected?: boolean;
  onOpenContextMenu?: (e: MouseEvent, block: Block, index: number) => void;
  onDragStart?: (e: DragEvent, index: number) => void;
  onDragEnd?: (e: DragEvent) => void;
  onOpenImageLightbox?: (blockId: string) => void;
  isLinkMenuOpen?: boolean;
  onOpenLinkMenu?: (anchor: { x: number; y: number }, block: Block, index: number) => void;
  docId?: string;
  canSocialInteract?: boolean;
  isGuest?: boolean;
  isCommentPopoverOpen?: boolean;
  onOpenCommentPopover?: (blockId: string) => void;
  onCloseCommentPopover?: () => void;
  onToggleLinkReaction?: (index: number, emoji: string) => void;
  onAddLinkComment?: (index: number, commentText: string) => void;
  onRemoveBlockComment?: (index: number, commentId: string) => void;
  onResolveBlockComments?: (index: number) => void;
  onReopenBlockComment?: (index: number, commentId: string) => void;
  onDeleteBlockCommentThread?: (index: number) => void;
  onClearBlockReminder?: (index: number) => void;
  activeMarkPlugins?: Array<{ id: string; name: string; label: string }>;
  onTogglePluginMark?: (blockId: string, pluginId: string) => void;
}

/**
 * 精確計算游標在 contentEditable 容器內相對於全文的純文字字元偏移量
 * 使用 Range 複製與原生 toString() 遍歷，解決 anchorOffset 僅為局部子節點偏移之錯位問題
 */
function getCaretCharacterOffsetWithin(element: HTMLElement): number {
  let caretOffset = 0;
  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0) {
    const range = sel.getRangeAt(0);
    if (element.contains(range.startContainer)) {
      const preCaretRange = range.cloneRange();
      preCaretRange.selectNodeContents(element);
      preCaretRange.setEnd(range.endContainer, range.endOffset);
      caretOffset = preCaretRange.toString().length;
    }
  }
  return caretOffset;
}

function isBlockDomEmpty(container: HTMLElement | null, block: Block): boolean {
  if ((block.content || '').trim() !== '') return false;
  if (!container) return true;
  const cleanedText = (container.textContent || '').replace(/[\r\n\u200b\u00a0]/g, '').trim();
  return cleanedText === '';
}

/**
 * 精準判定游標是否處於 contentEditable 容器最開頭 (免疫 HTML 標籤與文字節點偏移錯位)
 */
function isCursorAtBlockStart(container: HTMLElement | null): boolean {
  if (!container) return false;
  const sel = window.getSelection();
  // 選區不存在、無範圍、或存在反白選取文字時，絕非單純游標開頭
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;
  // 游標不在當前區塊容器內
  if (!container.contains(sel.anchorNode)) return false;

  // 若容器純文字為空，視為處於開頭
  if (!container.textContent || container.textContent === '') return true;

  try {
    const range = sel.getRangeAt(0);
    const preRange = range.cloneRange();
    preRange.selectNodeContents(container);
    preRange.setEnd(range.startContainer, range.startOffset);
    return preRange.toString().length === 0;
  } catch {
    return sel.anchorOffset === 0;
  }
}

/**
 * 判定游標是否處於區塊容器的首行 (相容單行開頭、多行首行與原生 Rect 計算)
 */
function isCursorOnFirstLine(container: HTMLElement | null): boolean {
  if (!container) return false;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;
  if (!container.contains(sel.anchorNode)) return false;

  const text = container.innerText || '';
  if (!text || text === '') return true;

  const offset = getCaretCharacterOffsetWithin(container);
  if (offset === 0 || sel.anchorOffset === 0) return true;

  const firstNewline = text.indexOf('\n');
  if (firstNewline !== -1 && offset <= firstNewline) {
    return true;
  }

  try {
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    if (rect.height > 0 && containerRect.height > 0) {
      if (rect.top - containerRect.top <= 28) {
        return true;
      }
    }
  } catch {
    // ignore
  }

  return false;
}

/**
 * 判定游標是否處於區塊容器的尾行 (相容單行結尾、多行尾行與原生 Rect 計算)
 */
function isCursorOnLastLine(container: HTMLElement | null): boolean {
  if (!container) return false;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;
  if (!container.contains(sel.anchorNode)) return false;

  const text = container.innerText || '';
  if (!text || text === '') return true;

  const offset = getCaretCharacterOffsetWithin(container);
  if (offset >= text.length || sel.anchorOffset >= text.length) return true;

  const lastNewline = text.lastIndexOf('\n');
  if (lastNewline !== -1 && offset > lastNewline) {
    return true;
  }

  try {
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    if (rect.height > 0 && containerRect.height > 0) {
      if (containerRect.bottom - rect.bottom <= 28) {
        return true;
      }
    }
  } catch {
    // ignore
  }

  return false;
}

// === F1: Markdown 行首自動轉換規則清單 ===
interface MarkdownRule {
  regex: RegExp;
  type: BlockType;
  getMeta: (match: RegExpExecArray, currentMeta?: any) => any;
}

const MARKDOWN_RULES: MarkdownRule[] = [
  // 1. 標題 H1, H2, H3 (支援半形 # 與全形 ＃)
  {
    regex: /^(#{1,3}|＃{1,3})\s(.*)$/s,
    type: 'heading',
    getMeta: (m, meta) => ({ ...meta, level: m[1].length }),
  },
  // 2. 有序清單 (1. 或數字+點)
  {
    regex: /^(\d+)\.\s(.*)$/s,
    type: 'list',
    getMeta: (m, meta) => ({ ...meta, ordered: true, orderIndex: parseInt(m[1], 10) || 1 }),
  },
  // 3. 無序清單 (- 或 *)
  {
    regex: /^[-*]\s(.*)$/s,
    type: 'list',
    getMeta: (_m, meta) => ({ ...meta, ordered: false }),
  },
  // 4. 待辦事項 ([] 或 [ ] 或 【】)
  {
    regex: /^(?:\[\]|\[ \]|【】)\s(.*)$/s,
    type: 'todo',
    getMeta: (_m, meta) => ({ ...meta, checked: false }),
  },
  // 5. 引用 (>)
  {
    regex: /^>\s(.*)$/s,
    type: 'quote',
    getMeta: (_m, meta) => meta,
  },
  // 6. 代碼塊 (``` 後接空格或換行或行末)
  {
    regex: /^```(?:\s|\n)?(.*)$/s,
    type: 'code',
    getMeta: (_m, meta) => meta,
  },
  // 7. 分隔線 (--- 後接空格或換行或行末)
  {
    regex: /^---(?:\s|\n)?(.*)$/s,
    type: 'divider',
    getMeta: (_m, meta) => meta,
  },
  // 8. 折疊清單 (>> 或 ▶ 後接空格)
  {
    regex: /^(?:>>|▶)\s(.*)$/s,
    type: 'toggle',
    getMeta: (_m, meta) => ({ ...meta, collapsed: false }),
  },
  // 9. 醒目提示 (::: 或 💡 後接空格)
  {
    regex: /^(?::::|💡)\s(.*)$/s,
    type: 'callout',
    getMeta: (_m, meta) => ({ ...meta, icon: '💡', calloutBg: 'sky' }),
  },
];

const DEFAULT_MATH_CONTENT = 'f(x) = \\int_{-\\infty}^\\infty \\hat f(\\xi)\\,e^{2 \\pi i \\xi x}\\,d\\xi';

/**
 * 依據純文字字元偏移量精準恢復游標位置，避免重設 innerHTML 後游標歸零或跳尾
 */
function restoreCaretAtCharOffset(el: HTMLElement, targetOffset: number): void {
  try {
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    if (targetOffset <= 0) {
      range.selectNodeContents(el);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    }
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
    let currentOffset = 0;
    let node: Text | null = null;
    while ((node = walker.nextNode() as Text | null)) {
      const len = node.nodeValue?.length || 0;
      if (currentOffset + len >= targetOffset) {
        range.setStart(node, Math.min(targetOffset - currentOffset, len));
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
        return;
      }
      currentOffset += len;
    }
    range.selectNodeContents(el);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  } catch {
    // 容錯防護
  }
}

/**
 * 檢查 contentEditable 內是否真的存在「尚未渲染成晶片節點」的原始提及或標籤語法
 * （避免已渲染晶片後在後方打字時誤判觸發 innerHTML 覆寫）
 */
function hasUnrenderedStructuredChipInDom(el: HTMLElement, content: string): boolean {
  if (!content) return false;
  const mayHaveMention = /@\[.*?\]\([a-zA-Z0-9_\-]+\)/.test(content) || /\[\[.*?\|[a-zA-Z0-9_\-]+\]\]/.test(content);
  const mayHaveTrailingTag = /(?:^|\s)#[^\s#@<>"'&]+\s$/.test(content);
  if (!mayHaveMention && !mayHaveTrailingTag) return false;

  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
  let node: Text | null = null;
  while ((node = walker.nextNode() as Text | null)) {
    const parent = node.parentElement;
    if (parent?.closest('.nraft-mention-chip, .nraft-tag-chip, .nraft-inline-code, .nraft-inline-tex')) {
      continue;
    }
    const txt = (node.nodeValue || '').replace(/\u00a0/g, ' ');
    if (mayHaveMention && (/@\[.*?\]\([a-zA-Z0-9_\-]+\)/.test(txt) || /\[\[.*?\|[a-zA-Z0-9_\-]+\]\]/.test(txt))) {
      return true;
    }
    if (mayHaveTrailingTag && /(?:^|\s)#[^\s#@<>"'&]+\s$/.test(txt)) {
      return true;
    }
  }
  return false;
}

function BlockItemImpl({
  block,
  index,
  orderedLabel,
  readOnly: rawReadOnly = false,
  showPlaceholder = false,
  dividerStyle = 'line',
  onUpdate,
  onEnter,
  onBackspace,
  onDeleteBlock,
  onIndent,
  onFocusBlock,
  onKeyUp,
  onDocLinkClick,
  onDrillDown,
  onConvertTodoToDetailPage,
  onSelectAll,
  onInsertBlockBelow,
  onInsertKanbanBlockBelow,
  onFocusSelect,
  onSelectBlock,
  isMultiSelected = false,
  onOpenContextMenu,
  onDragStart,
  onDragEnd,
  onOpenImageLightbox,
  isLinkMenuOpen = false,
  onOpenLinkMenu,
  docId,
  canSocialInteract,
  isGuest = false,
  isCommentPopoverOpen = false,
  onOpenCommentPopover,
  onCloseCommentPopover,
  onToggleLinkReaction,
  onAddLinkComment,
  onRemoveBlockComment,
  onResolveBlockComments,
  onReopenBlockComment,
  onDeleteBlockCommentThread,
  onClearBlockReminder,
  activeMarkPlugins,
  onTogglePluginMark,
}: BlockItemProps) {
  const readOnly =
    rawReadOnly ||
    (isSharedDocView.value && (!token.value || (currentDocRole.value !== 'owner' && currentDocRole.value !== 'editor')));
  const allowSocial = canSocialInteract !== undefined ? canSocialInteract : !readOnly;

  const doDeleteBlock = onDeleteBlock || onBackspace;
  const [showHandleMenu, setShowHandleMenu] = useState(false);
  const [showCalloutPicker, setShowCalloutPicker] = useState(false);
  const [imageLoadError, setImageLoadError] = useState(false);
  const [isLocalImageProcessing, setIsLocalImageProcessing] = useState(false);
  const imageFileInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    setImageLoadError(false);
  }, [block.content]);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const lastMountedContentElRef = useRef<HTMLDivElement | null>(null);
  const subpageWrapperRef = useRef<HTMLDivElement | null>(null);
  const isComposingRef = useRef(false);
  const lastCompositionEndTimeRef = useRef(0);
  const lastCompositionEndEventTsRef = useRef<number | null>(null);
  const pendingCursorRestoreRef = useRef<number | null>(null);
  const lastCmdATimeRef = useRef<number>(0);
  const lastLocalContentRef = useRef<string>(block.content || '');
  const lastEmittedContentRef = useRef<string>(block.content || '');
  const blockContentRef = useRef<string>(block.content || '');
  blockContentRef.current = block.content || '';
  const blockTypeRef = useRef<BlockType>(block.type);
  blockTypeRef.current = block.type;

  // 格式化區塊中的行內 Markdown（包含粗體、斜體、代碼、刪除線、高亮、超連結、@文件與 #標籤）
  const formatParagraphContent = (text: string) => renderInlineMarkdown(text);
  const isRichInlineType = (t: BlockType | string) =>
    t === 'heading' ||
    t === 'paragraph' ||
    t === 'list' ||
    t === 'todo' ||
    t === 'quote' ||
    t === 'toggle' ||
    t === 'callout';

  // Unmanaged DOM 掛載初始化：只在掛載全新 DOM 節點（初次掛載或切換區塊型別）時同步寫入初始 HTML/文字，
  // 徹底移除 JSX dangerouslySetInnerHTML，避免每次按鍵重繪將游標重置回開頭與中斷 IME 組字！
  const attachContentRef = useCallback((el: HTMLDivElement | null) => {
    contentRef.current = el;
    if (el && el !== lastMountedContentElRef.current) {
      lastMountedContentElRef.current = el;
      const initialContent = blockContentRef.current;
      const curType = blockTypeRef.current;
      if (isRichInlineType(curType)) {
        el.innerHTML = formatParagraphContent(initialContent);
      } else if (curType === 'math') {
        el.textContent = initialContent || DEFAULT_MATH_CONTENT;
      }
      lastLocalContentRef.current = initialContent;
      lastEmittedContentRef.current = initialContent;
    }
  }, []);

  // 外部 props 變更同步（Undo/Redo、Slash/Mention 替換、格式面板、尋找取代、協作更新或失焦同步）：
  // 正在聚焦輸入或 IME 組字中時絕不覆寫 DOM，100% 保持原生游標與輸入順序！
  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el || isComposingRef.current) return;

    const targetContent = block.content || '';
    const isFocused = document.activeElement === el;
    const isLocalEcho = targetContent === lastLocalContentRef.current;
    const needsChipUpgrade =
      isRichInlineType(block.type) && hasUnrenderedStructuredChipInDom(el, targetContent);

    if (isFocused && isLocalEcho && !needsChipUpgrade) {
      return;
    }

    if (isRichInlineType(block.type)) {
      if (isFocused && !needsChipUpgrade && serializeDomToMarkdown(el) === targetContent) {
        lastLocalContentRef.current = targetContent;
        lastEmittedContentRef.current = targetContent;
        return;
      }

      const nextHtml = formatParagraphContent(targetContent);
      if (el.innerHTML !== nextHtml) {
        let prevOffset = 0;
        let wasAtEnd = true;
        if (isFocused && pendingCursorRestoreRef.current === null) {
          prevOffset = getCaretCharacterOffsetWithin(el);
          const prevLen = (el.textContent || '').length;
          wasAtEnd = prevOffset >= prevLen;
        }

        el.innerHTML = nextHtml;

        if (isFocused && pendingCursorRestoreRef.current === null) {
          const newLen = (el.textContent || '').length;
          restoreCaretAtCharOffset(el, wasAtEnd ? newLen : Math.min(prevOffset, newLen));
        }
      }
      lastLocalContentRef.current = targetContent;
      lastEmittedContentRef.current = targetContent;
    } else if (block.type === 'math') {
      const nextText = targetContent || DEFAULT_MATH_CONTENT;
      if (el.textContent !== nextText) {
        el.textContent = nextText;
      }
      lastLocalContentRef.current = targetContent;
      lastEmittedContentRef.current = targetContent;
    }
  }, [block.id, block.type, block.content, readOnly]);

  // 當轉換區塊類型後，於 DOM commit 當下同步聚焦新 DOM 並精確恢復游標至指定位置，避免切換型別失焦導致下一次 Backspace 誤刪整塊
  useLayoutEffect(() => {
    if (pendingCursorRestoreRef.current !== null && contentRef.current) {
      const targetOffset = pendingCursorRestoreRef.current;
      pendingCursorRestoreRef.current = null;
      contentRef.current.focus();
      restoreCaretAtCharOffset(contentRef.current, targetOffset);
    }
  }, [block.type, block.content]);

  const handleParagraphClick = (e: MouseEvent) => {
    const target = e.target as HTMLElement;
    const mentionChip = target?.closest?.('.nraft-mention-chip') as HTMLElement | null;
    if (mentionChip) {
      e.preventDefault();
      e.stopPropagation();
      const docId = mentionChip.getAttribute('data-doc-id');
      if (docId) onDocLinkClick(docId);
      return;
    }
    const tagChip = target?.closest?.('.nraft-tag-chip') as HTMLElement | null;
    if (tagChip) {
      e.preventDefault();
      e.stopPropagation();
      const tag = tagChip.getAttribute('data-tag');
      if (tag) {
        activeTag.value = tag;
        activeFolderId.value = `tag:${tag}`;
        activeView.value = 'explorer';
        sidebarCollapsed.value = false;
      }
    }
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (readOnly) return;
    // 1. 中文輸入法 (IME) 組字合成保護：
    // 注音/倉頡選字期間不觸發快捷鍵與換行；結合 event.timeStamp（免疫主執行緒漂移與 Safari 倒序 bug）與 keyCode=229 防護
    const isWithinCompositionEndWindow =
      (lastCompositionEndEventTsRef.current !== null &&
        typeof e.timeStamp === 'number' &&
        e.timeStamp > 0 &&
        Math.abs(e.timeStamp - lastCompositionEndEventTsRef.current) < 50) ||
      Date.now() - lastCompositionEndTimeRef.current < 60;
    const isComposing =
      e.isComposing ||
      (e as any).nativeEvent?.isComposing ||
      isComposingRef.current ||
      e.keyCode === 229 ||
      isWithinCompositionEndWindow;

    if (isComposing) {
      return;
    }

    // 2. 雙階快捷鍵 Command + A (Ctrl + A) 全選機制 (Nraft.do 規格)
    // 第一次按：全選當前區塊的文字內容
    // 在已全選當前區塊或 1.5 秒內連續按第二次時：升級為全選整個文件/任務的所有區塊
    if ((e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A')) {
      const container = contentRef.current;
      if (container) {
        const now = Date.now();
        const sel = window.getSelection();
        const fullText = (container.innerText || container.textContent || '').replace(/\r/g, '').trim();
        const selectedText = (sel?.toString() || '').replace(/\r/g, '').trim();

        const isTimeSecondPress = now - lastCmdATimeRef.current < 1500;
        const isContentFullySelected =
          sel &&
          !sel.isCollapsed &&
          selectedText.length > 0 &&
          (selectedText.length >= fullText.length || fullText.length === 0);

        if (isTimeSecondPress || isContentFullySelected || fullText.length === 0) {
          // 第二次按下：升級為全選整個文件/任務
          e.preventDefault();
          lastCmdATimeRef.current = 0;
          sel?.removeAllRanges();
          container.blur();
          if (onSelectAll) {
            onSelectAll();
          }
          return;
        } else {
          // 第一次按下：全選當前區塊的文字
          e.preventDefault();
          lastCmdATimeRef.current = now;
          const range = document.createRange();
          range.selectNodeContents(container);
          sel?.removeAllRanges();
          sel?.addRange(range);
          return;
        }
      }
    }

    // 2. Tab / Shift+Tab 區塊縮排與凸排 (對標 Nraft 層級結構)
    if (e.key === 'Tab') {
      e.preventDefault();
      if (onIndent) {
        onIndent(index, e.shiftKey ? -1 : 1);
      }
      return;
    }

    // 3. 上下方向鍵跨區塊游標移動
    if (e.key === 'ArrowUp' && onFocusBlock) {
      if (isCursorOnFirstLine(contentRef.current)) {
        e.preventDefault();
        onFocusBlock(index - 1, true);
        return;
      }
    } else if (e.key === 'ArrowDown' && onFocusBlock) {
      if (isCursorOnLastLine(contentRef.current)) {
        e.preventDefault();
        onFocusBlock(index + 1, false);
        return;
      }
    }

    // 4. Enter 鍵智慧行為 (延續清單、空白退回、中途文字拆分)
    if (e.key === 'Enter' && !e.shiftKey && block.type !== 'code' && block.type !== 'card' && block.type !== 'page') {
      e.preventDefault();

      const currentText = (contentRef.current?.innerText || block.content || '').trim();
      const isListOrTodo = block.type === 'list' || block.type === 'todo';

      // (1) 若當前是空白 list, todo（不含已轉換詳情頁）, toggle 或 callout，按 Enter 退回普通 paragraph，並清理專屬 meta
      const hasTodoSubDoc = block.type === 'todo' && Boolean(block.meta?.subDocId);
      if ((isListOrTodo || block.type === 'toggle' || block.type === 'callout') && !hasTodoSubDoc && currentText === '') {
        pendingCursorRestoreRef.current = 0;
        const {
          checked,
          canceled,
          taskStatus,
          status,
          taskScheduledIso,
          scheduledIso,
          taskSchedule,
          schedule,
          taskDueIso,
          dueIso,
          taskDueDate,
          dueDate,
          flag,
          taskFlag,
          ordered,
          orderIndex,
          collapsed,
          icon,
          calloutBg,
          customCalloutBg,
          ...cleanedMeta
        } = block.meta || {};
        onUpdate(index, '', cleanedMeta, 'paragraph');
        return;
      }

      // (1.5) 若當前為非空 toggle，按 Enter 展開 toggle，並在其下方建立子段落
      if (block.type === 'toggle' && currentText !== '') {
        if (block.meta?.collapsed) {
          onUpdate(index, block.content, { ...block.meta, collapsed: false }, 'toggle');
        }
        onEnter(index, undefined, 'paragraph');
        return;
      }

      // (1.6) 若當前為 callout，按 Enter 在其下方建立普通段落
      if (block.type === 'callout') {
        onEnter(index, undefined, 'paragraph');
        return;
      }

      // 決定若為清單或待辦，新區塊應繼承的類型
      const inheritType = isListOrTodo ? block.type : undefined;

      // (2) 檢查是否在文字中途按 Enter 拆分區塊（改用 DOM Range 擷取前後 DocumentFragment 經 serializeDomToMarkdown 無損保留富文本與連結）
      if (contentRef.current) {
        const sel = window.getSelection();
        const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
        if (range && contentRef.current.contains(range.startContainer) && contentRef.current.contains(range.endContainer)) {
          try {
            const ownerDoc = contentRef.current.ownerDocument || document;
            const beforeRange = ownerDoc.createRange();
            beforeRange.selectNodeContents(contentRef.current);
            beforeRange.setEnd(range.startContainer, range.startOffset);

            const afterRange = ownerDoc.createRange();
            afterRange.selectNodeContents(contentRef.current);
            afterRange.setStart(range.endContainer, range.endOffset);

            const beforeHost = ownerDoc.createElement('div');
            beforeHost.appendChild(beforeRange.cloneContents());
            const afterHost = ownerDoc.createElement('div');
            afterHost.appendChild(afterRange.cloneContents());

            const before = serializeDomToMarkdown(beforeHost);
            const after = serializeDomToMarkdown(afterHost);
            if (before.length > 0 && after.length > 0) {
              onEnter(index, { before, after }, inheritType);
              return;
            }
          } catch {
            // 若 Range 異常則安全降級為純文字切片
            const fullText = contentRef.current.innerText || '';
            const offset = getCaretCharacterOffsetWithin(contentRef.current);
            if (offset > 0 && offset < fullText.length) {
              const before = fullText.slice(0, offset);
              const after = fullText.slice(offset);
              onEnter(index, { before, after }, inheritType);
              return;
            }
          }
        }
      }

      // (3) 在末尾按 Enter，直接建立新區塊（依類型延續清單或產生新段落）
      onEnter(index, undefined, inheritType);
      return;
    }

    // 5. Delete / Backspace 鍵智慧刪除：支援空內容區塊（含首個空區塊）直接刪除與開頭向上合併
    if (e.key === 'Delete') {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) {
        return;
      }
      if (isBlockDomEmpty(contentRef.current, block)) {
        e.preventDefault();
        e.stopPropagation();
        doDeleteBlock(index);
        return;
      }
      return;
    }

    if (e.key === 'Backspace') {
      const sel = window.getSelection();
      // 若有反白選取文字，交由瀏覽器原生刪除選區，不觸發區塊合併或轉換
      if (sel && !sel.isCollapsed) {
        return;
      }

      const isAtStart = isCursorAtBlockStart(contentRef.current);
      const isEmpty = isBlockDomEmpty(contentRef.current, block);

      // (1) 若是非 paragraph 區塊（例如標題、清單、待辦、引言、折疊清單、醒目提示）且在開頭按退格：退回為普通段落，保留文字並同步保留焦點於開頭
      if (isAtStart && block.type !== 'paragraph') {
        e.preventDefault();
        pendingCursorRestoreRef.current = 0;
        // 清理類型專屬屬性（含待辦狀態、排程、截止日、旗標等），保留全域外觀屬性 (align, indent, color, bgColor 等)
        const {
          level,
          checked,
          canceled,
          taskStatus,
          status,
          taskScheduledIso,
          scheduledIso,
          taskSchedule,
          schedule,
          taskDueIso,
          dueIso,
          taskDueDate,
          dueDate,
          flag,
          taskFlag,
          ordered,
          orderIndex,
          collapsed,
          icon,
          calloutBg,
          customCalloutBg,
          ...cleanMeta
        } = block.meta || {};
        onUpdate(index, block.content, cleanMeta, 'paragraph');
        return;
      }

      // (2) 若在開頭或區塊完全為空：index > 0 向上合併/刪除；index === 0 且為空時僅在編輯器提供 onDeleteBlock 時允許清除多區塊中的空首塊（絕不誤觸 onBackspace(0)）
      if (isAtStart || isEmpty) {
        if (index > 0) {
          e.preventDefault();
          onBackspace(index);
          return;
        } else if (isEmpty) {
          e.preventDefault();
          if (onDeleteBlock) {
            onDeleteBlock(0);
          }
          return;
        }
      }
    }
  };

  // 統一處理文字輸入與 Markdown 行首快捷轉換
  const processInput = (target: HTMLElement, text: string) => {
    if (readOnly) return;
    // 遍歷 Markdown 行首規則
    for (const rule of MARKDOWN_RULES) {
      const match = rule.regex.exec(text);
      if (match) {
        // 提取觸發標記後續之內容，完整保留
        const remainingContent = match[match.length - 1] ?? '';
        const nextMeta = rule.getMeta(match, block.meta);
        const nextType = rule.type;

        // 立即更新 DOM，避免星號/語法或前綴標記殘留
        if (isRichInlineType(nextType)) {
          target.innerHTML = formatParagraphContent(remainingContent);
        } else if (nextType !== 'card' && nextType !== 'page') {
          target.innerText = remainingContent;
        }

        // 設定游標還原標記（置於新區塊開頭）
        pendingCursorRestoreRef.current = 0;
        lastLocalContentRef.current = remainingContent;
        lastEmittedContentRef.current = remainingContent;

        // 通知 BlockEditor 更新類型、元資料與剩餘文字
        onUpdate(index, remainingContent, nextMeta, nextType);
        return;
      }
    }

    // 無 Markdown 觸發，正常更新內容
    lastLocalContentRef.current = text;
    lastEmittedContentRef.current = text;
    onUpdate(index, text);
  };

  const handleCompositionStart = () => {
    if (readOnly) return;
    isComposingRef.current = true;
  };

  const handleCompositionEnd = (e: CompositionEvent) => {
    if (readOnly) return;
    isComposingRef.current = false;
    lastCompositionEndTimeRef.current = Date.now();
    lastCompositionEndEventTsRef.current = typeof e.timeStamp === 'number' && e.timeStamp > 0 ? e.timeStamp : null;

    const target = (e.currentTarget || e.target) as HTMLElement | null;
    if (target) {
      const text = serializeDomToMarkdown(target);
      processInput(target, text);
    }
  };

  const handleInput = (e: Event) => {
    if (readOnly) return;
    const inputEvt = e as InputEvent;
    // 中文輸入法組字合成中，不觸發 Markdown 轉換與儲存，杜絕打斷組字造成重複輸入與游標錯位
    if (isComposingRef.current || inputEvt.isComposing || (inputEvt as any).nativeEvent?.isComposing) {
      return;
    }

    const target = (e.currentTarget || e.target) as HTMLElement | null;
    if (!target) return;
    const text = serializeDomToMarkdown(target);
    // 防範部分瀏覽器在 compositionend 後緊接補發同內容 input 事件造成重複回寫
    if (
      text === lastEmittedContentRef.current &&
      text === (block.content || '') &&
      !MARKDOWN_RULES.some((rule) => rule.regex.test(text))
    ) {
      return;
    }
    processInput(target, text);
  };

  // 失焦時確保尚未轉譯的行內 Markdown 語法即時轉換為富文本視覺樣式，不再顯示原始語法
  const handleBlur = (e: FocusEvent) => {
    if (readOnly || isComposingRef.current) return;
    const target = e.currentTarget as HTMLElement;
    // 若 DOM 因切換區塊類型已被卸載替換，忽略舊節點的延遲失焦回呼，避免以過期閉包覆寫狀態
    if (!target || target !== contentRef.current) return;
    const serialized = serializeDomToMarkdown(target);
    lastLocalContentRef.current = serialized;
    lastEmittedContentRef.current = serialized;
    if (serialized !== (block.content || '')) {
      onUpdate(index, serialized);
    }
    if (isRichInlineType(block.type)) {
      const rendered = formatParagraphContent(serialized);
      if (target.innerHTML !== rendered) {
        target.innerHTML = rendered;
      }
    }
  };

  const sharedInlineProps = {
    contentEditable: !readOnly,
    onInput: readOnly ? undefined : handleInput,
    onKeyDown: readOnly ? undefined : handleKeyDown,
    onKeyUp: readOnly ? undefined : (e: KeyboardEvent) => onKeyUp(e, index),
    onFocus: () => onFocusSelect?.(index),
    onBlur: readOnly ? undefined : handleBlur,
    onClick: handleParagraphClick,
    onDblClick: (e: MouseEvent) => {
      if (readOnly) return;
      const clickTarget = e.target as HTMLElement | null;
      if (clickTarget?.closest('.nraft-mention-chip, .nraft-tag-chip, a.nraft-inline-link')) {
        return;
      }
      // 保留瀏覽器原生雙擊詞彙斷詞選取（中英文智慧選詞，三擊才選整段），絕不呼叫 preventDefault 或全選整塊內容
      onFocusSelect?.(index);
    },
    onCompositionStart: readOnly ? undefined : handleCompositionStart,
    onCompositionEnd: readOnly ? undefined : handleCompositionEnd,
  };

  const headingLevel = block.meta?.level || 1;
  const contentLevel = block.meta?.contentLevel;
  const decoration = block.meta?.decoration;
  const align = block.meta?.align;
  const indent = block.meta?.indent || 0;
  const color = block.meta?.color;
  const bgColor = block.meta?.bgColor;

  const blockClass = [
    'nraft-block-item',
    decoration === 'focus' ? 'nraft-block-item--decoration-focus' : '',
    decoration === 'block' ? 'nraft-block-item--decoration-block' : '',
    contentLevel ? `nraft-block-item--level-${contentLevel}` : '',
  ]
    .filter(Boolean)
    .join(' ');

  const blockItemStyle: any = {
    ...(color ? { color } : {}),
    ...(bgColor ? { backgroundColor: bgColor } : {}),
    ...(align ? { textAlign: align } : {}),
    ...(indent > 0 ? { paddingLeft: `${indent * 24}px` } : {}),
  };

  // 卡片與子頁面共用的拖曳外殼：支援直接拖曳整張卡片或左上角 6 點把手
  const renderSubpageBlockShell = (kind: 'page' | 'card', children: h.JSX.Element) => {
    const triggerSubpageDragStart = (e: DragEvent) => {
      if (readOnly) {
        e.preventDefault();
        return;
      }
      const targetEl = e.target as HTMLElement | null;
      if (targetEl?.closest('.nraft-subpage-card__actions') || targetEl?.closest('.nui-block-social-footer')) {
        e.preventDefault();
        return;
      }
      e.stopPropagation();
      onDragStart?.(e, index);
      const dragEl = subpageWrapperRef.current || (e.currentTarget as HTMLElement);
      if (dragEl && e.dataTransfer && typeof e.dataTransfer.setDragImage === 'function') {
        e.dataTransfer.setDragImage(dragEl, 28, 24);
      }
    };

    const triggerSubpageDragEnd = (e: DragEvent) => {
      e.stopPropagation();
      onDragEnd?.(e);
    };

    return (
      <div
        ref={subpageWrapperRef}
        class={`nraft-block-item nraft-block-item--${kind}-wrapper ${readOnly ? 'nraft-block-item--readonly' : ''} ${isCommentPopoverOpen ? 'nraft-block-item--comment-open' : ''}`}
        draggable={!readOnly}
        onDragStart={triggerSubpageDragStart}
        onDragEnd={triggerSubpageDragEnd}
        onContextMenu={
          readOnly
            ? undefined
            : (e) => {
                e.preventDefault();
                e.stopPropagation();
                onOpenContextMenu?.(e, block, index);
              }
        }
      >
        {!readOnly && (
          <div class="nraft-block-item__handle-wrap">
            <button
              type="button"
              class="nui-block-handle-btn"
              title="區塊選單 (點擊或右鍵打開選單，可拖曳並排或排序)"
              draggable={!readOnly}
              onMouseDown={(e) => e.stopPropagation()}
              onDragStart={triggerSubpageDragStart}
              onDragEnd={triggerSubpageDragEnd}
              onClick={(e) => {
                e.stopPropagation();
                onOpenContextMenu?.(e, block, index);
              }}
            >
              <svg width="14" height="18" viewBox="0 0 14 18" fill="currentColor">
                <circle cx="3" cy="3" r="1.5" />
                <circle cx="3" cy="9" r="1.5" />
                <circle cx="3" cy="15" r="1.5" />
                <circle cx="11" cy="3" r="1.5" />
                <circle cx="11" cy="9" r="1.5" />
                <circle cx="11" cy="15" r="1.5" />
              </svg>
            </button>
          </div>
        )}
        <div class="nraft-block-item__content nraft-block-item__content--full">
          {readOnly && allowSocial && (
            <BlockSocialHoverActions
              blockId={block.id}
              blockIndex={index}
              isCommentPopoverOpen={isCommentPopoverOpen}
              onToggleReaction={onToggleLinkReaction}
              onOpenCommentPopover={onOpenCommentPopover}
            />
          )}
          {children}
          {renderPluginMarkBadges()}
          <BlockSocialFooter
            variant="block"
            docId={docId}
            blockId={block.id}
            blockIndex={index}
            reactions={[]}
            comments={Array.isArray(block.meta?.comments) ? block.meta!.comments! : []}
            readOnly={readOnly}
            canSocialInteract={allowSocial}
            isGuest={isGuest}
            isCommentPopoverOpen={isCommentPopoverOpen}
            onOpenCommentPopover={(bid) => onOpenCommentPopover?.(bid)}
            onCloseCommentPopover={() => onCloseCommentPopover?.()}
            onToggleReaction={onToggleLinkReaction}
            onAddComment={onAddLinkComment}
            onRemoveComment={onRemoveBlockComment}
            onResolveThread={onResolveBlockComments}
            onReopenComment={onReopenBlockComment}
            onDeleteThread={onDeleteBlockCommentThread}
          />
        </div>
      </div>
    );
  };

  // 計算當前工作區「已啟用插件」對應之區塊標記徽章（插件關閉時 0 DOM 殘留）
  void installedPlugins.value;
  const rawPluginMarks = block.meta?.pluginMarks;
  const activePluginMarks: Array<{ pluginId: string; label: string }> = [];
  if (rawPluginMarks && typeof rawPluginMarks === 'object') {
    const labelByPluginId = new Map<string, string>();
    if (Array.isArray(activeMarkPlugins)) {
      for (const p of activeMarkPlugins) {
        labelByPluginId.set(p.id, p.label || p.name);
      }
    }
    for (const pluginId of Object.keys(rawPluginMarks)) {
      if (!rawPluginMarks[pluginId]) continue;
      if (!isPluginActive(pluginId)) continue;
      let label = labelByPluginId.get(pluginId);
      if (!label) {
        const cat = getAllCatalogPlugins().find((c) => c.id === pluginId);
        label = cat?.blockMarkLabel || cat?.name || pluginId;
      }
      activePluginMarks.push({ pluginId, label });
    }
  }

  const renderPluginMarkBadges = () => {
    if (activePluginMarks.length === 0) return null;
    return (
      <div class="nraft-block-plugin-marks" data-testid="block-plugin-marks">
        {activePluginMarks.map((mark) => (
          <span
            key={mark.pluginId}
            class="nraft-block-plugin-mark-chip"
            data-testid={`block-plugin-mark-${mark.pluginId}`}
            data-plugin-id={mark.pluginId}
          >
            <SparklesIcon size={11} class="nraft-block-plugin-mark-chip__icon" />
            <span class="nraft-block-plugin-mark-chip__label">{mark.label}</span>
            {!readOnly && onTogglePluginMark && (
              <button
                type="button"
                class="nraft-block-plugin-mark-chip__remove"
                data-testid={`block-plugin-mark-remove-${mark.pluginId}`}
                title={`取消「${mark.label}」標記`}
                aria-label={`取消「${mark.label}」標記`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onTogglePluginMark(block.id, mark.pluginId);
                }}
              >
                <CloseIcon size={10} />
              </button>
            )}
          </span>
        ))}
      </div>
    );
  };

  // 如果此區塊為子頁面 (Nraft Page - 對標圖 2 簡約子頁面條目)
  if (block.type === 'page') {
    return renderSubpageBlockShell(
      'page',
      <PageBlockItem
        block={block}
        index={index}
        readOnly={readOnly}
        onUpdate={onUpdate}
        onDrillDown={onDrillDown}
        onDeleteBlock={onBackspace}
        onContextMenu={readOnly ? undefined : (e) => onOpenContextMenu?.(e, block, index)}
      />
    );
  }

  // 如果此區塊為富卡片 (Nraft Rich Card - 對標圖 3, 4, 5)
  if (block.type === 'card' || block.meta?.group === 'card') {
    return renderSubpageBlockShell(
      'card',
      <CardBlockItem
        block={block}
        index={index}
        readOnly={readOnly}
        onUpdate={onUpdate}
        onDrillDown={onDrillDown}
        onDeleteBlock={onBackspace}
        onContextMenu={readOnly ? undefined : (e) => onOpenContextMenu?.(e, block, index)}
      />
    );
  }

  return (
    <div
      class={`${blockClass} ${block.type === 'page_break' ? 'nraft-block-item--page-break' : ''} ${readOnly ? 'nraft-block-item--readonly' : ''} ${isCommentPopoverOpen ? 'nraft-block-item--comment-open' : ''}`}
      style={blockItemStyle}
      onContextMenu={readOnly ? undefined : (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (block.type === 'link' && onOpenLinkMenu) {
          onOpenLinkMenu({ x: e.clientX, y: e.clientY }, block, index);
          return;
        }
        // 普通區塊右鍵亦可呼叫通用選單
        onOpenContextMenu?.(e, block, index);
      }}
    >
      {!readOnly && block.type !== 'page_break' && (
        <div class="nraft-block-item__handle-wrap">
          <div
            class="nraft-block-item__handle"
            title="點擊選取區塊或按住拖曳移動"
            aria-label="點擊選取或拖曳區塊"
            draggable={!readOnly}
            onMouseDown={(e) => e.stopPropagation()}
            onDragStart={(e) => {
              e.stopPropagation();
              onDragStart?.(e, index);
              const rowEl = (e.currentTarget as HTMLElement).closest('.nraft-block-row') as HTMLElement | null;
              if (rowEl && e.dataTransfer && typeof e.dataTransfer.setDragImage === 'function') {
                e.dataTransfer.setDragImage(rowEl, 18, 16);
              }
            }}
            onDragEnd={(e) => onDragEnd?.(e)}
            onClick={(e) => {
              e.stopPropagation();
              if (onSelectBlock) {
                onSelectBlock(index, e.shiftKey);
              } else if (onOpenContextMenu) {
                onOpenContextMenu(e, block, index);
              } else {
                setShowHandleMenu(!showHandleMenu);
              }
            }}
            onContextMenu={(e) => {
              if (onOpenContextMenu) {
                e.preventDefault();
                e.stopPropagation();
                onOpenContextMenu(e, block, index);
              }
            }}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <circle cx="5.5" cy="3.5" r="1.35" />
              <circle cx="10.5" cy="3.5" r="1.35" />
              <circle cx="5.5" cy="8" r="1.35" />
              <circle cx="10.5" cy="8" r="1.35" />
              <circle cx="5.5" cy="12.5" r="1.35" />
              <circle cx="10.5" cy="12.5" r="1.35" />
            </svg>
          </div>
          {showHandleMenu && (
            <div class="nui-block-handle-menu" onClick={(e) => e.stopPropagation()}>
              <div
                class="nui-block-handle-menu-item nui-block-handle-menu-item--danger"
                onClick={() => {
                  setShowHandleMenu(false);
                  doDeleteBlock(index);
                }}
              >
                <span>刪除區塊</span>
              </div>
            </div>
          )}
        </div>
      )}
      <div class="nraft-block-item__content">
        {/* 快捷懸浮社群按鈕（編輯模式對文字類區塊＋唯讀／未登入模式對任意區塊，皆可一鍵加表情或開啟評論） */}
        {allowSocial &&
          block.type !== 'link' &&
          block.type !== 'page_break' &&
          block.type !== 'divider' &&
          (readOnly ||
            block.type === 'paragraph' ||
            block.type === 'heading' ||
            block.type === 'todo' ||
            block.type === 'list' ||
            block.type === 'quote' ||
            block.type === 'callout' ||
            block.type === 'toggle') && (
            <BlockSocialHoverActions
              blockId={block.id}
              blockIndex={index}
              isCommentPopoverOpen={isCommentPopoverOpen}
              onToggleReaction={onToggleLinkReaction}
              onOpenCommentPopover={onOpenCommentPopover}
            />
          )}
        {/* 1. 標題區塊 (H1, H2, H3) */}
        {block.type === 'heading' && (
          <div
            ref={attachContentRef}
            class={`nraft-block-item__heading nraft-block-item__heading--h${headingLevel}`}
            data-placeholder={readOnly ? undefined : (headingLevel === 1 ? '大標題' : headingLevel === 2 ? '副標題' : '標題')}
            {...sharedInlineProps}
          />
        )}

        {/* 2. 一般內文段落 (Paragraph) - 支援 @ 或 [[ 快速關聯 */}
        {block.type === 'paragraph' && (
          <div
            ref={attachContentRef}
            class={`nraft-block-item__paragraph ${showPlaceholder && !readOnly ? 'nraft-block-item__paragraph--show-placeholder' : ''}`}
            data-placeholder={readOnly ? undefined : "按「/」快速操作"}
            {...sharedInlineProps}
          />
        )}

        {/* 3. 清單列表 (List - 支援無序與有序階層編號) */}
        {block.type === 'list' && (
          <div class="nraft-block-item__list">
            {block.meta?.ordered ? (
              <span class="nraft-block-item__list-number nraft-block-item__list-bullet">
                {orderedLabel || `${block.meta?.orderIndex || 1}.`}
              </span>
            ) : (
              <span class="nraft-block-item__list-bullet">•</span>
            )}
            <div
              ref={attachContentRef}
              class="nraft-block-item__list-content"
              data-placeholder={readOnly ? undefined : "列表項目..."}
              {...sharedInlineProps}
            />
          </div>
        )}

        {/* 4. 程式碼區塊 (Code) - 支援語法高亮、語言自動辨識、行號與一鍵複製 */}
        {block.type === 'code' && (
          <CodeBlockItem
            block={block}
            index={index}
            readOnly={readOnly}
            onUpdate={onUpdate}
            onKeyDown={handleKeyDown}
            onDeleteBlock={onBackspace}
            onSelectAll={onSelectAll}
          />
        )}

        {/* 5. 引用 / 強調 / 說明 (Quote) */}
        {block.type === 'quote' && (
          <div
            ref={attachContentRef}
            class="nraft-block-item__quote"
            data-placeholder={readOnly ? undefined : "輸入引用或強調內容..."}
            {...sharedInlineProps}
          />
        )}

        {/* 6. 待辦事項清單 (Todo — 預設狀態與含詳情頁任務雙態) */}
        {block.type === 'todo' && (
          <TodoBlockItem
            block={block}
            index={index}
            docId={docId}
            readOnly={readOnly}
            allowSocial={allowSocial}
            isGuest={isGuest}
            attachContentRef={attachContentRef}
            sharedInlineProps={sharedInlineProps}
            onUpdate={onUpdate}
            onEnter={onEnter}
            onDeleteBlock={doDeleteBlock}
            onFocusSelect={onFocusSelect}
            onDrillDown={onDrillDown}
            onConvertToDetailPage={onConvertTodoToDetailPage}
            onOpenContextMenu={onOpenContextMenu}
            isCommentPopoverOpen={isCommentPopoverOpen}
            onOpenCommentPopover={onOpenCommentPopover}
            onCloseCommentPopover={onCloseCommentPopover}
            onToggleReaction={onToggleLinkReaction}
            onAddComment={onAddLinkComment}
            onRemoveComment={onRemoveBlockComment}
            onResolveThread={onResolveBlockComments}
            onReopenComment={onReopenBlockComment}
            onDeleteThread={onDeleteBlockCommentThread}
          />
        )}

        {/* 7. 圖片區塊 (Image - 支援自動/大尺寸、適應/填滿模式、本機圖片上傳與防撐爆約束) */}
        {block.type === 'image' && (() => {
          const imageSize: 'auto' | 'large' = block.meta?.imageSize === 'large' ? 'large' : 'auto';
          const imageFit: 'fill' | 'fit' = block.meta?.imageFit === 'fill' ? 'fill' : 'fit';
          const isImageUploading = Boolean(block.meta?.uploading) || isLocalImageProcessing;
          const hasValidImage = Boolean(block.content && isSafeMediaUrl(block.content));

          const handleLocalImageFileChange = async (e: Event) => {
            const input = e.target as HTMLInputElement;
            const file = input.files?.[0];
            input.value = '';
            if (!file) return;
            setIsLocalImageProcessing(true);
            setImageLoadError(false);
            try {
              const processed = await processEditorImageFile(file);
              onUpdate(index, processed.dataUrl, {
                ...(block.meta || {}),
                imageSize: block.meta?.imageSize || 'auto',
                imageFit: block.meta?.imageFit || 'fit',
                uploading: false,
                alt: processed.fileName || block.meta?.alt || '筆記圖片',
              });
            } catch (err: any) {
              toastMessage.value = { text: err?.message || '圖片處理失敗，請稍後再試' };
            } finally {
              setIsLocalImageProcessing(false);
            }
          };

          const commitImageUrl = (rawValue: string) => {
            const candidate = rawValue.trim();
            if (!candidate) return;
            if (!isSafeMediaUrl(candidate)) {
              toastMessage.value = { text: '不支援的圖片網址協議，請使用 https://、http:// 或站內路徑' };
              return;
            }
            setImageLoadError(false);
            onUpdate(index, candidate, {
              ...(block.meta || {}),
              imageSize: block.meta?.imageSize || 'auto',
              imageFit: block.meta?.imageFit || 'fit',
              uploading: false,
            });
          };

          return (
            <div
              class={`nraft-block-item__image-box nraft-block-item__image-box--size-${imageSize} nraft-block-item__image-box--fit-${imageFit}`}
              data-image-size={imageSize}
              data-image-fit={imageFit}
              tabIndex={readOnly ? undefined : 0}
              onFocus={() => onFocusSelect?.(index)}
              onMouseDown={() => onFocusSelect?.(index)}
              onClick={() => onFocusSelect?.(index)}
              onKeyDown={(e) => {
                if (readOnly) return;
                const tag = (e.target as HTMLElement | null)?.tagName;
                if (tag === 'INPUT' || tag === 'TEXTAREA') return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onEnter(index);
                } else if (e.key === 'Backspace' || e.key === 'Delete') {
                  e.preventDefault();
                  doDeleteBlock(index);
                }
              }}
            >
              {!readOnly && (
                <input
                  ref={imageFileInputRef}
                  type="file"
                  accept="image/*"
                  class="nraft-sr-hidden-input"
                  onChange={handleLocalImageFileChange}
                />
              )}

              {hasValidImage && !imageLoadError ? (
                <div
                  class="nraft-block-item__image-frame"
                  onDblClick={(e) => {
                    e.stopPropagation();
                    onOpenImageLightbox?.(block.id);
                  }}
                >
                  <img
                    class="nraft-block-item__image-el"
                    src={block.content}
                    alt={block.meta?.alt || '筆記圖片'}
                    title="點擊兩下可全畫面檢視圖片"
                    draggable={false}
                    onLoad={() => {
                      if (imageLoadError) setImageLoadError(false);
                    }}
                    onError={() => setImageLoadError(true)}
                  />
                  {!readOnly && (
                    <div
                      class="nraft-block-item__image-actions"
                      onDblClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        class="nraft-block-item__image-action-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          onFocusSelect?.(index);
                          imageFileInputRef.current?.click();
                        }}
                      >
                        上傳圖片
                      </button>
                      <button
                        type="button"
                        class="nraft-block-item__image-action-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          onFocusSelect?.(index);
                          setImageLoadError(false);
                          onUpdate(index, '', {
                            ...(block.meta || {}),
                            imageSize,
                            imageFit,
                            uploading: false,
                          });
                        }}
                      >
                        更換圖片
                      </button>
                    </div>
                  )}
                </div>
              ) : isImageUploading ? (
                <div class="nraft-block-item__image-placeholder" data-testid="image-uploading-placeholder">
                  <span>正在處理並儲存圖片...</span>
                </div>
              ) : !readOnly ? (
                <div class="nraft-block-item__image-input-bar">
                  <input
                    type="text"
                    class="nraft-block-item__image-url-input"
                    placeholder={imageLoadError ? '圖片載入失敗，請重新貼上圖片或輸入有效網址...' : '輸入圖片 URL (https://...) 或直接貼上截圖...'}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        commitImageUrl((e.target as HTMLInputElement).value);
                      }
                    }}
                    onBlur={(e) => {
                      commitImageUrl((e.target as HTMLInputElement).value);
                    }}
                  />
                  <button
                    type="button"
                    class="nraft-block-item__image-upload-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      onFocusSelect?.(index);
                      imageFileInputRef.current?.click();
                    }}
                  >
                    上傳本機圖片
                  </button>
                </div>
              ) : hasValidImage ? (
                <div class="nraft-block-item__image-placeholder">
                  <span>圖片載入失敗</span>
                </div>
              ) : null}
            </div>
          );
        })()}

        {/* 7.5 網頁連結卡片區塊 (Link Card - 支援小 / 標準 / 卡片三種佈局與完整 Hover 選單) */}
        {block.type === 'link' && (
          <LinkBlockItem
            block={block}
            index={index}
            docId={docId}
            readOnly={readOnly}
            canSocialInteract={allowSocial}
            isGuest={isGuest}
            isMenuOpen={isLinkMenuOpen}
            isCommentPopoverOpen={isCommentPopoverOpen}
            onFocusSelect={onFocusSelect}
            onEnter={(idx) => onEnter(idx)}
            onDeleteBlock={doDeleteBlock}
            onOpenLinkMenu={onOpenLinkMenu}
            onOpenCommentPopover={onOpenCommentPopover}
            onCloseCommentPopover={onCloseCommentPopover}
            onToggleReaction={onToggleLinkReaction}
            onAddComment={onAddLinkComment}
            onRemoveComment={onRemoveBlockComment}
            onResolveComments={onResolveBlockComments}
            onReopenComment={onReopenBlockComment}
            onDeleteCommentThread={onDeleteBlockCommentThread}
            onClearReminder={onClearBlockReminder}
          />
        )}

        {/* 8. 分隔線 (Divider：優先套用單一區塊 dividerVariant 4 種樣式，否則向下相容文檔全域 dividerStyle) */}
        {block.type === 'divider' && (() => {
          const explicitVariant = block.meta?.dividerVariant;
          const resolvedVariant =
            explicitVariant ||
            (dividerStyle === 'pattern' ? 'dots' : dividerStyle === 'wave' ? 'wave' : 'thin');

          return (
            <div
              class="nraft-block-item__divider-wrap"
              data-divider-variant={resolvedVariant}
              tabIndex={readOnly ? undefined : 0}
              onFocus={() => onFocusSelect?.(index)}
              onClick={() => onFocusSelect?.(index)}
              onKeyDown={(e) => {
                if (readOnly) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onEnter(index);
                } else if (e.key === 'Backspace' || e.key === 'Delete') {
                  e.preventDefault();
                  doDeleteBlock(index);
                }
              }}
            >
              {resolvedVariant === 'dots' ? (
                <div class="nraft-block-item__divider nraft-block-item__divider--dots">
                  <span />
                  <span />
                  <span />
                </div>
              ) : resolvedVariant === 'dotted' ? (
                <hr class="nraft-block-item__divider nraft-block-item__divider--dotted" />
              ) : resolvedVariant === 'thick' ? (
                <hr class="nraft-block-item__divider nraft-block-item__divider--thick" />
              ) : resolvedVariant === 'wave' ? (
                <div class="nraft-block-item__divider nraft-block-item__divider--wave">
                  <svg viewBox="0 0 120 8" preserveAspectRatio="none">
                    <path d="M0,4 Q30,8 60,4 T120,4" fill="none" stroke="currentColor" strokeWidth="1.5" />
                  </svg>
                </div>
              ) : (
                <hr class="nraft-block-item__divider nraft-block-item__divider--thin nraft-block-item__divider--line" />
              )}
            </div>
          );
        })()}

        {/* 8.5 分頁符號 (Page Break：真實將紙張切分為上下兩頁，中間為使用者看不見的空白間隔，可透過拖曳框選或點擊高亮後按 Delete 移除合併) */}
        {block.type === 'page_break' && (
          <div
            class={`nraft-block-item__page-break ${isMultiSelected ? 'nraft-block-item__page-break--selected' : ''}`}
            data-testid="page-break-block"
            data-selected={isMultiSelected ? 'true' : 'false'}
            role="separator"
            aria-label="分頁符號"
            aria-selected={isMultiSelected ? 'true' : 'false'}
            tabIndex={readOnly ? undefined : 0}
            onFocus={() => onFocusSelect?.(index)}
            onKeyDown={(e) => {
              if (readOnly) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                onEnter(index);
              } else if (e.key === 'Backspace' || e.key === 'Delete') {
                e.preventDefault();
                doDeleteBlock(index);
              }
            }}
          >
            <div class="nraft-block-item__page-break-mask" aria-hidden="true" />
            <div class="nraft-block-item__page-break-top-edge" aria-hidden="true" />
            <div class="nraft-block-item__page-break-gap" aria-hidden="true" />
            <div class="nraft-block-item__page-break-bottom-edge" aria-hidden="true" />
          </div>
        )}

        {/* 9. 表格 (Table) - 對標 Nraft 表格集合，支援標題編輯與儲存格預設文字自動消除與刪除 */}
        {block.type === 'table' && (
          <TableBlockItem
            block={block}
            index={index}
            readOnly={readOnly}
            onUpdate={(idx, content, meta) => onUpdate(idx, content, meta, 'table')}
            onDeleteBlock={doDeleteBlock}
            onInsertBlockBelow={onInsertBlockBelow}
            onInsertKanbanBlockBelow={onInsertKanbanBlockBelow}
          />
        )}

        {/* 9.5 Kanban 看板區塊 - 多欄拖放、欄位與卡片編輯、鍵盤與觸控操作 */}
        {block.type === 'kanban' && (
          <KanbanBlockItem
            block={block}
            index={index}
            readOnly={readOnly}
            onUpdate={(idx, content, meta) => onUpdate(idx, content, meta, 'kanban')}
            onDeleteBlock={doDeleteBlock}
            onInsertBlockBelow={onInsertBlockBelow}
          />
        )}

        {/* 10. 檔案附件 (Attachment) - 支援真實上傳與下載 */}
        {block.type === 'attachment' && (() => {
          // 附件上傳狀態：若僅為預設佔位符「文件附件.pdf」且無真實 ID/內容，呈現真實上傳器
          const hasUploaded = !!(
            block.meta?.attachmentId ||
            block.meta?.fileData ||
            (block.meta?.fileName && block.meta.fileName !== '文件附件.pdf')
          );
          const wsId = currentWorkspaceId.value;

          if (!hasUploaded) {
            if (readOnly) return null;
            // 顯示上傳器
            return (
              <AttachmentUploader
                wsId={wsId}
                onUploaded={(meta) => {
                  onUpdate(index, block.content || '', {
                    ...block.meta,
                    attachmentId: meta.id,
                    fileName: meta.fileName,
                    fileSize: meta.fileSize,
                    contentType: meta.contentType,
                    fileData: meta.fileData,
                  }, 'attachment');
                }}
              />
            );
          }

          // 顯示已上傳的附件卡片
          const fileName = block.meta?.fileName || '附件';
          const fileSizeLabel = formatFileSize(block.meta?.fileSize ?? 0);
          const downloadUrl = block.meta?.attachmentId
            ? ApiService.getAttachmentDownloadUrl(wsId, block.meta.attachmentId)
            : '';

          return (
            <div class="nui-attachment-chip">
              <span class="attachment-icon">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                </svg>
              </span>
              <div class="attachment-meta">
                <span class="attachment-name">{fileName}</span>
                <span class="attachment-size">{fileSizeLabel} • 已同步</span>
              </div>
              <button
                type="button"
                class="attachment-download-btn"
                title={`下載 ${fileName}`}
                onClick={(e) => {
                  e.preventDefault();
                  // 若有本地 Base64 備援，優先無縫下載
                  if (block.meta?.fileData) {
                    try {
                      const byteString = atob(block.meta.fileData.split(',')[1]);
                      const mimeString = block.meta.fileData.split(',')[0].split(':')[1].split(';')[0];
                      const ab = new ArrayBuffer(byteString.length);
                      const ia = new Uint8Array(ab);
                      for (let i = 0; i < byteString.length; i++) {
                        ia[i] = byteString.charCodeAt(i);
                      }
                      const blob = new Blob([ab], { type: mimeString });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = fileName;
                      a.click();
                      setTimeout(() => URL.revokeObjectURL(url), 100);
                      return;
                    } catch {
                      // 降級至 server fetch
                    }
                  }

                  if (downloadUrl) {
                    const token = localStorage.getItem('nraft_token');
                    fetch(downloadUrl, {
                      headers: token ? { Authorization: `Bearer ${token}` } : {},
                    })
                      .then(r => r.blob())
                      .then(blob => {
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = fileName;
                        a.click();
                        setTimeout(() => URL.revokeObjectURL(url), 100);
                      })
                      .catch(() => {
                        toastMessage.value = { text: '下載失敗，請稍後再試' };
                      });
                  }
                }}
              >
                <DownloadIcon size={14} />
              </button>
            </div>
          );
        })()}

        {/* 11. TeX 數學公式 (Math) */}
        {block.type === 'math' && (
          <div class="nui-math-block">
            <span class="math-badge">TeX</span>
            <div
              ref={attachContentRef}
              class="math-content"
              contentEditable={!readOnly}
              onFocus={() => onFocusSelect?.(index)}
              onInput={readOnly ? undefined : handleInput}
              onKeyDown={readOnly ? undefined : handleKeyDown}
              onCompositionStart={readOnly ? undefined : handleCompositionStart}
              onCompositionEnd={readOnly ? undefined : handleCompositionEnd}
            />
          </div>
        )}

        {/* 12. Mermaid 圖表 */}
        {block.type === 'mermaid' && (() => {
          const mermaidContent =
            block.content || 'graph TD\nA[開始] --> B(處理)\nB --> C{判斷}\nC -->|是| D[完成]\nC -->|否| B';
          return (
            <div class="nui-mermaid-block">
              <div class="mermaid-header">
                <span class="mermaid-badge">Mermaid 流程圖</span>
              </div>
              <textarea
                class="mermaid-code-input"
                rows={4}
                disabled={readOnly}
                readOnly={readOnly}
                value={mermaidContent}
                onInput={readOnly ? undefined : ((e) => onUpdate(index, (e.target as HTMLTextAreaElement).value))}
              />
              <pre class="mermaid-code-print" aria-hidden="true">{mermaidContent}</pre>
            </div>
          );
        })()}

        {/* 13. 白板畫布 (Whiteboard) */}
        {block.type === 'whiteboard' && (
          <div class="nui-whiteboard-card">
            <div class="whiteboard-header">
              <span class="whiteboard-icon">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M12 20h9" />
                  <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                </svg>
              </span>
              <span class="whiteboard-title">{block.content || '自由塗鴉白板'}</span>
            </div>
            <div class="whiteboard-preview-area">
              <span class="whiteboard-hint">點擊開啟全螢幕白板手繪畫布</span>
            </div>
          </div>
        )}

        {/* 14. 折疊清單 (Toggle) */}
        {block.type === 'toggle' && (
          <div class="nraft-block-item__toggle">
            <button
              type="button"
              class={`nraft-block-item__toggle-btn ${block.meta?.collapsed ? 'nraft-block-item__toggle-btn--collapsed' : 'nraft-block-item__toggle-btn--expanded'}`}
              onClick={(e) => {
                e.stopPropagation();
                onUpdate(index, block.content, { ...block.meta, collapsed: !block.meta?.collapsed }, 'toggle');
              }}
              title={block.meta?.collapsed ? "展開子內容" : "收合子內容"}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                <path d="M8 5v14l11-7z" />
              </svg>
            </button>
            <div
              ref={attachContentRef}
              class="nraft-block-item__toggle-title"
              data-placeholder={readOnly ? undefined : "折疊列表標題..."}
              {...sharedInlineProps}
            />
          </div>
        )}

        {/* 15. 醒目提示 (Callout with Overhang) */}
        {block.type === 'callout' && (
          <div
            class={`nraft-block-item__callout nraft-block-item__callout--${block.meta?.calloutBg || 'sky'}`}
            style={block.meta?.customCalloutBg ? { backgroundColor: block.meta.customCalloutBg } : undefined}
          >
            <div
              class="nraft-block-item__callout-icon-wrap"
              onClick={readOnly ? undefined : (e) => {
                e.stopPropagation();
                setShowCalloutPicker(!showCalloutPicker);
              }}
              title={readOnly ? undefined : "更換圖示與底色"}
            >
              <span class="nraft-block-item__callout-icon">
                {block.meta?.icon || '💡'}
              </span>
            </div>
            <div
              ref={attachContentRef}
              class="nraft-block-item__callout-content"
              data-placeholder={readOnly ? undefined : "輸入醒目提示內容..."}
              {...sharedInlineProps}
            />
            {showCalloutPicker && !readOnly && (
              <CalloutPickerPopover
                currentIcon={block.meta?.icon || '💡'}
                currentColor={block.meta?.calloutBg || 'sky'}
                onSelectIcon={(ic) => onUpdate(index, block.content, { ...block.meta, icon: ic }, 'callout')}
                onSelectColor={(col) => onUpdate(index, block.content, { ...block.meta, calloutBg: col }, 'callout')}
                onClose={() => setShowCalloutPicker(false)}
              />
            )}
          </div>
        )}

        {/* 已啟用插件之區塊標記徽章列（N-5，插件關閉時不渲染任何 DOM） */}
        {renderPluginMarkBadges()}

        {/* 全站內容區塊底部：表情膠囊 + ☺+ 新增表情 + [頭像] N 則評論 剛才 + 浮動評論 Popover（link / todo 已內嵌整合） */}
        {block.type !== 'link' && block.type !== 'page_break' && block.type !== 'todo' && (
          <BlockSocialFooter
            variant="block"
            docId={docId}
            blockId={block.id}
            blockIndex={index}
            reactions={Array.isArray(block.meta?.reactions) ? block.meta!.reactions! : []}
            comments={Array.isArray(block.meta?.comments) ? block.meta!.comments! : []}
            readOnly={readOnly}
            canSocialInteract={allowSocial}
            isGuest={isGuest}
            isCommentPopoverOpen={isCommentPopoverOpen}
            onOpenCommentPopover={(bid) => onOpenCommentPopover?.(bid)}
            onCloseCommentPopover={() => onCloseCommentPopover?.()}
            onToggleReaction={onToggleLinkReaction}
            onAddComment={onAddLinkComment}
            onRemoveComment={onRemoveBlockComment}
            onResolveThread={onResolveBlockComments}
            onReopenComment={onReopenBlockComment}
            onDeleteThread={onDeleteBlockCommentThread}
          />
        )}
      </div>
    </div>
  );
}

function areBlockItemPropsEqual(prev: BlockItemProps, next: BlockItemProps): boolean {
  return (
    prev.block === next.block &&
    prev.index === next.index &&
    prev.orderedLabel === next.orderedLabel &&
    prev.readOnly === next.readOnly &&
    prev.showPlaceholder === next.showPlaceholder &&
    prev.dividerStyle === next.dividerStyle &&
    prev.isMultiSelected === next.isMultiSelected &&
    prev.onUpdate === next.onUpdate &&
    prev.onEnter === next.onEnter &&
    prev.onBackspace === next.onBackspace &&
    prev.onDeleteBlock === next.onDeleteBlock &&
    prev.onIndent === next.onIndent &&
    prev.onFocusBlock === next.onFocusBlock &&
    prev.onKeyUp === next.onKeyUp &&
    prev.onDocLinkClick === next.onDocLinkClick &&
    prev.onDrillDown === next.onDrillDown &&
    prev.onConvertTodoToDetailPage === next.onConvertTodoToDetailPage &&
    prev.onSelectAll === next.onSelectAll &&
    prev.onInsertBlockBelow === next.onInsertBlockBelow &&
    prev.onInsertKanbanBlockBelow === next.onInsertKanbanBlockBelow &&
    prev.onFocusSelect === next.onFocusSelect &&
    prev.onSelectBlock === next.onSelectBlock &&
    prev.onOpenContextMenu === next.onOpenContextMenu &&
    prev.onDragStart === next.onDragStart &&
    prev.onDragEnd === next.onDragEnd &&
    prev.onOpenImageLightbox === next.onOpenImageLightbox &&
    prev.isLinkMenuOpen === next.isLinkMenuOpen &&
    prev.onOpenLinkMenu === next.onOpenLinkMenu &&
    prev.docId === next.docId &&
    prev.canSocialInteract === next.canSocialInteract &&
    prev.isGuest === next.isGuest &&
    prev.isCommentPopoverOpen === next.isCommentPopoverOpen &&
    prev.onOpenCommentPopover === next.onOpenCommentPopover &&
    prev.onCloseCommentPopover === next.onCloseCommentPopover &&
    prev.onToggleLinkReaction === next.onToggleLinkReaction &&
    prev.onAddLinkComment === next.onAddLinkComment &&
    prev.onRemoveBlockComment === next.onRemoveBlockComment &&
    prev.onResolveBlockComments === next.onResolveBlockComments &&
    prev.onReopenBlockComment === next.onReopenBlockComment &&
    prev.onDeleteBlockCommentThread === next.onDeleteBlockCommentThread &&
    prev.onClearBlockReminder === next.onClearBlockReminder &&
    prev.activeMarkPlugins === next.activeMarkPlugins &&
    prev.onTogglePluginMark === next.onTogglePluginMark
  );
}

// 使用原生 Preact Component 的 shouldComponentUpdate 實現零副作用 memo（不引入 preact/compat 避免改寫原生事件模型）
export class BlockItem extends Component<BlockItemProps> {
  shouldComponentUpdate(nextProps: BlockItemProps) {
    return !areBlockItemPropsEqual(this.props, nextProps);
  }
  render(props: BlockItemProps) {
    return h(BlockItemImpl, props);
  }
}

// ──────────────────────────────────────────
// 醒目提示圖示與背景色彩選擇器彈窗 (Callout Picker Popover)
// ──────────────────────────────────────────
interface CalloutPickerPopoverProps {
  currentIcon: string;
  currentColor: string;
  onSelectIcon: (icon: string) => void;
  onSelectColor: (color: string) => void;
  onClose: () => void;
}

const CALLOUT_ICONS = ['💡', 'ℹ️', '⚠️', '📌', '🔥', '✅', '🎯', '🚀', '💬', '📝', '🌟', '❓'];
const CALLOUT_COLORS: Array<{ id: string; name: string; bg: string; border: string }> = [
  { id: 'sky', name: '天空藍', bg: '#b0d5f7', border: '#72b0ea' },
  { id: 'emerald', name: '薄荷綠', bg: '#82c896', border: '#5cb074' },
  { id: 'lavender', name: '薰衣紫', bg: '#ddd6fe', border: '#c4b5fd' },
  { id: 'rose', name: '莫蘭粉', bg: '#fecdd3', border: '#fda4af' },
  { id: 'amber', name: '琥珀黃', bg: '#fde68a', border: '#fcd34d' },
  { id: 'gray', name: '石板灰', bg: '#e4e4e7', border: '#cbd5e1' },
];

function CalloutPickerPopover({
  currentIcon,
  currentColor,
  onSelectIcon,
  onSelectColor,
  onClose,
}: CalloutPickerPopoverProps) {
  useEffect(() => {
    const handleOutsideClick = () => {
      onClose();
    };
    window.addEventListener('click', handleOutsideClick);
    return () => window.removeEventListener('click', handleOutsideClick);
  }, [onClose]);

  return (
    <div
      class="nui-callout-picker-popover"
      onClick={(e) => e.stopPropagation()}
    >
      <div class="picker-section-title">選擇圖示</div>
      <div class="picker-emojis-grid">
        {CALLOUT_ICONS.map((ic) => (
          <button
            key={ic}
            type="button"
            class={`emoji-btn ${ic === currentIcon ? 'active' : ''}`}
            onClick={() => onSelectIcon(ic)}
          >
            {ic}
          </button>
        ))}
      </div>
      <div class="picker-section-title picker-section-title--spaced">背景色彩</div>
      <div class="picker-colors-grid">
        {CALLOUT_COLORS.map((c) => (
          <button
            key={c.id}
            type="button"
            class={`color-swatch-btn ${c.id === currentColor ? 'active' : ''}`}
            style={{ backgroundColor: c.bg, borderColor: c.border }}
            onClick={() => onSelectColor(c.id)}
            title={c.name}
          />
        ))}
      </div>
    </div>
  );
}
