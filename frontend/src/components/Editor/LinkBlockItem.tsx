import { h } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Block, LinkCardLayout } from '../../types';
import { formatLinkDisplayUrl, deriveFallbackLinkMeta } from '../../utils/linkCardHelper';
import { isSafeInlineUrl, isSafeMediaUrl } from '../../utils/inlineMarkdown';
import { BlockSocialFooter } from './BlockSocialFooter';
import { CloseIcon } from '../Common/LineIcons';

export interface LinkBlockItemProps {
  block: Block;
  index: number;
  docId?: string;
  readOnly?: boolean;
  canSocialInteract?: boolean;
  isGuest?: boolean;
  isMenuOpen?: boolean;
  isCommentPopoverOpen?: boolean;
  onFocusSelect?: (index: number) => void;
  onEnter?: (index: number) => void;
  onDeleteBlock?: (index: number) => void;
  onOpenLinkMenu?: (anchorRect: { x: number; y: number }, block: Block, index: number) => void;
  onOpenCommentPopover?: (blockId: string) => void;
  onCloseCommentPopover?: () => void;
  onToggleReaction?: (index: number, emoji: string) => void;
  onAddComment?: (index: number, commentText: string) => void;
  onRemoveComment?: (index: number, commentId: string) => void;
  onResolveComments?: (index: number) => void;
  onReopenComment?: (index: number, commentId: string) => void;
  onDeleteCommentThread?: (index: number) => void;
  onClearReminder?: (index: number) => void;
}

const QUICK_LINK_REACTIONS = ['👍', '❤️', '🎉', '💡', '🔥', '👀', '🚀'];

/**
 * 網頁連結卡片區塊元件（1:1 還原附圖 1 標籤 2、附圖 2 Hover 選單與附圖 3 右上懸浮工具列）
 * 支援三種佈局：small（小）、regular（標準，預設）、card（卡片）
 */
