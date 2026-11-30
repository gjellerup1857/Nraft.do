import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import '../test_helpers';
import { WorkspaceSettings } from '../../src/components/Settings/WorkspaceSettings';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { SlashMenu, SlashMenuItem } from '../../src/components/Editor/SlashMenu';
import { AIAssistant } from '../../src/components/AI/AIAssistant';
import { ShareExportModal } from '../../src/components/Editor/ShareExportModal';
import { SlidesPresentationModal } from '../../src/components/Editor/SlidesPresentationModal';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import { workspaceMeta, currentDoc } from '../../src/state/docs';
import { showAISidebar, settingsTargetMenu } from '../../src/state/ui';
import {
  activeSlidesDoc,
  customPlugins,
  formatDocumentAsObsidianMarkdown,
  getActiveExportPluginActions,
  getActiveSlashPluginItems,
  getPluginConfig,
  importCustomPluginFromJSON,
  installPlugin,
  isPluginActive,
  resetPluginsStateForTest,
  togglePluginEnabled,
  updatePluginConfig,
} from '../../src/state/plugins';
import { currentWorkspaceId } from '../../src/state/auth';
import { Document } from '../../src/types';

describe('Plugin Marketplace System (PM-01 ~ PM-06): 4 Categories, 11 Official Plugins & Custom Declarative Plugins', () => {
  let container: HTMLDivElement;

  const sampleDoc: Document = {
    id: 'doc-pm-test',
    workspaceId: 'ws-default',
    folderId: '',
    title: 'Nraft 插件市場架構設計',
    createdAt: 1700000000000,
    updatedAt: 1700000500000,
    tags: ['plugin', 'architecture'],
    blocks: [
      { id: 'b-1', type: 'heading', content: '第一章：核心目標', meta: { level: 1 } },
      {
        id: 'b-2',
        type: 'paragraph',
        content: '本文件參考 @[系統總覽規範](doc-arch-spec) 進行雙向連結整合與插件擴充。',
      },
      { id: 'b-3', type: 'heading', content: '第二章：安全沙箱與雲端同步', meta: { level: 2 } },
      { id: 'b-4', type: 'todo', content: '完成 Cloudflare R2 即時同步驗證', meta: { checked: false } },
    ],
  };

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    localStorage.clear();
    workspaceMeta.value = {
      workspaceId: 'ws-default',
      name: 'My Space',
      folders: [],
      docMeta: {
        [sampleDoc.id]: {
          id: sampleDoc.id,
          title: sampleDoc.title,
          updatedAt: sampleDoc.updatedAt,
        },
      },
      settings: {},
    };
    currentDoc.value = sampleDoc;
    resetPluginsStateForTest();
    vi.restoreAllMocks();
    vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(sampleDoc);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined as any);
    vi.spyOn(LocalDocStore, 'getAllDocs').mockResolvedValue([sampleDoc]);
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([]);
    vi.spyOn(ApiService, 'getWorkspaceMembers').mockResolvedValue([]);
    vi.spyOn(ApiService, 'saveWorkspacePlugins').mockImplementation(async (_wsId, payload) => ({
      installedPlugins: payload.installedPlugins || {},
      customPlugins: payload.customPlugins || [],
    }));
  });

  afterEach(() => {
    render(null, container);
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
    vi.clearAllMocks();
  });

  it('PM-01: WorkspaceSettings「整合服務與插件市場」支援分類篩選、搜尋、安裝/啟用/停用、參數設定與後端同步', async () => {
    settingsTargetMenu.value = 'integrations';
    await act(async () => {
      render(
        <WorkspaceSettings onClose={() => {}} onSaveAiSettings={() => {}} />,
        container
      );
    });

    // 1. 驗證保留原有 3 條雲端整合狀態列 + 插件市場主區塊
    expect(container.textContent).toContain('Cloudflare R2 雲端儲存');
    expect(container.textContent).toContain('Fly.io 邊緣容器運算');
    expect(container.textContent).toContain('Notion / Markdown 匯出入');
    expect(container.querySelector('[data-testid="plugin-marketplace-section"]')).toBeTruthy();

    // 2. 驗證安裝「專注番茄鐘計時器」(focus-pomodoro)
    const installPomoBtn = container.querySelector(
      '[data-testid="plugin-install-btn-focus-pomodoro"]'
    ) as HTMLButtonElement;
    expect(installPomoBtn).toBeTruthy();

    await act(async () => {
      installPomoBtn.click();
    });

    expect(isPluginActive('focus-pomodoro')).toBe(true);
    expect(ApiService.saveWorkspacePlugins).toHaveBeenCalled();

    // 3. 展開「字數與閱讀時間統計列」參數設定面板並修改 WPM 為 450
    const configWordBtn = container.querySelector(
      '[data-testid="plugin-config-btn-word-count-reading-time"]'
    ) as HTMLButtonElement;
    expect(configWordBtn).toBeTruthy();

    await act(async () => {
      configWordBtn.click();
    });

    const wpmInput = container.querySelector(
      '[data-testid="plugin-setting-word-count-reading-time-wpm"]'
    ) as HTMLInputElement;
    expect(wpmInput).toBeTruthy();

    await act(async () => {
      wpmInput.value = '450';
      wpmInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    expect(getPluginConfig('word-count-reading-time').wpm).toBe(450);

    // 4. 分類篩選切換至「AI 助理技能」
    const aiCatBtn = container.querySelector(
      '[data-testid="plugin-category-tab-ai"]'
    ) as HTMLButtonElement;
    await act(async () => {
      aiCatBtn.click();
    });

    expect(container.querySelector('[data-testid="plugin-card-ai-meeting-to-tasks"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="plugin-card-focus-pomodoro"]')).toBeNull();
  });

  it('PM-02: 編輯器強化類插件啟用後於 BlockEditor 標題下方即時顯示字數統計與番茄鐘微件，停用後立即移除', async () => {
    installPlugin('word-count-reading-time');
    installPlugin('focus-pomodoro', { focusMinutes: 30, breakMinutes: 5 });

    await act(async () => {
      render(
        <BlockEditor
          document={sampleDoc}
          allDocs={[]}
          backlinks={[]}
          onDocLinkClick={() => {}}
          onQuickCreateDoc={async () => sampleDoc}
        />,
        container
      );
    });

    const wordWidget = container.querySelector('[data-testid="plugin-widget-word-count"]');
    const pomoWidget = container.querySelector('[data-testid="plugin-widget-pomodoro"]');
    expect(wordWidget).toBeTruthy();
    expect(wordWidget?.textContent).toContain('字');
    expect(wordWidget?.textContent).toContain('分鐘閱讀');
    expect(pomoWidget).toBeTruthy();
    expect(pomoWidget?.textContent).toContain('30:00');

    // 停用番茄鐘與字數統計後，微件列自動卸載
    await act(async () => {
      togglePluginEnabled('focus-pomodoro', false);
      togglePluginEnabled('word-count-reading-time', false);
    });

    expect(container.querySelector('[data-testid="plugin-widget-word-count"]')).toBeNull();
    expect(container.querySelector('[data-testid="plugin-widget-pomodoro"]')).toBeNull();
  });

  it('PM-03: 結構化範本類 (/okr, /sprint) 與 Mermaid 架構範本包 (/arch-flow) 動態注入 SlashMenu 並可於 BlockEditor 展開多區塊', async () => {
    installPlugin('template-okr-weekly', { krCount: 3 });
    installPlugin('template-agile-sprint', { sprintPrefix: 'Sprint 88' });
    installPlugin('diagram-architect-pack', { direction: 'LR' });

    const capturedItems: SlashMenuItem[] = [];
    await act(async () => {
      render(
        <SlashMenu
          coords={{ x: 100, y: 100 }}
          query="okr"
          onSelect={(item) => capturedItems.push(item)}
          onClose={() => {}}
        />,
        container
      );
    });

    expect(container.textContent).toContain('插入 OKR 週報與復盤範本 (/okr)');
    expect(container.querySelector('[data-testid="slash-plugin-badge-plugin-template-okr"]')).toBeTruthy();

    const okrMenuItem = container.querySelector('.nraft-slash-menu__item') as HTMLElement;
    await act(async () => {
      okrMenuItem.click();
    });

    expect(capturedItems.length).toBe(1);
    expect(capturedItems[0].insertBlocks?.length).toBeGreaterThanOrEqual(5);
    expect(capturedItems[0].insertBlocks?.some((b) => b.type === 'table')).toBe(true);
    expect(capturedItems[0].insertBlocks?.some((b) => b.type === 'callout')).toBe(true);
  });

  it('PM-04: AI 助理技能類插件啟用後動態注入 AIAssistant 快捷動作列', async () => {
    installPlugin('ai-meeting-to-tasks');
    installPlugin('ai-prd-doc-auditor');
    installPlugin('ai-bilingual-translator', { targetLang: '日本語' });
    showAISidebar.value = true;

    await act(async () => {
      render(<AIAssistant />, container);
    });

    const quickActionsWrap = container.querySelector('[data-testid="ai-welcome-quick-actions"]');
    expect(quickActionsWrap).toBeTruthy();
    expect(container.querySelector('[data-testid="ai-plugin-skill-ai-meeting-to-tasks"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="ai-plugin-skill-ai-prd-doc-auditor"]')).toBeTruthy();
    const transBtn = container.querySelector('[data-testid="ai-plugin-skill-ai-bilingual-translator"]');
    expect(transBtn).toBeTruthy();
    expect(transBtn?.textContent).toContain('雙語對照翻譯 (日本語)');
  });

  it('PM-05: 匯出與外部整合類插件（網頁投影片簡報模式、Obsidian Vault 雙向連結匯出、Webhook 安全代理推送）完整生效', async () => {
    installPlugin('presentation-slides-mode', { splitBy: 'heading', slideTheme: 'dark' });
    installPlugin('obsidian-bi-directional-export', { includeFrontmatter: true });
    installPlugin('webhook-mcp-connector', {
      webhookUrl: 'https://hooks.example.com/nraft',
      webhookSecret: 'sec-999',
    });

    // 1. 驗證 Obsidian 雙向連結 Markdown 轉換（含 YAML Frontmatter 與 [[WikiLinks]]）
    const obsidianMd = formatDocumentAsObsidianMarkdown(sampleDoc, true);
    expect(obsidianMd).toContain('---\ntitle: "Nraft 插件市場架構設計"');
    expect(obsidianMd).toContain('[[系統總覽規範]]');
    expect(obsidianMd).not.toContain('@[系統總覽規範](doc-arch-spec)');

    // 2. 驗證 ShareExportModal 的匯出分頁渲染 3 個插件動作
    const triggerWebhookSpy = vi
      .spyOn(ApiService, 'triggerPluginWebhook')
      .mockResolvedValue({ statusCode: 200, status: '200 OK', durationMs: 42 });

    await act(async () => {
      render(
        <ShareExportModal
          document={sampleDoc}
          initialTab="export"
          onClose={() => {}}
        />,
        container
      );
    });

    const slidesAction = container.querySelector(
      '[data-testid="export-plugin-action-presentation-slides-mode"]'
    ) as HTMLElement;
    const obsidianAction = container.querySelector(
      '[data-testid="export-plugin-action-obsidian-bi-directional-export"]'
    ) as HTMLElement;
    const webhookAction = container.querySelector(
      '[data-testid="export-plugin-action-webhook-mcp-connector"]'
    ) as HTMLElement;

    expect(slidesAction).toBeTruthy();
    expect(obsidianAction).toBeTruthy();
    expect(webhookAction).toBeTruthy();

    // 3. 點擊 Webhook 推送，驗證呼叫後端代理
    await act(async () => {
      webhookAction.click();
    });
    expect(triggerWebhookSpy).toHaveBeenCalledWith(
      'ws-default',
      expect.objectContaining({
        pluginId: 'webhook-mcp-connector',
        webhookUrl: 'https://hooks.example.com/nraft',
        webhookSecret: 'sec-999',
        docId: sampleDoc.id,
      })
    );

    // 4. 點擊投影片簡報模式並驗證 SlidesPresentationModal 切頁與翻頁
    await act(async () => {
      slidesAction.click();
    });
    expect(activeSlidesDoc.value?.id).toBe(sampleDoc.id);

    await act(async () => {
      render(
        <SlidesPresentationModal
          document={activeSlidesDoc.value}
          onClose={() => {
            activeSlidesDoc.value = null;
          }}
        />,
        container
      );
    });

    const slideTitle = container.querySelector('[data-testid="slide-current-title"]');
    expect(slideTitle?.textContent).toBe('第一章：核心目標');
    expect(container.querySelector('[data-testid="slides-page-indicator"]')?.textContent).toBe('1 / 2');

    const nextBtn = container.querySelector('[data-testid="slides-next-btn"]') as HTMLButtonElement;
    await act(async () => {
      nextBtn.click();
    });
    expect(container.querySelector('[data-testid="slide-current-title"]')?.textContent).toBe(
      '第二章：安全沙箱與雲端同步'
    );
    expect(container.querySelector('[data-testid="slides-page-indicator"]')?.textContent).toBe('2 / 2');
  });

  it('PM-06: 使用者可透過 JSON Manifest 或視覺化表單新增自訂宣告式插件，並立即於 SlashMenu 與 AIAssistant 生效', async () => {
    settingsTargetMenu.value = 'integrations';
    await act(async () => {
      render(
        <WorkspaceSettings onClose={() => {}} onSaveAiSettings={() => {}} />,
        container
      );
    });

    // 開啟自訂插件面板並切換至 JSON Manifest 匯入模式
    const openModalBtn = container.querySelector(
      '[data-testid="open-custom-plugin-modal-btn"]'
    ) as HTMLButtonElement;
    await act(async () => {
      openModalBtn.click();
    });

    const jsonModeBtn = container.querySelector(
      '[data-testid="custom-plugin-mode-json"]'
    ) as HTMLButtonElement;
    await act(async () => {
      jsonModeBtn.click();
    });

    const importBtn = container.querySelector(
      '[data-testid="custom-plugin-import-json-btn"]'
    ) as HTMLButtonElement;
    await act(async () => {
      importBtn.click();
    });

    // 驗證預設範例自訂插件 `custom-release-checklist` 已安裝並啟用
    expect(isPluginActive('custom-release-checklist')).toBe(true);

    // 驗證 SlashMenu 立即出現 `/release` 自訂斜線指令
    const slashContainer = document.createElement('div');
    document.body.appendChild(slashContainer);
    await act(async () => {
      render(
        <SlashMenu
          coords={{ x: 80, y: 80 }}
          query="release"
          onSelect={() => {}}
          onClose={() => {}}
        />,
        slashContainer
      );
    });
    expect(slashContainer.textContent).toContain('插入發版上線檢核表 (/release)');
    render(null, slashContainer);
    slashContainer.remove();

    // 驗證 AIAssistant 立即出現 `🚀 發版風險審查` 快捷技能按鈕
    const aiContainer = document.createElement('div');
    document.body.appendChild(aiContainer);
    showAISidebar.value = true;
    await act(async () => {
      render(<AIAssistant />, aiContainer);
    });
    expect(
      aiContainer.querySelector('[data-testid="ai-plugin-skill-custom-release-checklist"]')
    ).toBeTruthy();
    render(null, aiContainer);
    aiContainer.remove();
  });

  it('PM-07: 畸形自訂插件 JSON Manifest 防禦、自訂 Webhook 參數動態更新與跨工作區切換狀態隔離', () => {
    // 1. 畸形 JSON 欄位（數值 slashCommand、含 null 與未知區塊型別的 templateBlocks）應安全清洗不崩潰
    const malformedJson = JSON.stringify({
      id: 'custom-malformed-test',
      name: '畸形測試插件',
      slashCommand: 9527,
      webhookUrl: 'https://hooks.example.com/initial',
      templateBlocks: [
        null,
        123,
        { type: 'unknown_evil_type', content: 42 },
        { type: 'heading', content: '正常標題', meta: { level: 2 } },
      ],
    });
    const manifest = importCustomPluginFromJSON(malformedJson);
    expect(manifest.slashCommand).toBe('9527');
    expect(manifest.templateBlocks?.length).toBe(2);
    expect(manifest.templateBlocks?.[0].type).toBe('paragraph');
    expect(manifest.templateBlocks?.[0].content).toBe('42');

    // Slash 項目生成不拋出例外
    const slashItems = getActiveSlashPluginItems();
    const foundSlash = slashItems.find((s) => s.pluginId === 'custom-malformed-test');
    expect(foundSlash).toBeTruthy();
    expect(foundSlash?.insertBlocks?.length).toBe(2);

    // 2. 更新自訂插件的 webhookUrl 設定後，getActiveExportPluginActions 應反映最新 URL
    updatePluginConfig('custom-malformed-test', {
      webhookUrl: 'https://hooks.example.com/updated-endpoint',
    });
    const exportActions = getActiveExportPluginActions();
    const customWebhookAction = exportActions.find((a) => a.pluginId === 'custom-malformed-test');
    expect(customWebhookAction?.webhookUrl).toBe('https://hooks.example.com/updated-endpoint');

    // 3. 跨工作區切換至全新無快取工作區 ws-clean-new 時，不得殘留前一個工作區的自訂插件與額外安裝狀態
    installPlugin('focus-pomodoro');
    expect(isPluginActive('focus-pomodoro')).toBe(true);
    expect(customPlugins.value.length).toBe(1);

    currentWorkspaceId.value = 'ws-clean-new';
    workspaceMeta.value = {
      workspaceId: 'ws-clean-new',
      name: 'Clean Space',
      folders: [],
      docMeta: {},
      settings: {},
    };

    expect(isPluginActive('focus-pomodoro')).toBe(false);
    expect(customPlugins.value.length).toBe(0);
    currentWorkspaceId.value = 'default';
  });
});
