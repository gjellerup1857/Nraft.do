import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { DocSummary } from '../../types';

interface TagMentionProps {
  query: string;
  triggerPrefix?: '@' | '[[' | '#';
  allDocs: DocSummary[];
  allTags?: string[];
  coords: { x: number; y: number };
  onSelectDoc: (doc: DocSummary) => void;
  onCreateNewDoc: (title: string) => void;
  onSelectTag?: (tag: string) => void;
  onClose: () => void;
}

export function TagMentionPopover({
  query,
  triggerPrefix = '@',
  allDocs,
  allTags = [],
  coords,
  onSelectDoc,
  onCreateNewDoc,
  onSelectTag,
  onClose,
}: TagMentionProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const cleanQuery = query.trim();
  const lowerQuery = cleanQuery.toLowerCase();

  // 模式 A：# 標籤模式
  const isTagMode = triggerPrefix === '#';
  const filteredTags = isTagMode
    ? allTags.filter((t) => t.toLowerCase().includes(lowerQuery))
    : [];
  const exactTagExists = isTagMode && allTags.some((t) => t.toLowerCase() === lowerQuery);
  const showCreateTagOption = isTagMode && cleanQuery.length > 0 && !exactTagExists;

  // 模式 B：@ 文件連結模式（匹配標題或相關內容摘要）
  const filteredDocs = !isTagMode
    ? allDocs.filter(
        (d) =>
          (d.title || '').toLowerCase().includes(lowerQuery) ||
          (d.excerpt || '').toLowerCase().includes(lowerQuery)
      )
    : [];
  const exactDocExists =
    !isTagMode && allDocs.some((d) => (d.title || '').trim().toLowerCase() === lowerQuery);
  const showCreateDocOption = !isTagMode && cleanQuery.length > 0 && !exactDocExists;

  const totalCount = isTagMode
    ? filteredTags.length + (showCreateTagOption ? 1 : 0)
    : filteredDocs.length + (showCreateDocOption ? 1 : 0);

  useEffect(() => {
    setSelectedIndex(0);
  }, [lowerQuery, triggerPrefix]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (totalCount === 0 && e.key !== 'Escape') return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        setSelectedIndex((prev) => (prev + 1) % Math.max(1, totalCount));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        setSelectedIndex((prev) => (prev - 1 + Math.max(1, totalCount)) % Math.max(1, totalCount));
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        if (isTagMode) {
          if (selectedIndex < filteredTags.length) {
            onSelectTag?.(filteredTags[selectedIndex]);
          } else if (showCreateTagOption) {
            onSelectTag?.(cleanQuery);
          }
        } else {
          if (selectedIndex < filteredDocs.length) {
            onSelectDoc(filteredDocs[selectedIndex]);
          } else if (showCreateDocOption) {
            onCreateNewDoc(cleanQuery);
          }
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [
    selectedIndex,
    totalCount,
    isTagMode,
    filteredTags,
    filteredDocs,
    showCreateTagOption,
    showCreateDocOption,
    cleanQuery,
    onSelectDoc,
    onCreateNewDoc,
    onSelectTag,
    onClose,
  ]);

  if (totalCount === 0) {
    return null;
  }

  // 100% 像素級對齊使用者上傳之 Nraft 官方截圖 media_1793708248950_4f1d4d98.png 與 media_1793708257570_a029a638.png
  return (
    <div
      class="nui-mention-popup-card"
      style={{
        position: 'fixed',
        left: `${Math.max(16, Math.min(coords.x, window.innerWidth - 330))}px`,
        top: `${Math.min(coords.y, window.innerHeight - 340)}px`,
        zIndex: 3000,
      }}
      onMouseDown={(e) => {
        // 阻止編輯器失去焦點
        e.preventDefault();
      }}
    >
      {isTagMode ? (
        /* # 標籤模式：完全對標 media_1793708257570_a029a638.png */
        <div class="nui-mention-group">
          <div class="nui-mention-section-title">標籤</div>
          <div class="nui-mention-list">
            {filteredTags.map((tag, idx) => (
              <div
                key={tag}
                class={`nui-mention-item ${idx === selectedIndex ? 'nui-mention-item--active' : ''}`}
                onClick={() => onSelectTag?.(tag)}
                onMouseEnter={() => setSelectedIndex(idx)}
              >
                <span class="nui-mention-tag-hash">#</span>
                <span class="nui-mention-title">{tag}</span>
              </div>
            ))}

            {showCreateTagOption && (
              <div
                class={`nui-mention-item ${
                  selectedIndex === filteredTags.length ? 'nui-mention-item--active' : ''
                }`}
                onClick={() => onSelectTag?.(cleanQuery)}
                onMouseEnter={() => setSelectedIndex(filteredTags.length)}
              >
                <span class="nui-mention-title">建立 #{cleanQuery}</span>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* @ 提及文件模式：完全對標 media_1793708248950_4f1d4d98.png */
        <>
          {filteredDocs.length > 0 && (
            <div class="nui-mention-group">
              <div class="nui-mention-section-title">區塊</div>
              <div class="nui-mention-list">
                {filteredDocs.map((doc, idx) => {
                  const subText =
                    doc.folderId && doc.folderId !== 'folder-root'
                      ? `${doc.folderId} 類`
                      : doc.excerpt || '文件';
                  return (
                    <div
                      key={doc.id}
                      class={`nui-mention-item ${idx === selectedIndex ? 'nui-mention-item--active' : ''}`}
                      onClick={() => onSelectDoc(doc)}
                      onMouseEnter={() => setSelectedIndex(idx)}
                    >
                      <span class="nui-mention-doc-icon">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                          <line x1="4" y1="6" x2="20" y2="6" />
                          <line x1="4" y1="12" x2="16" y2="12" />
                          <line x1="4" y1="18" x2="20" y2="18" />
                        </svg>
                      </span>
                      <div class="nui-mention-text-col">
                        <span class="nui-mention-title">{doc.title || '無標題文件'}</span>
                        <span class="nui-mention-subtitle">{subText}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 下方「操作」分組：建立 "..." */}
          <div class="nui-mention-group nui-mention-group--action">
            <div class="nui-mention-section-title">操作</div>
            <div class="nui-mention-list">
              <div
                class={`nui-mention-item ${
                  selectedIndex === filteredDocs.length ? 'nui-mention-item--active' : ''
                }`}
                onClick={() => onCreateNewDoc(cleanQuery || '未命名文件')}
                onMouseEnter={() => setSelectedIndex(filteredDocs.length)}
              >
                <span class="nui-mention-action-icon">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                    <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                  </svg>
                </span>
                <span class="nui-mention-title">建立 "{cleanQuery || '未命名文件'}"</span>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
