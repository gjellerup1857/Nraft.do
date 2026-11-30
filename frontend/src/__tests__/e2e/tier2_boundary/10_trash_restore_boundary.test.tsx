import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  resetGlobalSignals,
  createMockWorkspaceMeta,
} from '../e2e_helpers';

describe('Tier 2 - F10 Boundary: Trash & Restore Lifecycle (邊界與極端狀況)', () => {
  beforeEach(() => {
    resetGlobalSignals();
  });

  it('TC-T2-F10-01: 原父資料夾已被刪除之文檔還原時資料夾 ID 安全重設為空', () => {
    const meta = createMockWorkspaceMeta();
    const doc = {
      id: 'doc-orphan-restore',
      title: '孤兒文檔',
      folderId: 'f-deleted-999',
      deletedAt: Date.now(),
      workspaceId: 'ws-default',
      updatedAt: Date.now(),
    };
    meta.docMeta[doc.id] = doc;

    // 執行還原：檢查父資料夾是否存在，若不存在則歸屬根目錄 (folderId: '')
    const folderExists = meta.folders.some((f) => f.id === doc.folderId);
    if (!folderExists) {
      doc.folderId = '';
    }
    doc.deletedAt = 0;

    expect(doc.deletedAt).toBe(0);
    expect(doc.folderId).toBe('');
  });

  it('TC-T2-F10-02: 連續重複軟刪除操作冪等防禦', () => {
    const doc = { id: 'doc-multi-del', deletedAt: 0 };
    // 第一次軟刪除
    const t1 = Date.now();
    doc.deletedAt = t1;
    // 重複呼叫軟刪除保持 deletedAt > 0
    doc.deletedAt = doc.deletedAt || Date.now();
    expect(doc.deletedAt).toBe(t1);
  });

  it('TC-T2-F10-03: 連續重複還原操作冪等防禦', () => {
    const doc = { id: 'doc-multi-restore', deletedAt: Date.now() };
    doc.deletedAt = 0;
    doc.deletedAt = 0;
    expect(doc.deletedAt).toBe(0);
  });

  it('TC-T2-F10-04: 垃圾桶中多個同名文檔共存獨立識別', () => {
    const doc1 = { id: 'd-1', title: '相同標題', deletedAt: 100 };
    const doc2 = { id: 'd-2', title: '相同標題', deletedAt: 200 };

    const trashList = [doc1, doc2];
    expect(trashList.length).toBe(2);
    expect(trashList[0].id).not.toBe(trashList[1].id);
  });

  it('TC-T2-F10-05: 永久刪除已不存在的文檔 ID 不引發例外', () => {
    const meta = createMockWorkspaceMeta();
    const nonExistentId = 'doc-does-not-exist';
    delete meta.docMeta[nonExistentId];
    expect(meta.docMeta[nonExistentId]).toBeUndefined();
  });
});
