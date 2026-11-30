import { h } from 'preact';
import {
  appIcon,
  AppIconType,
  soundHapticsEnabled,
  soundOnStartup,
} from '../state/ui';

export interface AppIconConfig {
  id: AppIconType;
  name: string;
  bg: string;
  c1: string;
  c2: string;
  iconColor: string;
}

export const APP_ICONS_LIST: AppIconConfig[] = [
  {
    id: 'classic',
    name: '經典',
    bg: 'linear-gradient(135deg, #2eb88a, #10b981)',
    c1: '#2eb88a',
    c2: '#10b981',
    iconColor: '#ffffff',
  },
  {
    id: 'dark',
    name: '黑色',
    bg: 'linear-gradient(135deg, #18181b, #27272a)',
    c1: '#18181b',
    c2: '#27272a',
    iconColor: '#2eb88a',
  },
  {
    id: 'colorful',
    name: '多彩',
    bg: 'linear-gradient(135deg, #ec4899, #8b5cf6)',
    c1: '#ec4899',
    c2: '#8b5cf6',
    iconColor: '#ffffff',
  },
  {
    id: 'gold',
    name: '金色',
    bg: 'linear-gradient(135deg, #d97706, #f59e0b)',
    c1: '#d97706',
    c2: '#f59e0b',
    iconColor: '#ffffff',
  },
  {
    id: 'neon',
    name: '霓虹',
    bg: 'linear-gradient(135deg, #06b6d4, #3b82f6)',
    c1: '#06b6d4',
    c2: '#3b82f6',
    iconColor: '#ffffff',
  },
];

export function getAppIconConfig(type?: AppIconType): AppIconConfig {
  const target = type || appIcon.value || 'classic';
  return APP_ICONS_LIST.find((i) => i.id === target) || APP_ICONS_LIST[0];
}

/**
 * 動態更新瀏覽器分頁 Favicon 與全站圖示屬性
 */
export function applyAppIconToDOM(type?: AppIconType) {
  if (typeof document === 'undefined') return;
  const cfg = getAppIconConfig(type);
  document.documentElement.setAttribute('data-app-icon', cfg.id);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <defs>
      <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${cfg.c1}"/>
        <stop offset="100%" stop-color="${cfg.c2}"/>
      </linearGradient>
    </defs>
    <rect width="64" height="64" rx="16" fill="url(#g)"/>
    <path d="M12 40C19 24 29 48 37 32C44 18 52 38 52 38" fill="none" stroke="${cfg.iconColor}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;

  const dataUrl = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  let link = document.querySelector("link[rel*='icon']") as HTMLLinkElement | null;
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }
  link.type = 'image/svg+xml';
  link.href = dataUrl;
}

/**
 * 可複用的動態應用程式品牌圖示元件 (隨「設定 -> 外觀與聲音 -> 應用程式圖示」即時切換)
 */
export function AppBrandIcon({ size = 22, borderRadius = 6 }: { size?: number; borderRadius?: number }) {
  const cfg = getAppIconConfig(appIcon.value);
  return (
    <div
      class="nraft-dynamic-app-icon"
      style={{
        width: `${size}px`,
        height: `${size}px`,
        borderRadius: `${borderRadius}px`,
        background: cfg.bg,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        boxShadow: '0 2px 6px rgba(0,0,0,0.15)',
        transition: 'background 0.25s ease, transform 0.15s ease',
      }}
    >
      <svg
        width={Math.round(size * 0.72)}
        height={Math.round(size * 0.72)}
        viewBox="0 0 24 24"
        fill="none"
      >
        <path
          d="M4 15C7 9 11 18 14 12C17 6 20 14 20 14"
          stroke={cfg.iconColor}
          stroke-width="2.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </div>
  );
}

// ============================================================================
// 原生 Web Audio API 聲音與觸覺回饋引擎 (Zero-Dependency Sound & Haptics)
// ============================================================================
let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new AudioCtx();
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

export type SoundEffectType =
  | 'click'
  | 'toggleOn'
  | 'toggleOff'
  | 'complete'
  | 'startup'
  | 'ai'
  | 'iconChange';

export function triggerHaptic(pattern: number | number[] = 8) {
  if (!soundHapticsEnabled.value) return;
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // 忽略不支援震動的桌面環境
  }
}

export function playUISound(type: SoundEffectType, force = false) {
  if (!force) {
    if (type === 'startup' && !soundOnStartup.value) return;
    if (type !== 'startup' && !soundHapticsEnabled.value) return;
  }

  triggerHaptic(type === 'complete' ? [10, 30, 15] : 8);

  const ctx = getAudioContext();
  if (!ctx) return;

  const now = ctx.currentTime;

  try {
    if (type === 'click') {
      // 清脆細膩的 Nraft 輕敲回饋音 (28ms)
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(680, now);
      osc.frequency.exponentialRampToValueAtTime(220, now + 0.028);

      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.028);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.03);
    } else if (type === 'toggleOn') {
      // 開啟開關：清亮雙音上揚 (520Hz -> 780Hz)
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.setValueAtTime(780, now + 0.045);

      gain.gain.setValueAtTime(0.1, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.12);
    } else if (type === 'toggleOff') {
      // 關閉開關：柔和雙音下沉 (680Hz -> 440Hz)
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(680, now);
      osc.frequency.setValueAtTime(440, now + 0.045);

      gain.gain.setValueAtTime(0.09, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.12);
    } else if (type === 'iconChange') {
      // 切換應用程式圖示：晶瑩雙音 (587Hz D5 -> 880Hz A5)
      [587.33, 880].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        const t = now + idx * 0.055;
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(0.09, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.15);
      });
    } else if (type === 'complete') {
      // 任務完成：愉悅的大三和弦琶音 (C5 - E5 - G5 - C6)
      [523.25, 659.25, 783.99, 1046.5].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        const t = now + idx * 0.05;
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(0.09, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.24);
      });
    } else if (type === 'ai') {
      // 開啟 AI 助理：空靈晶瑩泛音 (E5 -> B5 -> E6)
      [659.25, 987.77, 1318.51].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        const t = now + idx * 0.06;
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(0.07, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.26);
      });
    } else if (type === 'startup') {
      // 開啟 Nraft 啟動音效：溫暖 Fmaj7 和弦共鳴
      [349.23, 440.0, 523.25, 659.25].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        const t = now + idx * 0.07;
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(0.08, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.55);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.58);
      });
    }
  } catch {
    // 忽略音訊權限限制
  }
}
