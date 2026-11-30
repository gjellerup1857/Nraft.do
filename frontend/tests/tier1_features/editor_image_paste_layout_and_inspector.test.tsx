import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import * as aiImageHelper from '../../src/utils/aiImageHelper';
import { token, currentUser, currentWorkspaceId } from '../../src/state/auth';
import { currentDoc, currentDocRole, workspaceMeta, resetWorkspaceDocCaches } from '../../src/state/docs';
import { isSharedDocView } from '../../src/state/ui';
import { createMockBlock, createMockDocument, mountComponent, waitNextTick } from '../test_helpers';
import type { Block, Document } from '../../src/types';

// 1x1 合法 PNG 二進位資料（供剪貼簿與拖放測試使用）
const TINY_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

function makePngFile(name = 'screenshot.png'): File {
  return new File([TINY_PNG_BYTES], name, { type: 'image/png' });
}

function dispatchPasteEvent(target: Element, clipboardData: Record<string, any>): Event {
  const evt = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(evt, 'clipboardData', {
    value: clipboardData,
    configurable: true,
  });
  target.dispatchEvent(evt);
  return evt;
}

function dispatchDropEvent(target: Element, dataTransfer: Record<string, any>): Event {
  const evt = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(evt, 'dataTransfer', {
    value: dataTransfer,
    configurable: true,
  });
  target.dispatchEvent(evt);
  return evt;
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => setTimeout(r, 15));
    await waitNextTick();
  }
}

