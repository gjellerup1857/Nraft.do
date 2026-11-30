package publish

import (
	"context"
	"net/url"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"nraft.do/backend/internal/config"
)

func TestAdversarial_SlugAndURLEncoding(t *testing.T) {
	cfg := &config.R2Config{
		AccountID:       "acc123",
		AccessKeyID:     "key123",
		SecretAccessKey: "sec123",
		BucketName:      "test-bucket",
		PublicURL:       "https://r2.example.com",
	}

	testCases := []struct {
		name        string
		inputSlug   string
		expectedKey string
	}{
		{
			name:        "Slug 含 Hash Fragment #",
			inputSlug:   "my-doc#fragment",
			expectedKey: "my-doc-fragment.html",
		},
		{
			name:        "Slug 含 Query ?",
			inputSlug:   "report?draft=true",
			expectedKey: "report-draft-true.html",
		},
		{
			name:        "Slug 含空格",
			inputSlug:   "my doc title",
			expectedKey: "my-doc-title.html",
		},
		{
			name:        "Slug 含多重斜線與空白",
			inputSlug:   " // /sub/ /doc/ ",
			expectedKey: "sub-doc.html",
		},
	}

	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			var capturedKey string
			mockClient := &MockS3Client{
				PutObjectFunc: func(ctx context.Context, params *s3.PutObjectInput, optFns ...func(*s3.Options)) (*s3.PutObjectOutput, error) {
					capturedKey = aws.ToString(params.Key)
					return &s3.PutObjectOutput{}, nil
				},
			}

			pub := &R2Publisher{
				Config:   cfg,
				S3Client: mockClient,
			}

			pubURL, err := pub.PublishSingleHTML(context.Background(), tc.inputSlug, "<p>adversarial</p>")
			if err != nil {
				t.Fatalf("發布失敗: %v", err)
			}

			// 驗證生成的 URL 必須是合法的 URI，且絕不能包含會造成截斷的 '#' 或未轉義空格
			parsedURL, err := url.Parse(pubURL)
			if err != nil {
				t.Fatalf("生成的 Public URL 無法被合法解析: %v", err)
			}
			if parsedURL.Fragment != "" {
				t.Errorf("URL 存在 Fragment (#)，瀏覽器發送 HTTP 請求時會被截斷導致 404: %s", pubURL)
			}
			if strings.Contains(pubURL, " ") {
				t.Errorf("URL 包含未編碼的空格: %s", pubURL)
			}
			if capturedKey != tc.expectedKey {
				t.Errorf("S3 Key 期望為 %s, 實際得到: %s", tc.expectedKey, capturedKey)
			}
		})
	}
}
