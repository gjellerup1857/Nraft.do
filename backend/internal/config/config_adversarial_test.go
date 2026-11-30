package config

import (
	"net/url"
	"strings"
	"testing"
)

// 測試：R2Config.BuildPublicURL 在缺少 Scheme 時必須自動補齊 https://
func TestAdversarial_Config_PublicURL_MissingScheme_AutoHttps(t *testing.T) {
	// 模擬環境變數只提供自訂網域 "notes.company.com" 或 "pub-xyz.r2.dev"
	cfg1 := &R2Config{
		AccountID:       "acc-123",
		AccessKeyID:     "key-123",
		SecretAccessKey: "sec-123",
		BucketName:      "bucket-123",
		PublicURL:       "notes.company.com",
	}

	url1 := cfg1.BuildPublicURL("my-post.html")
	parsed, err := url.Parse(url1)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		t.Errorf("致命缺陷：自訂網域未帶協議時，BuildPublicURL 產出無 scheme URL: %s", url1)
	}
	if !strings.HasPrefix(url1, "https://") && !strings.HasPrefix(url1, "http://") {
		t.Errorf("產出的 PublicURL 必須以 http(s):// 開頭，實際為: %s", url1)
	}

	// 模擬環境變數帶有結尾斜線 "pub.domain.com/"
	cfg2 := &R2Config{
		AccountID:       "acc-123",
		AccessKeyID:     "key-123",
		SecretAccessKey: "sec-123",
		BucketName:      "bucket-123",
		PublicURL:       "pub.domain.com/",
	}
	url2 := cfg2.BuildPublicURL("hello-world.html")
	if url2 != "https://pub.domain.com/hello-world.html" {
		t.Errorf("預期為 https://pub.domain.com/hello-world.html，實際為 %s", url2)
	}
}
