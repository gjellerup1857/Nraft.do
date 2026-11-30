import { describe, it, expect, vi, afterEach } from 'vitest';
import { h } from 'preact';
import { CalendarView } from '../../src/components/Calendar/CalendarView';
import { mountComponent, waitNextTick } from '../test_helpers';

describe('CalendarView - 無限向下滑動與月份標題導航測試', () => {
  let unmountFn: (() => void) | null = null;

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-CAL-NAV-01: 月曆標題旁包含 <、回到今天、> 導航按鈕，點擊可切換月份', async () => {
    const { container, unmount } = mountComponent(
      h(CalendarView, {
        docMeta: {},
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
      })
    );
    unmountFn = unmount;

    // 1. 驗證標題旁導航按鈕群組存在
    const navGroup = container.querySelector('.nui-calendar-month-nav');
    expect(navGroup).not.toBeNull();

    const prevBtn = container.querySelector('.nui-cal-nav-btn--prev') as HTMLButtonElement;
    const todayBtn = container.querySelector('.nui-cal-nav-btn--today') as HTMLButtonElement;
    const nextBtn = container.querySelector('.nui-cal-nav-btn--next') as HTMLButtonElement;
    const label = container.querySelector('.nui-cal-current-label');

    expect(prevBtn).not.toBeNull();
    expect(todayBtn).not.toBeNull();
    expect(nextBtn).not.toBeNull();
    expect(label).not.toBeNull();
    expect(todayBtn.getAttribute('aria-label')).toBe('回到今天');
    expect(todayBtn.querySelector('svg')).not.toBeNull();

    const initialText = label?.textContent?.trim() || '';

    // 2. 點擊上一個月
    prevBtn.click();
    await waitNextTick();
    const prevText = label?.textContent?.trim();
    expect(prevText).not.toBe(initialText);

    // 3. 點擊回到今天
    todayBtn.click();
    await waitNextTick();
    expect(label?.textContent?.trim()).toBe(initialText);

    // 4. 點擊下一個月
    nextBtn.click();
    await waitNextTick();
    expect(label?.textContent?.trim()).not.toBe(initialText);
  });

  it('TC-CAL-SCROLL-02: 初始載入多個月份，滾動接近底部時自動載入下一個月 (無限滾動)', async () => {
    const { container, unmount } = mountComponent(
      h(CalendarView, {
        docMeta: {},
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
      })
    );
    unmountFn = unmount;

    // 初始載入 3 個月
    const initialMonths = container.querySelectorAll('.nui-calendar-month-section');
    expect(initialMonths.length).toBe(3);

    // 模擬容器滾動到底部
    const scrollContainer = container.querySelector('.nui-calendar-grid-wrapper') as HTMLElement;
    expect(scrollContainer).not.toBeNull();

    // 模擬 scrollHeight - scrollTop - clientHeight < 280
    Object.defineProperty(scrollContainer, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(scrollContainer, 'clientHeight', { value: 800, configurable: true });
    Object.defineProperty(scrollContainer, 'scrollTop', { value: 1100, configurable: true });

    scrollContainer.dispatchEvent(new Event('scroll'));
    await waitNextTick();

    // 驗證月份增加至 4 個月
    const updatedMonths = container.querySelectorAll('.nui-calendar-month-section');
    expect(updatedMonths.length).toBe(4);
  });

  it('TC-CAL-FLOATING-PILL-03: 懸浮日期卡片應精準跟隨選中日期格、不重複且在頂部空間不足時自動翻轉至下方', async () => {
    const { container, unmount } = mountComponent(
      h(CalendarView, {
        docMeta: {},
        onSelectDoc: vi.fn(),
        onNewDoc: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    // 1. 初始僅渲染 1 張日期卡片，且位於被選中的日期格內部（非固定於捲動容器底端）
    const initialPills = container.querySelectorAll('[data-testid="calendar-floating-date-pill"]');
    expect(initialPills.length).toBe(1);
    const initialParentCell = initialPills[0].closest('.calendar-day-cell');
    expect(initialParentCell).not.toBeNull();
    expect(initialParentCell?.classList.contains('calendar-day-cell--selected')).toBe(true);

    // 2. 點擊第二個月的第 2 週最左欄 (colIdx=0) 與最右欄 (colIdx=6)，確認日期卡片隨之移動並套用防切邊對齊
    const secondMonth = container.querySelectorAll('.nui-calendar-month-section')[1] as HTMLElement;
    expect(secondMonth).toBeTruthy();
    const secondMonthWeek2Cells = secondMonth.querySelectorAll('.nui-calendar-week-row')[1].querySelectorAll('.calendar-day-cell');
    const leftEdgeCell = secondMonthWeek2Cells[0] as HTMLElement;
    const rightEdgeCell = secondMonthWeek2Cells[6] as HTMLElement;

    leftEdgeCell.click();
    await waitNextTick();
    let pills = container.querySelectorAll('[data-testid="calendar-floating-date-pill"]');
    expect(pills.length).toBe(1);
    expect(leftEdgeCell.contains(pills[0])).toBe(true);
    expect(pills[0].classList.contains('nui-calendar-bottom-floating-pill--align-start')).toBe(true);
    expect(pills[0].getAttribute('data-date')).toBe(leftEdgeCell.getAttribute('data-date'));

    rightEdgeCell.click();
    await waitNextTick();
    pills = container.querySelectorAll('[data-testid="calendar-floating-date-pill"]');
    expect(pills.length).toBe(1);
    expect(rightEdgeCell.contains(pills[0])).toBe(true);
    expect(pills[0].classList.contains('nui-calendar-bottom-floating-pill--align-end')).toBe(true);
    expect(pills[0].getAttribute('data-date')).toBe(rightEdgeCell.getAttribute('data-date'));

    // 3. 模擬選中格緊貼吸頂星期表頭下方（空間不足 < 72px），滾動後應自動翻轉至下方 (--below)
    const scrollContainer = container.querySelector('.nui-calendar-grid-wrapper') as HTMLElement;
    const weekdaysRow = container.querySelector('.nui-calendar-weekdays-row') as HTMLElement;
    vi.spyOn(scrollContainer, 'getBoundingClientRect').mockReturnValue({
      top: 100, bottom: 700, left: 0, right: 1000, width: 1000, height: 600, x: 0, y: 100, toJSON: () => {},
    });
    vi.spyOn(weekdaysRow, 'getBoundingClientRect').mockReturnValue({
      top: 100, bottom: 138, left: 0, right: 1000, width: 1000, height: 38, x: 0, y: 100, toJSON: () => {},
    });
    vi.spyOn(rightEdgeCell, 'getBoundingClientRect').mockReturnValue({
      top: 150, bottom: 290, left: 850, right: 1000, width: 150, height: 140, x: 850, y: 150, toJSON: () => {},
    });

    scrollContainer.dispatchEvent(new Event('scroll'));
    await waitNextTick();
    expect(pills[0].getAttribute('data-placement')).toBe('below');
    expect(pills[0].classList.contains('nui-calendar-bottom-floating-pill--below')).toBe(true);
  });
});
