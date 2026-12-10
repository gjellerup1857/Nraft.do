import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { BubbleToolbar } from '../../src/components/Editor/BubbleToolbar';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { BlockEditor, computeHiddenBlockIndices, shiftDailyNoteTitle } from '../../src/components/Editor/BlockEditor';
import { CodeBlockItem, highlightCode } from '../../src/components/Editor/CodeBlockItem';
import { SlashMenu } from '../../src/components/Editor/SlashMenu';
import { TableBlockItem } from '../../src/components/Editor/TableBlockItem';
import { SlidesPresentationModal } from '../../src/components/Editor/SlidesPresentationModal';
import { EditorPluginWidgetsBar } from '../../src/components/Editor/EditorPluginWidgetsBar';
import { OutlineSidebar, replaceNthMatch, replaceAllMatches } from '../../src/components/Editor/OutlineSidebar';
import { CardBlockItem } from '../../src/components/Editor/CardBlockItem';
import { KanbanBlockItem } from '../../src/components/Editor/KanbanBlockItem';
import { ShareExportModal } from '../../src/components/Editor/ShareExportModal';
import { HistorySidebar } from '../../src/components/Editor/HistorySidebar';
import { InspectorPanel } from '../../src/components/Editor/InspectorPanel';
import { applyInlineLinkSelection, toggleInlineCodeSelection } from '../../src/utils/inlineMarkdown';
import { formatDocumentAsWordHtml } from '../../src/utils/docExport';
import { LocalDocStore } from '../../src/services/idb';
import { ApiService } from '../../src/services/api';
import { currentDoc, previewSnapshot, sharedDocsCache, workspaceMeta } from '../../src/state/docs';
import { showFormatPanel, isSharedDocView, outlineActiveTab } from '../../src/state/ui';
import { installedPlugins } from '../../src/state/plugins';
import {
  createMockBlock,
  createMockDocument,
  mountComponent,
  getEditableElement,
  waitNextTick,
} from '../test_helpers';

