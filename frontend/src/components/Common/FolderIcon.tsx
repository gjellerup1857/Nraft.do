import { h } from 'preact';

interface FolderIconProps {
  icon?: string;
  color?: string;
  size?: number;
  className?: string;
}

/**
 * 統一渲染資料夾視覺圖示：優先顯示自訂 Emoji（忽略系統舊版佔位字串 'folder'），
 * 未自訂時呈現帶主題著色的線條資料夾 SVG。
 */
export function FolderIcon({ icon, color, size = 16, className = '' }: FolderIconProps) {
  const cleanIcon = (icon || '').trim();
  if (cleanIcon && cleanIcon !== 'folder') {
    return (
      <span
        class={`nraft-folder-emoji-icon ${className}`.trim()}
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

  const fillColor = color ? `${color}22` : 'none';
  return (
    <svg
      class={`nui-nav-svg ${className}`.trim()}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={fillColor}
      stroke={color || 'currentColor'}
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      style={{ flexShrink: 0 }}
      aria-hidden="true"
    >
      <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
    </svg>
  );
}
