import { h, render } from 'preact';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mountComponent, waitNextTick } from '../test_helpers';
import { BubbleToolbar } from '../../src/components/Editor/BubbleToolbar';
import { renderInlineMarkdown, serializeDomToMarkdown } from '../../src/utils/inlineMarkdown';

function selectSubstringInHost(root: HTMLElement, targetText: string): Range {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let cur = walker.nextNode() as Text | null;
  while (cur) {
    const val = cur.nodeValue || '';
    const idx = val.indexOf(targetText);
    if (idx !== -1) {
      const range = document.createRange();
      range.setStart(cur, idx);
      range.setEnd(cur, idx + targetText.length);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      return range;
    }
    cur = walker.nextNode() as Text | null;
  }
  throw new Error(`Substring "${targetText}" not found in "${root.textContent}"`);
}

function selectNodeDirectly(node: Node): Range {
  const range = document.createRange();
  range.selectNode(node);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  return range;
}

describe('浮動選取功能列 (BubbleToolbar) 全按鈕「已套用再次點擊即移除」雙向切換測試', () => {
  let unmountFn: (() => void) | null = null;
  let hostEl: HTMLDivElement | null = null;

  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    if (hostEl) {
      hostEl.remove();
      hostEl = null;
    }
    vi.restoreAllMocks();
  });

  it('刪除線 (S)：支援套用後再次點擊移除、失焦重繪後跨行內代碼 `main.py` 整段移除、以及局部選字切分移除', async () => {
    hostEl = document.createElement('div');
    hostEl.setAttribute('contenteditable', 'true');
    // 模擬與使用者截圖完全相同的混合情境：已失焦重繪的刪除線內含行內代碼與螢光標示
    hostEl.innerHTML = renderInlineMarkdown(
      '前面文字 ==[hl:rose]~~在 `main.py` 中實現功能~~== 後面文字'
    );
    document.body.appendChild(hostEl);

    // 整段選取已套用刪除線（含中間 `main.py`）的區段
    const delEl = hostEl.querySelector('del.nraft-inline-del')!;
    expect(delEl).toBeTruthy();
    selectNodeDirectly(delEl);

    const { container, unmount } = mountComponent(
      h(BubbleToolbar, {
        coords: { x: 240, y: 160 },
        onClose: vi.fn(),
        refreshTick: 1,
      })
    );
    unmountFn = unmount;
    await waitNextTick(20);

    const strikeBtn = container.querySelector('button[aria-label*="刪除線"]') as HTMLButtonElement;
    expect(strikeBtn.classList.contains('active')).toBe(true);
    expect(strikeBtn.getAttribute('aria-pressed')).toBe('true');

    // 再次點擊刪除線按鈕 -> 應徹底移除刪除線，同時完好保留螢光筆與 `main.py` 行內代碼！
    strikeBtn.click();
    await waitNextTick(20);

    expect(hostEl.querySelector('del, s, strike, .nraft-inline-del')).toBeNull();
    expect(strikeBtn.classList.contains('active')).toBe(false);
    const mdAfterRemove = serializeDomToMarkdown(hostEl);
    expect(mdAfterRemove).toBe('前面文字 ==[hl:rose]在 `main.py` 中實現功能== 後面文字');

    // 再點第 3 次 -> 重新加上刪除線；接著只選取局部「實現」二字點第 4 次 -> 精準切開移除「實現」的刪除線
    strikeBtn.click();
    await waitNextTick(20);
    expect(serializeDomToMarkdown(hostEl)).toContain('~~');

    selectSubstringInHost(hostEl, '實現');
    strikeBtn.click();
    await waitNextTick(20);
    const partialMd = serializeDomToMarkdown(hostEl);
    // 重繪驗證：「在 main.py 中」與「功能」維持刪除線+玫瑰粉底，而中間「實現」僅保留玫瑰粉底、已無刪除線
    const checkDiv = document.createElement('div');
    checkDiv.innerHTML = renderInlineMarkdown(partialMd);
    const remainingDels = Array.from(checkDiv.querySelectorAll('del.nraft-inline-del')).map((d) => d.textContent);
    expect(remainingDels).toEqual(['在 main.py 中', '功能']);
    expect(checkDiv.textContent).toBe('前面文字 在 main.py 中實現功能 後面文字');
    expect(checkDiv.textContent).not.toContain('==');
    expect(checkDiv.textContent).not.toContain('~~');
  });

  it('粗體 (B)、斜體 (I)、底線 (U) 與螢光標示色票：再次點擊已套用按鈕皆精準移除對應格式', async () => {
    hostEl = document.createElement('div');
    hostEl.setAttribute('contenteditable', 'true');
    hostEl.textContent = '雙向切換測試段落';
    document.body.appendChild(hostEl);

    selectSubstringInHost(hostEl, '切換測試');
    const { container, unmount } = mountComponent(
      h(BubbleToolbar, {
        coords: { x: 220, y: 140 },
        onClose: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick(20);

    const boldBtn = container.querySelector('button[aria-label*="粗體"]') as HTMLButtonElement;
    const italicBtn = container.querySelector('button[aria-label*="斜體"]') as HTMLButtonElement;

    // 1. 粗體：套用 -> 再點移除
    boldBtn.click();
    await waitNextTick(15);
    expect(serializeDomToMarkdown(hostEl)).toBe('雙向**切換測試**段落');
    expect(boldBtn.classList.contains('active')).toBe(true);
    boldBtn.click();
    await waitNextTick(15);
    expect(serializeDomToMarkdown(hostEl)).toBe('雙向切換測試段落');
    expect(boldBtn.classList.contains('active')).toBe(false);

    // 2. 斜體：套用 -> 再點移除
    italicBtn.click();
    await waitNextTick(15);
    expect(serializeDomToMarkdown(hostEl)).toBe('雙向*切換測試*段落');
    expect(italicBtn.classList.contains('active')).toBe(true);
    italicBtn.click();
    await waitNextTick(15);
    expect(serializeDomToMarkdown(hostEl)).toBe('雙向切換測試段落');
    expect(italicBtn.classList.contains('active')).toBe(false);

    // 3. 底線 (+ 更多樣式)：套用 -> 再點移除
    const moreBtn = container.querySelector('[data-testid="bubble-more-btn"]') as HTMLButtonElement;
    moreBtn.click();
    await waitNextTick(15);
    (container.querySelector('button[aria-label*="底線"]') as HTMLButtonElement).click();
    await waitNextTick(15);
    expect(serializeDomToMarkdown(hostEl)).toBe('雙向[u]切換測試[/u]段落');

    moreBtn.click();
    await waitNextTick(15);
    const underlineBtn2 = container.querySelector('button[aria-label*="底線"]') as HTMLButtonElement;
    expect(underlineBtn2.classList.contains('active')).toBe(true);
    underlineBtn2.click();
    await waitNextTick(15);
    expect(serializeDomToMarkdown(hostEl)).toBe('雙向切換測試段落');

    // 4. 螢光標示：套用玫瑰粉 (rose) -> 再次展開點擊同一顆玫瑰粉即移除標示
    (container.querySelector('[data-testid="bubble-highlight-trigger"]') as HTMLButtonElement).click();
    await waitNextTick(15);
    (container.querySelector('[data-testid="highlight-swatch-rose"]') as HTMLButtonElement).click();
    await waitNextTick(15);
    expect(serializeDomToMarkdown(hostEl)).toBe('雙向==[hl:rose]切換測試==段落');

    (container.querySelector('[data-testid="bubble-highlight-trigger"]') as HTMLButtonElement).click();
    await waitNextTick(15);
    const roseSwatchAgain = container.querySelector('[data-testid="highlight-swatch-rose"]') as HTMLButtonElement;
    expect(roseSwatchAgain.classList.contains('is-selected')).toBe(true);
    roseSwatchAgain.click();
    await waitNextTick(15);
    expect(serializeDomToMarkdown(hostEl)).toBe('雙向切換測試段落');
  });

  it('行內程式碼 (</>)、超連結 (🔗)、TeX 公式 (√x)、提及 (@) 與評論 (💬)：已套用時再次點擊對應按鈕皆直接移除', async () => {
    hostEl = document.createElement('div');
    hostEl.setAttribute('contenteditable', 'true');
    hostEl.textContent = '測試 main.py 與連結和公式及提及與評論';
    document.body.appendChild(hostEl);

    const onRemoveComments = vi.fn();
    const promptSpy = vi.spyOn(window, 'prompt').mockReturnValue('https://example.com');

    selectSubstringInHost(hostEl, 'main.py');
    const { container, unmount } = mountComponent(
      h(BubbleToolbar, {
        coords: { x: 220, y: 140 },
        onClose: vi.fn(),
        onRemoveComments,
        refreshTick: 1,
      })
    );
    const rerender = (vnode: any) => render(vnode, container);
    unmountFn = unmount;
    await waitNextTick(20);

    // 1. 行內程式碼 (</>)：套用 -> 從外部包住整顆 <code> 再點一次即移除
    const codeBtn = container.querySelector('button[aria-label*="行內程式碼"]') as HTMLButtonElement;
    codeBtn.click();
    await waitNextTick(15);
    expect(serializeDomToMarkdown(hostEl)).toContain('`main.py`');
    expect(codeBtn.classList.contains('active')).toBe(true);

    // 模擬使用者從外層重新選取整顆 <code> 元素
    selectNodeDirectly(hostEl.querySelector('code.nraft-inline-code')!);
    rerender(
      h(BubbleToolbar, {
        coords: { x: 220, y: 140 },
        onClose: vi.fn(),
        onRemoveComments,
        refreshTick: 2,
      })
    );
    await waitNextTick(15);
    expect(codeBtn.classList.contains('active')).toBe(true);
    codeBtn.click();
    await waitNextTick(15);
    expect(serializeDomToMarkdown(hostEl)).toBe('測試 main.py 與連結和公式及提及與評論');

    // 2. 超連結 (🔗)：套用 -> 再次點擊不彈出 prompt，直接移除超連結
    selectSubstringInHost(hostEl, '連結');
    rerender(
      h(BubbleToolbar, {
        coords: { x: 220, y: 140 },
        onClose: vi.fn(),
        onRemoveComments,
        refreshTick: 3,
      })
    );
    await waitNextTick(15);
    const linkBtn = container.querySelector('button[aria-label*="超連結"]') as HTMLButtonElement;
    linkBtn.click();
    await waitNextTick(15);
    expect(promptSpy).toHaveBeenCalledTimes(1);
    expect(serializeDomToMarkdown(hostEl)).toContain('[連結](https://example.com)');
    expect(linkBtn.classList.contains('active')).toBe(true);

    // 第二次點擊超連結按鈕：不應再呼叫 prompt，且連結直接移除
    linkBtn.click();
    await waitNextTick(15);
    expect(promptSpy).toHaveBeenCalledTimes(1);
    expect(serializeDomToMarkdown(hostEl)).toBe('測試 main.py 與連結和公式及提及與評論');
    expect(linkBtn.classList.contains('active')).toBe(false);

    // 3. TeX 公式 (√x)：套用後選取公式再點 √x 直接還原純文字
    hostEl.innerHTML = renderInlineMarkdown('測試 $E=mc^2$ 公式');
    selectNodeDirectly(hostEl.querySelector('.nraft-inline-tex')!);
    rerender(
      h(BubbleToolbar, {
        coords: { x: 220, y: 140 },
        onClose: vi.fn(),
        onRemoveComments,
        refreshTick: 4,
      })
    );
    await waitNextTick(15);
    const texBtn = container.querySelector('button[aria-label*="TeX"]') as HTMLButtonElement;
    expect(texBtn.classList.contains('active')).toBe(true);
    texBtn.click();
    await waitNextTick(15);
    expect(hostEl.querySelector('.nraft-inline-tex')).toBeNull();
    expect(serializeDomToMarkdown(hostEl)).toBe('測試 E=mc^2 公式');

    // 4. @ 提及：已套用晶片選取後再點 @ 直接移除晶片還原文字
    hostEl.innerHTML = renderInlineMarkdown('參考 @[架構設計](doc-123) 文件');
    selectNodeDirectly(hostEl.querySelector('.nraft-mention-chip')!);
    rerender(
      h(BubbleToolbar, {
        coords: { x: 220, y: 140 },
        onClose: vi.fn(),
        onRemoveComments,
        refreshTick: 5,
      })
    );
    await waitNextTick(15);
    const mentionBtn = container.querySelector('button[aria-label*="@ 提及"]') as HTMLButtonElement;
    expect(mentionBtn.classList.contains('active')).toBe(true);
    mentionBtn.click();
    await waitNextTick(15);
    expect(hostEl.querySelector('.nraft-mention-chip')).toBeNull();
    expect(serializeDomToMarkdown(hostEl)).toBe('參考 架構設計 文件');

    // 5. 評論 (💬)：已套用評論標記選取後再點 💬 直接移除評論標記並通知刪除評論紀錄
    hostEl.innerHTML = renderInlineMarkdown('這段 @{cmt:cmt-99|需要討論} 的內容');
    selectSubstringInHost(hostEl, '需要討論');
    rerender(
      h(BubbleToolbar, {
        coords: { x: 220, y: 140 },
        onClose: vi.fn(),
        onRemoveComments,
        refreshTick: 6,
      })
    );
    await waitNextTick(15);
    const commentBtn = container.querySelector('button[aria-label*="評論"]') as HTMLButtonElement;
    expect(commentBtn.classList.contains('active')).toBe(true);
    commentBtn.click();
    await waitNextTick(15);
    expect(hostEl.querySelector('.nraft-inline-comment')).toBeNull();
    expect(onRemoveComments).toHaveBeenCalledWith(['cmt-99']);
    expect(serializeDomToMarkdown(hostEl)).toBe('這段 需要討論 的內容');
  });
});
