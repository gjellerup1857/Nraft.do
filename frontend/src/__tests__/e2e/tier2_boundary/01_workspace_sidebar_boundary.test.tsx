import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { Sidebar } from '../../../components/Layout/Sidebar';
import {
  mountTestComponent,
  resetGlobalSignals,
  createMockWorkspaceMeta,
} from '../e2e_helpers';
import {
  activeView,
  activeTag,
  customWorkspaceTags,
  addWorkspaceTag,
  leftSidebarWidth,
} from '../../../state/ui';

describe('Tier 2 - F1 Boundary: Workspace Sidebar & Navigation (邊界與極端狀況)', () => {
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

  it('TC-T2-F1-01: 超長自訂標籤 (100+ 字元) 安全添加與渲染', () => {
    const longTag = 'tag_' + 'a'.repeat(120);
    addWorkspaceTag(longTag);

    expect(customWorkspaceTags.value).toContain(longTag);
    const meta = createMockWorkspaceMeta();
    const { container, unmount } = mountTestComponent(
      h(Sidebar, {
        folders: meta.folders,
        docMeta: meta.docMeta,
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onCreateFolder: vi.fn(),
        onDeleteFolder: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.querySelector('.nraft-sidebar')).toBeTruthy();
  });

  it('TC-T2-F1-02: 空標籤或純空白輸入防禦 (不新增空標籤)', () => {
    const prevLen = customWorkspaceTags.value.length;
    addWorkspaceTag('   ');
    addWorkspaceTag('');
    expect(customWorkspaceTags.value.length).toBe(prevLen);
  });

  it('TC-T2-F1-03: 重複標籤重複新增防禦 (Set 去重保證)', () => {
    addWorkspaceTag('unique-tag');
    const firstLen = customWorkspaceTags.value.length;
    addWorkspaceTag('unique-tag');
    addWorkspaceTag('#unique-tag'); // 自動剝除前導 #
    expect(customWorkspaceTags.value.length).toBe(firstLen);
  });

  it('TC-T2-F1-04: 側邊欄寬度數值極限邊界控制 (正常區間)', () => {
    leftSidebarWidth.value = 150;
    expect(leftSidebarWidth.value).toBe(150);
    leftSidebarWidth.value = 600;
    expect(leftSidebarWidth.value).toBe(600);
  });

  it('TC-T2-F1-05: 側邊欄高頻隨機視圖切換狀態無死鎖', () => {
    const views = ['explorer', 'tasks', 'calendar', 'settings'] as const;
    for (let i = 0; i < 20; i++) {
      activeView.value = views[i % views.length];
      expect(activeView.value).toBe(views[i % views.length]);
    }
  });
});
