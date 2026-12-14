import { h, ComponentChildren, VNode } from 'preact';
import { useRef } from 'preact/hooks';

export interface LineIconProps {
  size?: number;
  strokeWidth?: number;
  class?: string;
  className?: string;
}

export interface GeminiSparkleIconProps extends LineIconProps {
  gradient?: boolean;
}

let geminiSparkleGradSeq = 0;

function mergeIconClass(classProp?: string, classNameProp?: string): string | undefined {
  const merged = [classNameProp, classProp].filter(Boolean).join(' ').trim();
  return merged || undefined;
}

function Svg({
  size = 16,
  strokeWidth = 1.75,
  class: classProp,
  className: classNameProp,
  children,
}: LineIconProps & { children: ComponentChildren }) {
  const resolvedClass = mergeIconClass(classProp, classNameProp);
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={strokeWidth}
      stroke-linecap="round"
      stroke-linejoin="round"
      class={resolvedClass}
      aria-hidden="true"
      style={{ display: 'inline-block', flexShrink: 0, verticalAlign: 'middle' }}
    >
      {children}
    </svg>
  );
}

/**
 * Gemini 四芒星品牌向量圖示：每個實例配置獨立 <linearGradient> ID，避免同頁多實例 DOM ID 衝突。
 */
export const GeminiSparkleIcon = ({
  size = 16,
  strokeWidth = 1.75,
  class: classProp,
  className: classNameProp,
  gradient = true,
}: GeminiSparkleIconProps) => {
  const gradIdRef = useRef<string | null>(null);
  if (!gradIdRef.current) {
    gradIdRef.current = `gm-sparkle-grad-${++geminiSparkleGradSeq}`;
  }
  const gradId = gradIdRef.current;
  const resolvedClass = mergeIconClass(classProp, classNameProp);

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      class={resolvedClass}
      aria-hidden="true"
      style={{ display: 'inline-block', flexShrink: 0, verticalAlign: 'middle' }}
    >
      {gradient && (
        <defs>
          <linearGradient id={gradId} x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#4285F4" />
            <stop offset="50%" stop-color="#9B72CB" />
            <stop offset="100%" stop-color="#D96570" />
          </linearGradient>
        </defs>
      )}
      <path
        d="M12 2C12.7 7.1 16.9 11.3 22 12C16.9 12.7 12.7 16.9 12 22C11.3 16.9 7.1 12.7 2 12C7.1 11.3 11.3 7.1 12 2Z"
        fill={gradient ? `url(#${gradId})` : 'none'}
        stroke={gradient ? 'none' : 'currentColor'}
        stroke-width={gradient ? undefined : strokeWidth}
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
};

export const CalendarIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
    <line x1="16" y1="2" x2="16" y2="6" />
    <line x1="8" y1="2" x2="8" y2="6" />
    <line x1="3" y1="10" x2="21" y2="10" />
  </Svg>
);

export const FileTextIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="14 2 14 8 20 8" />
    <line x1="16" y1="13" x2="8" y2="13" />
    <line x1="16" y1="17" x2="8" y2="17" />
  </Svg>
);

export const UserIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
    <circle cx="12" cy="7" r="4" />
  </Svg>
);

export const LinkIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
  </Svg>
);

export const PaletteIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <circle cx="13.5" cy="6.5" r="0.5" fill="currentColor" />
    <circle cx="17.5" cy="10.5" r="0.5" fill="currentColor" />
    <circle cx="8.5" cy="7.5" r="0.5" fill="currentColor" />
    <circle cx="6.5" cy="12.5" r="0.5" fill="currentColor" />
    <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" />
  </Svg>
);

export const MessageSquareIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
  </Svg>
);

export const ImageIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
    <circle cx="8.5" cy="8.5" r="1.5" />
    <polyline points="21 15 16 10 5 21" />
  </Svg>
);

export const PaperclipIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
  </Svg>
);

export const EditIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
  </Svg>
);

export const EyeIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
    <circle cx="12" cy="12" r="3" />
  </Svg>
);

export const PresentationIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M2 3h20" />
    <path d="M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3" />
    <path d="m7 21 5-5 5 5" />
  </Svg>
);

