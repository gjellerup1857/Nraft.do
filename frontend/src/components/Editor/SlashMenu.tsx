import { h, VNode } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import { Block, BlockType } from '../../types';
import { getActiveSlashPluginItems } from '../../state/plugins';
import { LineIcon } from '../Common/LineIcons';

export interface SlashMenuItem {
  id: string;
  title: string;
  desc: string;
  icon: string | VNode;
  type: BlockType;
  keywords?: string[];
  level?: number;
  group?: 'card' | 'page';
  action?: string;
  pluginId?: string;
  pluginName?: string;
  insertBlocks?: Block[];
  pluginAction?: 'slides' | 'ai_skill';
  aiSkillPrompt?: string;
  aiSkillLabel?: string;
}

const SLASH_ITEMS: SlashMenuItem[] = [
  {
    id: 'card',
    title: '卡片 (Card)',
    desc: '精美封面與可鑽入編輯的子頁面卡片',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <rect x="3" y="3" width="18" height="18" rx="2" />
        <line x1="3" y1="9" x2="21" y2="9" />
        <line x1="9" y1="21" x2="9" y2="9" />
      </svg>
    ),
    type: 'card',
    group: 'card',
    keywords: ['card', 'kapian', '卡片'],
  },
  {
    id: 'page',
    title: '頁面 (Subpage)',
    desc: '建立巢狀子文檔並呈現為嵌入頁面條目',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
        <line x1="16" y1="13" x2="8" y2="13" />
        <line x1="16" y1="17" x2="8" y2="17" />
      </svg>
    ),
    type: 'page',
    group: 'page',
    keywords: ['page', 'subpage', '子頁面', 'ye'],
  },
  { id: 'h1', title: '大標題', desc: '章節大標題 (H1)', icon: 'H1', type: 'heading', level: 1, keywords: ['h1', 'heading', 'dabiaoti'] },
  { id: 'h2', title: '副標題', desc: '二級標題 (H2)', icon: 'H2', type: 'heading', level: 2, keywords: ['h2', 'heading', 'fubiaoti'] },
  { id: 'h3', title: '標題', desc: '小節標題 (H3)', icon: 'H3', type: 'heading', level: 3, keywords: ['h3', 'heading', 'biaoti'] },
  {
    id: 'todo',
    title: '待辦清單',
    desc: '帶有核取方塊的任務',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <rect x="3" y="3" width="18" height="18" rx="2" />
        <polyline points="9 11 12 14 22 4" />
      </svg>
    ),
    type: 'todo',
    keywords: ['todo', 'task', 'daiban'],
  },
  { id: 'bullet', title: '無序清單', desc: '圓點列點項目', icon: '•=', type: 'list', keywords: ['list', 'bullet', 'qingdan'] },
  { id: 'quote', title: '引用強調', desc: '帶左側線條的重點區塊', icon: '“', type: 'quote', keywords: ['quote', 'yinyong'] },
  { id: 'code', title: '程式碼區塊', desc: '支援語法高亮的代碼框', icon: '</>', type: 'code', keywords: ['code', 'daima'] },
  {
    id: 'kanban',
    title: 'Kanban 看板',
    desc: '多欄拖放專案進度看板',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <rect x="4" y="4" width="4" height="16" rx="1" />
        <rect x="10" y="4" width="4" height="11" rx="1" />
        <rect x="16" y="4" width="4" height="14" rx="1" />
      </svg>
    ),
    type: 'kanban',
    keywords: ['kanban', 'board', '看板'],
  },
  { id: 'divider', title: '水平分隔線', desc: '劃分視覺區段', icon: '—', type: 'divider', keywords: ['divider', 'hr', 'xian'] },
  {
    id: 'history',
    title: '版本歷史',
    desc: '查看快照與還原先前版本',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <circle cx="12" cy="12" r="10" />
        <polyline points="12 6 12 12 16 14" />
      </svg>
    ),
    type: 'paragraph',
    action: 'history',
    keywords: ['history', 'snapshot', 'lishi'],
  },
  {
    id: 'export',
    title: '導出 Markdown / PDF',
    desc: '下載或複製為 Markdown 與 PDF',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
        <polyline points="7 10 12 15 17 10" />
        <line x1="12" y1="15" x2="12" y2="3" />
      </svg>
    ),
    type: 'paragraph',
    action: 'export',
    keywords: ['export', 'markdown', 'pdf', 'daochu'],
  },
  {
    id: 'ai',
    title: 'AI 寫作助手',
    desc: '讓 AI 幫你續寫、擴寫或潤飾',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83" />
      </svg>
    ),
    type: 'paragraph',
    action: 'ai',
    keywords: ['ai', 'zhushou'],
  },
];

interface SlashMenuProps {
  coords: { x: number; y: number };
  query: string;
  onSelect: (item: SlashMenuItem) => void;
  onClose: () => void;
}

export function SlashMenu({ coords, query, onSelect, onClose }: SlashMenuProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);

  const pluginItems = getActiveSlashPluginItems();
  const allItems: SlashMenuItem[] = [...SLASH_ITEMS, ...pluginItems];

  const q = query.toLowerCase().trim();
  const filteredItems = allItems.filter((item) => {
    if (!q) return true;
    if (item.title.toLowerCase().includes(q) || item.desc.toLowerCase().includes(q)) return true;
    if (item.keywords && item.keywords.some((k) => k.toLowerCase().includes(q))) return true;
    return false;
  });

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }

      if (filteredItems.length === 0) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        setSelectedIndex((prev) => (prev + 1) % filteredItems.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        setSelectedIndex((prev) => (prev - 1 + filteredItems.length) % filteredItems.length);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (filteredItems[selectedIndex]) {
          onSelect(filteredItems[selectedIndex]);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [filteredItems, selectedIndex, onSelect, onClose]);

  if (filteredItems.length === 0) return null;

  const safeLeft = Math.max(16, Math.min(coords.x, (window.innerWidth || 1024) - 320));
  const safeTop = Math.max(16, Math.min(coords.y, (window.innerHeight || 768) - 360));

  return (
    <div
      class="nraft-slash-menu"
      onMouseDown={(e) => e.preventDefault()}
      style={{
        position: 'fixed',
        left: `${safeLeft}px`,
        top: `${safeTop}px`,
        zIndex: 2200,
      }}
    >
      <div class="nraft-slash-menu__header">快速插入區塊</div>
      <div class="nraft-slash-menu__list">
        {filteredItems.map((item, idx) => (
          <div
            key={item.id}
            class={`nraft-slash-menu__item ${idx === selectedIndex ? 'nraft-slash-menu__item--active' : ''}`}
            onClick={() => onSelect(item)}
            onMouseEnter={() => setSelectedIndex(idx)}
          >
            <div class="slash-item-icon"><LineIcon value={item.icon} size={16} /></div>
            <div class="slash-item-info">
              <div class="slash-item-title" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span>{item.title}</span>
                {item.pluginId && (
                  <span
                    class="slash-item-plugin-badge"
                    data-testid={`slash-plugin-badge-${item.id}`}
                    style={{
                      fontSize: '10px',
                      padding: '1px 6px',
                      borderRadius: '999px',
                      background: 'rgba(16, 185, 129, 0.16)',
                      color: '#10b981',
                      fontWeight: 700,
                      flexShrink: 0,
                    }}
                  >
                    插件
                  </span>
                )}
              </div>
              <div class="slash-item-desc">{item.desc}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
