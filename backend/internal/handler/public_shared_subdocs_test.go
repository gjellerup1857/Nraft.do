package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

func TestGetPublicSharedDoc_IncludesSubDocsAncestorsAndPermissionInheritance(t *testing.T) {
	tempDir, publisher, _ := setupExtendedTestEnv(t)
	authHandler := &AuthHandler{DataDir: tempDir, R2Publisher: publisher}
	docHandler := &DocHandler{DataDir: tempDir, R2Publisher: publisher}

	r := chi.NewRouter()
	r.Post("/api/v1/auth/sso", authHandler.SSOLogin)
	r.Get("/api/v1/public/docs/{id}", docHandler.GetPublicSharedDoc)
	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddleware)
		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(WorkspaceAccessMiddleware(tempDir))
			ws.Put("/docs/{id}", docHandler.SaveDoc)
		})
	})

	ssoBody, _ := json.Marshal(map[string]string{
		"provider":    "google",
		"email":       "rebecca@example.com",
		"displayName": "Rebecca",
	})
	ssoReq := httptest.NewRequest("POST", "/api/v1/auth/sso", bytes.NewReader(ssoBody))
	ssoW := httptest.NewRecorder()
	r.ServeHTTP(ssoW, ssoReq)
	if ssoW.Code != http.StatusOK {
		t.Fatalf("SSO failed: %d", ssoW.Code)
	}
	var ssoRes struct {
		Data struct {
			WorkspaceID string `json:"workspaceId"`
		} `json:"data"`
	}
	_ = json.Unmarshal(ssoW.Body.Bytes(), &ssoRes)
	wsID := ssoRes.Data.WorkspaceID

	writeDoc := func(d model.Document) {
		_ = storage.WriteJSONAtomic(docHandler.getDocPath(wsID, d.ID), d)
	}

	// 建立：
	// 1) 公開母文件 (區塊刻意殘留佔位標題「新卡片」「頁面標題」)
	// 2) 未單獨開公開但掛在母文件下的子卡片 doc-sub-1（真實標題「自然語言查詢」，含協作者需被匿名視圖剝除）
	// 3) 公開子頁面 doc-sub-2（「指標變動分析」）
	// 4) 已軟刪除子卡片 doc-deleted（絕不應隨附洩漏）
	// 5) 同空間毫不相關之私密文件 doc-secret（必須嚴格 403）
	parentDoc := model.Document{
		ID:                "doc-parent-pub",
		WorkspaceID:       wsID,
		Title:             "後台導入AI",
		OwnerEmail:        "rebecca@example.com",
		CollaborationMode: "link_view",
		IsPublic:          true,
		Blocks: []model.Block{
			{
				ID:      "blk-1",
				Type:    "card",
				Content: "新卡片",
				Meta: map[string]interface{}{
					"cardTitle": "新卡片",
					"subDocId":  "doc-sub-1",
					"group":     "card",
				},
			},
			{
				ID:      "blk-2",
				Type:    "page",
				Content: "頁面標題",
				Meta: map[string]interface{}{
					"cardTitle": "頁面標題",
					"subDocId":  "doc-sub-2",
					"group":     "page",
				},
			},
			{
				ID:      "blk-3",
				Type:    "card",
				Content: "已刪除卡片",
				Meta: map[string]interface{}{
					"subDocId": "doc-deleted",
				},
			},
		},
	}
	subDoc1 := model.Document{
		ID:                "doc-sub-1",
		WorkspaceID:       wsID,
		ParentDocID:       "doc-parent-pub",
		IsSubDoc:          true,
		Title:             "自然語言查詢",
		OwnerEmail:        "rebecca@example.com",
		CollaborationMode: "collaborators_edit",
		IsPublic:          false,
		Collaborators: []model.DocCollaborator{
			{Email: "internal@secret.local", Role: "editor", Name: "Secret"},
		},
		Blocks: []model.Block{
			{ID: "sb-1", Type: "heading", Content: "1. 功能目標", Meta: map[string]interface{}{"level": 2}},
		},
	}
	subDoc2 := model.Document{
		ID:                "doc-sub-2",
		WorkspaceID:       wsID,
		ParentDocID:       "doc-parent-pub",
		IsSubDoc:          true,
		Title:             "指標變動分析",
		OwnerEmail:        "rebecca@example.com",
		CollaborationMode: "link_view",
		IsPublic:          true,
		Blocks: []model.Block{
			{ID: "sb-2", Type: "paragraph", Content: "分析各通道指標變差拆解。"},
		},
	}
	deletedSub := model.Document{
		ID:                "doc-deleted",
		WorkspaceID:       wsID,
		ParentDocID:       "doc-parent-pub",
		IsSubDoc:          true,
		Title:             "不應外洩的刪除子頁",
		OwnerEmail:        "rebecca@example.com",
		CollaborationMode: "link_view",
		IsPublic:          true,
		DeletedAt:         1790000000000,
	}
	secretDoc := model.Document{
		ID:                "doc-secret",
		WorkspaceID:       wsID,
		Title:             "最高機密薪資表",
		OwnerEmail:        "rebecca@example.com",
		CollaborationMode: "collaborators_edit",
		IsPublic:          false,
	}

	writeDoc(parentDoc)
	writeDoc(subDoc1)
	writeDoc(subDoc2)
	writeDoc(deletedSub)
	writeDoc(secretDoc)

	// 1. 匿名訪客讀取公開母文件，應直接取得 subDocs 預覽與真實標題，且不洩漏軟刪除文檔與協作者個資
	pubReq := httptest.NewRequest("GET", "/api/v1/public/docs/doc-parent-pub", nil)
	pubW := httptest.NewRecorder()
	r.ServeHTTP(pubW, pubReq)
	if pubW.Code != http.StatusOK {
		t.Fatalf("預期公開母文件回傳 200，實際: %d %s", pubW.Code, pubW.Body.String())
	}

	var pubRes struct {
		Code int `json:"code"`
		Data struct {
			Document model.Document            `json:"document"`
			Role     string                    `json:"role"`
			SubDocs  map[string]model.Document `json:"subDocs"`
		} `json:"data"`
	}
	if err := json.Unmarshal(pubW.Body.Bytes(), &pubRes); err != nil {
		t.Fatalf("解析回應失敗: %v", err)
	}
	if pubRes.Data.Role != "viewer" {
		t.Errorf("預期匿名角色 viewer，實際 %s", pubRes.Data.Role)
	}
	gotSub1, ok1 := pubRes.Data.SubDocs["doc-sub-1"]
	if !ok1 || gotSub1.Title != "自然語言查詢" {
		t.Fatalf("預期 subDocs 包含 doc-sub-1 真實標題「自然語言查詢」，實際 ok=%v, title=%q", ok1, gotSub1.Title)
	}
	if len(gotSub1.Collaborators) != 0 {
		t.Errorf("預期公開檢視子文件剝除 collaborators 個資，實際仍有 %d 筆", len(gotSub1.Collaborators))
	}
	if gotSub2, ok2 := pubRes.Data.SubDocs["doc-sub-2"]; !ok2 || gotSub2.Title != "指標變動分析" {
		t.Fatalf("預期 subDocs 包含 doc-sub-2「指標變動分析」，實際 ok=%v, title=%q", ok2, gotSub2.Title)
	}
	if _, leakedDeleted := pubRes.Data.SubDocs["doc-deleted"]; leakedDeleted {
		t.Errorf("不應隨附已軟刪除子文件 doc-deleted")
	}
	if _, leakedSecret := pubRes.Data.SubDocs["doc-secret"]; leakedSecret {
		t.Errorf("不應隨附未引用的私密文件 doc-secret")
	}

	// 2. 匿名訪客點擊進入未單獨開公開但隸屬於公開母文件的 doc-sub-1，應由祖先繼承唯讀權並帶回 ancestors
	subReq := httptest.NewRequest("GET", "/api/v1/public/docs/doc-sub-1", nil)
	subW := httptest.NewRecorder()
	r.ServeHTTP(subW, subReq)
	if subW.Code != http.StatusOK {
		t.Fatalf("預期掛在公開母文件底下的子卡片可繼承讀取 200，實際: %d %s", subW.Code, subW.Body.String())
	}
	var subRes struct {
		Data struct {
			Role      string              `json:"role"`
			Ancestors []map[string]string `json:"ancestors"`
		} `json:"data"`
	}
	_ = json.Unmarshal(subW.Body.Bytes(), &subRes)
	if subRes.Data.Role != "viewer" {
		t.Errorf("預期子卡片繼承角色 viewer，實際: %s", subRes.Data.Role)
	}
	if len(subRes.Data.Ancestors) != 1 || subRes.Data.Ancestors[0]["id"] != "doc-parent-pub" || subRes.Data.Ancestors[0]["title"] != "後台導入AI" {
		t.Errorf("預期回傳正確公開祖先麵包屑，實際: %#v", subRes.Data.Ancestors)
	}

	// 3. 匿名訪客存取完全私密的無關文章，仍必須回 403 Forbidden
	secReq := httptest.NewRequest("GET", "/api/v1/public/docs/doc-secret", nil)
	secW := httptest.NewRecorder()
	r.ServeHTTP(secW, secReq)
	if secW.Code != http.StatusForbidden {
		t.Errorf("預期獨立私密文章嚴格拒絕 403，實際: %d", secW.Code)
	}
}

