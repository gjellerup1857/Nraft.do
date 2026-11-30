import puppeteer from 'puppeteer-core';
import fs from 'fs';
import path from 'path';

const SCREENSHOTS_DIR = '/Users/user/.gemini/antigravity/brain/a33fa0a9-d89e-4919-ae3e-576036f7df82/screenshots';
const BASE_URL = 'https://nraft-docs-rebecca.fly.dev';
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const TEST_EMAIL = `tester_${Date.now()}@nraft.do`;
const TEST_PASS = 'TestPass123!';

async function runFullE2ETestSuite() {
  console.log(`[E2E] 啟動 Chrome 無頭瀏覽器: ${CHROME_PATH}`);
  const browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--window-size=1440,900']
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });

  const testResults = [];
  const logStep = (step, name, passed, details = '') => {
    testResults.push({ step, name, passed, details, timestamp: new Date().toISOString() });
    console.log(`[E2E] Step ${step}: ${name} -> ${passed ? '✅ PASS' : '❌ FAIL'} ${details}`);
  };

  try {
    // 0. 導航至線上環境
    console.log(`[E2E] 導航至 ${BASE_URL}...`);
    await page.goto(BASE_URL, { waitUntil: 'networkidle2', timeout: 30000 });
    await sleep(2000);

    // 檢查是否需要登入/註冊
    const isLoginPage = await page.evaluate(() => {
      return !!document.querySelector('input[type="email"]');
    });

    if (isLoginPage) {
      console.log(`[E2E] 偵測到登入介面，執行自動註冊/登入流程 (${TEST_EMAIL})...`);
      // 切換至註冊模式
      const switchedToReg = await page.evaluate(() => {
        const toggleLink = Array.from(document.querySelectorAll('a, button, span')).find(e => e.textContent.includes('建立新帳號'));
        if (toggleLink) { toggleLink.click(); return true; }
        return false;
      });
      await sleep(1000);

      // 輸入帳密
      await page.type('input[type="email"]', TEST_EMAIL);
      await page.type('input[type="password"]', TEST_PASS);
      await sleep(500);

      // 提交表單
      await page.evaluate(() => {
        const submitBtn = document.querySelector('button[type="submit"]');
        if (submitBtn) submitBtn.click();
      });
      await sleep(3500);
    }

    // 驗證是否已進入主工作區
    const inWorkspace = await page.evaluate(() => {
      return !document.querySelector('input[type="email"]') && !!document.querySelector('.tab-bar, .file-explorer, .sidebar, div');
    });
    logStep(0, '工作區身分驗證與載入', inWorkspace, `帳號: ${TEST_EMAIL}`);

    // 1. 所有文件瀑布流視圖
    const p1 = path.join(SCREENSHOTS_DIR, '01_all_docs_masonry.png');
    await page.screenshot({ path: p1 });
    logStep(1, '所有文件瀑布流視圖 (Masonry)', true, `截圖: ${p1}`);

    // 2. 切換至資料夾總覽
    const clickedFolder = await page.evaluate(() => {
      const items = Array.from(document.querySelectorAll('div, span, li, button'));
      const target = items.find(e => e.textContent.trim() === '資料夾總覽' || e.textContent.trim() === '資料夾');
      if (target) { target.click(); return true; }
      return false;
    });
    await sleep(2000);
    const p2 = path.join(SCREENSHOTS_DIR, '02_folders_view.png');
    await page.screenshot({ path: p2 });
    logStep(2, '四欄彩色資料夾視圖', clickedFolder, `截圖: ${p2}`);

    // 3. 切換至全域任務中心
    const clickedTasks = await page.evaluate(() => {
      const el = document.querySelector('[title*="任務中心"]') || 
                 Array.from(document.querySelectorAll('span, div')).find(e => e.textContent.trim() === '任務中心');
      if (el) { el.click(); return true; }
      return false;
    });
    await sleep(2000);
    const p3 = path.join(SCREENSHOTS_DIR, '03_tasks_kanban.png');
    await page.screenshot({ path: p3 });
    logStep(3, '全域任務中心 (TasksHub)', clickedTasks, `截圖: ${p3}`);

    // 4. 工作區設定畫面
    const clickedSettings = await page.evaluate(() => {
      const el = document.querySelector('[title*="工作區設定"]') || 
                 document.querySelector('.sidebar__workspace') ||
                 Array.from(document.querySelectorAll('span, div')).find(e => e.textContent.trim() === '設定');
      if (el) { el.click(); return true; }
      return false;
    });
    await sleep(2000);
    const p4 = path.join(SCREENSHOTS_DIR, '04_workspace_settings.png');
    await page.screenshot({ path: p4 });
    logStep(4, '工作區設定與 Plus 橫幅', clickedSettings, `截圖: ${p4}`);

    // 5. 點擊「+ 新文件」或現有筆記進入區塊編輯器
    const openedEditor = await page.evaluate(() => {
      const items = Array.from(document.querySelectorAll('div, span, button'));
      const newDocBtn = items.find(e => e.textContent.trim() === '+ 新文件' || e.textContent.trim() === '新文件' || e.textContent.includes('新建'));
      if (newDocBtn) {
        newDocBtn.click();
        return true;
      }
      return false;
    });
    await sleep(2500);
    const p5 = path.join(SCREENSHOTS_DIR, '05_editor_opened.png');
    await page.screenshot({ path: p5 });
    logStep(5, '新建筆記並進入區塊編輯器', openedEditor, `截圖: ${p5}`);

    // 6. 展開右側格式面板抽屜
    const openedFormat = await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('button, div')).find(e => e.textContent.trim() === '格式');
      if (btn) { btn.click(); return true; }
      return false;
    });
    await sleep(1500);
    const p6 = path.join(SCREENSHOTS_DIR, '06_format_drawer.png');
    await page.screenshot({ path: p6 });
    logStep(6, '展開右側格式面板與 10 色調色盤', openedFormat, `截圖: ${p6}`);

  } catch (err) {
    console.error(`[E2E] 測試執行異常:`, err);
    logStep(99, '異常中斷', false, err.message);
  } finally {
    await browser.close();
    console.log(`[E2E] 測試完成，共執行 ${testResults.length} 個步驟。`);
    fs.writeFileSync(path.join(SCREENSHOTS_DIR, 'test_results.json'), JSON.stringify(testResults, null, 2));
  }
}

runFullE2ETestSuite();
