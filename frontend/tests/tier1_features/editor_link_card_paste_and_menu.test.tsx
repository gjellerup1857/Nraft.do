import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { useState } from 'preact/hooks';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { ApiService } from '../../src/services/api';
import type { Document } from '../../src/types';
import { currentDoc, currentDocRole } from '../../src/state/docs';
import { isSharedDocView, showFormatPanel, toastMessage } from '../../src/state/ui';
import { waitNextTick } from '../test_helpers';

function createBaseDoc(overrides?: Partial<Document>): Document {
  return {
    id: 'doc-link-card-test',
    workspaceId: 'ws-default',
    folderId: 'folder-root',
    title: '連結卡片測試文件',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    blocks: [
      {
        id: 'blk-p1',
        type: 'paragraph',
        content: '',
      },
    ],
    ...overrides,
  };
}

function createClipboardEvent(plainText: string): Event {
  const evt = new Event('paste', { bubbles: true, cancelable: true }) as any;
  evt.clipboardData = {
    files: [],
    items: [],
    types: ['text/plain'],
    getData: (type: string) => (type === 'text/plain' ? plainText : ''),
  };
  return evt;
}

function EditorTestHarness({
  initialDoc,
  onLatestDoc,
}: {
  initialDoc: Document;
  onLatestDoc: (doc: Document) => void;
}) {
  const [doc, setDoc] = useState<Document>(initialDoc);

  return h(BlockEditor, {
    document: doc,
    allDocs: [],
    backlinks: [],
    onSave: (next) => {
      setDoc(next);
      currentDoc.value = next;
      onLatestDoc(next);
    },
    onDocLinkClick: vi.fn(),
    onQuickCreateDoc: vi.fn(async (title) => createBaseDoc({ id: 'sub-doc-1', title })),
  });
}

