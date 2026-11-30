import type { Block, KanbanCard, KanbanColumn, KanbanColumnColor } from '../types';

export const KANBAN_DRAG_MIME = 'application/x-nraft-kanban-card';

export const KANBAN_COLOR_OPTIONS: Array<{ id: KanbanColumnColor; label: string; dot: string }> = [
  { id: 'slate', label: '灰藍', dot: '#64748b' },
  { id: 'blue', label: '經典藍', dot: '#2563eb' },
  { id: 'emerald', label: '翠綠', dot: '#10b981' },
  { id: 'amber', label: '琥珀', dot: '#f59e0b' },
  { id: 'rose', label: '玫紅', dot: '#e11d48' },
  { id: 'purple', label: '紫羅蘭', dot: '#8b5cf6' },
];

export function generateKanbanId(prefix: 'col' | 'card' | 'blk'): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * 建立預設三欄 Kanban 看板資料（「待辦 / 進行中 / 已完成」）
 */
export function createDefaultKanbanColumns(empty = false): KanbanColumn[] {
  if (empty) {
    return [
      { id: generateKanbanId('col'), title: '待辦', color: 'slate', cards: [] },
      { id: generateKanbanId('col'), title: '進行中', color: 'blue', cards: [] },
      { id: generateKanbanId('col'), title: '已完成', color: 'emerald', cards: [] },
    ];
  }

  return [
    {
      id: generateKanbanId('col'),
      title: '待辦',
      color: 'slate',
      cards: [
        {
          id: generateKanbanId('card'),
          title: '規劃階段目標',
          description: '',
          tag: '計畫',
          done: false,
        },
      ],
    },
    {
      id: generateKanbanId('col'),
      title: '進行中',
      color: 'blue',
      cards: [
        {
          id: generateKanbanId('card'),
          title: '核心項目執行中',
          description: '',
          tag: '優先',
          done: false,
        },
      ],
    },
    {
      id: generateKanbanId('col'),
      title: '已完成',
      color: 'emerald',
      cards: [
        {
          id: generateKanbanId('card'),
          title: '建立看板框架',
          description: '',
          tag: '',
          done: true,
        },
      ],
    },
  ];
}

/**
 * 容錯正規化任意看板欄位結構，確保元件、匯出與 AI 萃取共用一致結構
 */
export function normalizeKanbanColumns(raw: unknown): KanbanColumn[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return createDefaultKanbanColumns();
  }

  const normalized: KanbanColumn[] = [];
  raw.forEach((col, colIdx) => {
    if (!col || typeof col !== 'object') return;
    const rec = col as Record<string, unknown>;
    const id =
      typeof rec.id === 'string' && rec.id.trim()
        ? rec.id.trim()
        : `col-${colIdx + 1}`;
    const title =
      typeof rec.title === 'string'
        ? rec.title
        : `欄位 ${colIdx + 1}`;
    const color =
      typeof rec.color === 'string' && rec.color.trim()
        ? rec.color.trim()
        : KANBAN_COLOR_OPTIONS[colIdx % KANBAN_COLOR_OPTIONS.length].id;

    const rawCards = Array.isArray(rec.cards) ? rec.cards : [];
    const cards: KanbanCard[] = [];
    rawCards.forEach((c, cardIdx) => {
      if (!c || typeof c !== 'object') return;
      const cRec = c as Record<string, unknown>;
      const cardId =
        typeof cRec.id === 'string' && cRec.id.trim()
          ? cRec.id.trim()
          : `card-${colIdx + 1}-${cardIdx + 1}`;
      const cardTitle = typeof cRec.title === 'string' ? cRec.title : '';
      const cardDesc = typeof cRec.description === 'string' ? cRec.description : '';
      const cardTag = typeof cRec.tag === 'string' ? cRec.tag : '';
      const cardDone = Boolean(cRec.done);
      cards.push({
        id: cardId,
        title: cardTitle,
        description: cardDesc || undefined,
        tag: cardTag || undefined,
        done: cardDone,
      });
    });

    normalized.push({ id, title, color, cards });
  });

  return normalized.length > 0 ? normalized : createDefaultKanbanColumns();
}

/**
 * 解析單一 Kanban 區塊的標題與欄位列表（不改變原物件）
 */
