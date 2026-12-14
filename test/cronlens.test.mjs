import test from "node:test";
import assert from "node:assert/strict";

import {
  parse,
  describe as describeCron,
  nextRuns,
  nextRun,
  isSatisfiable,
  normalize,
  wallClock,
  hourlyLoad,
  toCrontab,
  toSystemd,
  toActions,
  toKubernetes,
  CronError
} from "../src/cronlens.mjs";

const at = (iso) => new Date(iso);
const wall = (date, zone) => {
  const w = wallClock(date.getTime(), zone);
  return `${w.y}-${String(w.mo).padStart(2, "0")}-${String(w.d).padStart(2, "0")} ${String(w.h).padStart(2, "0")}:${String(w.mi).padStart(2, "0")}`;
};

/* ------------------------------------------------------------------ parsing */

test("parses wildcards, steps, ranges and lists", () => {
  assert.deepEqual(parse("*/15 * * * *").fields.minute.values, [0, 15, 30, 45]);
  assert.deepEqual(parse("0 9 * * 1-5").fields.dow.values, [1, 2, 3, 4, 5]);
  assert.deepEqual(parse("0 0 1,15 * *").fields.dom.values, [1, 15]);
  assert.deepEqual(parse("5/10 * * * *").fields.minute.values, [5, 15, 25, 35, 45, 55]);
});

test("accepts month and weekday names", () => {
  assert.deepEqual(parse("0 0 * jan-mar *").fields.month.values, [1, 2, 3]);
  assert.deepEqual(parse("0 0 * * mon-fri").fields.dow.values, [1, 2, 3, 4, 5]);
  assert.deepEqual(parse("0 0 * * SUN").fields.dow.values, [0]);
});

test("maps day-of-week 7 to Sunday", () => {
  assert.deepEqual(parse("0 0 * * 7").fields.dow.values, [0]);
  assert.deepEqual(parse("0 0 * * 0,7").fields.dow.values, [0]);
});

test("expands aliases", () => {
  assert.equal(normalize("@daily"), "0 0 * * *");
  assert.equal(normalize("@hourly"), "0 * * * *");
  assert.match(describeCron("@weekly").zh, /周日/);
});

test("rejects malformed expressions with an explanation", () => {
  assert.throws(() => parse("* * * *"), CronError);
  assert.throws(() => parse("* * * * * *"), /5 个字段/);
  assert.throws(() => parse("60 * * * *"), /超出范围 0-59/);
  assert.throws(() => parse("*/0 * * * *"), /步长必须 ≥ 1/);
  assert.throws(() => parse("1-5-7 * * * *"), /区间格式/);
  assert.throws(() => parse("0 0 0 * *"), /超出范围 1-31/);
  assert.throws(() => parse("0 0 * * funday"), /无法识别/);
  assert.throws(() => parse("1,,2 * * * *"), /空的列表项/);
});

test("tracks the Vixie star flag", () => {
  assert.equal(parse("0 0 * * 1").fields.dom.star, true);
  assert.equal(parse("0 0 */2 * 1").fields.dom.star, true);
  assert.equal(parse("0 0 1-5 * 1").fields.dom.star, false);
});

/* --------------------------------------------------------------- projection */

test("projects the next runs of a simple schedule", () => {
  const runs = nextRuns("*/15 * * * *", { from: "2026-01-01T00:07:00Z", count: 3, zone: "UTC" });
  assert.deepEqual(runs.map((d) => d.toISOString()), [
    "2026-01-01T00:15:00.000Z",
    "2026-01-01T00:30:00.000Z",
    "2026-01-01T00:45:00.000Z"
  ]);
});

test("skips forwards to the next month efficiently", () => {
  const runs = nextRuns("0 0 1 * *", { from: "2026-01-15T10:00:00Z", count: 2, zone: "UTC" });
  assert.deepEqual(runs.map((d) => d.toISOString()), [
    "2026-02-01T00:00:00.000Z",
    "2026-03-01T00:00:00.000Z"
  ]);
});

