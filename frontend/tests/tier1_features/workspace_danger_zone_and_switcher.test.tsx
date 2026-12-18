import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { h } from 'preact';
import { mountComponent, waitNextTick } from '../test_helpers';
import { WorkspaceSettings } from '../../src/components/Settings/WorkspaceSettings';
import { Sidebar } from '../../src/components/Layout/Sidebar';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import { currentUser, currentWorkspaceId, token } from '../../src/state/auth';
import { currentDoc, workspaceMeta } from '../../src/state/docs';
import {
  settingsTargetMenu,
  showCreateWorkspaceModal,
  showWorkspaceMembersModal,
  showWorkspaceSettingsModal,
  sidebarCollapsed,
  toastMessage,
} from '../../src/state/ui';
import { User, WorkspaceItem, WorkspaceMeta } from '../../src/types';

const BASE_WORKSPACES: WorkspaceItem[] = [
  {
    id: 'ws-root',
    name: '自己的房間',
    type: 'personal',
    ownerEmail: 'owner@example.com',
    role: 'owner',
    memberCount: 1,
    isDefault: true,
  },
  {
    id: 'ws-team',
    name: '研發小組',
    type: 'team',
    ownerEmail: 'owner@example.com',
    role: 'owner',
    memberCount: 3,
    isDefault: false,
  },
  {
    id: 'ws-personal',
    name: '個人空間',
    type: 'personal',
    ownerEmail: 'owner@example.com',
    role: 'owner',
    memberCount: 1,
    isDefault: false,
  },
  {
    id: 'ws-extra',
    name: 'ㄘ',
    type: 'personal',
    ownerEmail: 'owner@example.com',
    role: 'owner',
    memberCount: 1,
    isDefault: false,
  },
];

function createUser(overrides?: Partial<User>): User {
  return {
    id: 'usr-ws-test-1',
    email: 'owner@example.com',
    workspaces: ['ws-root', 'ws-team', 'ws-personal', 'ws-extra'],
    defaultWorkspaceId: 'ws-root',
    ...overrides,
  };
}

function createMeta(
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
  };
}

