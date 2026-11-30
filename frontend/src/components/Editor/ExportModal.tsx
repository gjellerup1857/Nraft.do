import { h } from 'preact';
import { useState, useMemo } from 'preact/hooks';
import { Document } from '../../types';
import { toastMessage } from '../../state/ui';
import { currentWorkspaceId } from '../../state/auth';
import { ApiService } from '../../services/api';
import { formatDocumentAsMarkdown, copyTextWithFallback } from '../../utils/inlineMarkdown';
import {
  buildDocumentZip,
  exportDocumentAsMarkdown,
  sanitizeExportFilename,
  triggerBlobDownload,
  triggerDocumentPrint,
} from '../../utils/docExport';
import {
  activeSlidesDoc,
  formatDocumentAsObsidianMarkdown,
  getActiveExportPluginActions,
  getPluginConfig,
  PluginExportContribution,
} from '../../state/plugins';
import { LineIcon } from '../Common/LineIcons';

interface ExportModalProps {
  document: Document;
  onClose: () => void;
}

export function convertDocToMarkdown(doc: Document): string {
  return formatDocumentAsMarkdown(doc);
}

export function ExportModal({ document, onClose }: ExportModalProps) {
  const [activeTab, setActiveTab] = useState<'markdown' | 'pdf'>('markdown');

  const markdownText = useMemo(() => convertDocToMarkdown(document), [document]);

  const handleDownloadMarkdown = () => {
    const filename = exportDocumentAsMarkdown(document);
    toastMessage.value = { text: `已成功下載「${filename}」！` };
  };

  const handleCopyMarkdown = () => {
    void copyTextWithFallback(markdownText).then((ok) => {
      if (ok) {
        toastMessage.value = { text: '已複製 Markdown 內容至剪貼簿！' };
      } else {
        toastMessage.value = { text: '複製失敗，請檢查瀏覽器剪貼簿權限' };
      }
    });
  };

  const handleServerExport = async (format: 'markdown' | 'zip') => {
    const safeName = sanitizeExportFilename(document.title, '未命名頁面');
    const wsId = document.workspaceId || currentWorkspaceId.value || 'ws-default';
    try {
      const blob = await ApiService.downloadExportDoc(wsId, document.id, format);
      const ext = format === 'zip' ? 'zip' : 'md';
      const filename = `${safeName}.${ext}`;
      triggerBlobDownload(blob, filename);
      toastMessage.value = { text: `已下載「${filename}」` };
    } catch {
      if (format === 'zip') {
        const zipBytes = buildDocumentZip(document);
        const filename = `${safeName}.zip`;
        triggerBlobDownload(new Blob([zipBytes as unknown as BlobPart], { type: 'application/zip' }), filename);
        toastMessage.value = { text: `已透過本機封裝下載「${filename}」` };
      } else {
        const filename = exportDocumentAsMarkdown(document);
        toastMessage.value = { text: `已透過本機匯出下載「${filename}」` };
      }
    }
  };

  const handlePrintPDF = () => {
    triggerDocumentPrint(document, {
      onBeforePrint: () => {
        toastMessage.value = null;
        onClose();
      },
    });
  };

  const handlePluginExportAction = async (action: PluginExportContribution) => {
    if (action.actionType === 'slides') {
      activeSlidesDoc.value = document;
      onClose();
      return;
    }
    if (action.actionType === 'obsidian') {
      const cfg = getPluginConfig('obsidian-bi-directional-export');
      const obsidianMd = formatDocumentAsObsidianMarkdown(document, cfg.includeFrontmatter !== false);
      const safeName = sanitizeExportFilename(document.title, '未命名頁面');
      const filename = `${safeName}.obsidian.md`;
      triggerBlobDownload(new Blob([obsidianMd], { type: 'text/markdown;charset=utf-8' }), filename);
      toastMessage.value = { text: `已匯出 Obsidian Vault 雙向連結檔案「${filename}」` };
      return;
    }
    if (action.actionType === 'webhook') {
      const targetUrl = (action.webhookUrl || '').trim();
      if (!targetUrl) {
        toastMessage.value = { text: '請先至「工作區設定 ＞ 整合與插件市場」配置目標 Webhook URL' };
        return;
      }
      const wsId = document.workspaceId || currentWorkspaceId.value || 'ws-default';
      try {
        const res = await ApiService.triggerPluginWebhook(wsId, {
          pluginId: action.pluginId,
          webhookUrl: targetUrl,
          webhookSecret: action.webhookSecret,
          title: document.title || '未命名頁面',
          docId: document.id,
          workspaceId: wsId,
          markdown: markdownText,
          blocks: document.blocks,
        });
        toastMessage.value = { text: `Webhook 推送成功 (HTTP ${res.statusCode || 200})` };
      } catch (err: any) {
        toastMessage.value = { text: `Webhook 推送失敗：${err?.message || '請檢查目標網址'}` };
      }
    }
  };

  const activeExportPlugins = getActiveExportPluginActions();

  return (
    <div class="nraft-modal-overlay" onClick={onClose}>
      <div class="nraft-modal nraft-export-modal" onClick={(e) => e.stopPropagation()}>
        <div class="nraft-modal__header">
          <div class="nraft-modal__title-row">
            <span class="nraft-modal__title">導出筆記 (Export)</span>
            <button class="nraft-modal__close-btn" onClick={onClose}>✕</button>
          </div>
          <div class="nraft-export-tabs">
            <button
              class={`nraft-export-tab ${activeTab === 'markdown' ? 'nraft-export-tab--active' : ''}`}
              onClick={() => setActiveTab('markdown')}
            >
              Markdown (.md)
            </button>
            <button
              class={`nraft-export-tab ${activeTab === 'pdf' ? 'nraft-export-tab--active' : ''}`}
              onClick={() => setActiveTab('pdf')}
            >
              PDF / 列印
            </button>
          </div>
        </div>

        <div class="nraft-modal__body">
          {activeTab === 'markdown' && (
            <div class="nraft-export-markdown-view">
              <p class="nraft-export-desc">
                將此文檔轉換為標準 Markdown，支援所有標題、清單、待辦、代碼塊與嵌套卡片連結。
              </p>
              <textarea
                class="nraft-export-preview-area"
                readOnly
                value={markdownText}
              />
              <div class="nraft-export-actions">
                <button
                  class="nraft-btn nraft-btn--primary"
                  onClick={handleDownloadMarkdown}
                >
                  下載 .md 檔案
                </button>
                <button
                  class="nraft-btn nraft-btn--secondary"
                  onClick={handleCopyMarkdown}
                >
                  複製內容
                </button>
                <button
                  class="nraft-btn nraft-btn--secondary"
                  onClick={() => handleServerExport('zip')}
                >
                  下載 ZIP 封裝包
                </button>
              </div>

              {activeExportPlugins.length > 0 && (
                <div
                  style={{
                    marginTop: '14px',
                    paddingTop: '12px',
                    borderTop: '1px solid rgba(148, 163, 184, 0.2)',
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: '8px',
                  }}
                >
                  {activeExportPlugins.map((action) => (
                    <button
                      key={action.id}
                      type="button"
                      class="nraft-btn nraft-btn--secondary"
                      onClick={() => {
                        void handlePluginExportAction(action);
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}><LineIcon value={action.iconText} size={15} /><span>{action.label}</span></span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'pdf' && (
            <div class="nraft-export-pdf-view">
              <div class="nraft-export-pdf-info">
                <div class="nraft-export-pdf-icon">
                  <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#2563eb" stroke-width="1.8">
                    <polyline points="6 9 6 2 18 2 18 9" />
                    <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
                    <rect x="6" y="14" width="12" height="8" />
                  </svg>
                </div>
                <h3>極致純淨的專業 PDF 導出</h3>
                <p>
                  已為你量身打造專屬列印樣式（自動隱藏所有介面側欄、頂部導航列與編輯按鈕），
                  字體與段落排版媲美專業出版物。
                </p>
                <div class="nraft-export-pdf-steps">
                  <div class="step-item">1. 點擊下方按鈕啟動系統列印對話框</div>
                  <div class="step-item">2. 目的端選擇「另存為 PDF (Save as PDF)」</div>
                  <div class="step-item">3. 即可獲得高品質無雜質的 PDF 文件！</div>
                </div>
              </div>
              <div class="nraft-export-actions" style={{ justifyContent: 'center' }}>
                <button
                  class="nraft-btn nraft-btn--primary nraft-btn--lg"
                  onClick={handlePrintPDF}
                >
                  立即預覽列印 / 另存為 PDF
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
