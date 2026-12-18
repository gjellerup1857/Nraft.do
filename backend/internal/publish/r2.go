package publish

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"nraft.do/backend/internal/config"
	"nraft.do/backend/internal/storage"
)

// ErrSlugOwnedByAnotherWorkspace 表示目標公開 Slug 已由其他工作區或文件佔用，禁止跨區覆寫或刪除
var ErrSlugOwnedByAnotherWorkspace = errors.New("public slug is owned by another workspace or document")

const r2OwnerMarkerPrefix = "<!-- nraft-owner:"
const r2OwnerMarkerSuffix = " -->"

func formatR2OwnerMarker(wsID, docID string) string {
	return r2OwnerMarkerPrefix + SanitizeSlug(wsID) + ":" + SanitizeSlug(docID) + r2OwnerMarkerSuffix
}

func extractR2OwnerMarker(htmlBytes []byte) (wsID, docID string, ok bool) {
	s := string(htmlBytes)
	idx := strings.Index(s, r2OwnerMarkerPrefix)
	if idx == -1 {
		return "", "", false
	}
	rest := s[idx+len(r2OwnerMarkerPrefix):]
	endIdx := strings.Index(rest, r2OwnerMarkerSuffix)
	if endIdx == -1 || endIdx > 256 {
		return "", "", false
	}
	parts := strings.SplitN(rest[:endIdx], ":", 2)
	if len(parts) != 2 || parts[0] == "" {
		return "", "", false
	}
	return parts[0], parts[1], true
}

func injectR2OwnerMarker(htmlContent, wsID, docID string) string {
	marker := formatR2OwnerMarker(wsID, docID)
	if strings.Contains(htmlContent, marker) {
		return htmlContent
	}
	return marker + "\n" + htmlContent
}

// S3ClientAPI 定義 S3 物件儲存所需的客戶端介面，便於單元測試 Mock
type S3ClientAPI interface {
	PutObject(ctx context.Context, params *s3.PutObjectInput, optFns ...func(*s3.Options)) (*s3.PutObjectOutput, error)
	DeleteObject(ctx context.Context, params *s3.DeleteObjectInput, optFns ...func(*s3.Options)) (*s3.DeleteObjectOutput, error)
	GetObject(ctx context.Context, params *s3.GetObjectInput, optFns ...func(*s3.Options)) (*s3.GetObjectOutput, error)
	ListObjectsV2(ctx context.Context, params *s3.ListObjectsV2Input, optFns ...func(*s3.Options)) (*s3.ListObjectsV2Output, error)
}

// R2Publisher 負責透過 Cloudflare R2 (S3 相容 API) 進行單篇及多篇 HTML 持久化發布
type R2Publisher struct {
	Config   *config.R2Config
	S3Client S3ClientAPI
}

// NewR2Publisher 建立並初始化 R2Publisher，根據全域 R2 憑證配置 S3 Client
func NewR2Publisher(cfg *config.R2Config) (*R2Publisher, error) {
	if cfg == nil || !cfg.IsValid() {
		return nil, fmt.Errorf("Cloudflare R2 憑證未填寫完整 (需包含 Account ID、Access Key ID、Secret Access Key 與 Bucket Name)")
	}

	endpoint := fmt.Sprintf("https://%s.r2.cloudflarestorage.com", cfg.AccountID)

	s3Client := s3.New(s3.Options{
		Region:       "auto",
		BaseEndpoint: aws.String(endpoint),
		Credentials:  credentials.NewStaticCredentialsProvider(cfg.AccessKeyID, cfg.SecretAccessKey, ""),
	})

	return &R2Publisher{
		Config:   cfg,
		S3Client: s3Client,
	}, nil
}

// SanitizeSlug 將任意 slug 清理為符合 S3 Key 與 Web URL 規範的安全名稱
// 替換特殊字元 (#, ?, &, %, +, 空白等) 為 '-'，避免 URL 截斷或 404
func SanitizeSlug(slug string) string {
	s := strings.TrimSpace(slug)
	if s == "" {
		return fmt.Sprintf("doc-%d", time.Now().Unix())
	}
	lower := strings.ToLower(s)
	if strings.HasSuffix(lower, ".html") {
		s = s[:len(s)-5]
	} else if strings.HasSuffix(lower, ".htm") {
		s = s[:len(s)-4]
	}

	var b strings.Builder
	for _, r := range s {
		switch {
		case r == '/' || r == '\\' || r == '#' || r == '?' || r == '&' || r == '%' || r == '+' || r == '=' || r == ' ' || r == '\t' || r == '\r' || r == '\n':
			b.WriteRune('-')
		case r < 0x20 || r == 0x7f:
			// 過濾所有其餘 ASCII 控制字元，防範標頭／路徑注入
			continue
		case r == ':' || r == '*' || r == '"' || r == '<' || r == '>' || r == '|' || r == '\'' || r == '`':
			b.WriteRune('-')
		default:
			b.WriteRune(r)
		}
	}

	raw := b.String()
	// 阻斷任何連續 ".." 路徑穿越序列
	for strings.Contains(raw, "..") {
		raw = strings.ReplaceAll(raw, "..", "-")
	}
	var cleaned strings.Builder
	lastDash := false
	for _, r := range raw {
		if r == '-' {
			if !lastDash {
				cleaned.WriteRune('-')
				lastDash = true
			}
		} else {
			cleaned.WriteRune(r)
			lastDash = false
		}
	}

	result := strings.Trim(cleaned.String(), "-.")
	if result == "" || result == "." || result == ".." {
		result = fmt.Sprintf("doc-%d", time.Now().Unix())
	}
	return result
}

// PublishSingleHTML 直傳單篇文件 HTML 至 Cloudflare R2，並回傳外網公開存取 URL
// 僅覆蓋該 key，絕對不覆蓋或刪除其他已發布的筆記，無每月 500 次 Deployment 配額限制
func (p *R2Publisher) PublishSingleHTML(ctx context.Context, slug string, htmlContent string) (string, error) {
	if p.S3Client == nil || p.Config == nil {
		return "", fmt.Errorf("R2 發布客戶端未正確初始化")
	}

	cleanSlug := SanitizeSlug(slug)
	key := cleanSlug + ".html"

	input := &s3.PutObjectInput{
		Bucket:       aws.String(p.Config.BucketName),
		Key:          aws.String(key),
		Body:         bytes.NewReader([]byte(htmlContent)),
		ContentType:  aws.String("text/html; charset=utf-8"),
		CacheControl: aws.String("public, max-age=0, must-revalidate"),
	}

	_, err := p.S3Client.PutObject(ctx, input)
	if err != nil {
		return "", fmt.Errorf("直傳 HTML 至 Cloudflare R2 失敗: %w", err)
	}

	publicURL := p.Config.BuildPublicURL(key)
	return publicURL, nil
}

// PublicSingleHTMLURL 純本地計算單篇文件公開存取 URL（零網路 I/O）
func (p *R2Publisher) PublicSingleHTMLURL(slug string) string {
	if p == nil || p.Config == nil {
		return ""
	}
	cleanSlug := SanitizeSlug(slug)
	return p.Config.BuildPublicURL(cleanSlug + ".html")
}

