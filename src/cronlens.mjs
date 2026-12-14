/**
 * cronlens — read cron expressions like a human.
 *
 * A dependency-free parser, describer and projector for 5-field cron
 * expressions (Vixie/POSIX crontab), plus exporters for systemd, GitHub
 * Actions and Kubernetes.
 *
 * Works in Node 18+ and in browsers (native ESM).
 *
 * Semantics follow Vixie cron, which is what Linux, Alpine, BusyBox (mostly),
 * GitHub Actions and Kubernetes all implement:
 *
 *   - day-of-month and day-of-week are OR-ed only when *neither* field starts
 *     with "*". If either starts with "*", both must match (AND).
 *   - day-of-week accepts 0 and 7 for Sunday.
 *   - stepping a bare value, `5/10`, means `5-<max>/10`.
 *
 * @module cronlens
 */

const MS_MINUTE = 60000;
const MS_HOUR = 3600000;
const MINUTES_PER_DAY = 1440;

/** @typedef {'minute'|'hour'|'dom'|'month'|'dow'} FieldName */

const FIELDS = /** @type {const} */ (["minute", "hour", "dom", "month", "dow"]);

const MONTH_NAMES = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12
};

const DOW_NAMES = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6
};

const SPECS = {
  minute: { min: 0, max: 59, size: 60, label: "分钟", en: "minute" },
  hour: { min: 0, max: 23, size: 24, label: "小时", en: "hour" },
  dom: { min: 1, max: 31, size: 32, label: "日", en: "day-of-month" },
  month: { min: 1, max: 12, size: 13, label: "月", en: "month", names: MONTH_NAMES },
  dow: { min: 0, max: 7, size: 8, label: "星期", en: "day-of-week", names: DOW_NAMES }
};

const ALIASES = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *"
};

const ALIAS_LABELS = {
  "@yearly": "每年 1 月 1 日 00:00",
  "@monthly": "每月 1 日 00:00",
  "@weekly": "每周日 00:00",
  "@daily": "每天 00:00",
  "@hourly": "每小时整点"
};

/** Error thrown for anything the parser refuses, with the offending field. */
export class CronError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = "CronError";
    this.field = options.field || null;
    this.fieldIndex = options.fieldIndex ?? -1;
    this.token = options.token || "";
  }
}

/* ------------------------------------------------------------------ parsing */

function resolveName(token, names) {
  if (!names) return null;
  const key = token.toLowerCase();
  return Object.prototype.hasOwnProperty.call(names, key) ? names[key] : null;
}

function parseNumber(token, spec, label) {
  if (/^\d+$/.test(token)) {
    const n = Number(token);
    if (n < spec.min || n > spec.max) {
      throw new CronError(
        `${label}字段的取值 ${n} 超出范围 ${spec.min}-${spec.max}`,
        { token, field: label }
      );
    }
    return n;
  }
  const named = resolveName(token, spec.names);
  if (named !== null) return named;
  throw new CronError(`无法识别的${label}字段取值 “${token}”`, { token, field: label });
}

/**
 * Parse one of the five fields.
 * @returns {{set: Uint8Array, star: boolean, step: number|null, values: number[]}}
 */
