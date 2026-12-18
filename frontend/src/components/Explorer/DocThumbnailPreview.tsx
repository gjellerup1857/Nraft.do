import { h } from 'preact';
import { Block, DocSummary, Document } from '../../types';
import {
  cleanCardTitle,
  getCardRealExcerpt,
  isPlaceholderContent,
  isSafeMediaUrl,
  resolveCardBackground,
} from '../../utils/cardDocHelper';
import { getEditorRenderUnits } from '../../utils/cardRowLayout';
import { renderInlineMarkdown, stripInlineMarkdown } from '../../utils/inlineMarkdown';
import {
  deriveFallbackLinkMeta,
  formatLinkDisplayUrl,
  getLinkBlockDisplayTitle,
  isSafeLinkMediaUrl,
} from '../../utils/linkCardHelper';
import { resolveOrderedListMarkers } from '../../utils/orderedListNumbering';
import { evaluateCell } from '../../utils/tableFormula';
import { resolveKanbanData } from '../../utils/kanbanHelper';

interface DocThumbnailPreviewProps {
  doc: DocSummary;
  fullDoc?: Document;
  docPreviews: Record<string, Document>;
  docMeta: Record<string, DocSummary>;
}

const EMPTY_HIDDEN_SET = new Set<number>();

function renderMiniGlobeSvg(size = 9) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.9"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9.5" />
      <line x1="2.5" y1="12" x2="21.5" y2="12" />
      <path d="M12 2.5a14.5 14.5 0 0 1 0 19 14.5 14.5 0 0 1 0-19" />
    </svg>
  );
}

function handleMiniImgErrorRevealFallback(e: Event) {
  const img = e.currentTarget as HTMLImageElement | null;
  if (!img) return;
  img.style.display = 'none';
  const fallbackEl = img.nextElementSibling as HTMLElement | null;
  if (fallbackEl && fallbackEl.hasAttribute('data-mini-img-fallback')) {
    fallbackEl.style.display = 'inline-flex';
  }
}

function renderMiniLinkFavicon(safeFavicon: string, size = 9) {
  if (safeFavicon) {
    return (
      <>
        <img
          key={`fav-${safeFavicon}`}
          src={safeFavicon}
          alt=""
          class="mini-link-card__favicon"
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={handleMiniImgErrorRevealFallback}
        />
        <span
          key={`fav-fb-${safeFavicon}`}
          class="mini-link-card__favicon-fallback"
          data-mini-img-fallback="true"
          style={{ display: 'none' }}
          aria-hidden="true"
        >
          {renderMiniGlobeSvg(size)}
        </span>
      </>
    );
  }
  return (
    <span class="mini-link-card__favicon-fallback" aria-hidden="true">
      {renderMiniGlobeSvg(size)}
    </span>
  );
}

/**
 * 過濾掉無實質內容的純空白段落，讓縮圖從真實文件內容開始緊密排列
 */
function filterCompactPreviewBlocks(blocks: Block[]): Block[] {
  const result: Block[] = [];
  for (const b of blocks) {
    if (b.type === 'paragraph' && (!b.content || !b.content.trim())) {
      continue;
    }
    result.push(b);
  }
  return result;
}

/**
 * 渲染單張並排或獨立子卡片 / 子頁面縮圖
 */
