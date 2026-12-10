package handler

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// NewPublicHandler 建立處理 /public/* 靜態發布內容的 HTTP Handler
// 支援安全隔離防護、防止目錄清單外洩、正確 Content-Type 與快取控制標頭 (Cache-Control)
func NewPublicHandler(absDataDir string) http.Handler {
	return http.StripPrefix("/public/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cleanPath := filepath.Clean(r.URL.Path)
		parts := strings.SplitN(strings.Trim(cleanPath, "/"), "/", 2)
		if len(parts) < 2 {
			http.NotFound(w, r)
			return
		}
		wsID := parts[0]
		subPath := parts[1]

		// 1. wsID 安全校驗：不得為空且必須符合嚴格安全識別字白名單
		if !isSafeDocID(wsID) {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}

		// 2. subPath 安全防護：阻擋路徑穿越與對內部私密文件、元資料或圖譜的未授權窺探
		if strings.Contains(subPath, "..") ||
			strings.HasPrefix(subPath, "docs") ||
			strings.HasPrefix(subPath, "meta.json") ||
			strings.HasPrefix(subPath, "graph.json") {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}

		basePublicDir := filepath.Clean(filepath.Join(absDataDir, "workspaces", wsID, "public"))
		filePath := filepath.Clean(filepath.Join(basePublicDir, subPath))

		// 3. 嚴格驗證路徑邊界，確保絕對不逃逸出 basePublicDir
		rel, err := filepath.Rel(basePublicDir, filePath)
		if err != nil || strings.HasPrefix(rel, "..") {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}

		// 4. 防禦 Directory Listing（目錄清單外洩）
		info, err := os.Stat(filePath)
		if err != nil {
			if os.IsNotExist(err) {
				http.NotFound(w, r)
				return
			}
			http.Error(w, "Internal Server Error", http.StatusInternalServerError)
			return
		}

		if info.IsDir() {
			// 若為目錄，僅當目錄內含有 index.html 時才提供服務，否則禁止列出目錄檔案清單
			indexCandidate := filepath.Join(filePath, "index.html")
			indexInfo, err := os.Stat(indexCandidate)
			if err != nil || indexInfo.IsDir() {
				http.NotFound(w, r)
				return
			}
			filePath = indexCandidate
		}

		// 快取控制與基礎安全防禦標頭
		w.Header().Set("Cache-Control", "public, max-age=0, must-revalidate")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")

		// 內容型態 Content-Type 與防 XSS 安全標頭設置
		lower := strings.ToLower(filePath)
		switch {
		case strings.HasSuffix(lower, ".html") || strings.HasSuffix(lower, ".htm"):
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Content-Security-Policy", "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline' https:; font-src 'self' https: data:; script-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
		case strings.HasSuffix(lower, ".css"):
			w.Header().Set("Content-Type", "text/css; charset=utf-8")
		case strings.HasSuffix(lower, ".js"):
			w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
		case strings.HasSuffix(lower, ".json"):
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
		case strings.HasSuffix(lower, ".svg"):
			w.Header().Set("Content-Type", "application/octet-stream")
			w.Header().Set("Content-Disposition", "attachment")
		}

		http.ServeFile(w, r, filePath)
	}))
}