// PublishSingleHTMLForWorkspace 在上傳單篇 HTML 前驗證 R2 現有物件之工作區/文件歸屬，
// 徹底阻止不同工作區或他篇文件覆寫相同公開 Slug；同時嵌入不可見歸屬標記與 S3 Metadata。
func (p *R2Publisher) PublishSingleHTMLForWorkspace(ctx context.Context, wsID, docID, slug, htmlContent string) (string, error) {
	if p == nil || p.S3Client == nil || p.Config == nil {
		return "", fmt.Errorf("R2 發布客戶端未正確初始化")
	}

	cleanSlug := SanitizeSlug(slug)
	cleanWs := SanitizeSlug(wsID)
	cleanDoc := SanitizeSlug(docID)
	key := cleanSlug + ".html"

	// 檢查 R2 是否已存在由其他工作區或不同文件發布的同 Slug 物件
	if existingBytes, err := p.GetRawObject(ctx, key); err == nil && len(existingBytes) > 0 {
		if ownerWs, ownerDoc, hasOwner := extractR2OwnerMarker(existingBytes); hasOwner {
			if ownerWs != cleanWs || (ownerDoc != "" && cleanDoc != "" && ownerDoc != cleanDoc) {
				return "", fmt.Errorf("%w: slug=%s", ErrSlugOwnedByAnotherWorkspace, cleanSlug)
			}
		}
	}

	taggedHTML := injectR2OwnerMarker(htmlContent, cleanWs, cleanDoc)
	input := &s3.PutObjectInput{
		Bucket:       aws.String(p.Config.BucketName),
		Key:          aws.String(key),
		Body:         bytes.NewReader([]byte(taggedHTML)),
		ContentType:  aws.String("text/html; charset=utf-8"),
		CacheControl: aws.String("public, max-age=0, must-revalidate"),
		Metadata: map[string]string{
			"workspace-id": cleanWs,
			"doc-id":       cleanDoc,
		},
	}

	_, err := p.S3Client.PutObject(ctx, input)
	if err != nil {
		return "", fmt.Errorf("直傳 HTML 至 Cloudflare R2 失敗: %w", err)
	}

	return p.Config.BuildPublicURL(key), nil
}

// DeleteSingleHTMLForWorkspace 刪除前驗證該公開 Slug 確實歸屬於指定工作區與文件，徹底防範跨區誤刪。
func (p *R2Publisher) DeleteSingleHTMLForWorkspace(ctx context.Context, wsID, docID, slug string) error {
	if p == nil || p.S3Client == nil || p.Config == nil {
		return fmt.Errorf("R2 發布客戶端未正確初始化")
	}

	cleanSlug := SanitizeSlug(slug)
	cleanWs := SanitizeSlug(wsID)
	cleanDoc := SanitizeSlug(docID)
	key := cleanSlug + ".html"

	if existingBytes, err := p.GetRawObject(ctx, key); err == nil && len(existingBytes) > 0 {
		if ownerWs, ownerDoc, hasOwner := extractR2OwnerMarker(existingBytes); hasOwner {
			if ownerWs != cleanWs || (ownerDoc != "" && cleanDoc != "" && ownerDoc != cleanDoc) {
				return fmt.Errorf("%w: slug=%s", ErrSlugOwnedByAnotherWorkspace, cleanSlug)
			}
		}
	}

	return p.DeleteSingleHTML(ctx, cleanSlug)
}

// DeleteKeysByPrefix 安全清理指定子前綴下的所有 R2 物件（含嚴格防呆，禁止清空根目錄、一級目錄或 system/ 系統目錄）
func (p *R2Publisher) DeleteKeysByPrefix(ctx context.Context, prefix string) error {
	if p == nil || p.S3Client == nil || p.Config == nil {
		return fmt.Errorf("R2 客戶端未初始化")
	}

	cleanPrefix := strings.Trim(strings.TrimSpace(prefix), "/")
	if cleanPrefix == "" || !strings.Contains(cleanPrefix, "/") {
		return fmt.Errorf("refuse to delete unsafe R2 prefix: %q", prefix)
	}
	lowerPrefix := strings.ToLower(cleanPrefix)
	if lowerPrefix == "system" || strings.HasPrefix(lowerPrefix, "system/") {
		return fmt.Errorf("refuse to delete protected system R2 prefix: %q", prefix)
	}
	for _, seg := range strings.Split(cleanPrefix, "/") {
		trimmedSeg := strings.TrimSpace(seg)
		if trimmedSeg == "" || trimmedSeg == "." || trimmedSeg == ".." {
			return fmt.Errorf("refuse to delete malformed R2 prefix: %q", prefix)
		}
	}

	keys, err := p.ListAllKeys(ctx, cleanPrefix+"/")
	if err != nil {
		return err
	}

	var lastErr error
	for _, k := range keys {
		if delErr := p.DeleteObjectByKey(ctx, k); delErr != nil {
			log.Printf("[R2 Prefix Cleanup Warning] 刪除物件 %s 失敗: %v", k, delErr)
			lastErr = delErr
		}
	}
	return lastErr
}

// CleanupStaleKeys 清理指定前綴下不在 keepKeys 中的舊 R2 物件（供微站更新移除已刪/移出頁面使用）
func (p *R2Publisher) CleanupStaleKeys(ctx context.Context, prefix string, keepKeys map[string]bool) error {
	if p == nil || p.S3Client == nil || p.Config == nil {
		return nil
	}
	cleanPrefix := strings.Trim(prefix, "/")
	if cleanPrefix == "" {
		return fmt.Errorf("refuse to cleanup empty prefix")
	}
	keys, err := p.ListAllKeys(ctx, cleanPrefix+"/")
	if err != nil {
		return err
	}
	for _, k := range keys {
		if !keepKeys[k] && strings.HasSuffix(strings.ToLower(k), ".html") {
			if delErr := p.DeleteObjectByKey(ctx, k); delErr != nil {
				log.Printf("[R2 Site Cleanup Warning] 刪除舊站點物件 %s 失敗: %v", k, delErr)
			}
		}
	}
	return nil
}

// PutRawObject 上傳原始二進位或文字資料至 Cloudflare R2 指定路徑
func (p *R2Publisher) PutRawObject(ctx context.Context, key, contentType string, data []byte) error {
	if p == nil || p.S3Client == nil || p.Config == nil {
		return fmt.Errorf("R2 客戶端未初始化")
	}
	cleanKey := strings.TrimLeft(key, "/")
	if strings.TrimSpace(contentType) == "" {
		contentType = "application/octet-stream"
	}
	_, err := p.S3Client.PutObject(ctx, &s3.PutObjectInput{
		Bucket:       aws.String(p.Config.BucketName),
		Key:          aws.String(cleanKey),
		Body:         bytes.NewReader(data),
		ContentType:  aws.String(contentType),
		CacheControl: aws.String("private, max-age=3600"),
	})
	return err
}

// WorkspaceAttachmentKey 組合附件在 R2 上的標準儲存路徑：users/{owner}/workspaces/{ws}/attachments/{fileName}
func WorkspaceAttachmentKey(ownerEmail, wsID, fileName string) string {
	userKey := SanitizeEmailKey(ownerEmail)
	cleanWs := SanitizeSlug(wsID)
	cleanFile := filepath.Base(strings.ReplaceAll(strings.TrimSpace(fileName), "\\", "/"))
	return fmt.Sprintf("users/%s/workspaces/%s/attachments/%s", userKey, cleanWs, cleanFile)
}

// SyncWorkspaceAttachment 將工作區附件（實體檔或 .meta.json）持久化至 Cloudflare R2
func (p *R2Publisher) SyncWorkspaceAttachment(ctx context.Context, ownerEmail, wsID, fileName, contentType string, data []byte) error {
	key := WorkspaceAttachmentKey(ownerEmail, wsID, fileName)
	return p.PutRawObject(ctx, key, contentType, data)
}

