import { describe, it, expect } from 'vitest';
import { parseMarkdownToBlocks } from './markdownParser';

describe('parseMarkdownToBlocks', () => {
  it('應正確解析各種層級的標題', () => {
    const md = '# 一級標題\n## 二級標題\n### 三級標題';
    const blocks = parseMarkdownToBlocks(md);
    expect(blocks).toHaveLength(3);
    expect(blocks[0].type).toBe('heading');
    expect(blocks[0].content).toBe('一級標題');
    expect(blocks[0].meta?.level).toBe(1);

    expect(blocks[1].type).toBe('heading');
    expect(blocks[1].content).toBe('二級標題');
    expect(blocks[1].meta?.level).toBe(2);

    expect(blocks[2].type).toBe('heading');
    expect(blocks[2].content).toBe('三級標題');
    expect(blocks[2].meta?.level).toBe(3);
  });

  it('應正確解析待辦事項', () => {
    const md = '- [ ] 未完成任務\n- [x] 已完成任務';
    const blocks = parseMarkdownToBlocks(md);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].type).toBe('todo');
    expect(blocks[0].content).toBe('未完成任務');
    expect(blocks[0].meta?.checked).toBe(false);

    expect(blocks[1].type).toBe('todo');
    expect(blocks[1].content).toBe('已完成任務');
    expect(blocks[1].meta?.checked).toBe(true);
  });

  it('應正確解析 Markdown 表格為 table 區塊', () => {
    const md = `| 標題 A | 標題 B | 標題 C |
| --- | --- | --- |
| 資料 1 | 資料 2 | 資料 3 |
| 資料 4 | 資料 5 | 資料 6 |`;

    const blocks = parseMarkdownToBlocks(md);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe('table');
    expect(blocks[0].meta?.tableHeaders).toEqual(['標題 A', '標題 B', '標題 C']);
    expect(blocks[0].meta?.tableRows).toEqual([
      ['資料 1', '資料 2', '資料 3'],
      ['資料 4', '資料 5', '資料 6'],
    ]);
  });

  it('應正確解析代碼塊與引用', () => {
    const md = '```typescript\nconsole.log("hello");\n```\n> 這是引言文字';
    const blocks = parseMarkdownToBlocks(md);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].type).toBe('code');
    expect(blocks[0].content).toBe('console.log("hello");');
    expect(blocks[0].meta?.language).toBe('typescript');

    expect(blocks[1].type).toBe('quote');
    expect(blocks[1].content).toBe('這是引言文字');
  });

  it('應正確解析分隔線', () => {
    const md = '---';
    const blocks = parseMarkdownToBlocks(md);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe('divider');
  });
});
