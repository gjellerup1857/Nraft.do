import { h } from 'preact';
import { useState, useMemo, useEffect, useRef } from 'preact/hooks';
import { DocSummary, Folder, PluginCatalogItem } from '../../types';
import {
  activeFolderId,
  activePluginId,
  activeTabId,
  activeTag,
  activeView,
  addWorkspaceTag,
  AppTab,
  contextMenuState,
  customWorkspaceTags,
  editingFolderId,
  mobileExplorerView,
  openTabs,
  settingsTargetMenu,
  showWorkspaceSettingsModal,
  starredDocsMap,
  syncStarredDocsFromStorage,
  toastMessage,
} from '../../state/ui';
import {
  customPlugins,
  getActiveSidebarPlugins,
  installedPlugins,
} from '../../state/plugins';
import { knownSubDocIds, sharedDocsCache, applyLocalFolderUpdate } from '../../state/docs';
import { currentWorkspaceId } from '../../state/auth';
import { ApiService } from '../../services/api';
import { getActiveTopLevelDocs } from '../../utils/docFilter';
import { collectWorkspaceTags, normalizeInlineTag } from '../../utils/inlineTags';
import { playUISound } from '../../utils/soundHaptics';
import { FolderIcon } from '../Common/FolderIcon';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  FileTextIcon,
  LineIcon,
  MoreHorizontalIcon,
  PlusIcon,
  SearchIcon,
  StarIcon,
  UsersIcon,
} from '../Common/LineIcons';

interface MobileHomeViewProps {
  folders: Folder[];
  docMeta: Record<string, DocSummary>;
  sharedCount?: number;
  onSelectDoc: (id: string) => void;
  onOpenAllDocs: () => void;
  onSelectFolder: (folderId: string) => void;
  onSelectTag?: (tag: string) => void;
  onOpenPluginApp?: (pluginId: string, pluginName?: string) => void;
  onOpenShared: () => void;
  onNewDoc: (folderId?: string) => void;
  onRenameFolder?: (folderId: string, nextName: string) => Promise<void> | void;
}

