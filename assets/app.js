/* ==========================================================================
   cronlens playground
   Everything is local: parse -> describe -> project -> export.
   ========================================================================== */

import {
  describe as describeCron,
  nextRuns,
  hourlyLoad,
  wallClock,
  EXPORTERS
} from "../src/cronlens.mjs";

const $ = (id) => document.getElementById(id);

const els = {
  expr: $("expr"),
  hl: $("hl"),
  card: document.querySelector(".expr-card"),
  zh: $("desc-zh"),
  en: $("desc-en"),
  err: $("err"),
  presets: $("presets"),
  runs: $("runs"),
  runsNote: $("runs-note"),
  zone: $("zone"),
  heat: $("heat"),
  heatAxis: $("heat-axis"),
  tabs: $("tabs"),
  pre: document.querySelector("#export-pre code"),
  note: $("export-note"),
  heatNote: $("heat-note"),
  copyExpr: $("btn-copy-expr"),
  copyExport: $("btn-copy-export"),
  toast: $("toast")
};

const PRESETS = [
  { label: "每 5 分钟", expr: "*/5 * * * *" },
  { label: "每小时整点", expr: "0 * * * *" },
  { label: "每天 09:00", expr: "0 9 * * *" },
  { label: "工作日 09:00", expr: "0 9 * * 1-5" },
  { label: "工作时间每 15 分钟", expr: "*/15 9-18 * * 1-5" },
  { label: "每周一 00:00", expr: "0 0 * * 1" },
  { label: "每月 1 日 02:30", expr: "30 2 1 * *" },
  { label: "13 日或周五", expr: "0 0 13 * 5" },
  { label: "每年 1 月 1 日", expr: "0 0 1 1 *" }
];

const ZONES = [
  ["local", "本机"],
  ["UTC", "UTC"],
  ["Asia/Shanghai", "上海"],
  ["Asia/Tokyo", "东京"],
  ["Asia/Singapore", "新加坡"],
  ["Europe/London", "伦敦"],
  ["Europe/Berlin", "柏林"],
  ["America/New_York", "纽约"],
  ["America/Los_Angeles", "洛杉矶"],
  ["Australia/Sydney", "悉尼"]
];

const EXPORT_TABS = [
  ["crontab", "crontab"],
  ["systemd", "systemd"],
  ["actions", "GitHub Actions"],
  ["kubernetes", "Kubernetes"]
];

const CN_DOW = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
/** heatmap rows read Monday..Sunday */
const ROW_ORDER = [1, 2, 3, 4, 5, 6, 0];

const state = {
  zone: "local",
  tab: "crontab",
  ok: false,
  lastGood: null
};

/* ------------------------------------------------------------------ helpers */

function toast(message) {
  els.toast.textContent = message;
  els.toast.classList.add("on");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => els.toast.classList.remove("on"), 1700);
}

function copy(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(
      () => toast("已复制"),
      () => fallbackCopy(text)
    );
  } else {
    fallbackCopy(text);
  }
}

function fallbackCopy(text) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;top:-1000px;opacity:0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch (err) {
    ok = false;
  }
  ta.remove();
  toast(ok ? "已复制" : "复制失败，请手动选择");
}

function zoneOffsetLabel(zone) {
  try {
    const now = new Date();
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone === "local" ? undefined : zone,
      timeZoneName: "shortOffset"
    }).formatToParts(now);
    const tz = parts.find((p) => p.type === "timeZoneName");
    if (!tz) return "";
    return tz.value.replace("GMT", "UTC");
  } catch (err) {
    return "";
  }
}

/* --------------------------------------------------------------- highlight */

function renderHighlight(value) {
  const nodes = [];
  const parts = value.split(/(\s+)/);
  let field = 0;

  for (const part of parts) {
    if (part === "") continue;
    if (/^\s+$/.test(part)) {
      const sep = document.createElement("span");
      sep.className = "sep";
      sep.textContent = part;
      nodes.push(sep);
      continue;
    }
    const span = document.createElement("span");
    span.className = "f" + Math.min(5, field + 1);
    span.textContent = part;
    nodes.push(span);
    field++;
  }

  els.hl.replaceChildren(...nodes);
  els.hl.scrollLeft = els.expr.scrollLeft;
}

/* ------------------------------------------------------------------- runs */

function formatRun(date, zone) {
  const w = wallClock(date.getTime(), zone);
  const dow = CN_DOW[w.dow];
  const pad = (n) => String(n).padStart(2, "0");
  return {
    day: `${pad(w.mo)}-${pad(w.d)}`,
    dow,
    time: `${pad(w.h)}:${pad(w.mi)}`
  };
}

function relative(date) {
  const diff = date.getTime() - Date.now();
  const mins = Math.round(diff / 60000);
  if (mins < 1) return "即将";
  if (mins < 60) return `${mins} 分钟后`;
  const hours = Math.round(mins / 60);
  if (hours < 36) return `${hours} 小时后`;
  const days = Math.round(hours / 24);
  if (days < 60) return `${days} 天后`;
  const months = Math.round(days / 30);
  if (months < 24) return `${months} 个月后`;
  return `${Math.round(months / 12)} 年后`;
}

