import { describe, it, expect, beforeEach } from 'vitest';
import { Block } from '../../src/types';
import { createMockBlock } from '../test_helpers';

interface HistorySnapshot {
  title: string;
  blocks: Block[];
  focusInfo?: {
    blockIndex: number;
    cursorOffset?: number;
  };
}

class DocumentHistoryManager {
  public undoStack: HistorySnapshot[] = [];
  public redoStack: HistorySnapshot[] = [];
  private readonly maxStackSize = 50;

  pushState(snapshot: HistorySnapshot) {
    if (this.undoStack.length >= this.maxStackSize) {
      this.undoStack.shift();
    }
    this.undoStack.push({
      title: snapshot.title,
      blocks: JSON.parse(JSON.stringify(snapshot.blocks)),
      focusInfo: snapshot.focusInfo,
    });
    this.redoStack = [];
  }

  undo(current: HistorySnapshot): HistorySnapshot | null {
    if (this.undoStack.length === 0) return null;
    const prev = this.undoStack.pop()!;
    this.redoStack.push({
      title: current.title,
      blocks: JSON.parse(JSON.stringify(current.blocks)),
      focusInfo: current.focusInfo,
    });
    return prev;
  }

  redo(current: HistorySnapshot): HistorySnapshot | null {
    if (this.redoStack.length === 0) return null;
    const next = this.redoStack.pop()!;
    this.undoStack.push({
      title: current.title,
      blocks: JSON.parse(JSON.stringify(current.blocks)),
      focusInfo: current.focusInfo,
    });
    return next;
  }
}

describe('Tier 2 - F10 邊界: Undo/Redo 歷史堆疊極端情境 (Undo / Redo History Edge Cases)', () => {
  let history: DocumentHistoryManager;

  beforeEach(() => {
    history = new DocumentHistoryManager();
  });

  it('TC-F10-E01: 當 undoStack 為空時執行 Undo 安全返回 null，不拋出例外', () => {
    const current: HistorySnapshot = { title: '初始', blocks: [] };
    const res = history.undo(current);
    expect(res).toBeNull();
  });

  it('TC-F10-E02: 當 redoStack 為空時執行 Redo 安全返回 null', () => {
    const current: HistorySnapshot = { title: '初始', blocks: [] };
    const res = history.redo(current);
    expect(res).toBeNull();
  });

  it('TC-F10-E03: 快照進行深拷貝隔離，外部後續修改 blocks 不污染堆疊中的歷史紀錄', () => {
    const myBlocks = [createMockBlock({ content: '原始版本' })];
    history.pushState({ title: 'v1', blocks: myBlocks });

    // 外部修改原物件
    myBlocks[0].content = '被竄改的資料';

    const current: HistorySnapshot = { title: 'v2', blocks: [] };
    const restored = history.undo(current);

    expect(restored?.blocks[0].content).toBe('原始版本');
  });

  it('TC-F10-E04: 支援 500 個大量區塊的快照存儲與復原', () => {
    const largeBlocks: Block[] = [];
    for (let i = 0; i < 500; i++) {
      largeBlocks.push(createMockBlock({ id: `b-${i}`, content: `第 ${i} 行內容` }));
    }

    history.pushState({ title: '大量區塊文件', blocks: largeBlocks });

    const restored = history.undo({ title: '空', blocks: [] });
    expect(restored?.blocks.length).toBe(500);
    expect(restored?.blocks[499].content).toBe('第 499 行內容');
  });

  it('TC-F10-E05: 連續交替 10 次 Undo 與 Redo 狀態精確對齊', () => {
    const v1: HistorySnapshot = { title: 'v1', blocks: [createMockBlock({ content: '1' })] };
    const v2: HistorySnapshot = { title: 'v2', blocks: [createMockBlock({ content: '2' })] };

    history.pushState(v1);

    let cur = v2;
    for (let i = 0; i < 10; i++) {
      const prev = history.undo(cur);
      expect(prev?.title).toBe('v1');
      cur = prev!;

      const next = history.redo(cur);
      expect(next?.title).toBe('v2');
      cur = next!;
    }
  });
});
