import { h } from 'preact';
import { useState } from 'preact/hooks';

export interface CardStyleConfig {
  style: 'top-cover' | 'center-icon' | 'split' | 'full-bg' | 'minimal' | 'plain' | 'paper';
  theme: string;
  backgroundType: 'color' | 'gradient' | 'image';
  backgroundValue: string;
  icon?: string;
  title: string;
}

interface CardStyleModalProps {
  initialTitle?: string;
  initialStyle?: string;
  initialTheme?: string;
  onApply: (config: CardStyleConfig) => void;
  onClose: () => void;
}

const LAYOUT_STYLES = [
  { id: 'top-cover', label: '頂部封面', desc: '經典封面卡片' },
  { id: 'paper', label: '迷你紙片', desc: 'Nraft 0.43 迷你紙片預覽' },
  { id: 'center-icon', label: '置中圖示', desc: '圖示聚焦點' },
  { id: 'split', label: '左右對開', desc: '平衡雙欄展示' },
  { id: 'full-bg', label: '全幅背景', desc: '沉浸式漸層封面' },
  { id: 'minimal', label: '簡約純粹', desc: '輕量無多餘修飾' },
  { id: 'plain', label: '純文字', desc: '極簡文字風格' },
];

const GRADIENT_PRESETS = [
  // Nraft Official 5 Gradients
  { id: 'blue', name: 'Nraft 藍綠漸層', val: 'linear-gradient(108.9deg, rgba(40, 188, 190, 1) 0%, rgba(57, 53, 221, 1) 100%)' },
  { id: 'purple', name: 'Nraft 紫羅蘭', val: 'linear-gradient(109.45deg, rgba(36, 73, 254, 1) 0%, rgba(202, 75, 167, 1) 100%)' },
  { id: 'pink', name: 'Nraft 暖粉金', val: 'linear-gradient(108.9deg, rgba(255, 113, 0, 1) 0%, rgba(243, 0, 173, 1) 100%)' },
  { id: 'orange', name: 'Nraft 晨曦橙', val: 'linear-gradient(108.9deg, rgba(243, 169, 0, 1) 0%, rgba(228, 62, 41, 1) 100%)' },
  { id: 'gold', name: 'Nraft 琥珀金', val: 'linear-gradient(108.9deg, rgba(177, 106, 77, 1) 0%, rgba(213, 166, 56, 1) 100%)' },
  // Presets & Fallbacks
  { id: 'default', name: '經典海青', val: 'linear-gradient(135deg, #4f46e5 0%, #06b6d4 100%)' },
  { id: 'sunset', name: '暮色晚霞', val: 'linear-gradient(135deg, #ff7e5f 0%, #feb47b 100%)' },
  { id: 'ocean', name: '深邃海洋', val: 'linear-gradient(135deg, #2b5876 0%, #4e4376 100%)' },
  { id: 'forest', name: '翡翠森林', val: 'linear-gradient(135deg, #11998e 0%, #38ef7d 100%)' },
  { id: 'amber', name: '琥珀金橙', val: 'linear-gradient(135deg, #f59e0b 0%, #fbbf24 100%)' },
  { id: 'lavender', name: '薰衣草粉', val: 'linear-gradient(135deg, #8a2387 0%, #e94057 50%, #f27121 100%)' },
  { id: 'dark', name: '午夜深黑', val: 'linear-gradient(135deg, #0f172a 0%, #334155 100%)' },
];

const SOLID_PRESETS = [
  '#4f46e5', '#7c3aed', '#ec4899', '#ef4444',
  '#f97316', '#f59e0b', '#10b981', '#06b6d4',
  '#0284c7', '#3b82f6', '#6366f1', '#8b5cf6',
  '#1e293b', '#475569', '#64748b', '#94a3b8',
];