function inputText(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('工作區 Danger Zone 權限護欄、兩段刪除與切換選單同步回歸測試', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    toastMessage.value = null;
    currentDoc.value = null;
    workspaceMeta.value = null;
    settingsTargetMenu.value = null;
    sidebarCollapsed.value = false;
    showWorkspaceSettingsModal.value = false;
    showCreateWorkspaceModal.value = false;
    showWorkspaceMembersModal.value = false;

    const user = createUser();
    currentUser.value = user;
    currentWorkspaceId.value = 'ws-root';
    token.value = 'mock-jwt-token';
    localStorage.setItem('nraft_token', 'mock-jwt-token');
    localStorage.setItem('nraft_user', JSON.stringify(user));
    localStorage.setItem('nraft_ws', 'ws-root');

    vi.spyOn(LocalDocStore, 'clearAll').mockResolvedValue(undefined);
    vi.spyOn(ApiService, 'getWorkspaceMembers').mockResolvedValue([]);
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    vi.restoreAllMocks();
    localStorage.clear();
    toastMessage.value = null;
    currentDoc.value = null;
    workspaceMeta.value = null;
    settingsTargetMenu.value = null;
    currentUser.value = null;
    token.value = null;
    currentWorkspaceId.value = 'default';
    sidebarCollapsed.value = false;
    showWorkspaceSettingsModal.value = false;
    showCreateWorkspaceModal.value = false;
    showWorkspaceMembersModal.value = false;
  });

  it('TC-WS-DZ-01: 默認根工作區不顯示 Danger Zone 與刪除工作區按鈕', async () => {
    currentWorkspaceId.value = 'ws-root';
    workspaceMeta.value = createMeta('ws-root', '自己的房間', 'personal');
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue(BASE_WORKSPACES);

    const { container, unmount } = mountComponent(
      h(WorkspaceSettings, {
        onClose: vi.fn(),
        onSaveAiSettings: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick(30);

    const membersCard = container.querySelector('.nraft-settings-members-guide-card');
    expect(membersCard).not.toBeNull();
    expect(membersCard?.textContent).toContain('空間協作成員');

    expect(container.querySelector('[data-testid="workspace-danger-zone"]')).toBeNull();
    expect(container.querySelector('[data-testid="delete-workspace-btn"]')).toBeNull();
  });

  it('TC-WS-DZ-02: 非默認根工作區（Owner）於「空間協作成員」卡片正下方顯示 Danger Zone', async () => {
    currentWorkspaceId.value = 'ws-personal';
    workspaceMeta.value = createMeta('ws-personal', '個人空間', 'personal');
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue(BASE_WORKSPACES);

    const { container, unmount } = mountComponent(
      h(WorkspaceSettings, {
        onClose: vi.fn(),
        onSaveAiSettings: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick(30);

    const membersCard = container.querySelector('.nraft-settings-members-guide-card') as HTMLElement | null;
    const dangerZone = container.querySelector('[data-testid="workspace-danger-zone"]') as HTMLElement | null;
    const deleteBtn = container.querySelector('[data-testid="delete-workspace-btn"]') as HTMLButtonElement | null;

    expect(membersCard).not.toBeNull();
    expect(dangerZone).not.toBeNull();
    expect(deleteBtn).not.toBeNull();

    // 驗證 DOM 順序緊接於「空間協作成員」卡片正下方
    const position = membersCard!.compareDocumentPosition(dangerZone!);
    expect(Boolean(position & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(membersCard!.nextElementSibling).toBe(dangerZone);

    expect(deleteBtn!.textContent).toContain('刪除工作區');
  });

  it('TC-WS-DZ-03: 非 Owner 成員（editor / viewer）即使在非默認工作區也不顯示 Danger Zone', async () => {
    for (const role of ['editor', 'viewer'] as const) {
      const listWithNonOwner: WorkspaceItem[] = [
        BASE_WORKSPACES[0],
        {
          id: 'ws-team-shared',
          name: '協作團隊空間',
          type: 'team',
          ownerEmail: 'other-owner@example.com',
          role,
          memberCount: 4,
          isDefault: false,
        },
      ];
      currentWorkspaceId.value = 'ws-team-shared';
      workspaceMeta.value = createMeta('ws-team-shared', '協作團隊空間', 'team');
      vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue(listWithNonOwner);

      const { container, unmount } = mountComponent(
        h(WorkspaceSettings, {
          onClose: vi.fn(),
          onSaveAiSettings: vi.fn(),
        })
      );
      unmountFn = unmount;
      await waitNextTick(30);

      expect(container.querySelector('.nraft-settings-members-guide-card')).not.toBeNull();
      expect(container.querySelector('[data-testid="workspace-danger-zone"]')).toBeNull();
      expect(container.querySelector('[data-testid="delete-workspace-btn"]')).toBeNull();

      unmount();
      unmountFn = null;
      vi.restoreAllMocks();
      vi.spyOn(LocalDocStore, 'clearAll').mockResolvedValue(undefined);
      vi.spyOn(ApiService, 'getWorkspaceMembers').mockResolvedValue([]);
    }
  });

  it('TC-WS-DZ-04A: 兩段式輸入正確名稱確認刪除後呼叫真實 API、切回根工作區、更新憑證與清單並關閉設定', async () => {
    currentWorkspaceId.value = 'ws-personal';
    token.value = 'old-personal-token';
    localStorage.setItem('nraft_token', 'old-personal-token');
    localStorage.setItem('nraft_ws', 'ws-personal');
    workspaceMeta.value = createMeta('ws-personal', '個人空間', 'personal');

    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue(BASE_WORKSPACES);
    const updatedUser = createUser({
      workspaces: ['ws-root', 'ws-team', 'ws-extra'],
      defaultWorkspaceId: 'ws-root',
    });
    const deleteSpy = vi.spyOn(ApiService, 'deleteWorkspace').mockResolvedValue({
      deletedWorkspaceId: 'ws-personal',
      deletedWorkspaceName: '個人空間',
      fallbackWorkspaceId: 'ws-root',
      fallbackWorkspaceName: '自己的房間',
      token: 'new-root-token',
      user: updatedUser,
    });
    const onClose = vi.fn();

    const { container, unmount } = mountComponent(
      h(WorkspaceSettings, {
        onClose,
        onSaveAiSettings: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick(30);

    // 第一段：點擊「刪除工作區」展開安全確認框
    const triggerBtn = container.querySelector('[data-testid="delete-workspace-btn"]') as HTMLButtonElement;
    expect(triggerBtn).not.toBeNull();
    triggerBtn.click();
    await waitNextTick();

    const confirmBox = container.querySelector('[data-testid="delete-workspace-confirm"]');
    expect(confirmBox).not.toBeNull();
    const confirmInput = container.querySelector('[data-testid="delete-workspace-confirm-input"]') as HTMLInputElement;
    const confirmBtn = container.querySelector('[data-testid="delete-workspace-confirm-btn"]') as HTMLButtonElement;
    expect(confirmInput).not.toBeNull();
    expect(confirmBtn).not.toBeNull();
    expect(confirmBtn.disabled).toBe(true);

    // 輸入錯誤名稱時確認按鈕維持 disabled
    inputText(confirmInput, '隨便輸入');
    await waitNextTick();
    expect(confirmBtn.disabled).toBe(true);
    expect(deleteSpy).not.toHaveBeenCalled();

    // 輸入完全相符名稱「個人空間」後確認按鈕啟用
    inputText(confirmInput, '個人空間');
    await waitNextTick();
    expect(confirmBtn.disabled).toBe(false);

    // 第二段：執行真實刪除並回退預設根工作區
    confirmBtn.click();
    await waitNextTick(40);

    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(deleteSpy).toHaveBeenCalledWith('ws-personal');
    expect(currentWorkspaceId.value).toBe('ws-root');
    expect(token.value).toBe('new-root-token');
    expect(localStorage.getItem('nraft_ws')).toBe('ws-root');
    expect(localStorage.getItem('nraft_token')).toBe('new-root-token');
    expect(currentUser.value?.workspaces).not.toContain('ws-personal');
    expect(currentUser.value?.workspaces).toContain('ws-root');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(toastMessage.value?.text).toContain('刪除');
    expect(toastMessage.value?.text).toContain('個人空間');
    expect(toastMessage.value?.text).toContain('切回');
    expect(toastMessage.value?.text).toContain('自己的房間');
  });

  it('TC-WS-DZ-04B: 刪除工作區 API 失敗時保留確認框與錯誤訊息、不關閉設定且不假成功切換狀態', async () => {
    currentWorkspaceId.value = 'ws-personal';
    token.value = 'active-personal-token';
    localStorage.setItem('nraft_token', 'active-personal-token');
    localStorage.setItem('nraft_ws', 'ws-personal');
    workspaceMeta.value = createMeta('ws-personal', '個人空間', 'personal');

    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue(BASE_WORKSPACES);
    const deleteSpy = vi
      .spyOn(ApiService, 'deleteWorkspace')
      .mockRejectedValue(new Error('後端拒絕刪除：無法刪除受保護的工作區'));
    const onClose = vi.fn();

    const { container, unmount } = mountComponent(
      h(WorkspaceSettings, {
        onClose,
        onSaveAiSettings: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick(30);

    (container.querySelector('[data-testid="delete-workspace-btn"]') as HTMLButtonElement).click();
    await waitNextTick();

    const confirmInput = container.querySelector('[data-testid="delete-workspace-confirm-input"]') as HTMLInputElement;
    inputText(confirmInput, '個人空間');
    await waitNextTick();

    const confirmBtn = container.querySelector('[data-testid="delete-workspace-confirm-btn"]') as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(false);
    confirmBtn.click();
    await waitNextTick(40);

    expect(deleteSpy).toHaveBeenCalledWith('ws-personal');
    // 失敗時絕不假成功：確認框保留並顯示真實錯誤、設定不關閉、工作區與憑證維持原狀
    const confirmBox = container.querySelector('[data-testid="delete-workspace-confirm"]');
    expect(confirmBox).not.toBeNull();
    const errorEl = confirmBox!.querySelector('.nraft-settings-danger-confirm__error');
    expect(errorEl).not.toBeNull();
    expect(errorEl?.textContent).toContain('後端拒絕刪除：無法刪除受保護的工作區');
    expect(onClose).not.toHaveBeenCalled();
    expect(currentWorkspaceId.value).toBe('ws-personal');
    expect(token.value).toBe('active-personal-token');
    expect(currentUser.value?.workspaces).toContain('ws-personal');
  });

  it('TC-WS-SW-01: 設定內切換工作區下拉打勾項、左上標題、名稱卡片與 Danger Zone 100% 即時同步', async () => {
    currentWorkspaceId.value = 'ws-personal';
    workspaceMeta.value = createMeta('ws-personal', '個人空間', 'personal');
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue(BASE_WORKSPACES);

    const onClose = vi.fn();
    const onSwitchWorkspace = vi.fn(async (targetWsId: string) => {
      const target = BASE_WORKSPACES.find((w) => w.id === targetWsId)!;
      currentWorkspaceId.value = target.id;
      workspaceMeta.value = createMeta(target.id, target.name, target.type);
      return true;
    });

    const { container, unmount } = mountComponent(
      h(WorkspaceSettings, {
        onClose,
        onSaveAiSettings: vi.fn(),
        onSwitchWorkspace,
      })
    );
    unmountFn = unmount;
    await waitNextTick(30);

    // 初始為「個人空間」：左上名稱與右側「工作區名稱」卡片皆一致，且顯示 Danger Zone
    const getHeaderName = () => container.querySelector('.nraft-settings-sidebar__ws-name')?.textContent?.trim();
    const getCardName = () =>
      container.querySelector('.nraft-settings-card--name-box .nraft-settings-card__value')?.textContent?.trim();

    expect(getHeaderName()).toBe('個人空間');
    expect(getCardName()).toBe('個人空間');
    expect(container.querySelector('[data-testid="workspace-danger-zone"]')).not.toBeNull();

    // 展開左側工作區下拉選單
    const wsSelect = container.querySelector('.nraft-settings-sidebar__ws-select') as HTMLElement;
    wsSelect.click();
    await waitNextTick(30);

    const itemsBefore = Array.from(
      container.querySelectorAll('.nraft-settings-ws-dropdown .ws-dropdown-item')
    ) as HTMLElement[];
    expect(itemsBefore).toHaveLength(4);

    const activeItemsBefore = itemsBefore.filter((el) => el.classList.contains('active'));
    expect(activeItemsBefore).toHaveLength(1);
    expect(activeItemsBefore[0].querySelector('.ws-dropdown-item__name')?.textContent?.trim()).toBe('個人空間');
    expect(activeItemsBefore[0].querySelector('.ws-dropdown-item__check')).not.toBeNull();

    const rootItemBefore = itemsBefore.find(
      (el) => el.querySelector('.ws-dropdown-item__name')?.textContent?.trim() === '自己的房間'
    );
    expect(rootItemBefore).toBeDefined();
    expect(rootItemBefore!.classList.contains('active')).toBe(false);
    expect(rootItemBefore!.querySelector('.ws-dropdown-item__check')).toBeNull();

    // 點擊切換至根工作區「自己的房間」（不關閉設定彈窗）
    rootItemBefore!.click();
    await waitNextTick(40);

    expect(onSwitchWorkspace).toHaveBeenCalledWith('ws-root');
    expect(onClose).not.toHaveBeenCalled();
    expect(getHeaderName()).toBe('自己的房間');
    expect(getCardName()).toBe('自己的房間');
    // 切回根工作區後，Danger Zone 立即隱藏
    expect(container.querySelector('[data-testid="workspace-danger-zone"]')).toBeNull();

    // 重新展開下拉選單，確認打勾項同步切換為「自己的房間」且「個人空間」已取消打勾
    wsSelect.click();
    await waitNextTick(30);

    const itemsAfter = Array.from(
      container.querySelectorAll('.nraft-settings-ws-dropdown .ws-dropdown-item')
    ) as HTMLElement[];
    const activeItemsAfter = itemsAfter.filter((el) => el.classList.contains('active'));
    expect(activeItemsAfter).toHaveLength(1);
    expect(activeItemsAfter[0].querySelector('.ws-dropdown-item__name')?.textContent?.trim()).toBe('自己的房間');
    expect(activeItemsAfter[0].querySelector('.ws-dropdown-item__check')).not.toBeNull();

    const personalItemAfter = itemsAfter.find(
      (el) => el.querySelector('.ws-dropdown-item__name')?.textContent?.trim() === '個人空間'
    );
    expect(personalItemAfter).toBeDefined();
    expect(personalItemAfter!.classList.contains('active')).toBe(false);
    expect(personalItemAfter!.querySelector('.ws-dropdown-item__check')).toBeNull();
  });

  it('TC-WS-SW-02: 歷史 default ID 瞬態下依據 workspaceMeta.workspaceId 正確勾選「個人空間」', async () => {
    currentWorkspaceId.value = 'default';
    workspaceMeta.value = createMeta('ws-personal', '個人空間', 'personal');
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue(BASE_WORKSPACES);

    const { container, unmount } = mountComponent(
      h(WorkspaceSettings, {
        onClose: vi.fn(),
        onSaveAiSettings: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick(30);

    expect(container.querySelector('.nraft-settings-sidebar__ws-name')?.textContent?.trim()).toBe('個人空間');
    expect(
      container.querySelector('.nraft-settings-card--name-box .nraft-settings-card__value')?.textContent?.trim()
    ).toBe('個人空間');

    const wsSelect = container.querySelector('.nraft-settings-sidebar__ws-select') as HTMLElement;
    wsSelect.click();
    await waitNextTick(30);

    const items = Array.from(
      container.querySelectorAll('.nraft-settings-ws-dropdown .ws-dropdown-item')
    ) as HTMLElement[];
    const activeItems = items.filter((el) => el.classList.contains('active'));
    expect(activeItems).toHaveLength(1);
    expect(activeItems[0].querySelector('.ws-dropdown-item__name')?.textContent?.trim()).toBe('個人空間');
    expect(activeItems[0].querySelector('.ws-dropdown-item__check')).not.toBeNull();

    const rootItem = items.find(
      (el) => el.querySelector('.ws-dropdown-item__name')?.textContent?.trim() === '自己的房間'
    );
    expect(rootItem!.classList.contains('active')).toBe(false);
    expect(rootItem!.querySelector('.ws-dropdown-item__check')).toBeNull();
  });

  it('TC-WS-SIDEBAR-01: Sidebar 跨工作區過渡幀不以舊空間 workspaceMeta.name 覆蓋目標工作區名稱', async () => {
    // 模擬剛切換至 ws-personal，但 workspaceMeta 仍停留在舊空間 ws-root（自己的房間）
    workspaceMeta.value = createMeta('ws-root', '自己的房間', 'personal');
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue(BASE_WORKSPACES);

    const { container, unmount } = mountComponent(
      h(Sidebar, {
        folders: [],
        docMeta: {},
        currentWorkspaceId: 'ws-personal',
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onCreateFolder: vi.fn(),
        onDeleteFolder: vi.fn(),
        onSwitchWorkspace: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick(30);

    // 側邊欄頂部標題必須顯示目標空間「個人空間」，絕不可被舊空間名稱「自己的房間」覆蓋
    const headerWsName = container.querySelector('.nui-ws-name')?.textContent?.trim();
    expect(headerWsName).toBe('個人空間');

    // 展開側邊欄工作區切換下拉選單驗證頂部名稱與每個選項名稱皆獨立隔離
    const wsTrigger = container.querySelector('.nraft-sidebar__ws-trigger') as HTMLButtonElement;
    expect(wsTrigger).not.toBeNull();
    wsTrigger.click();
    await waitNextTick(30);

    const dropdown = container.querySelector('.nui-ws-switcher-dropdown') as HTMLElement | null;
    expect(dropdown).not.toBeNull();
    expect(dropdown!.querySelector('.ws-current-name')?.textContent?.trim()).toBe('個人空間');

    const dropdownItems = Array.from(dropdown!.querySelectorAll('.ws-dropdown-item')) as HTMLElement[];
    const activeItems = dropdownItems.filter((el) => el.classList.contains('active'));
    expect(activeItems).toHaveLength(1);
    expect(activeItems[0].querySelector('.ws-item-name')?.textContent?.trim()).toBe('個人空間');
    expect(activeItems[0].querySelector('.ws-check')).not.toBeNull();

    const rootOption = dropdownItems.find(
      (el) => el.querySelector('.ws-item-name')?.textContent?.trim() === '自己的房間'
    );
    expect(rootOption).toBeDefined();
    expect(rootOption!.classList.contains('active')).toBe(false);
    expect(rootOption!.querySelector('.ws-check')).toBeNull();

    // 追加驗證非預設命名工作區（研發小組）同樣不會在過渡幀套用舊 meta.name 或誤落入預設字串
    unmount();
    unmountFn = null;

    const { container: teamContainer, unmount: unmountTeam } = mountComponent(
      h(Sidebar, {
        folders: [],
        docMeta: {},
        currentWorkspaceId: 'ws-team',
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onCreateFolder: vi.fn(),
        onDeleteFolder: vi.fn(),
        onSwitchWorkspace: vi.fn(),
      })
    );
    unmountFn = unmountTeam;
    await waitNextTick(30);

    expect(teamContainer.querySelector('.nui-ws-name')?.textContent?.trim()).toBe('研發小組');
    (teamContainer.querySelector('.nraft-sidebar__ws-trigger') as HTMLButtonElement).click();
    await waitNextTick(30);

    const teamDropdown = teamContainer.querySelector('.nui-ws-switcher-dropdown') as HTMLElement;
    expect(teamDropdown.querySelector('.ws-current-name')?.textContent?.trim()).toBe('研發小組');
    const teamActive = Array.from(teamDropdown.querySelectorAll('.ws-dropdown-item')).filter((el) =>
      el.classList.contains('active')
    );
    expect(teamActive).toHaveLength(1);
    expect(teamActive[0].querySelector('.ws-item-name')?.textContent?.trim()).toBe('研發小組');
  });
});
