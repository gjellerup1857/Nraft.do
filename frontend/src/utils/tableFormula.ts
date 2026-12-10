/**
 * Nraft.do 表格 Excel 公式計算引擎與資料處理模組
 * 支援以 '=' 開頭之公式、四則運算、SUM/AVERAGE/COUNT/MIN/MAX、單元格引用與範圍計算
 */

export interface CellCoord {
  row: number; // 0-indexed
  col: number; // 0-indexed
}

export const MAX_COL_LETTER_LENGTH = 3;
export const MAX_EXPANDED_RANGE_CELLS = 10_000;
export const DEFAULT_MAX_RANGE_ROWS = 10_000;
export const DEFAULT_MAX_RANGE_COLS = 1_000;
export const DEFAULT_MAX_EVAL_STEPS = 5_000;
export const MAX_ARITHMETIC_DEPTH = 64;

export interface FormulaEvalBudget {
  steps: number;
  maxSteps: number;
}

/** 將欄位字母轉為 0-indexed 索引，例如 "A" -> 0, "B" -> 1, "Z" -> 25, "AA" -> 26（拒絕長度 > 3 防溢位與 DoS） */
export function colLetterToIndex(colStr: string): number {
  if (!colStr || colStr.length > MAX_COL_LETTER_LENGTH) return -1;
  let index = 0;
  const upper = colStr.toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    const code = upper.charCodeAt(i);
    if (code < 65 || code > 90) return -1;
    index = index * 26 + (code - 64);
  }
  return index - 1;
}

/** 將 0-indexed 索引轉為欄位字母，例如 0 -> "A", 1 -> "B", 25 -> "Z", 26 -> "AA" */
export function indexToColLetter(index: number): string {
  let letter = '';
  let temp = index + 1;
  while (temp > 0) {
    const mod = (temp - 1) % 26;
    letter = String.fromCharCode(65 + mod) + letter;
    temp = Math.floor((temp - mod) / 26);
  }
  return letter;
}

/** 解析單一儲存格字串，例如 "A1" -> { row: 0, col: 0 } */
export function parseCellRef(refStr: string): CellCoord | null {
  const match = refStr.trim().match(/^([A-Za-z]+)(\d+)$/);
  if (!match) return null;
  if (match[1].length > MAX_COL_LETTER_LENGTH || match[2].length > 7) return null;
  const col = colLetterToIndex(match[1]);
  const row = parseInt(match[2], 10) - 1;
  if (col < 0 || row < 0 || !Number.isSafeInteger(row)) return null;
  return { row, col };
}

function expandRangeInternal(
  rangeStr: string,
  maxRows?: number,
  maxCols?: number
): { coords: CellCoord[]; error?: '#REF!' | '#ERR' } {
  const parts = rangeStr.split(':');
  if (parts.length !== 2) return { coords: [], error: '#ERR' };
  const start = parseCellRef(parts[0]);
  const end = parseCellRef(parts[1]);
  if (!start || !end) return { coords: [], error: '#REF!' };

  const rawMinRow = Math.min(start.row, end.row);
  const rawMaxRow = Math.max(start.row, end.row);
  const rawMinCol = Math.min(start.col, end.col);
  const rawMaxCol = Math.max(start.col, end.col);

  const hasRowBound = typeof maxRows === 'number' && Number.isFinite(maxRows) && maxRows >= 0;
  const hasColBound = typeof maxCols === 'number' && Number.isFinite(maxCols) && maxCols >= 0;

  if (!hasRowBound && rawMaxRow >= DEFAULT_MAX_RANGE_ROWS) {
    return { coords: [], error: '#REF!' };
  }
  if (!hasColBound && rawMaxCol >= DEFAULT_MAX_RANGE_COLS) {
    return { coords: [], error: '#REF!' };
  }

  const rowLimit = hasRowBound ? Math.floor(maxRows!) : DEFAULT_MAX_RANGE_ROWS;
  const colLimit = hasColBound ? Math.floor(maxCols!) : DEFAULT_MAX_RANGE_COLS;
  if (rowLimit === 0 || colLimit === 0) {
    return { coords: [] };
  }

  const minRow = rawMinRow;
  const maxRow = Math.min(rawMaxRow, rowLimit - 1);
  const minCol = rawMinCol;
  const maxCol = Math.min(rawMaxCol, colLimit - 1);

  if (minRow > maxRow || minCol > maxCol) {
    return { coords: [] };
  }

  const totalCells = (maxRow - minRow + 1) * (maxCol - minCol + 1);
  if (totalCells > MAX_EXPANDED_RANGE_CELLS) {
    return { coords: [], error: '#REF!' };
  }

  const coords: CellCoord[] = [];
  for (let r = minRow; r <= maxRow; r++) {
    for (let c = minCol; c <= maxCol; c++) {
      coords.push({ row: r, col: c });
    }
  }
  return { coords };
}

