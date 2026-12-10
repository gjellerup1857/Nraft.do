import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import '../test_helpers';
import { App } from '../../src/app';
import { Sidebar } from '../../src/components/Layout/Sidebar';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import {
  workspaceMeta,
  currentDoc,
  sharedDocsCache,
  applyLocalFolderDelete,
  WORKSPACE_SYNC_CHANNEL_NAME,
  resetWorkspaceDocCaches,
} from '../../src/state/docs';
import { token, currentWorkspaceId, currentUser } from '../../src/state/auth';
import {
  activeView,
  activeFolderId,
  toastMessage,
  breakpoint,
  openTabs,
  activeTabId,
  editorLeftSidebarMode,
} from '../../src/state/ui';
import { Document, Folder, DocSummary } from '../../src/types';

// 輕量跨實例記憶體版 BroadcastChannel Mock（支援 happy-dom 同進程多分頁廣播驗證）
class MockBroadcastChannel {
  private static channels = new Map<string, Set<MockBroadcastChannel>>();
  public name: string;
  public onmessage: ((ev: MessageEvent) => void) | null = null;

  constructor(name: string) {
    this.name = name;
    if (!MockBroadcastChannel.channels.has(name)) {
      MockBroadcastChannel.channels.set(name, new Set());
    }
    MockBroadcastChannel.channels.get(name)!.add(this);
  }

  postMessage(data: any) {
    const peers = MockBroadcastChannel.channels.get(this.name);
    if (!peers) return;
    for (const peer of peers) {
      if (peer !== this && typeof peer.onmessage === 'function') {
        peer.onmessage({ data } as MessageEvent);
      }
    }
  }

  close() {
    MockBroadcastChannel.channels.get(this.name)?.delete(this);
  }

  static reset() {
    MockBroadcastChannel.channels.clear();
  }
}

