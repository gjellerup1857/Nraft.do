import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import {
  docBreadcrumbs,
  currentDoc,
  workspaceMeta,
  dedupeBreadcrumbs,
  buildAncestryBreadcrumbs,
  markBreadcrumbNavTarget,
  consumeBreadcrumbNavTarget,
  clearBreadcrumbNavTarget,
} from '../../src/state/docs';
import { activeView, activeTabId, openTabs, sidebarCollapsed } from '../../src/state/ui';
import { token, currentUser, currentWorkspaceId } from '../../src/state/auth';
import { TabBar } from '../../src/components/Layout/TabBar';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { App } from '../../src/app';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import { createMockBlock, createMockDocument, mountComponent, waitNextTick } from '../test_helpers';
import { Document, WorkspaceMeta } from '../../src/types';

function readBreadcrumbTexts(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('.nraft-breadcrumb-nav .nraft-breadcrumb-item')).map(
    (el) => el.textContent?.trim() || ''
  );
}

describe('卡片/頁面鑽入導航與麵包屑去重防重複階層回歸測試', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    docBreadcrumbs.value = [];
    clearBreadcrumbNavTarget();
    currentDoc.value = null;
    workspaceMeta.value = null;
    activeView.value = 'explorer';
    activeTabId.value = 'tab-all';
    openTabs.value = [{ id: 'tab-all', title: '所有文件', type: 'all' }];
    sidebarCollapsed.value = false;
    token.value = null;
    currentUser.value = null;
    currentWorkspaceId.value = 'default';
    if (typeof window !== 'undefined') {
      window.location.hash = '';
      localStorage.clear();
    }
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    vi.restoreAllMocks();
    clearBreadcrumbNavTarget();
    docBreadcrumbs.value = [];
    currentDoc.value = null;
    workspaceMeta.value = null;
  });

  it('TC-CRUMB-01: dedupeBreadcrumbs 與 buildAncestryBreadcrumbs 正確去重、截斷回跳並防循環死鎖', () => {
    const rawDupes = [
      { id: 'doc-ai', title: '後台導入AI' },
      { id: 'doc-ai', title: '後台導入AI' },
      { id: 'doc-ai', title: '後台導入AI' },
      { id: 'doc-metric', title: '指標變動分析' },
    ];

    // 1. 排除當前頁 doc-metric 時，前面 3 個相同 doc-ai 必須合併成 1 個
    const cleaned = dedupeBreadcrumbs(rawDupes, 'doc-metric');
    expect(cleaned).toEqual([{ id: 'doc-ai', title: '後台導入AI' }]);

    // 2. 若正在返回中途的祖先層 doc-mid，截斷至 doc-mid 之前
    const nested = [
      { id: 'doc-root', title: '根文件' },
      { id: 'doc-mid', title: '中層' },
      { id: 'doc-leaf', title: '葉子' },
    ];
    expect(dedupeBreadcrumbs(nested, 'doc-mid')).toEqual([{ id: 'doc-root', title: '根文件' }]);

    // 3. parentDocId 出現循環 (doc-a <-> doc-b) 時安全終止且不重複
    const cyclicMeta: WorkspaceMeta['docMeta'] = {
      'doc-a': { id: 'doc-a', title: '文件 A', parentDocId: 'doc-b', updatedAt: 1 },
      'doc-b': { id: 'doc-b', title: '文件 B', parentDocId: 'doc-a', updatedAt: 1 },
    };
    const chain = buildAncestryBreadcrumbs('doc-a', cyclicMeta);
    expect(chain).toEqual([{ id: 'doc-b', title: '文件 B' }]);
  });

  it('TC-CRUMB-02: TabBar 渲染對重複與當前階層徹底去重，並輸出語義 <nav> 與 aria-current', async () => {
    activeView.value = 'editor';
    currentDoc.value = createMockDocument({ id: 'doc-metric', title: '指標變動分析' });
    docBreadcrumbs.value = [
      { id: 'doc-ai', title: '後台導入AI' },
      { id: 'doc-ai', title: '後台導入AI' },
      { id: 'doc-ai', title: '後台導入AI' },
      { id: 'doc-metric', title: '指標變動分析' },
    ];

    const onSelectDoc = vi.fn();
    const { container, unmount } = mountComponent(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
        onSelectDoc,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const nav = container.querySelector('nav.nraft-breadcrumb-nav');
    expect(nav).not.toBeNull();
    expect(nav?.getAttribute('aria-label')).toBe('Breadcrumbs');

    // 只呈現：所有文件 > 後台導入AI > 指標變動分析
    expect(readBreadcrumbTexts(container)).toEqual(['所有文件', '後台導入AI', '指標變動分析']);
    const currentItem = container.querySelector('.nraft-breadcrumb-item--current');
    expect(currentItem?.getAttribute('aria-current')).toBe('page');

    // 點擊中層祖先，裁掉後續層並標記保留目標
    const ancestorEl = container.querySelector('[title="後台導入AI"]') as HTMLElement;
    ancestorEl.click();
    await waitNextTick();
    expect(onSelectDoc).toHaveBeenCalledWith('doc-ai');
    expect(docBreadcrumbs.value).toEqual([]);
    expect(consumeBreadcrumbNavTarget('doc-ai')).toBe(true);
  });

  it('TC-CRUMB-03: BlockEditor 連點卡片、自指卡片、以及回跳祖先卡片時皆不會寫入重複麵包屑', async () => {
    const parentDoc = createMockDocument({
      id: 'doc-ai',
      title: '後台導入AI',
      blocks: [
        createMockBlock({
          id: 'blk-card-1',
          type: 'card',
          content: '指標變動分析',
          meta: { subDocId: 'doc-metric', cardTitle: '指標變動分析' },
        }),
        createMockBlock({
          id: 'blk-card-self',
          type: 'card',
          content: '自我指涉卡片',
          meta: { subDocId: 'doc-ai', cardTitle: '自我指涉卡片' },
        }),
      ],
    });

    // 預先塞入一段原本可能重複的舊路徑
    docBreadcrumbs.value = [
      { id: 'doc-top', title: '總目錄' },
      { id: 'doc-top', title: '總目錄' },
    ];

    let holdResolve: (() => void) | null = null;
    vi.spyOn(ApiService, 'getDoc').mockImplementation(
      () =>
        new Promise((resolve) => {
          holdResolve = () => resolve({ document: parentDoc, backlinks: [] } as any);
        }) as any
    );
    const onDocLinkClick = vi.fn();

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: parentDoc,
        allDocs: [],
        backlinks: [],
        onSave: vi.fn(),
        onDocLinkClick,
        onQuickCreateDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const cards = container.querySelectorAll('.nraft-subpage-card__clickable, .nraft-subpage-card');
    expect(cards.length).toBeGreaterThanOrEqual(2);

    // 1. 連續點擊第一張卡片兩次（第一次還在 await syncSubDocTitle），應鎖住重入並僅觸發一次跳轉與單一去重路徑
    (cards[0] as HTMLElement).click();
    (cards[0] as HTMLElement).click();
    await waitNextTick();
    if (holdResolve) (holdResolve as () => void)();
    await new Promise((r) => setTimeout(r, 30));
    await waitNextTick();

    expect(onDocLinkClick).toHaveBeenCalledTimes(1);
    expect(onDocLinkClick).toHaveBeenCalledWith('doc-metric');
    expect(docBreadcrumbs.value).toEqual([
      { id: 'doc-top', title: '總目錄' },
      { id: 'doc-ai', title: '後台導入AI' },
    ]);

    // 2. 點擊自指卡片 (subDocId === document.id)，直接忽略，不會追加自己
    onDocLinkClick.mockClear();
    (cards[1] as HTMLElement).click();
    await waitNextTick();
    expect(onDocLinkClick).not.toHaveBeenCalled();

    // 3. 若麵包屑中本來已包含目標 doc-top（點卡片連回上層祖先），自動截斷回 []
    docBreadcrumbs.value = [
      { id: 'doc-metric', title: '指標變動分析' },
      { id: 'doc-mid', title: '中繼層' },
    ];
    markBreadcrumbNavTarget('doc-other');
    (cards[0] as HTMLElement).click();
    await waitNextTick();
    if (holdResolve) (holdResolve as () => void)();
    await new Promise((r) => setTimeout(r, 30));
    await waitNextTick();
    expect(docBreadcrumbs.value).toEqual([]);
  });

  it('TC-CRUMB-04: App 端到端完整導航（卡片鑽入 -> Sidebar/Tab 切回母頁 -> 再進卡片/頁面 -> 深連結）絕無重複階層', async () => {
    const docAI = createMockDocument({
      id: 'doc-ai',
      title: '後台導入AI',
      blocks: [
        createMockBlock({
          id: 'blk-metric-card',
          type: 'card',
          content: '指標變動分析',
          meta: { subDocId: 'doc-metric', cardTitle: '指標變動分析' },
        }),
        createMockBlock({
          id: 'blk-nlq-page',
          type: 'page',
          content: '自然語言查詢',
          meta: { subDocId: 'doc-nlq', cardTitle: '自然語言查詢' },
        }),
      ],
    });
    const docMetric = createMockDocument({
      id: 'doc-metric',
      title: '指標變動分析',
      parentDocId: 'doc-ai',
      isSubDoc: true,
      blocks: [createMockBlock({ id: 'blk-m1', type: 'paragraph', content: '歸因診斷內容' })],
    });
    const docNlq = createMockDocument({
      id: 'doc-nlq',
      title: '自然語言查詢',
      parentDocId: 'doc-ai',
      isSubDoc: true,
      blocks: [createMockBlock({ id: 'blk-n1', type: 'paragraph', content: 'NLQ 內容' })],
    });
    const docOther = createMockDocument({
      id: 'doc-other',
      title: '其他頂層規格',
      blocks: [createMockBlock({ id: 'blk-o1', type: 'paragraph', content: '獨立文件' })],
    });

    const docsById: Record<string, Document> = {
      'doc-ai': docAI,
      'doc-metric': docMetric,
      'doc-nlq': docNlq,
      'doc-other': docOther,
    };

    await LocalDocStore.putBatch(Object.values(docsById));

    const metaPayload: WorkspaceMeta = {
      folders: [],
      docMeta: {
        'doc-ai': { id: 'doc-ai', title: '後台導入AI', updatedAt: Date.now() },
        'doc-metric': {
          id: 'doc-metric',
          title: '指標變動分析',
          parentDocId: 'doc-ai',
          isSubDoc: true,
          updatedAt: Date.now(),
        },
        'doc-nlq': {
          id: 'doc-nlq',
          title: '自然語言查詢',
          parentDocId: 'doc-ai',
          isSubDoc: true,
          updatedAt: Date.now(),
        },
        'doc-other': { id: 'doc-other', title: '其他頂層規格', updatedAt: Date.now() },
      },
    };

    token.value = 'mock-jwt-token';
    currentUser.value = { email: 'tester@example.com', name: 'Tester' } as any;
    currentWorkspaceId.value = 'ws-test';
    window.location.hash = '#doc=doc-ai';

    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response(JSON.stringify({ workspaces: [], members: [], notifications: [] }), { status: 200 })
    );
    vi.spyOn(ApiService, 'getMeta').mockResolvedValue(metaPayload);
    vi.spyOn(ApiService, 'getTrash').mockResolvedValue({ docs: [] } as any);
    vi.spyOn(ApiService, 'getRecentDocs').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getGraph').mockResolvedValue({ nodes: [], links: [], backlinks: {} });
    vi.spyOn(ApiService, 'getMindmap').mockResolvedValue(null as any);
    vi.spyOn(ApiService, 'getDoc').mockImplementation(async (_wsId, id) => {
      const found = docsById[id];
      if (!found) throw new Error('Not found');
      return { document: found, backlinks: [], role: 'owner' } as any;
    });
    vi.spyOn(ApiService, 'saveDoc').mockImplementation(async (_wsId, doc) => doc);

    const host = document.createElement('div');
    document.body.appendChild(host);
    render(h(App, {}), host);
    unmountFn = () => {
      render(null, host);
      host.remove();
    };

    // 等待初始化完成載入 doc-ai
    await new Promise((r) => setTimeout(r, 80));
    await waitNextTick();
    expect(currentDoc.value?.id).toBe('doc-ai');
    expect(readBreadcrumbTexts(host)).toEqual(['所有文件', '後台導入AI']);

    // 1. 點擊卡片進入「指標變動分析」
    const metricCard = host.querySelector('.nraft-subpage-card__clickable, .nraft-subpage-card') as HTMLElement;
    expect(metricCard).not.toBeNull();
    metricCard.click();
    await new Promise((r) => setTimeout(r, 80));
    await waitNextTick();
    expect(currentDoc.value?.id).toBe('doc-metric');
    expect(readBreadcrumbTexts(host)).toEqual(['所有文件', '後台導入AI', '指標變動分析']);

    // 2. 切到工作區側邊欄直接點擊「後台導入AI」回到母頁面
    const wsSwitchBtn = host.querySelector('[title="切換顯示工作區側邊欄"]') as HTMLElement;
    wsSwitchBtn.click();
    await waitNextTick();
    const sidebarDocAI = Array.from(host.querySelectorAll('.nraft-sidebar__doc-item')).find((el) =>
      el.textContent?.includes('後台導入AI')
    ) as HTMLElement;
    expect(sidebarDocAI).toBeDefined();
    sidebarDocAI.click();
    await new Promise((r) => setTimeout(r, 80));
    await waitNextTick();

    expect(currentDoc.value?.id).toBe('doc-ai');
    // 關鍵斷言：從側邊欄切回母文檔後，麵包屑立即清為僅單層「後台導入AI」
    expect(readBreadcrumbTexts(host)).toEqual(['所有文件', '後台導入AI']);

    // 3. 再次於「後台導入AI」點擊進入頁面「自然語言查詢」
    const nlqPageRow = host.querySelector('.nui-page-row-item') as HTMLElement;
    expect(nlqPageRow).not.toBeNull();
    nlqPageRow.click();
    await new Promise((r) => setTimeout(r, 80));
    await waitNextTick();
    expect(currentDoc.value?.id).toBe('doc-nlq');
    // 絕不再出現「後台導入AI > 後台導入AI > 自然語言查詢」
    expect(readBreadcrumbTexts(host)).toEqual(['所有文件', '後台導入AI', '自然語言查詢']);

    // 4. 在左側大綱切換回「指標變動分析」或瀏覽器 Hash 直接跳轉至其他頂層文件「其他頂層規格」
    window.location.hash = '#doc=doc-other';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await new Promise((r) => setTimeout(r, 80));
    await waitNextTick();
    expect(currentDoc.value?.id).toBe('doc-other');
    expect(readBreadcrumbTexts(host)).toEqual(['所有文件', '其他頂層規格']);

    // 5. 瀏覽器直接深連結跳回子文檔 #doc=doc-metric：自動重建完整唯一祖先鏈
    window.location.hash = '#doc=doc-metric';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await new Promise((r) => setTimeout(r, 80));
    await waitNextTick();
    expect(currentDoc.value?.id).toBe('doc-metric');
    expect(readBreadcrumbTexts(host)).toEqual(['所有文件', '後台導入AI', '指標變動分析']);
  });
});