export function CardStyleModal({
  initialTitle = '卡片標題',
  initialStyle = 'top-cover',
  initialTheme = 'default',
  onApply,
  onClose,
}: CardStyleModalProps) {
  const [selectedStyleId, setSelectedStyleId] = useState(initialStyle);
  const [bgTab, setBgTab] = useState<'gradient' | 'color' | 'image'>('gradient');
  const [selectedGradient, setSelectedGradient] = useState(
    GRADIENT_PRESETS.find((g) => g.id === initialTheme)?.val || GRADIENT_PRESETS[0].val
  );
  const [selectedColor, setSelectedColor] = useState(SOLID_PRESETS[0]);
  const [customHex, setCustomHex] = useState('#4f46e5');

  const currentIndex = Math.max(0, LAYOUT_STYLES.findIndex((s) => s.id === selectedStyleId));
  const currentLayout = LAYOUT_STYLES[currentIndex] || LAYOUT_STYLES[0];

  const currentBg = bgTab === 'gradient' ? selectedGradient : (bgTab === 'color' ? selectedColor : selectedGradient);

  const handlePrev = () => {
    const nextIdx = currentIndex > 0 ? currentIndex - 1 : LAYOUT_STYLES.length - 1;
    setSelectedStyleId(LAYOUT_STYLES[nextIdx].id);
  };

  const handleNext = () => {
    const nextIdx = currentIndex < LAYOUT_STYLES.length - 1 ? currentIndex + 1 : 0;
    setSelectedStyleId(LAYOUT_STYLES[nextIdx].id);
  };

  const handleApply = () => {
    const foundTheme = GRADIENT_PRESETS.find((g) => g.val === selectedGradient)?.id || 'default';
    onApply({
      style: selectedStyleId as any,
      theme: foundTheme,
      backgroundType: bgTab,
      backgroundValue: currentBg,
      title: initialTitle,
    });
  };

  const renderLayoutIcon = (id: string) => {
    switch (id) {
      case 'top-cover':
        return (
          <svg width="22" height="18" viewBox="0 0 22 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <rect x="1" y="1" width="20" height="16" rx="2" />
            <path d="M1 6h20" fill="currentColor" fill-opacity="0.2" />
          </svg>
        );
      case 'paper':
        return (
          <svg width="22" height="18" viewBox="0 0 22 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <rect x="2" y="1" width="18" height="16" rx="2" />
            <path d="M6 5h10M6 9h10M6 13h6" />
          </svg>
        );
      case 'center-icon':
        return (
          <svg width="22" height="18" viewBox="0 0 22 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <rect x="1" y="1" width="20" height="16" rx="2" />
            <circle cx="11" cy="7" r="2.5" />
          </svg>
        );
      case 'split':
        return (
          <svg width="22" height="18" viewBox="0 0 22 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <rect x="1" y="1" width="20" height="16" rx="2" />
            <line x1="8" y1="1" x2="8" y2="17" />
          </svg>
        );
      case 'full-bg':
        return (
          <svg width="22" height="18" viewBox="0 0 22 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <rect x="1" y="1" width="20" height="16" rx="2" fill="currentColor" fill-opacity="0.25" />
          </svg>
        );
      case 'minimal':
        return (
          <svg width="22" height="18" viewBox="0 0 22 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <rect x="1" y="1" width="20" height="16" rx="2" />
            <line x1="4" y1="6" x2="18" y2="6" />
            <line x1="4" y1="11" x2="14" y2="11" />
          </svg>
        );
      case 'plain':
      default:
        return (
          <svg width="22" height="18" viewBox="0 0 22 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="9" r="6" />
            <line x1="6" y1="14" x2="16" y2="4" />
          </svg>
        );
    }
  };

  return (
    <div class="nui-modal-backdrop nraft-modal-overlay" onClick={onClose}>
      <div
        class="nui-card-style-modal"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal 頂部 Header */}
        <div class="nui-card-style-modal__header">
          <span class="nui-card-style-modal__title">設定卡片</span>
          <button
            type="button"
            class="nui-card-style-modal__close-btn"
            onClick={onClose}
            title="關閉"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {/* Modal 主體 (左右兩欄) */}
        <div class="nui-card-style-modal__body">
          {/* 左欄：卡片大預覽區 (Carousel Preview) */}
          <div class="nui-card-style-modal__preview-area">
            <button
              type="button"
              class="nui-card-style-modal__nav-arrow nui-card-style-modal__nav-arrow--left"
              onClick={handlePrev}
              title="上一個樣式"
            >
              ‹
            </button>

            {/* 卡片大畫布容器 */}
            <div class="nui-card-style-modal__card-canvas">
              {selectedStyleId === 'paper' ? (
                <div class="nui-modal-preview-card nui-modal-preview-card--paper" style={{ padding: '16px', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                  <div style={{
                    transform: 'scale(0.43)',
                    transformOrigin: 'top center',
                    width: 'calc(100% / 0.43)',
                    height: '240px',
                    aspectRatio: '3 / 4',
                    background: '#ffffff',
                    borderRadius: '6px',
                    boxShadow: '0 4px 14px rgba(0,0,0,0.1)',
                    padding: '24px',
                    boxSizing: 'border-box',
                    border: '1px solid rgba(0,0,0,0.06)',
                  }}>
                    <div style={{ fontSize: '20px', fontWeight: 700, color: '#111827', marginBottom: '12px' }}>{initialTitle}</div>
                    <div style={{ fontSize: '13px', color: '#4b5563', lineHeight: 1.6 }}>Nraft 0.43 經典微縮迷你紙片排版預覽</div>
                  </div>
                  <div style={{ marginTop: '8px', fontSize: '14px', fontWeight: 600, color: '#111827' }}>{initialTitle}</div>
                </div>
              ) : selectedStyleId === 'center-icon' ? (
                <div class="nui-modal-preview-card nui-modal-preview-card--center">
                  <div class="nui-modal-preview-card__icon-circle" style={{ background: currentBg, color: '#fff' }}>
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <rect x="2" y="7" width="20" height="14" rx="2" ry="2" />
                      <path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" />
                    </svg>
                  </div>
                  <div class="nui-modal-preview-card__title">{initialTitle}</div>
                  <div class="nui-modal-preview-card__desc">
                    目前沒有內容
                  </div>
                </div>
              ) : selectedStyleId === 'split' ? (
                <div class="nui-modal-preview-card nui-modal-preview-card--split">
                  <div class="nui-modal-preview-card__split-left" style={{ background: currentBg }} />
                  <div class="nui-modal-preview-card__split-right">
                    <div class="nui-modal-preview-card__title">{initialTitle}</div>
                    <div class="nui-modal-preview-card__desc">
                      平衡雙欄對開式展示，左側強調視覺底色。
                    </div>
                  </div>
                </div>
              ) : selectedStyleId === 'full-bg' ? (
                <div
                  class="nui-modal-preview-card nui-modal-preview-card--full"
                  style={{ background: currentBg }}
                >
                  <div class="nui-modal-preview-card__icon-badge">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2">
                      <rect x="3" y="3" width="18" height="18" rx="2" />
                    </svg>
                  </div>
                  <div class="nui-modal-preview-card__title nui-modal-preview-card__title--white">{initialTitle}</div>
                  <div class="nui-modal-preview-card__desc nui-modal-preview-card__desc--white">
                    全幅底色沉浸式封面樣式。
                  </div>
                </div>
              ) : selectedStyleId === 'minimal' ? (
                <div class="nui-modal-preview-card nui-modal-preview-card--minimal">
                  <div class="nui-modal-preview-card__title">{initialTitle}</div>
                  <div class="nui-modal-preview-card__desc">
                    簡約輕量無多餘修飾，強調內容純粹性。
                  </div>
                </div>
              ) : selectedStyleId === 'plain' ? (
                <div class="nui-modal-preview-card nui-modal-preview-card--plain">
                  <div class="nui-modal-preview-card__title" style={{ fontSize: '15px' }}>{initialTitle}</div>
                </div>
              ) : (
                /* 預設: top-cover */
                <div class="nui-modal-preview-card nui-modal-preview-card--cover">
                  <div
                    class="nui-modal-preview-card__cover"
                    style={{ background: currentBg }}
                  >
                    <div class="nui-modal-preview-card__icon-badge">
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <rect x="3" y="3" width="18" height="18" rx="2" />
                      </svg>
                    </div>
                  </div>
                  <div class="nui-modal-preview-card__body">
                    <div class="nui-modal-preview-card__title">{initialTitle}</div>
                    <div class="nui-modal-preview-card__desc">
                      目前沒有內容
                    </div>
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              class="nui-card-style-modal__nav-arrow nui-card-style-modal__nav-arrow--right"
              onClick={handleNext}
              title="下一個樣式"
            >
              ›
            </button>

            {/* 輪播分頁點 (Dots) */}
            <div class="nui-card-style-modal__carousel-dots">
              {LAYOUT_STYLES.map((_, idx) => (
                <span
                  key={idx}
                  class={`carousel-dot ${idx === currentIndex ? 'carousel-dot--active' : ''}`}
                  onClick={() => setSelectedStyleId(LAYOUT_STYLES[idx].id)}
                />
              ))}
            </div>
          </div>

          {/* 右欄：樣式配置與自訂背景 */}
          <div class="nui-card-style-modal__controls-area">
            {/* 1. 預覽樣式宮格 */}
            <div class="controls-section">
              <div class="controls-section__title">預覽</div>
              <div class="controls-layout-grid">
                {LAYOUT_STYLES.map((layout) => (
                  <div
                    key={layout.id}
                    class={`layout-option-card ${layout.id === selectedStyleId ? 'layout-option-card--active' : ''}`}
                    onClick={() => setSelectedStyleId(layout.id)}
                    title={layout.desc}
                  >
                    <span class="layout-option-icon">{renderLayoutIcon(layout.id)}</span>
                    <span class="layout-option-label">{layout.label}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* 2. 自訂背景色彩 (Tab: 漸層 / 純色) */}
            <div class="controls-section">
              <div class="controls-section__header-row">
                <span class="controls-section__title">自訂背景</span>
                <div class="controls-tab-pills">
                  <button
                    type="button"
                    class={`tab-pill ${bgTab === 'gradient' ? 'active' : ''}`}
                    onClick={() => setBgTab('gradient')}
                  >
                    漸層
                  </button>
                  <button
                    type="button"
                    class={`tab-pill ${bgTab === 'color' ? 'active' : ''}`}
                    onClick={() => setBgTab('color')}
                  >
                    純色
                  </button>
                </div>
              </div>

              {bgTab === 'gradient' ? (
                <div class="controls-theme-grid">
                  {GRADIENT_PRESETS.map((theme) => (
                    <div
                      key={theme.id}
                      class={`theme-swatch ${theme.val === selectedGradient ? 'theme-swatch--active' : ''}`}
                      style={{ background: theme.val }}
                      onClick={() => setSelectedGradient(theme.val)}
                      title={theme.name}
                    />
                  ))}
                </div>
              ) : (
                <div class="controls-color-wrapper">
                  <div class="controls-solid-grid">
                    {SOLID_PRESETS.map((col) => (
                      <div
                        key={col}
                        class={`color-circle-swatch ${col === selectedColor ? 'color-circle-swatch--active' : ''}`}
                        style={{ backgroundColor: col }}
                        onClick={() => {
                          setSelectedColor(col);
                          setCustomHex(col);
                        }}
                      />
                    ))}
                  </div>
                  <div class="custom-hex-row">
                    <span class="custom-hex-label">HEX</span>
                    <input
                      type="text"
                      class="custom-hex-input"
                      value={customHex}
                      onInput={(e) => {
                        const val = (e.target as HTMLInputElement).value;
                        setCustomHex(val);
                        if (/^#[0-9a-fA-F]{6}$/.test(val)) {
                          setSelectedColor(val);
                        }
                      }}
                      placeholder="#4f46e5"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Modal 底部主按鈕 */}
        <div class="nui-card-style-modal__footer">
          <button
            type="button"
            class="nui-card-style-modal__apply-btn"
            onClick={handleApply}
          >
            套用樣式
          </button>
        </div>
      </div>
    </div>
  );
}
