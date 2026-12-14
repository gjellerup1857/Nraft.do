import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  BREAKPOINTS,
  getBreakpoint,
  viewportWidth,
  viewportHeight,
  breakpoint,
  isMobile,
  isTablet,
  isTabletDown,
  isDesktop,
  updateViewportDimensions,
  initResponsiveListener,
} from '../../src/state/responsive';
import { sidebarCollapsed } from '../../src/state/ui';

describe('Worker 1: 全域斷點架構與響應式視窗狀態測試套件', () => {
  const originalInnerWidth = window.innerWidth;
  const originalInnerHeight = window.innerHeight;

  beforeEach(() => {
    sidebarCollapsed.value = false;
  });

  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: originalInnerWidth });
    Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: originalInnerHeight });
    updateViewportDimensions();
  });

  describe('TC-RWD-01: 斷點界線判定函數 getBreakpoint() 精確度', () => {
    it('在手機端 (< 768px) 應精確返回 mobile', () => {
      expect(getBreakpoint(320)).toBe('mobile');
      expect(getBreakpoint(375)).toBe('mobile');
      expect(getBreakpoint(414)).toBe('mobile');
      expect(getBreakpoint(767)).toBe('mobile');
      expect(getBreakpoint(767.9)).toBe('mobile');
    });

    it('在平板端 (768px ~ 1023.98px) 應精確返回 tablet', () => {
      expect(getBreakpoint(768)).toBe('tablet');
      expect(getBreakpoint(800)).toBe('tablet');
      expect(getBreakpoint(820)).toBe('tablet');
      expect(getBreakpoint(1023)).toBe('tablet');
      expect(getBreakpoint(1023.98)).toBe('tablet');
    });

    it('在桌面及寬螢幕端 (>= 1024px) 應精確返回 desktop', () => {
      expect(getBreakpoint(1024)).toBe('desktop');
      expect(getBreakpoint(1280)).toBe('desktop');
      expect(getBreakpoint(1440)).toBe('desktop');
      expect(getBreakpoint(1920)).toBe('desktop');
    });
  });

  describe('TC-RWD-02: 響應式 Signals 與 Computed 狀態連動', () => {
    it('手機端尺寸下 isMobile, isTabletDown 應為 true，其餘為 false', () => {
      Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 390 });
      Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: 844 });
      updateViewportDimensions();

      expect(viewportWidth.value).toBe(390);
      expect(viewportHeight.value).toBe(844);
      expect(breakpoint.value).toBe('mobile');
      expect(isMobile.value).toBe(true);
      expect(isTablet.value).toBe(false);
      expect(isTabletDown.value).toBe(true);
      expect(isDesktop.value).toBe(false);
    });

    it('平板端尺寸下 isTablet, isTabletDown 應為 true，其餘為 false', () => {
      Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 820 });
      Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: 1180 });
      updateViewportDimensions();

      expect(viewportWidth.value).toBe(820);
      expect(viewportHeight.value).toBe(1180);
      expect(breakpoint.value).toBe('tablet');
      expect(isMobile.value).toBe(false);
      expect(isTablet.value).toBe(true);
      expect(isTabletDown.value).toBe(true);
      expect(isDesktop.value).toBe(false);
    });

    it('桌面端尺寸下 isDesktop 應為 true，其餘為 false', () => {
      Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1440 });
      Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: 900 });
      updateViewportDimensions();

      expect(viewportWidth.value).toBe(1440);
      expect(viewportHeight.value).toBe(900);
      expect(breakpoint.value).toBe('desktop');
      expect(isMobile.value).toBe(false);
      expect(isTablet.value).toBe(false);
      expect(isTabletDown.value).toBe(false);
      expect(isDesktop.value).toBe(true);
    });
  });

  describe('TC-RWD-03: 智慧側邊欄自動折疊策略', () => {
    it('當視窗從桌面 (> 1024px) 縮小進入手機端 (< 768px) 時，側邊欄應自動被收合', () => {
      // 模擬在桌面端展開側邊欄
      Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1200 });
      updateViewportDimensions();
      sidebarCollapsed.value = false;
      expect(sidebarCollapsed.value).toBe(false);

      // 視窗縮小至 iPhone 尺寸 (375px)
      Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 375 });
      updateViewportDimensions();

      expect(sidebarCollapsed.value).toBe(true);
    });
  });

  describe('TC-RWD-04: 全域 CSS 變數動態更新', () => {
    it('當不支援原生 100dvh 時，resize 應將 --app-viewport-height fallback 寫入 documentElement.style；支援 100dvh 時不覆寫', () => {
      const originalCSS = globalThis.CSS;
      try {
        // 1. CSS.supports('height', '100dvh') === false：寫入行內 --app-viewport-height 備援
        document.documentElement.style.removeProperty('--app-viewport-height');
        Object.defineProperty(globalThis, 'CSS', {
          writable: true,
          configurable: true,
          value: { supports: vi.fn(() => false) },
        });
        Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: 720 });
        updateViewportDimensions();

        const fallbackHeight = document.documentElement.style.getPropertyValue('--app-viewport-height');
        expect(fallbackHeight).toBe('720px');

        // 2. CSS.supports('height', '100dvh') === true：不覆寫原生 100dvh
        document.documentElement.style.removeProperty('--app-viewport-height');
        Object.defineProperty(globalThis, 'CSS', {
          writable: true,
          configurable: true,
          value: { supports: vi.fn((prop: string, val: string) => prop === 'height' && val === '100dvh') },
        });
        Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: 844 });
        updateViewportDimensions();

        const dvhHeight = document.documentElement.style.getPropertyValue('--app-viewport-height');
        expect(dvhHeight).toBe('');
      } finally {
        Object.defineProperty(globalThis, 'CSS', {
          writable: true,
          configurable: true,
          value: originalCSS,
        });
        document.documentElement.style.removeProperty('--app-viewport-height');
      }
    });
  });

  describe('TC-RWD-05: initResponsiveListener 事件監聽與清理', () => {
    it('正確註冊與移除 window resize 監聽器', () => {
      const addSpy = vi.spyOn(window, 'addEventListener');
      const removeSpy = vi.spyOn(window, 'removeEventListener');

      const cleanup = initResponsiveListener();
      expect(addSpy).toHaveBeenCalledWith('resize', expect.any(Function), { passive: true });

      cleanup();
      expect(removeSpy).toHaveBeenCalledWith('resize', expect.any(Function));

      addSpy.mockRestore();
      removeSpy.mockRestore();
    });
  });
});
