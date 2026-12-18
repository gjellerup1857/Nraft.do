import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import '../test_helpers';
import { DocThumbnailPreview } from '../../src/components/Explorer/DocThumbnailPreview';
import { FileExplorer } from '../../src/components/Explorer/FileExplorer';
import { CardBlockItem } from '../../src/components/Editor/CardBlockItem';
import { DocSummary, Document } from '../../src/types';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import { currentWorkspaceId, token } from '../../src/state/auth';
import { workspaceMeta, currentDoc, sharedDocsCache, knownSubDocIds } from '../../src/state/docs';
import { activeView } from '../../src/state/ui';
import { getCardRealExcerpt, summarizeBlockForText } from '../../src/utils/cardDocHelper';
import { isSafeLinkMediaUrl } from '../../src/utils/linkCardHelper';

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
    sharedDocsCache.value = {};
    knownSubDocIds.value = new Set();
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

  it('TC-THUMB-04: DocThumbnailPreview 正確渲染 link 區塊的 regular / card / small 三種微縮卡片佈局，且破圖 onError 隱藏並顯露 Globe SVG', () => {
    const docSummary: DocSummary = {
      id: 'doc-link-layouts',
      title: '連結卡片縮圖測試',
      folderId: '',
      updatedAt: Date.now(),
    };

    const fullDoc: Document = {
      id: 'doc-link-layouts',
      workspaceId: 'ws-thumb',
      folderId: '',
      title: '連結卡片縮圖測試',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      blocks: [
        {
          id: 'lnk-reg',
          type: 'link',
          content: 'https://drive.google.com/file/d/vip-doc-001/view',
          meta: {
            url: 'https://drive.google.com/file/d/vip-doc-001/view',
            linkLayout: 'regular',
            linkTitle: 'VIP項目產品文檔',
            linkDescription: '2026 核心路線圖與規格文件',
            linkFavicon: 'https://drive.google.com/favicon.ico',
          },
        },
        {
          id: 'lnk-card',
          type: 'link',
          content: 'https://figma.com/file/design-kit',
          meta: {
            url: 'https://figma.com/file/design-kit',
            linkLayout: 'card',
            linkTitle: 'Gemini 設計系統元件庫',
            linkDescription: '完整色彩與間距規範',
            linkImage: 'https://cdn.example.com/cover.png',
            linkFavicon: 'https://figma.com/favicon.ico',
          },
        },
        {
          id: 'lnk-small',
          type: 'link',
          content: 'https://github.com/nraft/docs',
          meta: {
            url: 'https://github.com/nraft/docs',
            linkLayout: 'small',
            linkTitle: 'Nraft 開發手冊',
            linkFavicon: 'https://github.com/favicon.ico',
          },
        },
      ],
    };

    render(
      h(DocThumbnailPreview, {
        doc: docSummary,
        fullDoc,
        docPreviews: { 'doc-link-layouts': fullDoc },
        docMeta: {},
      }),
      container
    );

    // 1. regular 佈局：顯示標題、favicon、格式化網址（非裸 https://）
    const regCard = container.querySelector('.mini-link-card--regular') as HTMLElement;
    expect(regCard).not.toBeNull();
    expect(regCard.querySelector('.mini-link-card__title')?.textContent).toBe('VIP項目產品文檔');
    expect(regCard.querySelector('.mini-link-card__url')?.textContent).toBe('drive.google.com/file/d/vip-doc-001/view');
    expect(regCard.textContent).not.toContain('https://drive.google.com');
    const regFaviconImg = regCard.querySelector('.mini-link-card__favicon') as HTMLImageElement;
    expect(regFaviconImg).not.toBeNull();
    expect(regFaviconImg.getAttribute('src')).toBe('https://drive.google.com/favicon.ico');

    // 觸發 favicon onError：隱藏破圖並顯露內含 Globe SVG 的 fallback
    regFaviconImg.dispatchEvent(new Event('error'));
    expect(regFaviconImg.style.display).toBe('none');
    const fallbackEl = regFaviconImg.nextElementSibling as HTMLElement;
    expect(fallbackEl.getAttribute('data-mini-img-fallback')).toBe('true');
    expect(fallbackEl.style.display).toBe('inline-flex');
    expect(fallbackEl.querySelector('svg')).not.toBeNull();

    // 2. card 佈局：包含封面圖、標題與描述
    const cardLayout = container.querySelector('.mini-link-card--card') as HTMLElement;
    expect(cardLayout).not.toBeNull();
    expect(cardLayout.querySelector('.mini-link-card__cover img')?.getAttribute('src')).toBe(
      'https://cdn.example.com/cover.png'
    );
    expect(cardLayout.querySelector('.mini-link-card__title')?.textContent).toBe('Gemini 設計系統元件庫');

    // 3. small 佈局：單列呈現標題與格式化網址
    const smallLayout = container.querySelector('.mini-link-card--small') as HTMLElement;
    expect(smallLayout).not.toBeNull();
    expect(smallLayout.querySelector('.mini-link-card__title')?.textContent).toBe('Nraft 開發手冊');
    expect(smallLayout.querySelector('.mini-link-card__url')?.textContent).toBe('github.com/nraft/docs');
  });

  it('TC-THUMB-05: 惡意 linkImage / linkFavicon 協議遭 isSafeLinkMediaUrl 攔截不渲染危險 <img>，且標題 XSS 字串以純文字安全跳脫', () => {
    expect(isSafeLinkMediaUrl('javascript:alert(1)')).toBe('');
    expect(isSafeLinkMediaUrl('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(isSafeLinkMediaUrl('//evil.com/x.png')).toBe('');
    expect(isSafeLinkMediaUrl('https://safe.example.com/icon.png')).toBe('https://safe.example.com/icon.png');
    expect(isSafeLinkMediaUrl('/api/v1/assets/cover.png')).toBe('/api/v1/assets/cover.png');

    const xssTitle = '<img src=x onerror=alert(1)>VIP企劃書';
    const fullDoc: Document = {
      id: 'doc-link-xss',
      workspaceId: 'ws-thumb',
      folderId: '',
      title: '連結安全防護測試',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      blocks: [
        {
          id: 'lnk-xss',
          type: 'link',
          content: 'https://evil.example/payload',
          meta: {
            url: 'https://evil.example/payload',
            linkLayout: 'card',
            linkTitle: xssTitle,
            linkImage: 'javascript:alert(1)',
            linkFavicon: 'data:text/html,<script>alert(1)</script>',
          },
        },
      ],
    };

    render(
      h(DocThumbnailPreview, {
        doc: { id: 'doc-link-xss', title: '連結安全防護測試', folderId: '', updatedAt: Date.now() },
        fullDoc,
        docPreviews: { 'doc-link-xss': fullDoc },
        docMeta: {},
      }),
      container
    );

    // 不得渲染任何危險協議 <img>
    expect(container.querySelectorAll('img').length).toBe(0);
    // 標題內的 HTML 標籤必須以純文字呈現而非真實 DOM 節點
    const titleEl = container.querySelector('.mini-link-card__title') as HTMLElement;
    expect(titleEl).not.toBeNull();
    expect(titleEl.textContent).toBe(xssTitle);
    expect(titleEl.querySelector('img')).toBeNull();
    // 應以安全 Globe SVG 作為 fallback
    expect(container.querySelector('.mini-link-card__favicon-fallback svg')).not.toBeNull();
  });

  it('TC-THUMB-06: cardDocHelper、CardBlockItem (paper 模式) 與 FileExplorer 首幀快取均對 link 區塊呈現標題而非裸 URL', async () => {
    const linkBlock = {
      id: 'blk-vip-link',
      type: 'link' as const,
      content: 'https://drive.google.com/file/d/vip-2026/view',
      meta: {
        url: 'https://drive.google.com/file/d/vip-2026/view',
        linkLayout: 'regular' as const,
        linkTitle: 'VIP項目產品文檔',
        linkFavicon: 'https://drive.google.com/favicon.ico',
      },
    };

    const linkSubDoc: Document = {
      id: 'sub-link-paper',
      workspaceId: 'ws-thumb',
      folderId: '',
      parentDocId: 'doc-parent-paper',
      isSubDoc: true,
      title: '核心附件卡片',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      blocks: [linkBlock],
    };

    // 1. cardDocHelper：summarizeBlockForText 與 getCardRealExcerpt 均回傳連結標題而非裸 URL
    expect(summarizeBlockForText(linkBlock)).toBe('VIP項目產品文檔');
    expect(getCardRealExcerpt(linkSubDoc)).toBe('VIP項目產品文檔');

    // 2. CardBlockItem (cardStyle: 'paper')：呈現 .paper-mini-link__title 為連結標題而非裸 URL
    sharedDocsCache.value = { 'sub-link-paper': linkSubDoc };
    render(
      h(CardBlockItem, {
        block: {
          id: 'card-paper-1',
          type: 'card',
          content: '核心附件卡片',
          meta: { subDocId: 'sub-link-paper', cardStyle: 'paper' },
        },
        index: 0,
        onUpdate: vi.fn(),
        onDrillDown: vi.fn(),
        onDeleteBlock: vi.fn(),
      }),
      container
    );
    const paperLinkTitle = container.querySelector('.paper-mini-link__title');
    expect(paperLinkTitle?.textContent).toBe('VIP項目產品文檔');
    expect(container.textContent).not.toContain('https://drive.google.com');

    // 3. FileExplorer 首幀直接命中 currentDoc 記憶體快取渲染微縮連結卡片（無需等待遠端補抓）
    render(null, container);
    vi.spyOn(LocalDocStore, 'getAllDocs').mockResolvedValue([]);
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(undefined as any);
    const getDocSpy = vi.spyOn(ApiService, 'getDoc').mockResolvedValue({ document: null } as any);

    const activeEditingDoc: Document = {
      id: 'doc-fast-link',
      workspaceId: 'ws-thumb',
      folderId: '',
      title: '剛編輯完的連結筆記',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      blocks: [linkBlock],
    };
    const sharedCachedDoc: Document = {
      id: 'doc-shared-cache-link',
      workspaceId: 'ws-thumb',
      folderId: '',
      title: '共享快取連結筆記',
      createdAt: Date.now() - 2000,
      updatedAt: Date.now() - 2000,
      blocks: [
        {
          id: 'blk-shared-small',
          type: 'link',
          content: 'https://github.com/nraft/spec',
          meta: {
            url: 'https://github.com/nraft/spec',
            linkLayout: 'small',
            linkTitle: '快取命中連結標題',
          },
        },
      ],
    };
    currentDoc.value = activeEditingDoc;
    sharedDocsCache.value = { 'doc-shared-cache-link': sharedCachedDoc };

    const docMeta = {
      'doc-fast-link': {
        id: 'doc-fast-link',
        workspaceId: 'ws-thumb',
        folderId: '',
        title: '剛編輯完的連結筆記',
        updatedAt: Date.now(),
      },
      'doc-shared-cache-link': {
        id: 'doc-shared-cache-link',
        workspaceId: 'ws-thumb',
        folderId: '',
        title: '共享快取連結筆記',
        updatedAt: Date.now() - 2000,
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

    const miniLinkCard = container.querySelector('.mini-link-card--regular');
    expect(miniLinkCard).not.toBeNull();
    expect(miniLinkCard?.querySelector('.mini-link-card__title')?.textContent).toBe('VIP項目產品文檔');
    const sharedMiniLinkCard = container.querySelector('.mini-link-card--small');
    expect(sharedMiniLinkCard).not.toBeNull();
    expect(sharedMiniLinkCard?.querySelector('.mini-link-card__title')?.textContent).toBe('快取命中連結標題');
    expect(getDocSpy).not.toHaveBeenCalled();
  });
});
