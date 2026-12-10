# CODEBUDDY.md

给 AI 的项目约定。只写"不看就会犯错"的信息；读代码就能知道的事不写。

## 是什么

A 股热力图：块面积按流通市值、块颜色按涨跌幅。7 个市场范围 × 4 个涨跌区间。
技术栈：Next.js 16（App Router）、React 19、TypeScript strict、Tailwind v4、Canvas 2D、Vitest、npm。部署 Vercel，无需任何环境变量。

## 常用命令

| 命令 | 用途 | 成功标志 |
|------|------|----------|
| `npm run dev` | 本地开发（端口 3000） | 日志出现 `✓ Ready`，页面能打开 |
| `npm run typecheck` | 类型检查 | 无输出、退出码 0 |
| `npm run lint` | ESLint 全仓 | 0 error 0 warning（2026-11-03 实测干净） |
| `npm test` | Vitest 一遍 | 8 个文件 / 64 用例全绿（2026-12-10 实测） |
| `npm run build` | 生产构建 | 构建成功 |
| `python scripts/fetch_stocks.py` | 刷新内置股票快照 | 覆盖 `src/lib/data/` 三个 JSON |

## 代码风格与提交

- 提交信息：`type(scope): 中文描述`，如 `fix(ci): 刷新任务改到白天时段`、`test(market-data): 收盘封存回归`
- 分阶段小提交，每阶段 typecheck + lint + test 全绿再提交
- 缩进 2 空格、双引号、句末分号；命名看名知意
- 字号只用整数 px 阶梯（10/11/12/13/14/16/18/20），不写 `text-[0.8rem]` 这类离群值
- 界面文案集中在 `src/lib/i18n.ts`，不在组件里写死中文

## 约束（改错就坏的地方）

1. **行情只有一条通道**：客户端所有价格/涨跌幅都来自 `/api/heatmap/treemap`，别新增第二套行情接口。
2. **取数只走 `useHeatmapData`**：拉取、重试、双轮询、新旧数据仲裁、参数就绪门闩都在这个 hook 里，组件只消费返回值。
3. **涨跌统计只有一份实现**：`src/lib/market-stats.ts`，服务端组装和客户端筛选都调它，不在组件里另算。
4. **皮肤差异只有一张表**：`src/components/skin.ts`，新增样式槽位两列都要写；`skin.test.ts` 检查结构一致。
5. **行业分类表有两份，必须同步**：`scripts/fetch_stocks.py` 与 `src/lib/stock-discovery.ts`，`classification-sync.test.ts` 会比对。
6. **"画不下名字"只有一把尺子**：判定函数是 `canvas-render.ts` 的 `canShowAnyLabel`，布局删块和画字共用，分成两处必然漂移。
7. **渲染性能结构别拆**：离屏底图 + 三种绘制路径（全量重画 / 变换复用 / 像素复制），悬停只加描边；给 `Sidebar`、`SettingsDrawer`、`ColorLegend` 传回调必须用 `useCallback`，否则 memo 失效。
8. **配色改动同时影响画布和图例**：`heatmap-color.ts` 是两边共同的事实源。
9. **`src/lib/data/` 下三个 JSON 是自动生成的**：GitHub Actions 每交易日自动提交，别手改；改代码前先 `git pull --rebase`，否则被快照提交挡住。
10. **外置卷的 Turbopack 缓存必须保持关闭**：`next.config.ts` 里 `turbopackFileSystemCacheForDev/Build: false`，打开会让 dev 服务器启动即崩。

## 排查线索

- 本机构建可能被工具层删除保护拦下（`SAFE_DELETE_BULK_CONFIRM_REQUIRED`），改用 `/opt/homebrew/bin/node node_modules/next/dist/bin/next build`。
- 仓库根有 `graphify-out/GRAPH_REPORT.md`，查调用链路看它；改完代码按项目规则跑 `graphify update .`。
- git 偶尔刷 `non-monotonic index`，是 macOS 元数据混进 `.git/objects`，不影响功能，过滤掉即可。

## 交付标准

改完至少跑 `npm run typecheck` + `npm run lint` + `npm test`，并在回复里说清跑了哪几条、结果如何；没跑过的不要写成"已通过"。
