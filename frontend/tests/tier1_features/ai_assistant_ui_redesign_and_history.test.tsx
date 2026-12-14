import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import '../test_helpers';
import { AIAssistant } from '../../src/components/AI/AIAssistant';
import { AIAssistantButton } from '../../src/components/Common/AIAssistantButton';
import { WorkspaceSettings } from '../../src/components/Settings/WorkspaceSettings';
import { ApiService } from '../../src/services/api';
import {
  AI_CONVERSATION_RETENTION_MS,
  getConversationDaysRemaining,
  loadLocalConversations,
  markConversationPendingDelete,
  markConversationPendingUpload,
  saveLocalConversations,
  syncConversationsWithServer,
} from '../../src/services/aiConversations';
import { currentUser, currentWorkspaceId, token } from '../../src/state/auth';
import { currentDoc, workspaceMeta } from '../../src/state/docs';
import { isTouchDevice, updateViewportDimensions } from '../../src/state/responsive';
import { LocalDocStore } from '../../src/services/idb';
import {
  activeView,
  saveAiCustomConfig,
  settingsTargetMenu,
  showAISidebar,
} from '../../src/state/ui';
import { AIConversation } from '../../src/types';

function setViewport(width: number, height = 844) {
  Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: height });
  updateViewportDimensions();
}