export const SunIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="5" />
    <line x1="12" y1="1" x2="12" y2="3" />
    <line x1="12" y1="21" x2="12" y2="23" />
    <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
    <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
    <line x1="1" y1="12" x2="3" y2="12" />
    <line x1="21" y1="12" x2="23" y2="12" />
    <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
    <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
  </Svg>
);

export const MoonIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
  </Svg>
);

export const BarChartIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <line x1="18" y1="20" x2="18" y2="10" />
    <line x1="12" y1="20" x2="12" y2="4" />
    <line x1="6" y1="20" x2="6" y2="14" />
  </Svg>
);

export const TimerIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="13" r="8" />
    <path d="M12 9v4l2 2" />
    <path d="M9 2h6" />
    <path d="M12 2v3" />
  </Svg>
);

export const CoffeeIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M18 8h1a4 4 0 0 1 0 8h-1" />
    <path d="M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8z" />
    <line x1="6" y1="1" x2="6" y2="4" />
    <line x1="10" y1="1" x2="10" y2="4" />
    <line x1="14" y1="1" x2="14" y2="4" />
  </Svg>
);

export const SparklesIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" />
  </Svg>
);

export const PlayIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <polygon points="6 4 20 12 6 20 6 4" />
  </Svg>
);

export const SettingsIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </Svg>
);

export const LoaderIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <line x1="12" y1="2" x2="12" y2="6" />
    <line x1="12" y1="18" x2="12" y2="22" />
    <line x1="4.93" y1="4.93" x2="7.76" y2="7.76" />
    <line x1="16.24" y1="16.24" x2="19.07" y2="19.07" />
    <line x1="2" y1="12" x2="6" y2="12" />
    <line x1="18" y1="12" x2="22" y2="12" />
    <line x1="4.93" y1="19.07" x2="7.76" y2="16.24" />
    <line x1="16.24" y1="7.76" x2="19.07" y2="4.93" />
  </Svg>
);

export const PuzzleIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M19.439 7.85c-.049.322.059.648.289.878l1.568 1.568c.47.47.706 1.087.706 1.704s-.235 1.233-.706 1.704l-1.611 1.611a.98.98 0 0 1-.837.276c-.47-.07-.802-.48-.968-.925a2.501 2.501 0 1 0-3.214 3.214c.446.166.855.497.925.968a.979.979 0 0 1-.276.837l-1.61 1.61a2.404 2.404 0 0 1-1.705.707 2.402 2.402 0 0 1-1.704-.706l-1.568-1.568a1.026 1.026 0 0 0-.877-.29c-.493.074-.84.504-1.02.968a2.5 2.5 0 1 1-3.237-3.237c.464-.18.894-.527.967-1.02a1.026 1.026 0 0 0-.289-.877l-1.568-1.568A2.402 2.402 0 0 1 1.998 12c0-.617.236-1.234.706-1.704L4.23 8.77c.24-.24.581-.353.917-.303.515.077.877.528 1.073 1.01a2.5 2.5 0 1 0 3.259-3.259c-.482-.196-.933-.558-1.01-1.073-.05-.336.062-.676.303-.917l1.525-1.525A2.402 2.402 0 0 1 12 2c.617 0 1.234.236 1.704.706l1.568 1.568c.23.23.556.338.877.29.493-.074.84-.504 1.02-.968a2.5 2.5 0 1 1 3.237 3.237c-.464.18-.894.527-.967 1.02Z" />
  </Svg>
);

export const SearchIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <circle cx="11" cy="11" r="7.5" />
    <line x1="20.5" y1="20.5" x2="16.4" y2="16.4" />
  </Svg>
);

export const MapPinIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
    <circle cx="12" cy="10" r="3" />
  </Svg>
);

export const AlertTriangleIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
    <line x1="12" y1="9" x2="12" y2="13" />
    <line x1="12" y1="17" x2="12.01" y2="17" />
  </Svg>
);

export const CheckCircleIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
    <polyline points="22 4 12 14.01 9 11.01" />
  </Svg>
);

export const CheckIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <polyline points="20 6 9 17 4 12" />
  </Svg>
);

export const GlobeIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="10" />
    <line x1="2" y1="12" x2="22" y2="12" />
    <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
  </Svg>
);

export const LockIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
  </Svg>
);

