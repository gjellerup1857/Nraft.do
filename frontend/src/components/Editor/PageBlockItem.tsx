import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import { Block, BlockType, Document } from '../../types';
import { token } from '../../state/auth';
import { currentDoc, currentDocRole, workspaceMeta, sharedDocsCache, ensureSubDocLoaded } from '../../state/docs';
import { isSharedDocView } from '../../state/ui';
import { cleanCardTitle, getCardRealExcerpt } from '../../utils/cardDocHelper';

interface PageBlockItemProps {
  block: Block;
  index: number;
  readOnly?: boolean;
  onUpdate: (index: number, content: string, meta?: any, newType?: BlockType) => void;
  onDrillDown: (subDocId: string, title: string) => void;
  onDeleteBlock: (index: number) => void;
  onContextMenu?: (e: MouseEvent) => void;
}

export function PageBlockItem({
  block,
  index,
  readOnly: rawReadOnly = false,
  onUpdate,
  onDrillDown,
  onContextMenu,
}: PageBlockItemProps) {
  const readOnly =
    rawReadOnly ||
    (isSharedDocView.value && (!token.value || (currentDocRole.value !== 'owner' && currentDocRole.value !== 'editor')));

  const subDocId = block.meta?.subDocId || '';
  const reactions: string[] = block.meta?.reactions || [];
  const reminder: string = block.meta?.reminder || '';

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

  const handlePageClick = (e: MouseEvent) => {
    e.stopPropagation();
    onDrillDown(subDocId, displayTitle === '無標題' ? '' : displayTitle);
  };

  return (
    <div
      class="nui-page-row-item"
      onClick={handlePageClick}
      onContextMenu={(e) => {
        if (onContextMenu) {
          e.preventDefault();
          e.stopPropagation();
          onContextMenu(e);
        }
      }}
      title="點擊進入此頁面"
    >
      {/* 左側 Nraft 經典折角文件圖示 (乾淨線段，無表情符號) */}
      <div class="nui-page-row-item__icon-wrap">
        <svg
          class="nui-page-row-item__icon"
          width="20"
          height="24"
          viewBox="0 0 24 28"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M14 2H5a2 2 0 0 0-2 2v20a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9z" />
          <polyline points="14 2 14 9 21 9" />
          <line x1="7" y1="14" x2="17" y2="14" />
          <line x1="7" y1="18" x2="14" y2="18" />
        </svg>
      </div>

      {/* 右側文字內容：真實標題與真實首行摘要 */}
      <div class="nui-page-row-item__content">
        <div class="nui-page-row-item__title">
          {displayTitle}
        </div>
        <div class="nui-page-row-item__excerpt">
          {displayExcerpt}
        </div>

        {/* 標註與提醒欄 (若有) */}
        {(reactions.length > 0 || reminder) && (
          <div class="nui-page-row-item__meta-row" onClick={(e) => e.stopPropagation()}>
            {reminder && (
              <span class="nui-meta-pill nui-meta-pill--reminder">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" />
                  <polyline points="12 6 12 12 16 14" />
                </svg>
                {reminder}
              </span>
            )}
            {reactions.map((r, i) => (
              <span key={i} class="nui-meta-pill nui-meta-pill--reaction">
                {r}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* 多欄並排時展現於底端之極簡折頁預覽裝飾 (單欄時隱藏，永不遮擋上方文字) */}
      <div class="nui-page-row-item__preview-sheet" aria-hidden="true">
        <div class="nui-page-row-item__preview-line nui-page-row-item__preview-line--short" />
        <div class="nui-page-row-item__preview-line" />
        <div class="nui-page-row-item__preview-line nui-page-row-item__preview-line--medium" />
      </div>
    </div>
  );
}
