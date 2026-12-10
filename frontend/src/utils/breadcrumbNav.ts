import { DocSummary, Document, Folder } from '../types';
import {
  BreadcrumbItem,
  buildAncestryBreadcrumbs,
  dedupeBreadcrumbs,
  normalizeFolderId,
} from '../state/docs';
import { ActiveView } from '../state/ui';
import { cleanActiveFolders, getAncestorFolderIds } from './folderUtils';

export type ParentHierarchyTarget =
  | { type: 'doc'; docId: string; nextBreadcrumbs: BreadcrumbItem[] }
  | { type: 'folder'; folderId: string }
  | { type: 'all' }
  | { type: 'exit-shared' }
  | null;

export interface ResolveParentHierarchyInput {
  activeView: ActiveView;
  activeFolderId: string;
  currentDoc: Pick<Document, 'id' | 'folderId' | 'parentDocId'> | null;
  docBreadcrumbs: BreadcrumbItem[];
  folders?: Folder[];
  docMeta?: Record<string, DocSummary>;
  isSharedDocView: boolean;
  isAuthenticated: boolean;
}

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'submit',
  'reset',
  'checkbox',
  'radio',
  'file',
  'image',
  'range',
  'color',
  'hidden',
]);

/**
 * 判斷事件目標或當前焦點是否位於可編輯文字控制項中。
 * 編輯文字時保留系統原生 Cmd+ArrowLeft（游標移至行首）行為，不搶佔快捷鍵。
 */
export function isEditableKeyboardTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as HTMLElement;
  const tag = (el.tagName || '').toUpperCase();

  if (tag === 'TEXTAREA') {
    const ta = el as HTMLTextAreaElement;
    return !ta.readOnly && !ta.disabled;
  }
  if (tag === 'SELECT') {
    return !(el as HTMLSelectElement).disabled;
  }
  if (tag === 'INPUT') {
    const inp = el as HTMLInputElement;
    const inputType = (inp.type || 'text').toLowerCase();
    if (NON_TEXT_INPUT_TYPES.has(inputType)) return false;
    return !inp.readOnly && !inp.disabled;
  }

  if (el.isContentEditable === true) {
    return true;
  }
  if (typeof el.getAttribute === 'function') {
    const attr = el.getAttribute('contenteditable');
    if (attr !== null && attr.toLowerCase() !== 'false') {
      return true;
    }
  }
  if (typeof el.closest === 'function') {
    const editableAncestor = el.closest('[contenteditable]') as HTMLElement | null;
    if (editableAncestor) {
      const attr = (editableAncestor.getAttribute('contenteditable') || '').toLowerCase();
      if (attr !== 'false') {
        return true;
      }
    }
  }
  return false;
}

/**
 * 判斷是否為「返回上一層」鍵盤快捷鍵：
 * - macOS：Command + ArrowLeft（metaKey + ArrowLeft）
 * - 非 macOS：Alt + ArrowLeft（亦相容 metaKey + ArrowLeft）
 */
export function isHierarchyBackShortcut(
  e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing'>,
  platform?: string
): boolean {
  if (e.isComposing || e.key !== 'ArrowLeft' || e.ctrlKey || e.shiftKey) {
    return false;
  }
  if (e.metaKey && !e.altKey) {
    return true;
  }
  const plat = (
    platform ??
    (typeof navigator !== 'undefined' ? navigator.platform || navigator.userAgent || '' : '')
  ).toLowerCase();
  const isMac = /mac|iphone|ipad|ipod/.test(plat);
  if (!isMac && e.altKey && !e.metaKey) {
    return true;
  }
  return false;
}

/**
 * 依據頂部麵包屑呈現的資訊階層架構，計算按下「返回上一層」時應跳轉的目標節點：
 * 1. 編輯器子文件 -> 上一層父文件（截斷麵包屑）
 * 2. 編輯器頂層文件（隸屬資料夾） -> 所屬資料夾畫面（例如「產品開發」）
 * 3. 編輯器頂層文件（未分類） -> 「所有文件」
 * 4. 檔案總管子資料夾 -> 父資料夾 -> 「所有文件」
 * 5. 其他子視圖（tasks / calendar / shared / graph / mindmap / trash / tag） -> 「所有文件」
 * 6. 公開分享檢視：有公開祖先則回父文件；已登入跨空間頂層退出分享回工作區；未登入頂層回 null
 */
export function resolveParentHierarchyTarget(
  input: ResolveParentHierarchyInput
): ParentHierarchyTarget {
  const {
    activeView,
    activeFolderId,
    currentDoc,
    docBreadcrumbs,
    folders = [],
    docMeta = {},
    isSharedDocView,
    isAuthenticated,
  } = input;

  const activeFolders = cleanActiveFolders(folders);
  const activeFolderIds = new Set(activeFolders.map((f) => f.id));

  if (activeView === 'editor' && currentDoc?.id) {
    let crumbs = dedupeBreadcrumbs(docBreadcrumbs, currentDoc.id, isSharedDocView ? undefined : docMeta);
    if (crumbs.length === 0 && !isSharedDocView) {
      crumbs = buildAncestryBreadcrumbs(currentDoc.id, docMeta, currentDoc);
    }

    if (crumbs.length > 0) {
      const parentCrumb = crumbs[crumbs.length - 1];
      return {
        type: 'doc',
        docId: parentCrumb.id,
        nextBreadcrumbs: crumbs.slice(0, -1),
      };
    }

    if (isSharedDocView) {
      return isAuthenticated ? { type: 'exit-shared' } : null;
    }

    const metaFolderId = normalizeFolderId(docMeta[currentDoc.id]?.folderId);
    const docFolderId = normalizeFolderId(currentDoc.folderId);
    const effectiveFolderId = metaFolderId || docFolderId;
    if (effectiveFolderId && activeFolderIds.has(effectiveFolderId)) {
      return { type: 'folder', folderId: effectiveFolderId };
    }
    return { type: 'all' };
  }

  if (!isAuthenticated) {
    return null;
  }

  if (activeView === 'explorer') {
    const curr = (activeFolderId || '').trim();
    if (!curr || curr === 'all') {
      return null;
    }
    if (curr === 'trash' || curr === 'folder-root' || curr.startsWith('tag:')) {
      return { type: 'all' };
    }
    if (activeFolderIds.has(curr)) {
      const ancestors = getAncestorFolderIds(activeFolders, curr);
      if (ancestors.length > 0) {
        return { type: 'folder', folderId: ancestors[ancestors.length - 1] };
      }
    }
    return { type: 'all' };
  }

  if (['tasks', 'calendar', 'shared', 'graph', 'mindmap'].includes(activeView)) {
    return { type: 'all' };
  }

  return null;
}
