import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import '../test_helpers';
import { AIAssistant } from '../../src/components/AI/AIAssistant';
import { WorkspaceSettings } from '../../src/components/Settings/WorkspaceSettings';
import { MobileHomeView } from '../../src/components/Mobile/MobileHomeView';
import { Sidebar } from '../../src/components/Layout/Sidebar';
import { FileExplorer } from '../../src/components/Explorer/FileExplorer';
import { TasksHub } from '../../src/components/Tasks/TasksHub';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import { currentWorkspaceId, token } from '../../src/state/auth';
import {
  currentDoc,
  workspaceMeta,
  sharedDocsCache,
  knownSubDocIds,
  registerKnownSubDocIdsFromDocs,
} from '../../src/state/docs';
import {
  activeView,
  activeFolderId,
  activeTaskInboxDocId,
  sidebarCollapsed,
  showAISidebar,
  settingsTargetMenu,
  saveAiCustomConfig,
} from '../../src/state/ui';
import { breakpoint, viewportWidth } from '../../src/state/responsive';
import {
  extractDocTextForAI,
  getActiveTopLevelDocs,
  isVisibleTrashDoc,
} from '../../src/utils/docFilter';
import { Document, DocSummary } from '../../src/types';

function buildScreenshotLikeWorkspace() {
  const now = Date.now();
  const delTs = Math.floor(now / 1000) - 60;

  // 模擬線上截圖：2 篇頂層文件 + 5 張標記卡片子頁 + 3 篇舊版未標記被引用子頁 + 3 篇垃圾桶 + 2 篇任務 = 15 篇 raw docMeta
  const docMeta: Record<string, DocSummary> = {
    'doc-ai': {
      id: 'doc-ai',
      workspaceId: 'ws-rebecca',
      folderId: 'folder-nativepay',
      title: '後台導入AI',
      updatedAt: now,
    },
    'doc-nlq': {
      id: 'doc-nlq',
      workspaceId: 'ws-rebecca',
      folderId: 'folder-nativepay',
      title: '自然語言查詢',
      updatedAt: now - 1000,
    },
    'sub-card-1': {
      id: 'sub-card-1',
      workspaceId: 'ws-rebecca',
      folderId: 'folder-nativepay',
      title: '異常告警卡片',
      isSubDoc: true,
      parentDocId: 'doc-ai',
      updatedAt: now - 2000,
    },
    'sub-card-nested': {
      id: 'sub-card-nested',
      workspaceId: 'ws-rebecca',
      folderId: 'folder-nativepay',
      title: '二層規格子頁',
      isSubDoc: true,
      parentDocId: 'sub-card-1',
      updatedAt: now - 2500,
    },
    'sub-card-remote': {
      id: 'sub-card-remote',
      workspaceId: 'ws-rebecca',
      folderId: 'folder-nativepay',
      title: '遠端補抓卡片',
      isSubDoc: true,
      parentDocId: 'doc-ai',
      updatedAt: now - 2600,
    },
    'sub-card-deleted': {
      id: 'sub-card-deleted',
      workspaceId: 'ws-rebecca',
      folderId: 'folder-nativepay',
      title: '已刪卡片機密',
      isSubDoc: true,
      parentDocId: 'doc-ai',
      deletedAt: delTs,
      updatedAt: now - 2700,
    },
    'sub-card-empty': {
      id: 'sub-card-empty',
      workspaceId: 'ws-rebecca',
      folderId: 'folder-nativepay',
      title: '空卡片',
      isSubDoc: true,
      parentDocId: 'doc-ai',
      updatedAt: now - 2800,
    },
    // 3 篇舊資料未標記 isSubDoc/parentDocId，但實際被母文件 subDocId 引用
    'sub-legacy-1': {
      id: 'sub-legacy-1',
      workspaceId: 'ws-rebecca',
      folderId: 'folder-nativepay',
      title: '舊版未標記卡片1',
      updatedAt: now - 3000,
    },
    'sub-legacy-2': {
      id: 'sub-legacy-2',
      workspaceId: 'ws-rebecca',
      folderId: 'folder-nativepay',
      title: '舊版未標記卡片2',
      updatedAt: now - 3100,
    },
    'sub-legacy-3': {
      id: 'sub-legacy-3',
      workspaceId: 'ws-rebecca',
      folderId: 'folder-nativepay',
      title: '舊版未標記卡片3',
      updatedAt: now - 3200,
    },
    // 3 篇垃圾桶文件
    'trash-1': {
      id: 'trash-1',
      workspaceId: 'ws-rebecca',
      folderId: 'folder-nativepay',
      title: '已刪文件1',
      deletedAt: delTs,
      updatedAt: now - 4000,
    },
    'trash-2': {
      id: 'trash-2',
      workspaceId: 'ws-rebecca',
      folderId: '',
      title: '已刪文件2',
      deletedAt: delTs - 10,
      updatedAt: now - 4100,
    },
    'trash-3': {
      id: 'trash-3',
      workspaceId: 'ws-rebecca',
      folderId: '',
      title: '已刪文件3',
      deletedAt: delTs - 20,
      updatedAt: now - 4200,
    },
    // 2 篇獨立任務
    'task-1': {
      id: 'task-1',
      workspaceId: 'ws-rebecca',
      folderId: '',
      title: '買咖啡任務',
      isTask: true,
      updatedAt: now - 5000,
    },
    'task-2': {
      id: 'task-2',
      workspaceId: 'ws-rebecca',
      folderId: '',
      title: '整理發票任務',
      isTask: true,
      updatedAt: now - 5100,
    },
  };

  const docs: Record<string, Document> = {
    'doc-ai': {
      id: 'doc-ai',
      workspaceId: 'ws-rebecca',
      folderId: 'folder-nativepay',
      title: '後台導入AI',
      createdAt: now,
      updatedAt: now,
      blocks: [
        { id: 'b1', type: 'paragraph', content: '後台導入AI主文說明' },
        { id: 'b2', type: 'card', content: '新卡片', meta: { subDocId: 'sub-card-1', cardTitle: '異常告警卡片' } },
        { id: 'b3', type: 'card', content: '遠端補抓卡片', meta: { subDocId: 'sub-card-remote', cardTitle: '遠端補抓卡片' } },
        { id: 'b4', type: 'card', content: '已刪卡片機密', meta: { subDocId: 'sub-card-deleted', cardTitle: '已刪卡片機密' } },
        { id: 'b5', type: 'page', content: '舊版未標記卡片1', meta: { subDocId: 'sub-legacy-1' } },
        { id: 'b6', type: 'page', content: '舊版未標記卡片2', meta: { subDocId: 'sub-legacy-2' } },
        { id: 'b7', type: 'page', content: '舊版未標記卡片3', meta: { subDocId: 'sub-legacy-3' } },
      ],
    },
    'doc-nlq': {
      id: 'doc-nlq',
      workspaceId: 'ws-rebecca',
      folderId: 'folder-nativepay',
      title: '自然語言查詢',
      createdAt: now,
      updatedAt: now - 1000,
      blocks: [{ id: 'n1', type: 'paragraph', content: '自然語言查詢需求摘要：支援中文轉SQL' }],
    },
    'sub-card-1': {
      id: 'sub-card-1',
      workspaceId: 'ws-rebecca',
      folderId: 'folder-nativepay',
      title: '異常告警卡片',
      isSubDoc: true,
      parentDocId: 'doc-ai',
      createdAt: now,
      updatedAt: now - 2000,
      blocks: [
        { id: 's1', type: 'paragraph', content: '偵測金流異常立即推送 Slack 告警' },
        { id: 's2', type: 'page', content: '二層規格子頁', meta: { subDocId: 'sub-card-nested' } },
      ],
    },
    'sub-card-nested': {
      id: 'sub-card-nested',
      workspaceId: 'ws-rebecca',
      folderId: 'folder-nativepay',
      title: '二層規格子頁',
      isSubDoc: true,
      parentDocId: 'sub-card-1',
      createdAt: now,
      updatedAt: now - 2500,
      blocks: [
        { id: 'ns1', type: 'paragraph', content: '二層子頁深度規格：P99 延遲低於 200ms' },
        // 刻意加入循環引用，驗證不會無限遞迴
        { id: 'ns2', type: 'card', content: '循環引用防禦', meta: { subDocId: 'sub-card-1' } },
      ],
    },
    'sub-card-deleted': {
      id: 'sub-card-deleted',
      workspaceId: 'ws-rebecca',
      folderId: 'folder-nativepay',
      title: '已刪卡片機密',
      isSubDoc: true,
      parentDocId: 'doc-ai',
      deletedAt: delTs,
      createdAt: now,
      updatedAt: now - 2700,
      blocks: [{ id: 'ds1', type: 'paragraph', content: '不應洩漏的已刪除卡片秘密' }],
    },
    'sub-legacy-1': {
      id: 'sub-legacy-1',
      workspaceId: 'ws-rebecca',
      folderId: 'folder-nativepay',
      title: '舊版未標記卡片1',
      createdAt: now,
      updatedAt: now - 3000,
      blocks: [{ id: 'l1', type: 'paragraph', content: '舊卡片一內文ABC' }],
    },
    'trash-1': {
      id: 'trash-1',
      workspaceId: 'ws-rebecca',
      folderId: 'folder-nativepay',
      title: '已刪文件1',
      deletedAt: delTs,
      createdAt: now,
      updatedAt: now - 4000,
      blocks: [{ id: 't1', type: 'paragraph', content: '垃圾桶不該被 AI 讀到的文字' }],
    },
    'task-1': {
      id: 'task-1',
      workspaceId: 'ws-rebecca',
      folderId: '',
      title: '買咖啡任務',
      isTask: true,
      createdAt: now,
      updatedAt: now - 5000,
      blocks: [{ id: 'tk1', type: 'todo', content: '任務不該被 AI 計入文件數' }],
    },
  };

  return { docMeta, docs };
}

