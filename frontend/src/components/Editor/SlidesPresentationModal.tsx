import { h } from 'preact';
import { useState, useEffect, useMemo } from 'preact/hooks';
import { Block, Document } from '../../types';
import { getPluginConfig, updatePluginConfig } from '../../state/plugins';
import {
  PresentationIcon,
  SunIcon,
  MoonIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  LineIcon,
} from '../Common/LineIcons';
import { resolveTableGrid } from '../../utils/docExport';

interface SlidesPresentationModalProps {
  document: Document | null;
  onClose: () => void;
}

export interface PresentationSlide {
  index: number;
  title: string;
  subtitle?: string;
  isCover?: boolean;
  blocks: Block[];
}

export function splitDocumentIntoSlides(
  doc: Document,
  splitBy: 'heading' | 'divider' = 'heading'
): PresentationSlide[] {
  const docTitle = doc.title && doc.title !== '未命名筆記' ? doc.title : '未命名簡報';
  const rawBlocks = Array.isArray(doc.blocks) ? doc.blocks : [];

  const slides: PresentationSlide[] = [];
  let currentTitle = docTitle;
  let currentBlocks: Block[] = [];
  let isFirstSlide = true;

  const flushSlide = () => {
    if (currentBlocks.length === 0 && !isFirstSlide) return;
    slides.push({
      index: slides.length,
      title: currentTitle,
      isCover: isFirstSlide,
      blocks: currentBlocks,
    });
    isFirstSlide = false;
    currentBlocks = [];
  };

  for (const blk of rawBlocks) {
    if (blk.type === 'divider') {
      flushSlide();
      currentTitle = docTitle;
      continue;
    }

    const isSlideHeading =
      splitBy === 'heading' &&
      blk.type === 'heading' &&
      (blk.meta?.level === 1 || blk.meta?.level === 2 || !blk.meta?.level);

    if (isSlideHeading) {
      if (currentBlocks.length > 0 || !isFirstSlide) {
        flushSlide();
      }
      currentTitle = (blk.content || '').replace(/^#+\s*/, '').trim() || docTitle;
      isFirstSlide = false;
      continue;
    }

    if (blk.type === 'paragraph' && !blk.content?.trim() && currentBlocks.length === 0) {
      continue;
    }
    currentBlocks.push(blk);
  }

  if (currentBlocks.length > 0 || slides.length === 0) {
    slides.push({
      index: slides.length,
      title: currentTitle,
      isCover: slides.length === 0,
      blocks: currentBlocks,
    });
  }

  return slides;
}

export function SlidesPresentationModal({ document, onClose }: SlidesPresentationModalProps) {
  const cfg = getPluginConfig('presentation-slides-mode');
  const [splitBy, setSplitBy] = useState<'heading' | 'divider'>(
    cfg.splitBy === 'divider' ? 'divider' : 'heading'
  );
  const [theme, setTheme] = useState<'dark' | 'light'>(
    cfg.slideTheme === 'light' ? 'light' : 'dark'
  );
  const [currentIdx, setCurrentIdx] = useState(0);

  const slides = useMemo(
    () => (document ? splitDocumentIntoSlides(document, splitBy) : []),
    [document, splitBy]
  );

  useEffect(() => {
    setCurrentIdx(0);
  }, [document?.id, splitBy]);

  useEffect(() => {
    if (!document) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') {
        e.preventDefault();
        setCurrentIdx((prev) => Math.min(Math.max(0, slides.length - 1), prev + 1));
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        setCurrentIdx((prev) => Math.max(0, prev - 1));
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [document, slides.length, onClose]);

  if (!document) return null;

  const activeSlide = slides[Math.min(currentIdx, slides.length - 1)] || slides[0];
  const isDark = theme === 'dark';
  const isCoverSlide = (activeSlide?.blocks.length ?? 0) === 0;

  const renderSlideBlock = (b: Block, i: number) => {
    const cleanText = (b.content || '').replace(/@\[([^\]]+)\]\([^)]+\)/g, '$1');
    if (b.type === 'heading') {
      return (
        <h3 key={b.id || i} class="nraft-slide-heading">
          {cleanText}
        </h3>
      );
    }
    if (b.type === 'list') {
      return (
        <div key={b.id || i} class="nraft-slide-list">
          <span class="nraft-slide-list__bullet" aria-hidden="true">•</span>
          <span>{cleanText}</span>
        </div>
      );
    }
    if (b.type === 'todo') {
      const checked = Boolean(b.meta?.checked);
      return (
        <div key={b.id || i} class={`nraft-slide-todo ${checked ? 'nraft-slide-todo--checked' : ''}`}>
          <span class={`nraft-slide-todo__box ${checked ? 'is-checked' : ''}`} aria-hidden="true">
            {checked ? <CheckIcon size={13} strokeWidth={2.4} /> : null}
          </span>
          <span>{cleanText}</span>
        </div>
      );
    }
    if (b.type === 'callout' || b.type === 'quote') {
      return (
        <div key={b.id || i} class="nraft-slide-callout">
          {b.meta?.icon ? (
            <span class="nraft-slide-callout__icon">
              <LineIcon value={b.meta.icon} size={18} />
            </span>
          ) : null}
          <span>{cleanText}</span>
        </div>
      );
    }
    if (b.type === 'code' || b.type === 'mermaid') {
      return (
        <pre key={b.id || i} class="nraft-slide-code">
          <code>{b.content}</code>
        </pre>
      );
    }
    if (b.type === 'table') {
      const grid = resolveTableGrid(b);
      if (grid.headers.length === 0 && grid.rows.length === 0) {
        return null;
      }
      const rows = [grid.headers, ...grid.rows];
      return (
        <div key={b.id || i} class="nraft-slide-table-wrap">
          <table class="nraft-slide-table">
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={rIdx} class={rIdx === 0 ? 'nraft-slide-table__head-row' : undefined}>
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} class="nraft-slide-table__cell">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    if (b.type === 'kanban' && Array.isArray(b.meta?.kanbanColumns)) {
      const colCount = Math.max(1, Math.min(4, b.meta.kanbanColumns.length));
      return (
        <div
          key={b.id || i}
          class="nraft-slide-kanban"
          style={{ '--slides-kanban-cols': String(colCount) } as any}
        >
          {b.meta.kanbanColumns.map((col) => (
            <div key={col.id} class="nraft-slide-kanban-col">
              <div class="nraft-slide-kanban-col__title">{col.title}</div>
              {(col.cards || []).map((c) => (
                <div key={c.id} class="nraft-slide-kanban-card">
                  {c.title}
                </div>
              ))}
            </div>
          ))}
        </div>
      );
    }
    return (
      <p key={b.id || i} class="nraft-slide-paragraph">
        {cleanText}
      </p>
    );
  };

  return (
    <div
      class={`nraft-slides-modal-overlay nraft-slides-modal-overlay--${theme}`}
      data-testid="slides-presentation-modal"
    >
      {/* 頂部簡報控制列 */}
      <div class="nraft-slides-header">
        <div class="nraft-slides-header__left">
          <span class="nraft-slides-header__icon">
            <PresentationIcon size={19} />
          </span>
          <strong class="nraft-slides-header__title">{document.title || '未命名簡報'}</strong>
          <span class="nraft-slides-header__badge">網頁投影片簡報模式</span>
        </div>

        <div class="nraft-slides-header__actions">
          <button
            type="button"
            class="nraft-slides-ctrl-btn"
            data-testid="slides-split-toggle-btn"
            onClick={() => {
              const nextSplit = splitBy === 'heading' ? 'divider' : 'heading';
              setSplitBy(nextSplit);
              updatePluginConfig('presentation-slides-mode', { splitBy: nextSplit });
            }}
          >
            切頁：{splitBy === 'heading' ? '依 H1/H2 標題' : '依分隔線'}
          </button>

          <button
            type="button"
            class="nraft-slides-ctrl-btn"
            data-testid="slides-theme-toggle-btn"
            onClick={() => {
              const nextTheme = isDark ? 'light' : 'dark';
              setTheme(nextTheme);
              updatePluginConfig('presentation-slides-mode', { slideTheme: nextTheme });
            }}
          >
            {isDark ? (
              <>
                <SunIcon size={14} />
                <span>淺色主題</span>
              </>
            ) : (
              <>
                <MoonIcon size={14} />
                <span>深色劇院</span>
              </>
            )}
          </button>

          <button
            type="button"
            class="nraft-slides-close-btn"
            data-testid="slides-close-btn"
            onClick={onClose}
          >
            結束簡報 (Esc)
          </button>
        </div>
      </div>

      {/* 中央投影片舞台區 */}
      <div class="nraft-slides-stage-wrap">
        <div
          class={`nraft-slide-stage-card ${isCoverSlide ? 'nraft-slide-stage-card--cover' : ''}`}
          data-testid="slides-active-stage"
        >
          <div class="nraft-slide-stage-kicker">
            SLIDE {currentIdx + 1} OF {slides.length}
          </div>

          <h1
            class="nraft-slide-stage-title"
            data-testid="slide-current-title"
          >
            {activeSlide?.title}
          </h1>

          <div class="nraft-slide-stage-body">
            {activeSlide?.blocks.map((blk, i) => renderSlideBlock(blk, i))}
          </div>
        </div>
      </div>

      {/* 底部翻頁導覽與進度條 */}
      <div class="nraft-slides-footer">
        <button
          type="button"
          class="nraft-slides-nav-btn"
          data-testid="slides-prev-btn"
          disabled={currentIdx <= 0}
          onClick={() => setCurrentIdx((i) => Math.max(0, i - 1))}
        >
          <ChevronLeftIcon size={14} />
          <span>上一頁</span>
        </button>

        <div class="nraft-slides-progress">
          <span class="nraft-slides-page-indicator" data-testid="slides-page-indicator">
            {currentIdx + 1} / {slides.length}
          </span>
          <div class="nraft-slides-dots">
            {slides.map((s, idx) => (
              <button
                key={s.index}
                type="button"
                class={`nraft-slides-dot ${idx === currentIdx ? 'nraft-slides-dot--active' : ''}`}
                aria-label={`跳至第 ${idx + 1} 頁`}
                onClick={() => setCurrentIdx(idx)}
              />
            ))}
          </div>
        </div>

        <button
          type="button"
          class="nraft-slides-nav-btn nraft-slides-nav-btn--next"
          data-testid="slides-next-btn"
          disabled={currentIdx >= slides.length - 1}
          onClick={() => setCurrentIdx((i) => Math.min(slides.length - 1, i + 1))}
        >
          <span>下一頁</span>
          <ChevronRightIcon size={14} />
        </button>
      </div>
    </div>
  );
}
