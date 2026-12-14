import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import { Document } from '../../types';
import { upsertSharedDoc, workspaceMeta } from '../../state/docs';

export type TaskCategoryId = 'inbox' | 'work' | 'personal';

export const TASK_CATEGORY_OPTIONS: { id: TaskCategoryId; label: string }[] = [
  { id: 'inbox', label: '收件匣' },
  { id: 'work', label: '工作專案' },
  { id: 'personal', label: '個人待辦' },
];

export function getTaskCategoryLabel(cat?: string): string {
  if (cat === 'work' || cat === '工作專案') return '工作專案';
  if (cat === 'personal' || cat === '個人待辦') return '個人待辦';
  return '收件匣';
}

/**
 * 立即將任務文件及其任務欄位同步寫入共享快取與工作區 Metadata，
 * 避免非同步儲存期間切換至 TasksHub 時因 meta 尚未更新而找不到目標任務。
 */
export function syncTaskDocMetadata(doc: Document): void {
  upsertSharedDoc(doc);
  if (!workspaceMeta.value) return;

  const prevMetaMap = workspaceMeta.value.docMeta || {};
  const prevSummary = prevMetaMap[doc.id] || ({} as any);
  workspaceMeta.value = {
    ...workspaceMeta.value,
    docMeta: {
      ...prevMetaMap,
      [doc.id]: {
        ...prevSummary,
        id: doc.id,
        folderId: doc.folderId,
        title: doc.title,
        createdAt: doc.createdAt,
        updatedAt: doc.updatedAt,
        isPublic: doc.isPublic,
        publicSlug: doc.publicSlug,
        publicUrl: doc.publicUrl,
        tags: doc.tags,
        isTask: doc.isTask,
        taskChecked: doc.taskChecked,
        taskCanceled: doc.taskCanceled,
        taskCategory: doc.taskCategory,
        taskSchedule: doc.taskSchedule,
        taskDueDate: doc.taskDueDate,
        taskReminder: doc.taskReminder,
        taskFlag: doc.taskFlag,
        revision: doc.revision ?? prevSummary.revision,
        dailyDate: doc.dailyDate ?? prevSummary.dailyDate,
        sourceDocId: doc.sourceDocId ?? prevSummary.sourceDocId,
        sourceBlockId: doc.sourceBlockId ?? prevSummary.sourceBlockId,
        taskStatus: doc.taskStatus,
        taskScheduledIso: doc.taskScheduledIso,
        taskDueIso: doc.taskDueIso,
        taskReminderAt: doc.taskReminderAt,
      },
    },
  };
}

interface NewTaskModalProps {
  isOpen: boolean;
  title: string;
  onTitleChange: (val: string) => void;
  category: TaskCategoryId;
  onCategoryChange: (cat: TaskCategoryId) => void;
  scheduleLabel: string;
  scheduleTitle?: string;
  onToggleSchedule?: () => void;
  flag: boolean;
  onToggleFlag: () => void;
  createMode: 'create_and_open' | 'create';
  onCreateModeChange: (mode: 'create_and_open' | 'create') => void;
  isSubmitting: boolean;
  errorMessage?: string | null;
  onSubmit: (openAfterCreate: boolean) => void;
  onClose: () => void;
}

