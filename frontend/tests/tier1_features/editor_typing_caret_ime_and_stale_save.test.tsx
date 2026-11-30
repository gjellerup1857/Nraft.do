import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { TableBlockItem } from '../../src/components/Editor/TableBlockItem';
import { App } from '../../src/app';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import { token, currentUser, currentWorkspaceId } from '../../src/state/auth';
import {
  currentDoc,
  currentDocRole,
  workspaceMeta,
  resetWorkspaceDocCaches,
  getDocContentMutationSeq,
} from '../../src/state/docs';
import { activeView, isSharedDocView } from '../../src/state/ui';
import { createMockBlock, createMockDocument, mountComponent, waitNextTick } from '../test_helpers';
import type { Document } from '../../src/types';

describe('編輯器打字流暢度、游標穩定、IME 防重複與過期存檔防護回歸測試', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    vi.restoreAllMocks();
    resetWorkspaceDocCaches();
    isSharedDocView.value = false;
    currentDocRole.value = 'owner';
    token.value = 'test-token';
    currentWorkspaceId.value = 'ws-typing-test';
    currentUser.value = { id: 'u-1', email: 'test@nraft.do', name: 'Tester' } as any;
    currentDoc.value = null;
    workspaceMeta.value = {
      workspaceId: 'ws-typing-test',
      name: 'Typing Test WS',
      folders: [],
      docMeta: {},
    } as any;
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    vi.useRealTimers();
    currentDoc.value = null;
    token.value = null;
    isSharedDocView.value = false;
    window.location.hash = '';
  });

  it('TC-TYPE-01: 內容區塊連續鍵入時絕不覆寫 DOM TextNode，游標不跳回開頭，後字絕不跑到前字前', async () => {
    const doc = createMockDocument({
      id: 'doc-caret-order',
      title: '游標順序測試',
      blocks: [createMockBlock({ id: 'b-1', type: 'paragraph', content: '' })],
    });
    currentDoc.value = doc;

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn() as any,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const editable = container.querySelector('.nraft-block-item__paragraph') as HTMLDivElement;
    expect(editable).not.toBeNull();
    editable.focus();

    // 模擬瀏覽器在同一個 TextNode 逐字輸入：若每次 render 觸發 dangerouslySetInnerHTML，textNode 會被銷毀重建
    const textNode = document.createTextNode('');
    editable.innerHTML = '';
    editable.appendChild(textNode);

    const sel = window.getSelection();
    const chars = ['A', 'B', 'C', '中', '文', '測', '試'];
    for (let i = 0; i < chars.length; i++) {
      // 在當前游標位置插入字元（若游標被重置到 0，會插到前面變成倒序！）
      const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
      const insertPos =
        range && range.startContainer === textNode ? range.startOffset : textNode.data.length;
      textNode.insertData(insertPos, chars[i]);

      const nextRange = document.createRange();
      nextRange.setStart(textNode, insertPos + chars[i].length);
      nextRange.collapse(true);
      sel?.removeAllRanges();
      sel?.addRange(nextRange);

      editable.dispatchEvent(new Event('input', { bubbles: true }));
      await waitNextTick();

      // 驗證原 TextNode 未被 Preact innerHTML 覆寫銷毀
      expect(editable.firstChild).toBe(textNode);
      expect(window.getSelection()?.getRangeAt(0).startOffset).toBe(i + 1);
    }

    expect(editable.textContent).toBe('ABC中文測試');
  });

  it('TC-TYPE-02: 內容區塊中文 IME 組字中不觸發 onUpdate，compositionend 後重複 input 不重複送出', async () => {
    const onUpdate = vi.fn();
    const block = createMockBlock({ id: 'b-ime', type: 'paragraph', content: '' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 0,
        onUpdate,
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const editable = container.querySelector('.nraft-block-item__paragraph') as HTMLDivElement;
    editable.focus();

    // 1. 進入注音組字階段
    editable.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    editable.textContent = 'ㄋㄧˇ';
    const composingInput = new InputEvent('input', { bubbles: true, isComposing: true });
    editable.dispatchEvent(composingInput);
    await waitNextTick();
    expect(onUpdate).not.toHaveBeenCalled();

    // 2. 選字完成觸發 compositionend
    editable.textContent = '你好';
    editable.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你好' }));
    await waitNextTick();
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenCalledWith(0, '你好');

    // 3. 模擬部分瀏覽器在 compositionend 後補發一次同內容 input 事件（此時 props 已同步為 '你好'）
    const nextBlock = { ...block, content: '你好' };
    render(
      h(BlockItem, {
        block: nextBlock,
        index: 0,
        onUpdate,
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      }),
      container
    );
    await waitNextTick();
    editable.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: false }));
    await waitNextTick();

    // 不得重複呼叫 onUpdate，也不得出現重複文字
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(editable.textContent).toBe('你好');
  });

  it('TC-TYPE-03: 標題輸入框 IME 組字不觸發中斷、組字按 Enter 不跳離標題、組字完成正確同步且游標不亂跳', async () => {
    const doc = createMockDocument({
      id: 'doc-title-ime',
      title: 'MY',
      blocks: [createMockBlock({ id: 'b-first', type: 'paragraph', content: '' })],
    });
    currentDoc.value = doc;

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn() as any,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const titleInput = container.querySelector('.nraft-editor__title-input') as HTMLInputElement;
    expect(titleInput).not.toBeNull();
    expect(titleInput.value).toBe('MY');
    titleInput.focus();

    const seqBeforeComposing = getDocContentMutationSeq(doc.id);

    // 開始組字並於組字中觸發 input + Enter（選字確認鍵）
    titleInput.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    titleInput.value = 'MYㄏㄡˋ';
    titleInput.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
    const imeEnter = new KeyboardEvent('keydown', {
      key: 'Enter',
      keyCode: 229,
      bubbles: true,
      cancelable: true,
    });
    titleInput.dispatchEvent(imeEnter);
    await waitNextTick();

    // 組字期間不應提前寫入狀態、不應呼叫 preventDefault 搶走 Enter、焦點仍留在標題框
    expect(getDocContentMutationSeq(doc.id)).toBe(seqBeforeComposing);
    expect(imeEnter.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(titleInput);

    // 完成組字
    titleInput.value = 'MY後台-V1.';
    titleInput.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '後台-V1.' }));
    await waitNextTick();

    expect(titleInput.value).toBe('MY後台-V1.');
    expect(getDocContentMutationSeq(doc.id)).toBeGreaterThan(seqBeforeComposing);
  });

  it('TC-TYPE-04: 存檔請求飛行中繼續打字，過期伺服器回應絕不倒蓋標題與內文（端對端 App 整合驗證）', async () => {
    vi.useFakeTimers();

    const initialDoc: Document = createMockDocument({
      id: 'doc-stale-save',
      workspaceId: 'ws-typing-test',
      title: 'MY',
      blocks: [createMockBlock({ id: 'b-1', type: 'paragraph', content: '起點' })],
      updatedAt: 1000,
    });

    vi.spyOn(LocalDocStore, 'pruneExpiredDocs').mockResolvedValue(0);
    vi.spyOn(LocalDocStore, 'pruneRemovedWorkspaceDocs').mockResolvedValue(0 as any);
    vi.spyOn(LocalDocStore, 'putBatch').mockResolvedValue(undefined as any);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined as any);
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(initialDoc as any);
    vi.spyOn(LocalDocStore, 'getAllDocs').mockResolvedValue([initialDoc] as any);
    vi.spyOn(ApiService, 'getMeta').mockResolvedValue({
      workspaceId: 'ws-typing-test',
      name: 'Typing Test WS',
      folders: [],
      docMeta: {
        'doc-stale-save': {
          id: 'doc-stale-save',
          title: 'MY',
          folderId: '',
          createdAt: 1000,
          updatedAt: 1000,
        },
      },
    } as any);
    vi.spyOn(ApiService, 'getTrash').mockResolvedValue({ docs: [] } as any);
    vi.spyOn(ApiService, 'getRecentDocs').mockResolvedValue([initialDoc] as any);
    vi.spyOn(ApiService, 'getGraph').mockResolvedValue({ nodes: [], links: [], backlinks: {} } as any);
    vi.spyOn(ApiService, 'getMindmap').mockResolvedValue(null as any);
    vi.spyOn(ApiService, 'getDoc').mockResolvedValue({ document: initialDoc, backlinks: [], role: 'owner' } as any);
    if (typeof (ApiService as any).getNotifications === 'function') {
      vi.spyOn(ApiService as any, 'getNotifications').mockResolvedValue({ notifications: [], unreadCount: 0 });
    }
    window.location.hash = '#doc=doc-stale-save';

    const pendingSaves: Array<{ payload: Document; resolve: (d: Document) => void }> = [];
    vi.spyOn(ApiService, 'saveDoc').mockImplementation((_wsId, payload) => {
      return new Promise<Document>((resolve) => {
        pendingSaves.push({ payload: JSON.parse(JSON.stringify(payload)), resolve });
      });
    });

    currentDoc.value = initialDoc;
    activeView.value = 'editor';

    const { container, unmount } = mountComponent(h(App, {}));
    unmountFn = unmount;
    await vi.advanceTimersByTimeAsync(20);

    const titleInput = container.querySelector('.nraft-editor__title-input') as HTMLInputElement;
    const editable = container.querySelector('.nraft-block-item__paragraph') as HTMLDivElement;
    expect(titleInput).not.toBeNull();
    expect(editable).not.toBeNull();

    // 第 1 次編輯：標題改為 MY後、內文改為 起點A
    titleInput.focus();
    titleInput.value = 'MY後';
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    editable.textContent = '起點A';
    editable.dispatchEvent(new Event('input', { bubbles: true }));

    // 等 500ms 觸發第 1 次 saveDoc（此時請求 1 仍在網路飛行中）
    await vi.advanceTimersByTimeAsync(520);
    expect(pendingSaves.length).toBe(1);
    expect(pendingSaves[0].payload.title).toBe('MY後');

    // 請求 1 尚未回來前，使用者繼續打字：標題改為 MY後台-V1.、內文改為 起點ABC
    titleInput.focus();
    titleInput.value = 'MY後台-V1.';
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    editable.focus();
    editable.textContent = '起點ABC';
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(50);

    // 此時第 1 次過期的伺服器回應回來（載有舊標題 MY後 與舊內文 起點A）！
    pendingSaves[0].resolve({
      ...pendingSaves[0].payload,
      revision: 2,
      updatedAt: 2000,
    });
    await vi.advanceTimersByTimeAsync(20);

    // 核心斷言：絕不可被過期回應倒蓋！標題與內文都必須保持最新打的內容！
    expect(titleInput.value).toBe('MY後台-V1.');
    expect(editable.textContent).toBe('起點ABC');

    // 再等 500ms 觸發第 2 次 saveDoc 並成功回應，最終狀態完整保存
    await vi.advanceTimersByTimeAsync(520);
    expect(pendingSaves.length).toBe(2);
    expect(pendingSaves[1].payload.title).toBe('MY後台-V1.');
    expect(pendingSaves[1].payload.blocks[0].content).toBe('起點ABC');

    pendingSaves[1].resolve({
      ...pendingSaves[1].payload,
      revision: 3,
      updatedAt: 3000,
    });
    await vi.advanceTimersByTimeAsync(20);

    expect(titleInput.value).toBe('MY後台-V1.');
    expect(editable.textContent).toBe('起點ABC');
    expect(currentDoc.value?.title).toBe('MY後台-V1.');
    expect(currentDoc.value?.blocks[0].content).toBe('起點ABC');
  });

  it('TC-TYPE-05: 伺服器回傳相同內容的新陣列參考時，不重設編輯器 DOM 與游標位置', async () => {
    const doc1 = createMockDocument({
      id: 'doc-same-content',
      title: '相同標題',
      blocks: [createMockBlock({ id: 'b-same', type: 'paragraph', content: '穩定文字內容' })],
    });
    currentDoc.value = doc1;

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc1,
        allDocs: [],
        backlinks: [],
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn() as any,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const editable = container.querySelector('.nraft-block-item__paragraph') as HTMLDivElement;
    editable.focus();
    const originalTextNode = editable.firstChild as Text;
    expect(originalTextNode).not.toBeNull();

    // 將游標放在第 3 個字後面（句中）
    const sel = window.getSelection();
    const r = document.createRange();
    r.setStart(originalTextNode, 3);
    r.collapse(true);
    sel?.removeAllRanges();
    sel?.addRange(r);

    // 模擬後端回傳 JSON 反序列化出來的全新 Document / blocks 陣列參考（內容完全一致）
    const doc2: Document = JSON.parse(JSON.stringify(doc1));
    doc2.updatedAt = doc1.updatedAt + 500;
    render(
      h(BlockEditor, {
        document: doc2,
        allDocs: [],
        backlinks: [],
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn() as any,
      }),
      container
    );
    await waitNextTick();

    // 原 TextNode 與句中游標偏移量 3 必須紋絲不動
    expect(editable.firstChild).toBe(originalTextNode);
    expect(window.getSelection()?.getRangeAt(0).startOffset).toBe(3);
  });

  it('TC-TYPE-06: TableBlockItem 表頭 contentEditable 打字不破壞 TextNode 且儲存格 IME Enter 不跳格', async () => {
    const onUpdate = vi.fn();
    const block = createMockBlock({
      id: 'b-table',
      type: 'table',
      meta: {
        tableHeaders: ['名稱', '數值'],
        tableRows: [['項目1', '100']],
      },
    });

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block,
        index: 0,
        readOnly: false,
        onUpdate,
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const headerSpan = container.querySelector('.nui-table-th-title') as HTMLSpanElement;
    expect(headerSpan).not.toBeNull();
    expect(headerSpan.textContent).toBe('名稱');
    headerSpan.focus();

    const origNode = headerSpan.firstChild as Text;
    origNode.insertData(2, ' 欄位');
    headerSpan.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    // 表頭打字中間空格不被強制 trim 吃掉，且 TextNode 不被重建
    expect(headerSpan.firstChild).toBe(origNode);
    expect(headerSpan.textContent).toBe('名稱 欄位');
    expect(onUpdate).toHaveBeenCalled();

    // 雙擊儲存格進入編輯並測試 IME Enter 不退出編輯
    const firstCell = container.querySelector('tbody td.nui-mini-table__cell') as HTMLElement;
    firstCell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await waitNextTick();

    const cellInput = container.querySelector('.nui-table-editing-card-input') as HTMLInputElement;
    expect(cellInput).not.toBeNull();
    cellInput.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true })
    );
    await waitNextTick();
    // 仍在編輯同一個儲存格，不應被 IME Enter 踢出
    expect(container.querySelector('.nui-table-editing-card-input')).not.toBeNull();
  });
});
