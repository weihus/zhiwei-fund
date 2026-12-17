# 知微基金

一款轻量的基金自选与持仓记账 PWA。桌面适合密集查看，手机保留清晰的行情卡片。默认在本机保存，可选择开启加密的跨设备同步。不连接交易平台，也不会提交实际订单。

[在线使用知微基金](https://zhiwei-fund.q978358690.workers.dev/)

## 功能

- **自选与行情**：按名称或代码搜索、分组、手动调整默认顺序。可分别按今日估算或已公布涨跌幅排序，缺数据的基金排在最后。
- **净值与估算**：分开显示今日估算和已公布净值，标注日期、时间与来源。今日估算涨跌幅显示两位小数，净值及排序保留原始精度。当日估算不可用时隐藏，不用上一交易日的值填充。
- **持仓记账**：记录加仓、减仓和手续费，支持填入已确认份额或实际到账金额。未公布对应日期的正式净值时保留为待确认，不用盘中估算结算。
- **同步与恢复**：可选扫码配对，无需注册。支持恢复码、加密备份和近期云端版本；并发修改时由用户选版本，不自动合并交易。
- **离线与更新**：可安装为 PWA，离线查看自选和记账；搜索、行情刷新和云同步需要网络。页面底部可查看版本、检查并确认更新。

### 收益口径

累计收益 = 参考市值 + 累计赎回到账 − 累计投入。已经在其他平台买入的基金，可在「持仓记账」选择「录入已有持仓」，只填已确认份额和持仓总成本。该笔保存为期初持仓，直接计入持仓和累计投入，不用填买入日期，不追溯已赎回收益。已有流水时不再重复录入期初持仓。

市值按最新已公布净值计算，待确认的加仓和减仓不计入汇总。加减仓时请选择交易回单上的**确认净值日**，它可能不同于下单日。目前支持按人民币单位净值记账，不计现金分红、红利再投资和份额折算，不将货币基金收益或外币份额混入总额。

## 同步与恢复

在页面底部打开「跨设备同步与恢复」。先启用同步并把恢复码保存在设备之外，再用一次性二维码或链接连接另一台设备。配对链接 5 分钟内、一次有效，不要公开转发。

- 旧设备无法使用时，可在新设备用恢复码取回最后一次成功同步的账本；**没上传的离线记录**只能从原设备或该设备的备份中找回。
- 加密备份文件可以离线导入，需要对应的恢复码。请把文件和恢复码分开保管。云端保留当前版本及近 30 天最多 10 个历史版本。恢复前会预览并保留本机保护副本。
- 录入期初持仓前，建议先把已同步的设备都更新到 v0.5.0 或更新版本。升级会先备份旧账本，旧备份仍可恢复；较旧的应用拒绝读取新账本格式，以免覆盖数据。
- 线上暂不提供邮箱找回。自托管可选择配置，开启后服务端可以协助解锁，隐私模型不同于仅使用恢复码。撤销设备只停止之后的云端访问，不能擦除设备已保存的数据。

## 本地开发

需要 Node.js **22.19.0 或更新版本**。

```sh
npm ci
```

日常开发用两个终端：

```sh
npm run dev:worker   # Worker：默认 http://localhost:8787
npm run dev          # Vite：默认 http://localhost:5173
```

Vite 将 `/api` 代理到本地 Worker，可用 `WORKER_PROXY_TARGET` 覆盖目标。验证生产构建和 PWA 可运行 `npm run build` 后再执行 `npm run preview`。

本地验证同步（不会修改生产数据库）：

```sh
npm run sync:migrate:local
npm run build
npm run preview:sync
```

可用两个独立浏览器配置文件测试配对及恢复。同步需要安全上下文和 Web Locks；开发时用同机 `localhost`，手机通过普通局域网 HTTP 访问不满足安全上下文要求。

```sh
npm run typecheck
npm test
npm run build
```

测试使用模拟 D1 和邮件，不会发送真实验证码。

## 部署到 Cloudflare

1. 将 `wrangler.app.jsonc` 复制为 `wrangler.production.jsonc`，按需修改 Worker 名称。这个文件不纳入 Git。如果要更新已有站点，保留它原有的 Worker 名称和生产 D1 绑定。
2. 要启用同步，在自己的 Cloudflare 账户创建 D1，在私有配置中增加 `d1_databases`，绑定名为 `SYNC_DB`，使用实际数据库名称和 ID，`migrations_dir` 为 `migrations`。参考 `wrangler.sync.local.jsonc` 的字段，不要复用它的本地数据库 ID。不使用同步时，保留无 D1 的配置即可。
3. 登录后按需迁移 D1，再发布整站：

```sh
npx wrangler login
npx wrangler d1 migrations apply SYNC_DB --remote --config wrangler.production.jsonc
npm run deploy:app
```

不使用 D1 时跳过迁移。仅 API 的 `npm run deploy` 会替换指定 Worker 的静态资源配置，**不要用它更新已上线的整站**。

<details>
<summary>可选：配置邮箱找回</summary>

在 Cloudflare 开通支持向用户邮箱发信的 Email Sending，验证发件域，添加 `SYNC_SEND_EMAIL` 邮件绑定与 `SYNC_EMAIL_FROM` 发件地址。将两个独立的 32 字节随机 base64url 密钥 `SYNC_ESCROW_KEY` 和 `SYNC_EMAIL_SECRET` 配为 Worker secrets，并妥善备份。不要把它们写入源码或 Vite 配置。替换密钥前需要迁移存量托管数据，否则旧的邮箱找回可能失效。不配置邮件不会影响扫码和恢复码。

</details>

## 行情接口

| 路径 | 参数 |
| --- | --- |
| `GET /api/funds/search` | `q`：基金名称或代码 |
| `GET /api/funds/:code/nav` | `page`、`pageSize`（最多 20）、可选 `startDate` 和 `endDate`（`YYYY-MM-DD`） |
| `GET /api/funds/:code/estimate` | 无；有估算时返回实际来源及时间 |

搜索及净值使用东方财富数据源。估算优先使用天天基金，缺少当日数据时尝试新浪财经；两者都不可用时返回 `status: "unavailable"`，不影响正式净值。数据源是独立适配器，契约见 [`src/providers/types.ts`](src/providers/types.ts)。上游行情可能延迟或缺失，估算不等于最终净值。

**技术栈**：React · TypeScript · Vite · Cloudflare Workers / D1 · `vite-plugin-pwa`。
