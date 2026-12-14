import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import fs from 'node:fs';
import path from 'node:path';
import { InspectorPanel } from '../../src/components/Editor/InspectorPanel';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { KanbanBlockItem } from '../../src/components/Editor/KanbanBlockItem';
import { TableBlockItem } from '../../src/components/Editor/TableBlockItem';
import { KnowledgeGraph, truncateGraphLabel } from '../../src/components/Graph/KnowledgeGraph';
import { MindMap } from '../../src/components/Mindmap/MindMap';
import { TasksHub } from '../../src/components/Tasks/TasksHub';
import {
  createKanbanBlock,
  createKanbanFromTable,
  KANBAN_DRAG_MIME,
} from '../../src/utils/kanbanHelper';
import { extractDocTextForAI } from '../../src/utils/docFilter';
import { formatDocumentAsMarkdown, formatBlocksForClipboard } from '../../src/utils/inlineMarkdown';
import { buildDocumentSvg, formatDocumentAsWordHtml } from '../../src/utils/docExport';
import { summarizeBlockForText } from '../../src/utils/cardDocHelper';
import { activeTaskInboxDocId, isSharedDocView, toastMessage } from '../../src/state/ui';
import { breakpoint, viewportWidth } from '../../src/state/responsive';
import { workspaceMeta, currentDocRole } from '../../src/state/docs';
import { token } from '../../src/state/auth';
import { LocalDocStore } from '../../src/services/idb';
import { ApiService } from '../../src/services/api';
import { createMockBlock, createMockDocument, mountComponent, waitNextTick } from '../test_helpers';
import type { Block, Document } from '../../src/types';

