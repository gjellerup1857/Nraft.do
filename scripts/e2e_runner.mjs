import puppeteer from '../frontend/node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js';
import fs from 'fs';
import path from 'path';

const SCREENSHOTS_DIR = '/Users/user/.gemini/antigravity/brain/a33fa0a9-d89e-4919-ae3e-576036f7df82/screenshots';
const BASE_URL = 'https://nraft-docs-rebecca.fly.dev';
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));

if (!fs.existsSync(SCREENSHOTS_DIR)) {
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
}

async function runE2ETests() {
  console.log(`[E2E] 啟動 Chrome 無頭瀏覽器...`);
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
    // 1. 首頁與所有文件頁面
    console.log(`[E2E] 導航至 ${BASE_URL}...`);
    await page.goto(BASE_URL, { waitUntil: 'networkidle2', timeout: 30000 });
    await sleep(2000);
    const p1 = path.join(SCREENSHOTS_DIR, '01_all_docs_masonry.png');
    await page.screenshot({ path: p1, fullPage: false });
    logStep(1, '所有文件瀑布流加載', true, `截圖保存至 ${p1}`);

    // 2. 切換至資料夾總覽
    const folderNav = await page.$('text/資料夾') || await page.$('text/資料夾總覽');
    if (folderNav) {
      await folderNav.click();
      await sleep(1500);
      const p2 = path.join(SCREENSHOTS_DIR, '02_folders_view.png');
      await page.screenshot({ path: p2 });
      logStep(2, '切換資料夾總覽視圖', true, `截圖保存至 ${p2}`);
    } else {
      logStep(2, '切換資料夾總覽視圖', false, '找不到資料夾總覽按鈕');
    }

    // 3. 切換至全域任務中心
    const tasksNav = await page.$('text/任務');
    if (tasksNav) {
      await tasksNav.click();
      await sleep(1500);
      const p3 = path.join(SCREENSHOTS_DIR, '03_tasks_kanban.png');
      await page.screenshot({ path: p3 });
      logStep(3, '全域任務中心 Kanban', true, `截圖保存至 ${p3}`);
    } else {
      logStep(3, '全域任務中心 Kanban', false, '找不到任務側欄按鈕');
    }

    // 4. 工作區設定
    const settingsTab = await page.$('text/設定') || await page.$('text/工作區設定');
    if (settingsTab) {
      await settingsTab.click();
      await sleep(1500);
      const p4 = path.join(SCREENSHOTS_DIR, '04_workspace_settings.png');
      await page.screenshot({ path: p4 });
      logStep(4, '工作區設定畫面', true, `截圖保存至 ${p4}`);
    } else {
      logStep(4, '工作區設定畫面', false, '找不到設定分頁');
    }

    // 5. 點擊「所有文件」並打開一篇筆記
    const allDocsNav = await page.$('text/所有文件');
    if (allDocsNav) {
      await allDocsNav.click();
      await sleep(1500);
      // 點擊卡片
      const docCard = await page.$('.doc-card, .file-card, [class*="card"]');
      if (docCard) {
        await docCard.click();
        await sleep(2000);
        const p5 = path.join(SCREENSHOTS_DIR, '05_editor_opened.png');
        await page.screenshot({ path: p5 });
        logStep(5, '進入區塊編輯器', true, `截圖保存至 ${p5}`);

        // 嘗試點擊格式按鈕展開右側抽屜
        const formatBtn = await page.$('text/格式');
        if (formatBtn) {
          await formatBtn.click();
          await sleep(1000);
          const p6 = path.join(SCREENSHOTS_DIR, '06_format_drawer.png');
          await page.screenshot({ path: p6 });
          logStep(6, '展開右側格式面板抽屜', true, `截圖保存至 ${p6}`);
        }
      } else {
        logStep(5, '進入區塊編輯器', false, '未找到筆記卡片');
      }
    }

  } catch (err) {
    console.error(`[E2E] 測試執行異常:`, err);
    logStep(99, '異常中斷', false, err.message);
  } finally {
    await browser.close();
    console.log(`[E2E] 測試完成，共執行 ${testResults.length} 個步驟。`);
    fs.writeFileSync(path.join(SCREENSHOTS_DIR, 'test_results.json'), JSON.stringify(testResults, null, 2));
  }
}

runE2ETests();
