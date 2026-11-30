import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import '../test_helpers';
import { ContextMenu } from '../../src/components/Common/ContextMenu';
import { Sidebar } from '../../src/components/Layout/Sidebar';
import { FileExplorer } from '../../src/components/Explorer/FileExplorer';
import { CalendarView } from '../../src/components/Calendar/CalendarView';
import { WorkspaceSettings } from '../../src/components/Settings/WorkspaceSettings';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import {
  activeView,
  activeFolderId,
  openTabs,
  activeTabId,
  appAccentColor,
  contextMenuState,
  starredDocsMap,
  syncStarredDocsFromStorage,
  toggleStarredDoc,
  toastMessage,
  breakpoint,
} from '../../src/state/ui';
import { workspaceMeta } from '../../src/state/docs';
import { currentWorkspaceId } from '../../src/state/auth';
import { Folder, DocSummary, Document } from '../../src/types';

describe('Restored Features Parity Suite (被刪除／斷線功能恢復驗證)', () => {
  let container: HTMLDivElement;

  const mockFolders: Folder[] = [
    { id: 'folder-product', name: '產品規劃', color: '#2080f0', icon: 'folder', order: 0 },
    { id: 'folder-eng', name: '工程文件', color: '#10b981', icon: 'folder', order: 1 },
  ];

  const createMockDocMeta = (): Record<string, DocSummary> => ({
    'doc-r-1': {
      id: 'doc-r-1',
      title: '架構藍圖文件',
      folderId: 'folder-product',
      tags: ['architecture'],
      createdAt: Date.now() - 86400000,
      updatedAt: Date.now() - 3600000,
      isTask: false,
      order: 0,
    },
    'doc-r-2': {
      id: 'doc-r-2',
      title: '未分類測試隨筆',
      folderId: '',
      tags: ['draft'],
      createdAt: Date.now() - 7200000,
      updatedAt: Date.now() - 1800000,
      isTask: false,
      order: 1,
    },
    'doc-daily-1': {
      id: 'doc-daily-1',
      title: '2026-11-14 每日工作筆記',
      folderId: '',
      tags: ['daily'],
      createdAt: Date.now() - 3600000,
      updatedAt: Date.now() - 600000,
      isTask: false,
      order: 2,
    },
    'doc-task-cal': {
      id: 'doc-task-cal',
      title: '上線前全站檢查清單',
      folderId: '',
      createdAt: Date.now() - 3600000,
      updatedAt: Date.now() - 500000,
      isTask: true,
      taskChecked: false,
      taskSchedule: '今天',
      order: 3,
    },
  });

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    localStorage.clear();
    breakpoint.value = 'desktop';
    currentWorkspaceId.value = 'ws-test-restore';
    activeView.value = 'explorer';
    activeFolderId.value = 'all';
    contextMenuState.value = null;
    toastMessage.value = null;
    openTabs.value = [{ id: 'tab-all', title: '所有文件', type: 'all', closable: false }];
    activeTabId.value = 'tab-all';
    appAccentColor.value = '#2080f0';
    syncStarredDocsFromStorage();

    workspaceMeta.value = {
      workspaceId: 'ws-test-restore',
      name: '恢復驗證工作區',
      folders: mockFolders,
      docMeta: createMockDocMeta(),
    } as any;

    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([
      { id: 'ws-test-restore', name: '恢復驗證工作區', type: 'personal', role: 'owner', memberCount: 1 } as any,
    ]);
    vi.spyOn(ApiService, 'getDoc').mockImplementation(async (_wsId: string, docId: string) => {
      const m = workspaceMeta.value?.docMeta?.[docId];
      return {
        document: {
          id: docId,
          workspaceId: 'ws-test-restore',
          title: m?.title || '未命名頁面',
          folderId: m?.folderId || '',
          blocks: [{ id: 'b-1', type: 'text', content: `內容預覽 ${docId}` }],
          updatedAt: Date.now(),
          createdAt: Date.now(),
        } as Document,
      };
    });
    vi.spyOn(ApiService, 'saveDoc').mockImplementation(async (_wsId: string, doc: Document) => doc);
    vi.spyOn(ApiService, 'moveDoc').mockImplementation(
      async (_wsId: string, docId: string, targetWsId: string, targetFolderId: string) => {
        const m = workspaceMeta.value?.docMeta?.[docId];
        return {
          success: true,
          targetWorkspaceId: targetWsId,
          targetFolderId,
          movedSubDocIds: [],
          document: {
            id: docId,
            workspaceId: targetWsId,
            title: m?.title || '未命名頁面',
            folderId: targetFolderId,
            blocks: [{ id: 'b-1', type: 'text', content: `內容預覽 ${docId}` }],
            updatedAt: Date.now(),
            createdAt: Date.now(),
          } as Document,
        };
      }
    );
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(null);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
  });

  afterEach(() => {
    render(null, container);
    container.remove();
    vi.restoreAllMocks();
  });

  it('TC-RESTORE-01: ContextMenu 收藏接線與卡片星標按鈕可雙向即時同步 Sidebar 收藏清單', async () => {
    const onToggleFavorite = vi.fn((st) => {
      toggleStarredDoc(st.targetId);
    });

    await act(async () => {
      render(
        h('div', {}, [
          h(Sidebar, {
            folders: mockFolders,
            docMeta: workspaceMeta.value!.docMeta,
            currentWorkspaceId: 'ws-test-restore',
            onSelectDoc: vi.fn(),
            onNewDoc: vi.fn(),
            onCreateFolder: vi.fn(),
            onDeleteFolder: vi.fn(),
          }),
          h(ContextMenu, {
            state: {
              visible: true,
              x: 100,
              y: 120,
              type: 'doc',
              targetId: 'doc-r-1',
              title: '架構藍圖文件',
            },
            folders: mockFolders,
            onOpenInNewTab: vi.fn(),
            onCopyLink: vi.fn(),
            onToggleFavorite,
            onMoveToFolder: vi.fn(),
            onDelete: vi.fn(),
          }),
          h(FileExplorer, {
            folders: mockFolders,
            docMeta: workspaceMeta.value!.docMeta,
            activeFolderIdVal: 'all',
            onSelectDoc: vi.fn(),
            onNewDoc: vi.fn(),
            onSelectFolder: vi.fn(),
          }),
        ]),
        container
      );
    });

    // 1. 初始未收藏時 ContextMenu 顯示「加入收藏」
    const favMenuItem = container.querySelector('[data-testid="context-menu-toggle-favorite"]') as HTMLElement;
    expect(favMenuItem).not.toBeNull();
    expect(favMenuItem.textContent).toContain('加入收藏');

    // 2. 點擊右鍵選單加入收藏 -> 同步寫入 localStorage 並即時顯現在 Sidebar 收藏區
    await act(async () => {
      favMenuItem.click();
    });
    expect(onToggleFavorite).toHaveBeenCalledTimes(1);
    expect(starredDocsMap.value['doc-r-1']).toBe(true);
    expect(JSON.parse(localStorage.getItem('nraft_starred_docs') || '{}')['doc-r-1']).toBe(true);

    const starredRowsAfterAdd = container.querySelectorAll('.nraft-sidebar__starred-item');
    expect(Array.from(starredRowsAfterAdd).some((el) => el.textContent?.includes('架構藍圖文件'))).toBe(true);

    // 3. 再次打開右鍵選單應動態顯示「取消收藏」，且 FileExplorer 卡片星標按鈕點擊也可移除收藏
    await act(async () => {
      render(
        h('div', {}, [
          h(Sidebar, {
            folders: mockFolders,
            docMeta: workspaceMeta.value!.docMeta,
            currentWorkspaceId: 'ws-test-restore',
            onSelectDoc: vi.fn(),
            onNewDoc: vi.fn(),
            onCreateFolder: vi.fn(),
            onDeleteFolder: vi.fn(),
          }),
          h(ContextMenu, {
            state: {
              visible: true,
              x: 100,
              y: 120,
              type: 'doc',
              targetId: 'doc-r-1',
              title: '架構藍圖文件',
            },
            folders: mockFolders,
            onOpenInNewTab: vi.fn(),
            onCopyLink: vi.fn(),
            onToggleFavorite,
            onMoveToFolder: vi.fn(),
            onDelete: vi.fn(),
          }),
          h(FileExplorer, {
            folders: mockFolders,
            docMeta: workspaceMeta.value!.docMeta,
            activeFolderIdVal: 'all',
            onSelectDoc: vi.fn(),
            onNewDoc: vi.fn(),
            onSelectFolder: vi.fn(),
          }),
        ]),
        container
      );
    });
    expect(container.querySelector('[data-testid="context-menu-toggle-favorite"]')?.textContent).toContain('取消收藏');

    const cardStarBtn = container.querySelector('[data-testid="card-star-btn-doc-r-1"]') as HTMLButtonElement;
    expect(cardStarBtn).not.toBeNull();
    expect(cardStarBtn.classList.contains('is-starred')).toBe(true);

    await act(async () => {
      cardStarBtn.click();
    });
    expect(starredDocsMap.value['doc-r-1']).toBeUndefined();
    expect(Array.from(container.querySelectorAll('.nraft-sidebar__starred-item')).length).toBe(0);
  });

  it('TC-RESTORE-02: Sidebar 恢復知識圖譜／心智圖入口（不破壞 6 大導航約束）並接線桌面版與備份下載', async () => {
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-backup');
    const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    await act(async () => {
      render(
        h(Sidebar, {
          folders: mockFolders,
          docMeta: workspaceMeta.value!.docMeta,
          currentWorkspaceId: 'ws-test-restore',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onCreateFolder: vi.fn(),
          onDeleteFolder: vi.fn(),
        }),
        container
      );
    });

    // 1. 保持 5 項主導航規範（所有文件、任務、日曆、與我共享、垃圾桶，已移除我的範本）
    const navItems = Array.from(container.querySelectorAll('.nraft-sidebar__nav-item'));
    expect(navItems.length).toBe(5);
    expect(navItems.some((el) => el.textContent?.includes('我的範本'))).toBe(false);

    // 2. 點擊知識圖譜 & 心智圖視覺化入口
    const graphBtn = container.querySelector('[data-testid="sidebar-viz-graph"]') as HTMLButtonElement;
    const mindmapBtn = container.querySelector('[data-testid="sidebar-viz-mindmap"]') as HTMLButtonElement;
    expect(graphBtn).not.toBeNull();
    expect(mindmapBtn).not.toBeNull();

    await act(async () => {
      graphBtn.click();
    });
    expect(activeView.value).toBe('graph');
    expect(activeTabId.value).toBe('tab-graph');
    expect(window.location.hash).toBe('#view=graph');

    await act(async () => {
      mindmapBtn.click();
    });
    expect(activeView.value).toBe('mindmap');
    expect(activeTabId.value).toBe('tab-mindmap');
    expect(window.location.hash).toBe('#view=mindmap');

    // 3. 點擊「電腦桌面版」打開引導彈窗
    const desktopBtn = container.querySelector('[data-testid="sidebar-desktop-app-btn"]') as HTMLElement;
    await act(async () => {
      desktopBtn.click();
    });
    expect(container.querySelector('.nraft-desktop-app-modal')).not.toBeNull();

    // 4. 點擊「下載備份」透過 ApiService.getDoc 打包匯出
    const backupBtn = container.querySelector('[data-testid="sidebar-download-backup-btn"]') as HTMLElement;
    await act(async () => {
      backupBtn.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(ApiService.getDoc).toHaveBeenCalledTimes(4);
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(toastMessage.value?.text).toContain('共 4 份文件');

    createObjectUrlSpy.mockRestore();
    revokeObjectUrlSpy.mockRestore();
  });

  it('TC-RESTORE-03: FileExplorer ··· 選單補齊看板選項，切換看板渲染多欄並支援真實 API 拖放跨欄移動與錯誤保護', async () => {
    await act(async () => {
      render(
        h(FileExplorer, {
          folders: mockFolders,
          docMeta: workspaceMeta.value!.docMeta,
          activeFolderIdVal: 'all',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onSelectFolder: vi.fn(),
        }),
        container
      );
    });

    // 1. 透過 ··· 更多選單切換到 Kanban 看板視圖
    const moreBtn = container.querySelector('.nui-explorer-more-btn') as HTMLButtonElement;
    await act(async () => {
      moreBtn.click();
    });

    const kanbanMenuItem = container.querySelector('[data-testid="more-menu-view-kanban"]') as HTMLButtonElement;
    expect(kanbanMenuItem).not.toBeNull();

    await act(async () => {
      kanbanMenuItem.click();
    });

    const kanbanBoard = container.querySelector('[data-testid="nui-explorer-kanban-board"]');
    expect(kanbanBoard).not.toBeNull();

    const uncatCol = container.querySelector('[data-kanban-col="uncategorized"]');
    const productCol = container.querySelector('[data-kanban-col="folder-product"]');
    const engCol = container.querySelector('[data-kanban-col="folder-eng"]');
    expect(uncatCol?.textContent).toContain('未分類測試隨筆');
    expect(productCol?.textContent).toContain('架構藍圖文件');
    expect(engCol).not.toBeNull();

    // 2. 拖放卡片「架構藍圖文件 (doc-r-1)」到「工程文件 (folder-eng)」欄 -> 統一呼叫 ApiService.moveDoc
    const cardEl = productCol!.querySelector('.nui-kanban-card') as HTMLElement;
    await act(async () => {
      cardEl.dispatchEvent(new Event('dragstart', { bubbles: true }));
      engCol!.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }));
      engCol!.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 40));
    });

    expect(ApiService.moveDoc).toHaveBeenCalledWith('ws-test-restore', 'doc-r-1', 'ws-test-restore', 'folder-eng');
    expect(workspaceMeta.value!.docMeta['doc-r-1'].folderId).toBe('folder-eng');

    // 重新傳入更新後的 docMeta（模擬 app.tsx 父層信號更新）驗證卡片確實移至工程文件欄
    await act(async () => {
      render(
        h(FileExplorer, {
          folders: mockFolders,
          docMeta: workspaceMeta.value!.docMeta,
          activeFolderIdVal: 'all',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onSelectFolder: vi.fn(),
        }),
        container
      );
    });
    const engColAfterMove = container.querySelector('[data-kanban-col="folder-eng"]');
    expect(engColAfterMove?.textContent).toContain('架構藍圖文件');

    // 3. 若 API 移動失敗，不得假裝移動成功
    vi.spyOn(ApiService, 'moveDoc').mockRejectedValueOnce(new Error('HTTP 500 寫入失敗'));
    const movedCard = engColAfterMove!.querySelector('.nui-kanban-card') as HTMLElement;
    expect(movedCard).not.toBeNull();
    await act(async () => {
      movedCard.dispatchEvent(new Event('dragstart', { bubbles: true }));
      uncatCol!.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(toastMessage.value?.text).toContain('移動失敗');
    expect(workspaceMeta.value!.docMeta['doc-r-1'].folderId).toBe('folder-eng');
  });

  it('TC-RESTORE-04: CalendarView 搜尋按鈕可展開即時過濾面板並點擊跳轉開啟每日筆記或任務', async () => {
    const onSelectDoc = vi.fn();

    await act(async () => {
      render(
        h(CalendarView, {
          docMeta: workspaceMeta.value!.docMeta,
          onSelectDoc,
          onNewDoc: vi.fn(),
        }),
        container
      );
    });

    const searchBtn = container.querySelector('.nui-cal-icon-action-btn--search') as HTMLButtonElement;
    expect(searchBtn).not.toBeNull();

    await act(async () => {
      searchBtn.click();
    });

    const panel = container.querySelector('[data-testid="calendar-search-panel"]');
    expect(panel).not.toBeNull();

    const input = container.querySelector('[data-testid="calendar-search-input"]') as HTMLInputElement;
    await act(async () => {
      input.value = '檢查清單';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const items = container.querySelectorAll('.nui-cal-search-panel__item');
    expect(items.length).toBe(1);
    expect(items[0].textContent).toContain('上線前全站檢查清單');

    await act(async () => {
      (items[0] as HTMLButtonElement).click();
    });
    expect(onSelectDoc).toHaveBeenCalledWith('doc-task-cal');
  });

  it('TC-RESTORE-05: WorkspaceSettings 恢復側欄伸縮手把與經典擴展強調色；BlockEditor 恢復空白文檔範本啟動列', async () => {
    await act(async () => {
      render(
        h(WorkspaceSettings, {
          onClose: vi.fn(),
          onSaveAiSettings: vi.fn(),
        }),
        container
      );
    });

    // 桌面端側欄拖曳伸縮把手存在
    expect(container.querySelector('[data-testid="settings-sidebar-resizer"]')).not.toBeNull();

    // 切換到「外觀與聲音」分頁
    const appearanceBtn = Array.from(container.querySelectorAll('.nraft-settings-nav-item')).find((el) =>
      el.textContent?.includes('外觀')
    ) as HTMLButtonElement;
    await act(async () => {
      appearanceBtn.click();
    });

    // 維持 6 個基礎 dot 且新增 9 個擴展色與自訂顏色選取
    expect(container.querySelectorAll('.nraft-accent-dot').length).toBe(6);
    const extDots = container.querySelectorAll('.nraft-accent-ext-dot');
    expect(extDots.length).toBe(9);

    await act(async () => {
      (extDots[0] as HTMLButtonElement).click();
    });
    expect(appAccentColor.value.toUpperCase()).toBe('#007AFF');
    expect(document.documentElement.style.getPropertyValue('--accent-color').toUpperCase()).toBe('#007AFF');

    // BlockEditor 空白文檔保持純淨，不應渲染任何默認範本啟動列
    const onSave = vi.fn();
    const blankDoc: Document = {
      id: 'doc-blank-1',
      workspaceId: 'ws-test-restore',
      title: '未命名頁面',
      folderId: '',
      blocks: [{ id: 'b-empty-1', type: 'text', content: '' }],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    await act(async () => {
      render(
        h(BlockEditor, {
          document: blankDoc,
          allDocs: [],
          backlinks: [],
          onSave,
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn(),
        }),
        container
      );
    });

    expect(container.querySelector('[data-testid="empty-template-starter"]')).toBeNull();
    expect(container.textContent).not.toContain('從經典範本一鍵開始');
    expect(container.textContent).not.toContain('瀏覽更多範本');
    expect(container.querySelectorAll('.nraft-block-row').length).toBe(1);
  });
});