func TestSaveDoc_SyncsPlaceholderCardTitleToParent(t *testing.T) {
	tempDir, publisher, _ := setupExtendedTestEnv(t)
	authHandler := &AuthHandler{DataDir: tempDir, R2Publisher: publisher}
	docHandler := &DocHandler{DataDir: tempDir, R2Publisher: publisher}

	r := chi.NewRouter()
	r.Post("/api/v1/auth/sso", authHandler.SSOLogin)
	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddleware)
		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(WorkspaceAccessMiddleware(tempDir))
			ws.Put("/docs/{id}", docHandler.SaveDoc)
		})
	})

	ssoBody, _ := json.Marshal(map[string]string{
		"provider":    "google",
		"email":       "author@example.com",
		"displayName": "Author",
	})
	ssoReq := httptest.NewRequest("POST", "/api/v1/auth/sso", bytes.NewReader(ssoBody))
	ssoW := httptest.NewRecorder()
	r.ServeHTTP(ssoW, ssoReq)
	var ssoRes struct {
		Data struct {
			Token       string `json:"token"`
			WorkspaceID string `json:"workspaceId"`
		} `json:"data"`
	}
	_ = json.Unmarshal(ssoW.Body.Bytes(), &ssoRes)
	wsID := ssoRes.Data.WorkspaceID

	parentDoc := model.Document{
		ID:          "doc-p-sync",
		WorkspaceID: wsID,
		Title:       "母文件",
		OwnerEmail:  "author@example.com",
		Blocks: []model.Block{
			{
				ID:      "blk-card",
				Type:    "card",
				Content: "新卡片",
				Meta: map[string]interface{}{
					"cardTitle":   "新卡片",
					"cardExcerpt": "頁面預覽將顯示在此處。",
					"subDocId":    "doc-child-sync",
				},
			},
		},
	}
	_ = storage.WriteJSONAtomic(docHandler.getDocPath(wsID, parentDoc.ID), parentDoc)

	childPayload := model.Document{
		ID:          "doc-child-sync",
		WorkspaceID: wsID,
		ParentDocID: "doc-p-sync",
		IsSubDoc:    true,
		Title:       "AI 調用成本方案",
		Blocks: []model.Block{
			{ID: "cb-1", Type: "paragraph", Content: "實際測算各模型成本。"},
		},
	}
	bodyBytes, _ := json.Marshal(childPayload)
	saveReq := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/doc-child-sync", bytes.NewReader(bodyBytes))
	saveReq.Header.Set("Authorization", "Bearer "+ssoRes.Data.Token)
	saveW := httptest.NewRecorder()
	r.ServeHTTP(saveW, saveReq)
	if saveW.Code != http.StatusOK {
		t.Fatalf("儲存子文件失敗: %d %s", saveW.Code, saveW.Body.String())
	}

	var updatedParent model.Document
	if err := storage.ReadJSON(docHandler.getDocPath(wsID, "doc-p-sync"), &updatedParent); err != nil {
		t.Fatalf("讀取父文件失敗: %v", err)
	}
	blk := updatedParent.Blocks[0]
	if blk.Content != "AI 調用成本方案" || blk.Meta["cardTitle"] != "AI 調用成本方案" {
		t.Errorf("預期父文件卡片佔位標題自動同步為「AI 調用成本方案」，實際 content=%q cardTitle=%v", blk.Content, blk.Meta["cardTitle"])
	}
	if blk.Meta["cardExcerpt"] != "實際測算各模型成本。" {
		t.Errorf("預期父文件卡片佔位摘錄同步為實際首行內容，實際=%v", blk.Meta["cardExcerpt"])
	}
}
