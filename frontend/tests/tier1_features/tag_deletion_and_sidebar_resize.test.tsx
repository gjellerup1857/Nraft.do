import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import '../test_helpers';
import { createMockBlock, createMockDocument } from '../test_helpers';
import {
  extractInlineTagsFromBlocks,
  reconcileDocTagsOnBlocksChange,
} from '../../src/utils/inlineTags';
import {
  SIDEBAR_SECTION_HEIGHTS_STORAGE_KEY,
  SIDEBAR_SECTION_MIN_HEIGHT,
  SIDEBAR_SECTION_MAX_HEIGHT,
  sidebarSectionHeights,
  activeResizingSidebarSection,
  syncSidebarSectionHeightsFromStorage,
} from '../../src/utils/sidebarSectionResize';
import { App } from '../../src/app';
import { Sidebar } from '../../src/components/Layout/Sidebar';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import { token, currentUser, currentWorkspaceId } from '../../src/state/auth';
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
  customWorkspaceTags,
  openTabs,
  activeTabId,
  sidebarCollapsed,
  editorLeftSidebarMode,
  isSharedDocView,
  breakpoint,
  viewportWidth,
  STARRED_STORAGE_KEY,
  syncStarredDocsFromStorage,
  toastMessage,
  showWorkspaceSettingsModal,
  settingsTargetMenu,
} from '../../src/state/ui';
import {
  installedPlugins,
  customPlugins,
  resetPluginsStateForTest,
} from '../../src/state/plugins';
import { resetNotificationsState } from '../../src/state/notifications';
import type { DocSummary, Document, Folder } from '../../src/types';

const WORKSPACE_ID = 'ws-tag-resize-test';

