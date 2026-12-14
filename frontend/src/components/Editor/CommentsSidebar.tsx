import { h } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Block, BlockCommentItem, Document, DocSummary } from '../../types';
import {
  DEFAULT_INSPECTOR_WIDTH,
  inspectorSidebarWidth,
  pendingJumpBlockId,
  startSidebarResize,
  toastMessage,
} from '../../state/ui';
import {
  ensureSubDocLoaded,
  sharedDocsCache,
  upsertSharedDoc,
  workspaceMeta,
} from '../../state/docs';
import { currentUser, token } from '../../state/auth';
import { ApiService } from '../../services/api';
import { pushLocalCommentNotification } from '../../state/notifications';
import { copyTextWithFallback, stripInlineMarkdown } from '../../utils/inlineMarkdown';
import {
  getOrCreateGuestDisplayName,
  pickAuthorAvatarColor,
  setGuestDisplayName,
} from './BlockSocialFooter';

export interface CommentsSidebarProps {
  document: Document;
  allDocs: DocSummary[];
  readOnly: boolean;
  canSocialInteract: boolean;
  isGuest: boolean;
  activeBlockId?: string | null;
  onJumpToBlock: (blockIndex: number, blockId: string) => void;
  onSelectDoc: (docId: string) => void;
  onAddComment: (blockIndex: number, commentText: string) => void;
  onResolveThread: (blockIndex: number) => void;
  onReopenComment: (blockIndex: number, commentId: string) => void;
  onDeleteThread: (blockIndex: number) => void;
  onClose: () => void;
}

interface SidebarCommentThread {
  key: string;
  docId: string;
  docTitle: string;
  isCurrentDoc: boolean;
  blockId: string;
  blockIndex: number;
  blockPrimaryText: string;
  blockSecondaryText: string;
  comments: BlockCommentItem[];
  latestAt: number;
  isResolvedGroup: boolean;
}

function formatCompactRelativeTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return '剛才';
  const diffMs = Math.max(0, Date.now() - ts);
  if (diffMs < 60 * 1000) return '剛才';
  if (diffMs < 60 * 60 * 1000) return `${Math.floor(diffMs / 60000)}分`;
  if (diffMs < 24 * 60 * 60 * 1000) return `${Math.floor(diffMs / 3600000)}小時`;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '剛才';
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function extractBlockPreviewLines(block: Block, fallbackDocTitle: string): {
  primary: string;
  secondary: string;
} {
  if (block.type === 'link') {
    const primary = (block.meta?.linkTitle || block.meta?.url || block.content || '網頁連結').trim();
    const secondary = (block.meta?.linkDescription || block.meta?.url || '').trim();
    return {
      primary: primary.slice(0, 80),
      secondary: secondary !== primary ? secondary.slice(0, 90) : '',
    };
  }
  if (block.type === 'card' || block.type === 'page') {
    const primary = (block.meta?.cardTitle || block.content || '子頁面').trim();
    const secondary = (block.meta?.cardExcerpt || '').trim();
    return { primary: primary.slice(0, 80), secondary: secondary.slice(0, 90) };
  }
  const raw = (block.content || '')
    .replace(/@\{cmt:[^|]+\|([^}]+)\}/g, '$1')
    .trim();
  const lines = raw
    .split(/\r?\n/)
    .map((l) => stripInlineMarkdown(l).trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return { primary: fallbackDocTitle || '無標題頁面', secondary: '' };
  }
  return {
    primary: lines[0].slice(0, 80),
    secondary: lines.slice(1).join(' ').slice(0, 90),
  };
}

/**
 * 收集目前文件所屬整棵文件樹（根文件 + 全部子頁面與孫頁面）之所有 DocID
 */
