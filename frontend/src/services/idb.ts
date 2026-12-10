import { Document, DocSnapshot } from '../types';

const DB_NAME = 'NraftClientDB';
const DB_VERSION = 2;
const STORE_NAME = 'documents_cache';
const SNAPSHOTS_STORE = 'document_snapshots';

export class LocalDocStore {
  private static dbPromise: Promise<IDBDatabase> | null = null;
  private static memDocs: Map<string, Document> = new Map();
  private static memSnapshots: Map<string, DocSnapshot[]> = new Map();

  private static isIdbSupported(): boolean {
    return typeof window !== 'undefined' && typeof indexedDB !== 'undefined';
  }

  private static getDB(): Promise<IDBDatabase> {
    if (!this.isIdbSupported()) {
      return Promise.reject(new Error('IndexedDB not supported in current environment'));
    }
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
            store.createIndex('updatedAt', 'updatedAt', { unique: false });
          }
          if (!db.objectStoreNames.contains(SNAPSHOTS_STORE)) {
            const snapStore = db.createObjectStore(SNAPSHOTS_STORE, { keyPath: 'id' });
            snapStore.createIndex('docId', 'docId', { unique: false });
            snapStore.createIndex('timestamp', 'timestamp', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return this.dbPromise;
  }

  public static async putDoc(doc: Document): Promise<void> {
    if (!this.isIdbSupported()) {
      this.memDocs.set(doc.id, doc);
      return Promise.resolve();
    }
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(doc);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  public static async putBatch(docs: Document[]): Promise<void> {
    if (!this.isIdbSupported()) {
      for (const d of docs) {
        this.memDocs.set(d.id, d);
      }
      return Promise.resolve();
    }
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const d of docs) {
        store.put(d);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  public static async getDoc(id: string): Promise<Document | null> {
    if (!this.isIdbSupported()) {
      return Promise.resolve(this.memDocs.get(id) || null);
    }
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  public static async getAllDocs(): Promise<Document[]> {
    if (!this.isIdbSupported()) {
      return Promise.resolve(Array.from(this.memDocs.values()));
    }
    try {
      const db = await this.getDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return Promise.resolve([]);
    }
  }

  public static async deleteDoc(id: string): Promise<void> {
    if (!this.isIdbSupported()) {
      this.memDocs.delete(id);
      return Promise.resolve();
    }
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // 清除超過指定天數（如 3 天）的快取
  public static async pruneExpiredDocs(days = 3): Promise<number> {
    const db = await this.getDB();
    const threshold = Date.now() - days * 24 * 60 * 60 * 1000;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const index = store.index('updatedAt');
      const range = IDBKeyRange.upperBound(threshold);
      let count = 0;

      const cursorReq = index.openCursor(range);
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          store.delete(cursor.primaryKey);
          count++;
          cursor.continue();
        } else {
          resolve(count);
        }
      };
      cursorReq.onerror = () => reject(cursorReq.error);
    });
  }

  // 清除本地快取中已不在伺服器 workspaceMeta.docMeta 內的孤兒文檔或假任務
  public static async pruneRemovedWorkspaceDocs(workspaceId: string, validDocIds: Set<string>): Promise<number> {
    try {
      const db = await this.getDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        let count = 0;

        const cursorReq = store.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor) {
            const doc = cursor.value as Document | undefined;
            const docId = String(cursor.primaryKey);
            const isFakeSeedTask = docId === 'doc-task-inbox-1' || docId === 'doc-task-inbox-2';
            const belongsToWs = !doc?.workspaceId || doc.workspaceId === workspaceId;
            if (isFakeSeedTask || (belongsToWs && !validDocIds.has(docId))) {
              store.delete(cursor.primaryKey);
              count++;
            }
            cursor.continue();
          } else {
            resolve(count);
          }
        };
        cursorReq.onerror = () => reject(cursorReq.error);
      });
    } catch {
      return 0;
    }
  }

  // ==========================================
  // 文件版本歷史快照 (Doc Snapshots) 儲存庫
  // ==========================================
  public static async putSnapshot(snapshot: DocSnapshot): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(SNAPSHOTS_STORE, 'readwrite');
      tx.objectStore(SNAPSHOTS_STORE).put(snapshot);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  public static async getSnapshots(docId: string): Promise<DocSnapshot[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(SNAPSHOTS_STORE, 'readonly');
      const store = tx.objectStore(SNAPSHOTS_STORE);
      const index = store.index('docId');
      const req = index.getAll(IDBKeyRange.only(docId));
      req.onsuccess = () => {
        const res = (req.result || []) as DocSnapshot[];
        res.sort((a, b) => b.timestamp - a.timestamp);
        resolve(res);
      };
      req.onerror = () => reject(req.error);
    });
  }

  public static async deleteSnapshot(id: string): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(SNAPSHOTS_STORE, 'readwrite');
      tx.objectStore(SNAPSHOTS_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  public static async clearAll(): Promise<void> {
    this.memDocs.clear();
    this.memSnapshots.clear();
    try {
      const db = await this.getDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction([STORE_NAME, SNAPSHOTS_STORE], 'readwrite');
        tx.objectStore(STORE_NAME).clear();
        tx.objectStore(SNAPSHOTS_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // ignore in non-browser test env
    }
  }
}