export function NewTaskModal({
  isOpen,
  title,
  onTitleChange,
  category,
  onCategoryChange,
  scheduleLabel,
  scheduleTitle = '排程日期',
  onToggleSchedule,
  flag,
  onToggleFlag,
  createMode,
  onCreateModeChange,
  isSubmitting,
  errorMessage,
  onSubmit,
  onClose,
}: NewTaskModalProps) {
  const [showCategoryMenu, setShowCategoryMenu] = useState(false);
  const [showSplitMenu, setShowSplitMenu] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setShowCategoryMenu(false);
      setShowSplitMenu(false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const activeCategoryLabel = getTaskCategoryLabel(category);

  const handleRequestClose = () => {
    setShowCategoryMenu(false);
    setShowSplitMenu(false);
    onClose();
  };

  return (
    <div
      class="nui-new-task-overlay"
      data-testid="new-task-modal-overlay"
      onClick={handleRequestClose}
    >
      <div
        class="nui-new-task-popover"
        data-testid="new-task-modal-popover"
        role="dialog"
        aria-modal="true"
        aria-label="新增任務"
        onClick={(e) => {
          e.stopPropagation();
          setShowCategoryMenu(false);
          setShowSplitMenu(false);
        }}
      >
        {/* 頂部：任務分類選單 (收件匣 / 工作專案 / 個人待辦) + 關閉按鈕 */}
        <div class="popover-top-bar">
          <div class="popover-inbox-select-wrap" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              class="popover-inbox-pill"
              data-testid="new-task-category-btn"
              aria-expanded={showCategoryMenu}
              aria-haspopup="menu"
              disabled={isSubmitting}
              onClick={() => {
                setShowSplitMenu(false);
                setShowCategoryMenu((prev) => !prev);
              }}
              title="選擇任務分類"
            >
              <span class="icon">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
                  <path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
                </svg>
              </span>
              <span>{activeCategoryLabel}</span>
              <span class="chevron" aria-hidden="true">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </span>
            </button>

            {showCategoryMenu && (
              <div
                class="popover-inbox-dropdown ws-popover-menu"
                data-testid="new-task-category-menu"
                role="menu"
              >
                {TASK_CATEGORY_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={category === opt.id}
                    class={`popover-inbox-dropdown__item ws-popover-menu__item ${category === opt.id ? 'active is-active' : ''}`}
                    data-testid={`new-task-category-option-${opt.id}`}
                    onClick={() => {
                      onCategoryChange(opt.id);
                      setShowCategoryMenu(false);
                    }}
                  >
                    <span>{opt.label}</span>
                    {category === opt.id && <span class="check">✓</span>}
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            class="popover-close-btn"
            onClick={handleRequestClose}
            title="關閉"
            aria-label="關閉建立任務彈窗"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {/* 中間：任務標題輸入框 */}
        <div class="popover-input-wrap">
          <input
            type="text"
            autoFocus
            placeholder="新任務"
            value={title}
            disabled={isSubmitting}
            onInput={(e) => onTitleChange((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (!isSubmitting) {
                  onSubmit(createMode === 'create_and_open');
                }
              } else if (e.key === 'Escape') {
                e.preventDefault();
                if (showCategoryMenu || showSplitMenu) {
                  setShowCategoryMenu(false);
                  setShowSplitMenu(false);
                } else {
                  handleRequestClose();
                }
              }
            }}
            class="popover-text-input"
          />
        </div>

        {/* 內嵌錯誤回饋（建立失敗或連線異常時直接顯示，不被遮罩蓋住） */}
        {errorMessage && (
          <div class="popover-error-banner" role="alert" data-testid="new-task-error-banner">
            <span>{errorMessage}</span>
          </div>
        )}

        {/* 底部：排程標籤 + 優先級旗標 + Split 建立按鈕 */}
        <div class="popover-bottom-bar">
          <div class="bottom-left-tags">
            <button
              type="button"
              class="tag-btn tag-btn--active-schedule"
              onClick={onToggleSchedule}
              title={scheduleTitle}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                <line x1="16" y1="2" x2="16" y2="6" />
                <line x1="8" y1="2" x2="8" y2="6" />
                <line x1="3" y1="10" x2="21" y2="10" />
              </svg>
              <span>{scheduleLabel}</span>
            </button>
            <button
              type="button"
              class={`tag-btn tag-btn--flag ${flag ? 'active' : ''}`}
              onClick={onToggleFlag}
              title="優先級旗標"
              aria-label="優先級旗標"
              aria-pressed={flag}
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill={flag ? 'currentColor' : 'none'}
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
                <line x1="4" y1="22" x2="4" y2="15" />
              </svg>
            </button>
          </div>

          <div class="split-btn-group" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              class="split-btn-action"
              data-testid="new-task-submit-btn"
              onClick={() => onSubmit(createMode === 'create_and_open')}
              disabled={isSubmitting}
            >
              {isSubmitting ? '建立中...' : createMode === 'create_and_open' ? '建立並開啟' : '建立'}
            </button>
            <button
              type="button"
              class="split-btn-arrow"
              data-testid="new-task-mode-arrow-btn"
              onClick={() => {
                setShowCategoryMenu(false);
                setShowSplitMenu((prev) => !prev);
              }}
              title="選擇建立模式"
              aria-label="選擇建立模式"
              aria-expanded={showSplitMenu}
              disabled={isSubmitting}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>

            {showSplitMenu && (
              <div class="split-dropdown-menu ws-popover-menu" data-testid="new-task-mode-menu" role="menu">
                <div
                  role="menuitemradio"
                  aria-checked={createMode === 'create'}
                  tabIndex={0}
                  class={`split-dropdown-item ws-popover-menu__item ${createMode === 'create' ? 'active is-active' : ''}`}
                  data-testid="new-task-mode-create"
                  onClick={() => {
                    onCreateModeChange('create');
                    setShowSplitMenu(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onCreateModeChange('create');
                      setShowSplitMenu(false);
                    }
                  }}
                >
                  <span>建立</span>
                  {createMode === 'create' && <span class="check">✓</span>}
                </div>
                <div
                  role="menuitemradio"
                  aria-checked={createMode === 'create_and_open'}
                  tabIndex={0}
                  class={`split-dropdown-item ws-popover-menu__item ${createMode === 'create_and_open' ? 'active is-active' : ''}`}
                  data-testid="new-task-mode-create-open"
                  onClick={() => {
                    onCreateModeChange('create_and_open');
                    setShowSplitMenu(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onCreateModeChange('create_and_open');
                      setShowSplitMenu(false);
                    }
                  }}
                >
                  <span>建立並開啟</span>
                  {createMode === 'create_and_open' && <span class="check">✓</span>}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