// GetWorkspaceAttachment 自 Cloudflare R2 回源讀取指定工作區附件
func (p *R2Publisher) GetWorkspaceAttachment(ctx context.Context, ownerEmail, wsID, fileName string) ([]byte, error) {
	key := WorkspaceAttachmentKey(ownerEmail, wsID, fileName)
	return p.GetRawObject(ctx, key)
}

// DeleteWorkspaceAttachment 自 Cloudflare R2 刪除指定工作區附件
func (p *R2Publisher) DeleteWorkspaceAttachment(ctx context.Context, ownerEmail, wsID, fileName string) error {
	key := WorkspaceAttachmentKey(ownerEmail, wsID, fileName)
	return p.DeleteObjectByKey(ctx, key)
}

// ListWorkspaceAttachmentKeys 列出工作區附件目錄中指定前綴的所有 R2 Keys
func (p *R2Publisher) ListWorkspaceAttachmentKeys(ctx context.Context, ownerEmail, wsID, filePrefix string) ([]string, error) {
	userKey := SanitizeEmailKey(ownerEmail)
	cleanWs := SanitizeSlug(wsID)
	prefix := fmt.Sprintf("users/%s/workspaces/%s/attachments/%s", userKey, cleanWs, strings.TrimLeft(filePrefix, "/"))
	return p.ListAllKeys(ctx, prefix)
}

// DeleteSingleHTML 從 Cloudflare R2 刪除單篇文件 HTML 物件（用於取消發布或刪除筆記）
func (p *R2Publisher) DeleteSingleHTML(ctx context.Context, slug string) error {
	if p.S3Client == nil || p.Config == nil {
		return fmt.Errorf("R2 發布客戶端未正確初始化")
	}

	cleanSlug := SanitizeSlug(slug)
	key := cleanSlug + ".html"

	input := &s3.DeleteObjectInput{
		Bucket: aws.String(p.Config.BucketName),
		Key:    aws.String(key),
	}

	_, err := p.S3Client.DeleteObject(ctx, input)
	if err != nil {
		return fmt.Errorf("從 Cloudflare R2 刪除物件 %s 失敗: %w", key, err)
	}
	return nil
}

// PublishFiles 批次上傳多個檔案（如微站點各頁面），逐篇持久化儲存於 R2
func (p *R2Publisher) PublishFiles(ctx context.Context, files []DeployFile, prefix string) (string, error) {
	if p.S3Client == nil || p.Config == nil {
		return "", fmt.Errorf("R2 發布客戶端未正確初始化")
	}

	cleanPrefix := strings.Trim(prefix, "/")
	var indexURL string

	for _, f := range files {
		cleanPath := strings.TrimPrefix(f.Path, "/")
		var key string
		if cleanPrefix != "" {
			key = cleanPrefix + "/" + cleanPath
		} else {
			key = cleanPath
		}

		contentType := "text/html; charset=utf-8"
		if strings.HasSuffix(strings.ToLower(key), ".css") {
			contentType = "text/css; charset=utf-8"
		} else if strings.HasSuffix(strings.ToLower(key), ".js") {
			contentType = "application/javascript; charset=utf-8"
		}

		input := &s3.PutObjectInput{
			Bucket:       aws.String(p.Config.BucketName),
			Key:          aws.String(key),
			Body:         bytes.NewReader(f.Content),
			ContentType:  aws.String(contentType),
			CacheControl: aws.String("public, max-age=0, must-revalidate"),
		}

		_, err := p.S3Client.PutObject(ctx, input)
		if err != nil {
			return "", fmt.Errorf("上傳檔案 %s 至 Cloudflare R2 失敗: %w", key, err)
		}

		if cleanPath == "index.html" || indexURL == "" {
			indexURL = p.Config.BuildPublicURL(key)
		}
	}

	return indexURL, nil
}

// SanitizeEmailKey 將電子郵件正規化為安全的 R2 目錄名稱 (保留 @ 與 .，過濾路徑穿越字元)
func SanitizeEmailKey(email string) string {
	s := strings.ToLower(strings.TrimSpace(email))
	if s == "" {
		return "anonymous"
	}
	var b strings.Builder
	for _, r := range s {
		switch {
		case r == '/' || r == '\\' || r == '#' || r == '?' || r == '&' || r == '%' || r == ' ' || r == '\t' || r == '\r' || r == '\n':
			b.WriteRune('_')
		default:
			b.WriteRune(r)
		}
	}
	res := strings.Trim(b.String(), ".")
	if res == "" {
		return "anonymous"
	}
	return res
}

// PutJSONObject 將結構化資料以 JSON 格式持久化至 Cloudflare R2 指定階層路徑
func (p *R2Publisher) PutJSONObject(ctx context.Context, key string, payload interface{}) error {
	if p == nil || p.S3Client == nil || p.Config == nil {
		return fmt.Errorf("R2 客戶端未初始化")
	}
	data, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return err
	}
	cleanKey := strings.TrimLeft(key, "/")
	input := &s3.PutObjectInput{
		Bucket:       aws.String(p.Config.BucketName),
		Key:          aws.String(cleanKey),
		Body:         bytes.NewReader(data),
		ContentType:  aws.String("application/json; charset=utf-8"),
		CacheControl: aws.String("private, no-cache, no-store, must-revalidate"),
	}
	_, err = p.S3Client.PutObject(ctx, input)
	return err
}

// DeleteObjectByKey 從 Cloudflare R2 刪除指定 Key 的物件
func (p *R2Publisher) DeleteObjectByKey(ctx context.Context, key string) error {
	if p == nil || p.S3Client == nil || p.Config == nil {
		return fmt.Errorf("R2 客戶端未初始化")
	}
	cleanKey := strings.TrimLeft(key, "/")
	_, err := p.S3Client.DeleteObject(ctx, &s3.DeleteObjectInput{
		Bucket: aws.String(p.Config.BucketName),
		Key:    aws.String(cleanKey),
	})
	return err
}

// SyncUserProfile 在 R2 建立並同步特定信箱用戶的獨立目錄與個人檔案
func (p *R2Publisher) SyncUserProfile(ctx context.Context, email string, userObj interface{}) error {
	userKey := SanitizeEmailKey(email)
	key := fmt.Sprintf("users/%s/profile.json", userKey)
	return p.PutJSONObject(ctx, key, userObj)
}

// SyncWorkspaceMeta 在 R2 的該信箱用戶目錄下同步工作區元資料與權限清單
func (p *R2Publisher) SyncWorkspaceMeta(ctx context.Context, ownerEmail, wsID string, metaObj interface{}) error {
	userKey := SanitizeEmailKey(ownerEmail)
	cleanWs := SanitizeSlug(wsID)
	key := fmt.Sprintf("users/%s/workspaces/%s/meta.json", userKey, cleanWs)
	return p.PutJSONObject(ctx, key, metaObj)
}

// SyncWorkspaceFolder 在 R2 的用戶工作區下創建獨立的資料夾目錄物件
func (p *R2Publisher) SyncWorkspaceFolder(ctx context.Context, ownerEmail, wsID, folderID string, folderObj interface{}) error {
	userKey := SanitizeEmailKey(ownerEmail)
	cleanWs := SanitizeSlug(wsID)
	cleanFolder := SanitizeSlug(folderID)
	key := fmt.Sprintf("users/%s/workspaces/%s/folders/%s/folder.json", userKey, cleanWs, cleanFolder)
	return p.PutJSONObject(ctx, key, folderObj)
}

