import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import { Folder } from '../../types';
import { computeFolderDeletionStats } from '../../utils/folderUtils';
import { FolderIcon } from '../Common/FolderIcon';
import { CloseIcon } from '../Common/LineIcons';

export interface DeleteFolderConfirmModalProps {
  isOpen: boolean;
  folder: Folder | null;
  folders: Folder[];
  docMeta: Record<string, any>;
  onClose: () => void;
  onConfirmDelete: (folderId: string, mode: 'move_to_root' | 'trash_docs') => Promise<void> | void;
}

export function DeleteFolderConfirmModal({
  isOpen,
  folder,
  folders,
  docMeta,
  onClose,
  onConfirmDelete,
}: DeleteFolderConfirmModalProps) {
  const [submittingMode, setSubmittingMode] = useState<'move_to_root' | 'trash_docs' | null>(null);
  const [selectedMode, setSelectedMode] = useState<'move_to_root' | 'trash_docs'>('move_to_root');

  useEffect(() => {
    if (!isOpen || !folder) return;
    setSubmittingMode(null);
    setSelectedMode('move_to_root');
  }, [folder?.id, isOpen]);

  useEffect(() => {
    if (!isOpen || !folder) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submittingMode) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, folder, onClose, submittingMode]);

  if (!isOpen || !folder) return null;

  // 複用共用工具函式統計該資料夾及其子孫資料夾下的影響範圍
  const { directChildCount, subFolderCount, directDocCount, totalDocCount } = computeFolderDeletionStats(
    folders,
    docMeta,
    folder.id
  );

  const handleConfirm = async () => {
    if (submittingMode) return;
    setSubmittingMode(selectedMode);
    try {
      await onConfirmDelete(folder.id, selectedMode);
      onClose();
    } finally {
      setSubmittingMode(null);
    }
  };

  return (
    <div class="nui-modal-overlay" onClick={() => !submittingMode && onClose()} data-testid="delete-folder-modal">
      <div
        class="nui-move-modal nui-delete-folder-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={`刪除資料夾 ${folder.name}`}
      >
        <div class="nui-modal-sheet-handle" aria-hidden="true" />

        <div class="nui-move-modal__header">
          <div class="nui-move-modal__title-box">
            <FolderIcon icon={folder.icon} color={folder.color} size={17} />
            <h3 class="nui-move-modal__title">刪除資料夾「{folder.name}」</h3>
          </div>
          <button
            type="button"
            class="nui-move-modal__close-btn"
            onClick={() => !submittingMode && onClose()}
            title="關閉"
            aria-label="關閉"
            disabled={!!submittingMode}
          >
            <CloseIcon size={15} />
          </button>
        </div>

        <div class="nui-move-modal__body nui-delete-folder-modal__body">
          <div class="nui-delete-folder-summary">
            目前包含 <strong>{subFolderCount}</strong> 個子資料夾與 <strong>{totalDocCount}</strong> 篇文件。請選擇刪除方式：
          </div>

          <div class="nui-delete-folder-options" role="radiogroup" aria-label="資料夾刪除方式">
            <label
              class={`nui-delete-folder-option ${selectedMode === 'move_to_root' ? 'is-selected' : ''}`}
              data-testid="delete-folder-option-keep-docs"
              onClick={() => !submittingMode && setSelectedMode('move_to_root')}
            >
              <input
                type="radio"
                name="deleteFolderMode"
                value="move_to_root"
                checked={selectedMode === 'move_to_root'}
                onChange={() => setSelectedMode('move_to_root')}
              />
              <div class="nui-delete-folder-option__content">
                <div class="nui-delete-folder-option__title">僅刪除資料夾（保留文件）</div>
                <div class="nui-delete-folder-option__desc">
                  將內部 {directDocCount} 篇文件移至「未分類」，{directChildCount} 個直接子資料夾上提至頂層，不會遺失任何筆記。
                </div>
              </div>
            </label>

            <label
              class={`nui-delete-folder-option nui-delete-folder-option--danger ${selectedMode === 'trash_docs' ? 'is-selected' : ''}`}
              data-testid="delete-folder-option-trash-docs"
              onClick={() => !submittingMode && setSelectedMode('trash_docs')}
            >
              <input
                type="radio"
                name="deleteFolderMode"
                value="trash_docs"
                checked={selectedMode === 'trash_docs'}
                onChange={() => setSelectedMode('trash_docs')}
              />
              <div class="nui-delete-folder-option__content">
                <div class="nui-delete-folder-option__title">連同內部文件一併移至垃圾桶</div>
                <div class="nui-delete-folder-option__desc">
                  移除資料夾與 {subFolderCount} 個子資料夾，並將這 {totalDocCount} 篇文件（含附屬子頁）移至垃圾桶（30 天內可還原）。
                </div>
              </div>
            </label>
          </div>
        </div>

        <div class="nui-move-modal__footer">
          <button
            type="button"
            class="nui-btn nui-btn--cancel"
            onClick={onClose}
            disabled={!!submittingMode}
          >
            取消
          </button>
          <button
            type="button"
            class={`nui-btn ${selectedMode === 'trash_docs' ? 'nui-btn--danger' : 'nui-btn--select'}`}
            data-testid="confirm-delete-folder-btn"
            onClick={handleConfirm}
            disabled={!!submittingMode}
          >
            {submittingMode
              ? '處理中...'
              : selectedMode === 'trash_docs'
              ? '刪除並移至垃圾桶'
              : '確認刪除資料夾'}
          </button>
        </div>
      </div>
    </div>
  );
}
