# Nraft.do 職涯資產庫與 AI 履歷引擎插件（`career-asset-vault`）設計文件

* **Author:** gjellerup1857
* **Status:** Proposed
* **Date:** 2026-12-15

--------------------------------------------------------------------------------

## Overview

本設計在現行私有 `Nraft.do` 單一倉庫內，以**嚴格目錄隔離與明確 `HostBridge` 介面契約**的方式，實作兩層原生擴充：

1. **宿主插件底座擴充（`N-1`～`N-5`）**：補齊 `Nraft.do` 現有插件系統的應用型工作台能力——將已實作於 `Sidebar.tsx` 的「插件」可收合區塊接通動態已啟用清單、在主畫布與頁籤列新增透過 Preact `lazy()` 按需載入的 `plugin` 視圖、在插件市場開關前加入後端資格守門（Entitlement Gate）、擴充共用 AI 層的 JSON Schema 結構化輸出與雙軌計量器（`ai_structured.go`），以及建立編輯器通用區塊標記協議（`Block.meta.pluginMarks[pluginId]`）與獨立磁碟沙箱（`data/workspaces/{ws}/plugins/{pluginId}/`）。
2. **職涯資產庫原生插件本體（`career-asset-vault`，`P-1`～`P-10`）**：作為首款進駐上述底座的商業付費插件，將使用者日常在筆記、週報與待辦詳情中記錄的工作內容、專案指標與數據截圖，透過 `/+職涯資產庫` 區塊標記與「AI 提名 ＋ 人類拍板」沉澱為結構化、可版本化、具隱私分級與單向筆記溯源的職業資產庫（Single Source of Truth）；求職時依職缺 URL（含純文字貼上備援）或常駐角色模板，按需編譯為原生文字層 ATS PDF（`@media print`）、104／1111 分段複製卡與預留 W3C VC 2.0／LER 欄位的 JSON Resume。

為縮短 MVP 驗證付費意願的週期，本階段維持全倉私有與單一容器部署；透過將全部插件業務程式碼收斂於獨立目錄並禁止反向侵入核心筆記本模組，同時為 v1.1+ 的「主體開源剝離」與「第三方審核上架外部插件協議」保留清晰切割線。

## The Problem

1. **使用者側（職涯素材散落、履歷重工與 AI 幻覺）**：使用者平時在 Nraft.do 的日常工作筆記、週報與任務詳情中留下大量專案細節與數據截圖，但求職時仍須人工跨文件翻找、重新改寫 STAR 描述並針對不同平台（104、1111、Cake、英文 ATS）與職缺反覆調整格式；直接丟給通用 AI 對話視窗常出現未經查證的數字編造、缺乏從履歷回查原始筆記的證據鏈，也容易誤將受 NDA 限制的內部數據寫入公開履歷。
2. **產品與工程側（快速驗證商業需求 vs. 避免污染核心筆記本）**：
   * `Nraft.do` 目前的插件系統僅支援靜態內建微件、宣告式斜線範本與單向 Webhook，尚不具備「獨立資料儲存、獨立主畫布工作台、啟用資格計費與通用區塊標記」能力。
   * 若直接把履歷相關欄位硬塞進主文件 JSON、主 `index.sqlite` 或在「`+ 新增文件`」彈窗加塞專屬資料夾，會讓未安裝或關閉插件的一般用戶承受介面阻力、孤兒資料夾與主 Bundle 膨脹；反之，若在商業需求尚未驗證前就急於拆分雙倉庫與跨服務微服務協議，會把 MVP 大半開發資源消耗在跨服務授權與雙邊維運，延誤上線驗證。

**解法核心**：採用**同倉庫嚴格邊界隔離的原生插件架構**。宿主只增加與領域無關的通用能力（`N-1`～`N-5`）；插件本體全部收斂於獨立前／後端目錄與獨立 SQLite 沙箱（`vault.sqlite`），前端採 `lazy()` 動態載入，關閉插件時不載入程式碼、不顯示徽章、不更動核心筆記本任何文件與資料夾結構。

## Goals

* **零侵入日常心流與關閉零殘留**：使用者可在任意筆記中透過 `/+職涯資產庫` 或區塊右鍵寫入 `Block.meta.pluginMarks["career-asset-vault"]` 標記素材，無需切換頁面或建立專屬實體資料夾；關閉插件時，側邊欄項目、斜線選單、區塊徽章與主畫布分頁即時卸載，主 Bundle 體積不受插件工作台影響，原筆記資料與資料夾結構維持不變。
* **單倉庫內的強邊界模組化（為未來開源剝離鋪路）**：後端插件程式碼收斂於 `backend/internal/plugins/careervault/`（僅透過明確定義的宿主介面存取工作區權限、AI 結構化輸出、SSRF 抓取與 R2 備份），前端收斂於 `frontend/src/plugins/career-asset-vault/`；不在主 `docs/*.json` 或主 `index.sqlite` 新增任何職涯領域專屬欄位，所有資產與模板存於獨立 `data/workspaces/{ws}/plugins/career-asset-vault/vault.sqlite` 並隨 `R2Queue` 同步備份。
* **啟用資格守門與雙軌 AI 結構化提煉**：於插件市場啟用開關前經後端檢查授權資格（`trial` / `pro_managed` / `byok_license`）；複用現有 `AIHandler.resolveAIConfig` 擴充 JSON Schema 結構化輸出（`ai_structured.go`），有填寫 BYOK 金鑰時免扣點直通、未填時以平台託管金鑰經 `AIQuotaGuard` 原子扣點、無額度或離線時降級純手動建立資產與套用靜態模板。
* **「AI 提名 ＋ 人類拍板」與零幻覺履歷編譯**：勾選提煉池支援依 `source_hash` 區分「新標記／已修改（預設勾選）」與「已提煉未變動（預設不勾選）」，對缺少量化數據的草稿提供 1 句追問並於入庫拍板隱私等級（`private_only`、`anonymized`、`public_ready`）；依職缺 URL（複用 SSRF 防護並附純文字備援）或常駐角色模板生成履歷時，後端強制過濾 `private_only` 並校驗每條輸出必須綁定有效 `asset_id`。
* **多平台可直接投遞輸出與完整溯源回滾**：提供 3 套原生文字層 ATS PDF 排版（瀏覽器 `@media print`，不依賴後端 Chromium）、104／1111 分段字數統計與一鍵複製卡、預留 W3C VC 2.0／LER 欄位的 JSON Resume 匯出；每筆資產保存 `{ docId, blockId, contentSha256 }` 單向溯源（可一鍵跳回原筆記區塊）與 append-only 不可變版本快照。
* **同機資源護欄（保護現有 Fly.io 主站穩定性）**：針對同進程運行 `vault.sqlite`、多模態截圖提煉與外部職缺抓取建立明確的資源與併發限制（連線閒置關閉、單次請求大小與超時上限、工作區刪除時同步關閉並清理插件沙箱與 R2 物件），避免單一插件操作拖垮主站。

## Non-Goals

* **本階段不進行 `Nraft.do` 主倉庫開源公開與雙倉庫拆分**：整倉維持私有，專注驗證第一個付費插件的留存與付費轉換；主體開源剝離與獨立私有插件倉安排於 v1.1+。
* **本階段不建置第三方開發者外部插件協議、遠端執行沙箱（iframe / 外部服務）與上架審核後台**：第三方開發與平台團隊代碼審核上架販售流程延後至 v1.1+（待商業模式驗證後，將本設計的 `HostBridge` 介面往外暴露為標準外部協議）。
* **本階段不實作完整金流收單、發票與分潤清結算系統**：MVP 先完成後端授權方案欄位（`trial` / `pro_managed` / `byok_license`）與託管點數原子扣減閘門；第三方金流串接（如 Stripe / 藍新）另案實作。
* **明確延後至 v1.1+ 的插件進階功能**：語音錄音附件自動轉錄提煉、串接 Cloudflare Pages 發布證據型線上作品集，以及企業或人力銀行加密簽章背書（`L4_attested` / DID 實作）。
* **不實作專屬插件資料夾與「`+ 新增文件`」建檔類型選擇彈窗**：避免破壞日常筆記建立流暢度與單一 `folderId` 限制。

## Open Questions

* **Question 1（Fly.io 正式環境記憶體升規時機）**：現行 `fly.toml` 為 256MB RAM 單實例。本設計於程式層已加入 `vault.sqlite` 閒置自動關閉、併發上限與圖片／HTML 大小硬限制，但同進程同時承載主站與插件多模態請求在多人同時操作時仍有 OOM 風險；正式對外販售前是否同步將 `fly.toml` 升規至 `memory_mb = 512`？（可於實作壓測後最終定案。）

## Critical User Journeys (CUJs)

### CUJ 1：資格檢核啟用、側欄收納與關閉插件零殘留

* **Given**：使用者已登入 Nraft.do 工作區，左側邊欄「收藏」正下方已存在預設收起（`>`）的「插件」區塊，但尚未啟用 `career-asset-vault`。
* **When**：使用者開啟插件市場並切換啟用 `career-asset-vault` → 前端呼叫後端資格守門端點驗證授權（試用／付費／BYOK 授權）→ 驗證通過後展開左欄「插件」（`^`）點擊進入工作台；隨後使用者返回市場關閉該插件開關。
* **Then**：
  * 啟用未通過資格驗證時，開關維持關閉並顯示明確授權提示，不掛載任何 UI 或斜線指令。
  * 啟用通過後，左欄「插件」清單顯示「職涯資產庫」，點擊後以 `lazy()` 載入並開啟主畫布插件分頁；編輯器 `/` 斜線選單與區塊右鍵新增標記動作。
  * 關閉開關後，左欄清單、斜線選單、筆記內標記徽章與開啟中的插件分頁立即卸載；核心筆記本所有文件、資料夾與未關閉之頁籤保持原狀且無任何殘留。

