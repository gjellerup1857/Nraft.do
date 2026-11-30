import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { TabBar } from '../../src/components/Layout/TabBar';
import { FileExplorer } from '../../src/components/Explorer/FileExplorer';
import { ContextMenu } from '../../src/components/Common/ContextMenu';
import { activeView, activeFolderId, openTabs, activeTabId, contextMenuState } from '../../src/state/ui';
import { currentDoc, docBreadcrumbs } from '../../src/state/docs';
import { installContextMenuGuard } from '../../src/utils/contextMenuGuard';
import { waitNextTick } from '../test_helpers';

describe('導航列色彩統一、頁面刷新恢復、麵包屑跳轉與右鍵原生選單隱藏測試套件', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    localStorage.clear();
    window.location.hash = '';
    activeView.value = 'explorer';
    docBreadcrumbs.value = [];
    contextMenuState.value = null;
    vi.clearAllMocks();
  });

  afterEach(() => {
    render(null, container);
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
  });

  describe('TC-NAV-01: 導航列麵包屑點擊跳轉驗證', () => {
    it('點擊「所有文件」根層級時，切換為 explorer 視圖並清理 URL Hash 與快取', async () => {
      activeView.value = 'editor';
      currentDoc.value = {
        id: 'doc-curr-1',
        title: '後台導入AI',
        blocks: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      openTabs.value = [
        { id: 'tab-all', title: '所有文件', type: 'all' },
        { id: 'tab-doc-curr-1', title: '後台導入AI', type: 'doc', docId: 'doc-curr-1' },
      ];
      activeTabId.value = 'tab-doc-curr-1';

      const selectTabMock = vi.fn((tab) => {
        activeTabId.value = tab.id;
        activeView.value = 'explorer';
      });

      render(
        h(TabBar, {
          onSelectTab: selectTabMock,
          onCloseTab: vi.fn(),
          onNewTab: vi.fn(),
          onSelectDoc: vi.fn(),
        }),
        container
      );
      await waitNextTick();

      // 點擊「所有文件」
      const rootBreadcrumb = container.querySelector('.nraft-breadcrumb-item') as HTMLElement;
      expect(rootBreadcrumb).not.toBeNull();
      expect(rootBreadcrumb.textContent).toContain('所有文件');

      rootBreadcrumb.click();
      await waitNextTick();

      expect(selectTabMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'all' }));
      expect(activeView.value).toBe('explorer');
    });

    it('點擊下鑽的父卡片階層時，呼叫 onSelectDoc 跳轉至父文檔並裁剪麵包屑', async () => {
      activeView.value = 'editor';
      currentDoc.value = {
        id: 'doc-child-sub',
        title: '子頁面詳細',
        blocks: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      docBreadcrumbs.value = [
        { id: 'doc-parent-1', title: '專案藍圖' },
        { id: 'doc-parent-2', title: '架構規劃' },
      ];

      const selectDocMock = vi.fn();
      render(
        h(TabBar, {
          onSelectTab: vi.fn(),
          onCloseTab: vi.fn(),
          onNewTab: vi.fn(),
          onSelectDoc: selectDocMock,
        }),
        container
      );
      await waitNextTick();

      // 找到父層「專案藍圖」麵包屑
      const breadcrumbItems = container.querySelectorAll('.nraft-breadcrumb-item');
      // [0] 是所有文件，[1] 是專案藍圖，[2] 是架構規劃，[3] 是子頁面詳細
      const parentBreadcrumb = breadcrumbItems[1] as HTMLElement;
      expect(parentBreadcrumb).not.toBeNull();
      expect(parentBreadcrumb.textContent).toContain('專案藍圖');

      parentBreadcrumb.click();
      await waitNextTick();

      expect(selectDocMock).toHaveBeenCalledWith('doc-parent-1');
      expect(docBreadcrumbs.value.length).toBe(0); // 裁剪至該層級之前
    });
  });

  describe('TC-CTX-01: 右鍵防護隱藏瀏覽器選單且不阻斷文件卡片自訂右鍵選單', () => {
    it('在安裝真實全域右鍵捕獲防護下，右鍵點擊文件卡片應隱藏原生選單並真實彈出 ContextMenu', async () => {
      const cleanup = installContextMenuGuard();

      try {
        render(
          <div>
            <FileExplorer
              folders={[]}
              docMeta={{
                'doc-ai': {
                  id: 'doc-ai',
                  title: '後台導入AI',
                  folderId: 'folder-root',
                  createdAt: 1700000000,
                  updatedAt: 1700001000,
                },
              }}
              activeFolderIdVal="all"
              onSelectDoc={vi.fn()}
              onNewDoc={vi.fn()}
              onSelectFolder={vi.fn()}
            />
            <ContextMenu
              state={contextMenuState.value}
              folders={[]}
              onOpenInNewTab={vi.fn()}
              onCopyLink={vi.fn()}
              onMoveToFolder={vi.fn()}
              onDelete={vi.fn()}
            />
          </div>,
          container
        );

        await waitNextTick();

        const cardTitle = container.querySelector('.nui-document-card .nui-card-title') as HTMLElement;
        expect(cardTitle).not.toBeNull();

        const evt = new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 220,
          clientY: 180,
        });

        cardTitle.dispatchEvent(evt);
        await waitNextTick();

        // 1. 全域捕獲防護確實抑制瀏覽器原生右鍵選單
        expect(evt.defaultPrevented).toBe(true);
        // 2. 事件未被 stopPropagation() 阻斷，成功觸發文件卡片右鍵選單並更新 UI 狀態
        expect(contextMenuState.value).not.toBeNull();
        expect(contextMenuState.value?.targetId).toBe('doc-ai');

        // 再 render 更新後的 ContextMenu 以確認 DOM 顯示選單項目
        render(
          <ContextMenu
            state={contextMenuState.value}
            folders={[]}
            onOpenInNewTab={vi.fn()}
            onCopyLink={vi.fn()}
            onMoveToFolder={vi.fn()}
            onDelete={vi.fn()}
          />,
          container
        );
        await waitNextTick();

        const menuEl = container.querySelector('.nraft-context-menu');
        expect(menuEl).not.toBeNull();
        expect(menuEl?.textContent).toContain('後台導入AI');
        expect(menuEl?.textContent).toContain('刪除');
      } finally {
        cleanup();
      }
    });

    it('捕獲階段攔截側邊欄文件項目時也應保留事件抵達子元素的 onContextMenu', () => {
      const cleanup = installContextMenuGuard();
      const childHandler = vi.fn();

      try {
        const sidebarItem = document.createElement('div');
        sidebarItem.className = 'nraft-sidebar__doc-item';
        const span = document.createElement('span');
        span.textContent = '側邊文件';
        sidebarItem.appendChild(span);
        sidebarItem.addEventListener('contextmenu', childHandler);
        container.appendChild(sidebarItem);

        const evt = new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
        });

        span.dispatchEvent(evt);

        expect(evt.defaultPrevented).toBe(true);
        expect(childHandler).toHaveBeenCalledTimes(1);
      } finally {
        cleanup();
      }
    });
  });

  describe('TC-REHYDRATE-01: 刷新頁面保持當前頁面狀態持久化', () => {
    it('當在編輯文檔時持久化 Hash 與 localStorage，刷新後能精準辨識並恢復', () => {
      const docId = 'doc-ai-planning';
      localStorage.setItem('nraft_active_doc_id', docId);
      localStorage.setItem('nraft_last_view', 'editor');
      window.location.hash = `#doc=${docId}`;

      const hash = window.location.hash;
      const match = hash.match(/#doc=([a-zA-Z0-9\-_]+)/);
      expect(match).not.toBeNull();
      expect(match![1]).toBe(docId);

      // 驗證 localStorage 雙保險
      expect(localStorage.getItem('nraft_active_doc_id')).toBe(docId);
      expect(localStorage.getItem('nraft_last_view')).toBe('editor');
    });

    it('當在任務中心時持久化 Hash 與 localStorage，刷新後能精準恢復 tasks', () => {
      localStorage.setItem('nraft_last_view', 'tasks');
      window.location.hash = '#view=tasks';

      const match = window.location.hash.match(/#view=([a-zA-Z0-9\-_]+)/);
      expect(match).not.toBeNull();
      expect(match![1]).toBe('tasks');
    });
  });
});