describe('網頁連結卡片：貼上轉卡片、手打保留純文字與完整選單測試', () => {
  let container: HTMLDivElement;
  let latestDoc: Document;
  let fetchPreviewSpy: ReturnType<typeof vi.spyOn>;
  let windowOpenSpy: ReturnType<typeof vi.spyOn>;
  let clipboardWriteSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    isSharedDocView.value = false;
    currentDocRole.value = 'owner';
    showFormatPanel.value = false;
    toastMessage.value = null;

    fetchPreviewSpy = vi.spyOn(ApiService, 'fetchLinkPreview').mockResolvedValue({
      url: 'https://docs.craft.do/s/demo-link',
      title: 'Craft — A fresh take on documents',
      description: "Get started today, it's free.",
      image: 'https://docs.craft.do/og-cover.png',
      favicon: 'https://docs.craft.do/favicon.ico',
      siteName: 'Craft',
      fetched: true,
    });

    windowOpenSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    clipboardWriteSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: clipboardWriteSpy },
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    render(null, container);
    container.remove();
    vi.restoreAllMocks();
  });

  const mountDoc = async (doc: Document) => {
    latestDoc = doc;
    currentDoc.value = doc;
    render(
      h(EditorTestHarness, {
        initialDoc: doc,
        onLatestDoc: (d) => {
          latestDoc = d;
        },
      }),
      container
    );
    await waitNextTick();
  };

  it('手動輸入網址保留純文字段落，複製貼上單一網頁連結自動轉為標準連結卡片並載入預覽', async () => {
    await mountDoc(createBaseDoc());

    // 1. 手動打字輸入網址（模擬標籤 1）-> 維持 paragraph 純文字，不轉卡片
    const editable = container.querySelector('[contenteditable="true"]') as HTMLElement;
    expect(editable).toBeTruthy();
    editable.textContent = 'https://www.gjellerup.com';
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    expect(container.querySelectorAll('.nraft-block-row').length).toBe(1);
    expect(editable.textContent).toBe('https://www.gjellerup.com');
    expect(container.querySelector('[data-testid="link-card-block"]')).toBeNull();

    // 2. 在已有文字的段落中貼上網頁連結（模擬瀏覽器註解場景：保留原段落並在下方插入連結卡片）
    editable.dispatchEvent(createClipboardEvent('https://docs.craft.do/s/demo-link'));
    await waitNextTick();
    await waitNextTick();

    expect(latestDoc.blocks.length).toBe(2);
    expect(latestDoc.blocks[0].type).toBe('paragraph');
    expect(latestDoc.blocks[0].content).toBe('https://www.gjellerup.com');
    expect(latestDoc.blocks[1].type).toBe('link');
    expect(latestDoc.blocks[1].meta?.linkLayout).toBe('regular');
    expect(latestDoc.blocks[1].meta?.linkTitle).toBe('Craft — A fresh take on documents');
    expect(latestDoc.blocks[1].meta?.linkDescription).toBe("Get started today, it's free.");
    expect(fetchPreviewSpy).toHaveBeenCalledWith('https://docs.craft.do/s/demo-link');

    const anchor = container.querySelector('[data-testid="link-card-anchor"]') as HTMLAnchorElement;
    expect(anchor).toBeTruthy();
    expect(anchor.getAttribute('href')).toBe('https://docs.craft.do/s/demo-link');
    expect(anchor.getAttribute('target')).toBe('_blank');
    expect(anchor.getAttribute('rel')).toContain('noopener');
  });

  it('在空白段落貼上連結直接取代為連結卡片，在程式碼區塊貼上則不轉換', async () => {
    await mountDoc(
      createBaseDoc({
        blocks: [
          { id: 'blk-empty', type: 'paragraph', content: '' },
          { id: 'blk-code', type: 'code', content: 'const a = 1;' },
        ],
      })
    );

    // 空白段落貼上直接取代
    const emptyEditable = container.querySelector('#block-blk-empty [contenteditable="true"]') as HTMLElement;
    emptyEditable.dispatchEvent(createClipboardEvent('https://docs.craft.do/s/demo-link'));
    await waitNextTick();
    await waitNextTick();

    expect(latestDoc.blocks.length).toBe(2);
    expect(latestDoc.blocks[0].type).toBe('link');
    expect(latestDoc.blocks[1].type).toBe('code');

    // 程式碼區塊內貼上網址不得被轉成連結卡片
    const codeHost = container.querySelector('.nui-code-block-container, .nui-code-block') as HTMLElement;
    expect(codeHost).toBeTruthy();
    codeHost.dispatchEvent(createClipboardEvent('https://example.com/inside-code'));
    await waitNextTick();
    expect(latestDoc.blocks.filter((b) => b.type === 'link').length).toBe(1);
  });

  it('Hover 工具列支援表情回應、評論與新分頁開啟；⋯ 選單支援所有 13 項功能與重新命名彈窗', async () => {
    await mountDoc(
      createBaseDoc({
        blocks: [
          {
            id: 'blk-link-1',
            type: 'link',
            content: 'https://docs.craft.do/s/demo-link',
            meta: {
              url: 'https://docs.craft.do/s/demo-link',
              linkLayout: 'regular',
              linkTitle: 'Craft — A fresh take on documents',
              linkDescription: "Get started today, it's free.",
              linkImage: 'https://docs.craft.do/og-cover.png',
              linkFavicon: 'https://docs.craft.do/favicon.ico',
            },
          },
        ],
      })
    );

    // 1. Hover 工具列：新增與移除表情回應
    const reactionBtn = container.querySelector('[data-testid="link-card-reaction-btn"]') as HTMLButtonElement;
    reactionBtn.click();
    await waitNextTick();
    const firstEmoji = container.querySelector('.nui-link-card__reaction-pick') as HTMLButtonElement;
    firstEmoji.click();
    await waitNextTick();
    expect(latestDoc.blocks[0].meta?.reactions).toEqual(['👍']);

    const reactionPill = container.querySelector('[data-testid="link-card-reaction-pill-👍"]') as HTMLButtonElement;
    expect(reactionPill).toBeTruthy();
    reactionPill.click();
    await waitNextTick();
    expect(latestDoc.blocks[0].meta?.reactions).toEqual([]);

    // 2. Hover 工具列：新增與刪除評論
    const commentBtn = container.querySelector('[data-testid="link-card-comment-btn"]') as HTMLButtonElement;
    commentBtn.click();
    await waitNextTick();
    const commentInput = container.querySelector('[data-testid="link-card-comment-input"]') as HTMLInputElement;
    commentInput.value = '這份設計規格非常實用';
    commentInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    const commentForm = container.querySelector('[data-testid="link-card-comment-popover"]') as HTMLFormElement;
    commentForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await waitNextTick();
    expect(latestDoc.blocks[0].meta?.comments?.length).toBe(1);
    expect(latestDoc.blocks[0].meta?.comments?.[0].content).toBe('這份設計規格非常實用');

    // 3. Hover 工具列：在新標籤頁開啟
    const openExtBtn = container.querySelector('[data-testid="link-card-open-external-btn"]') as HTMLButtonElement;
    openExtBtn.click();
    expect(windowOpenSpy).toHaveBeenCalledWith(
      'https://docs.craft.do/s/demo-link',
      '_blank',
      'noopener,noreferrer'
    );

    const openMoreMenu = async () => {
      const moreBtn = container.querySelector('[data-testid="link-card-more-btn"]') as HTMLButtonElement;
      expect(moreBtn).toBeTruthy();
      moreBtn.click();
      await waitNextTick();
      expect(container.querySelector('[data-testid="link-block-menu"]')).toBeTruthy();
    };

    // 4. 佈局切換：小 -> 卡片 -> 標準
    await openMoreMenu();
    (container.querySelector('[data-testid="link-menu-layout-small"]') as HTMLButtonElement).click();
    await waitNextTick();
    expect(latestDoc.blocks[0].meta?.linkLayout).toBe('small');
    expect(container.querySelector('[data-testid="link-card-block"]')?.getAttribute('data-link-layout')).toBe('small');

    await openMoreMenu();
    (container.querySelector('[data-testid="link-menu-layout-card"]') as HTMLButtonElement).click();
    await waitNextTick();
    expect(latestDoc.blocks[0].meta?.linkLayout).toBe('card');

    await openMoreMenu();
    (container.querySelector('[data-testid="link-menu-layout-regular"]') as HTMLButtonElement).click();
    await waitNextTick();
    expect(latestDoc.blocks[0].meta?.linkLayout).toBe('regular');

    // 5. 重新命名連結（附圖 5 彈窗）
    await openMoreMenu();
    (container.querySelector('[data-testid="link-menu-rename"]') as HTMLButtonElement).click();
    await waitNextTick();
    const titleInput = container.querySelector('[data-testid="link-rename-title-input"]') as HTMLInputElement;
    const descInput = container.querySelector('[data-testid="link-rename-desc-input"]') as HTMLInputElement;
    expect(titleInput.value).toBe('Craft — A fresh take on documents');
    titleInput.value = '自訂訂單邏輯參考';
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    descInput.value = '最新版 API 與操作手冊';
    descInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    (container.querySelector('.nui-link-rename-dialog__form') as HTMLFormElement).dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true })
    );
    await waitNextTick();
    expect(latestDoc.blocks[0].meta?.linkTitle).toBe('自訂訂單邏輯參考');
    expect(latestDoc.blocks[0].meta?.linkDescription).toBe('最新版 API 與操作手冊');
    expect(latestDoc.blocks[0].meta?.linkCustomRenamed).toBe(true);

    // 6. 重新載入連結資訊（強制重新抓取並覆蓋）
    fetchPreviewSpy.mockResolvedValueOnce({
      url: 'https://docs.craft.do/s/demo-link',
      title: '重新抓取後的最新標題',
      description: '重新抓取後的最新說明',
      image: 'https://docs.craft.do/og-v2.png',
      favicon: 'https://docs.craft.do/favicon.ico',
      siteName: 'Craft',
      fetched: true,
    });
    await openMoreMenu();
    (container.querySelector('[data-testid="link-menu-reload"]') as HTMLButtonElement).click();
    await waitNextTick();
    await waitNextTick();
    expect(latestDoc.blocks[0].meta?.linkTitle).toBe('重新抓取後的最新標題');
    expect(latestDoc.blocks[0].meta?.linkDescription).toBe('重新抓取後的最新說明');
    expect(latestDoc.blocks[0].meta?.linkCustomRenamed).toBe(false);

    // 7. 提醒我...（設定提醒與清除提醒）
    await openMoreMenu();
    (container.querySelector('[data-testid="link-menu-reminder"]') as HTMLElement).click();
    await waitNextTick();
    (container.querySelector('[data-testid="link-menu-reminder-tomorrow"]') as HTMLButtonElement).click();
    await waitNextTick();
    expect(latestDoc.blocks[0].meta?.reminder).toContain('明天上午');
    expect(typeof latestDoc.blocks[0].meta?.reminderAt).toBe('number');
    expect(container.querySelector('[data-testid="link-card-reminder-pill"]')).toBeTruthy();

    await openMoreMenu();
    (container.querySelector('[data-testid="link-menu-reminder"]') as HTMLElement).click();
    await waitNextTick();
    (container.querySelector('[data-testid="link-menu-reminder-clear"]') as HTMLButtonElement).click();
    await waitNextTick();
    expect(latestDoc.blocks[0].meta?.reminder).toBeUndefined();
    expect(latestDoc.blocks[0].meta?.reminderAt).toBeUndefined();

    // 8. 複製連結與複製區塊連結
    await openMoreMenu();
    (container.querySelector('[data-testid="link-menu-copy-url"]') as HTMLButtonElement).click();
    await waitNextTick();
    expect(clipboardWriteSpy).toHaveBeenCalledWith('https://docs.craft.do/s/demo-link');

    await openMoreMenu();
    (container.querySelector('[data-testid="link-menu-copy-block-link"]') as HTMLButtonElement).click();
    await waitNextTick();
    expect(clipboardWriteSpy).toHaveBeenLastCalledWith(
      expect.stringContaining('#doc=doc-link-card-test&block=blk-link-1')
    );

    // 9. 在上方與下方插入區塊
    await openMoreMenu();
    (container.querySelector('[data-testid="link-menu-insert-above"]') as HTMLButtonElement).click();
    await waitNextTick();
    expect(container.querySelectorAll('.nraft-block-row').length).toBe(2);
    expect(container.querySelectorAll('.nraft-block-row')[1].id).toBe('block-blk-link-1');

    await openMoreMenu();
    (container.querySelector('[data-testid="link-menu-insert-below"]') as HTMLButtonElement).click();
    await waitNextTick();
    expect(container.querySelectorAll('.nraft-block-row').length).toBe(3);
    expect(container.querySelectorAll('.nraft-block-row')[1].id).toBe('block-blk-link-1');

    // 10. 轉換為文字連結（走 immediateSave，並同步驗證上方/下方區塊都一併持久化）
    await openMoreMenu();
    (container.querySelector('[data-testid="link-menu-convert-text"]') as HTMLButtonElement).click();
    await waitNextTick();
    expect(latestDoc.blocks.length).toBe(3);
    expect(latestDoc.blocks[1].type).toBe('paragraph');
    expect(latestDoc.blocks[1].content).toBe('[重新抓取後的最新標題](https://docs.craft.do/s/demo-link)');
  });

  it('⋯ 選單「刪除」可移除連結卡片區塊，右側格式面板「佈局」可同步切換卡片外觀', async () => {
    showFormatPanel.value = true;
    await mountDoc(
      createBaseDoc({
        blocks: [
          { id: 'blk-p0', type: 'paragraph', content: '上方保留文字' },
          {
            id: 'blk-link-del',
            type: 'link',
            content: 'https://example.com',
            meta: { url: 'https://example.com', linkTitle: 'Example', linkLayout: 'regular' },
          },
        ],
      })
    );

    // 選中連結卡片並透過右側格式面板切換佈局為「卡片」
    const linkRow = container.querySelector('#block-blk-link-del') as HTMLElement;
    linkRow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    await waitNextTick();

    const formatTabBtn = Array.from(container.querySelectorAll('.nui-inspector-tab-btn')).find(
      (b) => b.textContent?.trim() === '格式'
    ) as HTMLButtonElement | undefined;
    formatTabBtn?.click();
    await waitNextTick();

    const cardLayoutBtn = container.querySelector('[data-testid="inspector-link-layout-card"]') as HTMLButtonElement;
    expect(cardLayoutBtn).toBeTruthy();
    cardLayoutBtn.click();
    await waitNextTick();
    expect(latestDoc.blocks[1].meta?.linkLayout).toBe('card');
    expect(container.querySelector('[data-testid="link-card-block"]')?.getAttribute('data-link-layout')).toBe('card');

    // 透過 ⋯ 選單「刪除」移除連結卡片，並驗證 DOM 與持久化皆僅剩上方保留文字
    const moreBtn = container.querySelector('[data-testid="link-card-more-btn"]') as HTMLButtonElement;
    moreBtn.click();
    await waitNextTick();
    (container.querySelector('[data-testid="link-menu-delete"]') as HTMLButtonElement).click();
    await waitNextTick();

    expect(container.querySelectorAll('.nraft-block-row').length).toBe(1);
    expect(container.querySelector('[data-testid="link-card-block"]')).toBeNull();
    await vi.waitFor(
      () => {
        expect(latestDoc.blocks.length).toBe(1);
        expect(latestDoc.blocks[0].id).toBe('blk-p0');
      },
      { timeout: 2000 }
    );
  });
});
