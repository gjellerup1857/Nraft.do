# Nraft.do — 輕量無外部資料庫協作知識管理平台

> **Lightweight, database-free collaborative workspace & block-based knowledge base built with Go 1.26 and Preact 10** — POSIX atomic file storage + embedded pure-Go SQLite self-healing index + Cloudflare R2 write-behind backup + D3 knowledge graph/mindmap + unified Kanban tasks/calendar + BYOK AI assistant + standard MCP Server (`/api/v1/mcp`).
>
> **免維護外部資料庫、單機 256MB RAM 即可 24 小時穩定自託管的現代區塊知識庫與協作工作區**——以零肥大框架的高效能編輯器整合深層子文件、雙向連結圖譜、看板任務、行事曆、一鍵靜態站發布、BYOK AI 與原生 MCP 伺服器。

- **線上體驗 Live Demo**：[https://nraft-docs-rebecca.fly.dev](https://nraft-docs-rebecca.fly.dev)

---

## 解決什麼問題與產品價值 What Problem It Solves & Value Delivered

- **解決什麼問題（Problem Solved）**：
  - 傳統雲端知識庫（如 Notion / Craft）高度依賴重型雲端資料庫與肥大富文本編輯器（ProseMirror / Slate），自託管與維運門檻高、離線體驗弱、資料遭平台鎖定。
  - 常見編輯器在中文 IME 組字輸入、深層 Page-in-Page 巢狀子文件、跨文件任務與行事曆整合，以及對接外部 AI Agent / MCP 生態時容易出現斷層與效能瓶頸。
- **產生什麼價值（Value Delivered）**：
  - **極低維運成本與完整資料自主權**：採用「POSIX 原子檔案儲存（`os.Rename` + 路徑級讀寫鎖）＋ 無 CGO 嵌入式純 Go SQLite 自癒索引（`modernc.org/sqlite`）＋ Cloudflare R2 Write-Behind 非同步雲端備援」架構，免除 MySQL / PostgreSQL 維運，單機 **256MB RAM** 容器（`< 30MB` 映像）即可長期穩定運行。
  - **全流程知識協作＋AI 原生整合**：在單一極輕量 Preact 10 + Signals 前端內打通寫作、知識圖譜、心智圖、看板任務、每日筆記行事曆、10+ 內建官方插件、BYOK AI 串流代理、標準 **JSON-RPC 2.0 MCP Server（`/api/v1/mcp`）** 與一鍵靜態站點發布至 Cloudflare Pages/R2。
  - **企業級安全防禦**：內建 JWT 單帳號工作階段撤銷、SSRF 阻斷、路徑穿越防護、公開分享隱私隔離與前端敏感金鑰偵測。

---

## 核心功能 Highlights

- **零肥大框架區塊編輯器**：原生 `contentEditable` + Preact Signals 驅動，專為中文 IME 組字提供防抖保護；支援拖曳排序、Page-in-Page 卡片與深層子文件、折疊清單（Toggle）、Callout、程式碼區塊、表格公式、Mermaid 圖表、TeX 公式、簡報模式與 4 頁籤左側大綱／搜尋取代／附件／任務面板。
- **視覺化關聯探索**：以 D3.js (`d3-force` / `d3-hierarchy`) 打造即時互動式**雙向連結知識圖譜**與**層級心智圖**。
- **統一任務看板與行事曆**：自動彙整跨文件待辦事項，提供多欄拖曳看板（TasksHub Kanban）與雙欄每日筆記時間軸（Calendar Hub）。
- **原生 AI 與 MCP 生態整合**：
  - **BYOK AI 串流助手**：相容 OpenRouter / OpenAI / 本地 Ollama，支援內文摘要、潤飾與問答。
  - **標準 MCP Server（`/api/v1/mcp`）**：讓外部 AI 編碼代理與桌面客戶端透過 Model Context Protocol 安全讀寫與檢索您的知識庫。
- **內建插件市場（10+ 官方精選插件）**：涵蓋字數與閱讀時間統計列、專注番茄鐘、Mermaid 架構範本包、OKR / Sprint 範本、Obsidian 雙鏈匯出與 Webhook / MCP 連接器。
- **一鍵靜態站點發布**：將筆記或資料夾編譯為乾淨獨立的靜態 HTML，支援透過 Cloudflare Pages Direct Upload API 或 R2 零成本部署至全球 CDN。
- **離線韌性與多端 RWD**：結合 IndexedDB + Service Worker 離線快取、Morandi / Nraft 雙色主題與 6 組強調色、完整行動端體驗。

---

## 技術架構 Architecture

- **前端（`frontend/`）**：Preact 10 + `@preact/signals` + TypeScript 5.7 + Vite 6 + SCSS + D3.js v7 + IndexedDB / Service Worker。
- **後端（`backend/`）**：Go 1.26 + `chi/v5` + `golang-jwt/jwt/v5` + `modernc.org/sqlite`（純 Go 無 CGO 自癒全文／關聯索引）+ `aws-sdk-go-v2/service/s3`（Cloudflare R2 Write-Behind 佇列同步）。
- **資料持久化**：多租戶工作區檔案隔離（`data/workspaces/{ws_id}/docs/*.json`、`meta.json`、`graph.json`），無需任何外部資料庫伺服器。
- **測試防護網**：後端具備 30+ 支涵蓋資安（SSRF / 路徑穿越 / 公開隱私隔離 / 工作階段撤銷）與併發對抗的 Go 測試；前端具備 Vitest 單元與 Tier 1–4 回歸測試。

---

## 本地快速啟動 Quick Start

### 1. 啟動 Go 後端伺服器
```bash
cd backend
# 預設監聽 http://localhost:8080，資料儲存於 backend/data
go run ./cmd/server/main.go
```

### 2. 啟動 Preact 前端開發伺服器
```bash
cd frontend
npm install
# 預設監聽 http://localhost:5173
npm run dev
```

瀏覽器造訪 `http://localhost:5173` 即可註冊工作區體驗區塊編輯、`@` 雙向連結、D3 知識圖譜／心智圖、看板任務、一鍵靜態站發布與 BYOK AI 助手。

---

## 生產構建與雲端部署 Production & Deployment

### Docker 單容器（前後端合一，映像 `< 30MB`）
```bash
docker build -t nraft-do .
docker run -p 8080:8080 -v nraft_data:/app/data nraft-do
```

### Fly.io 一鍵部署（256MB RAM + 持久化磁碟）
專案已內附 `fly.toml`（設定 256MB RAM 與持久化掛載 `/app/data`）：
```bash
fly deploy
```

### 手動分別編譯
```bash
# 前端靜態產物 -> frontend/dist/
cd frontend && npm run build

# 後端無 CGO 靜態二進位檔 -> backend/nraft-server
cd backend && CGO_ENABLED=0 go build -ldflags="-w -s" -o nraft-server ./cmd/server/main.go
./nraft-server
```

### Cloudflare Pages 免費靜態發布配置
1. 登入 [Cloudflare Dashboard](https://dash.cloudflare.com/) 取得 **Account ID** 與具備 `Cloudflare Pages - Edit` 權限的 **API Token**。
2. 建立 Direct Upload 類型的 Pages 專案並於 Nraft.do「設定」填入憑證。
3. 點擊頂欄「一鍵發布」即可自動部署至 `https://<your-project>.pages.dev/<slug>.html`。

---

## 作者與授權 Author & License

- **Author**: [gjellerup1857](https://github.com/gjellerup1857)
- **Live Demo**: [https://nraft-docs-rebecca.fly.dev](https://nraft-docs-rebecca.fly.dev)