describe('三項綜合修復回歸測試：Kanban 看板區塊、視覺化滿版與過濾、任務詳細頁去雙重頂欄', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    token.value = 'test-token';
    currentDocRole.value = 'owner';
    isSharedDocView.value = false;
    activeTaskInboxDocId.value = null;
    toastMessage.value = null;
    workspaceMeta.value = null;
    breakpoint.value = 'desktop';
    viewportWidth.value = 1280;
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    breakpoint.value = 'desktop';
    viewportWidth.value = window.innerWidth;
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 問題一：文件編輯器 Kanban 看板區塊 + Inspector + Table 轉換 + AI / 匯出
  // =========================================================================
  it('問題一-1: InspectorPanel「插入 > 集合 > Kanban」點擊呼叫 onInsertItem("kanban") 而非 "todo"', async () => {
    const onInsertItem = vi.fn();
    const doc = createMockDocument();
    const { container, unmount } = mountComponent(
      h(InspectorPanel, {
        activeTab: 'insert',
        onTabChange: vi.fn(),
        document: doc,
        onInsertItem,
        onApplyFormat: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const kanbanRow = container.querySelector('[data-insert-type="kanban"]') as HTMLElement | null;
    expect(kanbanRow).not.toBeNull();
    expect(kanbanRow?.textContent).toContain('Kanban');
    kanbanRow!.click();

    expect(onInsertItem).toHaveBeenCalledTimes(1);
    expect(onInsertItem).toHaveBeenCalledWith('kanban');
    expect(onInsertItem).not.toHaveBeenCalledWith('todo');
  });

  it('問題一-2: KanbanBlockItem 支援新增欄位、新增/編輯卡片、跨欄拖放、鍵盤與按鈕移卡及唯讀保護', async () => {
    let latestBlock: Block = createKanbanBlock({ title: '研發迭代看板' });
    const onUpdate = vi.fn((_idx: number, content: string, meta?: any) => {
      latestBlock = { ...latestBlock, content, meta };
    });
    const onDeleteBlock = vi.fn();

    const { container, unmount } = mountComponent(
      h(KanbanBlockItem, {
        block: latestBlock,
        index: 0,
        onUpdate,
        onDeleteBlock,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    // 預設應渲染 3 欄：待辦、進行中、已完成
    const initialCols = container.querySelectorAll('.nui-kanban-col');
    expect(initialCols.length).toBe(3);
    const colTitleInputs = Array.from(container.querySelectorAll('.nui-kanban-col__title-input')) as HTMLInputElement[];
    expect(colTitleInputs.map((el) => el.value)).toEqual(['待辦', '進行中', '已完成']);

    // 1. 新增欄位
    const addColBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('新增欄位')
    ) as HTMLButtonElement;
    expect(addColBtn).toBeTruthy();
    addColBtn.click();
    await waitNextTick();
    expect(container.querySelectorAll('.nui-kanban-col').length).toBe(4);
    expect(latestBlock.meta?.kanbanColumns?.length).toBe(4);

    // 2. 在第一欄新增一張卡片
    const firstColAddBtn = container.querySelector('.nui-kanban-col .nui-kanban-col__add-card-btn') as HTMLButtonElement;
    firstColAddBtn.click();
    await waitNextTick();
    const cardInput = container.querySelector('.nui-kanban-add-form__input') as HTMLInputElement;
    cardInput.value = '撰寫整合測試';
    cardInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    const confirmAddBtn = container.querySelector('.nui-kanban-btn-primary') as HTMLButtonElement;
    confirmAddBtn.click();
    await waitNextTick();

    expect(latestBlock.meta?.kanbanColumns?.[0].cards.some((c) => c.title === '撰寫整合測試')).toBe(true);

    // 3. 透過「→ 移至右欄」按鈕把第一張卡片移到「進行中」欄
    const firstCardMoveRight = container.querySelector(
      '.nui-kanban-col:first-child .nui-kanban-card button[aria-label="移至右欄"]'
    ) as HTMLButtonElement;
    const movedCardTitle = latestBlock.meta!.kanbanColumns![0].cards[0].title;
    firstCardMoveRight.click();
    await waitNextTick();
    expect(latestBlock.meta?.kanbanColumns?.[1].cards.some((c) => c.title === movedCardTitle)).toBe(true);

    // 4. 透過 HTML5 Drag & Drop 將卡片從第 2 欄拖放到第 3 欄
    const col2 = latestBlock.meta!.kanbanColumns![1];
    const col3 = latestBlock.meta!.kanbanColumns![2];
    const dragCardId = col2.cards[0].id;
    const dragCardEl = container.querySelector(`[data-kanban-card-id="${dragCardId}"]`) as HTMLElement;
    const targetColEl = container.querySelector(`[data-kanban-col-id="${col3.id}"]`) as HTMLElement;
    const store = new Map<string, string>();
    const mockDataTransfer = {
      setData: (k: string, v: string) => store.set(k, v),
      getData: (k: string) => store.get(k) || '',
      types: [KANBAN_DRAG_MIME],
      effectAllowed: 'move',
      dropEffect: 'move',
    };
    const dragStartEv = new Event('dragstart', { bubbles: true, cancelable: true }) as any;
    dragStartEv.dataTransfer = mockDataTransfer;
    dragCardEl.dispatchEvent(dragStartEv);
    const dragOverEv = new Event('dragover', { bubbles: true, cancelable: true }) as any;
    dragOverEv.dataTransfer = mockDataTransfer;
    targetColEl.dispatchEvent(dragOverEv);
    const dropEv = new Event('drop', { bubbles: true, cancelable: true }) as any;
    dropEv.dataTransfer = mockDataTransfer;
    targetColEl.dispatchEvent(dropEv);
    await waitNextTick();

    expect(latestBlock.meta?.kanbanColumns?.[2].cards.some((c) => c.id === dragCardId)).toBe(true);

    // 5. 唯讀模式不得渲染編輯與新增按鈕
    unmount();
    const roMount = mountComponent(
      h(KanbanBlockItem, {
        block: latestBlock,
        index: 0,
        readOnly: true,
        onUpdate: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = roMount.unmount;
    await waitNextTick();
    expect(roMount.container.querySelector('.nui-kanban-col__add-card-btn')).toBeNull();
    expect(roMount.container.querySelector('.nui-kanban-card__toolbar')).toBeNull();
  });

  it('問題一-3: TableBlockItem「新增 Kanban 檢視」依表格狀態欄智慧轉換並插入真實看板', async () => {
    const tableBlock = createMockBlock({
      id: 'tbl-kanban',
      type: 'table',
      meta: {
        tableHeaders: ['功能', '負責人', '狀態'],
        tableRows: [
          ['修復看板', 'Alice', '進行中'],
          ['修復圖譜', 'Bob', '已完成'],
        ],
      },
    });
    const onInsertKanbanBlockBelow = vi.fn();
    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block: tableBlock,
        index: 2,
        onUpdate: vi.fn(),
        onDeleteBlock: vi.fn(),
        onInsertKanbanBlockBelow,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const moreBtn = container.querySelector('.nui-table-btn--more') as HTMLButtonElement;
    moreBtn.click();
    await waitNextTick();

    const addKanbanMenuItem = Array.from(container.querySelectorAll('.nraft-table-more-menu__item')).find(
      (btn) => btn.textContent?.includes('新增 Kanban 檢視')
    ) as HTMLButtonElement;
    expect(addKanbanMenuItem).toBeTruthy();
    addKanbanMenuItem.click();
    await waitNextTick();

    expect(onInsertKanbanBlockBelow).toHaveBeenCalledTimes(1);
    const [calledIdx, createdBlock] = onInsertKanbanBlockBelow.mock.calls[0];
    expect(calledIdx).toBe(2);
    expect(createdBlock.type).toBe('kanban');
    const cols = createdBlock.meta.kanbanColumns;
    expect(cols.map((c: any) => c.title)).toEqual(['進行中', '已完成']);
    expect(cols[0].cards[0].title).toBe('修復看板');
    expect(cols[0].cards[0].description).toContain('負責人：Alice');
    expect(cols[1].cards[0].done).toBe(true);

    // 邊界：空表格也可安全建立預設三欄
    const emptyFallback = createKanbanFromTable([], []);
    expect(emptyFallback.meta?.kanbanColumns?.length).toBe(3);
  });

  it('問題一-4: Kanban 完整支援 AI 上下文提取、Markdown/剪貼簿、Word HTML、SVG 長圖與摘要', () => {
    const kbBlock = createKanbanBlock({
      title: '上線衝刺 <img src=x onerror=alert(1)>',
      columns: [
        {
          id: 'c1',
          title: '待辦',
          color: 'slate',
          cards: [{ id: 'k1', title: '壓測 API', description: '500 RPS', tag: '效能', done: false }],
        },
        {
          id: 'c2',
          title: '已完成',
          color: 'emerald',
          cards: [{ id: 'k2', title: '修復雙重頂欄', done: true }],
        },
      ],
    });
    const doc = createMockDocument({ title: '衝刺報告', blocks: [kbBlock] });

    // AI 上下文
    const aiText = extractDocTextForAI(doc);
    expect(aiText).toContain('[看板] 上線衝刺');
    expect(aiText).toContain('壓測 API');
    expect(aiText).toContain('#效能');
    expect(aiText).toContain('修復雙重頂欄');

    // Markdown & 剪貼簿
    const md = formatDocumentAsMarkdown(doc);
    expect(md).toContain('#### 待辦');
    expect(md).toContain('- [ ] 壓測 API (`效能`) — 500 RPS');
    expect(md).toContain('- [x] 修復雙重頂欄');
    expect(formatBlocksForClipboard([kbBlock])).toContain('#### 已完成');

    // Word HTML（且確保 XSS 已轉義）
    const wordHtml = formatDocumentAsWordHtml(doc);
    expect(wordHtml).toContain('kanban-table');
    expect(wordHtml).toContain('壓測 API');
    expect(wordHtml).not.toContain('<img src=x onerror=alert(1)>');
    expect(wordHtml).toContain('&lt;img src=x onerror=alert(1)&gt;');

    // SVG 長圖
    const { svg } = buildDocumentSvg(doc);
    expect(svg).toContain('壓測 API');
    expect(svg).toContain('修復雙重頂欄');

    // 單行摘要
    expect(summarizeBlockForText(kbBlock)).toContain('2 張卡片');
  });

  // =========================================================================
  // 問題二：知識圖譜 & 心智圖滿版容器、超長標籤截斷、資料夾過濾與縮放控制
  // =========================================================================
  it('問題二-1: KnowledgeGraph 截斷超長英文標題、過濾已刪除/根目錄資料夾且具備縮放控制與完整樣式定義', async () => {
    const longTitle =
      'Document route history, candidate channels, capacity constraints, and cost structures for Route Scenario Simulation later phase';
    expect(truncateGraphLabel(longTitle, 22).endsWith('…')).toBe(true);
    expect(truncateGraphLabel(longTitle, 22).length).toBeLessThan(30);
    expect(truncateGraphLabel('', 22)).toBe('未命名');

    const onNodeClick = vi.fn();
    const { container, unmount } = mountComponent(
      h(KnowledgeGraph, {
        data: {
          nodes: [
            { id: 'doc-1', title: '後台導入AI', folderId: 'folder-np', excerpt: 'AI 導入計畫' },
            { id: 'doc-2', title: longTitle, folderId: 'folder-np' },
          ],
          links: [
            { source: 'doc-1', target: 'doc-2' },
            { source: 'doc-1', target: 'orphan-missing-node' }, // 孤兒邊不得崩潰
          ],
          backlinks: {},
        },
        folders: [
          { id: 'folder-root', name: '根目錄' },
          { id: 'folder-del', name: '垃圾桶資料夾', deletedAt: 1700000000 },
          { id: 'folder-np', name: 'NativePay' },
        ],
        currentDocId: 'doc-1',
        onNodeClick,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    // 確認滿版結構與縮放控制
    expect(container.querySelector('.nraft-visual-container')).not.toBeNull();
    expect(container.querySelector('.nraft-visual-container__toolbar')).not.toBeNull();
    expect(container.querySelector('.nraft-visual-container__canvas')).not.toBeNull();
    expect(container.querySelector('.nraft-visual-container__svg')).not.toBeNull();
    expect(container.querySelector('button[aria-label="放大視圖"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="縮小視圖"]')).not.toBeNull();

    // 下拉選單不得出現「根目錄」與軟刪除資料夾
    const options = Array.from(container.querySelectorAll('.nraft-visual-container__select option')).map(
      (o) => o.textContent || ''
    );
    expect(options.some((t) => t.includes('根目錄'))).toBe(false);
    expect(options.some((t) => t.includes('垃圾桶資料夾'))).toBe(false);
    expect(options.some((t) => t.includes('NativePay (2)'))).toBe(true);

    // SVG 節點文字已截斷，但 <title> 保留完整標題
    const labels = Array.from(container.querySelectorAll('.nraft-graph-node-label')).map(
      (el) => el.textContent || ''
    );
    expect(labels.some((t) => t.endsWith('…'))).toBe(true);
    expect(labels.some((t) => t === longTitle)).toBe(false);

    const titles = Array.from(container.querySelectorAll('.nraft-graph-node title')).map(
      (el) => el.textContent || ''
    );
    expect(titles).toContain(longTitle);

    // 驗證 main.scss 已定義 .nraft-visual-container 與列印規則
    const scssPath = path.resolve(__dirname, '../../src/styles/main.scss');
    const scss = fs.readFileSync(scssPath, 'utf-8');
    expect(scss).toContain('.nraft-visual-container {');
    expect(scss).toContain('&__toolbar {');
    expect(scss).toContain('&__canvas {');
    expect(scss).toContain('&__svg {');
    expect(scss).toContain('.nui-kanban-block {');
  });

  it('問題二-2: MindMap 滿版渲染、處理載入空態、點擊資料夾折疊並點擊筆記開啟編輯', async () => {
    const onDocClick = vi.fn();

    // 1. data=null 時安全顯示載入文案不崩潰
    const loadingMount = mountComponent(h(MindMap, { data: null, onDocClick }));
    unmountFn = loadingMount.unmount;
    await waitNextTick();
    expect(loadingMount.container.textContent).toContain('載入心智圖資料中');
    loadingMount.unmount();

    // 2. 完整層級資料
    const { container, unmount } = mountComponent(
      h(MindMap, {
        data: {
          id: '',
          name: '自己的房間',
          type: 'folder',
          children: [
            {
              id: 'folder-np',
              name: 'NativePay',
              type: 'folder',
              children: [
                { id: 'doc-1', name: '後台導入AI', type: 'doc' },
                { id: 'doc-2', name: '指標變動分析', type: 'doc' },
              ],
            },
          ],
        },
        onDocClick,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    expect(container.querySelector('.nraft-visual-container__svg')?.getAttribute('viewBox')).toBeTruthy();
    const docNodes = container.querySelectorAll('.nraft-mindmap-node--doc');
    expect(docNodes.length).toBe(2);

    // 點擊筆記節點觸發 onDocClick
    docNodes[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onDocClick).toHaveBeenCalledWith('doc-1');

    // 點擊 NativePay 資料夾折疊子節點
    const folderNodes = Array.from(container.querySelectorAll('.nraft-mindmap-node--folder'));
    const nativePayNode = folderNodes.find((n) => n.textContent?.includes('NativePay'));
    expect(nativePayNode).toBeTruthy();
    nativePayNode!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await waitNextTick();
    expect(container.querySelectorAll('.nraft-mindmap-node--doc').length).toBe(0);
    expect(nativePayNode?.textContent).toContain('(+2)');
  });

  // =========================================================================
  // 問題三：任務收件匣詳細頁移除重複頂欄項目並保留返回與檢查器切換
  // =========================================================================
  it('問題三: TasksHub 任務詳細頁子工具列移除假 G 頭像、重複側欄鈕、無效分享鈕與假鈴鐺，保留返回與檢查器開關', async () => {
    const taskDoc: Document = createMockDocument({
      id: 'task-doc-1',
      title: '盤點並整理第一期必要資料：訂單、通道、狀態、時間、金額',
      isTask: true,
      taskCategory: 'inbox',
      taskSchedule: '星期四',
      blocks: [createMockBlock({ id: 'tb-0', type: 'todo', content: '盤點並整理第一期必要資料' })],
    });
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(taskDoc);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);

    const docMetaMap = {
      [taskDoc.id]: {
        id: taskDoc.id,
        title: taskDoc.title,
        isTask: true,
        taskCategory: 'inbox',
        taskSchedule: '星期四',
        updatedAt: Date.now(),
      },
    };
    workspaceMeta.value = {
      workspaceId: 'ws-test',
      name: '測試空間',
      folders: [],
      docMeta: docMetaMap,
    };
    activeTaskInboxDocId.value = taskDoc.id;

    const { container, unmount } = mountComponent(
      h(TasksHub, {
        docMeta: docMetaMap,
        onSelectDoc: vi.fn(),
        onSaveDoc: vi.fn(),
        onNewDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();
    await waitNextTick();

    const topbar = container.querySelector('.task-detail-topbar');
    expect(topbar).not.toBeNull();

    // 已徹底移除的重複與假元件
    expect(topbar!.querySelector('.user-avatar-circle')).toBeNull();
    expect(topbar!.querySelector('.avatar-group')).toBeNull();
    expect(topbar!.querySelector('.topbar-toggle-sidebar-btn')).toBeNull();
    expect(topbar!.querySelector('.topbar-share-btn')).toBeNull();
    expect(topbar!.querySelector('[title="通知"]')).toBeNull();

    // 保留的核心功能：返回按鈕、標題、切換右側檢查器面板
    const backBtn = topbar!.querySelector('.topbar-back-btn') as HTMLButtonElement | null;
    const titleEl = topbar!.querySelector('.topbar-center-title');
    const inspectorToggleBtn = topbar!.querySelector(
      'button[title="切換右側檢查器面板"]'
    ) as HTMLButtonElement | null;

    expect(backBtn).not.toBeNull();
    expect(titleEl?.textContent).toContain('盤點並整理第一期必要資料');
    expect(inspectorToggleBtn).not.toBeNull();

    // 測試切換右側檢查器開關
    expect(container.querySelector('.nraft-nui-inspector-panel')).not.toBeNull();
    inspectorToggleBtn!.click();
    await waitNextTick();
    expect(container.querySelector('.nraft-nui-inspector-panel')).toBeNull();
    inspectorToggleBtn!.click();
    await waitNextTick();
    expect(container.querySelector('.nraft-nui-inspector-panel')).not.toBeNull();

    // 在任務詳細頁右側檢查器點「Kanban」插入真實看板
    const kanbanInsertBtn = container.querySelector('[data-insert-type="kanban"]') as HTMLElement;
    kanbanInsertBtn.click();
    await waitNextTick();
    expect(container.querySelector('.nui-kanban-block')).not.toBeNull();

    // 點擊返回按鈕退回任務中心
    backBtn!.click();
    await waitNextTick();
    expect(container.querySelector('.task-detail-topbar')).toBeNull();
    expect(activeTaskInboxDocId.value).toBeNull();
  });

  it('問題一-5: BlockEditor 端對端透過右側檢查器插入 Kanban 看板、觸發真實持久化且防護誤刪與拖曳指示線外洩', async () => {
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    const onSave = vi.fn();
    const doc = createMockDocument({
      id: 'doc-editor-kb',
      title: '看板端對端驗證',
      blocks: [createMockBlock({ id: 'p1', type: 'paragraph', content: '初始內文' })],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        onSave,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const kanbanRow = container.querySelector('[data-insert-type="kanban"]') as HTMLElement | null;
    expect(kanbanRow).not.toBeNull();
    kanbanRow!.click();
    await waitNextTick();

    // 1. 插入的應該是真實看板區塊，而不是 todo 核取方塊
    expect(container.querySelector('.nui-kanban-block')).not.toBeNull();
    expect(container.querySelectorAll('.nui-kanban-col').length).toBe(3);
    expect(container.querySelectorAll('.nraft-block-item__todo').length).toBe(0);

    // 2. 等待自動儲存防抖，確認確實持久化含 kanban 區塊的 Document
    await new Promise((r) => setTimeout(r, 600));
    expect(onSave).toHaveBeenCalled();
    const savedDoc = onSave.mock.calls[onSave.mock.calls.length - 1][0] as Document;
    expect(savedDoc.blocks.some((b) => b.type === 'kanban' && (b.meta?.kanbanColumns?.length || 0) === 3)).toBe(true);

    // 3. 聚焦看板卡片並按 Backspace / Delete，不得繞過二次確認誤刪整個看板
    const cardEl = container.querySelector('.nui-kanban-card') as HTMLElement;
    expect(cardEl).not.toBeNull();
    cardEl.focus();
    cardEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
    await waitNextTick();
    expect(container.querySelector('.nui-kanban-block')).not.toBeNull();

    // 4. 聚焦卡片內的「刪除卡片」按鈕按 Enter，不得誤開卡片編輯表單
    const delBtn = container.querySelector('.nui-kanban-card button[aria-label="刪除卡片"]') as HTMLButtonElement;
    delBtn.focus();
    delBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await waitNextTick();
    expect(container.querySelector('.nui-kanban-card--editing')).toBeNull();

    // 5. 拖曳看板卡片經過外層段落區塊，外層不得畫出或殘留 .nui-drop-indicator
    const firstParagraphRow = container.querySelector('.nraft-block-row[data-block-index="0"]') as HTMLElement;
    const store = new Map<string, string>();
    const dt = {
      setData: (k: string, v: string) => store.set(k, v),
      getData: (k: string) => store.get(k) || '',
      types: [KANBAN_DRAG_MIME, 'text/plain'],
      effectAllowed: 'move',
      dropEffect: 'move',
    };
    const startEv = new Event('dragstart', { bubbles: true, cancelable: true }) as any;
    startEv.dataTransfer = dt;
    cardEl.dispatchEvent(startEv);
    const overEv = new Event('dragover', { bubbles: true, cancelable: true }) as any;
    overEv.dataTransfer = dt;
    overEv.clientY = 80;
    firstParagraphRow.dispatchEvent(overEv);
    await waitNextTick();
    const endEv = new Event('dragend', { bubbles: true, cancelable: true }) as any;
    endEv.dataTransfer = dt;
    cardEl.dispatchEvent(endEv);
    await waitNextTick();
    expect(container.querySelector('.nui-drop-indicator')).toBeNull();
  });

  it('問題一-6: KanbanBlockItem 允許清空重輸標題、拖曳至欄位底部落地、鍵盤 Alt+方向鍵跨欄移卡與刪除二次確認', async () => {
    let latestBlock: Block = createKanbanBlock({
      title: '專案看板',
      columns: [
        {
          id: 'col-1',
          title: '待辦',
          color: 'slate',
          cards: [
            { id: 'c-first', title: '第一張卡', done: false },
            { id: 'c-second', title: '第二張卡', done: false },
          ],
        },
        { id: 'col-2', title: '進行中', color: 'blue', cards: [] },
      ],
    });
    const onUpdate = vi.fn((_idx: number, content: string, meta?: any) => {
      latestBlock = { ...latestBlock, content, meta };
    });
    const onDeleteBlock = vi.fn();

    const { container, unmount } = mountComponent(
      h(KanbanBlockItem, {
        block: latestBlock,
        index: 0,
        onUpdate,
        onDeleteBlock,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    // 1. 清空看板標題不應被強制彈回「專案看板」
    const titleInput = container.querySelector('.nui-kanban-block__title-input') as HTMLInputElement;
    titleInput.value = '';
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    expect(titleInput.value).toBe('');
    expect(latestBlock.content).toBe('');

    // 2. 先 dragover 第二張卡再 dragover 欄位空白區放開，第一張卡應落地至該欄最末端
    const card1El = container.querySelector('[data-kanban-card-id="c-first"]') as HTMLElement;
    const card2El = container.querySelector('[data-kanban-card-id="c-second"]') as HTMLElement;
    const col1El = container.querySelector('[data-kanban-col-id="col-1"]') as HTMLElement;
    const dragStore = new Map<string, string>();
    const mockDT = {
      setData: (k: string, v: string) => dragStore.set(k, v),
      getData: (k: string) => dragStore.get(k) || '',
      types: [KANBAN_DRAG_MIME],
      effectAllowed: 'move',
      dropEffect: 'move',
    };
    const ev = (type: string) => {
      const e = new Event(type, { bubbles: true, cancelable: true }) as any;
      e.dataTransfer = mockDT;
      return e;
    };
    card1El.dispatchEvent(ev('dragstart'));
    card2El.dispatchEvent(ev('dragover'));
    await waitNextTick();
    // 再滑到欄位底部空白區（清空 dropBeforeCardId）並放下
    col1El.dispatchEvent(ev('dragover'));
    await waitNextTick();
    col1El.dispatchEvent(ev('drop'));
    await waitNextTick();
    expect(latestBlock.meta?.kanbanColumns?.[0].cards.map((c) => c.id)).toEqual(['c-second', 'c-first']);

    // 3. 鍵盤 Alt+ArrowRight 將卡片移至第二欄
    const movedCardEl = container.querySelector('[data-kanban-card-id="c-second"]') as HTMLElement;
    movedCardEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));
    await waitNextTick();
    expect(latestBlock.meta?.kanbanColumns?.[1].cards.some((c) => c.id === 'c-second')).toBe(true);

    // 4. 刪除按鈕彈出二次確認對話框，點確認才真正刪除
    const delBtn = container.querySelector('button[aria-label="刪除此看板"]') as HTMLButtonElement;
    delBtn.click();
    await waitNextTick();
    expect(onDeleteBlock).not.toHaveBeenCalled();
    const confirmDel = container.querySelector('.nraft-table-delete-dialog__confirm') as HTMLButtonElement;
    expect(confirmDel).not.toBeNull();
    confirmDel.click();
    expect(onDeleteBlock).toHaveBeenCalledWith(0);
  });

  it('問題二-3: MindMap 在視窗尺寸變化時保留既有折疊狀態，不重置使用者的展開／收合操作', async () => {
    const { container, unmount } = mountComponent(
      h(MindMap, {
        data: {
          id: '',
          name: '個人空間',
          type: 'folder',
          children: [
            {
              id: 'folder-np',
              name: 'NativePay',
              type: 'folder',
              children: [
                { id: 'doc-1', name: '後台導入AI', type: 'doc' },
                { id: 'doc-2', name: '指標變動分析', type: 'doc' },
              ],
            },
          ],
        },
        onDocClick: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const folderNodes = Array.from(container.querySelectorAll('.nraft-mindmap-node--folder'));
    const nativePayNode = folderNodes.find((n) => n.textContent?.includes('NativePay'));
    expect(nativePayNode).toBeTruthy();
    nativePayNode!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await waitNextTick();
    expect(container.querySelectorAll('.nraft-mindmap-node--doc').length).toBe(0);

    // 觸發多次 window resize，折疊狀態不得被重置
    window.dispatchEvent(new Event('resize'));
    await waitNextTick();
    expect(container.querySelectorAll('.nraft-mindmap-node--doc').length).toBe(0);
    expect(nativePayNode?.textContent).toContain('(+2)');
  });

  it('問題三-2: 手機端任務詳細頁預設收合右側檢查器避免遮擋，且無本地快取時插入 Kanban 仍可完整持久化', async () => {
    breakpoint.value = 'mobile';
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    vi.spyOn(ApiService, 'getDoc').mockRejectedValue(new Error('offline'));
    const onSaveDoc = vi.fn();

    const docMetaMap = {
      'task-mobile-1': {
        id: 'task-mobile-1',
        title: '行動端任務驗證',
        isTask: true,
        taskCategory: 'inbox',
        taskSchedule: '星期四',
        updatedAt: Date.now(),
      },
    };
    workspaceMeta.value = {
      workspaceId: 'ws-mobile',
      name: '行動空間',
      folders: [],
      docMeta: docMetaMap,
    };
    activeTaskInboxDocId.value = 'task-mobile-1';

    const { container, unmount } = mountComponent(
      h(TasksHub, {
        docMeta: docMetaMap,
        onSelectDoc: vi.fn(),
        onSaveDoc,
        onNewDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();
    await waitNextTick();

    // 手機端預設不應展開滿版檢查器遮死畫面
    expect(container.querySelector('.task-detail-topbar')).not.toBeNull();
    expect(container.querySelector('.nraft-nui-inspector-panel')).toBeNull();

    // 點擊切換按鈕展開檢查器 -> 點擊 Kanban -> 自動收合檢查器並呼叫 onSaveDoc 持久化
    const inspectorToggleBtn = container.querySelector('button[title="切換右側檢查器面板"]') as HTMLButtonElement;
    inspectorToggleBtn.click();
    await waitNextTick();
    expect(container.querySelector('.nraft-nui-inspector-panel')).not.toBeNull();

    const kanbanBtn = container.querySelector('[data-insert-type="kanban"]') as HTMLElement;
    kanbanBtn.click();
    await waitNextTick();
    await waitNextTick();

    expect(container.querySelector('.nui-kanban-block')).not.toBeNull();
    expect(container.querySelector('.nraft-nui-inspector-panel')).toBeNull();
    expect(onSaveDoc).toHaveBeenCalled();
    const persisted = onSaveDoc.mock.calls[onSaveDoc.mock.calls.length - 1][0] as Document;
    expect(persisted.id).toBe('task-mobile-1');
    expect(persisted.blocks.some((b) => b.type === 'kanban')).toBe(true);
  });

  it('TC-TASK-BATCH-01: 任務列表支援批量選擇、Shift+點擊多選與批量刪除（含獨立任務刪除與同篇筆記多筆待辦聚合刪除）', async () => {
    activeTaskInboxDocId.value = null;
    const deleteDocSpy = vi.spyOn(ApiService, 'deleteDoc').mockResolvedValue(undefined as any);
    vi.spyOn(LocalDocStore, 'deleteDoc').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);

    let noteDoc: Document = {
      id: 'doc-note-with-todos',
      workspaceId: 'ws-batch',
      folderId: '',
      title: '路由評估筆記',
      createdAt: 1000,
      updatedAt: 2000,
      blocks: [
        { id: 'todo-1', type: 'todo', content: '另行評估路由情境模擬之成功率估計可行性', meta: { checked: false } },
        { id: 'todo-2', type: 'todo', content: '優先評估路由情境模擬之成本可行性', meta: { checked: false } },
        { id: 'p-keep', type: 'paragraph', content: '保留的一般段落' },
      ],
    };

    vi.spyOn(LocalDocStore, 'putDoc').mockImplementation(async (d: Document) => {
      if (d.id === 'doc-note-with-todos') noteDoc = d;
    });
    vi.spyOn(LocalDocStore, 'getDoc').mockImplementation(async (docId: string) => {
      if (docId === 'doc-note-with-todos') return noteDoc;
      return undefined;
    });

    const docMetaMap: Record<string, any> = {
      'task-standalone-1': {
        id: 'task-standalone-1',
        title: '建立統計與比較結果的驗證機制',
        isTask: true,
        taskCategory: 'inbox',
        taskSchedule: '星期四',
        updatedAt: 3000,
      },
      'doc-note-with-todos': {
        id: 'doc-note-with-todos',
        title: '路由評估筆記',
        isTask: false,
        updatedAt: 2000,
      },
    };

    workspaceMeta.value = {
      workspaceId: 'ws-batch',
      name: '批量測試空間',
      folders: [],
      docMeta: docMetaMap,
    };

    const onSaveDoc = vi.fn();
    const { container, unmount } = mountComponent(
      h(TasksHub, {
        docMeta: docMetaMap,
        onSelectDoc: vi.fn(),
        onSaveDoc,
        onNewDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();
    await waitNextTick();

    // 確認初始載入 3 筆任務（1 筆獨立任務 + 2 筆來自同篇筆記的 todo 區塊）
    let rows = Array.from(container.querySelectorAll('.nui-inbox-task-row')) as HTMLElement[];
    expect(rows.length).toBe(3);

    // 1. 點擊收件匣橫列右側的「批量選擇」按鈕
    const toggleBatchBtn = container.querySelector('[data-testid="toggle-batch-select-btn"]') as HTMLButtonElement;
    expect(toggleBatchBtn).not.toBeNull();
    toggleBatchBtn.click();
    await waitNextTick();

    // 確認出現批量勾選框
    const checkboxes = Array.from(container.querySelectorAll('[data-testid="task-batch-checkbox"]')) as HTMLInputElement[];
    expect(checkboxes.length).toBe(3);

    // 2. 點擊第 1 列與 Shift+點擊第 2 列（選取前 2 筆任務）
    rows = Array.from(container.querySelectorAll('.nui-inbox-task-row')) as HTMLElement[];
    rows[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await waitNextTick();
    rows[1].dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    await waitNextTick();

    const batchDeleteBtn = container.querySelector('[data-testid="batch-delete-selected-tasks-btn"]') as HTMLButtonElement;
    expect(batchDeleteBtn).not.toBeNull();
    expect(batchDeleteBtn.textContent).toContain('批量刪除 (2)');

    // 3. 點擊「批量刪除 (2)」，驗證獨立任務與筆記內 todo 均被刪除，且剩下最後 1 筆任務
    batchDeleteBtn.click();
    await waitNextTick();
    await waitNextTick();

    expect(deleteDocSpy).toHaveBeenCalledWith(expect.any(String), 'task-standalone-1');
    expect(onSaveDoc).toHaveBeenCalled();
    rows = Array.from(container.querySelectorAll('.nui-inbox-task-row')) as HTMLElement[];
    expect(rows.length).toBe(1);
    expect(rows[0].textContent).toContain('優先評估路由情境模擬之成本可行性');
  });
});
