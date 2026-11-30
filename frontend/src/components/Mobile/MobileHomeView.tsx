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

  // 渲染資料夾專屬圖示 (100% 像素級還原圖 1)
  const renderFolderIcon = (name: string) => {
    const n = name.toLowerCase();
    if (n.includes('gaszoos') || n.includes('安全') || n.includes('shield')) {
      return (
        <span class="nui-mobile-folder-icon nui-mobile-folder-icon--shield">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#9ca3af" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
            <polyline points="9 12 11 14 15 10" />
          </svg>
        </span>
      );
    }
    if (n.includes('104') || n.includes('speed') || n.includes('計時')) {
      return (
        <span class="nui-mobile-folder-icon nui-mobile-folder-icon--timer">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="10" />
            <polyline points="12 6 12 12 16 14" />
          </svg>
        </span>
      );
    }
    if (n.includes('tripbaa') || n.includes('ai') || n.includes('智能')) {
      return (
        <span class="nui-mobile-folder-icon nui-mobile-folder-icon--ai">
          <span style={{ fontSize: '13px', fontWeight: 800, color: '#38bdf8', letterSpacing: '-0.5px' }}>Ai</span>
        </span>
      );
    }
    if (n.includes('未分類') || n.includes('inbox') || n.includes('box')) {
      return (
        <span class="nui-mobile-folder-icon nui-mobile-folder-icon--inbox">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
            <path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
          </svg>
        </span>
      );
    }
    if (n.includes('捷徑') || n.includes('產品') || n.includes('tag')) {
      return (
        <span class="nui-mobile-folder-icon nui-mobile-folder-icon--tag">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="#ef4444" stroke="#ef4444" stroke-width="2">
            <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
          </svg>
        </span>
      );
    }
    // 預設資料夾 (經典黃色)
    return (
      <span class="nui-mobile-folder-icon nui-mobile-folder-icon--default">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#eab308" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
        </svg>
      </span>
    );
  };

  return (
    <div class="nui-mobile-home-container" data-testid="nui-mobile-home">
      {/* 1. 頁面大標題「首頁」 (對標圖 1) */}
      <div class="nui-mobile-home-header">
        <h1 class="nui-mobile-home-title">首頁</h1>
      </div>

      {/* 2. 主要導航清單項目 (所有文件、與我共享) */}
      <div class="nui-mobile-nav-group">
        {/* 所有文件 */}
        <div
          class="nui-mobile-nav-item"
          data-testid="mobile-nav-all-docs"
          onClick={onOpenAllDocs}
        >
          <div class="nav-item-left">
            <span class="nav-item-icon">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
              </svg>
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
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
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
                class="section-icon-btn"
                title="檢視所有文件"
                aria-label="檢視所有文件"
                onClick={onOpenAllDocs}
                style={{ fontSize: '12px', fontWeight: 600 }}
              >
                全部 ›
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
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                  </svg>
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
              ···
            </button>
            <button
              type="button"
              class={`section-toggle-btn ${starredExpanded ? 'expanded' : ''}`}
              title={starredExpanded ? '收合收藏' : '展開收藏'}
              aria-label={starredExpanded ? '收合收藏' : '展開收藏'}
              onClick={() => setStarredExpanded(!starredExpanded)}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="9 18 15 12 9 6" />
              </svg>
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
                    <span class="list-item-icon">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="#f59e0b" stroke="#f59e0b" stroke-width="1.5">
                        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                      </svg>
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

      {/* 4. 分組區塊：資料夾 (100% 像素級還原圖 1) */}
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
              ···
            </button>
            <button
              type="button"
              class={`section-toggle-btn ${foldersExpanded ? 'expanded' : ''}`}
              title={foldersExpanded ? '收合資料夾' : '展開資料夾'}
              aria-label={foldersExpanded ? '收合資料夾' : '展開資料夾'}
              onClick={() => setFoldersExpanded(!foldersExpanded)}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="6 9 12 15 18 9" />
              </svg>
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
                const hasCustomAppearance =
                  (folder.icon && folder.icon.trim() && folder.icon !== 'folder') || Boolean(folder.color);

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
                      {hasCustomAppearance ? (
                        <span class="nui-mobile-folder-icon">
                          <FolderIcon icon={folder.icon} color={folder.color} size={18} />
                        </span>
                      ) : (
                        renderFolderIcon(folder.name)
                      )}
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
                          ···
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