### CUJ 2：日常筆記 `/+職涯資產庫` 標記、按需勾選與「AI 提名 ＋ 人類拍板」入庫

* **Given**：使用者已啟用 `career-asset-vault`，正在日常專案筆記或待辦詳情子頁撰寫段落並插入一張包含業績數據的截圖。
* **When**：使用者在該文字與截圖區塊輸入 `/+職涯資產庫`（或由區塊右鍵選單標記），之後進入「職涯資產庫 → 近期素材勾選池」，檢視系統自動勾選的「新標記／原文已修改」項目並取消勾選不欲提煉的段落，觸發 AI 批次提煉；對缺乏數據的草稿回答 1 句量化追問、選擇隱私等級（`private_only` / `anonymized` / `public_ready`）並拍板入庫。
* **Then**：
  * 標記寫入對應區塊的 `Block.meta.pluginMarks["career-asset-vault"]` 並顯示可移除徽章，存檔時背景將標記索引與內容 `source_hash` 寫入該工作區 `vault.sqlite`，不彈出阻斷式視窗。
  * 若工作區已設定 BYOK 金鑰，呼叫 `ai_structured.go` 免扣點直通；未設定 BYOK 時透過平台託管金鑰於扣點檢查通過後原子扣減額度；無可用金鑰或離線時降級為純手動建立資產卡。
  * 拍板入庫後寫入 `career_assets`、FTS5 索引與第 1 筆不可變 `asset_revisions` 快照，並保留 `{ docId, blockId, contentSha256 }` 溯源指標；使用者忽略的候選區塊透過 `source_hash` 去重，在原文修改前不再重複提名；點擊溯源連結可直接跳回原始筆記並定位該區塊。

### CUJ 3：職缺客製編譯零幻覺履歷、常駐模板維護與多平台匯出

* **Given**：使用者已在職涯資產庫維護多筆經歷、專案、技能與證照資產（含 1 筆 `private_only` 機密專案與多筆 `anonymized` / `public_ready` 資產）。
* **When**：使用者於「職缺客製」貼上目標職缺 URL（若目標網站阻擋爬蟲則改貼職缺純文字）生成客製履歷並另存為該職缺模板，亦手動新增一份常駐角色模板；隨後切換 3 套版型預覽並執行「匯出 ATS PDF」、「複製 104 / 1111 分段欄位」與「匯出 JSON Resume」。
* **Then**：
  * 後端複用 SSRF 防護擷取職缺 `JobPosting` JSON-LD 與正文拆解技能需求；生成履歷草稿時強制排除全部 `private_only` 資產，並由 Go 後端驗證每一條生成的履歷項目皆綁定真實存在的 `asset_id`（拒絕未綁定來源之編造條目）。
  * ATS PDF 透過瀏覽器原生 `@media print` 專用列印視圖輸出具備可選取複製之純文字層（且不破壞主站筆記列印樣式）；104／1111 分段卡即時顯示字數統計並支援單擊複製；JSON Resume 匯出合法 JSON 且包含預留的 W3C VC 2.0／LER 欄位。

### CUJ 4：工作區刪除與資產版本回滾安全閉環

* **Given**：使用者在某個非預設根工作區中啟用了 `career-asset-vault` 並建立多筆資產與版本修訂，之後修改某筆資產的成果數字，最後決定透過「工作區設定 → Danger Zone」永久刪除該工作區。
* **When**：使用者先對該筆資產執行版本回滾，確認回復至先前版本；其後永久刪除該非預設工作區。
* **Then**：
  * 版本回滾從 `asset_revisions` 還原指定快照並寫入新版本遞增序號，原歷史紀錄維持 append-only 不可篡改。
  * 永久刪除工作區時，後端 `DeleteWorkspace` 同步關閉該工作區的 `vault.sqlite` 連線，隨工作區目錄一併移除本地插件沙箱檔，並於 R2 清理前綴中移除對應雲端備份，絕不殘留跨區孤兒檔案或鎖定磁碟句柄。

## Technical Plan (Architecture)

### 1. 系統邊界與分層架構（單倉庫嚴格單向依賴）

為確保關閉插件零殘留，同時為 v1.1+ 主體開源與插件拆倉保留乾淨切面，全系統採**單向依賴**：宿主只暴露領域無關的通用介面（`HostBridge` 與前端宣告式擴充點），`career-asset-vault` 業務碼完全收斂於獨立前後端目錄，核心筆記模組（`doc.go`、`sqlite_index.go`、`BlockEditor.tsx` 主流程）絕不 import 任何 `careervault` 套件或符號。

```text
+------------------------------------------------------------------------------+
| Frontend (Preact 10 + @preact/signals, Single Bundle + Lazy Plugin Chunk)    |
|                                                                              |
|  [Sidebar.tsx]  ──展開已啟用清單──> [app.tsx: activeView='plugin']            |
|  [SlashMenu / BlockContextMenu / BlockItem]                                  |
|       └── 僅讀寫通用 Block.meta.pluginMarks[pluginId]（關閉即隱藏徽章）       |
|  [PluginMarketplaceSection] ──啟用前──> Entitlement Gate API                 |
|  [WorkspaceSettings Danger Zone] ──刪除前查詢殘留點數並警示                  |
|                                                                              |
|  ============ lazy() 動態分塊邊界（關閉插件不載入） ============             |
|  frontend/src/plugins/career-asset-vault/                                    |
|    ├── CareerVaultHub.tsx (勾選提煉池 / 資產庫 / 職缺客製 / 模板庫)          |
|    ├── ResumePrintView.tsx (三版型 @media print 原生文字層 ATS PDF)          |
|    └── careerVaultApi.ts (僅呼叫 /api/v1/workspaces/{ws}/plugins/career-*)   |
+------------------------------------------------------------------------------+
                                      | HTTPS + JWT + WorkspaceAccessMiddleware
+------------------------------------------------------------------------------+
| Backend (Go chi/v5, Single Binary)                                           |
|                                                                              |
|  [Host Layer: internal/handler & internal/storage]                           |
|    ├── WorkspaceAccessMiddleware (owner/editor 寫入、viewer 唯讀/受限)       |
|    ├── PluginHandler (啟閉狀態、Entitlement Gate、Trial 防重刷)              |
|    ├── AIHandler + ai_structured.go (resolveAIConfig + KeySource + JSON)     |
|    ├── LinkPreviewHandler (共用 SSRF SafeHTTPClient 抓取工具)                |
|    ├── DocHandler.SaveDoc ──非同步鉤子──> PluginDocSavedHook(wsID, doc)      |
|    └── WorkspaceHandler.DeleteWorkspace ──> CloseWorkspacePluginStores(wsID) |
|                                                                              |
|  ============ HostBridge 介面邊界（禁止反向依賴宿主私有狀態） ============   |
|  backend/internal/plugins/careervault/                                       |
|    ├── bridge.go (定義 HostBridge 介面，由 main.go 注入轉接器)               |
|    ├── sqlite_store.go (vault.sqlite + FTS5 + 閒置 TTL 回收 + VACUUM INTO)   |
|    ├── service.go (勾選池、STAR 提煉、零幻覺 asset_id 校驗、職缺解析)        |
|    └── handler.go (HTTP 路由掛載於 /plugins/career-asset-vault/*)            |
+------------------------------------------------------------------------------+
       |                                        |
       v                                        v
[Local Disk Volume]                     [Cloudflare R2 via R2Queue]
data/workspaces/{ws}/                   users/{owner}/workspaces/{ws}/
  ├── meta.json & docs/*.json             ├── meta.json & docs/*.json
  ├── index.sqlite (宿主主索引)            └── plugins/career-asset-vault/
  └── plugins/career-asset-vault/               └── vault.sqlite (原子快照)
        └── vault.sqlite (獨立沙箱)
```

### 2. 宿主插件底座擴充設計（`N-1`～`N-5`）

#### N-1：側邊欄「插件」動態清單接通
* 沿用 [Sidebar.tsx](../../frontend/src/components/Layout/Sidebar.tsx) 既有的可收合「插件」外殼（預設收起 `>`、點擊轉 `^`、可上下拖拉高度）。
* 在 `PluginCatalogItem` 新增可選欄位 `surfaceKind?: 'workspace_app' | 'tool'`（預設 `'tool'`）。
* 展開清單僅顯示「已安裝且 `enabled === true`」的插件：
  * `surfaceKind === 'workspace_app'`（如 `career-asset-vault`）：點擊後設定 `activePluginId.value = plugin.id`、`activeView.value = 'plugin'`，並同步於頁籤列開啟／聚焦對應插件分頁。
  * `surfaceKind === 'tool'`：點擊後直接開啟工作區設定並定位至插件市場該插件參數設定區。

#### N-2：主畫布插件分頁容器與 `lazy()` 動態載入
* 擴充 `frontend/src/state/ui.ts`：`ActiveView` 新增 `'plugin'`、新增 `activePluginId = signal<string | null>(null)`、`AppTab.type` 新增 `'plugin'`（附帶 `pluginId?: string`）。
* 在 `frontend/src/plugins/registry.ts` 維護應用型插件的 `lazy(() => import(...))` 載入映射；[app.tsx](../../frontend/src/app.tsx) 於 `effectiveView === 'plugin'` 時依 `activePluginId` 透過 `<Suspense>` 動態掛載工作台，未啟用插件時完全不下載插件 JS/CSS 分塊。
* 當使用者在插件市場關閉該插件，或切換工作區至未啟用該插件的空間時，自動關閉該插件分頁並切回 `explorer`，徹底卸載元件實例與記憶體狀態。

