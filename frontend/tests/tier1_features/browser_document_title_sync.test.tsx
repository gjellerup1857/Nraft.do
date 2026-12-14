import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import {
  DEFAULT_BROWSER_TITLE,
  normalizeBrowserTitleText,
  resolveBrowserDocumentTitle,
  syncBrowserDocumentTitle,
} from '../../src/utils/documentTitle';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { isSharedDocView } from '../../src/state/ui';
import { token } from '../../src/state/auth';
import { createMockDocument, mountComponent, waitNextTick } from '../test_helpers';

describe('瀏覽器分頁標題（document.title）與公開分享視圖精簡測試', () => {
  const originalTitle = document.title;
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    document.documentElement.classList.remove('nraft-printing');
    document.title = DEFAULT_BROWSER_TITLE;
    isSharedDocView.value = false;
    token.value = 'test-token';
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    document.documentElement.classList.remove('nraft-printing');
    document.title = originalTitle;
    isSharedDocView.value = false;
    token.value = null;
  });

  it('TC-TITLE-01: 開啟一般文件與公開分享文件時，瀏覽器標題應前置文件名稱並附 Nraft.do 品牌後綴', () => {
    expect(
      resolveBrowserDocumentTitle({
        isAuthenticated: true,
        isSharedDocView: false,
        effectiveView: 'editor',
        hasCurrentDoc: true,
        currentDocTitle: '單耘(Gjellerup / Yun Shan)',
      })
    ).toBe('單耘(Gjellerup / Yun Shan) - Nraft.do');

    // 未登入訪客檢視公開分享文件仍應顯示該文件名稱
    expect(
      resolveBrowserDocumentTitle({
        isAuthenticated: false,
        isSharedDocView: true,
        effectiveView: 'editor',
        hasCurrentDoc: true,
        currentDocTitle: '產品路線圖 2026',
      })
    ).toBe('產品路線圖 2026 - Nraft.do');

    // 空標題或僅含空白／換行時安全回退「未命名頁面」
    expect(
      resolveBrowserDocumentTitle({
        isAuthenticated: true,
        isSharedDocView: false,
        effectiveView: 'editor',
        hasCurrentDoc: true,
        currentDocTitle: '  \n\t  ',
      })
    ).toBe('未命名頁面 - Nraft.do');

    expect(normalizeBrowserTitleText('第一行\n\t第二行   第三段')).toBe('第一行 第二行 第三段');
  });

  it('TC-TITLE-02: 切換至任務詳情頁、主視圖、資料夾、標籤、垃圾桶與未登入登入頁皆回傳精準標題', () => {
    expect(
      resolveBrowserDocumentTitle({
        isAuthenticated: false,
        isSharedDocView: false,
        effectiveView: 'explorer',
        hasCurrentDoc: false,
      })
    ).toBe(DEFAULT_BROWSER_TITLE);

    expect(
      resolveBrowserDocumentTitle({
        isAuthenticated: true,
        isSharedDocView: false,
        effectiveView: 'tasks',
        hasCurrentDoc: false,
        activeTaskTitle: '今天下午五點',
      })
    ).toBe('今天下午五點 - Nraft.do');

    expect(
      resolveBrowserDocumentTitle({
        isAuthenticated: true,
        isSharedDocView: false,
        effectiveView: 'tasks',
        hasCurrentDoc: false,
        activeTaskTitle: null,
      })
    ).toBe('任務 - Nraft.do');

    expect(
      resolveBrowserDocumentTitle({
        isAuthenticated: true,
        isSharedDocView: false,
        effectiveView: 'calendar',
        hasCurrentDoc: false,
      })
    ).toBe('月曆 - Nraft.do');

    expect(
      resolveBrowserDocumentTitle({
        isAuthenticated: true,
        isSharedDocView: false,
        effectiveView: 'graph',
        hasCurrentDoc: false,
      })
    ).toBe('知識圖譜 - Nraft.do');

    expect(
      resolveBrowserDocumentTitle({
        isAuthenticated: true,
        isSharedDocView: false,
        effectiveView: 'mindmap',
        hasCurrentDoc: false,
      })
    ).toBe('心智圖 - Nraft.do');

    expect(
      resolveBrowserDocumentTitle({
        isAuthenticated: true,
        isSharedDocView: false,
        effectiveView: 'shared',
        hasCurrentDoc: false,
      })
    ).toBe('與我共享 - Nraft.do');

    expect(
      resolveBrowserDocumentTitle({
        isAuthenticated: true,
        isSharedDocView: false,
        effectiveView: 'explorer',
        hasCurrentDoc: false,
        activeFolderId: '__trash__',
      })
    ).toBe('垃圾桶 - Nraft.do');

    expect(
      resolveBrowserDocumentTitle({
        isAuthenticated: true,
        isSharedDocView: false,
        effectiveView: 'explorer',
        hasCurrentDoc: false,
        activeFolderId: 'fld-1',
        activeFolderName: '工作履歷',
      })
    ).toBe('工作履歷 - Nraft.do');

    expect(
      resolveBrowserDocumentTitle({
        isAuthenticated: true,
        isSharedDocView: false,
        effectiveView: 'explorer',
        hasCurrentDoc: false,
        activeTag: 'OKR',
      })
    ).toBe('#OKR - Nraft.do');

    expect(
      resolveBrowserDocumentTitle({
        isAuthenticated: true,
        isSharedDocView: false,
        effectiveView: 'explorer',
        hasCurrentDoc: false,
      })
    ).toBe('所有文件 - Nraft.do');
  });

  it('TC-TITLE-03: syncBrowserDocumentTitle 正常更新 document.title，且列印期間（nraft-printing）絕不覆寫暫存列印檔名', () => {
    syncBrowserDocumentTitle('單耘(Gjellerup / Yun Shan) - Nraft.do');
    expect(document.title).toBe('單耘(Gjellerup / Yun Shan) - Nraft.do');

    // 模擬 preparePageForPrint 進入列印模式並將 title 改為純 PDF 檔名
    document.documentElement.classList.add('nraft-printing');
    document.title = '單耘(Gjellerup _ Yun Shan)';

    syncBrowserDocumentTitle('所有文件 - Nraft.do');
    expect(document.title).toBe('單耘(Gjellerup _ Yun Shan)');

    // 離開列印模式後恢復正常同步
    document.documentElement.classList.remove('nraft-printing');
    syncBrowserDocumentTitle('單耘(Gjellerup / Yun Shan) - Nraft.do');
    expect(document.title).toBe('單耘(Gjellerup / Yun Shan) - Nraft.do');
  });

  it('TC-SHARED-CLEAN-04: 公開分享視圖移除頂欄「?」說明按鈕與標題下方統計微件列，一般編輯模式維持正常顯示', async () => {
    const doc = createMockDocument({
      id: 'doc-shared-clean',
      title: '單耘(Gjellerup / Yun Shan)',
      blocks: [
        { id: 'blk-1', type: 'paragraph', content: '這是一段公開分享的履歷正文內容。' },
      ],
    });

    // 1. 公開分享連結檢視（未登入訪客）
    token.value = null;
    isSharedDocView.value = true;
    const sharedMount = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        readOnly: true,
        canEdit: false,
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
      })
    );
    unmountFn = sharedMount.unmount;
    await waitNextTick();

    const sharedHeader = sharedMount.container.querySelector('.nui-shared-global-header');
    expect(sharedHeader).not.toBeNull();
    // 分享頁頂欄不再顯示「?」說明按鈕
    expect(sharedHeader?.querySelector('.nui-header-help-btn')).toBeNull();
    // 分享頁仍保留登入、分享與評論開關按鈕
    expect(sharedHeader?.querySelector('.nui-shared-login-btn')).not.toBeNull();
    expect(sharedHeader?.querySelector('.nui-shared-share-pill')).not.toBeNull();
    expect(sharedHeader?.querySelector('[data-testid="shared-header-comments-btn"]')).not.toBeNull();
    // 分享頁標題下方不再顯示字數／閱讀時間統計微件列
    expect(sharedMount.container.querySelector('.nraft-editor-plugin-widgets-bar')).toBeNull();

    sharedMount.unmount();
    unmountFn = null;

    // 2. 一般登入工作區編輯模式仍正常顯示字數／閱讀時間統計微件列
    token.value = 'owner-token';
    isSharedDocView.value = false;
    const editorMount = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        readOnly: false,
        canEdit: true,
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
      })
    );
    unmountFn = editorMount.unmount;
    await waitNextTick();

    expect(editorMount.container.querySelector('.nraft-editor-plugin-widgets-bar')).not.toBeNull();
  });
});
