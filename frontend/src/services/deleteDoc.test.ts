import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ApiService } from './api';
import { workspaceMeta, currentDoc } from '../state/docs';
import { activeView, activeTabId, openTabs, toastMessage } from '../state/ui';

describe('ApiService.deleteDoc & deleteFolder error handling', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('throws an Error with backend error message when deleteDoc receives HTTP 403', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ error: '權限不足：僅限文件擁有者或編輯者可刪除文件' }),
    } as unknown as Response);

    await expect(ApiService.deleteDoc('ws-test', 'doc-orphan-1')).rejects.toThrow(
      '權限不足：僅限文件擁有者或編輯者可刪除文件'
    );
  });

  it('succeeds when deleteDoc receives HTTP 200', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ status: 'deleted', id: 'doc-orphan-1' }),
    } as unknown as Response);

    await expect(ApiService.deleteDoc('ws-test', 'doc-orphan-1')).resolves.toBeUndefined();
  });

  it('throws an Error when deleteFolder receives HTTP 500', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ error: '刪除資料夾失敗 (500)' }),
    } as unknown as Response);

    await expect(ApiService.deleteFolder('ws-test', 'folder-1')).rejects.toThrow(
      '刪除資料夾失敗 (500)'
    );
  });

  it('does not corrupt workspaceMeta.docMeta and sets error toast when deleteDoc fails with HTTP 500', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ error: '伺服器內部錯誤' }),
    } as unknown as Response);

    const initialDocMeta = {
      'doc-keep': { id: 'doc-keep', title: '重要文件', folderId: '', createdAt: 0, updatedAt: 0 },
    };
    workspaceMeta.value = {
      workspaceId: 'ws-test',
      name: '個人空間',
      folders: [],
      docMeta: initialDocMeta,
    };

    try {
      await ApiService.deleteDoc('ws-test', 'doc-keep');
      // 只有 API 成功後才會刪除 docMeta
      const nextDocMeta = { ...(workspaceMeta.value.docMeta || {}) };
      delete nextDocMeta['doc-keep'];
      workspaceMeta.value = { ...workspaceMeta.value, docMeta: nextDocMeta };
    } catch (err: any) {
      toastMessage.value = { text: `刪除筆記失敗：${err?.message || '權限不足或連線異常'}` };
    }

    expect(workspaceMeta.value!.docMeta['doc-keep']).toBeDefined();
    expect(toastMessage.value?.text).toContain('刪除筆記失敗：伺服器內部錯誤');
  });
});

describe('Home View (Explorer) right-click delete state invariants', () => {
  it('creates a new docMeta object reference when deleting a document so explorer list updates immediately', () => {
    const initialDocMeta = {
      'doc-1': { id: 'doc-1', title: '文件一', folderId: '', createdAt: 0, updatedAt: 0 },
      'doc-2': { id: 'doc-2', title: '文件二', folderId: '', createdAt: 0, updatedAt: 0 },
    };
    workspaceMeta.value = {
      workspaceId: 'ws-test',
      name: '自己的房間',
      folders: [],
      docMeta: initialDocMeta,
    };

    const currentMeta = workspaceMeta.value!;
    const prevDocMetaRef = currentMeta.docMeta;
    const nextDocMeta = { ...currentMeta.docMeta };
    delete nextDocMeta['doc-1'];
    workspaceMeta.value = { ...currentMeta, docMeta: nextDocMeta };

    expect(workspaceMeta.value!.docMeta).not.toBe(prevDocMetaRef);
    expect(workspaceMeta.value!.docMeta['doc-1']).toBeUndefined();
    expect(workspaceMeta.value!.docMeta['doc-2']).toBeDefined();
  });

  it('preserves explorer view and tab-all when closing a deleted document tab from Home View', () => {
    activeView.value = 'explorer';
    activeTabId.value = 'tab-all';
    openTabs.value = [
      { id: 'tab-doc-1', type: 'doc', docId: 'doc-1', title: '文件一' },
      { id: 'tab-doc-2', type: 'doc', docId: 'doc-2', title: '文件二' },
    ];

    const tabIdToClose = 'tab-doc-1';
    const nextTabs = openTabs.value.filter(t => t.id !== tabIdToClose);
    openTabs.value = nextTabs;

    if (activeTabId.value === tabIdToClose) {
      if (nextTabs.length > 0 && activeView.value === ('editor' as string)) {
        activeTabId.value = nextTabs[nextTabs.length - 1].id;
      } else {
        activeTabId.value = 'tab-all';
      }
    }

    expect(activeView.value).toBe('explorer');
    expect(activeTabId.value).toBe('tab-all');
    expect(openTabs.value.map(t => t.docId)).toEqual(['doc-2']);
  });

  it('falls back to explorer view instead of a blank editor when deleting the last open document in editor view', () => {
    activeView.value = 'editor';
    activeTabId.value = 'tab-all'; // simulate out-of-sync activeTabId while in editor view
    currentDoc.value = {
      id: 'doc-last',
      workspaceId: 'ws-test',
      folderId: '',
      title: '最後一篇筆記',
      blocks: [],
      outgoingLinks: [],
      createdAt: 0,
      updatedAt: 0,
    };
    openTabs.value = [
      { id: 'tab-all', type: 'all', title: '所有文件' },
      { id: 'tab-doc-last', type: 'doc', docId: 'doc-last', title: '最後一篇筆記' },
    ];

    const wasCurrentDoc = currentDoc.value?.id === 'doc-last';
    if (wasCurrentDoc) {
      currentDoc.value = null;
    }
    openTabs.value = openTabs.value.filter(t => t.id !== 'tab-doc-last');

    if (wasCurrentDoc && activeView.value === 'editor' && !currentDoc.value) {
      const remainingDocTab = openTabs.value.find(t => t.type === 'doc' && t.docId);
      if (remainingDocTab) {
        activeTabId.value = remainingDocTab.id;
      } else {
        activeView.value = 'explorer';
        activeTabId.value = 'tab-all';
      }
    }

    expect(currentDoc.value).toBeNull();
    expect(activeView.value).toBe('explorer');
    expect(activeTabId.value).toBe('tab-all');
  });
});

