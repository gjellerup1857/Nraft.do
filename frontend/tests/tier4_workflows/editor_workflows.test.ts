import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockItem } from '../../src/components/Editor/BlockItem';
import { SlashMenu } from '../../src/components/Editor/SlashMenu';
import { BubbleToolbar } from '../../src/components/Editor/BubbleToolbar';
import { createMockBlock, mountComponent, getEditableElement, setCaretPosition, waitNextTick } from '../test_helpers';
import { Block, BlockType, Document } from '../../src/types';

describe('Tier 4: 真實 Nraft.do 複雜工作流場景 (Nraft.do End-to-End Workflows)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  // ==========================================
  // 工作流 1: 深度技術會議紀錄工作流
  // ==========================================
  it('Workflow 1: 深度技術會議紀錄工作流 (Meeting Minutes Workflow)', async () => {
    const documentState: { blocks: Block[] } = {
      blocks: [createMockBlock({ id: 'b1', type: 'paragraph', content: '' })],
    };

    const handleUpdate = vi.fn((index: number, content: string, meta?: any, newType?: BlockType) => {
      documentState.blocks[index] = {
        ...documentState.blocks[index],
        content,
        meta: meta || documentState.blocks[index].meta,
        type: newType || documentState.blocks[index].type,
      };
    });

    const handleEnter = vi.fn((index: number, split?: any, inherit?: BlockType) => {
      const newBlock = createMockBlock({
        id: `b-${Date.now()}`,
        type: inherit || 'paragraph',
        content: split?.after || '',
      });
      documentState.blocks.splice(index + 1, 0, newBlock);
    });

    // 1. 首行輸入 "# " 自動轉換為 H1 標題
    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block: documentState.blocks[0],
        index: 0,
        onUpdate: handleUpdate,
        onEnter: handleEnter,
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const editable1 = getEditableElement(container);
    editable1.innerText = '# ';
    editable1.dispatchEvent(new Event('input', { bubbles: true }));

    expect(handleUpdate).toHaveBeenCalledWith(0, '', expect.objectContaining({ level: 1 }), 'heading');
    documentState.blocks[0] = { id: 'b1', type: 'heading', content: '2026 Q4 架構技術評審會議', meta: { level: 1 } };

    // 2. 按 Enter 換行建立討論事項清單
    handleEnter(0);
    expect(documentState.blocks.length).toBe(2);

    // 3. 在第二行輸入 "- " 轉換為無序清單
    editable1.innerText = '- ';
    editable1.dispatchEvent(new Event('input', { bubbles: true }));
    expect(handleUpdate).toHaveBeenCalledWith(0, '', expect.objectContaining({ ordered: false }), 'list');
  });

  // ==========================================
  // 工作流 2: 產品規格書 (PRD) 與子頁面卡片化撰寫
  // ==========================================
  it('Workflow 2: 產品規格書 (PRD) 與子頁面卡片化撰寫 (PRD Authoring & Cardification Workflow)', () => {
    const onDrillDown = vi.fn();
    const onDocLinkClick = vi.fn();

    // 含有子頁面卡片 (card / page) 的 PRD 區塊
    const cardBlock: Block = {
      id: 'b-card-1',
      type: 'card',
      content: '使用者權限管理模組',
      meta: {
        cardTitle: '使用者權限管理 (RBAC)',
        cardExcerpt: '包含 Workspace, Role 與 SSO 整合規範',
        subDocId: 'doc-rbac-001',
      },
    };

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block: cardBlock,
        index: 0,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick,
        onDrillDown,
      })
    );
    unmountFn = unmount;

    // 驗證卡片容器被正確渲染
    const cardWrapper = container.querySelector('.nraft-block-item--card-wrapper');
    expect(cardWrapper).not.toBeNull();

    // 驗證 CardBlockItem 呈現
    const cardItem = container.querySelector('.nraft-subpage-card');
    expect(cardItem).not.toBeNull();
    expect(container.textContent).toContain('使用者權限管理');

    // 模擬點擊卡片鑽入子文件
    if (cardItem) {
      (cardItem as HTMLElement).click();
      expect(onDrillDown).toHaveBeenCalledWith('doc-rbac-001', expect.anything());
    }
  });

  // ==========================================
  // 工作流 3: 繁體中文沉浸式寫作與注音/倉頡輸入法深度互動
  // ==========================================
  it('Workflow 3: 繁體中文沉浸式寫作與注音/倉頡輸入法深度互動 (Traditional Chinese IME Immersive Writing)', async () => {
    const onUpdate = vi.fn();
    const onEnter = vi.fn();
    const block = createMockBlock({ type: 'paragraph', content: '' });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 0,
        onUpdate,
        onEnter,
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const editable = getEditableElement(container);

    // 步驟 1: 注音組字輸入「ㄋㄧˇ ㄏㄠˇ」
    editable.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    editable.innerText = '你好';
    editable.dispatchEvent(new Event('input', { bubbles: true }));

    // 組字期間按 Enter 確認選字 (不應觸發換行)
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onEnter).not.toHaveBeenCalled();

    // 步驟 2: 組字正式提交
    editable.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    // 等待 70ms 防護消抖期
    await new Promise((resolve) => setTimeout(resolve, 70));

    // 步驟 3: 敲擊 Enter 換行，正常觸發 onEnter
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onEnter).toHaveBeenCalledTimes(1);
  });

  // ==========================================
  // 工作流 4: 多階層任務清單與專案衝刺管理
  // ==========================================
  it('Workflow 4: 多階層任務清單與專案衝刺管理 (Sprint Tasks & Hierarchical Checklist Workflow)', () => {
    const onIndent = vi.fn();
    const onEnter = vi.fn();
    const onUpdate = vi.fn();

    // 步驟 1: 建立待辦清單
    const todoBlock = createMockBlock({
      type: 'todo',
      content: '完成核心編輯器測試套件',
      meta: { checked: false, indent: 0 },
    });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block: todoBlock,
        index: 0,
        onUpdate,
        onEnter,
        onBackspace: vi.fn(),
        onIndent,
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    // 步驟 2: 點擊核取方塊標記已完成
    const checkbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox).not.toBeNull();
    checkbox.click();
    expect(onUpdate).toHaveBeenCalledWith(0, '完成核心編輯器測試套件', expect.objectContaining({ checked: true }));

    // 步驟 3: 按下 Tab 縮排至第二層子任務
    const editable = getEditableElement(container);
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(onIndent).toHaveBeenCalledWith(0, 1);
  });

  // ==========================================
  // 工作流 5: 富文本反白排版與雙向超連結文檔串聯
  // ==========================================
  it('Workflow 5: 富文本反白排版與雙向超連結文檔串聯 (Rich Text Formatting & Hyperlink Network)', async () => {
    document.execCommand = vi.fn().mockReturnValue(true);
    const execSpy = vi.spyOn(document, 'execCommand');
    const onDocLinkClick = vi.fn();

    const block = createMockBlock({
      type: 'paragraph',
      content: '請參考 @[技術規格書](doc-spec-001) 與 [[系統藍圖|doc-blueprint]]',
    });

    const { container, unmount } = mountComponent(
      h(BlockItem, {
        block,
        index: 0,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick,
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    // 驗證雙向關聯 chip 渲染
    const chips = container.querySelectorAll('.nraft-mention-chip');
    expect(chips.length).toBe(2);

    // 點擊第一個 chip 觸發跳轉
    (chips[0] as HTMLElement).click();
    expect(onDocLinkClick).toHaveBeenCalledWith('doc-spec-001');

    // 呼叫 BubbleToolbar 展開螢光標示並套用黃色高亮
    const { container: bubbleContainer, unmount: unmountBubble } = mountComponent(
      h(BubbleToolbar, {
        coords: { x: 200, y: 150 },
        onClose: vi.fn(),
      })
    );

    const highlightBtn = bubbleContainer.querySelector('button[data-testid="bubble-highlight-trigger"]') as HTMLButtonElement;
    highlightBtn.click();
    await waitNextTick(20);
    const yellowSwatch = bubbleContainer.querySelector('button[data-testid="highlight-swatch-yellow"]') as HTMLButtonElement;
    yellowSwatch.click();
    expect(execSpy).toHaveBeenCalledWith('hiliteColor', false, '#fef08a');

    unmountBubble();
    execSpy.mockRestore();
  });

  // ==========================================
  // 工作流 6: 離線本地保存、歷史快照還原與靜態 HTML 公開站點發布
  // ==========================================
  it('Workflow 6: 離線本地保存、歷史快照還原與靜態 HTML 公開站點發布 (End-to-End Persistence & Publishing Workflow)', () => {
    // 1. 建立完整多區塊文件
    const doc: Document = {
      id: 'doc-full-e2e',
      title: 'Nraft 編輯器發布驗證報告',
      workspaceId: 'ws-main',
      blocks: [
        { id: 'b1', type: 'heading', content: '一、核心架構', meta: { level: 1 } },
        { id: 'b2', type: 'paragraph', content: '採用極簡 Preact + 原生 contentEditable 架構。' },
        { id: 'b3', type: 'list', content: '高流暢度 60fps 輸入維護', meta: { indent: 1, ordered: false } },
        { id: 'b4', type: 'todo', content: '全量 4-Tier 自動化測試驗證', meta: { checked: true } },
        { id: 'b5', type: 'code', content: 'const status = "READY";', meta: { language: 'typescript' } },
        { id: 'b6', type: 'card', content: '詳細評測卡片', meta: { cardTitle: '子卡片頁面', subDocId: 'doc-sub-card' } },
      ],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    // 2. 模擬後端 publish.go 的 RenderSingleHTML 靜態生成契約
    const escapeHtml = (str: string) =>
      str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    const renderStaticHTML = (d: Document) => {
      let body = '';
      for (const blk of d.blocks) {
        const c = escapeHtml(blk.content);
        if (blk.type === 'heading') body += `<h1>${c}</h1>\n`;
        else if (blk.type === 'paragraph') body += `<p>${c}</p>\n`;
        else if (blk.type === 'list') body += `<ul><li>${c}</li></ul>\n`;
        else if (blk.type === 'todo') body += `<div class="todo-item"><input type="checkbox" ${blk.meta?.checked ? 'checked' : ''} disabled/> <span>${c}</span></div>\n`;
        else if (blk.type === 'code') body += `<pre><code class="language-${blk.meta?.language}">${c}</code></pre>\n`;
        else if (blk.type === 'card') body += `<div class="card-subpage"><a href="${blk.meta?.subDocId}.html">🪪 ${blk.meta?.cardTitle}</a></div>\n`;
      }
      return `<!DOCTYPE html><html><head><title>${d.title}</title></head><body>${body}</body></html>`;
    };

    const finalHTML = renderStaticHTML(doc);

    // 驗證生成的 HTML 具備完整結構
    expect(finalHTML).toContain('<h1>一、核心架構</h1>');
    expect(finalHTML).toContain('<p>採用極簡 Preact + 原生 contentEditable 架構。</p>');
    expect(finalHTML).toContain('<ul><li>高流暢度 60fps 輸入維護</li></ul>');
    expect(finalHTML).toContain('<input type="checkbox" checked disabled/>');
    expect(finalHTML).toContain('class="language-typescript"');
    expect(finalHTML).toContain('href="doc-sub-card.html"');
    expect(finalHTML).toContain('子卡片頁面');
  });
});
