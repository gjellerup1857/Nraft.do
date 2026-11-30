import { describe, it, expect, beforeEach } from 'vitest';
import { Block } from '../../src/types';
import { createMockBlock } from '../test_helpers';

// 依據 PROJECT.md Interface Contracts 中的 HistorySnapshot 契約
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
      this.undoStack.shift(); // FIFO 丟棄最舊記錄
    }
    // 深拷貝 blocks 確保狀態隔離
    this.undoStack.push({
      title: snapshot.title,
      blocks: JSON.parse(JSON.stringify(snapshot.blocks)),
      focusInfo: snapshot.focusInfo,
    });
    this.redoStack = []; // 新操作清空 redo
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

describe('Tier 1 - F10: Undo/Redo 歷史堆疊機制 (Undo / Redo History Stack)', () => {
  let history: DocumentHistoryManager;

  beforeEach(() => {
    history = new DocumentHistoryManager();
  });

  it('TC-F10-01: 正確記錄編輯快照至 undoStack', () => {
    const s1: HistorySnapshot = {
      title: '初始標題',
      blocks: [createMockBlock({ content: '內容 1' })],
    };
    history.pushState(s1);

    expect(history.undoStack.length).toBe(1);
    expect(history.undoStack[0].title).toBe('初始標題');
  });

  it('TC-F10-02: 執行 Undo 能正確彈出前一狀態並將目前狀態移入 redoStack', () => {
    const s1: HistorySnapshot = {
      title: '狀態 1',
      blocks: [createMockBlock({ content: 'A' })],
    };
    const s2: HistorySnapshot = {
      title: '狀態 2',
      blocks: [createMockBlock({ content: 'B' })],
    };

    history.pushState(s1);

    const reverted = history.undo(s2);
    expect(reverted).not.toBeNull();
    expect(reverted?.title).toBe('狀態 1');
    expect(reverted?.blocks[0].content).toBe('A');

    expect(history.redoStack.length).toBe(1);
    expect(history.redoStack[0].title).toBe('狀態 2');
  });

  it('TC-F10-03: 執行 Redo 能重做並恢復至未來狀態', () => {
    const s1: HistorySnapshot = { title: '1', blocks: [createMockBlock({ content: '1' })] };
    const s2: HistorySnapshot = { title: '2', blocks: [createMockBlock({ content: '2' })] };

    history.pushState(s1);
    history.undo(s2);

    const redone = history.redo(s1);
    expect(redone).not.toBeNull();
    expect(redone?.title).toBe('2');
    expect(redone?.blocks[0].content).toBe('2');
  });

  it('TC-F10-04: 產生新編輯操作時自動清空 redoStack', () => {
    const s1: HistorySnapshot = { title: '1', blocks: [] };
    const s2: HistorySnapshot = { title: '2', blocks: [] };
    const s3: HistorySnapshot = { title: '3', blocks: [] };

    history.pushState(s1);
    history.undo(s2);
    expect(history.redoStack.length).toBe(1);

    // 新動作
    history.pushState(s3);
    expect(history.redoStack.length).toBe(0);
  });

  it('TC-F10-05: 堆疊達到上限 50 筆時，依 FIFO 原則移除最舊記錄', () => {
    for (let i = 0; i < 55; i++) {
      history.pushState({
        title: `標題 ${i}`,
        blocks: [createMockBlock({ content: `${i}` })],
      });
    }

    expect(history.undoStack.length).toBe(50);
    // 最舊的 0~4 應該已被移出，最早的應為 '標題 5'
    expect(history.undoStack[0].title).toBe('標題 5');
    expect(history.undoStack[49].title).toBe('標題 54');
  });

  it('TC-F10-06: 歷史快照能正確保存與還原游標焦點資訊 (focusInfo)', () => {
    const snapshotWithFocus: HistorySnapshot = {
      title: '含游標文件',
      blocks: [createMockBlock({ content: '段落內容' })],
      focusInfo: {
        blockIndex: 0,
        cursorOffset: 3,
      },
    };

    history.pushState(snapshotWithFocus);
    const restored = history.undo({
      title: '當前修改',
      blocks: [],
    });

    expect(restored?.focusInfo).toEqual({
      blockIndex: 0,
      cursorOffset: 3,
    });
  });
});
