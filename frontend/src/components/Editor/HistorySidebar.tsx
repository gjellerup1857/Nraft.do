import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import { Document, DocSnapshot } from '../../types';
import { LocalDocStore } from '../../services/idb';
import { docSnapshots, previewSnapshot } from '../../state/docs';
import { toastMessage } from '../../state/ui';
import { CloseIcon, HistoryIcon, PlusIcon, TrashIcon } from '../Common/LineIcons';

interface HistorySidebarProps {
  document: Document;
  onRestore: (snapshot: DocSnapshot) => void;
  onClose: () => void;
}

export function HistorySidebar({ document, onRestore, onClose }: HistorySidebarProps) {
  const [loading, setLoading] = useState(true);

  const fetchSnapshots = async () => {
    try {
      setLoading(true);
      const list = await LocalDocStore.getSnapshots(document.id);
      docSnapshots.value = list;
    } catch (err) {
      console.error('載入歷史快照失敗:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchSnapshots();
  }, [document.id]);

  const handleCreateManualSnapshot = async () => {
    const newSnap: DocSnapshot = {
      id: 'snap-' + Date.now().toString(36) + '-' + Math.random().toString(36).substring(2, 6),
      docId: document.id,
      title: document.title,
      blocks: JSON.parse(JSON.stringify(document.blocks)),
      timestamp: Date.now(),
      summary: `手動快照 (${document.blocks.length} 個區塊)`,
      isManual: true,
    };

    await LocalDocStore.putSnapshot(newSnap);
    await fetchSnapshots();
    toastMessage.value = { text: '已建立手動版本快照！' };
  };

  const handleDeleteSnapshot = async (e: MouseEvent, id: string) => {
    e.stopPropagation();
    await LocalDocStore.deleteSnapshot(id);
    if (previewSnapshot.value?.id === id) {
      previewSnapshot.value = null;
    }
    await fetchSnapshots();
    toastMessage.value = { text: '已刪除快照' };
  };

  const formatTime = (ts: number) => {
    const d = new Date(ts);
    const now = Date.now();
    const diffMin = Math.round((now - ts) / 60000);

    if (diffMin < 1) return '剛剛';
    if (diffMin < 60) return `${diffMin} 分鐘前`;
    return `${d.toLocaleDateString('zh-TW')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };

  return (
    <aside class="nraft-history-sidebar nraft-right-drawer" data-history-sidebar="true">
      <div class="nraft-history-sidebar__header">
        <div class="nraft-history-sidebar__title-row">
          <span class="nraft-history-sidebar__title">
            <HistoryIcon size={16} />
            <span>版本歷史紀錄</span>
          </span>
          <button
            type="button"
            class="nraft-history-sidebar__close-btn"
            onClick={onClose}
            title="關閉"
            aria-label="關閉版本歷史紀錄"
          >
            <CloseIcon size={14} />
          </button>
        </div>
        <p class="nraft-history-sidebar__subtitle">
          文件快照時光機，隨時預覽或恢復至過去任一時間點
        </p>
        <button
          type="button"
          class="nraft-history-sidebar__manual-btn"
          onClick={handleCreateManualSnapshot}
        >
          <PlusIcon size={14} />
          <span>立即建立新快照</span>
        </button>
      </div>

      <div class="nraft-history-sidebar__body">
        {loading ? (
          <div class="nraft-history-sidebar__empty">載入歷史紀錄中...</div>
        ) : docSnapshots.value.length === 0 ? (
          <div class="nraft-history-sidebar__empty">
            目前尚無版本快照。<br />
            點擊上方按鈕或在編輯時系統將自動產生！
          </div>
        ) : (
          <div class="nraft-history-sidebar__list nraft-history-timeline">
            {docSnapshots.value.map((snap) => {
              const isSelected = previewSnapshot.value?.id === snap.id;
              return (
                <div
                  key={snap.id}
                  class={`nraft-history-item ${isSelected ? 'nraft-history-item--selected' : ''}`}
                  onClick={() => {
                    previewSnapshot.value = snap;
                  }}
                >
                  <span class="nraft-history-item__node" aria-hidden="true" />
                  <div class="nraft-history-item__card">
                    <div class="nraft-history-item__top">
                      <span class="nraft-history-item__time">{formatTime(snap.timestamp)}</span>
                      {snap.isManual && (
                        <span class="nraft-history-item__badge">手動</span>
                      )}
                      <button
                        type="button"
                        class="nraft-history-item__del"
                        onClick={(e) => handleDeleteSnapshot(e, snap.id)}
                        title="刪除此快照"
                        aria-label="刪除此快照"
                      >
                        <TrashIcon size={13} aria-hidden="true" />
                        <span class="nraft-sr-only" aria-hidden="true">✕</span>
                      </button>
                    </div>

                    <div class="nraft-history-item__title">
                      {snap.title && snap.title !== '未命名筆記' ? snap.title : '未命名頁面'}
                    </div>

                    <div class="nraft-history-item__meta">
                      {snap.blocks.length} 個區塊 • {new Date(snap.timestamp).toLocaleTimeString('zh-TW')}
                    </div>

                    {isSelected && (
                      <div class="nraft-history-item__actions">
                        <button
                          type="button"
                          class="nraft-history-btn nraft-history-btn--restore"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRestore(snap);
                          }}
                        >
                          還原此版本
                        </button>
                        <button
                          type="button"
                          class="nraft-history-btn nraft-history-btn--exit"
                          onClick={(e) => {
                            e.stopPropagation();
                            previewSnapshot.value = null;
                          }}
                        >
                          取消預覽
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
