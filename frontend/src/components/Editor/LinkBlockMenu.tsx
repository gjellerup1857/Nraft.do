import { h } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Block, LinkCardLayout } from '../../types';

export interface LinkBlockMenuProps {
  x: number;
  y: number;
  block: Block;
  index: number;
  isReloading?: boolean;
  onClose: () => void;
  onChangeLayout: (index: number, layout: LinkCardLayout) => void;
  onRenameLink: (block: Block, index: number) => void;
  onReloadLinkInfo: (block: Block, index: number) => void;
  onConvertToTextLink: (block: Block, index: number) => void;
  onSetReminder: (
    index: number,
    preset: 'today' | 'tomorrow' | 'next_week' | 'clear' | 'custom',
    customDateTimeLocal?: string
  ) => void;
  onInsertAbove: (index: number) => void;
  onInsertBelow: (index: number) => void;
  onOpenInNewTab: (block: Block) => void;
  onCopyUrl: (block: Block) => void;
  onCopyBlockLink: (block: Block) => void;
  onDelete: (index: number) => void;
}

const REMINDER_PRESETS: Array<{
  id: 'today' | 'tomorrow' | 'next_week';
  label: string;
}> = [
  { id: 'today', label: '今天稍後 (18:00)' },
  { id: 'tomorrow', label: '明天上午 (09:00)' },
  { id: 'next_week', label: '下週一 (09:00)' },
];

/**
 * 網頁連結卡片專屬下拉選單（1:1 還原附圖 3 + 附圖 4 所有功能項目與圖示）
 */