/** 展開範圍字串，例如 "A1:B2" -> 所有涵蓋的單元格座標陣列（支援表尺寸夾制與 10,000 格上限防 DoS） */
export function expandRange(
  rangeStr: string,
  maxRows?: number,
  maxCols?: number
): CellCoord[] {
  return expandRangeInternal(rangeStr, maxRows, maxCols).coords;
}

/**
 * 安全的基礎四則運算表達式求值器 (遞迴下降法，不使用 eval / Function 確保最高安全標準)
 * 支援 +, -, *, /, 小數, 負數, 括號 ()，並限制括號遞迴最大深度防堆疊溢位
 */
export function evaluateArithmetic(expr: string, maxDepth = MAX_ARITHMETIC_DEPTH): number {
  let pos = 0;
  let depth = 0;
  const str = expr.replace(/\s+/g, '');

  function peek(): string {
    return str[pos] || '';
  }

  function get(): string {
    return str[pos++] || '';
  }

  function parseNumber(): number {
    const start = pos;
    if (peek() === '+' || peek() === '-') {
      get();
    }
    let hasDot = false;
    while (pos < str.length) {
      const c = peek();
      if (c >= '0' && c <= '9') {
        get();
      } else if (c === '.' && !hasDot) {
        hasDot = true;
        get();
      } else {
        break;
      }
    }
    const token = str.slice(start, pos);
    const n = parseFloat(token);
    return isNaN(n) ? 0 : n;
  }

  function parseFactor(): number {
    if (peek() === '(') {
      depth += 1;
      if (depth > maxDepth) {
        throw new Error('MAX_ARITHMETIC_DEPTH_EXCEEDED');
      }
      get(); // skip '('
      const val = parseExpression();
      if (peek() === ')') get(); // skip ')'
      depth -= 1;
      return val;
    }
    if (peek() === '+' || peek() === '-' || (peek() >= '0' && peek() <= '9')) {
      return parseNumber();
    }
    return 0;
  }

  function parseTerm(): number {
    let result = parseFactor();
    while (pos < str.length) {
      const op = peek();
      if (op === '*' || op === '/') {
        get();
        const next = parseFactor();
        if (op === '*') {
          result *= next;
        } else {
          result = next === 0 ? 0 : result / next;
        }
      } else {
        break;
      }
    }
    return result;
  }

  function parseExpression(): number {
    let result = parseTerm();
    while (pos < str.length) {
      const op = peek();
      if (op === '+' || op === '-') {
        get();
        const next = parseTerm();
        if (op === '+') {
          result += next;
        } else {
          result -= next;
        }
      } else {
        break;
      }
    }
    return result;
  }

  try {
    return parseExpression();
  } catch {
    return NaN;
  }
}

function isFormulaError(val: string): boolean {
  return val === '#CYCLE!' || val === '#ERR' || val === '#ERR!' || val === '#REF!';
}

function consumeEvalStep(budget: FormulaEvalBudget): boolean {
  budget.steps += 1;
  return budget.steps <= budget.maxSteps;
}

function resolveGridCellValue(
  coord: CellCoord,
  grid: string[][],
  visitedSet: Set<string>,
  memo: Map<string, string>,
  budget: FormulaEvalBudget
): string {
  const key = `${coord.row},${coord.col}`;
  if (visitedSet.has(key)) return '#CYCLE!';
  if (memo.has(key)) {
    if (!consumeEvalStep(budget)) return '#ERR!';
    return memo.get(key)!;
  }
  if (!consumeEvalStep(budget)) return '#ERR!';

  const raw = grid[coord.row]?.[coord.col] ?? '';
  if (!raw.startsWith('=')) {
    memo.set(key, raw);
    return raw;
  }

  const nextVisited = new Set(visitedSet);
  nextVisited.add(key);
  const resolved = evaluateCell(raw, grid, nextVisited, memo, budget);
  if (resolved !== '#CYCLE!' && budget.steps <= budget.maxSteps) {
    memo.set(key, resolved);
  }
  return resolved;
}

