#!/usr/bin/env node
/**
 * cronlens CLI — explain and project a cron expression without leaving the shell.
 *
 *   cronlens "0 9 * * 1-5"
 *   cronlens "@hourly" --next 3 --zone Asia/Shanghai
 *   cronlens "0 0 13 * 5" --export systemd
 *   cronlens "@daily" --json
 */

import {
  describe as describeCron,
  nextRuns,
  wallClock,
  EXPORTERS,
  CronError
} from "../src/cronlens.mjs";

const CN_DOW = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

const HELP = `cronlens — 把 cron 表达式读成人话

用法
  cronlens "<表达式>" [选项]

选项
  --next <n>        显示接下来 n 次触发（默认 5，0 表示不显示）
  --zone <tz>       时区，IANA 名称或 local（默认 local）
  --export <target> 只输出某种格式：crontab | systemd | actions | kubernetes
  --json            以 JSON 输出（便于脚本消费）
  --no-color        关闭颜色
  -h, --help        显示帮助

示例
  cronlens "0 9 * * 1-5"
  cronlens "*/15 * * * *" --next 3 --zone UTC
  cronlens "0 0 1 * *" --export systemd
  cronlens "@daily" --json | jq .runs
`;

const useColor = process.stdout.isTTY && !process.env.NO_COLOR && !process.argv.includes("--no-color");
const paint = (code) => (text) => (useColor ? `\u001b[${code}m${text}\u001b[0m` : String(text));
const dim = paint("2");
const bold = paint("1");
const amber = paint("33");
const red = paint("31");

function parseArgs(argv) {
  const options = { next: 5, zone: "local", export: null, json: false };
  let expr = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      process.stdout.write(HELP);
      process.exit(0);
    } else if (arg === "--json") {
      options.json = true;
    } else if (arg === "--no-color") {
      continue;
    } else if (arg === "--next" || arg === "--zone" || arg === "--export") {
      const value = argv[++i];
      if (value === undefined) fail(`选项 ${arg} 缺少取值`);
      if (arg === "--next") {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 0) fail("--next 需要一个 ≥ 0 的整数");
        options.next = n;
      } else if (arg === "--zone") {
        options.zone = value;
      } else {
        options.export = value;
      }
    } else if (arg.startsWith("--")) {
      fail(`未知选项 ${arg}（用 --help 查看用法）`);
    } else if (expr === null) {
      expr = arg;
    } else {
      fail("只能给一个表达式；请用引号把 5 个字段括起来");
    }
  }

  if (expr === null) {
    process.stderr.write(HELP);
    process.exit(2);
  }
  return { expr, options };
}

function fail(message) {
  process.stderr.write(red("cronlens: ") + message + "\n");
  process.exit(2);
}

function pad(n) {
  return String(n).padStart(2, "0");
}

function formatRun(date, zone) {
  const w = wallClock(date.getTime(), zone);
  return `${w.y}-${pad(w.mo)}-${pad(w.d)} ${CN_DOW[w.dow]} ${pad(w.h)}:${pad(w.mi)}`;
}

function relative(date) {
  const mins = Math.round((date.getTime() - Date.now()) / 60000);
  if (mins < 60) return `${Math.max(mins, 0)} 分钟后`;
  const hours = Math.round(mins / 60);
  if (hours < 36) return `${hours} 小时后`;
  const days = Math.round(hours / 24);
  if (days < 60) return `${days} 天后`;
  return `${Math.round(days / 30)} 个月后`;
}

function main() {
  const { expr, options } = parseArgs(process.argv.slice(2));

  let text;
  let runs;
  try {
    text = describeCron(expr);
    runs = options.next > 0 ? nextRuns(expr, { count: options.next, zone: options.zone }) : [];
  } catch (err) {
    if (err instanceof CronError) {
      const field = err.field ? `［${err.field}］` : "";
      process.stderr.write(red("cronlens: ") + field + err.message + "\n");
      process.exit(1);
    }
    throw err;
  }

  if (options.export) {
    const fn = EXPORTERS[options.export];
    if (!fn) fail(`不认识的导出目标 ${options.export}（可用：${Object.keys(EXPORTERS).join(" | ")}）`);
    const out = fn(expr, { timeZone: options.zone });
    process.stdout.write(out.text + "\n");
    if (!out.lossless && out.note) process.stderr.write(dim("注意：" + out.note) + "\n");
    return;
  }

  if (options.json) {
    const payload = {
      expression: expr,
      description: text,
      zone: options.zone,
      next: runs.map((d) => ({
        iso: d.toISOString(),
        local: formatRun(d, options.zone)
      })),
      exports: Object.fromEntries(
        Object.entries(EXPORTERS).map(([name, fn]) => [name, fn(expr, { timeZone: options.zone }).text])
      )
    };
    process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
    return;
  }

  const lines = [];
  lines.push(bold(expr.trim().replace(/\s+/g, " ")));
  lines.push("  " + amber(text.zh));
  lines.push("  " + dim(text.en));

  if (options.next > 0) {
    lines.push("");
    lines.push(dim(`接下来 ${options.next} 次 · ${options.zone === "local" ? "本机时区" : options.zone}`));
    if (!runs.length) {
      lines.push("  " + red("不会触发：检查是否写了不存在的日期，例如 2 月 30 日"));
    } else {
      runs.forEach((date, i) => {
        const index = String(i + 1).padStart(2, " ");
        lines.push(`  ${dim(index)}. ${formatRun(date, options.zone)}  ${dim("(" + relative(date) + ")")}`);
      });
    }
  }

  const systemd = EXPORTERS.systemd(expr);
  const actions = EXPORTERS.actions(expr);
  lines.push("");
  lines.push(dim("systemd ") + " " + systemd.text.split("\n").join("\n" + dim("        ")));
  lines.push(dim("actions ") + " " + actions.text.split("\n").slice(-1)[0].trim());

  process.stdout.write(lines.join("\n") + "\n");
}

main();
