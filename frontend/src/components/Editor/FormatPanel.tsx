import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import { Block, BlockType } from '../../types';
import { deriveBlockFormatState, FormatApplyUpdates } from './InspectorPanel';
import {
  execRichCommandAndSync,
  applyTextColorToSelection,
  toggleInlineFormatSelection,
  ToggleableInlineFormat,
} from '../../utils/inlineMarkdown';
import { CloseIcon, CheckSquareIcon, ChevronRightIcon, ChevronDownIcon } from '../Common/LineIcons';

interface FormatPanelProps {
  currentBlock?: Block;
  onApplyFormat: (updates: FormatApplyUpdates) => void;
  onClose?: () => void;
}

// 圖 5 的 12 色圓形色票
const NRAFT_PALETTE = [
  { name: '黑', value: '#18181b', isSelected: true },
  { name: '石板灰', value: '#94a3b8' },
  { name: '淺灰', value: '#e2e8f0' },
  { name: '紫色', value: '#a855f7' },
  { name: '經典藍', value: '#2563eb' },
  { name: '青藍', value: '#06b6d4' },
  { name: '草綠', value: '#10b981' },
  { name: '翠綠', value: '#059669' },
  { name: '金黃', value: '#eab308' },
  { name: '橙橘', value: '#f97316' },
  { name: '亮紅', value: '#ef4444' },
  { name: '更多色票', value: 'custom', isPicker: true },
];

