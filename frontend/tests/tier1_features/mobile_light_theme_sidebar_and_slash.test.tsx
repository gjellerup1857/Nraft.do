import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  activeFolderId,
  activePluginId,
  activeTabId,
  activeTag,
  activeView,
  appAccentColor,
  appTheme,
  applyThemeAndAccent,
  customWorkspaceTags,
  DEFAULT_ACCENT_COLOR,
  mobileExplorerView,
  openTabs,
  settingsTargetMenu,
  showWorkspaceSettingsModal,
  sidebarCollapsed,
} from '../../src/state/ui';
import { breakpoint, isMobile, updateViewportDimensions } from '../../src/state/responsive';
import { currentDoc, currentDocRole, knownSubDocIds, resetWorkspaceDocCaches, sharedDocsCache, workspaceMeta } from '../../src/state/docs';
import { currentWorkspaceId, token } from '../../src/state/auth';
import { installedPlugins, resetPluginsStateForTest } from '../../src/state/plugins';
import { ApiService } from '../../src/services/api';
import { MobileHomeView } from '../../src/components/Mobile/MobileHomeView';
import { Sidebar } from '../../src/components/Layout/Sidebar';
import { TabBar } from '../../src/components/Layout/TabBar';
import { BlockEditor, getTextBeforeCaretInEditable } from '../../src/components/Editor/BlockEditor';
import { SlashMenu } from '../../src/components/Editor/SlashMenu';
import { createMockBlock, createMockDocument, mountComponent, setCaretPosition, waitNextTick } from '../test_helpers';

const STYLES_DIR = path.resolve(__dirname, '../../src/styles');

function stripScssComments(source: string): string {
  // 先移除 /* ... */ 區塊註解，再移除 // 單行註解（保留 http:// / https:// 字串內斜線）
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

function mockMatchMedia(matchesDark: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('prefers-color-scheme: dark') ? matchesDark : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function resetThemeDom() {
  const root = document.documentElement;
  root.className = '';
  root.removeAttribute('data-theme');
  root.removeAttribute('data-resolved-theme');
  root.removeAttribute('data-accent');
  root.style.colorScheme = '';
  document.body.className = '';
  document.head.querySelectorAll('meta[name="color-scheme"], meta[name="theme-color"]').forEach((el) => el.remove());
}

function setViewportSize(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: height });
  updateViewportDimensions();
}

function createPointerLikeEvent(type: string, pointerType: 'touch' | 'mouse' = 'touch'): Event {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'pointerType', { value: pointerType, configurable: true });
  return ev;
}

