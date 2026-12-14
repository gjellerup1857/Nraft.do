import { h } from 'preact';
import { useState, useRef, useEffect, useCallback } from 'preact/hooks';
import { DocSummary, Document, UnifiedTaskItem, UnifiedTaskStatus } from '../../types';
import {
  activeView,
  activeTaskInboxDocId,
  requestJumpToBlock,
  tasksRefreshTrigger,
  sidebarCollapsed,
  toastMessage,
  calendarWeekStart,
} from '../../state/ui';
import { currentWorkspaceId, token } from '../../state/auth';
import { LocalDocStore } from '../../services/idb';
import { ApiService } from '../../services/api';
import {
  WEEKDAY_ZH,
  WEEKDAY_FULL_ZH,
  isTaskOverdue,
  isUnifiedTaskOverdue,
  isValidIsoDate,
  getOverdueSourceLabel,
  buildTodayScheduleString,
  doesTaskScheduleMatchCalendarDay,
  resolveTaskIsoDates,
  toLocalIsoDate,
} from '../../utils/taskOverdue';
import {
  NewTaskModal,
  TaskCategoryId,
  getTaskCategoryLabel,
  syncTaskDocMetadata,
} from '../Tasks/NewTaskModal';
import { CalendarIcon } from '../Common/LineIcons';

interface CalendarViewProps {
  docMeta: Record<string, DocSummary>;
  onSelectDoc: (id: string) => void;
  onNewDoc: (title?: string) => void;
  onSaveDoc?: (doc: Document) => Promise<void>;
  onQuickCreateDoc?: (
    title: string,
    folderId?: string,
    parentDocId?: string,
    isSubDoc?: boolean
  ) => Promise<Document>;
}

export interface DayGridItem {
  year: number;
  month: number; // 0-indexed
  day: number;
  dateStr: string; // YYYY-MM-DD
  isCurrentMonth: boolean;
  isToday: boolean;
  weekdayZh: string;
  weekdayFullZh: string;
}

export interface MonthData {
  year: number;
  month: number; // 0-indexed
  key: string; // "YYYY-MM"
  title: string;
  weeks: {
    weekNum: number;
    days: DayGridItem[];
  }[];
}

export interface CalendarTaskEntry {
  key: string;
  docId: string;
  blockId: string;
  isStandalone: boolean;
  docTitle: string;
  title: string;
  checked: boolean;
  canceled?: boolean;
  status?: UnifiedTaskStatus;
  scheduledIso?: string;
  dueIso?: string;
  schedule?: string;
  dueDate?: string;
  reminderAt?: number;
  category?: string;
  summary?: DocSummary;
}

export interface CalendarEventEntry {
  key: string;
  docId: string;
  blockId: string;
  isStandalone: boolean;
  title: string;
  timeLabel: string;
  dateStr: string;
  docTitle?: string;
}

