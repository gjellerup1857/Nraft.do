import { h, Fragment } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { contextMenuState, ContextMenuState, starredDocsMap } from '../../state/ui';
import { Folder } from '../../types';
import { FOLDER_COLOR_PRESETS, FOLDER_ICON_PRESETS, collectDescendantFolderIds } from '../../utils/folderUtils';
import { FolderIcon } from './FolderIcon';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  EditIcon,
  FileTextIcon,
  GlobeIcon,
  LinkIcon,
  MaximizeIcon,
  PaletteIcon,
  PlusIcon,
  StarIcon,
  TrashIcon,
} from './LineIcons';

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
        e.preventDefault();
        if (panelMode === 'appearance') {
          setPanelMode('main');
        } else {
          contextMenuState.value = null;
        }
        return;
      }

      if (!menuRef.current || panelMode !== 'main') return;
      const items = Array.from(
        menuRef.current.querySelectorAll<HTMLElement>('.nraft-context-menu__item')
      );
      if (items.length === 0) return;

      const activeEl = document.activeElement as HTMLElement | null;
      const currentIdx = activeEl ? items.indexOf(activeEl) : -1;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % items.length;
        items[nextIdx]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const prevIdx = currentIdx <= 0 ? items.length - 1 : currentIdx - 1;
        items[prevIdx]?.focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        items[0]?.focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        items[items.length - 1]?.focus();
      } else if ((e.key === 'Enter' || e.key === ' ') && currentIdx >= 0) {
        e.preventDefault();
        items[currentIdx]?.click();
      }
    };

    window.addEventListener('keydown', handleKeyDown);

    // 延遲註冊外部點擊避免觸發當下立即被關閉
    const timer = setTimeout(() => {
      window.addEventListener('click', handleOutsideClick);
      window.addEventListener('scroll', handleOutsideClick, true);
    }, 50);

    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('click', handleOutsideClick);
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
                <ChevronLeftIcon size={15} />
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
                        <span class="color-check" aria-hidden="true">
                          <CheckIcon size={12} strokeWidth={2.5} />
                        </span>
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
                  role="menuitem"
                  tabIndex={-1}
                  onClick={() => {
                    onOpenInNewTab(state);
                    closeMenu();
                  }}
                >
                  <span class="nraft-context-menu__item-main">
                    <MaximizeIcon size={15} class="nraft-context-menu__item-icon" />
                    <span>在新標籤頁中開啟</span>
                  </span>
                </div>

                <div
                  class="nraft-context-menu__item"
                  role="menuitem"
                  tabIndex={-1}
                  onClick={() => {
                    onCopyLink(state);
                    closeMenu();
                  }}
                >
                  <span class="nraft-context-menu__item-main">
                    <LinkIcon size={15} class="nraft-context-menu__item-icon" />
                    <span>複製連結</span>
                  </span>
                </div>

                {onToggleFavorite && (() => {
                  const isStarred = !!starredDocsMap.value[state.targetId];
                  return (
                    <div
                      class="nraft-context-menu__item"
                      role="menuitem"
                      tabIndex={-1}
                      data-testid="context-menu-toggle-favorite"
                      onClick={() => {
                        onToggleFavorite(state);
                        closeMenu();
                      }}
                    >
                      <span class="nraft-context-menu__item-main">
                        <StarIcon
                          size={15}
                          class={`nraft-context-menu__item-icon ${
                            isStarred ? 'nraft-context-menu__item-icon--starred' : ''
                          }`}
                        />
                        <span>{isStarred ? '取消收藏' : '加入收藏'}</span>
                      </span>
                    </div>
                  );
                })()}

                {onDuplicate && (
                  <div
                    class="nraft-context-menu__item"
                    role="menuitem"
                    tabIndex={-1}
                    onClick={() => {
                      onDuplicate(state);
                      closeMenu();
                    }}
                  >
                    <span class="nraft-context-menu__item-main">
                      <CopyIcon size={15} class="nraft-context-menu__item-icon" />
                      <span>複製副本</span>
                    </span>
                  </div>
                )}

                <div
                  class="nraft-context-menu__item"
                  role="menuitem"
                  tabIndex={-1}
                  onClick={() => {
                    if (onOpenMoveModal) {
                      onOpenMoveModal(state);
                    } else {
                      onMoveToFolder(state.targetId, '');
                    }
                    closeMenu();
                  }}
                >
                  <span class="nraft-context-menu__item-main">
                    <span class="nraft-context-menu__item-icon" aria-hidden="true">
                      <FolderIcon size={15} />
                    </span>
                    <span>移動</span>
                  </span>
                </div>

                <div class="nraft-context-menu__divider" />

                <div
                  class="nraft-context-menu__item nraft-context-menu__item--danger"
                  role="menuitem"
                  tabIndex={-1}
                  onClick={() => {
                    onDelete(state);
                    closeMenu();
                  }}
                >
                  <span class="nraft-context-menu__item-main">
                    <TrashIcon size={15} class="nraft-context-menu__item-icon" />
                    <span>刪除</span>
                  </span>
                </div>
              </Fragment>
            )}

            {isFolder && (
              <Fragment>
                {/* Group 1: 開啟與新增 */}
                {onOpenFolderInNewTab && (
                  <div
                    class="nraft-context-menu__item"
                    role="menuitem"
                    tabIndex={-1}
                    data-testid="folder-ctx-open-new-tab"
                    onClick={() => {
                      onOpenFolderInNewTab(state);
                      closeMenu();
                    }}
                  >
                    <span class="nraft-context-menu__item-main">
                      <MaximizeIcon size={15} class="nraft-context-menu__item-icon" />
                      <span>在新分頁中開啟</span>
                    </span>
                  </div>
                )}

                {onNewDocInFolder && (
                  <div
                    class="nraft-context-menu__item"
                    role="menuitem"
                    tabIndex={-1}
                    data-testid="folder-ctx-new-doc"
                    onClick={() => {
                      onNewDocInFolder(isRootFolder ? '' : state.targetId);
                      closeMenu();
                    }}
                  >
                    <span class="nraft-context-menu__item-main">
                      <FileTextIcon size={15} class="nraft-context-menu__item-icon" />
                      <span>在此新增文件</span>
                    </span>
                  </div>
                )}

                {onNewSubfolder && (
                  <div
                    class="nraft-context-menu__item"
                    role="menuitem"
                    tabIndex={-1}
                    data-testid="folder-ctx-new-subfolder"
                    onClick={() => {
                      onNewSubfolder(isRootFolder ? '' : state.targetId);
                      closeMenu();
                    }}
                  >
                    <span class="nraft-context-menu__item-main">
                      <PlusIcon size={15} class="nraft-context-menu__item-icon" />
                      <span>{isRootFolder ? '新增資料夾' : '新增子資料夾'}</span>
                    </span>
                  </div>
                )}

                {/* Group 2: 組織與外觀（僅自訂資料夾） */}
                {!isRootFolder && (
                  <Fragment>
                    <div class="nraft-context-menu__divider" />

                    {onRenameFolder && (
                      <div
                        class="nraft-context-menu__item"
                        role="menuitem"
                        tabIndex={-1}
                        data-testid="folder-ctx-rename"
                        onClick={() => {
                          onRenameFolder(state);
                          closeMenu();
                        }}
                      >
                        <span class="nraft-context-menu__item-main">
                          <EditIcon size={15} class="nraft-context-menu__item-icon" />
                          <span>重新命名</span>
                        </span>
                        <span class="nraft-context-menu__shortcut">F2</span>
                      </div>
                    )}

                    {onOpenMoveFolderModal && (
                      <div
                        class="nraft-context-menu__item"
                        role="menuitem"
                        tabIndex={-1}
                        data-testid="folder-ctx-move"
                        onClick={() => {
                          onOpenMoveFolderModal(state);
                          closeMenu();
                        }}
                      >
                        <span class="nraft-context-menu__item-main">
                          <span class="nraft-context-menu__item-icon" aria-hidden="true">
                            <FolderIcon size={15} />
                          </span>
                          <span>移動至...</span>
                        </span>
                      </div>
                    )}

                    {onUpdateFolderAppearance && (
                      <div
                        class="nraft-context-menu__item"
                        role="menuitem"
                        tabIndex={-1}
                        data-testid="folder-ctx-appearance"
                        onClick={() => setPanelMode('appearance')}
                      >
                        <span class="nraft-context-menu__item-main">
                          <PaletteIcon size={15} class="nraft-context-menu__item-icon" />
                          <span>圖示與顏色</span>
                        </span>
                        <span class="nraft-context-menu__arrow" aria-hidden="true">
                          <ChevronRightIcon size={14} />
                        </span>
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
                      role="menuitem"
                      tabIndex={-1}
                      data-testid="folder-ctx-expand-all"
                      onClick={() => {
                        onToggleFolderTreeExpand(state.targetId, true);
                        closeMenu();
                      }}
                    >
                      <span class="nraft-context-menu__item-main">
                        <ChevronDownIcon size={15} class="nraft-context-menu__item-icon" />
                        <span>{isRootFolder ? '展開未分類' : '展開全部子項'}</span>
                      </span>
                    </div>
                    <div
                      class="nraft-context-menu__item"
                      role="menuitem"
                      tabIndex={-1}
                      data-testid="folder-ctx-collapse-all"
                      onClick={() => {
                        onToggleFolderTreeExpand(state.targetId, false);
                        closeMenu();
                      }}
                    >
                      <span class="nraft-context-menu__item-main">
                        <ChevronRightIcon size={15} class="nraft-context-menu__item-icon" />
                        <span>{isRootFolder ? '收合未分類' : '收合全部子項'}</span>
                      </span>
                    </div>
                  </Fragment>
                )}

                <div
                  class="nraft-context-menu__item"
                  role="menuitem"
                  tabIndex={-1}
                  data-testid="folder-ctx-copy-link"
                  onClick={() => {
                    onCopyLink(state);
                    closeMenu();
                  }}
                >
                  <span class="nraft-context-menu__item-main">
                    <LinkIcon size={15} class="nraft-context-menu__item-icon" />
                    <span>複製連結</span>
                  </span>
                </div>

                {!isRootFolder && onPublishFolder && (
                  <div
                    class="nraft-context-menu__item"
                    role="menuitem"
                    tabIndex={-1}
                    data-testid="folder-ctx-publish"
                    onClick={() => {
                      onPublishFolder(state);
                      closeMenu();
                    }}
                  >
                    <span class="nraft-context-menu__item-main">
                      <GlobeIcon size={15} class="nraft-context-menu__item-icon" />
                      <span>發佈資料夾站點</span>
                    </span>
                  </div>
                )}

                {onExportFolder && (
                  <div
                    class="nraft-context-menu__item"
                    role="menuitem"
                    tabIndex={-1}
                    data-testid="folder-ctx-export"
                    onClick={() => {
                      onExportFolder(state);
                      closeMenu();
                    }}
                  >
                    <span class="nraft-context-menu__item-main">
                      <DownloadIcon size={15} class="nraft-context-menu__item-icon" />
                      <span>匯出資料夾 (ZIP)</span>
                    </span>
                  </div>
                )}

                {/* Group 4: 危險操作（僅自訂資料夾） */}
                {!isRootFolder && (
                  <Fragment>
                    <div class="nraft-context-menu__divider" />
                    <div
                      class="nraft-context-menu__item nraft-context-menu__item--danger"
                      role="menuitem"
                      tabIndex={-1}
                      data-testid="folder-ctx-delete"
                      onClick={() => {
                        onDelete(state);
                        closeMenu();
                      }}
                    >
                      <span class="nraft-context-menu__item-main">
                        <TrashIcon size={15} class="nraft-context-menu__item-icon" />
                        <span>刪除</span>
                      </span>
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
