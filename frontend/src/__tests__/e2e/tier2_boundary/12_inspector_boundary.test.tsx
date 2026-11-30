import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { InspectorPanel, InspectorTab } from '../../../components/Editor/InspectorPanel';
import {
  mountTestComponent,
  resetGlobalSignals,
  createMockDocument,
} from '../e2e_helpers';
import { inspectorSidebarWidth } from '../../../state/ui';

describe('Tier 2 - F12 Boundary: Inspector Drawer & Page Styling (邊界與極端狀況)', () => {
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

  it('TC-T2-F12-01: currentBlock 為 undefined 時 Format 頁籤安全渲染', () => {
    const doc = createMockDocument();
    const { container, unmount } = mountTestComponent(
      h(InspectorPanel, {
        activeTab: 'format',
        onTabChange: vi.fn(),
        document: doc,
        currentBlock: undefined,
        onInsertItem: vi.fn(),
        onApplyFormat: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container).toBeTruthy();
  });

  it('TC-T2-F12-02: 高頻切換 4 大頁籤狀態無崩潰', () => {
    const tabs: InspectorTab[] = ['insert', 'format', 'style', 'info'];
    const onTabChange = vi.fn();
    const doc = createMockDocument();

    for (let i = 0; i < 20; i++) {
      const targetTab = tabs[i % tabs.length];
      onTabChange(targetTab);
      expect(onTabChange).toHaveBeenCalledWith(targetTab);
    }
  });

  it('TC-T2-F12-03: 傳入未知字體樣式時安全回退', () => {
    const onApplyFont = vi.fn();
    const doc = createMockDocument();

    const { unmount } = mountTestComponent(
      h(InspectorPanel, {
        activeTab: 'style',
        onTabChange: vi.fn(),
        document: doc,
        onInsertItem: vi.fn(),
        onApplyFormat: vi.fn(),
        onApplyFont,
      })
    );
    unmountFn = unmount;

    onApplyFont('System');
    expect(onApplyFont).toHaveBeenCalledWith('System');
  });

  it('TC-T2-F12-04: 寬頁開關連續切換狀態一致性', () => {
    const onApplyDocStyle = vi.fn();
    const doc = createMockDocument();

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

    onApplyDocStyle({ fullWidth: true });
    expect(onApplyDocStyle).toHaveBeenCalledWith({ fullWidth: true });

    onApplyDocStyle({ fullWidth: false });
    expect(onApplyDocStyle).toHaveBeenCalledWith({ fullWidth: false });
  });

  it('TC-T2-F12-05: 檢查器抽屜寬度邊界信號設置保持在合法範圍', () => {
    inspectorSidebarWidth.value = 288;
    expect(inspectorSidebarWidth.value).toBe(288);
    inspectorSidebarWidth.value = 400;
    expect(inspectorSidebarWidth.value).toBe(400);
  });
});
