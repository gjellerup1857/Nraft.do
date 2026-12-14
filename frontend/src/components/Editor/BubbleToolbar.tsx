import { h, Fragment } from 'preact';
import { useState, useRef, useEffect, useId } from 'preact/hooks';
import {
  HIGHLIGHT_PALETTE,
  InlineFormatState,
  ToggleableInlineFormat,
  applyHighlightToSelection,
  applyInlineCommentToSelection,
  applyInlineLinkSelection,
  clearInlineFormattingSelection,
  escapeHtml,
  execRichCommandAndSync,
  getActiveInlineFormats,
  isSafeInlineUrl,
  removeInlineCommentSelection,
  removeInlineLinkSelection,
  resolveHighlightOption,
  toggleInlineCodeSelection,
  toggleInlineFormatSelection,
  unwrapInlineMentionSelection,
  unwrapInlineTexSelection,
} from '../../utils/inlineMarkdown';
import {
  CalendarIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  FileTextIcon,
  HighlighterIcon,
  LinkIcon,
  MathRootIcon,
  MessageSquareIcon,
  PlusSquareIcon,
  UserIcon,
  INLINE_CALENDAR_SVG_HTML,
} from '../Common/LineIcons';

interface SavedSelection {
  range: Range | null;
  text: string;
}

export type BubblePopoverType = 'highlight' | 'tex' | 'mention' | 'comment' | 'more' | null;

export interface BubbleToolbarProps {
  coords: { x: number; y: number };
  onClose: () => void;
  allDocs?: Array<{ id: string; title: string }>;
  collaborators?: Array<{ id: string; name: string; email?: string }>;
  onAddComment?: (comment: { id: string; text: string; comment: string }) => void;
  onRemoveComments?: (commentIds: string[]) => void;
  onInlineFormatChange?: (state: InlineFormatState) => void;
  initialPopover?: BubblePopoverType;
  refreshTick?: number;
}

// 10 種 Morandi 文字色彩（供「+ 更多樣式」內選用）
export const MORANDI_TEXT_COLORS = [
  { id: 'dark', name: '深炭黑', color: '#18181b' },
  { id: 'slate', name: '石板灰', color: '#64748b' },
  { id: 'blue', name: '經典藍', color: '#2563eb' },
  { id: 'sky', name: '天空藍', color: '#38bdf8' },
  { id: 'cyan', name: '青綠色', color: '#06b6d4' },
  { id: 'emerald', name: '薄荷綠', color: '#10b981' },
  { id: 'amber', name: '芥末黃', color: '#eab308' },
  { id: 'orange', name: '珊瑚橙', color: '#f97316' },
  { id: 'rose', name: '茜石紅', color: '#ef4444' },
  { id: 'purple', name: '丁香紫', color: '#a855f7' },
];

// 保留相容性匯出（供舊引用或色票列表取用）
export const MORANDI_BG_COLORS = HIGHLIGHT_PALETTE.map((item) => ({
  id: item.id,
  name: item.name,
  color: item.bg,
  text: item.text,
}));

function getModKeyLabel(): string {
  if (typeof navigator === 'undefined') return '⌘';
  const plat = (navigator.platform || navigator.userAgent || '').toUpperCase();
  return plat.includes('MAC') || plat.includes('IPHONE') || plat.includes('IPAD') ? '⌘' : 'Ctrl';
}

function captureCurrentSelection(): SavedSelection | null {
  if (typeof window === 'undefined') return null;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  try {
    const range = sel.getRangeAt(0);
    return {
      range: range.cloneRange(),
      text: sel.toString(),
    };
  } catch {
    return { range: null, text: sel.toString() };
  }
}

