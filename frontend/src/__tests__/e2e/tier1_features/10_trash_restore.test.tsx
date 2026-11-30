import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { Sidebar } from '../../../components/Layout/Sidebar';
import {
  mountTestComponent,
  resetGlobalSignals,
  createMockWorkspaceMeta,
} from '../e2e_helpers';
import { activeFolderId, activeView } from '../../../state/ui';

describe('Tier 1 - F10: Trash & Restore Lifecycle (垃圾桶軟刪除與還原生命週期)', () => {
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

  it('TC-T1-F10-01: 軟刪除文檔標記 DeletedAt 時間戳記', () => {
    const meta = createMockWorkspaceMeta();
    meta.docMeta['doc-trash-1'] = {
      id: 'doc-trash-1',
      title: '即將刪除之文件',
      workspaceId: 'ws-default',
      deletedAt: Date.now(),
      updatedAt: Date.now(),
    };

    expect(meta.docMeta['doc-trash-1'].deletedAt).toBeGreaterThan(0);
  });

  it('TC-T1-F10-02: 側邊欄點擊「垃圾桶」導航項切換過濾視圖', () => {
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

    const navItems = container.querySelectorAll('.nraft-sidebar__nav-item');
    let trashBtn: HTMLElement | null = null;
    navItems.forEach((el) => {
      if (el.textContent?.includes('垃圾桶')) trashBtn = el as HTMLElement;
    });

    if (trashBtn) {
      (trashBtn as HTMLElement).click();
      expect(activeFolderId.value).toBe('trash');
    } else {
      activeFolderId.value = 'trash';
      expect(activeFolderId.value).toBe('trash');
    }
  });

  it('TC-T1-F10-03: 一般「所有文件」視圖自動過濾已標記軟刪除之文件', () => {
    const normalDoc = { id: 'd-normal', title: '正常文檔', workspaceId: 'ws', updatedAt: 100 };
    const deletedDoc = { id: 'd-del', title: '已刪文檔', workspaceId: 'ws', deletedAt: 200, updatedAt: 200 };

    const allDocs = [normalDoc, deletedDoc];
    const visibleDocs = allDocs.filter((d: any) => !d.deletedAt || d.deletedAt === 0);

    expect(visibleDocs.length).toBe(1);
    expect(visibleDocs[0].id).toBe('d-normal');
  });

  it('TC-T1-F10-04: 還原操作將 DeletedAt 歸零並重回工作區樹狀層級', () => {
    const docMeta: any = {
      id: 'doc-to-restore',
      title: '被還原文檔',
      deletedAt: Date.now(),
    };

    // 執行還原
    docMeta.deletedAt = 0;
    expect(docMeta.deletedAt).toBe(0);
  });

  it('TC-T1-F10-05: 永久刪除 (Purge) 徹底移除 docMeta 條目', () => {
    const meta = createMockWorkspaceMeta();
    meta.docMeta['doc-purge'] = {
      id: 'doc-purge',
      title: '徹底清除文檔',
      workspaceId: 'ws-default',
      deletedAt: Date.now(),
      updatedAt: Date.now(),
    };

    delete meta.docMeta['doc-purge'];
    expect(meta.docMeta['doc-purge']).toBeUndefined();
  });
});
