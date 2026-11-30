import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { h, render } from 'preact';
import '../test_helpers';
import { App } from '../../src/app';
import { TabBar } from '../../src/components/Layout/TabBar';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import { currentWorkspaceId, token } from '../../src/state/auth';
import { currentDoc, currentDocRole, docBreadcrumbs, workspaceMeta } from '../../src/state/docs';
import {
  activeFolderId,
  activeTabId,
  activeView,
  isSharedDocView,
  openTabs,
  showWorkspaceSettingsModal,
  sidebarCollapsed,
} from '../../src/state/ui';
import { Document } from '../../src/types';

describe('Workspace Settings Modal & No Breadcrumb/Blank-View Regression Suite', () => {
  let container: HTMLDivElement;

  const sampleDoc: Document = {
    id: 'doc-settings-test',
    title: '自然語言查詢',
    blocks: [{ id: 'b-1', type: 'paragraph', content: '測試正文內容' }],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    localStorage.clear();
    if (typeof window !== 'undefined') {
      window.location.hash = '';
    }
    token.value = 'test-jwt-token';
    currentWorkspaceId.value = 'ws-settings-test';
    isSharedDocView.value = false;
    sidebarCollapsed.value = false;
    showWorkspaceSettingsModal.value = false;
    activeFolderId.value = 'all';
    docBreadcrumbs.value = [];
    openTabs.value = [{ id: 'tab-all', title: '所有文件', type: 'all', closable: false }];
    activeTabId.value = 'tab-all';
    currentDoc.value = null;
    currentDocRole.value = 'owner';
    activeView.value = 'explorer';
    workspaceMeta.value = {
      workspaceId: 'ws-settings-test',
      name: '個人空間',
      folders: [],
      docMeta: {
        [sampleDoc.id]: {
          id: sampleDoc.id,
          title: sampleDoc.title,
          folderId: '',
          createdAt: sampleDoc.createdAt,
          updatedAt: sampleDoc.updatedAt,
        },
      },
    } as any;

    vi.spyOn(LocalDocStore, 'pruneExpiredDocs').mockResolvedValue(0);
    vi.spyOn(LocalDocStore, 'pruneRemovedWorkspaceDocs').mockResolvedValue(0);
    vi.spyOn(LocalDocStore, 'putBatch').mockResolvedValue(undefined);
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getMeta').mockResolvedValue(workspaceMeta.value as any);
    vi.spyOn(ApiService, 'getTrash').mockResolvedValue({ docs: [] } as any);
    vi.spyOn(ApiService, 'getRecentDocs').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getGraph').mockResolvedValue({ nodes: [], edges: [] } as any);
    vi.spyOn(ApiService, 'getMindmap').mockResolvedValue(null as any);
  });

  afterEach(() => {
    render(null, container);
    container.remove();
    vi.restoreAllMocks();
    localStorage.clear();
    if (typeof window !== 'undefined') {
      window.location.hash = '';
    }
    showWorkspaceSettingsModal.value = false;
    activeView.value = 'explorer';
    currentDoc.value = null;
  });

  it('TC-SETTINGS-MODAL-01: TabBar 絕不會在麵包屑或分頁條顯示「工作區設定」', async () => {
    activeView.value = 'settings';
    openTabs.value = [
      { id: 'tab-all', title: '所有文件', type: 'all', closable: false },
      { id: 'tab-settings', title: '工作區設定', type: 'settings', closable: true },
    ];

    render(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
        onSelectDoc: vi.fn(),
      }),
      container
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(container.querySelector('nav[aria-label="Settings breadcrumbs"]')).toBeFalsy();
    expect(container.textContent || '').not.toContain('工作區設定');
  });

  it('TC-SETTINGS-MODAL-02: 在編輯器開啟狀態下收到 activeView=settings 時維持原文件背景並以彈窗開啟工作區設定', async () => {
    render(h(App, {}), container);
    await new Promise((r) => setTimeout(r, 40));

    // 進入文件編輯器閱讀/編輯頁
    currentDoc.value = sampleDoc;
    activeView.value = 'editor';
    await new Promise((r) => setTimeout(r, 20));
    expect(container.querySelector('.nraft-editor-container')).toBeTruthy();

    // 模擬歷史殘留路徑或外部誤切入 activeView = 'settings'
    activeView.value = 'settings';
    await new Promise((r) => setTimeout(r, 30));

    // 1. 應立即開啟 Modal 彈窗，絕不變白屏也絕不隱藏側邊欄與編輯器內容
    expect(showWorkspaceSettingsModal.value).toBe(true);
    expect(container.querySelector('.nui-modal-overlay .nui-settings-dialog-card')).toBeTruthy();
    expect(container.querySelector('.nraft-app__sidebar')).toBeTruthy();
    expect(container.querySelector('.nraft-editor-container')).toBeTruthy();

    // 2. 背景視圖應維持原編輯器，且頂部麵包屑維持原本檔案路徑（「所有文件 > 自然語言查詢」），絕不出現「工作區設定」
    expect(activeView.value).toBe('editor');
    const breadcrumbNav = container.querySelector('nav[aria-label="Breadcrumbs"]');
    expect(breadcrumbNav).toBeTruthy();
    expect(breadcrumbNav?.textContent || '').toContain('自然語言查詢');
    expect(breadcrumbNav?.textContent || '').not.toContain('工作區設定');
    expect(container.querySelector('nav[aria-label="Settings breadcrumbs"]')).toBeFalsy();
  });

  it('TC-SETTINGS-MODAL-03: URL Hash 為 #view=settings 時自動清回有效背景並彈出工作區設定視窗', async () => {
    window.location.hash = '#view=settings';
    localStorage.setItem('nraft_last_view', 'settings');

    render(h(App, {}), container);
    await new Promise((r) => setTimeout(r, 50));

    expect(showWorkspaceSettingsModal.value).toBe(true);
    expect(container.querySelector('.nui-modal-overlay .nui-settings-dialog-card')).toBeTruthy();
    expect(container.querySelector('.nraft-app__sidebar')).toBeTruthy();
    expect(activeView.value).toBe('explorer');
    expect(window.location.hash).not.toBe('#view=settings');
    expect(localStorage.getItem('nraft_last_view')).not.toBe('settings');
    expect(container.querySelector('nav[aria-label="Settings breadcrumbs"]')).toBeFalsy();
  });
});
