import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import fs from 'node:fs';
import path from 'node:path';
import { TabBar } from '../../src/components/Layout/TabBar';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import {
  activeView,
  activeTabId,
  activeFolderId,
  openTabs,
  sidebarCollapsed,
  leftSidebarWidth,
  inspectorSidebarWidth,
  showFormatPanel,
  showAISidebar,
  aiSidebarWidth,
  editorRightSidebarMode,
  isSharedDocView,
  DEFAULT_LEFT_SIDEBAR_WIDTH,
  DEFAULT_INSPECTOR_WIDTH,
  DEFAULT_AI_SIDEBAR_WIDTH,
} from '../../src/state/ui';
import { currentDoc, currentDocRole, docBreadcrumbs, workspaceMeta } from '../../src/state/docs';
import { token } from '../../src/state/auth';
import { breakpoint } from '../../src/state/responsive';
import { createMockDocument, mountComponent, waitNextTick } from '../test_helpers';

describe('編輯器頂欄麵包屑對齊、16x16 圖示規範與文件寬度拉寬回歸測試', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    token.value = 'test-token';
    breakpoint.value = 'desktop';
    activeView.value = 'editor';
    activeFolderId.value = 'all';
    sidebarCollapsed.value = false;
    leftSidebarWidth.value = DEFAULT_LEFT_SIDEBAR_WIDTH;
    inspectorSidebarWidth.value = DEFAULT_INSPECTOR_WIDTH;
    aiSidebarWidth.value = DEFAULT_AI_SIDEBAR_WIDTH;
    showFormatPanel.value = true;
    showAISidebar.value = false;
    editorRightSidebarMode.value = 'inspector';
    isSharedDocView.value = false;
    currentDocRole.value = 'owner';
    openTabs.value = [{ id: 'tab-all', title: '所有文件', type: 'all', closable: false }];
    activeTabId.value = 'tab-all';
    docBreadcrumbs.value = [];
    workspaceMeta.value = {
      workspaceId: 'ws-layout-test',
      name: '測試空間',
      folders: [{ id: 'folder-1', name: '證據', icon: 'folder', color: '#10b981' }],
      docMeta: {},
    };
    currentDoc.value = createMockDocument({
      id: 'doc-poi',
      title: '新版Poi',
      folderId: 'folder-1',
    });
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    vi.restoreAllMocks();
  });

  it('需求 1: 桌面編輯模式麵包屑置中對齊於下方文件內容區塊，並隨左右側邊欄狀態即時更新偏移', async () => {
    const { container, unmount } = mountComponent(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const tabbar = container.querySelector('.nraft-tabbar') as HTMLElement;
    const leftGroup = container.querySelector('.nraft-tabbar__left') as HTMLElement;
    const nav = container.querySelector('nav.nraft-breadcrumb-nav') as HTMLElement;

    expect(nav).not.toBeNull();
    expect(nav.parentElement).toBe(tabbar);
    expect(leftGroup.contains(nav)).toBe(false);
    expect(nav.classList.contains('nraft-breadcrumb-nav--centered')).toBe(true);
    expect(nav.getAttribute('data-centered-to-doc')).toBe('true');

    // 左欄 280 (+6) = 286px, 右欄 288 (+12) = 300px
    expect(nav.style.getPropertyValue('--nraft-doc-left-offset')).toBe('286px');
    expect(nav.style.getPropertyValue('--nraft-doc-right-offset')).toBe('300px');

    // 收起右側面板後，右偏移即時更新為 12px
    showFormatPanel.value = false;
    await waitNextTick();
    expect(nav.style.getPropertyValue('--nraft-doc-right-offset')).toBe('12px');

    // 收起左側邊欄後（依已核准設計決策 D3：桌面收合為 68px Mini Rail + 6px 間距），左偏移即時更新為 74px
    sidebarCollapsed.value = true;
    await waitNextTick();
    expect(nav.style.getPropertyValue('--nraft-doc-left-offset')).toBe('74px');

    // 切換為手機端時，麵包屑回到左側流式區域且非絕對置中
    breakpoint.value = 'mobile';
    await waitNextTick();
    const mobileNav = container.querySelector('nav.nraft-breadcrumb-nav') as HTMLElement;
    expect(mobileNav).not.toBeNull();
    expect(leftGroup.contains(mobileNav)).toBe(true);
    expect(mobileNav.classList.contains('nraft-breadcrumb-nav--centered')).toBe(false);
  });

  it('需求 2: 頂部右側工具列（標籤 3）的所有操作圖示皆為 16x16 px', async () => {
    const { container, unmount } = mountComponent(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const rightBar = container.querySelector('.nraft-tabbar__right') as HTMLElement;
    expect(rightBar).not.toBeNull();

    const editorActionSvgs = [
      rightBar.querySelector('.nui-header-share-pill-btn svg'),
      rightBar.querySelector('.nui-header-theme-toggle svg'),
      rightBar.querySelector('.nraft-notification-bell-btn svg'),
      rightBar.querySelector('.nui-right-sidebar-toggle-btn svg'),
      rightBar.querySelector('.nui-right-sidebar-menu-btn svg'),
    ];

    for (const svg of editorActionSvgs) {
      expect(svg).not.toBeNull();
      expect(svg!.getAttribute('width')).toBe('16');
      expect(svg!.getAttribute('height')).toBe('16');
    }

    // 切換為瀏覽模式，確認說明按鈕圖示同為 16x16
    activeView.value = 'explorer';
    await waitNextTick();
    const helpSvg = rightBar.querySelector('.nui-header-help-btn svg');
    expect(helpSvg).not.toBeNull();
    expect(helpSvg!.getAttribute('width')).toBe('16');
    expect(helpSvg!.getAttribute('height')).toBe('16');
  });

  it('需求 3: 右側面板收起狀態（標籤 5）出現的全部 5 顆工具圖示皆為 16x16 px SVG', async () => {
    showFormatPanel.value = false;
    const doc = createMockDocument({ id: 'doc-strip-test', title: '測試收起面板圖示' });
    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        readOnly: false,
        canEdit: true,
        onSave: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const strip = container.querySelector('.nui-inspector-collapsed-strip');
    expect(strip).not.toBeNull();
    const btns = Array.from(strip!.querySelectorAll('.strip-icon-btn'));
    expect(btns.length).toBe(5);

    for (const btn of btns) {
      const svg = btn.querySelector('svg');
      expect(svg).not.toBeNull();
      expect(svg!.getAttribute('width')).toBe('16');
      expect(svg!.getAttribute('height')).toBe('16');
    }
  });

  it('需求 4: 依已核准設計決策 D4，文件內容區塊在桌面升級為 780px 黃金閱讀寬（平板 720px、寬版 1180px）且不與 _rwd_editor.scss 衝突', () => {
    const mainScss = fs.readFileSync(
      path.resolve(process.cwd(), 'src/styles/main.scss'),
      'utf8'
    );
    const rwdEditorScss = fs.readFileSync(
      path.resolve(process.cwd(), 'src/styles/_rwd_editor.scss'),
      'utf8'
    );
    const geminiEditorScss = fs.readFileSync(
      path.resolve(process.cwd(), 'src/styles/_editor_canvas_gemini.scss'),
      'utf8'
    );

    // 依已核准設計決策 D4：main.scss 已接入 _editor_canvas_gemini.scss 並收斂為 780px 黃金閱讀寬
    expect(mainScss).toMatch(/\.nraft-editor\s*\{[^}]*max-width:\s*780px;/);
    expect(mainScss).toMatch(/\.nraft-editor--paginated\s*\{[^}]*max-width:\s*780px;/);
    expect(mainScss).toMatch(/\.nraft-tabbar__right\s+\.nui-right-sidebar-toggle-btn\s+svg\s*\{[^}]*width:\s*16px\s*!important;/);
    expect(mainScss).toMatch(/\.nraft-breadcrumb-nav[\s\S]*?&--centered\s*\{[\s\S]*?--nraft-doc-left-offset/);
    expect(rwdEditorScss).toMatch(/@include\s+desktop\s*\{\s*max-width:\s*780px;/);
    expect(rwdEditorScss).toMatch(/@include\s+tablet\s*\{\s*max-width:\s*720px;/);
    expect(rwdEditorScss).toMatch(/&--fullwidth\s*\{[^}]*max-width:\s*min\(1180px,\s*100%\)/);
    expect(geminiEditorScss).toMatch(/\.nraft-editor\s*\{[^}]*max-width:\s*780px;/);
    expect(geminiEditorScss).toMatch(/max-width:\s*min\(1180px,\s*100%\)/);
  });
});
