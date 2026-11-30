import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import '../test_helpers';
import { Sidebar } from '../../src/components/Layout/Sidebar';
import { TabBar } from '../../src/components/Layout/TabBar';
import { WorkspaceSettings } from '../../src/components/Settings/WorkspaceSettings';
import { FileExplorer } from '../../src/components/Explorer/FileExplorer';
import { InspectorPanel } from '../../src/components/Editor/InspectorPanel';
import { TasksHub } from '../../src/components/Tasks/TasksHub';
import { CalendarView } from '../../src/components/Calendar/CalendarView';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import {
  activeView,
  activeFolderId,
  searchQuery,
  sidebarCollapsed,
  appTheme,
  appAccentColor,
  DEFAULT_INSPECTOR_WIDTH,
  DEFAULT_LEFT_SIDEBAR_WIDTH,
} from '../../src/state/ui';
import { workspaceMeta } from '../../src/state/docs';
import { Folder, DocSummary, Document } from '../../src/types';

describe('Milestones 4, 5 & 6: Nraft Workspace Navigation, Inspector, Tasks/Calendar/Trash & Adversarial Hardening Suite', () => {
  let container: HTMLDivElement;

  const mockFolders: Folder[] = [
    { id: 'folder-product', name: '產品研發', color: '#2080f0', icon: 'folder', order: 0 },
    { id: 'folder-specs', name: '前端規格', parentId: 'folder-product', color: '#10b981', icon: 'folder', order: 1 },
  ];

  const todayStr = new Date().toISOString().split('T')[0];

  const createMockDocMeta = (): Record<string, DocSummary> => ({
    'doc-active-1': {
      id: 'doc-active-1',
      title: 'Nraft UI 架構指南',
      folderId: 'folder-product',
      tags: ['architecture', 'ui'],
      createdAt: Date.now() - 86400000,
      updatedAt: Date.now() - 3600000,
      isTask: false,
      order: 0,
    },
    'doc-active-2': {
      id: 'doc-active-2',
      title: '今日發佈檢核清單',
      folderId: '',
      tags: ['release'],
      createdAt: Date.now() - 7200000,
      updatedAt: Date.now() - 1800000,
      isTask: true,
      taskStatus: 'todo',
      taskSchedule: '今天',
      taskDate: todayStr,
      order: 1,
    },
    'doc-unfiled-1': {
      id: 'doc-unfiled-1',
      title: '未分類設計隨筆',
      folderId: 'folder-root',
      tags: ['notes'],
      createdAt: Date.now() - 5000000,
      updatedAt: Date.now() - 1200000,
      isTask: false,
      order: 2,
    },
    'doc-trashed-1': {
      id: 'doc-trashed-1',
      title: '已廢棄的舊版草稿',
      folderId: 'folder-product',
      tags: ['deprecated'],
      createdAt: Date.now() - 172800000,
      updatedAt: Date.now() - 86400000,
      deletedAt: Math.floor(Date.now() / 1000) - 600,
    },
  });

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    activeView.value = 'explorer';
    activeFolderId.value = 'all';
    searchQuery.value = '';
    sidebarCollapsed.value = false;
    workspaceMeta.value = {
      folders: [...mockFolders],
      docMeta: createMockDocMeta(),
    };
    vi.restoreAllMocks();
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(undefined as any);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined as any);
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getTrash').mockResolvedValue({ docs: [], folders: [] });
    vi.spyOn(ApiService, 'moveDoc').mockResolvedValue(undefined as any);
    vi.spyOn(ApiService, 'reorderDocs').mockResolvedValue({ ok: true });
    vi.spyOn(ApiService, 'updateFolder').mockResolvedValue(mockFolders[0]);
    vi.spyOn(ApiService, 'restoreDoc').mockResolvedValue({ status: 'restored', id: 'doc-trashed-1' });
    vi.spyOn(ApiService, 'purgeTrashDoc').mockResolvedValue({ status: 'purged', id: 'doc-trashed-1' });
    vi.spyOn(ApiService, 'searchDocs').mockResolvedValue([
      { docId: 'doc-active-1', title: 'Nraft UI 架構指南', snippet: '0.43 paper preview', matchType: 'content' },
    ]);
  });

  afterEach(() => {
    render(null, container);
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
    vi.clearAllMocks();
  });

  // ==========================================================================
  // Milestone 4: Workspace Navigation & Sidebar Parity
  // ==========================================================================
  it('M4-01: Sidebar 渲染 6 大核心導覽項目、垃圾桶計數徽章、資料夾文檔數徽章與可折疊子文檔樹', async () => {
    const onSelectFolderMock = vi.fn();

    await act(async () => {
      render(
        h(Sidebar, {
          folders: workspaceMeta.value.folders,
          docMeta: workspaceMeta.value.docMeta,
          currentDocId: 'doc-active-1',
          currentWorkspaceId: 'ws-test',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onCreateFolder: vi.fn(),
          onDeleteFolder: vi.fn(),
          onSelectFolder: onSelectFolderMock,
        }),
        container
      );
    });

    expect(DEFAULT_LEFT_SIDEBAR_WIDTH).toBe(280);

    // 驗證核心導覽區包含 5 大項目：所有文件、任務、日曆、與我共享、垃圾桶（已移除「我的範本」）
    const navItems = Array.from(container.querySelectorAll('.nraft-sidebar__nav-item')) as HTMLElement[];
    expect(navItems.length).toBe(5);
    const templatesNav = navItems.find((el) => el.textContent?.includes('我的範本'));
    const trashNav = navItems.find((el) => el.textContent?.includes('垃圾桶'))!;
    expect(templatesNav).toBeUndefined();
    expect(trashNav).toBeDefined();

    // 驗證垃圾桶徽章僅統計 deletedAt > 0 的文檔 (共 1 篇)
    const trashBadge = trashNav.querySelector('.trash-count-badge');
    expect(trashBadge).not.toBeNull();
    expect(trashBadge?.textContent?.trim()).toBe('1');

    // 點擊「垃圾桶」應切換至 trash 視圖
    await act(async () => {
      trashNav.click();
    });
    expect(activeFolderId.value).toBe('trash');
    expect(onSelectFolderMock).toHaveBeenCalledWith('trash');

    // 驗證資料夾文檔數量徽章（排除軟刪除文檔後，產品研發應為 1，未分類應為 1）
    const folderRows = Array.from(container.querySelectorAll('.nraft-sidebar__folder-row')) as HTMLElement[];
    const productFolderRow = folderRows.find((r) => r.textContent?.includes('產品研發'))!;
    expect(productFolderRow).toBeDefined();
    const productFolderCount = productFolderRow.querySelector('.folder-doc-count');
    expect(productFolderCount?.textContent?.trim()).toBe('1');

    // 驗證未分類資料夾預設展開子文檔，點擊箭頭可收合
    expect(container.querySelectorAll('.nraft-sidebar__folder-children').length).toBe(1);
    const unfiledRow = folderRows.find((r) => r.textContent?.includes('未分類'))!;
    const expandChevron = unfiledRow.querySelector('.folder-expand-chevron') as HTMLElement;
    expect(expandChevron).not.toBeNull();
    await act(async () => {
      expandChevron.click();
    });
    expect(container.querySelectorAll('.nraft-sidebar__folder-children').length).toBe(0);
  });

  it('M4-02: Sidebar 支援 HTML5 拖曳文檔與資料夾重新排序及跨資料夾移動', async () => {
    await act(async () => {
      render(
        h(Sidebar, {
          folders: workspaceMeta.value.folders,
          docMeta: workspaceMeta.value.docMeta,
          currentWorkspaceId: 'ws-test',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onCreateFolder: vi.fn(),
          onDeleteFolder: vi.fn(),
        }),
        container
      );
    });

    const folderRows = Array.from(container.querySelectorAll('.nraft-sidebar__folder-row')) as HTMLElement[];
    const productFolderRow = folderRows.find((r) => r.textContent?.includes('產品研發'))!;
    expect(productFolderRow).toBeDefined();
    expect(productFolderRow.getAttribute('draggable')).toBe('true');

    // 先對未分類下的 doc-unfiled-1 觸發 dragstart，再拖放到 folder-product 資料夾上
    const unfiledDocEl = container.querySelector('.nraft-sidebar__folder-children .nraft-sidebar__doc-item') as HTMLElement;
    expect(unfiledDocEl).not.toBeNull();

    await act(async () => {
      unfiledDocEl.dispatchEvent(new Event('dragstart', { bubbles: true }));
    });

    const dropEv = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(dropEv, 'dataTransfer', {
      value: {
        getData: (type: string) => (type === 'text/plain' ? 'doc:doc-unfiled-1' : ''),
      },
    });

    await act(async () => {
      productFolderRow.dispatchEvent(dropEv);
    });

    expect(workspaceMeta.value.docMeta['doc-unfiled-1'].folderId).toBe('folder-product');
    expect(ApiService.moveDoc).toHaveBeenCalledWith('ws-test', 'doc-unfiled-1', 'ws-test', 'folder-product');
  });

  it('M4-03: WorkspaceSettings 渲染雙欄設定介面並支援 3 段主題與 6 種 Nraft 強調色切換', async () => {
    await act(async () => {
      render(
        h(WorkspaceSettings, {
          onClose: vi.fn(),
          onSaveAiSettings: vi.fn(),
        }),
        container
      );
    });

    const settingsLayout = container.querySelector('.nraft-settings-layout');
    expect(settingsLayout).not.toBeNull();

    // 切換至「外觀與聲音」分頁
    const navItems = Array.from(container.querySelectorAll('.nraft-settings-nav-item')) as HTMLButtonElement[];
    const appearanceBtn = navItems.find((btn) => btn.textContent?.includes('外觀'));
    expect(appearanceBtn).toBeDefined();

    await act(async () => {
      appearanceBtn!.click();
    });

    // 驗證 6 種 Nraft 強調色按鈕
    const accentBtns = Array.from(container.querySelectorAll('.nraft-accent-dot')) as HTMLButtonElement[];
    expect(accentBtns.length).toBe(6);
    const expectedHexes = ['#2080f0', '#e11d48', '#10b981', '#8b5cf6', '#f59e0b', '#71717a'];
    expect(accentBtns.map((b) => b.getAttribute('data-accent-hex'))).toEqual(expectedHexes);

    // 點擊玫瑰紅 (#e11d48)
    await act(async () => {
      accentBtns[1].click();
    });
    expect(appAccentColor.value.toLowerCase()).toBe('#e11d48');
  });

  it('M4-04: TabBar 支援 ⌘K 快捷鍵與膠囊搜尋開啟 512px Quick Open 浮動搜尋對話框', async () => {
    const onSelectDocMock = vi.fn();

    await act(async () => {
      render(
        h(TabBar, {
          onSelectTab: vi.fn(),
          onCloseTab: vi.fn(),
          onNewTab: vi.fn(),
          onSelectDoc: onSelectDocMock,
        }),
        container
      );
    });

    // 觸發 ⌘K 開啟 512px 浮動搜尋對話框
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
    });

    const quickModal = container.querySelector('.nui-quick-open-modal');
    expect(quickModal).not.toBeNull();

    // 輸入搜尋字詞驗證本地與遠端結果顯示
    const searchInput = container.querySelector('.nui-search-pill-input') as HTMLInputElement;
    expect(searchInput).not.toBeNull();
    await act(async () => {
      searchInput.value = 'Nraft';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const resultItems = container.querySelectorAll('.nui-quick-open-item');
    expect(resultItems.length).toBeGreaterThan(0);

    await act(async () => {
      (resultItems[0] as HTMLButtonElement).click();
    });
    expect(onSelectDocMock).toHaveBeenCalledWith('doc-active-1');
  });

  it('M4-05: FileExplorer 頂部 ··· 更多選單包含 6 大功能分組', async () => {
    await act(async () => {
      render(
        h(FileExplorer, {
          folders: workspaceMeta.value.folders,
          docMeta: workspaceMeta.value.docMeta,
          activeFolderIdVal: 'all',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onSelectFolder: vi.fn(),
        }),
        container
      );
    });

    const moreBtn = container.querySelector('.nui-explorer-more-btn') as HTMLButtonElement;
    expect(moreBtn).not.toBeNull();

    await act(async () => {
      moreBtn.click();
    });

    const moreMenu = container.querySelector('.nui-explorer-more-menu');
    expect(moreMenu).not.toBeNull();

    const groups = Array.from(moreMenu!.querySelectorAll('.nui-more-menu-group')).map((g) =>
      g.getAttribute('data-group')
    );
    expect(groups).toEqual([
      'view-mode',
      'sort-by',
      'display-options',
      'quick-create',
      'workspace-trash',
    ]);
    expect(moreMenu!.textContent).not.toContain('瀏覽範本庫');
  });

  // ==========================================================================
  // Milestone 5: Right Inspector Drawer & Tasks/Calendar/Trash Views
  // ==========================================================================
  it('M5-01: FileExplorer 垃圾桶視圖支援軟刪除過濾、單篇還原、永久刪除與清空垃圾桶', async () => {
    // 1. 一般「所有文件」視圖不得顯示軟刪除文檔 doc-trashed-1
    await act(async () => {
      render(
        h(FileExplorer, {
          folders: workspaceMeta.value.folders,
          docMeta: workspaceMeta.value.docMeta,
          activeFolderIdVal: 'all',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onSelectFolder: vi.fn(),
        }),
        container
      );
    });
    expect(container.textContent).toContain('Nraft UI 架構指南');
    expect(container.textContent).not.toContain('已廢棄的舊版草稿');

    // 2. 切換至「垃圾桶」視圖應顯示軟刪除文檔與還原/永久刪除/清空垃圾桶按鈕
    await act(async () => {
      render(
        h(FileExplorer, {
          folders: workspaceMeta.value.folders,
          docMeta: workspaceMeta.value.docMeta,
          activeFolderIdVal: 'trash',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onSelectFolder: vi.fn(),
        }),
        container
      );
    });

    expect(container.querySelector('.nui-view-title')?.textContent?.trim()).toBe('垃圾桶');
    expect(container.textContent).toContain('已廢棄的舊版草稿');

    const restoreBtn = container.querySelector('.nui-trash-restore-btn') as HTMLButtonElement;
    expect(restoreBtn).not.toBeNull();

    await act(async () => {
      restoreBtn.click();
    });

    expect(ApiService.restoreDoc).toHaveBeenCalledWith(expect.any(String), 'doc-trashed-1');
    expect(workspaceMeta.value.docMeta['doc-trashed-1'].deletedAt).toBe(0);
  });

  it('M5-02: InspectorPanel 具備 288px 預設寬度、Style 卡片顏色選擇器與 Info 總字元數/AI 審閱/簡報模式', async () => {
    expect(DEFAULT_INSPECTOR_WIDTH).toBe(288);

    const mockDoc: Document = {
      id: 'doc-active-1',
      title: 'Nraft 規格書',
      folderId: 'folder-product',
      tags: [],
      createdAt: Date.now() - 3600000,
      updatedAt: Date.now(),
      blocks: [
        { id: 'b-1', type: 'heading', content: '第一章：架構概覽', meta: { level: 1 } },
        { id: 'b-2', type: 'paragraph', content: '這是一段測試內文，用來驗證字元與字數統計。' },
      ],
    };

    const onApplyDocStyleMock = vi.fn();

    // 測試 Style 分頁：卡片顏色選擇器
    await act(async () => {
      render(
        h(InspectorPanel, {
          activeTab: 'style',
          onTabChange: vi.fn(),
          document: mockDoc,
          onInsertItem: vi.fn(),
          onApplyFormat: vi.fn(),
          onApplyDocStyle: onApplyDocStyleMock,
        }),
        container
      );
    });

    const inspectorAside = container.querySelector('.nui-inspector-drawer');
    expect(inspectorAside).not.toBeNull();

    const cardColorRow = container.querySelector('.nui-card-color-row');
    expect(cardColorRow).not.toBeNull();
    const expandCardColorBtn = cardColorRow!.querySelector('.setting-add-btn') as HTMLButtonElement;
    expect(expandCardColorBtn).not.toBeNull();

    await act(async () => {
      expandCardColorBtn.click();
    });

    const cardColorSwatches = container.querySelectorAll('.inline-color-swatches-grid .bg-swatch-item');
    expect(cardColorSwatches.length).toBeGreaterThan(1);

    await act(async () => {
      (cardColorSwatches[1] as HTMLElement).click();
    });
    expect(onApplyDocStyleMock).toHaveBeenCalledWith(expect.objectContaining({ docCardBg: expect.any(String) }));

    // 測試 Info 分頁：總字元數、AI 文檔審閱與簡報展示模式
    await act(async () => {
      render(
        h(InspectorPanel, {
          activeTab: 'info',
          onTabChange: vi.fn(),
          document: mockDoc,
          onInsertItem: vi.fn(),
          onApplyFormat: vi.fn(),
          onApplyDocStyle: onApplyDocStyleMock,
        }),
        container
      );
    });

    expect(container.textContent).toContain('總字元數');
    const aiReviewBtn = container.querySelector('.nui-info-ai-review-btn') as HTMLButtonElement;
    const presentBtn = container.querySelector('.nui-info-present-mode-btn') as HTMLButtonElement;
    expect(aiReviewBtn).not.toBeNull();
    expect(presentBtn).not.toBeNull();

    await act(async () => {
      aiReviewBtn.click();
    });
    const reviewResult = container.querySelector('.nui-info-ai-review-result');
    expect(reviewResult).not.toBeNull();
    expect(reviewResult?.textContent).toContain('AI 文檔審閱完成');

    // 啟動簡報展示模式並驗證全螢幕簡報覆蓋層與鍵盤導航 (ArrowRight / ArrowLeft / Escape)
    await act(async () => {
      presentBtn.click();
    });
    const presentOverlay = container.querySelector('.nui-present-mode-overlay');
    expect(presentOverlay).not.toBeNull();
    expect(presentOverlay?.textContent).toContain('Nraft 規格書');
    expect(presentOverlay?.textContent).toContain('第一章：架構概覽');

    // 按下 ArrowRight 翻至第 2 頁
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(container.querySelector('.nui-present-mode-overlay')?.textContent).toContain(
      '這是一段測試內文，用來驗證字元與字數統計。'
    );

    // 按下 Escape 關閉簡報展示模式
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('.nui-present-mode-overlay')).toBeNull();
  });

  it('M5-03: TasksHub 支援 4 分頁切換（含今日排程任務）與 3 欄 Kanban 看板拖曳狀態轉換', async () => {
    await act(async () => {
      render(
        h(TasksHub, {
          docMeta: workspaceMeta.value.docMeta,
          onSelectDoc: vi.fn(),
          onSaveDoc: vi.fn(),
        }),
        container
      );
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });

    // 點擊看板視圖切換按鈕
    const kanbanBtn = container.querySelector('.nui-kanban-toggle-btn') as HTMLButtonElement;
    expect(kanbanBtn).not.toBeNull();

    await act(async () => {
      kanbanBtn.click();
    });

    // 驗證任務已載入並顯示「今日發佈檢核清單」
    expect(container.textContent).toContain('今日發佈檢核清單');

    const kanbanBoard = container.querySelector('.nui-tasks-kanban-board');
    expect(kanbanBoard).not.toBeNull();

    const cols = kanbanBoard!.querySelectorAll('.nui-kanban-column');
    expect(cols.length).toBe(3);

    // 模擬將卡片拖放至「已完成 (done)」欄位
    const cardEl = kanbanBoard!.querySelector('.nui-kanban-card') as HTMLElement;
    const doneCol = kanbanBoard!.querySelector('[data-column="done"]') as HTMLElement;
    expect(cardEl).not.toBeNull();
    expect(doneCol).not.toBeNull();

    await act(async () => {
      cardEl.dispatchEvent(new Event('dragstart', { bubbles: true }));
    });
    await act(async () => {
      doneCol.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    });

    expect(doneCol.textContent).toContain('今日發佈檢核清單');
  });

  it('M5-04: CalendarView 支援雙欄迷你月曆選擇器與每日筆記時間軸切換', async () => {
    const onSelectDocMock = vi.fn();

    await act(async () => {
      render(
        h(CalendarView, {
          docMeta: workspaceMeta.value.docMeta,
          onSelectDoc: onSelectDocMock,
          onNewDoc: vi.fn(),
        }),
        container
      );
    });

    const timelineToggleBtn = container.querySelector('.nui-cal-timeline-toggle-btn') as HTMLButtonElement;
    expect(timelineToggleBtn).not.toBeNull();

    await act(async () => {
      timelineToggleBtn.click();
    });

    const twoColLayout = container.querySelector('.nui-calendar-two-column-layout');
    const miniPicker = container.querySelector('.nui-mini-calendar-picker');
    const timelineStream = container.querySelector('.nui-daily-notes-timeline');
    expect(twoColLayout).not.toBeNull();
    expect(miniPicker).not.toBeNull();
    expect(timelineStream).not.toBeNull();
  });

  // ==========================================================================
  // Milestone 6: Tier 5 Adversarial Hardening & Stress Scenarios
  // ==========================================================================
  it('M6-01: Adversarial XSS 防禦 — 惡意 HTML/Script 注入在搜尋對話框、側邊欄與總管卡片中均安全轉義', async () => {
    const xssPayload = '<script>window.__xssExecuted = true;</script><img src=x onerror="window.__xssExecuted=true">';
    workspaceMeta.value = {
      folders: [...mockFolders],
      docMeta: {
        ...createMockDocMeta(),
        'doc-xss': {
          id: 'doc-xss',
          title: xssPayload,
          folderId: 'folder-product',
          tags: [xssPayload],
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      },
    };

    await act(async () => {
      render(
        h(FileExplorer, {
          folders: workspaceMeta.value.folders,
          docMeta: workspaceMeta.value.docMeta,
          activeFolderIdVal: 'all',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onSelectFolder: vi.fn(),
        }),
        container
      );
    });

    // 確認未生成任何實際的 <script> 標籤或觸發腳本執行
    expect((window as any).__xssExecuted).toBeUndefined();
    expect(container.querySelectorAll('script').length).toBe(0);
    expect(container.textContent).toContain('<script>window.__xssExecuted = true;</script>');
  });

  it('M6-02: Adversarial 壓力測試 — 高頻連續切換主題、強調色與空資料邊界不崩潰', async () => {
    const emptyDocMeta: Record<string, DocSummary> = {};

    await act(async () => {
      render(
        h(TasksHub, {
          docMeta: emptyDocMeta,
          onSelectDoc: vi.fn(),
        }),
        container
      );
    });

    const themes = ['light', 'dark', 'system'] as const;
    const accents = ['blue', 'pink', 'green', 'purple', 'yellow', 'gray'] as const;
    for (let i = 0; i < 18; i++) {
      appTheme.value = themes[i % themes.length];
      appAccentColor.value = accents[i % accents.length];
    }

    expect(appTheme.value).toBe('system');
    expect(appAccentColor.value).toBe('gray');
    expect(container.querySelector('.nui-tasks-empty-card')).not.toBeNull();
  });

  it('M6-03: 邊界回歸 — 垃圾桶視圖主動呼叫 getTrash 同步、還原已刪資料夾文檔自動歸位未分類，且側欄支援環狀資料夾防禦與拖回未分類', async () => {
    // 1. 模擬後端 getTrash 回傳一篇原資料夾已被刪除的軟刪除文檔
    vi.spyOn(ApiService, 'getTrash').mockResolvedValueOnce({
      docs: [
        {
          id: 'doc-orphan-trash',
          title: '原資料夾已刪除的垃圾桶筆記',
          folderId: 'folder-deleted-999',
          tags: [],
          createdAt: Date.now() - 50000,
          updatedAt: Date.now() - 10000,
          deletedAt: Math.floor(Date.now() / 1000) - 60,
        },
      ],
      folders: [],
    });
    vi.spyOn(ApiService, 'restoreDoc').mockResolvedValueOnce({
      id: 'doc-orphan-trash',
      title: '原資料夾已刪除的垃圾桶筆記',
      folderId: '',
      tags: [],
      createdAt: Date.now() - 50000,
      updatedAt: Date.now(),
      deletedAt: 0,
      blocks: [],
    } as any);

    await act(async () => {
      render(
        h(FileExplorer, {
          folders: workspaceMeta.value.folders,
          docMeta: workspaceMeta.value.docMeta,
          activeFolderIdVal: 'trash',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onSelectFolder: vi.fn(),
        }),
        container
      );
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(ApiService.getTrash).toHaveBeenCalled();
    expect(workspaceMeta.value.docMeta['doc-orphan-trash']).toBeDefined();

    // 重新渲染以反映 workspaceMeta.value.docMeta 更新並點擊「還原」
    await act(async () => {
      render(
        h(FileExplorer, {
          folders: workspaceMeta.value.folders,
          docMeta: workspaceMeta.value.docMeta,
          activeFolderIdVal: 'trash',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onSelectFolder: vi.fn(),
        }),
        container
      );
    });

    const cards = Array.from(container.querySelectorAll('.nui-document-card'));
    const orphanCard = cards.find((c) => c.textContent?.includes('原資料夾已刪除的垃圾桶筆記'));
    expect(orphanCard).toBeDefined();

    const restoreBtn = orphanCard!.querySelector('.nui-trash-restore-btn') as HTMLButtonElement;
    await act(async () => {
      restoreBtn.click();
    });

    // 驗證還原後由於 folder-deleted-999 不存在，folderId 自動歸位為 '' (未分類)
    expect(workspaceMeta.value.docMeta['doc-orphan-trash'].deletedAt).toBe(0);
    expect(workspaceMeta.value.docMeta['doc-orphan-trash'].folderId).toBe('');

    // 2. 驗證 Sidebar 在存在多層嵌套與環狀 parentId (cycle A <-> B) 時不發生無窮遞迴，且拖放文檔回「未分類」正規化為 ''
    const cyclicFolders: Folder[] = [
      ...mockFolders,
      { id: 'folder-child', name: '子資料夾', parentId: 'folder-product', order: 3 },
      { id: 'folder-cycle-a', name: '環狀A', parentId: 'folder-cycle-b', order: 4 },
      { id: 'folder-cycle-b', name: '環狀B', parentId: 'folder-cycle-a', order: 5 },
    ];

    await act(async () => {
      render(
        h(Sidebar, {
          folders: cyclicFolders,
          docMeta: workspaceMeta.value.docMeta,
          currentWorkspaceId: 'ws-test',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onCreateFolder: vi.fn(),
          onDeleteFolder: vi.fn(),
        }),
        container
      );
    });

    expect(container.textContent).toContain('環狀A');
    expect(container.textContent).toContain('環狀B');

    // 展開「產品研發」並驗證子資料夾「前端規格」渲染，再將其中的 doc-active-1 拖回「未分類」
    const folderRows = Array.from(container.querySelectorAll('.nraft-sidebar__folder-row'));
    const productRow = folderRows.find((r) => r.textContent?.includes('產品研發'))!;
    const rootRow = folderRows.find((r) => r.textContent?.includes('未分類'))!;
    expect(productRow).toBeDefined();
    await act(async () => {
      (productRow.querySelector('.folder-expand-chevron') as HTMLElement).click();
    });

    expect(container.textContent).toContain('前端規格');
    expect(container.textContent).toContain('子資料夾');

    const docInProduct = Array.from(container.querySelectorAll('.nraft-sidebar__doc-item')).find((el) =>
      el.textContent?.includes('Nraft UI 架構指南')
    ) as HTMLElement;
    expect(docInProduct).toBeDefined();

    await act(async () => {
      docInProduct.dispatchEvent(new Event('dragstart', { bubbles: true }));
    });
    await act(async () => {
      rootRow.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    });

    expect(ApiService.moveDoc).toHaveBeenCalledWith('ws-test', 'doc-active-1', 'ws-test', '');
    expect(workspaceMeta.value.docMeta['doc-active-1'].folderId).toBe('');
  });
});
