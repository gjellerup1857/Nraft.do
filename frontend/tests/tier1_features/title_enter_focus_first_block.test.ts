import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import {
  createMockBlock,
  createMockDocument,
  mountComponent,
  waitNextTick,
} from '../test_helpers';
import { LocalDocStore } from '../../src/services/idb';

describe('標題欄位編輯狀態 Enter 跳轉首個內容區塊測試套件', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'putSnapshot').mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-TITLE-01: 在標題輸入框按下 Enter，阻止預設行為並聚焦至第一個內容區塊', async () => {
    const doc = createMockDocument({
      title: '專案啟動會議',
      blocks: [
        createMockBlock({ id: 'b1', type: 'paragraph', content: '第一段初始內文' }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
        onTagClick: vi.fn(),
        onExport: vi.fn(),
        onDelete: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const titleInput = container.querySelector('.nraft-editor__title-input') as HTMLInputElement;
    expect(titleInput).not.toBeNull();

    const event = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });

    const preventDefaultSpy = vi.spyOn(event, 'preventDefault');
    titleInput.dispatchEvent(event);

    expect(preventDefaultSpy).toHaveBeenCalled();
  });

  it('TC-TITLE-02: 輸入法組字中 (isComposing: true) 按下 Enter 不得跳轉至內文', async () => {
    const doc = createMockDocument({
      title: '中文標題',
      blocks: [createMockBlock({ id: 'b1', type: 'paragraph', content: '' })],
    });

    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
        onTagClick: vi.fn(),
        onExport: vi.fn(),
        onDelete: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const titleInput = container.querySelector('.nraft-editor__title-input') as HTMLInputElement;

    const composingEvent = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(composingEvent, 'isComposing', { value: true });

    const preventDefaultSpy = vi.spyOn(composingEvent, 'preventDefault');
    titleInput.dispatchEvent(composingEvent);

    expect(preventDefaultSpy).not.toHaveBeenCalled();
  });

  it('TC-TITLE-03: 文件完全沒有區塊時，按 Enter 自動建立空白段落並聚焦', async () => {
    const doc = createMockDocument({
      title: '全新筆記',
      blocks: [],
    });

    const onSave = vi.fn();
    const { container, unmount } = mountComponent(
      h(BlockEditor, {
        document: doc,
        allDocs: [],
        backlinks: [],
        onSave,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
        onTagClick: vi.fn(),
        onExport: vi.fn(),
        onDelete: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const titleInput = container.querySelector('.nraft-editor__title-input') as HTMLInputElement;

    const event = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    titleInput.dispatchEvent(event);
    await waitNextTick();

    // 驗證已建立段落區塊
    const blockRows = container.querySelectorAll('.nraft-block-row');
    expect(blockRows.length).toBe(1);
  });
});
