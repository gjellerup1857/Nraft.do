import { h, Fragment } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Block, BlockCommentItem, BlockType, Document } from '../../types';
import { BlockSocialFooter } from './BlockSocialFooter';
import {
  currentDoc,
  ensureSubDocLoaded,
  sharedDocsCache,
  upsertSharedDoc,
  workspaceMeta,
} from '../../state/docs';
import { currentWorkspaceId, token } from '../../state/auth';
import { LocalDocStore } from '../../services/idb';
import { ApiService } from '../../services/api';
import { cleanCardTitle, getTodoSubDocPreview } from '../../utils/cardDocHelper';
import { parseIsoDate, resolveTaskIsoDates, toLocalIsoDate } from '../../utils/taskOverdue';

export interface TodoBlockItemProps {
  block: Block;
  index: number;
  docId?: string;
  readOnly: boolean;
  allowSocial: boolean;
  isGuest: boolean;
  attachContentRef: (el: HTMLDivElement | null) => void;
  sharedInlineProps: Record<string, any>;
  onUpdate: (index: number, content: string, meta?: any, newType?: BlockType) => void;
  onEnter: (
    index: number,
    splitContent?: { before: string; after: string },
    inheritType?: BlockType
  ) => void;
  onDeleteBlock: (index: number) => void;
  onFocusSelect?: (index: number) => void;
  onDrillDown: (subDocId: string, title: string) => void;
  onConvertToDetailPage?: (index: number) => Promise<void> | void;
  onOpenContextMenu?: (e: MouseEvent, block: Block, index: number) => void;
  isCommentPopoverOpen: boolean;
  onOpenCommentPopover?: (blockId: string) => void;
  onCloseCommentPopover?: () => void;
  onToggleReaction?: (index: number, emoji: string) => void;
  onAddComment?: (index: number, commentText: string) => void;
  onRemoveComment?: (index: number, commentId: string) => void;
  onResolveThread?: (index: number) => void;
  onReopenComment?: (index: number, commentId: string) => void;
  onDeleteThread?: (index: number) => void;
}

type DatePickerField = 'schedule' | 'due';

function formatCompactTaskDate(iso?: string, fallbackLegacy?: string): string {
  const parsed = parseIsoDate(iso);
  if (parsed) {
    return `${parsed.getMonth() + 1}月${parsed.getDate()}日`;
  }
  return (fallbackLegacy || '').trim();
}

function addLocalDaysIso(days: number): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return toLocalIsoDate(d);
}

function isIsoDatePastToday(iso?: string): boolean {
  if (!iso) return false;
  const parsed = parseIsoDate(iso);
  if (!parsed) return false;
  const todayIso = toLocalIsoDate(new Date());
  return toLocalIsoDate(parsed) < todayIso;
}