#### N-3：啟用資格守門（Entitlement Gate）與防重刷試用機制
* **歸屬模型（工作區級儲存 + 帳號級防重刷）**：
  * 插件授權方案與點數餘額（`plugin_entitlement`）存於各工作區的 `vault.sqlite`，隨工作區生命週期備份與清理。
  * 為防止同帳號新建多個工作區無限重刷免費試用，於 `model.User`（`users.json`）新增 `ClaimedPluginTrials map[string]int64`（`json:"claimedPluginTrials,omitempty"`，記錄 `pluginId -> claimedAtMs`）。
* **啟用流程**：
  1. 使用者在 [PluginMarketplaceSection.tsx](../../frontend/src/components/Settings/PluginMarketplaceSection.tsx) 切換啟用需要授權的插件（`requiresEntitlement: true`）時，先呼叫 `POST /api/v1/workspaces/{ws}/plugins/{pluginId}/activate`。
  2. 後端於工作區寫鎖與 `updateUsersLocked` 協調下查核該工作區 `plugin_entitlement`：
     * 若已有有效 `pro_managed` / `byok_license` 或仍有試用餘額：直接放行。
     * 若為首次啟用且 `user.ClaimedPluginTrials[pluginId]` 尚未領取：原子寫入帳號試用領取時間戳並於該工作區建立初始試用額度（如 `plan_tier = 'trial'`, `managed_credits_left = 20`），放行啟用。
     * 若帳號已於他處領過試用且當前工作區無有效授權：檢查當前工作區是否已填寫有效 BYOK 金鑰；若未填寫且無授權則回傳 `402 Payment Required` 與明確狀態碼（`TRIAL_ALREADY_CLAIMED` / `LICENSE_REQUIRED`），前端保持開關關閉並提示授權或填寫 BYOK。
* **刪除工作區點數警示**：於 [WorkspaceSettings.tsx](../../frontend/src/components/Settings/WorkspaceSettings.tsx) 展開 Danger Zone 刪除確認面板前，呼叫 `GET /api/v1/workspaces/{ws}/plugins/career-asset-vault/entitlement`；若 `managed_credits_left > 0` 或具付費方案，明確於確認視窗內警示「此工作區尚有 N 點託管 AI 點數，刪除後將一併失效」。

#### N-4：雙軌 AI 結構化輸出與點數計量器（`ai_structured.go`）
* 擴充 [ai.go](../../backend/internal/handler/ai.go) 的 `resolvedAIConfig`，新增明確來源欄位 `KeySource string`（`"byok"` | `"managed_env"` | `"none"`），於 `resolveAIConfig` 解析三層金鑰時同步標記：
  * 請求自帶或工作區 `meta.Settings.AIKey` 非空 → `KeySource = "byok"`；
  * 回退至伺服器環境變數 `AI_API_KEY` / `OPENROUTER_API_KEY`（且通過既有 `isTrustedEnvKeyBaseURL` 防盜刷驗證）→ `KeySource = "managed_env"`；
  * 皆無 → `KeySource = "none"`。
* 新增 `backend/internal/handler/ai_structured.go`，暴露 `ExecuteStructuredJSON(ctx, r, wsID, StructuredAIRequest) (StructuredAIResult, error)`：
  * 支援文字＋受限圖片（Vision）多模態輸入、強制設定 `response_format`（OpenAI/OpenRouter/Gemini 結構化 JSON Schema 模式）並以 Go `json.Unmarshal` + 必要欄位驗證器二次解析。
  * **雙軌扣點狀態機（防超扣與防白嫖）**：
    1. `KeySource == "byok"`：**免扣點直通**（回傳 `billingMode: "byok"`）。
    2. `KeySource == "managed_env"`：呼叫上游 LLM 前先經 `AIQuotaGuard` 於 SQLite 單一交易內執行條件預扣（`UPDATE plugin_entitlement SET managed_credits_left = managed_credits_left - ? WHERE workspace_id = ? AND managed_credits_left >= ?`）；若受影響列數為 0 立即回傳 `402` 拒絕；**若上游 LLM 呼叫逾時、網路錯誤或回應無法解析為合法 JSON，立即執行補償交易退還該筆預扣點數**。
    3. `KeySource == "none"`：回傳結構化降級代碼 `AI_UNAVAILABLE_MANUAL_ONLY`，前端切換為純手動表單與靜態模板編輯（不報白屏或未捕獲例外）。

#### N-5：通用區塊標記協議與工作區沙箱生命週期
* **區塊資料結構**：沿用既有 `Block.Meta`（`map[string]interface{}`），不改動主 `Document` 頂層欄位；約定命名空間：
  ```json
  {
    "pluginMarks": {
      "career-asset-vault": {
        "markedAt": 1765770000000,
        "contentHash": "sha256-hex"
      }
    }
  }
  ```
* **前端標記入口**：
  * [SlashMenu.tsx](../../frontend/src/components/Editor/SlashMenu.tsx) 擴充 `pluginAction: 'mark_block'`：啟用支援區塊標記的插件時，於 `/` 選單注入 `/+職涯資產庫`（關鍵字支援 `+`、插件名與 ID），選擇後為當前區塊寫入 `Block.meta.pluginMarks[pluginId]` 並清除觸發詞。
  * `BlockContextMenu.tsx` 同步新增「標記至 [已啟用插件]」與「取消標記」選項。
  * `BlockItem.tsx` 檢查 `block.meta?.pluginMarks`：僅當對應 `pluginId` 在當前工作區 `isPluginActive(pluginId) === true` 時渲染輕量可點擊移除徽章；**插件關閉時完全不渲染徽章**，使用者視覺與編輯零殘留。
* **後端存檔鉤子與刪除清理鉤子**：
  * `DocHandler.SaveDoc` 成功落盤並釋放工作區鎖後，非同步通知已註冊的 `PluginDocSavedHook(wsID, docSnapshot)`（僅於該工作區已啟用該插件時執行），將最新帶 `pluginMarks` 的區塊寫入／更新／移除於 `vault.sqlite` 的 `source_marks` 表。
  * `WorkspaceHandler.DeleteWorkspace` 於關閉主 `index.sqlite` 的同一步驟呼叫 `CloseWorkspacePluginStores(dataDir, wsID)` 關閉所有插件 SQLite 句柄；隨後 `os.RemoveAll(wsDir)` 與 `DeleteKeysByPrefix("users/{owner}/workspaces/{wsID}")` 自動連同本地與 R2 雲端的 `plugins/career-asset-vault/vault.sqlite` 一併徹底刪除。

### 3. 職涯資產庫資料庫設計（`vault.sqlite`）與一致性備份

檔案位置：`data/workspaces/{wsID}/plugins/career-asset-vault/vault.sqlite`（複用既有 `modernc.org/sqlite`，開啟 WAL 模式與 `PRAGMA busy_timeout = 5000`）。

| 資料表 | 主鍵與核心欄位 | 職責與約束 |
| :--- | :--- | :--- |
| `source_marks` | `PK (doc_id, block_id)`, `doc_title`, `block_type`, `content_text`, `image_refs_json`, `source_hash`, `marked_at`, `last_extracted_hash`, `status`（`active` / `removed`） | 追蹤全工作區帶有 `pluginMarks["career-asset-vault"]` 的區塊，支援毫秒級呈現「近期素材勾選池」免全掃磁碟；比對 `source_hash != last_extracted_hash` 決定是否預設打勾 |
| `asset_candidates` | `PK id`, `source_doc_id`, `source_block_id`, `source_hash`, `draft_asset_json`, `follow_up_question`, `status`（`pending` / `approved` / `ignored`）, `created_at`, `updated_at` | AI 提煉待審草稿收件匣；對 `(source_doc_id, source_block_id, source_hash)` 建立索引，確保 `ignored` 區塊在原文未變更前不再重複打擾 |
| `career_assets` | `PK id`, `category`（`experience` / `project` / `skill` / `cert`）, `org`, `role`, `title`, `start_iso`, `end_iso`, `star_json`, `metrics_json`, `skills_json`, `privacy_tier`（`private_only` / `anonymized` / `public_ready`）, `trust_tier`（`L1_self` / `L2_logged` / `L3_public` / `L4_attested`）, `evidence_json`, `version`, `created_at`, `updated_at`, `deleted_at` | 職業資產本體（Single Source of Truth）；搭配 `career_assets_fts`（FTS5 `tokenize='trigram'`）支援中英文子字串毫秒級全文檢索；`evidence_json` 保存 `{ docId, blockId, contentSha256, capturedAt }` 單向溯源 |
| `asset_revisions` | `PK revision_id`, `asset_id`, `version`, `snapshot_json`, `change_reason`, `created_at` | Append-only 不可變版本快照；每次新增、編輯或回滾均寫入新版本，嚴禁 `UPDATE`/`DELETE` 既有列 |
| `resume_templates` | `PK id`, `name`, `kind`（`role_preset` / `jd_snapshot`）, `target_platform`（`ats_pdf` / `104` / `1111` / `cake` / `en_cv`）, `jd_url`, `jd_raw_text`, `jd_requirements_json`, `selected_items_json`, `layout_variant`, `created_at`, `updated_at` | 常駐角色模板與職缺客製模板；`selected_items_json` 每條履歷描述強制包含有效 `asset_id` 參照 |
| `plugin_entitlement` | `PK workspace_id`, `plan_tier`（`trial` / `pro_managed` / `byok_license`）, `managed_credits_left`, `credits_used_total`, `last_scan_cursor_ms`, `updated_at` | 工作區級授權方案與託管 AI 剩餘點數（搭配 `CHECK (managed_credits_left >= 0)` 防負餘額） |