function setupWorkspaceMocks(initialDocs: Document[], folders: Folder[] = []) {
  const docsById = new Map<string, Document>();
  const docMetaMap: Record<string, DocSummary> = {};

  for (const doc of initialDocs) {
    const cloned: Document = JSON.parse(JSON.stringify(doc));
    docsById.set(cloned.id, cloned);
    docMetaMap[cloned.id] = {
      id: cloned.id,
      workspaceId: cloned.workspaceId || WORKSPACE_ID,
      folderId: cloned.folderId || '',
      title: cloned.title,
      tags: Array.isArray(cloned.tags) ? [...cloned.tags] : [],
      createdAt: cloned.createdAt,
      updatedAt: cloned.updatedAt,
      order: cloned.order,
    };
  }

  const savedPayloads: Document[] = [];

  vi.spyOn(LocalDocStore, 'pruneExpiredDocs').mockResolvedValue(0);
  vi.spyOn(LocalDocStore, 'pruneRemovedWorkspaceDocs').mockResolvedValue(0 as any);
  vi.spyOn(LocalDocStore, 'putBatch').mockImplementation(async (docs: Document[]) => {
    for (const d of docs) {
      docsById.set(d.id, JSON.parse(JSON.stringify(d)));
    }
  });
  vi.spyOn(LocalDocStore, 'putDoc').mockImplementation(async (doc: Document) => {
    docsById.set(doc.id, JSON.parse(JSON.stringify(doc)));
  });
  vi.spyOn(LocalDocStore, 'getDoc').mockImplementation(async (id: string) => {
    const found = docsById.get(id);
    return found ? (JSON.parse(JSON.stringify(found)) as Document) : null;
  });
  vi.spyOn(LocalDocStore, 'getAllDocs').mockImplementation(async () =>
    Array.from(docsById.values()).map((d) => JSON.parse(JSON.stringify(d)) as Document)
  );
  vi.spyOn(LocalDocStore, 'deleteDoc').mockImplementation(async (id: string) => {
    docsById.delete(id);
  });
  if (typeof (LocalDocStore as any).putSnapshot === 'function') {
    vi.spyOn(LocalDocStore as any, 'putSnapshot').mockResolvedValue(undefined);
  }

  vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([
    {
      id: WORKSPACE_ID,
      name: '標籤與縮放測試空間',
      type: 'personal',
      role: 'owner',
      memberCount: 1,
    } as any,
  ]);
  vi.spyOn(ApiService, 'getMeta').mockImplementation(async () => ({
    workspaceId: WORKSPACE_ID,
    name: '標籤與縮放測試空間',
    ownerEmail: 'tester@nraft.do',
    folders: JSON.parse(JSON.stringify(folders)),
    docMeta: JSON.parse(JSON.stringify(docMetaMap)),
    settings: {},
  } as any));
  vi.spyOn(ApiService, 'getTrash').mockResolvedValue({ docs: [] } as any);
  vi.spyOn(ApiService, 'getRecentDocs').mockImplementation(async () =>
    Array.from(docsById.values()).map((d) => JSON.parse(JSON.stringify(d)) as Document)
  );
  vi.spyOn(ApiService, 'getGraph').mockResolvedValue({ nodes: [], links: [], backlinks: {} } as any);
  vi.spyOn(ApiService, 'getMindmap').mockResolvedValue(null as any);
  vi.spyOn(ApiService, 'getDoc').mockImplementation(async (_wsId: string, docId: string) => {
    const found = docsById.get(docId);
    if (!found) {
      throw new Error(`Document not found: ${docId}`);
    }
    return {
      document: JSON.parse(JSON.stringify(found)),
      backlinks: [],
      role: 'owner',
    } as any;
  });

  if (typeof (ApiService as any).getSharedWithMeDocs === 'function') {
    vi.spyOn(ApiService as any, 'getSharedWithMeDocs').mockResolvedValue([]);
  }
  if (typeof (ApiService as any).getNotifications === 'function') {
    vi.spyOn(ApiService as any, 'getNotifications').mockResolvedValue({
      notifications: [],
      unreadCount: 0,
    });
  }
  if (typeof (ApiService as any).getReminders === 'function') {
    vi.spyOn(ApiService as any, 'getReminders').mockResolvedValue({ reminders: [] });
  }

  const saveDocSpy = vi.spyOn(ApiService, 'saveDoc').mockImplementation(async (_wsId, payload) => {
    const captured: Document = JSON.parse(JSON.stringify(payload));
    savedPayloads.push(captured);

    const normalizedTags = Array.isArray(captured.tags) ? [...captured.tags] : [];
    const nextUpdatedAt = (captured.updatedAt || Date.now()) + 10;

    // 同步更新後端記憶體狀態
    const persistedDoc: Document = {
      ...captured,
      tags: normalizedTags,
      updatedAt: nextUpdatedAt,
    };
    docsById.set(captured.id, persistedDoc);
    docMetaMap[captured.id] = {
      ...(docMetaMap[captured.id] || {
        id: captured.id,
        workspaceId: WORKSPACE_ID,
        folderId: captured.folderId || '',
        createdAt: captured.createdAt,
      }),
      title: captured.title,
      folderId: captured.folderId || '',
      tags: normalizedTags,
      updatedAt: nextUpdatedAt,
    };

    // 模擬後端 Go struct `Tags []string json:"tags,omitempty"`：空陣列時省略 tags key，驗證前端正規化回 []
    const responseDoc: any = {
      ...persistedDoc,
    };
    if (normalizedTags.length === 0) {
      delete responseDoc.tags;
    }
    return responseDoc as Document;
  });

  return { saveDocSpy, savedPayloads, docMetaMap, docsById };
}

function findCardByTitle(root: HTMLElement, title: string): HTMLElement | null {
  const cards = Array.from(root.querySelectorAll('.nui-document-card'));
  for (const card of cards) {
    const titleEl = card.querySelector('.nui-card-title');
    if (titleEl?.textContent?.trim() === title) {
      return card as HTMLElement;
    }
  }
  return null;
}

function findSidebarTagRow(root: HTMLElement, tagName: string): HTMLElement | null {
  const rows = Array.from(root.querySelectorAll('.nraft-sidebar__tag-row'));
  for (const row of rows) {
    const nameEl = row.querySelector('.folder-name');
    if (nameEl?.textContent?.trim() === tagName) {
      return row as HTMLElement;
    }
  }
  return null;
}

function createDragMouseEvent(type: string, clientY: number, button = 0): MouseEvent {
  return new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientY,
    button,
  });
}

function createDragPointerEvent(type: string, clientY: number, button = 0): Event {
  if (typeof PointerEvent !== 'undefined') {
    const evt = new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      clientY,
      button,
      pointerId: 1,
      pointerType: 'mouse',
    });
    if (typeof (evt as any).clientY !== 'number' || (evt as any).clientY !== clientY) {
      Object.defineProperty(evt, 'clientY', { value: clientY, configurable: true });
    }
    if (typeof (evt as any).button !== 'number' || (evt as any).button !== button) {
      Object.defineProperty(evt, 'button', { value: button, configurable: true });
    }
    return evt;
  }
  return createDragMouseEvent(type, clientY, button);
}

