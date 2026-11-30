import { h } from 'preact';
import { useState, useMemo } from 'preact/hooks';
import {
  CustomPluginBlockTemplate,
  PluginCatalogItem,
  PluginCategory,
} from '../../types';
import { PLUGIN_CATEGORIES } from '../../plugins/catalog';
import {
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
import { appTheme, toastMessage } from '../../state/ui';
import { playUISound } from '../../utils/soundHaptics';
import { copyTextWithFallback } from '../../utils/inlineMarkdown';
import {
  AlertTriangleIcon,
  LineIcon,
  MapPinIcon,
  PuzzleIcon,
  SettingsIcon,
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
  const themeVal = appTheme.value;
  const isDark =
    themeVal === 'dark' ||
    (typeof document !== 'undefined' &&
      document.documentElement.classList.contains('dark-theme'));

  const palette = {
    title: isDark ? '#f8fafc' : '#0f172a',
    textSecondary: isDark ? '#cbd5e1' : '#334155',
    textMuted: isDark ? '#94a3b8' : '#64748b',
    accentText: isDark ? '#34d399' : '#059669',
    cardBg: isDark ? 'rgba(24, 24, 27, 0.85)' : '#ffffff',
    cardActiveBg: isDark ? 'rgba(39, 39, 42, 0.92)' : '#f8fafc',
    cardBorder: isDark ? '1px solid rgba(255, 255, 255, 0.1)' : '1px solid #e2e8f0',
    cardActiveBorder: isDark
      ? '1px solid rgba(46, 184, 138, 0.45)'
      : '1px solid rgba(16, 185, 129, 0.55)',
    modalBg: isDark ? 'rgba(15, 23, 42, 0.88)' : '#f8fafc',
    inputBg: isDark ? '#18181b' : '#ffffff',
    inputBorder: isDark ? '1px solid rgba(255, 255, 255, 0.18)' : '1px solid #cbd5e1',
    pillBg: isDark ? 'rgba(39, 39, 42, 0.7)' : '#f1f5f9',
    pillBorder: isDark ? '1px solid rgba(255, 255, 255, 0.12)' : '1px solid #cbd5e1',
    pillText: isDark ? '#cbd5e1' : '#334155',
    subPanelBg: isDark ? 'rgba(9, 13, 22, 0.8)' : '#f1f5f9',
    subPanelBorder: isDark ? '1px solid rgba(255, 255, 255, 0.1)' : '1px solid #cbd5e1',
    btnGhostBg: isDark ? 'rgba(255, 255, 255, 0.08)' : '#e2e8f0',
    btnGhostBorder: isDark ? '1px solid rgba(255, 255, 255, 0.16)' : '1px solid #cbd5e1',
    btnGhostText: isDark ? '#e2e8f0' : '#1e293b',
    iconBoxBg: isDark ? 'rgba(255, 255, 255, 0.07)' : '#f1f5f9',
  };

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
    '## 📌 專案檢查點\n- [ ] 完成需求規格確認\n- [ ] 完成技術架構評審'
  );
  const [customAiLabel, setCustomAiLabel] = useState('');
  const [customAiPrompt, setCustomAiPrompt] = useState('');
  const [customWebhookUrl, setCustomWebhookUrl] = useState('');
  const [customJsonInput, setCustomJsonInput] = useState(SAMPLE_CUSTOM_MANIFEST_JSON);
  const [customError, setCustomError] = useState('');

  const allPlugins = useMemo(
    () => getAllCatalogPlugins(),
    [installedMap, customList]
  );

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

  const handleInstall = (plugin: PluginCatalogItem) => {
    playUISound('complete');
    installPlugin(plugin.id);
    toastMessage.value = {
      text: `已安裝並啟用「${plugin.name}」！(${plugin.mountLocationHint})`,
    };
  };

  const handleToggle = (plugin: PluginCatalogItem) => {
    playUISound('click');
    const nextEnabled = togglePluginEnabled(plugin.id);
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
    <div class="nraft-settings-section-view" data-testid="plugin-marketplace-section">
      {/* 1. 保留頂部原有的 3 條雲端整合狀態列（100% 向後相容既有測試與視覺） */}
      <div class="nraft-settings-list-card">
        <div class="nraft-settings-list-row">
          <div>
            <div class="nraft-settings-list-row__title">Cloudflare R2 雲端儲存</div>
            <div style={{ fontSize: '0.78rem', color: '#94a3b8', marginTop: '2px' }}>
              自動同步公開靜態站點與工作區插件設定
            </div>
          </div>
          <span style={{ color: '#2eb88a', fontSize: '0.85rem', fontWeight: 600 }}>已連線</span>
        </div>
        <div class="nraft-settings-list-divider" />
        <div class="nraft-settings-list-row">
          <div>
            <div class="nraft-settings-list-row__title">Fly.io 邊緣容器運算</div>
            <div style={{ fontSize: '0.78rem', color: '#94a3b8', marginTop: '2px' }}>
              全球東京 nrt 機房
            </div>
          </div>
          <span style={{ color: '#2eb88a', fontSize: '0.85rem', fontWeight: 600 }}>已連線</span>
        </div>
        <div class="nraft-settings-list-divider" />
        <div class="nraft-settings-list-row">
          <div>
            <div class="nraft-settings-list-row__title">Notion / Markdown 匯出入</div>
            <div style={{ fontSize: '0.78rem', color: '#94a3b8', marginTop: '2px' }}>
              原生相容 Markdown 結構
            </div>
          </div>
          <span style={{ color: '#2eb88a', fontSize: '0.85rem', fontWeight: 600 }}>就緒</span>
        </div>
      </div>

      {/* 2. 插件市場核心專區 */}
      <div
        class="nraft-plugin-marketplace-container"
        style={{
          marginTop: '22px',
          display: 'flex',
          flexDirection: 'column',
          gap: '16px',
        }}
      >
        {/* 頂部橫幅與新增自訂插件按鈕 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '12px',
            padding: '18px 20px',
            borderRadius: '14px',
            background:
              'linear-gradient(135deg, rgba(46, 184, 138, 0.16) 0%, rgba(59, 130, 246, 0.12) 100%)',
            border: '1px solid rgba(46, 184, 138, 0.35)',
          }}
        >
          <div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                fontSize: '1.08rem',
                fontWeight: 800,
                color: palette.title,
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}><PuzzleIcon size={18} /><span>插件市場 (Plugin Marketplace)</span></span>
              <span
                data-testid="plugin-marketplace-stats"
                style={{
                  fontSize: '0.75rem',
                  padding: '2px 9px',
                  borderRadius: '999px',
                  background: 'rgba(16, 185, 129, 0.2)',
                  color: palette.accentText,
                  fontWeight: 700,
                }}
              >
                已安裝 {installedCount} · 啟用中 {activeCount}
              </span>
            </div>
            <div style={{ fontSize: '0.82rem', color: palette.textSecondary, marginTop: '4px' }}>
              零重整熱插拔擴充編輯器微件、`/` 斜線指令、AI 助理快捷技能與外部匯出整合，狀態自動同步至雲端。
            </div>
          </div>

          <button
            type="button"
            data-testid="open-custom-plugin-modal-btn"
            onClick={() => {
              playUISound('click');
              setCustomError('');
              setShowCustomModal((v) => !v);
            }}
            style={{
              padding: '8px 15px',
              borderRadius: '10px',
              border: '1px solid rgba(46, 184, 138, 0.45)',
              background: '#2eb88a',
              color: '#ffffff',
              fontSize: '0.83rem',
              fontWeight: 700,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            <span>{showCustomModal ? '✕ 收起自訂插件面板' : '+ 新增 / 匯入自訂插件'}</span>
          </button>
        </div>

        {/* 自訂插件雙模式建立 / JSON 匯入面板 */}
        {showCustomModal && (
          <div
            class="nraft-custom-plugin-panel"
            data-testid="custom-plugin-modal"
            style={{
              padding: '18px',
              borderRadius: '14px',
              border: '1px solid rgba(59, 130, 246, 0.4)',
              background: palette.modalBg,
              color: palette.title,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: '14px',
                flexWrap: 'wrap',
                gap: '8px',
              }}
            >
              <strong style={{ color: palette.title, fontSize: '0.96rem' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '7px' }}><PuzzleIcon size={16} /><span>建立或匯入宣告式自訂插件（零 eval 安全沙箱）</span></span>
              </strong>
              <div style={{ display: 'flex', gap: '6px' }}>
                <button
                  type="button"
                  data-testid="custom-plugin-mode-form"
                  onClick={() => setCustomModalMode('form')}
                  style={{
                    padding: '5px 12px',
                    borderRadius: '8px',
                    border: 'none',
                    background: customModalMode === 'form' ? '#2eb88a' : palette.btnGhostBg,
                    color: customModalMode === 'form' ? '#ffffff' : palette.btnGhostText,
                    fontSize: '0.78rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  視覺化表單建立
                </button>
                <button
                  type="button"
                  data-testid="custom-plugin-mode-json"
                  onClick={() => setCustomModalMode('json')}
                  style={{
                    padding: '5px 12px',
                    borderRadius: '8px',
                    border: 'none',
                    background: customModalMode === 'json' ? '#2eb88a' : palette.btnGhostBg,
                    color: customModalMode === 'json' ? '#ffffff' : palette.btnGhostText,
                    fontSize: '0.78rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  JSON Manifest 匯入
                </button>
              </div>
            </div>

            {customError && (
              <div
                data-testid="custom-plugin-error"
                style={{
                  padding: '8px 12px',
                  borderRadius: '8px',
                  background: 'rgba(239, 68, 68, 0.16)',
                  border: '1px solid rgba(239, 68, 68, 0.4)',
                  color: '#fca5a5',
                  fontSize: '0.8rem',
                  marginBottom: '12px',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}><AlertTriangleIcon size={14} /><span>{customError}</span></span>
              </div>
            )}

            {customModalMode === 'form' ? (
              <form onSubmit={handleCreateCustomFromForm} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '80px 1fr 150px', gap: '10px' }}>
                  <div class="nraft-settings-field" style={{ margin: 0 }}>
                    <label>圖示</label>
                    <input
                      type="text"
                      value={customIcon}
                      onInput={(e) => setCustomIcon((e.target as HTMLInputElement).value)}
                      placeholder="puzzle"
                    />
                  </div>
                  <div class="nraft-settings-field" style={{ margin: 0 }}>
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
                  <div class="nraft-settings-field" style={{ margin: 0 }}>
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

                <div class="nraft-settings-field" style={{ margin: 0 }}>
                  <label>功能簡介</label>
                  <input
                    type="text"
                    data-testid="custom-plugin-desc-input"
                    value={customDesc}
                    onInput={(e) => setCustomDesc((e.target as HTMLInputElement).value)}
                    placeholder="簡述此插件提供的斜線範本、AI 技能或 Webhook 整合用途"
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                  <div class="nraft-settings-field" style={{ margin: 0 }}>
                    <label>斜線指令觸發詞（選填，免填 /）</label>
                    <input
                      type="text"
                      data-testid="custom-plugin-slash-input"
                      value={customSlashCmd}
                      onInput={(e) => setCustomSlashCmd((e.target as HTMLInputElement).value)}
                      placeholder="例如：weekly-sync（在編輯器輸入 /weekly-sync 觸發）"
                    />
                  </div>
                  <div class="nraft-settings-field" style={{ margin: 0 }}>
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
                  <div class="nraft-settings-field" style={{ margin: 0 }}>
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

                <div style={{ display: 'grid', gridTemplateColumns: '180px 1fr', gap: '10px' }}>
                  <div class="nraft-settings-field" style={{ margin: 0 }}>
                    <label>AI 快捷技能按鈕名稱（選填）</label>
                    <input
                      type="text"
                      data-testid="custom-plugin-ai-label-input"
                      value={customAiLabel}
                      onInput={(e) => setCustomAiLabel((e.target as HTMLInputElement).value)}
                      placeholder="例如：📌 提煉週報重點"
                    />
                  </div>
                  <div class="nraft-settings-field" style={{ margin: 0 }}>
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

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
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
                    style={{ marginTop: 0 }}
                  >
                    建立並啟用自訂插件
                  </button>
                </div>
              </form>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div style={{ fontSize: '0.8rem', color: '#94a3b8' }}>
                  貼上符合 `CustomPluginManifest` 規格的 JSON 設定即可一鍵安裝至工作區：
                </div>
                <textarea
                  rows={10}
                  data-testid="custom-plugin-json-textarea"
                  class="nraft-ai-system-textarea"
                  style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.78rem' }}
                  value={customJsonInput}
                  onInput={(e) => setCustomJsonInput((e.target as HTMLTextAreaElement).value)}
                />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <button
                    type="button"
                    class="nraft-settings-secondary-btn"
                    onClick={() => setCustomJsonInput(SAMPLE_CUSTOM_MANIFEST_JSON)}
                  >
                    載入範例 JSON
                  </button>
                  <div style={{ display: 'flex', gap: '8px' }}>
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
                      style={{ marginTop: 0 }}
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

        {/* 搜尋框與 7 大分類篩選膠囊 */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <input
            type="search"
            data-testid="plugin-marketplace-search"
            placeholder="搜尋插件名稱、功能描述或 /斜線指令 (如 /okr, /sprint, 番茄鐘, Obsidian)..."
            value={searchQuery}
            onInput={(e) => setSearchQuery((e.target as HTMLInputElement).value)}
            style={{
              width: '100%',
              padding: '10px 14px',
              borderRadius: '10px',
              border: palette.inputBorder,
              background: palette.inputBg,
              color: palette.title,
              fontSize: '0.86rem',
            }}
          />

          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '6px',
            }}
          >
            {PLUGIN_CATEGORIES.map((cat) => {
              const isSelected = selectedCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  data-testid={`plugin-category-tab-${cat.id}`}
                  onClick={() => {
                    playUISound('click');
                    setSelectedCategory(cat.id);
                  }}
                  style={{
                    padding: '6px 12px',
                    borderRadius: '999px',
                    border: isSelected ? '1px solid #2eb88a' : palette.pillBorder,
                    background: isSelected ? 'rgba(46, 184, 138, 0.2)' : palette.pillBg,
                    color: isSelected ? palette.accentText : palette.pillText,
                    fontSize: '0.78rem',
                    fontWeight: isSelected ? 700 : 500,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center' }}><LineIcon value={cat.icon} size={14} /></span>
                  <span>{cat.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 插件卡片列表 */}
        <div
          class="nraft-plugin-cards-grid"
          data-testid="plugin-cards-grid"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          {filteredPlugins.length === 0 ? (
            <div
              style={{
                padding: '32px',
                textAlign: 'center',
                color: palette.textMuted,
                background: palette.pillBg,
                borderRadius: '12px',
                fontSize: '0.88rem',
              }}
            >
              找不到符合條件的插件，請嘗試切換分類或建立自訂插件。
            </div>
          ) : (
            filteredPlugins.map((plugin) => {
              const installed = isPluginInstalled(plugin.id);
              const active = isPluginActive(plugin.id);
              const isConfigOpen = expandedConfigPluginId === plugin.id;
              const pluginCfg = getPluginConfig(plugin.id);
              const hasSettings =
                (Array.isArray(plugin.settingsSchema) && plugin.settingsSchema.length > 0) ||
                plugin.id === 'webhook-mcp-connector';

              return (
                <div
                  key={plugin.id}
                  class="nraft-plugin-card"
                  data-testid={`plugin-card-${plugin.id}`}
                  style={{
                    padding: '16px 18px',
                    borderRadius: '14px',
                    background: active ? palette.cardActiveBg : palette.cardBg,
                    border: active ? palette.cardActiveBorder : palette.cardBorder,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '12px',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      justifyContent: 'space-between',
                      gap: '14px',
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ display: 'flex', gap: '12px', flex: 1, minWidth: '240px' }}>
                      <div
                        style={{
                          width: '42px',
                          height: '42px',
                          borderRadius: '11px',
                          background: palette.iconBoxBg,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: '1.35rem',
                          flexShrink: 0,
                        }}
                      >
                        <LineIcon value={plugin.icon} size={20} />
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <strong style={{ color: palette.title, fontSize: '0.95rem' }}>
                            {plugin.name}
                          </strong>
                          <span
                            style={{
                              fontSize: '0.7rem',
                              padding: '1px 7px',
                              borderRadius: '6px',
                              background: palette.btnGhostBg,
                              color: palette.textMuted,
                            }}
                          >
                            v{plugin.version}
                          </span>
                          {plugin.badge && (
                            <span
                              style={{
                                fontSize: '0.7rem',
                                padding: '1px 8px',
                                borderRadius: '999px',
                                background: plugin.isCustom
                                  ? 'rgba(139, 92, 246, 0.18)'
                                  : 'rgba(46, 184, 138, 0.18)',
                                color: plugin.isCustom
                                  ? isDark
                                    ? '#c4b5fd'
                                    : '#6d28d9'
                                  : palette.accentText,
                                fontWeight: 700,
                              }}
                            >
                              {plugin.badge}
                            </span>
                          )}
                        </div>

                        <p
                          style={{
                            margin: 0,
                            fontSize: '0.82rem',
                            color: palette.textSecondary,
                            lineHeight: 1.5,
                          }}
                        >
                          {plugin.description}
                        </p>

                        <div
                          style={{
                            fontSize: '0.75rem',
                            color: palette.accentText,
                            fontWeight: 600,
                            marginTop: '2px',
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}><MapPinIcon size={13} /><span>{plugin.mountLocationHint}</span></span>
                        </div>
                      </div>
                    </div>

                    {/* 右側安裝 / 啟用開關 / 設定 / 移除按鈕區 */}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        flexShrink: 0,
                      }}
                    >
                      {!installed ? (
                        <button
                          type="button"
                          data-testid={`plugin-install-btn-${plugin.id}`}
                          onClick={() => handleInstall(plugin)}
                          style={{
                            padding: '7px 15px',
                            borderRadius: '9px',
                            border: 'none',
                            background: '#2eb88a',
                            color: '#ffffff',
                            fontSize: '0.8rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          安裝插件
                        </button>
                      ) : (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <label
                            class="nui-ios-switch"
                            title={active ? '點擊停用插件' : '點擊啟用插件'}
                          >
                            <input
                              type="checkbox"
                              data-testid={`plugin-toggle-switch-${plugin.id}`}
                              checked={active}
                              onChange={() => handleToggle(plugin)}
                            />
                            <span class="nui-ios-slider" />
                          </label>

                          {hasSettings && (
                            <button
                              type="button"
                              data-testid={`plugin-config-btn-${plugin.id}`}
                              onClick={() =>
                                setExpandedConfigPluginId(isConfigOpen ? null : plugin.id)
                              }
                              style={{
                                padding: '5px 10px',
                                borderRadius: '8px',
                                border: palette.btnGhostBorder,
                                background: isConfigOpen
                                  ? 'rgba(59, 130, 246, 0.2)'
                                  : palette.btnGhostBg,
                                color: palette.btnGhostText,
                                fontSize: '0.76rem',
                                fontWeight: 600,
                                cursor: 'pointer',
                              }}
                            >
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}><SettingsIcon size={13} /><span>設定</span></span>
                            </button>
                          )}

                          {plugin.isCustom && (
                            <button
                              type="button"
                              data-testid={`plugin-export-json-btn-${plugin.id}`}
                              onClick={() => {
                                const json = exportCustomPluginToJSON(plugin.id);
                                void copyTextWithFallback(json).then(() => {
                                  toastMessage.value = {
                                    text: `已複製「${plugin.name}」JSON Manifest 至剪貼簿`,
                                  };
                                });
                              }}
                              style={{
                                padding: '5px 10px',
                                borderRadius: '8px',
                                border: palette.btnGhostBorder,
                                background: palette.btnGhostBg,
                                color: palette.btnGhostText,
                                fontSize: '0.76rem',
                                cursor: 'pointer',
                              }}
                            >
                              匯出 JSON
                            </button>
                          )}

                          <button
                            type="button"
                            data-testid={`plugin-uninstall-btn-${plugin.id}`}
                            onClick={() => handleUninstall(plugin)}
                            style={{
                              padding: '5px 10px',
                              borderRadius: '8px',
                              border: '1px solid rgba(239, 68, 68, 0.4)',
                              background: 'transparent',
                              color: '#ef4444',
                              fontSize: '0.76rem',
                              cursor: 'pointer',
                            }}
                          >
                            移除
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* 插件參數設定展開面板 */}
                  {installed && isConfigOpen && hasSettings && (
                    <div
                      data-testid={`plugin-config-panel-${plugin.id}`}
                      style={{
                        padding: '14px 16px',
                        borderRadius: '10px',
                        background: palette.subPanelBg,
                        border: palette.subPanelBorder,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '12px',
                      }}
                    >
                      <div style={{ fontSize: '0.8rem', fontWeight: 700, color: palette.accentText }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}><SettingsIcon size={16} /><span>{plugin.name} — 插件參數配置</span></span>
                      </div>

                      {plugin.settingsSchema?.map((field) => {
                        const val =
                          pluginCfg[field.key] !== undefined
                            ? pluginCfg[field.key]
                            : field.defaultValue;
                        return (
                          <div
                            key={field.key}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: '12px',
                              flexWrap: 'wrap',
                            }}
                          >
                            <div style={{ flex: 1, minWidth: '180px' }}>
                              <div style={{ fontSize: '0.82rem', color: palette.title, fontWeight: 600 }}>
                                {field.label}
                              </div>
                              {field.description && (
                                <div style={{ fontSize: '0.73rem', color: palette.textMuted, marginTop: '2px' }}>
                                  {field.description}
                                </div>
                              )}
                            </div>

                            {field.type === 'boolean' && (
                              <label class="nui-ios-switch">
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
                                value={val}
                                onInput={(e) => {
                                  const num = Number((e.target as HTMLInputElement).value);
                                  if (Number.isFinite(num) && num > 0) {
                                    updatePluginConfig(plugin.id, { [field.key]: num });
                                  }
                                }}
                                style={{
                                  width: '100px',
                                  padding: '6px 10px',
                                  borderRadius: '8px',
                                  border: palette.inputBorder,
                                  background: palette.inputBg,
                                  color: palette.title,
                                  fontSize: '0.82rem',
                                }}
                              />
                            )}

                            {field.type === 'text' && (
                              <input
                                type="text"
                                data-testid={`plugin-setting-${plugin.id}-${field.key}`}
                                value={val || ''}
                                placeholder={field.placeholder || ''}
                                onInput={(e) =>
                                  updatePluginConfig(plugin.id, {
                                    [field.key]: (e.target as HTMLInputElement).value,
                                  })
                                }
                                style={{
                                  flex: 1,
                                  minWidth: '220px',
                                  padding: '6px 10px',
                                  borderRadius: '8px',
                                  border: palette.inputBorder,
                                  background: palette.inputBg,
                                  color: palette.title,
                                  fontSize: '0.82rem',
                                }}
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
                        <div
                          style={{
                            marginTop: '6px',
                            paddingTop: '10px',
                            borderTop: '1px solid rgba(255,255,255,0.1)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '8px',
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                            }}
                          >
                            <span style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
                              Claude Desktop / Cursor MCP JSON-RPC 2.0 端點配置：
                            </span>
                            <button
                              type="button"
                              data-testid="copy-mcp-config-btn"
                              class="nraft-settings-secondary-btn"
                              style={{ padding: '4px 10px', fontSize: '0.74rem' }}
                              onClick={() => {
                                void copyTextWithFallback(mcpSnippet).then(() => {
                                  toastMessage.value = {
                                    text: '已複製 MCP JSON-RPC 2.0 設定檔至剪貼簿！',
                                  };
                                });
                              }}
                            >
                              一鍵複製 MCP 設定
                            </button>
                          </div>
                          <pre
                            style={{
                              margin: 0,
                              padding: '10px 12px',
                              borderRadius: '8px',
                              background: '#090d16',
                              color: '#34d399',
                              fontSize: '0.74rem',
                              overflowX: 'auto',
                            }}
                          >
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
