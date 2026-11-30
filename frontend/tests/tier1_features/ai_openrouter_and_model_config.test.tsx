import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import '../test_helpers';
import { WorkspaceSettings } from '../../src/components/Settings/WorkspaceSettings';
import { AIAssistant } from '../../src/components/AI/AIAssistant';
import { ApiService } from '../../src/services/api';
import { currentWorkspaceId } from '../../src/state/auth';
import { currentDoc, workspaceMeta } from '../../src/state/docs';
import {
  aiAvailableModels,
  aiCustomConfig,
  saveAiCustomConfig,
  settingsTargetMenu,
  showAISidebar,
  showWorkspaceSettingsModal,
} from '../../src/state/ui';

describe('AI Assistant & OpenRouter Dynamic Models + Config Fields Suite', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    localStorage.clear();
    currentWorkspaceId.value = 'ws-ai-test';
    aiAvailableModels.value = [];
    settingsTargetMenu.value = null;
    showWorkspaceSettingsModal.value = false;
    showAISidebar.value = true;
    saveAiCustomConfig({ aiProvider: 'openrouter', aiBaseUrl: '', aiKey: '', aiModel: '' });
    currentDoc.value = null;
    workspaceMeta.value = {
      workspaceId: 'ws-ai-test',
      name: 'AI 測試空間',
      folders: [],
      docMeta: {},
    } as any;
  });

  afterEach(() => {
    render(null, container);
    container.remove();
    vi.restoreAllMocks();
    localStorage.clear();
    aiAvailableModels.value = [];
  });

  it('TC-AI-01: WorkspaceSettings 支援串接 OpenRouter、即時獲取並搜尋可用模型，且保存完整模型配置欄位', async () => {
    const mockModels = [
      {
        id: 'anthropic/claude-3.5-sonnet',
        name: 'Anthropic: Claude 3.5 Sonnet',
        contextLength: 200000,
        maxCompletionTokens: 8192,
        inputModalities: ['text', 'image'],
        supportedParameters: ['temperature', 'top_p', 'max_tokens', 'tools'],
        pricing: { promptPerMillion: '$3', completionPerMillion: '$15', isFree: false },
      },
      {
        id: 'google/gemini-2.5-flash:free',
        name: 'Google: Gemini 2.5 Flash (free)',
        contextLength: 1000000,
        maxCompletionTokens: 8192,
        inputModalities: ['text', 'image'],
        supportedParameters: ['temperature', 'reasoning', 'max_tokens'],
        pricing: { promptPerMillion: '$0', completionPerMillion: '$0', isFree: true },
      },
    ];

    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([]);
    const fetchModelsSpy = vi.spyOn(ApiService, 'fetchAIModels').mockResolvedValue({
      provider: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      count: 2,
      models: mockModels,
    });

    const onSaveMock = vi.fn();
    settingsTargetMenu.value = 'ai';

    await act(async () => {
      render(
        h(WorkspaceSettings, {
          onClose: vi.fn(),
          onSaveAiSettings: onSaveMock,
        }),
        container
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });

    // 開啟時自動識別 targetMenu='ai' 並拉取 OpenRouter 模型目錄
    expect(fetchModelsSpy).toHaveBeenCalled();
    expect(container.textContent).toContain('Anthropic: Claude 3.5 Sonnet');
    expect(container.textContent).toContain('Google: Gemini 2.5 Flash (free)');

    // 篩選免費模型
    const freeFilterBtn = Array.from(container.querySelectorAll('.nraft-ai-filter-chip')).find(
      (b) => b.textContent?.trim() === '免費'
    ) as HTMLButtonElement;
    await act(async () => {
      freeFilterBtn.click();
    });
    const visibleOptions = container.querySelectorAll('.nraft-ai-model-item');
    expect(visibleOptions.length).toBe(1);
    expect(visibleOptions[0].textContent).toContain('google/gemini-2.5-flash:free');

    // 點選該免費模型後應填入 Model ID 與顯示規格細節卡
    await act(async () => {
      (visibleOptions[0] as HTMLButtonElement).click();
    });
    const modelInput = container.querySelector('#nraft-ai-model-id') as HTMLInputElement;
    expect(modelInput.value).toBe('google/gemini-2.5-flash:free');
    expect(container.querySelector('.nraft-ai-model-spec-box')?.textContent).toContain('1,000,000 tokens');

    // 輸入 API Key 並切換顯示按鈕
    const keyInput = container.querySelector('#nraft-ai-api-key') as HTMLInputElement;
    expect(keyInput.type).toBe('password');
    const toggleBtn = container.querySelector('.nraft-ai-key-toggle') as HTMLButtonElement;
    await act(async () => {
      toggleBtn.click();
    });
    expect(keyInput.type).toBe('text');
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');

    // 填入模型參數配置欄位
    await act(async () => {
      keyInput.value = 'sk-or-v1-live-key';
      keyInput.dispatchEvent(new Event('input', { bubbles: true }));

      const tempInput = container.querySelector('#nraft-ai-temp') as HTMLInputElement;
      tempInput.value = '0.35';
      tempInput.dispatchEvent(new Event('input', { bubbles: true }));

      const maxTokInput = container.querySelector('#nraft-ai-max-tokens') as HTMLInputElement;
      maxTokInput.value = '4096';
      maxTokInput.dispatchEvent(new Event('input', { bubbles: true }));

      const topPInput = container.querySelector('#nraft-ai-top-p') as HTMLInputElement;
      topPInput.value = '0.85';
      topPInput.dispatchEvent(new Event('input', { bubbles: true }));

      const reasoningSel = container.querySelector('#nraft-ai-reasoning') as HTMLSelectElement;
      reasoningSel.value = 'high';
      reasoningSel.dispatchEvent(new Event('change', { bubbles: true }));

      const sysPrompt = container.querySelector('#nraft-ai-system-prompt') as HTMLTextAreaElement;
      sysPrompt.value = '請使用嚴謹架構師語氣';
      sysPrompt.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const saveBtn = container.querySelector('.nraft-settings-save-btn') as HTMLButtonElement;
    await act(async () => {
      saveBtn.click();
    });

    expect(onSaveMock).toHaveBeenCalledTimes(1);
    expect(onSaveMock).toHaveBeenCalledWith(
      expect.objectContaining({
        aiProvider: 'openrouter',
        aiBaseUrl: 'https://openrouter.ai/api/v1',
        aiKey: 'sk-or-v1-live-key',
        aiModel: 'google/gemini-2.5-flash:free',
        aiTemperature: 0.35,
        aiMaxTokens: 4096,
        aiTopP: 0.85,
        aiReasoningEffort: 'high',
        aiSystemPrompt: '請使用嚴謹架構師語氣',
      })
    );
  });

  it('TC-AI-02: AIAssistant 傳送表格與卡片真實上下文及配置參數至 OpenRouter，並真實呈現上游錯誤引導設定', async () => {
    saveAiCustomConfig({
      aiProvider: 'openrouter',
      aiBaseUrl: 'https://openrouter.ai/api/v1',
      aiKey: 'sk-or-v1-demo',
      aiModel: 'anthropic/claude-3.5-sonnet',
      aiTemperature: 0.5,
      aiMaxTokens: 2048,
      aiTopP: 0.9,
      aiReasoningEffort: 'medium',
      aiSystemPrompt: '結構化整理重點',
    });

    currentDoc.value = {
      id: 'doc-ai-ctx',
      workspaceId: 'ws-ai-test',
      folderId: '',
      title: '後台導入AI',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      blocks: [
        {
          id: 'blk-card',
          type: 'card',
          content: '新卡片',
          meta: { cardTitle: '自然語言查詢', cardExcerpt: '1. 功能目標' },
        },
        {
          id: 'blk-tbl',
          type: 'table',
          content: '',
          meta: {
            tableHeaders: ['功能', '優先級'],
            tableRows: [['異常偵測', 'P0']],
          },
        },
      ],
    };

    const streamSpy = vi
      .spyOn(ApiService, 'streamAIChat')
      .mockImplementationOnce(async (_wsId, _payload, onChunk, onDone) => {
        onChunk('已收到你的 OpenRouter 模型分析。');
        onDone();
      })
      .mockImplementationOnce(async (_wsId, _payload, _onChunk, _onDone, onError) => {
        onError(new Error('AI API 呼叫失敗 (HTTP 401): Invalid OpenRouter key'));
      });

    await act(async () => {
      render(h(AIAssistant, {}), container);
    });

    const textarea = container.querySelector('.nraft-ai-assistant__textarea') as HTMLTextAreaElement;

    // 驗證中文輸入法組字中 (isComposing: true) 按 Enter 不應送出
    await act(async () => {
      textarea.value = '正在組字中';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      const composingEvt = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true });
      Object.defineProperty(composingEvt, 'isComposing', { value: true });
      textarea.dispatchEvent(composingEvt);
    });
    expect(streamSpy).not.toHaveBeenCalled();

    // 正常發送
    await act(async () => {
      textarea.value = '請彙整表格重點';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      const sendBtn = container.querySelector('.nraft-ai-assistant__send-btn') as HTMLButtonElement;
      sendBtn.click();
      await new Promise((r) => setTimeout(r, 25));
    });

    expect(streamSpy).toHaveBeenCalledTimes(1);
    const callPayload = streamSpy.mock.calls[0][1];
    expect(callPayload.provider).toBe('openrouter');
    expect(callPayload.model).toBe('anthropic/claude-3.5-sonnet');
    expect(callPayload.temperature).toBe(0.5);
    expect(callPayload.maxTokens).toBe(2048);
    expect(callPayload.topP).toBe(0.9);
    expect(callPayload.reasoningEffort).toBe('medium');
    expect(callPayload.systemPrompt).toBe('結構化整理重點');
    // 應正確讀取表格與子卡片真實標題，而非「新卡片」
    expect(callPayload.docText).toContain('自然語言查詢');
    expect(callPayload.docText).toContain('異常偵測 | P0');
    expect(callPayload.docText).not.toContain('新卡片');

    // 第二次發送觸發錯誤，確認不掩蓋失敗並顯示開啟設定按鈕
    await act(async () => {
      textarea.value = '繼續追問';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      const sendBtn = container.querySelector('.nraft-ai-assistant__send-btn') as HTMLButtonElement;
      sendBtn.click();
      await new Promise((r) => setTimeout(r, 25));
    });

    expect(streamSpy).toHaveBeenCalledTimes(2);
    expect(streamSpy.mock.calls[1][1].history).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'user', content: '請彙整表格重點' }),
        expect.objectContaining({ role: 'assistant', content: '已收到你的 OpenRouter 模型分析。' }),
      ])
    );

    expect(container.textContent).toContain('Invalid OpenRouter key');
    const fixSettingsBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('檢查 AI / OpenRouter 設定')
    ) as HTMLButtonElement;
    expect(fixSettingsBtn).not.toBeUndefined();
    await act(async () => {
      fixSettingsBtn.click();
    });
    expect(settingsTargetMenu.value).toBe('ai');
    expect(showWorkspaceSettingsModal.value).toBe(true);
  });
});
