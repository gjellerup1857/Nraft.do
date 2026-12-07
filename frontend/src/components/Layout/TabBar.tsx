import { h, Fragment } from 'preact';
import { useRef, useEffect, useState } from 'preact/hooks';
import {
  openTabs,
  activeTabId,
  activeView,
  activeFolderId,
  showWorkspaceMembersModal,
  showShareModal,
  showWorkspaceSettingsModal,
  toastMessage,
  appTheme,
  appAccentColor,
  applyThemeAndAccent,
  sidebarCollapsed,
  leftSidebarWidth,
  inspectorSidebarWidth,
  showAISidebar,
  aiSidebarWidth,
  showFormatPanel,
  editorRightSidebarMode,
  editorLeftSidebarMode,
  isSharedDocView,
  searchQuery,
  isMobile,
  isDesktop,
  mobileExplorerView,
} from '../../state/ui';
import { currentUser, currentWorkspaceId } from '../../state/auth';
import {
  currentDoc,
  currentDocRole,
  workspaceMeta,
  docBreadcrumbs,
  dedupeBreadcrumbs,
  markBreadcrumbNavTarget,
  clearBreadcrumbNavTarget,
} from '../../state/docs';
import { AppTab } from '../../state/ui';
import { ApiService } from '../../services/api';
import { FolderIcon } from '../Common/FolderIcon';
import { NotificationBell } from './NotificationPopover';

interface TabBarProps {
  onSelectTab: (tab: AppTab) => void;
  onCloseTab: (tabId: string) => void;
  onNewTab: () => void;
  onSelectDoc?: (docId: string) => void;
}

// ──────────────────────────────────────────
// 線段樣式 UI Icon Chevron-Right (>)
// 嚴格使用 SVG 線條圖示，不使用文字字元
// ──────────────────────────────────────────
export function BreadcrumbChevron() {
  return (
    <span class="nraft-breadcrumb-separator" aria-hidden="true">
      <svg
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.2"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <polyline points="9 18 15 12 9 6" />
      </svg>
    </span>
  );
}

