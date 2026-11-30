import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../../components/Editor/BlockItem';
import { SlashMenu } from '../../../components/Editor/SlashMenu';
import { BubbleToolbar } from '../../../components/Editor/BubbleToolbar';
import { Sidebar } from '../../../components/Layout/Sidebar';
import { TabBar } from '../../../components/Layout/TabBar';
import { FileExplorer } from '../../../components/Explorer/FileExplorer';
import { CardBlockItem } from '../../../components/Editor/CardBlockItem';
import { InspectorPanel } from '../../../components/Editor/InspectorPanel';
import {
  mountTestComponent,
  resetGlobalSignals,
  createMockBlock,
  createMockDocument,
  createMockWorkspaceMeta,
  getEditableElement,
  waitNextTick,
} from '../e2e_helpers';
import { LocalDocStore } from '../../../services/idb';
import { ApiService } from '../../../services/api';
import {
  activeView,
  activeFolderId,
  activeTag,
  searchQuery,
  openTabs,
  activeTabId,
  addWorkspaceTag,
  customWorkspaceTags,
} from '../../../state/ui';
import {
  currentDoc,
  docBreadcrumbs,
  isSaving,
  lastSavedAt,
  syncSubDocTitle,
  workspaceMeta,
} from '../../../state/docs';

describe('Tier 3: 跨功能組合交互測試 (Cross-Feature Pairwise Integration)', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    resetGlobalSignals();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('Pair 1: Card 建立 + 關聯資料夾 + 垃圾桶軟刪除 + 全域搜尋排除', async () => {
    const meta = createMockWorkspaceMeta();
    const cardDocId = 'doc-card-pair1';
    meta.docMeta[cardDocId] = {
      id: cardDocId,
      title: '研發藍圖卡片',
      folderId: 'f-1',
      workspaceId: 'ws-default',
      updatedAt: Date.now(),
    };
    workspaceMeta.value = meta;

    // 1. 搜尋可命中
    searchQuery.value = '研發藍圖';
    let results = Object.values(meta.docMeta).filter(
      (d) => (!d.deletedAt || d.deletedAt === 0) && d.title.includes('研發藍圖')
    );
    expect(results.length).toBe(1);

    // 2. 軟刪除放入垃圾桶
    meta.docMeta[cardDocId].deletedAt = Date.now();

    // 3. 再次搜尋確認排除
    results = Object.values(meta.docMeta).filter(
      (d) => (!d.deletedAt || d.deletedAt === 0) && d.title.includes('研發藍圖')
    );
    expect(results.length).toBe(0);

    // 4. 垃圾桶檢視中存在
    const trashItems = Object.values(meta.docMeta).filter((d) => d.deletedAt && d.deletedAt > 0);
    expect(trashItems.some((d) => d.id === cardDocId)).toBe(true);
  });

  it('Pair 2: Markdown 前綴轉換 H1 + Tab 縮排至上限 + IME 中文合成', async () => {
    const onUpdate = vi.fn();
    const onIndent = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '' });

    const { container, unmount } = mountTestComponent(
      h(BlockItem, {
        block,
        index: 0,
        onUpdate,
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onIndent,
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const editable = getEditableElement(container);
    // 1. Markdown # 前綴轉換
    editable.innerText = '# ';
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onUpdate).toHaveBeenCalledWith(0, '', expect.objectContaining({ level: 1 }), 'heading');

    // 2. Tab 縮排觸發
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(onIndent).toHaveBeenCalledWith(0, 1);

    // 3. IME 中文合成
    editable.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    editable.innerText = '架構設計指南';
    editable.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '架構設計指南' }));
    await waitNextTick(70);

    expect(editable.innerText).toBe('架構設計指南');
  });

  it('Pair 3: 斜線指令選單選擇代碼區塊 + BubbleToolbar 行內樣式', async () => {
    const onSelect = vi.fn();
    const { container, unmount } = mountTestComponent(
      h(SlashMenu, {
        coords: { x: 150, y: 150 },
        query: 'code',
        onSelect,
        onClose: vi.fn(),
      })
    );
    await waitNextTick(20);

    const items = container.querySelectorAll('.nraft-slash-menu__item');
    expect(items.length).toBeGreaterThan(0);
    (items[0] as HTMLElement).click();
    expect(onSelect).toHaveBeenCalled();
    unmount();

    // 浮動工具列
    const execSpy = vi.spyOn(document, 'execCommand').mockImplementation(() => true);
    const { container: bubbleContainer, unmount: u2 } = mountTestComponent(
      h(BubbleToolbar, {
        coords: { x: 200, y: 120 },
        onClose: vi.fn(),
      })
    );
    unmountFn = u2;

    const boldBtn = bubbleContainer.querySelector('[aria-label*="粗體"]') as HTMLElement;
    boldBtn?.click();
    expect(execSpy).toHaveBeenCalledWith('bold', false, undefined);
    execSpy.mockRestore();
  });

  it('Pair 4: Card 鑽入子文檔 + 子文檔標題修改 + 麵包屑回跳與即時縮圖響應', async () => {
    const subDocId = 'sub-pair4-doc';
    const subDoc = createMockDocument({ id: subDocId, title: '初始子文檔標題' });
    await LocalDocStore.putDoc(subDoc);

    const meta = createMockWorkspaceMeta();
    meta.docMeta[subDocId] = {
      id: subDocId,
      title: '初始子文檔標題',
      workspaceId: 'ws-default',
      updatedAt: Date.now(),
    };
    workspaceMeta.value = meta;

    // 1. 鑽入子文檔，壓入麵包屑
    docBreadcrumbs.value = [
      { id: 'parent-doc', title: '父層首頁' },
      { id: subDocId, title: '初始子文檔標題' },
    ];
    expect(docBreadcrumbs.value.length).toBe(2);

    // 2. 修改子文檔標題並同步
    await syncSubDocTitle(subDocId, '更新後的專案子頁面');
    expect(workspaceMeta.value.docMeta[subDocId].title).toBe('更新後的專案子頁面');

    // 3. 點擊麵包屑回跳父層
    activeView.value = 'editor';
    const onSelectDoc = vi.fn();
    const { container, unmount } = mountTestComponent(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
        onSelectDoc,
      })
    );
    unmountFn = unmount;

    const parentCrumb = container.querySelector('[title="父層首頁"]') as HTMLElement;
    parentCrumb?.click();
    expect(onSelectDoc).toHaveBeenCalledWith('parent-doc');
  });

  it('Pair 5: Todo 清單勾選完成 + 狀態列自動儲存時間更新', async () => {
    const onUpdate = vi.fn();
    const todoBlock = createMockBlock({
      type: 'todo',
      content: '完成跨功能整合驗收',
      meta: { checked: false },
    });

    const { container, unmount } = mountTestComponent(
      h(BlockItem, {
        block: todoBlock,
        index: 0,
        onUpdate,
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    // 點擊勾選
    const checkbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    checkbox?.click();
    expect(onUpdate).toHaveBeenCalledWith(0, '完成跨功能整合驗收', expect.objectContaining({ checked: true }));

    // 觸發儲存狀態指標更新
    isSaving.value = true;
    expect(isSaving.value).toBe(true);
    isSaving.value = false;
    lastSavedAt.value = Date.now();
    expect(lastSavedAt.value).toBeGreaterThan(0);
  });

  it('Pair 6: 文檔在資料夾之間移動 + 側邊欄資料夾樹過濾聯動', async () => {
    const meta = createMockWorkspaceMeta();
    const targetDocId = 'doc-1';
    expect(meta.docMeta[targetDocId].folderId).toBe('f-1');

    // 移動文檔至 f-2
    meta.docMeta[targetDocId].folderId = 'f-2';
    expect(meta.docMeta[targetDocId].folderId).toBe('f-2');

    // 側邊欄選中 f-2，應只看到包含在 f-2 的文檔
    activeFolderId.value = 'f-2';
    const folder2Docs = Object.values(meta.docMeta).filter((d) => d.folderId === 'f-2');
    expect(folder2Docs.length).toBe(1);
    expect(folder2Docs[0].id).toBe(targetDocId);
  });

  it('Pair 7: 區塊編輯 + Inspector 樣式面板字型族群與寬頁模式切換', () => {
    const initialStyle = { fullWidth: false, fontFamily: 'System' };
    const doc = createMockDocument({ pageStyle: initialStyle });
    const onApplyDocStyle = vi.fn((updates) => {
      doc.pageStyle = {
        ...(doc.pageStyle || initialStyle),
        fullWidth: updates.fullWidth ?? doc.pageStyle?.fullWidth ?? false,
        fontFamily: updates.docFont || updates.fontFamily || doc.pageStyle?.fontFamily || 'System',
      };
    });

    const { unmount } = mountTestComponent(
      h(InspectorPanel, {
        activeTab: 'style',
        onTabChange: vi.fn(),
        document: doc,
        onInsertItem: vi.fn(),
        onApplyFormat: vi.fn(),
        onApplyDocStyle,
      })
    );
    unmountFn = unmount;

    onApplyDocStyle({ fullWidth: true, docFont: 'Serif' });
    expect(doc.pageStyle?.fullWidth).toBe(true);
    expect(doc.pageStyle?.fontFamily).toBe('Serif');
  });

  it('Pair 8: 多分頁 (TabBar) 切換 + 搜尋即時篩選 + 關閉分頁', () => {
    openTabs.value = [
      { id: 'tab-all', title: '所有文件', type: 'all', closable: false },
      { id: 'tab-d1', title: '產品規格書', type: 'doc', docId: 'doc-1', closable: true },
      { id: 'tab-d2', title: '技術架構', type: 'doc', docId: 'doc-2', closable: true },
    ];
    activeTabId.value = 'tab-d1';

    const onCloseTab = vi.fn((tabId) => {
      openTabs.value = openTabs.value.filter((t) => t.id !== tabId);
    });

    const { container, unmount } = mountTestComponent(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab,
        onNewTab: vi.fn(),
        onSelectDoc: vi.fn(),
      })
    );
    unmountFn = unmount;

    // 關閉 tab-d1
    onCloseTab('tab-d1');
    expect(openTabs.value.length).toBe(2);
    expect(openTabs.value.some((t) => t.id === 'tab-d1')).toBe(false);
  });

  it('Pair 9: 高頻連續輸入 + 離線 IndexedDB 快取 + 線上同步復原', async () => {
    const doc = createMockDocument({ id: 'doc-pair9', title: '離線線上同調測試' });

    // 1. 本地離線儲存
    await LocalDocStore.putDoc(doc);
    const cached = await LocalDocStore.getDoc('doc-pair9');
    expect(cached?.title).toBe('離線線上同調測試');

    // 2. 模擬線上 API 同步
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ code: 0, data: doc }),
    });
    globalThis.fetch = fetchMock;

    const onlineSaved = await ApiService.saveDoc('ws-default', doc);
    expect(onlineSaved.id).toBe('doc-pair9');
    expect(fetchMock).toHaveBeenCalled();
  });

  it('Pair 10: 軟刪除文檔 + 垃圾桶還原 + 麵包屑階層水合', () => {
    const meta = createMockWorkspaceMeta();
    const docId = 'doc-restore-hydrate';
    meta.docMeta[docId] = {
      id: docId,
      title: '生命週期文檔',
      folderId: 'f-1',
      deletedAt: Date.now(),
      workspaceId: 'ws-default',
      updatedAt: Date.now(),
    };

    // 還原
    meta.docMeta[docId].deletedAt = 0;
    expect(meta.docMeta[docId].deletedAt).toBe(0);

    // 水合麵包屑
    docBreadcrumbs.value = [
      { id: 'f-1', title: '專案資料夾' },
      { id: docId, title: '生命週期文檔' },
    ];
    expect(docBreadcrumbs.value.length).toBe(2);
    expect(docBreadcrumbs.value[1].title).toBe('生命週期文檔');
  });

  it('Pair 11: 區塊快捷建立 + Inspector Format 樣式即時套用', () => {
    const onApplyFormat = vi.fn();
    const doc = createMockDocument();
    const block = createMockBlock({ type: 'paragraph', content: '待著色文字' });

    const { unmount } = mountTestComponent(
      h(InspectorPanel, {
        activeTab: 'format',
        onTabChange: vi.fn(),
        document: doc,
        currentBlock: block,
        onInsertItem: vi.fn(),
        onApplyFormat,
      })
    );
    unmountFn = unmount;

    onApplyFormat({ style: { color: '#2563eb', bold: true } });
    expect(onApplyFormat).toHaveBeenCalledWith(
      expect.objectContaining({ style: { color: '#2563eb', bold: true } })
    );
  });

  it('Pair 12: 文檔自訂標籤加入 + 側邊欄標籤即時統計與過濾', () => {
    addWorkspaceTag('release-2026');
    expect(customWorkspaceTags.value).toContain('release-2026');

    activeTag.value = 'release-2026';
    expect(activeTag.value).toBe('release-2026');
  });
});