test("finds leap days", () => {
  const runs = nextRuns("0 0 29 2 *", { from: "2026-12-14T00:00:00Z", count: 2, zone: "UTC" });
  assert.deepEqual(runs.map((d) => d.toISOString()), [
    "2028-02-29T00:00:00.000Z",
    "2032-02-29T00:00:00.000Z"
  ]);
});

test("uses OR when both day fields are restricted", () => {
  // 13th of the month OR Friday
  const runs = nextRuns("0 0 13 * 5", { from: "2026-01-01T00:00:00Z", count: 3, zone: "UTC" });
  const days = runs.map((d) => d.toISOString().slice(0, 10));
  assert.deepEqual(days, ["2026-01-02", "2026-01-09", "2026-01-13"]);
});

test("uses AND when one day field is a star", () => {
  // every second day of month, and only if it is a Monday
  const runs = nextRuns("0 0 */2 * 1", { from: "2026-01-01T00:00:00Z", count: 3, zone: "UTC" });
  assert.equal(runs.length, 3);
  for (const d of runs) {
    assert.equal(d.getUTCDay(), 1, "must be a Monday");
    assert.equal(d.getUTCDate() % 2, 1, "must be an odd day, per */2");
  }
});

test("honours a weekday-only schedule", () => {
  const runs = nextRuns("30 9 * * 1-5", { from: "2026-01-03T00:00:00Z", count: 3, zone: "UTC" });
  assert.deepEqual(runs.map((d) => `${d.toISOString().slice(0, 10)} ${d.getUTCDay()}`), [
    "2026-01-05 1",
    "2026-01-06 2",
    "2026-01-07 3"
  ]);
});

test("detects impossible schedules", () => {
  assert.equal(isSatisfiable("0 0 30 2 *", { from: "2026-01-01T00:00:00Z", zone: "UTC" }), false);
  assert.equal(isSatisfiable("0 0 29 2 *", { from: "2026-01-01T00:00:00Z", zone: "UTC" }), true);
});

test("nextRun returns a single instant", () => {
  const one = nextRun("0 12 * * *", { from: "2026-05-05T13:00:00Z", zone: "UTC" });
  assert.equal(one.toISOString(), "2026-05-06T12:00:00.000Z");
});

/* --------------------------------------------------------------- time zones */

test("projects in an explicit IANA zone", () => {
  const runs = nextRuns("0 9 * * *", { from: "2026-01-01T00:00:00Z", count: 2, zone: "Asia/Shanghai" });
  assert.deepEqual(runs.map((d) => wall(d, "Asia/Shanghai")), [
    "2026-01-01 09:00",
    "2026-01-02 09:00"
  ]);
  // 09:00 in Shanghai is 01:00 UTC
  assert.equal(runs[0].toISOString(), "2026-01-01T01:00:00.000Z");
});

test("skips a wall-clock time that DST removes", () => {
  // 2024-03-10: US clocks jump 02:00 -> 03:00, so 02:30 never happens
  const runs = nextRuns("30 2 * * *", { from: "2024-03-09T12:00:00Z", count: 2, zone: "America/New_York" });
  assert.deepEqual(runs.map((d) => wall(d, "America/New_York")), [
    "2024-03-11 02:30",
    "2024-03-12 02:30"
  ]);
});

test("emits a repeated wall-clock time twice when DST falls back", () => {
  // 2024-11-03: 02:00 EDT falls back to 01:00 EST, so 01:30 happens twice
  const runs = nextRuns("30 1 * * *", { from: "2024-11-02T12:00:00Z", count: 2, zone: "America/New_York" });
  assert.deepEqual(runs.map((d) => d.toISOString()), [
    "2024-11-03T05:30:00.000Z",
    "2024-11-03T06:30:00.000Z"
  ]);
  assert.deepEqual(runs.map((d) => wall(d, "America/New_York")), [
    "2024-11-03 01:30",
    "2024-11-03 01:30"
  ]);
});

