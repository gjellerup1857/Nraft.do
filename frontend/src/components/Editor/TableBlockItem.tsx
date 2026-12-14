import { h, Fragment, VNode } from 'preact';
import { useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo } from 'preact/hooks';
import { Block } from '../../types';
import { SettingsIcon, DownloadIcon, PlusIcon, CloseIcon, ChevronRightIcon, MoreHorizontalIcon } from '../Common/LineIcons';
import { evaluateCell, exportToCSV, downloadFile, indexToColLetter, shiftFormula } from '../../utils/tableFormula';
import { resolveTableGrid } from '../../utils/docExport';
import { createKanbanFromTable } from '../../utils/kanbanHelper';
import { renderInlineMarkdown, copyTextWithFallback } from '../../utils/inlineMarkdown';
import { token } from '../../state/auth';
import { currentDocRole } from '../../state/docs';
import { isSharedDocView, toastMessage } from '../../state/ui';

interface TableBlockItemProps {
  block: Block;
  index: number;
  readOnly?: boolean;
  onUpdate: (index: number, content: string, meta?: any) => void;
  onDeleteBlock: (index: number) => void;
  onInsertBlockBelow?: (index: number) => void;
  onInsertKanbanBlockBelow?: (index: number, kanbanBlock: Block) => void;
}

// ──────────────────────────────────────────
// 刪除二次確認對話框組件 (R1)
// ──────────────────────────────────────────
export function DeleteConfirmDialog({
  onConfirm,
  onCancel,
}: {
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      class="nraft-table-delete-overlay"
      onClick={(e) => {
        if ((e.target as HTMLElement).classList.contains('nraft-table-delete-overlay')) {
          onCancel();
        }
      }}
    >
      <div class="nraft-table-delete-dialog">
        <div class="nraft-table-delete-dialog__icon">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="3 6 5 6 21 6" />
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
            <line x1="10" y1="11" x2="10" y2="17" />
            <line x1="14" y1="11" x2="14" y2="17" />
          </svg>
        </div>
        <h3 class="nraft-table-delete-dialog__title">確認刪除表格？</h3>
        <p class="nraft-table-delete-dialog__desc">
          此操作無法復原，表格中的所有資料與計算公式將被永久移除。
        </p>
        <div class="nraft-table-delete-dialog__actions">
          <button
            type="button"
            class="nraft-table-delete-dialog__cancel"
            onClick={onCancel}
          >
            取消
          </button>
          <button
            type="button"
            class="nraft-table-delete-dialog__confirm"
            onClick={onConfirm}
          >
            確認刪除
          </button>
        </div>
      </div>
    </div>
  );
}

// ──────────────────────────────────────────
// 更多選項選單組件 (R5, 完全對齊圖 4 規範)
// ──────────────────────────────────────────
interface MenuItem {
  icon?: string | VNode;
  label?: string;
  hasArrow?: boolean;
  action?: () => void;
  divider?: boolean;
  highlight?: boolean;
}

