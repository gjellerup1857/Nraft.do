import { h, Fragment } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import { workspaceMeta, normalizeFolderId } from '../../state/docs';
import { currentWorkspaceId } from '../../state/auth';
import { ApiService } from '../../services/api';
import { Folder, WorkspaceItem } from '../../types';
import { buildFolderHierarchy } from '../../utils/folderUtils';
import { FolderIcon } from '../Common/FolderIcon';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  GlobeIcon,
  HomeIcon,
} from '../Common/LineIcons';

export interface MoveDocModalProps {
  isOpen: boolean;
  docId: string;
  docTitle: string;
  sourceWorkspaceId: string;
  currentFolderId?: string;
  onClose: () => void;
  onSuccess?: (
    doc: any,
    targetWorkspaceId: string,
    targetFolderId: string,
    movedSubDocIds?: string[]
  ) => void;
}

export function MoveDocModal({
  isOpen,
  docId,
  docTitle,
  sourceWorkspaceId,
  currentFolderId = '',
  onClose,
  onSuccess,
}: MoveDocModalProps) {
  // 視圖切換：'folders' (資料夾結構，對齊圖2) | 'workspaces' (工作區列表，對齊圖3)
  const [currentView, setCurrentView] = useState<'folders' | 'workspaces'>('folders');
  
  // 工作區列表
  const [workspaces, setWorkspaces] = useState<WorkspaceItem[]>([]);
  // 當前選取的目標工作區 (預設為來源工作區或當前空間)
  const [selectedWs, setSelectedWs] = useState<WorkspaceItem | null>(null);
  
  // 目標工作區的資料夾結構
  const [folders, setFolders] = useState<Folder[]>([]);
  // 當前選取的目標資料夾 ID ("" 表示未分類根目錄，統一正規化避免 'folder-root'/'root')
  const [selectedFolderId, setSelectedFolderId] = useState<string>(normalizeFolderId(currentFolderId));

  // 資料夾折疊狀態 (資料夾 ID -> 是否展開)
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});

  const [loadingWs, setLoadingWs] = useState<boolean>(true);
  const [loadingFolders, setLoadingFolders] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string>('');

  useEffect(() => {
    if (!isOpen) return;
    setSelectedFolderId(normalizeFolderId(currentFolderId));
    setCurrentView('folders');
    setErrorMessage('');
  }, [docId, currentFolderId, isOpen]);

  // 2. 載入指定工作區的資料夾結構
  const loadFoldersForWorkspace = async (wsId: string) => {
    setLoadingFolders(true);
    try {
      const meta = await ApiService.getMeta(wsId);
      const fs = meta?.folders || [];
      setFolders(fs);
      const exp: Record<string, boolean> = {};
      fs.forEach((f) => (exp[f.id] = true));
      setExpandedFolders(exp);
    } catch (err) {
      console.error(`載入工作區 ${wsId} 資料夾失敗:`, err);
      setFolders([]);
    } finally {
      setLoadingFolders(false);
    }
  };

  // 1. 初始化載入使用者參與的所有工作區
  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    const fetchWorkspaces = async () => {
      setLoadingWs(true);
      try {
        const list = await ApiService.listWorkspaces();
        if (!active) return;
        setWorkspaces(list);

        // 預設鎖定當前所在工作區
        const currWsId = sourceWorkspaceId || currentWorkspaceId.value;
        const found = list.find((w) => w.id === currWsId) || list[0] || null;
        setSelectedWs(found);

        // 初始載入當前工作區資料夾
        if (found) {
          if (found.id === currentWorkspaceId.value && workspaceMeta.value?.folders) {
            setFolders(workspaceMeta.value.folders);
            // 預設全展開
            const exp: Record<string, boolean> = {};
            workspaceMeta.value.folders.forEach((f) => (exp[f.id] = true));
            setExpandedFolders(exp);
          } else {
            await loadFoldersForWorkspace(found.id);
          }
        }
      } catch (err) {
        console.error('載入工作區失敗:', err);
      } finally {
        if (active) setLoadingWs(false);
      }
    };

    fetchWorkspaces();
    return () => {
      active = false;
    };
  }, [sourceWorkspaceId, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose, submitting]);

  if (!isOpen) return null;

  // 切換選取的目標工作區
  const handleSelectWorkspace = async (ws: WorkspaceItem) => {
    setSelectedWs(ws);
    setSelectedFolderId(''); // 預設為目標空間的未分類
    setCurrentView('folders'); // 進入該工作區的資料夾結構
    await loadFoldersForWorkspace(ws.id);
  };

  // 切換資料夾折疊狀態
  const toggleFolderExpand = (folderId: string, e: Event) => {
    e.stopPropagation();
    setExpandedFolders((prev) => ({
      ...prev,
      [folderId]: !prev[folderId],
    }));
  };

  // 執行移動操作
  const handleConfirmMove = async () => {
    if (!selectedWs) return;
    setSubmitting(true);
    setErrorMessage('');

    try {
      const normalizedTarget = normalizeFolderId(selectedFolderId);
      const res = await ApiService.moveDoc(
        sourceWorkspaceId || currentWorkspaceId.value,
        docId,
        selectedWs.id,
        normalizedTarget
      );

      if (onSuccess) {
        onSuccess(res.document, selectedWs.id, normalizedTarget, res.movedSubDocIds);
      }
      onClose();
    } catch (err: any) {
      console.error('移動文件失敗:', err);
      setErrorMessage(err.message || '移動失敗，請稍後重試');
    } finally {
      setSubmitting(false);
    }
  };

  const { rootFolders, childrenMap } = buildFolderHierarchy(folders);

  // 遞迴渲染資料夾項目
  const renderFolderItem = (folder: Folder, depth = 0) => {
    const hasChildren = (childrenMap[folder.id] || []).length > 0;
    const isExpanded = !!expandedFolders[folder.id];
    const isSelected = selectedFolderId === folder.id;

    return (
      <Fragment key={folder.id}>
        <div
          class={`nui-move-folder-item ${isSelected ? 'nui-move-folder-item--selected' : ''}`}
          style={{ paddingLeft: `${16 + Math.min(depth, 5) * 16}px` }}
          onClick={() => setSelectedFolderId(folder.id)}
        >
          {hasChildren ? (
            <span
              class="nui-move-chevron"
              onClick={(e) => toggleFolderExpand(folder.id, e)}
              title={isExpanded ? '收起' : '展開'}
            >
              {isExpanded ? '▾' : '▸'}
            </span>
          ) : (
            <span class="nui-move-chevron-placeholder" />
          )}

          {/* 資料夾圖示 */}
          <span class="nui-move-folder-icon">
            <FolderIcon icon={folder.icon} color={folder.color} size={15} />
          </span>

          <span class="nui-move-folder-name" title={folder.name}>
            {folder.name}
          </span>
        </div>

        {/* 巢狀子資料夾展開 */}
        {hasChildren && isExpanded && (
          <div class="nui-move-folder-children">
            {childrenMap[folder.id].map((child) => renderFolderItem(child, depth + 1))}
          </div>
        )}
      </Fragment>
    );
  };

  return (
    <div class="nui-modal-overlay" onClick={onClose}>
      <div
        class="nui-move-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="移動文件"
      >
        {/* 移動端底部抽屜把手指示條 */}
        <div class="nui-modal-sheet-handle" aria-hidden="true" />

        {/* 頂部 Header */}
        <div class="nui-move-modal__header">
          <div class="nui-move-modal__title-box">
            {currentView === 'workspaces' && (
              <button
                type="button"
                class="nui-move-back-btn"
                onClick={() => setCurrentView('folders')}
                title="返回資料夾"
                aria-label="返回資料夾"
              >
                <ChevronLeftIcon size={16} />
              </button>
            )}
            <h3 class="nui-move-modal__title">移動至...</h3>
          </div>
          <button
            type="button"
            class="nui-move-modal__close-btn"
            onClick={() => !submitting && onClose()}
            title="關閉"
            aria-label="關閉"
            disabled={submitting}
          >
            <CloseIcon size={15} />
          </button>
        </div>

        {errorMessage && (
          <div class="nui-move-modal__error">
            {errorMessage}
          </div>
        )}

        {/* ──────── 模式 1：資料夾結構視圖 (對齊圖 2) ──────── */}
        {currentView === 'folders' && (
          <div class="nui-move-modal__body">
            {/* 另一個工作區按鈕 */}
            <div
              class="nui-move-action-item"
              onClick={() => setCurrentView('workspaces')}
              title="點擊切換至其他工作區空間"
            >
              <div class="nui-move-action-left">
                <span class="nui-move-action-icon" aria-hidden="true">
                  <GlobeIcon size={15} />
                </span>
                <span class="nui-move-action-text">另一個工作區</span>
              </div>
              <div class="nui-move-action-right">
                {selectedWs && (
                  <span class="nui-move-current-ws-badge" title={selectedWs.name}>
                    {selectedWs.name}
                  </span>
                )}
                <span class="nui-move-action-chevron" aria-hidden="true">
                  <ChevronRightIcon size={15} />
                </span>
              </div>
            </div>

            {/* 資料夾分組標題 */}
            <div class="nui-move-section-title">資料夾</div>

            {/* 資料夾樹狀列表 */}
            <div class="nui-move-list-container">
              {loadingFolders ? (
                <div class="nui-move-loading">載入資料夾中...</div>
              ) : (
                <>
                  {/* 未分類 (移出資料夾 / 根目錄) */}
                  <div
                    class={`nui-move-folder-item ${selectedFolderId === '' ? 'nui-move-folder-item--selected' : ''}`}
                    onClick={() => setSelectedFolderId('')}
                  >
                    <span class="nui-move-chevron-placeholder" />
                    <span class="nui-move-folder-icon nui-move-folder-icon--uncategorized">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                        <rect x="3" y="3" width="7" height="7" rx="1" />
                        <rect x="14" y="3" width="7" height="7" rx="1" />
                        <rect x="14" y="14" width="7" height="7" rx="1" />
                        <rect x="3" y="14" width="7" height="7" rx="1" />
                      </svg>
                    </span>
                    <span class="nui-move-folder-name">未分類</span>
                  </div>

                  {/* 遞迴樹狀資料夾 */}
                  {rootFolders.map((rf) => renderFolderItem(rf, 0))}

                  {rootFolders.length === 0 && (
                    <div class="nui-move-empty-hint">此工作區尚無自訂資料夾</div>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {/* ──────── 模式 2：工作區空間列表視圖 (對齊圖 3) ──────── */}
        {currentView === 'workspaces' && (
          <div class="nui-move-modal__body">
            <div class="nui-move-section-title">可用的工作區空間</div>

            <div class="nui-move-list-container">
              {loadingWs ? (
                <div class="nui-move-loading">載入工作區中...</div>
              ) : (
                workspaces.map((ws) => {
                  const isCurrent = ws.id === selectedWs?.id;
                  return (
                    <div
                      key={ws.id}
                      class={`nui-move-ws-item ${isCurrent ? 'nui-move-ws-item--selected' : ''}`}
                      onClick={() => handleSelectWorkspace(ws)}
                    >
                      <div class="nui-move-ws-left">
                        {/* 工作區圖示 (微圓角方塊) */}
                        <div class="nui-move-ws-icon" aria-hidden="true">
                          <HomeIcon size={15} />
                        </div>
                        <span class="nui-move-ws-name" title={ws.name}>
                          {ws.name}
                        </span>
                      </div>
                      {isCurrent && (
                        <span class="nui-move-ws-badge">目前空間</span>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* 底部操作按鈕欄 (對齊圖 2 與圖 3 規格) */}
        <div class="nui-move-modal__footer">
          <button
            class="nui-btn nui-btn--cancel"
            onClick={onClose}
            disabled={submitting}
          >
            取消
          </button>
          <button
            class="nui-btn nui-btn--select"
            onClick={handleConfirmMove}
            disabled={submitting || !selectedWs}
          >
            {submitting ? '移動中...' : '選取'}
          </button>
        </div>
      </div>
    </div>
  );
}