* **記憶體保護（閒置連線回收）**：`CareerVaultStoreRegistry` 記錄每個 `wsID` 最後存取時間戳，背景輕量掃描每 2 分鐘關閉超過 10 分鐘無存取的 `vault.sqlite` 連線，防止 Fly.io 256MB 實例隨工作區數量累積常駐頁面快取。
* **R2 一致性備份與冷啟動還原**：
  * **寫入同步**：每次交易提交後，透過 `R2Queue.Enqueue("plugin:career-vault:" + wsID, ...)` 排程背景備份；Worker 內執行 SQLite `VACUUM INTO '<tmp>.sqlite'` 產出不含 `-wal` 的原子一致性單檔快照，上傳至 `users/{ownerEmail}/workspaces/{wsID}/plugins/career-asset-vault/vault.sqlite` 後立即刪除暫存檔（避免直接讀取 WAL 檔導致備份毀損）。
  * **冷啟動回源**：首次開啟某工作區 `vault.sqlite` 若本機無檔，先嘗試由 R2 對應路徑下載並驗證 SQLite magic header 後落盤開啟；若 R2 亦無則初始化空 schema。

### 4. 核心業務流程與防幻覺／列印隔離機制（`P-1`～`P-10`）

#### A. 素材勾選池與多模態 STAR 提煉（`P-1`～`P-4`）
1. 開啟工作台「近期素材勾選池」時讀取 `source_marks`（並提供「立即重掃工作區」補漏，防舊版離線編輯未觸發鉤子）。
2. 使用者確認勾選並點擊提煉時，單次批次上限 10 筆區塊、單張內嵌圖片經前端或後端驗證不超過 2MB（超限改以純文字摘要並提示），防止 256MB 主機 Base64 OOM。
3. 透過 `HostBridge.ExecuteStructuredJSON` 送出 STAR JSON Schema：
   * 輸出包含 `category`、`org`、`role`、`star`（Situation / Task / Action / Result）、`metrics`、`skills`、`suggestedPrivacyTier` 與 `followUpQuestion`（當 `metrics` 為空時強制產生 1 句具體量化追問）。
   * 結果存入 `asset_candidates`（`status = 'pending'`）；**未經使用者點擊「拍板入庫」絕不寫入 `career_assets`**。
4. 拍板入庫時：
   * 若使用者選擇 `anonymized`，自動將草稿中的公司名與具體金額套用可編輯的脫敏格式（如「某跨國支付平台」、「千萬級營收」）。
   * 若具原始筆記區塊來源，自動將 `trust_tier` 設為 `L2_logged` 並寫入 `{ docId, blockId, contentSha256 }`；純手動建立無來源區塊則設為 `L1_self`。

#### B. 職缺 URL 安全解析與零幻覺履歷編譯（`P-7`～`P-8`）
1. **SSRF 安全抓取**：透過 `HostBridge.FetchSafePublicPage(ctx, rawURL)` 複用 [link_preview.go](../../backend/internal/handler/link_preview.go) 的 DNS Rebinding / 內網 IP / Cloud Metadata 阻斷與 512KB Body 上限、6 秒逾時設定；優先擷取 `<script type="application/ld+json">` 中的 `schema.org/JobPosting` 結構化欄位，次之萃取清洗後純文字正文；若目標人力銀行（如 104 / 1111）啟用反爬阻擋或 SPA 無 SSR 內容，明確回傳 `FETCH_BLOCKED_USE_PASTE` 引導使用者改貼職缺文字。
2. **強制零幻覺硬校驗管線（Server-Side Grounding Guard）**：
   * 第一關（隱私硬隔離）：組裝送往 LLM 的候選資產清單前，SQL 查詢即寫死 `WHERE deleted_at = 0 AND privacy_tier != 'private_only'`，機密資產**永遠不離開資料庫進入 LLM Prompt**。
   * 第二關（`asset_id` 白名單校驗）：LLM 回傳之客製履歷 JSON 規定每條 `bullet` 與 `sectionItem` 必須附帶 `sourceAssetId`；Go 服務逐筆核對 `sourceAssetId` 是否存在於本次允許集合中，任何無效或捏造的 ID 立即剔除（若剔除後全空則拒絕儲存並提示重試），確保每句履歷措辭均有對應已拍板資產背書。

#### C. 原生文字層 ATS PDF 與多平台匯出（`P-9`～`P-10`）
* **ATS PDF 列印隔離**：點擊匯出 PDF 時，於 `document.body` 加上臨時屬性 `data-nraft-print-mode="career-resume"` 並渲染專屬列印樹 `.nraft-resume-print-root`（支援 `104_ats`、`cake_dense`、`en_cv` 三套純 CSS Grid／Flex 排版，零圖片文字、全文字層可選取複製）。
* 在 `@media print` 區塊（嚴守現有 `main.scss` 結尾列印隔離規則）新增 `[data-nraft-print-mode="career-resume"]` 分支：隱藏主站所有介面與編輯器、僅顯示 `.nraft-resume-print-root`，列印完成（`afterprint` 事件或 fallback cleanup）即移除該屬性，**零影響原有筆記本文件列印行為**。
* **104／1111 分段複製與 JSON Resume**：純前端由當前模板結構即時計算各欄位字數（個人特色、職務說明、專案成就、自傳）並提供單鍵複製；JSON Resume 匯出於頂層附帶 `x-nraft-verifiable-claims`（預留 W3C VC 2.0 `credentialSubject` 與 `evidence` 雜湊結構）。

### 5. 後端 API 端點契約（掛載於既有工作區受保護群組）

全部端點位於 `/api/v1/workspaces/{ws}/plugins/career-asset-vault/...`，繼承 `AuthMiddlewareWithRevocation` + `WorkspaceAccessMiddleware`；**權限邊界**：`POST` / `PUT` / `PATCH` / `DELETE` 限 `owner` 或 `editor`（啟用與方案異動另限 `owner`），`viewer` 僅允許唯讀檢視（且不回傳 `private_only` 資產）。

| Method & Path | 職責 | 關鍵防護／行為 |
| :--- | :--- | :--- |
| `GET /plugins/{pluginId}/entitlement` | 查詢工作區授權狀態、方案與剩餘點數（通用底座） | 供插件市場、工作台狀態列與 Danger Zone 刪除警告使用 |
| `POST /plugins/{pluginId}/activate` | 資格守門啟用與一次性帳號試用發放（通用底座） | 寫入 `User.ClaimedPluginTrials[pluginId]` 防多空間刷試用 |
| `GET /plugins/career-asset-vault/marks` | 取得近期標記素材勾選池（支援 `?rescan=true`） | 依 `source_hash != last_extracted_hash` 標記預設勾選 |
| `POST /plugins/career-asset-vault/candidates/extract` | 批次多模態 STAR 提煉勾選區塊 | 併發信號量限制（每實例上限 2）、雙軌 AI 與原子扣點／失敗回補 |
| `GET /plugins/career-asset-vault/candidates` | 列出待審候選草稿（`pending`） | 附帶 1 句追問與溯源資訊 |
| `POST /plugins/career-asset-vault/candidates/{id}/approve` | 人類拍板入庫（帶追問補充與隱私等級） | 單交易寫入 `career_assets`、`career_assets_fts`、`asset_revisions` 與更新 `source_marks.last_extracted_hash` |
| `POST /plugins/career-asset-vault/candidates/{id}/ignore` | 忽略候選草稿 | 保留 `source_hash` 防重複提名 |
| `GET /POST /PUT /DELETE /plugins/career-asset-vault/assets[/{id}]` | 職業資產 CRUD 與 FTS5／標籤／隱私篩選 | 每次更新寫入新 `asset_revisions`；軟刪除不毀損歷史快照 |
| `GET /plugins/career-asset-vault/assets/{id}/revisions` & `POST .../rollback` | 查詢版本歷史與回滾至指定快照 | Append-only 回滾為新遞增版本號 |
| `POST /plugins/career-asset-vault/jd/parse` | 解析職缺 URL 或貼上純文字 | 複用 SSRF 防護；反爬失敗回 `FETCH_BLOCKED_USE_PASTE` |
| `POST /plugins/career-asset-vault/templates/compile` | 依職缺需求或角色條件編譯零幻覺履歷 | 硬排除 `private_only`、後端校驗全部 `asset_id` 合法性 |
| `GET /POST /PUT /DELETE /plugins/career-asset-vault/templates[/{id}]` | 職缺客製模板與常駐角色模板 CRUD | 支援複製、微調排序與手動增刪已綁定條目 |

### 6. 資源護欄與未來 v1.1+ 開源剝離對齊

* **併發與記憶體護欄（對齊 Fly.io 256MB／512MB 實例）**：
  * 多模態 AI 提煉與外部職缺抓取共用進程級信號量（預設最大併發 2），超出回傳 `429 Too Many Requests`（附帶 `Retry-After`），防止瞬間高併發撐爆記憶體。
  * 單張圖片上傳轉碼上限 2MB、單次提煉批次上限 10 區塊、職缺頁面下載上限 512KB、SQLite 連線 10 分鐘閒置自動關閉。
* **未來剝離契約**：`backend/internal/plugins/careervault/` 僅透過 `HostBridge` 介面與宿主通訊（零直接引用 `handler` 私有函式），`frontend/src/plugins/career-asset-vault/` 僅透過 props / `careerVaultApi.ts` 與宿主互動，確保 v1.1+ 啟動主體開源或改為外部協議時，所有商業資料模型、STAR 提煉與零幻覺編譯邏輯可直接整包搬遷至獨立私有倉。

## Alternatives Considered

### Alternative A：立即建立獨立私有 GitHub 倉庫 ＋ 全面外部插件協議（含獨立執行期服務與 `sandbox` `iframe`）

