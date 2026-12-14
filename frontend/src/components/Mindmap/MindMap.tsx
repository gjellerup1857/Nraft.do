import { h } from 'preact';
import { useEffect, useRef, useState, useCallback } from 'preact/hooks';
import * as d3 from 'd3';
import { MindmapNode } from '../../types';
import { truncateGraphLabel } from '../Graph/KnowledgeGraph';
import { MindmapIcon, MaximizeIcon } from '../Common/LineIcons';

interface MindMapProps {
  data: MindmapNode | null;
  onDocClick: (docId: string) => void;
}

type MindMapDensity = 'comfortable' | 'compact';

const BRANCH_PALETTE_SIZE = 6;
const DENSITY_NODE_SIZE: Record<MindMapDensity, [number, number]> = {
  comfortable: [52, 232],
  compact: [34, 184],
};

/**
 * 估算 SVG 標籤像素寬度（零 layout thrashing 且完全相容無 getBBox 之測試環境）
 */
function estimateSvgLabelWidth(text: string, fontSize = 13): number {
  let units = 0;
  for (const ch of Array.from(text)) {
    if (/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch)) {
      units += 1.02;
    } else if (/[A-ZMW@]/.test(ch)) {
      units += 0.72;
    } else if (/[il1.,:;!|() ]/.test(ch)) {
      units += 0.38;
    } else {
      units += 0.6;
    }
  }
  return Math.ceil(units * fontSize);
}

