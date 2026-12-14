import { h } from 'preact';
import { useState, useMemo, useEffect, useRef } from 'preact/hooks';
import { DocSummary, Folder } from '../../types';
import {
  contextMenuState,
  editingFolderId,
  starredDocsMap,
  syncStarredDocsFromStorage,
  toastMessage,
} from '../../state/ui';
import { knownSubDocIds, sharedDocsCache, applyLocalFolderUpdate } from '../../state/docs';
import { currentWorkspaceId } from '../../state/auth';
import { ApiService } from '../../services/api';
import { getActiveTopLevelDocs } from '../../utils/docFilter';
import { FolderIcon } from '../Common/FolderIcon';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FileTextIcon,
  MoreHorizontalIcon,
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
  onOpenShared,
  onNewDoc,
  onRenameFolder,
}: MobileHomeViewProps) {
  const [starredExpanded, setStarredExpanded] = useState<boolean>(true);
  const [foldersExpanded, setFoldersExpanded] = useState<boolean>(true);
  const [renameDraft, setRenameDraft] = useState<string>('');
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const isComposingRef = useRef<boolean>(false);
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

      {/* 4. 分組區塊：資料夾 */}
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

      {/* 底部預留足夠空間給懸浮 Dock，防止內容被遮擋 */}
      <div class="nui-mobile-bottom-spacer" />
    </div>
  );
}