* **Pros**：從第一天即徹底分離開源主體與閉源商業插件，故障、256MB 記憶體與資安權限完全進程級隔離；不需重啟主站即可上下架插件，且官方與未來第三方審核上架插件共用同一套外部協議；Self-hosted 開源用戶亦能連回官方市場付費使用。
* **Cons**：MVP 啟動前必須先打造跨服務認證代理、標記區塊遠端拉取 API、前端 `postMessage` Host Bridge、第二套獨立後端與獨立資料庫部署管線，且在宿主協議尚未穩定前會陷入頻繁跨倉對齊與雙倍維運負擔。
* **Reason for Rejection**：Rejected by author: 在第一位付費求職者驗證產品需求之前，過度前置投入跨服務協議與第二套基礎設施會拉長上市週期；現階段改以整倉私有＋同倉庫嚴格 `HostBridge` 隔離模組優先驗證市場，並將開源剝離與外部協議排入 v1.1+。

### Alternative B：同倉庫原生實作且隨 `Nraft.do` 一併公開開源

* **Pros**：無須處理雙倉庫切分或私有建置憑證，維持單倉高效開發同時開放筆記本社群貢獻，改以官方託管環境與 Managed AI 點數訂閱變現。
* **Cons**：`career-asset-vault` 全部商業核心邏輯（STAR 提煉結構、零幻覺校驗、104／1111／Cake 平台映射與模板引擎）皆會對外公開，無法維持「主體開源、商業插件閉源」的長期授權護城河。
* **Reason for Rejection**：Rejected by author: 商業定位明確保留插件閉源販售選項，不接受於現階段將商業插件源碼一併公開。

### Alternative C：工作區專屬插件資料夾與「`+ 新增文件`」建檔類型選擇彈窗

* **Pros**：使用者可在既有資料夾樹中直接看到一個「職涯資料夾」，心智模型接近傳統檔案管理。
* **Cons**：每次高頻點擊「`+ 新增文件`」都會增加選擇阻力；關閉插件後側邊欄會遺留無法處理的實體資料夾破壞零殘留承諾；此外每篇 `Document` 僅能歸屬單一 `folderId`，導致一篇日常專案筆記無法同時被多個插件引用標記。
* **Reason for Rejection**：Rejected by author: 破壞日常筆記寫作心流、造成關閉插件殘留，且受限於單一 `folderId` 無法擴展多插件共創；改採 `Block.meta.pluginMarks[pluginId]` 區塊標記與側邊欄獨立可收合「插件」區塊。

### Alternative D：帳號層級（`user_id`）獨立系統庫存放插件授權與託管 AI 點數

* **Pros**：同一帳號下跨多個工作區共用授權與剩餘點數，透過 Danger Zone 刪除任一非預設工作區時不會遺失已購點數，且天然阻絕多空間重刷試用。
* **Cons**：必須在宿主 `data/system/` 下新增獨立系統級授權資料庫與額外 R2 同步管線，打破「插件所有持久化檔案收斂於單一工作區沙箱目錄」的極簡儲存邊界，且不易支援團隊工作區內由管理者統一儲值共用點數。
* **Reason for Rejection**：Rejected by author: 優先維持單一工作區沙箱自包含模型（`vault.sqlite` 內含 `plugin_entitlement`），改以於 `User` 記錄帳號級一次性試用旗標（`ClaimedPluginTrials`）防重刷，並於 Danger Zone 刪除確認視窗主動警示剩餘點數將失效。

### Alternative E：直接擴充主 `docs/*.json` / `index.sqlite` Schema，或於後端跑 Headless Chromium 產出 PDF

* **Pros**：免開第二份 SQLite 連線管理；Headless Chromium 可於伺服器端統一控管跨瀏覽器列印版面一致性。
* **Cons**：在核心文件與主索引夾帶履歷專屬欄位直接違反零侵入與日後拆倉邊界；在 Fly.io 單機 256MB（甚至 512MB）環境塞入 Chromium 執行期會讓 Docker 映像暴增數百 MB 並極易引發 OOM 連帶重啟主站。
* **Reason for Rejection**：Rejected by author: 堅持獨立 `vault.sqlite` 沙箱與瀏覽器原生 `@media print` 專用列印模式（`.nraft-resume-print-root`），兼顧可選取複製之原生文字層 ATS 相容性與極低伺服器資源佔用。

### Alternative F：僅支援 BYOK（強制使用者自備 LLM API Key，不提供平台託管金鑰）

* **Pros**：平台零 AI 推論成本與點數計量開發負擔，無須維護預扣與退點補償狀態機。
* **Cons**：絕大多數一般求職者不具備申請 OpenRouter / Gemini / OpenAI API Key 並設定金鑰的能力，強制 BYOK 會形成極高試用流失門檻，無法驗證一般求職市場付費意願。
* **Reason for Rejection**：Rejected by author: 採雙軌策略——已有 BYOK 者免扣點直通（服務開發者與嚴格 NDA 用戶），未填 BYOK 之已登入帳號自動回退平台託管金鑰並走原子點數扣減，無額度或離線時降級純手動模式。

--------------------------------------------------------------------------------

## Non-Functional Requirements

* **Security & Privacy**：
  * **權限隔離**：全部 `/api/v1/workspaces/{ws}/plugins/career-asset-vault/*` 端點一律經 `AuthMiddlewareWithRevocation` + `WorkspaceAccessMiddleware` 強制驗證；寫入操作限 `owner` / `editor`，啟用與授權方案異動限 `owner`；`viewer` 唯讀且後端硬過濾不回傳 `private_only` 資產。
  * **機密與幻覺隔離**：`private_only` 資產於 SQL 查詢層即排除於 LLM 輸入之外；履歷編譯輸出由 Go 後端強校驗每條 `sourceAssetId` 必在白名單內；職缺 URL 抓取強制經 SSRF 防護（拒絕內網 IP、Link-Local、Loopback、Cloud Metadata 與 DNS Rebinding）。
  * **金鑰安全**：沿用 `ai.go` 既有的 `isTrustedEnvKeyBaseURL` 檢核，禁止透過自訂 `baseUrl` 竊取伺服器託管環境變數金鑰。
* **Performance & Latency**：
  * **256MB／512MB 單機記憶體保護**：`vault.sqlite` 連線超過 10 分鐘無存取自動關閉；多模態提煉與職缺抓取共用進程級併發信號量（上限 2，超出回 `429`）；單張圖片上限 2MB、單次提煉批次上限 10 區塊、職缺網頁抓取上限 512KB 與 6 秒逾時；正式開放付費前須於壓測確認是否將 `fly.toml` 升規至 `memory_mb = 512`。
  * **前端載入效能**：`CareerVaultHub` 與 `ResumePrintView` 透過 Preact `lazy()` 獨立打包分塊，未啟用插件的使用者首屏下載 0 KB 插件工作台程式碼。
  * **檢索延遲**：透過 `source_marks` 表與 `career_assets_fts`（FTS5 trigram），勾選池與資產全文檢索避免掃描磁碟 `docs/*.json`，目標 P95 查詢延遲低於 50ms。
* **Rollout & Rollback**：
  * **漸進開放與零衝擊回滾**：插件於市場預設關閉（`defaultEnabled: false`），既有用戶升級後介面與現有文件零變化；若線上發現異常，可透過移除目錄註冊或設功能開關隱藏上架項目立即止血，並維持既有工作區資料與核心筆記 100% 正常運作。
  * **資料備份完整性**：所有 R2 備份一律使用 SQLite `VACUUM INTO` 產生無 WAL 一致性快照後再經 `R2Queue` 上傳，避免冷啟動還原出現資料庫損毀。

--------------------------------------------------------------------------------

### Additional Resources

* 既有宿主參考實作：
  * [plugin.go](../../backend/internal/handler/plugin.go)
  * [ai.go](../../backend/internal/handler/ai.go)
  * [link_preview.go](../../backend/internal/handler/link_preview.go)
  * [sqlite_index.go](../../backend/internal/storage/sqlite_index.go)
  * [plugins.ts](../../frontend/src/state/plugins.ts)
  * [Sidebar.tsx](../../frontend/src/components/Layout/Sidebar.tsx)

### Future Improvements

* **主體開源剝離與第三方審核上架外部插件協議（v1.1+）**：將本設計的 `HostBridge` 往外封裝為標準 Scoped HTTP API ＋ `sandbox` `iframe` + `postMessage` 協議，將 `career-asset-vault` 遷移至獨立私有倉庫與獨立服務，並開放第三方開發者透過平台代碼審核與簽章註冊表上架販售。
* **語音錄音附件自動轉錄提煉（v1.1+）**：支援將會議或工作日誌語音檔轉錄後納入勾選提煉池。
* **證據型線上作品集發布（v1.1+）**：串接既有 Cloudflare Pages / R2 發布管線，將 `public_ready` 資產一鍵發布為公開職涯作品集微站。
* **可驗證憑證與外部背書（v1.1+）**：在已預留的 W3C VC 2.0／LER JSON 結構上，實作 DID 簽章與企業／前主管／人力銀行加密背書（`L4_attested`）。

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Target Files to Create/Modify

以下按依賴順序由後端底座、後端插件本體、前端底座、前端插件本體至測試與設定檔逐一列舉全部新增與修改檔案（實作期分 5 個階段依序落地，且每個檔案均保留單向依賴邊界）。

#### A. 後端宿主底座擴充（`N-3`、`N-4`、`N-5`）

#### 1. `backend/internal/model/types.go` (Modify)

* **Type / Scope**：Go 領域資料模型與 DTO
* **Proposed Changes**：於 `User` 結構新增 `ClaimedPluginTrials map[string]int64`（`json:"claimedPluginTrials,omitempty"`，不暴露於未必要端點或僅回傳給本人 `PublicUser` 視需求決定）；新增共用 DTO `PluginEntitlementStatus`（含 `PluginID`、`WorkspaceID`、`PlanTier`、`ManagedCreditsLeft`、`TrialClaimedByUser`、`HasBYOK`、`CanActivate`、`ReasonCode`）。
* **Rationale**：支援工作區層級授權與帳號層級一次性試用防重刷，並統一插件市場、工作台與 Danger Zone 刪除警告的授權狀態契約。

