import { h } from 'preact';
import { useState, useMemo, useEffect } from 'preact/hooks';
import {
  CustomPluginBlockTemplate,
  PluginCatalogItem,
  PluginCategory,
  PluginEntitlementStatus,
} from '../../types';
import { PLUGIN_CATEGORIES } from '../../plugins/catalog';
import {
  activatePluginWithGate,
  addOrUpdateCustomPlugin,
  customPlugins,
  exportCustomPluginToJSON,
  getAllCatalogPlugins,
  getPluginConfig,
  importCustomPluginFromJSON,
  installedPlugins,
  installPlugin,
  isPluginActive,
  isPluginInstalled,
  removeCustomPlugin,
  togglePluginEnabled,
  uninstallPlugin,
  updatePluginConfig,
} from '../../state/plugins';
import { currentWorkspaceId } from '../../state/auth';
import { settingsTargetMenu, toastMessage } from '../../state/ui';
import { ApiService } from '../../services/api';
import { playUISound } from '../../utils/soundHaptics';
import { copyTextWithFallback } from '../../utils/inlineMarkdown';
import {
  AlertTriangleIcon,
  CloseIcon,
  CopyIcon,
  LineIcon,
  MapPinIcon,
  PlusIcon,
  PuzzleIcon,
  SearchIcon,
  SettingsIcon,
  TrashIcon,
} from '../Common/LineIcons';

const SAMPLE_CUSTOM_MANIFEST_JSON = JSON.stringify(
  {
    id: 'custom-release-checklist',
    name: '發版上線檢核表 & AI 風險審查',
    version: '1.0.0',
    author: 'DevOps Team',
    category: 'templates',
    icon: 'rocket',
    description: '於斜線選單提供 /release 插入上線檢核清單，並於 AI 助理提供發版風險評估技能',
    slashCommand: 'release',
    slashTitle: '插入發版上線檢核表',
    templateBlocks: [
      { type: 'heading', content: 'Production 發版上線檢核清單', meta: { level: 2 } },
      { type: 'todo', content: '確認所有自動化測試與 E2E 迴歸測試 100% 通過', meta: { checked: false } },
      { type: 'todo', content: '完成資料庫 Migration 與 Cloudflare R2 備份確認', meta: { checked: false } },
      { type: 'todo', content: '設定灰度監控告警與 Rollback 退場預案', meta: { checked: false } },
    ],
    aiSkillLabel: '發版風險審查',
    aiSkillPrompt: '請以資深 SRE 與架構師視角，審查此份上線計畫是否遺漏高併發、回滾機制或資安邊界風險。',
  },
  null,
  2
);

function parseLinesToBlockTemplates(rawText: string): CustomPluginBlockTemplate[] {
  const lines = rawText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];
  return lines.map((line) => {
    if (line.startsWith('### ')) {
      return { type: 'heading', content: line.slice(4).trim(), meta: { level: 3 } };
    }
    if (line.startsWith('## ')) {
      return { type: 'heading', content: line.slice(3).trim(), meta: { level: 2 } };
    }
    if (line.startsWith('# ')) {
      return { type: 'heading', content: line.slice(2).trim(), meta: { level: 1 } };
    }
    if (line.startsWith('- [ ] ') || line.startsWith('[ ] ')) {
      return {
        type: 'todo',
        content: line.replace(/^(?:-\s*)?\[\s*\]\s*/, '').trim(),
        meta: { checked: false },
      };
    }
    if (line.startsWith('- [x] ') || line.startsWith('[x] ')) {
      return {
        type: 'todo',
        content: line.replace(/^(?:-\s*)?\[[xX]\]\s*/, '').trim(),
        meta: { checked: true },
      };
    }
    if (line.startsWith('- ') || line.startsWith('* ')) {
      return { type: 'list', content: line.slice(2).trim() };
    }
    if (line.startsWith('> ')) {
      return { type: 'quote', content: line.slice(2).trim() };
    }
    return { type: 'paragraph', content: line };
  });
}