describe('前端編輯器與匯出 18 項缺陷回歸測試套件 (#9-1 ~ #9-18)', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'putSnapshot').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'deleteDoc').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'getSnapshots').mockResolvedValue([]);
    previewSnapshot.value = null;
    isSharedDocView.value = false;
    showFormatPanel.value = false;
    outlineActiveTab.value = 'outline';
    currentDoc.value = null;
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    vi.restoreAllMocks();
  });

  // -------------------------------------------------------------------------
  // #9-1 DOM XSS 防護：BubbleToolbar 公式/提及與 toggleInlineCodeSelection
  // -------------------------------------------------------------------------
  it('#9-1: BubbleToolbar 插入含 XSS payload 與數學不等式 a < b 的公式/提及時安全轉義且不截斷不等式', async () => {
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true);

    const { container, unmount } = mountComponent(
      h(BubbleToolbar, {
        coords: { x: 100, y: 100 },
        onClose: vi.fn(),
        initialPopover: 'tex',
        allDocs: [{ id: 'doc" onclick="alert(1)', title: '<img src=x onerror=alert(1)>' }],
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    // 1. 數學不等式 a < b
    const texInput = container.querySelector('.nui-tex-input') as HTMLInputElement;
    texInput.value = 'a < b';
    texInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    (container.querySelector('.nui-tex-insert-btn') as HTMLButtonElement).click();
    await waitNextTick();

    const firstHtml = String(execSpy.mock.calls.find((c) => c[0] === 'insertHTML')?.[2] || '');
    const parsed1 = document.createElement('div');
    parsed1.innerHTML = firstHtml;
    expect(parsed1.querySelector('.tex-body')?.textContent).toBe('a < b');
    expect(parsed1.querySelector('.nraft-inline-tex')?.getAttribute('data-latex')).toBe('a < b');

    // 2. XSS payload
    execSpy.mockClear();
    const texBtn = container.querySelector('button[aria-label="TeX 數學公式"]') as HTMLButtonElement;
    texBtn.click();
    await waitNextTick();
    const texInput2 = container.querySelector('.nui-tex-input') as HTMLInputElement;
    texInput2.value = '"><img src=x onerror=alert(1)>';
    texInput2.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    (container.querySelector('.nui-tex-insert-btn') as HTMLButtonElement).click();
    await waitNextTick();

    const xssTexHtml = String(execSpy.mock.calls.find((c) => c[0] === 'insertHTML')?.[2] || '');
    const parsed2 = document.createElement('div');
    parsed2.innerHTML = xssTexHtml;
    expect(parsed2.querySelector('img')).toBeNull();
    expect(parsed2.querySelector('.tex-body')?.textContent).toBe('"><img src=x onerror=alert(1)>');

    // 3. 提及含 XSS 標題與 id
    execSpy.mockClear();
    const mentionBtn = container.querySelector('button[aria-label="@ 提及文件或日期"]') as HTMLButtonElement;
    mentionBtn.click();
    await waitNextTick();
    (container.querySelector('.nui-mention-item') as HTMLElement).click();
    await waitNextTick();

    const xssMentionHtml = String(execSpy.mock.calls.find((c) => c[0] === 'insertHTML')?.[2] || '');
    const parsed3 = document.createElement('div');
    parsed3.innerHTML = xssMentionHtml;
    expect(parsed3.querySelector('img')).toBeNull();
    expect(parsed3.querySelector('.nraft-mention-chip')?.getAttribute('onclick')).toBeNull();

    // 4. toggleInlineCodeSelection 回退路徑對 sel.toString() 轉義
    execSpy.mockClear();
    vi.spyOn(window, 'getSelection').mockReturnValue({
      rangeCount: 0,
      isCollapsed: true,
      toString: () => '<img src=x onerror=alert(1)>',
    } as any);
    toggleInlineCodeSelection(null);
    const fallbackCodeHtml = String(execSpy.mock.calls.find((c) => c[0] === 'insertHTML')?.[2] || '');
    const parsed4 = document.createElement('div');
    parsed4.innerHTML = fallbackCodeHtml;
    expect(parsed4.querySelector('img')).toBeNull();
    expect(parsed4.querySelector('code')?.textContent).toBe('<img src=x onerror=alert(1)>');
  });

  // -------------------------------------------------------------------------
  // #9-2 共用安全 URL 白名單：OutlineSidebar 附件、連結插入、圖片/封面與匯出
  // -------------------------------------------------------------------------
  it('#9-2: OutlineSidebar 附件分頁、applyInlineLinkSelection、BlockItem、InspectorPanel 與匯出全面攔截非法協議', async () => {
    // 1. OutlineSidebar 附件分頁 (含公開唯讀分享視圖)
    outlineActiveTab.value = 'files';
    const evilDoc = createMockDocument({
      id: 'doc-evil-url',
      coverUrl: '//evil.com/cover.png',
      blocks: [
        createMockBlock({ id: 'b1', type: 'paragraph', content: '![惡意附件](javascript:alert(1)) ![安全圖](https://example.com/ok.png)' }),
        createMockBlock({ id: 'b2', type: 'image', content: 'javascript:alert(2)' }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(OutlineSidebar, {
        document: evilDoc,
        isSharedView: true,
        onJumpToBlock: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const attachmentNames = Array.from(container.querySelectorAll('.attachment-name')).map((el) => el.textContent);
    expect(attachmentNames).toContain('安全圖');
    expect(attachmentNames).not.toContain('惡意附件');
    expect(attachmentNames).not.toContain('文件封面');
    const thumbs = Array.from(container.querySelectorAll('img')).map((el) => el.getAttribute('src'));
    expect(thumbs.every((src) => !src?.startsWith('javascript:') && !src?.startsWith('//'))).toBe(true);

    // 2. applyInlineLinkSelection 攔截非法 URL
    expect(applyInlineLinkSelection('javascript:alert(1)')).toBe(false);
    expect(applyInlineLinkSelection('//evil.com/phish')).toBe(false);

    // 3. BlockItem 圖片區塊攔截 javascript: 與 //evil.com
    unmount();
    unmountFn = null;
    const onUpdateImg = vi.fn();
    const { container: imgBox, unmount: unmountImg } = mountComponent(
      h(BlockItem, {
        block: createMockBlock({ type: 'image', content: '' }),
        index: 0,
        onUpdate: onUpdateImg,
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmountImg;
    const urlInput = imgBox.querySelector('input[type="text"]') as HTMLInputElement;
    urlInput.value = 'javascript:alert(1)';
    urlInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    urlInput.value = '//evil.com/a.png';
    urlInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onUpdateImg).not.toHaveBeenCalled();

    // 4. InspectorPanel 自訂封面攔截非法協議
    unmountImg();
    unmountFn = null;
    const onApplyDocStyle = vi.fn();
    const { container: inspBox, unmount: unmountInsp } = mountComponent(
      h(InspectorPanel, {
        activeTab: 'style',
        onTabChange: vi.fn(),
        document: evilDoc,
        onApplyDocStyle,
        onClose: vi.fn(),
      })
    );
    unmountFn = unmountInsp;
    await waitNextTick();
    // 打開封面選擇區
    const coverBtn = Array.from(inspBox.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('封面')
    ) as HTMLButtonElement | undefined;
    if (coverBtn) {
      coverBtn.click();
      await waitNextTick();
      const customCoverInput = inspBox.querySelector('.custom-cover-input-row input') as HTMLInputElement | null;
      if (customCoverInput) {
        customCoverInput.value = 'javascript:alert(1)';
        customCoverInput.dispatchEvent(new Event('input', { bubbles: true }));
        await waitNextTick();
        (inspBox.querySelector('.custom-cover-apply-btn') as HTMLButtonElement).click();
        await waitNextTick();
        expect(onApplyDocStyle).not.toHaveBeenCalled();
      }
    }

    // 5. docExport 匯出排除 //evil.com 封面與 javascript: 圖片區塊（絕不生成非法 <img src> 或 <a href>）
    const exportedHtml = formatDocumentAsWordHtml(evilDoc);
    expect(exportedHtml).not.toContain('//evil.com');
    expect(exportedHtml).not.toContain('<img ');
    expect(exportedHtml).not.toContain('href="javascript:');
    expect(exportedHtml).not.toContain('src="javascript:');
  });

  // -------------------------------------------------------------------------
  // #9-3 & #9-4 Undo/Redo 跨文件清空、唯讀/外框放行與純打字快照
  // -------------------------------------------------------------------------
  it('#9-3 & #9-4: 切換文件清空 Undo 棧不跨文件覆寫；唯讀與畫布外 input 放行原生 Undo；打字可正確 Undo/Redo', async () => {
    const docA = createMockDocument({
      id: 'doc-A',
      title: '文件 A',
      blocks: [createMockBlock({ id: 'a1', type: 'paragraph', content: 'A 原始内容' })],
    });
    const docB = createMockDocument({
      id: 'doc-B',
      title: '文件 B',
      blocks: [createMockBlock({ id: 'b1', type: 'paragraph', content: 'B 獨立內容' })],
    });

    const onSave = vi.fn();
    const host = document.createElement('div');
    document.body.appendChild(host);
    unmountFn = () => {
      render(null, host);
      host.remove();
    };

    render(
      h(BlockEditor, {
        document: docA,
        allDocs: [docA, docB],
        backlinks: [],
        onSave,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
      }),
      host
    );
    await waitNextTick();

    // 在文件 A 輸入新文字建立 Undo 紀錄
    const editableA = host.querySelector('[contenteditable="true"]') as HTMLElement;
    editableA.innerText = 'A 修改後文字';
    editableA.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    // 先驗證同文件內 Undo / Redo 正常還原剛剛的打字
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    await waitNextTick();
    expect((host.querySelector('[contenteditable="true"]') as HTMLElement).innerText).toBe('A 原始内容');

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })
    );
    await waitNextTick();
    expect((host.querySelector('[contenteditable="true"]') as HTMLElement).innerText).toBe('A 修改後文字');

    // 測試畫布外 <input> 放行原生 Cmd/Ctrl+Z
    const outsideInput = document.createElement('input');
    document.body.appendChild(outsideInput);
    outsideInput.focus();
    const outsideEv = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(outsideEv);
    expect(outsideEv.defaultPrevented).toBe(false);
    outsideInput.remove();

    // 切換至文件 B 時會先安全 flush 文件 A 尚未落盤的 500ms 防抖存檔（[H-B04] 僅針對 doc-A，不污染 doc-B）
    // 接著切換完成後按 Cmd/Ctrl+Z 絕不能把文件 A 覆寫進文件 B
    onSave.mockClear();
    render(
      h(BlockEditor, {
        document: docB,
        allDocs: [docA, docB],
        backlinks: [],
        onSave,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
      }),
      host
    );
    await waitNextTick();
    for (const [saved] of onSave.mock.calls) {
      expect(saved.id).toBe('doc-A');
    }
    onSave.mockClear();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    await waitNextTick(550);
    expect((host.querySelector('[contenteditable="true"]') as HTMLElement).innerText).toBe('B 獨立內容');
    expect(onSave).not.toHaveBeenCalled();

    // 唯讀模式下按 Cmd/Ctrl+Z 絕不觸發修改
    render(
      h(BlockEditor, {
        document: docB,
        allDocs: [docB],
        backlinks: [],
        readOnly: true,
        onSave,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
      }),
      host
    );
    await waitNextTick();
    const roEv = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(roEv);
    expect(roEv.defaultPrevented).toBe(false);
  });

  // -------------------------------------------------------------------------
  // #9-5 & #9-18 CodeBlockItem Single-pass Tokenizer
  // -------------------------------------------------------------------------
  it('#9-5 & #9-18: highlightCode 單次掃描不會撕毀 <span class="tok-..."> 標籤，文字無損且防 XSS', () => {
    const sample = 'const a = "hi"; // class 123\nclass Foo { run(x) { return "<img onerror=alert(1)>"; } }';
    const html = highlightCode(sample, 'typescript');
    expect(html).not.toContain('<span <span');
    expect(html).not.toContain('class=<span');

    const div = document.createElement('div');
    div.innerHTML = html;
    expect(div.querySelector('img')).toBeNull();
    expect(div.textContent).toBe(sample);
    expect(div.querySelectorAll('.tok-keyword').length).toBeGreaterThanOrEqual(3);
    expect(div.querySelectorAll('.tok-string').length).toBe(2);
    expect(div.querySelectorAll('.tok-comment').length).toBe(1);

    const { container, unmount } = mountComponent(
      h(CodeBlockItem, {
        block: createMockBlock({ type: 'code', content: sample, meta: { language: 'typescript' } }),
        index: 0,
        onUpdate: vi.fn(),
      })
    );
    expect(container.querySelector('.nui-code-highlight-pre')?.textContent).toBe(sample);
    unmount();
  });

  // -------------------------------------------------------------------------
  // #9-7 BlockItem 段落中途 Enter 無損保留富文本與雙向連結
  // -------------------------------------------------------------------------
  it('#9-7: BlockItem 在含粗體、連結與雙向連結的段落中途按 Enter 無損保留所有行內格式', () => {
    const onEnter = vi.fn();
    const block = createMockBlock({
      type: 'paragraph',
      content: '前段 **加粗文字** 與 [官網](https://example.com) 及 @[子頁](doc-42)',
    });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onEnter,
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const editable = getEditableElement(container);
    const strongEl = editable.querySelector('strong')!;
    expect(strongEl).not.toBeNull();
    const strongTextNode = strongEl.firstChild as Text;

    // 游標放在「加粗」與「文字」之間
    const sel = window.getSelection()!;
    const range = document.createRange();
    range.setStart(strongTextNode, 2);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);

    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

    expect(onEnter).toHaveBeenCalledTimes(1);
    const splitArg = onEnter.mock.calls[0][1];
    expect(splitArg.before).toBe('前段 **加粗**');
    expect(splitArg.after).toBe('**文字** 與 [官網](https://example.com) 及 @[子頁](doc-42)');
  });

  // -------------------------------------------------------------------------
  // #9-8 InspectorPanel 套用風格預設合併單次 onApplyDocStyle，無 Stale Closure 洗白
  // -------------------------------------------------------------------------
  it('#9-8: InspectorPanel 套用主題預設僅單次呼叫 onApplyDocStyle 並完整持久化背景與文字色', async () => {
    showFormatPanel.value = true;
    const doc = createMockDocument({
      id: 'doc-theme-1',
      title: '樣式預設測試',
      blocks: [createMockBlock({ id: 'b1', type: 'paragraph', content: '內文' })],
    });
    let savedDoc: any = null;
    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        onSave: (d) => {
          savedDoc = d;
        },
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    // 切換至「樣式」分頁
    const styleTabBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '樣式'
    ) as HTMLButtonElement;
    expect(styleTabBtn).toBeTruthy();
    styleTabBtn.click();
    await waitNextTick();

    // 展開所有樣式預設並點選 Nightfall
    const allStylesBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('所有樣式')
    ) as HTMLButtonElement;
    expect(allStylesBtn).toBeTruthy();
    allStylesBtn.click();
    await waitNextTick();

    const nightfallCard = Array.from(container.querySelectorAll('.preset-item')).find((el) =>
      el.textContent?.includes('Nightfall')
    ) as HTMLElement;
    expect(nightfallCard).toBeTruthy();
    nightfallCard.click();

    await waitNextTick(600);
    expect(savedDoc).not.toBeNull();
    expect(savedDoc.themePreset).toBe('Nightfall');
    expect(savedDoc.docBg).toBe('#18181b');
    expect(savedDoc.docTextColor).toBe('#f4f4f5');
    expect(savedDoc.docFont).toBe('System');
    expect(savedDoc.dividerStyle).toBe('pattern');
  });

  // -------------------------------------------------------------------------
  // #9-9 SlashMenu Capture 攔截、空結果 Escape 關閉與句中替換
  // -------------------------------------------------------------------------
  it('#9-9: SlashMenu 於 Capture 階段阻斷 Enter 傳播且無結果時支援 Escape 關閉', async () => {
    const onClose = vi.fn();
    const onSelect = vi.fn();
    const bubbleKeyHandler = vi.fn();
    window.addEventListener('keydown', bubbleKeyHandler, false);

    // 1. 有匹配時按 Enter 應觸發 onSelect 並阻斷冒泡
    const { unmount } = mountComponent(
      h(SlashMenu, {
        coords: { x: 100, y: 100 },
        query: 'h1',
        onSelect,
        onClose,
      })
    );
    await waitNextTick();

    const child = document.createElement('div');
    document.body.appendChild(child);
    child.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(bubbleKeyHandler).not.toHaveBeenCalled();
    unmount();

    // 2. 無匹配結果時按 Escape 仍可關閉
    const { unmount: unmountEmpty } = mountComponent(
      h(SlashMenu, {
        coords: { x: 100, y: 100 },
        query: 'totally-nonexistent-cmd',
        onSelect,
        onClose,
      })
    );
    unmountFn = () => {
      window.removeEventListener('keydown', bubbleKeyHandler, false);
      child.remove();
      unmountEmpty();
    };
    await waitNextTick();
    child.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // -------------------------------------------------------------------------
  // #9-11 TableBlockItem 不清空 '已完成'、Escape 不誤存、刪欄同步欄寬、簡報與統計支援 tableHeaders/tableRows
  // -------------------------------------------------------------------------
  it('#9-11: TableBlockItem 不硬編碼清空已完成、Escape 取消不誤存、刪欄同步欄寬與簡報/字數讀取 tableRows', async () => {
    const onUpdate = vi.fn();
    const tableBlock = createMockBlock({
      id: 'tbl-1',
      type: 'table',
      meta: {
        tableHeaders: ['品名', '狀態', '數量'],
        tableRows: [
          ['蘋果', '已完成', '10'],
          ['香蕉', '--', '=C1*2'],
        ],
        columnWidths: [180, 120, 90],
      },
    });

    const { container, unmount } = mountComponent(
      h(TableBlockItem, {
        block: tableBlock,
        index: 0,
        onUpdate,
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;

    const cells = container.querySelectorAll('td.nui-mini-table__cell');
    // 雙擊「已完成」儲存格進入編輯
    (cells[1] as HTMLElement).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await waitNextTick();

    const input = container.querySelector('.nui-table-editing-card-input') as HTMLInputElement;
    expect(input.value).toBe('已完成');
    // 按下一般字元鍵不再觸發 setEditValue('')
    input.dispatchEvent(new KeyboardEvent('keydown', { key: '！', bubbles: true }));
    await waitNextTick();
    expect(input.value).toBe('已完成');

    // 修改後按 Escape 並觸發 blur，絕不可呼叫 onUpdate 寫入被取消的編輯
    input.value = '被取消的修改';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    input.dispatchEvent(new FocusEvent('blur'));
    await waitNextTick();
    expect(onUpdate).not.toHaveBeenCalled();

    // 刪除中間欄 (index 1)，驗證同步過濾 columnWidths ([180, 120, 90] -> [180, 90]) 且夾限選區不越界
    (cells[2] as HTMLElement).click(); // 選中最後一欄 (col = 2)
    await waitNextTick();
    const colDelBtns = container.querySelectorAll('.nui-table-col-del-btn');
    expect(colDelBtns.length).toBe(3);
    (colDelBtns[1] as HTMLButtonElement).click();
    await waitNextTick();
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate.mock.calls[0][2].tableHeaders).toEqual(['品名', '數量']);
    expect(onUpdate.mock.calls[0][2].columnWidths).toEqual([180, 90]);
    const remainingThs = container.querySelectorAll('.nui-table-th-item');
    expect((remainingThs[0] as HTMLElement).style.width).toBe('180px');
    expect((remainingThs[1] as HTMLElement).style.width).toBe('90px');

    // 驗證 SlidesPresentationModal 完整呈現 tableHeaders + tableRows 與求值結果 20
    const slideDoc = createMockDocument({
      id: 'doc-slide-tbl',
      title: '表格簡報',
      blocks: [tableBlock],
    });
    const { container: slideBox, unmount: unmountSlide } = mountComponent(
      h(SlidesPresentationModal, { document: slideDoc, onClose: vi.fn() })
    );
    await waitNextTick();
    expect(slideBox.querySelector('table')).not.toBeNull();
    expect(slideBox.textContent).toContain('蘋果');
    expect(slideBox.textContent).toContain('20');
    unmountSlide();

    // 驗證 EditorPluginWidgetsBar 計入 tableHeaders + tableRows 字數
    const prevInstalled = { ...installedPlugins.value };
    installedPlugins.value = {
      ...prevInstalled,
      'word-count-reading-time': {
        enabled: true,
        installedAt: Date.now(),
        config: { wordsPerMinute: 300 },
      },
    };
    const { container: widgetBox, unmount: unmountWidget } = mountComponent(
      h(EditorPluginWidgetsBar, { title: '表格統計', blocks: [tableBlock] })
    );
    await waitNextTick();
    expect(widgetBox.textContent).not.toContain('0 字');
    unmountWidget();
    installedPlugins.value = prevInstalled;

    // 驗證舊版 tableData 也能於 TableBlockItem 正確渲染而不退回假預設值
    unmount();
    const legacyTable = createMockBlock({
      id: 'tbl-legacy',
      type: 'table',
      meta: {
        tableData: [
          ['舊欄位1', '舊欄位2'],
          ['資料甲', '資料乙'],
        ],
      },
    });
    const { container: legacyBox, unmount: unmountLegacy } = mountComponent(
      h(TableBlockItem, {
        block: legacyTable,
        index: 0,
        onUpdate: vi.fn(),
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmountLegacy;
    expect(legacyBox.textContent).toContain('資料甲');
    expect(legacyBox.textContent).not.toContain('項目 A');
  });

  // -------------------------------------------------------------------------
  // #9-12 Toggle 隱藏索引計算與 sanitizeInitialBlocks 不誤刪同名章節 heading
  // -------------------------------------------------------------------------
  it('#9-12: computeHiddenBlockIndices 計算收合子項，且 BlockEditor 不誤刪非首塊同名章節 heading', async () => {
    const blocks = [
      createMockBlock({ id: 'b0', type: 'toggle', content: '折疊項', meta: { collapsed: true, indent: 0 } }),
      createMockBlock({ id: 'b1', type: 'paragraph', content: '隱藏子項', meta: { indent: 1 } }),
      createMockBlock({ id: 'b2', type: 'heading', content: '季度規劃', meta: { level: 2, indent: 0 } }),
    ];
    const hidden = computeHiddenBlockIndices(blocks);
    expect(hidden.has(1)).toBe(true);
    expect(hidden.has(2)).toBe(false);

    const doc = createMockDocument({
      id: 'doc-same-heading',
      title: '季度規劃',
      blocks,
    });
    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    // 非首塊且與文件同名的章節 heading「季度規劃」必須被完整保留
    expect(container.textContent).toContain('季度規劃');
    expect(container.querySelector('.nraft-block-row[data-block-index="2"]')).not.toBeNull();
    expect(container.querySelector('.nraft-block-row[data-block-index="1"]')).toBeNull();
  });

  // -------------------------------------------------------------------------
  // #9-13 OutlineSidebar 尋找與取代保護連結目標、索引對齊與 Regex 高亮
  // -------------------------------------------------------------------------
  it('#9-13: 尋找與取代保護 Markdown 連結 URL 與 docId、支援 Regex 高亮與扁平索引對齊', async () => {
    const raw = '參考 [Apple 官網](https://apple.com/Apple) 與 @[Apple 筆記](doc-Apple-1)';
    const re = /Apple/gi;
    expect(replaceAllMatches(raw, re, 'Pear')).toBe(
      '參考 [Pear 官網](https://apple.com/Apple) 與 @[Pear 筆記](doc-Apple-1)'
    );
    expect(replaceNthMatch(raw, re, 1, 'Orange')).toBe(
      '參考 [Apple 官網](https://apple.com/Apple) 與 @[Orange 筆記](doc-Apple-1)'
    );

    outlineActiveTab.value = 'search';
    const searchDoc = createMockDocument({
      id: 'doc-search-multi',
      title: '搜尋測試',
      blocks: [
        createMockBlock({ id: 'sb1', type: 'paragraph', content: 'foo 和 foo 出現兩次' }),
        createMockBlock({ id: 'sb2', type: 'paragraph', content: '第三個 foo 在這裡' }),
      ],
    });
    const { container, unmount } = mountComponent(
      h(OutlineSidebar, {
        document: searchDoc,
        onJumpToBlock: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const input = container.querySelector('.nui-search-native-input') as HTMLInputElement;
    input.value = 'foo';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();

    // 共 3 處匹配，點擊第 2 個區塊結果列應跳至第 3 項（flatIdx = 2）而非 idx = 1
    const resultItems = container.querySelectorAll('.outline-search-result-item');
    expect(resultItems.length).toBe(2);
    expect(resultItems[0].querySelectorAll('.nui-search-highlight').length).toBe(2);

    (resultItems[1] as HTMLElement).click();
    await waitNextTick();
    const statusLabel = container.querySelector('.nui-search-status-label')?.textContent;
    expect(statusLabel).toContain('第 3 項，共 3 項');

    // 切換至正規表示式模式並驗證 (foo|這裡) 完整高亮
    const optBtn = container.querySelector('.nui-search-options-btn') as HTMLButtonElement;
    optBtn.click();
    await waitNextTick();
    const regexBtn = Array.from(container.querySelectorAll('.nui-search-menu-item')).find((b) =>
      b.textContent?.includes('正規表示式')
    ) as HTMLButtonElement;
    expect(regexBtn).toBeTruthy();
    regexBtn.click();
    await waitNextTick();

    input.value = '(foo|這裡)';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    const regexHighlights = container.querySelectorAll('.nui-search-highlight');
    expect(regexHighlights.length).toBe(4);
  });

  it('#9-9 & #9-15: 句中輸入 Slash / Mention 可精準替換且保留後半段文字；取消卡片化不搶發 deleteDoc、保留軟刪條目、保護他頁共用子頁並支援 Undo 還原', async () => {
    const apiDeleteSpy = vi.spyOn(ApiService, 'deleteDoc').mockResolvedValue(undefined);
    const prevSharedCache = sharedDocsCache.value;
    sharedDocsCache.value = {
      'other-active-doc': createMockDocument({
        id: 'other-active-doc',
        title: '他頁共用父文件',
        blocks: [
          createMockBlock({
            id: 'other-b1',
            type: 'card',
            content: '共用子卡片',
            meta: { subDocId: 'sub-shared-2', cardTitle: '共用子卡片' },
          }),
        ],
      }),
    };
    workspaceMeta.value = {
      workspaceId: 'ws-1',
      folders: [],
      docMeta: {
        'sub-orphan-1': { id: 'sub-orphan-1', title: '子卡片', updatedAt: Date.now(), isSubDoc: true, deletedAt: 0 },
        'sub-shared-2': { id: 'sub-shared-2', title: '共用子卡片', updatedAt: Date.now(), isSubDoc: true, deletedAt: 0 },
        'other-active-doc': { id: 'other-active-doc', title: '他頁共用父文件', updatedAt: Date.now(), deletedAt: 0 },
      },
    } as any;

    const doc = createMockDocument({
      id: 'doc-mid-and-orphan',
      title: '句中替換與孤兒測試',
      blocks: [
        createMockBlock({ id: 'b-mid', type: 'paragraph', content: '前文 / 後文' }),
        createMockBlock({
          id: 'b-card',
          type: 'card',
          content: '子卡片',
          meta: { subDocId: 'sub-orphan-1', cardTitle: '子卡片', cardStyle: 'top-cover' },
        }),
        createMockBlock({
          id: 'b-card-shared',
          type: 'card',
          content: '共用子卡片',
          meta: { subDocId: 'sub-shared-2', cardTitle: '共用子卡片', cardStyle: 'top-cover' },
        }),
      ],
    });
    const relatedDoc = createMockDocument({ id: 'doc-ref-1', title: '參考文檔' });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc, relatedDoc],
        backlinks: [],
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
      })
    );
    unmountFn = () => {
      sharedDocsCache.value = prevSharedCache;
      unmount();
    };
    await waitNextTick();

    // 1. 句中 Slash 替換：游標停在「前文 /」後方（offset = 4），選擇大標題後應保留後文
    const editable = container.querySelector('[contenteditable="true"]') as HTMLElement;
    const textNode = editable.firstChild as Text;
    const sel = window.getSelection()!;
    const range = document.createRange();
    range.setStart(textNode, 4);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);

    editable.dispatchEvent(new KeyboardEvent('keyup', { key: '/', bubbles: true }));
    await waitNextTick();
    const slashItems = Array.from(container.querySelectorAll('.nraft-slash-menu__item')) as HTMLElement[];
    const h1Item = slashItems.find((el) => el.textContent?.includes('大標題'));
    expect(h1Item).toBeDefined();
    h1Item!.click();
    await waitNextTick();

    const headingEl = container.querySelector('.nraft-block-item__heading') as HTMLElement;
    expect(headingEl).not.toBeNull();
    expect(headingEl.textContent?.trim()).toBe('前文 後文');

    // 2. 取消孤兒卡片化 -> 不搶跑呼叫 ApiService.deleteDoc，保留 docMeta 並標記 deletedAt > 0
    const unwrapBtns = container.querySelectorAll('button[title="取消卡片化，還原為段落文字"]');
    expect(unwrapBtns.length).toBe(2);
    (unwrapBtns[0] as HTMLButtonElement).click();
    await waitNextTick();
    expect(apiDeleteSpy).not.toHaveBeenCalled();
    expect(workspaceMeta.value?.docMeta?.['sub-orphan-1']).toBeDefined();
    expect(workspaceMeta.value?.docMeta?.['sub-orphan-1']?.deletedAt).toBeGreaterThan(0);

    // 3. 取消仍被他頁引用的共用卡片 -> 不誤標記 deletedAt
    const remainingUnwrapBtn = container.querySelector(
      'button[title="取消卡片化，還原為段落文字"]'
    ) as HTMLButtonElement;
    expect(remainingUnwrapBtn).not.toBeNull();
    remainingUnwrapBtn.click();
    await waitNextTick();
    expect(apiDeleteSpy).not.toHaveBeenCalled();
    expect(workspaceMeta.value?.docMeta?.['sub-shared-2']?.deletedAt || 0).toBe(0);

    // 4. 連續兩次 Cmd/Ctrl+Z Undo -> 復原兩張卡片且 sub-orphan-1 的 deletedAt 清零
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    await waitNextTick();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    await waitNextTick();
    expect(workspaceMeta.value?.docMeta?.['sub-orphan-1']?.deletedAt).toBe(0);
    expect(apiDeleteSpy).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // #9-15 CardBlockItem 全版型支援 isExpanded 折疊
  // -------------------------------------------------------------------------
  it('#9-15: CardBlockItem 所有 7 種卡片版型皆套用 isExpanded 收合行為', () => {
    const styles = ['top-cover', 'center-icon', 'split', 'full-bg', 'minimal', 'plain', 'paper'] as const;
    for (const cardStyle of styles) {
      const collapsedBlock = createMockBlock({
        type: 'card',
        content: '卡片標題',
        meta: {
          cardTitle: '卡片標題',
          cardExcerpt: '這是一段詳細摘要',
          cardStyle,
          isExpanded: false,
        },
      });
      const { container, unmount } = mountComponent(
        h(CardBlockItem, {
          block: collapsedBlock,
          index: 0,
          onUpdate: vi.fn(),
          onDrillDown: vi.fn(),
          onDeleteBlock: vi.fn(),
        })
      );
      expect(container.querySelector('.nui-rich-card--collapsed')).not.toBeNull();
      expect(container.querySelector('.nraft-subpage-card__excerpt')).toBeNull();
      if (cardStyle === 'paper') {
        expect(container.querySelector('.nui-card-paper-container')).toBeNull();
      }
      unmount();
    }
  });

  // -------------------------------------------------------------------------
  // #9-16 KanbanBlockItem 拖曳至卡片間隙保留正確插入點
  // -------------------------------------------------------------------------
  it('#9-16: KanbanBlockItem 欄位 onDragOver 依 clientY 計算插入位置，不再誤插欄底', async () => {
    const onUpdate = vi.fn();
    const kbBlock = createMockBlock({
      id: 'kb-gap-1',
      type: 'kanban',
      meta: {
        kanbanTitle: '測試看板',
        kanbanColumns: [
          {
            id: 'col-1',
            title: '待辦',
            color: 'blue',
            cards: [
              { id: 'c1', title: '卡片一', done: false },
              { id: 'c2', title: '卡片二', done: false },
              { id: 'c3', title: '卡片三', done: false },
            ],
          },
        ],
      },
    });
    const { container, unmount } = mountComponent(
      h(KanbanBlockItem, {
        block: kbBlock,
        index: 0,
        onUpdate,
        onDeleteBlock: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const colEl = container.querySelector('.nui-kanban-col[data-kanban-col-id="col-1"]') as HTMLElement;
    const cards = Array.from(container.querySelectorAll('.nui-kanban-card')) as HTMLElement[];
    // 模擬 3 張卡片的垂直位置：c1 (0..40), c2 (48..88), c3 (96..136)
    vi.spyOn(cards[0], 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 40, height: 40 } as DOMRect);
    vi.spyOn(cards[1], 'getBoundingClientRect').mockReturnValue({ top: 48, bottom: 88, height: 40 } as DOMRect);
    vi.spyOn(cards[2], 'getBoundingClientRect').mockReturnValue({ top: 96, bottom: 136, height: 40 } as DOMRect);

    // 開始拖曳 c3，拖到 c1 與 c2 間隙 (clientY = 44，小於 c2 中線 68) 後放開
    cards[2].dispatchEvent(new Event('dragstart', { bubbles: true }));
    await waitNextTick();

    const dragOverEv = new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 44 });
    colEl.dispatchEvent(dragOverEv);
    await waitNextTick();

    const dropEv = new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 44 });
    colEl.dispatchEvent(dropEv);
    await waitNextTick();

    expect(onUpdate).toHaveBeenCalled();
    const updatedCols = onUpdate.mock.calls[0][2].kanbanColumns;
    expect(updatedCols[0].cards.map((c: any) => c.id)).toEqual(['c1', 'c3', 'c2']);
  });

  // -------------------------------------------------------------------------
  // #9-17 每日筆記真實 Date 跨月與星期計算 + 新增任務不硬編碼 '1'
  // -------------------------------------------------------------------------
  it('#9-17: shiftDailyNoteTitle 正確跨月跨年計算星期，且每日筆記新增任務不硬編碼 "1"', async () => {
    expect(shiftDailyNoteTitle('3月30日', 1, 2026)).toMatchObject({
      datePrefix: '3月31日',
      fullTitle: '3月31日週二',
      isoDate: '2026-03-31',
    });
    expect(shiftDailyNoteTitle('3月31日', 1, 2026)).toMatchObject({
      datePrefix: '4月1日',
      fullTitle: '4月1日週三',
      isoDate: '2026-04-01',
    });
    expect(shiftDailyNoteTitle('3月1日', -1, 2026)).toMatchObject({
      datePrefix: '2月28日',
      fullTitle: '2月28日週六',
      isoDate: '2026-02-28',
    });
    expect(shiftDailyNoteTitle('1月1日', -1, 2026)).toMatchObject({
      datePrefix: '12月31日',
      fullTitle: '12月31日週三',
      isoDate: '2025-12-31',
    });

    const onQuickCreateDoc = vi.fn(async (title: string) =>
      createMockDocument({ id: 'task-new-1', title })
    );
    const onSave = vi.fn();
    const dailyDoc = createMockDocument({
      id: 'daily-1125',
      title: '11月25日週三',
      createdAt: new Date(2026, 10, 25).getTime(),
      blocks: [createMockBlock({ type: 'paragraph', content: '' })],
    });
    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: dailyDoc,
        allDocs: [dailyDoc],
        backlinks: [],
        onSave,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const addDailyTaskBtn = container.querySelector('.add-daily-task-btn') as HTMLButtonElement;
    expect(addDailyTaskBtn).not.toBeNull();
    addDailyTaskBtn.click();
    await waitNextTick();

    expect(onQuickCreateDoc).toHaveBeenCalledTimes(1);
    expect(onQuickCreateDoc.mock.calls[0][0]).not.toBe('1');
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        isTask: true,
        taskSchedule: '2026-11-25',
      })
    );
  });

  // -------------------------------------------------------------------------
  // #9-18 ShareExportModal 移除雙重 saveDoc 競態 + HistorySidebar 顯示 ✕ 刪除鈕
  // -------------------------------------------------------------------------
  it('#9-18: ShareExportModal 有 onDocUpdated 時不再雙重呼叫 ApiService.saveDoc，且 HistorySidebar 刪除快照按鈕可見', async () => {
    const saveDocSpy = vi.spyOn(ApiService, 'saveDoc').mockResolvedValue(undefined as any);
    vi.spyOn(ApiService, 'getWorkspaceMembers').mockResolvedValue([]);
    const onDocUpdated = vi.fn();
    const doc = createMockDocument({
      id: 'doc-share-race',
      title: '協作文件',
      collaborators: [{ email: 'alice@example.com', role: 'editor', name: 'alice' }],
    });

    const { container, unmount } = mountComponent(
      h(ShareExportModal, {
        document: doc,
        onClose: vi.fn(),
        onDocUpdated,
      })
    );
    await waitNextTick();

    // 移除現有協作者 -> 只觸發 onDocUpdated，絕不再直呼 ApiService.saveDoc
    const removeBtn = container.querySelector('.nui-collab-delete-btn') as HTMLButtonElement;
    expect(removeBtn).not.toBeNull();
    removeBtn.click();
    await waitNextTick();
    expect(onDocUpdated).toHaveBeenCalledTimes(1);
    expect(saveDocSpy).not.toHaveBeenCalled();
    unmount();

    // HistorySidebar 刪除按鈕含可見 ✕ 圖示
    vi.spyOn(LocalDocStore, 'getSnapshots').mockResolvedValue([
      {
        id: 'snap-1',
        docId: doc.id,
        title: doc.title,
        blocks: doc.blocks,
        timestamp: Date.now(),
        summary: '手動快照',
        isManual: true,
      },
    ]);
    const { container: histBox, unmount: unmountHist } = mountComponent(
      h(HistorySidebar, {
        document: doc,
        onRestore: vi.fn(),
        onClose: vi.fn(),
      })
    );
    unmountFn = unmountHist;
    await waitNextTick(50);

    const delSnapBtn = histBox.querySelector('.nraft-history-item__del') as HTMLButtonElement;
    expect(delSnapBtn).not.toBeNull();
    expect(delSnapBtn.textContent?.trim()).toBe('✕');
  });
});
