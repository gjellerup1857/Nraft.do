import { describe, it, expect, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { DocThumbnailPreview } from '../../src/components/Explorer/DocThumbnailPreview';
import { Document } from '../../src/types';
import { resolveOrderedListMarkers } from '../../src/utils/orderedListNumbering';
import { formatBlocksForClipboard } from '../../src/utils/inlineMarkdown';
import { buildDocumentSvg } from '../../src/utils/docExport';
import {
  createMockBlock,
  createMockDocument,
  mountComponent,
  setCaretPosition,
  waitNextTick,
} from '../test_helpers';

describe('Tier 1 - F4 有序清單縮排階層編號 (2. -> 2.1 -> 2.1.1)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-ORD-NEST-01: 有序清單 2 下方的項目按 Tab 鍵縮排後，除了增加縮排外並自動轉為 2.1，後續同級順推為 2.2、3.', async () => {
    let savedDoc: Document | null = null;
    const doc = createMockDocument({
      blocks: [
        createMockBlock({ id: 'o1', type: 'list', content: '為 Agent 建立本地驗證機制', meta: { ordered: true, orderIndex: 1, indent: 0 } }),
        createMockBlock({ id: 'o2', type: 'list', content: '將複雜任務分階段處理', meta: { ordered: true, orderIndex: 2, indent: 0 } }),
        createMockBlock({ id: 'o3', type: 'list', content: '探索 (Explore)', meta: { ordered: true, orderIndex: 3, indent: 0 } }),
        createMockBlock({ id: 'o4', type: 'list', content: '規劃 (Plan)', meta: { ordered: true, orderIndex: 4, indent: 0 } }),
        createMockBlock({ id: 'o5', type: 'list', content: '收尾確認', meta: { ordered: true, orderIndex: 5, indent: 0 } }),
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
    await waitNextTick(40);

    // 1. 將原本第 3 項「探索 (Explore)」按 Tab 縮排 -> 2.1
    let editables = container.querySelectorAll<HTMLElement>('.nraft-block-item__list-content');
    editables[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: false, bubbles: true, cancelable: true }));
    await waitNextTick(30);

    let nums = Array.from(container.querySelectorAll('.nraft-block-item__list-number')).map((n) => n.textContent?.trim());
    expect(nums).toEqual(['1.', '2.', '2.1', '3.', '4.']);
    expect((container.querySelector('#block-o3 .nraft-block-item') as HTMLElement).style.paddingLeft).toBe('24px');

    // 2. 將第 4 項「規劃 (Plan)」亦按 Tab 縮排 -> 2.2，而第 5 項變成 3.
    editables = container.querySelectorAll<HTMLElement>('.nraft-block-item__list-content');
    editables[3].dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: false, bubbles: true, cancelable: true }));
    await waitNextTick(30);

    nums = Array.from(container.querySelectorAll('.nraft-block-item__list-number')).map((n) => n.textContent?.trim());
    expect(nums).toEqual(['1.', '2.', '2.1', '2.2', '3.']);

    // 3. 在 2.2 再按一次 Tab -> 變成 2.1.1 (indent 2, 48px)
    editables = container.querySelectorAll<HTMLElement>('.nraft-block-item__list-content');
    editables[3].dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: false, bubbles: true, cancelable: true }));
    await waitNextTick(30);

    nums = Array.from(container.querySelectorAll('.nraft-block-item__list-number')).map((n) => n.textContent?.trim());
    expect(nums).toEqual(['1.', '2.', '2.1', '2.1.1', '3.']);
    expect((container.querySelector('#block-o4 .nraft-block-item') as HTMLElement).style.paddingLeft).toBe('48px');

    // 4. 在 2.1.1 按兩次 Shift+Tab 凸排回頂層 -> 變回 3.，原本第 5 項變成 4.
    editables = container.querySelectorAll<HTMLElement>('.nraft-block-item__list-content');
    editables[3].dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    await waitNextTick(20);
    editables = container.querySelectorAll<HTMLElement>('.nraft-block-item__list-content');
    editables[3].dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    await waitNextTick(600);

    nums = Array.from(container.querySelectorAll('.nraft-block-item__list-number')).map((n) => n.textContent?.trim());
    expect(nums).toEqual(['1.', '2.', '2.1', '3.', '4.']);
    expect(savedDoc?.blocks.map((b) => b.meta?.orderIndex)).toEqual([1, 2, 1, 3, 4]);
  });

  it('TC-ORD-NEST-02: 既有已縮排的有序子項 (如截圖狀態) 自動呈現 2.1 / 2.2 / 2.3，且在 2.1 按 Enter 延續為 2.2', async () => {
    const doc = createMockDocument({
      blocks: [
        createMockBlock({ id: 'b1', type: 'list', content: '建立驗證', meta: { ordered: true, orderIndex: 1, indent: 0 } }),
        createMockBlock({ id: 'b2', type: 'list', content: '分階段處理', meta: { ordered: true, orderIndex: 2, indent: 0 } }),
        createMockBlock({ id: 'b3', type: 'list', content: '探索 (Explore)', meta: { ordered: true, orderIndex: 1, indent: 1 } }),
        createMockBlock({ id: 'b4', type: 'list', content: '規劃 (Plan)', meta: { ordered: true, orderIndex: 2, indent: 1 } }),
        createMockBlock({ id: 'b5', type: 'list', content: '執行 (Execute)', meta: { ordered: true, orderIndex: 3, indent: 1 } }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        canEdit: true,
        onDocLinkClick: () => {},
        onQuickCreateDoc: async () => doc,
      })
    );
    unmountFn = unmount;
    await waitNextTick(40);

    let nums = Array.from(container.querySelectorAll('.nraft-block-item__list-number')).map((n) => n.textContent?.trim());
    expect(nums).toEqual(['1.', '2.', '2.1', '2.2', '2.3']);

    // 在 2.1 末尾按 Enter，新增一項為 2.2，原 2.2 與 2.3 遞移為 2.3 與 2.4
    const sub1 = container.querySelector('#block-b3 .nraft-block-item__list-content') as HTMLElement;
    setCaretPosition(sub1, (sub1.textContent || '').length);
    sub1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await waitNextTick(40);

    nums = Array.from(container.querySelectorAll('.nraft-block-item__list-number')).map((n) => n.textContent?.trim());
    expect(nums).toEqual(['1.', '2.', '2.1', '2.2', '2.3', '2.4']);
  });

  it('TC-ORD-NEST-03: 輔助函式、Markdown 剪貼簿複製、SVG 匯出與微縮預覽對階層有序清單保持一致', () => {
    const blocks = [
      createMockBlock({ id: 'l1', type: 'list', content: '第一主項', meta: { ordered: true, orderIndex: 1, indent: 0 } }),
      createMockBlock({ id: 'l2', type: 'list', content: '第二主項', meta: { ordered: true, orderIndex: 2, indent: 0 } }),
      createMockBlock({ id: 'l2-note', type: 'paragraph', content: '第二主項補充說明', meta: { indent: 1 } }),
      createMockBlock({ id: 'l2-1', type: 'list', content: '子項一', meta: { ordered: true, orderIndex: 1, indent: 1 } }),
      createMockBlock({ id: 'l2-2', type: 'list', content: '子項二', meta: { ordered: true, orderIndex: 2, indent: 1 } }),
      createMockBlock({ id: 'l2-2-1', type: 'list', content: '孫項一', meta: { ordered: true, orderIndex: 1, indent: 2 } }),
      createMockBlock({ id: 'break', type: 'paragraph', content: '新段落隔開', meta: { indent: 0 } }),
      createMockBlock({ id: 'new1', type: 'list', content: '獨立開頭五', meta: { ordered: true, orderIndex: 5, indent: 0 } }),
    ];

    const markers = resolveOrderedListMarkers(blocks);
    expect(markers.get(0)?.label).toBe('1.');
    expect(markers.get(1)?.label).toBe('2.');
    expect(markers.get(3)?.label).toBe('2.1');
    expect(markers.get(4)?.label).toBe('2.2');
    expect(markers.get(5)?.label).toBe('2.2.1');
    expect(markers.get(7)?.label).toBe('5.');

    // SVG 匯出包含階層標籤 2.1, 2.2, 2.2.1
    const doc = createMockDocument({ title: '階層匯出測試', blocks });
    const { svg } = buildDocumentSvg(doc);
    expect(svg).toContain('>2.1<');
    expect(svg).toContain('>2.2<');
    expect(svg).toContain('>2.2.1<');

    // 剪貼簿 Markdown 輸出正確維持縮排 + 層級局部序號
    const md = formatBlocksForClipboard(blocks);
    expect(md).toContain('1. 第一主項');
    expect(md).toContain('2. 第二主項');
    expect(md).toContain('  1. 子項一');
    expect(md).toContain('  2. 子項二');
    expect(md).toContain('    1. 孫項一');

    // 微縮卡片預覽同步顯示 2.1
    const { container, unmount } = mountComponent(
      h(DocThumbnailPreview, {
        doc: { id: doc.id, title: doc.title, folderId: '', updatedAt: Date.now(), blockCount: blocks.length },
        fullDoc: doc,
        docPreviews: {},
        docMeta: {},
      })
    );
    unmountFn = unmount;
    const miniNums = Array.from(container.querySelectorAll('.mini-ordered-num')).map((n) => n.textContent?.trim());
    expect(miniNums).toContain('2.1');
  });

  it('TC-ORD-NEST-04: 點擊右側格式面板縮排/凸排按鈕，同步將清單 2 下方項目轉為 2.1 並可恢復為 3.', async () => {
    const doc = createMockDocument({
      blocks: [
        createMockBlock({ id: 'i1', type: 'list', content: '主項一', meta: { ordered: true, orderIndex: 1, indent: 0 } }),
        createMockBlock({ id: 'i2', type: 'list', content: '主項二', meta: { ordered: true, orderIndex: 2, indent: 0 } }),
        createMockBlock({ id: 'i3', type: 'list', content: '待縮排項', meta: { ordered: true, orderIndex: 3, indent: 0 } }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        canEdit: true,
        onDocLinkClick: () => {},
        onQuickCreateDoc: async () => doc,
      })
    );
    unmountFn = unmount;
    await waitNextTick(40);

    // 切到右側格式面板
    const formatTabBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('格式')
    ) as HTMLElement | undefined;
    expect(formatTabBtn).toBeDefined();
    formatTabBtn!.click();
    await waitNextTick(20);

    // 點擊並選中第 3 項 (i3)
    const row3 = container.querySelector('#block-i3') as HTMLElement;
    row3.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    row3.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await waitNextTick(20);

    const indentBtn = container.querySelector('button[title="縮排 (增加縮排)"]') as HTMLElement;
    const outdentBtn = container.querySelector('button[title="凸排 (減少縮排)"]') as HTMLElement;
    expect(indentBtn).not.toBeNull();
    expect(outdentBtn).not.toBeNull();

    indentBtn.click();
    await waitNextTick(30);
    let nums = Array.from(container.querySelectorAll('.nraft-block-item__list-number')).map((n) => n.textContent?.trim());
    expect(nums).toEqual(['1.', '2.', '2.1']);

    outdentBtn.click();
    await waitNextTick(30);
    nums = Array.from(container.querySelectorAll('.nraft-block-item__list-number')).map((n) => n.textContent?.trim());
    expect(nums).toEqual(['1.', '2.', '3.']);
  });

  it('TC-ORD-NEST-05: 刪除中間頂層項目 2. 時，原 2.1 與 2.2 自動依序重算歸入 1. 之下為 1.1 與 1.2', async () => {
    const doc = createMockDocument({
      blocks: [
        createMockBlock({ id: 'd1', type: 'list', content: '項目一', meta: { ordered: true, orderIndex: 1, indent: 0 } }),
        createMockBlock({ id: 'd2', type: 'list', content: '項目二', meta: { ordered: true, orderIndex: 2, indent: 0 } }),
        createMockBlock({ id: 'd2-1', type: 'list', content: '子項甲', meta: { ordered: true, orderIndex: 1, indent: 1 } }),
        createMockBlock({ id: 'd2-2', type: 'list', content: '子項乙', meta: { ordered: true, orderIndex: 2, indent: 1 } }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        canEdit: true,
        onDocLinkClick: () => {},
        onQuickCreateDoc: async () => doc,
      })
    );
    unmountFn = unmount;
    await waitNextTick(40);

    // 選中「項目二」(d2) 的六圓點並按 Backspace 刪除該區塊
    const handleD2 = container.querySelector('#block-d2 .nraft-block-item__handle') as HTMLElement;
    handleD2.click();
    await waitNextTick(20);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
    await waitNextTick(40);

    const nums = Array.from(container.querySelectorAll('.nraft-block-item__list-number')).map((n) => n.textContent?.trim());
    expect(nums).toEqual(['1.', '1.1', '1.2']);
  });
});
