import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import {
  DocSummary,
  Document,
  Block,
  BlockType,
  Folder,
  UnifiedTaskItem,
  UnifiedTaskStatus,
} from '../../types';
import { LocalDocStore } from '../../services/idb';
import {
  activeView,
  activeTaskInboxDocId,
  requestJumpToBlock,
  tasksRefreshTrigger,
  toastMessage,
  sidebarCollapsed,
  leftSidebarWidth,
  DEFAULT_LEFT_SIDEBAR_WIDTH,
  startSidebarResize,
  showAISidebar,
  isTabletDown,
  viewportWidth,
  openTabs,
  activeTabId,
  taskCompletedStyle,
} from '../../state/ui';
import {
  workspaceMeta,
  currentDoc,
  sharedDocsCache,
  removeSharedDocs,
  applyLocalDocMove,
  normalizeFolderId,
} from '../../state/docs';
import { collectDescendantIdsInMeta } from '../../utils/docFilter';
import {
  buildTodayScheduleString,
  buildScheduleLabelFromIso,
  formatTaskScheduleLabel,
  formatReminderAt,
  fromDatetimeLocalValue,
  isTaskScheduledForToday,
  isTaskUpcoming,
  isUnifiedTaskOverdue,
  isValidIsoDate,
  resolveReminderPresetToTimestamp,
  resolveSchedulePresetToIso,
  resolveTaskIsoDates,
  toDatetimeLocalValue,
  toLocalIsoDate,
} from '../../utils/taskOverdue';
import { currentWorkspaceId, token } from '../../state/auth';
import { ApiService } from '../../services/api';
import { InspectorPanel, InspectorTab } from '../Editor/InspectorPanel';
import { TaskContextMenu, TaskContextMenuState } from './TaskContextMenu';
import {
  NewTaskModal,
  TaskCategoryId,
  getTaskCategoryLabel,
  syncTaskDocMetadata,
} from './NewTaskModal';
import { CodeBlockItem } from '../Editor/CodeBlockItem';
import { CardBlockItem } from '../Editor/CardBlockItem';
import { TableBlockItem } from '../Editor/TableBlockItem';
import { KanbanBlockItem } from '../Editor/KanbanBlockItem';
import { createKanbanBlock } from '../../utils/kanbanHelper';
import { formatBlocksForClipboard, copyTextWithFallback, isSafeMediaUrl } from '../../utils/inlineMarkdown';

export interface ExtractedTask {
  docId: string;
  docTitle: string;
  blockId: string;
  apiBlockId?: string;
  taskKey?: string;
  blockIndex: number;
  content: string;
  status?: UnifiedTaskStatus;
  checked: boolean;
  canceled?: boolean;
  schedule?: string;
  scheduledIso?: string;
  dueDate?: string;
  dueIso?: string;
  reminder?: string;
  reminderAt?: number;
  category?: string;
  flag?: boolean;
  notes?: string;
  sourceDocId?: string;
  updatedAt: number;
  folderName?: string;
  isStandaloneTask?: boolean;
}

interface TasksHubProps {
  docMeta: Record<string, DocSummary>;
  onSelectDoc: (docId: string) => void;
  onSaveDoc: (doc: Document) => void | Promise<void>;
  onNewDoc: (folderId?: string) => void;
  onQuickCreateDoc?: (
    title: string,
    folderId?: string,
    parentDocId?: string,
    isSubDoc?: boolean
  ) => Promise<Document>;
}

type TaskTab = 'inbox' | 'today' | 'upcoming' | 'all';

const SCHEDULE_OPTIONS = ['今天', '明天', '星期四', '下週一'];
const CATEGORY_OPTIONS = ['收件匣', '工作專案', '個人待辦'];

/**
 * 智慧解析文字備註為結構化 Rich Blocks (支援程式碼塊、圖片、數學公式、附件、卡片、子頁面、表格、待辦)
 */
export function parseNotesToBlocks(notes?: string): Block[] {
  if (!notes || !notes.trim()) return [];
  const blocks: Block[] = [];
  const lines = notes.split('\n');
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const line = rawLine.trim();

    // 1. 程式碼區塊 (```lang ... ```)
    if (line.startsWith('```')) {
      const langMatch = line.match(/^```([a-zA-Z0-9_-]*)/);
      const lang = langMatch && langMatch[1] ? langMatch[1] : 'typescript';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // 跳過結尾 ```
      blocks.push({
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: lang.toLowerCase() === 'mermaid' ? 'mermaid' : 'code',
        content: codeLines.join('\n'),
        meta: { language: lang || 'typescript' },
      });
      continue;
    }

    // 2. 圖片 (![alt](url))
    const imgMatch = line.match(/^!\[(.*?)\]\((https?:\/\/[^\s)]+)\)/);
    if (imgMatch) {
      blocks.push({
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'image',
        content: imgMatch[2],
        meta: { alt: imgMatch[1] },
      });
      i++;
      continue;
    }

    // 3. 數學公式 ($$formula$$)
    if (line.startsWith('$$')) {
      let formula = line.replace(/^\$\$|\$\$$/g, '');
      if (!line.endsWith('$$') || line === '$$') {
        const mathLines: string[] = [];
        if (formula) mathLines.push(formula);
        i++;
        while (i < lines.length && !lines[i].trim().endsWith('$$')) {
          mathLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) {
          mathLines.push(lines[i].replace(/\$\$$/, ''));
          i++;
        }
        formula = mathLines.join('\n');
      } else {
        i++;
      }
      blocks.push({
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'math',
        content: formula,
      });
      continue;
    }

    // 4. 附件 (📎 [附件] filename)
    const attachMatch = line.match(/^📎\s*\[附件\]\s*(.+)/);
    if (attachMatch) {
      blocks.push({
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'attachment',
        content: '',
        meta: { fileName: attachMatch[1].trim(), fileSize: '1.2 MB' },
      });
      i++;
      continue;
    }

    // 5. 卡片 / 圖庫 (🗂️ [卡片區塊] ... 或 🖼️ [圖庫集合] ...)
    const cardMatch = line.match(/^(?:🗂️\s*\[卡片區塊\]|🖼️\s*\[圖庫集合\])\s*(.+)/);
    if (cardMatch) {
      blocks.push({
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'card',
        content: cardMatch[1].trim(),
        meta: { cardTheme: line.includes('圖庫集合') ? 'gradient' : 'glass' },
      });
      i++;
      continue;
    }

    // 6. 子頁面 (📄 [子頁面] ...)
    const pageMatch = line.match(/^📄\s*\[子頁面\]\s*(.+)/);
    if (pageMatch) {
      blocks.push({
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'page',
        content: pageMatch[1].trim(),
      });
      i++;
      continue;
    }

    // 7. 表格 (| col1 | col2 |)
    if (line.startsWith('|') && line.endsWith('|')) {
      const tableLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('|') && lines[i].trim().endsWith('|')) {
        tableLines.push(lines[i].trim());
        i++;
      }
      const headerLine = tableLines[0] || '';
      const headers = headerLine.split('|').filter(c => c.trim().length > 0).map(c => c.trim());
      const dataRows = tableLines.slice(2).map(r => r.split('|').filter(c => c.trim().length > 0).map(c => c.trim()));
      blocks.push({
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'table',
        content: '',
        meta: { tableHeaders: headers, tableRows: dataRows },
      });
      continue;
    }

    // 8. 待辦 (- [ ] ...)
    const todoMatch = line.match(/^-\s*\[([ xX])\]\s*(.+)/);
    if (todoMatch) {
      blocks.push({
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'todo',
        content: todoMatch[2].trim(),
        meta: { checked: todoMatch[1].toLowerCase() === 'x' },
      });
      i++;
      continue;
    }

    // 9. 一般文字段落
    if (line.length > 0) {
      blocks.push({
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'paragraph',
        content: rawLine,
      });
    }
    i++;
  }

  return blocks;
}