export function TodoBlockItem({
  block,
  index,
  docId,
  readOnly,
  allowSocial,
  isGuest,
  attachContentRef,
  sharedInlineProps,
  onUpdate,
  onEnter,
  onDeleteBlock,
  onFocusSelect,
  onDrillDown,
  onConvertToDetailPage,
  onOpenContextMenu,
  isCommentPopoverOpen,
  onOpenCommentPopover,
  onCloseCommentPopover,
  onToggleReaction,
  onAddComment,
  onRemoveComment,
  onResolveThread,
  onReopenComment,
  onDeleteThread,
}: TodoBlockItemProps) {
  const subDocId = typeof block.meta?.subDocId === 'string' ? block.meta.subDocId.trim() : '';
  const isDetailTask = subDocId.length > 0;
  const isChecked = Boolean(block.meta?.checked);
  const isEmptyDefault = !isDetailTask && (block.content || '').trim() === '';

  const [openDateField, setOpenDateField] = useState<DatePickerField | null>(null);
  const [isConverting, setIsConverting] = useState(false);
  const [localSubDoc, setLocalSubDoc] = useState<Document | null>(null);
  const convertingRef = useRef(false);
  const pickerRef = useRef<HTMLDivElement | null>(null);

  const sharedDoc = subDocId ? sharedDocsCache.value[subDocId] : undefined;
  const metaSummary = subDocId ? workspaceMeta.value?.docMeta?.[subDocId] : undefined;
  const realDoc = sharedDoc || localSubDoc;
  const metaUpdatedAt = metaSummary?.updatedAt || 0;

  // 載入具詳情頁任務的真實子文檔（含從詳情頁返回母頁後的最新版本同步）
  useEffect(() => {
    if (!subDocId) {
      setLocalSubDoc(null);
      return;
    }
    let isMounted = true;
    const wsId = currentDoc.value?.workspaceId || currentWorkspaceId.value || 'ws-default';
    const currentCached = sharedDocsCache.value[subDocId];

    if (!currentCached) {
      ensureSubDocLoaded(subDocId, wsId)
        .then((loaded) => {
          if (loaded && isMounted) {
            setLocalSubDoc(loaded);
          }
        })
        .catch(() => {});
    } else if (metaUpdatedAt > (currentCached.updatedAt || 0)) {
      (async () => {
        try {
          const idbDoc = await LocalDocStore.getDoc(subDocId).catch(() => undefined);
          if (idbDoc && (idbDoc.updatedAt || 0) >= metaUpdatedAt) {
            upsertSharedDoc(idbDoc);
            if (isMounted) setLocalSubDoc(idbDoc);
            return;
          }
          if (token.value) {
            const res = await ApiService.getDoc(wsId, subDocId).catch(() => null);
            if (res?.document && isMounted) {
              upsertSharedDoc(res.document);
              LocalDocStore.putDoc(res.document).catch(() => {});
              setLocalSubDoc(res.document);
            }
          }
        } catch {
          // 保留既有快取避免閃爍
        }
      })();
    }

    return () => {
      isMounted = false;
    };
  }, [subDocId, sharedDoc?.updatedAt, metaUpdatedAt]);

  // 點擊外部或 Esc 關閉日期選擇 Popover
  useEffect(() => {
    if (!openDateField) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (pickerRef.current && target && !pickerRef.current.contains(target)) {
        setOpenDateField(null);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpenDateField(null);
      }
    };
    document.addEventListener('mousedown', handleOutside, true);
    document.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside, true);
      document.removeEventListener('keydown', handleKey, true);
    };
  }, [openDateField]);

  const { scheduledIso, dueIso } = useMemo(
    () =>
      resolveTaskIsoDates({
        taskScheduledIso: block.meta?.taskScheduledIso,
        scheduledIso: block.meta?.scheduledIso,
        taskSchedule: block.meta?.taskSchedule,
        schedule: block.meta?.schedule,
        taskDueIso: block.meta?.taskDueIso,
        dueIso: block.meta?.dueIso,
        taskDueDate: block.meta?.taskDueDate,
        dueDate: block.meta?.dueDate,
      }),
    [
      block.meta?.taskScheduledIso,
      block.meta?.scheduledIso,
      block.meta?.taskSchedule,
      block.meta?.schedule,
      block.meta?.taskDueIso,
      block.meta?.dueIso,
      block.meta?.taskDueDate,
      block.meta?.dueDate,
    ]
  );

  const scheduleLabel = formatCompactTaskDate(
    scheduledIso,
    block.meta?.taskSchedule || block.meta?.schedule
  );
  const dueLabel = formatCompactTaskDate(
    dueIso,
    block.meta?.taskDueDate || block.meta?.dueDate
  );
  const isScheduleOverdue = !isChecked && isIsoDatePastToday(scheduledIso);
  const isDueOverdue = !isChecked && isIsoDatePastToday(dueIso);

  const reactions: string[] = Array.isArray(block.meta?.reactions) ? block.meta!.reactions! : [];
  const comments: BlockCommentItem[] = Array.isArray(block.meta?.comments) ? block.meta!.comments! : [];

  const handleToggleChecked = (nextChecked: boolean) => {
    if (readOnly) return;
    const nextMeta: Record<string, any> = {
      ...(block.meta || {}),
      checked: nextChecked,
      canceled: false,
      taskStatus: nextChecked ? 'done' : 'todo',
      status: nextChecked ? 'done' : 'todo',
    };
    delete nextMeta.taskChecked;
    delete nextMeta.taskCanceled;
    onUpdate(index, block.content, nextMeta);
  };

  const applyDateChange = (field: DatePickerField, isoValue: string) => {
    if (readOnly) return;
    const nextMeta: Record<string, any> = { ...(block.meta || {}) };
    const cleanIso = isoValue.trim();
    if (field === 'schedule') {
      if (!cleanIso) {
        delete nextMeta.taskScheduledIso;
        delete nextMeta.scheduledIso;
        delete nextMeta.taskSchedule;
        delete nextMeta.schedule;
      } else {
        nextMeta.taskScheduledIso = cleanIso;
        nextMeta.scheduledIso = cleanIso;
        nextMeta.taskSchedule = cleanIso;
        nextMeta.schedule = cleanIso;
      }
    } else {
      if (!cleanIso) {
        delete nextMeta.taskDueIso;
        delete nextMeta.dueIso;
        delete nextMeta.taskDueDate;
        delete nextMeta.dueDate;
      } else {
        nextMeta.taskDueIso = cleanIso;
        nextMeta.dueIso = cleanIso;
        nextMeta.taskDueDate = cleanIso;
        nextMeta.dueDate = cleanIso;
      }
    }
    onUpdate(index, block.content, nextMeta);
    setOpenDateField(null);
  };

  const handleConvertClick = async (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (readOnly || isDetailTask || convertingRef.current || !onConvertToDetailPage) return;
    convertingRef.current = true;
    setIsConverting(true);
    setOpenDateField(null);
    try {
      await onConvertToDetailPage(index);
    } finally {
      convertingRef.current = false;
      setIsConverting(false);
    }
  };

  const rawDetailTitle = isDetailTask
    ? (realDoc?.title && cleanCardTitle(realDoc.title) !== '無標題' ? realDoc.title : '') ||
      (metaSummary?.title && cleanCardTitle(metaSummary.title) !== '無標題' ? metaSummary.title : '') ||
      block.meta?.cardTitle ||
      block.content ||
      ''
    : '';
  const detailTitle = cleanCardTitle(rawDetailTitle);
  const hasRealDetailTitle = detailTitle !== '無標題';
  const detailPreview = useMemo(
    () => (isDetailTask ? getTodoSubDocPreview(realDoc, block.meta?.cardExcerpt) : null),
    [isDetailTask, realDoc, block.meta?.cardExcerpt]
  );

  const handleOpenDetail = (e: MouseEvent) => {
    e.stopPropagation();
    if (!isDetailTask) return;
    onFocusSelect?.(index);
    onDrillDown(subDocId, hasRealDetailTitle ? detailTitle : '');
  };

  const handleDetailKeyDown = (e: KeyboardEvent) => {
    if (readOnly || !isDetailTask) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'BUTTON') return;
    if (e.key === 'Enter') {
      e.preventDefault();
      onEnter(index, undefined, 'todo');
    } else if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      onDeleteBlock(index);
    }
  };

  const renderDatePopover = (field: DatePickerField) => {
    if (readOnly || openDateField !== field) return null;
    const currentIso = field === 'schedule' ? scheduledIso || '' : dueIso || '';
    const heading = field === 'schedule' ? '排程日期' : '截止日期';
    return (
      <div
        ref={pickerRef}
        class="nraft-todo__date-popover"
        role="dialog"
        aria-label={`設定${heading}`}
        data-testid={`todo-date-popover-${field}-${block.id}`}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div class="nraft-todo__date-popover-title">{heading}</div>
        <div class="nraft-todo__date-presets">
          <button
            type="button"
            class="nraft-todo__date-preset-btn"
            onClick={() => applyDateChange(field, addLocalDaysIso(0))}
          >
            今天
          </button>
          <button
            type="button"
            class="nraft-todo__date-preset-btn"
            onClick={() => applyDateChange(field, addLocalDaysIso(1))}
          >
            明天
          </button>
          <button
            type="button"
            class="nraft-todo__date-preset-btn"
            onClick={() => applyDateChange(field, addLocalDaysIso(7))}
          >
            下週
          </button>
        </div>
        <input
          type="date"
          class="nraft-todo__date-input"
          aria-label={`選擇${heading}`}
          value={currentIso}
          onChange={(e) => applyDateChange(field, (e.target as HTMLInputElement).value)}
        />
        {currentIso && (
          <button
            type="button"
            class="nraft-todo__date-clear-btn"
            onClick={() => applyDateChange(field, '')}
          >
            清除日期
          </button>
        )}
      </div>
    );
  };

  const showScheduleChip = !readOnly || Boolean(scheduleLabel);
  const showDueChip = !readOnly || Boolean(dueLabel);
  const showConvertBtn = !readOnly && !isDetailTask && Boolean(onConvertToDetailPage);
  const hasLeadingControls = showScheduleChip || showDueChip || showConvertBtn;

  const leadingSlotNode = hasLeadingControls ? (
    <Fragment>
      {showScheduleChip && (
        <span class="nraft-todo__meta-anchor">
          {readOnly ? (
            <span
              class={`nraft-todo__meta-chip nraft-todo__meta-chip--readonly ${isScheduleOverdue ? 'is-overdue' : ''}`}
              title={scheduledIso ? `排程日期：${scheduledIso}` : scheduleLabel}
              data-testid={`todo-schedule-chip-${block.id}`}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="18" rx="2.5" ry="2.5" />
                <line x1="16" y1="2.5" x2="16" y2="6" />
                <line x1="8" y1="2.5" x2="8" y2="6" />
                <line x1="3" y1="9.5" x2="21" y2="9.5" />
              </svg>
              <span>{scheduleLabel}</span>
            </span>
          ) : (
            <button
              type="button"
              class={`nraft-todo__meta-btn ${scheduleLabel ? 'has-value' : ''} ${isScheduleOverdue ? 'is-overdue' : ''} ${openDateField === 'schedule' ? 'is-open' : ''}`}
              data-testid={`todo-schedule-btn-${block.id}`}
              aria-label={scheduleLabel ? `排程日期 ${scheduleLabel}` : '設定排程日期'}
              title={
                scheduledIso
                  ? `排程日期：${scheduledIso}（點擊修改）`
                  : scheduleLabel
                  ? `排程：${scheduleLabel}（點擊修改）`
                  : '設定排程日期'
              }
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onFocusSelect?.(index);
                setOpenDateField((prev) => (prev === 'schedule' ? null : 'schedule'));
              }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="18" rx="2.5" ry="2.5" />
                <line x1="16" y1="2.5" x2="16" y2="6" />
                <line x1="8" y1="2.5" x2="8" y2="6" />
                <line x1="3" y1="9.5" x2="21" y2="9.5" />
                <line x1="8" y1="14" x2="10" y2="14" />
                <line x1="14" y1="14" x2="16" y2="14" />
              </svg>
              {scheduleLabel && <span class="nraft-todo__meta-label">{scheduleLabel}</span>}
            </button>
          )}
          {renderDatePopover('schedule')}
        </span>
      )}

      {showDueChip && (
        <span class="nraft-todo__meta-anchor">
          {readOnly ? (
            <span
              class={`nraft-todo__meta-chip nraft-todo__meta-chip--readonly ${isDueOverdue ? 'is-overdue' : ''}`}
              title={dueIso ? `截止日期：${dueIso}` : dueLabel}
              data-testid={`todo-due-chip-${block.id}`}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M5 15s1-1 4-1 5 2 8 2 3-1 3-1V4s-1 1-3 1-5-2-8-2-4 1-4 1z" />
                <line x1="5" y1="22" x2="5" y2="15" />
              </svg>
              <span>{dueLabel}</span>
            </span>
          ) : (
            <button
              type="button"
              class={`nraft-todo__meta-btn ${dueLabel ? 'has-value' : ''} ${isDueOverdue ? 'is-overdue' : ''} ${openDateField === 'due' ? 'is-open' : ''}`}
              data-testid={`todo-due-btn-${block.id}`}
              aria-label={dueLabel ? `截止日期 ${dueLabel}` : '設定截止日期'}
              title={
                dueIso
                  ? `截止日期：${dueIso}（點擊修改）`
                  : dueLabel
                  ? `截止：${dueLabel}（點擊修改）`
                  : '設定截止日期'
              }
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onFocusSelect?.(index);
                setOpenDateField((prev) => (prev === 'due' ? null : 'due'));
              }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M5 15s1-1 4-1 5 2 8 2 3-1 3-1V4s-1 1-3 1-5-2-8-2-4 1-4 1z" />
                <line x1="5" y1="22" x2="5" y2="15" />
              </svg>
              {dueLabel && <span class="nraft-todo__meta-label">{dueLabel}</span>}
            </button>
          )}
          {renderDatePopover('due')}
        </span>
      )}

      {showConvertBtn && (
        <button
          type="button"
          class={`nraft-todo__meta-btn nraft-todo__convert-btn ${isConverting ? 'is-loading' : ''}`}
          data-testid={`todo-convert-detail-btn-${block.id}`}
          aria-label="轉換為含詳情頁的任務"
          title="轉換為含詳情頁的任務"
          disabled={isConverting}
          onClick={handleConvertClick}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9.5" />
            <path d="M8.5 12h7" />
            <path d="M12.5 8.5L16 12l-3.5 3.5" />
          </svg>
        </button>
      )}
    </Fragment>
  ) : undefined;

  const hasSocialItems = reactions.length > 0 || comments.some((c) => !c.resolvedAt || c.resolvedAt <= 0) || isCommentPopoverOpen;
  const hasAnyDate = Boolean(scheduleLabel || dueLabel);

  return (
    <div
      class={`nraft-block-item__todo ${isDetailTask ? 'nraft-todo--detail' : 'nraft-todo--default'} ${isEmptyDefault && !hasAnyDate && !hasSocialItems && !openDateField ? 'nraft-todo--empty' : ''} ${openDateField ? 'nraft-todo--picker-open' : ''}`}
      data-todo-mode={isDetailTask ? 'detail' : 'default'}
      data-subdoc-id={isDetailTask ? subDocId : undefined}
      data-testid={isDetailTask ? `todo-detail-block-${block.id}` : `todo-default-block-${block.id}`}
      tabIndex={isDetailTask && !readOnly ? 0 : undefined}
      onClick={isDetailTask ? handleOpenDetail : undefined}
      onKeyDown={isDetailTask ? handleDetailKeyDown : undefined}
    >
      {/* 第 1 行：勾選框 + 任務文字／詳情頁標題 + 右側更多按鈕 */}
      <div class="nraft-todo__main-row">
        <input
          type="checkbox"
          class="nraft-todo__checkbox"
          checked={isChecked}
          disabled={readOnly}
          aria-label="切換任務完成狀態"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onChange={
            readOnly
              ? undefined
              : (e) => {
                  e.stopPropagation();
                  handleToggleChecked((e.target as HTMLInputElement).checked);
                }
          }
        />

        {isDetailTask ? (
          <div
            key={`todo-detail-title-${block.id}`}
            class={`nraft-block-item__todo-text nraft-todo__detail-title ${isChecked ? 'nraft-block-item__todo-text--done' : ''} ${!hasRealDetailTitle ? 'nraft-todo__detail-title--empty' : ''}`}
            data-testid={`todo-detail-title-${block.id}`}
            title="點擊開啟任務詳情頁"
          >
            {hasRealDetailTitle ? detailTitle : '無標題任務'}
          </div>
        ) : (
          <div
            key={`todo-default-editable-${block.id}`}
            ref={attachContentRef}
            class={`nraft-block-item__todo-text ${isChecked ? 'nraft-block-item__todo-text--done' : ''}`}
            data-placeholder={readOnly ? undefined : '待辦事項...'}
            {...sharedInlineProps}
          />
        )}

        {!readOnly && onOpenContextMenu && (
          <button
            type="button"
            class="nraft-todo__more-btn"
            data-testid={`todo-more-btn-${block.id}`}
            aria-label="更多任務操作"
            title="更多操作"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onFocusSelect?.(index);
              onOpenContextMenu(e, block, index);
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <circle cx="5.5" cy="12" r="1.75" />
              <circle cx="12" cy="12" r="1.75" />
              <circle cx="18.5" cy="12" r="1.75" />
            </svg>
          </button>
        )}
      </div>

      {/* 標籤 3 專屬第 2 行：詳情頁真實內容／子待辦摘要預覽 */}
      {isDetailTask && (
        <div
          class={`nraft-todo__preview-row ${detailPreview?.text ? '' : 'nraft-todo__preview-row--empty'}`}
          data-testid={`todo-detail-preview-${block.id}`}
          title="點擊開啟任務詳情頁"
        >
          {detailPreview?.text ? (
            <Fragment>
              {detailPreview.hasTodoItem && (
                <span
                  class={`nraft-todo__preview-icon ${detailPreview.firstTodoChecked ? 'is-checked' : ''}`}
                  aria-hidden="true"
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                    <rect x="2" y="2" width="12" height="12" rx="4" />
                    {detailPreview.firstTodoChecked && <polyline points="5 8.2 7.2 10.4 11.2 5.8" />}
                  </svg>
                </span>
              )}
              <span class="nraft-todo__preview-text">{detailPreview.text}</span>
            </Fragment>
          ) : (
            <span class="nraft-todo__preview-text">
              {readOnly ? '目前沒有內容' : '點擊開啟詳情頁新增內容…'}
            </span>
          )}
        </div>
      )}

      {/* 第 2 行（預設）或 第 3 行（具詳情頁）：排程日 + 截止日 + [→轉換按鈕] + 表情回應 + 評論摘要 */}
      {(leadingSlotNode || hasSocialItems) && (
        <div
          class={`nraft-todo__footer-wrap ${isDetailTask ? 'nraft-todo__footer-wrap--detail' : 'nraft-todo__footer-wrap--default'}`}
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <BlockSocialFooter
            variant="block"
            docId={docId}
            blockId={block.id}
            blockIndex={index}
            reactions={reactions}
            comments={comments}
            readOnly={readOnly}
            canSocialInteract={allowSocial}
            isGuest={isGuest}
            leadingSlot={leadingSlotNode}
            isCommentPopoverOpen={isCommentPopoverOpen}
            onOpenCommentPopover={(bid) => onOpenCommentPopover?.(bid)}
            onCloseCommentPopover={() => onCloseCommentPopover?.()}
            onToggleReaction={onToggleReaction}
            onAddComment={onAddComment}
            onRemoveComment={onRemoveComment}
            onResolveThread={onResolveThread}
            onReopenComment={onReopenComment}
            onDeleteThread={onDeleteThread}
          />
        </div>
      )}
    </div>
  );
}
