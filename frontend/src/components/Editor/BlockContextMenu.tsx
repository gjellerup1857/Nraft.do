import { h, Fragment } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Block } from '../../types';
import { CheckIcon, ChevronRightIcon, SparklesIcon } from '../Common/LineIcons';

export interface BlockContextMenuProps {
  x: number;
  y: number;
  block: Block;
  index: number;
  onClose: () => void;
  onOpenCardStyle?: (block: Block, index: number) => void;
  onConvertType?: (index: number, newType: 'card' | 'page') => void;
  onConvertTodoToDetail?: (index: number) => void;
  onOpenTodoDetail?: (subDocId: string, title: string) => void;
  onAddComment?: (index: number) => void;
  onAddReaction?: (index: number, reaction: string) => void;
  onSetReminder?: (index: number, reminder: string) => void;
  onInsertAbove?: (index: number) => void;
  onInsertBelow?: (index: number) => void;
  onCopyLink?: (block: Block) => void;
  onDelete?: (index: number) => void;
  activeMarkPlugins?: Array<{ id: string; name: string; label: string }>;
  onTogglePluginMark?: (blockId: string, pluginId: string) => void;
}

const QUICK_REACTIONS = ['😄', '👍', '❤️', '🎉', '💡', '🔥', '👀', '🚀'];
const REMINDER_OPTIONS = [
  { id: 'today', label: '今天稍後 (18:00)' },
  { id: 'tomorrow', label: '明天上午 (09:00)' },
  { id: 'next_week', label: '下週一 (09:00)' },
  { id: 'clear', label: '清除提醒' },
];

