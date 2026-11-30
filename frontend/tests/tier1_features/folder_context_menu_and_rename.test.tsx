import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import '../test_helpers';
import { waitNextTick } from '../test_helpers';
import { ContextMenu } from '../../src/components/Common/ContextMenu';
import { Sidebar } from '../../src/components/Layout/Sidebar';
import { MoveFolderModal } from '../../src/components/Navigation/MoveFolderModal';
import { DeleteFolderConfirmModal } from '../../src/components/Navigation/DeleteFolderConfirmModal';
import { App } from '../../src/app';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import { token, currentWorkspaceId, currentUser } from '../../src/state/auth';
import {
  contextMenuState,
  editingFolderId,
  creatingSubfolderParentId,
  folderTreeExpandCommand,
  activeView,
  activeFolderId,
  toastMessage,
  breakpoint,
} from '../../src/state/ui';
import {
  workspaceMeta,
  applyLocalFolderUpdate,
  applyLocalFolderDelete,
  WORKSPACE_SYNC_CHANNEL_NAME,
} from '../../src/state/docs';
import { Folder, DocSummary } from '../../src/types';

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
    for (const p of peers) {
      if (p !== this && typeof p.onmessage === 'function') {
        p.onmessage({ data } as MessageEvent);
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

describe('資料夾右鍵選單功能組與原地重新命名測試套件', () => {
  let container: HTMLDivElement;
  const origBroadcast = (globalThis as any).BroadcastChannel;

  const sampleFolders: Folder[] = [
    { id: 'folder-a', name: '新韻味', parentId: '', order: 1, color: '#10b981' },
    { id: 'folder-b', name: '子專案B', parentId: 'folder-a', order: 2 },
    { id: 'folder-c', name: '孫資料夾C', parentId: 'folder-b', order: 3 },
    { id: 'folder-d', name: '獨立資料夾D', parentId: '', order: 4 },
  ];

  const sampleDocMeta: Record<string, DocSummary> = {
    'doc-1': { id: 'doc-1', title: '文件1', folderId: 'folder-a', updatedAt: 1000 },
    'doc-2': { id: 'doc-2', title: '文件2', folderId: 'folder-b', updatedAt: 1000 },
    'doc-sub': {
      id: 'doc-sub',
      title: '附屬卡片',
      folderId: 'folder-a',
      parentDocId: 'doc-1',
      isSubDoc: true,
      updatedAt: 1000,
    },
  };

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    MockBroadcastChannel.reset();
    (globalThis as any).BroadcastChannel = MockBroadcastChannel;
    if (typeof window !== 'undefined') {
      (window as any).BroadcastChannel = MockBroadcastChannel;
    }

    contextMenuState.value = null;
    editingFolderId.value = null;
    creatingSubfolderParentId.value = null;
    folderTreeExpandCommand.value = null;
    activeView.value = 'explorer';
    activeFolderId.value = 'all';
    toastMessage.value = null;
    workspaceMeta.value = {
      workspaceId: 'ws-test',
      name: '測試空間',
      folders: sampleFolders.map((f) => ({ ...f })),
      docMeta: { ...sampleDocMeta },
      updatedAt: 1000,
    };
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([]);
  });

  afterEach(() => {
    render(null, container);
    container.remove();
    vi.restoreAllMocks();
    window.location.hash = '';
    token.value = null;
    currentWorkspaceId.value = '';
    currentUser.value = null;
    (globalThis as any).BroadcastChannel = origBroadcast;
    if (typeof window !== 'undefined') {
      (window as any).BroadcastChannel = origBroadcast;
    }
  });

  it('1. 自訂資料夾右鍵選單應完整呈現四大功能組，未分類則呈現精簡選單且隱藏危險與改名項', async () => {
    const callbacks = {
      onOpenInNewTab: vi.fn(),
      onCopyLink: vi.fn(),
      onMoveToFolder: vi.fn(),
      onDelete: vi.fn(),
      onOpenFolderInNewTab: vi.fn(),
      onNewDocInFolder: vi.fn(),
      onNewSubfolder: vi.fn(),
      onRenameFolder: vi.fn(),
      onOpenMoveFolderModal: vi.fn(),
      onUpdateFolderAppearance: vi.fn(),
      onToggleFolderTreeExpand: vi.fn(),
      onPublishFolder: vi.fn(),
      onExportFolder: vi.fn(),
    };

    // 自訂資料夾選單
    render(
      h(ContextMenu, {
        state: {
          visible: true,
          x: 120,
          y: 120,
          type: 'folder',
          targetId: 'folder-a',
          title: '新韻味',
        },
        folders: sampleFolders,
        ...callbacks,
      }),
      container
    );
    await waitNextTick();

    expect(container.querySelector('[data-testid="folder-ctx-open-new-tab"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="folder-ctx-new-doc"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="folder-ctx-new-subfolder"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="folder-ctx-rename"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="folder-ctx-move"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="folder-ctx-appearance"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="folder-ctx-expand-all"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="folder-ctx-collapse-all"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="folder-ctx-copy-link"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="folder-ctx-publish"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="folder-ctx-export"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="folder-ctx-delete"]')).not.toBeNull();

    // 未分類 (folder-root) 精簡選單
    render(
      h(ContextMenu, {
        state: {
          visible: true,
          x: 120,
          y: 120,
          type: 'folder',
          targetId: 'folder-root',
          title: '未分類',
          isRootFolder: true,
        },
        folders: sampleFolders,
        ...callbacks,
      }),
      container
    );
    await waitNextTick();

    expect(container.querySelector('[data-testid="folder-ctx-new-doc"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="folder-ctx-new-subfolder"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="folder-ctx-copy-link"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="folder-ctx-export"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="folder-ctx-rename"]')).toBeNull();
    expect(container.querySelector('[data-testid="folder-ctx-move"]')).toBeNull();
    expect(container.querySelector('[data-testid="folder-ctx-appearance"]')).toBeNull();
    expect(container.querySelector('[data-testid="folder-ctx-publish"]')).toBeNull();
    expect(container.querySelector('[data-testid="folder-ctx-delete"]')).toBeNull();
  });

  it('2. 圖示與顏色外觀切換：內聯切換至外觀面板，點擊色塊與 Emoji 即時觸發持久化', async () => {
    const onUpdateFolderAppearance = vi.fn();
    render(
      h(ContextMenu, {
        state: {
          visible: true,
          x: 100,
          y: 100,
          type: 'folder',
          targetId: 'folder-a',
          title: '新韻味',
        },
        folders: sampleFolders,
        onOpenInNewTab: vi.fn(),
        onCopyLink: vi.fn(),
        onMoveToFolder: vi.fn(),
        onDelete: vi.fn(),
        onUpdateFolderAppearance,
      }),
      container
    );
    await waitNextTick();

    (container.querySelector('[data-testid="folder-ctx-appearance"]') as HTMLElement).click();
    await waitNextTick();

    expect(container.querySelector('[data-testid="folder-appearance-back-btn"]')).not.toBeNull();
    (container.querySelector('[data-testid="folder-color-purple"]') as HTMLElement).click();
    expect(onUpdateFolderAppearance).toHaveBeenCalledWith('folder-a', { color: '#8b5cf6' });

    (container.querySelector('[data-testid="folder-icon-🚀"]') as HTMLElement).click();
    expect(onUpdateFolderAppearance).toHaveBeenCalledWith('folder-a', { icon: '🚀' });
  });

  it('3. 側邊欄原地重新命名：支援 IME 組字保護、Escape 防誤存與 Enter 提交同步', async () => {
    const onRenameFolder = vi.fn();
    const peerChannel = new MockBroadcastChannel(WORKSPACE_SYNC_CHANNEL_NAME);
    const peerEvents: any[] = [];
    peerChannel.onmessage = (ev) => peerEvents.push(ev.data);

    const updateSpy = vi.spyOn(ApiService, 'updateFolder').mockResolvedValue({
      id: 'folder-a',
      name: '新韻味旗艦版',
      parentId: '',
      order: 1,
      color: '#10b981',
    });

    const mountSidebar = () =>
      render(
        h(Sidebar, {
          folders: workspaceMeta.value?.folders || [],
          docMeta: workspaceMeta.value?.docMeta || {},
          currentWorkspaceId: 'ws-test',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onCreateFolder: vi.fn(),
          onDeleteFolder: vi.fn(),
          onRenameFolder: async (id, nextName) => {
            onRenameFolder(id, nextName);
            const res = await ApiService.updateFolder('ws-test', id, { name: nextName });
            applyLocalFolderUpdate(res, 'ws-test');
          },
        }),
        container
      );

    mountSidebar();
    await waitNextTick();

    // 觸發原地重命名
    editingFolderId.value = 'folder-a';
    mountSidebar();
    await waitNextTick();

    const inputEl = container.querySelector('[data-testid="folder-rename-input-folder-a"]') as HTMLInputElement;
    expect(inputEl).not.toBeNull();
    // 編輯期間關閉拖曳防止文字反白觸發拖放
    const rowEl = inputEl.closest('.nraft-sidebar__folder-row') as HTMLElement;
    expect(rowEl.getAttribute('draggable')).toBe('false');

    // 1. IME 組字期間按 Enter 不得誤送出
    inputEl.value = 'xin';
    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    inputEl.dispatchEvent(new Event('compositionstart', { bubbles: true }));
    inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await waitNextTick();
    expect(onRenameFolder).not.toHaveBeenCalled();

    // 2. 組字結束後按 Escape 取消，且隨後即使觸發 blur 也不得提交
    inputEl.dispatchEvent(new Event('compositionend', { bubbles: true }));
    inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    inputEl.dispatchEvent(new Event('blur', { bubbles: true }));
    await waitNextTick();
    expect(onRenameFolder).not.toHaveBeenCalled();
    expect(editingFolderId.value).toBeNull();

    // 3. 再次進入編輯並正常 Enter 提交
    editingFolderId.value = 'folder-a';
    mountSidebar();
    await waitNextTick();

    const inputEl2 = container.querySelector('[data-testid="folder-rename-input-folder-a"]') as HTMLInputElement;
    inputEl2.value = '新韻味旗艦版';
    inputEl2.dispatchEvent(new Event('input', { bubbles: true }));
    inputEl2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await waitNextTick();
    await waitNextTick();

    expect(onRenameFolder).toHaveBeenCalledWith('folder-a', '新韻味旗艦版');
    expect(updateSpy).toHaveBeenCalledWith('ws-test', 'folder-a', { name: '新韻味旗艦版' });
    expect(workspaceMeta.value?.folders.find((f) => f.id === 'folder-a')?.name).toBe('新韻味旗艦版');
    expect(peerEvents.some((e) => e.type === 'FOLDER_UPDATED' && e.folder?.name === '新韻味旗艦版')).toBe(true);
    peerChannel.close();
  });

  it('4. 原地新增子資料夾：觸發後自動展開目標父資料夾並建立於該父層下', async () => {
    const onCreateFolder = vi.fn();
    const mountSidebar = () =>
      render(
        h(Sidebar, {
          folders: sampleFolders,
          docMeta: sampleDocMeta,
          currentWorkspaceId: 'ws-test',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onCreateFolder,
          onDeleteFolder: vi.fn(),
        }),
        container
      );

    mountSidebar();
    await waitNextTick();

    creatingSubfolderParentId.value = 'folder-a';
    mountSidebar();
    await waitNextTick();

    const subInput = container.querySelector('[data-testid="subfolder-create-input-folder-a"]') as HTMLInputElement;
    expect(subInput).not.toBeNull();
    subInput.value = '新子分類';
    subInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    subInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await waitNextTick();

    expect(onCreateFolder).toHaveBeenCalledWith('新子分類', 'folder-a');
    expect(creatingSubfolderParentId.value).toBeNull();
  });

  it('4.5. App 整合：右鍵複製資料夾連結應產生 #folder= URL，hashchange 應跳轉至該資料夾，且 folderTreeExpandCommand 展開整棵子樹', async () => {
    const clipboardSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardSpy },
    });

    // 1. 驗證 Sidebar 接到 folderTreeExpandCommand 展開 folder-a 整棵子樹 (a -> b -> c)
    const mountSidebar = () =>
      render(
        h(Sidebar, {
          folders: sampleFolders,
          docMeta: sampleDocMeta,
          currentWorkspaceId: 'ws-test',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onCreateFolder: vi.fn(),
          onDeleteFolder: vi.fn(),
        }),
        container
      );

    mountSidebar();
    await waitNextTick();
    expect(container.querySelector('[data-folder-id="folder-c"]')).toBeNull();

    folderTreeExpandCommand.value = { folderId: 'folder-a', expand: true, seq: 1 };
    mountSidebar();
    await waitNextTick();
    expect(container.querySelector('[data-folder-id="folder-b"]')).not.toBeNull();
    expect(container.querySelector('[data-folder-id="folder-c"]')).not.toBeNull();

    folderTreeExpandCommand.value = { folderId: 'folder-a', expand: false, seq: 2 };
    mountSidebar();
    await waitNextTick();
    expect(container.querySelector('[data-folder-id="folder-c"]')).toBeNull();
    render(null, container);

    // 2. 驗證 App 真實整合下右鍵複製連結產生 #folder=folder-a 與 hashchange 跳轉
    breakpoint.value = 'desktop';
    token.value = 'test-token';
    currentWorkspaceId.value = 'ws-test';
    currentUser.value = { id: 'u1', email: 'test@example.com', displayName: 'Test', workspaces: ['ws-test'] } as any;
    vi.spyOn(ApiService, 'getMeta').mockResolvedValue(workspaceMeta.value as any);
    vi.spyOn(ApiService, 'getRecentDocs').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getGraph').mockResolvedValue({ nodes: [], links: [], backlinks: {} });
    vi.spyOn(ApiService, 'getMindmap').mockResolvedValue({ id: 'root', name: 'root', type: 'folder', children: [] });
    vi.spyOn(LocalDocStore, 'pruneRemovedWorkspaceDocs').mockResolvedValue(0);
    vi.spyOn(LocalDocStore, 'putBatch').mockResolvedValue(undefined);

    render(h(App, {}), container);
    await waitNextTick();
    await waitNextTick();

    const folderRow = container.querySelector('[data-folder-id="folder-a"] .nraft-sidebar__folder-row') as HTMLElement;
    expect(folderRow).not.toBeNull();
    folderRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 160 }));
    await waitNextTick();

    const copyBtn = container.querySelector('[data-testid="folder-ctx-copy-link"]') as HTMLElement;
    expect(copyBtn).not.toBeNull();
    copyBtn.click();
    await waitNextTick();

    expect(clipboardSpy).toHaveBeenCalledWith(expect.stringContaining('/#folder=folder-a'));
    expect(clipboardSpy).not.toHaveBeenCalledWith(expect.stringContaining('#doc=folder-a'));

    // 觸發 hashchange 到 #folder=folder-d
    activeFolderId.value = 'all';
    window.location.hash = '#folder=folder-d';
    window.dispatchEvent(new Event('hashchange'));
    await waitNextTick();
    expect(activeView.value).toBe('explorer');
    expect(activeFolderId.value).toBe('folder-d');
  });

  it('5. MoveFolderModal 循環依賴防呆：禁用自身與所有子孫資料夾，僅允許合法目標父層', async () => {
    const onConfirmMove = vi.fn();
    render(
      h(MoveFolderModal, {
        isOpen: true,
        folder: sampleFolders[0], // folder-a (子孫: folder-b, folder-c)
        folders: sampleFolders,
        onClose: vi.fn(),
        onConfirmMove,
      }),
      container
    );
    await waitNextTick();

    const selfItem = container.querySelector('[data-testid="move-folder-target-folder-a"]') as HTMLElement;
    const childItem = container.querySelector('[data-testid="move-folder-target-folder-b"]') as HTMLElement;
    const grandChildItem = container.querySelector('[data-testid="move-folder-target-folder-c"]') as HTMLElement;
    const validTarget = container.querySelector('[data-testid="move-folder-target-folder-d"]') as HTMLElement;

    expect(selfItem.getAttribute('aria-disabled')).toBe('true');
    expect(childItem.getAttribute('aria-disabled')).toBe('true');
    expect(grandChildItem.getAttribute('aria-disabled')).toBe('true');
    expect(validTarget.getAttribute('aria-disabled')).toBeNull();

    // 點擊禁用子孫應無效
    grandChildItem.click();
    await waitNextTick();
    expect(grandChildItem.classList.contains('nui-move-folder-item--selected')).toBe(false);

    // 點擊合法目標並確認
    validTarget.click();
    await waitNextTick();
    expect(validTarget.classList.contains('nui-move-folder-item--selected')).toBe(true);

    (container.querySelector('[data-testid="confirm-move-folder-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    expect(onConfirmMove).toHaveBeenCalledWith(sampleFolders[0], 'folder-d');
  });

  it('6. DeleteFolderConfirmModal 影響統計與雙模式確認（含連同文件移至垃圾桶同步）', async () => {
    const deleteDocSpy = vi.spyOn(LocalDocStore, 'deleteDoc').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'getAllDocs').mockResolvedValue([]);

    const onConfirmDelete = vi.fn(async (folderId: string, mode: 'move_to_root' | 'trash_docs') => {
      await applyLocalFolderDelete(folderId, 'ws-test', true, {
        mode,
        deletedFolderIds: ['folder-a', 'folder-b', 'folder-c'],
        trashedDocIds: ['doc-1', 'doc-2', 'doc-sub'],
      });
    });

    render(
      h(DeleteFolderConfirmModal, {
        isOpen: true,
        folder: sampleFolders[0], // folder-a (2個子孫資料夾: b, c; 2篇頂層文件: doc-1, doc-2)
        folders: sampleFolders,
        docMeta: sampleDocMeta,
        onClose: vi.fn(),
        onConfirmDelete,
      }),
      container
    );
    await waitNextTick();

    const summaryEl = container.querySelector('.nui-delete-folder-summary') as HTMLElement;
    expect(summaryEl.textContent).toContain('2 個子資料夾');
    expect(summaryEl.textContent).toContain('2 篇文件');

    // 切換為連同內部文件移至垃圾桶
    (container.querySelector('[data-testid="delete-folder-option-trash-docs"]') as HTMLElement).click();
    await waitNextTick();

    (container.querySelector('[data-testid="confirm-delete-folder-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    await waitNextTick();

    expect(onConfirmDelete).toHaveBeenCalledWith('folder-a', 'trash_docs');
    expect(workspaceMeta.value?.folders.map((f) => f.id)).toEqual(['folder-d']);
    expect((workspaceMeta.value?.docMeta['doc-1']?.deletedAt || 0) > 0).toBe(true);
    expect((workspaceMeta.value?.docMeta['doc-2']?.deletedAt || 0) > 0).toBe(true);
    expect(deleteDocSpy).toHaveBeenCalledWith('doc-1');
    expect(deleteDocSpy).toHaveBeenCalledWith('doc-2');
    expect(deleteDocSpy).toHaveBeenCalledWith('doc-sub');
  });
});
