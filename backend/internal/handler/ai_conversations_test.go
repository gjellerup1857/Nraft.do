package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

func TestAIConversations_CRUD_Retention14Days_UserIsolation_And_R2Restore(t *testing.T) {
	tempDir, publisher, _ := setupExtendedTestEnv(t)

	baseTime := time.Date(2026, 11, 1, 10, 0, 0, 0, time.UTC)
	currentTime := baseTime

	authHandler := &AuthHandler{DataDir: tempDir, R2Publisher: publisher}
	wsHandler := &WorkspaceHandler{DataDir: tempDir, R2Publisher: publisher}
	aiHandler := &AIHandler{
		DataDir:     tempDir,
		R2Publisher: publisher,
		NowFunc:     func() time.Time { return currentTime },
	}

	r := chi.NewRouter()
	r.Post("/api/v1/auth/sso", authHandler.SSOLogin)
	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddleware)
		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(WorkspaceAccessMiddleware(tempDir))
			ws.Post("/invite", wsHandler.InviteMember)
			ws.Get("/ai/conversations", aiHandler.ListConversations)
			ws.Put("/ai/conversations/{id}", aiHandler.UpsertConversation)
			ws.Post("/ai/conversations/{id}/open", aiHandler.TouchConversationOpened)
			ws.Delete("/ai/conversations/{id}", aiHandler.DeleteConversation)
		})
	})

	loginUser := func(email, name string) (string, string) {
		body, _ := json.Marshal(map[string]string{
			"provider":    "google",
			"email":       email,
			"displayName": name,
		})
		req := httptest.NewRequest("POST", "/api/v1/auth/sso", bytes.NewReader(body))
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("登入失敗 %s: %d %s", email, w.Code, w.Body.String())
		}
		var res struct {
			Data struct {
				Token       string `json:"token"`
				WorkspaceID string `json:"workspaceId"`
			} `json:"data"`
		}
		_ = json.Unmarshal(w.Body.Bytes(), &res)
		return res.Data.Token, res.Data.WorkspaceID
	}

	aliceToken, aliceWs := loginUser("alice@nraft.test", "Alice")
	bobToken, _ := loginUser("bob@nraft.test", "Bob")

	// 邀請 Bob 成為 Alice 工作區編輯者，驗證同工作區下不同使用者的 AI 對話紀錄彼此隔離
	inviteBody, _ := json.Marshal(map[string]string{"email": "bob@nraft.test", "name": "Bob", "role": "editor"})
	invReq := httptest.NewRequest("POST", "/api/v1/workspaces/"+aliceWs+"/invite", bytes.NewReader(inviteBody))
	invReq.Header.Set("Authorization", "Bearer "+aliceToken)
	invRec := httptest.NewRecorder()
	r.ServeHTTP(invRec, invReq)
	if invRec.Code != http.StatusOK {
		t.Fatalf("邀請 Bob 失敗: %d %s", invRec.Code, invRec.Body.String())
	}

	upsertConv := func(tok, id, title, userMsg, aiMsg string) *httptest.ResponseRecorder {
		payload := model.AIConversation{
			ID:    id,
			Title: title,
			Model: "deepseek/deepseek-v4.1-flash",
			Messages: []model.AIChatMessage{
				{ID: "welcome-1", Role: "ai", Content: "您好", IsWelcome: true, ShowQuickActions: true, Timestamp: "10:00"},
				{ID: "u-1", Role: "user", Content: userMsg, Timestamp: "10:01"},
				{ID: "a-1", Role: "ai", Content: aiMsg, Timestamp: "10:01"},
			},
		}
		b, _ := json.Marshal(payload)
		req := httptest.NewRequest("PUT", "/api/v1/workspaces/"+aliceWs+"/ai/conversations/"+id, bytes.NewReader(b))
		req.Header.Set("Authorization", "Bearer "+tok)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		return rec
	}

	listConvs := func(tok string) []model.AIConversation {
		req := httptest.NewRequest("GET", "/api/v1/workspaces/"+aliceWs+"/ai/conversations", nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("讀取對話列表失敗: %d %s", rec.Code, rec.Body.String())
		}
		var res struct {
			Code          int                    `json:"code"`
			RetentionDays int                    `json:"retentionDays"`
			Data          []model.AIConversation `json:"data"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
			t.Fatalf("解析列表失敗: %v", err)
		}
		if res.RetentionDays != 14 {
			t.Fatalf("預期保留天數為 14，實際 %d", res.RetentionDays)
		}
		return res.Data
	}

	// 1. 驗證拒絕空對話（僅有歡迎訊息、無使用者提問）
	emptyBody, _ := json.Marshal(model.AIConversation{
		ID:       "conv-empty",
		Title:    "空對話",
		Messages: []model.AIChatMessage{{ID: "w", Role: "ai", Content: "hi", IsWelcome: true}},
	})
	emptyReq := httptest.NewRequest("PUT", "/api/v1/workspaces/"+aliceWs+"/ai/conversations/conv-empty", bytes.NewReader(emptyBody))
	emptyReq.Header.Set("Authorization", "Bearer "+aliceToken)
	emptyRec := httptest.NewRecorder()
	r.ServeHTTP(emptyRec, emptyReq)
	if emptyRec.Code != http.StatusBadRequest {
		t.Fatalf("預期空對話回 400，實際 %d", emptyRec.Code)
	}

	// 2. 驗證拒絕不安全對話 ID（路徑穿越）
	badReq := httptest.NewRequest("DELETE", "/api/v1/workspaces/"+aliceWs+"/ai/conversations/..evil", nil)
	badReq.Header.Set("Authorization", "Bearer "+aliceToken)
	badRec := httptest.NewRecorder()
	r.ServeHTTP(badRec, badReq)
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("預期非法 ID 回 400，實際 %d", badRec.Code)
	}

	// 3. Alice 在 Day 0 建立兩筆對話 conv-a 與 conv-b
	if rec := upsertConv(aliceToken, "conv-a", "後台導入AI 摘要", "請整理摘要", "重點如下..."); rec.Code != http.StatusOK {
		t.Fatalf("建立 conv-a 失敗: %d %s", rec.Code, rec.Body.String())
	}
	currentTime = baseTime.Add(5 * time.Minute)
	if rec := upsertConv(aliceToken, "conv-b", "自然語言查詢分析", "幫我寫規格", "規格草稿..."); rec.Code != http.StatusOK {
		t.Fatalf("建立 conv-b 失敗: %d %s", rec.Code, rec.Body.String())
	}

	// 驗證順序（最新開啟的 conv-b 排第一）
	aliceList := listConvs(aliceToken)
	if len(aliceList) != 2 || aliceList[0].ID != "conv-b" || aliceList[1].ID != "conv-a" {
		t.Fatalf("預期 [conv-b, conv-a]，實際: %+v", aliceList)
	}

	// 4. 驗證使用者隔離：Bob 在同工作區看不到 Alice 的對話，也無法刪除 Alice 的對話
	bobList := listConvs(bobToken)
	if len(bobList) != 0 {
		t.Fatalf("Bob 不應看到 Alice 的對話紀錄，實際看到 %d 筆", len(bobList))
	}
	bobDelReq := httptest.NewRequest("DELETE", "/api/v1/workspaces/"+aliceWs+"/ai/conversations/conv-a", nil)
	bobDelReq.Header.Set("Authorization", "Bearer "+bobToken)
	bobDelRec := httptest.NewRecorder()
	r.ServeHTTP(bobDelRec, bobDelReq)
	if len(listConvs(aliceToken)) != 2 {
		t.Fatalf("Bob 刪除操作不應影響 Alice 的對話紀錄")
	}

	// 5. Day 13 23:59：兩筆皆尚未滿 14 天 -> 兩筆皆保留；此時 Alice 開啟 conv-a 刷新其 lastOpenedAt
	currentTime = baseTime.Add(14*24*time.Hour - 1*time.Minute)
	if got := listConvs(aliceToken); len(got) != 2 {
		t.Fatalf("13 天 23 小時 59 分應保留兩筆對話，實際 %d", len(got))
	}
	openReq := httptest.NewRequest("POST", "/api/v1/workspaces/"+aliceWs+"/ai/conversations/conv-a/open", nil)
	openReq.Header.Set("Authorization", "Bearer "+aliceToken)
	openRec := httptest.NewRecorder()
	r.ServeHTTP(openRec, openReq)
	if openRec.Code != http.StatusOK {
		t.Fatalf("開啟 conv-a 失敗: %d %s", openRec.Code, openRec.Body.String())
	}

	// 6. Day 14 + 10 分鐘：conv-b 已超過 14 天未開啟應自動刪除；conv-a 剛開啟過，應保留！
	currentTime = baseTime.Add(14*24*time.Hour + 10*time.Minute)
	afterExpiry := listConvs(aliceToken)
	if len(afterExpiry) != 1 || afterExpiry[0].ID != "conv-a" {
		t.Fatalf("滿 14 天後預期僅保留剛開啟的 conv-a，實際: %+v", afterExpiry)
	}

	// 確認磁碟持久化檔也已確實移除 conv-b
	convDir := filepath.Join(tempDir, "workspaces", aliceWs, "ai_conversations")
	entries, err := os.ReadDir(convDir)
	if err != nil || len(entries) == 0 {
		t.Fatalf("預期存在本地對話紀錄檔案: %v", err)
	}
	var diskStore model.AIConversationStore
	if err := storage.ReadJSON(filepath.Join(convDir, entries[0].Name()), &diskStore); err != nil {
		t.Fatalf("讀取磁碟對話檔失敗: %v", err)
	}
	if len(diskStore.Conversations) != 1 || diskStore.Conversations[0].ID != "conv-a" {
		t.Fatalf("磁碟檔案未正確清除過期對話: %+v", diskStore.Conversations)
	}

	// 7. 驗證 Cloudflare R2 同步與 RestoreFromR2 還原能力
	restoredDir, err := os.MkdirTemp("", "nraft-ai-conv-restore-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(restoredDir)
	if err := publisher.RestoreFromR2(context.Background(), restoredDir); err != nil {
		t.Fatalf("RestoreFromR2 失敗: %v", err)
	}
	restoredFile := filepath.Join(restoredDir, "workspaces", aliceWs, "ai_conversations", entries[0].Name())
	var restoredStore model.AIConversationStore
	if err := storage.ReadJSON(restoredFile, &restoredStore); err != nil {
		t.Fatalf("R2 還原後未找到 AI 對話紀錄檔 %s: %v", restoredFile, err)
	}
	if len(restoredStore.Conversations) != 1 || restoredStore.Conversations[0].ID != "conv-a" {
		t.Fatalf("R2 還原內容不符預期: %+v", restoredStore.Conversations)
	}

	// 8. 驗證手動刪除 conv-a
	delReq := httptest.NewRequest("DELETE", "/api/v1/workspaces/"+aliceWs+"/ai/conversations/conv-a", nil)
	delReq.Header.Set("Authorization", "Bearer "+aliceToken)
	delRec := httptest.NewRecorder()
	r.ServeHTTP(delRec, delReq)
	if delRec.Code != http.StatusOK {
		t.Fatalf("刪除 conv-a 失敗: %d %s", delRec.Code, delRec.Body.String())
	}
	if got := listConvs(aliceToken); len(got) != 0 {
		t.Fatalf("刪除後預期為空，實際仍有 %d 筆", len(got))
	}
}

func TestResolveAIConversationUserKey_PathTraversalSafety(t *testing.T) {
	req := httptest.NewRequest("GET", "/api/v1/workspaces/ws-1/ai/conversations", nil)
	ctx := context.WithValue(req.Context(), auth.UserIDKey, "..")
	key := resolveAIConversationUserKey(req.WithContext(ctx))
	if key == "" || key == "." || key == ".." || !isSafeDocID(key) {
		t.Fatalf("resolveAIConversationUserKey 未過濾危險路徑 userID，得到 %q", key)
	}
}

func TestResolveAIConversationUserKey_NoCollisionAndDeterministic(t *testing.T) {
	makeKey := func(uid string) string {
		req := httptest.NewRequest("GET", "/api/v1/workspaces/ws-1/ai/conversations", nil)
		ctx := context.WithValue(req.Context(), auth.UserIDKey, uid)
		return resolveAIConversationUserKey(req.WithContext(ctx))
	}

	// 1. 合法標準 ID 維持原值，確保與既有持久化檔案相容
	if got := makeKey("user-alice_01"); got != "user-alice_01" {
		t.Fatalf("合法標準 userID 應維持原值，預期 user-alice_01，實際 %q", got)
	}

	// 2. 特殊字元不同 userID 不得碰撞為同一個檔案鍵（防止跨用戶串檔）
	kColon := makeKey("user:a")
	kSlash := makeKey("user/a")
	kDash := makeKey("user-a")
	if kColon == kSlash || kColon == kDash || kSlash == kDash {
		t.Fatalf("不同 userID 發生檔案鍵碰撞: user:a=%q, user/a=%q, user-a=%q", kColon, kSlash, kDash)
	}

	// 3. .html 後綴不得被截斷導致與原名碰撞
	kHtml := makeKey("alice.html")
	kPlain := makeKey("alice")
	if kHtml == kPlain {
		t.Fatalf("alice.html 與 alice 發生檔案鍵碰撞: %q", kHtml)
	}

	// 4. 純符號 ID 不得退化成隨時間變動的 doc-<unix>
	kDashOnly1 := makeKey("---")
	kDashOnly2 := makeKey("---")
	if kDashOnly1 != kDashOnly2 || !isSafeDocID(kDashOnly1) {
		t.Fatalf("符號 ID 應為穩定安全鍵，實際 %q vs %q", kDashOnly1, kDashOnly2)
	}
	if len(kDashOnly1) >= 4 && kDashOnly1[:4] == "doc-" {
		t.Fatalf("符號 ID 不得退化為時間戳 doc-<unix>，實際 %q", kDashOnly1)
	}
}
