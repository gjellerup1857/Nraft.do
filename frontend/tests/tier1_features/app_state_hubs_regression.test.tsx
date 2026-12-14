import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import fs from 'node:fs';
import path from 'node:path';
import { App } from '../../src/app';
import { TasksHub } from '../../src/components/Tasks/TasksHub';
import { FileExplorer } from '../../src/components/Explorer/FileExplorer';
import { CalendarView } from '../../src/components/Calendar/CalendarView';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import {
  notificationsList,
  unreadNotificationCount,
  remindersList,
  notificationsLoading,
  remindersLoading,
  resetNotificationsState,
  fetchWorkspaceNotifications,
  fetchWorkspaceReminders,
  markNotificationRead,
  markAllNotificationsRead,
  deleteCommentNotification,
  createWorkspaceReminder,
  deleteWorkspaceReminder,
} from '../../src/state/notifications';
import {
  currentDoc,
  currentDocRole,
  docBreadcrumbs,
  sharedDocsCache,
  knownSubDocIds,
  workspaceMeta,
  upsertSharedDoc,
  resetWorkspaceDocCaches,
  syncSubDocTitle,
  ensureSubDocLoaded,
  clearBreadcrumbNavTarget,
} from '../../src/state/docs';
import {
  activeFolderId,
  activeTaskInboxDocId,
  activeView,
  contextMenuState,
  editorLeftSidebarMode,
  isSharedDocView,
  openTabs,
  activeTabId,
  showPublishModal,
  sidebarCollapsed,
  toastMessage,
} from '../../src/state/ui';
import { currentUser, currentWorkspaceId, token } from '../../src/state/auth';
import { breakpoint, viewportWidth } from '../../src/state/responsive';
import {
  createMockBlock,
  createMockDocument,
  mountComponent,
  waitNextTick,
} from '../test_helpers';
import type { Document, NotificationItem, ReminderItem, UnifiedTaskItem } from '../../src/types';

function createDeferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('App 主流程、狀態層、TasksHub、FileExplorer 與 CalendarView 競態與安全回歸測試', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    window.history.replaceState(null, '', '/');
    token.value = 'jwt-reg-token';
    currentWorkspaceId.value = 'ws-reg-a';
    currentUser.value = {
      id: 'u-reg',
      email: 'reg@nraft.do',
      workspaces: ['ws-reg-a', 'ws-reg-b'],
    };
    currentDocRole.value = 'owner';
    isSharedDocView.value = false;
    activeView.value = 'explorer';
    activeFolderId.value = 'all';
    activeTaskInboxDocId.value = null;
    editorLeftSidebarMode.value = 'document';
    sidebarCollapsed.value = false;
    showPublishModal.value = false;
    contextMenuState.value = null;
    toastMessage.value = null;
    currentDoc.value = null;
    docBreadcrumbs.value = [];
    workspaceMeta.value = {
      workspaceId: 'ws-reg-a',
      name: '回歸測試空間 A',
      folders: [],
      docMeta: {},
    };
    openTabs.value = [{ id: 'tab-all', title: '所有文件', type: 'all', closable: false }];
    activeTabId.value = 'tab-all';
    breakpoint.value = 'desktop';
    viewportWidth.value = 1280;
    clearBreadcrumbNavTarget();
    resetWorkspaceDocCaches();
    resetNotificationsState();
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    vi.useRealTimers();
    viewportWidth.value = window.innerWidth;
    resetWorkspaceDocCaches();
    resetNotificationsState();
    window.history.replaceState(null, '', '/');
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 1. [H-B07] notifications.ts 跨工作區污染、亂序輪詢與樂觀更新防護
  // =========================================================================
  it('[H-B07] notifications.ts 嚴格丟棄跨工作區與過期輪詢回應，且樂觀操作後仍允許合法主動重抓', async () => {
    const notifDefA = createDeferred<{ notifications: NotificationItem[]; unreadCount: number }>();
    const remDefA = createDeferred<{ reminders: ReminderItem[]; activeCount: number; resolvedCount: number }>();

    const getNotifsSpy = vi.spyOn(ApiService, 'getNotifications').mockImplementationOnce(() => notifDefA.promise);
    const getRemsSpy = vi.spyOn(ApiService, 'getReminders').mockImplementationOnce(() => remDefA.promise);

    // 1. 跨工作區飛行中輪詢：ws-reg-a 掛起期間切至 ws-reg-b -> 舊回應絕不污染 ws-reg-b
    const pNotifA = fetchWorkspaceNotifications('ws-reg-a');
    const pRemA = fetchWorkspaceReminders('ws-reg-a');

    currentWorkspaceId.value = 'ws-reg-b';
    notifDefA.resolve({
      notifications: [
        {
          id: 'notif-stale-a',
          userEmail: 'reg@nraft.do',
          kind: 'comment',
          docId: 'doc-a',
          payload: { title: '舊工作區通知' },
          readAt: 0,
          createdAt: Date.now(),
        },
      ],
      unreadCount: 3,
    });
    remDefA.resolve({
      reminders: [
        {
          id: 'rem-stale-a',
          source: 'custom',
          title: '舊工作區提醒',
          preset: 'later',
          reminderAt: Date.now() + 3600_000,
          resolvedAt: 0,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      ],
      activeCount: 1,
      resolvedCount: 0,
    });

    expect(await pNotifA).toBeNull();
    expect(await pRemA).toBeNull();
    expect(notificationsList.value).toEqual([]);
    expect(unreadNotificationCount.value).toBe(0);
    expect(remindersList.value).toEqual([]);

    // 2. 切回 ws-reg-a：在舊輪詢飛行中進行 markNotificationRead 樂觀更新 -> 舊輪詢回傳不得倒蓋已讀狀態
    currentWorkspaceId.value = 'ws-reg-a';
    const initialNotif: NotificationItem = {
      id: 'notif-1',
      userEmail: 'reg@nraft.do',
      kind: 'comment',
      docId: 'doc-1',
      blockId: 'blk-1',
      payload: { commentId: 'cmt-1', title: '新評論' },
      readAt: 0,
      createdAt: 1000,
    };
    notificationsList.value = [initialNotif];
    unreadNotificationCount.value = 1;

    const stalePollDef = createDeferred<{ notifications: NotificationItem[]; unreadCount: number }>();
    getNotifsSpy.mockImplementationOnce(() => stalePollDef.promise);
    vi.spyOn(ApiService, 'markNotificationsRead').mockResolvedValue({ unreadCount: 0 });
    vi.spyOn(ApiService, 'deleteNotification').mockResolvedValue({ deletedId: 'notif-1', unreadCount: 0 } as any);
    vi.spyOn(ApiService, 'createReminder').mockResolvedValue({
      reminder: {
        id: 'rem-new-1',
        source: 'custom',
        title: '新建立提醒',
        preset: 'later',
        reminderAt: Date.now() + 60_000,
        resolvedAt: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    });
    vi.spyOn(ApiService, 'deleteReminder').mockResolvedValue({ deletedId: 'rem-new-1' } as any);

    const pStalePoll = fetchWorkspaceNotifications('ws-reg-a');
    await markNotificationRead('ws-reg-a', 'notif-1');
    expect(unreadNotificationCount.value).toBe(0);
    expect(notificationsList.value[0].readAt).toBeGreaterThan(0);

    // 舊輪詢回傳「未讀 1」應被 epoch 檢查丟棄
    stalePollDef.resolve({ notifications: [initialNotif], unreadCount: 1 });
    expect(await pStalePoll).toBeNull();
    expect(unreadNotificationCount.value).toBe(0);
    expect(notificationsList.value[0].readAt).toBeGreaterThan(0);

    // 3. 驗證 deleteCommentNotification / markAllNotificationsRead / createWorkspaceReminder / deleteWorkspaceReminder 後主動重抓皆可正常寫入
    await deleteCommentNotification('ws-reg-a', notificationsList.value[0]);
    expect(notificationsList.value.length).toBe(0);

    await markAllNotificationsRead('ws-reg-a');

    const createdRem = await createWorkspaceReminder('ws-reg-a', {
      title: '新建立提醒',
      preset: 'later',
      reminderAt: Date.now() + 60_000,
    });
    expect(remindersList.value.map((r) => r.id)).toContain(createdRem.id);

    // 在 deleteWorkspaceReminder 期間掛起的舊 reminders 輪詢也應被丟棄
    const staleRemPollDef = createDeferred<{ reminders: ReminderItem[]; activeCount: number; resolvedCount: number }>();
    getRemsSpy.mockImplementationOnce(() => staleRemPollDef.promise);
    const pStaleRemPoll = fetchWorkspaceReminders('ws-reg-a');
    await deleteWorkspaceReminder('ws-reg-a', createdRem);
    expect(remindersList.value.length).toBe(0);

    staleRemPollDef.resolve({ reminders: [createdRem], activeCount: 1, resolvedCount: 0 });
    expect(await pStaleRemPoll).toBeNull();
    expect(remindersList.value.length).toBe(0);

    // 合法操作後主動重抓不被阻斷
    const freshNotif: NotificationItem = {
      id: 'notif-fresh',
      userEmail: 'reg@nraft.do',
      kind: 'comment',
      docId: 'doc-2',
      payload: { title: '最新通知' },
      readAt: 0,
      createdAt: 2000,
    };
    getNotifsSpy.mockResolvedValueOnce({ notifications: [freshNotif], unreadCount: 1 });
    const freshRes = await fetchWorkspaceNotifications('ws-reg-a');
    expect(freshRes?.unreadCount).toBe(1);
    expect(notificationsList.value.map((n) => n.id)).toEqual(['notif-fresh']);

    // 4. 併發亂序回應 seq 防護：請求 1 晚於請求 2 回傳，僅保留請求 2
    const seq1Def = createDeferred<{ notifications: NotificationItem[]; unreadCount: number }>();
    const seq2Def = createDeferred<{ notifications: NotificationItem[]; unreadCount: number }>();
    getNotifsSpy.mockImplementationOnce(() => seq1Def.promise);
    getNotifsSpy.mockImplementationOnce(() => seq2Def.promise);

    const pSeq1 = fetchWorkspaceNotifications('ws-reg-a');
    const pSeq2 = fetchWorkspaceNotifications('ws-reg-a');
    seq2Def.resolve({ notifications: [{ ...freshNotif, id: 'notif-seq-2' }], unreadCount: 2 });
    await pSeq2;
    seq1Def.resolve({ notifications: [{ ...freshNotif, id: 'notif-seq-1' }], unreadCount: 9 });
    expect(await pSeq1).toBeNull();
    expect(notificationsList.value.map((n) => n.id)).toEqual(['notif-seq-2']);
    expect(notificationsLoading.value).toBe(false);
    expect(remindersLoading.value).toBe(false);
  });

  // =========================================================================
  // 2. [H-B02] & [M-18] docs.ts syncSubDocTitle 與 ensureSubDocLoaded 競態防護
  // =========================================================================
  it('[H-B02][M-18] syncSubDocTitle 擇 updatedAt 較新快取同步並更新記憶體；ensureSubDocLoaded 阻擋跨工作區污染', async () => {
    const subDocId = 'sub-doc-race-1';
    const newerMemDoc = createMockDocument({
      id: subDocId,
      workspaceId: 'ws-reg-a',
      title: '舊標題',
      updatedAt: 5000,
      blocks: [createMockBlock({ id: 'b-new', type: 'todo', content: '最新記憶體待辦', meta: { checked: true } })],
    });
    const staleIdbDoc = createMockDocument({
      id: subDocId,
      workspaceId: 'ws-reg-a',
      title: '舊標題',
      updatedAt: 2000,
      blocks: [createMockBlock({ id: 'b-old', type: 'todo', content: '舊 IDB 待辦', meta: { checked: false } })],
    });

    upsertSharedDoc(newerMemDoc);
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValueOnce(staleIdbDoc);
    const putDocSpy = vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    const saveDocSpy = vi.spyOn(ApiService, 'saveDoc').mockImplementation(async (_ws, d) => d);

    // 1. 記憶體快取較新：不可被舊 IndexedDB 覆蓋 blocks，且更新後兩邊標題與內容一致
    await syncSubDocTitle(subDocId, '新子頁標題');
    expect(putDocSpy).toHaveBeenCalledTimes(1);
    const writtenDoc = putDocSpy.mock.calls[0][0] as Document;
    expect(writtenDoc.title).toBe('新子頁標題');
    expect(writtenDoc.blocks[0].id).toBe('b-new');
    expect(writtenDoc.blocks[0].meta?.checked).toBe(true);
    expect(sharedDocsCache.value[subDocId]?.title).toBe('新子頁標題');
    expect(sharedDocsCache.value[subDocId]?.blocks[0].id).toBe('b-new');
    expect(saveDocSpy).toHaveBeenCalledWith('ws-reg-a', expect.objectContaining({ id: subDocId, title: '新子頁標題' }));

    // 2. 兩者皆無快取且後端無法取得文檔時，絕不以空白文檔呼叫 saveDoc 覆蓋
    resetWorkspaceDocCaches();
    saveDocSpy.mockClear();
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValueOnce(undefined);
    vi.spyOn(ApiService, 'getDoc').mockResolvedValueOnce(null as any);
    await syncSubDocTitle('sub-missing-doc', '不應空白覆蓋');
    expect(saveDocSpy).not.toHaveBeenCalled();

    // 3. ensureSubDocLoaded 在飛行中切換工作區／呼叫 resetWorkspaceDocCaches -> 丟棄舊回應不污染新工作區
    const getDocDef = createDeferred<{ document: Document; backlinks: any[]; role: 'owner' }>();
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValueOnce(undefined);
    vi.spyOn(ApiService, 'getDoc').mockImplementationOnce(() => getDocDef.promise);

    const pEnsure = ensureSubDocLoaded('sub-cross-ws-1', 'ws-reg-a');
    // 模擬切工作區並清空快取
    currentWorkspaceId.value = 'ws-reg-b';
    resetWorkspaceDocCaches();

    getDocDef.resolve({
      document: createMockDocument({
        id: 'sub-cross-ws-1',
        workspaceId: 'ws-reg-a',
        title: '工作區 A 子頁',
        blocks: [
          createMockBlock({
            id: 'blk-card-nested',
            type: 'card',
            content: '嵌套子頁',
            meta: { subDocId: 'sub-nested-from-a' },
          }),
        ],
      }),
      backlinks: [],
      role: 'owner',
    });

    const loaded = await pEnsure;
    expect(loaded).toBeNull();
    expect(sharedDocsCache.value['sub-cross-ws-1']).toBeUndefined();
    expect(knownSubDocIds.value.has('sub-nested-from-a')).toBe(false);
  });

  // =========================================================================
  // 3. [M-16] app.tsx onToggleSubDocTodo 並發串列化與單筆失敗局部回滾
  // =========================================================================
  it('[M-16] onToggleSubDocTodo 同 subDocId 並發勾選按序執行，且第 2 筆失敗僅反轉第 2 筆不擦除第 1 筆', async () => {
    const now = Date.now();
    const subDocId = 'sub-todo-race';
    const parentDoc = createMockDocument({
      id: 'parent-todo-doc',
      workspaceId: 'ws-reg-a',
      title: '專案總覽',
      blocks: [
        createMockBlock({
          id: 'blk-card-1',
          type: 'card',
          content: '子任務卡',
          meta: { subDocId, cardTitle: '子任務卡' },
        }),
      ],
    });
    const subDoc = createMockDocument({
      id: subDocId,
      workspaceId: 'ws-reg-a',
      parentDocId: 'parent-todo-doc',
      isSubDoc: true,
      title: '子任務卡',
      blocks: [
        createMockBlock({ id: 'sub-todo-1', type: 'todo', content: '第一個子待辦', meta: { checked: false } }),
        createMockBlock({ id: 'sub-todo-2', type: 'todo', content: '第二個子待辦', meta: { checked: false } }),
      ],
    });

    localStorage.setItem('nraft_token', 'jwt-reg-token');
    localStorage.setItem('nraft_ws', 'ws-reg-a');
    localStorage.setItem('nraft_last_view', 'editor');
    localStorage.setItem('nraft_active_doc_id', parentDoc.id);
    window.history.replaceState(null, '', `/#doc=${parentDoc.id}`);

    vi.spyOn(LocalDocStore, 'pruneExpiredDocs').mockResolvedValue(0);
    vi.spyOn(LocalDocStore, 'pruneRemovedWorkspaceDocs').mockResolvedValue(0 as any);
    vi.spyOn(LocalDocStore, 'putBatch').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'getAllDocs').mockResolvedValue([parentDoc, subDoc]);
    vi.spyOn(LocalDocStore, 'getDoc').mockImplementation(async (id) =>
      id === subDocId ? subDoc : parentDoc
    );
    vi.spyOn(ApiService, 'getMeta').mockResolvedValue({
      workspaceId: 'ws-reg-a',
      name: '回歸空間 A',
      ownerEmail: 'reg@nraft.do',
      folders: [],
      docMeta: {
        [parentDoc.id]: { id: parentDoc.id, folderId: '', title: parentDoc.title, createdAt: now, updatedAt: now },
        [subDocId]: { id: subDocId, folderId: '', title: subDoc.title, isSubDoc: true, parentDocId: parentDoc.id, createdAt: now, updatedAt: now },
      },
    });
    vi.spyOn(ApiService, 'getDoc').mockImplementation(async (_ws, id) => ({
      document: id === subDocId ? subDoc : parentDoc,
      backlinks: [],
      role: 'owner',
    }));
    vi.spyOn(ApiService, 'getRecentDocs').mockResolvedValue([parentDoc]);
    vi.spyOn(ApiService, 'getNotifications').mockResolvedValue({ notifications: [], unreadCount: 0 });
    vi.spyOn(ApiService, 'getReminders').mockResolvedValue({ reminders: [], activeCount: 0, resolvedCount: 0 });
    vi.spyOn(ApiService, 'getWorkspacePlugins').mockResolvedValue({ installedPlugins: {}, customPlugins: [] } as any);
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getWorkspaceMembers').mockResolvedValue([]);

    const save1Def = createDeferred<Document>();
    const save2Def = createDeferred<Document>();
    const savedPayloads: Document[] = [];
    const saveDocSpy = vi.spyOn(ApiService, 'saveDoc').mockImplementation((_ws, doc) => {
      savedPayloads.push(JSON.parse(JSON.stringify(doc)));
      if (savedPayloads.length === 1) return save1Def.promise;
      return save2Def.promise;
    });

    upsertSharedDoc(subDoc);
    const { container, unmount } = mountComponent(h(App, null));
    unmountFn = unmount;
    await waitNextTick(50);

    // 切換左側 OutlineSidebar 至「任務」分頁以呈現子文檔待辦列表
    const tasksTabBtn = container.querySelector('.nraft-outline-tab-btn[title="任務待辦清單"]') as HTMLButtonElement | null;
    expect(tasksTabBtn).toBeTruthy();
    tasksTabBtn!.click();
    await waitNextTick(40);

    const cb1 = container.querySelector(
      `[data-testid="outline-subtask-row-${subDocId}-sub-todo-1"] .task-round-checkbox`
    ) as HTMLElement | null;
    const cb2 = container.querySelector(
      `[data-testid="outline-subtask-row-${subDocId}-sub-todo-2"] .task-round-checkbox`
    ) as HTMLElement | null;
    expect(cb1).not.toBeNull();
    expect(cb2).not.toBeNull();

    // 幾乎同時連續點擊兩個子待辦
    cb1!.click();
    cb2!.click();
    await waitNextTick(10);

    // 因 per-subDocId 串列佇列保護，此時只應先送出第 1 次 saveDoc
    expect(saveDocSpy).toHaveBeenCalledTimes(1);
    expect(savedPayloads[0].blocks.find((b) => b.id === 'sub-todo-1')?.meta?.checked).toBe(true);
    expect(savedPayloads[0].blocks.find((b) => b.id === 'sub-todo-2')?.meta?.checked).toBe(false);

    // 第 1 次成功後，佇列自動基於最新狀態送出第 2 次 saveDoc（同時包含 1=true 與 2=true）
    save1Def.resolve(savedPayloads[0]);
    await waitNextTick(20);
    expect(saveDocSpy).toHaveBeenCalledTimes(2);
    expect(savedPayloads[1].blocks.find((b) => b.id === 'sub-todo-1')?.meta?.checked).toBe(true);
    expect(savedPayloads[1].blocks.find((b) => b.id === 'sub-todo-2')?.meta?.checked).toBe(true);

    // 第 2 次失敗：僅反轉 sub-todo-2 回 false，絕不擦除已成功的 sub-todo-1=true
    save2Def.reject(new Error('network error'));
    await waitNextTick(30);

    const finalSubDoc = sharedDocsCache.value[subDocId];
    expect(finalSubDoc.blocks.find((b) => b.id === 'sub-todo-1')?.meta?.checked).toBe(true);
    expect(finalSubDoc.blocks.find((b) => b.id === 'sub-todo-2')?.meta?.checked).toBe(false);
    expect(toastMessage.value?.text).toContain('同步子任務狀態失敗');

    // 未登入唯讀守衛：token.value 為空時點擊子待辦不得呼叫 ApiService.saveDoc
    saveDocSpy.mockClear();
    token.value = null;
    await waitNextTick();
    cb2!.click();
    await waitNextTick(20);
    expect(saveDocSpy).not.toHaveBeenCalled();
  });

  // =========================================================================
  // 4. [M-19][M-14][M-17] app.tsx 發布競態與不可變更新、URL 安全驗證與階層返回契約
  // =========================================================================
  it('[M-19][M-14][M-17] 發布競態不污染切換後文件、不可變更新 workspaceMeta、阻擋 javascript: URL 並接線 onNavigateHierarchyBack', async () => {
    const now = Date.now();
    const docA = createMockDocument({
      id: 'doc-pub-a',
      workspaceId: 'ws-reg-a',
      title: '待發布文件 A',
      isPublic: false,
      publicUrl: '',
    });
    const docB = createMockDocument({
      id: 'doc-pub-b',
      workspaceId: 'ws-reg-a',
      title: '私有文件 B',
      isPublic: false,
      publicUrl: '',
    });

    localStorage.setItem('nraft_token', 'jwt-reg-token');
    localStorage.setItem('nraft_ws', 'ws-reg-a');
    localStorage.setItem('nraft_last_view', 'editor');
    localStorage.setItem('nraft_active_doc_id', docA.id);
    window.history.replaceState(null, '', `/#doc=${docA.id}`);

    const wsBDoc = createMockDocument({
      id: 'doc-pub-a',
      workspaceId: 'ws-reg-b',
      title: '空間 B 文件',
      isPublic: true,
      publicUrl: 'https://pub.nraft.do/ws-b-doc',
    });

    vi.spyOn(LocalDocStore, 'pruneExpiredDocs').mockResolvedValue(0);
    vi.spyOn(LocalDocStore, 'pruneRemovedWorkspaceDocs').mockResolvedValue(0 as any);
    vi.spyOn(LocalDocStore, 'putBatch').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'getAllDocs').mockResolvedValue([docA, docB]);
    vi.spyOn(LocalDocStore, 'getDoc').mockImplementation(async (id) => {
      if (currentWorkspaceId.value === 'ws-reg-b') return wsBDoc;
      return id === docB.id ? docB : docA;
    });
    vi.spyOn(ApiService, 'getMeta').mockImplementation(async (ws) => {
      if (ws === 'ws-reg-b') {
        return {
          workspaceId: 'ws-reg-b',
          name: '回歸空間 B',
          ownerEmail: 'reg@nraft.do',
          folders: [],
          docMeta: {
            [wsBDoc.id]: {
              id: wsBDoc.id,
              folderId: '',
              title: wsBDoc.title,
              createdAt: now,
              updatedAt: now,
              isPublic: true,
              publicUrl: wsBDoc.publicUrl,
            },
          },
        };
      }
      return {
        workspaceId: 'ws-reg-a',
        name: '回歸空間 A',
        ownerEmail: 'reg@nraft.do',
        folders: [],
        docMeta: {
          [docA.id]: { id: docA.id, folderId: '', title: docA.title, createdAt: now, updatedAt: now, isPublic: false },
          [docB.id]: { id: docB.id, folderId: '', title: docB.title, createdAt: now, updatedAt: now, isPublic: false },
        },
      };
    });
    vi.spyOn(ApiService, 'getDoc').mockImplementation(async (ws, id) => ({
      document: ws === 'ws-reg-b' ? wsBDoc : id === docB.id ? docB : docA,
      backlinks: [],
      role: 'owner',
    }));
    vi.spyOn(ApiService, 'getRecentDocs').mockResolvedValue([docA]);
    vi.spyOn(ApiService, 'getNotifications').mockResolvedValue({ notifications: [], unreadCount: 0 });
    vi.spyOn(ApiService, 'getReminders').mockResolvedValue({ reminders: [], activeCount: 0, resolvedCount: 0 });
    vi.spyOn(ApiService, 'getWorkspacePlugins').mockResolvedValue({ installedPlugins: {}, customPlugins: [] } as any);
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getWorkspaceMembers').mockResolvedValue([]);

    const publishDef = createDeferred<{
      code: number;
      data: { url: string; slug: string; deployedToCloudflare: boolean };
    }>();
    vi.spyOn(ApiService, 'publishDoc').mockImplementationOnce(() => publishDef.promise as any);

    const { container, unmount } = mountComponent(h(App, null));
    unmountFn = unmount;
    await waitNextTick(50);

    // 1. [M-19] 開啟 Publish Modal 發布 docA，飛行中切到 docB -> 不可把 docA 的公開狀態蓋到 docB
    showPublishModal.value = true;
    await waitNextTick();
    const prevMetaRef = workspaceMeta.value!;
    const prevDocAMetaRef = prevMetaRef.docMeta[docA.id];

    const confirmPubBtn = Array.from(container.querySelectorAll('.nraft-modal button')).find((b) =>
      b.textContent?.includes('確認發佈')
    ) as HTMLButtonElement | undefined;
    expect(confirmPubBtn).toBeTruthy();
    confirmPubBtn!.click();
    await waitNextTick();

    // 飛行中切換當前文件至 docB
    currentDoc.value = docB;
    publishDef.resolve({
      code: 0,
      data: { url: 'https://pub.nraft.do/doc-a', slug: 'doc-a', deployedToCloudflare: true },
    });
    await waitNextTick(25);

    // docB 必須維持私有未受污染；workspaceMeta 必須不可變更新 docA
    expect(currentDoc.value?.id).toBe(docB.id);
    expect(currentDoc.value?.isPublic).toBe(false);
    expect(currentDoc.value?.publicUrl).toBe('');
    expect(workspaceMeta.value).not.toBe(prevMetaRef);
    expect(prevDocAMetaRef.isPublic).toBe(false);
    expect(workspaceMeta.value?.docMeta[docA.id]?.isPublic).toBe(true);
    expect(workspaceMeta.value?.docMeta[docA.id]?.publicUrl).toBe('https://pub.nraft.do/doc-a');

    // 2. [M-19] handleUnpublishDoc 飛行中切換工作區 -> 回傳後絕不污染新工作區 currentDoc 與 workspaceMeta
    const unpublishDef = createDeferred<{ code: number }>();
    vi.spyOn(ApiService, 'unpublishDoc').mockImplementationOnce(() => unpublishDef.promise as any);
    const pubDocA: Document = {
      ...docA,
      isPublic: true,
      publicUrl: 'https://pub.nraft.do/doc-a',
      publicSlug: 'doc-a',
    };
    currentDoc.value = pubDocA;
    showPublishModal.value = true;
    await waitNextTick();
    const unpubBtn = Array.from(container.querySelectorAll('.nraft-modal button')).find((b) =>
      b.textContent?.includes('取消公開')
    ) as HTMLButtonElement | undefined;
    expect(unpubBtn).toBeTruthy();
    unpubBtn!.click();
    await waitNextTick();

    // 請求飛行中切換至工作區 B 並載入其公開文件
    currentWorkspaceId.value = 'ws-reg-b';
    currentDoc.value = wsBDoc;
    workspaceMeta.value = {
      workspaceId: 'ws-reg-b',
      name: '回歸空間 B',
      folders: [],
      docMeta: {
        [wsBDoc.id]: {
          id: wsBDoc.id,
          folderId: '',
          title: wsBDoc.title,
          createdAt: now,
          updatedAt: now,
          isPublic: true,
          publicUrl: wsBDoc.publicUrl,
        },
      },
    };
    unpublishDef.resolve({ code: 0 });
    await waitNextTick(25);

    expect(currentDoc.value?.isPublic).toBe(true);
    expect(currentDoc.value?.publicUrl).toBe('https://pub.nraft.do/ws-b-doc');
    expect(workspaceMeta.value?.docMeta[wsBDoc.id]?.isPublic).toBe(true);

    // 3. [M-14] Publish Modal 阻擋 javascript: URL 渲染為 <a href>
    currentDoc.value = {
      ...docA,
      isPublic: true,
      publicUrl: 'javascript:alert(1)',
    };
    showPublishModal.value = true;
    await waitNextTick();
    const unsafeAnchor = container.querySelector('.nraft-modal a[href^="javascript:"]');
    expect(unsafeAnchor).toBeNull();
    expect(container.querySelector('[data-testid="publish-modal-unsafe-url-warning"]')).not.toBeNull();
    showPublishModal.value = false;
    await waitNextTick();

    // 4. [M-14] handleOpenInNewTab 阻擋不安全 URL，且合法 URL 必帶 noopener,noreferrer
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    contextMenuState.value = {
      x: 10,
      y: 10,
      type: 'doc',
      targetId: docA.id,
      isPublic: true,
      publicUrl: 'javascript:alert(1)',
    };
    await waitNextTick();
    const openInNewTabItem = Array.from(container.querySelectorAll('.nraft-context-menu__item')).find((el) =>
      el.textContent?.includes('在新標籤頁中開啟')
    ) as HTMLElement | undefined;
    expect(openInNewTabItem).toBeTruthy();
    openInNewTabItem!.click();
    await waitNextTick();
    expect(openSpy).not.toHaveBeenCalled();

    contextMenuState.value = {
      x: 10,
      y: 10,
      type: 'doc',
      targetId: docA.id,
      isPublic: true,
      publicUrl: 'https://pub.nraft.do/safe-page',
    };
    await waitNextTick();
    const openSafeItem = Array.from(container.querySelectorAll('.nraft-context-menu__item')).find((el) =>
      el.textContent?.includes('在新標籤頁中開啟')
    ) as HTMLElement | undefined;
    expect(openSafeItem).toBeTruthy();
    openSafeItem!.click();
    await waitNextTick();
    expect(openSpy).toHaveBeenCalledWith('https://pub.nraft.do/safe-page', '_blank', 'noopener,noreferrer');

    // 5. [M-17] 確認 app.tsx 已統一抽取 handleNavigateHierarchyBack 並傳入 BlockEditor onNavigateHierarchyBack prop
    const appSrc = fs.readFileSync(path.resolve(__dirname, '../../src/app.tsx'), 'utf-8');
    expect(appSrc).toContain('const handleNavigateHierarchyBack');
    expect(appSrc).toContain('onNavigateHierarchyBack={');
  });

  // =========================================================================
  // 5. [M-20] TasksHub 刪除未快取筆記內嵌待辦：fallback ApiService.getDoc 與失敗中止
  // =========================================================================
  it('[M-20] TasksHub 單筆與批量刪除未快取筆記內嵌 todo 會 fallback 呼叫 ApiService.getDoc，失敗時中止且不移除 UI', async () => {
    const noteDoc: Document = createMockDocument({
      id: 'note-uncached-1',
      workspaceId: 'ws-reg-a',
      title: '產品會議記錄',
      isTask: false,
      blocks: [
        createMockBlock({ id: 'blk-keep', type: 'paragraph', content: '保留的段落' }),
        createMockBlock({ id: 'blk-inline-1', type: 'todo', content: '要刪除的筆記待辦 1', meta: { checked: false } }),
        createMockBlock({ id: 'blk-inline-2', type: 'todo', content: '要刪除的筆記待辦 2', meta: { checked: false } }),
      ],
    });

    const unifiedTasks: UnifiedTaskItem[] = [
      {
        taskKey: 'note-uncached-1::blk-inline-1',
        docId: 'note-uncached-1',
        blockId: 'blk-inline-1',
        isStandalone: false,
        docTitle: '產品會議記錄',
        content: '要刪除的筆記待辦 1',
        status: 'todo',
        updatedAt: 3000,
      },
      {
        taskKey: 'note-uncached-1::blk-inline-2',
        docId: 'note-uncached-1',
        blockId: 'blk-inline-2',
        isStandalone: false,
        docTitle: '產品會議記錄',
        content: '要刪除的筆記待辦 2',
        status: 'todo',
        updatedAt: 2000,
      },
    ];

    let serverTasks = [...unifiedTasks];
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    vi.spyOn(ApiService, 'getWorkspaceTasks').mockImplementation(async () => ({
      tasks: [...serverTasks],
      counts: { inbox: serverTasks.length, today: 0, upcoming: 0, overdue: 0, all: serverTasks.length },
    }));
    const getDocSpy = vi.spyOn(ApiService, 'getDoc').mockRejectedValueOnce(new Error('404 Note Not Found'));
    const onSaveDoc = vi.fn().mockImplementation(async (updatedDoc: Document) => {
      const remainingIds = new Set(updatedDoc.blocks.map((b) => b.id));
      serverTasks = serverTasks.filter(
        (t) => t.docId !== updatedDoc.id || remainingIds.has(t.blockId)
      );
    });

    const { container, unmount } = mountComponent(
      h(TasksHub, {
        docMeta: {},
        onSelectDoc: vi.fn(),
        onSaveDoc,
        onNewDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick(40);

    expect(container.textContent).toContain('要刪除的筆記待辦 1');
    expect(container.textContent).toContain('要刪除的筆記待辦 2');

    // 1. 單筆刪除：LocalDocStore 為空且 ApiService.getDoc 失敗 -> 必須提示失敗且保留任務在 UI
    const firstRow = container.querySelector('.nui-inbox-task-row') as HTMLElement;
    firstRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 }));
    await waitNextTick();
    const deleteMenuBtn = container.querySelector('.nui-task-context-menu__item--danger') as HTMLElement;
    expect(deleteMenuBtn).toBeTruthy();
    deleteMenuBtn.click();
    await waitNextTick(30);

    expect(getDocSpy).toHaveBeenCalledWith('ws-reg-a', 'note-uncached-1');
    expect(onSaveDoc).not.toHaveBeenCalled();
    expect(container.textContent).toContain('要刪除的筆記待辦 1');
    expect(toastMessage.value?.text).toContain('刪除任務失敗');
    expect(toastMessage.value?.text).not.toContain('已成功刪除任務');

    // 2. 單筆刪除 fallback 成功：ApiService.getDoc 返回完整文檔 -> 移除 blk-inline-1 並透過 onSaveDoc 保存
    getDocSpy.mockResolvedValueOnce({ document: noteDoc, backlinks: [], role: 'owner' });
    firstRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 }));
    await waitNextTick();
    const deleteMenuBtn2 = container.querySelector('.nui-task-context-menu__item--danger') as HTMLElement;
    expect(deleteMenuBtn2).toBeTruthy();
    deleteMenuBtn2.click();
    await waitNextTick(30);

    expect(onSaveDoc).toHaveBeenCalledTimes(1);
    const savedSingle = onSaveDoc.mock.calls[0][0] as Document;
    expect(savedSingle.blocks.map((b) => b.id)).toEqual(['blk-keep', 'blk-inline-2']);
    expect(container.textContent).not.toContain('要刪除的筆記待辦 1');
    expect(container.textContent).toContain('要刪除的筆記待辦 2');

    // 3. 批量刪除：未快取筆記文檔在 ApiService.getDoc 失敗時，絕不靜默跳過移除 UI
    getDocSpy.mockRejectedValueOnce(new Error('503 Backend Down'));
    (container.querySelector('[data-testid="batch-quick-select-all-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    (container.querySelector('[data-testid="batch-delete-selected-tasks-btn"]') as HTMLButtonElement).click();
    await waitNextTick(30);

    expect(container.textContent).toContain('要刪除的筆記待辦 2');
    expect(toastMessage.value?.text).toContain('批量刪除失敗');
  });

  // =========================================================================
  // 6. [H-B01] TasksHub handleTaskInsertItem 等待建立子文檔期間切換任務／工作區防護
  // =========================================================================
  it('[H-B01] TasksHub 插入子頁面期間若切換目標任務或工作區，絕不跨任務／跨工作區誤寫入', async () => {
    const now = Date.now();
    const taskDocA: Document = createMockDocument({
      id: 'task-ins-a',
      workspaceId: 'ws-reg-a',
      title: '任務 A',
      isTask: true,
      taskCategory: 'inbox',
      blocks: [createMockBlock({ id: 'ta-head', type: 'todo', content: '任務 A', meta: { checked: false } })],
    });
    const taskDocB: Document = createMockDocument({
      id: 'task-ins-b',
      workspaceId: 'ws-reg-a',
      title: '任務 B',
      isTask: true,
      taskCategory: 'inbox',
      blocks: [createMockBlock({ id: 'tb-head', type: 'todo', content: '任務 B', meta: { checked: false } })],
    });
    const docMeta = {
      'task-ins-a': { id: 'task-ins-a', title: '任務 A', isTask: true, taskCategory: 'inbox' as const, updatedAt: now },
      'task-ins-b': { id: 'task-ins-b', title: '任務 B', isTask: true, taskCategory: 'inbox' as const, updatedAt: now - 100 },
    };
    workspaceMeta.value = {
      workspaceId: 'ws-reg-a',
      name: '回歸空間 A',
      folders: [],
      docMeta,
    };
    activeTaskInboxDocId.value = 'task-ins-a';

    vi.spyOn(LocalDocStore, 'getDoc').mockImplementation(async (id) =>
      id === 'task-ins-b' ? taskDocB : taskDocA
    );
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    vi.spyOn(ApiService, 'getWorkspaceTasks').mockResolvedValue({
      tasks: [
        {
          taskKey: 'task-ins-a::__doc__',
          docId: 'task-ins-a',
          blockId: '__doc__',
          isStandalone: true,
          docTitle: '任務收件匣',
          content: '任務 A',
          status: 'todo',
          category: 'inbox',
          updatedAt: now,
        },
        {
          taskKey: 'task-ins-b::__doc__',
          docId: 'task-ins-b',
          blockId: '__doc__',
          isStandalone: true,
          docTitle: '任務收件匣',
          content: '任務 B',
          status: 'todo',
          category: 'inbox',
          updatedAt: now - 100,
        },
      ],
      counts: { inbox: 2, today: 0, upcoming: 0, overdue: 0, all: 2 },
    });

    const createSubDef = createDeferred<Document>();
    const onQuickCreateDoc = vi.fn(() => createSubDef.promise);
    const onSaveDoc = vi.fn();

    const { container, unmount } = mountComponent(
      h(TasksHub, {
        docMeta,
        onSelectDoc: vi.fn(),
        onSaveDoc,
        onNewDoc: vi.fn(),
        onQuickCreateDoc,
      })
    );
    unmountFn = unmount;
    await waitNextTick(50);

    const insertPageBtn = container.querySelector('[title="點擊建立子頁面"]') as HTMLElement | null;
    expect(insertPageBtn).not.toBeNull();
    insertPageBtn!.click();
    await waitNextTick(15);

    expect(onQuickCreateDoc).toHaveBeenCalledWith('子任務規劃頁', '', 'task-ins-a', true);

    // 在建立子文檔請求掛起期間，切換至任務 B（透過左側任務收件匣清單）
    const taskBItem = Array.from(container.querySelectorAll('.inbox-task-item')).find((el) =>
      el.textContent?.includes('任務 B')
    ) as HTMLElement | undefined;
    expect(taskBItem).toBeTruthy();
    taskBItem!.click();
    await waitNextTick(25);

    // 任務 A 的子頁面建立此時才完成 -> 絕不得寫入任務 B 畫布或呼叫 onSaveDoc 覆寫任務 B
    createSubDef.resolve(
      createMockDocument({
        id: 'sub-from-task-a',
        workspaceId: 'ws-reg-a',
        parentDocId: 'task-ins-a',
        isSubDoc: true,
        title: '子任務規劃頁',
      })
    );
    await waitNextTick(30);

    expect(onSaveDoc).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain('子任務規劃頁');
  });

  // =========================================================================
  // 7. [M-18] FileExplorer 垃圾桶跨工作區切換防護
  // =========================================================================
  it('[M-18] FileExplorer 位於垃圾桶時切換工作區會重抓新工作區並丟棄舊工作區飛行中 getTrash 回應', async () => {
    const trashDefA = createDeferred<{ docs: any[]; folders: any[] }>();
    const trashDefB = createDeferred<{ docs: any[]; folders: any[] }>();
    const getTrashSpy = vi.spyOn(ApiService, 'getTrash').mockImplementation((wsId) => {
      if (wsId === 'ws-reg-a') return trashDefA.promise;
      return trashDefB.promise;
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    unmountFn = () => {
      render(null, container);
      container.remove();
    };

    const renderExplorer = () => {
      render(
        h(FileExplorer, {
          folders: workspaceMeta.value?.folders || [],
          docMeta: workspaceMeta.value?.docMeta || {},
          activeFolderIdVal: 'trash',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onSelectFolder: vi.fn(),
        }),
        container
      );
    };

    renderExplorer();
    await waitNextTick(15);
    expect(getTrashSpy).toHaveBeenCalledWith('ws-reg-a');

    // 切換至工作區 B 並觸發重新渲染
    currentWorkspaceId.value = 'ws-reg-b';
    workspaceMeta.value = {
      workspaceId: 'ws-reg-b',
      name: '回歸空間 B',
      folders: [],
      docMeta: {},
    };
    renderExplorer();
    await waitNextTick(15);
    expect(getTrashSpy).toHaveBeenCalledWith('ws-reg-b');

    // 先讓 ws-reg-b 回應，再讓過期的 ws-reg-a 遲到回應
    trashDefB.resolve({
      docs: [{ id: 'trash-b-doc', title: 'B 空間垃圾', deletedAt: 1700000100, updatedAt: 1700000100 }],
      folders: [],
    });
    await waitNextTick(15);

    trashDefA.resolve({
      docs: [{ id: 'trash-a-stale', title: 'A 空間舊垃圾', deletedAt: 1700000000, updatedAt: 1700000000 }],
      folders: [],
    });
    await waitNextTick(20);

    expect(workspaceMeta.value?.docMeta['trash-b-doc']).toBeDefined();
    expect(workspaceMeta.value?.docMeta['trash-a-stale']).toBeUndefined();
  });

  // =========================================================================
  // 8. [M-21] CalendarView 切月／回今日計時器清除與 unmount cleanup
  // =========================================================================
  it('[M-21] CalendarView 快速連按切月／回今日清除前次計時器，且 unmount 時正確清理不觸發延遲滾動', async () => {
    vi.spyOn(ApiService, 'getWorkspaceTasks').mockResolvedValue({
      tasks: [],
      counts: { inbox: 0, today: 0, upcoming: 0, overdue: 0, all: 0 },
    });
    const scrollIntoViewMock = vi.fn();
    const origScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    try {
      vi.useFakeTimers();
      const { container, unmount } = mountComponent(
        h(CalendarView, {
          docMeta: {},
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
        })
      );
      unmountFn = unmount;
      await vi.advanceTimersByTimeAsync(20);

      const nextBtn = container.querySelector('.nui-cal-nav-btn--next') as HTMLButtonElement;
      const prevBtn = container.querySelector('.nui-cal-nav-btn--prev') as HTMLButtonElement;
      const todayBtn = container.querySelector('.nui-cal-nav-btn--today') as HTMLButtonElement;
      expect(nextBtn).not.toBeNull();
      expect(prevBtn).not.toBeNull();
      expect(todayBtn).not.toBeNull();

      // 連續快速點擊 3 次，應只保留最後一次 timer，不重複觸發前兩次 scrollIntoView
      scrollIntoViewMock.mockClear();
      nextBtn.click();
      prevBtn.click();
      todayBtn.click();
      await vi.advanceTimersByTimeAsync(60);
      expect(scrollIntoViewMock).toHaveBeenCalledTimes(1);

      // 再次點擊後在 50ms 內 unmount -> timer 應被清除，絕不再觸發 scrollIntoView
      scrollIntoViewMock.mockClear();
      nextBtn.click();
      unmount();
      unmountFn = null;
      await vi.advanceTimersByTimeAsync(100);
      expect(scrollIntoViewMock).not.toHaveBeenCalled();
    } finally {
      Element.prototype.scrollIntoView = origScrollIntoView;
      vi.useRealTimers();
    }
  });
});
