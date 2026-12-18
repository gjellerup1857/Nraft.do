export type BlockType =
  | 'heading'
  | 'paragraph'
  | 'list'
  | 'todo'
  | 'code'
  | 'image'
  | 'quote'
  | 'divider'
  | 'page_break'
  | 'card'
  | 'page'
  | 'link'
  | 'table'
  | 'kanban'
  | 'math'
  | 'mermaid'
  | 'whiteboard'
  | 'attachment'
  | 'toggle'
  | 'callout';

export type LinkCardLayout = 'small' | 'regular' | 'card';

export interface LinkPreviewData {
  url: string;
  title: string;
  description: string;
  image?: string;
  favicon?: string;
  siteName?: string;
  fetched: boolean;
  error?: string;
}

export type KanbanColumnColor = 'slate' | 'blue' | 'emerald' | 'amber' | 'rose' | 'purple';

export interface KanbanCard {
  id: string;
  title: string;
  description?: string;
  tag?: string;
  done?: boolean;
}

export interface KanbanColumn {
  id: string;
  title: string;
  color?: KanbanColumnColor | string;
  cards: KanbanCard[];
}

export interface BlockCommentItem {
  id: string;
  quote: string;
  content: string;
  author?: string;
  createdAt: number;
  resolvedAt?: number;
}

export interface BlockPluginMarkEntry {
  markedAt: number;
  contentHash?: string;
}

export interface PluginEntitlementStatus {
  pluginId: string;
  workspaceId: string;
  planTier: 'none' | 'trial' | 'pro_managed' | 'byok_license';
  managedCreditsLeft: number;
  creditsUsedTotal: number;
  trialClaimedByUser: boolean;
  hasByok: boolean;
  canActivate: boolean;
  reasonCode?: string;
}

export interface Block {
  id: string;
  type: BlockType;
  content: string;
  meta?: {
    level?: number;
    language?: string;
    checked?: boolean;
    url?: string;
    bgColor?: string;
    color?: string;
    contentLevel?: 'emphasis' | 'body' | 'caption';
    decoration?: 'focus' | 'block' | 'none';
    group?: 'page' | 'card';
    align?: 'left' | 'center' | 'right' | 'justify';
    indent?: number;
    ordered?: boolean;
    orderIndex?: number;
    bold?: boolean;
    italic?: boolean;
    strike?: boolean;
    // Nraft 折疊列表與醒目提示屬性
    collapsed?: boolean;
    icon?: string;
    calloutBg?: 'sky' | 'emerald' | 'lavender' | 'rose' | 'amber' | 'gray' | string;
    customCalloutBg?: string;
    // Nraft 卡片與子頁面特定屬性
    subDocId?: string;
    rowGroupId?: string;
    cardTitle?: string;
    cardCover?: string;
    cardIcon?: string;
    cardExcerpt?: string;
    cardStyle?: 'top-cover' | 'center-icon' | 'split' | 'full-bg' | 'minimal' | 'plain' | 'paper' | string;
    cardLayout?: string;
    cardBg?: string;
    backgroundType?: 'image' | 'gradient' | 'color' | 'solid' | string;
    backgroundValue?: string;
    cardTheme?: 'default' | 'gradient' | 'minimal' | 'sunset' | 'forest' | 'ocean' | 'lavender' | 'glass' | string;
    cardAccent?: string;
    reactions?: string[];
    isExpanded?: boolean;
    alt?: string;
    // 網頁連結卡片專屬屬性 (小 / 標準 / 卡片三種佈局與 Metadata)
    linkLayout?: LinkCardLayout;
    linkTitle?: string;
    linkDescription?: string;
    linkImage?: string;
    linkFavicon?: string;
    linkSiteName?: string;
    linkLoading?: boolean;
    linkCustomRenamed?: boolean;
    // 圖片區塊顯示尺寸與適應方式 (Nraft.do 規格：默認 auto + fit)
    imageSize?: 'auto' | 'large';
    imageFit?: 'fill' | 'fit';
    // 單一分隔線區塊專屬樣式（Nraft.do「插入線」4 種樣式：三圓點 / 細點虛線 / 極細實線 / 加粗深實線）
    dividerVariant?: 'dots' | 'dotted' | 'thin' | 'thick';
    dueDate?: string;
    reminder?: string;
    flag?: boolean;
    taskStatus?: UnifiedTaskStatus;
    scheduledIso?: string;
    dueIso?: string;
    reminderAt?: number;
    canceled?: boolean;
    // 表格與看板集合屬性
    tableData?: string[][];
    tableHeaders?: string[];
    tableRows?: string[][];
    columnWidths?: number[];
    kanbanTitle?: string;
    kanbanColumns?: KanbanColumn[];
    fileName?: string;
    fileSize?: string | number;
    attachmentId?: string;
    contentType?: string;
    fileData?: string;
    schedule?: string;
    category?: string;
    comments?: BlockCommentItem[];
    pluginMarks?: Record<string, BlockPluginMarkEntry>;
    [key: string]: any;
  };
}

