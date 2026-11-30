import { h } from 'preact';
import { useState, useEffect, useMemo } from 'preact/hooks';
import { Block, Document } from '../../types';
import { getPluginConfig, updatePluginConfig } from '../../state/plugins';
import { PresentationIcon, SunIcon, MoonIcon } from '../Common/LineIcons';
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
  if (!document) return null;

  const cfg = getPluginConfig('presentation-slides-mode');
  const [splitBy, setSplitBy] = useState<'heading' | 'divider'>(
    cfg.splitBy === 'divider' ? 'divider' : 'heading'
  );
  const [theme, setTheme] = useState<'dark' | 'light'>(
    cfg.slideTheme === 'light' ? 'light' : 'dark'
  );
  const [currentIdx, setCurrentIdx] = useState(0);

  const slides = useMemo(
    () => splitDocumentIntoSlides(document, splitBy),
    [document, splitBy]
  );

  useEffect(() => {
    setCurrentIdx(0);
  }, [document.id, splitBy]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') {
        e.preventDefault();
        setCurrentIdx((prev) => Math.min(slides.length - 1, prev + 1));
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        setCurrentIdx((prev) => Math.max(0, prev - 1));
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [slides.length, onClose]);

  const activeSlide = slides[Math.min(currentIdx, slides.length - 1)] || slides[0];
  const isDark = theme === 'dark';

  const renderSlideBlock = (b: Block, i: number) => {
    const cleanText = (b.content || '').replace(/@\[([^\]]+)\]\([^)]+\)/g, '$1');
    if (b.type === 'heading') {
      return (
        <h3
          key={b.id || i}
          style={{
            fontSize: '1.45rem',
            fontWeight: 700,
            margin: '18px 0 10px',
            color: isDark ? '#f8fafc' : '#0f172a',
          }}
        >
          {cleanText}
        </h3>
      );
    }
    if (b.type === 'list') {
      return (
        <div
          key={b.id || i}
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: '12px',
            fontSize: '1.22rem',
            lineHeight: 1.65,
            margin: '8px 0',
          }}
        >
          <span style={{ color: '#10b981', fontWeight: 700 }}>•</span>
          <span>{cleanText}</span>
        </div>
      );
    }
    if (b.type === 'todo') {
      const checked = Boolean(b.meta?.checked);
      return (
        <div
          key={b.id || i}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            fontSize: '1.2rem',
            lineHeight: 1.6,
            margin: '8px 0',
            opacity: checked ? 0.65 : 1,
            textDecoration: checked ? 'line-through' : 'none',
          }}
        >
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '22px',
              height: '22px',
              borderRadius: '6px',
              background: checked ? '#10b981' : 'transparent',
              border: checked ? '2px solid #10b981' : '2px solid #64748b',
              color: '#fff',
              fontSize: '0.85rem',
              fontWeight: 700,
            }}
          >
            {checked ? '✓' : ''}
          </span>
          <span>{cleanText}</span>
        </div>
      );
    }
    if (b.type === 'callout' || b.type === 'quote') {
      return (
        <div
          key={b.id || i}
          style={{
            padding: '16px 20px',
            borderRadius: '14px',
            margin: '14px 0',
            background: isDark ? 'rgba(16, 185, 129, 0.14)' : 'rgba(16, 185, 129, 0.1)',
            borderLeft: '4px solid #10b981',
            fontSize: '1.18rem',
            lineHeight: 1.65,
          }}
        >
          {b.meta?.icon ? <span style={{ marginRight: '10px' }}>{b.meta.icon}</span> : null}
          <span>{cleanText}</span>
        </div>
      );
    }
    if (b.type === 'code' || b.type === 'mermaid') {
      return (
        <pre
          key={b.id || i}
          style={{
            padding: '16px 18px',
            borderRadius: '12px',
            background: isDark ? '#090d16' : '#f1f5f9',
            color: isDark ? '#e2e8f0' : '#1e293b',
            fontSize: '0.95rem',
            lineHeight: 1.55,
            overflowX: 'auto',
            margin: '12px 0',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          }}
        >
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
        <div key={b.id || i} style={{ overflowX: 'auto', margin: '14px 0' }}>
          <table
            style={{
              width: '100%',
              borderCollapse: 'collapse',
              fontSize: '1rem',
            }}
          >
            <tbody>
              {rows.map((row, rIdx) => (
                <tr
                  key={rIdx}
                  style={{
                    background:
                      rIdx === 0
                        ? isDark
                          ? 'rgba(255,255,255,0.08)'
                          : 'rgba(15,23,42,0.06)'
                        : 'transparent',
                    fontWeight: rIdx === 0 ? 700 : 400,
                  }}
                >
                  {row.map((cell, cIdx) => (
                    <td
                      key={cIdx}
                      style={{
                        padding: '10px 14px',
                        border: isDark
                          ? '1px solid rgba(255,255,255,0.14)'
                          : '1px solid rgba(15,23,42,0.14)',
                      }}
                    >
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
      return (
        <div
          key={b.id || i}
          style={{
            display: 'grid',
            gridTemplateColumns: `repeat(${Math.min(4, b.meta.kanbanColumns.length)}, 1fr)`,
            gap: '12px',
            margin: '14px 0',
          }}
        >
          {b.meta.kanbanColumns.map((col) => (
            <div
              key={col.id}
              style={{
                padding: '12px',
                borderRadius: '10px',
                background: isDark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.05)',
              }}
            >
              <div style={{ fontWeight: 700, fontSize: '0.95rem', marginBottom: '8px' }}>
                {col.title}
              </div>
              {(col.cards || []).map((c) => (
                <div
                  key={c.id}
                  style={{
                    padding: '8px 10px',
                    borderRadius: '8px',
                    marginBottom: '6px',
                    fontSize: '0.88rem',
                    background: isDark ? 'rgba(255,255,255,0.08)' : '#ffffff',
                  }}
                >
                  {c.title}
                </div>
              ))}
            </div>
          ))}
        </div>
      );
    }
    return (
      <p
        key={b.id || i}
        style={{
          fontSize: '1.24rem',
          lineHeight: 1.72,
          margin: '10px 0',
          color: isDark ? '#cbd5e1' : '#334155',
        }}
      >
        {cleanText}
      </p>
    );
  };

  return (
    <div
      class="nraft-slides-modal-overlay"
      data-testid="slides-presentation-modal"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10000,
        display: 'flex',
        flexDirection: 'column',
        background: isDark
          ? 'radial-gradient(circle at top, #1e293b 0%, #090d16 100%)'
          : 'linear-gradient(180deg, #f8fafc 0%, #e2e8f0 100%)',
        color: isDark ? '#f8fafc' : '#0f172a',
      }}
    >
      {/* 頂部簡報控制列 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '14px 24px',
          borderBottom: isDark
            ? '1px solid rgba(255,255,255,0.1)'
            : '1px solid rgba(15,23,42,0.1)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center' }}>
            <PresentationIcon size={19} />
          </span>
          <strong style={{ fontSize: '0.95rem' }}>{document.title || '未命名簡報'}</strong>
          <span
            style={{
              fontSize: '0.75rem',
              padding: '2px 8px',
              borderRadius: '999px',
              background: 'rgba(16, 185, 129, 0.18)',
              color: '#10b981',
              fontWeight: 600,
            }}
          >
            網頁投影片簡報模式
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <button
            type="button"
            data-testid="slides-split-toggle-btn"
            onClick={() => {
              const nextSplit = splitBy === 'heading' ? 'divider' : 'heading';
              setSplitBy(nextSplit);
              updatePluginConfig('presentation-slides-mode', { splitBy: nextSplit });
            }}
            style={{
              padding: '6px 12px',
              borderRadius: '8px',
              border: isDark ? '1px solid rgba(255,255,255,0.2)' : '1px solid rgba(15,23,42,0.2)',
              background: 'transparent',
              color: 'inherit',
              fontSize: '0.8rem',
              cursor: 'pointer',
            }}
          >
            切頁：{splitBy === 'heading' ? '依 H1/H2 標題' : '依分隔線'}
          </button>

          <button
            type="button"
            data-testid="slides-theme-toggle-btn"
            onClick={() => {
              const nextTheme = isDark ? 'light' : 'dark';
              setTheme(nextTheme);
              updatePluginConfig('presentation-slides-mode', { slideTheme: nextTheme });
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '6px 12px',
              borderRadius: '8px',
              border: isDark ? '1px solid rgba(255,255,255,0.2)' : '1px solid rgba(15,23,42,0.2)',
              background: 'transparent',
              color: 'inherit',
              fontSize: '0.8rem',
              cursor: 'pointer',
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
            data-testid="slides-close-btn"
            onClick={onClose}
            style={{
              padding: '6px 14px',
              borderRadius: '8px',
              border: 'none',
              background: '#ef4444',
              color: '#ffffff',
              fontSize: '0.82rem',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            結束簡報 (Esc)
          </button>
        </div>
      </div>

      {/* 中央投影片舞台區 */}
      <div
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '28px 40px',
          overflowY: 'auto',
        }}
      >
        <div
          class="nraft-slide-stage-card"
          data-testid="slides-active-stage"
          style={{
            width: '100%',
            maxWidth: '960px',
            minHeight: '500px',
            padding: '48px 56px',
            borderRadius: '24px',
            background: isDark ? 'rgba(15, 23, 42, 0.82)' : '#ffffff',
            border: isDark
              ? '1px solid rgba(255, 255, 255, 0.12)'
              : '1px solid rgba(15, 23, 42, 0.1)',
            boxShadow: isDark
              ? '0 25px 60px rgba(0, 0, 0, 0.55)'
              : '0 20px 50px rgba(15, 23, 42, 0.12)',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: activeSlide?.blocks.length === 0 ? 'center' : 'flex-start',
          }}
        >
          <div
            style={{
              fontSize: '0.82rem',
              fontWeight: 600,
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
              color: '#10b981',
              marginBottom: '12px',
            }}
          >
            SLIDE {currentIdx + 1} OF {slides.length}
          </div>

          <h1
            data-testid="slide-current-title"
            style={{
              fontSize: activeSlide?.blocks.length === 0 ? '3rem' : '2.25rem',
              fontWeight: 800,
              lineHeight: 1.25,
              margin: '0 0 24px 0',
              color: isDark ? '#ffffff' : '#0f172a',
            }}
          >
            {activeSlide?.title}
          </h1>

          <div class="nraft-slide-stage-body">
            {activeSlide?.blocks.map((blk, i) => renderSlideBlock(blk, i))}
          </div>
        </div>
      </div>

      {/* 底部翻頁導覽與進度條 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '14px 28px',
          borderTop: isDark
            ? '1px solid rgba(255,255,255,0.1)'
            : '1px solid rgba(15,23,42,0.1)',
        }}
      >
        <button
          type="button"
          data-testid="slides-prev-btn"
          disabled={currentIdx <= 0}
          onClick={() => setCurrentIdx((i) => Math.max(0, i - 1))}
          style={{
            padding: '8px 18px',
            borderRadius: '10px',
            border: isDark ? '1px solid rgba(255,255,255,0.2)' : '1px solid rgba(15,23,42,0.2)',
            background: 'transparent',
            color: 'inherit',
            cursor: currentIdx <= 0 ? 'not-allowed' : 'pointer',
            opacity: currentIdx <= 0 ? 0.4 : 1,
            fontWeight: 600,
          }}
        >
          ← 上一頁
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <span
            data-testid="slides-page-indicator"
            style={{ fontSize: '0.9rem', fontWeight: 700 }}
          >
            {currentIdx + 1} / {slides.length}
          </span>
          <div style={{ display: 'flex', gap: '6px' }}>
            {slides.map((s, idx) => (
              <button
                key={s.index}
                type="button"
                aria-label={`跳至第 ${idx + 1} 頁`}
                onClick={() => setCurrentIdx(idx)}
                style={{
                  width: idx === currentIdx ? '22px' : '8px',
                  height: '8px',
                  borderRadius: '999px',
                  border: 'none',
                  background:
                    idx === currentIdx
                      ? '#10b981'
                      : isDark
                      ? 'rgba(255,255,255,0.25)'
                      : 'rgba(15,23,42,0.25)',
                  cursor: 'pointer',
                  transition: 'all 0.2s ease',
                  padding: 0,
                }}
              />
            ))}
          </div>
        </div>

        <button
          type="button"
          data-testid="slides-next-btn"
          disabled={currentIdx >= slides.length - 1}
          onClick={() => setCurrentIdx((i) => Math.min(slides.length - 1, i + 1))}
          style={{
            padding: '8px 18px',
            borderRadius: '10px',
            border: 'none',
            background: '#10b981',
            color: '#ffffff',
            cursor: currentIdx >= slides.length - 1 ? 'not-allowed' : 'pointer',
            opacity: currentIdx >= slides.length - 1 ? 0.4 : 1,
            fontWeight: 600,
          }}
        >
          下一頁 →
        </button>
      </div>
    </div>
  );
}