describe('編輯器圖片貼上、防消失、自動跳格式面板與圖片尺寸/適應回歸測試', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    vi.restoreAllMocks();
    resetWorkspaceDocCaches();
    isSharedDocView.value = false;
    currentDocRole.value = 'owner';
    token.value = 'test-token';
    currentWorkspaceId.value = 'ws-img-test';
    currentUser.value = { id: 'u-1', email: 'test@nraft.do', name: 'Tester' } as any;
    currentDoc.value = null;
    workspaceMeta.value = {
      workspaceId: 'ws-img-test',
      name: 'Image Test WS',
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
    token.value = null;
    isSharedDocView.value = false;
  });

  it('TC-IMG-01: 貼上剪貼簿圖片檔攔截裸貼、建獨立圖片區塊（默認自動+適應）、跳轉格式分頁並立即落盤', async () => {
    const onSave = vi.fn();
    const doc = createMockDocument({
      id: 'doc-paste-img-1',
      title: '貼圖測試',
      blocks: [createMockBlock({ id: 'b-p1', type: 'paragraph', content: '' })],
    });
    currentDoc.value = doc;

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        onSave,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn() as any,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const editable = container.querySelector('.nraft-block-item__paragraph') as HTMLDivElement;
    expect(editable).not.toBeNull();
    editable.focus();

    const pngFile = makePngFile('retina-capture.png');
    const pasteEvt = dispatchPasteEvent(editable, {
      items: [
        {
          kind: 'file',
          type: 'image/png',
          getAsFile: () => pngFile,
        },
      ],
      files: [pngFile],
      getData: () => '',
    });

    // 必須攔截原生 contentEditable 貼圖，避免裸 <img> 撐爆版面與失焦消失
    expect(pasteEvt.defaultPrevented).toBe(true);

    await flushMicrotasks(8);

    // 1. 畫布應出現獨立圖片區塊且預設 size=auto, fit=fit
    const imageBox = container.querySelector('.nraft-block-item__image-box') as HTMLElement | null;
    expect(imageBox).not.toBeNull();
    expect(imageBox?.getAttribute('data-image-size')).toBe('auto');
    expect(imageBox?.getAttribute('data-image-fit')).toBe('fit');
    const imgEl = imageBox?.querySelector('img.nraft-block-item__image-el') as HTMLImageElement | null;
    expect(imgEl).not.toBeNull();
    expect(imgEl?.getAttribute('src')).toMatch(/^data:image\/png;base64,/);

    // 2. 右側邊欄應自動跳轉到「格式」Tab，顯示圖片尺寸/適應控制項且默認選中「自動」與「適應」
    const formatControls = container.querySelector('[data-testid="inspector-image-format-controls"]');
    expect(formatControls).not.toBeNull();
    const autoBtn = container.querySelector('[data-testid="image-size-auto-btn"]') as HTMLButtonElement;
    const largeBtn = container.querySelector('[data-testid="image-size-large-btn"]') as HTMLButtonElement;
    const fillBtn = container.querySelector('[data-testid="image-fit-fill-btn"]') as HTMLButtonElement;
    const fitBtn = container.querySelector('[data-testid="image-fit-fit-btn"]') as HTMLButtonElement;

    expect(autoBtn.classList.contains('active')).toBe(true);
    expect(autoBtn.getAttribute('aria-pressed')).toBe('true');
    expect(largeBtn.classList.contains('active')).toBe(false);
    expect(fitBtn.classList.contains('active')).toBe(true);
    expect(fitBtn.getAttribute('aria-pressed')).toBe('true');
    expect(fillBtn.classList.contains('active')).toBe(false);

    // 3. 應立即呼叫 onSave 落盤（避免 500ms 防抖期間切換或重新整理遺失）
    expect(onSave).toHaveBeenCalled();
    const lastSavedDoc = onSave.mock.calls[onSave.mock.calls.length - 1][0] as Document;
    const savedBlocks = lastSavedDoc.blocks as Block[];
    const savedImgBlock = savedBlocks.find((b) => b.type === 'image');
    expect(savedImgBlock).toBeDefined();
    expect(savedImgBlock?.content).toMatch(/^data:image\/png;base64,/);
    expect(savedImgBlock?.meta?.imageSize).toBe('auto');
    expect(savedImgBlock?.meta?.imageFit).toBe('fit');
    expect(savedImgBlock?.meta?.uploading).toBeFalsy();
  });

  it('TC-IMG-02: 剪貼簿貼上 text/html 內嵌 <img> 時自動轉為圖片區塊，失焦後絕不消失', async () => {
    const onSave = vi.fn();
    const doc = createMockDocument({
      id: 'doc-paste-html-img',
      title: 'HTML 貼圖測試',
      blocks: [createMockBlock({ id: 'b-p1', type: 'paragraph', content: '既有文字' })],
    });
    currentDoc.value = doc;

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        onSave,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn() as any,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const editable = container.querySelector('.nraft-block-item__paragraph') as HTMLDivElement;
    editable.focus();

    const pasteEvt = dispatchPasteEvent(editable, {
      items: [],
      files: [],
      getData: (type: string) => {
        if (type === 'text/html') {
          return '<div><img src="https://example.com/demo-banner.png" width="2400" height="1600" /></div>';
        }
        return '';
      },
    });

    expect(pasteEvt.defaultPrevented).toBe(true);
    await flushMicrotasks(4);

    // 既有段落不得含裸 <img>，圖片必須為獨立圖片區塊
    expect(editable.querySelector('img')).toBeNull();
    const imageBox = container.querySelector('.nraft-block-item__image-box');
    expect(imageBox).not.toBeNull();
    expect(imageBox?.getAttribute('data-image-size')).toBe('auto');
    expect(imageBox?.getAttribute('data-image-fit')).toBe('fit');
    expect(imageBox?.querySelector('img')?.getAttribute('src')).toBe('https://example.com/demo-banner.png');

    // 觸發原段落失焦，驗證圖片不會被 serializeDomToMarkdown 清空消失
    editable.dispatchEvent(new Event('blur', { bubbles: true }));
    await flushMicrotasks(3);

    const imageAfterBlur = container.querySelector('.nraft-block-item__image-box img');
    expect(imageAfterBlur).not.toBeNull();
    expect(imageAfterBlur?.getAttribute('src')).toBe('https://example.com/demo-banner.png');
    expect(container.querySelector('[data-testid="inspector-image-format-controls"]')).not.toBeNull();
  });

  it('TC-IMG-03: 圖片非同步轉碼期間同時編輯其他段落，按 blockId 原地回填絕不消失也不覆蓋新打字', async () => {
    let resolveProcess!: (val: aiImageHelper.ProcessedEditorImage) => void;
    const deferred = new Promise<aiImageHelper.ProcessedEditorImage>((res) => {
      resolveProcess = res;
    });
    vi.spyOn(aiImageHelper, 'processEditorImageFile').mockReturnValue(deferred);

    const onSave = vi.fn();
    const doc = createMockDocument({
      id: 'doc-race-safe-img',
      title: '零競態貼圖',
      blocks: [createMockBlock({ id: 'b-text', type: 'paragraph', content: '原始內容' })],
    });
    currentDoc.value = doc;

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        onSave,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn() as any,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const editable = container.querySelector('.nraft-block-item__paragraph') as HTMLDivElement;
    editable.focus();

    const pngFile = makePngFile('slow-encode.png');
    dispatchPasteEvent(editable, {
      items: [{ kind: 'file', type: 'image/png', getAsFile: () => pngFile }],
      files: [pngFile],
      getData: () => '',
    });
    await waitNextTick();

    // 轉碼尚未完成前，應顯示佔位元件
    expect(container.querySelector('[data-testid="image-uploading-placeholder"]')).not.toBeNull();

    // 使用者在圖片轉碼完成前繼續在原本段落打字
    editable.textContent = '原始內容加上新文字';
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    // 此時轉碼完成並回填
    const encodedDataUrl = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';
    resolveProcess({
      dataUrl: encodedDataUrl,
      mimeType: 'image/webp',
      width: 1200,
      height: 800,
      compressed: true,
      fileName: 'slow-encode.png',
    });
    await flushMicrotasks(6);

    // 驗證：新打的文字完整保留，圖片也精準回填且落盤！
    const lastSavedDoc = onSave.mock.calls[onSave.mock.calls.length - 1][0] as Document;
    const lastSavedBlocks = lastSavedDoc.blocks as Block[];
    const textBlock = lastSavedBlocks.find((b) => b.id === 'b-text');
    const imgBlock = lastSavedBlocks.find((b) => b.type === 'image');
    expect(textBlock?.content).toBe('原始內容加上新文字');
    expect(imgBlock?.content).toBe(encodedDataUrl);
    expect(imgBlock?.meta?.imageSize).toBe('auto');
    expect(imgBlock?.meta?.imageFit).toBe('fit');
    expect(container.querySelector('.nraft-block-item__image-el')?.getAttribute('src')).toBe(encodedDataUrl);
  });

  it('TC-IMG-04 & TC-IMG-05: 選中既有圖片自動跳格式分頁，並可切換圖片尺寸（自動/大）與圖片適應（填滿/適應）', async () => {
    const onSave = vi.fn();
    const doc = createMockDocument({
      id: 'doc-select-img',
      title: '格式切換測試',
      blocks: [
        createMockBlock({ id: 'b-p0', type: 'paragraph', content: '上方段落' }),
        createMockBlock({
          id: 'b-img1',
          type: 'image',
          content: 'https://example.com/sample-shot.png',
        }),
      ],
    });
    currentDoc.value = doc;

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        onSave,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn() as any,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    // 初始右側面板在「插入」分頁，看不到圖片格式控制項
    const insertTabBtn = Array.from(container.querySelectorAll('.nui-inspector-tab-btn')).find(
      (b) => b.textContent?.trim() === '插入'
    );
    expect(insertTabBtn?.classList.contains('active')).toBe(true);
    expect(container.querySelector('[data-testid="inspector-image-format-controls"]')).toBeNull();

    // 點擊圖片區塊
    const imgEl = container.querySelector('.nraft-block-item__image-el') as HTMLImageElement;
    expect(imgEl).not.toBeNull();
    imgEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    imgEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await waitNextTick();

    // 1. 右側邊欄應自動切至「格式」分頁
    const formatTabBtn = Array.from(container.querySelectorAll('.nui-inspector-tab-btn')).find(
      (b) => b.textContent?.trim() === '格式'
    );
    expect(formatTabBtn?.classList.contains('active')).toBe(true);
    expect(container.querySelector('[data-testid="inspector-image-format-controls"]')).not.toBeNull();

    // 2. 沒有預先設定 meta 時，默認圖片尺寸為「自動」、圖片適應為「適應」
    const imageBox = container.querySelector('.nraft-block-item__image-box') as HTMLElement;
    expect(imageBox.getAttribute('data-image-size')).toBe('auto');
    expect(imageBox.getAttribute('data-image-fit')).toBe('fit');
    expect(container.querySelector('[data-testid="image-size-auto-btn"]')?.classList.contains('active')).toBe(true);
    expect(container.querySelector('[data-testid="image-fit-fit-btn"]')?.classList.contains('active')).toBe(true);

    // 3. 點擊切換為「大」+「填滿」
    (container.querySelector('[data-testid="image-size-large-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    expect(imageBox.getAttribute('data-image-size')).toBe('large');
    expect(imageBox.classList.contains('nraft-block-item__image-box--size-large')).toBe(true);
    expect(container.querySelector('[data-testid="image-size-large-btn"]')?.classList.contains('active')).toBe(true);

    (container.querySelector('[data-testid="image-fit-fill-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    expect(imageBox.getAttribute('data-image-fit')).toBe('fill');
    expect(imageBox.classList.contains('nraft-block-item__image-box--fit-fill')).toBe(true);
    expect(container.querySelector('[data-testid="image-fit-fill-btn"]')?.classList.contains('active')).toBe(true);

    // 確認 onSave 立即落盤寫入 meta
    const savedDoc = onSave.mock.calls[onSave.mock.calls.length - 1][0] as Document;
    const savedBlocks = savedDoc.blocks as Block[];
    const savedImg = savedBlocks.find((b) => b.id === 'b-img1');
    expect(savedImg?.meta?.imageSize).toBe('large');
    expect(savedImg?.meta?.imageFit).toBe('fill');

    // 4. 再切回「自動」+「適應」
    (container.querySelector('[data-testid="image-size-auto-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    (container.querySelector('[data-testid="image-fit-fit-btn"]') as HTMLButtonElement).click();
    await waitNextTick();
    expect(imageBox.getAttribute('data-image-size')).toBe('auto');
    expect(imageBox.getAttribute('data-image-fit')).toBe('fit');
  });

  it('TC-IMG-06: 拖放本機圖片檔至現有區塊列可自動插入圖片區塊並切換至格式分頁', async () => {
    const onSave = vi.fn();
    const doc = createMockDocument({
      id: 'doc-drop-img',
      title: '拖放圖片測試',
      blocks: [createMockBlock({ id: 'b-p0', type: 'paragraph', content: '拖放參考段落' })],
    });
    currentDoc.value = doc;

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        onSave,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn() as any,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const rowEl = container.querySelector('.nraft-block-row') as HTMLElement;
    expect(rowEl).not.toBeNull();
    const droppedFile = makePngFile('dropped-photo.png');

    dispatchDropEvent(rowEl, {
      files: [droppedFile],
      types: ['Files'],
      getData: () => '',
    });

    await flushMicrotasks(8);

    const imageBox = container.querySelector('.nraft-block-item__image-box');
    expect(imageBox).not.toBeNull();
    expect(imageBox?.getAttribute('data-image-size')).toBe('auto');
    expect(imageBox?.getAttribute('data-image-fit')).toBe('fit');
    expect(container.querySelector('[data-testid="inspector-image-format-controls"]')).not.toBeNull();
  });

  it('TC-IMG-07: 雙擊圖片開啟原生 <dialog> 全畫面黑底檢視器，支援多圖切換與右上角 × 關閉按鈕', async () => {
    const doc = createMockDocument({
      id: 'doc-lightbox-test',
      title: '全畫面圖片檢視測試',
      blocks: [
        createMockBlock({
          id: 'b-img-a',
          type: 'image',
          content: 'https://example.com/flow-1.png',
          meta: { alt: '流程圖一', imageSize: 'auto', imageFit: 'fit' },
        }),
        createMockBlock({
          id: 'b-img-b',
          type: 'image',
          content: 'https://example.com/flow-2.png',
          meta: { alt: '流程圖二', imageSize: 'large', imageFit: 'fit' },
        }),
      ],
    });
    currentDoc.value = doc;

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn() as any,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const dialogEl = container.querySelector('[data-testid="image-fullscreen-lightbox"]') as HTMLDialogElement;
    expect(dialogEl).not.toBeNull();
    expect(dialogEl.tagName).toBe('DIALOG');
    expect(dialogEl.hasAttribute('open')).toBe(false);

    // 雙擊第一張圖片
    const firstImg = container.querySelectorAll('.nraft-block-item__image-el')[0] as HTMLImageElement;
    firstImg.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await waitNextTick();

    // 驗證原生 <dialog> 已開啟、顯示第一張原圖與 1 / 2 計數及右上角 × 按鈕
    expect(dialogEl.open || dialogEl.hasAttribute('open')).toBe(true);
    const lightboxImg = container.querySelector('[data-testid="image-lightbox-img"]') as HTMLImageElement;
    expect(lightboxImg).not.toBeNull();
    expect(lightboxImg.getAttribute('src')).toBe('https://example.com/flow-1.png');
    expect(container.querySelector('[data-testid="image-lightbox-counter"]')?.textContent?.trim()).toBe('1 / 2');

    // 點擊下一張按鈕切換至第二張圖
    const nextBtn = container.querySelector('[data-testid="image-lightbox-next-btn"]') as HTMLButtonElement;
    expect(nextBtn).not.toBeNull();
    nextBtn.click();
    await waitNextTick();
    expect(container.querySelector('[data-testid="image-lightbox-img"]')?.getAttribute('src')).toBe('https://example.com/flow-2.png');
    expect(container.querySelector('[data-testid="image-lightbox-counter"]')?.textContent?.trim()).toBe('2 / 2');

    // 點擊右上角 × 關閉按鈕應關閉全畫面檢視器
    const closeBtn = container.querySelector('[data-testid="image-lightbox-close-btn"]') as HTMLButtonElement;
    expect(closeBtn).not.toBeNull();
    closeBtn.click();
    await waitNextTick();
    expect(dialogEl.open || dialogEl.hasAttribute('open')).toBe(false);
    expect(container.querySelector('[data-testid="image-lightbox-img"]')).toBeNull();
  });

  it('TC-IMG-08: 唯讀／分享檢視模式下雙擊圖片同樣可開啟全畫面檢視，點擊黑底背景空白處可關閉', async () => {
    isSharedDocView.value = true;
    currentDocRole.value = 'viewer';

    const doc = createMockDocument({
      id: 'doc-lightbox-readonly',
      title: '分享唯讀檢視',
      blocks: [
        createMockBlock({
          id: 'b-img-ro',
          type: 'image',
          content: 'https://example.com/shared-diagram.png',
          meta: { alt: '分享流程圖' },
        }),
      ],
    });
    currentDoc.value = doc;

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn() as any,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const imgEl = container.querySelector('.nraft-block-item__image-el') as HTMLImageElement;
    expect(imgEl).not.toBeNull();
    imgEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await waitNextTick();

    const dialogEl = container.querySelector('[data-testid="image-fullscreen-lightbox"]') as HTMLDialogElement;
    expect(dialogEl.open || dialogEl.hasAttribute('open')).toBe(true);
    expect(container.querySelector('[data-testid="image-lightbox-counter"]')?.textContent?.trim()).toBe('1 / 1');

    // 點擊黑底舞台空白處關閉（要求 pointerdown + pointerup 皆於黑底舞台上）
    const stageEl = container.querySelector('.nraft-editor-image-lightbox__stage') as HTMLElement;
    stageEl.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    stageEl.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    await waitNextTick();

    expect(dialogEl.open || dialogEl.hasAttribute('open')).toBe(false);
  });
});
