import { h, Fragment } from 'preact';
import { useState, useRef, useEffect } from 'preact/hooks';
import { ApiService } from '../../services/api';
import { currentUser, currentWorkspaceId, token } from '../../state/auth';
import {
  currentDoc,
  currentDocRole,
  workspaceMeta,
  lastSavedAt,
  sharedDocsCache,
  knownSubDocIds,
  registerKnownSubDocIdsFromDocs,
  upsertSharedDoc,
  normalizeFolderId,
  getDocFolderMutationSeq,
} from '../../state/docs';
import {
  showAISidebar,
  showFormatPanel,
  showHistoryPanel,
  sidebarCollapsed,
  aiCustomConfig,
  saveAiCustomConfig,
  aiAvailableModels,
  aiModelsLoading,
  AI_PROVIDER_PRESETS,
  inferAIProvider,
  settingsTargetMenu,
  showWorkspaceSettingsModal,
  toastMessage,
  activeView,
  isSharedDocView,
  openTabs,
  activeTabId,
  AppTab,
  aiSidebarWidth,
  DEFAULT_AI_SIDEBAR_WIDTH,
  startSidebarResize,
  tasksRefreshTrigger,
} from '../../state/ui';
import { isMobile, isTabletDown, viewportWidth } from '../../state/responsive';
import { AIChatImage, AIChatMessage, AIConversation, Document } from '../../types';
import {
  AI_MAX_IMAGES_PER_MESSAGE,
  extractFilesFromDataTransfer,
  extractImageFilesFromDataTransfer,
  processAIImageFiles,
} from '../../utils/aiImageHelper';
import {
  AI_CONVERSATION_RETENTION_DAYS,
  clearConversationPendingDelete,
  clearConversationPendingOpen,
  clearConversationPendingUpload,
  deleteLocalConversation,
  deriveConversationTitle,
  formatRelativeConversationTime,
  getConversationDaysRemaining,
  getConversationPreviewText,
  loadLocalConversations,
  markConversationPendingDelete,
  markConversationPendingOpen,
  markConversationPendingUpload,
  syncConversationsWithServer,
  touchLocalConversationOpened,
  upsertLocalConversation,
} from '../../services/aiConversations';
import {
  AI_MAX_SUBDOC_DEPTH,
  AI_MAX_SUBDOCS_PER_DOC,
  collectReferencedSubDocIds,
  extractDocTextForAI,
  extractSubDocIdsFromBlocks,
  getActiveTopLevelDocs,
  isActiveTopLevelDoc,
} from '../../utils/docFilter';
import { parseMarkdownToBlocks } from '../../utils/markdownParser';
import { isSafeMediaUrl } from '../../utils/inlineMarkdown';
import { buildTodayScheduleString } from '../../utils/taskOverdue';
import { playUISound } from '../../utils/soundHaptics';
import { LocalDocStore } from '../../services/idb';
import { getActiveAIPluginSkills, pendingAISkillPrompt } from '../../state/plugins';
import {
  LineIcon,
  SettingsIcon,
  GeminiSparkleIcon,
  SquarePenIcon,
  MaximizeIcon,
  MinimizeIcon,
  HistoryIcon,
  CloseIcon,
  CopyIcon,
  CheckIcon,
  StopSquareIcon,
  ImageIcon,
  AtSignIcon,
  PlusIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  FileTextIcon,
  GlobeIcon,
  CheckSquareIcon,
  RefreshIcon,
  TrashIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  MapPinIcon,
  EditIcon,
  OutlineListIcon,
} from '../Common/LineIcons';

const GEMINI_DRAWER_DEFAULT_WIDTH = 416;
const COMPACT_DESKTOP_DRAWER_DEFAULT_WIDTH = 340;
const MAX_REFERENCED_DOCS = 5;

type ChatMessage = AIChatMessage;

type MarkdownSegment =
  | { type: 'text'; content: string }
  | { type: 'code'; lang: string; content: string; closed: boolean };

interface QuickActionItem {
  id: string;
  label: string;
  prompt: string;
  icon: preact.JSX.Element;
}

const isWelcomeMessage = (m: ChatMessage): boolean =>
  Boolean(m.isWelcome || m.id === 'welcome' || m.id.startsWith('welcome-'));

const createWelcomeMessage = (): ChatMessage => ({
  id: 'welcome',
  role: 'ai',
  isWelcome: true,
  showQuickActions: true,
  content:
    '您可以直接點擊下方建議指令快速處理目前內容，或在下方輸入提問、貼上圖片與引用工作區文件。',
  timestamp: '剛剛',
});

// 純分段狀態機：解析 Fenced Code Block (```lang ... ```) 與一般文字區段，零 innerHTML
function splitMarkdownSegments(raw: string): MarkdownSegment[] {
  const lines = raw.split('\n');
  const segments: MarkdownSegment[] = [];
  let textLines: string[] = [];
  let inCode = false;
  let codeLang = '';
  let codeLines: string[] = [];

  const flushText = () => {
    if (textLines.length > 0) {
      segments.push({ type: 'text', content: textLines.join('\n') });
      textLines = [];
    }
  };

  for (const line of lines) {
    const fenceMatch = line.match(/^\s*```([a-zA-Z0-9_+#.-]*)\s*$/);
    if (!inCode && fenceMatch) {
      flushText();
      inCode = true;
      codeLang = (fenceMatch[1] || '').trim();
      codeLines = [];
      continue;
    }
    if (inCode && /^\s*```\s*$/.test(line)) {
      segments.push({
        type: 'code',
        lang: codeLang || 'text',
        content: codeLines.join('\n'),
        closed: true,
      });
      inCode = false;
      codeLang = '';
      codeLines = [];
      continue;
    }
    if (inCode) {
      codeLines.push(line);
    } else {
      textLines.push(line);
    }
  }

  if (inCode) {
    segments.push({
      type: 'code',
      lang: codeLang || 'text',
      content: codeLines.join('\n'),
      closed: false,
    });
  } else {
    flushText();
  }

  return segments;
}

const NRAFT_QUICK_ACTIONS: QuickActionItem[] = [
  {
    id: 'summarize',
    label: '重點摘要',
    prompt: '請結構化提煉這份文件的核心要點與關鍵結論',
    icon: <OutlineListIcon size={16} />,
  },
  {
    id: 'rewrite',
    label: '潤飾改寫',
    prompt: '請優化並潤飾目前文件的文字表達，使其更專業流暢',
    icon: <EditIcon size={16} />,
  },
  {
    id: 'continue',
    label: '繼續寫作',
    prompt: '請根據目前文件的上下文脈絡，自然地繼續向下撰寫延伸段落',
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M5 12h14" />
        <path d="M12 5l7 7-7 7" />
      </svg>
    ),
  },
  {
    id: 'action_items',
    label: '提取待辦事項',
    prompt: '請從目前文件中梳理並提取出具體可執行的待辦任務清單',
    icon: <CheckSquareIcon size={16} />,
  },
  {
    id: 'grammar',
    label: '修正拼字與文法',
    prompt: '請檢查並修正文件中的拼字、標點符號與語法問題',
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M4 7V4h16v3" />
        <path d="M9 20h6" />
        <path d="M12 4v16" />
      </svg>
    ),
  },
  {
    id: 'translate',
    label: '中英雙語翻譯',
    prompt: '請將目前文件的核心內容整理為繁體中文與專業英文雙語對照',
    icon: <GlobeIcon size={16} />,
  },
  {
    id: 'brainstorm',
    label: '腦力激盪',
    prompt: '請圍繞目前文件的主題，發散出 5 個具深度與創意的延伸構想',
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M9 18h6" />
        <path d="M10 22h4" />
        <path d="M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z" />
      </svg>
    ),
  },
];

