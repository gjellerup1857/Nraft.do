import { h, render } from 'preact';
import { Block, BlockType, Document, Folder, WorkspaceMeta, DocSummary } from '../../types';
import {
  activeView,
  sidebarCollapsed,
  activeFolderId,
  activeTag,
  searchQuery,
  openTabs,
  activeTabId,
  showFormatPanel,
  showOutlineSidebar,
  showHistoryPanel,
  showExportModal,
  showWorkspaceMembersModal,
  showWorkspaceSettingsModal,
  showShareModal,
  activeBlockIndex,
  appTheme,
  appAccentColor,
} from '../../state/ui';
import {
  workspaceMeta,
  currentDoc,
  currentDocRole,
  docBreadcrumbs,
  isSaving,
  lastSavedAt,
} from '../../state/docs';

// Happy-DOM Polyfills
if (typeof document !== 'undefined' && !document.execCommand) {
  document.execCommand = () => true;
}
if (typeof window !== 'undefined' && !window.prompt) {
  window.prompt = () => null;
}

/**
 * 重設所有全域 Signals 到初始預設值，保證測試隔離獨立
 */
export function resetGlobalSignals() {
  activeView.value = 'explorer';
  sidebarCollapsed.value = false;
  activeFolderId.value = 'all';
  activeTag.value = null;
  searchQuery.value = '';
  openTabs.value = [{ id: 'tab-all', title: '所有文件', type: 'all', closable: false }];
  activeTabId.value = 'tab-all';
  showFormatPanel.value = true;
  showOutlineSidebar.value = true;
  showHistoryPanel.value = false;
  showExportModal.value = false;
  showWorkspaceMembersModal.value = false;
  showWorkspaceSettingsModal.value = false;
  showShareModal.value = false;
  activeBlockIndex.value = 0;
  appTheme.value = 'dark';
  appAccentColor.value = '#2eb88a';

  workspaceMeta.value = null;
  currentDoc.value = null;
  currentDocRole.value = 'owner';
  docBreadcrumbs.value = [];
  isSaving.value = false;
  lastSavedAt.value = null;
}

export function createMockBlock(partial?: Partial<Block>): Block {
  return {
    id: partial?.id || `blk-${Math.random().toString(36).substring(2, 9)}`,
    type: partial?.type || 'paragraph',
    content: partial?.content ?? '',
    meta: partial?.meta || {},
  };
}

export function createMockDocument(partial?: Partial<Document>): Document {
  return {
    id: partial?.id || `doc-${Math.random().toString(36).substring(2, 9)}`,
    title: partial?.title ?? '測試文件',
    workspaceId: partial?.workspaceId || 'ws-default',
    folderId: partial?.folderId || '',
    blocks: partial?.blocks || [createMockBlock({ content: '初始段落內容' })],
    createdAt: partial?.createdAt || Date.now(),
    updatedAt: partial?.updatedAt || Date.now(),
    coverImage: partial?.coverImage,
    icon: partial?.icon,
    pageStyle: partial?.pageStyle || { fullWidth: false, fontFamily: 'System', theme: 'default' },
  };
}

export function createMockWorkspaceMeta(partial?: Partial<WorkspaceMeta>): WorkspaceMeta {
  return {
    workspaceId: partial?.workspaceId || 'ws-default',
    name: partial?.name || '預設工作區',
    folders: partial?.folders || [
      { id: 'f-1', name: '專案資料夾', parentId: '', order: 1 },
      { id: 'f-2', name: '會議紀錄', parentId: '', order: 2 },
    ],
    docMeta: partial?.docMeta || {
      'doc-1': {
        id: 'doc-1',
        title: '產品規格書',
        folderId: 'f-1',
        workspaceId: 'ws-default',
        updatedAt: Date.now(),
        order: 1,
      },
      'doc-2': {
        id: 'doc-2',
        title: '架構設計指南',
        folderId: 'f-1',
        workspaceId: 'ws-default',
        updatedAt: Date.now(),
        order: 2,
      },
    },
    members: partial?.members || [],
    settings: partial?.settings || ({} as any),
  };
}

export function mountTestComponent(vnode: any) {
  const container = document.createElement('div');
  container.className = 'test-mount-container';
  document.body.appendChild(container);
  render(vnode, container);

  return {
    container,
    unmount: () => {
      render(null, container);
      container.remove();
    },
  };
}

export function getEditableElement(container: HTMLElement): HTMLDivElement {
  const editable = (container.querySelector('[contenteditable="true"]') ||
    container.querySelector('.nraft-block-item__content')) as HTMLDivElement;
  if (!editable) {
    throw new Error('未找到 contentEditable 元素');
  }
  return editable;
}

export const waitNextTick = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));

export function setCaretPosition(element: HTMLElement, offset: number) {
  element.focus();
  const range = document.createRange();
  const sel = window.getSelection();
  if (!sel) return;

  if (element.childNodes.length > 0) {
    const textNode = element.firstChild || element;
    const len = (textNode.textContent || '').length;
    range.setStart(textNode, Math.min(offset, len));
    range.setEnd(textNode, Math.min(offset, len));
  } else {
    range.setStart(element, 0);
    range.setEnd(element, 0);
  }

  sel.removeAllRanges();
  sel.addRange(range);
}

export function setSelectionRange(element: HTMLElement, startOffset: number, endOffset: number) {
  element.focus();
  const range = document.createRange();
  const sel = window.getSelection();
  if (!sel) return;

  if (element.childNodes.length > 0) {
    const textNode = element.firstChild || element;
    const len = (textNode.textContent || '').length;
    range.setStart(textNode, Math.min(startOffset, len));
    range.setEnd(textNode, Math.min(endOffset, len));
  } else {
    range.setStart(element, 0);
    range.setEnd(element, 0);
  }

  sel.removeAllRanges();
  sel.addRange(range);
}
