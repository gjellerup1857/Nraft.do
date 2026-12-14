import { h, Fragment } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { BlockCommentItem } from '../../types';
import { copyTextWithFallback } from '../../utils/inlineMarkdown';
import { toastMessage, openRightCommentsSidebar } from '../../state/ui';
import { openNotificationCenter } from '../../state/notifications';
import { CloseIcon } from '../Common/LineIcons';

const QUICK_BLOCK_REACTIONS = ['😄', '👍', '❤️', '🎉', '💡', '🔥', '👀', '🚀'];

const GUEST_DISPLAY_NAME_STORAGE_KEY = 'nraft_guest_display_name';
const VIEWER_REACTIONS_STORAGE_KEY = 'nraft_viewer_reactions';
const GUEST_ADJECTIVES = ['Olive', 'Sunny', 'Amber', 'Mint', 'Coral', 'Cobalt', 'Velvet', 'Misty'];
const GUEST_ANIMALS = ['Hippo', 'Otter', 'Fox', 'Panda', 'Seal', 'Owl', 'Koala', 'Lynx'];

export function getOrCreateGuestDisplayName(): string {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = (window.localStorage.getItem(GUEST_DISPLAY_NAME_STORAGE_KEY) || '').trim();
      if (saved) return saved.slice(0, 40);
      const adj = GUEST_ADJECTIVES[Math.floor(Math.random() * GUEST_ADJECTIVES.length)];
      const animal = GUEST_ANIMALS[Math.floor(Math.random() * GUEST_ANIMALS.length)];
      const generated = `${adj} ${animal}`;
      window.localStorage.setItem(GUEST_DISPLAY_NAME_STORAGE_KEY, generated);
      return generated;
    }
  } catch {
    // 忽略無痕模式或停用 localStorage
  }
  return 'Olive Hippo';
}

export function setGuestDisplayName(name: string): string {
  const cleaned = name.replace(/[\x00-\x1F\x7F<>]/g, '').trim().slice(0, 40);
  const finalName = cleaned || '訪客';
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(GUEST_DISPLAY_NAME_STORAGE_KEY, finalName);
    }
  } catch {
    // ignore
  }
  return finalName;
}

function readViewerReactionsMap(): Record<string, boolean> {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(VIEWER_REACTIONS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed as Record<string, boolean>;
      }
    }
  } catch {
    // ignore
  }
  return {};
}

export function hasLocalViewerReacted(docId: string, blockId: string, emoji: string): boolean {
  if (!docId || !blockId || !emoji) return false;
  const map = readViewerReactionsMap();
  return Boolean(map[`${docId}::${blockId}::${emoji}`]);
}

export function setLocalViewerReacted(
  docId: string,
  blockId: string,
  emoji: string,
  reacted: boolean
): void {
  if (!docId || !blockId || !emoji) return;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const map = readViewerReactionsMap();
      const key = `${docId}::${blockId}::${emoji}`;
      if (reacted) {
        map[key] = true;
      } else {
        delete map[key];
      }
      // 控制體積避免無限制成長
      const keys = Object.keys(map);
      if (keys.length > 500) {
        keys.slice(0, keys.length - 400).forEach((k) => delete map[k]);
      }
      window.localStorage.setItem(VIEWER_REACTIONS_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore
  }
}

const AVATAR_PALETTE = [
  '#7cb342', // 柔和草綠（對齊附圖小圓頭像質感）
  '#7c3aed',
  '#0ea5e9',
  '#f59e0b',
  '#ec4899',
  '#10b981',
  '#6366f1',
];

