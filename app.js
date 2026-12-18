"use strict";

// Punch In: a shared daily-todo tracker for two people.
// Static site; data lives in data.json in a (private) GitHub repo, read and
// written through the GitHub Contents API. Every punch-in is a commit.

const DATA_PATH = "data.json";
const POLL_MS = 15000;
const FLUSH_DELAY_MS = 600;

const DEFAULT_STATE = {
  version: 1,
  people: ["Player 1", "Player 2"],
  tasks: [
    { id: "gym", name: "Gym", emoji: "🏋️", target: 1, owner: "both" },
    { id: "veg", name: "Eat vegetables", emoji: "🥦", target: 2, owner: "both" },
    { id: "water", name: "Drink water", emoji: "💧", target: 6, owner: "both" },
    { id: "bathroom", name: "Bathroom", emoji: "🚽", target: 1, owner: "both" },
  ],
  // checks[date][personIndex][taskId] = count
  checks: {},
  // period tracking: off (null) or the index of the person being tracked
  periodPerson: null,
  periods: [],   // [{ start: "YYYY-MM-DD", end: "YYYY-MM-DD" | null }]
  specials: [],  // [{ id, name, emoji, date: "YYYY-MM-DD", yearly: bool }]
};

// ---------- config (this device only) ----------
const cfg = {
  get repo() { return localStorage.getItem("punchin.repo") || ""; },
  set repo(v) { localStorage.setItem("punchin.repo", v); },
  get token() { return localStorage.getItem("punchin.token") || ""; },
  set token(v) { localStorage.setItem("punchin.token", v); },
  get me() { const v = localStorage.getItem("punchin.me"); return v === null ? null : Number(v); },
  set me(v) { localStorage.setItem("punchin.me", String(v)); },
  get view() { return localStorage.getItem("punchin.view") || "week"; },
  set view(v) { localStorage.setItem("punchin.view", v); },
  get showPeriod() { return localStorage.getItem("punchin.showPeriod") !== "0"; },
  set showPeriod(v) { localStorage.setItem("punchin.showPeriod", v ? "1" : "0"); },
  clear() { ["repo", "token", "me", "view", "showPeriod"].forEach(k => localStorage.removeItem("punchin." + k)); },
};

// ---------- helpers ----------
const $ = id => document.getElementById(id);
const clone = o => JSON.parse(JSON.stringify(o));

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (v === true) el.setAttribute(k, "");
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

function dateKey(d) {
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function parseKey(k) { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); }
function addDays(k, n) { const d = parseKey(k); d.setDate(d.getDate() + n); return dateKey(d); }
const todayKey = () => dateKey(new Date());
const daysBetween = (a, b) => Math.round((parseKey(b) - parseKey(a)) / 864e5);
const minKey = (a, b) => (a < b ? a : b);
const avg = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const fmtDay = k => parseKey(k).toLocaleDateString(undefined, { month: "short", day: "numeric" });
function ordinal(n) {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th");
  return n + s;
}
// Same month/day in year y (Feb 29 falls back to Feb 28 in non-leap years).
function mdKey(y, m, d) {
  const last = new Date(y, m, 0).getDate();
  return dateKey(new Date(y, m - 1, Math.min(d, last)));
}

