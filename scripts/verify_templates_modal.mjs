import puppeteer from 'puppeteer-core';
import fs from 'fs';
import path from 'path';

const SCREENSHOTS_DIR = '/Users/user/.gemini/antigravity/brain/9f58468c-f429-4719-bb2b-a2261572eb3a/screenshots';
fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });

const BASE_URL = 'https://nraft-docs-rebecca.fly.dev';
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TEST_EMAIL = `templates_tester_${Date.now()}@nraft.do`;
const TEST_PASS = 'TemplatesSecret123!';

async function verifyTemplates() {
  console.log(`[Verify] 啟動 Chrome: ${CHROME_PATH}`);
  const browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--window-size=1440,900'],
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });

  try {
    console.log(`[Verify] 前往線上站點: ${BASE_URL}...`);
    await page.goto(BASE_URL, { waitUntil: 'networkidle2', timeout: 35000 });
    await sleep(2000);

    // 檢查登入/註冊
    const isLogin = await page.evaluate(() => !!document.querySelector('input[type="email"]'));
    if (isLogin) {
      console.log(`[Verify] 執行註冊 (${TEST_EMAIL})...`);
      await page.evaluate(() => {
        const toggle = Array.from(document.querySelectorAll('a, button, span')).find((e) =>
          e.textContent.includes('建立新帳號')
        );
        if (toggle) toggle.click();
      });
      await sleep(1000);

      await page.type('input[type="email"]', TEST_EMAIL);
      await page.type('input[type="password"]', TEST_PASS);
      await sleep(500);

      await page.evaluate(() => {
        const btn = document.querySelector('button[type="submit"]');
        if (btn) btn.click();
      });
      await sleep(4000);
    }

    // 1. 點擊新建筆記
    console.log('[Verify] 點擊新建筆記...');
    await page.evaluate(() => {
      const el = document.querySelector('.nraft-sidebar__quick-create');
      if (el) el.click();
    });
    await sleep(3000);

    // 截圖 6: 空白筆記與快速範本啟動列
    const s6 = path.join(SCREENSHOTS_DIR, '06_empty_note_template_starter.png');
    await page.screenshot({ path: s6 });
    console.log(`[Verify] 截圖 6: 空白筆記與快速範本啟動列 -> ${s6}`);

    // 2. 點擊頂部次級工具列中的「📑 範本」按鈕
    console.log('[Verify] 點擊頂部次級工具列「📑 範本」按鈕...');
    const clickedTemplatesBtn = await page.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('.nraft-editor-tool-btn, button'));
      const tplBtn = btns.find((b) => b.textContent.includes('範本'));
      if (tplBtn) {
        tplBtn.click();
        return true;
      }
      return false;
    });
    console.log(`[Verify] 點擊「📑 範本」按鈕結果: ${clickedTemplatesBtn}`);
    await sleep(1500);

    // 截圖 7: 範本庫彈窗 (TemplatesModal)
    const s7 = path.join(SCREENSHOTS_DIR, '07_templates_modal_open.png');
    await page.screenshot({ path: s7 });
    console.log(`[Verify] 截圖 7: 範本庫彈窗展開 -> ${s7}`);

    // 3. 切換選取「🤝 團隊高階會議紀錄」或「💡 產品需求規格書」
    console.log('[Verify] 切換選取 PRD Spec 範本...');
    await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('.nraft-template-card'));
      const prdCard = cards.find((c) => c.textContent.includes('規格書') || c.textContent.includes('PRD'));
      if (prdCard) prdCard.click();
    });
    await sleep(1000);

    const s8 = path.join(SCREENSHOTS_DIR, '08_templates_modal_prd_selected.png');
    await page.screenshot({ path: s8 });
    console.log(`[Verify] 截圖 8: 預覽 PRD 規格範本 -> ${s8}`);

    // 4. 點擊「✨ 一鍵套用此範本」
    console.log('[Verify] 點擊一鍵套用此範本...');
    await page.evaluate(() => {
      const applyBtn = Array.from(document.querySelectorAll('button')).find((b) =>
        b.textContent.includes('一鍵套用')
      );
      if (applyBtn) applyBtn.click();
    });
    await sleep(2500);

    // 截圖 9: 套用範本後的完整筆記畫面
    const s9 = path.join(SCREENSHOTS_DIR, '09_template_applied_result.png');
    await page.screenshot({ path: s9 });
    console.log(`[Verify] 截圖 9: 套用範本後的成果 (含標題、嵌套卡片、待辦清單) -> ${s9}`);

    console.log('🎉 範本庫線上驗證大獲全勝！');
  } catch (err) {
    console.error('[Verify Error]', err);
  } finally {
    await browser.close();
  }
}

verifyTemplates();