export function pickAuthorAvatarColor(author?: string): string {
  const name = (author || '使用者').trim();
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

export function formatCommentRelativeTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return '剛才';
  const diffMs = Date.now() - ts;
  if (diffMs < 60 * 1000) return '剛才';
  if (diffMs < 60 * 60 * 1000) return `${Math.floor(diffMs / 60000)} 分鐘前`;
  if (diffMs < 24 * 60 * 60 * 1000) return `${Math.floor(diffMs / 3600000)} 小時前`;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '剛才';
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export interface BlockSocialFooterProps {
  docId?: string;
  blockId: string;
  blockIndex: number;
  reactions: string[];
  comments: BlockCommentItem[];
  readOnly?: boolean;
  /** 即使 readOnly（未登入訪客或僅查看權限 viewer），仍允許新增表情符號與發表評論 */
  canSocialInteract?: boolean;
  /** 未登入訪客模式：顯示可選自訂訪客顯示名稱，隱藏站內通知中心跳轉 */
  isGuest?: boolean;
  isCommentPopoverOpen: boolean;
  onOpenCommentPopover: (blockId: string) => void;
  onCloseCommentPopover: () => void;
  onToggleReaction?: (index: number, emoji: string) => void;
  onAddComment?: (index: number, commentText: string) => void;
  onRemoveComment?: (index: number, commentId: string) => void;
  onResolveThread?: (index: number) => void;
  onReopenComment?: (index: number, commentId: string) => void;
  onDeleteThread?: (index: number) => void;
  /** 若由連結卡片掛載，保留相容 testId 並可選擇由外部自訂前置徽章（例如提醒膠囊） */
  variant?: 'block' | 'link';
  leadingSlot?: any;
}

export function BlockSocialFooter({
  docId,
  blockId,
  blockIndex,
  reactions,
  comments,
  readOnly = false,
  canSocialInteract,
  isGuest = false,
  isCommentPopoverOpen,
  onOpenCommentPopover,
  onCloseCommentPopover,
  onToggleReaction,
  onAddComment,
  onRemoveComment,
  onResolveThread,
  onReopenComment,
  onDeleteThread,
  variant = 'block',
  leadingSlot,
}: BlockSocialFooterProps) {
  const allowSocial = canSocialInteract !== undefined ? canSocialInteract : !readOnly;
  const [showReactionPicker, setShowReactionPicker] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showResolvedTopics, setShowResolvedTopics] = useState(false);
  const [draft, setDraft] = useState('');
  const [guestName, setGuestName] = useState<string>(() => (isGuest ? getOrCreateGuestDisplayName() : ''));
  const [editingGuestName, setEditingGuestName] = useState(false);
  const [guestNameDraft, setGuestNameDraft] = useState('');

  const rootRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const groupedReactions = useMemo(() => {
    return reactions.reduce<Array<{ emoji: string; count: number }>>((acc, em) => {
      const existing = acc.find((item) => item.emoji === em);
      if (existing) {
        existing.count += 1;
      } else {
        acc.push({ emoji: em, count: 1 });
      }
      return acc;
    }, []);
  }, [reactions]);

  const activeComments = useMemo(
    () => comments.filter((c) => !c.resolvedAt || c.resolvedAt <= 0),
    [comments]
  );
  const resolvedComments = useMemo(
    () => comments.filter((c) => Boolean(c.resolvedAt && c.resolvedAt > 0)),
    [comments]
  );

  const latestComment = activeComments.length > 0
    ? activeComments[activeComments.length - 1]
    : null;

  useEffect(() => {
    if (!isCommentPopoverOpen && !showReactionPicker) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (rootRef.current && !rootRef.current.contains(target)) {
        setShowReactionPicker(false);
        setShowMoreMenu(false);
        if (isCommentPopoverOpen) {
          onCloseCommentPopover();
        }
        return;
      }
      if (showMoreMenu && moreMenuRef.current && !moreMenuRef.current.contains(target)) {
        setShowMoreMenu(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showMoreMenu) {
          setShowMoreMenu(false);
          return;
        }
        if (showReactionPicker) {
          setShowReactionPicker(false);
          return;
        }
        if (isCommentPopoverOpen) {
          onCloseCommentPopover();
        }
      }
    };
    document.addEventListener('mousedown', handleOutside, true);
    document.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside, true);
      document.removeEventListener('keydown', handleKey, true);
    };
  }, [isCommentPopoverOpen, showReactionPicker, showMoreMenu, onCloseCommentPopover]);

  useEffect(() => {
    if (isCommentPopoverOpen && allowSocial) {
      if (isGuest) {
        setGuestName(getOrCreateGuestDisplayName());
      }
      requestAnimationFrame(() => inputRef.current?.focus());
    }
    if (!isCommentPopoverOpen) {
      setShowMoreMenu(false);
      setEditingGuestName(false);
    }
  }, [isCommentPopoverOpen, allowSocial, isGuest]);

  const hasSummaryContent =
    Boolean(leadingSlot) ||
    groupedReactions.length > 0 ||
    activeComments.length > 0 ||
    isCommentPopoverOpen;

  if (!hasSummaryContent) return null;

  const handleCopyBlockLink = () => {
    setShowMoreMenu(false);
    if (!docId) return;
    const base =
      typeof window !== 'undefined' && window.location
        ? `${window.location.origin}${window.location.pathname}`
        : '';
    const link = `${base}#doc=${encodeURIComponent(docId)}&block=${encodeURIComponent(blockId)}`;
    void copyTextWithFallback(link).then((ok) => {
      toastMessage.value = {
        text: ok ? '已複製評論區塊連結' : '複製連結失敗，請手動複製',
      };
    });
  };

  const handleSubmitDraft = (e: Event) => {
    e.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned || !allowSocial) return;
    onAddComment?.(blockIndex, cleaned);
    setDraft('');
  };

  const handleCommitGuestName = () => {
    const saved = setGuestDisplayName(guestNameDraft);
    setGuestName(saved);
    setEditingGuestName(false);
  };

  const isLinkVariant = variant === 'link';

  return (
    <div
      ref={rootRef}
      class={`nui-block-social-footer ${isLinkVariant ? 'nui-block-social-footer--link' : ''}`}
      data-testid={isLinkVariant ? 'link-card-social-footer' : `block-social-footer-${blockId}`}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {/* 圖片 1：極簡表情膠囊 + ☺+ 新增表情 + [頭像] N 則評論 剛才 */}
      <div class="nui-block-social-bar">
        {leadingSlot}

        {groupedReactions.map((r) => {
          const isViewerMine = readOnly && docId ? hasLocalViewerReacted(docId, blockId, r.emoji) : false;
          return (
            <button
              key={r.emoji}
              type="button"
              class={`nui-block-reaction-pill ${isViewerMine ? 'nui-block-reaction-pill--mine' : ''} ${isLinkVariant ? 'nui-meta-pill nui-meta-pill--reaction nui-link-card__reaction-pill' : ''}`}
              data-testid={
                isLinkVariant
                  ? `link-card-reaction-pill-${r.emoji}`
                  : `block-reaction-pill-${blockId}-${r.emoji}`
              }
              title={!allowSocial ? r.emoji : isViewerMine ? '點擊收回表情回應' : '點擊切換表情回應'}
              disabled={!allowSocial}
              onClick={() => allowSocial && onToggleReaction?.(blockIndex, r.emoji)}
            >
              <span class="nui-block-reaction-pill__emoji">{r.emoji}</span>
              <span class="nui-block-reaction-pill__count">{r.count}</span>
            </button>
          );
        })}

        {/* 圖片 1：表情列旁快速新增表情符號按鈕（☺+）— 未登入與唯讀檢視者亦可使用 */}
        {allowSocial && groupedReactions.length > 0 && onToggleReaction && (
          <div class="nui-block-reaction-add-wrap">
            <button
              type="button"
              class={`nui-block-reaction-add-btn ${showReactionPicker ? 'is-active' : ''}`}
              title="新增表情回應"
              aria-label="新增表情回應"
              data-testid={`block-add-reaction-btn-${blockId}`}
              onClick={() => setShowReactionPicker((prev) => !prev)}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 12a9 9 0 1 1-9-9" />
                <path d="M8.5 14.2s1.2 1.8 3.5 1.8 3.5-1.8 3.5-1.8" />
                <circle cx="9" cy="10" r=".8" fill="currentColor" stroke="none" />
                <circle cx="15" cy="10" r=".8" fill="currentColor" stroke="none" />
                <line x1="19" y1="3.5" x2="19" y2="8.5" />
                <line x1="16.5" y1="6" x2="21.5" y2="6" />
              </svg>
            </button>

            {showReactionPicker && (
              <div
                class="nui-block-reaction-picker"
                data-testid={`block-reaction-picker-${blockId}`}
              >
                {QUICK_BLOCK_REACTIONS.map((em) => (
                  <button
                    key={em}
                    type="button"
                    class="nui-block-reaction-picker__item"
                    onClick={() => {
                      onToggleReaction(blockIndex, em);
                      setShowReactionPicker(false);
                    }}
                  >
                    {em}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 圖片 1 & 2：[小圓頭像] N 則評論  剛才 */}
        {activeComments.length > 0 && (
          <button
            type="button"
            class={`nui-block-comment-summary-btn ${isCommentPopoverOpen ? 'is-open' : ''}`}
            data-testid={isLinkVariant ? 'link-card-comment-count-pill' : `block-comment-summary-btn-${blockId}`}
            title="檢視或回覆評論"
            onClick={() => {
              if (isCommentPopoverOpen) {
                onCloseCommentPopover();
              } else {
                onOpenCommentPopover(blockId);
              }
            }}
          >
            <span
              class="nui-block-comment-summary-btn__avatar"
              style={{ backgroundColor: pickAuthorAvatarColor(latestComment?.author) }}
              aria-hidden="true"
            >
              {(latestComment?.author || '使').trim().slice(0, 1).toUpperCase()}
            </span>
            <span class="nui-block-comment-summary-btn__count">
              {activeComments.length} 則評論
            </span>
            <span class="nui-block-comment-summary-btn__time">
              {formatCommentRelativeTime(latestComment?.createdAt)}
            </span>
          </button>
        )}
      </div>

      {/* 圖片 2 & 3：浮動「評論」討論串 Popover 卡片 */}
      {isCommentPopoverOpen && (
        <div
          class="nui-block-comment-popover"
          role="dialog"
          aria-label="評論討論串"
          data-testid={`block-comment-popover-${blockId}`}
        >
          <div class="nui-block-comment-popover__header">
            <span class="nui-block-comment-popover__title">評論</span>

            <div class="nui-block-comment-popover__actions">
              {/* 圖片 3：⋯ 更多選項選單 */}
              <div ref={moreMenuRef} class="nui-block-comment-more-wrap">
                <button
                  type="button"
                  class={`nui-block-comment-icon-btn ${showMoreMenu ? 'is-active' : ''}`}
                  title="更多評論操作"
                  aria-label="更多評論操作"
                  aria-haspopup="menu"
                  aria-expanded={showMoreMenu}
                  data-testid="block-comment-more-btn"
                  onClick={() => setShowMoreMenu((prev) => !prev)}
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <circle cx="5" cy="12" r="1.8" />
                    <circle cx="12" cy="12" r="1.8" />
                    <circle cx="19" cy="12" r="1.8" />
                  </svg>
                </button>

                {showMoreMenu && (
                  <div
                    class="nui-block-comment-more-menu"
                    role="menu"
                    data-testid="block-comment-more-menu"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      class="nui-block-comment-more-menu__item"
                      data-testid="block-comment-copy-link"
                      onClick={handleCopyBlockLink}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                        <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                      </svg>
                      <span>複製連結</span>
                    </button>

                    {!readOnly && activeComments.length > 0 && onDeleteThread && (
                      <button
                        type="button"
                        role="menuitem"
                        class="nui-block-comment-more-menu__item nui-block-comment-more-menu__item--danger"
                        data-testid="block-comment-delete-thread"
                        onClick={() => {
                          setShowMoreMenu(false);
                          onDeleteThread(blockIndex);
                          onCloseCommentPopover();
                        }}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <polyline points="3 6 5 6 21 6" />
                          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                        </svg>
                        <span>刪除討論串</span>
                      </button>
                    )}

                    <div class="nui-block-comment-more-menu__divider" />

                    <button
                      type="button"
                      role="menuitem"
                      class="nui-block-comment-more-menu__item"
                      data-testid="block-comment-toggle-resolved"
                      onClick={() => {
                        setShowResolvedTopics((prev) => !prev);
                        setShowMoreMenu(false);
                      }}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <circle cx="12" cy="12" r="9" />
                        <polyline points="9 12 11 14 15 10" />
                      </svg>
                      <span>
                        {showResolvedTopics
                          ? '隱藏已解決的主題'
                          : `顯示已解決的主題${resolvedComments.length > 0 ? ` (${resolvedComments.length})` : ''}`}
                      </span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      class="nui-block-comment-more-menu__item"
                      data-testid="block-comment-open-sidebar"
                      onClick={() => {
                        setShowMoreMenu(false);
                        openRightCommentsSidebar();
                      }}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <rect x="3" y="3" width="18" height="18" rx="3" ry="3" />
                        <line x1="15" y1="3" x2="15" y2="21" />
                      </svg>
                      <span>在評論側邊欄檢視</span>
                    </button>

                    {!isGuest && (
                      <button
                        type="button"
                        role="menuitem"
                        class="nui-block-comment-more-menu__item"
                        data-testid="block-comment-open-notifications"
                        onClick={() => {
                          setShowMoreMenu(false);
                          onCloseCommentPopover();
                          openNotificationCenter({
                            tab: 'activity',
                            focusDocId: docId,
                            focusBlockId: blockId,
                          });
                        }}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                        </svg>
                        <span>在通知中心檢視</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* 圖片 2：圓框勾選 — 標記此討論串為已解決 */}
              {!readOnly && onResolveThread && (
                <button
                  type="button"
                  class="nui-block-comment-icon-btn"
                  title="解決此討論串"
                  aria-label="解決此討論串"
                  disabled={activeComments.length === 0}
                  data-testid="block-comment-resolve-thread"
                  onClick={() => {
                    onResolveThread(blockIndex);
                    onCloseCommentPopover();
                  }}
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="9" />
                    <polyline points="8.5 12.2 11 14.5 15.5 9.8" />
                  </svg>
                </button>
              )}

              {/* 圖片 2：灰色圓形關閉按鈕 × */}
              <button
                type="button"
                class="nui-block-comment-close-btn"
                title="關閉評論"
                aria-label="關閉評論"
                data-testid="block-comment-close-btn"
                onClick={onCloseCommentPopover}
              >
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>
          </div>

          <div class="nui-block-comment-popover__list" data-testid="block-comment-thread-list">
            {activeComments.length > 0 ? (
              activeComments.map((cmt) => {
                const author = cmt.author || '使用者';
                return (
                  <div key={cmt.id} class="nui-block-comment-thread-item" data-testid={`block-comment-item-${cmt.id}`}>
                    <span
                      class="nui-block-comment-thread-item__avatar"
                      style={{ backgroundColor: pickAuthorAvatarColor(author) }}
                      aria-hidden="true"
                    >
                      {author.trim().slice(0, 1).toUpperCase()}
                    </span>
                    <div class="nui-block-comment-thread-item__body">
                      <div class="nui-block-comment-thread-item__meta">
                        <span class="nui-block-comment-thread-item__author">{author}</span>
                        <span class="nui-block-comment-thread-item__dot">·</span>
                        <span class="nui-block-comment-thread-item__time">
                          {formatCommentRelativeTime(cmt.createdAt)}
                        </span>
                      </div>
                      <div class="nui-block-comment-thread-item__text">{cmt.content}</div>
                    </div>
                    {!readOnly && onRemoveComment && (
                      <button
                        type="button"
                        class="nui-block-comment-thread-item__del"
                        title="刪除此評論"
                        aria-label="刪除此評論"
                        onClick={() => onRemoveComment(blockIndex, cmt.id)}
                      >
                        <CloseIcon size={12} />
                      </button>
                    )}
                  </div>
                );
              })
            ) : (
              !showResolvedTopics && (
                <div class="nui-block-comment-popover__empty">
                  尚無進行中的評論，於下方輸入以開始討論
                </div>
              )
            )}

            {showResolvedTopics && (
              <div class="nui-block-comment-resolved-section" data-testid="block-comment-resolved-list">
                <div class="nui-block-comment-resolved-section__title">
                  已解決的主題 ({resolvedComments.length})
                </div>
                {resolvedComments.length > 0 ? (
                  resolvedComments.map((cmt) => {
                    const author = cmt.author || '使用者';
                    return (
                      <div key={cmt.id} class="nui-block-comment-thread-item nui-block-comment-thread-item--resolved">
                        <span
                          class="nui-block-comment-thread-item__avatar"
                          style={{ backgroundColor: pickAuthorAvatarColor(author) }}
                          aria-hidden="true"
                        >
                          {author.trim().slice(0, 1).toUpperCase()}
                        </span>
                        <div class="nui-block-comment-thread-item__body">
                          <div class="nui-block-comment-thread-item__meta">
                            <span class="nui-block-comment-thread-item__author">{author}</span>
                            <span class="nui-block-comment-thread-item__dot">·</span>
                            <span class="nui-block-comment-thread-item__time">已解決</span>
                          </div>
                          <div class="nui-block-comment-thread-item__text">{cmt.content}</div>
                        </div>
                        {!readOnly && onReopenComment && (
                          <button
                            type="button"
                            class="nui-block-comment-reopen-btn"
                            data-testid={`block-comment-reopen-${cmt.id}`}
                            onClick={() => onReopenComment(blockIndex, cmt.id)}
                          >
                            重新開啟
                          </button>
                        )}
                      </div>
                    );
                  })
                ) : (
                  <div class="nui-block-comment-popover__empty">尚無已解決的討論主題</div>
                )}
              </div>
            )}
          </div>

          {/* 圖片 2：底部「輸入你的評論」輸入列（未登入訪客與僅查看檢視者亦可直接留言） */}
          {allowSocial && onAddComment && (
            <div class="nui-block-comment-popover__composer-wrap">
              {isGuest && (
                <div class="nui-block-comment-guest-bar" data-testid="block-comment-guest-bar">
                  {editingGuestName ? (
                    <div class="nui-block-comment-guest-bar__editor">
                      <input
                        type="text"
                        class="nui-block-comment-guest-bar__input"
                        data-testid="block-comment-guest-name-input"
                        maxLength={40}
                        placeholder="輸入訪客暱稱..."
                        value={guestNameDraft}
                        onInput={(e) => setGuestNameDraft((e.target as HTMLInputElement).value)}
                        onKeyDown={(e) => {
                          if (e.isComposing || e.keyCode === 229) return;
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleCommitGuestName();
                          } else if (e.key === 'Escape') {
                            e.stopPropagation();
                            setEditingGuestName(false);
                          }
                        }}
                      />
                      <button
                        type="button"
                        class="nui-block-comment-guest-bar__save"
                        data-testid="block-comment-guest-name-save"
                        onClick={handleCommitGuestName}
                      >
                        套用
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      class="nui-block-comment-guest-bar__badge"
                      data-testid="block-comment-guest-name-btn"
                      title="點擊自訂訪客顯示名稱"
                      onClick={() => {
                        setGuestNameDraft(guestName || getOrCreateGuestDisplayName());
                        setEditingGuestName(true);
                      }}
                    >
                      <span
                        class="nui-block-comment-guest-bar__dot"
                        style={{ backgroundColor: pickAuthorAvatarColor(guestName) }}
                        aria-hidden="true"
                      />
                      <span>以 {guestName || '訪客'} 身分評論</span>
                      <span class="nui-block-comment-guest-bar__edit">更改</span>
                    </button>
                  )}
                </div>
              )}
              <form
                class="nui-block-comment-popover__composer"
                onSubmit={handleSubmitDraft}
              >
                <input
                  ref={inputRef}
                  type="text"
                  class="nui-block-comment-popover__input"
                  placeholder="輸入你的評論"
                  value={draft}
                  data-testid="block-comment-input"
                  onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
                  onKeyDown={(e) => {
                    if (e.isComposing || e.keyCode === 229) return;
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      onCloseCommentPopover();
                    }
                  }}
                />
                {draft.trim().length > 0 && (
                  <button
                    type="submit"
                    class="nui-block-comment-popover__submit"
                    data-testid="block-comment-submit"
                  >
                    送出
                  </button>
                )}
              </form>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * 唯讀／未登入檢視模式下的區塊右側 Hover 快捷社群操作列（新增第一個表情 / 開啟評論討論串）
 */
export interface BlockSocialHoverActionsProps {
  blockId: string;
  blockIndex: number;
  isCommentPopoverOpen: boolean;
  onToggleReaction?: (index: number, emoji: string) => void;
  onOpenCommentPopover?: (blockId: string) => void;
}

export function BlockSocialHoverActions({
  blockId,
  blockIndex,
  isCommentPopoverOpen,
  onToggleReaction,
  onOpenCommentPopover,
}: BlockSocialHoverActionsProps) {
  const [showPicker, setShowPicker] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setShowPicker(false);
  }, [blockId]);

  useEffect(() => {
    if (!showPicker) return;
    const handleOutside = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setShowPicker(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowPicker(false);
    };
    document.addEventListener('mousedown', handleOutside, true);
    document.addEventListener('keydown', handleEsc, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside, true);
      document.removeEventListener('keydown', handleEsc, true);
    };
  }, [showPicker]);

  return (
    <div
      ref={wrapRef}
      class={`nui-block-social-hover-actions ${showPicker || isCommentPopoverOpen ? 'is-visible' : ''}`}
      data-testid={`block-social-hover-actions-${blockId}`}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {onToggleReaction && (
        <button
          type="button"
          class={`nui-block-social-hover-actions__btn ${showPicker ? 'is-active' : ''}`}
          data-testid={`block-hover-add-reaction-${blockId}`}
          title="新增表情回應"
          aria-label="新增表情回應"
          onClick={(e) => {
            setShowPicker((prev) => !prev);
            (e.currentTarget as HTMLButtonElement).blur();
          }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-9-9" />
            <path d="M8.5 14.2s1.2 1.8 3.5 1.8 3.5-1.8 3.5-1.8" />
            <circle cx="9" cy="10" r=".8" fill="currentColor" stroke="none" />
            <circle cx="15" cy="10" r=".8" fill="currentColor" stroke="none" />
            <line x1="19" y1="3.5" x2="19" y2="8.5" />
            <line x1="16.5" y1="6" x2="21.5" y2="6" />
          </svg>
        </button>
      )}
      {onOpenCommentPopover && (
        <button
          type="button"
          class={`nui-block-social-hover-actions__btn ${isCommentPopoverOpen ? 'is-active' : ''}`}
          data-testid={`block-hover-add-comment-${blockId}`}
          title="新增評論"
          aria-label="新增評論"
          onClick={(e) => {
            setShowPicker(false);
            (e.currentTarget as HTMLButtonElement).blur();
            onOpenCommentPopover(blockId);
          }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 14a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2z" />
            <line x1="12" y1="8.5" x2="12" y2="12.5" />
            <line x1="10" y1="10.5" x2="14" y2="10.5" />
          </svg>
        </button>
      )}
      {showPicker && onToggleReaction && (
        <div
          class="nui-block-reaction-picker nui-block-reaction-picker--hover-right"
          data-testid={`block-hover-reaction-picker-${blockId}`}
        >
          {QUICK_BLOCK_REACTIONS.map((em) => (
            <button
              key={em}
              type="button"
              class="nui-block-reaction-picker__item"
              onClick={(e) => {
                onToggleReaction(blockIndex, em);
                setShowPicker(false);
                (e.currentTarget as HTMLButtonElement).blur();
              }}
            >
              {em}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
