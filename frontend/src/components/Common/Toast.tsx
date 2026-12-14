import { h } from 'preact';
import { useEffect, useState, useRef } from 'preact/hooks';
import { isSafeInlineUrl } from '../../utils/inlineMarkdown';
import { AlertTriangleIcon, CheckCircleIcon, CloseIcon } from './LineIcons';

const ERROR_KEYWORDS = ['失敗', '錯誤', '異常', '無效', '無法', '警告', '請先', '尚未', '權限不足', '過期', '超限'];

interface ToastProps {
  message: { text: string; url?: string } | null;
  onClose: () => void;
  autoFadeDelayMs?: number; // 默認 500ms
}

export function Toast({ message, onClose, autoFadeDelayMs = 500 }: ToastProps) {
  const [isFading, setIsFading] = useState(false);
  const fadeTimerRef = useRef<any>(null);
  const removeTimerRef = useRef<any>(null);

  useEffect(() => {
    if (!message) {
      setIsFading(false);
      return;
    }

    setIsFading(false);
    if (fadeTimerRef.current) clearTimeout(fadeTimerRef.current);
    if (removeTimerRef.current) clearTimeout(removeTimerRef.current);

    // 默認 500 毫秒後啟動淡出效果 (問題 3)
    fadeTimerRef.current = setTimeout(() => {
      setIsFading(true);
      // 淡出動畫 500ms 後徹底關閉
      removeTimerRef.current = setTimeout(() => {
        onClose();
      }, 500);
    }, autoFadeDelayMs);

    return () => {
      if (fadeTimerRef.current) clearTimeout(fadeTimerRef.current);
      if (removeTimerRef.current) clearTimeout(removeTimerRef.current);
    };
  }, [message]);

  if (!message) return null;

  const isWarn = ERROR_KEYWORDS.some((kw) => message.text.includes(kw));

  return (
    <div
      class={`nraft-toast ${isWarn ? 'nraft-toast--warn' : ''} ${isFading ? 'nraft-toast--fading' : ''}`}
      role={isWarn ? 'alert' : 'status'}
      aria-live={isWarn ? 'assertive' : 'polite'}
      aria-atomic="true"
      onMouseEnter={() => {
        // 使用者懸停時暫停淡出
        if (fadeTimerRef.current) clearTimeout(fadeTimerRef.current);
        if (removeTimerRef.current) clearTimeout(removeTimerRef.current);
        setIsFading(false);
      }}
      onMouseLeave={() => {
        // 滑鼠離開後 500ms 繼續淡出
        fadeTimerRef.current = setTimeout(() => {
          setIsFading(true);
          removeTimerRef.current = setTimeout(() => onClose(), 500);
        }, 500);
      }}
    >
      <div
        class={`nraft-toast__icon${isWarn ? ' nraft-toast__icon--warn' : ''}`}
      >
        {isWarn ? (
          <AlertTriangleIcon size={16} />
        ) : (
          <CheckCircleIcon size={16} />
        )}
      </div>
      <div class="nraft-toast__content">
        <div class="nraft-toast__title">{message.text}</div>
        {message.url && isSafeInlineUrl(message.url) && (
          <a
            href={message.url}
            target="_blank"
            rel="noopener noreferrer"
            class="nraft-toast__url"
            title={message.url}
          >
            {message.url}
          </a>
        )}
      </div>
      {/* 手動點擊關閉按鈕 */}
      <button
        type="button"
        class="nraft-toast__close"
        title="關閉提示"
        aria-label="關閉提示"
        onClick={(e) => {
          e.stopPropagation();
          if (fadeTimerRef.current) clearTimeout(fadeTimerRef.current);
          if (removeTimerRef.current) clearTimeout(removeTimerRef.current);
          onClose();
        }}
      >
        <CloseIcon size={14} />
      </button>
    </div>
  );
}