export function MindMap({ data, onDocClick }: MindMapProps) {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const tooltipTitleRef = useRef<HTMLElement | null>(null);
  const tooltipHintRef = useRef<HTMLSpanElement | null>(null);

  const zoomBehaviorRef = useRef<d3.ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const fitViewRef = useRef<((animate?: boolean) => void) | null>(null);
  const expandAllRef = useRef<(() => void) | null>(null);
  const applyDensityRef = useRef<((nextDensity: MindMapDensity) => void) | null>(null);
  const onDocClickRef = useRef(onDocClick);
  onDocClickRef.current = onDocClick;

  const [zoomPercent, setZoomPercent] = useState<number>(100);
  const [density, setDensity] = useState<MindMapDensity>('comfortable');
  const densityRef = useRef<MindMapDensity>(density);
  densityRef.current = density;

  const viewportRef = useRef<{ width: number; height: number }>({ width: 960, height: 640 });
  const hasFittedRealSizeRef = useRef<boolean>(false);
  const lastFitWidthRef = useRef<number>(0);
  const userInteractedRef = useRef<boolean>(false);

  const hideTooltip = useCallback(() => {
    const el = tooltipRef.current;
    if (!el) return;
    el.classList.remove('is-visible');
    el.setAttribute('aria-hidden', 'true');
  }, []);

  const showTooltip = useCallback((name: string, type: 'folder' | 'doc', x: number, y: number) => {
    const el = tooltipRef.current;
    if (!el) return;
    const curW = viewportRef.current.width;
    const curH = viewportRef.current.height;
    const isCompactViewport = curW < 768;
    const topMinY = isCompactViewport ? 64 : 14;
    const bottomReserve = isCompactViewport ? 150 : 88;
    const clampedX = Math.min(Math.max(14, x + 18), Math.max(14, curW - 268));
    const clampedY = Math.min(Math.max(topMinY, y + 18), Math.max(topMinY, curH - bottomReserve));

    el.style.left = `${clampedX}px`;
    el.style.top = `${clampedY}px`;
    if (tooltipTitleRef.current) {
      tooltipTitleRef.current.textContent = name || '未命名';
    }
    if (tooltipHintRef.current) {
      tooltipHintRef.current.textContent =
        type === 'doc' ? '點擊開啟此筆記' : '點擊折疊或展開此資料夾';
    }
    el.classList.add('is-visible');
    el.setAttribute('aria-hidden', 'false');
  }, []);

  // ResizeObserver 動態適配滿版容器尺寸（僅更新 viewBox，於未手動操作且寬度變動 > 48px 時自動重新置中，絕不銷毀樹狀折疊狀態）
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
        svgSel.select('.nraft-graph-empty-text').attr('x', nextW / 2).attr('y', nextH / 2);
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

  // 切換「寬鬆 / 緊湊」版型密度：僅更新 nodeSize 並重排，嚴格保留既有節點折疊狀態
  useEffect(() => {
    applyDensityRef.current?.(density);
  }, [density]);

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

    if (!data) {
      fitViewRef.current = null;
      expandAllRef.current = null;
      applyDensityRef.current = null;
      svgSelection
        .append('text')
        .attr('class', 'nraft-graph-empty-text')
        .attr('x', width / 2)
        .attr('y', height / 2)
        .attr('text-anchor', 'middle')
        .attr('font-size', '14px')
        .text('載入心智圖資料中...');
      return;
    }

    const g = svgSelection.append('g').attr('class', 'nraft-mindmap-viewport');
    const linksGroup = g.append('g').attr('class', 'nraft-mindmap-links');
    const nodesGroup = g.append('g').attr('class', 'nraft-mindmap-nodes');

    // 平移縮放支援（改由 zoom.transform 驅動，徹底消除初始偏移與拖曳跳動）
    const zoom = d3
      .zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.25, 3])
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

    const root = d3.hierarchy<any>(data);
    const treeLayout = d3.tree<any>().nodeSize(DENSITY_NODE_SIZE[densityRef.current]);

    const getNodeKey = (d: any): string => {
      if (d._stableKey) return d._stableKey;
      const rawId = d.data?.id;
      d._stableKey = rawId ? `${d.data?.type || 'folder'}:${rawId}` : 'mindmap-root';
      return d._stableKey;
    };

    // 預先錨定一級分支索引，確保折疊／展開時枝幹配色穩定不跳動
    const topBranchIndexMap = new Map<string, number>();
    (root.children || []).forEach((child, idx) => {
      topBranchIndexMap.set(getNodeKey(child), idx % BRANCH_PALETTE_SIZE);
    });

    const getBranchIndex = (d: any): number => {
      if (d.depth === 0) return -1;
      let cur = d;
      while (cur.parent && cur.depth > 1) {
        cur = cur.parent;
      }
      return topBranchIndexMap.get(getNodeKey(cur)) ?? 0;
    };

    const getNodeDisplayLabel = (d: any) => {
      const base = truncateGraphLabel(d.data.name || '未命名', 24);
      if (d._children && d._children.length > 0) {
        return `${base} (+${d._children.length})`;
      }
      return base;
    };

    const isPillNode = (d: any) => d.depth === 0 || d.data?.type !== 'doc';

    const fitTreeToView = (animate = false) => {
      const descendants = root.descendants();
      if (descendants.length === 0) return;

      const curW = viewportRef.current.width;
      const curH = viewportRef.current.height;
      // 水平樹狀圖中 d.y 為橫座標 X，d.x 為縱座標 Y
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const d of descendants) {
        const px = d.y || 0;
        const py = d.x || 0;
        const hasKids = Boolean(d.children || (d as any)._children || d.depth === 0);
        const leftPad = hasKids ? 180 : 32;
        const rightPad = hasKids ? 36 : 210;
        minX = Math.min(minX, px - leftPad);
        maxX = Math.max(maxX, px + rightPad);
        minY = Math.min(minY, py - 32);
        maxY = Math.max(maxY, py + 32);
      }

      const contentW = Math.max(180, maxX - minX);
      const contentH = Math.max(120, maxY - minY);
      const isCompactViewport = curW < 768;
      const sidePad = isCompactViewport ? 24 : 54;
      const topPad = isCompactViewport ? 64 : 54;
      const bottomPad = isCompactViewport ? 136 : 54;
      const rawAvailW = curW - sidePad * 2;
      const rawAvailH = curH - topPad - bottomPad;
      const availW = Math.max(120, rawAvailW);
      const availH = Math.max(120, rawAvailH);
      const scale = Math.min(1.15, Math.max(0.38, Math.min(availW / contentW, availH / contentH)));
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
        svgSelection.transition().duration(260).call(zoom.transform as any, targetTransform);
      } else {
        svgSelection.call(zoom.transform as any, targetTransform);
      }
    };

    const update = () => {
      treeLayout(root);

      const nodes = root.descendants();
      const links = root.links();

      // 1. 繪製柔和 Gemini 層級枝幹水平貝茲曲線（依深度漸細線寬）
      const link = linksGroup
        .selectAll<SVGPathElement, any>('path.link')
        .data(links, (d: any) => getNodeKey(d.target));

      link
        .enter()
        .append('path')
        .attr('fill', 'none')
        .merge(link as any)
        .attr('class', (d: any) => {
          const branchIdx = getBranchIndex(d.target);
          return `link nraft-mindmap-link nraft-mindmap-link--branch-${branchIdx}`;
        })
        .attr('stroke-width', (d: any) => {
          const depth = d.target?.depth ?? 1;
          if (depth <= 1) return 2.6;
          if (depth === 2) return 2.0;
          return 1.5;
        })
        .attr('d', d3.linkHorizontal<any, any>().x((d) => d.y).y((d) => d.x));

      link.exit().remove();

      // 2. 繪製節點群組（根節點與資料夾配圓角 Tonal 膠囊背景，文件為清爽輕節點）
      const node = nodesGroup
        .selectAll<SVGGElement, any>('g.node')
        .data(nodes, (d: any) => getNodeKey(d));

      const nodeEnter = node
        .enter()
        .append('g')
        .attr('transform', (d) => `translate(${d.y},${d.x})`)
        .style('cursor', 'pointer')
        .on('click', (_, d: any) => {
          if (d.data.type === 'doc') {
            onDocClickRef.current(d.data.id);
            return;
          }
          if (d.children) {
            d._children = d.children;
            d.children = null;
          } else if (d._children) {
            d.children = d._children;
            d._children = null;
          }
          update();
        })
        .on('mouseenter', (event, d: any) => {
          if (!canvasRef.current) return;
          const [x, y] = d3.pointer(event, canvasRef.current);
          showTooltip(d.data.name || '未命名', d.data.type === 'doc' ? 'doc' : 'folder', x, y);
        })
        .on('mousemove', (event, d: any) => {
          if (!canvasRef.current) return;
          const [x, y] = d3.pointer(event, canvasRef.current);
          showTooltip(d.data.name || '未命名', d.data.type === 'doc' ? 'doc' : 'folder', x, y);
        })
        .on('mouseleave', () => hideTooltip());

      nodeEnter.append('title').text((d: any) => d.data.name || '未命名');

      // 根節點與資料夾節點：圓角 Tonal 膠囊背景（rx="14" ry="14"）
      nodeEnter
        .filter((d: any) => isPillNode(d))
        .append('rect')
        .attr('class', 'nraft-mindmap-pill')
        .attr('rx', 14)
        .attr('ry', 14);

      nodeEnter
        .append('circle')
        .attr('class', 'nraft-mindmap-circle')
        .attr('stroke-width', 2);

      nodeEnter
        .append('text')
        .attr('class', 'nraft-mindmap-label')
        .attr('dy', '0.33em');

      const nodeMerged = nodeEnter.merge(node as any);
      nodeMerged
        .attr('class', (d: any) => {
          const typeCls = `nraft-mindmap-node--${d.data.type || 'folder'}`;
          const branchIdx = getBranchIndex(d);
          const branchCls =
            d.depth === 0 ? 'nraft-mindmap-node--root' : `nraft-mindmap-node--branch-${branchIdx}`;
          const collapsedCls = d._children && d._children.length > 0 ? ' nraft-mindmap-node--collapsed' : '';
          return `node nraft-mindmap-node ${typeCls} ${branchCls}${collapsedCls}`;
        })
        .attr('transform', (d: any) => `translate(${d.y},${d.x})`);

      // 更新膠囊背景幾何（含折疊後 (+N) 寬度即時自適應）
      nodeMerged.each(function (d: any) {
        if (!isPillNode(d)) return;
        const pillSel = d3.select(this).select<SVGRectElement>('rect.nraft-mindmap-pill');
        if (pillSel.empty()) return;
        const isRoot = d.depth === 0;
        const hasLeftLabel = Boolean(d.children || d._children || isRoot);
        const labelText = getNodeDisplayLabel(d);
        const fontSize = isRoot ? 13.5 : 13;
        const labelW = estimateSvgLabelWidth(labelText, fontSize);
        const pillH = isRoot ? 32 : 28;
        const pillW = Math.max(66, labelW + 40);
        const pillX = hasLeftLabel ? -(pillW - 14) : -14;

        pillSel
          .attr('x', pillX)
          .attr('y', -pillH / 2)
          .attr('width', pillW)
          .attr('height', pillH)
          .attr('rx', 14)
          .attr('ry', 14);
      });

      nodeMerged
        .select('circle.nraft-mindmap-circle')
        .attr('r', (d: any) => (d.depth === 0 ? 6 : d.data.type === 'doc' ? 5.2 : 5.5))
        .attr('class', (d: any) => {
          if (d.data.type === 'doc') return 'nraft-mindmap-circle nraft-mindmap-circle--doc';
          return d._children
            ? 'nraft-mindmap-circle nraft-mindmap-circle--collapsed'
            : 'nraft-mindmap-circle nraft-mindmap-circle--folder';
        });

      nodeMerged
        .select('text.nraft-mindmap-label')
        .attr('x', (d: any) => (d.children || d._children || d.depth === 0 ? -14 : 14))
        .attr('text-anchor', (d: any) => (d.children || d._children || d.depth === 0 ? 'end' : 'start'))
        .attr('font-size', (d: any) => (d.depth === 0 ? '13.5px' : '13px'))
        .attr('font-weight', (d: any) => (d.depth <= 1 ? 600 : 500))
        .text((d: any) => getNodeDisplayLabel(d));

      node.exit().remove();
    };

    fitViewRef.current = fitTreeToView;
    applyDensityRef.current = (nextDensity: MindMapDensity) => {
      treeLayout.nodeSize(DENSITY_NODE_SIZE[nextDensity]);
      update();
      fitTreeToView(true);
    };
    expandAllRef.current = () => {
      const expandRecursive = (n: any) => {
        if (n._children) {
          n.children = n._children;
          n._children = null;
        }
        if (n.children) {
          n.children.forEach(expandRecursive);
        }
      };
      expandRecursive(root);
      update();
      fitTreeToView(true);
    };

    update();
    fitTreeToView(false);
  }, [data, showTooltip, hideTooltip]);

  const handleZoomBy = useCallback((factor: number) => {
    if (!svgRef.current || !zoomBehaviorRef.current) return;
    userInteractedRef.current = true;
    d3.select(svgRef.current).transition().duration(180).call(zoomBehaviorRef.current.scaleBy as any, factor);
  }, []);

  const handleFitView = useCallback(() => {
    userInteractedRef.current = false;
    fitViewRef.current?.(true);
  }, []);

  const handleExpandAll = useCallback(() => {
    expandAllRef.current?.();
  }, []);

  return (
    <div class="nraft-visual-container nraft-visual-container--mindmap" data-testid="mindmap-view">
      {/* 透明浮層頂欄：左上毛玻璃 HUD 膠囊 */}
      <div class="nraft-visual-container__toolbar">
        <div class="nraft-visual-container__toolbar-left nraft-visual-hud-pill">
          <span class="nraft-visual-hud-pill__icon">
            <MindmapIcon size={16} />
          </span>
          <span class="nraft-visual-container__title">層級心智導圖</span>
          <span class="nraft-visual-hud-pill__divider" aria-hidden="true" />
          <div class="nraft-visual-density-toggle" role="group" aria-label="心智圖版型密度">
            <button
              type="button"
              class={`nraft-visual-density-toggle__btn ${density === 'comfortable' ? 'is-active' : ''}`}
              aria-pressed={density === 'comfortable'}
              onClick={() => setDensity('comfortable')}
              title="切換為寬鬆版型"
            >
              寬鬆
            </button>
            <button
              type="button"
              class={`nraft-visual-density-toggle__btn ${density === 'compact' ? 'is-active' : ''}`}
              aria-pressed={density === 'compact'}
              onClick={() => setDensity('compact')}
              title="切換為緊湊版型"
            >
              緊湊
            </button>
          </div>
          <button
            type="button"
            class="nraft-visual-container__ctrl-btn nraft-visual-container__ctrl-btn--text"
            onClick={handleExpandAll}
            title="展開所有資料夾分支"
          >
            全部展開
          </button>
          <span class="nraft-visual-container__hint">點擊資料夾折疊・點擊筆記開啟</span>
        </div>
      </div>

      {/* 滿版淡點陣互動畫布 */}
      <div ref={canvasRef} class="nraft-visual-container__canvas">
        <svg ref={svgRef} class="nraft-visual-container__svg" width="100%" height="100%" />

        {/* 深淺色自適應毛玻璃 Tooltip */}
        <div
          ref={tooltipRef}
          class="nraft-visual-container__tooltip"
          role="tooltip"
          aria-hidden="true"
        >
          <strong ref={tooltipTitleRef} class="nraft-visual-container__tooltip-title" />
          <span ref={tooltipHintRef} class="nraft-visual-container__tooltip-hint" />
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
