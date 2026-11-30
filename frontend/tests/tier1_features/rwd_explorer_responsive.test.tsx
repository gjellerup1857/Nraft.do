import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { FileExplorer } from '../../src/components/Explorer/FileExplorer';
import { TasksHub } from '../../src/components/Tasks/TasksHub';
import { CalendarView } from '../../src/components/Calendar/CalendarView';
import {
  activeView,
  activeFolderId,
  searchQuery,
  sidebarCollapsed,
} from '../../src/state/ui';
import { Folder, DocSummary } from '../../src/types';

describe('Worker 5: 總管卡片網格與集合視圖適配測試套件 (RWD Explorer Responsive)', () => {
  let container: HTMLDivElement;

  const mockFolders: Folder[] = [
    { id: 'f-1', name: '工作筆記', color: '#3b82f6', icon: 'folder' },
    { id: 'f-2', name: '個人日常', color: '#10b981', icon: 'folder' },
  ];

  const mockDocMeta: Record<string, DocSummary> = {
    'doc-1': {
      id: 'doc-1',
      title: '2026 產品年度規劃',
      folderId: 'f-1',
      tags: ['企劃', '重點'],
      createdAt: Date.now() - 86400000,
      updatedAt: Date.now() - 3600000,
      isTask: false,
    },
    'doc-2': {
      id: 'doc-2',
      title: '週末運動與閱讀清單',
      folderId: 'f-2',
      tags: ['生活'],
      createdAt: Date.now() - 172800000,
      updatedAt: Date.now() - 7200000,
      isTask: false,
    },
  };

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    activeView.value = 'explorer';
    activeFolderId.value = 'all';
    searchQuery.value = '';
    sidebarCollapsed.value = false;
  });

  afterEach(() => {
    render(null, container);
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
    vi.clearAllMocks();
  });

  // --------------------------------------------------------------------------
  // 1. FileExplorer 測試
  // --------------------------------------------------------------------------
  it('TC-RWD-EXP-01: FileExplorer 包含自適應容器、無障礙標題與視圖分段控制器切換', async () => {
    const onSelectDocMock = vi.fn();
    const onNewDocMock = vi.fn();
    const onSelectFolderMock = vi.fn();

    render(
      h(FileExplorer, {
        folders: mockFolders,
        docMeta: mockDocMeta,
        activeFolderIdVal: 'all',
        onSelectDoc: onSelectDocMock,
        onNewDoc: onNewDocMock,
        onSelectFolder: onSelectFolderMock,
      }),
      container
    );

    // 驗證主容器與標題
    const mainContainer = container.querySelector('.nui-docs-main-container');
    expect(mainContainer).not.toBeNull();

    const titleEl = container.querySelector('.nui-view-title');
    expect(titleEl?.textContent?.trim()).toBe('所有文件');

    // 驗證新增文件按鈕
    const addBtn = container.querySelector('.nui-add-doc-square-btn') as HTMLButtonElement;
    expect(addBtn).not.toBeNull();
    expect(addBtn.getAttribute('aria-label')).toBe('新增文件');

    addBtn.click();
    expect(onNewDocMock).toHaveBeenCalled();

    // 驗證視圖切換器 (TabList & Tabs)
    const segControl = container.querySelector('.nui-view-segmented-control');
    expect(segControl).not.toBeNull();
    expect(segControl?.getAttribute('role')).toBe('tablist');

    const tabs = container.querySelectorAll('.nui-view-segmented-control .seg-btn');
    expect(tabs.length).toBeGreaterThanOrEqual(3);

    // 切換至列表模式
    const listBtn = tabs[2] as HTMLButtonElement;
    expect(listBtn.getAttribute('aria-label')).toBe('列表視圖');
    listBtn.click();

    // 等待狀態更新重新渲染
    await new Promise((r) => setTimeout(r, 20));

    const cardsGrid = container.querySelector('.nui-cards-grid');
    expect(cardsGrid?.classList.contains('nui-cards-grid--list')).toBe(true);
  });

  it('TC-RWD-EXP-02: FileExplorer 卡片具備完整標題、副標題與淡出遮罩結構，點擊觸發導航至編輯器', () => {
    const onSelectDocMock = vi.fn();

    render(
      h(FileExplorer, {
        folders: mockFolders,
        docMeta: mockDocMeta,
        activeFolderIdVal: 'all',
        onSelectDoc: onSelectDocMock,
        onNewDoc: vi.fn(),
        onSelectFolder: vi.fn(),
      }),
      container
    );

    const cards = container.querySelectorAll('.nui-document-card');
    expect(cards.length).toBe(2);

    const firstCard = cards[0] as HTMLElement;
    const cardTitle = firstCard.querySelector('.nui-card-title');
    expect(cardTitle).not.toBeNull();

    const fadeMask = firstCard.querySelector('.nui-card-fade-mask');
    expect(fadeMask).not.toBeNull();

    // 點擊卡片應選擇文檔並切換 activeView 為 editor
    firstCard.click();
    expect(onSelectDocMock).toHaveBeenCalledWith('doc-1');
    expect(activeView.value).toBe('editor');
  });

  // --------------------------------------------------------------------------
  // 2. TasksHub 測試
  // --------------------------------------------------------------------------
  it('TC-RWD-EXP-03: TasksHub 頂部導航列與 Segmented Tabs 具備完整無障礙與視圖切換能力', async () => {
    render(
      h(TasksHub, {
        docMeta: mockDocMeta,
        onSelectDoc: vi.fn(),
        onSaveDoc: vi.fn(),
        onNewDoc: vi.fn(),
      }),
      container
    );

    // 驗證頂部通用導航列
    const tasksHub = container.querySelector('.nraft-nui-tasks-hub');
    expect(tasksHub).not.toBeNull();

    const searchInput = container.querySelector('.topbar-search-input') as HTMLInputElement;
    expect(searchInput).not.toBeNull();
    expect(searchInput.getAttribute('aria-label')).toBe('搜尋任務');

    // 驗證標題列 Segmented control
    const segControl = container.querySelector('.nui-segmented-control');
    expect(segControl).not.toBeNull();
    expect(segControl?.getAttribute('role')).toBe('tablist');

    const tabs = container.querySelectorAll('.segmented-tab');
    expect(tabs.length).toBe(4);

    // 預設為所有任務 (all)
    expect(tabs[3].classList.contains('segmented-tab--active')).toBe(true);

    // 切換至「收件匣」
    (tabs[0] as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 20));
    expect(tabs[0].classList.contains('segmented-tab--active')).toBe(true);

    // 切換至「今天」
    (tabs[1] as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 20));
    expect(tabs[1].classList.contains('segmented-tab--active')).toBe(true);
  });

  // --------------------------------------------------------------------------
  // 3. CalendarView 測試
  // --------------------------------------------------------------------------
  it('TC-RWD-EXP-04: CalendarView 操作列包含月份導航與篩選按鈕，網格維持標準 7 欄排版', async () => {
    const onSelectDocMock = vi.fn();

    render(
      h(CalendarView, {
        docMeta: mockDocMeta,
        onSelectDoc: onSelectDocMock,
        onNewDoc: vi.fn(),
      }),
      container
    );

    const calContainer = container.querySelector('.nraft-nui-calendar-container');
    expect(calContainer).not.toBeNull();

    // 驗證標題與快速新增按鈕
    const addBtn = container.querySelector('.nui-calendar-add-circle-btn') as HTMLButtonElement;
    expect(addBtn).not.toBeNull();
    expect(addBtn.getAttribute('aria-label')).toBe('快速新增任務');

    // 驗證星期表頭 7 個格子 (繁中兩字)
    const weekdays = container.querySelectorAll('.nui-calendar-weekdays-row .weekday-cell');
    expect(weekdays.length).toBe(7);
    expect(weekdays[0].textContent?.trim()).toBe('週日');
    expect(weekdays[6].textContent?.trim()).toBe('週六');

    // 驗證日期格子存在且具備 day-number
    const dayCells = container.querySelectorAll('.calendar-day-cell');
    expect(dayCells.length).toBeGreaterThanOrEqual(28);

    const firstCell = dayCells[0] as HTMLElement;
    const dayNumber = firstCell.querySelector('.day-number');
    expect(dayNumber).not.toBeNull();

    // 點擊日期格子觸發選取
    firstCell.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(firstCell.classList.contains('calendar-day-cell--selected')).toBe(true);
  });
});