function parseField(raw, spec, label) {
  const text = String(raw).trim();
  if (!text) {
    throw new CronError(`${label}字段为空`, { field: label });
  }

  const set = new Uint8Array(spec.size);
  let step = null;
  const star = text.charAt(0) === "*";
  const wild = text === "*";

  for (const chunk of text.split(",")) {
    if (!chunk) {
      throw new CronError(`${label}字段里有空的列表项（多余逗号？）`, { token: text, field: label });
    }
    const slash = chunk.split("/");
    if (slash.length > 2) {
      throw new CronError(`${label}字段 “${chunk}” 里出现了多个斜杠`, { token: chunk, field: label });
    }

    const head = slash[0];
    let stride = 1;
    if (slash.length === 2) {
      if (!/^\d+$/.test(slash[1])) {
        throw new CronError(`${label}字段的步长 “${slash[1]}” 不是整数`, { token: chunk, field: label });
      }
      stride = Number(slash[1]);
      if (stride < 1) {
        throw new CronError(`${label}字段的步长必须 ≥ 1`, { token: chunk, field: label });
      }
      step = step === null ? stride : Math.min(step, stride);
    }

    let lo;
    let hi;
    if (head === "*") {
      lo = spec.min;
      hi = spec.max;
    } else if (head.includes("-")) {
      const bounds = head.split("-");
      if (bounds.length !== 2) {
        throw new CronError(`${label}字段 “${chunk}” 的区间格式不对`, { token: chunk, field: label });
      }
      lo = parseNumber(bounds[0], spec, label);
      hi = parseNumber(bounds[1], spec, label);
      if (lo > hi) {
        throw new CronError(`${label}字段的区间 “${head}” 起点大于终点`, { token: chunk, field: label });
      }
    } else {
      lo = parseNumber(head, spec, label);
      // `5/10` means `5-max/10`; a lone value is a single hit
      hi = slash.length === 2 ? spec.max : lo;
    }

    for (let v = lo; v <= hi; v += stride) {
      const idx = spec === SPECS.dow ? v % 7 : v;
      set[idx] = 1;
    }
  }

  const values = [];
  for (let i = 0; i < set.length; i++) if (set[i]) values.push(i);
  if (!values.length) {
    throw new CronError(`${label}字段没有匹配到任何取值`, { token: text, field: label });
  }

  return { set, star, wild, step, values, text };
}

/**
 * Parse a cron expression.
 * @param {string} expression
 */
export function parse(expression) {
  const source = String(expression == null ? "" : expression).trim();
  if (!source) {
    throw new CronError("表达式为空");
  }

  const aliasKey = source.toLowerCase();
  let body = source;
  let alias = null;
  if (body.charAt(0) === "@") {
    if (!ALIASES[aliasKey]) {
      throw new CronError(
        `未知的别名 ${source}，可用：@yearly @monthly @weekly @daily @hourly`,
        { token: source }
      );
    }
    alias = aliasKey;
    body = ALIASES[aliasKey];
  }

  const parts = body.split(/\s+/);
  if (parts.length !== 5) {
    throw new CronError(
      parts.length < 5
        ? `只有 ${parts.length} 个字段，标准 cron 需要 5 个：分 时 日 月 周`
        : `有 ${parts.length} 个字段；标准 cron 是 5 个字段（不支持秒，也请不要写年份）`,
      { token: body }
    );
  }

  const minute = parseField(parts[0], SPECS.minute, "分钟");
  const hour = parseField(parts[1], SPECS.hour, "小时");
  const dom = parseField(parts[2], SPECS.dom, "日");
  const month = parseField(parts[3], SPECS.month, "月");
  const dow = parseField(parts[4], SPECS.dow, "星期");

  const fields = { minute, hour, dom, month, dow };
  const normalized = FIELDS.map((f) => fields[f].text).join(" ");

  return {
    source,
    alias,
    normalized,
    fields,
    dayOr: !dom.star && !dow.star
  };
}

/* ----------------------------------------------------------------- matching */

function weekdayOf(y, mo, d) {
  return new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
}

function daysInMonth(y, mo) {
  return new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

function dayMatches(parsed, y, mo, d) {
  const dom = parsed.fields.dom;
  const dow = parsed.fields.dow;
  const domOk = Boolean(dom.set[d]);
  const dowOk = Boolean(dow.set[weekdayOf(y, mo, d)]);
  /* Vixie: a leading star in either field switches the pair from OR to AND.
     A stepped star (every-other-day and friends) still counts as starred, so
     it keeps constraining the day — it only stops the weekday field from
     acting as an alternative. */
  return dom.star || dow.star ? domOk && dowOk : domOk || dowOk;
}

/* ----------------------------------------------------------- time zone glue */

const zoneFormatters = new Map();

function zoneFormatter(zone) {
  let fmt = zoneFormatters.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    });
    zoneFormatters.set(zone, fmt);
  }
  return fmt;
}

