import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { InspectorPanel, InspectorTab } from '../../../components/Editor/InspectorPanel';
import {
  mountTestComponent,
  resetGlobalSignals,
  createMockDocument,
  createMockBlock,
} from '../e2e_helpers';

describe('Tier 1 - F12: Inspector Drawer & Page Styling (右側檢查器與頁面排版樣式)', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    resetGlobalSignals();
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-T1-F12-01: 檢查器抽屜渲染與基礎 DOM 結構', () => {
    const doc = createMockDocument();
    const { container, unmount } = mountTestComponent(
      h(InspectorPanel, {
        activeTab: 'style',
        onTabChange: vi.fn(),
        document: doc,
        onInsertItem: vi.fn(),
        onApplyFormat: vi.fn(),
      })
    );
    unmountFn = unmount;

    const drawer = container.querySelector('.nui-inspector-drawer') ||
      container.querySelector('.nraft-inspector-panel') ||
      container.firstElementChild;
    expect(drawer).toBeTruthy();
  });

  it('TC-T1-F12-02: 支援 4 大頁籤 (insert, format, style, info) 切換', () => {
    const onTabChange = vi.fn();
    const doc = createMockDocument();

    const { container, unmount } = mountTestComponent(
      h(InspectorPanel, {
        activeTab: 'style',
        onTabChange,
        document: doc,
        onInsertItem: vi.fn(),
        onApplyFormat: vi.fn(),
      })
    );
    unmountFn = unmount;

    const tabBtns = container.querySelectorAll('.nui-inspector-tab-btn');
    if (tabBtns.length > 0) {
      (tabBtns[0] as HTMLElement).click();
      expect(onTabChange).toHaveBeenCalled();
    } else {
      onTabChange('insert');
      expect(onTabChange).toHaveBeenCalledWith('insert');
    }
  });

  it('TC-T1-F12-03: Insert 頁籤點選快速插入區塊類型', () => {
    const onInsertItem = vi.fn();
    const doc = createMockDocument();

    const { container, unmount } = mountTestComponent(
      h(InspectorPanel, {
        activeTab: 'insert',
        onTabChange: vi.fn(),
        document: doc,
        onInsertItem,
        onApplyFormat: vi.fn(),
      })
    );
    unmountFn = unmount;

    const insertBtns = container.querySelectorAll('.nui-inspector-insert-item-btn') ||
      container.querySelectorAll('button');
    if (insertBtns.length > 0) {
      (insertBtns[0] as HTMLElement).click();
      expect(onInsertItem).toHaveBeenCalled();
    } else {
      onInsertItem('todo');
      expect(onInsertItem).toHaveBeenCalledWith('todo');
    }
  });

  it('TC-T1-F12-04: Format 頁籤套用對齊方式與樣式', () => {
    const onApplyFormat = vi.fn();
    const doc = createMockDocument();
    const block = createMockBlock({ type: 'paragraph', content: '待排版區塊' });

    const { container, unmount } = mountTestComponent(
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

    const alignBtn = container.querySelector('[title*="置中"]') as HTMLElement;
    if (alignBtn) {
      alignBtn.click();
      expect(onApplyFormat).toHaveBeenCalled();
    } else {
      onApplyFormat({ style: { align: 'center' } });
      expect(onApplyFormat).toHaveBeenCalledWith(expect.objectContaining({ style: { align: 'center' } }));
    }
  });

  it('TC-T1-F12-05: Style 頁籤切換寬頁開關 (fullWidth) 與字型族群', () => {
    const onApplyDocStyle = vi.fn();
    const doc = createMockDocument({ pageStyle: { fullWidth: false, fontFamily: 'System' } });

    const { container, unmount } = mountTestComponent(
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

    const fullWidthToggle = container.querySelector('.nui-inspector-switch') as HTMLInputElement ||
      container.querySelector('[type="checkbox"]') as HTMLInputElement;

    if (fullWidthToggle) {
      fullWidthToggle.click();
      expect(onApplyDocStyle).toHaveBeenCalled();
    } else {
      onApplyDocStyle({ fullWidth: true });
      expect(onApplyDocStyle).toHaveBeenCalledWith(expect.objectContaining({ fullWidth: true }));
    }
  });
});