function renderRuns(expr) {
  let runs = [];
  try {
    runs = nextRuns(expr, { count: 8, zone: state.zone });
  } catch (err) {
    runs = [];
  }

  if (!runs.length) {
    els.runs.replaceChildren();
    els.runsNote.textContent = "在接下来 12 年里不会触发——常见的写法错误是 2 月 30 日这类不存在的日期。";
    return;
  }

  const items = runs.map((date, i) => {
    const li = document.createElement("li");
    if (i === 0) li.classList.add("is-first");

    const idx = document.createElement("span");
    idx.className = "i";
    idx.textContent = String(i + 1).padStart(2, "0");

    const when = document.createElement("span");
    when.className = "when";
    const { day, dow, time } = formatRun(date, state.zone);
    const dayEl = document.createElement("span");
    dayEl.textContent = day + " ";
    const dowEl = document.createElement("b");
    dowEl.textContent = dow + " ";
    const timeEl = document.createElement("span");
    timeEl.textContent = time;
    when.append(dayEl, dowEl, timeEl);

    const rel = document.createElement("span");
    rel.className = "rel";
    rel.textContent = relative(date);

    li.append(idx, when, rel);
    return li;
  });

  els.runs.replaceChildren(...items);
  els.runsNote.textContent =
    "按 " + (state.zone === "local" ? "本机时区" : state.zone) + " 显示的墙钟时间；夏令时按真实时钟跳过或重复。";
}

/* ------------------------------------------------------------------- heat */

const heatCells = [];

function buildHeat() {
  const frag = document.createDocumentFragment();
  heatCells.length = 0;

  for (const dow of ROW_ORDER) {
    const lab = document.createElement("div");
    lab.className = "lab";
    lab.textContent = CN_DOW[dow];
    frag.appendChild(lab);

    const row = [];
    for (let h = 0; h < 24; h++) {
      const cell = document.createElement("div");
      cell.className = "cell";
      frag.appendChild(cell);
      row.push(cell);
    }
    heatCells.push(row);
  }
  els.heat.replaceChildren(frag);

  const axis = document.createDocumentFragment();
  const corner = document.createElement("span");
  axis.appendChild(corner);
  for (let h = 0; h < 24; h++) {
    const s = document.createElement("span");
    s.textContent = h % 6 === 0 ? String(h) : "";
    axis.appendChild(s);
  }
  els.heatAxis.replaceChildren(axis);
}

function renderHeat(expr) {
  const grid = ROW_ORDER.map(() => new Array(24).fill(0));
  let max = 0;

  try {
    const load = hourlyLoad(expr, { hours: 168, zone: state.zone });
    for (const entry of load) {
      const w = wallClock(entry.at.getTime(), state.zone);
      const row = ROW_ORDER.indexOf(w.dow);
      if (row < 0) continue;
      if (entry.count > grid[row][w.h]) grid[row][w.h] = entry.count;
      if (entry.count > max) max = entry.count;
    }
  } catch (err) {
    max = 0;
  }

  const total = grid.reduce((sum, row) => sum + row.reduce((a, b) => a + b, 0), 0);
  if (els.heatNote) {
    els.heatNote.textContent = total
      ? "颜色越亮，这个小时内触发的分钟数越多。"
      : "未来 7 天不会触发——空表不代表出错，换个表达式再看看。";
  }

  for (let r = 0; r < heatCells.length; r++) {
    for (let h = 0; h < 24; h++) {
      const value = grid[r][h];
      const cell = heatCells[r][h];
      if (!value) {
        cell.style.background = "rgba(255,255,255,0.035)";
        cell.title = "";
      } else {
        const strength = max ? value / max : 0;
        const alpha = 0.18 + 0.78 * Math.pow(strength, 0.6);
        cell.style.background = `rgba(245, 181, 68, ${alpha.toFixed(3)})`;
        cell.title = `${CN_DOW[ROW_ORDER[r]]} ${String(h).padStart(2, "0")}:00 — 每小时 ${value} 次`;
      }
    }
  }
}

/* ---------------------------------------------------------------- exports */

function renderExport(expr) {
  let result;
  try {
    const fn = EXPORTERS[state.tab];
    result = fn(expr);
  } catch (err) {
    els.pre.textContent = "—";
    els.note.textContent = "";
    return;
  }

  els.pre.textContent = result.text;
  if (result.note) {
    els.note.textContent = (result.lossless ? "" : "⚠ ") + result.note;
    els.note.classList.toggle("is-warn", !result.lossless);
  } else {
    els.note.textContent = "";
    els.note.classList.remove("is-warn");
  }
}

function buildTabs() {
  const frag = document.createDocumentFragment();
  for (const [id, label] of EXPORT_TABS) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.dataset.tab = id;
    if (id === state.tab) b.classList.add("is-on");
    b.addEventListener("click", () => {
      state.tab = id;
      for (const other of els.tabs.children) other.classList.toggle("is-on", other === b);
      renderExport(els.expr.value.trim() || "0 9 * * 1-5");
    });
    frag.appendChild(b);
  }
  els.tabs.replaceChildren(frag);
}

