import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render, Fragment } from 'preact';
import { useState } from 'preact/hooks';
import { OutlineSidebar } from '../../src/components/Editor/OutlineSidebar';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { Document, Block } from '../../src/types';
import { currentDoc, workspaceMeta, currentDocRole } from '../../src/state/docs';
import {
  activeView,
  showFormatPanel,
  outlineActiveTab,
  docFindState,
  isSharedDocView,
  sidebarCollapsed,
} from '../../src/state/ui';
import {
  FIND_MATCHES_HIGHLIGHT_NAME,
  FIND_ACTIVE_HIGHLIGHT_NAME,
  FIND_FALLBACK_OVERLAY_CLASS,
} from '../../src/utils/docFindHighlight';
import { waitNextTick } from '../test_helpers';

class MockHighlight {
  priority = 0;
  ranges: AbstractRange[];
  constructor(...ranges: AbstractRange[]) {
    this.ranges = ranges;
  }
}

function createTestDocument(overrides?: Partial<Document>): Document {
  return {
    id: 'doc-find-hl-1',
    workspaceId: 'ws-default',
    title: '自然語言查詢',
    blocks: [
      {
        id: 'blk-code',
        type: 'code',
        content: 'const msg = "條件顯示結果";',
        meta: { language: 'typescript' },
      },
      {
        id: 'blk-list-1',
        type: 'list',
        content: '成功率須同時**顯示**分子與分母。',
        meta: { ordered: true, orderIndex: 1 },
      },
      {
        id: 'blk-list-2',
        type: 'list',
        content: '低樣本須顯示警示，並再次顯示門檻說明。',
        meta: { ordered: true, orderIndex: 2 },
      },
      {
        id: 'blk-para-diacritic',
        type: 'paragraph',
        content: 'Café 系統與 cafe 說明',
      },
    ],
    updatedAt: Date.now(),
    ...overrides,
  };
}

function FindHighlightTestHost({
  initialDoc,
  showSidebar = true,
}: {
  initialDoc: Document;
  showSidebar?: boolean;
}) {
  const [doc, setDoc] = useState<Document>(initialDoc);

  const handleSave = (nextDoc: Document) => {
    setDoc(nextDoc);
    currentDoc.value = nextDoc;
  };

  const handleUpdateBlocks = (nextBlocks: Block[]) => {
    const nextDoc = { ...doc, blocks: nextBlocks, updatedAt: Date.now() };
    setDoc(nextDoc);
    currentDoc.value = nextDoc;
  };

  return h(
    Fragment,
    null,
    showSidebar &&
      h(OutlineSidebar, {
        document: doc,
        onJumpToBlock: vi.fn(),
        onUpdateBlocks: handleUpdateBlocks,
        onUpdateDocument: handleSave,
      }),
    h(BlockEditor, {
      document: doc,
      onSave: handleSave,
    })
  );
}