export const RocketIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z" />
    <path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z" />
    <path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0" />
    <path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" />
  </Svg>
);

export const BotIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <rect x="3" y="11" width="18" height="10" rx="2" />
    <circle cx="12" cy="5" r="2" />
    <path d="M12 7v4" />
    <line x1="8" y1="16" x2="8" y2="16" />
    <line x1="16" y1="16" x2="16" y2="16" />
  </Svg>
);

export const MapIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6" />
    <line x1="8" y1="2" x2="8" y2="18" />
    <line x1="16" y1="6" x2="16" y2="22" />
  </Svg>
);

export const ClipboardListIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <rect x="8" y="2" width="8" height="4" rx="1" ry="1" />
    <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
    <line x1="9" y1="12" x2="15" y2="12" />
    <line x1="9" y1="16" x2="15" y2="16" />
  </Svg>
);

export const TargetIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="10" />
    <circle cx="12" cy="12" r="6" />
    <circle cx="12" cy="12" r="2" />
  </Svg>
);

export const ActivityIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
  </Svg>
);

export const GemIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <polygon points="6 3 18 3 22 9 12 22 2 9" />
    <polyline points="2 9 12 13 22 9" />
    <line x1="12" y1="3" x2="12" y2="22" />
  </Svg>
);

export const PlugIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M12 22v-5" />
    <path d="M9 8V2" />
    <path d="M15 8V2" />
    <path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" />
  </Svg>
);

export const ZapIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
  </Svg>
);

export const RefreshIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <polyline points="23 4 23 10 17 10" />
    <polyline points="1 20 1 14 7 14" />
    <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
  </Svg>
);

export const RulerIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M21.3 15.3a2.4 2.4 0 0 1 0 3.4l-2.6 2.6a2.4 2.4 0 0 1-3.4 0L2.7 8.7a2.41 2.41 0 0 1 0-3.4l2.6-2.6a2.41 2.41 0 0 1 3.4 0Z" />
    <path d="m14.5 12.5 2-2" />
    <path d="m11.5 9.5 2-2" />
    <path d="m8.5 6.5 2-2" />
    <path d="m17.5 15.5 2-2" />
  </Svg>
);

export const HighlighterIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="m9 11-6 6v3h9l3-3" />
    <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
  </Svg>
);

export const ChevronDownIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="m6 9 6 6 6-6" />
  </Svg>
);

export const ChevronLeftIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="m15 18-6-6 6-6" />
  </Svg>
);

export const MathRootIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M3 13h2l2.5 6L11 6h10" />
    <path d="m14 13 4 4" />
    <path d="m18 13-4 4" />
  </Svg>
);

export const PlusSquareIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <rect x="3" y="3" width="18" height="18" rx="4" />
    <path d="M12 8v8" />
    <path d="M8 12h8" />
  </Svg>
);

export const SidebarToggleIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <rect x="3" y="3" width="18" height="18" rx="3" />
    <line x1="9" y1="3" x2="9" y2="21" />
  </Svg>
);

export const PlusIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="5" y1="12" x2="19" y2="12" />
  </Svg>
);

export const ChevronRightIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="m9 18 6-6-6-6" />
  </Svg>
);

export const MoreHorizontalIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <circle cx="5" cy="12" r="1" fill="currentColor" />
    <circle cx="12" cy="12" r="1" fill="currentColor" />
    <circle cx="19" cy="12" r="1" fill="currentColor" />
  </Svg>
);

export const CloseIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <line x1="18" y1="6" x2="6" y2="18" />
    <line x1="6" y1="6" x2="18" y2="18" />
  </Svg>
);

export const HomeIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M3 9.5 12 3l9 6.5V20a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9.5Z" />
    <polyline points="9 22 9 12 15 12 15 22" />
  </Svg>
);

export const CheckSquareIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <polyline points="9 11 12 14 22 4" />
    <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
  </Svg>
);

export const UsersIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
  </Svg>
);

export const TrashIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
    <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    <line x1="10" y1="11" x2="10" y2="17" />
    <line x1="14" y1="11" x2="14" y2="17" />
  </Svg>
);

export const BellIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
    <path d="M13.73 21a2 2 0 0 1-3.46 0" />
  </Svg>
);