function evaluateAggregateFunction(
  fnName: string,
  argsStr: string,
  grid: string[][],
  visitedSet: Set<string>,
  memo: Map<string, string>,
  budget: FormulaEvalBudget
): string {
  const argParts = argsStr
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const numbers: number[] = [];
  const gridMaxRows = grid.length;
  const gridMaxCols = grid.reduce(
    (max, row) => Math.max(max, Array.isArray(row) ? row.length : 0),
    0
  );

  for (const part of argParts) {
    if (!consumeEvalStep(budget)) return '#ERR!';
    if (isFormulaError(part)) {
      return part;
    }

    if (part.includes(':')) {
      const expanded = expandRangeInternal(part, gridMaxRows, gridMaxCols);
      if (expanded.error) {
        return expanded.error;
      }
      for (const coord of expanded.coords) {
        const resolved = resolveGridCellValue(coord, grid, visitedSet, memo, budget);
        if (isFormulaError(resolved)) {
          return resolved;
        }
        const num = parseFloat(resolved);
        if (!isNaN(num)) numbers.push(num);
      }
    } else {
      const coord = parseCellRef(part);
      if (coord) {
        const resolved = resolveGridCellValue(coord, grid, visitedSet, memo, budget);
        if (isFormulaError(resolved)) {
          return resolved;
        }
        const num = parseFloat(resolved);
        if (!isNaN(num)) numbers.push(num);
      } else if (/^[+-]?\d+(?:\.\d+)?$/.test(part)) {
        const num = parseFloat(part);
        if (!isNaN(num)) numbers.push(num);
      } else {
        // 支援聚合函數內嵌算式參數（如 SUM(A1*2, B1+1)）
        const subResult = evaluateCell(`=${part}`, grid, visitedSet, memo, budget);
        if (isFormulaError(subResult)) {
          return subResult;
        }
        const num = parseFloat(subResult);
        if (!isNaN(num)) numbers.push(num);
      }
    }
  }

  if (numbers.length === 0) {
    return '0';
  }

  switch (fnName) {
    case 'SUM':
      return String(numbers.reduce((acc, n) => acc + n, 0));
    case 'AVERAGE': {
      const sum = numbers.reduce((acc, n) => acc + n, 0);
      const avg = sum / numbers.length;
      return String(Number.isInteger(avg) ? avg : Math.round(avg * 100) / 100);
    }
    case 'COUNT':
      return String(numbers.length);
    case 'MIN':
      return String(Math.min(...numbers));
    case 'MAX':
      return String(Math.max(...numbers));
    default:
      return '#ERR';
  }
}

/**
 * 評估儲存格公式或文字
 * @param cellValue 原始字串，例如 "=SUM(A1:A3)" 或 "=SUM(A1:A2)+SUM(B1:B2)" 或 "=A1+B2*3"
 * @param grid 二維資料陣列
 * @param visitedSet 用於防範循環引用的集合（建議呼叫端傳入當前儲存格座標 `${row},${col}`）
 * @param memo 表級求值快取，防止鑽石相依引發指數型 DoS
 * @param budget 求值步數預算，超預算回傳 `#ERR!`
 */
export function evaluateCell(
  cellValue: string,
  grid: string[][],
  visitedSet: Set<string> = new Set(),
  memo: Map<string, string> = new Map(),
  budget: FormulaEvalBudget = { steps: 0, maxSteps: DEFAULT_MAX_EVAL_STEPS }
): string {
  if (!cellValue || !cellValue.startsWith('=')) {
    return cellValue ?? '';
  }

  if (!consumeEvalStep(budget)) {
    return '#ERR!';
  }

  let expr = cellValue.slice(1).trim();
  if (!expr) return '';

  // 1. 非貪婪由內而外迭代展開所有聚合函數（支援複合算式如 =SUM(A1:A2)+SUM(B1:B2)、=SUM(A1:A2)*2 與巢狀函數）
  const fnCallRegex = /\b(SUM|AVERAGE|COUNT|MIN|MAX)\(([^()]*)\)/gi;
  let maxDepth = 32;
  let fnError: string | null = null;

  while (maxDepth-- > 0 && fnCallRegex.test(expr)) {
    if (!consumeEvalStep(budget)) return '#ERR!';
    fnCallRegex.lastIndex = 0;
    let replacedAny = false;
    const nextExpr = expr.replace(fnCallRegex, (_, rawFnName: string, rawArgs: string) => {
      if (fnError) return '0';
      replacedAny = true;
      const res = evaluateAggregateFunction(
        rawFnName.toUpperCase(),
        rawArgs.trim(),
        grid,
        visitedSet,
        memo,
        budget
      );
      if (isFormulaError(res)) {
        fnError = res;
        return '0';
      }
      const num = parseFloat(res);
      if (!isNaN(num) && num < 0) {
        return `(${res})`;
      }
      return res;
    });
    if (fnError) return fnError;
    if (!replacedAny) break;
    expr = nextExpr;
  }

  // 若展開後已經是單純的數值結果，直接回傳保留聚合函數精確度（如 AVERAGE 兩位小數）
  if (/^[+-]?\d+(?:\.\d+)?$/.test(expr.trim())) {
    return expr.trim();
  }

  // 2. 算術運算式：解析單元格引用並進行安全計算（遇 #CYCLE! / #ERR / #ERR! / #REF! 立即向上傳遞）
  try {
    let refError: string | null = null;
    const resolvedExpr = expr.replace(/([A-Za-z]+\d+)/g, (_, ref) => {
      if (refError) return '0';
      const coord = parseCellRef(ref);
      if (!coord) return ref;
      const cellResult = resolveGridCellValue(coord, grid, visitedSet, memo, budget);
      if (isFormulaError(cellResult)) {
        refError = cellResult;
        return '0';
      }
      const num = parseFloat(cellResult);
      if (isNaN(num)) return '0';
      return num < 0 ? `(${num})` : String(num);
    });

    if (refError) return refError;

    // 檢查是否只包含合法運算符與數字
    if (!/^[\d\s+\-*/.()]+$/.test(resolvedExpr)) {
      return '#ERR';
    }

    const calcResult = evaluateArithmetic(resolvedExpr);
    return isNaN(calcResult)
      ? '#ERR'
      : String(Number.isInteger(calcResult) ? calcResult : Math.round(calcResult * 1000) / 1000);
  } catch {
    return '#ERR';
  }
}