// DeleteWorkspaceFolder 從 R2 的用戶工作區移除指定資料夾物件
func (p *R2Publisher) DeleteWorkspaceFolder(ctx context.Context, ownerEmail, wsID, folderID string) error {
	userKey := SanitizeEmailKey(ownerEmail)
	cleanWs := SanitizeSlug(wsID)
	cleanFolder := SanitizeSlug(folderID)
	key := fmt.Sprintf("users/%s/workspaces/%s/folders/%s/folder.json", userKey, cleanWs, cleanFolder)
	return p.DeleteObjectByKey(ctx, key)
}

// SyncWorkspaceDoc 將文章儲存於 R2 對應信箱用戶 -> 工作區 -> 資料夾目錄下
func (p *R2Publisher) SyncWorkspaceDoc(ctx context.Context, ownerEmail, wsID, folderID, docID string, docObj interface{}) error {
	userKey := SanitizeEmailKey(ownerEmail)
	cleanWs := SanitizeSlug(wsID)
	if strings.TrimSpace(folderID) == "" {
		folderID = "folder-root"
	}
	cleanFolder := SanitizeSlug(folderID)
	cleanDoc := SanitizeSlug(docID)
	key := fmt.Sprintf("users/%s/workspaces/%s/folders/%s/docs/%s.json", userKey, cleanWs, cleanFolder, cleanDoc)
	return p.PutJSONObject(ctx, key, docObj)
}

// DeleteWorkspaceDoc 從 R2 刪除指定用戶資料夾下的文章物件
func (p *R2Publisher) DeleteWorkspaceDoc(ctx context.Context, ownerEmail, wsID, folderID, docID string) error {
	userKey := SanitizeEmailKey(ownerEmail)
	cleanWs := SanitizeSlug(wsID)
	if strings.TrimSpace(folderID) == "" {
		folderID = "folder-root"
	}
	cleanFolder := SanitizeSlug(folderID)
	cleanDoc := SanitizeSlug(docID)
	key := fmt.Sprintf("users/%s/workspaces/%s/folders/%s/docs/%s.json", userKey, cleanWs, cleanFolder, cleanDoc)
	return p.DeleteObjectByKey(ctx, key)
}

// SyncWorkspaceAIConversations 將指定工作區內特定使用者的 AI 對話紀錄持久化至 Cloudflare R2
func (p *R2Publisher) SyncWorkspaceAIConversations(ctx context.Context, ownerEmail, wsID, convUserKey string, storeObj interface{}) error {
	userKey := SanitizeEmailKey(ownerEmail)
	cleanWs := SanitizeSlug(wsID)
	cleanConvUser := SanitizeSlug(convUserKey)
	key := fmt.Sprintf("users/%s/workspaces/%s/ai_conversations/%s.json", userKey, cleanWs, cleanConvUser)
	return p.PutJSONObject(ctx, key, storeObj)
}

// GetRawObject 從 Cloudflare R2 讀取原始二進位資料
func (p *R2Publisher) GetRawObject(ctx context.Context, key string) ([]byte, error) {
	if p == nil || p.S3Client == nil || p.Config == nil {
		return nil, fmt.Errorf("R2 客戶端未初始化")
	}
	cleanKey := strings.TrimLeft(key, "/")
	resp, err := p.S3Client.GetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(p.Config.BucketName),
		Key:    aws.String(cleanKey),
	})
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	return io.ReadAll(resp.Body)
}

// GetJSONObject 從 Cloudflare R2 讀取 JSON 物件並反序列化
func (p *R2Publisher) GetJSONObject(ctx context.Context, key string, target interface{}) error {
	data, err := p.GetRawObject(ctx, key)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, target)
}

// ListAllKeys 遍歷指定前綴的所有 R2 物件 Keys
func (p *R2Publisher) ListAllKeys(ctx context.Context, prefix string) ([]string, error) {
	if p == nil || p.S3Client == nil || p.Config == nil {
		return nil, fmt.Errorf("R2 客戶端未初始化")
	}
	cleanPrefix := strings.TrimLeft(prefix, "/")
	var keys []string
	var continuationToken *string

	for {
		input := &s3.ListObjectsV2Input{
			Bucket: aws.String(p.Config.BucketName),
		}
		if cleanPrefix != "" {
			input.Prefix = aws.String(cleanPrefix)
		}
		if continuationToken != nil {
			input.ContinuationToken = continuationToken
		}

		output, err := p.S3Client.ListObjectsV2(ctx, input)
		if err != nil {
			return nil, err
		}
		for _, obj := range output.Contents {
			if obj.Key != nil {
				keys = append(keys, *obj.Key)
			}
		}
		if output.IsTruncated != nil && *output.IsTruncated && output.NextContinuationToken != nil {
			continuationToken = output.NextContinuationToken
		} else {
			break
		}
	}
	return keys, nil
}

func extractR2KeyUserEmail(key string) string {
	if !strings.HasPrefix(key, "users/") {
		return ""
	}
	rest := strings.TrimPrefix(key, "users/")
	slashIdx := strings.Index(rest, "/")
	if slashIdx == -1 {
		return ""
	}
	return strings.ToLower(strings.TrimSpace(rest[:slashIdx]))
}

func extractR2KeyWorkspaceID(key string) string {
	wsIdx := strings.Index(key, "/workspaces/")
	if wsIdx == -1 {
		return ""
	}
	sub := key[wsIdx+len("/workspaces/"):]
	slashIdx := strings.Index(sub, "/")
	if slashIdx == -1 {
		return ""
	}
	return sub[:slashIdx]
}

// extractR2DocFolderSegment 從 users/.../workspaces/{ws}/folders/{seg}/docs/{doc}.json 解析 {seg}
func extractR2DocFolderSegment(key string) string {
	foldersMarker := "/folders/"
	docsMarker := "/docs/"
	fIdx := strings.Index(key, foldersMarker)
	if fIdx == -1 {
		return ""
	}
	rest := key[fIdx+len(foldersMarker):]
	dIdx := strings.Index(rest, docsMarker)
	if dIdx == -1 {
		return ""
	}
	return strings.Trim(rest[:dIdx], "/")
}

func normalizeR2FolderID(raw interface{}) string {
	s, ok := raw.(string)
	if !ok {
		return ""
	}
	trimmed := strings.TrimSpace(s)
	if trimmed == "" || trimmed == "folder-root" || trimmed == "root" {
		return ""
	}
	return trimmed
}

func expectedR2DocFolderSegment(folderID string) string {
	norm := normalizeR2FolderID(folderID)
	if norm == "" {
		return "folder-root"
	}
	return SanitizeSlug(norm)
}

func extractNumericInt64(v interface{}) int64 {
	switch val := v.(type) {
	case float64:
		return int64(val)
	case int64:
		return val
	case int:
		return int64(val)
	case json.Number:
		if n, err := val.Int64(); err == nil {
			return n
		}
		if f, err := val.Float64(); err == nil {
			return int64(f)
		}
	}
	return 0
}

func extractDocUpdatedAt(doc map[string]interface{}) int64 {
	if doc == nil {
		return 0
	}
	if ts := extractNumericInt64(doc["updatedAt"]); ts > 0 {
		return ts
	}
	return extractNumericInt64(doc["createdAt"])
}

