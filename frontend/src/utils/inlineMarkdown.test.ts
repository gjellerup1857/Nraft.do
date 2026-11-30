import { describe, it, expect } from 'vitest';
import {
  renderInlineMarkdown,
  serializeDomToMarkdown,
  escapeHtml,
  isSafeInlineUrl,
  isSafeMediaUrl,
} from './inlineMarkdown';

describe('inlineMarkdown 工具函式測試', () => {
  it('TC-MD-01: HTML 特殊字元安全轉義，防禦 XSS 腳本注入', () => {
    const raw = '<script>alert("XSS")</script>&"\'';
    const escaped = escapeHtml(raw);
    expect(escaped).toBe('&lt;script&gt;alert(&quot;XSS&quot;)&lt;/script&gt;&amp;&quot;&#39;');
    expect(renderInlineMarkdown('<img src=x onerror=alert(1)>')).not.toContain('<img');
  });

  it('TC-MD-02: 粗體語法 **text** 與 __text__ 正確轉換為 <strong> 標籤', () => {
    const res1 = renderInlineMarkdown('這是 **自然語言查詢** 功能');
    expect(res1).toContain('<strong class="nraft-inline-bold">自然語言查詢</strong>');

    const res2 = renderInlineMarkdown('支援 __雙底線加粗__ 模式');
    expect(res2).toContain('<strong class="nraft-inline-bold">雙底線加粗</strong>');
  });

  it('TC-MD-03: 斜體語法 *text* 與 _text_ 正確轉換為 <em> 標籤', () => {
    const res1 = renderInlineMarkdown('這是 *斜體文字* 測試');
    expect(res1).toContain('<em class="nraft-inline-italic">斜體文字</em>');

    const res2 = renderInlineMarkdown('這是 _底線斜體_ 測試');
    expect(res2).toContain('<em class="nraft-inline-italic">底線斜體</em>');
  });

  it('TC-MD-04: 刪除線 ~~text~~ 正確轉換為 <del> 標籤', () => {
    const res = renderInlineMarkdown('舊版功能 ~~已廢棄~~ 請改用新版');
    expect(res).toContain('<del class="nraft-inline-del">已廢棄</del>');
  });

  it('TC-MD-05: 行內代碼 `code` 正確轉換且保護代碼內部符號不被重複解析', () => {
    const res = renderInlineMarkdown('請查看 `README.md` 與 `**CONTRACT-report-v2.md**`');
    expect(res).toContain('<code class="nraft-inline-code">README.md</code>');
    expect(res).toContain('<code class="nraft-inline-code">**CONTRACT-report-v2.md**</code>');
    // 代碼內的 ** 不應被轉成 strong
    expect(res).not.toContain('<strong class="nraft-inline-bold">CONTRACT-report-v2.md</strong>');
  });

  it('TC-MD-06: 文字高亮 ==mark== 正確轉換為 <mark> 標籤', () => {
    const res = renderInlineMarkdown('請特別注意 ==重要指標== 的異動');
    expect(res).toContain('<mark class="nraft-inline-mark">重要指標</mark>');
  });

  it('TC-MD-07: 超連結 [文字](url) 正確轉換為 <a> 標籤且帶安全屬性', () => {
    const res = renderInlineMarkdown('參考 [Google](https://google.com) 搜尋引擎');
    expect(res).toContain('<a class="nraft-inline-link" href="https://google.com" target="_blank" rel="noopener noreferrer">Google</a>');
  });

  it('TC-MD-08: 雙向連結與標籤語法正確解析', () => {
    const res = renderInlineMarkdown('關聯文件 @[PRD規格書](doc-123) 與 #技術架構');
    expect(res).toContain('<span class="nraft-mention-chip" contenteditable="false" data-doc-id="doc-123" data-doc-title="PRD規格書">@PRD規格書</span>');
    expect(res).toContain('<span class="nraft-tag-chip" contenteditable="false" data-tag="技術架構">#技術架構</span>');
  });

  it('TC-MD-09: serializeDomToMarkdown 能將 DOM 正確雙向還原為 Markdown 字串', () => {
    const div = document.createElement('div');
    div.innerHTML = '這是 <strong>加粗文字</strong>、<em>斜體</em> 與 <code>code()</code>';
    const serialized = serializeDomToMarkdown(div);
    expect(serialized).toBe('這是 **加粗文字**、*斜體* 與 `code()`');
  });

  it('TC-MD-10 (#9-2): isSafeInlineUrl 與 isSafeMediaUrl 嚴格攔截 //evil.com、javascript:、vbscript: 與 data:text/html', () => {
    expect(isSafeInlineUrl('https://example.com/a?b=1')).toBe(true);
    expect(isSafeInlineUrl('http://localhost:3000/doc')).toBe(true);
    expect(isSafeInlineUrl('mailto:team@example.com')).toBe(true);
    expect(isSafeInlineUrl('#section-1')).toBe(true);
    expect(isSafeInlineUrl('/docs/123')).toBe(true);
    expect(isSafeInlineUrl('//evil.com/phish')).toBe(false);
    expect(isSafeInlineUrl('/\\evil.com')).toBe(false);
    expect(isSafeInlineUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeInlineUrl('vbscript:msgbox(1)')).toBe(false);
    expect(isSafeInlineUrl('data:text/html,<script>alert(1)</script>')).toBe(false);

    expect(isSafeMediaUrl('https://cdn.example.com/pic.png')).toBe(true);
    expect(isSafeMediaUrl('/api/v1/attachments/1')).toBe(true);
    expect(isSafeMediaUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
    expect(isSafeMediaUrl('//evil.com/x.png')).toBe(false);
    expect(isSafeMediaUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeMediaUrl('data:text/html;base64,PHNjcmlwdD4=')).toBe(false);
    expect(isSafeMediaUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);

    expect(renderInlineMarkdown('[惡意](//evil.com/x)')).not.toContain('<a ');
    expect(renderInlineMarkdown('[惡意](javascript:alert(1))')).not.toContain('<a ');
  });

  it('TC-MD-11 (#9-6): 連結與提及屬性受佔位保護不被格式正則撕裂，且行內代碼 $$ 不被吞沒', () => {
    const html1 = renderInlineMarkdown('[文章](https://example.com/~u1/~u2) 與 ~~刪除~~');
    expect(html1).toContain('href="https://example.com/~u1/~u2"');
    expect(html1).toContain('<del class="nraft-inline-del">刪除</del>');

    const html2 = renderInlineMarkdown('[連結](https://a.com?b=1==2) 與 ==高亮==');
    expect(html2).toContain('href="https://a.com?b=1==2"');
    expect(html2).toContain('<mark class="nraft-inline-mark">高亮</mark>');

    const html3 = renderInlineMarkdown('@[專案*v2*](doc-1) 與 *斜體*');
    expect(html3).toContain('data-doc-title="專案*v2*"');
    expect(html3).toContain('<em class="nraft-inline-italic">斜體</em>');

    const html4 = renderInlineMarkdown('執行 `echo $$` 與 `$$x$$`');
    expect(html4).toContain('<code class="nraft-inline-code">echo $$</code>');
    expect(html4).toContain('<code class="nraft-inline-code">$$x$$</code>');

    // 連結與評論內部的粗體/斜體/刪除線/高亮必須完整渲染，同時 href 與 data-comment-id 屬性仍受保護
    const html5 = renderInlineMarkdown('[**粗體連結** 與 *斜體*](https://example.com/~u1/~u2)');
    expect(html5).toContain(
      '<a class="nraft-inline-link" href="https://example.com/~u1/~u2" target="_blank" rel="noopener noreferrer"><strong class="nraft-inline-bold">粗體連結</strong> 與 <em class="nraft-inline-italic">斜體</em></a>'
    );

    const html6 = renderInlineMarkdown('@{cmt:c_1|**粗體評論** 與 ==高亮==} 與 _斜體_');
    expect(html6).toContain(
      '<mark class="nraft-inline-comment" data-comment-id="c_1"><strong class="nraft-inline-bold">粗體評論</strong> 與 <mark class="nraft-inline-mark">高亮</mark></mark>'
    );
    expect(html6).toContain('<em class="nraft-inline-italic">斜體</em>');
  });

  it('TC-MD-12 (#9-14): 日期晶片與成員晶片支援雙向序列化與還原', () => {
    const div = document.createElement('div');
    div.innerHTML =
      '排程 <span class="nraft-mention-chip nraft-date-chip" contenteditable="false" data-date="2026-11-25" data-date-label="今天">今天</span> 指派給 <span class="nraft-mention-chip nraft-member-chip" contenteditable="false" data-member="u-1" data-member-label="Alice">@Alice</span>';
    const md = serializeDomToMarkdown(div);
    expect(md).toBe('排程 @{date:2026-11-25|今天} 指派給 @{member:u-1|Alice}');

    const restored = renderInlineMarkdown(md);
    expect(restored).toContain('data-date="2026-11-25"');
    expect(restored).toContain('data-date-label="今天"');
    expect(restored).toContain('data-member="u-1"');
    expect(restored).toContain('data-member-label="Alice"');
  });
});