export function resolveKanbanData(block?: Block | null): {
  title: string;
  columns: KanbanColumn[];
} {
  const hasExplicitTitle =
    typeof block?.meta?.kanbanTitle === 'string' || typeof block?.content === 'string';
  const title =
    typeof block?.meta?.kanbanTitle === 'string'
      ? block.meta.kanbanTitle
      : typeof block?.content === 'string'
        ? block.content
        : hasExplicitTitle
          ? ''
          : '專案看板';
  const hasStoredCols = Array.isArray(block?.meta?.kanbanColumns) && block!.meta!.kanbanColumns.length > 0;
  const columns = hasStoredCols
    ? normalizeKanbanColumns(block!.meta!.kanbanColumns)
    : createDefaultKanbanColumns();
  return { title, columns };
}

/**
 * 建立一個完整的 Kanban Block 物件
 */
export function createKanbanBlock(options?: {
  title?: string;
  columns?: KanbanColumn[];
  empty?: boolean;
}): Block {
  const title = options?.title ?? '專案看板';
  const columns = options?.columns ?? createDefaultKanbanColumns(Boolean(options?.empty));
  return {
    id: generateKanbanId('blk'),
    type: 'kanban',
    content: title,
    meta: {
      kanbanTitle: title,
      kanbanColumns: columns,
    },
  };
}

const STATUS_HEADER_RE = /^(狀態|進度|階段|分類|status|state|stage|phase|column|category)$/i;
const DONE_LABEL_RE = /(完成|結束|done|completed|closed|resolved|已發布)/i;
const PROGRESS_LABEL_RE = /(進行|處理|開發|審查|review|doing|progress|wip|active)/i;

/**
 * 從表格資料智慧生成 Kanban 看板區塊（供 TableBlockItem「新增 Kanban 檢視」使用）
 */
export function createKanbanFromTable(
  headers: string[],
  rows: string[][],
  boardTitle = '表格看板檢視'
): Block {
  const cleanHeaders = (headers || []).map((h, i) => String(h || '').trim() || `欄 ${i + 1}`);
  const validRows = (rows || []).filter((r) =>
    Array.isArray(r) && r.some((cell) => String(cell || '').trim() !== '')
  );

  if (cleanHeaders.length === 0 || validRows.length === 0) {
    return createKanbanBlock({ title: boardTitle });
  }

  // 1. 偵測最適合作為分組依據的狀態欄
  let statusColIdx = cleanHeaders.findIndex((h) => STATUS_HEADER_RE.test(h));
  if (statusColIdx === -1 && cleanHeaders.length >= 2) {
    for (let c = cleanHeaders.length - 1; c >= 1; c--) {
      const hasStatusHint = validRows.some((r) => {
        const val = String(r[c] || '').trim();
        return DONE_LABEL_RE.test(val) || PROGRESS_LABEL_RE.test(val) || /待辦|todo|backlog|pending/i.test(val);
      });
      if (hasStatusHint) {
        statusColIdx = c;
        break;
      }
    }
  }

  const titleColIdx = statusColIdx === 0 && cleanHeaders.length > 1 ? 1 : 0;

  // 2. 若找到狀態欄，依狀態值分組建欄（補齊常見三欄或依實際狀態序）
  if (statusColIdx !== -1) {
    const colOrder: string[] = [];
    const colMap = new Map<string, KanbanCard[]>();

    const ensureCol = (name: string) => {
      if (!colMap.has(name)) {
        colOrder.push(name);
        colMap.set(name, []);
      }
    };

    validRows.forEach((row) => {
      const rawStatus = String(row[statusColIdx] || '').trim();
      const colName = !rawStatus || rawStatus === '--' || rawStatus === '-' ? '待辦' : rawStatus;
      ensureCol(colName);

      const cardTitle = String(row[titleColIdx] || '').trim() || '未命名項目';
      const extraDetails: string[] = [];
      cleanHeaders.forEach((hName, cIdx) => {
        if (cIdx === titleColIdx || cIdx === statusColIdx) return;
        const val = String(row[cIdx] || '').trim();
        if (val && val !== '--') {
          extraDetails.push(`${hName}：${val}`);
        }
      });

      colMap.get(colName)!.push({
        id: generateKanbanId('card'),
        title: cardTitle,
        description: extraDetails.length > 0 ? extraDetails.join('\n') : undefined,
        done: DONE_LABEL_RE.test(colName),
      });
    });

    const columns: KanbanColumn[] = colOrder.map((name, idx) => {
      let color: KanbanColumnColor = KANBAN_COLOR_OPTIONS[idx % KANBAN_COLOR_OPTIONS.length].id;
      if (DONE_LABEL_RE.test(name)) color = 'emerald';
      else if (PROGRESS_LABEL_RE.test(name)) color = 'blue';
      else if (/待辦|todo|backlog/i.test(name)) color = 'slate';
      return {
        id: generateKanbanId('col'),
        title: name,
        color,
        cards: colMap.get(name) || [],
      };
    });

    return createKanbanBlock({ title: boardTitle, columns });
  }

  // 3. 找不到狀態欄：使用標準三欄，把每一列放入「待辦」
  const todoCards: KanbanCard[] = validRows.map((row) => {
    const cardTitle = String(row[0] || '').trim() || '未命名項目';
    const extraDetails: string[] = [];
    for (let c = 1; c < cleanHeaders.length; c++) {
      const val = String(row[c] || '').trim();
      if (val && val !== '--') {
        extraDetails.push(`${cleanHeaders[c]}：${val}`);
      }
    }
    return {
      id: generateKanbanId('card'),
      title: cardTitle,
      description: extraDetails.length > 0 ? extraDetails.join('\n') : undefined,
      done: false,
    };
  });

  const columns: KanbanColumn[] = [
    { id: generateKanbanId('col'), title: '待辦', color: 'slate', cards: todoCards },
    { id: generateKanbanId('col'), title: '進行中', color: 'blue', cards: [] },
    { id: generateKanbanId('col'), title: '已完成', color: 'emerald', cards: [] },
  ];

  return createKanbanBlock({ title: boardTitle, columns });
}