export const BellOffIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5" />
    <path d="M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7" />
    <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    <line x1="2" y1="2" x2="22" y2="22" />
  </Svg>
);

export const ShareIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <circle cx="18" cy="5" r="3" />
    <circle cx="6" cy="12" r="3" />
    <circle cx="18" cy="19" r="3" />
    <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
    <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
  </Svg>
);

export const GraphIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="5" r="2.5" />
    <circle cx="5" cy="18" r="2.5" />
    <circle cx="19" cy="18" r="2.5" />
    <line x1="10.7" y1="7.2" x2="6.3" y2="15.8" />
    <line x1="13.3" y1="7.2" x2="17.7" y2="15.8" />
    <line x1="7.5" y1="18" x2="16.5" y2="18" />
  </Svg>
);

export const MindmapIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <rect x="2.5" y="9.5" width="5.5" height="5" rx="1.5" />
    <rect x="16" y="3.5" width="5.5" height="4.5" rx="1.5" />
    <rect x="16" y="10" width="5.5" height="4" rx="1.5" />
    <rect x="16" y="16" width="5.5" height="4.5" rx="1.5" />
    <path d="M8 12h8" />
    <path d="M8 12c3 0 3-6.25 8-6.25" />
    <path d="M8 12c3 0 3 6.25 8 6.25" />
  </Svg>
);

export const ArrowLeftIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <line x1="19" y1="12" x2="5" y2="12" />
    <polyline points="12 19 5 12 12 5" />
  </Svg>
);

export const OutlineListIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <line x1="4" y1="6" x2="20" y2="6" />
    <line x1="8" y1="12" x2="20" y2="12" />
    <line x1="8" y1="18" x2="17" y2="18" />
    <circle cx="4.5" cy="12" r="0.8" fill="currentColor" />
    <circle cx="4.5" cy="18" r="0.8" fill="currentColor" />
  </Svg>
);

export const MaximizeIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <polyline points="15 3 21 3 21 9" />
    <polyline points="9 21 3 21 3 15" />
    <line x1="21" y1="3" x2="14" y2="10" />
    <line x1="3" y1="21" x2="10" y2="14" />
  </Svg>
);

export const MinimizeIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <polyline points="4 14 10 14 10 20" />
    <polyline points="20 10 14 10 14 4" />
    <line x1="14" y1="10" x2="21" y2="3" />
    <line x1="3" y1="21" x2="10" y2="14" />
  </Svg>
);

export const CopyIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </Svg>
);

export const StopSquareIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
  </Svg>
);

export const AtSignIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="4" />
    <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94" />
  </Svg>
);

export const SquarePenIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
    <path d="M18.375 2.625a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4 9.375-9.375Z" />
  </Svg>
);

export const HistoryIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
    <path d="M3 3v5h5" />
    <path d="M12 7v5l3 2" />
  </Svg>
);

export const DownloadIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 10 12 15 17 10" />
    <line x1="12" y1="15" x2="12" y2="3" />
  </Svg>
);

export const InfoIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="10" />
    <line x1="12" y1="16" x2="12" y2="12" />
    <line x1="12" y1="8" x2="12.01" y2="8" />
  </Svg>
);

export const ChevronsUpDownIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <path d="m7 15 5 5 5-5" />
    <path d="m7 9 5-5 5 5" />
  </Svg>
);

export const AlarmClockIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="13" r="8" />
    <path d="M12 9v4l2 2" />
    <path d="M5 3 2 6" />
    <path d="m22 6-3-3" />
  </Svg>
);

export const StarIcon = (p: LineIconProps) => (
  <Svg {...p}>
    <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
  </Svg>
);

