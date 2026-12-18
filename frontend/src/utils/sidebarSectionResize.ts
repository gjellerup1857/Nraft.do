import { signal } from '@preact/signals';

export type SidebarResizableSectionKey = 'favorites' | 'plugins' | 'folders' | 'tags';

export const SIDEBAR_SECTION_HEIGHTS_STORAGE_KEY = 'nraft_sidebar_section_heights';

export const SIDEBAR_RESIZABLE_SECTION_KEYS: readonly SidebarResizableSectionKey[] = [
  'favorites',
  'plugins',
  'folders',
  'tags',
] as const;

export const SIDEBAR_SECTION_MIN_HEIGHT = 44;
export const SIDEBAR_SECTION_MAX_HEIGHT = 560;

export interface SidebarSectionHeightBounds {
  min: number;
  max: number;
  defaultHeight: number;
}

export const SIDEBAR_SECTION_HEIGHT_BOUNDS: Record<
  SidebarResizableSectionKey,
  SidebarSectionHeightBounds
> = {
  favorites: {
    min: SIDEBAR_SECTION_MIN_HEIGHT,
    max: SIDEBAR_SECTION_MAX_HEIGHT,
    defaultHeight: 64,
  },
  plugins: {
    min: SIDEBAR_SECTION_MIN_HEIGHT,
    max: SIDEBAR_SECTION_MAX_HEIGHT,
    defaultHeight: 64,
  },
  folders: {
    min: SIDEBAR_SECTION_MIN_HEIGHT,
    max: SIDEBAR_SECTION_MAX_HEIGHT,
    defaultHeight: 160,
  },
  tags: {
    min: SIDEBAR_SECTION_MIN_HEIGHT,
    max: SIDEBAR_SECTION_MAX_HEIGHT,
    defaultHeight: 96,
  },
};

export type SidebarSectionHeightsMap = Partial<Record<SidebarResizableSectionKey, number>>;

export function clampSidebarSectionHeight(
  key: SidebarResizableSectionKey,
  height: number
): number {
  const bounds = SIDEBAR_SECTION_HEIGHT_BOUNDS[key] ?? {
    min: SIDEBAR_SECTION_MIN_HEIGHT,
    max: SIDEBAR_SECTION_MAX_HEIGHT,
    defaultHeight: 64,
  };
  if (typeof height !== 'number' || !Number.isFinite(height)) {
    return bounds.min;
  }
  return Math.max(bounds.min, Math.min(bounds.max, Math.round(height)));
}

function sanitizeSidebarSectionHeights(raw: unknown): SidebarSectionHeightsMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const record = raw as Record<string, unknown>;
  const result: SidebarSectionHeightsMap = {};
  for (const key of SIDEBAR_RESIZABLE_SECTION_KEYS) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      result[key] = clampSidebarSectionHeight(key, value);
    }
  }
  return result;
}

