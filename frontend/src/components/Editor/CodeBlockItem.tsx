import { h } from 'preact';
import { useState, useRef, useEffect, useMemo } from 'preact/hooks';
import { Block } from '../../types';
import { escapeHtml } from '../../utils/inlineMarkdown';
import { playUISound } from '../../utils/soundHaptics';

interface CodeBlockItemProps {
  block: Block;
  index: number;
  readOnly?: boolean;
  onUpdate: (index: number, content: string, meta?: any) => void;
  onKeyDown?: (e: KeyboardEvent) => void;
  onDeleteBlock?: (index: number) => void;
  onSelectAll?: () => void;
}

const SUPPORTED_LANGUAGES = [
  { id: 'auto', label: '自動偵測 (Auto)' },
  { id: 'typescript', label: 'TypeScript' },
  { id: 'javascript', label: 'JavaScript' },
  { id: 'python', label: 'Python' },
  { id: 'go', label: 'Go' },
  { id: 'rust', label: 'Rust' },
  { id: 'html', label: 'HTML / XML' },
  { id: 'css', label: 'CSS / SCSS' },
  { id: 'json', label: 'JSON' },
  { id: 'sql', label: 'SQL' },
  { id: 'bash', label: 'Bash / Shell' },
  { id: 'markdown', label: 'Markdown' },
  { id: 'csharp', label: 'C# / .NET' },
  { id: 'cpp', label: 'C / C++' },
];

