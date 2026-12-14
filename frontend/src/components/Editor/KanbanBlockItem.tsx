import { h, Fragment } from 'preact';
import { useState, useEffect, useRef, useCallback } from 'preact/hooks';
import { Block, KanbanCard, KanbanColumn } from '../../types';
import {
  KANBAN_COLOR_OPTIONS,
  KANBAN_DRAG_MIME,
  generateKanbanId,
  resolveKanbanData,
} from '../../utils/kanbanHelper';
import { token } from '../../state/auth';
import { currentDocRole } from '../../state/docs';
import { isSharedDocView } from '../../state/ui';
import { EditIcon, CloseIcon, ChevronLeftIcon, ChevronRightIcon, PlusIcon } from '../Common/LineIcons';

interface KanbanBlockItemProps {
  block: Block;
  index: number;
  readOnly?: boolean;
  onUpdate: (index: number, content: string, meta?: any) => void;
  onDeleteBlock: (index: number) => void;
  onInsertBlockBelow?: (index: number) => void;
}

interface DragPayload {
  boardId?: string;
  fromColId: string;
  cardId: string;
}

// 記錄當前正在拖曳的看板 ID，避免同一文件有多個看板時跨看板誤高亮或誤投放
let activeKanbanDragBoardId: string | null = null;

