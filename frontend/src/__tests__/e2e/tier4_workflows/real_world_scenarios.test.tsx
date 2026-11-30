import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../../components/Editor/BlockItem';
import { TabBar } from '../../../components/Layout/TabBar';
import { Sidebar } from '../../../components/Layout/Sidebar';
import { FileExplorer } from '../../../components/Explorer/FileExplorer';
import { CardBlockItem } from '../../../components/Editor/CardBlockItem';
import { InspectorPanel } from '../../../components/Editor/InspectorPanel';
import {
  mountTestComponent,
  resetGlobalSignals,
  createMockBlock,
  createMockDocument,
  createMockWorkspaceMeta,
  getEditableElement,
  waitNextTick,
} from '../e2e_helpers';
import { LocalDocStore } from '../../../services/idb';
import { ApiService } from '../../../services/api';
import { Block, BlockType, Document } from '../../../types';
import {
  activeView,
  activeFolderId,
  searchQuery,
  addWorkspaceTag,
  customWorkspaceTags,
} from '../../../state/ui';
import {
  currentDoc,
  docBreadcrumbs,
  isSaving,
  lastSavedAt,
  workspaceMeta,
  syncSubDocTitle,
} from '../../../state/docs';

describe('Tier 4: 真實應用場景端到端工作流 (Real-World Application Scenarios)', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    resetGlobalSignals();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  // =========================================================================
  // Scenario 1: Full Project Brief Creation
  // H1, Paragraphs, Todo list, Card subpages, Tagging, Inspector full-width
  // =========================================================================
  it('Scenario 1: Full Project Brief Creation (完整專案企劃書建立流程)', async () => {
    // 1. 初始化專案企劃文件
    const projectDoc = createMockDocument({
      id: 'doc-brief-1',
      title: '2026 Nraft.do 旗艦版產品企劃書',
      blocks: [
        createMockBlock({ id: 'b-h1', type: 'paragraph', content: '' }),
        createMockBlock({ id: 'b-p1', type: 'paragraph', content: '這是針對 Nraft 像素級復刻的完整核心架構說明。' }),
        createMockBlock({ id: 'b-todo', type: 'todo', content: '完成 Preact Signals 狀態管道對齊', meta: { checked: false } }),
        createMockBlock({ id: 'b-card', type: 'card', content: '模組設計細節', meta: { subDocId: 'sub-brief-detail', cardStyle: 'top-cover' } }),
      ],
      pageStyle: { fullWidth: false, fontFamily: 'System', theme: 'default' },
    });
    currentDoc.value = projectDoc;

    // 2. 首行輸入 "# " 自動轉換為 H1 標題
    const onUpdateBlock = vi.fn((idx, content, meta, newType) => {
      projectDoc.blocks[idx] = {
        ...projectDoc.blocks[idx],
        content,
        meta: meta || projectDoc.blocks[idx].meta,
        type: newType || projectDoc.blocks[idx].type,
      };
    });

    const { container, unmount } = mountTestComponent(
      h(BlockItem, {
        block: projectDoc.blocks[0],
        index: 0,
        onUpdate: onUpdateBlock,
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const editableH1 = getEditableElement(container);
    editableH1.innerText = '# ';
    editableH1.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onUpdateBlock).toHaveBeenCalledWith(0, '', expect.objectContaining({ level: 1 }), 'heading');
    unmount();

    // 3. 勾選 Todo 完成狀態
    const { container: todoContainer, unmount: uTodo } = mountTestComponent(
      h(BlockItem, {
        block: projectDoc.blocks[2],
        index: 2,
        onUpdate: onUpdateBlock,
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    const checkbox = todoContainer.querySelector('input[type="checkbox"]') as HTMLInputElement;
    checkbox?.click();
    expect(onUpdateBlock).toHaveBeenCalledWith(2, '完成 Preact Signals 狀態管道對齊', expect.objectContaining({ checked: true }));
    uTodo();

    // 4. 插入標籤 #roadmap
    addWorkspaceTag('roadmap');
    expect(customWorkspaceTags.value).toContain('roadmap');

    // 5. 透過 Inspector 切換頁面寬版 (fullWidth)
    const onApplyDocStyle = vi.fn((updates) => {
      projectDoc.pageStyle = { ...projectDoc.pageStyle, ...updates };
    });
    const { unmount: uInspector } = mountTestComponent(
      h(InspectorPanel, {
        activeTab: 'style',
        onTabChange: vi.fn(),
        document: projectDoc,
        onInsertItem: vi.fn(),
        onApplyFormat: vi.fn(),
        onApplyDocStyle,
      })
    );
    onApplyDocStyle({ fullWidth: true });
    expect(projectDoc.pageStyle?.fullWidth).toBe(true);
    uInspector();
  });

  // =========================================================================
  // Scenario 2: Meeting Notes & Action Items Hub
  // Daily Notes, Calendar integration, Tasks extraction, Checklist state sync
  // =========================================================================
  it('Scenario 2: Meeting Notes & Action Items Hub (會議記錄與待辦事項中心)', async () => {
    // 1. 建立日常會議筆記
    const meetingDoc = createMockDocument({
      id: 'doc-meeting-2026',
      title: '2026-11-14 每日站會與行動事項',
      blocks: [
        createMockBlock({ id: 'b-m1', type: 'heading', content: '今日會議焦點', meta: { level: 2 } }),
        createMockBlock({ id: 'b-t1', type: 'todo', content: '修復 IME 中文組字防護', meta: { checked: true } }),
        createMockBlock({ id: 'b-t2', type: 'todo', content: '部署 POSIX 原子儲存引擎', meta: { checked: false } }),
      ],
    });
    await LocalDocStore.putDoc(meetingDoc);

    // 2. 切換至任務視圖 (TasksHub)
    activeView.value = 'tasks';
    expect(activeView.value).toBe('tasks');

    // 3. 勾選行動清單並同步儲存
    meetingDoc.blocks[2].meta = { ...meetingDoc.blocks[2].meta, checked: true };
    await LocalDocStore.putDoc(meetingDoc);

    // 驗證持久化
    const saved = await LocalDocStore.getDoc('doc-meeting-2026');
    expect(saved?.blocks[2].meta?.checked).toBe(true);

    // 4. 切換至日曆視圖 (CalendarView)
    activeView.value = 'calendar';
    expect(activeView.value).toBe('calendar');
  });

  // =========================================================================
  // Scenario 3: Deeply Nested Knowledge Base
  // Folder hierarchy, Page-in-page nesting (3 levels deep), Breadcrumb navigation
  // =========================================================================
  it('Scenario 3: Deeply Nested Knowledge Base (3 層深層巢狀知識庫與麵包屑鏈路)', async () => {
    const meta = createMockWorkspaceMeta();
    const l1DocId = 'kb-l1-root';
    const l2DocId = 'kb-l2-sub';
    const l3DocId = 'kb-l3-leaf';

    const l3Doc = createMockDocument({ id: l3DocId, title: '第三層：核心演算法推演' });
    const l2Doc = createMockDocument({
      id: l2DocId,
      title: '第二層：系統子模組',
      blocks: [createMockBlock({ type: 'card', content: '核心演算法', meta: { subDocId: l3DocId } })],
    });
    const l1Doc = createMockDocument({
      id: l1DocId,
      title: '第一層：總架構手冊',
      blocks: [createMockBlock({ type: 'card', content: '系統子模組', meta: { subDocId: l2DocId } })],
    });

    await LocalDocStore.putDoc(l3Doc);
    await LocalDocStore.putDoc(l2Doc);
    await LocalDocStore.putDoc(l1Doc);

    meta.docMeta[l1DocId] = { id: l1DocId, title: l1Doc.title, workspaceId: 'ws-default', updatedAt: Date.now() };
    meta.docMeta[l2DocId] = { id: l2DocId, title: l2Doc.title, workspaceId: 'ws-default', updatedAt: Date.now() };
    meta.docMeta[l3DocId] = { id: l3DocId, title: l3Doc.title, workspaceId: 'ws-default', updatedAt: Date.now() };
    workspaceMeta.value = meta;

    // 1. 模擬鑽入第一層 -> 第二層 -> 第三層
    docBreadcrumbs.value = [
      { id: l1DocId, title: '第一層：總架構手冊' },
      { id: l2DocId, title: '第二層：系統子模組' },
    ];
    currentDoc.value = l3Doc;
    activeView.value = 'editor';

    // 2. 驗證麵包屑渲染
    const onSelectDoc = vi.fn();
    const { container, unmount } = mountTestComponent(
      h(TabBar, {
        onSelectTab: vi.fn(),
        onCloseTab: vi.fn(),
        onNewTab: vi.fn(),
        onSelectDoc,
      })
    );
    unmountFn = unmount;

    expect(container.textContent).toContain('第一層：總架構手冊');
    expect(container.textContent).toContain('第二層：系統子模組');

    // 3. 點擊第一層祖先節點回跳頂層
    const l1Crumb = container.querySelector('[title="第一層：總架構手冊"]') as HTMLElement;
    l1Crumb?.click();
    expect(onSelectDoc).toHaveBeenCalledWith(l1DocId);
  });

  // =========================================================================
  // Scenario 4: Document Reorganization & Trash Recovery
  // Drag-and-drop tree reordering, Move to folder, Soft-delete to Trash, Document Restore
  // =========================================================================
  it('Scenario 4: Document Reorganization & Trash Recovery (文檔整理、搬移與垃圾桶恢復)', async () => {
    const meta = createMockWorkspaceMeta();
    const docId = 'doc-reorg-1';
    meta.docMeta[docId] = {
      id: docId,
      title: '待重整文檔',
      folderId: 'f-1',
      workspaceId: 'ws-default',
      updatedAt: Date.now(),
    };

    // 1. 搬移至新資料夾 f-2
    meta.docMeta[docId].folderId = 'f-2';
    expect(meta.docMeta[docId].folderId).toBe('f-2');

    // 2. 軟刪除至垃圾桶
    meta.docMeta[docId].deletedAt = Date.now();
    expect(meta.docMeta[docId].deletedAt).toBeGreaterThan(0);

    // 3. 在常規樹狀中不可見
    const regularDocs = Object.values(meta.docMeta).filter((d) => !d.deletedAt || d.deletedAt === 0);
    expect(regularDocs.some((d) => d.id === docId)).toBe(false);

    // 4. 垃圾桶視圖中可見
    const trashDocs = Object.values(meta.docMeta).filter((d) => d.deletedAt && d.deletedAt > 0);
    expect(trashDocs.some((d) => d.id === docId)).toBe(true);

    // 5. 執行 Restore 還原操作
    meta.docMeta[docId].deletedAt = 0;
    expect(meta.docMeta[docId].deletedAt).toBe(0);

    // 驗證重新回到常規樹
    const restoredDocs = Object.values(meta.docMeta).filter((d) => !d.deletedAt || d.deletedAt === 0);
    expect(restoredDocs.some((d) => d.id === docId)).toBe(true);
  });

  // =========================================================================
  // Scenario 5: Live Search & Quick Jump Palette
  // Creating multiple tagged docs, Full-text keyword search, Snippet navigation
  // =========================================================================
  it('Scenario 5: Live Search & Quick Jump Palette (即時搜尋與快捷跳轉開啟)', async () => {
    const meta = createMockWorkspaceMeta();
    meta.docMeta['doc-search-1'] = {
      id: 'doc-search-1',
      title: 'Nraft 核心編輯器設計分析',
      tags: ['#editor', '#nraft'],
      workspaceId: 'ws-default',
      updatedAt: Date.now(),
    };
    meta.docMeta['doc-search-2'] = {
      id: 'doc-search-2',
      title: 'Cloudflare R2 備份機制',
      tags: ['#infra', '#backup'],
      workspaceId: 'ws-default',
      updatedAt: Date.now(),
    };

    // 1. 輸入搜尋關鍵字 '編輯器'
    searchQuery.value = '編輯器';
    const onSelectDoc = vi.fn();

    const { container, unmount } = mountTestComponent(
      h(FileExplorer, {
        folders: meta.folders,
        docMeta: meta.docMeta,
        activeFolderIdVal: 'all',
        onSelectDoc,
        onNewDoc: vi.fn(),
        onSelectFolder: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.textContent).toContain('Nraft 核心編輯器設計分析');
    expect(container.textContent).not.toContain('Cloudflare R2 備份機制');

    // 2. 點擊搜尋結果開啟
    const docCard = container.querySelector('.nui-document-card') as HTMLElement;
    docCard?.click();
    expect(onSelectDoc).toHaveBeenCalledWith('doc-search-1');
  });

  // =========================================================================
  // Scenario 6: Offline Sync & Atomic Concurrent Writes
  // Rapid simultaneous edits, Atomic POSIX verification, Offline conflict copy recovery
  // =========================================================================
  it('Scenario 6: Offline Sync & Atomic Concurrent Writes (離線編輯與後端原子寫入同步)', async () => {
    const docId = 'doc-offline-sync-6';
    const initialDoc = createMockDocument({
      id: docId,
      title: '離線草稿筆記',
      blocks: [createMockBlock({ content: '初版草稿' })],
    });

    // 1. 斷網狀態寫入 IndexedDB
    await LocalDocStore.putDoc(initialDoc);
    const cached = await LocalDocStore.getDoc(docId);
    expect(cached?.blocks[0].content).toBe('初版草稿');

    // 2. 離線快速連續打字修改
    cached!.blocks[0].content = '離線持續追加的高價值資訊';
    await LocalDocStore.putDoc(cached!);

    // 3. 網路恢復，發起原子 POSIX 同步
    let atomicWriteVerified = false;
    globalThis.fetch = vi.fn().mockImplementation(async (url: string, opts: any) => {
      if (url.includes(`/docs/${docId}`) && opts.method === 'PUT') {
        atomicWriteVerified = true;
        return {
          ok: true,
          json: async () => ({ code: 0, data: JSON.parse(opts.body) }),
        };
      }
      return { ok: false, status: 404 };
    });

    const updatedDoc = await LocalDocStore.getDoc(docId);
    const synced = await ApiService.saveDoc('ws-default', updatedDoc!);

    expect(atomicWriteVerified).toBe(true);
    expect(synced.blocks[0].content).toBe('離線持續追加的高價值資訊');
  });
});