/**
 * Wall-clock parts for an instant.
 * `zone` may be "local" (the host zone) or any IANA name.
 */
export function wallClock(instant, zone = "local") {
  if (!zone || zone === "local") {
    const d = new Date(instant);
    return {
      y: d.getFullYear(),
      mo: d.getMonth() + 1,
      d: d.getDate(),
      h: d.getHours(),
      mi: d.getMinutes(),
      dow: d.getDay()
    };
  }
  const parts = zoneFormatter(zone).formatToParts(new Date(instant));
  const bag = {};
  for (const p of parts) if (p.type !== "literal") bag[p.type] = p.value;
  let h = Number(bag.hour);
  if (h === 24) h = 0;
  const y = Number(bag.year);
  const mo = Number(bag.month);
  const d = Number(bag.day);
  return { y, mo, d, h, mi: Number(bag.minute), dow: weekdayOf(y, mo, d) };
}

/* --------------------------------------------------------------- projection */

function nextMatchingMinute(set, from) {
  for (let m = from + 1; m < 60; m++) if (set[m]) return m;
  return null;
}

/**
 * The next `count` firing instants strictly after `from`.
 *
 * @param {string|ReturnType<typeof parse>} expression
 * @param {{from?: Date|number|string, count?: number, zone?: string}} [options]
 * @returns {Date[]}
 */
export function nextRuns(expression, options = {}) {
  const parsed = typeof expression === "string" ? parse(expression) : expression;
  const count = Math.max(1, Math.min(1000, options.count ?? 10));
  const zone = options.zone || "local";
  const fromMs = options.from ? new Date(options.from).getTime() : Date.now();
  if (!Number.isFinite(fromMs)) throw new CronError("from 不是合法的时间");

  const runs = [];
  let t = Math.floor(fromMs / MS_MINUTE) * MS_MINUTE + MS_MINUTE;
  const horizon = t + 12 * 366 * MINUTES_PER_DAY * MS_MINUTE;
  let guard = 0;

  while (runs.length < count && t <= horizon && guard++ < 200000) {
    const w = wallClock(t, zone);

    if (!parsed.fields.month.set[w.mo]) {
      const left = daysInMonth(w.y, w.mo) - w.d;
      t += (left * MINUTES_PER_DAY + (MINUTES_PER_DAY - (w.h * 60 + w.mi))) * MS_MINUTE;
      continue;
    }

    if (!dayMatches(parsed, w.y, w.mo, w.d)) {
      t += (MINUTES_PER_DAY - (w.h * 60 + w.mi)) * MS_MINUTE;
      continue;
    }

    if (!parsed.fields.hour.set[w.h]) {
      t += (60 - w.mi) * MS_MINUTE;
      continue;
    }

    if (!parsed.fields.minute.set[w.mi]) {
      const candidate = nextMatchingMinute(parsed.fields.minute.set, w.mi);
      t += (candidate === null ? 60 - w.mi : candidate - w.mi) * MS_MINUTE;
      continue;
    }

    runs.push(new Date(t));
    t += MS_MINUTE;
  }

  return runs;
}

/**
 * The single next firing instant, or null.
 */
export function nextRun(expression, options = {}) {
  const runs = nextRuns(expression, { ...options, count: 1 });
  return runs.length ? runs[0] : null;
}

/**
 * Does this expression ever fire? Useful for catching `0 0 30 2 *`.
 */
export function isSatisfiable(expression, options = {}) {
  return nextRuns(expression, { ...options, count: 1 }).length > 0;
}

/* -------------------------------------------------------------- describing */

const CN_DOW = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const EN_DOW = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const CN_MONTH = ["", "1 月", "2 月", "3 月", "4 月", "5 月", "6 月",
  "7 月", "8 月", "9 月", "10 月", "11 月", "12 月"];
const EN_MONTH = ["", "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"];

const pad2 = (n) => String(n).padStart(2, "0");

