import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { h } from 'preact';
import { mountComponent, waitNextTick, createMockBlock } from '../test_helpers';
import { PluginMarketplaceSection } from '../../src/components/Settings/PluginMarketplaceSection';
import { WorkspaceSettings } from '../../src/components/Settings/WorkspaceSettings';
import { Sidebar } from '../../src/components/Layout/Sidebar';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { stripSlashTriggerFromContent } from '../../src/components/Editor/BlockEditor';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import { currentUser, currentWorkspaceId, token } from '../../src/state/auth';
import { currentDoc, workspaceMeta, knownSubDocIds, sharedDocsCache } from '../../src/state/docs';
import {
  activeFolderId,
  activePluginId,
  activeTabId,
  activeTag,
  activeView,
  breakpoint,
  openTabs,
  settingsTargetMenu,
  showCreateWorkspaceModal,
  showWorkspaceMembersModal,
  showWorkspaceSettingsModal,
  sidebarCollapsed,
  toastMessage,
  viewportWidth,
} from '../../src/state/ui';
import {
  getActiveBlockMarkPlugins,
  getActiveSlashPluginItems,
  installPlugin,
  isPluginActive,
  isPluginInstalled,
  resetPluginsStateForTest,
  togglePluginEnabled,
} from '../../src/state/plugins';
import { PluginEntitlementStatus, User, WorkspaceItem, WorkspaceMeta } from '../../src/types';

const WORKSPACES_FIXTURE: WorkspaceItem[] = [
  {
    id: 'ws-root',
    name: '預設個人空間',
    type: 'personal',
    ownerEmail: 'career@example.com',
    role: 'owner',
    memberCount: 1,
    isDefault: true,
  },
  {
    id: 'ws-career-secondary',
    name: '轉職專案空間',
    type: 'personal',
    ownerEmail: 'career@example.com',
    role: 'owner',
    memberCount: 1,
    isDefault: false,
  },
];

function createUserFixture(overrides?: Partial<User>): User {
  return {
    id: 'usr-career-host-1',
    email: 'career@example.com',
    workspaces: ['ws-root', 'ws-career-secondary'],
    defaultWorkspaceId: 'ws-root',
    ...overrides,
  };
}

function createWorkspaceMetaFixture(
  workspaceId: string,
  name: string,
  type: 'personal' | 'team' = 'personal'
): WorkspaceMeta {
  return {
    workspaceId,
    name,
    type,
    folders: [],
    docMeta: {},
    settings: {},
  };
}

function createEntitlement(
  workspaceId: string,
  overrides?: Partial<PluginEntitlementStatus>
): PluginEntitlementStatus {
  return {
    pluginId: 'career-asset-vault',
    workspaceId,
    planTier: 'trial',
    managedCreditsLeft: 20,
    creditsUsedTotal: 0,
    trialClaimedByUser: true,
    hasByok: false,
    canActivate: true,
    ...overrides,
  };
}