/* -------------------------------------------------------------- describing */

test("uses a window instead of listing every timestamp", () => {
  const d = describeCron("*/15 9-18 * * 1-5");
  assert.match(d.zh, /09:00–18:59 之间每 15 分钟/);
  assert.doesNotMatch(d.zh, /个时刻/);
  assert.match(d.en, /every 15 minutes between 09:00 and 18:59/i);
});

test("does not double up frequency words", () => {
  assert.equal(describeCron("*/5 * * * *").zh, "每 5 分钟");
  assert.equal(describeCron("0 */6 * * *").zh, "每 6 小时（整点）");
  assert.match(describeCron("0 0 1 1 *").zh, /^每年 1 月 1 日/);
  assert.doesNotMatch(describeCron("0 0 1 1 *").zh, /每月/);
});

test("says AND when a stepped day field meets a weekday", () => {
  const d = describeCron("0 0 */2 * 1");
  assert.match(d.zh, /且/);
  assert.equal(d.dayOr, false);
});

test("describes common schedules in Chinese", () => {
  const cases = {
    "*/5 * * * *": /每 5 分钟/,
    "0 9 * * 1-5": /周一至周五.*09:00/,
    "0 0 * * 0": /周日/,
    "30 2 1 * *": /1 日.*02:30/,
    "0 0 1 1 *": /1 月/
  };
  for (const [expr, re] of Object.entries(cases)) {
    assert.match(describeCron(expr).zh, re, expr);
  }
});

test("describes common schedules in English", () => {
  assert.match(describeCron("*/5 * * * *").en, /every 5 minutes/i);
  assert.match(describeCron("0 9 * * 1-5").en, /Monday through Friday/i);
});

test("flags the OR rule in the description", () => {
  const d = describeCron("0 0 13 * 5");
  assert.equal(d.dayOr, true);
  assert.match(d.zh, /或/);
});

/* --------------------------------------------------------------- exporters */

test("exports crontab, systemd, actions and kubernetes", () => {
  assert.match(toCrontab("0 9 * * 1-5").text, /^# .+\n0 9 \* \* 1-5 /);
  assert.equal(toSystemd("0 9 * * 1-5").text, "OnCalendar=Mon..Fri *-*-* 09:00:00");
  assert.match(toActions("*/5 * * * *").text, /cron: '\*\/5 \* \* \* \*'/);
  const k8s = toKubernetes("0 9 * * *", { name: "nightly" });
  assert.match(k8s.text, /schedule: "0 9 \* \* \*"/);
  assert.match(k8s.text, /name: nightly/);
});

test("systemd keeps comma lists", () => {
  const result = toSystemd("0 9,18 * * *");
  assert.equal(result.lossless, true);
  assert.equal(result.text, "OnCalendar=*-*-* 09,18:00:00");
});

test("systemd turns a day OR weekday schedule into two unioned lines", () => {
  const result = toSystemd("0 0 13 * 5");
  assert.equal(result.lossless, true);
  assert.equal(result.text.split("\n").length, 2);
  assert.match(result.text, /-13 /);
  assert.match(result.text, /^OnCalendar=Fri /m);
});

test("systemd admits loss when both day fields are AND-ed", () => {
  const result = toSystemd("0 0 */2 * 1");
  assert.equal(result.lossless, false);
  assert.match(result.note, /无法表达/);
});

/* ------------------------------------------------------------------- load */

test("hourlyLoad counts firing minutes per hour", () => {
  const load = hourlyLoad("*/15 * * * *", { from: "2026-01-01T00:00:00Z", hours: 2, zone: "UTC" });
  assert.equal(load.length, 2);
  assert.equal(load[0].count, 4);
  const zero = hourlyLoad("0 3 * * *", { from: "2026-01-01T00:00:00Z", hours: 2, zone: "UTC" });
  assert.equal(zero[0].count, 0);
});
