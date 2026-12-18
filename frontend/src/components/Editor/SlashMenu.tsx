import { h, VNode } from 'preact';
import { useState, useEffect, useLayoutEffect, useRef, useMemo } from 'preact/hooks';
import { Block, BlockType } from '../../types';
import { getActiveSlashPluginItems } from '../../state/plugins';
import { LineIcon, GeminiSparkleIcon, DownloadIcon, HistoryIcon } from '../Common/LineIcons';

export type SlashMenuCategory = 'structure' | 'blocks' | 'tools' | 'plugins';

export interface SlashMenuItem {
  id: string;
  title: string;
  desc: string;
  icon: string | VNode;
  type: BlockType;
  category?: SlashMenuCategory;
  keywords?: string[];
  level?: number;
  group?: 'card' | 'page';
  action?: string;
  pluginId?: string;
  pluginName?: string;
  insertBlocks?: Block[];
  pluginAction?: 'slides' | 'ai_skill' | 'mark_block';
  aiSkillPrompt?: string;
  aiSkillLabel?: string;
}

const SLASH_GROUPS: Array<{ key: SlashMenuCategory; label: string }> = [
  { key: 'structure', label: '頁面結構' },
  { key: 'blocks', label: '複合元件' },
  { key: 'tools', label: '文件與智慧工具' },
  { key: 'plugins', label: '擴充插件' },
];