/** Collapse a sorted list of ints into runs: [1,2,3,5] -> [[1,3],[5,5]] */
function runsOf(values) {
  const out = [];
  let start = null;
  let prev = null;
  for (const v of values) {
    if (start === null) {
      start = prev = v;
      continue;
    }
    if (v === prev + 1) {
      prev = v;
      continue;
    }
    out.push([start, prev]);
    start = prev = v;
  }
  if (start !== null) out.push([start, prev]);
  return out;
}

function joinCn(items) {
  if (items.length <= 1) return items.join("");
  return items.slice(0, -1).join("、") + " 和 " + items[items.length - 1];
}

function joinEn(items) {
  if (items.length <= 1) return items.join("");
  return items.slice(0, -1).join(", ") + " and " + items[items.length - 1];
}

function cnDowList(values) {
  const groups = runsOf(values);
  return joinCn(groups.map(([a, b]) => {
    if (a === b) return CN_DOW[a % 7];
    if (b - a === 1) return CN_DOW[a % 7] + "、" + CN_DOW[b % 7];
    return CN_DOW[a % 7] + "至" + CN_DOW[b % 7];
  }));
}

function enDowList(values) {
  const groups = runsOf(values);
  return joinEn(groups.map(([a, b]) => {
    if (a === b) return EN_DOW[a % 7];
    if (b - a === 1) return EN_DOW[a % 7] + " and " + EN_DOW[b % 7];
    return EN_DOW[a % 7] + " through " + EN_DOW[b % 7];
  }));
}

function cnDayList(values) {
  const groups = runsOf(values);
  return joinCn(groups.map(([a, b]) => (a === b ? `${a} 日` : `${a}–${b} 日`)));
}

function enDayList(values) {
  const groups = runsOf(values);
  return joinEn(groups.map(([a, b]) => (a === b ? `day ${a}` : `days ${a}–${b}`)));
}

/** "09:00–18:59", or a list of hours, used as a window for stepped minutes. */
function hourWindowZh(h) {
  const v = h.values;
  if (v.length === 1) return `${pad2(v[0])}:00 起`;
  if (v[v.length - 1] - v[0] === v.length - 1) {
    return `${pad2(v[0])}:00–${pad2(v[v.length - 1])}:59 之间`;
  }
  return `${v.map((x) => `${pad2(x)} 点`).join("、")}各小时里`;
}

function hourWindowEn(h) {
  const v = h.values;
  if (v.length === 1) return `from ${pad2(v[0])}:00`;
  if (v[v.length - 1] - v[0] === v.length - 1) {
    return `between ${pad2(v[0])}:00 and ${pad2(v[v.length - 1])}:59`;
  }
  return `during hours ${joinEn(v.map((x) => pad2(x)))}`;
}

/** Chinese phrase for "when in the day", or null if it needs a date context. */
function timeOfDayZh(f) {
  const m = f.minute;
  const h = f.hour;

  if (h.wild && m.star && m.step) return `每 ${m.step} 分钟`;
  if (h.wild && m.wild) return "每分钟";
  if (h.wild) {
    if (m.values.length === 1) return `每小时的第 ${m.values[0]} 分钟`;
    return `每小时的 ${joinCn(m.values.map(String))} 分`;
  }
  if (m.wild) {
    if (h.step) return `每 ${h.step} 小时（整点起的每一分钟）`;
    return `${joinCn(h.values.map((x) => `${pad2(x)} 点`))}期间每分钟`;
  }
  if (h.star && h.step) {
    if (m.values.length === 1) {
      return m.values[0] === 0
        ? `每 ${h.step} 小时（整点）`
        : `每 ${h.step} 小时的第 ${m.values[0]} 分钟`;
    }
  }

  /* a stepped minute field inside a fixed hour window reads far better as
     prose than as an enumeration of forty timestamps */
  if (m.step) {
    return `${hourWindowZh(h)}每 ${m.step} 分钟`;
  }

  const combos = [];
  for (const hh of h.values) for (const mm of m.values) combos.push(`${pad2(hh)}:${pad2(mm)}`);
  if (combos.length <= 6) return combos.join("、");
  return combos.slice(0, 6).join("、") + ` 等 ${combos.length} 个时刻`;
}