export function FormatPanel({ currentBlock, onApplyFormat, onClose }: FormatPanelProps) {
  const formatState = deriveBlockFormatState(currentBlock);
  const {
    blockType,
    isHeading,
    headingLevel,
    activeGroup,
    activeContentLevel,
    activeDecoration,
    activeAlign,
    isCode,
    isTodo,
    isQuote,
    isBulletList,
    isOrderedList,
  } = formatState;

  const [selectedColor, setSelectedColor] = useState<string>(currentBlock?.meta?.color || '#18181b');

  useEffect(() => {
    setSelectedColor(currentBlock?.meta?.color || currentBlock?.meta?.bgColor || '#18181b');
  }, [currentBlock]);

  const handleHeading = (type: BlockType, level?: number) => {
    if (type === 'heading' && isHeading && headingLevel === (level || 1)) {
      onApplyFormat({ type: 'paragraph', style: { group: null } });
      return;
    }
    if (type === 'list') {
      const targetOrdered = level === 1;
      if ((targetOrdered && isOrderedList) || (!targetOrdered && isBulletList)) {
        onApplyFormat({ type: 'paragraph', style: { group: null } });
        return;
      }
    } else if (type !== 'heading' && blockType === type) {
      onApplyFormat({ type: 'paragraph', style: { group: null } });
      return;
    }
    onApplyFormat({ type, level, style: { group: null } });
  };

  const handleContentLevel = (level: 'emphasis' | 'body' | 'caption') => {
    if (isHeading || activeGroup !== null) {
      onApplyFormat({ type: 'paragraph', style: { group: null, contentLevel: level } });
    } else {
      onApplyFormat({ style: { contentLevel: level } });
    }
  };

  const handleGroup = (group: 'page' | 'card') => {
    if (activeGroup === group) {
      onApplyFormat({ type: 'paragraph', style: { group: null } });
      return;
    }
    onApplyFormat({ type: group, style: { group } });
  };

  const handleDecoration = (deco: 'focus' | 'block') => {
    onApplyFormat({ style: { decoration: activeDecoration === deco ? 'none' : deco } });
  };

  const handleIndent = (delta: number) => {
    const curIndent = currentBlock?.meta?.indent || 0;
    onApplyFormat({ style: { indent: Math.max(0, Math.min(5, curIndent + delta)) } });
  };

  const handleAlign = (align: 'left' | 'center' | 'right' | 'justify') => {
    onApplyFormat({ style: { align } });
  };

  const handleInlineCommand = (command: string) => {
    const map: Record<string, ToggleableInlineFormat> = {
      bold: 'bold',
      italic: 'italic',
      underline: 'underline',
      strikeThrough: 'strike',
    };
    const mapped = map[command];
    if (mapped) {
      toggleInlineFormatSelection(mapped);
    } else {
      execRichCommandAndSync(command);
    }
  };

  const handleColorClick = (colorVal: string) => {
    setSelectedColor(colorVal);
    applyTextColorToSelection(colorVal);
  };

  return (
    <div class="nraft-nui-format-panel nraft-right-drawer">
      {/* 頂部標題 */}
      <div class="format-panel-header">
        <span class="panel-title">格式</span>
        {onClose && (
          <button type="button" class="panel-close-btn" onClick={onClose} title="關閉" aria-label="關閉格式面板">
            <CloseIcon size={14} />
          </button>
        )}
      </div>

      <div class="format-panel-body">
        {/* 1. 主題標題組 (完全對齊圖 7: 主題) */}
        <div class="format-section">
          <div class="format-section-title">主題</div>
          <div class="capsule-button-row">
            <button
              class={`capsule-btn ${isHeading && headingLevel === 1 ? 'active' : ''}`}
              aria-pressed={isHeading && headingLevel === 1}
              onClick={() => handleHeading('heading', 1)}
            >
              大標題
            </button>
            <button
              class={`capsule-btn ${isHeading && headingLevel === 2 ? 'active' : ''}`}
              aria-pressed={isHeading && headingLevel === 2}
              onClick={() => handleHeading('heading', 2)}
            >
              副標題
            </button>
            <button
              class={`capsule-btn ${isHeading && headingLevel === 3 ? 'active' : ''}`}
              aria-pressed={isHeading && headingLevel === 3}
              onClick={() => handleHeading('heading', 3)}
            >
              標題
            </button>
          </div>
        </div>

        {/* 2. 內容層級組 */}
        <div class="format-section">
          <div class="format-section-title">內容</div>
          <div class="capsule-button-row">
            <button
              class={`capsule-btn ${activeContentLevel === 'emphasis' ? 'active' : ''}`}
              aria-pressed={activeContentLevel === 'emphasis'}
              onClick={() => handleContentLevel('emphasis')}
            >
              強調
            </button>
            <button
              class={`capsule-btn ${activeContentLevel === 'body' ? 'active' : ''}`}
              aria-pressed={activeContentLevel === 'body'}
              onClick={() => handleContentLevel('body')}
            >
              內文
            </button>
            <button
              class={`capsule-btn ${activeContentLevel === 'caption' ? 'active' : ''}`}
              aria-pressed={activeContentLevel === 'caption'}
              onClick={() => handleContentLevel('caption')}
            >
              說明
            </button>
          </div>
        </div>

        {/* 3. 群組 (完全對齊圖 7: 頁面 / 卡片) */}
        <div class="format-section">
          <div class="format-section-title">群組</div>
          <div class="capsule-button-row">
            <button
              type="button"
              class={`capsule-btn ${activeGroup === 'page' ? 'active' : ''}`}
              aria-pressed={activeGroup === 'page'}
              onClick={() => handleGroup('page')}
            >
              <svg class="capsule-btn__icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
              </svg>
              <span>頁面</span>
            </button>
            <button
              type="button"
              class={`capsule-btn ${activeGroup === 'card' ? 'active' : ''}`}
              aria-pressed={activeGroup === 'card'}
              onClick={() => handleGroup('card')}
            >
              <svg class="capsule-btn__icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="2" y="4" width="20" height="16" rx="3" />
                <line x1="2" y1="10" x2="22" y2="10" />
              </svg>
              <span>卡片</span>
            </button>
          </div>
        </div>

        {/* 4. 富文字按鈕工具列 (3 排矩陣，完全對齊圖 7) */}
        <div class="format-section">
          <div class="format-tool-matrix">
            {/* 排 1: B, I, S, </> */}
            <div class="tool-matrix-row">
              <button class="tool-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => handleInlineCommand('bold')} title="粗體"><b>B</b></button>
              <button class="tool-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => handleInlineCommand('italic')} title="斜體"><i>I</i></button>
              <button class="tool-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => handleInlineCommand('strikeThrough')} title="刪除線"><s>S</s></button>
              <button class={`tool-btn ${isCode ? 'active' : ''}`} onClick={() => handleHeading('code')} title="程式碼區塊">{'</>'}</button>
            </div>

            {/* 排 2: 代辦, 折疊, 項目符號, 編號清單 */}
            <div class="tool-matrix-row">
              <button type="button" class={`tool-btn ${isTodo ? 'active' : ''}`} aria-pressed={isTodo} onClick={() => handleHeading('todo')} title="待辦清單">
                <CheckSquareIcon size={15} />
              </button>
              <button type="button" class={`tool-btn ${isQuote ? 'active' : ''}`} aria-pressed={isQuote} onClick={() => handleHeading('quote')} title="折疊清單">
                <ChevronRightIcon size={15} />
              </button>
              <button type="button" class={`tool-btn ${isBulletList ? 'active' : ''}`} aria-pressed={isBulletList} onClick={() => handleHeading('list')} title="無序清單">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="9" y1="6" x2="20" y2="6" />
                  <line x1="9" y1="12" x2="20" y2="12" />
                  <line x1="9" y1="18" x2="20" y2="18" />
                  <circle cx="4.5" cy="6" r="1.2" fill="currentColor" />
                  <circle cx="4.5" cy="12" r="1.2" fill="currentColor" />
                  <circle cx="4.5" cy="18" r="1.2" fill="currentColor" />
                </svg>
              </button>
              <button type="button" class={`tool-btn ${isOrderedList ? 'active' : ''}`} aria-pressed={isOrderedList} onClick={() => handleHeading('list', 1)} title="有序清單">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="10" y1="6" x2="21" y2="6" />
                  <line x1="10" y1="12" x2="21" y2="12" />
                  <line x1="10" y1="18" x2="21" y2="18" />
                  <path d="M4 6h1v4" />
                  <path d="M4 10h2" />
                  <path d="M6 18H4c0-1 2-2 2-3s-1-1.5-2-1" />
                </svg>
              </button>
            </div>

            {/* 排 3: 凸排, 縮排, 靠左, 置中, 靠右, 兩端對齊 */}
            <div class="tool-matrix-row tool-matrix-row--six">
              <button type="button" class="tool-btn" onClick={() => handleIndent(-1)} title="凸排">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polyline points="7 8 3 12 7 16" />
                  <line x1="21" y1="12" x2="11" y2="12" />
                  <line x1="21" y1="6" x2="11" y2="6" />
                  <line x1="21" y1="18" x2="11" y2="18" />
                </svg>
              </button>
              <button type="button" class="tool-btn" onClick={() => handleIndent(1)} title="縮排">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polyline points="3 8 7 12 3 16" />
                  <line x1="21" y1="12" x2="11" y2="12" />
                  <line x1="21" y1="6" x2="11" y2="6" />
                  <line x1="21" y1="18" x2="11" y2="18" />
                </svg>
              </button>
              <button class={`tool-btn ${activeAlign === 'left' ? 'active' : ''}`} onClick={() => handleAlign('left')} title="靠左對齊">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="15" y2="12"/><line x1="3" y1="18" x2="18" y2="18"/></svg>
              </button>
              <button class={`tool-btn ${activeAlign === 'center' ? 'active' : ''}`} onClick={() => handleAlign('center')} title="置中對齊">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="6" x2="21" y2="6"/><line x1="6" y1="12" x2="18" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/></svg>
              </button>
              <button class={`tool-btn ${activeAlign === 'right' ? 'active' : ''}`} onClick={() => handleAlign('right')} title="靠右對齊">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="6" x2="21" y2="6"/><line x1="9" y1="12" x2="21" y2="12"/><line x1="6" y1="18" x2="21" y2="18"/></svg>
              </button>
              <button class={`tool-btn ${activeAlign === 'justify' ? 'active' : ''}`} onClick={() => handleAlign('justify')} title="兩端對齊">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
              </button>
            </div>
          </div>
        </div>

        {/* 5. 裝飾 (焦點 / 區塊，完全對齊圖 7) */}
        <div class="format-section">
          <div class="format-section-title">裝飾</div>
          <div class="capsule-button-row">
            <button
              type="button"
              class={`capsule-btn ${activeDecoration === 'focus' ? 'active' : ''}`}
              aria-pressed={activeDecoration === 'focus'}
              onClick={() => handleDecoration('focus')}
            >
              <span class="capsule-btn__deco-bar" aria-hidden="true" />
              <span>焦點</span>
            </button>
            <button
              type="button"
              class={`capsule-btn ${activeDecoration === 'block' ? 'active' : ''}`}
              aria-pressed={activeDecoration === 'block'}
              onClick={() => handleDecoration('block')}
            >
              <span class="capsule-btn__deco-box" aria-hidden="true" />
              <span>區塊</span>
            </button>
          </div>
        </div>

        {/* 6. 顏色 (11 色圓點 + 彩虹漸變色輪 ⌵，完全對齊圖 7) */}
        <div class="format-section">
          <div class="format-section-title">顏色</div>
          <div class="color-palette-grid">
            {NRAFT_PALETTE.map((c) => (
              <div
                key={c.name}
                class={`palette-swatch ${selectedColor === c.value ? 'selected' : ''} ${c.isPicker ? 'palette-swatch--rainbow' : ''}`}
                style={!c.isPicker ? { backgroundColor: c.value } : undefined}
                onMouseDown={(e) => {
                  if (!c.isPicker) e.preventDefault();
                }}
                onClick={() => !c.isPicker && handleColorClick(c.value)}
                title={c.name}
              >
                {c.isPicker && (
                  <span class="picker-arrow"><ChevronDownIcon size={12} /></span>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
