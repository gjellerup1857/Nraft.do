package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/config"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/publish"
	"nraft.do/backend/internal/storage"
)

// MockS3ClientForHandler 用於測試 Handler 的 Mock S3 客戶端
type MockS3ClientForHandler struct {
	Uploaded map[string][]byte
}

func (m *MockS3ClientForHandler) PutObject(ctx context.Context, params *s3.PutObjectInput, optFns ...func(*s3.Options)) (*s3.PutObjectOutput, error) {
	if m.Uploaded == nil {
		m.Uploaded = make(map[string][]byte)
	}
	bodyBytes, _ := io.ReadAll(params.Body)
	m.Uploaded[aws.ToString(params.Key)] = bodyBytes
	return &s3.PutObjectOutput{}, nil
}

func (m *MockS3ClientForHandler) DeleteObject(ctx context.Context, params *s3.DeleteObjectInput, optFns ...func(*s3.Options)) (*s3.DeleteObjectOutput, error) {
	if m.Uploaded != nil {
		delete(m.Uploaded, aws.ToString(params.Key))
	}
	return &s3.DeleteObjectOutput{}, nil
}

func (m *MockS3ClientForHandler) GetObject(ctx context.Context, params *s3.GetObjectInput, optFns ...func(*s3.Options)) (*s3.GetObjectOutput, error) {
	key := aws.ToString(params.Key)
	if m.Uploaded != nil {
		if data, ok := m.Uploaded[key]; ok {
			return &s3.GetObjectOutput{
				Body: io.NopCloser(bytes.NewReader(data)),
			}, nil
		}
	}
	return nil, fmt.Errorf("NoSuchKey: %s", key)
}

func (m *MockS3ClientForHandler) ListObjectsV2(ctx context.Context, params *s3.ListObjectsV2Input, optFns ...func(*s3.Options)) (*s3.ListObjectsV2Output, error) {
	prefix := aws.ToString(params.Prefix)
	var contents []types.Object
	if m.Uploaded != nil {
		for k := range m.Uploaded {
			if prefix == "" || strings.HasPrefix(k, prefix) {
				contents = append(contents, types.Object{
					Key: aws.String(k),
				})
			}
		}
	}
	return &s3.ListObjectsV2Output{
		Contents: contents,
	}, nil
}

func setupTestEnvironment(t *testing.T) (string, *publish.R2Publisher, *MockS3ClientForHandler) {
	tempDir, err := os.MkdirTemp("", "nraft-test-*")
	if err != nil {
		t.Fatalf("建立臨時目錄失敗: %v", err)
	}

	cfg := &config.R2Config{
		AccountID:       "acc_test",
		AccessKeyID:     "AKIA_TEST_KEY",
		SecretAccessKey: "SECRET_KEY_VALUE_MUST_NOT_LEAK",
		BucketName:      "test-nraft-bucket",
		PublicURL:       "https://pub-r2.testdomain.com",
	}

	mockS3 := &MockS3ClientForHandler{}
	publisher := &publish.R2Publisher{
		Config:   cfg,
		S3Client: mockS3,
	}

	return tempDir, publisher, mockS3
}

