package storage

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

var fileLocks = struct {
	sync.RWMutex
	m map[string]*sync.RWMutex
}{m: make(map[string]*sync.RWMutex)}

func getLock(path string) *sync.RWMutex {
	fileLocks.Lock()
	defer fileLocks.Unlock()
	absPath, err := filepath.Abs(path)
	if err != nil {
		absPath = path
	}
	if _, ok := fileLocks.m[absPath]; !ok {
		fileLocks.m[absPath] = &sync.RWMutex{}
	}
	return fileLocks.m[absPath]
}

// WriteJSONAtomic 使用暫存檔與 os.Rename 保證 POSIX 原子寫入
func WriteJSONAtomic(filePath string, v interface{}) error {
	lock := getLock(filePath)
	lock.Lock()
	defer lock.Unlock()

	dir := filepath.Dir(filePath)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return fmt.Errorf("create dir failed: %w", err)
	}

	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal json failed: %w", err)
	}

	tmpFile := fmt.Sprintf("%s.tmp.%d.%d", filePath, os.Getpid(), time.Now().UnixNano())
	if err := os.WriteFile(tmpFile, data, 0644); err != nil {
		return fmt.Errorf("write tmp file failed: %w", err)
	}

	if err := os.Rename(tmpFile, filePath); err != nil {
		_ = os.Remove(tmpFile)
		return fmt.Errorf("atomic rename failed: %w", err)
	}

	return nil
}

// WriteFileAtomic 使用暫存檔與 os.Rename 保證二進位與文字檔案 POSIX 原子寫入
func WriteFileAtomic(filePath string, data []byte) error {
	lock := getLock(filePath)
	lock.Lock()
	defer lock.Unlock()

	dir := filepath.Dir(filePath)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return fmt.Errorf("create dir failed: %w", err)
	}

	tmpFile := fmt.Sprintf("%s.tmp.%d.%d", filePath, os.Getpid(), time.Now().UnixNano())
	if err := os.WriteFile(tmpFile, data, 0644); err != nil {
		return fmt.Errorf("write tmp file failed: %w", err)
	}

	if err := os.Rename(tmpFile, filePath); err != nil {
		_ = os.Remove(tmpFile)
		return fmt.Errorf("atomic rename failed: %w", err)
	}

	return nil
}

// ReadJSON 安全讀取 JSON 檔案
func ReadJSON(filePath string, v interface{}) error {
	lock := getLock(filePath)
	lock.RLock()
	defer lock.RUnlock()

	data, err := os.ReadFile(filePath)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, v)
}

// FileExists 檢查檔案是否存在
func FileExists(filePath string) bool {
	lock := getLock(filePath)
	lock.RLock()
	defer lock.RUnlock()

	info, err := os.Stat(filePath)
	return err == nil && !info.IsDir()
}

// DeleteFile 安全刪除檔案
func DeleteFile(filePath string) error {
	lock := getLock(filePath)
	lock.Lock()
	defer lock.Unlock()

	if err := os.Remove(filePath); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}
