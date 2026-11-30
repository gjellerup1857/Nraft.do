import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { h } from 'preact';
import { TableBlockItem } from '../../src/components/Editor/TableBlockItem';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { createMockBlock, mountComponent, waitNextTick } from '../test_helpers';
import {
  breakpoint,
  updateViewportDimensions,
} from '../../src/state/responsive';
import { sidebarCollapsed, activeView } from '../../src/state/ui';
import { Document, DocSummary } from '../../src/types';

describe('Worker 4: 核心編輯器畫布與表格水平滾動 RWD 測試套件', () => {
  let unmountFn: (() => void) | null = null;
  const originalInnerWidth = window.innerWidth;
  const originalInnerHeight = window.innerHeight;

  beforeEach(() => {
    sidebarCollapsed.value = false;
    activeView.value = 'editor';
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: originalInnerWidth });
    Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: originalInnerHeight });
    updateViewportDimensions();
  });

  describe('TC-RWD-TBL-01: 表格水平滾動容器與結構適配', () => {
    it('正確渲染 nui-table-scroll-container 滾動容器與 nui-mini-table 表格本體', () => {
      const block = createMockBlock({
        type: 'table',
        meta: {
          tableHeaders: ['欄位 1', '欄位 2', '欄位 3', '欄位 4'],
          tableRows: [['A', 'B', 'C', 'D']],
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

      const scrollContainer = container.querySelector('.nui-table-scroll-container');
      expect(scrollContainer).not.toBeNull();

      const table = container.querySelector('.nui-mini-table');
      expect(table).not.toBeNull();
      expect(scrollContainer?.contains(table)).toBe(true);
    });

    it('點擊表格進入 active 狀態，賦予 is-active-table 類名以利觸控設備操作工具列', async () => {
      const block = createMockBlock({
        type: 'table',
        meta: {
          tableHeaders: ['A', 'B'],
          tableRows: [['1', '2']],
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

      const wrap = container.querySelector('.nraft-block-item__table-wrap') as HTMLElement;
      expect(wrap).not.toBeNull();
      expect(wrap.classList.contains('is-active-table')).toBe(false);

      // 模擬在手機/觸控端點擊表格
      wrap.click();
      await waitNextTick();

      expect(wrap.classList.contains('is-active-table')).toBe(true);
    });

    it('滾動容器支援動態感知滾動邊界並掛載 can-scroll-left / can-scroll-right 陰影類名', async () => {
      const block = createMockBlock({
        type: 'table',
        meta: {
          tableHeaders: ['A', 'B', 'C', 'D', 'E'],
          tableRows: [['1', '2', '3', '4', '5']],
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

      const scrollFrame = container.querySelector('.nui-table-scroll-frame') as HTMLElement;
      const scrollContainer = container.querySelector('.nui-table-scroll-container') as HTMLElement;
      expect(scrollFrame).not.toBeNull();
      expect(scrollContainer).not.toBeNull();
      expect(scrollFrame.contains(scrollContainer)).toBe(true);

      // 模擬容器滾動位置：在右側還有可滾動區域
      Object.defineProperty(scrollContainer, 'scrollWidth', { configurable: true, value: 800 });
      Object.defineProperty(scrollContainer, 'clientWidth', { configurable: true, value: 400 });
      Object.defineProperty(scrollContainer, 'scrollLeft', { configurable: true, value: 50 });

      // 觸發 scroll 事件
      scrollContainer.dispatchEvent(new Event('scroll'));
      await waitNextTick();

      expect(scrollContainer.classList.contains('can-scroll-left')).toBe(true);
      expect(scrollContainer.classList.contains('can-scroll-right')).toBe(true);
      expect(scrollFrame.classList.contains('can-scroll-left')).toBe(true);
      expect(scrollFrame.classList.contains('can-scroll-right')).toBe(true);
    });
  });

  describe('TC-RWD-ED-02: 核心編輯器畫布斷點響應式整合', () => {
    const mockDoc: Document = {
      id: 'doc-rwd-1',
      title: 'RWD 測試筆記',
      blocks: [{ id: 'b1', type: 'paragraph', content: '內容' }],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const mockAllDocs: DocSummary[] = [
      { id: 'doc-rwd-1', title: 'RWD 測試筆記', updatedAt: Date.now() },
    ];

    it('在手機端尺寸 (< 768px) 下，編輯器外層掛載 rwd-editor--mobile 與 data-screen-size="mobile"', async () => {
      Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 375 });
      Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: 812 });
      updateViewportDimensions();

      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: mockDoc,
          allDocs: mockAllDocs,
          backlinks: [],
          onSave: vi.fn(),
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn().mockResolvedValue(mockDoc),
        })
      );
      unmountFn = unmount;

      const editorContainer = container.querySelector('.nraft-editor-container') as HTMLElement;
      expect(editorContainer).not.toBeNull();
      expect(editorContainer.classList.contains('rwd-editor--mobile')).toBe(true);
      expect(editorContainer.getAttribute('data-screen-size')).toBe('mobile');
    });

    it('在平板端尺寸 (768px~1023px) 下，編輯器外層掛載 rwd-editor--tablet 與 data-screen-size="tablet"', async () => {
      Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 820 });
      Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: 1180 });
      updateViewportDimensions();

      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: mockDoc,
          allDocs: mockAllDocs,
          backlinks: [],
          onSave: vi.fn(),
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn().mockResolvedValue(mockDoc),
        })
      );
      unmountFn = unmount;

      const editorContainer = container.querySelector('.nraft-editor-container') as HTMLElement;
      expect(editorContainer).not.toBeNull();
      expect(editorContainer.classList.contains('rwd-editor--tablet')).toBe(true);
      expect(editorContainer.getAttribute('data-screen-size')).toBe('tablet');
    });

    it('在桌面端尺寸 (>= 1024px) 下，編輯器外層掛載 rwd-editor--desktop 與 data-screen-size="desktop"', async () => {
      Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1280 });
      Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: 900 });
      updateViewportDimensions();

      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: mockDoc,
          allDocs: mockAllDocs,
          backlinks: [],
          onSave: vi.fn(),
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn().mockResolvedValue(mockDoc),
        })
      );
      unmountFn = unmount;

      const editorContainer = container.querySelector('.nraft-editor-container') as HTMLElement;
      expect(editorContainer).not.toBeNull();
      expect(editorContainer.classList.contains('rwd-editor--desktop')).toBe(true);
      expect(editorContainer.getAttribute('data-screen-size')).toBe('desktop');
    });

    it('在手機端點擊返回按鈕時，智慧側邊欄策略保持 sidebarCollapsed 為 true 避免覆蓋總管清單', async () => {
      Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 390 });
      updateViewportDimensions();
      sidebarCollapsed.value = true;

      const { container, unmount } = mountComponent(
        h(BlockEditor, {
          document: mockDoc,
          allDocs: mockAllDocs,
          backlinks: [],
          onSave: vi.fn(),
          onDocLinkClick: vi.fn(),
          onQuickCreateDoc: vi.fn().mockResolvedValue(mockDoc),
        })
      );
      unmountFn = unmount;

      const backBtn = container.querySelector('.nui-back-btn') as HTMLButtonElement;
      expect(backBtn).not.toBeNull();

      backBtn.click();
      await waitNextTick();

      expect(activeView.value).toBe('explorer');
      expect(sidebarCollapsed.value).toBe(true);
    });

    it('SCSS 防破圖與無陰影滾動樣式契約：非滾動表格外框、薄型滾動條、無頂部/檢查器陰影與檢查器留白', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const rwdEditorScss = fs.readFileSync(path.resolve(__dirname, '../../src/styles/_rwd_editor.scss'), 'utf-8');
      const mainScss = fs.readFileSync(path.resolve(__dirname, '../../src/styles/main.scss'), 'utf-8');

      // 1. 表格外框應使用 overflow: clip 與圓角邊框，且不應再於捲動層或外框疊加灰色陰影
      expect(rwdEditorScss).toMatch(/\.nui-table-scroll-frame\s*\{[^}]*overflow:\s*clip;/);
      expect(rwdEditorScss).not.toMatch(/can-scroll-right::after/);

      // 2. .nraft-block-item__table-wrap 不應再建立雙層滾動容器
      expect(mainScss).toMatch(/\.nraft-block-item__table-wrap\s*\{[^}]*overflow:\s*visible;/);

      // 3. 編輯器主捲動區使用薄型滾動條、導覽列下方不產生額外陰影、檢查器無側邊陰影且保留底部空間
      expect(mainScss).toMatch(/\.nraft-editor-scroll\s*\{[^}]*scrollbar-width:\s*thin;/);
      expect(mainScss).not.toMatch(/\.nraft-editor-workspace--scrolled::before/);
      expect(mainScss).toMatch(/\.nraft-nui-inspector-panel\s*\{[^}]*box-shadow:\s*none;/);
      expect(mainScss).toMatch(/\.nui-inspector-body\s*\{[^}]*overflow-x:\s*hidden;[^}]*padding:\s*14px\s+16px\s+76px\s+16px;/);
    });
  });
});
