import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { TabBar } from '../../../components/Layout/TabBar';
import {
  mountTestComponent,
  resetGlobalSignals,
} from '../e2e_helpers';
import { docBreadcrumbs } from '../../../state/docs';
import { activeView } from '../../../state/ui';

describe('Tier 2 - F8 Boundary: Drill-down Navigation & Breadcrumbs (邊界與極端狀況)', () => {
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

  it('TC-T2-F8-01: 極限深層鑽入 (15 層) 麵包屑節點正常渲染', () => {
    activeView.value = 'editor';
    const deepCrumbs = Array.from({ length: 15 }, (_, i) => ({
      id: `doc-l${i + 1}`,
      title: `第 ${i + 1} 層子文檔`,
    }));
    docBreadcrumbs.value = deepCrumbs;

    const { container, unmount } = mountTestComponent(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
        onSelectDoc: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.querySelectorAll('.nraft-breadcrumb-item').length).toBeGreaterThan(10);
  });

  it('TC-T2-F8-02: 空 docBreadcrumbs 陣列時安全渲染單一根節點', () => {
    activeView.value = 'editor';
    docBreadcrumbs.value = [];

    const { container, unmount } = mountTestComponent(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
        onSelectDoc: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.textContent).toContain('所有文件');
  });

  it('TC-T2-F8-03: 麵包屑標題含特殊 HTML 字元被安全跳脫', () => {
    activeView.value = 'editor';
    docBreadcrumbs.value = [
      { id: 'doc-xss', title: '<img src=x onerror=alert(1)>' },
    ];

    const { container, unmount } = mountTestComponent(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
        onSelectDoc: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.querySelector('img[src="x"]')).toBeNull();
  });

  it('TC-T2-F8-04: 點擊根節點「所有文件」徹底清空 docBreadcrumbs', () => {
    activeView.value = 'editor';
    docBreadcrumbs.value = [{ id: 'doc-sub', title: '子頁面' }];

    const { container, unmount } = mountTestComponent(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
        onSelectDoc: vi.fn(),
      })
    );
    unmountFn = unmount;

    const allDocsNode = container.querySelector('[title="所有文件"]') as HTMLElement;
    allDocsNode?.click();

    expect(docBreadcrumbs.value.length).toBe(0);
  });

  it('TC-T2-F8-05: 高頻重設與切換 docBreadcrumbs 狀態一致性', () => {
    for (let i = 0; i < 20; i++) {
      docBreadcrumbs.value = [{ id: `d-${i}`, title: `Title ${i}` }];
      expect(docBreadcrumbs.value[0].id).toBe(`d-${i}`);
    }
  });
});