func extractMetaFreshness(meta map[string]interface{}) (maxTS int64, docCount int, folderCount int) {
	if meta == nil {
		return 0, 0, 0
	}
	if topTS := extractNumericInt64(meta["updatedAt"]); topTS > maxTS {
		maxTS = topTS
	}
	if rawFolders, ok := meta["folders"].([]interface{}); ok {
		folderCount = len(rawFolders)
		for _, rf := range rawFolders {
			if fm, ok := rf.(map[string]interface{}); ok {
				if del := extractNumericInt64(fm["deletedAt"]); del > 0 {
					delMs := del
					if delMs < 1_000_000_000_000 {
						delMs = del * 1000
					}
					if delMs > maxTS {
						maxTS = delMs
					}
				}
			}
		}
	}
	if rawDocMeta, ok := meta["docMeta"].(map[string]interface{}); ok && rawDocMeta != nil {
		docCount = len(rawDocMeta)
		for _, v := range rawDocMeta {
			if m, ok := v.(map[string]interface{}); ok {
				if ts := extractNumericInt64(m["updatedAt"]); ts > maxTS {
					maxTS = ts
				}
				if del := extractNumericInt64(m["deletedAt"]); del > 0 {
					delMs := del
					if delMs < 1_000_000_000_000 {
						delMs = del * 1000
					}
					if delMs > maxTS {
						maxTS = delMs
					}
				}
			}
		}
	}
	return maxTS, docCount, folderCount
}

func isR2OrphanEmail(email string) bool {
	e := strings.ToLower(strings.TrimSpace(email))
	return e == "" || strings.HasSuffix(e, "@nraft.local") || e == "anonymous"
}

func runKeyWorkers(keys []string, maxWorkers int, fn func(key string)) {
	if len(keys) == 0 {
		return
	}
	concurrency := maxWorkers
	if concurrency > len(keys) {
		concurrency = len(keys)
	}
	if concurrency < 1 {
		concurrency = 1
	}
	jobs := make(chan string, len(keys))
	var wg sync.WaitGroup
	for i := 0; i < concurrency; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for key := range jobs {
				fn(key)
			}
		}()
	}
	for _, k := range keys {
		jobs <- k
	}
	close(jobs)
	wg.Wait()
}

