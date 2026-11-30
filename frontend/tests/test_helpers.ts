import { h, render } from 'preact';
import { Block, BlockType, Document } from '../src/types';

// 確保 Happy-DOM 環境中有 document.execCommand 與 window.prompt 方法
if (typeof document !== 'undefined' && !document.execCommand) {
  document.execCommand = () => true;
}
if (typeof window !== 'undefined' && !window.prompt) {
  window.prompt = () => null;
}
if (typeof window !== 'undefined' && window.HTMLElement) {
  ['ondrag', 'ondragstart', 'ondragend', 'ondragover', 'ondragenter', 'ondragleave', 'ondrop'].forEach((evt) => {
    if (!(evt in window.HTMLElement.prototype)) {
      (window.HTMLElement.prototype as any)[evt] = null;
    }
  });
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
    id: partial?.id || 'doc-test-1',
    title: partial?.title || '測試文件',
    workspaceId: partial?.workspaceId || 'ws-default',
    folderId: partial?.folderId || '',
    coverUrl: partial?.coverUrl,
    blocks: partial?.blocks || [createMockBlock({ content: '首段文字' })],
    createdAt: partial?.createdAt || Date.now(),
    updatedAt: partial?.updatedAt || Date.now(),
    ...(partial || {}),
  };
}

export function mountComponent(vnode: any) {
  const container = document.createElement('div');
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

export const waitNextTick = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 模擬在 contentEditable 上設定 Selection 游標
 */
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

/**
 * 模擬在 contentEditable 上設定反白選取文字範圍 (Selection not collapsed)
 */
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