describe('助理面板改版與 14 天對話紀錄管理（桌面右鍵＋手機互動）', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    localStorage.clear();
    vi.restoreAllMocks();
    setViewport(1280, 860);

    currentWorkspaceId.value = 'ws-ui-test';
    currentUser.value = { id: 'user-1', email: 'alice@nraft.test', workspaces: ['ws-ui-test'] };
    token.value = 'jwt-ui-token';
    activeView.value = 'editor';
    showAISidebar.value = true;
    settingsTargetMenu.value = null;

    saveAiCustomConfig({
      aiProvider: 'openrouter',
      aiBaseUrl: 'https://openrouter.ai/api/v1',
      aiKey: 'sk-or-demo-key',
      aiModel: 'deepseek/deepseek-v4.1-flash',
    });

    currentDoc.value = {
      id: 'doc-1',
      workspaceId: 'ws-ui-test',
      folderId: '',
      title: '後台導入AI',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      blocks: [{ id: 'b1', type: 'paragraph', content: '後台導入AI核心規格內容' }],
    };

    workspaceMeta.value = {
      workspaceId: 'ws-ui-test',
      name: '測試工作區',
      folders: [],
      docMeta: {
        'doc-1': { id: 'doc-1', title: '後台導入AI', updatedAt: Date.now() },
      },
    } as any;

    // 預設 mock 對話紀錄 API，避免測試環境真實連線報錯
    vi.spyOn(ApiService, 'listAIConversations').mockResolvedValue([]);
    vi.spyOn(ApiService, 'saveAIConversation').mockImplementation(async (_ws, conv) => conv);
    vi.spyOn(ApiService, 'markAIConversationOpened').mockResolvedValue(null);
    vi.spyOn(ApiService, 'deleteAIConversation').mockResolvedValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    render(null, container);
    container.remove();
    vi.restoreAllMocks();
    localStorage.clear();
    token.value = null;
    currentUser.value = null;
    isTouchDevice.value = false;
    setViewport(1280, 860);
  });

  it('TC-AI-UI-01: 標題改為「助理」、模型名稱置於 logo+助理下方齊左、移除上下文欄、移除固定智慧動作區並內嵌於開頭 AI 訊息', async () => {
    await act(async () => {
      render(h(AIAssistant, {}), container);
    });

    // 1. 標題與文案均改為「助理」，不再顯示「Nraft 助理」或「Nraft Assistant」
    const titleEl = container.querySelector('.nraft-ai-assistant__title');
    expect(titleEl?.textContent?.trim()).toBe('助理');
    expect(container.textContent).not.toContain('Nraft 助理');
    expect(container.textContent).not.toContain('Nraft Assistant');

    const textarea = container.querySelector('.nraft-ai-assistant__textarea') as HTMLTextAreaElement;
    expect(textarea.placeholder).toContain('向助理提問');
    expect(textarea.placeholder).not.toContain('Nraft');

    // 2. 模型名稱膠囊改放到 logo+助理 的下方獨立齊左列 (.nraft-ai-assistant__model-row)
    const header = container.querySelector('.nraft-ai-assistant__header')!;
    const headerChildren = Array.from(header.children);
    expect(headerChildren[0].classList.contains('nraft-ai-assistant__header-top')).toBe(true);
    expect(headerChildren[1].classList.contains('nraft-ai-assistant__model-row')).toBe(true);
    // 頂列不再包含模型膠囊，模型膠囊位於第二列
    expect(headerChildren[0].querySelector('.nraft-ai-assistant__model-badge')).toBeNull();
    const modelBadge = headerChildren[1].querySelector('.nraft-ai-assistant__model-badge');
    expect(modelBadge?.textContent).toContain('deepseek/deepseek-v4.1-flash');

    // 3. 上下文顯示欄完全移除
    expect(container.querySelector('.nraft-ai-assistant__context-bar')).toBeNull();
    expect(container.textContent).not.toContain('上下文：後台導入AI');

    // 4. 固定在對話區上方的智慧動作區移除，改由開頭 AI 訊息內嵌這 7 個按鈕
    expect(container.querySelector('.nraft-ai-assistant__actions-section')).toBeNull();
    const messagesBox = container.querySelector('[data-testid="ai-messages-container"]')!;
    const firstAiMsg = messagesBox.querySelector('.nraft-ai-assistant__msg--ai')!;
    expect(firstAiMsg).toBeTruthy();
    expect(firstAiMsg.querySelector('.nraft-ai-assistant__msg-author')?.textContent?.trim()).toBe('助理');

    const inlineActions = firstAiMsg.querySelector('[data-testid="ai-welcome-quick-actions"]')!;
    expect(inlineActions).toBeTruthy();
    const actionLabels = Array.from(inlineActions.querySelectorAll('.nraft-ai-assistant__action-label')).map(
      (el) => el.textContent?.trim()
    );
    expect(actionLabels).toEqual([
      '重點摘要',
      '潤飾改寫',
      '繼續寫作',
      '提取待辦事項',
      '修正拼字與文法',
      '中英雙語翻譯',
      '腦力激盪',
    ]);

    // 同步確認 WorkspaceSettings 按鈕文案也已改為「開啟助理面板」
    const settingsContainer = document.createElement('div');
    document.body.appendChild(settingsContainer);
    settingsTargetMenu.value = 'ai';
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([]);
    vi.spyOn(ApiService, 'fetchAIModels').mockResolvedValue({
      provider: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      count: 0,
      models: [],
    });
    await act(async () => {
      render(h(WorkspaceSettings, { onClose: vi.fn(), onSaveAiSettings: vi.fn() }), settingsContainer);
    });
    expect(settingsContainer.textContent).toContain('開啟助理面板');
    expect(settingsContainer.textContent).not.toContain('開啟 Nraft 助理面板');
    render(null, settingsContainer);
    settingsContainer.remove();
  });

  it('TC-AI-UI-02: 點擊 AI 開頭訊息內的智慧動作按鈕會觸發對話、保存紀錄，且歡迎訊息不混入多輪 history', async () => {
    const streamSpy = vi
      .spyOn(ApiService, 'streamAIChat')
      .mockImplementation(async (_ws, _payload, onChunk, onDone) => {
        onChunk('### 核心摘要\n- 重點一');
        onDone();
      });
    const saveConvSpy = vi.spyOn(ApiService, 'saveAIConversation');

    await act(async () => {
      render(h(AIAssistant, {}), container);
    });

    const summarizeBtn = Array.from(
      container.querySelectorAll('[data-testid="ai-welcome-quick-actions"] button')
    ).find((b) => b.textContent?.includes('重點摘要')) as HTMLButtonElement;
    expect(summarizeBtn).toBeTruthy();

    await act(async () => {
      summarizeBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(streamSpy).toHaveBeenCalledTimes(1);
    expect(streamSpy.mock.calls[0][1].action).toBe('summarize');
    expect(streamSpy.mock.calls[0][1].history).toBeUndefined();
    expect(container.textContent).toContain('核心摘要');
    expect(saveConvSpy).toHaveBeenCalled();

    // 確認對話紀錄按鈕已取代原本垃圾桶按鈕，點擊進去可看到剛剛產生的對話
    expect(container.querySelector('[title="清除對話紀錄"]')).toBeNull();
    const historyBtn = container.querySelector('[data-testid="ai-history-toggle-btn"]') as HTMLButtonElement;
    expect(historyBtn).toBeTruthy();
    expect(historyBtn.getAttribute('aria-label')).toBe('對話紀錄');

    await act(async () => {
      historyBtn.click();
    });

    const historyView = container.querySelector('[data-testid="ai-history-view"]');
    expect(historyView).toBeTruthy();
    expect(historyView?.textContent).toContain('重點摘要 · 後台導入AI');
    expect(historyView?.textContent).toContain('14 天未開啟將自動刪除');
  });

  it('TC-AI-HIST-01: 14 天未開啟的對話紀錄自動刪除，14 天內再次開啟會刷新保留倒數', async () => {
    const now = Date.now();
    const expired15d: AIConversation = {
      id: 'conv-expired-15d',
      workspaceId: 'ws-ui-test',
      title: '15天前未開的過期對話',
      messages: [
        { id: 'u1', role: 'user', content: '舊問題1', timestamp: '10:00' },
        { id: 'a1', role: 'ai', content: '舊回答1', timestamp: '10:01' },
      ],
      createdAt: now - 20 * 24 * 60 * 60 * 1000,
      updatedAt: now - 15 * 24 * 60 * 60 * 1000,
      lastOpenedAt: now - 15 * 24 * 60 * 60 * 1000,
    };
    const expiredExact14d: AIConversation = {
      id: 'conv-expired-exact-14d',
      workspaceId: 'ws-ui-test',
      title: '剛好滿14天的過期對話',
      messages: [
        { id: 'u2', role: 'user', content: '舊問題2', timestamp: '10:00' },
        { id: 'a2', role: 'ai', content: '舊回答2', timestamp: '10:01' },
      ],
      createdAt: now - AI_CONVERSATION_RETENTION_MS,
      updatedAt: now - AI_CONVERSATION_RETENTION_MS,
      lastOpenedAt: now - AI_CONVERSATION_RETENTION_MS,
    };
    const valid13d: AIConversation = {
      id: 'conv-valid-13d',
      workspaceId: 'ws-ui-test',
      title: '13天前開啟的有效對話',
      messages: [
        { id: 'u3', role: 'user', content: '請列出本季目標', timestamp: '10:00' },
        { id: 'a3', role: 'ai', content: '本季核心目標為提升轉換率。', timestamp: '10:01' },
      ],
      createdAt: now - 30 * 24 * 60 * 60 * 1000,
      updatedAt: now - 13 * 24 * 60 * 60 * 1000,
      lastOpenedAt: now - (AI_CONVERSATION_RETENTION_MS - 60 * 60 * 1000), // 距滿 14 天還差 1 小時
    };

    saveLocalConversations('ws-ui-test', 'user-1', [expired15d, expiredExact14d, valid13d]);
    vi.spyOn(ApiService, 'listAIConversations').mockResolvedValue([valid13d]);
    const markOpenedSpy = vi.spyOn(ApiService, 'markAIConversationOpened').mockResolvedValue({
      ...valid13d,
      lastOpenedAt: now,
    });

    await act(async () => {
      render(h(AIAssistant, {}), container);
      await new Promise((r) => setTimeout(r, 20));
    });

    // 切換至對話紀錄視圖
    const historyBtn = container.querySelector('[data-testid="ai-history-toggle-btn"]') as HTMLButtonElement;
    await act(async () => {
      historyBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    // 過期的兩筆必須已自動刪除，僅保留 13 天前開啟的有效對話
    expect(container.querySelector('[data-testid="ai-history-item-conv-expired-15d"]')).toBeNull();
    expect(container.querySelector('[data-testid="ai-history-item-conv-expired-exact-14d"]')).toBeNull();
    const validItem = container.querySelector('[data-testid="ai-history-item-conv-valid-13d"]');
    expect(validItem).toBeTruthy();

    // 確認本地儲存也已實際清除過期紀錄
    const storedAfterPrune = loadLocalConversations('ws-ui-test', 'user-1');
    expect(storedAfterPrune.map((c) => c.id)).toEqual(['conv-valid-13d']);

    // 點擊開啟該對話：應載入訊息、呼叫後端刷新 lastOpenedAt，剩餘保留天數刷新回 14 天
    const openBtn = validItem!.querySelector('.nraft-ai-history-item__main') as HTMLButtonElement;
    await act(async () => {
      openBtn.click();
    });

    expect(markOpenedSpy).toHaveBeenCalledWith('ws-ui-test', 'conv-valid-13d');
    expect(container.textContent).toContain('本季核心目標為提升轉換率。');

    const storedAfterOpen = loadLocalConversations('ws-ui-test', 'user-1');
    expect(getConversationDaysRemaining(storedAfterOpen[0])).toBe(14);
  });

  it('TC-AI-HIST-02: 桌面端對對話紀錄點右鍵展開選單並刪除對話，ESC 關閉選單不誤關助理面板', async () => {
    const now = Date.now();
    const convA: AIConversation = {
      id: 'conv-desk-a',
      workspaceId: 'ws-ui-test',
      title: '桌面右鍵測試對話 A',
      messages: [
        { id: 'u1', role: 'user', content: '問題 A', timestamp: '10:00' },
        { id: 'a1', role: 'ai', content: '回答 A', timestamp: '10:01' },
      ],
      createdAt: now - 5000,
      updatedAt: now - 5000,
      lastOpenedAt: now - 5000,
    };
    const convB: AIConversation = {
      id: 'conv-desk-b',
      workspaceId: 'ws-ui-test',
      title: '保留對話 B',
      messages: [
        { id: 'u2', role: 'user', content: '問題 B', timestamp: '10:02' },
        { id: 'a2', role: 'ai', content: '回答 B', timestamp: '10:03' },
      ],
      createdAt: now - 2000,
      updatedAt: now - 2000,
      lastOpenedAt: now - 2000,
    };

    saveLocalConversations('ws-ui-test', 'user-1', [convB, convA]);
    vi.spyOn(ApiService, 'listAIConversations').mockResolvedValue([convB, convA]);
    const deleteApiSpy = vi.spyOn(ApiService, 'deleteAIConversation').mockResolvedValue(true);

    await act(async () => {
      render(h(AIAssistant, {}), container);
      await new Promise((r) => setTimeout(r, 20));
    });

    // 開啟對話紀錄視圖
    await act(async () => {
      (container.querySelector('[data-testid="ai-history-toggle-btn"]') as HTMLButtonElement).click();
    });

    // 先開啟 convA，再回到列表對 convA 點右鍵測試「刪除目前開啟中的對話」
    await act(async () => {
      (
        container.querySelector('[data-testid="ai-history-item-conv-desk-a"] .nraft-ai-history-item__main') as HTMLButtonElement
      ).click();
    });
    expect(container.textContent).toContain('回答 A');

    await act(async () => {
      (container.querySelector('[data-testid="ai-history-toggle-btn"]') as HTMLButtonElement).click();
    });

    const itemEl = container.querySelector('[data-testid="ai-history-item-conv-desk-a"] .nraft-ai-history-item') as HTMLElement;
    expect(itemEl).toBeTruthy();

    // 觸發右鍵開啟選單
    await act(async () => {
      itemEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 1200, clientY: 780 }));
    });

    const ctxMenu = container.querySelector('[data-testid="ai-history-context-menu"]') as HTMLElement;
    expect(ctxMenu).toBeTruthy();
    expect(ctxMenu.getAttribute('focusgroup')).toBe('menu nomemory');

    // 按 Escape 應關閉右鍵選單且保留助理面板開啟
    await act(async () => {
      ctxMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[data-testid="ai-history-context-menu"]')).toBeNull();
    expect(showAISidebar.value).toBe(true);

    // 再次右鍵點開並點擊「刪除對話」
    await act(async () => {
      itemEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 900, clientY: 300 }));
    });
    const deleteBtn = container.querySelector('[data-testid="ai-history-context-delete-btn"]') as HTMLButtonElement;
    expect(deleteBtn).toBeTruthy();
    expect(deleteBtn.textContent).toContain('刪除對話');

    await act(async () => {
      deleteBtn.click();
    });

    expect(deleteApiSpy).toHaveBeenCalledWith('ws-ui-test', 'conv-desk-a');
    expect(container.querySelector('[data-testid="ai-history-item-conv-desk-a"]')).toBeNull();
    expect(container.querySelector('[data-testid="ai-history-item-conv-desk-b"]')).toBeTruthy();

    // 返回對話視圖時，原本開啟中已被刪除的 convA 應已重設回開頭歡迎訊息
    await act(async () => {
      (container.querySelector('[data-testid="ai-history-toggle-btn"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="ai-welcome-quick-actions"]')).toBeTruthy();
    expect(container.textContent).not.toContain('回答 A');
  });

  it('TC-AI-HIST-03: 手機裝置互動 — 長按彈出底部 Action Sheet 刪除、左滑露出刪除按鈕且右滑收回不誤關抽屜', async () => {
    setViewport(390, 844);
    // 視口從桌面跨入手機斷點會自動收合 AI 側欄；重設 showAISidebar 模擬使用者於手機端開啟 AI 抽屜
    expect(showAISidebar.value).toBe(false);
    showAISidebar.value = true;
    const now = Date.now();
    const conv1: AIConversation = {
      id: 'conv-mob-1',
      workspaceId: 'ws-ui-test',
      title: '手機長按刪除對話',
      messages: [
        { id: 'u1', role: 'user', content: '手機提問1', timestamp: '11:00' },
        { id: 'a1', role: 'ai', content: '手機回答1', timestamp: '11:01' },
      ],
      createdAt: now - 3000,
      updatedAt: now - 3000,
      lastOpenedAt: now - 3000,
    };
    const conv2: AIConversation = {
      id: 'conv-mob-2',
      workspaceId: 'ws-ui-test',
      title: '手機左滑刪除對話',
      messages: [
        { id: 'u2', role: 'user', content: '手機提問2', timestamp: '11:05' },
        { id: 'a2', role: 'ai', content: '手機回答2', timestamp: '11:06' },
      ],
      createdAt: now - 1000,
      updatedAt: now - 1000,
      lastOpenedAt: now - 1000,
    };

    saveLocalConversations('ws-ui-test', 'user-1', [conv2, conv1]);
    vi.spyOn(ApiService, 'listAIConversations').mockResolvedValue([conv2, conv1]);
    const deleteApiSpy = vi.spyOn(ApiService, 'deleteAIConversation').mockResolvedValue(true);

    await act(async () => {
      render(h(AIAssistant, {}), container);
      await new Promise((r) => setTimeout(r, 20));
    });

    await act(async () => {
      (container.querySelector('[data-testid="ai-history-toggle-btn"]') as HTMLButtonElement).click();
    });

    // 1. 測試左滑顯示刪除按鈕 + 右滑收起且不誤關整個抽屜
    const wrap2 = container.querySelector('[data-testid="ai-history-item-conv-mob-2"]') as HTMLElement;
    const item2 = wrap2.querySelector('.nraft-ai-history-item') as HTMLElement;

    await act(async () => {
      const ts = new Event('touchstart', { bubbles: true }) as any;
      ts.touches = [{ clientX: 300, clientY: 200 }];
      item2.dispatchEvent(ts);

      const te = new Event('touchend', { bubbles: true }) as any;
      te.changedTouches = [{ clientX: 210, clientY: 204 }];
      item2.dispatchEvent(te);
    });
    expect(wrap2.classList.contains('is-swiped')).toBe(true);

    // 在展開左滑刪除按鈕時向右滑回：只收起該項目，絕對不可關掉整個 AI 助理抽屜
    await act(async () => {
      const ts = new Event('touchstart', { bubbles: true }) as any;
      ts.touches = [{ clientX: 210, clientY: 200 }];
      item2.dispatchEvent(ts);

      const te = new Event('touchend', { bubbles: true }) as any;
      te.changedTouches = [{ clientX: 290, clientY: 202 }];
      item2.dispatchEvent(te);
    });
    expect(wrap2.classList.contains('is-swiped')).toBe(false);
    expect(showAISidebar.value).toBe(true);

    // 再次左滑並點擊紅色刪除按鈕
    await act(async () => {
      const ts = new Event('touchstart', { bubbles: true }) as any;
      ts.touches = [{ clientX: 300, clientY: 200 }];
      item2.dispatchEvent(ts);

      const te = new Event('touchend', { bubbles: true }) as any;
      te.changedTouches = [{ clientX: 210, clientY: 202 }];
      item2.dispatchEvent(te);
    });
    const swipeDelBtn = container.querySelector('[data-testid="ai-history-swipe-delete-conv-mob-2"]') as HTMLButtonElement;
    await act(async () => {
      swipeDelBtn.click();
    });
    expect(deleteApiSpy).toHaveBeenCalledWith('ws-ui-test', 'conv-mob-2');
    expect(container.querySelector('[data-testid="ai-history-item-conv-mob-2"]')).toBeNull();

    // 2. 測試長按 480ms 彈出手機原生 <dialog> Bottom Action Sheet 並刪除
    vi.useFakeTimers();
    const item1 = container.querySelector('[data-testid="ai-history-item-conv-mob-1"] .nraft-ai-history-item') as HTMLElement;
    await act(async () => {
      const ts = new Event('touchstart', { bubbles: true }) as any;
      ts.touches = [{ clientX: 160, clientY: 180 }];
      item1.dispatchEvent(ts);
      vi.advanceTimersByTime(520);
    });
    vi.useRealTimers();

    const sheet = container.querySelector('[data-testid="ai-history-mobile-sheet"]') as HTMLDialogElement;
    expect(sheet).toBeTruthy();
    expect(sheet.hasAttribute('open') || sheet.open).toBe(true);
    expect(sheet.textContent).toContain('手機長按刪除對話');

    const sheetDelBtn = container.querySelector('[data-testid="ai-history-sheet-delete-btn"]') as HTMLButtonElement;
    expect(sheetDelBtn).toBeTruthy();
    await act(async () => {
      sheetDelBtn.click();
    });

    expect(deleteApiSpy).toHaveBeenCalledWith('ws-ui-test', 'conv-mob-1');
    expect(container.querySelector('[data-testid="ai-history-empty"]')).toBeTruthy();
  });

  it('TC-AI-HIST-04: 離線新建 pending 對話在遠端已有資料時仍保留並補傳，但其他裝置已刪的舊對話不復活，且手機點擊「⋯」開啟底部操作表', async () => {
    const now = Date.now();
    const remoteConv: AIConversation = {
      id: 'conv-remote',
      workspaceId: 'ws-ui-test',
      title: '遠端同步對話',
      messages: [{ id: 'u1', role: 'user', content: '遠端提問', timestamp: '09:00' }],
      createdAt: now - 4000,
      updatedAt: now - 4000,
      lastOpenedAt: now - 4000,
    };
    const deletedOnOtherDevice: AIConversation = {
      id: 'conv-deleted-elsewhere',
      workspaceId: 'ws-ui-test',
      title: '他機已刪對話',
      messages: [{ id: 'u2', role: 'user', content: '應該不復活', timestamp: '09:10' }],
      createdAt: now - 3000,
      updatedAt: now - 3000,
      lastOpenedAt: now - 3000,
    };
    const offlineNewConv: AIConversation = {
      id: 'conv-offline-new',
      workspaceId: 'ws-ui-test',
      title: '離線新建對話',
      messages: [{ id: 'u3', role: 'user', content: '離線提問', timestamp: '09:20' }],
      createdAt: now - 1000,
      updatedAt: now - 1000,
      lastOpenedAt: now - 1000,
    };

    saveLocalConversations('ws-ui-test', 'user-1', [offlineNewConv, deletedOnOtherDevice]);
    markConversationPendingUpload('ws-ui-test', 'user-1', 'conv-offline-new');

    vi.spyOn(ApiService, 'listAIConversations').mockResolvedValue([remoteConv]);
    const saveSpy = vi.spyOn(ApiService, 'saveAIConversation').mockResolvedValue(offlineNewConv);

    const synced = await syncConversationsWithServer('ws-ui-test', 'user-1', true, now);
    expect(synced.map((c) => c.id)).toEqual(['conv-offline-new', 'conv-remote']);
    expect(saveSpy).toHaveBeenCalledWith('ws-ui-test', expect.objectContaining({ id: 'conv-offline-new' }));

    // 手機模式點擊右側「⋯」按鈕亦應展開底部操作表
    setViewport(390, 844);
    showAISidebar.value = true;
    vi.spyOn(ApiService, 'listAIConversations').mockResolvedValue(synced);
    await act(async () => {
      render(h(AIAssistant, {}), container);
      await new Promise((r) => setTimeout(r, 20));
    });
    await act(async () => {
      (container.querySelector('[data-testid="ai-history-toggle-btn"]') as HTMLButtonElement).click();
    });
    const moreBtn = container.querySelector('[data-testid="ai-history-more-conv-remote"]') as HTMLButtonElement;
    expect(moreBtn).toBeTruthy();
    await act(async () => {
      moreBtn.click();
    });
    const sheet = container.querySelector('[data-testid="ai-history-mobile-sheet"]') as HTMLDialogElement;
    expect(sheet.hasAttribute('open') || sheet.open).toBe(true);
    expect(sheet.textContent).toContain('遠端同步對話');
  });

  it('TC-AI-REG-01: 桌面右鍵選單必須掛載於 <aside> 外層防裁切、外部點擊僅關選單不誤關面板、ESC 焦點還原至可聚焦按鈕', async () => {
    const now = Date.now();
    const conv: AIConversation = {
      id: 'conv-portal-check',
      workspaceId: 'ws-ui-test',
      title: '定位與焦點回歸測試',
      messages: [
        { id: 'u1', role: 'user', content: '測試提問', timestamp: '12:00' },
        { id: 'a1', role: 'ai', content: '測試回答', timestamp: '12:01' },
      ],
      createdAt: now - 1000,
      updatedAt: now - 1000,
      lastOpenedAt: now - 1000,
    };
    saveLocalConversations('ws-ui-test', 'user-1', [conv]);
    vi.spyOn(ApiService, 'listAIConversations').mockResolvedValue([conv]);

    await act(async () => {
      render(h(AIAssistant, {}), container);
      await new Promise((r) => setTimeout(r, 20));
    });
    await act(async () => {
      (container.querySelector('[data-testid="ai-history-toggle-btn"]') as HTMLButtonElement).click();
    });

    const aside = container.querySelector('aside.nraft-ai-assistant') as HTMLElement;
    const itemEl = container.querySelector('[data-testid="ai-history-item-conv-portal-check"] .nraft-ai-history-item') as HTMLElement;
    const mainBtn = itemEl.querySelector('.nraft-ai-history-item__main') as HTMLButtonElement;

    await act(async () => {
      itemEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 1180, clientY: 260 }));
    });

    const ctxMenu = container.querySelector('[data-testid="ai-history-context-menu"]') as HTMLElement;
    expect(ctxMenu).toBeTruthy();
    // 關鍵回歸：不得位於套用 backdrop-filter 與 overflow:hidden 的 <aside> 內部
    expect(aside.contains(ctxMenu)).toBe(false);

    // 外部點擊應僅關閉右鍵選單，不可連帶關閉整個助理面板
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="ai-history-context-menu"]')).toBeNull();
    expect(showAISidebar.value).toBe(true);

    // 再次右鍵開啟並按 Escape：焦點應還原至可聚焦的 .nraft-ai-history-item__main 按鈕
    await act(async () => {
      itemEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 1180, clientY: 260 }));
    });
    const ctxMenu2 = container.querySelector('[data-testid="ai-history-context-menu"]') as HTMLElement;
    await act(async () => {
      ctxMenu2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(container.querySelector('[data-testid="ai-history-context-menu"]')).toBeNull();
    expect(document.activeElement).toBe(mainBtn);
  });

  it('TC-AI-REG-02: 串流中途刪除正在進行的對話會中止串流、釋放輸入鎖且已刪對話絕不復活', async () => {
    let capturedOnChunk: ((t: string) => void) | null = null;
    let capturedOnDone: (() => void) | null = null;
    let capturedSignal: AbortSignal | undefined;

    vi.spyOn(ApiService, 'streamAIChat').mockImplementation(
      async (_ws, _payload, onChunk, onDone, _onError, signal) => {
        capturedOnChunk = onChunk;
        capturedOnDone = onDone;
        capturedSignal = signal;
      }
    );
    const saveSpy = vi.spyOn(ApiService, 'saveAIConversation').mockImplementation(async (_ws, conv) => conv);

    await act(async () => {
      render(h(AIAssistant, {}), container);
      await new Promise((r) => setTimeout(r, 20));
    });

    // 觸發串流提問
    const textarea = container.querySelector('.nraft-ai-assistant__textarea') as HTMLTextAreaElement;
    await act(async () => {
      textarea.value = '正在串流中的問題';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      (container.querySelector('.nraft-ai-assistant__send-btn') as HTMLButtonElement).click();
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(capturedOnDone).toBeTruthy();
    const saveCallsBeforeDelete = saveSpy.mock.calls.length;

    // 在串流完成前切至對話紀錄並刪除該筆對話
    await act(async () => {
      (container.querySelector('[data-testid="ai-history-toggle-btn"]') as HTMLButtonElement).click();
    });
    const historyItem = container.querySelector('.nraft-ai-history-item') as HTMLElement;
    expect(historyItem).toBeTruthy();
    await act(async () => {
      historyItem.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 900, clientY: 260 }));
    });
    await act(async () => {
      (container.querySelector('[data-testid="ai-history-context-delete-btn"]') as HTMLButtonElement).click();
    });

    // 確認串流 signal 已中止
    expect(capturedSignal?.aborted).toBe(true);
    expect(loadLocalConversations('ws-ui-test', 'user-1')).toHaveLength(0);

    // 模擬延遲抵達的串流 chunk 與 onDone 回調：絕不可將已刪除對話寫回或復活！
    await act(async () => {
      capturedOnChunk?.('延遲抵達的內容');
      capturedOnDone?.();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(loadLocalConversations('ws-ui-test', 'user-1')).toHaveLength(0);
    expect(saveSpy.mock.calls.length).toBe(saveCallsBeforeDelete);

    // 切回對話視圖後輸入按鈕不再被舊串流鎖死
    await act(async () => {
      (container.querySelector('[data-testid="ai-history-toggle-btn"]') as HTMLButtonElement).click();
    });
    const textareaAfter = container.querySelector('.nraft-ai-assistant__textarea') as HTMLTextAreaElement;
    await act(async () => {
      textareaAfter.value = '全新提問';
      textareaAfter.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const sendBtnAfter = container.querySelector('.nraft-ai-assistant__send-btn') as HTMLButtonElement;
    expect(sendBtnAfter.disabled).toBe(false);
  });

  it('TC-AI-REG-03: 他機刪除最後一筆對話（遠端為空）不復活，且本機離線刪除於同步時補刪後端不復活', async () => {
    const now = Date.now();
    const lastConv: AIConversation = {
      id: 'conv-last-deleted-remotely',
      workspaceId: 'ws-ui-test',
      title: '他機剛刪掉的最後一筆',
      messages: [{ id: 'u1', role: 'user', content: '應該徹底消失', timestamp: '10:00' }],
      createdAt: now - 5000,
      updatedAt: now - 5000,
      lastOpenedAt: now - 5000,
    };

    // 情境 A：本地尚存最後一筆已同步對話，但伺服器已清空回 []
    saveLocalConversations('ws-ui-test', 'user-1', [lastConv]);
    vi.spyOn(ApiService, 'listAIConversations').mockResolvedValue([]);
    const saveSpy = vi.spyOn(ApiService, 'saveAIConversation').mockResolvedValue(lastConv);

    const syncedAfterRemoteEmpty = await syncConversationsWithServer('ws-ui-test', 'user-1', true, now);
    expect(syncedAfterRemoteEmpty).toEqual([]);
    expect(saveSpy).not.toHaveBeenCalled();

    // 情境 B：本機離線刪除 conv-offline-del 後恢復連線同步，應補送 DELETE 且不可復活
    const offlineDeletedConv: AIConversation = {
      id: 'conv-offline-del',
      workspaceId: 'ws-ui-test',
      title: '本機離線已刪對話',
      messages: [{ id: 'u2', role: 'user', content: '已離線刪除', timestamp: '10:05' }],
      createdAt: now - 3000,
      updatedAt: now - 3000,
      lastOpenedAt: now - 3000,
    };
    markConversationPendingDelete('ws-ui-test', 'user-1', 'conv-offline-del');
    const delSpy = vi.spyOn(ApiService, 'deleteAIConversation').mockResolvedValue(true);
    vi.spyOn(ApiService, 'listAIConversations').mockResolvedValue([offlineDeletedConv]);

    const syncedAfterOfflineDelete = await syncConversationsWithServer('ws-ui-test', 'user-1', true, now);
    expect(delSpy).toHaveBeenCalledWith('ws-ui-test', 'conv-offline-del');
    // 伺服器即便剛還沒反映，只要原本在 pendingDelete 且補刪前已被排除或後端已刪都不應復活
    expect(syncedAfterOfflineDelete.some((c) => c.id === 'conv-offline-del')).toBe(false);
  });

  it('TC-AI-REG-04: 平板端觸發 contextmenu 統一開啟底部操作表不與桌面選單衝突，且手機長按取消後下次點擊不被吞掉', async () => {
    const now = Date.now();
    const conv: AIConversation = {
      id: 'conv-tablet-1',
      workspaceId: 'ws-ui-test',
      title: '平板觸控測試對話',
      messages: [
        { id: 'u1', role: 'user', content: '平板問題', timestamp: '13:00' },
        { id: 'a1', role: 'ai', content: '平板專屬回覆內容XYZ', timestamp: '13:01' },
      ],
      createdAt: now - 2000,
      updatedAt: now - 2000,
      lastOpenedAt: now - 2000,
    };
    saveLocalConversations('ws-ui-test', 'user-1', [conv]);
    vi.spyOn(ApiService, 'listAIConversations').mockResolvedValue([conv]);

    // 1. 平板斷點 (820px)：contextmenu 應開啟 <dialog> Bottom Action Sheet 而非桌面右鍵選單
    setViewport(820, 1180);
    showAISidebar.value = true;
    await act(async () => {
      render(h(AIAssistant, {}), container);
      await new Promise((r) => setTimeout(r, 20));
    });
    await act(async () => {
      (container.querySelector('[data-testid="ai-history-toggle-btn"]') as HTMLButtonElement).click();
    });

    const itemEl = container.querySelector('[data-testid="ai-history-item-conv-tablet-1"] .nraft-ai-history-item') as HTMLElement;
    await act(async () => {
      itemEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 600, clientY: 300 }));
    });
    expect(container.querySelector('[data-testid="ai-history-context-menu"]')).toBeNull();
    const sheet = container.querySelector('[data-testid="ai-history-mobile-sheet"]') as HTMLDialogElement;
    expect(sheet.hasAttribute('open') || sheet.open).toBe(true);

    // 關閉 Action Sheet
    await act(async () => {
      (sheet.querySelector('.nraft-ai-action-sheet__cancel') as HTMLButtonElement).click();
    });

    // 2. 手機斷點長按後直接關閉 Action Sheet（未觸發合成 click），超過抑制窗後正常點擊應立即可開啟對話
    setViewport(390, 844);
    showAISidebar.value = true;
    vi.useFakeTimers();
    await act(async () => {
      const ts = new Event('touchstart', { bubbles: true }) as any;
      ts.touches = [{ clientX: 180, clientY: 200 }];
      itemEl.dispatchEvent(ts);
      vi.advanceTimersByTime(500);
    });
    await act(async () => {
      (sheet.querySelector('.nraft-ai-action-sheet__cancel') as HTMLButtonElement).click();
      vi.advanceTimersByTime(600);
    });
    vi.useRealTimers();

    const mainBtn = itemEl.querySelector('.nraft-ai-history-item__main') as HTMLButtonElement;
    await act(async () => {
      mainBtn.click();
    });
    expect(container.textContent).toContain('平板專屬回覆內容XYZ');
  });

  it('TC-AI-REG-05: pre-stream 載入上下文期間切換既有對話不得覆寫舊對話，且同 tick 雙擊智慧動作不得併發兩次請求', async () => {
    const now = Date.now();
    const oldConv: AIConversation = {
      id: 'conv-precious-old',
      workspaceId: 'ws-ui-test',
      title: '不可被覆寫的重要歷史對話',
      messages: [
        { id: 'u-old', role: 'user', content: '舊問題_KEEP', timestamp: '08:00' },
        { id: 'a-old', role: 'ai', content: '珍貴歷史回答_KEEP', timestamp: '08:01' },
      ],
      createdAt: now - 5000,
      updatedAt: now - 5000,
      lastOpenedAt: now - 5000,
    };
    saveLocalConversations('ws-ui-test', 'user-1', [oldConv]);
    vi.spyOn(ApiService, 'listAIConversations').mockResolvedValue([oldConv]);

    let releaseCtxResolve: ((docs: any[]) => void) | null = null;
    let callIdx = 0;
    vi.spyOn(LocalDocStore, 'getAllDocs').mockImplementation(() => {
      callIdx += 1;
      // 第一次為元件初始載入快取，第二次起為 handleAction -> resolveFullDocContext
      if (callIdx >= 2 && !releaseCtxResolve) {
        return new Promise((resolve) => {
          releaseCtxResolve = resolve;
        });
      }
      return Promise.resolve([]);
    });

    const streamSpy = vi
      .spyOn(ApiService, 'streamAIChat')
      .mockImplementation(async (_ws, _payload, onChunk, onDone) => {
        onChunk('新回覆');
        onDone();
      });

    await act(async () => {
      render(h(AIAssistant, {}), container);
      await new Promise((r) => setTimeout(r, 20));
    });

    const summarizeBtn = Array.from(
      container.querySelectorAll('[data-testid="ai-welcome-quick-actions"] button')
    ).find((b) => b.textContent?.includes('重點摘要')) as HTMLButtonElement;

    // 同一 tick 雙擊兩次：第二次必須被同步鎖擋下
    summarizeBtn.click();
    summarizeBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(releaseCtxResolve).toBeTruthy();

    // 在 resolveFullDocContext 尚未完成前，切去對話紀錄並開啟舊對話 oldConv
    await act(async () => {
      (container.querySelector('[data-testid="ai-history-toggle-btn"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      (
        container.querySelector(
          '[data-testid="ai-history-item-conv-precious-old"] .nraft-ai-history-item__main'
        ) as HTMLButtonElement
      ).click();
    });
    expect(container.textContent).toContain('珍貴歷史回答_KEEP');

    // 此時讓舊的 resolveFullDocContext 完成：絕不可觸發 streamAIChat 或覆寫 oldConv！
    await act(async () => {
      releaseCtxResolve!([]);
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(streamSpy).not.toHaveBeenCalled();
    expect(container.textContent).toContain('珍貴歷史回答_KEEP');
    const persisted = loadLocalConversations('ws-ui-test', 'user-1').find(
      (c) => c.id === 'conv-precious-old'
    );
    expect(persisted?.messages.some((m) => m.content.includes('珍貴歷史回答_KEEP'))).toBe(true);
  });

  it('TC-AI-REG-06: 離線開啟第 13 天對話失敗後，恢復連線同步應補送 markAIConversationOpened 且不回退 lastOpenedAt', async () => {
    const now = Date.now();
    const nearExpiryTs = now - (AI_CONVERSATION_RETENTION_MS - 30 * 60 * 1000); // 距滿 14 天剩 30 分鐘
    const nearExpiryConv: AIConversation = {
      id: 'conv-near-expiry',
      workspaceId: 'ws-ui-test',
      title: '第13天離線開啟對話',
      messages: [
        { id: 'u1', role: 'user', content: '問題', timestamp: '10:00' },
        { id: 'a1', role: 'ai', content: '回答', timestamp: '10:01' },
      ],
      createdAt: nearExpiryTs,
      updatedAt: nearExpiryTs,
      lastOpenedAt: nearExpiryTs,
    };

    saveLocalConversations('ws-ui-test', 'user-1', [nearExpiryConv]);
    vi.spyOn(ApiService, 'listAIConversations').mockResolvedValue([nearExpiryConv]);
    // 第一次開啟模擬離線失敗
    const markSpy = vi
      .spyOn(ApiService, 'markAIConversationOpened')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ ...nearExpiryConv, lastOpenedAt: now });

    await act(async () => {
      render(h(AIAssistant, {}), container);
      await new Promise((r) => setTimeout(r, 20));
    });

    await act(async () => {
      (container.querySelector('[data-testid="ai-history-toggle-btn"]') as HTMLButtonElement).click();
    });

    // 點擊開啟對話（離線 POST /open 失敗）
    await act(async () => {
      (
        container.querySelector(
          '[data-testid="ai-history-item-conv-near-expiry"] .nraft-ai-history-item__main'
        ) as HTMLButtonElement
      ).click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(markSpy).toHaveBeenCalledTimes(1);

    // 恢復連線同步：伺服器 list 尚未更新仍回傳舊 lastOpenedAt，sync 應補送 /open 並保留較新開啟時間
    const synced = await syncConversationsWithServer('ws-ui-test', 'user-1', true, Date.now());
    expect(markSpy).toHaveBeenCalledTimes(2);
    expect(synced).toHaveLength(1);
    expect(getConversationDaysRemaining(synced[0])).toBe(14);
  });

  it('TC-AI-REG-07: 觸控螢幕桌機仍展開桌面右鍵選單、右鍵外部點擊不穿透觸發底下對話、重複點「⋯」收合、Popover 支援 Escape 與內部點擊關閉', async () => {
    // 模擬 1440px 觸控螢幕筆電 (navigator.maxTouchPoints > 0 -> isTouchDevice = true)
    setViewport(1440, 900);
    isTouchDevice.value = true;

    const now = Date.now();
    const convA: AIConversation = {
      id: 'conv-touch-desk-a',
      workspaceId: 'ws-ui-test',
      title: '桌機對話 A',
      messages: [
        { id: 'u1', role: 'user', content: '問題 A', timestamp: '10:00' },
        { id: 'a1', role: 'ai', content: '回覆內容_A', timestamp: '10:01' },
      ],
      createdAt: now - 5000,
      updatedAt: now - 5000,
      lastOpenedAt: now - 5000,
    };
    const convB: AIConversation = {
      id: 'conv-touch-desk-b',
      workspaceId: 'ws-ui-test',
      title: '桌機對話 B',
      messages: [
        { id: 'u2', role: 'user', content: '問題 B', timestamp: '10:02' },
        { id: 'a2', role: 'ai', content: '回覆內容_B_SHOULD_NOT_OPEN', timestamp: '10:03' },
      ],
      createdAt: now - 2000,
      updatedAt: now - 2000,
      lastOpenedAt: now - 2000,
    };
    saveLocalConversations('ws-ui-test', 'user-1', [convB, convA]);
    vi.spyOn(ApiService, 'listAIConversations').mockResolvedValue([convB, convA]);

    await act(async () => {
      render(h(AIAssistant, {}), container);
      await new Promise((r) => setTimeout(r, 20));
    });

    // 1. 模型選擇 Popover 展開後，按 Escape 或點擊訊息區皆應關閉
    const modelBtn = container.querySelector('.nraft-ai-assistant__model-badge') as HTMLButtonElement;
    await act(async () => {
      modelBtn.click();
    });
    expect(container.querySelector('.nraft-ai-assistant__model-popover')).toBeTruthy();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('.nraft-ai-assistant__model-popover')).toBeNull();
    expect(showAISidebar.value).toBe(true);

    await act(async () => {
      modelBtn.click();
    });
    expect(container.querySelector('.nraft-ai-assistant__model-popover')).toBeTruthy();
    await act(async () => {
      (container.querySelector('[data-testid="ai-messages-container"]') as HTMLElement).dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true })
      );
    });
    expect(container.querySelector('.nraft-ai-assistant__model-popover')).toBeNull();

    // 2. 切進對話紀錄，在觸控螢幕桌機上點右鍵必須展開桌面右鍵選單而非手機底部操作表
    await act(async () => {
      (container.querySelector('[data-testid="ai-history-toggle-btn"]') as HTMLButtonElement).click();
    });
    const itemA = container.querySelector(
      '[data-testid="ai-history-item-conv-touch-desk-a"] .nraft-ai-history-item'
    ) as HTMLElement;
    await act(async () => {
      itemA.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 1100, clientY: 260 })
      );
    });
    expect(container.querySelector('[data-testid="ai-history-context-menu"]')).toBeTruthy();
    const sheet = container.querySelector('[data-testid="ai-history-mobile-sheet"]') as HTMLDialogElement;
    expect(sheet.hasAttribute('open') || sheet.open).toBe(false);

    // 3. 右鍵選單開啟時左鍵點外部的對話 B（完整 mousedown + click）：應僅關閉選單，不可穿透開啟對話 B
    const markOpenedSpy = vi.spyOn(ApiService, 'markAIConversationOpened');
    const mainBtnB = container.querySelector(
      '[data-testid="ai-history-item-conv-touch-desk-b"] .nraft-ai-history-item__main'
    ) as HTMLButtonElement;
    await act(async () => {
      mainBtnB.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
      mainBtnB.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    });
    expect(container.querySelector('[data-testid="ai-history-context-menu"]')).toBeNull();
    expect(container.querySelector('[data-testid="ai-history-view"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="ai-messages-container"]')).toBeNull();
    expect(markOpenedSpy).not.toHaveBeenCalled();

    // 4. 點擊對話 A 的「⋯」展開選單，再點一次「⋯」（mousedown + click）應關閉而不是瞬間重開
    const moreBtnA = container.querySelector('[data-testid="ai-history-more-conv-touch-desk-a"]') as HTMLButtonElement;
    await act(async () => {
      moreBtnA.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
      moreBtnA.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    });
    expect(container.querySelector('[data-testid="ai-history-context-menu"]')).toBeTruthy();

    await act(async () => {
      moreBtnA.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
      moreBtnA.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    });
    expect(container.querySelector('[data-testid="ai-history-context-menu"]')).toBeNull();
  });

  it('TC-AI-REG-08: 手機端斜向垂直捲動不誤觸左滑刪除，且左滑後緊接合成 click 不會將刪除按鈕瞬間收回', async () => {
    setViewport(390, 844);
    showAISidebar.value = true;
    const now = Date.now();
    const conv: AIConversation = {
      id: 'conv-mob-swipe-guard',
      workspaceId: 'ws-ui-test',
      title: '手機滑動防護測試',
      messages: [
        { id: 'u1', role: 'user', content: '問題', timestamp: '11:00' },
        { id: 'a1', role: 'ai', content: '回答', timestamp: '11:01' },
      ],
      createdAt: now - 1000,
      updatedAt: now - 1000,
      lastOpenedAt: now - 1000,
    };
    saveLocalConversations('ws-ui-test', 'user-1', [conv]);
    vi.spyOn(ApiService, 'listAIConversations').mockResolvedValue([conv]);

    await act(async () => {
      render(h(AIAssistant, {}), container);
      await new Promise((r) => setTimeout(r, 20));
    });
    await act(async () => {
      (container.querySelector('[data-testid="ai-history-toggle-btn"]') as HTMLButtonElement).click();
    });

    const wrap = container.querySelector('[data-testid="ai-history-item-conv-mob-swipe-guard"]') as HTMLElement;
    const item = wrap.querySelector('.nraft-ai-history-item') as HTMLElement;
    const mainBtn = item.querySelector('.nraft-ai-history-item__main') as HTMLButtonElement;

    // 1. 斜向垂直捲動 (dx=-40, dy=-35)：不應誤觸左滑刪除
    await act(async () => {
      const ts = new Event('touchstart', { bubbles: true }) as any;
      ts.touches = [{ clientX: 240, clientY: 300 }];
      item.dispatchEvent(ts);

      const te = new Event('touchend', { bubbles: true }) as any;
      te.changedTouches = [{ clientX: 200, clientY: 265 }];
      item.dispatchEvent(te);
    });
    expect(wrap.classList.contains('is-swiped')).toBe(false);

    // 2. 明確水平左滑展開刪除按鈕後，若行動瀏覽器緊接著派發合成 click，應保持展開狀態不彈回
    await act(async () => {
      const ts = new Event('touchstart', { bubbles: true }) as any;
      ts.touches = [{ clientX: 300, clientY: 200 }];
      item.dispatchEvent(ts);

      const te = new Event('touchend', { bubbles: true }) as any;
      te.changedTouches = [{ clientX: 210, clientY: 204 }];
      item.dispatchEvent(te);
    });
    expect(wrap.classList.contains('is-swiped')).toBe(true);

    await act(async () => {
      mainBtn.click();
    });
    expect(wrap.classList.contains('is-swiped')).toBe(true);
  });

  it('TC-AI-REG-09: 助理面板展開時自動隱藏右下角浮動按鈕，收起後恢復顯示', async () => {
    showAISidebar.value = false;

    await act(async () => {
      render(h(AIAssistantButton, {}), container);
    });
    const fab = container.querySelector('.nraft-assistant-fab') as HTMLButtonElement | null;
    expect(fab).not.toBeNull();
    expect(fab?.textContent?.trim()).toBe('助理');

    // 點擊浮動按鈕展開助理面板後，浮動按鈕應立即隱藏
    await act(async () => {
      fab?.click();
    });
    expect(showAISidebar.value).toBe(true);
    expect(container.querySelector('.nraft-assistant-fab')).toBeNull();

    // 關閉助理面板後，浮動按鈕恢復顯示
    await act(async () => {
      showAISidebar.value = false;
    });
    expect(container.querySelector('.nraft-assistant-fab')).not.toBeNull();
  });
});
