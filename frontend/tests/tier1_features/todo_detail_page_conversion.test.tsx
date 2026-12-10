import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { Block, Document } from '../../src/types';
import { TodoBlockItem } from '../../src/components/Editor/TodoBlockItem';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { OutlineSidebar } from '../../src/components/Editor/OutlineSidebar';
import { getTodoSubDocPreview } from '../../src/utils/cardDocHelper';
import { extractSubDocIdsFromBlocks, isSubDocCarrierBlock } from '../../src/utils/docFilter';
import {
  currentDoc,
  currentDocRole,
  docBreadcrumbs,
  resetWorkspaceDocCaches,
  upsertSharedDoc,
  workspaceMeta,
} from '../../src/state/docs';
import { isSharedDocView, outlineActiveTab, toastMessage } from '../../src/state/ui';
import { waitNextTick } from '../test_helpers';

describe('雙態待辦任務（預設待辦 → 轉換為具詳情頁任務）與側欄子任務分組', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    resetWorkspaceDocCaches();
    currentDoc.value = null;
    currentDocRole.value = 'owner';
    docBreadcrumbs.value = [];
    workspaceMeta.value = {
      workspaceId: 'ws-test',
      name: '測試空間',
      folders: [],
      docMeta: {},
      settings: {},
    };
    isSharedDocView.value = false;
    outlineActiveTab.value = 'outline';
    toastMessage.value = null;
  });

  afterEach(() => {
    render(null, container);
    if (container.parentNode) container.parentNode.removeChild(container);
    resetWorkspaceDocCaches();
    vi.restoreAllMocks();
  });

  it('TC-TODO-01: getTodoSubDocPreview 正確萃取多段真實摘要與子待辦圖示狀態', () => {
    const subDoc: Document = {
      id: 'sub-todo-1',
      workspaceId: 'ws-test',
      folderId: '',
      parentDocId: 'doc-parent',
      isSubDoc: true,
      title: '我痕好',
      createdAt: 1,
      updatedAt: 2,
      blocks: [
        { id: 's1', type: 'divider', content: '' },
        { id: 's2', type: 'paragraph', content: '吃屎啦' },
        { id: 's3', type: 'todo', content: '你好', meta: { checked: false } },
        { id: 's4', type: 'paragraph', content: '第三段補充' },
        { id: 's5', type: 'paragraph', content: '第四段不應出現' },
      ],
    };

    const preview = getTodoSubDocPreview(subDoc);
    expect(preview.text).toBe('吃屎啦 · 你好 · 第三段補充');
    expect(preview.hasTodoItem).toBe(true);
    expect(preview.firstTodoChecked).toBe(false);

    const emptyPreview = getTodoSubDocPreview({ ...subDoc, blocks: [{ id: 'e1', type: 'paragraph', content: '   ' }] });
    expect(emptyPreview.text).toBe('');
    expect(emptyPreview.hasTodoItem).toBe(false);

    const fallbackPreview = getTodoSubDocPreview(null, '既有摘要內容');
    expect(fallbackPreview.text).toBe('既有摘要內容');
    expect(fallbackPreview.hasTodoItem).toBe(false);
  });

  it('TC-TODO-02: isSubDocCarrierBlock 與 extractSubDocIdsFromBlocks 正確識別含 subDocId 的 todo', () => {
    const blocks: Block[] = [
      { id: 't1', type: 'todo', content: '普通待辦', meta: { checked: false } },
      { id: 't2', type: 'todo', content: '具詳情頁任務', meta: { checked: false, subDocId: 'sub-task-a' } },
      { id: 'p1', type: 'page', content: '一般子頁', meta: { subDocId: 'sub-page-b' } },
      { id: 't3', type: 'todo', content: '自指防呆', meta: { subDocId: 'doc-self' } },
    ];

    expect(isSubDocCarrierBlock(blocks[0])).toBe(false);
    expect(isSubDocCarrierBlock(blocks[1])).toBe(true);
    expect(extractSubDocIdsFromBlocks(blocks, 'doc-self')).toEqual(['sub-task-a', 'sub-page-b']);
  });

  it('TC-TODO-03: 標籤 1（默認待辦）顯示日曆、旗幟、標籤 2 箭頭按鈕，並可透過日期選擇器寫入標準欄位；唯讀態隱藏寫入控制', async () => {
    const onUpdate = vi.fn();
    const onConvert = vi.fn();
    const onOpenContextMenu = vi.fn();
    const block: Block = {
      id: 'todo-1',
      type: 'todo',
      content: '你好麻',
      meta: { checked: false },
    };

    render(
      <TodoBlockItem
        block={block}
        index={0}
        docId="doc-1"
        readOnly={false}
        allowSocial={true}
        isGuest={false}
        attachContentRef={() => {}}
        sharedInlineProps={{}}
        onUpdate={onUpdate}
        onEnter={() => {}}
        onDeleteBlock={() => {}}
        onDrillDown={() => {}}
        onConvertToDetailPage={onConvert}
        onOpenContextMenu={onOpenContextMenu}
        isCommentPopoverOpen={false}
      />,
      container
    );

    const schedBtn = container.querySelector('[data-testid="todo-schedule-btn-todo-1"]') as HTMLButtonElement;
    const dueBtn = container.querySelector('[data-testid="todo-due-btn-todo-1"]') as HTMLButtonElement;
    const convertBtn = container.querySelector('[data-testid="todo-convert-detail-btn-todo-1"]') as HTMLButtonElement;
    const moreBtn = container.querySelector('[data-testid="todo-more-btn-todo-1"]') as HTMLButtonElement;

    expect(schedBtn).toBeTruthy();
    expect(dueBtn).toBeTruthy();
    expect(convertBtn).toBeTruthy();
    expect(moreBtn).toBeTruthy();

    // 開啟排程日 Popover 並選擇 2026-12-29
    schedBtn.click();
    await waitNextTick();
    const dateInput = container.querySelector(
      '[data-testid="todo-date-popover-schedule-todo-1"] input[type="date"]'
    ) as HTMLInputElement;
    expect(dateInput).toBeTruthy();
    dateInput.value = '2026-12-29';
    dateInput.dispatchEvent(new Event('change', { bubbles: true }));
    await waitNextTick();

    expect(onUpdate).toHaveBeenCalledWith(
      0,
      '你好麻',
      expect.objectContaining({
        taskScheduledIso: '2026-12-29',
        scheduledIso: '2026-12-29',
        taskSchedule: '2026-12-29',
        schedule: '2026-12-29',
      })
    );

    // 唯讀模式應隱藏轉換鈕與未設值按鈕，已設日期改為純展示 chip
    const roBlock: Block = {
      id: 'todo-ro',
      type: 'todo',
      content: '唯讀任務',
      meta: { checked: false, taskScheduledIso: '2026-12-29' },
    };
    render(
      <TodoBlockItem
        block={roBlock}
        index={0}
        docId="doc-1"
        readOnly={true}
        allowSocial={true}
        isGuest={true}
        attachContentRef={() => {}}
        sharedInlineProps={{}}
        onUpdate={onUpdate}
        onEnter={() => {}}
        onDeleteBlock={() => {}}
        onDrillDown={() => {}}
        onConvertToDetailPage={onConvert}
        onOpenContextMenu={onOpenContextMenu}
        isCommentPopoverOpen={false}
      />,
      container
    );

    expect(container.querySelector('[data-testid="todo-convert-detail-btn-todo-ro"]')).toBeNull();
    expect(container.querySelector('[data-testid="todo-due-btn-todo-ro"]')).toBeNull();
    expect(container.querySelector('[data-testid="todo-more-btn-todo-ro"]')).toBeNull();
    expect(container.querySelector('[data-testid="todo-schedule-chip-todo-ro"]')?.textContent).toContain('12月29日');
  });

  it('TC-TODO-04: 標籤 3（具詳情頁任務）完整顯示真實標題、摘要預覽、日期、表情與評論，且勾選不誤觸下鑽', async () => {
    const onUpdate = vi.fn();
    const onDrillDown = vi.fn();
    const subDoc: Document = {
      id: 'sub-detail-1',
      workspaceId: 'ws-test',
      folderId: '',
      parentDocId: 'doc-parent',
      isSubDoc: true,
      title: '我痕好（最新標題）',
      createdAt: 100,
      updatedAt: 200,
      blocks: [
        { id: 'c1', type: 'paragraph', content: '吃屎啦' },
        { id: 'c2', type: 'todo', content: '你好', meta: { checked: false } },
      ],
    };
    upsertSharedDoc(subDoc);

    const block: Block = {
      id: 'todo-detail-1',
      type: 'todo',
      content: '我痕好',
      meta: {
        checked: false,
        subDocId: 'sub-detail-1',
        cardTitle: '我痕好',
        taskScheduledIso: '2026-12-29',
        taskDueIso: '2026-12-22',
        reactions: ['😄'],
        comments: [
          {
            id: 'cmt-1',
            quote: '',
            content: '進度確認',
            author: 'Rebecca',
            createdAt: Date.now() - 10_000,
          },
        ],
      },
    };

    render(
      <TodoBlockItem
        block={block}
        index={1}
        docId="doc-parent"
        readOnly={false}
        allowSocial={true}
        isGuest={false}
        attachContentRef={() => {}}
        sharedInlineProps={{}}
        onUpdate={onUpdate}
        onEnter={() => {}}
        onDeleteBlock={() => {}}
        onDrillDown={onDrillDown}
        onConvertToDetailPage={vi.fn()}
        isCommentPopoverOpen={false}
      />,
      container
    );

    await waitNextTick();

    expect(container.querySelector('[data-testid="todo-detail-block-todo-detail-1"]')).toBeTruthy();
    // 轉換後不應再顯示 → 轉換按鈕
    expect(container.querySelector('[data-testid="todo-convert-detail-btn-todo-detail-1"]')).toBeNull();
    // 即時採用子文檔最新標題
    expect(container.querySelector('[data-testid="todo-detail-title-todo-detail-1"]')?.textContent).toBe('我痕好（最新標題）');
    // 第 2 行詳情預覽含待辦小圖示與「吃屎啦 · 你好」
    const previewEl = container.querySelector('[data-testid="todo-detail-preview-todo-detail-1"]')!;
    expect(previewEl.textContent).toContain('吃屎啦 · 你好');
    expect(previewEl.querySelector('.nraft-todo__preview-icon')).toBeTruthy();
    // 第 3 行同時包含排程日、截止日、表情回應與評論數
    expect(container.querySelector('[data-testid="todo-schedule-btn-todo-detail-1"]')?.textContent).toContain('12月29日');
    expect(container.querySelector('[data-testid="todo-due-btn-todo-detail-1"]')?.textContent).toContain('12月22日');
    expect(container.querySelector('[data-testid="block-reaction-pill-todo-detail-1-😄"]')?.textContent).toContain('1');
    expect(container.querySelector('[data-testid="block-comment-summary-btn-todo-detail-1"]')?.textContent).toContain('1 則評論');

    // 點擊勾選框不應觸發下鑽
    const checkbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onUpdate).toHaveBeenCalledWith(
      1,
      '我痕好',
      expect.objectContaining({ checked: true, taskStatus: 'done', status: 'done' })
    );
    expect(onDrillDown).not.toHaveBeenCalled();

    // 點擊標題觸發下鑽進入詳情頁
    (container.querySelector('[data-testid="todo-detail-title-todo-detail-1"]') as HTMLElement).click();
    expect(onDrillDown).toHaveBeenCalledWith('sub-detail-1', '我痕好（最新標題）');
  });

  it('TC-TODO-05: 在 BlockEditor 點擊標籤 2 箭頭可建立真實子文檔、防連點重入並持久化；失敗時不假成功', async () => {
    let resolveCreate!: (doc: Document) => void;
    const onQuickCreateDoc = vi.fn(
      () =>
        new Promise<Document>((resolve) => {
          resolveCreate = resolve;
        })
    );
    const onSave = vi.fn();
    const parentDoc: Document = {
      id: 'doc-parent',
      workspaceId: 'ws-test',
      folderId: '',
      title: '無標題頁面',
      createdAt: 1,
      updatedAt: 1,
      blocks: [
        {
          id: 'blk-t1',
          type: 'todo',
          content: '你好麻',
          meta: { checked: false, taskScheduledIso: '2026-12-29', reactions: ['😄'] },
        },
      ],
    };
    currentDoc.value = parentDoc;

    render(
      <BlockEditor
        document={parentDoc}
        onSave={onSave}
        onDocLinkClick={vi.fn()}
        onQuickCreateDoc={onQuickCreateDoc}
      />,
      container
    );
    await waitNextTick();

    const convertBtn = container.querySelector('[data-testid="todo-convert-detail-btn-blk-t1"]') as HTMLButtonElement;
    expect(convertBtn).toBeTruthy();

    // 連續快速點擊兩次，只應發起一次 onQuickCreateDoc
    convertBtn.click();
    convertBtn.click();
    expect(onQuickCreateDoc).toHaveBeenCalledTimes(1);
    expect(onQuickCreateDoc).toHaveBeenCalledWith('你好麻', '', 'doc-parent', true);

    resolveCreate({
      id: 'doc-sub-created',
      workspaceId: 'ws-test',
      folderId: '',
      parentDocId: 'doc-parent',
      isSubDoc: true,
      title: '你好麻',
      createdAt: 10,
      updatedAt: 10,
      blocks: [],
    });
    await waitNextTick();
    await waitNextTick();

    // 已原位切換為標籤 3、標題不得因 contentEditable DOM 複用而重複（例如「你好麻你好麻」），並立即觸發 onSave 保留原有 meta
    expect(container.querySelector('[data-testid="todo-detail-block-blk-t1"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="todo-detail-title-blk-t1"]')?.textContent).toBe('你好麻');
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'doc-parent',
        blocks: [
          expect.objectContaining({
            id: 'blk-t1',
            type: 'todo',
            meta: expect.objectContaining({
              subDocId: 'doc-sub-created',
              taskScheduledIso: '2026-12-29',
              reactions: ['😄'],
            }),
          }),
        ],
      })
    );

    // 測試失敗情境：不寫入 subDocId 且顯示錯誤提示
    render(null, container);
    const failCreate = vi.fn().mockRejectedValue(new Error('伺服器暫時無法建立'));
    const failSave = vi.fn();
    const failDoc: Document = {
      id: 'doc-fail',
      workspaceId: 'ws-test',
      folderId: '',
      title: '測試失敗',
      createdAt: 1,
      updatedAt: 1,
      blocks: [{ id: 'blk-f1', type: 'todo', content: '失敗任務', meta: { checked: false } }],
    };
    currentDoc.value = failDoc;
    render(
      <BlockEditor
        document={failDoc}
        onSave={failSave}
        onDocLinkClick={vi.fn()}
        onQuickCreateDoc={failCreate}
      />,
      container
    );
    await waitNextTick();

    (container.querySelector('[data-testid="todo-convert-detail-btn-blk-f1"]') as HTMLButtonElement).click();
    await waitNextTick();
    await waitNextTick();

    expect(container.querySelector('[data-testid="todo-detail-block-blk-f1"]')).toBeNull();
    expect(container.querySelector('[data-testid="todo-default-block-blk-f1"]')).toBeTruthy();
    expect(toastMessage.value?.text).toContain('伺服器暫時無法建立');
  });

  it('TC-TODO-06: OutlineSidebar「任務」分頁分組列出母頁任務與詳情頁子任務，支援勾選與帶麵包屑跳轉', async () => {
    const onSelectDoc = vi.fn();
    const onToggleTodo = vi.fn();
    const onToggleSubDocTodo = vi.fn();

    const subDoc: Document = {
      id: 'sub-task-99',
      workspaceId: 'ws-test',
      folderId: '',
      parentDocId: 'doc-root',
      isSubDoc: true,
      title: '我痕好',
      createdAt: 1,
      updatedAt: 2,
      blocks: [
        { id: 'child-p', type: 'paragraph', content: '吃屎啦' },
        { id: 'child-t1', type: 'todo', content: '你好', meta: { checked: false } },
      ],
    };
    upsertSharedDoc(subDoc);

    const rootDoc: Document = {
      id: 'doc-root',
      workspaceId: 'ws-test',
      folderId: '',
      title: '無標題頁面',
      createdAt: 1,
      updatedAt: 2,
      blocks: [
        { id: 'root-t1', type: 'todo', content: '你好麻', meta: { checked: false } },
        { id: 'root-t2', type: 'todo', content: '我痕好', meta: { checked: false, subDocId: 'sub-task-99' } },
      ],
    };
    currentDoc.value = rootDoc;
    outlineActiveTab.value = 'todo';

    render(
      <OutlineSidebar
        document={rootDoc}
        onJumpToBlock={vi.fn()}
        onToggleTodo={onToggleTodo}
        onToggleSubDocTodo={onToggleSubDocTodo}
        onSelectDoc={onSelectDoc}
        renderBackdrop={false}
      />,
      container
    );
    await waitNextTick();

    // 母頁分組與子任務分組同時呈現
    expect(container.querySelector('[data-testid="outline-task-group-root"]')?.textContent).toBe('無標題頁面');
    const subGroup = container.querySelector('[data-testid="outline-task-subgroup-sub-task-99"]')!;
    expect(subGroup).toBeTruthy();
    expect(subGroup.textContent).toContain('我痕好');
    expect(subGroup.textContent).toContain('你好');
    // 總任務數為 3（你好麻 + 我痕好 + 你好），上方 Tab badge 與內文計數一致
    expect(container.querySelector('.outline-task-badge')?.textContent).toContain('0 / 3 完成');
    expect(container.querySelector('.nui-tab-badge')?.textContent).toBe('0/3');

    // 點擊子任務勾選框
    const subRow = container.querySelector('[data-testid="outline-subtask-row-sub-task-99-child-t1"]')!;
    (subRow.querySelector('.task-round-checkbox') as HTMLElement).click();
    expect(onToggleSubDocTodo).toHaveBeenCalledWith('sub-task-99', 'child-t1');
    expect(onSelectDoc).not.toHaveBeenCalled();

    // 點擊子任務列跳轉並更新麵包屑
    (subRow as HTMLElement).click();
    expect(onSelectDoc).toHaveBeenCalledWith('sub-task-99');
    expect(docBreadcrumbs.value.some((c) => c.id === 'doc-root')).toBe(true);
  });
});