export interface DocSnapshot {
  id: string;
  docId: string;
  title: string;
  blocks: Block[];
  timestamp: number;
  summary?: string;
  isManual?: boolean;
}

export interface Document {
  id: string;
  workspaceId: string;
  folderId: string;
  parentDocId?: string;
  isSubDoc?: boolean;
  title: string;
  createdAt: number;
  updatedAt: number;
  isPublic?: boolean;
  publicSlug?: string;
  publicUrl?: string;
  blocks: Block[];
  outgoingLinks?: string[];
  tags?: string[];
  isTask?: boolean;
  taskChecked?: boolean;
  taskCanceled?: boolean;
  taskCategory?: string;
  taskSchedule?: string;
  taskDueDate?: string;
  taskReminder?: string;
  taskFlag?: boolean;
  revision?: number;
  dailyDate?: string;
  sourceDocId?: string;
  sourceBlockId?: string;
  taskStatus?: UnifiedTaskStatus;
  taskScheduledIso?: string;
  taskDueIso?: string;
  taskReminderAt?: number;
  // Nraft 全域頁面樣式與風格設定
  coverUrl?: string;
  coverImage?: string;
  icon?: string;
  pageStyle?: {
    fullWidth?: boolean;
    fontFamily?: string;
    theme?: string;
  };
  docBg?: string;
  docCardBg?: string;
  docTextColor?: string;
  docFont?: 'System' | 'Serif' | 'Mono' | 'Rounded';
  dividerStyle?: 'line' | 'pattern' | 'wave';
  themePreset?: string;
  fullWidth?: boolean;
  order?: number;
  deletedAt?: number;
  ownerEmail?: string;
  collaborators?: Array<{ email: string; role: 'editor' | 'viewer'; name?: string }>;
  collaborationMode?: 'collaborators_edit' | 'link_edit' | 'link_view';
}

export interface DocSummary {
  id: string;
  workspaceId?: string;
  folderId?: string;
  title: string;
  order?: number;
  deletedAt?: number;
  coverImage?: string;
  coverUrl?: string;
  icon?: string;
  pageStyle?: {
    fullWidth?: boolean;
    fontFamily?: string;
    theme?: string;
  };
  docBg?: string;
  docCardBg?: string;
  docTextColor?: string;
  docFont?: 'System' | 'Serif' | 'Mono' | 'Rounded';
  dividerStyle?: 'line' | 'pattern' | 'wave';
  themePreset?: string;
  fullWidth?: boolean;
  ownerEmail?: string;
  collaborators?: Array<{ email: string; role: 'editor' | 'viewer'; name?: string }>;
  collaborationMode?: 'collaborators_edit' | 'link_edit' | 'link_view';
  createdAt?: number;
  updatedAt: number;
  isPublic?: boolean;
  publicSlug?: string;
  publicUrl?: string;
  excerpt?: string;
  tags?: string[];
  isStarred?: boolean;
  folderName?: string;
  isTask?: boolean;
  taskChecked?: boolean;
  taskCanceled?: boolean;
  taskCategory?: string;
  taskSchedule?: string;
  taskDueDate?: string;
  taskReminder?: string;
  taskFlag?: boolean;
  revision?: number;
  dailyDate?: string;
  sourceDocId?: string;
  sourceBlockId?: string;
  taskStatus?: UnifiedTaskStatus;
  taskScheduledIso?: string;
  taskDueIso?: string;
  taskReminderAt?: number;
  isSubDoc?: boolean;
  parentDocId?: string;
}

