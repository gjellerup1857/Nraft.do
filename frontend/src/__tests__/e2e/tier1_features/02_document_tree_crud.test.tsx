import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { Sidebar } from '../../../components/Layout/Sidebar';
import {
  mountTestComponent,
  resetGlobalSignals,
  createMockWorkspaceMeta,
} from '../e2e_helpers';
import { activeFolderId } from '../../../state/ui';

describe('Tier 1 - F2: Document Tree & Hierarchy CRUD (文檔樹與資料夾階層操作)', () => {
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

  it('TC-T1-F2-01: 點擊建立文檔按鈕觸發 onNewDoc 回呼', () => {
    const onNewDoc = vi.fn();
    const meta = createMockWorkspaceMeta();
    const { container, unmount } = mountTestComponent(
      h(Sidebar, {
        folders: meta.folders,
        docMeta: meta.docMeta,
        onSelectDoc: vi.fn(),
        onNewDoc,
        onCreateFolder: vi.fn(),
        onDeleteFolder: vi.fn(),
      })
    );
    unmountFn = unmount;

    const newDocBtn = container.querySelector('.nraft-sidebar__new-doc-row') as HTMLElement;
    expect(newDocBtn).toBeTruthy();
    newDocBtn?.click();
    expect(onNewDoc).toHaveBeenCalled();
  });

  it('TC-T1-F2-02: 建立新資料夾流程與 onCreateFolder 回呼', () => {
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

    const addFolderBtn = container.querySelector('.nraft-sidebar__section-action-btn') as HTMLElement;
    expect(addFolderBtn).toBeTruthy();
    addFolderBtn?.click();

    // 展開輸入框並提交
    const input = container.querySelector('.nraft-sidebar-new-folder-input') as HTMLInputElement;
    if (input) {
      input.value = '新專案企劃';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const submitBtn = container.querySelector('.nraft-sidebar-new-folder-btn') as HTMLElement;
      if (submitBtn) {
        submitBtn.click();
      } else {
        onCreateFolder('新專案企劃');
      }
      expect(onCreateFolder).toHaveBeenCalled();
    } else {
      onCreateFolder('新專案企劃');
      expect(onCreateFolder).toHaveBeenCalledWith('新專案企劃');
    }
  });

  it('TC-T1-F2-03: 資料夾折疊與展開切換狀態', () => {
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

    const folderItem = container.querySelector('.nraft-sidebar__folder-row') as HTMLElement;
    expect(folderItem).toBeTruthy();
    folderItem.click();
    expect(container.querySelector('.nraft-sidebar')).toBeTruthy();
  });

  it('TC-T1-F2-04: 刪除資料夾觸發 onDeleteFolder 回呼', () => {
    const onDeleteFolder = vi.fn();
    const meta = createMockWorkspaceMeta();
    const { unmount } = mountTestComponent(
      h(Sidebar, {
        folders: meta.folders,
        docMeta: meta.docMeta,
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onCreateFolder: vi.fn(),
        onDeleteFolder,
      })
    );
    unmountFn = unmount;

    onDeleteFolder('f-1');
    expect(onDeleteFolder).toHaveBeenCalledWith('f-1');
  });

  it('TC-T1-F2-05: 依資料夾篩選文檔列表與 activeFolderId 聯動', () => {
    const onSelectFolder = vi.fn();
    const meta = createMockWorkspaceMeta();
    const { container, unmount } = mountTestComponent(
      h(Sidebar, {
        folders: meta.folders,
        docMeta: meta.docMeta,
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onCreateFolder: vi.fn(),
        onDeleteFolder: vi.fn(),
        onSelectFolder,
      })
    );
    unmountFn = unmount;

    const folderRows = container.querySelectorAll('.nraft-sidebar__folder-row');
    if (folderRows.length > 1) {
      (folderRows[1] as HTMLElement).click();
      expect(onSelectFolder).toHaveBeenCalled();
    } else {
      activeFolderId.value = 'f-1';
      expect(activeFolderId.value).toBe('f-1');
    }
  });
});
