import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import fs from 'node:fs';
import path from 'node:path';
import '../test_helpers';
import { App } from '../../src/app';
import { TasksHub, ExtractedTask } from '../../src/components/Tasks/TasksHub';
import { TaskContextMenu } from '../../src/components/Tasks/TaskContextMenu';
import { CalendarView } from '../../src/components/Calendar/CalendarView';
import { FileExplorer } from '../../src/components/Explorer/FileExplorer';
import { AIAssistant } from '../../src/components/AI/AIAssistant';
import { AuthPage } from '../../src/components/Auth/AuthPage';
import { WorkspaceSettings } from '../../src/components/Settings/WorkspaceSettings';
import { Sidebar } from '../../src/components/Layout/Sidebar';
import { TabBar } from '../../src/components/Layout/TabBar';
import { DeleteFolderConfirmModal } from '../../src/components/Navigation/DeleteFolderConfirmModal';
import { MoveDocModal } from '../../src/components/Navigation/MoveDocModal';
import { MoveFolderModal } from '../../src/components/Navigation/MoveFolderModal';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import { loadLocalConversations } from '../../src/services/aiConversations';
import {
  token,
  currentUser,
  currentWorkspaceId,
  setAuthSession,
  clearAuthSession,
} from '../../src/state/auth';
import {
  workspaceMeta,
  currentDoc,
  currentDocRole,
  sharedDocsCache,
  knownSubDocIds,
  resetWorkspaceDocCaches,
} from '../../src/state/docs';
import {
  activeView,
  activeFolderId,
  activeTag,
  activeTabId,
  openTabs,
  isSharedDocView,
  sidebarCollapsed,
  showAISidebar,
  showCreateWorkspaceModal,
  settingsTargetMenu,
  activeTaskInboxDocId,
  taskCompletedStyle,
  calendarWeekStart,
  appTheme,
  toastMessage,
  mobileExplorerView,
} from '../../src/state/ui';
import { isMobile, updateViewportDimensions } from '../../src/state/responsive';
import {
  installedPlugins,
  customPlugins,
  uninstallPlugin,
  addOrUpdateCustomPlugin,
  removeCustomPlugin,
  refreshPluginsFromServer,
  resetPluginsStateForTest,
} from '../../src/state/plugins';
import {
  buildTodayScheduleString,
  isTaskScheduledForToday,
  doesTaskScheduleMatchCalendarDay,
} from '../../src/utils/taskOverdue';
import type { Document, DocSummary, Folder } from '../../src/types';

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, '../..', relPath), 'utf8');
}

const flushAsync = (ms = 25) => new Promise((r) => setTimeout(r, ms));

// Preact 的 useEffect 於 act() 結束後才排程執行，將 render 與非同步等待拆為兩段 act 才能確實觀察 effect 結果
async function renderAndFlush(vnode: any, target: HTMLElement, waitMs = 30) {
  await act(async () => {
    render(vnode, target);
  });
  await act(async () => {
    await flushAsync(waitMs);
  });
}