export type UnifiedTaskStatus = 'todo' | 'in_progress' | 'done' | 'canceled';

export interface UnifiedTaskItem {
  taskKey: string;
  docId: string;
  blockId: string;
  isStandalone: boolean;
  docTitle: string;
  content: string;
  status: UnifiedTaskStatus;
  scheduledIso?: string;
  dueIso?: string;
  reminderAt?: number;
  flag?: boolean;
  category?: string;
  sourceDocId?: string;
  ownerEmail?: string;
  updatedAt: number;
}

export interface UnifiedTaskCounts {
  inbox: number;
  today: number;
  upcoming: number;
  overdue: number;
  all: number;
}

export type NotificationKind = 'task_reminder' | 'comment' | 'comment_mention' | 'doc_shared';

export interface NotificationItem {
  id: string;
  userEmail: string;
  kind: NotificationKind;
  docId?: string;
  blockId?: string;
  actor?: string;
  payload: {
    title?: string;
    content?: string;
    quote?: string;
    author?: string;
    docTitle?: string;
    commentId?: string;
    blockType?: string;
    reminderId?: string;
    scheduledIso?: string;
    dueIso?: string;
    message?: string;
    [k: string]: unknown;
  };
  readAt: number;
  createdAt: number;
}

export type ReminderPreset = 'later' | 'today_later' | 'tomorrow_morning' | 'next_week' | 'custom';

export interface ReminderItem {
  id: string;
  source: 'custom' | 'task' | 'block';
  title: string;
  preset?: ReminderPreset | string;
  reminderAt: number;
  remindedAt?: number;
  resolvedAt: number;
  docId?: string;
  blockId?: string;
  docTitle?: string;
  ownerEmail?: string;
  createdAt: number;
  updatedAt: number;
}

export interface Folder {
  id: string;
  name: string;
  parentId?: string;
  order?: number;
  icon?: string;
  color?: string;
  deletedAt?: number;
}

export type AIProviderType = 'openrouter' | 'openai' | 'gemini' | 'custom';

export interface AIModelPricing {
  promptPerMillion: string;
  completionPerMillion: string;
  isFree: boolean;
}

export interface AIModelOption {
  id: string;
  name: string;
  description?: string;
  contextLength?: number;
  maxCompletionTokens?: number;
  modality?: string;
  inputModalities?: string[];
  outputModalities?: string[];
  supportedParameters?: string[];
  defaultParameters?: Record<string, any>;
  pricing?: AIModelPricing;
}

export interface AIChatImage {
  id: string;
  name?: string;
  mimeType: string;
  dataUrl: string;
}

export interface AIChatMessage {
  id: string;
  role: 'user' | 'ai';
  content: string;
  images?: AIChatImage[];
  action?: string;
  promptUsed?: string;
  isError?: boolean;
  isWelcome?: boolean;
  showQuickActions?: boolean;
  timestamp: string;
}

export interface AIConversation {
  id: string;
  workspaceId: string;
  title: string;
  model?: string;
  messages: AIChatMessage[];
  createdAt: number;
  updatedAt: number;
  lastOpenedAt: number;
}

export type PluginCategory = 'editor' | 'ai' | 'export' | 'templates';

export interface InstalledPluginState {
  pluginId: string;
  enabled: boolean;
  config?: Record<string, any>;
  installedAt: number;
  updatedAt?: number;
}

