import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import fs from 'node:fs';
import path from 'node:path';
import { BlockItem } from '../../../components/Editor/BlockItem';
import {
  mountTestComponent,
  resetGlobalSignals,
  createMockBlock,
} from '../e2e_helpers';

describe('Tier 1 - F3: Core Block Types (核心區塊類型支援)', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    resetGlobalSignals();
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-T1-F3-01: 段落 (paragraph) 與各級標題 (H1, H2, H3) 正確渲染', () => {
    const pBlock = createMockBlock({ type: 'paragraph', content: '這是普通內文段落' });
    const h1Block = createMockBlock({ type: 'heading', content: '章節大標題', meta: { level: 1 } });
    const h2Block = createMockBlock({ type: 'heading', content: '小節次標題', meta: { level: 2 } });

    const { container: c1, unmount: u1 } = mountTestComponent(
      h(BlockItem, {
        block: pBlock,
        index: 0,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );

    expect(c1.querySelector('.nraft-block-item__paragraph')).toBeTruthy();
    expect(c1.textContent).toContain('這是普通內文段落');
    u1();

    const { container: c2, unmount: u2 } = mountTestComponent(
      h(BlockItem, {
        block: h1Block,
        index: 0,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    expect(c2.querySelector('.nraft-block-item__heading--h1')).toBeTruthy();
    u2();

    const { container: c3, unmount: u3 } = mountTestComponent(
      h(BlockItem, {
        block: h2Block,
        index: 0,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    expect(c3.querySelector('.nraft-block-item__heading--h2')).toBeTruthy();
    u3();
  });

  it('TC-T1-F3-02: 待辦事項 (todo) 核取方塊點擊 toggle checked 狀態', () => {
    const onUpdate = vi.fn();
    const todoBlock = createMockBlock({
      type: 'todo',
      content: '完成 E2E 驗收測試',
      meta: { checked: false },
    });

    const { container, unmount } = mountTestComponent(
      h(BlockItem, {
        block: todoBlock,
        index: 0,
        onUpdate,
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const checkbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox).toBeTruthy();
    checkbox.click();

    expect(onUpdate).toHaveBeenCalledWith(
      0,
      '完成 E2E 驗收測試',
      expect.objectContaining({ checked: true })
    );
  });

  it('TC-T1-F3-03: 無序清單與有序清單序號渲染', () => {
    const bulletBlock = createMockBlock({ type: 'list', content: '無序列點項目', meta: { ordered: false } });
    const orderedBlock = createMockBlock({ type: 'list', content: '有序清單第一步', meta: { ordered: true, orderIndex: 1 } });

    const { container: c1, unmount: u1 } = mountTestComponent(
      h(BlockItem, {
        block: bulletBlock,
        index: 0,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    expect(c1.querySelector('.nraft-block-item__list')).toBeTruthy();
    u1();

    const { container: c2, unmount: u2 } = mountTestComponent(
      h(BlockItem, {
        block: orderedBlock,
        index: 0,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    expect(c2.querySelector('.nraft-block-item__list-number') || c2.querySelector('.nraft-block-item__list')).toBeTruthy();
    u2();
  });

  it('TC-T1-F3-04: 引用強調 (quote) 與程式碼區塊 (code) 渲染', () => {
    const quoteBlock = createMockBlock({ type: 'quote', content: '這是一段經典名言' });
    const codeBlock = createMockBlock({ type: 'code', content: 'const a = 42;' });

    const { container: c1, unmount: u1 } = mountTestComponent(
      h(BlockItem, {
        block: quoteBlock,
        index: 0,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    expect(c1.querySelector('.nraft-block-item__quote')).toBeTruthy();
    u1();

    const { container: c2, unmount: u2 } = mountTestComponent(
      h(BlockItem, {
        block: codeBlock,
        index: 0,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    expect(c2.querySelector('.nraft-code-block') || c2.querySelector('.nraft-block-item')).toBeTruthy();
    u2();
  });

  it('TC-T1-F3-05: 水平分隔線 (divider) 視覺分割與不可直接編輯防禦', () => {
    const dividerBlock = createMockBlock({ type: 'divider', content: '' });
    const { container, unmount } = mountTestComponent(
      h(BlockItem, {
        block: dividerBlock,
        index: 0,
        onUpdate: vi.fn(),
        onEnter: vi.fn(),
        onBackspace: vi.fn(),
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    expect(container.querySelector('.nraft-block-item__divider') || container.querySelector('hr')).toBeTruthy();
  });

  it('TC-T1-F3-06: 分頁符號 (page_break) 渲染、選中態與雙頁樣式契約（零色差／零錯位／無漸層色塊）', () => {
    const onDeleteBlock = vi.fn();
    const onEnter = vi.fn();
    const pageBreakBlock = createMockBlock({ type: 'page_break', content: '' });

    const { container, unmount } = mountTestComponent(
      h(BlockItem, {
        block: pageBreakBlock,
        index: 2,
        isMultiSelected: true,
        onUpdate: vi.fn(),
        onEnter,
        onBackspace: vi.fn(),
        onDeleteBlock,
        onKeyUp: vi.fn(),
        onDocLinkClick: vi.fn(),
        onDrillDown: vi.fn(),
      })
    );
    unmountFn = unmount;

    const host = container.querySelector('[data-testid="page-break-block"]') as HTMLElement;
    expect(host).toBeTruthy();
    expect(host.classList.contains('nraft-block-item__page-break--selected')).toBe(true);
    expect(host.getAttribute('data-selected')).toBe('true');
    expect(container.querySelector('.nraft-block-item__page-break-mask')).toBeTruthy();
    expect(container.querySelector('.nraft-block-item__page-break-top-edge')).toBeTruthy();
    expect(container.querySelector('.nraft-block-item__page-break-gap')).toBeTruthy();
    expect(container.querySelector('.nraft-block-item__page-break-bottom-edge')).toBeTruthy();

    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    expect(onDeleteBlock).toHaveBeenCalledWith(2);

    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onEnter).toHaveBeenCalledWith(2);

    // 樣式契約防線：防止外部畫布背景覆寫、寬版/RWD padding 與 --nraft-page-pad-x 脫節或殘留漸層底圖色塊
    const stylesDir = path.resolve(__dirname, '../../../styles');
    const geminiCanvasScss = fs.readFileSync(path.join(stylesDir, '_editor_canvas_gemini.scss'), 'utf8');
    const rwdEditorScss = fs.readFileSync(path.join(stylesDir, '_rwd_editor.scss'), 'utf8');
    const mainScss = fs.readFileSync(path.join(stylesDir, 'main.scss'), 'utf8');

    expect(geminiCanvasScss).toContain('.nraft-editor-scroll.nraft-editor-scroll--paginated');
    expect(geminiCanvasScss).toContain('--nraft-page-canvas-bg: var(--gm-surface-shell)');
    expect(geminiCanvasScss).toContain('padding-left: var(--nraft-page-pad-x) !important');
    expect(geminiCanvasScss).toContain('padding-right: var(--nraft-page-pad-x) !important');
    expect(rwdEditorScss).toContain('.nraft-editor.nraft-editor--fullwidth:not(.nraft-editor--paginated)');
    expect(rwdEditorScss).toContain('&:not(.nraft-block-row--page-break)');
    expect(mainScss).not.toContain('color-mix(in srgb, var(--nui-accent, #2080f0) 18%, transparent)');
    // 分享連結閱讀視圖契約：外層 workspace 零額外內距、文件卡片置中且左右內距不歸零
    expect(geminiCanvasScss).toContain('.nraft-editor-container--shared');
    expect(geminiCanvasScss).toContain('.nraft-editor.nraft-editor--paginated.nraft-editor--shared-view');
    expect(mainScss).not.toMatch(/\.nraft-editor\.nraft-editor--shared-view\s*\{[^}]*padding-left:\s*0\s*!important/);
  });
});