describe('文件內「尋找與取代」主編輯畫布螢光標記測試套件', () => {
  let container: HTMLDivElement;
  let mockRegistry: Map<string, MockHighlight>;
  let originalOwnCssDesc: PropertyDescriptor | undefined;
  let originalHighlightDesc: PropertyDescriptor | undefined;

  const installMockHighlightApi = () => {
    mockRegistry = new Map<string, MockHighlight>();
    Object.defineProperty(globalThis, 'CSS', {
      value: { highlights: mockRegistry },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'Highlight', {
      value: MockHighlight,
      configurable: true,
      writable: true,
    });
  };

  const uninstallMockHighlightApi = () => {
    Object.defineProperty(globalThis, 'CSS', {
      value: {},
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'Highlight', {
      value: undefined,
      configurable: true,
      writable: true,
    });
  };

  beforeEach(() => {
    originalOwnCssDesc = Object.getOwnPropertyDescriptor(globalThis, 'CSS');
    originalHighlightDesc = Object.getOwnPropertyDescriptor(globalThis, 'Highlight');
    installMockHighlightApi();

    container = document.createElement('div');
    document.body.appendChild(container);
    vi.clearAllMocks();

    showFormatPanel.value = false;
    isSharedDocView.value = false;
    sidebarCollapsed.value = false;
    currentDocRole.value = 'owner';
    activeView.value = 'editor';
    outlineActiveTab.value = 'search';
    docFindState.value = null;
    workspaceMeta.value = {
      id: 'ws-default',
      name: '預設工作區',
      folders: [],
      docMeta: {},
    } as any;
  });

  afterEach(() => {
    if (container) {
      render(null, container);
      if (container.parentNode) {
        container.parentNode.removeChild(container);
      }
    }
    docFindState.value = null;
    outlineActiveTab.value = 'outline';
    if (originalOwnCssDesc) {
      Object.defineProperty(globalThis, 'CSS', originalOwnCssDesc);
    } else {
      delete (globalThis as any).CSS;
    }
    if (originalHighlightDesc) {
      Object.defineProperty(globalThis, 'Highlight', originalHighlightDesc);
    } else {
      delete (globalThis as any).Highlight;
    }
  });

  it('TC-FIND-HL-01: 左側搜尋文字時，主畫布所有相符區段（含程式碼、粗體與多筆清單）皆透過 CSS.highlights 螢光標記且零 DOM 污染', async () => {
    const doc = createTestDocument();
    currentDoc.value = doc;
    render(h(FindHighlightTestHost, { initialDoc: doc }), container);
    await waitNextTick(40);

    const searchInput = container.querySelector('.nui-search-native-input') as HTMLInputElement;
    expect(searchInput).toBeTruthy();

    searchInput.value = '顯示';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick(60);

    // 共有 4 處「顯示」：blk-code(1) + blk-list-1(1) + blk-list-2(2)
    // 第 1 處為 active（priority=2），其餘 3 處為 matches（priority=1）
    const activeHl = mockRegistry.get(FIND_ACTIVE_HIGHLIGHT_NAME);
    const matchHl = mockRegistry.get(FIND_MATCHES_HIGHLIGHT_NAME);

    expect(activeHl).toBeTruthy();
    expect(matchHl).toBeTruthy();
    expect(activeHl!.priority).toBe(2);
    expect(matchHl!.priority).toBe(1);
    expect(activeHl!.ranges.length).toBe(1);
    expect(matchHl!.ranges.length).toBe(3);

    expect(activeHl!.ranges[0].toString()).toBe('顯示');
    expect(matchHl!.ranges.map((r) => r.toString())).toEqual(['顯示', '顯示', '顯示']);

    // 確認第一個 active range 位於程式碼區塊內
    const codeBlockEl = container.querySelector('#block-blk-code')!;
    expect(codeBlockEl.contains(activeHl!.ranges[0].startContainer)).toBe(true);

    // 確認零 DOM 污染：右側主畫布所有區塊內不可插入任何 <mark> 臨時節點
    const canvasMarks = container.querySelectorAll('.nraft-editor__blocks mark');
    expect(canvasMarks.length).toBe(0);
  });

  it('TC-FIND-HL-02: 點擊下一項／上一項與結果卡片時，active 螢光焦點精準跨區塊與區塊內切換', async () => {
    const doc = createTestDocument();
    currentDoc.value = doc;
    render(h(FindHighlightTestHost, { initialDoc: doc }), container);
    await waitNextTick(40);

    const searchInput = container.querySelector('.nui-search-native-input') as HTMLInputElement;
    searchInput.value = '顯示';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick(60);

    const nextBtn = container.querySelector('button[aria-label="下一個符合項目"]') as HTMLButtonElement;
    const prevBtn = container.querySelector('button[aria-label="上一個符合項目"]') as HTMLButtonElement;

    // 按一次「下一項」→ 第 2 項（blk-list-1 內粗體「顯示」）
    nextBtn.click();
    await waitNextTick(60);
    let activeHl = mockRegistry.get(FIND_ACTIVE_HIGHLIGHT_NAME)!;
    expect(activeHl.ranges.length).toBe(1);
    expect(container.querySelector('#block-blk-list-1')!.contains(activeHl.ranges[0].startContainer)).toBe(true);

    // 再按一次「下一項」→ 第 3 項（blk-list-2 第 1 個「顯示」）
    nextBtn.click();
    await waitNextTick(60);
    activeHl = mockRegistry.get(FIND_ACTIVE_HIGHLIGHT_NAME)!;
    const list2El = container.querySelector('#block-blk-list-2')!;
    expect(list2El.contains(activeHl.ranges[0].startContainer)).toBe(true);
    const firstOffsetInList2 = activeHl.ranges[0].startOffset;

    // 再按一次「下一項」→ 第 4 項（同一區塊 blk-list-2 第 2 個「顯示」，偏移量必須大於第 1 個）
    nextBtn.click();
    await waitNextTick(60);
    activeHl = mockRegistry.get(FIND_ACTIVE_HIGHLIGHT_NAME)!;
    expect(list2El.contains(activeHl.ranges[0].startContainer)).toBe(true);
    expect(activeHl.ranges[0].startOffset).toBeGreaterThan(firstOffsetInList2);

    // 按「上一項」回到第 3 項
    prevBtn.click();
    await waitNextTick(60);
    activeHl = mockRegistry.get(FIND_ACTIVE_HIGHLIGHT_NAME)!;
    expect(activeHl.ranges[0].startOffset).toBe(firstOffsetInList2);
  });

  it('TC-FIND-HL-03: 執行「取代」與「全部取代」後，畫布螢光標記即時更新與歸零', async () => {
    const doc = createTestDocument();
    currentDoc.value = doc;
    render(h(FindHighlightTestHost, { initialDoc: doc }), container);
    await waitNextTick(40);

    // 切換至「尋找與取代」模式
    const modeBtn = container.querySelector('.nui-search-mode-btn') as HTMLButtonElement;
    modeBtn.click();
    await waitNextTick(20);
    const replaceModeOpt = Array.from(container.querySelectorAll('.nui-search-menu-item')).find((el) =>
      el.textContent?.includes('尋找與取代')
    ) as HTMLButtonElement;
    replaceModeOpt.click();
    await waitNextTick(20);

    const inputs = container.querySelectorAll('.nui-search-native-input');
    const searchInput = inputs[0] as HTMLInputElement;
    const replaceInput = inputs[1] as HTMLInputElement;

    searchInput.value = '顯示';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    replaceInput.value = '呈現';
    replaceInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick(60);

    expect(mockRegistry.get(FIND_ACTIVE_HIGHLIGHT_NAME)!.ranges.length).toBe(1);
    expect(mockRegistry.get(FIND_MATCHES_HIGHLIGHT_NAME)!.ranges.length).toBe(3);

    // 單筆取代（取代第 1 處後應剩 3 處：1 active + 2 matches）
    const replaceBtn = container.querySelector('.nui-btn-replace') as HTMLButtonElement;
    replaceBtn.click();
    await waitNextTick(80);

    expect(mockRegistry.get(FIND_ACTIVE_HIGHLIGHT_NAME)!.ranges.length).toBe(1);
    expect(mockRegistry.get(FIND_MATCHES_HIGHLIGHT_NAME)!.ranges.length).toBe(2);

    // 全部取代後，兩個 highlight key 皆應自動移除
    const replaceAllBtn = container.querySelector('.nui-btn-replace-all') as HTMLButtonElement;
    replaceAllBtn.click();
    await waitNextTick(80);

    expect(mockRegistry.has(FIND_ACTIVE_HIGHLIGHT_NAME)).toBe(false);
    expect(mockRegistry.has(FIND_MATCHES_HIGHLIGHT_NAME)).toBe(false);
  });

  it('TC-FIND-HL-04: 清空搜尋、切換分頁或卸載側邊欄時徹底清除畫布高亮，且不誤清外部 Highlight key', async () => {
    const doc = createTestDocument();
    currentDoc.value = doc;
    // 預先放入一個無關外部 Highlight，驗證不會被 clear() 誤殺
    const externalHl = new MockHighlight();
    mockRegistry.set('third-party-highlight', externalHl);

    render(h(FindHighlightTestHost, { initialDoc: doc }), container);
    await waitNextTick(40);

    const searchInput = container.querySelector('.nui-search-native-input') as HTMLInputElement;
    searchInput.value = '顯示';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick(60);

    expect(mockRegistry.has(FIND_ACTIVE_HIGHLIGHT_NAME)).toBe(true);
    expect(mockRegistry.has(FIND_MATCHES_HIGHLIGHT_NAME)).toBe(true);

    // 清空搜尋框
    const clearBtn = container.querySelector('.nui-search-clear-inline') as HTMLButtonElement;
    clearBtn.click();
    await waitNextTick(60);

    expect(mockRegistry.has(FIND_ACTIVE_HIGHLIGHT_NAME)).toBe(false);
    expect(mockRegistry.has(FIND_MATCHES_HIGHLIGHT_NAME)).toBe(false);
    expect(mockRegistry.get('third-party-highlight')).toBe(externalHl);

    // 重新輸入後，切換分頁至「目錄」也必須立刻清除
    searchInput.value = '顯示';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick(60);
    expect(mockRegistry.has(FIND_ACTIVE_HIGHLIGHT_NAME)).toBe(true);

    outlineActiveTab.value = 'outline';
    await waitNextTick(60);

    expect(mockRegistry.has(FIND_ACTIVE_HIGHLIGHT_NAME)).toBe(false);
    expect(mockRegistry.has(FIND_MATCHES_HIGHLIGHT_NAME)).toBe(false);
    expect(mockRegistry.get('third-party-highlight')).toBe(externalHl);
  });

  it('TC-FIND-HL-05: 支援忽略變音符號、區分大小寫與正規表示式選項於主畫布完全同步', async () => {
    const doc = createTestDocument();
    currentDoc.value = doc;
    render(h(FindHighlightTestHost, { initialDoc: doc }), container);
    await waitNextTick(40);

    const searchInput = container.querySelector('.nui-search-native-input') as HTMLInputElement;
    searchInput.value = 'cafe';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick(60);

    // 預設 ignoreDiacritics=true, caseSensitive=false → 同時高亮 "Café" 與 "cafe"（1 active + 1 match）
    let activeHl = mockRegistry.get(FIND_ACTIVE_HIGHLIGHT_NAME)!;
    let matchHl = mockRegistry.get(FIND_MATCHES_HIGHLIGHT_NAME)!;
    expect(activeHl.ranges[0].toString()).toBe('Café');
    expect(matchHl.ranges[0].toString()).toBe('cafe');

    // 開啟設定選單 → 勾選「區分大小寫」
    const optionsBtn = container.querySelector('.nui-search-options-btn') as HTMLButtonElement;
    optionsBtn.click();
    await waitNextTick(20);
    const caseBtn = Array.from(container.querySelectorAll('.nui-search-menu-item')).find((el) =>
      el.textContent?.includes('區分大小寫')
    ) as HTMLButtonElement;
    caseBtn.click();
    await waitNextTick(60);

    // 僅剩小寫 "cafe"（1 active、0 extra match）
    activeHl = mockRegistry.get(FIND_ACTIVE_HIGHLIGHT_NAME)!;
    expect(activeHl.ranges.length).toBe(1);
    expect(activeHl.ranges[0].toString()).toBe('cafe');
    expect(mockRegistry.has(FIND_MATCHES_HIGHLIGHT_NAME)).toBe(false);

    // 切換為正規表示式模式並搜尋「分子|分母」
    const regexBtn = Array.from(container.querySelectorAll('.nui-search-menu-item')).find((el) =>
      el.textContent?.includes('正規表示式')
    ) as HTMLButtonElement;
    regexBtn.click();
    await waitNextTick(20);

    searchInput.value = '分子|分母';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick(60);

    activeHl = mockRegistry.get(FIND_ACTIVE_HIGHLIGHT_NAME)!;
    matchHl = mockRegistry.get(FIND_MATCHES_HIGHLIGHT_NAME)!;
    expect(activeHl.ranges[0].toString()).toBe('分子');
    expect(matchHl.ranges[0].toString()).toBe('分母');
  });

  it('TC-FIND-HL-06: 不支援 CSS.highlights 的瀏覽器自動啟用非侵入式疊加層降級，且零修改文字節點', async () => {
    uninstallMockHighlightApi();

    const doc = createTestDocument();
    currentDoc.value = doc;
    render(h(FindHighlightTestHost, { initialDoc: doc }), container);
    await waitNextTick(40);

    const searchInput = container.querySelector('.nui-search-native-input') as HTMLInputElement;
    searchInput.value = '顯示';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick(60);

    const overlay = container.querySelector(`.${FIND_FALLBACK_OVERLAY_CLASS}`);
    expect(overlay).toBeTruthy();
    const allRects = overlay!.querySelectorAll('.nraft-find-fallback-rect');
    const activeRects = overlay!.querySelectorAll('.nraft-find-fallback-rect--active');
    expect(allRects.length).toBe(4);
    expect(activeRects.length).toBe(1);

    // 同樣絕不污染 contentEditable DOM
    expect(container.querySelectorAll('.nraft-editor__blocks mark').length).toBe(0);

    // 清空搜尋後疊加層自動移除
    const clearBtn = container.querySelector('.nui-search-clear-inline') as HTMLButtonElement;
    clearBtn.click();
    await waitNextTick(60);
    expect(container.querySelector(`.${FIND_FALLBACK_OVERLAY_CLASS}`)).toBeNull();
  });

  it('TC-FIND-HL-07: 支援跨越行內粗體標籤邊界的文字匹配與表格儲存格標記，且絕不誤標按鈕、語言標籤與佔位提示', async () => {
    const doc = createTestDocument({
      id: 'doc-find-hl-edge',
      blocks: [
        {
          id: 'blk-cross-node',
          type: 'paragraph',
          content: '跨節點**顯**示測試',
        },
        {
          id: 'blk-table',
          type: 'table',
          content: '',
          meta: {
            tableHeaders: ['項目', '說明'],
            tableRows: [
              ['A', '表格內顯示數據'],
              ['B', ''],
            ],
          },
        },
        {
          id: 'blk-code-ui',
          type: 'code',
          content: 'const x = 1;',
          meta: { language: 'typescript' },
        },
      ],
    });
    currentDoc.value = doc;
    render(h(FindHighlightTestHost, { initialDoc: doc }), container);
    await waitNextTick(50);

    const searchInput = container.querySelector('.nui-search-native-input') as HTMLInputElement;
    searchInput.value = '顯示';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick(60);

    // 跨節點 **顯**示 與表格儲存格內的「顯示」都應正確高亮（跨 TextNode Range 與表格文字皆命中）
    const matchHl = mockRegistry.get(FIND_MATCHES_HIGHLIGHT_NAME)!;
    expect(matchHl).toBeTruthy();
    expect(matchHl.ranges.length).toBe(2);
    expect(matchHl.ranges[0].toString()).toBe('顯示');
    expect(matchHl.ranges[0].startContainer).not.toBe(matchHl.ranges[0].endContainer);
    expect(matchHl.ranges[1].toString()).toBe('顯示');
    expect(container.querySelector('#block-blk-table')!.contains(matchHl.ranges[1].startContainer)).toBe(true);

    // 搜尋 UI 按鈕與佔位文字（如「複製代碼」、「輸入內容」）絕不應被誤標
    searchInput.value = '複製代碼';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick(60);
    expect(mockRegistry.has(FIND_ACTIVE_HIGHLIGHT_NAME)).toBe(false);
    expect(mockRegistry.has(FIND_MATCHES_HIGHLIGHT_NAME)).toBe(false);

    searchInput.value = '輸入內容';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick(60);
    expect(mockRegistry.has(FIND_ACTIVE_HIGHLIGHT_NAME)).toBe(false);
    expect(mockRegistry.has(FIND_MATCHES_HIGHLIGHT_NAME)).toBe(false);
  });
});
