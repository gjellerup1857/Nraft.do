import { Block, BlockType } from '../types';
import { isSafeMediaUrl } from './inlineMarkdown';

/**
 * 將 Markdown 純文字解析為 Nraft/Nraft 結構化 Block 陣列
 */
export function parseMarkdownToBlocks(markdown: string): Block[] {
  if (!markdown || !markdown.trim()) {
    return [
      {
        id: 'blk-' + Math.random().toString(36).substring(2, 9),
        type: 'paragraph',
        content: '',
      },
    ];
  }

  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  const createId = () => 'blk-' + Math.random().toString(36).substring(2, 9);
  const calcIndent = (leading: string): number => {
    if (!leading) return 0;
    const spaces = leading.replace(/\t/g, '  ').length;
    return Math.min(5, Math.floor(spaces / 2));
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // 1. 代碼區塊 (Code Block): ```lang
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim() || 'javascript';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // 跳過結尾 ```
      blocks.push({
        id: createId(),
        type: 'code',
        content: codeLines.join('\n'),
        meta: { language: lang },
      });
      continue;
    }

    // 2. Markdown 表格 (Table): | col1 | col2 |
    if (trimmed.startsWith('|') && trimmed.endsWith('|') && i + 1 < lines.length) {
      const nextTrimmed = lines[i + 1].trim();
      // 檢查下一行是否為表格分隔線如 |---|---|
      if (nextTrimmed.startsWith('|') && /\|?\s*[-:]+[-| :]*\|?/.test(nextTrimmed)) {
        const splitTableCells = (rowText: string): string[] => {
          const inner = rowText.slice(1, -1);
          const cells: string[] = [];
          let cur = '';
          for (let cIdx = 0; cIdx < inner.length; cIdx++) {
            if (inner[cIdx] === '\\' && inner[cIdx + 1] === '|') {
              cur += '|';
              cIdx++;
            } else if (inner[cIdx] === '|') {
              cells.push(cur.trim());
              cur = '';
            } else {
              cur += inner[cIdx];
            }
          }
          cells.push(cur.trim());
          return cells;
        };

        const headerCells = splitTableCells(trimmed);
        const tableRows: string[][] = [];
        i += 2; // 跳過表頭行與分隔線行

        while (i < lines.length && lines[i].trim().startsWith('|') && lines[i].trim().endsWith('|')) {
          tableRows.push(splitTableCells(lines[i].trim()));
          i++;
        }

        blocks.push({
          id: createId(),
          type: 'table',
          content: '',
          meta: {
            tableHeaders: headerCells,
            tableRows: tableRows.length > 0 ? tableRows : [new Array(headerCells.length).fill('')],
          },
        });
        continue;
      }
    }

    // 3. 待辦清單 (Todo): - [ ] 或 - [x]（支援縮排子待辦）
    const todoMatch = line.match(/^([ \t]*)[-*+]\s+\[([ xX])\]\s*(.*)$/);
    if (todoMatch) {
      const indent = calcIndent(todoMatch[1]);
      const isChecked = todoMatch[2].toLowerCase() === 'x';
      const text = todoMatch[3];
      blocks.push({
        id: createId(),
        type: 'todo',
        content: text,
        meta: indent > 0 ? { checked: isChecked, indent } : { checked: isChecked },
      });
      i++;
      continue;
    }

    // 4. 標題 (Heading): # ~ ######
    const headingMatch = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      const level = Math.min(3, headingMatch[1].length); // Nraft 支援 H1, H2, H3
      const text = headingMatch[2];
      blocks.push({
        id: createId(),
        type: 'heading',
        content: text,
        meta: { level },
      });
      i++;
      continue;
    }

    // 5. 分隔線 (Divider): --- 或 *** 或 ___
    if (/^(\*{3,}|-{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({
        id: createId(),
        type: 'divider',
        content: '',
      });
      i++;
      continue;
    }

    // 5.5 獨立圖片語法 (Image): ![alt](url)（統一以 isSafeMediaUrl 白名單驗證，攔截 //evil.com、javascript:、SVG Data URL）
    const imageMatch = trimmed.match(/^!\[([^\]]*)\]\(([^\s\)]+)(?:\s+"[^"]*")?\)$/);
    if (imageMatch && isSafeMediaUrl(imageMatch[2])) {
      const alt = imageMatch[1].trim();
      blocks.push({
        id: createId(),
        type: 'image',
        content: imageMatch[2],
        ...(alt ? { meta: { alt } } : {}),
      });
      i++;
      continue;
    }

    // 6. 引用 (Quote): >
    if (trimmed.startsWith('>')) {
      const text = trimmed.replace(/^>\s*/, '');
      blocks.push({
        id: createId(),
        type: 'quote',
        content: text,
      });
      i++;
      continue;
    }

    // 7. 有序清單 (Numbered List): 1.（支援縮排子清單）
    const numMatch = line.match(/^([ \t]*)(\d+)\.\s+(.*)$/);
    if (numMatch) {
      const indent = calcIndent(numMatch[1]);
      blocks.push({
        id: createId(),
        type: 'list',
        content: numMatch[3],
        meta: {
          ordered: true,
          orderIndex: parseInt(numMatch[2], 10),
          ...(indent > 0 ? { indent } : {}),
        },
      });
      i++;
      continue;
    }

    // 8. 無序清單 (Bulleted List): - 或 * 或 +（支援縮排子清單）
    const bulletMatch = line.match(/^([ \t]*)[-*+]\s+(.*)$/);
    if (bulletMatch) {
      const indent = calcIndent(bulletMatch[1]);
      blocks.push({
        id: createId(),
        type: 'list',
        content: bulletMatch[2],
        meta: {
          ordered: false,
          ...(indent > 0 ? { indent } : {}),
        },
      });
      i++;
      continue;
    }

    // 9. 空行處理：若前一個已經是空段落則合併跳過，避免整頁充斥空白 block
    if (!trimmed) {
      if (blocks.length > 0 && blocks[blocks.length - 1].content === '') {
        i++;
        continue;
      }
      blocks.push({
        id: createId(),
        type: 'paragraph',
        content: '',
      });
      i++;
      continue;
    }

    // 10. 一般文字段落 (Paragraph)
    blocks.push({
      id: createId(),
      type: 'paragraph',
      content: line,
    });
    i++;
  }

  return blocks.length > 0
    ? blocks
    : [
        {
          id: createId(),
          type: 'paragraph',
          content: '',
        },
      ];
}
