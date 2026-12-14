import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import { ExtractedTask } from './TasksHub';
import { Folder } from '../../types';

export interface TaskContextMenuState {
  x: number;
  y: number;
  task: ExtractedTask;
}

interface TaskContextMenuProps {
  state: TaskContextMenuState | null;
  folders?: Folder[];
  onClose: () => void;
  onOpenTask: (task: ExtractedTask) => void;
  onToggleComplete: (task: ExtractedTask) => void;
  onToggleCancel: (task: ExtractedTask) => void;
  onChangeSchedule: (task: ExtractedTask, schedule?: string) => void;
  onChangeDueDate: (task: ExtractedTask, dueDate?: string, flag?: boolean) => void;
  onChangeReminder: (task: ExtractedTask, reminder?: string) => void;
  onMoveCategory: (task: ExtractedTask, category: string, folderId?: string) => void;
  onDeleteTask: (task: ExtractedTask) => void;
}

export function TaskContextMenu({
  state,
  folders = [],
  onClose,
  onOpenTask,
  onToggleComplete,
  onToggleCancel,
  onChangeSchedule,
  onChangeDueDate,
  onChangeReminder,
  onMoveCategory,
  onDeleteTask,
}: TaskContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [activeSubMenu, setActiveSubMenu] = useState<'schedule' | 'duedate' | 'reminder' | 'move' | null>(null);

  useEffect(() => {
    if (!state) {
      setActiveSubMenu(null);
      return;
    }

    const handleOutsideClick = (e: Event) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    const timer = setTimeout(() => {
      window.addEventListener('mousedown', handleOutsideClick);
      window.addEventListener('keydown', handleKeyDown);
      window.addEventListener('scroll', handleOutsideClick, true);
    }, 50);

    return () => {
      clearTimeout(timer);
      window.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleOutsideClick, true);
    };
  }, [state, onClose]);

  if (!state) return null;

  const { task } = state;

  // 視窗碰撞防溢出計算 (Viewport Collision Detection)
  const menuWidth = 210;
  const menuHeight = 320;
  const submenuWidth = 170;
  let posX = state.x;
  let posY = state.y;

  if (posX + menuWidth > window.innerWidth) {
    posX = window.innerWidth - menuWidth - 12;
  }
  if (posY + menuHeight > window.innerHeight) {
    posY = window.innerHeight - menuHeight - 12;
  }
  if (posX < 8) posX = 8;
  if (posY < 8) posY = 8;

  // 若主選單靠視窗右側，二級子選單改向左展開避免裁切
  const openSubmenuLeft = posX + menuWidth + submenuWidth > window.innerWidth;
  const submenuClass = `nui-task-context-submenu ws-popover-menu${openSubmenuLeft ? ' nui-task-context-submenu--left' : ''}`;
  const submenuSide = openSubmenuLeft ? 'left' : 'right';

  const handleMenuKeyDown = (e: KeyboardEvent) => {
    const root = menuRef.current;
    if (!root) return;
    const active = document.activeElement as HTMLElement | null;
    const inSubmenu = active?.closest('.nui-task-context-submenu');

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const selector = inSubmenu
        ? '.nui-task-context-submenu__item[tabindex="0"]'
        : ':scope > .nui-task-context-menu__item[tabindex="0"]';
      const scopeEl = inSubmenu || root;
      const items = Array.from(scopeEl.querySelectorAll(selector)) as HTMLElement[];
      if (items.length === 0) return;
      const curIdx = active ? items.indexOf(active) : -1;
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      const nextIdx = curIdx < 0 ? 0 : (curIdx + delta + items.length) % items.length;
      items[nextIdx]?.focus();
      return;
    }

    if (e.key === 'ArrowLeft' && inSubmenu) {
      e.preventDefault();
      const parentItem = inSubmenu.parentElement as HTMLElement | null;
      setActiveSubMenu(null);
      parentItem?.focus();
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      if (activeSubMenu) {
        setActiveSubMenu(null);
      } else {
        onClose();
      }
    }
  };

  const handleSubTriggerKeyDown = (
    e: KeyboardEvent,
    subKey: 'schedule' | 'duedate' | 'reminder' | 'move'
  ) => {
    const openKey = openSubmenuLeft ? 'ArrowLeft' : 'ArrowRight';
    if (e.key === openKey || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      setActiveSubMenu(subKey);
      setTimeout(() => {
        const firstSub = menuRef.current?.querySelector(
          '.nui-task-context-submenu .nui-task-context-submenu__item[tabindex="0"]'
        ) as HTMLElement | null;
        firstSub?.focus();
      }, 0);
    }
  };

  const handleActionKeyDown = (e: KeyboardEvent, action: () => void) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      action();
    }
  };

  return (
    <div
      ref={menuRef}
      class="nui-task-context-menu ws-popover-menu"
      role="menu"
      aria-label="任務動作選單"
      style={{
        position: 'fixed',
        left: `${posX}px`,
        top: `${posY}px`,
        zIndex: 30000,
      }}
      onKeyDown={handleMenuKeyDown}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {/* 1. 變更排程... */}
      <div
        role="menuitem"
        tabIndex={0}
        aria-haspopup="menu"
        aria-expanded={activeSubMenu === 'schedule'}
        class={`nui-task-context-menu__item ${activeSubMenu === 'schedule' ? 'is-active' : ''}`}
        onMouseEnter={() => setActiveSubMenu('schedule')}
        onKeyDown={(e) => handleSubTriggerKeyDown(e, 'schedule')}
        onClick={() => {
          if (activeSubMenu === 'schedule') {
            setActiveSubMenu(null);
          } else {
            setActiveSubMenu('schedule');
          }
        }}
      >
        <span class="menu-icon">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
            <line x1="16" y1="2" x2="16" y2="6" />
            <line x1="8" y1="2" x2="8" y2="6" />
            <line x1="3" y1="10" x2="21" y2="10" />
          </svg>
        </span>
        <span class="menu-text">變更排程...</span>
        <span class="menu-arrow">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="9 18 15 12 9 6" />
          </svg>
        </span>

        {/* 排程二級子選單 */}
        {activeSubMenu === 'schedule' && (
          <div class={submenuClass} data-submenu-side={submenuSide} role="menu" aria-label="排程選項">
            <div
              role="menuitem"
              tabIndex={0}
              class="nui-task-context-submenu__item"
              onKeyDown={(e) => handleActionKeyDown(e, () => { onChangeSchedule(task, '今天'); onClose(); })}
              onClick={() => {
                onChangeSchedule(task, '今天');
                onClose();
              }}
            >
              <span>今天</span>
              {task.schedule === '今天' && <span class="check-mark">✓</span>}
            </div>
            <div
              role="menuitem"
              tabIndex={0}
              class="nui-task-context-submenu__item"
              onKeyDown={(e) => handleActionKeyDown(e, () => { onChangeSchedule(task, '明天'); onClose(); })}
              onClick={() => {
                onChangeSchedule(task, '明天');
                onClose();
              }}
            >
              <span>明天</span>
              {task.schedule === '明天' && <span class="check-mark">✓</span>}
            </div>
            <div
              role="menuitem"
              tabIndex={0}
              class="nui-task-context-submenu__item"
              onKeyDown={(e) => handleActionKeyDown(e, () => { onChangeSchedule(task, '本週末'); onClose(); })}
              onClick={() => {
                onChangeSchedule(task, '本週末');
                onClose();
              }}
            >
              <span>本週末</span>
              {task.schedule === '本週末' && <span class="check-mark">✓</span>}
            </div>
            <div
              role="menuitem"
              tabIndex={0}
              class="nui-task-context-submenu__item"
              onKeyDown={(e) => handleActionKeyDown(e, () => { onChangeSchedule(task, '下週一'); onClose(); })}
              onClick={() => {
                onChangeSchedule(task, '下週一');
                onClose();
              }}
            >
              <span>下週一</span>
              {task.schedule === '下週一' && <span class="check-mark">✓</span>}
            </div>
            <div
              role="menuitem"
              tabIndex={0}
              class="nui-task-context-submenu__item"
              onKeyDown={(e) => handleActionKeyDown(e, () => { onChangeSchedule(task, '星期四'); onClose(); })}
              onClick={() => {
                onChangeSchedule(task, '星期四');
                onClose();
              }}
            >
              <span>星期四</span>
              {task.schedule === '星期四' && <span class="check-mark">✓</span>}
            </div>
            {task.schedule && (
              <>
                <div class="nui-task-context-menu__divider" role="separator" />
                <div
                  role="menuitem"
                  tabIndex={0}
                  class="nui-task-context-submenu__item nui-task-context-submenu__item--danger"
                  onKeyDown={(e) => handleActionKeyDown(e, () => { onChangeSchedule(task, undefined); onClose(); })}
                  onClick={() => {
                    onChangeSchedule(task, undefined);
                    onClose();
                  }}
                >
                  <span>清除排程</span>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* 2. 變更截止日期... */}
      <div
        role="menuitem"
        tabIndex={0}
        aria-haspopup="menu"
        aria-expanded={activeSubMenu === 'duedate'}
        class={`nui-task-context-menu__item ${activeSubMenu === 'duedate' ? 'is-active' : ''}`}
        onMouseEnter={() => setActiveSubMenu('duedate')}
        onKeyDown={(e) => handleSubTriggerKeyDown(e, 'duedate')}
        onClick={() => {
          if (activeSubMenu === 'duedate') {
            setActiveSubMenu(null);
          } else {
            setActiveSubMenu('duedate');
          }
        }}
      >
        <span class="menu-icon">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
            <line x1="4" y1="22" x2="4" y2="15" />
          </svg>
        </span>
        <span class="menu-text">變更截止日期...</span>
        <span class="menu-arrow">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="9 18 15 12 9 6" />
          </svg>
        </span>

        {/* 截止日期二級子選單 */}
        {activeSubMenu === 'duedate' && (
          <div class={submenuClass} data-submenu-side={submenuSide} role="menu" aria-label="截止日期選項">
            <div
              role="menuitem"
              tabIndex={0}
              class="nui-task-context-submenu__item"
              onKeyDown={(e) => handleActionKeyDown(e, () => { onChangeDueDate(task, '今天結束前', false); onClose(); })}
              onClick={() => {
                onChangeDueDate(task, '今天結束前', false);
                onClose();
              }}
            >
              <span>今天結束前</span>
              {task.dueDate === '今天結束前' && <span class="check-mark">✓</span>}
            </div>
            <div
              role="menuitem"
              tabIndex={0}
              class="nui-task-context-submenu__item"
              onKeyDown={(e) => handleActionKeyDown(e, () => { onChangeDueDate(task, '明天', false); onClose(); })}
              onClick={() => {
                onChangeDueDate(task, '明天', false);
                onClose();
              }}
            >
              <span>明天</span>
              {task.dueDate === '明天' && <span class="check-mark">✓</span>}
            </div>
            <div
              role="menuitem"
              tabIndex={0}
              class="nui-task-context-submenu__item"
              onKeyDown={(e) => handleActionKeyDown(e, () => { onChangeDueDate(task, '本週五', false); onClose(); })}
              onClick={() => {
                onChangeDueDate(task, '本週五', false);
                onClose();
              }}
            >
              <span>本週五</span>
              {task.dueDate === '本週五' && <span class="check-mark">✓</span>}
            </div>
            <div
              role="menuitem"
              tabIndex={0}
              class="nui-task-context-submenu__item"
              onKeyDown={(e) => handleActionKeyDown(e, () => { onChangeDueDate(task, '下週五', false); onClose(); })}
              onClick={() => {
                onChangeDueDate(task, '下週五', false);
                onClose();
              }}
            >
              <span>下週五</span>
              {task.dueDate === '下週五' && <span class="check-mark">✓</span>}
            </div>
            <div class="nui-task-context-menu__divider" role="separator" />
            <div
              role="menuitem"
              tabIndex={0}
              class="nui-task-context-submenu__item"
              onKeyDown={(e) => handleActionKeyDown(e, () => { onChangeDueDate(task, task.dueDate, !task.flag); onClose(); })}
              onClick={() => {
                onChangeDueDate(task, task.dueDate, !task.flag);
                onClose();
              }}
            >
              <span>{task.flag ? '移除重要旗標' : '標記為重要旗標'}</span>
            </div>
            {task.dueDate && (
              <div
                role="menuitem"
                tabIndex={0}
                class="nui-task-context-submenu__item nui-task-context-submenu__item--danger"
                onKeyDown={(e) => handleActionKeyDown(e, () => { onChangeDueDate(task, undefined, task.flag); onClose(); })}
                onClick={() => {
                  onChangeDueDate(task, undefined, task.flag);
                  onClose();
                }}
              >
                <span>清除截止日期</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 3. 提醒我 > */}
      <div
        role="menuitem"
        tabIndex={0}
        aria-haspopup="menu"
        aria-expanded={activeSubMenu === 'reminder'}
        class={`nui-task-context-menu__item ${activeSubMenu === 'reminder' ? 'is-active' : ''}`}
        onMouseEnter={() => setActiveSubMenu('reminder')}
        onKeyDown={(e) => handleSubTriggerKeyDown(e, 'reminder')}
        onClick={() => {
          if (activeSubMenu === 'reminder') {
            setActiveSubMenu(null);
          } else {
            setActiveSubMenu('reminder');
          }
        }}
      >
        <span class="menu-icon">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="13" r="8" />
            <path d="M12 9v4l2 2" />
            <path d="M5 3 2 6" />
            <path d="m22 6-3-3" />
            <path d="M6.38 18.7 4 21" />
            <path d="M17.64 18.67 20 21" />
          </svg>
        </span>
        <span class="menu-text">提醒我</span>
        <span class="menu-arrow">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="9 18 15 12 9 6" />
          </svg>
        </span>

        {/* 提醒二級子選單 */}
        {activeSubMenu === 'reminder' && (
          <div class={submenuClass} data-submenu-side={submenuSide} role="menu" aria-label="提醒選項">
            <div
              role="menuitem"
              tabIndex={0}
              class="nui-task-context-submenu__item"
              onKeyDown={(e) => handleActionKeyDown(e, () => { onChangeReminder(task, '準時 (09:00)'); onClose(); })}
              onClick={() => {
                onChangeReminder(task, '準時 (09:00)');
                onClose();
              }}
            >
              <span>準時 (09:00)</span>
              {task.reminder === '準時 (09:00)' && <span class="check-mark">✓</span>}
            </div>
            <div
              role="menuitem"
              tabIndex={0}
              class="nui-task-context-submenu__item"
              onKeyDown={(e) => handleActionKeyDown(e, () => { onChangeReminder(task, '前 1 小時'); onClose(); })}
              onClick={() => {
                onChangeReminder(task, '前 1 小時');
                onClose();
              }}
            >
              <span>前 1 小時</span>
              {task.reminder === '前 1 小時' && <span class="check-mark">✓</span>}
            </div>
            <div
              role="menuitem"
              tabIndex={0}
              class="nui-task-context-submenu__item"
              onKeyDown={(e) => handleActionKeyDown(e, () => { onChangeReminder(task, '前一天 09:00'); onClose(); })}
              onClick={() => {
                onChangeReminder(task, '前一天 09:00');
                onClose();
              }}
            >
              <span>前一天 09:00</span>
              {task.reminder === '前一天 09:00' && <span class="check-mark">✓</span>}
            </div>
            {task.reminder && (
              <>
                <div class="nui-task-context-menu__divider" role="separator" />
                <div
                  role="menuitem"
                  tabIndex={0}
                  class="nui-task-context-submenu__item nui-task-context-submenu__item--danger"
                  onKeyDown={(e) => handleActionKeyDown(e, () => { onChangeReminder(task, undefined); onClose(); })}
                  onClick={() => {
                    onChangeReminder(task, undefined);
                    onClose();
                  }}
                >
                  <span>無提醒</span>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      <div class="nui-task-context-menu__divider" role="separator" />

      {/* 4. 標記為完成 / 標記為未完成 */}
      <div
        role="menuitem"
        tabIndex={0}
        class="nui-task-context-menu__item"
        onKeyDown={(e) => handleActionKeyDown(e, () => { onToggleComplete(task); onClose(); })}
        onClick={() => {
          onToggleComplete(task);
          onClose();
        }}
      >
        <span class="menu-icon">
          {task.checked ? (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9" />
            </svg>
          ) : (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
              <polyline points="22 4 12 14.01 9 11.01" />
            </svg>
          )}
        </span>
        <span class="menu-text">{task.checked ? '標記為未完成' : '標記為完成'}</span>
      </div>

      {/* 5. 標記為已取消 / 恢復任務 */}
      <div
        role="menuitem"
        tabIndex={0}
        class="nui-task-context-menu__item"
        onKeyDown={(e) => handleActionKeyDown(e, () => { onToggleCancel(task); onClose(); })}
        onClick={() => {
          onToggleCancel(task);
          onClose();
        }}
      >
        <span class="menu-icon">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="9" />
            <line x1="9" y1="9" x2="15" y2="15" />
            <line x1="15" y1="9" x2="9" y2="15" />
          </svg>
        </span>
        <span class="menu-text">{task.canceled ? '恢復為進行中' : '標記為已取消'}</span>
      </div>

      <div class="nui-task-context-menu__divider" role="separator" />

      {/* 6. 開啟 (進入詳細頁面) */}
      <div
        role="menuitem"
        tabIndex={0}
        class="nui-task-context-menu__item"
        onKeyDown={(e) => handleActionKeyDown(e, () => { onOpenTask(task); onClose(); })}
        onClick={() => {
          onOpenTask(task);
          onClose();
        }}
      >
        <span class="menu-icon">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="10" />
            <polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76" />
          </svg>
        </span>
        <span class="menu-text">開啟</span>
      </div>

      {/* 7. 移動至... */}
      <div
        role="menuitem"
        tabIndex={0}
        aria-haspopup="menu"
        aria-expanded={activeSubMenu === 'move'}
        class={`nui-task-context-menu__item ${activeSubMenu === 'move' ? 'is-active' : ''}`}
        onMouseEnter={() => setActiveSubMenu('move')}
        onKeyDown={(e) => handleSubTriggerKeyDown(e, 'move')}
        onClick={() => {
          if (activeSubMenu === 'move') {
            setActiveSubMenu(null);
          } else {
            setActiveSubMenu('move');
          }
        }}
      >
        <span class="menu-icon">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
          </svg>
        </span>
        <span class="menu-text">移動至...</span>
        <span class="menu-arrow">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="9 18 15 12 9 6" />
          </svg>
        </span>

        {/* 移動分類二級子選單 */}
        {activeSubMenu === 'move' && (
          <div class={submenuClass} data-submenu-side={submenuSide} role="menu" aria-label="移動分類選項">
            <div
              role="menuitem"
              tabIndex={0}
              class="nui-task-context-submenu__item"
              onKeyDown={(e) => handleActionKeyDown(e, () => { onMoveCategory(task, '收件匣'); onClose(); })}
              onClick={() => {
                onMoveCategory(task, '收件匣');
                onClose();
              }}
            >
              <span>收件匣</span>
              {task.category === '收件匣' && <span class="check-mark">✓</span>}
            </div>
            <div
              role="menuitem"
              tabIndex={0}
              class="nui-task-context-submenu__item"
              onKeyDown={(e) => handleActionKeyDown(e, () => { onMoveCategory(task, '工作專案'); onClose(); })}
              onClick={() => {
                onMoveCategory(task, '工作專案');
                onClose();
              }}
            >
              <span>工作專案</span>
              {task.category === '工作專案' && <span class="check-mark">✓</span>}
            </div>
            <div
              role="menuitem"
              tabIndex={0}
              class="nui-task-context-submenu__item"
              onKeyDown={(e) => handleActionKeyDown(e, () => { onMoveCategory(task, '個人待辦'); onClose(); })}
              onClick={() => {
                onMoveCategory(task, '個人待辦');
                onClose();
              }}
            >
              <span>個人待辦</span>
              {task.category === '個人待辦' && <span class="check-mark">✓</span>}
            </div>

            {folders.length > 0 && (
              <>
                <div class="nui-task-context-menu__divider" role="separator" />
                <div class="nui-task-context-submenu__header">資料夾</div>
                {folders.map((f) => (
                  <div
                    key={f.id}
                    role="menuitem"
                    tabIndex={0}
                    class="nui-task-context-submenu__item"
                    onKeyDown={(e) => handleActionKeyDown(e, () => { onMoveCategory(task, f.name, f.id); onClose(); })}
                    onClick={() => {
                      onMoveCategory(task, f.name, f.id);
                      onClose();
                    }}
                  >
                    <span>{f.name}</span>
                  </div>
                ))}
              </>
            )}
          </div>
        )}
      </div>

      <div class="nui-task-context-menu__divider" role="separator" />

      {/* 8. 刪除 (危險紅字) */}
      <div
        role="menuitem"
        tabIndex={0}
        class="nui-task-context-menu__item nui-task-context-menu__item--danger"
        onKeyDown={(e) => handleActionKeyDown(e, () => { onDeleteTask(task); onClose(); })}
        onClick={() => {
          onDeleteTask(task);
          onClose();
        }}
      >
        <span class="menu-icon">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6" />
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
          </svg>
        </span>
        <span class="menu-text">刪除</span>
      </div>
    </div>
  );
}