export function BlockContextMenu({
  x,
  y,
  block,
  index,
  onClose,
  onOpenCardStyle,
  onConvertType,
  onConvertTodoToDetail,
  onOpenTodoDetail,
  onAddComment,
  onAddReaction,
  onSetReminder,
  onInsertAbove,
  onInsertBelow,
  onCopyLink,
  onDelete,
  activeMarkPlugins,
  onTogglePluginMark,
}: BlockContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const subCloseTimerRef = useRef<number | null>(null);
  const [showReactionSub, setShowReactionSub] = useState(false);
  const [showReminderSub, setShowReminderSub] = useState(false);
  const [openSubLeft, setOpenSubLeft] = useState(false);
  const [coords, setCoords] = useState({ left: x, top: y });

  const cancelSubClose = () => {
    if (subCloseTimerRef.current !== null) {
      window.clearTimeout(subCloseTimerRef.current);
      subCloseTimerRef.current = null;
    }
  };

  const scheduleSubClose = (target: 'reaction' | 'reminder') => {
    cancelSubClose();
    subCloseTimerRef.current = window.setTimeout(() => {
      if (target === 'reaction') setShowReactionSub(false);
      else setShowReminderSub(false);
      subCloseTimerRef.current = null;
    }, 160);
  };

  useEffect(() => () => cancelSubClose(), []);

  const isCard = block.type === 'card' || block.meta?.group === 'card';
  const isTodo = block.type === 'todo';
  const todoSubDocId = isTodo && typeof block.meta?.subDocId === 'string' ? block.meta.subDocId.trim() : '';

  // 視窗邊界防溢出定位（並計算子選單是否應向左展開避免超出右側邊界）
  useEffect(() => {
    if (menuRef.current) {
      const rect = menuRef.current.getBoundingClientRect();
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;

      let nextLeft = x;
      let nextTop = y;

      if (x + rect.width > viewportWidth - 16) {
        nextLeft = Math.max(16, viewportWidth - rect.width - 16);
      }
      if (y + rect.height > viewportHeight - 16) {
        nextTop = Math.max(16, y - rect.height);
      }

      setCoords({ left: nextLeft, top: nextTop });
      setOpenSubLeft(nextLeft + rect.width + 260 > viewportWidth - 12);
    }
  }, [x, y]);

  // 點擊外部與 Esc 鍵關閉
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    document.addEventListener('mousedown', handleClickOutside, true);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside, true);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [onClose]);

  return (
    <div
      ref={menuRef}
      class="nui-block-context-menu"
      style={{
        position: 'fixed',
        left: `${coords.left}px`,
        top: `${coords.top}px`,
        zIndex: 30000,
      }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {/* 0. 待辦任務專屬操作：開啟詳情頁 / 轉換為含詳情頁的任務 */}
      {isTodo && todoSubDocId && onOpenTodoDetail && (
        <div
          class="nui-block-context-menu__item"
          data-testid="block-context-open-todo-detail"
          onClick={() => {
            onClose();
            // 已存在詳情頁只導航不強推母頁舊標題，避免倒蓋詳情頁最新標題
            onOpenTodoDetail(todoSubDocId, '');
          }}
        >
          <span class="nui-block-context-menu__icon">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9.5" />
              <path d="M8.5 12h7" />
              <path d="M12.5 8.5L16 12l-3.5 3.5" />
            </svg>
          </span>
          <span class="nui-block-context-menu__label">開啟任務詳情頁</span>
        </div>
      )}
      {isTodo && !todoSubDocId && onConvertTodoToDetail && (
        <div
          class="nui-block-context-menu__item"
          data-testid="block-context-convert-todo-detail"
          onClick={() => {
            onClose();
            onConvertTodoToDetail(index);
          }}
        >
          <span class="nui-block-context-menu__icon">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9.5" />
              <path d="M8.5 12h7" />
              <path d="M12.5 8.5L16 12l-3.5 3.5" />
            </svg>
          </span>
          <span class="nui-block-context-menu__label">轉換為含詳情頁的任務</span>
        </div>
      )}
      {isTodo && (onOpenTodoDetail || onConvertTodoToDetail) && (
        <div class="nui-block-context-menu__divider" />
      )}

      {/* 1. 卡片樣式 (開啟 CardStyleModal) */}
      <div
        class="nui-block-context-menu__item"
        onClick={() => {
          onClose();
          onOpenCardStyle?.(block, index);
        }}
        title="調整卡片外觀版型與自訂背景"
      >
        <span class="nui-block-context-menu__icon">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
            <circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
            <circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
            <circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
            <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" />
          </svg>
        </span>
        <span class="nui-block-context-menu__label">卡片樣式</span>
      </div>

      {/* 2. 轉換為頁面 / 轉換為卡片 */}
      <div
        class="nui-block-context-menu__item"
        onClick={() => {
          onClose();
          onConvertType?.(index, isCard ? 'page' : 'card');
        }}
        title={isCard ? '切換為極簡子頁面條目' : '切換為精美豐富卡片外觀'}
      >
        <span class="nui-block-context-menu__icon">
          {isCard ? (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="16" y1="13" x2="8" y2="13" />
              <line x1="16" y1="17" x2="8" y2="17" />
              <polyline points="10 9 9 9 8 9" />
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
              <line x1="3" y1="9" x2="21" y2="9" />
              <line x1="9" y1="21" x2="9" y2="9" />
            </svg>
          )}
        </span>
        <span class="nui-block-context-menu__label">
          {isCard ? '轉換為頁面' : '轉換為卡片'}
        </span>
      </div>

      <div class="nui-block-context-menu__divider" />

      {/* 3. 新增評論 */}
      <div
        class="nui-block-context-menu__item"
        data-testid="block-context-add-comment"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onClose();
          onAddComment?.(index);
        }}
      >
        <span class="nui-block-context-menu__icon">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
        </span>
        <span class="nui-block-context-menu__label">新增評論</span>
      </div>

      {/* 4. 表情回應 */}
      <div
        class="nui-block-context-menu__item nui-block-context-menu__item--has-sub"
        data-testid="block-context-add-reaction"
        onMouseDown={(e) => e.stopPropagation()}
        onMouseEnter={() => {
          cancelSubClose();
          setShowReminderSub(false);
          setShowReactionSub(true);
        }}
        onMouseLeave={() => scheduleSubClose('reaction')}
        onClick={(e) => {
          e.stopPropagation();
          cancelSubClose();
          setShowReminderSub(false);
          setShowReactionSub(true);
        }}
      >
        <span class="nui-block-context-menu__icon">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="10" />
            <path d="M8 14s1.5 2 4 2 4-2 4-2" />
            <line x1="9" y1="9" x2="9.01" y2="9" stroke-width="2.5" />
            <line x1="15" y1="9" x2="15.01" y2="9" stroke-width="2.5" />
          </svg>
        </span>
        <span class="nui-block-context-menu__label">表情回應</span>
        <span class="nui-block-context-menu__arrow"><ChevronRightIcon size={13} /></span>

        {showReactionSub && (
          <div
            class={`nui-block-context-menu__sub nui-block-context-menu__sub--reactions ${openSubLeft ? 'nui-block-context-menu__sub--left' : ''}`}
            data-testid="block-context-reaction-sub"
            onMouseEnter={cancelSubClose}
            onMouseLeave={() => scheduleSubClose('reaction')}
          >
            {QUICK_REACTIONS.map((em) => (
              <button
                key={em}
                type="button"
                class="reaction-pick-btn"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  cancelSubClose();
                  onClose();
                  onAddReaction?.(index, em);
                }}
              >
                {em}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 5. 提醒我... */}
      <div
        class="nui-block-context-menu__item nui-block-context-menu__item--has-sub"
        onMouseDown={(e) => e.stopPropagation()}
        onMouseEnter={() => {
          cancelSubClose();
          setShowReactionSub(false);
          setShowReminderSub(true);
        }}
        onMouseLeave={() => scheduleSubClose('reminder')}
        onClick={(e) => {
          e.stopPropagation();
          cancelSubClose();
          setShowReactionSub(false);
          setShowReminderSub(true);
        }}
      >
        <span class="nui-block-context-menu__icon">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="10" />
            <polyline points="12 6 12 12 16 14" />
          </svg>
        </span>
        <span class="nui-block-context-menu__label">提醒我...</span>
        <span class="nui-block-context-menu__arrow"><ChevronRightIcon size={13} /></span>

        {showReminderSub && (
          <div
            class={`nui-block-context-menu__sub nui-block-context-menu__sub--reminder ${openSubLeft ? 'nui-block-context-menu__sub--left' : ''}`}
            onMouseEnter={cancelSubClose}
            onMouseLeave={() => scheduleSubClose('reminder')}
          >
            {REMINDER_OPTIONS.map((opt) => (
              <div
                key={opt.id}
                class="nui-block-context-menu__item"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  cancelSubClose();
                  onClose();
                  onSetReminder?.(index, opt.id === 'clear' ? '' : opt.label);
                }}
              >
                <span>{opt.label}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 5.5 已啟用區塊標記插件協議動作（N-5） */}
      {Array.isArray(activeMarkPlugins) && activeMarkPlugins.length > 0 && onTogglePluginMark && (
        <Fragment>
          <div class="nui-block-context-menu__divider" />
          {activeMarkPlugins.map((plugin) => {
            const isMarked = Boolean(block.meta?.pluginMarks?.[plugin.id]);
            const displayLabel = plugin.label || plugin.name;
            return (
              <div
                key={plugin.id}
                class="nui-block-context-menu__item"
                data-testid={`block-context-plugin-mark-${plugin.id}`}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onClose();
                  onTogglePluginMark(block.id, plugin.id);
                }}
              >
                <span class="nui-block-context-menu__icon">
                  {isMarked ? <CheckIcon size={15} /> : <SparklesIcon size={15} />}
                </span>
                <span class="nui-block-context-menu__label">
                  {isMarked ? `取消 ${displayLabel} 標記` : `標記至 ${displayLabel}`}
                </span>
              </div>
            );
          })}
        </Fragment>
      )}

      <div class="nui-block-context-menu__divider" />

      {/* 6. 在上方插入區塊 */}
      <div
        class="nui-block-context-menu__item"
        onClick={() => {
          onClose();
          onInsertAbove?.(index);
        }}
      >
        <span class="nui-block-context-menu__icon">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <line x1="12" y1="19" x2="12" y2="5" />
            <polyline points="5 12 12 5 19 12" />
          </svg>
        </span>
        <span class="nui-block-context-menu__label">在上方插入區塊</span>
      </div>

      {/* 7. 在下方插入區塊 */}
      <div
        class="nui-block-context-menu__item"
        onClick={() => {
          onClose();
          onInsertBelow?.(index);
        }}
      >
        <span class="nui-block-context-menu__icon">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <line x1="12" y1="5" x2="12" y2="19" />
            <polyline points="19 12 12 19 5 12" />
          </svg>
        </span>
        <span class="nui-block-context-menu__label">在下方插入區塊</span>
      </div>

      <div class="nui-block-context-menu__divider" />

      {/* 8. 複製區塊連結 */}
      <div
        class="nui-block-context-menu__item"
        onClick={() => {
          onClose();
          onCopyLink?.(block);
        }}
      >
        <span class="nui-block-context-menu__icon">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
            <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
          </svg>
        </span>
        <span class="nui-block-context-menu__label">複製區塊連結</span>
      </div>

      <div class="nui-block-context-menu__divider" />

      {/* 9. 刪除 */}
      <div
        class="nui-block-context-menu__item nui-block-context-menu__item--danger"
        onClick={() => {
          onClose();
          onDelete?.(index);
        }}
      >
        <span class="nui-block-context-menu__icon">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6" />
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
            <line x1="10" y1="11" x2="10" y2="17" />
            <line x1="14" y1="11" x2="14" y2="17" />
          </svg>
        </span>
        <span class="nui-block-context-menu__label">刪除</span>
      </div>
    </div>
  );
}
