import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { CalendarView } from '../../src/components/Calendar/CalendarView';
import { BubbleToolbar } from '../../src/components/Editor/BubbleToolbar';
import { SlidesPresentationModal } from '../../src/components/Editor/SlidesPresentationModal';
import { EditorPluginWidgetsBar } from '../../src/components/Editor/EditorPluginWidgetsBar';
import { PluginMarketplaceSection } from '../../src/components/Settings/PluginMarketplaceSection';
import { Toast } from '../../src/components/Common/Toast';
import { LineIcon, INLINE_CALENDAR_SVG_HTML } from '../../src/components/Common/LineIcons';
import { resetPluginsStateForTest } from '../../src/state/plugins';
import { toastMessage } from '../../src/state/ui';
import { mountComponent, waitNextTick, createMockDocument } from '../test_helpers';
import type { DocSummary } from '../../src/types';

const UI_BANNED_ICON_EMOJIS = [
  '📅',
  '🔗',
  '🎨',
  '💬',
  '📄',
  '👤',
  '🖼️',
  '📎',
  '✏️',
  '👀',
  '📽️',
  '☀️',
  '🌙',
  '📊',
  '🍅',
  '☕',
  '✨',
  '⏳',
  '🧩',
  '🔍',
  '📍',
  '⚙️',
  '⚠️',
  '✅',
  '🎉',
  '🗑️',
  '💎',
  '🔌',
  '🎯',
  '🏃',
  '🌐',
  '🤖',
  '🚀',
  '🗺️',
  '📋',
  '⚡',
];

function expectNoUiEmoji(text: string) {
  for (const emoji of UI_BANNED_ICON_EMOJIS) {
    expect(text).not.toContain(emoji);
  }
}