function timeOfDayEn(f) {
  const m = f.minute;
  const h = f.hour;

  if (h.wild && m.star && m.step) return `every ${m.step} minutes`;
  if (h.wild && m.wild) return "every minute";
  if (h.wild) {
    if (m.values.length === 1) return `at minute ${m.values[0]} of every hour`;
    return `at minutes ${joinEn(m.values.map(String))} of every hour`;
  }
  if (m.wild) {
    if (h.step) return `every ${h.step} hours`;
    return `every minute during hours ${joinEn(h.values.map((x) => pad2(x)))}`;
  }
  if (h.star && h.step) {
    if (m.values.length === 1) {
      return m.values[0] === 0
        ? `every ${h.step} hours on the hour`
        : `at minute ${m.values[0]} of every ${h.step} hours`;
    }
  }
  if (m.step) {
    return `every ${m.step} minutes ${hourWindowEn(h)}`;
  }
  const combos = [];
  for (const hh of h.values) for (const mm of m.values) combos.push(`${pad2(hh)}:${pad2(mm)}`);
  if (combos.length <= 6) return `at ${combos.join(", ")}`;
  return `at ${combos.slice(0, 6).join(", ")} and ${combos.length - 6} more`;
}

/**
 * The day clause. Uses the Vixie rule: OR only when neither day field starts
 * with a star; otherwise the two fields are AND-ed.
 */
function dayPhraseZh(parsed) {
  const { dom, month, dow } = parsed.fields;
  const useOr = !dom.star && !dow.star;

  const monthTxt = month.wild
    ? ""
    : `每年 ${joinCn(month.values.map((x) => CN_MONTH[x]))}`;

  let domTxt = "";
  if (!dom.wild) {
    domTxt = dom.step
      ? `每 ${dom.step} 天（从 ${dom.values[0]} 日开始）`
      : cnDayList(dom.values);
  }
  const dowTxt = dow.wild ? "" : cnDowList(dow.values);

  const domClause = domTxt.startsWith("每 ") ? `每月${domTxt}` : `每月 ${domTxt}`;

  let base;
  let usesMonthly = false;
  if (domTxt && dowTxt) {
    base = `${domClause} ${useOr ? "或" : "且"} 每${dowTxt}`;
    usesMonthly = true;
  } else if (domTxt) {
    base = domClause;
    usesMonthly = true;
  } else if (dowTxt) {
    base = `每${dowTxt}`;
  } else {
    base = "每天";
  }

  if (!monthTxt) return base;

  if (usesMonthly) {
    if (month.values.length === 1) return base.replace(/^每月\s?/, monthTxt + " ");
    return base.replace(/^每月\s?/, monthTxt + "的 ");
  }
  if (dowTxt) return `${monthTxt}的${base.replace(/^每/, "每")}`;
  return `${monthTxt}的每天`;
}

function dayPhraseEn(parsed) {
  const { dom, month, dow } = parsed.fields;
  const useOr = !dom.star && !dow.star;

  const monthTxt = month.wild
    ? ""
    : `in ${joinEn(month.values.map((x) => EN_MONTH[x]))}`;

  let domTxt = "";
  if (!dom.wild) {
    domTxt = dom.step
      ? `every ${dom.step} days starting on day ${dom.values[0]}`
      : `on ${enDayList(dom.values)}`;
  }
  const dowTxt = dow.wild ? "" : `on ${enDowList(dow.values)}`;

  let base;
  let usesMonthly = false;
  if (domTxt && dowTxt) {
    base = `${domTxt} ${useOr ? "or" : "and"} ${dowTxt}`;
    usesMonthly = true;
  } else if (domTxt) {
    base = domTxt;
    usesMonthly = true;
  } else if (dowTxt) {
    base = dowTxt;
  } else {
    base = "every day";
  }

  if (!monthTxt) return base;
  if (usesMonthly) return `${base}, ${monthTxt}`;
  if (dowTxt) return `${base} ${monthTxt}`;
  return `${base} ${monthTxt}`;
}