function renderMiniCardOrPage(
  item: Block,
  colCount: number,
  docPreviews: Record<string, Document>,
  docMeta: Record<string, DocSummary>
) {
  const subDocId = item.meta?.subDocId || '';
  const subDoc = subDocId ? docPreviews[subDocId] || null : null;
  const rawTitle =
    subDoc?.title ||
    (subDocId ? docMeta[subDocId]?.title : '') ||
    item.meta?.cardTitle ||
    item.content ||
    '';
  const title = cleanCardTitle(rawTitle);
  const excerpt = getCardRealExcerpt(subDoc, item.meta?.cardExcerpt);
  const hasRealExcerpt = excerpt !== '目前沒有內容';

  if (item.type === 'page') {
    return (
      <div key={item.id} class="mini-page-card">
        <span class="mini-page-card__icon" aria-hidden="true">
          <svg width="9" height="11" viewBox="0 0 24 28" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M14 2H5a2 2 0 0 0-2 2v20a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9z" />
            <polyline points="14 2 14 9 21 9" />
          </svg>
        </span>
        <div class="mini-page-card__text">
          <div class="mini-page-card__title">{title}</div>
          {colCount === 1 && hasRealExcerpt && (
            <div class="mini-page-card__excerpt">{excerpt}</div>
          )}
        </div>
      </div>
    );
  }

  const cardStyle = item.meta?.cardStyle || 'top-cover';
  const bg = resolveCardBackground(item.meta);

  if (cardStyle === 'full-bg') {
    return (
      <div
        key={item.id}
        class="mini-subcard mini-subcard--full-bg"
        style={{ background: bg }}
      >
        <div class="mini-subcard__title">{title}</div>
        {hasRealExcerpt && <div class="mini-subcard__excerpt">{excerpt}</div>}
      </div>
    );
  }

  if (cardStyle === 'split') {
    return (
      <div key={item.id} class="mini-subcard mini-subcard--split">
        <div class="mini-subcard__split-left" style={{ background: bg }}>
          <span class="mini-subcard__mini-badge" aria-hidden="true" />
        </div>
        <div class="mini-subcard__split-right">
          <div class="mini-subcard__title">{title}</div>
          {hasRealExcerpt && <div class="mini-subcard__excerpt">{excerpt}</div>}
        </div>
      </div>
    );
  }

  if (cardStyle === 'center-icon') {
    return (
      <div key={item.id} class="mini-subcard mini-subcard--center-icon">
        <div class="mini-subcard__icon-dot" style={{ background: bg }} />
        <div class="mini-subcard__title">{title}</div>
        {hasRealExcerpt && <div class="mini-subcard__excerpt">{excerpt}</div>}
      </div>
    );
  }

  if (cardStyle === 'minimal' || cardStyle === 'plain' || cardStyle === 'paper') {
    return (
      <div key={item.id} class={`mini-subcard mini-subcard--${cardStyle}`}>
        <div class="mini-subcard__title">{title}</div>
        {hasRealExcerpt && <div class="mini-subcard__excerpt">{excerpt}</div>}
      </div>
    );
  }

  // 預設 top-cover 風格
  return (
    <div key={item.id} class="mini-subcard mini-subcard--top-cover">
      <div class="mini-subcard__cover" style={{ background: bg }} />
      <div class="mini-subcard__body">
        <div class="mini-subcard__title">{title}</div>
        {hasRealExcerpt && <div class="mini-subcard__excerpt">{excerpt}</div>}
      </div>
    </div>
  );
}

/**
 * 渲染真實表格區塊（支援表頭、儲存格內文與公式求值）
 */