// 簡易智慧語言自動識別
function detectLanguage(code: string): string {
  if (!code || code.trim().length === 0) return 'typescript';
  const c = code.trim();

  if (/^<(!DOCTYPE|html|div|span|p|head|body|svg)/i.test(c) || /<\/[a-z]+>/i.test(c)) {
    return 'html';
  }
  if (/^(\{|\[)\s*["\w]/.test(c) && (c.endsWith('}') || c.endsWith(']'))) {
    try {
      JSON.parse(c);
      return 'json';
    } catch {
      // not valid json, continue
    }
  }
  if (/\b(def|import\s+\w+|from\s+\w+\s+import|elif|class\s+\w+:)\b/.test(c)) {
    return 'python';
  }
  if (/\b(func\s+\w+\(|package\s+\w+|fmt\.Print)/.test(c)) {
    return 'go';
  }
  if (/\b(fn\s+\w+\(|let\s+mut|impl\s+\w+|pub\s+fn)\b/.test(c)) {
    return 'rust';
  }
  if (/\b(SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|WHERE|JOIN)\b/i.test(c)) {
    return 'sql';
  }
  if (/^#!(\/bin\/bash|\/usr\/bin\/env bash)|(\b(echo|chmod|grep|mkdir|cd|npm run|git )\b)/m.test(c)) {
    return 'bash';
  }
  if (/(\.[\w-]+\s*\{|@media|@keyframes|\b(margin|padding|display|color|background):)/.test(c)) {
    return 'css';
  }
  if (/\b(interface|type\s+\w+\s*=|as\s+\w+|:\s*(string|number|boolean|any))\b/.test(c)) {
    return 'typescript';
  }
  return 'javascript';
}

const KEYWORD_SETS: Record<string, Set<string>> = {
  sql: new Set([
    'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'UPDATE', 'DELETE', 'JOIN',
    'LEFT', 'RIGHT', 'INNER', 'HAVING', 'LIMIT', 'AND', 'OR', 'NOT', 'AS',
    'CREATE', 'TABLE', 'DROP', 'ALTER',
  ]),
  python: new Set([
    'def', 'class', 'if', 'elif', 'else', 'for', 'while', 'try', 'except',
    'finally', 'import', 'from', 'as', 'return', 'yield', 'break', 'continue',
    'pass', 'lambda', 'with', 'async', 'await', 'True', 'False', 'None',
    'self', 'in', 'is', 'not', 'and', 'or',
  ]),
  go: new Set([
    'func', 'package', 'import', 'var', 'const', 'type', 'struct', 'interface',
    'return', 'if', 'else', 'for', 'range', 'switch', 'case', 'select', 'go',
    'chan', 'defer', 'make', 'new', 'nil', 'true', 'false',
  ]),
  rust: new Set([
    'fn', 'let', 'mut', 'struct', 'enum', 'impl', 'trait', 'pub', 'use', 'mod',
    'match', 'if', 'else', 'for', 'while', 'loop', 'return', 'break', 'continue',
    'async', 'await', 'self', 'Self', 'true', 'false',
  ]),
  generic: new Set([
    'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while',
    'do', 'switch', 'case', 'break', 'continue', 'new', 'class', 'extends',
    'super', 'this', 'import', 'export', 'from', 'default', 'try', 'catch',
    'finally', 'throw', 'async', 'await', 'typeof', 'instanceof', 'void',
    'null', 'undefined', 'true', 'false', 'interface', 'type', 'enum',
    'implements', 'public', 'private', 'protected',
  ]),
};

// Single-pass 語法高亮 Tokenizer：單次掃描原始碼並逐段安全轉義，杜絕多重正則拆毀已生成的 <span class="...">
export function highlightCode(code: string, lang: string): string {
  if (!code) return '';

  const isPython = lang === 'python';
  const isBash = lang === 'bash';
  const isHtml = lang === 'html';
  const isSql = lang === 'sql';

  const commentPattern =
    isPython || isBash
      ? '#[^\\n]*'
      : isHtml
        ? '<!--[\\s\\S]*?-->'
        : isSql
          ? '--[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/'
          : '\\/\\*[\\s\\S]*?\\*\\/|\\/\\/[^\\n]*';

  const stringPattern = '"(?:\\\\[\\s\\S]|[^"\\\\])*"|\'(?:\\\\[\\s\\S]|[^\'\\\\])*\'|`(?:\\\\[\\s\\S]|[^`\\\\])*`';
  const numberPattern = '\\b\\d+(?:\\.\\d+)?\\b';
  const sqlMultiWordPattern = isSql ? '|\\b(?:GROUP\\s+BY|ORDER\\s+BY|PRIMARY\\s+KEY)\\b' : '';
  const identPattern = '\\b[a-zA-Z_$][a-zA-Z0-9_$]*\\b';

  const tokenRegex = new RegExp(
    `(${commentPattern})|(${stringPattern})|(${numberPattern})|(${identPattern}${sqlMultiWordPattern})`,
    isSql ? 'gi' : 'g'
  );

  const keywordSet = isSql
    ? KEYWORD_SETS.sql
    : isPython
      ? KEYWORD_SETS.python
      : lang === 'go'
        ? KEYWORD_SETS.go
        : lang === 'rust'
          ? KEYWORD_SETS.rust
          : isHtml
            ? null
            : KEYWORD_SETS.generic;

  let out = '';
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(code)) !== null) {
    if (match.index > lastIndex) {
      out += escapeHtml(code.slice(lastIndex, match.index));
    }
    const [full, commentTok, stringTok, numberTok, identTok] = match;
    const escapedTok = escapeHtml(full);

    if (commentTok !== undefined) {
      out += `<span class="tok-comment">${escapedTok}</span>`;
    } else if (stringTok !== undefined) {
      out += `<span class="tok-string">${escapedTok}</span>`;
    } else if (numberTok !== undefined) {
      out += `<span class="tok-number">${escapedTok}</span>`;
    } else if (identTok !== undefined) {
      const normalizedIdent = isSql ? identTok.replace(/\s+/g, ' ').toUpperCase() : identTok;
      const isMultiSqlKw =
        isSql && (normalizedIdent === 'GROUP BY' || normalizedIdent === 'ORDER BY' || normalizedIdent === 'PRIMARY KEY');
      if (isMultiSqlKw || (keywordSet && keywordSet.has(normalizedIdent))) {
        out += `<span class="tok-keyword">${escapedTok}</span>`;
      } else if (!isHtml && /^\s*\(/.test(code.slice(match.index + full.length))) {
        out += `<span class="tok-function">${escapedTok}</span>`;
      } else {
        out += escapedTok;
      }
    } else {
      out += escapedTok;
    }

    lastIndex = match.index + full.length;
  }

  if (lastIndex < code.length) {
    out += escapeHtml(code.slice(lastIndex));
  }

  return out;
}

export function CodeBlockItem({
  block,
  index,
  readOnly = false,
  onUpdate,
  onKeyDown,
  onDeleteBlock,
  onSelectAll,
}: CodeBlockItemProps) {
  const [selectedLang, setSelectedLang] = useState<string>(block.meta?.language || 'auto');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setSelectedLang(block.meta?.language || 'auto');
  }, [block.meta?.language]);
  const [isEditing, setIsEditing] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastCmdATimeRef = useRef<number>(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tabTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (tabTimerRef.current) clearTimeout(tabTimerRef.current);
      if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
    };
  }, []);

  const effectiveLang = useMemo(() => {
    if (selectedLang !== 'auto') return selectedLang;
    return detectLanguage(block.content || '');
  }, [selectedLang, block.content]);

  // 複製代碼至剪貼簿
  const handleCopyCode = async (e: MouseEvent) => {
    e.stopPropagation();
    playUISound('click');
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    try {
      await navigator.clipboard.writeText(block.content || '');
      setCopied(true);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 2000);
    } catch {
      setCopied(true);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1500);
    }
  };

  const handleLangChange = (e: Event) => {
    e.stopPropagation();
    const newLang = (e.target as HTMLSelectElement).value;
    setSelectedLang(newLang);
    onUpdate(index, block.content, { ...block.meta, language: newLang });
    playUISound('click');
  };

  const highlightedHtml = useMemo(() => {
    return highlightCode(block.content || '', effectiveLang);
  }, [block.content, effectiveLang]);

  // 處理鍵盤操作與雙階 Command + A 全選機制
  const handleTextareaKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const target = textareaRef.current;
      if (!target) return;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const val = target.value;
      const nextVal = val.substring(0, start) + '  ' + val.substring(end);
      onUpdate(index, nextVal, { ...block.meta, language: selectedLang });
      if (tabTimerRef.current) clearTimeout(tabTimerRef.current);
      tabTimerRef.current = setTimeout(() => {
        tabTimerRef.current = null;
        target.selectionStart = target.selectionEnd = start + 2;
      }, 0);
      return;
    }

    // 雙階快捷鍵 Command + A (Ctrl + A) 全選機制
    if ((e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A')) {
      const target = textareaRef.current;
      if (target) {
        const now = Date.now();
        const isAllSelected = target.selectionStart === 0 && target.selectionEnd === target.value.length;
        const isTimeSecondPress = now - lastCmdATimeRef.current < 1500;

        if (isAllSelected || isTimeSecondPress || target.value.length === 0) {
          // 第二次按 Command + A：升級為全選整個文件/任務
          e.preventDefault();
          lastCmdATimeRef.current = 0;
          target.blur();
          if (onSelectAll) {
            onSelectAll();
          } else if (onKeyDown) {
            onKeyDown(e);
          }
          return;
        } else {
          lastCmdATimeRef.current = now;
        }
      }
    }

    if (onKeyDown) {
      onKeyDown(e);
    }
  };

  const linesCount = (block.content || '').split('\n').length;
  const lineNumbers = Array.from({ length: Math.max(1, linesCount) }, (_, i) => i + 1);

  return (
    <div
      class="nui-code-block-container"
      onClick={() => {
        if (readOnly) return;
        setIsEditing(true);
        if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
        focusTimerRef.current = setTimeout(() => {
          focusTimerRef.current = null;
          textareaRef.current?.focus();
        }, 10);
      }}
    >
      {/* 1. 頂部語言標籤與控制列 */}
      <div class="nui-code-block-header" onClick={(e) => e.stopPropagation()}>
        <div class="nui-code-block-header__left">
          <span class="nui-code-block-badge">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="16 18 22 12 16 6" />
              <polyline points="8 6 2 12 8 18" />
            </svg>
            <span class="badge-lang-name">{effectiveLang.toUpperCase()}</span>
          </span>

          <select
            class="nui-code-lang-select"
            value={selectedLang}
            onChange={handleLangChange}
            disabled={readOnly}
            title="選擇程式語言"
          >
            {SUPPORTED_LANGUAGES.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
        </div>

        <div class="nui-code-block-header__right">
          <button
            type="button"
            class={`nui-code-copy-btn ${copied ? 'is-copied' : ''}`}
            onClick={handleCopyCode}
            title="複製程式碼至剪貼簿"
          >
            {copied ? (
              <>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
                <span>已複製</span>
              </>
            ) : (
              <>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                </svg>
                <span>複製代碼</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* 2. 程式碼主體 (包含行號 + 語法高亮預覽 / 編輯切換) */}
      <div class="nui-code-block-body">
        <div class="nui-code-line-numbers" aria-hidden="true">
          {lineNumbers.map((num) => (
            <span key={num} class="line-num">{num}</span>
          ))}
        </div>

        <div class="nui-code-editor-wrap">
          {!readOnly && isEditing ? (
            <textarea
              ref={textareaRef}
              class="nui-code-textarea"
              rows={Math.max(3, linesCount)}
              value={block.content || ''}
              placeholder="// 在此處輸入或貼上程式碼..."
              onInput={(e) =>
                onUpdate(index, (e.target as HTMLTextAreaElement).value, {
                  ...block.meta,
                  language: selectedLang,
                })
              }
              onKeyDown={handleTextareaKeyDown}
              onBlur={() => setIsEditing(false)}
            />
          ) : (
            <pre
              class="nui-code-highlight-pre"
              dangerouslySetInnerHTML={{
                __html: highlightedHtml || (readOnly ? '' : '<span class="tok-placeholder">// 點擊輸入或貼上程式碼...</span>'),
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