function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function b64decode(b64) {
  const bin = atob(b64.replace(/\s/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

let statusTimer;
function setStatus(msg, isError) {
  const el = $("status");
  el.textContent = msg || "";
  el.classList.toggle("error", !!isError);
  clearTimeout(statusTimer);
  if (msg && !isError) statusTimer = setTimeout(() => (el.textContent = ""), 2500);
}

// ---------- GitHub API ----------
class GhError extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}

async function gh(path, opts = {}) {
  const res = await fetch("https://api.github.com" + path, {
    ...opts,
    cache: "no-store",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + cfg.token,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(opts.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).message || msg; } catch (_) {}
    throw new GhError(res.status, msg);
  }
  return res.json();
}

async function fetchRemote() {
  try {
    const file = await gh(`/repos/${cfg.repo}/contents/${DATA_PATH}?t=${Date.now()}`);
    return { data: normalize(JSON.parse(b64decode(file.content))), sha: file.sha };
  } catch (e) {
    if (e.status === 404) return { data: clone(DEFAULT_STATE), sha: null }; // first run
    throw e;
  }
}

async function putRemote(data, sha, message) {
  const body = { message, content: b64encode(JSON.stringify(data, null, 1) + "\n") };
  if (sha) body.sha = sha;
  const res = await gh(`/repos/${cfg.repo}/contents/${DATA_PATH}`, { method: "PUT", body: JSON.stringify(body) });
  return res.content.sha;
}

function normalize(d) {
  d.people = Array.isArray(d.people) && d.people.length === 2 ? d.people : clone(DEFAULT_STATE.people);
  d.tasks = Array.isArray(d.tasks) ? d.tasks : [];
  d.checks = d.checks && typeof d.checks === "object" ? d.checks : {};
  d.periods = Array.isArray(d.periods) ? d.periods : [];
  d.specials = Array.isArray(d.specials) ? d.specials : [];
  if (d.periodPerson !== 0 && d.periodPerson !== 1) d.periodPerson = null;
  return d;
}

// ---------- state + sync ----------
// remote:  last state known to be on GitHub (with its sha)
// pending: ops not yet committed; `state` = remote with pending applied
let remote = null, remoteSha = null, state = null;
let pending = [];
let flushing = false, flushTimer = null;

function rebuild() {
  state = clone(remote);
  pending.forEach(op => op.fn(state));
}

function doOp(fn, label) {
  pending.push({ fn, label });
  fn(state);
  render();
  clearTimeout(flushTimer);
  flushTimer = setTimeout(flush, FLUSH_DELAY_MS);
}

async function flush() {
  if (flushing || !pending.length) return;
  flushing = true;
  const ops = pending.splice(0);
  const message = [...new Set(ops.map(o => o.label))].join("; ").slice(0, 200) || "Update";
  let retryIn = FLUSH_DELAY_MS;
  try {
    for (let attempt = 0; ; attempt++) {
      const next = clone(remote);
      ops.forEach(op => op.fn(next));
      try {
        remoteSha = await putRemote(next, remoteSha, message);
        remote = next;
        break;
      } catch (e) {
        // 409/422: someone else committed first; replay on top of theirs.
        if ((e.status === 409 || e.status === 422) && attempt < 5) {
          ({ data: remote, sha: remoteSha } = await fetchRemote());
          continue;
        }
        throw e;
      }
    }
    setStatus("Saved ✓");
  } catch (e) {
    pending = ops.concat(pending); // keep them; try again later
    setStatus(explain(e) + " Will retry.", true);
    retryIn = 10000;
  } finally {
    flushing = false;
    rebuild();
    render();
    // Ops may have arrived while we were saving; their timer found us busy.
    if (pending.length) {
      clearTimeout(flushTimer);
      flushTimer = setTimeout(flush, retryIn);
    }
  }
}

async function poll() {
  if (!cfg.token || flushing || pending.length || document.hidden) return;
  try {
    const r = await fetchRemote();
    if (r.sha !== remoteSha && !flushing && !pending.length) {
      remote = r.data; remoteSha = r.sha;
      rebuild();
      render();
    }
  } catch (e) {
    setStatus(explain(e), true);
  }
}

function explain(e) {
  if (e instanceof GhError) {
    if (e.status === 401) return "GitHub rejected the token (expired?).";
    if (e.status === 403) return "Token can't write to that repo: it needs Contents read & write.";
    if (e.status === 404) return "Repo not found, or the token can't see it.";
    return `GitHub error ${e.status}: ${e.message}.`;
  }
  return navigator.onLine === false ? "You're offline." : "Couldn't reach GitHub.";
}

// ---------- operations (must be safe to replay on any state) ----------
const findTask = (s, id) => s.tasks.find(t => t.id === id);

function opCheck(date, person, taskId, delta) {
  const t = findTask(state, taskId);
  const verb = delta > 0 ? "✓" : "undo";
  doOp(s => {
    const task = findTask(s, taskId);
    if (!task) return;
    const day = (s.checks[date] ||= {});
    const mine = (day[person] ||= {});
    const n = Math.max(0, Math.min((mine[taskId] || 0) + delta, task.target));
    if (n) mine[taskId] = n; else delete mine[taskId];
    if (!Object.keys(mine).length) delete day[person];
    if (!Object.keys(day).length) delete s.checks[date];
  }, `${state.people[person]}: ${t.emoji} ${t.name} ${verb} (${date})`);
}

function opEditTask(id, changes) {
  doOp(s => { const t = findTask(s, id); if (t) Object.assign(t, changes); }, `Edit todo ${id}`);
}

const MAX_PERIOD = 10;           // an un-ended period is assumed over after this many days
const sortPeriods = s => s.periods.sort((a, b) => (a.start < b.start ? -1 : 1));
const periodEnd = p => p.end || addDays(p.start, MAX_PERIOD - 1);
const periodAt = (s, date) => s.periods.find(p => p.start <= date && date <= periodEnd(p));
// The period that "Period ended" on `date` would close: latest one started within ~2 weeks before.
const periodToEnd = (s, date) =>
  s.periods.filter(p => p.start <= date && daysBetween(p.start, date) < MAX_PERIOD + 4).pop();

function opPeriodStart(date) {
  doOp(s => {
    if (periodAt(s, date)) return;
    s.periods.push({ start: date, end: null });
    sortPeriods(s);
  }, `🩸 Period started (${date})`);
}
function opPeriodEnd(date) {
  doOp(s => { const p = periodToEnd(s, date); if (p) p.end = date; }, `🩸 Period ended (${date})`);
}
function opPeriodRemove(start) {
  doOp(s => { s.periods = s.periods.filter(p => p.start !== start); }, `🩸 Remove period (${start})`);
}
function opEditSpecial(id, changes) {
  doOp(s => { const x = s.specials.find(sp => sp.id === id); if (x) Object.assign(x, changes); }, `Edit date ${id}`);
}

// ---------- cycle predictions ----------
// Everything is derived from the list of periods: average cycle length from
// the gaps between starts (last 6, ignoring implausible ones), average period
// length from ended periods, ovulation ~14 days before each next start.
function cycleInfo(s) {
  const today = todayKey();
  const periods = s.periods.slice().sort((a, b) => (a.start < b.start ? -1 : 1));
  const starts = periods.map(p => p.start);
  const gaps = [];
  for (let i = 1; i < starts.length; i++) {
    const g = daysBetween(starts[i - 1], starts[i]);
    if (g >= 15 && g <= 60) gaps.push(g);
  }
  const len = Math.round(avg(gaps.slice(-6))) || 28;
  const plen = Math.round(avg(periods.filter(p => p.end)
    .map(p => daysBetween(p.start, p.end) + 1).filter(n => n >= 1 && n <= MAX_PERIOD).slice(-6))) || 5;

  const actual = new Set(), predicted = new Set(), fertile = new Set(), ovulation = new Set();
  for (const p of periods) {
    const end = p.end || minKey(today, periodEnd(p));
    for (let d = p.start; d <= end; d = addDays(d, 1)) actual.add(d);
  }

  const last = starts[starts.length - 1] || null;
  let next = null, late = 0;
  if (last) {
    next = addDays(last, len);
    if (next <= today && !actual.has(today)) late = daysBetween(next, today);
    const future = [];
    for (let k = 1; future.length < 6 && k < 60; k++) {
      const ps = addDays(last, k * len);
      if (ps > today) future.push(ps);
    }
    for (const ps of future)
      for (let i = 0; i < plen; i++) { const d = addDays(ps, i); if (!actual.has(d)) predicted.add(d); }
    const nextStarts = starts.slice(1).concat(addDays(last, len), future);
    for (const ns of nextStarts) {
      const ov = addDays(ns, -14);
      if (!actual.has(ov)) ovulation.add(ov);
      for (let i = -5; i <= 1; i++) { const d = addDays(ov, i); if (!actual.has(d)) fertile.add(d); }
    }
    if (next <= today) next = future[0];
  }
  return { periods, len, plen, actual, predicted, fertile, ovulation, next, late };
}

const periodOn = () => state.periodPerson !== null && cfg.showPeriod;

// ---------- special dates ----------
function occurrenceIn(sp, year) {
  const [, m, d] = sp.date.split("-").map(Number);
  return mdKey(year, m, d);
}
function specialsOn(s, date) {
  return s.specials.filter(sp => sp.date === date ||
    (sp.yearly && sp.date < date && occurrenceIn(sp, parseKey(date).getFullYear()) === date));
}
function nextOccurrence(sp, from) {
  if (sp.date >= from) return sp.date;
  if (!sp.yearly) return null;
  const y = parseKey(from).getFullYear();
  const k = occurrenceIn(sp, y);
  return k >= from ? k : occurrenceIn(sp, y + 1);
}
// e.g. "day 812 · 3rd in 23 days", "in 12 days", "today 🎉". null = don't show.
function specialSummary(sp, today) {
  const since = daysBetween(sp.date, today);
  if (since < 0) return { sort: -since, text: `in ${-since} day${since === -1 ? "" : "s"}` };
  if (!sp.yearly) {
    if (since === 0) return { sort: 0, text: "today 🎉" };
    return since <= 7 ? { sort: 1000 + since, text: `${since} day${since === 1 ? "" : "s"} ago` } : null;
  }
  const nxt = nextOccurrence(sp, today);
  const inDays = daysBetween(today, nxt);
  const yrs = parseKey(nxt).getFullYear() - parseKey(sp.date).getFullYear();
  const when = inDays === 0 ? (yrs ? `${ordinal(yrs)} today 🎉` : "today 🎉") : `${ordinal(yrs)} in ${inDays} day${inDays === 1 ? "" : "s"}`;
  return { sort: inDays, text: since === 0 ? when : `day ${since + 1} · ${when}` };
}
function specialLabelOn(sp, date) {
  if (sp.date === date) return sp.yearly ? "day 1" : "today";
  const yrs = parseKey(date).getFullYear() - parseKey(sp.date).getFullYear();
  return `${ordinal(yrs)} anniversary · day ${daysBetween(sp.date, date) + 1}`;
}

// ---------- rendering ----------
let viewDate = todayKey();

function countFor(s, date, person, taskId) {
  return ((s.checks[date] || {})[person] || {})[taskId] || 0;
}
function tasksFor(s, person) {
  return s.tasks.filter(t => t.owner === "both" || t.owner === person);
}
function streak(s, person, task, endDate) {
  const done = d => countFor(s, d, person, task.id) >= task.target;
  let d = done(endDate) ? endDate : addDays(endDate, -1);
  let n = 0;
  while (n < 3650 && done(d)) { n++; d = addDays(d, -1); }
  return n;
}
function dayProgress(s, date, person) {
  const ts = tasksFor(s, person);
  if (!ts.length) return 0;
  return ts.reduce((a, t) => a + Math.min(1, countFor(s, date, person, t.id) / t.target), 0) / ts.length;
}

function render() {
  if (!state) return;
  const today = todayKey();
  if (viewDate > today) viewDate = today;

  const d = parseKey(viewDate);
  const pretty = d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const rel = viewDate === today ? "Today" : viewDate === addDays(today, -1) ? "Yesterday" : "";
  $("dayName").textContent = rel ? `${rel} · ${pretty}` : pretty;
  $("todayBtn").hidden = viewDate === today;
  $("nextDay").disabled = viewDate >= today;
  $("viewToggle").textContent = cfg.view === "month" ? "Week" : "Month";

  const cyc = periodOn() ? cycleInfo(state) : null;
  renderSpecials(today);
  renderCalendar(today, cyc);
  renderExtras(today, cyc);
  renderBoard();
}

function renderSpecials(today) {
  const chips = state.specials
    .map(sp => ({ sp, sum: specialSummary(sp, today) }))
    .filter(x => x.sum)
    .sort((a, b) => a.sum.sort - b.sum.sort)
    .map(({ sp, sum }) => h("span", { class: "chip" },
      h("span", { class: "chip-emoji" }, sp.emoji), h("strong", {}, sp.name), " ", h("span", { class: "muted" }, sum.text)));
  $("specials").replaceChildren(...chips);
  $("specials").hidden = !chips.length;
}

function dayCell(k, today, cyc, outside) {
  const future = k > today;
  const d = parseKey(k);
  let cls = "cal-day";
  if (k === viewDate) cls += " sel";
  if (k === today) cls += " today";
  if (future) cls += " future";
  if (outside) cls += " outside";
  if (cyc) {
    if (cyc.actual.has(k)) cls += " period";
    else if (cyc.predicted.has(k)) cls += " predicted";
    else if (cyc.ovulation.has(k)) cls += " fertile ovulation";
    else if (cyc.fertile.has(k)) cls += " fertile";
  }
  const dots = future ? [] : [0, 1].map(p => {
    const pct = dayProgress(state, k, p);
    return h("span", { class: "dot p" + p, style: `--pct:${pct}` });
  });
  const sp = specialsOn(state, k)[0];
  return h("button", {
    class: cls,
    disabled: future,
    onclick: () => { viewDate = k; render(); },
    "aria-label": d.toDateString() + (sp ? `, ${sp.name}` : ""),
  },
    h("span", { class: "wn" }, d.getDate()),
    h("span", { class: "dots" }, dots),
    sp ? h("span", { class: "mark" }, sp.emoji) : null,
  );
}

function renderCalendar(today, cyc) {
  const box = $("week");
  const d = parseKey(viewDate);
  const heads = ["M", "T", "W", "T", "F", "S", "S"].map(x => h("span", { class: "wd" }, x));
  const cells = [];
  let head = null;

  if (cfg.view === "month") {
    const y = d.getFullYear(), m = d.getMonth();
    const first = dateKey(new Date(y, m, 1));
    const nextFirst = dateKey(new Date(y, m + 1, 1));
    const start = addDays(first, -((new Date(y, m, 1).getDay() + 6) % 7));
    for (let k = start; k < nextFirst || cells.length % 7; k = addDays(k, 1)) {
      cells.push(dayCell(k, today, cyc, k < first || k >= nextFirst));
    }
    head = h("div", { class: "month-head" },
      h("button", { class: "icon-btn sm", "aria-label": "Previous month",
        onclick: () => { viewDate = dateKey(new Date(y, m - 1, 1)); render(); } }, "‹"),
      h("strong", {}, d.toLocaleDateString(undefined, { month: "long", year: "numeric" })),
      h("button", { class: "icon-btn sm", "aria-label": "Next month", disabled: nextFirst > today,
        onclick: () => { viewDate = minKey(nextFirst, today); render(); } }, "›"),
    );
  } else {
    const monday = addDays(viewDate, -((d.getDay() + 6) % 7));
    for (let i = 0; i < 7; i++) cells.push(dayCell(addDays(monday, i), today, cyc, false));
  }

  const legend = cyc && cfg.view === "month"
    ? h("div", { class: "legend" },
        h("span", {}, h("i", { class: "sw period" }), "Period"),
        h("span", {}, h("i", { class: "sw predicted" }), "Predicted"),
        h("span", {}, h("i", { class: "sw fertile" }), "Fertile"))
    : null;

  box.className = "cal " + cfg.view;
  box.replaceChildren(...[head, h("div", { class: "cal-grid" }, heads, cells), legend].filter(Boolean));
}

function renderExtras(today, cyc) {
  const parts = specialsOn(state, viewDate).map(sp =>
    h("div", { class: "extra-line" }, h("span", { class: "chip-emoji" }, sp.emoji),
      h("strong", {}, sp.name), " ", h("span", { class: "muted" }, specialLabelOn(sp, viewDate))));
  if (cyc) parts.push(periodPanel(today, cyc));
  $("extras").replaceChildren(...parts);
  $("extras").hidden = !parts.length;
}

function periodPanel(today, cyc) {
  const who = state.people[state.periodPerson];
  const lines = [];
  const current = cyc.actual.has(viewDate) ? periodAt(state, viewDate) : null;
  const latest = cyc.periods.filter(p => p.start <= viewDate).pop();

  if (current) lines.push(`Period day ${daysBetween(current.start, viewDate) + 1}`);
  else if (latest) lines.push(`Cycle day ${daysBetween(latest.start, viewDate) + 1}`);
  if (cyc.ovulation.has(viewDate)) lines.push("🥚 Likely ovulation");
  else if (cyc.fertile.has(viewDate)) lines.push("🌱 Fertile window");
  if (viewDate === today && latest) {
    if (cyc.late) lines.push(`Period ${cyc.late} day${cyc.late === 1 ? "" : "s"} late`);
    else if (cyc.next && !current) {
      const n = daysBetween(today, cyc.next);
      lines.push(`Next period in ~${n} day${n === 1 ? "" : "s"} (${fmtDay(cyc.next)})`);
    }
  }
  if (!cyc.periods.length) lines.push(`Mark the first day of ${who}'s period to start predictions.`);
  else if (cyc.periods.length < 2) lines.push("Predictions assume a 28-day cycle until there are two periods logged.");

  const btns = [];
  if (current) {
    if (current.end !== viewDate)
      btns.push(h("button", { class: "pill", onclick: () => opPeriodEnd(viewDate) }, "Period ended"));
    btns.push(h("button", { class: "pill ghost", onclick: () => {
      if (confirm(`Remove the period that started ${fmtDay(current.start)}?`)) opPeriodRemove(current.start);
    } }, "Remove period"));
  } else {
    btns.push(h("button", { class: "pill rose", onclick: () => opPeriodStart(viewDate) }, "🩸 Period started"));
    const open = periodToEnd(state, viewDate);
    if (open && !open.end) // forgot to end it within MAX_PERIOD days
      btns.push(h("button", { class: "pill", onclick: () => opPeriodEnd(viewDate) }, "Period ended"));
  }

  return h("div", { class: "period-panel" },
    h("div", { class: "period-title" }, `${who}'s cycle`,
      h("span", { class: "muted" }, ` · avg ${cyc.len}-day cycle, ${cyc.plen}-day period`)),
    lines.map(l => h("div", { class: "muted" }, l)),
    h("div", { class: "pill-row" }, btns),
  );
}

function renderBoard() {
  const board = $("board");
  board.replaceChildren();
  const me = cfg.me ?? 0;
  for (const p of [me, 1 - me]) {
    const ts = tasksFor(state, p);
    const doneCount = ts.filter(t => countFor(state, viewDate, p, t.id) >= t.target).length;
    const allDone = ts.length && doneCount === ts.length;
    const card = h("section", { class: "card p" + p + (allDone ? " all-done" : "") },
      h("header", {},
        h("h2", {}, state.people[p], p === me ? h("span", { class: "you" }, "you") : null),
        h("span", { class: "score" }, allDone ? "All done 🎉" : `${doneCount}/${ts.length}`),
      ),
      h("ul", { class: "tasks" }, ts.map(t => taskRow(p, t))),
      ts.length ? null : h("p", { class: "hint" }, "No todos yet. Add some in settings."),
    );
    board.append(card);
  }
}

function taskRow(p, t) {
  const n = countFor(state, viewDate, p, t.id);
  const done = n >= t.target;
  const s = streak(state, p, t, viewDate);
  const multi = t.target > 1;
  const tap = () => {
    if (!multi) opCheck(viewDate, p, t.id, done ? -1 : 1);
    else if (!done) opCheck(viewDate, p, t.id, 1);
    else setStatus("Already maxed. Use − to undo.");
  };
  return h("li", { class: "task" + (done ? " done" : "") },
    h("button", { class: "task-main", onclick: tap, "aria-pressed": String(done) },
      h("span", { class: "emoji" }, t.emoji),
      h("span", { class: "tname" }, t.name,
        s >= 2 ? h("span", { class: "streak", title: `${s}-day streak` }, `🔥${s}`) : null),
      multi
        ? h("span", { class: "count" }, `${n}/${t.target}`)
        : h("span", { class: "check" }, done ? "✓" : ""),
      multi ? h("span", { class: "bar", style: `--pct:${n / t.target}` }) : null,
    ),
    multi && n > 0
      ? h("button", { class: "minus", "aria-label": `Undo one ${t.name}`, onclick: () => opCheck(viewDate, p, t.id, -1) }, "−")
      : null,
  );
}

// ---------- settings ----------
function ownerOptions(selected) {
  return [["both", "Both"], [0, state.people[0]], [1, state.people[1]]].map(([v, label]) =>
    h("option", { value: String(v), selected: String(selected) === String(v) }, label));
}
const parseOwner = v => (v === "both" ? "both" : Number(v));

function renderSettings() {
  $("name0").value = state.people[0];
  $("name1").value = state.people[1];
  $("meName").textContent = state.people[cfg.me ?? 0];
  $("repoName").textContent = cfg.repo;
  $("newOwner").replaceChildren(...ownerOptions("both"));

  const list = $("taskList");
  list.replaceChildren();
  state.tasks.forEach((t, i) => {
    list.append(h("li", {},
      h("input", { class: "emoji-input", value: t.emoji, maxlength: 8, "aria-label": "Emoji",
        onchange: e => opEditTask(t.id, { emoji: e.target.value.trim() || "✅" }) }),
      h("input", { class: "grow", value: t.name, maxlength: 40, "aria-label": "Name",
        onchange: e => e.target.value.trim() && opEditTask(t.id, { name: e.target.value.trim() }) }),
      h("input", { type: "number", min: 1, max: 50, value: t.target, class: "num", "aria-label": "Times a day",
        onchange: e => opEditTask(t.id, { target: clampTarget(e.target.value) }) }),
      h("select", { "aria-label": "For", onchange: e => opEditTask(t.id, { owner: parseOwner(e.target.value) }) },
        ownerOptions(t.owner)),
      h("span", { class: "row-btns" },
        h("button", { type: "button", class: "icon-btn sm", disabled: i === 0, "aria-label": "Move up",
          onclick: () => { moveTask(t.id, -1); renderSettings(); } }, "↑"),
        h("button", { type: "button", class: "icon-btn sm", "aria-label": "Delete",
          onclick: () => {
            if (!confirm(`Delete “${t.name}”? Past check-ins stay in history.`)) return;
            doOp(s => { s.tasks = s.tasks.filter(x => x.id !== t.id); }, `Delete todo ${t.name}`);
            renderSettings();
          } }, "✕"),
      ),
    ));
  });

  $("periodPerson").replaceChildren(
    h("option", { value: "", selected: state.periodPerson === null }, "Off"),
    ...[0, 1].map(p => h("option", { value: String(p), selected: state.periodPerson === p }, state.people[p])));
  $("showPeriod").checked = cfg.showPeriod;
  $("showPeriodRow").hidden = state.periodPerson === null;

  const sl = $("specialList");
  sl.replaceChildren();
  state.specials.forEach(sp => {
    sl.append(h("li", {},
      h("input", { class: "emoji-input", value: sp.emoji, maxlength: 8, "aria-label": "Emoji",
        onchange: e => opEditSpecial(sp.id, { emoji: e.target.value.trim() || "💕" }) }),
      h("input", { class: "grow", value: sp.name, maxlength: 40, "aria-label": "Name",
        onchange: e => e.target.value.trim() && opEditSpecial(sp.id, { name: e.target.value.trim() }) }),
      h("input", { type: "date", value: sp.date, "aria-label": "Date",
        onchange: e => e.target.value && opEditSpecial(sp.id, { date: e.target.value }) }),
      h("label", { class: "check-label" },
        h("input", { type: "checkbox", checked: !!sp.yearly,
          onchange: e => opEditSpecial(sp.id, { yearly: e.target.checked }) }), "yearly"),
      h("button", { type: "button", class: "icon-btn sm", "aria-label": "Delete",
        onclick: () => {
          if (!confirm(`Delete “${sp.name}”?`)) return;
          doOp(s => { s.specials = s.specials.filter(x => x.id !== sp.id); }, `Delete date ${sp.name}`);
          renderSettings();
        } }, "✕"),
    ));
  });
}

const clampTarget = v => Math.max(1, Math.min(50, parseInt(v, 10) || 1));

function moveTask(id, dir) {
  doOp(s => {
    const i = s.tasks.findIndex(t => t.id === id), j = i + dir;
    if (i < 0 || j < 0 || j >= s.tasks.length) return;
    [s.tasks[i], s.tasks[j]] = [s.tasks[j], s.tasks[i]];
  }, `Reorder todos`);
}

function wireSettings() {
  $("settingsBtn").onclick = () => { renderSettings(); $("settingsDialog").showModal(); };
  $("settingsDialog").addEventListener("close", render);
  [0, 1].forEach(p => {
    $("name" + p).onchange = e => {
      const name = e.target.value.trim().slice(0, 20);
      if (!name) return;
      doOp(s => { s.people[p] = name; }, `Rename ${state.people[p]} → ${name}`);
      renderSettings();
    };
  });
  $("switchMe").onclick = () => { $("settingsDialog").close(); askWho(); };
  $("addTask").onclick = () => {
    const name = $("newName").value.trim();
    if (!name) { $("newName").focus(); return; }
    const task = {
      id: Math.random().toString(36).slice(2, 10),
      name: name.slice(0, 40),
      emoji: $("newEmoji").value.trim() || "✅",
      target: clampTarget($("newTarget").value),
      owner: parseOwner($("newOwner").value),
    };
    doOp(s => { if (!findTask(s, task.id)) s.tasks.push(clone(task)); }, `Add todo ${task.emoji} ${task.name}`);
    $("newName").value = ""; $("newEmoji").value = ""; $("newTarget").value = 1;
    renderSettings();
  };
  $("periodPerson").onchange = e => {
    const v = e.target.value === "" ? null : Number(e.target.value);
    doOp(s => { s.periodPerson = v; }, v === null ? "Turn off period tracking" : "Turn on period tracking");
    renderSettings();
  };
  $("showPeriod").onchange = e => { cfg.showPeriod = e.target.checked; render(); };
  $("addSpecial").onclick = () => {
    const name = $("spName").value.trim(), date = $("spDate").value;
    if (!name) { $("spName").focus(); return; }
    if (!date) { $("spDate").focus(); return; }
    const sp = {
      id: Math.random().toString(36).slice(2, 10),
      name: name.slice(0, 40),
      emoji: $("spEmoji").value.trim() || "💕",
      date,
      yearly: $("spYearly").checked,
    };
    doOp(s => { if (!s.specials.some(x => x.id === sp.id)) s.specials.push(clone(sp)); }, `Add date ${sp.emoji} ${sp.name}`);
    $("spName").value = ""; $("spEmoji").value = ""; $("spDate").value = "";
    renderSettings();
  };
  $("disconnect").onclick = () => {
    if (!confirm("Forget the repo and token on this device?")) return;
    cfg.clear();
    location.reload();
  };
}

// ---------- first-run dialogs ----------
function askWho() {
  const box = $("whoChoices");
  box.replaceChildren(...[0, 1].map(p =>
    h("button", { class: "primary", value: String(p), onclick: () => { cfg.me = p; render(); } }, state.people[p])));
  $("whoDialog").showModal();
}

function askSetup() {
  const hashRepo = new URLSearchParams(location.hash.slice(1)).get("repo");
  $("setupRepo").value = cfg.repo || hashRepo || "";
  $("setupDialog").showModal();
  $("setupDialog").addEventListener("cancel", e => e.preventDefault());
  $("setupForm").onsubmit = async e => {
    e.preventDefault();
    const err = $("setupError");
    err.hidden = true;
    cfg.repo = $("setupRepo").value.trim();
    cfg.token = $("setupToken").value.trim();
    try {
      await gh(`/repos/${cfg.repo}`);
      await start();
      $("setupDialog").close();
    } catch (ex) {
      err.textContent = explain(ex);
      err.hidden = false;
    }
  };
}

async function start() {
  setStatus("Loading…");
  ({ data: remote, sha: remoteSha } = await fetchRemote());
  if (!remoteSha) {
    remoteSha = await putRemote(remote, null, "Set up Punch In");
  }
  rebuild();
  render();
  setStatus("");
  if (cfg.me === null) askWho();
}

// ---------- boot ----------
$("prevDay").onclick = () => { viewDate = addDays(viewDate, -1); render(); };
$("nextDay").onclick = () => { viewDate = addDays(viewDate, 1); render(); };
$("todayBtn").onclick = () => { viewDate = todayKey(); render(); };
$("viewToggle").onclick = () => { cfg.view = cfg.view === "month" ? "week" : "month"; render(); };
wireSettings();

setInterval(poll, POLL_MS);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) { render(); poll(); } // also rolls over to a new day
  else flush();
});
window.addEventListener("beforeunload", e => {
  if (pending.length || flushing) { flush(); e.preventDefault(); }
});

if (cfg.repo && cfg.token) {
  start().catch(e => { setStatus(explain(e), true); askSetup(); });
} else {
  askSetup();
}