export function PluginMarketplaceSection() {
  // 訂閱 signals 以確保即時重繪
  const installedMap = installedPlugins.value;
  const customList = customPlugins.value;

  const [selectedCategory, setSelectedCategory] = useState<
    'all' | 'installed' | PluginCategory | 'custom'
  >('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedConfigPluginId, setExpandedConfigPluginId] = useState<string | null>(null);
  const [showCustomModal, setShowCustomModal] = useState(false);
  const [customModalMode, setCustomModalMode] = useState<'form' | 'json'>('form');

  // 自訂插件視覺化表單欄位
  const [customName, setCustomName] = useState('');
  const [customCategory, setCustomCategory] = useState<PluginCategory>('templates');
  const [customIcon, setCustomIcon] = useState('puzzle');
  const [customDesc, setCustomDesc] = useState('');
  const [customSlashCmd, setCustomSlashCmd] = useState('');
  const [customTemplateText, setCustomTemplateText] = useState(
    '## 專案檢查點\n- [ ] 完成需求規格確認\n- [ ] 完成技術架構評審'
  );
  const [customAiLabel, setCustomAiLabel] = useState('');
  const [customAiPrompt, setCustomAiPrompt] = useState('');
  const [customWebhookUrl, setCustomWebhookUrl] = useState('');
  const [customJsonInput, setCustomJsonInput] = useState(SAMPLE_CUSTOM_MANIFEST_JSON);
  const [customError, setCustomError] = useState('');
  const [entitlements, setEntitlements] = useState<Record<string, PluginEntitlementStatus>>({});
  const [activatingPluginId, setActivatingPluginId] = useState<string | null>(null);
  const [gateErrors, setGateErrors] = useState<Record<string, { message: string; code?: string }>>({});

  const allPlugins = useMemo(
    () => getAllCatalogPlugins(),
    [installedMap, customList]
  );

  // 靜默查詢已安裝且需授權驗證插件的方案與剩餘點數狀態
  const wsId = currentWorkspaceId.value || 'default';
  const installedEntitledIdsKey = useMemo(
    () =>
      allPlugins
        .filter((p) => p.requiresEntitlement && Boolean(installedMap[p.id]))
        .map((p) => `${p.id}:${installedMap[p.id]?.enabled ? '1' : '0'}`)
        .join(','),
    [allPlugins, installedMap]
  );

  useEffect(() => {
    if (!installedEntitledIdsKey || typeof ApiService?.getPluginEntitlement !== 'function') {
      return;
    }
    let cancelled = false;
    const targetIds = installedEntitledIdsKey.split(',').map((entry) => entry.split(':')[0]).filter(Boolean);
    Promise.all(
      targetIds.map(async (pid) => {
        try {
          const status = await ApiService.getPluginEntitlement(wsId, pid);
          return { pid, status };
        } catch {
          return null;
        }
      })
    ).then((results) => {
      if (cancelled) return;
      const updates: Record<string, PluginEntitlementStatus> = {};
      for (const item of results) {
        if (item?.status) {
          updates[item.pid] = item.status;
        }
      }
      if (Object.keys(updates).length > 0) {
        setEntitlements((prev) => ({ ...prev, ...updates }));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [wsId, installedEntitledIdsKey]);

  const installedCount = Object.keys(installedMap).length;
  const activeCount = Object.values(installedMap).filter((p) => p.enabled).length;

  const filteredPlugins = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allPlugins.filter((item) => {
      if (selectedCategory === 'installed' && !installedMap[item.id]) return false;
      if (selectedCategory === 'custom' && !item.isCustom) return false;
      if (
        selectedCategory !== 'all' &&
        selectedCategory !== 'installed' &&
        selectedCategory !== 'custom' &&
        item.category !== selectedCategory
      ) {
        return false;
      }
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.mountLocationHint.toLowerCase().includes(q)
      );
    });
  }, [allPlugins, installedMap, selectedCategory, searchQuery]);

  const formatEntitlementBadge = (ent: PluginEntitlementStatus): string => {
    if (ent.hasByok) {
      return ent.managedCreditsLeft > 0
        ? `BYOK 免扣點直通 · 備用點數 ${ent.managedCreditsLeft}`
        : 'BYOK 免扣點直通';
    }
    if (ent.planTier === 'pro_managed') {
      return `Pro 託管方案 · 剩餘 ${ent.managedCreditsLeft} 點`;
    }
    if (ent.planTier === 'byok_license') {
      return 'BYOK 授權已啟用';
    }
    if (ent.planTier === 'trial') {
      return `試用方案 · 剩餘 ${ent.managedCreditsLeft} 點`;
    }
    return '尚未啟用託管額度';
  };

  const handleInstall = async (plugin: PluginCatalogItem) => {
    if (plugin.requiresEntitlement) {
      if (activatingPluginId === plugin.id) return;
      setActivatingPluginId(plugin.id);
      setGateErrors((prev) => {
        if (!prev[plugin.id]) return prev;
        const next = { ...prev };
        delete next[plugin.id];
        return next;
      });
      try {
        const res = await activatePluginWithGate(wsId, plugin.id);
        if (res.entitlement) {
          setEntitlements((prev) => ({ ...prev, [plugin.id]: res.entitlement! }));
        }
        if (!res.ok) {
          const errMsg =
            res.error || '資格驗證未通過，請升級授權或於設定中填寫自有 AI 金鑰 (BYOK)';
          setGateErrors((prev) => ({
            ...prev,
            [plugin.id]: { message: errMsg, code: res.code },
          }));
          toastMessage.value = { text: errMsg };
          return;
        }
        playUISound('complete');
        toastMessage.value = {
          text: `已通過資格驗證並啟用「${plugin.name}」！(${plugin.mountLocationHint})`,
        };
      } finally {
        setActivatingPluginId((curr) => (curr === plugin.id ? null : curr));
      }
      return;
    }

    playUISound('complete');
    installPlugin(plugin.id);
    toastMessage.value = {
      text: `已安裝並啟用「${plugin.name}」！(${plugin.mountLocationHint})`,
    };
  };

  const handleToggle = async (plugin: PluginCatalogItem) => {
    playUISound('click');
    const currentlyActive = isPluginActive(plugin.id);
    if (!currentlyActive && plugin.requiresEntitlement) {
      if (activatingPluginId === plugin.id) return;
      setActivatingPluginId(plugin.id);
      setGateErrors((prev) => {
        if (!prev[plugin.id]) return prev;
        const next = { ...prev };
        delete next[plugin.id];
        return next;
      });
      try {
        const res = await activatePluginWithGate(wsId, plugin.id);
        if (res.entitlement) {
          setEntitlements((prev) => ({ ...prev, [plugin.id]: res.entitlement! }));
        }
        if (!res.ok) {
          const errMsg =
            res.error || '資格驗證未通過，請升級授權或於設定中填寫自有 AI 金鑰 (BYOK)';
          setGateErrors((prev) => ({
            ...prev,
            [plugin.id]: { message: errMsg, code: res.code },
          }));
          toastMessage.value = { text: errMsg };
          return;
        }
        toastMessage.value = { text: `已啟用插件「${plugin.name}」` };
      } finally {
        setActivatingPluginId((curr) => (curr === plugin.id ? null : curr));
      }
      return;
    }

    const nextEnabled = togglePluginEnabled(plugin.id);
    if (!nextEnabled) {
      setGateErrors((prev) => {
        if (!prev[plugin.id]) return prev;
        const next = { ...prev };
        delete next[plugin.id];
        return next;
      });
    }
    toastMessage.value = {
      text: nextEnabled
        ? `已啟用插件「${plugin.name}」`
        : `已停用插件「${plugin.name}」`,
    };
  };

  const handleUninstall = (plugin: PluginCatalogItem) => {
    playUISound('click');
    if (plugin.isCustom) {
      removeCustomPlugin(plugin.id);
    } else {
      uninstallPlugin(plugin.id);
    }
    if (expandedConfigPluginId === plugin.id) {
      setExpandedConfigPluginId(null);
    }
    toastMessage.value = { text: `已從工作區移除插件「${plugin.name}」` };
  };

  const handleCreateCustomFromForm = (e: Event) => {
    e.preventDefault();
    setCustomError('');
    try {
      const templateBlocks = customSlashCmd.trim()
        ? parseLinesToBlockTemplates(customTemplateText)
        : undefined;
      const created = addOrUpdateCustomPlugin({
        name: customName,
        category: customCategory,
        icon: customIcon,
        description: customDesc || `自訂插件：${customName}`,
        slashCommand: customSlashCmd.trim() || undefined,
        slashTitle: customSlashCmd.trim() ? `插入 ${customName}` : undefined,
        templateBlocks,
        aiSkillLabel: customAiLabel.trim() || undefined,
        aiSkillPrompt: customAiPrompt.trim() || undefined,
        webhookUrl: customWebhookUrl.trim() || undefined,
      });
      playUISound('complete');
      setShowCustomModal(false);
      setCustomName('');
      setCustomDesc('');
      setCustomSlashCmd('');
      setCustomAiLabel('');
      setCustomAiPrompt('');
      setCustomWebhookUrl('');
      toastMessage.value = {
        text: `自訂插件「${created.name}」已建立並自動安裝啟用！`,
      };
    } catch (err: any) {
      setCustomError(err?.message || '建立自訂插件失敗');
    }
  };

  const handleImportCustomFromJson = () => {
    setCustomError('');
    try {
      const imported = importCustomPluginFromJSON(customJsonInput);
      playUISound('complete');
      setShowCustomModal(false);
      toastMessage.value = {
        text: `已成功從 JSON 匯入並啟用插件「${imported.name}」！`,
      };
    } catch (err: any) {
      setCustomError(err?.message || 'JSON Manifest 匯入失敗');
    }
  };

  const mcpSnippet = useMemo(() => {
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'http://localhost:8080';
    return JSON.stringify(
      {
        mcpServers: {
          'nraft-knowledge-base': {
            url: `${origin}/api/v1/mcp`,
            transport: 'json-rpc-2.0',
          },
        },
      },
      null,
      2
    );
  }, []);

  return (
    <div class="nraft-settings-section-view nraft-plugins-view" data-testid="plugin-marketplace-section">
      {/* 1. 保留頂部原有的 3 條雲端整合狀態列（100% 向後相容既有測試與視覺） */}
      <div class="nraft-settings-list-card">
        <div class="nraft-settings-list-row">
          <div class="nraft-settings-list-row__stack">
            <div class="nraft-settings-list-row__title">Cloudflare R2 雲端儲存</div>
            <div class="nraft-settings-list-row__desc">
              自動同步公開靜態站點與工作區插件設定
            </div>
          </div>
          <span class="nraft-settings-status-badge">已連線</span>
        </div>
        <div class="nraft-settings-list-divider" />
        <div class="nraft-settings-list-row">
          <div class="nraft-settings-list-row__stack">
            <div class="nraft-settings-list-row__title">Fly.io 邊緣容器運算</div>
            <div class="nraft-settings-list-row__desc">
              全球東京 nrt 機房
            </div>
          </div>
          <span class="nraft-settings-status-badge">已連線</span>
        </div>
        <div class="nraft-settings-list-divider" />
        <div class="nraft-settings-list-row">
          <div class="nraft-settings-list-row__stack">
            <div class="nraft-settings-list-row__title">Notion / Markdown 匯出入</div>
            <div class="nraft-settings-list-row__desc">
              原生相容 Markdown 結構
            </div>
          </div>
          <span class="nraft-settings-status-badge">就緒</span>
        </div>
      </div>

      {/* 2. 插件市場核心專區（Gemini Extensions 雙欄卡片牆） */}
      <div class="nraft-plugin-marketplace-container nraft-plugins-container">
        {/* 頂部柔和漸層 Hero 橫幅與新增自訂插件全膠囊按鈕 */}
        <div class="nraft-plugins-hero">
          <div class="nraft-plugins-hero__info">
            <div class="nraft-plugins-hero__title-row">
              <span class="nraft-plugins-hero__title">
                <PuzzleIcon size={18} />
                <span>插件市場 (Plugin Marketplace)</span>
              </span>
              <span
                data-testid="plugin-marketplace-stats"
                class="nraft-plugins-hero__stats"
              >
                已安裝 {installedCount} · 啟用中 {activeCount}
              </span>
            </div>
            <div class="nraft-plugins-hero__subtitle">
              零重整熱插拔擴充編輯器微件、`/` 斜線指令、AI 助理快捷技能與外部匯出整合，狀態自動同步至雲端。
            </div>
          </div>

          <button
            type="button"
            data-testid="open-custom-plugin-modal-btn"
            class="nraft-plugins-hero__cta"
            onClick={() => {
              playUISound('click');
              setCustomError('');
              setShowCustomModal((v) => !v);
            }}
          >
            {showCustomModal ? <CloseIcon size={14} /> : <PlusIcon size={14} />}
            <span>{showCustomModal ? '收起自訂插件面板' : '新增 / 匯入自訂插件'}</span>
          </button>
        </div>

        {/* 自訂插件雙模式建立 / JSON 匯入面板 */}
        {showCustomModal && (
          <div
            class="nraft-custom-plugin-panel nraft-plugins-custom-panel"
            data-testid="custom-plugin-modal"
          >
            <div class="nraft-plugins-custom-panel__header">
              <strong class="nraft-plugins-custom-panel__title">
                <PuzzleIcon size={16} />
                <span>建立或匯入宣告式自訂插件（零 eval 安全沙箱）</span>
              </strong>
              <div class="nraft-plugins-custom-panel__modes">
                <button
                  type="button"
                  data-testid="custom-plugin-mode-form"
                  class={`nraft-plugins-mode-btn ${customModalMode === 'form' ? 'is-active' : ''}`}
                  onClick={() => setCustomModalMode('form')}
                >
                  視覺化表單建立
                </button>
                <button
                  type="button"
                  data-testid="custom-plugin-mode-json"
                  class={`nraft-plugins-mode-btn ${customModalMode === 'json' ? 'is-active' : ''}`}
                  onClick={() => setCustomModalMode('json')}
                >
                  JSON Manifest 匯入
                </button>
              </div>
            </div>

            {customError && (
              <div
                data-testid="custom-plugin-error"
                class="nraft-plugins-error-banner"
                role="alert"
              >
                <AlertTriangleIcon size={14} />
                <span>{customError}</span>
              </div>
            )}

            {customModalMode === 'form' ? (
              <form onSubmit={handleCreateCustomFromForm} class="nraft-plugins-custom-form">
                <div class="nraft-plugins-form-row nraft-plugins-form-row--meta">
                  <div class="nraft-settings-field">
                    <label>圖示</label>
                    <input
                      type="text"
                      value={customIcon}
                      onInput={(e) => setCustomIcon((e.target as HTMLInputElement).value)}
                      placeholder="puzzle"
                    />
                  </div>
                  <div class="nraft-settings-field">
                    <label>插件名稱 *</label>
                    <input
                      type="text"
                      data-testid="custom-plugin-name-input"
                      required
                      value={customName}
                      onInput={(e) => setCustomName((e.target as HTMLInputElement).value)}
                      placeholder="例如：部門週報與 AI 摘要器"
                    />
                  </div>
                  <div class="nraft-settings-field">
                    <label>分類</label>
                    <select
                      class="nraft-settings-select"
                      value={customCategory}
                      onChange={(e) =>
                        setCustomCategory((e.target as HTMLSelectElement).value as PluginCategory)
                      }
                    >
                      <option value="templates">結構範本</option>
                      <option value="ai">AI 助理技能</option>
                      <option value="editor">編輯器強化</option>
                      <option value="export">匯出與整合</option>
                    </select>
                  </div>
                </div>

                <div class="nraft-settings-field">
                  <label>功能簡介</label>
                  <input
                    type="text"
                    data-testid="custom-plugin-desc-input"
                    value={customDesc}
                    onInput={(e) => setCustomDesc((e.target as HTMLInputElement).value)}
                    placeholder="簡述此插件提供的斜線範本、AI 技能或 Webhook 整合用途"
                  />
                </div>

                <div class="nraft-plugins-form-row nraft-plugins-form-row--two">
                  <div class="nraft-settings-field">
                    <label>斜線指令觸發詞（選填，免填 /）</label>
                    <input
                      type="text"
                      data-testid="custom-plugin-slash-input"
                      value={customSlashCmd}
                      onInput={(e) => setCustomSlashCmd((e.target as HTMLInputElement).value)}
                      placeholder="例如：weekly-sync（在編輯器輸入 /weekly-sync 觸發）"
                    />
                  </div>
                  <div class="nraft-settings-field">
                    <label>自訂 Webhook URL（選填，顯示於匯出選單）</label>
                    <input
                      type="text"
                      data-testid="custom-plugin-webhook-input"
                      value={customWebhookUrl}
                      onInput={(e) => setCustomWebhookUrl((e.target as HTMLInputElement).value)}
                      placeholder="https://hooks.slack.com/..."
                    />
                  </div>
                </div>

                {customSlashCmd.trim() && (
                  <div class="nraft-settings-field">
                    <label>斜線指令展開區塊內容（每行自動轉為標題 `##`、待辦 `- [ ]` 或清單 `-`）</label>
                    <textarea
                      rows={3}
                      data-testid="custom-plugin-template-textarea"
                      class="nraft-ai-system-textarea"
                      value={customTemplateText}
                      onInput={(e) => setCustomTemplateText((e.target as HTMLTextAreaElement).value)}
                    />
                  </div>
                )}

                <div class="nraft-plugins-form-row nraft-plugins-form-row--ai">
                  <div class="nraft-settings-field">
                    <label>AI 快捷技能按鈕名稱（選填）</label>
                    <input
                      type="text"
                      data-testid="custom-plugin-ai-label-input"
                      value={customAiLabel}
                      onInput={(e) => setCustomAiLabel((e.target as HTMLInputElement).value)}
                      placeholder="例如：提煉週報重點"
                    />
                  </div>
                  <div class="nraft-settings-field">
                    <label>AI 技能執行 Prompt（選填）</label>
                    <input
                      type="text"
                      data-testid="custom-plugin-ai-prompt-input"
                      value={customAiPrompt}
                      onInput={(e) => setCustomAiPrompt((e.target as HTMLInputElement).value)}
                      placeholder="例如：請將此份文件整理為本週關鍵成果、風險阻礙與下週計畫三段式摘要"
                    />
                  </div>
                </div>

                <div class="nraft-plugins-custom-actions">
                  <button
                    type="button"
                    class="nraft-settings-secondary-btn"
                    onClick={() => setShowCustomModal(false)}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    data-testid="custom-plugin-submit-btn"
                    class="nraft-settings-save-btn"
                  >
                    建立並啟用自訂插件
                  </button>
                </div>
              </form>
            ) : (
              <div class="nraft-plugins-custom-json">
                <div class="nraft-plugins-custom-json__hint">
                  貼上符合 `CustomPluginManifest` 規格的 JSON 設定即可一鍵安裝至工作區：
                </div>
                <textarea
                  rows={10}
                  data-testid="custom-plugin-json-textarea"
                  class="nraft-ai-system-textarea nraft-plugins-json-textarea"
                  value={customJsonInput}
                  onInput={(e) => setCustomJsonInput((e.target as HTMLTextAreaElement).value)}
                />
                <div class="nraft-plugins-custom-json__footer">
                  <button
                    type="button"
                    class="nraft-settings-secondary-btn"
                    onClick={() => setCustomJsonInput(SAMPLE_CUSTOM_MANIFEST_JSON)}
                  >
                    載入範例 JSON
                  </button>
                  <div class="nraft-plugins-custom-actions">
                    <button
                      type="button"
                      class="nraft-settings-secondary-btn"
                      onClick={() => setShowCustomModal(false)}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      data-testid="custom-plugin-import-json-btn"
                      class="nraft-settings-save-btn"
                      onClick={handleImportCustomFromJson}
                    >
                      匯入並安裝 JSON 插件
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 圓角膠囊搜尋列與 7 大分類篩選晶片 */}
        <div class="nraft-plugins-toolbar">
          <div class="nraft-plugins-search-wrap">
            <SearchIcon size={15} class="nraft-plugins-search-icon" />
            <input
              type="search"
              data-testid="plugin-marketplace-search"
              class="nraft-plugins-search-input"
              placeholder="搜尋插件名稱、功能描述或 /斜線指令 (如 /okr, /sprint, 番茄鐘, Obsidian)..."
              value={searchQuery}
              onInput={(e) => setSearchQuery((e.target as HTMLInputElement).value)}
            />
          </div>

          <div class="nraft-plugin-categories nraft-plugins-categories" role="tablist" aria-label="插件分類篩選">
            {PLUGIN_CATEGORIES.map((cat) => {
              const isSelected = selectedCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  data-testid={`plugin-category-tab-${cat.id}`}
                  class={`nraft-plugins-cat-chip ${isSelected ? 'is-active' : ''}`}
                  onClick={() => {
                    playUISound('click');
                    setSelectedCategory(cat.id);
                  }}
                >
                  <span class="nraft-plugins-cat-chip__icon" aria-hidden="true">
                    <LineIcon value={cat.icon} size={14} />
                  </span>
                  <span>{cat.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 插件雙欄卡片牆 */}
        <div
          class="nraft-plugin-cards-grid nraft-plugins-grid"
          data-testid="plugin-cards-grid"
        >
          {filteredPlugins.length === 0 ? (
            <div class="nraft-plugins-empty">
              找不到符合條件的插件，請嘗試切換分類或建立自訂插件。
            </div>
          ) : (
            filteredPlugins.map((plugin) => {
              const installed = isPluginInstalled(plugin.id);
              const active = isPluginActive(plugin.id);
              const isActivating = activatingPluginId === plugin.id;
              const entitlement = entitlements[plugin.id];
              const gateError = gateErrors[plugin.id];
              const isConfigOpen = expandedConfigPluginId === plugin.id;
              const pluginCfg = getPluginConfig(plugin.id);
              const hasSettings =
                (Array.isArray(plugin.settingsSchema) && plugin.settingsSchema.length > 0) ||
                plugin.id === 'webhook-mcp-connector';

              return (
                <div
                  key={plugin.id}
                  class={`nraft-plugin-card ${active ? 'nraft-plugin-card--active' : ''} ${
                    isConfigOpen ? 'nraft-plugin-card--expanded' : ''
                  }`}
                  data-testid={`plugin-card-${plugin.id}`}
                >
                  <div class="nraft-plugin-card__header">
                    <div class="nraft-plugin-card__lead">
                      <div class="nraft-plugin-card__icon-box" aria-hidden="true">
                        <LineIcon value={plugin.icon} size={20} />
                      </div>
                      <div class="nraft-plugin-card__meta">
                        <div class="nraft-plugin-card__title-row">
                          <strong class="nraft-plugin-card__name">
                            {plugin.name}
                          </strong>
                          <span class="nraft-plugin-card__version">
                            v{plugin.version}
                          </span>
                          {plugin.badge && (
                            <span
                              class={`nraft-plugin-card__badge ${
                                plugin.isCustom ? 'nraft-plugin-card__badge--custom' : ''
                              }`}
                            >
                              {plugin.badge}
                            </span>
                          )}
                        </div>

                        <p class="nraft-plugin-card__desc">
                          {plugin.description}
                        </p>

                        <div class="nraft-plugin-card__mount-hint">
                          <MapPinIcon size={13} />
                          <span>{plugin.mountLocationHint}</span>
                        </div>

                        {installed && plugin.requiresEntitlement && entitlement && (
                          <div
                            class="nraft-plugin-card__entitlement-row"
                            data-testid={`plugin-entitlement-badge-${plugin.id}`}
                          >
                            <span class="nraft-plugin-card__badge">
                              {formatEntitlementBadge(entitlement)}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* 右側安裝 / 啟用開關 / 設定 / 移除按鈕區 */}
                    <div class="nraft-plugin-card__actions">
                      {!installed ? (
                        <button
                          type="button"
                          data-testid={`plugin-install-btn-${plugin.id}`}
                          class="nraft-plugins-install-btn"
                          disabled={isActivating}
                          onClick={() => {
                            void handleInstall(plugin);
                          }}
                        >
                          {isActivating ? '驗證授權中...' : '安裝插件'}
                        </button>
                      ) : (
                        <div class="nraft-plugin-card__installed-controls">
                          <label
                            class="nui-ios-switch nraft-plugins-switch"
                            title={active ? '點擊停用插件' : '點擊啟用插件'}
                          >
                            <input
                              type="checkbox"
                              data-testid={`plugin-toggle-switch-${plugin.id}`}
                              checked={active}
                              disabled={isActivating}
                              onChange={() => {
                                void handleToggle(plugin);
                              }}
                            />
                            <span class="nui-ios-slider" />
                          </label>

                          {hasSettings && (
                            <button
                              type="button"
                              data-testid={`plugin-config-btn-${plugin.id}`}
                              class={`nraft-plugins-chip-btn ${isConfigOpen ? 'is-open' : ''}`}
                              onClick={() =>
                                setExpandedConfigPluginId(isConfigOpen ? null : plugin.id)
                              }
                            >
                              <SettingsIcon size={13} />
                              <span>設定</span>
                            </button>
                          )}

                          {plugin.isCustom && (
                            <button
                              type="button"
                              data-testid={`plugin-export-json-btn-${plugin.id}`}
                              class="nraft-plugins-chip-btn"
                              onClick={() => {
                                const json = exportCustomPluginToJSON(plugin.id);
                                void copyTextWithFallback(json).then(() => {
                                  toastMessage.value = {
                                    text: `已複製「${plugin.name}」JSON Manifest 至剪貼簿`,
                                  };
                                });
                              }}
                            >
                              <CopyIcon size={13} />
                              <span>匯出 JSON</span>
                            </button>
                          )}

                          <button
                            type="button"
                            data-testid={`plugin-uninstall-btn-${plugin.id}`}
                            class="nraft-plugins-chip-btn nraft-plugins-chip-btn--danger"
                            onClick={() => handleUninstall(plugin)}
                          >
                            <TrashIcon size={13} />
                            <span>移除</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* 啟用資格守門失敗提示（402 / TRIAL_ALREADY_CLAIMED 等，附快速跳轉 AI BYOK 設定） */}
                  {gateError && (
                    <div
                      class="nraft-plugins-error-banner"
                      data-testid={`plugin-entitlement-error-${plugin.id}`}
                      role="alert"
                    >
                      <AlertTriangleIcon size={14} />
                      <span>{gateError.message}</span>
                      <button
                        type="button"
                        class="nraft-settings-secondary-btn"
                        data-testid={`plugin-entitlement-byok-btn-${plugin.id}`}
                        onClick={() => {
                          playUISound('click');
                          settingsTargetMenu.value = 'ai';
                        }}
                      >
                        前往設定 BYOK AI 金鑰
                      </button>
                    </div>
                  )}

                  {/* 插件參數設定展開面板（展開時卡片以 .nraft-plugin-card--expanded 橫跨全欄） */}
                  {installed && isConfigOpen && hasSettings && (
                    <div
                      data-testid={`plugin-config-panel-${plugin.id}`}
                      class="nraft-plugins-config-panel"
                    >
                      <div class="nraft-plugins-config-panel__title">
                        <SettingsIcon size={15} />
                        <span>{plugin.name} — 插件參數配置</span>
                      </div>

                      {plugin.settingsSchema?.map((field) => {
                        const val =
                          pluginCfg[field.key] !== undefined
                            ? pluginCfg[field.key]
                            : field.defaultValue;
                        return (
                          <div key={field.key} class="nraft-plugins-config-row">
                            <div class="nraft-plugins-config-row__info">
                              <div class="nraft-plugins-config-row__label">
                                {field.label}
                              </div>
                              {field.description && (
                                <div class="nraft-plugins-config-row__desc">
                                  {field.description}
                                </div>
                              )}
                            </div>

                            {field.type === 'boolean' && (
                              <label class="nui-ios-switch nraft-plugins-switch">
                                <input
                                  type="checkbox"
                                  data-testid={`plugin-setting-${plugin.id}-${field.key}`}
                                  checked={Boolean(val)}
                                  onChange={(e) =>
                                    updatePluginConfig(plugin.id, {
                                      [field.key]: (e.target as HTMLInputElement).checked,
                                    })
                                  }
                                />
                                <span class="nui-ios-slider" />
                              </label>
                            )}

                            {field.type === 'number' && (
                              <input
                                type="number"
                                data-testid={`plugin-setting-${plugin.id}-${field.key}`}
                                class="nraft-plugins-config-input nraft-plugins-config-input--num"
                                value={val}
                                onInput={(e) => {
                                  const num = Number((e.target as HTMLInputElement).value);
                                  if (Number.isFinite(num) && num > 0) {
                                    updatePluginConfig(plugin.id, { [field.key]: num });
                                  }
                                }}
                              />
                            )}

                            {field.type === 'text' && (
                              <input
                                type="text"
                                data-testid={`plugin-setting-${plugin.id}-${field.key}`}
                                class="nraft-plugins-config-input nraft-plugins-config-input--text"
                                value={val || ''}
                                placeholder={field.placeholder || ''}
                                onInput={(e) =>
                                  updatePluginConfig(plugin.id, {
                                    [field.key]: (e.target as HTMLInputElement).value,
                                  })
                                }
                              />
                            )}

                            {field.type === 'select' && (
                              <select
                                data-testid={`plugin-setting-${plugin.id}-${field.key}`}
                                class="nraft-settings-select"
                                value={String(val)}
                                onChange={(e) =>
                                  updatePluginConfig(plugin.id, {
                                    [field.key]: (e.target as HTMLSelectElement).value,
                                  })
                                }
                              >
                                {field.options?.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>
                        );
                      })}

                      {plugin.id === 'webhook-mcp-connector' && (
                        <div class="nraft-plugins-mcp-box">
                          <div class="nraft-plugins-mcp-box__header">
                            <span class="nraft-plugins-mcp-box__label">
                              Claude Desktop / Cursor MCP JSON-RPC 2.0 端點配置：
                            </span>
                            <button
                              type="button"
                              data-testid="copy-mcp-config-btn"
                              class="nraft-settings-secondary-btn nraft-plugins-mcp-copy-btn"
                              onClick={() => {
                                void copyTextWithFallback(mcpSnippet).then(() => {
                                  toastMessage.value = {
                                    text: '已複製 MCP JSON-RPC 2.0 設定檔至剪貼簿！',
                                  };
                                });
                              }}
                            >
                              <CopyIcon size={13} />
                              <span>一鍵複製 MCP 設定</span>
                            </button>
                          </div>
                          <pre class="nraft-plugins-mcp-code">
                            <code>{mcpSnippet}</code>
                          </pre>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