export function LinkBlockMenu({
  x,
  y,
  block,
  index,
  isReloading = false,
  onClose,
  onChangeLayout,
  onRenameLink,
  onReloadLinkInfo,
  onConvertToTextLink,
  onSetReminder,
  onInsertAbove,
  onInsertBelow,
  onOpenInNewTab,
  onCopyUrl,
  onCopyBlockLink,
  onDelete,
}: LinkBlockMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const reminderTriggerRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState({ left: x, top: y });
  const [showReminderSub, setShowReminderSub] = useState(false);
  const [flipSubLeft, setFlipSubLeft] = useState(false);
  const [customReminderVal, setCustomReminderVal] = useState('');

  const currentLayout: LinkCardLayout =
    block.meta?.linkLayout === 'small' || block.meta?.linkLayout === 'card'
      ? block.meta.linkLayout
      : 'regular';
  const hasReminder = Boolean(block.meta?.reminder || block.meta?.reminderAt);

  // 視窗邊界防溢出定位（自動翻轉 X/Y 避免截斷）
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let nextLeft = x;
    let nextTop = y;

    if (nextLeft + rect.width > vw - 12) {
      nextLeft = Math.max(12, vw - rect.width - 12);
    }
    if (nextLeft < 12) nextLeft = 12;

    if (nextTop + rect.height > vh - 12) {
      nextTop = Math.max(12, vh - rect.height - 12);
    }
    if (nextTop < 12) nextTop = 12;

    setCoords({ left: nextLeft, top: nextTop });
    setFlipSubLeft(nextLeft + rect.width + 216 > vw - 12);
  }, [x, y]);

  // 點擊外部、Esc 關閉與方向鍵無障礙巡覽
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (showReminderSub) {
          setShowReminderSub(false);
          reminderTriggerRef.current?.focus();
        } else {
          onClose();
        }
        return;
      }
      if (!menuRef.current || !menuRef.current.contains(document.activeElement)) return;
      if (document.activeElement?.tagName === 'INPUT') return;

      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
        const items = Array.from(
          menuRef.current.querySelectorAll<HTMLElement>(':scope > .nui-link-menu__list > button.nui-link-menu__item, :scope > .nui-link-menu__list > .nui-link-menu__item--has-sub')
        );
        if (items.length === 0) return;
        const curIdx = items.indexOf(document.activeElement as HTMLElement);
        let nextIdx = 0;
        if (e.key === 'Home') nextIdx = 0;
        else if (e.key === 'End') nextIdx = items.length - 1;
        else if (e.key === 'ArrowDown') nextIdx = curIdx < 0 ? 0 : (curIdx + 1) % items.length;
        else nextIdx = curIdx < 0 ? items.length - 1 : (curIdx - 1 + items.length) % items.length;
        e.preventDefault();
        items[nextIdx]?.focus();
      }
    };

    document.addEventListener('mousedown', handleClickOutside, true);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside, true);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [onClose, showReminderSub]);

  const handleSelectLayout = (layout: LinkCardLayout) => {
    onClose();
    onChangeLayout(index, layout);
  };

  return (
    <div
      ref={menuRef}
      class="nui-link-menu"
      data-testid="link-block-menu"
      role="menu"
      aria-label="連結卡片選單"
      style={{
        position: 'fixed',
        left: `${coords.left}px`,
        top: `${coords.top}px`,
        zIndex: 30020,
      }}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <div class="nui-link-menu__list">
        {/* 1. 佈局切換：小 / 標準 / 卡片 */}
        <button
          type="button"
          role="menuitemradio"
          aria-checked={currentLayout === 'small'}
          data-testid="link-menu-layout-small"
          class={`nui-link-menu__item ${currentLayout === 'small' ? 'is-active' : ''}`}
          onClick={() => handleSelectLayout('small')}
        >
          <span class="nui-link-menu__icon" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="6" width="18" height="12" rx="2.5" />
              <line x1="7" y1="12" x2="17" y2="12" />
            </svg>
          </span>
          <span class="nui-link-menu__label">小</span>
          {currentLayout === 'small' && <span class="nui-link-menu__check" aria-hidden="true">✓</span>}
        </button>

        <button
          type="button"
          role="menuitemradio"
          aria-checked={currentLayout === 'regular'}
          data-testid="link-menu-layout-regular"
          class={`nui-link-menu__item ${currentLayout === 'regular' ? 'is-active' : ''}`}
          onClick={() => handleSelectLayout('regular')}
        >
          <span class="nui-link-menu__icon" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
              <line x1="9" y1="4.5" x2="9" y2="19.5" />
            </svg>
          </span>
          <span class="nui-link-menu__label">標準</span>
          {currentLayout === 'regular' && <span class="nui-link-menu__check" aria-hidden="true">✓</span>}
        </button>

        <button
          type="button"
          role="menuitemradio"
          aria-checked={currentLayout === 'card'}
          data-testid="link-menu-layout-card"
          class={`nui-link-menu__item ${currentLayout === 'card' ? 'is-active' : ''}`}
          onClick={() => handleSelectLayout('card')}
        >
          <span class="nui-link-menu__icon" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="4" width="18" height="16" rx="2.5" />
              <line x1="3" y1="12.5" x2="21" y2="12.5" />
              <line x1="7" y1="16" x2="14" y2="16" />
            </svg>
          </span>
          <span class="nui-link-menu__label">卡片</span>
          {currentLayout === 'card' && <span class="nui-link-menu__check" aria-hidden="true">✓</span>}
        </button>

        <hr class="nui-link-menu__divider" />

        {/* 2. 重新命名連結 / 重新載入連結資訊 / 轉換為文字連結 */}
        <button
          type="button"
          role="menuitem"
          data-testid="link-menu-rename"
          class="nui-link-menu__item"
          onClick={() => {
            onClose();
            onRenameLink(block, index);
          }}
        >
          <span class="nui-link-menu__icon" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4 18L8.5 6L13 18" />
              <line x1="5.7" y1="14" x2="11.3" y2="14" />
              <line x1="17" y1="4" x2="17" y2="20" />
              <line x1="15" y1="4" x2="19" y2="4" />
              <line x1="15" y1="20" x2="19" y2="20" />
            </svg>
          </span>
          <span class="nui-link-menu__label">重新命名連結</span>
        </button>

        <button
          type="button"
          role="menuitem"
          data-testid="link-menu-reload"
          class="nui-link-menu__item"
          disabled={isReloading}
          onClick={() => {
            onClose();
            onReloadLinkInfo(block, index);
          }}
        >
          <span class={`nui-link-menu__icon ${isReloading ? 'is-spinning' : ''}`} aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
              <polyline points="21 3 21 9 15 9" />
            </svg>
          </span>
          <span class="nui-link-menu__label">重新載入連結資訊</span>
        </button>

        <button
          type="button"
          role="menuitem"
          data-testid="link-menu-convert-text"
          class="nui-link-menu__item"
          onClick={() => {
            onClose();
            onConvertToTextLink(block, index);
          }}
        >
          <span class="nui-link-menu__icon nui-link-menu__icon--abc" aria-hidden="true">
            abc
          </span>
          <span class="nui-link-menu__label">轉換為文字連結</span>
        </button>

        <hr class="nui-link-menu__divider" />

        {/* 3. 提醒我... (帶子選單，支援快速預設與自訂時間) */}
        <div
          ref={reminderTriggerRef}
          role="menuitem"
          tabIndex={0}
          aria-haspopup="menu"
          aria-expanded={showReminderSub}
          data-testid="link-menu-reminder"
          class="nui-link-menu__item nui-link-menu__item--has-sub"
          onMouseEnter={() => setShowReminderSub(true)}
          onMouseLeave={() => setShowReminderSub(false)}
          onClick={() => setShowReminderSub((prev) => !prev)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setShowReminderSub(true);
            } else if (e.key === 'ArrowLeft') {
              e.preventDefault();
              setShowReminderSub(false);
            }
          }}
        >
          <span class="nui-link-menu__icon" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="13" r="8" />
              <polyline points="12 9 12 13 15 15" />
              <path d="M5 3 2 6" />
              <path d="m22 6-3-3" />
            </svg>
          </span>
          <span class="nui-link-menu__label">提醒我...</span>
          <span class="nui-link-menu__arrow" aria-hidden="true">›</span>

          {showReminderSub && (
            <div
              class={`nui-link-menu__sub ${flipSubLeft ? 'nui-link-menu__sub--left' : ''}`}
              data-testid="link-menu-reminder-sub"
              onClick={(e) => e.stopPropagation()}
            >
              {REMINDER_PRESETS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`link-menu-reminder-${opt.id}`}
                  class="nui-link-menu__item"
                  onClick={() => {
                    onClose();
                    onSetReminder(index, opt.id);
                  }}
                >
                  <span class="nui-link-menu__label">{opt.label}</span>
                </button>
              ))}
              <hr class="nui-link-menu__divider" />
              <div class="nui-link-menu__custom-reminder">
                <label class="nui-link-menu__custom-label" htmlFor={`link-rem-dt-${block.id}`}>
                  自訂提醒時間
                </label>
                <div class="nui-link-menu__custom-row">
                  <input
                    id={`link-rem-dt-${block.id}`}
                    type="datetime-local"
                    class="nui-link-menu__datetime-input"
                    data-testid="link-menu-reminder-custom-input"
                    value={customReminderVal}
                    onInput={(e) => setCustomReminderVal((e.target as HTMLInputElement).value)}
                  />
                  <button
                    type="button"
                    class="nui-link-menu__custom-apply"
                    data-testid="link-menu-reminder-custom-apply"
                    disabled={!customReminderVal}
                    onClick={() => {
                      if (!customReminderVal) return;
                      onClose();
                      onSetReminder(index, 'custom', customReminderVal);
                    }}
                  >
                    設定
                  </button>
                </div>
              </div>
              {hasReminder && (
                <>
                  <hr class="nui-link-menu__divider" />
                  <button
                    type="button"
                    data-testid="link-menu-reminder-clear"
                    class="nui-link-menu__item nui-link-menu__item--danger"
                    onClick={() => {
                      onClose();
                      onSetReminder(index, 'clear');
                    }}
                  >
                    <span class="nui-link-menu__label">清除提醒</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        <hr class="nui-link-menu__divider" />

        {/* 4. 在上方 / 下方插入區塊 */}
        <button
          type="button"
          role="menuitem"
          data-testid="link-menu-insert-above"
          class="nui-link-menu__item"
          onClick={() => {
            onClose();
            onInsertAbove(index);
          }}
        >
          <span class="nui-link-menu__icon" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="4" y="13" width="16" height="7" rx="1.5" />
              <line x1="4" y1="7" x2="20" y2="7" />
              <line x1="12" y1="4" x2="12" y2="10" />
            </svg>
          </span>
          <span class="nui-link-menu__label">在上方插入區塊</span>
        </button>

        <button
          type="button"
          role="menuitem"
          data-testid="link-menu-insert-below"
          class="nui-link-menu__item"
          onClick={() => {
            onClose();
            onInsertBelow(index);
          }}
        >
          <span class="nui-link-menu__icon" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="4" y="4" width="16" height="7" rx="1.5" />
              <line x1="4" y1="17" x2="20" y2="17" />
              <line x1="12" y1="14" x2="12" y2="20" />
            </svg>
          </span>
          <span class="nui-link-menu__label">在下方插入區塊</span>
        </button>

        <hr class="nui-link-menu__divider" />

        {/* 5. 在新標籤頁中開啟連結 / 複製連結 / 複製區塊連結 */}
        <button
          type="button"
          role="menuitem"
          data-testid="link-menu-open-tab"
          class="nui-link-menu__item"
          onClick={() => {
            onClose();
            onOpenInNewTab(block);
          }}
        >
          <span class="nui-link-menu__icon" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M15 3h6v6" />
              <path d="M10 14 21 3" />
              <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
            </svg>
          </span>
          <span class="nui-link-menu__label">在新標籤頁中開啟連結</span>
        </button>

        <button
          type="button"
          role="menuitem"
          data-testid="link-menu-copy-url"
          class="nui-link-menu__item"
          onClick={() => {
            onClose();
            onCopyUrl(block);
          }}
        >
          <span class="nui-link-menu__icon" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9.5" />
              <line x1="2.5" y1="12" x2="21.5" y2="12" />
              <path d="M12 2.5a14.5 14.5 0 0 1 0 19 14.5 14.5 0 0 1 0-19" />
            </svg>
          </span>
          <span class="nui-link-menu__label">複製連結</span>
        </button>

        <button
          type="button"
          role="menuitem"
          data-testid="link-menu-copy-block-link"
          class="nui-link-menu__item"
          onClick={() => {
            onClose();
            onCopyBlockLink(block);
          }}
        >
          <span class="nui-link-menu__icon" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
              <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
            </svg>
          </span>
          <span class="nui-link-menu__label">複製區塊連結</span>
        </button>

        <hr class="nui-link-menu__divider" />

        {/* 6. 刪除 */}
        <button
          type="button"
          role="menuitem"
          data-testid="link-menu-delete"
          class="nui-link-menu__item nui-link-menu__item--danger"
          onClick={() => {
            onClose();
            onDelete(index);
          }}
        >
          <span class="nui-link-menu__icon" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="3 6 5 6 21 6" />
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
              <line x1="10" y1="11" x2="10" y2="17" />
              <line x1="14" y1="11" x2="14" y2="17" />
            </svg>
          </span>
          <span class="nui-link-menu__label">刪除</span>
        </button>
      </div>
    </div>
  );
}