export function MobileHomeView({
  folders,
  docMeta,
  sharedCount = 0,
  onSelectDoc,
  onOpenAllDocs,
  onSelectFolder,
  onSelectTag,
  onOpenPluginApp,
  onOpenShared,
  onNewDoc,
  onRenameFolder,
}: MobileHomeViewProps) {
  const [starredExpanded, setStarredExpanded] = useState<boolean>(true);
  const [pluginsExpanded, setPluginsExpanded] = useState<boolean>(true);
  const [foldersExpanded, setFoldersExpanded] = useState<boolean>(true);
  const [tagsExpanded, setTagsExpanded] = useState<boolean>(true);
  const [showTagSearch, setShowTagSearch] = useState<boolean>(false);
  const [tagSearchQuery, setTagSearchQuery] = useState<string>('');
  const [renameDraft, setRenameDraft] = useState<string>('');
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const tagSearchInputRef = useRef<HTMLInputElement | null>(null);
  const isComposingRef = useRef<boolean>(false);
  const isTagComposingRef = useRef<boolean>(false);
  const cancelRenameRef = useRef<boolean>(false);
  const committedRenameRef = useRef<boolean>(false);

  const activeEditingFolderId = editingFolderId.value;
  useEffect(() => {
    if (!activeEditingFolderId) return;
    const target = folders.find((f) => f.id === activeEditingFolderId);
    if (!target) return;
    cancelRenameRef.current = false;
    committedRenameRef.current = false;
    isComposingRef.current = false;
    setRenameDraft(target.name || '');
    setFoldersExpanded(true);
    const timer = setTimeout(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }, 0);
    return () => clearTimeout(timer);
  }, [activeEditingFolderId]);

  const commitMobileFolderRename = async (folder: Folder) => {
    if (cancelRenameRef.current || committedRenameRef.current) return;
    committedRenameRef.current = true;
    const trimmed = renameDraft.trim();
    editingFolderId.value = null;
    if (!trimmed || trimmed === folder.name) return;
    if (onRenameFolder) {
      await onRenameFolder(folder.id, trimmed);
      return;
    }
    const wsId = currentWorkspaceId.value;
    if (wsId) {
      try {
        const updated = await ApiService.updateFolder(wsId, folder.id, { name: trimmed });
        applyLocalFolderUpdate(updated || { ...folder, name: trimmed }, wsId);
      } catch (err: any) {
        toastMessage.value = { text: `重新命名失敗：${err?.message || '請稍後再試'}` };
      }
    } else {
      applyLocalFolderUpdate({ ...folder, name: trimmed }, '');
    }
  };

  const openMobileFolderMenu = (e: Event, folder: Folder) => {
    e.preventDefault();
    e.stopPropagation();
    const isRoot = folder.id === 'folder-root';
    const rect = (e.currentTarget as HTMLElement | null)?.getBoundingClientRect?.();
    const x = (e as MouseEvent).clientX || rect?.left || 16;
    const y = (e as MouseEvent).clientY || rect?.bottom || 200;
    contextMenuState.value = {
      visible: true,
      x,
      y,
      type: 'folder',
      targetId: folder.id,
      title: folder.name,
      isRootFolder: isRoot,
      icon: folder.icon,
      color: folder.color,
      parentId: folder.parentId,
    };
  };

  const knownSubs = knownSubDocIds.value;
  const cachedMap = sharedDocsCache.value;
  const docsList = useMemo(() => {
    return getActiveTopLevelDocs(docMeta, {
      referencedSubDocIds: knownSubs,
      cachedDocs: cachedMap,
    });
  }, [docMeta, knownSubs, cachedMap]);

  // 計算每個資料夾包含的文件數量
  const folderCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const d of docsList) {
      const fId = d.folderId || 'folder-root';
      counts[fId] = (counts[fId] || 0) + 1;
    }
    return counts;
  }, [docsList]);

  // 同步并取得收藏文件
  useEffect(() => {
    syncStarredDocsFromStorage();
  }, []);

  const currentStarredMap = starredDocsMap.value;
  const starredDocs = useMemo(() => {
    return docsList.filter((d) => !!currentStarredMap[d.id]);
  }, [docsList, currentStarredMap]);

  const recentDocs = useMemo(() => {
    return [...docsList]
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, 4);
  }, [docsList]);

  // 訂閱目前工作區真實已啟用插件清單（零靜態 import 插件本體，停用即卸載零殘留）
  void installedPlugins.value;
  void customPlugins.value;
  const activePlugins = getActiveSidebarPlugins();

  // 動態聚合 customWorkspaceTags 與活躍頂層文件之標籤與引用數
  const currentCustomTags = customWorkspaceTags.value;
  const workspaceTags = useMemo(
    () => collectWorkspaceTags(currentCustomTags, docsList),
    [currentCustomTags, docsList]
  );

  const normalizedTagQuery = normalizeInlineTag(tagSearchQuery);
  const filteredWorkspaceTags = useMemo(() => {
    if (!showTagSearch || !normalizedTagQuery) return workspaceTags;
    const q = normalizedTagQuery.toLowerCase();
    return workspaceTags.filter((item) => item.tag.toLowerCase().includes(q));
  }, [workspaceTags, showTagSearch, normalizedTagQuery]);

  const hasExactTagMatch = useMemo(() => {
    if (!normalizedTagQuery) return false;
    const lower = normalizedTagQuery.toLowerCase();
    return workspaceTags.some((item) => item.tag.toLowerCase() === lower);
  }, [workspaceTags, normalizedTagQuery]);

  useEffect(() => {
    if (!showTagSearch) return;
    isTagComposingRef.current = false;
    const timer = setTimeout(() => {
      tagSearchInputRef.current?.focus();
    }, 0);
    return () => clearTimeout(timer);
  }, [showTagSearch]);

  // 開啟「工作區設定 ＞ 整合與插件市場」（與 Sidebar.tsx 一致使用 'integrations'）
  const handleOpenPluginsMarketplace = () => {
    settingsTargetMenu.value = 'integrations';
    showWorkspaceSettingsModal.value = true;
    playUISound('click');
  };

  // 點擊手機首頁插件項：應用型開啟獨立插件工作台，工具型比照 Sidebar.tsx 開啟插件市場設定
  const handleClickPlugin = (plugin: PluginCatalogItem) => {
    if (plugin.surfaceKind === 'workspace_app') {
      playUISound('click');
      if (onOpenPluginApp) {
        onOpenPluginApp(plugin.id, plugin.name);
      } else {
        const tabId = `tab-plugin-${plugin.id}`;
        const existing = openTabs.value.find(
          (t) => t.id === tabId || (t.type === 'plugin' && t.pluginId === plugin.id)
        );
        if (existing) {
          activeTabId.value = existing.id;
        } else {
          const newTab: AppTab = {
            id: tabId,
            title: plugin.name,
            type: 'plugin',
            pluginId: plugin.id,
            closable: true,
          };
          openTabs.value = [...openTabs.value, newTab];
          activeTabId.value = newTab.id;
        }
        activePluginId.value = plugin.id;
        activeView.value = 'plugin';
      }
      return;
    }
    handleOpenPluginsMarketplace();
  };

  const openTagSearch = () => {
    setTagsExpanded(true);
    setShowTagSearch(true);
  };

  const handleToggleTagSearch = () => {
    if (!tagsExpanded) {
      setTagsExpanded(true);
      setShowTagSearch(true);
      return;
    }
    setShowTagSearch((prev) => {
      const next = !prev;
      if (!next) setTagSearchQuery('');
      return next;
    });
  };

  const handleSelectWorkspaceTag = (rawTag: string) => {
    const cleaned = normalizeInlineTag(rawTag);
    if (!cleaned) return;
    setTagSearchQuery('');
    setShowTagSearch(false);
    playUISound('click');
    if (onSelectTag) {
      onSelectTag(cleaned);
      return;
    }
    activeTag.value = cleaned;
    activeFolderId.value = `tag:${cleaned}`;
    activeView.value = 'explorer';
    mobileExplorerView.value = 'folder';
    onSelectFolder(`tag:${cleaned}`);
  };

  const handleCreateOrSelectTag = (rawQuery: string) => {
    const cleaned = normalizeInlineTag(rawQuery);
    if (!cleaned) return;
    const existing = workspaceTags.find(
      (item) => item.tag.toLowerCase() === cleaned.toLowerCase()
    );
    if (existing) {
      // 嚴禁把既有內文 #標籤寫入 customWorkspaceTags，直接跳轉篩選
      handleSelectWorkspaceTag(existing.tag);
      return;
    }
    addWorkspaceTag(cleaned);
    handleSelectWorkspaceTag(cleaned);
  };

  return (
    <div class="nui-mobile-home-container" data-testid="nui-mobile-home">
      {/* 1. 頁面大標題「首頁」 */}
      <div class="nui-mobile-home-header">
        <h1 class="nui-mobile-home-title">首頁</h1>
      </div>

      {/* 2. 主要導航清單項目（嚴格維持 2 項：所有文件、與我共享） */}
      <div class="nui-mobile-nav-group">
        {/* 所有文件 */}
        <div
          class="nui-mobile-nav-item"
          data-testid="mobile-nav-all-docs"
          onClick={onOpenAllDocs}
        >
          <div class="nav-item-left">
            <span class="nav-item-icon">
              <FileTextIcon size={20} />
            </span>
            <span class="nav-item-label">所有文件</span>
          </div>
        </div>

        {/* 與我共享 */}
        <div
          class="nui-mobile-nav-item"
          data-testid="mobile-nav-shared-docs"
          onClick={onOpenShared}
        >
          <div class="nav-item-left">
            <span class="nav-item-icon">
              <UsersIcon size={20} />
            </span>
            <span class="nav-item-label">與我共享</span>
          </div>
          <span class="nav-item-badge">{sharedCount}</span>
        </div>
      </div>

      {/* 2.5 最近開啟的文件 (Recent Quick Access Strip) */}
      {recentDocs.length > 0 && (
        <div class="nui-mobile-section nui-mobile-recent-section">
          <div class="nui-mobile-section-header">
            <span class="section-title">最近編輯</span>
            <div class="section-actions">
              <button
                type="button"
                class="section-icon-btn section-icon-btn--text"
                title="檢視所有文件"
                aria-label="檢視所有文件"
                onClick={onOpenAllDocs}
              >
                <span>全部</span>
                <ChevronRightIcon size={13} />
              </button>
            </div>
          </div>
          <div class="nui-mobile-recent-strip">
            {recentDocs.map((doc) => (
              <div
                key={`recent-${doc.id}`}
                class="nui-mobile-recent-card"
                onClick={() => onSelectDoc(doc.id)}
              >
                <div class="recent-card-icon">
                  <FileTextIcon size={15} />
                </div>
                <div class="recent-card-title">{doc.title || '未命名頁面'}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 3. 分組區塊：收藏 */}
      <div class="nui-mobile-section">
        <div class="nui-mobile-section-header">
          <span class="section-title">收藏</span>
          <div class="section-actions">
            <button
              type="button"
              class="section-icon-btn"
              title="切換收藏顯示"
              aria-label="收藏更多選項"
              onClick={() => setStarredExpanded(!starredExpanded)}
            >
              <MoreHorizontalIcon size={16} />
            </button>
            <button
              type="button"
              class={`section-toggle-btn ${starredExpanded ? 'expanded' : ''}`}
              title={starredExpanded ? '收合收藏' : '展開收藏'}
              aria-label={starredExpanded ? '收合收藏' : '展開收藏'}
              onClick={() => setStarredExpanded(!starredExpanded)}
            >
              <ChevronDownIcon size={14} />
            </button>
          </div>
        </div>

        {starredExpanded && (
          <div class="nui-mobile-starred-list">
            {starredDocs.length > 0 ? (
              starredDocs.map((doc) => (
                <div
                  key={doc.id}
                  class="nui-mobile-list-item"
                  onClick={() => onSelectDoc(doc.id)}
                >
                  <div class="list-item-left">
                    <span class="list-item-icon list-item-icon--star">
                      <StarIcon size={16} />
                    </span>
                    <span class="list-item-title">{doc.title || '未命名頁面'}</span>
                  </div>
                </div>
              ))
            ) : (
              <div class="nui-mobile-empty-hint">收藏文件以便快速存取</div>
            )}
          </div>
        )}
      </div>

      {/* 4. 分組區塊：插件 */}
      <div
        class="nui-mobile-section nui-mobile-plugins-section"
        data-testid="mobile-plugins-section"
      >
        <div class="nui-mobile-section-header">
          <div class="section-title-group">
            <span class="section-title">插件</span>
            {activePlugins.length > 0 && (
              <span class="section-count-badge" data-testid="mobile-plugins-count">
                {activePlugins.length}
              </span>
            )}
          </div>
          <div class="section-actions">
            <button
              type="button"
              class="section-icon-btn section-icon-btn--text"
              data-testid="mobile-plugins-manage-btn"
              title="開啟整合與插件市場"
              aria-label="開啟整合與插件市場"
              onClick={handleOpenPluginsMarketplace}
            >
              <span>插件市場</span>
            </button>
            <button
              type="button"
              class={`section-toggle-btn ${pluginsExpanded ? 'expanded' : ''}`}
              data-testid="mobile-plugins-toggle"
              aria-expanded={pluginsExpanded}
              title={pluginsExpanded ? '收合插件' : '展開插件'}
              aria-label={pluginsExpanded ? '收合插件' : '展開插件'}
              onClick={() => setPluginsExpanded((prev) => !prev)}
            >
              <ChevronDownIcon size={14} />
            </button>
          </div>
        </div>

        {pluginsExpanded && (
          activePlugins.length > 0 ? (
            <div class="nui-mobile-plugins-list" data-testid="mobile-plugins-list">
              {activePlugins.map((plugin) => {
                const isActiveWorkspaceApp =
                  plugin.surfaceKind === 'workspace_app' &&
                  activeView.value === 'plugin' &&
                  activePluginId.value === plugin.id;
                return (
                  <button
                    key={plugin.id}
                    type="button"
                    class={`nui-mobile-plugin-item ${isActiveWorkspaceApp ? 'is-active' : ''}`}
                    data-testid={`mobile-plugin-item-${plugin.id}`}
                    data-plugin-id={plugin.id}
                    onClick={() => handleClickPlugin(plugin)}
                    title={
                      plugin.mountLocationHint
                        ? `${plugin.name}（${plugin.mountLocationHint}）`
                        : plugin.name
                    }
                  >
                    <div class="plugin-item-left">
                      <span class="plugin-item-icon" aria-hidden="true">
                        <LineIcon value={plugin.icon} size={16} />
                      </span>
                      <span class="plugin-item-name">{plugin.name}</span>
                    </div>
                    <div class="plugin-item-right">
                      {plugin.isCustom && (
                        <span class="plugin-item-badge">自訂</span>
                      )}
                      {plugin.surfaceKind === 'workspace_app' && (
                        <span class="plugin-item-chevron" aria-hidden="true">
                          <ChevronRightIcon size={14} />
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div class="nui-mobile-plugins-empty" data-testid="mobile-plugins-empty">
              <span class="nui-mobile-empty-hint">尚未啟用插件</span>
              <button
                type="button"
                class="nui-mobile-plugins-empty-btn"
                data-testid="mobile-plugins-empty-marketplace-btn"
                onClick={handleOpenPluginsMarketplace}
              >
                開啟插件市場
              </button>
            </div>
          )
        )}
      </div>

      {/* 5. 分組區塊：資料夾 */}
      <div class="nui-mobile-section">
        <div class="nui-mobile-section-header">
          <span class="section-title">資料夾</span>
          <div class="section-actions">
            <button
              type="button"
              class="section-icon-btn"
              title="在目前空間新增文件"
              aria-label="資料夾更多選項"
              onClick={() => onNewDoc()}
            >
              <MoreHorizontalIcon size={16} />
            </button>
            <button
              type="button"
              class={`section-toggle-btn ${foldersExpanded ? 'expanded' : ''}`}
              title={foldersExpanded ? '收合資料夾' : '展開資料夾'}
              aria-label={foldersExpanded ? '收合資料夾' : '展開資料夾'}
              onClick={() => setFoldersExpanded(!foldersExpanded)}
            >
              <ChevronDownIcon size={14} />
            </button>
          </div>
        </div>

        {foldersExpanded && (
          <div class="nui-mobile-folder-list">
            {folders
              .filter((folder) => !folder.deletedAt || folder.deletedAt === 0)
              .map((folder) => {
                const count = folderCounts[folder.id] || 0;
                const isRoot = folder.id === 'folder-root';
                const isRenaming = !isRoot && editingFolderId.value === folder.id;

                return (
                  <div
                    key={folder.id}
                    class="nui-mobile-folder-item"
                    data-testid={`mobile-folder-${folder.id}`}
                    onClick={() => {
                      if (!isRenaming) onSelectFolder(folder.id);
                    }}
                    onContextMenu={(e) => openMobileFolderMenu(e, folder)}
                  >
                    <div class="folder-item-left" style={{ minWidth: 0, flex: 1 }}>
                      <span class="nui-mobile-folder-icon">
                        <FolderIcon icon={folder.icon} color={folder.color} size={18} />
                      </span>
                      {isRenaming ? (
                        <input
                          ref={renameInputRef}
                          type="text"
                          class="nraft-sidebar__folder-rename-input"
                          data-testid={`mobile-folder-rename-input-${folder.id}`}
                          value={renameDraft}
                          onClick={(e) => e.stopPropagation()}
                          onCompositionStart={() => {
                            isComposingRef.current = true;
                          }}
                          onCompositionEnd={() => {
                            isComposingRef.current = false;
                          }}
                          onInput={(e) => setRenameDraft((e.target as HTMLInputElement).value)}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === 'Enter') {
                              if (isComposingRef.current || (e as any).isComposing || e.keyCode === 229) return;
                              e.preventDefault();
                              void commitMobileFolderRename(folder);
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              cancelRenameRef.current = true;
                              editingFolderId.value = null;
                            }
                          }}
                          onBlur={() => {
                            void commitMobileFolderRename(folder);
                          }}
                          autoFocus
                        />
                      ) : (
                        <span class="folder-item-name">{folder.name}</span>
                      )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                      <span class="folder-item-count">{count}</span>
                      {!isRenaming && (
                        <button
                          type="button"
                          class="nui-mobile-folder-more-btn"
                          data-testid={`mobile-folder-more-${folder.id}`}
                          title="資料夾操作選單"
                          aria-label={`${folder.name} 更多操作`}
                          onClick={(e) => openMobileFolderMenu(e, folder)}
                        >
                          <MoreHorizontalIcon size={16} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
          </div>
        )}
      </div>

      {/* 6. 分組區塊：標籤 */}
      <div
        class="nui-mobile-section nui-mobile-tags-section"
        data-testid="mobile-tags-section"
      >
        <div class="nui-mobile-section-header">
          <div class="section-title-group">
            <span class="section-title">標籤</span>
            {workspaceTags.length > 0 && (
              <span class="section-count-badge" data-testid="mobile-tags-count">
                {workspaceTags.length}
              </span>
            )}
          </div>
          <div class="section-actions">
            <button
              type="button"
              class={`section-icon-btn ${showTagSearch ? 'is-active' : ''}`}
              data-testid="mobile-tags-add-btn"
              title="搜尋或新增標籤"
              aria-label="搜尋或新增標籤"
              aria-expanded={showTagSearch}
              onClick={handleToggleTagSearch}
            >
              <PlusIcon size={16} />
            </button>
            <button
              type="button"
              class={`section-toggle-btn ${tagsExpanded ? 'expanded' : ''}`}
              data-testid="mobile-tags-toggle"
              aria-expanded={tagsExpanded}
              title={tagsExpanded ? '收合標籤' : '展開標籤'}
              aria-label={tagsExpanded ? '收合標籤' : '展開標籤'}
              onClick={() => setTagsExpanded((prev) => !prev)}
            >
              <ChevronDownIcon size={14} />
            </button>
          </div>
        </div>

        {tagsExpanded && (
          <div class="nui-mobile-tags-body">
            {showTagSearch && (
              <div class="nui-mobile-tag-search-panel" data-testid="mobile-tag-search-panel">
                <div class="nui-mobile-tag-search-box">
                  <span class="tag-search-icon" aria-hidden="true">
                    <SearchIcon size={15} />
                  </span>
                  <input
                    ref={tagSearchInputRef}
                    type="text"
                    class="nui-mobile-tag-search-input"
                    data-testid="mobile-tag-search-input"
                    placeholder="搜尋或建立標籤..."
                    aria-label="搜尋或建立標籤"
                    value={tagSearchQuery}
                    onCompositionStart={() => {
                      isTagComposingRef.current = true;
                    }}
                    onCompositionEnd={() => {
                      isTagComposingRef.current = false;
                    }}
                    onInput={(e) => setTagSearchQuery((e.target as HTMLInputElement).value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        if (isTagComposingRef.current || (e as any).isComposing || e.keyCode === 229) {
                          return;
                        }
                        e.preventDefault();
                        handleCreateOrSelectTag(tagSearchQuery);
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        setShowTagSearch(false);
                        setTagSearchQuery('');
                      }
                    }}
                  />
                  {tagSearchQuery && (
                    <button
                      type="button"
                      class="nui-mobile-tag-search-clear"
                      title="清除搜尋"
                      aria-label="清除搜尋"
                      onClick={() => {
                        setTagSearchQuery('');
                        tagSearchInputRef.current?.focus();
                      }}
                    >
                      <CloseIcon size={14} />
                    </button>
                  )}
                </div>

                {normalizedTagQuery && !hasExactTagMatch && (
                  <button
                    type="button"
                    class="nui-mobile-tag-create-btn"
                    data-testid="mobile-tag-create-btn"
                    onClick={() => handleCreateOrSelectTag(normalizedTagQuery)}
                  >
                    <PlusIcon size={14} />
                    <span>建立 #{normalizedTagQuery}</span>
                  </button>
                )}
              </div>
            )}

            {filteredWorkspaceTags.length > 0 ? (
              <div class="nui-mobile-tags-list" data-testid="mobile-tags-list">
                {filteredWorkspaceTags.map((entry) => {
                  const isTagActive =
                    activeView.value === 'explorer' &&
                    (activeFolderId.value === `tag:${entry.tag}` || activeTag.value === entry.tag);
                  return (
                    <button
                      key={entry.tag}
                      type="button"
                      class={`nui-mobile-tag-item ${isTagActive ? 'is-active' : ''}`}
                      data-testid={`mobile-tag-item-${entry.tag}`}
                      onClick={() => handleSelectWorkspaceTag(entry.tag)}
                      title={`檢視所有套用 #${entry.tag} 標籤的文件`}
                    >
                      <div class="tag-item-left">
                        <span class="tag-hash-icon" aria-hidden="true">#</span>
                        <span class="tag-item-name">{entry.tag}</span>
                      </div>
                      {entry.count > 0 && (
                        <span class="tag-item-count">{entry.count}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : !normalizedTagQuery ? (
              <button
                type="button"
                class="nui-mobile-empty-hint nui-mobile-empty-hint--clickable"
                data-testid="mobile-tags-empty-hint"
                onClick={openTagSearch}
              >
                訂選或新增標籤以便快速存取
              </button>
            ) : null}
          </div>
        )}
      </div>

      {/* 底部預留足夠空間給懸浮 Dock，防止內容被遮擋 */}
      <div class="nui-mobile-bottom-spacer" />
    </div>
  );
}
