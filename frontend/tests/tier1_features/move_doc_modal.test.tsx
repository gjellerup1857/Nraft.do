import { h } from 'preact';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from 'preact';
import { MoveDocModal } from '../../src/components/Navigation/MoveDocModal';
import { ContextMenu } from '../../src/components/Common/ContextMenu';
import { ApiService } from '../../src/services/api';
import { Folder, WorkspaceItem } from '../../src/types';
import { waitNextTick } from '../test_helpers';

describe('移動文件至資料夾與跨工作區模態窗測試套件 (MoveDocModal)', () => {
  let container: HTMLDivElement;

  const mockWorkspaces: WorkspaceItem[] = [
    { id: 'ws-1', name: '自己的房間', type: 'personal', role: 'owner', memberCount: 1 },
    { id: 'ws-2', name: '研發小組', type: 'team', role: 'editor', memberCount: 3 },
  ];

  const mockFoldersWs1: Folder[] = [
    { id: 'f-1', name: '1.ai skill' },
    { id: 'f-2', name: '我的', parentId: undefined },
    { id: 'f-2-1', name: 'Code 收集區', parentId: 'f-2' },
  ];

  const mockFoldersWs2: Folder[] = [
    { id: 'f-ws2-1', name: '研發專案' },
  ];

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);

    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue(mockWorkspaces);
    vi.spyOn(ApiService, 'getMeta').mockImplementation(async (wsId: string) => {
      if (wsId === 'ws-2') {
        return { folders: mockFoldersWs2 } as any;
      }
      return { folders: mockFoldersWs1 } as any;
    });
    vi.spyOn(ApiService, 'moveDoc').mockResolvedValue({
      success: true,
      document: { id: 'doc-1', title: '後台導入AI', folderId: 'f-1', workspaceId: 'ws-1' } as any,
      targetWorkspaceId: 'ws-1',
      targetFolderId: 'f-1',
    });
  });

  afterEach(() => {
    render(null, container);
    container.remove();
    vi.restoreAllMocks();
  });

  it('TC-MOVE-01: 預設呈現圖 2 規格：標題「移動至...」、「另一個工作區」按鈕與資料夾樹狀清單', async () => {
    render(
      h(MoveDocModal, {
        isOpen: true,
        docId: 'doc-1',
        docTitle: '後台導入AI',
        sourceWorkspaceId: 'ws-1',
        currentFolderId: '',
        onClose: vi.fn(),
      }),
      container
    );

    await waitNextTick();
    await waitNextTick();

    // 1. 驗證標題
    const title = container.querySelector('.nui-move-modal__title');
    expect(title?.textContent).toBe('移動至...');

    // 2. 驗證最上方「另一個工作區」選項
    const actionItem = container.querySelector('.nui-move-action-item');
    expect(actionItem).not.toBeNull();
    expect(actionItem?.textContent).toContain('另一個工作區');
    expect(actionItem?.textContent).toContain('自己的房間');

    // 3. 驗證資料夾分組標題
    const sectionTitle = container.querySelector('.nui-move-section-title');
    expect(sectionTitle?.textContent).toBe('資料夾');

    // 4. 驗證「未分類」選項
    const folderItems = container.querySelectorAll('.nui-move-folder-item');
    expect(folderItems.length).toBeGreaterThanOrEqual(1);
    expect(folderItems[0].textContent).toContain('未分類');

    // 5. 驗證底部「取消」與「選取」按鈕
    const cancelBtn = container.querySelector('.nui-btn--cancel');
    const selectBtn = container.querySelector('.nui-btn--select');
    expect(cancelBtn?.textContent).toBe('取消');
    expect(selectBtn?.textContent).toBe('選取');
  });

  it('TC-MOVE-02: 點選特定資料夾項目能切換選中狀態 (selected class)', async () => {
    render(
      h(MoveDocModal, {
        isOpen: true,
        docId: 'doc-1',
        docTitle: '後台導入AI',
        sourceWorkspaceId: 'ws-1',
        currentFolderId: '',
        onClose: vi.fn(),
      }),
      container
    );

    await waitNextTick();
    await waitNextTick();

    const folderItems = container.querySelectorAll('.nui-move-folder-item');
    // 點選第二個資料夾 (1.ai skill)
    (folderItems[1] as HTMLElement).click();
    await waitNextTick();

    expect(folderItems[1].classList.contains('nui-move-folder-item--selected')).toBe(true);
    expect(folderItems[0].classList.contains('nui-move-folder-item--selected')).toBe(false);
  });

  it('TC-MOVE-03: 點擊「另一個工作區」切換至圖 3 視圖，完整列出使用者參與的工作區清單', async () => {
    render(
      h(MoveDocModal, {
        isOpen: true,
        docId: 'doc-1',
        docTitle: '後台導入AI',
        sourceWorkspaceId: 'ws-1',
        currentFolderId: '',
        onClose: vi.fn(),
      }),
      container
    );

    await waitNextTick();
    await waitNextTick();

    // 點擊「另一個工作區」
    const actionItem = container.querySelector('.nui-move-action-item') as HTMLElement;
    actionItem.click();
    await waitNextTick();

    // 驗證標題仍為「移動至...」，並出現返回按鈕
    expect(container.querySelector('.nui-move-modal__title')?.textContent).toBe('移動至...');
    expect(container.querySelector('.nui-move-back-btn')).not.toBeNull();

    // 驗證分組標題
    expect(container.querySelector('.nui-move-section-title')?.textContent).toContain('可用的工作區空間');

    // 驗證工作區列表包含「自己的房間」與「研發小組」
    const wsItems = container.querySelectorAll('.nui-move-ws-item');
    expect(wsItems.length).toBe(2);
    expect(wsItems[0].textContent).toContain('自己的房間');
    expect(wsItems[0].textContent).toContain('目前空間');
    expect(wsItems[1].textContent).toContain('研發小組');
  });

  it('TC-MOVE-04: 選取另外一個工作區 (研發小組) 後，自動進入該工作區的資料夾結構', async () => {
    render(
      h(MoveDocModal, {
        isOpen: true,
        docId: 'doc-1',
        docTitle: '後台導入AI',
        sourceWorkspaceId: 'ws-1',
        currentFolderId: '',
        onClose: vi.fn(),
      }),
      container
    );

    await waitNextTick();
    await waitNextTick();

    // 進入工作區列表
    (container.querySelector('.nui-move-action-item') as HTMLElement).click();
    await waitNextTick();

    // 點擊「研發小組」
    const wsItems = container.querySelectorAll('.nui-move-ws-item');
    (wsItems[1] as HTMLElement).click();
    await waitNextTick();
    await waitNextTick();

    // 驗證已切回資料夾結構視圖，且上方標籤顯示為「研發小組」
    expect(container.querySelector('.nui-move-current-ws-badge')?.textContent).toBe('研發小組');

    // 驗證資料夾列表加載出研發小組的「研發專案」
    const folderNames = Array.from(container.querySelectorAll('.nui-move-folder-name')).map(
      (el) => el.textContent
    );
    expect(folderNames).toContain('未分類');
    expect(folderNames).toContain('研發專案');
  });

  it('TC-MOVE-05: 點擊「選取」按鈕觸發 ApiService.moveDoc 並回呼 onSuccess 與 onClose', async () => {
    const onClose = vi.fn();
    const onSuccess = vi.fn();

    render(
      h(MoveDocModal, {
        isOpen: true,
        docId: 'doc-1',
        docTitle: '後台導入AI',
        sourceWorkspaceId: 'ws-1',
        currentFolderId: '',
        onClose,
        onSuccess,
      }),
      container
    );

    await waitNextTick();
    await waitNextTick();

    // 選取第一個自訂資料夾
    const folderItems = container.querySelectorAll('.nui-move-folder-item');
    (folderItems[1] as HTMLElement).click();
    await waitNextTick();

    // 點擊「選取」
    const selectBtn = container.querySelector('.nui-btn--select') as HTMLButtonElement;
    selectBtn.click();
    await waitNextTick();

    expect(ApiService.moveDoc).toHaveBeenCalledWith('ws-1', 'doc-1', 'ws-1', 'f-1');
    expect(onSuccess).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('TC-MOVE-06: ContextMenu 右鍵選單之「移動」按鈕點擊觸發 onOpenMoveModal', () => {
    const onOpenMoveModal = vi.fn();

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
        folders: mockFoldersWs1,
        onOpenInNewTab: vi.fn(),
        onCopyLink: vi.fn(),
        onMoveToFolder: vi.fn(),
        onOpenMoveModal,
        onDelete: vi.fn(),
      }),
      container
    );

    const menuItems = Array.from(container.querySelectorAll('.nraft-context-menu__item'));
    const moveItem = menuItems.find((el) => el.textContent?.trim() === '移動') as HTMLElement;
    expect(moveItem).not.toBeNull();

    moveItem.click();
    expect(onOpenMoveModal).toHaveBeenCalledWith(
      expect.objectContaining({ targetId: 'doc-1', title: '測試文檔' })
    );
  });
});