func TestSaveDoc_AutoPublishR2_And_GeneratePublicURL(t *testing.T) {
	tempDir, publisher, mockS3 := setupTestEnvironment(t)
	defer os.RemoveAll(tempDir)

	docHandler := &DocHandler{
		DataDir:     tempDir,
		R2Publisher: publisher,
	}

	wsID := "ws-test-1"
	docID := "doc-auto-01"

	// 0. 依新規格驗證：新建文件未顯式設 IsPublic=true 時預設保持私有，不會擅自公開或上傳 R2
	privatePayload := model.Document{
		ID:       docID,
		Title:    "測試自動發布筆記",
		FolderID: "folder-root",
		Blocks: []model.Block{
			{ID: "b1", Type: "heading", Content: "自動發布測試標題", Meta: map[string]interface{}{"level": 1.0}},
			{ID: "b2", Type: "paragraph", Content: "這是一篇透過 R2 直傳持久化發布的內容"},
		},
	}
	privateBody, _ := json.Marshal(privatePayload)
	privReq := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(privateBody))
	privRctx := chi.NewRouteContext()
	privRctx.URLParams.Add("ws", wsID)
	privRctx.URLParams.Add("id", docID)
	privReq = privReq.WithContext(context.WithValue(privReq.Context(), chi.RouteCtxKey, privRctx))
	privRec := httptest.NewRecorder()
	docHandler.SaveDoc(privRec, privReq)
	if privRec.Code != http.StatusOK {
		t.Fatalf("私有建立 SaveDoc 預期 HTTP 200, 實際得到: %d", privRec.Code)
	}
	var privResult struct {
		Code int            `json:"code"`
		Data model.Document `json:"data"`
	}
	_ = json.NewDecoder(privRec.Body).Decode(&privResult)
	if privResult.Data.IsPublic || privResult.Data.PublicURL != "" {
		t.Fatalf("新建文件預設應為私有，實際 IsPublic=%v PublicURL=%q", privResult.Data.IsPublic, privResult.Data.PublicURL)
	}
	if _, leaked := mockS3.Uploaded[docID+".html"]; leaked {
		t.Fatalf("私有文件不應自動上傳公開 HTML 至 R2")
	}

	// 1. 顯式公開後執行 SaveDoc，驗證自動重渲染並直傳 R2 產生公開 URL
	payload := privatePayload
	payload.IsPublic = true
	body, _ := json.Marshal(payload)

	req := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(body))
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("ws", wsID)
	rctx.URLParams.Add("id", docID)
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))

	rec := httptest.NewRecorder()
	docHandler.SaveDoc(rec, req)

	resp := rec.Result()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("預期 HTTP 200, 實際得到: %d", resp.StatusCode)
	}

	respBody, _ := io.ReadAll(resp.Body)
	var result struct {
		Code int            `json:"code"`
		Data model.Document `json:"data"`
	}
	if err := json.Unmarshal(respBody, &result); err != nil {
		t.Fatalf("解析回應失敗: %v", err)
	}

	// 1. 驗收標準：回傳成功狀態及有效的外網公開訪問 URL
	if result.Code != 0 {
		t.Errorf("預期 code 為 0, 實際為 %d", result.Code)
	}
	expectedPublicURL := fmt.Sprintf("https://pub-r2.testdomain.com/%s.html", docID)
	if result.Data.PublicURL != expectedPublicURL {
		t.Errorf("預期 PublicURL: %s, 實際得到: %s", expectedPublicURL, result.Data.PublicURL)
	}
	if !result.Data.IsPublic {
		t.Errorf("預期 IsPublic 為 true")
	}

	// 2. 驗收標準：直傳該單篇文件的 HTML 至 Cloudflare R2
	expectedKey := docID + ".html"
	uploadedHTML, ok := mockS3.Uploaded[expectedKey]
	if !ok {
		t.Fatalf("Mock S3 未接收到 Key 為 %s 的上傳", expectedKey)
	}
	if !strings.Contains(string(uploadedHTML), "自動發布測試標題") {
		t.Errorf("上傳的 HTML 內容未包含預期標題: %s", string(uploadedHTML))
	}

	// 3. 驗收標準：API 回應與資料中未暴露敏感金鑰
	if strings.Contains(string(respBody), "SECRET_KEY_VALUE_MUST_NOT_LEAK") ||
		strings.Contains(string(respBody), "AKIA_TEST_KEY") {
		t.Fatalf("致命安全性漏洞：API 回應中暴露了 Cloudflare R2 敏感金鑰！")
	}

	// 4. 驗證資料持久化：doc.json 與 meta.json 皆記錄 PublicURL
	var savedDoc model.Document
	docPath := filepath.Join(tempDir, "workspaces", wsID, "docs", docID+".json")
	if err := storage.ReadJSON(docPath, &savedDoc); err != nil {
		t.Fatalf("讀取持久化 doc.json 失敗: %v", err)
	}
	if savedDoc.PublicURL != expectedPublicURL {
		t.Errorf("持久化 doc.json 的 PublicURL 不正確: %s", savedDoc.PublicURL)
	}

	var meta model.WorkspaceMeta
	metaPath := filepath.Join(tempDir, "workspaces", wsID, "meta.json")
	if err := storage.ReadJSON(metaPath, &meta); err != nil {
		t.Fatalf("讀取 meta.json 失敗: %v", err)
	}
	if meta.DocMeta[docID].PublicURL != expectedPublicURL {
		t.Errorf("meta.json 中的 PublicURL 未正確同步: %s", meta.DocMeta[docID].PublicURL)
	}
}

