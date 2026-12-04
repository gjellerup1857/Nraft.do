import { h } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';

export interface LinkRenameModalProps {
  open: boolean;
  initialTitle: string;
  initialDescription: string;
  onConfirm: (title: string, description: string) => void;
  onClose: () => void;
}

/**
 * 連結卡片「重新命名」彈窗（1:1 還原附圖 5，採原生 <dialog> showModal 與無障礙焦點管理）
 */
export function LinkRenameModal({
  open,
  initialTitle,
  initialDescription,
  onConfirm,
  onClose,
}: LinkRenameModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const pressedOutsideRef = useRef(false);

  const [title, setTitle] = useState(initialTitle);
  const [description, setDescription] = useState(initialDescription);

  useEffect(() => {
    if (open) {
      setTitle(initialTitle);
      setDescription(initialDescription);
    }
  }, [open, initialTitle, initialDescription]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;

    if (open) {
      try {
        if (!dlg.open) {
          if (typeof dlg.showModal === 'function') {
            dlg.showModal();
          } else {
            dlg.setAttribute('open', '');
          }
        }
      } catch {
        dlg.setAttribute('open', '');
      }
      requestAnimationFrame(() => {
        const input = titleInputRef.current;
        if (input) {
          input.focus();
          input.select();
        }
      });
    } else if (dlg.open || dlg.hasAttribute('open')) {
      try {
        if (typeof dlg.close === 'function') {
          dlg.close();
        } else {
          dlg.removeAttribute('open');
        }
      } catch {
        dlg.removeAttribute('open');
      }
    }
  }, [open]);

  if (!open) return null;

  const isPointerOutside = (e: PointerEvent, dlg: HTMLDialogElement) => {
    const rect = dlg.getBoundingClientRect();
    return (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    );
  };

  const handleSubmit = (e: Event) => {
    e.preventDefault();
    onConfirm(title.trim(), description.trim());
  };

  return (
    <dialog
      ref={dialogRef}
      class="nui-link-rename-dialog"
      data-testid="link-rename-modal"
      aria-labelledby="nui-link-rename-title"
      {...({ closedby: 'any' } as any)}
      onClose={(e) => {
        const dlg = e.currentTarget as HTMLDialogElement;
        dlg.returnValue = '';
        onClose();
      }}
      onPointerDown={(e) => {
        const dlg = e.currentTarget as HTMLDialogElement;
        pressedOutsideRef.current = isPointerOutside(e as unknown as PointerEvent, dlg);
      }}
      onPointerUp={(e) => {
        const dlg = e.currentTarget as HTMLDialogElement;
        if (pressedOutsideRef.current && isPointerOutside(e as unknown as PointerEvent, dlg)) {
          onClose();
        }
        pressedOutsideRef.current = false;
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div class="nui-link-rename-dialog__box">
        <div class="nui-link-rename-dialog__header">
          <h1 id="nui-link-rename-title" class="nui-link-rename-dialog__title">
            重新命名
          </h1>
          <button
            type="button"
            class="nui-link-rename-dialog__close"
            data-testid="link-rename-close-btn"
            aria-label="關閉重新命名視窗"
            title="關閉"
            onClick={onClose}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <form class="nui-link-rename-dialog__form" onSubmit={handleSubmit}>
          <input
            ref={titleInputRef}
            type="text"
            class="nui-link-rename-dialog__input nui-link-rename-dialog__input--title"
            data-testid="link-rename-title-input"
            aria-label="連結標題"
            placeholder="連結標題"
            autoFocus
            value={title}
            onInput={(e) => setTitle((e.target as HTMLInputElement).value)}
          />
          <input
            type="text"
            class="nui-link-rename-dialog__input nui-link-rename-dialog__input--desc"
            data-testid="link-rename-desc-input"
            aria-label="連結描述"
            placeholder="新增描述（選填）"
            value={description}
            onInput={(e) => setDescription((e.target as HTMLInputElement).value)}
          />
          <button
            type="submit"
            class="nui-link-rename-dialog__submit"
            data-testid="link-rename-submit-btn"
          >
            重新命名
          </button>
        </form>
      </div>
    </dialog>
  );
}
