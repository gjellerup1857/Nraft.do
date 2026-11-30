import { describe, it, expect, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { Document } from '../../src/types';
import {
  createMockBlock,
  createMockDocument,
  mountComponent,
  setCaretPosition,
  waitNextTick,
} from '../test_helpers';

function dispatchRealBackspaceOnFocusedTarget(fallbackTarget: EventTarget = window) {
  const active = (document.activeElement as HTMLElement | null) || null;
  const target: EventTarget = active && active !== document.body ? active : fallbackTarget;
  const ev = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true });
  target.dispatchEvent(ev);
  return ev;
}

describe('Tier 1 - F3 列表開頭退回段落後再按 Backspace 合併回歸測試', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-LIST-BS-01: 無序清單從開頭按 Backspace 退回段落後，應立即保留焦點於新段落開頭；再按 Backspace 應併入上一區塊而非刪除整塊', async () => {
    let savedDoc: Document | null = null;
    const doc = createMockDocument({
      blocks: [
        createMockBlock({ id: 'blk-1', type: 'list', content: '探索 (Explore)', meta: { ordered: true, orderIndex: 1 } }),
        createMockBlock({ id: 'blk-2', type: 'list', content: '規劃 (Plan)', meta: { ordered: false } }),
        createMockBlock({ id: 'blk-3', type: 'list', content: '執行 (Execute)', meta: { ordered: false } }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        canEdit: true,
        onSave: (d) => {
          savedDoc = d;
        },
        onDocLinkClick: () => {},
        onQuickCreateDoc: async () => doc,
      })
    );
    unmountFn = unmount;
    await waitNextTick(30);

    const row2 = container.querySelector('#block-blk-2') as HTMLElement;
    const listEditable = row2.querySelector('.nraft-block-item__list-content') as HTMLElement;
    expect(listEditable).not.toBeNull();
    setCaretPosition(listEditable, 0);

    // 1. 第一次 Backspace：刪除無序清單項目符號，退回為普通段落
    const firstEv = dispatchRealBackspaceOnFocusedTarget(window);
    expect(firstEv.defaultPrevented).toBe(true);
    await waitNextTick(5);

    const paragraphEditable = container.querySelector('#block-blk-2 .nraft-block-item__paragraph') as HTMLElement | null;
    expect(paragraphEditable).not.toBeNull();
    expect(paragraphEditable?.textContent).toBe('規劃 (Plan)');
    // 核心斷言：焦點不得退回 document.body，必須留在新掛載的 paragraph 上
    expect(document.activeElement).toBe(paragraphEditable);

    // 2. 第二次 Backspace（未經過 16ms 動畫幀亦或正常間隔）：應將文字合併接入上一塊，不得整塊刪除
    const secondEv = dispatchRealBackspaceOnFocusedTarget(window);
    expect(secondEv.defaultPrevented).toBe(true);
    await waitNextTick(600);

    const remainingRows = Array.from(container.querySelectorAll('.nraft-block-row'));
    expect(remainingRows.length).toBe(2);
    expect(savedDoc?.blocks.length).toBe(2);
    expect(savedDoc?.blocks[0].content).toBe('探索 (Explore)規劃 (Plan)');
    expect(savedDoc?.blocks[1].content).toBe('執行 (Execute)');
  });

  it('TC-LIST-BS-02: 有序清單從開頭按 Backspace 退回段落後，再按 Backspace 應併入上一區塊並同步保留焦點於銜接處', async () => {
    let savedDoc: Document | null = null;
    const doc = createMockDocument({
      blocks: [
        createMockBlock({ id: 'ord-1', type: 'list', content: '第一步', meta: { ordered: true, orderIndex: 1 } }),
        createMockBlock({ id: 'ord-2', type: 'list', content: '第二步', meta: { ordered: true, orderIndex: 2 } }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        canEdit: true,
        onSave: (d) => {
          savedDoc = d;
        },
        onDocLinkClick: () => {},
        onQuickCreateDoc: async () => doc,
      })
    );
    unmountFn = unmount;
    await waitNextTick(30);

    const row2 = container.querySelector('#block-ord-2') as HTMLElement;
    const ordEditable = row2.querySelector('.nraft-block-item__list-content') as HTMLElement;
    setCaretPosition(ordEditable, 0);

    // 第一次 Backspace：去除有序編號
    dispatchRealBackspaceOnFocusedTarget(window);
    await waitNextTick(40);

    const paragraphEditable = container.querySelector('#block-ord-2 .nraft-block-item__paragraph') as HTMLElement | null;
    expect(paragraphEditable).not.toBeNull();
    expect(document.activeElement).toBe(paragraphEditable);

    // 第二次 Backspace：向上併入「第一步」
    dispatchRealBackspaceOnFocusedTarget(window);
    await waitNextTick(5);

    // 即使剛合併完 5ms 內，焦點也必須已落於合併後的「第一步第二步」，不得丟給 document.body
    const mergedEditable = container.querySelector('#block-ord-1 [contenteditable="true"]') as HTMLElement | null;
    expect(document.activeElement).toBe(mergedEditable);

    await waitNextTick(600);
    expect(savedDoc?.blocks.length).toBe(1);
    expect(savedDoc?.blocks[0].content).toBe('第一步第二步');
  });

  it('TC-LIST-BS-03: 包含行內樣式之清單退回段落再合併，內容完整不丟失且不被誤刪', async () => {
    let savedDoc: Document | null = null;
    const doc = createMockDocument({
      blocks: [
        createMockBlock({ id: 'p-top', type: 'paragraph', content: '結論：' }),
        createMockBlock({ id: 'l-rich', type: 'list', content: '**重點**說明', meta: { ordered: false } }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        canEdit: true,
        onSave: (d) => {
          savedDoc = d;
        },
        onDocLinkClick: () => {},
        onQuickCreateDoc: async () => doc,
      })
    );
    unmountFn = unmount;
    await waitNextTick(30);

    const listEditable = container.querySelector('#block-l-rich .nraft-block-item__list-content') as HTMLElement;
    setCaretPosition(listEditable, 0);

    dispatchRealBackspaceOnFocusedTarget(window);
    await waitNextTick(5);
    expect(document.activeElement).toBe(container.querySelector('#block-l-rich .nraft-block-item__paragraph'));

    dispatchRealBackspaceOnFocusedTarget(window);
    await waitNextTick(600);

    expect(savedDoc?.blocks.length).toBe(1);
    expect(savedDoc?.blocks[0].content).toBe('結論：**重點**說明');
  });

  it('TC-LIST-BS-04: 焦點意外停留在 document.body 且無多選區塊時，按 Backspace 不得誤刪有內容的文字區塊', async () => {
    let savedDoc: Document | null = null;
    const doc = createMockDocument({
      blocks: [
        createMockBlock({ id: 'safe-1', type: 'paragraph', content: '重要內文不可誤刪' }),
        createMockBlock({ id: 'safe-empty', type: 'paragraph', content: '' }),
        createMockBlock({ id: 'safe-div', type: 'divider', content: '' }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        canEdit: true,
        onSave: (d) => {
          savedDoc = d;
        },
        onDocLinkClick: () => {},
        onQuickCreateDoc: async () => doc,
      })
    );
    unmountFn = unmount;
    await waitNextTick(30);

    // 點擊第一個有內容的段落使其成為 currentSelectedBlockIdx，隨後刻意失焦到 document.body
    const row0 = container.querySelector('#block-safe-1') as HTMLElement;
    row0.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    row0.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    (document.activeElement as HTMLElement | null)?.blur?.();
    await waitNextTick(15);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
    await waitNextTick(600);

    // 有文字的區塊不該被靜默整塊刪除
    expect(container.querySelector('#block-safe-1')).not.toBeNull();
    expect(savedDoc).toBeNull();

    // 而分隔線（非文字區塊）無輸入框且為當前選中塊時仍允許 Backspace 刪除
    const divRow = container.querySelector('#block-safe-div') as HTMLElement;
    divRow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    divRow.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await waitNextTick(15);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
    await waitNextTick(50);

    expect(container.querySelector('#block-safe-div')).toBeNull();
  });

  it('TC-LIST-BS-05: 空白清單項目按 Backspace 退回空段落並維持焦點，再按 Backspace 移除該空塊並聚焦上一塊末尾', async () => {
    let savedDoc: Document | null = null;
    const doc = createMockDocument({
      blocks: [
        createMockBlock({ id: 'top-p', type: 'paragraph', content: '第一段' }),
        createMockBlock({ id: 'empty-li', type: 'list', content: '', meta: { ordered: false } }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        canEdit: true,
        onSave: (d) => {
          savedDoc = d;
        },
        onDocLinkClick: () => {},
        onQuickCreateDoc: async () => doc,
      })
    );
    unmountFn = unmount;
    await waitNextTick(30);

    const listEditable = container.querySelector('#block-empty-li .nraft-block-item__list-content') as HTMLElement;
    setCaretPosition(listEditable, 0);

    dispatchRealBackspaceOnFocusedTarget(window);
    await waitNextTick(5);

    const emptyPara = container.querySelector('#block-empty-li .nraft-block-item__paragraph') as HTMLElement | null;
    expect(emptyPara).not.toBeNull();
    expect(document.activeElement).toBe(emptyPara);

    dispatchRealBackspaceOnFocusedTarget(window);
    await waitNextTick(600);

    expect(savedDoc?.blocks.length).toBe(1);
    expect(savedDoc?.blocks[0].content).toBe('第一段');
    expect(document.activeElement).toBe(container.querySelector('#block-top-p [contenteditable="true"]'));
  });

  it('TC-LIST-BS-06: 待辦事項與標題於開頭按 Backspace 退回段落後亦同步維持焦點，再按 Backspace 正確合併至上一塊', async () => {
    let savedDoc: Document | null = null;
    const doc = createMockDocument({
      blocks: [
        createMockBlock({ id: 'b0', type: 'paragraph', content: '起點：' }),
        createMockBlock({ id: 'b1', type: 'todo', content: '檢查清單', meta: { checked: false } }),
        createMockBlock({ id: 'b2', type: 'heading', content: '小節', meta: { level: 2 } }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        canEdit: true,
        onSave: (d) => {
          savedDoc = d;
        },
        onDocLinkClick: () => {},
        onQuickCreateDoc: async () => doc,
      })
    );
    unmountFn = unmount;
    await waitNextTick(30);

    // 1. todo 退回段落並合併到 b0
    const todoEditable = container.querySelector('#block-b1 .nraft-block-item__todo-text') as HTMLElement;
    setCaretPosition(todoEditable, 0);
    dispatchRealBackspaceOnFocusedTarget(window);
    await waitNextTick(5);
    expect(document.activeElement).toBe(container.querySelector('#block-b1 .nraft-block-item__paragraph'));

    dispatchRealBackspaceOnFocusedTarget(window);
    await waitNextTick(20);
    expect(container.querySelector('#block-b1')).toBeNull();

    // 2. heading 退回段落並合併到合併後的 b0
    const headingEditable = container.querySelector('#block-b2 .nraft-block-item__heading') as HTMLElement;
    setCaretPosition(headingEditable, 0);
    dispatchRealBackspaceOnFocusedTarget(window);
    await waitNextTick(5);
    expect(document.activeElement).toBe(container.querySelector('#block-b2 .nraft-block-item__paragraph'));

    dispatchRealBackspaceOnFocusedTarget(window);
    await waitNextTick(600);

    expect(savedDoc?.blocks.length).toBe(1);
    expect(savedDoc?.blocks[0].content).toBe('起點：檢查清單小節');
  });
});