func TestQuickCreateDoc_AutoPublishR2(t *testing.T) {
	tempDir, publisher, mockS3 := setupTestEnvironment(t)
	defer os.RemoveAll(tempDir)

	docHandler := &DocHandler{
		DataDir:     tempDir,
		R2Publisher: publisher,
	}

	wsID := "ws-test-2"
	reqPayload := map[string]string{"title": "快速新增關聯筆記"}
	body, _ := json.Marshal(reqPayload)

	req := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/docs/quick-create", bytes.NewReader(body))
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("ws", wsID)
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))

	rec := httptest.NewRecorder()
	docHandler.QuickCreateDoc(rec, req)

	resp := rec.Result()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("預期 HTTP 200, 實際得到: %d", resp.StatusCode)
	}

	var result struct {
		Code int            `json:"code"`
		Data model.Document `json:"data"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&result)

	if result.Code != 0 {
		t.Errorf("預期 code 為 0")
	}
	// 新規格：QuickCreateDoc 建立之文件預設私有，不自動公開上傳 R2
	if result.Data.IsPublic || result.Data.PublicURL != "" {
		t.Fatalf("QuickCreateDoc 預設應為私有，實際 IsPublic=%v PublicURL=%q", result.Data.IsPublic, result.Data.PublicURL)
	}
	if len(mockS3.Uploaded) != 0 {
		t.Errorf("私有快速新增文件不應上傳 R2 公開頁，實際上傳數: %d", len(mockS3.Uploaded))
	}

	// 顯式透過 PublishDoc 發佈該文件，驗證公開 URL 與 R2 上傳
	pubHandler := &PublishHandler{
		DataDir:     tempDir,
		R2Publisher: publisher,
	}
	pubReq := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/docs/"+result.Data.ID+"/publish", bytes.NewReader([]byte(`{}`)))
	pubCtx := chi.NewRouteContext()
	pubCtx.URLParams.Add("ws", wsID)
	pubCtx.URLParams.Add("id", result.Data.ID)
	pubReq = pubReq.WithContext(context.WithValue(pubReq.Context(), chi.RouteCtxKey, pubCtx))
	pubRec := httptest.NewRecorder()
	pubHandler.PublishDoc(pubRec, pubReq)
	if pubRec.Code != http.StatusOK {
		t.Fatalf("顯式 PublishDoc 失敗: %d %s", pubRec.Code, pubRec.Body.String())
	}
	var pubRes struct {
		Code int `json:"code"`
		Data struct {
			URL string `json:"url"`
		} `json:"data"`
	}
	_ = json.NewDecoder(pubRec.Body).Decode(&pubRes)
	if pubRes.Data.URL == "" || !strings.HasPrefix(pubRes.Data.URL, "https://pub-r2.testdomain.com/") {
		t.Errorf("顯式發布之公開 URL 未基於配置之 Public Domain: %s", pubRes.Data.URL)
	}

	// 檢查 S3 上傳是否存在
	if len(mockS3.Uploaded) != 1 {
		t.Errorf("預期 Mock S3 上傳了 1 篇筆記，實際為: %d", len(mockS3.Uploaded))
	}
}

func TestPublishHandler_PublishDoc_R2Upload(t *testing.T) {
	tempDir, publisher, mockS3 := setupTestEnvironment(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-manual"
	docID := "doc-m-01"

	// 先寫入一篇原始文件
	docPath := filepath.Join(tempDir, "workspaces", wsID, "docs", docID+".json")
	_ = os.MkdirAll(filepath.Dir(docPath), 0755)
	initialDoc := model.Document{
		ID:       docID,
		Title:    "手動發布筆記",
		Blocks:   []model.Block{{ID: "b1", Type: "paragraph", Content: "手動發布至 R2"}},
		FolderID: "folder-root",
	}
	_ = storage.WriteJSONAtomic(docPath, initialDoc)

	publishHandler := &PublishHandler{
		DataDir:     tempDir,
		R2Publisher: publisher,
	}

	reqPayload := map[string]string{"slug": "custom-my-slug"}
	body, _ := json.Marshal(reqPayload)

	req := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/docs/"+docID+"/publish", bytes.NewReader(body))
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("ws", wsID)
	rctx.URLParams.Add("id", docID)
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))

	rec := httptest.NewRecorder()
	publishHandler.PublishDoc(rec, req)

	resp := rec.Result()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("預期 HTTP 200, 實際為: %d", resp.StatusCode)
	}

	var result struct {
		Code int `json:"code"`
		Data struct {
			URL                  string `json:"url"`
			Slug                 string `json:"slug"`
			DeployedToCloudflare bool   `json:"deployedToCloudflare"`
		} `json:"data"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&result)

	expectedURL := "https://pub-r2.testdomain.com/custom-my-slug.html"
	if result.Data.URL != expectedURL {
		t.Errorf("預期 URL 為 %s, 實際為 %s", expectedURL, result.Data.URL)
	}
	if !result.Data.DeployedToCloudflare {
		t.Errorf("預期 deployedToCloudflare 為 true")
	}

	// 檢查 S3 上傳物件
	uploaded, ok := mockS3.Uploaded["custom-my-slug.html"]
	if !ok {
		t.Fatalf("未在 Mock S3 找到 custom-my-slug.html")
	}
	if !strings.Contains(string(uploaded), "手動發布至 R2") {
		t.Errorf("HTML 內容不符: %s", string(uploaded))
	}
}