export function TabBar({ onSelectTab, onCloseTab, onNewTab, onSelectDoc }: TabBarProps) {
  const tabs = openTabs.value;
  const currentId = activeTabId.value;
  const activeTab = tabs.find((t) => t.id === currentId);
  const isEditorMode = activeView.value === 'editor';
  const isExplorerMode = activeView.value === 'explorer';
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [isSearchFocused, setIsSearchFocused] = useState(false);
  const [showQuickOpenModal, setShowQuickOpenModal] = useState(false);
  const [showRightPanelMenu, setShowRightPanelMenu] = useState(false);
  const rightPanelControlRef = useRef<HTMLDivElement>(null);
  const [remoteSearchResults, setRemoteSearchResults] = useState<Array<{ docId: string; title: string; snippet: string; matchType: string }>>([]);

  useEffect(() => {
    if (!showRightPanelMenu) return;
    const handleOutside = (e: MouseEvent) => {
      if (rightPanelControlRef.current && !rightPanelControlRef.current.contains(e.target as Node)) {
        setShowRightPanelMenu(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowRightPanelMenu(false);
      }
    };
    document.addEventListener('mousedown', handleOutside, true);
    document.addEventListener('keydown', handleEsc, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside, true);
      document.removeEventListener('keydown', handleEsc, true);
    };
  }, [showRightPanelMenu]);

  useEffect(() => {
    const q = searchQuery.value.trim();
    if (!q || !currentWorkspaceId.value) {
      setRemoteSearchResults([]);
      return;
    }
    let cancelled = false;
    ApiService.searchDocs(currentWorkspaceId.value, q)
      .then((res) => {
        if (!cancelled && Array.isArray(res)) {
          setRemoteSearchResults(res);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [searchQuery.value, currentWorkspaceId.value]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowQuickOpenModal(true);
        if (isExplorerMode) {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }
      } else if (e.key === 'Escape') {
        if (showQuickOpenModal) {
          setShowQuickOpenModal(false);
        }
        if (document.activeElement === searchInputRef.current) {
          searchQuery.value = '';
          searchInputRef.current?.blur();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isExplorerMode, showQuickOpenModal]);

  // 計算快速開啟 (Quick Open / Search Modal 512px) 候選文檔
  const quickOpenDocs = (() => {
    const allDocs = Object.values(workspaceMeta.value?.docMeta || {}).filter(
      (d) => (!d.deletedAt || d.deletedAt === 0) && !d.isSubDoc && !d.parentDocId
    );
    const q = searchQuery.value.trim().toLowerCase();
    if (!q) {
      return allDocs.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 8);
    }
    const localMatches = allDocs.filter(
      (d) =>
        (d.title || '').toLowerCase().includes(q) ||
        (d.excerpt || '').toLowerCase().includes(q) ||
        (d.tags || []).some((t) => t.toLowerCase().includes(q))
    );
    const seen = new Set(localMatches.map((d) => d.id));
    for (const r of remoteSearchResults) {
      if (!seen.has(r.docId)) {
        const metaDoc = workspaceMeta.value?.docMeta?.[r.docId];
        if (metaDoc && (!metaDoc.deletedAt || metaDoc.deletedAt === 0)) {
          localMatches.push({ ...metaDoc, excerpt: r.snippet || metaDoc.excerpt });
          seen.add(r.docId);
        }
      }
    }
    return localMatches.slice(0, 12);
  })();

  // 解析當前文檔或總管選定之資料夾名稱
  const currentFolder = (() => {
    if (isExplorerMode) {
      const fId = activeFolderId.value;
      if (!fId || fId === 'all' || fId.startsWith('tag:')) return null;
      return workspaceMeta.value?.folders?.find((f) => f.id === fId) || null;
    }
    const folderId = currentDoc.value?.folderId;
    if (!folderId || folderId === 'all') return null;
    return workspaceMeta.value?.folders?.find((f) => f.id === folderId) || null;
  })();

  const getTabIcon = (tab: AppTab) => {
    switch (tab.type) {
      case 'all':
        return (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
          </svg>
        );
      case 'folders':
        return (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
          </svg>
        );
      case 'shared':
        return (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
            <circle cx="9" cy="7" r="4" />
            <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
            <path d="M16 3.13a4 4 0 0 1 0 7.75" />
          </svg>
        );
      case 'doc':
      default:
        return (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
          </svg>
        );
    }
  };

  // 計算桌面／平板編輯模式下，下方文件內容區塊 (.nraft-editor-workspace) 相對於全寬頂欄的左右佔位偏移
  // 讓頂部麵包屑精準水平置中對齊於下方文件內容區塊中軸，並隨左右側邊欄展開／收起／拖曳即時同步
  const leftDocCanvasOffset = isDesktop.value
    ? (sidebarCollapsed.value ? 12 : leftSidebarWidth.value + 6)
    : 12;
  const isRightDocPanelOpen = showFormatPanel.value && !isSharedDocView.value && !isMobile.value;
  const isAiDocPanelOpen = showAISidebar.value && !isSharedDocView.value && !isMobile.value;
  const rightDocCanvasOffset =
    12 +
    (isRightDocPanelOpen ? inspectorSidebarWidth.value : 0) +
    (isAiDocPanelOpen ? aiSidebarWidth.value : 0);

  const renderBreadcrumbNav = (centered: boolean) => (
    <nav
      aria-label="Breadcrumbs"
      class={`nraft-breadcrumb-nav nraft-breadcrumb-trail ${centered ? 'nraft-breadcrumb-nav--centered' : ''}`}
      data-centered-to-doc={centered ? 'true' : undefined}
      style={
        centered
          ? ({
              '--nraft-doc-left-offset': `${leftDocCanvasOffset}px`,
              '--nraft-doc-right-offset': `${rightDocCanvasOffset}px`,
            } as any)
          : undefined
      }
    >
      {/* 1. 根層級：所有文件 */}
      <div
        class="nraft-breadcrumb-item"
        onClick={() => {
          onSelectTab({ id: 'tab-all', title: '所有文件', type: 'all' });
          activeView.value = 'explorer';
          activeFolderId.value = 'all';
          clearBreadcrumbNavTarget();
          docBreadcrumbs.value = [];
          if (typeof window !== 'undefined') {
            window.location.hash = '';
            localStorage.setItem('nraft_last_view', 'explorer');
            localStorage.setItem('nraft_active_folder_id', 'all');
            localStorage.removeItem('nraft_active_doc_id');
          }
        }}
        title="所有文件"
      >
        <span class="nraft-breadcrumb-item__icon">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
          </svg>
        </span>
        <span class="nraft-breadcrumb-item__text">所有文件</span>
      </div>

      {/* 1.5 若隸屬於特定資料夾，顯示所屬資料夾節點 */}
      {currentFolder && (
        <Fragment>
          <BreadcrumbChevron />
          <div
            class="nraft-breadcrumb-item"
            onClick={() => {
              activeView.value = 'explorer';
              activeFolderId.value = currentFolder.id;
              clearBreadcrumbNavTarget();
              docBreadcrumbs.value = [];
              if (typeof window !== 'undefined') {
                window.location.hash = `#folder=${currentFolder.id}`;
                localStorage.setItem('nraft_last_view', 'explorer');
                localStorage.setItem('nraft_active_folder_id', currentFolder.id);
                localStorage.removeItem('nraft_active_doc_id');
              }
            }}
            title={`資料夾: ${currentFolder.name}`}
          >
            <span class="nraft-breadcrumb-item__icon">
              <FolderIcon icon={currentFolder.icon} color={currentFolder.color} size={15} />
            </span>
            <span class="nraft-breadcrumb-item__text">{currentFolder.name}</span>
          </div>
        </Fragment>
      )}

      {/* 2. 父卡片下鑽階層 (渲染前嚴格去重並過濾當前文檔，防止重複同階層顯示) */}
      {dedupeBreadcrumbs(
        docBreadcrumbs.value,
        currentDoc.value?.id,
        workspaceMeta.value?.docMeta
      ).map((crumb) => (
        <Fragment key={crumb.id}>
          <BreadcrumbChevron />
          <div
            class="nraft-breadcrumb-item"
            title={crumb.title}
            onClick={() => {
              const targetDocId = crumb.id;
              const cutIdx = docBreadcrumbs.value.findIndex((c) => c.id === targetDocId);
              docBreadcrumbs.value =
                cutIdx >= 0
                  ? dedupeBreadcrumbs(
                      docBreadcrumbs.value.slice(0, cutIdx),
                      targetDocId,
                      workspaceMeta.value?.docMeta
                    )
                  : [];
              markBreadcrumbNavTarget(targetDocId);
              onSelectDoc?.(targetDocId);
            }}
          >
            <span class="nraft-breadcrumb-item__icon">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
              </svg>
            </span>
            <span class="nraft-breadcrumb-item__text">{crumb.title}</span>
          </div>
        </Fragment>
      ))}

      {/* 3. 當前開啟的文件：左邊是「>」線段樣式 UI Icon，無 X 按鈕 */}
      <BreadcrumbChevron />
      {(() => {
        const rawTitle = currentDoc.value?.title || activeTab?.title || '';
        const cleanTitle = (!rawTitle || !rawTitle.trim() || rawTitle.trim() === '未命名筆記') ? '未命名頁面' : rawTitle.trim();
        return (
          <div
            aria-current="page"
            class="nraft-breadcrumb-item nraft-breadcrumb-item--current"
            title={cleanTitle}
            onClick={() => {
              window.scrollTo({ top: 0, behavior: 'smooth' });
              const editorEl = document.querySelector('.nraft-editor');
              if (editorEl) editorEl.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            style={{ cursor: 'pointer' }}
          >
            <span class="nraft-breadcrumb-item__icon">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
              </svg>
            </span>
            <span class="nraft-breadcrumb-item__text">
              {cleanTitle}
            </span>
          </div>
        );
      })()}
    </nav>
  );

  return (
    <div class="nraft-tabbar">
      <div class="nraft-tabbar__left">
        {/* 手機端專屬左側導航：編輯器顯示 ‹ 返回 + 大綱目錄開關；子資料夾顯示 ‹ 返回首頁；其餘視圖顯示側邊欄抽屜開關 */}
        {isMobile.value ? (
          isEditorMode ? (
            <div class="nraft-tabbar__mobile-left-group" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
              <button
                type="button"
                class="nui-mobile-back-btn"
                title="返回文件列表"
                aria-label="返回文件列表"
                data-testid="mobile-editor-back-btn"
                onClick={() => {
                  activeView.value = 'explorer';
                }}
              >
                <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="15 18 9 12 15 6" />
                </svg>
              </button>
              <button
                type="button"
                class={`nui-header-icon-circle-btn ${!sidebarCollapsed.value && editorLeftSidebarMode.value === 'document' ? 'active' : ''}`}
                title="切換文件大綱目錄"
                aria-label="切換文件大綱目錄"
                data-testid="mobile-editor-outline-btn"
                onClick={() => {
                  if (sidebarCollapsed.value) {
                    editorLeftSidebarMode.value = 'document';
                    sidebarCollapsed.value = false;
                  } else if (editorLeftSidebarMode.value !== 'document') {
                    editorLeftSidebarMode.value = 'document';
                  } else {
                    sidebarCollapsed.value = true;
                  }
                }}
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="8" y1="6" x2="21" y2="6" />
                  <line x1="8" y1="12" x2="21" y2="12" />
                  <line x1="8" y1="18" x2="21" y2="18" />
                  <line x1="3" y1="6" x2="3.01" y2="6" />
                  <line x1="3" y1="12" x2="3.01" y2="12" />
                  <line x1="3" y1="18" x2="3.01" y2="18" />
                </svg>
              </button>
            </div>
          ) : isExplorerMode && mobileExplorerView.value !== 'home' ? (
            <button
              type="button"
              class="nui-mobile-back-btn"
              title="返回首頁"
              aria-label="返回首頁"
              data-testid="mobile-back-to-home-btn"
              onClick={() => {
                mobileExplorerView.value = 'home';
              }}
            >
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="15 18 9 12 15 6" />
              </svg>
            </button>
          ) : (
            <button
              type="button"
              class="nui-header-icon-circle-btn nui-sidebar-toggle-btn nui-sidebar-toggle-btn--tabbar"
              title={sidebarCollapsed.value ? '展開工作區側邊欄' : '收起工作區側邊欄'}
              aria-label={sidebarCollapsed.value ? '展開工作區側邊欄' : '收起工作區側邊欄'}
              data-testid="mobile-sidebar-drawer-btn"
              onClick={() => {
                editorLeftSidebarMode.value = 'workspace';
                sidebarCollapsed.value = !sidebarCollapsed.value;
              }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="3" ry="3" />
                <line x1="9" y1="3" x2="9" y2="21" />
              </svg>
            </button>
          )
        ) : (
          /* 桌面端常規 Logo 與側邊欄展開開關 */
          <Fragment>
            <button
              class="nraft-tabbar__logo-btn"
              title="返回主界面 (所有文件)"
              onClick={() => {
                activeView.value = 'explorer';
                activeFolderId.value = 'all';
                let allTab = tabs.find((t) => t.type === 'all');
                if (allTab) {
                  activeTabId.value = allTab.id;
                }
                if (typeof window !== 'undefined') {
                  if (window.location.hash) {
                    try {
                      window.history.replaceState(null, '', window.location.pathname + window.location.search);
                    } catch {
                      window.location.hash = '';
                    }
                  }
                  localStorage.setItem('nraft_last_view', 'explorer');
                  localStorage.removeItem('nraft_active_doc_id');
                }
              }}
            >
              <img
                src="/logo.png"
                alt="Nraft"
                class="nraft-tabbar__logo-img"
                width="22"
                height="22"
              />
            </button>

            {/* 全域左上角固定側邊欄開關按鈕 */}
            <button
              class="nui-header-icon-circle-btn nui-sidebar-toggle-btn nui-sidebar-toggle-btn--tabbar nraft-tabbar__hamburger-btn"
              onClick={() => (sidebarCollapsed.value = !sidebarCollapsed.value)}
              title={sidebarCollapsed.value ? "展開側邊欄" : "收起側邊欄"}
              aria-label={sidebarCollapsed.value ? "展開側邊欄" : "收起側邊欄"}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="3" ry="3" />
                <line x1="9" y1="3" x2="9" y2="21" />
              </svg>
            </button>
          </Fragment>
        )}

        {/* ──────── 1. 所有非編輯器瀏覽模式（所有文件、任務、日曆、圖譜、心智圖）：單層極簡置中搜尋 [ 🔍 開啟 ] ──────── */}
        {!isEditorMode ? (
          <div class={`nui-topbar-center ${isSearchFocused ? 'nui-topbar-center--focused' : ''}`}>
            <div
              class={`nui-search-pill ${isSearchFocused ? 'nui-search-pill--focused' : ''}`}
              onClick={() => searchInputRef.current?.focus()}
              title="快速搜尋文件 (Cmd+K)"
            >
              {isMobile.value && mobileExplorerView.value === 'folder' && currentFolder ? (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="search-lens">
                  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                </svg>
              ) : (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="search-lens">
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
              )}
              <input
                ref={searchInputRef}
                type="text"
                placeholder={
                  isMobile.value && mobileExplorerView.value === 'folder' && currentFolder
                    ? currentFolder.name
                    : '開啟'
                }
                value={searchQuery.value}
                onFocus={() => {
                  setIsSearchFocused(true);
                  setShowQuickOpenModal(true);
                }}
                onBlur={() => {
                  setIsSearchFocused(false);
                  setTimeout(() => setShowQuickOpenModal(false), 180);
                }}
                onInput={(e) => {
                  searchQuery.value = (e.target as HTMLInputElement).value;
                  setShowQuickOpenModal(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    searchQuery.value = '';
                    setShowQuickOpenModal(false);
                    (e.target as HTMLInputElement).blur();
                  } else if (e.key === 'Enter' && quickOpenDocs.length > 0 && searchQuery.value.trim()) {
                    const firstDoc = quickOpenDocs[0];
                    setShowQuickOpenModal(false);
                    onSelectDoc?.(firstDoc.id);
                    activeView.value = 'editor';
                  }
                }}
                class="nui-search-pill-input"
              />
              {!searchQuery.value ? (
                !isMobile.value && (
                  <span
                    class="nui-search-shortcut"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowQuickOpenModal(true);
                      searchInputRef.current?.focus();
                    }}
                  >
                    ⌘K
                  </span>
                )
              ) : (
                <button
                  class="nui-search-clear"
                  onClick={(e) => {
                    e.stopPropagation();
                    searchQuery.value = '';
                    searchInputRef.current?.focus();
                  }}
                  title="清除搜尋"
                >
                  ✕
                </button>
              )}
            </div>

            {/* 512px 懸浮快速開啟 / 全文搜尋面板 (Nraft Quick Open / Search Modal) */}
            {(showQuickOpenModal || (isSearchFocused && searchQuery.value.trim().length > 0)) && (
              <div
                class="nui-quick-open-modal"
                data-testid="nui-quick-open-modal"
                onMouseDown={(e) => e.preventDefault()}
                style={{
                  position: 'absolute',
                  top: '44px',
                  left: '50%',
                  transform: 'translateX(-50%)',
                  width: '512px',
                  maxWidth: '92vw',
                  maxHeight: '420px',
                  overflowY: 'auto',
                  background: 'var(--bg-elevated, #ffffff)',
                  border: '1px solid var(--border-subtle, rgba(0,0,0,0.08))',
                  borderRadius: '14px',
                  boxShadow: '0 20px 48px rgba(0, 0, 0, 0.18)',
                  padding: '8px',
                  zIndex: 9500,
                }}
              >
                <div
                  style={{
                    fontSize: '11px',
                    fontWeight: 600,
                    color: 'var(--text-muted, #71717a)',
                    padding: '4px 10px 6px',
                    display: 'flex',
                    justifyContent: 'space-between',
                  }}
                >
                  <span>{searchQuery.value.trim() ? `搜尋結果 (${quickOpenDocs.length})` : '最近存取的文件'}</span>
                  <span>↵ 開啟 · ESC 關閉</span>
                </div>
                {quickOpenDocs.length > 0 ? (
                  quickOpenDocs.map((doc) => (
                    <div
                      key={doc.id}
                      class="nui-quick-open-item"
                      onClick={() => {
                        setShowQuickOpenModal(false);
                        onSelectDoc?.(doc.id);
                        activeView.value = 'editor';
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '10px',
                        padding: '8px 10px',
                        borderRadius: '8px',
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: 1 }}>
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                          <polyline points="14 2 14 8 20 8" />
                        </svg>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div
                            class="quick-open-doc-title"
                            style={{
                              fontSize: '13px',
                              fontWeight: 500,
                              color: 'var(--text-primary, #18181b)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {doc.title || '無標題文件'}
                          </div>
                          {doc.excerpt && (
                            <div
                              class="quick-open-doc-snippet"
                              style={{
                                fontSize: '11.5px',
                                color: 'var(--text-muted, #71717a)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {doc.excerpt}
                            </div>
                          )}
                        </div>
                      </div>
                      {(doc.tags && doc.tags.length > 0) && (
                        <span
                          style={{
                            fontSize: '11px',
                            color: '#10b981',
                            background: 'rgba(16, 185, 129, 0.1)',
                            padding: '1px 6px',
                            borderRadius: '6px',
                            flexShrink: 0,
                          }}
                        >
                          #{doc.tags[0]}
                        </span>
                      )}
                    </div>
                  ))
                ) : (
                  <div
                    class="nui-quick-open-empty"
                    style={{ padding: '18px 12px', textAlign: 'center', fontSize: '12.5px', color: '#71717a' }}
                  >
                    找不到符合「{searchQuery.value}」的文件
                  </div>
                )}
              </div>
            )}
          </div>
        ) : isEditorMode ? (
          /* ──────── 2. 文件模式：手機端保留於左側流式區域，桌面／平板改於頂欄主層置中對齊下方文件內容區塊 ──────── */
          isMobile.value ? renderBreadcrumbNav(false) : null
        ) : (
          /* ──────── 一般 Tab 模式：關閉按鈕移至右側且僅在 hover 時顯示，左側絕無 X ──────── */
          <div class="nraft-tabbar__list">
            {tabs.filter((tab) => tab.type !== 'settings').map((tab) => {
              const isActive = tab.id === currentId;
              return (
                <div
                  key={tab.id}
                  class={`nraft-tab ${isActive ? 'nraft-tab--active' : ''}`}
                  onClick={() => onSelectTab(tab)}
                  title={tab.title}
                >
                  <span class="nraft-tab__icon">{getTabIcon(tab)}</span>
                  <span class="nraft-tab__title">{tab.title}</span>
                  {tab.closable && (
                    <span
                      class="nraft-tab__close-btn"
                      title="關閉分頁"
                      onClick={(e) => {
                        e.stopPropagation();
                        onCloseTab(tab.id);
                      }}
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </span>
                  )}
                </div>
              );
            })}

            <button
              class="nraft-tabbar__add-btn"
              title="開啟新分頁 / 建立新筆記"
              onClick={onNewTab}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </button>
          </div>
        )}
      </div>

      {/* 桌面／平板文件模式：麵包屑獨立置中對齊下方文件內容區塊 */}
      {isEditorMode && !isMobile.value && renderBreadcrumbNav(true)}

      <div class="nraft-tabbar__right">
        {(() => {
          const getResolvedIsDark = (): boolean => {
            if (appTheme.value === 'dark') return true;
            if (appTheme.value === 'light') return false;
            if (typeof document !== 'undefined') {
              const resolvedAttr = document.documentElement.getAttribute('data-resolved-theme');
              if (resolvedAttr === 'dark') return true;
              if (resolvedAttr === 'light') return false;
            }
            if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
              return window.matchMedia('(prefers-color-scheme: dark)').matches;
            }
            return false;
          };
          const resolvedIsDark = getResolvedIsDark();
          const handleToggleTheme = () => {
            const next = resolvedIsDark ? 'light' : 'dark';
            appTheme.value = next;
            try {
              localStorage.setItem('nraft_theme', next);
            } catch {}
            applyThemeAndAccent(next, appAccentColor.value);
            toastMessage.value = { text: `已切換為${next === 'dark' ? '深色' : '淺色'}主題` };
          };
          const renderThemeIcon = () =>
            resolvedIsDark ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="5" />
                <line x1="12" y1="1" x2="12" y2="3" />
                <line x1="12" y1="21" x2="12" y2="23" />
                <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
                <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
                <line x1="1" y1="12" x2="3" y2="12" />
                <line x1="21" y1="12" x2="23" y2="12" />
                <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
                <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            );

          return isMobile.value ? (
          <Fragment>
            {isEditorMode && !isSharedDocView.value ? (
              <Fragment>
                <button
                  type="button"
                  class="nui-header-icon-circle-btn nraft-tabbar__icon-btn"
                  title="分享與匯出文件"
                  aria-label="分享與匯出文件"
                  data-testid="mobile-editor-share-btn"
                  onClick={() => {
                    if (currentDoc.value) {
                      showShareModal.value = true;
                    } else {
                      showWorkspaceMembersModal.value = true;
                    }
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
                    <polyline points="16 6 12 2 8 6" />
                    <line x1="12" y1="2" x2="12" y2="15" />
                  </svg>
                </button>
                <button
                  type="button"
                  class={`nui-header-icon-circle-btn nraft-tabbar__icon-btn ${showFormatPanel.value && editorRightSidebarMode.value === 'comments' ? 'active' : ''}`}
                  title="開啟評論側邊欄"
                  aria-label="開啟評論側邊欄"
                  data-testid="mobile-editor-comments-btn"
                  onClick={() => {
                    const opening = !(showFormatPanel.value && editorRightSidebarMode.value === 'comments');
                    editorRightSidebarMode.value = 'comments';
                    showFormatPanel.value = opening;
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                  </svg>
                </button>
                <button
                  type="button"
                  class={`nui-header-icon-circle-btn nraft-tabbar__icon-btn nui-right-sidebar-toggle-btn ${showFormatPanel.value && editorRightSidebarMode.value === 'inspector' ? 'active' : ''}`}
                  title={showFormatPanel.value ? '收起右側檢查器面板' : '展開右側檢查器面板'}
                  aria-label={showFormatPanel.value ? '收起右側檢查器面板' : '展開右側檢查器面板'}
                  data-testid="mobile-editor-inspector-btn"
                  onClick={() => {
                    if (currentDocRole.value === 'viewer') {
                      editorRightSidebarMode.value = 'comments';
                      showFormatPanel.value = !showFormatPanel.value;
                    } else if (showFormatPanel.value && editorRightSidebarMode.value === 'comments') {
                      editorRightSidebarMode.value = 'inspector';
                    } else {
                      editorRightSidebarMode.value = 'inspector';
                      showFormatPanel.value = !showFormatPanel.value;
                    }
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <rect x="3" y="3" width="18" height="18" rx="3" ry="3" />
                    <line x1="15" y1="3" x2="15" y2="21" />
                  </svg>
                </button>
              </Fragment>
            ) : (
              <Fragment>
                <button
                  type="button"
                  class="nui-header-icon-circle-btn nraft-tabbar__icon-btn nui-header-theme-toggle"
                  title={`目前為${resolvedIsDark ? '深色' : '淺色'}模式，點擊切換`}
                  aria-label="切換深淺色主題"
                  data-testid="mobile-theme-toggle-btn"
                  data-resolved-theme={resolvedIsDark ? 'dark' : 'light'}
                  onClick={handleToggleTheme}
                >
                  {renderThemeIcon()}
                </button>
                <NotificationBell onSelectDoc={onSelectDoc} />
              </Fragment>
            )}

            {/* 唯一的使用者/工作區設定頭像按鈕（顯示真實名稱縮寫，徹底消除雙重複空白灰球） */}
            <button
              type="button"
              class="nui-mobile-avatar-btn nui-mobile-avatar-btn--right"
              title="工作區設定"
              aria-label="工作區設定"
              data-testid="mobile-home-avatar-btn"
              onClick={() => {
                showWorkspaceSettingsModal.value = true;
              }}
            >
              <div class="nui-mobile-sphere-avatar nui-mobile-sphere-avatar--letter">
                <span>
                  {currentUser.value?.displayName
                    ? currentUser.value.displayName[0].toUpperCase()
                    : currentUser.value?.email
                    ? currentUser.value.email[0].toUpperCase()
                    : 'N'}
                </span>
              </div>
            </button>
          </Fragment>
        ) : (
          <Fragment>
            {/* 編輯器模式保留頭像快捷與分享按鈕；一般瀏覽模式精簡為主題／通知／說明 */}
            {isEditorMode && (
              <Fragment>
                <div
                  class="nui-user-avatar-badge"
                  title={`${currentUser.value?.email || '我的帳號'} (在線)`}
                  style={{
                    backgroundColor: '#10b981',
                    color: '#ffffff',
                    fontWeight: 600,
                  }}
                  onClick={() => {
                    showWorkspaceSettingsModal.value = true;
                  }}
                >
                  <span>
                    {currentUser.value?.displayName
                      ? currentUser.value.displayName[0].toUpperCase()
                      : currentUser.value?.email
                      ? currentUser.value.email[0].toUpperCase()
                      : 'U'}
                  </span>
                </div>

                <button
                  class="nui-header-share-pill-btn"
                  onClick={() => {
                    if (currentDoc.value) {
                      showShareModal.value = true;
                    } else {
                      showWorkspaceMembersModal.value = true;
                    }
                  }}
                  title="分享、發佈與協作"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
                    <polyline points="16 6 12 2 8 6" />
                    <line x1="12" y1="2" x2="12" y2="15" />
                  </svg>
                  <span class="nui-header-share-text">分享</span>
                </button>
              </Fragment>
            )}

            {/* 全域深淺色主題切換按鈕 */}
            <button
              type="button"
              class="nui-header-icon-circle-btn nraft-tabbar__icon-btn nui-header-theme-toggle"
              title={`目前為${resolvedIsDark ? '深色' : '淺色'}模式，點擊切換`}
              data-resolved-theme={resolvedIsDark ? 'dark' : 'light'}
              onClick={handleToggleTheme}
            >
              {renderThemeIcon()}
            </button>

            {/* 站內通知鈴鐺與到期提醒中心 */}
            <NotificationBell onSelectDoc={onSelectDoc} />

            {/* 說明與支援按鈕（對齊目標介面右上角順序：通知旁提供說明圖示） */}
            {!isEditorMode && (
              <button
                class="nui-header-icon-circle-btn nraft-tabbar__icon-btn nui-header-help-btn"
                title="說明與支援"
                onClick={() => {
                  toastMessage.value = { text: '歡迎使用 Nraft.do 知識庫！' };
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
                  <line x1="12" y1="17" x2="12.01" y2="17" />
                </svg>
              </button>
            )}

            {/* 只有具備右側邊欄的編輯頁面才在右邊出現側邊欄切換按鈕 + 顯示下拉選單（1:1 對齊附圖 1：樣式與檢閱器 / 評論） */}
            {isEditorMode && !isSharedDocView.value && (() => {
              const isViewerOnly = currentDocRole.value === 'viewer';
              const isInspectorActive =
                showFormatPanel.value && !isViewerOnly && editorRightSidebarMode.value === 'inspector';
              const isCommentsActive =
                showFormatPanel.value && (isViewerOnly || editorRightSidebarMode.value === 'comments');
              const activeDocCommentsCount = (currentDoc.value?.blocks || []).reduce((sum, blk) => {
                const list = Array.isArray(blk.meta?.comments) ? blk.meta!.comments! : [];
                return sum + list.filter((c) => !c.resolvedAt || c.resolvedAt <= 0).length;
              }, 0);

              return (
                <div
                  ref={rightPanelControlRef}
                  class={`nui-right-sidebar-control ${showRightPanelMenu ? 'is-menu-open' : ''}`}
                >
                  <button
                    type="button"
                    class={`nui-header-icon-circle-btn nraft-tabbar__icon-btn nui-right-sidebar-toggle-btn ${showFormatPanel.value ? 'active' : ''}`}
                    onClick={() => {
                      if (isViewerOnly) {
                        editorRightSidebarMode.value = 'comments';
                      }
                      showFormatPanel.value = !showFormatPanel.value;
                    }}
                    title={
                      isViewerOnly
                        ? showFormatPanel.value
                          ? '收起評論面板'
                          : '展開評論面板'
                        : showFormatPanel.value
                          ? '收起右側面板'
                          : '展開右側面板'
                    }
                    aria-label={
                      isViewerOnly
                        ? showFormatPanel.value
                          ? '收起評論面板'
                          : '展開評論面板'
                        : showFormatPanel.value
                          ? '收起右側面板'
                          : '展開右側面板'
                    }
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                      <rect x="3" y="3" width="18" height="18" rx="3" ry="3" />
                      <line x1="15" y1="3" x2="15" y2="21" />
                    </svg>
                  </button>

                  <button
                    type="button"
                    class={`nui-right-sidebar-menu-btn ${showRightPanelMenu ? 'is-active' : ''}`}
                    data-testid="right-sidebar-mode-menu-btn"
                    title="切換右側邊欄顯示內容"
                    aria-label="切換右側邊欄顯示內容"
                    aria-haspopup="menu"
                    aria-expanded={showRightPanelMenu}
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowRightPanelMenu((prev) => !prev);
                    }}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <polyline points="6 9 12 15 18 9" />
                    </svg>
                  </button>

                  {showRightPanelMenu && (
                    <div
                      class="nui-right-sidebar-mode-menu"
                      role="menu"
                      data-testid="right-sidebar-mode-menu"
                    >
                      <div class="nui-right-sidebar-mode-menu__label">顯示</div>

                      {!isViewerOnly && (
                        <button
                          type="button"
                          role="menuitemradio"
                          aria-checked={isInspectorActive}
                          class={`nui-right-sidebar-mode-menu__item ${isInspectorActive ? 'is-selected' : ''}`}
                          data-testid="right-sidebar-option-inspector"
                          onClick={() => {
                            editorRightSidebarMode.value = 'inspector';
                            showFormatPanel.value = true;
                            setShowRightPanelMenu(false);
                          }}
                        >
                          <span class="nui-right-sidebar-mode-menu__icon" aria-hidden="true">
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                              <path d="M18.37 2.63 14 7l-1.59-1.59a2 2 0 0 0-2.82 0L8 7l9 9 1.59-1.59a2 2 0 0 0 0-2.82L17 10l4.37-4.37a2.12 2.12 0 1 0-3-3Z" />
                              <path d="M9 8c-2 3-4 3.5-7 4l8 10c2-1 6-5 6-7" />
                            </svg>
                          </span>
                          <span class="nui-right-sidebar-mode-menu__text">樣式與檢閱器</span>
                          {isInspectorActive && (
                            <svg class="nui-right-sidebar-mode-menu__check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <polyline points="20 6 9 17 4 12" />
                            </svg>
                          )}
                        </button>
                      )}

                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={isCommentsActive}
                        class={`nui-right-sidebar-mode-menu__item ${isCommentsActive ? 'is-selected' : ''}`}
                        data-testid="right-sidebar-option-comments"
                        onClick={() => {
                          editorRightSidebarMode.value = 'comments';
                          showFormatPanel.value = true;
                          setShowRightPanelMenu(false);
                        }}
                      >
                        <span class="nui-right-sidebar-mode-menu__icon" aria-hidden="true">
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                            <line x1="8" y1="9" x2="16" y2="9" />
                            <line x1="8" y1="13" x2="13" y2="13" />
                          </svg>
                        </span>
                        <span class="nui-right-sidebar-mode-menu__text">評論</span>
                        {activeDocCommentsCount > 0 && !isCommentsActive && (
                          <span class="nui-right-sidebar-mode-menu__count">{activeDocCommentsCount}</span>
                        )}
                        {isCommentsActive && (
                          <svg class="nui-right-sidebar-mode-menu__check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              );
            })()}
          </Fragment>
        );
        })()}
      </div>
    </div>
  );
}
