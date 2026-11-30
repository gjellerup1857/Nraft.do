import { h, Fragment } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { contextMenuState, ContextMenuState, starredDocsMap } from '../../state/ui';
import { Folder } from '../../types';
import { FOLDER_COLOR_PRESETS, FOLDER_ICON_PRESETS, collectDescendantFolderIds } from '../../utils/folderUtils';
import { FolderIcon } from './FolderIcon';

interface ContextMenuProps {
  state: ContextMenuState | null;
  folders: Folder[];
  onOpenInNewTab: (state: ContextMenuState) => void;
  onCopyLink: (state: ContextMenuState) => void;
  onToggleFavorite?: (state: ContextMenuState) => void;
  onDuplicate?: (state: ContextMenuState) => void;
  onMoveToFolder: (docId: string, folderId: string) => void;
  onOpenMoveModal?: (state: ContextMenuState) => void;
  onDelete: (state: ContextMenuState) => void;
  // 資料夾專屬右鍵操作（皆為可選，保持舊有呼叫端與測試相容）
  onOpenFolderInNewTab?: (state: ContextMenuState) => void;
  onNewDocInFolder?: (folderId: string) => void;
  onNewSubfolder?: (parentFolderId: string) => void;
  onRenameFolder?: (state: ContextMenuState) => void;
  onOpenMoveFolderModal?: (state: ContextMenuState) => void;
  onUpdateFolderAppearance?: (folderId: string, patch: { icon?: string; color?: string }) => void;
  onToggleFolderTreeExpand?: (folderId: string, expand: boolean) => void;
  onPublishFolder?: (state: ContextMenuState) => void;
  onExportFolder?: (state: ContextMenuState) => void;
}

