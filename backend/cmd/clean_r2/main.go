package main

import (
	"context"
	"fmt"
	"log"
	"time"

	"nraft.do/backend/internal/config"
	"nraft.do/backend/internal/publish"
)

func main() {
	cfg := config.LoadR2Config()
	if cfg == nil || !cfg.IsValid() {
		log.Fatalf("無法載入 R2 配置")
	}

	publisher, err := publish.NewR2Publisher(cfg)
	if err != nil {
		log.Fatalf("初始化 R2Publisher 失敗: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	fmt.Println("🔍 正在掃描 Cloudflare R2 儲存桶上的所有物件...")
	keys, err := publisher.ListAllKeys(ctx, "")
	if err != nil {
		log.Fatalf("列出 R2 物件失敗: %v", err)
	}

	fmt.Printf("📦 找到 %d 個物件，準備執行徹底清理...\n", len(keys))

	deletedCount := 0
	for _, k := range keys {
		if err := publisher.DeleteObjectByKey(ctx, k); err != nil {
			fmt.Printf("⚠️ 刪除失敗 %s: %v\n", k, err)
		} else {
			deletedCount++
			if deletedCount%10 == 0 || deletedCount == len(keys) {
				fmt.Printf("🗑️ 已清理 %d / %d 個物件...\n", deletedCount, len(keys))
			}
		}
	}

	// 再次驗證
	remainingKeys, err := publisher.ListAllKeys(ctx, "")
	if err != nil {
		log.Printf("驗證剩餘物件失敗: %v", err)
	} else {
		fmt.Printf("✅ Cloudflare R2 清理完成！剩餘物件數: %d\n", len(remainingKeys))
	}
}