export function KanbanBlockItem({
  block,
  index,
  readOnly: rawReadOnly = false,
  onUpdate,
  onDeleteBlock,
  onInsertBlockBelow,
}: KanbanBlockItemProps) {
  const readOnly =
    rawReadOnly ||
    (isSharedDocView.value && (!token.value || (currentDocRole.value !== 'owner' && currentDocRole.value !== 'editor')));

  const resolved = resolveKanbanData(block);
  const [boardTitle, setBoardTitle] = useState<string>(resolved.title);
  const [columns, setColumns] = useState<KanbanColumn[]>(resolved.columns);
  const lastCommittedColsRef = useRef<KanbanColumn[] | null>(null);
  const lastCommittedTitleRef = useRef<string | null>(null);

  // 新增卡片輸入狀態（對應某欄 ID）
  const [addingCardColId, setAddingCardColId] = useState<string | null>(null);
  const [newCardTitle, setNewCardTitle] = useState<string>('');
  const [newCardTag, setNewCardTag] = useState<string>('');

  // 卡片行內編輯狀態
  const [editingCard, setEditingCard] = useState<{
    colId: string;
    cardId: string;
    title: string;
    description: string;
    tag: string;
  } | null>(null);

  // 拖放視覺與狀態
  const draggingRef = useRef<DragPayload | null>(null);
  const [draggingCardId, setDraggingCardId] = useState<string | null>(null);
  const [dropTargetColId, setDropTargetColId] = useState<string | null>(null);
  const [dropBeforeCardId, setDropBeforeCardId] = useState<string | null>(null);

  // 刪除看板二次確認
  const [showDeleteConfirm, setShowDeleteConfirm] = useState<boolean>(false);

  // 元件卸載或切換 block.id 時清理模組層級拖曳鎖，避免殘留阻斷同頁其他看板拖放
  useEffect(() => {
    const boardId = block.id;
    return () => {
      if (activeKanbanDragBoardId === boardId) {
        activeKanbanDragBoardId = null;
      }
    };
  }, [block.id]);

  // 當外部 block 更新（如 Undo/Redo 或快照還原）時同步內部狀態；忽略剛由自身提交引發的同步避免游標跳動
  useEffect(() => {
    const incomingCols = block.meta?.kanbanColumns;
    const incomingTitle =
      typeof block.meta?.kanbanTitle === 'string'
        ? block.meta.kanbanTitle
        : typeof block.content === 'string'
          ? block.content
          : '';
    if (
      incomingCols &&
      incomingCols === lastCommittedColsRef.current &&
      incomingTitle === lastCommittedTitleRef.current
    ) {
      return;
    }
    const next = resolveKanbanData(block);
    setBoardTitle(next.title);
    setColumns(next.columns);
  }, [block.id, block.content, block.meta?.kanbanTitle, block.meta?.kanbanColumns]);

  const commitChange = useCallback(
    (nextTitle: string, nextColumns: KanbanColumn[]) => {
      lastCommittedTitleRef.current = nextTitle;
      lastCommittedColsRef.current = nextColumns;
      setBoardTitle(nextTitle);
      setColumns(nextColumns);
      onUpdate(index, nextTitle, {
        ...block.meta,
        kanbanTitle: nextTitle,
        kanbanColumns: nextColumns,
      });
    },
    [index, block.meta, onUpdate]
  );

  // 1. 看板標題變更
  const handleBoardTitleInput = (val: string) => {
    if (readOnly) return;
    commitChange(val, columns);
  };

  // 2. 欄位 CRUD
  const handleAddColumn = () => {
    if (readOnly) return;
    const color = KANBAN_COLOR_OPTIONS[columns.length % KANBAN_COLOR_OPTIONS.length].id;
    const nextCol: KanbanColumn = {
      id: generateKanbanId('col'),
      title: `欄位 ${columns.length + 1}`,
      color,
      cards: [],
    };
    commitChange(boardTitle, [...columns, nextCol]);
  };

  const handleRenameColumn = (colId: string, nextName: string) => {
    if (readOnly) return;
    const nextCols = columns.map((col) =>
      col.id === colId ? { ...col, title: nextName } : col
    );
    commitChange(boardTitle, nextCols);
  };

  const handleCycleColumnColor = (colId: string) => {
    if (readOnly) return;
    const nextCols = columns.map((col) => {
      if (col.id !== colId) return col;
      const curIdx = KANBAN_COLOR_OPTIONS.findIndex((c) => c.id === col.color);
      const nextColor = KANBAN_COLOR_OPTIONS[(curIdx + 1 + KANBAN_COLOR_OPTIONS.length) % KANBAN_COLOR_OPTIONS.length].id;
      return { ...col, color: nextColor };
    });
    commitChange(boardTitle, nextCols);
  };

  const handleDeleteColumn = (colId: string) => {
    if (readOnly || columns.length <= 1) return;
    const nextCols = columns.filter((col) => col.id !== colId);
    commitChange(boardTitle, nextCols);
  };

  // 3. 卡片 CRUD
  const handleSubmitNewCard = (colId: string, keepOpen = true) => {
    if (readOnly) return;
    const trimmed = newCardTitle.trim();
    if (!trimmed) {
      setAddingCardColId(null);
      setNewCardTitle('');
      setNewCardTag('');
      return;
    }
    const card: KanbanCard = {
      id: generateKanbanId('card'),
      title: trimmed,
      tag: newCardTag.trim() || undefined,
      done: false,
    };
    const nextCols = columns.map((col) =>
      col.id === colId ? { ...col, cards: [...col.cards, card] } : col
    );
    commitChange(boardTitle, nextCols);
    setNewCardTitle('');
    setNewCardTag('');
    if (!keepOpen) {
      setAddingCardColId(null);
    }
  };

  const handleToggleCardDone = (colId: string, cardId: string) => {
    if (readOnly) return;
    const nextCols = columns.map((col) => {
      if (col.id !== colId) return col;
      return {
        ...col,
        cards: col.cards.map((c) => (c.id === cardId ? { ...c, done: !c.done } : c)),
      };
    });
    commitChange(boardTitle, nextCols);
  };

  const handleDeleteCard = (colId: string, cardId: string) => {
    if (readOnly) return;
    const nextCols = columns.map((col) =>
      col.id === colId ? { ...col, cards: col.cards.filter((c) => c.id !== cardId) } : col
    );
    if (editingCard?.cardId === cardId) {
      setEditingCard(null);
    }
    commitChange(boardTitle, nextCols);
  };

  const handleSaveEditingCard = () => {
    if (readOnly || !editingCard) return;
    const cleanTitle = editingCard.title.trim() || '未命名卡片';
    const cleanDesc = editingCard.description.trim();
    const cleanTag = editingCard.tag.trim();
    const nextCols = columns.map((col) => {
      if (col.id !== editingCard.colId) return col;
      return {
        ...col,
        cards: col.cards.map((c) =>
          c.id === editingCard.cardId
            ? {
                ...c,
                title: cleanTitle,
                description: cleanDesc || undefined,
                tag: cleanTag || undefined,
              }
            : c
        ),
      };
    });
    commitChange(boardTitle, nextCols);
    setEditingCard(null);
  };

  // 4. 卡片移動核心（同時服務拖放、觸控按鈕、鍵盤 Alt+方向鍵）
  const moveCard = useCallback(
    (fromColId: string, cardId: string, toColId: string, beforeCardId?: string | null) => {
      if (readOnly) return;
      const sourceCol = columns.find((c) => c.id === fromColId);
      const targetCol = columns.find((c) => c.id === toColId);
      if (!sourceCol || !targetCol) return;

      const movingCard = sourceCol.cards.find((c) => c.id === cardId);
      if (!movingCard) return;
      if (fromColId === toColId && beforeCardId === cardId) return;

      const nextCols = columns.map((col) => {
        if (col.id === fromColId && col.id === toColId) {
          const remaining = col.cards.filter((c) => c.id !== cardId);
          if (beforeCardId) {
            const insertIdx = remaining.findIndex((c) => c.id === beforeCardId);
            if (insertIdx !== -1) {
              remaining.splice(insertIdx, 0, movingCard);
              return { ...col, cards: remaining };
            }
          }
          remaining.push(movingCard);
          return { ...col, cards: remaining };
        }

        if (col.id === fromColId) {
          return { ...col, cards: col.cards.filter((c) => c.id !== cardId) };
        }

        if (col.id === toColId) {
          const nextCards = [...col.cards];
          if (beforeCardId) {
            const insertIdx = nextCards.findIndex((c) => c.id === beforeCardId);
            if (insertIdx !== -1) {
              nextCards.splice(insertIdx, 0, movingCard);
              return { ...col, cards: nextCards };
            }
          }
          nextCards.push(movingCard);
          return { ...col, cards: nextCards };
        }

        return col;
      });

      commitChange(boardTitle, nextCols);
    },
    [readOnly, columns, boardTitle, commitChange]
  );

  const handleMoveCardByDeltaCol = (colIdx: number, cardId: string, delta: -1 | 1) => {
    const targetCol = columns[colIdx + delta];
    const sourceCol = columns[colIdx];
    if (!sourceCol || !targetCol) return;
    moveCard(sourceCol.id, cardId, targetCol.id, null);
  };

  const handleMoveCardInCol = (colId: string, cardIdx: number, delta: -1 | 1) => {
    const col = columns.find((c) => c.id === colId);
    if (!col) return;
    const nextIdx = cardIdx + delta;
    if (nextIdx < 0 || nextIdx >= col.cards.length) return;
    const nextCards = [...col.cards];
    const [item] = nextCards.splice(cardIdx, 1);
    nextCards.splice(nextIdx, 0, item);
    const nextCols = columns.map((c) => (c.id === colId ? { ...c, cards: nextCards } : c));
    commitChange(boardTitle, nextCols);
  };

  // 5. HTML5 Drag & Drop 事件處理（嚴格 stopPropagation 防止干擾外層 BlockEditor 區塊拖曳）
  const clearDragState = () => {
    if (activeKanbanDragBoardId === block.id) {
      activeKanbanDragBoardId = null;
    }
    draggingRef.current = null;
    setDraggingCardId(null);
    setDropTargetColId(null);
    setDropBeforeCardId(null);
  };

  const canAcceptBoardDrag = (e: DragEvent): boolean => {
    if (draggingRef.current) return true;
    if (activeKanbanDragBoardId && activeKanbanDragBoardId !== block.id) return false;
    return Boolean(e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes(KANBAN_DRAG_MIME));
  };

  const resolveDragPayload = (e: DragEvent): DragPayload | null => {
    if (draggingRef.current) return draggingRef.current;
    try {
      const raw = e.dataTransfer?.getData(KANBAN_DRAG_MIME);
      if (raw) {
        const parsed = JSON.parse(raw) as DragPayload;
        if (parsed?.boardId && parsed.boardId !== block.id) return null;
        if (parsed?.fromColId && parsed?.cardId) return parsed;
      }
    } catch {
      // ignore parse failure
    }
    return null;
  };

  const totalCardsCount = columns.reduce((acc, col) => acc + col.cards.length, 0);

  return (
    <Fragment>
      {!readOnly && showDeleteConfirm && (
        <div
          class="nraft-table-delete-overlay"
          onClick={(e) => {
            e.stopPropagation();
            if ((e.target as HTMLElement).classList.contains('nraft-table-delete-overlay')) {
              setShowDeleteConfirm(false);
            }
          }}
        >
          <div class="nraft-table-delete-dialog" onClick={(e) => e.stopPropagation()}>
            <div class="nraft-table-delete-dialog__icon">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                <line x1="10" y1="11" x2="10" y2="17" />
                <line x1="14" y1="11" x2="14" y2="17" />
              </svg>
            </div>
            <h3 class="nraft-table-delete-dialog__title">確認刪除看板？</h3>
            <p class="nraft-table-delete-dialog__desc">
              此操作將移除此看板中的 {columns.length} 個欄位與 {totalCardsCount} 張卡片。
            </p>
            <div class="nraft-table-delete-dialog__actions">
              <button
                type="button"
                class="nraft-table-delete-dialog__cancel"
                onClick={() => setShowDeleteConfirm(false)}
              >
                取消
              </button>
              <button
                type="button"
                class="nraft-table-delete-dialog__confirm"
                onClick={() => {
                  setShowDeleteConfirm(false);
                  onDeleteBlock(index);
                }}
              >
                確認刪除
              </button>
            </div>
          </div>
        </div>
      )}

      <div
        class={`nui-kanban-block ${readOnly ? 'nui-kanban-block--readonly' : ''}`}
        data-block-type="kanban"
        onKeyDown={(e) => {
          const target = e.target as HTMLElement | null;
          if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
            e.stopPropagation();
          }
        }}
      >
        {/* 頂部看板標題列與工具按鈕 */}
        <div class="nui-kanban-block__header">
          <div class="nui-kanban-block__title-wrap">
            <span class="nui-kanban-block__icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <line x1="9" y1="3" x2="9" y2="21" />
                <line x1="15" y1="3" x2="15" y2="21" />
              </svg>
            </span>
            {readOnly ? (
              <span class="nui-kanban-block__title-text">{boardTitle || '專案看板'}</span>
            ) : (
              <input
                type="text"
                class="nui-kanban-block__title-input"
                value={boardTitle}
                placeholder="輸入看板名稱..."
                aria-label="看板名稱"
                onInput={(e) => handleBoardTitleInput((e.target as HTMLInputElement).value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') {
                    (e.target as HTMLInputElement).blur();
                  }
                }}
              />
            )}
            <span class="nui-kanban-block__stats">
              {columns.length} 欄 · {totalCardsCount} 張卡片
            </span>
          </div>

          {!readOnly && (
            <div class="nui-kanban-block__actions">
              <button
                type="button"
                class="nui-kanban-block__btn"
                onClick={handleAddColumn}
                title="新增看板欄位"
              >
                <PlusIcon size={13} />
                <span>新增欄位</span>
              </button>
              <button
                type="button"
                class="nui-kanban-block__btn nui-kanban-block__btn--danger"
                onClick={() => setShowDeleteConfirm(true)}
                title="刪除此看板"
                aria-label="刪除此看板"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="3 6 5 6 21 6" />
                  <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                </svg>
              </button>
            </div>
          )}
        </div>

        {/* 多欄看板捲動區 */}
        <div class="nui-kanban-block__board" role="region" aria-label={boardTitle || 'Kanban 看板'}>
          {columns.map((col, colIdx) => {
            const colorInfo =
              KANBAN_COLOR_OPTIONS.find((c) => c.id === col.color) || KANBAN_COLOR_OPTIONS[0];
            const isColDropTarget = dropTargetColId === col.id;

            return (
              <div
                key={col.id}
                class={`nui-kanban-col nui-kanban-col--${colorInfo.id} ${isColDropTarget ? 'nui-kanban-col--drop-over' : ''}`}
                data-kanban-col-id={col.id}
                onDragOver={(e) => {
                  if (readOnly) return;
                  if (!canAcceptBoardDrag(e as unknown as DragEvent)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
                  setDropTargetColId(col.id);
                  const colEl = e.currentTarget as HTMLElement;
                  const cardEls = Array.from(colEl.querySelectorAll<HTMLElement>('.nui-kanban-card[data-kanban-card-id]'));
                  let hasMeasuredRect = false;
                  let resolvedBefore: string | null = null;
                  for (const cardEl of cardEls) {
                    const rect = cardEl.getBoundingClientRect();
                    if (rect.height > 0 || rect.top > 0 || rect.bottom > 0) {
                      hasMeasuredRect = true;
                      if (e.clientY < rect.top + rect.height / 2) {
                        resolvedBefore = cardEl.getAttribute('data-kanban-card-id');
                        break;
                      }
                    }
                  }
                  if (hasMeasuredRect && typeof e.clientY === 'number') {
                    setDropBeforeCardId(resolvedBefore);
                  } else {
                    setDropBeforeCardId(null);
                  }
                }}
                onDragLeave={(e) => {
                  if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) {
                    if (dropTargetColId === col.id) {
                      setDropTargetColId(null);
                      setDropBeforeCardId(null);
                    }
                  }
                }}
                onDrop={(e) => {
                  if (readOnly) return;
                  const payload = resolveDragPayload(e as unknown as DragEvent);
                  if (!payload) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const colEl = e.currentTarget as HTMLElement;
                  const cardEls = Array.from(colEl.querySelectorAll<HTMLElement>('.nui-kanban-card[data-kanban-card-id]'));
                  let hasMeasuredRect = false;
                  let resolvedBefore: string | null = null;
                  for (const cardEl of cardEls) {
                    const rect = cardEl.getBoundingClientRect();
                    if (rect.height > 0 || rect.top > 0 || rect.bottom > 0) {
                      hasMeasuredRect = true;
                      if (e.clientY < rect.top + rect.height / 2) {
                        resolvedBefore = cardEl.getAttribute('data-kanban-card-id');
                        break;
                      }
                    }
                  }
                  const finalDropBeforeId =
                    hasMeasuredRect && typeof e.clientY === 'number' ? resolvedBefore : dropBeforeCardId;
                  moveCard(payload.fromColId, payload.cardId, col.id, finalDropBeforeId);
                  clearDragState();
                }}
              >
                {/* 欄位標頭 */}
                <div class="nui-kanban-col__header">
                  <div class="nui-kanban-col__title-group">
                    <button
                      type="button"
                      class="nui-kanban-col__color-dot"
                      style={{ backgroundColor: colorInfo.dot }}
                      disabled={readOnly}
                      title={readOnly ? undefined : '點擊切換欄位色標'}
                      aria-label="切換欄位色標"
                      onClick={() => handleCycleColumnColor(col.id)}
                    />
                    {readOnly ? (
                      <span class="nui-kanban-col__title-text">{col.title}</span>
                    ) : (
                      <input
                        type="text"
                        class="nui-kanban-col__title-input"
                        value={col.title}
                        placeholder={`欄位 ${colIdx + 1}`}
                        aria-label={`欄位 ${colIdx + 1} 名稱`}
                        onInput={(e) => handleRenameColumn(col.id, (e.target as HTMLInputElement).value)}
                        onBlur={(e) => {
                          if (!(e.target as HTMLInputElement).value.trim()) {
                            handleRenameColumn(col.id, `欄位 ${colIdx + 1}`);
                          }
                        }}
                        onKeyDown={(e) => {
                          e.stopPropagation();
                          if (e.key === 'Enter') {
                            (e.target as HTMLInputElement).blur();
                          }
                        }}
                      />
                    )}
                    <span class="nui-kanban-col__count">{col.cards.length}</span>
                  </div>

                  {!readOnly && columns.length > 1 && (
                    <button
                      type="button"
                      class="nui-kanban-col__del-btn"
                      title="刪除此欄位"
                      aria-label={`刪除欄位 ${col.title}`}
                      onClick={() => handleDeleteColumn(col.id)}
                    >
                      <CloseIcon size={12} />
                    </button>
                  )}
                </div>

                {/* 卡片清單 */}
                <div class="nui-kanban-col__cards">
                  {col.cards.length === 0 && (
                    <div class="nui-kanban-col__empty">
                      {readOnly ? '尚無項目' : '拖放卡片到此或點下方新增'}
                    </div>
                  )}

                  {col.cards.map((card, cardIdx) => {
                    const isEditingThis =
                      editingCard?.colId === col.id && editingCard?.cardId === card.id;
                    const isDraggingThis = draggingCardId === card.id;
                    const isDropBeforeThis =
                      dropTargetColId === col.id && dropBeforeCardId === card.id;

                    if (isEditingThis) {
                      return (
                        <div key={card.id} class="nui-kanban-card nui-kanban-card--editing">
                          <input
                            type="text"
                            class="nui-kanban-card__edit-title"
                            value={editingCard.title}
                            placeholder="卡片標題..."
                            autoFocus
                            onInput={(e) =>
                              setEditingCard((prev) =>
                                prev ? { ...prev, title: (e.target as HTMLInputElement).value } : null
                              )
                            }
                            onKeyDown={(e) => {
                              e.stopPropagation();
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleSaveEditingCard();
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                setEditingCard(null);
                              }
                            }}
                          />
                          <textarea
                            class="nui-kanban-card__edit-desc"
                            value={editingCard.description}
                            placeholder="補充說明（選填）..."
                            rows={2}
                            onInput={(e) =>
                              setEditingCard((prev) =>
                                prev
                                  ? { ...prev, description: (e.target as HTMLTextAreaElement).value }
                                  : null
                              )
                            }
                            onKeyDown={(e) => {
                              e.stopPropagation();
                              if (e.key === 'Escape') {
                                e.preventDefault();
                                setEditingCard(null);
                              }
                            }}
                          />
                          <input
                            type="text"
                            class="nui-kanban-card__edit-tag"
                            value={editingCard.tag}
                            placeholder="標籤（如：優先、設計）"
                            onInput={(e) =>
                              setEditingCard((prev) =>
                                prev ? { ...prev, tag: (e.target as HTMLInputElement).value } : null
                              )
                            }
                            onKeyDown={(e) => {
                              e.stopPropagation();
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleSaveEditingCard();
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                setEditingCard(null);
                              }
                            }}
                          />
                          <div class="nui-kanban-card__edit-actions">
                            <button
                              type="button"
                              class="nui-kanban-btn-primary"
                              onClick={handleSaveEditingCard}
                            >
                              儲存
                            </button>
                            <button
                              type="button"
                              class="nui-kanban-btn-ghost"
                              onClick={() => setEditingCard(null)}
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={card.id}
                        class={`nui-kanban-card ${card.done ? 'nui-kanban-card--done' : ''} ${isDraggingThis ? 'nui-kanban-card--dragging' : ''} ${isDropBeforeThis ? 'nui-kanban-card--drop-before' : ''}`}
                        data-kanban-card-id={card.id}
                        draggable={!readOnly}
                        tabIndex={readOnly ? undefined : 0}
                        onKeyDown={(e) => {
                          if (readOnly) return;
                          const targetEl = e.target as HTMLElement | null;
                          if (
                            targetEl &&
                            targetEl !== e.currentTarget &&
                            targetEl.closest('button, input, textarea, select, a')
                          ) {
                            return;
                          }
                          if (e.altKey && e.key === 'ArrowLeft') {
                            e.preventDefault();
                            e.stopPropagation();
                            handleMoveCardByDeltaCol(colIdx, card.id, -1);
                          } else if (e.altKey && e.key === 'ArrowRight') {
                            e.preventDefault();
                            e.stopPropagation();
                            handleMoveCardByDeltaCol(colIdx, card.id, 1);
                          } else if (e.altKey && e.key === 'ArrowUp') {
                            e.preventDefault();
                            e.stopPropagation();
                            handleMoveCardInCol(col.id, cardIdx, -1);
                          } else if (e.altKey && e.key === 'ArrowDown') {
                            e.preventDefault();
                            e.stopPropagation();
                            handleMoveCardInCol(col.id, cardIdx, 1);
                          } else if (e.key === 'Enter') {
                            e.preventDefault();
                            e.stopPropagation();
                            setEditingCard({
                              colId: col.id,
                              cardId: card.id,
                              title: card.title,
                              description: card.description || '',
                              tag: card.tag || '',
                            });
                          }
                        }}
                        onDragStart={(e) => {
                          if (readOnly) return;
                          e.stopPropagation();
                          const payload: DragPayload = { boardId: block.id, fromColId: col.id, cardId: card.id };
                          activeKanbanDragBoardId = block.id;
                          draggingRef.current = payload;
                          setDraggingCardId(card.id);
                          try {
                            e.dataTransfer?.setData(KANBAN_DRAG_MIME, JSON.stringify(payload));
                            e.dataTransfer?.setData('text/plain', card.title);
                            if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
                          } catch {
                            // ignore synthetic drag events
                          }
                        }}
                        onDragOver={(e) => {
                          if (readOnly) return;
                          if (!canAcceptBoardDrag(e as unknown as DragEvent)) return;
                          e.preventDefault();
                          e.stopPropagation();
                          setDropTargetColId(col.id);
                          setDropBeforeCardId(card.id);
                        }}
                        onDrop={(e) => {
                          if (readOnly) return;
                          const payload = resolveDragPayload(e as unknown as DragEvent);
                          if (!payload) return;
                          e.preventDefault();
                          e.stopPropagation();
                          moveCard(payload.fromColId, payload.cardId, col.id, card.id);
                          clearDragState();
                        }}
                        onDragEnd={(e) => {
                          e.stopPropagation();
                          clearDragState();
                        }}
                      >
                        <div class="nui-kanban-card__top">
                          <button
                            type="button"
                            class={`nui-kanban-card__check ${card.done ? 'is-checked' : ''}`}
                            disabled={readOnly}
                            title={card.done ? '標記為未完成' : '標記為已完成'}
                            aria-label={card.done ? '標記為未完成' : '標記為已完成'}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleCardDone(col.id, card.id);
                            }}
                          >
                            {card.done && (
                              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                                <polyline points="20 6 9 17 4 12" />
                              </svg>
                            )}
                          </button>

                          <div
                            class="nui-kanban-card__body"
                            onDblClick={() => {
                              if (readOnly) return;
                              setEditingCard({
                                colId: col.id,
                                cardId: card.id,
                                title: card.title,
                                description: card.description || '',
                                tag: card.tag || '',
                              });
                            }}
                          >
                            <div class="nui-kanban-card__title">{card.title || '未命名卡片'}</div>
                            {card.description && (
                              <div class="nui-kanban-card__desc">{card.description}</div>
                            )}
                            {card.tag && <span class="nui-kanban-card__tag">{card.tag}</span>}
                          </div>
                        </div>

                        {!readOnly && (
                          <div class="nui-kanban-card__toolbar">
                            <div class="nui-kanban-card__move-btns">
                              <button
                                type="button"
                                class="nui-kanban-card__tool-btn"
                                disabled={colIdx === 0}
                                title="移至左欄 (Alt+←)"
                                aria-label="移至左欄"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleMoveCardByDeltaCol(colIdx, card.id, -1);
                                }}
                              >
                                <ChevronLeftIcon size={12} />
                              </button>
                              <button
                                type="button"
                                class="nui-kanban-card__tool-btn"
                                disabled={colIdx === columns.length - 1}
                                title="移至右欄 (Alt+→)"
                                aria-label="移至右欄"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleMoveCardByDeltaCol(colIdx, card.id, 1);
                                }}
                              >
                                <ChevronRightIcon size={12} />
                              </button>
                            </div>
                            <div class="nui-kanban-card__edit-btns">
                              <button
                                type="button"
                                class="nui-kanban-card__tool-btn"
                                title="編輯卡片"
                                aria-label="編輯卡片"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setEditingCard({
                                    colId: col.id,
                                    cardId: card.id,
                                    title: card.title,
                                    description: card.description || '',
                                    tag: card.tag || '',
                                  });
                                }}
                              >
                                <EditIcon size={12} />
                              </button>
                              <button
                                type="button"
                                class="nui-kanban-card__tool-btn nui-kanban-card__tool-btn--del"
                                title="刪除卡片"
                                aria-label="刪除卡片"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDeleteCard(col.id, card.id);
                                }}
                              >
                                <CloseIcon size={12} />
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* 欄位底部新增卡片區 */}
                {!readOnly && (
                  <div class="nui-kanban-col__footer">
                    {addingCardColId === col.id ? (
                      <div class="nui-kanban-add-form">
                        <input
                          type="text"
                          class="nui-kanban-add-form__input"
                          value={newCardTitle}
                          placeholder="輸入卡片標題後按 Enter..."
                          autoFocus
                          onInput={(e) => setNewCardTitle((e.target as HTMLInputElement).value)}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleSubmitNewCard(col.id, true);
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              setAddingCardColId(null);
                              setNewCardTitle('');
                              setNewCardTag('');
                            }
                          }}
                        />
                        <input
                          type="text"
                          class="nui-kanban-add-form__tag"
                          value={newCardTag}
                          placeholder="標籤（選填）"
                          onInput={(e) => setNewCardTag((e.target as HTMLInputElement).value)}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleSubmitNewCard(col.id, true);
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              setAddingCardColId(null);
                              setNewCardTitle('');
                              setNewCardTag('');
                            }
                          }}
                        />
                        <div class="nui-kanban-add-form__actions">
                          <button
                            type="button"
                            class="nui-kanban-btn-primary"
                            onClick={() => handleSubmitNewCard(col.id, false)}
                          >
                            新增卡片
                          </button>
                          <button
                            type="button"
                            class="nui-kanban-btn-ghost"
                            onClick={() => {
                              setAddingCardColId(null);
                              setNewCardTitle('');
                              setNewCardTag('');
                            }}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        class="nui-kanban-col__add-card-btn"
                        onClick={() => {
                          setAddingCardColId(col.id);
                          setNewCardTitle('');
                          setNewCardTag('');
                        }}
                      >
                        + 新增卡片
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* 看板底部快速操作列 */}
        {!readOnly && onInsertBlockBelow && (
          <div class="nui-kanban-block__bottom-bar">
            <button
              type="button"
              class="nui-table-bottom-add-btn nui-table-bottom-add-btn--below"
              onClick={(e) => {
                e.stopPropagation();
                onInsertBlockBelow(index);
              }}
              title="在看板下方新增段落區塊，繼續輸入內容"
            >
              + 在下方新增區塊
            </button>
          </div>
        )}
      </div>
    </Fragment>
  );
}
