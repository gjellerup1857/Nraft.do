import { h } from 'preact';
import { useEffect, useMemo, useRef, useState, useCallback } from 'preact/hooks';
import * as d3 from 'd3';
import { GraphData, GraphNode, Folder } from '../../types';
import { GraphIcon, ChevronDownIcon, MaximizeIcon } from '../Common/LineIcons';

interface KnowledgeGraphProps {
  data: GraphData;
  folders: Folder[];
  currentDocId?: string;
  onNodeClick: (nodeId: string) => void;
}

const PALETTE_SIZE = 6;
let graphArrowSeq = 0;

/**
 * 依中英文視覺字寬截斷超長節點標題，防止長英文字串橫跨整個知識圖譜畫布
 */
export function truncateGraphLabel(raw?: string, maxUnits = 24): string {
  const clean = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '未命名';
  let units = 0;
  let out = '';
  for (const ch of Array.from(clean)) {
    const chUnits = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch) ? 1.8 : 1;
    if (units + chUnits > maxUnits) {
      return `${out.trimEnd()}…`;
    }
    out += ch;
    units += chUnits;
  }
  return out;
}

/**
 * 將資料夾 ID 穩定映射至 6 色 Gemini 和諧色盤（0..5），同資料夾跨次渲染顏色一致
 */