// 根據年月計算該月的週次網格（支援週日或週一開始）
function generateMonthWeeks(
  year: number,
  month: number,
  todayYear: number,
  todayMonth: number,
  todayDay: number,
  weekStart: 'monday' | 'sunday' = 'sunday'
): MonthData {
  const firstDayOfWeek = new Date(year, month, 1).getDay(); // 0 是週日
  const leadingDays = weekStart === 'monday' ? (firstDayOfWeek + 6) % 7 : firstDayOfWeek;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const daysInPrevMonth = new Date(year, month, 0).getDate();

  const allCells: DayGridItem[] = [];

  // 補齊前一個月尾巴
  for (let i = leadingDays - 1; i >= 0; i--) {
    const d = daysInPrevMonth - i;
    const prevM = month === 0 ? 11 : month - 1;
    const prevY = month === 0 ? year - 1 : year;
    const dateObj = new Date(prevY, prevM, d);
    const dayOfWeek = dateObj.getDay();
    const dateStr = `${prevY}-${String(prevM + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    allCells.push({
      year: prevY,
      month: prevM,
      day: d,
      dateStr,
      isCurrentMonth: false,
      isToday: prevY === todayYear && prevM === todayMonth && d === todayDay,
      weekdayZh: WEEKDAY_ZH[dayOfWeek],
      weekdayFullZh: WEEKDAY_FULL_ZH[dayOfWeek],
    });
  }

  // 當前月日期
  for (let d = 1; d <= daysInMonth; d++) {
    const dateObj = new Date(year, month, d);
    const dayOfWeek = dateObj.getDay();
    const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    allCells.push({
      year,
      month,
      day: d,
      dateStr,
      isCurrentMonth: true,
      isToday: year === todayYear && month === todayMonth && d === todayDay,
      weekdayZh: WEEKDAY_ZH[dayOfWeek],
      weekdayFullZh: WEEKDAY_FULL_ZH[dayOfWeek],
    });
  }

  // 補齊下一個月開頭以湊成 7 的整數倍
  const remaining = (7 - (allCells.length % 7)) % 7;
  for (let d = 1; d <= remaining; d++) {
    const nextM = month === 11 ? 0 : month + 1;
    const nextY = month === 11 ? year + 1 : year;
    const dateObj = new Date(nextY, nextM, d);
    const dayOfWeek = dateObj.getDay();
    const dateStr = `${nextY}-${String(nextM + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    allCells.push({
      year: nextY,
      month: nextM,
      day: d,
      dateStr,
      isCurrentMonth: false,
      isToday: nextY === todayYear && nextM === todayMonth && d === todayDay,
      weekdayZh: WEEKDAY_ZH[dayOfWeek],
      weekdayFullZh: WEEKDAY_FULL_ZH[dayOfWeek],
    });
  }

  // 切割為週
  const weeks: { weekNum: number; days: DayGridItem[] }[] = [];
  for (let i = 0; i < allCells.length; i += 7) {
    weeks.push({
      weekNum: Math.floor(i / 7) + 1,
      days: allCells.slice(i, i + 7),
    });
  }

  return {
    year,
    month,
    key: `${year}-${month + 1}`,
    title: `${year}年 ${month + 1}月`,
    weeks,
  };
}

export function CalendarView({
  docMeta,
  onSelectDoc,
  onNewDoc,
  onSaveDoc,
  onQuickCreateDoc,
}: CalendarViewProps) {
  // 篩選器狀態
  const [filterDailyNotes, setFilterDailyNotes] = useState(true);
  const [filterTasks, setFilterTasks] = useState(true);
  const [filterEvents, setFilterEvents] = useState(true);

  // 今日基準日期
  const today = new Date();
  const todayYear = today.getFullYear();
  const todayMonth = today.getMonth(); // 0 ~ 11
  const todayDay = today.getDate();
  const todayDateStr = `${todayYear}-${String(todayMonth + 1).padStart(2, '0')}-${String(todayDay).padStart(2, '0')}`;

  // 當前檢視焦點月份 (頂部標題調整)
  const [viewYear, setViewYear] = useState<number>(todayYear);
  const [viewMonth, setViewMonth] = useState<number>(todayMonth);

  // 選中之日期格子（同時追蹤所屬月份 key，避免前後月重疊日期重複渲染浮動卡片）
  const [selectedDateStr, setSelectedDateStr] = useState<string>(todayDateStr);
  const [selectedMonthKey, setSelectedMonthKey] = useState<string>(`${todayYear}-${todayMonth + 1}`);
  const [floatingDatePlacement, setFloatingDatePlacement] = useState<'above' | 'below'>('above');
  const floatingPlacementRef = useRef<'above' | 'below'>('above');
  const selectedCellRef = useRef<HTMLDivElement | null>(null);
  const [selectedDayInfo, setSelectedDayInfo] = useState<{
    year: number;
    month: number;
    day: number;
    weekdayZh: string;
    weekdayFullZh: string;
  }>({
    year: todayYear,
    month: todayMonth,
    day: todayDay,
    weekdayZh: WEEKDAY_ZH[today.getDay()],
    weekdayFullZh: WEEKDAY_FULL_ZH[today.getDay()],
  });

  // 讀取每週起始日偏好（週日或週一）
  const weekStart = calendarWeekStart.value;

  // 已載入的月份列表 (預設載入當前月與後續 2 個月，滾動可無限載入)
  const [loadedMonths, setLoadedMonths] = useState<MonthData[]>(() => {
    const list: MonthData[] = [];
    for (let offset = 0; offset < 3; offset++) {
      const m = (todayMonth + offset) % 12;
      const y = todayYear + Math.floor((todayMonth + offset) / 12);
      list.push(generateMonthWeeks(y, m, todayYear, todayMonth, todayDay, weekStart));
    }
    return list;
  });

  // 當使用者於工作區設定切換「每週開始於」時，即時重排已載入月份的週次網格
  useEffect(() => {
    setLoadedMonths((prev) =>
      prev.map((m) => generateMonthWeeks(m.year, m.month, todayYear, todayMonth, todayDay, weekStart))
    );
  }, [weekStart, todayYear, todayMonth, todayDay]);

  // 快速新增任務彈窗狀態
  const [showQuickTaskModal, setShowQuickTaskModal] = useState(false);
  const [quickTaskTitle, setQuickTaskTitle] = useState('');
  const [quickTaskCategory, setQuickTaskCategory] = useState<TaskCategoryId>('inbox');
  const [quickTaskFlag, setQuickTaskFlag] = useState(false);
  const [createMode, setCreateMode] = useState<'create_and_open' | 'create'>('create_and_open');
  const [quickTaskError, setQuickTaskError] = useState<string | null>(null);

  // 右側逾期任務抽屜開關
  const [showOverdueDrawer, setShowOverdueDrawer] = useState<boolean>(false);
  const [overdueBusyDocId, setOverdueBusyDocId] = useState<string | null>(null);
  const [showTimelineSplit, setShowTimelineSplit] = useState<boolean>(false);
  const [showCalendarSearch, setShowCalendarSearch] = useState<boolean>(false);
  const [calendarSearchQuery, setCalendarSearchQuery] = useState<string>('');

  // 星期標題表頭 (繁體中文極簡兩字，依設定支援週日或週一起始)
  const weekDays = weekStart === 'monday' ? [...WEEKDAY_ZH.slice(1), WEEKDAY_ZH[0]] : WEEKDAY_ZH;

  // 滾動容器參照與切月／回今日滾動計時器（重觸發與 unmount 自動清理）
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const navScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scheduleCalendarScroll = useCallback((fn: () => void) => {
    if (navScrollTimerRef.current !== null) {
      clearTimeout(navScrollTimerRef.current);
    }
    navScrollTimerRef.current = setTimeout(() => {
      navScrollTimerRef.current = null;
      fn();
    }, 50);
  }, []);

  useEffect(() => {
    return () => {
      if (navScrollTimerRef.current !== null) {
        clearTimeout(navScrollTimerRef.current);
        navScrollTimerRef.current = null;
      }
    };
  }, []);

  // 統一任務引擎資料（獨立任務 + 筆記內嵌 todo），不可用時平滑降級至 docMeta + LocalDocStore
  const [unifiedRangeTasks, setUnifiedRangeTasks] = useState<UnifiedTaskItem[] | null>(null);
  const [unifiedOverdueTasks, setUnifiedOverdueTasks] = useState<UnifiedTaskItem[] | null>(null);
  const [fallbackInlineTodos, setFallbackInlineTodos] = useState<CalendarTaskEntry[]>([]);
  const loadTasksSeqRef = useRef<number>(0);

  // 讀取真實文檔任務與每日筆記（排除垃圾桶已軟刪除文檔）
  const allDocsList = Object.values(docMeta).filter((d) => !d.deletedAt || d.deletedAt === 0);
  const dailyNotesList = allDocsList
    .filter(
      (d) =>
        !d.isTask &&
        (isValidIsoDate(d.dailyDate) || (d.title && /(\d+月\d+日|\d{4}-\d{2}-\d{2})/.test(d.title)))
    )
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  const loadedRangeFrom = loadedMonths[0]?.weeks[0]?.days[0]?.dateStr || todayDateStr;
  const lastLoadedMonth = loadedMonths[loadedMonths.length - 1];
  const lastLoadedWeek = lastLoadedMonth?.weeks[lastLoadedMonth.weeks.length - 1];
  const loadedRangeTo =
    lastLoadedWeek?.days[lastLoadedWeek.days.length - 1]?.dateStr || todayDateStr;

  const mapUnifiedToCalendarEntry = (item: UnifiedTaskItem): CalendarTaskEntry => ({
    key: item.taskKey || `${item.docId}:${item.isStandalone ? '__doc__' : item.blockId}`,
    docId: item.docId,
    blockId: item.isStandalone ? '__doc__' : item.blockId,
    isStandalone: item.isStandalone,
    docTitle: item.docTitle && item.docTitle !== '未命名筆記' ? item.docTitle : '未命名頁面',
    title: item.content || (item.isStandalone ? '新任務' : '待辦事項'),
    checked: item.status === 'done',
    canceled: item.status === 'canceled',
    status: item.status,
    scheduledIso: isValidIsoDate(item.scheduledIso) ? item.scheduledIso.trim() : undefined,
    dueIso: isValidIsoDate(item.dueIso) ? item.dueIso.trim() : undefined,
    schedule: item.scheduledIso,
    dueDate: item.dueIso,
    reminderAt: item.reminderAt && item.reminderAt > 0 ? item.reminderAt : undefined,
    category: item.category,
    summary: docMeta[item.docId],
  });

  // 載入可見區間的統一任務與逾期任務；API 不可用或未登入時自動降級掃描本地快取之筆記內嵌 todo
  useEffect(() => {
    const seq = ++loadTasksSeqRef.current;
    const wsId = currentWorkspaceId.value || 'ws-default';
    let cancelled = false;

    const loadCalendarTasks = async () => {
      if (token.value && typeof ApiService.getWorkspaceTasks === 'function') {
        try {
          const [rangeRes, overdueRes] = await Promise.all([
            ApiService.getWorkspaceTasks(wsId, {
              from: loadedRangeFrom,
              to: loadedRangeTo,
              includeDone: true,
              today: todayDateStr,
            }),
            ApiService.getWorkspaceTasks(wsId, {
              view: 'overdue',
              includeDone: false,
              today: todayDateStr,
            }),
          ]);
          if (cancelled || seq !== loadTasksSeqRef.current) return;
          if (Array.isArray(rangeRes?.tasks)) {
            setUnifiedRangeTasks(rangeRes.tasks);
            setUnifiedOverdueTasks(Array.isArray(overdueRes?.tasks) ? overdueRes.tasks : []);
            return;
          }
        } catch {
          // 網路不可用或測試未 mock getWorkspaceTasks 時平滑降級
        }
      }

      if (cancelled || seq !== loadTasksSeqRef.current) return;
      setUnifiedRangeTasks(null);
      setUnifiedOverdueTasks(null);

      // 降級掃描 LocalDocStore 中一般筆記的 todo 區塊，確保離線或單元測試也能涵蓋筆記內嵌待辦
      const nonTaskDocs = allDocsList.filter((d) => !d.isTask);
      if (nonTaskDocs.length === 0) {
        setFallbackInlineTodos([]);
        return;
      }
      const cachedDocs = await Promise.all(
        nonTaskDocs.map((d) => LocalDocStore.getDoc(d.id).catch(() => undefined))
      );
      if (cancelled || seq !== loadTasksSeqRef.current) return;
      const extracted: CalendarTaskEntry[] = [];
      cachedDocs.forEach((doc, idx) => {
        if (!doc || doc.isTask || !Array.isArray(doc.blocks)) return;
        const summary = nonTaskDocs[idx];
        for (const blk of doc.blocks) {
          if (blk.type !== 'todo') continue;
          const meta = blk.meta || {};
          const { scheduledIso, dueIso } = resolveTaskIsoDates({
            scheduledIso: meta.taskScheduledIso ?? meta.scheduledIso,
            dueIso: meta.taskDueIso ?? meta.dueIso,
            schedule: meta.schedule,
            dueDate: meta.dueDate,
          }, today);
          const rawRemAt = meta.taskReminderAt ?? meta.reminderAt;
          if (!scheduledIso && !dueIso && !meta.schedule && !meta.dueDate && !(rawRemAt && rawRemAt > 0)) {
            continue;
          }
          const st: UnifiedTaskStatus | undefined =
            meta.taskStatus || (meta.canceled ? 'canceled' : meta.checked ? 'done' : 'todo');
          extracted.push({
            key: `${doc.id}:${blk.id}`,
            docId: doc.id,
            blockId: blk.id,
            isStandalone: false,
            docTitle: summary.title && summary.title !== '未命名筆記' ? summary.title : '未命名頁面',
            title: blk.content || '待辦事項',
            checked: st === 'done' || !!meta.checked,
            canceled: st === 'canceled' || !!meta.canceled,
            status: st,
            scheduledIso,
            dueIso,
            schedule: meta.schedule,
            dueDate: meta.dueDate,
            reminderAt: rawRemAt && rawRemAt > 0 ? rawRemAt : undefined,
            category: meta.category,
          });
        }
      });
      setFallbackInlineTodos(extracted);
    };

    void loadCalendarTasks();
    return () => {
      cancelled = true;
    };
  }, [loadedRangeFrom, loadedRangeTo, currentWorkspaceId.value, tasksRefreshTrigger.value, allDocsList.length]);

  const fallbackStandaloneEntries: CalendarTaskEntry[] = allDocsList
    .filter((d) => d.isTask)
    .map((d) => {
      const { scheduledIso, dueIso } = resolveTaskIsoDates(d, today);
      return {
        key: `${d.id}:__doc__`,
        docId: d.id,
        blockId: '__doc__',
        isStandalone: true,
        docTitle: '任務收件匣',
        title: d.title || '新任務',
        checked: d.taskStatus === 'done' || !!d.taskChecked,
        canceled: d.taskStatus === 'canceled' || !!d.taskCanceled,
        status: d.taskStatus || (d.taskCanceled ? 'canceled' : d.taskChecked ? 'done' : 'todo'),
        scheduledIso,
        dueIso,
        schedule: d.taskSchedule,
        dueDate: d.taskDueDate,
        reminderAt: d.taskReminderAt && d.taskReminderAt > 0 ? d.taskReminderAt : undefined,
        category: d.taskCategory,
        summary: d,
      };
    });

  const activeRangeEntries: CalendarTaskEntry[] =
    unifiedRangeTasks !== null
      ? unifiedRangeTasks.map(mapUnifiedToCalendarEntry)
      : [...fallbackStandaloneEntries, ...fallbackInlineTodos];

  const overdueEntries: CalendarTaskEntry[] =
    unifiedOverdueTasks !== null
      ? unifiedOverdueTasks.map(mapUnifiedToCalendarEntry)
      : [
          ...allDocsList
            .filter((d) => isTaskOverdue(d, today))
            .map((d) => {
              const { scheduledIso, dueIso } = resolveTaskIsoDates(d, today);
              return {
                key: `${d.id}:__doc__`,
                docId: d.id,
                blockId: '__doc__',
                isStandalone: true,
                docTitle: '任務收件匣',
                title: d.title || '新任務',
                checked: !!d.taskChecked,
                canceled: !!d.taskCanceled,
                status: d.taskStatus,
                scheduledIso,
                dueIso,
                schedule: d.taskSchedule,
                dueDate: d.taskDueDate,
                reminderAt: d.taskReminderAt,
                category: d.taskCategory,
                summary: d,
              };
            }),
          ...fallbackInlineTodos.filter((t) => isUnifiedTaskOverdue(t, today)),
        ];

  const getEntryTestIdSuffix = (entry: CalendarTaskEntry): string =>
    entry.isStandalone ? entry.docId : `${entry.docId}-${entry.blockId}`;

  const handleOpenCalendarTask = (entry: CalendarTaskEntry) => {
    if (entry.isStandalone) {
      handleOpenTaskInInbox(entry.docId);
      return;
    }
    requestJumpToBlock(entry.docId, entry.blockId);
    onSelectDoc(entry.docId);
  };

  // 共用更新逾期任務（降級本地路徑，保留 100% 既有測試與離線相容性）
  const updateOverdueTaskDoc = async (
    summary: DocSummary,
    patchBuilder: (base: Document) => Partial<Document>,
    successMsg: string
  ) => {
    let existingDoc = await LocalDocStore.getDoc(summary.id).catch(() => undefined);
    if (!existingDoc) {
      try {
        const wsId = summary.workspaceId || currentWorkspaceId.value || 'ws-default';
        const res = await ApiService.getDoc(wsId, summary.id);
        if (res?.document) existingDoc = res.document;
      } catch {
        // 若遠端拉取暫時失敗，使用 summary 構造保底文檔物件
      }
    }

    const baseDoc: Document = existingDoc || {
      id: summary.id,
      workspaceId: summary.workspaceId || currentWorkspaceId.value || 'ws-default',
      folderId: summary.folderId || '',
      title: summary.title || '新任務',
      createdAt: summary.createdAt || Date.now(),
      updatedAt: Date.now(),
      isTask: true,
      taskChecked: summary.taskChecked,
      taskCanceled: summary.taskCanceled,
      taskCategory: summary.taskCategory,
      taskSchedule: summary.taskSchedule,
      taskScheduledIso: summary.taskScheduledIso,
      taskDueDate: summary.taskDueDate,
      taskDueIso: summary.taskDueIso,
      taskReminder: summary.taskReminder,
      taskReminderAt: summary.taskReminderAt,
      taskFlag: summary.taskFlag,
      blocks: [
        {
          id: `blk-task-${summary.id}`,
          type: 'todo',
          content: summary.title || '新任務',
          meta: {
            checked: !!summary.taskChecked,
            schedule: summary.taskSchedule,
            scheduledIso: summary.taskScheduledIso,
            dueDate: summary.taskDueDate,
            dueIso: summary.taskDueIso,
          },
        },
      ],
    };

    const patch = patchBuilder(baseDoc);
    const updatedDoc: Document = {
      ...baseDoc,
      ...patch,
      updatedAt: Date.now(),
    };

    await LocalDocStore.putDoc(updatedDoc);
    syncTaskDocMetadata(updatedDoc);
    if (onSaveDoc) {
      await onSaveDoc(updatedDoc);
    }
    tasksRefreshTrigger.value += 1;
    toastMessage.value = { text: successMsg };
  };

  // 統一雙向回寫：優先呼叫 PATCH /tasks/:docId/:blockId（同時支援獨立任務與筆記內嵌 todo），不可用時平滑降級
  const mutateCalendarTask = async (
    entry: CalendarTaskEntry,
    action: 'toggle_done' | 'complete' | 'reschedule_today'
  ) => {
    if (overdueBusyDocId) return;
    setOverdueBusyDocId(entry.key);
    const wsId = currentWorkspaceId.value || 'ws-default';
    const nextChecked = action === 'complete' ? true : action === 'toggle_done' ? !entry.checked : entry.checked;
    const nextStatus: UnifiedTaskStatus = nextChecked ? 'done' : 'todo';
    const todaySchedule = buildTodayScheduleString(new Date());

    const apiPatch: { status?: UnifiedTaskStatus; scheduledIso?: string; dueIso?: string } =
      action === 'reschedule_today'
        ? {
            scheduledIso: todayDateStr,
            ...(entry.dueIso || entry.dueDate ? { dueIso: todayDateStr } : {}),
          }
        : { status: nextStatus };

    const successMsg =
      action === 'reschedule_today'
        ? `已將「${entry.title || '新任務'}」順延至今日`
        : nextChecked
        ? `已完成任務「${entry.title || '新任務'}」`
        : `已重新開啟任務「${entry.title || '新任務'}」`;

    try {
      let patchedRemotely = false;
      if (token.value && typeof ApiService.patchWorkspaceTask === 'function') {
        try {
          const res = await ApiService.patchWorkspaceTask(wsId, entry.docId, entry.blockId, apiPatch);
          if (res?.doc) {
            await LocalDocStore.putDoc(res.doc).catch(() => {});
            syncTaskDocMetadata(res.doc);
          }
          patchedRemotely = true;
        } catch (err: any) {
          if (typeof err?.status === 'number' && err.status >= 400) {
            throw err;
          }
          // 測試環境未 mock patchWorkspaceTask 或無 HTTP status 之離線異常時降級
        }
      }

      if (patchedRemotely) {
        if (action === 'reschedule_today') {
          setUnifiedOverdueTasks((prev) =>
            prev ? prev.filter((item) => !(item.docId === entry.docId && (item.isStandalone ? '__doc__' : item.blockId) === entry.blockId)) : prev
          );
          setUnifiedRangeTasks((prev) =>
            prev
              ? prev.map((item) =>
                  item.docId === entry.docId && (item.isStandalone ? '__doc__' : item.blockId) === entry.blockId
                    ? {
                        ...item,
                        scheduledIso: todayDateStr,
                        ...(item.dueIso ? { dueIso: todayDateStr } : {}),
                      }
                    : item
                )
              : prev
          );
        } else {
          setUnifiedOverdueTasks((prev) =>
            prev && nextChecked
              ? prev.filter((item) => !(item.docId === entry.docId && (item.isStandalone ? '__doc__' : item.blockId) === entry.blockId))
              : prev
          );
          setUnifiedRangeTasks((prev) =>
            prev
              ? prev.map((item) =>
                  item.docId === entry.docId && (item.isStandalone ? '__doc__' : item.blockId) === entry.blockId
                    ? { ...item, status: nextStatus }
                    : item
                )
              : prev
          );
        }
        tasksRefreshTrigger.value += 1;
        toastMessage.value = { text: successMsg };
        return;
      }

      // 降級路徑 1：獨立任務走既有 updateOverdueTaskDoc
      if (entry.isStandalone) {
        const summary: DocSummary = entry.summary || {
          id: entry.docId,
          title: entry.title,
          isTask: true,
          taskChecked: entry.checked,
          taskSchedule: entry.schedule,
          taskScheduledIso: entry.scheduledIso,
          taskDueDate: entry.dueDate,
          taskDueIso: entry.dueIso,
          updatedAt: Date.now(),
        };
        if (action === 'reschedule_today') {
          await updateOverdueTaskDoc(
            summary,
            (base) => ({
              taskSchedule: todaySchedule,
              taskScheduledIso: todayDateStr,
              taskDueDate: base.taskDueDate ? todayDateStr : undefined,
              taskDueIso: base.taskDueIso || base.taskDueDate ? todayDateStr : undefined,
              blocks: (base.blocks || []).map((b, idx) =>
                idx === 0
                  ? {
                      ...b,
                      meta: {
                        ...(b.meta || {}),
                        schedule: todaySchedule,
                        scheduledIso: todayDateStr,
                        ...(base.taskDueDate || base.taskDueIso ? { dueDate: todayDateStr, dueIso: todayDateStr } : {}),
                      },
                    }
                  : b
              ),
            }),
            successMsg
          );
        } else {
          await updateOverdueTaskDoc(
            summary,
            (base) => ({
              taskChecked: nextChecked,
              taskStatus: nextStatus,
              blocks: (base.blocks || []).map((b, idx) =>
                idx === 0
                  ? { ...b, meta: { ...(b.meta || {}), checked: nextChecked, taskStatus: nextStatus } }
                  : b
              ),
            }),
            successMsg
          );
        }
        return;
      }

      // 降級路徑 2：筆記內嵌 todo，精準只改對應 blockId（查無本地文件時不可誤報成功）
      const hostDoc = await LocalDocStore.getDoc(entry.docId).catch(() => undefined);
      if (!hostDoc || !Array.isArray(hostDoc.blocks)) {
        throw new Error('找不到本地筆記快取，無法更新內嵌待辦');
      }
      const updatedHost: Document = {
        ...hostDoc,
        blocks: hostDoc.blocks.map((b) => {
          if (b.id !== entry.blockId) return b;
          if (action === 'reschedule_today') {
            return {
              ...b,
              meta: {
                ...(b.meta || {}),
                schedule: todaySchedule,
                scheduledIso: todayDateStr,
                ...(b.meta?.dueDate || b.meta?.dueIso ? { dueDate: todayDateStr, dueIso: todayDateStr } : {}),
              },
            };
          }
          return {
            ...b,
            meta: { ...(b.meta || {}), checked: nextChecked, taskStatus: nextStatus },
          };
        }),
        updatedAt: Date.now(),
      };
      await LocalDocStore.putDoc(updatedHost);
      syncTaskDocMetadata(updatedHost);
      if (onSaveDoc) {
        await onSaveDoc(updatedHost);
      }
      setFallbackInlineTodos((prev) =>
        prev.map((t) =>
          t.key === entry.key
            ? action === 'reschedule_today'
              ? { ...t, schedule: todaySchedule, scheduledIso: todayDateStr, dueDate: t.dueDate ? todayDateStr : undefined, dueIso: t.dueIso ? todayDateStr : undefined }
              : { ...t, checked: nextChecked, status: nextStatus }
            : t
        )
      );
      tasksRefreshTrigger.value += 1;
      toastMessage.value = { text: successMsg };
    } catch (err: any) {
      console.error('更新月曆任務失敗:', err);
      toastMessage.value = { text: `更新任務失敗: ${err?.message || '請稍後再試'}` };
    } finally {
      setOverdueBusyDocId(null);
    }
  };

  const handleCompleteOverdueTask = (entry: CalendarTaskEntry) =>
    mutateCalendarTask(entry, 'complete');

  const handleRescheduleOverdueToToday = (entry: CalendarTaskEntry) =>
    mutateCalendarTask(entry, 'reschedule_today');

  // 查找某天的每日筆記 (優先比對結構化 dailyDate，其次相容比對標題日期前綴)
  const getDailyNoteForDay = (cell: DayGridItem): DocSummary | undefined => {
    const prefix1 = `${cell.month + 1}月${cell.day}日`;
    const prefix2 = cell.dateStr;
    return (
      allDocsList.find((d) => !d.isTask && d.dailyDate === cell.dateStr) ||
      allDocsList.find(
        (d) => !d.isTask && d.title && (d.title.startsWith(prefix1) || d.title.includes(prefix2))
      )
    );
  };

  // 查找某天的排程任務（同時涵蓋獨立任務與筆記內嵌 todo，優先以標準 ISO 比對）
  const getTasksForDay = (cell: DayGridItem): CalendarTaskEntry[] => {
    return activeRangeEntries.filter((entry) => {
      const explicitIso = entry.scheduledIso || entry.dueIso;
      if (explicitIso) {
        return doesTaskScheduleMatchCalendarDay(entry.schedule, cell, today, explicitIso);
      }
      if (!entry.schedule && !entry.dueDate) return false;
      return doesTaskScheduleMatchCalendarDay(entry.schedule || entry.dueDate, cell, today);
    });
  };

  // 查找某天的提醒時間事件與活動排程（由頂部「活動」篩選鈕真實驅動）
  const getEventsForDay = (cell: DayGridItem): CalendarEventEntry[] => {
    const events: CalendarEventEntry[] = [];
    const seen = new Set<string>();

    for (const entry of activeRangeEntries) {
      if (entry.reminderAt && entry.reminderAt > 0) {
        const d = new Date(entry.reminderAt);
        if (!Number.isNaN(d.getTime()) && toLocalIsoDate(d) === cell.dateStr) {
          const hh = String(d.getHours()).padStart(2, '0');
          const mm = String(d.getMinutes()).padStart(2, '0');
          const evKey = `rem:${entry.key}`;
          if (!seen.has(evKey)) {
            seen.add(evKey);
            events.push({
              key: evKey,
              docId: entry.docId,
              blockId: entry.blockId,
              isStandalone: entry.isStandalone,
              title: entry.title,
              timeLabel: `${hh}:${mm}`,
              dateStr: cell.dateStr,
              docTitle: entry.docTitle,
            });
          }
        }
      }
    }

    // 亦支援帶「活動 / 會議 / 行程 / event」標籤且關聯當日日期的非任務文件
    for (const d of allDocsList) {
      if (d.isTask) continue;
      const hasEventTag = (d.tags || []).some((tag) =>
        /^(event|meeting|行程|活動|會議)$/i.test(tag.trim())
      );
      if (!hasEventTag) continue;
      const matchesDay =
        d.dailyDate === cell.dateStr ||
        (d.title && d.title.includes(cell.dateStr));
      if (matchesDay) {
        const evKey = `doc-event:${d.id}`;
        if (!seen.has(evKey)) {
          seen.add(evKey);
          events.push({
            key: evKey,
            docId: d.id,
            blockId: '__doc__',
            isStandalone: false,
            title: d.title || '活動行程',
            timeLabel: '活動',
            dateStr: cell.dateStr,
            docTitle: d.title,
          });
        }
      }
    }

    return events;
  };

  // 建立或開啟某天的每日筆記
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleOpenOrCreateDailyNote = async (cell: DayGridItem) => {
    const existing = getDailyNoteForDay(cell);
    if (existing) {
      onSelectDoc(existing.id);
      return;
    }
    const noteTitle = `${cell.month + 1}月${cell.day}日${cell.weekdayZh}`;
    setIsSubmitting(true);
    try {
      if (onQuickCreateDoc) {
        const created = await onQuickCreateDoc(noteTitle);
        if (created) {
          const updated: Document = {
            ...created,
            title: noteTitle,
            dailyDate: cell.dateStr,
            blocks: [
              {
                id: 'blk-' + Math.random().toString(36).substring(2, 9),
                type: 'paragraph',
                content: '',
              },
            ],
            updatedAt: Date.now(),
          };
          await LocalDocStore.putDoc(updated);
          if (onSaveDoc) {
            await onSaveDoc(updated);
          }
          toastMessage.value = { text: `已成功建立每日筆記「${noteTitle}」` };
          onSelectDoc(updated.id);
          return;
        }
      }
      onNewDoc(noteTitle);
    } catch (err: any) {
      console.error('建立每日筆記失敗:', err);
      toastMessage.value = { text: `建立每日筆記失敗: ${err.message || '無權限或伺服器異常'}` };
    } finally {
      setIsSubmitting(false);
    }
  };

  // 進入任務收件匣
  const handleOpenTaskInInbox = (taskDocId: string) => {
    activeTaskInboxDocId.value = taskDocId;
    sidebarCollapsed.value = true;
    activeView.value = 'tasks';
  };

  // 快速建立任務
  const handleCreateQuickTask = async (openInInbox: boolean) => {
    if (isSubmitting) return;
    const title = quickTaskTitle.trim() || '新任務';
    const scheduleStr = `${selectedDayInfo.month + 1}月${selectedDayInfo.day}日 ${selectedDayInfo.weekdayFullZh}`;
    const categoryLabel = getTaskCategoryLabel(quickTaskCategory);
    setQuickTaskError(null);
    setIsSubmitting(true);

    try {
      if (!onQuickCreateDoc) {
        const msg = '目前為唯讀或離線預覽模式，無法建立任務';
        setQuickTaskError(msg);
        toastMessage.value = { text: msg };
        return;
      }

      const created = await onQuickCreateDoc(title);
      if (!created || !created.id) {
        const msg = '建立任務失敗：伺服器未回傳有效文件';
        setQuickTaskError(msg);
        toastMessage.value = { text: msg };
        return;
      }

      const taskBlockId = 'blk-task-' + Math.random().toString(36).substring(2, 9);
      const updatedTaskDoc: Document = {
        ...created,
        title,
        isTask: true,
        taskStatus: 'todo',
        taskChecked: false,
        taskCategory: quickTaskCategory,
        taskSchedule: scheduleStr,
        taskScheduledIso: selectedDateStr,
        taskFlag: quickTaskFlag,
        blocks: [
          {
            id: taskBlockId,
            type: 'todo',
            content: title,
            meta: {
              checked: false,
              taskStatus: 'todo',
              schedule: scheduleStr,
              scheduledIso: selectedDateStr,
              category: categoryLabel,
              flag: quickTaskFlag,
            },
          },
        ],
        updatedAt: Date.now(),
      };
      await LocalDocStore.putDoc(updatedTaskDoc);
      syncTaskDocMetadata(updatedTaskDoc);
      if (onSaveDoc) {
        await onSaveDoc(updatedTaskDoc);
      }

      toastMessage.value = { text: `已成功新增任務「${title}」（${selectedDayInfo.weekdayFullZh}）` };
      setShowQuickTaskModal(false);

      if (openInInbox) {
        tasksRefreshTrigger.value += 1;
        handleOpenTaskInInbox(updatedTaskDoc.id);
      }
    } catch (e: any) {
      console.error('建立快速任務失敗:', e);
      const errText = `建立任務失敗: ${e?.message || '無權限或伺服器異常'}`;
      setQuickTaskError(errText);
      toastMessage.value = { text: errText };
    } finally {
      setIsSubmitting(false);
    }
  };

  // ──────────────────────────────────────────
  // 無限向下滑動載入後面的月份 (Infinite Scrolling)
  // ──────────────────────────────────────────
  const appendNextMonth = useCallback(() => {
    setLoadedMonths((prev) => {
      const last = prev[prev.length - 1];
      const nextY = last.month === 11 ? last.year + 1 : last.year;
      const nextM = last.month === 11 ? 0 : last.month + 1;
      const key = `${nextY}-${nextM + 1}`;
      if (prev.some((m) => m.key === key)) return prev;
      return [...prev, generateMonthWeeks(nextY, nextM, todayYear, todayMonth, todayDay, weekStart)];
    });
  }, [todayYear, todayMonth, todayDay, weekStart]);

  const prependPrevMonth = useCallback(() => {
    setLoadedMonths((prev) => {
      const first = prev[0];
      const prevY = first.month === 0 ? first.year - 1 : first.year;
      const prevM = first.month === 0 ? 11 : first.month - 1;
      const key = `${prevY}-${prevM + 1}`;
      if (prev.some((m) => m.key === key)) return prev;
      return [generateMonthWeeks(prevY, prevM, todayYear, todayMonth, todayDay, weekStart), ...prev];
    });
  }, [todayYear, todayMonth, todayDay, weekStart]);

  // 依據選中日期格在捲動視口中的剩餘上方空間，自動決定日期浮層顯示在格子上方或翻轉至下方
  const updateFloatingDatePlacement = useCallback(() => {
    const wrapper = scrollContainerRef.current;
    const cellEl = selectedCellRef.current;
    if (!wrapper || !cellEl) return;

    const wrapperRect = wrapper.getBoundingClientRect();
    const cellRect = cellEl.getBoundingClientRect();
    if (wrapperRect.height === 0 && cellRect.height === 0) return;

    const weekdaysRow = wrapper.querySelector('.nui-calendar-weekdays-row') as HTMLElement | null;
    const stickyHeaderHeight = weekdaysRow ? weekdaysRow.getBoundingClientRect().height || 38 : 38;
    const spaceAbove = cellRect.top - (wrapperRect.top + stickyHeaderHeight);
    const nextPlacement: 'above' | 'below' = spaceAbove < 72 ? 'below' : 'above';

    if (floatingPlacementRef.current !== nextPlacement) {
      floatingPlacementRef.current = nextPlacement;
      setFloatingDatePlacement(nextPlacement);
    }
  }, []);

  useEffect(() => {
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      const rafId = window.requestAnimationFrame(() => updateFloatingDatePlacement());
      return () => window.cancelAnimationFrame(rafId);
    }
    updateFloatingDatePlacement();
  }, [selectedDateStr, selectedMonthKey, loadedMonths, updateFloatingDatePlacement]);

  const handleCalendarScroll = (e: Event) => {
    const el = e.currentTarget as HTMLElement;
    // 當距離底部不到 280px 時，自動載入下一個月
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 280) {
      appendNextMonth();
    }
    updateFloatingDatePlacement();
  };

  // ──────────────────────────────────────────
  // 月曆標題導航按鈕操作 (<、今天、>)
  // ──────────────────────────────────────────
  const handlePrevMonth = () => {
    const prevM = viewMonth === 0 ? 11 : viewMonth - 1;
    const prevY = viewMonth === 0 ? viewYear - 1 : viewYear;
    setViewMonth(prevM);
    setViewYear(prevY);

    // 若未載入則向前 prepend
    const key = `${prevY}-${prevM + 1}`;
    if (!loadedMonths.some((m) => m.key === key)) {
      prependPrevMonth();
    }

    // 平滑滾動到該月橫條
    scheduleCalendarScroll(() => {
      const banner = document.getElementById(`month-banner-${key}`);
      banner?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const handleNextMonth = () => {
    const nextM = viewMonth === 11 ? 0 : viewMonth + 1;
    const nextY = viewMonth === 11 ? viewYear + 1 : viewYear;
    setViewMonth(nextM);
    setViewYear(nextY);

    const key = `${nextY}-${nextM + 1}`;
    if (!loadedMonths.some((m) => m.key === key)) {
      appendNextMonth();
    }

    scheduleCalendarScroll(() => {
      const banner = document.getElementById(`month-banner-${key}`);
      banner?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const handleGoToToday = () => {
    setViewYear(todayYear);
    setViewMonth(todayMonth);
    setSelectedDateStr(todayDateStr);
    setSelectedMonthKey(`${todayYear}-${todayMonth + 1}`);
    setSelectedDayInfo({
      year: todayYear,
      month: todayMonth,
      day: todayDay,
      weekdayZh: WEEKDAY_ZH[today.getDay()],
      weekdayFullZh: WEEKDAY_FULL_ZH[today.getDay()],
    });

    const todayKey = `${todayYear}-${todayMonth + 1}`;
    if (!loadedMonths.some((m) => m.key === todayKey)) {
      setLoadedMonths([generateMonthWeeks(todayYear, todayMonth, todayYear, todayMonth, todayDay, weekStart)]);
    }

    scheduleCalendarScroll(() => {
      const todayCell = document.querySelector('.calendar-day-cell--today');
      todayCell?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  };

  const selectedDayCell: DayGridItem = {
    year: selectedDayInfo.year,
    month: selectedDayInfo.month,
    day: selectedDayInfo.day,
    dateStr: selectedDateStr,
    isCurrentMonth: selectedDayInfo.year === viewYear && selectedDayInfo.month === viewMonth,
    isToday: selectedDateStr === todayDateStr,
    weekdayZh: selectedDayInfo.weekdayZh,
    weekdayFullZh: selectedDayInfo.weekdayFullZh,
  };
  const selectedDailyNote = getDailyNoteForDay(selectedDayCell);

  return (
    <div class="nraft-nui-calendar-container">
      {/* ============================================================== */}
      {/* 頂部操作列 */}
      {/* ============================================================== */}
      <header class="nui-calendar-header">
        <div class="nui-calendar-header__left">
          {sidebarCollapsed.value && (
            <button
              type="button"
              class="nui-cal-icon-action-btn nui-cal-sidebar-expand-btn"
              onClick={() => (sidebarCollapsed.value = false)}
              title="展開側邊欄"
              aria-label="展開側邊欄"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <line x1="9" y1="3" x2="9" y2="21" />
              </svg>
            </button>
          )}

          <button
            type="button"
            class="nui-calendar-add-circle-btn"
            onClick={() => {
              setQuickTaskTitle('');
              setQuickTaskError(null);
              setShowQuickTaskModal(true);
            }}
            title="快速新增任務"
            aria-label="快速新增任務"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </button>

          <h1 class="nui-calendar-header__title">月曆</h1>

          {/* 月曆標題導航控制組: < 回到今天icon > */}
          <div class="nui-calendar-month-nav" aria-label="月份切換導航">
            <button
              type="button"
              class="nui-cal-nav-btn nui-cal-nav-btn--prev"
              onClick={handlePrevMonth}
              title="上一個月"
              aria-label="上一個月"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="15 18 9 12 15 6" />
              </svg>
            </button>

            <button
              type="button"
              class="nui-cal-nav-btn nui-cal-nav-btn--today"
              onClick={handleGoToToday}
              title="回到今天"
              aria-label="回到今天"
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="8.5" />
                <circle cx="12" cy="12" r="3" fill="currentColor" stroke="none" />
              </svg>
            </button>

            <button
              type="button"
              class="nui-cal-nav-btn nui-cal-nav-btn--next"
              onClick={handleNextMonth}
              title="下一個月"
              aria-label="下一個月"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </button>

            <span class="nui-cal-current-label">
              {viewYear}年 {viewMonth + 1}月
            </span>
          </div>
        </div>

        <div class="nui-calendar-header__right" role="toolbar" aria-label="月曆項目篩選">
          {/* 篩選標籤群組：M3 語意 Filter Chips（每日筆記藍 / 任務翠綠 / 活動薰衣草） */}
          <button
            type="button"
            class={`nui-cal-filter-pill nui-cal-filter-pill--daily ws-filter-pill ${filterDailyNotes ? 'active is-active' : ''}`}
            onClick={() => setFilterDailyNotes(!filterDailyNotes)}
            aria-pressed={filterDailyNotes}
            title="切換每日筆記顯示"
          >
            <span class="check-icon" aria-hidden="true">
              {filterDailyNotes ? (
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              ) : (
                <span class="cal-filter-dot cal-filter-dot--daily" />
              )}
            </span>
            <span>每日筆記</span>
          </button>

          <button
            type="button"
            class={`nui-cal-filter-pill nui-cal-filter-pill--tasks ws-filter-pill ws-filter-pill--success ${filterTasks ? 'active is-active' : ''}`}
            onClick={() => setFilterTasks(!filterTasks)}
            aria-pressed={filterTasks}
            title="切換任務顯示"
          >
            <span class="check-icon" aria-hidden="true">
              {filterTasks ? (
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              ) : (
                <span class="cal-filter-dot cal-filter-dot--tasks" />
              )}
            </span>
            <span>任務</span>
          </button>

          <button
            type="button"
            class={`nui-cal-filter-pill nui-cal-filter-pill--events ws-filter-pill ws-filter-pill--lavender ${filterEvents ? 'active is-active' : ''}`}
            onClick={() => setFilterEvents(!filterEvents)}
            aria-pressed={filterEvents}
            title="切換活動顯示"
          >
            <span class="check-icon" aria-hidden="true">
              {filterEvents ? (
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              ) : (
                <span class="cal-filter-dot cal-filter-dot--events" />
              )}
            </span>
            <span>活動</span>
          </button>

          <button
            type="button"
            class="nui-cal-icon-action-btn nui-cal-icon-action-btn--today"
            onClick={handleGoToToday}
            title="回到今天"
            aria-label="回到今天"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="3" y="4.5" width="18" height="16.5" rx="3" />
              <line x1="8" y1="2.5" x2="8" y2="6" />
              <line x1="16" y1="2.5" x2="16" y2="6" />
              <line x1="3" y1="9.5" x2="21" y2="9.5" />
              <circle cx="12" cy="15" r="2.2" fill="currentColor" stroke="none" />
            </svg>
          </button>

          <button
            type="button"
            class={`nui-cal-icon-action-btn nui-cal-icon-action-btn--search ${showCalendarSearch ? 'active' : ''}`}
            onClick={() => setShowCalendarSearch((v) => !v)}
            title="搜尋日曆項目"
            aria-label="搜尋日曆項目"
            aria-expanded={showCalendarSearch}
          >
            <span class="search-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="11" cy="11" r="7.5" />
                <line x1="20.5" y1="20.5" x2="16.4" y2="16.4" />
              </svg>
            </span>
            <span class="chevron" aria-hidden="true">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </span>
          </button>

          <button
            type="button"
            class={`nui-cal-filter-pill nui-cal-timeline-toggle-btn ws-filter-pill ${showTimelineSplit ? 'active is-active' : ''}`}
            onClick={() => setShowTimelineSplit(!showTimelineSplit)}
            title="切換雙欄迷你月曆與每日筆記時間軸視圖"
            aria-label="切換雙欄每日筆記時間軸"
            aria-pressed={showTimelineSplit}
          >
            <span>時間軸</span>
          </button>

          <button
            type="button"
            class={`nui-cal-filter-pill nui-cal-mobile-overdue-btn ws-filter-pill ${overdueEntries.length > 0 ? 'ws-filter-pill--danger nui-cal-mobile-overdue-btn--has-overdue' : ''} ${showOverdueDrawer ? 'active is-active' : ''}`}
            data-testid="calendar-mobile-overdue-btn"
            onClick={() => setShowOverdueDrawer((prev) => !prev)}
            title="檢視逾期任務"
            aria-label={`檢視逾期任務 (${overdueEntries.length})`}
            aria-expanded={showOverdueDrawer}
          >
            <span>逾期</span>
            <span
              class={`ws-count-pill ${overdueEntries.length > 0 ? 'ws-count-pill--danger' : ''}`}
              data-testid="calendar-mobile-overdue-count"
            >
              {overdueEntries.length}
            </span>
          </button>
        </div>
      </header>

      {/* 日曆搜尋浮動列 (過濾每日筆記與排程任務並點擊直達) */}
      {showCalendarSearch && (
        <div class="nui-cal-search-panel" data-testid="calendar-search-panel">
          <div class="nui-cal-search-panel__bar ws-search-capsule">
            <span class="nui-cal-search-panel__icon ws-search-capsule__icon" aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
            </span>
            <input
              type="text"
              class="nui-cal-search-panel__input"
              data-testid="calendar-search-input"
              placeholder="搜尋每日筆記、日期（如 2026-11）或待辦任務標題..."
              value={calendarSearchQuery}
              autoFocus
              onInput={(e) => setCalendarSearchQuery((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setShowCalendarSearch(false);
                }
              }}
            />
            {calendarSearchQuery && (
              <button
                type="button"
                class="nui-cal-search-panel__clear"
                onClick={() => setCalendarSearchQuery('')}
                title="清除搜尋"
              >
                清除
              </button>
            )}
            <button
              type="button"
              class="nui-cal-search-panel__close"
              onClick={() => setShowCalendarSearch(false)}
              aria-label="關閉日曆搜尋"
            >
              ✕
            </button>
          </div>
          {(() => {
            const q = calendarSearchQuery.trim().toLowerCase();
            const searchable = allDocsList
              .filter((d) => {
                const isDaily = !d.isTask && d.title && /(\d+月\d+日|\d{4}-\d{2}-\d{2})/.test(d.title);
                return isDaily || d.isTask;
              })
              .filter((d) => {
                if (!q) return true;
                return (
                  (d.title || '').toLowerCase().includes(q) ||
                  (d.taskSchedule || '').toLowerCase().includes(q) ||
                  (d.taskCategory || '').toLowerCase().includes(q)
                );
              })
              .slice(0, 10);

            if (searchable.length === 0) {
              return (
                <div class="nui-cal-search-panel__empty">
                  找不到符合「{calendarSearchQuery}」的每日筆記或日曆任務
                </div>
              );
            }

            return (
              <div class="nui-cal-search-panel__results">
                {searchable.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    class="nui-cal-search-panel__item"
                    onClick={() => {
                      const isoMatch = (item.title || '').match(/(\d{4})-(\d{2})-(\d{2})/);
                      if (isoMatch) {
                        const y = Number(isoMatch[1]);
                        const m = Number(isoMatch[2]) - 1;
                        const dayNum = Number(isoMatch[3]);
                        setViewYear(y);
                        setViewMonth(m);
                        setSelectedDateStr(`${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`);
                        setSelectedMonthKey(`${y}-${m + 1}`);
                        const dObj = new Date(y, m, dayNum);
                        setSelectedDayInfo({
                          year: y,
                          month: m,
                          day: dayNum,
                          weekdayZh: WEEKDAY_ZH[dObj.getDay()],
                          weekdayFullZh: WEEKDAY_FULL_ZH[dObj.getDay()],
                        });
                      }
                      onSelectDoc(item.id);
                    }}
                  >
                    <span class="item-badge">{item.isTask ? (item.taskChecked ? '已完成任務' : '任務') : '每日筆記'}</span>
                    <span class="item-title">{item.title || '無標題項目'}</span>
                    {item.taskSchedule && <span class="item-schedule">{item.taskSchedule}</span>}
                  </button>
                ))}
              </div>
            );
          })()}
        </div>
      )}

      {/* ============================================================== */}
      {/* 月曆主工作區 (支援無限向下滑動載入後面的月份 + 雙欄迷你月曆與每日筆記時間軸) */}
      {/* ============================================================== */}
      {showTimelineSplit && (
        <div
          class="nui-calendar-two-column-layout"
          data-testid="nui-calendar-two-column-layout"
        >
          {/* 左欄：迷你月曆選取器 (Mini Calendar Picker) */}
          <div class="nui-mini-calendar-picker">
            <div class="nui-mini-calendar-picker__header">
              <span class="nui-mini-calendar-picker__month">{viewYear}年 {viewMonth + 1}月</span>
              <button
                type="button"
                class="nui-create-today-note-btn"
                onClick={() =>
                  handleOpenOrCreateDailyNote({
                    year: todayYear,
                    month: todayMonth,
                    day: todayDay,
                    dateStr: todayDateStr,
                    isCurrentMonth: true,
                    isToday: true,
                    weekdayZh: WEEKDAY_ZH[today.getDay()],
                    weekdayFullZh: WEEKDAY_FULL_ZH[today.getDay()],
                  })
                }
              >
                + 今日筆記
              </button>
            </div>
            <div class="nui-mini-calendar-picker__grid">
              {weekDays.map((w) => (
                <div key={`mini-w-${w}`} class="nui-mini-calendar-picker__weekday">{w.replace('週', '')}</div>
              ))}
              {(loadedMonths[0]?.weeks || []).flatMap((wk) => wk.days).map((cell) => (
                <button
                  key={`mini-d-${cell.dateStr}`}
                  type="button"
                  class={`mini-cal-day-btn ${selectedDateStr === cell.dateStr ? 'selected' : ''} ${cell.isToday ? 'mini-cal-day-btn--today' : ''} ${!cell.isCurrentMonth ? 'mini-cal-day-btn--other-month' : ''}`}
                  onClick={() => {
                    setSelectedDateStr(cell.dateStr);
                    setSelectedMonthKey(`${cell.year}-${cell.month + 1}`);
                    setViewYear(cell.year);
                    setViewMonth(cell.month);
                    setSelectedDayInfo({
                      year: cell.year,
                      month: cell.month,
                      day: cell.day,
                      weekdayZh: cell.weekdayZh,
                      weekdayFullZh: cell.weekdayFullZh,
                    });
                  }}
                >
                  {cell.day}
                </button>
              ))}
            </div>
          </div>

          {/* 右欄：每日筆記時間軸 (Chronological Daily Notes Timeline) */}
          <div class="nui-daily-notes-timeline">
            <div class="nui-daily-notes-timeline__header">
              <span>每日筆記時間軸</span>
              <span class="ws-count-pill">{dailyNotesList.length}</span>
            </div>
            {dailyNotesList.length > 0 ? (
              dailyNotesList.map((note) => (
                <div
                  key={`tl-${note.id}`}
                  class="nui-timeline-note-card"
                  onClick={() => onSelectDoc(note.id)}
                >
                  <div class="nui-timeline-note-card__body">
                    <div class="nui-timeline-note-card__title">
                      <CalendarIcon size={14} />
                      <span>{note.title}</span>
                    </div>
                    {note.excerpt && <div class="nui-timeline-note-card__excerpt">{note.excerpt}</div>}
                  </div>
                  <span class="nui-timeline-note-card__action">開啟 →</span>
                </div>
              ))
            ) : (
              <div class="nui-daily-notes-timeline__empty">
                尚無每日筆記，點擊左側「+ 今日筆記」或下方日期格即可建立。
              </div>
            )}
          </div>
        </div>
      )}
      <div class="nui-calendar-body">
        <div
          ref={scrollContainerRef}
          class="nui-calendar-grid-wrapper"
          onScroll={handleCalendarScroll}
        >
          {/* 星期列表頭 (吸頂保持可見) */}
          <div class="nui-calendar-weekdays-row">
            {weekDays.map((w) => (
              <div key={w} class="weekday-cell">
                {w}
              </div>
            ))}
          </div>

          {/* 無限月份列表 */}
          <div class="nui-calendar-weeks-container">
            {loadedMonths.map((mObj) => (
              <div key={mObj.key} class="nui-calendar-month-section" id={`month-banner-${mObj.key}`}>
                {/* 月份橫幅標籤 */}
                <div class="nui-calendar-month-banner">
                  <CalendarIcon size={17} />
                  <span>{mObj.title}</span>
                </div>

                {/* 該月所有週次 */}
                {mObj.weeks.map((week) => (
                  <div key={`${mObj.key}-w-${week.weekNum}`} class="nui-calendar-week-row">
                    <div class="nui-calendar-days-row">
                      {week.days.map((cell, colIdx) => {
                        const isSelected = selectedDateStr === cell.dateStr;
                        const hasSelectedMonthLoaded = loadedMonths.some((m) => m.key === selectedMonthKey);
                        const isPrimarySelectedCell =
                          isSelected &&
                          (hasSelectedMonthLoaded ? mObj.key === selectedMonthKey : cell.isCurrentMonth);
                        const isToday = cell.isToday;
                        const dailyNote = getDailyNoteForDay(cell);
                        const dayTasks = getTasksForDay(cell);
                        const dayEvents = getEventsForDay(cell);
                        const pillAlignClass =
                          colIdx === 0
                            ? 'nui-calendar-bottom-floating-pill--align-start'
                            : colIdx === 6
                            ? 'nui-calendar-bottom-floating-pill--align-end'
                            : '';

                        return (
                          <div
                            key={cell.dateStr}
                            ref={isPrimarySelectedCell ? selectedCellRef : undefined}
                            data-date={cell.dateStr}
                            class={`calendar-day-cell ${isSelected ? 'calendar-day-cell--selected' : ''} ${isPrimarySelectedCell ? 'calendar-day-cell--primary-selected' : ''} ${isToday ? 'calendar-day-cell--today' : ''} ${!cell.isCurrentMonth ? 'calendar-day-cell--other-month' : ''}`}
                            onClick={() => {
                              setSelectedDateStr(cell.dateStr);
                              setSelectedMonthKey(mObj.key);
                              setViewYear(cell.year);
                              setViewMonth(cell.month);
                              setSelectedDayInfo({
                                year: cell.year,
                                month: cell.month,
                                day: cell.day,
                                weekdayZh: cell.weekdayZh,
                                weekdayFullZh: cell.weekdayFullZh,
                              });
                            }}
                            title={`${cell.month + 1}月${cell.day}日 (${cell.weekdayFullZh})`}
                          >
                            {/* 跟隨選中日期格的懸浮日期卡片（自動依邊界上下翻轉與首末欄對齊） */}
                            {isPrimarySelectedCell && (
                              <div
                                class={`nui-calendar-bottom-floating-pill ${floatingDatePlacement === 'below' ? 'nui-calendar-bottom-floating-pill--below' : ''} ${pillAlignClass}`}
                                data-testid="calendar-floating-date-pill"
                                data-placement={floatingDatePlacement}
                                data-date={cell.dateStr}
                                onClick={(e) => e.stopPropagation()}
                              >
                                <div class="floating-date-card">
                                  <span class="date-main">
                                    {selectedDayInfo.month + 1}月{selectedDayInfo.day}日
                                  </span>
                                  <span class="date-sub">
                                    {selectedDateStr === todayDateStr ? '今天' : selectedDayInfo.weekdayFullZh}
                                  </span>
                                </div>
                              </div>
                            )}
                            {/* 日期數字頂部排列（今日以實心主色圓形標記呈現） */}
                            <div class="calendar-day-cell__top">
                              <span class="day-number">{cell.day}</span>
                            </div>

                            {/* 格子內清單：顯示每日筆記、統一任務（獨立 + 筆記內嵌待辦）與提醒事件 */}
                            <div class="calendar-day-cell__items">
                              {filterDailyNotes && dailyNote && (
                                <div
                                  class="cal-daily-note-chip"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onSelectDoc(dailyNote.id);
                                  }}
                                  title={`開啟每日筆記：${dailyNote.title}`}
                                >
                                  <span class="cal-note-icon">
                                    <CalendarIcon size={12} />
                                  </span>
                                  <span class="cal-note-title">{dailyNote.title}</span>
                                </div>
                              )}

                              {filterTasks &&
                                dayTasks.map((tItem) => {
                                  const suffix = getEntryTestIdSuffix(tItem);
                                  return (
                                    <div
                                      key={tItem.key}
                                      class={`cal-task-chip ${tItem.checked ? 'cal-task-chip--checked' : ''} ${!tItem.isStandalone ? 'cal-task-chip--inline' : ''}`}
                                      data-task-kind={tItem.isStandalone ? 'standalone' : 'inline-todo'}
                                      data-testid={`cal-task-chip-${suffix}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleOpenCalendarTask(tItem);
                                      }}
                                      title={
                                        tItem.isStandalone
                                          ? '點擊進入任務收件匣檢視或編輯此任務'
                                          : `來自筆記「${tItem.docTitle}」，點擊跳轉並高亮此待辦`
                                      }
                                    >
                                      <button
                                        type="button"
                                        class={`cal-task-checkbox ${tItem.checked ? 'is-checked' : ''}`}
                                        data-testid={`cal-task-toggle-${suffix}`}
                                        data-checked={tItem.checked ? 'true' : 'false'}
                                        aria-pressed={tItem.checked}
                                        aria-label={tItem.checked ? `取消完成：${tItem.title}` : `完成任務：${tItem.title}`}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          void mutateCalendarTask(tItem, 'toggle_done');
                                        }}
                                      >
                                        <span class="cal-task-checkbox__circle" aria-hidden="true">
                                          {tItem.checked && (
                                            <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round">
                                              <polyline points="20 6 9 17 4 12" />
                                            </svg>
                                          )}
                                        </span>
                                        <span class="cal-task-checkbox__state-sr" aria-hidden="true">
                                          {tItem.checked ? '☑' : '☐'}
                                        </span>
                                      </button>
                                      <span class="cal-task-title">{tItem.title || '新任務'}</span>
                                      {!tItem.isStandalone && (
                                        <span class="cal-task-source-tag" title={`來源筆記：${tItem.docTitle}`}>
                                          {tItem.docTitle}
                                        </span>
                                      )}
                                    </div>
                                  );
                                })}

                              {filterEvents &&
                                dayEvents.map((ev) => (
                                  <div
                                    key={ev.key}
                                    class="cal-event-chip"
                                    data-testid="cal-event-chip"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (ev.isStandalone) {
                                        handleOpenTaskInInbox(ev.docId);
                                      } else {
                                        requestJumpToBlock(ev.docId, ev.blockId);
                                        onSelectDoc(ev.docId);
                                      }
                                    }}
                                    title={`提醒事件 (${ev.timeLabel})：${ev.title}`}
                                  >
                                    <span class="cal-event-time">{ev.timeLabel}</span>
                                    <span class="cal-event-title">{ev.title}</span>
                                  </div>
                                ))}
                            </div>

                            {/* 選中此日期時：浮起「新增任務」與「建立每日筆記」雙按鈕 */}
                            {isSelected && (
                              <div class="calendar-day-cell__quick-actions" onClick={(e) => e.stopPropagation()}>
                                <button
                                  type="button"
                                  class="cal-quick-action-pill"
                                  onClick={() => {
                                    setQuickTaskTitle('');
                                    setQuickTaskFlag(false);
                                    setQuickTaskError(null);
                                    setShowQuickTaskModal(true);
                                  }}
                                  title="在此日期新增任務"
                                >
                                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                    <rect x="3" y="3" width="18" height="18" rx="4" />
                                    <polyline points="9 12 11 14 15 10" />
                                  </svg>
                                  <span>新增任務</span>
                                </button>

                                <button
                                  type="button"
                                  class="cal-quick-action-pill"
                                  onClick={() => handleOpenOrCreateDailyNote(cell)}
                                  title={dailyNote ? '開啟今日筆記' : '建立每日筆記'}
                                >
                                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                    <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                                    <line x1="16" y1="2" x2="16" y2="6" />
                                    <line x1="8" y1="2" x2="8" y2="6" />
                                    <line x1="3" y1="10" x2="21" y2="10" />
                                  </svg>
                                  <span>{dailyNote ? '今日筆記' : '建立每日筆記'}</span>
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>

        {/* 右側垂直逾期任務狀態欄（涵蓋獨立任務與筆記內嵌待辦，無逾期時顯示 0） */}
        <aside class="nui-calendar-side-rail">
          <button
            type="button"
            class={`side-rail-btn side-rail-btn--overdue ${overdueEntries.length > 0 ? 'side-rail-btn--has-overdue' : ''} ${showOverdueDrawer ? 'active' : ''}`}
            data-testid="calendar-overdue-rail-btn"
            onClick={() => setShowOverdueDrawer((prev) => !prev)}
            title="檢視逾期任務"
            aria-expanded={showOverdueDrawer}
          >
            <span class="rail-number-red" data-testid="calendar-overdue-count">
              {overdueEntries.length}
            </span>
            <span class="rail-text">Overdue</span>
          </button>
        </aside>

        {/* 點擊展開的右側逾期任務側抽屜 */}
        {showOverdueDrawer && (
          <div class="nui-calendar-side-drawer" data-testid="calendar-overdue-drawer">
            <div class="drawer-header">
              <div class="drawer-title">
                逾期任務 ({overdueEntries.length})
              </div>
              <button
                type="button"
                class="drawer-close-btn"
                onClick={() => setShowOverdueDrawer(false)}
                aria-label="關閉逾期任務側邊欄"
              >
                ✕
              </button>
            </div>
            <div class="drawer-content">
              {overdueEntries.length > 0 ? (
                overdueEntries.map((item) => {
                  const isBusy = overdueBusyDocId === item.key;
                  const idSuffix = getEntryTestIdSuffix(item);
                  return (
                    <div
                      key={item.key}
                      class="drawer-task-item drawer-task-item--overdue"
                      data-task-kind={item.isStandalone ? 'standalone' : 'inline-todo'}
                      data-testid={`overdue-task-item-${idSuffix}`}
                    >
                      <button
                        type="button"
                        class="overdue-check-btn"
                        data-testid={`overdue-complete-btn-${idSuffix}`}
                        disabled={isBusy}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleCompleteOverdueTask(item);
                        }}
                        title="標記為已完成"
                        aria-label={`完成逾期任務：${item.title || '未命名任務'}`}
                      />
                      <div
                        class="overdue-task-main"
                        onClick={() => handleOpenCalendarTask(item)}
                        title={
                          item.isStandalone
                            ? '點擊進入任務收件匣詳細編輯頁'
                            : `來自筆記「${item.docTitle}」，點擊跳轉並高亮此待辦`
                        }
                      >
                        <div class="task-title">{item.title || '未命名任務'}</div>
                        <div class="overdue-meta-row">
                          <span class="overdue-meta-badge">
                            {getOverdueSourceLabel({
                              taskDueDate: item.dueDate,
                              taskDueIso: item.dueIso,
                              taskSchedule: item.schedule,
                              taskScheduledIso: item.scheduledIso,
                            })}
                          </span>
                          {!item.isStandalone && (
                            <span class="overdue-source-pill">{item.docTitle}</span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        class="overdue-today-btn"
                        data-testid={`overdue-reschedule-today-btn-${idSuffix}`}
                        disabled={isBusy}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleRescheduleOverdueToToday(item);
                        }}
                        title="順延排程至今天"
                      >
                        延至今天
                      </button>
                    </div>
                  );
                })
              ) : (
                <div class="drawer-empty-hint" data-testid="overdue-empty-hint">
                  無逾期項目，進度維持良好！
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 手機端選中日期底部快捷操作列（緊鄰 Floating Dock 上方，恢復新增任務與每日筆記建立／開啟） */}
      <div
        class="nui-cal-mobile-day-bar"
        data-testid="calendar-mobile-day-bar"
        role="region"
        aria-label="所選日期快捷操作"
      >
        <div class="nui-cal-mobile-day-bar__date">
          <span class="nui-cal-mobile-day-bar__label">
            {selectedDayInfo.month + 1}月{selectedDayInfo.day}日
          </span>
          <span class="nui-cal-mobile-day-bar__sub">
            {selectedDateStr === todayDateStr ? '今天' : selectedDayInfo.weekdayZh}
          </span>
        </div>
        <div class="nui-cal-mobile-day-bar__actions">
          <button
            type="button"
            class="nui-cal-mobile-day-bar__btn nui-cal-mobile-day-bar__btn--primary"
            data-testid="calendar-mobile-add-task-btn"
            onClick={() => {
              setQuickTaskTitle('');
              setQuickTaskFlag(false);
              setQuickTaskError(null);
              setShowQuickTaskModal(true);
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            <span>任務</span>
          </button>
          <button
            type="button"
            class="nui-cal-mobile-day-bar__btn"
            data-testid="calendar-mobile-daily-note-btn"
            onClick={() => void handleOpenOrCreateDailyNote(selectedDayCell)}
          >
            <CalendarIcon size={14} />
            <span>{selectedDailyNote ? '開啟每日筆記' : '建立每日筆記'}</span>
          </button>
        </div>
      </div>

      {/* ============================================================== */}
      {/* 快速新增任務彈窗 (共用元件：支援分類切換、即時錯誤與建立並開啟) */}
      {/* ============================================================== */}
      <NewTaskModal
        isOpen={showQuickTaskModal}
        title={quickTaskTitle}
        onTitleChange={(val) => {
          setQuickTaskTitle(val);
          if (quickTaskError) setQuickTaskError(null);
        }}
        category={quickTaskCategory}
        onCategoryChange={setQuickTaskCategory}
        scheduleLabel={selectedDayInfo.weekdayFullZh}
        scheduleTitle="排程日期"
        flag={quickTaskFlag}
        onToggleFlag={() => setQuickTaskFlag((prev) => !prev)}
        createMode={createMode}
        onCreateModeChange={setCreateMode}
        isSubmitting={isSubmitting}
        errorMessage={quickTaskError}
        onSubmit={handleCreateQuickTask}
        onClose={() => {
          setQuickTaskError(null);
          setShowQuickTaskModal(false);
        }}
      />
    </div>
  );
}
