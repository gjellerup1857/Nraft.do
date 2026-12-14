// ==============================================================================
// Nraft.do RWD 視窗狀態與響應式斷點系統 (Preact Signals)
// ==============================================================================
import { signal, computed } from '@preact/signals';

export type Breakpoint = 'mobile' | 'tablet' | 'desktop';

// 斷點像素界線 (嚴格對齊 _breakpoints.scss)
export const BREAKPOINTS = {
  MOBILE_MAX: 767.98,
  TABLET_MIN: 768,
  TABLET_MAX: 1023.98,
  DESKTOP_MIN: 1024,
  WIDE_MIN: 1280,
} as const;

export interface ViewportChangePayload {
  width: number;
  height: number;
  prevWidth: number;
  breakpoint: Breakpoint;
  crossedIntoTabletDown: boolean;
  crossedIntoMobile: boolean;
  isInitialSync?: boolean;
  isFirstViewportSync?: boolean;
}

export type ViewportChangeHandler = (payload: ViewportChangePayload) => void;

const viewportChangeHandlers = new Set<ViewportChangeHandler>();

export const registerViewportChangeHandler = (fn: ViewportChangeHandler): (() => void) => {
  viewportChangeHandlers.add(fn);
  return () => {
    viewportChangeHandlers.delete(fn);
  };
};

// 初始載入是否為平板或手機斷點 (< 1024px)
export const isInitialTabletDown = (): boolean =>
  typeof window !== 'undefined' && window.innerWidth < BREAKPOINTS.DESKTOP_MIN;

// 1. 視窗原始尺寸 Signals
export const viewportWidth = signal<number>(
  typeof window !== 'undefined' ? window.innerWidth : 1200
);
export const viewportHeight = signal<number>(
  typeof window !== 'undefined' ? window.innerHeight : 800
);

// 2. 斷點類型 Signal (嚴格消除 1023.98px ~ 1024px 亞像素死區)
export const getBreakpoint = (width: number): Breakpoint => {
  if (width < BREAKPOINTS.TABLET_MIN) return 'mobile';
  if (width < BREAKPOINTS.DESKTOP_MIN) return 'tablet';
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
export const isWide = computed<boolean>(() => viewportWidth.value >= BREAKPOINTS.WIDE_MIN);

// 4. 觸控式裝置檢測 Signal
export const isTouchDevice = signal<boolean>(
  typeof window !== 'undefined' &&
    ('ontouchstart' in window || navigator.maxTouchPoints > 0)
);

// 5. 視窗尺寸改變監聽器 (帶 requestAnimationFrame 節流與單向事件回調通知)
let isInitialized = false;
let hasSyncedViewport = false;
let rafId: number | null = null;
let lastWidth = typeof window !== 'undefined' ? window.innerWidth : 1200;

const notifyViewportChange = (payload: ViewportChangePayload) => {
  viewportChangeHandlers.forEach((handler) => {
    handler(payload);
  });
};

export const updateViewportDimensions = () => {
  if (typeof window === 'undefined') return;

  const newWidth = window.innerWidth;
  const newHeight = window.innerHeight;
  const prevWidth = lastWidth;

  viewportWidth.value = newWidth;
  viewportHeight.value = newHeight;

  const nextBreakpoint = getBreakpoint(newWidth);
  breakpoint.value = nextBreakpoint;

  // 跨斷點事件通知：
  // 1) 當視窗從桌面 (>= 1024px) 縮進平板或手機端 (< 1024px)；
  // 2) 當視窗從平板縮小進入手機端 (< 768px)。
  const crossedIntoTabletDown =
    newWidth < BREAKPOINTS.DESKTOP_MIN && prevWidth >= BREAKPOINTS.DESKTOP_MIN;
  const crossedIntoMobile =
    newWidth < BREAKPOINTS.TABLET_MIN && prevWidth >= BREAKPOINTS.TABLET_MIN;

  lastWidth = newWidth;
  hasSyncedViewport = true;

  notifyViewportChange({
    width: newWidth,
    height: newHeight,
    prevWidth,
    breakpoint: nextBreakpoint,
    crossedIntoTabletDown,
    crossedIntoMobile,
  });

  // 僅在瀏覽器不支援原生 100dvh 時寫入行內 --app-viewport-height 備援，避免覆蓋原生 100dvh
  const supportsDvh =
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('height', '100dvh');
  if (typeof document !== 'undefined' && !supportsDvh) {
    document.documentElement.style.setProperty('--app-viewport-height', `${newHeight}px`);
  }
};

export const initResponsiveListener = (): (() => void) => {
  if (typeof window === 'undefined') return () => {};

  if (!isInitialized) {
    isInitialized = true;
    const isFirstViewportSync = !hasSyncedViewport;
    updateViewportDimensions();

    notifyViewportChange({
      width: window.innerWidth,
      height: window.innerHeight,
      prevWidth: lastWidth,
      breakpoint: breakpoint.value,
      crossedIntoTabletDown: false,
      crossedIntoMobile: false,
      isInitialSync: true,
      isFirstViewportSync,
    });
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
