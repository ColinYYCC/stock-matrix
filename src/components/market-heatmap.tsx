"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  Loader2,
  X,
  PanelLeftOpen,
} from "lucide-react";
import { toast } from "sonner";

import { Sidebar } from "@/components/sidebar";
import { Inspector, type InspectorStyle } from "@/components/inspector";
import { MobileStockSheet } from "@/components/mobile-stock-sheet";
import { ColorLegend } from "@/components/color-legend";
import { cn } from "@/lib/utils";
import { clamp } from "@/lib/format";
import { flatThreshold, summarizeStocks } from "@/lib/market-stats";
import { heatmapCanvasThemes } from "@/lib/canvas-render";
import { boardWeightedChange, computeHeatmapLayout, computeLayoutHidingUnreadable } from "@/lib/heatmap-layout";
import { getMessages } from "@/lib/i18n";
import { useHeatmapData, tradingRefreshIntervalMs, idleRefreshIntervalMs } from "@/hooks/use-heatmap-data";
import { useQuoteRefreshWindow, useTradingHours } from "@/hooks/use-trading-hours";
import { useIsMobile } from "@/hooks/use-is-mobile";
import {
  clampOffset,
  useCanvasInteraction,
  MIN_ZOOM,
  MAX_ZOOM,
} from "@/hooks/use-canvas-interaction";
import { useCanvasRenderer } from "@/hooks/use-canvas-renderer";
import { useTouchGestures } from "@/hooks/use-touch-gestures";
import { useUrlState } from "@/hooks/use-url-state";
import {
  allBoardsValue,
  allTrendsValue,
  fallingOnlyValue,
  risingOnlyValue,
  type BoardRect,
  type DisplayMode,
  type HeatmapPeriodKey,
  type LabelSizeMode,
  type Locale,
  type MarketKey,
  type PriceColorMode,
  type StockRect,
  type SubBoardRect,
  type TreemapResponse,
  type ViewState,
} from "@/types/heatmap";
import { SettingsDrawer, type SettingsTab } from "@/components/settings-drawer";
import { useDesignStyle } from "@/hooks/use-design-style";

// ============ 常量 ============

// ============ 工具函数 ============

/** 把股票代码 "600519.SH" 转成雪球格式 "SH600519" */
function toXueqiuSymbol(code: string) {
  const [symbol, market] = code.split(".");
  return `${market}${symbol}`;
}

// ============ 加载状态遮罩 ============

/** 加载中的骨架屏 */
function HeatmapLoadingOverlay({ displayMode, locale }: { displayMode: DisplayMode; locale: Locale }) {
  const isLightMode = displayMode === "light";
  const messages = getMessages(locale).heatmap;
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={cn(
        "absolute inset-0 z-overlay flex flex-col items-center justify-center gap-4 backdrop-blur-[10px]",
        isLightMode ? "bg-slate-50/92" : "bg-[#0a0d12]/92"
      )}
    >
      <div className="flex items-center gap-3">
        <Loader2 className="size-5 shrink-0 animate-spin text-brand" aria-hidden />
        <span className="text-[14px] font-semibold tracking-tight sm:text-base">{messages.loading}</span>
      </div>
    </div>
  );
}

// ============ 主组件 ============

/**
 * 股市矩阵主组件
 *
 * 负责状态管理、数据拉取、Canvas 绘制、交互事件处理。
 * 使用拆分后的子组件（Sidebar、Inspector、ColorLegend）来渲染 UI。
 */