describe('頂層活躍文件過濾、AI 上下文附掛子頁與孤兒 SubDoc 根治回歸套件', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    localStorage.clear();
    vi.restoreAllMocks();

    currentWorkspaceId.value = 'ws-rebecca';
    token.value = 'jwt-test-token';
    activeView.value = 'explorer';
    activeFolderId.value = 'all';
    activeTaskInboxDocId.value = null;
    breakpoint.value = 'desktop';
    viewportWidth.value = 1280;
    sidebarCollapsed.value = false;
    showAISidebar.value = true;
    settingsTargetMenu.value = null;
    currentDoc.value = null;
    sharedDocsCache.value = {};
    knownSubDocIds.value = new Set();
    saveAiCustomConfig({ aiProvider: 'openrouter', aiBaseUrl: '', aiKey: 'sk-or-test', aiModel: 'openai/gpt-4o-mini' });
  });

  afterEach(() => {
    render(null, container);
    container.remove();
    vi.restoreAllMocks();
    sharedDocsCache.value = {};
    knownSubDocIds.value = new Set();
    currentDoc.value = null;
    token.value = null;
    viewportWidth.value = window.innerWidth;
  });

  it('TC-DOC-FILTER-01: docFilter 工具統一過濾軟刪除/任務/子頁/未標記引用，並遞迴附掛活躍子頁內文且防循環', () => {
    const { docMeta, docs } = buildScreenshotLikeWorkspace();
    expect(Object.keys(docMeta).length).toBe(15);

    const refIds = new Set(['sub-legacy-1', 'sub-legacy-2', 'sub-legacy-3']);
    const topDocs = getActiveTopLevelDocs(docMeta, {
      referencedSubDocIds: refIds,
      cachedDocs: docs,
    });
    expect(topDocs.map((d) => d.id).sort()).toEqual(['doc-ai', 'doc-nlq']);

    // 垃圾桶可見過濾：排除子頁 sub-card-deleted，只算 3 篇頂層垃圾桶文件
    const visibleTrash = Object.values(docMeta).filter((d) => isVisibleTrashDoc(d, refIds));
    expect(visibleTrash.map((d) => d.id).sort()).toEqual(['trash-1', 'trash-2', 'trash-3']);

    // 萃取母文件內容應附掛活躍子頁與二層子頁（含防循環），排除已軟刪除子頁
    const extracted = extractDocTextForAI(docs['doc-ai'], {
      docMeta,
      subDocsMap: docs,
    });
    expect(extracted).toContain('後台導入AI主文說明');
    expect(extracted).toContain('[卡片] 異常告警卡片');
    expect(extracted).toContain('偵測金流異常立即推送 Slack 告警');
    expect(extracted).toContain('二層子頁深度規格：P99 延遲低於 200ms');
    expect(extracted).toContain('舊卡片一內文ABC');
    expect(extracted).not.toContain('不應洩漏的已刪除卡片秘密');
  });

  it('TC-AI-CTX-01: 還原 15->2 截圖場景：所有文件視圖顯示「2 篇文件」，切換視圖即刻更新，提問時附掛活躍卡片／子頁內文但不增加篇數', async () => {
    const { docMeta, docs } = buildScreenshotLikeWorkspace();
    workspaceMeta.value = {
      workspaceId: 'ws-rebecca',
      name: '自己的房間',
      folders: [{ id: 'folder-nativepay', name: 'NativePay' }],
      docMeta,
    } as any;

    // 模擬本地快取包含除了遠端卡片外的文檔
    vi.spyOn(LocalDocStore, 'getAllDocs').mockResolvedValue(Object.values(docs));
    vi.spyOn(LocalDocStore, 'getDoc').mockImplementation(async (id: string) => docs[id] || null);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);

    // 模擬遠端卡片本地未快取，登入狀態下應自動呼叫 ApiService.getDoc 補抓並附掛
    const remoteCardDoc: Document = {
      id: 'sub-card-remote',
      workspaceId: 'ws-rebecca',
      folderId: 'folder-nativepay',
      title: '遠端補抓卡片',
      isSubDoc: true,
      parentDocId: 'doc-ai',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      blocks: [{ id: 'rc1', type: 'paragraph', content: '從後端補抓的活躍卡片專屬內容999' }],
    };
    const getDocSpy = vi.spyOn(ApiService, 'getDoc').mockImplementation(async (_wsId, id) => {
      if (id === 'sub-card-remote') {
        return { document: remoteCardDoc, backlinks: [] };
      }
      throw new Error('not found');
    });

    const streamSpy = vi
      .spyOn(ApiService, 'streamAIChat')
      .mockImplementation(async (_wsId, _payload, onChunk, onDone) => {
        onChunk('分析完成');
        onDone();
      });

    // 即使先前剛編輯過單篇文件 (currentDoc.value != null)，只要目前在「所有文件」視圖 (activeView='explorer')，
    // 助理必須顯示全工作區「2 篇文件」而非鎖死在舊單篇
    currentDoc.value = docs['doc-ai'];
    activeView.value = 'explorer';

    await act(async () => {
      render(h(AIAssistant, {}), container);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // 依新規格：頂部「上下文：...」展示欄已移除，不在 UI 佔用對話高度（背景上下文與 2 篇頂層過濾仍完整運作）
    expect(container.querySelector('.nraft-ai-assistant__context-bar')).toBeNull();
    expect(container.querySelector('.nraft-ai-assistant__context-title')).toBeNull();

    // 在「所有文件」畫面提問
    const textarea = container.querySelector('.nraft-ai-assistant__textarea') as HTMLTextAreaElement;
    await act(async () => {
      textarea.value = '整理工作區重點';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      (container.querySelector('.nraft-ai-assistant__send-btn') as HTMLButtonElement).click();
      await new Promise((r) => setTimeout(r, 40));
    });

    expect(getDocSpy).toHaveBeenCalledWith('ws-rebecca', 'sub-card-remote');
    expect(streamSpy).toHaveBeenCalledTimes(1);
    const payload = streamSpy.mock.calls[0][1];
    expect(payload.contextScope).toBe('workspace');
    expect(payload.docTitle).toBe('自己的房間 (2 篇文件)');
    // 頂層文件段落數必須嚴格等於 2（不因附掛子頁而增加文件篇數）
    const topSectionCount = (payload.docText?.match(/【文件《/g) || []).length;
    expect(topSectionCount).toBe(2);
    // 必須附掛 2 篇頂層內文 + 活躍卡片 + 二層子頁 + 舊未標記子頁 + 遠端補抓子頁
    expect(payload.docText).toContain('後台導入AI主文說明');
    expect(payload.docText).toContain('自然語言查詢需求摘要：支援中文轉SQL');
    expect(payload.docText).toContain('偵測金流異常立即推送 Slack 告警');
    expect(payload.docText).toContain('二層子頁深度規格：P99 延遲低於 200ms');
    expect(payload.docText).toContain('舊卡片一內文ABC');
    expect(payload.docText).toContain('從後端補抓的活躍卡片專屬內容999');
    // 嚴格排除已軟刪卡片、垃圾桶文件與任務
    expect(payload.docText).not.toContain('不應洩漏的已刪除卡片秘密');
    expect(payload.docText).not.toContain('垃圾桶不該被 AI 讀到的文字');
    expect(payload.docText).not.toContain('任務不該被 AI 計入文件數');

    // 切換到編輯器視圖開啟一篇空白單篇文件，應送出 contextScope='doc' 且 docText=''
    await act(async () => {
      currentDoc.value = {
        id: 'doc-blank',
        workspaceId: 'ws-rebecca',
        folderId: '',
        title: '空白筆記',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        blocks: [{ id: 'blk-empty', type: 'paragraph', content: '' }],
      };
      activeView.value = 'editor';
      render(h(AIAssistant, {}), container);
    });
    expect(container.querySelector('.nraft-ai-assistant__context-bar')).toBeNull();

    await act(async () => {
      textarea.value = '幫我寫大綱';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      (container.querySelector('.nraft-ai-assistant__send-btn') as HTMLButtonElement).click();
      await new Promise((r) => setTimeout(r, 40));
    });

    expect(streamSpy).toHaveBeenCalledTimes(2);
    const blankPayload = streamSpy.mock.calls[1][1];
    expect(blankPayload.contextScope).toBe('doc');
    expect(blankPayload.docTitle).toBe('空白筆記');
    expect(blankPayload.docText).toBe('');
  });

  it('TC-UNIFIED-COUNT-01: WorkspaceSettings、MobileHomeView、Sidebar 一致僅計算 2 篇頂層活躍文件且垃圾桶不計入子頁', async () => {
    const { docMeta, docs } = buildScreenshotLikeWorkspace();
    registerKnownSubDocIdsFromDocs(Object.values(docs));
    const folders = [{ id: 'folder-nativepay', name: 'NativePay' }];
    workspaceMeta.value = {
      workspaceId: 'ws-rebecca',
      name: '自己的房間',
      folders,
      docMeta,
    } as any;

    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([]);

    // 1. WorkspaceSettings 統計頁應顯示 2 篇（非 15 篇）
    settingsTargetMenu.value = 'analytics';
    await act(async () => {
      render(
        h(WorkspaceSettings, {
          onClose: vi.fn(),
          onSaveAiSettings: vi.fn(),
        }),
        container
      );
    });
    expect(container.textContent).toContain('2');
    expect(container.textContent).not.toContain('15');
    render(null, container);

    // 2. MobileHomeView 的 NativePay 資料夾計數應為 2（排除垃圾桶、任務、子頁與舊未標記 subDoc）
    await act(async () => {
      render(
        h(MobileHomeView, {
          folders,
          docMeta,
          onSelectDoc: vi.fn(),
          onOpenAllDocs: vi.fn(),
          onSelectFolder: vi.fn(),
          onOpenShared: vi.fn(),
          onNewDoc: vi.fn(),
        }),
        container
      );
    });
    const mobileFolder = container.querySelector('[data-testid="mobile-folder-folder-nativepay"]');
    expect(mobileFolder?.querySelector('.folder-item-count')?.textContent?.trim()).toBe('2');
    render(null, container);

    // 3. Sidebar 的資料夾計數為 2，且垃圾桶徽章為 3（排除 sub-card-deleted 子頁）
    await act(async () => {
      render(
        h(Sidebar, {
          folders,
          docMeta,
          currentWorkspaceId: 'ws-rebecca',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onCreateFolder: vi.fn(),
          onDeleteFolder: vi.fn(),
        }),
        container
      );
    });
    const navItems = Array.from(container.querySelectorAll('.nraft-sidebar__nav-item'));
    const trashNav = navItems.find((el) => el.textContent?.includes('垃圾桶'));
    expect(trashNav?.textContent).toContain('3');
    expect(trashNav?.textContent).not.toContain('4');
  });

  it('TC-TRASH-IDB-01: FileExplorer 清空垃圾桶時同步清除 IndexedDB 快取、子頁快取與 workspaceMeta', async () => {
    const now = Date.now();
    const delTs = Math.floor(now / 1000) - 30;
    const trashParent: Document = {
      id: 'trash-parent',
      workspaceId: 'ws-rebecca',
      folderId: '',
      title: '待清空母文件',
      deletedAt: delTs,
      createdAt: now,
      updatedAt: now,
      blocks: [{ id: 'b1', type: 'card', content: '子卡片', meta: { subDocId: 'trash-sub' } }],
    };
    const trashSub: Document = {
      id: 'trash-sub',
      workspaceId: 'ws-rebecca',
      folderId: '',
      title: '子卡片',
      isSubDoc: true,
      parentDocId: 'trash-parent',
      deletedAt: delTs,
      createdAt: now,
      updatedAt: now,
      blocks: [{ id: 'sb1', type: 'paragraph', content: '子卡片文字' }],
    };

    const docMeta: Record<string, DocSummary> = {
      'doc-alive': { id: 'doc-alive', title: '保留文件', updatedAt: now },
      'trash-parent': { id: 'trash-parent', title: '待清空母文件', deletedAt: delTs, updatedAt: now },
      'trash-sub': {
        id: 'trash-sub',
        title: '子卡片',
        isSubDoc: true,
        parentDocId: 'trash-parent',
        deletedAt: delTs,
        updatedAt: now,
      },
    };
    workspaceMeta.value = {
      workspaceId: 'ws-rebecca',
      name: '自己的房間',
      folders: [],
      docMeta,
    } as any;
    sharedDocsCache.value = { 'trash-parent': trashParent, 'trash-sub': trashSub };

    vi.spyOn(LocalDocStore, 'getAllDocs').mockResolvedValue([trashParent, trashSub]);
    vi.spyOn(LocalDocStore, 'getDoc').mockImplementation(async (id: string) =>
      id === 'trash-parent' ? trashParent : id === 'trash-sub' ? trashSub : null
    );
    vi.spyOn(ApiService, 'getDoc').mockRejectedValue(new Error('not needed'));
    const deleteIdbSpy = vi.spyOn(LocalDocStore, 'deleteDoc').mockResolvedValue(undefined);
    vi.spyOn(ApiService, 'getTrash').mockResolvedValue({ docs: [docMeta['trash-parent']], folders: [] });
    const purgeSpy = vi.spyOn(ApiService, 'purgeTrashDoc').mockResolvedValue(undefined);
    const emptyTrashSpy = vi.spyOn(ApiService, 'emptyTrash').mockResolvedValue({ purgedDocIds: ['trash-parent', 'trash-sub'] });

    await act(async () => {
      render(
        h(FileExplorer, {
          folders: [],
          docMeta,
          activeFolderIdVal: 'trash',
          onSelectDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onSelectFolder: vi.fn(),
        }),
        container
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    const emptyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('清空垃圾桶')
    ) as HTMLButtonElement;
    expect(emptyBtn).toBeTruthy();

    await act(async () => {
      emptyBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(deleteIdbSpy).toHaveBeenCalledWith('trash-parent');
    expect(deleteIdbSpy).toHaveBeenCalledWith('trash-sub');
    // 已登入狀態應僅呼叫單一 ApiService.emptyTrash 消除 N+1 重複請求
    expect(purgeSpy).not.toHaveBeenCalled();
    expect(emptyTrashSpy).toHaveBeenCalledWith('ws-rebecca');
    expect(workspaceMeta.value?.docMeta['trash-parent']).toBeUndefined();
    expect(workspaceMeta.value?.docMeta['trash-sub']).toBeUndefined();
    expect(workspaceMeta.value?.docMeta['doc-alive']).toBeDefined();
    expect(sharedDocsCache.value['trash-parent']).toBeUndefined();
    expect(sharedDocsCache.value['trash-sub']).toBeUndefined();
  });

  it('TC-TASK-SUBDOC-01: TasksHub 插入任務子頁時正確標記 parentDocId 與 isSubDoc=true，避免產生頂層孤兒文件', async () => {
    // 視圖 A 右側檢查器與全域 AI 側欄雙向互斥，此案例驗證檢查器建立子頁流程，關閉 AI 側欄
    showAISidebar.value = false;
    const now = Date.now();
    const taskDoc: Document = {
      id: 'task-doc-99',
      workspaceId: 'ws-rebecca',
      folderId: '',
      title: '完成季度檢討',
      isTask: true,
      taskCategory: 'inbox',
      createdAt: now,
      updatedAt: now,
      blocks: [{ id: 'tb-1', type: 'todo', content: '完成季度檢討', meta: { checked: false } }],
    };
    const docMeta: Record<string, DocSummary> = {
      'task-doc-99': {
        id: 'task-doc-99',
        title: '完成季度檢討',
        isTask: true,
        taskCategory: 'inbox',
        updatedAt: now,
      },
    };
    workspaceMeta.value = {
      workspaceId: 'ws-rebecca',
      name: '自己的房間',
      folders: [],
      docMeta,
    } as any;
    activeTaskInboxDocId.value = 'task-doc-99';

    vi.spyOn(LocalDocStore, 'getAllDocs').mockResolvedValue([taskDoc]);
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(taskDoc);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);

    const onQuickCreateDoc = vi.fn().mockResolvedValue({
      id: 'sub-task-page-1',
      workspaceId: 'ws-rebecca',
      folderId: '',
      title: '子任務規劃頁',
      parentDocId: 'task-doc-99',
      isSubDoc: true,
      createdAt: now,
      updatedAt: now,
      blocks: [],
    });

    await act(async () => {
      render(
        h(TasksHub, {
          docMeta,
          onSelectDoc: vi.fn(),
          onSaveDoc: vi.fn(),
          onNewDoc: vi.fn(),
          onQuickCreateDoc,
        }),
        container
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });

    const insertPageBtn = container.querySelector('[title="點擊建立子頁面"]') as HTMLElement | null;
    expect(insertPageBtn).toBeTruthy();

    await act(async () => {
      insertPageBtn!.click();
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(onQuickCreateDoc).toHaveBeenCalledWith('子任務規劃頁', '', 'task-doc-99', true);
  });

  it('TC-AI-COLDSTART-01: 冷啟動無本地快取時，兩階段載入能識別舊未標記子頁並僅算 1 篇頂層文件且不重複送出', async () => {
    const now = Date.now();
    workspaceMeta.value = {
      workspaceId: 'ws-cold',
      name: '冷啟動空間',
      folders: [],
      docMeta: {
        'doc-main': { id: 'doc-main', title: '主文件', updatedAt: now },
        'legacy-unmarked-sub': { id: 'legacy-unmarked-sub', title: '舊未標記子頁', updatedAt: now - 100 },
      },
    } as any;
    currentWorkspaceId.value = 'ws-cold';

    // 本地 IndexedDB 與記憶體皆為空（模擬新裝置首次登入）
    vi.spyOn(LocalDocStore, 'getAllDocs').mockResolvedValue([]);
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(null);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);

    vi.spyOn(ApiService, 'getDoc').mockImplementation(async (_wsId, id) => {
      if (id === 'doc-main') {
        return {
          document: {
            id: 'doc-main',
            workspaceId: 'ws-cold',
            folderId: '',
            title: '主文件',
            createdAt: now,
            updatedAt: now,
            blocks: [
              { id: 'b1', type: 'paragraph', content: '主文件段落' },
              { id: 'b2', type: 'card', content: '舊未標記子頁', meta: { subDocId: 'legacy-unmarked-sub' } },
            ],
          },
          backlinks: [],
        };
      }
      return {
        document: {
          id: 'legacy-unmarked-sub',
          workspaceId: 'ws-cold',
          folderId: '',
          title: '舊未標記子頁',
          createdAt: now,
          updatedAt: now,
          blocks: [{ id: 'sb1', type: 'paragraph', content: '子頁專屬內容ONLY_ONCE' }],
        },
        backlinks: [],
      };
    });

    const streamSpy = vi
      .spyOn(ApiService, 'streamAIChat')
      .mockImplementation(async (_wsId, _payload, onChunk, onDone) => {
        onChunk('ok');
        onDone();
      });

    await act(async () => {
      render(h(AIAssistant, {}), container);
    });
    const textarea = container.querySelector('.nraft-ai-assistant__textarea') as HTMLTextAreaElement;
    await act(async () => {
      textarea.value = '總結';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      (container.querySelector('.nraft-ai-assistant__send-btn') as HTMLButtonElement).click();
      await new Promise((r) => setTimeout(r, 40));
    });

    expect(streamSpy).toHaveBeenCalledTimes(1);
    const payload = streamSpy.mock.calls[0][1];
    expect(payload.docTitle).toBe('冷啟動空間 (1 篇文件)');
    expect((payload.docText?.match(/【文件《/g) || []).length).toBe(1);
    expect((payload.docText?.match(/子頁專屬內容ONLY_ONCE/g) || []).length).toBe(1);
  });
});
