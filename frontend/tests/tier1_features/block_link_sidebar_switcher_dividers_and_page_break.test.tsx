import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { App } from '../../src/app';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import { formatDocumentAsWordHtml } from '../../src/utils/docExport';
import { token, currentUser, currentWorkspaceId } from '../../src/state/auth';
import { currentDoc, currentDocRole, workspaceMeta, resetWorkspaceDocCaches } from '../../src/state/docs';
import { activeView, isSharedDocView, pendingJumpBlockId } from '../../src/state/ui';
import { createMockBlock, createMockDocument, mountComponent, waitNextTick } from '../test_helpers';
import type { Block, Document } from '../../src/types';

async function flushAsync(ms = 30) {
  await new Promise((r) => setTimeout(r, ms));
  await waitNextTick();
}

describe('區塊連結精準定位、左側浮動切換器置中、4 種分隔線與分頁符號回歸測試', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    vi.restoreAllMocks();
    resetWorkspaceDocCaches();
    isSharedDocView.value = false;
    currentDocRole.value = 'owner';
    token.value = 'test-token';
    currentWorkspaceId.value = 'ws-feature-test';
    currentUser.value = { id: 'u-1', email: 'test@nraft.do', name: 'Tester' } as any;
    currentDoc.value = null;
    pendingJumpBlockId.value = null;
    window.location.hash = '';
    workspaceMeta.value = {
      workspaceId: 'ws-feature-test',
      name: 'Feature WS',
      folders: [],
      docMeta: {},
    } as any;
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    vi.restoreAllMocks();
    currentDoc.value = null;
    pendingJumpBlockId.value = null;
    token.value = null;
    isSharedDocView.value = false;
    window.location.hash = '';
  });

  it('TC-BLK-LINK-01: 透過右鍵「複製區塊連結」產生 #doc=...&block=...，且開啟該網址時保留錨點、選中並高亮定位至目標區塊', async () => {
    const targetDoc: Document = createMockDocument({
      id: 'doc-ef614ae3',
      workspaceId: 'ws-feature-test',
      title: '自然語言查詢',
      blocks: [
        createMockBlock({ id: 'blk-intro', type: 'paragraph', content: '開頭段落' }),
        createMockBlock({ id: 'blk-mid-1', type: 'paragraph', content: '中間段落 1' }),
        createMockBlock({ id: 'blk-target-v2', type: 'heading', content: 'V2 調整內容', meta: { level: 2 } }),
      ],
    });

    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    vi.spyOn(ApiService, 'getMeta').mockResolvedValue({
      workspaceId: 'ws-feature-test',
      name: 'Feature WS',
      ownerEmail: 'test@nraft.do',
      folders: [],
      docMeta: {
        'doc-ef614ae3': {
          id: 'doc-ef614ae3',
          title: '自然語言查詢',
          folderId: '',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      },
    } as any);
    vi.spyOn(ApiService, 'getTrash').mockResolvedValue({ docs: [] } as any);
    vi.spyOn(ApiService, 'getRecentDocs').mockResolvedValue([targetDoc]);
    vi.spyOn(ApiService, 'getGraph').mockResolvedValue({ nodes: [], links: [], backlinks: {} } as any);
    vi.spyOn(ApiService, 'getMindmap').mockResolvedValue(null as any);
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([{ id: 'ws-feature-test', name: 'Feature WS', role: 'owner' }] as any);
    vi.spyOn(ApiService, 'getDoc').mockResolvedValue({ document: targetDoc, backlinks: [], role: 'owner' } as any);
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(null as any);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined as any);
    vi.spyOn(LocalDocStore, 'putBatch').mockResolvedValue(undefined as any);
    vi.spyOn(LocalDocStore, 'pruneExpiredDocs').mockResolvedValue(0 as any);
    vi.spyOn(LocalDocStore, 'pruneRemovedWorkspaceDocs').mockResolvedValue(0 as any);

    // 1. 模擬貼上複製的區塊連結直接進入頁面
    window.location.hash = '#doc=doc-ef614ae3&block=blk-target-v2';

    const { container, unmount } = mountComponent(h(App, {}));
    unmountFn = unmount;
    await flushAsync(140);

    // 網址必須保留 &block=blk-target-v2，絕不被 loadDoc 洗成 #doc=doc-ef614ae3
    expect(window.location.hash).toBe('#doc=doc-ef614ae3&block=blk-target-v2');
    expect(activeView.value).toBe('editor');

    const targetRow = container.querySelector('#block-blk-target-v2') as HTMLElement | null;
    expect(targetRow).not.toBeNull();
    expect(targetRow?.classList.contains('nraft-block-row--active')).toBe(true);
    expect(targetRow?.classList.contains('nraft-block-row--jump-highlight')).toBe(true);
    expect(scrollIntoViewMock).toHaveBeenCalled();

    // 2. 同文件內透過 hashchange 切換至另一個區塊錨點（無需重載文件，直接定位）
    window.location.hash = '#doc=doc-ef614ae3&block=blk-intro';
    window.dispatchEvent(new Event('hashchange'));
    await flushAsync(80);

    const introRow = container.querySelector('#block-blk-intro') as HTMLElement | null;
    expect(introRow?.classList.contains('nraft-block-row--active')).toBe(true);
    expect(introRow?.classList.contains('nraft-block-row--jump-highlight')).toBe(true);
  });

  it('TC-INSERT-DIV-PB-02: 右側「插入」分頁提供 4 種分隔線樣式與分頁符號，點擊皆可插入並落盤持久化且正確匯出 Word 分頁', async () => {
    const onSave = vi.fn();
    const doc = createMockDocument({
      id: 'doc-dividers-pb',
      title: '分隔線與分頁符號測試',
      blocks: [createMockBlock({ id: 'b-p0', type: 'paragraph', content: '第一頁內容' })],
    });
    currentDoc.value = doc;

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        onSave,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn() as any,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    // 確認「插入」分頁內呈現 4 種分隔線按鈕與分頁符號按鈕
    const dotsBtn = container.querySelector('[data-testid="insert-divider-dots-btn"]') as HTMLButtonElement;
    const dottedBtn = container.querySelector('[data-testid="insert-divider-dotted-btn"]') as HTMLButtonElement;
    const thinBtn = container.querySelector('[data-testid="insert-divider-thin-btn"]') as HTMLButtonElement;
    const thickBtn = container.querySelector('[data-testid="insert-divider-thick-btn"]') as HTMLButtonElement;
    const pageBreakBtn = container.querySelector('[data-testid="insert-page-break-btn"]') as HTMLButtonElement;

    expect(dotsBtn).not.toBeNull();
    expect(dottedBtn).not.toBeNull();
    expect(thinBtn).not.toBeNull();
    expect(thickBtn).not.toBeNull();
    expect(pageBreakBtn).not.toBeNull();

    // 依序插入 4 種分隔線樣式 + 分頁符號
    dotsBtn.click();
    await waitNextTick();
    dottedBtn.click();
    await waitNextTick();
    thinBtn.click();
    await waitNextTick();
    thickBtn.click();
    await waitNextTick();
    pageBreakBtn.click();
    await waitNextTick();

    // 驗證畫布上四種分隔線樣式皆獨立存在（不被彼此覆蓋），且三圓點僅由 3 個 span 組成無 hr 直線
    const dotsWrap = container.querySelector('.nraft-block-item__divider-wrap[data-divider-variant="dots"]');
    expect(dotsWrap).not.toBeNull();
    expect(dotsWrap?.querySelectorAll('.nraft-block-item__divider--dots span').length).toBe(3);
    expect(dotsWrap?.querySelector('hr')).toBeNull();
    expect(container.querySelector('.nraft-block-item__divider-wrap[data-divider-variant="dotted"]')).not.toBeNull();
    expect(container.querySelector('.nraft-block-item__divider-wrap[data-divider-variant="thin"]')).not.toBeNull();
    expect(container.querySelector('.nraft-block-item__divider-wrap[data-divider-variant="thick"]')).not.toBeNull();

    // 驗證插入分頁符號後進入真實雙頁切分畫布模式，且分頁區塊本身為隱形間隔區（無文字標籤、無刪除按鈕、無左側拖曳把手）
    expect(container.querySelector('.nraft-editor-scroll--paginated')).not.toBeNull();
    expect(container.querySelector('.nraft-editor--paginated')).not.toBeNull();
    const pbRow = container.querySelector('.nraft-block-row--page-break') as HTMLElement | null;
    const pbBlock = container.querySelector('[data-testid="page-break-block"]') as HTMLElement | null;
    expect(pbRow).not.toBeNull();
    expect(pbBlock).not.toBeNull();
    expect(pbBlock?.querySelector('.nraft-block-item__page-break-mask')).not.toBeNull();
    expect(pbBlock?.querySelector('.nraft-block-item__page-break-top-edge')).not.toBeNull();
    expect(pbBlock?.querySelector('.nraft-block-item__page-break-gap')).not.toBeNull();
    expect(pbBlock?.querySelector('.nraft-block-item__page-break-bottom-edge')).not.toBeNull();
    expect(pbBlock?.textContent?.trim() || '').toBe('');
    expect(pbBlock?.querySelector('.nraft-block-item__page-break-del')).toBeNull();
    expect(pbRow?.querySelector('.nraft-block-item__handle')).toBeNull();
    expect(pbBlock?.getAttribute('data-selected')).toBe('false');

    // 驗證立即落盤 onSave 包含正確型別與 dividerVariant
    expect(onSave).toHaveBeenCalled();
    const lastSavedDoc = onSave.mock.calls[onSave.mock.calls.length - 1][0] as Document;
    const savedBlocks = lastSavedDoc.blocks as Block[];
    const variants = savedBlocks
      .filter((b) => b.type === 'divider')
      .map((b) => b.meta?.dividerVariant);
    expect(variants).toEqual(expect.arrayContaining(['dots', 'dotted', 'thin', 'thick']));
    expect(savedBlocks.some((b) => b.type === 'page_break')).toBe(true);

    // 驗證 Word HTML 匯出正確包含分頁語法與分隔線樣式
    const wordHtml = formatDocumentAsWordHtml(lastSavedDoc);
    expect(wordHtml).toContain('page-break-before:always');
    expect(wordHtml).toContain('border-top:1.5pt dotted');
    expect(wordHtml).toContain('border-top:2pt solid #18181b');
    expect(wordHtml).toContain('&bull; &bull; &bull;');

    // 模擬使用者透過滑鼠拖拽框選（Lasso）選中這個看不見的分頁間隔區塊（圖 4），再按 Delete 鍵移除合併（圖 5）
    const scrollEl = container.querySelector('.nraft-editor-scroll') as HTMLElement;
    vi.spyOn(scrollEl, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 900,
      bottom: 800,
      width: 900,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    const allRows = Array.from(container.querySelectorAll('.nraft-block-row')) as HTMLElement[];
    allRows.forEach((row, idx) => {
      const top = idx * 100;
      vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({
        left: 100,
        top,
        right: 780,
        bottom: top + 68,
        width: 680,
        height: 68,
        x: 100,
        y: top,
        toJSON: () => ({}),
      } as DOMRect);
    });
    const pbRect = pbRow!.getBoundingClientRect();

    // 從畫布左側空白區按住滑鼠左鍵拖曳框選僅掃過分頁區塊
    scrollEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 40, clientY: pbRect.top + 10 }));
    await waitNextTick();
    window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, buttons: 1, clientX: 260, clientY: pbRect.top + 40 }));
    await waitNextTick();
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: 260, clientY: pbRect.top + 40 }));
    await waitNextTick();

    // 應停留在分頁符號高亮選中狀態（圖 4）
    const selectedPbRow = container.querySelector('.nraft-block-row--page-break');
    const selectedPbBlock = container.querySelector('[data-testid="page-break-block"]');
    expect(selectedPbRow?.classList.contains('nraft-block-row--multi-selected')).toBe(true);
    expect(selectedPbBlock?.getAttribute('data-selected')).toBe('true');

    // 在選中狀態下按 Delete 鍵：分頁符號被移除、上下兩半無縫合併為單張紙張（圖 5）
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    await waitNextTick();
    expect(container.querySelector('[data-testid="page-break-block"]')).toBeNull();
    expect(container.querySelector('.nraft-editor--paginated')).toBeNull();
    expect(container.querySelector('.nraft-editor-scroll--paginated')).toBeNull();

    // 再插入一次分頁符號，驗證單擊隱形間隔區塊選中後按 Backspace 鍵同樣可刪除並合併
    pageBreakBtn.click();
    await waitNextTick();
    const secondPbRow = container.querySelector('.nraft-block-row--page-break') as HTMLElement | null;
    expect(secondPbRow).not.toBeNull();
    secondPbRow!.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
    await waitNextTick();
    expect(container.querySelector('[data-testid="page-break-block"]')?.getAttribute('data-selected')).toBe('true');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
    await waitNextTick();
    expect(container.querySelector('[data-testid="page-break-block"]')).toBeNull();
    expect(container.querySelector('.nraft-editor--paginated')).toBeNull();
  });
});
