import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { h } from 'preact';
import { SlashMenu } from '../../src/components/Editor/SlashMenu';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { currentDoc, currentDocRole, resetWorkspaceDocCaches } from '../../src/state/docs';
import { isSharedDocView } from '../../src/state/ui';
import { token, currentWorkspaceId } from '../../src/state/auth';
import { createMockBlock, createMockDocument, mountComponent, setCaretPosition, waitNextTick } from '../test_helpers';

describe('Tier 1 - F6: Slash Command 快捷選單 (Slash Menu Trigger & Selection)', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-F6-01: 正確渲染 SlashMenu 與預設核心指令清單', async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    const { container, unmount } = mountComponent(
      h(SlashMenu, {
        coords: { x: 100, y: 150 },
        query: '',
        onSelect,
        onClose,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const menu = container.querySelector('.nraft-slash-menu');
    expect(menu).not.toBeNull();

    const items = container.querySelectorAll('.nraft-slash-menu__item');
    expect(items.length).toBeGreaterThan(5);

    const firstItem = items[0];
    expect(firstItem.classList.contains('nraft-slash-menu__item--active')).toBe(true);
  });

  it('TC-F6-02: 依據 query 關鍵字精準過濾項目', async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    const { container, unmount } = mountComponent(
      h(SlashMenu, {
        coords: { x: 100, y: 150 },
        query: 'todo',
        onSelect,
        onClose,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const items = container.querySelectorAll('.nraft-slash-menu__item');
    expect(items.length).toBe(1);
    expect(items[0].textContent).toContain('待辦清單');
  });

  it('TC-F6-03: 使用 ArrowDown / ArrowUp 鍵盤上下導航切換選取項目', async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    const { container, unmount } = mountComponent(
      h(SlashMenu, {
        coords: { x: 100, y: 150 },
        query: '',
        onSelect,
        onClose,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    let items = container.querySelectorAll('.nraft-slash-menu__item');
    expect(items[0].classList.contains('nraft-slash-menu__item--active')).toBe(true);

    // 下移
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    await waitNextTick();

    items = container.querySelectorAll('.nraft-slash-menu__item');
    expect(items[1].classList.contains('nraft-slash-menu__item--active')).toBe(true);

    // 上移
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    await waitNextTick();

    items = container.querySelectorAll('.nraft-slash-menu__item');
    expect(items[0].classList.contains('nraft-slash-menu__item--active')).toBe(true);
  });

  it('TC-F6-04: 按下 Enter 確認套用選取項目並觸發 onSelect 回調', async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    const { unmount } = mountComponent(
      h(SlashMenu, {
        coords: { x: 100, y: 150 },
        query: 'h1',
        onSelect,
        onClose,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await waitNextTick();

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'heading',
        level: 1,
      })
    );
  });

  it('TC-F6-05: 按下 Escape 鍵觸發 onClose 回調關閉選單', async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    const { unmount } = mountComponent(
      h(SlashMenu, {
        coords: { x: 100, y: 150 },
        query: '',
        onSelect,
        onClose,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await waitNextTick();

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('TC-F6-06: 點擊項目觸發 onSelect 套用該指令', async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    const { container, unmount } = mountComponent(
      h(SlashMenu, {
        coords: { x: 100, y: 150 },
        query: '',
        onSelect,
        onClose,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const items = container.querySelectorAll('.nraft-slash-menu__item');
    const secondItem = items[1] as HTMLElement;
    secondItem.click();

    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});

describe('BlockEditor Slash 快速選單自動關閉整合回歸測試', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    resetWorkspaceDocCaches();
    isSharedDocView.value = false;
    currentDocRole.value = 'owner';
    token.value = 'test-token';
    currentWorkspaceId.value = 'ws-slash-test';
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    currentDoc.value = null;
    token.value = null;
  });

  function mountEditorWithText(initialText: string) {
    const doc = createMockDocument({
      id: 'doc-slash-dismiss',
      title: '斜線選單測試',
      blocks: [createMockBlock({ id: 'b-slash-1', type: 'paragraph', content: initialText })],
    });
    currentDoc.value = doc;
    const mounted = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [doc],
        backlinks: [],
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn() as any,
      })
    );
    unmountFn = mounted.unmount;
    return mounted;
  }

  it('TC-F6-07: 輸入「/」開啟快速選單後，再輸入任何英數字或空白即立刻消失', async () => {
    const { container } = mountEditorWithText('');
    await waitNextTick();

    const editable = container.querySelector('.nraft-block-item__paragraph') as HTMLDivElement;
    expect(editable).not.toBeNull();

    // 1. 輸入「/」
    editable.textContent = '權限管理/';
    setCaretPosition(editable, 5);
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    editable.dispatchEvent(new KeyboardEvent('keyup', { key: '/', bubbles: true }));
    await waitNextTick();
    expect(container.querySelector('.nraft-slash-menu')).not.toBeNull();

    // 2. 在「/」後再輸入字元（如英文字母或中文字），快速選單立即消失
    editable.textContent = '權限管理/a';
    setCaretPosition(editable, 6);
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    editable.dispatchEvent(new KeyboardEvent('keyup', { key: 'a', bubbles: true }));
    await waitNextTick();
    expect(container.querySelector('.nraft-slash-menu')).toBeNull();

    // 3. 再次輸入「/」開啟後接著輸入空白，快速選單也應立即消失
    editable.textContent = '測試/';
    setCaretPosition(editable, 3);
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    editable.dispatchEvent(new KeyboardEvent('keyup', { key: '/', bubbles: true }));
    await waitNextTick();
    expect(container.querySelector('.nraft-slash-menu')).not.toBeNull();

    editable.textContent = '測試/ ';
    setCaretPosition(editable, 4);
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    editable.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }));
    await waitNextTick();
    expect(container.querySelector('.nraft-slash-menu')).toBeNull();
  });

  it('TC-F6-08: 輸入「/」後啟動中文 IME 組字並上屏（如「權限管理/操」），快速選單立即消失絕不卡住', async () => {
    const { container } = mountEditorWithText('');
    await waitNextTick();

    const editable = container.querySelector('.nraft-block-item__paragraph') as HTMLDivElement;
    editable.textContent = '權限管理/';
    setCaretPosition(editable, 5);
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    editable.dispatchEvent(new KeyboardEvent('keyup', { key: '/', bubbles: true }));
    await waitNextTick();
    expect(container.querySelector('.nraft-slash-menu')).not.toBeNull();

    // 使用者立即使用中文輸入法組字（觸發 compositionstart + isComposing keyup）
    editable.dispatchEvent(new Event('compositionstart', { bubbles: true }));
    await waitNextTick();
    expect(container.querySelector('.nraft-slash-menu')).toBeNull();

    // 即使在 IME 組字中 keyup 帶 keyCode 229 或 compositionend 上屏中文字，選單亦絕不重新彈出
    editable.textContent = '權限管理/操的查看詳情';
    setCaretPosition(editable, 11);
    const composingKeyUp = new KeyboardEvent('keyup', { key: 'Process', bubbles: true });
    Object.defineProperty(composingKeyUp, 'keyCode', { value: 229 });
    editable.dispatchEvent(composingKeyUp);
    editable.dispatchEvent(new Event('compositionend', { bubbles: true }));
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    await waitNextTick();
    expect(container.querySelector('.nraft-slash-menu')).toBeNull();
  });

  it('TC-F6-09: 輸入網址協定 https:// 不誤觸發快速選單，且游標移離「/」時自動關閉', async () => {
    const { container } = mountEditorWithText('');
    await waitNextTick();

    const editable = container.querySelector('.nraft-block-item__paragraph') as HTMLDivElement;

    // 1. https:/ 與 https:// 均不應彈出快速選單
    editable.textContent = 'https:/';
    setCaretPosition(editable, 7);
    editable.dispatchEvent(new KeyboardEvent('keyup', { key: '/', bubbles: true }));
    await waitNextTick();
    expect(container.querySelector('.nraft-slash-menu')).toBeNull();

    editable.textContent = 'https://';
    setCaretPosition(editable, 8);
    editable.dispatchEvent(new KeyboardEvent('keyup', { key: '/', bubbles: true }));
    await waitNextTick();
    expect(container.querySelector('.nraft-slash-menu')).toBeNull();

    // 2. 正常輸入「/」開啟後，點選外部區域自動關閉
    editable.textContent = '/';
    setCaretPosition(editable, 1);
    editable.dispatchEvent(new KeyboardEvent('keyup', { key: '/', bubbles: true }));
    await waitNextTick();
    expect(container.querySelector('.nraft-slash-menu')).not.toBeNull();

    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await waitNextTick();
    expect(container.querySelector('.nraft-slash-menu')).toBeNull();
  });
});