export function AIAssistant() {
  const [prompt, setPrompt] = useState('');
  const [pendingImages, setPendingImages] = useState<AIChatImage[]>([]);
  const [imageError, setImageError] = useState<string | null>(null);
  const [isDraggingImage, setIsDraggingImage] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<AIChatImage | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>(() => [createWelcomeMessage()]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [showQuickModelPopover, setShowQuickModelPopover] = useState(false);
  const [quickModelQuery, setQuickModelQuery] = useState('');
  const [localDocsCache, setLocalDocsCache] = useState<Record<string, Document>>({});

  // Canvas 雙模式（右側抽屜 ↔ 全寬沉浸）與 D6 並排釘選狀態
  const [panelMode, setPanelMode] = useState<'drawer' | 'expanded'>('drawer');
  const [manualPinState, setManualPinState] = useState<boolean | null>(null);
  const [showRecentConvMenu, setShowRecentConvMenu] = useState(false);
  const [referencedDocIds, setReferencedDocIds] = useState<string[]>([]);
  const [showDocRefPopover, setShowDocRefPopover] = useState(false);
  const [docRefQuery, setDocRefQuery] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // 對話紀錄狀態（預設 14 天未開啟自動刪除）
  const [showHistoryView, setShowHistoryView] = useState(false);
  const [conversations, setConversations] = useState<AIConversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    conv: AIConversation;
    x: number;
    y: number;
    triggerEl: HTMLElement | null;
  } | null>(null);
  const [mobileSheetConv, setMobileSheetConv] = useState<AIConversation | null>(null);
  const [swipedConvId, setSwipedConvId] = useState<string | null>(null);

  const instanceIdPrefix = useRef(`nraft-ai-${Math.random().toString(36).slice(2, 7)}`).current;
  const imageInputId = `${instanceIdPrefix}-img-input`;
  const promptInputId = `${instanceIdPrefix}-prompt`;
  const imageErrorId = `${instanceIdPrefix}-img-err`;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dragDepthRef = useRef(0);
  const lightboxDialogRef = useRef<HTMLDialogElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const modelRowRef = useRef<HTMLDivElement>(null);
  const recentConvWrapRef = useRef<HTMLDivElement>(null);
  const docRefWrapRef = useRef<HTMLDivElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const mobileSheetDialogRef = useRef<HTMLDialogElement>(null);
  const activeConversationIdRef = useRef<string | null>(null);
  const conversationsRef = useRef<AIConversation[]>([]);
  const deletedConvIdsRef = useRef<Set<string>>(new Set());
  const activeStreamAbortRef = useRef<AbortController | null>(null);
  const activeStreamFlushRef = useRef<(() => void) | null>(null);
  const streamRafRef = useRef<number | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const promptValueRef = useRef<string>('');
  const streamingConvIdRef = useRef<string | null>(null);
  const streamingMsgIdRef = useRef<string | null>(null);
  const storageScopeRef = useRef<string>('');
  const longPressTimerRef = useRef<number | null>(null);
  const lastLongPressAtRef = useRef<number>(0);
  const lastSwipeAtRef = useRef<number>(0);
  const itemTouchStartRef = useRef<{ x: number; y: number; convId: string } | null>(null);
  const suppressDismissClickCleanupRef = useRef<(() => void) | null>(null);

  const wsIdForStorage = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || 'ws-default';
  const userKeyForStorage = currentUser.value?.id || currentUser.value?.email || 'local';
  const currentStorageScope = `${wsIdForStorage}::${userKeyForStorage}`;
  const isExpandedDesktop = panelMode === 'expanded' && !isTabletDown.value;
  // D6 並排釘選：桌面編輯器模式下預設啟用，方便邊寫筆記邊看 AI 回覆
  const effectivePinned =
    !isTabletDown.value && (manualPinState !== null ? manualPinState : activeView.value === 'editor');
  const effectivePinnedRef = useRef(effectivePinned);
  const manualPinStateRef = useRef(manualPinState);

  activeConversationIdRef.current = activeConversationId;
  conversationsRef.current = conversations;
  storageScopeRef.current = currentStorageScope;
  promptValueRef.current = prompt;
  effectivePinnedRef.current = effectivePinned;
  manualPinStateRef.current = manualPinState;

  const cancelStreamRaf = () => {
    if (streamRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(streamRafRef.current);
      streamRafRef.current = null;
    }
  };

  // 安全中止當前進行中的 AI SSE 串流：中止前先將非空 streamBuffer 寫入持久化快照，避免已生成長文蒸發
  const abortActiveStream = () => {
    cancelStreamRaf();
    const flush = activeStreamFlushRef.current;
    activeStreamFlushRef.current = null;
    if (flush) {
      try {
        flush();
      } catch {
        // ignore flush errors
      }
    }
    if (activeStreamAbortRef.current) {
      try {
        activeStreamAbortRef.current.abort();
      } catch {
        // ignore abort errors
      }
      activeStreamAbortRef.current = null;
    }
    streamingConvIdRef.current = null;
    streamingMsgIdRef.current = null;
    setIsStreaming(false);
  };

  // 載入並同步當前工作區與使用者的對話紀錄（自動清理 14 天未開啟項目）
  useEffect(() => {
    let active = true;
    abortActiveStream();
    deletedConvIdsRef.current.clear();
    const localList = loadLocalConversations(wsIdForStorage, userKeyForStorage);
    setConversations(localList);
    setActiveConversationId(null);
    setMessages([createWelcomeMessage()]);
    setPendingImages([]);
    setReferencedDocIds([]);
    setImageError(null);
    setShowHistoryView(false);
    setShowRecentConvMenu(false);
    setShowDocRefPopover(false);
    setContextMenu(null);
    setMobileSheetConv(null);
    setSwipedConvId(null);

    if (token.value) {
      syncConversationsWithServer(wsIdForStorage, userKeyForStorage, true)
        .then((synced) => {
          if (!active) return;
          setConversations(synced);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [wsIdForStorage, userKeyForStorage, token.value]);

  // 每次開啟對話紀錄檢視時，重新執行 14 天過期清理並同步伺服器
  useEffect(() => {
    if (!showHistoryView) return;
    let active = true;
    const refreshedLocal = loadLocalConversations(wsIdForStorage, userKeyForStorage);
    setConversations(refreshedLocal);
    if (
      activeConversationIdRef.current &&
      !refreshedLocal.some((c) => c.id === activeConversationIdRef.current)
    ) {
      setActiveConversationId(null);
      setMessages([createWelcomeMessage()]);
    }
    if (token.value) {
      syncConversationsWithServer(wsIdForStorage, userKeyForStorage, true)
        .then((synced) => {
          if (!active) return;
          setConversations(synced);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [showHistoryView, wsIdForStorage, userKeyForStorage]);

  // 同步載入本地快取文檔與子頁關聯，確保上下文與子頁內文即時精準（不含已刪除、任務與子頁）
  useEffect(() => {
    let active = true;
    const syncLocalCache = async () => {
      try {
        const allCached = await LocalDocStore.getAllDocs();
        if (!active || !Array.isArray(allCached)) return;
        const wsId = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || '';
        const map: Record<string, Document> = {};
        const validDocs: Document[] = [];
        for (const d of allCached) {
          if (!d?.id) continue;
          if (wsId && d.workspaceId && d.workspaceId !== wsId) continue;
          map[d.id] = d;
          validDocs.push(d);
        }
        registerKnownSubDocIdsFromDocs(validDocs);
        setLocalDocsCache(map);
      } catch {
        // ignore in test / non-IDB environments
      }
    };
    syncLocalCache();
    return () => {
      active = false;
    };
  }, [workspaceMeta.value?.docMeta, currentDoc.value?.id, currentDoc.value?.updatedAt, activeView.value, currentWorkspaceId.value]);

  useEffect(() => {
    if (!showHistoryView) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isStreaming, showHistoryView]);

  // 關閉桌面右鍵選單並還原焦點
  const closeContextMenu = (restoreFocus = false) => {
    const trigger = contextMenu?.triggerEl;
    setContextMenu(null);
    if (restoreFocus && trigger && typeof trigger.focus === 'function') {
      requestAnimationFrame(() => trigger.focus());
    }
  };

  // 桌面右鍵選單：focusgroup fallback、鍵盤方向鍵導覽與點擊外部關閉
  useEffect(() => {
    if (!contextMenu) return;
    const menuEl = contextMenuRef.current;
    if (!menuEl) return;

    const supportsFocusGroup =
      typeof HTMLElement !== 'undefined' && 'focusGroup' in HTMLElement.prototype;
    if (!supportsFocusGroup) {
      menuEl.setAttribute('role', 'menu');
      menuEl.querySelectorAll('button:not([role])').forEach((btn) => {
        btn.setAttribute('role', 'menuitem');
      });
    }

    const firstBtn = menuEl.querySelector('button:not(:disabled)') as HTMLButtonElement | null;
    firstBtn?.focus({ preventScroll: true });

    const handleMenuKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeContextMenu(true);
        return;
      }
      if (e.key === 'Tab') {
        closeContextMenu(false);
        return;
      }
      if (!supportsFocusGroup && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
        const items = Array.from(menuEl.querySelectorAll('button:not(:disabled)')) as HTMLButtonElement[];
        if (items.length === 0) return;
        const idx = items.indexOf(document.activeElement as HTMLButtonElement);
        let next = 0;
        if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = items.length - 1;
        else next = (idx + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
        e.preventDefault();
        items[next].focus({ preventScroll: true });
      }
    };

    const handleGlobalDismiss = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && menuEl.contains(target)) return;
      // 阻止同一次外部點擊繼續冒泡導致整個助理側欄被一併關閉
      e.stopPropagation();
      // 左鍵外部點擊關閉選單時，抑制緊接產生的 click 避免穿透開啟底下對話或瞬間重開「⋯」
      if (e.button === 0) {
        if (suppressDismissClickCleanupRef.current) {
          suppressDismissClickCleanupRef.current();
        }
        const suppressNextClick = (clickEvent: MouseEvent) => {
          clickEvent.preventDefault();
          clickEvent.stopPropagation();
          cleanup();
        };
        const timerId = window.setTimeout(() => cleanup(), 400);
        const cleanup = () => {
          document.removeEventListener('click', suppressNextClick, true);
          window.clearTimeout(timerId);
          if (suppressDismissClickCleanupRef.current === cleanup) {
            suppressDismissClickCleanupRef.current = null;
          }
        };
        suppressDismissClickCleanupRef.current = cleanup;
        document.addEventListener('click', suppressNextClick, { capture: true, once: true });
      }
      closeContextMenu(false);
    };

    const handleViewportDismiss = () => closeContextMenu(false);

    menuEl.addEventListener('keydown', handleMenuKeyDown);
    document.addEventListener('mousedown', handleGlobalDismiss, true);
    window.addEventListener('resize', handleViewportDismiss);
    window.addEventListener('scroll', handleViewportDismiss, true);
    return () => {
      menuEl.removeEventListener('keydown', handleMenuKeyDown);
      document.removeEventListener('mousedown', handleGlobalDismiss, true);
      window.removeEventListener('resize', handleViewportDismiss);
      window.removeEventListener('scroll', handleViewportDismiss, true);
    };
  }, [contextMenu]);

  // 模型快速切換 Popover：點擊模型列外任意區域自動關閉
  useEffect(() => {
    if (!showQuickModelPopover) return;
    const handlePopoverOutsideMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && modelRowRef.current?.contains(target)) return;
      setShowQuickModelPopover(false);
    };
    document.addEventListener('mousedown', handlePopoverOutsideMouseDown);
    return () => document.removeEventListener('mousedown', handlePopoverOutsideMouseDown);
  }, [showQuickModelPopover]);

  // 近 5 筆會話快速下拉膠囊：點擊外部自動收合
  useEffect(() => {
    if (!showRecentConvMenu) return;
    const handleConvMenuOutside = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && recentConvWrapRef.current?.contains(target)) return;
      setShowRecentConvMenu(false);
    };
    document.addEventListener('mousedown', handleConvMenuOutside);
    return () => document.removeEventListener('mousedown', handleConvMenuOutside);
  }, [showRecentConvMenu]);

  // @ 引用文件 Popover：點擊外部自動收合
  useEffect(() => {
    if (!showDocRefPopover) return;
    const handleDocRefOutside = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && docRefWrapRef.current?.contains(target)) return;
      setShowDocRefPopover(false);
    };
    document.addEventListener('mousedown', handleDocRefOutside);
    return () => document.removeEventListener('mousedown', handleDocRefOutside);
  }, [showDocRefPopover]);

  // 切換至行動／平板窄螢幕時，自動由全寬模式退回抽屜模式
  useEffect(() => {
    if (isTabletDown.value && panelMode === 'expanded') {
      setPanelMode('drawer');
    }
  }, [isTabletDown.value, panelMode]);

  // 輸入艙 textarea 自動增高（最高 180px）
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(Math.max(el.scrollHeight, 40), 180);
    el.style.height = `${nextHeight}px`;
  }, [prompt, showHistoryView, panelMode]);

  // 原生圖片放大預覽燈箱 (<dialog>) 生命週期
  useEffect(() => {
    const dialog = lightboxDialogRef.current;
    if (!dialog) return;
    if (lightboxImage) {
      try {
        if (!dialog.open) {
          if (typeof dialog.showModal === 'function') {
            dialog.showModal();
          } else {
            dialog.setAttribute('open', '');
          }
        }
      } catch {
        dialog.setAttribute('open', '');
      }
    } else if (dialog.open || dialog.hasAttribute('open')) {
      try {
        if (typeof dialog.close === 'function') {
          dialog.close();
        } else {
          dialog.removeAttribute('open');
        }
      } catch {
        dialog.removeAttribute('open');
      }
    }
  }, [lightboxImage]);

  // 手機底部操作表 (<dialog>) 生命週期與 closedby="any" 跨瀏覽器 fallback
  useEffect(() => {
    const dialog = mobileSheetDialogRef.current;
    if (!dialog) return;

    if (mobileSheetConv) {
      try {
        if (!dialog.open) {
          if (typeof dialog.showModal === 'function') {
            dialog.showModal();
          } else {
            dialog.setAttribute('open', '');
          }
        }
      } catch {
        dialog.setAttribute('open', '');
      }
    } else if (dialog.open || dialog.hasAttribute('open')) {
      try {
        if (typeof dialog.close === 'function') {
          dialog.close();
        } else {
          dialog.removeAttribute('open');
        }
      } catch {
        dialog.removeAttribute('open');
      }
    }

    if (!mobileSheetConv) return;

    const handleClose = () => {
      dialog.returnValue = '';
      setMobileSheetConv(null);
    };

    // Safari 等不支援 closedby="any" 時，採用指標座標邊界判定（避免誤關內邊距點擊與拖曳選取）
    const supportsClosedBy =
      typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;
    let pressedOutside = false;
    const isOutsideDialog = (e: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
      return (
        e.clientX < rect.left ||
        e.clientX > rect.right ||
        e.clientY < rect.top ||
        e.clientY > rect.bottom
      );
    };
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = isOutsideDialog(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutsideDialog(e)) {
        setMobileSheetConv(null);
      }
      pressedOutside = false;
    };

    dialog.addEventListener('close', handleClose);
    if (!supportsClosedBy) {
      dialog.addEventListener('pointerdown', onPointerDown);
      dialog.addEventListener('pointerup', onPointerUp);
    }
    return () => {
      dialog.removeEventListener('close', handleClose);
      if (!supportsClosedBy) {
        dialog.removeEventListener('pointerdown', onPointerDown);
        dialog.removeEventListener('pointerup', onPointerUp);
      }
    };
  }, [mobileSheetConv]);

  // 元件卸載時清除長按計時器、複製計時器、rAF、一次性點擊抑制與進行中串流
  useEffect(() => {
    return () => {
      cancelStreamRaf();
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
      }
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      if (suppressDismissClickCleanupRef.current) {
        suppressDismissClickCleanupRef.current();
      }
      const flush = activeStreamFlushRef.current;
      activeStreamFlushRef.current = null;
      if (flush) {
        try {
          flush();
        } catch {
          // ignore
        }
      }
      if (activeStreamAbortRef.current) {
        try {
          activeStreamAbortRef.current.abort();
        } catch {
          // ignore
        }
        activeStreamAbortRef.current = null;
      }
    };
  }, []);

  // 點擊 AI 助理聊天視窗以外的地方時自動收合（D6：桌面編輯器並排釘選時點擊編輯區不關閉）
  useEffect(() => {
    const handleOutsideMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (panelRef.current && panelRef.current.contains(target)) {
        return;
      }
      // 忽略點擊開啟/切換助理的觸發按鈕、設定對話框、右鍵選單與手機底部操作表
      if (
        target.closest('.nraft-assistant-fab') ||
        target.closest('.nraft-settings-secondary-btn') ||
        target.closest('.nui-floating-ai-assistant-btn') ||
        target.closest('.nraft-sidebar-resizer') ||
        target.closest('.nui-settings-dialog-card') ||
        target.closest('.nui-modal-overlay') ||
        target.closest('.nui-settings-dialog-backdrop') ||
        target.closest('.nraft-ai-history-menu') ||
        target.closest('.nraft-ai-action-sheet') ||
        target.closest('.nraft-ai-image-lightbox')
      ) {
        return;
      }
      // D6：桌面並排釘選生效時，點擊編輯文件主畫布與編輯器輔助工具列不自動關閉右側 AI 抽屜
      if (effectivePinnedRef.current) {
        if (manualPinStateRef.current === true) {
          return;
        }
        if (
          target.closest('.nraft-app__view-container') ||
          target.closest('.nraft-editor') ||
          target.closest('.nraft-editor-container') ||
          target.closest('.nraft-nui-inspector-panel') ||
          target.closest('.nraft-bubble-toolbar') ||
          target.closest('.nraft-slash-menu')
        ) {
          return;
        }
      }
      showAISidebar.value = false;
    };

    document.addEventListener('mousedown', handleOutsideMouseDown);
    return () => document.removeEventListener('mousedown', handleOutsideMouseDown);
  }, []);

  const buildMergedCacheSnapshot = (): {
    docMap: Record<string, Document>;
    subDocIds: Set<string>;
  } => {
    const docMap: Record<string, Document> = {
      ...localDocsCache,
      ...sharedDocsCache.value,
    };
    if (currentDoc.value?.id) {
      docMap[currentDoc.value.id] = currentDoc.value;
    }
    const subDocIds = new Set<string>(knownSubDocIds.value);
    for (const id of collectReferencedSubDocIds(Object.values(docMap))) {
      subDocIds.add(id);
    }
    return { docMap, subDocIds };
  };

  // 統一判斷目前處於單篇文件編輯上下文，還是工作區所有文件上下文
  const resolveContextScope = (
    docMap: Record<string, Document>,
    subDocIds: Set<string>
  ): {
    isSingleDoc: boolean;
    topLevelDocs: ReturnType<typeof getActiveTopLevelDocs>;
  } => {
    const docMetaMap = workspaceMeta.value?.docMeta || {};
    const topLevelDocs = getActiveTopLevelDocs(docMetaMap, {
      referencedSubDocIds: subDocIds,
      cachedDocs: docMap,
    });
    const activeDoc = currentDoc.value;
    const isSingleDoc =
      Boolean(activeDoc) &&
      (activeView.value === 'editor' ||
        (topLevelDocs.length === 0 && !docMetaMap[activeDoc!.id]));
    return { isSingleDoc, topLevelDocs };
  };

  // 取得目前上下文標題與文字（同步版，供頂部膠囊列展示概況）
  const getDocContext = (): {
    title: string;
    text: string;
    blockCount: number;
    scope: 'doc' | 'workspace';
  } => {
    const docMetaMap = workspaceMeta.value?.docMeta || {};
    const { docMap, subDocIds } = buildMergedCacheSnapshot();
    const { isSingleDoc, topLevelDocs } = resolveContextScope(docMap, subDocIds);

    if (isSingleDoc && currentDoc.value) {
      const text = extractDocTextForAI(currentDoc.value, {
        docMeta: docMetaMap,
        subDocsMap: docMap,
      });
      return {
        title: currentDoc.value.title || '未命名文件',
        text,
        blockCount: currentDoc.value.blocks.length,
        scope: 'doc',
      };
    }

    // 在「所有文件」、資料夾、任務中心等工作區總覽視圖，僅統計頂層活躍文件（不含垃圾桶、任務與卡片／子頁面）
    if (topLevelDocs.length > 0) {
      const previewSections: string[] = [];
      let totalBlocks = 0;
      for (const d of topLevelDocs) {
        const cached = docMap[d.id];
        if (cached && Array.isArray(cached.blocks) && cached.blocks.length > 0) {
          totalBlocks += cached.blocks.length;
          const body = extractDocTextForAI(cached, {
            docMeta: docMetaMap,
            subDocsMap: docMap,
          });
          if (body.trim()) {
            previewSections.push(`【文件《${cached.title || d.title || '未命名'}》】：\n${body}`);
          }
        }
      }
      const fallbackListText = topLevelDocs.map((d) => `- 文件《${d.title || '未命名'}》`).join('\n');
      return {
        title: `${workspaceMeta.value?.name || '工作區'} (${topLevelDocs.length} 篇文件)`,
        text: previewSections.length > 0 ? previewSections.join('\n\n') : fallbackListText,
        blockCount: totalBlocks || topLevelDocs.length,
        scope: 'workspace',
      };
    }

    return { title: '全域知識庫', text: '', blockCount: 0, scope: 'workspace' };
  };

  // 載入指定文件實體（記憶體快取 -> IndexedDB -> 登入後向後端補抓）
  const loadDocEntityForAI = async (
    docId: string,
    workingMap: Record<string, Document>
  ): Promise<Document | null> => {
    if (!docId) return null;
    const docMetaMap = workspaceMeta.value?.docMeta || {};
    if (docMetaMap[docId]?.deletedAt && docMetaMap[docId].deletedAt! > 0) {
      return null;
    }

    const existing = workingMap[docId];
    if (existing && Array.isArray(existing.blocks)) {
      return existing.deletedAt && existing.deletedAt > 0 ? null : existing;
    }

    try {
      const cached = await LocalDocStore.getDoc(docId);
      if (cached && Array.isArray(cached.blocks)) {
        if (cached.deletedAt && cached.deletedAt > 0) return null;
        workingMap[docId] = cached;
        registerKnownSubDocIdsFromDocs([cached]);
        return cached;
      }
    } catch {
      // ignore IDB errors
    }

    if (token.value && typeof ApiService?.getDoc === 'function') {
      const wsId =
        docMetaMap[docId]?.workspaceId ||
        currentWorkspaceId.value ||
        workspaceMeta.value?.workspaceId ||
        '';
      if (wsId) {
        try {
          const res = await ApiService.getDoc(wsId, docId);
          if (res?.document && !(res.document.deletedAt && res.document.deletedAt > 0)) {
            workingMap[docId] = res.document;
            upsertSharedDoc(res.document);
            LocalDocStore.putDoc(res.document).catch(() => {});
            return res.document;
          }
        } catch {
          // 靜默容錯，退回既有摘要
        }
      }
    }
    return null;
  };

  // 遞迴預載單篇母文件內嵌的所有活躍卡片／子頁面內文（防循環、限制深度與上限，不增加頂層篇數）
  const preloadActiveSubDocsTree = async (
    rootDoc: Document,
    workingMap: Record<string, Document>
  ): Promise<void> => {
    const visited = new Set<string>([rootDoc.id]);
    const queue: Array<{ doc: Document; depth: number }> = [{ doc: rootDoc, depth: 0 }];
    let loadedCount = 0;

    while (queue.length > 0 && loadedCount < AI_MAX_SUBDOCS_PER_DOC) {
      const { doc, depth } = queue.shift()!;
      if (depth >= AI_MAX_SUBDOC_DEPTH) continue;
      const subIds = extractSubDocIdsFromBlocks(doc.blocks, doc.id);
      for (const subId of subIds) {
        if (visited.has(subId) || loadedCount >= AI_MAX_SUBDOCS_PER_DOC) continue;
        visited.add(subId);
        const subDoc = await loadDocEntityForAI(subId, workingMap);
        if (subDoc) {
          loadedCount += 1;
          queue.push({ doc: subDoc, depth: depth + 1 });
        }
      }
    }
  };

  // 深度解析全域真實上下文（非同步版，讀取頂層活躍文件並附掛嵌入的活躍卡片／子頁內文送給 AI，但不增加文件篇數）
  const resolveFullDocContext = async (): Promise<{
    title: string;
    text: string;
    blockCount: number;
    scope: 'doc' | 'workspace';
  }> => {
    const docMetaMap = workspaceMeta.value?.docMeta || {};
    const { docMap, subDocIds } = buildMergedCacheSnapshot();
    const workingMap: Record<string, Document> = { ...docMap };
    const workingSubDocIds = new Set<string>(subDocIds);

    try {
      const allCached = await LocalDocStore.getAllDocs();
      const wsId = currentWorkspaceId.value || workspaceMeta.value?.workspaceId || '';
      for (const d of allCached || []) {
        if (!d?.id) continue;
        if (wsId && d.workspaceId && d.workspaceId !== wsId) continue;
        if (!workingMap[d.id]) {
          workingMap[d.id] = d;
        }
        for (const subId of extractSubDocIdsFromBlocks(d.blocks, d.id)) {
          workingSubDocIds.add(subId);
        }
      }
    } catch {
      // ignore
    }

    const { isSingleDoc, topLevelDocs } = resolveContextScope(workingMap, workingSubDocIds);

    if (isSingleDoc && currentDoc.value) {
      workingMap[currentDoc.value.id] = currentDoc.value;
      await preloadActiveSubDocsTree(currentDoc.value, workingMap);
      const text = extractDocTextForAI(currentDoc.value, {
        docMeta: docMetaMap,
        subDocsMap: workingMap,
      });
      return {
        title: currentDoc.value.title || '未命名文件',
        text,
        blockCount: currentDoc.value.blocks.length,
        scope: 'doc',
      };
    }

    if (topLevelDocs.length === 0) {
      return { title: '全域知識庫', text: '', blockCount: 0, scope: 'workspace' };
    }

    // 第一階段：載入候選頂層文件實體，補齊舊資料未標記之 subDocId 引用集合
    const loadedCandidates: Array<{ summary: (typeof topLevelDocs)[number]; doc: Document | null }> = [];
    for (const d of topLevelDocs) {
      const docEntity = await loadDocEntityForAI(d.id, workingMap);
      if (docEntity) {
        for (const subId of extractSubDocIdsFromBlocks(docEntity.blocks, docEntity.id)) {
          workingSubDocIds.add(subId);
        }
      }
      loadedCandidates.push({ summary: d, doc: docEntity });
    }

    // 第二階段：以補齊後的引用集合與實體資料再次過濾，避免冷啟動將舊未標記子頁誤算為頂層文件
    const finalTopCandidates = loadedCandidates.filter(({ summary }) =>
      isActiveTopLevelDoc(summary, {
        referencedSubDocIds: workingSubDocIds,
        cachedDocs: workingMap,
      })
    );
    if (finalTopCandidates.length === 0) {
      return { title: '全域知識庫', text: '', blockCount: 0, scope: 'workspace' };
    }

    const docSections: string[] = [];
    let totalBlocks = 0;

    for (const { summary: d, doc: docEntity } of finalTopCandidates) {
      if (docEntity) {
        await preloadActiveSubDocsTree(docEntity, workingMap);
        totalBlocks += docEntity.blocks?.length || 0;
        const body = extractDocTextForAI(docEntity, {
          docMeta: docMetaMap,
          subDocsMap: workingMap,
        });
        if (body.trim()) {
          docSections.push(`【文件《${docEntity.title || d.title || '未命名'}》】：\n${body}`);
        } else {
          docSections.push(`【文件《${docEntity.title || d.title || '未命名'}》】：\n（目前沒有內容）`);
        }
      } else {
        docSections.push(`- 文件《${d.title || '未命名'}》`);
      }
    }

    const fullText = docSections.join('\n\n');
    return {
      title: `${workspaceMeta.value?.name || '工作區'} (${finalTopCandidates.length} 篇文件)`,
      text: fullText || finalTopCandidates.map(({ summary: d }) => `- 文件《${d.title || '未命名'}》`).join('\n'),
      blockCount: totalBlocks || finalTopCandidates.length,
      scope: 'workspace',
    };
  };

  // 解析文字中所有待辦事項行
  const extractTodoListFromMarkdown = (markdown: string): string[] => {
    if (!markdown) return [];
    const lines = markdown.split('\n');
    const results: string[] = [];
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      // 匹配 - [ ] ..., - [x] ..., * [ ] ..., ☐ ..., ☑ ..., 1. [ ] ...
      const todoMatch = trimmed.match(/^(?:[-*]|\d+\.)?\s*(?:\[[ xX]\]|☐|☑)\s*(.+)$/);
      if (todoMatch && todoMatch[1]) {
        let itemText = todoMatch[1].trim();
        // 清理標記與語助詞
        itemText = itemText.replace(/^確認並落實[：:]\s*/, '').replace(/^落實[：:]\s*/, '').trim();
        itemText = itemText.replace(/^\*\*(.*?)\*\*$/, '$1').trim();
        if (itemText && !results.includes(itemText)) {
          results.push(itemText);
        }
      }
    }
    return results;
  };

  // 判斷文字是否包含待辦事項
  const hasTodoItems = (text: string): boolean => {
    return /(?:\[[ xX]\]|☐|☑)/.test(text);
  };

  // 將提取的待辦項目即時同步至使用者的代辦清單 (TasksHub / LocalDocStore / 後端)
  const syncExtractedTodosToTaskList = async (markdownText: string, showToast = true): Promise<number> => {
    const isReadOnlyContext =
      isSharedDocView.value || (Boolean(currentDoc.value) && currentDocRole.value === 'viewer');
    if (isReadOnlyContext) {
      if (showToast) {
        toastMessage.value = { text: '目前為唯讀檢視權限，無法同步建立待辦事項' };
      }
      return 0;
    }

    const items = extractTodoListFromMarkdown(markdownText);
    if (items.length === 0) {
      if (showToast) {
        toastMessage.value = { text: '未在內容中偵測到可提取的待辦項目' };
      }
      return 0;
    }

    const wsId = currentWorkspaceId.value || 'ws-default';
    const now = Date.now();
    const todaySchedule = buildTodayScheduleString(new Date(now));
    const nextMeta = { ...(workspaceMeta.value?.docMeta || {}) };
    let syncedCount = 0;
    let failedCount = 0;
    let lastErrMsg = '';

    for (let i = 0; i < items.length; i++) {
      const taskContent = items[i];
      const docId = `task-ai-${now}-${i}-${Math.random().toString(36).substring(2, 7)}`;
      const blkId = `blk-ai-${now}-${i}`;
      const newTaskDoc: any = {
        id: docId,
        workspaceId: wsId,
        folderId: '',
        title: taskContent,
        isTask: true,
        taskChecked: false,
        taskCategory: 'inbox',
        taskSchedule: todaySchedule,
        taskFlag: false,
        blocks: [
          {
            id: blkId,
            type: 'todo',
            content: taskContent,
            meta: { checked: false, schedule: todaySchedule, category: '收件匣' },
          },
        ],
        outgoingLinks: [],
        createdAt: now + i,
        updatedAt: now + i,
      };

      try {
        if (token.value && typeof ApiService?.saveDoc === 'function') {
          await ApiService.saveDoc(wsId, newTaskDoc);
        }
        await LocalDocStore.putDoc(newTaskDoc);
        syncedCount += 1;
        nextMeta[docId] = {
          id: docId,
          folderId: '',
          title: taskContent,
          createdAt: now + i,
          updatedAt: now + i,
          isTask: true,
          taskChecked: false,
          taskCategory: 'inbox',
          taskSchedule: todaySchedule,
          taskFlag: false,
        };
      } catch (err: any) {
        failedCount += 1;
        lastErrMsg = err?.message || '權限不足或伺服器異常';
        console.warn('儲存 AI 任務失敗:', err);
      }
    }

    if (syncedCount === 0) {
      if (showToast) {
        toastMessage.value = {
          text: `同步待辦事項失敗：${lastErrMsg || '請確認編輯權限與網路連線'}`,
        };
      }
      return 0;
    }

    playUISound('complete');
    if (workspaceMeta.value) {
      workspaceMeta.value = {
        ...workspaceMeta.value,
        docMeta: nextMeta,
      };
    }

    // 觸發 TasksHub 即時刷新最新任務清單
    tasksRefreshTrigger.value++;

    if (showToast) {
      toastMessage.value = {
        text:
          failedCount > 0
            ? `已同步 ${syncedCount} 項待辦事項（另有 ${failedCount} 項失敗：${lastErrMsg}）`
            : `已將 ${syncedCount} 項 AI 提取的待辦事項同步至您的代辦清單！`,
      };
    }
    return syncedCount;
  };

  // 持久化當前或指定對話至本地與後端（只保存已產生使用者互動的對話，且絕不復活已刪或跨工作區對話）
  const persistConversationSnapshot = (
    convId: string,
    title: string,
    nextMessages: ChatMessage[],
    modelName: string,
    expectedScope?: string
  ) => {
    if (deletedConvIdsRef.current.has(convId)) return;
    if (expectedScope && storageScopeRef.current !== expectedScope) return;

    // 過濾尚未產生文字的空 AI 佔位訊息，避免中斷或刷新時留下永久思考動畫
    const cleanMessages = nextMessages.filter(
      (m) => !(m.role === 'ai' && !isWelcomeMessage(m) && !m.isError && !m.content.trim())
    );
    const hasUserMsg = cleanMessages.some(
      (m) => m.role === 'user' && (m.content.trim() || (m.images && m.images.length > 0))
    );
    if (!hasUserMsg) return;

    const now = Date.now();
    const existing = conversationsRef.current.find((c) => c.id === convId);
    const conv: AIConversation = {
      id: convId,
      workspaceId: wsIdForStorage,
      title: existing?.title || title || '新對話',
      model: modelName || existing?.model || '',
      messages: cleanMessages,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      lastOpenedAt: now,
    };

    const updatedList = upsertLocalConversation(wsIdForStorage, userKeyForStorage, conv, now);
    setConversations(updatedList);
    if (token.value && typeof ApiService?.saveAIConversation === 'function') {
      markConversationPendingUpload(wsIdForStorage, userKeyForStorage, conv.id);
      ApiService.saveAIConversation(wsIdForStorage, conv)
        .then(() => clearConversationPendingUpload(wsIdForStorage, userKeyForStorage, conv.id))
        .catch(() => {});
    } else {
      markConversationPendingUpload(wsIdForStorage, userKeyForStorage, conv.id);
    }
  };

  // 開啟全新對話
  const handleStartNewConversation = () => {
    playUISound('click');
    abortActiveStream();
    setActiveConversationId(null);
    setMessages([createWelcomeMessage()]);
    setPendingImages([]);
    setReferencedDocIds([]);
    setImageError(null);
    setShowQuickModelPopover(false);
    setShowRecentConvMenu(false);
    setShowDocRefPopover(false);
    setShowHistoryView(false);
    setContextMenu(null);
    setMobileSheetConv(null);
    setSwipedConvId(null);
  };

  // 從對話紀錄開啟既有對話並刷新 14 天最後開啟時間
  const handleOpenConversation = (conv: AIConversation) => {
    playUISound('click');
    if (activeStreamAbortRef.current && streamingConvIdRef.current !== conv.id) {
      abortActiveStream();
    }
    deletedConvIdsRef.current.delete(conv.id);
    const now = Date.now();
    const updatedList = touchLocalConversationOpened(wsIdForStorage, userKeyForStorage, conv.id, now);
    setConversations(updatedList);
    activeConversationIdRef.current = conv.id;
    setActiveConversationId(conv.id);
    setMessages(conv.messages && conv.messages.length > 0 ? conv.messages : [createWelcomeMessage()]);
    setPendingImages([]);
    setReferencedDocIds([]);
    setImageError(null);
    setShowQuickModelPopover(false);
    setShowRecentConvMenu(false);
    setShowDocRefPopover(false);
    setShowHistoryView(false);
    setContextMenu(null);
    setMobileSheetConv(null);
    setSwipedConvId(null);

    markConversationPendingOpen(wsIdForStorage, userKeyForStorage, conv.id, now);
    if (token.value && typeof ApiService?.markAIConversationOpened === 'function') {
      ApiService.markAIConversationOpened(wsIdForStorage, conv.id)
        .then(() => clearConversationPendingOpen(wsIdForStorage, userKeyForStorage, conv.id))
        .catch(() => {});
    }
  };

  // 切換 @ 引用文件選取狀態（上限 5 篇）
  const handleToggleReferencedDoc = (docId: string) => {
    playUISound('click');
    setReferencedDocIds((prev) => {
      if (prev.includes(docId)) {
        return prev.filter((id) => id !== docId);
      }
      if (prev.length >= MAX_REFERENCED_DOCS) {
        toastMessage.value = { text: `單次最多可額外引用 ${MAX_REFERENCED_DOCS} 篇文件` };
        return prev;
      }
      return [...prev, docId];
    });
  };

  // 刪除指定對話紀錄（同步本地與後端，並防止正在串流中的對話復活）
  const handleDeleteConversation = (conv: AIConversation) => {
    playUISound('click');
    deletedConvIdsRef.current.add(conv.id);
    if (streamingConvIdRef.current === conv.id) {
      abortActiveStream();
    }
    const updatedList = deleteLocalConversation(wsIdForStorage, userKeyForStorage, conv.id);
    setConversations(updatedList);
    if (activeConversationIdRef.current === conv.id) {
      setActiveConversationId(null);
      setMessages([createWelcomeMessage()]);
      setPendingImages([]);
      setImageError(null);
    }
    setContextMenu(null);
    setMobileSheetConv(null);
    setSwipedConvId(null);
    toastMessage.value = { text: '已刪除對話紀錄' };

    markConversationPendingDelete(wsIdForStorage, userKeyForStorage, conv.id);
    if (token.value && typeof ApiService?.deleteAIConversation === 'function') {
      ApiService.deleteAIConversation(wsIdForStorage, conv.id)
        .then(() => clearConversationPendingDelete(wsIdForStorage, userKeyForStorage, conv.id))
        .catch(() => {});
    }
  };

  // 展開桌面右鍵選單（含視窗邊界防溢出 clamping）
  const openHistoryContextMenu = (
    conv: AIConversation,
    clientX: number,
    clientY: number,
    triggerEl: HTMLElement | null
  ) => {
    const menuWidth = 176;
    const menuHeight = 104;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const clampedX = Math.max(8, Math.min(clientX, vw - menuWidth - 8));
    const clampedY = Math.max(8, Math.min(clientY, vh - menuHeight - 8));
    setContextMenu({ conv, x: clampedX, y: clampedY, triggerEl });
  };

  // 手機／觸控裝置互動：支援長按彈出底部操作表 & 左滑露出刪除按鈕
  const clearLongPressTimer = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const handleHistoryItemTouchStart = (e: TouchEvent, conv: AIConversation) => {
    if (!e.touches || e.touches.length === 0) return;
    const touch = e.touches[0];
    itemTouchStartRef.current = { x: touch.clientX, y: touch.clientY, convId: conv.id };
    clearLongPressTimer();

    longPressTimerRef.current = window.setTimeout(() => {
      lastLongPressAtRef.current = Date.now();
      longPressTimerRef.current = null;
      playUISound('click');
      setSwipedConvId(null);
      setMobileSheetConv(conv);
    }, 480);
  };

  const handleHistoryItemTouchMove = (e: TouchEvent) => {
    const start = itemTouchStartRef.current;
    if (!start || !e.touches || e.touches.length === 0) return;
    const touch = e.touches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.hypot(dx, dy) > 10) {
      clearLongPressTimer();
    }
  };

  const handleHistoryItemTouchEnd = (e: TouchEvent, conv: AIConversation) => {
    clearLongPressTimer();
    const start = itemTouchStartRef.current;
    itemTouchStartRef.current = null;
    if (!start || !e.changedTouches || e.changedTouches.length === 0) return;

    const touch = e.changedTouches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;

    // 左滑露出刪除按鈕（嚴格區分水平滑動與斜向垂直捲動，並同步重置外層抽屜觸控狀態）
    if (dx < -36 && Math.abs(dx) > Math.abs(dy) * 1.35 && Math.abs(dy) < 60) {
      e.stopPropagation();
      touchStartX.current = null;
      touchStartY.current = null;
      lastSwipeAtRef.current = Date.now();
      setSwipedConvId(conv.id);
      return;
    }
    // 已展開左滑刪除按鈕時，右滑先收回刪除按鈕並阻止關閉外層抽屜
    if (dx > 28 && Math.abs(dx) > Math.abs(dy) * 1.35 && Math.abs(dy) < 60 && swipedConvId === conv.id) {
      e.stopPropagation();
      touchStartX.current = null;
      touchStartY.current = null;
      lastSwipeAtRef.current = Date.now();
      setSwipedConvId(null);
    }
  };

  const handleAddImageFiles = async (files: File[]) => {
    if (!files || files.length === 0) return;
    const { images: accepted, errors } = await processAIImageFiles(
      files,
      pendingImages.length,
      AI_MAX_IMAGES_PER_MESSAGE
    );
    if (accepted.length > 0) {
      setPendingImages((prev) => [...prev, ...accepted].slice(0, AI_MAX_IMAGES_PER_MESSAGE));
      playUISound('click');
    }
    setImageError(errors.length > 0 ? errors[0] : null);
  };

  const handleFileInputChange = async (e: Event) => {
    const input = e.target as HTMLInputElement;
    const files = input.files ? Array.from(input.files) : [];
    input.value = '';
    await handleAddImageFiles(files);
  };

  const handleRemovePendingImage = (imageId: string) => {
    playUISound('click');
    setPendingImages((prev) => prev.filter((img) => img.id !== imageId));
    setImageError(null);
  };

  const handleComposerPaste = (e: ClipboardEvent) => {
    const pastedImages = extractImageFilesFromDataTransfer(e.clipboardData);
    if (pastedImages.length === 0) return;
    e.preventDefault();
    void handleAddImageFiles(pastedImages);
  };

  const hasDraggedFiles = (e: DragEvent): boolean => {
    const types = Array.from(e.dataTransfer?.types || []);
    return types.includes('Files') || (e.dataTransfer?.files?.length || 0) > 0;
  };

  const handlePanelDragEnter = (e: DragEvent) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingImage(true);
  };

  const handlePanelDragOver = (e: DragEvent) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  };

  const handlePanelDragLeave = (e: DragEvent) => {
    if (!isDraggingImage && dragDepthRef.current === 0) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingImage(false);
    }
  };

  const handlePanelDrop = (e: DragEvent) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingImage(false);
    const droppedFiles = extractFilesFromDataTransfer(e.dataTransfer, false);
    if (droppedFiles.length > 0) {
      void handleAddImageFiles(droppedFiles);
    }
  };

  const handleAction = async (action: string, customPrompt?: string, actionLabel?: string) => {
    // 同時檢查 state 與同步 ref 鎖，避免同一個 event tick 雙擊按鈕併發發出重複串流
    if (isStreaming || activeStreamAbortRef.current) return;

    const userText = (customPrompt || prompt).trim();
    const attachedImages = [...pendingImages];
    const attachedRefDocIds = [...referencedDocIds];
    if (!userText && attachedImages.length === 0 && action === 'qa') return;

    // 送出當下即擷取並清空本次草稿、待傳圖片與額外引用文件，避免 await resolveFullDocContext 期間新輸入遭誤清
    const clearedDraftFromComposer = !customPrompt;
    if (clearedDraftFromComposer) {
      setPrompt('');
    }
    if (attachedImages.length > 0) {
      setPendingImages([]);
      setImageError(null);
    }
    if (attachedRefDocIds.length > 0) {
      setReferencedDocIds([]);
    }

    const callScope = storageScopeRef.current;
    const originConvId = activeConversationIdRef.current;
    const controller = new AbortController();
    activeStreamAbortRef.current = controller;

    setIsStreaming(true);
    setShowHistoryView(false);
    setShowQuickModelPopover(false);
    setShowRecentConvMenu(false);
    setShowDocRefPopover(false);
    playUISound('click');

    // 解析真實完整的知識庫內容作為上下文
    let ctx: { title: string; text: string; blockCount: number; scope: 'doc' | 'workspace' };
    try {
      ctx = await resolveFullDocContext();
    } catch {
      ctx = getDocContext();
    }

    // 若使用者透過 @ 引用額外文件，補載實體內文附掛於上下文尾端（未選取時保持原上下文不變）
    if (attachedRefDocIds.length > 0) {
      const docMetaMap = workspaceMeta.value?.docMeta || {};
      const { docMap } = buildMergedCacheSnapshot();
      const refWorkingMap: Record<string, Document> = { ...docMap };
      const extraSections: string[] = [];
      for (const refId of attachedRefDocIds) {
        if (ctx.scope === 'doc' && currentDoc.value?.id === refId) continue;
        const refDoc = await loadDocEntityForAI(refId, refWorkingMap);
        const fallbackTitle = docMetaMap[refId]?.title || '未命名文件';
        if (refDoc) {
          await preloadActiveSubDocsTree(refDoc, refWorkingMap);
          const body = extractDocTextForAI(refDoc, {
            docMeta: docMetaMap,
            subDocsMap: refWorkingMap,
          });
          if (body.trim()) {
            extraSections.push(`【引用文件《${refDoc.title || fallbackTitle}》】：\n${body}`);
          } else {
            extraSections.push(`【引用文件《${refDoc.title || fallbackTitle}》】：（目前沒有內容）`);
          }
        } else if (docMetaMap[refId]) {
          extraSections.push(`- 引用文件《${fallbackTitle}》`);
        }
      }
      if (extraSections.length > 0) {
        ctx = {
          ...ctx,
          text: ctx.text
            ? `${ctx.text}\n\n---\n${extraSections.join('\n\n')}`
            : extraSections.join('\n\n'),
        };
      }
    }

    // 若解析上下文期間已被中止、切換工作區或已切換至其他歷史對話，立即停止避免覆寫髒狀態
    if (
      controller.signal.aborted ||
      storageScopeRef.current !== callScope ||
      activeConversationIdRef.current !== originConvId
    ) {
      // 若仍停留在同工作區與同對話且輸入框尚未被重新輸入，還原本次未送出的草稿與圖片
      if (
        storageScopeRef.current === callScope &&
        activeConversationIdRef.current === originConvId &&
        !promptValueRef.current
      ) {
        if (clearedDraftFromComposer && userText) {
          setPrompt(userText);
        }
        if (attachedImages.length > 0) {
          setPendingImages(attachedImages);
        }
        if (attachedRefDocIds.length > 0) {
          setReferencedDocIds(attachedRefDocIds);
        }
      }
      if (activeStreamAbortRef.current === controller) {
        activeStreamAbortRef.current = null;
        activeStreamFlushRef.current = null;
        streamingConvIdRef.current = null;
        streamingMsgIdRef.current = null;
        setIsStreaming(false);
      }
      return;
    }

    const nowTs = Date.now();
    const userMsg: ChatMessage = {
      id: `user-${nowTs}`,
      role: 'user',
      content: userText,
      images: attachedImages.length > 0 ? attachedImages : undefined,
      action,
      timestamp: new Date(nowTs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    const aiMsgId = `ai-${nowTs + 1}`;
    const aiPlaceholder: ChatMessage = {
      id: aiMsgId,
      role: 'ai',
      content: '',
      action,
      promptUsed: userText || (attachedImages.length > 0 ? '請分析附帶圖片內容' : ''),
      timestamp: new Date(nowTs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    const customCfg = aiCustomConfig.value;
    const wsCfg = workspaceMeta.value?.settings;
    const effectiveKey = customCfg.aiKey || wsCfg?.aiKey || '';
    const effectiveUrl = customCfg.aiBaseUrl || wsCfg?.aiBaseUrl || '';
    const effectiveModel = customCfg.aiModel || wsCfg?.aiModel || '';
    const effectiveProvider =
      customCfg.aiProvider ||
      wsCfg?.aiProvider ||
      inferAIProvider({ aiBaseUrl: effectiveUrl, aiKey: effectiveKey });
    const resolvedModelLabel = effectiveKey
      ? effectiveModel || AI_PROVIDER_PRESETS[effectiveProvider].defaultModel || 'OpenRouter AI'
      : 'Smart AI (內建)';

    // 若尚未建立對話 ID，於第一則使用者互動時自動建立並綁定對話紀錄
    const targetConvId =
      activeConversationIdRef.current ||
      `conv-${nowTs}-${Math.random().toString(36).slice(2, 7)}`;
    deletedConvIdsRef.current.delete(targetConvId);
    streamingConvIdRef.current = targetConvId;
    streamingMsgIdRef.current = aiMsgId;

    const isNewConv = !activeConversationIdRef.current;
    const derivedTitle = deriveConversationTitle(
      userText || (attachedImages.length > 0 ? '圖片分析對話' : ''),
      actionLabel ? (ctx.title && ctx.scope === 'doc' ? `${actionLabel} · ${ctx.title}` : actionLabel) : undefined
    );

    const prevSnapshot = messages;
    const baseMessages = [...prevSnapshot, userMsg, aiPlaceholder];
    if (isNewConv) {
      activeConversationIdRef.current = targetConvId;
      setActiveConversationId(targetConvId);
    }
    setMessages(baseMessages);
    persistConversationSnapshot(targetConvId, derivedTitle, baseMessages, resolvedModelLabel, callScope);

    let streamBuffer = '';
    const historyPayload = prevSnapshot
      .filter((m) => !isWelcomeMessage(m) && !m.isError && (m.content.trim() || (m.images && m.images.length > 0)))
      .slice(-8)
      .map((m) => ({
        role: (m.role === 'ai' ? 'assistant' : 'user') as 'user' | 'assistant',
        content: m.content,
        images: m.images && m.images.length > 0 ? m.images.map((img) => img.dataUrl) : undefined,
      }));

    const isStaleOrDeleted = () =>
      controller.signal.aborted ||
      deletedConvIdsRef.current.has(targetConvId) ||
      storageScopeRef.current !== callScope;

    // 註冊中斷快照刷盤：使用者關閉面板、切換或新建對話前，若有已生成內容立即持久化保留
    let hasRenderedFirstChunk = false;
    activeStreamFlushRef.current = () => {
      cancelStreamRaf();
      if (!streamBuffer.trim()) return;
      if (deletedConvIdsRef.current.has(targetConvId)) return;
      if (storageScopeRef.current !== callScope) return;
      const partialMessages = baseMessages.map((m) =>
        m.id === aiMsgId ? { ...m, content: streamBuffer } : m
      );
      if (activeConversationIdRef.current === targetConvId) {
        setMessages(partialMessages);
      }
      persistConversationSnapshot(targetConvId, derivedTitle, partialMessages, resolvedModelLabel, callScope);
    };

    const releaseStreamLock = () => {
      cancelStreamRaf();
      if (activeStreamAbortRef.current === controller) {
        activeStreamAbortRef.current = null;
        activeStreamFlushRef.current = null;
        streamingConvIdRef.current = null;
        streamingMsgIdRef.current = null;
        setIsStreaming(false);
      }
    };

    const flushStreamingToView = () => {
      if (isStaleOrDeleted()) return;
      if (activeConversationIdRef.current === targetConvId) {
        const snapshotText = streamBuffer;
        setMessages((prev) =>
          prev.map((m) => (m.id === aiMsgId ? { ...m, content: snapshotText } : m))
        );
      }
    };

    const finalizeAiMessage = (updater: (m: ChatMessage) => ChatMessage) => {
      cancelStreamRaf();
      if (isStaleOrDeleted()) return;
      const finalMessages = baseMessages.map((m) => (m.id === aiMsgId ? updater(m) : m));
      if (activeConversationIdRef.current === targetConvId) {
        setMessages(finalMessages);
      }
      persistConversationSnapshot(targetConvId, derivedTitle, finalMessages, resolvedModelLabel, callScope);
    };

    await ApiService.streamAIChat(
      currentWorkspaceId.value || 'ws-default',
      {
        action,
        prompt: userText,
        images: attachedImages.length > 0 ? attachedImages.map((img) => img.dataUrl) : undefined,
        docText: ctx.text,
        docTitle: ctx.title,
        contextScope: ctx.scope,
        provider: effectiveProvider,
        apiKey: effectiveKey || undefined,
        baseUrl: effectiveUrl || undefined,
        model: effectiveModel || undefined,
        temperature: customCfg.aiTemperature ?? wsCfg?.aiTemperature,
        maxTokens: customCfg.aiMaxTokens ?? wsCfg?.aiMaxTokens,
        topP: customCfg.aiTopP ?? wsCfg?.aiTopP,
        reasoningEffort: customCfg.aiReasoningEffort || wsCfg?.aiReasoningEffort || undefined,
        systemPrompt: customCfg.aiSystemPrompt || wsCfg?.aiSystemPrompt || undefined,
        history: historyPayload.length > 0 ? historyPayload : undefined,
      },
      (chunk) => {
        if (isStaleOrDeleted()) return;
        streamBuffer += chunk;
        // 首字零延遲立即繪製；後續高頻串流 chunk 透過 requestAnimationFrame 合併更新以維持 60fps
        if (!hasRenderedFirstChunk || typeof requestAnimationFrame !== 'function') {
          hasRenderedFirstChunk = true;
          flushStreamingToView();
          return;
        }
        if (streamRafRef.current === null) {
          streamRafRef.current = requestAnimationFrame(() => {
            streamRafRef.current = null;
            flushStreamingToView();
          });
        }
      },
      async () => {
        releaseStreamLock();
        if (isStaleOrDeleted()) return;
        if (!streamBuffer.trim()) {
          if (effectiveKey) {
            finalizeAiMessage((m) => ({
              ...m,
              isError: true,
              content: '外部 AI 模型未返回文字內容，請檢查所選模型名稱是否支援聊天輸出或參數配置是否過低。',
            }));
            return;
          }
          const fallbackContent =
            action === 'brainstorm'
              ? `### 圍繞《${ctx.title}》的 5 個深度延伸構想\n\n- **1. 模組化知識架構升級**：將核心段落拆解為可重複引用的獨立子卡，提升跨專案檢索效率。\n- **2. 自動化檢核清單 (SOP)**：將關鍵流程轉化為可勾選的待辦區塊，降低人為執行疏漏。\n- **3. 雙向關聯圖譜串聯**：透過 \`[[雙向連結]]\` 將相關決策紀錄與技術規範緊密連結。\n- **4. 風險邊界與備援方案**：針對潛在瓶頸增設對照表格，明確定義異常處理流程。\n- **5. 定期覆盤與指標追蹤**：建立每週檢視節點，量化評估執行成效並持續迭代。`
              : action === 'action_items'
              ? `### 從《${ctx.title}》提取的待辦行動清單\n\n- [ ] 確立《${ctx.title}》的核心目標與驗收標準\n- [ ] 盤點所需資源、技術依賴與時程節點\n- [ ] 完成團隊內部同步審查與風險評估\n- [ ] 追蹤執行進度並更新文件狀態`
              : `### 《${ctx.title}》重點梳理與建議\n\n- **核心主旨**：已完成對目前內容與指令「${userText}」的結構化分析。\n- **執行建議**：可直接點擊下方「插入至文件」將此結構化段落寫入筆記中。`;
          streamBuffer = fallbackContent;
        }

        finalizeAiMessage((m) => ({ ...m, content: streamBuffer }));

        // 若為提取待辦事項動作，自動將提取出的任務項目寫入使用者的代辦清單
        if (action === 'action_items' || userText.includes('待辦') || userText.includes('任務清單')) {
          await syncExtractedTodosToTaskList(streamBuffer, true);
        }

        playUISound('complete');
      },
      (err) => {
        releaseStreamLock();
        if (isStaleOrDeleted()) return;
        finalizeAiMessage((m) => ({
          ...m,
          isError: true,
          content: `呼叫 AI 失敗：${err.message || '請檢查 API Key、Base URL 或網路連線設定'}`,
        }));
      },
      controller.signal
    );
  };

  // 將 AI 回應內容直接轉換為 Nraft 區塊並插入當前文件
  const handleInsertIntoDoc = async (markdownContent: string) => {
    const newBlocks = parseMarkdownToBlocks(markdownContent);
    if (newBlocks.length === 0) return;

    if (currentDoc.value) {
      if (isSharedDocView.value || currentDocRole.value === 'viewer') {
        toastMessage.value = { text: '目前為唯讀檢視權限，無法插入內容至此文件' };
        return;
      }

      const prevDoc = currentDoc.value;
      const wsId = prevDoc.workspaceId || currentWorkspaceId.value || 'ws-default';
      const metaFolder = workspaceMeta.value?.docMeta?.[prevDoc.id]?.folderId;
      const latestFolderId = normalizeFolderId(metaFolder !== undefined ? metaFolder : prevDoc.folderId);
      const preSaveSeq = getDocFolderMutationSeq(prevDoc.id);
      const updatedDoc: Document = {
        ...prevDoc,
        folderId: latestFolderId,
        blocks: [...prevDoc.blocks, ...newBlocks],
        updatedAt: Date.now(),
      };

      try {
        if (token.value && typeof ApiService?.saveDoc === 'function') {
          const saved = await ApiService.saveDoc(wsId, updatedDoc);
          const alignedSaved: Document =
            saved && saved.id
              ? {
                  ...saved,
                  folderId:
                    getDocFolderMutationSeq(saved.id) !== preSaveSeq && workspaceMeta.value?.docMeta?.[saved.id]
                      ? normalizeFolderId(workspaceMeta.value.docMeta[saved.id].folderId)
                      : normalizeFolderId(saved.folderId),
                }
              : updatedDoc;
          currentDoc.value = alignedSaved;
          upsertSharedDoc(alignedSaved);
          await LocalDocStore.putDoc(alignedSaved).catch(() => {});
          lastSavedAt.value = alignedSaved.updatedAt || Date.now();
        } else {
          currentDoc.value = updatedDoc;
          upsertSharedDoc(updatedDoc);
          await LocalDocStore.putDoc(updatedDoc);
          lastSavedAt.value = updatedDoc.updatedAt;
        }
      } catch (err: any) {
        currentDoc.value = prevDoc;
        upsertSharedDoc(prevDoc);
        await LocalDocStore.putDoc(prevDoc).catch(() => {});
        toastMessage.value = { text: `插入內容失敗：${err?.message || '權限不足或伺服器異常'}` };
        return;
      }

      playUISound('complete');
      if (activeView.value !== 'editor') {
        activeView.value = 'editor';
      }
      toastMessage.value = { text: `已將 ${newBlocks.length} 個 AI 生成區塊插入至《${updatedDoc.title}》` };
      return;
    }

    if (isSharedDocView.value) {
      toastMessage.value = { text: '目前為唯讀檢視權限，無法建立新文件' };
      return;
    }

    // 若當前未打開文件，自動建立一篇新文件並寫入 AI 內容，同步更新 workspaceMeta 與 openTabs
    try {
      const wsId = currentWorkspaceId.value || 'ws-default';
      const created = await ApiService.quickCreateDoc(wsId, 'AI 助理生成筆記');
      const fullDoc: Document = {
        ...created,
        blocks: newBlocks,
        updatedAt: Date.now(),
      };
      const saved = (await ApiService.saveDoc(wsId, fullDoc)) || fullDoc;
      const finalDoc: Document = saved?.id ? saved : fullDoc;

      currentDoc.value = finalDoc;
      currentDocRole.value = 'owner';
      upsertSharedDoc(finalDoc);
      await LocalDocStore.putDoc(finalDoc).catch(() => {});
      lastSavedAt.value = finalDoc.updatedAt || Date.now();

      if (workspaceMeta.value) {
        workspaceMeta.value = {
          ...workspaceMeta.value,
          docMeta: {
            ...(workspaceMeta.value.docMeta || {}),
            [finalDoc.id]: {
              id: finalDoc.id,
              workspaceId: finalDoc.workspaceId || wsId,
              folderId: normalizeFolderId(finalDoc.folderId),
              title: finalDoc.title || 'AI 助理生成筆記',
              createdAt: finalDoc.createdAt || Date.now(),
              updatedAt: finalDoc.updatedAt || Date.now(),
              isPublic: finalDoc.isPublic,
              publicSlug: finalDoc.publicSlug,
              publicUrl: finalDoc.publicUrl,
            },
          },
        };
      }

      const tabId = `tab-doc-${finalDoc.id}`;
      if (!openTabs.value.some((t) => t.id === tabId)) {
        const newTab: AppTab = {
          id: tabId,
          title: finalDoc.title || 'AI 助理生成筆記',
          type: 'doc',
          docId: finalDoc.id,
          closable: true,
        };
        openTabs.value = [...openTabs.value, newTab];
      }
      activeTabId.value = tabId;
      activeView.value = 'editor';
      playUISound('complete');
      toastMessage.value = { text: '已建立新文件並插入 AI 生成內容' };
    } catch (err: any) {
      toastMessage.value = { text: `建立文件並插入失敗：${err?.message || '請先點選任一文件後再插入內容'}` };
    }
  };

  // 監聽從編輯器斜線選單 (/) 觸發的 AI 插件技能佇列
  useEffect(() => {
    const pending = pendingAISkillPrompt.value;
    if (!pending) return;
    pendingAISkillPrompt.value = null;
    if (pending.prompt) {
      void handleAction(pending.id || 'plugin_skill', pending.prompt, pending.label);
    }
  }, [pendingAISkillPrompt.value]);

  const handleCopyContent = async (text: string, copyKey?: string) => {
    playUISound('click');
    try {
      await navigator.clipboard.writeText(text);
      toastMessage.value = { text: copyKey?.startsWith('code-') ? '已複製程式碼至剪貼簿' : '已複製 AI 回應至剪貼簿' };
    } catch {
      toastMessage.value = { text: '複製成功' };
    }
    if (copyKey) {
      setCopiedKey(copyKey);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        setCopiedKey((prev) => (prev === copyKey ? null : prev));
        copiedTimerRef.current = null;
      }, 1800);
    }
  };

  const handleOpenAiSettings = () => {
    playUISound('click');
    setShowQuickModelPopover(false);
    setShowRecentConvMenu(false);
    setShowDocRefPopover(false);
    settingsTargetMenu.value = 'ai';
    showWorkspaceSettingsModal.value = true;
  };

  const handleQuickSwitchModel = (modelId: string) => {
    const merged = saveAiCustomConfig({
      ...aiCustomConfig.value,
      ...(workspaceMeta.value?.settings || {}),
      aiModel: modelId,
    });
    const wsId = currentWorkspaceId.value || 'ws-default';
    ApiService.updateSettings(wsId, { settings: { ...(workspaceMeta.value?.settings || {}), ...merged } })
      .then((res) => {
        if (res?.data?.workspaceId) {
          workspaceMeta.value = { ...(workspaceMeta.value || res.data), settings: res.data.settings };
        }
      })
      .catch(() => {});
    setShowQuickModelPopover(false);
    toastMessage.value = { text: `已切換 AI 模型為 ${modelId}` };
  };

  const handleQuickFetchModels = async () => {
    const cfg = aiCustomConfig.value;
    const wsCfg = workspaceMeta.value?.settings;
    const apiKey = cfg.aiKey || wsCfg?.aiKey || '';
    const baseUrl = cfg.aiBaseUrl || wsCfg?.aiBaseUrl || AI_PROVIDER_PRESETS.openrouter.baseUrl;
    const provider = cfg.aiProvider || wsCfg?.aiProvider || inferAIProvider({ aiKey: apiKey, aiBaseUrl: baseUrl });
    aiModelsLoading.value = true;
    try {
      const res = await ApiService.fetchAIModels(currentWorkspaceId.value || 'ws-default', {
        provider,
        baseUrl,
        apiKey: apiKey || undefined,
      });
      aiAvailableModels.value = res.models || [];
    } catch (err: any) {
      toastMessage.value = { text: err?.message || '即時獲取模型清單失敗' };
    } finally {
      aiModelsLoading.value = false;
    }
  };

  // 純 Preact VNode 行內格式化：支援 inline code (`code`) 與粗體 (**bold**)，嚴禁 innerHTML
  const formatInlineMarkdown = (text: string) => {
    const codeParts = text.split(/(`[^`\n]+`)/g);
    return codeParts.map((segment, segIdx) => {
      if (segment.startsWith('`') && segment.endsWith('`') && segment.length >= 2) {
        return (
          <code key={`code-${segIdx}`} class="md-inline-code">
            {segment.slice(1, -1)}
          </code>
        );
      }
      const boldParts = segment.split(/(\*\*.*?\*\*)/g);
      return boldParts.map((part, idx) => {
        if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
          return <strong key={`b-${segIdx}-${idx}`}>{part.slice(2, -2)}</strong>;
        }
        return part;
      });
    });
  };

  // 純 Preact VNode 結構化渲染 Markdown（含 Fenced Code Block 卡片與 Shimmer 思考微光，嚴禁 innerHTML）
  const renderFormattedContent = (
    content: string,
    isStreamingThisMsg = false,
    msgId = 'msg'
  ) => {
    if (!content) {
      if (isStreamingThisMsg) {
        return (
          <div class="nraft-ai-assistant__thinking" aria-live="polite">
            <div class="nraft-ai-shimmer-stack" aria-hidden="true">
              <div class="nraft-ai-shimmer-line nraft-ai-shimmer-line--lg" />
              <div class="nraft-ai-shimmer-line nraft-ai-shimmer-line--md" />
              <div class="nraft-ai-shimmer-line nraft-ai-shimmer-line--sm" />
            </div>
            <span class="nraft-ai-assistant__thinking-label">助理正在思考與撰寫...</span>
          </div>
        );
      }
      return (
        <div class="nraft-ai-assistant__md-body">
          <p class="md-p">（此則回應尚未完成）</p>
        </div>
      );
    }

    const segments = splitMarkdownSegments(content);
    return (
      <div class="nraft-ai-assistant__md-body">
        {segments.map((seg, segIdx) => {
          if (seg.type === 'code') {
            const codeKey = `code-${msgId}-${segIdx}`;
            const isCopied = copiedKey === codeKey;
            const fencedMarkdown = `\`\`\`${seg.lang === 'text' ? '' : seg.lang}\n${seg.content}\n\`\`\``;
            return (
              <div key={codeKey} class="nraft-ai-code-card">
                <div class="nraft-ai-code-card__header">
                  <span class="nraft-ai-code-card__lang">{seg.lang}</span>
                  <div class="nraft-ai-code-card__actions">
                    <button
                      type="button"
                      class="nraft-ai-code-card__btn"
                      onClick={() => handleCopyContent(seg.content, codeKey)}
                      title="複製程式碼"
                    >
                      {isCopied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                      <span>{isCopied ? '已複製' : '複製程式碼'}</span>
                    </button>
                    <button
                      type="button"
                      class="nraft-ai-code-card__btn nraft-ai-code-card__btn--insert"
                      onClick={() => handleInsertIntoDoc(fencedMarkdown)}
                      title="插入程式碼塊至文件"
                    >
                      <PlusIcon size={13} />
                      <span>插入至文件</span>
                    </button>
                  </div>
                </div>
                <pre class="nraft-ai-code-card__pre">
                  <code>{seg.content}</code>
                </pre>
              </div>
            );
          }

          const lines = seg.content.split('\n');
          return (
            <Fragment key={`txt-${segIdx}`}>
              {lines.map((line, i) => {
                const key = `${segIdx}-${i}`;
                const trimmed = line.trim();
                if (!trimmed) return <div key={key} class="md-spacer" />;
                if (trimmed === '---' || trimmed === '***') {
                  return <hr key={key} class="md-hr" />;
                }
                if (trimmed.startsWith('#### ')) {
                  return <h5 key={key} class="md-h4">{formatInlineMarkdown(trimmed.slice(5))}</h5>;
                }
                if (trimmed.startsWith('### ')) {
                  return <h4 key={key} class="md-h3">{formatInlineMarkdown(trimmed.slice(4))}</h4>;
                }
                if (trimmed.startsWith('## ')) {
                  return <h3 key={key} class="md-h2">{formatInlineMarkdown(trimmed.slice(3))}</h3>;
                }
                if (trimmed.startsWith('# ')) {
                  return <h3 key={key} class="md-h2">{formatInlineMarkdown(trimmed.slice(2))}</h3>;
                }
                if (/^-\s+\[[ xX]\]\s+/.test(trimmed)) {
                  const checked = /^-\s+\[[xX]\]\s+/.test(trimmed);
                  const bodyText = trimmed.replace(/^-\s+\[[ xX]\]\s+/, '');
                  return (
                    <div key={key} class="md-todo">
                      <span class={`md-todo__box ${checked ? 'is-checked' : ''}`} />
                      <span>{formatInlineMarkdown(bodyText)}</span>
                    </div>
                  );
                }
                if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
                  return (
                    <div key={key} class="md-bullet">
                      <span class="md-bullet__dot" />
                      <span>{formatInlineMarkdown(trimmed.slice(2))}</span>
                    </div>
                  );
                }
                const orderedMatch = trimmed.match(/^(\d+)\.\s+(.*)$/);
                if (orderedMatch) {
                  return (
                    <div key={key} class="md-ordered">
                      <span class="md-ordered__num">{orderedMatch[1]}.</span>
                      <span>{formatInlineMarkdown(orderedMatch[2])}</span>
                    </div>
                  );
                }
                if (trimmed.startsWith('> ')) {
                  return (
                    <blockquote key={key} class="md-quote">
                      {formatInlineMarkdown(trimmed.slice(2))}
                    </blockquote>
                  );
                }
                return <p key={key} class="md-p">{formatInlineMarkdown(trimmed)}</p>;
              })}
            </Fragment>
          );
        })}
      </div>
    );
  };

  const effectiveCfg = {
    ...(workspaceMeta.value?.settings || {}),
    ...aiCustomConfig.value,
  };
  const hasExternalKey = Boolean((effectiveCfg.aiKey || '').trim());
  const rawModelName = (effectiveCfg.aiModel || '').trim();
  const activeModelName = hasExternalKey
    ? rawModelName || AI_PROVIDER_PRESETS[inferAIProvider(effectiveCfg)].defaultModel || 'OpenRouter AI'
    : 'Smart AI (內建)';
  const quickModelsList = aiAvailableModels.value.filter((m) => {
    const q = quickModelQuery.trim().toLowerCase();
    if (!q) return true;
    return m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q);
  });
  const isCoarseNoHover =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(hover: none) and (pointer: coarse)').matches;
  // 僅於手機／平板窄視窗或純粗指標無懸停裝置啟用手機底部操作表；觸控螢幕桌機仍保留滑鼠右鍵選單
  const isTouchLikeDevice = isMobile.value || isTabletDown.value || isCoarseNoHover;
  const activeProvider = inferAIProvider(effectiveCfg);

  // 輕量計算上下文來源微膠囊與 @ 引用候選文件清單（不執行重度內文擷取，不出現「上下文：」前綴）
  const { docMap: scopeDocMap, subDocIds: scopeSubDocIds } = buildMergedCacheSnapshot();
  const { isSingleDoc: isSingleDocScope, topLevelDocs: activeTopDocs } = resolveContextScope(
    scopeDocMap,
    scopeSubDocIds
  );
  const scopePillLabel =
    isSingleDocScope && currentDoc.value
      ? currentDoc.value.title || '未命名文件'
      : activeTopDocs.length > 0
      ? `${activeTopDocs.length} 篇文件`
      : '全域知識庫';

  const filteredRefDocs = activeTopDocs.filter((d) => {
    const q = docRefQuery.trim().toLowerCase();
    if (!q) return true;
    return (d.title || '未命名文件').toLowerCase().includes(q);
  });
  const docMetaLookup = workspaceMeta.value?.docMeta || {};
  const recentFiveConversations = conversations.slice(0, 5);
  const activeConvRecord = conversations.find((c) => c.id === activeConversationId) || null;
  const isOnlyWelcome = messages.length === 1 && isWelcomeMessage(messages[0]);
  const userGreetingName = (
    currentUser.value?.displayName ||
    currentUser.value?.email?.split('@')[0] ||
    ''
  ).trim();
  const welcomeGreetingTitle = userGreetingName
    ? `你好，${userGreetingName}`
    : '今天想一起完成什麼？';
  const welcomeSubtitle =
    isSingleDocScope && currentDoc.value
      ? `正在協助處理《${currentDoc.value.title || '未命名文件'}》，隨時提問或選用下方建議指令。`
      : activeTopDocs.length > 0
      ? `已連結工作區內 ${activeTopDocs.length} 篇活躍筆記，隨時提問、整理重點或發想靈感。`
      : '隨時輸入提問、貼上截圖或使用 @ 引用文件開始協作。';

  const currentViewportW = viewportWidth.value;
  const defaultDrawerWidth =
    currentViewportW < 1280 ? COMPACT_DESKTOP_DRAWER_DEFAULT_WIDTH : GEMINI_DRAWER_DEFAULT_WIDTH;
  const maxDrawerWidth = Math.max(
    300,
    Math.min(
      680,
      currentViewportW < 1280
        ? Math.min(380, Math.floor(currentViewportW * 0.36))
        : Math.floor(currentViewportW * 0.45)
    )
  );
  const rawDrawerWidth =
    aiSidebarWidth.value === DEFAULT_AI_SIDEBAR_WIDTH ? defaultDrawerWidth : aiSidebarWidth.value;
  const effectiveDrawerWidth = Math.max(300, Math.min(rawDrawerWidth, maxDrawerWidth));

  // 手勢向右滑動關閉助理抽屜 (Swipe right to close drawer)
  const touchStartX = useRef<number | null>(null);
  const touchStartY = useRef<number | null>(null);

  const handleTouchStart = (e: TouchEvent) => {
    if (!e.touches || e.touches.length === 0) return;
    touchStartX.current = e.touches[0].clientX;
    touchStartY.current = e.touches[0].clientY;
  };

  const handleTouchCancel = () => {
    touchStartX.current = null;
    touchStartY.current = null;
  };

  const handleTouchEnd = (e: TouchEvent) => {
    if (touchStartX.current === null || touchStartY.current === null) return;
    if (!e.changedTouches || e.changedTouches.length === 0) return;
    const deltaX = e.changedTouches[0].clientX - touchStartX.current;
    const deltaY = e.changedTouches[0].clientY - touchStartY.current;
    if (deltaX > 28 && Math.abs(deltaY) < 70 && swipedConvId) {
      // 有左滑展開中的歷史紀錄項目時，右滑優先收回刪除按鈕而不誤關整個抽屜
      setSwipedConvId(null);
    } else if (deltaX > 45 && Math.abs(deltaY) < 70 && isTabletDown.value && !mobileSheetConv && !lightboxImage) {
      showAISidebar.value = false;
    }
    touchStartX.current = null;
    touchStartY.current = null;
  };

  // 視口寬度 < 1680px 時展開 AI 抽屜自動收合右側檢閱器／歷史面板，防止四欄擠壓；
  // 1024px <= width < 1280px 開啟 AI 時自動將左欄切為 Mini Rail，避免三欄擠壓編輯區
  useEffect(() => {
    if (!showAISidebar.value || typeof window === 'undefined') return;
    const width = window.innerWidth;
    if (width < 1680) {
      showFormatPanel.value = false;
      showHistoryPanel.value = false;
    }
    if (width >= 1024 && width < 1280) {
      sidebarCollapsed.value = true;
    }
  }, [showAISidebar.value, viewportWidth.value]);

  // ESC 鍵優先級：燈箱 -> 右鍵選單 -> 手機底部操作表 -> Popover -> 全寬退回抽屜 -> 行動端收合抽屜
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (lightboxImage) {
        setLightboxImage(null);
        return;
      }
      if (contextMenu) {
        closeContextMenu(true);
        return;
      }
      if (mobileSheetConv) {
        setMobileSheetConv(null);
        return;
      }
      if (showQuickModelPopover) {
        setShowQuickModelPopover(false);
        return;
      }
      if (showRecentConvMenu) {
        setShowRecentConvMenu(false);
        return;
      }
      if (showDocRefPopover) {
        setShowDocRefPopover(false);
        return;
      }
      if (panelMode === 'expanded' && !isTabletDown.value) {
        setPanelMode('drawer');
        return;
      }
      if (showAISidebar.value && isTabletDown.value) {
        showAISidebar.value = false;
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    lightboxImage,
    contextMenu,
    mobileSheetConv,
    showQuickModelPopover,
    showRecentConvMenu,
    showDocRefPopover,
    panelMode,
  ]);

  return (
    <Fragment>
      {showAISidebar.value && isTabletDown.value && (
        <div
          class="nraft-drawer-backdrop"
          onClick={() => {
            playUISound('click');
            showAISidebar.value = false;
          }}
          aria-label="點擊關閉助理"
        />
      )}
      <aside
        ref={panelRef}
        class={`nraft-ai-assistant ${isDraggingImage ? 'is-drag-over' : ''} ${
          isExpandedDesktop ? 'nraft-ai-assistant--expanded' : ''
        } ${effectivePinned ? 'is-pinned' : ''}`}
        aria-label="助理面板"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchCancel}
        onDragEnter={handlePanelDragEnter}
        onDragOver={handlePanelDragOver}
        onDragLeave={handlePanelDragLeave}
        onDrop={handlePanelDrop}
        style={
          isTabletDown.value || isExpandedDesktop
            ? {}
            : {
                position: 'relative',
                width: `${effectiveDrawerWidth}px`,
                minWidth: `${effectiveDrawerWidth}px`,
                maxWidth: `${effectiveDrawerWidth}px`,
              }
        }
      >
        {isDraggingImage && (
          <div class="nraft-ai-assistant__dropzone-overlay" aria-hidden="true">
            <div class="nraft-ai-assistant__dropzone-card">
              <ImageIcon size={28} />
              <span>放開即可將圖片加入 AI 對話</span>
              <small>支援 PNG、JPG、WebP、GIF（最多 {AI_MAX_IMAGES_PER_MESSAGE} 張）</small>
            </div>
          </div>
        )}
        {/* 助理左邊緣伸縮拖曳手把 (僅在桌面抽屜模式可拖曳) */}
        {!isTabletDown.value && !isExpandedDesktop && (
          <div
            class="nraft-sidebar-resizer nraft-sidebar-resizer--left"
            onMouseDown={(e) => {
              if (aiSidebarWidth.value === DEFAULT_AI_SIDEBAR_WIDTH) {
                aiSidebarWidth.value = defaultDrawerWidth;
              }
              startSidebarResize(e as any, 'right', aiSidebarWidth, 300, maxDrawerWidth);
            }}
            onDblClick={() => (aiSidebarWidth.value = DEFAULT_AI_SIDEBAR_WIDTH)}
            title="拖曳伸縮助理寬度（雙擊恢復默認寬度）"
          />
        )}

      {/* 1. 極簡雙層 Header：嚴格維持兩個直接子節點 (header-top + model-row) */}
      <div class="nraft-ai-assistant__header">
        <div class="nraft-ai-assistant__header-top">
          <div class="nraft-ai-assistant__brand">
            <GeminiSparkleIcon size={18} class="nraft-ai-assistant__brand-sparkle" />
            <span class="nraft-ai-assistant__title">助理</span>

            {recentFiveConversations.length > 0 && (
              <div ref={recentConvWrapRef} class="nraft-ai-assistant__conv-pill-wrap">
                <button
                  type="button"
                  class={`nraft-ai-assistant__conv-pill ${showRecentConvMenu ? 'is-open' : ''}`}
                  data-testid="ai-recent-conv-pill"
                  aria-expanded={showRecentConvMenu}
                  title="快速切換近期會話"
                  onClick={() => {
                    playUISound('click');
                    setShowQuickModelPopover(false);
                    setShowDocRefPopover(false);
                    setShowRecentConvMenu((v) => !v);
                  }}
                >
                  <span class="nraft-ai-assistant__conv-pill-text">
                    {activeConvRecord ? activeConvRecord.title : '近期會話'}
                  </span>
                  <ChevronDownIcon size={12} />
                </button>

                {showRecentConvMenu && (
                  <div class="nraft-ai-assistant__conv-popover" role="menu" aria-label="近期會話快速切換">
                    <div class="nraft-ai-conv-popover__head">
                      <span>近期會話</span>
                      <button
                        type="button"
                        class="nraft-ai-conv-popover__all-btn"
                        onClick={() => {
                          setShowRecentConvMenu(false);
                          setShowHistoryView(true);
                        }}
                      >
                        全部 ({conversations.length})
                      </button>
                    </div>
                    <div class="nraft-ai-conv-popover__list">
                      {recentFiveConversations.map((conv) => (
                        <button
                          key={conv.id}
                          type="button"
                          role="menuitem"
                          class={`nraft-ai-conv-popover__item ${
                            conv.id === activeConversationId ? 'is-active' : ''
                          }`}
                          onClick={() => handleOpenConversation(conv)}
                        >
                          <span class="nraft-ai-conv-popover__title">{conv.title}</span>
                          <span class="nraft-ai-conv-popover__time">
                            {formatRelativeConversationTime(conv.lastOpenedAt)}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div class="nraft-ai-assistant__header-actions">
            <button
              type="button"
              class="nraft-ai-assistant__icon-btn"
              title="開啟新對話"
              aria-label="開啟新對話"
              data-testid="ai-new-chat-btn"
              onClick={handleStartNewConversation}
            >
              <SquarePenIcon size={16} />
            </button>

            {!isTabletDown.value && !isExpandedDesktop && (
              <button
                type="button"
                class={`nraft-ai-assistant__icon-btn ${effectivePinned ? 'is-active' : ''}`}
                title={effectivePinned ? '已釘選並排（編輯文件時不自動收合）' : '釘選並排抽屜'}
                aria-label={effectivePinned ? '取消釘選並排' : '釘選並排抽屜'}
                aria-pressed={effectivePinned}
                data-testid="ai-pin-toggle-btn"
                onClick={() => {
                  playUISound('click');
                  setManualPinState(!effectivePinned);
                }}
              >
                <MapPinIcon size={15} />
              </button>
            )}

            {!isTabletDown.value && (
              <button
                type="button"
                class={`nraft-ai-assistant__icon-btn ${isExpandedDesktop ? 'is-active' : ''}`}
                title={isExpandedDesktop ? '收合回右側抽屜 (Esc)' : '展開全寬沉浸模式'}
                aria-label={isExpandedDesktop ? '收合回右側抽屜' : '展開全寬沉浸模式'}
                aria-pressed={isExpandedDesktop}
                data-testid="ai-expand-toggle-btn"
                onClick={() => {
                  playUISound('click');
                  setShowQuickModelPopover(false);
                  setShowRecentConvMenu(false);
                  setPanelMode((mode) => (mode === 'expanded' ? 'drawer' : 'expanded'));
                }}
              >
                {isExpandedDesktop ? <MinimizeIcon size={15} /> : <MaximizeIcon size={15} />}
              </button>
            )}

            {/* 線段風格對話紀錄 icon */}
            <button
              type="button"
              class={`nraft-ai-assistant__icon-btn ${showHistoryView ? 'is-active' : ''}`}
              title={showHistoryView ? '返回目前對話' : '對話紀錄'}
              aria-label={showHistoryView ? '返回目前對話' : '對話紀錄'}
              aria-pressed={showHistoryView}
              data-testid="ai-history-toggle-btn"
              onClick={() => {
                playUISound('click');
                setShowQuickModelPopover(false);
                setShowRecentConvMenu(false);
                setShowDocRefPopover(false);
                setContextMenu(null);
                setMobileSheetConv(null);
                setSwipedConvId(null);
                setShowHistoryView((v) => !v);
              }}
            >
              <HistoryIcon size={16} />
            </button>

            <button
              type="button"
              class="nraft-ai-assistant__icon-btn"
              title="設定自訂 AI 金鑰與模型 (BYOK)"
              aria-label="AI 設定"
              onClick={handleOpenAiSettings}
            >
              <SettingsIcon size={16} />
            </button>

            <button
              type="button"
              class="nraft-ai-assistant__icon-btn"
              title="關閉助理面板"
              aria-label="關閉助理面板"
              onClick={() => {
                playUISound('click');
                showAISidebar.value = false;
              }}
            >
              <CloseIcon size={16} />
            </button>
          </div>
        </div>

        {/* 模型名稱膠囊（齊左）＋ 精簡上下文來源微膠囊（齊右，絕不出現「上下文：」前綴） */}
        <div ref={modelRowRef} class="nraft-ai-assistant__model-row">
          <button
            type="button"
            class="nraft-ai-assistant__model-badge nraft-ai-assistant__model-badge--interactive"
            onClick={() => {
              setShowRecentConvMenu(false);
              setShowDocRefPopover(false);
              setShowQuickModelPopover((v) => !v);
            }}
            title={`${activeModelName}（點擊查看參數配置或快速切換模型）`}
            aria-expanded={showQuickModelPopover}
          >
            <span>{activeModelName}</span>
            <ChevronDownIcon size={13} class="nraft-ai-assistant__model-caret" />
          </button>

          <span
            class="nraft-ai-assistant__scope-pill"
            data-testid="ai-scope-pill"
            title={scopePillLabel}
          >
            {isSingleDocScope ? <FileTextIcon size={12} /> : <GlobeIcon size={12} />}
            <span class="nraft-ai-assistant__scope-pill-text">{scopePillLabel}</span>
          </span>

          {showQuickModelPopover && (
            <div class="nraft-ai-assistant__model-popover">
              <div class="nraft-ai-model-popover__head">
                <span>{hasExternalKey ? `供應商：${activeProvider.toUpperCase()}` : '目前為內建離線引擎（尚未設定 API Key）'}</span>
                <button
                  type="button"
                  class="nraft-ai-model-popover__link"
                  onClick={handleOpenAiSettings}
                >
                  進階／參數設定 ↗
                </button>
              </div>
              {(effectiveCfg.aiTemperature !== undefined || effectiveCfg.aiMaxTokens || effectiveCfg.aiTopP !== undefined || effectiveCfg.aiReasoningEffort) && (
                <div class="nraft-ai-model-popover__params">
                  {effectiveCfg.aiTemperature !== undefined && <span>T={effectiveCfg.aiTemperature}</span>}
                  {effectiveCfg.aiMaxTokens && <span>Max={effectiveCfg.aiMaxTokens}</span>}
                  {effectiveCfg.aiTopP !== undefined && <span>TopP={effectiveCfg.aiTopP}</span>}
                  {effectiveCfg.aiReasoningEffort && <span>Reasoning={effectiveCfg.aiReasoningEffort}</span>}
                </div>
              )}
              <div class="nraft-ai-model-popover__search-row">
                <input
                  type="search"
                  placeholder="搜尋已載入模型..."
                  value={quickModelQuery}
                  onInput={(e) => setQuickModelQuery((e.target as HTMLInputElement).value)}
                />
                <button
                  type="button"
                  disabled={aiModelsLoading.value}
                  onClick={handleQuickFetchModels}
                >
                  {aiModelsLoading.value ? '載入...' : '拉取即時模型'}
                </button>
              </div>
              {aiAvailableModels.value.length > 0 ? (
                <div class="nraft-ai-model-popover__list">
                  {quickModelsList.slice(0, 40).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      class={`nraft-ai-model-popover__opt ${rawModelName === m.id ? 'is-active' : ''}`}
                      onClick={() => handleQuickSwitchModel(m.id)}
                    >
                      <span class="opt-name">{m.name}</span>
                      <span class="opt-id">{m.id}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div class="nraft-ai-model-popover__empty">
                  點擊「拉取即時模型」即可直接從 {AI_PROVIDER_PRESETS[activeProvider].label} 載入最新可用清單
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 2. 主內容區：切換「對話紀錄列表」或「Gemini Canvas 對話串流區」 */}
      {showHistoryView ? (
        <div
          class="nraft-ai-assistant__history-view"
          data-testid="ai-history-view"
          onClick={() => {
            if (swipedConvId) setSwipedConvId(null);
          }}
        >
          <div class="nraft-ai-history__inner">
            <div class="nraft-ai-history__toolbar">
              <button
                type="button"
                class="nraft-ai-history__back-btn"
                onClick={() => {
                  playUISound('click');
                  setShowHistoryView(false);
                }}
              >
                <ChevronLeftIcon size={15} />
                <span>返回對話</span>
              </button>

              <button
                type="button"
                class="nraft-ai-history__new-btn"
                data-testid="ai-history-new-chat-btn"
                onClick={handleStartNewConversation}
              >
                <PlusIcon size={14} />
                <span>新對話</span>
              </button>
            </div>

            <div class="nraft-ai-history__notice">
              <span>共 {conversations.length} 筆對話紀錄 · 超過 {AI_CONVERSATION_RETENTION_DAYS} 天未開啟將自動刪除</span>
            </div>

            {conversations.length === 0 ? (
              <div class="nraft-ai-history__empty" data-testid="ai-history-empty">
                <MessageSquareIcon size={32} />
                <div class="nraft-ai-history__empty-title">尚無對話紀錄</div>
                <p class="nraft-ai-history__empty-desc">
                  與助理開始對話後會自動保存紀錄，超過 {AI_CONVERSATION_RETENTION_DAYS} 天未開啟的紀錄將自動清理。
                </p>
                <button
                  type="button"
                  class="nraft-ai-history__start-btn"
                  onClick={handleStartNewConversation}
                >
                  開始新對話
                </button>
              </div>
            ) : (
              <div class="nraft-ai-history__list" role="list" aria-label="AI 對話紀錄列表">
                {conversations.map((conv) => {
                  const isActive = conv.id === activeConversationId;
                  const isSwiped = swipedConvId === conv.id;
                  const interactionCount = conv.messages.filter((m) => !isWelcomeMessage(m)).length;
                  const daysRemaining = getConversationDaysRemaining(conv);

                  return (
                    <div
                      key={conv.id}
                      role="listitem"
                      class={`nraft-ai-history-item-wrap ${isSwiped ? 'is-swiped' : ''}`}
                      data-testid={`ai-history-item-${conv.id}`}
                    >
                      {/* 手機端左滑顯示之背景紅色刪除操作區 */}
                      <div class="nraft-ai-history-item__swipe-actions" aria-hidden={!isSwiped}>
                        <button
                          type="button"
                          class="nraft-ai-history-item__swipe-delete"
                          data-testid={`ai-history-swipe-delete-${conv.id}`}
                          tabIndex={isSwiped ? 0 : -1}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteConversation(conv);
                          }}
                        >
                          <TrashIcon size={15} />
                          <span>刪除</span>
                        </button>
                      </div>

                      <div
                        class={`nraft-ai-history-item ${isActive ? 'is-active' : ''}`}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          clearLongPressTimer();
                          if (isTouchLikeDevice) {
                            setSwipedConvId(null);
                            setMobileSheetConv(conv);
                            return;
                          }
                          const focusTarget =
                            ((e.currentTarget as HTMLElement).querySelector(
                              '.nraft-ai-history-item__main'
                            ) as HTMLElement | null) || (e.currentTarget as HTMLElement);
                          openHistoryContextMenu(
                            conv,
                            e.clientX,
                            e.clientY,
                            focusTarget
                          );
                        }}
                        onTouchStart={(e) => handleHistoryItemTouchStart(e as unknown as TouchEvent, conv)}
                        onTouchMove={(e) => handleHistoryItemTouchMove(e as unknown as TouchEvent)}
                        onTouchEnd={(e) => handleHistoryItemTouchEnd(e as unknown as TouchEvent, conv)}
                        onTouchCancel={clearLongPressTimer}
                      >
                        <button
                          type="button"
                          class="nraft-ai-history-item__main"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (Date.now() - lastLongPressAtRef.current < 500) {
                              lastLongPressAtRef.current = 0;
                              return;
                            }
                            if (Date.now() - lastSwipeAtRef.current < 350) {
                              lastSwipeAtRef.current = 0;
                              return;
                            }
                            if (swipedConvId === conv.id) {
                              setSwipedConvId(null);
                              return;
                            }
                            handleOpenConversation(conv);
                          }}
                        >
                          <div class="nraft-ai-history-item__head">
                            <span class="nraft-ai-history-item__title">{conv.title}</span>
                            {isActive && <span class="nraft-ai-history-item__badge">目前</span>}
                          </div>
                          <div class="nraft-ai-history-item__preview">
                            {getConversationPreviewText(conv.messages)}
                          </div>
                          <div class="nraft-ai-history-item__meta">
                            <span>{formatRelativeConversationTime(conv.lastOpenedAt)}</span>
                            <span aria-hidden="true">·</span>
                            <span>{interactionCount} 則訊息</span>
                            {daysRemaining <= 3 && (
                              <Fragment>
                                <span aria-hidden="true">·</span>
                                <span class="nraft-ai-history-item__expiring">
                                  {daysRemaining} 天後清理
                                </span>
                              </Fragment>
                            )}
                          </div>
                        </button>

                        {/* 更多操作按鈕（手機／無 hover 裝置預設可見，桌面 hover／鍵盤 focus 浮現） */}
                        <button
                          type="button"
                          class="nraft-ai-history-item__more-btn"
                          aria-label={`「${conv.title}」更多操作`}
                          title="更多操作"
                          data-testid={`ai-history-more-${conv.id}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            playUISound('click');
                            if (isTouchLikeDevice) {
                              setSwipedConvId(null);
                              setMobileSheetConv(conv);
                            } else {
                              const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                              openHistoryContextMenu(
                                conv,
                                rect.left,
                                rect.bottom + 4,
                                e.currentTarget as HTMLElement
                              );
                            }
                          }}
                        >
                          <MoreHorizontalIcon size={16} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {conversations.length > 0 && (
              <div class="nraft-ai-history__hint">
                {isTouchLikeDevice
                  ? '提示：左滑列表項目可快速刪除，或長按／點擊右側「⋯」展開操作選單'
                  : '提示：對任一對話紀錄點擊右鍵可展開刪除選單'}
              </div>
            )}
          </div>
        </div>
      ) : (
        <Fragment>
          {/* 3. Gemini Canvas 對話與流式排版區 */}
          <div
            class={`nraft-ai-assistant__messages ${isOnlyWelcome ? 'is-welcome-state' : ''}`}
            data-testid="ai-messages-container"
          >
            <div class="nraft-ai-assistant__messages-inner">
              {messages.map((m) => {
                const isWelcome = isWelcomeMessage(m);
                const showInlineActions = Boolean(m.showQuickActions || isWelcome);
                const msgCopyKey = `msg-${m.id}`;
                const isMsgCopied = copiedKey === msgCopyKey;

                return (
                  <div
                    key={m.id}
                    class={`nraft-ai-assistant__msg nraft-ai-assistant__msg--${m.role} ${
                      isWelcome ? 'nraft-ai-assistant__msg--welcome' : ''
                    } ${m.isError ? 'nraft-ai-assistant__msg--error' : ''}`}
                  >
                    {m.role === 'ai' && (
                      <div
                        class={`nraft-ai-assistant__msg-header ${
                          isWelcome && isOnlyWelcome ? 'nraft-ai-assistant__msg-header--welcome' : ''
                        }`}
                      >
                        <div class="nraft-ai-assistant__msg-identity">
                          <GeminiSparkleIcon size={16} class="nraft-ai-assistant__msg-sparkle" />
                          <span class="nraft-ai-assistant__msg-author">助理</span>
                        </div>
                        <span class="nraft-ai-assistant__msg-time">{m.timestamp}</span>
                      </div>
                    )}

                    {isWelcome && isOnlyWelcome ? (
                      <div class="nraft-ai-welcome">
                        <div class="nraft-ai-welcome__sparkle" aria-hidden="true">
                          <GeminiSparkleIcon size={38} />
                        </div>
                        <h2 class="nraft-ai-welcome__greeting">{welcomeGreetingTitle}</h2>
                        <p class="nraft-ai-welcome__subtitle">{welcomeSubtitle}</p>
                      </div>
                    ) : (
                      <div class="nraft-ai-assistant__msg-content">
                        {m.images && m.images.some((img) => isSafeMediaUrl(img?.dataUrl)) && (
                          <div class="nraft-ai-assistant__msg-images" data-testid="ai-msg-images">
                            {m.images
                              .filter((img) => isSafeMediaUrl(img?.dataUrl))
                              .map((img, idx) => (
                                <button
                                  key={img.id || idx}
                                  type="button"
                                  class="nraft-ai-assistant__msg-img-btn"
                                  onClick={() => setLightboxImage(img)}
                                  aria-label={`放大檢視圖片：${img.name || `附帶圖片 ${idx + 1}`}`}
                                  title={img.name || '點擊放大檢視圖片'}
                                >
                                  <img
                                    src={img.dataUrl}
                                    alt={img.name ? `附帶圖片：${img.name}` : `附帶圖片 ${idx + 1}`}
                                    loading="lazy"
                                  />
                                </button>
                              ))}
                          </div>
                        )}
                        {m.role === 'ai'
                          ? renderFormattedContent(
                              m.content,
                              isStreaming && streamingMsgIdRef.current === m.id,
                              m.id
                            )
                          : m.content && <div class="nraft-ai-assistant__user-text">{m.content}</div>}
                      </div>
                    )}

                    {/* 開頭 AI 歡迎訊息內直接內嵌 7 顆智慧建議 Prompt Chips + 已啟用 AI 技能插件 */}
                    {m.role === 'ai' && showInlineActions && (
                      <div
                        class="nraft-ai-assistant__inline-actions"
                        data-testid="ai-welcome-quick-actions"
                      >
                        {NRAFT_QUICK_ACTIONS.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            class="nraft-ai-assistant__action-btn"
                            disabled={isStreaming}
                            onClick={() => handleAction(item.id, item.prompt, item.label)}
                          >
                            <span class="nraft-ai-assistant__action-icon">{item.icon}</span>
                            <span class="nraft-ai-assistant__action-label">{item.label}</span>
                          </button>
                        ))}
                        {getActiveAIPluginSkills().map((skill) => (
                          <button
                            key={skill.id}
                            type="button"
                            class="nraft-ai-assistant__action-btn nraft-ai-assistant__action-btn--plugin"
                            data-testid={`ai-plugin-skill-${skill.pluginId}`}
                            disabled={isStreaming}
                            onClick={() => handleAction(skill.id, skill.prompt, skill.label)}
                          >
                            <span class="nraft-ai-assistant__action-icon">
                              <LineIcon value={skill.iconText} size={15} />
                            </span>
                            <span class="nraft-ai-assistant__action-label">{skill.label}</span>
                            <span class="nraft-ai-assistant__plugin-tag">插件</span>
                          </button>
                        ))}
                      </div>
                    )}

                    {m.role === 'ai' && m.isError && !isStreaming && (
                      <div class="nraft-ai-assistant__msg-toolbar">
                        <button
                          type="button"
                          class="nraft-ai-assistant__tool-btn nraft-ai-assistant__tool-btn--primary"
                          onClick={handleOpenAiSettings}
                        >
                          <SettingsIcon size={14} />
                          <span>檢查 AI / OpenRouter 設定</span>
                        </button>
                      </div>
                    )}

                    {m.role === 'ai' && m.content && !isWelcome && !m.isError && !isStreaming && (
                      <div class="nraft-ai-assistant__msg-toolbar">
                        <button
                          type="button"
                          class="nraft-ai-assistant__tool-btn nraft-ai-assistant__tool-btn--primary"
                          onClick={() => handleInsertIntoDoc(m.content)}
                          title="將此段內容轉換為區塊並插入至目前文件"
                        >
                          <PlusIcon size={14} />
                          <span>插入至文件</span>
                        </button>

                        {hasTodoItems(m.content) && (
                          <button
                            type="button"
                            class="nraft-ai-assistant__tool-btn nraft-ai-assistant__tool-btn--todo"
                            onClick={() => syncExtractedTodosToTaskList(m.content, true)}
                            title="將此段落中的待辦事項同步寫入任務代辦清單"
                          >
                            <CheckSquareIcon size={14} />
                            <span>同步至待辦清單</span>
                          </button>
                        )}

                        <button
                          type="button"
                          class="nraft-ai-assistant__tool-btn"
                          onClick={() => handleCopyContent(m.content, msgCopyKey)}
                          title="複製 Markdown 內容"
                        >
                          {isMsgCopied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                          <span>{isMsgCopied ? '已複製' : '複製'}</span>
                        </button>

                        {m.promptUsed && (
                          <button
                            type="button"
                            class="nraft-ai-assistant__tool-btn"
                            onClick={() => handleAction(m.action || 'qa', m.promptUsed)}
                            title="重新生成回應"
                            aria-label="重新生成回應"
                          >
                            <RefreshIcon size={13} />
                            <span>重新生成</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
              <div ref={messagesEndRef} />
            </div>
          </div>

          {/* 4. 底部 26px 多模態膠囊輸入艙（含圖片上傳、@ 引用文件與停止生成鈕） */}
          <form
            class="nraft-ai-assistant__composer"
            onSubmit={(e) => {
              e.preventDefault();
              handleAction('qa');
            }}
          >
            <div class="nraft-ai-assistant__composer-inner">
              <div class="nraft-ai-assistant__input-wrap">
                <div
                  id={imageErrorId}
                  role="status"
                  aria-live="polite"
                  class={imageError ? 'nraft-ai-assistant__img-error' : 'nraft-ai-assistant__file-input-hidden'}
                  data-testid="ai-image-error"
                >
                  {imageError || ''}
                </div>

                {pendingImages.length > 0 && (
                  <div class="nraft-ai-assistant__pending-images" data-testid="ai-pending-images">
                    {pendingImages.map((img, idx) => (
                      <div key={img.id} class="nraft-ai-assistant__pending-item">
                        {isSafeMediaUrl(img?.dataUrl) && (
                          <button
                            type="button"
                            class="nraft-ai-assistant__pending-thumb-btn"
                            onClick={() => setLightboxImage(img)}
                            aria-label={`檢視待上傳圖片：${img.name || `圖片 ${idx + 1}`}`}
                            title={img.name || '點擊檢視大圖'}
                          >
                            <img
                              src={img.dataUrl}
                              alt={img.name ? `待上傳圖片：${img.name}` : `待上傳圖片 ${idx + 1}`}
                            />
                          </button>
                        )}
                        <button
                          type="button"
                          class="nraft-ai-assistant__pending-remove"
                          data-testid="ai-pending-image-remove"
                          aria-label={`移除圖片 ${img.name || idx + 1}`}
                          title="移除圖片"
                          onClick={() => handleRemovePendingImage(img.id)}
                        >
                          <CloseIcon size={11} strokeWidth={2.4} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {referencedDocIds.length > 0 && (
                  <div class="nraft-ai-assistant__ref-chips" data-testid="ai-referenced-docs">
                    {referencedDocIds.map((docId) => {
                      const docTitle =
                        docMetaLookup[docId]?.title ||
                        scopeDocMap[docId]?.title ||
                        '未命名文件';
                      return (
                        <span key={docId} class="nraft-ai-assistant__ref-chip">
                          <FileTextIcon size={12} />
                          <span class="nraft-ai-assistant__ref-chip-title">{docTitle}</span>
                          <button
                            type="button"
                            class="nraft-ai-assistant__ref-chip-remove"
                            aria-label={`移除引用文件 ${docTitle}`}
                            onClick={() => handleToggleReferencedDoc(docId)}
                          >
                            <CloseIcon size={11} />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                )}

                <label for={promptInputId} class="nraft-ai-assistant__file-input-hidden">
                  向助理提問或輸入寫作指令
                </label>
                <textarea
                  ref={textareaRef}
                  id={promptInputId}
                  class="nraft-ai-assistant__textarea"
                  rows={1}
                  placeholder={
                    pendingImages.length > 0
                      ? '輸入圖片分析指示，或直接按 Enter 送出...'
                      : '向助理提問，或輸入指令... (Enter 發送 / 支援貼上或拖放圖片)'
                  }
                  aria-describedby={imageError ? imageErrorId : undefined}
                  value={prompt}
                  onInput={(e) => {
                    setPrompt((e.target as HTMLTextAreaElement).value);
                    if (imageError) setImageError(null);
                  }}
                  onPaste={handleComposerPaste}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !(e as any).isComposing && e.keyCode !== 229) {
                      e.preventDefault();
                      handleAction('qa');
                    }
                  }}
                />

                <div class="nraft-ai-assistant__composer-bar">
                  <div class="nraft-ai-assistant__composer-left">
                    <input
                      ref={fileInputRef}
                      id={imageInputId}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      multiple
                      class="nraft-ai-assistant__file-input-hidden"
                      aria-label="選擇要上傳給 AI 的圖片"
                      data-testid="ai-image-file-input"
                      onChange={handleFileInputChange}
                    />
                    <button
                      type="button"
                      class={`nraft-ai-assistant__attach-btn ${pendingImages.length > 0 ? 'has-images' : ''}`}
                      data-testid="ai-attach-image-btn"
                      disabled={isStreaming}
                      onClick={() => fileInputRef.current?.click()}
                      title={
                        pendingImages.length >= AI_MAX_IMAGES_PER_MESSAGE
                          ? `每次最多可上傳 ${AI_MAX_IMAGES_PER_MESSAGE} 張圖片`
                          : '上傳圖片給 AI (支援點選、拖放或貼上截圖)'
                      }
                      aria-label="上傳圖片給 AI"
                    >
                      <ImageIcon size={17} />
                      {pendingImages.length > 0 && (
                        <span class="nraft-ai-assistant__attach-badge" aria-hidden="true">
                          {pendingImages.length}
                        </span>
                      )}
                    </button>

                    <div ref={docRefWrapRef} class="nraft-ai-assistant__doc-ref-wrap">
                      <button
                        type="button"
                        class={`nraft-ai-assistant__attach-btn ${referencedDocIds.length > 0 ? 'has-images' : ''}`}
                        data-testid="ai-doc-ref-btn"
                        disabled={isStreaming}
                        aria-expanded={showDocRefPopover}
                        aria-label="引用工作區文件"
                        title="引用工作區其他文件作為參考 (@)"
                        onClick={() => {
                          playUISound('click');
                          setShowQuickModelPopover(false);
                          setShowRecentConvMenu(false);
                          setShowDocRefPopover((v) => !v);
                        }}
                      >
                        <AtSignIcon size={17} />
                        {referencedDocIds.length > 0 && (
                          <span class="nraft-ai-assistant__attach-badge" aria-hidden="true">
                            {referencedDocIds.length}
                          </span>
                        )}
                      </button>

                      {showDocRefPopover && (
                        <div class="nraft-ai-doc-ref-popover" role="dialog" aria-label="引用工作區文件">
                          <div class="nraft-ai-doc-ref-popover__head">
                            <span>引用參考文件 ({referencedDocIds.length}/{MAX_REFERENCED_DOCS})</span>
                          </div>
                          <input
                            type="search"
                            class="nraft-ai-doc-ref-popover__search"
                            placeholder="搜尋工作區文件..."
                            value={docRefQuery}
                            onInput={(e) => setDocRefQuery((e.target as HTMLInputElement).value)}
                          />
                          {filteredRefDocs.length > 0 ? (
                            <div class="nraft-ai-doc-ref-popover__list">
                              {filteredRefDocs.slice(0, 30).map((doc) => {
                                const selected = referencedDocIds.includes(doc.id);
                                return (
                                  <button
                                    key={doc.id}
                                    type="button"
                                    class={`nraft-ai-doc-ref-popover__opt ${selected ? 'is-selected' : ''}`}
                                    onClick={() => handleToggleReferencedDoc(doc.id)}
                                  >
                                    <FileTextIcon size={14} />
                                    <span class="nraft-ai-doc-ref-popover__title">
                                      {doc.title || '未命名文件'}
                                    </span>
                                    {selected && <CheckIcon size={14} />}
                                  </button>
                                );
                              })}
                            </div>
                          ) : (
                            <div class="nraft-ai-doc-ref-popover__empty">找不到符合的文件</div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div class="nraft-ai-assistant__composer-right">
                    {/* 同節點原地切換送出／停止按鈕，保持 DOM 參照穩定同時於串流中提供即時中止 */}
                    <button
                      type={isStreaming ? 'button' : 'submit'}
                      class={isStreaming ? 'nraft-ai-assistant__stop-btn' : 'nraft-ai-assistant__send-btn'}
                      data-testid={isStreaming ? 'ai-stop-stream-btn' : 'ai-send-btn'}
                      disabled={!isStreaming && !prompt.trim() && pendingImages.length === 0}
                      onClick={(e) => {
                        e.preventDefault();
                        if (isStreaming) {
                          playUISound('click');
                          abortActiveStream();
                          return;
                        }
                        handleAction('qa');
                      }}
                      title={isStreaming ? '停止生成' : '發送指令 (Enter)'}
                      aria-label={isStreaming ? '停止生成' : '發送指令'}
                    >
                      {isStreaming ? (
                        <StopSquareIcon size={14} />
                      ) : (
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <line x1="12" y1="19" x2="12" y2="5" />
                          <polyline points="5 12 12 5 19 12" />
                        </svg>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </form>
        </Fragment>
      )}
      </aside>

      {/* 桌面端右鍵選單：掛載於 <aside> 外層避免受 backdrop-filter / overflow:hidden 影響 fixed 定位 */}
      {contextMenu && (
        <div
          ref={contextMenuRef}
          class="nraft-ai-history-menu"
          data-testid="ai-history-context-menu"
          aria-label="對話紀錄操作選單"
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          {...({ focusgroup: 'menu nomemory' } as any)}
        >
          <button
            type="button"
            class="nraft-ai-history-menu__item"
            onClick={() => handleOpenConversation(contextMenu.conv)}
          >
            <MessageSquareIcon size={14} />
            <span>開啟對話</span>
          </button>
          <hr class="nraft-ai-history-menu__sep" />
          <button
            type="button"
            class="nraft-ai-history-menu__item nraft-ai-history-menu__item--danger"
            data-testid="ai-history-context-delete-btn"
            onClick={() => handleDeleteConversation(contextMenu.conv)}
          >
            <TrashIcon size={14} />
            <span>刪除對話</span>
          </button>
        </div>
      )}

      {/* 手機／觸控裝置原生 <dialog> 底部操作表 (Bottom Action Sheet)：掛載於 <aside> 外層 */}
      <dialog
        ref={mobileSheetDialogRef}
        class="nraft-ai-action-sheet"
        aria-labelledby="nraft-ai-sheet-title"
        data-testid="ai-history-mobile-sheet"
        {...({ closedby: 'any' } as any)}
      >
        {mobileSheetConv && (
          <div class="nraft-ai-action-sheet__inner">
            <div class="nraft-ai-action-sheet__handle" aria-hidden="true" />
            <h3 id="nraft-ai-sheet-title" class="nraft-ai-action-sheet__title">
              {mobileSheetConv.title}
            </h3>
            <p class="nraft-ai-action-sheet__meta">
              上次開啟：{formatRelativeConversationTime(mobileSheetConv.lastOpenedAt)} · {getConversationDaysRemaining(mobileSheetConv)} 天內保留
            </p>
            <div class="nraft-ai-action-sheet__actions">
              <button
                type="button"
                class="nraft-ai-action-sheet__btn"
                onClick={() => handleOpenConversation(mobileSheetConv)}
              >
                <MessageSquareIcon size={16} />
                <span>開啟對話</span>
              </button>
              <button
                type="button"
                class="nraft-ai-action-sheet__btn nraft-ai-action-sheet__btn--danger"
                data-testid="ai-history-sheet-delete-btn"
                onClick={() => handleDeleteConversation(mobileSheetConv)}
              >
                <TrashIcon size={16} />
                <span>刪除對話</span>
              </button>
            </div>
            <form method="dialog" class="nraft-ai-action-sheet__cancel-form">
              <button
                type="submit"
                value="cancel"
                class="nraft-ai-action-sheet__cancel"
                autoFocus
                onClick={() => setMobileSheetConv(null)}
              >
                取消
              </button>
            </form>
          </div>
        )}
      </dialog>

      {/* 原生圖片放大預覽燈箱 (<dialog>) */}
      <dialog
        ref={lightboxDialogRef}
        class="nraft-ai-image-lightbox"
        aria-label="圖片放大預覽"
        onClose={() => setLightboxImage(null)}
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            setLightboxImage(null);
          }
        }}
      >
        {lightboxImage && isSafeMediaUrl(lightboxImage.dataUrl) && (
          <div class="nraft-ai-image-lightbox__inner">
            <button
              type="button"
              class="nraft-ai-image-lightbox__close"
              aria-label="關閉圖片預覽"
              onClick={() => setLightboxImage(null)}
            >
              <CloseIcon size={18} strokeWidth={2.2} />
            </button>
            <img
              src={lightboxImage.dataUrl}
              alt={lightboxImage.name ? `放大圖片：${lightboxImage.name}` : '放大檢視圖片'}
            />
            {lightboxImage.name && (
              <div class="nraft-ai-image-lightbox__caption">{lightboxImage.name}</div>
            )}
          </div>
        )}
      </dialog>
    </Fragment>
  );
}
