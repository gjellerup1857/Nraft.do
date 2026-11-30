import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ApiService } from '../../../services/api';
import { LocalDocStore } from '../../../services/idb';
import {
  resetGlobalSignals,
  createMockDocument,
  createMockBlock,
} from '../e2e_helpers';

describe('Tier 2 - F9 Boundary: Backend Atomic Persistence & Concurrency (邊界與極端狀況)', () => {
  beforeEach(() => {
    resetGlobalSignals();
    vi.restoreAllMocks();
  });

  it('TC-T2-F9-01: 網路中斷 (Fetch 失敗) 時拋出異常並保留本地快取', async () => {
    const doc = createMockDocument({ id: 'doc-offline-boundary', title: '斷網快取文檔' });
    await LocalDocStore.putDoc(doc);

    globalThis.fetch = vi.fn().mockRejectedValue(new Error('Failed to fetch'));

    await expect(ApiService.saveDoc('ws-default', doc)).rejects.toThrow('Failed to fetch');
    // 本地快取仍完整存在
    const cached = await LocalDocStore.getDoc('doc-offline-boundary');
    expect(cached?.title).toBe('斷網快取文檔');
  });

  it('TC-T2-F9-02: 伺服器回傳 500 內部錯誤時拋出具體錯誤訊息', async () => {
    const doc = createMockDocument({ id: 'doc-err-500' });
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ error: 'POSIX Atomic Lock Conflict' }),
    });

    await expect(ApiService.saveDoc('ws-default', doc)).rejects.toThrow(/POSIX Atomic Lock Conflict|500/);
  });

  it('TC-T2-F9-03: 超大文檔 (1,000 個區塊) 序列化與儲存正常處理', async () => {
    const hugeBlocks = Array.from({ length: 1000 }, (_, i) =>
      createMockBlock({ content: `段落內容項目 ${i} - ${'x'.repeat(100)}` })
    );
    const hugeDoc = createMockDocument({ id: 'doc-huge', blocks: hugeBlocks });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ code: 0, data: hugeDoc }),
    });
    globalThis.fetch = fetchMock;

    const saved = await ApiService.saveDoc('ws-default', hugeDoc);
    expect(saved.blocks.length).toBe(1000);
  });

  it('TC-T2-F9-04: 伺服器回傳 401 拒絕授權時正確處理', async () => {
    const doc = createMockDocument({ id: 'doc-unauth' });
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ error: 'Unauthorized token expired' }),
    });

    await expect(ApiService.saveDoc('ws-default', doc)).rejects.toThrow(/Unauthorized|401/);
  });

  it('TC-T2-F9-05: quickCreateDoc 建立空標題文件時回傳新文檔', async () => {
    const newDoc = createMockDocument({ id: 'doc-quick', title: '' });
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ code: 0, data: newDoc }),
    });

    const res = await ApiService.quickCreateDoc('ws-default', '');
    expect(res.id).toBe('doc-quick');
  });
});