export function LinkBlockItem({
  block,
  index,
  docId,
  readOnly = false,
  canSocialInteract,
  isGuest = false,
  isMenuOpen = false,
  isCommentPopoverOpen = false,
  onFocusSelect,
  onEnter,
  onDeleteBlock,
  onOpenLinkMenu,
  onOpenCommentPopover,
  onCloseCommentPopover,
  onToggleReaction,
  onAddComment,
  onRemoveComment,
  onResolveComments,
  onReopenComment,
  onDeleteCommentThread,
  onClearReminder,
}: LinkBlockItemProps) {
  const allowSocial = canSocialInteract !== undefined ? canSocialInteract : !readOnly;
  const [thumbFailed, setThumbFailed] = useState(false);
  const [faviconFailed, setFaviconFailed] = useState(false);
  const [showReactionPopover, setShowReactionPopover] = useState(false);
  const [showCommentPopover, setShowCommentPopover] = useState(false);
  const [commentDraft, setCommentDraft] = useState('');

  const rootRef = useRef<HTMLDivElement | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const commentInputRef = useRef<HTMLInputElement | null>(null);

  const rawUrl = (block.meta?.url || block.content || '').trim();
  const safeUrl = isSafeInlineUrl(rawUrl) ? rawUrl : '';
  const fallback = deriveFallbackLinkMeta(rawUrl);

  const layout: LinkCardLayout =
    block.meta?.linkLayout === 'small' || block.meta?.linkLayout === 'card'
      ? block.meta.linkLayout
      : 'regular';
  const displayTitle = (block.meta?.linkTitle || fallback.title || rawUrl).trim();
  const displayDesc = (block.meta?.linkDescription || '').trim();
  const displayUrl = formatLinkDisplayUrl(rawUrl);

  const rawImage = (block.meta?.linkImage || '').trim();
  const safeImage = rawImage && isSafeMediaUrl(rawImage) ? rawImage : '';
  const rawFavicon = (block.meta?.linkFavicon || fallback.favicon || '').trim();
  const safeFavicon = rawFavicon && isSafeMediaUrl(rawFavicon) ? rawFavicon : '';
  const isLoading = Boolean(block.meta?.linkLoading);

  const reactions: string[] = Array.isArray(block.meta?.reactions) ? block.meta!.reactions! : [];
  const comments = Array.isArray(block.meta?.comments) ? block.meta!.comments! : [];
  const reminderText = (block.meta?.reminder || '').trim();

  // 當連結圖片或 Favicon 變更（例如重新載入連結資訊）時重置失敗狀態
  useEffect(() => {
    setThumbFailed(false);
  }, [safeImage]);

  useEffect(() => {
    setFaviconFailed(false);
  }, [safeFavicon]);

  // 點擊卡片外部時自動收起表情與評論彈出氣泡
  useEffect(() => {
    if (!showReactionPopover && !showCommentPopover) return;
    const handleOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setShowReactionPopover(false);
        setShowCommentPopover(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowReactionPopover(false);
        setShowCommentPopover(false);
      }
    };
    document.addEventListener('mousedown', handleOutside, true);
    document.addEventListener('keydown', handleEsc, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside, true);
      document.removeEventListener('keydown', handleEsc, true);
    };
  }, [showReactionPopover, showCommentPopover]);

  useEffect(() => {
    if (showCommentPopover) {
      requestAnimationFrame(() => commentInputRef.current?.focus());
    }
  }, [showCommentPopover]);

  useEffect(() => {
    if (isCommentPopoverOpen) {
      setShowReactionPopover(false);
      setShowCommentPopover(false);
    }
  }, [isCommentPopoverOpen]);

  const openTargetInNewTab = () => {
    if (!safeUrl) return;
    window.open(safeUrl, '_blank', 'noopener,noreferrer');
  };

  const handleTriggerMoreMenu = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setShowReactionPopover(false);
    setShowCommentPopover(false);
    onFocusSelect?.(index);
    const btn = (e.currentTarget as HTMLElement) || moreBtnRef.current;
    if (btn) {
      const rect = btn.getBoundingClientRect();
      onOpenLinkMenu?.({ x: rect.right - 220, y: rect.bottom + 6 }, block, index);
    } else {
      onOpenLinkMenu?.({ x: e.clientX, y: e.clientY }, block, index);
    }
  };

  const handleSubmitComment = (e: Event) => {
    e.preventDefault();
    const cleaned = commentDraft.trim();
    if (!cleaned) return;
    onAddComment?.(index, cleaned);
    setCommentDraft('');
    setShowCommentPopover(false);
  };

  const renderGlobeSvg = (size = 14) => (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9.5" />
      <line x1="2.5" y1="12" x2="21.5" y2="12" />
      <path d="M12 2.5a14.5 14.5 0 0 1 0 19 14.5 14.5 0 0 1 0-19" />
    </svg>
  );

  const renderFavicon = (size = 14) => {
    if (safeFavicon && !faviconFailed) {
      return (
        <img
          src={safeFavicon}
          alt=""
          class="nui-link-card__favicon"
          width={size}
          height={size}
          draggable={false}
          onError={() => setFaviconFailed(true)}
        />
      );
    }
    return <span class="nui-link-card__favicon-fallback">{renderGlobeSvg(size)}</span>;
  };

  const hasThumbImage = Boolean(safeImage && !thumbFailed);
  const isElevatedState = isMenuOpen || showReactionPopover || showCommentPopover || isCommentPopoverOpen;

  const reminderPillNode = reminderText ? (
    <span class="nui-meta-pill nui-meta-pill--reminder" data-testid="link-card-reminder-pill">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <circle cx="12" cy="13" r="8" />
        <polyline points="12 9 12 13 15 15" />
      </svg>
      <span>{reminderText}</span>
      {!readOnly && (
        <button
          type="button"
          class="nui-link-card__pill-clear"
          title="清除提醒"
          aria-label="清除提醒"
          onClick={() => onClearReminder?.(index)}
        >
          <CloseIcon size={11} />
        </button>
      )}
    </span>
  ) : null;

  return (
    <div
      ref={rootRef}
      class={`nui-link-card-wrap ${isElevatedState ? 'is-menu-open' : ''} ${isCommentPopoverOpen ? 'nui-link-card-wrap--comment-open' : ''}`}
      data-testid="link-card-block"
      data-link-layout={layout}
      data-link-url={safeUrl || rawUrl}
      tabIndex={readOnly ? undefined : 0}
      onFocus={() => onFocusSelect?.(index)}
      onKeyDown={(e) => {
        if (readOnly) return;
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        if (e.key === 'Enter') {
          e.preventDefault();
          onEnter?.(index);
        } else if (e.key === 'Backspace' || e.key === 'Delete') {
          e.preventDefault();
          onDeleteBlock?.(index);
        }
      }}
      onContextMenu={
        readOnly
          ? undefined
          : (e) => {
              e.preventDefault();
              e.stopPropagation();
              onFocusSelect?.(index);
              onOpenLinkMenu?.({ x: e.clientX, y: e.clientY }, block, index);
            }
      }
    >
      {/* 主卡片本體（可點擊在新標籤頁開啟網頁） */}
      <a
        href={safeUrl || undefined}
        target="_blank"
        rel="noopener noreferrer"
        class={`nui-link-card nui-link-card--${layout} ${isLoading ? 'is-loading' : ''} ${isElevatedState ? 'is-highlighted' : ''}`}
        data-testid="link-card-anchor"
        draggable={false}
        onClick={(e) => {
          e.stopPropagation();
          onFocusSelect?.(index);
          if (!safeUrl) {
            e.preventDefault();
          }
        }}
      >
        {/* 佈局 1：小 (Small) — 精簡單行條狀 */}
        {layout === 'small' && (
          <div class="nui-link-card__small-row">
            <span class="nui-link-card__small-icon">{renderFavicon(16)}</span>
            <span class="nui-link-card__title" title={displayTitle}>
              {displayTitle}
            </span>
            <span class="nui-link-card__url nui-link-card__url--inline" title={rawUrl}>
              {displayUrl}
            </span>
          </div>
        )}

        {/* 佈局 2：標準 (Regular，預設) — 左側縮圖/Logo + 右側標題摘要 + 底部網址列 */}
        {layout === 'regular' && (
          <>
            <div class="nui-link-card__regular-body">
              {hasThumbImage ? (
                <div class="nui-link-card__thumb">
                  <img
                    src={safeImage}
                    alt={displayTitle}
                    draggable={false}
                    onError={() => setThumbFailed(true)}
                  />
                </div>
              ) : (
                <div class="nui-link-card__logo-box">
                  {safeFavicon && !faviconFailed ? (
                    <img
                      src={safeFavicon}
                      alt=""
                      draggable={false}
                      onError={() => setFaviconFailed(true)}
                    />
                  ) : (
                    renderGlobeSvg(22)
                  )}
                </div>
              )}

              <div class="nui-link-card__text">
                <div class="nui-link-card__title" title={displayTitle}>
                  {displayTitle}
                </div>
                {displayDesc && (
                  <div class="nui-link-card__desc" title={displayDesc}>
                    {displayDesc}
                  </div>
                )}
                {isLoading && !displayDesc && (
                  <div class="nui-link-card__loading-line" aria-hidden="true" />
                )}
              </div>
            </div>

            <div class="nui-link-card__footer">
              {renderFavicon(14)}
              <span class="nui-link-card__url" title={rawUrl}>
                {displayUrl}
              </span>
            </div>
          </>
        )}

        {/* 佈局 3：卡片 (Card) — 上方大封面圖 + 中間標題摘要 + 底部網址列 */}
        {layout === 'card' && (
          <>
            <div class={`nui-link-card__cover ${hasThumbImage ? '' : 'nui-link-card__cover--fallback'}`}>
              {hasThumbImage ? (
                <img
                  src={safeImage}
                  alt={displayTitle}
                  draggable={false}
                  onError={() => setThumbFailed(true)}
                />
              ) : (
                <div class="nui-link-card__cover-badge">
                  {safeFavicon && !faviconFailed ? (
                    <img
                      src={safeFavicon}
                      alt=""
                      draggable={false}
                      onError={() => setFaviconFailed(true)}
                    />
                  ) : (
                    renderGlobeSvg(34)
                  )}
                </div>
              )}
            </div>

            <div class="nui-link-card__card-body">
              <div class="nui-link-card__title" title={displayTitle}>
                {displayTitle}
              </div>
              {displayDesc && (
                <div class="nui-link-card__desc" title={displayDesc}>
                  {displayDesc}
                </div>
              )}
            </div>

            <div class="nui-link-card__footer">
              {renderFavicon(14)}
              <span class="nui-link-card__url" title={rawUrl}>
                {displayUrl}
              </span>
            </div>
          </>
        )}
      </a>

      {/* Hover 懸浮工具列（對標附圖 2 + 附圖 3 紅框：表情回應 / 留言評論 / 在新分頁開啟 / ⋯ 更多選單） */}
      <div
        class={`nui-link-card__toolbar ${isElevatedState ? 'is-visible' : ''}`}
        data-testid="link-card-hover-toolbar"
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {allowSocial && (
          <button
            type="button"
            class={`nui-link-card__tool-btn ${showReactionPopover ? 'is-active' : ''}`}
            data-testid="link-card-reaction-btn"
            title="新增表情回應"
            aria-label="新增表情回應"
            onClick={(e) => {
              e.stopPropagation();
              onFocusSelect?.(index);
              setShowCommentPopover(false);
              setShowReactionPopover((prev) => !prev);
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="11" cy="12" r="8.5" />
              <path d="M8 14s1.2 1.8 3 1.8 3-1.8 3-1.8" />
              <circle cx="8.5" cy="10" r=".8" fill="currentColor" />
              <circle cx="13.5" cy="10" r=".8" fill="currentColor" />
              <line x1="19.5" y1="3.5" x2="19.5" y2="8.5" />
              <line x1="17" y1="6" x2="22" y2="6" />
            </svg>
          </button>
        )}

        {allowSocial && (
          <button
            type="button"
            class={`nui-link-card__tool-btn ${showCommentPopover || isCommentPopoverOpen ? 'is-active' : ''}`}
            data-testid="link-card-comment-btn"
            title="新增評論"
            aria-label="新增評論"
            onClick={(e) => {
              e.stopPropagation();
              onFocusSelect?.(index);
              setShowReactionPopover(false);
              if (readOnly) {
                onOpenCommentPopover?.(block.id);
              } else {
                setShowCommentPopover((prev) => !prev);
              }
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 14a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2z" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="10" y1="10" x2="14" y2="10" />
            </svg>
          </button>
        )}

        <button
          type="button"
          class="nui-link-card__tool-btn"
          data-testid="link-card-open-external-btn"
          title="在新標籤頁中開啟連結"
          aria-label="在新標籤頁中開啟連結"
          onClick={(e) => {
            e.stopPropagation();
            openTargetInNewTab();
          }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M15 3h6v6" />
            <path d="M10 14 21 3" />
            <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
          </svg>
        </button>

        {!readOnly && (
          <button
            ref={moreBtnRef}
            type="button"
            class={`nui-link-card__tool-btn ${isMenuOpen ? 'is-active' : ''}`}
            data-testid="link-card-more-btn"
            title="更多連結選項"
            aria-label="更多連結選項"
            aria-haspopup="menu"
            aria-expanded={isMenuOpen}
            onClick={handleTriggerMoreMenu}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <circle cx="5" cy="12" r="1.8" />
              <circle cx="12" cy="12" r="1.8" />
              <circle cx="19" cy="12" r="1.8" />
            </svg>
          </button>
        )}
      </div>

      {/* 快速表情選擇氣泡 */}
      {allowSocial && showReactionPopover && (
        <div
          class="nui-link-card__popover nui-link-card__popover--reactions"
          data-testid="link-card-reaction-popover"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {QUICK_LINK_REACTIONS.map((em) => (
            <button
              key={em}
              type="button"
              class="nui-link-card__reaction-pick"
              onClick={() => {
                setShowReactionPopover(false);
                onToggleReaction?.(index, em);
              }}
            >
              {em}
            </button>
          ))}
        </div>
      )}

      {/* 卡片行內評論輸入氣泡 */}
      {!readOnly && showCommentPopover && (
        <form
          class="nui-link-card__popover nui-link-card__popover--comment"
          data-testid="link-card-comment-popover"
          onSubmit={handleSubmitComment}
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <input
            ref={commentInputRef}
            type="text"
            class="nui-link-card__comment-input"
            data-testid="link-card-comment-input"
            placeholder="輸入對此連結的評論..."
            value={commentDraft}
            onInput={(e) => setCommentDraft((e.target as HTMLInputElement).value)}
          />
          <button
            type="submit"
            class="nui-link-card__comment-submit"
            data-testid="link-card-comment-submit"
            disabled={!commentDraft.trim()}
          >
            送出
          </button>
        </form>
      )}

      {/* 卡片底部社群摘要列（提醒 / 表情膠囊 / ☺+ / [頭像] N 則評論 剛才 + 浮動評論 Popover） */}
      <BlockSocialFooter
        variant="link"
        docId={docId}
        blockId={block.id}
        blockIndex={index}
        reactions={reactions}
        comments={comments}
        readOnly={readOnly}
        canSocialInteract={allowSocial}
        isGuest={isGuest}
        leadingSlot={reminderPillNode}
        isCommentPopoverOpen={isCommentPopoverOpen}
        onOpenCommentPopover={(bid) => onOpenCommentPopover?.(bid)}
        onCloseCommentPopover={() => onCloseCommentPopover?.()}
        onToggleReaction={onToggleReaction}
        onAddComment={onAddComment}
        onRemoveComment={onRemoveComment}
        onResolveThread={onResolveComments}
        onReopenComment={onReopenComment}
        onDeleteThread={onDeleteCommentThread}
      />
    </div>
  );
}
