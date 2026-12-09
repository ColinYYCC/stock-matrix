"use client";

import { useEffect, useState } from "react";

import { isTradingHours, shouldRefreshQuotes } from "@/lib/trading-hours";

/**
 * 每 30 秒重新检查一次时间闸门，开盘、收盘、跨日都能自动切换。
 * 页面不可见时检查暂停（由浏览器 setTimeout 节流，无额外优化必要）。
 */
function useTimeGate(predicate: (now: Date) => boolean): boolean {
  const [active, setActive] = useState(false);

  useEffect(() => {
    const check = () => setActive(predicate(new Date()));
    check();
    const timer = window.setInterval(check, 30_000);
    return () => window.clearInterval(timer);
  }, [predicate]);

  return active;
}

/** 当前是否处于 A 股交易时段（09:30–11:30、13:00–15:00，工作日） */
export function useTradingHours(): boolean {
  return useTimeGate(isTradingHours);
}

/**
 * 当前是否允许拉取行情：收盘后一路静默，到下个交易日 09:10 才恢复。
 * 用它控制轮询开关，首屏加载不受影响。
 */
export function useQuoteRefreshWindow(): boolean {
  return useTimeGate(shouldRefreshQuotes);
}