describe('全域線段式 SVG 圖示系統與去表情符號 UI 回歸測試', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    localStorage.clear();
    toastMessage.value = null;
    resetPluginsStateForTest();
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    vi.restoreAllMocks();
  });

  it('TC-LINE-ICON-01: LineIcon 元件支援語意鍵名與舊款快取表情符號降級映射，並保留一般純文字縮寫', () => {
    const { container, unmount } = mountComponent(
      <div>
        <span data-testid="mapped-emoji">
          <LineIcon value="📅" size={16} />
        </span>
        <span data-testid="mapped-key">
          <LineIcon value="rocket" size={16} />
        </span>
        <span data-testid="plain-text">
          <LineIcon value="H1" size={16} />
        </span>
      </div>
    );
    unmountFn = unmount;

    const emojiWrap = container.querySelector('[data-testid="mapped-emoji"]')!;
    const keyWrap = container.querySelector('[data-testid="mapped-key"]')!;
    const textWrap = container.querySelector('[data-testid="plain-text"]')!;

    expect(emojiWrap.querySelector('svg')).not.toBeNull();
    expect(emojiWrap.textContent).not.toContain('📅');
    expect(keyWrap.querySelector('svg')).not.toBeNull();
    expect(textWrap.querySelector('svg')).toBeNull();
    expect(textWrap.textContent).toBe('H1');
    expect(INLINE_CALENDAR_SVG_HTML).toContain('<svg');
    expect(INLINE_CALENDAR_SVG_HTML).not.toContain('📅');
  });

  it('TC-LINE-ICON-02: CalendarView 月份橫幅與每日筆記晶片皆改為線段式日曆 SVG 圖示且不含 📅', async () => {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const todayStr = `${yyyy}-${mm}-${dd}`;

    const docMeta: Record<string, DocSummary> = {
      'doc-daily-today': {
        id: 'doc-daily-today',
        title: `${todayStr} 每日站會紀錄`,
        folderId: '',
        updatedAt: Date.now(),
        createdAt: Date.now(),
        excerpt: '今日關鍵進展追蹤',
        isTask: false,
      },
    };

    const { container, unmount } = mountComponent(
      h(CalendarView, {
        docMeta,
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const banners = container.querySelectorAll('.nui-calendar-month-banner');
    expect(banners.length).toBeGreaterThan(0);
    banners.forEach((banner) => {
      expect(banner.querySelector('svg')).not.toBeNull();
      expect(banner.textContent).not.toContain('📅');
    });

    const noteIcons = container.querySelectorAll('.cal-note-icon');
    expect(noteIcons.length).toBeGreaterThan(0);
    noteIcons.forEach((iconEl) => {
      expect(iconEl.querySelector('svg')).not.toBeNull();
      expect(iconEl.textContent).not.toContain('📅');
    });

    expectNoUiEmoji(container.textContent || '');
  });

  it('TC-LINE-ICON-03: BubbleToolbar 工具列按鈕改為線段 SVG 圖示', async () => {
    const { container, unmount } = mountComponent(
      h(BubbleToolbar, {
        coords: { x: 100, y: 120 },
        onClose: vi.fn(),
        allDocs: [{ id: 'd1', title: '架構總覽' }],
        collaborators: [{ id: 'u1', name: 'Alice' }],
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const buttons = Array.from(container.querySelectorAll('.bubble-btn'));
    expect(buttons.length).toBeGreaterThan(0);
    expect(container.querySelectorAll('svg').length).toBeGreaterThanOrEqual(3);
    expectNoUiEmoji(container.textContent || '');
  });

  it('TC-LINE-ICON-04: EditorPluginWidgetsBar 與 SlidesPresentationModal 渲染線段圖示且不含 emoji', async () => {
    const mockDoc = createMockDocument({
      id: 'doc-slides-icon',
      title: '系統簡報',
      blocks: [{ id: 'b1', type: 'heading', content: '架構設計', meta: { level: 1 } }],
    });

    const { container, unmount } = mountComponent(
      <div>
        <EditorPluginWidgetsBar title={mockDoc.title} blocks={mockDoc.blocks} onOpenSlides={vi.fn()} />
        <SlidesPresentationModal document={mockDoc} onClose={vi.fn()} />
      </div>
    );
    unmountFn = unmount;
    await waitNextTick();

    expect(container.querySelectorAll('svg').length).toBeGreaterThanOrEqual(3);
    expectNoUiEmoji(container.textContent || '');
  });

  it('TC-LINE-ICON-05: PluginMarketplaceSection 標題、搜尋提示、分類與插件卡片全面使用線段圖示', async () => {
    const { container, unmount } = mountComponent(h(PluginMarketplaceSection, {}));
    unmountFn = unmount;
    await waitNextTick();

    expect(container.querySelectorAll('svg').length).toBeGreaterThanOrEqual(15);
    expectNoUiEmoji(container.textContent || '');

    const searchInput = container.querySelector(
      '[data-testid="plugin-marketplace-search"]'
    ) as HTMLInputElement | null;
    expect(searchInput).not.toBeNull();
    expect(searchInput?.placeholder || '').not.toContain('🔍');
  });

  it('TC-LINE-ICON-06: Toast 通知欄依成功與錯誤關鍵字顯示對應線段 SVG 圖示', async () => {
    const { container, unmount } = mountComponent(
      <div>
        <div data-testid="toast-ok">
          <Toast message={{ text: '文件已同步完成' }} onClose={vi.fn()} />
        </div>
        <div data-testid="toast-warn">
          <Toast message={{ text: '儲存失敗，請稍後重試' }} onClose={vi.fn()} />
        </div>
      </div>
    );
    unmountFn = unmount;
    await waitNextTick();

    const okIcon = container.querySelector('[data-testid="toast-ok"] .nraft-toast__icon');
    const warnIcon = container.querySelector('[data-testid="toast-warn"] .nraft-toast__icon');
    expect(okIcon?.querySelector('svg')).not.toBeNull();
    expect(okIcon?.classList.contains('nraft-toast__icon--warn')).toBe(false);
    expect(warnIcon?.querySelector('svg')).not.toBeNull();
    expect(warnIcon?.classList.contains('nraft-toast__icon--warn')).toBe(true);
  });
});
