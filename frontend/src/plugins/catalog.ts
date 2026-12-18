import { Block, PluginCatalogItem, PluginCategory } from '../types';

export const PLUGIN_CATEGORIES: Array<{
  id: 'all' | 'installed' | PluginCategory | 'custom';
  label: string;
  icon: string;
}> = [
  { id: 'all', label: '全部插件', icon: 'sparkles' },
  { id: 'installed', label: '已安裝', icon: 'check' },
  { id: 'editor', label: '編輯器強化', icon: 'zap' },
  { id: 'ai', label: 'AI 助理技能', icon: 'bot' },
  { id: 'export', label: '匯出與外部整合', icon: 'rocket' },
  { id: 'templates', label: '結構範本', icon: 'ruler' },
  { id: 'custom', label: '自訂插件', icon: 'puzzle' },
];

export const BUILTIN_PLUGIN_CATALOG: PluginCatalogItem[] = [
  // ============================================================================
  // 1. 編輯器強化類 (Editor Enhancements)
  // ============================================================================
  {
    id: 'word-count-reading-time',
    name: '字數與閱讀時間統計列',
    version: '1.2.0',
    author: 'Nraft Official',
    category: 'editor',
    icon: 'bar-chart',
    badge: '官方精選',
    description: '於編輯器標題下方即時顯示總字數（中英混合精準統計）、字元數、區塊數與預估閱讀分鐘數。',
    mountLocationHint: '掛載於：編輯器標題下方狀態微件列',
    defaultEnabled: true,
    settingsSchema: [
      {
        key: 'wpm',
        label: '每分鐘閱讀字數 (WPM)',
        type: 'number',
        defaultValue: 300,
        description: '用於換算預估閱讀時間（一般中文閱讀約 300~400 字/分鐘）',
      },
      {
        key: 'showBlocks',
        label: '顯示段落區塊數量',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
  {
    id: 'focus-pomodoro',
    name: '專注番茄鐘計時器',
    version: '1.1.0',
    author: 'Nraft Official',
    category: 'editor',
    icon: 'timer',
    badge: '效率神器',
    description: '於編輯器頂部狀態列內嵌互動式番茄鐘膠囊，支援開始/暫停、重置、專注/休息模式切換與完成音效。',
    mountLocationHint: '掛載於：編輯器標題下方狀態微件列',
    defaultEnabled: false,
    settingsSchema: [
      {
        key: 'focusMinutes',
        label: '專注時長（分鐘）',
        type: 'number',
        defaultValue: 25,
      },
      {
        key: 'breakMinutes',
        label: '休息時長（分鐘）',
        type: 'number',
        defaultValue: 5,
      },
    ],
  },
  {
    id: 'diagram-architect-pack',
    name: 'Mermaid 架構與流程圖範本包',
    version: '1.0.4',
    author: 'Nraft Official',
    category: 'editor',
    icon: 'map',
    badge: '架構師必備',
    description: '在 `/` 斜線選單注入 `/arch-flow`（微服務架構圖）、`/seq-api`（API 時序圖）與 `/state-fsm`（狀態機圖）三大圖表區塊。',
    mountLocationHint: '掛載於：/ 斜線指令選單 (/arch-flow, /seq-api, /state-fsm)',
    defaultEnabled: false,
    settingsSchema: [
      {
        key: 'direction',
        label: '預設流程圖方向',
        type: 'select',
        defaultValue: 'TD',
        options: [
          { label: '由上至下 (TD)', value: 'TD' },
          { label: '由左至右 (LR)', value: 'LR' },
        ],
      },
    ],
  },

  // ============================================================================
  // 2. AI 助理技能類 (AI Assistant Skills)
  // ============================================================================
  {
    id: 'career-asset-vault',
    name: '職涯資產庫',
    version: '1.0.0',
    author: 'Nraft Official',
    category: 'ai',
    icon: 'sparkles',
    badge: 'Pro 插件',
    description:
      '透過 /+職涯資產庫 標記日常工作筆記與數據截圖，以雙軌 AI 結構化提煉為可版本化、可溯源的職涯資產庫，一鍵編譯零幻覺 ATS PDF、104/1111 欄位與 JSON Resume。',
    mountLocationHint: '掛載於：左欄「插件」工作台分頁、/ 斜線標記與區塊右鍵',
    defaultEnabled: false,
    surfaceKind: 'workspace_app',
    requiresEntitlement: true,
    supportsBlockMark: true,
    blockMarkLabel: '職涯資產庫',
  },
  {
    id: 'ai-meeting-to-tasks',
    name: '會議記錄自動轉待辦任務',
    version: '1.3.0',
    author: 'Nraft Official',
    category: 'ai',
    icon: 'clipboard-list',
    badge: 'AI 技能',
    description: '於右側 AI 助理新增「拆解會議待辦」快捷技能，自動從雜亂會議筆記提煉可執行 Action Items 並可一鍵同步至待辦清單。',
    mountLocationHint: '掛載於：AI 助理快捷動作列',
    defaultEnabled: false,
    settingsSchema: [
      {
        key: 'outputStyle',
        label: '待辦拆解格式偏好',
        type: 'select',
        defaultValue: 'detailed',
        options: [
          { label: '完整格式（含負責人 / 優先級 / 預計期限）', value: 'detailed' },
          { label: '精簡清單（僅列出核心動詞與交付物）', value: 'concise' },
        ],
      },
    ],
  },
  {
    id: 'ai-prd-doc-auditor',
    name: 'PRD 規格與文章結構健檢',
    version: '1.1.2',
    author: 'Nraft Official',
    category: 'ai',
    icon: 'search',
    badge: 'AI 技能',
    description: '於 AI 助理新增「規格與結構健檢」快捷動作，以資深產品經理與架構師視角掃描文件中的邏輯斷層、缺失邊界與模糊需求。',
    mountLocationHint: '掛載於：AI 助理快捷動作列',
    defaultEnabled: false,
    settingsSchema: [
      {
        key: 'persona',
        label: '審查視角權重',
        type: 'select',
        defaultValue: 'pm_arch',
        options: [
          { label: '產品邏輯 ＋ 系統架構完整性', value: 'pm_arch' },
          { label: '資安防護 ＋ 極端邊界測試 (QA)', value: 'sec_qa' },
        ],
      },
    ],
  },
  {
    id: 'ai-bilingual-translator',
    name: '多語系雙語對照翻譯',
    version: '1.2.1',
    author: 'Nraft Official',
    category: 'ai',
    icon: 'globe',
    badge: 'AI 技能',
    description: '於 AI 助理與 `/` 斜線選單新增「雙語對照翻譯」(`/translate`)，將文件段落翻譯為指定目標語言並保持專業術語對齊。',
    mountLocationHint: '掛載於：AI 助理快捷動作列 & / 斜線選單 (/translate)',
    defaultEnabled: false,
    settingsSchema: [
      {
        key: 'targetLang',
        label: '預設目標翻譯語言',
        type: 'select',
        defaultValue: 'English',
        options: [
          { label: 'English (專業英文)', value: 'English' },
          { label: '日本語 (自然商務日文)', value: '日本語' },
          { label: '繁體中文 (台灣專業慣用語)', value: '繁體中文' },
          { label: '한국어 (韓文)', value: '한국어' },
        ],
      },
    ],
  },

  // ============================================================================
  // 3. 匯出與外部整合類 (Export & Integrations)
  // ============================================================================
  {
    id: 'presentation-slides-mode',
    name: '網頁投影片簡報模式',
    version: '1.4.0',
    author: 'Nraft Official',
    category: 'export',
    icon: 'presentation',
    badge: '熱門功能',
    description: '一鍵將當前文件轉換為全螢幕互動投影片簡報（依 H1/H2 標題或分隔線自動分頁），支援鍵盤左右鍵翻頁、進度條與劇院主題。',
    mountLocationHint: '掛載於：編輯器頂部微件列、/ 斜線選單 (/slides) & 分享匯出彈窗',
    defaultEnabled: false,
    settingsSchema: [
      {
        key: 'splitBy',
        label: '投影片自動分頁依據',
        type: 'select',
        defaultValue: 'heading',
        options: [
          { label: '依標題切頁 (H1 / H2 自動成為新投影片)', value: 'heading' },
          { label: '依水平分隔線切頁 (Divider)', value: 'divider' },
        ],
      },
      {
        key: 'slideTheme',
        label: '簡報視覺主題',
        type: 'select',
        defaultValue: 'dark',
        options: [
          { label: '深色劇院 (Dark Cinema)', value: 'dark' },
          { label: '極簡純白 (Clean Light)', value: 'light' },
        ],
      },
    ],
  },
  {
    id: 'obsidian-bi-directional-export',
    name: 'Obsidian 雙向連結匯出',
    version: '1.0.8',
    author: 'Nraft Official',
    category: 'export',
    icon: 'gem',
    badge: '知識庫互通',
    description: '於「分享與匯出 ＞ 匯出」新增 Obsidian Vault (.md) 專屬格式，自動注入 YAML Frontmatter 並將內部文件引用轉換為 `[[WikiLinks]]`。',
    mountLocationHint: '掛載於：分享與匯出 ＞ 匯出分頁',
    defaultEnabled: false,
    settingsSchema: [
      {
        key: 'includeFrontmatter',
        label: '包含 YAML Frontmatter 元資料標頭',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
  {
    id: 'webhook-mcp-connector',
    name: 'Webhook 推送 & MCP 連接器',
    version: '1.2.0',
    author: 'Nraft Official',
    category: 'export',
    icon: 'plug',
    badge: '自動化整合',
    description: '將當前文件透過後端安全代理推送至 Slack / Discord / n8n / 自訂 Webhook（具 SSRF 防護），並提供 Claude / Cursor MCP JSON 設定檔一鍵複製。',
    mountLocationHint: '掛載於：分享與匯出 ＞ 匯出分頁 & 插件設定面板',
    defaultEnabled: false,
    settingsSchema: [
      {
        key: 'webhookUrl',
        label: '目標 Webhook URL (POST)',
        type: 'text',
        defaultValue: '',
        placeholder: 'https://hooks.slack.com/services/... 或 https://your-n8n.com/webhook/...',
        description: '由後端代理發送 JSON payload { title, docId, markdown, blocks, triggeredAt }',
      },
      {
        key: 'webhookSecret',
        label: 'Webhook Secret Header (選填)',
        type: 'text',
        defaultValue: '',
        placeholder: '將附帶於 X-Nraft-Webhook-Secret 標頭',
      },
    ],
  },

  // ============================================================================
  // 4. 結構化文件範本類 (Structured Document Templates)
  // ============================================================================
  {
    id: 'template-okr-weekly',
    name: 'OKR 週報與復盤範本',
    version: '1.1.0',
    author: 'Nraft Official',
    category: 'templates',
    icon: 'target',
    badge: '官方範本',
    description: '於 `/` 斜線選單新增 `/okr` 指令，一鍵在游標處展開「本週核心目標 Callout、KR 關鍵結果進度表格、下週優先待辦清單」完整結構。',
    mountLocationHint: '掛載於：/ 斜線指令選單 (/okr)',
    defaultEnabled: true,
    settingsSchema: [
      {
        key: 'krCount',
        label: '預設關鍵結果 (KR) 列數',
        type: 'number',
        defaultValue: 3,
      },
    ],
  },
  {
    id: 'template-agile-sprint',
    name: '敏捷 Sprint 看板與站會範本',
    version: '1.0.5',
    author: 'Nraft Official',
    category: 'templates',
    icon: 'activity',
    badge: '官方範本',
    description: '於 `/` 斜線選單新增 `/sprint` 指令，一鍵插入 4 欄式敏捷 Kanban 看板區塊與每日站會同步（Yesterday / Today / Blockers）區塊組。',
    mountLocationHint: '掛載於：/ 斜線指令選單 (/sprint)',
    defaultEnabled: false,
    settingsSchema: [
      {
        key: 'sprintPrefix',
        label: '預設衝刺週期標題前綴',
        type: 'text',
        defaultValue: 'Sprint 24',
      },
    ],
  },
];

const makeBlockId = (prefix = 'plg') =>
  `blk-${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 7)}`;

/**
 * 根據插件 ID 與當前設定動態生成要插入編輯器的區塊組
 */
export function buildBuiltinPluginBlocks(
  pluginId: string,
  subCommand: string,
  config: Record<string, any> = {}
): Block[] {
  if (pluginId === 'diagram-architect-pack') {
    const dir = config.direction === 'LR' ? 'LR' : 'TD';
    if (subCommand === 'seq-api') {
      return [
        {
          id: makeBlockId('mermaid'),
          type: 'mermaid',
          content: [
            'sequenceDiagram',
            '  autonumber',
            '  participant C as Client (Web/App)',
            '  participant G as API Gateway',
            '  participant S as Core Service',
            '  participant D as Storage / R2',
            '  C->>G: POST /api/v1/resource (JWT)',
            '  G->>S: Validate & Forward Request',
            '  S->>D: Atomic Write & Sync',
            '  D-->>S: Ack Persisted',
            '  S-->>C: 200 OK { code: 0, data }',
          ].join('\n'),
        },
        { id: makeBlockId('p'), type: 'paragraph', content: '' },
      ];
    }
    if (subCommand === 'state-fsm') {
      return [
        {
          id: makeBlockId('mermaid'),
          type: 'mermaid',
          content: [
            'stateDiagram-v2',
            '  [*] --> Draft: 建立文件',
            '  Draft --> InReview: 提交審查',
            '  InReview --> Approved: 審查通過',
            '  InReview --> Draft: 退回修改',
            '  Approved --> Published: 發布至雲端 R2',
            '  Published --> [*]',
          ].join('\n'),
        },
        { id: makeBlockId('p'), type: 'paragraph', content: '' },
      ];
    }
    // 預設 arch-flow
    return [
      {
        id: makeBlockId('mermaid'),
        type: 'mermaid',
        content: [
          `flowchart ${dir}`,
          '  Client["🌐 前端客戶端 (Preact + Signals)"] --> API["⚡ Go Chi API 伺服器"]',
          '  API --> Auth["🔐 JWT & RBAC 權限防護"]',
          '  API --> Store["💾 本地原子寫入 + IndexedDB"]',
          '  Store --> R2["☁️ Cloudflare R2 邊緣雲端同步"]',
        ].join('\n'),
      },
      { id: makeBlockId('p'), type: 'paragraph', content: '' },
    ];
  }

  if (pluginId === 'template-okr-weekly') {
    const rawCount = Number(config.krCount) || 3;
    const krCount = Math.max(1, Math.min(8, rawCount));
    const rows: string[][] = [
      ['關鍵結果 (Key Result)', '目標指標', '目前進度', '狀態'],
    ];
    for (let i = 1; i <= krCount; i++) {
      rows.push([
        `KR ${i}：完成核心模組交付與效能優化`,
        '100%',
        `${Math.min(100, i * 30)}%`,
        i === 1 ? '🟢 正常推進' : '🟡 持續追蹤',
      ]);
    }
    return [
      {
        id: makeBlockId('h2'),
        type: 'heading',
        content: '🎯 本週 OKR 目標與復盤週報',
        meta: { level: 2 },
      },
      {
        id: makeBlockId('callout'),
        type: 'callout',
        content: '本週北極星目標 (Objective)：聚焦高價值功能交付，確保使用者體驗與零回歸品質。',
        meta: { icon: '🚀', calloutBg: 'emerald' },
      },
      {
        id: makeBlockId('table'),
        type: 'table',
        content: '',
        meta: {
          tableData: rows,
          tableHeaders: rows[0],
          tableRows: rows.slice(1),
        },
      },
      {
        id: makeBlockId('h3'),
        type: 'heading',
        content: '✅ 下週關鍵待辦行動 (Action Items)',
        meta: { level: 3 },
      },
      {
        id: makeBlockId('todo1'),
        type: 'todo',
        content: '檢視 KR 達成率並收斂跨部門協作阻礙',
        meta: { checked: false },
      },
      {
        id: makeBlockId('todo2'),
        type: 'todo',
        content: '完成本週線上驗收與核心指標復盤',
        meta: { checked: false },
      },
      { id: makeBlockId('p'), type: 'paragraph', content: '' },
    ];
  }

  if (pluginId === 'template-agile-sprint') {
    const prefix = String(config.sprintPrefix || 'Sprint 24').trim() || 'Sprint 24';
    return [
      {
        id: makeBlockId('h2'),
        type: 'heading',
        content: `🏃 ${prefix} — 敏捷衝刺規劃與每日站會`,
        meta: { level: 2 },
      },
      {
        id: makeBlockId('callout'),
        type: 'callout',
        content: `${prefix} 衝刺目標：完成核心需求開發、程式碼審查與自動化測試驗收。`,
        meta: { icon: '⚡', calloutBg: 'sky' },
      },
      {
        id: makeBlockId('kanban'),
        type: 'kanban',
        content: `${prefix} 任務看板`,
        meta: {
          kanbanTitle: `${prefix} 任務看板`,
          kanbanColumns: [
            {
              id: 'col-backlog',
              title: '待規劃 (Backlog)',
              color: 'slate',
              cards: [
                { id: makeBlockId('card'), title: '梳理使用者故事與驗收標準', tag: 'PM' },
              ],
            },
            {
              id: 'col-progress',
              title: '進行中 (In Progress)',
              color: 'blue',
              cards: [
                { id: makeBlockId('card'), title: '核心功能實作與 API 串接', tag: 'Feature' },
              ],
            },
            {
              id: 'col-review',
              title: '審查中 (In Review)',
              color: 'amber',
              cards: [
                { id: makeBlockId('card'), title: '邊界測試與 Code Review', tag: 'QA' },
              ],
            },
            {
              id: 'col-done',
              title: '已完成 (Done)',
              color: 'emerald',
              cards: [
                { id: makeBlockId('card'), title: '架構設計與技術規格定案', tag: 'Arch', done: true },
              ],
            },
          ],
        },
      },
      {
        id: makeBlockId('h3'),
        type: 'heading',
        content: '🗣️ 每日站會同步 (Daily Standup)',
        meta: { level: 3 },
      },
      {
        id: makeBlockId('list1'),
        type: 'list',
        content: '**Yesterday（昨日完成）**：完成模組介面設計與資料流驗證',
      },
      {
        id: makeBlockId('list2'),
        type: 'list',
        content: '**Today（今日計畫）**：推進前整合與單元測試覆蓋',
      },
      {
        id: makeBlockId('list3'),
        type: 'list',
        content: '**Blockers（遇到阻礙）**：無',
      },
      { id: makeBlockId('p'), type: 'paragraph', content: '' },
    ];
  }

  return [];
}