export function MarketHeatmap({ locale }: { locale: Locale }) {
  // ============ Refs ============
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const inspectorListRef = useRef<HTMLDivElement | null>(null);

  // ============ 基础状态 ============
  // 语言由服务端固定传入（当前仅中文），getMessages 返回同一对象引用，可安全作为依赖
  const messages = getMessages(locale).heatmap;
  const [preferencesReady, setPreferencesReady] = useState(false);
  const [displayMode, setDisplayMode] = useState<DisplayMode>("dark");
  const [priceColorMode, setPriceColorMode] = useState<PriceColorMode>("red-rise");
  // 隐藏无字色块：主视图剔除"放不下名字"的色块（默认开，设备偏好走 localStorage）
  const [hideUnreadableTiles, setHideUnreadableTiles] = useState(true);
  // 色块文字：字号档位与价格行开关（设备偏好走 localStorage；默认大字，可读性优先）
  const [labelSizeMode, setLabelSizeMode] = useState<LabelSizeMode>("roomy");
  const [showPrice, setShowPrice] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("appearance");
  const { designStyle, setDesignStyle } = useDesignStyle();

  // ============ 数据状态 ============
  const [market, setMarket] = useState<MarketKey>("all");
  const [period, setPeriod] = useState<HeatmapPeriodKey>("day");
  const [boardFilter, setBoardFilter] = useState(allBoardsValue);
  const [subBoardFilter, setSubBoardFilter] = useState<string | null>(null);
  const [trendFilter, setTrendFilter] = useState(allTrendsValue);

  // ============ 交互状态 ============
  const [canvasSize, setCanvasSize] = useState({ width: 1200, height: 760 });
  const [view, setView] = useState<ViewState>({ scale: 1, x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [sharePending, setSharePending] = useState(false);

  const [hoveredStockCode, setHoveredStockCode] = useState<string | null>(null);
  const [hoveredBoardName, setHoveredBoardName] = useState<string | null>(null);
  const [hoveredBoardTitleName, setHoveredBoardTitleName] = useState<string | null>(null);
  const [hoveredSubBoardName, setHoveredSubBoardName] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [selectedStockCode, setSelectedStockCode] = useState<string | null>(null);
  const [selectedBoardName, setSelectedBoardName] = useState<string | null>(null);
  const [selectedSubBoardName, setSelectedSubBoardName] = useState<string | null>(null);

  // ============ 派生值 ============
  const isLightMode = displayMode === "light";
  const isIOS26 = designStyle === "ios26";
  const isMobile = useIsMobile();
  // Canvas 配色跟皮肤走：ios26 暗色与页面背景同色温（P1-12），classic 保持原紫色底
  const heatmapCanvasTheme = heatmapCanvasThemes[designStyle][displayMode];

  const activeStockCode = isMobile ? selectedStockCode : hoveredStockCode;
  const activeBoardName = isMobile ? selectedBoardName : hoveredBoardName;
  const activeSubBoardName = isMobile ? selectedSubBoardName : hoveredSubBoardName;

  // ============ Refs for layout ============
  const lastStockRectsRef = useRef<StockRect[]>([]);
  const lastBoardRectsRef = useRef<BoardRect[]>([]);
  const lastSubBoardRectsRef = useRef<SubBoardRect[]>([]);

  // ============ 交互 Hook ============
  const { toWorldPoint, pickFunctions, dragStateRef, touchStateRef } = useCanvasInteraction({
    view,
    stockRectsRef: lastStockRectsRef,
    boardRectsRef: lastBoardRectsRef,
    subBoardRectsRef: lastSubBoardRectsRef,
  });

  // ============ 加载用户偏好设置 ============
  useEffect(() => {
    try {
      const storedDisplayMode = window.localStorage.getItem("stock-matrix-display-mode");
      const storedPriceColor = window.localStorage.getItem("stock-matrix-price-color");
      if (storedDisplayMode === "dark" || storedDisplayMode === "light") setDisplayMode(storedDisplayMode);
      if (storedPriceColor === "red-rise" || storedPriceColor === "green-rise") setPriceColorMode(storedPriceColor);
      const storedHideUnreadable = window.localStorage.getItem("stock-matrix-hide-unreadable");
      if (storedHideUnreadable === "true") setHideUnreadableTiles(true);
      if (storedHideUnreadable === "false") setHideUnreadableTiles(false);
      const storedLabelSize = window.localStorage.getItem("stock-matrix-label-size");
      if (storedLabelSize === "compact" || storedLabelSize === "standard" || storedLabelSize === "roomy") {
        setLabelSizeMode(storedLabelSize);
      }
      const storedShowPrice = window.localStorage.getItem("stock-matrix-show-price");
      if (storedShowPrice === "true") setShowPrice(true);
      if (storedShowPrice === "false") setShowPrice(false);
    } catch { /* 偏好设置是可选的 */ } finally {
      setPreferencesReady(true);
    }
  }, []);

  useEffect(() => {
    if (!preferencesReady) return;
    const isDark = displayMode === "dark";
    document.documentElement.classList.toggle("dark", isDark);
    document.documentElement.style.colorScheme = isDark ? "dark" : "light";
    try { window.localStorage.setItem("stock-matrix-display-mode", displayMode); } catch { /* 可选 */ }
  }, [displayMode, preferencesReady]);

  useEffect(() => {
    if (!preferencesReady) return;
    try { window.localStorage.setItem("stock-matrix-price-color", priceColorMode); } catch { /* 可选 */ }
  }, [preferencesReady, priceColorMode]);

  useEffect(() => {
    if (!preferencesReady) return;
    try { window.localStorage.setItem("stock-matrix-hide-unreadable", String(hideUnreadableTiles)); } catch { /* 可选 */ }
  }, [preferencesReady, hideUnreadableTiles]);

  useEffect(() => {
    if (!preferencesReady) return;
    try { window.localStorage.setItem("stock-matrix-label-size", labelSizeMode); } catch { /* 可选 */ }
  }, [preferencesReady, labelSizeMode]);

  useEffect(() => {
    if (!preferencesReady) return;
    try { window.localStorage.setItem("stock-matrix-show-price", String(showPrice)); } catch { /* 可选 */ }
  }, [preferencesReady, showPrice]);

  // ============ URL 状态同步（P1-9：分享链接 / 刷新后保持视图） ============
  // 视图状态（市场/周期/板块/子板块/涨跌筛选）进 URL；显示模式等设备偏好仍走 localStorage。
  // 恢复与写回的规矩整体在 use-url-state 里；urlReady 作门闩：恢复完成前不发数据请求
  const urlReady = useUrlState({
    market,
    period,
    boardFilter,
    subBoardFilter,
    trendFilter,
    setMarket,
    setPeriod,
    setBoardFilter,
    setSubBoardFilter,
    setTrendFilter,
  });

  // ============ 尺寸监听 ============
  const refreshSize = useCallback(() => {
    const target = viewportRef.current;
    if (!target) return;
    const nextWidth = Math.max(1, Math.floor(target.clientWidth));
    const nextHeight = Math.max(1, Math.floor(target.clientHeight));
    setCanvasSize((current) => {
      if (current.width === nextWidth && current.height === nextHeight) return current;
      return { width: nextWidth, height: nextHeight };
    });
  }, []);

  useEffect(() => {
    refreshSize();
    const target = viewportRef.current;
    const resizeObserver = target && typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => refreshSize()) : null;
    if (resizeObserver && target) resizeObserver.observe(target);
    window.addEventListener("resize", refreshSize, { passive: true });
    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener("resize", refreshSize);
    };
  }, [refreshSize]);

  useEffect(() => { refreshSize(); }, [isFullscreen, refreshSize]);

  useEffect(() => {
    document.documentElement.classList.add("matrix-page-active");
    document.body.classList.add("matrix-page-active");
    return () => {
      document.documentElement.classList.remove("matrix-page-active");
      document.body.classList.remove("matrix-page-active");
    };
  }, []);

  // ============ 数据收发 ============
  // 交易时段 60 秒刷新，盘前/午休 5 分钟低频刷新；收盘后到下个交易日 09:10
  // 完全停轮询，只显示封存的收盘快照。首屏加载和切换市场/周期仍正常请求。
  // 收发规矩（重试/门闩/新旧仲裁/轮询）集中在 useHeatmapData，组件只消费数据
  const isTrading = useTradingHours();
  const shouldRefresh = useQuoteRefreshWindow();
  const { treemapData, marketSummaries, loading, error, updatedAt } = useHeatmapData({
    market,
    period,
    urlReady,
    pollIntervalMs: isTrading ? tradingRefreshIntervalMs : idleRefreshIntervalMs,
    pollingEnabled: shouldRefresh,
    loadErrorMessage: messages.errorLoad,
    onReloadStart: useCallback(() => {
      setHoveredStockCode(null);
      setHoveredBoardName(null);
      setHoveredBoardTitleName(null);
      setHoveredSubBoardName(null);
      setSelectedStockCode(null);
      setSelectedBoardName(null);
      setSelectedSubBoardName(null);
    }, []),
  });

  // ============ 筛选 ============
  useEffect(() => {
    if (!treemapData || boardFilter === allBoardsValue) return;
    if (!treemapData.nodes.some((node) => node.name === boardFilter)) setBoardFilter(allBoardsValue);
  }, [boardFilter, treemapData]);

  // 子板块筛选失效保护：市场范围或板块切换后，如果当前范围内已没有该子板块的股票，则重置
  useEffect(() => {
    if (!subBoardFilter || !treemapData) return;
    // 主板（全部板块）下在整个市场里找；选定板块时只在该板块里找
    const candidateBoards = boardFilter === allBoardsValue
      ? treemapData.nodes
      : treemapData.nodes.filter((node) => node.name === boardFilter);
    const exists = candidateBoards.some((board) =>
      board.children.some((stock) => (stock.subBoardName || stock.boardName) === subBoardFilter)
    );
    if (!exists) setSubBoardFilter(null);
  }, [boardFilter, subBoardFilter, treemapData]);

  useEffect(() => {
    setHoveredStockCode(null);
    setHoveredBoardName(null);
    setHoveredBoardTitleName(null);
    setHoveredSubBoardName(null);
    setSelectedStockCode(null);
    setSelectedBoardName(null);
    setSelectedSubBoardName(null);
    setSubBoardFilter(null);
    setView({ scale: 1, x: 0, y: 0 });
  }, [boardFilter, trendFilter]);

  // ============ 视图偏移修正 ============
  useEffect(() => {
    setView((current) => {
      if (current.scale <= 1) return current.x === 0 && current.y === 0 ? current : { scale: 1, x: 0, y: 0 };
      const nextOffset = clampOffset(canvasSize.width, canvasSize.height, current.scale, current.x, current.y);
      if (nextOffset.x === current.x && nextOffset.y === current.y) return current;
      return { ...current, x: nextOffset.x, y: nextOffset.y };
    });
  }, [canvasSize.height, canvasSize.width]);

  // ============ 筛选后的 treemap 数据（不依赖实时行情，用 API 快照值做筛选） ============
  // 性能优化：筛选逻辑只用 stock.changePct（API 快照），不用实时 quotes
  // 这样行情刷新不会触发筛选重算，进而不会触发位置重算
  const visibleTreemapData = useMemo<TreemapResponse | null>(() => {
    if (!treemapData) return treemapData;

    let result = treemapData;

    // 板块筛选
    if (boardFilter !== allBoardsValue) {
      const selectedBoard = result.nodes.find((node) => node.name === boardFilter);
      if (selectedBoard) {
        result = {
          ...result,
          stockCount: selectedBoard.stockCount,
          boardCount: 1,
          // 注意：turnoverPreviousAmount 和 turnoverDelta 保留原始值，
          // 非全市场范围下为 null（服务端 NaN 经 JSON 序列化所致），前端显示"无对比"而非误显示"持平"
          summary: { ...result.summary, ...summarizeStocks(selectedBoard.children), indexChangePct: boardWeightedChange(selectedBoard.children) },
          nodes: [selectedBoard],
        };
      }
    }

    // 子板块筛选：
    // - 选定大板块时：在该板块内只保留该子板块的股票（原有行为）；
    // - 主板（全部板块）下也允许直接筛选：把全市场该子板块的股票聚成单个板块展示，
    //   主视图双击二级板块标题即可直达，无需先进入大板块
    if (subBoardFilter) {
      const matchSubBoard = (stock: { boardName: string; subBoardName: string }) =>
        (stock.subBoardName || stock.boardName) === subBoardFilter;

      if (boardFilter !== allBoardsValue) {
        const board = result.nodes.find((node) => node.name === boardFilter);
        if (board) {
          const subChildren = board.children.filter(matchSubBoard);
          if (subChildren.length > 0) {
            const subBoardNode = {
              ...board,
              children: subChildren,
              stockCount: subChildren.length,
              value: subChildren.reduce((sum, stock) => sum + stock.value, 0),
            };
            result = {
              ...result,
              stockCount: subChildren.length,
              boardCount: 1,
              summary: { ...result.summary, ...summarizeStocks(subChildren), indexChangePct: boardWeightedChange(subChildren) },
              nodes: [subBoardNode],
            };
          }
        }
      } else {
        const collected = result.nodes.flatMap((board) => board.children.filter(matchSubBoard));
        if (collected.length > 0) {
          result = {
            ...result,
            stockCount: collected.length,
            boardCount: 1,
            summary: { ...result.summary, ...summarizeStocks(collected), indexChangePct: boardWeightedChange(collected) },
            nodes: [{
              // code 仅用作前端 key，子板块名可直接充当（板块名是中文，不会与 8 位哈希码冲突）
              code: subBoardFilter,
              // 一级标题用父板块名（如"贵金属"→"资源周期"），与"先进大板块再筛子板块"路径的
              // 标题保持一致；否则画布会画出"小金属/小金属"两条重复标题。
              // 同一子板块的股票同属一个父板块，取第一只股票的 boardName 即可
              name: collected[0].boardName,
              value: collected.reduce((sum, stock) => sum + stock.value, 0),
              stockCount: collected.length,
              children: collected,
            }],
          };
        }
      }
    }

    // 涨跌筛选
    if (trendFilter !== allTrendsValue) {
      const filteredNodes = result.nodes.map((node) => {
        const filteredChildren = node.children.filter((stock) => {
          const changePct = stock.changePct;
          if (trendFilter === risingOnlyValue) return changePct > flatThreshold;
          if (trendFilter === fallingOnlyValue) return changePct < -flatThreshold;
          return true;
        });
        return { ...node, children: filteredChildren, stockCount: filteredChildren.length, value: filteredChildren.reduce((sum, stock) => sum + stock.value, 0) };
      }).filter((node) => node.children.length > 0);

      const filteredStocks = filteredNodes.flatMap((node) => node.children);
      result = { ...result, stockCount: filteredStocks.length, boardCount: filteredNodes.length, summary: { ...result.summary, ...summarizeStocks(filteredStocks) }, nodes: filteredNodes };
    }

    return result;
  }, [boardFilter, subBoardFilter, trendFilter, treemapData]);

  // 侧边栏概览直接用 treemap 接口返回的 summary（审计 A1：数据同源，无需前端重算）

  // ============ 树图布局：位置计算（依赖 treemap 数据和画布尺寸） ============
  // treemapData 每 60s 轮询刷新，服务端会用实时价格重算流通市值（value），
  // 所以行情刷新时色块大小会跟着变化。布局只在 visibleTreemapData、画布尺寸
  // 或"隐藏无字色块"开关变化时重算，不依赖前端 quotes。
  const layoutPositions = useMemo(() => {
    if (!visibleTreemapData) {
      return { stockRects: [] as StockRect[], boardRects: [] as BoardRect[], subBoardRects: [] as SubBoardRect[] };
    }
    // 开关开启：迭代剔除"放不下名字"的个股并重排（滚轮放大不召回，筛选板块/拉大窗口可召回）
    return hideUnreadableTiles
      ? computeLayoutHidingUnreadable(visibleTreemapData.nodes, canvasSize.width, canvasSize.height, subBoardFilter)
      : computeHeatmapLayout(visibleTreemapData.nodes, canvasSize.width, canvasSize.height, subBoardFilter);
  }, [canvasSize.height, canvasSize.width, subBoardFilter, visibleTreemapData, hideUnreadableTiles]);

  useEffect(() => {
    lastStockRectsRef.current = layoutPositions.stockRects;
    lastBoardRectsRef.current = layoutPositions.boardRects;
    lastSubBoardRectsRef.current = layoutPositions.subBoardRects;
  }, [layoutPositions.boardRects, layoutPositions.stockRects, layoutPositions.subBoardRects]);

  // ============ 悬浮命中 ============
  const activeStock = useMemo(() => {
    if (!activeStockCode) return null;
    return layoutPositions.stockRects.find((stock) => stock.code === activeStockCode) ?? null;
  }, [activeStockCode, layoutPositions.stockRects]);

  const highlightedStock = useMemo(() => {
    if (activeStock) return activeStock;
    if (!activeBoardName) return null;
    return layoutPositions.stockRects.find((stock) => stock.boardName === activeBoardName) ?? null;
  }, [activeBoardName, activeStock, layoutPositions.stockRects]);

  const activeBoardRect = useMemo(() => {
    if (!activeBoardName) return null;
    return layoutPositions.boardRects.find((board) => board.name === activeBoardName) ?? null;
  }, [activeBoardName, layoutPositions.boardRects]);

  const activeSubBoardRect = useMemo(() => {
    if (!activeBoardName || !activeSubBoardName) return null;
    return layoutPositions.subBoardRects.find((sub) => sub.name === activeSubBoardName && sub.boardName === activeBoardName) ?? null;
  }, [activeBoardName, activeSubBoardName, layoutPositions.subBoardRects]);

  const activeBoardStocks = useMemo(() => {
    if (!activeBoardName || !visibleTreemapData) return [];
    const board = visibleTreemapData.nodes.find((node) => node.name === activeBoardName);
    // 兜底：hover 名字与节点对不上时（异常数据），可见的全部股票就是当前筛选的成员，
    // 直接整体作为面板列表
    const children = board ? board.children : visibleTreemapData.nodes.flatMap((node) => node.children);
    if (children.length === 0) return [];
    // treemap 节点自带服务端实时价格/涨跌幅，无需再合并 quotes
    return children
      .map((stock) => {
        return { code: stock.code, name: stock.name, price: stock.price, changePct: stock.changePct };
      })
      .sort((left, right) => Math.abs(right.changePct) - Math.abs(left.changePct));
  }, [activeBoardName, visibleTreemapData]);

  const inspectorStocks = useMemo(() => {
    if (activeBoardStocks.length === 0) return [];
    if (!highlightedStock) return activeBoardStocks.map((stock) => ({ ...stock, active: false }));
    const current = activeBoardStocks.find((stock) => stock.code === highlightedStock.code) ?? {
      code: highlightedStock.code, name: highlightedStock.name, price: highlightedStock.price, changePct: highlightedStock.changePct,
    };
    const rest = activeBoardStocks.filter((stock) => stock.code !== highlightedStock.code);
    return [{ ...current, active: true }, ...rest.map((stock) => ({ ...stock, active: false }))];
  }, [activeBoardStocks, highlightedStock]);

  const activeInspectorStock = inspectorStocks[0] ?? null;
  const activeInspectorTitle = useMemo(() => {
    if (!activeBoardName) return activeBoardName;
    const subBoardName = highlightedStock?.subBoardName || activeSubBoardName || subBoardFilter;
    if (subBoardName && subBoardName !== activeBoardName) return `${activeBoardName} - ${subBoardName}`;
    return activeBoardName;
  }, [activeBoardName, highlightedStock, activeSubBoardName, subBoardFilter]);

  // ============ 侧边栏/设置面板/图例的回调 ============
  // 用 useCallback 稳定引用：配合子组件 memo，画布悬停换格时这些子树整体跳过重渲染
  const handleMarketChange = useCallback((nextMarket: MarketKey) => {
    setMarket(nextMarket);
    if (isMobile) setSidebarOpen(false);
  }, [isMobile]);

  const handleBoardFilterChange = useCallback((value: string) => {
    setBoardFilter(value);
    setSubBoardFilter(null);
    if (isMobile) setSidebarOpen(false);
  }, [isMobile]);

  const resetView = useCallback(() => {
    setView({ scale: 1, x: 0, y: 0 });
  }, []);

  const toggleFullscreen = useCallback(() => {
    setIsFullscreen((current) => !current);
  }, []);

  const openSettings = useCallback(() => {
    setSettingsOpen(true);
  }, []);

  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
  }, []);

  const openHelpTab = useCallback(() => {
    setSettingsTab("help");
    setSettingsOpen(true);
  }, []);

  const closeSidebar = useCallback(() => {
    setSidebarOpen(false);
  }, []);

  // ============ 移动端个股详情面板的回调 ============
  // 打开雪球页面查看更多详情
  const openXueqiuForStock = useCallback((code: string) => {
    window.open(`https://xueqiu.com/S/${toXueqiuSymbol(code)}`, "_blank", "noopener,noreferrer");
  }, []);

  // 关闭移动端详情面板时清空选中状态
  const closeMobileSheet = useCallback(() => {
    setSelectedStockCode(null);
    setSelectedBoardName(null);
    setSelectedSubBoardName(null);
  }, []);

  // 切换子板块筛选（双击子板块标题栏时调用）
  const toggleSubBoardFilter = useCallback((subName: string) => {
    setSubBoardFilter((current) => current === subName ? null : subName);
  }, []);

  // ============ 悬浮面板定位 ============
  const inspectorStyle = useMemo<InspectorStyle>(() => {
    if (isMobile) return null;
    if (!activeBoardRect || inspectorStocks.length === 0) return null;

    const gutter = 12;
    const maxPopupWidth = Math.max(320, canvasSize.width - gutter * 2);
    const preferredWidth = canvasSize.width >= 1360 ? 452 : canvasSize.width >= 1100 ? 432 : 408;
    const popupWidth = Math.min(maxPopupWidth, preferredWidth);
    const popupHeightEstimate = Math.min(620, Math.max(350, Math.floor(canvasSize.height * 0.7)));

    const toScreenRect = (rect: { x: number; y: number; width: number; height: number }) => {
      const screenLeft = rect.x * view.scale + view.x;
      const screenTop = rect.y * view.scale + view.y;
      const screenRight = (rect.x + rect.width) * view.scale + view.x;
      return { left: screenLeft, top: screenTop, right: screenRight };
    };

    const boardScreen = toScreenRect(activeBoardRect);
    const boardFitsRight = boardScreen.right + gutter + popupWidth <= canvasSize.width - gutter;
    const boardFitsLeft = boardScreen.left - gutter - popupWidth >= gutter;

    const anchorRect = !boardFitsRight && !boardFitsLeft ? activeStock ?? activeSubBoardRect ?? activeBoardRect : activeBoardRect;
    const anchorScreen = toScreenRect(anchorRect);

    const fitsRight = anchorScreen.right + gutter + popupWidth <= canvasSize.width - gutter;
    const fitsLeft = anchorScreen.left - gutter - popupWidth >= gutter;

    let desiredLeft: number;
    if (fitsRight) desiredLeft = anchorScreen.right + gutter;
    else if (fitsLeft) desiredLeft = anchorScreen.left - popupWidth - gutter;
    else {
      const spaceLeft = anchorScreen.left;
      const spaceRight = canvasSize.width - anchorScreen.right;
      desiredLeft = spaceRight >= spaceLeft ? canvasSize.width - popupWidth - gutter : gutter;
    }

    const left = clamp(desiredLeft, gutter, Math.max(gutter, canvasSize.width - popupWidth - gutter));
    const top = clamp(anchorScreen.top, gutter, Math.max(gutter, canvasSize.height - popupHeightEstimate - gutter));
    const maxHeight = Math.max(220, canvasSize.height - top - gutter);

    return { left, top, width: popupWidth, maxHeight };
  }, [canvasSize.height, canvasSize.width, activeBoardRect, activeStock, activeSubBoardRect, inspectorStocks.length, isMobile, view.scale, view.x, view.y]);

  // ============ 悬浮面板键盘滚动 ============
  // 悬浮面板设了 pointer-events-none（让鼠标穿透到下面的画布），所以鼠标滚轮滚不动列表。
  // 这里监听键盘 ↑/↓ 或 J/K 来滚动列表，和 i18n 提示文案「↑/↓ 或 J/K 可滚动详情列表」对应。
  useEffect(() => {
    if (!inspectorStyle || inspectorStocks.length === 0) return;

    function onKeyDown(event: KeyboardEvent) {
      // 按住 Alt/Ctrl/Meta 时不拦截，让浏览器快捷键正常工作
      if (event.altKey || event.ctrlKey || event.metaKey) return;

      // 如果焦点在输入框、文本域等可编辑元素上，不拦截键盘事件
      const target = event.target as HTMLElement | null;
      const tagName = target?.tagName;
      if (target?.isContentEditable || tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT") return;

      const list = inspectorListRef.current;
      if (!list) return;

      const pageStep = Math.max(120, list.clientHeight * 0.82);
      let handled = true;
      let top = list.scrollTop;

      switch (event.key) {
        case "ArrowDown":
        case "j":
        case "J":
          top += 56;
          break;
        case "ArrowUp":
        case "k":
        case "K":
          top -= 56;
          break;
        case "PageDown":
          top += pageStep;
          break;
        case "PageUp":
          top -= pageStep;
          break;
        case "Home":
          top = 0;
          break;
        case "End":
          top = list.scrollHeight;
          break;
        default:
          handled = false;
      }

      if (!handled) return;

      event.preventDefault();
      list.scrollTo({
        top: clamp(top, 0, Math.max(0, list.scrollHeight - list.clientHeight)),
        behavior: "smooth",
      });
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [inspectorStocks.length, inspectorStyle]);

  // ============ Canvas 绘制（离屏缓存 + view 变换复用 + requestAnimationFrame） ============
  // 绘制管线整体在 use-canvas-renderer 里（离屏缓存/变换复用/清晰重画的设计说明见该文件头）
  useCanvasRenderer({
    canvasRef,
    canvasSize,
    view,
    heatmapCanvasTheme,
    priceColorMode,
    labelSizeMode,
    showPrice,
    layoutPositions,
    highlightedStock,
    activeBoardRect,
    activeSubBoardRect,
  });

  // ============ 鼠标事件 ============
  const onMouseMove = useCallback((event: ReactMouseEvent<HTMLCanvasElement>) => {
    if (isMobile) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const bounds = canvas.getBoundingClientRect();
    const pointerX = event.clientX - bounds.left;
    const pointerY = event.clientY - bounds.top;

    // 拖拽平移
    if (dragStateRef.current.active) {
      const deltaX = event.clientX - dragStateRef.current.pointerX;
      const deltaY = event.clientY - dragStateRef.current.pointerY;
      dragStateRef.current.pointerX = event.clientX;
      dragStateRef.current.pointerY = event.clientY;
      setView((current) => {
        const nextOffset = clampOffset(canvasSize.width, canvasSize.height, current.scale, current.x + deltaX, current.y + deltaY);
        if (nextOffset.x === current.x && nextOffset.y === current.y) return current;
        return { ...current, x: nextOffset.x, y: nextOffset.y };
      });
      return;
    }

    // 命中检测：同步执行，省掉一帧 rAF 延迟，让悬停更跟手
    // React 18 会自动批量事件处理器内的 setState，4 次 setState 只触发一次重渲染
    const world = toWorldPoint(pointerX, pointerY);
    const stock = pickFunctions.pickStock(world.x, world.y);
    const boardTitle = stock ? null : pickFunctions.pickBoardTitle(world.x, world.y);
    const subBoard = stock ? { name: stock.subBoardName, boardName: stock.boardName } : pickFunctions.pickSubBoard(world.x, world.y);
    const board = stock ? { name: stock.boardName } : subBoard ? { name: subBoard.boardName } : pickFunctions.pickBoard(world.x, world.y);

    setHoveredStockCode(stock?.code ?? null);
    setHoveredBoardName(board?.name ?? null);
    setHoveredBoardTitleName(boardTitle?.name ?? null);
    setHoveredSubBoardName(subBoard?.name || null);
  }, [canvasSize.height, canvasSize.width, isMobile, pickFunctions, toWorldPoint, dragStateRef]);

  const onMouseDown = useCallback((event: ReactMouseEvent<HTMLCanvasElement>) => {
    if (isMobile || view.scale <= 1) return;
    event.preventDefault();
    dragStateRef.current.active = true;
    dragStateRef.current.pointerX = event.clientX;
    dragStateRef.current.pointerY = event.clientY;
    setIsPanning(true);
  }, [isMobile, view.scale, dragStateRef]);

  const onMouseUp = useCallback(() => {
    dragStateRef.current.active = false;
    setIsPanning(false);
  }, [dragStateRef]);

  const onMouseLeave = useCallback(() => {
    dragStateRef.current.active = false;
    setIsPanning(false);
    if (!isMobile) {
      setHoveredStockCode(null);
      setHoveredBoardName(null);
      setHoveredBoardTitleName(null);
      setHoveredSubBoardName(null);
    }
  }, [isMobile, dragStateRef]);

  // ============ 滚轮缩放 ============
  // React 19 对 wheel 事件使用被动监听（passive listener），合成事件里 preventDefault 无效
  // 改用原生事件监听器，设置 passive: false 确保 preventDefault 生效
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    function handleWheel(event: WheelEvent) {
      event.preventDefault();
      const bounds = canvas!.getBoundingClientRect();
      const cursorX = event.clientX - bounds.left;
      const cursorY = event.clientY - bounds.top;
      setView((current) => {
        const step = event.deltaY < 0 ? 0.16 : -0.16;
        const nextScale = clamp(current.scale + step, MIN_ZOOM, MAX_ZOOM);
        if (nextScale === current.scale) return current;
        const worldX = (cursorX - current.x) / current.scale;
        const worldY = (cursorY - current.y) / current.scale;
        const rawX = cursorX - worldX * nextScale;
        const rawY = cursorY - worldY * nextScale;
        const nextOffset = clampOffset(canvasSize.width, canvasSize.height, nextScale, rawX, rawY);
        return { scale: nextScale, x: nextOffset.x, y: nextOffset.y };
      });
    }

    canvas.addEventListener("wheel", handleWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", handleWheel);
  }, [canvasSize.height, canvasSize.width]);

  const onDoubleClick = useCallback((event: ReactMouseEvent<HTMLCanvasElement>) => {
    if (isMobile) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const bounds = canvas.getBoundingClientRect();
    const world = toWorldPoint(event.clientX - bounds.left, event.clientY - bounds.top);

    const boardTitle = pickFunctions.pickBoardTitle(world.x, world.y);
    if (boardTitle) {
      setBoardFilter((current) => current === boardTitle.name ? allBoardsValue : boardTitle.name);
      return;
    }
    const subBoardTitle = pickFunctions.pickSubBoardTitle(world.x, world.y);
    if (subBoardTitle) {
      toggleSubBoardFilter(subBoardTitle.name);
      return;
    }
    const stock = pickFunctions.pickStock(world.x, world.y);
    if (!stock) return;
    window.open(`https://xueqiu.com/S/${toXueqiuSymbol(stock.code)}`, "_blank", "noopener,noreferrer");
  }, [isMobile, pickFunctions, toWorldPoint, toggleSubBoardFilter]);

  // ============ 触摸事件 ============
  // 手势状态机整体在 use-touch-gestures 里（单击选中/双击筛选/单指平移/双指捏合缩放）
  useTouchGestures({
    canvasRef,
    canvasSize,
    pickFunctions,
    toWorldPoint,
    touchStateRef,
    toggleSubBoardFilter,
    setView,
    setSelectedStockCode,
    setSelectedBoardName,
    setSelectedSubBoardName,
    setBoardFilter,
  });

  // ============ 全屏 ============
  useEffect(() => {
    if (!isFullscreen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setIsFullscreen(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isFullscreen]);

  useEffect(() => {
    if (!isFullscreen) return;
    toast(isMobile ? messages.fullscreenToastMobile : messages.fullscreenToast, { id: "matrix-fullscreen-hint", duration: 3200 });
  }, [isFullscreen, isMobile, messages.fullscreenToast, messages.fullscreenToastMobile]);

  // ============ 截图分享 ============
  const createSharePreview = useCallback(async () => {
    const sourceCanvas = canvasRef.current;
    if (!sourceCanvas) return;
    setSharePending(true);
    try {
      const pixelRatio = sourceCanvas.width / Math.max(1, canvasSize.width);
      const cssHorizontalPadding = clamp(canvasSize.width * 0.015, 12, 22);
      const cssTopPadding = 30;
      const cssBottomPadding = 18;
      const horizontalPadding = cssHorizontalPadding * pixelRatio;
      const topPadding = cssTopPadding * pixelRatio;
      const bottomPadding = cssBottomPadding * pixelRatio;
      const exportCanvas = document.createElement("canvas");
      exportCanvas.width = Math.round(sourceCanvas.width + horizontalPadding * 2);
      exportCanvas.height = Math.round(sourceCanvas.height + topPadding + bottomPadding);
      const context = exportCanvas.getContext("2d");
      if (!context) throw new Error("Preview context unavailable");
      const background = context.createLinearGradient(0, 0, exportCanvas.width, exportCanvas.height);
      background.addColorStop(0, isLightMode ? "#f8fafc" : "#151922");
      background.addColorStop(1, isLightMode ? "#e9eef5" : "#0f1319");
      context.fillStyle = background;
      context.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
      context.drawImage(sourceCanvas, horizontalPadding, topPadding);

      const blob = await new Promise<Blob>((resolve, reject) => {
        exportCanvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error("Failed to export canvas"));
        }, "image/png");
      });
      const url = URL.createObjectURL(blob);
      const stamp = updatedAt ? updatedAt.replace(/[:T]/g, "-").slice(0, 19) : Date.now().toString();
      const filename = `stock-matrix-${market}-${period}-${stamp}.png`;
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      anchor.click();
      // 审计 Q2：慢设备上 1s 就 revoke 可能导致下载尚未开始就被撤销，放宽到 10s
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      toast.error(messages.shareFailed, { id: "matrix-share-generate", duration: 3200 });
    } finally {
      setSharePending(false);
    }
  }, [canvasSize.width, isLightMode, market, messages, period, updatedAt]);

  // ============ 渲染 ============
  const areaTipMessage = messages.tipAreaMarketCap;
  const inspectorListMaxHeight = inspectorStyle ? Math.max(170, inspectorStyle.maxHeight - 292) : 170;

  return (
    <div
      className={cn(
        "relative min-h-0",
        isIOS26 ? "" : "bg-background",
        isFullscreen ? "fixed inset-0 z-fullscreen" : "flex min-h-0 flex-1 flex-col"
      )}
    >
      <div
        className={cn(
          "grid min-h-0",
          isFullscreen ? "h-full" : "min-h-0 flex-1",
          isIOS26 && !isFullscreen ? "gap-2 p-2" : "",
          isFullscreen
            ? "grid-cols-[1fr]"
            : "grid-cols-[1fr] grid-rows-[minmax(0,1fr)_auto] md:grid-cols-[148px_minmax(0,1fr)] lg:grid-cols-[162px_minmax(0,1fr)]"
        )}
      >
        <Sidebar
          messages={messages}
          locale={locale}
          market={market}
          period={period}
          designStyle={designStyle}
          boardFilter={boardFilter}
          trendFilter={trendFilter}
          priceColorMode={priceColorMode}
          marketSummaries={marketSummaries}
          treemapData={treemapData}
          marketOverview={visibleTreemapData?.summary ?? null}
          updatedAt={updatedAt}
          isTrading={isTrading}
          sidebarOpen={sidebarOpen}
          isFullscreen={isFullscreen}
          onMarketChange={handleMarketChange}
          onPeriodChange={setPeriod}
          onBoardFilterChange={handleBoardFilterChange}
          subBoardFilter={subBoardFilter}
          onSubBoardFilterChange={setSubBoardFilter}
          onTrendFilterChange={setTrendFilter}
          onResetView={resetView}
          onToggleFullscreen={toggleFullscreen}
          onOpenSettings={openSettings}
          onCloseSidebar={closeSidebar}
        />

        {/* Canvas 区域 */}
        <div
          className={cn(
            "relative min-h-0 overflow-hidden",
            // 圆角与画布内板块的圆角（10px）一致：贴边板块的角才不会被容器的大弧咬掉
            isIOS26 && !isFullscreen ? "rounded-[10px] border border-[var(--ios26-glass-border)]" : "",
            isIOS26 ? "" : isLightMode ? "bg-gradient-to-br from-slate-100 to-slate-200" : "bg-gradient-to-br from-[#1a1722] to-[#0f0d16]",
            isFullscreen ? "col-start-1 h-full" : "col-start-1 row-start-1 md:col-start-2"
          )}
          style={isIOS26 ? { background: "linear-gradient(135deg, var(--ios26-bg-start), var(--ios26-bg-end)), var(--ios26-blobs)" } : undefined}
        >
          <div
            ref={viewportRef}
            className={cn("relative h-full min-h-0 overflow-hidden", isIOS26 ? "" : isLightMode ? "bg-gradient-to-br from-slate-100 to-slate-200" : "bg-gradient-to-br from-[#1a1722] to-[#0f0d16]")}
          >
            {isFullscreen && isMobile && (
              <button
                type="button"
                onClick={() => setIsFullscreen(false)}
                className={cn(
                  "absolute right-3 top-3 z-panel inline-flex size-11 items-center justify-center rounded-full transition-colors",
                  isIOS26 ? "ios26-glass-float text-white" : "border border-slate-500/70 bg-black/50 text-white shadow-[0_10px_24px_rgba(0,0,0,0.28)] backdrop-blur-sm hover:bg-black/70"
                )}
                aria-label={messages.exitFullscreen}
              >
                <X className="size-4" />
              </button>
            )}

            {!isFullscreen && !sidebarOpen && (
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                aria-label={messages.expandSidebar}
                className={cn(
                  "absolute bottom-3 left-3 z-inspector inline-flex size-11 items-center justify-center rounded-full transition-colors md:hidden",
                  isIOS26 ? "ios26-glass-float text-white" : "border border-slate-500/70 bg-black/50 text-white shadow-[0_10px_24px_rgba(0,0,0,0.35)] backdrop-blur-sm hover:bg-black/70"
                )}
              >
                <PanelLeftOpen className="size-5" />
              </button>
            )}

            <canvas
              ref={canvasRef}
              role="img"
              aria-label={messages.canvasLabel}
              className="h-full w-full touch-none"
              style={{
                cursor: isPanning ? "grabbing" : view.scale > 1 ? "grab" : (activeStock || hoveredBoardTitleName) && !isMobile ? "pointer" : "default",
              }}
              onMouseDown={onMouseDown}
              onMouseMove={onMouseMove}
              onMouseUp={onMouseUp}
              onMouseLeave={onMouseLeave}
              onDoubleClick={onDoubleClick}
            />

            {/* 悬浮详情面板 */}
            <Inspector
              ref={inspectorListRef}
              style={inspectorStyle}
              title={activeInspectorTitle}
              stock={activeInspectorStock}
              stocks={inspectorStocks}
              messages={messages}
              priceColorMode={priceColorMode}
              designStyle={designStyle}
              listMaxHeight={inspectorListMaxHeight}
            />

            {loading && <HeatmapLoadingOverlay displayMode={displayMode} locale={locale} />}

            {error && !loading && !treemapData && (
              <div className="absolute inset-0 z-overlay flex items-center justify-center bg-background/80 text-sm text-destructive backdrop-blur-sm">
                {error}
              </div>
            )}
          </div>
        </div>

        {/* 底部图例 */}
        {!isFullscreen && (
          <ColorLegend
            messages={messages}
            priceColorMode={priceColorMode}
            designStyle={designStyle}
            isLightMode={isLightMode}
            areaTipMessage={areaTipMessage}
            isMobile={isMobile}
            sharePending={sharePending}
            onOpenTips={openHelpTab}
            onShare={createSharePreview}
            githubUrl="https://github.com/ColinYYCC/stock-matrix"
          />
        )}
      </div>

      {/* 移动端个股详情面板：点击色块后从底部弹出 */}
      {isMobile && selectedBoardName && (
        <MobileStockSheet
          title={activeInspectorTitle ?? selectedBoardName}
          stock={activeInspectorStock}
          stocks={inspectorStocks}
          messages={messages}
          priceColorMode={priceColorMode}
          designStyle={designStyle}
          onClose={closeMobileSheet}
          onSelectStock={setSelectedStockCode}
          onOpenXueqiu={openXueqiuForStock}
        />
      )}

      {/* 设置面板 */}
      <SettingsDrawer
        open={settingsOpen}
        tab={settingsTab}
        messages={messages}
        displayMode={displayMode}
        priceColorMode={priceColorMode}
        designStyle={designStyle}
        areaTipMessage={areaTipMessage}
        onClose={closeSettings}
        onTabChange={setSettingsTab}
        onDisplayModeChange={setDisplayMode}
        onPriceColorModeChange={setPriceColorMode}
        onDesignStyleChange={setDesignStyle}
        hideUnreadableTiles={hideUnreadableTiles}
        onHideUnreadableTilesChange={setHideUnreadableTiles}
        labelSizeMode={labelSizeMode}
        onLabelSizeModeChange={setLabelSizeMode}
        showPrice={showPrice}
        onShowPriceChange={setShowPrice}
      />
    </div>
  );
}
