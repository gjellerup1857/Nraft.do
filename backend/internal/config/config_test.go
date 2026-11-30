package config

import (
	"os"
	"testing"
)

func TestLoadR2Config_Success(t *testing.T) {
	// 設置標準環境變數
	os.Setenv("R2_ACCOUNT_ID", "acc_123456")
	os.Setenv("R2_ACCESS_KEY_ID", "key_abcdef")
	os.Setenv("R2_SECRET_ACCESS_KEY", "secret_987654")
	os.Setenv("R2_BUCKET_NAME", "my-notes-bucket")
	os.Setenv("R2_PUBLIC_URL", "https://pub.example.com")
	defer func() {
		os.Unsetenv("R2_ACCOUNT_ID")
		os.Unsetenv("R2_ACCESS_KEY_ID")
		os.Unsetenv("R2_SECRET_ACCESS_KEY")
		os.Unsetenv("R2_BUCKET_NAME")
		os.Unsetenv("R2_PUBLIC_URL")
	}()

	cfg := LoadR2Config()
	if cfg == nil {
		t.Fatalf("預期載入成功，但得到 nil")
	}

	if cfg.AccountID != "acc_123456" {
		t.Errorf("預期 AccountID 為 acc_123456, 實際為: %s", cfg.AccountID)
	}
	if cfg.AccessKeyID != "key_abcdef" {
		t.Errorf("預期 AccessKeyID 為 key_abcdef, 實際為: %s", cfg.AccessKeyID)
	}
	if cfg.SecretAccessKey != "secret_987654" {
		t.Errorf("預期 SecretAccessKey 為 secret_987654, 實際為: %s", cfg.SecretAccessKey)
	}
	if cfg.BucketName != "my-notes-bucket" {
		t.Errorf("預期 BucketName 為 my-notes-bucket, 實際為: %s", cfg.BucketName)
	}
	if cfg.PublicURL != "https://pub.example.com" {
		t.Errorf("預期 PublicURL 為 https://pub.example.com, 實際為: %s", cfg.PublicURL)
	}
	if !cfg.IsValid() {
		t.Errorf("預期 cfg.IsValid() 為 true")
	}
}

func TestLoadR2Config_FallbackEnvNames(t *testing.T) {
	// 測試替代環境變數名稱 (例如 CLOUDFLARE_ACCOUNT_ID, AWS_ACCESS_KEY_ID)
	os.Setenv("CLOUDFLARE_ACCOUNT_ID", "cf_acc_789")
	os.Setenv("AWS_ACCESS_KEY_ID", "aws_key_xyz")
	os.Setenv("AWS_SECRET_ACCESS_KEY", "aws_sec_uvw")
	os.Setenv("CLOUDFLARE_R2_BUCKET", "cf-bucket")
	os.Setenv("R2_PUBLIC_DOMAIN", "https://custom.nraft.do/")
	defer func() {
		os.Unsetenv("CLOUDFLARE_ACCOUNT_ID")
		os.Unsetenv("AWS_ACCESS_KEY_ID")
		os.Unsetenv("AWS_SECRET_ACCESS_KEY")
		os.Unsetenv("CLOUDFLARE_R2_BUCKET")
		os.Unsetenv("R2_PUBLIC_DOMAIN")
	}()

	cfg := LoadR2Config()
	if cfg == nil {
		t.Fatalf("預期從替代環境變數載入成功，但得到 nil")
	}

	if cfg.AccountID != "cf_acc_789" {
		t.Errorf("AccountID 錯誤: %s", cfg.AccountID)
	}
	if cfg.AccessKeyID != "aws_key_xyz" {
		t.Errorf("AccessKeyID 錯誤: %s", cfg.AccessKeyID)
	}
	if cfg.SecretAccessKey != "aws_sec_uvw" {
		t.Errorf("SecretAccessKey 錯誤: %s", cfg.SecretAccessKey)
	}
	if cfg.BucketName != "cf-bucket" {
		t.Errorf("BucketName 錯誤: %s", cfg.BucketName)
	}
	// 檢查尾隨斜線是否被正確清理
	if cfg.PublicURL != "https://custom.nraft.do" {
		t.Errorf("PublicURL 未正確去除結尾斜線: %s", cfg.PublicURL)
	}
}

func TestLoadR2Config_MissingFields(t *testing.T) {
	// 缺少 SecretAccessKey
	os.Setenv("R2_ACCOUNT_ID", "acc")
	os.Setenv("R2_ACCESS_KEY_ID", "key")
	os.Setenv("R2_BUCKET_NAME", "bucket")
	defer func() {
		os.Unsetenv("R2_ACCOUNT_ID")
		os.Unsetenv("R2_ACCESS_KEY_ID")
		os.Unsetenv("R2_BUCKET_NAME")
	}()

	cfg := LoadR2Config()
	if cfg != nil {
		t.Errorf("缺少 SecretAccessKey 預期應回傳 nil, 實際取得: %+v", cfg)
	}
}

func TestBuildPublicURL(t *testing.T) {
	tests := []struct {
		name      string
		publicURL string
		accountID string
		bucket    string
		key       string
		expected  string
	}{
		{
			name:      "自訂網域無結尾斜線",
			publicURL: "https://pub.example.com",
			key:       "my-doc.html",
			expected:  "https://pub.example.com/my-doc.html",
		},
		{
			name:      "自訂網域有結尾斜線且 key 有開頭斜線",
			publicURL: "https://pub.example.com/",
			key:       "/nested/page.html",
			expected:  "https://pub.example.com/nested/page.html",
		},
		{
			name:      "未配置自訂網域 fallback 至預設 R2 端點",
			publicURL: "",
			accountID: "cfacc123",
			bucket:    "mybucket",
			key:       "note-001.html",
			expected:  "https://cfacc123.r2.cloudflarestorage.com/mybucket/note-001.html",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			cfg := &R2Config{
				AccountID:       tt.accountID,
				AccessKeyID:     "k",
				SecretAccessKey: "s",
				BucketName:      tt.bucket,
				PublicURL:       tt.publicURL,
			}
			actual := cfg.BuildPublicURL(tt.key)
			if actual != tt.expected {
				t.Errorf("預期: %s, 實際得到: %s", tt.expected, actual)
			}
		})
	}
}

func TestLoadJWTSecret(t *testing.T) {
	os.Unsetenv("JWT_SECRET")
	os.Unsetenv("NRAFT_JWT_SECRET")
	defer func() {
		os.Unsetenv("JWT_SECRET")
		os.Unsetenv("NRAFT_JWT_SECRET")
	}()

	if got := LoadJWTSecret(); got != "" {
		t.Fatalf("未設定環境變數時預期回傳空字串，實際: %q", got)
	}

	os.Setenv("NRAFT_JWT_SECRET", " fallback-jwt-secret ")
	if got := LoadJWTSecret(); got != "fallback-jwt-secret" {
		t.Fatalf("預期讀入 NRAFT_JWT_SECRET 並去除空白，實際: %q", got)
	}

	os.Setenv("JWT_SECRET", " primary-jwt-secret ")
	if got := LoadJWTSecret(); got != "primary-jwt-secret" {
		t.Fatalf("預期 JWT_SECRET 優先於 NRAFT_JWT_SECRET，實際: %q", got)
	}
}
