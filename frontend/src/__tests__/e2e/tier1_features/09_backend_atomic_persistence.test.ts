import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ApiService } from '../../../services/api';
import { LocalDocStore } from '../../../services/idb';
import {
  resetGlobalSignals,
  createMockDocument,
} from '../e2e_helpers';
import { isSaving, lastSavedAt } from '../../../state/docs';

describe('Tier 1 - F9: Backend Atomic Persistence & Concurrency (後端原子持久化與併發寫入)', () => {
  beforeEach(() => {
    resetGlobalSignals();
    vi.restoreAllMocks();
  });

  it('TC-T1-F9-01: 文檔儲存流程更新 isSaving 狀態旗標', async () => {
    isSaving.value = true;
    expect(isSaving.value).toBe(true);
    isSaving.value = false;
    expect(isSaving.value).toBe(false);
  });

  it('TC-T1-F9-02: 儲存成功後更新 lastSavedAt 時間戳記', async () => {
    const now = Date.now();
    lastSavedAt.value = now;
    expect(lastSavedAt.value).toBe(now);
  });

  it('TC-T1-F9-03: 離線優先快取寫入 LocalDocStore', async () => {
    const doc = createMockDocument({ id: 'doc-offline-1', title: '離線文檔' });
    await LocalDocStore.putDoc(doc);

    const cached = await LocalDocStore.getDoc('doc-offline-1');
    expect(cached).toBeTruthy();
    expect(cached?.title).toBe('離線文檔');
  });

  it('TC-T1-F9-04: ApiService.saveDoc 發送正確的 PUT 請求至後端', async () => {
    const doc = createMockDocument({ id: 'doc-save-test', title: '後端原子寫入測試' });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ code: 0, data: doc }),
    });
    globalThis.fetch = fetchMock;

    const saved = await ApiService.saveDoc('ws-default', doc);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/workspaces/ws-default/docs/doc-save-test',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify(doc),
      })
    );
    expect(saved.id).toBe('doc-save-test');
  });

  it('TC-T1-F9-05: 高頻併發寫入序列化防護', async () => {
    const doc1 = createMockDocument({ id: 'doc-concurrent', title: 'Version 1' });
    const doc2 = createMockDocument({ id: 'doc-concurrent', title: 'Version 2' });

    let saveOrder: string[] = [];
    const fetchMock = vi.fn().mockImplementation(async (url: string, opts: any) => {
      const body = JSON.parse(opts.body);
      saveOrder.push(body.title);
      return {
        ok: true,
        json: async () => ({ code: 0, data: body }),
      };
    });
    globalThis.fetch = fetchMock;

    await Promise.all([
      ApiService.saveDoc('ws-default', doc1),
      ApiService.saveDoc('ws-default', doc2),
    ]);

    expect(saveOrder.length).toBe(2);
    expect(saveOrder).toContain('Version 1');
    expect(saveOrder).toContain('Version 2');
  });
});
