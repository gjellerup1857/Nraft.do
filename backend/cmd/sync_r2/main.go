package main

import (
	"fmt"
	"log"
	"os"
	"path/filepath"

	"nraft.do/backend/internal/config"
	"nraft.do/backend/internal/handler"
	"nraft.do/backend/internal/publish"
)

func main() {
	dataDir := os.Getenv("DATA_DIR")
	if dataDir == "" {
		dataDir = "data"
	}
	absDataDir, err := filepath.Abs(dataDir)
	if err != nil {
		log.Fatalf("解析 DATA_DIR (%s) 失敗: %v", dataDir, err)
	}

	var publisher *publish.R2Publisher
	cfg := config.LoadR2Config()
	if cfg != nil && cfg.IsValid() {
		var err error
		publisher, err = publish.NewR2Publisher(cfg)
		if err != nil {
			log.Printf("初始化 R2Publisher 失敗 (僅清理本地資料): %v", err)
		}
	}

	fmt.Printf("🚀 開始執行 EnsureDataAndR2Isolation 清理並同步資料 (DATA_DIR=%s)...\n", absDataDir)
	handler.EnsureDataAndR2Isolation(absDataDir, publisher)
	fmt.Println("✅ 清理與同步完成！")
}