export function ContextMenu({
  state,
  folders,
  onOpenInNewTab,
  onCopyLink,
  onToggleFavorite,
  onDuplicate,
  onMoveToFolder,
  onOpenMoveModal,
  onDelete,
  onOpenFolderInNewTab,
  onNewDocInFolder,
  onNewSubfolder,
  onRenameFolder,
  onOpenMoveFolderModal,
  onUpdateFolderAppearance,
  onToggleFolderTreeExpand,
  onPublishFolder,
  onExportFolder,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [panelMode, setPanelMode] = useState<'main' | 'appearance'>('main');
  const [measuredPos, setMeasuredPos] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    setPanelMode('main');
    setMeasuredPos(null);
  }, [state?.targetId, state?.type, state?.x, state?.y]);

  useEffect(() => {
    if (!state) return;

    const handleOutsideClick = (e: Event) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        contextMenuState.value = null;
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (panelMode === 'appearance') {
          setPanelMode('main');
        } else {
          contextMenuState.value = null;
        }
      }
    };

    // 延遲註冊避免觸發點擊時立即被關閉
    const timer = setTimeout(() => {
      window.addEventListener('click', handleOutsideClick);
      window.addEventListener('keydown', handleKeyDown);
      window.addEventListener('scroll', handleOutsideClick, true);
    }, 50);

    return () => {
      clearTimeout(timer);
      window.removeEventListener('click', handleOutsideClick);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleOutsideClick, true);
    };
  }, [state, panelMode]);

  // 實際掛載後以真實 DOM 尺寸再次修正邊界碰撞（防止新增選單項後超出視窗）
  useEffect(() => {
    if (!state || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    let nextX = state.x;
    let nextY = state.y;
    if (nextX + rect.width > window.innerWidth - 12) {
      nextX = window.innerWidth - rect.width - 12;
    }
    if (nextY + rect.height > window.innerHeight - 12) {
      nextY = window.innerHeight - rect.height - 12;
    }
    nextX = Math.max(12, nextX);
    nextY = Math.max(12, nextY);
    setMeasuredPos({ x: nextX, y: nextY });
  }, [state, panelMode]);

  if (!state) return null;

  const isDoc = state.type === 'doc';
  const isFolder = state.type === 'folder';
  const isRootFolder = isFolder && (state.isRootFolder || state.targetId === 'folder-root');

  const activeFolderObj = isFolder && !isRootFolder
    ? folders.find((f) => f.id === state.targetId) || null
    : null;
  const folderDisplayName = activeFolderObj?.name || state.title;
  const folderIcon = activeFolderObj?.icon ?? state.icon;
  const folderColor = activeFolderObj?.color ?? state.color;
  const hasSubfolders = isFolder && !isRootFolder && collectDescendantFolderIds(folders, state.targetId).size > 0;

  // 視窗邊界防溢出計算 (Viewport Collision Detection - 四邊全邊界保護)
  // 維持文件選單最小基準 >= 180x240 以相容響應式邊界測試
  const estWidth = isFolder ? 224 : 180;
  const estHeight = isFolder ? (isRootFolder ? 240 : 400) : 240;
  let posX = state.x;
  let posY = state.y;

  if (posX + estWidth > window.innerWidth) {
    posX = window.innerWidth - estWidth - 12;
  }
  if (posY + estHeight > window.innerHeight) {
    posY = window.innerHeight - estHeight - 12;
  }
  posX = Math.max(12, posX);
  posY = Math.max(12, posY);

  const finalX = measuredPos ? Math.min(posX, measuredPos.x) : posX;
  const finalY = measuredPos ? Math.min(posY, measuredPos.y) : posY;

  const closeMenu = () => {
    contextMenuState.value = null;
  };

  return (
    <Fragment>
      {/* 手機端防穿透暗色遮罩 */}
      <div
        class="nraft-context-menu-backdrop"
        onClick={closeMenu}
        aria-hidden="true"
      />
      <div
        ref={menuRef}
        class={`nraft-context-menu ${isFolder ? 'nraft-context-menu--folder' : ''}`}
        data-testid={isFolder ? 'folder-context-menu' : 'doc-context-menu'}
        style={{
          position: 'fixed',
          left: `${finalX}px`,
          top: `${finalY}px`,
          zIndex: 30000,
        }}
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        role="menu"
        aria-label={isFolder ? folderDisplayName : state.title}
      >
        {/* 移動端底部動作面板拖拽把手指示條 */}
        <div class="nui-modal-sheet-handle" aria-hidden="true" />

        {isFolder && panelMode === 'appearance' ? (
          <Fragment>
            <div class="nraft-context-menu__header nraft-context-menu__header--sub">
              <button
                type="button"
                class="nraft-context-menu__back-btn"
                data-testid="folder-appearance-back-btn"
                onClick={() => setPanelMode('main')}
                title="返回"
                aria-label="返回"
              >
                ‹
              </button>
              <span class="nraft-context-menu__title">圖示與顏色</span>
            </div>
            <div class="nraft-context-menu__divider" />

            <div class="nraft-context-menu__appearance-section">
              <div class="nraft-context-menu__section-label">資料夾顏色</div>
              <div class="nraft-context-menu__color-grid">
                {FOLDER_COLOR_PRESETS.map((preset) => {
                  const isActive = (folderColor || '') === preset.value;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      class={`nraft-context-menu__color-dot ${isActive ? 'is-active' : ''} ${!preset.value ? 'is-default' : ''}`}
                      data-testid={`folder-color-${preset.id}`}
                      title={preset.label}
                      aria-label={`顏色：${preset.label}`}
                      style={preset.value ? { backgroundColor: preset.value } : undefined}
                      onClick={() => {
                        onUpdateFolderAppearance?.(state.targetId, { color: preset.value });
                      }}
                    >
                      {isActive && (
                        <span class="color-check" aria-hidden="true">✓</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div class="nraft-context-menu__divider" />

            <div class="nraft-context-menu__appearance-section">
              <div class="nraft-context-menu__section-label">資料夾圖示</div>
              <div class="nraft-context-menu__icon-grid">
                {FOLDER_ICON_PRESETS.map((preset) => {
                  const currentIcon = (folderIcon === 'folder' ? '' : folderIcon) || '';
                  const isActive = currentIcon === preset.value;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      class={`nraft-context-menu__icon-btn ${isActive ? 'is-active' : ''}`}
                      data-testid={`folder-icon-${preset.value || 'default'}`}
                      title={preset.label}
                      aria-label={`圖示：${preset.label}`}
                      onClick={() => {
                        onUpdateFolderAppearance?.(state.targetId, { icon: preset.value });
                      }}
                    >
                      {preset.value ? (
                        <span>{preset.value}</span>
                      ) : (
                        <FolderIcon color={folderColor} size={14} />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </Fragment>
        ) : (
          <Fragment>
            <div class="nraft-context-menu__header">
              {isFolder && (
                <span class="nraft-context-menu__icon">
                  <FolderIcon icon={isRootFolder ? '' : folderIcon} color={isRootFolder ? undefined : folderColor} size={14} />
                </span>
              )}
              <span class="nraft-context-menu__title" title={isFolder ? folderDisplayName : state.title}>
                {isFolder ? folderDisplayName : state.title}
              </span>
            </div>

            <div class="nraft-context-menu__divider" />

            {isDoc && (
              <Fragment>
                <div
                  class="nraft-context-menu__item"
                  onClick={() => {
                    onOpenInNewTab(state);
                    closeMenu();
                  }}
                >
                  <span>在新標籤頁中開啟</span>
                </div>

                <div
                  class="nraft-context-menu__item"
                  onClick={() => {
                    onCopyLink(state);
                    closeMenu();
                  }}
                >
                  <span>複製連結</span>
                </div>

                {onToggleFavorite && (() => {
                  const isStarred = !!starredDocsMap.value[state.targetId];
                  return (
                    <div
                      class="nraft-context-menu__item"
                      data-testid="context-menu-toggle-favorite"
                      onClick={() => {
                        onToggleFavorite(state);
                        closeMenu();
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                        <svg
                          width="14"
                          height="14"
                          viewBox="0 0 24 24"
                          fill={isStarred ? '#f59e0b' : 'none'}
                          stroke={isStarred ? '#f59e0b' : 'currentColor'}
                          stroke-width="2"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                        >
                          <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                        </svg>
                        <span>{isStarred ? '取消收藏' : '加入收藏'}</span>
                      </span>
                    </div>
                  );
                })()}

                {onDuplicate && (
                  <div
                    class="nraft-context-menu__item"
                    onClick={() => {
                      onDuplicate(state);
                      closeMenu();
                    }}
                  >
                    <span>複製副本</span>
                  </div>
                )}

                <div
                  class="nraft-context-menu__item"
                  onClick={() => {
                    if (onOpenMoveModal) {
                      onOpenMoveModal(state);
                    } else {
                      onMoveToFolder(state.targetId, '');
                    }
                    closeMenu();
                  }}
                >
                  <span>移動</span>
                </div>

                <div class="nraft-context-menu__divider" />

                <div
                  class="nraft-context-menu__item nraft-context-menu__item--danger"
                  onClick={() => {
                    onDelete(state);
                    closeMenu();
                  }}
                >
                  <span>刪除</span>
                </div>
              </Fragment>
            )}

            {isFolder && (
              <Fragment>
                {/* Group 1: 開啟與新增 */}
                {onOpenFolderInNewTab && (
                  <div
                    class="nraft-context-menu__item"
                    data-testid="folder-ctx-open-new-tab"
                    onClick={() => {
                      onOpenFolderInNewTab(state);
                      closeMenu();
                    }}
                  >
                    <span>在新分頁中開啟</span>
                  </div>
                )}

                {onNewDocInFolder && (
                  <div
                    class="nraft-context-menu__item"
                    data-testid="folder-ctx-new-doc"
                    onClick={() => {
                      onNewDocInFolder(isRootFolder ? '' : state.targetId);
                      closeMenu();
                    }}
                  >
                    <span>在此新增文件</span>
                  </div>
                )}

                {onNewSubfolder && (
                  <div
                    class="nraft-context-menu__item"
                    data-testid="folder-ctx-new-subfolder"
                    onClick={() => {
                      onNewSubfolder(isRootFolder ? '' : state.targetId);
                      closeMenu();
                    }}
                  >
                    <span>{isRootFolder ? '新增資料夾' : '新增子資料夾'}</span>
                  </div>
                )}

                {/* Group 2: 組織與外觀（僅自訂資料夾） */}
                {!isRootFolder && (
                  <Fragment>
                    <div class="nraft-context-menu__divider" />

                    {onRenameFolder && (
                      <div
                        class="nraft-context-menu__item"
                        data-testid="folder-ctx-rename"
                        onClick={() => {
                          onRenameFolder(state);
                          closeMenu();
                        }}
                      >
                        <span>重新命名</span>
                        <span class="nraft-context-menu__shortcut">F2</span>
                      </div>
                    )}

                    {onOpenMoveFolderModal && (
                      <div
                        class="nraft-context-menu__item"
                        data-testid="folder-ctx-move"
                        onClick={() => {
                          onOpenMoveFolderModal(state);
                          closeMenu();
                        }}
                      >
                        <span>移動至...</span>
                      </div>
                    )}

                    {onUpdateFolderAppearance && (
                      <div
                        class="nraft-context-menu__item"
                        data-testid="folder-ctx-appearance"
                        onClick={() => setPanelMode('appearance')}
                      >
                        <span>圖示與顏色</span>
                        <span class="nraft-context-menu__arrow">›</span>
                      </div>
                    )}
                  </Fragment>
                )}

                {/* Group 3: 樹狀輔助、分享、發佈與匯出 */}
                <div class="nraft-context-menu__divider" />

                {onToggleFolderTreeExpand && (isRootFolder || hasSubfolders) && (
                  <Fragment>
                    <div
                      class="nraft-context-menu__item"
                      data-testid="folder-ctx-expand-all"
                      onClick={() => {
                        onToggleFolderTreeExpand(state.targetId, true);
                        closeMenu();
                      }}
                    >
                      <span>{isRootFolder ? '展開未分類' : '展開全部子項'}</span>
                    </div>
                    <div
                      class="nraft-context-menu__item"
                      data-testid="folder-ctx-collapse-all"
                      onClick={() => {
                        onToggleFolderTreeExpand(state.targetId, false);
                        closeMenu();
                      }}
                    >
                      <span>{isRootFolder ? '收合未分類' : '收合全部子項'}</span>
                    </div>
                  </Fragment>
                )}

                <div
                  class="nraft-context-menu__item"
                  data-testid="folder-ctx-copy-link"
                  onClick={() => {
                    onCopyLink(state);
                    closeMenu();
                  }}
                >
                  <span>複製連結</span>
                </div>

                {!isRootFolder && onPublishFolder && (
                  <div
                    class="nraft-context-menu__item"
                    data-testid="folder-ctx-publish"
                    onClick={() => {
                      onPublishFolder(state);
                      closeMenu();
                    }}
                  >
                    <span>發佈資料夾站點</span>
                  </div>
                )}

                {onExportFolder && (
                  <div
                    class="nraft-context-menu__item"
                    data-testid="folder-ctx-export"
                    onClick={() => {
                      onExportFolder(state);
                      closeMenu();
                    }}
                  >
                    <span>匯出資料夾 (ZIP)</span>
                  </div>
                )}

                {/* Group 4: 危險操作（僅自訂資料夾） */}
                {!isRootFolder && (
                  <Fragment>
                    <div class="nraft-context-menu__divider" />
                    <div
                      class="nraft-context-menu__item nraft-context-menu__item--danger"
                      data-testid="folder-ctx-delete"
                      onClick={() => {
                        onDelete(state);
                        closeMenu();
                      }}
                    >
                      <span>刪除</span>
                    </div>
                  </Fragment>
                )}
              </Fragment>
            )}
          </Fragment>
        )}
      </div>
    </Fragment>
  );
}
