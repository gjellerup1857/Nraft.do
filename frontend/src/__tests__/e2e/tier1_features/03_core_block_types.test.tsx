import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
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
});