function renderMiniTable(block: Block, maxRows = 5) {
  const rawHeaders = Array.isArray(block.meta?.tableHeaders)
    ? block.meta!.tableHeaders.map((h) => String(h ?? ''))
    : Array.isArray(block.meta?.tableData) && block.meta!.tableData.length > 0
    ? block.meta!.tableData[0].map((h) => String(h ?? ''))
    : [];

  const rawRows = Array.isArray(block.meta?.tableRows)
    ? block.meta!.tableRows.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '')) : []))
    : Array.isArray(block.meta?.tableData) && block.meta!.tableData.length > 1
    ? block.meta!.tableData.slice(1).map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '')) : []))
    : [];

  const maxDataCols = Math.max(
    rawHeaders.length,
    rawRows.reduce((max, r) => Math.max(max, r.length), 0)
  );
  const colCount = Math.max(2, Math.min(maxDataCols || 3, 5));
  const headers = Array.from({ length: colCount }, (_, i) =>
    stripInlineMarkdown(rawHeaders[i] || '')
  );
  const hasAnyHeader = headers.some((h) => h.length > 0);
  const visibleRows = rawRows.slice(0, maxRows);
  const formulaGrid = rawRows.length > 0 ? rawRows : [];

  return (
    <div key={block.id} class="mini-doc-table-wrap">
      <table class="mini-doc-table">
        {hasAnyHeader && (
          <thead>
            <tr>
              {headers.map((head, cIdx) => (
                <th key={`th-${cIdx}`}>{head || '\u00A0'}</th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {visibleRows.length > 0 ? (
            visibleRows.map((row, rIdx) => (
              <tr key={`tr-${rIdx}`}>
                {Array.from({ length: colCount }, (_, cIdx) => {
                  const rawCell = row[cIdx] ?? '';
                  const resolved = rawCell.startsWith('=')
                    ? evaluateCell(rawCell, formulaGrid)
                    : rawCell;
                  const cleanText = stripInlineMarkdown(resolved);
                  return <td key={`td-${rIdx}-${cIdx}`}>{cleanText || '\u00A0'}</td>;
                })}
              </tr>
            ))
          ) : (
            // 空表格時渲染兩列整齊空白微縮格線
            [0, 1].map((emptyIdx) => (
              <tr key={`empty-tr-${emptyIdx}`}>
                {Array.from({ length: colCount }, (_, cIdx) => (
                  <td key={`empty-td-${emptyIdx}-${cIdx}`}>{'\u00A0'}</td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

/**
 * 渲染單一常規文字／媒體／特殊區塊縮圖
 */
function renderMiniSingleBlock(block: Block, orderedLabel: string | number, maxTableRows = 5) {
  const indentLevel = Math.min(3, Math.max(0, Number(block.meta?.indent) || 0));
  const indentStyle = indentLevel > 0 ? { paddingLeft: `${indentLevel * 7}px` } : undefined;

  switch (block.type) {
    case 'table':
      return renderMiniTable(block, maxTableRows);

    case 'kanban': {
      const { title, columns } = resolveKanbanData(block);
      const visibleCols = columns.slice(0, 3);
      return (
        <div key={block.id} class="mini-kanban-wrap">
          {title && <div class="mini-kanban-title">{title}</div>}
          <div class="mini-kanban-cols">
            {visibleCols.map((col) => (
              <div key={col.id} class="mini-kanban-col">
                <div class="mini-kanban-col__head">
                  <span>{col.title}</span>
                  <span>{col.cards.length}</span>
                </div>
                {col.cards.slice(0, 2).map((card) => (
                  <div key={card.id} class={`mini-kanban-card ${card.done ? 'is-done' : ''}`}>
                    {card.title || '未命名卡片'}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      );
    }

    case 'divider':
    case 'page_break':
      return <div key={block.id} class="mini-divider-line" />;

    case 'heading': {
      const level = Math.min(3, Math.max(1, Number(block.meta?.level) || 1));
      return (
        <div
          key={block.id}
          class={`mini-block-row mini-block-row--heading mini-block-row--h${level}`}
          style={indentStyle}
          dangerouslySetInnerHTML={{ __html: renderInlineMarkdown(block.content || '') }}
        />
      );
    }

    case 'todo': {
      const isChecked = !!block.meta?.checked;
      return (
        <div
          key={block.id}
          class={`mini-block-row mini-block-row--todo ${isChecked ? 'is-checked' : ''}`}
          style={indentStyle}
        >
          <span class={`mini-todo-checkbox ${isChecked ? 'is-checked' : ''}`} aria-hidden="true">
            {isChecked ? '✓' : ''}
          </span>
          <span
            class="mini-text-line"
            dangerouslySetInnerHTML={{ __html: renderInlineMarkdown(block.content || '') }}
          />
        </div>
      );
    }

    case 'list': {
      const marker = block.meta?.ordered
        ? typeof orderedLabel === 'string'
          ? orderedLabel
          : `${orderedLabel}.`
        : '•';
      return (
        <div key={block.id} class="mini-block-row mini-block-row--list" style={indentStyle}>
          <span class={block.meta?.ordered ? 'mini-ordered-num' : 'mini-bullet'} aria-hidden="true">
            {marker}
          </span>
          <span
            class="mini-text-line"
            dangerouslySetInnerHTML={{ __html: renderInlineMarkdown(block.content || '') }}
          />
        </div>
      );
    }

    case 'toggle':
      return (
        <div key={block.id} class="mini-block-row mini-block-row--toggle" style={indentStyle}>
          <span class="mini-toggle-arrow" aria-hidden="true">▸</span>
          <span
            class="mini-text-line"
            dangerouslySetInnerHTML={{ __html: renderInlineMarkdown(block.content || '') }}
          />
        </div>
      );

    case 'quote':
      return (
        <div key={block.id} class="mini-quote-block" style={indentStyle}>
          <span
            class="mini-text-line"
            dangerouslySetInnerHTML={{ __html: renderInlineMarkdown(block.content || '') }}
          />
        </div>
      );

    case 'callout': {
      const calloutTone = block.meta?.calloutBg || 'sky';
      return (
        <div
          key={block.id}
          class={`mini-callout-block mini-callout-block--${calloutTone}`}
          style={indentStyle}
        >
          {block.meta?.icon && <span class="mini-callout-icon">{block.meta.icon}</span>}
          <span
            class="mini-text-line"
            dangerouslySetInnerHTML={{ __html: renderInlineMarkdown(block.content || '') }}
          />
        </div>
      );
    }

    case 'code': {
      const codeLines = (block.content || '').split('\n').slice(0, 3).join('\n');
      return (
        <div key={block.id} class="mini-code-block" style={indentStyle}>
          {block.meta?.language && (
            <div class="mini-code-block__lang">{block.meta.language}</div>
          )}
          <pre class="mini-code-block__pre">{codeLines || '// code'}</pre>
        </div>
      );
    }

    case 'image': {
      const rawUrl = block.meta?.url || block.meta?.fileData || block.content || '';
      if (isSafeMediaUrl(rawUrl)) {
        return (
          <div key={block.id} class="mini-image-block">
            <img src={rawUrl.trim()} alt="" loading="lazy" decoding="async" />
          </div>
        );
      }
      return (
        <div key={block.id} class="mini-badge-block mini-badge-block--image">
          <span class="mini-badge-block__label">IMG</span>
          <span class="mini-badge-block__text">{block.meta?.alt || '圖片'}</span>
        </div>
      );
    }

    case 'link': {
      const rawUrl = (block.meta?.url || block.content || '').trim();
      const layout =
        block.meta?.linkLayout === 'small' || block.meta?.linkLayout === 'card'
          ? block.meta.linkLayout
          : 'regular';
      const fallback = deriveFallbackLinkMeta(rawUrl);
      const displayTitle = getLinkBlockDisplayTitle(block) || rawUrl || '網頁連結';
      const displayDesc = (block.meta?.linkDescription || '').trim();
      const displayUrl = formatLinkDisplayUrl(rawUrl);
      const safeImage = isSafeLinkMediaUrl(block.meta?.linkImage);
      const safeFavicon = isSafeLinkMediaUrl(block.meta?.linkFavicon || fallback.favicon);
      const linkIndentStyle = indentLevel > 0 ? { marginLeft: `${indentLevel * 7}px` } : undefined;

      if (layout === 'small') {
        return (
          <div
            key={block.id}
            class="mini-link-card mini-link-card--small"
            data-mini-link-layout="small"
            style={linkIndentStyle}
          >
            <span class="mini-link-card__small-icon" aria-hidden="true">
              {renderMiniLinkFavicon(safeFavicon, 9)}
            </span>
            <span class="mini-link-card__title">{displayTitle}</span>
            {displayUrl && displayUrl !== displayTitle && (
              <span class="mini-link-card__url">{displayUrl}</span>
            )}
          </div>
        );
      }

      if (layout === 'card') {
        return (
          <div
            key={block.id}
            class="mini-link-card mini-link-card--card"
            data-mini-link-layout="card"
            style={linkIndentStyle}
          >
            <div class={`mini-link-card__cover ${safeImage ? '' : 'mini-link-card__cover--fallback'}`}>
              {safeImage ? (
                <>
                  <img
                    key={`img-${safeImage}`}
                    src={safeImage}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                    onError={handleMiniImgErrorRevealFallback}
                  />
                  <span
                    key={`fb-${safeImage}`}
                    class="mini-link-card__cover-badge"
                    data-mini-img-fallback="true"
                    style={{ display: 'none' }}
                    aria-hidden="true"
                  >
                    {renderMiniGlobeSvg(12)}
                  </span>
                </>
              ) : (
                <span class="mini-link-card__cover-badge" aria-hidden="true">
                  {renderMiniLinkFavicon(safeFavicon, 11)}
                </span>
              )}
            </div>
            <div class="mini-link-card__card-body">
              <div class="mini-link-card__title">{displayTitle}</div>
              {displayDesc && <div class="mini-link-card__desc">{displayDesc}</div>}
            </div>
            <div class="mini-link-card__footer">
              {renderMiniLinkFavicon(safeFavicon, 9)}
              <span class="mini-link-card__url">{displayUrl || displayTitle}</span>
            </div>
          </div>
        );
      }

      return (
        <div
          key={block.id}
          class="mini-link-card mini-link-card--regular"
          data-mini-link-layout="regular"
          style={linkIndentStyle}
        >
          <div class="mini-link-card__regular-body">
            {safeImage ? (
              <div class="mini-link-card__thumb">
                <img
                  key={`img-${safeImage}`}
                  src={safeImage}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  draggable={false}
                  onError={handleMiniImgErrorRevealFallback}
                />
                <span
                  key={`fb-${safeImage}`}
                  class="mini-link-card__thumb-fallback"
                  data-mini-img-fallback="true"
                  style={{ display: 'none' }}
                  aria-hidden="true"
                >
                  {renderMiniGlobeSvg(11)}
                </span>
              </div>
            ) : (
              <div class="mini-link-card__logo-box" aria-hidden="true">
                {renderMiniLinkFavicon(safeFavicon, 11)}
              </div>
            )}
            <div class="mini-link-card__meta">
              <div class="mini-link-card__title">{displayTitle}</div>
              {displayDesc && <div class="mini-link-card__desc">{displayDesc}</div>}
            </div>
          </div>
          <div class="mini-link-card__footer">
            {renderMiniLinkFavicon(safeFavicon, 9)}
            <span class="mini-link-card__url">{displayUrl || displayTitle}</span>
          </div>
        </div>
      );
    }

    case 'math':
    case 'mermaid':
    case 'whiteboard':
    case 'attachment': {
      const badgeMap: Record<string, string> = {
        math: 'TeX',
        mermaid: '圖表',
        whiteboard: '白板',
        attachment: '附件',
      };
      const label = badgeMap[block.type] || block.type;
      const detail =
        block.type === 'attachment'
          ? block.meta?.fileName || '附件檔案'
          : stripInlineMarkdown(block.content) || label;
      return (
        <div key={block.id} class={`mini-badge-block mini-badge-block--${block.type}`}>
          <span class="mini-badge-block__label">{label}</span>
          <span class="mini-badge-block__text">{detail}</span>
        </div>
      );
    }

    default: {
      const decoClass =
        block.meta?.decoration === 'focus'
          ? ' mini-block-row--deco-focus'
          : block.meta?.decoration === 'block'
          ? ' mini-block-row--deco-block'
          : '';
      const levelClass =
        block.meta?.contentLevel === 'caption'
          ? ' mini-block-row--caption'
          : block.meta?.contentLevel === 'emphasis'
          ? ' mini-block-row--emphasis'
          : '';
      return (
        <div
          key={block.id}
          class={`mini-block-row mini-block-row--${block.type}${decoClass}${levelClass}`}
          style={indentStyle}
        >
          <span
            class="mini-text-line"
            dangerouslySetInnerHTML={{ __html: renderInlineMarkdown(block.content || '') }}
          />
        </div>
      );
    }
  }
}

/**
 * 主頁文件卡片高傳真微縮內容預覽元件
 * 嚴格依照真實 blocks 排版：並排子卡片/子頁面、表格、無 # 標題、行內 Markdown、清單、代碼與圖片
 */
export function DocThumbnailPreview({
  doc,
  fullDoc,
  docPreviews,
  docMeta,
}: DocThumbnailPreviewProps) {
  const coverUrl = fullDoc?.coverImage || fullDoc?.coverUrl || doc.coverImage || doc.coverUrl;
  const hasSafeCover = isSafeMediaUrl(coverUrl);
  const textColor = fullDoc?.docTextColor || doc.docTextColor;

  const rawBlocks = fullDoc?.blocks || [];
  const compactBlocks = filterCompactPreviewBlocks(rawBlocks);
  const renderUnits = compactBlocks.length > 0 ? getEditorRenderUnits(compactBlocks, EMPTY_HIDDEN_SET) : [];
  const orderedMarkers = resolveOrderedListMarkers(compactBlocks);

  const cleanExcerpt =
    doc.excerpt && !isPlaceholderContent(doc.excerpt) ? stripInlineMarkdown(doc.excerpt) : '';

  return (
    <div
      class="mini-doc-sheet"
      style={textColor ? { color: textColor } : undefined}
    >
      {hasSafeCover && (
        <div class="mini-doc-cover">
          <img src={coverUrl!.trim()} alt="" loading="lazy" decoding="async" />
        </div>
      )}

      {renderUnits.length > 0 ? (
        renderUnits.slice(0, 7).map((unit, uIdx) => {
          if (unit.kind === 'card-row') {
            return (
              <div
                key={`mini-row-${uIdx}`}
                class={`mini-cards-row mini-cards-row--cols-${Math.min(unit.items.length, 3)}`}
                style={{ gridTemplateColumns: `repeat(${unit.items.length}, minmax(0, 1fr))` }}
              >
                {unit.items.map(({ block: item }) =>
                  renderMiniCardOrPage(item, unit.items.length, docPreviews, docMeta)
                )}
              </div>
            );
          }

          const blk = unit.block;
          const orderedLabel = orderedMarkers.get(unit.index)?.label || 1;
          return renderMiniSingleBlock(blk, orderedLabel, renderUnits.length <= 2 ? 7 : 5);
        })
      ) : cleanExcerpt ? (
        <div class="mini-block-row mini-block-row--paragraph">
          <span
            class="mini-text-line"
            dangerouslySetInnerHTML={{ __html: renderInlineMarkdown(cleanExcerpt) }}
          />
        </div>
      ) : (
        <div class="mini-empty-lines" aria-hidden="true">
          <div class="skeleton-line skeleton-line--title" />
          <div class="skeleton-line skeleton-line--long" />
          <div class="skeleton-line skeleton-line--mid" />
          <div class="skeleton-line skeleton-line--short" />
        </div>
      )}
    </div>
  );
}