describe('Folder Persistence & Multi-Tab Cache Sync Regression Suite', () => {
  let container: HTMLDivElement;
  const origBroadcastChannel = (globalThis as any).BroadcastChannel;

  const mockFolders: Folder[] = [
    { id: 'folder-e0f7aa3f', name: 'NativePay', color: '#10b981', icon: 'folder', order: 1 },
    { id: 'folder-other', name: '其他專案', color: '#3b82f6', icon: 'folder', order: 2 },
  ];

  const makeDoc = (id: string, title: string, folderId: string, extra: Partial<Document> = {}): Document => ({
    id,
    workspaceId: 'ws-8a8a7db9',
    folderId,
    title,
    blocks: [{ id: `blk-${id}`, type: 'paragraph', content: `${title} 正文` }],
    createdAt: 1000,
    updatedAt: 2000,
    ...extra,
  });

  const makeMeta = (): Record<string, DocSummary> => ({
    'doc-da30639b': {
      id: 'doc-da30639b',
      title: '後台導入AI',
      folderId: '',
      createdAt: 1000,
      updatedAt: 2000,
      order: 1,
    },
    'doc-sub-child': {
      id: 'doc-sub-child',
      title: '導入AI子卡片',
      folderId: '',
      parentDocId: 'doc-da30639b',
      isSubDoc: true,
      createdAt: 1000,
      updatedAt: 2000,
    },
    'doc-66db794c': {
      id: 'doc-66db794c',
      title: '自然語言查詢',
      folderId: 'folder-e0f7aa3f',
      createdAt: 1000,
      updatedAt: 2000,
      order: 1,
    },
  });

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    localStorage.clear();
    if (typeof window !== 'undefined') {
      window.location.hash = '';
    }
    MockBroadcastChannel.reset();
    (globalThis as any).BroadcastChannel = MockBroadcastChannel;
    if (typeof window !== 'undefined') {
      (window as any).BroadcastChannel = MockBroadcastChannel;
    }

    resetWorkspaceDocCaches();
    breakpoint.value = 'desktop';
    token.value = 'test-jwt-token';
    currentWorkspaceId.value = 'ws-8a8a7db9';
    currentUser.value = {
      id: 'usr-1',
      email: 'rebecca@example.com',
      displayName: 'Rebecca',
      workspaces: ['ws-8a8a7db9'],
    } as any;
    activeView.value = 'explorer';
    activeFolderId.value = 'all';
    toastMessage.value = null;
    openTabs.value = [{ id: 'tab-all', title: '所有文件', type: 'all', closable: false }];
    activeTabId.value = 'tab-all';

    workspaceMeta.value = {
      workspaceId: 'ws-8a8a7db9',
      name: '自己的房間',
      ownerEmail: 'rebecca@example.com',
      folders: mockFolders,
      docMeta: makeMeta(),
    } as any;

    const mainDoc = makeDoc('doc-da30639b', '後台導入AI', '', {
      blocks: [{ id: 'blk-card', type: 'card', content: '導入AI子卡片', meta: { subDocId: 'doc-sub-child' } }],
    });
    const subDoc = makeDoc('doc-sub-child', '導入AI子卡片', '', {
      parentDocId: 'doc-da30639b',
      isSubDoc: true,
    });
    const doc2 = makeDoc('doc-66db794c', '自然語言查詢', 'folder-e0f7aa3f');

    currentDoc.value = mainDoc;
    sharedDocsCache.value = {
      'doc-da30639b': mainDoc,
      'doc-sub-child': subDoc,
      'doc-66db794c': doc2,
    };

    // 使用記憶體 Map 模擬 LocalDocStore
    const idbMap = new Map<string, Document>([
      ['doc-da30639b', mainDoc],
      ['doc-sub-child', subDoc],
      ['doc-66db794c', doc2],
    ]);
    vi.spyOn(LocalDocStore, 'getDoc').mockImplementation(async (id: string) => idbMap.get(id) || null);
    vi.spyOn(LocalDocStore, 'putDoc').mockImplementation(async (doc: Document) => {
      idbMap.set(doc.id, doc);
    });
    vi.spyOn(LocalDocStore, 'putBatch').mockImplementation(async (docs: Document[]) => {
      for (const d of docs) idbMap.set(d.id, d);
    });
    vi.spyOn(LocalDocStore, 'getAllDocs').mockImplementation(async () => Array.from(idbMap.values()));
    vi.spyOn(LocalDocStore, 'deleteDoc').mockImplementation(async (id: string) => {
      idbMap.delete(id);
    });
    vi.spyOn(LocalDocStore, 'pruneExpiredDocs').mockResolvedValue(0);
    vi.spyOn(LocalDocStore, 'pruneRemovedWorkspaceDocs').mockResolvedValue(0);

    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([
      { id: 'ws-8a8a7db9', name: '自己的房間', type: 'personal', role: 'owner', memberCount: 1 } as any,
    ]);
    vi.spyOn(ApiService, 'getGraph').mockResolvedValue({ nodes: [], links: [], backlinks: {} });
    vi.spyOn(ApiService, 'getMindmap').mockResolvedValue({ id: 'root', name: '自己的房間', type: 'folder', children: [] });
    vi.spyOn(ApiService, 'getRecentDocs').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getTrash').mockResolvedValue({ docs: [], folders: [] });
  });

  afterEach(() => {
    render(null, container);
    container.remove();
    vi.restoreAllMocks();
    MockBroadcastChannel.reset();
    (globalThis as any).BroadcastChannel = origBroadcastChannel;
    if (typeof window !== 'undefined') {
      (window as any).BroadcastChannel = origBroadcastChannel;
    }
  });

  it('TC-FLD-01: Sidebar 拖放移動更新全部快取（含子孫 SubDocs）並廣播；失敗時回滾 Optimistic UI 與顯示錯誤 Toast', async () => {
    const moveSpy = vi.spyOn(ApiService, 'moveDoc').mockResolvedValueOnce({
      success: true,
      targetWorkspaceId: 'ws-8a8a7db9',
      targetFolderId: 'folder-e0f7aa3f',
      movedSubDocIds: ['doc-sub-child'],
      document: makeDoc('doc-da30639b', '後台導入AI', 'folder-e0f7aa3f'),
    });

    const receivedBroadcasts: any[] = [];
    const peerChannel = new MockBroadcastChannel(WORKSPACE_SYNC_CHANNEL_NAME);
    peerChannel.onmessage = (ev) => receivedBroadcasts.push(ev.data);

    await act(async () => {
      render(
        h(Sidebar, {
          folders: mockFolders,
          docMeta: workspaceMeta.value!.docMeta,
          currentWorkspaceId: 'ws-8a8a7db9',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onCreateFolder: vi.fn(),
          onDeleteFolder: vi.fn(),
        }),
        container
      );
    });

    const folderRows = Array.from(container.querySelectorAll('.nraft-sidebar__folder-row'));
    const nativePayRow = folderRows.find((el) => el.textContent?.includes('NativePay')) as HTMLElement;
    const docRow = Array.from(container.querySelectorAll('.nraft-sidebar__doc-item')).find((el) =>
      el.textContent?.includes('後台導入AI')
    ) as HTMLElement;
    expect(nativePayRow).not.toBeNull();
    expect(docRow).not.toBeNull();

    // 1. 成功拖放：未分類「後台導入AI」 -> NativePay
    await act(async () => {
      docRow.dispatchEvent(new Event('dragstart', { bubbles: true }));
      nativePayRow.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }));
      nativePayRow.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(moveSpy).toHaveBeenCalledWith('ws-8a8a7db9', 'doc-da30639b', 'ws-8a8a7db9', 'folder-e0f7aa3f');
    expect(workspaceMeta.value!.docMeta['doc-da30639b'].folderId).toBe('folder-e0f7aa3f');
    expect(workspaceMeta.value!.docMeta['doc-sub-child'].folderId).toBe('folder-e0f7aa3f');
    expect(currentDoc.value?.folderId).toBe('folder-e0f7aa3f');
    expect(sharedDocsCache.value['doc-da30639b'].folderId).toBe('folder-e0f7aa3f');
    expect(sharedDocsCache.value['doc-sub-child'].folderId).toBe('folder-e0f7aa3f');
    expect((await LocalDocStore.getDoc('doc-da30639b'))?.folderId).toBe('folder-e0f7aa3f');
    expect((await LocalDocStore.getDoc('doc-sub-child'))?.folderId).toBe('folder-e0f7aa3f');
    expect(receivedBroadcasts.some((m) => m.type === 'DOC_MOVED' && m.docId === 'doc-da30639b' && m.targetFolderId === 'folder-e0f7aa3f')).toBe(true);

    // 2. 失敗回滾：嘗試移回未分類但後端失敗
    vi.spyOn(ApiService, 'moveDoc').mockRejectedValueOnce(new Error('網路連線逾時'));
    const uncatRow = folderRows.find((el) => el.textContent?.includes('未分類')) as HTMLElement;
    const dropEvt = new Event('drop', { bubbles: true, cancelable: true }) as any;
    dropEvt.dataTransfer = { getData: () => 'doc:doc-da30639b' };

    await act(async () => {
      uncatRow.dispatchEvent(dropEvt);
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(workspaceMeta.value!.docMeta['doc-da30639b'].folderId).toBe('folder-e0f7aa3f');
    expect(toastMessage.value?.text).toContain('移動文件失敗');
    peerChannel.close();
  });

  it('TC-FLD-02: BlockEditor 切換文件或卸載時立即取消防抖計時器，未切換時自動存檔採用最新 folderId', async () => {
    vi.useFakeTimers();
    try {
      const onSave = vi.fn();
      const docA = makeDoc('doc-da30639b', '後台導入AI', '');
      const docB = makeDoc('doc-66db794c', '自然語言查詢', 'folder-e0f7aa3f');

      // 場景 A：編輯 docA 啟動 500ms 防抖後，在觸發前切到 docB -> 舊 docA 計時器必須被取消
      await act(async () => {
        render(
          h(BlockEditor, {
            document: docA,
            allDocs: Object.values(workspaceMeta.value!.docMeta),
            backlinks: [],
            onSave,
            onDocLinkClick: vi.fn(),
            onQuickCreateDoc: vi.fn(),
          }),
          container
        );
      });

      const titleInput = container.querySelector('.nraft-editor__title-input') as HTMLInputElement;
      expect(titleInput).not.toBeNull();

      await act(async () => {
        titleInput.value = '剛輸入未存檔標題';
        titleInput.dispatchEvent(new Event('input', { bubbles: true }));
      });

      // 200ms 後切換文件至 docB：[H-B04] 換頁瞬間會同步 flush docA 未存檔變更並立即取消原防抖計時器
      vi.advanceTimersByTime(200);
      await act(async () => {
        render(
          h(BlockEditor, {
            document: docB,
            allDocs: Object.values(workspaceMeta.value!.docMeta),
            backlinks: [],
            onSave,
            onDocLinkClick: vi.fn(),
            onQuickCreateDoc: vi.fn(),
          }),
          container
        );
      });

      // 驗證換頁當下僅針對 docA 執行一次安全 flush，絕不覆寫 docB
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave.mock.calls[0][0].id).toBe('doc-da30639b');
      onSave.mockClear();

      // 再經過 600ms -> 舊 docA 的計時器已被徹底取消，絕不再觸發延遲 onSave
      vi.advanceTimersByTime(600);
      expect(onSave).not.toHaveBeenCalled();

      // 場景 B：編輯 docA (原本 folderId="")，在 500ms 防抖期間 workspaceMeta 已移入 NativePay -> 自動存檔必須帶最新 folderId
      await act(async () => {
        render(
          h(BlockEditor, {
            document: docA,
            allDocs: Object.values(workspaceMeta.value!.docMeta),
            backlinks: [],
            onSave,
            onDocLinkClick: vi.fn(),
            onQuickCreateDoc: vi.fn(),
          }),
          container
        );
      });

      const titleInput2 = container.querySelector('.nraft-editor__title-input') as HTMLInputElement;
      await act(async () => {
        titleInput2.value = '編輯期間已搬移的文件';
        titleInput2.dispatchEvent(new Event('input', { bubbles: true }));
      });

      // 防抖倒數期間，側邊欄或他頁已將 docA 搬進 folder-e0f7aa3f
      workspaceMeta.value = {
        ...workspaceMeta.value!,
        docMeta: {
          ...workspaceMeta.value!.docMeta,
          'doc-da30639b': {
            ...workspaceMeta.value!.docMeta['doc-da30639b'],
            folderId: 'folder-e0f7aa3f',
          },
        },
      };

      vi.advanceTimersByTime(550);
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave.mock.calls[0][0].id).toBe('doc-da30639b');
      expect(onSave.mock.calls[0][0].folderId).toBe('folder-e0f7aa3f');

      // 場景 C：編輯觸發防抖後立刻 unmount -> [H-B04] 卸載當下同步 flush 並清除計時器，後續不得觸發殘留計時器
      onSave.mockClear();
      await act(async () => {
        titleInput2.value = '卸載前未完成存檔';
        titleInput2.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        render(null, container);
      });
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave.mock.calls[0][0].id).toBe('doc-da30639b');
      onSave.mockClear();
      vi.advanceTimersByTime(600);
      expect(onSave).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('TC-FLD-03: 跨分頁 BroadcastChannel 與 focus syncLatestMeta 即時同步 folderId 且不覆蓋編輯中內容', async () => {
    const initialServerMeta = {
      workspaceId: 'ws-8a8a7db9',
      name: '自己的房間',
      ownerEmail: 'rebecca@example.com',
      folders: mockFolders,
      docMeta: makeMeta(),
    };
    const updatedServerMeta = {
      ...initialServerMeta,
      folders: [...mockFolders, { id: 'folder-new', name: '新增資料夾', order: 3 }],
      docMeta: {
        ...makeMeta(),
        'doc-da30639b': {
          ...makeMeta()['doc-da30639b'],
          folderId: 'folder-e0f7aa3f',
          updatedAt: 9999,
        },
      },
    };

    const getMetaSpy = vi.spyOn(ApiService, 'getMeta')
      .mockResolvedValueOnce(initialServerMeta as any)
      .mockResolvedValue(updatedServerMeta as any);

    await act(async () => {
      render(h(App, {}), container);
    });
    // 等待 mount useEffect (initWorkspace 與 BroadcastChannel 註冊) 完成
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(getMetaSpy).toHaveBeenCalledTimes(1);

    // 模擬目前編輯器正開啟 doc-da30639b 且使用者正在打字尚未存檔
    const editingDoc = makeDoc('doc-da30639b', '使用者編輯中標題', '', {
      blocks: [{ id: 'blk-edit', type: 'paragraph', content: '正在輸入尚未送出的關鍵段落' }],
    });
    currentDoc.value = editingDoc;
    sharedDocsCache.value = { ...sharedDocsCache.value, 'doc-da30639b': editingDoc };

    // 1. 模擬另一分頁發送 BroadcastChannel DOC_MOVED
    const otherTabChannel = new MockBroadcastChannel(WORKSPACE_SYNC_CHANNEL_NAME);
    await act(async () => {
      otherTabChannel.postMessage({
        type: 'DOC_MOVED',
        senderId: 'other-tab-999',
        wsId: 'ws-8a8a7db9',
        targetWsId: 'ws-8a8a7db9',
        docId: 'doc-da30639b',
        targetFolderId: 'folder-other',
        movedSubDocIds: ['doc-sub-child'],
        updatedAt: 5000,
      });
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(workspaceMeta.value!.docMeta['doc-da30639b'].folderId).toBe('folder-other');
    expect(workspaceMeta.value!.docMeta['doc-sub-child'].folderId).toBe('folder-other');
    expect(currentDoc.value?.folderId).toBe('folder-other');
    // 確認未覆蓋使用者編輯中的內容
    expect(currentDoc.value?.blocks[0].content).toBe('正在輸入尚未送出的關鍵段落');
    expect((await LocalDocStore.getDoc('doc-da30639b'))?.folderId).toBe('folder-other');

    // 2. 模擬切回視窗觸發 focus -> syncLatestMeta（工作區名稱沒改，但伺服器 folderId 與 folders 已更新）
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((r) => setTimeout(r, 40));
    });

    expect(getMetaSpy).toHaveBeenCalledTimes(2);
    expect(workspaceMeta.value!.folders.some((f) => f.id === 'folder-new')).toBe(true);
    expect(workspaceMeta.value!.docMeta['doc-da30639b'].folderId).toBe('folder-e0f7aa3f');
    expect(currentDoc.value?.folderId).toBe('folder-e0f7aa3f');
    expect(currentDoc.value?.blocks[0].content).toBe('正在輸入尚未送出的關鍵段落');

    otherTabChannel.close();
  });

  it('TC-FLD-04: applyLocalFolderDelete 同步清理 workspaceMeta、currentDoc、sharedDocsCache 與 LocalDocStore', async () => {
    const docInFolder = makeDoc('doc-66db794c', '自然語言查詢', 'folder-e0f7aa3f');
    currentDoc.value = docInFolder;
    sharedDocsCache.value = { 'doc-66db794c': docInFolder };
    await LocalDocStore.putDoc(docInFolder);

    await applyLocalFolderDelete('folder-e0f7aa3f', 'ws-8a8a7db9');

    expect(workspaceMeta.value!.folders.some((f) => f.id === 'folder-e0f7aa3f')).toBe(false);
    expect(workspaceMeta.value!.docMeta['doc-66db794c'].folderId).toBe('');
    expect(currentDoc.value?.folderId).toBe('');
    expect(sharedDocsCache.value['doc-66db794c'].folderId).toBe('');
    expect((await LocalDocStore.getDoc('doc-66db794c'))?.folderId).toBe('');
  });

  it('TC-FLD-05: Sidebar handleDropOnDoc 拖放至未分類文件更新全部快取，失敗時回滾並顯示錯誤 Toast', async () => {
    const reorderSpy = vi.spyOn(ApiService, 'reorderDocs').mockResolvedValueOnce({ ok: true });

    await act(async () => {
      render(
        h(Sidebar, {
          folders: mockFolders,
          docMeta: workspaceMeta.value!.docMeta,
          currentWorkspaceId: 'ws-8a8a7db9',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onCreateFolder: vi.fn(),
          onDeleteFolder: vi.fn(),
        }),
        container
      );
    });

    // 先展開 NativePay 資料夾讓「自然語言查詢 (doc-66db794c)」顯示出來
    const folderRows = Array.from(container.querySelectorAll('.nraft-sidebar__folder-row'));
    const nativePayRow = folderRows.find((el) => el.textContent?.includes('NativePay')) as HTMLElement;
    const chevron = nativePayRow.querySelector('.folder-expand-chevron') as HTMLElement;
    await act(async () => {
      chevron.click();
    });

    const docItems = Array.from(container.querySelectorAll('.nraft-sidebar__doc-item'));
    const sourceDocRow = docItems.find((el) => el.textContent?.includes('自然語言查詢')) as HTMLElement;
    const targetUncatDocRow = docItems.find((el) => el.textContent?.includes('後台導入AI')) as HTMLElement;
    expect(sourceDocRow).not.toBeNull();
    expect(targetUncatDocRow).not.toBeNull();

    // 1. 成功拖放「自然語言查詢」至未分類文件「後台導入AI」上方 -> 移回未分類 ''
    await act(async () => {
      sourceDocRow.dispatchEvent(new Event('dragstart', { bubbles: true }));
      targetUncatDocRow.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(reorderSpy).toHaveBeenCalledWith('ws-8a8a7db9', ['doc-66db794c', 'doc-da30639b'], '');
    expect(workspaceMeta.value!.docMeta['doc-66db794c'].folderId).toBe('');
    expect(sharedDocsCache.value['doc-66db794c'].folderId).toBe('');
    expect((await LocalDocStore.getDoc('doc-66db794c'))?.folderId).toBe('');

    // 2. 失敗回滾：重排序失敗時回滾 workspaceMeta 並顯示錯誤 Toast
    const snapshotBeforeFail = workspaceMeta.value!.docMeta['doc-66db794c'].order;
    vi.spyOn(ApiService, 'reorderDocs').mockRejectedValueOnce(new Error('伺服器 500 錯誤'));
    await act(async () => {
      targetUncatDocRow.dispatchEvent(new Event('dragstart', { bubbles: true }));
      sourceDocRow.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(toastMessage.value?.text).toContain('調整文件順序失敗');
    expect(workspaceMeta.value!.docMeta['doc-66db794c'].order).toBe(snapshotBeforeFail);
  });

  it('TC-FLD-06: App 內右鍵選單移動統一呼叫 ApiService.moveDoc（不呼叫 saveDoc）且同步全部快取', async () => {
    const initialServerMeta = {
      workspaceId: 'ws-8a8a7db9',
      name: '自己的房間',
      ownerEmail: 'rebecca@example.com',
      folders: mockFolders,
      docMeta: makeMeta(),
    };
    vi.spyOn(ApiService, 'getMeta').mockResolvedValue(initialServerMeta as any);
    const saveSpy = vi.spyOn(ApiService, 'saveDoc').mockImplementation(async (_ws, doc) => doc);
    const moveSpy = vi.spyOn(ApiService, 'moveDoc').mockResolvedValue({
      success: true,
      targetWorkspaceId: 'ws-8a8a7db9',
      targetFolderId: 'folder-e0f7aa3f',
      movedSubDocIds: ['doc-sub-child'],
      document: makeDoc('doc-da30639b', '後台導入AI', 'folder-e0f7aa3f'),
    });

    await act(async () => {
      render(h(App, {}), container);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    // 透過 ContextMenu 快速「移動至資料夾」觸發 App 的 handleMoveToFolder
    const { contextMenuState } = await import('../../src/state/ui');
    await act(async () => {
      contextMenuState.value = {
        visible: true,
        x: 100,
        y: 100,
        type: 'doc',
        targetId: 'doc-da30639b',
        title: '後台導入AI',
        folderId: '',
      };
    });

    const moveMenuTrigger = Array.from(container.querySelectorAll('.nraft-context-menu__item')).find((el) =>
      el.textContent?.includes('NativePay')
    ) as HTMLElement | undefined;

    if (moveMenuTrigger) {
      await act(async () => {
        moveMenuTrigger.click();
        await new Promise((r) => setTimeout(r, 40));
      });
      expect(moveSpy).toHaveBeenCalledWith('ws-8a8a7db9', 'doc-da30639b', 'ws-8a8a7db9', 'folder-e0f7aa3f');
      expect(saveSpy).not.toHaveBeenCalled();
      expect(workspaceMeta.value!.docMeta['doc-da30639b'].folderId).toBe('folder-e0f7aa3f');
      expect((await LocalDocStore.getDoc('doc-da30639b'))?.folderId).toBe('folder-e0f7aa3f');
    } else {
      // ContextMenu 若採「移動至...」開 MoveDocModal，也驗證點擊開啟 MoveDocModal 後選取走 ApiService.moveDoc
      const openMoveModalItem = Array.from(container.querySelectorAll('.nraft-context-menu__item')).find((el) =>
        el.textContent?.includes('移動')
      ) as HTMLElement | undefined;
      expect(openMoveModalItem).toBeDefined();
      await act(async () => {
        openMoveModalItem!.click();
      });
      // 等待 MoveDocModal mount 的 useEffect (listWorkspaces + 載入資料夾清單) 完成
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      const nativePayOption = Array.from(container.querySelectorAll('.nui-move-folder-item')).find((el) =>
        el.textContent?.includes('NativePay')
      ) as HTMLElement | undefined;
      expect(nativePayOption).toBeDefined();
      await act(async () => {
        nativePayOption!.click();
      });
      const confirmBtn = container.querySelector('.nui-btn--select') as HTMLButtonElement | null;
      expect(confirmBtn).not.toBeNull();
      await act(async () => {
        confirmBtn!.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      expect(moveSpy).toHaveBeenCalledWith('ws-8a8a7db9', 'doc-da30639b', 'ws-8a8a7db9', 'folder-e0f7aa3f');
      expect(saveSpy).not.toHaveBeenCalled();
      expect(workspaceMeta.value!.docMeta['doc-da30639b'].folderId).toBe('folder-e0f7aa3f');
      expect(workspaceMeta.value!.docMeta['doc-sub-child'].folderId).toBe('folder-e0f7aa3f');
      expect((await LocalDocStore.getDoc('doc-da30639b'))?.folderId).toBe('folder-e0f7aa3f');
      expect((await LocalDocStore.getDoc('doc-sub-child'))?.folderId).toBe('folder-e0f7aa3f');
    }
  });

  it('TC-FLD-07: in-flight handleSaveDoc 期間發生文件移動，舊存檔回應抵達時不得把文件倒蓋回未分類', async () => {
    const initialServerMeta = {
      workspaceId: 'ws-8a8a7db9',
      name: '自己的房間',
      ownerEmail: 'rebecca@example.com',
      folders: mockFolders,
      docMeta: makeMeta(),
    };
    vi.spyOn(ApiService, 'getMeta').mockResolvedValue(initialServerMeta as any);
    vi.spyOn(ApiService, 'getDoc').mockResolvedValue({
      document: makeDoc('doc-da30639b', '後台導入AI', ''),
      backlinks: [],
      role: 'owner',
    } as any);

    // 構造可手動控制時序的慢速 saveDoc，模擬「先送出存檔 -> 中途移動 -> 舊存檔回應延遲回來」
    let resolveDelayedSave!: (doc: Document) => void;
    const delayedSavePromise = new Promise<Document>((resolve) => {
      resolveDelayedSave = resolve;
    });
    vi.spyOn(ApiService, 'saveDoc').mockReturnValueOnce(delayedSavePromise);
    vi.spyOn(ApiService, 'moveDoc').mockResolvedValueOnce({
      success: true,
      targetWorkspaceId: 'ws-8a8a7db9',
      targetFolderId: 'folder-e0f7aa3f',
      movedSubDocIds: ['doc-sub-child'],
      document: makeDoc('doc-da30639b', '後台導入AI', 'folder-e0f7aa3f', { updatedAt: 5000 }),
    });

    await act(async () => {
      render(h(App, {}), container);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    // 進入 doc-da30639b 編輯畫面
    const docItem = Array.from(container.querySelectorAll('.nraft-sidebar__doc-item')).find((el) =>
      el.textContent?.includes('後台導入AI')
    ) as HTMLElement | undefined;
    expect(docItem).toBeDefined();
    await act(async () => {
      docItem!.click();
      await new Promise((r) => setTimeout(r, 40));
    });

    // 1. 觸發編輯自動存檔（送出 in-flight saveDoc，尚未回傳）
    const titleInput = container.querySelector('.nraft-editor__title-input') as HTMLInputElement;
    expect(titleInput).not.toBeNull();
    await act(async () => {
      titleInput.value = '後台導入AI-編輯中';
      titleInput.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 560));
    });
    expect(ApiService.saveDoc).toHaveBeenCalledTimes(1);

    // 2. 在 saveDoc 尚未返回期間，切回左側工作區樹並把文件拖入 NativePay
    await act(async () => {
      editorLeftSidebarMode.value = 'workspace';
    });
    const nativePayRow = Array.from(container.querySelectorAll('.nraft-sidebar__folder-row')).find((el) =>
      el.textContent?.includes('NativePay')
    ) as HTMLElement | undefined;
    expect(nativePayRow).toBeDefined();
    const dropEvt = new Event('drop', { bubbles: true, cancelable: true }) as any;
    dropEvt.dataTransfer = { getData: () => 'doc:doc-da30639b' };
    await act(async () => {
      nativePayRow!.dispatchEvent(dropEvt);
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(workspaceMeta.value!.docMeta['doc-da30639b'].folderId).toBe('folder-e0f7aa3f');

    // 3. 此時舊的 saveDoc 回應帶著舊的 folderId: "" 延遲返回 -> 必須維持 NativePay，絕不倒蓋！
    await act(async () => {
      resolveDelayedSave(makeDoc('doc-da30639b', '後台導入AI-編輯中', '', { updatedAt: 4000 }));
      await new Promise((r) => setTimeout(r, 40));
    });

    expect(workspaceMeta.value!.docMeta['doc-da30639b'].folderId).toBe('folder-e0f7aa3f');
    expect(currentDoc.value?.folderId).toBe('folder-e0f7aa3f');
    expect(sharedDocsCache.value['doc-da30639b']?.folderId).toBe('folder-e0f7aa3f');
    expect((await LocalDocStore.getDoc('doc-da30639b'))?.folderId).toBe('folder-e0f7aa3f');
  });

  it('TC-FLD-08: syncLatestMeta 校正不在 sharedDocsCache 的冷 IndexedDB 快取，且跨工作區移入廣播觸發同步', async () => {
    const initialServerMeta = {
      workspaceId: 'ws-8a8a7db9',
      name: '自己的房間',
      ownerEmail: 'rebecca@example.com',
      folders: mockFolders,
      docMeta: makeMeta(),
    };
    const updatedServerMeta = {
      ...initialServerMeta,
      docMeta: {
        ...makeMeta(),
        'doc-da30639b': {
          ...makeMeta()['doc-da30639b'],
          folderId: 'folder-e0f7aa3f',
          updatedAt: 8888,
        },
      },
    };
    const getMetaSpy = vi.spyOn(ApiService, 'getMeta')
      .mockResolvedValueOnce(initialServerMeta as any)
      .mockResolvedValue(updatedServerMeta as any);

    await act(async () => {
      render(h(App, {}), container);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    // 清空記憶體 sharedDocsCache（模擬冷重載），但 LocalDocStore 仍保留舊 folderId: ''
    sharedDocsCache.value = {};
    expect((await LocalDocStore.getDoc('doc-da30639b'))?.folderId).toBe('');

    // 1. 收到他頁跨工作區移入本工作區的 DOC_MOVED 廣播 -> 應觸發 syncLatestMeta 並校正冷 IndexedDB 快取
    const peerChannel = new MockBroadcastChannel(WORKSPACE_SYNC_CHANNEL_NAME);
    await act(async () => {
      peerChannel.postMessage({
        type: 'DOC_MOVED',
        senderId: 'other-tab-cross-ws',
        wsId: 'ws-another-space',
        targetWsId: 'ws-8a8a7db9',
        docId: 'doc-da30639b',
        targetFolderId: 'folder-e0f7aa3f',
      });
      await new Promise((r) => setTimeout(r, 50));
    });

    expect(getMetaSpy).toHaveBeenCalledTimes(2);
    expect(workspaceMeta.value!.docMeta['doc-da30639b'].folderId).toBe('folder-e0f7aa3f');
    expect((await LocalDocStore.getDoc('doc-da30639b'))?.folderId).toBe('folder-e0f7aa3f');
    peerChannel.close();
  });

  it('TC-FLD-09: Sidebar 拖放失敗精準回滾不抹掉併發更新，且在垃圾桶視圖新建文件不送出非法 folderId', async () => {
    // 1. 測試 Sidebar 精準回滾：doc-da30639b 移動 API 慢且最終失敗；期間另一篇 doc-66db794c 被更新為 folder-other -> 回滾不得抹掉 doc-66db794c
    let rejectMove!: (e: Error) => void;
    vi.spyOn(ApiService, 'moveDoc').mockReturnValueOnce(
      new Promise((_, reject) => {
        rejectMove = reject;
      })
    );

    await act(async () => {
      render(
        h(Sidebar, {
          folders: mockFolders,
          docMeta: workspaceMeta.value!.docMeta,
          currentWorkspaceId: 'ws-8a8a7db9',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onCreateFolder: vi.fn(),
          onDeleteFolder: vi.fn(),
        }),
        container
      );
    });

    const nativePayRow = Array.from(container.querySelectorAll('.nraft-sidebar__folder-row')).find((el) =>
      el.textContent?.includes('NativePay')
    ) as HTMLElement;
    const dropEvt = new Event('drop', { bubbles: true, cancelable: true }) as any;
    dropEvt.dataTransfer = { getData: () => 'doc:doc-da30639b' };

    await act(async () => {
      nativePayRow.dispatchEvent(dropEvt);
      await new Promise((r) => setTimeout(r, 10));
    });

    // 併發期間另一篇文檔發生成功更新
    workspaceMeta.value = {
      ...workspaceMeta.value!,
      docMeta: {
        ...workspaceMeta.value!.docMeta,
        'doc-66db794c': {
          ...workspaceMeta.value!.docMeta['doc-66db794c'],
          folderId: 'folder-other',
        },
      },
    };

    // 第一筆移動 API 失敗觸發回滾
    await act(async () => {
      rejectMove(new Error('伺服器繁忙'));
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(workspaceMeta.value!.docMeta['doc-da30639b'].folderId).toBe('');
    expect(workspaceMeta.value!.docMeta['doc-66db794c'].folderId).toBe('folder-other');

    // 2. 驗證 App 在垃圾桶視圖下按「新增文件」不會把 "trash" 當 folderId 傳給 quickCreateDoc
    render(null, container);
    vi.spyOn(ApiService, 'getMeta').mockResolvedValue({
      workspaceId: 'ws-8a8a7db9',
      name: '自己的房間',
      ownerEmail: 'rebecca@example.com',
      folders: mockFolders,
      docMeta: makeMeta(),
    } as any);
    const quickCreateSpy = vi.spyOn(ApiService, 'quickCreateDoc').mockResolvedValue(
      makeDoc('doc-created-from-trash', '無標題文件', '')
    );

    activeFolderId.value = 'trash';
    await act(async () => {
      render(h(App, {}), container);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    activeFolderId.value = 'trash';
    const newDocBtn = container.querySelector('.nraft-sidebar__new-doc-row') as HTMLButtonElement;
    expect(newDocBtn).not.toBeNull();
    await act(async () => {
      newDocBtn.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(quickCreateSpy).toHaveBeenCalledWith('ws-8a8a7db9', '未命名頁面', undefined);
  });
});
