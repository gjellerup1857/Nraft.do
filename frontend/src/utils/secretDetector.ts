import { Block, Document } from '../types';

export interface SecretFinding {
  ruleId: string;
  label: string;
  blockIndex: number; // -1 表示文件標題
  maskedSnippet: string;
}

interface SecretRule {
  id: string;
  label: string;
  regex: RegExp;
}

const SECRET_RULES: SecretRule[] = [
  {
    id: 'jwt-token',
    label: 'JWT 工作階段憑證',
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b/g,
  },
  {
    id: 'browser-session-cmd',
    label: '瀏覽器工作階段憑證設定指令',
    regex:
      /\b(?:localStorage|sessionStorage)\.setItem\s*\(\s*['"`][^'"`]*(?:token|auth|session|jwt|nraft|secret|key)[^'"`]*['"`]\s*,\s*['"`][^'"`]{8,}['"`]\s*\)/gi,
  },
  {
    id: 'cookie-assign-cmd',
    label: 'Cookie 工作階段設定指令',
    regex:
      /\bdocument\.cookie\s*=\s*['"`][^'"`\n]*(?:session|token|auth|sid|jwt|csrf|nraft)[^'"`\n]*=[^'"`\n]{6,}['"`]/gi,
  },
  {
    id: 'http-auth-header',
    label: 'HTTP Authorization Bearer 憑證',
    regex: /\bAuthorization\s*[:=]\s*['"]?Bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  },
  {
    id: 'http-cookie-header',
    label: 'HTTP Cookie／Set-Cookie 憑證標頭',
    regex:
      /\b(?:Set-Cookie|Cookie)\s*:\s*[^\n;]*(?:session|token|auth|sid|jwt|connect\.sid|JSESSIONID|PHPSESSID)=[^\s;,'"]{6,}/gi,
  },
  {
    id: 'curl-cookie-or-auth',
    label: 'curl 憑證請求指令',
    regex:
      /\bcurl\b[^\n]*(?:(?:-H|--header)\s+['"][^'"]*(?:Authorization|Cookie|X-API-Key)[^'"]{8,}['"]|(?:-b|--cookie)\s+['"][^'"]{8,}['"])/gi,
  },
  {
    id: 'api-key-prefix',
    label: '雲端／AI API 金鑰',
    regex:
      /\b(?:sk-or-v1-[A-Za-z0-9]{16,}|sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|xox[baprs]-[A-Za-z0-9-]{14,})\b/g,
  },
  {
    id: 'private-key-pem',
    label: '私密金鑰 (PEM Private Key)',
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  {
    id: 'env-secret-assign',
    label: '環境變數憑證／密鑰設定指令',
    regex:
      /\b(?:export\s+|set\s+)?[A-Z0-9_]*(?:JWT_SECRET|SECRET_ACCESS_KEY|ACCESS_TOKEN|SESSION_TOKEN|AUTH_TOKEN|API_KEY|PRIVATE_KEY|COOKIE|PASSWORD)\s*=\s*['"]?[A-Za-z0-9._~+/=:-]{10,}['"]?/g,
  },
];

function maskValue(raw: string): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (clean.length <= 8) return '••••••••';
  const head = clean.slice(0, 4);
  const tail = clean.slice(-2);
  return `${head}••••${tail}`;
}

/**
 * 將命中的敏感片段進行嚴格遮罩，僅保留指令結構關鍵字與前後極短提示，絕不重貼完整明文憑證。
 */
export function maskSensitiveSnippet(matched: string): string {
  let out = matched.replace(/\s+/g, ' ').trim();

  // 1. JWT 完整遮罩
  out = out.replace(
    /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}\b/g,
    (m) => `eyJ••••.${m.slice(-3)}`
  );

  // 2. localStorage / sessionStorage 第二參數值遮罩
  out = out.replace(
    /(\.(?:setItem)\s*\(\s*['"`][^'"`]+['"`]\s*,\s*['"`])([^'"`]+)(['"`]\s*\))/gi,
    (_m, p1, val, p3) => `${p1}${maskValue(val)}${p3}`
  );

  // 3. Bearer Token 值遮罩
  out = out.replace(
    /(Bearer\s+)([A-Za-z0-9._~+/=-]{6,})/gi,
    (_m, p1, val) => `${p1}${maskValue(val)}`
  );

  // 4. key=value 或 Header: value 遮罩
  out = out.replace(
    /((?:cookie|session|token|auth|sid|jwt|secret|key|password)[^=:\n]{0,24}\s*[:=]\s*['"`]?)([^\s;,'"`]{6,})/gi,
    (_m, p1, val) => `${p1}${maskValue(val)}`
  );

  // 5. 常見前綴金鑰遮罩
  out = out.replace(
    /\b((?:sk-or-v1-|sk-proj-|sk-live-|sk-test-|sk-|gh[pousr]_|github_pat_|AKIA|AIza|xox[baprs]-))([A-Za-z0-9_-]{6,})\b/g,
    (_m, prefix, rest) => `${prefix}••••${rest.slice(-2)}`
  );

  // 6. 防禦兜底：若仍殘留長高熵 token 段，強制遮罩
  out = out.replace(/[A-Za-z0-9+/_=-]{16,}/g, (seg) => maskValue(seg));

  if (out.length > 72) {
    return `${out.slice(0, 69)}...`;
  }
  return out;
}

function pushNonEmptyString(parts: string[], val: unknown): void {
  if (typeof val === 'string' && val.trim()) {
    parts.push(val);
  }
}

function pushTableGridStrings(parts: string[], gridLike: unknown): void {
  if (!Array.isArray(gridLike)) return;
  for (const row of gridLike) {
    if (Array.isArray(row)) {
      for (const cell of row) {
        pushNonEmptyString(parts, cell);
      }
    }
  }
}

function extractBlockSearchableText(block: Block): string {
  const parts: string[] = [];
  pushNonEmptyString(parts, block.content);
  const meta = block.meta as Record<string, unknown> | undefined;
  if (meta) {
    // 表格表頭與列資料（涵蓋 tableHeaders/tableRows 及舊版 tableData/rows）
    if (Array.isArray(meta.tableHeaders)) {
      for (const header of meta.tableHeaders) {
        pushNonEmptyString(parts, header);
      }
    }
    pushTableGridStrings(parts, meta.tableRows);
    pushTableGridStrings(parts, meta.tableData);
    pushTableGridStrings(parts, meta.rows);

    // 看板標題、欄位標題與卡片標題／描述
    pushNonEmptyString(parts, meta.kanbanTitle);
    if (Array.isArray(meta.kanbanColumns)) {
      for (const col of meta.kanbanColumns) {
        if (!col || typeof col !== 'object') continue;
        const colObj = col as Record<string, unknown>;
        pushNonEmptyString(parts, colObj.title);
        if (Array.isArray(colObj.cards)) {
          for (const card of colObj.cards) {
            if (!card || typeof card !== 'object') continue;
            const cardObj = card as Record<string, unknown>;
            pushNonEmptyString(parts, cardObj.title);
            pushNonEmptyString(parts, cardObj.description);
          }
        }
      }
    }

    // 連結卡片、子文件卡片與程式碼欄位
    pushNonEmptyString(parts, meta.code);
    pushNonEmptyString(parts, meta.url);
    pushNonEmptyString(parts, meta.linkTitle);
    pushNonEmptyString(parts, meta.linkDescription);
    pushNonEmptyString(parts, meta.cardTitle);
    pushNonEmptyString(parts, meta.cardExcerpt);
  }
  return parts.join('\n');
}

function scanTextForSecrets(text: string, blockIndex: number, seenKeys: Set<string>, out: SecretFinding[]) {
  if (!text || text.length < 10) return;

  for (const rule of SECRET_RULES) {
    rule.regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = rule.regex.exec(text)) !== null) {
      const masked = maskSensitiveSnippet(match[0]);
      const dedupeKey = `${rule.id}:${blockIndex}:${masked}`;
      if (!seenKeys.has(dedupeKey)) {
        seenKeys.add(dedupeKey);
        out.push({
          ruleId: rule.id,
          label: rule.label,
          blockIndex,
          maskedSnippet: masked,
        });
      }
      if (out.length >= 10) return;
    }
  }
}

/**
 * 掃描文件標題與所有區塊內容，偵測疑似工作階段憑證、設定指令或 API 金鑰。
 * 純前端防呆檢測，絕不修改文件內容，且回傳摘要均已完成遮罩處理。
 */
export function detectDocumentSecrets(doc: Pick<Document, 'title' | 'blocks'> | null | undefined): SecretFinding[] {
  if (!doc) return [];
  const findings: SecretFinding[] = [];
  const seenKeys = new Set<string>();

  if (typeof doc.title === 'string' && doc.title.trim()) {
    scanTextForSecrets(doc.title, -1, seenKeys, findings);
  }

  const blocks = Array.isArray(doc.blocks) ? doc.blocks : [];
  for (let i = 0; i < blocks.length && findings.length < 10; i++) {
    const text = extractBlockSearchableText(blocks[i]);
    if (text) {
      scanTextForSecrets(text, i, seenKeys, findings);
    }
  }

  return findings;
}