export function readSidebarSectionHeightsFromStorage(): SidebarSectionHeightsMap {
  try {
    if (typeof localStorage === 'undefined') {
      return {};
    }
    const raw = localStorage.getItem(SIDEBAR_SECTION_HEIGHTS_STORAGE_KEY);
    if (!raw) {
      return {};
    }
    return sanitizeSidebarSectionHeights(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function persistSidebarSectionHeights(heights: SidebarSectionHeightsMap): void {
  try {
    if (typeof localStorage === 'undefined') {
      return;
    }
    const sanitized = sanitizeSidebarSectionHeights(heights);
    localStorage.setItem(SIDEBAR_SECTION_HEIGHTS_STORAGE_KEY, JSON.stringify(sanitized));
  } catch {
    // 忽略儲存空間不足或隱私模式下的寫入異常
  }
}

export const sidebarSectionHeights = signal<SidebarSectionHeightsMap>(
  readSidebarSectionHeightsFromStorage()
);

export const activeResizingSidebarSection = signal<SidebarResizableSectionKey | null>(null);

export function syncSidebarSectionHeightsFromStorage(): SidebarSectionHeightsMap {
  const loaded = readSidebarSectionHeightsFromStorage();
  sidebarSectionHeights.value = loaded;
  return loaded;
}

export function setSidebarSectionHeight(
  key: SidebarResizableSectionKey,
  height: number,
  persist = true
): number {
  const clamped = clampSidebarSectionHeight(key, height);
  const next: SidebarSectionHeightsMap = {
    ...sidebarSectionHeights.value,
    [key]: clamped,
  };
  sidebarSectionHeights.value = next;
  if (persist) {
    persistSidebarSectionHeights(next);
  }
  return clamped;
}

export function resetSidebarSectionHeight(key: SidebarResizableSectionKey): void {
  const next: SidebarSectionHeightsMap = { ...sidebarSectionHeights.value };
  delete next[key];
  sidebarSectionHeights.value = next;
  persistSidebarSectionHeights(next);
}

export interface StartSidebarSectionResizeOptions {
  key: SidebarResizableSectionKey;
  startY: number;
  initialHeight: number;
  onStart?: (key: SidebarResizableSectionKey, initialHeight: number) => void;
  onChange?: (height: number, key: SidebarResizableSectionKey) => void;
  onEnd?: (height: number, key: SidebarResizableSectionKey) => void;
}

let activeResizeCleanup: (() => void) | null = null;

export function startSidebarSectionResize(
  options: StartSidebarSectionResizeOptions
): () => void {
  const { key, startY, initialHeight, onStart, onChange, onEnd } = options;

  if (activeResizeCleanup) {
    activeResizeCleanup();
    activeResizeCleanup = null;
  }

  if (typeof window === 'undefined') {
    return () => {};
  }

  const bounds = SIDEBAR_SECTION_HEIGHT_BOUNDS[key] ?? {
    min: SIDEBAR_SECTION_MIN_HEIGHT,
    max: SIDEBAR_SECTION_MAX_HEIGHT,
    defaultHeight: 64,
  };
  const safeStartY = Number.isFinite(startY) ? startY : 0;
  const baseHeight =
    typeof initialHeight === 'number' && Number.isFinite(initialHeight) && initialHeight >= 0
      ? initialHeight
      : bounds.defaultHeight;

  const hasBody = typeof document !== 'undefined' && !!document.body;
  const prevCursor = hasBody ? document.body.style.cursor : '';
  const prevUserSelect = hasBody ? document.body.style.userSelect : '';

  if (hasBody) {
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';
    document.body.classList.add('is-resizing-sidebar-section');
  }

  activeResizingSidebarSection.value = key;
  onStart?.(key, baseHeight);

  let ended = false;
  let hasMoved = false;
  let latestHeight: number | null = null;

  const applyClientY = (clientY: number) => {
    if (!Number.isFinite(clientY)) return;
    const deltaY = clientY - safeStartY;
    if (!hasMoved && deltaY === 0) return;
    const nextHeight = clampSidebarSectionHeight(key, baseHeight + deltaY);
    hasMoved = true;
    if (latestHeight !== nextHeight) {
      latestHeight = nextHeight;
      sidebarSectionHeights.value = {
        ...sidebarSectionHeights.value,
        [key]: nextHeight,
      };
      onChange?.(nextHeight, key);
    }
  };

  const onMove = (event: PointerEvent | MouseEvent) => {
    if (ended) return;
    applyClientY(event.clientY);
  };

  const finalize = (commit: boolean, endEvent?: PointerEvent | MouseEvent) => {
    if (ended) return;
    ended = true;

    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('pointerup', onPointerOrMouseUp);
    window.removeEventListener('mouseup', onPointerOrMouseUp);
    window.removeEventListener('pointercancel', onCancelOrBlur);
    window.removeEventListener('blur', onCancelOrBlur);

    if (activeResizeCleanup === cleanup) {
      activeResizeCleanup = null;
    }

    if (typeof document !== 'undefined' && document.body) {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      document.body.classList.remove('is-resizing-sidebar-section');
    }

    if (activeResizingSidebarSection.value === key) {
      activeResizingSidebarSection.value = null;
    }

    if (commit) {
      if (
        !hasMoved &&
        endEvent &&
        typeof endEvent.clientY === 'number' &&
        Number.isFinite(endEvent.clientY) &&
        endEvent.clientY !== safeStartY
      ) {
        applyClientY(endEvent.clientY);
      }

      if (hasMoved && latestHeight !== null) {
        persistSidebarSectionHeights(sidebarSectionHeights.value);
      }

      onEnd?.(
        latestHeight !== null ? latestHeight : clampSidebarSectionHeight(key, baseHeight),
        key
      );
    }
  };

  const onPointerOrMouseUp = (event: PointerEvent | MouseEvent) => {
    finalize(true, event);
  };

  const onCancelOrBlur = () => {
    finalize(true);
  };

  const cleanup = () => {
    finalize(false);
  };

  activeResizeCleanup = cleanup;

  window.addEventListener('pointermove', onMove);
  window.addEventListener('mousemove', onMove);
  window.addEventListener('pointerup', onPointerOrMouseUp);
  window.addEventListener('mouseup', onPointerOrMouseUp);
  window.addEventListener('pointercancel', onCancelOrBlur);
  window.addEventListener('blur', onCancelOrBlur);

  return cleanup;
}
