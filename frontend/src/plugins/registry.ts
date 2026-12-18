import type { ComponentType } from 'preact';
import { lazy } from 'preact/compat';

export interface WorkspacePluginAppProps {
  workspaceId: string;
  onNavigateToBlock?: (docId: string, blockId: string) => void;
  onOpenAiSettings?: () => void;
}

const CareerVaultHubLazy = lazy(
  () => import('./career-asset-vault/CareerVaultHub')
) as ComponentType<WorkspacePluginAppProps>;

const WORKSPACE_PLUGIN_APP_REGISTRY: Record<string, ComponentType<WorkspacePluginAppProps>> = {
  'career-asset-vault': CareerVaultHubLazy,
};

/**
 * 依插件 ID 取得對應之 lazy() 動態載入工作台元件。
 * 未啟用或未註冊時不會下載任何插件工作台分塊。
 */
export function getWorkspacePluginAppComponent(
  pluginId: string | null | undefined
): ComponentType<WorkspacePluginAppProps> | null {
  if (!pluginId) return null;
  return WORKSPACE_PLUGIN_APP_REGISTRY[pluginId] || null;
}
