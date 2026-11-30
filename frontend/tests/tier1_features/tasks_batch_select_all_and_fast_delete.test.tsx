import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { TasksHub } from '../../src/components/Tasks/TasksHub';
import { LocalDocStore } from '../../src/services/idb';
import { ApiService } from '../../src/services/api';
import { activeTaskInboxDocId, openTabs, toastMessage } from '../../src/state/ui';
import { currentDoc, currentDocRole, sharedDocsCache, workspaceMeta } from '../../src/state/docs';
import { currentWorkspaceId, token } from '../../src/state/auth';
import { mountComponent, waitNextTick } from '../test_helpers';
import type { DocSummary } from '../../src/types';

function makeTaskMeta(id: string, title: string, schedule = '星期四', updatedAt = 1000): DocSummary {
  return {
    id,
    title,
    folderId: '',
    isTask: true,
    taskCategory: 'inbox',
    taskSchedule: schedule,
    taskChecked: false,
    updatedAt,
  };
}

describe('任務中心一鍵全選與極速批量刪除', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    token.value = 'test-token';
    currentWorkspaceId.value = 'default';
    currentDocRole.value = 'owner';
    activeTaskInboxDocId.value = null;
    toastMessage.value = null;
    workspaceMeta.value = null;
    currentDoc.value = null;
    sharedDocsCache.value = {};
    openTabs.value = [{ id: 'tab-all', title: '所有文件', type: 'all', closable: false }];
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    currentWorkspaceId.value = 'default';
    vi.restoreAllMocks();
  });

  it('支援非批量模式一鍵全選鈕、Master Checkbox 全選/半選/取消與反選操作', async () => {
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(undefined);

    const docMetaMap: Record<string, DocSummary> = {
      't-1': makeTaskMeta('t-1', '任務一', '星期四', 3000),
      't-2': makeTaskMeta('t-2', '任務二', '星期四', 2000),
      't-3': makeTaskMeta('t-3', '任務三', '星期四', 1000),
    };
    workspaceMeta.value = {
      workspaceId: 'ws-select-all',
      name: '全選測試空間',
      folders: [],
      docMeta: docMetaMap,
    };

    const { container, unmount } = mountComponent(
      h(TasksHub, {
        docMeta: docMetaMap,
        onSelectDoc: vi.fn(),
        onSaveDoc: vi.fn(),
        onNewDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();
    await waitNextTick();

    // 1. 非批量模式下直接顯示「一鍵全選 (3)」
    const quickAllBtn = container.querySelector('[data-testid="batch-quick-select-all-btn"]') as HTMLButtonElement;
    expect(quickAllBtn).not.toBeNull();
    expect(quickAllBtn.textContent).toContain('一鍵全選 (3)');

    quickAllBtn.click();
    await waitNextTick();

    // 應直接進入批量模式且全選 3 項
    let rowCheckboxes = Array.from(container.querySelectorAll('[data-testid="task-batch-checkbox"]')) as HTMLInputElement[];
    expect(rowCheckboxes.length).toBe(3);
    expect(rowCheckboxes.every((cb) => cb.checked)).toBe(true);

    const masterCheckbox = container.querySelector('[data-testid="task-select-all-checkbox"]') as HTMLInputElement;
    expect(masterCheckbox).not.toBeNull();
    expect(masterCheckbox.checked).toBe(true);
    expect(masterCheckbox.indeterminate).toBe(false);

    // 2. 取消第 1 項，Master Checkbox 應進入 indeterminate 半選態
    rowCheckboxes[0].click();
    await waitNextTick();
    expect(masterCheckbox.checked).toBe(false);
    expect(masterCheckbox.indeterminate).toBe(true);

    // 3. 點擊「反選」按鈕，選中狀態應對調（僅第 1 項被選中）
    const invertBtn = container.querySelector('[data-testid="batch-invert-select-btn"]') as HTMLButtonElement;
    expect(invertBtn).not.toBeNull();
    invertBtn.click();
    await waitNextTick();

    rowCheckboxes = Array.from(container.querySelectorAll('[data-testid="task-batch-checkbox"]')) as HTMLInputElement[];
    expect(rowCheckboxes.map((c) => c.checked)).toEqual([true, false, false]);

    // 4. 點擊 Master Checkbox 一鍵補滿全選，再點擊一次取消全選
    masterCheckbox.click();
    await waitNextTick();
    expect(rowCheckboxes.every((c) => c.checked)).toBe(true);
    expect(masterCheckbox.checked).toBe(true);

    masterCheckbox.click();
    await waitNextTick();
    const deleteBtn = container.querySelector('[data-testid="batch-delete-selected-tasks-btn"]') as HTMLButtonElement;
    expect(deleteBtn.textContent).toContain('批量刪除 (0)');
    expect(deleteBtn.disabled).toBe(true);
  });

  it('支援 Cmd/Ctrl+A 鍵盤一鍵全選（不搶佔文字輸入框）與頂部更多選單全選當前分頁任務', async () => {
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(undefined);

    const docMetaMap: Record<string, DocSummary> = {
      't-today': makeTaskMeta('t-today', '今日重點任務', '今天', 3000),
      't-inbox': makeTaskMeta('t-inbox', '收件匣任務', '星期四', 2000),
    };
    workspaceMeta.value = {
      workspaceId: 'ws-kbd-all',
      name: '快捷鍵測試空間',
      folders: [],
      docMeta: docMetaMap,
    };

    const { container, unmount } = mountComponent(
      h(TasksHub, {
        docMeta: docMetaMap,
        onSelectDoc: vi.fn(),
        onSaveDoc: vi.fn(),
        onNewDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();
    await waitNextTick();

    // 若焦點正在搜尋 input 中，Ctrl+A 不應攔截成任務全選
    const searchInput = container.querySelector('input[type="text"], input[placeholder*="搜尋"]') as HTMLInputElement | null;
    if (searchInput) {
      searchInput.focus();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }));
      await waitNextTick();
      expect(container.querySelectorAll('[data-testid="task-batch-checkbox"]').length).toBe(0);
      searchInput.blur();
    }

    // 無文字輸入焦點時，按 Ctrl+A / Cmd+A 立即一鍵全選當前列表
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true }));
    await waitNextTick();

    let rowCheckboxes = Array.from(container.querySelectorAll('[data-testid="task-batch-checkbox"]')) as HTMLInputElement[];
    expect(rowCheckboxes.length).toBe(2);
    expect(rowCheckboxes.every((cb) => cb.checked)).toBe(true);

    // 取消後切換至「今天」分頁，透過頂部更多選單 (···) 應僅全選今日 1 項任務
    const cancelBtn = container.querySelector('[data-testid="batch-cancel-select-btn"]') as HTMLButtonElement;
    cancelBtn.click();
    await waitNextTick();

    const todayTab = Array.from(container.querySelectorAll('.segmented-tab')).find((el) =>
      el.textContent?.includes('今天')
    ) as HTMLButtonElement;
    expect(todayTab).toBeTruthy();
    todayTab.click();
    await waitNextTick();

    const moreBtn = container.querySelector('.nraft-nui-tasks-header .nui-more-btn') as HTMLButtonElement;
    moreBtn.click();
    await waitNextTick();

    const moreSelectAllBtn = container.querySelector('[data-testid="more-menu-select-all-btn"]') as HTMLElement;
    expect(moreSelectAllBtn).not.toBeNull();
    expect(moreSelectAllBtn.textContent).toContain('一鍵全選任務 (1)');
    moreSelectAllBtn.click();
    await waitNextTick();

    rowCheckboxes = Array.from(container.querySelectorAll('[data-testid="task-batch-checkbox"]')) as HTMLInputElement[];
    expect(rowCheckboxes.length).toBe(1);
    expect(rowCheckboxes[0].checked).toBe(true);
  });

  it('批量刪除多筆獨立任務僅呼叫 1 次 batchDeleteDocs 且立即樂觀清空 UI，失敗時自動回滾', async () => {
    vi.spyOn(LocalDocStore, 'getDoc').mockImplementation(async (id: string) => ({
      id,
      workspaceId: 'ws-fast-del',
      folderId: '',
      title: `任務 ${id}`,
      isTask: true,
      createdAt: 1000,
      updatedAt: 2000,
      blocks: [],
    }));
    vi.spyOn(LocalDocStore, 'deleteDoc').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);

    const singleDeleteSpy = vi.spyOn(ApiService, 'deleteDoc').mockResolvedValue(undefined as any);
    let resolveBatch!: (val: { deletedDocIds: string[]; deletedSubDocIds: string[] }) => void;
    const batchDeleteSpy = vi.spyOn(ApiService, 'batchDeleteDocs').mockImplementation(
      () =>
        new Promise((res) => {
          resolveBatch = res;
        })
    );

    const docIds = ['t-fast-1', 't-fast-2', 't-fast-3', 't-fast-4', 't-fast-5'];
    const docMetaMap: Record<string, DocSummary> = {};
    docIds.forEach((id, idx) => {
      docMetaMap[id] = makeTaskMeta(id, `待辦項目 ${idx + 1}`, '星期四', 5000 - idx);
    });
    currentWorkspaceId.value = 'ws-fast-del';
    workspaceMeta.value = {
      workspaceId: 'ws-fast-del',
      name: '極速刪除測試',
      folders: [],
      docMeta: docMetaMap,
    };

    const { container, unmount } = mountComponent(
      h(TasksHub, {
        docMeta: docMetaMap,
        onSelectDoc: vi.fn(),
        onSaveDoc: vi.fn(),
        onNewDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();
    await waitNextTick();

    // 一鍵全選 5 筆後按批量刪除
    (container.querySelector('[data-testid="batch-quick-select-all-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    (container.querySelector('[data-testid="batch-delete-selected-tasks-btn"]') as HTMLButtonElement).click();
    await waitNextTick();

    // 1. Optimistic UI 應於伺服器尚未回應前已立即從畫面清空並標記 Meta deletedAt
    expect(container.querySelectorAll('.nui-inbox-task-row').length).toBe(0);
    expect(workspaceMeta.value?.docMeta['t-fast-1'].deletedAt).toBeGreaterThan(0);
    expect(singleDeleteSpy).not.toHaveBeenCalled();
    expect(batchDeleteSpy).toHaveBeenCalledTimes(1);
    expect(batchDeleteSpy).toHaveBeenCalledWith('ws-fast-del', expect.arrayContaining(docIds));

    // 完成後應維持已清空並顯示成功提示
    resolveBatch({ deletedDocIds: docIds, deletedSubDocIds: [] });
    await waitNextTick();
    await waitNextTick();
    expect(toastMessage.value?.text).toContain('已批量刪除 5 項任務');

    // 2. 驗證 API 失敗時完整回滾（重新掛載獨立失敗案例）
    unmount();
    unmountFn = null;
    workspaceMeta.value = {
      workspaceId: 'ws-fast-rollback',
      name: '失敗回滾測試',
      folders: [],
      docMeta: {
        't-rb-1': makeTaskMeta('t-rb-1', '回滾項目1', '星期四', 2000),
        't-rb-2': makeTaskMeta('t-rb-2', '回滾項目2', '星期四', 1000),
      },
    };
    batchDeleteSpy.mockRejectedValueOnce(new Error('503 Service Unavailable'));

    const res2 = mountComponent(
      h(TasksHub, {
        docMeta: workspaceMeta.value.docMeta,
        onSelectDoc: vi.fn(),
        onSaveDoc: vi.fn(),
        onNewDoc: vi.fn(),
      })
    );
    unmountFn = res2.unmount;
    await waitNextTick();
    await waitNextTick();

    (res2.container.querySelector('[data-testid="batch-quick-select-all-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    (res2.container.querySelector('[data-testid="batch-delete-selected-tasks-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    await waitNextTick();

    // 失敗後 UI 與 Meta 應恢復原樣
    expect(res2.container.querySelectorAll('.nui-inbox-task-row').length).toBe(2);
    expect(workspaceMeta.value?.docMeta['t-rb-1'].deletedAt).toBeUndefined();
    expect(toastMessage.value?.text).toContain('批量刪除失敗');
  });

  it('ApiService.batchDeleteDocs 正確呼叫 POST /docs/batch-delete 端點', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ code: 0, deletedDocIds: ['a', 'b'], deletedSubDocIds: ['sub-1'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const res = await ApiService.batchDeleteDocs('ws-api-test', ['a', 'b']);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toContain('/api/v1/workspaces/ws-api-test/docs/batch-delete');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ docIds: ['a', 'b'] });
    expect(res).toEqual({ deletedDocIds: ['a', 'b'], deletedSubDocIds: ['sub-1'] });
  });
});
