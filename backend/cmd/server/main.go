package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/go-chi/cors"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/config"
	"nraft.do/backend/internal/email"
	"nraft.do/backend/internal/handler"
	"nraft.do/backend/internal/publish"
	"nraft.do/backend/internal/storage"
)

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	dataDir := os.Getenv("DATA_DIR")
	if dataDir == "" {
		dataDir = "./data"
	}

	absDataDir, err := filepath.Abs(dataDir)
	if err != nil {
		log.Fatalf("Failed to resolve data directory: %v", err)
	}
	_ = os.MkdirAll(absDataDir, 0755)

	log.Printf("[Nraft.do] Storage directory initialized at: %s", absDataDir)

	appCtx, stopSignals := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stopSignals()

	// 載入全域伺服器端 Cloudflare R2 憑證
	r2Cfg := config.LoadR2Config()

	// [H-S09] 生產環境強制要求高強度 JWT_SECRET（至少 32 bytes），缺失或過短一律拒絕啟動
	isProd := os.Getenv("FLY_APP_NAME") != "" ||
		strings.EqualFold(strings.TrimSpace(os.Getenv("ENV")), "production") ||
		strings.EqualFold(strings.TrimSpace(os.Getenv("GO_ENV")), "production")
	jwtSecret := config.LoadJWTSecret()
	if isProd && len(jwtSecret) < 32 {
		log.Fatalf("[Nraft.do] ❌ 生產環境必須設定長度至少 32 bytes 的 JWT_SECRET 環境變數，拒絕啟動")
	}
	if jwtSecret != "" {
		auth.SetSecret(jwtSecret)
		log.Printf("[Nraft.do] 🔐 已從環境變數載入 JWT_SECRET 簽章金鑰")
	} else {
		log.Printf("[Nraft.do] ⚠️ 尚未設定 JWT_SECRET 環境變數，目前使用程序啟動隨機金鑰；對外發布前請務必注入高強度 JWT_SECRET")
	}
	var r2Publisher *publish.R2Publisher
	var r2Queue *storage.WriteBehindQueue
	if r2Cfg != nil && r2Cfg.IsValid() {
		var err error
		r2Publisher, err = publish.NewR2Publisher(r2Cfg)
		if err != nil {
			log.Printf("[Nraft.do] ⚠️ 初始化 Cloudflare R2 Publisher 失敗: %v", err)
		} else {
			log.Printf("[Nraft.do] 🚀 全域 Cloudflare R2 發布服務已就緒 (Bucket: %s)", r2Cfg.BucketName)
			r2Queue = storage.NewWriteBehindQueue(storage.WriteBehindOptions{
				Debounce:    200 * time.Millisecond,
				MaxWorkers:  4,
				MaxRetries:  3,
				BaseBackoff: 300 * time.Millisecond,
				JobTimeout:  20 * time.Second,
			})
		}
	} else {
		log.Printf("[Nraft.do] ℹ️ 未檢測到完整 R2 憑證，使用本機靜態路由作為發布模式")
	}

	r := chi.NewRouter()

	// 基礎中介軟體
	r.Use(middleware.RequestID)
	r.Use(middleware.RealIP)
	r.Use(middleware.Logger)
	r.Use(middleware.Recoverer)

	// [M-01] CORS 跨域配置：移除萬用 "*" 並關閉 AllowCredentials（認證改走 Authorization: Bearer）
	r.Use(cors.Handler(cors.Options{
		AllowedOrigins:   buildAllowedCORSOrigins(),
		AllowedMethods:   []string{"GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"},
		AllowedHeaders:   []string{"Accept", "Authorization", "Content-Type", "X-CSRF-Token"},
		ExposedHeaders:   []string{"Link"},
		AllowCredentials: false,
		MaxAge:           300,
	}))

	// 實例化各模組 Handler（注入背景 Write-Behind R2 同步佇列）
	authHandler := &handler.AuthHandler{DataDir: absDataDir, R2Publisher: r2Publisher}
	docHandler := &handler.DocHandler{DataDir: absDataDir, R2Publisher: r2Publisher, R2Queue: r2Queue}
	graphHandler := &handler.GraphHandler{DataDir: absDataDir}
	publishHandler := &handler.PublishHandler{DataDir: absDataDir, R2Publisher: r2Publisher, R2Queue: r2Queue}
	aiHandler := &handler.AIHandler{DataDir: absDataDir, R2Publisher: r2Publisher, R2Queue: r2Queue}
	syncHandler := &handler.SyncHandler{DataDir: absDataDir, DocHandler: docHandler, R2Publisher: r2Publisher, R2Queue: r2Queue}
	workspaceHandler := &handler.WorkspaceHandler{DataDir: absDataDir, R2Publisher: r2Publisher, R2Queue: r2Queue, Mailer: email.NewMailerFromEnv()}
	attachmentHandler := &handler.AttachmentHandler{DataDir: absDataDir, R2Publisher: r2Publisher, R2Queue: r2Queue}
	pluginHandler := &handler.PluginHandler{DataDir: absDataDir, R2Publisher: r2Publisher, R2Queue: r2Queue}
	mcpHandler := &handler.MCPHandler{DataDir: absDataDir, R2Publisher: r2Publisher, R2Queue: r2Queue}
	taskHandler := &handler.TaskHandler{DataDir: absDataDir, DocHandler: docHandler, R2Publisher: r2Publisher, R2Queue: r2Queue}
	linkPreviewHandler := &handler.LinkPreviewHandler{}

	// 若配置了 Cloudflare R2，將 R2 作為唯一持久化雲端儲存中心，開機即從 R2 恢復全域資料
	if r2Publisher != nil {
		restoreCtx, restoreCancel := context.WithTimeout(appCtx, 60*time.Second)
		if err := r2Publisher.RestoreFromR2(restoreCtx, absDataDir); err != nil {
			log.Printf("[Nraft.do] ⚠️ 從 Cloudflare R2 恢復資料時發生警告: %v", err)
		} else {
			log.Printf("[Nraft.do] ☁️ 已成功將 Cloudflare R2 作為雲端資料中心並恢復至本地暫存")
		}
		restoreCancel()
	}

	// 啟動時立即補齊本地用戶與工作區權限元資料，並確保獨立資料夾結構同步至 Cloudflare R2
	handler.EnsureDataAndR2Isolation(absDataDir, nil)
	if r2Publisher != nil {
		go handler.EnsureDataAndR2Isolation(absDataDir, r2Publisher)
	}
	// 啟動後背景檢查既有公開文件，若靜態 HTML 缺漏或渲染模板升級則自動重編並同步至 R2
	go docHandler.RefreshStalePublicDocs(appCtx)

	// 啟動每 60 秒背景到期提醒掃描器（掃描所有工作區 index.sqlite 並寫入通知中心）
	taskHandler.StartReminderScanner(appCtx, 60*time.Second)

	// 1. 公開 API 端點
	r.Get("/api/v1/auth/config", authHandler.GetPublicAuthConfig)
	r.Post("/api/v1/auth/register", authHandler.Register)
	r.Post("/api/v1/auth/login", authHandler.Login)
	r.Post("/api/v1/auth/sso", authHandler.SSOLogin)
	r.Post("/api/v1/auth/google", authHandler.GoogleLogin)
	r.Post("/api/v1/workspaces/accept-invite", workspaceHandler.AcceptInvite)

	// 1.5 公開協作/分享文檔存取與更新 (支援 link_edit 與 link_view，免登入或跨工作區存取)
	r.Get("/api/v1/public/docs/{id}", docHandler.GetPublicSharedDoc)
	r.Put("/api/v1/public/docs/{id}", docHandler.SavePublicSharedDoc)
	r.Post("/api/v1/public/docs/{id}/blocks/{blockId}/comments", taskHandler.CreatePublicBlockComment)
	r.Post("/api/v1/public/docs/{id}/blocks/{blockId}/reactions", taskHandler.TogglePublicBlockReaction)
	r.Post("/api/v1/ai/chat", aiHandler.StreamChat)
	r.Post("/api/v1/ai/models", aiHandler.FetchModels)

	// 2. 公開靜態發布頁面存取 (提供 HTML 渲染與安全防護)
	r.Handle("/public/*", handler.NewPublicHandler(absDataDir))

	// 3. 需要 JWT 身分認證的工作區端點（含單帳號 TokenVersion 工作階段撤銷檢核，向後相容既有工作階段）
	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddlewareWithRevocation(handler.NewTokenVersionChecker(absDataDir)))

		// 單帳號撤銷所有裝置工作階段（遞增該帳號 TokenVersion，不動筆記與其他帳號）
		protected.Post("/api/v1/auth/revoke-sessions", authHandler.RevokeSessions)

		// 開源 MCP (Model Context Protocol) JSON-RPC 2.0 服務端點（強制 JWT 認證與工作區權限授權）
		protected.Handle("/api/v1/mcp", mcpHandler)

		// 網頁連結卡片 Metadata 安全預覽抓取（含 SSRF 防護）
		protected.Post("/api/v1/link-preview", linkPreviewHandler.FetchPreview)

		// 工作區全域列表、建立與切換空間
		protected.Get("/api/v1/workspaces", workspaceHandler.ListWorkspaces)
		protected.Post("/api/v1/workspaces", workspaceHandler.CreateWorkspace)
		protected.Post("/api/v1/workspaces/switch", workspaceHandler.SwitchWorkspace)

		// 全域「與我共享」文檔列表 (跨工作區彙整被其他帳戶分享、可編輯/閱讀的所有文件)
		protected.Get("/api/v1/shared-docs", docHandler.ListSharedWithMeDocs)

		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(handler.WorkspaceAccessMiddleware(absDataDir))

			// 空間成員與 Email 邀請
			ws.Get("/members", workspaceHandler.GetMembers)
			ws.Post("/invite", workspaceHandler.InviteMember)
			ws.Delete("/members/{email}", workspaceHandler.RemoveMember)

			// 元資料與目錄樹
			ws.Get("/meta", docHandler.GetMeta)
			ws.Put("/settings", syncHandler.UpdateSettings)
			ws.Post("/folders", docHandler.CreateFolder)
			ws.Put("/folders/{id}", docHandler.UpdateFolder)
			ws.Delete("/folders/{id}", docHandler.DeleteFolder)
			ws.Get("/folders/{id}/export", docHandler.ExportFolder)

			// 文件操作與排序
			ws.Get("/docs/{id}", docHandler.GetDoc)
			ws.Put("/docs/{id}", docHandler.SaveDoc)
			ws.Post("/docs/reorder", docHandler.ReorderDocs)
			ws.Post("/docs/batch-delete", docHandler.BatchDeleteDocs)
			ws.Post("/docs/{id}/move", docHandler.MoveDoc)
			ws.Post("/docs/quick-create", docHandler.QuickCreateDoc)
			ws.Delete("/docs/{id}", docHandler.DeleteDoc)
			ws.Get("/docs/{id}/export", docHandler.ExportDoc)

			// P0-1 全域統一任務與到期提醒通知中心
			ws.Get("/tasks", taskHandler.ListTasks)
			ws.Patch("/tasks/{docId}/{blockId}", taskHandler.PatchTask)
			ws.Post("/tasks/batch-create", taskHandler.BatchCreateTasks)
			ws.Get("/notifications", taskHandler.ListNotifications)
			ws.Post("/notifications/read", taskHandler.MarkNotificationsRead)
			ws.Delete("/notifications/{id}", taskHandler.DeleteNotification)
			ws.Post("/comments", taskHandler.CreateComment)
			ws.Get("/reminders", taskHandler.ListReminders)
			ws.Post("/reminders", taskHandler.CreateReminder)
			ws.Patch("/reminders/{id}", taskHandler.PatchReminder)
			ws.Delete("/reminders/{id}", taskHandler.DeleteReminder)

			// 垃圾桶生命週期管理
			ws.Get("/trash", docHandler.GetTrash)
			ws.Delete("/trash", docHandler.EmptyTrash)
			ws.Post("/docs/{id}/restore", docHandler.RestoreDoc)
			ws.Delete("/trash/{id}", docHandler.PurgeTrashDoc)

			// 全文搜尋與標籤統計
			ws.Get("/search", docHandler.SearchDocs)
			ws.Get("/tags", docHandler.GetTags)

			// 靜態網頁發布
			ws.Post("/docs/{id}/publish", publishHandler.PublishDoc)
			ws.Post("/docs/{id}/unpublish", publishHandler.Unpublish)
			ws.Post("/folders/{folderId}/publish", publishHandler.PublishFolder)

			// 知識圖譜與心智圖
			ws.Get("/graph", graphHandler.GetGraph)
			ws.Get("/mindmap", graphHandler.GetMindmap)

			// 離線快取同步
			ws.Get("/sync/recent", syncHandler.GetRecentDocs)
			ws.Post("/sync/conflict-check", syncHandler.SyncDocWithConflictCheck)

			// AI 串流代理 (SSE)、即時模型目錄取得與對話紀錄管理 (預設 14 天未開啟自動清理)
			ws.Post("/ai/chat", aiHandler.StreamChat)
			ws.Post("/ai/models", aiHandler.FetchModels)
			ws.Get("/ai/conversations", aiHandler.ListConversations)
			ws.Put("/ai/conversations/{id}", aiHandler.UpsertConversation)
			ws.Post("/ai/conversations/{id}/open", aiHandler.TouchConversationOpened)
			ws.Delete("/ai/conversations/{id}", aiHandler.DeleteConversation)

			// 檔案附件上傳與下載
			ws.Post("/attachments", attachmentHandler.UploadAttachment)
			ws.Get("/attachments/{id}", attachmentHandler.DownloadAttachment)

			// 插件市場狀態與 Webhook 安全代理
			ws.Get("/plugins", pluginHandler.GetPlugins)
			ws.Put("/plugins", pluginHandler.UpdatePlugins)
			ws.Post("/plugins/webhook", pluginHandler.TriggerWebhook)
		})
	})

	// 4. 前端靜態網站與 SPA 支援 (讓容器或雲端能直接單端口對外服務)
	staticDir := os.Getenv("STATIC_DIR")
	if staticDir == "" {
		staticDir = "../frontend/dist"
	}
	if absStatic, err := filepath.Abs(staticDir); err == nil {
		if info, err := os.Stat(absStatic); err == nil && info.IsDir() {
			log.Printf("[Nraft.do] 🌐 靜態前端資源已掛載: %s", absStatic)
			fileServer := http.FileServer(http.Dir(absStatic))
			r.Get("/*", func(w http.ResponseWriter, req *http.Request) {
				cleanPath := path.Clean("/" + req.URL.Path)
				if cleanPath == "/" || cleanPath == "/index.html" || cleanPath == "/sw.js" {
					w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0")
					w.Header().Set("Pragma", "no-cache")
					w.Header().Set("Expires", "0")
				}
				cleanRel := strings.TrimPrefix(cleanPath, "/")
				if cleanRel != "" {
					filePath := filepath.Join(absStatic, filepath.FromSlash(cleanRel))
					if relCheck, relErr := filepath.Rel(absStatic, filePath); relErr == nil && relCheck != ".." && !strings.HasPrefix(relCheck, ".."+string(os.PathSeparator)) {
						if info, statErr := os.Stat(filePath); statErr == nil && !info.IsDir() {
							fileServer.ServeHTTP(w, req)
							return
						}
					}
				}
				w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0")
				http.ServeFile(w, req, filepath.Join(absStatic, "index.html"))
			})
		}
	}

	serverAddr := fmt.Sprintf(":%s", port)
	srv := &http.Server{
		Addr:              serverAddr,
		Handler:           r,
		ReadHeaderTimeout: 15 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		log.Printf("[Nraft.do] Server listening on http://localhost%s", serverAddr)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	select {
	case err := <-errCh:
		if err != nil {
			log.Fatalf("Server terminated: %v", err)
		}
	case <-appCtx.Done():
		log.Printf("[Nraft.do] 正在優雅關機：停止接收新連線並排空背景同步佇列...")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			log.Printf("[Nraft.do] ⚠️ HTTP Server 優雅關機超時: %v", err)
		}
		if r2Queue != nil {
			if err := r2Queue.Close(shutdownCtx); err != nil {
				log.Printf("[Nraft.do] ⚠️ WriteBehindQueue 排空超時: %v", err)
			}
		}
		storage.CloseAllWorkspaceIndexes()
		log.Printf("[Nraft.do] 優雅關機完成")
	}
}

func buildAllowedCORSOrigins() []string {
	origins := []string{"http://localhost:5173", "http://localhost:3000"}
	seen := map[string]bool{
		"http://localhost:5173": true,
		"http://localhost:3000": true,
	}
	if raw := strings.TrimSpace(os.Getenv("CORS_ALLOWED_ORIGINS")); raw != "" {
		for _, part := range strings.Split(raw, ",") {
			origin := strings.TrimRight(strings.TrimSpace(part), "/")
			if origin == "" || origin == "*" {
				continue
			}
			if !seen[origin] {
				seen[origin] = true
				origins = append(origins, origin)
			}
		}
	}
	return origins
}
