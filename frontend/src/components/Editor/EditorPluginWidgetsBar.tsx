import { h } from 'preact';
import { useState, useEffect, useMemo } from 'preact/hooks';
import { Block } from '../../types';
import { getPluginConfig, isPluginActive } from '../../state/plugins';
import { toastMessage } from '../../state/ui';
import { playUISound } from '../../utils/soundHaptics';
import { BarChartIcon, TimerIcon, CoffeeIcon, PresentationIcon, RefreshIcon } from '../Common/LineIcons';
import { resolveTableGrid } from '../../utils/docExport';

interface EditorPluginWidgetsBarProps {
  title: string;
  blocks: Block[];
  onOpenSlides?: () => void;
}

function countDocumentWordsAndChars(title: string, blocks: Block[]): {
  wordCount: number;
  charCount: number;
  blockCount: number;
} {
  const segments: string[] = [];
  if (title && title !== '未命名筆記' && title !== '未命名頁面') {
    segments.push(title);
  }
  for (const b of blocks) {
    if (b.content) segments.push(b.content);
    if (b.meta?.cardTitle && b.meta.cardTitle !== b.content) {
      segments.push(b.meta.cardTitle);
    }
    if (b.type === 'table' || Array.isArray(b.meta?.tableData) || Array.isArray(b.meta?.tableHeaders) || Array.isArray(b.meta?.tableRows)) {
      const grid = resolveTableGrid(b);
      if (grid.headers.length > 0) segments.push(grid.headers.join(' '));
      for (const row of grid.rows) {
        if (row.length > 0) segments.push(row.join(' '));
      }
    }
    if (Array.isArray(b.meta?.kanbanColumns)) {
      for (const col of b.meta.kanbanColumns) {
        if (col?.title) segments.push(col.title);
        if (Array.isArray(col?.cards)) {
          for (const c of col.cards) {
            if (c?.title) segments.push(c.title);
          }
        }
      }
    }
  }

  const rawText = segments
    .join('\n')
    .replace(/@\{cmt:[a-zA-Z0-9_-]+\|([^}]+)\}/g, '$1')
    .replace(/\[u\]([\s\S]*?)\[\/u\]/g, '$1')
    .replace(/==(?:\[hl:[a-z-]+\])?([\s\S]+?)==/g, '$1')
    .replace(/\[c:#[0-9a-fA-F]{3,6}\]([\s\S]*?)\[\/c\]/g, '$1')
    .replace(/@\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`~>#-]/g, ' ');

  const charCount = rawText.replace(/\s+/g, '').length;
  const cjkMatches = rawText.match(/[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjkText = rawText.replace(/[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/g, ' ');
  const latinWords = nonCjkText
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0);

  return {
    wordCount: cjkCount + latinWords.length,
    charCount,
    blockCount: blocks.length,
  };
}

export function EditorPluginWidgetsBar({
  title,
  blocks,
  onOpenSlides,
}: EditorPluginWidgetsBarProps) {
  const showWordCount = isPluginActive('word-count-reading-time');
  const showPomodoro = isPluginActive('focus-pomodoro');
  const showSlidesBtn = isPluginActive('presentation-slides-mode');

  const wordCfg = getPluginConfig('word-count-reading-time');
  const pomoCfg = getPluginConfig('focus-pomodoro');

  const focusMinutes = Math.max(1, Number(pomoCfg.focusMinutes) || 25);
  const breakMinutes = Math.max(1, Number(pomoCfg.breakMinutes) || 5);

  const [pomoMode, setPomoMode] = useState<'focus' | 'break'>('focus');
  const [pomoRunning, setPomoRunning] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(focusMinutes * 60);

  // 當設定中的分鐘數改變且計時器未執行時，同步更新剩餘秒數
  useEffect(() => {
    if (!pomoRunning) {
      setSecondsLeft((pomoMode === 'focus' ? focusMinutes : breakMinutes) * 60);
    }
  }, [focusMinutes, breakMinutes, pomoMode]);

  useEffect(() => {
    if (!showPomodoro || !pomoRunning) return;
    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          playUISound('complete');
          const nextMode = pomoMode === 'focus' ? 'break' : 'focus';
          setPomoMode(nextMode);
          setPomoRunning(false);
          toastMessage.value = {
            text:
              nextMode === 'break'
                ? '專注時段完成！休息一下吧'
                : '休息結束！準備開始新的專注時段',
          };
          return (nextMode === 'focus' ? focusMinutes : breakMinutes) * 60;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [showPomodoro, pomoRunning, pomoMode, focusMinutes, breakMinutes]);

  const stats = useMemo(
    () => (showWordCount ? countDocumentWordsAndChars(title, blocks) : { wordCount: 0, charCount: 0, blockCount: 0 }),
    [showWordCount, title, blocks]
  );

  if (!showWordCount && !showPomodoro && !showSlidesBtn) {
    return null;
  }

  const wpm = Math.max(50, Number(wordCfg.wpm) || 300);
  const showBlocks = wordCfg.showBlocks !== false;
  const readingMinutes = Math.max(1, Math.ceil(stats.wordCount / wpm));

  const mm = String(Math.floor(secondsLeft / 60)).padStart(2, '0');
  const ss = String(secondsLeft % 60).padStart(2, '0');

  return (
    <div
      class="nraft-editor-plugin-widgets-bar"
      data-testid="editor-plugin-widgets-bar"
    >
      {showWordCount && (
        <div
          class="nraft-plugin-widget-pill nraft-plugin-widget-pill--stats"
          data-testid="plugin-widget-word-count"
        >
          <span class="nraft-plugin-widget-pill__group">
            <BarChartIcon size={14} />
            <span>{stats.wordCount} 字</span>
          </span>
          <span class="nraft-plugin-widget-pill__sep" aria-hidden="true">·</span>
          <span>{stats.charCount} 字元</span>
          {showBlocks && (
            <span class="nraft-plugin-widget-pill__group">
              <span class="nraft-plugin-widget-pill__sep" aria-hidden="true">·</span>
              <span>{stats.blockCount} 區塊</span>
            </span>
          )}
          <span class="nraft-plugin-widget-pill__sep" aria-hidden="true">·</span>
          <span>約 {readingMinutes} 分鐘閱讀</span>
        </div>
      )}

      {showPomodoro && (
        <div
          class={`nraft-plugin-widget-pill nraft-plugin-widget-pill--pomodoro ${pomoMode === 'focus' ? 'nraft-plugin-widget-pill--focus' : 'nraft-plugin-widget-pill--break'}`}
          data-testid="plugin-widget-pomodoro"
        >
          <button
            type="button"
            class="nraft-pomo-mode-btn"
            onClick={() => {
              const nextMode = pomoMode === 'focus' ? 'break' : 'focus';
              setPomoRunning(false);
              setPomoMode(nextMode);
              setSecondsLeft((nextMode === 'focus' ? focusMinutes : breakMinutes) * 60);
            }}
            title="點擊切換專注 / 休息模式"
          >
            <span class="nraft-plugin-widget-pill__group">
              {pomoMode === 'focus' ? (
                <>
                  <TimerIcon size={13} />
                  <span>專注</span>
                </>
              ) : (
                <>
                  <CoffeeIcon size={13} />
                  <span>休息</span>
                </>
              )}
            </span>
          </button>
          <span
            class="nraft-pomo-timer"
            data-testid="pomodoro-timer-display"
          >
            {mm}:{ss}
          </span>
          <button
            type="button"
            class="nraft-pomo-toggle-btn"
            data-testid="pomodoro-toggle-btn"
            onClick={() => {
              playUISound('click');
              setPomoRunning((r) => !r);
            }}
          >
            {pomoRunning ? '暫停' : '開始'}
          </button>
          <button
            type="button"
            class="nraft-pomo-reset-btn"
            data-testid="pomodoro-reset-btn"
            onClick={() => {
              setPomoRunning(false);
              setSecondsLeft((pomoMode === 'focus' ? focusMinutes : breakMinutes) * 60);
            }}
            title="重置計時器"
            aria-label="重置計時器"
          >
            <RefreshIcon size={12} />
          </button>
        </div>
      )}

      {showSlidesBtn && onOpenSlides && (
        <button
          type="button"
          class="nraft-plugin-widget-pill nraft-plugin-widget-pill--slides"
          data-testid="plugin-widget-slides-btn"
          onClick={() => {
            playUISound('click');
            onOpenSlides();
          }}
        >
          <span class="nraft-plugin-widget-pill__group">
            <PresentationIcon size={14} />
            <span>簡報預覽</span>
          </span>
        </button>
      )}
    </div>
  );
}
