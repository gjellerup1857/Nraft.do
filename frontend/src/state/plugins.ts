import { signal, effect } from '@preact/signals';
import {
  Block,
  BlockType,
  CustomPluginBlockTemplate,
  CustomPluginManifest,
  Document,
  InstalledPluginState,
  PluginCatalogItem,
  PluginCategory,
  PluginEntitlementStatus,
} from '../types';
import { BUILTIN_PLUGIN_CATALOG, buildBuiltinPluginBlocks } from '../plugins/catalog';
import { currentWorkspaceId, token } from './auth';
import { workspaceMeta } from './docs';
import { activePluginId, activeTabId, activeView, openTabs } from './ui';
import { ApiService } from '../services/api';
import { formatDocumentAsMarkdown, isSafeMediaUrl } from '../utils/inlineMarkdown';

export interface PluginSlashContribution {
  id: string;
  pluginId: string;
  pluginName: string;
  title: string;
  desc: string;
  icon: string;
  type: BlockType;
  keywords: string[];
  insertBlocks?: Block[];
  pluginAction?: 'slides' | 'ai_skill' | 'mark_block';
  aiSkillPrompt?: string;
  aiSkillLabel?: string;
}

export interface PluginAISkillContribution {
  id: string;
  pluginId: string;
  label: string;
  prompt: string;
  iconText: string;
  isCustom?: boolean;
}

export interface PluginExportContribution {
  id: string;
  pluginId: string;
  label: string;
  subtitle: string;
  iconText: string;
  actionType: 'slides' | 'obsidian' | 'webhook';
  webhookUrl?: string;
  webhookSecret?: string;
}

const STORAGE_INSTALLED_PREFIX = 'nraft_installed_plugins_';
const STORAGE_CUSTOM_PREFIX = 'nraft_custom_plugins_';
const MAX_CUSTOM_MANIFEST_JSON_BYTES = 256 * 1024;
const MAX_CUSTOM_TEMPLATE_BLOCKS = 50;
const CUSTOM_PLUGIN_ID_RE = /^custom-[a-z0-9_-]{3,48}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const BUILTIN_PLUGIN_IDS = new Set(BUILTIN_PLUGIN_CATALOG.map((p) => p.id));

const ALLOWED_TEMPLATE_META_KEYS = new Set([
  'level',
  'language',
  'checked',
  'align',
  'indent',
  'ordered',
  'orderIndex',
  'bold',
  'italic',
  'strike',
  'collapsed',
  'icon',
  'calloutBg',
  'alt',
  'imageSize',
  'imageFit',
  'dividerVariant',
  'cardTitle',
  'cardExcerpt',
  'cardStyle',
  'cardTheme',
  'tableHeaders',
  'tableRows',
  'kanbanTitle',
  'kanbanColumns',
  'category',
  'schedule',
  'dueDate',
]);

const VALID_BLOCK_TYPES: Set<BlockType> = new Set([
  'heading',
  'paragraph',
  'list',
  'todo',
  'code',
  'image',
  'quote',
  'divider',
  'card',
  'page',
  'table',
  'kanban',
  'math',
  'mermaid',
  'whiteboard',
  'attachment',
  'toggle',
  'callout',
]);

function toSafeTrimmedString(val: unknown, fallback = ''): string {
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val).trim();
  return fallback;
}

function validateSafeWebhookUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new Error('Webhook URL 不得包含控制字元');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Webhook URL 格式無效');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Webhook URL 僅允許使用安全的 https:// 協定');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Webhook URL 不得包含內嵌憑證資訊');
  }
  return trimmed;
}

function stripForbiddenProtoKeys(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripForbiddenProtoKeys(item, depth + 1));
  }
  const cleanObj: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    cleanObj[key] = stripForbiddenProtoKeys((value as Record<string, unknown>)[key], depth + 1);
  }
  return cleanObj;
}

function sanitizeCustomTemplateMeta(rawMeta: unknown): Record<string, any> | undefined {
  if (!rawMeta || typeof rawMeta !== 'object' || Array.isArray(rawMeta)) {
    return undefined;
  }
  const safeMeta: Record<string, any> = {};
  for (const key of Object.keys(rawMeta as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(key) || !ALLOWED_TEMPLATE_META_KEYS.has(key)) {
      continue;
    }
    const rawVal = (rawMeta as Record<string, unknown>)[key];
    if (rawVal === undefined) continue;
    safeMeta[key] = stripForbiddenProtoKeys(rawVal);
  }
  return Object.keys(safeMeta).length > 0 ? safeMeta : undefined;
}

function sanitizeCustomTemplateBlocks(
  rawBlocks: unknown
): CustomPluginBlockTemplate[] | undefined {
  if (!Array.isArray(rawBlocks)) return undefined;
  const cleaned: CustomPluginBlockTemplate[] = [];
  for (const item of rawBlocks) {
    if (cleaned.length >= MAX_CUSTOM_TEMPLATE_BLOCKS) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rawType = toSafeTrimmedString((item as any).type, 'paragraph') as BlockType;
    const safeType: BlockType = VALID_BLOCK_TYPES.has(rawType) ? rawType : 'paragraph';
    const safeContent = toSafeTrimmedString((item as any).content, '');
    if (safeType === 'image' && !isSafeMediaUrl(safeContent)) {
      continue;
    }
    const safeMeta = sanitizeCustomTemplateMeta((item as any).meta);
    cleaned.push({
      type: safeType,
      content: safeContent,
      ...(safeMeta ? { meta: safeMeta } : {}),
    });
  }
  return cleaned;
}

