import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { Block, Document } from '../../src/types';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { BlockContextMenu } from '../../src/components/Editor/BlockContextMenu';
import {
  OutlineSidebar,
  replaceNthMatch,
  replaceAllMatches,
} from '../../src/components/Editor/OutlineSidebar';
import { TableBlockItem } from '../../src/components/Editor/TableBlockItem';
import { KanbanBlockItem } from '../../src/components/Editor/KanbanBlockItem';
import { CodeBlockItem } from '../../src/components/Editor/CodeBlockItem';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import { token } from '../../src/state/auth';
import {
  currentDoc,
  currentDocRole,
  docBreadcrumbs,
  resetWorkspaceDocCaches,
  upsertSharedDoc,
  workspaceMeta,
} from '../../src/state/docs';
import {
  isSharedDocView,
  outlineActiveTab,
  showFormatPanel,
  toastMessage,
} from '../../src/state/ui';
import { KANBAN_DRAG_MIME } from '../../src/utils/kanbanHelper';
import {
  createMockBlock,
  createMockDocument,
  mountComponent,
  waitNextTick,
} from '../test_helpers';

describe('編輯器、大綱側欄與區塊元件安全及正確性回歸測試套件', () => {
  let host: HTMLDivElement;
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    vi.restoreAllMocks();
    host = document.createElement('div');
    document.body.appendChild(host);
    resetWorkspaceDocCaches();
    token.value = 'test-jwt-token';
    currentDoc.value = null;
    currentDocRole.value = 'owner';
    docBreadcrumbs.value = [];
    workspaceMeta.value = {
      workspaceId: 'ws-reg',
      name: '回歸測試空間',
      folders: [],
      docMeta: {},
      settings: {},
    };
    isSharedDocView.value = false;
    outlineActiveTab.value = 'outline';
    showFormatPanel.value = false;
    toastMessage.value = null;
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    render(null, host);
    if (host.parentNode) host.parentNode.removeChild(host);
    resetWorkspaceDocCaches();
    showFormatPanel.value = false;
    isSharedDocView.value = false;
    outlineActiveTab.value = 'outline';
    window.history.replaceState(null, '', '/');
    vi.restoreAllMocks();
  });

  // 1. [C-02] BlockEditor.handleApplyFormat 保留 Todo 詳情頁 subDocId
  it('TC-REG-C02: 對具詳情頁的待辦任務套用對齊／樣式格式時保留 subDocId、cardTitle、cardExcerpt，轉為段落時才清除並標記孤兒', async () => {
    const subDocId = 'sub-todo-keep-1';
    const nowSec = Math.floor(Date.now() / 1000);
    workspaceMeta.value = {
      workspaceId: 'ws-reg',
      name: '回歸測試空間',
      folders: [],
      docMeta: {
        [subDocId]: {
          id: subDocId,
          folderId: '',
          title: '詳情頁標題',
          isSubDoc: true,
          parentDocId: 'doc-c02',
          createdAt: nowSec,
          updatedAt: nowSec,
        },
      },
      settings: {},
    };
    const subDoc = createMockDocument({
      id: subDocId,
      workspaceId: 'ws-reg',
      parentDocId: 'doc-c02',
      isSubDoc: true,
      title: '詳情頁標題',
      blocks: [createMockBlock({ id: 'sb1', type: 'paragraph', content: '詳情摘要內容' })],
    });
    upsertSharedDoc(subDoc);

    const parentDoc = createMockDocument({
      id: 'doc-c02',
      workspaceId: 'ws-reg',
      title: '母頁',
      blocks: [
        createMockBlock({
          id: 'blk-todo-detail',
          type: 'todo',
          content: '詳情頁標題',
          meta: {
            checked: false,
            subDocId,
            cardTitle: '詳情頁標題',
            cardExcerpt: '詳情摘要內容',
          },
        }),
      ],
    });
    currentDoc.value = parentDoc;
    showFormatPanel.value = true;

    const onSave = vi.fn();
    render(
      h(BlockEditor, {
        document: parentDoc,
        allDocs: [parentDoc],
        backlinks: [],
        onSave,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(async () => createMockDocument()),
      }),
      host
    );
    await waitNextTick();

    // 切到右側 Inspector 的「格式」頁籤
    const formatTabBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '格式'
    ) as HTMLButtonElement | undefined;
    formatTabBtn?.click();
    await waitNextTick();

    // 套用置中對齊
    const centerBtn = host.querySelector('button[title="置中對齊"]') as HTMLButtonElement;
    expect(centerBtn).not.toBeNull();
    centerBtn.click();
    await waitNextTick();

    // subDocId、cardTitle、cardExcerpt 必須完整保留，且子文檔不可被標記軟刪除
    const liveTodo = currentDoc.value?.blocks[0];
    expect(liveTodo?.type).toBe('todo');
    expect(liveTodo?.meta?.align).toBe('center');
    expect(liveTodo?.meta?.subDocId).toBe(subDocId);
    expect(liveTodo?.meta?.cardTitle).toBe('詳情頁標題');
    expect(liveTodo?.meta?.cardExcerpt).toBe('詳情摘要內容');
    expect(host.querySelector('[data-testid="todo-detail-block-blk-todo-detail"]')).not.toBeNull();
    expect(workspaceMeta.value?.docMeta?.[subDocId]?.deletedAt || 0).toBe(0);

    // 若主動轉為標題（非子頁載體），才應清除 subDocId 並標記孤兒子頁軟刪除
    const h1Btn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '大標題' || b.getAttribute('title')?.includes('大標題')
    ) as HTMLButtonElement | undefined;
    expect(h1Btn).toBeTruthy();
    h1Btn!.click();
    await waitNextTick();

    const convertedBlock = currentDoc.value?.blocks[0];
    expect(convertedBlock?.type).toBe('heading');
    expect(convertedBlock?.meta?.subDocId).toBeUndefined();
    expect(workspaceMeta.value?.docMeta?.[subDocId]?.deletedAt).toBeGreaterThan(0);
  });

  // 2. [H-S04] OutlineSidebar 搜尋取代 DOM XSS 根除
  it('TC-REG-HS04: replaceNthMatch 與 replaceAllMatches 絕不透過 innerHTML 解析 HTML，完全阻斷 DOM XSS 且保護 Markdown 連結', () => {
    const createElementSpy = vi.spyOn(document, 'createElement');
    const payload = '<img src=x onerror="window.__xssFired=true"> hello [hello](https://example.com/hello) hello';
    const re = /hello/gi;

    const replacedFirst = replaceNthMatch(payload, re, 0, 'WORLD');
    expect(replacedFirst).toBe(
      '<img src=x onerror="window.__xssFired=true"> WORLD [hello](https://example.com/hello) hello'
    );

    const replacedSecond = replaceNthMatch(payload, re, 1, 'SAFE');
    expect(replacedSecond).toBe(
      '<img src=x onerror="window.__xssFired=true"> hello [SAFE](https://example.com/hello) hello'
    );

    const replacedAll = replaceAllMatches(payload, re, 'OK');
    expect(replacedAll).toBe(
      '<img src=x onerror="window.__xssFired=true"> OK [OK](https://example.com/hello) OK'
    );

    // 確認完全未建立暫存 DOM 容器（杜絕 innerHTML 解析）
    expect(createElementSpy).not.toHaveBeenCalled();
    expect((window as any).__xssFired).toBeUndefined();
  });

  // 3. [H-B01] 非同步建立子頁切頁跨文件覆寫防護 + 唯讀鑽入防呆
  it('TC-REG-HB01: 非同步建立子頁途中切頁絕不將舊文件區塊覆寫至新文件，且唯讀模式點擊無 subDocId 卡片不建立子頁', async () => {
    let resolveSubCreate!: (doc: Document) => void;
    const onQuickCreateDoc = vi.fn(
      () =>
        new Promise<Document>((resolve) => {
          resolveSubCreate = resolve;
        })
    );
    const onSave = vi.fn();

    const docA = createMockDocument({
      id: 'doc-origin-A',
      workspaceId: 'ws-reg',
      title: '來源文件 A',
      blocks: [
        createMockBlock({
          id: 'todo-origin',
          type: 'todo',
          content: '待轉換任務 A',
          meta: { checked: false },
        }),
      ],
    });
    const docB = createMockDocument({
      id: 'doc-target-B',
      workspaceId: 'ws-reg',
      title: '目標文件 B',
      blocks: [
        createMockBlock({
          id: 'para-b',
          type: 'paragraph',
          content: '文件 B 獨立內文不可遭覆寫',
        }),
      ],
    });
    currentDoc.value = docA;

    render(
      h(BlockEditor, {
        document: docA,
        allDocs: [docA, docB],
        backlinks: [],
        onSave,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc,
      }),
      host
    );
    await waitNextTick();

    // 在文件 A 點擊轉換待辦為詳情頁，進入非同步等待
    const convertBtn = host.querySelector('[data-testid="todo-convert-detail-btn-todo-origin"]') as HTMLButtonElement;
    expect(convertBtn).not.toBeNull();
    convertBtn.click();
    expect(onQuickCreateDoc).toHaveBeenCalledTimes(1);

    // 尚未 resolve 前，使用者切換到文件 B
    onSave.mockClear();
    currentDoc.value = docB;
    render(
      h(BlockEditor, {
        document: docB,
        allDocs: [docA, docB],
        backlinks: [],
        onSave,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc,
      }),
      host
    );
    await waitNextTick();

    // 此時先前文件 A 的非同步建立才返回
    resolveSubCreate(
      createMockDocument({
        id: 'sub-created-late',
        workspaceId: 'ws-reg',
        parentDocId: 'doc-origin-A',
        isSubDoc: true,
        title: '待轉換任務 A',
      })
    );
    await waitNextTick();
    await waitNextTick();

    // 文件 B 畫布與 onSave 絕不受文件 A 影響
    expect(host.textContent).toContain('文件 B 獨立內文不可遭覆寫');
    expect(host.textContent).not.toContain('待轉換任務 A');
    expect(onSave).not.toHaveBeenCalled();

    // 驗證唯讀模式點擊無 subDocId 的卡片不會呼叫 onQuickCreateDoc
    const roCreate = vi.fn(async () => createMockDocument({ id: 'should-not-create' }));
    const roDoc = createMockDocument({
      id: 'doc-ro-card',
      workspaceId: 'ws-reg',
      title: '唯讀母頁',
      blocks: [
        createMockBlock({
          id: 'blk-card-nosub',
          type: 'card',
          content: '未建子頁卡片',
          meta: { cardTitle: '未建子頁卡片' },
        }),
      ],
    });
    render(
      h(BlockEditor, {
        document: roDoc,
        allDocs: [roDoc],
        backlinks: [],
        readOnly: true,
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: roCreate,
      }),
      host
    );
    await waitNextTick();

    const cardEl = host.querySelector('.nraft-subpage-card__clickable, .nraft-subpage-card') as HTMLElement | null;
    expect(cardEl).not.toBeNull();
    cardEl!.click();
    await waitNextTick();
    expect(roCreate).not.toHaveBeenCalled();
  });

  // 4. [H-B02] 停止以母頁過時標題倒蓋任務詳情頁最新標題
  it('TC-REG-HB02: 勾選／改期／鑽入／右鍵開啟已存在詳情頁任務皆不得以母頁舊標題倒蓋詳情頁最新標題', async () => {
    const subId = 'sub-todo-fresh-title';
    const latestSubDoc = createMockDocument({
      id: subId,
      workspaceId: 'ws-reg',
      parentDocId: 'doc-hb02',
      isSubDoc: true,
      title: '詳情頁已更新最新標題',
      updatedAt: 5000,
      blocks: [createMockBlock({ id: 'c1', type: 'paragraph', content: '內文' })],
    });
    upsertSharedDoc(latestSubDoc);
    workspaceMeta.value = {
      workspaceId: 'ws-reg',
      name: '回歸測試空間',
      folders: [],
      docMeta: {
        [subId]: {
          id: subId,
          folderId: '',
          title: '詳情頁已更新最新標題',
          isSubDoc: true,
          parentDocId: 'doc-hb02',
          createdAt: 1000,
          updatedAt: 5000,
        },
      },
      settings: {},
    };

    const saveDocSpy = vi.spyOn(ApiService, 'saveDoc').mockResolvedValue(latestSubDoc);
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue({ ...latestSubDoc });
    const putDocSpy = vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);

    const parentDoc = createMockDocument({
      id: 'doc-hb02',
      workspaceId: 'ws-reg',
      title: '母頁',
      blocks: [
        createMockBlock({
          id: 'todo-stale',
          type: 'todo',
          content: '母頁過時舊標題',
          meta: {
            checked: false,
            subDocId: subId,
            cardTitle: '母頁過時舊標題',
          },
        }),
      ],
    });
    currentDoc.value = parentDoc;
    const onDocLinkClick = vi.fn();

    render(
      h(BlockEditor, {
        document: parentDoc,
        allDocs: [parentDoc],
        backlinks: [],
        onSave: vi.fn(),
        onDocLinkClick,
        onQuickCreateDoc: vi.fn(async () => createMockDocument()),
      }),
      host
    );
    await waitNextTick();

    // 1. 勾選完成 checkbox：絕不可觸發 syncSubDocTitle 倒蓋子文檔標題
    const checkbox = host.querySelector('input.nraft-todo__checkbox') as HTMLInputElement;
    expect(checkbox).not.toBeNull();
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    await waitNextTick(30);

    expect(workspaceMeta.value?.docMeta?.[subId]?.title).toBe('詳情頁已更新最新標題');
    expect(saveDocSpy).not.toHaveBeenCalled();

    // 2. 點擊詳情頁標題鑽入：絕不可呼叫 syncSubDocTitle 寫回舊標題
    const detailTitleEl = host.querySelector('[data-testid="todo-detail-title-todo-stale"]') as HTMLElement;
    expect(detailTitleEl).not.toBeNull();
    detailTitleEl.click();
    await waitNextTick(30);

    expect(onDocLinkClick).toHaveBeenCalledWith(subId);
    expect(workspaceMeta.value?.docMeta?.[subId]?.title).toBe('詳情頁已更新最新標題');
    expect(saveDocSpy).not.toHaveBeenCalled();
    expect(putDocSpy.mock.calls.some((call) => call[0]?.id === subId && call[0]?.title === '母頁過時舊標題')).toBe(false);

    // 3. BlockContextMenu 點擊「開啟任務詳情頁」傳入空標題，不強推母頁舊標題
    const onOpenTodoDetail = vi.fn();
    const menuHost = document.createElement('div');
    document.body.appendChild(menuHost);
    try {
      render(
        h(BlockContextMenu, {
          x: 10,
          y: 10,
          block: parentDoc.blocks[0],
          index: 0,
          onClose: vi.fn(),
          onOpenTodoDetail,
        }),
        menuHost
      );
      await waitNextTick();
      const openItem = menuHost.querySelector('[data-testid="block-context-open-todo-detail"]') as HTMLElement;
      expect(openItem).not.toBeNull();
      openItem.click();
      expect(onOpenTodoDetail).toHaveBeenCalledWith(subId, '');
    } finally {
      render(null, menuHost);
      menuHost.remove();
    }
  });

  // 5. [H-B03] 詳情頁任務下方按 Backspace 防吞噬文字
  it('TC-REG-HB03: 在具詳情頁任務下方段落行首按 Backspace 不會吞噬文字進入上方任務 content', async () => {
    const doc = createMockDocument({
      id: 'doc-hb03',
      workspaceId: 'ws-reg',
      title: 'Backspace 防吞測試',
      blocks: [
        createMockBlock({
          id: 'todo-with-sub',
          type: 'todo',
          content: '詳情任務',
          meta: { checked: false, subDocId: 'sub-999', cardTitle: '詳情任務' },
        }),
        createMockBlock({
          id: 'para-below',
          type: 'paragraph',
          content: '不可被吞噬的重要文字',
        }),
      ],
    });
    currentDoc.value = doc;

    render(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(async () => createMockDocument()),
      }),
      host
    );
    await waitNextTick();

    const rows = host.querySelectorAll('.nraft-block-row');
    expect(rows.length).toBe(2);
    const paraEditable = rows[1].querySelector('[contenteditable="true"]') as HTMLElement;
    expect(paraEditable).not.toBeNull();
    paraEditable.focus();

    // 將游標置於段落開頭 (offset = 0)
    const textNode = paraEditable.firstChild!;
    const sel = window.getSelection()!;
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);

    paraEditable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
    await waitNextTick();

    // 段落與其文字必須完整保留，上方詳情頁任務的 content 未遭竄改
    expect(currentDoc.value?.blocks.length).toBe(2);
    expect(currentDoc.value?.blocks[0].content).toBe('詳情任務');
    expect(currentDoc.value?.blocks[1].content).toBe('不可被吞噬的重要文字');
  });

  // 6. [H-B04] 切換文件／unmount／beforeunload／visibilitychange 時 Flush 500ms 防抖存檔
  it('TC-REG-HB04: 500ms 防抖期間切文件、unmount 或頁面隱藏時立刻 Flush 存檔，不遺失最後編輯', async () => {
    const onSave = vi.fn();
    const doc1 = createMockDocument({
      id: 'doc-flush-1',
      workspaceId: 'ws-reg',
      title: '文件一',
      blocks: [createMockBlock({ id: 'b1', type: 'paragraph', content: '初始內容' })],
    });
    const doc2 = createMockDocument({
      id: 'doc-flush-2',
      workspaceId: 'ws-reg',
      title: '文件二',
      blocks: [createMockBlock({ id: 'b2', type: 'paragraph', content: '第二份文件' })],
    });
    currentDoc.value = doc1;

    render(
      h(BlockEditor, {
        document: doc1,
        allDocs: [doc1, doc2],
        backlinks: [],
        onSave,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(async () => createMockDocument()),
      }),
      host
    );
    await waitNextTick();

    // 情境 A：編輯 doc1 後立刻（< 500ms）切換到 doc2 -> 立即 flush doc1
    const editable1 = host.querySelector('[contenteditable="true"]') as HTMLElement;
    editable1.innerText = '最後 50ms 搶救文字';
    editable1.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    expect(onSave).not.toHaveBeenCalled();

    currentDoc.value = doc2;
    render(
      h(BlockEditor, {
        document: doc2,
        allDocs: [doc1, doc2],
        backlinks: [],
        onSave,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(async () => createMockDocument()),
      }),
      host
    );
    await waitNextTick();

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0].id).toBe('doc-flush-1');
    expect(onSave.mock.calls[0][0].blocks[0].content).toBe('最後 50ms 搶救文字');

    // 情境 B：編輯 doc2 後立刻 unmount（模擬 Cmd + ← 離開編輯器）-> 立即 flush doc2
    onSave.mockClear();
    const editable2 = host.querySelector('[contenteditable="true"]') as HTMLElement;
    editable2.innerText = 'unmount 前編輯';
    editable2.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    expect(onSave).not.toHaveBeenCalled();

    render(null, host);
    await waitNextTick();

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0].id).toBe('doc-flush-2');
    expect(onSave.mock.calls[0][0].blocks[0].content).toBe('unmount 前編輯');

    // 情境 C：beforeunload 立即 flush 且不重複送出
    onSave.mockClear();
    render(
      h(BlockEditor, {
        document: doc2,
        allDocs: [doc2],
        backlinks: [],
        onSave,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(async () => createMockDocument()),
      }),
      host
    );
    await waitNextTick();
    const editable3 = host.querySelector('[contenteditable="true"]') as HTMLElement;
    editable3.innerText = '關閉分頁前文字';
    editable3.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    window.dispatchEvent(new Event('beforeunload'));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0].blocks[0].content).toBe('關閉分頁前文字');
    // unmount 不應重複 flush 同一筆已清空的待存檔
    render(null, host);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  // 7. [H-B05] & [M-15] & [M-16] OutlineSidebar 循環防崩潰、麵包屑、快取優先與未登入唯讀
  it('TC-REG-HB05-M15-M16: OutlineSidebar 防循環參照崩潰、優先讀取最新全域快取、統一走 onSelectDoc 維護麵包屑與未登入任務唯讀', async () => {
    // 建構 A <-> B 互指循環
    const docA = createMockDocument({
      id: 'doc-cycle-A',
      title: '循環文件 A',
      updatedAt: 100,
      blocks: [
        createMockBlock({
          id: 'blk-to-b',
          type: 'card',
          content: '指向 B',
          meta: { subDocId: 'doc-cycle-B', cardTitle: '指向 B' },
        }),
        createMockBlock({
          id: 'blk-todo-1',
          type: 'todo',
          content: '訪客不可勾選的任務',
          meta: { checked: false },
        }),
      ],
    });
    const docB = createMockDocument({
      id: 'doc-cycle-B',
      title: '最新全域 B 標題',
      updatedAt: 999,
      blocks: [
        createMockBlock({ id: 'b-h1', type: 'heading', content: 'B 內部標題', meta: { level: 1 } }),
        createMockBlock({
          id: 'blk-back-to-a',
          type: 'card',
          content: '指回 A',
          meta: { subDocId: 'doc-cycle-A', cardTitle: '指回 A' },
        }),
      ],
    });
    upsertSharedDoc(docA);
    upsertSharedDoc(docB);

    const onSelectDoc = vi.fn();
    const onToggleTodo = vi.fn();
    window.history.replaceState(null, '', '/#doc=doc-cycle-A');

    render(
      h(OutlineSidebar, {
        document: docA,
        onJumpToBlock: vi.fn(),
        onSelectDoc,
        onToggleTodo,
        renderBackdrop: false,
      }),
      host
    );
    await waitNextTick();

    // 展開指向 B 的卡片 -> 看到 B 內部標題與指回 A 的卡片，但指回 A 不再出現展開箭頭也不會無限遞迴
    const chevronBtn = host.querySelector('.nraft-outline-chevron-btn') as HTMLButtonElement;
    expect(chevronBtn).not.toBeNull();
    chevronBtn.click();
    await waitNextTick();

    expect(host.textContent).toContain('最新全域 B 標題');
    expect(host.textContent).toContain('B 內部標題');
    // 指回 A 的項目不該有展開箭頭（循環參照已阻斷）
    const backToAItem = host.querySelector('[data-outline-id="blk-back-to-a"]');
    expect(backToAItem).not.toBeNull();
    expect(backToAItem?.querySelector('.nraft-outline-chevron-btn')).toBeNull();

    // 點擊子頁標題：不應直接竄改 window.location.hash，應交由 onSelectDoc 並維護麵包屑
    const subHeading = host.querySelector('[data-outline-id="b-h1"]') as HTMLElement;
    expect(subHeading).not.toBeNull();
    subHeading.click();
    await waitNextTick();

    expect(window.location.hash).toBe('#doc=doc-cycle-A');
    expect(onSelectDoc).toHaveBeenCalledWith('doc-cycle-B');
    expect(docBreadcrumbs.value.some((c) => c.id === 'doc-cycle-A')).toBe(true);

    // 測試分享視圖下未登入訪客（token = ''）即使 currentDocRole 為 owner，任務仍為唯讀
    token.value = '';
    currentDocRole.value = 'owner';
    outlineActiveTab.value = 'todo';
    render(
      h(OutlineSidebar, {
        document: docA,
        onJumpToBlock: vi.fn(),
        onSelectDoc,
        onToggleTodo,
        isSharedView: true,
        renderBackdrop: false,
      }),
      host
    );
    await waitNextTick();

    const todoCheckbox = host.querySelector('.task-round-checkbox') as HTMLElement | null;
    expect(todoCheckbox).not.toBeNull();
    todoCheckbox!.click();
    await waitNextTick();
    expect(onToggleTodo).not.toHaveBeenCalled();
  });

  // 8. [H-B06] & [M-21] TableBlockItem 表頭 Backspace 防刪表與拖曳監聽清理
  it('TC-REG-HB06-M21: TableBlockItem 表頭按 Backspace 不刪表，欄寬拖曳 unmount 自動釋放監聽且正常放開正確送出最新欄寬', async () => {
    const onUpdate = vi.fn();
    const onDeleteBlock = vi.fn();
    const tableBlock = createMockBlock({
      id: 'tbl-reg-1',
      type: 'table',
      meta: {
        tableHeaders: ['欄位甲', '欄位乙'],
        tableRows: [['1', '2']],
        columnWidths: [140, 140],
      },
    });

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block: tableBlock,
        index: 0,
        onUpdate,
        onDeleteBlock,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    // 1. 在 contentEditable 表頭內按 Backspace / Delete：絕不彈出刪除確認框或刪除表格
    const headerEditable = container.querySelector('.nui-table-th-title') as HTMLElement;
    expect(headerEditable).not.toBeNull();
    headerEditable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
    headerEditable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
    await waitNextTick();

    expect(container.querySelector('.nraft-table-delete-dialog')).toBeNull();
    expect(onDeleteBlock).not.toHaveBeenCalled();

    // 2. 正常拖曳欄寬：mouseup 呼叫一次 onUpdate 並帶入最新 columnWidths
    const resizer = container.querySelector('.nui-table-col-resizer') as HTMLElement;
    expect(resizer).not.toBeNull();
    resizer.dispatchEvent(new MouseEvent('mousedown', { clientX: 100, bubbles: true, cancelable: true }));
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 160 }));
    window.dispatchEvent(new MouseEvent('mouseup'));
    await waitNextTick();

    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate.mock.calls[0][2].columnWidths[0]).toBe(200);

    // 3. 拖曳途中 unmount：後續 mouseup 不再觸發 onUpdate（監聽已清理）
    onUpdate.mockClear();
    resizer.dispatchEvent(new MouseEvent('mousedown', { clientX: 200, bubbles: true, cancelable: true }));
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 250 }));
    unmount();
    unmountFn = null;
    window.dispatchEvent(new MouseEvent('mouseup'));
    await waitNextTick();

    expect(onUpdate).not.toHaveBeenCalled();
  });

  // 9. [M-17] & [M-21] & [Low] 收尾項目全覆蓋
  it('TC-REG-M17-LOW: 返回鈕優先呼叫 onNavigateHierarchyBack、Cmd+X 清理孤兒子頁、Todo 行首退格清 meta、Kanban unmount 解鎖與 CodeBlock 語言同步', async () => {
    // (a) BlockEditor handleBack 優先呼叫 onNavigateHierarchyBack + 多選 Cmd+X 清理孤兒子頁
    const orphanSubId = 'sub-cut-orphan';
    const nowSec = Math.floor(Date.now() / 1000);
    workspaceMeta.value = {
      workspaceId: 'ws-reg',
      name: '回歸測試空間',
      folders: [],
      docMeta: {
        [orphanSubId]: {
          id: orphanSubId,
          folderId: '',
          title: '待剪下子頁',
          isSubDoc: true,
          parentDocId: 'doc-m17',
          createdAt: nowSec,
          updatedAt: nowSec,
        },
      },
      settings: {},
    };
    const onNavigateHierarchyBack = vi.fn();
    const docM17 = createMockDocument({
      id: 'doc-m17',
      workspaceId: 'ws-reg',
      title: '測試返回與剪下',
      blocks: [
        createMockBlock({ id: 'p-a', type: 'paragraph', content: '段落 A' }),
        createMockBlock({
          id: 'c-b',
          type: 'card',
          content: '待剪下子頁',
          meta: { subDocId: orphanSubId, cardTitle: '待剪下子頁' },
        }),
      ],
    });
    currentDoc.value = docM17;

    render(
      h(BlockEditor, {
        document: docM17,
        allDocs: [docM17],
        backlinks: [],
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(async () => createMockDocument()),
        onNavigateHierarchyBack,
      }),
      host
    );
    await waitNextTick();

    const backBtn = host.querySelector('.nui-back-btn') as HTMLButtonElement;
    expect(backBtn).not.toBeNull();
    backBtn.click();
    expect(onNavigateHierarchyBack).toHaveBeenCalledTimes(1);

    // Shift+Click 多選兩個區塊後按 Cmd+X 剪下 -> 應標記孤兒子頁 deletedAt
    const rows = host.querySelectorAll('.nraft-block-row');
    (rows[0] as HTMLElement).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    (rows[0] as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
    (rows[1] as HTMLElement).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, shiftKey: true, button: 0 }));
    await waitNextTick();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', metaKey: true, bubbles: true, cancelable: true }));
    await waitNextTick();
    expect(workspaceMeta.value?.docMeta?.[orphanSubId]?.deletedAt).toBeGreaterThan(0);

    // (b) BlockItem 一般待辦行首按 Backspace 轉回段落時完整清理所有待辦專屬 meta
    const onBlockUpdate = vi.fn();
    const todoBlock = createMockBlock({
      id: 'todo-meta-clean',
      type: 'todo',
      content: '清除中繼欄位測試',
      meta: {
        checked: true,
        canceled: false,
        taskStatus: 'done',
        status: 'done',
        taskScheduledIso: '2026-12-20',
        scheduledIso: '2026-12-20',
        taskSchedule: '2026-12-20',
        schedule: '2026-12-20',
        taskDueIso: '2026-12-25',
        dueIso: '2026-12-25',
        taskDueDate: '2026-12-25',
        dueDate: '2026-12-25',
        taskFlag: true,
        align: 'center',
      },
    });
    render(
      h(BlockItem, {
        block: todoBlock,
        index: 0,
        onUpdate: onBlockUpdate,
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      }),
      host
    );
    await waitNextTick();
    const todoEditable = host.querySelector('[contenteditable="true"]') as HTMLElement;
    expect(todoEditable).not.toBeNull();
    todoEditable.focus();
    const sel = window.getSelection()!;
    const range = document.createRange();
    range.setStart(todoEditable.firstChild!, 0);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    todoEditable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));

    expect(onBlockUpdate).toHaveBeenCalledTimes(1);
    const cleanedMeta = onBlockUpdate.mock.calls[0][2];
    expect(onBlockUpdate.mock.calls[0][3]).toBe('paragraph');
    expect(cleanedMeta).toEqual({ align: 'center' });

    // (c) KanbanBlockItem 拖曳途中 unmount 後，不應封鎖第二個看板的拖放接受
    const board1 = createMockBlock({
      id: 'kanban-board-1',
      type: 'kanban',
      content: '看板一',
      meta: {
        kanbanTitle: '看板一',
        kanbanColumns: [
          { id: 'c1', title: '待辦', color: 'slate', cards: [{ id: 'card-1', title: '任務一', done: false }] },
        ],
      },
    });
    const board2 = createMockBlock({
      id: 'kanban-board-2',
      type: 'kanban',
      content: '看板二',
      meta: {
        kanbanTitle: '看板二',
        kanbanColumns: [
          { id: 'c2-a', title: '欄 A', color: 'slate', cards: [{ id: 'card-2', title: '任務二', done: false }] },
          { id: 'c2-b', title: '欄 B', color: 'blue', cards: [] },
        ],
      },
    });
    const board1Host = document.createElement('div');
    const board2Host = document.createElement('div');
    document.body.appendChild(board1Host);
    document.body.appendChild(board2Host);
    try {
      const onUpdateBoard2 = vi.fn();
      render(
        h(KanbanBlockItem, {
          block: board1,
          index: 0,
          onUpdate: vi.fn(),
          onDeleteBlock: vi.fn(),
        }),
        board1Host
      );
      render(
        h(KanbanBlockItem, {
          block: board2,
          index: 1,
          onUpdate: onUpdateBoard2,
          onDeleteBlock: vi.fn(),
        }),
        board2Host
      );
      await waitNextTick();

      // 在看板一啟動 dragstart 但不觸發 dragend 就直接卸載看板一
      const card1El = board1Host.querySelector('.nui-kanban-card') as HTMLElement;
      expect(card1El).not.toBeNull();
      card1El.dispatchEvent(new Event('dragstart', { bubbles: true }));
      render(null, board1Host);
      await waitNextTick();

      // 此時看板二應能正常接受來自外部 dataTransfer 的同看板 dragover（activeKanbanDragBoardId 已清理）
      const col2B = board2Host.querySelectorAll('.nui-kanban-col')[1] as HTMLElement;
      const dragOverEv = new Event('dragover', { bubbles: true, cancelable: true }) as any;
      dragOverEv.dataTransfer = { types: [KANBAN_DRAG_MIME] };
      col2B.dispatchEvent(dragOverEv);
      expect(dragOverEv.defaultPrevented).toBe(true);
    } finally {
      render(null, board1Host);
      render(null, board2Host);
      board1Host.remove();
      board2Host.remove();
    }

    // (d) CodeBlockItem 外部更新 block.meta.language 時即時同步下拉選單與 badge
    const codeBlockTs = createMockBlock({
      id: 'code-sync-1',
      type: 'code',
      content: 'const x = 1;',
      meta: { language: 'typescript' },
    });
    render(
      h(CodeBlockItem, {
        block: codeBlockTs,
        index: 0,
        onUpdate: vi.fn(),
      }),
      host
    );
    await waitNextTick();
    expect((host.querySelector('.nui-code-lang-select') as HTMLSelectElement).value).toBe('typescript');
    expect(host.querySelector('.badge-lang-name')?.textContent).toBe('TYPESCRIPT');

    render(
      h(CodeBlockItem, {
        block: { ...codeBlockTs, meta: { language: 'python' } },
        index: 0,
        onUpdate: vi.fn(),
      }),
      host
    );
    await waitNextTick();
    expect((host.querySelector('.nui-code-lang-select') as HTMLSelectElement).value).toBe('python');
    expect(host.querySelector('.badge-lang-name')?.textContent).toBe('PYTHON');
  });
});