export interface CustomPluginBlockTemplate {
  type: BlockType;
  content: string;
  meta?: Record<string, any>;
}

export interface CustomPluginManifest {
  id: string;
  name: string;
  version: string;
  author?: string;
  category: PluginCategory;
  icon?: string;
  description: string;
  slashCommand?: string;
  slashTitle?: string;
  templateBlocks?: CustomPluginBlockTemplate[];
  aiSkillLabel?: string;
  aiSkillPrompt?: string;
  webhookUrl?: string;
  webhookSecret?: string;
  createdAt: number;
}

export interface PluginSettingField {
  key: string;
  label: string;
  type: 'text' | 'number' | 'select' | 'boolean';
  defaultValue: any;
  placeholder?: string;
  description?: string;
  options?: Array<{ label: string; value: string }>;
}

export interface PluginCatalogItem {
  id: string;
  name: string;
  version: string;
  author: string;
  category: PluginCategory;
  icon: string;
  badge?: string;
  description: string;
  mountLocationHint: string;
  defaultEnabled?: boolean;
  surfaceKind?: 'workspace_app' | 'tool';
  requiresEntitlement?: boolean;
  supportsBlockMark?: boolean;
  blockMarkLabel?: string;
  settingsSchema?: PluginSettingField[];
  isCustom?: boolean;
}

export interface WorkspaceSettings {
  aiProvider?: AIProviderType;
  aiBaseUrl?: string;
  aiKey?: string;
  aiModel?: string;
  aiTemperature?: number;
  aiMaxTokens?: number;
  aiTopP?: number;
  aiReasoningEffort?: '' | 'low' | 'medium' | 'high';
  aiSystemPrompt?: string;
  cfAccountId?: string;
  cfApiToken?: string;
  cfProjectName?: string;
  installedPlugins?: Record<string, InstalledPluginState>;
  customPlugins?: CustomPluginManifest[];
}

export interface WorkspaceMember {
  email: string;
  name?: string;
  role: 'owner' | 'editor' | 'viewer';
  addedAt: number;
}

export interface WorkspaceItem {
  id: string;
  name: string;
  type: 'personal' | 'team';
  ownerEmail?: string;
  role: string;
  memberCount: number;
  members?: WorkspaceMember[];
  isDefault?: boolean;
}

export interface WorkspaceMeta {
  workspaceId: string;
  name: string;
  type?: 'personal' | 'team';
  ownerEmail?: string;
  members?: WorkspaceMember[];
  folders: Folder[];
  docMeta: Record<string, DocSummary>;
  settings?: WorkspaceSettings;
}

export interface GraphNode {
  id: string;
  title: string;
  folderId: string;
  excerpt?: string;
  x?: number;
  y?: number;
  fx?: number | null;
  fy?: number | null;
}

export interface GraphLink {
  source: string | GraphNode;
  target: string | GraphNode;
  label?: string;
}

export interface GraphData {
  nodes: GraphNode[];
  links: GraphLink[];
  backlinks: Record<string, string[]>;
}

export interface MindmapNode {
  id: string;
  name: string;
  type: 'folder' | 'doc';
  children?: MindmapNode[];
}

export interface User {
  id: string;
  email: string;
  workspaces: string[];
  defaultWorkspaceId?: string;
  provider?: string;
  displayName?: string;
  avatarUrl?: string;
}

export interface DeleteWorkspaceResponse {
  deletedWorkspaceId: string;
  deletedWorkspaceName?: string;
  fallbackWorkspaceId: string;
  fallbackWorkspaceName?: string;
  token: string;
  user?: User;
}

export interface SharedDocItem {
  id: string;
  workspaceId: string;
  workspaceName: string;
  title: string;
  ownerEmail: string;
  ownerName: string;
  myRole: 'editor' | 'viewer';
  collaborationMode: string;
  createdAt: number;
  updatedAt: number;
  excerpt?: string;
  tags?: string[];
  isPublic?: boolean;
  publicUrl?: string;
}