/**
 * Human readable description in Chinese and English.
 * @param {string|ReturnType<typeof parse>} expression
 */
export function describe(expression) {
  const parsed = typeof expression === "string" ? parse(expression) : expression;

  if (parsed.alias) {
    const zh = ALIAS_LABELS[parsed.alias] || parsed.alias;
    const enMap = {
      "@yearly": "once a year, on 1 January at 00:00",
      "@monthly": "once a month, on day 1 at 00:00",
      "@weekly": "once a week, on Sunday at 00:00",
      "@daily": "every day at 00:00",
      "@hourly": "every hour on the hour"
    };
    return {
      zh: `${zh}（${parsed.alias}）`,
      en: `${enMap[parsed.alias]} (${parsed.alias})`,
      dayOr: false,
      summary: zh
    };
  }

  const timeZh = timeOfDayZh(parsed.fields);
  const timeEn = timeOfDayEn(parsed.fields);
  const dayZh = dayPhraseZh(parsed);
  const dayEn = dayPhraseEn(parsed);

  /* "每天" + "每 5 分钟" would be redundant: the time phrase already recurs. */
  const zh = dayZh === "每天" && timeZh.startsWith("每")
    ? timeZh
    : dayZh === "每天"
      ? `每天 ${timeZh}`
      : `${dayZh} ${timeZh}`;

  const en = dayEn === "every day"
    ? (timeEn === "every minute" ? "Every minute, every day" : `${capitalise(timeEn)}, every day`)
    : `${capitalise(timeEn)}, ${dayEn}`;

  return {
    zh: zh.replace(/\s+/g, " ").trim(),
    en: en.replace(/\s+/g, " ").trim(),
    dayOr: !parsed.fields.dom.star && !parsed.fields.dow.star,
    summary: zh
  };
}

