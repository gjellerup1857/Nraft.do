import { h } from 'preact';
import { useState, useRef } from 'preact/hooks';
import { ApiService } from '../../services/api';
import { LoaderIcon } from '../Common/LineIcons';

export interface AttachmentUploadMeta {
  id: string;
  fileName: string;
  fileSize: number;
  contentType: string;
  fileData?: string; // Base64 本機持久化備援
}

interface AttachmentUploaderProps {
  wsId?: string;
  onUploaded: (meta: AttachmentUploadMeta) => void;
}

export function formatFileSize(bytes: number | string): string {
  const n = typeof bytes === 'string' ? parseFloat(bytes) : bytes;
  if (isNaN(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = n;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 10 || idx === 0 ? Math.round(val) : Math.round(val * 10) / 10} ${units[idx]}`;
}

export function AttachmentUploader({ wsId, onUploaded }: AttachmentUploaderProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const processFile = async (file: File) => {
    if (!file) return;
    setIsUploading(true);
    setErrorMsg(null);

    try {
      // 讀取 Base64 作為本機離線持久化與下載保障
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(new Error('檔案讀取失敗'));
        reader.readAsDataURL(file);
      });

      let attachmentId = `att-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
      let serverFileName = file.name;
      let serverFileSize = file.size;
      let serverContentType = file.type || 'application/octet-stream';

      // 嘗試透過後端 API 上傳持久化
      if (wsId) {
        try {
          const res = await ApiService.uploadAttachment(wsId, file);
          if (res && res.id) {
            attachmentId = res.id;
            serverFileName = res.fileName || file.name;
            serverFileSize = res.fileSize || file.size;
            serverContentType = res.contentType || file.type;
          }
        } catch (serverErr) {
          console.warn('[AttachmentUploader] 後端上傳未響應，啟用本地持久化備援:', serverErr);
        }
      }

      onUploaded({
        id: attachmentId,
        fileName: serverFileName,
        fileSize: serverFileSize,
        contentType: serverContentType,
        fileData: base64Data,
      });
    } catch (err: any) {
      console.error('[AttachmentUploader] 上傳失敗:', err);
      setErrorMsg(err.message || '上傳失敗，請重試');
    } finally {
      setIsUploading(false);
    }
  };

  const handleFileChange = (e: Event) => {
    const input = e.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      processFile(input.files[0]);
    }
  };

  const handleDragOver = (e: DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      processFile(e.dataTransfer.files[0]);
    }
  };

  return (
    <div
      class={`nraft-attachment-uploader${isDragging ? ' nraft-attachment-uploader--dragging' : ''}${isUploading ? ' nraft-attachment-uploader--loading' : ''}`}
      onClick={() => !isUploading && fileInputRef.current?.click()}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        style={{ display: 'none' }}
        onChange={handleFileChange}
      />
      <div class="nraft-attachment-uploader__content">
        <span class="nraft-attachment-uploader__icon">
          {isUploading ? <LoaderIcon size={22} class="nraft-spin" /> : ''}
        </span>
        <div class="nraft-attachment-uploader__text">
          <span class="nraft-attachment-uploader__title">
            {isUploading ? '正在上傳與同步檔案...' : '點擊或拖曳檔案至此上傳附件'}
          </span>
          <span class="nraft-attachment-uploader__hint">
            支援所有格式文件、圖片、壓縮檔（本機真實持久化與下載）
          </span>
          {errorMsg && <span class="nraft-attachment-uploader__error">{errorMsg}</span>}
        </div>
      </div>
    </div>
  );
}