#### 2. `backend/internal/handler/ai.go` (Modify)

* **Type / Scope**：Go AI 請求設定解析層
* **Proposed Changes**：於 `resolvedAIConfig` 新增 `KeySource string`（常數 `"byok"`、`"managed_env"`、`"none"`）；在 `resolveAIConfig` 中依實際命中的金鑰來源精準寫入 `KeySource`（僅於通過 `isTrustedEnvKeyBaseURL` 驗證並填入環境變數金鑰時設為 `"managed_env"`）。
* **Rationale**：提供可靠的雙軌計費判定依據，避免下游以脆弱的字串比對判斷是否為平台託管金鑰。

#### 3. `backend/internal/handler/ai_structured.go` (Create)

* **Type / Scope**：Go 共用結構化 AI 呼叫模組
* **Proposed Changes**：定義 `StructuredAIRequest`（含 `SystemPrompt`、`UserPrompt`、`Images`、`SchemaName`、`JSONSchema`、`MaxTokens`、`Temperature`）與 `StructuredAIResult`（含 `RawJSON`、`KeySource`、`Model`、`UsageTokens`）；於 `AIHandler` 新增 `ExecuteStructuredJSON(ctx, r, wsID, req)`，執行單張圖片 2MB 上限與張數上限檢核、以 `response_format` 強制結構化 JSON 輸出並於解析失敗時回傳明確錯誤供上層退點。
* **Rationale**：複用現有 `resolveAIConfig` 與多供應商（OpenRouter / Gemini / OpenAI）相容邏輯，供所有需要結構化輸出的插件共用。

#### 4. `backend/internal/handler/link_preview.go` (Modify)

* **Type / Scope**：Go SSRF 安全網頁抓取模組
* **Proposed Changes**：從現有 `FetchPreview` 抽出可複用方法 `FetchSafePublicPage(ctx, rawURL, maxBytes) (body []byte, finalURL string, statusCode int, err error)`，完整沿用 `ValidatePreviewURL`、`validatePreviewTargetIP`、安全 DialContext 防 DNS Rebinding、512KB 上限、6 秒逾時與最多 5 次重導向逐跳檢核。
* **Rationale**：讓職缺 URL 解析直接複用經測試驗證的 SSRF 防護，杜絕重複實作與漏判私有網段。

#### 5. `backend/internal/handler/plugin_hooks.go` (Create)

* **Type / Scope**：Go 宿主無領域依賴生命週期註冊表
* **Proposed Changes**：定義並註冊三個通用介面／鉤子清單：`PluginDocSavedHook func(wsID string, doc model.Document)`、`PluginWorkspaceCloseHook func(dataDir, wsID string)`、`PluginCloseAllHook func()` 與 `PluginEntitlementProvider`（含 `GetEntitlement`、`Activate`）；提供 `RegisterPluginHooks`、`NotifyPluginDocSaved`、`CloseWorkspacePluginStores`、`CloseAllWorkspacePluginStores`。
* **Rationale**：讓 `doc.go`、`workspace.go`、`plugin.go` 與 `main.go` 僅透過抽象鉤子互動，絕不反向 import `internal/plugins/careervault`。

#### 6. `backend/internal/handler/plugin.go` (Modify)

* **Type / Scope**：Go 插件市場與資格守門 Handler
* **Proposed Changes**：新增 `GetPluginEntitlement`（`GET /api/v1/workspaces/{ws}/plugins/{pluginId}/entitlement`）與 `ActivatePlugin`（`POST /api/v1/workspaces/{ws}/plugins/{pluginId}/activate`）；實作帳號試用防重刷協調流程（查詢工作區是否已有授權 → 若無則鎖定 `updateUsersLocked` 檢查 `ClaimedPluginTrials[pluginId]` → 首次領取寫入旗標並委派 provider 初始化工作區試用額度 → 若已領過試用且無有效授權與 BYOK 則回 `402` 與 `TRIAL_ALREADY_CLAIMED`）。
* **Rationale**：落實啟用前 Entitlement Gate，封堵多工作區無限刷試用漏洞。

#### 7. `backend/internal/handler/doc.go` (Modify)

* **Type / Scope**：Go 文件存檔處理器
* **Proposed Changes**：於 `SaveDoc` 完成磁碟原子寫入、更新 `index.sqlite` 並釋放工作區鎖之後，對具有或曾有 `pluginMarks` 的文件以非同步（容錯 recover）呼叫 `NotifyPluginDocSaved(wsID, docSnapshot)`。
* **Rationale**：維持 `vault.sqlite` 的 `source_marks` 即時增量索引，且不阻塞主文件存檔延遲。

#### 8. `backend/internal/handler/workspace.go` (Modify)

* **Type / Scope**：Go 工作區管理與安全刪除處理器
* **Proposed Changes**：於 `DeleteWorkspace` 持工作區寫鎖、呼叫 `storage.CloseWorkspaceIndex(h.DataDir, wsID)` 之後、`os.RemoveAll(wsDir)` 之前，呼叫 `CloseWorkspacePluginStores(h.DataDir, wsID)`。
* **Rationale**：確保刪除工作區前釋放 `vault.sqlite` 檔案句柄與 WAL 鎖，連同既有 `DeleteKeysByPrefix` 達成磁碟與 R2 雲端零殘留。

#### 9. `backend/internal/handler/access.go` (Modify)

* **Type / Scope**：Go 工作區權限中介層
* **Proposed Changes**：於 `WorkspaceAccessMiddleware` 新增 `/plugins/` 規則：`/plugins/{pluginId}/activate` 嚴格限 `owner`；其餘 `/plugins/` 路徑之寫入方法（`POST`/`PUT`/`PATCH`/`DELETE`）限 `owner` 或 `editor`；`GET` 允許 `owner`/`editor`/`viewer`（非工作區成員一律 `403`）。
* **Rationale**：於中介層建立統一授權防線，禁止僅靠前端隱藏按鈕控制權限。

#### 10. `backend/cmd/server/main.go` (Modify)

* **Type / Scope**：Go 服務組裝與路由掛載
* **Proposed Changes**：實例化 `careervault` 所需的 `HostBridge` 轉接器（包裝 `AIHandler.ExecuteStructuredJSON`、`LinkPreviewHandler.FetchSafePublicPage`、`R2Queue`/`R2Publisher`、`resolveWorkspaceOwnerEmail` 與工作區插件啟用檢查）；註冊 `pluginHandler.GetPluginEntitlement`、`pluginHandler.ActivatePlugin` 及 `ws.Mount("/plugins/career-asset-vault", careerHandler.Routes())`；於優雅停機流程追加 `handler.CloseAllWorkspacePluginStores()`。
* **Rationale**：將宿主與插件的耦合嚴格限制在 `main.go` 組裝層，便於日後 v1.1+ 抽離。

---

#### B. 後端職涯資產庫插件模組（`P-1`～`P-10`，獨立收斂目錄）

#### 11. `backend/internal/plugins/careervault/bridge.go` (Create)

* **Type / Scope**：Go 插件與宿主單向橋接契約
* **Proposed Changes**：定義 `HostBridge` interface（`IsPluginEnabled`、`ResolveOwnerEmail`、`ResolveWorkspaceRole`、`ExecuteStructuredJSON`、`FetchSafePublicPage`、`ReadDocSnapshot`、`ListWorkspaceDocIDs`、`ReadWorkspaceAttachment`、`EnqueueR2Upload`、`DownloadR2Raw`）。
* **Rationale**：透過 Go interface 強制編譯期單向隔離，禁止插件直接存取宿主私有鎖與全域變數。

#### 12. `backend/internal/plugins/careervault/models.go` (Create)

* **Type / Scope**：Go 插件內部資料結構與 API 請求／回應 DTO
* **Proposed Changes**：定義 `SourceMark`、`AssetCandidate`、`CareerAsset`、`AssetRevision`、`ResumeTemplate`、`EntitlementRecord`、`STARPayload`、`JDRequirements`、`CompiledResumeItem`（強制含 `SourceAssetID`）及含 `X-Nraft-Verifiable-Claims`（W3C VC 2.0 / LER 預留欄位）之 JSON Resume 結構。
* **Rationale**：集中維護插件領域模型與嚴格 JSON Schema 校驗結構。

#### 13. `backend/internal/plugins/careervault/sqlite_store.go` (Create)

* **Type / Scope**：Go 插件獨立 SQLite 儲存引擎
* **Proposed Changes**：實作 `StoreRegistry`（每工作區獨立 `vault.sqlite`、WAL + `busy_timeout=5000`、10 分鐘閒置 TTL 自動關閉連線背景清理、`CloseWorkspace(dataDir, wsID)` 與 `CloseAll()`）；實作 6 表（`source_marks`、`asset_candidates`、`career_assets` + `career_assets_fts` trigram FTS5、`asset_revisions`、`resume_templates`、`plugin_entitlement`）建表與版本檢查；實作條件原子扣點 `ReserveCredits` 與失敗補償 `RefundCredits`；實作 `ScheduleR2Backup`（透過 `VACUUM INTO` 產生無 WAL 單檔快照經 `HostBridge.EnqueueR2Upload` 上傳）與冷啟動 R2 回源下載驗證。
* **Rationale**：達成零污染主庫、保護 256MB 記憶體、防併發超扣與保證 R2 備份檔不因 WAL 撕裂而損毀。

#### 14. `backend/internal/plugins/careervault/service.go` (Create)