function collectDocumentTreeIds(
  currentDocument: Document,
  allDocs: DocSummary[],
  docMetaMap?: Record<string, DocSummary>,
  cachedDocs?: Record<string, Document>
): string[] {
  const summaryById = new Map<string, DocSummary>();
  if (docMetaMap) {
    Object.values(docMetaMap).forEach((s) => {
      if (s?.id && !s.deletedAt) summaryById.set(s.id, s);
    });
  }
  allDocs.forEach((s) => {
    if (s?.id && !s.deletedAt && !summaryById.has(s.id)) {
      summaryById.set(s.id, s);
    }
  });

  // 1. 往上追溯所屬根文件
  let rootId = currentDocument.id;
  const upVisited = new Set<string>([rootId]);
  let curParent = currentDocument.parentDocId || summaryById.get(rootId)?.parentDocId || '';
  while (curParent && !upVisited.has(curParent)) {
    upVisited.add(curParent);
    rootId = curParent;
    const parentSummary = summaryById.get(curParent);
    const parentCached = cachedDocs?.[curParent];
    curParent = parentCached?.parentDocId || parentSummary?.parentDocId || '';
  }

  // 2. 從根文件向下 BFS 收集全部子頁面（來源含 docMeta.parentDocId 與 blocks 內的 subDocId）
  const orderedIds: string[] = [];
  const visited = new Set<string>();
  const queue: string[] = [rootId];

  const pushUnique = (id?: string) => {
    const clean = (id || '').trim();
    if (!clean || visited.has(clean)) return;
    visited.add(clean);
    queue.push(clean);
  };
  visited.add(rootId);

  while (queue.length > 0) {
    const id = queue.shift()!;
    orderedIds.push(id);

    // 來源 A：docMeta / allDocs 中 parentDocId 指向此頁者
    summaryById.forEach((s) => {
      if (s.parentDocId === id) pushUnique(s.id);
    });

    // 來源 B：目前文件或快取文件中 block.meta.subDocId 指向的子頁
    const docObj = id === currentDocument.id ? currentDocument : cachedDocs?.[id];
    if (docObj && Array.isArray(docObj.blocks)) {
      docObj.blocks.forEach((blk) => {
        if (blk?.meta?.subDocId) pushUnique(String(blk.meta.subDocId));
      });
    }
  }

  if (!visited.has(currentDocument.id)) {
    orderedIds.unshift(currentDocument.id);
  }
  return orderedIds;
}

/**
 * 右側「評論」側邊欄（1:1 對齊 Craft.do 附圖 1–3）
 * - 頂部「評論」＋右側圓框勾選切換已解決主題
 * - 雙膠囊分頁：「文件」（含整棵文件樹子頁面） / 「此頁面」
 * - 卡片式討論串（淡灰引文預覽區＋Hover ⋯ 選單＋評論訊息＋直接回覆）
 * - 支援編輯者、僅查看權限（viewer）與未登入訪客檢視與回覆
 */