const CSV_FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/;
const CSV_PURE_NUMBER_RE = /^-?\d+(?:\.\d+)?$/;

/** 將二維陣列匯出為標準 CSV 格式（支援 UTF-8 BOM、字串轉義與 Excel/CSV 公式注入中和） */
export function exportToCSV(headers: string[], rows: string[][]): string {
  const escapeField = (val: string): string => {
    const str = val == null ? '' : String(val);
    if (CSV_FORMULA_TRIGGER_RE.test(str) && !CSV_PURE_NUMBER_RE.test(str)) {
      return `"'${str.replace(/"/g, '""')}"`;
    }
    if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines: string[] = [];
  lines.push(headers.map(escapeField).join(','));

  const tableMemo = new Map<string, string>();
  for (let rowIdx = 0; rowIdx < rows.length; rowIdx++) {
    const row = rows[rowIdx];
    const evaluatedRow = headers.map((_, colIdx) => {
      const raw = row[colIdx] ?? '';
      return evaluateCell(
        raw,
        rows,
        new Set([`${rowIdx},${colIdx}`]),
        tableMemo,
        { steps: 0, maxSteps: DEFAULT_MAX_EVAL_STEPS }
      );
    });
    lines.push(evaluatedRow.map(escapeField).join(','));
  }

  // 加上 UTF-8 BOM 防止 Excel 開啟中文時亂碼
  return '\uFEFF' + lines.join('\r\n');
}

/**
 * 智慧位移公式中的儲存格相對引用 (Excel Smart Auto-Fill Formula Shifter)
 * @param formula 原公式字串，例如 "=A1+B1" 或 "=SUM(A1:B2)*2"
 * @param deltaRow 列位移量（向下為正，向上為負）
 * @param deltaCol 欄位移量（向右為正，向左為負）
 * @returns 位移後的新公式字串，越界則標記為 #REF!
 */
export function shiftFormula(formula: string, deltaRow: number, deltaCol: number): string {
  if (!formula || !formula.startsWith('=')) {
    return formula;
  }
  if (deltaRow === 0 && deltaCol === 0) {
    return formula;
  }

  // 匹配單元格引用，例如 A1, B2, AA10 等
  return formula.replace(/\b([A-Za-z]+)(\d+)\b/g, (match, colLetters, rowNumStr) => {
    const origColIdx = colLetterToIndex(colLetters);
    const origRowIdx = parseInt(rowNumStr, 10) - 1;

    if (origColIdx < 0 || origRowIdx < 0) {
      return match;
    }

    const newColIdx = origColIdx + deltaCol;
    const newRowIdx = origRowIdx + deltaRow;

    if (newColIdx < 0 || newRowIdx < 0) {
      return '#REF!';
    }

    const newColLetters = indexToColLetter(newColIdx);
    const newRowNumStr = String(newRowIdx + 1);

    return `${newColLetters}${newRowNumStr}`;
  });
}

/** 觸發瀏覽器下載檔案 */
export function downloadFile(content: string, fileName: string, mimeType = 'text/csv;charset=utf-8;'): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 100);
}