describe('職涯資產庫（career-asset-vault）宿主整合與零殘留回歸測試', () => {
  const cleanups: Array<() => void> = [];

  const trackUnmount = (unmount: () => void) => {
    cleanups.push(unmount);
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();

    viewportWidth.value = 1280;
    breakpoint.value = 'desktop';
    sidebarCollapsed.value = false;
    activeView.value = 'explorer';
    activePluginId.value = null;
    activeFolderId.value = 'all';
    activeTag.value = null;
    openTabs.value = [{ id: 'tab-all', title: '所有筆記', type: 'all', closable: false }];
    activeTabId.value = 'tab-all';
    settingsTargetMenu.value = null;
    showWorkspaceSettingsModal.value = false;
    showCreateWorkspaceModal.value = false;
    showWorkspaceMembersModal.value = false;
    toastMessage.value = null;
    currentDoc.value = null;
    knownSubDocIds.value = new Set();
    sharedDocsCache.value = {};

    const user = createUserFixture();
    currentUser.value = user;
    currentWorkspaceId.value = 'ws-career-secondary';
    token.value = 'mock-jwt-career';
    localStorage.setItem('nraft_token', 'mock-jwt-career');
    localStorage.setItem('nraft_user', JSON.stringify(user));
    localStorage.setItem('nraft_ws', 'ws-career-secondary');

    workspaceMeta.value = createWorkspaceMetaFixture('ws-career-secondary', '轉職專案空間');
    resetPluginsStateForTest({}, []);

    vi.spyOn(LocalDocStore, 'clearAll').mockResolvedValue(undefined);
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue(WORKSPACES_FIXTURE);
    vi.spyOn(ApiService, 'getWorkspaceMembers').mockResolvedValue([]);
    vi.spyOn(ApiService, 'saveWorkspacePlugins').mockImplementation(async (_wsId, payload) => ({
      installedPlugins: payload.installedPlugins || {},
      customPlugins: payload.customPlugins || [],
    }));
  });

  afterEach(() => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      fn?.();
    }
    vi.restoreAllMocks();
    localStorage.clear();
    resetPluginsStateForTest({}, []);
    activeView.value = 'explorer';
    activePluginId.value = null;
    openTabs.value = [{ id: 'tab-all', title: '所有筆記', type: 'all', closable: false }];
    activeTabId.value = 'tab-all';
    settingsTargetMenu.value = null;
    toastMessage.value = null;
    currentDoc.value = null;
    workspaceMeta.value = null;
    currentUser.value = null;
    token.value = null;
    currentWorkspaceId.value = 'default';
  });

  it('TC-CV-HOST-01: 資格守門擋下 402 TRIAL_ALREADY_CLAIMED，維持未啟用並顯示錯誤提示與 BYOK 引導按鈕', async () => {
    const blockedEntitlement = createEntitlement('ws-career-secondary', {
      planTier: 'none',
      managedCreditsLeft: 0,
      creditsUsedTotal: 20,
      trialClaimedByUser: true,
      hasByok: false,
      canActivate: false,
      reasonCode: 'TRIAL_ALREADY_CLAIMED',
    });

    const activateSpy = vi.spyOn(ApiService, 'activatePlugin').mockResolvedValue({
      ok: false,
      status: 402,
      code: 'TRIAL_ALREADY_CLAIMED',
      error: '此帳號已領取過免費試用額度，請升級方案或填寫自有 AI 金鑰 (BYOK)',
      data: blockedEntitlement,
    });

    const { container, unmount } = mountComponent(h(PluginMarketplaceSection, {}));
    trackUnmount(unmount);
    await waitNextTick(20);

    const installBtn = container.querySelector(
      '[data-testid="plugin-install-btn-career-asset-vault"]'
    ) as HTMLButtonElement | null;
    expect(installBtn).not.toBeNull();

    installBtn!.click();
    await waitNextTick(30);

    expect(activateSpy).toHaveBeenCalledTimes(1);
    expect(activateSpy).toHaveBeenCalledWith('ws-career-secondary', 'career-asset-vault');

    // 未通過守門時，插件絕不可安裝或啟用，且不注入任何斜線/標記擴充
    expect(isPluginInstalled('career-asset-vault')).toBe(false);
    expect(isPluginActive('career-asset-vault')).toBe(false);
    expect(getActiveBlockMarkPlugins().some((p) => p.id === 'career-asset-vault')).toBe(false);
    expect(getActiveSlashPluginItems().some((i) => i.pluginId === 'career-asset-vault')).toBe(false);

    // 畫面顯示明確錯誤橫幅與引導設定 BYOK 按鈕
    const errorBanner = container.querySelector(
      '[data-testid="plugin-entitlement-error-career-asset-vault"]'
    ) as HTMLElement | null;
    expect(errorBanner).not.toBeNull();
    expect(errorBanner!.textContent).toContain('此帳號已領取過免費試用額度');

    const byokBtn = container.querySelector(
      '[data-testid="plugin-entitlement-byok-btn-career-asset-vault"]'
    ) as HTMLButtonElement | null;
    expect(byokBtn).not.toBeNull();
    expect(byokBtn!.textContent).toContain('BYOK');

    // 點擊引導按鈕會導向 AI 設定分頁
    byokBtn!.click();
    await waitNextTick();
    expect(settingsTargetMenu.value).toBe('ai');
  });

  it('TC-CV-HOST-02: 通過資格守門啟用後側欄可開啟工作台並注入斜線標記，關閉後退回首頁且零殘留', async () => {
    const trialEntitlement = createEntitlement('ws-career-secondary', {
      planTier: 'trial',
      managedCreditsLeft: 20,
      creditsUsedTotal: 0,
      trialClaimedByUser: true,
      hasByok: false,
      canActivate: true,
    });

    const activateSpy = vi.spyOn(ApiService, 'activatePlugin').mockResolvedValue({
      ok: true,
      status: 200,
      data: trialEntitlement,
    });
    vi.spyOn(ApiService, 'getPluginEntitlement').mockResolvedValue(trialEntitlement);

    // 1. 透過插件市場點擊啟用
    const market = mountComponent(h(PluginMarketplaceSection, {}));
    trackUnmount(market.unmount);
    await waitNextTick(20);

    const installBtn = market.container.querySelector(
      '[data-testid="plugin-install-btn-career-asset-vault"]'
    ) as HTMLButtonElement | null;
    expect(installBtn).not.toBeNull();
    installBtn!.click();
    await waitNextTick(30);

    expect(activateSpy).toHaveBeenCalledWith('ws-career-secondary', 'career-asset-vault');
    expect(isPluginActive('career-asset-vault')).toBe(true);

    // 授權點數徽章正確呈現
    const badge = market.container.querySelector(
      '[data-testid="plugin-entitlement-badge-career-asset-vault"]'
    );
    expect(badge?.textContent).toContain('20');

    // 2. 掛載側邊欄，展開「插件」區塊並進入職涯資產庫工作台
    const sidebar = mountComponent(
      h(Sidebar, {
        folders: [],
        docMeta: {},
        currentWorkspaceId: 'ws-career-secondary',
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onCreateFolder: vi.fn(),
        onDeleteFolder: vi.fn(),
      })
    );
    trackUnmount(sidebar.unmount);
    await waitNextTick(30);

    const pluginsToggle = sidebar.container.querySelector(
      '[data-testid="sidebar-plugins-toggle"]'
    ) as HTMLButtonElement | null;
    expect(pluginsToggle).not.toBeNull();
    pluginsToggle!.click();
    await waitNextTick();

    const sidebarPluginItem = sidebar.container.querySelector(
      '[data-testid="sidebar-plugin-item-career-asset-vault"]'
    ) as HTMLButtonElement | null;
    expect(sidebarPluginItem).not.toBeNull();
    expect(sidebarPluginItem!.textContent).toContain('職涯資產庫');

    sidebarPluginItem!.click();
    await waitNextTick();

    expect(activeView.value).toBe('plugin');
    expect(activePluginId.value).toBe('career-asset-vault');
    expect(activeTabId.value).toBe('tab-plugin-career-asset-vault');
    expect(
      openTabs.value.some(
        (tab) => tab.type === 'plugin' && tab.pluginId === 'career-asset-vault'
      )
    ).toBe(true);

    // 3. 驗證斜線指令注入 /+職涯資產庫（pluginAction === 'mark_block'）
    const activeMarkPlugins = getActiveBlockMarkPlugins();
    expect(activeMarkPlugins.some((p) => p.id === 'career-asset-vault')).toBe(true);

    const slashItems = getActiveSlashPluginItems();
    const markSlashItem = slashItems.find((item) => item.pluginId === 'career-asset-vault');
    expect(markSlashItem).toBeDefined();
    expect(markSlashItem!.title).toContain('/+職涯資產庫');
    expect(markSlashItem!.pluginAction).toBe('mark_block');

    // 4. 關閉插件後：立即退回 explorer、清除 activePluginId、移除頁籤、斜線與側欄項目零殘留
    const nextEnabled = togglePluginEnabled('career-asset-vault', false);
    expect(nextEnabled).toBe(false);
    await waitNextTick(20);

    expect(isPluginActive('career-asset-vault')).toBe(false);
    expect(activeView.value).toBe('explorer');
    expect(activePluginId.value).toBeNull();
    expect(activeTabId.value).toBe('tab-all');
    expect(openTabs.value.some((tab) => tab.pluginId === 'career-asset-vault')).toBe(false);
    expect(getActiveSlashPluginItems().some((item) => item.pluginId === 'career-asset-vault')).toBe(
      false
    );
    expect(getActiveBlockMarkPlugins().some((p) => p.id === 'career-asset-vault')).toBe(false);
    expect(
      sidebar.container.querySelector('[data-testid="sidebar-plugin-item-career-asset-vault"]')
    ).toBeNull();
  });

  it('TC-CV-HOST-03: BlockItem 於插件啟用時渲染標記徽章並支援移除，關閉插件後即時零殘留', async () => {
    installPlugin('career-asset-vault');
    expect(isPluginActive('career-asset-vault')).toBe(true);

    const onTogglePluginMark = vi.fn();
    const markedBlock = createMockBlock({
      id: 'blk-career-mark-1',
      type: 'paragraph',
      content: '主導核心交易服務重構，吞吐量提升 3.2 倍並將 P99 延遲壓低至 85ms。',
      meta: {
        pluginMarks: {
          'career-asset-vault': {
            markedAt: 1735000000000,
          },
        },
      },
    });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block: markedBlock,
        index: 0,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
        onTogglePluginMark,
      })
    );
    trackUnmount(unmount);
    await waitNextTick();

    // 插件啟用中：渲染徽章容器與職涯資產庫標記晶片
    const marksWrap = container.querySelector('[data-testid="block-plugin-marks"]');
    const markChip = container.querySelector(
      '[data-testid="block-plugin-mark-career-asset-vault"]'
    );
    expect(marksWrap).not.toBeNull();
    expect(markChip).not.toBeNull();
    expect(markChip!.textContent).toContain('職涯資產庫');

    // 點擊移除按鈕呼叫 onTogglePluginMark(block.id, 'career-asset-vault')
    const removeBtn = container.querySelector(
      '[data-testid="block-plugin-mark-remove-career-asset-vault"]'
    ) as HTMLButtonElement | null;
    expect(removeBtn).not.toBeNull();
    removeBtn!.click();
    await waitNextTick();

    expect(onTogglePluginMark).toHaveBeenCalledTimes(1);
    expect(onTogglePluginMark).toHaveBeenCalledWith('blk-career-mark-1', 'career-asset-vault');

    // 關閉插件後：即使 block.meta.pluginMarks 仍存在，BlockItem 完全不渲染任何標記徽章
    togglePluginEnabled('career-asset-vault', false);
    await waitNextTick(20);

    expect(markedBlock.meta?.pluginMarks?.['career-asset-vault']).toBeTruthy();
    expect(container.querySelector('[data-testid="block-plugin-marks"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="block-plugin-mark-career-asset-vault"]')
    ).toBeNull();
  });

  it('TC-CV-HOST-04: WorkspaceSettings Danger Zone 於尚有剩餘點數時顯示失效警示，零點數且 planTier=none 時不誤顯', async () => {
    // 情境 A：尚有 18 點 trial 託管點數 -> 顯示警示
    const entitlementSpy = vi
      .spyOn(ApiService, 'getPluginEntitlement')
      .mockResolvedValue(
        createEntitlement('ws-career-secondary', {
          planTier: 'trial',
          managedCreditsLeft: 18,
          creditsUsedTotal: 2,
          trialClaimedByUser: true,
        })
      );

    const withCreditsView = mountComponent(
      h(WorkspaceSettings, {
        onClose: vi.fn(),
        onSaveAiSettings: vi.fn(),
      })
    );
    trackUnmount(withCreditsView.unmount);
    await waitNextTick(30);

    const deleteTriggerA = withCreditsView.container.querySelector(
      '[data-testid="delete-workspace-btn"]'
    ) as HTMLButtonElement | null;
    expect(deleteTriggerA).not.toBeNull();
    deleteTriggerA!.click();
    await waitNextTick(40);

    expect(entitlementSpy).toHaveBeenCalledWith('ws-career-secondary', 'career-asset-vault');
    const warningEl = withCreditsView.container.querySelector(
      '[data-testid="delete-workspace-credits-warning"]'
    ) as HTMLElement | null;
    expect(warningEl).not.toBeNull();
    expect(warningEl!.textContent).toContain('18');
    expect(warningEl!.textContent).toContain('trial');
    expect(warningEl!.textContent).toContain('失效');

    withCreditsView.unmount();

    // 情境 B：點數為 0 且 planTier === 'none' -> 絕不誤顯警告
    entitlementSpy.mockResolvedValue(
      createEntitlement('ws-career-secondary', {
        planTier: 'none',
        managedCreditsLeft: 0,
        creditsUsedTotal: 0,
        trialClaimedByUser: false,
        hasByok: false,
        canActivate: true,
      })
    );

    const zeroCreditsView = mountComponent(
      h(WorkspaceSettings, {
        onClose: vi.fn(),
        onSaveAiSettings: vi.fn(),
      })
    );
    trackUnmount(zeroCreditsView.unmount);
    await waitNextTick(30);

    const deleteTriggerB = zeroCreditsView.container.querySelector(
      '[data-testid="delete-workspace-btn"]'
    ) as HTMLButtonElement | null;
    expect(deleteTriggerB).not.toBeNull();
    deleteTriggerB!.click();
    await waitNextTick(40);

    expect(
      zeroCreditsView.container.querySelector('[data-testid="delete-workspace-confirm"]')
    ).not.toBeNull();
    expect(
      zeroCreditsView.container.querySelector('[data-testid="delete-workspace-credits-warning"]')
    ).toBeNull();
  });

  it('Slash 觸發清理：在句首／句中／句尾以 / 或 /+ 標記時，無論 cursorOffset 是否遺失都絕不誤刪中文原文或破壞網址', () => {
    // 線上實機回歸：句首輸入 / 後選取標記，即使 cursorOffset 遺失也不得貪婪吃光後方無空白中文字
    expect(stripSlashTriggerFromContent('/今天早上我設計了全自動爬蟲程式', 1, '')).toBe(
      '今天早上我設計了全自動爬蟲程式'
    );
    expect(stripSlashTriggerFromContent('/今天早上我設計了全自動爬蟲程式', undefined, '')).toBe(
      '今天早上我設計了全自動爬蟲程式'
    );

    // 句首或句尾輸入 /+ 與 /+職涯 標記
    expect(stripSlashTriggerFromContent('/+今天早上我設計了全自動爬蟲程式', 2, '+')).toBe(
      '今天早上我設計了全自動爬蟲程式'
    );
    expect(stripSlashTriggerFromContent('/+今天早上我設計了全自動爬蟲程式', undefined, '+')).toBe(
      '今天早上我設計了全自動爬蟲程式'
    );
    expect(stripSlashTriggerFromContent('今天早上我設計了全自動爬蟲程式/+', 17, '+')).toBe(
      '今天早上我設計了全自動爬蟲程式'
    );
    expect(stripSlashTriggerFromContent('今天早上 /+職涯 設計了爬蟲', 9, '+職涯')).toBe(
      '今天早上  設計了爬蟲'
    );

    // 避開網址中的 https:// 雙斜線
    expect(stripSlashTriggerFromContent('https://example.com /今天早上寫了爬蟲', undefined, '')).toBe(
      'https://example.com 今天早上寫了爬蟲'
    );
  });
});