func TestLocalPublicHTTPGet_Returns200(t *testing.T) {
	tempDir, publisher, _ := setupTestEnvironment(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-http-get"
	docID := "doc-get-200"

	docHandler := &DocHandler{
		DataDir:     tempDir,
		R2Publisher: publisher,
	}

	doc := model.Document{
		ID:       docID,
		Title:    "HTTP GET 測試文檔",
		FolderID: "folder-root",
		IsPublic: true,
		Blocks: []model.Block{
			{ID: "b1", Type: "heading", Content: "完整 HTML 內容驗收", Meta: map[string]interface{}{"level": 1.0}},
			{ID: "b2", Type: "paragraph", Content: "HTTP 200 OK 內容驗證成功"},
		},
	}
	body, _ := json.Marshal(doc)

	// 執行 SaveDoc 自動發布
	req := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(body))
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("ws", wsID)
	rctx.URLParams.Add("id", docID)
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))

	rec := httptest.NewRecorder()
	docHandler.SaveDoc(rec, req)

	// 建立 router 模擬本地靜態服務端點 /public/* (比照 main.go 實作)
	r := SetupPublicTestRouter(tempDir)

	// 使用實際生成的本地 publicURL (格式為 /public/{wsID}/{slug}.html，而非造假之雙重 public)
	localURL := fmt.Sprintf("/public/%s/%s.html", wsID, docID)
	getReq := httptest.NewRequest("GET", localURL, nil)
	getRec := httptest.NewRecorder()
	r.ServeHTTP(getRec, getReq)

	getResp := getRec.Result()
	if getResp.StatusCode != http.StatusOK {
		t.Fatalf("預期 HTTP GET 回傳 200, 實際得到: %d", getResp.StatusCode)
	}

	getBody, _ := io.ReadAll(getResp.Body)
	if !strings.Contains(string(getBody), "完整 HTML 內容驗收") {
		t.Errorf("HTTP GET 回應內容缺少預期字元: %s", string(getBody))
	}
}
