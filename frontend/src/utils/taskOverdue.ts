import { DocSummary, UnifiedTaskStatus } from '../types';

export const WEEKDAY_ZH = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
export const WEEKDAY_FULL_ZH = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

const ISO_DATE_EXACT_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function toDayStart(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/**
 * 將本地 Date 格式化為標準 ISO 日期字串（YYYY-MM-DD），避免 UTC 偏移導致日期錯位。
 */
export function toLocalIsoDate(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * 嚴格解析 YYYY-MM-DD 為本地當日 00:00:00 Date；拒絕無效日期（例如 2026-02-31）。
 */
export function parseIsoDate(iso?: string): Date | null {
  if (!iso || typeof iso !== 'string') return null;
  const trimmed = iso.trim();
  const match = trimmed.match(ISO_DATE_EXACT_RE);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const parsed = new Date(y, m - 1, d);
  if (
    parsed.getFullYear() !== y ||
    parsed.getMonth() !== m - 1 ||
    parsed.getDate() !== d
  ) {
    return null;
  }
  return parsed;
}

export function isValidIsoDate(iso?: string): iso is string {
  return parseIsoDate(iso) !== null;
}

function addDays(base: Date, days: number): Date {
  const d = toDayStart(base);
  d.setDate(d.getDate() + days);
  return d;
}

/**
 * 依據當前年份推斷僅含「M月D日」字串所屬年份（支援前後半年合理跨年推算）。
 */
function resolveNearestYear(month1Based: number, day: number, now: Date): Date {
  const nowYear = now.getFullYear();
  const monthDiff = month1Based - 1 - now.getMonth();
  let targetYear = nowYear;
  if (monthDiff > 6) {
    targetYear = nowYear - 1;
  } else if (monthDiff < -6) {
    targetYear = nowYear + 1;
  }
  return new Date(targetYear, month1Based - 1, day);
}

/**
 * 解析任務排程或截止日期字串為「當日 00:00:00」Date；若為純星期名稱等無具體日期基準則回傳 null。
 */
export function parseTaskDateForOverdue(raw?: string, now: Date = new Date()): Date | null {
  if (!raw || typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text) return null;

  const today = toDayStart(now);

  // 1. 明確帶年份之格式：YYYY-MM-DD / YYYY/MM/DD / YYYY年M月D日
  const fullIsoMatch = text.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (fullIsoMatch) {
    const y = Number(fullIsoMatch[1]);
    const m = Number(fullIsoMatch[2]);
    const d = Number(fullIsoMatch[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      const candidate = new Date(y, m - 1, d);
      if (candidate.getFullYear() === y && candidate.getMonth() === m - 1 && candidate.getDate() === d) {
        return candidate;
      }
    }
  }

  const fullZhMatch = text.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (fullZhMatch) {
    const y = Number(fullZhMatch[1]);
    const m = Number(fullZhMatch[2]);
    const d = Number(fullZhMatch[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return new Date(y, m - 1, d);
    }
  }

  // 2. 日曆產生格式或中文月日格式：「11月23日 星期一」、「11月5日」
  const monthDayMatch = text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (monthDayMatch) {
    const m = Number(monthDayMatch[1]);
    const d = Number(monthDayMatch[2]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return resolveNearestYear(m, d, today);
    }
  }

  // 3. 相對語意詞彙
  if (text.includes('前天')) {
    return addDays(today, -2);
  }
  if (text.includes('昨天') || text.includes('已逾期') || text.includes('逾期')) {
    return addDays(today, -1);
  }
  if (text.includes('今天')) {
    return today;
  }
  if (text.includes('明天')) {
    return addDays(today, 1);
  }
  if (text.includes('後天')) {
    return addDays(today, 2);
  }
  if (text.includes('本週末') || text.includes('下週')) {
    return addDays(today, 7);
  }
  if (text === '本週五') {
    const dayOfWeek = today.getDay(); // 0=日 .. 5=五 .. 6=六
    const deltaToFriday = 5 - dayOfWeek;
    return addDays(today, deltaToFriday);
  }

  return null;
}

/**
 * 將使用者選取的快捷排程詞彙或日期字串固化為標準 ISO（YYYY-MM-DD），用於雙寫落地避免跨週飄移。
 */
export function resolveSchedulePresetToIso(raw?: string, now: Date = new Date()): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const text = raw.trim();
  if (!text) return undefined;

  const exact = parseIsoDate(text);
  if (exact) return toLocalIsoDate(exact);

  const today = toDayStart(now);
  const dow = today.getDay(); // 0=日..6=六

  if (text === '今天' || text === '今天結束前') return toLocalIsoDate(today);
  if (text === '明天') return toLocalIsoDate(addDays(today, 1));
  if (text === '後天') return toLocalIsoDate(addDays(today, 2));
  if (text === '昨天') return toLocalIsoDate(addDays(today, -1));
  if (text === '本週末') {
    const delta = dow === 6 ? 0 : dow === 0 ? 6 : 6 - dow;
    return toLocalIsoDate(addDays(today, delta));
  }
  if (text === '下週一') {
    const delta = ((8 - dow) % 7) || 7;
    return toLocalIsoDate(addDays(today, delta));
  }
  if (text === '本週五') {
    const delta = 5 - dow;
    return toLocalIsoDate(addDays(today, delta));
  }
  if (text === '下週五') {
    const delta = (5 - dow) + 7;
    return toLocalIsoDate(addDays(today, delta));
  }

  // 純星期名稱（如「星期四」）固化為下一個（含當日）對應日曆日，避免永久漂移
  const weekdayIdx = WEEKDAY_FULL_ZH.indexOf(text);
  if (weekdayIdx >= 0) {
    const delta = (weekdayIdx - dow + 7) % 7;
    return toLocalIsoDate(addDays(today, delta));
  }
  const shortWeekdayIdx = WEEKDAY_ZH.indexOf(text);
  if (shortWeekdayIdx >= 0) {
    const delta = (shortWeekdayIdx - dow + 7) % 7;
    return toLocalIsoDate(addDays(today, delta));
  }

  const parsed = parseTaskDateForOverdue(text, today);
  return parsed ? toLocalIsoDate(parsed) : undefined;
}

/**
 * 依據標準 ISO 日期字串產出友善中文排程顯示標籤（含相容 fallback）。
 */
export function buildScheduleLabelFromIso(iso?: string): string {
  const parsed = parseIsoDate(iso);
  if (!parsed) return '';
  return `${parsed.getMonth() + 1}月${parsed.getDate()}日 ${WEEKDAY_FULL_ZH[parsed.getDay()]}`;
}

export function formatTaskScheduleLabel(
  iso?: string,
  fallbackLegacy?: string,
  now: Date = new Date()
): string {
  const parsed = parseIsoDate(iso);
  if (parsed) {
    const isoNorm = toLocalIsoDate(parsed);
    const todayIso = toLocalIsoDate(now);
    if (isoNorm === todayIso) return '今天';
    if (isoNorm === toLocalIsoDate(addDays(now, 1))) return '明天';
    if (isoNorm === toLocalIsoDate(addDays(now, -1))) return '昨天';
    return `${parsed.getMonth() + 1}月${parsed.getDate()}日 ${WEEKDAY_ZH[parsed.getDay()]}`;
  }
  return (fallbackLegacy || '').trim();
}

/**
 * 統一解析任務的標準 ISO 排程日與截止日：永遠以明確 ISO 欄位優先，無 ISO 時才降級解析舊中文欄位。
 */
export function resolveTaskIsoDates(
  input: {
    scheduledIso?: string;
    dueIso?: string;
    taskScheduledIso?: string;
    taskDueIso?: string;
    schedule?: string;
    dueDate?: string;
    taskSchedule?: string;
    taskDueDate?: string;
  },
  now: Date = new Date()
): { scheduledIso?: string; dueIso?: string } {
  const explicitScheduled = input.taskScheduledIso ?? input.scheduledIso;
  const explicitDue = input.taskDueIso ?? input.dueIso;

  let scheduledIso: string | undefined;
  if (isValidIsoDate(explicitScheduled)) {
    scheduledIso = explicitScheduled.trim();
  } else {
    const parsed = parseTaskDateForOverdue(input.taskSchedule ?? input.schedule, now);
    if (parsed) scheduledIso = toLocalIsoDate(parsed);
  }

  let dueIso: string | undefined;
  if (isValidIsoDate(explicitDue)) {
    dueIso = explicitDue.trim();
  } else {
    const parsed = parseTaskDateForOverdue(input.taskDueDate ?? input.dueDate, now);
    if (parsed) dueIso = toLocalIsoDate(parsed);
  }

  return { scheduledIso, dueIso };
}

/**
 * 判斷單一任務（獨立任務文件或統一任務）是否已逾期。
 * 優先讀取標準 ISO 欄位（taskDueIso / taskScheduledIso），其次向後相容舊欄位（taskDueDate / taskSchedule）。
 */
export function isTaskOverdue(
  doc: Pick<
    DocSummary,
    | 'isTask'
    | 'deletedAt'
    | 'taskChecked'
    | 'taskCanceled'
    | 'taskSchedule'
    | 'taskDueDate'
    | 'taskStatus'
    | 'taskScheduledIso'
    | 'taskDueIso'
  >,
  now: Date = new Date()
): boolean {
  if (!doc.isTask) return false;
  if (doc.deletedAt && doc.deletedAt > 0) return false;
  if (doc.taskChecked || doc.taskCanceled) return false;
  if (doc.taskStatus === 'done' || doc.taskStatus === 'canceled') return false;

  const todayIso = toLocalIsoDate(now);

  // 1. 截止日期優先（ISO 優先於 legacy 字串）
  if (isValidIsoDate(doc.taskDueIso)) {
    return doc.taskDueIso.trim() < todayIso;
  }
  if (doc.taskDueDate && doc.taskDueDate.trim()) {
    const dueParsed = parseTaskDateForOverdue(doc.taskDueDate, now);
    if (dueParsed) {
      return toLocalIsoDate(dueParsed) < todayIso;
    }
  }

  // 2. 排程日期（ISO 優先於 legacy 字串）
  if (isValidIsoDate(doc.taskScheduledIso)) {
    return doc.taskScheduledIso.trim() < todayIso;
  }
  if (doc.taskSchedule && doc.taskSchedule.trim()) {
    const schedParsed = parseTaskDateForOverdue(doc.taskSchedule, now);
    if (schedParsed) {
      return toLocalIsoDate(schedParsed) < todayIso;
    }
  }

  return false;
}

/**
 * 針對統一任務項目（獨立任務或筆記內嵌 todo）判定是否逾期。
 */
export function isUnifiedTaskOverdue(
  task: {
    status?: UnifiedTaskStatus;
    checked?: boolean;
    canceled?: boolean;
    scheduledIso?: string;
    dueIso?: string;
    schedule?: string;
    dueDate?: string;
  },
  now: Date = new Date()
): boolean {
  return isTaskOverdue(
    {
      isTask: true,
      taskStatus: task.status,
      taskChecked: task.checked || task.status === 'done',
      taskCanceled: task.canceled || task.status === 'canceled',
      taskScheduledIso: task.scheduledIso,
      taskDueIso: task.dueIso,
      taskSchedule: task.schedule,
      taskDueDate: task.dueDate,
    },
    now
  );
}

export function getOverdueSourceLabel(
  doc: Pick<DocSummary, 'taskDueDate' | 'taskSchedule' | 'taskDueIso' | 'taskScheduledIso'>
): string {
  if (isValidIsoDate(doc.taskDueIso)) {
    return `截止：${doc.taskDueIso.trim()}`;
  }
  if (doc.taskDueDate && doc.taskDueDate.trim()) {
    return `截止：${doc.taskDueDate.trim()}`;
  }
  if (isValidIsoDate(doc.taskScheduledIso)) {
    return `原定：${doc.taskScheduledIso.trim()}`;
  }
  if (doc.taskSchedule && doc.taskSchedule.trim()) {
    return `原定：${doc.taskSchedule.trim()}`;
  }
  return '已逾期';
}

export function buildTodayScheduleString(now: Date = new Date()): string {
  return `${now.getMonth() + 1}月${now.getDate()}日 ${WEEKDAY_FULL_ZH[now.getDay()]}`;
}

/**
 * 判斷任務排程或截止日期是否指向「今天」。
 * 若提供合法 ISO（explicitIso），嚴格以 ISO 比對，不受舊中文字串飄移影響。
 */
export function isTaskScheduledForToday(
  raw?: string,
  now: Date = new Date(),
  explicitIso?: string
): boolean {
  if (isValidIsoDate(explicitIso)) {
    return explicitIso.trim() === toLocalIsoDate(now);
  }
  if (!raw || typeof raw !== 'string') return false;
  const text = raw.trim();
  if (!text) return false;
  if (text === '今天' || text.startsWith('今天')) return true;
  const parsed = parseTaskDateForOverdue(text, now);
  if (!parsed) return false;
  return (
    parsed.getFullYear() === now.getFullYear() &&
    parsed.getMonth() === now.getMonth() &&
    parsed.getDate() === now.getDate()
  );
}

/**
 * 判斷任務是否屬於「即將到來」（未來日期，排除今天與逾期）。
 */
export function isTaskUpcoming(
  input: {
    scheduledIso?: string;
    dueIso?: string;
    schedule?: string;
    dueDate?: string;
  },
  now: Date = new Date()
): boolean {
  const todayIso = toLocalIsoDate(now);
  const { scheduledIso, dueIso } = resolveTaskIsoDates(input, now);
  const effectiveIso = scheduledIso || dueIso;
  if (effectiveIso) {
    return effectiveIso > todayIso;
  }
  // 向後相容純文字排程（如「星期四」）在舊資料裡歸入 upcoming
  if (input.schedule && input.schedule.trim()) {
    return !isTaskScheduledForToday(input.schedule, now);
  }
  return false;
}

/**
 * 判斷任務排程是否命中月曆指定日期格。
 * 若有標準 ISO（explicitIso），只精準匹配該日曆日，徹底消除純星期字串跨週飄移。
 */
export function doesTaskScheduleMatchCalendarDay(
  raw: string | undefined,
  cell: { year: number; month: number; day: number; dateStr: string },
  now: Date = new Date(),
  explicitIso?: string
): boolean {
  if (isValidIsoDate(explicitIso)) {
    return explicitIso.trim() === cell.dateStr;
  }
  if (!raw || typeof raw !== 'string') return false;
  const text = raw.trim();
  if (!text) return false;
  if (text.includes(cell.dateStr)) return true;

  const parsed = parseTaskDateForOverdue(text, now);
  if (parsed) {
    return (
      parsed.getFullYear() === cell.year &&
      parsed.getMonth() === cell.month &&
      parsed.getDate() === cell.day
    );
  }
  return false;
}

/**
 * 格式化提醒時間戳（毫秒）供 UI 顯示。
 */
export function formatReminderAt(reminderAt?: number): string {
  if (!reminderAt || !Number.isFinite(reminderAt) || reminderAt <= 0) return '';
  const d = new Date(reminderAt);
  if (Number.isNaN(d.getTime())) return '';
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${month}/${day} ${hh}:${mm}`;
}

/**
 * 轉換提醒時間戳（毫秒）為 <input type="datetime-local"> 所需的本地值（YYYY-MM-DDTHH:mm）。
 */
export function toDatetimeLocalValue(reminderAt?: number): string {
  if (!reminderAt || !Number.isFinite(reminderAt) || reminderAt <= 0) return '';
  const d = new Date(reminderAt);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${toLocalIsoDate(d)}T${hh}:${mm}`;
}

/**
 * 解析 <input type="datetime-local"> 值為毫秒時間戳；空值或非法值回傳 0（代表清除提醒）。
 */
export function fromDatetimeLocalValue(value?: string): number {
  if (!value || typeof value !== 'string' || !value.trim()) return 0;
  const parsed = new Date(value.trim());
  const ts = parsed.getTime();
  return Number.isFinite(ts) && ts > 0 ? ts : 0;
}

/**
 * 將快捷提醒選項（如「準時 (09:00)」、「前 1 小時」、「前一天 09:00」）轉為具體毫秒時間戳。
 */
export function resolveReminderPresetToTimestamp(
  preset?: string,
  baseIso?: string,
  now: Date = new Date()
): number {
  if (!preset || !preset.trim()) return 0;
  const baseDate = parseIsoDate(baseIso) || toDayStart(now);
  const text = preset.trim();
  if (text.includes('前一天')) {
    const prev = addDays(baseDate, -1);
    prev.setHours(9, 0, 0, 0);
    return prev.getTime();
  }
  if (text.includes('前 1 小時')) {
    const target = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), 8, 0, 0, 0);
    return target.getTime();
  }
  // 預設準時 09:00
  const target = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), 9, 0, 0, 0);
  return target.getTime();
}
