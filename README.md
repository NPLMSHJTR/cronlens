# cronlens

**把 cron 表达式读成人话。** 中英文解释、按时区推算接下来的触发时刻、一键导出成 systemd / GitHub Actions / Kubernetes。零依赖。

[在线试用](https://nplmshjtr.github.io/cronlens/) · [语义说明](docs/SPEC.md) · [MIT](LICENSE)

![cronlens 工作台](docs/screenshot.png)

> A zero-dependency cron toolkit: parse, explain (zh/en), project the next runs in any
> IANA time zone, and export to systemd, GitHub Actions or Kubernetes.
> Ships as an ESM library, a CLI and a static playground.

---

## 为什么又做一个 cron 工具

因为现有的工具各自只解决了一半问题：英文参考站不解释时区、不导出；解析库只有 API，没有一句人能读的说明；把表达式写进 `systemd` 或 GitHub Actions 时，又得手动换算一遍。

`cronlens` 把解析、文案、推算、导出放在同一份内核上，并且保持零依赖：

- **中文优先的解释** —— 「每周一至周五 09:00」比 "At 09:00 on Monday through Friday" 更快读懂。
- **字段级报错** —— `0 9 * * 8` 直接告诉你「［星期］取值 8 超出范围 0-7」，而不是笼统一句 invalid。
- **真的算时间** —— 给定时区，算出接下来 N 次的真实时刻，夏令时该跳过的跳过、该重复的重复。
- **导出不留坑** —— `0 0 13 * 5` 的「或」语义在 systemd 里会被翻译成两行 `OnCalendar`（systemd 的多行是并集），而不是被悄悄写错。

## 30 秒上手

**网页版**：打开 [nplmshjtr.github.io/cronlens](https://nplmshjtr.github.io/cronlens/)，边输边看。不联网也照样能跑（先 `git clone` 再 `python -m http.server`）。

**命令行**：

```bash
git clone https://github.com/NPLMSHJTR/cronlens.git
cd cronlens
node bin/cronlens.mjs "0 9 * * 1-5" --next 3 --zone Asia/Shanghai
```

```
0 9 * * 1-5
  每周一至周五 09:00
  At 09:00, on Monday through Friday

接下来 3 次 · Asia/Shanghai
   1. 2026-12-15 周二 09:00  (12 小时后)
   2. 2026-12-16 周三 09:00  (2 天后)
   3. 2026-12-17 周四 09:00  (3 天后)

systemd  OnCalendar=Mon..Fri *-*-* 09:00:00
actions  - cron: '0 9 * * 1-5'  # UTC
```

也可以直接从 GitHub 安装（本项目不发布到 npm）：

```bash
npm i github:NPLMSHJTR/cronlens
npx cronlens "@daily" --json
```

**当成库**：

```js
import { describe, nextRuns, toSystemd } from "cronlens";

describe("0 9 * * 1-5").zh;          // "每周一至周五 09:00"
describe("0 9 * * 1-5").en;          // "At 09:00, on Monday through Friday"

nextRuns("0 9 * * 1-5", { count: 3, zone: "Asia/Shanghai" });
// [ 2026-12-15T01:00:00.000Z, 2026-12-16T01:00:00.000Z, 2026-12-17T01:00:00.000Z ]

toSystemd("0 0 13 * 5").text;
// "OnCalendar=*-*-13 00:00:00\nOnCalendar=Fri *-*-* 00:00:00"
```

## API

| 函数 | 作用 |
|------|------|
| `parse(expr)` | 解析成字段位图，非法输入抛 `CronError`（带 `field` 字段） |
| `describe(expr)` | `{ zh, en, dayOr, summary }` |
| `nextRuns(expr, opts)` | `Date[]`，`opts: { from, count, zone }` |
| `nextRun(expr, opts)` | 单个 `Date` 或 `null` |
| `isSatisfiable(expr, opts)` | 这份计划到底会不会触发（`0 0 30 2 *` → `false`） |
| `hourlyLoad(expr, opts)` | 未来 N 小时里每小时触发几次，用来画热度图 |
| `normalize(expr)` | 展开别名后的规范 5 字段形式 |
| `toCrontab` / `toSystemd` / `toActions` / `toKubernetes` | 导出，返回 `{ text, lossless, note }` |

`zone` 接受 `"local"` 或任意 IANA 名称（`Asia/Shanghai`、`America/New_York`…）。导出函数返回 `lossless: false` 时，`note` 会说明丢了什么——**不会假装转换成功**。

## CLI

```
cronlens "<表达式>" [选项]

  --next <n>        显示接下来 n 次触发（默认 5，0 表示不显示）
  --zone <tz>       时区，IANA 名称或 local
  --export <target> crontab | systemd | actions | kubernetes
  --json            以 JSON 输出
  --no-color        关闭颜色
```

`--json` 的输出同时包含解释、下次时刻与全部导出结果，方便塞进脚本或 CI。

## 语义：三件容易踩的事

**1. 日与星期是「或」。** `0 0 13 * 5` 表示每月 13 日**或**每周五。只有当两个字段里**至少一个以 `*` 开头**时，才变成「且」——注意 `*/2` 也算以 `*` 开头，所以 `0 0 */2 * 1` 是「奇数日**且**周一」，不是「奇数日或周一」。这是 Vixie cron 的历史行为，本库照做并写进了测试。

**2. `5/10` 等价于 `5-59/10`。** 得到 5、15、25、35、45、55。省略起点时从字段最小值起算。

**3. 夏令时不是平均分布的。** 春季跳过的那一小时内，计划不会补跑；秋季重复的那一小时，会跑两次。`nextRuns` 的推算走真实时钟，所以这两种情况都如实出现在结果里。测试里固定了两个真实案例（`America/New_York` 的 2024-03-10 与 2024-11-03）。

更多边界条件见 [docs/SPEC.md](docs/SPEC.md)。

## 实现要点

- **解析**：每个字段独立解析成 `Uint8Array` 位图，同时保留 `star`（是否以 `*` 开头，决定 OR/AND）与 `wild`（是否恰好是 `*`，决定文案措辞）两个标志。这两个概念混淆是大多数 cron 工具描述出错的根源。
- **推算**：不做逐分钟暴力扫描，而是在不匹配时按天、按月跳跃，再回到分钟级确认。`0 0 29 2 *` 只需几十次比较就能跳到下一个闰年，`*/5 * * * *` 则是线性的。
- **时区**：用 `Intl.DateTimeFormat.formatToParts` 读出墙钟时间，逐分钟推进时不做任何手工时差运算——夏令时的跳变因此自然发生，无需特判。
- **文案**：先构造「一天之内的时间短语」和「日期短语」，再拼接；`每天` + `每 5 分钟` 这类重复会自动消掉。

## 测试

```bash
npm test          # node --test test/cronlens.test.mjs
```

27 个用例覆盖：字段语法、别名、`0`/`7` 归一、OR/AND 语义、闰日、不可能的日期、IANA 时区换算、夏令时的跳过与重复、中英文文案、三种导出格式（含 lossless 标记）、每小时负载统计。

## 已知限制

- 只支持标准 5 字段。秒级、年份、Quartz 的 `L` / `W` / `#` 都不支持——给出的是明确报错，不是静默错误解释。
- BusyBox crond 等精简实现可能不支持名称与 `@alias`，部署前请在你的目标环境里试一次。
- 时区数据来自运行时的 `Intl`（Node 使用完整 ICU），浏览器较旧时可能缺少某些历史规则。
- 推算视野上限 12 年，超出则返回空数组。

## 许可

MIT。取用、改写、商用都可以。