export function TableMoreMenu({
  onClose,
  onDownloadCSV,
  onAddKanbanView,
}: {
  onClose: () => void;
  onDownloadCSV: () => void;
  onAddKanbanView?: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [onClose]);

  const menuItems: MenuItem[] = [
    {
      icon: (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <line x1="3" y1="9" x2="21" y2="9" />
          <line x1="9" y1="21" x2="9" y2="9" />
        </svg>
      ),
      label: '版面配置與可見性',
      hasArrow: true,
    },
    {
      icon: (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
        </svg>
      ),
      label: '篩選',
      hasArrow: true,
    },
    {
      icon: (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m3 8 4-4 4 4" />
          <path d="M7 4v16" />
          <path d="m21 16-4 4-4-4" />
          <path d="M17 20V4" />
        </svg>
      ),
      label: '排序',
      hasArrow: true,
    },
    {
      icon: (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="7" height="7" rx="1.5" />
          <rect x="14" y="3" width="7" height="7" rx="1.5" />
          <rect x="3" y="14" width="7" height="7" rx="1.5" />
          <rect x="14" y="14" width="7" height="7" rx="1.5" />
        </svg>
      ),
      label: '群組',
      hasArrow: true,
    },
    { divider: true },
    {
      icon: (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <line x1="3" y1="9" x2="21" y2="9" />
          <line x1="3" y1="15" x2="21" y2="15" />
          <line x1="9" y1="3" x2="9" y2="21" />
        </svg>
      ),
      label: '新增表格檢視',
      hasArrow: false,
    },
    {
      icon: (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <circle cx="8.5" cy="8.5" r="1.5" />
          <polyline points="21 15 16 10 5 21" />
        </svg>
      ),
      label: '新增圖庫檢視',
      hasArrow: false,
    },
    {
      icon: (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="4" y="4" width="4" height="16" rx="1" />
          <rect x="10" y="4" width="4" height="11" rx="1" />
          <rect x="16" y="4" width="4" height="14" rx="1" />
        </svg>
      ),
      label: '新增 Kanban 檢視',
      hasArrow: false,
      action: onAddKanbanView,
    },
    { divider: true },
    { icon: <DownloadIcon size={14} />, label: '下載為 CSV', hasArrow: false, action: onDownloadCSV, highlight: true },
    { divider: true },
    { icon: <SettingsIcon size={14} />, label: '集合設定', hasArrow: true },
  ];

  return (
    <div ref={menuRef} class="nraft-table-more-menu" onClick={(e) => e.stopPropagation()}>
      {menuItems.map((item, i) => {
        if (item.divider) {
          return <div key={`div-${i}`} class="nraft-table-more-menu__divider" />;
        }
        return (
          <button
            key={item.label || i}
            type="button"
            class={`nraft-table-more-menu__item${item.highlight ? ' nraft-table-more-menu__item--highlight' : ''}`}
            onClick={() => {
              if (item.action) {
                item.action();
              }
              onClose();
            }}
          >
            <span class="nraft-table-more-menu__icon">{item.icon}</span>
            <span class="nraft-table-more-menu__label">{item.label}</span>
            {item.hasArrow && (
              <span class="nraft-table-more-menu__arrow">
                <ChevronRightIcon size={13} />
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

// ──────────────────────────────────────────
// 表頭可編輯標題（Unmanaged DOM + IME 組字防護，杜絕表頭打字游標跳回開頭）
// ──────────────────────────────────────────
function EditableTableHeader({
  value,
  readOnly,
  onChange,
}: {
  value: string;
  readOnly: boolean;
  onChange: (nextVal: string) => void;
}) {
  const spanRef = useRef<HTMLSpanElement | null>(null);
  const mountedElRef = useRef<HTMLSpanElement | null>(null);
  const isComposingRef = useRef(false);
  const lastLocalValRef = useRef(value);
  const latestValRef = useRef(value);
  latestValRef.current = value;

  const attachRef = useCallback((el: HTMLSpanElement | null) => {
    spanRef.current = el;
    if (el && el !== mountedElRef.current) {
      mountedElRef.current = el;
      el.textContent = latestValRef.current;
      lastLocalValRef.current = latestValRef.current;
    }
  }, []);

  useLayoutEffect(() => {
    const el = spanRef.current;
    if (!el || isComposingRef.current) return;
    const isFocused = document.activeElement === el;
    if (isFocused && value === lastLocalValRef.current) return;
    if (el.textContent !== value) {
      el.textContent = value;
    }
    lastLocalValRef.current = value;
  }, [value, readOnly]);

  const emit = (el: HTMLElement, trimVal = false) => {
    const raw = el.textContent || '';
    const next = trimVal ? raw.trim() : raw;
    if (next === lastLocalValRef.current) return;
    lastLocalValRef.current = next;
    onChange(next);
  };

  return (
    <span
      ref={attachRef}
      class="nui-table-th-title"
      contentEditable={!readOnly}
      onCompositionStart={readOnly ? undefined : () => { isComposingRef.current = true; }}
      onCompositionEnd={readOnly ? undefined : (e) => {
        isComposingRef.current = false;
        emit(e.currentTarget as HTMLElement, false);
      }}
      onInput={readOnly ? undefined : (e) => {
        const ie = e as InputEvent;
        if (isComposingRef.current || ie.isComposing) return;
        emit(e.currentTarget as HTMLElement, false);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
      }}
      onBlur={readOnly ? undefined : (e) => {
        if (isComposingRef.current) return;
        emit(e.currentTarget as HTMLElement, true);
      }}
    />
  );
}

// ──────────────────────────────────────────
// 表格主組件
// ──────────────────────────────────────────
export function TableBlockItem({ block, index, readOnly: rawReadOnly = false, onUpdate, onDeleteBlock, onInsertBlockBelow, onInsertKanbanBlockBelow }: TableBlockItemProps) {
  const readOnly =
    rawReadOnly ||
    (isSharedDocView.value && (!token.value || (currentDocRole.value !== 'owner' && currentDocRole.value !== 'editor')));

  const resolvedInitialGrid = resolveTableGrid(block, { evaluateFormulas: false, keepRawHeaders: true });
  const hasStoredGrid = resolvedInitialGrid.headers.length > 0;
  const initialHeaders = hasStoredGrid ? resolvedInitialGrid.headers : ['標題 1', '標題 2', '標題 3'];
  const initialRows = hasStoredGrid
    ? resolvedInitialGrid.rows.length > 0
      ? resolvedInitialGrid.rows
      : [new Array(initialHeaders.length).fill('')]
    : [
        ['項目 A', '內容說明...', '已完成'],
        ['項目 B', '進行中...', '--'],
      ];

  const [headers, setHeaders] = useState<string[]>(initialHeaders);
  const [rows, setRows] = useState<string[][]>(initialRows);

  // 欄位寬度拖曳調整 (Resizable Columns)
  const initialWidths: number[] = block.meta?.columnWidths || headers.map(() => 140);
  const [columnWidths, setColumnWidths] = useState<number[]>(initialWidths);

  const columnWidthsRef = useRef<number[]>(columnWidths);
  columnWidthsRef.current = columnWidths;
  const latestBlockRef = useRef<Block>(block);
  latestBlockRef.current = block;
  const latestIndexRef = useRef<number>(index);
  latestIndexRef.current = index;
  const latestOnUpdateRef = useRef(onUpdate);
  latestOnUpdateRef.current = onUpdate;
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      if (resizeCleanupRef.current) {
        resizeCleanupRef.current();
        resizeCleanupRef.current = null;
      }
    };
  }, []);

  // 當 headers 數量變化時自動校準寬度陣列
  useEffect(() => {
    if (columnWidths.length !== headers.length) {
      setColumnWidths(headers.map((_, i) => columnWidths[i] || 140));
    }
  }, [headers.length]);

  // 選取儲存格座標 (錨點) 與多格選取範圍 (Selection Range)
  const [selectedCell, setSelectedCell] = useState<{ row: number; col: number } | null>(null);
  const [selectionRange, setSelectionRange] = useState<{
    startRow: number;
    startCol: number;
    endRow: number;
    endCol: number;
  } | null>(null);
  const selectionRangeRef = useRef<{
    startRow: number;
    startCol: number;
    endRow: number;
    endCol: number;
  } | null>(null);
  const [isSelectingRange, setIsSelectingRange] = useState(false);
  const isSelectingRangeRef = useRef(false);

  // 正規化矩形選取範圍，確保 min <= max
  const getNormalizedRange = (range: { startRow: number; startCol: number; endRow: number; endCol: number } | null) => {
    if (!range) return null;
    return {
      minRow: Math.min(range.startRow, range.endRow),
      maxRow: Math.max(range.startRow, range.endRow),
      minCol: Math.min(range.startCol, range.endCol),
      maxCol: Math.max(range.startCol, range.endCol),
    };
  };

  // 滾動容器與表格外框 ref
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const tableWrapRef = useRef<HTMLDivElement>(null);
  const wasSelectedBeforePointerRef = useRef<{ row: number; col: number } | null>(null);
  const pointerDidDragRangeRef = useRef<boolean>(false);
  const didMouseDownRef = useRef<boolean>(false);
  const [scrollState, setScrollState] = useState<{ canScrollLeft: boolean; canScrollRight: boolean }>({
    canScrollLeft: false,
    canScrollRight: false,
  });
  const [isTableActive, setIsTableActive] = useState(false);

  const checkScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const canScrollLeft = el.scrollLeft > 2;
    const canScrollRight = el.scrollWidth - el.clientWidth - el.scrollLeft > 2;
    setScrollState((prev) => {
      if (prev.canScrollLeft === canScrollLeft && prev.canScrollRight === canScrollRight) {
        return prev;
      }
      return { canScrollLeft, canScrollRight };
    });
  }, []);

  useEffect(() => {
    checkScroll();
    const el = scrollContainerRef.current;
    if (!el) return;

    const handleResize = () => checkScroll();
    window.addEventListener('resize', handleResize, { passive: true });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => checkScroll());
      ro.observe(el);
    }

    return () => {
      window.removeEventListener('resize', handleResize);
      if (ro) ro.disconnect();
    };
  }, [headers.length, rows.length, columnWidths, checkScroll]);

  // 全域監聽滑鼠放開，結束範圍拖曳選取
  useEffect(() => {
    if (!isSelectingRange) return;
    const handleGlobalMouseUp = () => {
      isSelectingRangeRef.current = false;
      setIsSelectingRange(false);
    };
    window.addEventListener('mouseup', handleGlobalMouseUp);
    return () => window.removeEventListener('mouseup', handleGlobalMouseUp);
  }, [isSelectingRange]);
  // 編輯中儲存格座標（原地儲存格高亮編輯 + session ID 原子狀態機，杜絕殘留卡死）
  const [editingCell, setEditingCell] = useState<{ row: number; col: number } | null>(null);
  const [editValue, setEditValue] = useState<string>('');
  const [editingSessionId, setEditingSessionId] = useState<number>(0);
  const editingCellRef = useRef<{ row: number; col: number } | null>(null);
  const editValueRef = useRef<string>('');
  const headersRef = useRef<string[]>(headers);
  const rowsRef = useRef<string[][]>(rows);
  headersRef.current = headers;
  rowsRef.current = rows;
  const editSessionSeqRef = useRef<number>(0);
  const activeSessionIdRef = useRef<number>(0);
  const handledSessionIdRef = useRef<number>(0);

  // 刪除二次確認對話框 (R1)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  // 右上角更多選單 (R5)
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  // 表頭最右側 hover 出現「+ 新增欄位」按鈕 (R4 圖 5)
  const [hoveredHeaderRight, setHoveredHeaderRight] = useState(false);

  // 公式選取與滑鼠拖曳帶入狀態
  const [isDraggingFormula, setIsDraggingFormula] = useState(false);
  const isDraggingFormulaRef = useRef<boolean>(false);
  const [formulaSelectionRange, setFormulaSelectionRange] = useState<{
    startRow: number;
    startCol: number;
    endRow: number;
    endCol: number;
  } | null>(null);
  const formulaBaseRef = useRef<{ base: string; hasCloseParen: boolean } | null>(null);
  const editingInputRef = useRef<HTMLTextAreaElement | null>(null);

  // Excel 智慧填滿控點 (Auto-fill handle) 拖曳狀態
  const [isAutoFilling, setIsAutoFilling] = useState(false);
  const [fillSourceCell, setFillSourceCell] = useState<{ row: number; col: number } | null>(null);
  const [fillRange, setFillRange] = useState<{
    startRow: number;
    startCol: number;
    endRow: number;
    endCol: number;
  } | null>(null);

  // 全域監聽滑鼠放開，結束公式拖曳選取並保持輸入框焦點
  useEffect(() => {
    if (!isDraggingFormula) return;
    const handleGlobalMouseUp = () => {
      isDraggingFormulaRef.current = false;
      setIsDraggingFormula(false);
      if (editingInputRef.current) {
        editingInputRef.current.focus({ preventScroll: true });
      }
    };
    window.addEventListener('mouseup', handleGlobalMouseUp);
    return () => window.removeEventListener('mouseup', handleGlobalMouseUp);
  }, [isDraggingFormula]);

  // 進入新儲存格編輯 session 時顯式聚焦並將游標置於文字尾端（不強制全選覆蓋既有文字）
  useEffect(() => {
    if (!editingCell || editingSessionId === 0 || typeof window === 'undefined') return;
    let caretPositioned = false;
    const focusInput = () => {
      const inputEl = editingInputRef.current;
      if (!inputEl) return;
      if (typeof inputEl.focus === 'function' && window.document.activeElement !== inputEl) {
        inputEl.focus({ preventScroll: true });
      }
      if (!caretPositioned && typeof inputEl.setSelectionRange === 'function') {
        caretPositioned = true;
        const endPos = inputEl.value.length;
        try {
          inputEl.setSelectionRange(endPos, endPos);
        } catch {
          // 忽略部分測試環境不支援 setSelectionRange 的例外
        }
      }
    };
    focusInput();
    const raf = window.requestAnimationFrame(focusInput);
    return () => window.cancelAnimationFrame(raf);
  }, [editingSessionId, editingCell?.row, editingCell?.col]);

  // 當外部 block.meta 更新時同步內部狀態（同時相容 tableHeaders/tableRows 與 tableData）
  useEffect(() => {
    const resolved = resolveTableGrid(block, { evaluateFormulas: false, keepRawHeaders: true });
    if (resolved.headers.length > 0) {
      const nextRows = resolved.rows.length > 0 ? resolved.rows : [new Array(resolved.headers.length).fill('')];
      headersRef.current = resolved.headers;
      rowsRef.current = nextRows;
      setHeaders(resolved.headers);
      setRows(nextRows);

      // 若外部變更導致編輯中的座標越界，立即退出編輯防止殘留幽靈編輯態
      const curEdit = editingCellRef.current;
      if (curEdit && (curEdit.row >= nextRows.length || curEdit.col >= resolved.headers.length)) {
        handledSessionIdRef.current = activeSessionIdRef.current;
        editingCellRef.current = null;
        editValueRef.current = '';
        setEditingCell(null);
        setFormulaSelectionRange(null);
        isDraggingFormulaRef.current = false;
        setIsDraggingFormula(false);
        formulaBaseRef.current = null;
      }
    }
    if (Array.isArray(block.meta?.columnWidths)) {
      setColumnWidths(block.meta.columnWidths);
    }
  }, [block.meta?.tableHeaders, block.meta?.tableRows, block.meta?.tableData, block.meta?.columnWidths]);

  // 若切換為唯讀狀態，強制結束任何進行中的編輯與選取狀態
  useEffect(() => {
    if (!readOnly) return;
    if (editingCellRef.current) {
      handledSessionIdRef.current = activeSessionIdRef.current;
      editingCellRef.current = null;
      editValueRef.current = '';
      setEditingCell(null);
      setFormulaSelectionRange(null);
      isDraggingFormulaRef.current = false;
      setIsDraggingFormula(false);
      formulaBaseRef.current = null;
    }
    setSelectedCell(null);
    selectionRangeRef.current = null;
    setSelectionRange(null);
  }, [readOnly]);

  // 提交變更並回寫到上層 block
  const commitChange = useCallback((newHeaders: string[], newRows: string[][], newWidths?: number[]) => {
    headersRef.current = newHeaders;
    rowsRef.current = newRows;
    setHeaders(newHeaders);
    setRows(newRows);
    const nextWidths = newWidths ?? columnWidths;
    if (newWidths) {
      setColumnWidths(newWidths);
    }
    onUpdate(index, block.content || '', {
      ...block.meta,
      tableHeaders: newHeaders,
      tableRows: newRows,
      columnWidths: nextWidths,
    });
  }, [index, block, onUpdate, columnWidths]);

  // 解析公式前綴基底字串，方便連續選取或替換
  const extractFormulaBase = (val: string): { base: string; hasCloseParen: boolean } => {
    let base = val;
    let hasCloseParen = false;
    if (base.endsWith(')')) {
      base = base.slice(0, -1);
      hasCloseParen = true;
    }
    // 移除末尾已存在的單一座標或範圍引用（例如 A1 或 A1:B2）
    base = base.replace(/([A-Za-z]+\d+(:[A-Za-z]+\d+)?)$/, '');
    return { base, hasCloseParen };
  };

  // 全域監聽滑鼠放開，結束 Excel 智慧填滿拖曳並執行公式相對位移複製
  useEffect(() => {
    if (!isAutoFilling) return;
    const handleGlobalFillMouseUp = () => {
      if (fillSourceCell && fillRange) {
        const { startRow, startCol, endRow, endCol } = fillRange;
        if (startRow !== endRow || startCol !== endCol) {
          const sourceVal = rows[fillSourceCell.row]?.[fillSourceCell.col] ?? '';
          const newRows = rows.map((r) => [...r]);

          for (let r = startRow; r <= endRow; r++) {
            for (let c = startCol; c <= endCol; c++) {
              if (r === fillSourceCell.row && c === fillSourceCell.col) {
                continue;
              }
              const deltaRow = r - fillSourceCell.row;
              const deltaCol = c - fillSourceCell.col;

              if (sourceVal.startsWith('=')) {
                // 公式：智慧位移相對引用
                newRows[r][c] = shiftFormula(sourceVal, deltaRow, deltaCol);
              } else {
                // 普通值複製
                newRows[r][c] = sourceVal;
              }
            }
          }
          commitChange(headers, newRows);
        }
      }
      setIsAutoFilling(false);
      setFillSourceCell(null);
      setFillRange(null);
    };

    window.addEventListener('mouseup', handleGlobalFillMouseUp);
    return () => window.removeEventListener('mouseup', handleGlobalFillMouseUp);
  }, [isAutoFilling, fillSourceCell, fillRange, rows, headers, commitChange]);

  // 計算所有儲存格的即時顯示值（傳入當前座標防範自引用循環公式）
  const computedGrid = useMemo(() => {
    return rows.map((row, rowIdx) => {
      return headers.map((_, colIdx) => {
        const raw = row[colIdx] ?? '';
        return evaluateCell(raw, rows, new Set([`${rowIdx},${colIdx}`]));
      });
    });
  }, [headers, rows]);

  // 統一開啟儲存格原地編輯 session（分配獨立遞增 sessionId，徹底根除舊旗標鎖死下一格）
  const openEditSession = useCallback((rowIdx: number, colIdx: number, initialValue?: string) => {
    if (readOnly) return;
    const nextSessionId = editSessionSeqRef.current + 1;
    editSessionSeqRef.current = nextSessionId;
    activeSessionIdRef.current = nextSessionId;

    const resolvedVal = initialValue !== undefined ? initialValue : (rowsRef.current[rowIdx]?.[colIdx] ?? '');
    const targetCell = { row: rowIdx, col: colIdx };
    const singleRange = { startRow: rowIdx, startCol: colIdx, endRow: rowIdx, endCol: colIdx };

    editingCellRef.current = targetCell;
    editValueRef.current = resolvedVal;
    selectionRangeRef.current = singleRange;
    isDraggingFormulaRef.current = false;
    formulaBaseRef.current = null;

    setSelectedCell(targetCell);
    setSelectionRange(singleRange);
    setEditingCell(targetCell);
    setEditValue(resolvedVal);
    setEditingSessionId(nextSessionId);
    setFormulaSelectionRange(null);
    setIsDraggingFormula(false);

    // 響應式優化：自動平滑滾動確保編輯中儲存格進入可視範圍（避免窄螢幕/手機端被邊界裁切）
    setTimeout(() => {
      const activeCellEl = scrollContainerRef.current?.querySelector(
        '.nui-mini-table__cell--editing, .nui-mini-table__cell--selected'
      );
      if (activeCellEl && typeof (activeCellEl as HTMLElement).scrollIntoView === 'function') {
        (activeCellEl as HTMLElement).scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
      }
    }, 50);
  }, [readOnly]);

  // 進入儲存格編輯狀態（原地高亮編輯）
  const startEditing = useCallback((rowIdx: number, colIdx: number) => {
    openEditSession(rowIdx, colIdx);
  }, [openEditSession]);

  // 取消當前編輯 session（不寫入變更並立即退出編輯態）
  const cancelEditing = useCallback((expectedSessionId?: number) => {
    const currentSessionId = activeSessionIdRef.current;
    if (expectedSessionId !== undefined && expectedSessionId !== currentSessionId) {
      return;
    }
    if (!editingCellRef.current) return;
    handledSessionIdRef.current = currentSessionId;
    editingCellRef.current = null;
    editValueRef.current = '';
    isDraggingFormulaRef.current = false;
    formulaBaseRef.current = null;
    setEditingCell(null);
    setFormulaSelectionRange(null);
    setIsDraggingFormula(false);
  }, []);

  // 儲存並退出編輯模式（透過 sessionId 確保同一次編輯最多提交一次且絕不誤擋下一次編輯）
  const finishEditing = useCallback((expectedSessionId?: number) => {
    const currentSessionId = activeSessionIdRef.current;
    if (expectedSessionId !== undefined && expectedSessionId !== currentSessionId) {
      return;
    }
    if (handledSessionIdRef.current === currentSessionId) {
      return;
    }
    const activeCell = editingCellRef.current;
    if (!activeCell) return;

    handledSessionIdRef.current = currentSessionId;
    const { row, col } = activeCell;
    const latestValue = editValueRef.current;
    const latestHeaders = headersRef.current;
    const latestRows = rowsRef.current;

    editingCellRef.current = null;
    isDraggingFormulaRef.current = false;
    formulaBaseRef.current = null;
    setEditingCell(null);
    setFormulaSelectionRange(null);
    setIsDraggingFormula(false);

    if (row >= 0 && row < latestRows.length && col >= 0 && col < latestHeaders.length) {
      const newRows = latestRows.map((r, rI) => {
        if (rI !== row) return r;
        const nr = [...r];
        nr[col] = latestValue;
        return nr;
      });
      commitChange(latestHeaders, newRows);
    }
  }, [commitChange]);

  // 全域點擊安全網：當處於編輯狀態時，點擊表格外部或表格內非資料格區域立即提交並結束編輯
  // 徹底防止目標元件呼叫 preventDefault()/stopPropagation() 吞掉 textarea blur 而卡死在編輯態
  useEffect(() => {
    if (!editingCell) return;
    const handleDocumentMouseDown = (e: MouseEvent) => {
      if (!editingCellRef.current) return;
      const target = e.target as HTMLElement | null;
      const wrapEl = tableWrapRef.current;
      if (!target) return;

      // 點擊在表格內部的資料格上：交由 handleCellMouseDown 精準處理（自己格 / 公式選取 / 切換他格）
      if (wrapEl && wrapEl.contains(target)) {
        if (target.closest('td.nui-mini-table__cell')) {
          return;
        }
        // 點擊表格內非資料格區域（例如表頭、刪除欄、新增列、更多選單、底部按鈕）：立即提交退出編輯
        finishEditing();
        return;
      }

      // 點擊表格外部任何區域：立即提交退出編輯並清除表格選取狀態
      finishEditing();
      setIsTableActive(false);
      setSelectedCell(null);
      selectionRangeRef.current = null;
      setSelectionRange(null);
    };

    document.addEventListener('mousedown', handleDocumentMouseDown, true);
    return () => document.removeEventListener('mousedown', handleDocumentMouseDown, true);
  }, [editingCell, finishEditing]);

  // 儲存並導航至相鄰儲存格（支援 Tab、Shift+Tab、Enter 連續輸入與自動增列）
  const finishEditingAndNavigate = (deltaRow: number, deltaCol: number, autoCreateRow = false) => {
    const activeCell = editingCellRef.current;
    if (!activeCell) return;
    const currentSessionId = activeSessionIdRef.current;
    if (handledSessionIdRef.current === currentSessionId) return;
    handledSessionIdRef.current = currentSessionId;

    const { row, col } = activeCell;
    const latestHeaders = headersRef.current;
    const latestRows = rowsRef.current;
    const latestValue = editValueRef.current;

    let newRows = latestRows.map((r, rI) => {
      if (rI !== row) return r;
      const nr = [...r];
      nr[col] = latestValue;
      return nr;
    });

    let targetRow = row + deltaRow;
    let targetCol = col + deltaCol;

    // 水平跳轉換行處理
    if (deltaCol > 0 && targetCol >= latestHeaders.length) {
      targetRow += 1;
      targetCol = 0;
    } else if (deltaCol < 0 && targetCol < 0) {
      targetRow -= 1;
      targetCol = latestHeaders.length - 1;
    }

    // 若需要自動新增列（到達或超過最末列）
    if (targetRow >= newRows.length && (autoCreateRow || deltaRow > 0 || (deltaCol > 0 && targetRow >= newRows.length))) {
      const emptyRow = new Array(latestHeaders.length).fill('');
      newRows = [...newRows, emptyRow];
    }

    commitChange(latestHeaders, newRows);

    if (targetRow >= 0 && targetRow < newRows.length && targetCol >= 0 && targetCol < latestHeaders.length) {
      // 透過 openEditSession 分配全新的 sessionId，確保下一格可正常失焦提交與切換，不再卡死
      openEditSession(targetRow, targetCol, newRows[targetRow]?.[targetCol] ?? '');
    } else {
      editingCellRef.current = null;
      editValueRef.current = '';
      setEditingCell(null);
      setFormulaSelectionRange(null);
      isDraggingFormulaRef.current = false;
      setIsDraggingFormula(false);
      formulaBaseRef.current = null;
    }
  };

  // 儲存格滑鼠按下記錄公式選取或多格框選起點
  const handleCellMouseDown = (rowIdx: number, colIdx: number, e: MouseEvent) => {
    if (readOnly) return;

    const activeEdit = editingCellRef.current;
    const activeVal = editValueRef.current;

    // 1. 若處於公式輸入中（以 = 開頭），執行公式範圍拖曳選取
    if (activeEdit && activeVal.startsWith('=')) {
      e.preventDefault(); // 阻止輸入框 blur
      const baseInfo = extractFormulaBase(activeVal);
      formulaBaseRef.current = baseInfo;
      isDraggingFormulaRef.current = true;
      setIsDraggingFormula(true);
      setFormulaSelectionRange({
        startRow: rowIdx,
        startCol: colIdx,
        endRow: rowIdx,
        endCol: colIdx,
      });

      const cellCoordStr = `${indexToColLetter(colIdx)}${rowIdx + 1}`;
      const newFormula = `${baseInfo.base}${cellCoordStr}${
        baseInfo.hasCloseParen || baseInfo.base.endsWith('(') ? ')' : ''
      }`;
      editValueRef.current = newFormula;
      setEditValue(newFormula);
      return;
    }

    // 2. 若按住 Shift 鍵，以既有 selectedCell 作為錨點，擴展框選區域至 (rowIdx, colIdx)
    if (e.shiftKey && selectedCell) {
      e.preventDefault();
      if (activeEdit) {
        finishEditing();
      }
      const updatedRange = {
        startRow: selectedCell.row,
        startCol: selectedCell.col,
        endRow: rowIdx,
        endCol: colIdx,
      };
      selectionRangeRef.current = updatedRange;
      setSelectionRange(updatedRange);
      tableWrapRef.current?.focus({ preventScroll: true });
      return;
    }

    // 3. 一般滑鼠左鍵點擊：先記錄按下前該格是否已處於單格選中狀態，再設定錨點與啟動框選
    if (e.button === 0) {
      const targetEl = e.target as HTMLElement | null;
      if (targetEl?.closest('a.nraft-inline-link, .nui-table-fill-handle')) {
        if (activeEdit && (activeEdit.row !== rowIdx || activeEdit.col !== colIdx)) {
          finishEditing();
        }
        return;
      }
      if (activeEdit && activeEdit.row === rowIdx && activeEdit.col === colIdx) {
        // 點擊編輯中儲存格的 padding 空白區域時，維持編輯態並聚焦 textarea（整個儲存格皆為編輯區）
        if (!targetEl?.closest('textarea, input')) {
          e.preventDefault();
          editingInputRef.current?.focus({ preventScroll: true });
        }
        return;
      }

      didMouseDownRef.current = true;
      pointerDidDragRangeRef.current = false;

      const curRange = selectionRangeRef.current || selectionRange;
      const isSingleSelectedAlready =
        !activeEdit &&
        selectedCell?.row === rowIdx &&
        selectedCell?.col === colIdx &&
        (!curRange || (curRange.startRow === curRange.endRow && curRange.startCol === curRange.endCol));
      wasSelectedBeforePointerRef.current = isSingleSelectedAlready ? { row: rowIdx, col: colIdx } : null;

      if (activeEdit && (activeEdit.row !== rowIdx || activeEdit.col !== colIdx)) {
        finishEditing();
      }
      setSelectedCell({ row: rowIdx, col: colIdx });
      const initialRange = {
        startRow: rowIdx,
        startCol: colIdx,
        endRow: rowIdx,
        endCol: colIdx,
      };
      selectionRangeRef.current = initialRange;
      setSelectionRange(initialRange);
      isSelectingRangeRef.current = true;
      setIsSelectingRange(true);
      e.preventDefault(); // 阻止瀏覽器反白文字破壞表格選取
      tableWrapRef.current?.focus({ preventScroll: true });
    }
  };

  // 智慧填滿控點按下滑鼠，啟動拖曳填滿
  const handleFillHandleMouseDown = (rowIdx: number, colIdx: number, e: MouseEvent) => {
    if (readOnly) return;
    e.preventDefault();
    e.stopPropagation();
    setIsAutoFilling(true);
    setFillSourceCell({ row: rowIdx, col: colIdx });
    setFillRange({
      startRow: rowIdx,
      startCol: colIdx,
      endRow: rowIdx,
      endCol: colIdx,
    });
  };

  // 儲存格滑鼠滑過動態更新公式選取範圍、多格選取範圍或填滿擴展範圍
  const handleCellMouseEnter = (rowIdx: number, colIdx: number) => {
    if (readOnly) return;
    // 1. 公式輸入模式下的選區拖曳
    if (isDraggingFormula && formulaSelectionRange && formulaBaseRef.current) {
      const startRow = formulaSelectionRange.startRow;
      const startCol = formulaSelectionRange.startCol;
      const minRow = Math.min(startRow, rowIdx);
      const maxRow = Math.max(startRow, rowIdx);
      const minCol = Math.min(startCol, colIdx);
      const maxCol = Math.max(startCol, colIdx);

      let rangeStr = '';
      if (minRow === maxRow && minCol === maxCol) {
        rangeStr = `${indexToColLetter(minCol)}${minRow + 1}`;
      } else {
        rangeStr = `${indexToColLetter(minCol)}${minRow + 1}:${indexToColLetter(maxCol)}${maxRow + 1}`;
      }

      const baseInfo = formulaBaseRef.current;
      const newFormula = `${baseInfo.base}${rangeStr}${
        baseInfo.hasCloseParen || baseInfo.base.endsWith('(') ? ')' : ''
      }`;
      editValueRef.current = newFormula;
      setEditValue(newFormula);
      setFormulaSelectionRange({
        startRow,
        startCol,
        endRow: rowIdx,
        endCol: colIdx,
      });
      return;
    }

    // 2. Excel 智慧填滿控點拖曳擴展
    if (isAutoFilling && fillSourceCell) {
      const minRow = Math.min(fillSourceCell.row, rowIdx);
      const maxRow = Math.max(fillSourceCell.row, rowIdx);
      const minCol = Math.min(fillSourceCell.col, colIdx);
      const maxCol = Math.max(fillSourceCell.col, colIdx);

      setFillRange({
        startRow: minRow,
        startCol: minCol,
        endRow: maxRow,
        endCol: maxCol,
      });
      return;
    }

    // 3. 多格矩形框選拖曳
    if ((isSelectingRange || isSelectingRangeRef.current) && (selectionRangeRef.current || selectionRange)) {
      const cur = selectionRangeRef.current || selectionRange!;
      if (rowIdx !== cur.startRow || colIdx !== cur.startCol) {
        pointerDidDragRangeRef.current = true;
        wasSelectedBeforePointerRef.current = null;
      }
      const updated = {
        ...cur,
        endRow: rowIdx,
        endCol: colIdx,
      };
      selectionRangeRef.current = updated;
      setSelectionRange(updated);
    }
  };

  // 點選儲存格：第一下選中儲存格；已選中狀態下再點擊一下直接進入編輯模式
  const handleCellClick = (rowIdx: number, colIdx: number, e?: MouseEvent) => {
    if (readOnly) return;
    const targetEl = e?.target as HTMLElement | null;
    if (targetEl?.closest('input, textarea, a.nraft-inline-link, .nui-table-fill-handle')) {
      return;
    }
    const activeEdit = editingCellRef.current;
    if (activeEdit && editValueRef.current.startsWith('=')) {
      // 公式選取模式下由 handleCellMouseDown 處理，不退出編輯
      return;
    }
    if (e?.shiftKey) return;
    if (activeEdit && activeEdit.row === rowIdx && activeEdit.col === colIdx) {
      return;
    }

    if (didMouseDownRef.current) {
      didMouseDownRef.current = false;
      const shouldEnterEdit =
        !pointerDidDragRangeRef.current &&
        wasSelectedBeforePointerRef.current?.row === rowIdx &&
        wasSelectedBeforePointerRef.current?.col === colIdx;
      wasSelectedBeforePointerRef.current = null;
      pointerDidDragRangeRef.current = false;

      if (shouldEnterEdit) {
        startEditing(rowIdx, colIdx);
      }
      return;
    }

    // 相容測試環境直接調用 cell.click()（無前導 mousedown 事件）
    const curRange = selectionRangeRef.current || selectionRange;
    const isSingleSelectedAlready =
      !activeEdit &&
      selectedCell?.row === rowIdx &&
      selectedCell?.col === colIdx &&
      (!curRange || (curRange.startRow === curRange.endRow && curRange.startCol === curRange.endCol));

    if (activeEdit && (activeEdit.row !== rowIdx || activeEdit.col !== colIdx)) {
      finishEditing();
    }

    if (isSingleSelectedAlready) {
      startEditing(rowIdx, colIdx);
      return;
    }

    setSelectedCell({ row: rowIdx, col: colIdx });
    const singleRange = { startRow: rowIdx, startCol: colIdx, endRow: rowIdx, endCol: colIdx };
    selectionRangeRef.current = singleRange;
    setSelectionRange(singleRange);
    tableWrapRef.current?.focus({ preventScroll: true });
  };

  // 雙擊儲存格進入編輯（防重複重置正在編輯的儲存格，若先前正在編輯其他格則先提交）
  const handleCellDoubleClick = (rowIdx: number, colIdx: number) => {
    if (readOnly) return;
    const activeEdit = editingCellRef.current;
    if (activeEdit?.row === rowIdx && activeEdit?.col === colIdx) return;
    if (activeEdit) {
      finishEditing();
    }
    openEditSession(rowIdx, colIdx);
  };

  // 欄位寬度拖曳調整 (Resizable Columns)
  const handleResizeStart = (colIdx: number, e: MouseEvent) => {
    if (readOnly) return;
    e.preventDefault();
    e.stopPropagation();
    if (resizeCleanupRef.current) {
      resizeCleanupRef.current();
      resizeCleanupRef.current = null;
    }
    const startX = e.clientX;
    const startWidth = columnWidthsRef.current[colIdx] || 140;

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const deltaX = moveEvent.clientX - startX;
      const newWidth = Math.max(60, startWidth + deltaX);
      const updated = [...columnWidthsRef.current];
      updated[colIdx] = newWidth;
      columnWidthsRef.current = updated;
      setColumnWidths(updated);
    };

    const cleanup = () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };

    const handleMouseUp = () => {
      cleanup();
      if (resizeCleanupRef.current === cleanup) {
        resizeCleanupRef.current = null;
      }
      const latestBlock = latestBlockRef.current;
      latestOnUpdateRef.current(latestIndexRef.current, latestBlock.content || '', {
        ...latestBlock.meta,
        tableHeaders: headersRef.current,
        tableRows: rowsRef.current,
        columnWidths: [...columnWidthsRef.current],
      });
    };

    resizeCleanupRef.current = cleanup;
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  };

  // 表頭文字編輯
  const handleHeaderChange = (colIdx: number, val: string) => {
    if (readOnly) return;
    if (headers[colIdx] === val) return;
    const newHeaders = [...headers];
    newHeaders[colIdx] = val;
    commitChange(newHeaders, rows);
  };

  // 新增欄位 (R4 圖 5 綠色按鈕點擊觸發)
  const handleAddColumn = () => {
    if (readOnly) return;
    const newColName = `標題 ${headers.length + 1}`;
    const newHeaders = [...headers, newColName];
    const newRows = rows.map((r) => [...r, '']);
    const newWidths = [...columnWidths, 140];
    commitChange(newHeaders, newRows, newWidths);
  };

  // 在指定位置插入欄位
  const handleInsertColumn = (colIdx: number, after = true) => {
    if (readOnly) return;
    const targetIdx = after ? colIdx + 1 : colIdx;
    const newColName = `欄位 ${headers.length + 1}`;
    const newHeaders = [...headers];
    newHeaders.splice(targetIdx, 0, newColName);
    const newRows = rows.map((r) => {
      const nr = [...r];
      nr.splice(targetIdx, 0, '');
      return nr;
    });
    const newWidths = [...columnWidths];
    newWidths.splice(targetIdx, 0, 140);
    commitChange(newHeaders, newRows, newWidths);
  };

  // 刪除指定欄位（同步過濾 columnWidths 並夾限選區，避免欄寬錯位與越界寫入）
  const handleDeleteColumn = (colIdx: number) => {
    if (readOnly) return;
    if (headers.length <= 1) return;
    const newHeaders = headers.filter((_, i) => i !== colIdx);
    const newRows = rows.map((r) => r.filter((_, i) => i !== colIdx));
    const newWidths = columnWidths.filter((_, i) => i !== colIdx);

    if (selectedCell) {
      const clampedCol = Math.max(0, Math.min(selectedCell.col, newHeaders.length - 1));
      setSelectedCell({ row: selectedCell.row, col: clampedCol });
      const clampedRange = {
        startRow: selectedCell.row,
        startCol: clampedCol,
        endRow: selectedCell.row,
        endCol: clampedCol,
      };
      setSelectionRange(clampedRange);
      selectionRangeRef.current = clampedRange;
    } else {
      setSelectionRange(null);
      selectionRangeRef.current = null;
    }

    const activeEdit = editingCellRef.current;
    if (activeEdit && (activeEdit.col === colIdx || activeEdit.col >= newHeaders.length)) {
      cancelEditing();
    }

    commitChange(newHeaders, newRows, newWidths);
  };

  // 新增列
  const handleAddRow = () => {
    if (readOnly) return;
    const emptyRow = new Array(headers.length).fill('');
    commitChange(headers, [...rows, emptyRow]);
  };

  // 在指定位置插入列
  const handleInsertRow = (rowIdx: number, after = true) => {
    if (readOnly) return;
    const targetIdx = after ? rowIdx + 1 : rowIdx;
    const emptyRow = new Array(headers.length).fill('');
    const newRows = [...rows];
    newRows.splice(targetIdx, 0, emptyRow);
    commitChange(headers, newRows);
  };

  // 刪除指定列
  const handleDeleteRow = (rowIdx: number) => {
    if (readOnly) return;
    if (rows.length <= 1) {
      // 剩最後一列時清空內容
      const emptyRow = new Array(headers.length).fill('');
      commitChange(headers, [emptyRow]);
      return;
    }
    const newRows = rows.filter((_, i) => i !== rowIdx);
    if (selectedCell) {
      const clampedRow = Math.max(0, Math.min(selectedCell.row, newRows.length - 1));
      setSelectedCell({ row: clampedRow, col: selectedCell.col });
    }
    const activeEdit = editingCellRef.current;
    if (activeEdit && (activeEdit.row === rowIdx || activeEdit.row >= newRows.length)) {
      cancelEditing();
    }
    commitChange(headers, newRows);
  };

  // 刪除表格請求 (R1 二次確認)
  const handleRequestDelete = () => {
    if (readOnly) return;
    setShowDeleteConfirm(true);
  };

  const handleConfirmDelete = () => {
    if (readOnly) return;
    setShowDeleteConfirm(false);
    onDeleteBlock(index);
  };

  const handleCancelDelete = () => {
    setShowDeleteConfirm(false);
  };

  // 鍵盤導航與表格操作（Nraft.do 流暢試算表體驗，支援多格選取、批量刪除與複製）
  const handleTableKeyDown = (e: KeyboardEvent) => {
    if (readOnly) return;
    // 若正在儲存格原地編輯中，由編輯控點的 onKeyDown 獨立處理
    if (editingCellRef.current) return;

    if (selectedCell) {
      const { row, col } = selectedCell;
      const currentSelection = selectionRangeRef.current || selectionRange;
      const normalized = getNormalizedRange(currentSelection);
      const isMulti = Boolean(normalized && (normalized.minRow !== normalized.maxRow || normalized.minCol !== normalized.maxCol));

      // 1. 支援 Cmd+C / Ctrl+C 複製多選內容為 TSV 剪貼簿格式
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c' && normalized) {
        e.preventDefault();
        const lines: string[] = [];
        for (let r = normalized.minRow; r <= normalized.maxRow; r++) {
          const rowVals: string[] = [];
          for (let c = normalized.minCol; c <= normalized.maxCol; c++) {
            rowVals.push(computedGrid[r]?.[c] ?? rows[r]?.[c] ?? '');
          }
          lines.push(rowVals.join('\t'));
        }
        const text = lines.join('\n');
        void copyTextWithFallback(text);
        return;
      }

      // 2. Shift + 方向鍵：擴展 / 縮減多格選取範圍
      if (e.shiftKey && currentSelection) {
        let newEndRow = currentSelection.endRow;
        let newEndCol = currentSelection.endCol;
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          newEndRow = Math.max(0, currentSelection.endRow - 1);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          newEndRow = Math.min(rows.length - 1, currentSelection.endRow + 1);
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          newEndCol = Math.max(0, currentSelection.endCol - 1);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          newEndCol = Math.min(headers.length - 1, currentSelection.endCol + 1);
        } else {
          return;
        }
        const updatedRange = { ...currentSelection, endRow: newEndRow, endCol: newEndCol };
        selectionRangeRef.current = updatedRange;
        setSelectionRange(updatedRange);
        return;
      }

      // 3. 一般方向鍵：移動單格並重置選取範圍為 1x1
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (row > 0) {
          const nextR = row - 1;
          setSelectedCell({ row: nextR, col });
          const single = { startRow: nextR, startCol: col, endRow: nextR, endCol: col };
          selectionRangeRef.current = single;
          setSelectionRange(single);
        }
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (row < rows.length - 1) {
          const nextR = row + 1;
          setSelectedCell({ row: nextR, col });
          const single = { startRow: nextR, startCol: col, endRow: nextR, endCol: col };
          selectionRangeRef.current = single;
          setSelectionRange(single);
        }
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (col > 0) {
          const nextC = col - 1;
          setSelectedCell({ row, col: nextC });
          const single = { startRow: row, startCol: nextC, endRow: row, endCol: nextC };
          selectionRangeRef.current = single;
          setSelectionRange(single);
        }
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (col < headers.length - 1) {
          const nextC = col + 1;
          setSelectedCell({ row, col: nextC });
          const single = { startRow: row, startCol: nextC, endRow: row, endCol: nextC };
          selectionRangeRef.current = single;
          setSelectionRange(single);
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        startEditing(row, col);
      } else if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        if (isMulti && normalized) {
          // 批量清空多性格選取區域內的內容
          const newRows = rows.map((r, rI) => {
            if (rI < normalized.minRow || rI > normalized.maxRow) return r;
            const nr = [...r];
            for (let c = normalized.minCol; c <= normalized.maxCol; c++) {
              nr[c] = '';
            }
            return nr;
          });
          commitChange(headers, newRows);
        } else {
          // 單格清空
          const newRows = rows.map((r, rI) => {
            if (rI !== row) return r;
            const nr = [...r];
            nr[col] = '';
            return nr;
          });
          commitChange(headers, newRows);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        const single = selectedCell
          ? { startRow: selectedCell.row, startCol: selectedCell.col, endRow: selectedCell.row, endCol: selectedCell.col }
          : null;
        selectionRangeRef.current = single;
        setSelectionRange(single);
      } else if (e.key === 'Tab') {
        e.preventDefault();
        const deltaCol = e.shiftKey ? -1 : 1;
        let nextRow = row;
        let nextCol = col + deltaCol;
        let curRows = rows;
        if (deltaCol > 0 && nextCol >= headers.length) {
          nextRow += 1;
          nextCol = 0;
        } else if (deltaCol < 0 && nextCol < 0) {
          nextRow -= 1;
          nextCol = headers.length - 1;
        }
        if (nextRow >= curRows.length && deltaCol > 0) {
          const emptyRow = new Array(headers.length).fill('');
          curRows = [...curRows, emptyRow];
          commitChange(headers, curRows);
        }
        if (nextRow >= 0 && nextRow < curRows.length && nextCol >= 0 && nextCol < headers.length) {
          setSelectedCell({ row: nextRow, col: nextCol });
          const single = { startRow: nextRow, startCol: nextCol, endRow: nextRow, endCol: nextCol };
          selectionRangeRef.current = single;
          setSelectionRange(single);
        }
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // 直接鍵盤打字進入編輯（統一走 openEditSession 分配新 sessionId，杜絕失焦卡死）
        e.preventDefault();
        openEditSession(row, col, e.key);
      }
      return;
    }

    const target = e.target as HTMLElement;
    if (
      target.tagName !== 'TD' &&
      target.tagName !== 'TH' &&
      target.tagName !== 'INPUT' &&
      target.tagName !== 'TEXTAREA' &&
      !target.isContentEditable
    ) {
      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        handleRequestDelete();
      }
    }
  };

  // 匯出 CSV (R5 核心動作)
  const handleDownloadCSV = () => {
    const csvContent = exportToCSV(headers, rows);
    downloadFile(csvContent, 'table.csv');
  };

  // 從目前表格生成 Kanban 看板檢視並插入於表格下方
  const handleAddKanbanView = () => {
    if (readOnly) return;
    if (onInsertKanbanBlockBelow) {
      const kanbanBlock = createKanbanFromTable(headers, computedGrid);
      onInsertKanbanBlockBelow(index, kanbanBlock);
      toastMessage.value = { text: '已依表格資料建立 Kanban 看板檢視' };
    } else {
      toastMessage.value = { text: '目前檢視不支援新增 Kanban 看板區塊' };
    }
  };

  return (
    <Fragment>
      {/* R1: 刪除二次確認對話框 */}
      {!readOnly && showDeleteConfirm && (
        <DeleteConfirmDialog
          onConfirm={handleConfirmDelete}
          onCancel={handleCancelDelete}
        />
      )}

      <div
        ref={tableWrapRef}
        class={`nraft-block-item__table-wrap ${readOnly ? 'nraft-block-item__table-wrap--readonly' : ''} ${showMoreMenu ? 'has-active-menu' : ''} ${isTableActive ? 'is-active-table' : ''}`}
        tabIndex={0}
        onKeyDown={handleTableKeyDown}
        onClick={() => {
          setIsTableActive(true);
          if (showMoreMenu) setShowMoreMenu(false);
        }}
        onFocus={() => setIsTableActive(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setIsTableActive(false);
            if (!editingCellRef.current) {
              setSelectedCell(null);
              selectionRangeRef.current = null;
              setSelectionRange(null);
            }
          }
        }}
      >
        {/* Nraft.do 風格集合頂部視圖工具列（依指示移除左側「表格」與「+」，僅在 hover 時顯示右側功能列） */}
        {!readOnly && (
          <div class="nui-table-header-bar">
            <div class="nui-table-header-bar__right">
              {/* 快速新增列按鈕 */}
              <button
                type="button"
                class="nui-table-action-icon-btn"
                onClick={handleAddRow}
                title="在下方新增一列"
                aria-label="在下方新增一列"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" />
                  <line x1="12" y1="8" x2="12" y2="16" />
                  <line x1="8" y1="12" x2="16" y2="12" />
                </svg>
              </button>

              {/* 右上角更多選項按鈕 (R5 圖 4) */}
              <div class="nui-table-more-container">
                <button
                  type="button"
                  class="nui-table-action-icon-btn nui-table-btn--more"
                  title="表格更多選項"
                  aria-label="表格更多選項"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowMoreMenu((prev) => !prev);
                  }}
                >
                  <MoreHorizontalIcon size={14} />
                </button>

                {showMoreMenu && (
                  <TableMoreMenu
                    onClose={() => setShowMoreMenu(false)}
                    onDownloadCSV={handleDownloadCSV}
                    onAddKanbanView={handleAddKanbanView}
                  />
                )}
              </div>

              {/* 表格刪除按鈕 (R1 觸發二次確認) */}
              <button
                type="button"
                class="nui-table-delete-action-btn"
                onClick={handleRequestDelete}
                title="刪除此表格"
                aria-label="刪除此表格"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polyline points="3 6 5 6 21 6" />
                  <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                </svg>
              </button>
            </div>
          </div>
        )}

        {/* 表格主體 (外層非滾動外框負責圓角邊框與邊界陰影指示，避免水平滾動時陰影偏移或破圖) */}
        <div
          class={`nui-table-scroll-frame ${scrollState.canScrollLeft ? 'can-scroll-left' : ''} ${scrollState.canScrollRight ? 'can-scroll-right' : ''}`}
        >
          <div
            ref={scrollContainerRef}
            class={`nui-table-scroll-container ${scrollState.canScrollLeft ? 'can-scroll-left' : ''} ${scrollState.canScrollRight ? 'can-scroll-right' : ''}`}
            onScroll={checkScroll}
          >
            <table class="nui-mini-table">
            <thead>
              <tr
                onMouseEnter={() => !readOnly && setHoveredHeaderRight(true)}
                onMouseLeave={() => !readOnly && setHoveredHeaderRight(false)}
              >
                {/* 序號列標頭 */}
                <th class="nui-table-th--index">#</th>

                {/* 各欄位標題 */}
                {headers.map((hText, colIdx) => (
                  <th
                    key={`th-${colIdx}`}
                    class="nui-table-th-item"
                    style={{
                      width: `${columnWidths[colIdx] || 140}px`,
                      minWidth: `${columnWidths[colIdx] || 140}px`,
                    }}
                    title={readOnly ? undefined : "點擊修改欄位名稱，右側邊界可拖曳調整欄寬"}
                  >
                    <span class="nui-table-th-content">
                      <span class="nui-table-th-type-icon">{indexToColLetter(colIdx)}</span>
                      <EditableTableHeader
                        value={hText}
                        readOnly={readOnly}
                        onChange={(val) => handleHeaderChange(colIdx, val)}
                      />
                      {!readOnly && headers.length > 1 && (
                        <button
                          type="button"
                          class="nui-table-col-del-btn"
                          title="刪除此欄"
                          aria-label="刪除此欄"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteColumn(colIdx);
                          }}
                        >
                          <CloseIcon size={11} />
                        </button>
                      )}
                    </span>
                    {/* 欄位寬度拖曳控制把手 (Resizable Column Handle) */}
                    {!readOnly && (
                      <div
                        class="nui-table-col-resizer"
                        onMouseDown={(e) => handleResizeStart(colIdx, e)}
                        title="拖曳調整欄寬"
                      />
                    )}
                  </th>
                ))}

                {/* 標題列最右側尾端：hover 出現翠綠色新增欄位按鈕 (R4 圖 5) */}
                {!readOnly && (
                  <th class="nui-table-th--add-col">
                    <div class="nui-table-add-col-wrap">
                      <button
                        type="button"
                        class={`nui-table-add-col-btn${hoveredHeaderRight ? ' nui-table-add-col-btn--visible' : ''}`}
                        onClick={handleAddColumn}
                        title="新增欄位"
                        aria-label="新增欄位"
                      >
                        <PlusIcon size={13} />
                      </button>
                      {hoveredHeaderRight && (
                        <div class="nui-table-add-col-tooltip">新增欄位</div>
                      )}
                    </div>
                  </th>
                )}
              </tr>
            </thead>

            <tbody>
              {rows.map((row, rowIdx) => (
                <tr key={`tr-${rowIdx}`}>
                  {/* 列號與操作 */}
                  <td class="nui-table-td--index" title={readOnly ? undefined : "列操作"}>
                    <span class="nui-table-row-num">{rowIdx + 1}</span>
                    {!readOnly && (
                      <div class="nui-table-row-actions">
                        <button
                          type="button"
                          class="nui-table-row-action-btn"
                          title="在下方插入一列"
                          aria-label="在下方插入一列"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleInsertRow(rowIdx, true);
                          }}
                        >
                          <PlusIcon size={11} />
                        </button>
                        {rows.length > 1 && (
                          <button
                            type="button"
                            class="nui-table-row-action-btn nui-table-row-action-btn--del"
                            title="刪除此列"
                            aria-label="刪除此列"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteRow(rowIdx);
                            }}
                          >
                            <CloseIcon size={11} />
                          </button>
                        )}
                      </div>
                    )}
                  </td>

                  {/* 儲存格 */}
                  {headers.map((_, colIdx) => {
                    const rawVal = row[colIdx] ?? '';
                    const displayVal = computedGrid[rowIdx]?.[colIdx] ?? '';

                    const normalized = getNormalizedRange(selectionRange);
                    const isMulti = normalized && (normalized.minRow !== normalized.maxRow || normalized.minCol !== normalized.maxCol);
                    const isInRange = Boolean(
                      normalized &&
                      rowIdx >= normalized.minRow &&
                      rowIdx <= normalized.maxRow &&
                      colIdx >= normalized.minCol &&
                      colIdx <= normalized.maxCol
                    );

                    const isSelected = selectedCell?.row === rowIdx && selectedCell?.col === colIdx;
                    const isSingleSelected = isSelected && !isMulti;
                    const isEditing = editingCell?.row === rowIdx && editingCell?.col === colIdx;

                    const isRangeTop = isMulti && isInRange && rowIdx === normalized.minRow;
                    const isRangeBottom = isMulti && isInRange && rowIdx === normalized.maxRow;
                    const isRangeLeft = isMulti && isInRange && colIdx === normalized.minCol;
                    const isRangeRight = isMulti && isInRange && colIdx === normalized.maxCol;

                    const isFormulaSelected =
                      !readOnly &&
                      formulaSelectionRange &&
                      rowIdx >= Math.min(formulaSelectionRange.startRow, formulaSelectionRange.endRow) &&
                      rowIdx <= Math.max(formulaSelectionRange.startRow, formulaSelectionRange.endRow) &&
                      colIdx >= Math.min(formulaSelectionRange.startCol, formulaSelectionRange.endCol) &&
                      colIdx <= Math.max(formulaSelectionRange.startCol, formulaSelectionRange.endCol);
                    const isAutoFillingCell =
                      !readOnly &&
                      fillRange &&
                      rowIdx >= fillRange.startRow &&
                      rowIdx <= fillRange.endRow &&
                      colIdx >= fillRange.startCol &&
                      colIdx <= fillRange.endCol;

                    let cellClass = 'nui-mini-table__cell';
                    if (isInRange) {
                      if (isMulti) {
                        cellClass += ' nui-mini-table__cell--in-range';
                        if (isRangeTop) cellClass += ' nui-mini-table__cell--range-top';
                        if (isRangeBottom) cellClass += ' nui-mini-table__cell--range-bottom';
                        if (isRangeLeft) cellClass += ' nui-mini-table__cell--range-left';
                        if (isRangeRight) cellClass += ' nui-mini-table__cell--range-right';
                      } else {
                        cellClass += ' nui-mini-table__cell--selected';
                      }
                    }
                    if (!readOnly && isEditing) cellClass += ' nui-mini-table__cell--editing';
                    if (isFormulaSelected) cellClass += ' nui-mini-table__cell--formula-selecting';
                    if (isAutoFillingCell) cellClass += ' nui-mini-table__cell--auto-filling';

                    const shouldShowFillHandle = !readOnly && !isEditing && (
                      isMulti
                        ? (rowIdx === normalized.maxRow && colIdx === normalized.maxCol)
                        : isSingleSelected
                    );
                    const currentEditSessionId = editingSessionId;

                    return (
                      <td
                        key={`td-${rowIdx}-${colIdx}`}
                        style={{
                          width: `${columnWidths[colIdx] || 140}px`,
                          maxWidth: `${columnWidths[colIdx] || 140}px`,
                        }}
                        class={cellClass}
                        onClick={(e) => handleCellClick(rowIdx, colIdx, e)}
                        onDblClick={() => handleCellDoubleClick(rowIdx, colIdx)}
                        onMouseDown={(e) => handleCellMouseDown(rowIdx, colIdx, e)}
                        onMouseEnter={() => handleCellMouseEnter(rowIdx, colIdx)}
                        title={rawVal.startsWith('=') ? `公式: ${rawVal}` : undefined}
                      >
                        {/* 原地文字編輯：與儲存格等寬高不浮動，編輯態直接高亮儲存格本體 */}
                        {!readOnly && isEditing ? (
                          <div class="nui-table-cell-editor-wrap nui-table-floating-card-wrap">
                            <div class="nui-table-cell-editor-mirror" aria-hidden="true">
                              {editValue ? `${editValue}\u200b` : '\u200b'}
                            </div>
                            <textarea
                              ref={editingInputRef}
                              rows={1}
                              class="nui-table-editing-card-input nui-table-cell-inline-input"
                              value={editValue}
                              autoFocus={true}
                              spellcheck={false}
                              onMouseDown={(e) => e.stopPropagation()}
                              onClick={(e) => e.stopPropagation()}
                              onInput={(e) => {
                                const nextVal = (e.target as HTMLTextAreaElement).value;
                                editValueRef.current = nextVal;
                                setEditValue(nextVal);
                              }}
                              onBlur={(e) => {
                                if (isDraggingFormulaRef.current) return;
                                finishEditing(currentEditSessionId);
                                const nextTarget = e.relatedTarget as Node | null;
                                if (nextTarget && tableWrapRef.current && !tableWrapRef.current.contains(nextTarget)) {
                                  setIsTableActive(false);
                                  setSelectedCell(null);
                                  selectionRangeRef.current = null;
                                  setSelectionRange(null);
                                }
                              }}
                              onKeyDown={(e) => {
                                if (e.isComposing || e.keyCode === 229) {
                                  return;
                                }
                                if (e.key === 'Tab') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  const deltaCol = e.shiftKey ? -1 : 1;
                                  finishEditingAndNavigate(0, deltaCol, true);
                                } else if (e.key === 'Enter' && !e.shiftKey) {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  finishEditingAndNavigate(1, 0, true);
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  cancelEditing(currentEditSessionId);
                                  tableWrapRef.current?.focus({ preventScroll: true });
                                }
                              }}
                            />
                          </div>
                        ) : (
                          <Fragment>
                            <div
                              class="nui-table-cell-display"
                              dangerouslySetInnerHTML={{
                                __html: displayVal
                                  ? renderInlineMarkdown(displayVal)
                                  : (!readOnly ? '<span class="nui-table-cell-placeholder">輸入內容...</span>' : '')
                              }}
                            />
                            {/* Excel 智慧填滿控點 (Auto-fill Handle) */}
                            {shouldShowFillHandle && (
                              <div
                                class="nui-table-fill-handle"
                                onMouseDown={(e) => handleFillHandleMouseDown(rowIdx, colIdx, e)}
                                title="拖曳以自動填滿（智慧複製公式與格式）"
                              />
                            )}
                          </Fragment>
                        )}
                      </td>
                    );
                  })}

                  {/* 對齊尾端新增欄位留白 */}
                  {!readOnly && <td class="nui-table-td--add-col" />}
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>

        {/* 表格底部快速新增列與下方新增區塊 */}
        {!readOnly && (
          <div class="nui-table-bottom-bar">
            <button
              type="button"
              class="nui-table-bottom-add-btn"
              onClick={handleAddRow}
              title="在表格內部新增一列"
            >
              + 新增一列
            </button>
            <button
              type="button"
              class="nui-table-bottom-add-btn nui-table-bottom-add-btn--below"
              onClick={(e) => {
                e.stopPropagation();
                if (onInsertBlockBelow) {
                  onInsertBlockBelow(index);
                }
              }}
              title="在表格下方新增段落區塊，繼續輸入內容"
            >
              + 在下方新增區塊
            </button>
          </div>
        )}
      </div>
    </Fragment>
  );
}
