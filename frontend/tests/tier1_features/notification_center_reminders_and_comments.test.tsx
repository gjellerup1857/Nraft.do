import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { useState } from 'preact/hooks';
import { NotificationBell } from '../../src/components/Layout/NotificationPopover';
import { TabBar } from '../../src/components/Layout/TabBar';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import { currentWorkspaceId, token, currentUser } from '../../src/state/auth';
import { currentDoc, currentDocRole, workspaceMeta, sharedDocsCache, upsertSharedDoc } from '../../src/state/docs';
import {
  activeView,
  isSharedDocView,
  showFormatPanel,
  editorRightSidebarMode,
  toastMessage,
} from '../../src/state/ui';
import {
  resetNotificationsState,
  notificationsList,
  unreadNotificationCount,
  remindersList,
} from '../../src/state/notifications';
import { mountComponent, waitNextTick, createMockDocument } from '../test_helpers';
import type { Document, NotificationItem, ReminderItem } from '../../src/types';

describe('通知中心 UI（圖片 1-4）與評論訊息遷移至通知中心（圖片 5）整合測試', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    token.value = 'test-token-notif';
    currentWorkspaceId.value = 'ws-notif-ui';
    currentUser.value = {
      id: 'u-1',
      email: 'yunzi@nraft.do',
      displayName: '耘子',
      workspaces: ['ws-notif-ui'],
    };
    currentDocRole.value = 'owner';
    isSharedDocView.value = false;
    toastMessage.value = null;
    currentDoc.value = createMockDocument({
      id: 'doc-ef614ae3',
      workspaceId: 'ws-notif-ui',
      title: '自然語言查詢',
    });
    workspaceMeta.value = {
      workspaceId: 'ws-notif-ui',
      name: '工作區',
      folders: [],
      docMeta: {
        'doc-ef614ae3': {
          id: 'doc-ef614ae3',
          title: '自然語言查詢',
          updatedAt: Date.now(),
        },
      },
    };
    resetNotificationsState();
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    resetNotificationsState();
    vi.restoreAllMocks();
  });

  it('TC-NOTIF-UI-01 (圖片 1 & 2): 活動紀錄空狀態、瞭解更多、⋯ 選單「全部標記為已讀」與「重新載入通知」', async () => {
    const getNotifsSpy = vi.spyOn(ApiService, 'getNotifications').mockResolvedValue({
      notifications: [],
      unreadCount: 0,
    });
    const getRemindersSpy = vi.spyOn(ApiService, 'getReminders').mockResolvedValue({
      reminders: [],
      activeCount: 0,
      resolvedCount: 0,
    });
    const markAllSpy = vi.spyOn(ApiService, 'markNotificationsRead').mockResolvedValue({
      unreadCount: 0,
    });

    const { container, unmount } = mountComponent(h(NotificationBell, { onSelectDoc: vi.fn() }));
    unmountFn = unmount;

    // 點擊右上角鈴鐺展開通知面板
    (container.querySelector('[data-testid="notification-bell-btn"]') as HTMLButtonElement).click();
    await waitNextTick(20);

    const popover = container.querySelector('[data-testid="notification-popover"]')!;
    expect(popover).not.toBeNull();
    expect(popover.textContent).toContain('通知');
    expect(popover.textContent).toContain('活動紀錄');
    expect(popover.textContent).toContain('提醒事項');
    expect(popover.textContent).toContain('還沒有通知');
    expect(popover.textContent).toContain('當有人提及你、對你的文件發表評論或回覆你的評論時，你會在此處收到通知。');

    // 點擊「瞭解更多」展開說明
    (container.querySelector('[data-testid="notification-learn-more-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    expect(container.querySelector('[data-testid="activity-learn-more-box"]')).not.toBeNull();

    // 點擊右上角 ⋯ 展開下拉選單（圖片 1）
    (container.querySelector('[data-testid="notifications-more-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    const menu = container.querySelector('[data-testid="notifications-more-menu"]')!;
    expect(menu).not.toBeNull();
    expect(menu.textContent).toContain('全部標記為已讀');
    expect(menu.textContent).toContain('重新載入通知');

    // 點擊「重新載入通知」
    const prevCalls = getNotifsSpy.mock.calls.length;
    (container.querySelector('[data-testid="notifications-reload-btn"]') as HTMLButtonElement).click();
    await waitNextTick(20);
    expect(getNotifsSpy.mock.calls.length).toBeGreaterThan(prevCalls);
    expect(getRemindersSpy).toHaveBeenCalled();

    // 再度展開 ⋯ 並點擊「全部標記為已讀」
    (container.querySelector('[data-testid="notifications-more-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    (container.querySelector('[data-testid="notifications-mark-all-read-btn"]') as HTMLButtonElement).click();
    await waitNextTick(20);
    expect(markAllSpy).toHaveBeenCalledWith('ws-notif-ui', { all: true });
  });

  it('TC-NOTIF-UI-02 (圖片 3 & 4): 提醒事項分頁、建立提醒表單、標記已解決、顯示/隱藏已解決與刪除', async () => {
    const storeReminders: ReminderItem[] = [];
    vi.spyOn(ApiService, 'getNotifications').mockResolvedValue({ notifications: [], unreadCount: 0 });
    vi.spyOn(ApiService, 'getReminders').mockImplementation(async () => ({
      reminders: [...storeReminders],
      activeCount: storeReminders.filter((r) => !r.resolvedAt).length,
      resolvedCount: storeReminders.filter((r) => r.resolvedAt > 0).length,
    }));
    const createRemSpy = vi.spyOn(ApiService, 'createReminder').mockImplementation(async (_ws, payload) => {
      const created: ReminderItem = {
        id: 'rem-ui-1',
        source: 'custom',
        title: payload.title,
        preset: payload.preset,
        reminderAt: payload.reminderAt,
        resolvedAt: 0,
        docId: payload.docId,
        docTitle: payload.docTitle,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      storeReminders.unshift(created);
      return { reminder: created };
    });
    const patchRemSpy = vi.spyOn(ApiService, 'patchReminder').mockImplementation(async (_ws, id, patch) => {
      const target = storeReminders.find((r) => r.id === id)!;
      target.resolvedAt = patch.resolved ? Date.now() : 0;
      return { reminder: { ...target } };
    });
    const deleteRemSpy = vi.spyOn(ApiService, 'deleteReminder').mockImplementation(async (_ws, id) => {
      const idx = storeReminders.findIndex((r) => r.id === id);
      if (idx >= 0) storeReminders.splice(idx, 1);
      return { deletedId: id };
    });

    const { container, unmount } = mountComponent(h(NotificationBell, { onSelectDoc: vi.fn() }));
    unmountFn = unmount;

    (container.querySelector('[data-testid="notification-bell-btn"]') as HTMLButtonElement).click();
    await waitNextTick(20);

    // 切換至「提醒事項」分頁（圖片 3）
    (container.querySelector('[data-testid="notification-tab-reminders"]') as HTMLButtonElement).click();
    await waitNextTick(20);

    expect(container.querySelector('[data-testid="reminders-header-add-btn"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="notifications-more-btn"]')).toBeNull();
    expect(container.querySelector('[data-testid="reminders-empty-state"]')?.textContent).toContain(
      '建立提醒，不再遺忘任務或想法'
    );
    expect(container.querySelector('[data-testid="reminders-toggle-resolved-btn"]')?.textContent).toContain(
      '顯示已解決的提醒'
    );

    // 點擊「提醒功能如何運作？」展開說明
    (container.querySelector('[data-testid="reminders-how-it-works-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    expect(container.querySelector('[data-testid="reminders-guide-box"]')).not.toBeNull();

    // 點擊「新增提醒」進入「建立提醒」視圖（圖片 4）
    (container.querySelector('[data-testid="reminders-empty-add-btn"]') as HTMLButtonElement).click();
    await waitNextTick();

    const createView = container.querySelector('[data-testid="create-reminder-view"]') as HTMLFormElement;
    expect(createView).not.toBeNull();
    expect(createView.textContent).toContain('建立提醒');

    // 標題空白時「建立」鈕應為禁用態
    const submitBtn = container.querySelector('[data-testid="create-reminder-submit-btn"]') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    // 輸入標題並選擇「明天上午」時間選項
    const titleInput = container.querySelector('[data-testid="create-reminder-title-input"]') as HTMLInputElement;
    titleInput.value = '檢視自然語言查詢規格';
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    expect(submitBtn.disabled).toBe(false);

    (container.querySelector('[data-testid="create-reminder-time-trigger"]') as HTMLButtonElement).click();
    await waitNextTick();
    (container.querySelector('[data-testid="reminder-preset-tomorrow_morning"]') as HTMLButtonElement).click();
    await waitNextTick();

    // 提交建立提醒
    createView.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await waitNextTick(25);

    expect(createRemSpy).toHaveBeenCalledWith(
      'ws-notif-ui',
      expect.objectContaining({
        title: '檢視自然語言查詢規格',
        preset: 'tomorrow_morning',
        docId: 'doc-ef614ae3',
      })
    );
    expect(remindersList.value.length).toBe(1);
    expect(container.querySelector('[data-testid="reminders-active-list"]')?.textContent).toContain(
      '檢視自然語言查詢規格'
    );

    // 勾選標記為「已解決」
    (container.querySelector('[data-testid="reminder-resolve-btn-rem-ui-1"]') as HTMLButtonElement).click();
    await waitNextTick(20);
    expect(patchRemSpy).toHaveBeenCalledWith('ws-notif-ui', 'rem-ui-1', { resolved: true });
    expect(container.querySelector('[data-testid="reminders-empty-state"]')).not.toBeNull();

    // 點擊底部「顯示已解決的提醒」展開已解決項目並可刪除
    (container.querySelector('[data-testid="reminders-toggle-resolved-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    expect(container.querySelector('[data-testid="reminders-resolved-list"]')?.textContent).toContain(
      '檢視自然語言查詢規格'
    );

    // 還原為未解決再刪除
    (container.querySelector('[data-testid="reminder-unresolve-btn-rem-ui-1"]') as HTMLButtonElement).click();
    await waitNextTick(20);
    expect(patchRemSpy).toHaveBeenLastCalledWith('ws-notif-ui', 'rem-ui-1', { resolved: false });

    (container.querySelector('[data-testid="reminder-delete-btn-rem-ui-1"]') as HTMLButtonElement).click();
    await waitNextTick(20);
    expect(deleteRemSpy).toHaveBeenCalledWith('ws-notif-ui', 'rem-ui-1');
    expect(remindersList.value.length).toBe(0);
  });

  it('TC-NOTIF-UI-03 (圖片 5): 評論訊息自連結卡片下方遷移至通知中心，點擊評論徽章開啟通知並支援即時同步刪除與回覆', async () => {
    vi.spyOn(ApiService, 'getNotifications').mockImplementation(async () => ({
      notifications: notificationsList.value,
      unreadCount: notificationsList.value.filter((n) => !n.readAt).length,
    }));
    vi.spyOn(ApiService, 'getReminders').mockResolvedValue({
      reminders: [],
      activeCount: 0,
      resolvedCount: 0,
    });
    const deleteNotifSpy = vi.spyOn(ApiService, 'deleteNotification').mockImplementation(async (_ws, id) => {
      const parts = id.split('::');
      return {
        deletedId: id,
        unreadCount: 0,
        deletedComment: {
          docId: parts[1] || 'doc-ef614ae3',
          blockId: parts[2] || 'blk-link-1',
          commentId: parts[3] || 'cmt-1',
        },
      };
    });
    const replyCommentSpy = vi.spyOn(ApiService, 'createBlockComment').mockImplementation(
      async (_ws, payload) => {
        const newComment = {
          id: 'cmt-reply-99',
          quote: payload.quote || 'myaccount.google.com — details',
          content: payload.content,
          author: '耘子',
          createdAt: Date.now(),
        };
        const newNotif: NotificationItem = {
          id: `cmtnotif::${payload.docId}::${payload.blockId}::${newComment.id}`,
          userEmail: 'yunzi@nraft.do',
          kind: 'comment',
          docId: payload.docId,
          blockId: payload.blockId,
          actor: '耘子',
          payload: {
            commentId: newComment.id,
            author: '耘子',
            content: newComment.content,
            quote: newComment.quote,
            docTitle: '自然語言查詢',
          },
          readAt: 0,
          createdAt: newComment.createdAt,
        };
        return { comment: newComment, notification: newNotif };
      }
    );

    const initialDoc: Document = createMockDocument({
      id: 'doc-ef614ae3',
      workspaceId: 'ws-notif-ui',
      title: '自然語言查詢',
      blocks: [
        {
          id: 'blk-link-1',
          type: 'link',
          content: 'https://myaccount.google.com/u/1/family/details',
          meta: {
            url: 'https://myaccount.google.com/u/1/family/details',
            linkTitle: 'myaccount.google.com — details',
            linkLayout: 'regular',
            comments: [],
          },
        },
      ],
    });
    currentDoc.value = initialDoc;
    let latestDoc = initialDoc;

    function CombinedHarness() {
      const [doc, setDoc] = useState<Document>(initialDoc);
      return h('div', null, [
        h(NotificationBell, { onSelectDoc: vi.fn() }),
        h(BlockEditor, {
          document: doc,
          allDocs: [],
          backlinks: [],
          onSave: (next) => {
            setDoc(next);
            latestDoc = next;
            currentDoc.value = next;
          },
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn(async () => initialDoc),
        }),
      ]);
    }

    const { container, unmount } = mountComponent(h(CombinedHarness, null));
    unmountFn = unmount;
    await waitNextTick(20);

    // 1. 在連結卡片輸入評論「你好」
    (container.querySelector('[data-testid="link-card-comment-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    const commentInput = container.querySelector('[data-testid="link-card-comment-input"]') as HTMLInputElement;
    commentInput.value = '你好';
    commentInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    (container.querySelector('[data-testid="link-card-comment-popover"]') as HTMLFormElement).dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true })
    );
    await waitNextTick(25);

    // 2. 驗證連結卡片下方不再直接展開評論清單（已遷移至通知中心），但保留「1 則評論」計數徽章
    expect(container.querySelector('[data-testid="link-card-comments-list"]')).toBeNull();
    const countPill = container.querySelector('[data-testid="link-card-comment-count-pill"]') as HTMLButtonElement;
    expect(countPill).not.toBeNull();
    expect(countPill.textContent).toContain('1 則評論');

    // 3. 點擊「1 則評論」摘要鈕展開浮動「評論」討論串 Popover（顯示「耘子 / 你好」），並可透過 ⋯ → 在通知中心檢視開啟通知中心
    countPill.click();
    await waitNextTick(25);

    const blockCommentPopover = container.querySelector('[data-testid="block-comment-popover-blk-link-1"]')!;
    expect(blockCommentPopover).not.toBeNull();
    expect(blockCommentPopover.textContent).toContain('評論');
    expect(blockCommentPopover.textContent).toContain('耘子');
    expect(blockCommentPopover.textContent).toContain('你好');

    (container.querySelector('[data-testid="block-comment-more-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    (container.querySelector('[data-testid="block-comment-open-notifications"]') as HTMLButtonElement).click();
    await waitNextTick(25);

    const popover = container.querySelector('[data-testid="notification-popover"]')!;
    expect(popover).not.toBeNull();
    expect(popover.textContent).toContain('耘子');
    expect(popover.textContent).toContain('你好');
    expect(popover.textContent).toContain('myaccount.google.com — details');

    const createdNotifId = notificationsList.value[0].id;

    // 4. 在通知中心回覆評論，驗證同步回編輯器畫布（變為 2 則評論）
    (container.querySelector(`[data-testid="notification-reply-btn-${createdNotifId}"]`) as HTMLButtonElement).click();
    await waitNextTick();
    const replyInput = container.querySelector('[data-testid="notification-reply-input"]') as HTMLInputElement;
    replyInput.value = '收到，馬上跟進';
    replyInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    (container.querySelector(`[data-testid="notification-reply-form-${createdNotifId}"]`) as HTMLFormElement).dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true })
    );
    await waitNextTick(30);

    expect(replyCommentSpy).toHaveBeenCalledWith(
      'ws-notif-ui',
      expect.objectContaining({
        docId: 'doc-ef614ae3',
        blockId: 'blk-link-1',
        content: '收到，馬上跟進',
      })
    );
    expect(container.querySelector('[data-testid="link-card-comment-count-pill"]')?.textContent).toContain('2 則評論');

    // 5. 在通知中心刪除原本的評論，驗證呼叫 API 並同步更新畫布回「1 則評論」
    (container.querySelector(`[data-testid="notification-delete-btn-${createdNotifId}"]`) as HTMLButtonElement).click();
    await waitNextTick(30);

    expect(deleteNotifSpy).toHaveBeenCalledWith('ws-notif-ui', createdNotifId);
    expect(container.querySelector('[data-testid="link-card-comment-count-pill"]')?.textContent).toContain('1 則評論');
    expect(latestDoc.blocks[0].meta?.comments?.length).toBeGreaterThanOrEqual(1);
  });

  it('TC-BLOCK-SOCIAL-01: 任意內容區塊顯示表情膠囊 + ☺+ + 評論摘要，點擊淡紫高亮並展開評論 Popover 與 ⋯ 選單完整操作', async () => {
    const initialDoc: Document = createMockDocument({
      id: 'doc-block-social',
      workspaceId: 'ws-notif-ui',
      title: '無標題頁面',
      blocks: [
        {
          id: 'blk-todo-1',
          type: 'todo',
          content: '我痕好',
          meta: {
            checked: false,
            reactions: ['😄'],
            comments: [
              {
                id: 'cmt-todo-1',
                quote: '我痕好',
                content: '確認一下日期',
                author: 'Olive Hippo',
                createdAt: Date.now() - 5000,
              },
            ],
          },
        },
        {
          id: 'blk-para-1',
          type: 'paragraph',
          content: '建立商品並切換類型',
          meta: {
            reactions: [],
            comments: [
              {
                id: 'cmt-para-1',
                quote: '建立商品並切換類型',
                content: '烏已',
                author: 'Olive Hippo',
                createdAt: Date.now() - 3000,
              },
              {
                id: 'cmt-para-old',
                quote: '建立商品並切換類型',
                content: '先前已確認的歷史討論',
                author: '耘子',
                createdAt: Date.now() - 86400000,
                resolvedAt: Date.now() - 3600000,
              },
            ],
          },
        },
      ],
    });
    currentDoc.value = initialDoc;
    let latestDoc = initialDoc;

    // 預載對應通知以驗證解決與刪除同步通知中心
    notificationsList.value = [
      {
        id: 'cmtnotif::doc-block-social::blk-para-1::cmt-para-1',
        userEmail: 'rebecca@example.com',
        kind: 'comment',
        docId: 'doc-block-social',
        blockId: 'blk-para-1',
        actor: 'Olive Hippo',
        payload: {
          commentId: 'cmt-para-1',
          author: 'Olive Hippo',
          content: '烏已',
          docTitle: '無標題頁面',
        },
        readAt: 0,
        createdAt: Date.now() - 3000,
      },
    ];
    unreadNotificationCount.value = 1;

    function EditorHarness() {
      const [doc, setDoc] = useState<Document>(initialDoc);
      return h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        onSave: (next) => {
          setDoc(next);
          latestDoc = next;
          currentDoc.value = next;
        },
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(async () => initialDoc),
      });
    }

    const { container, unmount } = mountComponent(h(EditorHarness, null));
    unmountFn = unmount;
    await waitNextTick(25);

    // 1. 圖片 1：待辦區塊顯示「😄 1」表情膠囊 + ☺+ 按鈕 + 「1 則評論 剛才」
    const reactionPill = container.querySelector('[data-testid="block-reaction-pill-blk-todo-1-😄"]') as HTMLButtonElement;
    expect(reactionPill).not.toBeNull();
    expect(reactionPill.textContent).toContain('😄');
    expect(reactionPill.textContent).toContain('1');

    const addReactionBtn = container.querySelector('[data-testid="block-add-reaction-btn-blk-todo-1"]') as HTMLButtonElement;
    expect(addReactionBtn).not.toBeNull();
    addReactionBtn.click();
    await waitNextTick();
    const picker = container.querySelector('[data-testid="block-reaction-picker-blk-todo-1"]');
    expect(picker).not.toBeNull();
    const heartBtn = Array.from(picker!.querySelectorAll('button')).find((b) => b.textContent === '❤️') as HTMLButtonElement;
    heartBtn.click();
    await waitNextTick(25);
    expect(container.querySelector('[data-testid="block-reaction-pill-blk-todo-1-❤️"]')).not.toBeNull();

    // 2. 圖片 2：點擊段落區塊「1 則評論 剛才」-> 區塊淡紫高亮並展開浮動評論 Popover
    const paraSummaryBtn = container.querySelector('[data-testid="block-comment-summary-btn-blk-para-1"]') as HTMLButtonElement;
    expect(paraSummaryBtn).not.toBeNull();
    expect(paraSummaryBtn.textContent).toContain('1 則評論');
    expect(paraSummaryBtn.textContent).toContain('剛才');

    paraSummaryBtn.click();
    await waitNextTick(25);

    const paraRow = container.querySelector('#block-blk-para-1')!;
    expect(paraRow.className).toContain('nraft-block-row--comment-open');
    expect(paraRow.querySelector('.nraft-block-item--comment-open')).not.toBeNull();

    const paraPopover = container.querySelector('[data-testid="block-comment-popover-blk-para-1"]')!;
    expect(paraPopover).not.toBeNull();
    expect(paraPopover.textContent).toContain('Olive Hippo');
    expect(paraPopover.textContent).toContain('烏已');

    // 3. 在底部「輸入你的評論」輸入新評論並送出 -> 變為 2 則評論並同步推送至通知中心
    const draftInput = paraPopover.querySelector('[data-testid="block-comment-input"]') as HTMLInputElement;
    draftInput.value = '明天補上規格';
    draftInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    (paraPopover.querySelector('form') as HTMLFormElement).dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true })
    );
    await waitNextTick(25);

    expect(container.querySelector('[data-testid="block-comment-summary-btn-blk-para-1"]')?.textContent).toContain('2 則評論');
    expect(notificationsList.value.some((n) => n.payload?.content === '明天補上規格')).toBe(true);

    // 4. 圖片 3：打開 ⋯ 選單驗證「複製連結」「刪除討論串」「顯示已解決的主題」，並測試展開已解決主題與「重新開啟」
    (paraPopover.querySelector('[data-testid="block-comment-more-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    const moreMenu = container.querySelector('[data-testid="block-comment-more-menu"]')!;
    expect(moreMenu).not.toBeNull();
    expect(moreMenu.textContent).toContain('複製連結');
    expect(moreMenu.textContent).toContain('刪除討論串');
    expect(moreMenu.textContent).toContain('顯示已解決的主題 (1)');

    (moreMenu.querySelector('[data-testid="block-comment-toggle-resolved"]') as HTMLButtonElement).click();
    await waitNextTick();
    const resolvedSection = paraPopover.querySelector('[data-testid="block-comment-resolved-list"]')!;
    expect(resolvedSection).not.toBeNull();
    expect(resolvedSection.textContent).toContain('先前已確認的歷史討論');

    (resolvedSection.querySelector('[data-testid="block-comment-reopen-cmt-para-old"]') as HTMLButtonElement).click();
    await waitNextTick(25);
    expect(container.querySelector('[data-testid="block-comment-summary-btn-blk-para-1"]')?.textContent).toContain('3 則評論');

    // 5. 點擊 ✓ 解決討論串 -> 評論摘要消失、對應通知標記已解決且已讀
    (paraPopover.querySelector('[data-testid="block-comment-resolve-thread"]') as HTMLButtonElement).click();
    await waitNextTick(25);

    expect(container.querySelector('[data-testid="block-comment-summary-btn-blk-para-1"]')).toBeNull();
    expect(latestDoc.blocks[1].meta?.comments?.every((c) => Boolean(c.resolvedAt && c.resolvedAt > 0))).toBe(true);
    const resolvedNotif = notificationsList.value.find((n) => n.payload?.commentId === 'cmt-para-1');
    expect(Number(resolvedNotif?.payload?.resolvedAt || 0)).toBeGreaterThan(0);
    expect(Number(resolvedNotif?.readAt || 0)).toBeGreaterThan(0);

    // 6. 切換到待辦區塊打開評論 Popover，點 ⋯ → 刪除討論串 -> 清除未解決評論並關閉 Popover
    (container.querySelector('[data-testid="block-comment-summary-btn-blk-todo-1"]') as HTMLButtonElement).click();
    await waitNextTick(25);
    (container.querySelector('[data-testid="block-comment-more-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    (container.querySelector('[data-testid="block-comment-delete-thread"]') as HTMLButtonElement).click();
    await waitNextTick(25);

    expect(container.querySelector('[data-testid="block-comment-summary-btn-blk-todo-1"]')).toBeNull();
    expect(latestDoc.blocks[0].meta?.comments?.length || 0).toBe(0);
  });

  it('TC-BLOCK-SOCIAL-GUEST-AND-VIEWER: 未登入訪客與僅查看權限（viewer）檢視文件時，皆可對任意區塊與連結卡片添加表情符號與評論，且嚴守唯讀邊界', async () => {
    window.localStorage.removeItem('nraft_guest_display_name');
    window.localStorage.removeItem('nraft_viewer_reactions');

    // === 情境 A：未登入匿名訪客查看公開分享文件 ===
    token.value = null;
    currentUser.value = null;
    isSharedDocView.value = true;
    currentDocRole.value = 'viewer';

    const guestReactions: Record<string, string[]> = { 'blk-guest-p1': [] };
    const guestComments: Record<string, any[]> = { 'blk-guest-p1': [] };
    const onSaveSpy = vi.fn();

    const reactSpy = vi.spyOn(ApiService, 'togglePublicBlockReaction').mockImplementation(
      async (_docId, blockId, payload) => {
        const list = [...(guestReactions[blockId] || [])];
        let added = false;
        if (payload.action === 'remove') {
          const idx = list.lastIndexOf(payload.emoji);
          if (idx >= 0) list.splice(idx, 1);
          added = false;
        } else {
          list.push(payload.emoji);
          added = true;
        }
        guestReactions[blockId] = list;
        return { emoji: payload.emoji, added, reactions: list };
      }
    );

    const commentSpy = vi.spyOn(ApiService, 'addPublicBlockComment').mockImplementation(
      async (_docId, blockId, payload) => {
        const created = {
          id: `cmt-pub-${(guestComments[blockId]?.length || 0) + 1}`,
          quote: payload.quote || '',
          content: payload.content,
          author: payload.guestName || '僅查看小美',
          createdAt: Date.now(),
        };
        guestComments[blockId] = [...(guestComments[blockId] || []), created];
        return { comment: created, comments: guestComments[blockId] };
      }
    );

    const sharedDoc: Document = createMockDocument({
      id: 'doc-shared-guest',
      workspaceId: 'ws-owner',
      title: '公開說明書',
      blocks: [
        {
          id: 'blk-guest-p1',
          type: 'paragraph',
          content: '這是一段公開可閱讀的說明文字',
          meta: { reactions: [], comments: [] },
        },
        {
          id: 'blk-guest-link',
          type: 'link',
          content: 'https://nraft.do/docs',
          meta: {
            url: 'https://nraft.do/docs',
            linkTitle: 'Nraft 官方文件',
            linkLayout: 'regular',
            reactions: ['😄'],
            comments: [],
          },
        },
      ],
    });
    currentDoc.value = sharedDoc;

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: sharedDoc,
        allDocs: [],
        backlinks: [],
        readOnly: true,
        canEdit: false,
        onSave: onSaveSpy,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(async () => sharedDoc),
      })
    );
    unmountFn = unmount;
    await waitNextTick(25);

    // 1. 空白段落呈現唯讀懸浮社群操作列（☺+ 與 💬），點擊 ☺+ 選取 🔥
    const hoverAddReactBtn = container.querySelector('[data-testid="block-hover-add-reaction-blk-guest-p1"]') as HTMLButtonElement;
    expect(hoverAddReactBtn).not.toBeNull();
    hoverAddReactBtn.click();
    await waitNextTick();
    const hoverPicker = container.querySelector('[data-testid="block-hover-reaction-picker-blk-guest-p1"]')!;
    expect(hoverPicker).not.toBeNull();
    (Array.from(hoverPicker.querySelectorAll('button')).find((b) => b.textContent === '🔥') as HTMLButtonElement).click();
    await waitNextTick(30);

    expect(reactSpy).toHaveBeenCalledWith('doc-shared-guest', 'blk-guest-p1', { emoji: '🔥', action: 'add' });
    expect(onSaveSpy).not.toHaveBeenCalled();
    const firePill = container.querySelector('[data-testid="block-reaction-pill-blk-guest-p1-🔥"]') as HTMLButtonElement;
    expect(firePill).not.toBeNull();
    expect(firePill.textContent).toContain('1');

    // 再點一次 🔥 膠囊收回（action: 'remove'）
    firePill.click();
    await waitNextTick(30);
    expect(reactSpy).toHaveBeenCalledWith('doc-shared-guest', 'blk-guest-p1', { emoji: '🔥', action: 'remove' });
    expect(container.querySelector('[data-testid="block-reaction-pill-blk-guest-p1-🔥"]')).toBeNull();

    // 2. 點擊空白段落懸浮 💬 展開浮動評論 Popover：自訂訪客暱稱並發表評論
    (container.querySelector('[data-testid="block-hover-add-comment-blk-guest-p1"]') as HTMLButtonElement).click();
    await waitNextTick(25);

    const guestPopover = container.querySelector('[data-testid="block-comment-popover-blk-guest-p1"]')!;
    expect(guestPopover).not.toBeNull();
    // 唯讀／未登入訪客不得看到「解決此討論串」按鈕，⋯ 選單內不得出現「刪除討論串」或「在通知中心檢視」
    expect(guestPopover.querySelector('[data-testid="block-comment-resolve-thread"]')).toBeNull();
    (guestPopover.querySelector('[data-testid="block-comment-more-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    const guestMoreMenu = container.querySelector('[data-testid="block-comment-more-menu"]')!;
    expect(guestMoreMenu.textContent).toContain('複製連結');
    expect(guestMoreMenu.textContent).toContain('顯示已解決的主題');
    expect(guestMoreMenu.querySelector('[data-testid="block-comment-delete-thread"]')).toBeNull();
    expect(guestMoreMenu.querySelector('[data-testid="block-comment-open-notifications"]')).toBeNull();

    // 自訂訪客暱稱為 Sunny Otter
    (guestPopover.querySelector('[data-testid="block-comment-guest-name-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    const nameInput = guestPopover.querySelector('[data-testid="block-comment-guest-name-input"]') as HTMLInputElement;
    nameInput.value = 'Sunny Otter';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    (guestPopover.querySelector('[data-testid="block-comment-guest-name-save"]') as HTMLButtonElement).click();
    await waitNextTick();

    // 送出評論
    const guestDraftInput = guestPopover.querySelector('[data-testid="block-comment-input"]') as HTMLInputElement;
    guestDraftInput.value = '訪客也能順利評論！';
    guestDraftInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    (guestPopover.querySelector('form') as HTMLFormElement).dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true })
    );
    await waitNextTick(30);

    expect(commentSpy).toHaveBeenCalledWith(
      'doc-shared-guest',
      'blk-guest-p1',
      expect.objectContaining({
        content: '訪客也能順利評論！',
        guestName: 'Sunny Otter',
      })
    );
    expect(guestPopover.textContent).toContain('Sunny Otter');
    expect(guestPopover.textContent).toContain('訪客也能順利評論！');
    expect(onSaveSpy).not.toHaveBeenCalled();

    // 3. 連結卡片在唯讀訪客模式下仍保留表情與評論按鈕，並隱藏「⋯ 更多編輯選項」
    expect(container.querySelector('[data-testid="link-card-reaction-btn"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="link-card-comment-btn"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="link-card-more-btn"]')).toBeNull();

    unmount();
    unmountFn = null;

    // === 情境 B：已登入但僅查看權限（viewer）檢視文件 ===
    token.value = 'viewer-jwt-token';
    currentUser.value = {
      id: 'u-viewer',
      email: 'viewer@example.com',
      displayName: '僅查看小美',
      workspaces: ['ws-owner'],
    };
    isSharedDocView.value = false;
    currentDocRole.value = 'viewer';

    guestReactions['blk-guest-link'] = ['😄'];
    const viewerMount = mountComponent(
      h(BlockEditor, {
        document: sharedDoc,
        allDocs: [],
        backlinks: [],
        readOnly: true,
        canEdit: false,
        onSave: onSaveSpy,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(async () => sharedDoc),
      })
    );
    unmountFn = viewerMount.unmount;
    await waitNextTick(25);

    // 點擊連結卡片既有「😄 1」膠囊 -> 應 +1 變「😄 2」（絕不誤刪原作者的表情）
    const linkSmilePill = viewerMount.container.querySelector('[data-testid="link-card-reaction-pill-😄"]') as HTMLButtonElement;
    expect(linkSmilePill).not.toBeNull();
    linkSmilePill.click();
    await waitNextTick(30);
    expect(reactSpy).toHaveBeenCalledWith('doc-shared-guest', 'blk-guest-link', { emoji: '😄', action: 'add' });
    expect(viewerMount.container.querySelector('[data-testid="link-card-reaction-pill-😄"]')?.textContent).toContain('2');

    // 點擊連結卡片 Hover 評論鈕 -> 直接展開浮動評論 Popover，已登入 viewer 不顯示訪客改名列，但可正常送出評論
    (viewerMount.container.querySelector('[data-testid="link-card-comment-btn"]') as HTMLButtonElement).click();
    await waitNextTick(25);
    const linkPopover = viewerMount.container.querySelector('[data-testid="block-comment-popover-blk-guest-link"]')!;
    expect(linkPopover).not.toBeNull();
    expect(linkPopover.querySelector('[data-testid="block-comment-guest-bar"]')).toBeNull();
    expect(linkPopover.querySelector('[data-testid="block-comment-resolve-thread"]')).toBeNull();

    const viewerInput = linkPopover.querySelector('[data-testid="block-comment-input"]') as HTMLInputElement;
    viewerInput.value = '僅查看權限留言測試';
    viewerInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    (linkPopover.querySelector('form') as HTMLFormElement).dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true })
    );
    await waitNextTick(30);

    expect(commentSpy).toHaveBeenCalledWith(
      'doc-shared-guest',
      'blk-guest-link',
      expect.objectContaining({
        content: '僅查看權限留言測試',
        guestName: undefined,
      })
    );
    expect(linkPopover.textContent).toContain('僅查看權限留言測試');
    expect(onSaveSpy).not.toHaveBeenCalled();

    // 4. API 回傳 403 失敗時，表情立即回滾並顯示錯誤 toast（絕不假成功）
    reactSpy.mockRejectedValueOnce(Object.assign(new Error('Forbidden: 無權限'), { status: 403 }));
    const failHoverBtn = viewerMount.container.querySelector('[data-testid="block-hover-add-reaction-blk-guest-p1"]') as HTMLButtonElement;
    failHoverBtn.click();
    await waitNextTick();
    const failPicker = viewerMount.container.querySelector('[data-testid="block-hover-reaction-picker-blk-guest-p1"]')!;
    (Array.from(failPicker.querySelectorAll('button')).find((b) => b.textContent === '🚀') as HTMLButtonElement).click();
    await waitNextTick(30);
    expect(viewerMount.container.querySelector('[data-testid="block-reaction-pill-blk-guest-p1-🚀"]')).toBeNull();
    expect(toastMessage.value?.text).toContain('Forbidden');
  });

  it('TC-COMMENTS-SIDEBAR-01: 右上角 ◫ ⌄ 選單切換「樣式與檢閱器 / 評論」側邊欄，支援「文件 / 此頁面」雙分頁、已解決主題與未登入訪客右側回覆', async () => {
    activeView.value = 'editor';
    isSharedDocView.value = false;
    currentDocRole.value = 'owner';
    showFormatPanel.value = true;
    editorRightSidebarMode.value = 'inspector';
    sharedDocsCache.value = {};

    const subDoc: Document = createMockDocument({
      id: 'doc-sub-tree',
      workspaceId: 'ws-notif-ui',
      title: '子頁面規格',
      parentDocId: 'doc-root-tree',
      isSubDoc: true,
      blocks: [
        {
          id: 'blk-sub-1',
          type: 'paragraph',
          content: '子頁面的說明段落',
          meta: {
            comments: [
              {
                id: 'cmt-sub-1',
                quote: '子頁面的說明段落',
                content: '子頁面也有評論',
                author: '耘子',
                createdAt: Date.now() - 120000,
              },
            ],
          },
        },
      ],
    });
    upsertSharedDoc(subDoc);

    const rootDoc: Document = createMockDocument({
      id: 'doc-root-tree',
      workspaceId: 'ws-notif-ui',
      title: '無標題頁面',
      blocks: [
        {
          id: 'blk-root-todo',
          type: 'todo',
          content: '我痕好\n補充說明文字',
          meta: {
            checked: false,
            reactions: ['😄'],
            comments: [
              {
                id: 'cmt-root-1',
                quote: '我痕好',
                content: '你好',
                author: 'Olive Hippo',
                createdAt: Date.now() - 180000,
              },
            ],
          },
        },
        {
          id: 'blk-root-sublink',
          type: 'page',
          content: '子頁面規格',
          meta: { subDocId: 'doc-sub-tree' },
        },
      ],
    });
    currentDoc.value = rootDoc;

    function FullHarness() {
      const [doc, setDoc] = useState<Document>(rootDoc);
      return h('div', null, [
        h(TabBar, {
          onSelectTab: vi.fn(),
          onCloseTab: vi.fn(),
          onNewTab: vi.fn(),
          onSelectDoc: vi.fn(),
        }),
        h(BlockEditor, {
          document: doc,
          allDocs: [
            { id: 'doc-root-tree', title: '無標題頁面', updatedAt: Date.now() },
            { id: 'doc-sub-tree', title: '子頁面規格', parentDocId: 'doc-root-tree', isSubDoc: true, updatedAt: Date.now() },
          ],
          backlinks: [],
          onSave: (next) => {
            setDoc(next);
            currentDoc.value = next;
          },
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn(async () => rootDoc),
        }),
      ]);
    }

    const { container, unmount } = mountComponent(h(FullHarness, null));
    unmountFn = unmount;
    await waitNextTick(25);

    // 1. 圖片 1：預設顯示樣式與檢閱器；點右上 ⌄ 展開「顯示：樣式與檢閱器 / 評論」並切換到「評論」
    expect(container.querySelector('[data-inspector-panel="true"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="comments-sidebar"]')).toBeNull();

    (container.querySelector('[data-testid="right-sidebar-mode-menu-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    const modeMenu = container.querySelector('[data-testid="right-sidebar-mode-menu"]')!;
    expect(modeMenu).not.toBeNull();
    expect(modeMenu.textContent).toContain('顯示');
    expect(modeMenu.textContent).toContain('樣式與檢閱器');
    expect(modeMenu.textContent).toContain('評論');

    (modeMenu.querySelector('[data-testid="right-sidebar-option-comments"]') as HTMLButtonElement).click();
    await waitNextTick(25);

    // 2. 圖片 2：右側切換為「評論」側邊欄，「文件」分頁同時顯示本頁與子頁評論卡片
    const sidebar = container.querySelector('[data-testid="comments-sidebar"]')!;
    expect(sidebar).not.toBeNull();
    expect(container.querySelector('[data-inspector-panel="true"]')).toBeNull();
    expect(sidebar.textContent).toContain('我痕好');
    expect(sidebar.textContent).toContain('Olive Hippo');
    expect(sidebar.textContent).toContain('你好');
    expect(sidebar.textContent).toContain('子頁面也有評論');

    // 3. 圖片 3：切換到「此頁面」分頁 -> 僅顯示當前頁評論（隱藏子頁評論）
    (sidebar.querySelector('[data-testid="comments-sidebar-tab-page"]') as HTMLButtonElement).click();
    await waitNextTick();
    expect(sidebar.textContent).toContain('我痕好');
    expect(sidebar.textContent).not.toContain('子頁面也有評論');

    // 4. 點擊卡片右上 ⋯ -> 解決此討論串 -> 切入右上圓框 ✓ 驗證已解決主題並重新開啟
    (sidebar.querySelector('[data-testid="comments-sidebar-card-more-blk-root-todo"]') as HTMLButtonElement).click();
    await waitNextTick();
    (sidebar.querySelector('[data-testid="comments-sidebar-resolve-thread"]') as HTMLButtonElement).click();
    await waitNextTick(25);
    expect(sidebar.querySelector('[data-testid="comments-sidebar-empty"]')).not.toBeNull();

    (sidebar.querySelector('[data-testid="comments-sidebar-toggle-resolved"]') as HTMLButtonElement).click();
    await waitNextTick();
    expect(sidebar.querySelector('[data-testid="comments-sidebar-resolved-banner"]')).not.toBeNull();
    expect(sidebar.textContent).toContain('我痕好');

    (sidebar.querySelector('[data-testid="comments-sidebar-card-more-blk-root-todo"]') as HTMLButtonElement).click();
    await waitNextTick();
    (sidebar.querySelector('[data-testid="comments-sidebar-reopen-thread"]') as HTMLButtonElement).click();
    await waitNextTick(25);

    (sidebar.querySelector('[data-testid="comments-sidebar-toggle-resolved"]') as HTMLButtonElement).click();
    await waitNextTick();
    expect(sidebar.textContent).toContain('我痕好');

    unmount();
    unmountFn = null;

    // 5. 未登入訪客檢視分享頁：點頂部右側評論側邊欄按鈕展開「評論」側邊欄並直接回覆評論
    token.value = null;
    currentUser.value = null;
    isSharedDocView.value = true;
    currentDocRole.value = 'viewer';
    showFormatPanel.value = false;
    editorRightSidebarMode.value = 'inspector';

    const guestReplySpy = vi.spyOn(ApiService, 'addPublicBlockComment').mockResolvedValueOnce({
      comment: {
        id: 'cmt-sidebar-guest',
        quote: '我痕好',
        content: '側欄直接回覆成功',
        author: 'Olive Hippo',
        createdAt: Date.now(),
      },
      comments: [
        ...(rootDoc.blocks[0].meta?.comments || []),
        {
          id: 'cmt-sidebar-guest',
          quote: '我痕好',
          content: '側欄直接回覆成功',
          author: 'Olive Hippo',
          createdAt: Date.now(),
        },
      ],
    });

    const guestMount = mountComponent(
      h(BlockEditor, {
        document: rootDoc,
        allDocs: [],
        backlinks: [],
        readOnly: true,
        canEdit: false,
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(async () => rootDoc),
      })
    );
    unmountFn = guestMount.unmount;
    await waitNextTick(25);

    (guestMount.container.querySelector('[data-testid="shared-header-comments-btn"]') as HTMLButtonElement).click();
    await waitNextTick(25);
    const guestSidebar = guestMount.container.querySelector('[data-testid="comments-sidebar"]')!;
    expect(guestSidebar).not.toBeNull();
    expect(guestSidebar.textContent).toContain('Olive Hippo');

    (guestSidebar.querySelector('[data-testid="comments-sidebar-reply-btn-blk-root-todo"]') as HTMLButtonElement).click();
    await waitNextTick();
    const replyInput = guestSidebar.querySelector('[data-testid="comments-sidebar-reply-input-blk-root-todo"]') as HTMLInputElement;
    replyInput.value = '側欄直接回覆成功';
    replyInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    (guestSidebar.querySelector('form') as HTMLFormElement).dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true })
    );
    await waitNextTick(30);

    expect(guestReplySpy).toHaveBeenCalledWith(
      'doc-root-tree',
      'blk-root-todo',
      expect.objectContaining({ content: '側欄直接回覆成功' })
    );
    expect(guestSidebar.textContent).toContain('側欄直接回覆成功');
  });

  it('TC-BLOCK-CONTEXT-MENU-SOCIAL: 右鍵段落選單點「表情回應」立即顯示表情膠囊、點「新增評論」直接展開浮動評論輸入框並落盤', async () => {
    activeView.value = 'editor';
    isSharedDocView.value = false;
    currentDocRole.value = 'owner';
    showFormatPanel.value = true;
    editorRightSidebarMode.value = 'inspector';

    const docWithPlainPara: Document = createMockDocument({
      id: 'doc-ctx-social',
      workspaceId: 'ws-notif-ui',
      title: '自然語言查詢',
      blocks: [
        {
          id: 'blk-scope-1',
          type: 'paragraph',
          content: '第一期支援範圍：',
          meta: {},
        },
      ],
    });
    currentDoc.value = docWithPlainPara;

    function CtxHarness() {
      const [doc, setDoc] = useState<Document>(docWithPlainPara);
      return h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        onSave: (next) => {
          setDoc(next);
          currentDoc.value = next;
        },
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(async () => docWithPlainPara),
      });
    }

    const { container, unmount } = mountComponent(h(CtxHarness, null));
    unmountFn = unmount;
    await waitNextTick(25);

    const blockItemEl = container.querySelector('#block-blk-scope-1 .nraft-block-item') as HTMLElement;
    expect(blockItemEl).not.toBeNull();

    // 1. 對段落按右鍵開啟 BlockContextMenu -> 點擊「表情回應」展開子選單 -> 點擊 😄 -> 立即顯示 😄 1 膠囊
    blockItemEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
    await waitNextTick();
    const reactMenuRow = container.querySelector('[data-testid="block-context-add-reaction"]') as HTMLElement;
    expect(reactMenuRow).not.toBeNull();
    reactMenuRow.click();
    await waitNextTick();
    const reactSub = container.querySelector('[data-testid="block-context-reaction-sub"]')!;
    expect(reactSub).not.toBeNull();
    (Array.from(reactSub.querySelectorAll('button')).find((b) => b.textContent === '😄') as HTMLButtonElement).click();
    await waitNextTick(25);

    const smilePill = container.querySelector('[data-testid="block-reaction-pill-blk-scope-1-😄"]')!;
    expect(smilePill).not.toBeNull();
    expect(smilePill.textContent).toContain('1');

    // 2. 再次按右鍵 -> 點擊「新增評論」-> 直接淡紫高亮段落並開啟浮動「評論」討論串 Popover，輸入送出立即顯示 1 則評論
    blockItemEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
    await waitNextTick();
    (container.querySelector('[data-testid="block-context-add-comment"]') as HTMLElement).click();
    await waitNextTick(25);

    const popover = container.querySelector('[data-testid="block-comment-popover-blk-scope-1"]')!;
    expect(popover).not.toBeNull();
    const input = popover.querySelector('[data-testid="block-comment-input"]') as HTMLInputElement;
    input.value = '確認第一期指標範圍';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    (popover.querySelector('form') as HTMLFormElement).dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true })
    );
    await waitNextTick(25);

    expect(container.querySelector('[data-testid="block-comment-summary-btn-blk-scope-1"]')?.textContent).toContain('1 則評論');
    expect(popover.textContent).toContain('確認第一期指標範圍');
  });
});