describe('標籤刪除全鏈路同步與側欄四分區垂直拉伸整合測試', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    localStorage.clear();
    if (typeof window !== 'undefined') {
      window.location.hash = '';
    }

    vi.restoreAllMocks();
    resetWorkspaceDocCaches();
    resetPluginsStateForTest();
    resetNotificationsState();

    viewportWidth.value = 1280;
    breakpoint.value = 'desktop';
    sidebarCollapsed.value = false;
    editorLeftSidebarMode.value = 'document';
    isSharedDocView.value = false;
    currentDocRole.value = 'owner';
    activeView.value = 'explorer';
    activeFolderId.value = 'all';
    activeTag.value = null;
    customWorkspaceTags.value = [];
    openTabs.value = [{ id: 'tab-all', title: '所有文件', type: 'all', closable: false }];
    activeTabId.value = 'tab-all';
    toastMessage.value = null;
    showWorkspaceSettingsModal.value = false;
    settingsTargetMenu.value = null;
    knownSubDocIds.value = new Set();
    sharedDocsCache.value = {};
    currentDoc.value = null;

    sidebarSectionHeights.value = {};
    activeResizingSidebarSection.value = null;
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    document.body.classList.remove('is-resizing-sidebar-section');

    localStorage.setItem(STARRED_STORAGE_KEY, JSON.stringify({}));
    syncStarredDocsFromStorage();
    syncSidebarSectionHeightsFromStorage();

    token.value = 'test-jwt-token';
    currentWorkspaceId.value = WORKSPACE_ID;
    currentUser.value = {
      id: 'usr-tester',
      email: 'tester@nraft.do',
      displayName: 'Tester',
      workspaces: [WORKSPACE_ID],
    } as any;
    workspaceMeta.value = {
      workspaceId: WORKSPACE_ID,
      name: '標籤與縮放測試空間',
      ownerEmail: 'tester@nraft.do',
      folders: [],
      docMeta: {},
      settings: {},
    } as any;
  });

  afterEach(() => {
    render(null, container);
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
    vi.useRealTimers();
    vi.restoreAllMocks();

    currentDoc.value = null;
    token.value = null;
    activeTag.value = null;
    activeFolderId.value = 'all';
    activeView.value = 'explorer';
    customWorkspaceTags.value = [];
    sidebarCollapsed.value = false;
    sidebarSectionHeights.value = {};
    activeResizingSidebarSection.value = null;
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    document.body.classList.remove('is-resizing-sidebar-section');
    localStorage.clear();
    if (typeof window !== 'undefined') {
      window.location.hash = '';
    }
  });

  it('TC-TAG-01: extractInlineTagsFromBlocks 精準解析中英文標籤並排除標題/URL/數字/色碼，刪除最後一個 #可愛 後 reconcileDocTagsOnBlocksChange 回傳 []', () => {
    const mixedBlocks = [
      createMockBlock({
        id: 'b-heading-syntax',
        type: 'paragraph',
        content: '# 這是標題不是標籤，## 二級標題也不是',
      }),
      createMockBlock({
        id: 'b-url-and-noise',
        type: 'paragraph',
        content:
          '請看 https://nraft.do/docs#anchor 與 ref#subanchor，排除 #123 #2026 與色碼 #fff #ffffff #ef4444 #1d4ed8',
      }),
      createMockBlock({
        id: 'b-valid-tags',
        type: 'paragraph',
        content: '#可愛 的小貓與 #Roadmap 計畫 #add #cafe 重複 #可愛',
      }),
    ];

    const extracted = extractInlineTagsFromBlocks(mixedBlocks);
    expect(extracted).toEqual(['可愛', 'Roadmap', 'add', 'cafe']);

    // 單一標籤文件：刪除內文最後一個 #可愛 後，對帳結果必須回傳 []
    const prevBlocks = [
      createMockBlock({ id: 'b-1', type: 'paragraph', content: '今日心情超好 #可愛' }),
    ];
    const nextBlocksAfterDelete = [
      createMockBlock({ id: 'b-1', type: 'paragraph', content: '今日心情超好' }),
    ];
    expect(reconcileDocTagsOnBlocksChange(['可愛'], prevBlocks, nextBlocksAfterDelete)).toEqual([]);

    // 多區塊部分刪除：刪掉 #可愛 但另一區塊仍含 #保留，應僅保留 #保留
    const prevMulti = [
      createMockBlock({ id: 'b-1', type: 'paragraph', content: '第一段 #可愛' }),
      createMockBlock({ id: 'b-2', type: 'paragraph', content: '第二段 #保留' }),
    ];
    const nextMulti = [
      createMockBlock({ id: 'b-1', type: 'paragraph', content: '第一段' }),
      createMockBlock({ id: 'b-2', type: 'paragraph', content: '第二段 #保留' }),
    ];
    expect(reconcileDocTagsOnBlocksChange(['可愛', '保留'], prevMulti, nextMulti)).toEqual(['保留']);
  });

  it('TC-TAG-02: 刪除最後一個 #可愛 全鏈路同步（App / BlockEditor / FileExplorer / Sidebar 與失效標籤篩選自動退回）', async () => {
    vi.useFakeTimers();

    const onlyDoc = createMockDocument({
      id: 'doc-cute-only',
      workspaceId: WORKSPACE_ID,
      folderId: '',
      title: '貓咪觀察日記',
      tags: ['可愛'],
      blocks: [
        createMockBlock({
          id: 'blk-cute-1',
          type: 'paragraph',
          content: '今天遇到一隻橘貓 #可愛',
        }),
      ],
      createdAt: 1700000001000,
      updatedAt: 1700000002000,
    });

    // 模擬歷史殘留於 customWorkspaceTags 的「可愛」
    customWorkspaceTags.value = ['可愛'];
    localStorage.setItem('nraft_workspace_tags', JSON.stringify(['可愛']));

    const { saveDocSpy, savedPayloads } = setupWorkspaceMocks([onlyDoc]);

    await act(async () => {
      render(<App />, container);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });

    // 1. 初始畫面確認：側邊欄顯示 #可愛（計數 1），檔案總管卡片顯示 #可愛
    const initialTagRow = findSidebarTagRow(container, '可愛');
    expect(initialTagRow).toBeTruthy();
    expect(initialTagRow?.querySelector('.folder-doc-count')?.textContent?.trim()).toBe('1');

    const initialCard = findCardByTitle(container, '貓咪觀察日記');
    expect(initialCard).toBeTruthy();
    expect(initialCard?.textContent).toContain('#可愛');

    // 2. 點擊側邊欄 #可愛 進入標籤篩選視圖
    await act(async () => {
      initialTagRow!.click();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(activeTag.value).toBe('可愛');
    expect(activeFolderId.value).toBe('tag:可愛');
    expect(findCardByTitle(container, '貓咪觀察日記')).toBeTruthy();

    // 3. 點擊卡片進入編輯器，刪除內文中的 #可愛 並等待 500ms 防抖觸發存檔
    await act(async () => {
      findCardByTitle(container, '貓咪觀察日記')!.click();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });

    expect(activeView.value).toBe('editor');
    const editable = container.querySelector('.nraft-block-item__paragraph') as HTMLDivElement;
    expect(editable).toBeTruthy();

    await act(async () => {
      editable.focus();
      editable.textContent = '今天遇到一隻橘貓';
      editable.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // 推進計時器觸發 BlockEditor 500ms 自動存檔並等待 saveDoc Promise 完成
    await act(async () => {
      await vi.advanceTimersByTimeAsync(560);
    });

    // 4. 斷言傳給 ApiService.saveDoc 的 tags 為 []
    expect(saveDocSpy).toHaveBeenCalledTimes(1);
    expect(savedPayloads).toHaveLength(1);
    expect(savedPayloads[0].id).toBe('doc-cute-only');
    expect(savedPayloads[0].tags).toEqual([]);

    // 5. 斷言 workspaceMeta.docMeta、customWorkspaceTags 與失效標籤篩選視圖皆同步清理
    expect(workspaceMeta.value?.docMeta['doc-cute-only']?.tags).toEqual([]);
    expect(customWorkspaceTags.value).not.toContain('可愛');
    expect(JSON.parse(localStorage.getItem('nraft_workspace_tags') || '[]')).not.toContain('可愛');
    expect(activeTag.value).toBeNull();
    expect(activeFolderId.value).toBe('all');

    // 6. 切回檔案總管視圖，驗證 FileExplorer 卡片與 Sidebar 標籤清單皆不再顯示 #可愛
    await act(async () => {
      activeView.value = 'explorer';
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30);
    });

    const updatedCard = findCardByTitle(container, '貓咪觀察日記');
    expect(updatedCard).toBeTruthy();
    expect(updatedCard?.querySelectorAll('.nui-card-tag-chip').length).toBe(0);
    expect(updatedCard?.textContent).not.toContain('#可愛');

    const tagsContent = container.querySelector('[data-testid="sidebar-tags-content"]');
    expect(tagsContent).toBeTruthy();
    expect(findSidebarTagRow(container, '可愛')).toBeNull();
    expect(tagsContent?.textContent).not.toContain('可愛');
  });

  it('TC-TAG-03: 多文件共用 #可愛 保護——僅一篇移除 #可愛 後，該篇卡片清空，另一篇與側欄仍保留 #可愛 且計數為 1', async () => {
    vi.useFakeTimers();

    const docOne = createMockDocument({
      id: 'doc-cat-1',
      workspaceId: WORKSPACE_ID,
      folderId: '',
      title: '小貓一號',
      tags: ['可愛'],
      blocks: [
        createMockBlock({
          id: 'blk-cat-1',
          type: 'paragraph',
          content: '毛茸茸的小貓 #可愛',
        }),
      ],
      createdAt: 1700000010000,
      updatedAt: 1700000011000,
    });

    const docTwo = createMockDocument({
      id: 'doc-cat-2',
      workspaceId: WORKSPACE_ID,
      folderId: '',
      title: '小貓二號',
      tags: ['可愛'],
      blocks: [
        createMockBlock({
          id: 'blk-cat-2',
          type: 'paragraph',
          content: '圓滾滾的小貓 #可愛',
        }),
      ],
      createdAt: 1700000020000,
      updatedAt: 1700000021000,
    });

    customWorkspaceTags.value = ['可愛'];
    localStorage.setItem('nraft_workspace_tags', JSON.stringify(['可愛']));

    const { saveDocSpy, savedPayloads } = setupWorkspaceMocks([docOne, docTwo]);

    await act(async () => {
      render(<App />, container);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });

    // 初始驗證：兩篇卡片皆顯示 #可愛，側欄 #可愛 計數為 2
    expect(findCardByTitle(container, '小貓一號')?.textContent).toContain('#可愛');
    expect(findCardByTitle(container, '小貓二號')?.textContent).toContain('#可愛');
    const beforeTagRow = findSidebarTagRow(container, '可愛');
    expect(beforeTagRow).toBeTruthy();
    expect(beforeTagRow?.querySelector('.folder-doc-count')?.textContent?.trim()).toBe('2');

    // 點擊「小貓一號」進入編輯器，刪除內文 #可愛 並觸發存檔
    await act(async () => {
      findCardByTitle(container, '小貓一號')!.click();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });

    expect(activeView.value).toBe('editor');
    const editable = container.querySelector('.nraft-block-item__paragraph') as HTMLDivElement;
    expect(editable).toBeTruthy();

    await act(async () => {
      editable.focus();
      editable.textContent = '毛茸茸的小貓';
      editable.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(560);
    });

    expect(saveDocSpy).toHaveBeenCalledTimes(1);
    expect(savedPayloads[0].id).toBe('doc-cat-1');
    expect(savedPayloads[0].tags).toEqual([]);

    expect(workspaceMeta.value?.docMeta['doc-cat-1']?.tags).toEqual([]);
    expect(workspaceMeta.value?.docMeta['doc-cat-2']?.tags).toEqual(['可愛']);
    expect(customWorkspaceTags.value).toContain('可愛');

    // 切回檔案總管，驗證兩張卡片與側欄計數
    await act(async () => {
      activeView.value = 'explorer';
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30);
    });

    const cardOneAfter = findCardByTitle(container, '小貓一號');
    const cardTwoAfter = findCardByTitle(container, '小貓二號');
    expect(cardOneAfter).toBeTruthy();
    expect(cardTwoAfter).toBeTruthy();

    expect(cardOneAfter?.querySelectorAll('.nui-card-tag-chip').length).toBe(0);
    expect(cardOneAfter?.textContent).not.toContain('#可愛');

    expect(cardTwoAfter?.querySelectorAll('.nui-card-tag-chip').length).toBe(1);
    expect(cardTwoAfter?.textContent).toContain('#可愛');

    const afterTagRow = findSidebarTagRow(container, '可愛');
    expect(afterTagRow).toBeTruthy();
    expect(afterTagRow?.querySelector('.folder-doc-count')?.textContent?.trim()).toBe('1');
  });

  describe('側欄四分區上下拖拉調整高度 (Sidebar Vertical Resize)', () => {
    const sampleFolders: Folder[] = [
      { id: 'f-product', name: '產品規劃', parentId: '', order: 1 },
      { id: 'f-design', name: '設計規範', parentId: '', order: 2 },
    ];

    const sampleDocMeta: Record<string, DocSummary> = {
      'doc-fav-1': {
        id: 'doc-fav-1',
        workspaceId: WORKSPACE_ID,
        folderId: 'f-product',
        title: '核心願景文件',
        tags: ['設計', '架構'],
        updatedAt: 1700000100000,
        order: 1,
      },
      'doc-normal-2': {
        id: 'doc-normal-2',
        workspaceId: WORKSPACE_ID,
        folderId: 'f-design',
        title: '側邊欄規範',
        tags: ['設計'],
        updatedAt: 1700000200000,
        order: 2,
      },
    };

    const renderSidebar = async () => {
      vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([]);
      workspaceMeta.value = {
        workspaceId: WORKSPACE_ID,
        name: '側欄測試空間',
        folders: sampleFolders,
        docMeta: sampleDocMeta,
        settings: {},
      } as any;
      localStorage.setItem(STARRED_STORAGE_KEY, JSON.stringify({ 'doc-fav-1': true }));
      syncStarredDocsFromStorage();
      installedPlugins.value = {
        'word-count-reading-time': {
          pluginId: 'word-count-reading-time',
          enabled: true,
          config: { wpm: 300 },
          installedAt: Date.now(),
        },
      };
      customPlugins.value = [];

      await act(async () => {
        render(
          <Sidebar
            folders={sampleFolders}
            docMeta={sampleDocMeta}
            currentWorkspaceId={WORKSPACE_ID}
            onSelectDoc={vi.fn()}
            onNewDoc={vi.fn()}
            onCreateFolder={vi.fn()}
            onDeleteFolder={vi.fn()}
          />,
          container
        );
      });
    };

    it('TC-RESIZE-01: 四條上下拖拉分隔線 DOM 位置正確，拖拉 folders 與 tags 夾緊於 [44, 560]、持久化 localStorage 並還原 body 樣式', async () => {
      await renderSidebar();

      const favHandle = container.querySelector(
        '[data-testid="sidebar-resize-handle-favorites"]'
      ) as HTMLDivElement;
      const pluginsHandle = container.querySelector(
        '[data-testid="sidebar-resize-handle-plugins"]'
      ) as HTMLDivElement;
      const foldersHandle = container.querySelector(
        '[data-testid="sidebar-resize-handle-folders"]'
      ) as HTMLDivElement;
      const tagsHandle = container.querySelector(
        '[data-testid="sidebar-resize-handle-tags"]'
      ) as HTMLDivElement;

      const handles = [favHandle, pluginsHandle, foldersHandle, tagsHandle];
      for (const handle of handles) {
        expect(handle).toBeTruthy();
        expect(handle.getAttribute('role')).toBe('separator');
        expect(handle.getAttribute('aria-orientation')).toBe('horizontal');
      }

      // 驗證四個分區與分隔線及「知識視覺化」的嚴格 DOM 順序
      const foldersContent = container.querySelector(
        '[data-testid="sidebar-folders-content"]'
      ) as HTMLDivElement;
      const tagsSection = container.querySelector('.nraft-sidebar__section--tags') as HTMLDivElement;
      const tagsContent = container.querySelector(
        '[data-testid="sidebar-tags-content"]'
      ) as HTMLDivElement;
      const vizSection = container.querySelector('.nraft-sidebar__viz-tools') as HTMLDivElement;

      expect(foldersContent).toBeTruthy();
      expect(tagsSection).toBeTruthy();
      expect(tagsContent).toBeTruthy();
      expect(vizSection).toBeTruthy();

      const isBefore = (a: Node, b: Node) =>
        Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

      expect(isBefore(favHandle, pluginsHandle)).toBe(true);
      expect(isBefore(pluginsHandle, foldersContent)).toBe(true);
      // folders 分隔線位於資料夾內容與標籤區塊之間
      expect(isBefore(foldersContent, foldersHandle)).toBe(true);
      expect(isBefore(foldersHandle, tagsSection)).toBe(true);
      // tags 分隔線位於標籤內容與知識視覺化之間
      expect(isBefore(tagsContent, tagsHandle)).toBe(true);
      expect(isBefore(tagsHandle, vizSection)).toBe(true);

      // 模擬初始量測高度，避免測試依賴 happy-dom 預設 0 高度
      vi.spyOn(foldersContent, 'getBoundingClientRect').mockReturnValue({
        width: 240,
        height: 160,
        top: 0,
        left: 0,
        bottom: 160,
        right: 240,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect);
      vi.spyOn(tagsContent, 'getBoundingClientRect').mockReturnValue({
        width: 240,
        height: 96,
        top: 0,
        left: 0,
        bottom: 96,
        right: 240,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect);

      // 1. 拖拉資料夾分隔線（folders）：驗證套用高度、上限 560 夾緊、下限 44 夾緊、持久化與 body 樣式還原
      await act(async () => {
        foldersHandle.dispatchEvent(createDragMouseEvent('mousedown', 200));
      });
      expect(document.body.style.cursor).toBe('row-resize');
      expect(document.body.style.userSelect).toBe('none');
      expect(document.body.classList.contains('is-resizing-sidebar-section')).toBe(true);
      expect(foldersHandle.getAttribute('data-resizing')).toBe('true');

      // 向下拖拉 +80px → 240px
      await act(async () => {
        window.dispatchEvent(createDragMouseEvent('mousemove', 280));
      });
      expect(foldersContent.style.height).toBe('240px');
      expect(foldersContent.classList.contains('nraft-sidebar__section-body--resizable')).toBe(true);
      expect(foldersHandle.getAttribute('aria-valuenow')).toBe('240');

      // 超過最大高度上限 → 夾緊於 560px
      await act(async () => {
        window.dispatchEvent(createDragMouseEvent('mousemove', 1200));
      });
      expect(foldersContent.style.height).toBe(`${SIDEBAR_SECTION_MAX_HEIGHT}px`);
      expect(foldersHandle.getAttribute('aria-valuenow')).toBe(String(SIDEBAR_SECTION_MAX_HEIGHT));

      // 低於最小高度下限 → 夾緊於 44px
      await act(async () => {
        window.dispatchEvent(createDragMouseEvent('mousemove', -300));
      });
      expect(foldersContent.style.height).toBe(`${SIDEBAR_SECTION_MIN_HEIGHT}px`);
      expect(foldersHandle.getAttribute('aria-valuenow')).toBe(String(SIDEBAR_SECTION_MIN_HEIGHT));

      // 定位至 220px 後放開
      await act(async () => {
        window.dispatchEvent(createDragMouseEvent('mousemove', 260));
        window.dispatchEvent(createDragMouseEvent('mouseup', 260));
      });
      expect(foldersContent.style.height).toBe('220px');
      expect(foldersContent.classList.contains('nraft-sidebar__section-body--resizable')).toBe(true);
      expect(document.body.style.cursor).toBe('');
      expect(document.body.style.userSelect).toBe('');
      expect(document.body.classList.contains('is-resizing-sidebar-section')).toBe(false);
      expect(foldersHandle.getAttribute('data-resizing')).toBeNull();

      const storedAfterFolders = JSON.parse(
        localStorage.getItem(SIDEBAR_SECTION_HEIGHTS_STORAGE_KEY) || '{}'
      );
      expect(storedAfterFolders).toEqual({ folders: 220 });

      // 2. 拖拉標籤分隔線（tags，使用 PointerEvent）：驗證上限/下限夾緊、持久化與 body 樣式還原
      await act(async () => {
        tagsHandle.dispatchEvent(createDragPointerEvent('pointerdown', 300));
      });
      expect(document.body.style.cursor).toBe('row-resize');
      expect(document.body.style.userSelect).toBe('none');

      // 超出上限夾緊於 560px
      await act(async () => {
        window.dispatchEvent(createDragPointerEvent('pointermove', 1500));
      });
      expect(tagsContent.style.height).toBe(`${SIDEBAR_SECTION_MAX_HEIGHT}px`);

      // 低於下限夾緊於 44px
      await act(async () => {
        window.dispatchEvent(createDragPointerEvent('pointermove', -200));
      });
      expect(tagsContent.style.height).toBe(`${SIDEBAR_SECTION_MIN_HEIGHT}px`);

      // 拖至 156px（96 + 60）後放開
      await act(async () => {
        window.dispatchEvent(createDragPointerEvent('pointermove', 360));
        window.dispatchEvent(createDragPointerEvent('pointerup', 360));
      });
      expect(tagsContent.style.height).toBe('156px');
      expect(tagsContent.classList.contains('nraft-sidebar__section-body--resizable')).toBe(true);
      expect(document.body.style.cursor).toBe('');
      expect(document.body.style.userSelect).toBe('');
      expect(document.body.classList.contains('is-resizing-sidebar-section')).toBe(false);

      const storedAfterTags = JSON.parse(
        localStorage.getItem(SIDEBAR_SECTION_HEIGHTS_STORAGE_KEY) || '{}'
      );
      expect(storedAfterTags).toEqual({ folders: 220, tags: 156 });
    });

    it('TC-RESIZE-02: 收起中插件拖拉自動展開並套用高度；收藏拖拉後雙擊重設回自然高度並同步更新 localStorage', async () => {
      await renderSidebar();

      const pluginsToggle = container.querySelector(
        '[data-testid="sidebar-plugins-toggle"]'
      ) as HTMLButtonElement;
      const pluginsHandle = container.querySelector(
        '[data-testid="sidebar-resize-handle-plugins"]'
      ) as HTMLDivElement;
      const favHandle = container.querySelector(
        '[data-testid="sidebar-resize-handle-favorites"]'
      ) as HTMLDivElement;

      // 初始驗證：插件區塊預設收起（aria-expanded="false", data-chevron-state="right"）
      expect(pluginsToggle.getAttribute('aria-expanded')).toBe('false');
      expect(pluginsToggle.getAttribute('data-chevron-state')).toBe('right');
      expect(container.querySelector('[data-testid="sidebar-plugins-content"]')).toBeNull();

      // 對收起中的插件分隔線執行拖拉（plugins 預設高度 64，往下拉 +90px → 154px）
      await act(async () => {
        pluginsHandle.dispatchEvent(createDragMouseEvent('mousedown', 100));
      });
      await act(async () => {
        window.dispatchEvent(createDragMouseEvent('mousemove', 190));
        window.dispatchEvent(createDragMouseEvent('mouseup', 190));
      });

      // 驗證插件自動展開並套用拖拉高度與持久化
      expect(pluginsToggle.getAttribute('aria-expanded')).toBe('true');
      expect(pluginsToggle.getAttribute('data-chevron-state')).toBe('up');

      const pluginsContent = container.querySelector(
        '[data-testid="sidebar-plugins-content"]'
      ) as HTMLDivElement;
      expect(pluginsContent).toBeTruthy();
      expect(pluginsContent.style.height).toBe('154px');
      expect(pluginsContent.classList.contains('nraft-sidebar__section-body--resizable')).toBe(true);
      expect(
        JSON.parse(localStorage.getItem(SIDEBAR_SECTION_HEIGHTS_STORAGE_KEY) || '{}')
      ).toEqual({ plugins: 154 });

      // 對收藏分隔線執行拖拉（favorites 預設高度 64，往下拉 +120px → 184px）
      const favContent = container.querySelector(
        '[data-testid="sidebar-favorites-content"]'
      ) as HTMLDivElement;
      expect(favContent).toBeTruthy();
      vi.spyOn(favContent, 'getBoundingClientRect').mockReturnValue({
        width: 240,
        height: 64,
        top: 0,
        left: 0,
        bottom: 64,
        right: 240,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect);

      await act(async () => {
        favHandle.dispatchEvent(createDragMouseEvent('mousedown', 100));
      });
      await act(async () => {
        window.dispatchEvent(createDragMouseEvent('mousemove', 220));
        window.dispatchEvent(createDragMouseEvent('mouseup', 220));
      });

      expect(favContent.style.height).toBe('184px');
      expect(favContent.classList.contains('nraft-sidebar__section-body--resizable')).toBe(true);
      expect(
        JSON.parse(localStorage.getItem(SIDEBAR_SECTION_HEIGHTS_STORAGE_KEY) || '{}')
      ).toEqual({ plugins: 154, favorites: 184 });

      // 雙擊收藏分隔線重設為自然高度，同步自 localStorage 清除 favorites（保留 plugins）
      await act(async () => {
        favHandle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      });

      expect(favContent.style.height).toBe('');
      expect(favContent.classList.contains('nraft-sidebar__section-body--resizable')).toBe(false);
      expect(sidebarSectionHeights.value.favorites).toBeUndefined();
      expect(favHandle.getAttribute('aria-valuenow')).toBeNull();
      expect(
        JSON.parse(localStorage.getItem(SIDEBAR_SECTION_HEIGHTS_STORAGE_KEY) || '{}')
      ).toEqual({ plugins: 154 });
    });
  });
});