const ICON_MAP: Record<string, (p: LineIconProps) => VNode> = {
  calendar: CalendarIcon,
  '📅': CalendarIcon,
  'file-text': FileTextIcon,
  '📄': FileTextIcon,
  user: UserIcon,
  '👤': UserIcon,
  link: LinkIcon,
  '🔗': LinkIcon,
  palette: PaletteIcon,
  '🎨': PaletteIcon,
  'message-square': MessageSquareIcon,
  '💬': MessageSquareIcon,
  image: ImageIcon,
  '🖼️': ImageIcon,
  paperclip: PaperclipIcon,
  '📎': PaperclipIcon,
  edit: EditIcon,
  '✏️': EditIcon,
  eye: EyeIcon,
  '👀': EyeIcon,
  presentation: PresentationIcon,
  '📽️': PresentationIcon,
  sun: SunIcon,
  '☀️': SunIcon,
  moon: MoonIcon,
  '🌙': MoonIcon,
  'bar-chart': BarChartIcon,
  '📊': BarChartIcon,
  timer: TimerIcon,
  '🍅': TimerIcon,
  coffee: CoffeeIcon,
  '☕': CoffeeIcon,
  sparkles: SparklesIcon,
  '✨': SparklesIcon,
  '✦': SparklesIcon,
  play: PlayIcon,
  settings: SettingsIcon,
  '⚙': SettingsIcon,
  '⚙️': SettingsIcon,
  loader: LoaderIcon,
  '⏳': LoaderIcon,
  puzzle: PuzzleIcon,
  '🧩': PuzzleIcon,
  search: SearchIcon,
  '🔍': SearchIcon,
  'map-pin': MapPinIcon,
  '📍': MapPinIcon,
  alert: AlertTriangleIcon,
  '⚠️': AlertTriangleIcon,
  'check-circle': CheckCircleIcon,
  '✅': CheckCircleIcon,
  check: CheckIcon,
  '✓': CheckIcon,
  globe: GlobeIcon,
  '🌐': GlobeIcon,
  lock: LockIcon,
  '🔒': LockIcon,
  rocket: RocketIcon,
  '🚀': RocketIcon,
  bot: BotIcon,
  '🤖': BotIcon,
  map: MapIcon,
  '🗺️': MapIcon,
  'clipboard-list': ClipboardListIcon,
  '📋': ClipboardListIcon,
  target: TargetIcon,
  '🎯': TargetIcon,
  activity: ActivityIcon,
  '🏃': ActivityIcon,
  gem: GemIcon,
  '💎': GemIcon,
  plug: PlugIcon,
  '🔌': PlugIcon,
  zap: ZapIcon,
  '⚡': ZapIcon,
  refresh: RefreshIcon,
  '🔄': RefreshIcon,
  ruler: RulerIcon,
  '📐': RulerIcon,
  home: HomeIcon,
  'check-square': CheckSquareIcon,
  users: UsersIcon,
  trash: TrashIcon,
  '🗑️': TrashIcon,
  bell: BellIcon,
  share: ShareIcon,
  graph: GraphIcon,
  mindmap: MindmapIcon,
  plus: PlusIcon,
  close: CloseIcon,
  copy: CopyIcon,
  download: DownloadIcon,
  history: HistoryIcon,
  'at-sign': AtSignIcon,
  'square-pen': SquarePenIcon,
  'gemini-sparkle': GeminiSparkleIcon,
};

/**
 * 將圖示名稱（語意鍵名或舊式表情符號系統鍵）統一渲染為線段式 SVG 圖示。
 * 若傳入已經渲染好的 VNode 則原樣返回。
 */
export function LineIcon({
  value,
  size = 16,
  strokeWidth = 1.75,
  class: classProp,
  className: classNameProp,
}: LineIconProps & { value: string | VNode | undefined | null }) {
  const resolvedClass = mergeIconClass(classProp, classNameProp);
  if (!value) {
    return <PuzzleIcon size={size} strokeWidth={strokeWidth} class={resolvedClass} />;
  }
  if (typeof value !== 'string') {
    return value;
  }
  const normalized = value.trim();
  const Comp = ICON_MAP[normalized] || ICON_MAP[normalized.toLowerCase()];
  if (Comp) {
    return <Comp size={size} strokeWidth={strokeWidth} class={resolvedClass} />;
  }
  // 非表情符號的一般文字縮寫（如 H1, H2, </>, “ 等編輯器文字標記）維持文字顯示
  if (!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(normalized)) {
    return <span class={resolvedClass}>{normalized}</span>;
  }
  return <PuzzleIcon size={size} strokeWidth={strokeWidth} class={resolvedClass} />;
}

/**
 * 供 contenteditable HTML 插入日期提及標籤使用的精簡線段日曆 SVG 字串。
 */
export const INLINE_CALENDAR_SVG_HTML =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:inline-block;vertical-align:-2px;margin-right:4px"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>';
