import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import '../test_helpers';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { BubbleToolbar } from '../../src/components/Editor/BubbleToolbar';
import {
  HIGHLIGHT_PALETTE,
  applyHighlightToSelection,
  applyInlineCommentToSelection,
  renderInlineMarkdown,
  serializeDomToMarkdown,
  stripInlineMarkdown,
} from '../../src/utils/inlineMarkdown';
import { showFormatPanel, isSharedDocView, activeBlockIndex } from '../../src/state/ui';
import { mountComponent, waitNextTick } from '../test_helpers';
import type { Document } from '../../src/types';

function makeTestDoc(blocks: Document['blocks'], title = '浮動工具列與多色螢光測試'): Document {
  return {
    id: 'doc-bubble-20261124',
    workspaceId: 'ws-default',
    folderId: '',
    title,
    blocks,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

function mockRangeRect(range: Range, rect = { left: 120, top: 220, width: 88, height: 20 }) {
  Object.defineProperty(range, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      ...rect,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => ({}),
    }),
  });
}

describe('2026-11-24 新增需求實證：浮動選取工具列、15 色螢光標示與快捷鍵氣泡提示', () => {
  let unmountFn: (() => void) | null = null;
  let editorHostContainer: HTMLDivElement | null = null;

  beforeEach(() => {
    isSharedDocView.value = false;
    showFormatPanel.value = false;
    activeBlockIndex.value = 0;
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    if (editorHostContainer) {
      render(null, editorHostContainer);
      editorHostContainer.remove();
      editorHostContainer = null;
    }
    window.getSelection()?.removeAllRanges();
    vi.restoreAllMocks();
  });

  it('TC-SELECTION-01: 單一區塊反選文字時於上方出現浮動工具列，取消選取時立刻消失', async () => {
    const doc = makeTestDoc([
      { id: 'b1', type: 'paragraph', content: '非常感謝妳撥空寫了這麼豐富的流水帳' },
    ]);

    editorHostContainer = document.createElement('div');
    document.body.appendChild(editorHostContainer);
    render(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        canEdit: true,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: async (t) => makeTestDoc([], t),
      }),
      editorHostContainer
    );
    await waitNextTick(40);

    const editable = editorHostContainer.querySelector('.nraft-block-item__paragraph') as HTMLElement;
    const textNode = editable.firstChild as Text;
    expect(textNode).toBeTruthy();

    const range = document.createRange();
    range.setStart(textNode, 7);
    range.setEnd(textNode, 15);
    mockRangeRect(range);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await waitNextTick(25);

    const toolbar = editorHostContainer.querySelector('.nraft-bubble-toolbar');
    expect(toolbar).not.toBeNull();
    expect(toolbar?.getAttribute('role')).toBe('toolbar');

    // 取消文字選取後應立刻隱藏工具列
    sel.removeAllRanges();
    document.dispatchEvent(new Event('selectionchange'));
    await waitNextTick(25);
    expect(editorHostContainer.querySelector('.nraft-bubble-toolbar')).toBeNull();
  });

  it('TC-SELECTION-02: 直接選擇整個區塊或跨區塊選取時，絕不彈出反白文字工具列', async () => {
    const doc = makeTestDoc([
      { id: 'b1', type: 'paragraph', content: '第一段可編輯內容文字' },
      { id: 'b2', type: 'paragraph', content: '第二段可編輯內容文字' },
    ]);

    editorHostContainer = document.createElement('div');
    document.body.appendChild(editorHostContainer);
    render(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        canEdit: true,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: async (t) => makeTestDoc([], t),
      }),
      editorHostContainer
    );
    await waitNextTick(40);

    const editables = editorHostContainer.querySelectorAll('.nraft-block-item__paragraph');
    const firstText = editables[0].firstChild as Text;
    const secondText = editables[1].firstChild as Text;

    // 1. 跨兩個區塊的文字反白，視為區塊級選取，不應出現浮動條
    const crossRange = document.createRange();
    crossRange.setStart(firstText, 2);
    crossRange.setEnd(secondText, 4);
    mockRangeRect(crossRange);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(crossRange);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await waitNextTick(25);
    expect(editorHostContainer.querySelector('.nraft-bubble-toolbar')).toBeNull();

    // 2. 先正常反選第一塊單一文字使工具列出現，再點擊六圓點選取整個區塊時工具列應立刻消失
    const singleRange = document.createRange();
    singleRange.setStart(firstText, 0);
    singleRange.setEnd(firstText, 4);
    mockRangeRect(singleRange);
    sel.removeAllRanges();
    sel.addRange(singleRange);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await waitNextTick(25);
    expect(editorHostContainer.querySelector('.nraft-bubble-toolbar')).not.toBeNull();

    const handle = editorHostContainer.querySelector('.nraft-block-item__handle') as HTMLElement;
    handle.click();
    await waitNextTick(25);
    expect(editorHostContainer.querySelector('.nraft-bubble-toolbar')).toBeNull();
  });

  it('TC-TOOLTIP-03: 按鈕懸停即時顯示白色快捷鍵氣泡 (B / I / 新增評論 • ⌘ ⇧ M)，且無重複原生 title', async () => {
    const { container, unmount } = mountComponent(
      h(BubbleToolbar, {
        coords: { x: 240, y: 200 },
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const buttons = Array.from(container.querySelectorAll('button'));
    buttons.forEach((b) => {
      expect(b.hasAttribute('title')).toBe(false);
    });

    const boldBtn = container.querySelector('button[aria-label*="粗體"]') as HTMLButtonElement;
    boldBtn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await waitNextTick(10);
    let tip = container.querySelector('[role="tooltip"]');
    expect(tip?.textContent).toMatch(/(⌘|Ctrl)\sB/);

    const italicBtn = container.querySelector('button[aria-label*="斜體"]') as HTMLButtonElement;
    boldBtn.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    italicBtn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await waitNextTick(10);
    tip = container.querySelector('[role="tooltip"]');
    expect(tip?.textContent).toMatch(/(⌘|Ctrl)\sI/);

    const commentBtn = container.querySelector('button[aria-label*="新增評論"]') as HTMLButtonElement;
    italicBtn.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    commentBtn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await waitNextTick(10);
    tip = container.querySelector('[role="tooltip"]');
    expect(tip?.textContent).toContain('新增評論');
    expect(tip?.textContent).toMatch(/(⌘|Ctrl)\s⇧\sM/);

    // Esc 鍵可關閉顯示中的 Tooltip (WCAG 1.4.13 Dismissible)
    commentBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await waitNextTick(10);
    expect(container.querySelector('[role="tooltip"]')).toBeNull();
  });

  it('TC-HIGHLIGHT-04: 點擊螢光標示展開 15 色色票列，支援多色螢光標記、部分清除與雙向持久化渲染', () => {
    expect(HIGHLIGHT_PALETTE.length).toBe(15);

    // 建立真實 contentEditable 容器與選區
    const host = document.createElement('div');
    host.setAttribute('contenteditable', 'true');
    host.textContent = '這麼豐富的流水帳筆記內容';
    document.body.appendChild(host);

    let inputFired = 0;
    host.addEventListener('input', () => inputFired++);

    const textNode = host.firstChild as Text;
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 8); // "這麼豐富的流水帳"
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    // 套用柔和黃色 (#fef08a)
    applyHighlightToSelection('yellow', range);
    expect(inputFired).toBeGreaterThanOrEqual(1);
    const yellowMark = host.querySelector('mark.nraft-inline-mark');
    expect(yellowMark?.textContent).toBe('這麼豐富的流水帳');
    expect(serializeDomToMarkdown(host)).toBe('==這麼豐富的流水帳==筆記內容');

    // 切換成柔和蜜桃粉 (rose)
    const activeMarkRange = window.getSelection()!.getRangeAt(0);
    applyHighlightToSelection('rose', activeMarkRange);
    const roseMark = host.querySelector('mark.nraft-inline-mark--rose');
    expect(roseMark?.getAttribute('data-hl')).toBe('rose');
    const mdRose = serializeDomToMarkdown(host);
    expect(mdRose).toBe('==[hl:rose]這麼豐富的流水帳==筆記內容');

    // 驗證 renderInlineMarkdown 與 stripInlineMarkdown 無損還原與清除
    const rendered = renderInlineMarkdown(mdRose);
    expect(rendered).toContain('<mark class="nraft-inline-mark nraft-inline-mark--rose" data-hl="rose">這麼豐富的流水帳</mark>');
    expect(stripInlineMarkdown(mdRose)).toBe('這麼豐富的流水帳筆記內容');

    // 部分取消底色：僅清除中間「豐富的」3 字
    const roseTextNode = roseMark!.firstChild as Text;
    const innerRange = document.createRange();
    innerRange.setStart(roseTextNode, 2);
    innerRange.setEnd(roseTextNode, 5);
    sel.removeAllRanges();
    sel.addRange(innerRange);
    applyHighlightToSelection('none', innerRange);
    expect(serializeDomToMarkdown(host)).toBe('==[hl:rose]這麼==豐富的==[hl:rose]流水帳==筆記內容');

    host.remove();
  });

  it('TC-SHORTCUT-05: 編輯器內反選文字支援 ⌘ B / ⌘ I / ⌘ ⇧ X / ⌘ E 與 ⌘ ⇧ M 開啟評論並保存', async () => {
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true);
    let lastSaved: Document | null = null;
    const doc = makeTestDoc([
      { id: 'b1', type: 'paragraph', content: '測試行內快捷鍵與評論持久化' },
    ]);

    editorHostContainer = document.createElement('div');
    document.body.appendChild(editorHostContainer);
    render(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        canEdit: true,
        onSave: (d) => {
          lastSaved = d;
        },
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: async (t) => makeTestDoc([], t),
      }),
      editorHostContainer
    );
    await waitNextTick(40);

    const editable = editorHostContainer.querySelector('.nraft-block-item__paragraph') as HTMLElement;
    editable.focus();
    const textNode = editable.firstChild as Text;
    const range = document.createRange();
    range.setStart(textNode, 2);
    range.setEnd(textNode, 7); // "行內快捷鍵"
    mockRangeRect(range);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    // ⌘ B 雙向切換粗體（第 1 次套用 <strong>，第 2 次移除）
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', metaKey: true, bubbles: true, cancelable: true }));
    expect(editable.querySelector('strong.nraft-inline-bold')?.textContent).toBe('行內快捷鍵');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', metaKey: true, bubbles: true, cancelable: true }));
    expect(editable.querySelector('strong.nraft-inline-bold')).toBeNull();

    // ⌘ I 雙向切換斜體
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', metaKey: true, bubbles: true, cancelable: true }));
    expect(editable.querySelector('em.nraft-inline-italic')?.textContent).toBe('行內快捷鍵');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', metaKey: true, bubbles: true, cancelable: true }));
    expect(editable.querySelector('em.nraft-inline-italic')).toBeNull();

    // ⌘ ⇧ X 雙向切換刪除線
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'x', metaKey: true, shiftKey: true, bubbles: true, cancelable: true })
    );
    expect(editable.querySelector('del.nraft-inline-del')?.textContent).toBe('行內快捷鍵');
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'x', metaKey: true, shiftKey: true, bubbles: true, cancelable: true })
    );
    expect(editable.querySelector('del.nraft-inline-del')).toBeNull();

    // ⌘ E 包裹成行內程式碼
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', metaKey: true, bubbles: true, cancelable: true }));
    expect(editable.querySelector('code.nraft-inline-code')?.textContent).toBe('行內快捷鍵');

    // 重新選回純文字節點，觸發 ⌘ ⇧ M 直接彈出評論輸入框並保存評論
    const cleanText = Array.from(editable.childNodes).find((n) => n.nodeType === Node.TEXT_NODE) as Text;
    const cmtRange = document.createRange();
    cmtRange.setStart(cleanText, 0);
    cmtRange.setEnd(cleanText, 2);
    mockRangeRect(cmtRange);
    sel.removeAllRanges();
    sel.addRange(cmtRange);

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'm', metaKey: true, shiftKey: true, bubbles: true, cancelable: true })
    );
    await waitNextTick(30);

    const cmtTextarea = editorHostContainer.querySelector('.comment-native-textarea') as HTMLTextAreaElement;
    expect(cmtTextarea).not.toBeNull();
    cmtTextarea.value = '請確認此段用語精準度';
    cmtTextarea.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick(15);

    const submitBtn = editorHostContainer.querySelector('.comment-submit-btn') as HTMLButtonElement;
    submitBtn.click();
    await waitNextTick(700);

    expect(lastSaved?.blocks[0].meta?.comments?.length).toBe(1);
    expect(lastSaved?.blocks[0].meta?.comments?.[0].content).toBe('請確認此段用語精準度');
  });

  it('TC-COMMENT-EDGE-06: 跨 <strong> 格式標籤選取文字套用行內評論時，原地抽換絕不重複字詞或插錯至段落開頭', () => {
    const host = document.createElement('div');
    host.setAttribute('contenteditable', 'true');
    host.innerHTML = '非常<strong class="nraft-inline-bold">感謝妳</strong>撥空寫筆記';
    document.body.appendChild(host);

    const strongText = host.querySelector('strong')!.firstChild as Text;
    const tailText = host.lastChild as Text;
    const crossRange = document.createRange();
    crossRange.setStart(strongText, 1); // "謝妳"
    crossRange.setEnd(tailText, 3); // "撥空寫"

    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(crossRange);

    applyInlineCommentToSelection('cmt-cross-1', '跨標籤評論測試', crossRange);

    // 確認純文字總長度與順序嚴格維持「非常感謝妳撥空寫筆記」，無任何重複文字
    expect(host.textContent).toBe('非常感謝妳撥空寫筆記');
    const cmtMark = host.querySelector('mark.nraft-inline-comment') as HTMLElement;
    expect(cmtMark).not.toBeNull();
    expect(cmtMark.textContent).toBe('謝妳撥空寫');
    expect(cmtMark.previousSibling?.textContent).toBe('感');
    expect(serializeDomToMarkdown(host)).toBe('非常**感**@{cmt:cmt-cross-1|謝妳撥空寫}筆記');

    host.remove();
  });
});