* **Type / Scope**：Go 職涯資產庫核心業務服務
* **Proposed Changes**：實作進程級併發信號量（上限 2，超出回 `ErrTooManyConcurrentOps` → `429`）；實作 `HandleDocSaved` 與 `RescanWorkspaceMarks`；實作 `ExtractCandidates`（批次上限 10 區塊、驗證圖片上限 2MB、雙軌 AI 預扣／失敗退點、產生 1 句追問）；實作 `ApproveCandidate`（寫入資產、`L2_logged` 溯源、`anonymized` 脫敏輔助、首筆 `asset_revisions` 與更新 `last_extracted_hash`）與 `IgnoreCandidate`；實作資產 CRUD、FTS5 查詢與 append-only `RollbackRevision`；實作 `ParseJobDescription`（透過 `HostBridge.FetchSafePublicPage` 抽取 `JobPosting` JSON-LD 與正文，防爬失敗回 `FETCH_BLOCKED_USE_PASTE`）；實作 `CompileResumeTemplate`（SQL 層強制排除 `private_only`、後端白名單逐條驗證 `SourceAssetID` 杜絕 AI 幻覺）。
* **Rationale**：集中封裝全部商業邏輯與資安／防幻覺硬規則，易於單測與日後獨立倉遷移。

#### 15. `backend/internal/plugins/careervault/handler.go` (Create)

* **Type / Scope**：Go HTTP 路由與序列化層
* **Proposed Changes**：實作 `Routes() chi.Router` 掛載第 3 章表列全部端點（`/marks`、`/candidates*`、`/assets*`、`/jd/parse`、`/templates*`）；執行請求大小限制（`MaxBytesReader`）、輸入驗證、將 `ErrInsufficientCredits` 映射為 `402`、將 `ErrTooManyConcurrentOps` 映射為 `429` + `Retry-After`，並對 `viewer` 角色過濾全部 `private_only` 資產。
* **Rationale**：提供統一 JSON 錯誤契約與嚴格角色資料遮罩。

---

#### C. 前端宿主底座擴充（`N-1`、`N-2`、`N-3`、`N-5`）

#### 16. `frontend/src/types/index.ts` (Modify)

* **Type / Scope**：TypeScript 共用型別定義
* **Proposed Changes**：於 `PluginCatalogItem` 新增 `surfaceKind?: 'workspace_app' | 'tool'`、`requiresEntitlement?: boolean`、`supportsBlockMark?: boolean`、`blockMarkLabel?: string`；於 `Block.meta` 補充 `pluginMarks?: Record<string, { markedAt: number; contentHash?: string }>` 型別註記；新增 `PluginEntitlementStatus` 介面；`AppTab.type` 新增 `'plugin'` 與 `pluginId?: string`。
* **Rationale**：確保宿主與插件介面全站型別一致。

#### 17. `frontend/src/state/ui.ts` (Modify)

* **Type / Scope**：Preact Signals 全域 UI 狀態
* **Proposed Changes**：擴充 `ActiveView` 加入 `'plugin'`；新增 `activePluginId = signal<string | null>(null)`，並於切換帳號／登出清理路徑同步重置為 `null`。
* **Rationale**：支撐主畫布插件分頁視圖切換與關閉清場。

#### 18. `frontend/src/services/api.ts` (Modify)

* **Type / Scope**：前端 API 服務封裝
* **Proposed Changes**：新增 `ApiService.getPluginEntitlement(workspaceId, pluginId)` 與 `ApiService.activatePlugin(workspaceId, pluginId)`，正確解析 `402` 狀態碼與後端 `code`/`error` 供 UI 提示授權或 BYOK。
* **Rationale**：對接後端通用資格守門端點。

#### 19. `frontend/src/plugins/catalog.ts` (Modify)

* **Type / Scope**：內建插件目錄註冊表
* **Proposed Changes**：新增 `career-asset-vault` 項目（`defaultEnabled: false`、`surfaceKind: 'workspace_app'`、`requiresEntitlement: true`、`supportsBlockMark: true`、`blockMarkLabel: '職涯資產庫'`、`category: 'ai'` 或 `'export'` 依現有分類對齊）。
* **Rationale**：在插件市場與側邊欄暴露該插件元資料，預設關閉確保對現有用戶零干擾。

#### 20. `frontend/src/plugins/registry.ts` (Create)

* **Type / Scope**：前端應用型插件 `lazy()` 載入註冊表
* **Proposed Changes**：使用 `preact/compat` `lazy(() => import('./career-asset-vault/CareerVaultHub'))` 映射 `pluginId -> Component`，並定義統一傳入 props 契約（`workspaceId`、`onNavigateToBlock(docId, blockId)`、`onOpenSettings()`）。
* **Rationale**：確保未啟用插件的使用者首屏不載入任何插件工作台 JS 與 CSS。

#### 21. `frontend/src/state/plugins.ts` (Modify)

* **Type / Scope**：前端插件狀態管理
* **Proposed Changes**：新增 `activatePluginWithGate(workspaceId, pluginId)`（先呼叫 `ApiService.activatePlugin`，失敗維持關閉並回傳原因）、`getActiveBlockMarkPlugins()`、`getActiveSidebarPlugins()`；於 `togglePluginEnabled(id, false)` 或 `uninstallPlugin(id)` 時，若當前 `activeView.value === 'plugin' && activePluginId.value === id`，立即關閉對應分頁並切回 `explorer`。
* **Rationale**：落實「未過資格不掛載」與「關閉即時卸載零殘留」。

#### 22. `frontend/src/components/Layout/Sidebar.tsx` (Modify)

* **Type / Scope**：左側邊欄元件
* **Proposed Changes**：於現有 `sidebar-plugins-list` 接通 `getActiveSidebarPlugins()`，渲染已啟用插件列表；點擊 `workspace_app` 類型時切至 `activeView = 'plugin'`、`activePluginId = plugin.id` 並同步開啟／聚焦頁籤；點擊 `tool` 類型時開啟工作區設定並定位插件市場。
* **Rationale**：複用既有已上線之「插件」可收合與拖拉拉伸區塊，不重複造輪子。

#### 23. `frontend/src/components/Settings/PluginMarketplaceSection.tsx` (Modify)

* **Type / Scope**：插件市場設定元件
* **Proposed Changes**：切換具 `requiresEntitlement` 之插件開關改呼叫 `activatePluginWithGate`；於卡片顯示授權方案、剩餘託管點數或 BYOK 直通狀態；遇 `402` 時顯示清楚說明與跳轉 AI 設定（填 BYOK）按鈕。
* **Rationale**：完成 `N-3` 前端資格守門互動閉環。

#### 24. `frontend/src/components/Settings/WorkspaceSettings.tsx` (Modify)

* **Type / Scope**：工作區設定與 Danger Zone 元件
* **Proposed Changes**：當使用者展開 Danger Zone 刪除確認面板且該空間已安裝 `career-asset-vault` 時，靜默呼叫 `ApiService.getPluginEntitlement(activeWorkspaceId, 'career-asset-vault')`，若 `managedCreditsLeft > 0` 或非免費試用方案，於確認區顯示顯著提醒告知刪除工作區後該空間殘留點數將一併失效。
* **Rationale**：彌補工作區層級點數歸屬模型下的誤刪爭議風險。

#### 25. `frontend/src/components/Editor/SlashMenu.tsx`、`BlockContextMenu.tsx`、`BlockItem.tsx`、`BlockEditor.tsx` (Modify)

* **Type / Scope**：區塊編輯器通用標記協議（`N-5`）
* **Proposed Changes**：
  * `SlashMenu.tsx`：擴充 `pluginAction: 'mark_block'`，將 `getActiveBlockMarkPlugins()` 注入為 `/+職涯資產庫` 指令。
  * `BlockContextMenu.tsx`：為每個已啟用 `supportsBlockMark` 插件動態新增「標記至 [插件名]」／「取消標記」選項。
  * `BlockEditor.tsx`：實作 `handleToggleBlockPluginMark(blockId, pluginId)`，寫入或移除 `block.meta.pluginMarks[pluginId]`（附 `markedAt` 與內容雜湊）並觸發正常節流存檔。
  * `BlockItem.tsx`：僅當 `isPluginActive(pluginId)` 為真時渲染輕量可點擊移除徽章；插件關閉後不渲染任何標記 UI。
* **Rationale**：在不污染主文件結構、不打斷輸入心流的前提下完成零殘留素材標記。

#### 26. `frontend/src/app.tsx`、`frontend/src/components/Layout/TabBar.tsx` (Modify)

* **Type / Scope**：主畫布視圖路由與頂部頁籤列
* **Proposed Changes**：於 `app.tsx` 支援 `effectiveView === 'plugin'` 透過 `<Suspense>` 渲染 `registry.ts` 對應工作台，並傳入 `onNavigateToBlock(docId, blockId)`（呼叫現有 `loadDoc(docId, true, { preserveBlockId: blockId })` 實現資產單向溯源跳轉）；於工作區切換時若新空間未啟用當前插件則自動退回 `explorer`；於 `TabBar.tsx` 支援顯示與切換 `plugin` 頁籤。
* **Rationale**：接通主畫布容器與資產溯源回跳閉環。

#### 27. `frontend/src/styles/_editor_canvas_gemini.scss`、`frontend/src/styles/main.scss` (Modify)

* **Type / Scope**：宿主共用微件樣式與列印隔離規則
* **Proposed Changes**：於 `_editor_canvas_gemini.scss` 新增 `.nraft-block-plugin-marks` 輕量徽章樣式（採 `--gm-*` Token 與 `color-mix(in oklab, ...)`）；於 `main.scss` 結尾**既有唯一** `@media print` 區塊內追加 `body[data-nraft-print-mode="career-resume"]` 分支（隱藏編輯器與主外殼，僅顯示 `.nraft-resume-print-root`）。嚴禁於 `main.scss` 頂部新增 `@use` 或建立第二段 `@media print`。
* **Rationale**：嚴守專案 Gemini 樣式層疊順序與白底深字列印隔離不變量。

