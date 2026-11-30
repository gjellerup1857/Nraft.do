import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import '../test_helpers';
import { DocThumbnailPreview } from '../../src/components/Explorer/DocThumbnailPreview';
import { FileExplorer } from '../../src/components/Explorer/FileExplorer';
import { DocSummary, Document } from '../../src/types';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import { currentWorkspaceId, token } from '../../src/state/auth';
import { workspaceMeta, currentDoc } from '../../src/state/docs';
import { activeView } from '../../src/state/ui';

describe('Home Card Thumbnail Real Content Rendering (首頁卡片縮圖真實內容渲染)', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    token.value = '';
    currentWorkspaceId.value = 'ws-thumb';
    currentDoc.value = null;
    workspaceMeta.value = {
      workspaceId: 'ws-thumb',
      name: '縮圖測試空間',
      folders: [],
      docMeta: {},
    } as any;
  });

  afterEach(() => {
    render(null, container);
    container.remove();
    vi.restoreAllMocks();
    token.value = '';
    currentDoc.value = null;
  });

  it('TC-THUMB-01: 並排卡片區塊解析真實子文件標題與摘錄、拒絕顯示「新卡片」，並同時渲染後方表格內容', () => {
    const parentSummary: DocSummary = {
      id: 'doc-ai-home',
      title: '後台導入AI',
      folderId: '',
      updatedAt: Date.now(),
    };

    const fullDoc: Document = {
      id: 'doc-ai-home',
      workspaceId: 'ws-thumb',
      folderId: '',
      title: '後台導入AI',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      blocks: [
        { id: 'empty-top', type: 'paragraph', content: '' },
        {
          id: 'c-1',
          type: 'card',
          content: '新卡片',
          meta: {
            subDocId: 'sub-nlq',
            rowGroupId: 'row-ai-1',
            cardStyle: 'split',
            cardTheme: 'blue',
          },
        },
        {
          id: 'c-2',
          type: 'card',
          content: '新卡片',
          meta: {
            subDocId: 'sub-anomaly',
            rowGroupId: 'row-ai-1',
            cardStyle: 'split',
            cardTheme: 'dark',
          },
        },
        {
          id: 'c-3',
          type: 'card',
          content: '新卡片',
          meta: {
            subDocId: 'sub-cost',
            rowGroupId: 'row-ai-1',
            cardStyle: 'split',
            cardTheme: 'pink',
          },
        },
        {
          id: 'tbl-1',
          type: 'table',
          content: '',
          meta: {
            tableHeaders: ['功能', '實際問題示例', '必要資料', '建議'],
            tableRows: [
              ['自然語言查詢', '昨天各通道成功率？', '訂單與狀態', '第一期'],
              ['指標變動分析', '為什麼成功率下降？', '歷史訂單', '第一期'],
            ],
          },
        },
      ],
    };

    const docPreviews: Record<string, Document> = {
      'doc-ai-home': fullDoc,
      'sub-nlq': {
        id: 'sub-nlq',
        workspaceId: 'ws-thumb',
        folderId: '',
        parentDocId: 'doc-ai-home',
        isSubDoc: true,
        title: '自然語言查詢',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        blocks: [{ id: 'sb-1', type: 'heading', content: '1. 功能目標', meta: { level: 1 } }],
      },
      'sub-anomaly': {
        id: 'sub-anomaly',
        workspaceId: 'ws-thumb',
        folderId: '',
        parentDocId: 'doc-ai-home',
        isSubDoc: true,
        title: '指標變動分析',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        blocks: [{ id: 'sb-2', type: 'heading', content: '1. 背景與目標', meta: { level: 1 } }],
      },
      'sub-cost': {
        id: 'sub-cost',
        workspaceId: 'ws-thumb',
        folderId: '',
        parentDocId: 'doc-ai-home',
        isSubDoc: true,
        title: 'ai調用方案',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        blocks: [{ id: 'sb-3', type: 'paragraph', content: 'AI 調用成本分析' }],
      },
    };

    render(
      h(DocThumbnailPreview, {
        doc: parentSummary,
        fullDoc,
        docPreviews,
        docMeta: {},
      }),
      container
    );

    const text = container.textContent || '';
    expect(text).not.toContain('新卡片');

    // 三張卡片應並排渲染於同一 .mini-cards-row
    const row = container.querySelector('.mini-cards-row') as HTMLElement;
    expect(row).not.toBeNull();
    expect(row.style.gridTemplateColumns).toBe('repeat(3, minmax(0, 1fr))');

    const titles = Array.from(container.querySelectorAll('.mini-subcard__title')).map((el) =>
      el.textContent?.trim()
    );
    expect(titles).toEqual(['自然語言查詢', '指標變動分析', 'ai調用方案']);

    const excerpts = Array.from(container.querySelectorAll('.mini-subcard__excerpt')).map((el) =>
      el.textContent?.trim()
    );
    expect(excerpts).toEqual(['1. 功能目標', '1. 背景與目標', 'AI 調用成本分析']);

    // 真實表格微縮應精準渲染表頭與列資料，且沒有寫死假黃表格
    const headers = Array.from(container.querySelectorAll('.mini-doc-table thead th')).map((el) =>
      el.textContent?.trim()
    );
    expect(headers).toEqual(['功能', '實際問題示例', '必要資料', '建議']);
    expect(text).toContain('昨天各通道成功率？');
    expect(text).not.toContain('蘋果');
  });

  it('TC-THUMB-02: 標題不外露「#」前綴、支援表格 Excel 公式與行內 Markdown，且拒絕不安全媒體網址', () => {
    const docSummary: DocSummary = {
      id: 'doc-nlq-main',
      title: '自然語言查詢',
      folderId: '',
      coverImage: 'javascript:alert(1)',
      updatedAt: Date.now(),
    };

    const fullDoc: Document = {
      id: 'doc-nlq-main',
      workspaceId: 'ws-thumb',
      folderId: '',
      title: '自然語言查詢',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      blocks: [
        {
          id: 't-nlq',
          type: 'table',
          content: '',
          meta: {
            tableHeaders: ['項目', '數值'],
            tableRows: [
              ['基礎金額', '100'],
              ['含稅合計', '=SUM(B1,20)'],
            ],
          },
        },
        { id: 'd-1', type: 'divider', content: '' },
        { id: 'h-1', type: 'heading', content: '1. 功能目標 <script>bad()</script>', meta: { level: 1 } },
        { id: 'p-1', type: 'paragraph', content: '支援 **自然語言** 轉為 `SQL` 查詢' },
        { id: 'img-bad', type: 'image', content: '', meta: { url: 'javascript:alert(2)', alt: '不安全圖片' } },
      ],
    };

    render(
      h(DocThumbnailPreview, {
        doc: docSummary,
        fullDoc,
        docPreviews: { 'doc-nlq-main': fullDoc },
        docMeta: {},
      }),
      container
    );

    // 無 .mini-heading-mark 與 literal '#' 前綴
    expect(container.querySelector('.mini-heading-mark')).toBeNull();
    const h1 = container.querySelector('.mini-block-row--h1') as HTMLElement;
    expect(h1).not.toBeNull();
    expect(h1.textContent?.startsWith('#')).toBe(false);
    expect(h1.textContent).toContain('1. 功能目標');
    expect(h1.querySelector('script')).toBeNull();

    // Divider 使用乾淨線條元素而非 '——————'
    expect(container.querySelector('.mini-divider-line')).not.toBeNull();
    expect(container.textContent).not.toContain('——————');

    // 行內粗體與行內代碼應正確轉換，不殘留 '**' 與 '`'
    const boldEl = container.querySelector('.nraft-inline-bold');
    const codeEl = container.querySelector('.nraft-inline-code');
    expect(boldEl?.textContent).toBe('自然語言');
    expect(codeEl?.textContent).toBe('SQL');

    // 公式單元格應求值為 120
    const tds = Array.from(container.querySelectorAll('.mini-doc-table tbody td')).map((el) =>
      el.textContent?.trim()
    );
    expect(tds).toContain('120');

    // 不安全 javascript: 網址不得渲染 <img>
    expect(container.querySelectorAll('img').length).toBe(0);
  });

  it('TC-THUMB-03: FileExplorer 在本地快取缺漏且已登入時，自動透過 ApiService.getDoc 補齊文件及卡片子頁面並於主頁與看板渲染真實內容', async () => {
    token.value = 'test-jwt-token';
    vi.spyOn(LocalDocStore, 'getAllDocs').mockResolvedValue([]);
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(undefined as any);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined as any);

    const parentDoc: Document = {
      id: 'doc-remote-parent',
      workspaceId: 'ws-thumb',
      folderId: '',
      title: '線上文件',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      blocks: [
        {
          id: 'rc-1',
          type: 'card',
          content: '新卡片',
          meta: { subDocId: 'doc-remote-child', cardStyle: 'split', cardTheme: 'blue' },
        },
      ],
    };

    const childDoc: Document = {
      id: 'doc-remote-child',
      workspaceId: 'ws-thumb',
      folderId: '',
      parentDocId: 'doc-remote-parent',
      isSubDoc: true,
      title: '子卡片真實標題',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      blocks: [{ id: 'cb-1', type: 'paragraph', content: '子卡片真實內容第一行' }],
    };

    const getDocSpy = vi.spyOn(ApiService, 'getDoc').mockImplementation(async (_wsId: string, id: string) => {
      if (id === 'doc-remote-parent') return { document: parentDoc };
      if (id === 'doc-remote-child') return { document: childDoc };
      throw new Error('Not found');
    });

    const docMeta = {
      'doc-remote-parent': {
        id: 'doc-remote-parent',
        workspaceId: 'ws-thumb',
        folderId: '',
        title: '線上文件',
        updatedAt: Date.now(),
      },
    };

    await act(async () => {
      render(
        h(FileExplorer, {
          folders: [],
          docMeta: docMeta as any,
          activeFolderIdVal: 'all',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onSelectFolder: vi.fn(),
        }),
        container
      );
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 80));
    });

    expect(getDocSpy).toHaveBeenCalledWith('ws-thumb', 'doc-remote-parent');
    expect(getDocSpy).toHaveBeenCalledWith('ws-thumb', 'doc-remote-child');

    const thumb = container.querySelector('.nui-card-thumbnail');
    expect(thumb).not.toBeNull();
    expect(thumb!.textContent).toContain('子卡片真實標題');
    expect(thumb!.textContent).toContain('子卡片真實內容第一行');
    expect(thumb!.textContent).not.toContain('新卡片');

    // 點擊看板切換驗證 Kanban 摘要亦顯示真實標題而非「新卡片」
    const moreBtn = container.querySelector('[aria-label="更多檢視選項"]') as HTMLButtonElement;
    if (moreBtn) {
      await act(async () => {
        moreBtn.click();
      });
      const kanbanBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('看板')
      );
      if (kanbanBtn) {
        await act(async () => {
          kanbanBtn.click();
        });
        const kanbanPreview = container.querySelector('.nui-kanban-card__preview');
        expect(kanbanPreview?.textContent).toContain('子卡片真實標題');
        expect(kanbanPreview?.textContent).not.toContain('新卡片');
      }
    }

    activeView.value = 'explorer';
  });
});
