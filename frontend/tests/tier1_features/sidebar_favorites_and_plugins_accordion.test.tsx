import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import '../test_helpers';
import { Sidebar } from '../../src/components/Layout/Sidebar';
import { ApiService } from '../../src/services/api';
import { currentWorkspaceId } from '../../src/state/auth';
import { workspaceMeta, knownSubDocIds, sharedDocsCache } from '../../src/state/docs';
import {
  activeFolderId,
  activeTag,
  activeView,
  breakpoint,
  settingsTargetMenu,
  showWorkspaceSettingsModal,
  sidebarCollapsed,
  STARRED_STORAGE_KEY,
  syncStarredDocsFromStorage,
  viewportWidth,
} from '../../src/state/ui';
import {
  customPlugins,
  installedPlugins,
  resetPluginsStateForTest,
} from '../../src/state/plugins';
import { CustomPluginManifest, DocSummary, Folder, InstalledPluginState } from '../../src/types';

const CHEVRON_UP_POINTS = '18 15 12 9 6 15';
const CHEVRON_RIGHT_POINTS = '9 18 15 12 9 6';

describe('Sidebar 收藏與插件手風琴區塊 (Accordion & Plugin Marketplace Entry)', () => {
  let container: HTMLDivElement;

  const sampleFolders: Folder[] = [
    { id: 'f-arch', name: '架構文件', parentId: '', order: 1 },
  ];

  const sampleDocMeta: Record<string, DocSummary> = {
    'doc-star-1': {
      id: 'doc-star-1',
      workspaceId: 'ws-default',
      folderId: 'f-arch',
      title: '核心架構白皮書',
      updatedAt: 1700000100000,
      order: 1,
    },
    'doc-normal-2': {
      id: 'doc-normal-2',
      workspaceId: 'ws-default',
      folderId: 'f-arch',
      title: '一般會議紀錄',
      updatedAt: 1700000200000,
      order: 2,
    },
  };

  const renderSidebar = async () => {
    await act(async () => {
      render(
        <Sidebar
          folders={sampleFolders}
          docMeta={sampleDocMeta}
          currentWorkspaceId="ws-default"
          onSelectDoc={vi.fn()}
          onNewDoc={vi.fn()}
          onCreateFolder={vi.fn()}
          onDeleteFolder={vi.fn()}
        />,
        container
      );
    });
  };

  const setStarredDocs = (starredMap: Record<string, boolean>) => {
    localStorage.setItem(STARRED_STORAGE_KEY, JSON.stringify(starredMap));
    syncStarredDocsFromStorage();
  };

  const findFoldersSection = (root: HTMLElement): HTMLElement | null => {
    const sections = Array.from(root.querySelectorAll('.nraft-sidebar__section'));
    for (const section of sections) {
      const titleEl = section.querySelector('.section-title');
      if (titleEl?.textContent?.trim() === '資料夾') {
        return section as HTMLElement;
      }
    }
    return null;
  };

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    localStorage.clear();

    viewportWidth.value = 1280;
    breakpoint.value = 'desktop';
    sidebarCollapsed.value = false;
    activeView.value = 'explorer';
    activeFolderId.value = 'all';
    activeTag.value = null;
    settingsTargetMenu.value = null;
    showWorkspaceSettingsModal.value = false;
    knownSubDocIds.value = new Set();
    sharedDocsCache.value = {};

    currentWorkspaceId.value = 'ws-default';
    workspaceMeta.value = {
      workspaceId: 'ws-default',
      name: '測試工作區',
      folders: sampleFolders,
      docMeta: sampleDocMeta,
      settings: {},
    };

    resetPluginsStateForTest();
    setStarredDocs({});

    vi.restoreAllMocks();
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([]);
    vi.spyOn(ApiService, 'saveWorkspacePlugins').mockImplementation(async (_wsId, payload) => ({
      installedPlugins: payload.installedPlugins || {},
      customPlugins: payload.customPlugins || [],
    }));
  });

  afterEach(() => {
    render(null, container);
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
    sidebarCollapsed.value = false;
    settingsTargetMenu.value = null;
    showWorkspaceSettingsModal.value = false;
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('TC-01: 收藏區塊預設展開（＾）顯示收藏項目與空提示，點擊切換收起（>）與重新展開', async () => {
    // 情境 A：有收藏文件時，預設展開並顯示項目
    setStarredDocs({ 'doc-star-1': true });
    await renderSidebar();

    const favSection = container.querySelector('[data-testid="sidebar-favorites-section"]');
    const favToggle = container.querySelector(
      '[data-testid="sidebar-favorites-toggle"]'
    ) as HTMLButtonElement;

    expect(favSection).toBeTruthy();
    expect(favToggle).toBeTruthy();
    expect(favToggle.getAttribute('aria-expanded')).toBe('true');
    expect(favToggle.getAttribute('data-chevron-state')).toBe('up');
    expect(favToggle.querySelector(`svg polyline[points="${CHEVRON_UP_POINTS}"]`)).toBeTruthy();
    expect(favToggle.querySelector(`svg polyline[points="${CHEVRON_RIGHT_POINTS}"]`)).toBeNull();

    const initialContent = container.querySelector('[data-testid="sidebar-favorites-content"]');
    expect(initialContent).toBeTruthy();
    expect(initialContent?.textContent).toContain('核心架構白皮書');
    expect(favToggle.querySelector('.nraft-sidebar__section-count')?.textContent).toBe('1');

    // 點擊收起收藏區塊
    await act(async () => {
      favToggle.click();
    });

    expect(favToggle.getAttribute('aria-expanded')).toBe('false');
    expect(favToggle.getAttribute('data-chevron-state')).toBe('right');
    expect(favToggle.querySelector(`svg polyline[points="${CHEVRON_RIGHT_POINTS}"]`)).toBeTruthy();
    expect(favToggle.querySelector(`svg polyline[points="${CHEVRON_UP_POINTS}"]`)).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-favorites-content"]')).toBeNull();

    // 再次點擊重新展開
    await act(async () => {
      favToggle.click();
    });

    expect(favToggle.getAttribute('aria-expanded')).toBe('true');
    expect(favToggle.getAttribute('data-chevron-state')).toBe('up');
    expect(favToggle.querySelector(`svg polyline[points="${CHEVRON_UP_POINTS}"]`)).toBeTruthy();
    const reopenedContent = container.querySelector('[data-testid="sidebar-favorites-content"]');
    expect(reopenedContent).toBeTruthy();
    expect(reopenedContent?.textContent).toContain('核心架構白皮書');

    // 情境 B：清空收藏後展開態應顯示空提示文字
    await act(async () => {
      setStarredDocs({});
    });

    const emptyHintContent = container.querySelector('[data-testid="sidebar-favorites-content"]');
    expect(emptyHintContent).toBeTruthy();
    expect(emptyHintContent?.textContent).toContain('收藏文件以便快速存取');
  });

  it('TC-02: 插件區塊位於「收藏」下方與「資料夾」上方，且預設關閉（>）不渲染展開內容', async () => {
    await renderSidebar();

    const favSection = container.querySelector(
      '[data-testid="sidebar-favorites-section"]'
    ) as HTMLElement;
    const pluginsSection = container.querySelector(
      '[data-testid="sidebar-plugins-section"]'
    ) as HTMLElement;
    const foldersSection = findFoldersSection(container);

    expect(favSection).toBeTruthy();
    expect(pluginsSection).toBeTruthy();
    expect(foldersSection).toBeTruthy();

    // 使用 compareDocumentPosition 驗證 DOM 嚴格順序：收藏 → 插件 → 資料夾
    const favToPlugins = favSection.compareDocumentPosition(pluginsSection);
    const pluginsToFolders = pluginsSection.compareDocumentPosition(foldersSection!);
    expect(Boolean(favToPlugins & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(Boolean(pluginsToFolders & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(favSection.nextElementSibling).toBe(pluginsSection);
    expect(pluginsSection.nextElementSibling).toBe(foldersSection);

    // 驗證預設收起狀態與向右線段箭頭
    const pluginsToggle = container.querySelector(
      '[data-testid="sidebar-plugins-toggle"]'
    ) as HTMLButtonElement;
    expect(pluginsToggle).toBeTruthy();
    expect(pluginsToggle.getAttribute('aria-expanded')).toBe('false');
    expect(pluginsToggle.getAttribute('data-chevron-state')).toBe('right');
    expect(pluginsToggle.querySelector(`svg polyline[points="${CHEVRON_RIGHT_POINTS}"]`)).toBeTruthy();
    expect(pluginsToggle.querySelector(`svg polyline[points="${CHEVRON_UP_POINTS}"]`)).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-plugins-content"]')).toBeNull();
  });

  it('TC-03: 插件區塊展開（＾）僅顯示已啟用插件（含自訂徽章），點擊插件項或市場按鈕皆開啟整合設定', async () => {
    const now = Date.now();
    const customList: CustomPluginManifest[] = [
      {
        id: 'custom-release-flow',
        name: '發版檢核自訂插件',
        version: '1.0.0',
        category: 'templates',
        icon: 'puzzle',
        description: '自訂發版檢核清單',
        slashCommand: 'release-check',
        createdAt: now,
      },
      {
        id: 'custom-disabled-draft',
        name: '已停用自訂草稿插件',
        version: '1.0.0',
        category: 'templates',
        icon: 'puzzle',
        description: '此插件處於停用狀態，不應出現在側邊欄清單',
        createdAt: now,
      },
    ];

    const installedMap: Record<string, InstalledPluginState> = {
      'word-count-reading-time': {
        pluginId: 'word-count-reading-time',
        enabled: true,
        config: { wpm: 300 },
        installedAt: now,
      },
      'focus-pomodoro': {
        pluginId: 'focus-pomodoro',
        enabled: true,
        config: { focusMinutes: 25, breakMinutes: 5 },
        installedAt: now,
      },
      'template-okr-weekly': {
        pluginId: 'template-okr-weekly',
        enabled: false,
        config: { krCount: 3 },
        installedAt: now,
      },
      'custom-release-flow': {
        pluginId: 'custom-release-flow',
        enabled: true,
        config: {},
        installedAt: now,
      },
      'custom-disabled-draft': {
        pluginId: 'custom-disabled-draft',
        enabled: false,
        config: {},
        installedAt: now,
      },
    };

    customPlugins.value = customList;
    installedPlugins.value = installedMap;

    await renderSidebar();

    const pluginsToggle = container.querySelector(
      '[data-testid="sidebar-plugins-toggle"]'
    ) as HTMLButtonElement;
    expect(pluginsToggle.querySelector('.nraft-sidebar__section-count')?.textContent).toBe('3');
    expect(container.querySelector('[data-testid="sidebar-plugins-content"]')).toBeNull();

    // 展開插件區塊
    await act(async () => {
      pluginsToggle.click();
    });

    expect(pluginsToggle.getAttribute('aria-expanded')).toBe('true');
    expect(pluginsToggle.getAttribute('data-chevron-state')).toBe('up');
    expect(pluginsToggle.querySelector(`svg polyline[points="${CHEVRON_UP_POINTS}"]`)).toBeTruthy();
    expect(pluginsToggle.querySelector(`svg polyline[points="${CHEVRON_RIGHT_POINTS}"]`)).toBeNull();

    const pluginsContent = container.querySelector('[data-testid="sidebar-plugins-content"]');
    const pluginsList = container.querySelector('[data-testid="sidebar-plugins-list"]');
    expect(pluginsContent).toBeTruthy();
    expect(pluginsList).toBeTruthy();
    expect(container.querySelector('[data-testid="sidebar-plugins-empty"]')).toBeNull();

    // 僅渲染已啟用插件，不渲染已停用插件
    const wordCountItem = container.querySelector(
      '[data-testid="sidebar-plugin-item-word-count-reading-time"]'
    ) as HTMLButtonElement;
    const pomoItem = container.querySelector(
      '[data-testid="sidebar-plugin-item-focus-pomodoro"]'
    ) as HTMLButtonElement;
    const customActiveItem = container.querySelector(
      '[data-testid="sidebar-plugin-item-custom-release-flow"]'
    ) as HTMLButtonElement;

    expect(wordCountItem).toBeTruthy();
    expect(wordCountItem.textContent).toContain('字數與閱讀時間統計列');
    expect(wordCountItem.querySelector('.nraft-sidebar__plugin-badge')).toBeNull();

    expect(pomoItem).toBeTruthy();
    expect(pomoItem.textContent).toContain('專注番茄鐘計時器');

    expect(customActiveItem).toBeTruthy();
    expect(customActiveItem.textContent).toContain('發版檢核自訂插件');
    expect(customActiveItem.querySelector('.nraft-sidebar__plugin-badge')?.textContent).toBe('自訂');

    expect(container.querySelector('[data-testid="sidebar-plugin-item-template-okr-weekly"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-plugin-item-custom-disabled-draft"]')).toBeNull();

    // 點擊任一已啟用插件項應開啟整合與插件市場設定
    settingsTargetMenu.value = null;
    showWorkspaceSettingsModal.value = false;
    await act(async () => {
      pomoItem.click();
    });
    expect(settingsTargetMenu.value).toBe('integrations');
    expect(showWorkspaceSettingsModal.value).toBe(true);

    // 點擊插件標題右側市場管理按鈕亦開啟整合與插件市場設定
    settingsTargetMenu.value = 'general';
    showWorkspaceSettingsModal.value = false;
    const manageBtn = container.querySelector(
      '[data-testid="sidebar-plugins-manage-btn"]'
    ) as HTMLButtonElement;
    expect(manageBtn).toBeTruthy();
    await act(async () => {
      manageBtn.click();
    });
    expect(settingsTargetMenu.value).toBe('integrations');
    expect(showWorkspaceSettingsModal.value).toBe(true);

    // 再次點擊切換按鈕可收起回預設摺疊態
    await act(async () => {
      pluginsToggle.click();
    });
    expect(pluginsToggle.getAttribute('aria-expanded')).toBe('false');
    expect(pluginsToggle.getAttribute('data-chevron-state')).toBe('right');
    expect(container.querySelector('[data-testid="sidebar-plugins-content"]')).toBeNull();
  });

  it('TC-04: 無已啟用插件時展開顯示空狀態，點擊空狀態按鈕可開啟插件市場設定', async () => {
    installedPlugins.value = {};
    customPlugins.value = [];

    await renderSidebar();

    const pluginsToggle = container.querySelector(
      '[data-testid="sidebar-plugins-toggle"]'
    ) as HTMLButtonElement;
    expect(pluginsToggle.querySelector('.nraft-sidebar__section-count')).toBeNull();

    await act(async () => {
      pluginsToggle.click();
    });

    const emptyBox = container.querySelector('[data-testid="sidebar-plugins-empty"]');
    expect(emptyBox).toBeTruthy();
    expect(emptyBox?.textContent).toContain('尚未啟用插件');
    expect(container.querySelector('[data-testid="sidebar-plugins-list"]')).toBeNull();

    const emptyMarketplaceBtn = container.querySelector(
      '[data-testid="sidebar-plugins-empty-marketplace-btn"]'
    ) as HTMLButtonElement;
    expect(emptyMarketplaceBtn).toBeTruthy();

    settingsTargetMenu.value = null;
    showWorkspaceSettingsModal.value = false;
    await act(async () => {
      emptyMarketplaceBtn.click();
    });

    expect(settingsTargetMenu.value).toBe('integrations');
    expect(showWorkspaceSettingsModal.value).toBe(true);

    // 即使有已安裝紀錄但全為停用狀態，同樣維持空狀態保護
    await act(async () => {
      installedPlugins.value = {
        'word-count-reading-time': {
          pluginId: 'word-count-reading-time',
          enabled: false,
          config: {},
          installedAt: Date.now(),
        },
      };
    });

    expect(container.querySelector('[data-testid="sidebar-plugins-empty"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="sidebar-plugins-list"]')).toBeNull();
  });

  it('TC-05: 桌面 Mini Rail 收合態下（sidebarCollapsed = true）不渲染展開版收藏與插件手風琴內容', async () => {
    setStarredDocs({ 'doc-star-1': true });
    installedPlugins.value = {
      'word-count-reading-time': {
        pluginId: 'word-count-reading-time',
        enabled: true,
        config: {},
        installedAt: Date.now(),
      },
    };
    viewportWidth.value = 1280;
    breakpoint.value = 'desktop';
    sidebarCollapsed.value = true;

    await renderSidebar();

    const railSidebar = container.querySelector('aside[data-sidebar-mode="rail"]');
    expect(railSidebar).toBeTruthy();
    expect(railSidebar?.classList.contains('nraft-sidebar--rail')).toBe(true);

    expect(container.querySelector('[data-testid="sidebar-favorites-section"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-favorites-toggle"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-favorites-content"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-plugins-section"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-plugins-toggle"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-plugins-content"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-plugins-manage-btn"]')).toBeNull();

    // 還原展開態後，收藏預設展開、插件預設收起皆恢復正常渲染
    await act(async () => {
      sidebarCollapsed.value = false;
    });

    expect(container.querySelector('aside[data-sidebar-mode="rail"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-favorites-section"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="sidebar-favorites-content"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="sidebar-plugins-section"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="sidebar-plugins-content"]')).toBeNull();
  });
});
