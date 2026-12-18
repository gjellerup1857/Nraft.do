import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import { Block, BlockType, Document } from '../../types';
import { token } from '../../state/auth';
import { currentDoc, currentDocRole, workspaceMeta, sharedDocsCache, ensureSubDocLoaded } from '../../state/docs';
import { isSharedDocView } from '../../state/ui';
import { cleanCardTitle, getCardRealExcerpt, resolveCardBackground } from '../../utils/cardDocHelper';
import { getLinkBlockDisplayTitle } from '../../utils/linkCardHelper';
import { renderInlineMarkdown } from '../../utils/inlineMarkdown';
import { CloseIcon } from '../Common/LineIcons';

interface CardBlockItemProps {
  block: Block;
  index: number;
  readOnly?: boolean;
  onUpdate: (index: number, content: string, meta?: any, newType?: BlockType) => void;
  onDrillDown: (subDocId: string, title: string) => void;
  onDeleteBlock: (index: number) => void;
  onContextMenu?: (e: MouseEvent) => void;
}

export function CardBlockItem({
  block,
  index,
  readOnly: rawReadOnly = false,
  onUpdate,
  onDrillDown,
  onContextMenu,
}: CardBlockItemProps) {
  const readOnly =
    rawReadOnly ||
    (isSharedDocView.value && (!token.value || (currentDocRole.value !== 'owner' && currentDocRole.value !== 'editor')));

  const subDocId = block.meta?.subDocId || '';
  const cardTheme = block.meta?.cardTheme || 'default';
  const cardStyle = block.meta?.cardStyle || 'top-cover';
  const reactions: string[] = block.meta?.reactions || [];
  const reminder: string = block.meta?.reminder || '';
  const isExpanded = block.meta?.isExpanded !== false;

  // 異步讀取真實子文檔實體（支援本地快取與公開分享子頁面回填）
  const sharedDoc = subDocId ? sharedDocsCache.value[subDocId] : undefined;
  const [localDoc, setLocalDoc] = useState<Document | null>(null);
  const realDoc = sharedDoc || localDoc;

  useEffect(() => {
    if (!subDocId || sharedDoc) return;
    let isMounted = true;
    ensureSubDocLoaded(subDocId, currentDoc.value?.workspaceId).then((d) => {
      if (d && isMounted) {
        setLocalDoc(d);
      }
    }).catch(() => {});
    return () => {
      isMounted = false;
    };
  }, [subDocId, sharedDoc?.updatedAt]);

  // 真實標題解析 (無標題則寫「無標題」，自動去重歷史重複欄位)
  const rawTitle =
    realDoc?.title ||
    workspaceMeta.value?.docMeta?.[subDocId]?.title ||
    block.meta?.cardTitle ||
    block.content ||
    '';
  const displayTitle = cleanCardTitle(rawTitle);

  // 真實第一行內文解析 (無內容則寫「目前沒有內容」)
  const displayExcerpt = getCardRealExcerpt(realDoc, block.meta?.cardExcerpt);

  // 自訂背景優先，否則取主題漸層
  const backgroundGradient = resolveCardBackground(block.meta);

  const handleCardClick = (e: MouseEvent) => {
    e.stopPropagation();
    onDrillDown(subDocId, displayTitle === '無標題' ? '' : displayTitle);
  };

  const handleToggleExpand = (e: MouseEvent) => {
    e.stopPropagation();
    onUpdate(index, block.content, { ...(block.meta || {}), isExpanded: !isExpanded });
  };

  const handleUnwrap = (e: MouseEvent) => {
    e.stopPropagation();
    onUpdate(index, displayTitle === '無標題' ? '' : displayTitle, {}, 'paragraph');
  };

  const renderCardActions = () => {
    if (readOnly) return null;
    return (
      <div
        class="nraft-subpage-card__actions"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          class="nraft-subpage-card__action-btn"
          title={isExpanded ? '收合折疊內容' : '展開折疊內容'}
          aria-label={isExpanded ? '收合折疊內容' : '展開折疊內容'}
          onClick={handleToggleExpand}
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            {isExpanded ? <polyline points="18 15 12 9 6 15" /> : <polyline points="6 9 12 15 18 9" />}
          </svg>
        </button>
        <button
          type="button"
          class="nraft-subpage-card__action-btn"
          title="取消卡片化，還原為段落文字"
          aria-label="取消卡片化，還原為段落文字"
          onClick={handleUnwrap}
        >
          <CloseIcon size={13} />
        </button>
      </div>
    );
  };

  const defaultIconSvg = (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
      <line x1="3" y1="9" x2="21" y2="9" />
      <line x1="9" y1="21" x2="9" y2="9" />
    </svg>
  );

  const renderMetaRow = () => {
    if (reactions.length === 0 && !reminder) return null;
    return (
      <div class="nui-card__meta-row" onClick={(e) => e.stopPropagation()}>
        {reminder && (
          <span class="nui-meta-pill nui-meta-pill--reminder">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="10" />
              <polyline points="12 6 12 12 16 14" />
            </svg>
            {reminder}
          </span>
        )}
        {reactions.map((emoji, rIdx) => (
          <span key={`card-react-${rIdx}`} class="nui-meta-pill nui-meta-pill--reaction">
            {emoji}
          </span>
        ))}
      </div>
    );
  };

  // 1. 圓圈圖示居中風格 (Center Icon Style)
  if (cardStyle === 'center-icon') {
    return (
      <div
        class={`nui-rich-card nraft-subpage-card nui-rich-card--center-icon ${!isExpanded ? 'nui-rich-card--collapsed' : ''}`}
        data-expanded={String(isExpanded)}
        onClick={handleCardClick}
        onContextMenu={(e) => {
          if (onContextMenu) {
            e.preventDefault();
            e.stopPropagation();
            onContextMenu(e);
          }
        }}
        title="點擊進入此卡片"
      >
        <div class="nui-rich-card__icon-circle" style={{ background: backgroundGradient }}>
          {defaultIconSvg}
        </div>
        <div class="nui-rich-card__title" title={displayTitle}>
          {displayTitle}
        </div>
        {isExpanded && (
          <div class="nui-rich-card__excerpt nraft-subpage-card__excerpt" title={displayExcerpt}>
            {displayExcerpt}
          </div>
        )}
        {isExpanded && renderMetaRow()}
        {renderCardActions()}
      </div>
    );
  }

  // 2. 左右對開雙欄風格 (Split Columns Style)
  if (cardStyle === 'split') {
    return (
      <div
        class={`nui-rich-card nraft-subpage-card nui-rich-card--split ${!isExpanded ? 'nui-rich-card--collapsed' : ''}`}
        data-expanded={String(isExpanded)}
        onClick={handleCardClick}
        onContextMenu={(e) => {
          if (onContextMenu) {
            e.preventDefault();
            e.stopPropagation();
            onContextMenu(e);
          }
        }}
        title="點擊進入此卡片"
      >
        <div class="nui-rich-card__split-left" style={{ background: backgroundGradient }} />
        <div class="nui-rich-card__split-right">
          <div class="nui-rich-card__title" title={displayTitle}>
            {displayTitle}
          </div>
          {isExpanded && (
            <div class="nui-rich-card__excerpt nraft-subpage-card__excerpt" title={displayExcerpt}>
              {displayExcerpt}
            </div>
          )}
          {isExpanded && renderMetaRow()}
        </div>
        {renderCardActions()}
      </div>
    );
  }

  // 3. 全幅背景風格 (Full Background Style)
  if (cardStyle === 'full-bg') {
    return (
      <div
        class={`nui-rich-card nraft-subpage-card nui-rich-card--full-bg ${!isExpanded ? 'nui-rich-card--collapsed' : ''}`}
        data-expanded={String(isExpanded)}
        style={{ background: backgroundGradient }}
        onClick={handleCardClick}
        onContextMenu={(e) => {
          if (onContextMenu) {
            e.preventDefault();
            e.stopPropagation();
            onContextMenu(e);
          }
        }}
        title="點擊進入此卡片"
      >
        <div class="nui-rich-card__full-inner">
          <div class="nui-rich-card__icon-badge">
            {defaultIconSvg}
          </div>
          <div class="nui-rich-card__title nui-rich-card__title--light" title={displayTitle}>
            {displayTitle}
          </div>
          {isExpanded && (
            <div class="nui-rich-card__excerpt nui-rich-card__excerpt--light nraft-subpage-card__excerpt" title={displayExcerpt}>
              {displayExcerpt}
            </div>
          )}
          {isExpanded && renderMetaRow()}
        </div>
        {renderCardActions()}
      </div>
    );
  }

  // 4. 簡約純粹風格 (Minimal Style)
  if (cardStyle === 'minimal') {
    return (
      <div
        class={`nui-rich-card nraft-subpage-card nui-rich-card--minimal ${!isExpanded ? 'nui-rich-card--collapsed' : ''}`}
        data-expanded={String(isExpanded)}
        onClick={handleCardClick}
        onContextMenu={(e) => {
          if (onContextMenu) {
            e.preventDefault();
            e.stopPropagation();
            onContextMenu(e);
          }
        }}
        title="點擊進入此卡片"
      >
        <div class="nui-rich-card__body">
          <div class="nui-rich-card__title" title={displayTitle}>
            {displayTitle}
          </div>
          {isExpanded && (
            <div class="nui-rich-card__excerpt nraft-subpage-card__excerpt" title={displayExcerpt}>
              {displayExcerpt}
            </div>
          )}
          {isExpanded && renderMetaRow()}
        </div>
        {renderCardActions()}
      </div>
    );
  }

  // 5. 純文字極簡風格 (Plain Style)
  if (cardStyle === 'plain') {
    return (
      <div
        class={`nui-rich-card nraft-subpage-card nui-rich-card--plain ${!isExpanded ? 'nui-rich-card--collapsed' : ''}`}
        data-expanded={String(isExpanded)}
        onClick={handleCardClick}
        onContextMenu={(e) => {
          if (onContextMenu) {
            e.preventDefault();
            e.stopPropagation();
            onContextMenu(e);
          }
        }}
        title="點擊進入此卡片"
      >
        <div class="nui-rich-card__title nui-rich-card__title--plain" title={displayTitle}>
          {displayTitle}
        </div>
        {isExpanded && displayExcerpt && displayExcerpt !== '目前沒有內容' && (
          <div class="nui-rich-card__excerpt nraft-subpage-card__excerpt" title={displayExcerpt}>
            {displayExcerpt}
          </div>
        )}
        {isExpanded && renderMetaRow()}
        {renderCardActions()}
      </div>
    );
  }

  // 6. Nraft 經典 Paper 迷你小紙片風格 (0.43 Miniature Paper Preview)
  if (cardStyle === 'paper') {
    return (
      <div
        class={`nui-rich-card nraft-subpage-card nui-rich-card--paper ${!isExpanded ? 'nui-rich-card--collapsed' : ''}`}
        data-expanded={String(isExpanded)}
        onClick={handleCardClick}
        onContextMenu={(e) => {
          if (onContextMenu) {
            e.preventDefault();
            e.stopPropagation();
            onContextMenu(e);
          }
        }}
        title="點擊進入此卡片"
      >
        {isExpanded && (
          <div class="nui-card-paper-container">
            <div class="nui-card-paper-sheet">
              <div class="nui-card-paper-inner">
                <div class="nui-card-paper-title">{displayTitle}</div>
                {realDoc?.blocks && realDoc.blocks.length > 0 ? (
                  <div class="nui-card-paper-blocks">
                    {realDoc.blocks.slice(0, 10).map((b) => (
                      <div key={b.id} class={`paper-mini-row paper-mini-row--${b.type}`}>
                        {b.type === 'heading' && (
                          <div
                            class="paper-mini-heading"
                            dangerouslySetInnerHTML={{
                              __html: b.content ? renderInlineMarkdown(b.content) : '標題',
                            }}
                          />
                        )}
                        {b.type === 'todo' && (
                          <div class="paper-mini-todo">
                            <span class="paper-mini-checkbox" />
                            <span dangerouslySetInnerHTML={{ __html: renderInlineMarkdown(b.content || '') }} />
                          </div>
                        )}
                        {b.type === 'list' && (
                          <div class="paper-mini-list">
                            <span class="paper-mini-bullet">•</span>
                            <span dangerouslySetInnerHTML={{ __html: renderInlineMarkdown(b.content || '') }} />
                          </div>
                        )}
                        {b.type === 'quote' && (
                          <div
                            class="paper-mini-quote"
                            dangerouslySetInnerHTML={{ __html: renderInlineMarkdown(b.content || '') }}
                          />
                        )}
                        {b.type === 'divider' && <div class="paper-mini-divider" />}
                        {b.type === 'link' && (
                          <div class="paper-mini-link">
                            <span class="paper-mini-link__icon" aria-hidden="true">
                              <svg
                                width="11"
                                height="11"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                stroke-width="2"
                                stroke-linecap="round"
                                stroke-linejoin="round"
                              >
                                <circle cx="12" cy="12" r="9.5" />
                                <line x1="2.5" y1="12" x2="21.5" y2="12" />
                                <path d="M12 2.5a14.5 14.5 0 0 1 0 19 14.5 14.5 0 0 1 0-19" />
                              </svg>
                            </span>
                            <span class="paper-mini-link__title">
                              {getLinkBlockDisplayTitle(b) || '網頁連結'}
                            </span>
                          </div>
                        )}
                        {b.type === 'paragraph' && (
                          <div
                            class="paper-mini-p"
                            dangerouslySetInnerHTML={{ __html: renderInlineMarkdown(b.content || '') }}
                          />
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div class="nui-card-paper-excerpt">
                    {displayExcerpt}
                  </div>
                )}
              </div>
            </div>
            <div class="nui-card-paper-mask" />
          </div>
        )}
        <div class="nui-rich-card__paper-footer">
          <span class="nui-rich-card__paper-icon">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
            </svg>
          </span>
          <span class="nui-rich-card__paper-title">{displayTitle}</span>
        </div>
        {isExpanded && renderMetaRow()}
        {renderCardActions()}
      </div>
    );
  }

  // 7. 預設：頂部封面條風格 (Top Cover Style，對標截圖)
  return (
    <div
      class={`nui-rich-card nraft-subpage-card nui-rich-card--top-cover ${!isExpanded ? 'nui-rich-card--collapsed' : ''}`}
      data-expanded={String(isExpanded)}
      onClick={handleCardClick}
      onContextMenu={(e) => {
        if (onContextMenu) {
          e.preventDefault();
          e.stopPropagation();
          onContextMenu(e);
        }
      }}
      title="點擊進入此卡片"
    >
      <div
        class="nui-rich-card__cover"
        style={{ background: backgroundGradient }}
      >
        <div class="nui-rich-card__icon-badge">
          {defaultIconSvg}
        </div>
      </div>

      <div class="nui-rich-card__body">
        <div class="nui-rich-card__title" title={displayTitle}>
          {displayTitle}
        </div>

        {isExpanded && (
          <div class="nui-rich-card__excerpt nraft-subpage-card__excerpt" title={displayExcerpt}>
            {displayExcerpt}
          </div>
        )}
        {renderMetaRow()}
      </div>
      {renderCardActions()}
    </div>
  );
}
