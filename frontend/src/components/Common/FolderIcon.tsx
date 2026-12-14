import { h } from 'preact';

export interface FolderIconProps {
  icon?: string;
  color?: string;
  size?: number;
  strokeWidth?: number;
  className?: string;
  class?: string;
}

function resolveTonalFill(color?: string): string {
  if (!color) return 'color-mix(in oklab, currentColor 14%, transparent)';
  const trimmed = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return `${trimmed}24`;
  }
  return `color-mix(in oklab, ${trimmed} 14%, transparent)`;
}

/**
 * 統一渲染資料夾視覺圖示：優先顯示自訂圖示（忽略系統舊版佔位字串 'folder'），
 * 未自訂時呈現帶 14% Tonal 柔和填色的統一線段資料夾 SVG，深淺色皆清晰。
 */
export function FolderIcon({
  icon,
  color,
  size = 16,
  strokeWidth = 1.75,
  className = '',
  class: classProp = '',
}: FolderIconProps) {
  const extraClass = [className, classProp].filter(Boolean).join(' ').trim();
  const cleanIcon = (icon || '').trim();
  if (cleanIcon && cleanIcon !== 'folder') {
    return (
      <span
        class={`nraft-folder-emoji-icon ${extraClass}`.trim()}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: `${size}px`,
          height: `${size}px`,
          fontSize: `${Math.max(12, Math.round(size * 0.9))}px`,
          lineHeight: 1,
          flexShrink: 0,
        }}
        aria-hidden="true"
      >
        {cleanIcon}
      </span>
    );
  }

  const fillColor = resolveTonalFill(color);
  return (
    <svg
      class={`nui-nav-svg ${extraClass}`.trim()}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={fillColor}
      stroke={color || 'currentColor'}
      stroke-width={strokeWidth}
      stroke-linecap="round"
      stroke-linejoin="round"
      style={{ flexShrink: 0 }}
      aria-hidden="true"
    >
      <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
    </svg>
  );
}
