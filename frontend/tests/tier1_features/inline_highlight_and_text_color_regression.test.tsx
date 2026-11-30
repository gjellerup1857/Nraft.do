import { h } from 'preact';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mountComponent, waitNextTick } from '../test_helpers';
import {
  HIGHLIGHT_PALETTE,
  applyHighlightToSelection,
  applyTextColorToSelection,
  clearInlineFormattingSelection,
  renderInlineMarkdown,
  serializeDomToMarkdown,
  stripInlineMarkdown,
} from '../../src/utils/inlineMarkdown';
import { BubbleToolbar } from '../../src/components/Editor/BubbleToolbar';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { Document } from '../../src/types';

function selectSubstringInElement(root: HTMLElement, targetText: string): Range {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let currentNode: Node | null = walker.nextNode();
  while (currentNode) {
    const val = currentNode.nodeValue || '';
    const idx = val.indexOf(targetText);
    if (idx !== -1) {
      const range = document.createRange();
      range.setStart(currentNode, idx);
      range.setEnd(currentNode, idx + targetText.length);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      return range;
    }
    currentNode = walker.nextNode();
  }
  throw new Error(`Target substring "${targetText}" not found in "${root.textContent}"`);
}

describe('多色螢光筆標示、浮動工具列職責收斂與右側格式面板局部文字上色回歸測試', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('15 色螢光筆（含柔和色、漸層色、飽和重點色）逐一套用、序列化與重繪皆保留對應色彩，絕不退化為黃色或外露 == 語法', () => {
    const nonClearOptions = HIGHLIGHT_PALETTE.filter((o) => o.id !== 'none');
    expect(nonClearOptions.length).toBe(14);

    for (const opt of nonClearOptions) {
      const host = document.createElement('div');
      host.setAttribute('contenteditable', 'true');
      host.textContent = `前綴 測試詞-${opt.id} 後綴`;
      document.body.appendChild(host);

      try {
        const range = selectSubstringInElement(host, `測試詞-${opt.id}`);
        applyHighlightToSelection(opt.id, range);

        const serialized = serializeDomToMarkdown(host);
        if (opt.id === 'yellow') {
          expect(serialized).toBe(`前綴 ==測試詞-${opt.id}== 後綴`);
        } else {
          expect(serialized).toBe(`前綴 ==[hl:${opt.id}]測試詞-${opt.id}== 後綴`);
        }

        // 模擬失焦重繪（renderInlineMarkdown -> serializeDomToMarkdown 雙向無損）
        const rerendered = document.createElement('div');
        rerendered.innerHTML = renderInlineMarkdown(serialized);
        const mark = rerendered.querySelector('mark.nraft-inline-mark') as HTMLElement;
        expect(mark).toBeTruthy();
        expect(mark.textContent).toBe(`測試詞-${opt.id}`);
        expect(rerendered.textContent).not.toContain('==');

        if (opt.id === 'yellow') {
          expect(mark.getAttribute('data-hl')).toBeNull();
        } else {
          expect(mark.getAttribute('data-hl')).toBe(opt.id);
          expect(mark.classList.contains(`nraft-inline-mark--${opt.id}`)).toBe(true);
        }
        expect(serializeDomToMarkdown(rerendered)).toBe(serialized);
      } finally {
        host.remove();
      }
    }
  });

  it('跨既有螢光筆邊界重新標色時自動扁平化巢狀 <mark>，並可修復舊版殘留巢狀 == 語法', () => {
    const host = document.createElement('div');
    host.setAttribute('contenteditable', 'true');
    host.innerHTML = renderInlineMarkdown('要讓 Antigravity ==[hl:rose]可靠地完成任務==，關鍵在於清晰指令');
    document.body.appendChild(host);

    try {
      // 跨過既有 rose mark 的左邊界選取「Antigravity 可靠地」改標為 green
      const startWalker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
      const firstText = startWalker.nextNode()!;
      const secondText = startWalker.nextNode()!;
      const crossRange = document.createRange();
      crossRange.setStart(firstText, firstText.nodeValue!.indexOf('Antigravity'));
      crossRange.setEnd(secondText, '可靠地'.length);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(crossRange);

      applyHighlightToSelection('green', crossRange);

      // 不得產生巢狀 mark，且序列化再重繪後不得外露任何 == 符號
      expect(host.querySelectorAll('mark mark').length).toBe(0);
      const md = serializeDomToMarkdown(host);
      const verify = document.createElement('div');
      verify.innerHTML = renderInlineMarkdown(md);
      expect(verify.textContent).toBe('要讓 Antigravity 可靠地完成任務，關鍵在於清晰指令');
      expect(verify.textContent).not.toContain('==');
      expect(verify.querySelector('mark[data-hl="green"]')?.textContent).toBe('Antigravity 可靠地');
      expect(verify.querySelector('mark[data-hl="rose"]')?.textContent).toBe('完成任務');
    } finally {
      host.remove();
    }

    // 舊版殘留巢狀語法亦能由內而外乾淨解析不露 ==
    const legacyRendered = renderInlineMarkdown('==務，關鍵在於==[hl:rose]清晰的指==令==');
    const legacyDiv = document.createElement('div');
    legacyDiv.innerHTML = legacyRendered;
    expect(legacyDiv.textContent).toBe('務，關鍵在於清晰的指令');
    expect(legacyDiv.textContent).not.toContain('==');
  });

  it('浮動工具列 BubbleToolbar 僅提供螢光標示（背景色），+ 更多樣式選單不再包含文字色彩', async () => {
    const { container, unmount } = mountComponent(
      h(BubbleToolbar, {
        coords: { x: 240, y: 180 },
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;

    const moreBtn = container.querySelector('[data-testid="bubble-more-btn"]') as HTMLButtonElement;
    expect(moreBtn).toBeTruthy();
    moreBtn.click();
    await waitNextTick(20);

    expect(container.textContent).not.toContain('文字色彩');
    expect(container.querySelectorAll('.nui-morandi-palette').length).toBe(0);
    expect(container.querySelectorAll('.nui-color-swatch').length).toBe(0);
  });

  it('右側「格式 -> 顏色」僅改變反白選中的文字顏色，同一內容區塊支援多種文字顏色並存，且未選取文字時絕不染整塊', async () => {
    const initialDoc: Document = {
      id: 'doc-inline-colors',
      title: '局部文字上色測試',
      folderId: 'root',
      updatedAt: Date.now(),
      blocks: [
        {
          id: 'blk-1',
          type: 'paragraph',
          content: '前段預設色，中間紅色重點與後段藍色重點仍在同一區塊。',
        },
      ],
    };

    let latestSavedDoc: Document = initialDoc;
    const onSave = vi.fn((updated: Document) => {
      latestSavedDoc = updated;
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: initialDoc,
        onSave,
      })
    );
    unmountFn = unmount;
    await waitNextTick(30);

    // 切換右側面板至「格式」分頁
    const formatTabBtn = Array.from(container.querySelectorAll('.nui-inspector-tab-btn')).find(
      (btn) => btn.textContent?.trim() === '格式'
    ) as HTMLButtonElement;
    expect(formatTabBtn).toBeTruthy();
    formatTabBtn.click();
    await waitNextTick(20);

    const editable = container.querySelector('.nraft-block-row[data-block-index="0"] [contenteditable="true"]') as HTMLElement;
    expect(editable).toBeTruthy();

    // 1. 未選取文字（摺疊游標）時點擊亮紅色票：絕不應把整個區塊設為 meta.color
    const collapsedRange = document.createRange();
    collapsedRange.setStart(editable.firstChild!, 2);
    collapsedRange.collapse(true);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(collapsedRange);
    document.dispatchEvent(new Event('selectionchange'));
    await waitNextTick(20);

    const redSwatch = container.querySelector('.palette-swatch[title="亮紅"]') as HTMLElement;
    const blueSwatch = container.querySelector('.palette-swatch[title="經典藍"]') as HTMLElement;
    const blackSwatch = container.querySelector('.palette-swatch[title="深黑"]') as HTMLElement;
    expect(redSwatch).toBeTruthy();
    expect(blueSwatch).toBeTruthy();

    redSwatch.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    redSwatch.click();
    await waitNextTick(30);
    expect(latestSavedDoc.blocks[0].meta?.color).toBeUndefined();
    expect(editable.querySelectorAll('.nraft-inline-color').length).toBe(0);

    // 2. 選取「紅色重點」點擊亮紅 (#ef4444)
    selectSubstringInElement(editable, '紅色重點');
    document.dispatchEvent(new Event('selectionchange'));
    await waitNextTick(20);

    redSwatch.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    redSwatch.click();
    await waitNextTick(40);

    // 3. 在同一個區塊內選取「藍色重點」點擊經典藍 (#2563eb)
    selectSubstringInElement(editable, '藍色重點');
    document.dispatchEvent(new Event('selectionchange'));
    await waitNextTick(20);

    blueSwatch.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    blueSwatch.click();
    await waitNextTick(600); // 等待防抖儲存同步

    expect(latestSavedDoc.blocks.length).toBe(1);
    expect(latestSavedDoc.blocks[0].meta?.color).toBeUndefined();
    expect(latestSavedDoc.blocks[0].content).toBe(
      '前段預設色，中間[c:#ef4444]紅色重點[/c]與後段[c:#2563eb]藍色重點[/c]仍在同一區塊。'
    );
    expect(stripInlineMarkdown(latestSavedDoc.blocks[0].content)).toBe(
      '前段預設色，中間紅色重點與後段藍色重點仍在同一區塊。'
    );

    const colorSpans = editable.querySelectorAll('span.nraft-inline-color');
    expect(colorSpans.length).toBe(2);
    expect(colorSpans[0].getAttribute('data-color')).toBe('#ef4444');
    expect(colorSpans[0].textContent).toBe('紅色重點');
    expect(colorSpans[1].getAttribute('data-color')).toBe('#2563eb');
    expect(colorSpans[1].textContent).toBe('藍色重點');

    // 4. 在已上色的「紅色重點」中只選取「重點」二字改回預設深黑 (#18181b)，應精準切開只還原「重點」
    selectSubstringInElement(editable, '重點');
    document.dispatchEvent(new Event('selectionchange'));
    await waitNextTick(20);

    blackSwatch.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    blackSwatch.click();
    await waitNextTick(600);

    expect(latestSavedDoc.blocks.length).toBe(1);
    expect(latestSavedDoc.blocks[0].content).toBe(
      '前段預設色，中間[c:#ef4444]紅色[/c]重點與後段[c:#2563eb]藍色重點[/c]仍在同一區塊。'
    );
  });

  it('已上色且含螢光筆之文字執行 clearInlineFormattingSelection 可同時清除局部背景與局部文字色', () => {
    const host = document.createElement('div');
    host.setAttribute('contenteditable', 'true');
    host.innerHTML = renderInlineMarkdown('開頭 [c:#ef4444]==[hl:blue]彩色螢光文字==[/c] 結尾');
    document.body.appendChild(host);

    try {
      const r = selectSubstringInElement(host, '螢光');
      clearInlineFormattingSelection(r);

      const md = serializeDomToMarkdown(host);
      expect(md).toBe('開頭 [c:#ef4444]==[hl:blue]彩色==[/c]螢光[c:#ef4444]==[hl:blue]文字==[/c] 結尾');
    } finally {
      host.remove();
    }

    // 獨立測試 applyTextColorToSelection 局部改色切分
    const host2 = document.createElement('div');
    host2.setAttribute('contenteditable', 'true');
    host2.innerHTML = renderInlineMarkdown('[c:#2563eb]整段藍字測試[/c]');
    document.body.appendChild(host2);
    try {
      const r2 = selectSubstringInElement(host2, '藍字');
      applyTextColorToSelection('#10b981', r2);
      expect(serializeDomToMarkdown(host2)).toBe('[c:#2563eb]整段[/c][c:#10b981]藍字[/c][c:#2563eb]測試[/c]');
    } finally {
      host2.remove();
    }
  });
});
