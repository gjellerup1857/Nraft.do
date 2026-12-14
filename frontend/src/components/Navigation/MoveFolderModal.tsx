import { h, Fragment } from 'preact';
import { useState, useEffect, useMemo } from 'preact/hooks';
import { Folder } from '../../types';
import { normalizeFolderId } from '../../state/docs';
import { buildFolderHierarchy, collectDescendantFolderIds } from '../../utils/folderUtils';
import { FolderIcon } from '../Common/FolderIcon';
import { CloseIcon } from '../Common/LineIcons';

export interface MoveFolderModalProps {
  isOpen: boolean;
  folder: Folder | null;
  folders: Folder[];
  onClose: () => void;
  onConfirmMove: (folder: Folder, targetParentId: string) => Promise<void> | void;
}

export function MoveFolderModal({
  isOpen,
  folder,
  folders,
  onClose,
  onConfirmMove,
}: MoveFolderModalProps) {
  const initialParentId = normalizeFolderId(folder?.parentId);
  const [selectedParentId, setSelectedParentId] = useState<string>(initialParentId);
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string>('');

  const { rootFolders, childrenMap } = useMemo(() => buildFolderHierarchy(folders), [folders]);
  const forbiddenIds = useMemo(() => {
    if (!folder?.id) return new Set<string>();
    const desc = collectDescendantFolderIds(folders, folder.id);
    desc.add(folder.id);
    return desc;
  }, [folders, folder?.id]);

  useEffect(() => {
    if (!isOpen || !folder) return;
    setSelectedParentId(normalizeFolderId(folder.parentId));
    setErrorMessage('');
    const exp: Record<string, boolean> = {};
    for (const f of folders) {
      exp[f.id] = true;
    }
    setExpandedFolders(exp);
  }, [folder?.id, folder?.parentId, isOpen, folders]);

  useEffect(() => {
    if (!isOpen || !folder) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, folder, onClose, submitting]);

  if (!isOpen || !folder) return null;

  const toggleFolderExpand = (folderId: string, e: Event) => {
    e.stopPropagation();
    setExpandedFolders((prev) => ({
      ...prev,
      [folderId]: !prev[folderId],
    }));
  };

  const handleConfirm = async () => {
    if (forbiddenIds.has(selectedParentId)) return;
    setSubmitting(true);
    setErrorMessage('');
    try {
      await onConfirmMove(folder, normalizeFolderId(selectedParentId));
      onClose();
    } catch (err: any) {
      setErrorMessage(err?.message || '移動資料夾失敗，請稍後再試');
    } finally {
      setSubmitting(false);
    }
  };

  const renderFolderItem = (item: Folder, depth = 0) => {
    const hasChildren = (childrenMap[item.id] || []).length > 0;
    const isExpanded = !!expandedFolders[item.id];
    const isForbidden = forbiddenIds.has(item.id);
    const isSelected = !isForbidden && selectedParentId === item.id;

    return (
      <Fragment key={item.id}>
        <div
          class={`nui-move-folder-item ${isSelected ? 'nui-move-folder-item--selected' : ''} ${isForbidden ? 'nui-move-folder-item--disabled' : ''}`}
          style={{ paddingLeft: `${16 + Math.min(depth, 5) * 16}px` }}
          aria-disabled={isForbidden ? 'true' : undefined}
          data-testid={`move-folder-target-${item.id}`}
          onClick={() => {
            if (!isForbidden) {
              setSelectedParentId(item.id);
            }
          }}
        >
          {hasChildren ? (
            <span
              class="nui-move-chevron"
              onClick={(e) => toggleFolderExpand(item.id, e)}
              title={isExpanded ? '收起' : '展開'}
            >
              {isExpanded ? '▾' : '▸'}
            </span>
          ) : (
            <span class="nui-move-chevron-placeholder" />
          )}

          <span class="nui-move-folder-icon">
            <FolderIcon icon={item.icon} color={item.color} size={15} />
          </span>

          <span class="nui-move-folder-name" title={item.name}>
            {item.name}
          </span>

          {item.id === folder.id && (
            <span class="nui-move-folder-tag">目前項目</span>
          )}
          {item.id !== folder.id && isForbidden && (
            <span class="nui-move-folder-tag">子資料夾</span>
          )}
        </div>

        {hasChildren && isExpanded && (
          <div class="nui-move-folder-children">
            {childrenMap[item.id].map((child) => renderFolderItem(child, depth + 1))}
          </div>
        )}
      </Fragment>
    );
  };

  return (
    <div class="nui-modal-overlay" onClick={() => !submitting && onClose()} data-testid="move-folder-modal">
      <div
        class="nui-move-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={`移動資料夾 ${folder.name}`}
      >
        <div class="nui-modal-sheet-handle" aria-hidden="true" />

        <div class="nui-move-modal__header">
          <div class="nui-move-modal__title-box">
            <FolderIcon icon={folder.icon} color={folder.color} size={16} />
            <h3 class="nui-move-modal__title">移動「{folder.name}」至...</h3>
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
          <div class="nui-move-modal__error">{errorMessage}</div>
        )}

        <div class="nui-move-modal__body">
          <div class="nui-move-section-title">選擇目標父層位置</div>
          <div class="nui-move-list-container">
            <div
              class={`nui-move-folder-item ${selectedParentId === '' ? 'nui-move-folder-item--selected' : ''}`}
              data-testid="move-folder-target-root"
              onClick={() => setSelectedParentId('')}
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
              <span class="nui-move-folder-name">頂層根目錄（無父資料夾）</span>
            </div>

            {rootFolders.map((rf) => renderFolderItem(rf, 0))}
          </div>
        </div>

        <div class="nui-move-modal__footer">
          <button
            type="button"
            class="nui-btn nui-btn--cancel"
            onClick={onClose}
            disabled={submitting}
          >
            取消
          </button>
          <button
            type="button"
            class="nui-btn nui-btn--select"
            data-testid="confirm-move-folder-btn"
            onClick={handleConfirm}
            disabled={submitting || forbiddenIds.has(selectedParentId)}
          >
            {submitting ? '移動中...' : '選取'}
          </button>
        </div>
      </div>
    </div>
  );
}