function capitalise(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/* --------------------------------------------------------------- exporters */

function sysPart(field) {
  if (field.wild) return "*";
  if (field.star && field.step) return `0/${field.step}`;
  if (!field.star && field.step) return `${pad2(field.values[0])}/${field.step}`;
  return field.values.map(pad2).join(",");
}

function sysDow(field) {
  const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return runsOf(field.values)
    .map(([a, b]) => {
      if (a === b) return names[a % 7];
      if (b - a === 1) return names[a % 7] + "," + names[b % 7];
      return names[a % 7] + ".." + names[b % 7];
    })
    .join(",");
}

/**
 * systemd `OnCalendar=` translation.
 *
 * Two nice properties: systemd unions repeated OnCalendar lines, which is
 * exactly what cron's day-of-month OR day-of-week means; and systemd accepts
 * comma lists, so `0 9,18 * * *` is lossless.
 */
export function toSystemd(expression) {
  const parsed = typeof expression === "string" ? parse(expression) : expression;
  const { minute, hour, dom, month, dow } = parsed.fields;
  const notes = [];

  const timePart = `${sysPart(hour)}:${sysPart(minute)}:00`;
  const monthPart = month.wild ? "*" : month.values.map(pad2).join(",");

  const lines = [];
  const dayOr = !dom.star && !dow.star && !dom.wild && !dow.wild;

  if (dayOr) {
    lines.push(`*-${monthPart}-${dom.values.map(pad2).join(",")} ${timePart}`);
    lines.push(`${sysDow(dow)} *-*-* ${timePart}`);
  } else if (!dow.wild) {
    if (!dom.wild) notes.push("日与星期同时限制（且关系），OnCalendar 无法表达，只保留了星期");
    lines.push(`${sysDow(dow)} *-*-* ${timePart}`);
  } else if (!dom.wild) {
    if (dom.step) notes.push("日的步长无法精确表达");
    lines.push(`*-${monthPart}-${dom.values.map(pad2).join(",")} ${timePart}`);
  } else if (!month.wild) {
    lines.push(`*-${monthPart}-* ${timePart}`);
  } else {
    lines.push(`*-*-* ${timePart}`);
  }

  return {
    text: lines.map((l) => `OnCalendar=${l}`).join("\n"),
    lossless: notes.length === 0,
    note: notes.join("；")
  };
}

/** GitHub Actions schedule block (always evaluated in UTC). */
export function toActions(expression) {
  const parsed = typeof expression === "string" ? parse(expression) : expression;
  return {
    text: `on:\n  schedule:\n    - cron: '${parsed.normalized}'  # UTC`,
    lossless: true,
    note: "GitHub Actions 的 schedule 只接受 UTC；最短间隔为 5 分钟，且高峰时段可能延迟。"
  };
}

/** Kubernetes CronJob manifest. */
export function toKubernetes(expression, options = {}) {
  const parsed = typeof expression === "string" ? parse(expression) : expression;
  const name = options.name || "scheduled-job";
  const image = options.image || "busybox:1.36";
  const command = options.command || '["/bin/sh", "-c", "date"]';
  const text = [
    "apiVersion: batch/v1",
    "kind: CronJob",
    "metadata:",
    `  name: ${name}`,
    "spec:",
    `  schedule: "${parsed.normalized}"`,
    `  timeZone: "${options.timeZone || "Etc/UTC"}"   # 需要 Kubernetes >= 1.27`,
    "  jobTemplate:",
    "    spec:",
    "      template:",
    "        spec:",
    "          restartPolicy: OnFailure",
    "          containers:",
    `            - name: ${name}`,
    `              image: ${image}`,
    `              command: ${command}`
  ].join("\n");
  return { text, lossless: true, note: "timeZone 字段要求 Kubernetes 1.27 及以上。" };
}

/** The expression in plain crontab form, with a comment carrying the meaning. */
export function toCrontab(expression) {
  const parsed = typeof expression === "string" ? parse(expression) : expression;
  const { zh } = describe(parsed);
  return {
    text: `# ${zh}\n${parsed.normalized} /path/to/command`,
    lossless: true,
    note: ""
  };
}

export const EXPORTERS = {
  crontab: toCrontab,
  systemd: toSystemd,
  actions: toActions,
  kubernetes: toKubernetes
};

/* -------------------------------------------------------------------- misc */

/** Normalised 5-field form of an expression (aliases expanded). */
export function normalize(expression) {
  return parse(expression).normalized;
}

/** All fields as plain number arrays, for UI breakdowns. */
export function fieldValues(expression) {
  const parsed = typeof expression === "string" ? parse(expression) : expression;
  return {
    minute: parsed.fields.minute.values,
    hour: parsed.fields.hour.values,
    dom: parsed.fields.dom.values,
    month: parsed.fields.month.values,
    dow: parsed.fields.dow.values
  };
}

/**
 * Fire density per wall-clock hour, for the next `hours` hours.
 * Used by the playground's week heatmap; not needed by the CLI.
 *
 * @returns {{at: Date, count: number}[]}
 */
export function hourlyLoad(expression, options = {}) {
  const parsed = typeof expression === "string" ? parse(expression) : expression;
  const zone = options.zone || "local";
  const hours = Math.max(1, Math.min(24 * 14, options.hours ?? 168));
  const fromMs = options.from ? new Date(options.from).getTime() : Date.now();
  const out = [];

  let t = Math.floor(fromMs / MS_HOUR) * MS_HOUR;
  for (let i = 0; i < hours; i++) {
    const w = wallClock(t, zone);
    const dayOk = dayMatches(parsed, w.y, w.mo, w.d);
    const hourOk = parsed.fields.hour.set[w.h];
    const count = dayOk && hourOk ? parsed.fields.minute.values.length : 0;
    out.push({ at: new Date(t), count });
    t += MS_HOUR;
  }
  return out;
}

export default {
  parse,
  describe,
  nextRuns,
  nextRun,
  isSatisfiable,
  normalize,
  fieldValues,
  hourlyLoad,
  wallClock,
  toCrontab,
  toSystemd,
  toActions,
  toKubernetes,
  EXPORTERS,
  CronError
};
