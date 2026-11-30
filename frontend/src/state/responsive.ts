// ==============================================================================
// Nraft.do RWD 視窗狀態與響應式斷點系統 (Preact Signals)
// ==============================================================================
import { signal, computed } from '@preact/signals';
import { sidebarCollapsed, showFormatPanel } from './ui';

export type Breakpoint = 'mobile' | 'tablet' | 'desktop';

// 斷點像素界線 (嚴格對齊 _breakpoints.scss)
export const BREAKPOINTS = {
  MOBILE_MAX: 767.98,
  TABLET_MIN: 768,
  TABLET_MAX: 1023.98,
  DESKTOP_MIN: 1024,
  WIDE_MIN: 1280,
} as const;

// 1. 視窗原始尺寸 Signals
export const viewportWidth = signal<number>(
  typeof window !== 'undefined' ? window.innerWidth : 1200
);
export const viewportHeight = signal<number>(
  typeof window !== 'undefined' ? window.innerHeight : 800
);

// 2. 斷點類型 Signal
export const getBreakpoint = (width: number): Breakpoint => {
  if (width < BREAKPOINTS.TABLET_MIN) return 'mobile';
  if (width <= BREAKPOINTS.TABLET_MAX) return 'tablet';
  return 'desktop';
};

export const breakpoint = signal<Breakpoint>(
  getBreakpoint(typeof window !== 'undefined' ? window.innerWidth : 1200)
);

// 3. 語意化便捷布林 Computed Signals
export const isMobile = computed<boolean>(() => breakpoint.value === 'mobile');
export const isTablet = computed<boolean>(() => breakpoint.value === 'tablet');
export const isTabletDown = computed<boolean>(() => breakpoint.value === 'mobile' || breakpoint.value === 'tablet');
export const isDesktop = computed<boolean>(() => breakpoint.value === 'desktop');

// 4. 觸控式裝置檢測 Signal
export const isTouchDevice = signal<boolean>(
  typeof window !== 'undefined' &&
    ('ontouchstart' in window || navigator.maxTouchPoints > 0)
);

// 5. 視窗尺寸改變監聽器 (帶 requestAnimationFrame 節流與智慧側邊欄折疊)
let isInitialized = false;
let rafId: number | null = null;
let lastWidth = typeof window !== 'undefined' ? window.innerWidth : 1200;

export const updateViewportDimensions = () => {
  if (typeof window === 'undefined') return;

  const newWidth = window.innerWidth;
  const newHeight = window.innerHeight;

  viewportWidth.value = newWidth;
  viewportHeight.value = newHeight;

  const nextBreakpoint = getBreakpoint(newWidth);
  const prevBreakpoint = breakpoint.value;
  breakpoint.value = nextBreakpoint;

  // 智慧側邊欄策略：當螢幕從桌面縮小至手機端時，自動收合左右側邊欄，防止遮擋主工作區
  if (newWidth < BREAKPOINTS.TABLET_MIN && lastWidth >= BREAKPOINTS.TABLET_MIN) {
    sidebarCollapsed.value = true;
    showFormatPanel.value = false;
  }
  lastWidth = newWidth;

  // 更新 CSS 變數以支援動態視窗高度 (100dvh 備援)
  if (typeof document !== 'undefined') {
    document.documentElement.style.setProperty('--app-viewport-height', `${newHeight}px`);
  }
};

export const initResponsiveListener = (): (() => void) => {
  if (typeof window === 'undefined') return () => {};

  if (!isInitialized) {
    isInitialized = true;
    updateViewportDimensions();

    // 手機端初始載入時，預設收起左右側邊欄以利瀏覽編輯
    if (window.innerWidth < BREAKPOINTS.TABLET_MIN) {
      sidebarCollapsed.value = true;
      showFormatPanel.value = false;
    }
  }

  const handleResize = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
    }
    rafId = requestAnimationFrame(() => {
      updateViewportDimensions();
      rafId = null;
    });
  };

  window.addEventListener('resize', handleResize, { passive: true });
  window.addEventListener('orientationchange', handleResize, { passive: true });

  return () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    window.removeEventListener('resize', handleResize);
    window.removeEventListener('orientationchange', handleResize);
  };
};