export function getFolderPaletteIndex(folderId?: string): number {
  const clean = String(folderId || '').trim();
  if (!clean || clean === 'folder-root' || clean === 'root') return 0;
  let hash = 2166136261;
  for (let i = 0; i < clean.length; i++) {
    hash ^= clean.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % PALETTE_SIZE;
}

export function KnowledgeGraph({ data, folders, currentDocId, onNodeClick }: KnowledgeGraphProps) {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const tooltipDotRef = useRef<HTMLSpanElement | null>(null);
  const tooltipTitleRef = useRef<HTMLElement | null>(null);
  const tooltipMetaRef = useRef<HTMLDivElement | null>(null);
  const tooltipBodyRef = useRef<HTMLSpanElement | null>(null);

  const zoomBehaviorRef = useRef<d3.ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const fitViewRef = useRef<((animate?: boolean) => void) | null>(null);
  const onNodeClickRef = useRef(onNodeClick);
  onNodeClickRef.current = onNodeClick;

  const arrowIdRef = useRef<string | null>(null);
  if (!arrowIdRef.current) {
    arrowIdRef.current = `nraft-graph-arrow-${++graphArrowSeq}`;
  }

  const [selectedFolder, setSelectedFolder] = useState<string>('all');
  const [zoomPercent, setZoomPercent] = useState<number>(100);
  const viewportRef = useRef<{ width: number; height: number }>({ width: 960, height: 640 });
  const hasFittedRealSizeRef = useRef<boolean>(false);
  const lastFitWidthRef = useRef<number>(0);
  const userInteractedRef = useRef<boolean>(false);

  // 排除軟刪除與歷史遺留根目錄資料夾
  const activeFolders = useMemo(
    () =>
      (folders || []).filter(
        (f) => f && (!f.deletedAt || f.deletedAt === 0) && f.id !== 'folder-root' && f.name !== '根目錄'
      ),
    [folders]
  );

  const folderNameMap = useMemo(() => {
    const map = new Map<string, string>();
    activeFolders.forEach((f) => map.set(f.id, f.name));
    return map;
  }, [activeFolders]);

  const rawNodes = useMemo(() => data?.nodes || [], [data?.nodes]);

  const filteredSourceNodes = useMemo(
    () =>
      selectedFolder === 'all'
        ? rawNodes
        : selectedFolder === '__uncategorized__'
          ? rawNodes.filter(
              (n) =>
                !n.folderId ||
                n.folderId === 'folder-root' ||
                n.folderId === 'root' ||
                !folderNameMap.has(n.folderId)
            )
          : rawNodes.filter((n) => n.folderId === selectedFolder),
    [rawNodes, selectedFolder, folderNameMap]
  );

  const isEmpty = filteredSourceNodes.length === 0;

  const folderNodeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    let uncategorized = 0;
    for (const n of rawNodes) {
      const fId = n.folderId && n.folderId !== 'folder-root' && n.folderId !== 'root' ? n.folderId : '';
      if (!fId || !folderNameMap.has(fId)) {
        uncategorized += 1;
      } else {
        counts.set(fId, (counts.get(fId) || 0) + 1);
      }
    }
    return { counts, uncategorized };
  }, [rawNodes, folderNameMap]);

  // 若目前選取的資料夾已被刪除，自動切回全部
  useEffect(() => {
    if (
      selectedFolder !== 'all' &&
      selectedFolder !== '__uncategorized__' &&
      !activeFolders.some((f) => f.id === selectedFolder)
    ) {
      setSelectedFolder('all');
    }
  }, [selectedFolder, activeFolders]);

  // 零 Preact 重繪更新毛玻璃 Tooltip（安全使用 textContent，杜絕 innerHTML）
  const hideTooltip = useCallback(() => {
    const el = tooltipRef.current;
    if (!el) return;
    el.classList.remove('is-visible');
    el.setAttribute('aria-hidden', 'true');
  }, []);

  const showTooltip = useCallback(
    (
      nodeData: GraphNode,
      x: number,
      y: number,
      paletteIndex: number,
      degreeCount: number
    ) => {
      const el = tooltipRef.current;
      if (!el) return;

      const curW = viewportRef.current.width;
      const curH = viewportRef.current.height;
      const isCompactViewport = curW < 768;
      const topMinY = isCompactViewport ? 64 : 14;
      const bottomReserve = isCompactViewport ? 150 : 136;
      const clampedX = Math.min(Math.max(14, x + 18), Math.max(14, curW - 284));
      const clampedY = Math.min(Math.max(topMinY, y + 18), Math.max(topMinY, curH - bottomReserve));

      el.style.left = `${clampedX}px`;
      el.style.top = `${clampedY}px`;
      el.dataset.palette = String(paletteIndex);

      if (tooltipDotRef.current) {
        tooltipDotRef.current.style.backgroundColor = `var(--graph-palette-${paletteIndex})`;
      }
      if (tooltipTitleRef.current) {
        tooltipTitleRef.current.textContent = nodeData.title || '未命名';
      }
      if (tooltipMetaRef.current) {
        const folderLabel =
          nodeData.folderId && folderNameMap.has(nodeData.folderId)
            ? folderNameMap.get(nodeData.folderId)!
            : '未分類';
        tooltipMetaRef.current.textContent = `${folderLabel} · ${degreeCount} 條關聯`;
      }
      if (tooltipBodyRef.current) {
        if (nodeData.excerpt) {
          tooltipBodyRef.current.textContent = nodeData.excerpt;
          tooltipBodyRef.current.className = 'nraft-visual-container__tooltip-excerpt';
        } else {
          tooltipBodyRef.current.textContent = '點擊開啟並檢視完整內容';
          tooltipBodyRef.current.className = 'nraft-visual-container__tooltip-hint';
        }
      }

      el.classList.add('is-visible');
      el.setAttribute('aria-hidden', 'false');
    },
    [folderNameMap]
  );

  // ResizeObserver 動態適配滿版容器尺寸（僅更新 viewBox，於未手動操作且寬度變動 > 48px 時自動重新置中）
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const rawW = Math.round(rect.width || el.clientWidth || 0);
      const rawH = Math.round(rect.height || el.clientHeight || 0);
      const nextW = Math.max(320, rawW || 960);
      const nextH = Math.max(260, rawH || 640);
      viewportRef.current = { width: nextW, height: nextH };
      if (svgRef.current) {
        const svgSel = d3.select(svgRef.current);
        svgSel.attr('viewBox', `0 0 ${nextW} ${nextH}`);
      }
      if (rawW > 0 && rawH > 0) {
        if (!hasFittedRealSizeRef.current) {
          hasFittedRealSizeRef.current = true;
          lastFitWidthRef.current = nextW;
          fitViewRef.current?.(false);
        } else if (Math.abs(nextW - lastFitWidthRef.current) > 48 && !userInteractedRef.current) {
          lastFitWidthRef.current = nextW;
          fitViewRef.current?.(false);
        }
      }
    };

    updateSize();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => updateSize());
      ro.observe(el);
    }
    window.addEventListener('resize', updateSize, { passive: true });
    return () => {
      window.removeEventListener('resize', updateSize);
      ro?.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!svgRef.current || !canvasRef.current) return;
    hideTooltip();

    const rect = canvasRef.current.getBoundingClientRect();
    const rawW = Math.round(rect.width || canvasRef.current.clientWidth || 0);
    const rawH = Math.round(rect.height || canvasRef.current.clientHeight || 0);
    if (rawW > 0 && rawH > 0) {
      const nextW = Math.max(320, rawW);
      viewportRef.current = { width: nextW, height: Math.max(260, rawH) };
      hasFittedRealSizeRef.current = true;
      lastFitWidthRef.current = nextW;
    }
    userInteractedRef.current = false;
    const width = viewportRef.current.width;
    const height = viewportRef.current.height;

    const svgSelection = d3.select(svgRef.current);
    svgSelection.selectAll('*').remove();
    svgSelection.attr('viewBox', `0 0 ${width} ${height}`);

    // 1. 依資料夾篩選節點（指向非活躍資料夾的節點歸入未分類，與下拉計數一致）
    const filteredNodes: GraphNode[] = filteredSourceNodes.map((n) => ({ ...n }));

    if (filteredNodes.length === 0) {
      fitViewRef.current = null;
      return;
    }

    // 2. 嚴格防護孤兒連線，防禦 d3.forceLink 崩潰破圖
    const validNodeIdSet = new Set(filteredNodes.map((n) => n.id));
    const validLinks = (data.links || [])
      .filter((l) => {
        const sId = typeof l.source === 'object' ? (l.source as any).id : l.source;
        const tId = typeof l.target === 'object' ? (l.target as any).id : l.target;
        return sId !== tId && validNodeIdSet.has(sId) && validNodeIdSet.has(tId);
      })
      .map((l) => ({
        source: typeof l.source === 'object' ? (l.source as any).id : l.source,
        target: typeof l.target === 'object' ? (l.target as any).id : l.target,
        label: l.label,
      }));

    // 3. 預計算 1-hop 鄰居集合（adjacencyMap）與連線度數（degreeMap）
    const adjacencyMap = new Map<string, Set<string>>();
    const degreeMap = new Map<string, number>();
    for (const n of filteredNodes) {
      adjacencyMap.set(n.id, new Set([n.id]));
      degreeMap.set(n.id, 0);
    }
    for (const l of validLinks) {
      adjacencyMap.get(l.source)?.add(l.target);
      adjacencyMap.get(l.target)?.add(l.source);
      degreeMap.set(l.source, (degreeMap.get(l.source) || 0) + 1);
      degreeMap.set(l.target, (degreeMap.get(l.target) || 0) + 1);
    }

    // 依連線度數動態計算節點半徑（當前文件略大並配柔和光環）
    const getNodeRadius = (nodeId: string): number => {
      const deg = degreeMap.get(nodeId) || 0;
      const base = 7.5 + Math.sqrt(deg) * 2.5;
      if (nodeId === currentDocId) {
        return Math.min(20, Math.max(11.5, base + 2.5));
      }
      return Math.min(17.5, base);
    };

    const getPaletteForNode = (n: GraphNode): number => {
      const fId = n.folderId && folderNameMap.has(n.folderId) ? n.folderId : '';
      return getFolderPaletteIndex(fId);
    };

    const g = svgSelection.append('g').attr('class', 'nraft-graph-viewport');

    // Zoom 平移縮放
    const zoom = d3
      .zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.25, 4])
      .on('zoom', (event) => {
        if (event.sourceEvent) {
          userInteractedRef.current = true;
        }
        g.attr('transform', event.transform);
        const nextPct = Math.round((event.transform?.k || 1) * 100);
        setZoomPercent((prev) => (prev === nextPct ? prev : nextPct));
      });
    zoomBehaviorRef.current = zoom;
    svgSelection.call(zoom);

    // 力導向模擬配置（含柔和向心引力與隨節點半徑調整的防重疊碰撞半徑）
    const simulation = d3
      .forceSimulation(filteredNodes as any)
      .force('link', d3.forceLink(validLinks).id((d: any) => d.id).distance(142))
      .force('charge', d3.forceManyBody().strength(-340))
      .force('center', d3.forceCenter(width / 2, height / 2))
      .force('x', d3.forceX(width / 2).strength(0.055))
      .force('y', d3.forceY(height / 2).strength(0.055))
      .force(
        'collide',
        d3.forceCollide<any>().radius((d) => getNodeRadius(d.id) + 38)
      );

    // 箭頭 marker（常態與 Hover 1-hop 聚焦高亮各一組，使用實例獨立 ID 避免 DOM 衝突）
    const arrowId = arrowIdRef.current!;
    const activeArrowId = `${arrowId}-active`;
    const defs = svgSelection.append('defs');

    defs
      .append('marker')
      .attr('id', arrowId)
      .attr('viewBox', '0 -5 10 10')
      .attr('refX', 8)
      .attr('refY', 0)
      .attr('markerWidth', 5.5)
      .attr('markerHeight', 5.5)
      .attr('orient', 'auto')
      .append('path')
      .attr('class', 'nraft-graph-arrow-path')
      .attr('d', 'M0,-4.5L9.5,0L0,4.5Z');

    defs
      .append('marker')
      .attr('id', activeArrowId)
      .attr('viewBox', '0 -5 10 10')
      .attr('refX', 8)
      .attr('refY', 0)
      .attr('markerWidth', 6)
      .attr('markerHeight', 6)
      .attr('orient', 'auto')
      .append('path')
      .attr('class', 'nraft-graph-arrow-path nraft-graph-arrow-path--active')
      .attr('d', 'M0,-4.5L9.5,0L0,4.5Z');

    // 繪製微弧二次貝茲曲線連線（<path class="nraft-graph-link">）
    const link = g
      .append('g')
      .attr('class', 'links')
      .selectAll('path')
      .data(validLinks)
      .enter()
      .append('path')
      .attr('class', 'nraft-graph-link')
      .attr('fill', 'none')
      .attr('stroke-width', 1.65)
      .attr('marker-end', `url(#${arrowId})`);

    let isDragging = false;
    let hoveredId: string | null = null;

    const applyFocusState = (focusId: string | null) => {
      if (!focusId) {
        node
          .classed('is-highlighted', false)
          .classed('is-dimmed', false)
          .classed('is-hovered', false);
        link
          .classed('is-highlighted', false)
          .classed('is-dimmed', false)
          .attr('marker-end', `url(#${arrowId})`);
        return;
      }

      const neighbors = adjacencyMap.get(focusId) || new Set([focusId]);
      node
        .classed('is-hovered', (n: any) => n.id === focusId)
        .classed('is-highlighted', (n: any) => neighbors.has(n.id))
        .classed('is-dimmed', (n: any) => !neighbors.has(n.id));

      link
        .classed('is-highlighted', (l: any) => {
          const sId = typeof l.source === 'object' ? l.source.id : l.source;
          const tId = typeof l.target === 'object' ? l.target.id : l.target;
          return sId === focusId || tId === focusId;
        })
        .classed('is-dimmed', (l: any) => {
          const sId = typeof l.source === 'object' ? l.source.id : l.source;
          const tId = typeof l.target === 'object' ? l.target.id : l.target;
          return sId !== focusId && tId !== focusId;
        })
        .attr('marker-end', (l: any) => {
          const sId = typeof l.source === 'object' ? l.source.id : l.source;
          const tId = typeof l.target === 'object' ? l.target.id : l.target;
          return sId === focusId || tId === focusId
            ? `url(#${activeArrowId})`
            : `url(#${arrowId})`;
        });
    };

    // 繪製節點群組
    const node = g
      .append('g')
      .attr('class', 'nodes')
      .selectAll('g')
      .data(filteredNodes)
      .enter()
      .append('g')
      .attr('class', (d: any) => {
        const pIdx = getPaletteForNode(d);
        const curCls = d.id === currentDocId ? ' nraft-graph-node--current' : '';
        return `nraft-graph-node nraft-graph-node--p${pIdx}${curCls}`;
      })
      .attr('data-palette', (d: any) => String(getPaletteForNode(d)))
      .style('cursor', 'pointer')
      .on('click', (_, d: any) => {
        onNodeClickRef.current(d.id);
      })
      .on('mouseenter', (event, d: any) => {
        hoveredId = d.id;
        applyFocusState(d.id);
        if (!canvasRef.current) return;
        const [x, y] = d3.pointer(event, canvasRef.current);
        showTooltip(d, x, y, getPaletteForNode(d), degreeMap.get(d.id) || 0);
      })
      .on('mousemove', (event, d: any) => {
        if (isDragging || hoveredId !== d.id || !canvasRef.current) return;
        const [x, y] = d3.pointer(event, canvasRef.current);
        showTooltip(d, x, y, getPaletteForNode(d), degreeMap.get(d.id) || 0);
      })
      .on('mouseleave', () => {
        hoveredId = null;
        if (!isDragging) {
          applyFocusState(null);
        }
        hideTooltip();
      })
      .call(
        d3
          .drag<any, any>()
          .on('start', (event, d) => {
            isDragging = true;
            hideTooltip();
            applyFocusState(d.id);
            if (!event.active) simulation.alphaTarget(0.3).restart();
            d.fx = d.x;
            d.fy = d.y;
          })
          .on('drag', (event, d) => {
            userInteractedRef.current = true;
            d.fx = event.x;
            d.fy = event.y;
          })
          .on('end', (event, d) => {
            isDragging = false;
            if (!event.active) simulation.alphaTarget(0);
            d.fx = null;
            d.fy = null;
            applyFocusState(hoveredId);
          })
      );

    // 原生無障礙完整標題 Tooltip
    node.append('title').text((d: any) => d.title || '未命名');

    // 當前文件柔和光環（位於主圓之下）
    node
      .filter((d: any) => d.id === currentDocId)
      .append('circle')
      .attr('class', 'nraft-graph-node-halo')
      .attr('r', (d: any) => getNodeRadius(d.id) + 7);

    // 節點圓形（半徑隨連線度數動態成長，填色透過 CSS --graph-palette-0..5）
    node
      .append('circle')
      .attr('class', (d: any) =>
        `nraft-graph-node-circle ${d.id === currentDocId ? 'nraft-graph-node-circle--current' : ''}`
      )
      .attr('r', (d: any) => getNodeRadius(d.id))
      .attr('stroke-width', 2.4);

    // 節點截斷文字標籤（完整標題由 Hover Tooltip 與 <title> 顯示）
    node
      .append('text')
      .attr('class', (d: any) =>
        `nraft-graph-node-label ${d.id === currentDocId ? 'nraft-graph-node-label--current' : ''}`
      )
      .text((d: any) => truncateGraphLabel(d.title, 22))
      .attr('x', (d: any) => getNodeRadius(d.id) + 7)
      .attr('y', 4)
      .attr('font-size', '12.5px')
      .attr('font-weight', (d: any) => (d.id === currentDocId ? 600 : 500));

    const buildCurvedLinkPath = (d: any): string => {
      const sx = d.source?.x ?? 0;
      const sy = d.source?.y ?? 0;
      const tx = d.target?.x ?? 0;
      const ty = d.target?.y ?? 0;
      const dx = tx - sx;
      const dy = ty - sy;
      const dist = Math.hypot(dx, dy);
      if (dist < 1) {
        return `M${sx},${sy}L${tx},${ty}`;
      }

      // 沿法向量取微弧控制點，雙向邊會自然朝兩側對稱展開
      const mx = (sx + tx) / 2;
      const my = (sy + ty) / 2;
      const curveOffset = Math.min(30, dist * 0.12);
      const cx = mx - (dy / dist) * curveOffset;
      const cy = my + (dx / dist) * curveOffset;

      // 沿控制點 -> 終點方向內縮目標節點半徑，讓箭頭精準貼合不同大小之圓緣
      const targetId = typeof d.target === 'object' ? d.target.id : d.target;
      const targetPad = getNodeRadius(targetId) + 4;
      const endDx = tx - cx;
      const endDy = ty - cy;
      const endDist = Math.hypot(endDx, endDy) || 1;
      const ex = endDist > targetPad ? tx - (endDx / endDist) * targetPad : tx;
      const ey = endDist > targetPad ? ty - (endDy / endDist) * targetPad : ty;

      return `M${sx},${sy}Q${cx},${cy} ${ex},${ey}`;
    };

    const updatePositions = () => {
      link.attr('d', buildCurvedLinkPath);
      node.attr('transform', (d: any) => `translate(${d.x},${d.y})`);
    };

    const fitToView = (animate = false) => {
      const xs = filteredNodes.map((n: any) => n.x).filter((v) => typeof v === 'number' && !isNaN(v));
      const ys = filteredNodes.map((n: any) => n.y).filter((v) => typeof v === 'number' && !isNaN(v));
      if (xs.length === 0 || ys.length === 0) return;

      const curW = viewportRef.current.width;
      const curH = viewportRef.current.height;
      const minX = Math.min(...xs) - 70;
      const maxX = Math.max(...xs) + 170;
      const minY = Math.min(...ys) - 68;
      const maxY = Math.max(...ys) + 68;

      const contentW = Math.max(120, maxX - minX);
      const contentH = Math.max(120, maxY - minY);
      const isCompactViewport = curW < 768;
      const sidePad = isCompactViewport ? 24 : 36;
      const topPad = isCompactViewport ? 64 : 36;
      const bottomPad = isCompactViewport ? 136 : 36;
      const rawAvailW = curW - sidePad * 2;
      const rawAvailH = curH - topPad - bottomPad;
      const availW = Math.max(120, rawAvailW);
      const availH = Math.max(120, rawAvailH);
      const scale = Math.min(1.25, Math.max(0.45, Math.min(availW / contentW, availH / contentH)));
      const midX = (minX + maxX) / 2;
      const midY = (minY + maxY) / 2;
      const safeCenterY = rawAvailH > 0 ? topPad + rawAvailH / 2 : curH / 2;
      const tx = curW / 2 - midX * scale;
      const ty = safeCenterY - midY * scale;
      const targetTransform = d3.zoomIdentity.translate(tx, ty).scale(scale);

      if (hasFittedRealSizeRef.current) {
        lastFitWidthRef.current = curW;
      }

      if (animate) {
        svgSelection.transition().duration(280).call(zoom.transform as any, targetTransform);
      } else {
        svgSelection.call(zoom.transform as any, targetTransform);
      }
    };

    fitViewRef.current = fitToView;

    // 預熱模擬若干步，讓初始呈現立即居中且不晃動
    if (filteredNodes.length === 1) {
      filteredNodes[0].x = width / 2;
      filteredNodes[0].y = height / 2;
      updatePositions();
      fitToView(false);
    } else {
      for (let i = 0; i < 90; i++) {
        simulation.tick();
      }
      updatePositions();
      fitToView(false);
    }

    simulation.on('tick', updatePositions);

    return () => {
      simulation.stop();
    };
  }, [filteredSourceNodes, data?.links, currentDocId, folderNameMap, showTooltip, hideTooltip]);

  const handleZoomBy = useCallback((factor: number) => {
    if (!svgRef.current || !zoomBehaviorRef.current) return;
    userInteractedRef.current = true;
    d3.select(svgRef.current).transition().duration(180).call(zoomBehaviorRef.current.scaleBy as any, factor);
  }, []);

  const handleFitView = useCallback(() => {
    userInteractedRef.current = false;
    fitViewRef.current?.(true);
  }, []);

  return (
    <div class="nraft-visual-container nraft-visual-container--graph" data-testid="knowledge-graph-view">
      {/* 透明浮層頂欄：左上毛玻璃 HUD 膠囊 */}
      <div class="nraft-visual-container__toolbar">
        <div class="nraft-visual-container__toolbar-left nraft-visual-hud-pill">
          <span class="nraft-visual-hud-pill__icon">
            <GraphIcon size={16} />
          </span>
          <span class="nraft-visual-container__title">知識圖譜</span>
          <span class="nraft-visual-hud-pill__divider" aria-hidden="true" />
          <label class="nraft-visual-container__filter">
            <span class="nraft-visual-container__filter-label">篩選</span>
            <span class="nraft-visual-container__select-wrap">
              <select
                class="nraft-visual-container__select"
                value={selectedFolder}
                aria-label="依資料夾篩選知識圖譜節點"
                onChange={(e) => setSelectedFolder((e.target as HTMLSelectElement).value)}
              >
                <option value="all">全工作區筆記 ({rawNodes.length})</option>
                {folderNodeCounts.uncategorized > 0 && (
                  <option value="__uncategorized__">未分類 ({folderNodeCounts.uncategorized})</option>
                )}
                {activeFolders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name} ({folderNodeCounts.counts.get(f.id) || 0})
                  </option>
                ))}
              </select>
              <ChevronDownIcon size={13} class="nraft-visual-container__select-caret" />
            </span>
          </label>
          <span class="nraft-visual-container__hint">懸停聚焦關聯・點擊開啟筆記</span>
        </div>
      </div>

      {/* 滿版淡點陣互動畫布 */}
      <div ref={canvasRef} class="nraft-visual-container__canvas">
        <svg ref={svgRef} class="nraft-visual-container__svg" width="100%" height="100%" />

        {isEmpty && (
          <div class="nraft-visual-empty-state" role="status" aria-live="polite">
            <p class="nraft-visual-empty-state__text">
              目前尚無筆記節點，點擊『+ 新增』開始建立關聯
            </p>
          </div>
        )}

        {/* 深淺色自適應毛玻璃 Tooltip（D3 直接操作 DOM，零 Preact 重繪） */}
        <div
          ref={tooltipRef}
          class="nraft-visual-container__tooltip"
          role="tooltip"
          aria-hidden="true"
        >
          <div class="nraft-visual-container__tooltip-head">
            <span ref={tooltipDotRef} class="nraft-visual-container__tooltip-dot" aria-hidden="true" />
            <strong ref={tooltipTitleRef} class="nraft-visual-container__tooltip-title" />
          </div>
          <div ref={tooltipMetaRef} class="nraft-visual-container__tooltip-meta" />
          <span ref={tooltipBodyRef} class="nraft-visual-container__tooltip-hint" />
        </div>
      </div>

      {/* 右下毛玻璃縮放控制膠囊 */}
      <div class="nraft-visual-container__controls nraft-visual-hud-pill nraft-visual-hud-pill--controls">
        <button
          type="button"
          class="nraft-visual-container__ctrl-btn"
          onClick={() => handleZoomBy(0.8)}
          title="縮小視圖"
          aria-label="縮小視圖"
        >
          −
        </button>
        <span class="nraft-visual-container__zoom-badge">{zoomPercent}%</span>
        <button
          type="button"
          class="nraft-visual-container__ctrl-btn"
          onClick={() => handleZoomBy(1.25)}
          title="放大視圖"
          aria-label="放大視圖"
        >
          +
        </button>
        <span class="nraft-visual-hud-pill__divider" aria-hidden="true" />
        <button
          type="button"
          class="nraft-visual-container__ctrl-btn nraft-visual-container__ctrl-btn--text"
          onClick={handleFitView}
          title="自動置中並適應視窗大小"
          aria-label="自動置中並適應視窗大小"
        >
          <MaximizeIcon size={13} />
          <span>適應畫面</span>
        </button>
      </div>
    </div>
  );
}