export function BubbleToolbar({
  coords,
  onClose,
  allDocs = [],
  collaborators = [],
  onAddComment,
  onRemoveComments,
  onInlineFormatChange,
  initialPopover = null,
  refreshTick = 0,
}: BubbleToolbarProps) {
  const [activePopover, setActivePopover] = useState<BubblePopoverType>(initialPopover);
  const [hoveredTip, setHoveredTip] = useState<string | null>(null);
  const [formatState, setFormatState] = useState<InlineFormatState>(() => getActiveInlineFormats());
  const [texInput, setTexInput] = useState('');
  const [commentInput, setCommentInput] = useState('');
  const [mentionTab, setMentionTab] = useState<'docs' | 'dates' | 'members'>('docs');
  const savedSelectionRef = useRef<SavedSelection | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const baseId = useId();
  const modKey = getModKeyLabel();

  const syncFormatState = (overrideRange?: Range | null) => {
    const liveRange = captureCurrentSelection()?.range || overrideRange || savedSelectionRef.current?.range || null;
    const nextState = getActiveInlineFormats(liveRange);
    setFormatState(nextState);
    onInlineFormatChange?.(nextState);
  };

  useEffect(() => {
    savedSelectionRef.current = captureCurrentSelection() || savedSelectionRef.current;
    syncFormatState();
  }, [coords.x, coords.y, refreshTick]);

  useEffect(() => {
    if (initialPopover) {
      savedSelectionRef.current = captureCurrentSelection() || savedSelectionRef.current;
      if (initialPopover === 'tex') {
        setTexInput(savedSelectionRef.current?.text || '');
      }
      setActivePopover(initialPopover);
      setHoveredTip(null);
    }
  }, [initialPopover]);

  const restoreSelection = (saved: SavedSelection | null): boolean => {
    if (typeof window === 'undefined' || !saved || !saved.range) return false;
    const sel = window.getSelection();
    if (sel) {
      try {
        const container = saved.range.commonAncestorContainer;
        const hostEl =
          container.nodeType === Node.ELEMENT_NODE
            ? (container as HTMLElement)
            : container.parentElement;
        const editableHost = hostEl?.closest?.('[contenteditable="true"]') as HTMLElement | null;
        editableHost?.focus?.({ preventScroll: true });
        sel.removeAllRanges();
        sel.addRange(saved.range);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  };

  const openPopover = (pop: Exclude<BubblePopoverType, null>) => {
    const captured = captureCurrentSelection();
    if (captured) savedSelectionRef.current = captured;
    if (pop === 'tex') {
      setTexInput(savedSelectionRef.current?.text || '');
    }
    setHoveredTip(null);
    setActivePopover((prev) => (prev === pop ? null : pop));
  };

  const runFormatCommand = (cmd: string, val?: string) => {
    if (!window.getSelection()?.toString() && savedSelectionRef.current) {
      restoreSelection(savedSelectionRef.current);
    }
    execRichCommandAndSync(cmd, val);
    savedSelectionRef.current = captureCurrentSelection() || savedSelectionRef.current;
    syncFormatState();
  };

  const handleToggleFormat = (fmt: ToggleableInlineFormat) => {
    const captured = captureCurrentSelection();
    if (captured) {
      savedSelectionRef.current = captured;
    } else if (savedSelectionRef.current) {
      restoreSelection(savedSelectionRef.current);
    }
    toggleInlineFormatSelection(fmt, savedSelectionRef.current?.range);
    savedSelectionRef.current = captureCurrentSelection() || savedSelectionRef.current;
    syncFormatState();
  };

  const handleLink = () => {
    const captured = captureCurrentSelection();
    if (captured) savedSelectionRef.current = captured;
    const currentFormats = getActiveInlineFormats(savedSelectionRef.current?.range);
    // 若選區已套用超連結，再次點擊按鈕直接移除超連結
    if (currentFormats.link) {
      restoreSelection(savedSelectionRef.current);
      removeInlineLinkSelection(savedSelectionRef.current?.range);
      savedSelectionRef.current = captureCurrentSelection() || savedSelectionRef.current;
      syncFormatState();
      return;
    }
    const url = prompt('輸入連結 URL (https://...):');
    if (url && isSafeInlineUrl(url)) {
      restoreSelection(savedSelectionRef.current);
      applyInlineLinkSelection(url.trim(), savedSelectionRef.current?.range);
      savedSelectionRef.current = captureCurrentSelection() || savedSelectionRef.current;
      syncFormatState();
    }
  };

  const handleToggleCode = () => {
    const captured = captureCurrentSelection();
    if (captured) {
      savedSelectionRef.current = captured;
    } else if (savedSelectionRef.current) {
      restoreSelection(savedSelectionRef.current);
    }
    toggleInlineCodeSelection(savedSelectionRef.current?.range);
    savedSelectionRef.current = captureCurrentSelection() || savedSelectionRef.current;
    syncFormatState();
  };

  const handleSelectHighlight = (hlId: string) => {
    restoreSelection(savedSelectionRef.current);
    const currentHl = getActiveInlineFormats(savedSelectionRef.current?.range).highlightId;
    const nextHlId = hlId !== 'none' && currentHl === hlId ? 'none' : hlId;
    applyHighlightToSelection(nextHlId, savedSelectionRef.current?.range);
    savedSelectionRef.current = captureCurrentSelection() || savedSelectionRef.current;
    syncFormatState();
    setHoveredTip(null);
    setActivePopover(null);
  };

  const handleTexTrigger = () => {
    const captured = captureCurrentSelection();
    if (captured) savedSelectionRef.current = captured;
    if (getActiveInlineFormats(savedSelectionRef.current?.range).tex) {
      restoreSelection(savedSelectionRef.current);
      unwrapInlineTexSelection(savedSelectionRef.current?.range);
      savedSelectionRef.current = captureCurrentSelection() || savedSelectionRef.current;
      syncFormatState();
      setActivePopover(null);
      return;
    }
    openPopover('tex');
  };

  const handleMentionTrigger = () => {
    const captured = captureCurrentSelection();
    if (captured) savedSelectionRef.current = captured;
    if (getActiveInlineFormats(savedSelectionRef.current?.range).mention) {
      restoreSelection(savedSelectionRef.current);
      unwrapInlineMentionSelection(savedSelectionRef.current?.range);
      savedSelectionRef.current = captureCurrentSelection() || savedSelectionRef.current;
      syncFormatState();
      setActivePopover(null);
      return;
    }
    openPopover('mention');
  };

  const handleCommentTrigger = () => {
    const captured = captureCurrentSelection();
    if (captured) savedSelectionRef.current = captured;
    const current = getActiveInlineFormats(savedSelectionRef.current?.range);
    if (current.comment) {
      restoreSelection(savedSelectionRef.current);
      const removedIds = removeInlineCommentSelection(savedSelectionRef.current?.range);
      if (removedIds.length > 0) {
        onRemoveComments?.(removedIds);
      }
      savedSelectionRef.current = captureCurrentSelection() || savedSelectionRef.current;
      syncFormatState();
      setActivePopover(null);
      return;
    }
    openPopover('comment');
  };

  const handleClearFormatting = () => {
    restoreSelection(savedSelectionRef.current);
    clearInlineFormattingSelection(savedSelectionRef.current?.range);
    savedSelectionRef.current = captureCurrentSelection() || savedSelectionRef.current;
    syncFormatState();
    setActivePopover(null);
  };

  const handleApplyTex = () => {
    if (!texInput.trim()) return;
    restoreSelection(savedSelectionRef.current);
    const cleanTex = texInput.trim();
    const safeTex = escapeHtml(cleanTex);
    const html = `<span class="nraft-inline-tex" data-latex="${safeTex}" contenteditable="false"><span class="tex-body">${safeTex}</span></span>`;
    runFormatCommand('insertHTML', html);
    setActivePopover(null);
  };

  const handleApplyMention = (item: { type: 'doc' | 'date' | 'member'; label: string; id?: string }) => {
    restoreSelection(savedSelectionRef.current);
    const safeId = escapeHtml(item.id || '');
    const safeLabel = escapeHtml(item.label || '');
    const safeDate = escapeHtml(item.id || item.label || '');
    const safeMember = escapeHtml(item.id || item.label || '');
    let html = '';
    if (item.type === 'doc') {
      html = `<span class="nraft-mention-chip" contenteditable="false" data-doc-id="${safeId}" data-doc-title="${safeLabel}">@${safeLabel}</span>`;
    } else if (item.type === 'date') {
      html = `<span class="nraft-mention-chip nraft-date-chip" contenteditable="false" data-date="${safeDate}" data-date-label="${safeLabel}">${INLINE_CALENDAR_SVG_HTML}${safeLabel}</span>`;
    } else {
      html = `<span class="nraft-mention-chip nraft-member-chip" contenteditable="false" data-member="${safeMember}" data-member-label="${safeLabel}">@${safeLabel}</span>`;
    }
    runFormatCommand('insertHTML', html);
    setActivePopover(null);
  };

  const handleApplyComment = () => {
    if (!commentInput.trim()) return;
    const commentId = 'cmt-' + Date.now();
    const commentText = commentInput.trim();
    const selectedText = savedSelectionRef.current?.text || '評論標記';
    restoreSelection(savedSelectionRef.current);
    applyInlineCommentToSelection(commentId, commentText, savedSelectionRef.current?.range);
    onAddComment?.({ id: commentId, text: selectedText, comment: commentText });
    setCommentInput('');
    setActivePopover(null);
  };

  // 工具列 Roving Focus + Esc 收合控制 (遵循 toolbar 指南，避免單鍵吞字)
  const handleToolbarKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') {
      if (e.key === 'Escape') {
        e.preventDefault();
        setActivePopover(null);
        setHoveredTip(null);
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      if (hoveredTip) {
        setHoveredTip(null);
        return;
      }
      if (activePopover) {
        setActivePopover(null);
        return;
      }
      onClose();
      return;
    }

    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const bar = toolbarRef.current;
    if (!bar) return;
    const buttons = Array.from(
      bar.querySelectorAll('button.bubble-btn, button.bubble-btn-ext, button.highlight-swatch-btn')
    ) as HTMLButtonElement[];
    if (buttons.length === 0) return;

    const currentIdx = buttons.indexOf(target as HTMLButtonElement);
    if (currentIdx === -1) return;
    e.preventDefault();

    let nextIdx = currentIdx;
    if (e.key === 'ArrowRight') nextIdx = (currentIdx + 1) % buttons.length;
    else if (e.key === 'ArrowLeft') nextIdx = (currentIdx - 1 + buttons.length) % buttons.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = buttons.length - 1;

    buttons[nextIdx]?.focus();
  };

  // 預設日期選項
  const dateOptions = [
    { label: '今天', id: new Date().toISOString().split('T')[0] },
    { label: '明天', id: new Date(Date.now() + 86400000).toISOString().split('T')[0] },
    { label: '昨天', id: new Date(Date.now() - 86400000).toISOString().split('T')[0] },
  ];

  // 定位計算：窄視口正確夾緊於 [10, window.innerWidth - width - 10]；近頂端 (coords.y < 96) 自動翻轉至選區下方避開 48px TabBar
  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1024;
  const toolbarWidthApprox = activePopover === 'highlight' ? 408 : 348;
  const effectiveToolbarWidth = Math.min(toolbarWidthApprox, Math.max(0, viewportWidth - 20));
  const maxViewportLeft = Math.max(10, viewportWidth - effectiveToolbarWidth - 10);
  const rawLeft = Math.max(10, Math.min(coords.x - 100, maxViewportLeft));
  const resolvedLeft = rawLeft;
  const isNearTop = coords.y < 96;
  const resolvedTop = isNearTop ? Math.max(56, coords.y + 28) : coords.y - 42;
  const tipPlacement = isNearTop ? 'bottom' : 'top';

  const activeHighlightOpt = resolveHighlightOption(formatState.highlightId);
  const highlightAccentColor =
    activeHighlightOpt && activeHighlightOpt.id !== 'none'
      ? activeHighlightOpt.swatch
      : '#fef08a';

  const renderTooltip = (key: string, text: string) => {
    if (hoveredTip !== key || (activePopover && activePopover !== 'highlight')) return null;
    return (
      <div
        id={`${baseId}-tip-${key}`}
        role="tooltip"
        class={`nraft-bubble-tooltip nraft-bubble-tooltip--${tipPlacement}`}
        onMouseEnter={() => setHoveredTip(key)}
      >
        {text}
      </div>
    );
  };

  const tipEventProps = (key: string) => ({
    'aria-describedby': hoveredTip === key ? `${baseId}-tip-${key}` : undefined,
    onMouseEnter: () => setHoveredTip(key),
    onMouseLeave: () => setHoveredTip((curr) => (curr === key ? null : curr)),
    onFocus: (e: FocusEvent) => {
      const target = e.currentTarget as HTMLElement;
      if (target.matches?.(':focus-visible')) {
        setHoveredTip(key);
      }
    },
    onBlur: () => setHoveredTip((curr) => (curr === key ? null : curr)),
  });

  // 圖 2：點擊螢光標示後展現「15 色橫向圓形色票選擇膠囊條」
  if (activePopover === 'highlight') {
    return (
      <div
        ref={toolbarRef}
        role="toolbar"
        aria-label="螢光筆顏色選擇"
        data-bubble-toolbar="true"
        data-testid="highlight-color-bar"
        class="nraft-bubble-toolbar nui-bubble-toolbar-ext nui-highlight-bar"
        style={{
          position: 'fixed',
          left: `${resolvedLeft}px`,
          top: `${resolvedTop}px`,
          zIndex: 2200,
        }}
        onKeyDown={handleToolbarKeyDown}
        onMouseDown={(e) => {
          e.preventDefault();
        }}
      >
        <div class="nraft-bubble-toolbar__strip">
          <div class="bubble-btn-slot">
            <button
              type="button"
              class="bubble-btn highlight-back-btn"
              aria-label="返回文字工具列"
              onClick={() => setActivePopover(null)}
              {...tipEventProps('hl-back')}
            >
              <ChevronLeftIcon size={14} />
            </button>
            {renderTooltip('hl-back', '返回工具列')}
          </div>

          <div class="highlight-swatches-row" role="group" aria-label="螢光筆色票">
            {HIGHLIGHT_PALETTE.map((opt) => {
              const isSelected =
                (opt.id === 'none' && !formatState.highlightId) ||
                formatState.highlightId === opt.id;
              return (
                <div key={opt.id} class="bubble-btn-slot">
                  <button
                    type="button"
                    data-testid={`highlight-swatch-${opt.id}`}
                    class={`highlight-swatch-btn ${opt.id === 'none' ? 'highlight-swatch-btn--clear' : ''} ${isSelected ? 'is-selected' : ''}`}
                    aria-label={opt.name}
                    aria-pressed={isSelected}
                    onClick={() => handleSelectHighlight(opt.id)}
                    {...tipEventProps(`hl-${opt.id}`)}
                  >
                    {opt.id === 'none' ? (
                      <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        aria-hidden="true"
                      >
                        <circle cx="12" cy="12" r="9.5" stroke="var(--gm-outline, #cbd5e1)" stroke-width="1.5" fill="var(--gm-surface-elevated, #ffffff)" />
                        <line x1="6" y1="18" x2="18" y2="6" stroke="var(--gm-danger, #b3261e)" stroke-width="1.8" stroke-linecap="round" />
                      </svg>
                    ) : (
                      <span
                        class="highlight-swatch-dot"
                        style={{ background: opt.swatch }}
                      />
                    )}
                  </button>
                  {renderTooltip(`hl-${opt.id}`, opt.name)}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label="文字格式工具列"
      data-bubble-toolbar="true"
      class="nraft-bubble-toolbar nui-bubble-toolbar-ext"
      style={{
        position: 'fixed',
        left: `${resolvedLeft}px`,
        top: `${resolvedTop}px`,
        zIndex: 2200,
      }}
      onKeyDown={handleToolbarKeyDown}
      onMouseDown={(e) => {
        // 防止除輸入框外的點擊導致反白選取崩塌
        const target = e.target as HTMLElement;
        if (target.tagName !== 'INPUT' && target.tagName !== 'TEXTAREA') {
          e.preventDefault();
        }
      }}
    >
      {/* 按鈕條獨立滾動容器，避免手機端 overflow-x: auto 裁切同層級子 Popover */}
      <div class="nraft-bubble-toolbar__strip">
        {/* 群組 1：螢光標示 (v)、粗體 (B)、斜體 (I)、刪除線 (S)、行內程式碼 (</>) */}
        <div class="bubble-btn-group" role="group" aria-label="文字樣式">
        <div class="bubble-btn-slot">
          <button
            type="button"
            data-testid="bubble-highlight-trigger"
            class={`bubble-btn bubble-btn--highlight ${formatState.highlightId ? 'active' : ''}`}
            aria-label="螢光標示"
            aria-expanded={false}
            aria-pressed={Boolean(formatState.highlightId)}
            onClick={() => openPopover('highlight')}
            {...tipEventProps('highlight')}
          >
            <span class="highlight-trigger-icon-wrap">
              <HighlighterIcon size={14} />
              <span
                class="highlight-color-underline"
                style={{ background: highlightAccentColor }}
              />
            </span>
            <ChevronDownIcon size={10} class="highlight-trigger-caret" />
          </button>
          {renderTooltip('highlight', '螢光標示')}
        </div>

        <div class="bubble-btn-slot">
          <button
            type="button"
            class={`bubble-btn ${formatState.bold ? 'active' : ''}`}
            aria-label={`粗體 (${modKey} B)`}
            aria-pressed={formatState.bold}
            onClick={() => handleToggleFormat('bold')}
            {...tipEventProps('bold')}
          >
            <strong>B</strong>
          </button>
          {renderTooltip('bold', `${modKey} B`)}
        </div>

        <div class="bubble-btn-slot">
          <button
            type="button"
            class={`bubble-btn ${formatState.italic ? 'active' : ''}`}
            aria-label={`斜體 (${modKey} I)`}
            aria-pressed={formatState.italic}
            onClick={() => handleToggleFormat('italic')}
            {...tipEventProps('italic')}
          >
            <em>I</em>
          </button>
          {renderTooltip('italic', `${modKey} I`)}
        </div>

        <div class="bubble-btn-slot">
          <button
            type="button"
            class={`bubble-btn ${formatState.strike ? 'active' : ''}`}
            aria-label={`刪除線 (${modKey} ⇧ X)`}
            aria-pressed={formatState.strike}
            onClick={() => handleToggleFormat('strike')}
            {...tipEventProps('strike')}
          >
            <s>S</s>
          </button>
          {renderTooltip('strike', `刪除線 • ${modKey} ⇧ X`)}
        </div>

        <div class="bubble-btn-slot">
          <button
            type="button"
            class={`bubble-btn ${formatState.code ? 'active' : ''}`}
            aria-label={`行內程式碼 (${modKey} E)`}
            aria-pressed={formatState.code}
            onClick={handleToggleCode}
            {...tipEventProps('code')}
          >
            &lt;/&gt;
          </button>
          {renderTooltip('code', `行內程式碼 • ${modKey} E`)}
        </div>
      </div>

      <span class="bubble-divider" role="separator" aria-orientation="vertical" />

      {/* 群組 2：連結 (🔗)、行內公式 (√x)、@ 提及 (@) */}
      <div class="bubble-btn-group" role="group" aria-label="插入行內元件">
        <div class="bubble-btn-slot">
          <button
            type="button"
            class={`bubble-btn ${formatState.link ? 'active' : ''}`}
            aria-label={`加入超連結 (${modKey} K)`}
            aria-pressed={formatState.link}
            onClick={handleLink}
            {...tipEventProps('link')}
          >
            <LinkIcon size={14} />
          </button>
          {renderTooltip('link', `${formatState.link ? '移除超連結' : '加入超連結'} • ${modKey} K`)}
        </div>

        <div class="bubble-btn-slot">
          <button
            type="button"
            class={`bubble-btn-ext ${formatState.tex || activePopover === 'tex' ? 'active' : ''}`}
            aria-label="TeX 數學公式"
            aria-pressed={formatState.tex}
            aria-expanded={activePopover === 'tex'}
            onClick={handleTexTrigger}
            {...tipEventProps('tex')}
          >
            <MathRootIcon size={14} />
          </button>
          {renderTooltip('tex', formatState.tex ? '移除行內公式' : '行內公式')}
        </div>

        <div class="bubble-btn-slot">
          <button
            type="button"
            class={`bubble-btn-ext ${formatState.mention || activePopover === 'mention' ? 'active' : ''}`}
            aria-label="@ 提及文件或日期"
            aria-pressed={formatState.mention}
            aria-expanded={activePopover === 'mention'}
            onClick={handleMentionTrigger}
            {...tipEventProps('mention')}
          >
            @
          </button>
          {renderTooltip('mention', formatState.mention ? '移除提及' : '提及頁面或日期')}
        </div>
      </div>

      <span class="bubble-divider" role="separator" aria-orientation="vertical" />

      {/* 群組 3：新增評論 (💬) 與 更多樣式 (+) */}
      <div class="bubble-btn-group" role="group" aria-label="評論與更多操作">
        <div class="bubble-btn-slot">
          <button
            type="button"
            class={`bubble-btn-ext ${formatState.comment || activePopover === 'comment' ? 'active' : ''}`}
            aria-label={`新增評論 (${modKey} ⇧ M)`}
            aria-pressed={formatState.comment}
            aria-expanded={activePopover === 'comment'}
            onClick={handleCommentTrigger}
            {...tipEventProps('comment')}
          >
            <MessageSquareIcon size={14} />
          </button>
          {renderTooltip('comment', `${formatState.comment ? '移除評論' : '新增評論'} • ${modKey} ⇧ M`)}
        </div>

        <div class="bubble-btn-slot">
          <button
            type="button"
            data-testid="bubble-more-btn"
            class={`bubble-btn-ext ${activePopover === 'more' ? 'active' : ''}`}
            aria-label="更多樣式與操作"
            aria-expanded={activePopover === 'more'}
            onClick={() => openPopover('more')}
            {...tipEventProps('more')}
          >
            <PlusSquareIcon size={14} />
          </button>
          {renderTooltip('more', '更多樣式')}
        </div>
      </div>
      </div>

      {/* Popover A: + 更多行內操作（底線、清除格式；文字色彩統一由右側「格式」面板設定） */}
      {activePopover === 'more' && (
        <div class="nui-bubble-popover nui-more-popover" onClick={(e) => e.stopPropagation()}>
          <div class="nui-more-actions-row">
            <button
              type="button"
              class={`nui-more-action-btn ${formatState.underline ? 'active' : ''}`}
              aria-pressed={formatState.underline}
              aria-label={`底線 (${modKey} U)`}
              onClick={() => {
                handleToggleFormat('underline');
                setActivePopover(null);
              }}
            >
              <span class="more-action-icon"><u>U</u></span>
              <span class="more-action-label">底線</span>
              <span class="more-action-kbd">{modKey} U</span>
            </button>
            <button
              type="button"
              class="nui-more-action-btn"
              aria-label="清除行內格式"
              onClick={handleClearFormatting}
            >
              <span class="more-action-icon">Tₓ</span>
              <span class="more-action-label">清除格式</span>
            </button>
          </div>
        </div>
      )}

      {/* Popover B: TeX 行內數學公式輸入彈窗 */}
      {activePopover === 'tex' && (
        <div class="nui-bubble-popover nui-tex-popover" onClick={(e) => e.stopPropagation()}>
          <div class="popover-header-title">行內 TeX 數學公式</div>
          <div class="nui-tex-quick-chips">
            {[
              { label: '分數', tex: '\\frac{a}{b}' },
              { label: '根號', tex: '\\sqrt{x}' },
              { label: '求和', tex: '\\sum_{i=1}^n' },
              { label: '積分', tex: '\\int_a^b' },
            ].map((chip) => (
              <button
                key={chip.label}
                type="button"
                class="nui-tex-quick-chip"
                onClick={() => setTexInput(chip.tex)}
              >
                {chip.label}
              </button>
            ))}
          </div>
          <div class="tex-input-wrap">
            <input
              type="text"
              class="tex-native-input nui-tex-input"
              placeholder="例如: E=mc^2 或 \frac{a}{b}"
              value={texInput}
              onInput={(e) => setTexInput((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleApplyTex();
                }
              }}
              autoFocus
            />
            <button type="button" class="tex-submit-btn nui-tex-insert-btn" onClick={handleApplyTex}>
              插入
            </button>
          </div>
          {texInput.trim() && (
            <div class="tex-preview-box">
              <span class="preview-label">預覽:</span>
              <span class="preview-content">{texInput}</span>
            </div>
          )}
        </div>
      )}

      {/* Popover C: @ 提及彈窗 (Docs, Dates, Members) */}
      {activePopover === 'mention' && (
        <div class="nui-bubble-popover nui-mention-popover" onClick={(e) => e.stopPropagation()}>
          <div class="mention-tabs-row">
            <button
              type="button"
              class={`mention-tab-btn ${mentionTab === 'docs' ? 'active' : ''}`}
              onClick={() => setMentionTab('docs')}
            >
              文件
            </button>
            <button
              type="button"
              class={`mention-tab-btn ${mentionTab === 'dates' ? 'active' : ''}`}
              onClick={() => setMentionTab('dates')}
            >
              日期
            </button>
            <button
              type="button"
              class={`mention-tab-btn ${mentionTab === 'members' ? 'active' : ''}`}
              onClick={() => setMentionTab('members')}
            >
              成員
            </button>
          </div>

          <div class="mention-list-box">
            {mentionTab === 'docs' && (
              <Fragment>
                {allDocs.length > 0 ? (
                  allDocs.slice(0, 5).map((doc) => (
                    <div
                      key={doc.id}
                      class="mention-item nui-mention-item"
                      onClick={() => handleApplyMention({ type: 'doc', id: doc.id, label: doc.title || '無標題文件' })}
                    >
                      <span class="mention-icon"><FileTextIcon size={14} /></span>
                      <span class="mention-text">{doc.title || '無標題文件'}</span>
                    </div>
                  ))
                ) : (
                  <div
                    class="mention-item nui-mention-item"
                    onClick={() => handleApplyMention({ type: 'doc', label: savedSelectionRef.current?.text || '關聯筆記' })}
                  >
                    <span class="mention-icon"><FileTextIcon size={14} /></span>
                    <span class="mention-text">@{savedSelectionRef.current?.text || '關聯筆記'}</span>
                  </div>
                )}
              </Fragment>
            )}

            {mentionTab === 'dates' && (
              <Fragment>
                {dateOptions.map((opt) => (
                  <div
                    key={opt.id}
                    class="mention-item nui-mention-item"
                    onClick={() => handleApplyMention({ type: 'date', label: opt.label, id: opt.id })}
                  >
                    <span class="mention-icon"><CalendarIcon size={14} /></span>
                    <span class="mention-text">{opt.label} ({opt.id})</span>
                  </div>
                ))}
              </Fragment>
            )}

            {mentionTab === 'members' && (
              <Fragment>
                {collaborators.length > 0 ? (
                  collaborators.map((c) => (
                    <div
                      key={c.id}
                      class="mention-item nui-mention-item"
                      onClick={() => handleApplyMention({ type: 'member', id: c.id, label: c.name })}
                    >
                      <span class="mention-icon"><UserIcon size={14} /></span>
                      <span class="mention-text">{c.name}</span>
                    </div>
                  ))
                ) : (
                  <div
                    class="mention-item nui-mention-item"
                    onClick={() => handleApplyMention({ type: 'member', label: '團隊成員' })}
                  >
                    <span class="mention-icon"><UserIcon size={14} /></span>
                    <span class="mention-text">@團隊成員</span>
                  </div>
                )}
              </Fragment>
            )}
          </div>
        </div>
      )}

      {/* Popover D: 行內評論輸入彈窗 (⌘ ⇧ M) */}
      {activePopover === 'comment' && (
        <div class="nui-bubble-popover nui-comment-popover" onClick={(e) => e.stopPropagation()}>
          <div class="popover-header-title">
            新增文字評論
            <span class="popover-header-shortcut">{modKey} ⇧ M</span>
          </div>
          <textarea
            class="comment-native-textarea"
            rows={3}
            placeholder="輸入您的審查意見或筆記備註..."
            value={commentInput}
            onInput={(e) => setCommentInput((e.target as HTMLTextAreaElement).value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                handleApplyComment();
              }
            }}
            autoFocus
          />
          <div class="comment-actions-row">
            <button type="button" class="comment-cancel-btn" onClick={() => setActivePopover(null)}>
              取消
            </button>
            <button type="button" class="comment-submit-btn" onClick={handleApplyComment}>
              發布評論
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