const SLASH_ITEMS: SlashMenuItem[] = [
  {
    id: 'card',
    title: '卡片 (Card)',
    desc: '精美封面與可鑽入編輯的子頁面卡片',
    category: 'structure',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="3" />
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
    category: 'structure',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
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
  {
    id: 'h1',
    title: '大標題',
    desc: '章節大標題 (H1)',
    category: 'structure',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M4 12h8" />
        <path d="M4 18V6" />
        <path d="M12 18V6" />
        <path d="M17 10l3-2v10" />
      </svg>
    ),
    type: 'heading',
    level: 1,
    keywords: ['h1', 'heading', 'dabiaoti'],
  },
  {
    id: 'h2',
    title: '副標題',
    desc: '二級標題 (H2)',
    category: 'structure',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M4 12h8" />
        <path d="M4 18V6" />
        <path d="M12 18V6" />
        <path d="M21 18h-4c0-4 4-3 4-6 0-1.5-2-2.5-4-1" />
      </svg>
    ),
    type: 'heading',
    level: 2,
    keywords: ['h2', 'heading', 'fubiaoti'],
  },
  {
    id: 'h3',
    title: '標題',
    desc: '小節標題 (H3)',
    category: 'structure',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M4 12h8" />
        <path d="M4 18V6" />
        <path d="M12 18V6" />
        <path d="M17.5 10.5c1.7-1 3.5 0 3.5 1.5a2 2 0 0 1-2 2" />
        <path d="M17 17.5c2 1.5 4 .3 4-1.5a2 2 0 0 0-2-2" />
      </svg>
    ),
    type: 'heading',
    level: 3,
    keywords: ['h3', 'heading', 'biaoti'],
  },
  {
    id: 'todo',
    title: '待辦清單',
    desc: '帶有核取方塊的任務',
    category: 'blocks',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="3" />
        <polyline points="9 11 12 14 22 4" />
      </svg>
    ),
    type: 'todo',
    keywords: ['todo', 'task', 'daiban'],
  },
  {
    id: 'bullet',
    title: '無序清單',
    desc: '圓點列點項目',
    category: 'blocks',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <line x1="9" y1="6" x2="20" y2="6" />
        <line x1="9" y1="12" x2="20" y2="12" />
        <line x1="9" y1="18" x2="20" y2="18" />
        <circle cx="4.5" cy="6" r="1.2" fill="currentColor" />
        <circle cx="4.5" cy="12" r="1.2" fill="currentColor" />
        <circle cx="4.5" cy="18" r="1.2" fill="currentColor" />
      </svg>
    ),
    type: 'list',
    keywords: ['list', 'bullet', 'qingdan'],
  },
  {
    id: 'quote',
    title: '引用強調',
    desc: '帶左側線條的重點區塊',
    category: 'blocks',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V21" />
        <path d="M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3" />
      </svg>
    ),
    type: 'quote',
    keywords: ['quote', 'yinyong'],
  },
  {
    id: 'code',
    title: '程式碼區塊',
    desc: '支援語法高亮的代碼框',
    category: 'blocks',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <polyline points="16 18 22 12 16 6" />
        <polyline points="8 6 2 12 8 18" />
      </svg>
    ),
    type: 'code',
    keywords: ['code', 'daima'],
  },
  {
    id: 'kanban',
    title: 'Kanban 看板',
    desc: '多欄拖放專案進度看板',
    category: 'blocks',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="4" y="4" width="4" height="16" rx="1" />
        <rect x="10" y="4" width="4" height="11" rx="1" />
        <rect x="16" y="4" width="4" height="14" rx="1" />
      </svg>
    ),
    type: 'kanban',
    keywords: ['kanban', 'board', '看板'],
  },
  {
    id: 'divider',
    title: '水平分隔線',
    desc: '劃分視覺區段',
    category: 'blocks',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <line x1="3" y1="12" x2="21" y2="12" />
      </svg>
    ),
    type: 'divider',
    keywords: ['divider', 'hr', 'xian'],
  },
  {
    id: 'history',
    title: '版本歷史',
    desc: '查看快照與還原先前版本',
    category: 'tools',
    icon: <HistoryIcon size={18} />,
    type: 'paragraph',
    action: 'history',
    keywords: ['history', 'snapshot', 'lishi'],
  },
  {
    id: 'export',
    title: '導出 Markdown / PDF',
    desc: '下載或複製為 Markdown 與 PDF',
    category: 'tools',
    icon: <DownloadIcon size={18} />,
    type: 'paragraph',
    action: 'export',
    keywords: ['export', 'markdown', 'pdf', 'daochu'],
  },
  {
    id: 'ai',
    title: 'AI 寫作助手',
    desc: '讓 AI 幫你續寫、擴寫或潤飾',
    category: 'tools',
    icon: <GeminiSparkleIcon size={18} />,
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

interface SlashViewportMetrics {
  hasVisualViewport: boolean;
  width: number;
  height: number;
  offsetTop: number;
  offsetLeft: number;
  keyboardBottom: number;
  mobileMaxHeight: number;
}

function readSlashViewportMetrics(): SlashViewportMetrics {
  const winW = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1024;
  const winH = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 768;
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  const hasVisualViewport = Boolean(vv && typeof vv.height === 'number' && vv.height > 0);
  const vvWidth = hasVisualViewport && vv!.width > 0 ? Math.round(vv!.width) : winW;
  const vvHeight = hasVisualViewport ? Math.round(vv!.height) : winH;
  const vvOffsetTop = hasVisualViewport && typeof vv!.offsetTop === 'number' ? Math.round(vv!.offsetTop) : 0;
  const vvOffsetLeft = hasVisualViewport && typeof vv!.offsetLeft === 'number' ? Math.round(vv!.offsetLeft) : 0;
  const keyboardBottom = hasVisualViewport
    ? Math.max(0, Math.round(winH - (vv!.height + vv!.offsetTop)))
    : 0;
  const maxAllowedAboveTabBar = Math.max(120, vvHeight - 56);
  const mobileMaxHeight = Math.min(
    maxAllowedAboveTabBar,
    Math.max(180, Math.min(340, vvHeight - 96))
  );

  return {
    hasVisualViewport,
    width: vvWidth,
    height: vvHeight,
    offsetTop: vvOffsetTop,
    offsetLeft: vvOffsetLeft,
    keyboardBottom,
    mobileMaxHeight,
  };
}

export function SlashMenu({ coords, query, onSelect, onClose }: SlashMenuProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [viewport, setViewport] = useState<SlashViewportMetrics>(() => readSlashViewportMetrics());
  const itemRefs = useRef<Array<HTMLDivElement | null>>([]);
  const lastTouchTimeRef = useRef<number>(0);

  const pluginItems = getActiveSlashPluginItems();
  const normalizedPluginItems: SlashMenuItem[] = pluginItems.map((item) => ({
    ...item,
    category: 'plugins',
  }));
  const allItems: SlashMenuItem[] = [...SLASH_ITEMS, ...normalizedPluginItems];

  const q = query.toLowerCase().trim();
  const groupedSections = useMemo(() => {
    const isPlusMarkQuery = q.startsWith('+');
    const plusRemainder = isPlusMarkQuery ? q.slice(1).trim() : '';
    const matched = allItems.filter((item) => {
      if (!q) return true;
      if (isPlusMarkQuery) {
        if (item.pluginAction !== 'mark_block') return false;
        if (!plusRemainder) return true;
        if (
          item.title.toLowerCase().includes(plusRemainder) ||
          item.desc.toLowerCase().includes(plusRemainder) ||
          (item.pluginId && item.pluginId.toLowerCase().includes(plusRemainder)) ||
          (item.pluginName && item.pluginName.toLowerCase().includes(plusRemainder))
        ) {
          return true;
        }
        return Boolean(
          item.keywords &&
            item.keywords.some((k) => {
              const lk = k.toLowerCase();
              return lk.includes(q) || lk.includes(plusRemainder);
            })
        );
      }
      if (item.title.toLowerCase().includes(q) || item.desc.toLowerCase().includes(q)) return true;
      if (item.keywords && item.keywords.some((k) => k.toLowerCase().includes(q))) return true;
      return false;
    });

    const sections: Array<{
      key: SlashMenuCategory;
      label: string;
      entries: Array<{ item: SlashMenuItem; flatIndex: number }>;
    }> = [];
    let cursor = 0;

    for (const grp of SLASH_GROUPS) {
      const grpItems = matched.filter((it) => (it.category || (it.pluginId ? 'plugins' : 'blocks')) === grp.key);
      if (grpItems.length === 0) continue;
      const entries = grpItems.map((item) => ({ item, flatIndex: cursor++ }));
      sections.push({ key: grp.key, label: grp.label, entries });
    }
    return sections;
  }, [allItems.length, pluginItems, q]);

  const filteredItems = useMemo(
    () => groupedSections.flatMap((sec) => sec.entries.map((entry) => entry.item)),
    [groupedSections]
  );

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    const syncViewport = () => {
      const next = readSlashViewportMetrics();
      setViewport((prev) =>
        prev.hasVisualViewport === next.hasVisualViewport &&
        prev.width === next.width &&
        prev.height === next.height &&
        prev.offsetTop === next.offsetTop &&
        prev.offsetLeft === next.offsetLeft &&
        prev.keyboardBottom === next.keyboardBottom &&
        prev.mobileMaxHeight === next.mobileMaxHeight
          ? prev
          : next
      );
    };

    syncViewport();
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    vv?.addEventListener?.('resize', syncViewport);
    vv?.addEventListener?.('scroll', syncViewport);
    window.addEventListener('resize', syncViewport);
    return () => {
      vv?.removeEventListener?.('resize', syncViewport);
      vv?.removeEventListener?.('scroll', syncViewport);
      window.removeEventListener('resize', syncViewport);
    };
  }, []);

  useEffect(() => {
    const activeEl = itemRefs.current[selectedIndex];
    activeEl?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedIndex, filteredItems.length]);

  useLayoutEffect(() => {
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

  const menuWidth = 320;
  const estimatedMenuHeight = Math.min(360, Math.max(200, viewport.height - 80));
  const minLeft = viewport.offsetLeft + 16;
  const maxLeft = Math.max(minLeft, viewport.offsetLeft + viewport.width - menuWidth);
  const safeLeft = Math.max(minLeft, Math.min(coords.x, maxLeft));

  const minTop = viewport.offsetTop + 56;
  const viewportBottom = viewport.offsetTop + viewport.height - 16;
  const fitsBelow = coords.y + estimatedMenuHeight <= viewportBottom;
  const rawTop = fitsBelow ? coords.y : coords.y - estimatedMenuHeight - 28;
  const maxTop = Math.max(minTop, viewportBottom - estimatedMenuHeight);
  const safeTop = Math.max(minTop, Math.min(rawTop, maxTop));

  const menuStyle: Record<string, string | number> = {
    position: 'fixed',
    left: `${safeLeft}px`,
    top: `${safeTop}px`,
    zIndex: 2200,
  };
  if (viewport.hasVisualViewport) {
    menuStyle['--slash-vv-bottom'] = `${viewport.keyboardBottom}px`;
    menuStyle['--slash-vv-max-height'] = `${viewport.mobileMaxHeight}px`;
  }

  return (
    <div
      class="nraft-slash-menu"
      onMouseDown={(e) => e.preventDefault()}
      style={menuStyle}
    >
      <div class="nraft-slash-menu__header">快速插入區塊</div>
      <div class="nraft-slash-menu__list">
        {groupedSections.map((section) => (
          <div key={section.key} class="nraft-slash-menu__group" data-slash-group={section.key}>
            <div class="nraft-slash-menu__group-title">{section.label}</div>
            {section.entries.map(({ item, flatIndex }) => (
              <div
                key={item.id}
                ref={(el) => {
                  itemRefs.current[flatIndex] = el;
                }}
                class={`nraft-slash-menu__item ${flatIndex === selectedIndex ? 'nraft-slash-menu__item--active' : ''}`}
                onClick={() => onSelect(item)}
                onPointerDown={(e) => {
                  if (e.pointerType !== 'mouse') {
                    lastTouchTimeRef.current = Date.now();
                  }
                }}
                onTouchStart={() => {
                  lastTouchTimeRef.current = Date.now();
                }}
                onPointerMove={(e) => {
                  if (e.pointerType === 'mouse' && selectedIndex !== flatIndex) {
                    setSelectedIndex(flatIndex);
                  }
                }}
                onMouseEnter={(e) => {
                  const isTouchDerived =
                    Date.now() - lastTouchTimeRef.current < 800 ||
                    Boolean(
                      (e as unknown as { sourceCapabilities?: { firesTouchEvents?: boolean } })
                        .sourceCapabilities?.firesTouchEvents
                    );
                  if (!isTouchDerived && selectedIndex !== flatIndex) {
                    setSelectedIndex(flatIndex);
                  }
                }}
              >
                <div class="slash-item-icon"><LineIcon value={item.icon} size={16} /></div>
                <div class="slash-item-info">
                  <div class="slash-item-title">
                    <span>{item.title}</span>
                    {item.pluginId && (
                      <span
                        class="slash-item-plugin-badge"
                        data-testid={`slash-plugin-badge-${item.id}`}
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
        ))}
      </div>
    </div>
  );
}