/**
 * 序列化 Kanban 區塊為結構化 Markdown（供剪貼簿複製、Markdown 匯出、TextBundle 匯出共用）
 */
export function formatKanbanBlockToMarkdown(block: Block): string {
  const { title, columns } = resolveKanbanData(block);
  const parts: string[] = [];
  if (title.trim()) {
    parts.push(`### ${title.trim()}`);
  }
  columns.forEach((col, colIdx) => {
    const colTitle = col.title.trim() || `欄位 ${colIdx + 1}`;
    const lines: string[] = [`#### ${colTitle}`];
    if (!col.cards || col.cards.length === 0) {
      lines.push('- （空）');
    } else {
      for (const card of col.cards) {
        const cardTitle = (card.title || '').trim() || '未命名卡片';
        const box = card.done ? '[x]' : '[ ]';
        let item = `- ${box} ${cardTitle}`;
        if (card.tag && card.tag.trim()) {
          item += ` (\`${card.tag.trim()}\`)`;
        }
        if (card.description && card.description.trim()) {
          const desc = card.description.replace(/\r\n|\r|\n/g, ' ').trim();
          item += ` — ${desc}`;
        }
        lines.push(item);
      }
    }
    parts.push(lines.join('\n'));
  });
  return parts.join('\n\n').trim();
}

/**
 * 萃取 Kanban 區塊完整純文字供 AI 助理閱讀上下文
 */
export function extractKanbanTextForAI(block: Block): string {
  const { title, columns } = resolveKanbanData(block);
  const lines: string[] = [];
  if (title.trim()) {
    lines.push(`[看板] ${title.trim()}`);
  }
  columns.forEach((col, colIdx) => {
    const colTitle = col.title.trim() || `欄位 ${colIdx + 1}`;
    if (!col.cards || col.cards.length === 0) {
      lines.push(`- ${colTitle}: （無卡片）`);
      return;
    }
    for (const card of col.cards) {
      const cardTitle = (card.title || '').trim() || '未命名卡片';
      const status = card.done ? '[x]' : '[ ]';
      let line = `- [${colTitle}] ${status} ${cardTitle}`;
      if (card.tag && card.tag.trim()) {
        line += ` #${card.tag.trim().replace(/^#/, '')}`;
      }
      if (card.description && card.description.trim()) {
        line += ` — ${card.description.replace(/\r\n|\r|\n/g, ' ').trim()}`;
      }
      lines.push(line);
    }
  });
  return lines.join('\n');
}

/**
 * 產生精簡單行摘要（供卡片摘錄與總管列表預覽使用）
 */
export function summarizeKanbanBlock(block: Block): string {
  const { title, columns } = resolveKanbanData(block);
  const totalCards = columns.reduce((sum, col) => sum + col.cards.length, 0);
  const colNames = columns.map((c) => c.title).filter(Boolean).slice(0, 3).join(' · ');
  if (title) {
    return `看板: ${title} (${totalCards} 張卡片)`;
  }
  return colNames ? `看板: ${colNames} (${totalCards} 張卡片)` : `看板 (${totalCards} 張卡片)`;
}