---

#### D. 前端職涯資產庫插件本體（`P-1`～`P-10`，`lazy()` 獨立分塊目錄）

#### 28. `frontend/src/plugins/career-asset-vault/types.ts`、`careerVaultApi.ts` (Create)

* **Type / Scope**：插件前端型別與 API Client
* **Proposed Changes**：定義前端資產、候選、版本、模板、職缺拆解與匯出型別，並封裝所有 `/api/v1/workspaces/{ws}/plugins/career-asset-vault/*` 請求（統一處理 `402` 點數不足、`429` 併發限流與 `FETCH_BLOCKED_USE_PASTE`）。
* **Rationale**：隔離插件網路邏輯於獨立目錄內。

#### 29. `frontend/src/plugins/career-asset-vault/CareerVaultHub.tsx` (Create)

* **Type / Scope**：職涯資產庫主工作台介面
* **Proposed Changes**：實作 4 個清晰工作分頁與頂部雙軌 AI 狀態列（顯示 BYOK 直通／託管剩餘點數／離線手動模式）：
  1. **提煉收件匣（`P-2`～`P-4`）**：列出 `source_marks` 勾選池（新標記／已修改預設打勾、已提煉未變動預設不打勾、附「重新掃描」鈕）、觸發批次提煉、審核待辦草稿（含 1 句追問輸入框、三級隱私選擇、拍板入庫／忽略）。
  2. **職涯資產庫（`P-5`～`P-6`）**：支援 FTS5 即時搜尋、分類／技能／隱私篩選、手動新增與編輯卡片、點擊溯源連結呼叫 `onNavigateToBlock(docId, blockId)`、以及版本歷史抽屜與一鍵回滾。
  3. **職缺客製與模板中心（`P-7`～`P-8`）**：職缺 URL 輸入解析（遇防爬自動展開純文字貼上欄）、一鍵零幻覺客製生成並儲存為 `jd_snapshot` 模板、常駐 `role_preset` 模板列表與條目微調編輯。
  4. **多平台匯出預覽（`P-9`～`P-10`）**：切換三套 ATS PDF 版型即時預覽與觸發列印、104／1111 分段欄位字數統計與一鍵複製卡、下載含 VC 2.0 預留欄位之 JSON Resume。
* **Rationale**：一站式完成從日常標記到多平台投遞的完整業務閉環。

#### 30. `frontend/src/plugins/career-asset-vault/ResumePrintView.tsx` (Create)

* **Type / Scope**：原生文字層 ATS PDF 列印引擎
* **Proposed Changes**：渲染 `.nraft-resume-print-root` 並支援三種純文字層版型（`104_ats` 單欄高辨識掃描版、`cake_dense` 雙欄現代高密度版、`en_cv` 英文標準 CV 版）；點擊列印時設定 `document.body.dataset.nraftPrintMode = 'career-resume'`、監聽 `afterprint`（附超時保底）並於列印結束即時清除屬性。
* **Rationale**：免後端 Chromium 即輸出 ATS 可選取複製之純文字 PDF，且絕不汙染原有筆記列印。

#### 31. `frontend/src/plugins/career-asset-vault/exportFormats.ts` (Create)

* **Type / Scope**：純函式多平台格式化與 JSON Resume 序列化器
* **Proposed Changes**：實作中英文精準字數統計（對齊 104 / 1111 欄位上限提示）、個人特色／職務說明／專案成就／自傳分段文字組裝，以及符合 JSON Resume Schema 並內嵌 `x-nraft-verifiable-claims`（W3C VC 2.0 / LER 預留欄位與筆記內容雜湊）的匯出函式。
* **Rationale**：純函式便於獨立單元測試與日後擴充新求職平台格式。

#### 32. `frontend/src/plugins/career-asset-vault/careerVault.scss` (Create)

* **Type / Scope**：插件專屬樣式表（隨 `lazy()` 載入）
* **Proposed Changes**：定義工作台佈局與三套 ATS 列印版型樣式，全面採用 `--gm-*` Token 與 `color-mix(in oklab, ...)`（禁止 `in oklch` 與滾動網格 `backdrop-filter`），支援亮／深色雙主題與響應式斷點（採標準比較運算子，禁止 `.99px`）。
* **Rationale**：維持首屏零樣式體積負擔並符合全站設計系統規範。

---

#### E. 測試與基礎設施檔案

#### 33. `backend/internal/handler/ai_structured_test.go` (Create)

* **Type / Scope**：Go 單元測試
* **Proposed Changes**：覆蓋 `KeySource` 三層判定、防自訂 `baseUrl` 竊取環境變數金鑰、圖片 2MB 超限拒絕、JSON Schema 解析成功與格式錯誤回報。

#### 34. `backend/internal/plugins/careervault/sqlite_store_test.go` (Create)

* **Type / Scope**：Go 儲存與併發競態測試
* **Proposed Changes**：覆蓋 6 表 CRUD、FTS5 中文子字串檢索、`asset_revisions` append-only 與回滾、多 goroutine 併發 `ReserveCredits` 絕不超扣成負數、失敗 `RefundCredits` 正確回補、閒置連線 TTL 自動回收、以及 `VACUUM INTO` 備份上傳與冷啟動從 Mock R2 還原完整性。

#### 35. `backend/internal/plugins/careervault/service_handler_test.go` (Create)

* **Type / Scope**：Go 整合與資安測試（真實 Chi Router + `WorkspaceAccessMiddleware`）
* **Proposed Changes**：覆蓋跨工作區帳號一次性試用防重刷（第 1 空間成功、第 2 空間無 BYOK 回 `402`）、`viewer` 禁止寫入且不可見 `private_only` 資產、職缺 URL SSRF（阻斷 `127.0.0.1` / `169.254.169.254` / 私有 IP）與反爬回報 `FETCH_BLOCKED_USE_PASTE`、履歷編譯硬排除 `private_only` 且駁回 LLM 捏造之假 `sourceAssetId`、併發上限 2 觸發 `429`，以及 `DeleteWorkspace` 關閉 `vault.sqlite` 後徹底刪除本地與 R2 檔案。

#### 36. `frontend/tests/tier1_features/career_vault_plugin_host.test.tsx` (Create)

* **Type / Scope**：Vitest 宿主插件整合測試
* **Proposed Changes**：覆蓋未通過資格守門開關維持關閉、通過後側欄展開並開啟 `lazy()` 工作台分頁、關閉插件後側欄項目／斜線選單／`BlockItem` 標記徽章全數消失且原筆記未異動、以及 Danger Zone 刪除前對有餘額工作區呈現點數失效警告。

#### 37. `frontend/tests/tier1_features/career_vault_hub_and_export.test.tsx` (Create)

* **Type / Scope**：Vitest 插件工作台與匯出回歸測試
* **Proposed Changes**：覆蓋勾選池依 `source_hash` 預設勾選／取消勾選、1 句追問與三級隱私拍板、FTS5 篩選與版本回滾、點擊溯源呼叫 `onNavigateToBlock`、職缺解析失敗自動切換純文字貼上、ATS PDF `data-nraft-print-mode` 掛載與 `afterprint` 清除、104／1111 字數統計正確性與 JSON Resume VC 2.0 預留欄位結構。

#### 38. `fly.toml` (Optional Modify，壓測確認後)

* **Type / Scope**：Fly.io 執行期組態
* **Proposed Changes**：若 256MB 實機壓測中多模態提煉與職缺抓取併發接近記憶體上限，調整 `[[vm]] memory_mb = 512`。
* **Rationale**：確保正式對外販售後單一插件尖峰負載不會引發 OOM 連帶重啟主站。

---

### Verification Plan

* **Compilation/Build**：
  * 後端：`cd backend && go vet ./... && go build ./cmd/server`
  * 前端：`cd frontend && npx tsc --noEmit && npm run build`（並於建置產物 `frontend/dist/assets/` 驗證 `CareerVaultHub` 為獨立 lazy chunk，未併入主 `index-*.js`）
* **Unit & Race Tests**：
  * 後端：`cd backend && go test -race -count=1 ./internal/handler/... ./internal/plugins/careervault/... ./internal/storage/... ./internal/auth/...`
  * 前端：`cd frontend && npx vitest run tests/tier1_features/career_vault_plugin_host.test.tsx tests/tier1_features/career_vault_hub_and_export.test.tsx`
* **Regression & Invariant Checks**：
  * 既有回歸套件：`cd frontend && npx vitest run tests/tier1_features/workspace_danger_zone_and_switcher.test.tsx tests/tier1_features/breadcrumb_navigation_click.test.tsx src/__tests__/e2e/tier1_features/01_workspace_sidebar.test.tsx`
  * 靜態邊界檢查：確認 `backend/internal/handler/`（除 `main.go` 外）零 import `internal/plugins/careervault`；確認新增 SCSS 無 `in oklch`、無 `.99px` 斷點、未在 `main.scss` 新增第二段 `@media print`。
* **Test Coverage Requirement**：
  * `backend/internal/plugins/careervault/...` 關鍵業務與扣點／零幻覺邏輯分支覆蓋率 >= 85%（`go test -coverprofile` 查核）。
* **Manual / Real-Browser E2E Verification**：
  * 以真實 Chrome 驗證：(1) 啟用→標記段落與截圖→提煉拍板→關閉插件確認零殘留；(2) ATS PDF 透過瀏覽器列印預覽輸出 PDF 後實際選取複製純文字層，同時驗證一般筆記文件列印未被破壞；(3) 模擬 2 筆併發多模態請求監控本機／測試機 RSS 記憶體峰值，確認是否需啟用 `fly.toml` 512MB 升規。

--------------------------------------------------------------------------------

<!-- Provenance: Indicates initial structural drafting via EGM. -->

*Drafted with EGM*