export function TasksHub({
  docMeta,
  onSelectDoc,
  onSaveDoc,
  onQuickCreateDoc,
}: TasksHubProps) {
  const [tasks, setTasks] = useState<ExtractedTask[]>([]);
  const [currentTab, setCurrentTab] = useState<TaskTab>('all');
  const [filterQuery, setFilterQuery] = useState('');
  const [quickAddTitle, setQuickAddTitle] = useState('');
  const [quickAddSchedule, setQuickAddSchedule] = useState('今天');
  const [newTaskText, setNewTaskText] = useState('');
  const [newTaskCategory, setNewTaskCategory] = useState<TaskCategoryId>('inbox');
  const [newTaskSchedule, setNewTaskSchedule] = useState('今天');
  const [newTaskFlag, setNewTaskFlag] = useState(false);
  const [showNewTaskModal, setShowNewTaskModal] = useState(false);
  const [createActionType, setCreateActionType] = useState<'create' | 'create_and_open'>('create_and_open');
  const [isCreatingTask, setIsCreatingTask] = useState(false);
  const [newTaskError, setNewTaskError] = useState<string | null>(null);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showInboxSectionMenu, setShowInboxSectionMenu] = useState(false);
  const [isBatchSelectMode, setIsBatchSelectMode] = useState(false);
  const [selectedTaskKeys, setSelectedTaskKeys] = useState<Set<string>>(new Set());
  const [isBatchDeleting, setIsBatchDeleting] = useState(false);
  const lastSelectedTaskIdxRef = useRef<number | null>(null);
  const [taskContextMenu, setTaskContextMenu] = useState<TaskContextMenuState | null>(null);
  const [showKanbanBoard, setShowKanbanBoard] = useState(false);
  const [draggedKanbanTask, setDraggedKanbanTask] = useState<ExtractedTask | null>(null);
  const [inlineScheduleEditor, setInlineScheduleEditor] = useState<{
    taskKey: string;
    task: ExtractedTask;
    scheduledIso: string;
    dueIso: string;
    reminderLocal: string;
  } | null>(null);
  const loadTasksSeqRef = useRef<number>(0);

  const getTaskUniqueKey = (t: ExtractedTask): string => `${t.docId}:${t.blockId}`;

  const isStandaloneTaskItem = (t: ExtractedTask): boolean => {
    if (t.isStandaloneTask !== undefined) return t.isStandaloneTask;
    const metaMap = workspaceMeta.value?.docMeta || docMeta;
    return t.blockId === '__doc__' || t.blockId.startsWith('task-doc-') || Boolean(metaMap[t.docId]?.isTask);
  };

  const getTaskApiBlockId = (t: ExtractedTask): string => {
    if (t.apiBlockId) return t.apiBlockId;
    return isStandaloneTaskItem(t) ? '__doc__' : t.blockId;
  };

  const handleJumpToSourceNote = (t: ExtractedTask) => {
    activeTaskInboxDocId.value = null;
    setShowMobileInboxList(false);
    setActiveDetailTask(null);
    requestJumpToBlock(t.docId, t.blockId);
    onSelectDoc(t.docId);
  };

  // 點擊一般筆記內嵌 todo 時導向宿主筆記編輯器並高亮對應 blockId，避免誤用任務畫布覆寫宿主筆記 blocks[0]
  const handleOpenTaskDetail = (t: ExtractedTask) => {
    if (!isStandaloneTaskItem(t)) {
      handleJumpToSourceNote(t);
      return;
    }
    sidebarCollapsed.value = true;
    setShowMobileInboxList(false);
    activeTaskInboxDocId.value = t.docId;
    setActiveDetailTask(t);
  };

  // 僅針對目標任務區塊更新狀態：獨立任務根任務僅更新 idx === 0，保留 blocks[1..N] 子步驟獨立狀態
  const shouldUpdateTaskBlock = (doc: Document, task: ExtractedTask, block: Block, idx: number): boolean => {
    if (block.id === task.blockId) return true;
    if (doc.isTask && (task.blockId === `task-doc-${doc.id}` || task.blockId === '__doc__')) {
      return idx === 0;
    }
    return false;
  };

  const getTaskKanbanColumn = (t: ExtractedTask): 'todo' | 'in_progress' | 'done' => {
    if (t.status === 'done' || t.checked) return 'done';
    if (t.status === 'in_progress') return 'in_progress';
    if (t.status === 'todo') return 'todo';
    if (t.flag || isTaskScheduledForToday(t.schedule, new Date(), t.scheduledIso)) return 'in_progress';
    return 'todo';
  };

  const mapUnifiedItemToExtracted = (
    item: UnifiedTaskItem,
    metaMap: Record<string, DocSummary>,
    cachedById: Map<string, Document>
  ): ExtractedTask => {
    const metaEntry = metaMap[item.docId];
    const cached = cachedById.get(item.docId);
    let notesContent = '';
    if (item.isStandalone && cached && cached.blocks && cached.blocks.length > 1) {
      notesContent = cached.blocks.slice(1).map((b) => b.content).join('\n');
    }
    const scheduledIso = isValidIsoDate(item.scheduledIso) ? item.scheduledIso.trim() : undefined;
    const dueIso = isValidIsoDate(item.dueIso) ? item.dueIso.trim() : undefined;
    const reminderAt = item.reminderAt && item.reminderAt > 0 ? item.reminderAt : undefined;
    const rawDocTitle = item.docTitle || metaEntry?.title || '';
    const displayDocTitle = item.isStandalone
      ? '任務收件匣'
      : (!rawDocTitle || rawDocTitle === '未命名筆記' ? '未命名頁面' : rawDocTitle);

    return {
      docId: item.docId,
      docTitle: displayDocTitle,
      blockId: item.isStandalone ? `task-doc-${item.docId}` : item.blockId,
      apiBlockId: item.isStandalone ? '__doc__' : item.blockId,
      taskKey: item.taskKey,
      blockIndex: 0,
      content: item.content || (item.isStandalone ? '新任務' : ''),
      status: item.status,
      checked: item.status === 'done',
      canceled: item.status === 'canceled',
      scheduledIso,
      dueIso,
      reminderAt,
      schedule: scheduledIso ? formatTaskScheduleLabel(scheduledIso) : undefined,
      dueDate: dueIso,
      reminder: reminderAt ? formatReminderAt(reminderAt) : undefined,
      category: getTaskCategoryLabel(item.category || metaEntry?.taskCategory),
      flag: !!item.flag,
      notes: notesContent,
      sourceDocId: item.sourceDocId,
      updatedAt: item.updatedAt || metaEntry?.updatedAt || Date.now(),
      isStandaloneTask: item.isStandalone,
    };
  };

  // 真實持久化看板狀態（呼叫 PATCH /tasks/:docId/:blockId，樂觀更新 + 失敗回滾提示）
  const handleChangeTaskStatus = async (
    t: ExtractedTask,
    targetCol: 'todo' | 'in_progress' | 'done'
  ) => {
    const prevTasks = tasks;
    const prevDetail = activeDetailTask;
    const nextChecked = targetCol === 'done';

    const applyStatus = (item: ExtractedTask): ExtractedTask =>
      item.blockId === t.blockId && item.docId === t.docId
        ? { ...item, status: targetCol, checked: nextChecked, canceled: false, updatedAt: Date.now() }
        : item;

    setTasks((prev) => prev.map(applyStatus));
    if (activeDetailTask && activeDetailTask.blockId === t.blockId && activeDetailTask.docId === t.docId) {
      setActiveDetailTask(applyStatus(activeDetailTask));
    }

    const wsId = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || 'ws-default';
    const apiBlockId = getTaskApiBlockId(t);

    if (token.value && typeof ApiService.patchWorkspaceTask === 'function') {
      try {
        const res = await ApiService.patchWorkspaceTask(wsId, t.docId, apiBlockId, {
          status: targetCol,
        });
        if (res?.doc) {
          await LocalDocStore.putDoc(res.doc).catch(() => {});
          syncTaskDocMetadata(res.doc);
        } else if (isStandaloneTaskItem(t) && workspaceMeta.value?.docMeta?.[t.docId]) {
          workspaceMeta.value = {
            ...workspaceMeta.value,
            docMeta: {
              ...workspaceMeta.value.docMeta,
              [t.docId]: {
                ...workspaceMeta.value.docMeta[t.docId],
                taskStatus: targetCol,
                taskChecked: nextChecked,
                taskCanceled: false,
              },
            },
          };
        }
        const statusLabel =
          targetCol === 'done' ? '已完成' : targetCol === 'in_progress' ? '進行中' : '待辦';
        toastMessage.value = { text: `已將任務移至「${statusLabel}」` };
        return;
      } catch (err: any) {
        // 真實 API 請求失敗時回滾樂觀更新，避免前端假狀態欺騙使用者
        setTasks(prevTasks);
        setActiveDetailTask(prevDetail);
        toastMessage.value = {
          text: `更新看板狀態失敗：${err?.message || '請稍後再試'}`,
        };
        return;
      }
    }

    // 無登入 token 或測試未提供 patch API 時，降級本地文件更新
    try {
      const doc = await LocalDocStore.getDoc(t.docId);
      if (doc) {
        const updatedBlocks = (doc.blocks || []).map((b, idx) => {
          if (shouldUpdateTaskBlock(doc, t, b, idx)) {
            return {
              ...b,
              meta: { ...(b.meta || {}), checked: nextChecked, canceled: false, taskStatus: targetCol },
            };
          }
          return b;
        });
        const updatedDoc: Document = {
          ...doc,
          taskChecked: doc.isTask ? nextChecked : doc.taskChecked,
          taskCanceled: doc.isTask ? false : doc.taskCanceled,
          taskStatus: doc.isTask ? targetCol : doc.taskStatus,
          blocks: updatedBlocks,
          updatedAt: Date.now(),
        };
        await LocalDocStore.putDoc(updatedDoc);
        syncTaskDocMetadata(updatedDoc);
        onSaveDoc(updatedDoc);
      }
    } catch {
      // 容錯靜默
    }
  };

  const handleKanbanDrop = (targetCol: 'todo' | 'in_progress' | 'done', taskToMove?: ExtractedTask | null) => {
    const t = taskToMove || draggedKanbanTask;
    setDraggedKanbanTask(null);
    if (!t) return;
    void handleChangeTaskStatus(t, targetCol);
  };

  // 折疊區塊狀態
  const [collapseSections, setCollapseSections] = useState({
    inbox: false,
    pinned: false,
    docTasks: false,
  });

  // 任務收件匣詳細編輯器狀態（行動端預設收合右側檢查器，避免滿版抽屜覆蓋任務畫面）
  const [activeDetailTask, setActiveDetailTask] = useState<ExtractedTask | null>(null);
  const [taskBlocks, setTaskBlocks] = useState<Block[]>([]);
  const activeDetailTaskRef = useRef<ExtractedTask | null>(null);
  activeDetailTaskRef.current = activeDetailTask;
  const taskBlocksRef = useRef<Block[]>([]);
  taskBlocksRef.current = taskBlocks;
  const [activeInsertTab, setActiveInsertTab] = useState<InspectorTab>('insert');
  const [showFormatPanel, setShowFormatPanel] = useState(() => viewportWidth.value >= 1280);
  const [showMobileInboxList, setShowMobileInboxList] = useState(false);
  const [inboxSidebarCollapsed, setInboxSidebarCollapsed] = useState(false);
  const [inboxSideView, setInboxSideView] = useState<'list' | 'todo' | 'attachment' | 'search'>('todo');
  const [inboxSideSearch, setInboxSideSearch] = useState('');

  // 當視窗縮放進入平板／行動端斷點時自動收合右側檢查器與收件匣抽屜，防止遮擋任務內容
  useEffect(() => {
    if (isTabletDown.value) {
      setShowFormatPanel(false);
      setShowMobileInboxList(false);
    }
  }, [isTabletDown.value]);

  // 與全域 AI 側欄雙向互斥：開啟 AI 助理時自動關閉視圖 A 右側檢查器
  useEffect(() => {
    if (showAISidebar.value) {
      setShowFormatPanel(false);
    }
  }, [showAISidebar.value]);

  const handleToggleFormatPanel = () => {
    setShowFormatPanel((prev) => {
      const next = !prev;
      if (next) {
        showAISidebar.value = false;
        if (isTabletDown.value) {
          setShowMobileInboxList(false);
        } else if (viewportWidth.value < 1280) {
          setInboxSidebarCollapsed(true);
        }
      }
      return next;
    });
  };

  const handleToggleInboxSidebar = () => {
    if (isTabletDown.value) {
      setShowMobileInboxList((prev) => {
        const next = !prev;
        if (next) {
          setShowFormatPanel(false);
          showAISidebar.value = false;
        }
        return next;
      });
      return;
    }
    setInboxSidebarCollapsed((prev) => {
      const nextCollapsed = !prev;
      if (!nextCollapsed && viewportWidth.value < 1280) {
        setShowFormatPanel(false);
      }
      return nextCollapsed;
    });
  };

  // 當切換選中的詳細任務時，載入或解析其結構化區塊（本地快取缺失時向後端拉取完整文檔）
  useEffect(() => {
    if (!activeDetailTask) {
      setTaskBlocks([]);
      return;
    }
    let isMounted = true;
    const loadDetailBlocks = async () => {
      try {
        let cached = await LocalDocStore.getDoc(activeDetailTask.docId);
        if (!cached && activeDetailTask.docId && activeDetailTask.docId !== 'doc-task-inbox') {
          try {
            const wsId = currentWorkspaceId.value || 'ws-default';
            const res = await ApiService.getDoc(wsId, activeDetailTask.docId);
            if (res?.document) {
              cached = res.document;
              await LocalDocStore.putDoc(cached).catch(() => {});
            }
          } catch {
            // 網路不可用時沿用備註降級解析
          }
        }
        if (cached && cached.isTask && cached.blocks && cached.blocks.length > 1) {
          const innerBlocks = cached.blocks.slice(1);
          if (isMounted) setTaskBlocks(innerBlocks);
          return;
        }
        if (cached && !cached.isTask) {
          if (isMounted) setTaskBlocks([]);
          return;
        }
      } catch {
        // ignore
      }
      if (activeDetailTask.notes) {
        const parsed = parseNotesToBlocks(activeDetailTask.notes);
        if (isMounted) setTaskBlocks(parsed);
      } else {
        if (isMounted) setTaskBlocks([]);
      }
    };
    loadDetailBlocks();
    return () => {
      isMounted = false;
    };
  }, [activeDetailTask?.docId, activeDetailTask?.blockId]);

  // 任務畫布跨區塊選取狀態 (Multi-block Selection & Dual-stage Command+A)
  const [taskSelectedBlockIndices, setTaskSelectedBlockIndices] = useState<Set<number>>(new Set());
  const taskDragStartIdxRef = useRef<number | null>(null);
  const taskIsDraggingBlocksRef = useRef<boolean>(false);

  // 全選任務詳細頁畫布所有區塊
  const handleSelectAllTaskBlocks = () => {
    window.getSelection()?.removeAllRanges();
    (document.activeElement as HTMLElement)?.blur();
    const allIndices = new Set(taskBlocks.map((_, i) => i));
    setTaskSelectedBlockIndices(allIndices);
    toastMessage.value = { text: `已全選任務畫布所有區塊 (${taskBlocks.length} 個區塊)` };
  };

  // 全域滑鼠釋放監聽 (任務畫布拖選)
  useEffect(() => {
    const handleTaskMouseUp = () => {
      taskDragStartIdxRef.current = null;
      setTimeout(() => {
        taskIsDraggingBlocksRef.current = false;
      }, 50);
    };
    window.addEventListener('mouseup', handleTaskMouseUp);
    return () => window.removeEventListener('mouseup', handleTaskMouseUp);
  }, []);

  // 任務詳細頁跨區塊選取狀態下的鍵盤事件監聽 (刪除、複製、剪下、取消選取、打字覆蓋、Shift+方向鍵)
  useEffect(() => {
    const handleTaskGlobalKeyDown = (e: KeyboardEvent) => {
      if (taskSelectedBlockIndices.size === 0 || !activeDetailTask) return;
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.closest('.nui-kanban-block, .nraft-table-delete-overlay'))
      ) {
        return;
      }

      // 1. Backspace / Delete：一鍵刪除所有選中的任務區塊
      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        e.stopPropagation();

        const remainingBlocks = taskBlocks.filter((_, idx) => !taskSelectedBlockIndices.has(idx));
        setTaskBlocks(remainingBlocks);
        setTaskSelectedBlockIndices(new Set());
        saveTaskBlocksToDoc(activeDetailTask, remainingBlocks);
        toastMessage.value = { text: '已刪除選取的任務區塊' };
        return;
      }

      // 2. Command + C / Ctrl + C：複製選取的任務區塊
      if ((e.metaKey || e.ctrlKey) && (e.key === 'c' || e.key === 'C')) {
        e.preventDefault();
        e.stopPropagation();
        const selectedBlocks = taskBlocks.filter((_, idx) => taskSelectedBlockIndices.has(idx));
        const selectedText = formatBlocksForClipboard(selectedBlocks);
        void copyTextWithFallback(selectedText);
        toastMessage.value = { text: `已複製 ${taskSelectedBlockIndices.size} 個任務區塊內容` };
        return;
      }

      // 3. Command + X / Ctrl + X：剪下選取的任務區塊
      if ((e.metaKey || e.ctrlKey) && (e.key === 'x' || e.key === 'X')) {
        e.preventDefault();
        e.stopPropagation();
        const selectedBlocks = taskBlocks.filter((_, idx) => taskSelectedBlockIndices.has(idx));
        const selectedText = formatBlocksForClipboard(selectedBlocks);
        void copyTextWithFallback(selectedText);

        const remainingBlocks = taskBlocks.filter((_, idx) => !taskSelectedBlockIndices.has(idx));
        setTaskBlocks(remainingBlocks);
        setTaskSelectedBlockIndices(new Set());
        saveTaskBlocksToDoc(activeDetailTask, remainingBlocks);
        toastMessage.value = { text: `已剪下 ${taskSelectedBlockIndices.size} 個任務區塊` };
        return;
      }

      // 4. Shift + ArrowDown / ArrowUp：擴展多選
      if (e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        e.stopPropagation();
        const currentArr = Array.from(taskSelectedBlockIndices).sort((a, b) => a - b);
        const minIdx = currentArr[0];
        const maxIdx = currentArr[currentArr.length - 1];
        const newSet = new Set(taskSelectedBlockIndices);
        if (e.key === 'ArrowDown' && maxIdx + 1 < taskBlocks.length) {
          newSet.add(maxIdx + 1);
        } else if (e.key === 'ArrowUp' && minIdx - 1 >= 0) {
          newSet.add(minIdx - 1);
        }
        setTaskSelectedBlockIndices(newSet);
        return;
      }

      // 5. Escape / 方向鍵：取消選取
      if (
        e.key === 'Escape' ||
        (!e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight'))
      ) {
        setTaskSelectedBlockIndices(new Set());
        return;
      }

      // 6. 打字覆蓋 (Type-to-overwrite)
      if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        const currentArr = Array.from(taskSelectedBlockIndices).sort((a, b) => a - b);
        const replaceIdx = currentArr[0] ?? 0;

        const newBlock: Block = {
          id: 'blk-' + Math.random().toString(36).substring(2, 9),
          type: 'paragraph',
          content: e.key,
        };

        const remaining = taskBlocks.filter((_, idx) => !taskSelectedBlockIndices.has(idx));
        remaining.splice(replaceIdx, 0, newBlock);

        setTaskBlocks(remaining);
        setTaskSelectedBlockIndices(new Set());
        saveTaskBlocksToDoc(activeDetailTask, remaining);
        return;
      }
    };

    window.addEventListener('keydown', handleTaskGlobalKeyDown, true);
    return () => window.removeEventListener('keydown', handleTaskGlobalKeyDown, true);
  }, [taskSelectedBlockIndices, taskBlocks, activeDetailTask]);

  // 任務畫布專屬樣式狀態 (與右側 InspectorPanel 格式/樣式分頁連動)
  const [taskCanvasStyle, setTaskCanvasStyle] = useState<{
    docBg?: string;
    docTextColor?: string;
    docCover?: string;
    docFont?: 'System' | 'Serif' | 'Mono' | 'Rounded';
    dividerStyle?: 'line' | 'pattern' | 'wave';
    themePreset?: string;
    fullWidth?: boolean;
    decoration?: 'focus' | 'block' | 'none';
    textAlign?: 'left' | 'center' | 'right' | 'justify';
  }>({
    docFont: 'System',
    dividerStyle: 'line',
    themePreset: 'Original',
    fullWidth: false,
    decoration: 'none',
    textAlign: 'left',
  });

  const activeMetaMap: Record<string, DocSummary> = workspaceMeta.value?.docMeta || docMeta;
  const docsList: DocSummary[] = Object.values(activeMetaMap).filter((d) => !d.deletedAt || d.deletedAt === 0);

  // 優先透過後端統一任務引擎查詢全工作區「獨立任務 + 所有筆記內嵌 todo」；失敗或離線時平滑降級至本地快取
  const loadAllTasks = async () => {
    const seq = ++loadTasksSeqRef.current;
    const latestMetaMap: Record<string, DocSummary> = workspaceMeta.value?.docMeta || docMeta;
    const latestDocsList: DocSummary[] = Object.values(latestMetaMap).filter((d) => !d.deletedAt || d.deletedAt === 0);
    const wsId = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || 'ws-default';
    const cachedDocs = await Promise.all(
      latestDocsList.map((d) => LocalDocStore.getDoc(d.id).catch(() => undefined))
    );
    if (seq !== loadTasksSeqRef.current) return;
    const cachedById = new Map<string, Document>();
    cachedDocs.forEach((doc, idx) => {
      if (doc) cachedById.set(latestDocsList[idx].id, doc);
    });

    let result: ExtractedTask[] | null = null;

    if (token.value && typeof ApiService.getWorkspaceTasks === 'function') {
      try {
        const unified = await ApiService.getWorkspaceTasks(wsId, {
          view: 'all',
          includeDone: true,
          today: toLocalIsoDate(),
        });
        if (seq !== loadTasksSeqRef.current) return;
        if (unified && Array.isArray(unified.tasks)) {
          result = unified.tasks.map((item) =>
            mapUnifiedItemToExtracted(item, latestMetaMap, cachedById)
          );
        }
      } catch {
        // API 不可用或測試環境未 mock getWorkspaceTasks 時平滑降級回本地計算
      }
    }

    if (!result) {
      result = [];
      const seenDocIds = new Set<string>();

      // 1. 降級讀取標記為 isTask 的獨立任務文件
      for (const d of latestDocsList) {
        if (d.isTask) {
          seenDocIds.add(d.id);
          const { scheduledIso, dueIso } = resolveTaskIsoDates(d);
          const scheduleLabel = scheduledIso
            ? formatTaskScheduleLabel(scheduledIso, d.taskSchedule)
            : d.taskSchedule
            ? d.taskSchedule.trim()
            : '';
          let notesContent = '';
          const cached = cachedById.get(d.id);
          if (cached && cached.blocks && cached.blocks.length > 1) {
            notesContent = cached.blocks.slice(1).map((b) => b.content).join('\n');
          }
          const resolvedStatus: UnifiedTaskStatus | undefined =
            d.taskStatus ||
            (d.taskCanceled ? 'canceled' : d.taskChecked ? 'done' : undefined);
          const reminderAt = d.taskReminderAt && d.taskReminderAt > 0 ? d.taskReminderAt : undefined;
          result.push({
            docId: d.id,
            docTitle: '任務收件匣',
            blockId: `task-doc-${d.id}`,
            apiBlockId: '__doc__',
            blockIndex: 0,
            content: d.title || '新任務',
            status: resolvedStatus,
            checked: resolvedStatus === 'done' || !!d.taskChecked,
            canceled: resolvedStatus === 'canceled' || !!d.taskCanceled,
            schedule: scheduleLabel || undefined,
            scheduledIso,
            dueDate: dueIso || d.taskDueDate,
            dueIso,
            reminder: reminderAt ? formatReminderAt(reminderAt) : d.taskReminder,
            reminderAt,
            category: getTaskCategoryLabel(d.taskCategory),
            flag: !!d.taskFlag,
            notes: notesContent,
            sourceDocId: d.sourceDocId,
            updatedAt: d.updatedAt,
            isStandaloneTask: true,
          });
        }
      }

      // 2. 降級掃描一般筆記內的 todo 區塊
      for (const d of latestDocsList) {
        if (seenDocIds.has(d.id)) continue;
        const cached = cachedById.get(d.id);
        if (cached && cached.blocks) {
          cached.blocks.forEach((blk, idx) => {
            if (blk.type === 'todo') {
              const meta = blk.meta || {};
              const { scheduledIso, dueIso } = resolveTaskIsoDates({
                scheduledIso: meta.taskScheduledIso ?? meta.scheduledIso,
                dueIso: meta.taskDueIso ?? meta.dueIso,
                schedule: meta.schedule,
                dueDate: meta.dueDate,
              });
              const resolvedStatus: UnifiedTaskStatus | undefined =
                meta.taskStatus ||
                (meta.canceled ? 'canceled' : meta.checked ? 'done' : undefined);
              const rawRemAt = meta.taskReminderAt ?? meta.reminderAt;
              const reminderAt = rawRemAt && rawRemAt > 0 ? rawRemAt : undefined;
              result!.push({
                docId: d.id,
                docTitle: (!d.title || d.title === '未命名筆記') ? '未命名頁面' : d.title,
                blockId: blk.id,
                apiBlockId: blk.id,
                blockIndex: idx,
                content: blk.content,
                status: resolvedStatus,
                checked: resolvedStatus === 'done' || !!meta.checked,
                canceled: resolvedStatus === 'canceled' || !!meta.canceled,
                schedule: scheduledIso
                  ? formatTaskScheduleLabel(scheduledIso, meta.schedule)
                  : meta.schedule,
                scheduledIso,
                dueDate: dueIso || meta.dueDate,
                dueIso,
                reminder: reminderAt ? formatReminderAt(reminderAt) : meta.reminder,
                reminderAt,
                category: meta.category || '收件匣',
                flag: !!meta.flag,
                updatedAt: cached.updatedAt,
                isStandaloneTask: false,
              });
            }
          });
        }
      }
    }

    result.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    setTasks(result);

    // 若是從月曆點擊任務跳轉過來 (activeTaskInboxDocId.value)，直接進入該任務的「任務收件匣」詳細頁
    if (activeTaskInboxDocId.value) {
      const targetId = activeTaskInboxDocId.value;
      const found = result.find((t) => t.docId === targetId || t.blockId === targetId);
      if (found) {
        if (isStandaloneTaskItem(found)) {
          setActiveDetailTask(found);
        }
      } else {
        const dMeta = latestMetaMap[targetId];
        if (dMeta && dMeta.isTask) {
          const { scheduledIso, dueIso } = resolveTaskIsoDates(dMeta);
          setActiveDetailTask({
            docId: dMeta.id,
            docTitle: '任務收件匣',
            blockId: `task-doc-${dMeta.id}`,
            apiBlockId: '__doc__',
            blockIndex: 0,
            content: dMeta.title || '新任務',
            status: dMeta.taskStatus,
            checked: !!dMeta.taskChecked,
            canceled: !!dMeta.taskCanceled,
            schedule: dMeta.taskSchedule?.trim() || buildTodayScheduleString(),
            scheduledIso,
            dueDate: dMeta.taskDueDate,
            dueIso,
            reminder: dMeta.taskReminder,
            reminderAt: dMeta.taskReminderAt,
            category: getTaskCategoryLabel(dMeta.taskCategory),
            flag: !!dMeta.taskFlag,
            updatedAt: dMeta.updatedAt,
            isStandaloneTask: true,
          });
        } else {
          const directDoc =
            cachedById.get(targetId) || (await LocalDocStore.getDoc(targetId).catch(() => undefined));
          if (directDoc && directDoc.isTask) {
            const { scheduledIso, dueIso } = resolveTaskIsoDates(directDoc);
            setActiveDetailTask({
              docId: directDoc.id,
              docTitle: '任務收件匣',
              blockId: `task-doc-${directDoc.id}`,
              apiBlockId: '__doc__',
              blockIndex: 0,
              content: directDoc.title || '新任務',
              status: directDoc.taskStatus,
              checked: !!directDoc.taskChecked,
              canceled: !!directDoc.taskCanceled,
              schedule: directDoc.taskSchedule?.trim() || buildTodayScheduleString(),
              scheduledIso,
              dueDate: directDoc.taskDueDate,
              dueIso,
              reminder: directDoc.taskReminder,
              reminderAt: directDoc.taskReminderAt,
              category: getTaskCategoryLabel(directDoc.taskCategory),
              flag: !!directDoc.taskFlag,
              updatedAt: directDoc.updatedAt,
              isStandaloneTask: true,
            });
          }
        }
      }
    }
  };

  useEffect(() => {
    void loadAllTasks();
  }, [docsList.length, activeTaskInboxDocId.value, tasksRefreshTrigger.value, currentWorkspaceId.value]);

  const isServerHttpError = (err: unknown): boolean =>
    typeof (err as any)?.status === 'number' && (err as any).status >= 400;

  // 共用精準局部更新：優先透過 PATCH /tasks/:docId/:blockId 回寫（不覆蓋宿主筆記其他區塊），
  // 遇到伺服器明確 HTTP 4xx/5xx 拒絕（例如 403 Forbidden）絕不吞錯或假裝成功；僅無 HTTP status 之離線／未 mock 異常才降級本地
  const patchTaskViaApiOrLocal = async (
    task: ExtractedTask,
    apiPatch: {
      status?: UnifiedTaskStatus;
      scheduledIso?: string;
      dueIso?: string;
      reminderAt?: number;
      flag?: boolean;
      category?: string;
      content?: string;
    },
    localTaskPatch: Partial<ExtractedTask>,
    localDocUpdater: (doc: Document) => Document
  ): Promise<boolean> => {
    const wsId = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || 'ws-default';
    const apiBlockId = getTaskApiBlockId(task);

    let patchedRemotely = false;
    if (token.value && typeof ApiService.patchWorkspaceTask === 'function') {
      try {
        const res = await ApiService.patchWorkspaceTask(wsId, task.docId, apiBlockId, apiPatch);
        if (res?.doc) {
          await LocalDocStore.putDoc(res.doc).catch(() => {});
          syncTaskDocMetadata(res.doc);
        }
        patchedRemotely = true;
      } catch (err) {
        if (isServerHttpError(err)) {
          throw err;
        }
        // 無 HTTP status（離線或測試未 mock patchWorkspaceTask）才走本地降級
      }
    }

    if (!patchedRemotely) {
      const doc = await LocalDocStore.getDoc(task.docId).catch(() => undefined);
      if (!doc) {
        throw new Error('找不到本地文件快取，無法更新任務');
      }
      const updatedDoc = localDocUpdater(doc);
      await LocalDocStore.putDoc(updatedDoc);
      syncTaskDocMetadata(updatedDoc);
      onSaveDoc(updatedDoc);
    }

    const applyUpdate = (t: ExtractedTask): ExtractedTask =>
      t.blockId === task.blockId && t.docId === task.docId
        ? { ...t, ...localTaskPatch, updatedAt: Date.now() }
        : t;

    setTasks((prev) => prev.map(applyUpdate));
    if (activeDetailTask && activeDetailTask.blockId === task.blockId && activeDetailTask.docId === task.docId) {
      setActiveDetailTask(applyUpdate(activeDetailTask));
    }
    return patchedRemotely;
  };

  // 切換任務勾選狀態
  const handleToggleTask = async (task: ExtractedTask) => {
    const nextChecked = !task.checked;
    const nextStatus: UnifiedTaskStatus = nextChecked ? 'done' : 'todo';
    try {
      await patchTaskViaApiOrLocal(
        task,
        { status: nextStatus },
        { checked: nextChecked, status: nextStatus, canceled: false },
        (doc) => ({
          ...doc,
          taskChecked: doc.isTask ? nextChecked : doc.taskChecked,
          taskStatus: doc.isTask ? nextStatus : doc.taskStatus,
          taskCanceled: doc.isTask ? false : doc.taskCanceled,
          blocks: (doc.blocks || []).map((b, idx) =>
            shouldUpdateTaskBlock(doc, task, b, idx)
              ? { ...b, meta: { ...(b.meta || {}), checked: nextChecked, taskStatus: nextStatus, canceled: false } }
              : b
          ),
          updatedAt: Date.now(),
        })
      );

      toastMessage.value = {
        text: nextChecked ? '任務已標記為完成' : '已將任務重設為進行中',
      };
    } catch (err: any) {
      console.error('更新任務失敗:', err);
      toastMessage.value = {
        text: `更新任務失敗：${err?.message || '權限不足或伺服器異常'}`,
      };
    }
  };

  // 開啟任務右鍵選單 (相應使用者的右鍵點擊或 ••• 選單)
  const handleTaskContextMenu = (e: MouseEvent, task: ExtractedTask) => {
    e.preventDefault();
    e.stopPropagation();
    setTaskContextMenu({
      x: e.clientX,
      y: e.clientY,
      task,
    });
  };

  // 統一精準更新 ISO 排程、截止日與提醒時間（雙寫 ISO + 中文顯示標籤）
  const handleUpdateTaskIsoSchedule = async (
    task: ExtractedTask,
    updates: {
      scheduledIso?: string;
      dueIso?: string;
      reminderAt?: number;
    }
  ) => {
    const apiPatch: { scheduledIso?: string; dueIso?: string; reminderAt?: number } = {};
    const localPatch: Partial<ExtractedTask> = {};

    if (updates.scheduledIso !== undefined) {
      const cleanIso = isValidIsoDate(updates.scheduledIso) ? updates.scheduledIso.trim() : '';
      apiPatch.scheduledIso = cleanIso;
      localPatch.scheduledIso = cleanIso || undefined;
      localPatch.schedule = cleanIso ? formatTaskScheduleLabel(cleanIso) : undefined;
    }
    if (updates.dueIso !== undefined) {
      const cleanDue = isValidIsoDate(updates.dueIso) ? updates.dueIso.trim() : '';
      apiPatch.dueIso = cleanDue;
      localPatch.dueIso = cleanDue || undefined;
      localPatch.dueDate = cleanDue || undefined;
    }
    if (updates.reminderAt !== undefined) {
      const cleanTs = updates.reminderAt && updates.reminderAt > 0 ? updates.reminderAt : 0;
      apiPatch.reminderAt = cleanTs;
      localPatch.reminderAt = cleanTs > 0 ? cleanTs : undefined;
      localPatch.reminder = cleanTs > 0 ? formatReminderAt(cleanTs) : undefined;
    }

    try {
      await patchTaskViaApiOrLocal(task, apiPatch, localPatch, (doc) => {
        const nextScheduleLegacy =
          updates.scheduledIso !== undefined
            ? (localPatch.scheduledIso ? buildScheduleLabelFromIso(localPatch.scheduledIso) : undefined)
            : doc.taskSchedule;
        const nextDueLegacy =
          updates.dueIso !== undefined ? localPatch.dueIso : doc.taskDueDate;
        const nextReminderLegacy =
          updates.reminderAt !== undefined ? localPatch.reminder : doc.taskReminder;

        return {
          ...doc,
          taskScheduledIso:
            doc.isTask && updates.scheduledIso !== undefined
              ? localPatch.scheduledIso
              : doc.taskScheduledIso,
          taskSchedule: doc.isTask ? nextScheduleLegacy : doc.taskSchedule,
          taskDueIso:
            doc.isTask && updates.dueIso !== undefined ? localPatch.dueIso : doc.taskDueIso,
          taskDueDate: doc.isTask ? nextDueLegacy : doc.taskDueDate,
          taskReminderAt:
            doc.isTask && updates.reminderAt !== undefined
              ? (localPatch.reminderAt || 0)
              : doc.taskReminderAt,
          taskReminder: doc.isTask ? nextReminderLegacy : doc.taskReminder,
          blocks: (doc.blocks || []).map((b, idx) => {
            if (!shouldUpdateTaskBlock(doc, task, b, idx)) return b;
            const nextMeta = { ...(b.meta || {}) };
            if (updates.scheduledIso !== undefined) {
              nextMeta.scheduledIso = localPatch.scheduledIso;
              nextMeta.schedule = localPatch.scheduledIso
                ? buildScheduleLabelFromIso(localPatch.scheduledIso)
                : undefined;
            }
            if (updates.dueIso !== undefined) {
              nextMeta.dueIso = localPatch.dueIso;
              nextMeta.dueDate = localPatch.dueIso;
            }
            if (updates.reminderAt !== undefined) {
              nextMeta.reminderAt = localPatch.reminderAt || 0;
              nextMeta.reminder = localPatch.reminder;
            }
            return { ...b, meta: nextMeta };
          }),
          updatedAt: Date.now(),
        };
      });

      toastMessage.value = { text: '已更新任務排程與提醒設定' };
    } catch (err: any) {
      console.error('更新任務排程與提醒失敗:', err);
      toastMessage.value = {
        text: `更新任務排程失敗：${err?.message || '請稍後再試'}`,
      };
    }
  };

  // 1. 變更排程 (今天、明天、本週末、下週一、清除) — 自動雙寫標準 ISO 與友善標籤
  const handleChangeTaskSchedule = async (task: ExtractedTask, newSchedule?: string) => {
    const resolvedIso = newSchedule ? resolveSchedulePresetToIso(newSchedule) : '';
    const displaySchedule = newSchedule
      ? resolvedIso
        ? formatTaskScheduleLabel(resolvedIso, newSchedule)
        : newSchedule
      : undefined;
    try {
      await patchTaskViaApiOrLocal(
        task,
        { scheduledIso: resolvedIso || '' },
        { schedule: displaySchedule, scheduledIso: resolvedIso || undefined },
        (doc) => ({
          ...doc,
          taskSchedule: doc.isTask ? (resolvedIso ? buildScheduleLabelFromIso(resolvedIso) : newSchedule) : doc.taskSchedule,
          taskScheduledIso: doc.isTask ? (resolvedIso || undefined) : doc.taskScheduledIso,
          blocks: (doc.blocks || []).map((b, idx) =>
            shouldUpdateTaskBlock(doc, task, b, idx)
              ? {
                  ...b,
                  meta: {
                    ...(b.meta || {}),
                    schedule: resolvedIso ? buildScheduleLabelFromIso(resolvedIso) : newSchedule,
                    scheduledIso: resolvedIso || undefined,
                  },
                }
              : b
          ),
          updatedAt: Date.now(),
        })
      );

      toastMessage.value = {
        text: displaySchedule ? `已更新任務排程為：${displaySchedule}` : '已移除任務排程',
      };
    } catch (err: any) {
      console.error('更新任務排程失敗:', err);
      toastMessage.value = {
        text: `更新任務排程失敗：${err?.message || '權限不足或伺服器異常'}`,
      };
    }
  };

  // 2. 變更截止日期 / 重要旗標 — 自動雙寫標準 ISO
  const handleChangeTaskDueDate = async (task: ExtractedTask, newDueDate?: string, newFlag?: boolean) => {
    const resolvedDueIso = newDueDate ? resolveSchedulePresetToIso(newDueDate) : '';
    const apiPatch: { dueIso?: string; flag?: boolean } = {};
    if (newDueDate !== task.dueDate) {
      apiPatch.dueIso = resolvedDueIso || '';
    }
    if (newFlag !== undefined) {
      apiPatch.flag = newFlag;
    }
    try {
      await patchTaskViaApiOrLocal(
        task,
        apiPatch,
        {
          dueDate: resolvedDueIso || newDueDate,
          dueIso: resolvedDueIso || undefined,
          flag: newFlag !== undefined ? newFlag : task.flag,
        },
        (doc) => ({
          ...doc,
          taskDueDate: doc.isTask ? (resolvedDueIso || newDueDate) : doc.taskDueDate,
          taskDueIso: doc.isTask ? (resolvedDueIso || undefined) : doc.taskDueIso,
          taskFlag: doc.isTask ? (newFlag !== undefined ? newFlag : doc.taskFlag) : doc.taskFlag,
          blocks: (doc.blocks || []).map((b, idx) =>
            shouldUpdateTaskBlock(doc, task, b, idx)
              ? {
                  ...b,
                  meta: {
                    ...(b.meta || {}),
                    dueDate: resolvedDueIso || newDueDate,
                    dueIso: resolvedDueIso || undefined,
                    flag: newFlag !== undefined ? newFlag : b.meta?.flag,
                  },
                }
              : b
          ),
          updatedAt: Date.now(),
        })
      );

      toastMessage.value = {
        text: newDueDate ? `已更新截止日期為：${resolvedDueIso || newDueDate}` : newFlag ? '已標記為重要任務' : '已更新截止日期設定',
      };
    } catch (err: any) {
      console.error('更新截止日期失敗:', err);
      toastMessage.value = {
        text: `更新截止日期失敗：${err?.message || '權限不足或伺服器異常'}`,
      };
    }
  };

  // 3. 變更提醒 — 同步轉換並寫入毫秒 timestamp reminderAt
  const handleChangeTaskReminder = async (task: ExtractedTask, newReminder?: string) => {
    const reminderTs = newReminder
      ? resolveReminderPresetToTimestamp(newReminder, task.scheduledIso || task.dueIso)
      : 0;
    try {
      await patchTaskViaApiOrLocal(
        task,
        { reminderAt: reminderTs },
        {
          reminder: newReminder ? formatReminderAt(reminderTs) || newReminder : undefined,
          reminderAt: reminderTs > 0 ? reminderTs : undefined,
        },
        (doc) => ({
          ...doc,
          taskReminder: doc.isTask ? newReminder : doc.taskReminder,
          taskReminderAt: doc.isTask ? reminderTs : doc.taskReminderAt,
          blocks: (doc.blocks || []).map((b, idx) =>
            shouldUpdateTaskBlock(doc, task, b, idx)
              ? { ...b, meta: { ...(b.meta || {}), reminder: newReminder, reminderAt: reminderTs } }
              : b
          ),
          updatedAt: Date.now(),
        })
      );

      toastMessage.value = {
        text: newReminder ? `已設定提醒：${newReminder}` : '已取消提醒',
      };
    } catch (err: any) {
      console.error('更新提醒失敗:', err);
      toastMessage.value = {
        text: `更新提醒失敗：${err?.message || '權限不足或伺服器異常'}`,
      };
    }
  };

  // 4. 標記為已取消 / 恢復任務
  const handleToggleCancelTask = async (task: ExtractedTask) => {
    const nextCanceled = !task.canceled;
    const nextStatus: UnifiedTaskStatus = nextCanceled ? 'canceled' : task.checked ? 'done' : 'todo';
    try {
      await patchTaskViaApiOrLocal(
        task,
        { status: nextStatus },
        { canceled: nextCanceled, status: nextStatus },
        (doc) => ({
          ...doc,
          taskCanceled: doc.isTask ? nextCanceled : doc.taskCanceled,
          taskStatus: doc.isTask ? nextStatus : doc.taskStatus,
          blocks: (doc.blocks || []).map((b, idx) =>
            shouldUpdateTaskBlock(doc, task, b, idx)
              ? { ...b, meta: { ...(b.meta || {}), canceled: nextCanceled, taskStatus: nextStatus } }
              : b
          ),
          updatedAt: Date.now(),
        })
      );

      toastMessage.value = {
        text: nextCanceled ? '已標記任務為取消' : '已恢復任務為進行中',
      };
    } catch (err: any) {
      console.error('更新任務取消狀態失敗:', err);
      toastMessage.value = {
        text: `更新任務狀態失敗：${err?.message || '權限不足或伺服器異常'}`,
      };
    }
  };

  // 5. 移動分類 (收件匣、工作專案、個人待辦) 或移動至指定資料夾
  const handleMoveTaskCategory = async (task: ExtractedTask, category: string, folderId?: string) => {
    try {
      const wsId = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || 'ws-default';
      if (folderId !== undefined) {
        const normalizedFolder = normalizeFolderId(folderId);
        const res = await ApiService.moveDoc(wsId, task.docId, wsId, normalizedFolder);
        await applyLocalDocMove({
          docId: task.docId,
          sourceWorkspaceId: wsId,
          targetWorkspaceId: wsId,
          targetFolderId: normalizedFolder,
          movedDoc: res?.document || null,
          movedSubDocIds: res?.movedSubDocIds,
        });
        setTasks((prev) =>
          prev.map((t) =>
            t.docId === task.docId ? { ...t, folderName: category } : t
          )
        );
        toastMessage.value = { text: `已將任務移動至資料夾【${category}】` };
        return;
      }

      const categoryId: TaskCategoryId =
        category === '工作專案' || category === 'work'
          ? 'work'
          : category === '個人待辦' || category === 'personal'
          ? 'personal'
          : 'inbox';
      const categoryLabel = getTaskCategoryLabel(categoryId);

      const doc = await LocalDocStore.getDoc(task.docId);
      if (doc) {
        const updatedBlocks = (doc.blocks || []).map((b, idx) => {
          if (shouldUpdateTaskBlock(doc, task, b, idx)) {
            return {
              ...b,
              meta: { ...(b.meta || {}), category: categoryLabel },
            };
          }
          return b;
        });
        const updatedDoc: Document = {
          ...doc,
          taskCategory: doc.isTask ? categoryId : doc.taskCategory,
          blocks: updatedBlocks,
          updatedAt: Date.now(),
        };
        await LocalDocStore.putDoc(updatedDoc);
        syncTaskDocMetadata(updatedDoc);
        onSaveDoc(updatedDoc);
      }

      setTasks((prev) =>
        prev.map((t) =>
          t.blockId === task.blockId && t.docId === task.docId
            ? { ...t, category: categoryLabel }
            : t
        )
      );
      if (activeDetailTask && activeDetailTask.blockId === task.blockId && activeDetailTask.docId === task.docId) {
        setActiveDetailTask({ ...activeDetailTask, category: categoryLabel });
      }

      toastMessage.value = { text: `已將任務移動至【${categoryLabel}】` };
    } catch (err: any) {
      console.error('移動任務失敗:', err);
      toastMessage.value = { text: `移動任務失敗：${err?.message || '請稍後再試'}` };
    }
  };

  // 6. 刪除任務
  const handleDeleteTask = async (task: ExtractedTask) => {
    try {
      let doc = await LocalDocStore.getDoc(task.docId).catch(() => undefined);
      const wsId = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || 'ws-default';
      let isStandaloneTask =
        !!doc?.isTask ||
        task.isStandaloneTask === true ||
        task.blockId === '__doc__' ||
        task.blockId.startsWith('task-doc-') ||
        !!workspaceMeta.value?.docMeta?.[task.docId]?.isTask;

      // 刪除一般筆記內嵌待辦時，若本地無快取則強制從後端拉取完整文檔，絕不靜默跳過卻誤報成功
      if (!isStandaloneTask && (!doc || !Array.isArray(doc.blocks))) {
        const res = await ApiService.getDoc(wsId, task.docId);
        if (!res?.document || !Array.isArray(res.document.blocks)) {
          throw new Error('無法取得原始筆記內容，刪除任務已中止');
        }
        doc = res.document;
        if (doc.isTask) {
          isStandaloneTask = true;
        }
      }

      if (isStandaloneTask) {
        // 獨立任務文件：全域軟刪除並同步垃圾桶計數、清理快取與已開啟分頁
        const subIdsToClean = new Set<string>();
        if (doc?.blocks) {
          for (const b of doc.blocks) {
            if ((b.type === 'card' || b.type === 'page' || b.type === 'todo') && b.meta?.subDocId) {
              subIdsToClean.add(b.meta.subDocId);
            }
          }
        }
        if (workspaceMeta.value?.docMeta) {
          for (const [id, s] of Object.entries(workspaceMeta.value.docMeta)) {
            if (s.parentDocId === task.docId) subIdsToClean.add(id);
          }
        }
        const allDeletedIds = new Set<string>([task.docId, ...subIdsToClean]);
        const res = await ApiService.deleteDoc(wsId, task.docId);
        if (res && Array.isArray((res as any).deletedSubDocIds)) {
          for (const sid of (res as any).deletedSubDocIds) {
            if (sid) allDeletedIds.add(sid);
          }
        }

        await Promise.allSettled(Array.from(allDeletedIds).map((id) => LocalDocStore.deleteDoc(id)));
        removeSharedDocs(allDeletedIds);

        if (currentDoc.value && allDeletedIds.has(currentDoc.value.id)) {
          currentDoc.value = null;
        }
        const nextTabs = openTabs.value.filter((tab) => !tab.docId || !allDeletedIds.has(tab.docId));
        if (nextTabs.length !== openTabs.value.length) {
          openTabs.value = nextTabs;
          if (!nextTabs.some((t) => t.id === activeTabId.value)) {
            const fallbackTab = nextTabs.find((t) => t.type === 'all') || nextTabs[0];
            if (fallbackTab) activeTabId.value = fallbackTab.id;
          }
        }

        if (workspaceMeta.value) {
          const nowSec = Math.floor(Date.now() / 1000);
          const nextMeta = { ...workspaceMeta.value.docMeta };
          for (const id of allDeletedIds) {
            if (nextMeta[id]) {
              nextMeta[id] = {
                ...nextMeta[id],
                deletedAt: nowSec,
                isPublic: false,
              };
            }
          }
          workspaceMeta.value = {
            ...workspaceMeta.value,
            docMeta: nextMeta,
          };
        }
      } else {
        if (!doc || !Array.isArray(doc.blocks)) {
          throw new Error('無法取得原始筆記內容，刪除任務已中止');
        }
        // 一般筆記內的 todo 區塊：移除該 block，必須完成持久化後才更新 UI
        const remainingBlocks = doc.blocks.filter((b) => b.id !== task.blockId);
        const updatedDoc: Document = {
          ...doc,
          blocks: remainingBlocks,
          updatedAt: Date.now(),
        };
        await Promise.resolve(onSaveDoc(updatedDoc));
        await LocalDocStore.putDoc(updatedDoc);
        syncTaskDocMetadata(updatedDoc);
      }

      // 若刪除命中正在檢視的詳細畫布任務，立即關閉避免輸入導致已刪任務復活
      if (
        activeDetailTask &&
        activeDetailTask.docId === task.docId &&
        (isStandaloneTask || activeDetailTask.blockId === task.blockId)
      ) {
        setActiveDetailTask(null);
        activeTaskInboxDocId.value = null;
        setTaskBlocks([]);
        setShowMobileInboxList(false);
      }

      setTasks((prev) => prev.filter((t) => !(t.blockId === task.blockId && t.docId === task.docId)));
      setSelectedTaskKeys((prev) => {
        const next = new Set(prev);
        next.delete(getTaskUniqueKey(task));
        return next;
      });
      tasksRefreshTrigger.value++;
      toastMessage.value = { text: `已成功刪除任務：「${task.content}」` };
    } catch (err: any) {
      console.error('刪除任務失敗:', err);
      toastMessage.value = { text: `刪除任務失敗：${err?.message || '請稍後再試'}` };
    }
  };

  // 7. 批量選取與批量刪除任務 (支援獨立任務文件全域刪除 + 同篇筆記內多個 todo 區塊聚合刪除)
  const handleToggleSelectTask = (
    task: ExtractedTask,
    indexInList: number,
    listTasks: ExtractedTask[],
    shiftKey = false
  ) => {
    const key = getTaskUniqueKey(task);
    const next = new Set(selectedTaskKeys);

    if (shiftKey && lastSelectedTaskIdxRef.current !== null && lastSelectedTaskIdxRef.current >= 0) {
      const start = Math.min(lastSelectedTaskIdxRef.current, indexInList);
      const end = Math.max(lastSelectedTaskIdxRef.current, indexInList);
      for (let i = start; i <= end; i++) {
        if (listTasks[i]) {
          next.add(getTaskUniqueKey(listTasks[i]));
        }
      }
    } else {
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      lastSelectedTaskIdxRef.current = indexInList;
    }

    setSelectedTaskKeys(next);
    if (next.size > 0 && !isBatchSelectMode) {
      setIsBatchSelectMode(true);
    }
  };

  const handleSelectAllTasksInList = (listTasks: ExtractedTask[]) => {
    if (listTasks.length === 0) return;
    const allSelected = listTasks.every((t) => selectedTaskKeys.has(getTaskUniqueKey(t)));
    const next = new Set(selectedTaskKeys);
    if (allSelected) {
      listTasks.forEach((t) => next.delete(getTaskUniqueKey(t)));
      setSelectedTaskKeys(next);
    } else {
      listTasks.forEach((t) => next.add(getTaskUniqueKey(t)));
      setSelectedTaskKeys(next);
      setIsBatchSelectMode(true);
    }
  };

  const handleInvertSelectTasksInList = (listTasks: ExtractedTask[]) => {
    if (listTasks.length === 0) return;
    const next = new Set(selectedTaskKeys);
    for (const t of listTasks) {
      const key = getTaskUniqueKey(t);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
    }
    setSelectedTaskKeys(next);
    setIsBatchSelectMode(true);
  };

  const handleBatchDeleteTasks = async (targetTasks: ExtractedTask[]) => {
    if (targetTasks.length === 0 || isBatchDeleting) return;
    setIsBatchDeleting(true);
    const wsId = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || 'ws-default';
    const currentMetaSnapshot = workspaceMeta.value;
    const docMetaMap = currentMetaSnapshot?.docMeta || {};

    let optimisticApplied = false;
    const prevTasks = tasks;
    const prevSelectedKeys = selectedTaskKeys;
    const prevBatchMode = isBatchSelectMode;
    const prevOpenTabs = openTabs.value;
    const prevCurrentDoc = currentDoc.value;
    const prevDocsToRestore: Document[] = [];

    try {
      // 1. 依唯一 docId 去重與預判獨立任務，僅一次並行查詢必要的 LocalDocStore
      const candidateStandaloneDocIds = new Set<string>();
      const unknownDocIds = new Set<string>();
      const inlineTodoBlocksByDoc = new Map<string, Set<string>>();

      for (const task of targetTasks) {
        const metaSummary = docMetaMap[task.docId];
        if (
          task.isStandaloneTask === true ||
          metaSummary?.isTask ||
          task.blockId === '__doc__' ||
          task.blockId.startsWith('task-doc-')
        ) {
          candidateStandaloneDocIds.add(task.docId);
        } else {
          unknownDocIds.add(task.docId);
        }
      }

      const uniqueDocIdsToLoad = Array.from(new Set([...candidateStandaloneDocIds, ...unknownDocIds]));
      const loadedEntries = await Promise.all(
        uniqueDocIdsToLoad.map(
          async (docId) => [docId, (await LocalDocStore.getDoc(docId).catch(() => undefined)) ?? undefined] as const
        )
      );
      const loadedDocsById = new Map<string, Document | undefined>(loadedEntries);

      // 針對本地缺少快取的非獨立筆記文檔，強制 fallback 向後端拉取完整文檔，禁止靜默跳過卻移除 UI
      const missingUnknownDocIds = Array.from(unknownDocIds).filter((docId) => {
        const cached = loadedDocsById.get(docId);
        return !cached || (!cached.isTask && !Array.isArray(cached.blocks));
      });
      if (missingUnknownDocIds.length > 0) {
        const fetchedEntries = await Promise.all(
          missingUnknownDocIds.map(async (docId) => {
            const res = await ApiService.getDoc(wsId, docId);
            if (!res?.document || !Array.isArray(res.document.blocks)) {
              throw new Error(`無法載入筆記文檔（${docId}），已中止批量刪除`);
            }
            return [docId, res.document] as const;
          })
        );
        for (const [docId, fetchedDoc] of fetchedEntries) {
          loadedDocsById.set(docId, fetchedDoc);
        }
      }

      const standaloneDocIds = new Set<string>(candidateStandaloneDocIds);
      for (const task of targetTasks) {
        if (standaloneDocIds.has(task.docId)) continue;
        const doc = loadedDocsById.get(task.docId);
        if (doc?.isTask) {
          standaloneDocIds.add(task.docId);
        } else {
          if (!doc || !Array.isArray(doc.blocks)) {
            throw new Error(`無法載入筆記「${task.docTitle || task.docId}」內容，已中止批量刪除`);
          }
          if (!inlineTodoBlocksByDoc.has(task.docId)) {
            inlineTodoBlocksByDoc.set(task.docId, new Set());
          }
          inlineTodoBlocksByDoc.get(task.docId)!.add(task.blockId);
        }
      }

      // 蒐集所有獨立任務關聯之子孫 SubDoc（純記憶體掃描，免額外 I/O 等待）
      const subIdsToClean = new Set<string>();
      if (standaloneDocIds.size > 0) {
        const mergedDocsForTraverse: Record<string, Document> = { ...sharedDocsCache.value };
        for (const [id, d] of loadedDocsById.entries()) {
          if (d) mergedDocsForTraverse[id] = d;
        }
        for (const docId of standaloneDocIds) {
          for (const subId of collectDescendantIdsInMeta(docId, docMetaMap, mergedDocsForTraverse)) {
            if (!standaloneDocIds.has(subId)) {
              subIdsToClean.add(subId);
            }
          }
        }
      }

      const updatedInlineDocs: Document[] = [];
      for (const docId of standaloneDocIds) {
        const cached = loadedDocsById.get(docId);
        if (cached) prevDocsToRestore.push(cached);
      }
      for (const [docId, blockIdsToRemove] of inlineTodoBlocksByDoc.entries()) {
        const doc = loadedDocsById.get(docId);
        if (!doc || !Array.isArray(doc.blocks)) {
          throw new Error(`無法載入筆記文檔（${docId}），已中止批量刪除`);
        }
        prevDocsToRestore.push(doc);
        updatedInlineDocs.push({
          ...doc,
          blocks: doc.blocks.filter((b) => !blockIdsToRemove.has(b.id)),
          updatedAt: Date.now(),
        });
      }

      // 2. Optimistic UI 立即清理列表與選取狀態，點擊刪除即刻反應
      const removedKeySet = new Set(targetTasks.map((t) => getTaskUniqueKey(t)));
      const allRemovedStandaloneAndSubIds = new Set<string>([...standaloneDocIds, ...subIdsToClean]);

      optimisticApplied = true;
      setTasks((prev) => prev.filter((t) => !removedKeySet.has(getTaskUniqueKey(t))));
      setSelectedTaskKeys((prev) => {
        const next = new Set(prev);
        for (const k of removedKeySet) next.delete(k);
        if (next.size === 0) setIsBatchSelectMode(false);
        return next;
      });
      setShowInboxSectionMenu(false);
      setShowMoreMenu(false);

      if (allRemovedStandaloneAndSubIds.size > 0) {
        removeSharedDocs(allRemovedStandaloneAndSubIds);
        if (currentDoc.value && allRemovedStandaloneAndSubIds.has(currentDoc.value.id)) {
          currentDoc.value = null;
        }
        const nextTabs = openTabs.value.filter((tab) => !tab.docId || !allRemovedStandaloneAndSubIds.has(tab.docId));
        if (nextTabs.length !== openTabs.value.length) {
          openTabs.value = nextTabs;
        }
        if (currentMetaSnapshot) {
          const nowSec = Math.floor(Date.now() / 1000);
          const nextDocMeta = { ...(currentMetaSnapshot.docMeta || {}) };
          for (const id of allRemovedStandaloneAndSubIds) {
            if (nextDocMeta[id]) {
              nextDocMeta[id] = {
                ...nextDocMeta[id],
                deletedAt: nowSec,
                isPublic: false,
              };
            }
          }
          workspaceMeta.value = {
            ...currentMetaSnapshot,
            docMeta: nextDocMeta,
          };
        }
      }

      // 3. 並行寫入／清理本地 IndexedDB + 後端單一批量請求（單篇維持 deleteDoc 契約相容）
      const idbTasks: Promise<unknown>[] = [];
      for (const id of allRemovedStandaloneAndSubIds) {
        idbTasks.push(LocalDocStore.deleteDoc(id).catch(() => {}));
      }
      for (const updatedDoc of updatedInlineDocs) {
        idbTasks.push(LocalDocStore.putDoc(updatedDoc));
      }

      const standaloneIdList = Array.from(standaloneDocIds);
      let serverCascadedSubIds: string[] = [];

      const apiTasks: Promise<unknown>[] = [];
      if (standaloneIdList.length === 1) {
        apiTasks.push(
          ApiService.deleteDoc(wsId, standaloneIdList[0]).then((res) => {
            if (res && Array.isArray(res.deletedSubDocIds)) {
              serverCascadedSubIds = res.deletedSubDocIds;
            }
          })
        );
      } else if (standaloneIdList.length > 1) {
        apiTasks.push(
          ApiService.batchDeleteDocs(wsId, standaloneIdList).then((res) => {
            if (res && Array.isArray(res.deletedSubDocIds)) {
              serverCascadedSubIds = res.deletedSubDocIds;
            }
          })
        );
      }
      for (const updatedDoc of updatedInlineDocs) {
        apiTasks.push(Promise.resolve(onSaveDoc(updatedDoc)));
      }

      await Promise.all([Promise.allSettled(idbTasks), Promise.all(apiTasks)]);

      for (const updatedDoc of updatedInlineDocs) {
        syncTaskDocMetadata(updatedDoc);
      }

      const extraServerSubs = serverCascadedSubIds.filter((id) => !allRemovedStandaloneAndSubIds.has(id));
      if (extraServerSubs.length > 0) {
        await Promise.allSettled(extraServerSubs.map((id) => LocalDocStore.deleteDoc(id)));
        removeSharedDocs(extraServerSubs);
        if (workspaceMeta.value) {
          const nowSec = Math.floor(Date.now() / 1000);
          const nextDocMeta = { ...(workspaceMeta.value.docMeta || {}) };
          for (const id of extraServerSubs) {
            if (nextDocMeta[id]) {
              nextDocMeta[id] = { ...nextDocMeta[id], deletedAt: nowSec, isPublic: false };
            }
          }
          workspaceMeta.value = { ...workspaceMeta.value, docMeta: nextDocMeta };
        }
      }

      tasksRefreshTrigger.value++;
      toastMessage.value = { text: `已批量刪除 ${targetTasks.length} 項任務` };
    } catch (err: any) {
      if (optimisticApplied) {
        // 回滾樂觀更新，維持前後端資料一致
        setTasks(prevTasks);
        setSelectedTaskKeys(prevSelectedKeys);
        setIsBatchSelectMode(prevBatchMode);
        openTabs.value = prevOpenTabs;
        currentDoc.value = prevCurrentDoc;
        if (currentMetaSnapshot) {
          workspaceMeta.value = currentMetaSnapshot;
        }
        await Promise.allSettled(prevDocsToRestore.map((d) => LocalDocStore.putDoc(d)));
      }
      console.error('批量刪除任務失敗:', err);
      toastMessage.value = { text: `批量刪除失敗：${err?.message || '請稍後再試'}` };
    } finally {
      setIsBatchDeleting(false);
    }
  };

  const openNewTaskModal = (defaultSchedule?: string) => {
    setNewTaskText('');
    setNewTaskError(null);
    if (defaultSchedule) {
      setNewTaskSchedule(defaultSchedule);
    }
    setShowNewTaskModal(true);
  };

  // 建立新任務（同時支援彈窗建立與行內快速新增膠囊列，100% 走同一條真實持久化路徑）
  const handleCreateTask = async (
    openAfterCreate = false,
    overrides?: {
      title?: string;
      schedule?: string;
      category?: TaskCategoryId;
      flag?: boolean;
      fromQuickBar?: boolean;
    }
  ): Promise<boolean> => {
    if (isCreatingTask) return false;
    const rawTitle = overrides?.title !== undefined ? overrides.title : newTaskText;
    const textToCreate = rawTitle.trim() || '新任務';
    const targetCategory = overrides?.category ?? newTaskCategory;
    const targetSchedule = overrides?.schedule ?? newTaskSchedule;
    const targetFlag = overrides?.flag ?? newTaskFlag;
    const categoryLabel = getTaskCategoryLabel(targetCategory);
    if (!overrides?.fromQuickBar) {
      setNewTaskError(null);
    }
    setIsCreatingTask(true);

    try {
      if (!onQuickCreateDoc) {
        const msg = '目前為唯讀或離線預覽模式，無法建立任務';
        if (!overrides?.fromQuickBar) setNewTaskError(msg);
        toastMessage.value = { text: msg };
        return false;
      }

      const created = await onQuickCreateDoc(textToCreate);
      if (!created || !created.id) {
        const msg = '建立任務失敗：伺服器未回傳有效文件';
        if (!overrides?.fromQuickBar) setNewTaskError(msg);
        toastMessage.value = { text: msg };
        return false;
      }

      const blkId = 'blk-' + Math.random().toString(36).substring(2, 9);
      const now = Date.now();
      const resolvedScheduledIso = resolveSchedulePresetToIso(targetSchedule);
      const updatedDoc: Document = {
        ...created,
        title: textToCreate,
        isTask: true,
        taskStatus: 'todo',
        taskChecked: false,
        taskCategory: targetCategory,
        taskSchedule: targetSchedule,
        taskScheduledIso: resolvedScheduledIso,
        taskFlag: targetFlag,
        blocks: [
          {
            id: blkId,
            type: 'todo',
            content: textToCreate,
            meta: {
              checked: false,
              taskStatus: 'todo',
              schedule: targetSchedule,
              scheduledIso: resolvedScheduledIso,
              category: categoryLabel,
              flag: targetFlag,
            },
          },
        ],
        updatedAt: now,
      };

      await LocalDocStore.putDoc(updatedDoc);
      syncTaskDocMetadata(updatedDoc);
      if (onSaveDoc) {
        await onSaveDoc(updatedDoc);
      }

      const newTaskObj: ExtractedTask = {
        docId: updatedDoc.id,
        docTitle: '任務收件匣',
        blockId: `task-doc-${updatedDoc.id}`,
        apiBlockId: '__doc__',
        blockIndex: 0,
        content: textToCreate,
        status: 'todo',
        checked: false,
        schedule: targetSchedule,
        scheduledIso: resolvedScheduledIso,
        category: categoryLabel,
        flag: targetFlag,
        updatedAt: now,
        isStandaloneTask: true,
      };

      setTasks((prev) => [newTaskObj, ...prev.filter((t) => t.docId !== updatedDoc.id)]);
      if (overrides?.fromQuickBar) {
        setQuickAddTitle('');
      } else {
        setShowNewTaskModal(false);
      }
      toastMessage.value = { text: `已成功新增任務：「${textToCreate}」` };

      if (openAfterCreate) {
        sidebarCollapsed.value = true;
        activeTaskInboxDocId.value = updatedDoc.id;
        setActiveDetailTask(newTaskObj);
        setTaskBlocks([]);
      }
      return true;
    } catch (e: any) {
      console.error('建立獨立任務失敗:', e);
      const errText = `建立任務失敗: ${e?.message || '無權限或伺服器異常'}`;
      if (!overrides?.fromQuickBar) setNewTaskError(errText);
      toastMessage.value = { text: errText };
      return false;
    } finally {
      setIsCreatingTask(false);
    }
  };

  const handleQuickAddSubmit = () => {
    const trimmed = quickAddTitle.trim();
    if (!trimmed || isCreatingTask) return;
    const scheduleToUse = currentTab === 'today' ? '今天' : quickAddSchedule;
    void handleCreateTask(false, {
      title: trimmed,
      schedule: scheduleToUse,
      category: 'inbox',
      flag: false,
      fromQuickBar: true,
    });
  };

  // 同步任務結構化區塊至 Document 與持久化（即使本地尚無快取亦可組裝完整 Document 持久化，絕不靜默遺失）
  const saveTaskBlocksToDoc = async (
    task: ExtractedTask,
    newBlocks: Block[],
    updatedTitle?: string
  ) => {
    try {
      const title = updatedTitle !== undefined ? updatedTitle : task.content;
      const capturedWsId = currentWorkspaceId.value;
      const wsId = capturedWsId || 'ws-default';
      let baseDoc = await LocalDocStore.getDoc(task.docId);
      if (currentWorkspaceId.value !== capturedWsId) return;
      if (!baseDoc && task.docId && task.docId !== 'doc-task-inbox') {
        try {
          const res = await ApiService.getDoc(wsId, task.docId);
          if (currentWorkspaceId.value !== capturedWsId) return;
          if (res?.document) {
            baseDoc = res.document;
          }
        } catch {
          // fallback below
        }
      }
      if (currentWorkspaceId.value !== capturedWsId) return;
      const metaSummary = (workspaceMeta.value?.docMeta || docMeta)[task.docId];
      const now = Date.now();

      // 防禦守衛：一般筆記（!isTask）內的待辦區塊絕不可覆寫宿主筆記 blocks[0] 或根級任務屬性，僅精準更新目標 blockId
      if (baseDoc && !baseDoc.isTask) {
        const patchedBlocks = (baseDoc.blocks || []).map((b) => {
          if (b.id !== task.blockId) return b;
          return {
            ...b,
            content: title,
            meta: {
              ...(b.meta || {}),
              checked: task.checked,
              canceled: task.canceled,
              taskStatus: task.status,
              schedule: task.schedule,
              scheduledIso: task.scheduledIso,
              dueDate: task.dueDate,
              dueIso: task.dueIso,
              reminder: task.reminder,
              reminderAt: task.reminderAt,
              flag: task.flag,
              category: task.category || (b.meta as any)?.category,
            },
          };
        });
        const safeNoteDoc: Document = {
          ...baseDoc,
          blocks: patchedBlocks,
          updatedAt: now,
        };
        await LocalDocStore.putDoc(safeNoteDoc);
        syncTaskDocMetadata(safeNoteDoc);
        onSaveDoc(safeNoteDoc);
        return;
      }

      const headBlock: Block = {
        id: baseDoc?.blocks?.[0]?.id || task.blockId || 'blk-head',
        type: 'todo',
        content: title,
        meta: {
          checked: task.checked,
          canceled: task.canceled,
          taskStatus: task.status,
          schedule: task.schedule,
          scheduledIso: task.scheduledIso,
          dueDate: task.dueDate,
          dueIso: task.dueIso,
          reminder: task.reminder,
          reminderAt: task.reminderAt,
          flag: task.flag,
          category: task.category,
        },
      };
      const allBlocks = [headBlock, ...newBlocks];
      const resolvedCategoryId: TaskCategoryId | undefined = task.category
        ? task.category === '工作專案' || task.category === 'work'
          ? 'work'
          : task.category === '個人待辦' || task.category === 'personal'
          ? 'personal'
          : 'inbox'
        : undefined;
      const savedDoc: Document = baseDoc
        ? {
            ...baseDoc,
            title,
            taskCategory: resolvedCategoryId || baseDoc.taskCategory,
            taskSchedule: task.schedule !== undefined ? task.schedule : baseDoc.taskSchedule,
            taskScheduledIso: task.scheduledIso !== undefined ? task.scheduledIso : baseDoc.taskScheduledIso,
            taskFlag: task.flag !== undefined ? task.flag : baseDoc.taskFlag,
            taskChecked: task.checked,
            taskCanceled: task.canceled,
            taskStatus: task.status !== undefined ? task.status : baseDoc.taskStatus,
            taskDueDate: task.dueDate,
            taskDueIso: task.dueIso !== undefined ? task.dueIso : baseDoc.taskDueIso,
            taskReminder: task.reminder,
            taskReminderAt: task.reminderAt !== undefined ? task.reminderAt : baseDoc.taskReminderAt,
            blocks: allBlocks,
            updatedAt: now,
          }
        : {
            id: task.docId,
            workspaceId: wsId,
            folderId: metaSummary?.folderId || '',
            title: title || metaSummary?.title || '新任務',
            isTask: metaSummary?.isTask ?? true,
            taskCategory: resolvedCategoryId || metaSummary?.taskCategory || 'inbox',
            taskSchedule: task.schedule || metaSummary?.taskSchedule,
            taskScheduledIso: task.scheduledIso || metaSummary?.taskScheduledIso,
            taskFlag: task.flag ?? metaSummary?.taskFlag,
            taskChecked: task.checked,
            taskCanceled: task.canceled,
            taskStatus: task.status || metaSummary?.taskStatus,
            taskDueDate: task.dueDate,
            taskDueIso: task.dueIso || metaSummary?.taskDueIso,
            taskReminder: task.reminder,
            taskReminderAt: task.reminderAt ?? metaSummary?.taskReminderAt,
            outgoingLinks: [],
            blocks: allBlocks,
            createdAt: metaSummary?.createdAt || now,
            updatedAt: now,
          };
      await LocalDocStore.putDoc(savedDoc);
      syncTaskDocMetadata(savedDoc);
      onSaveDoc(savedDoc);
    } catch (err) {
      console.error('儲存任務區塊至文檔失敗:', err);
    }
  };

  // 在任務收件匣詳細頁修改任務標題或屬性時即時保存
  const handleUpdateDetailTaskContent = async (
    newTitle: string,
    newNotes?: string,
    extraPatch?: Partial<ExtractedTask>
  ) => {
    if (!activeDetailTask) return;
    const updatedTask: ExtractedTask = {
      ...activeDetailTask,
      content: newTitle,
      notes: newNotes !== undefined ? newNotes : activeDetailTask.notes,
      ...(extraPatch || {}),
      updatedAt: Date.now(),
    };
    setActiveDetailTask(updatedTask);
    setTasks((prev) =>
      prev.map((t) =>
        t.blockId === activeDetailTask.blockId && t.docId === activeDetailTask.docId
          ? updatedTask
          : t
      )
    );
    await saveTaskBlocksToDoc(updatedTask, taskBlocks, newTitle);
  };

  // 任務收件匣詳細頁：更新單一區塊內容或屬性
  const handleTaskBlockUpdate = (
    index: number,
    content: string,
    meta?: any,
    newType?: BlockType
  ) => {
    if (!activeDetailTask) return;
    const updated = taskBlocks.map((b, i) => {
      if (i === index) {
        return {
          ...b,
          content,
          type: newType || b.type,
          meta: meta !== undefined ? { ...b.meta, ...meta } : b.meta,
        };
      }
      return b;
    });
    setTaskBlocks(updated);
    saveTaskBlocksToDoc(activeDetailTask, updated);
  };

  // 任務收件匣詳細頁：刪除單一區塊
  const handleTaskBlockDelete = (index: number) => {
    if (!activeDetailTask) return;
    const updated = taskBlocks.filter((_, i) => i !== index);
    setTaskBlocks(updated);
    saveTaskBlocksToDoc(activeDetailTask, updated);
    toastMessage.value = { text: '已刪除該區塊' };
  };

  // 任務收件匣詳細頁：右側 InspectorPanel「插入」真實 Rich Block
  const handleTaskInsertItem = async (type: BlockType, extra?: any) => {
    const targetTask = activeDetailTaskRef.current || activeDetailTask;
    if (!targetTask) return;
    const targetTaskDocId = targetTask.docId;
    const targetTaskBlockId = targetTask.blockId;
    const targetWsId = currentWorkspaceId.value;

    let newBlock: Block;
    let label = '文字段落';

    switch (type) {
      case 'paragraph':
        newBlock = {
          id: 'blk-' + Math.random().toString(36).substring(2, 9),
          type: 'paragraph',
          content: '新文字段落內容...',
        };
        label = '文字段落';
        break;
      case 'page': {
        const title = extra?.cardTitle || '子任務規劃頁';
        let subDocId = '';
        if (onQuickCreateDoc) {
          try {
            const subDoc = await onQuickCreateDoc(title, '', targetTaskDocId, true);
            subDocId = subDoc.id;
          } catch {}
        }
        newBlock = {
          id: 'blk-' + Math.random().toString(36).substring(2, 9),
          type: 'page',
          content: title,
          meta: { subDocId, cardTitle: title, cardExcerpt: '點擊深入進入此子頁面編輯...' },
        };
        label = '子頁面';
        break;
      }
      case 'card': {
        const title = extra?.cardTitle || '關鍵任務重點摘要';
        newBlock = {
          id: 'blk-' + Math.random().toString(36).substring(2, 9),
          type: 'card',
          content: title,
          meta: {
            cardTitle: title,
            cardExcerpt: '點擊深入進入此卡片，或直接自訂摘要...',
            cardTheme: extra?.cardTheme || 'glass',
            cardAccent: 'blue',
          },
        };
        label = extra?.cardTheme === 'gradient' ? '圖庫' : '卡片';
        break;
      }
      case 'attachment':
        newBlock = {
          id: 'blk-' + Math.random().toString(36).substring(2, 9),
          type: 'attachment',
          content: '',
          meta: {
            fileName: extra?.fileName || '任務規格說明書.pdf',
            fileSize: '1.2 MB • 已上傳',
          },
        };
        label = '檔案附件';
        break;
      case 'image':
        newBlock = {
          id: 'blk-' + Math.random().toString(36).substring(2, 9),
          type: 'image',
          content:
            extra?.url ||
            'https://images.unsplash.com/photo-1506744038136-46273834b3fb?w=800&auto=format&fit=crop',
          meta: { alt: '任務附圖' },
        };
        label = extra?.url ? 'Unsplash 圖片' : '圖片';
        break;
      case 'code':
        newBlock = {
          id: 'blk-' + Math.random().toString(36).substring(2, 9),
          type: 'code',
          content: '// 任務執行腳本\nconsole.log("Task running...");',
          meta: { language: 'typescript' },
        };
        label = '程式碼區塊';
        break;
      case 'math':
        newBlock = {
          id: 'blk-' + Math.random().toString(36).substring(2, 9),
          type: 'math',
          content: 'E = mc^2',
        };
        label = 'TeX 公式';
        break;
      case 'mermaid':
        newBlock = {
          id: 'blk-' + Math.random().toString(36).substring(2, 9),
          type: 'mermaid',
          content: 'graph LR\n  A[待處理] --> B[進行中] --> C[已完成]',
        };
        label = 'Mermaid 圖表';
        break;
      case 'whiteboard':
        newBlock = {
          id: 'blk-' + Math.random().toString(36).substring(2, 9),
          type: 'whiteboard',
          content: '任務白板流程圖',
        };
        label = '白板';
        break;
      case 'table':
        newBlock = {
          id: 'blk-' + Math.random().toString(36).substring(2, 9),
          type: 'table',
          content: '',
          meta: {
            tableHeaders: ['子項目', '狀態', '負責人'],
            tableRows: [
              ['項目 A', '進行中', 'Owner'],
              ['項目 B', '待審查', 'Reviewer'],
            ],
          },
        };
        label = '表格';
        break;
      case 'kanban':
        newBlock = createKanbanBlock({
          title: extra?.title || '任務看板',
          columns: extra?.columns,
        });
        label = 'Kanban 看板';
        break;
      case 'todo':
        newBlock = {
          id: 'blk-' + Math.random().toString(36).substring(2, 9),
          type: 'todo',
          content: '待辦子步驟',
          meta: { checked: false },
        };
        label = '待辦事項';
        break;
      default:
        newBlock = {
          id: 'blk-' + Math.random().toString(36).substring(2, 9),
          type: 'paragraph',
          content: '新文字項目',
        };
    }

    // 防止在 await 建立子文檔期間切換目標任務或工作區，避免跨任務／跨工作區誤寫入
    const latestDetailTask = activeDetailTaskRef.current;
    if (
      !latestDetailTask ||
      latestDetailTask.docId !== targetTaskDocId ||
      latestDetailTask.blockId !== targetTaskBlockId ||
      currentWorkspaceId.value !== targetWsId
    ) {
      return;
    }

    const updated = [...taskBlocksRef.current, newBlock];
    setTaskBlocks(updated);
    await saveTaskBlocksToDoc(latestDetailTask, updated);
    if (isTabletDown.value) {
      setShowFormatPanel(false);
    }
    toastMessage.value = { text: `已成功插入「${label}」至任務畫布` };
  };
  // 任務收件匣詳細頁：右側 InspectorPanel「格式」動作
  const handleTaskApplyFormat = (updates: {
    type?: BlockType | 'h1' | 'h2' | 'h3';
    level?: number;
    style?: {
      color?: string;
      bgColor?: string;
      bold?: boolean;
      italic?: boolean;
      strike?: boolean;
      align?: 'left' | 'center' | 'right' | 'justify';
      decoration?: 'focus' | 'block' | 'none';
      group?: 'page' | 'card' | null;
      contentLevel?: 'emphasis' | 'body' | 'caption';
      indent?: number;
    };
  }) => {
    if (!activeDetailTask) return;
    if (updates.style?.color) {
      setTaskCanvasStyle((prev) => ({ ...prev, docTextColor: updates.style?.color }));
    }
    if (updates.style?.bgColor) {
      setTaskCanvasStyle((prev) => ({ ...prev, docBg: updates.style?.bgColor }));
    }
    if (updates.style?.decoration) {
      setTaskCanvasStyle((prev) => ({ ...prev, decoration: updates.style?.decoration }));
    }
    if (updates.style?.align) {
      setTaskCanvasStyle((prev) => ({ ...prev, textAlign: updates.style?.align }));
    }
    if (updates.type === 'todo') {
      const cur = activeDetailTask.notes || '';
      handleUpdateDetailTaskContent(
        activeDetailTask.content,
        cur ? `${cur}\n- [ ] 新待辦步驟` : '- [ ] 新待辦步驟'
      );
    } else if (updates.type === 'list') {
      const cur = activeDetailTask.notes || '';
      const prefix = updates.level === 1 ? '1. ' : '• ';
      handleUpdateDetailTaskContent(
        activeDetailTask.content,
        cur ? `${cur}\n${prefix}清單項目` : `${prefix}清單項目`
      );
    }
    toastMessage.value = { text: '已套用格式設定' };
  };

  // 搜尋過濾與已完成任務隱藏偏好設定 (taskCompletedStyle)
  const hideCompletedTasks = taskCompletedStyle.value === 'hidden';
  const filteredTasks = tasks.filter(
    (t) =>
      (!hideCompletedTasks || !t.checked) &&
      (t.content.toLowerCase().includes(filterQuery.toLowerCase()) ||
        t.docTitle.toLowerCase().includes(filterQuery.toLowerCase()))
  );

  const inboxTasks = filteredTasks.filter(
    (t) => !t.category || t.category === '收件匣' || t.category === 'inbox'
  );
  const nowRef = new Date();
  const todayTasksList = filteredTasks.filter(
    (t) =>
      isTaskScheduledForToday(t.schedule, nowRef, t.scheduledIso) ||
      isTaskScheduledForToday(t.dueDate, nowRef, t.dueIso)
  );
  const upcomingTasksList = filteredTasks.filter((t) => isTaskUpcoming(t, nowRef));

  const getCurrentTabTasks = (): ExtractedTask[] => {
    if (currentTab === 'inbox') {
      return inboxTasks;
    }
    if (currentTab === 'today') {
      return todayTasksList;
    }
    if (currentTab === 'upcoming') {
      return upcomingTasksList;
    }
    return filteredTasks;
  };

  // 任務列表頁鍵盤快捷鍵：Cmd/Ctrl + A 一鍵全選，Delete / Backspace 批量刪除，Escape 取消批量選取
  useEffect(() => {
    if (activeDetailTask || showKanbanBoard) return;
    const handleListBatchKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement as HTMLElement | null;
      const isTextEditingInput =
        activeEl &&
        (activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'SELECT' ||
          activeEl.isContentEditable ||
          (activeEl.tagName === 'INPUT' && (activeEl as HTMLInputElement).type !== 'checkbox'));
      if (isTextEditingInput) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a') {
        const listTasks = getCurrentTabTasks();
        if (listTasks.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          handleSelectAllTasksInList(listTasks);
        }
        return;
      }
      if (selectedTaskKeys.size === 0) return;
      if (e.key === 'Escape') {
        setSelectedTaskKeys(new Set());
        setIsBatchSelectMode(false);
        return;
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        const selectedList = tasks.filter((t) => selectedTaskKeys.has(getTaskUniqueKey(t)));
        if (selectedList.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          void handleBatchDeleteTasks(selectedList);
        }
      }
    };
    window.addEventListener('keydown', handleListBatchKeyDown);
    return () => window.removeEventListener('keydown', handleListBatchKeyDown);
  }, [activeDetailTask, showKanbanBoard, currentTab, filterQuery, selectedTaskKeys, tasks, isBatchDeleting]);

  // 渲染列表左上角對齊任務核取方塊的總全選核取方塊 (支援全選 / 半選 indeterminate / 取消全選)
  const renderTaskMasterCheckbox = (listTasks: ExtractedTask[]) => {
    if (listTasks.length === 0) return null;
    const selectedCount = listTasks.filter((t) => selectedTaskKeys.has(getTaskUniqueKey(t))).length;
    const allSelected = selectedCount === listTasks.length;
    const isIndeterminate = selectedCount > 0 && selectedCount < listTasks.length;
    return (
      <label
        class="nui-task-master-checkbox-wrap"
        onClick={(e) => {
          e.stopPropagation();
        }}
        title={allSelected ? '取消全選當前列表' : `一鍵全選當前列表 (${listTasks.length})`}
      >
        <input
          type="checkbox"
          class="nui-task-master-checkbox"
          data-testid="task-select-all-checkbox"
          checked={allSelected}
          ref={(el) => {
            if (el) el.indeterminate = isIndeterminate;
          }}
          onClick={(e) => {
            e.stopPropagation();
            handleSelectAllTasksInList(listTasks);
          }}
        />
      </label>
    );
  };

  // 渲染任務列表頂部 / 收件匣橫列右側的批量選擇與批量刪除工具列
  const renderTaskBatchToolbar = (listTasks: ExtractedTask[]) => {
    if (listTasks.length === 0) return null;
    const selectedInList = listTasks.filter((t) => selectedTaskKeys.has(getTaskUniqueKey(t)));
    const completedInList = listTasks.filter((t) => t.checked);
    const allSelected = listTasks.length > 0 && selectedInList.length === listTasks.length;
    const activeBatch = isBatchSelectMode || selectedTaskKeys.size > 0;

    return (
      <div
        class="nui-tasks-batch-toolbar"
        onClick={(e) => e.stopPropagation()}
      >
        {!activeBatch ? (
          <div class="nui-tasks-batch-toolbar__group">
            <button
              type="button"
              class="nui-task-batch-btn nui-task-batch-btn--accent"
              data-testid="batch-quick-select-all-btn"
              onClick={(e) => {
                e.stopPropagation();
                handleSelectAllTasksInList(listTasks);
              }}
              title="一鍵全選此列表所有任務並開啟批量管理（快速鍵 Cmd/Ctrl + A）"
            >
              一鍵全選 ({listTasks.length})
            </button>
            <button
              type="button"
              class="nui-task-batch-btn"
              data-testid="toggle-batch-select-btn"
              onClick={(e) => {
                e.stopPropagation();
                setIsBatchSelectMode(true);
              }}
              title="開啟批量勾選模式（亦支援 Shift+點擊 多選任務）"
            >
              批量選擇
            </button>
            {completedInList.length > 0 && (
              <button
                type="button"
                class="nui-task-batch-btn nui-task-batch-btn--warn"
                data-testid="batch-delete-completed-tasks-btn"
                disabled={isBatchDeleting}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleBatchDeleteTasks(completedInList);
                }}
                title="一鍵批量刪除所有已勾選完成的任務"
              >
                刪除已完成 ({completedInList.length})
              </button>
            )}
            <button
              type="button"
              class="nui-task-batch-btn nui-task-batch-btn--danger-outline"
              data-testid="batch-delete-all-tasks-btn"
              disabled={isBatchDeleting}
              onClick={(e) => {
                e.stopPropagation();
                void handleBatchDeleteTasks(listTasks);
              }}
              title="一鍵清空並批量刪除此列表全部任務"
            >
              全部刪除 ({listTasks.length})
            </button>
          </div>
        ) : (
          <div class="nui-tasks-batch-toolbar__group">
            <span class="nui-task-batch-count">
              已選取 {selectedInList.length} 項
            </span>
            <button
              type="button"
              class={`nui-task-batch-btn ${allSelected ? '' : 'nui-task-batch-btn--accent'}`}
              data-testid="batch-select-all-tasks-btn"
              onClick={(e) => {
                e.stopPropagation();
                handleSelectAllTasksInList(listTasks);
              }}
              title={allSelected ? '取消全選' : '一鍵全選當前列表（快速鍵 Cmd/Ctrl + A）'}
            >
              {allSelected ? '取消全選' : `一鍵全選 (${listTasks.length})`}
            </button>
            {listTasks.length > 1 && (
              <button
                type="button"
                class="nui-task-batch-btn"
                data-testid="batch-invert-select-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  handleInvertSelectTasksInList(listTasks);
                }}
                title="反轉當前列表已選取與未選取的任務"
              >
                反選
              </button>
            )}
            <button
              type="button"
              class="nui-task-batch-btn nui-task-batch-btn--danger"
              data-testid="batch-delete-selected-tasks-btn"
              disabled={selectedInList.length === 0 || isBatchDeleting}
              onClick={(e) => {
                e.stopPropagation();
                void handleBatchDeleteTasks(selectedInList);
              }}
              title="批量刪除所有已選取的任務"
            >
              {isBatchDeleting ? '刪除中...' : `批量刪除 (${selectedInList.length})`}
            </button>
            <button
              type="button"
              class="nui-task-batch-btn"
              data-testid="batch-cancel-select-btn"
              onClick={(e) => {
                e.stopPropagation();
                setSelectedTaskKeys(new Set());
                setIsBatchSelectMode(false);
              }}
            >
              取消
            </button>
          </div>
        )}
      </div>
    );
  };

  // 聚合「包含任務的文件」卡片清單（同時涵蓋來自統一任務引擎與本地快取的筆記內嵌待辦）
  const docsWithTasksCards = (() => {
    const map = new Map<string, { id: string; title: string; count: number; accent: 'gray' | 'blue' }>();
    let idxCounter = 0;
    for (const t of tasks) {
      if (isStandaloneTaskItem(t) || t.checked) continue;
      const existing = map.get(t.docId);
      if (existing) {
        existing.count += 1;
      } else {
        const metaDoc = activeMetaMap[t.docId];
        map.set(t.docId, {
          id: t.docId,
          title: metaDoc?.title || t.docTitle || '未命名文件',
          count: 1,
          accent: idxCounter % 2 === 0 ? 'gray' : 'blue',
        });
        idxCounter += 1;
      }
    }

    const list = Array.from(map.values());
    const inboxPendingCount = tasks.filter((t) => !t.checked).length;
    if (list.length === 0 && inboxPendingCount > 0) {
      list.push({
        id: tasks[0]?.docId || 'task-inbox-summary',
        title: '任務收件匣',
        count: inboxPendingCount,
        accent: 'blue' as const,
      });
    }
    return list;
  })();

  const openInlineScheduleEditor = (t: ExtractedTask) => {
    const key = getTaskUniqueKey(t);
    if (inlineScheduleEditor?.taskKey === key) {
      setInlineScheduleEditor(null);
      return;
    }
    setInlineScheduleEditor({
      taskKey: key,
      task: t,
      scheduledIso: t.scheduledIso || '',
      dueIso: t.dueIso || '',
      reminderLocal: toDatetimeLocalValue(t.reminderAt),
    });
  };

  // 共用渲染任務列徽章（來源筆記膠囊 + ISO 排程/逾期 + 截止日 + 提醒時間 + 旗標）
  const renderTaskRowBadges = (t: ExtractedTask) => {
    const isStandalone = isStandaloneTaskItem(t);
    const scheduleLabel = formatTaskScheduleLabel(t.scheduledIso, t.schedule, nowRef);
    const isOverdue = isUnifiedTaskOverdue(t, nowRef);
    const dueLabel = t.dueIso || t.dueDate || '';
    const reminderLabel = t.reminderAt ? formatReminderAt(t.reminderAt) : t.reminder || '';

    return (
      <div class="nui-task-badges-group">
        {!isStandalone && (
          <button
            type="button"
            class="nui-task-source-pill"
            data-testid={`task-source-pill-${t.docId}-${t.blockId}`}
            title={`跳轉至來源筆記「${t.docTitle}」並高亮此待辦`}
            onClick={(e) => {
              e.stopPropagation();
              handleJumpToSourceNote(t);
            }}
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
            </svg>
            <span>{t.docTitle}</span>
          </button>
        )}
        {scheduleLabel && (
          <span
            class={`nui-task-schedule-badge ${isOverdue ? 'nui-task-schedule-badge--overdue' : ''}`}
            title={t.scheduledIso ? `排程日期：${t.scheduledIso}` : scheduleLabel}
          >
            {scheduleLabel}
          </span>
        )}
        {dueLabel && dueLabel !== t.scheduledIso && (
          <span
            class={`nui-task-schedule-badge nui-task-schedule-badge--due ${isOverdue ? 'nui-task-schedule-badge--overdue' : ''}`}
            title={`截止日期：${dueLabel}`}
          >
            截止 {dueLabel}
          </span>
        )}
        {reminderLabel && (
          <span
            class="nui-task-schedule-badge nui-task-schedule-badge--reminder"
            title={`提醒時間：${reminderLabel}`}
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="13" r="8" />
              <path d="M12 9v4l2 2" />
            </svg>
            <span>{reminderLabel}</span>
          </span>
        )}
        {t.flag && (
          <span class="nui-task-schedule-badge nui-task-schedule-badge--flag" title="重要旗標">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
              <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
              <line x1="4" y1="22" x2="4" y2="15" stroke="currentColor" stroke-width="2" />
            </svg>
          </span>
        )}
      </div>
    );
  };

  // 共用行內日期／提醒快速設定彈層（支援獨立任務與筆記內嵌待辦透過 patchWorkspaceTask 精準回寫）
  const renderInlineSchedulePopover = (t: ExtractedTask) => {
    const key = getTaskUniqueKey(t);
    if (!inlineScheduleEditor || inlineScheduleEditor.taskKey !== key) return null;
    return (
      <div
        class="nui-task-inline-schedule-popover"
        data-testid="task-inline-schedule-popover"
        onClick={(e) => e.stopPropagation()}
      >
        <div class="inline-sched-field">
          <label>排程日</label>
          <input
            type="date"
            data-testid="inline-schedule-date-input"
            value={inlineScheduleEditor.scheduledIso}
            onInput={(e) =>
              setInlineScheduleEditor((prev) =>
                prev ? { ...prev, scheduledIso: (e.target as HTMLInputElement).value } : null
              )
            }
          />
          {inlineScheduleEditor.scheduledIso && (
            <button
              type="button"
              class="inline-sched-clear"
              data-testid="inline-schedule-clear-btn"
              onClick={() =>
                setInlineScheduleEditor((prev) => (prev ? { ...prev, scheduledIso: '' } : null))
              }
            >
              清除
            </button>
          )}
        </div>
        <div class="inline-sched-field">
          <label>截止日</label>
          <input
            type="date"
            data-testid="inline-due-date-input"
            value={inlineScheduleEditor.dueIso}
            onInput={(e) =>
              setInlineScheduleEditor((prev) =>
                prev ? { ...prev, dueIso: (e.target as HTMLInputElement).value } : null
              )
            }
          />
          {inlineScheduleEditor.dueIso && (
            <button
              type="button"
              class="inline-sched-clear"
              data-testid="inline-due-clear-btn"
              onClick={() =>
                setInlineScheduleEditor((prev) => (prev ? { ...prev, dueIso: '' } : null))
              }
            >
              清除
            </button>
          )}
        </div>
        <div class="inline-sched-field">
          <label>提醒時間</label>
          <input
            type="datetime-local"
            data-testid="inline-reminder-datetime-input"
            value={inlineScheduleEditor.reminderLocal}
            onInput={(e) =>
              setInlineScheduleEditor((prev) =>
                prev ? { ...prev, reminderLocal: (e.target as HTMLInputElement).value } : null
              )
            }
          />
          {inlineScheduleEditor.reminderLocal && (
            <button
              type="button"
              class="inline-sched-clear"
              data-testid="inline-reminder-clear-btn"
              onClick={() =>
                setInlineScheduleEditor((prev) => (prev ? { ...prev, reminderLocal: '' } : null))
              }
            >
              清除
            </button>
          )}
        </div>
        <div class="inline-sched-actions">
          <button
            type="button"
            class="inline-sched-cancel-btn"
            onClick={() => setInlineScheduleEditor(null)}
          >
            取消
          </button>
          <button
            type="button"
            class="inline-sched-save-btn"
            data-testid="inline-schedule-save-btn"
            onClick={() => {
              const snapshot = inlineScheduleEditor;
              setInlineScheduleEditor(null);
              void handleUpdateTaskIsoSchedule(t, {
                scheduledIso: snapshot.scheduledIso,
                dueIso: snapshot.dueIso,
                reminderAt: fromDatetimeLocalValue(snapshot.reminderLocal),
              });
            }}
          >
            儲存排程
          </button>
        </div>
      </div>
    );
  };

  const newTaskModalNode = (
    <NewTaskModal
      isOpen={showNewTaskModal}
      title={newTaskText}
      onTitleChange={(val) => {
        setNewTaskText(val);
        if (newTaskError) setNewTaskError(null);
      }}
      category={newTaskCategory}
      onCategoryChange={setNewTaskCategory}
      scheduleLabel={newTaskSchedule}
      scheduleTitle="點擊切換排程日期"
      onToggleSchedule={() => setNewTaskSchedule(newTaskSchedule === '星期四' ? '今天' : '星期四')}
      flag={newTaskFlag}
      onToggleFlag={() => setNewTaskFlag(!newTaskFlag)}
      createMode={createActionType}
      onCreateModeChange={setCreateActionType}
      isSubmitting={isCreatingTask}
      errorMessage={newTaskError}
      onSubmit={handleCreateTask}
      onClose={() => {
        setNewTaskError(null);
        setShowNewTaskModal(false);
      }}
    />
  );

  // ==============================================================
  // 視圖 A：任務收件匣詳細編輯器視圖
  // ==============================================================
  if (activeDetailTask) {
    // 建構供右側 InspectorPanel 使用的即時 Document 物件
    const virtualTaskDoc: Document = {
      id: activeDetailTask.docId,
      workspaceId: 'ws-default',
      folderId: docsList[0]?.folderId || 'root',
      outgoingLinks: [],
      title: activeDetailTask.content || '新任務',
      createdAt: activeDetailTask.updatedAt - 3600000,
      updatedAt: activeDetailTask.updatedAt,
      docBg: taskCanvasStyle.docBg,
      docTextColor: taskCanvasStyle.docTextColor,
      coverUrl: taskCanvasStyle.docCover,
      docFont: taskCanvasStyle.docFont,
      dividerStyle: taskCanvasStyle.dividerStyle,
      themePreset: taskCanvasStyle.themePreset,
      fullWidth: taskCanvasStyle.fullWidth,
      blocks: [
        {
          id: activeDetailTask.blockId,
          type: 'todo',
          content: activeDetailTask.content || '',
          meta: {
            checked: activeDetailTask.checked,
            schedule: activeDetailTask.schedule,
            decoration: taskCanvasStyle.decoration,
            color: taskCanvasStyle.docTextColor,
            bgColor: taskCanvasStyle.docBg,
          },
        },
        ...taskBlocks,
      ],
    };

    const sideFilteredTasks = tasks.filter((t) => {
      if (hideCompletedTasks && t.checked) return false;
      if (inboxSideSearch.trim()) {
        return t.content.toLowerCase().includes(inboxSideSearch.toLowerCase());
      }
      return true;
    });

    const fontStack =
      taskCanvasStyle.docFont === 'Serif'
        ? 'Georgia, "Noto Serif TC", serif'
        : taskCanvasStyle.docFont === 'Mono'
        ? '"JetBrains Mono", monospace'
        : taskCanvasStyle.docFont === 'Rounded'
        ? 'ui-rounded, "SF Pro Rounded", sans-serif'
        : undefined;

    return (
      <div class="nraft-nui-task-detail-page">
        {/* 精簡任務頁內子工具列（避免與全域 TabBar 疊成雙重頂部導航欄） */}
        <div class="task-detail-topbar" role="toolbar" aria-label="任務詳細工具列">
          <div class="topbar-left">
            <button
              type="button"
              class="topbar-back-btn"
              onClick={() => {
                activeTaskInboxDocId.value = null;
                if (!isTabletDown.value) {
                  sidebarCollapsed.value = false;
                }
                setShowMobileInboxList(false);
                setActiveDetailTask(null);
              }}
              title="返回任務中心"
              aria-label="返回任務中心"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="19" y1="12" x2="5" y2="12" />
                <polyline points="12 19 5 12 12 5" />
              </svg>
              <span class="topbar-back-label">返回任務中心</span>
            </button>
            <button
              type="button"
              class={`topbar-icon-btn ${(isTabletDown.value ? showMobileInboxList : !inboxSidebarCollapsed) ? 'active' : ''}`}
              onClick={handleToggleInboxSidebar}
              title="切換收件匣任務清單"
              aria-label="切換收件匣任務清單"
              aria-pressed={isTabletDown.value ? showMobileInboxList : !inboxSidebarCollapsed}
              data-testid="task-detail-inbox-toggle-btn"
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <line x1="8" y1="6" x2="21" y2="6" />
                <line x1="8" y1="12" x2="21" y2="12" />
                <line x1="8" y1="18" x2="21" y2="18" />
                <line x1="3" y1="6" x2="3.01" y2="6" />
                <line x1="3" y1="12" x2="3.01" y2="12" />
                <line x1="3" y1="18" x2="3.01" y2="18" />
              </svg>
            </button>
          </div>

          <div class="topbar-center-title" title={activeDetailTask.content || '新任務'}>
            {activeDetailTask.content || '新任務'}
          </div>

          <div class="topbar-right-controls">
            <button
              type="button"
              class={`topbar-icon-btn ${showFormatPanel ? 'active' : ''}`}
              title="切換右側檢查器面板"
              aria-label="切換右側檢查器面板"
              aria-pressed={showFormatPanel}
              onClick={handleToggleFormatPanel}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <line x1="15" y1="3" x2="15" y2="21" />
              </svg>
            </button>
          </div>
        </div>

        {/* 下方三欄主體佈局 */}
        <div class="task-detail-body">
          {/* 平板／行動端收件匣抽屜背景遮罩 */}
          {isTabletDown.value && showMobileInboxList && (
            <div
              class="task-inbox-mobile-backdrop"
              onClick={() => setShowMobileInboxList(false)}
              aria-label="關閉任務收件匣清單"
            />
          )}

          {/* 1. 左側「任務收件匣 (Task Inbox)」導航欄 */}
          <div
            class={`task-inbox-sidebar ${isTabletDown.value && !showMobileInboxList ? 'task-inbox-sidebar--mobile-hidden' : ''} ${!isTabletDown.value && inboxSidebarCollapsed ? 'task-inbox-sidebar--collapsed' : ''}`}
            style={
              !isTabletDown.value && inboxSidebarCollapsed
                ? undefined
                : {
                    position: 'relative',
                    width: `${leftSidebarWidth.value}px`,
                    minWidth: `${leftSidebarWidth.value}px`,
                    maxWidth: `${leftSidebarWidth.value}px`,
                    flexShrink: 0,
                  }
            }
          >
            <div
              class="nraft-sidebar-resizer nraft-sidebar-resizer--right"
              onMouseDown={(e) => startSidebarResize(e as any, 'left', leftSidebarWidth, 180, 520)}
              onDblClick={() => (leftSidebarWidth.value = DEFAULT_LEFT_SIDEBAR_WIDTH)}
              title="拖曳伸縮側邊欄寬度（雙擊恢復默認寬度）"
            />
            <div class="inbox-sidebar-header">
              <span class="doc-icon">
                <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                  <polyline points="9 15 11 17 15 13" />
                </svg>
              </span>
              <div class="inbox-sidebar-title-wrap">
                <span class="inbox-name">任務收件匣</span>
                <span class="inbox-time">剛才</span>
              </div>
            </div>

            {/* 次級視圖工具列：統一 19x19px 單色線段 SVG icon */}
            <div class="inbox-view-switcher">
              <button
                class={`switcher-btn ${inboxSideView === 'list' ? 'switcher-btn--active' : ''}`}
                onClick={() => setInboxSideView('list')}
                title="清單檢視"
              >
                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="8" y1="6" x2="21" y2="6" />
                  <line x1="8" y1="12" x2="21" y2="12" />
                  <line x1="8" y1="18" x2="21" y2="18" />
                  <line x1="3" y1="6" x2="3.01" y2="6" />
                  <line x1="3" y1="12" x2="3.01" y2="12" />
                  <line x1="3" y1="18" x2="3.01" y2="18" />
                </svg>
              </button>
              <button
                class={`switcher-btn ${inboxSideView === 'todo' ? 'switcher-btn--active' : ''}`}
                onClick={() => setInboxSideView('todo')}
                title="待辦檢視"
              >
                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              </button>
              <button
                class={`switcher-btn ${inboxSideView === 'attachment' ? 'switcher-btn--active' : ''}`}
                onClick={() => setInboxSideView('attachment')}
                title="附件檢視"
              >
                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                </svg>
              </button>
              <button
                class={`switcher-btn ${inboxSideView === 'search' ? 'switcher-btn--active' : ''}`}
                onClick={() => setInboxSideView(inboxSideView === 'search' ? 'todo' : 'search')}
                title="搜尋收件匣任務"
              >
                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
              </button>
            </div>

            {inboxSideView === 'search' && (
              <div class="inbox-side-search-box" style={{ marginBottom: '12px' }}>
                <input
                  type="text"
                  placeholder="過濾收件匣任務..."
                  value={inboxSideSearch}
                  onInput={(e) => setInboxSideSearch((e.target as HTMLInputElement).value)}
                  class="inbox-side-search-input"
                />
              </div>
            )}

            {/* 任務分類清單 */}
            <div class="inbox-task-section">
              <div class="section-heading">
                <span>任務</span>
                <span class="more-dot" title="更多動作">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <circle cx="12" cy="12" r="1" />
                    <circle cx="19" cy="12" r="1" />
                    <circle cx="5" cy="12" r="1" />
                  </svg>
                </span>
              </div>
              <div class="inbox-subheading">Task Inbox</div>

              <div class="inbox-task-items">
                {sideFilteredTasks.map((t) => (
                  <div
                    key={`${t.docId}-${t.blockId}`}
                    class={`inbox-task-item ${t.blockId === activeDetailTask.blockId && t.docId === activeDetailTask.docId ? 'inbox-task-item--active' : ''}`}
                    onClick={() => {
                      handleOpenTaskDetail(t);
                    }}
                    onContextMenu={(e) => handleTaskContextMenu(e as any, t)}
                  >
                    <span
                      class={`task-circle ${t.checked ? 'task-circle--checked' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggleTask(t);
                      }}
                    >
                      {t.checked && (
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      )}
                    </span>
                    <span class="task-label">{t.content || '新任務'}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* 底部雙按鈕膠囊 (統一 21x21px 單色線段 SVG Icon) */}
            <div class="inbox-sidebar-bottom-bar">
              <div class="bottom-capsule">
                <button
                  class="capsule-btn"
                  title="返回所有文件工作區"
                  onClick={() => {
                    activeTaskInboxDocId.value = null;
                    setActiveDetailTask(null);
                    if (!isTabletDown.value) {
                      sidebarCollapsed.value = false;
                    }
                    activeView.value = 'explorer';
                  }}
                >
                  <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                  </svg>
                </button>
                <button
                  class="capsule-btn capsule-btn--active"
                  title="新增收件匣任務"
                  onClick={() => openNewTaskModal()}
                >
                  <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                    <line x1="12" y1="18" x2="12" y2="12" />
                    <line x1="9" y1="15" x2="15" y2="15" />
                  </svg>
                </button>
              </div>
            </div>
          </div>

          {/* 2. 中央大卡片畫布 (Task Main Canvas) */}
          <div class="task-canvas-container">
            <div
              class={`task-card-canvas ${taskCanvasStyle.fullWidth ? 'task-card-canvas--fullwidth' : ''} ${taskCanvasStyle.decoration === 'focus' ? 'task-card-canvas--focus' : taskCanvasStyle.decoration === 'block' ? 'task-card-canvas--block' : ''}`}
              style={{
                backgroundColor: taskCanvasStyle.docBg || undefined,
                color: taskCanvasStyle.docTextColor || undefined,
                fontFamily: fontStack,
                maxWidth: taskCanvasStyle.fullWidth ? '100%' : '780px',
                textAlign: taskCanvasStyle.textAlign || 'left',
              }}
            >
              {taskCanvasStyle.docCover && isSafeMediaUrl(taskCanvasStyle.docCover) && (
                <div class="task-card-cover" style={{ marginBottom: '12px', borderRadius: '10px', overflow: 'hidden', maxHeight: '180px' }}>
                  <img src={taskCanvasStyle.docCover} alt="Cover" style={{ width: '100%', height: '180px', objectFit: 'cover', display: 'block' }} />
                </div>
              )}

              {/* 頂部標題輸入框 */}
              <div class="task-canvas-title-row">
                <input
                  type="text"
                  class="task-canvas-title-input"
                  value={activeDetailTask.content}
                  onInput={(e) => {
                    const val = (e.target as HTMLInputElement).value;
                    handleUpdateDetailTaskContent(val);
                  }}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A')) {
                      const input = e.target as HTMLInputElement;
                      if (input.selectionStart === 0 && input.selectionEnd === input.value.length) {
                        e.preventDefault();
                        handleSelectAllTaskBlocks();
                      }
                    }
                  }}
                  placeholder="輸入任務名稱..."
                  style={{
                    color: taskCanvasStyle.docTextColor || undefined,
                    textAlign: taskCanvasStyle.textAlign || 'left',
                  }}
                />
              </div>

              {/* 元資料標籤條：統一 18x18px 單色線段 SVG 圖示 */}
              <div class="task-canvas-metadata-bar">
                <button
                  type="button"
                  class="meta-tag meta-tag-inbox"
                  title="點擊切換任務分類"
                  onClick={() => {
                    const curCat = activeDetailTask.category || '收件匣';
                    const nextCat = CATEGORY_OPTIONS[(CATEGORY_OPTIONS.indexOf(curCat) + 1) % CATEGORY_OPTIONS.length];
                    handleUpdateDetailTaskContent(activeDetailTask.content, undefined, { category: nextCat });
                    toastMessage.value = { text: `已切換分類為：${nextCat}` };
                  }}
                >
                  <span class="icon">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                      <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
                      <path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
                    </svg>
                  </span>
                  <span>{activeDetailTask.category || '收件匣'}</span>
                  <span class="chevron">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <polyline points="6 9 12 15 18 9" />
                    </svg>
                  </span>
                </button>

                <div class="meta-tag meta-tag-date-picker" title="設定標準 ISO 排程日期">
                  <span class="icon">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                      <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                      <line x1="16" y1="2" x2="16" y2="6" />
                      <line x1="8" y1="2" x2="8" y2="6" />
                      <line x1="3" y1="10" x2="21" y2="10" />
                    </svg>
                  </span>
                  <span class="meta-date-prefix">排程</span>
                  <input
                    type="date"
                    class="meta-date-input"
                    data-testid="task-detail-schedule-date"
                    aria-label="排程日期"
                    value={activeDetailTask.scheduledIso || ''}
                    onChange={(e) => {
                      const val = (e.target as HTMLInputElement).value;
                      void handleUpdateTaskIsoSchedule(activeDetailTask, { scheduledIso: val });
                    }}
                  />
                  {activeDetailTask.scheduledIso && (
                    <button
                      type="button"
                      class="meta-date-clear-btn"
                      data-testid="task-detail-schedule-clear"
                      title="清除排程日期"
                      onClick={() =>
                        void handleUpdateTaskIsoSchedule(activeDetailTask, { scheduledIso: '' })
                      }
                    >
                      ✕
                    </button>
                  )}
                </div>

                <div class="meta-tag meta-tag-date-picker" title="設定標準 ISO 截止日期">
                  <span class="meta-date-prefix">截止</span>
                  <input
                    type="date"
                    class="meta-date-input"
                    data-testid="task-detail-due-date"
                    aria-label="截止日期"
                    value={activeDetailTask.dueIso || ''}
                    onChange={(e) => {
                      const val = (e.target as HTMLInputElement).value;
                      void handleUpdateTaskIsoSchedule(activeDetailTask, { dueIso: val });
                    }}
                  />
                  {activeDetailTask.dueIso && (
                    <button
                      type="button"
                      class="meta-date-clear-btn"
                      data-testid="task-detail-due-clear"
                      title="清除截止日期"
                      onClick={() =>
                        void handleUpdateTaskIsoSchedule(activeDetailTask, { dueIso: '' })
                      }
                    >
                      ✕
                    </button>
                  )}
                </div>

                <div class="meta-tag meta-tag-date-picker" title="設定到期提醒時間">
                  <span class="icon">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                      <circle cx="12" cy="13" r="8" />
                      <path d="M12 9v4l2 2" />
                    </svg>
                  </span>
                  <input
                    type="datetime-local"
                    class="meta-date-input"
                    data-testid="task-detail-reminder-input"
                    aria-label="提醒時間"
                    value={toDatetimeLocalValue(activeDetailTask.reminderAt)}
                    onChange={(e) => {
                      const val = (e.target as HTMLInputElement).value;
                      void handleUpdateTaskIsoSchedule(activeDetailTask, {
                        reminderAt: fromDatetimeLocalValue(val),
                      });
                    }}
                  />
                  {activeDetailTask.reminderAt && activeDetailTask.reminderAt > 0 && (
                    <button
                      type="button"
                      class="meta-date-clear-btn"
                      data-testid="task-detail-reminder-clear"
                      title="清除提醒"
                      onClick={() =>
                        void handleUpdateTaskIsoSchedule(activeDetailTask, { reminderAt: 0 })
                      }
                    >
                      ✕
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  class={`meta-tag meta-tag-flag ${activeDetailTask.flag ? 'active' : ''}`}
                  title="切換優先級旗標"
                  onClick={() => {
                    const nextFlag = !activeDetailTask.flag;
                    void handleChangeTaskDueDate(activeDetailTask, activeDetailTask.dueIso || activeDetailTask.dueDate, nextFlag);
                  }}
                >
                  <span class="icon">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill={activeDetailTask.flag ? 'currentColor' : 'none'} stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                      <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
                      <line x1="4" y1="22" x2="4" y2="15" />
                    </svg>
                  </span>
                </button>
              </div>

              {/* 任務畫布富文本區塊列表 (Rich Block Canvas) */}
              <div class="task-canvas-content-area nui-task-blocks-container">
                {taskBlocks.map((b, idx) => {
                  const isMultiSelected = taskSelectedBlockIndices.has(idx);
                  return (
                    <div
                      key={b.id || `task-blk-${idx}`}
                      class={`nui-task-block-wrapper ${isMultiSelected ? 'nui-task-block-wrapper--selected' : ''}`}
                      onMouseDown={(e) => {
                        const targetEl = e.target as HTMLElement | null;
                        const insideCollection = Boolean(
                          targetEl?.closest('.nui-kanban-block, .nraft-block-item__table-wrap')
                        );
                        if (insideCollection) {
                          taskDragStartIdxRef.current = null;
                          taskIsDraggingBlocksRef.current = false;
                          if (taskSelectedBlockIndices.size > 0) {
                            setTaskSelectedBlockIndices(new Set());
                          }
                          return;
                        }
                        if (e.shiftKey) {
                          e.preventDefault();
                          const firstSelected = taskSelectedBlockIndices.values().next().value ?? idx;
                          const start = Math.min(firstSelected, idx);
                          const end = Math.max(firstSelected, idx);
                          const newSelected = new Set<number>();
                          for (let i = start; i <= end; i++) newSelected.add(i);
                          setTaskSelectedBlockIndices(newSelected);
                          return;
                        }
                        taskDragStartIdxRef.current = idx;
                        taskIsDraggingBlocksRef.current = false;
                      }}
                      onMouseEnter={(e) => {
                        if (e.buttons === 1 && taskDragStartIdxRef.current !== null && taskDragStartIdxRef.current !== idx) {
                          taskIsDraggingBlocksRef.current = true;
                          window.getSelection()?.removeAllRanges();
                          (document.activeElement as HTMLElement)?.blur();
                          const start = Math.min(taskDragStartIdxRef.current, idx);
                          const end = Math.max(taskDragStartIdxRef.current, idx);
                          const newSelected = new Set<number>();
                          for (let i = start; i <= end; i++) newSelected.add(i);
                          setTaskSelectedBlockIndices(newSelected);
                        }
                      }}
                      onClick={(e) => {
                        if (taskIsDraggingBlocksRef.current) return;
                        if (e.shiftKey) {
                          const firstSelected = taskSelectedBlockIndices.values().next().value ?? idx;
                          const start = Math.min(firstSelected, idx);
                          const end = Math.max(firstSelected, idx);
                          const newSelected = new Set<number>();
                          for (let i = start; i <= end; i++) newSelected.add(i);
                          setTaskSelectedBlockIndices(newSelected);
                        } else if (taskSelectedBlockIndices.size > 0) {
                          setTaskSelectedBlockIndices(new Set());
                        }
                      }}
                    >
                      <div class="nui-task-block-actions">
                        <button
                          type="button"
                          class="nui-task-block-delete-btn"
                          title="刪除此區塊"
                          onClick={() => handleTaskBlockDelete(idx)}
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <polyline points="3 6 5 6 21 6" />
                            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                          </svg>
                        </button>
                      </div>

                      {/* 1. 程式碼區塊：完整語法高亮、行號與語言切換 */}
                      {b.type === 'code' && (
                        <CodeBlockItem
                          block={b}
                          index={idx}
                          onUpdate={(i, content, meta) => handleTaskBlockUpdate(idx, content, meta)}
                          onDeleteBlock={() => handleTaskBlockDelete(idx)}
                          onSelectAll={handleSelectAllTaskBlocks}
                        />
                      )}

                      {/* 2. 圖片區塊：高質感等比預覽卡片 */}
                      {b.type === 'image' && (() => {
                        const rawImageUrl = (b.content || '').trim();
                        const safeImageSrc = rawImageUrl
                          ? (isSafeMediaUrl(rawImageUrl) ? rawImageUrl : '')
                          : 'https://images.unsplash.com/photo-1506744038136-46273834b3fb?w=800&auto=format&fit=crop';
                        return (
                          <div class="nui-task-image-card">
                            {safeImageSrc ? (
                              <img
                                src={safeImageSrc}
                                alt={b.meta?.alt || '任務圖片'}
                                class="nui-task-image-element"
                                loading="lazy"
                              />
                            ) : (
                              <div class="nui-task-image-fallback">圖片網址不安全或無法載入</div>
                            )}
                            <div class="nui-task-image-footer">
                              <span class="nui-task-image-caption">{b.meta?.alt || '任務圖片'}</span>
                            </div>
                          </div>
                        );
                      })()}

                      {/* 3. 卡片 / 子頁面區塊 */}
                      {(b.type === 'card' || b.type === 'page') && (
                        <CardBlockItem
                          block={b}
                          index={idx}
                          onUpdate={(i, content, meta) => handleTaskBlockUpdate(idx, content, meta)}
                          onDrillDown={(subDocId, title) => {
                            toastMessage.value = { text: `開啟子頁面：「${title}」` };
                            if (subDocId) onSelectDoc(subDocId);
                          }}
                          onDeleteBlock={() => handleTaskBlockDelete(idx)}
                        />
                      )}

                      {/* 4. 檔案附件區塊 */}
                      {b.type === 'attachment' && (
                        <div class="nui-task-attachment-card">
                          <div class="attachment-icon">
                            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                              <polyline points="14 2 14 8 20 8" />
                            </svg>
                          </div>
                          <div class="attachment-info">
                            <input
                              type="text"
                              class="attachment-filename-input"
                              value={b.meta?.fileName || '任務規格說明書.pdf'}
                              onInput={(e) => {
                                const val = (e.target as HTMLInputElement).value;
                                handleTaskBlockUpdate(idx, b.content, { fileName: val });
                              }}
                              onKeyDown={(e) => {
                                if ((e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A')) {
                                  const target = e.target as HTMLInputElement;
                                  if (target.selectionStart === 0 && target.selectionEnd === target.value.length) {
                                    e.preventDefault();
                                    handleSelectAllTaskBlocks();
                                  }
                                }
                              }}
                            />
                            <span class="attachment-filesize">{b.meta?.fileSize || '1.2 MB • 已上傳'}</span>
                          </div>
                          <div class="attachment-actions">
                            <button
                              type="button"
                              class="attachment-btn"
                              title="下載 / 檢視附件"
                              onClick={() => {
                                toastMessage.value = { text: `已準備下載附件：${b.meta?.fileName || '檔案'}` };
                              }}
                            >
                              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                                <polyline points="7 10 12 15 17 10" />
                                <line x1="12" y1="15" x2="12" y2="3" />
                              </svg>
                            </button>
                          </div>
                        </div>
                      )}

                      {/* 5. 表格區塊 */}
                      {b.type === 'table' && (
                        <TableBlockItem
                          block={b}
                          index={idx}
                          onUpdate={(i, content, meta) => handleTaskBlockUpdate(idx, content, meta)}
                          onDeleteBlock={() => handleTaskBlockDelete(idx)}
                          onInsertKanbanBlockBelow={(tblIdx, kanbanBlock) => {
                            const updated = [...taskBlocks];
                            updated.splice(tblIdx + 1, 0, kanbanBlock);
                            setTaskBlocks(updated);
                            void saveTaskBlocksToDoc(activeDetailTask, updated);
                          }}
                        />
                      )}

                      {/* 5.5 Kanban 看板區塊 */}
                      {b.type === 'kanban' && (
                        <KanbanBlockItem
                          block={b}
                          index={idx}
                          onUpdate={(i, content, meta) => handleTaskBlockUpdate(idx, content, meta)}
                          onDeleteBlock={() => handleTaskBlockDelete(idx)}
                        />
                      )}

                      {/* 6. 數學公式區塊 (TeX) */}
                      {b.type === 'math' && (
                        <div class="nui-task-math-card">
                          <div class="math-header">
                            <span class="math-badge">TeX 公式</span>
                          </div>
                          <textarea
                            class="math-input"
                            value={b.content || 'E = mc^2'}
                            onInput={(e) => {
                              const val = (e.target as HTMLTextAreaElement).value;
                              handleTaskBlockUpdate(idx, val);
                            }}
                            onKeyDown={(e) => {
                              if ((e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A')) {
                                const target = e.target as HTMLTextAreaElement;
                                if (target.selectionStart === 0 && target.selectionEnd === target.value.length) {
                                  e.preventDefault();
                                  handleSelectAllTaskBlocks();
                                }
                              }
                            }}
                            placeholder="輸入 LaTeX 公式代碼..."
                          />
                          <div class="math-preview">
                            <code>$${b.content || 'E = mc^2'}$$</code>
                          </div>
                        </div>
                      )}

                      {/* 7. Mermaid 圖表區塊 */}
                      {b.type === 'mermaid' && (
                        <div class="nui-task-mermaid-card">
                          <div class="mermaid-header">
                            <span class="mermaid-badge">Mermaid 圖表</span>
                          </div>
                          <textarea
                            class="mermaid-input"
                            value={b.content || 'graph LR\n  A[待處理] --> B[進行中] --> C[已完成]'}
                            onInput={(e) => {
                              const val = (e.target as HTMLTextAreaElement).value;
                              handleTaskBlockUpdate(idx, val);
                            }}
                            onKeyDown={(e) => {
                              if ((e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A')) {
                                const target = e.target as HTMLTextAreaElement;
                                if (target.selectionStart === 0 && target.selectionEnd === target.value.length) {
                                  e.preventDefault();
                                  handleSelectAllTaskBlocks();
                                }
                              }
                            }}
                            placeholder="輸入 Mermaid 流程圖語法..."
                          />
                        </div>
                      )}

                      {/* 8. 白板區塊 */}
                      {b.type === 'whiteboard' && (
                        <div class="nui-task-whiteboard-card">
                          <div class="whiteboard-placeholder">
                            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                              <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                              <circle cx="8.5" cy="8.5" r="1.5" />
                              <polyline points="21 15 16 10 5 21" />
                            </svg>
                            <span>自由白板草圖區域</span>
                          </div>
                        </div>
                      )}

                      {/* 9. 待辦事項區塊 (Todo) */}
                      {b.type === 'todo' && (
                        <div class="nui-task-todo-row">
                          <span
                            class={`nui-task-check ${b.meta?.checked ? 'checked' : ''}`}
                            onClick={() => {
                              const next = !b.meta?.checked;
                              handleTaskBlockUpdate(idx, b.content, { checked: next });
                            }}
                          >
                            {b.meta?.checked && (
                              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                                <polyline points="20 6 9 17 4 12" />
                              </svg>
                            )}
                          </span>
                          <input
                            type="text"
                            class={`todo-input ${b.meta?.checked ? 'checked' : ''}`}
                            value={b.content || ''}
                            placeholder="輸入待辦子步驟..."
                            onInput={(e) => {
                              const val = (e.target as HTMLInputElement).value;
                              handleTaskBlockUpdate(idx, val);
                            }}
                            onKeyDown={(e) => {
                              if ((e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A')) {
                                const target = e.target as HTMLInputElement;
                                if (target.selectionStart === 0 && target.selectionEnd === target.value.length) {
                                  e.preventDefault();
                                  handleSelectAllTaskBlocks();
                                }
                              }
                            }}
                          />
                        </div>
                      )}

                      {/* 10. 一般文字段落 / 其他 */}
                      {b.type !== 'code' &&
                        b.type !== 'image' &&
                        b.type !== 'card' &&
                        b.type !== 'page' &&
                        b.type !== 'attachment' &&
                        b.type !== 'table' &&
                        b.type !== 'kanban' &&
                        b.type !== 'math' &&
                        b.type !== 'mermaid' &&
                        b.type !== 'whiteboard' &&
                        b.type !== 'todo' && (
                          <div class="nui-task-paragraph-row">
                            <textarea
                              class="paragraph-textarea"
                              value={b.content || ''}
                              placeholder="輸入段落內文或備註..."
                              rows={Math.max(1, (b.content || '').split('\n').length)}
                              onInput={(e) => {
                                const val = (e.target as HTMLTextAreaElement).value;
                                handleTaskBlockUpdate(idx, val);
                              }}
                              onKeyDown={(e) => {
                                if ((e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A')) {
                                  const target = e.target as HTMLTextAreaElement;
                                  if (target.selectionStart === 0 && target.selectionEnd === target.value.length) {
                                    e.preventDefault();
                                    handleSelectAllTaskBlocks();
                                  }
                                }
                              }}
                            />
                          </div>
                        )}
                    </div>
                  );
                })}

                {/* 底部新增按鈕：點擊即可快速插入文字段落，或引導使用右側面板 */}
                <div class="nui-task-canvas-add-row">
                  <button
                    type="button"
                    class="nui-task-add-block-btn"
                    onClick={() => handleTaskInsertItem('paragraph')}
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <line x1="12" y1="5" x2="12" y2="19" />
                      <line x1="5" y1="12" x2="19" y2="12" />
                    </svg>
                    <span>新增段落（或點擊右側面板直接插入代碼塊、卡片、圖片、附件）</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* 3. 右側完整功能「插入 / 格式 / 樣式 / 資訊」檢查器面板 (直接複用 InspectorPanel) */}
          {showFormatPanel && (
            <InspectorPanel
              activeTab={activeInsertTab}
              onTabChange={(tab) => setActiveInsertTab(tab)}
              document={virtualTaskDoc}
              currentBlock={virtualTaskDoc.blocks[0]}
              onInsertItem={handleTaskInsertItem}
              onApplyFormat={handleTaskApplyFormat}
              onApplyFont={(font) => {
                setTaskCanvasStyle((prev) => ({ ...prev, docFont: font }));
                toastMessage.value = { text: `已切換字型為：${font}` };
              }}
              onApplyDocStyle={(updates) => {
                setTaskCanvasStyle((prev) => ({
                  ...prev,
                  docBg: updates.docBg !== undefined ? updates.docBg : prev.docBg,
                  docTextColor: updates.docTextColor !== undefined ? updates.docTextColor : prev.docTextColor,
                  docCover: updates.docCover !== undefined ? updates.docCover : prev.docCover,
                  docFont: updates.docFont !== undefined ? updates.docFont : prev.docFont,
                  dividerStyle: updates.dividerStyle !== undefined ? updates.dividerStyle : prev.dividerStyle,
                  themePreset: updates.themePreset !== undefined ? updates.themePreset : prev.themePreset,
                  fullWidth: updates.fullWidth !== undefined ? updates.fullWidth : prev.fullWidth,
                }));
              }}
              onOpenAI={() => {
                setShowFormatPanel(false);
                showAISidebar.value = true;
              }}
              onClose={() => setShowFormatPanel(false)}
            />
          )}

          {/* 任務右鍵選單 (視圖 A) */}
          <TaskContextMenu
            state={taskContextMenu}
            folders={workspaceMeta.value?.folders || []}
            onClose={() => setTaskContextMenu(null)}
            onOpenTask={(task) => {
              handleOpenTaskDetail(task);
            }}
            onToggleComplete={handleToggleTask}
            onToggleCancel={handleToggleCancelTask}
            onChangeSchedule={handleChangeTaskSchedule}
            onChangeDueDate={handleChangeTaskDueDate}
            onChangeReminder={handleChangeTaskReminder}
            onMoveCategory={handleMoveTaskCategory}
            onDeleteTask={handleDeleteTask}
          />
        </div>
        {newTaskModalNode}
      </div>
    );
  }

  // ==============================================================
  // 視圖 B：任務中心主頁面（移除重複全域頂欄，將任務篩選融入面板標題列）
  // ==============================================================
  const activeTabTasks = getCurrentTabTasks();
  const selectedInActiveTab = activeTabTasks.filter((t) => selectedTaskKeys.has(getTaskUniqueKey(t)));
  const allActiveTabSelected = activeTabTasks.length > 0 && selectedInActiveTab.length === activeTabTasks.length;
  const showFloatingBatchBar = (isBatchSelectMode || selectedTaskKeys.size > 0) && !showKanbanBoard;

  return (
    <div class={`nraft-nui-tasks-hub ${showFloatingBatchBar ? 'nraft-nui-tasks-hub--has-floating-bar' : ''}`}>
      {/* 1. 任務標題列：左側圓形 + 任務，中間精簡任務篩選，右側 Segmented Tabs */}
      <div class="nraft-nui-tasks-header">
        <div class="header-left">
          <button
            class="nui-add-task-btn"
            title="新增任務"
            aria-label="新增任務"
            onClick={() => openNewTaskModal()}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </button>
          <h1 class="nui-tasks-title">任務</h1>
          <div class="nui-tasks-filter-pill ws-search-capsule">
            <span class="search-icon ws-search-capsule__icon">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
            </span>
            <input
              type="text"
              placeholder="篩選任務..."
              value={filterQuery}
              onInput={(e) => setFilterQuery((e.target as HTMLInputElement).value)}
              class="topbar-search-input ws-search-capsule__input"
              aria-label="搜尋任務"
            />
            {filterQuery && (
              <button type="button" class="clear-btn ws-search-capsule__clear" onClick={() => setFilterQuery('')} aria-label="清除搜尋">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            )}
          </div>
        </div>

        <div class="header-right">
          <div class="nui-segmented-control" role="tablist" aria-label="任務視圖切換">
            <button
              class={`segmented-tab ${currentTab === 'inbox' ? 'segmented-tab--active' : ''}`}
              role="tab"
              aria-selected={currentTab === 'inbox'}
              onClick={() => setCurrentTab('inbox')}
            >
              收件匣
            </button>
            <button
              class={`segmented-tab ${currentTab === 'today' ? 'segmented-tab--active' : ''}`}
              role="tab"
              aria-selected={currentTab === 'today'}
              onClick={() => setCurrentTab('today')}
            >
              今天
            </button>
            <button
              class={`segmented-tab ${currentTab === 'upcoming' ? 'segmented-tab--active' : ''}`}
              role="tab"
              aria-selected={currentTab === 'upcoming'}
              onClick={() => setCurrentTab('upcoming')}
            >
              即將到來
            </button>
            <button
              class={`segmented-tab ${currentTab === 'all' ? 'segmented-tab--active' : ''}`}
              role="tab"
              aria-selected={currentTab === 'all'}
              onClick={() => setCurrentTab('all')}
            >
              所有任務
            </button>
          </div>

          <button
            type="button"
            class={`nui-kanban-toggle-btn ws-filter-pill ${showKanbanBoard ? 'active is-active' : ''}`}
            onClick={() => setShowKanbanBoard(!showKanbanBoard)}
            title="切換看板視圖 (Kanban Board)"
            aria-label="切換看板視圖"
            aria-pressed={showKanbanBoard}
          >
            看板
          </button>

          <div class="nui-more-wrap">
            <button
              class="nui-more-btn"
              onClick={() => setShowMoreMenu(!showMoreMenu)}
              title="更多選項"
              aria-label="更多選項"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="1" />
                <circle cx="19" cy="12" r="1" />
                <circle cx="5" cy="12" r="1" />
              </svg>
            </button>
            {showMoreMenu && (
              <div class="nui-more-dropdown ws-popover-menu">
                <div class="dropdown-item ws-popover-menu__item" onClick={loadAllTasks}>
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="23 4 23 10 17 10" />
                    <polyline points="1 20 1 14 7 14" />
                    <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
                  </svg>
                  <span>重新整理</span>
                </div>
                <div
                  class="dropdown-item ws-popover-menu__item"
                  onClick={() => {
                    setCurrentTab('all');
                    setShowMoreMenu(false);
                  }}
                >
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <line x1="8" y1="6" x2="21" y2="6" />
                    <line x1="8" y1="12" x2="21" y2="12" />
                    <line x1="8" y1="18" x2="21" y2="18" />
                    <line x1="3" y1="6" x2="3.01" y2="6" />
                    <line x1="3" y1="12" x2="3.01" y2="12" />
                    <line x1="3" y1="18" x2="3.01" y2="18" />
                  </svg>
                  <span>檢視所有待辦 ({tasks.length})</span>
                </div>
                <div
                  class="dropdown-item ws-popover-menu__item"
                  onClick={() => {
                    setIsBatchSelectMode(!isBatchSelectMode);
                    if (isBatchSelectMode) setSelectedTaskKeys(new Set());
                    setShowMoreMenu(false);
                  }}
                >
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <rect x="3" y="3" width="18" height="18" rx="3" />
                    <polyline points="9 12 11 14 15 10" />
                  </svg>
                  <span>{isBatchSelectMode ? '結束批量選擇' : '批量選擇任務'}</span>
                </div>
                {(() => {
                  const tabTasks = getCurrentTabTasks();
                  if (tabTasks.length === 0) return null;
                  const allTabSelected = tabTasks.every((t) => selectedTaskKeys.has(getTaskUniqueKey(t)));
                  return (
                    <div
                      class="dropdown-item ws-popover-menu__item"
                      data-testid="more-menu-select-all-btn"
                      onClick={() => {
                        handleSelectAllTasksInList(tabTasks);
                        setShowMoreMenu(false);
                      }}
                    >
                      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                        <rect x="3" y="3" width="14" height="14" rx="2.5" />
                        <polyline points="7 10 9.5 12.5 14 8" />
                        <path d="M21 7v12a2 2 0 0 1-2 2H7" />
                      </svg>
                      <span>{allTabSelected ? '取消全選任務' : `一鍵全選任務 (${tabTasks.length})`}</span>
                    </div>
                  );
                })()}
                {selectedTaskKeys.size > 0 && (
                  <div
                    class="dropdown-item dropdown-item--danger ws-popover-menu__item ws-popover-menu__item--danger"
                    onClick={() => {
                      const selectedList = tasks.filter((t) => selectedTaskKeys.has(getTaskUniqueKey(t)));
                      void handleBatchDeleteTasks(selectedList);
                    }}
                  >
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                      <polyline points="3 6 5 6 21 6" />
                      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                    </svg>
                    <span>批量刪除已選取 ({selectedTaskKeys.size})</span>
                  </div>
                )}
                {tasks.length > 0 && (
                  <div
                    class="dropdown-item dropdown-item--danger ws-popover-menu__item ws-popover-menu__item--danger"
                    onClick={() => {
                      void handleBatchDeleteTasks(filteredTasks);
                    }}
                  >
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                      <polyline points="3 6 5 6 21 6" />
                      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                    </svg>
                    <span>批量刪除全部任務 ({filteredTasks.length})</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ============================================================== */}
      {/* 3. 主內容區域 */}
      {/* ============================================================== */}
      <div class="nraft-nui-tasks-content">
        {/* Gemini 風格行內快速新增任務膠囊列（Enter 一鍵建立） */}
        <div class="nui-tasks-quick-add-bar" data-testid="tasks-quick-add-bar">
          <span class="nui-tasks-quick-add-bar__icon" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </span>
          <input
            type="text"
            class="nui-tasks-quick-add-bar__input"
            data-testid="tasks-quick-add-input"
            aria-label="快速新增任務"
            placeholder="快速新增任務，按 Enter 一鍵建立..."
            value={quickAddTitle}
            disabled={isCreatingTask}
            onInput={(e) => setQuickAddTitle((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.isComposing) {
                e.preventDefault();
                handleQuickAddSubmit();
              }
            }}
          />
          <button
            type="button"
            class="nui-tasks-quick-add-bar__schedule-pill"
            title="點擊切換快速排程日期"
            onClick={() => {
              const curIdx = SCHEDULE_OPTIONS.indexOf(quickAddSchedule);
              const nextOpt = SCHEDULE_OPTIONS[(curIdx + 1) % SCHEDULE_OPTIONS.length];
              setQuickAddSchedule(nextOpt);
            }}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
              <line x1="16" y1="2" x2="16" y2="6" />
              <line x1="8" y1="2" x2="8" y2="6" />
              <line x1="3" y1="10" x2="21" y2="10" />
            </svg>
            <span>{currentTab === 'today' ? '今天' : quickAddSchedule}</span>
          </button>
          <button
            type="button"
            class="nui-tasks-quick-add-bar__submit"
            data-testid="tasks-quick-add-submit"
            disabled={!quickAddTitle.trim() || isCreatingTask}
            onClick={handleQuickAddSubmit}
          >
            {isCreatingTask ? '建立中...' : '新增'}
          </button>
        </div>

        {/* Kanban 看板視圖 (Todo / In Progress / Done 三欄拖放看板，零 inline style) */}
        {showKanbanBoard && (
          <div
            class="nui-tasks-kanban-board"
            data-testid="nui-tasks-kanban-board"
          >
            {(
              [
                { id: 'todo', title: '待辦 (Todo)' },
                { id: 'in_progress', title: '進行中 (In Progress)' },
                { id: 'done', title: '已完成 (Done)' },
              ] as const
            ).map((col) => {
              const colTasks = filteredTasks.filter((t) => getTaskKanbanColumn(t) === col.id);
              return (
                <div
                  key={col.id}
                  class={`nui-kanban-column nui-kanban-column--${col.id}`}
                  data-column={col.id}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    handleKanbanDrop(col.id);
                  }}
                >
                  <div class="nui-kanban-column__header">
                    <span class="nui-kanban-column__title">{col.title}</span>
                    <span class="nui-kanban-column__count ws-count-pill">
                      {colTasks.length}
                    </span>
                  </div>
                  <div class="nui-kanban-column__cards">
                    {colTasks.map((t) => {
                      const isStandalone = isStandaloneTaskItem(t);
                      const scheduleLabel = formatTaskScheduleLabel(t.scheduledIso, t.schedule, nowRef);
                      return (
                      <div
                        key={`kb-${t.docId}-${t.blockId}`}
                        class={`nui-kanban-card ${t.checked ? 'nui-kanban-card--done' : ''}`}
                        data-testid={`kanban-card-${t.docId}-${t.blockId}`}
                        draggable={true}
                        onDragStart={() => setDraggedKanbanTask(t)}
                        onClick={() => {
                          handleOpenTaskDetail(t);
                        }}
                      >
                        <div class="nui-kanban-card__header">
                          <span class="nui-kanban-card__title">
                            {t.content || '新任務'}
                          </span>
                          {scheduleLabel && (
                            <span class="nui-kanban-card__schedule">{scheduleLabel}</span>
                          )}
                        </div>
                        <div class="nui-kanban-card__footer">
                          {!isStandalone ? (
                            <button
                              type="button"
                              class="nui-task-source-pill"
                              data-testid={`kanban-source-pill-${t.docId}-${t.blockId}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleJumpToSourceNote(t);
                              }}
                            >
                              <span>{t.docTitle}</span>
                            </button>
                          ) : (
                            <span />
                          )}
                          <select
                            class="nui-kanban-status-select"
                            data-testid={`kanban-status-select-${t.docId}-${t.blockId}`}
                            aria-label={`切換「${t.content || '新任務'}」狀態`}
                            value={col.id}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => {
                              e.stopPropagation();
                              const nextCol = (e.target as HTMLSelectElement).value as 'todo' | 'in_progress' | 'done';
                              void handleChangeTaskStatus(t, nextCol);
                            }}
                          >
                            <option value="todo">待辦</option>
                            <option value="in_progress">進行中</option>
                            <option value="done">已完成</option>
                          </select>
                        </div>
                      </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Tab 1: 收件匣 (Inbox) */}
        {currentTab === 'inbox' && (
          <div class="task-inbox-view nui-tasks-tonal-group">
            {inboxTasks.length > 0 && (
              <div class="nui-tasks-batch-header">
                <div class="nui-tasks-batch-header__title-wrap">
                  {(isBatchSelectMode || selectedTaskKeys.size > 0) && renderTaskMasterCheckbox(inboxTasks)}
                  <span class="nui-tasks-batch-header__title">收件匣任務</span>
                  <span class="ws-count-pill">{inboxTasks.length}</span>
                </div>
                {renderTaskBatchToolbar(inboxTasks)}
              </div>
            )}
            {inboxTasks.length > 0 ? (
              <div class="nui-inbox-task-rows">
                {inboxTasks.map((t, index) => {
                  const isRowSelected = selectedTaskKeys.has(getTaskUniqueKey(t));
                  const activeBatch = isBatchSelectMode || selectedTaskKeys.size > 0;
                  return (
                  <div
                    key={`${t.docId}-${t.blockId}`}
                    class={`nui-inbox-task-row ${index === 0 && !activeBatch ? 'nui-inbox-task-row--highlighted' : ''} ${isRowSelected ? 'nui-inbox-task-row--highlighted nui-inbox-task-row--selected' : ''} ${t.canceled ? 'nui-inbox-task-row--canceled' : ''}`}
                    onClick={(e) => {
                      if (activeBatch || e.shiftKey || e.metaKey || e.ctrlKey) {
                        e.preventDefault();
                        e.stopPropagation();
                        handleToggleSelectTask(t, index, inboxTasks, e.shiftKey);
                        return;
                      }
                      handleOpenTaskDetail(t);
                    }}
                    onContextMenu={(e) => handleTaskContextMenu(e as any, t)}
                    title="點擊進入詳細頁面（Shift+點擊可批量多選，右鍵開啟任務選單）"
                  >
                    <div class="nui-inbox-task-row__left">
                      {activeBatch && (
                        <input
                          type="checkbox"
                          class="nui-task-batch-checkbox"
                          data-testid="task-batch-checkbox"
                          checked={isRowSelected}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleSelectTask(t, index, inboxTasks, (e as MouseEvent).shiftKey);
                          }}
                        />
                      )}
                      <span
                        class={`nui-task-check ${t.checked ? 'checked' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleTask(t);
                        }}
                      >
                        {t.checked && (
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                        )}
                      </span>
                      <span class={`nui-task-text ${t.checked ? 'checked' : ''} ${t.canceled ? 'canceled' : ''}`}>
                        {t.content || '新任務'}
                      </span>
                      {renderTaskRowBadges(t)}
                    </div>
                    <div class="nui-inbox-task-row__actions">
                      <button
                        type="button"
                        class="nui-task-schedule-trigger-btn"
                        data-testid={`task-inline-schedule-btn-${t.docId}-${t.blockId}`}
                        title="設定排程、截止日與提醒"
                        aria-label="設定排程、截止日與提醒"
                        onClick={(e) => {
                          e.stopPropagation();
                          openInlineScheduleEditor(t);
                        }}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                          <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                          <line x1="16" y1="2" x2="16" y2="6" />
                          <line x1="8" y1="2" x2="8" y2="6" />
                          <line x1="3" y1="10" x2="21" y2="10" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        class="nui-task-more-menu-btn"
                        title="更多動作 (右鍵選單)"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleTaskContextMenu(e as any, t);
                        }}
                      >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                          <circle cx="12" cy="12" r="1.5" />
                          <circle cx="19" cy="12" r="1.5" />
                          <circle cx="5" cy="12" r="1.5" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        class="nui-task-enter-circle-btn"
                        title="進入任務收件匣"
                      >
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                          <line x1="5" y1="12" x2="19" y2="12" />
                          <polyline points="12 5 19 12 12 19" />
                        </svg>
                      </button>
                      {renderInlineSchedulePopover(t)}
                    </div>
                  </div>
                  );
                })}
              </div>
            ) : (
              <div
                class="nui-tasks-empty-card ws-empty-state"
                onClick={() => openNewTaskModal()}
              >
                <div class="empty-card-message ws-empty-state__subtitle">你的收件匣已清空！點擊新增任務。</div>
              </div>
            )}
          </div>
        )}

        {/* Tab 2: 今天 (Today) */}
        {currentTab === 'today' && (() => {
          const todayTasks = todayTasksList;
          return (
            <div class="task-today-view nui-tasks-tonal-group">
              {todayTasks.length > 0 && (
                <div class="nui-tasks-batch-header">
                  <div class="nui-tasks-batch-header__title-wrap">
                    {(isBatchSelectMode || selectedTaskKeys.size > 0) && renderTaskMasterCheckbox(todayTasks)}
                    <span class="nui-tasks-batch-header__title">今日任務</span>
                    <span class="ws-count-pill">{todayTasks.length}</span>
                  </div>
                  {renderTaskBatchToolbar(todayTasks)}
                </div>
              )}
              {todayTasks.length > 0 && (
                <div class="nui-inbox-task-rows nui-inbox-task-rows--spaced">
                  {todayTasks.map((t, index) => {
                    const isRowSelected = selectedTaskKeys.has(getTaskUniqueKey(t));
                    const activeBatch = isBatchSelectMode || selectedTaskKeys.size > 0;
                    return (
                    <div
                      key={`today-${t.docId}-${t.blockId}`}
                      class={`nui-inbox-task-row ${isRowSelected ? 'nui-inbox-task-row--highlighted nui-inbox-task-row--selected' : ''}`}
                      onClick={(e) => {
                        if (activeBatch || e.shiftKey || e.metaKey || e.ctrlKey) {
                          e.preventDefault();
                          e.stopPropagation();
                          handleToggleSelectTask(t, index, todayTasks, e.shiftKey);
                          return;
                        }
                        handleOpenTaskDetail(t);
                      }}
                    >
                      <div class="nui-inbox-task-row__left">
                        {activeBatch && (
                          <input
                            type="checkbox"
                            class="nui-task-batch-checkbox"
                            data-testid="task-batch-checkbox"
                            checked={isRowSelected}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleSelectTask(t, index, todayTasks, (e as MouseEvent).shiftKey);
                            }}
                          />
                        )}
                        <span
                          class={`nui-task-check ${t.checked ? 'checked' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleTask(t);
                          }}
                        >
                          {t.checked && (
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                              <polyline points="20 6 9 17 4 12" />
                            </svg>
                          )}
                        </span>
                        <span class={`nui-task-text ${t.checked ? 'checked' : ''}`}>{t.content}</span>
                        {renderTaskRowBadges(t)}
                      </div>
                      <div class="nui-inbox-task-row__actions">
                        <button
                          type="button"
                          class="nui-task-schedule-trigger-btn"
                          data-testid={`task-inline-schedule-btn-${t.docId}-${t.blockId}`}
                          title="設定排程、截止日與提醒"
                          aria-label="設定排程、截止日與提醒"
                          onClick={(e) => {
                            e.stopPropagation();
                            openInlineScheduleEditor(t);
                          }}
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                            <line x1="16" y1="2" x2="16" y2="6" />
                            <line x1="8" y1="2" x2="8" y2="6" />
                            <line x1="3" y1="10" x2="21" y2="10" />
                          </svg>
                        </button>
                        {renderInlineSchedulePopover(t)}
                      </div>
                    </div>
                    );
                  })}
                </div>
              )}
              <div
                class="nui-tasks-empty-card ws-empty-state"
                onClick={() => openNewTaskModal('今天')}
              >
                <div class="empty-card-message ws-empty-state__subtitle">
                  {todayTasks.length > 0 ? '點擊新增更多今日待辦任務。' : '今天沒有待辦任務。點擊即可新增任務。'}
                </div>
              </div>
            </div>
          );
        })()}

        {/* Tab 3: 即將到來 (Upcoming) */}
        {currentTab === 'upcoming' && (() => {
          const upcomingTasks = upcomingTasksList;
          return (
            <div class="task-upcoming-view nui-tasks-tonal-group">
              {upcomingTasks.length > 0 && (
                <div class="nui-tasks-batch-header">
                  <div class="nui-tasks-batch-header__title-wrap">
                    {(isBatchSelectMode || selectedTaskKeys.size > 0) && renderTaskMasterCheckbox(upcomingTasks)}
                    <span class="nui-tasks-batch-header__title">即將到來</span>
                    <span class="ws-count-pill">{upcomingTasks.length}</span>
                  </div>
                  {renderTaskBatchToolbar(upcomingTasks)}
                </div>
              )}
              {upcomingTasks.length > 0 && (
                <div class="nui-inbox-task-rows nui-inbox-task-rows--spaced">
                  {upcomingTasks.map((t, index) => {
                    const isRowSelected = selectedTaskKeys.has(getTaskUniqueKey(t));
                    const activeBatch = isBatchSelectMode || selectedTaskKeys.size > 0;
                    return (
                    <div
                      key={`upcoming-${t.docId}-${t.blockId}`}
                      class={`nui-inbox-task-row ${isRowSelected ? 'nui-inbox-task-row--highlighted nui-inbox-task-row--selected' : ''}`}
                      onClick={(e) => {
                        if (activeBatch || e.shiftKey || e.metaKey || e.ctrlKey) {
                          e.preventDefault();
                          e.stopPropagation();
                          handleToggleSelectTask(t, index, upcomingTasks, e.shiftKey);
                          return;
                        }
                        handleOpenTaskDetail(t);
                      }}
                    >
                      <div class="nui-inbox-task-row__left">
                        {activeBatch && (
                          <input
                            type="checkbox"
                            class="nui-task-batch-checkbox"
                            data-testid="task-batch-checkbox"
                            checked={isRowSelected}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleSelectTask(t, index, upcomingTasks, (e as MouseEvent).shiftKey);
                            }}
                          />
                        )}
                        <span
                          class={`nui-task-check ${t.checked ? 'checked' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleTask(t);
                          }}
                        >
                          {t.checked && (
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                              <polyline points="20 6 9 17 4 12" />
                            </svg>
                          )}
                        </span>
                        <span class={`nui-task-text ${t.checked ? 'checked' : ''}`}>{t.content}</span>
                        {renderTaskRowBadges(t)}
                      </div>
                      <div class="nui-inbox-task-row__actions">
                        <button
                          type="button"
                          class="nui-task-schedule-trigger-btn"
                          data-testid={`task-inline-schedule-btn-${t.docId}-${t.blockId}`}
                          title="設定排程、截止日與提醒"
                          aria-label="設定排程、截止日與提醒"
                          onClick={(e) => {
                            e.stopPropagation();
                            openInlineScheduleEditor(t);
                          }}
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                            <line x1="16" y1="2" x2="16" y2="6" />
                            <line x1="8" y1="2" x2="8" y2="6" />
                            <line x1="3" y1="10" x2="21" y2="10" />
                          </svg>
                        </button>
                        {renderInlineSchedulePopover(t)}
                      </div>
                    </div>
                    );
                  })}
                </div>
              )}
              <div
                class="nui-tasks-empty-card ws-empty-state"
                onClick={() => openNewTaskModal()}
              >
                <div class="empty-card-message ws-empty-state__subtitle">
                  {upcomingTasks.length > 0 ? '點擊排程更多即將到來的任務。' : '沒有即將到來的任務。'}
                </div>
              </div>
            </div>
          );
        })()}

        {/* Tab 4: 所有任務 (All Tasks) */}
        {currentTab === 'all' && (
          <div class="task-all-sections-view">
            {/* 區塊 1：收件匣 */}
            <div class="task-accordion-section nui-tasks-tonal-group">
              <div
                class="accordion-header nui-tasks-batch-header nui-tasks-batch-header--sticky"
                onClick={() => setCollapseSections({ ...collapseSections, inbox: !collapseSections.inbox })}
              >
                {(isBatchSelectMode || selectedTaskKeys.size > 0) && filteredTasks.length > 0 && renderTaskMasterCheckbox(filteredTasks)}
                <span class={`chevron ${collapseSections.inbox ? 'is-collapsed' : ''}`}>
                  <svg
                    width="17"
                    height="17"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <polyline points="6 9 12 15 18 9" />
                  </svg>
                </span>
                <span class="section-title">收件匣</span>
                <span class="ws-count-pill">{filteredTasks.length}</span>
                <div class="nui-section-more-wrap">
                  <button
                    type="button"
                    class="more-dot nui-section-more-btn"
                    data-testid="inbox-section-more-btn"
                    title="收件匣批量管理選單"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowInboxSectionMenu(!showInboxSectionMenu);
                    }}
                  >
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <circle cx="12" cy="12" r="1" />
                      <circle cx="19" cy="12" r="1" />
                      <circle cx="5" cy="12" r="1" />
                    </svg>
                  </button>

                  {showInboxSectionMenu && (
                    <div
                      class="nui-more-dropdown nui-inbox-section-dropdown ws-popover-menu"
                      data-testid="inbox-section-dropdown"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div
                        class="dropdown-item ws-popover-menu__item"
                        onClick={() => {
                          setIsBatchSelectMode(!isBatchSelectMode);
                          if (isBatchSelectMode) setSelectedTaskKeys(new Set());
                          setShowInboxSectionMenu(false);
                        }}
                      >
                        <span>{isBatchSelectMode ? '結束批量選擇' : '開啟批量選擇'}</span>
                      </div>
                      <div
                        class="dropdown-item ws-popover-menu__item"
                        data-testid="inbox-section-select-all-btn"
                        onClick={() => {
                          handleSelectAllTasksInList(filteredTasks);
                          setShowInboxSectionMenu(false);
                        }}
                      >
                        <span>
                          {filteredTasks.length > 0 && filteredTasks.every((t) => selectedTaskKeys.has(getTaskUniqueKey(t)))
                            ? '取消全選收件匣任務'
                            : `一鍵全選收件匣任務 (${filteredTasks.length})`}
                        </span>
                      </div>
                      {selectedTaskKeys.size > 0 && (
                        <div
                          class="dropdown-item dropdown-item--danger ws-popover-menu__item ws-popover-menu__item--danger"
                          onClick={() => {
                            const selectedList = filteredTasks.filter((t) => selectedTaskKeys.has(getTaskUniqueKey(t)));
                            void handleBatchDeleteTasks(selectedList);
                          }}
                        >
                          <span>批量刪除已選取 ({selectedTaskKeys.size})</span>
                        </div>
                      )}
                      {filteredTasks.some((t) => t.checked) && (
                        <div
                          class="dropdown-item dropdown-item--danger ws-popover-menu__item ws-popover-menu__item--danger"
                          onClick={() => {
                            const completedList = filteredTasks.filter((t) => t.checked);
                            void handleBatchDeleteTasks(completedList);
                          }}
                        >
                          <span>批量刪除已完成 ({filteredTasks.filter((t) => t.checked).length})</span>
                        </div>
                      )}
                      {filteredTasks.length > 0 && (
                        <div
                          class="dropdown-item dropdown-item--danger ws-popover-menu__item ws-popover-menu__item--danger"
                          onClick={() => {
                            void handleBatchDeleteTasks(filteredTasks);
                          }}
                        >
                          <span>清空收件匣全部任務 ({filteredTasks.length})</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {renderTaskBatchToolbar(filteredTasks)}
              </div>

              {!collapseSections.inbox && (
                <div class="nui-inbox-task-rows">
                  {filteredTasks.map((t, index) => {
                    const isRowSelected = selectedTaskKeys.has(getTaskUniqueKey(t));
                    const activeBatch = isBatchSelectMode || selectedTaskKeys.size > 0;
                    return (
                    <div
                      key={`${t.docId}-${t.blockId}`}
                      class={`nui-inbox-task-row ${index === 0 && !activeBatch ? 'nui-inbox-task-row--highlighted' : ''} ${isRowSelected ? 'nui-inbox-task-row--highlighted nui-inbox-task-row--selected' : ''} ${t.canceled ? 'nui-inbox-task-row--canceled' : ''}`}
                      onClick={(e) => {
                        if (activeBatch || e.shiftKey || e.metaKey || e.ctrlKey) {
                          e.preventDefault();
                          e.stopPropagation();
                          handleToggleSelectTask(t, index, filteredTasks, e.shiftKey);
                          return;
                        }
                        handleOpenTaskDetail(t);
                      }}
                      onContextMenu={(e) => handleTaskContextMenu(e as any, t)}
                      title="點擊進入任務收件匣詳細頁面（Shift+點擊可批量多選，右鍵開啟任務選單）"
                    >
                      <div class="nui-inbox-task-row__left">
                        {activeBatch && (
                          <input
                            type="checkbox"
                            class="nui-task-batch-checkbox"
                            data-testid="task-batch-checkbox"
                            checked={isRowSelected}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleSelectTask(t, index, filteredTasks, (e as MouseEvent).shiftKey);
                            }}
                          />
                        )}
                        <span
                          class={`nui-task-check ${t.checked ? 'checked' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleTask(t);
                          }}
                        >
                          {t.checked && (
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                              <polyline points="20 6 9 17 4 12" />
                            </svg>
                          )}
                        </span>
                        <span class={`nui-task-text ${t.checked ? 'checked' : ''} ${t.canceled ? 'canceled' : ''}`}>
                          {t.content || '新任務'}
                        </span>
                        {renderTaskRowBadges(t)}
                      </div>
                      <div class="nui-inbox-task-row__actions">
                        <button
                          type="button"
                          class="nui-task-schedule-trigger-btn"
                          data-testid={`task-inline-schedule-btn-${t.docId}-${t.blockId}`}
                          title="設定排程、截止日與提醒"
                          aria-label="設定排程、截止日與提醒"
                          onClick={(e) => {
                            e.stopPropagation();
                            openInlineScheduleEditor(t);
                          }}
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                            <line x1="16" y1="2" x2="16" y2="6" />
                            <line x1="8" y1="2" x2="8" y2="6" />
                            <line x1="3" y1="10" x2="21" y2="10" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          class="nui-task-more-menu-btn"
                          title="更多動作 (右鍵選單)"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleTaskContextMenu(e as any, t);
                          }}
                        >
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <circle cx="12" cy="12" r="1.5" />
                            <circle cx="19" cy="12" r="1.5" />
                            <circle cx="5" cy="12" r="1.5" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          class="nui-task-enter-circle-btn"
                          title="開啟任務收件匣"
                        >
                          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <line x1="5" y1="12" x2="19" y2="12" />
                            <polyline points="12 5 19 12 12 19" />
                          </svg>
                        </button>
                        {renderInlineSchedulePopover(t)}
                      </div>
                    </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* 區塊 2：已釘選文件 */}
            <div class="task-accordion-section nui-tasks-tonal-group">
              <div
                class="accordion-header"
                onClick={() => setCollapseSections({ ...collapseSections, pinned: !collapseSections.pinned })}
              >
                <span class={`chevron ${collapseSections.pinned ? 'is-collapsed' : ''}`}>
                  <svg
                    width="17"
                    height="17"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <polyline points="6 9 12 15 18 9" />
                  </svg>
                </span>
                <span class="section-title">已釘選文件</span>
                <span class="more-dot">
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <circle cx="12" cy="12" r="1" />
                    <circle cx="19" cy="12" r="1" />
                    <circle cx="5" cy="12" r="1" />
                  </svg>
                </span>
              </div>

              {!collapseSections.pinned && (
                <div class="nui-tasks-empty-card nui-tasks-compact-empty-card nui-tasks-pinned-card ws-empty-state">
                  <div class="empty-tray-icon ws-empty-state__icon">
                    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                      <line x1="12" y1="17" x2="12" y2="22" />
                      <path d="M5 17h14v-2l-2-3V5a2 2 0 0 0-2-2h-6a2 2 0 0 0-2 2v7l-2 3v2z" />
                    </svg>
                  </div>
                  <div class="empty-card-message ws-empty-state__subtitle">
                    拖放文件以釘選並存取更多詳細資訊
                  </div>
                </div>
              )}
            </div>

            {/* 區塊 3：包含任務的文件 */}
            <div class="task-accordion-section nui-tasks-tonal-group">
              <div
                class="accordion-header"
                onClick={() => setCollapseSections({ ...collapseSections, docTasks: !collapseSections.docTasks })}
              >
                <span class={`chevron ${collapseSections.docTasks ? 'is-collapsed' : ''}`}>
                  <svg
                    width="17"
                    height="17"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <polyline points="6 9 12 15 18 9" />
                  </svg>
                </span>
                <span class="section-title">包含任務的文件</span>
                <span class="ws-count-pill">{docsWithTasksCards.length}</span>
                <span class="more-dot">
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <circle cx="12" cy="12" r="1" />
                    <circle cx="19" cy="12" r="1" />
                    <circle cx="5" cy="12" r="1" />
                  </svg>
                </span>
              </div>

              {!collapseSections.docTasks && (
                <div class="nui-doc-tasks-cards-grid">
                  {docsWithTasksCards.map((card) => (
                    <div
                      key={card.id + card.title}
                      class={`nui-doc-task-card nui-doc-task-card--${card.accent}`}
                      onClick={() => {
                        if (docMeta[card.id]) {
                          onSelectDoc(card.id);
                        } else if (filteredTasks[0]) {
                          sidebarCollapsed.value = true;
                          setActiveDetailTask(filteredTasks[0]);
                        }
                      }}
                    >
                      {/* 左側微縮文件縮圖 + 圓餅進度環 */}
                      <div class="nui-doc-task-card__thumb">
                        <div class="mini-paper-lines">
                          <span class="line line--title" />
                          <span class="line line--full" />
                          <span class="line line--mid" />
                          <span class="line line--short" />
                        </div>
                        <div class="mini-progress-ring">
                          <svg width="22" height="22" viewBox="0 0 24 24">
                            <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-opacity="0.22" stroke-width="2.5" />
                            <path d="M12 3 A9 9 0 0 1 21 12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" />
                          </svg>
                        </div>
                      </div>

                      {/* 右側標題與任務數 */}
                      <div class="nui-doc-task-card__info">
                        <div class="card-doc-title">{card.title}</div>
                        <div class="card-doc-subtitle">{card.count} 個要做的任務</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 批次選取啟動時，底部同步升起毛玻璃懸浮操作列 */}
      {showFloatingBatchBar && (
        <div
          class="ws-floating-bar nui-tasks-floating-bar"
          data-testid="tasks-floating-bar"
          role="region"
          aria-label="任務批次操作列"
        >
          <span class="ws-floating-bar__count">
            已選取 <span class="ws-count-pill ws-count-pill--primary">{selectedInActiveTab.length}</span> 項任務
          </span>
          <span class="ws-floating-bar__divider" aria-hidden="true" />
          <div class="ws-floating-bar__actions">
            <button
              type="button"
              class="ws-floating-bar__btn ws-floating-bar__btn--ghost"
              data-testid="tasks-floating-select-all-btn"
              onClick={() => handleSelectAllTasksInList(activeTabTasks)}
            >
              {allActiveTabSelected ? '取消全選' : `全選 (${activeTabTasks.length})`}
            </button>
            {activeTabTasks.length > 1 && (
              <button
                type="button"
                class="ws-floating-bar__btn ws-floating-bar__btn--ghost"
                data-testid="tasks-floating-invert-btn"
                onClick={() => handleInvertSelectTasksInList(activeTabTasks)}
              >
                反選
              </button>
            )}
            <button
              type="button"
              class="ws-floating-bar__btn ws-floating-bar__btn--danger"
              data-testid="tasks-floating-delete-btn"
              disabled={selectedInActiveTab.length === 0 || isBatchDeleting}
              onClick={() => void handleBatchDeleteTasks(selectedInActiveTab)}
            >
              {isBatchDeleting ? '刪除中...' : `批量刪除 (${selectedInActiveTab.length})`}
            </button>
          </div>
          <button
            type="button"
            class="ws-floating-bar__close"
            data-testid="tasks-floating-close-btn"
            aria-label="結束批次選取"
            title="結束批次選取"
            onClick={() => {
              setSelectedTaskKeys(new Set());
              setIsBatchSelectMode(false);
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      )}

      {/* ============================================================== */}
      {/* 4. 精緻「新任務」懸浮彈窗 (共用元件：支援分類切換、錯誤回饋與建立並開啟) */}
      {/* ============================================================== */}
      {newTaskModalNode}

      {/* 任務右鍵選單 (視圖 B) */}
      <TaskContextMenu
        state={taskContextMenu}
        folders={workspaceMeta.value?.folders || []}
        onClose={() => setTaskContextMenu(null)}
        onOpenTask={(task) => {
          handleOpenTaskDetail(task);
        }}
        onToggleComplete={handleToggleTask}
        onToggleCancel={handleToggleCancelTask}
        onChangeSchedule={handleChangeTaskSchedule}
        onChangeDueDate={handleChangeTaskDueDate}
        onChangeReminder={handleChangeTaskReminder}
        onMoveCategory={handleMoveTaskCategory}
        onDeleteTask={handleDeleteTask}
      />
    </div>
  );
}