export function buildDefaultPluginConfig(pluginId: string): Record<string, any> {
  const item = BUILTIN_PLUGIN_CATALOG.find((p) => p.id === pluginId);
  const cfg: Record<string, any> = {};
  if (item?.settingsSchema) {
    for (const field of item.settingsSchema) {
      cfg[field.key] = field.defaultValue;
    }
  }
  return cfg;
}

export function buildDefaultInstalledPlugins(): Record<string, InstalledPluginState> {
  const now = Date.now();
  const defaults: Record<string, InstalledPluginState> = {};
  for (const item of BUILTIN_PLUGIN_CATALOG) {
    if (item.defaultEnabled) {
      defaults[item.id] = {
        pluginId: item.id,
        enabled: true,
        config: buildDefaultPluginConfig(item.id),
        installedAt: now,
      };
    }
  }
  return defaults;
}

function getEffectiveWsId(): string {
  return currentWorkspaceId.value || workspaceMeta.value?.workspaceId || 'default';
}

function loadLocalInstalledPlugins(wsId: string): Record<string, InstalledPluginState> | null {
  try {
    const raw = localStorage.getItem(`${STORAGE_INSTALLED_PREFIX}${wsId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // ignore storage parse error
  }
  return null;
}

function loadLocalCustomPlugins(wsId: string): CustomPluginManifest[] | null {
  try {
    const raw = localStorage.getItem(`${STORAGE_CUSTOM_PREFIX}${wsId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // ignore storage parse error
  }
  return null;
}

function saveLocalPluginsSnapshot(
  wsId: string,
  installed: Record<string, InstalledPluginState>,
  custom: CustomPluginManifest[]
) {
  try {
    localStorage.setItem(`${STORAGE_INSTALLED_PREFIX}${wsId}`, JSON.stringify(installed));
    localStorage.setItem(`${STORAGE_CUSTOM_PREFIX}${wsId}`, JSON.stringify(custom));
  } catch {
    // ignore storage quota errors
  }
}

export const installedPlugins = signal<Record<string, InstalledPluginState>>(
  loadLocalInstalledPlugins(getEffectiveWsId()) ?? buildDefaultInstalledPlugins()
);

export const customPlugins = signal<CustomPluginManifest[]>(
  loadLocalCustomPlugins(getEffectiveWsId()) ?? []
);

// 全螢幕投影片簡報模式目前預覽中的文件
export const activeSlidesDoc = signal<Document | null>(null);

// 從斜線選單或其他擴充點觸發 AI 助理插件技能時的待執行佇列
export const pendingAISkillPrompt = signal<{
  id: string;
  label: string;
  prompt: string;
} | null>(null);

let lastSyncedWsKey = '';

// 當工作區切換或 workspaceMeta.settings 載入時，自動同步插件狀態（嚴格隔離不同工作區）
effect(() => {
  const wsId = getEffectiveWsId();
  const metaSettings = workspaceMeta.value?.settings;
  const metaInstalled = metaSettings?.installedPlugins;
  const metaCustom = metaSettings?.customPlugins;

  const hasMetaInstalled =
    metaInstalled !== undefined &&
    metaInstalled !== null &&
    typeof metaInstalled === 'object' &&
    !Array.isArray(metaInstalled);
  const hasMetaCustom = Array.isArray(metaCustom);

  const syncKey = `${wsId}::${hasMetaInstalled ? JSON.stringify(metaInstalled) : 'none'}::${
    hasMetaCustom ? JSON.stringify(metaCustom) : 'none'
  }`;
  if (syncKey === lastSyncedWsKey) return;
  lastSyncedWsKey = syncKey;

  if (hasMetaInstalled) {
    installedPlugins.value = metaInstalled;
  } else {
    const localInstalled = loadLocalInstalledPlugins(wsId);
    installedPlugins.value = localInstalled !== null ? localInstalled : buildDefaultInstalledPlugins();
  }

  if (hasMetaCustom) {
    customPlugins.value = metaCustom;
  } else {
    const localCustom = loadLocalCustomPlugins(wsId);
    customPlugins.value = localCustom !== null ? localCustom : [];
  }

  // 切換工作區後若目前停留在插件工作台，但新空間未啟用該插件，立即清場回首頁
  const currentActivePid = activePluginId.value;
  if (currentActivePid && !installedPlugins.value[currentActivePid]?.enabled) {
    cleanupClosedPluginSurface(currentActivePid);
  }
});

function cleanupClosedPluginSurface(pluginId: string): void {
  const targetTabId = `tab-plugin-${pluginId}`;
  const filteredTabs = openTabs.value.filter(
    (t) => !(t.type === 'plugin' && (t.pluginId === pluginId || t.id === targetTabId))
  );
  const hadPluginTab = filteredTabs.length !== openTabs.value.length;
  if (hadPluginTab) {
    openTabs.value = filteredTabs;
  }

  const isViewingTargetPlugin =
    (activeView.value === 'plugin' && activePluginId.value === pluginId) ||
    activeTabId.value === targetTabId;

  if (activePluginId.value === pluginId) {
    activePluginId.value = null;
  }

  if (isViewingTargetPlugin) {
    activeView.value = 'explorer';
    const allTab = openTabs.value.find((t) => t.type === 'all');
    activeTabId.value = allTab ? allTab.id : 'tab-all';
    if (typeof window !== 'undefined') {
      try {
        if (window.location.hash.startsWith('#view=plugin')) {
          window.location.hash = '';
        }
        if (localStorage.getItem('nraft_last_view') === 'plugin') {
          localStorage.setItem('nraft_last_view', 'explorer');
        }
      } catch {
        // ignore storage errors
      }
    }
  }
}

function persistPluginsToWorkspaceAndServer(
  nextInstalled: Record<string, InstalledPluginState>,
  nextCustom: CustomPluginManifest[]
) {
  const wsId = getEffectiveWsId();
  saveLocalPluginsSnapshot(wsId, nextInstalled, nextCustom);

  if (workspaceMeta.value) {
    workspaceMeta.value = {
      ...workspaceMeta.value,
      settings: {
        ...(workspaceMeta.value.settings || {}),
        installedPlugins: nextInstalled,
        customPlugins: nextCustom,
      },
    };
  }

  if (typeof ApiService?.saveWorkspacePlugins === 'function') {
    ApiService.saveWorkspacePlugins(wsId, {
      installedPlugins: nextInstalled,
      customPlugins: nextCustom,
    }).catch(() => {
      // 離線或未登入環境下由 localStorage 保底
    });
  }
}

export async function refreshPluginsFromServer(wsId?: string): Promise<void> {
  const targetWs = wsId || getEffectiveWsId();
  if (!token.value || typeof ApiService?.getWorkspacePlugins !== 'function') return;
  try {
    const res = await ApiService.getWorkspacePlugins(targetWs);
    if (
      res.installedPlugins !== undefined &&
      res.installedPlugins !== null &&
      typeof res.installedPlugins === 'object' &&
      !Array.isArray(res.installedPlugins)
    ) {
      installedPlugins.value = res.installedPlugins;
    }
    if (Array.isArray(res.customPlugins)) {
      customPlugins.value = res.customPlugins;
    }
    saveLocalPluginsSnapshot(targetWs, installedPlugins.value, customPlugins.value);
  } catch {
    // 靜默容錯
  }
}

export function isPluginInstalled(pluginId: string): boolean {
  return Boolean(installedPlugins.value[pluginId]);
}

export function isPluginActive(pluginId: string): boolean {
  const st = installedPlugins.value[pluginId];
  return Boolean(st && st.enabled);
}

export function getPluginConfig(pluginId: string): Record<string, any> {
  const defaults = buildDefaultPluginConfig(pluginId);
  const st = installedPlugins.value[pluginId];
  return {
    ...defaults,
    ...(st?.config || {}),
  };
}

export function installPlugin(pluginId: string, initialConfig?: Record<string, any>): InstalledPluginState {
  const now = Date.now();
  const baseConfig = {
    ...buildDefaultPluginConfig(pluginId),
    ...(initialConfig || {}),
  };
  const nextState: InstalledPluginState = {
    pluginId,
    enabled: true,
    config: baseConfig,
    installedAt: now,
    updatedAt: now,
  };
  const nextMap = {
    ...installedPlugins.value,
    [pluginId]: nextState,
  };
  installedPlugins.value = nextMap;
  persistPluginsToWorkspaceAndServer(nextMap, customPlugins.value);
  return nextState;
}

export function uninstallPlugin(pluginId: string): void {
  const nextMap = { ...installedPlugins.value };
  delete nextMap[pluginId];
  installedPlugins.value = nextMap;
  cleanupClosedPluginSurface(pluginId);
  persistPluginsToWorkspaceAndServer(nextMap, customPlugins.value);
}

export function togglePluginEnabled(pluginId: string, forceEnabled?: boolean): boolean {
  const current = installedPlugins.value[pluginId];
  if (!current) {
    const installed = installPlugin(pluginId);
    return installed.enabled;
  }
  const nextEnabled = forceEnabled !== undefined ? forceEnabled : !current.enabled;
  const nextMap = {
    ...installedPlugins.value,
    [pluginId]: {
      ...current,
      enabled: nextEnabled,
      updatedAt: Date.now(),
    },
  };
  installedPlugins.value = nextMap;
  if (!nextEnabled) {
    cleanupClosedPluginSurface(pluginId);
  }
  persistPluginsToWorkspaceAndServer(nextMap, customPlugins.value);
  return nextEnabled;
}

/**
 * 帶後端資格守門（Entitlement Gate）的插件啟用流程：
 * - 若插件標記 requiresEntitlement === true，必先呼叫 ApiService.activatePlugin 驗證資格；
 * - 未通過時絕不安裝或啟用，原樣回傳錯誤代碼與授權狀態供 UI 提示；
 * - 通過後才寫入已安裝與啟用狀態並持久化。
 */
export async function activatePluginWithGate(
  workspaceId: string,
  pluginId: string
): Promise<{
  ok: boolean;
  error?: string;
  code?: string;
  entitlement?: PluginEntitlementStatus;
}> {
  const targetWs = (workspaceId || '').trim() || getEffectiveWsId();
  const catalogItem = getAllCatalogPlugins().find((p) => p.id === pluginId);

  if (catalogItem?.requiresEntitlement) {
    if (typeof ApiService?.activatePlugin !== 'function') {
      return {
        ok: false,
        code: 'ACTIVATION_API_UNAVAILABLE',
        error: '目前環境尚未啟用插件授權驗證服務',
      };
    }
    const res = await ApiService.activatePlugin(targetWs, pluginId);
    if (!res.ok) {
      return {
        ok: false,
        error: res.error || '無法啟用插件，請確認工作區授權或設定自有 AI 金鑰 (BYOK)',
        code: res.code,
        entitlement: res.data,
      };
    }
    if (isPluginInstalled(pluginId)) {
      togglePluginEnabled(pluginId, true);
    } else {
      installPlugin(pluginId);
    }
    return {
      ok: true,
      entitlement: res.data,
    };
  }

  if (isPluginInstalled(pluginId)) {
    togglePluginEnabled(pluginId, true);
  } else {
    installPlugin(pluginId);
  }
  return { ok: true };
}

export function updatePluginConfig(pluginId: string, partialConfig: Record<string, any>): void {
  const current = installedPlugins.value[pluginId] || {
    pluginId,
    enabled: true,
    config: buildDefaultPluginConfig(pluginId),
    installedAt: Date.now(),
  };
  const mergedConfig = {
    ...buildDefaultPluginConfig(pluginId),
    ...(current.config || {}),
    ...partialConfig,
  };
  const nextMap = {
    ...installedPlugins.value,
    [pluginId]: {
      ...current,
      config: mergedConfig,
      updatedAt: Date.now(),
    },
  };
  installedPlugins.value = nextMap;
  persistPluginsToWorkspaceAndServer(nextMap, customPlugins.value);
}

/**
 * 新增或更新使用者自訂宣告式插件（零 eval 安全架構）
 */
export function addOrUpdateCustomPlugin(
  input: Partial<CustomPluginManifest> & { name: string }
): CustomPluginManifest {
  const trimmedName = toSafeTrimmedString(input?.name);
  if (!trimmedName) {
    throw new Error('自訂插件名稱不得為空');
  }
  const now = Date.now();
  const rawId = toSafeTrimmedString(input.id);
  let safeId: string;
  if (rawId) {
    if (FORBIDDEN_KEYS.has(rawId) || BUILTIN_PLUGIN_IDS.has(rawId)) {
      throw new Error(`自訂插件不得使用保留或內建插件 ID：「${rawId}」`);
    }
    if (!CUSTOM_PLUGIN_ID_RE.test(rawId)) {
      throw new Error('自訂插件 ID 格式無效，必須符合 custom-[a-z0-9_-]{3,48}');
    }
    safeId = rawId;
  } else {
    const asciiSlug =
      trimmedName
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32) || 'plugin';
    const suffix = now.toString(36).slice(-4).padStart(4, '0');
    safeId = `custom-${asciiSlug}-${suffix}`.slice(0, 55);
  }

  const validCategories: PluginCategory[] = ['editor', 'ai', 'export', 'templates'];
  const category: PluginCategory = validCategories.includes(input.category as PluginCategory)
    ? (input.category as PluginCategory)
    : 'templates';

  const cleanSlash = toSafeTrimmedString(input.slashCommand).replace(/^\/+/, '');
  const sanitizedBlocks = sanitizeCustomTemplateBlocks(input.templateBlocks);
  const cleanAiLabel = toSafeTrimmedString(input.aiSkillLabel);
  const cleanAiPrompt = toSafeTrimmedString(input.aiSkillPrompt);
  const cleanWebhookUrl = validateSafeWebhookUrl(toSafeTrimmedString(input.webhookUrl));
  const cleanWebhookSecret = toSafeTrimmedString(input.webhookSecret);

  const manifest: CustomPluginManifest = {
    id: safeId,
    name: trimmedName,
    version: toSafeTrimmedString(input.version, '1.0.0') || '1.0.0',
    author: toSafeTrimmedString(input.author, 'Workspace Creator') || 'Workspace Creator',
    category,
    icon: toSafeTrimmedString(input.icon, 'puzzle') || 'puzzle',
    description:
      toSafeTrimmedString(input.description, '使用者自訂宣告式工作區插件') ||
      '使用者自訂宣告式工作區插件',
    slashCommand: cleanSlash || undefined,
    slashTitle:
      toSafeTrimmedString(input.slashTitle) || (cleanSlash ? `插入 ${trimmedName}` : undefined),
    templateBlocks: sanitizedBlocks,
    aiSkillLabel: cleanAiLabel || undefined,
    aiSkillPrompt: cleanAiPrompt || undefined,
    webhookUrl: cleanWebhookUrl || undefined,
    webhookSecret: cleanWebhookSecret || undefined,
    createdAt: typeof input.createdAt === 'number' && Number.isFinite(input.createdAt) ? input.createdAt : now,
  };

  const existingIdx = customPlugins.value.findIndex((p) => p.id === manifest.id);
  const nextCustom = [...customPlugins.value];
  if (existingIdx >= 0) {
    nextCustom[existingIdx] = manifest;
  } else {
    nextCustom.push(manifest);
  }
  customPlugins.value = nextCustom;

  // 自動安裝並啟用此自訂插件
  const nextInstalled: Record<string, InstalledPluginState> = {
    ...installedPlugins.value,
    [manifest.id]: {
      pluginId: manifest.id,
      enabled: true,
      config: {
        webhookUrl: manifest.webhookUrl || '',
        webhookSecret: manifest.webhookSecret || '',
      },
      installedAt: now,
      updatedAt: now,
    },
  };
  installedPlugins.value = nextInstalled;
  persistPluginsToWorkspaceAndServer(nextInstalled, nextCustom);
  return manifest;
}

export function removeCustomPlugin(pluginId: string): void {
  const nextCustom = customPlugins.value.filter((p) => p.id !== pluginId);
  const nextInstalled = { ...installedPlugins.value };
  delete nextInstalled[pluginId];
  customPlugins.value = nextCustom;
  installedPlugins.value = nextInstalled;
  cleanupClosedPluginSurface(pluginId);
  persistPluginsToWorkspaceAndServer(nextInstalled, nextCustom);
}

export function importCustomPluginFromJSON(jsonStr: string): CustomPluginManifest {
  if (typeof jsonStr !== 'string' || !jsonStr.trim()) {
    throw new Error('JSON 內容不得為空');
  }
  if (jsonStr.length > MAX_CUSTOM_MANIFEST_JSON_BYTES) {
    throw new Error('JSON Manifest 檔案過大（上限 256KB）');
  }
  let parsed: any;
  try {
    parsed = JSON.parse(jsonStr);
  } catch {
    throw new Error('JSON 格式解析失敗，請確認語法是否正確');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('無效的插件 Manifest 物件');
  }
  if (!parsed.name || typeof parsed.name !== 'string' || !parsed.name.trim()) {
    throw new Error('插件 Manifest 缺少必要的 "name" 欄位');
  }
  return addOrUpdateCustomPlugin(parsed);
}

export function exportCustomPluginToJSON(pluginId: string): string {
  const found = customPlugins.value.find((p) => p.id === pluginId);
  if (!found) return '{}';
  const sanitized: CustomPluginManifest = {
    ...found,
    webhookSecret: '',
  };
  return JSON.stringify(sanitized, null, 2);
}

/**
 * 彙整所有官方內建插件與使用者自訂插件目錄項目
 */
export function getAllCatalogPlugins(): PluginCatalogItem[] {
  const customItems: PluginCatalogItem[] = customPlugins.value.map((c) => {
    const hints: string[] = [];
    if (c.slashCommand) hints.push(`/ 斜線選單 (/${c.slashCommand})`);
    if (c.aiSkillLabel && c.aiSkillPrompt) hints.push(`AI 助理快捷技能 (${c.aiSkillLabel})`);
    if (c.webhookUrl) hints.push('分享匯出 ＞ Webhook 推送');
    return {
      id: c.id,
      name: c.name,
      version: c.version || '1.0.0',
      author: c.author || '自訂插件',
      category: c.category || 'templates',
      icon: c.icon || 'puzzle',
      badge: '自訂插件',
      description: c.description,
      mountLocationHint: hints.length > 0 ? `掛載於：${hints.join('、')}` : '掛載於：工作區自訂擴充',
      isCustom: true,
      settingsSchema: c.webhookUrl
        ? [
            {
              key: 'webhookUrl',
              label: '目標 Webhook URL (POST)',
              type: 'text',
              defaultValue: c.webhookUrl,
            },
            {
              key: 'webhookSecret',
              label: 'Webhook Secret Header (選填)',
              type: 'text',
              defaultValue: c.webhookSecret || '',
            },
          ]
        : undefined,
    };
  });
  return [...BUILTIN_PLUGIN_CATALOG, ...customItems];
}

/**
 * 取得目前工作區所有「已安裝且啟用中」並顯示於左側邊欄的插件清單
 */
export function getActiveSidebarPlugins(): PluginCatalogItem[] {
  const installedMap = installedPlugins.value;
  void customPlugins.value;
  return getAllCatalogPlugins().filter((plugin) => Boolean(installedMap[plugin.id]?.enabled));
}

/**
 * 取得目前工作區所有「已安裝且啟用中」且支援區塊標記協議（N-5）的插件清單
 */
export function getActiveBlockMarkPlugins(): PluginCatalogItem[] {
  return getActiveSidebarPlugins().filter((plugin) => Boolean(plugin.supportsBlockMark));
}

const makeRuntimeBlockId = () =>
  `blk-plg-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 7)}`;

function instantiateCustomTemplateBlocks(templates?: CustomPluginBlockTemplate[]): Block[] {
  const sanitized = sanitizeCustomTemplateBlocks(templates);
  if (!sanitized || sanitized.length === 0) return [];
  return sanitized.map((t) => ({
    id: makeRuntimeBlockId(),
    type: t.type,
    content: t.content,
    meta: t.meta ? JSON.parse(JSON.stringify(t.meta)) : undefined,
  }));
}

/**
 * 取得所有「已安裝且啟用中」插件注入至 `/` 斜線選單的指令項目
 */
export function getActiveSlashPluginItems(): PluginSlashContribution[] {
  const items: PluginSlashContribution[] = [];

  // 1. Mermaid 架構與流程圖範本包
  if (isPluginActive('diagram-architect-pack')) {
    const cfg = getPluginConfig('diagram-architect-pack');
    items.push(
      {
        id: 'plugin-arch-flow',
        pluginId: 'diagram-architect-pack',
        pluginName: 'Mermaid 架構包',
        title: '微服務架構流程圖 (/arch-flow)',
        desc: '插入前後端與雲端儲存架構 Flowchart 圖表區塊',
        icon: 'map',
        type: 'mermaid',
        keywords: ['arch-flow', 'mermaid', 'flowchart', 'architecture', '架構圖', '流程圖'],
        insertBlocks: buildBuiltinPluginBlocks('diagram-architect-pack', 'arch-flow', cfg),
      },
      {
        id: 'plugin-seq-api',
        pluginId: 'diagram-architect-pack',
        pluginName: 'Mermaid 架構包',
        title: 'API 時序互動圖 (/seq-api)',
        desc: '插入 Client / Gateway / Service / R2 完整 API 時序圖',
        icon: 'refresh',
        type: 'mermaid',
        keywords: ['seq-api', 'sequence', 'mermaid', 'api', '時序圖'],
        insertBlocks: buildBuiltinPluginBlocks('diagram-architect-pack', 'seq-api', cfg),
      },
      {
        id: 'plugin-state-fsm',
        pluginId: 'diagram-architect-pack',
        pluginName: 'Mermaid 架構包',
        title: '狀態機生命週期圖 (/state-fsm)',
        desc: '插入文件審核與發布狀態機 State Diagram',
        icon: 'settings',
        type: 'mermaid',
        keywords: ['state-fsm', 'fsm', 'state', 'mermaid', '狀態機'],
        insertBlocks: buildBuiltinPluginBlocks('diagram-architect-pack', 'state-fsm', cfg),
      }
    );
  }

  // 2. OKR 週報與復盤範本
  if (isPluginActive('template-okr-weekly')) {
    const cfg = getPluginConfig('template-okr-weekly');
    items.push({
      id: 'plugin-template-okr',
      pluginId: 'template-okr-weekly',
      pluginName: 'OKR 週報範本',
      title: '插入 OKR 週報與復盤範本 (/okr)',
      desc: '一鍵展開北極星目標 Callout、KR 進度追蹤表與下週待辦清單',
      icon: 'target',
      type: 'heading',
      keywords: ['okr', 'weekly', 'template', '目標', '週報', '復盤'],
      insertBlocks: buildBuiltinPluginBlocks('template-okr-weekly', 'okr', cfg),
    });
  }

  // 3. 敏捷 Sprint 看板與站會範本
  if (isPluginActive('template-agile-sprint')) {
    const cfg = getPluginConfig('template-agile-sprint');
    items.push({
      id: 'plugin-template-sprint',
      pluginId: 'template-agile-sprint',
      pluginName: '敏捷 Sprint 範本',
      title: '插入敏捷 Sprint 規劃範本 (/sprint)',
      desc: '一鍵展開 4 欄式敏捷 Kanban 看板與每日站會同步清單',
      icon: 'activity',
      type: 'kanban',
      keywords: ['sprint', 'agile', 'scrum', 'standup', 'kanban', '敏捷', '站會'],
      insertBlocks: buildBuiltinPluginBlocks('template-agile-sprint', 'sprint', cfg),
    });
  }

  // 4. 網頁投影片簡報模式快速啟動
  if (isPluginActive('presentation-slides-mode')) {
    items.push({
      id: 'plugin-slides-preview',
      pluginId: 'presentation-slides-mode',
      pluginName: '投影片簡報模式',
      title: '啟動網頁投影片簡報預覽 (/slides)',
      desc: '將目前文件切換為全螢幕互動投影片簡報',
      icon: 'presentation',
      type: 'paragraph',
      keywords: ['slides', 'presentation', 'ppt', 'deck', '簡報', '投影片'],
      pluginAction: 'slides',
    });
  }

  // 5. 多語系雙語對照翻譯斜線捷徑
  if (isPluginActive('ai-bilingual-translator')) {
    const cfg = getPluginConfig('ai-bilingual-translator');
    const lang = cfg.targetLang || 'English';
    items.push({
      id: 'plugin-ai-translate-slash',
      pluginId: 'ai-bilingual-translator',
      pluginName: '多語系雙語翻譯',
      title: `AI 雙語對照翻譯為 ${lang} (/translate)`,
      desc: `呼叫 AI 助理將目前文件段落整理為原文與 ${lang} 雙語對照`,
      icon: 'globe',
      type: 'paragraph',
      keywords: ['translate', 'bilingual', 'english', 'japanese', '翻譯', '雙語'],
      pluginAction: 'ai_skill',
      aiSkillLabel: `雙語對照翻譯 (${lang})`,
      aiSkillPrompt: `請將目前文件的核心段落整理為「原文」與「${lang}」專業雙語對照格式，保留標題層級與技術專有名詞精準度。`,
    });
  }

  // 5.5 支援通用區塊標記協議（N-5）的已啟用插件（注入 /+標籤 指令）
  for (const markPlugin of getActiveBlockMarkPlugins()) {
    const markLabel = (markPlugin.blockMarkLabel || markPlugin.name).trim();
    const keywordSet = new Set<string>([
      '+',
      `+${markLabel.toLowerCase()}`,
      '+職涯',
      'career',
      'vault',
      markPlugin.id.toLowerCase(),
      markPlugin.name.toLowerCase(),
      markLabel.toLowerCase(),
    ]);
    items.push({
      id: `plugin-mark-block-${markPlugin.id}`,
      pluginId: markPlugin.id,
      pluginName: markPlugin.name,
      title: `標記至${markLabel} (/+${markLabel})`,
      desc: `將目前區塊標記至「${markLabel}」素材池，不更動原筆記結構`,
      icon: markPlugin.icon || 'sparkles',
      type: 'paragraph',
      keywords: Array.from(keywordSet),
      pluginAction: 'mark_block',
    });
  }

  // 6. 使用者自訂插件的斜線指令
  for (const custom of customPlugins.value) {
    if (!isPluginActive(custom.id) || !custom.slashCommand) continue;
    const cmd = custom.slashCommand.replace(/^\/+/, '');
    const customBlocks = instantiateCustomTemplateBlocks(custom.templateBlocks);
    if (customBlocks.length > 0) {
      items.push({
        id: `plugin-custom-slash-${custom.id}`,
        pluginId: custom.id,
        pluginName: custom.name,
        title: `${custom.slashTitle || custom.name} (/${cmd})`,
        desc: custom.description || `插入自訂插件「${custom.name}」區塊範本`,
        icon: custom.icon || 'puzzle',
        type: customBlocks[0].type,
        keywords: [cmd.toLowerCase(), custom.name.toLowerCase(), 'custom', '自訂'],
        insertBlocks: customBlocks,
      });
    } else if (custom.aiSkillPrompt) {
      items.push({
        id: `plugin-custom-slash-ai-${custom.id}`,
        pluginId: custom.id,
        pluginName: custom.name,
        title: `${custom.slashTitle || custom.aiSkillLabel || custom.name} (/${cmd})`,
        desc: custom.description,
        icon: custom.icon || 'bot',
        type: 'paragraph',
        keywords: [cmd.toLowerCase(), custom.name.toLowerCase(), 'ai', '自訂'],
        pluginAction: 'ai_skill',
        aiSkillLabel: custom.aiSkillLabel || custom.name,
        aiSkillPrompt: custom.aiSkillPrompt,
      });
    }
  }

  return items;
}

/**
 * 取得所有「已安裝且啟用中」插件注入至 AI 助理快捷動作列的技能
 */
export function getActiveAIPluginSkills(): PluginAISkillContribution[] {
  const skills: PluginAISkillContribution[] = [];

  if (isPluginActive('ai-meeting-to-tasks')) {
    const cfg = getPluginConfig('ai-meeting-to-tasks');
    const isDetailed = cfg.outputStyle !== 'concise';
    skills.push({
      id: 'plugin_skill_meeting_tasks',
      pluginId: 'ai-meeting-to-tasks',
      label: '拆解會議待辦',
      iconText: 'clipboard-list',
      prompt: isDetailed
        ? '請從目前會議記錄或文件內容中，精準提煉出具體可執行的待辦任務清單（使用 `- [ ]` 語法，每項標註建議負責人角色、優先級與預計完成期限）。'
        : '請從目前文件內容中提煉出精簡明確的待辦事項清單（使用 `- [ ]` 語法列出核心行動）。',
    });
  }

  if (isPluginActive('ai-prd-doc-auditor')) {
    const cfg = getPluginConfig('ai-prd-doc-auditor');
    const isSecQa = cfg.persona === 'sec_qa';
    skills.push({
      id: 'plugin_skill_prd_auditor',
      pluginId: 'ai-prd-doc-auditor',
      label: '規格與結構健檢',
      iconText: 'search',
      prompt: isSecQa
        ? '請以資深資安稽核員與自動化測試工程師 (QA) 視角，嚴格審查目前文件或規格，列出潛在的資安漏洞、未防禦的極端邊界條件 (Edge Cases) 與驗收測試清單。'
        : '請以資深產品經理 (PM) 與首席系統架構師視角，對目前文件進行結構健檢：指出需求模糊地帶、資料流或邏輯斷層，並給出具體補強建議。',
    });
  }

  if (isPluginActive('ai-bilingual-translator')) {
    const cfg = getPluginConfig('ai-bilingual-translator');
    const targetLang = cfg.targetLang || 'English';
    skills.push({
      id: 'plugin_skill_bilingual_translate',
      pluginId: 'ai-bilingual-translator',
      label: `雙語對照翻譯 (${targetLang})`,
      iconText: 'globe',
      prompt: `請將目前文件的核心內容整理為「原文」與「${targetLang}」雙語段落對照，確保專業術語精準且語氣自然流暢。`,
    });
  }

  for (const custom of customPlugins.value) {
    if (!isPluginActive(custom.id)) continue;
    if (custom.aiSkillLabel && custom.aiSkillPrompt) {
      skills.push({
        id: `plugin_skill_custom_${custom.id}`,
        pluginId: custom.id,
        label: custom.aiSkillLabel,
        iconText: custom.icon || 'puzzle',
        prompt: custom.aiSkillPrompt,
        isCustom: true,
      });
    }
  }

  return skills;
}

/**
 * 取得所有「已安裝且啟用中」插件注入至「分享與匯出 ＞ 匯出」分頁的動作
 */
export function getActiveExportPluginActions(): PluginExportContribution[] {
  const actions: PluginExportContribution[] = [];

  if (isPluginActive('presentation-slides-mode')) {
    const cfg = getPluginConfig('presentation-slides-mode');
    actions.push({
      id: 'plugin-export-slides',
      pluginId: 'presentation-slides-mode',
      label: '網頁投影片簡報預覽',
      subtitle: cfg.splitBy === 'divider' ? '依分隔線自動切頁' : '依 H1/H2 標題自動切頁',
      iconText: 'presentation',
      actionType: 'slides',
    });
  }

  if (isPluginActive('obsidian-bi-directional-export')) {
    actions.push({
      id: 'plugin-export-obsidian',
      pluginId: 'obsidian-bi-directional-export',
      label: 'Obsidian Vault (.md)',
      subtitle: '含 YAML Frontmatter 與 [[WikiLinks]] 雙向連結',
      iconText: 'gem',
      actionType: 'obsidian',
    });
  }

  if (isPluginActive('webhook-mcp-connector')) {
    const cfg = getPluginConfig('webhook-mcp-connector');
    actions.push({
      id: 'plugin-export-webhook',
      pluginId: 'webhook-mcp-connector',
      label: '推送至 Webhook',
      subtitle: cfg.webhookUrl ? `目標：${cfg.webhookUrl}` : '透過後端安全代理發送 JSON + Markdown',
      iconText: 'rocket',
      actionType: 'webhook',
      webhookUrl: cfg.webhookUrl || '',
      webhookSecret: cfg.webhookSecret || '',
    });
  }

  for (const custom of customPlugins.value) {
    if (!isPluginActive(custom.id)) continue;
    const cfg = getPluginConfig(custom.id);
    const effectiveWebhookUrl = toSafeTrimmedString(cfg.webhookUrl || custom.webhookUrl);
    if (!effectiveWebhookUrl) continue;
    const effectiveSecret = toSafeTrimmedString(cfg.webhookSecret ?? custom.webhookSecret);
    actions.push({
      id: `plugin-export-custom-webhook-${custom.id}`,
      pluginId: custom.id,
      label: `推送至 ${custom.name}`,
      subtitle: effectiveWebhookUrl,
      iconText: custom.icon || 'plug',
      actionType: 'webhook',
      webhookUrl: effectiveWebhookUrl,
      webhookSecret: effectiveSecret,
    });
  }

  return actions;
}

/**
 * 將文件轉換為 Obsidian Vault 相容的雙向連結 Markdown（含 YAML Frontmatter 與 [[WikiLinks]]）
 */
export function formatDocumentAsObsidianMarkdown(
  doc: Document,
  includeFrontmatter = true
): string {
  const baseMd = formatDocumentAsMarkdown(doc);
  // 將 Nraft 內部文件參照 @[文件標題](doc-id) 或 [文件標題](#doc=doc-id) 轉換為 Obsidian [[文件標題]] 雙向連結
  const wikiLinkedMd = baseMd
    .replace(/@\[([^\]]+)\]\(([^)]+)\)/g, '[[$1]]')
    .replace(/\[([^\]]+)\]\(#doc=([^)]+)\)/g, '[[$1]]');

  if (!includeFrontmatter) {
    return wikiLinkedMd;
  }

  const toSafeYamlString = (val: unknown, fallback = ''): string => {
    const raw = typeof val === 'string' ? val : val == null ? '' : String(val);
    const cleaned = raw.replace(/[\r\n\x00-\x1f\x7f]+/g, ' ').trim();
    return JSON.stringify(cleaned || fallback);
  };

  const createdIso = new Date(doc.createdAt || Date.now()).toISOString();
  const updatedIso = new Date(doc.updatedAt || Date.now()).toISOString();
  const tagsList = Array.isArray(doc.tags) && doc.tags.length > 0 ? doc.tags : ['nraft-note'];
  const yamlLines = [
    '---',
    `title: ${toSafeYamlString(doc.title, '未命名頁面')}`,
    `id: ${toSafeYamlString(doc.id, '')}`,
    `created: ${JSON.stringify(createdIso)}`,
    `updated: ${JSON.stringify(updatedIso)}`,
    'tags:',
    ...tagsList.map((t) => `  - ${toSafeYamlString(t, 'nraft-note')}`),
    'source: "Nraft.do"',
    '---',
    '',
  ];

  return `${yamlLines.join('\n')}${wikiLinkedMd}`;
}

export function resetPluginsStateForTest(
  initialInstalled?: Record<string, InstalledPluginState>,
  initialCustom?: CustomPluginManifest[]
) {
  const wsId = getEffectiveWsId();
  const nextInst = initialInstalled ?? buildDefaultInstalledPlugins();
  const nextCust = initialCustom ?? [];
  installedPlugins.value = nextInst;
  customPlugins.value = nextCust;
  activeSlidesDoc.value = null;
  pendingAISkillPrompt.value = null;
  saveLocalPluginsSnapshot(wsId, nextInst, nextCust);
}