describe('全站前端應用層、任務日曆與 UI 巡檢缺陷回歸測試套件 (#12-1 ~ #12-16)', () => {
  let container: HTMLDivElement;
  const origInnerWidth = window.innerWidth;
  const origInnerHeight = window.innerHeight;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    localStorage.clear();
    if (typeof window !== 'undefined') {
      window.location.hash = '';
    }
    vi.restoreAllMocks();

    token.value = 'jwt-audit-test';
    currentUser.value = {
      id: 'usr-audit',
      email: 'alice@nraft.do',
      displayName: 'Alice',
      workspaces: ['ws-alpha', 'ws-beta'],
    };
    currentWorkspaceId.value = 'ws-alpha';
    workspaceMeta.value = {
      workspaceId: 'ws-alpha',
      name: 'Alpha Space',
      folders: [],
      docMeta: {},
      settings: {},
    };
    currentDoc.value = null;
    currentDocRole.value = 'owner';
    resetWorkspaceDocCaches();
    activeView.value = 'explorer';
    activeFolderId.value = 'all';
    activeTag.value = null;
    openTabs.value = [{ id: 'tab-all', title: '所有文件', type: 'all', closable: false }];
    activeTabId.value = 'tab-all';
    isSharedDocView.value = false;
    sidebarCollapsed.value = false;
    showAISidebar.value = false;
    showCreateWorkspaceModal.value = false;
    settingsTargetMenu.value = null;
    activeTaskInboxDocId.value = null;
    taskCompletedStyle.value = 'strikethrough';
    calendarWeekStart.value = 'sunday';
    appTheme.value = 'light';
    toastMessage.value = null;
    mobileExplorerView.value = 'home';

    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1280 });
    Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: 800 });
    updateViewportDimensions();
  });

  afterEach(() => {
    render(null, container);
    if (container.parentNode) container.parentNode.removeChild(container);
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: origInnerWidth });
    Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: origInnerHeight });
    updateViewportDimensions();
    taskCompletedStyle.value = 'strikethrough';
    calendarWeekStart.value = 'sunday';
    appTheme.value = 'light';
    isSharedDocView.value = false;
    showAISidebar.value = false;
    showCreateWorkspaceModal.value = false;
    if (typeof window !== 'undefined') {
      window.location.hash = '';
    }
    localStorage.clear();
    vi.restoreAllMocks();
  });

  // =========================================================================
  // #12-1: 一般筆記內嵌 todo 點擊導向原編輯器，絕不覆寫宿主筆記 blocks[0]
  // =========================================================================
  it('#12-1: TasksHub 點擊一般筆記內嵌 todo 時直接導向原筆記編輯器且不覆寫宿主筆記 blocks[0]', async () => {
    const hostNote: Document = {
      id: 'note-host-1',
      workspaceId: 'ws-alpha',
      folderId: '',
      title: '架構設計長文',
      isTask: false,
      createdAt: 1000,
      updatedAt: 2000,
      blocks: [
        { id: 'blk-h1', type: 'heading', content: '核心架構第一章' },
        { id: 'blk-todo-1', type: 'todo', content: '補齊資料庫索引', meta: { checked: false, category: '收件匣' } },
      ],
    };
    const docMetaMap: Record<string, DocSummary> = {
      'note-host-1': {
        id: 'note-host-1',
        workspaceId: 'ws-alpha',
        folderId: '',
        title: '架構設計長文',
        isTask: false,
        updatedAt: 2000,
      },
    };
    workspaceMeta.value = { workspaceId: 'ws-alpha', name: 'Alpha', folders: [], docMeta: docMetaMap };

    vi.spyOn(LocalDocStore, 'getDoc').mockImplementation(async (id) => (id === 'note-host-1' ? hostNote : null));
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    const onSelectDoc = vi.fn();
    const onSaveDoc = vi.fn();

    await renderAndFlush(
      h(TasksHub, {
        docMeta: docMetaMap,
        onSelectDoc,
        onSaveDoc,
        onNewDoc: vi.fn(),
      }),
      container
    );

    const taskRow = container.querySelector('.nui-inbox-task-row') as HTMLElement;
    expect(taskRow).toBeTruthy();
    expect(taskRow.textContent).toContain('補齊資料庫索引');

    // 點擊該列應跳轉回宿主筆記，絕不進入任務詳細畫布
    await act(async () => {
      taskRow.click();
      await flushAsync();
    });
    expect(onSelectDoc).toHaveBeenCalledWith('note-host-1');
    expect(container.querySelector('.nraft-nui-task-detail-page')).toBeNull();

    // 勾選完成該內嵌 todo 時，宿主筆記 blocks[0] (heading) 與 isTask 必須完好無損
    const checkBtn = container.querySelector('.nui-task-check') as HTMLElement;
    await act(async () => {
      checkBtn.click();
      await flushAsync();
    });
    expect(onSaveDoc).toHaveBeenCalledTimes(1);
    const saved = onSaveDoc.mock.calls[0][0] as Document;
    expect(saved.isTask).toBe(false);
    expect(saved.taskChecked).toBeUndefined();
    expect(saved.blocks[0]).toEqual({ id: 'blk-h1', type: 'heading', content: '核心架構第一章' });
    expect(saved.blocks[1].meta?.checked).toBe(true);
  });

  // =========================================================================
  // #12-2: 獨立任務切換狀態/排程/逾期操作僅更新 blocks[0]，保留子步驟狀態
  // =========================================================================
  it('#12-2: TasksHub 與 CalendarView 操作獨立任務根狀態時，完整保留 blocks[1..N] 子待辦狀態', async () => {
    const yesterday = new Date(Date.now() - 2 * 86400 * 1000);
    const pastIso = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(
      yesterday.getDate()
    ).padStart(2, '0')}`;

    const taskDoc: Document = {
      id: 'task-standalone-1',
      workspaceId: 'ws-alpha',
      folderId: '',
      title: '上線發布檢查',
      isTask: true,
      taskChecked: false,
      taskSchedule: pastIso,
      taskCategory: 'inbox',
      createdAt: 1000,
      updatedAt: 2000,
      blocks: [
        { id: 'blk-root', type: 'todo', content: '上線發布檢查', meta: { checked: false, schedule: pastIso } },
        { id: 'blk-sub-1', type: 'todo', content: '子步驟一（已勾選）', meta: { checked: true, schedule: '2026-12-01' } },
        { id: 'blk-sub-2', type: 'todo', content: '子步驟二（未勾選）', meta: { checked: false } },
      ],
    };
    const docMetaMap: Record<string, DocSummary> = {
      'task-standalone-1': {
        id: 'task-standalone-1',
        folderId: '',
        title: '上線發布檢查',
        isTask: true,
        taskChecked: false,
        taskSchedule: pastIso,
        taskCategory: 'inbox',
        updatedAt: 2000,
      },
    };
    workspaceMeta.value = { workspaceId: 'ws-alpha', name: 'Alpha', folders: [], docMeta: docMetaMap };

    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(taskDoc);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    const onSaveTasks = vi.fn();

    // 1. TasksHub 勾選主任務完成
    await renderAndFlush(
      h(TasksHub, {
        docMeta: docMetaMap,
        onSelectDoc: vi.fn(),
        onSaveDoc: onSaveTasks,
        onNewDoc: vi.fn(),
      }),
      container
    );

    const checkBtn = container.querySelector('.nui-task-check') as HTMLElement;
    await act(async () => {
      checkBtn.click();
    });
    await act(async () => {
      await flushAsync();
    });

    expect(onSaveTasks).toHaveBeenCalledTimes(1);
    const savedFromHub = onSaveTasks.mock.calls[0][0] as Document;
    expect(savedFromHub.blocks[0].meta?.checked).toBe(true);
    expect(savedFromHub.blocks[1].meta?.checked).toBe(true);
    expect(savedFromHub.blocks[1].meta?.schedule).toBe('2026-12-01');
    expect(savedFromHub.blocks[2].meta?.checked).toBe(false);

    // 2. CalendarView 逾期抽屜點「延至今天」同樣不可覆寫子步驟排程與勾選
    render(null, container);
    const onSaveCal = vi.fn().mockResolvedValue(undefined);
    await renderAndFlush(
      h(CalendarView, {
        docMeta: docMetaMap,
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onSaveDoc: onSaveCal,
      }),
      container
    );

    const railBtn = container.querySelector('[data-testid="calendar-overdue-rail-btn"]') as HTMLButtonElement;
    await act(async () => {
      railBtn.click();
      await flushAsync();
    });

    const reschedBtn = container.querySelector('[data-testid="overdue-reschedule-today-btn-task-standalone-1"]') as HTMLButtonElement;
    await act(async () => {
      reschedBtn.click();
      await flushAsync();
    });

    expect(onSaveCal).toHaveBeenCalledTimes(1);
    const savedFromCal = onSaveCal.mock.calls[0][0] as Document;
    expect(savedFromCal.blocks[0].meta?.schedule).toBe(buildTodayScheduleString(new Date()));
    expect(savedFromCal.blocks[1].meta?.schedule).toBe('2026-12-01');
    expect(savedFromCal.blocks[1].meta?.checked).toBe(true);
    expect(savedFromCal.blocks[2].meta?.schedule).toBeUndefined();
    expect(savedFromCal.blocks[2].meta?.checked).toBe(false);
  });

  // =========================================================================
  // #12-3: 任務移至資料夾改走 ApiService.moveDoc；內嵌 todo 切換分類寫回 b.meta.category
  // =========================================================================
  it('#12-3: TasksHub 右鍵移動至資料夾呼叫 ApiService.moveDoc；內嵌 todo 切換分類寫入區塊 meta.category', async () => {
    const folders: Folder[] = [{ id: 'fld-eng', name: '工程文件', order: 1 }];
    const noteDoc: Document = {
      id: 'note-inline-cat',
      workspaceId: 'ws-alpha',
      folderId: '',
      title: '會議紀錄',
      isTask: false,
      createdAt: 1000,
      updatedAt: 2000,
      blocks: [
        { id: 'b-title', type: 'paragraph', content: '會議摘要' },
        { id: 'b-todo-cat', type: 'todo', content: '跟進 API 契約', meta: { checked: false, category: '收件匣' } },
      ],
    };
    const docMetaMap: Record<string, DocSummary> = {
      'note-inline-cat': { id: 'note-inline-cat', folderId: '', title: '會議紀錄', isTask: false, updatedAt: 2000 },
    };
    workspaceMeta.value = { workspaceId: 'ws-alpha', name: 'Alpha', folders, docMeta: docMetaMap };

    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(noteDoc);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    const moveDocSpy = vi.spyOn(ApiService, 'moveDoc').mockResolvedValue({
      success: true,
      document: { ...noteDoc, folderId: 'fld-eng' },
      targetWorkspaceId: 'ws-alpha',
      targetFolderId: 'fld-eng',
    });
    const onSaveDoc = vi.fn();

    await renderAndFlush(
      h(TasksHub, {
        docMeta: docMetaMap,
        onSelectDoc: vi.fn(),
        onSaveDoc,
        onNewDoc: vi.fn(),
      }),
      container
    );

    // 開啟右鍵選單 -> 移動至... -> 工作專案（驗證寫回 b.meta.category）
    const moreBtn = container.querySelector('.nui-task-more-menu-btn') as HTMLButtonElement;
    await act(async () => {
      moreBtn.click();
      await flushAsync();
    });
    const moveMenuItem = Array.from(container.querySelectorAll('.nui-task-context-menu__item')).find((el) =>
      el.textContent?.includes('移動至...')
    ) as HTMLElement;
    await act(async () => {
      moveMenuItem.click();
      await flushAsync();
    });
    const workCatOpt = Array.from(container.querySelectorAll('.nui-task-context-submenu__item')).find((el) =>
      el.textContent?.includes('工作專案')
    ) as HTMLElement;
    await act(async () => {
      workCatOpt.click();
      await flushAsync();
    });

    expect(onSaveDoc).toHaveBeenCalledTimes(1);
    const savedCatDoc = onSaveDoc.mock.calls[0][0] as Document;
    expect(savedCatDoc.taskCategory).toBeUndefined();
    expect(savedCatDoc.blocks[1].meta?.category).toBe('工作專案');

    // 再次開啟右鍵選單 -> 移動至... -> 資料夾「工程文件」（驗證走 ApiService.moveDoc）
    await act(async () => {
      moreBtn.click();
      await flushAsync();
    });
    const moveMenuItem2 = Array.from(container.querySelectorAll('.nui-task-context-menu__item')).find((el) =>
      el.textContent?.includes('移動至...')
    ) as HTMLElement;
    await act(async () => {
      moveMenuItem2.click();
      await flushAsync();
    });
    const folderOpt = Array.from(container.querySelectorAll('.nui-task-context-submenu__item')).find((el) =>
      el.textContent?.includes('工程文件')
    ) as HTMLElement;
    await act(async () => {
      folderOpt.click();
      await flushAsync();
    });

    expect(moveDocSpy).toHaveBeenCalledWith('ws-alpha', 'note-inline-cat', 'ws-alpha', 'fld-eng');
    expect(workspaceMeta.value?.docMeta['note-inline-cat']?.folderId).toBe('fld-eng');
  });

  // =========================================================================
  // #12-4: 換工作區狀態重置、loadDoc/initWorkspace 競態守衛與 FileExplorer 跨區過濾
  // =========================================================================
  it('#12-4: 同帳號切換工作區重置分頁/資料夾/標籤/Hash，且 FileExplorer 與 App 具備競態與跨空間過濾守衛', async () => {
    // 1. 驗證 setAuthSession 同帳號切換工作區重置殘留狀態
    openTabs.value = [
      { id: 'tab-all', title: '所有文件', type: 'all', closable: false },
      { id: 'tab-doc-old', title: '舊區文檔', type: 'doc', docId: 'doc-old', closable: true },
    ];
    activeTabId.value = 'tab-doc-old';
    activeFolderId.value = 'fld-old-ws';
    activeTag.value = 'oldtag';
    knownSubDocIds.value = new Set(['sub-old-1']);
    localStorage.setItem('nraft_active_folder_id', 'fld-old-ws');
    window.location.hash = '#doc=doc-old';

    setAuthSession('jwt-ws-beta', currentUser.value!, 'ws-beta');

    expect(openTabs.value.length).toBe(1);
    expect(activeTabId.value).toBe('tab-all');
    expect(activeFolderId.value).toBe('all');
    expect(activeTag.value).toBeNull();
    expect(knownSubDocIds.value.size).toBe(0);
    expect(localStorage.getItem('nraft_active_folder_id')).toBeNull();
    expect(window.location.hash).toBe('');

    // 2. 驗證 FileExplorer 過濾他空間的 LocalDocStore 快取
    const otherWsDoc: Document = {
      id: 'doc-other-ws',
      workspaceId: 'ws-alpha',
      folderId: '',
      title: '他空間文檔',
      createdAt: 100,
      updatedAt: 200,
      blocks: [{ id: 'b-other', type: 'card', content: '他區子卡', meta: { subDocId: 'sub-other-ws' } }],
    };
    const currWsDoc: Document = {
      id: 'doc-beta-1',
      workspaceId: 'ws-beta',
      folderId: '',
      title: '本空間文檔',
      createdAt: 100,
      updatedAt: 300,
      blocks: [{ id: 'b-curr', type: 'card', content: '本區子卡', meta: { subDocId: 'sub-beta-1' } }],
    };
    vi.spyOn(LocalDocStore, 'getAllDocs').mockResolvedValue([otherWsDoc, currWsDoc]);
    vi.spyOn(LocalDocStore, 'getDoc').mockImplementation(async (id) => (id === 'doc-beta-1' ? currWsDoc : null));
    vi.spyOn(ApiService, 'getDoc').mockRejectedValue(new Error('skip'));

    await renderAndFlush(
      h(FileExplorer, {
        folders: [],
        docMeta: { 'doc-beta-1': { id: 'doc-beta-1', workspaceId: 'ws-beta', title: '本空間文檔', updatedAt: 300 } },
        activeFolderIdVal: 'all',
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onSelectFolder: vi.fn(),
      }),
      container
    );

    expect(knownSubDocIds.value.has('sub-beta-1')).toBe(true);
    expect(knownSubDocIds.value.has('sub-other-ws')).toBe(false);

    // 3. 驗證 App.initWorkspace 切換工作區後，舊空間慢回應不會覆蓋新空間 workspaceMeta
    render(null, container);
    let resolveAlphaMeta!: (v: any) => void;
    let resolveBetaMeta!: (v: any) => void;
    vi.spyOn(LocalDocStore, 'pruneExpiredDocs').mockResolvedValue(0);
    vi.spyOn(LocalDocStore, 'pruneRemovedWorkspaceDocs').mockResolvedValue(0);
    vi.spyOn(LocalDocStore, 'putBatch').mockResolvedValue(undefined);
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getTrash').mockResolvedValue({ docs: [], folders: [] });
    vi.spyOn(ApiService, 'getRecentDocs').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getGraph').mockResolvedValue({ nodes: [], links: [], backlinks: {} } as any);
    vi.spyOn(ApiService, 'getMindmap').mockResolvedValue(null as any);
    vi.spyOn(ApiService, 'getMeta').mockImplementation((wsId) => {
      if (wsId === 'ws-alpha') {
        return new Promise((r) => {
          resolveAlphaMeta = r;
        });
      }
      return new Promise((r) => {
        resolveBetaMeta = r;
      });
    });

    currentWorkspaceId.value = 'ws-alpha';
    await renderAndFlush(h(App, {}), container, 15);

    // 在 ws-alpha getMeta 尚未返回時切換到 ws-beta
    await act(async () => {
      currentWorkspaceId.value = 'ws-beta';
    });
    await act(async () => {
      await flushAsync(15);
    });

    // 先讓新空間 ws-beta 返回，再讓舊空間 ws-alpha 遲到返回
    await act(async () => {
      resolveBetaMeta({ workspaceId: 'ws-beta', name: 'Beta Space', folders: [], docMeta: { b1: { id: 'b1', title: 'BetaDoc', updatedAt: 1 } } });
      await flushAsync(15);
    });
    expect(workspaceMeta.value?.workspaceId).toBe('ws-beta');

    await act(async () => {
      resolveAlphaMeta({ workspaceId: 'ws-alpha', name: 'Alpha Stale', folders: [], docMeta: { a1: { id: 'a1', title: 'AlphaStale', updatedAt: 1 } } });
      await flushAsync(15);
    });
    // 舊空間遲到回應不可倒蓋 Beta Space
    expect(workspaceMeta.value?.workspaceId).toBe('ws-beta');
    expect(workspaceMeta.value?.docMeta['b1']).toBeDefined();
    expect(workspaceMeta.value?.docMeta['a1']).toBeUndefined();
  });

  // =========================================================================
  // #12-5: 已登入唯讀分享頁保留返回按鈕、SharedWithMe 不改寫工作區、AI 嚴檢權限與失敗回滾
  // =========================================================================
  it('#12-5: 已登入唯讀分享保留返回工作區導航、SharedWithMe 不強制換區，且 AIAssistant 嚴格攔截 viewer 並回滾失敗', async () => {
    // 1. 已登入檢視唯讀分享頁呈現返回工作區按鈕
    vi.spyOn(LocalDocStore, 'pruneExpiredDocs').mockResolvedValue(0);
    vi.spyOn(LocalDocStore, 'pruneRemovedWorkspaceDocs').mockResolvedValue(0);
    vi.spyOn(LocalDocStore, 'putBatch').mockResolvedValue(undefined);
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getMeta').mockResolvedValue({ workspaceId: 'ws-alpha', name: 'Alpha', folders: [], docMeta: {} } as any);
    vi.spyOn(ApiService, 'getTrash').mockResolvedValue({ docs: [], folders: [] });
    vi.spyOn(ApiService, 'getRecentDocs').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getGraph').mockResolvedValue({ nodes: [], links: [], backlinks: {} } as any);
    vi.spyOn(ApiService, 'getMindmap').mockResolvedValue(null as any);
    const switchWsSpy = vi.spyOn(ApiService, 'switchWorkspace');

    const sharedDoc: Document = {
      id: 'doc-foreign-ro',
      workspaceId: 'ws-other',
      folderId: '',
      title: '他人唯讀手冊',
      createdAt: 1000,
      updatedAt: 2000,
      blocks: [{ id: 'b1', type: 'paragraph', content: '僅供閱讀內容' }],
    };
    const getDocSpy = vi.spyOn(ApiService, 'getDoc').mockRejectedValue(new Error('403 Forbidden'));
    vi.spyOn(ApiService, 'getPublicDoc').mockResolvedValue({
      document: sharedDoc,
      role: 'viewer',
    } as any);
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(null);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    window.location.hash = '#doc=doc-foreign-ro';

    await renderAndFlush(h(App, {}), container, 40);

    expect(isSharedDocView.value).toBe(true);
    const returnBtn = container.querySelector('[data-testid="shared-view-return-workspace-btn"]') as HTMLButtonElement;
    expect(returnBtn).toBeTruthy();
    await act(async () => {
      returnBtn.click();
    });
    await act(async () => {
      await flushAsync(20);
    });
    expect(isSharedDocView.value).toBe(false);
    expect(activeView.value).toBe('explorer');

    // 2. SharedWithMeView 點擊他區文件不呼叫 switchWorkspace 改寫主空間 Session
    vi.spyOn(ApiService, 'getSharedWithMeDocs').mockResolvedValue([
      {
        id: 'doc-shared-ext',
        workspaceId: 'ws-external-team',
        workspaceName: '外部團隊',
        title: '外部協作文檔',
        ownerEmail: 'bob@team.com',
        myRole: 'viewer',
        createdAt: 1000,
        updatedAt: 2000,
      },
    ]);
    getDocSpy.mockClear();
    getDocSpy.mockResolvedValue({
      document: {
        id: 'doc-shared-ext',
        workspaceId: 'ws-external-team',
        folderId: '',
        title: '外部協作文檔',
        createdAt: 1000,
        updatedAt: 2000,
        blocks: [{ id: 'bx', type: 'paragraph', content: '跨區內容' }],
      },
      role: 'viewer',
      backlinks: [],
    } as any);

    await act(async () => {
      activeView.value = 'shared';
    });
    await act(async () => {
      await flushAsync(35);
    });

    const sharedCard = container.querySelector('.nui-shared-card') as HTMLElement;
    expect(sharedCard).toBeTruthy();
    await act(async () => {
      sharedCard.click();
    });
    await act(async () => {
      await flushAsync(35);
    });
    expect(switchWsSpy).not.toHaveBeenCalled();
    expect(currentWorkspaceId.value).toBe('ws-alpha');
    expect(getDocSpy).toHaveBeenCalledWith('ws-external-team', 'doc-shared-ext');

    // 3. AIAssistant 對 viewer 拒絕插入至文件與同步待辦
    render(null, container);
    const viewerDoc: Document = {
      id: 'doc-team-viewer',
      workspaceId: 'ws-alpha',
      folderId: '',
      title: '團隊唯讀文件',
      createdAt: 1000,
      updatedAt: 2000,
      blocks: [{ id: 'b-orig', type: 'paragraph', content: '原始正文' }],
    };
    currentDoc.value = viewerDoc;
    currentDocRole.value = 'viewer';
    showAISidebar.value = true;
    const saveDocSpy = vi.spyOn(ApiService, 'saveDoc').mockRejectedValue(new Error('403 Forbidden'));
    const putDocSpy = vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    vi.spyOn(ApiService, 'listAIConversations').mockResolvedValue([]);
    vi.spyOn(ApiService, 'saveAIConversation').mockResolvedValue(undefined as any);
    vi.spyOn(ApiService, 'streamAIChat').mockImplementation(async (_ws, _req, onChunk, onDone) => {
      onChunk('- [ ] 不可同步的唯讀待辦');
      await onDone();
    });

    await renderAndFlush(h(AIAssistant, {}), container, 25);

    const textarea = container.querySelector('.nraft-ai-assistant__textarea') as HTMLTextAreaElement;
    await act(async () => {
      textarea.value = '請列出事項';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      await flushAsync(10);
    });
    const sendBtn = container.querySelector('.nraft-ai-assistant__send-btn') as HTMLButtonElement;
    await act(async () => {
      sendBtn.click();
      await flushAsync(30);
    });

    const insertBtn = Array.from(container.querySelectorAll('.nraft-ai-assistant__tool-btn')).find((b) =>
      b.textContent?.includes('插入至文件')
    ) as HTMLButtonElement;
    const syncTodoBtn = Array.from(container.querySelectorAll('.nraft-ai-assistant__tool-btn')).find((b) =>
      b.textContent?.includes('同步至待辦清單')
    ) as HTMLButtonElement;
    expect(insertBtn).toBeTruthy();
    expect(syncTodoBtn).toBeTruthy();

    putDocSpy.mockClear();
    saveDocSpy.mockClear();
    await act(async () => {
      insertBtn.click();
      await flushAsync(20);
    });
    expect(saveDocSpy).not.toHaveBeenCalled();
    expect(putDocSpy).not.toHaveBeenCalled();
    expect(currentDoc.value?.blocks.length).toBe(1);
    expect(toastMessage.value?.text).toContain('唯讀');

    await act(async () => {
      syncTodoBtn.click();
      await flushAsync(20);
    });
    expect(saveDocSpy).not.toHaveBeenCalled();
    expect(toastMessage.value?.text).toContain('唯讀');

    // 4. editor 權限下未開文件插入會同步更新 workspaceMeta 與 openTabs
    currentDocRole.value = 'owner';
    currentDoc.value = null;
    vi.spyOn(ApiService, 'quickCreateDoc').mockResolvedValue({
      id: 'doc-ai-created',
      workspaceId: 'ws-alpha',
      folderId: '',
      title: 'AI 助理生成筆記',
      createdAt: 3000,
      updatedAt: 3000,
      blocks: [],
    });
    saveDocSpy.mockImplementation(async (_ws, doc) => doc);

    await act(async () => {
      insertBtn.click();
      await flushAsync(30);
    });
    expect(workspaceMeta.value?.docMeta['doc-ai-created']).toBeDefined();
    expect(openTabs.value.some((t) => t.docId === 'doc-ai-created')).toBe(true);
    expect(activeTabId.value).toBe('tab-doc-doc-ai-created');
  });

  // =========================================================================
  // #12-5b: 退出唯讀分享頁/切換工作區/切非文件分頁後重置 currentDocRole，AI 助理不再誤擋
  // =========================================================================
  it('#12-5b: 退出唯讀分享頁或切換工作區/非文件分頁後重置 currentDocRole，回到自身工作區可正常使用 AI 建立待辦與新文件', async () => {
    vi.spyOn(LocalDocStore, 'pruneExpiredDocs').mockResolvedValue(0);
    vi.spyOn(LocalDocStore, 'pruneRemovedWorkspaceDocs').mockResolvedValue(0);
    vi.spyOn(LocalDocStore, 'putBatch').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(null);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'getAllDocs').mockResolvedValue([]);
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getMeta').mockResolvedValue({
      workspaceId: 'ws-alpha',
      name: 'Alpha',
      folders: [],
      docMeta: {},
    } as any);
    vi.spyOn(ApiService, 'getTrash').mockResolvedValue({ docs: [], folders: [] });
    vi.spyOn(ApiService, 'getRecentDocs').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getGraph').mockResolvedValue({ nodes: [], links: [], backlinks: {} } as any);
    vi.spyOn(ApiService, 'getMindmap').mockResolvedValue(null as any);
    vi.spyOn(ApiService, 'listAIConversations').mockResolvedValue([]);
    vi.spyOn(ApiService, 'saveAIConversation').mockResolvedValue(undefined as any);

    const foreignReadOnlyDoc: Document = {
      id: 'doc-ro-leave',
      workspaceId: 'ws-other',
      folderId: '',
      title: '他人公開唯讀文檔',
      createdAt: 1000,
      updatedAt: 2000,
      blocks: [{ id: 'b-ro', type: 'paragraph', content: '公開唯讀內容' }],
    };
    const getDocSpy = vi.spyOn(ApiService, 'getDoc').mockRejectedValue(new Error('403 Forbidden'));
    vi.spyOn(ApiService, 'getPublicDoc').mockResolvedValue({
      document: foreignReadOnlyDoc,
      role: 'viewer',
    } as any);

    // 1. 進入他人唯讀分享頁（currentDocRole === 'viewer'）後點擊「返回我的工作區」
    window.location.hash = '#doc=doc-ro-leave';
    await renderAndFlush(h(App, {}), container, 40);
    expect(isSharedDocView.value).toBe(true);
    expect(currentDocRole.value).toBe('viewer');

    const returnBtn = container.querySelector('[data-testid="shared-view-return-workspace-btn"]') as HTMLButtonElement;
    expect(returnBtn).toBeTruthy();
    await act(async () => {
      returnBtn.click();
    });
    await act(async () => {
      await flushAsync(20);
    });

    // 確認已完整退出唯讀狀態且不再殘留 viewer 角色
    expect(isSharedDocView.value).toBe(false);
    expect(currentDoc.value).toBeNull();
    expect(currentDocRole.value).toBe('owner');
    expect(activeView.value).toBe('explorer');

    // 2. 回到自身工作區後立即開啟 AI 助理，驗證「同步待辦」與「建立新文件」皆可正常執行不被誤擋
    render(null, container);
    const savedDocs: Document[] = [];
    const saveDocSpy = vi.spyOn(ApiService, 'saveDoc').mockImplementation(async (_ws, doc) => {
      savedDocs.push(doc);
      return doc;
    });
    const quickCreateSpy = vi.spyOn(ApiService, 'quickCreateDoc').mockResolvedValue({
      id: 'doc-after-exit-ro',
      workspaceId: 'ws-alpha',
      folderId: '',
      title: 'AI 助理生成筆記',
      createdAt: 4000,
      updatedAt: 4000,
      blocks: [],
    });
    vi.spyOn(ApiService, 'streamAIChat').mockImplementation(async (_ws, _req, onChunk, onDone) => {
      onChunk('- [ ] 退出唯讀後正常同步的待辦');
      await onDone();
    });
    showAISidebar.value = true;

    await renderAndFlush(h(AIAssistant, {}), container, 25);
    const textarea = container.querySelector('.nraft-ai-assistant__textarea') as HTMLTextAreaElement;
    await act(async () => {
      textarea.value = '請列出今日待辦';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      (container.querySelector('.nraft-ai-assistant__send-btn') as HTMLButtonElement).click();
    });
    await act(async () => {
      await flushAsync(35);
    });

    // 應已正常同步待辦至自身工作區
    expect(savedDocs.some((d) => d.isTask && d.title.includes('退出唯讀後正常同步的待辦'))).toBe(true);

    // 點「插入至文件」應於自身工作區新建文件，不再提示唯讀權限
    const insertBtn = Array.from(container.querySelectorAll('.nraft-ai-assistant__tool-btn')).find((b) =>
      b.textContent?.includes('插入至文件')
    ) as HTMLButtonElement;
    expect(insertBtn).toBeTruthy();
    await act(async () => {
      insertBtn.click();
    });
    await act(async () => {
      await flushAsync(30);
    });
    expect(quickCreateSpy).toHaveBeenCalledWith('ws-alpha', 'AI 助理生成筆記');
    expect(saveDocSpy).toHaveBeenCalledWith('ws-alpha', expect.objectContaining({ id: 'doc-after-exit-ro' }));
    expect(workspaceMeta.value?.docMeta['doc-after-exit-ro']).toBeDefined();

    // 3. 在 SharedWithMe 檢視跨區唯讀文件後，切回「所有文件」非文件分頁會清除殘留 viewer 與唯讀文件
    render(null, container);
    window.location.hash = '';
    vi.spyOn(ApiService, 'getSharedWithMeDocs').mockResolvedValue([
      {
        id: 'doc-shared-ro-2',
        workspaceId: 'ws-ext',
        workspaceName: '外部空間',
        title: '外部唯讀指南',
        ownerEmail: 'ext@team.com',
        myRole: 'viewer',
        createdAt: 1000,
        updatedAt: 2000,
      },
    ]);
    getDocSpy.mockResolvedValue({
      document: {
        id: 'doc-shared-ro-2',
        workspaceId: 'ws-ext',
        folderId: '',
        title: '外部唯讀指南',
        createdAt: 1000,
        updatedAt: 2000,
        blocks: [{ id: 'b-ext', type: 'paragraph', content: '只讀' }],
      },
      role: 'viewer',
      backlinks: [],
    } as any);

    await renderAndFlush(h(App, {}), container, 30);
    await act(async () => {
      activeView.value = 'shared';
    });
    await act(async () => {
      await flushAsync(30);
    });
    const sharedCard = container.querySelector('.nui-shared-card') as HTMLElement;
    expect(sharedCard).toBeTruthy();
    await act(async () => {
      sharedCard.click();
    });
    await act(async () => {
      await flushAsync(30);
    });
    expect(currentDocRole.value).toBe('viewer');
    expect(currentDoc.value?.id).toBe('doc-shared-ro-2');

    // 點擊 TabBar「所有文件」非文件分頁 / 麵包屑回到工作區探索器
    const allTabBtn = Array.from(container.querySelectorAll('.nraft-tab, .nraft-breadcrumb-item')).find((el) =>
      el.textContent?.includes('所有文件')
    ) as HTMLElement | undefined;
    expect(allTabBtn).toBeTruthy();
    await act(async () => {
      allTabBtn!.click();
    });
    await act(async () => {
      await flushAsync(20);
    });
    expect(activeView.value).toBe('explorer');
    expect(currentDocRole.value).toBe('owner');
    expect(currentDoc.value).toBeNull();

    // 4. 檢視唯讀文件期間透過 setAuthSession 切換工作區，currentDocRole 同步重置為 owner
    currentDoc.value = foreignReadOnlyDoc;
    currentDocRole.value = 'viewer';
    setAuthSession('jwt-ws-beta', currentUser.value!, 'ws-beta');
    expect(currentDoc.value).toBeNull();
    expect(currentDocRole.value).toBe('owner');
    expect(isSharedDocView.value).toBe(false);
  });

  // =========================================================================
  // #12-6: state/plugins.ts 區分 undefined 與合法空 {} / []，刪光插件不復活
  // =========================================================================
  it('#12-6: 刪除所有內建插件與最後一個自訂插件後，遠端同步空集合不再自動復活', async () => {
    vi.spyOn(ApiService, 'saveWorkspacePlugins').mockResolvedValue({
      installedPlugins: {},
      customPlugins: [],
    });
    resetPluginsStateForTest();

    // 卸載所有預設已安裝插件
    for (const id of Object.keys(installedPlugins.value)) {
      uninstallPlugin(id);
    }
    expect(Object.keys(installedPlugins.value).length).toBe(0);

    // 新增並移除最後一個自訂插件
    const created = addOrUpdateCustomPlugin({ name: '臨時測試插件', slashCommand: 'tmp' });
    expect(customPlugins.value.length).toBe(1);
    removeCustomPlugin(created.id);
    expect(customPlugins.value.length).toBe(0);
    expect(Object.keys(installedPlugins.value).length).toBe(0);

    // 模擬伺服器回傳合法空集合 {} / [] 執行 refreshPluginsFromServer
    vi.spyOn(ApiService, 'getWorkspacePlugins').mockResolvedValue({
      installedPlugins: {},
      customPlugins: [],
    });
    await refreshPluginsFromServer('ws-alpha');
    expect(Object.keys(installedPlugins.value).length).toBe(0);
    expect(customPlugins.value.length).toBe(0);

    // 模擬切換/重載 workspaceMeta 帶入空設定 {} / [] 亦不得復活預設插件
    workspaceMeta.value = {
      workspaceId: 'ws-alpha',
      name: 'Alpha',
      folders: [],
      docMeta: {},
      settings: {
        installedPlugins: {},
        customPlugins: [],
      },
    };
    await flushAsync(10);
    expect(Object.keys(installedPlugins.value).length).toBe(0);
    expect(customPlugins.value.length).toBe(0);
  });

  // =========================================================================
  // #12-7: AI 同步待辦真實當日日期、TasksHub 收件匣篩選與今日識別、月曆不無限重複純星期四
  // =========================================================================
  it('#12-7: AI 同步待辦採用當日真實日期、TasksHub 收件匣正確過濾且今日分頁相容日曆格式', async () => {
    const todayStr = buildTodayScheduleString(new Date());
    expect(isTaskScheduledForToday(todayStr)).toBe(true);
    expect(isTaskScheduledForToday('今天')).toBe(true);
    expect(
      doesTaskScheduleMatchCalendarDay('星期四', {
        year: 2026,
        month: 10,
        day: 26,
        dateStr: '2026-11-26',
      })
    ).toBe(false);

    // 1. AIAssistant 同步待辦使用當日真實日期格式，不再硬編碼 '星期四'
    const savedDocs: Document[] = [];
    vi.spyOn(ApiService, 'saveDoc').mockImplementation(async (_ws, doc) => {
      savedDocs.push(doc);
      return doc;
    });
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    vi.spyOn(ApiService, 'listAIConversations').mockResolvedValue([]);
    vi.spyOn(ApiService, 'saveAIConversation').mockResolvedValue(undefined as any);
    vi.spyOn(ApiService, 'streamAIChat').mockImplementation(async (_ws, _req, onChunk, onDone) => {
      onChunk('- [ ] 寄出今日專案進度報告');
      await onDone();
    });
    showAISidebar.value = true;
    await renderAndFlush(h(AIAssistant, {}), container, 25);
    const textarea = container.querySelector('.nraft-ai-assistant__textarea') as HTMLTextAreaElement;
    await act(async () => {
      textarea.value = '提取待辦清單';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      await flushAsync(10);
    });
    await act(async () => {
      (container.querySelector('.nraft-ai-assistant__send-btn') as HTMLButtonElement).click();
      await flushAsync(35);
    });
    expect(savedDocs.length).toBe(1);
    expect(savedDocs[0].taskSchedule).toBe(todayStr);
    expect(savedDocs[0].blocks[0].meta?.schedule).toBe(todayStr);

    // 2. TasksHub「收件匣」分頁只顯示收件匣分類任務；「今天」分頁抓得到 M月D日 星期X 今日任務
    render(null, container);
    const metaMap: Record<string, DocSummary> = {
      't-inbox-today': {
        id: 't-inbox-today',
        folderId: '',
        title: '收件匣今日任務',
        isTask: true,
        taskCategory: 'inbox',
        taskSchedule: todayStr,
        updatedAt: 3000,
      },
      't-work-later': {
        id: 't-work-later',
        folderId: '',
        title: '工作專案未來任務',
        isTask: true,
        taskCategory: 'work',
        taskSchedule: '2099-12-31',
        updatedAt: 2000,
      },
    };
    workspaceMeta.value = { workspaceId: 'ws-alpha', name: 'Alpha', folders: [], docMeta: metaMap };
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(null);

    await renderAndFlush(
      h(TasksHub, {
        docMeta: metaMap,
        onSelectDoc: vi.fn(),
        onSaveDoc: vi.fn(),
        onNewDoc: vi.fn(),
      }),
      container
    );

    // 切至「收件匣」分頁：不應包含工作專案任務
    const inboxTab = Array.from(container.querySelectorAll('.segmented-tab')).find((b) =>
      b.textContent?.trim() === '收件匣'
    ) as HTMLButtonElement;
    await act(async () => {
      inboxTab.click();
      await flushAsync();
    });
    expect(container.textContent).toContain('收件匣今日任務');
    expect(container.textContent).not.toContain('工作專案未來任務');

    // 切至「今天」分頁：應抓到月曆格式 todayStr 任務
    const todayTab = Array.from(container.querySelectorAll('.segmented-tab')).find((b) =>
      b.textContent?.trim() === '今天'
    ) as HTMLButtonElement;
    await act(async () => {
      todayTab.click();
      await flushAsync();
    });
    expect(container.textContent).toContain('收件匣今日任務');
    expect(container.textContent).not.toContain('工作專案未來任務');
  });

  // =========================================================================
  // #12-8: AuthPage 登入失敗絕不自動呼叫 ApiService.register 建立幽靈帳號
  // =========================================================================
  it('#12-8: AuthPage 登入模式收到 Invalid email or password 時不自動呼叫 register，僅顯示錯誤訊息', async () => {
    const loginSpy = vi.spyOn(ApiService, 'login').mockResolvedValue({
      code: 401,
      error: 'Invalid email or password',
    } as any);
    const registerSpy = vi.spyOn(ApiService, 'register').mockResolvedValue({
      code: 0,
      data: { token: 'ghost', user: { id: 'u', email: 'typo@nraft.do', workspaces: ['w'] }, workspaceId: 'w' },
    } as any);

    await act(async () => {
      render(h(AuthPage, {}), container);
      await flushAsync();
    });

    const emailInput = container.querySelector('#auth-email') as HTMLInputElement;
    await act(async () => {
      emailInput.value = 'typo@nraft.do';
      emailInput.dispatchEvent(new Event('input', { bubbles: true }));
      await flushAsync();
    });

    // 首次提交展開密碼框
    const form = container.querySelector('form.nui-auth-form') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flushAsync();
    });

    const pwdInput = container.querySelector('#auth-password') as HTMLInputElement;
    expect(pwdInput).toBeTruthy();
    await act(async () => {
      pwdInput.value = 'wrong-pass';
      pwdInput.dispatchEvent(new Event('input', { bubbles: true }));
      await flushAsync();
    });

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flushAsync(20);
    });

    expect(loginSpy).toHaveBeenCalledWith('typo@nraft.do', 'wrong-pass');
    expect(registerSpy).not.toHaveBeenCalled();
    expect(container.querySelector('.nui-auth-error-banner')?.textContent).toContain('Invalid email or password');
  });

  // =========================================================================
  // #12-9: AIAssistant 立即清空當次草稿 & 中止串流保留已生成內容快照
  // =========================================================================
  it('#12-9: AIAssistant 送出時立即清空舊草稿不誤刪新輸入，且中止進行中串流前寫入持久化快照', async () => {
    let resolveDocs!: (docs: Document[]) => void;
    vi.spyOn(LocalDocStore, 'getAllDocs').mockImplementation(
      () =>
        new Promise((r) => {
          resolveDocs = r;
        })
    );
    let capturedOnChunk!: (chunk: string) => void;
    vi.spyOn(ApiService, 'streamAIChat').mockImplementation(
      async (_ws, _req, onChunk, _onDone, _onError, signal) => {
        capturedOnChunk = onChunk;
        return new Promise((resolve) => {
          signal?.addEventListener('abort', () => resolve());
        });
      }
    );
    vi.spyOn(ApiService, 'listAIConversations').mockResolvedValue([]);
    vi.spyOn(ApiService, 'saveAIConversation').mockResolvedValue(undefined as any);
    showAISidebar.value = true;

    await renderAndFlush(h(AIAssistant, {}), container, 25);

    const textarea = container.querySelector('.nraft-ai-assistant__textarea') as HTMLTextAreaElement;
    await act(async () => {
      textarea.value = '第一段送出的提問';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      await flushAsync(5);
    });

    // 點送出：在 resolveFullDocContext 尚未完成前，輸入框應已立即清空
    await act(async () => {
      (container.querySelector('.nraft-ai-assistant__send-btn') as HTMLButtonElement).click();
      await flushAsync(5);
    });
    expect(textarea.value).toBe('');

    // 等待上下文期間使用者輸入新草稿
    await act(async () => {
      textarea.value = '下一則新草稿不可被清空';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      resolveDocs([]);
      await flushAsync(25);
    });
    // 上下文完成後，新草稿依然保留完好
    expect(textarea.value).toBe('下一則新草稿不可被清空');

    // 串流收到部分長文後，使用者進入對話紀錄並點擊「新對話」中止進行中串流
    await act(async () => {
      capturedOnChunk('這是一段已經串流輸出了一半的重要長文分析。');
      await flushAsync(10);
    });

    const historyToggleBtn = container.querySelector('[data-testid="ai-history-toggle-btn"]') as HTMLButtonElement;
    expect(historyToggleBtn).toBeTruthy();
    await act(async () => {
      historyToggleBtn.click();
    });
    await act(async () => {
      await flushAsync(15);
    });

    const newConvBtn = container.querySelector('[data-testid="ai-history-new-chat-btn"]') as HTMLButtonElement;
    expect(newConvBtn).toBeTruthy();
    await act(async () => {
      newConvBtn.click();
    });
    await act(async () => {
      await flushAsync(20);
    });

    // 驗證本地持久化紀錄保留了已生成的那段長文，沒有蒸發
    const savedConvs = loadLocalConversations('ws-alpha', 'usr-audit');
    expect(savedConvs.length).toBeGreaterThanOrEqual(1);
    const aiMsg = savedConvs[0].messages.find((m) => m.role === 'ai' && !m.isWelcome);
    expect(aiMsg?.content).toContain('已經串流輸出了一半的重要長文分析');
  });

  // =========================================================================
  // #12-10: RWD 抽屜 z-index 高於 TabBar (5000)，TaskContextMenu 右緣向左展開子選單
  // =========================================================================
  it('#12-10: 抽屜/遮罩 z-index 嚴格高於 TabBar (5000)，且 TaskContextMenu 靠右緣時二級子選單向左展開', async () => {
    const rwdSidebarScss = readProjectFile('src/styles/_rwd_sidebar.scss');
    const rwdEditorScss = readProjectFile('src/styles/_rwd_editor.scss');
    const mainScss = readProjectFile('src/styles/main.scss');

    expect(rwdSidebarScss).toMatch(/\.nraft-sidebar-backdrop[\s\S]*?z-index:\s*6000\s*!important;/);
    expect(rwdSidebarScss).toMatch(/\.nraft-app__sidebar[\s\S]*?z-index:\s*6010\s*!important;/);
    expect(rwdSidebarScss).toMatch(/\.nraft-ai-assistant[\s\S]*?z-index:\s*6010\s*!important;/);
    expect(rwdEditorScss).toMatch(/\.nraft-nui-inspector-panel[\s\S]*?z-index:\s*6010\s*!important;/);
    expect(mainScss).toMatch(/\.nui-task-context-submenu[\s\S]*?&--left[\s\S]*?right:\s*100%;/);

    const sampleTask: ExtractedTask = {
      docId: 't-right',
      docTitle: '任務收件匣',
      blockId: 'task-doc-t-right',
      blockIndex: 0,
      content: '右緣任務',
      checked: false,
      updatedAt: 1000,
    };

    // 模擬在 1280px 視窗的 x=1220 靠右緣開啟右鍵選單
    await act(async () => {
      render(
        h(TaskContextMenu, {
          state: { x: 1220, y: 120, task: sampleTask },
          folders: [],
          onClose: vi.fn(),
          onOpenTask: vi.fn(),
          onToggleComplete: vi.fn(),
          onToggleCancel: vi.fn(),
          onChangeSchedule: vi.fn(),
          onChangeDueDate: vi.fn(),
          onChangeReminder: vi.fn(),
          onMoveCategory: vi.fn(),
          onDeleteTask: vi.fn(),
        }),
        container
      );
      await flushAsync();
    });

    const schedItem = Array.from(container.querySelectorAll('.nui-task-context-menu__item')).find((el) =>
      el.textContent?.includes('變更排程')
    ) as HTMLElement;
    await act(async () => {
      schedItem.click();
      await flushAsync();
    });

    const submenu = container.querySelector('.nui-task-context-submenu') as HTMLElement;
    expect(submenu).toBeTruthy();
    expect(submenu.classList.contains('nui-task-context-submenu--left')).toBe(true);
    expect(submenu.getAttribute('data-submenu-side')).toBe('left');
  });

  // =========================================================================
  // #12-11: TasksHub 單筆刪除關閉檢視中畫布、清分頁/快取並以軟刪除同步垃圾桶
  // =========================================================================
  it('#12-11: TasksHub 單筆刪除當前詳細任務時關閉畫布、清理 openTabs/cache 並於 docMeta 標記軟刪除', async () => {
    const taskDoc: Document = {
      id: 'task-del-1',
      workspaceId: 'ws-alpha',
      folderId: '',
      title: '待刪除獨立任務',
      isTask: true,
      taskChecked: false,
      taskCategory: 'inbox',
      createdAt: 1000,
      updatedAt: 2000,
      blocks: [{ id: 'blk-del', type: 'todo', content: '待刪除獨立任務', meta: { checked: false } }],
    };
    const metaMap: Record<string, DocSummary> = {
      'task-del-1': {
        id: 'task-del-1',
        folderId: '',
        title: '待刪除獨立任務',
        isTask: true,
        updatedAt: 2000,
      },
    };
    workspaceMeta.value = { workspaceId: 'ws-alpha', name: 'Alpha', folders: [], docMeta: metaMap };
    sharedDocsCache.value = { 'task-del-1': taskDoc };
    openTabs.value = [
      { id: 'tab-all', title: '所有文件', type: 'all', closable: false },
      { id: 'tab-doc-task-del-1', title: '待刪除獨立任務', type: 'doc', docId: 'task-del-1', closable: true },
    ];
    activeTabId.value = 'tab-doc-task-del-1';
    activeTaskInboxDocId.value = 'task-del-1';

    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(taskDoc);
    vi.spyOn(LocalDocStore, 'deleteDoc').mockResolvedValue(undefined);
    vi.spyOn(ApiService, 'deleteDoc').mockResolvedValue({ deletedSubDocIds: [] } as any);

    await renderAndFlush(
      h(TasksHub, {
        docMeta: metaMap,
        onSelectDoc: vi.fn(),
        onSaveDoc: vi.fn(),
        onNewDoc: vi.fn(),
      }),
      container
    );

    // 確認已進入詳細頁畫布
    expect(container.querySelector('.nraft-nui-task-detail-page')).toBeTruthy();

    // 直接於詳細頁左欄對當前檢視任務點擊右鍵開啟選單並刪除，驗證畫布立即關閉
    const activeSideItem = container.querySelector('.inbox-task-item--active') as HTMLElement;
    expect(activeSideItem).toBeTruthy();
    await act(async () => {
      activeSideItem.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
    });
    await act(async () => {
      await flushAsync(15);
    });
    const delItem = container.querySelector('.nui-task-context-menu__item--danger') as HTMLElement;
    expect(delItem).toBeTruthy();
    await act(async () => {
      delItem.click();
    });
    await act(async () => {
      await flushAsync(25);
    });

    expect(container.querySelector('.nraft-nui-task-detail-page')).toBeNull();
    expect(workspaceMeta.value?.docMeta['task-del-1']?.deletedAt).toBeGreaterThan(0);
    expect(sharedDocsCache.value['task-del-1']).toBeUndefined();
    expect(openTabs.value.some((t) => t.docId === 'task-del-1')).toBe(false);
    expect(activeTabId.value).toBe('tab-all');
    expect(activeTaskInboxDocId.value).toBeNull();
  });

  // =========================================================================
  // #12-12: WorkspaceSettings 接通 taskCompletedStyle/calendarWeekStart、真實統計與真實重新同步
  // =========================================================================
  it('#12-12: 接通 taskCompletedStyle 與 calendarWeekStart、修正真實任務統計並實作真實快取重同步', async () => {
    // 1. taskCompletedStyle = 'hidden' 隱藏已完成任務
    const metaMap: Record<string, DocSummary> = {
      't-done': { id: 't-done', title: '已完成項目', isTask: true, taskChecked: true, taskCategory: 'inbox', updatedAt: 2000 },
      't-todo': { id: 't-todo', title: '進行中項目', isTask: true, taskChecked: false, taskCategory: 'inbox', updatedAt: 1000 },
    };
    workspaceMeta.value = { workspaceId: 'ws-alpha', name: 'Alpha', folders: [], docMeta: metaMap };
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(null);
    taskCompletedStyle.value = 'hidden';

    await renderAndFlush(
      h(TasksHub, { docMeta: metaMap, onSelectDoc: vi.fn(), onSaveDoc: vi.fn(), onNewDoc: vi.fn() }),
      container
    );
    expect(container.textContent).toContain('進行中項目');
    expect(container.textContent).not.toContain('已完成項目');

    // 2. calendarWeekStart = 'monday' 使 CalendarView 以週一起始
    render(null, container);
    calendarWeekStart.value = 'monday';
    await renderAndFlush(
      h(CalendarView, { docMeta: {}, onSelectDoc: vi.fn(), onNewDoc: vi.fn() }),
      container
    );
    const weekdays = container.querySelectorAll('.nui-calendar-weekdays-row .weekday-cell');
    expect(weekdays[0].textContent?.trim()).toBe('週一');
    expect(weekdays[6].textContent?.trim()).toBe('週日');

    // 3. WorkspaceSettings 統計與真實本機快取重同步
    render(null, container);
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getWorkspaceMembers').mockResolvedValue([]);
    settingsTargetMenu.value = 'analytics';
    await renderAndFlush(h(WorkspaceSettings, { onClose: vi.fn(), onSaveAiSettings: vi.fn() }), container);
    expect(container.textContent).toContain('已完成任務');
    expect(container.textContent).toContain('待辦任務總量');
    const statCards = Array.from(container.querySelectorAll('.nraft-settings-card'));
    const completedCard = statCards.find((c) => c.textContent?.includes('已完成任務'));
    const totalCard = statCards.find((c) => c.textContent?.includes('待辦任務總量'));
    expect(completedCard?.textContent).toContain('1');
    expect(totalCard?.textContent).toContain('2');

    // 切到 local_folders 驗證動態計算（不再寫死 14.2 MB）與真實重同步
    render(null, container);
    vi.spyOn(LocalDocStore, 'getAllDocs').mockResolvedValue([
      { id: 'doc-c1', workspaceId: 'ws-alpha', folderId: '', title: '快取筆記', createdAt: 1, updatedAt: 2, blocks: [] },
    ]);
    const clearAllSpy = vi.spyOn(LocalDocStore, 'clearAll').mockResolvedValue(undefined);
    const putBatchSpy = vi.spyOn(LocalDocStore, 'putBatch').mockResolvedValue(undefined);
    const getMetaSpy = vi.spyOn(ApiService, 'getMeta').mockResolvedValue({
      workspaceId: 'ws-alpha',
      name: 'Alpha Synced',
      folders: [],
      docMeta: metaMap,
    } as any);
    vi.spyOn(ApiService, 'getTrash').mockResolvedValue({ docs: [], folders: [] });
    const getRecentSpy = vi.spyOn(ApiService, 'getRecentDocs').mockResolvedValue([
      { id: 'doc-c1', workspaceId: 'ws-alpha', folderId: '', title: '最新筆記', createdAt: 1, updatedAt: 3, blocks: [] },
    ]);

    settingsTargetMenu.value = 'local_folders';
    await renderAndFlush(h(WorkspaceSettings, { onClose: vi.fn(), onSaveAiSettings: vi.fn() }), container, 35);

    const usageEl = container.querySelector('[data-testid="local-cache-usage-value"]');
    expect(usageEl?.textContent).not.toContain('14.2 MB');
    expect(usageEl?.textContent).toContain('1 篇筆記');

    const resyncBtn = container.querySelector('[data-testid="force-resync-cache-btn"]') as HTMLButtonElement;
    await act(async () => {
      resyncBtn.click();
      await flushAsync(30);
    });
    expect(clearAllSpy).toHaveBeenCalledTimes(1);
    expect(getMetaSpy).toHaveBeenCalledWith('ws-alpha');
    expect(getRecentSpy).toHaveBeenCalledWith('ws-alpha', 3);
    expect(putBatchSpy).toHaveBeenCalledTimes(1);
  });

  // =========================================================================
  // #12-13: Sidebar 無重複 CreateWorkspaceModal，拖放重排同步所有變動 order
  // =========================================================================
  it('#12-13: Sidebar 點擊建立工作區僅設全域 Signal 不疊加雙彈窗，資料夾重排同步全部變動項目', async () => {
    const folders: Folder[] = [
      { id: 'f-1', name: '資料夾一', order: 1 },
      { id: 'f-2', name: '資料夾二', order: 2 },
      { id: 'f-3', name: '資料夾三', order: 3 },
    ];
    workspaceMeta.value = { workspaceId: 'ws-alpha', name: 'Alpha', folders, docMeta: {} };
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([
      { id: 'ws-alpha', name: 'Alpha', type: 'personal' } as any,
    ]);
    const updateFolderSpy = vi.spyOn(ApiService, 'updateFolder').mockImplementation(async (_ws, id, patch) => {
      const f = folders.find((x) => x.id === id)!;
      return { ...f, ...patch };
    });

    await act(async () => {
      render(
        h(Sidebar, {
          folders,
          docMeta: {},
          currentWorkspaceId: 'ws-alpha',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onCreateFolder: vi.fn(),
          onDeleteFolder: vi.fn(),
        }),
        container
      );
      await flushAsync();
    });

    // 1. 展開工作區選單點「建立新工作區空間...」：Sidebar 自身不得渲染 CreateWorkspaceModal
    const wsSwitcher = container.querySelector('.nraft-sidebar__workspace-btn, .nui-workspace-header-row, .nraft-sidebar__ws-trigger') as HTMLElement | null;
    if (wsSwitcher) {
      await act(async () => {
        wsSwitcher.click();
        await flushAsync();
      });
      const createBtn = Array.from(container.querySelectorAll('.ws-action-btn')).find((b) =>
        b.textContent?.includes('建立新工作區空間')
      ) as HTMLButtonElement | undefined;
      if (createBtn) {
        await act(async () => {
          createBtn.click();
          await flushAsync();
        });
        expect(showCreateWorkspaceModal.value).toBe(true);
        // Sidebar 內部不得再重複掛載 CreateWorkspaceModal
        expect(container.querySelector('.nui-create-ws-modal')).toBeNull();
      }
    }

    // 2. 拖放資料夾三至資料夾一位置，f-3/f-1/f-2 三個 order 皆變動都必須呼叫 updateFolder
    const folderRows = Array.from(container.querySelectorAll('.nraft-sidebar__folder-row, .folder-item-row')).filter(
      (el) => el.getAttribute('draggable') === 'true'
    ) as HTMLElement[];
    const row1 = folderRows.find((el) => el.textContent?.includes('資料夾一'));
    const row3 = folderRows.find((el) => el.textContent?.includes('資料夾三'));
    expect(row1).toBeTruthy();
    expect(row3).toBeTruthy();

    await act(async () => {
      const dragStart = new Event('dragstart', { bubbles: true }) as any;
      dragStart.dataTransfer = { setData: vi.fn(), effectAllowed: 'move' };
      row3!.dispatchEvent(dragStart);

      const dropEvt = new Event('drop', { bubbles: true }) as any;
      dropEvt.dataTransfer = { getData: () => 'folder:f-3' };
      row1!.dispatchEvent(dropEvt);
      await flushAsync(20);
    });

    expect(updateFolderSpy).toHaveBeenCalledTimes(3);
    expect(updateFolderSpy).toHaveBeenCalledWith('ws-alpha', 'f-3', { order: 1 });
    expect(updateFolderSpy).toHaveBeenCalledWith('ws-alpha', 'f-1', { order: 2 });
    expect(updateFolderSpy).toHaveBeenCalledWith('ws-alpha', 'f-2', { order: 3 });
  });

  // =========================================================================
  // #12-14: DeleteFolderConfirmModal / MoveDocModal / MoveFolderModal Hooks 順序安全
  // =========================================================================
  it('#12-14: 三個資料夾/移動模態窗在常駐掛載切換 isOpen false <-> true 時不違反 Hooks 順序規則', async () => {
    const sampleFolder: Folder = { id: 'f-a', name: '產品規劃', order: 1 };
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([{ id: 'ws-alpha', name: 'Alpha' } as any]);
    vi.spyOn(ApiService, 'getMeta').mockResolvedValue({ workspaceId: 'ws-alpha', folders: [sampleFolder], docMeta: {} } as any);

    const renderModals = (open: boolean) =>
      h('div', {}, [
        h(DeleteFolderConfirmModal, {
          isOpen: open,
          folder: open ? sampleFolder : null,
          folders: [sampleFolder],
          docMeta: {},
          onClose: vi.fn(),
          onConfirmDelete: vi.fn(),
        }),
        h(MoveDocModal, {
          isOpen: open,
          docId: 'doc-1',
          docTitle: '測試文件',
          sourceWorkspaceId: 'ws-alpha',
          currentFolderId: '',
          onClose: vi.fn(),
        }),
        h(MoveFolderModal, {
          isOpen: open,
          folder: open ? sampleFolder : null,
          folders: [sampleFolder],
          onClose: vi.fn(),
          onConfirmMove: vi.fn(),
        }),
      ]);

    await act(async () => {
      render(renderModals(false), container);
      await flushAsync();
    });
    expect(container.querySelector('[data-testid="delete-folder-modal"]')).toBeNull();
    expect(container.querySelector('[data-testid="move-folder-modal"]')).toBeNull();

    await act(async () => {
      render(renderModals(true), container);
      await flushAsync();
    });
    expect(container.querySelector('[data-testid="delete-folder-modal"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="move-folder-modal"]')).toBeTruthy();

    await act(async () => {
      render(renderModals(false), container);
      await flushAsync();
    });
    expect(container.querySelector('[data-testid="delete-folder-modal"]')).toBeNull();
  });

  // =========================================================================
  // #12-15: FileExplorer 相對時間格式化與手機首頁真實 sharedCount
  // =========================================================================
  it('#12-15: FileExplorer 正確顯示「剛剛 / N 分鐘前 / N 年前」且手機首頁傳遞真實 sharedCount', async () => {
    const now = Date.now();
    const docMetaMap: Record<string, DocSummary> = {
      'd-just-now': { id: 'd-just-now', title: '剛剛文件', updatedAt: now - 10 * 1000 },
      'd-35m': { id: 'd-35m', title: '半小時前文件', updatedAt: now - 35 * 60 * 1000 },
      'd-2y': { id: 'd-2y', title: '兩年前文件', updatedAt: now - 800 * 24 * 60 * 60 * 1000 },
    };
    workspaceMeta.value = { workspaceId: 'ws-alpha', name: 'Alpha', folders: [], docMeta: docMetaMap };
    vi.spyOn(LocalDocStore, 'getAllDocs').mockResolvedValue([]);
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(null);
    vi.spyOn(ApiService, 'getDoc').mockRejectedValue(new Error('skip'));

    await renderAndFlush(
      h(FileExplorer, {
        folders: [],
        docMeta: docMetaMap,
        activeFolderIdVal: 'all',
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onSelectFolder: vi.fn(),
      }),
      container
    );

    expect(container.textContent).toContain('已更新 剛剛');
    expect(container.textContent).toContain('已更新 35 分鐘前');
    expect(container.textContent).not.toContain('35 小時前');
    expect(container.textContent).toContain('已更新 2 年前');

    // 手機首頁真實 sharedCount
    render(null, container);
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: 844 });
    updateViewportDimensions();
    expect(isMobile.value).toBe(true);
    mobileExplorerView.value = 'home';

    vi.spyOn(ApiService, 'getSharedWithMeDocs').mockResolvedValue([
      { id: 's1', workspaceId: 'ws-b', title: '共享1', myRole: 'viewer', createdAt: 1, updatedAt: 2 },
      { id: 's2', workspaceId: 'ws-b', title: '共享2', myRole: 'editor', createdAt: 1, updatedAt: 2 },
      { id: 's3', workspaceId: 'ws-b', title: '共享3', myRole: 'viewer', createdAt: 1, updatedAt: 2 },
      { id: 's4', workspaceId: 'ws-b', title: '共享4', myRole: 'editor', createdAt: 1, updatedAt: 2 },
    ]);

    await renderAndFlush(
      h(FileExplorer, {
        folders: [],
        docMeta: docMetaMap,
        activeFolderIdVal: 'all',
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onSelectFolder: vi.fn(),
      }),
      container,
      40
    );

    const sharedNavBadge = container.querySelector('[data-testid="mobile-nav-shared-docs"] .nav-item-badge');
    expect(sharedNavBadge?.textContent?.trim()).toBe('4');
  });

  // =========================================================================
  // #12-16: TabBar 主題切換鈕正確辨識 system 深色模式，首次點擊即切回 light
  // =========================================================================
  it('#12-16: TabBar 在 appTheme=system 且實際為深色模式時顯示深色提示，首次點擊立即切換為 light', async () => {
    appTheme.value = 'system';
    document.documentElement.setAttribute('data-resolved-theme', 'dark');

    await act(async () => {
      render(
        h(TabBar, {
          onSelectTab: vi.fn(),
          onCloseTab: vi.fn(),
          onNewTab: vi.fn(),
          onSelectDoc: vi.fn(),
        }),
        container
      );
      await flushAsync();
    });

    const toggleBtn = container.querySelector('.nui-header-theme-toggle') as HTMLButtonElement;
    expect(toggleBtn).toBeTruthy();
    expect(toggleBtn.getAttribute('title')).toContain('深色模式');
    expect(toggleBtn.getAttribute('data-resolved-theme')).toBe('dark');

    await act(async () => {
      toggleBtn.click();
      await flushAsync();
    });

    expect(appTheme.value).toBe('light');
    expect(document.documentElement.getAttribute('data-resolved-theme')).toBe('light');
    expect(toastMessage.value?.text).toContain('淺色主題');
  });
});