describe('手機淺色主題防禦、首頁插件/標籤、抽屜導航、TabBar 與 Slash 選單整合回歸測試', () => {
  let container: HTMLDivElement;
  let unmountFn: (() => void) | null = null;
  const originalMatchMedia = window.matchMedia;
  const originalInnerWidth = window.innerWidth;
  const originalInnerHeight = window.innerHeight;
  const originalVisualViewportDescriptor = Object.getOwnPropertyDescriptor(window, 'visualViewport');

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    localStorage.clear();
    resetThemeDom();
    resetWorkspaceDocCaches();
    resetPluginsStateForTest();

    appTheme.value = 'light';
    appAccentColor.value = DEFAULT_ACCENT_COLOR;
    activeView.value = 'explorer';
    activeFolderId.value = 'all';
    activeTag.value = null;
    activePluginId.value = null;
    mobileExplorerView.value = 'home';
    sidebarCollapsed.value = true;
    customWorkspaceTags.value = [];
    settingsTargetMenu.value = null;
    showWorkspaceSettingsModal.value = false;
    openTabs.value = [{ id: 'tab-all', title: '所有文件', type: 'all', closable: false }];
    activeTabId.value = 'tab-all';
    knownSubDocIds.value = new Set();
    sharedDocsCache.value = {};
    currentDoc.value = null;
    currentDocRole.value = 'owner';
    token.value = 'test-token';
    currentWorkspaceId.value = 'ws-mobile-qa';

    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([]);
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    render(null, container);
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
    resetThemeDom();
    resetPluginsStateForTest();
    customWorkspaceTags.value = [];
    activeTag.value = null;
    activeFolderId.value = 'all';
    activeView.value = 'explorer';
    mobileExplorerView.value = 'home';
    sidebarCollapsed.value = false;
    settingsTargetMenu.value = null;
    showWorkspaceSettingsModal.value = false;
    currentDoc.value = null;
    token.value = null;

    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: originalMatchMedia,
    });
    setViewportSize(originalInnerWidth, originalInnerHeight);

    if (originalVisualViewportDescriptor) {
      Object.defineProperty(window, 'visualViewport', originalVisualViewportDescriptor);
    } else {
      delete (window as any).visualViewport;
    }

    vi.restoreAllMocks();
  });

  // ============================================================================
  // 問題 1：手機淺色主題防禦
  // ============================================================================
  describe('問題 1：手機淺色主題防禦 (theme-color / body class / SCSS 選擇器收斂)', () => {
    it('TC-MLTS-01: 系統深色偏好下強制套用 light 主題時，正確同步 theme-color (#F0F4F9)、data-resolved-theme 與 html/body class；切至 dark 則為 #1E1F20', () => {
      mockMatchMedia(true);

      applyThemeAndAccent('light', '#0b57d0');
      const root = document.documentElement;
      const themeColorMeta = document.querySelector('meta[name="theme-color"]');
      const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');

      expect(root.getAttribute('data-theme')).toBe('light');
      expect(root.getAttribute('data-resolved-theme')).toBe('light');
      expect(root.classList.contains('light-theme')).toBe(true);
      expect(root.classList.contains('dark-theme')).toBe(false);
      expect(document.body.classList.contains('light-theme')).toBe(true);
      expect(document.body.classList.contains('dark-theme')).toBe(false);
      expect(themeColorMeta?.getAttribute('content')).toBe('#F0F4F9');
      expect(colorSchemeMeta?.getAttribute('content')).toBe('light');

      applyThemeAndAccent('dark', '#0b57d0');
      expect(root.getAttribute('data-theme')).toBe('dark');
      expect(root.getAttribute('data-resolved-theme')).toBe('dark');
      expect(root.classList.contains('dark-theme')).toBe(true);
      expect(root.classList.contains('light-theme')).toBe(false);
      expect(document.body.classList.contains('dark-theme')).toBe(true);
      expect(document.body.classList.contains('light-theme')).toBe(false);
      expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#1E1F20');
      expect(document.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe('dark');
    });

    it('TC-MLTS-02: _tokens_gemini.scss 已將 :has(...) 與 [data-resolved-theme="light"] 拆為獨立規則，且 5 支核心樣式表皆不存在裸 [data-resolved-theme="dark"]', () => {
      const tokensPath = path.join(STYLES_DIR, '_tokens_gemini.scss');
      const tokensRaw = fs.readFileSync(tokensPath, 'utf-8');
      const tokensClean = stripScssComments(tokensRaw);

      // 確認 :has(...) 與 [data-resolved-theme="light"] / "dark" 均各自獨立存在
      expect(tokensClean).toMatch(/&:has\([^)]*meta\[name="color-scheme"\]\[content="light"\]\)\s*\{/);
      expect(tokensClean).toMatch(/&\[data-resolved-theme="light"\][^{]*\{/);
      expect(tokensClean).toMatch(/&:has\([^)]*meta\[name="color-scheme"\]\[content="dark"\]\)\s*\{/);
      expect(tokensClean).toMatch(/&\[data-resolved-theme="dark"\][^{]*\{/);

      // 確認不存在將 :has(...) 與 [data-resolved-theme=...] 合併在同一組逗號選擇器中的規則
      const selectorBlocks = tokensClean.match(/[^{};]+\{/g) || [];
      const mixedHasAndResolved = selectorBlocks.filter(
        (sel) => sel.includes(':has(') && sel.includes('[data-resolved-theme=')
      );
      expect(mixedHasAndResolved).toEqual([]);

      // 確認全專案所有樣式檔（包含 _hubs_visual_shared.scss 與 _modals_auth_gemini.scss）皆無裸 [data-resolved-theme="dark"] 選擇器
      const allScssFiles = fs
        .readdirSync(STYLES_DIR)
        .filter((f) => f.endsWith('.scss'))
        .sort();
      expect(allScssFiles).toContain('_hubs_visual_shared.scss');
      expect(allScssFiles).toContain('_modals_auth_gemini.scss');
      const bareDarkSelectorRe = /(?:^|[\s,{;])\[data-resolved-theme="dark"\]/gm;
      for (const fileName of allScssFiles) {
        const filePath = path.join(STYLES_DIR, fileName);
        const content = stripScssComments(fs.readFileSync(filePath, 'utf-8'));
        const matches = content.match(bareDarkSelectorRe) || [];
        expect(matches, `${fileName} 不得出現裸 [data-resolved-theme="dark"] 選擇器`).toEqual([]);
      }
    });
  });

  // ============================================================================
  // 問題 2：手機首頁插件/標籤 + 抽屜導航 + TabBar
  // ============================================================================
  describe('問題 2：手機首頁插件與標籤分區、側邊欄抽屜導航與 TabBar 適配', () => {
    it('TC-MLTS-03: MobileHomeView 嚴格保留 2 項主導航，呈現插件分區（啟用插件點擊 + 插件市場 integrations）與標籤分區（動態聚合、禁回寫內文標籤、新建標籤）', async () => {
      setViewportSize(390, 844);
      installedPlugins.value = {
        'career-asset-vault': {
          pluginId: 'career-asset-vault',
          enabled: true,
          config: {},
          installedAt: Date.now(),
        },
      };
      customWorkspaceTags.value = ['置頂待辦'];

      const docMeta = {
        'doc-design': {
          id: 'doc-design',
          workspaceId: 'ws-mobile-qa',
          folderId: 'f-work',
          title: '設計規範文件',
          tags: ['設計'],
          updatedAt: Date.now(),
        },
      } as any;
      const folders = [{ id: 'f-work', name: '工作區專案' }];

      const onOpenPluginApp = vi.fn();
      const onSelectTag = vi.fn();
      const onSelectFolder = vi.fn();

      await act(async () => {
        render(
          h(MobileHomeView, {
            folders,
            docMeta,
            sharedCount: 2,
            onSelectDoc: vi.fn(),
            onOpenAllDocs: vi.fn(),
            onSelectFolder,
            onSelectTag,
            onOpenPluginApp,
            onOpenShared: vi.fn(),
            onNewDoc: vi.fn(),
          }),
          container
        );
      });

      // 1. 嚴格維持 .nui-mobile-nav-item 僅 2 項（所有文件、與我共享）
      expect(container.querySelectorAll('.nui-mobile-nav-item').length).toBe(2);

      // 2. 驗證 mobile-plugins-section：點擊已啟用插件觸發 onOpenPluginApp
      const pluginsSection = container.querySelector('[data-testid="mobile-plugins-section"]');
      expect(pluginsSection).not.toBeNull();
      const vaultBtn = container.querySelector('[data-testid="mobile-plugin-item-career-asset-vault"]') as HTMLButtonElement;
      expect(vaultBtn).not.toBeNull();
      await act(async () => {
        vaultBtn.click();
      });
      expect(onOpenPluginApp).toHaveBeenCalledWith('career-asset-vault', '職涯資產庫');

      // 點擊「插件市場」按鈕：設定 settingsTargetMenu = 'integrations' 並開啟設定彈窗
      const manageBtn = container.querySelector('[data-testid="mobile-plugins-manage-btn"]') as HTMLButtonElement;
      expect(manageBtn).not.toBeNull();
      await act(async () => {
        manageBtn.click();
      });
      expect(settingsTargetMenu.value).toBe('integrations');
      expect(showWorkspaceSettingsModal.value).toBe(true);

      // 3. 驗證 mobile-tags-section：同時聚合文件內文標籤與自訂標籤
      const tagsSection = container.querySelector('[data-testid="mobile-tags-section"]');
      expect(tagsSection).not.toBeNull();
      const designTagBtn = container.querySelector('[data-testid="mobile-tag-item-設計"]') as HTMLButtonElement;
      const customTagBtn = container.querySelector('[data-testid="mobile-tag-item-置頂待辦"]') as HTMLButtonElement;
      expect(designTagBtn).not.toBeNull();
      expect(customTagBtn).not.toBeNull();

      // 點擊標籤觸發 onSelectTag
      await act(async () => {
        designTagBtn.click();
      });
      expect(onSelectTag).toHaveBeenCalledWith('設計');

      // 4. 開啟標籤搜尋框，輸入既有內文標籤「設計」按 Enter：直接觸發篩選且絕不寫入 customWorkspaceTags
      const addTagBtn = container.querySelector('[data-testid="mobile-tags-add-btn"]') as HTMLButtonElement;
      await act(async () => {
        addTagBtn.click();
      });
      const searchInput = container.querySelector('[data-testid="mobile-tag-search-input"]') as HTMLInputElement;
      expect(searchInput).not.toBeNull();

      await act(async () => {
        searchInput.value = '設計';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      // 既有標籤不應顯示「建立」按鈕
      expect(container.querySelector('[data-testid="mobile-tag-create-btn"]')).toBeNull();

      await act(async () => {
        searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      expect(onSelectTag).toHaveBeenLastCalledWith('設計');
      expect(customWorkspaceTags.value).toEqual(['置頂待辦']);
      expect(customWorkspaceTags.value).not.toContain('設計');

      // 5. 再次開啟搜尋框輸入全新標籤「產品規劃」，應顯示建立按鈕並寫入 customWorkspaceTags + 觸發篩選
      await act(async () => {
        addTagBtn.click();
      });
      const searchInput2 = container.querySelector('[data-testid="mobile-tag-search-input"]') as HTMLInputElement;
      await act(async () => {
        searchInput2.value = '產品規劃';
        searchInput2.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const createBtn = container.querySelector('[data-testid="mobile-tag-create-btn"]') as HTMLButtonElement;
      expect(createBtn).not.toBeNull();
      expect(createBtn.textContent).toContain('建立 #產品規劃');

      await act(async () => {
        createBtn.click();
      });
      expect(customWorkspaceTags.value).toContain('產品規劃');
      expect(onSelectTag).toHaveBeenLastCalledWith('產品規劃');
    });

    it('TC-MLTS-04: 手機斷點下 Sidebar 抽屜點擊 #標籤、所有文件、垃圾桶、未分類與自訂資料夾均切離 home 並關閉抽屜', async () => {
      setViewportSize(390, 844);
      expect(breakpoint.value).toBe('mobile');
      expect(isMobile.value).toBe(true);

      const folders = [{ id: 'f-proj', name: '產品專案' }];
      const docMeta = {
        'doc-t1': {
          id: 'doc-t1',
          workspaceId: 'ws-mobile-qa',
          folderId: 'f-proj',
          title: '設計系統指南',
          tags: ['設計'],
          updatedAt: Date.now(),
        },
        'doc-root': {
          id: 'doc-root',
          workspaceId: 'ws-mobile-qa',
          folderId: '',
          title: '未分類筆記',
          updatedAt: Date.now() - 1000,
        },
      } as any;

      workspaceMeta.value = {
        workspaceId: 'ws-mobile-qa',
        name: '手機導航測試空間',
        folders,
        docMeta,
      } as any;

      const mountDrawerOpen = async () => {
        mobileExplorerView.value = 'home';
        sidebarCollapsed.value = false;
        activeView.value = 'explorer';
        await act(async () => {
          render(
            h(Sidebar, {
              folders,
              docMeta,
              currentWorkspaceId: 'ws-mobile-qa',
              onSelectDoc: vi.fn(),
              onNewDoc: vi.fn(),
              onCreateFolder: vi.fn(),
              onDeleteFolder: vi.fn(),
            }),
            container
          );
        });
      };

      // 1. 點擊 #設計 標籤
      await mountDrawerOpen();
      const tagRow = Array.from(container.querySelectorAll('.nraft-sidebar__tag-row')).find((el) =>
        el.textContent?.includes('設計')
      ) as HTMLElement;
      expect(tagRow).toBeTruthy();
      await act(async () => {
        tagRow.click();
      });
      expect(mobileExplorerView.value).toBe('folder');
      expect(activeFolderId.value).toBe('tag:設計');
      expect(activeTag.value).toBe('設計');
      expect(sidebarCollapsed.value).toBe(true);

      // 2. 點擊「所有文件」
      await mountDrawerOpen();
      const allDocsNav = container.querySelector('.nraft-sidebar__nav-item[title="所有文件"]') as HTMLElement;
      expect(allDocsNav).toBeTruthy();
      await act(async () => {
        allDocsNav.click();
      });
      expect(mobileExplorerView.value).toBe('all');
      expect(activeFolderId.value).toBe('all');
      expect(activeTag.value).toBeNull();
      expect(sidebarCollapsed.value).toBe(true);

      // 3. 點擊「垃圾桶」
      await mountDrawerOpen();
      const trashNav = container.querySelector('.nraft-sidebar__nav-item[title^="垃圾桶"]') as HTMLElement;
      expect(trashNav).toBeTruthy();
      await act(async () => {
        trashNav.click();
      });
      expect(mobileExplorerView.value).toBe('folder');
      expect(activeFolderId.value).toBe('trash');
      expect(sidebarCollapsed.value).toBe(true);

      // 4. 點擊「未分類」
      await mountDrawerOpen();
      const rootFolderRow = Array.from(container.querySelectorAll('.nraft-sidebar__folder-row')).find(
        (el) => el.querySelector('.folder-name')?.textContent?.trim() === '未分類'
      ) as HTMLElement;
      expect(rootFolderRow).toBeTruthy();
      await act(async () => {
        rootFolderRow.click();
      });
      expect(mobileExplorerView.value).toBe('folder');
      expect(activeFolderId.value).toBe('folder-root');
      expect(sidebarCollapsed.value).toBe(true);

      // 5. 點擊自訂資料夾「產品專案」
      await mountDrawerOpen();
      const customFolderRow = container.querySelector(
        '[data-folder-id="f-proj"] > .nraft-sidebar__folder-row'
      ) as HTMLElement;
      expect(customFolderRow).toBeTruthy();
      await act(async () => {
        customFolderRow.click();
      });
      expect(mobileExplorerView.value).toBe('folder');
      expect(activeFolderId.value).toBe('f-proj');
      expect(sidebarCollapsed.value).toBe(true);
    });

    it('TC-MLTS-05: 手機 TabBar 於 tag:設計、trash、folder-root 正確呈現搜尋膠囊 placeholder，點擊返回鈕切回 home 並清除 activeTag 與重設 activeFolderId', async () => {
      setViewportSize(390, 844);
      workspaceMeta.value = {
        workspaceId: 'ws-mobile-qa',
        name: '手機頂欄空間',
        folders: [{ id: 'f-proj', name: '產品專案' }],
        docMeta: {},
      } as any;

      const renderTabBar = async () => {
        await act(async () => {
          render(
            h(TabBar, {
              onSelectTab: vi.fn(),
              onCloseTab: vi.fn(),
              onNewTab: vi.fn(),
            }),
            container
          );
        });
      };

      // 驗證 trash 視圖即使存在殘留 activeTag 亦顯示「垃圾桶」而不被覆蓋
      activeView.value = 'explorer';
      mobileExplorerView.value = 'folder';
      activeFolderId.value = 'trash';
      activeTag.value = '殘留標籤';
      await renderTabBar();
      expect((container.querySelector('.nui-search-pill-input') as HTMLInputElement).getAttribute('placeholder')).toBe('垃圾桶');

      // 驗證 folder-root 視圖亦不被殘留 activeTag 覆蓋
      activeFolderId.value = 'folder-root';
      await renderTabBar();
      expect((container.querySelector('.nui-search-pill-input') as HTMLInputElement).getAttribute('placeholder')).toBe('未分類');

      activeTag.value = null;

      // 驗證 tag:設計 placeholder 與返回鈕清除狀態
      activeFolderId.value = 'tag:設計';
      activeTag.value = '設計';
      await renderTabBar();

      const searchInput = container.querySelector('.nui-search-pill-input') as HTMLInputElement;
      expect(searchInput.getAttribute('placeholder')).toBe('#設計');

      const backBtn = container.querySelector('[data-testid="mobile-back-to-home-btn"]') as HTMLButtonElement;
      expect(backBtn).not.toBeNull();
      await act(async () => {
        backBtn.click();
      });

      expect(mobileExplorerView.value).toBe('home');
      expect(activeTag.value).toBeNull();
      expect(activeFolderId.value).toBe('all');
    });
  });

  // ============================================================================
  // 問題 3：手機版 Slash 選單觸發與鍵盤避讓
  // ============================================================================
  describe('問題 3：手機版 Slash 選單觸發、全形／、觸控保護與 visualViewport 避讓', () => {
    function mountEditor(initialText = '') {
      const doc = createMockDocument({
        id: 'doc-mobile-slash',
        title: '手機斜線選單測試',
        blocks: [createMockBlock({ id: 'blk-ms-1', type: 'paragraph', content: initialText })],
      });
      currentDoc.value = doc;
      const mounted = mountComponent(
        h(BlockEditor, {
          document: doc,
          allDocs: [doc],
          backlinks: [],
          onSave: vi.fn(),
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn() as any,
        })
      );
      unmountFn = mounted.unmount;
      return mounted;
    }

    it('TC-MLTS-06: getTextBeforeCaretInEditable 在 selection.focusNode 為 Element（含多子節點與 <br>）時精準擷取游標前文字', () => {
      const editable = document.createElement('div');
      editable.setAttribute('contenteditable', 'true');
      const span1 = document.createElement('span');
      span1.textContent = '第一段重點';
      const br = document.createElement('br');
      const span2 = document.createElement('span');
      span2.textContent = '待插入/';
      const spanAfter = document.createElement('span');
      spanAfter.textContent = '後續正文';
      editable.appendChild(span1);
      editable.appendChild(br);
      editable.appendChild(span2);
      editable.appendChild(spanAfter);
      container.appendChild(editable);

      const sel = window.getSelection()!;
      const range = document.createRange();
      // focusNode = editable (Element), focusOffset = 3（指向第 3 個子節點 span2 之後，非字元索引 3）
      range.setStart(editable, 3);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);

      expect(sel.focusNode).toBe(editable);
      expect(sel.focusOffset).toBe(3);

      const extracted = getTextBeforeCaretInEditable(editable, sel);
      expect(extracted).toBe('第一段重點\n待插入/');
      expect(extracted.endsWith('/')).toBe(true);

      // 驗證 <br> 軟換行轉 \n：foo/<br>（游標在換行後）應回傳 "foo/\n"，不誤觸發尾端 /；https:<br>/ 應回傳 "https:\n/"
      const brEditable1 = document.createElement('div');
      brEditable1.setAttribute('contenteditable', 'true');
      brEditable1.appendChild(document.createTextNode('foo/'));
      brEditable1.appendChild(document.createElement('br'));
      container.appendChild(brEditable1);

      const range1 = document.createRange();
      range1.setStart(brEditable1, 2);
      range1.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range1);
      expect(getTextBeforeCaretInEditable(brEditable1, sel)).toBe('foo/\n');

      const brEditable2 = document.createElement('div');
      brEditable2.setAttribute('contenteditable', 'true');
      brEditable2.appendChild(document.createTextNode('https:'));
      brEditable2.appendChild(document.createElement('br'));
      brEditable2.appendChild(document.createTextNode('/'));
      container.appendChild(brEditable2);

      const range2 = document.createRange();
      range2.setStart(brEditable2, 3);
      range2.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range2);
      expect(getTextBeforeCaretInEditable(brEditable2, sel)).toBe('https:\n/');
    });

    it('TC-MLTS-07: Android 軟鍵盤僅派發 input 與隨後的 keyup(Unidentified, keyCode=229) 時正確開啟 .nraft-slash-menu 且不被秒關', async () => {
      const { container: editorContainer } = mountEditor('');
      await waitNextTick();

      const editable = editorContainer.querySelector('.nraft-block-item__paragraph') as HTMLDivElement;
      expect(editable).not.toBeNull();
      editable.focus();

      // 模擬 Android 軟鍵盤僅派發 input（不派發標準 key='/' 的 keyup）
      editable.textContent = '/';
      setCaretPosition(editable, 1);
      editable.dispatchEvent(new Event('input', { bubbles: true }));
      await waitNextTick();

      expect(editorContainer.querySelector('.nraft-slash-menu')).not.toBeNull();

      // 模擬緊隨其後的 Android Gboard keyup(Unidentified, keyCode=229, isComposing=false)
      const androidKeyUp = new KeyboardEvent('keyup', {
        key: 'Unidentified',
        bubbles: true,
      });
      Object.defineProperty(androidKeyUp, 'keyCode', { value: 229 });
      Object.defineProperty(androidKeyUp, 'isComposing', { value: false });
      editable.dispatchEvent(androidKeyUp);
      await waitNextTick();

      // 必須持續保持開啟，絕不可被 keyup(229) 秒關
      expect(editorContainer.querySelector('.nraft-slash-menu')).not.toBeNull();
    });

    it('TC-MLTS-08: 全形「／」支援 compositionstart -> input -> compositionend 開啟、觸控點選保護與轉換清理「／」，且 https://、組字中、／後輸入文字均正確防誤觸/關閉', async () => {
      const { container: editorContainer } = mountEditor('');
      await waitNextTick();

      const editable = editorContainer.querySelector('.nraft-block-item__paragraph') as HTMLDivElement;
      expect(editable).not.toBeNull();
      editable.focus();

      // 1. 組字中不觸發
      editable.dispatchEvent(new Event('compositionstart', { bubbles: true }));
      editable.textContent = '／';
      setCaretPosition(editable, 1);
      editable.dispatchEvent(new Event('input', { bubbles: true }));
      await waitNextTick();
      expect(editorContainer.querySelector('.nraft-slash-menu')).toBeNull();

      // 2. compositionend + input 上屏全形「／」後立刻開啟選單
      editable.dispatchEvent(new Event('compositionend', { bubbles: true }));
      editable.dispatchEvent(new Event('input', { bubbles: true }));
      await waitNextTick();
      const menu = editorContainer.querySelector('.nraft-slash-menu');
      expect(menu).not.toBeNull();

      // 3. 觸控點擊「大標題」：先派發 pointerdown（啟動 400ms 保護），再模擬手機失焦前觸發 selectionchange，接著派發 click 完成轉換
      const h1Item = Array.from(editorContainer.querySelectorAll('.nraft-slash-menu__item')).find((el) =>
        el.textContent?.includes('大標題')
      ) as HTMLElement;
      expect(h1Item).toBeTruthy();

      h1Item.dispatchEvent(createPointerLikeEvent('pointerdown', 'touch'));
      // 模擬手機端點擊選單導致游標移動到無效位置並派發 selectionchange（保護期內不可搶先關閉）
      window.document.dispatchEvent(new Event('selectionchange'));
      await waitNextTick();
      expect(editorContainer.querySelector('.nraft-slash-menu')).not.toBeNull();

      h1Item.click();
      await waitNextTick();

      // 驗證選單已關閉、段落成功轉為標題且全形「／」已被清理
      expect(editorContainer.querySelector('.nraft-slash-menu')).toBeNull();
      const headingEl = editorContainer.querySelector('.nraft-block-item__heading') as HTMLElement;
      expect(headingEl).not.toBeNull();
      expect(headingEl.textContent || '').not.toContain('／');

      // 4. 驗證 https:// 不觸發，且輸入 `/` 開啟後再輸入字元自動關閉
      if (unmountFn) {
        unmountFn();
        unmountFn = null;
      }
      const { container: c2 } = mountEditor('');
      await waitNextTick();
      const ed2 = c2.querySelector('.nraft-block-item__paragraph') as HTMLDivElement;
      ed2.focus();

      ed2.textContent = 'https://';
      setCaretPosition(ed2, 8);
      ed2.dispatchEvent(new Event('input', { bubbles: true }));
      ed2.dispatchEvent(new KeyboardEvent('keyup', { key: '/', bubbles: true }));
      await waitNextTick();
      expect(c2.querySelector('.nraft-slash-menu')).toBeNull();

      ed2.textContent = '筆記/';
      setCaretPosition(ed2, 3);
      ed2.dispatchEvent(new Event('input', { bubbles: true }));
      await waitNextTick();
      expect(c2.querySelector('.nraft-slash-menu')).not.toBeNull();

      ed2.textContent = '筆記/補充';
      setCaretPosition(ed2, 5);
      ed2.dispatchEvent(new Event('input', { bubbles: true }));
      await waitNextTick();
      expect(c2.querySelector('.nraft-slash-menu')).toBeNull();
    });

    it('TC-MLTS-09: SlashMenu 監聽 window.visualViewport 計算 --slash-vv-bottom 與夾緊 --slash-vv-max-height，並過濾觸控合成 mouseenter', async () => {
      setViewportSize(390, 844);
      const listeners: Record<string, Set<EventListener>> = {
        resize: new Set(),
        scroll: new Set(),
      };
      const mockVV = {
        width: 390,
        height: 520,
        offsetTop: 0,
        offsetLeft: 0,
        scale: 1,
        addEventListener: vi.fn((type: string, cb: EventListener) => {
          listeners[type]?.add(cb);
        }),
        removeEventListener: vi.fn((type: string, cb: EventListener) => {
          listeners[type]?.delete(cb);
        }),
      };
      Object.defineProperty(window, 'visualViewport', {
        writable: true,
        configurable: true,
        value: mockVV,
      });

      const onSelect = vi.fn();
      const onClose = vi.fn();
      const { container: menuContainer, unmount } = mountComponent(
        h(SlashMenu, {
          coords: { x: 40, y: 200 },
          query: '',
          onSelect,
          onClose,
        })
      );
      unmountFn = unmount;
      await waitNextTick();

      const menuEl = menuContainer.querySelector('.nraft-slash-menu') as HTMLElement;
      expect(menuEl).not.toBeNull();
      // 844 - (520 + 0) = 324px；mobileMaxHeight = min(max(120, 464), max(180, min(340, 424))) = 340px
      expect(menuEl.style.getPropertyValue('--slash-vv-bottom')).toBe('324px');
      expect(menuEl.style.getPropertyValue('--slash-vv-max-height')).toBe('340px');

      // 動態模擬鍵盤展開更高（vv.height 縮至 300）並觸發 visualViewport resize
      await act(async () => {
        mockVV.height = 300;
        listeners.resize.forEach((cb) => cb(new Event('resize')));
      });
      await waitNextTick();
      // 844 - 300 = 544px；mobileMaxHeight = min(244, max(180, min(340, 204))) = 204px
      expect(menuEl.style.getPropertyValue('--slash-vv-bottom')).toBe('544px');
      expect(menuEl.style.getPropertyValue('--slash-vv-max-height')).toBe('204px');

      // 觸控 touchstart 後緊接著的合成 mouseenter 不得誤改高亮項
      const items = menuContainer.querySelectorAll('.nraft-slash-menu__item');
      expect(items.length).toBeGreaterThan(2);
      expect(items[0].classList.contains('nraft-slash-menu__item--active')).toBe(true);

      await act(async () => {
        items[1].dispatchEvent(new Event('touchstart', { bubbles: true }));
        items[1].dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      });
      await waitNextTick();
      expect(items[0].classList.contains('nraft-slash-menu__item--active')).toBe(true);
      expect(items[1].classList.contains('nraft-slash-menu__item--active')).toBe(false);
    });
  });
});
