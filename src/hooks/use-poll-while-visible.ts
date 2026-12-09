"use client";

import { useEffect } from "react";

/**
 * 页面可见时定时轮询，页面不可见时自动暂停。
 *
 * @param task 每次要执行的任务函数
 * @param intervalMs 轮询间隔（毫秒）。可动态变化（如交易时段 60s、非交易时段 60s），
 *                   变化时自动重启定时器。刷新时刻对齐到系统时钟的整数刻度
 *                   （60 秒就是 10:01:00、10:02:00…），不是从打开页面起随便数 60 秒。
 * @param enabled 是否启用轮询（默认 true）。设为 false 时不启动定时器，
 *                切回页面也不再刷新；首屏那次由 immediate 单独控制。
 * @param immediate 挂载时是否立刻执行一次 task（默认 true）。当调用方已有独立的
 *                  首屏加载逻辑时传 false，避免首屏同一份数据被下载两遍。
 */
export function usePollWhileVisible(
  task: () => void | Promise<void>,
  intervalMs: number,
  enabled: boolean = true,
  immediate: boolean = true,
) {
  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }

    let cancelled = false;
    let timer: number | null = null;

    const run = () => {
      if (cancelled) return;
      Promise.resolve(task()).catch(() => {
        /* 错误由 task 自身处理 */
      });
    };

    // 每次都按系统时钟重算「离下一个整周期还有多久」，而不是用固定 setInterval：
    // 60 秒就每次都落在 10:01:00、10:02:00…，页面开一整天也不会累积漂移。
    // 中国时区是整小时偏移，对齐 UTC 整分钟就等同于对齐本地整分钟。
    const start = () => {
      if (timer !== null || !enabled) return;
      const elapsedInCycle = Date.now() % intervalMs;
      // 正好踩在整点上就等满一整轮，免得和「切回页面先刷一次」撞成两次请求
      const delayToBoundary = elapsedInCycle === 0 ? intervalMs : intervalMs - elapsedInCycle;
      timer = window.setTimeout(() => {
        timer = null;
        run();
        start();
      }, delayToBoundary);
    };

    const stop = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };

    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        // 静默期（enabled=false）切回页面也不刷新，避免收盘后继续拉取
        if (enabled) run();
        start();
      }
    };

    // 页面可见时：按需先刷新一次，再启动定时轮询
    if (!document.hidden) {
      if (immediate) run();
      start();
    }
    // 监听 visibilitychange：页面不可见时停表，可见时按 enabled 决定是否刷新
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelled = true;
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [task, intervalMs, enabled, immediate]);
}