/* ------------------------------------------------------------------ presets */

function buildPresets() {
  const frag = document.createDocumentFragment();
  for (const preset of PRESETS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip";
    b.textContent = preset.label;
    b.dataset.expr = preset.expr;
    b.addEventListener("click", () => {
      els.expr.value = preset.expr;
      update(true);
    });
    frag.appendChild(b);
  }
  els.presets.replaceChildren(frag);
}

function syncPresets(expr) {
  for (const chip of els.presets.children) {
    chip.classList.toggle("is-on", chip.dataset.expr === expr);
  }
}

/** Blank every output when the expression cannot be parsed, so nothing stale
    (a previous schedule's export, a previous run list) survives on screen. */
function clearOutputs() {
  els.zh.hidden = true;
  els.zh.textContent = "";
  els.en.hidden = true;
  els.en.textContent = "";
  els.runs.replaceChildren();
  els.pre.textContent = "—";
  els.note.textContent = "";
  els.note.classList.remove("is-warn");
  syncPresets(null);
}

/* -------------------------------------------------------------------- zones */

function buildZones() {
  const frag = document.createDocumentFragment();
  for (const [value, label] of ZONES) {
    const opt = document.createElement("option");
    opt.value = value;
    const offset = zoneOffsetLabel(value);
    opt.textContent = offset ? `${label} ${offset}` : label;
    frag.appendChild(opt);
  }
  els.zone.replaceChildren(frag);
  els.zone.value = state.zone;
}

/* --------------------------------------------------------------------- URL */

function writeUrl(expr) {
  try {
    const params = new URLSearchParams();
    params.set("e", expr);
    if (state.zone !== "local") params.set("z", state.zone);
    history.replaceState(null, "", "#" + params.toString());
  } catch (err) {
    /* file:// blocks replaceState in some browsers; the page still works */
  }
}

function readUrl() {
  const raw = location.hash.replace(/^#/, "");
  if (!raw) return null;
  const params = new URLSearchParams(raw);
  return {
    expr: params.get("e"),
    zone: params.get("z")
  };
}

/* -------------------------------------------------------------------- main */

let timer = 0;

function update(immediate) {
  clearTimeout(timer);
  const run = () => {
    const raw = els.expr.value;
    const expr = raw.trim().replace(/\s+/g, " ");

    renderHighlight(raw);

    if (!expr) {
      els.card.classList.add("is-invalid");
      clearOutputs();
      els.err.hidden = false;
      els.err.textContent = "请输入 5 个字段，例如 0 9 * * 1-5";
      els.runsNote.textContent = "";
      state.ok = false;
      return;
    }

    try {
      const text = describeCron(expr);
      els.zh.hidden = false;
      els.en.hidden = false;
      els.zh.textContent = text.zh;
      els.en.textContent = text.en;
      els.err.hidden = true;
      els.err.textContent = "";
      els.card.classList.remove("is-invalid");
      state.ok = true;
      state.lastGood = expr;

      renderRuns(expr);
      renderHeat(expr);
      renderExport(expr);
      syncPresets(expr);
      writeUrl(expr);
    } catch (err) {
      els.card.classList.add("is-invalid");
      clearOutputs();
      els.err.hidden = false;
      const field = err.field ? `［${err.field}］` : "";
      els.err.textContent = field + err.message;
      state.ok = false;
      els.runsNote.textContent = "表达式有误，先修好它。";
    }
  };

  if (immediate) run();
  else timer = setTimeout(run, 90);
}

function boot() {
  const fromUrl = readUrl();
  if (fromUrl && fromUrl.expr) els.expr.value = fromUrl.expr;
  if (fromUrl && fromUrl.zone && ZONES.some(([z]) => z === fromUrl.zone)) {
    state.zone = fromUrl.zone;
  }

  buildZones();
  buildPresets();
  buildTabs();
  buildHeat();

  els.expr.addEventListener("input", () => update(false));
  els.expr.addEventListener("scroll", () => {
    els.hl.scrollLeft = els.expr.scrollLeft;
  });
  els.expr.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      update(true);
      els.expr.blur();
    }
  });

  els.zone.addEventListener("change", () => {
    state.zone = els.zone.value;
    update(true);
  });

  els.copyExpr.addEventListener("click", () => {
    const expr = els.expr.value.trim().replace(/\s+/g, " ");
    copy(expr || "0 9 * * 1-5");
  });

  els.copyExport.addEventListener("click", () => copy(els.pre.textContent));

  document.addEventListener("keydown", (e) => {
    const typing = document.activeElement === els.expr;
    if (e.key === "/" && !typing) {
      e.preventDefault();
      els.expr.focus();
      els.expr.select();
    } else if (e.key === "Escape" && typing) {
      els.expr.blur();
    }
  });

  window.addEventListener("hashchange", () => {
    const next = readUrl();
    if (next && next.expr && next.expr !== els.expr.value) {
      els.expr.value = next.expr;
      update(true);
    }
  });

  update(true);
}

boot();