export function CommentsSidebar({
  document: currentDocument,
  allDocs,
  readOnly,
  canSocialInteract,
  isGuest,
  activeBlockId,
  onJumpToBlock,
  onSelectDoc,
  onAddComment,
  onResolveThread,
  onReopenComment,
  onDeleteThread,
  onClose,
}: CommentsSidebarProps) {
  const [scopeTab, setScopeTab] = useState<'document' | 'page'>('document');
  const [showResolved, setShowResolved] = useState(false);
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  const [replyingKey, setReplyingKey] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [submittingReply, setSubmittingReply] = useState(false);
  const [guestName, setGuestName] = useState(() => (isGuest ? getOrCreateGuestDisplayName() : ''));
  const [editingGuestName, setEditingGuestName] = useState(false);
  const [guestNameDraft, setGuestNameDraft] = useState('');

  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const docMetaMap = workspaceMeta.value?.docMeta;
  const cachedDocs = sharedDocsCache.value;

  const treeDocIds = useMemo(
    () => collectDocumentTreeIds(currentDocument, allDocs, docMetaMap, cachedDocs),
    [currentDocument, allDocs, docMetaMap, cachedDocs]
  );

  // 檢視「文件」分頁時，背景輕量預載尚未進入快取的子頁面以彙整整份文件評論
  useEffect(() => {
    if (scopeTab !== 'document') return;
    const wsHint = currentDocument.workspaceId;
    treeDocIds.forEach((docId) => {
      if (docId === currentDocument.id) return;
      if (!sharedDocsCache.value[docId]) {
        void ensureSubDocLoaded(docId, wsHint);
      }
    });
  }, [scopeTab, treeDocIds, currentDocument.id, currentDocument.workspaceId]);

  // 外部點擊或按 Escape 關閉卡片 ⋯ 選單
  useEffect(() => {
    if (!openMenuKey) return;
    const handleOutside = (e: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setOpenMenuKey(null);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenMenuKey(null);
      }
    };
    document.addEventListener('mousedown', handleOutside, true);
    document.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside, true);
      document.removeEventListener('keydown', handleKey, true);
    };
  }, [openMenuKey]);

  const allThreads = useMemo(() => {
    const targetDocs: Document[] = [];
    if (scopeTab === 'page') {
      targetDocs.push(currentDocument);
    } else {
      treeDocIds.forEach((id) => {
        if (id === currentDocument.id) {
          targetDocs.push(currentDocument);
        } else if (cachedDocs[id]) {
          targetDocs.push(cachedDocs[id]);
        }
      });
    }

    const activeThreads: SidebarCommentThread[] = [];
    const resolvedThreads: SidebarCommentThread[] = [];

    targetDocs.forEach((docObj) => {
      const blocks = Array.isArray(docObj.blocks) ? docObj.blocks : [];
      const docTitle = (docObj.title || '無標題頁面').trim() || '無標題頁面';
      blocks.forEach((blk, idx) => {
        const cmts = Array.isArray(blk.meta?.comments) ? blk.meta!.comments! : [];
        if (cmts.length === 0) return;

        const activeList = cmts.filter((c) => !c.resolvedAt || c.resolvedAt <= 0);
        const resolvedList = cmts.filter((c) => Boolean(c.resolvedAt && c.resolvedAt > 0));
        const preview = extractBlockPreviewLines(blk, docTitle);

        if (activeList.length > 0) {
          const latestAt = activeList.reduce((max, c) => Math.max(max, c.createdAt || 0), 0);
          activeThreads.push({
            key: `active::${docObj.id}::${blk.id}`,
            docId: docObj.id,
            docTitle,
            isCurrentDoc: docObj.id === currentDocument.id,
            blockId: blk.id,
            blockIndex: idx,
            blockPrimaryText: preview.primary,
            blockSecondaryText: preview.secondary,
            comments: activeList,
            latestAt,
            isResolvedGroup: false,
          });
        }

        if (resolvedList.length > 0) {
          const latestAt = resolvedList.reduce(
            (max, c) => Math.max(max, c.resolvedAt || c.createdAt || 0),
            0
          );
          resolvedThreads.push({
            key: `resolved::${docObj.id}::${blk.id}`,
            docId: docObj.id,
            docTitle,
            isCurrentDoc: docObj.id === currentDocument.id,
            blockId: blk.id,
            blockIndex: idx,
            blockPrimaryText: preview.primary,
            blockSecondaryText: preview.secondary,
            comments: resolvedList,
            latestAt,
            isResolvedGroup: true,
          });
        }
      });
    });

    activeThreads.sort((a, b) => b.latestAt - a.latestAt);
    resolvedThreads.sort((a, b) => b.latestAt - a.latestAt);
    return { activeThreads, resolvedThreads };
  }, [scopeTab, currentDocument, treeDocIds, cachedDocs]);

  const displayedThreads = showResolved ? allThreads.resolvedThreads : allThreads.activeThreads;

  const handleJumpThread = (thread: SidebarCommentThread) => {
    if (thread.isCurrentDoc) {
      onJumpToBlock(thread.blockIndex, thread.blockId);
    } else {
      pendingJumpBlockId.value = { docId: thread.docId, blockId: thread.blockId, seq: Date.now() };
      onSelectDoc(thread.docId);
    }
  };

  const handleCopyLink = (thread: SidebarCommentThread) => {
    setOpenMenuKey(null);
    const base =
      typeof window !== 'undefined' && window.location
        ? `${window.location.origin}${window.location.pathname}`
        : '';
    const link = `${base}#doc=${encodeURIComponent(thread.docId)}&block=${encodeURIComponent(thread.blockId)}`;
    void copyTextWithFallback(link).then((ok) => {
      toastMessage.value = {
        text: ok ? '已複製評論區塊連結' : '複製連結失敗，請手動複製',
      };
    });
  };

  const handleSubmitThreadReply = async (thread: SidebarCommentThread, e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    const cleaned = replyDraft.trim();
    if (!cleaned || !canSocialInteract || submittingReply) return;

    if (thread.isCurrentDoc) {
      onAddComment(thread.blockIndex, cleaned);
      setReplyDraft('');
      setReplyingKey(null);
      return;
    }

    // 跨子頁面直接回覆：透過公開／唯讀區塊評論 API 寫盤並更新快取
    setSubmittingReply(true);
    try {
      const res = await ApiService.addPublicBlockComment(thread.docId, thread.blockId, {
        content: cleaned,
        quote: thread.blockPrimaryText,
        guestName: isGuest ? getOrCreateGuestDisplayName() : undefined,
      });
      const cachedTarget = sharedDocsCache.value[thread.docId];
      if (cachedTarget && Array.isArray(cachedTarget.blocks)) {
        const updatedDoc: Document = {
          ...cachedTarget,
          blocks: cachedTarget.blocks.map((b) =>
            b.id === thread.blockId
              ? {
                  ...b,
                  meta: {
                    ...(b.meta || {}),
                    comments: Array.isArray(res?.comments)
                      ? res.comments
                      : [...(b.meta?.comments || []), ...(res?.comment ? [res.comment] : [])],
                  },
                }
              : b
          ),
          updatedAt: Date.now(),
        };
        upsertSharedDoc(updatedDoc);
      }
      if (!isGuest && token.value && res?.comment) {
        pushLocalCommentNotification({
          docId: thread.docId,
          docTitle: thread.docTitle,
          blockId: thread.blockId,
          userEmail: currentUser.value?.email,
          comment: res.comment,
        });
      }
      setReplyDraft('');
      setReplyingKey(null);
      toastMessage.value = { text: '已發表評論' };
    } catch (err: any) {
      toastMessage.value = { text: err?.message || '發表評論失敗，請稍後再試' };
    } finally {
      setSubmittingReply(false);
    }
  };

  const handleCommitGuestName = () => {
    const saved = setGuestDisplayName(guestNameDraft);
    setGuestName(saved);
    setEditingGuestName(false);
  };

  return (
    <aside
      data-comments-sidebar="true"
      data-testid="comments-sidebar"
      class="nraft-nui-inspector-panel nui-inspector-drawer nraft-inspector-panel nui-comments-sidebar nraft-right-drawer"
      style={{
        position: 'relative',
        width: `${inspectorSidebarWidth.value}px`,
        minWidth: `${inspectorSidebarWidth.value}px`,
        maxWidth: `${inspectorSidebarWidth.value}px`,
      }}
    >
      {/* 與檢閱器一致的左側伸縮拖曳手把 */}
      <div
        class="nraft-sidebar-resizer nraft-sidebar-resizer--left"
        onMouseDown={(e) => startSidebarResize(e as any, 'right', inspectorSidebarWidth, 240, 520)}
        onDblClick={() => (inspectorSidebarWidth.value = DEFAULT_INSPECTOR_WIDTH)}
        title="拖曳伸縮評論側邊欄寬度（雙擊恢復默認寬度）"
      />

      {/* 頂部標題列：左側「評論」，右側圓框勾選切換已解決主題（完全對齊附圖 2 & 3） */}
      <div class="nui-comments-sidebar__header">
        <span class="nui-comments-sidebar__title">評論</span>
        <div class="nui-comments-sidebar__header-actions">
          <button
            type="button"
            class={`nui-comments-sidebar__resolved-toggle ${showResolved ? 'is-active' : ''}`}
            data-testid="comments-sidebar-toggle-resolved"
            title={showResolved ? '返回顯示進行中的評論' : '顯示已解決的討論主題'}
            aria-label={showResolved ? '返回顯示進行中的評論' : '顯示已解決的討論主題'}
            aria-pressed={showResolved}
            onClick={() => {
              setShowResolved((prev) => !prev);
              setOpenMenuKey(null);
            }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9.5" />
              <polyline points="8.5 12.2 11 14.7 15.8 9.7" />
            </svg>
          </button>
          <button
            type="button"
            class="nui-comments-sidebar__close-btn"
            data-testid="comments-sidebar-close-btn"
            title="收起評論面板"
            aria-label="收起評論面板"
            onClick={onClose}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </div>

      {/* 雙膠囊分頁切換：文件 / 此頁面（完全對齊附圖 2 & 3） */}
      <div class="nui-comments-sidebar__tabs-wrap">
        <div class="nui-comments-sidebar__tabs" role="tablist" aria-label="評論檢視範圍">
          <button
            type="button"
            role="tab"
            aria-selected={scopeTab === 'document'}
            class={`nui-comments-sidebar__tab ${scopeTab === 'document' ? 'is-active' : ''}`}
            data-testid="comments-sidebar-tab-document"
            onClick={() => {
              setScopeTab('document');
              setOpenMenuKey(null);
            }}
          >
            文件
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={scopeTab === 'page'}
            class={`nui-comments-sidebar__tab ${scopeTab === 'page' ? 'is-active' : ''}`}
            data-testid="comments-sidebar-tab-page"
            onClick={() => {
              setScopeTab('page');
              setOpenMenuKey(null);
            }}
          >
            此頁面
          </button>
        </div>
      </div>

      {showResolved && (
        <div class="nui-comments-sidebar__status-bar" data-testid="comments-sidebar-resolved-banner">
          <span>已解決的主題（{allThreads.resolvedThreads.length}）</span>
          <button
            type="button"
            class="nui-comments-sidebar__status-back"
            onClick={() => setShowResolved(false)}
          >
            返回進行中
          </button>
        </div>
      )}

      {/* 討論串卡片清單 */}
      <div class="nui-comments-sidebar__body" data-testid="comments-sidebar-list">
        {displayedThreads.length > 0 ? (
          displayedThreads.map((thread) => {
            const isMenuOpen = openMenuKey === thread.key;
            const isReplying = replyingKey === thread.key;
            const isFocused = thread.isCurrentDoc && activeBlockId === thread.blockId;

            return (
              <div
                key={thread.key}
                class={`nui-comments-thread-card ${isFocused ? 'is-focused' : ''} ${isMenuOpen ? 'has-menu-open' : ''}`}
                data-testid={`comments-sidebar-card-${thread.blockId}`}
              >
                {/* 上半部淡灰引文預覽區 + 右上 Hover ⋯（附圖 2 & 3 核心視覺） */}
                <div
                  class="nui-comments-thread-card__quote-box"
                  onClick={() => handleJumpThread(thread)}
                  title="點擊定位到該區塊"
                >
                  <div class="nui-comments-thread-card__quote-top">
                    <span class="nui-comments-thread-card__doc-title">{thread.docTitle}</span>
                    <div
                      ref={isMenuOpen ? menuContainerRef : undefined}
                      class="nui-comments-thread-card__more-wrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        class={`nui-comments-thread-card__more-btn ${isMenuOpen ? 'is-active' : ''}`}
                        data-testid={`comments-sidebar-card-more-${thread.blockId}`}
                        title="更多討論串操作"
                        aria-label="更多討論串操作"
                        aria-haspopup="menu"
                        aria-expanded={isMenuOpen}
                        onClick={() => setOpenMenuKey((prev) => (prev === thread.key ? null : thread.key))}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                          <circle cx="5" cy="12" r="1.8" />
                          <circle cx="12" cy="12" r="1.8" />
                          <circle cx="19" cy="12" r="1.8" />
                        </svg>
                      </button>

                      {isMenuOpen && (
                        <div
                          class="nui-comments-thread-card__menu"
                          role="menu"
                          data-testid={`comments-sidebar-card-menu-${thread.blockId}`}
                        >
                          <button
                            type="button"
                            role="menuitem"
                            class="nui-comments-thread-card__menu-item"
                            onClick={() => {
                              setOpenMenuKey(null);
                              handleJumpThread(thread);
                            }}
                          >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <polyline points="9 18 15 12 9 6" />
                            </svg>
                            <span>前往區塊</span>
                          </button>

                          <button
                            type="button"
                            role="menuitem"
                            class="nui-comments-thread-card__menu-item"
                            data-testid="comments-sidebar-copy-link"
                            onClick={() => handleCopyLink(thread)}
                          >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                              <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                            </svg>
                            <span>複製連結</span>
                          </button>

                          {!readOnly && thread.isCurrentDoc && !thread.isResolvedGroup && (
                            <>
                              <div class="nui-comments-thread-card__menu-divider" />
                              <button
                                type="button"
                                role="menuitem"
                                class="nui-comments-thread-card__menu-item"
                                data-testid="comments-sidebar-resolve-thread"
                                onClick={() => {
                                  setOpenMenuKey(null);
                                  onResolveThread(thread.blockIndex);
                                }}
                              >
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <circle cx="12" cy="12" r="9" />
                                  <polyline points="9 12 11 14 15 10" />
                                </svg>
                                <span>解決此討論串</span>
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                class="nui-comments-thread-card__menu-item nui-comments-thread-card__menu-item--danger"
                                data-testid="comments-sidebar-delete-thread"
                                onClick={() => {
                                  setOpenMenuKey(null);
                                  onDeleteThread(thread.blockIndex);
                                }}
                              >
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <polyline points="3 6 5 6 21 6" />
                                  <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                                </svg>
                                <span>刪除討論串</span>
                              </button>
                            </>
                          )}

                          {!readOnly && thread.isCurrentDoc && thread.isResolvedGroup && (
                            <>
                              <div class="nui-comments-thread-card__menu-divider" />
                              <button
                                type="button"
                                role="menuitem"
                                class="nui-comments-thread-card__menu-item"
                                data-testid="comments-sidebar-reopen-thread"
                                onClick={() => {
                                  setOpenMenuKey(null);
                                  thread.comments.forEach((c) => onReopenComment(thread.blockIndex, c.id));
                                }}
                              >
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                  <polyline points="1 4 1 10 7 10" />
                                  <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
                                </svg>
                                <span>重新開啟討論串</span>
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div class="nui-comments-thread-card__primary">{thread.blockPrimaryText}</div>
                  {thread.blockSecondaryText && (
                    <div class="nui-comments-thread-card__secondary">{thread.blockSecondaryText}</div>
                  )}
                </div>

                {/* 下半部評論訊息列 */}
                <div class="nui-comments-thread-card__messages">
                  {thread.comments.map((cmt) => {
                    const author = cmt.author || '使用者';
                    return (
                      <div
                        key={cmt.id}
                        class="nui-comments-thread-card__msg"
                        onClick={() => handleJumpThread(thread)}
                      >
                        <span
                          class="nui-comments-thread-card__avatar"
                          style={{ backgroundColor: pickAuthorAvatarColor(author) }}
                          aria-hidden="true"
                        >
                          {author.trim().slice(0, 1).toUpperCase()}
                        </span>
                        <div class="nui-comments-thread-card__msg-body">
                          <div class="nui-comments-thread-card__msg-meta">
                            <span class="nui-comments-thread-card__author">{author}</span>
                            <span class="nui-comments-thread-card__dot">·</span>
                            <span class="nui-comments-thread-card__time">
                              {formatCompactRelativeTime(cmt.createdAt)}
                            </span>
                          </div>
                          <div class="nui-comments-thread-card__text">{cmt.content}</div>
                        </div>
                      </div>
                    );
                  })}

                  {/* 進行中討論串支援直接從右側評論欄回覆（包含未登入訪客與僅查看檢視者） */}
                  {canSocialInteract && !thread.isResolvedGroup && (
                    <div class="nui-comments-thread-card__reply-area">
                      {isReplying ? (
                        <div class="nui-comments-thread-card__reply-wrap">
                          {isGuest && (
                            <div class="nui-comments-thread-card__guest-row">
                              {editingGuestName ? (
                                <div class="nui-block-comment-guest-bar__editor">
                                  <input
                                    type="text"
                                    class="nui-block-comment-guest-bar__input"
                                    maxLength={40}
                                    placeholder="訪客暱稱..."
                                    value={guestNameDraft}
                                    onInput={(e) => setGuestNameDraft((e.target as HTMLInputElement).value)}
                                    onKeyDown={(e) => {
                                      if (e.isComposing || e.keyCode === 229) return;
                                      if (e.key === 'Enter') {
                                        e.preventDefault();
                                        handleCommitGuestName();
                                      } else if (e.key === 'Escape') {
                                        e.stopPropagation();
                                        setEditingGuestName(false);
                                      }
                                    }}
                                  />
                                  <button
                                    type="button"
                                    class="nui-block-comment-guest-bar__save"
                                    onClick={handleCommitGuestName}
                                  >
                                    套用
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  class="nui-block-comment-guest-bar__badge"
                                  onClick={() => {
                                    setGuestNameDraft(guestName || getOrCreateGuestDisplayName());
                                    setEditingGuestName(true);
                                  }}
                                >
                                  <span
                                    class="nui-block-comment-guest-bar__dot"
                                    style={{ backgroundColor: pickAuthorAvatarColor(guestName) }}
                                  />
                                  <span>以 {guestName || '訪客'} 回覆</span>
                                  <span class="nui-block-comment-guest-bar__edit">更改</span>
                                </button>
                              )}
                            </div>
                          )}
                          <form
                            class="nui-comments-thread-card__reply-form"
                            onSubmit={(e) => {
                              void handleSubmitThreadReply(thread, e);
                            }}
                          >
                            <input
                              type="text"
                              class="nui-comments-thread-card__reply-input"
                              data-testid={`comments-sidebar-reply-input-${thread.blockId}`}
                              placeholder="輸入你的評論"
                              value={replyDraft}
                              disabled={submittingReply}
                              onInput={(e) => setReplyDraft((e.target as HTMLInputElement).value)}
                              onKeyDown={(e) => {
                                if (e.isComposing || e.keyCode === 229) return;
                                if (e.key === 'Escape') {
                                  e.stopPropagation();
                                  setReplyingKey(null);
                                  setReplyDraft('');
                                }
                              }}
                            />
                            <button
                              type="submit"
                              class="nui-comments-thread-card__reply-submit"
                              data-testid={`comments-sidebar-reply-submit-${thread.blockId}`}
                              disabled={!replyDraft.trim() || submittingReply}
                            >
                              {submittingReply ? '...' : '送出'}
                            </button>
                          </form>
                        </div>
                      ) : (
                        <button
                          type="button"
                          class="nui-comments-thread-card__reply-trigger"
                          data-testid={`comments-sidebar-reply-btn-${thread.blockId}`}
                          onClick={() => {
                            setReplyingKey(thread.key);
                            setReplyDraft('');
                            if (isGuest) setGuestName(getOrCreateGuestDisplayName());
                          }}
                        >
                          回覆討論串...
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        ) : (
          <div class="nui-comments-sidebar__empty" data-testid="comments-sidebar-empty">
            <div class="nui-comments-sidebar__empty-icon" aria-hidden="true">
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              </svg>
            </div>
            <div class="nui-comments-sidebar__empty-title">
              {showResolved
                ? '尚無已解決的主題'
                : scopeTab === 'page'
                  ? '此頁面尚無評論'
                  : '此文件尚無評論'}
            </div>
            <div class="nui-comments-sidebar__empty-desc">
              {showResolved
                ? '標記為已解決的評論討論串會顯示在此處'
                : '點擊任意內容區塊右側的評論按鈕即可開始討論'}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
