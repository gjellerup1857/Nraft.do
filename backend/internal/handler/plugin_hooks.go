package handler

import (
	"log"
	"strings"
	"sync"

	"nraft.do/backend/internal/model"
)

// PluginDocSavedHook 在文件成功落盤並釋放工作區寫鎖後非同步觸發的通用插件存檔鉤子
type PluginDocSavedHook func(wsID string, doc model.Document)

// PluginWorkspaceCloseHook 在工作區刪除前呼叫，用以釋放該工作區所有插件獨立儲存連線（如 SQLite WAL 句柄）
type PluginWorkspaceCloseHook func(dataDir, wsID string)

// PluginCloseAllHook 在伺服器優雅停機時呼叫，統一關閉所有已開啟的插件儲存實例
type PluginCloseAllHook func()

// PluginEntitlementProvider 定義無領域依賴的插件授權狀態查詢與工作區試用初始化契約
type PluginEntitlementProvider interface {
	GetEntitlement(dataDir, wsID string, user *model.User, hasBYOK bool) (*model.PluginEntitlementStatus, error)
	ProvisionWorkspaceTrial(dataDir, wsID string, defaultCredits int) (*model.PluginEntitlementStatus, error)
}

var (
	pluginHooksMu              sync.RWMutex
	pluginDocSavedHooks        []PluginDocSavedHook
	pluginWorkspaceCloseHooks  []PluginWorkspaceCloseHook
	pluginCloseAllHooks        []PluginCloseAllHook
	pluginEntitlementProviders = make(map[string]PluginEntitlementProvider)
)

// RegisterPluginDocSavedHook 註冊文件存檔完成後的插件通知鉤子
func RegisterPluginDocSavedHook(hook PluginDocSavedHook) {
	if hook == nil {
		return
	}
	pluginHooksMu.Lock()
	defer pluginHooksMu.Unlock()
	pluginDocSavedHooks = append(pluginDocSavedHooks, hook)
}

// HasPluginDocSavedHooks 回報目前是否已註冊至少一個文件存檔插件鉤子（供 SaveDoc 快路徑零開銷判斷）
func HasPluginDocSavedHooks() bool {
	pluginHooksMu.RLock()
	defer pluginHooksMu.RUnlock()
	return len(pluginDocSavedHooks) > 0
}

// NotifyPluginDocSaved 在鎖外逐一通知已註冊的插件文件存檔鉤子（單一鉤子 panic 不影響宿主及其他插件）
func NotifyPluginDocSaved(wsID string, doc model.Document) {
	pluginHooksMu.RLock()
	if len(pluginDocSavedHooks) == 0 {
		pluginHooksMu.RUnlock()
		return
	}
	hooks := append([]PluginDocSavedHook(nil), pluginDocSavedHooks...)
	pluginHooksMu.RUnlock()

	for _, hook := range hooks {
		func(fn PluginDocSavedHook) {
			defer func() {
				if rec := recover(); rec != nil {
					log.Printf("[PluginHook Panic] NotifyPluginDocSaved ws=%s doc=%s recovered: %v", wsID, doc.ID, rec)
				}
			}()
			fn(wsID, doc)
		}(hook)
	}
}

// RegisterPluginWorkspaceCloseHook 註冊工作區刪除前的插件儲存關閉鉤子
func RegisterPluginWorkspaceCloseHook(hook PluginWorkspaceCloseHook) {
	if hook == nil {
		return
	}
	pluginHooksMu.Lock()
	defer pluginHooksMu.Unlock()
	pluginWorkspaceCloseHooks = append(pluginWorkspaceCloseHooks, hook)
}

// CloseWorkspacePluginStores 關閉指定工作區下所有已註冊插件的獨立儲存連線
func CloseWorkspacePluginStores(dataDir, wsID string) {
	pluginHooksMu.RLock()
	if len(pluginWorkspaceCloseHooks) == 0 {
		pluginHooksMu.RUnlock()
		return
	}
	hooks := append([]PluginWorkspaceCloseHook(nil), pluginWorkspaceCloseHooks...)
	pluginHooksMu.RUnlock()

	for _, hook := range hooks {
		func(fn PluginWorkspaceCloseHook) {
			defer func() {
				if rec := recover(); rec != nil {
					log.Printf("[PluginHook Panic] CloseWorkspacePluginStores ws=%s recovered: %v", wsID, rec)
				}
			}()
			fn(dataDir, wsID)
		}(hook)
	}
}

// RegisterPluginCloseAllHook 註冊全域優雅停機時的插件儲存關閉鉤子
func RegisterPluginCloseAllHook(hook PluginCloseAllHook) {
	if hook == nil {
		return
	}
	pluginHooksMu.Lock()
	defer pluginHooksMu.Unlock()
	pluginCloseAllHooks = append(pluginCloseAllHooks, hook)
}

// CloseAllWorkspacePluginStores 觸發所有已註冊插件的全域儲存關閉鉤子
func CloseAllWorkspacePluginStores() {
	pluginHooksMu.RLock()
	if len(pluginCloseAllHooks) == 0 {
		pluginHooksMu.RUnlock()
		return
	}
	hooks := append([]PluginCloseAllHook(nil), pluginCloseAllHooks...)
	pluginHooksMu.RUnlock()

	for _, hook := range hooks {
		func(fn PluginCloseAllHook) {
			defer func() {
				if rec := recover(); rec != nil {
					log.Printf("[PluginHook Panic] CloseAllWorkspacePluginStores recovered: %v", rec)
				}
			}()
			fn()
		}(hook)
	}
}

// RegisterPluginEntitlementProvider 為指定 pluginID 註冊授權與試用管理提供者（傳入 nil 則解除註冊）
func RegisterPluginEntitlementProvider(pluginID string, provider PluginEntitlementProvider) {
	id := strings.TrimSpace(pluginID)
	if id == "" {
		return
	}
	pluginHooksMu.Lock()
	defer pluginHooksMu.Unlock()
	if provider == nil {
		delete(pluginEntitlementProviders, id)
		return
	}
	pluginEntitlementProviders[id] = provider
}

// GetPluginEntitlementProvider 依 pluginID 查詢已註冊的授權提供者（未註冊回傳 nil）
func GetPluginEntitlementProvider(pluginID string) PluginEntitlementProvider {
	id := strings.TrimSpace(pluginID)
	if id == "" {
		return nil
	}
	pluginHooksMu.RLock()
	defer pluginHooksMu.RUnlock()
	return pluginEntitlementProviders[id]
}

// ResetPluginHooksForTest 重置全部插件鉤子與授權提供者註冊表（僅供單元測試使用）
func ResetPluginHooksForTest() {
	pluginHooksMu.Lock()
	defer pluginHooksMu.Unlock()
	pluginDocSavedHooks = nil
	pluginWorkspaceCloseHooks = nil
	pluginCloseAllHooks = nil
	pluginEntitlementProviders = make(map[string]PluginEntitlementProvider)
}
