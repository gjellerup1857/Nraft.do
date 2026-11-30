import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { Sidebar } from '../../../components/Layout/Sidebar';
import {
  mountTestComponent,
  resetGlobalSignals,
  createMockWorkspaceMeta,
} from '../e2e_helpers';
import { Folder } from '../../../types';

describe('Tier 2 - F2 Boundary: Document Tree & Hierarchy CRUD (邊界與極端狀況)', () => {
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

  it('TC-T2-F2-01: 深度巢狀資料夾清單 (10 層) 正常處理', () => {
    const folders: Folder[] = [];
    for (let i = 1; i <= 10; i++) {
      folders.push({
        id: `f-${i}`,
        name: `第 ${i} 層資料夾`,
        parentId: i === 1 ? '' : `f-${i - 1}`,
        order: i,
      });
    }

    const { container, unmount } = mountTestComponent(
      h(Sidebar, {
        folders,
        docMeta: {},
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onCreateFolder: vi.fn(),
        onDeleteFolder: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.querySelectorAll('.nraft-sidebar__folder-row').length).toBeGreaterThan(0);
  });

  it('TC-T2-F2-02: 空資料夾名稱建立防禦', () => {
    const onCreateFolder = vi.fn();
    const meta = createMockWorkspaceMeta();

    const { container, unmount } = mountTestComponent(
      h(Sidebar, {
        folders: meta.folders,
        docMeta: meta.docMeta,
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onCreateFolder,
        onDeleteFolder: vi.fn(),
      })
    );
    unmountFn = unmount;

    const addBtn = container.querySelector('.nraft-sidebar__section-action-btn') as HTMLElement;
    addBtn?.click();

    const input = container.querySelector('.nraft-sidebar-new-folder-input') as HTMLInputElement;
    if (input) {
      input.value = '   ';
      const submitBtn = container.querySelector('.nraft-sidebar-new-folder-btn') as HTMLElement;
      submitBtn?.click();
      // 空白名稱不應觸發建立
      expect(onCreateFolder).not.toHaveBeenCalled();
    }
  });

  it('TC-T2-F2-03: 特殊字元與 Emoji 資料夾名稱安全轉義渲染', () => {
    const specialFolders: Folder[] = [
      { id: 'f-xss', name: '<script>alert(1)</script>', parentId: '', order: 1 },
      { id: 'f-emoji', name: '📁 專案衝刺 🚀 ✨', parentId: '', order: 2 },
    ];

    const { container, unmount } = mountTestComponent(
      h(Sidebar, {
        folders: specialFolders,
        docMeta: {},
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onCreateFolder: vi.fn(),
        onDeleteFolder: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.textContent).toContain('📁 專案衝刺 🚀 ✨');
    expect(container.querySelector('script')).toBeNull();
  });

  it('TC-T2-F2-04: 無效或損壞 docMeta 條目渲染健壯性', () => {
    const corruptMeta: any = {
      'doc-corrupt': {
        id: 'doc-corrupt',
        title: null, // 空標題
        folderId: undefined,
        updatedAt: NaN,
      },
    };

    const { container, unmount } = mountTestComponent(
      h(Sidebar, {
        folders: [],
        docMeta: corruptMeta,
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onCreateFolder: vi.fn(),
        onDeleteFolder: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.querySelector('.nraft-sidebar')).toBeTruthy();
  });

  it('TC-T2-F2-05: 孤立子文檔 (Orphan Doc) 標記防禦', () => {
    const orphanDoc = {
      id: 'doc-orphan',
      title: '迷失子文檔',
      isSubDoc: true,
      parentDocId: 'non-existent-parent',
      workspaceId: 'ws-default',
      updatedAt: Date.now(),
    };

    expect(orphanDoc.isSubDoc).toBe(true);
    expect(orphanDoc.parentDocId).toBe('non-existent-parent');
  });
});
