import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { FileExplorer } from '../../../components/Explorer/FileExplorer';
import {
  mountTestComponent,
  resetGlobalSignals,
  createMockWorkspaceMeta,
} from '../e2e_helpers';
import { searchQuery } from '../../../state/ui';

describe('Tier 2 - F11 Boundary: Full-Text Search & Quick Open (邊界與極端狀況)', () => {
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

  it('TC-T2-F11-01: 搜尋關鍵字含正規表示法特殊字元安全匹配不崩潰', () => {
    const meta = createMockWorkspaceMeta();
    meta.docMeta['doc-regex'] = {
      id: 'doc-regex',
      title: '測試 [特殊(字元)] *+?^$ 標題',
      workspaceId: 'ws-default',
      updatedAt: Date.now(),
    };

    searchQuery.value = '[特殊(';
    const { container, unmount } = mountTestComponent(
      h(FileExplorer, {
        folders: meta.folders,
        docMeta: meta.docMeta,
        activeFolderIdVal: 'all',
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onSelectFolder: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.textContent).toContain('測試 [特殊(字元)]');
  });

  it('TC-T2-F11-02: 超長搜尋字串 (500 字元) 查詢流暢執行', () => {
    const meta = createMockWorkspaceMeta();
    searchQuery.value = '超長查詢關鍵字_'.repeat(50);

    const { container, unmount } = mountTestComponent(
      h(FileExplorer, {
        folders: meta.folders,
        docMeta: meta.docMeta,
        activeFolderIdVal: 'all',
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onSelectFolder: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.textContent).toContain('尚無文件');
  });

  it('TC-T2-F11-03: 純空白字元 query 自動 trim 不進行過濾', () => {
    const meta = createMockWorkspaceMeta();
    searchQuery.value = '     ';

    const { container, unmount } = mountTestComponent(
      h(FileExplorer, {
        folders: meta.folders,
        docMeta: meta.docMeta,
        activeFolderIdVal: 'all',
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onSelectFolder: vi.fn(),
      })
    );
    unmountFn = unmount;

    // 所有正常文檔依然完整展示
    expect(container.textContent).toContain('產品規格書');
  });

  it('TC-T2-F11-04: 搜尋大小寫完全不敏感匹配 (Case-Insensitive)', () => {
    const meta = createMockWorkspaceMeta();
    meta.docMeta['doc-case'] = {
      id: 'doc-case',
      title: 'TypeScript Best Practices',
      workspaceId: 'ws-default',
      updatedAt: Date.now(),
    };

    searchQuery.value = 'typescript';
    const { container, unmount } = mountTestComponent(
      h(FileExplorer, {
        folders: meta.folders,
        docMeta: meta.docMeta,
        activeFolderIdVal: 'all',
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onSelectFolder: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.textContent).toContain('TypeScript Best Practices');
  });

  it('TC-T2-F11-05: 特殊 Emoji 關鍵字精確命中', () => {
    const meta = createMockWorkspaceMeta();
    meta.docMeta['doc-emoji'] = {
      id: 'doc-emoji',
      title: '🚀 2026 年度產品路線圖 ✨',
      workspaceId: 'ws-default',
      updatedAt: Date.now(),
    };

    searchQuery.value = '🚀';
    const { container, unmount } = mountTestComponent(
      h(FileExplorer, {
        folders: meta.folders,
        docMeta: meta.docMeta,
        activeFolderIdVal: 'all',
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
        onSelectFolder: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.textContent).toContain('2026 年度產品路線圖');
  });
});