// RestoreFromR2 從 Cloudflare R2 雲端還原所有用戶、工作區、資料夾與文檔至本地暫存目錄
// 採用兩階段有序還原：先還原 profile 與 meta.json，再還原 docs/*.json（同 ID 多副本以 updatedAt 新版勝出，
// 且不以舊雲端資料倒蓋較新的本地持久化檔案），最後以 meta.json 對齊每篇 doc.FolderID 消除 Split-Brain。
func (p *R2Publisher) RestoreFromR2(ctx context.Context, dataDir string) error {
	if p == nil || p.S3Client == nil || p.Config == nil {
		return fmt.Errorf("R2 客戶端未初始化")
	}

	log.Printf("[Nraft.do] 🔄 開始從 Cloudflare R2 還原全域資料庫...")
	keys, err := p.ListAllKeys(ctx, "")
	if err != nil {
		return fmt.Errorf("列出 R2 物件清單失敗: %w", err)
	}
	log.Printf("[Nraft.do] 📦 R2 目前共有 %d 個雲端物件", len(keys))

	usersRestored := false
	var users map[string]interface{}
	for _, k := range keys {
		if k == "system/users.json" {
			if err := p.GetJSONObject(ctx, k, &users); err == nil && len(users) > 0 {
				for uEmail := range users {
					if isR2OrphanEmail(uEmail) {
						delete(users, uEmail)
					}
				}
				usersPath := filepath.Join(dataDir, "users.json")
				if storage.FileExists(usersPath) {
					var localUsers map[string]interface{}
					if storage.ReadJSON(usersPath, &localUsers) == nil {
						for lEmail, lUser := range localUsers {
							if !isR2OrphanEmail(lEmail) {
								if _, exists := users[lEmail]; !exists {
									users[lEmail] = lUser
								}
							}
						}
					}
				}
				_ = storage.WriteJSONAtomic(usersPath, users)
				usersRestored = true
				log.Printf("[Nraft.do] ✅ 已從 R2 system/users.json 還原 %d 位用戶", len(users))
			}
			break
		}
	}

	if !usersRestored {
		users = make(map[string]interface{})
	}

	// 預先分類各類型 Key，並掃描真實 Owner 存在性以徹底消除並發順序競態
	hasRealOwnerMeta := make(map[string]bool)
	hasRealOwnerDoc := make(map[string]bool)
	var phase1Keys []string // profile.json 與 meta.json
	var phase2Keys []string // docs/*.json 與 ai_conversations/*.json

	for _, k := range keys {
		keyEmail := extractR2KeyUserEmail(k)
		switch {
		case strings.HasSuffix(k, "/profile.json") && strings.HasPrefix(k, "users/"):
			if !isR2OrphanEmail(keyEmail) {
				phase1Keys = append(phase1Keys, k)
			}
		case strings.HasSuffix(k, "/meta.json") && strings.Contains(k, "/workspaces/"):
			if wsID := extractR2KeyWorkspaceID(k); wsID != "" {
				if !isR2OrphanEmail(keyEmail) {
					hasRealOwnerMeta[wsID] = true
				}
				phase1Keys = append(phase1Keys, k)
			}
		case strings.HasSuffix(k, ".json") && strings.Contains(k, "/workspaces/") && strings.Contains(k, "/docs/"):
			if wsID := extractR2KeyWorkspaceID(k); wsID != "" {
				lastSlash := strings.LastIndex(k, "/")
				docID := strings.TrimSuffix(k[lastSlash+1:], ".json")
				if docID == "doc-task-inbox-1" || docID == "doc-task-inbox-2" {
					continue
				}
				if !isR2OrphanEmail(keyEmail) {
					hasRealOwnerDoc[wsID+"::"+docID] = true
				}
				phase2Keys = append(phase2Keys, k)
			}
		case strings.HasSuffix(k, ".json") && strings.Contains(k, "/workspaces/") && strings.Contains(k, "/ai_conversations/"):
			if !isR2OrphanEmail(keyEmail) && extractR2KeyWorkspaceID(k) != "" {
				phase2Keys = append(phase2Keys, k)
			}
		}
	}

	docCount := 0
	wsCount := 0
	var mu sync.Mutex

	// 階段 1：先還原 profile.json 與 meta.json
	runKeyWorkers(phase1Keys, 12, func(key string) {
		keyEmail := extractR2KeyUserEmail(key)

		if strings.HasSuffix(key, "/profile.json") && strings.HasPrefix(key, "users/") {
			var profile map[string]interface{}
			if err := p.GetJSONObject(ctx, key, &profile); err == nil {
				if email, ok := profile["email"].(string); ok && !isR2OrphanEmail(email) {
					mu.Lock()
					if !usersRestored {
						users[strings.ToLower(email)] = profile
					}
					mu.Unlock()
				}
			}
			return
		}

		if strings.HasSuffix(key, "/meta.json") && strings.Contains(key, "/workspaces/") {
			wsID := extractR2KeyWorkspaceID(key)
			if !isSafeR2Segment(wsID) {
				return
			}
			if isR2OrphanEmail(keyEmail) && hasRealOwnerMeta[wsID] {
				return
			}
			var meta map[string]interface{}
			if err := p.GetJSONObject(ctx, key, &meta); err != nil {
				return
			}
			metaPath := filepath.Join(dataDir, "workspaces", wsID, "meta.json")
			mu.Lock()
			defer mu.Unlock()

			shouldWrite := true
			if storage.FileExists(metaPath) {
				var localMeta map[string]interface{}
				if storage.ReadJSON(metaPath, &localMeta) == nil {
					localOwner, _ := localMeta["ownerEmail"].(string)
					remoteOwner, _ := meta["ownerEmail"].(string)
					// 防止 @nraft.local 或非 Owner 分裂目錄的舊 meta.json 覆蓋真實 Owner 的 meta.json
					if !isR2OrphanEmail(localOwner) {
						if isR2OrphanEmail(keyEmail) || isR2OrphanEmail(remoteOwner) || SanitizeEmailKey(localOwner) != keyEmail {
							shouldWrite = false
						}
					}
					// 若本地持久化磁碟已有較新或同新的有效 meta.json，絕不以雲端舊/同版 meta 倒蓋
					if shouldWrite {
						localMaxTS, localDocs, localFolders := extractMetaFreshness(localMeta)
						remoteMaxTS, remoteDocs, remoteFolders := extractMetaFreshness(meta)
						if localMaxTS > remoteMaxTS {
							shouldWrite = false
						} else if localMaxTS == remoteMaxTS && localMaxTS > 0 {
							shouldWrite = false
						} else if localMaxTS == remoteMaxTS && (localDocs > 0 || localFolders > 0) && remoteDocs == 0 && remoteFolders == 0 {
							shouldWrite = false
						}
					}
					if shouldWrite {
						localName, _ := localMeta["name"].(string)
						remoteName, _ := meta["name"].(string)
						// 若本地已被用戶自訂改名（非預設名稱），而雲端還是預設名稱，優先保留本地自訂名稱
						if localName != "" && !strings.Contains(localName, "的知識庫") && localName != "預設知識庫" && localName != "個人空間" && (strings.Contains(remoteName, "的知識庫") || remoteName == "預設知識庫" || remoteName == "個人空間") {
							meta["name"] = localName
						}
					}
				}
			}
			if shouldWrite {
				_ = storage.WriteJSONAtomic(metaPath, meta)
				wsCount++
			}
		}
	})

	// 階段 1.5：建立已落地 meta.json 的工作區權威 Owner 與文件目標資料夾索引
	wsAuthOwner := make(map[string]string)            // wsID -> sanitized owner email key
	wsDocExpectedSeg := make(map[string]string)       // "wsID::docID" -> expected R2 folder segment
	wsRoot := filepath.Join(dataDir, "workspaces")
	if wsEntries, err := os.ReadDir(wsRoot); err == nil {
		for _, wsEntry := range wsEntries {
			if !wsEntry.IsDir() {
				continue
			}
			wsID := wsEntry.Name()
			var rawMeta map[string]interface{}
			if storage.ReadJSON(filepath.Join(wsRoot, wsID, "meta.json"), &rawMeta) != nil {
				continue
			}
			if ownerEmail, _ := rawMeta["ownerEmail"].(string); !isR2OrphanEmail(ownerEmail) {
				wsAuthOwner[wsID] = SanitizeEmailKey(ownerEmail)
			}
			if rawDocMeta, ok := rawMeta["docMeta"].(map[string]interface{}); ok && rawDocMeta != nil {
				for dID, v := range rawDocMeta {
					if dm, ok := v.(map[string]interface{}); ok {
						wsDocExpectedSeg[wsID+"::"+dID] = expectedR2DocFolderSegment(normalizeR2FolderID(dm["folderId"]))
					}
				}
			}
		}
	}

	// 追蹤本輪已寫入或本地既有的文檔來源資料夾段，供相同 updatedAt 時挑選與 meta.json 一致者
	docWrittenFolderSeg := make(map[string]string)

	// 階段 2：再還原 docs/*.json 與 ai_conversations/*.json
	runKeyWorkers(phase2Keys, 12, func(key string) {
		keyEmail := extractR2KeyUserEmail(key)
		wsID := extractR2KeyWorkspaceID(key)
		if !isSafeR2Segment(wsID) {
			return
		}

		// Docs: .../workspaces/{wsID}/folders/{folder}/docs/{docID}.json
		if strings.Contains(key, "/docs/") {
			lastSlash := strings.LastIndex(key, "/")
			docID := strings.TrimSuffix(key[lastSlash+1:], ".json")
			if !isSafeR2Segment(docID) || docID == "doc-task-inbox-1" || docID == "doc-task-inbox-2" {
				return
			}
			wsDocKey := wsID + "::" + docID
			if authOwnerKey, hasOwner := wsAuthOwner[wsID]; hasOwner && authOwnerKey != keyEmail {
				return
			}
			if isR2OrphanEmail(keyEmail) && hasRealOwnerDoc[wsDocKey] {
				return
			}

			var doc map[string]interface{}
			if err := p.GetJSONObject(ctx, key, &doc); err != nil {
				return
			}

			docPath := filepath.Join(dataDir, "workspaces", wsID, "docs", docID+".json")
			remoteUpdatedAt := extractDocUpdatedAt(doc)
			keyFolderSeg := extractR2DocFolderSegment(key)
			expectedSeg := wsDocExpectedSeg[wsDocKey]

			mu.Lock()
			defer mu.Unlock()

			canWriteDoc := true
			if storage.FileExists(docPath) {
				var existingDoc map[string]interface{}
				if storage.ReadJSON(docPath, &existingDoc) == nil {
					exOwner, _ := existingDoc["ownerEmail"].(string)
					// 若本地已有真實 Owner 的同 ID 文檔，不讓 @nraft.local 的舊副本覆蓋
					if isR2OrphanEmail(keyEmail) && !isR2OrphanEmail(exOwner) {
						canWriteDoc = false
					} else {
						existingUpdatedAt := extractDocUpdatedAt(existingDoc)
						if existingUpdatedAt > remoteUpdatedAt {
							// 絕不以舊稿覆蓋本地或已下載的較新正文
							canWriteDoc = false
						} else if existingUpdatedAt == remoteUpdatedAt {
							existingSeg, tracked := docWrittenFolderSeg[wsDocKey]
							if !tracked {
								existingSeg = expectedR2DocFolderSegment(normalizeR2FolderID(existingDoc["folderId"]))
							}
							// 相同時間戳時，優先保留路徑與 meta.json 一致的版本；若本地尚未被本次改寫且已符合，不倒蓋
							if expectedSeg != "" {
								if keyFolderSeg != expectedSeg || existingSeg == expectedSeg {
									canWriteDoc = false
								}
							} else {
								canWriteDoc = false
							}
						}
					}
				}
			}

			if canWriteDoc {
				_ = storage.WriteJSONAtomic(docPath, doc)
				docWrittenFolderSeg[wsDocKey] = keyFolderSeg
				docCount++
			}
			return
		}

		// AI Conversations: .../workspaces/{wsID}/ai_conversations/{userKey}.json
		if strings.Contains(key, "/ai_conversations/") {
			if isR2OrphanEmail(keyEmail) {
				return
			}
			if authOwnerKey, hasOwner := wsAuthOwner[wsID]; hasOwner && authOwnerKey != keyEmail {
				return
			}
			lastSlash := strings.LastIndex(key, "/")
			filename := key[lastSlash+1:]
			convUserKey := SanitizeSlug(strings.TrimSuffix(filename, ".json"))
			if isSafeR2Segment(wsID) && isSafeR2Segment(convUserKey) {
				var convStore map[string]interface{}
				if err := p.GetJSONObject(ctx, key, &convStore); err == nil {
					convPath := filepath.Join(dataDir, "workspaces", wsID, "ai_conversations", convUserKey+".json")
					mu.Lock()
					_ = storage.WriteJSONAtomic(convPath, convStore)
					mu.Unlock()
				}
			}
		}
	})

	// 階段 3：對齊各工作區的 meta.json：清理不在 docMeta 的孤兒文檔，並以 meta.json 對齊每篇 doc.FolderID 消除 Split-Brain
	if wsEntries, err := os.ReadDir(wsRoot); err == nil {
		for _, wsEntry := range wsEntries {
			if !wsEntry.IsDir() {
				continue
			}
			wsID := wsEntry.Name()
			metaPath := filepath.Join(wsRoot, wsID, "meta.json")
			var rawMeta map[string]interface{}
			if storage.ReadJSON(metaPath, &rawMeta) != nil {
				continue
			}
			rawDocMeta, hasDocMetaField := rawMeta["docMeta"].(map[string]interface{})
			if !hasDocMetaField || rawDocMeta == nil {
				continue
			}

			activeFolders := make(map[string]bool)
			hasFoldersList := false
			if rawFolders, ok := rawMeta["folders"].([]interface{}); ok {
				hasFoldersList = true
				for _, rf := range rawFolders {
					fm, ok := rf.(map[string]interface{})
					if !ok {
						continue
					}
					fID, _ := fm["id"].(string)
					fName, _ := fm["name"].(string)
					delAt := extractNumericInt64(fm["deletedAt"])
					if fID != "" && fID != "folder-root" && fID != "root" && fName != "根目錄" && delAt == 0 {
						activeFolders[fID] = true
					}
				}
			}

			metaModified := false
			for _, fakeID := range []string{"doc-task-inbox-1", "doc-task-inbox-2"} {
				if _, exists := rawDocMeta[fakeID]; exists {
					delete(rawDocMeta, fakeID)
					metaModified = true
				}
			}
			for dID, rawSummary := range rawDocMeta {
				sm, ok := rawSummary.(map[string]interface{})
				if !ok {
					continue
				}
				if rawFld, ok := sm["folderId"].(string); ok && (rawFld == "folder-root" || rawFld == "root") {
					sm["folderId"] = ""
					rawDocMeta[dID] = sm
					metaModified = true
				}
			}
			if metaModified {
				rawMeta["docMeta"] = rawDocMeta
				_ = storage.WriteJSONAtomic(metaPath, rawMeta)
			}

			docsDir := filepath.Join(wsRoot, wsID, "docs")
			if docEntries, err := os.ReadDir(docsDir); err == nil {
				for _, de := range docEntries {
					if de.IsDir() || !strings.HasSuffix(de.Name(), ".json") {
						continue
					}
					dID := strings.TrimSuffix(de.Name(), ".json")
					docPath := filepath.Join(docsDir, de.Name())
					rawSummary, keep := rawDocMeta[dID]
					if !keep || dID == "doc-task-inbox-1" || dID == "doc-task-inbox-2" {
						_ = storage.DeleteFile(docPath)
						continue
					}

					// 以 meta.json 為權威對齊 doc.FolderID 消除 Split-Brain
					summaryMap, ok := rawSummary.(map[string]interface{})
					if !ok {
						continue
					}
					metaFolder := normalizeR2FolderID(summaryMap["folderId"])
					if metaFolder != "" && hasFoldersList && !activeFolders[metaFolder] {
						// 若 meta 明確列出資料夾且該資料夾不存在（或已軟刪除），不強行寫入無效資料夾
						continue
					}
					var docMap map[string]interface{}
					if storage.ReadJSON(docPath, &docMap) == nil && docMap != nil {
						currFolderRaw, _ := docMap["folderId"].(string)
						if currFolderRaw != metaFolder {
							docMap["folderId"] = metaFolder
							_ = storage.WriteJSONAtomic(docPath, docMap)
						}
					}
				}
			}
		}
	}

	if !usersRestored && len(users) > 0 {
		_ = storage.WriteJSONAtomic(filepath.Join(dataDir, "users.json"), users)
		log.Printf("[Nraft.do] ✅ 已從各用戶 Profile 聚合還原 %d 位用戶", len(users))
	}

	// 維護雲端全域用戶快照
	if len(users) > 0 {
		_ = p.PutJSONObject(ctx, "system/users.json", users)
	}

	log.Printf("[Nraft.do] 🎉 R2 資料還原完成！共載入 %d 位用戶、%d 個工作區、%d 篇文檔", len(users), wsCount, docCount)
	return nil
}

