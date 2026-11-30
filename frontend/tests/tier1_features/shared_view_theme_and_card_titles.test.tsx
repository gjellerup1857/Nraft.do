import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import * as fs from 'fs';
import * as path from 'path';
import '../test_helpers';
import { TabBar } from '../../src/components/Layout/TabBar';
import { CardBlockItem } from '../../src/components/Editor/CardBlockItem';
import { PageBlockItem } from '../../src/components/Editor/PageBlockItem';
import { OutlineSidebar } from '../../src/components/Editor/OutlineSidebar';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { App } from '../../src/app';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import { token, currentWorkspaceId } from '../../src/state/auth';
import { appTheme, isSharedDocView } from '../../src/state/ui';
import {
  workspaceMeta,
  currentDoc,
  currentDocRole,
  docBreadcrumbs,
  sharedDocsCache,
  mergeSharedDocs,
} from '../../src/state/docs';
import { Block, Document } from '../../src/types';
import { waitNextTick } from '../test_helpers';

describe('分享連結預設淺色模式、卡片深色對比與子卡片名稱預覽驗證', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    localStorage.removeItem('nraft_theme');
    token.value = null;
    isSharedDocView.value = true;
    currentDocRole.value = 'viewer';
    workspaceMeta.value = null;
    currentDoc.value = null;
    sharedDocsCache.value = {};
    vi.restoreAllMocks();
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(undefined as any);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined as any);
  });

  afterEach(() => {
    render(null, container);
    container.remove();
  });

  it('TC-SHARED-THEME-01: 未設定 localStorage nraft_theme 時系統預設為淺色 light，且 TabBar 切換應寫入 localStorage', async () => {
    vi.resetModules();
    localStorage.removeItem('nraft_theme');
    const freshUi = await import('../../src/state/ui');
    expect(freshUi.appTheme.value).toBe('light');

    appTheme.value = 'light';
    render(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      }),
      container
    );
    await waitNextTick();

    const toggleBtn = container.querySelector('.nui-header-theme-toggle') as HTMLButtonElement;
    expect(toggleBtn).not.toBeNull();
    toggleBtn.click();
    await waitNextTick();

    expect(appTheme.value).toBe('dark');
    expect(localStorage.getItem('nraft_theme')).toBe('dark');
  });

  it('TC-SHARED-THEME-02: 深色模式下保留 .nui-rich-card__title 與獨立 .nui-page-row-item 的白色字體覆寫', () => {
    const scssPath = path.resolve(__dirname, '../../src/styles/main.scss');
    const scss = fs.readFileSync(scssPath, 'utf-8');

    expect(scss).toContain('.nui-rich-card__title');
    expect(scss).toContain('.nui-rich-card__paper-title');
    expect(scss).toMatch(/\.nraft-subpage-card__title,\s*\.nui-rich-card__title,\s*\.nui-rich-card__paper-title\s*\{\s*color:\s*#ffffff !important;/);
    expect(scss).toMatch(/html\[data-resolved-theme="dark"\] \.nui-page-row-item\s*\{[\s\S]*?\.nui-page-row-item__title\s*\{\s*color:\s*#ffffff !important;/);
  });

  it('TC-SHARED-SUBDOC-01: 訪客環境 workspaceMeta 與 IndexedDB 全空時，卡片、頁面與左側目錄皆顯示真實子文件名稱而非無標題', async () => {
    const subCardDoc: Document = {
      id: 'doc-sub-card-1',
      workspaceId: 'ws-pub',
      folderId: '',
      parentDocId: 'doc-parent-1',
      isSubDoc: true,
      title: '自然語言查詢',
      createdAt: 1,
      updatedAt: 1,
      blocks: [{ id: 'b1', type: 'heading', content: '1. 功能目標', meta: { level: 2 } }],
    };
    const subPageDoc: Document = {
      id: 'doc-sub-page-2',
      workspaceId: 'ws-pub',
      folderId: '',
      parentDocId: 'doc-parent-1',
      isSubDoc: true,
      title: '指標變動分析',
      createdAt: 1,
      updatedAt: 2,
      blocks: [{ id: 'b2', type: 'paragraph', content: '歸因診斷與貢獻拆解方案' }],
    };
    const parentDoc: Document = {
      id: 'doc-parent-1',
      workspaceId: 'ws-pub',
      folderId: '',
      title: '後台導入AI',
      createdAt: 1,
      updatedAt: 3,
      blocks: [
        {
          id: 'blk-card',
          type: 'card',
          content: '新卡片',
          meta: { cardTitle: '新卡片', cardStyle: 'split', subDocId: 'doc-sub-card-1', group: 'card' },
        },
        {
          id: 'blk-page',
          type: 'page',
          content: '頁面標題',
          meta: { cardTitle: '頁面標題', subDocId: 'doc-sub-page-2', group: 'page' },
        },
      ],
    };

    // 模擬透過公開分享端點一次帶回 subDocs 快取，且 workspaceMeta 與 IndexedDB 完全為空
    mergeSharedDocs({
      'doc-sub-card-1': subCardDoc,
      'doc-sub-page-2': subPageDoc,
    });

    const cardWrap = document.createElement('div');
    const pageWrap = document.createElement('div');
    const outlineWrap = document.createElement('div');
    container.append(cardWrap, pageWrap, outlineWrap);

    render(
      h(CardBlockItem, {
        block: parentDoc.blocks[0] as Block,
        index: 0,
        readOnly: true,
        onUpdate: vi.fn(),
        onDrillDown: vi.fn(),
        onDeleteBlock: vi.fn(),
      }),
      cardWrap
    );
    render(
      h(PageBlockItem, {
        block: parentDoc.blocks[1] as Block,
        index: 1,
        readOnly: true,
        onUpdate: vi.fn(),
        onDrillDown: vi.fn(),
        onDeleteBlock: vi.fn(),
      }),
      pageWrap
    );
    render(
      h(OutlineSidebar, {
        document: parentDoc,
        isSharedView: true,
        onJumpToBlock: vi.fn(),
        onSelectDoc: vi.fn(),
        renderBackdrop: false,
      }),
      outlineWrap
    );

    await waitNextTick();

    // 中間卡片與頁面應呈現真實子文件名稱與真實首行摘錄，不能出現「無標題」或「目前沒有內容」
    expect(cardWrap.querySelector('.nui-rich-card__title')?.textContent).toBe('自然語言查詢');
    expect(cardWrap.querySelector('.nui-rich-card__excerpt')?.textContent).toBe('1. 功能目標');
    expect(pageWrap.querySelector('.nui-page-row-item__title')?.textContent).toBe('指標變動分析');
    expect(pageWrap.querySelector('.nui-page-row-item__excerpt')?.textContent).toBe('歸因診斷與貢獻拆解方案');

    // 左側目錄大綱亦必須顯示真實名稱
    expect(outlineWrap.textContent).toContain('自然語言查詢');
    expect(outlineWrap.textContent).toContain('指標變動分析');
    expect(outlineWrap.textContent).not.toContain('無標題');
  });

  it('TC-SHARED-SUBDOC-02: 若初始快取未帶入 subDocs，CardBlockItem 主動走 getPublicDoc 補齊真實標題，且點擊鑽入唯讀模式不觸發寫入 saveDoc', async () => {
    const getPubSpy = vi.spyOn(ApiService, 'getPublicDoc').mockResolvedValue({
      document: {
        id: 'doc-late-sub',
        workspaceId: 'ws-pub',
        folderId: '',
        title: 'AI 調用方案',
        createdAt: 1,
        updatedAt: 5,
        blocks: [{ id: 'p1', type: 'paragraph', content: 'OpenRouter 聚合層對比' }],
      },
      workspaceId: 'ws-pub',
      role: 'viewer',
    });
    const saveSpy = vi.spyOn(ApiService, 'saveDoc').mockResolvedValue({} as any);

    const parentDoc: Document = {
      id: 'doc-parent-ro',
      workspaceId: 'ws-pub',
      folderId: '',
      title: '後台導入AI',
      createdAt: 1,
      updatedAt: 5,
      collaborationMode: 'link_view',
      isPublic: true,
      blocks: [
        {
          id: 'blk-late',
          type: 'card',
          content: '新卡片',
          meta: { cardTitle: '新卡片', subDocId: 'doc-late-sub', group: 'card' },
        },
      ],
    };

    const onDocLinkClick = vi.fn();
    render(
      h(BlockEditor, {
        document: parentDoc,
        allDocs: [],
        backlinks: [],
        readOnly: true,
        canEdit: false,
        onSave: vi.fn(),
        onDocLinkClick,
        onQuickCreateDoc: vi.fn(),
      }),
      container
    );

    await waitNextTick();
    await new Promise((r) => setTimeout(r, 30));

    expect(getPubSpy).toHaveBeenCalledWith('doc-late-sub');
    expect(container.querySelector('.nui-rich-card__title')?.textContent).toBe('AI 調用方案');

    const cardEl = container.querySelector('.nraft-subpage-card') as HTMLElement;
    cardEl.click();
    await waitNextTick();

    expect(onDocLinkClick).toHaveBeenCalledWith('doc-late-sub');
    expect(saveSpy).not.toHaveBeenCalled();
  });

  it('TC-SHARED-SUBDOC-03: App 端到端未登入訪客打開 #doc=doc-parent 強制恢復淺色、載入 subDocs 真實名稱並鑽入子卡片且不呼叫保護端點 getDoc', async () => {
    const parentDoc: Document = {
      id: 'doc-pub-parent',
      workspaceId: 'ws-pub-app',
      folderId: '',
      title: '後台導入AI',
      collaborationMode: 'link_view',
      isPublic: true,
      createdAt: 1,
      updatedAt: 10,
      blocks: [
        {
          id: 'blk-sub-1',
          type: 'card',
          content: '新卡片',
          meta: { cardTitle: '新卡片', subDocId: 'doc-pub-child', group: 'card' },
        },
      ],
    };
    const childDoc: Document = {
      id: 'doc-pub-child',
      workspaceId: 'ws-pub-app',
      folderId: '',
      parentDocId: 'doc-pub-parent',
      isSubDoc: true,
      title: '自然語言查詢',
      collaborationMode: 'link_view',
      isPublic: true,
      createdAt: 1,
      updatedAt: 10,
      blocks: [{ id: 'cb-1', type: 'paragraph', content: '自然語言測試規格' }],
    };

    token.value = null;
    currentWorkspaceId.value = 'ws-old-residual';
    appTheme.value = 'dark';
    localStorage.removeItem('nraft_theme');
    docBreadcrumbs.value = [];
    window.location.hash = '#doc=doc-pub-parent';

    const getDocSpy = vi.spyOn(ApiService, 'getDoc').mockRejectedValue(new Error('401 Unauthorized'));
    const getPubSpy = vi.spyOn(ApiService, 'getPublicDoc').mockImplementation(async (docId: string) => {
      if (docId === 'doc-pub-parent') {
        return {
          document: parentDoc,
          workspaceId: 'ws-pub-app',
          role: 'viewer',
          subDocs: { 'doc-pub-child': childDoc },
          ancestors: [],
        };
      }
      return {
        document: childDoc,
        workspaceId: 'ws-pub-app',
        role: 'viewer',
        subDocs: {},
        ancestors: [{ id: 'doc-pub-parent', title: '後台導入AI' }],
      };
    });

    render(h(App, {}), container);
    await waitNextTick();
    await new Promise((r) => setTimeout(r, 40));

    expect(isSharedDocView.value).toBe(true);
    expect(appTheme.value).toBe('light');
    expect(document.documentElement.getAttribute('data-resolved-theme')).toBe('light');
    expect(container.querySelector('.nui-rich-card__title')?.textContent).toBe('自然語言查詢');
    expect(container.querySelector('.nraft-outline-sidebar')?.textContent).toContain('自然語言查詢');
    expect(getDocSpy).not.toHaveBeenCalled();

    // 點擊卡片鑽入子頁面，全程只應走 getPublicDoc，不能發起保護端點 getDoc 導致 401
    const cardEl = container.querySelector('.nraft-subpage-card') as HTMLElement;
    cardEl.click();
    await waitNextTick();
    await new Promise((r) => setTimeout(r, 40));

    expect(getPubSpy).toHaveBeenCalledWith('doc-pub-child');
    expect(getDocSpy).not.toHaveBeenCalled();
    expect(currentDoc.value?.id).toBe('doc-pub-child');
    window.location.hash = '';
  });
});
