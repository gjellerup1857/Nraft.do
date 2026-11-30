# Nraft.do - 協作知識管理應用

Nraft.do 是一款輕量、去中心化、無傳統資料庫依賴的雙向連結知識管理 Web 應用。
採用純檔案系統儲存文檔與元資料索引，具備離線韌性（IndexedDB + Service Worker）、D3.js 力導向知識圖譜與心智圖、一鍵靜態站點發布、以及相容 OpenRouter / Ollama / OpenAI 的 BYOK 內建 AI 串流代理。

---

## 🛠️ 技術棧

- **前端**：Preact 10 + Vite + TypeScript + SCSS + D3.js (d3-force, d3-hierarchy) + @preact/signals
- **後端**：Go 1.23+ (`go-chi/chi/v5` 輕量路由庫、JWT 認證、Atomic File I/O)
- **資料儲存**：純檔案儲存 (`data/workspaces/{ws_id}/docs/*.json`、`meta.json`、`graph.json`)，無任何 MySQL / MongoDB / PostgreSQL / Firebase 等外部資料庫依賴。

---

## 🚀 本地快速啟動

### 1. 啟動 Go 後端伺服器
```bash
cd backend
# 啟動後端 (預設監聽 http://localhost:8080，資料儲存於 backend/data)
go run ./cmd/server/main.go
```

### 2. 啟動 Preact 前端開發伺服器
```bash
cd frontend
# 安裝依賴 (如尚未安裝)
npm install
# 啟動 Vite 開發伺服器 (預設監聽 http://localhost:5173)
npm run dev
```

瀏覽器造訪 `http://localhost:5173` 即可開始體驗：
1. 註冊任意電子信箱與密碼，系統自動建立獨立工作區與目錄樹。
2. 在區塊編輯器輸入文字，輸入 `@` 即可彈出關聯選單或一鍵快速建立新筆記。
3. 側邊欄切換「🕸️ 知識關聯圖譜」或「🌿 層級心智圖」進行互動式探索。
4. 點擊頂欄「🚀 一鍵發布」，即可將筆記編譯為乾淨獨立的靜態 HTML 或多頁資料夾站點。若在「⚙️ 設定」中配置了 Cloudflare Pages 憑證，將自動透過 Direct Upload API 部署至全球免費 CDN (生成 `https://<專案名>.pages.dev/<slug>.html`)，供任何外網訪客即時瀏覽！
5. 點擊頂欄「⚙️ 設定 (BYOK)」，填入您的 OpenRouter 或本地 Ollama Key，即可於右側「🤖 AI 助手」進行摘要、潤飾與問答。

---

## ☁️ Cloudflare Pages 免費發布配置 (零成本、不限數量)

1. 登入 [Cloudflare Dashboard](https://dash.cloudflare.com/) 取得您的 **Account ID**。
2. 建立具備 `Cloudflare Pages - Edit` 權限的 **API Token**。
3. 建立一個 Direct Upload 類型的 Pages 專案（或指定 Project Name）。
4. 在 Nraft.do 應用頂欄點擊「⚙️ 設定」，貼入 Account ID、API Token 與 Project Name 儲存。
5. 之後每一次點擊「🚀 一鍵發布」，後端將自動將筆記推播至全球 Anycast CDN，並生成官方 `https://<your-project>.pages.dev/...` 公開網址！

---

## 📦 生產構建與部署

### 前端靜態構建
```bash
cd frontend
npm run build
# 產物輸出至 frontend/dist/，可直接部署至 Cloudflare Pages、Vercel 或 Nginx
```

### 後端編譯
```bash
cd backend
CGO_ENABLED=0 go build -ldflags="-w -s" -o nraft-server ./cmd/server/main.go
# 執行二進位檔
./nraft-server
```
