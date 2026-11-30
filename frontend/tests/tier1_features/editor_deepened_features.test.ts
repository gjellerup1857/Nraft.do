import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { CardBlockItem } from '../../src/components/Editor/CardBlockItem';
import { TableBlockItem } from '../../src/components/Editor/TableBlockItem';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { TabBar } from '../../src/components/Layout/TabBar';
import { SlashMenu } from '../../src/components/Editor/SlashMenu';
import { appTheme, isSharedDocView } from '../../src/state/ui';
import { createMockBlock, createMockDocument, mountComponent, waitNextTick } from '../test_helpers';

describe('Nraft 深化功能驗證套件 (Nraft Deepened Features Suite)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  // ──────────────────────────────────────────
  // 1. Card / Page 卡片化折疊展開與一鍵還原
  // ──────────────────────────────────────────
  it('TC-NRAFT-CARD-01: Card 支援折疊與展開切換，並能一鍵還原為文字段落', async () => {
    const onUpdate = vi.fn();
    const onDrillDown = vi.fn();
    const block = createMockBlock({
      type: 'card',
      content: '專案架構卡片',
      meta: {
        cardTitle: '專案架構卡片',
        cardExcerpt: '詳細架構細節說明...',
        cardTheme: 'ocean',
        cardIcon: '🚀',
        isExpanded: true,
      },
    });

    const { container, unmount } = mountComponent(
      h(CardBlockItem, {
        block,
        index: 0,
        onUpdate,
        onDrillDown,
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    // 初始為展開狀態，包含摘要
    expect(container.querySelector('.nraft-subpage-card__excerpt')).not.toBeNull();

    // 點擊折疊收合按鈕
    const expandToggleBtn = container.querySelector('button[title="收合折疊內容"]') as HTMLButtonElement;
    expect(expandToggleBtn).not.toBeNull();
    expandToggleBtn.click();
    await waitNextTick();

    // 驗證 onUpdate 傳遞 isExpanded: false
    expect(onUpdate).toHaveBeenCalledWith(
      0,
      '專案架構卡片',
      expect.objectContaining({ isExpanded: false })
    );

    // 測試一鍵還原按鈕
    const unwrapBtn = container.querySelector('button[title="取消卡片化，還原為段落文字"]') as HTMLButtonElement;
    expect(unwrapBtn).not.toBeNull();
    unwrapBtn.click();
    expect(onUpdate).toHaveBeenCalledWith(0, '專案架構卡片', {}, 'paragraph');
  });

  // ──────────────────────────────────────────
  // 2. 表格 Resizable Columns
  // ──────────────────────────────────────────
  it('TC-NRAFT-TABLE-01: 表格欄位具備拖曳調整欄寬把手 (nui-table-col-resizer)', () => {
    const block = createMockBlock({
      type: 'table',
      meta: {
        tableHeaders: ['品名', '單價', '數量'],
        tableRows: [['項目 A', '10', '2']],
        columnWidths: [180, 100, 80],
      },
    });

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    // 驗證每個欄位均包含 resizer
    const resizers = container.querySelectorAll('.nui-table-col-resizer');
    expect(resizers.length).toBe(3);

    // 驗證套用了正確的 columnWidths 樣式
    const ths = container.querySelectorAll('.nui-table-th-item');
    expect((ths[0] as HTMLElement).style.width).toBe('180px');
    expect((ths[1] as HTMLElement).style.width).toBe('100px');
    expect((ths[2] as HTMLElement).style.width).toBe('80px');
  });

  // ──────────────────────────────────────────
  // 3. 全域深淺色主題切換按鈕
  // ──────────────────────────────────────────
  it('TC-NRAFT-THEME-01: TabBar 頂部導航列包含深淺色模式一鍵切換按鈕', async () => {
    appTheme.value = 'light';

    const { container, unmount } = mountComponent(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
      })
    );
    unmountFn = unmount;

    const themeToggleBtn = container.querySelector('.nui-header-theme-toggle') as HTMLButtonElement;
    expect(themeToggleBtn).not.toBeNull();

    // 點擊切換為深色模式
    themeToggleBtn.click();
    await waitNextTick();
    expect(appTheme.value).toBe('dark');

    // 再次點擊切換為淺色模式
    themeToggleBtn.click();
    await waitNextTick();
    expect(appTheme.value).toBe('light');
  });

  // ──────────────────────────────────────────
  // 4. 確認系統已移除預設範本與斜線選單範本庫項目
  // ──────────────────────────────────────────
  it('TC-NRAFT-TEMPLATES-01: SlashMenu 與空白文件不再提供系統默認範本入口', async () => {
    const { container, unmount } = mountComponent(
      h(SlashMenu, {
        query: 'template',
        coords: { x: 100, y: 100 },
        onSelect: vi.fn(),
        onClose: vi.fn(),
      })
    );
    await waitNextTick();
    expect(container.textContent).not.toContain('範本庫');
    expect(container.textContent).not.toContain('Templates');
    unmount();
  });

  // ──────────────────────────────────────────
  // 5. 分享文件網址閱讀模式 (隱藏側邊欄、頂部導航與預設佔滿寬度)
  // ──────────────────────────────────────────
  it('TC-NRAFT-SHARED-VIEW-01: 分享文件網址閱讀模式 (isSharedDocView) 隱藏頂部列與右側面板，並預設佔滿寬度', async () => {
    isSharedDocView.value = true;
    const doc = createMockDocument({
      id: 'doc-shared-1',
      title: '分享給別人的文章',
      fullWidth: false,
      blocks: [createMockBlock({ type: 'paragraph', content: '純淨閱讀內容' })],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
      })
    );
    unmountFn = () => {
      isSharedDocView.value = false;
      unmount();
    };

    // 驗證外層容器帶有 nraft-editor-container--shared，且內部編輯器預設套用 nraft-editor--fullwidth 與 nraft-editor--shared-view
    expect(container.querySelector('.nraft-editor-container--shared')).not.toBeNull();
    expect(container.querySelector('.nraft-editor.nraft-editor--fullwidth.nraft-editor--shared-view')).not.toBeNull();

    // 驗證頂部 Header、右側 Inspector 面板與右側浮動工具條均不顯示
    expect(container.querySelector('.nui-editor-global-header')).toBeNull();
    expect(container.querySelector('.nui-inspector-collapsed-strip')).toBeNull();
    expect(container.querySelector('.nui-inspector-sidebar')).toBeNull();
  });
});