// isSafeR2Segment 驗證自 R2 Key 解析出的單一路徑段（如 wsID / docID）不含路徑穿越與控制字元
func isSafeR2Segment(seg string) bool {
	if seg == "" || strings.TrimSpace(seg) != seg {
		return false
	}
	if seg == "." || seg == ".." || seg[0] == '.' || strings.Contains(seg, "..") || strings.ContainsAny(seg, "/\\") {
		return false
	}
	for i := 0; i < len(seg); i++ {
		if seg[i] < 0x20 || seg[i] == 0x7f {
			return false
		}
	}
	return filepath.Base(seg) == seg
}

// WorkspaceLockFunc 提供外部注入的工作區寫鎖回呼，讓背景 R2 清理與即時 HTTP Handler 完全互斥
type WorkspaceLockFunc func(wsID string) (unlock func())

// CleanupUnauthorizedR2Objects 清理 R2 上 @nraft.local 分裂目錄、非工作區擁有者的重複副本、
// 已不在 meta.DocMeta 中的孤兒文檔物件，以及殘留在錯誤資料夾路徑的重複文檔物件（確認正確路徑與最新正文已寫入後再清理）。
func (p *R2Publisher) CleanupUnauthorizedR2Objects(ctx context.Context, dataDir string) error {
	return p.CleanupUnauthorizedR2ObjectsWithLock(ctx, dataDir, nil)
}

