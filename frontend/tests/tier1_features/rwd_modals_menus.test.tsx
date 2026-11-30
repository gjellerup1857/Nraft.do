import { h, render } from 'preact';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { MoveDocModal } from '../../src/components/Navigation/MoveDocModal';
import { WorkspaceSettings } from '../../src/components/Settings/WorkspaceSettings';
import { CreateWorkspaceModal } from '../../src/components/Workspace/CreateWorkspaceModal';
import { ContextMenu } from '../../src/components/Common/ContextMenu';
import { contextMenuState, showWorkspaceSettingsModal, showCreateWorkspaceModal } from '../../src/state/ui';
import { ApiService } from '../../src/services/api';
import { waitNextTick } from '../test_helpers';
import fs from 'fs';
import path from 'path';

describe('Worker 6: 模態窗與浮層選單全自適應測試套件 (RWD Modals & Menus)', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);

    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([
      { id: 'ws-1', name: '預設工作區', type: 'personal', role: 'owner', memberCount: 1 },
    ]);
    vi.spyOn(ApiService, 'getMeta').mockResolvedValue({
      folders: [{ id: 'f-1', name: '專案文件' }],
    } as any);
  });

  afterEach(() => {
    render(null, container);
    container.remove();
    vi.restoreAllMocks();
  });

  describe('TC-RWD-MODAL-01: MoveDocModal 具備移動端底部抽屜 (Bottom Sheet) 規格與把手結構', () => {
    it('應渲染 .nui-modal-sheet-handle 把手膠囊以支援手機端底部抽屜體驗', async () => {
      render(
        h(MoveDocModal, {
          isOpen: true,
          docId: 'doc-1',
          docTitle: '測試文件',
          sourceWorkspaceId: 'ws-1',
          onClose: vi.fn(),
        }),
        container
      );

      await waitNextTick();
      await waitNextTick();

      const modal = container.querySelector('.nui-move-modal');
      expect(modal).not.toBeNull();

      // 驗證底部抽屜指示條 handle
      const sheetHandle = container.querySelector('.nui-modal-sheet-handle');
      expect(sheetHandle).not.toBeNull();

      // 驗證主要操作按鈕
      const cancelBtn = container.querySelector('.nui-btn--cancel');
      const selectBtn = container.querySelector('.nui-btn--select');
      expect(cancelBtn).not.toBeNull();
      expect(selectBtn).not.toBeNull();
    });
  });

  describe('TC-RWD-MODAL-02: WorkspaceSettings 支援手機端 Master-Detail 導航架構', () => {
    it('點選設定子項目應切換至 .nraft-settings-layout--subpage-open，且具備返回按鈕', async () => {
      const onClose = vi.fn();
      render(
        h(WorkspaceSettings, {
          onClose,
          onSaveAiSettings: vi.fn(),
        }),
        container
      );

      await waitNextTick();

      const layout = container.querySelector('.nraft-settings-layout');
      expect(layout).not.toBeNull();
      expect(layout?.classList.contains('nraft-settings-layout--subpage-open')).toBe(false);

      // 驗證手機端頂部導覽列存在於 DOM，且預設/平板/桌面 CSS 正確隱藏以避免出現多餘 X 按鈕
      const mobileHeader = container.querySelector('.nraft-settings-sidebar__mobile-header');
      expect(mobileHeader).not.toBeNull();

      const mainScss = fs.readFileSync(path.resolve(__dirname, '../../src/styles/main.scss'), 'utf-8');
      const rwdModalsScss = fs.readFileSync(path.resolve(__dirname, '../../src/styles/_rwd_modals.scss'), 'utf-8');
      expect(mainScss).toMatch(/&__mobile-header\s*\{\s*display:\s*none;/);
      expect(rwdModalsScss).toMatch(/@include tablet[\s\S]*?\.nraft-settings-sidebar__mobile-header[\s\S]*?display:\s*none\s*!important;/);
      expect(rwdModalsScss).toMatch(/@include desktop[\s\S]*?\.nraft-settings-sidebar__mobile-header[\s\S]*?display:\s*none\s*!important;/);

      // 點擊「範本」nav item
      const navItems = container.querySelectorAll('.nraft-settings-nav-item');
      expect(navItems.length).toBeGreaterThan(0);
      (navItems[0] as HTMLButtonElement).click();

      await waitNextTick();

      // 驗證 layout 進入子頁面開啟狀態
      expect(layout?.classList.contains('nraft-settings-layout--subpage-open')).toBe(true);

      // 驗證返回按鈕存在且點擊後返回設定清單
      const backBtn = container.querySelector('.nraft-settings-mobile-back-btn') as HTMLButtonElement;
      expect(backBtn).not.toBeNull();

      backBtn.click();
      await waitNextTick();

      expect(layout?.classList.contains('nraft-settings-layout--subpage-open')).toBe(false);
    });
  });

  describe('TC-RWD-MODAL-03: ContextMenu 具備全邊界碰撞防溢出與手機端 Action Sheet 支援', () => {
    it('當右鍵點擊座標超出螢幕時，應被防禦限制於安全邊界內', () => {
      Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 800 });
      Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: 600 });

      // 模擬點擊在視窗右下角外部 (例如 x: 850, y: 650)
      render(
        h(ContextMenu, {
          state: {
            visible: true,
            x: 850,
            y: 650,
            type: 'doc',
            targetId: 'doc-1',
            title: '測試文檔',
          },
          folders: [],
          onOpenInNewTab: vi.fn(),
          onCopyLink: vi.fn(),
          onMoveToFolder: vi.fn(),
          onDelete: vi.fn(),
        }),
        container
      );

      const menu = container.querySelector('.nraft-context-menu') as HTMLElement;
      expect(menu).not.toBeNull();

      const left = parseInt(menu.style.left, 10);
      const top = parseInt(menu.style.top, 10);

      // 800 - 180 - 12 = 608
      expect(left).toBeLessThanOrEqual(608);
      // 600 - 240 - 12 = 348
      expect(top).toBeLessThanOrEqual(348);
    });

    it('當右鍵座標為負值時，應被限制在不小於 12px 的安全距離', () => {
      render(
        h(ContextMenu, {
          state: {
            visible: true,
            x: -50,
            y: -20,
            type: 'doc',
            targetId: 'doc-1',
            title: '測試文檔',
          },
          folders: [],
          onOpenInNewTab: vi.fn(),
          onCopyLink: vi.fn(),
          onMoveToFolder: vi.fn(),
          onDelete: vi.fn(),
        }),
        container
      );

      const menu = container.querySelector('.nraft-context-menu') as HTMLElement;
      expect(menu).not.toBeNull();

      const left = parseInt(menu.style.left, 10);
      const top = parseInt(menu.style.top, 10);

      expect(left).toBeGreaterThanOrEqual(12);
      expect(top).toBeGreaterThanOrEqual(12);
    });

    it('應具備手機端背景遮罩 .nraft-context-menu-backdrop 與把手 .nui-modal-sheet-handle', () => {
      render(
        h(ContextMenu, {
          state: {
            visible: true,
            x: 100,
            y: 100,
            type: 'doc',
            targetId: 'doc-1',
            title: '測試文檔',
          },
          folders: [],
          onOpenInNewTab: vi.fn(),
          onCopyLink: vi.fn(),
          onMoveToFolder: vi.fn(),
          onDelete: vi.fn(),
        }),
        container
      );

      const backdrop = container.querySelector('.nraft-context-menu-backdrop') as HTMLElement;
      expect(backdrop).not.toBeNull();

      const handle = container.querySelector('.nui-modal-sheet-handle');
      expect(handle).not.toBeNull();

      // 點擊遮罩應關閉選單 (contextMenuState.value 設為 null)
      contextMenuState.value = { visible: true, x: 100, y: 100, type: 'doc', targetId: 'doc-1', title: '測試' };
      backdrop.click();
      expect(contextMenuState.value).toBeNull();
    });
  });

  describe('TC-RWD-MODAL-04: SCSS 樣式檔 _rwd_modals.scss 完整性驗證', () => {
    it('應包含 mobile 與 tablet 斷點對模態窗與浮層選單之樣式適配定義', () => {
      const scssPath = path.resolve(__dirname, '../../src/styles/_rwd_modals.scss');
      const content = fs.readFileSync(scssPath, 'utf-8');

      expect(content).toContain('@use \'./breakpoints\'');
      expect(content).toContain('.nui-modal-sheet-handle');
      expect(content).toContain('.nui-settings-dialog-card');
      expect(content).toContain('.nui-move-modal');
      expect(content).toContain('.nraft-context-menu');
      expect(content).toContain('.nraft-context-menu-backdrop');
      expect(content).toContain('@include mobile');
      expect(content).toContain('@include tablet');
      expect(content).toContain('rwdSheetSlideUp');
    });
  });

  describe('TC-RWD-MODAL-05: 工作區設定下拉選單、線段交換 icon、建立空間彈窗層級與畫布底部膠囊驗證', () => {
    it('WorkspaceSettings 內工作區下拉選單應正確開關，且更換頭像按鈕使用交換線段圖標', async () => {
      render(
        h(WorkspaceSettings, {
          onClose: vi.fn(),
          onSaveAiSettings: vi.fn(),
          onSwitchWorkspace: vi.fn(),
        }),
        container
      );

      await waitNextTick();
      const navTexts = Array.from(container.querySelectorAll('.nraft-settings-nav-item')).map((el) =>
        el.textContent?.trim()
      );
      expect(navTexts).not.toContain('範本');

      // 1. 驗證大頭像右下角更換按鈕不包含相機 path，而是雙向交換箭頭
      const cameraBtn = container.querySelector('.nraft-settings-camera-btn');
      expect(cameraBtn).not.toBeNull();
      const cameraSvg = cameraBtn?.querySelector('svg');
      expect(cameraSvg).not.toBeNull();
      // 不包含相機 circle cx="12" cy="13"
      expect(cameraBtn?.querySelector('circle')).toBeNull();
      // 包含雙向交換箭頭路徑
      expect(cameraBtn?.innerHTML).toContain('M8 3L4 7l4 4');

      // 2. 點擊工作區名稱應展開下拉選單
      const wsSelect = container.querySelector('.nraft-settings-sidebar__ws-select') as HTMLElement;
      expect(wsSelect).not.toBeNull();

      // 預設關閉
      expect(container.querySelector('.nraft-settings-ws-dropdown')).toBeNull();

      // 點擊展開
      wsSelect.click();
      await waitNextTick();

      const dropdown = container.querySelector('.nraft-settings-ws-dropdown');
      expect(dropdown).not.toBeNull();
      expect(dropdown?.querySelector('.ws-dropdown-list')).not.toBeNull();
      expect(dropdown?.querySelector('.ws-dropdown-divider')).not.toBeNull();
      expect(dropdown?.querySelector('.ws-dropdown-create-btn')).not.toBeNull();

      // 3. 再次點擊應關閉
      wsSelect.click();
      await waitNextTick();
      expect(container.querySelector('.nraft-settings-ws-dropdown')).toBeNull();
    });

    it('CreateWorkspaceModal 應具備 nui-modal-overlay--topmost 與 nui-create-ws-overlay 類別以確保置於最頂層', () => {
      render(
        h(CreateWorkspaceModal, {
          onClose: vi.fn(),
          onWorkspaceCreated: vi.fn(),
        }),
        container
      );

      const overlay = container.querySelector('.nui-modal-overlay');
      expect(overlay).not.toBeNull();
      expect(overlay?.classList.contains('nui-modal-overlay--topmost')).toBe(true);
      expect(overlay?.classList.contains('nui-create-ws-overlay')).toBe(true);
      const modal = container.querySelector('.nui-create-ws-modal');
      expect(modal).not.toBeNull();
    });

    it('TC-RWD-MODAL-06: 點擊 Create a new space 時應自動關閉 WorkspaceSettingsModal，徹底避免雙層 Modal 疊加滲透露出破圖殘影', async () => {
      showWorkspaceSettingsModal.value = true;
      showCreateWorkspaceModal.value = false;

      render(
        h(WorkspaceSettings, {
          onClose: vi.fn(),
          onSaveAiSettings: vi.fn(),
        }),
        container
      );

      await waitNextTick();

      // 展開工作區下拉選單
      const wsSelect = container.querySelector('.nraft-settings-sidebar__ws-select') as HTMLElement;
      expect(wsSelect).not.toBeNull();
      wsSelect.click();
      await waitNextTick();

      // 點擊「Create a new space」按鈕
      const createBtn = container.querySelector('.ws-dropdown-create-btn') as HTMLElement;
      expect(createBtn).not.toBeNull();
      createBtn.click();
      await waitNextTick();

      // 驗證工作區設定彈窗信號已關閉，而建立新空間彈窗信號已開啟
      expect(showWorkspaceSettingsModal.value).toBe(false);
      expect(showCreateWorkspaceModal.value).toBe(true);
    });
  });
});
