import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { h } from 'preact';
import {
  mountComponent,
  waitNextTick,
  createMockDocument,
  createMockBlock,
} from '../test_helpers';
import {
  isEditableKeyboardTarget,
  isHierarchyBackShortcut,
  resolveParentHierarchyTarget,
} from '../../src/utils/breadcrumbNav';
import { App } from '../../src/app';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import {
  currentDoc,
  currentDocRole,
  docBreadcrumbs,
  workspaceMeta,
  clearBreadcrumbNavTarget,
} from '../../src/state/docs';
import {
  activeFolderId,
  activeView,
  isSharedDocView,
  showShareModal,
  toastMessage,
} from '../../src/state/ui';
import { currentUser, currentWorkspaceId, token } from '../../src/state/auth';
import { Document, Folder } from '../../src/types';

describe('全域資訊階層返回快捷鍵 (Cmd+ArrowLeft) 與瀏覽器歷史堆疊回歸測試', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    window.history.replaceState(null, '', '/');
    toastMessage.value = null;
    showShareModal.value = false;
    isSharedDocView.value = false;
    activeView.value = 'explorer';
    activeFolderId.value = 'all';
    currentDoc.value = null;
    currentDocRole.value = 'owner';
    docBreadcrumbs.value = [];
    workspaceMeta.value = null;
    clearBreadcrumbNavTarget();
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    window.history.replaceState(null, '', '/');
    vi.restoreAllMocks();
  });

  it('TC-NAV-01: resolveParentHierarchyTarget 精準對應所有麵包屑階層（子頁 -> 父頁 -> 子資料夾 -> 父資料夾 -> 所有文件）', () => {
    const folders: Folder[] = [
      { id: 'fld-work', name: '工作', parentId: '' },
      { id: 'fld-prod', name: '產品開發', parentId: 'fld-work' },
    ];
    const now = Date.now();
    const docMeta = {
      'doc-parent': {
        id: 'doc-parent',
        folderId: 'fld-prod',
        title: '產品開發項目',
        createdAt: now,
        updatedAt: now,
      },
      'doc-child': {
        id: 'doc-child',
        folderId: 'fld-prod',
        title: '細部規格子頁',
        isSubDoc: true,
        parentDocId: 'doc-parent',
        createdAt: now,
        updatedAt: now,
      },
      'doc-root': {
        id: 'doc-root',
        folderId: '',
        title: '未命名頁面',
        createdAt: now,
        updatedAt: now,
      },
    };

    // 1. 子頁 -> 父頁
    expect(
      resolveParentHierarchyTarget({
        activeView: 'editor',
        activeFolderId: 'all',
        currentDoc: { id: 'doc-child', folderId: 'fld-prod', parentDocId: 'doc-parent' },
        docBreadcrumbs: [{ id: 'doc-parent', title: '產品開發項目' }],
        folders,
        docMeta,
        isSharedDocView: false,
        isAuthenticated: true,
      })
    ).toEqual({ type: 'doc', docId: 'doc-parent', nextBreadcrumbs: [] });

    // 2. 資料夾內頂層文件 -> 所屬資料夾「產品開發」（對應截圖 1）
    expect(
      resolveParentHierarchyTarget({
        activeView: 'editor',
        activeFolderId: 'all',
        currentDoc: { id: 'doc-parent', folderId: 'fld-prod' },
        docBreadcrumbs: [],
        folders,
        docMeta,
        isSharedDocView: false,
        isAuthenticated: true,
      })
    ).toEqual({ type: 'folder', folderId: 'fld-prod' });

    // 3. 子資料夾「產品開發」-> 父資料夾「工作」
    expect(
      resolveParentHierarchyTarget({
        activeView: 'explorer',
        activeFolderId: 'fld-prod',
        currentDoc: null,
        docBreadcrumbs: [],
        folders,
        docMeta,
        isSharedDocView: false,
        isAuthenticated: true,
      })
    ).toEqual({ type: 'folder', folderId: 'fld-work' });

    // 4. 根資料夾「工作」-> 所有文件
    expect(
      resolveParentHierarchyTarget({
        activeView: 'explorer',
        activeFolderId: 'fld-work',
        currentDoc: null,
        docBreadcrumbs: [],
        folders,
        docMeta,
        isSharedDocView: false,
        isAuthenticated: true,
      })
    ).toEqual({ type: 'all' });

    // 5. 未分類頂層文件 -> 所有文件
    expect(
      resolveParentHierarchyTarget({
        activeView: 'editor',
        activeFolderId: 'all',
        currentDoc: { id: 'doc-root', folderId: '' },
        docBreadcrumbs: [],
        folders,
        docMeta,
        isSharedDocView: false,
        isAuthenticated: true,
      })
    ).toEqual({ type: 'all' });

    // 6. 未登入訪客公開分享頂層文件 -> null（不誤跳工作區）
    expect(
      resolveParentHierarchyTarget({
        activeView: 'editor',
        activeFolderId: 'all',
        currentDoc: { id: 'doc-parent', folderId: 'fld-prod' },
        docBreadcrumbs: [],
        folders: [],
        docMeta: {},
        isSharedDocView: true,
        isAuthenticated: false,
      })
    ).toBeNull();
  });

  it('TC-NAV-02: 文字輸入框／contentEditable 保留原生 Cmd+ArrowLeft，checkbox 與唯讀元素放行階層返回', () => {
    const inputText = document.createElement('input');
    inputText.type = 'text';
    expect(isEditableKeyboardTarget(inputText)).toBe(true);

    const inputReadOnly = document.createElement('input');
    inputReadOnly.type = 'text';
    inputReadOnly.readOnly = true;
    expect(isEditableKeyboardTarget(inputReadOnly)).toBe(false);

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    expect(isEditableKeyboardTarget(checkbox)).toBe(false);

    const editableDiv = document.createElement('div');
    editableDiv.setAttribute('contenteditable', 'true');
    const nestedSpan = document.createElement('span');
    editableDiv.appendChild(nestedSpan);
    expect(isEditableKeyboardTarget(nestedSpan)).toBe(true);

    const readonlyDiv = document.createElement('div');
    readonlyDiv.setAttribute('contenteditable', 'false');
    expect(isEditableKeyboardTarget(readonlyDiv)).toBe(false);

    // 平台快捷鍵判斷
    expect(
      isHierarchyBackShortcut(
        { key: 'ArrowLeft', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false },
        'MacIntel'
      )
    ).toBe(true);
    expect(
      isHierarchyBackShortcut(
        { key: 'ArrowLeft', metaKey: false, ctrlKey: false, altKey: true, shiftKey: false, isComposing: false },
        'MacIntel'
      )
    ).toBe(false);
    expect(
      isHierarchyBackShortcut(
        { key: 'ArrowLeft', metaKey: false, ctrlKey: false, altKey: true, shiftKey: false, isComposing: false },
        'Win32'
      )
    ).toBe(true);
    expect(
      isHierarchyBackShortcut(
        { key: 'ArrowLeft', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, isComposing: true },
        'MacIntel'
      )
    ).toBe(false);
  });

  it('TC-NAV-03: App 整合 — 即使先前開過別的資料夾文件 doc-0dbdfcaa，在「產品開發 > 產品開發項目」按 Cmd+← 必須跳回「產品開發」資料夾', async () => {
    const now = Date.now();
    const docOther: Document = createMockDocument({
      id: 'doc-0dbdfcaa',
      workspaceId: 'ws-nav',
      folderId: '',
      title: '未命名頁面',
      blocks: [createMockBlock({ id: 'b-other', content: '其他資料夾筆記' })],
    });
    const docProd: Document = createMockDocument({
      id: 'doc-2091b319',
      workspaceId: 'ws-nav',
      folderId: 'fld-prod-dev',
      title: '產品開發項目',
      blocks: [createMockBlock({ id: 'b-prod', content: '高海拔的竹筍是好吃的' })],
    });

    currentUser.value = {
      id: 'usr-nav',
      email: 'rebecca@example.com',
      workspaces: ['ws-nav'],
      createdAt: now,
    };
    currentWorkspaceId.value = 'ws-nav';
    token.value = 'mock-jwt-nav';
    localStorage.setItem('nraft_token', 'mock-jwt-nav');
    localStorage.setItem('nraft_ws', 'ws-nav');

    // 模擬瀏覽器歷史堆疊中先前曾造訪無關文件 doc-0dbdfcaa，再跳到 doc-2091b319
    window.history.pushState(null, '', '/#doc=doc-0dbdfcaa');
    window.history.pushState(null, '', '/#doc=doc-2091b319');

    vi.spyOn(LocalDocStore, 'pruneExpiredDocs').mockResolvedValue(0);
    vi.spyOn(LocalDocStore, 'pruneRemovedWorkspaceDocs').mockResolvedValue(0 as any);
    vi.spyOn(LocalDocStore, 'putBatch').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'getAllDocs').mockResolvedValue([docOther, docProd]);
    vi.spyOn(LocalDocStore, 'getDoc').mockImplementation(async (id) =>
      id === docProd.id ? docProd : docOther
    );
    vi.spyOn(ApiService, 'getMeta').mockResolvedValue({
      workspaceId: 'ws-nav',
      name: '個人空間',
      ownerEmail: 'rebecca@example.com',
      folders: [{ id: 'fld-prod-dev', name: '產品開發', parentId: '' }],
      docMeta: {
        [docOther.id]: {
          id: docOther.id,
          folderId: '',
          title: docOther.title,
          createdAt: now,
          updatedAt: now,
        },
        [docProd.id]: {
          id: docProd.id,
          folderId: 'fld-prod-dev',
          title: docProd.title,
          createdAt: now,
          updatedAt: now,
        },
      },
    });
    vi.spyOn(ApiService, 'getDoc').mockImplementation(async (_ws, id) => ({
      document: id === docProd.id ? docProd : docOther,
      backlinks: [],
      role: 'owner',
    }));
    vi.spyOn(ApiService, 'getRecentDocs').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getNotifications').mockResolvedValue({ notifications: [], unreadCount: 0 } as any);
    vi.spyOn(ApiService, 'getReminders').mockResolvedValue([] as any);
    vi.spyOn(ApiService, 'getWorkspacePlugins').mockResolvedValue({ installedPlugins: {}, customPlugins: [] } as any);
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getWorkspaceMembers').mockResolvedValue([]);

    const { unmount } = mountComponent(h(App, null));
    unmountFn = unmount;
    await waitNextTick();
    await new Promise((r) => setTimeout(r, 30));
    await waitNextTick();

    expect(activeView.value).toBe('editor');
    expect(currentDoc.value?.id).toBe('doc-2091b319');

    // 1. 焦點在文字輸入框內按 Cmd+←：不得攔截、不得跳離文件
    const tempInput = document.createElement('input');
    tempInput.type = 'text';
    document.body.appendChild(tempInput);
    tempInput.focus();
    const editingEv = new KeyboardEvent('keydown', {
      key: 'ArrowLeft',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    tempInput.dispatchEvent(editingEv);
    await waitNextTick();
    expect(editingEv.defaultPrevented).toBe(false);
    expect(activeView.value).toBe('editor');
    tempInput.remove();

    // 2. 分享彈窗開啟時按 Cmd+←：不得誤觸背景跳轉
    showShareModal.value = true;
    await waitNextTick();
    const modalEv = new KeyboardEvent('keydown', {
      key: 'ArrowLeft',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(modalEv);
    await waitNextTick();
    expect(modalEv.defaultPrevented).toBe(false);
    expect(activeView.value).toBe('editor');
    showShareModal.value = false;
    await waitNextTick();

    // 3. 一般非編輯態按 Cmd+←：必須攔截並跳往「產品開發」資料夾，絕不跳回 doc-0dbdfcaa
    const backToFolderEv = new KeyboardEvent('keydown', {
      key: 'ArrowLeft',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(backToFolderEv);
    await waitNextTick();

    expect(backToFolderEv.defaultPrevented).toBe(true);
    expect(activeView.value).toBe('explorer');
    expect(activeFolderId.value).toBe('fld-prod-dev');
    expect(window.location.hash).toBe('#folder=fld-prod-dev');

    // 4. 在「產品開發」資料夾畫面再按一次 Cmd+←：跳往「所有文件」
    const backToAllEv = new KeyboardEvent('keydown', {
      key: 'ArrowLeft',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(backToAllEv);
    await waitNextTick();

    expect(backToAllEv.defaultPrevented).toBe(true);
    expect(activeView.value).toBe('explorer');
    expect(activeFolderId.value).toBe('all');
    expect(window.location.hash).toBe('');
  });

  it('TC-NAV-04: App 整合 — 從資料夾點進文件應以 pushState 保留 #folder=，子頁按 Cmd+← 回父頁，popstate 退回空 Hash 回「所有文件」', async () => {
    const now = Date.now();
    const docParent: Document = createMockDocument({
      id: 'doc-p1',
      workspaceId: 'ws-nav2',
      folderId: 'fld-prod',
      title: '產品開發項目',
      blocks: [createMockBlock({ id: 'bp1', content: '母頁內容' })],
    });
    const docChild: Document = createMockDocument({
      id: 'doc-c1',
      workspaceId: 'ws-nav2',
      folderId: 'fld-prod',
      isSubDoc: true,
      parentDocId: 'doc-p1',
      title: '規格子頁',
      blocks: [createMockBlock({ id: 'bc1', content: '子頁內容' })],
    });

    currentUser.value = {
      id: 'usr-nav2',
      email: 'rebecca@example.com',
      workspaces: ['ws-nav2'],
      createdAt: now,
    };
    currentWorkspaceId.value = 'ws-nav2';
    token.value = 'mock-jwt-nav2';
    localStorage.setItem('nraft_token', 'mock-jwt-nav2');
    localStorage.setItem('nraft_ws', 'ws-nav2');
    window.history.replaceState(null, '', '/#doc=doc-c1');

    vi.spyOn(LocalDocStore, 'pruneExpiredDocs').mockResolvedValue(0);
    vi.spyOn(LocalDocStore, 'pruneRemovedWorkspaceDocs').mockResolvedValue(0 as any);
    vi.spyOn(LocalDocStore, 'putBatch').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'getAllDocs').mockResolvedValue([docParent, docChild]);
    vi.spyOn(LocalDocStore, 'getDoc').mockImplementation(async (id) =>
      id === docChild.id ? docChild : docParent
    );
    vi.spyOn(ApiService, 'getMeta').mockResolvedValue({
      workspaceId: 'ws-nav2',
      name: '個人空間',
      ownerEmail: 'rebecca@example.com',
      folders: [{ id: 'fld-prod', name: '產品開發', parentId: '' }],
      docMeta: {
        [docParent.id]: {
          id: docParent.id,
          folderId: 'fld-prod',
          title: docParent.title,
          createdAt: now,
          updatedAt: now,
        },
        [docChild.id]: {
          id: docChild.id,
          folderId: 'fld-prod',
          title: docChild.title,
          isSubDoc: true,
          parentDocId: docParent.id,
          createdAt: now,
          updatedAt: now,
        },
      },
    });
    vi.spyOn(ApiService, 'getDoc').mockImplementation(async (_ws, id) => ({
      document: id === docChild.id ? docChild : docParent,
      backlinks: [],
      role: 'owner',
    }));
    vi.spyOn(ApiService, 'getRecentDocs').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getNotifications').mockResolvedValue({ notifications: [], unreadCount: 0 } as any);
    vi.spyOn(ApiService, 'getReminders').mockResolvedValue([] as any);
    vi.spyOn(ApiService, 'getWorkspacePlugins').mockResolvedValue({ installedPlugins: {}, customPlugins: [] } as any);
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getWorkspaceMembers').mockResolvedValue([]);

    const pushStateSpy = vi.spyOn(window.history, 'pushState');

    const { unmount } = mountComponent(h(App, null));
    unmountFn = unmount;
    await waitNextTick();
    await new Promise((r) => setTimeout(r, 30));
    await waitNextTick();

    expect(currentDoc.value?.id).toBe('doc-c1');

    // 1. 子頁按 Cmd+← -> 返回父頁 doc-p1，且使用 pushState 寫入歷史
    const ev1 = new KeyboardEvent('keydown', { key: 'ArrowLeft', metaKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(ev1);
    await waitNextTick();
    await new Promise((r) => setTimeout(r, 30));
    await waitNextTick();

    expect(ev1.defaultPrevented).toBe(true);
    expect(activeView.value).toBe('editor');
    expect(currentDoc.value?.id).toBe('doc-p1');
    expect(pushStateSpy).toHaveBeenCalledWith(null, '', '/#doc=doc-p1');

    // 2. 模擬瀏覽器上一頁觸發 popstate 回到空 Hash '' -> 應切回「所有文件」總管視圖
    window.history.replaceState(null, '', '/');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await waitNextTick();
    expect(activeView.value).toBe('explorer');
    expect(activeFolderId.value).toBe('all');
  });
});