// CleanupUnauthorizedR2ObjectsWithLock 與 CleanupUnauthorizedR2Objects 相同，但在檢查與清理各工作區時
// 透過 lockWs 取得全域工作區寫鎖並即時重讀最新磁碟 meta.json（絕不快取過期 meta），防止背景清理與即時 MoveDoc/SaveDoc 競態誤刪。
func (p *R2Publisher) CleanupUnauthorizedR2ObjectsWithLock(ctx context.Context, dataDir string, lockWs WorkspaceLockFunc) error {
	if p == nil || p.S3Client == nil || p.Config == nil {
		return nil
	}
	keys, err := p.ListAllKeys(ctx, "users/")
	if err != nil {
		return err
	}

	keySet := make(map[string]bool, len(keys))
	wsKeys := make(map[string][]string)
	wsOrder := make([]string, 0)
	for _, key := range keys {
		keySet[key] = true
		keyEmail := extractR2KeyUserEmail(key)
		// 1. 刪除所有 @nraft.local 孤兒用戶目錄下的雲端物件
		if isR2OrphanEmail(keyEmail) {
			if err := p.DeleteObjectByKey(ctx, key); err != nil {
				log.Printf("[R2 Cleanup Warning] 刪除孤兒物件 %s 失敗: %v", key, err)
			}
			delete(keySet, key)
			continue
		}
		wsID := extractR2KeyWorkspaceID(key)
		if !isSafeR2Segment(wsID) {
			continue
		}
		if _, exists := wsKeys[wsID]; !exists {
			wsOrder = append(wsOrder, wsID)
		}
		wsKeys[wsID] = append(wsKeys[wsID], key)
	}

	readFreshMeta := func(wsID string) map[string]interface{} {
		metaPath := filepath.Join(dataDir, "workspaces", wsID, "meta.json")
		var rawMeta map[string]interface{}
		if storage.ReadJSON(metaPath, &rawMeta) != nil {
			return nil
		}
		return rawMeta
	}

	classifyKey := func(rawMeta map[string]interface{}, key string) (action string, docID string, metaFolderID string, expectedSeg string) {
		keyEmail := extractR2KeyUserEmail(key)
		ownerEmail, _ := rawMeta["ownerEmail"].(string)
		if !isR2OrphanEmail(ownerEmail) && SanitizeEmailKey(ownerEmail) != keyEmail {
			return "delete_cross_owner", "", "", ""
		}
		if !strings.Contains(key, "/docs/") || !strings.HasSuffix(key, ".json") {
			return "", "", "", ""
		}
		lastSlash := strings.LastIndex(key, "/")
		docID = strings.TrimSuffix(key[lastSlash+1:], ".json")
		if !isSafeR2Segment(docID) {
			return "", "", "", ""
		}
		if docID == "doc-task-inbox-1" || docID == "doc-task-inbox-2" {
			return "delete_fake", docID, "", ""
		}
		rawDocMeta, hasDocMeta := rawMeta["docMeta"].(map[string]interface{})
		if !hasDocMeta || rawDocMeta == nil {
			if strings.Contains(key, "/folders/root/docs/") {
				return "delete_root_orphan", docID, "", ""
			}
			return "", docID, "", ""
		}
		rawSummary, exists := rawDocMeta[docID]
		if !exists {
			return "delete_orphan", docID, "", ""
		}
		summaryMap, _ := rawSummary.(map[string]interface{})
		metaFolderID = normalizeR2FolderID(summaryMap["folderId"])
		expectedSeg = expectedR2DocFolderSegment(metaFolderID)
		keyFolderSeg := extractR2DocFolderSegment(key)
		if keyFolderSeg != "" && keyFolderSeg != expectedSeg {
			return "dedupe_wrong_folder", docID, metaFolderID, expectedSeg
		}
		return "", docID, metaFolderID, expectedSeg
	}

	for _, wsID := range wsOrder {
		if ctx.Err() != nil {
			return ctx.Err()
		}

		// 階段 A：短暫持鎖快篩出該工作區確實有異常的候選 key（無異常時毫秒級釋放鎖，零網路 I/O）
		var candidates []string
		func() {
			if lockWs != nil {
				unlock := lockWs(wsID)
				defer unlock()
			}
			rawMeta := readFreshMeta(wsID)
			if rawMeta == nil {
				return
			}
			for _, key := range wsKeys[wsID] {
				if action, _, _, _ := classifyKey(rawMeta, key); action != "" {
					candidates = append(candidates, key)
				}
			}
		}()

		// 階段 B：針對每個異常候選 key，在持有工作區寫鎖下重讀最新 meta.json 雙重確認後再執行修復與刪除
		for _, key := range candidates {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			func(targetKey string) {
				if lockWs != nil {
					unlock := lockWs(wsID)
					defer unlock()
				}
				rawMeta := readFreshMeta(wsID)
				if rawMeta == nil {
					return
				}
				action, docID, metaFolderID, expectedSeg := classifyKey(rawMeta, targetKey)
				if action == "" {
					// 鎖內重讀後發現該物件已符合最新 meta（例如剛被 MoveDoc 搬移或新建），安全跳過
					return
				}

				switch action {
				case "delete_cross_owner":
					if err := p.DeleteObjectByKey(ctx, targetKey); err != nil {
						log.Printf("[R2 Cleanup Warning] 刪除跨用戶分裂物件 %s 失敗: %v", targetKey, err)
					} else {
						delete(keySet, targetKey)
					}
				case "delete_fake", "delete_root_orphan", "delete_orphan":
					if err := p.DeleteObjectByKey(ctx, targetKey); err != nil {
						log.Printf("[R2 Cleanup Warning] 刪除孤兒文檔物件 %s 失敗: %v", targetKey, err)
					} else {
						delete(keySet, targetKey)
					}
				case "dedupe_wrong_folder":
					keyEmail := extractR2KeyUserEmail(targetKey)
					expectedKey := fmt.Sprintf("users/%s/workspaces/%s/folders/%s/docs/%s.json", keyEmail, SanitizeSlug(wsID), expectedSeg, SanitizeSlug(docID))

					// 鎖內重讀最新本地檔案與 R2 兩端物件，確認正確路徑具備最新正文後才清理舊路徑
					localDocPath := filepath.Join(dataDir, "workspaces", wsID, "docs", docID+".json")
					var localDoc map[string]interface{}
					hasLocalDoc := storage.ReadJSON(localDocPath, &localDoc) == nil && localDoc != nil

					var staleDoc map[string]interface{}
					hasStaleDoc := p.GetJSONObject(ctx, targetKey, &staleDoc) == nil && staleDoc != nil

					// 即使 ListAllKeys 當時尚未包含 expectedKey（例如剛剛 MoveDoc 寫入），仍主動向 R2 探測最新物件
					var expectedDoc map[string]interface{}
					hasExpectedDoc := p.GetJSONObject(ctx, expectedKey, &expectedDoc) == nil && expectedDoc != nil
					if hasExpectedDoc {
						keySet[expectedKey] = true
					}

					var bestDoc map[string]interface{}
					bestTS := int64(-1)
					if hasExpectedDoc {
						bestDoc = expectedDoc
						bestTS = extractDocUpdatedAt(expectedDoc)
					}
					if hasLocalDoc {
						localTS := extractDocUpdatedAt(localDoc)
						if bestDoc == nil || localTS >= bestTS {
							bestDoc = localDoc
							bestTS = localTS
						}
					}
					if hasStaleDoc {
						staleTS := extractDocUpdatedAt(staleDoc)
						if bestDoc == nil || staleTS > bestTS {
							bestDoc = staleDoc
							bestTS = staleTS
						}
					}

					if bestDoc == nil {
						if !keySet[expectedKey] {
							return
						}
					} else {
						bestDoc["folderId"] = metaFolderID
						needWriteExpected := !keySet[expectedKey] || !hasExpectedDoc ||
							extractDocUpdatedAt(bestDoc) > extractDocUpdatedAt(expectedDoc) ||
							normalizeR2FolderID(expectedDoc["folderId"]) != metaFolderID
						if needWriteExpected {
							if err := p.PutJSONObject(ctx, expectedKey, bestDoc); err != nil {
								log.Printf("[R2 Cleanup Warning] 補寫正確路徑 %s 失敗，暫緩清理舊副本 %s: %v", expectedKey, targetKey, err)
								return
							}
							keySet[expectedKey] = true
							if hasLocalDoc && extractDocUpdatedAt(bestDoc) > extractDocUpdatedAt(localDoc) {
								_ = storage.WriteJSONAtomic(localDocPath, bestDoc)
							}
						}
					}

					if keySet[expectedKey] {
						if err := p.DeleteObjectByKey(ctx, targetKey); err != nil {
							log.Printf("[R2 Cleanup Warning] 清理錯誤資料夾重複物件 %s 失敗: %v", targetKey, err)
						} else {
							delete(keySet, targetKey)
						}
					}
				}
			}(key)
		}
	}
	return nil
}
