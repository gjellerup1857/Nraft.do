package config

import (
	"bufio"
	"fmt"
	"net/url"
	"os"
	"strings"
)

// R2Config 儲存 Cloudflare R2 的連線與發布憑證
type R2Config struct {
	AccountID       string `json:"accountId"`
	AccessKeyID     string `json:"accessKeyId"`
	SecretAccessKey string `json:"secretAccessKey"`
	BucketName      string `json:"bucketName"`
	PublicURL       string `json:"publicUrl"` // 自訂公開網域或 R2 Public Bucket URL
}

func loadDotEnv() {
	// 若在測試執行期間，不自動覆蓋測試特定的環境變數設定
	if strings.HasSuffix(os.Args[0], ".test") || strings.Contains(os.Args[0], "/_test/") {
		return
	}
	envFiles := []string{".env", "../.env", "../../.env"}
	for _, ef := range envFiles {
		f, err := os.Open(ef)
		if err != nil {
			continue
		}
		defer f.Close()
		scanner := bufio.NewScanner(f)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if line == "" || strings.HasPrefix(line, "#") {
				continue
			}
			parts := strings.SplitN(line, "=", 2)
			if len(parts) == 2 {
				k := strings.TrimSpace(parts[0])
				v := strings.Trim(strings.TrimSpace(parts[1]), `"'`)
				if os.Getenv(k) == "" {
					_ = os.Setenv(k, v)
				}
			}
		}
		break
	}
}

// LoadR2Config 從伺服器全域環境變數讀取 Cloudflare R2 憑證
func LoadR2Config() *R2Config {
	loadDotEnv()
	accountID := getFirstEnv("R2_ACCOUNT_ID", "CF_R2_ACCOUNT_ID", "CLOUDFLARE_ACCOUNT_ID", "CF_ACCOUNT_ID")
	accessKeyID := getFirstEnv("R2_ACCESS_KEY_ID", "CF_R2_ACCESS_KEY_ID", "CLOUDFLARE_R2_ACCESS_KEY_ID", "AWS_ACCESS_KEY_ID")
	secretAccessKey := getFirstEnv("R2_SECRET_ACCESS_KEY", "CF_R2_SECRET_ACCESS_KEY", "CLOUDFLARE_R2_SECRET_ACCESS_KEY", "AWS_SECRET_ACCESS_KEY")
	bucketName := getFirstEnv("R2_BUCKET_NAME", "CF_R2_BUCKET_NAME", "CLOUDFLARE_R2_BUCKET_NAME", "R2_BUCKET", "CLOUDFLARE_R2_BUCKET")
	publicURL := getFirstEnv("R2_PUBLIC_URL", "CF_R2_PUBLIC_URL", "CLOUDFLARE_R2_PUBLIC_URL", "R2_PUBLIC_DOMAIN", "CLOUDFLARE_R2_PUBLIC_DOMAIN")

	cleanAccountID := strings.TrimSpace(accountID)
	cleanAccountID = strings.TrimPrefix(strings.TrimPrefix(cleanAccountID, "https://"), "http://")
	cleanAccountID = strings.Trim(cleanAccountID, "/")

	cleanAccessKeyID := strings.TrimSpace(accessKeyID)
	cleanSecretAccessKey := strings.TrimSpace(secretAccessKey)
	cleanBucketName := strings.TrimSpace(bucketName)

	if cleanAccountID == "" || cleanAccessKeyID == "" || cleanSecretAccessKey == "" || cleanBucketName == "" {
		return nil
	}

	cleanPublicURL := strings.TrimRight(strings.TrimSpace(publicURL), "/")
	if cleanPublicURL != "" && !strings.HasPrefix(cleanPublicURL, "http://") && !strings.HasPrefix(cleanPublicURL, "https://") {
		cleanPublicURL = "https://" + cleanPublicURL
	}

	return &R2Config{
		AccountID:       cleanAccountID,
		AccessKeyID:     cleanAccessKeyID,
		SecretAccessKey: cleanSecretAccessKey,
		BucketName:      cleanBucketName,
		PublicURL:       cleanPublicURL,
	}
}

// LoadJWTSecret 從環境變數載入 JWT 簽章密鑰（優先 JWT_SECRET，其次 NRAFT_JWT_SECRET）
func LoadJWTSecret() string {
	loadDotEnv()
	return strings.TrimSpace(getFirstEnv("JWT_SECRET", "NRAFT_JWT_SECRET"))
}

// IsValid 檢查 R2 憑證是否完整且可進行 API操作
func (c *R2Config) IsValid() bool {
	return c != nil &&
		c.AccountID != "" &&
		c.AccessKeyID != "" &&
		c.SecretAccessKey != "" &&
		c.BucketName != ""
}

// BuildPublicURL 依據物件 Key 組合完整且合規 (RFC 3986) 的外網公開訪問 URL
func (c *R2Config) BuildPublicURL(key string) string {
	cleanKey := strings.Trim(key, "/")
	segments := strings.Split(cleanKey, "/")
	for i, seg := range segments {
		segments[i] = url.PathEscape(seg)
	}
	escapedKey := strings.Join(segments, "/")

	if c.PublicURL != "" {
		return fmtURL(c.PublicURL, escapedKey)
	}
	// 若未指定自訂網域或 Public URL， fallback 至預設格式
	return fmt.Sprintf("https://%s.r2.cloudflarestorage.com/%s/%s", c.AccountID, c.BucketName, escapedKey)
}

func fmtURL(baseURL, key string) string {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if base != "" && !strings.HasPrefix(base, "http://") && !strings.HasPrefix(base, "https://") {
		base = "https://" + base
	}
	k := strings.TrimLeft(key, "/")
	return base + "/" + k
}

func getFirstEnv(keys ...string) string {
	for _, k := range keys {
		if val := os.Getenv(k); strings.TrimSpace(val) != "" {
			return val
		}
	}
	return ""
}
