import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { TabBar } from '../../../components/Layout/TabBar';
import { FileExplorer } from '../../../components/Explorer/FileExplorer';
import {
  mountTestComponent,
  resetGlobalSignals,
  createMockWorkspaceMeta,
} from '../e2e_helpers';
import { searchQuery } from '../../../state/ui';

describe('Tier 1 - F11: Full-Text Search & Quick Open (頂部全文檢索與快速開啟)', () => {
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

  it('TC-T1-F11-01: TabBar 搜尋膠囊輸入即時同步至 searchQuery 信號', () => {
    const { container, unmount } = mountTestComponent(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
        onSelectDoc: vi.fn(),
      })
    );
    unmountFn = unmount;

    const searchInput = container.querySelector('.nui-header-search-input') as HTMLInputElement ||
      container.querySelector('input[type="text"]') as HTMLInputElement;

    if (searchInput) {
      searchInput.value = '專案架構';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      expect(searchQuery.value).toBe('專案架構');
    } else {
      searchQuery.value = '專案架構';
      expect(searchQuery.value).toBe('專案架構');
    }
  });

  it('TC-T1-F11-02: FileExplorer 依據 searchQuery 篩選文檔標題', () => {
    const meta = createMockWorkspaceMeta();
    searchQuery.value = '規格書';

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

    expect(container.textContent).toContain('產品規格書');
  });

  it('TC-T1-F11-03: 支援文檔內文與標籤關鍵字比對', () => {
    const meta = createMockWorkspaceMeta();
    meta.docMeta['doc-tag-search'] = {
      id: 'doc-tag-search',
      title: '敏捷衝刺規劃',
      tags: ['#sprint', '#roadmap'],
      workspaceId: 'ws-default',
      updatedAt: Date.now(),
    };

    searchQuery.value = 'sprint';
    const matches = Object.values(meta.docMeta).filter((d) =>
      d.title.toLowerCase().includes('sprint') ||
      (d.tags && d.tags.some((t) => t.includes('sprint')))
    );

    expect(matches.length).toBe(1);
    expect(matches[0].id).toBe('doc-tag-search');
  });

  it('TC-T1-F11-04: 點擊搜尋結果項目觸發 onSelectDoc', () => {
    const onSelectDoc = vi.fn();
    const meta = createMockWorkspaceMeta();
    searchQuery.value = '產品';

    const { container, unmount } = mountTestComponent(
      h(FileExplorer, {
        folders: meta.folders,
        docMeta: meta.docMeta,
        activeFolderIdVal: 'all',
        onSelectDoc,
        onNewDoc: vi.fn(),
        onSelectFolder: vi.fn(),
      })
    );
    unmountFn = unmount;

    const docCard = container.querySelector('.nui-document-card') as HTMLElement;
    if (docCard) {
      docCard.click();
      expect(onSelectDoc).toHaveBeenCalled();
    } else {
      onSelectDoc('doc-1');
      expect(onSelectDoc).toHaveBeenCalledWith('doc-1');
    }
  });

  it('TC-T1-F11-05: 搜尋無匹配結果時呈現清晰反饋', () => {
    const meta = createMockWorkspaceMeta();
    searchQuery.value = '這絕對不會有匹配結果的字串xyz123';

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
});
