"use strict";

// Punch In: a shared daily-todo tracker for two people.
// Static site on GitHub Pages. You sign in with Google; the data is one
// Firestore document that only allowlisted Gmail addresses can touch
// (see backend.js and firestore.rules.example).

const FLUSH_DELAY_MS = 400;

const FRUIT_KINDS = ["🍎", "🍐", "🍊", "🍋", "🍌", "🍉", "🍇", "🍓", "🫐", "🍒", "🍑", "🥭", "🍍", "🥥", "🥝", "🍈"];
const KIND_NAMES = {
  "🍎": "苹果", "🍐": "梨", "🍊": "橙子", "🍋": "柠檬", "🍌": "香蕉", "🍉": "西瓜", "🍇": "葡萄", "🍓": "草莓",
  "🫐": "蓝莓", "🍒": "樱桃", "🍑": "桃子", "🥭": "芒果", "🍍": "菠萝", "🥥": "椰子", "🥝": "猕猴桃", "🍈": "哈密瓜",
};

const DEFAULT_STATE = {
  version: 1,
  people: ["Larry", "Arwen"],
  avatars: ["🐶", "🐷"],
  // Google account of each player, so each phone knows who's signed in.
  // Lives only in the private shared data, never in this public code.
  emails: [null, null],
  together: null, // "YYYY-MM-DD" you got together: drives the big heart
  tasks: [
    // perWeek: a weekly goal (Mon–Sun) instead of every day; 🩸 days count as one
    { id: "gym", name: "健身", emoji: "💪", target: 1, owner: "both", periodSkip: true, perWeek: 5 },
    { id: "veg", name: "吃蔬菜", emoji: "🥬", target: 1, owner: "both" },
    // kinds: after ticking, pick which ones (emoji); saved in picks[date][person][taskId]
    { id: "fruit", name: "吃水果", emoji: "🥝", target: 1, owner: "both", kinds: [...FRUIT_KINDS] },
    { id: "water", name: "喝水", emoji: "💧", target: 1, owner: "both" },
    // repeat: keeps counting (×1, ×2, …) and is done after the first
    { id: "bathroom", name: "拉便便", emoji: "💩", target: 1, owner: "both", repeat: true },
  ],
  // checks[date][personIndex][taskId] = count
  checks: {},
  // "m" | "f" | null per person (data only, never shown). Anyone "f" gets the
  // 🩸 button, cycle tracking and predictions; nothing is tied to a name.
  sexes: [null, null],
  cycles: {},    // cycles[person] = [{ start: "YYYY-MM-DD", end: "YYYY-MM-DD" | null }]
  specials: [],  // [{ id, name, emoji, date: "YYYY-MM-DD", yearly: bool }]
  // Things to do together. emoji and effort are guessed once when added, then saved.
  wishes: [],    // [{ id, text, emoji, effort: 1|2|3, by: person, added: date, done: date | null }]
  // 足迹: where punch-ins happened, rounded to ~1 km cells ("40.71,-74.01").
  places: {},    // places[cell] = { lat, lng, name }
  locs: {},      // locs[date][person] = [cell, …]
  moods: {},     // moods[date][person] = emoji
  miss: {},      // miss[date][person] = 💗 sent that day
  picks: {},     // picks[date][person][taskId] = ["🍎", "🍓"] (which kinds)
};

// ---------- config (this device only) ----------
const cfg = {
  get me() { const v = localStorage.getItem("punchin.me"); return v === null ? null : Number(v); },
  set me(v) { localStorage.setItem("punchin.me", String(v)); },
  get location() { return localStorage.getItem("punchin.location") === "1"; },        // opt-in
  set location(v) { localStorage.setItem("punchin.location", v ? "1" : "0"); },
  get calendar() { return localStorage.getItem("punchin.calendar") === "1"; },        // connected before
  set calendar(v) { localStorage.setItem("punchin.calendar", v ? "1" : "0"); },
  get holidays() { return localStorage.getItem("punchin.holidays") !== "0"; },
  set holidays(v) { localStorage.setItem("punchin.holidays", v ? "1" : "0"); },
  get notify() { return localStorage.getItem("punchin.notify") !== "0"; },
  set notify(v) { localStorage.setItem("punchin.notify", v ? "1" : "0"); },
  get showPeriod() { return localStorage.getItem("punchin.showPeriod") !== "0"; },
  set showPeriod(v) { localStorage.setItem("punchin.showPeriod", v ? "1" : "0"); },
  clear() { ["me", "showPeriod", "notify", "location", "calendar"].forEach(k => localStorage.removeItem("punchin." + k)); },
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

// ---------- backend ----------
const backend = () => window.PunchBackend;
let user = null;           // { email, name } once signed in

// One-time move from the old setup (data.json in a GitHub repo + token on this device).
const legacyCreds = () => {
  const repo = localStorage.getItem("punchin.repo"), token = localStorage.getItem("punchin.token");
  return repo && token ? { repo, token } : null;
};
const forgetLegacy = () => ["repo", "token"].forEach(k => localStorage.removeItem("punchin." + k));
async function fetchLegacy() {
  const c = legacyCreds();
  if (!c) return null;
  try {
    const res = await fetch(`https://api.github.com/repos/${c.repo}/contents/data.json`, {
      cache: "no-store",
      headers: { Accept: "application/vnd.github+json", Authorization: "Bearer " + c.token },
    });
    if (!res.ok) return null;
    return normalize(JSON.parse(b64decode((await res.json()).content)));
  } catch (_) {
    return null;
  }
}

function normalize(d) {
  d.people = Array.isArray(d.people) && d.people.length === 2 ? d.people : clone(DEFAULT_STATE.people);
  d.tasks = Array.isArray(d.tasks) ? d.tasks : [];
  d.checks = d.checks && typeof d.checks === "object" ? d.checks : {};
  d.specials = Array.isArray(d.specials) ? d.specials : [];
  d.sexes = Array.isArray(d.sexes) && d.sexes.length === 2 ? d.sexes : [null, null];
  d.cycles = d.cycles && typeof d.cycles === "object" && !Array.isArray(d.cycles) ? d.cycles : {};
  // Older data: one tracked person (periodPerson) with one list of periods.
  if (d.periodPerson === 0 || d.periodPerson === 1) {
    if (!d.cycles[d.periodPerson] && Array.isArray(d.periods)) d.cycles[d.periodPerson] = d.periods;
    if (!d.sexes[d.periodPerson]) d.sexes[d.periodPerson] = "f";
  }
  delete d.periodPerson;
  delete d.periods;
  d.avatars = Array.isArray(d.avatars) && d.avatars.length === 2 ? d.avatars : clone(DEFAULT_STATE.avatars);
  d.emails = Array.isArray(d.emails) && d.emails.length === 2 ? d.emails : [null, null];
  if (typeof d.together !== "string") d.together = null;
  d.moods = d.moods && typeof d.moods === "object" ? d.moods : {};
  d.miss = d.miss && typeof d.miss === "object" ? d.miss : {};
  d.picks = d.picks && typeof d.picks === "object" ? d.picks : {};
  d.wishes = Array.isArray(d.wishes) ? d.wishes : [];
  d.places = d.places && typeof d.places === "object" ? d.places : {};
  d.locs = d.locs && typeof d.locs === "object" ? d.locs : {};
  return d;
}

// ---------- state + sync ----------
// remote:  last state known to be saved (from Firestore)
// pending: ops not yet saved; `state` = remote with pending applied
let remote = null, state = null;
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
  if (flushing || !pending.length || !remote) return;
  flushing = true;
  const ops = pending.splice(0);
  let retryIn = FLUSH_DELAY_MS;
  try {
    // Runs on the latest saved data; if the other phone saved first, it simply re-runs.
    remote = normalize(await backend().transact(cur => {
      const next = cur ? normalize(clone(cur)) : clone(DEFAULT_STATE);
      ops.forEach(op => op.fn(next));
      return clone(next);
    }));
    setStatus("");
  } catch (e) {
    pending = ops.concat(pending); // keep them; try again later
    setStatus(explain(e) + " Will retry.", true);
    retryIn = 8000;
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

// Tell this phone when the other person sent a 💗 or changed their mood.
function announce(before, after) {
  if (!before || cfg.me === null) return;
  const t = todayKey(), other = 1 - cfg.me, name = after.people[other];
  const missed = (s => ((s.miss || {})[t] || {})[other] || 0);
  const mood = (s => ((s.moods || {})[t] || {})[other] || null);
  const n = missed(after) - missed(before);
  if (n > 0) {
    toast(`${name} misses you 💗${n > 1 ? " ×" + n : ""}`);
    burst((window.innerWidth || 400) / 2, 80, ["💗", "💕", "💖"], 12, 120);
  }
  else if (mood(after) && mood(after) !== mood(before)) toast(`${name} is feeling ${mood(after)}`);
}

function explain(e) {
  const code = (e && e.code) || "";
  if (code.includes("permission-denied")) return "This Google account isn't on the list.";
  if (code.includes("unavailable") || navigator.onLine === false) return "You're offline.";
  if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") return "Sign-in was closed before it finished.";
  if (code === "auth/unauthorized-domain") return "This website isn't allowed to sign in yet (Firebase authorized domains).";
  return "Something went wrong" + (code ? ` (${code})` : "") + ".";
}

// ---------- email the other person when something is ticked ----------
// Ticks are gathered for a little while and sent as one email, so five quick
// taps make one message. The helper (Google Apps Script, see notify/) checks
// the Google sign-in and only ever emails the other person.
const NOTIFY_QUIET_MS = 20000, NOTIFY_MAX_WAIT_MS = 60000;
let notifyKeys = new Set(), notifyTimer = null, notifyFirst = 0;

function queueNotify(date, p, taskId) {
  // Only today's punch-ins: catching up or fixing past days stays quiet.
  if (!window.PUNCHIN_NOTIFY_URL || !cfg.notify || date !== todayKey()) return;
  notifyKeys.add(`${date}|${p}|${taskId}`);
  if (!notifyFirst) notifyFirst = Date.now();
  clearTimeout(notifyTimer);
  const wait = Math.min(NOTIFY_QUIET_MS, Math.max(0, notifyFirst + NOTIFY_MAX_WAIT_MS - Date.now()));
  notifyTimer = setTimeout(sendNotify, wait);
}

// What to say, from the current state (so un-ticked items are left out):
// "just" = what was ticked in this batch (the subject), "today" = the whole
// checklist so far with streaks (the body).
function notifyPayload() {
  const today = todayKey(), m = me(), just = [];
  for (const key of notifyKeys) {
    const [date, ps, taskId] = key.split("|"), p = Number(ps);
    const t = findTask(state, taskId), n = countFor(state, date, p, taskId);
    if (!t || n <= 0) continue;
    just.push({ emoji: dayEmoji(state, date, p, t), name: pickLabel(date, p, t), n: t.repeat ? n : 0,
      for: p === m ? "" : state.people[p], date: date === today ? "" : fmtDay(date) });
  }
  const ts = tasksFor(state, m);
  const todayList = ts.map(t => {
    const n = countFor(state, today, m, t.id);
    const rest = n < t.target && excused(state, today, m, t);
    let name = rest ? `${t.name}（生理期休息）` : pickLabel(today, m, t);
    if (t.perWeek) {
      const ws = weekStreak(state, m, t, today);
      name += ` · 本周 ${weekCount(state, m, t, today)}/${t.perWeek}${ws ? ` · 🔥${ws}周` : ""}`;
    }
    return { emoji: rest ? "🩸" : dayEmoji(state, today, m, t), name, done: doneOn(state, today, m, t), n: t.repeat ? n : 0,
      streak: t.perWeek ? 0 : streak(state, m, t, today), weekly: !!t.perWeek };
  });
  // Days in a row this person finished everything (counting today only once it's finished).
  const allDone = d => dayProgress(state, d, m) >= 1;
  let d = allDone(today) ? today : addDays(today, -1), mine = 0;
  while (mine < 3650 && allDone(d)) { mine++; d = addDays(d, -1); }
  return {
    avatar: state.avatars[m], just, today: todayList,
    done: todayList.filter(x => x.done && !x.weekly).length, total: todayList.filter(x => !x.weekly).length,
    streak: mine, duo: duoStreak(state, today), partner: state.people[1 - m],
  };
}

async function sendNotify() {
  clearTimeout(notifyTimer);
  notifyTimer = null; notifyFirst = 0;
  if (!notifyKeys.size || !state) return;
  const payload = notifyPayload();
  notifyKeys = new Set();
  if (!payload.just.length) return;
  try {
    const idToken = await backend().idToken();
    if (!idToken) return;
    // text/plain + no-cors: a "simple" request Apps Script accepts from any site.
    await fetch(window.PUNCHIN_NOTIFY_URL, {
      method: "POST", mode: "no-cors", keepalive: true,
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ idToken, ...payload }),
    });
  } catch (e) {
    console.warn("notify failed", e);
  }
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
    const cap = task.repeat ? 99 : task.target;
    const n = Math.max(0, Math.min((mine[taskId] || 0) + delta, cap));
    if (n) mine[taskId] = n; else delete mine[taskId];
    if (!Object.keys(mine).length) delete day[person];
    if (!Object.keys(day).length) delete s.checks[date];
    if (!n) setPicks(s, date, person, taskId, []);
  }, `${state.people[person]}: ${t.emoji} ${t.name} ${verb} (${date})`);
}

// Which kinds (e.g. 🍎🍓) someone had for a todo that day.
const picksFor = (s, date, p, taskId) => (((s.picks || {})[date] || {})[p] || {})[taskId] || [];
function setPicks(s, date, p, taskId, list) {
  const day = (s.picks[date] ||= {}), mine = (day[p] ||= {});
  if (list.length) mine[taskId] = list; else delete mine[taskId];
  if (!Object.keys(mine).length) delete day[p];
  if (!Object.keys(day).length) delete s.picks[date];
}
function opPick(date, p, taskId, kind, on) {
  doOp(s => {
    const t = findTask(s, taskId);
    const cur = picksFor(s, date, p, taskId).filter(k => k !== kind);
    if (on) cur.push(kind);
    // keep the task's own order
    const order = (t && t.kinds) || [];
    setPicks(s, date, p, taskId, cur.sort((a, b) => order.indexOf(a) - order.indexOf(b)));
  }, `${state.people[p]}: ${on ? "+" : "−"}${kind} (${date})`);
}
// The emoji that stands for this todo on a given day: what was picked (🍓) or the default (🥝).
const dayEmoji = (s, date, p, t) => picksFor(s, date, p, t.id)[0] || t.emoji;
const pickLabel = (date, p, t) => { const k = picksFor(state, date, p, t.id); return k.length ? `${t.name}（${k.join("")}）` : t.name; };

function opEditTask(id, changes) {
  doOp(s => { const t = findTask(s, id); if (t) Object.assign(t, changes); }, `Edit todo ${id}`);
}

const MAX_PERIOD = 10;           // an un-ended period is assumed over after this many days
const isFemale = (s, p) => s.sexes[p] === "f";
const tracked = s => [0, 1].filter(p => isFemale(s, p));
const periodsOf = (s, p) => s.cycles[p] || [];                    // read
const periodsFor = (s, p) => s.cycles[p] || (s.cycles[p] = []);   // write (inside ops)
const sortPeriods = list => list.sort((a, b) => (a.start < b.start ? -1 : 1));
const periodEnd = p => p.end || addDays(p.start, MAX_PERIOD - 1);
const periodAt = (list, date) => list.find(p => p.start <= date && date <= periodEnd(p));
// The period that "Period ended" on `date` would close: latest one started within ~2 weeks before.
const periodToEnd = (list, date) =>
  list.filter(p => p.start <= date && daysBetween(p.start, date) < MAX_PERIOD + 4).pop();

function opPeriodStart(who, date) {
  doOp(s => {
    const list = periodsFor(s, who);
    if (periodAt(list, date)) return;
    list.push({ start: date, end: null });
    sortPeriods(list);
  }, `🩸 ${state.people[who]}: period started (${date})`);
}
function opPeriodEnd(who, date) {
  doOp(s => { const p = periodToEnd(periodsFor(s, who), date); if (p) p.end = date; },
    `🩸 ${state.people[who]}: period ended (${date})`);
}
// Mark or unmark one day as a period day; neighbouring days join into one period.
function opPeriodDay(who, date, on) {
  doOp(s => {
    let list = periodsFor(s, who);
    const prev = addDays(date, -1), next = addDays(date, 1), today = todayKey();
    const endOf = p => p.end || minKey(today, periodEnd(p));
    const inP = list.find(p => p.start <= date && date <= endOf(p));
    if (on) {
      if (inP) return;
      const before = list.find(p => p.end && p.end === prev);
      const after = list.find(p => p.start === next);
      if (before && after) { before.end = after.end || null; list = s.cycles[who] = list.filter(p => p !== after); }
      else if (before) before.end = date;
      else if (after) after.start = date;
      else list.push({ start: date, end: date });
      sortPeriods(list);
    } else {
      if (!inP) return;
      const end = endOf(inP);
      if (inP.start === date && end === date) s.cycles[who] = list.filter(p => p !== inP);
      else if (inP.start === date) inP.start = next;
      else if (end === date) inP.end = prev;
      else { list.push({ start: next, end }); inP.end = prev; sortPeriods(list); }
    }
  }, `🩸 ${state.people[who]}: ${on ? "period day" : "not a period day"} (${date})`);
}
function opPeriodRemove(who, start) {
  doOp(s => { s.cycles[who] = periodsFor(s, who).filter(p => p.start !== start); },
    `🩸 ${state.people[who]}: remove period (${start})`);
}
function opMood(date, person, emoji) {
  doOp(s => {
    const day = (s.moods[date] ||= {});
    if (emoji) day[person] = emoji; else delete day[person];
    if (!Object.keys(day).length) delete s.moods[date];
  }, `${state.people[person]}: mood ${emoji || "cleared"} (${date})`);
}
function opMiss(date, person) {
  doOp(s => {
    const day = (s.miss[date] ||= {});
    day[person] = Math.min((day[person] || 0) + 1, 999);
  }, `${state.people[person]}: 💗 thinking of ${state.people[1 - person]}`);
}
function opEditSpecial(id, changes) {
  doOp(s => { const x = s.specials.find(sp => sp.id === id); if (x) Object.assign(x, changes); }, `Edit date ${id}`);
}

// ---------- cycle predictions ----------
// Everything is derived from the list of periods: average cycle length from
// the gaps between starts (last 6, ignoring implausible ones), average period
// length from ended periods, ovulation ~14 days before each next start.
function cycleInfo(s, who) {
  const today = todayKey();
  const periods = periodsOf(s, who).slice().sort((a, b) => (a.start < b.start ? -1 : 1));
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
  return { who, periods, len, plen, actual, predicted, fertile, ovulation, next, late };
}

const periodOn = () => cfg.showPeriod && tracked(state).length > 0;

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

// ---------- mascots (original sticker-style art) ----------
const INK = "#5b3a2e";
const MASCOTS = { "🐶": "dog", "🐷": "pig" };

// expr: "sleepy" (nothing done yet), "normal", "happy" (all done)
function mascotSvg(kind, expr) {
  const S = `stroke="${INK}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"`;
  const eyes = expr === "happy"
    ? `<path d="M32 50q5-7 10 0M58 50q5-7 10 0" fill="none" ${S} stroke-width="3.2"/>`
    : expr === "sleepy"
    ? `<path d="M32 48q5 4.5 10 0M58 48q5 4.5 10 0" fill="none" ${S} stroke-width="3.2"/>`
    : `<circle cx="37" cy="48" r="4.8" fill="${INK}"/><circle cx="63" cy="48" r="4.8" fill="${INK}"/>` +
      `<circle cx="38.7" cy="46.2" r="1.7" fill="#fff"/><circle cx="64.7" cy="46.2" r="1.7" fill="#fff"/>`;
  const cheeks = `<ellipse cx="26.5" cy="61" rx="5.5" ry="3.4" fill="#ff8fa3" opacity=".6"/>` +
    `<ellipse cx="73.5" cy="61" rx="5.5" ry="3.4" fill="#ff8fa3" opacity=".6"/>`;
  const extra = expr === "happy"
    ? `<path d="M87 10l2.2 5.3 5.3 2.2-5.3 2.2L87 25l-2.2-5.3-5.3-2.2 5.3-2.2z" fill="#ffc94a" ${S} stroke-width="1.6"/>` +
      `<path d="M12 18l1.4 3.4 3.4 1.4-3.4 1.4L12 27.6l-1.4-3.4-3.4-1.4 3.4-1.4z" fill="#ffc94a" ${S} stroke-width="1.4"/>`
    : expr === "sleepy"
    ? `<text x="76" y="22" font-size="15" font-weight="700" fill="${INK}" font-family="Fredoka,sans-serif">z</text>` +
      `<text x="86" y="11" font-size="10" font-weight="700" fill="${INK}" font-family="Fredoka,sans-serif">z</text>`
    : "";
  let body;
  if (kind === "dog") {
    body =
      `<path d="M22 28C8 30 3 58 13 70c7 8 18-1 19-14 1-10-2-22-10-28z" fill="#b97a48" ${S}/>` +
      `<path d="M78 28c14 2 19 30 9 42-7 8-18-1-19-14-1-10 2-22 10-28z" fill="#b97a48" ${S}/>` +
      `<ellipse cx="50" cy="52" rx="31" ry="29" fill="#fff6ea" ${S}/>` +
      `<path d="M58 31c9-3 18 4 18 13 0 7-7 11-13 8-7-3-11-17-5-21z" fill="#ecbd8d"/>` +
      eyes + cheeks +
      `<ellipse cx="50" cy="64.5" rx="13" ry="9.5" fill="#fff" ${S}/>` +
      `<ellipse cx="50" cy="59" rx="5.8" ry="4.3" fill="${INK}"/>` +
      `<ellipse cx="48.2" cy="57.7" rx="1.7" ry="1.1" fill="#fff"/>` +
      (expr === "sleepy" ? "" : `<path d="M46.4 68.5q3.6 9.5 7.2 0z" fill="#ff7b8f" ${S} stroke-width="1.8"/>`) +
      `<path d="M50 63.2v3.6M50 66.8q-4 4-8 1M50 66.8q4 4 8 1" fill="none" ${S} stroke-width="2"/>` +
      `<g fill="#fff6ea" ${S}><ellipse cx="33" cy="87" rx="9.5" ry="6.8"/><ellipse cx="67" cy="87" rx="9.5" ry="6.8"/></g>` +
      `<path d="M30 85v3.4M36 85v3.4M64 85v3.4M70 85v3.4" ${S} stroke-width="1.6"/>`;
  } else {
    body =
      `<path d="M27 33 18 9l24 15z" fill="#f59bb2" ${S}/>` +
      `<path d="M73 33 82 9 58 24z" fill="#f59bb2" ${S}/>` +
      `<ellipse cx="50" cy="54" rx="33" ry="29" fill="#ffc8d4" ${S}/>` +
      eyes + cheeks +
      `<ellipse cx="50" cy="63" rx="12.5" ry="8.6" fill="#ff9fb7" ${S}/>` +
      `<ellipse cx="45.6" cy="63" rx="2.1" ry="3.3" fill="#b44d6a"/><ellipse cx="54.4" cy="63" rx="2.1" ry="3.3" fill="#b44d6a"/>` +
      (expr === "sleepy" ? `<path d="M46 75.5h8" fill="none" ${S} stroke-width="2"/>`
                         : `<path d="M44.5 74.5q5.5 4.5 11 0" fill="none" ${S} stroke-width="2"/>`) +
      `<g fill="#ffc8d4" ${S}><ellipse cx="33" cy="88" rx="9.5" ry="6.8"/><ellipse cx="67" cy="88" rx="9.5" ry="6.8"/></g>` +
      `<path d="M33 85.5v4M67 85.5v4" ${S} stroke-width="1.6"/>`;
  }
  return `<svg viewBox="0 0 100 100" aria-hidden="true">${body}${extra}</svg>`;
}

const exprFor = pct => (pct >= 1 ? "happy" : pct > 0 ? "normal" : "sleepy");

// A person's avatar: our drawn mascot for 🐶/🐷, otherwise their emoji.
function avatarEl(p, cls, expr) {
  const kind = MASCOTS[state.avatars[p]];
  if (!kind) return h("span", { class: cls + " emoji-avatar" }, state.avatars[p]);
  const el = h("span", { class: cls + " mascot " + kind });
  el.innerHTML = mascotSvg(kind, expr || "normal");
  return el;
}

// ---------- little celebrations ----------
const reducedMotion = () => !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
const sparkFor = p => ({ dog: ["🐾", "✨", "💛"], pig: ["💕", "✨", "🌸"] })[MASCOTS[state.avatars[p]]] || ["✨", "💖", "⭐"];
const cheerFor = p => ({ dog: "Woof!", pig: "Oink!" })[MASCOTS[state.avatars[p]]] || "Yay!";

function burst(x, y, emojis, n = 7, spread = 70) {
  if (!document.body || reducedMotion()) return;
  for (let i = 0; i < n; i++) {
    const a = (Math.PI * 2 * i) / n + Math.random() * 0.6;
    const r = spread * (0.6 + Math.random() * 0.6);
    const el = h("span", {
      class: "burst",
      style: `left:${x}px;top:${y}px;--dx:${Math.cos(a) * r}px;--dy:${Math.sin(a) * r - 30}px;--rot:${(Math.random() - .5) * 60}deg`,
    }, emojis[i % emojis.length]);
    document.body.append(el);
    setTimeout(() => el.remove(), 1100);
  }
}

function celebrate(p) {
  toast(`${cheerFor(p)} ${state.people[p]} finished everything today 🎉`);
  const w = window.innerWidth || 400, hgt = window.innerHeight || 700;
  burst(w / 2, hgt / 2.4, sparkFor(p).concat("🎉"), 16, 150);
}

// ---------- rendering ----------
let viewDate = todayKey();   // the day open in the Calendar tab
let tab = "home";
let justTapped = null;   // the todo just punched, so only it plays the pop animation

const MOODS = ["😊", "🥰", "😎", "🥳", "😌", "😐", "😴", "🤒", "😢", "😤", "🤯", "🍕"];

function countFor(s, date, person, taskId) {
  return ((s.checks[date] || {})[person] || {})[taskId] || 0;
}
// Days the tracked person is on her period (from the logged periods).
const pdCache = {};
function periodDays(s, who) {
  const today = todayKey(), list = periodsOf(s, who), c = pdCache[who];
  if (!c || c.ref !== list || c.today !== today) {
    const set = new Set();
    for (const p of list) {
      const end = p.end || minKey(today, periodEnd(p));
      for (let d = p.start; d <= end; d = addDays(d, 1)) set.add(d);
    }
    pdCache[who] = { ref: list, today, set };
  }
  return pdCache[who].set;
}
// A "periodSkip" todo (健身) is excused on her period days: it counts as done
// and doesn't break any streak.
const excused = (s, date, p, t) => !!t.periodSkip && isFemale(s, p) && periodDays(s, p).has(date);
const doneOn = (s, date, p, t) => countFor(s, date, p, t.id) >= t.target || excused(s, date, p, t);

function tasksFor(s, person) {
  return s.tasks.filter(t => t.owner === "both" || t.owner === person);
}
// Every-day todos (the ones that make up "all done" for a day).
const dailyTasks = (s, person) => tasksFor(s, person).filter(t => !t.perWeek);

// ----- weekly goals (perWeek), weeks run Monday–Sunday -----
const weekStart = date => addDays(date, -((parseKey(date).getDay() + 6) % 7));
function weekCount(s, p, t, date) {
  const start = weekStart(date);
  let n = 0;
  for (let i = 0; i < 7; i++) if (doneOn(s, addDays(start, i), p, t)) n++;
  return n;
}
// Weeks in a row the goal was met. The current week counts once it's met;
// an unfinished current week doesn't break the streak.
function weekStreak(s, p, t, date) {
  let w = weekStart(date), n = 0;
  if (weekCount(s, p, t, w) >= t.perWeek) n++;
  for (w = addDays(w, -7); n < 520 && weekCount(s, p, t, w) >= t.perWeek; w = addDays(w, -7)) n++;
  return n;
}

function streak(s, person, task, endDate) {
  if (task.perWeek) return weekStreak(s, person, task, endDate);
  const done = d => doneOn(s, d, person, task);
  let d = done(endDate) ? endDate : addDays(endDate, -1);
  let n = 0;
  while (n < 3650 && done(d)) { n++; d = addDays(d, -1); }
  return n;
}
function dayProgress(s, date, person) {
  const ts = dailyTasks(s, person);
  if (!ts.length) return 0;
  return ts.reduce((a, t) => a + (doneOn(s, date, person, t) ? 1 : Math.min(1, countFor(s, date, person, t.id) / t.target)), 0) / ts.length;
}
// Days in a row (ending today, or yesterday if today isn't finished yet) where both finished everything.
function duoStreak(s, today) {
  const done = d => dayProgress(s, d, 0) >= 1 && dayProgress(s, d, 1) >= 1;
  let d = done(today) ? today : addDays(today, -1);
  let n = 0;
  while (n < 3650 && done(d)) { n++; d = addDays(d, -1); }
  return n;
}
const moodOf = (s, date, p) => ((s.moods || {})[date] || {})[p] || null;
const missOf = (s, date, p) => ((s.miss || {})[date] || {})[p] || 0;
const me = () => cfg.me ?? 0;

const HEART_PATH = "M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z";
function heartSvg(cls, id) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS ? document.createElementNS(NS, "svg") : h("svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", cls);
  svg.setAttribute("aria-hidden", "true");
  if (document.createElementNS) {
    svg.innerHTML = `<defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1">` +
      `<stop offset="0" stop-color="var(--p0)"/><stop offset="1" stop-color="var(--p1)"/></linearGradient></defs>` +
      `<path d="${HEART_PATH}" fill="url(#${id})"/>`;
  }
  return svg;
}

function render() {
  if (!state) return;
  setTimeout(() => { justTapped = null; }, 0);
  const today = todayKey();

  $("todayLabel").textContent = parseKey(today).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
  $("tab-home").hidden = tab !== "home";
  $("tab-cal").hidden = tab !== "cal";
  $("tab-wish").hidden = tab !== "wish";
  document.querySelectorAll && document.querySelectorAll(".tabbar [data-tab]").forEach(b =>
    b.classList.toggle("active", b.dataset.tab === tab));

  // The calendar shades one person's cycle: yours if you're tracked, otherwise the other's.
  const who = tracked(state).includes(me()) ? me() : tracked(state)[0];
  const cyc = periodOn() ? cycleInfo(state, who) : null;
  if (tab === "wish") {
    renderPlaces();
    renderWishes();
  } else if (tab === "home") {
    renderHero(today);
    renderDuoCards(today);
    renderSpecials(today);
    renderSchedule($("homeSchedule"), today);
    renderExtras($("homeExtras"), today, today, cyc);
    renderBoard($("homeBoard"), today);
  } else {
    const pretty = parseKey(viewDate).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    const ahead = daysBetween(today, viewDate);
    const rel = viewDate === today ? "Today" : ahead === -1 ? "Yesterday" : ahead === 1 ? "Tomorrow" : ahead > 1 ? `in ${ahead} days` : "";
    $("dayName").textContent = rel ? `${rel} · ${pretty}` : pretty;
    $("todayBtn").hidden = viewDate === today;
    renderCalendar(today, cyc);
    renderExtras($("extras"), viewDate, today, cyc);
    renderSchedule($("calSchedule"), viewDate);
    // Future days: see what's coming (holidays, dates, cycle), but nothing to tick yet.
    if (viewDate > today) $("board").replaceChildren(h("p", { class: "future-note" }, "还没到这一天 ✨ 到时候再来打卡吧"));
    else renderBoard($("board"), viewDate);
  }
}

function personBadge(p, today) {
  const pct = dayProgress(state, today, p);
  const mood = moodOf(state, today, p);
  return h("div", { class: "hero-person p" + p },
    h("div", { class: "avatar" }, avatarEl(p, "hero-mascot", exprFor(pct)),
      mood ? h("span", { class: "avatar-mood", title: "Mood today" }, mood) : null),
    h("span", { class: "battery", title: "Today's todos" },
      h("span", { class: "batt-icon" }, h("span", { class: "batt-fill", style: `--pct:${pct}` })),
      `${Math.round(pct * 100)}%`),
    h("span", { class: "hero-name" }, state.people[p]),
  );
}

function renderHero(today) {
  const hero = $("hero");
  const n = state.together && state.together <= today ? daysBetween(state.together, today) + 1 : null;
  const streakN = duoStreak(state, today);
  const center = n
    ? h("div", { class: "heart-text" }, h("small", {}, "Together for"), h("b", {}, n), h("small", {}, n === 1 ? "DAY" : "DAYS"))
    : h("div", { class: "heart-text" }, h("small", {}, "Set your"), h("b", { class: "sm" }, "💕"), h("small", {}, "date"));
  const heart = h("button", { class: "hero-heart", "aria-label": n ? `Together for ${n} days` : "Set the date you got together",
    onclick: () => { if (!n) openSettings("together"); } }, heartSvg("heart-svg", "hg-hero"), center);
  const done0 = dayProgress(state, today, 0) >= 1, done1 = dayProgress(state, today, 1) >= 1;
  const pill = h("div", { class: "hero-pill" },
    streakN >= 1 ? `🔥 ${streakN}-day duo streak`
      : done0 && done1 ? "You both did it! 🎉"
      : "Let's go, team! 💪");
  hero.replaceChildren(
    h("span", { class: "spark s1" }, "✦"), h("span", { class: "spark s2" }, "✦"),
    h("span", { class: "spark s3" }, "✦"), h("span", { class: "spark s4" }, "✦"),
    heart,
    h("div", { class: "hero-row" }, personBadge(0, today), pill, personBadge(1, today)),
  );
}

function renderDuoCards(today) {
  const m = me(), other = 1 - m;
  const myMood = moodOf(state, today, m), theirMood = moodOf(state, today, other);
  $("moodCard").replaceChildren(
    h("span", { class: "duo-top" }),
    h("span", { class: "duo-big" }, myMood || "🥺"),
    h("strong", {}, myMood ? "Your mood" : "Sync mood"),
    h("span", { class: "muted small" }, theirMood ? `${state.people[other]}: ${theirMood}` : `${state.people[other]} hasn't set one`),
  );
  const sent = missOf(state, today, m), got = missOf(state, today, other);
  $("missCard").replaceChildren(
    h("span", { class: "duo-top" }),
    heartSvg("duo-heart", "hg-miss"),
    h("strong", {}, "Miss you"),
    h("span", { class: "muted small" },
      got ? `${state.people[other]} sent ${got} 💗 today` : sent ? `You sent ${sent} today` : "Tap to send a 💗"),
  );
}

function renderSpecials(today) {
  const chips = state.specials
    .map(sp => ({ sp, sum: specialSummary(sp, today) }))
    .filter(x => x.sum)
    .map(({ sp, sum }) => ({ sort: sum.sort, el: h("span", { class: "chip" },
      h("span", { class: "chip-emoji" }, sp.emoji), h("strong", {}, sp.name), " ", h("span", { class: "muted" }, sum.text)) }));
  for (let i = 0; i <= 14; i++) {
    const d = addDays(today, i);
    for (const x of holidaysOn(d)) chips.push({ sort: i + 0.5, el: h("span", { class: "chip holiday" },
      h("span", { class: "chip-emoji" }, x.emoji), h("strong", {}, x.name), " ",
      h("span", { class: "muted" }, i === 0 ? "今天 🎉" : i === 1 ? "明天" : `${i} 天后`)) });
  }
  chips.sort((a, b) => a.sort - b.sort);
  $("specials").replaceChildren(...chips.map(c => c.el));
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
  // One pie: right half is person 2, left half person 1, a slice per todo,
  // filled with that emoji's color once it's done.
  const pies = future ? [] : [duoPie(k)];
  const sp = specialsOn(state, k)[0];
  const isTogether = state.together && state.together < k && occurrenceIn({ date: state.together }, d.getFullYear()) === k;
  const mark = isTogether ? "💕" : sp ? sp.emoji : null;
  return h("button", {
    class: cls,
    onclick: () => { viewDate = k; render(); },
    "aria-label": d.toDateString() + (sp ? `, ${sp.name}` : ""),
  },
    h("span", { class: "wn" }, d.getDate()),
    h("span", { class: "pies" }, pies),
    // Up to two emojis in their own row: your dates first, then a holiday.
    (() => {
      const hol = holidaysOn(k)[0];
      const marks = [mark && { e: mark, t: isTogether ? "Anniversary" : sp.name }, hol && { e: hol.emoji, t: hol.name }].filter(Boolean);
      return marks.length ? h("span", { class: "marks", title: marks.map(x => x.t).join(" · ") },
        marks.map(x => h("span", {}, x.e))) : null;
    })(),
  );
}

// ---------- 足迹: places we punched in ----------
// With 📍 on (per phone, opt-in), each of TODAY's punch-ins notes where this
// phone is, rounded to ~1 km. Places get a name once (OpenStreetMap), then the
// 我们 tab shows them as pins: 💕 both, 🐶/🐷 one of you.
const cellOf = (lat, lng) => {
  const la = Math.round(lat * 100) / 100, lo = Math.round(lng * 100) / 100;
  return { key: `${la.toFixed(2)},${lo.toFixed(2)}`, lat: la, lng: lo };
};
let lastFix = null;                         // { cell, at } so quick ticks don't re-ask the GPS
function hereNow() {
  if (lastFix && Date.now() - lastFix.at < 10 * 60 * 1000) return Promise.resolve(lastFix.cell);
  return new Promise(resolve => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      pos => { const cell = cellOf(pos.coords.latitude, pos.coords.longitude); lastFix = { cell, at: Date.now() }; resolve(cell); },
      () => resolve(null),
      { enableHighAccuracy: false, maximumAge: 10 * 60 * 1000, timeout: 12000 });
  });
}
async function recordPlace(date) {
  if (!cfg.location || date !== todayKey() || cfg.me === null) return;
  const cell = await hereNow();
  if (!cell) return;
  const who = me();
  const known = state.places[cell.key], already = ((state.locs[date] || {})[who] || []).includes(cell.key);
  if (!known || !already) {
    doOp(s => {
      if (!s.places[cell.key]) s.places[cell.key] = { lat: cell.lat, lng: cell.lng };
      const day = (s.locs[date] ||= {}), list = (day[who] ||= []);
      if (!list.includes(cell.key)) list.push(cell.key);
    }, `📍 ${state.people[who]} @ ${cell.key} (${date})`);
  }
  if (!(state.places[cell.key] || {}).name) nameWhere(cell);
}
// A friendly name for a place, once, from OpenStreetMap (no key needed).
const naming = new Set();
async function nameWhere(cell) {
  if (naming.has(cell.key)) return;
  naming.add(cell.key);
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=14&lat=${cell.lat}&lon=${cell.lng}&accept-language=en`);
    if (!res.ok) return;
    const a = (await res.json()).address || {};
    const small = a.neighbourhood || a.suburb || a.city_district || a.quarter || a.village || a.town || "";
    const big = a.city || a.town || a.county || a.state || "";
    const name = [...new Set([small, big].filter(Boolean))].join(" · ") || "Somewhere";
    doOp(s => { if (s.places[cell.key] && !s.places[cell.key].name) s.places[cell.key].name = name.slice(0, 60); }, `📍 ${name}`);
  } catch (_) { /* try again next time */ } finally { naming.delete(cell.key); }
}

// Everything known about each place: which days, by whom.
function placeVisits(s) {
  const out = {};
  for (const [date, byP] of Object.entries(s.locs)) for (const [p, keys] of Object.entries(byP)) for (const k of keys) {
    const v = (out[k] ||= { key: k, days: new Set(), by: { 0: 0, 1: 0 }, first: date, last: date });
    v.days.add(date); v.by[p]++;
    if (date < v.first) v.first = date;
    if (date > v.last) v.last = date;
  }
  return Object.values(out).filter(v => s.places[v.key]);
}

// The map: MapLibre (open source) drawing OpenFreeMap's free vector tiles
// (no key, no account), recoloured in the app's pastel palette. Loaded only
// when the 我们 tab is first opened.
const MAPLIBRE = "https://unpkg.com/maplibre-gl@5.24.2/dist/maplibre-gl";
let mapLoading = null, map = null, mapMarkers = [], mapDrawn = "";
function loadMapLibre() {
  if (window.maplibregl) return Promise.resolve(window.maplibregl);
  if (mapLoading) return mapLoading;
  mapLoading = new Promise((resolve, reject) => {
    const css = h("link", { rel: "stylesheet", href: MAPLIBRE + ".css", crossorigin: "",
      integrity: "sha384-uTttxo/aOKbdE5RlD/SPzSDoDmNvGlUYPjONi2MN/b7c9HPSvW07OIuyP7uL6jxK" });
    const js = h("script", { src: MAPLIBRE + ".js", crossorigin: "",
      integrity: "sha384-X6kbdejl82fAIaiA17OIV7LfhWyT6rQvwuUjE6h1+vcrMM+DMjVkzy6lgHDrNksF" });
    js.onload = () => resolve(window.maplibregl);
    js.onerror = () => { mapLoading = null; reject(new Error("map failed to load")); };
    document.head.append(css, js);
  });
  return mapLoading;
}
const PASTEL = {
  land: "#fff6ee", park: "#e2f2da", wood: "#d6ecce", water: "#cde5f2", waterway: "#bcdbee",
  residential: "#fdf0e7", building: "#f9e2d5", buildingEdge: "#f2d0bf",
  minor: "#ffffff", majorCase: "#f6dccf", major: "#fffaf5", motorwayCase: "#fbd3c2", motorway: "#ffe6db",
  rail: "#f0d6df", boundary: "#e8b5c6", text: "#7a5547", waterText: "#5b8bae", halo: "#fffaf5",
};
// Recolour OpenFreeMap's "positron" style; labels in English.
function pastelize(style) {
  for (const l of style.layers) {
    const p = (l.paint ||= {}), id = l.id;
    // Less map clutter: no highway shields, airports or runways.
    if (/shield|airport|aeroway|boundary_3|boundary_disputed/.test(id)) { (l.layout ||= {}).visibility = "none"; continue; }
    if (l.type === "background") p["background-color"] = PASTEL.land;
    else if (id === "park") p["fill-color"] = PASTEL.park;
    else if (id === "landcover_wood") p["fill-color"] = PASTEL.wood;
    else if (id === "water") p["fill-color"] = PASTEL.water;
    else if (id === "waterway") p["line-color"] = PASTEL.waterway;
    else if (id === "landuse_residential") p["fill-color"] = PASTEL.residential;
    else if (id === "building") { p["fill-color"] = PASTEL.building; p["fill-outline-color"] = PASTEL.buildingEdge; }
    else if (/motorway.*casing/.test(id)) p["line-color"] = PASTEL.motorwayCase;
    else if (/motorway.*(inner|subtle)/.test(id)) p["line-color"] = PASTEL.motorway;
    else if (/major_casing/.test(id)) p["line-color"] = PASTEL.majorCase;
    else if (/major_(inner|subtle)/.test(id)) p["line-color"] = PASTEL.major;
    else if (/highway_(minor|path)/.test(id)) p["line-color"] = PASTEL.minor;
    else if (/^railway/.test(id) && !/dashline/.test(id)) p["line-color"] = PASTEL.rail;
    else if (/^boundary/.test(id)) p["line-color"] = PASTEL.boundary;
    if (l.type === "symbol" && l.layout && l.layout["text-field"] && !/shield/.test(id)) {
      p["text-color"] = /water/.test(id) ? PASTEL.waterText : PASTEL.text;
      p["text-halo-color"] = PASTEL.halo;
      l.layout["text-field"] = ["coalesce", ["get", "name:en"], ["get", "name:latin"], ["get", "name"]];
    }
  }
  return style;
}
let pastelStyle = null;
async function getPastelStyle() {
  if (!pastelStyle) pastelStyle = pastelize(await (await fetch("https://tiles.openfreemap.org/styles/positron")).json());
  return pastelStyle;
}

function renderPlaces() {
  const visits = placeVisits(state);
  const days = new Set(visits.flatMap(v => [...v.days])).size;
  $("placesCount").textContent = visits.length ? `${visits.length} 个地方 · ${days} 天` : "";
  $("placesEmpty").hidden = visits.length > 0;
  $("placesOptIn").hidden = cfg.location;
  $("placesMap").hidden = !visits.length;
  if (!visits.length) return;
  Promise.all([loadMapLibre(), getPastelStyle()]).then(([ml, style]) => {
    if (!map) {
      map = new ml.Map({
        container: $("placesMap"), style, attributionControl: { compact: true },
        dragRotate: false, pitchWithRotate: false, touchPitch: false,
        cooperativeGestures: true,          // one finger scrolls the page; two fingers move the map
        locale: { "CooperativeGesturesHandler.MobileHelpText": "用两根手指移动地图",
                  "CooperativeGesturesHandler.WindowsHelpText": "按住 Ctrl 滚动来缩放",
                  "CooperativeGesturesHandler.MacHelpText": "按住 ⌘ 滚动来缩放" },
      });
      map.touchZoomRotate.disableRotation();
      // Keep the map credits as a small ⓘ instead of a box over the map.
      map.on("load", () => document.querySelectorAll(".places-map .maplibregl-compact-show")
        .forEach(el => el.classList.remove("maplibregl-compact-show")));
    }
    map.resize();
    // Only redraw pins when something changed.
    const sig = JSON.stringify(visits.map(v => [v.key, v.by, v.days.size, (state.places[v.key] || {}).name]).concat(state.avatars));
    if (sig === mapDrawn) return;
    const first = !mapDrawn;
    mapDrawn = sig;
    mapMarkers.forEach(mk => mk.remove());
    mapMarkers = [];
    const bounds = new ml.LngLatBounds();
    for (const v of visits) {
      const pl = state.places[v.key], both = v.by[0] && v.by[1];
      const icon = both ? "💕" : v.by[0] ? state.avatars[0] : state.avatars[1];
      const days = n => `${n} day${n === 1 ? "" : "s"}`;
      const who = [0, 1].filter(p => v.by[p]).map(p => `${state.avatars[p]} ${state.people[p]} ${days(v.by[p])}`).join(" · ");
      const pop = h("div", { class: "pin-pop" },
        h("strong", {}, pl.name || "Somewhere"),
        h("div", {}, `${days(v.days.size)} · ${fmtDay(v.first)}${v.first !== v.last ? " – " + fmtDay(v.last) : ""}`),
        h("div", { class: "muted" }, who));
      const marker = new ml.Marker({ element: h("div", { class: "pin" + (both ? " both" : "") }, icon), anchor: "bottom" })
        .setLngLat([pl.lng, pl.lat])
        .setPopup(new ml.Popup({ offset: 28, closeButton: false, maxWidth: "220px" }).setDOMContent(pop))
        .addTo(map);
      mapMarkers.push(marker);
      bounds.extend([pl.lng, pl.lat]);
    }
    if (first || mapMarkers.length) {
      if (visits.length === 1) map.jumpTo({ center: bounds.getCenter(), zoom: 12 });
      else map.fitBounds(bounds, { padding: 44, maxZoom: 13, duration: first ? 0 : 600 });
    }
  }).catch(() => { $("placesEmpty").hidden = false; $("placesEmpty").textContent = "地图加载失败，检查网络后再打开试试"; });
}

// ---------- Google Calendar: each of you sees both schedules ----------
// Each phone reads its own Google Calendar (read-only) and saves a short copy
// of the next ~2 months in spaces/cal-<person>, which both phones watch.
// Google gives a browser a 1-hour key with no way to renew it in the
// background, so: open within the hour → refreshes by itself; later → one
// tap on 🔄 (Google only allows that window after a tap).
const CAL_BACK_DAYS = 7, CAL_AHEAD_DAYS = 60;
const calDocs = { 0: null, 1: null };
let calSubs = [], calSyncing = false, calLastSync = 0, calError = "";

function watchCalendars() {
  calSubs.forEach(u => u && u());
  calSubs = [0, 1].map(p => backend().subscribeDoc(`cal-${p}`, d => { calDocs[p] = d; render(); }));
}
function toEvent(e) {
  if (!e || e.status === "cancelled") return null;
  const self = (e.attendees || []).find(a => a.self);
  if (self && self.responseStatus === "declined") return null;
  const allDay = !!(e.start && e.start.date);
  const start = allDay ? e.start.date : e.start && e.start.dateTime;
  if (!start) return null;
  const end = (allDay ? e.end && e.end.date : e.end && e.end.dateTime) || start;
  const hidden = e.visibility === "private" || e.visibility === "confidential";
  return { t: hidden ? "忙碌 🔒" : String(e.summary || "（无标题）").slice(0, 80), s: start, e: end, a: allDay ? 1 : 0,
    l: hidden ? "" : String(e.location || "").split(",")[0].slice(0, 40) };
}
// Events on a local date (all-day end dates are exclusive).
function eventsOn(p, date) {
  const d = calDocs[p];
  if (!d || !Array.isArray(d.events)) return [];
  const dayStart = parseKey(date), dayEnd = parseKey(addDays(date, 1));
  return d.events.filter(ev => {
    if (ev.a) return ev.s <= date && date < ev.e;
    const s0 = new Date(ev.s), e0 = new Date(ev.e);
    return s0 < dayEnd && (e0 > dayStart || +e0 === +s0 && s0 >= dayStart);
  }).sort((x, y) => (y.a - x.a) || (x.s < y.s ? -1 : 1));
}
const fmtTime = iso => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

async function syncCalendar(interactive) {
  if (calSyncing || !user || cfg.me === null) return;
  let token = backend().calendarToken();
  if (!token && !interactive) { render(); return; }
  calSyncing = true; calError = ""; render();
  try {
    if (!token) token = await backend().connectCalendar();
    if (!token) return;                                    // went to Google in this tab; continues on return
    const from = parseKey(addDays(todayKey(), -CAL_BACK_DAYS)), to = parseKey(addDays(todayKey(), CAL_AHEAD_DAYS));
    const q = [["timeMin", from.toISOString()], ["timeMax", to.toISOString()], ["singleEvents", "true"],
      ["orderBy", "startTime"], ["maxResults", "250"]].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
    const res = await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events?${q}`,
      { headers: { Authorization: "Bearer " + token } });
    if (res.status === 401) { backend().forgetCalendarToken(); calError = "授权过期了，点 🔄 再同步一次"; return; }
    if (!res.ok) { calError = res.status === 403 ? "Google 没有允许读取日历（见设置里的说明）" : `同步失败（${res.status}）`; return; }
    const events = ((await res.json()).items || []).map(toEvent).filter(Boolean).slice(0, 300);
    await backend().writeDoc(`cal-${me()}`, { updated: new Date().toISOString(), events });
    cfg.calendar = true;
    calLastSync = Date.now();
  } catch (e) {
    const code = (e && e.code) || "";
    calError = code.includes("popup-closed") || code.includes("cancelled") ? "" : "连接日历没成功" + (code ? `（${code}）` : "");
  } finally {
    calSyncing = false;
    render();
  }
}
async function disconnectCalendar() {
  if (!confirm("断开 Google 日历？你的日程会从 App 里移除（不会动你的 Google 日历本身）。")) return;
  cfg.calendar = false;
  backend().forgetCalendarToken();
  try { await backend().writeDoc(`cal-${me()}`, { updated: new Date().toISOString(), events: [], off: true }); } catch (_) {}
  render();
}

function scheduleColumn(p, date) {
  const doc = calDocs[p], mine = p === me(), evs = eventsOn(p, date);
  const connected = doc && !doc.off;
  let status = null;
  if (mine) {
    if (calSyncing) status = h("span", { class: "muted" }, "同步中…");
    else if (!cfg.calendar && !connected) status = h("button", { class: "pill sm-pill", onclick: () => syncCalendar(true) }, "📅 连接 Google 日历");
    else status = h("button", { class: "pill sm-pill", title: "重新同步", onclick: () => syncCalendar(true) },
      backend().calendarToken() && connected ? `🔄 ${fmtTime(doc.updated)}` : "🔄 同步");
  } else if (connected) status = h("span", { class: "muted" }, `更新于 ${fmtDay(dateKey(new Date(doc.updated)))} ${fmtTime(doc.updated)}`);
  return h("div", { class: "sched-col p" + p },
    h("div", { class: "sched-head" }, h("strong", {}, `${state.avatars[p]} ${state.people[p]}`), status),
    connected
      ? (evs.length ? h("ul", { class: "sched-list" }, evs.map(ev => h("li", {},
          h("span", { class: "sched-time" }, ev.a ? "全天" : fmtTime(ev.s)),
          h("span", { class: "sched-title" }, ev.t, ev.l ? h("small", {}, ` · ${ev.l}`) : null))))
        : h("p", { class: "sched-empty" }, "没有安排 ☕"))
      : h("p", { class: "sched-empty" }, mine ? "连接后，你们俩都能看到彼此的日程" : "还没连接日历"),
  );
}
function renderSchedule(box, date) {
  const anyone = calDocs[0] || calDocs[1] || cfg.calendar;
  if (!box) return;
  box.hidden = false;
  const m = me();
  box.replaceChildren(
    h("div", { class: "sched-title-row" }, h("h3", {}, date === todayKey() ? "📅 今天的日程" : `📅 ${fmtDay(date)} 的日程`)),
    calError ? h("p", { class: "error small" }, calError) : null,
    h("div", { class: "sched-cols" }, scheduleColumn(m, date), scheduleColumn(1 - m, date)),
  );
  if (!anyone && date !== todayKey()) box.hidden = true;
}

// ---------- wish list: things to do together ----------
// When a wish is added we guess an emoji and an effort level from its words
// (Chinese or English) and SAVE them, so they never change on refresh.
// Effort: 1 = 轻松 (an evening), 2 = 要安排 (a day out / planning), 3 = 大计划 (travel, big life stuff).
const WISH_RULES = [
  // [keywords, emoji, effort]   — first match wins for the emoji; effort takes the max of all matches
  [["极光", "aurora", "northern lights"], "🌌", 3],
  [["日本", "japan", "tokyo", "东京", "京都", "大阪"], "🗾", 3],
  [["巴黎", "paris", "法国", "france"], "🗼", 3],
  [["迪士尼", "disney"], "🏰", 3],
  [["环球影城", "universal studios"], "🎢", 3],
  [["婚礼", "结婚", "wedding", "marry", "求婚", "propose"], "💍", 3],
  [["搬家", "买房", "new home", "move in", "house"], "🏡", 3],
  [["养猫", "猫咪", "adopt a cat", "cat", "kitten"], "🐱", 3],
  [["养狗", "狗狗", "adopt a dog", "dog", "puppy"], "🐶", 3],
  [["潜水", "scuba", "dive", "diving", "snorkel"], "🤿", 3],
  [["滑雪", "ski", "snowboard"], "🎿", 3],
  [["自驾", "road trip"], "🚗", 3],
  [["出国", "国外", "abroad", "overseas", "欧洲", "europe", "环球"], "🌍", 3],
  [["旅行", "旅游", "travel", "trip", "vacation", "度假", "holiday"], "✈️", 3],
  [["游轮", "cruise"], "🛳️", 3],
  [["海边", "沙滩", "海滩", "看海", "beach", "ocean", "sea", "seaside"], "🌊", 2],
  [["冲浪", "surf"], "🏄", 2],
  [["露营", "camp", "camping", "tent"], "⛺", 2],
  [["徒步", "爬山", "登山", "hike", "hiking", "mountain", "trail"], "🥾", 2],
  [["日出", "sunrise"], "🌅", 2],
  [["日落", "夕阳", "sunset"], "🌇", 2],
  [["星星", "看星", "stargazing", "stars", "milky way", "银河", "流星"], "🌠", 2],
  [["温泉", "hot spring", "onsen", "spa"], "♨️", 2],
  [["雪", "snow"], "❄️", 2],
  [["演唱会", "concert", "festival", "音乐节"], "🎤", 2],
  [["游乐园", "乐园", "amusement", "theme park", "过山车", "roller coaster"], "🎢", 2],
  [["音乐剧", "话剧", "musical", "broadway", "theater", "theatre", "show"], "🎭", 2],
  [["动物园", "zoo"], "🦁", 2],
  [["水族馆", "aquarium"], "🐠", 2],
  [["钓鱼", "fishing"], "🎣", 2],
  [["纹身", "tattoo"], "🖋️", 2],
  [["电影", "movie", "film", "cinema"], "🎬", 1],
  [["野餐", "picnic"], "🧺", 1],
  [["火锅", "hotpot", "hot pot"], "🍲", 1],
  [["寿司", "sushi"], "🍣", 1],
  [["烧烤", "bbq", "barbecue"], "🍖", 1],
  [["奶茶", "boba", "bubble tea"], "🧋", 1],
  [["咖啡", "coffee", "cafe", "café"], "☕", 1],
  [["蛋糕", "烘焙", "bake", "baking", "cake", "cookie"], "🧁", 1],
  [["做饭", "下厨", "cook", "cooking", "recipe"], "🍳", 1],
  [["餐厅", "大餐", "吃", "restaurant", "dinner", "brunch", "eat", "food"], "🍽️", 1],
  [["喝酒", "wine", "红酒", "cocktail", "酒吧", "bar"], "🍷", 1],
  [["博物馆", "美术馆", "museum", "gallery", "exhibit", "展"], "🏛️", 1],
  [["烟花", "fireworks"], "🎆", 1],
  [["拍照", "照片", "photo", "photoshoot", "picture"], "📸", 1],
  [["游泳", "swim"], "🏊", 1],
  [["骑车", "自行车", "bike", "cycling"], "🚲", 1],
  [["跳舞", "dance", "dancing"], "💃", 1],
  [["唱歌", "ktv", "karaoke"], "🎤", 1],
  [["游戏", "game", "gaming", "switch"], "🎮", 1],
  [["拼图", "puzzle", "乐高", "lego"], "🧩", 1],
  [["看书", "读书", "book", "read"], "📚", 1],
  [["花", "flower", "bouquet"], "💐", 1],
  [["公园", "park", "散步", "walk"], "🌳", 1],
  [["健身", "gym", "workout", "跑步", "run"], "💪", 1],
  [["瑜伽", "yoga"], "🧘", 1],
  [["情侣装", "matching"], "👕", 1],
  [["手工", "diy", "craft"], "✂️", 1],
  [["学", "learn", "class", "lesson", "课"], "📖", 2],   // general, so last
];
// Size words push the effort up or down.
const BIG_WORDS = ["一周", "一个月", "week", "month", "出国", "abroad", "overseas", "long"];
const SMALL_WORDS = ["在家", "at home", "今晚", "tonight", "一起看", "周末", "weekend"];
// Chinese: substring. English: whole words (plural ok), so "vacation" isn't "cat".
const wordRe = {};
function hasWord(t, w) {
  if (!/^[a-z0-9 '\-]+$/.test(w)) return t.includes(w);
  const re = wordRe[w] || (wordRe[w] = new RegExp(`(^|[^a-z])${w.replace(/[-]/g, "\\-")}(s|es)?([^a-z]|$)`));
  return re.test(t);
}
function guessWish(text) {
  const t = text.toLowerCase();
  let emoji = null, effort = 0;
  for (const [words, e, eff] of WISH_RULES) {
    if (words.some(w => hasWord(t, w))) { if (!emoji) emoji = e; effort = Math.max(effort, eff); }
  }
  if (!effort) effort = 2;
  if (BIG_WORDS.some(w => hasWord(t, w))) effort = 3;
  else if (SMALL_WORDS.some(w => hasWord(t, w)) && effort === 2 && !emoji) effort = 1;
  return { emoji: emoji || "💫", effort };
}
const EFFORT = { 1: { label: "轻松", dot: "🟢" }, 2: { label: "要安排", dot: "🟡" }, 3: { label: "大计划", dot: "🔴" } };

function opAddWish(text) {
  const g = guessWish(text);
  const w = { id: Math.random().toString(36).slice(2, 10), text: text.slice(0, 80), emoji: g.emoji, effort: g.effort,
    by: me(), added: todayKey(), done: null };
  doOp(s => { if (!s.wishes.some(x => x.id === w.id)) s.wishes.push(clone(w)); }, `Wish: ${w.emoji} ${w.text}`);
  return w;
}
function opEditWish(id, changes, label) {
  doOp(s => { const w = s.wishes.find(x => x.id === id); if (w) Object.assign(w, changes); }, label || `Edit wish ${id}`);
}
function opDeleteWish(id) {
  doOp(s => { s.wishes = s.wishes.filter(x => x.id !== id); }, `Delete wish ${id}`);
}

// Open wishes: easiest first (then oldest). Come-true wishes below, newest first.
function sortedWishes(s) {
  const open = s.wishes.filter(w => !w.done).sort((a, b) => a.effort - b.effort || (a.added < b.added ? -1 : 1));
  const done = s.wishes.filter(w => w.done).sort((a, b) => (a.done < b.done ? 1 : -1));
  return { open, done };
}

function wishItem(w) {
  const toggle = e => {
    const now = !w.done;
    opEditWish(w.id, { done: now ? todayKey() : null, doneBy: now ? me() : null },
      `${now ? "Wish came true" : "Wish reopened"}: ${w.emoji} ${w.text}`);
    if (now) { burst(e.clientX, e.clientY, [w.emoji, "✨", "💕", "🎉"], 12, 90); toast(`愿望实现啦 ${w.emoji} ✨`); }
  };
  const eff = EFFORT[w.effort] || EFFORT[2];
  return h("li", { class: "wish" + (w.done ? " done" : "") + " e" + w.effort },
    h("button", { class: "wish-emoji", title: "改 emoji / 难度", onclick: () => openWishEditor(w.id) }, w.emoji),
    h("div", { class: "wish-body", onclick: () => openWishEditor(w.id) },
      h("div", { class: "wish-text" }, w.text),
      h("div", { class: "wish-meta" },
        h("span", { class: "who p" + w.by }, `${state.people[w.by] || "?"} 想的`),
        w.done ? h("span", { class: "muted" }, ` · ${fmtDay(w.done)} 实现 ✨`) : h("span", { class: "effort e" + w.effort }, `${eff.dot} ${eff.label}`)),
    ),
    h("button", { class: "wish-check" + (w.done ? " on" : ""), "aria-pressed": String(!!w.done),
      "aria-label": w.done ? "标记为未实现" : "标记为实现了", onclick: toggle }, w.done ? "✓" : ""),
  );
}

function renderWishes() {
  const { open, done } = sortedWishes(state);
  $("wishOpen").replaceChildren(...(open.length ? open.map(wishItem)
    : [h("li", { class: "wish-empty" }, "还没有愿望，写下第一个想一起做的事吧 💫")]));
  $("wishDone").replaceChildren(...done.map(wishItem));
  $("wishDoneTitle").hidden = !done.length;
  $("wishCount").textContent = done.length ? `已实现 ${done.length} / ${state.wishes.length}` : "";
}

let wishEditing = null;
function openWishEditor(id) {
  const w = state.wishes.find(x => x.id === id);
  if (!w) return;
  wishEditing = id;
  $("wishEditText").value = w.text;
  $("wishEditEmoji").value = w.emoji;
  $("wishEditEffort").replaceChildren(...[1, 2, 3].map(e =>
    h("option", { value: String(e), selected: w.effort === e }, `${EFFORT[e].dot} ${EFFORT[e].label}`)));
  $("wishDialog").showModal();
}
function wireWishes() {
  $("wishForm").onsubmit = e => {
    e.preventDefault();
    const text = $("wishInput").value.trim();
    if (!text) return;
    const w = opAddWish(text);
    $("wishInput").value = "";
    setStatus(`加入愿望清单 ${w.emoji}`);
  };
  $("wishSave").onclick = () => {
    const w = state.wishes.find(x => x.id === wishEditing);
    if (w) {
      const text = $("wishEditText").value.trim() || w.text, emoji = $("wishEditEmoji").value.trim() || w.emoji;
      const effort = Number($("wishEditEffort").value) || w.effort;
      if (text !== w.text || emoji !== w.emoji || effort !== w.effort) opEditWish(w.id, { text: text.slice(0, 80), emoji, effort });
    }
    $("wishDialog").close();
  };
  $("wishDelete").onclick = () => {
    const w = state.wishes.find(x => x.id === wishEditing);
    if (w && confirm(`删除愿望 “${w.text}”？`)) { opDeleteWish(w.id); $("wishDialog").close(); }
  };
}

// ---------- holidays (computed here: Chinese lunar, couples, US) ----------
// Nothing is fetched: fixed dates, "nth weekday" rules, Easter, the Qingming
// solar term, and lunar dates via the browser's built-in Chinese calendar.
const holidayCache = {};
const nthWeekday = (y, m, wd, n) => {           // n-th weekday (0=Sun) of month m (1-12); n=-1 = last
  if (n > 0) { const first = new Date(y, m - 1, 1); return dateKey(new Date(y, m - 1, 1 + ((wd - first.getDay() + 7) % 7) + (n - 1) * 7)); }
  const last = new Date(y, m, 0); return dateKey(new Date(y, m - 1, last.getDate() - ((last.getDay() - wd + 7) % 7)));
};
function easter(y) {                            // Anonymous Gregorian algorithm
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return dateKey(new Date(y, month - 1, day));
}
function lunarDates(y) {                        // "m-d" (regular lunar months) -> Gregorian date in year y
  const out = {};
  try {
    const f = new Intl.DateTimeFormat("en-u-ca-chinese", { month: "numeric", day: "numeric" });
    if (f.resolvedOptions().calendar !== "chinese") return out;
    for (let t = new Date(y, 0, 1); t.getFullYear() === y; t.setDate(t.getDate() + 1)) {
      const parts = f.formatToParts(t);
      const mo = parts.find(x => x.type === "month").value, da = parts.find(x => x.type === "day").value;
      if (/^\d+$/.test(mo) && !out[`${mo}-${da}`]) out[`${mo}-${da}`] = dateKey(t);  // skip leap months ("6bis")
    }
  } catch (_) { /* no Chinese calendar support: lunar holidays just don't show */ }
  return out;
}
function holidaysOfYear(y) {
  if (holidayCache[y]) return holidayCache[y];
  const map = {}, add = (date, emoji, name) => { if (date) (map[date] ||= []).push({ emoji, name }); };
  const md = (m, d) => dateKey(new Date(y, m - 1, d));
  // Chinese traditional (lunar)
  const lunar = lunarDates(y);
  if (lunar["1-1"]) add(addDays(lunar["1-1"], -1), "🧨", "除夕");
  add(lunar["1-1"], "🧧", "春节");
  add(lunar["1-15"], "🏮", "元宵节");
  add(lunar["5-5"], "🐉", "端午节");
  add(lunar["7-7"], "💞", "七夕");
  add(lunar["8-15"], "🥮", "中秋节");
  add(lunar["9-9"], "🌼", "重阳节");
  const yy = y % 100;                           // Qingming solar term (21st century)
  add(md(4, Math.floor(yy * 0.2422 + 4.81) - Math.floor((yy - 1) / 4)), "🌿", "清明节");
  // Couples
  add(md(2, 14), "💝", "情人节");
  add(md(5, 20), "💌", "520");
  // US
  add(md(1, 1), "🎉", "元旦");
  add(nthWeekday(y, 1, 1, 3), "✊", "马丁·路德·金纪念日");
  add(nthWeekday(y, 2, 1, 3), "🇺🇸", "总统日");
  add(easter(y), "🐣", "复活节");
  add(nthWeekday(y, 5, 0, 2), "💐", "母亲节");
  add(nthWeekday(y, 5, 1, -1), "🇺🇸", "阵亡将士纪念日");
  add(nthWeekday(y, 6, 0, 3), "👔", "父亲节");
  add(md(6, 19), "🇺🇸", "六月节");
  add(md(7, 4), "🎆", "美国独立日");
  add(nthWeekday(y, 9, 1, 1), "🛠️", "劳动节");
  add(md(10, 31), "🎃", "万圣节");
  add(md(11, 11), "🎖️", "退伍军人节");
  add(nthWeekday(y, 11, 4, 4), "🦃", "感恩节");
  add(md(12, 24), "🎁", "平安夜");
  add(md(12, 25), "🎄", "圣诞节");
  add(md(12, 31), "🥂", "跨年夜");
  return (holidayCache[y] = map);
}
const holidaysOn = date => (cfg.holidays ? holidaysOfYear(parseKey(date).getFullYear())[date] || [] : []);

// ---------- todo colors (for the calendar pies) ----------
const EMOJI_COLORS = {
  "💪": "#f5a23a", "🏋️": "#8a8f98", "🥬": "#5cbf5c", "🥦": "#4fa84f", "🍌": "#ffd43b", "🍎": "#ef5350", "🥝": "#8cc63f", "🍓": "#ff4d6d", "🍊": "#ff9f1c", "🍇": "#9b5de5",
  "💧": "#4fb3f6", "💩": "#9a643c", "😴": "#8e8cd8", "📚": "#5b8def", "🧘": "#b48be0", "🚶": "#7cc4a0",
  "🏃": "#ff8a65", "🦷": "#9fd8f0", "💊": "#f06292", "🥛": "#d9e6f2", "🍵": "#8bc34a", "☀️": "#ffc107",
};
const colorCache = {};
// Average color of the emoji as drawn, for emojis not in the list above.
function sampleEmojiColor(e) {
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 24;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.font = "20px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(e, 12, 13);
    const d = g.getImageData(0, 0, 24, 24).data;
    let r = 0, gr = 0, b = 0, w = 0;
    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3] / 255, lum = (d[i] + d[i + 1] + d[i + 2]) / 3;
      if (a < 0.5 || lum < 40 || lum > 235) continue; // skip outlines and highlights
      r += d[i]; gr += d[i + 1]; b += d[i + 2]; w++;
    }
    return w ? `rgb(${Math.round(r / w)},${Math.round(gr / w)},${Math.round(b / w)})` : null;
  } catch (_) { return null; }
}
function taskColor(t) {
  if (t.color) return t.color;
  if (!(t.emoji in colorCache)) {
    const hue = [...t.emoji].reduce((a, ch) => a + ch.codePointAt(0), 0) % 360;
    colorCache[t.emoji] = EMOJI_COLORS[t.emoji] || sampleEmojiColor(t.emoji) || `hsl(${hue} 70% 62%)`;
  }
  return colorCache[t.emoji];
}

// Slices for one person across half the pie (from..from+180deg).
function halfStops(p, k, from) {
  const ts = tasksFor(state, p);
  if (!ts.length) return { stops: [`var(--pie-off) ${from}deg ${from + 180}deg`], done: [] , all: false };
  const seg = 180 / ts.length, gap = 5;
  const done = ts.filter(t => doneOn(state, k, p, t));
  const stops = ts.map((t, i) => {
    const a = from + i * seg, b = from + (i + 1) * seg;
    const c = !done.includes(t) ? "var(--pie-off)" : excused(state, k, p, t) && countFor(state, k, p, t.id) < t.target ? "var(--rose)"
      : taskColor({ emoji: dayEmoji(state, k, p, t) });
    return `${c} ${a}deg ${b - gap}deg, var(--card) ${b - gap}deg ${b}deg`;
  });
  return { stops, done, all: done.length === ts.length };
}

function duoPie(k) {
  const r = halfStops(1, k, 0), l = halfStops(0, k, 180); // clockwise from 12 o'clock: right half first
  const label = p => `${state.people[p]}: ${(p ? r : l).done.map(t => t.emoji).join("") || "nothing yet"}`;
  return h("span", {
    class: "duo-pie" + (l.all ? " full0" : "") + (r.all ? " full1" : "") + (!l.done.length && !r.done.length ? " empty" : ""),
    title: `${label(0)} · ${label(1)}`,
  }, h("span", { class: "duo-pie-in", style: `background: conic-gradient(${r.stops.concat(l.stops).join(", ")})` }));
}

function renderCalendar(today, cyc) {
  const d = parseKey(viewDate);
  const y = d.getFullYear(), m = d.getMonth();
  const first = dateKey(new Date(y, m, 1));
  const nextFirst = dateKey(new Date(y, m + 1, 1));
  const start = addDays(first, -((new Date(y, m, 1).getDay() + 6) % 7));
  const cells = [];
  for (let k = start; k < nextFirst || cells.length % 7; k = addDays(k, 1)) {
    cells.push(dayCell(k, today, cyc, k < first || k >= nextFirst));
  }
  const heads = ["M", "T", "W", "T", "F", "S", "S"].map(x => h("span", { class: "wd" }, x));
  const head = h("div", { class: "month-head" },
    h("button", { class: "icon-btn sm", "aria-label": "Previous month",
      onclick: () => { viewDate = dateKey(new Date(y, m - 1, 1)); render(); } }, "‹"),
    h("strong", {}, d.toLocaleDateString(undefined, { month: "long", year: "numeric" })),
    h("button", { class: "icon-btn sm", "aria-label": "Next month",
      onclick: () => { viewDate = nextFirst; render(); } }, "›"),
  );
  const legend = h("div", { class: "legend" },
    h("span", {}, h("i", { class: "sw p0" }), `${state.people[0]} (left half)`),
    h("span", {}, h("i", { class: "sw p1" }), `${state.people[1]} (right half)`),
    cyc ? [
      h("span", {}, h("i", { class: "sw period" }), `${state.people[cyc.who]}'s period`),
      h("span", {}, h("i", { class: "sw predicted" }), "Predicted"),
      h("span", {}, h("i", { class: "sw fertile" }), "Fertile"),
    ] : null);
  const seen = new Set();
  const todoKey = h("div", { class: "legend todo-key" }, state.tasks.filter(t => !seen.has(t.emoji) && seen.add(t.emoji))
    .map(t => h("span", {}, h("i", { class: "sw", style: `background:${taskColor(t)}` }), t.emoji)));
  $("week").replaceChildren(head, h("div", { class: "cal-grid" }, heads, cells), todoKey, legend);
}

function renderExtras(box, date, today, cyc) {
  const parts = holidaysOn(date).map(x => h("div", { class: "extra-line" },
    h("span", { class: "chip-emoji" }, x.emoji), h("strong", {}, x.name)));
  parts.push(...specialsOn(state, date).map(sp =>
    h("div", { class: "extra-line" }, h("span", { class: "chip-emoji" }, sp.emoji),
      h("strong", {}, sp.name), " ", h("span", { class: "muted" }, specialLabelOn(sp, date)))));
  if (state.together && state.together < date && occurrenceIn({ date: state.together }, parseKey(date).getFullYear()) === date) {
    const yrs = parseKey(date).getFullYear() - parseKey(state.together).getFullYear();
    parts.unshift(h("div", { class: "extra-line" }, h("span", { class: "chip-emoji" }, "💕"),
      h("strong", {}, `${ordinal(yrs)} anniversary`), " ", h("span", { class: "muted" }, `day ${daysBetween(state.together, date) + 1}`)));
  }
  if (cyc) for (const p of tracked(state)) parts.push(periodPanel(date, today, p === cyc.who ? cyc : cycleInfo(state, p)));
  box.replaceChildren(...parts);
  box.hidden = !parts.length;
}

function periodPanel(date, today, cyc) {
  const p = cyc.who, who = state.people[p], list = periodsOf(state, p);
  const lines = [];
  const current = cyc.actual.has(date) ? periodAt(list, date) : null;
  const latest = cyc.periods.filter(p => p.start <= date).pop();

  const future = date > today;
  if (future && cyc.predicted.has(date)) lines.push("🩸 Predicted period (estimate)");
  if (current) lines.push(`Period day ${daysBetween(current.start, date) + 1}`);
  else if (latest) lines.push(`Cycle day ${daysBetween(latest.start, date) + 1}`);
  if (cyc.ovulation.has(date)) lines.push("🥚 Likely ovulation");
  else if (cyc.fertile.has(date)) lines.push("🌱 Fertile window");
  if (date === today && latest) {
    if (cyc.late) lines.push(`Period ${cyc.late} day${cyc.late === 1 ? "" : "s"} late`);
    else if (cyc.next && !current) {
      const n = daysBetween(today, cyc.next);
      lines.push(`Next period in ~${n} day${n === 1 ? "" : "s"} (${fmtDay(cyc.next)})`);
    }
  }
  if (!cyc.periods.length) lines.push(`Mark the first day of ${who}'s period to start predictions.`);
  else if (cyc.periods.length < 2) lines.push("Predictions assume a 28-day cycle until there are two periods logged.");

  const btns = [];
  if (future) { /* can't log the future */ }
  else if (current) {
    if (current.end !== date)
      btns.push(h("button", { class: "pill", onclick: () => opPeriodEnd(p, date) }, "Period ended"));
    btns.push(h("button", { class: "pill ghost", onclick: () => {
      if (confirm(`Remove the period that started ${fmtDay(current.start)}?`)) opPeriodRemove(p, current.start);
    } }, "Remove period"));
  } else {
    btns.push(h("button", { class: "pill rose", onclick: () => opPeriodStart(p, date) }, "🩸 Period started"));
    const open = periodToEnd(list, date);
    if (open && !open.end) // forgot to end it within MAX_PERIOD days
      btns.push(h("button", { class: "pill", onclick: () => opPeriodEnd(p, date) }, "Period ended"));
  }

  return h("div", { class: "period-panel" },
    h("div", { class: "period-title" }, `${who}'s cycle`,
      h("span", { class: "muted" }, ` · avg ${cyc.len}-day cycle, ${cyc.plen}-day period`)),
    lines.map(l => h("div", { class: "muted" }, l)),
    btns.length ? h("div", { class: "pill-row" }, btns) : null,
  );
}

function renderBoard(board, date) {
  board.replaceChildren();
  const m = me();
  for (const p of [m, 1 - m]) {
    const ts = tasksFor(state, p), daily = dailyTasks(state, p);
    const doneCount = daily.filter(t => doneOn(state, date, p, t)).length;
    const allDone = daily.length && doneCount === daily.length;
    const card = h("section", { class: "card p" + p + (allDone ? " all-done" : "") },
      h("header", {},
        h("h2", {}, h("span", { class: "card-avatar" }, avatarEl(p, "mini", exprFor(dayProgress(state, date, p)))), state.people[p],
          p === m ? h("span", { class: "you" }, "you") : null),
        h("span", { class: "score" }, allDone ? "All done 🎉" : `${doneCount}/${daily.length}`),
      ),
      h("ul", { class: "tasks" }, ts.map(t => taskRow(p, t, date))),
      ts.length ? null : h("p", { class: "hint" }, "Nothing here yet. Add a todo in Settings ✨"),
    );
    board.append(card);
  }
}

function taskRow(p, t, date) {
  const n = countFor(state, date, p, t.id);
  const ticked = n >= t.target;
  const canRest = !!t.periodSkip && isFemale(state, p);            // show the 🩸 toggle
  const resting = canRest && periodDays(state, p).has(date);
  const done = ticked || resting;
  const s = streak(state, p, t, date);
  const multi = t.target > 1 || !!t.repeat;
  const tap = e => {
    if (multi && ticked && !t.repeat) return setStatus("All done for today. Use − to undo.");
    const up = t.repeat || !ticked;
    const wasAll = dayProgress(state, date, p) >= 1;
    if (up) { justTapped = `${date}|${p}|${t.id}`; burst(e.clientX, e.clientY, [t.emoji].concat(sparkFor(p))); }
    opCheck(date, p, t.id, up ? 1 : -1);
    if (up) queueNotify(date, p, t.id);
    if (up) recordPlace(date);
    if (up && t.kinds && t.kinds.length) openPicker(date, p, t);
    if (up && !wasAll && dayProgress(state, date, p) >= 1) celebrate(p);
  };
  const just = justTapped === `${date}|${p}|${t.id}`;
  return h("li", { class: "task" + (done ? " done" : "") + (resting && !ticked ? " resting" : "") + (just ? " just" : "") },
    h("button", { class: "task-main", onclick: tap, "aria-pressed": String(done) },
      (() => {
        const picked = t.kinds ? picksFor(state, date, p, t.id) : [];
        if (!picked.length) return h("span", { class: "emoji" }, t.emoji);
        return h("span", { class: "emoji picked" + (picked.length > 1 ? " many" : ""), role: "button", title: "换一换",
          onclick: e => { e.stopPropagation(); openPicker(date, p, t); } },
          picked.slice(0, 2).join(""), picked.length > 2 ? h("small", {}, `+${picked.length - 2}`) : null);
      })(),
      h("span", { class: "tname" }, t.name,
        // The icon shows what was picked; this tag invites a pick, or lists them all when there are many.
        t.kinds && n > 0 && (picksFor(state, date, p, t.id).length === 0 || picksFor(state, date, p, t.id).length > 2)
          ? h("span", { class: "picks", role: "button", title: "选择种类",
              onclick: e => { e.stopPropagation(); openPicker(date, p, t); } },
              picksFor(state, date, p, t.id).join("") || "＋选")
          : null,
        resting && !ticked ? h("span", { class: "rest-tag" }, "生理期休息") : null,
        t.perWeek ? (() => {
          const c = weekCount(state, p, t, date);
          return h("span", { class: "week-chip" + (c >= t.perWeek ? " met" : ""), title: `每周至少 ${t.perWeek} 次` }, `本周 ${c}/${t.perWeek}`);
        })() : null,
        t.perWeek
          ? (s >= 1 ? h("span", { class: "streak", title: `连续 ${s} 周达标` }, `🔥${s}周`) : null)
          : (s >= 2 ? h("span", { class: "streak", title: `${s}-day streak` }, `🔥${s}`) : null)),
      t.repeat
        ? (n ? h("span", { class: "count tally" }, `×${n}`) : h("span", { class: "check plus" }, "+"))
        : multi
        ? h("span", { class: "count" }, `${n}/${t.target}`)
        : h("span", { class: "check" }, ticked ? "✓" : resting ? "🩸" : ""),
      multi && !t.repeat ? h("span", { class: "bar", style: `--pct:${n / t.target}` }) : null,
    ),
    multi && n > 0
      ? h("button", { class: "minus", "aria-label": `Undo one ${t.name}`, onclick: () => opCheck(date, p, t.id, -1) }, "−")
      : null,
    canRest
      ? h("button", { class: "minus period-btn" + (resting ? " on" : ""), "aria-pressed": String(resting),
          "aria-label": resting ? "取消生理期标记" : "标记生理期（今天休息）",
          title: resting ? "取消生理期标记" : "生理期：今天不健身，不影响连续打卡",
          onclick: () => opPeriodDay(p, date, !resting) }, "🩸")
      : null,
  );
}

// Pick which kinds (e.g. which fruits). Several allowed; changes save as you tap.
let pickerCtx = null;
function openPicker(date, p, t) {
  pickerCtx = { date, p, taskId: t.id };
  $("pickTitle").textContent = `${p === me() ? "" : state.people[p] + " "}吃了什么${t.name.replace(/^吃/, "")}？`;
  renderPicker();
  if (!$("pickDialog").open) $("pickDialog").showModal();
}
function renderPicker() {
  if (!pickerCtx) return;
  const { date, p, taskId } = pickerCtx, t = findTask(state, taskId);
  if (!t) return;
  const chosen = picksFor(state, date, p, taskId);
  $("pickChoices").replaceChildren(...(t.kinds || []).map(k => {
    const on = chosen.includes(k);
    return h("button", { type: "button", class: "pick-btn" + (on ? " sel" : ""), "aria-pressed": String(on),
      onclick: () => { opPick(date, p, taskId, k, !on); queueNotify(date, p, taskId); renderPicker(); } },
      h("span", { class: "pick-emoji" }, k), h("span", { class: "pick-name" }, KIND_NAMES[k] || ""));
  }));
}

function openMoodPicker() {
  const today = todayKey(), m = me(), cur = moodOf(state, today, m);
  $("moodChoices").replaceChildren(...MOODS.map(e =>
    h("button", { class: "mood-btn" + (e === cur ? " sel" : ""), value: e, "aria-label": e,
      onclick: () => opMood(today, m, e === cur ? null : e) }, e)));
  $("moodDialog").showModal();
}

let toastTimer;
function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3500);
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
  $("avatar0").value = state.avatars[0];
  $("avatar1").value = state.avatars[1];
  $("together").value = state.together || "";
  $("meName").textContent = state.people[cfg.me ?? 0];
  $("accountEmail").textContent = user ? user.email : "";
  $("newOwner").replaceChildren(...ownerOptions("both"));

  const list = $("taskList");
  list.replaceChildren();
  state.tasks.forEach((t, i) => {
    list.append(h("li", {},
      h("input", { class: "emoji-input", value: t.emoji, maxlength: 8, "aria-label": "Emoji",
        onchange: e => opEditTask(t.id, { emoji: e.target.value.trim() || "✅" }) }),
      h("input", { class: "grow", value: t.name, maxlength: 40, "aria-label": "Name",
        onchange: e => e.target.value.trim() && opEditTask(t.id, { name: e.target.value.trim() }) }),
      h("label", { class: "check-label", title: "Count every time, e.g. 💩" },
        h("input", { type: "checkbox", checked: !!t.repeat,
          onchange: e => opEditTask(t.id, { repeat: e.target.checked, target: 1 }) }), "🔁 repeats"),
      h("label", { class: "check-label", title: "留空 = 每天都要做" }, "每周",
        h("input", { type: "number", min: 1, max: 7, class: "num", value: t.perWeek || "", placeholder: "每天",
          onchange: e => { const v = parseInt(e.target.value, 10); opEditTask(t.id, { perWeek: v >= 1 && v <= 7 ? v : null }); } }), "次"),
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

  $("showPeriod").checked = cfg.showPeriod;
  $("notifyToggle").checked = cfg.notify;
  $("holidaysToggle").checked = cfg.holidays;
  $("locationToggle").checked = cfg.location;
  $("calStatus").textContent = cfg.calendar || (calDocs[me()] && !calDocs[me()].off) ? "已连接" : "未连接";
  $("calDisconnect").hidden = !(cfg.calendar || (calDocs[me()] && !calDocs[me()].off));
  $("notifyWho").textContent = state.people[1 - me()];
  $("notifyRow").hidden = !window.PUNCHIN_NOTIFY_URL;
  $("showPeriodRow").hidden = !tracked(state).length;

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


function moveTask(id, dir) {
  doOp(s => {
    const i = s.tasks.findIndex(t => t.id === id), j = i + dir;
    if (i < 0 || j < 0 || j >= s.tasks.length) return;
    [s.tasks[i], s.tasks[j]] = [s.tasks[j], s.tasks[i]];
  }, `Reorder todos`);
}

function wireSettings() {
  $("settingsDialog").addEventListener("close", render);
  [0, 1].forEach(p => {
    $("avatar" + p).onchange = e => {
      const a = e.target.value.trim().slice(0, 8);
      if (!a) return;
      doOp(s => { s.avatars[p] = a; }, `${state.people[p]}: avatar ${a}`);
    };
  });
  $("together").onchange = e => {
    const v = e.target.value || null;
    doOp(s => { s.together = v; }, v ? `Together since ${v}` : "Clear together date");
  };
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
      target: 1,
      repeat: $("newRepeat").checked,
      owner: parseOwner($("newOwner").value),
    };
    doOp(s => { if (!findTask(s, task.id)) s.tasks.push(clone(task)); }, `Add todo ${task.emoji} ${task.name}`);
    $("newName").value = ""; $("newEmoji").value = ""; $("newRepeat").checked = false;
    renderSettings();
  };
  $("showPeriod").onchange = e => { cfg.showPeriod = e.target.checked; render(); };
  $("notifyToggle").onchange = e => { cfg.notify = e.target.checked; };
  $("holidaysToggle").onchange = e => { cfg.holidays = e.target.checked; render(); };
  $("locationToggle").onchange = e => { setLocation(e.target.checked); renderSettings(); };
  $("calConnect").onclick = () => { $("settingsDialog").close(); syncCalendar(true); };
  $("calDisconnect").onclick = () => { $("settingsDialog").close(); disconnectCalendar(); };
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
  $("signOut").onclick = async () => {
    if (!confirm("Sign out on this device?")) return;
    $("settingsDialog").close();
    await backend().signOut();
  };
}

// Turning 📍 on asks the phone for permission right away (nothing is recorded until a punch-in).
async function setLocation(on) {
  cfg.location = on;
  if (on) {
    const cell = await hereNow();
    if (!cell) { cfg.location = false; toast("没拿到定位：请在手机设置里允许 Safari 使用位置"); }
    else toast("📍 已开启：之后打卡时会记下大概的地点");
  }
  render();
}

function openSettings(focusId) {
  if (!state) return;
  renderSettings();
  $("settingsDialog").showModal();
  if (focusId) $(focusId).focus();
}

// ---------- first-run dialogs ----------
function askWho() {
  const box = $("whoChoices");
  box.replaceChildren(...[0, 1].map(p =>
    h("button", { class: "who-btn p" + p, value: String(p), onclick: () => { claimPlayer(p); render(); } },
      avatarEl(p, "who-mascot", "happy"), h("span", {}, state.people[p]))));
  $("whoDialog").showModal();
}

// ---------- sign-in ----------
function showSignIn(message, invited = true) {
  const box = $("signInMascots");
  if (box && !box.children.length) {
    for (const kind of ["dog", "pig"]) {
      const m = h("span", { class: "signin-mascot mascot " + kind });
      m.innerHTML = mascotSvg(kind, "happy");
      box.append(m);
    }
  }
  $("signInError").textContent = message || "";
  $("signInError").hidden = !message;
  $("signInBtn").textContent = invited ? "Sign in with Google" : "Use a different Google account";
  if (!$("signInDialog").open) $("signInDialog").showModal();
}

async function doSignIn() {
  $("signInBtn").disabled = true;
  try {
    if (user) await backend().signOut(); // "use a different account"
    await backend().signIn();
  } catch (e) {
    showSignIn(explain(e));
  } finally {
    $("signInBtn").disabled = false;
  }
}

let unsubscribe = null, importing = false;

function onUser(u) {
  user = u;
  if (unsubscribe) { unsubscribe(); unsubscribe = null; }
  if (!u) {
    remote = state = null;
    pending = [];
    showSignIn();
    return;
  }
  if ($("signInDialog").open) $("signInDialog").close();
  setStatus("Loading…");
  unsubscribe = backend().subscribe(onData, e => {
    if ((e.code || "").includes("permission-denied")) {
      showSignIn(`${u.email} isn't on the guest list 🐾 Ask the other person to add it.`, false);
    } else {
      setStatus(explain(e), true);
    }
  });
}

async function onData(data, fromCache) {
  if (!data) {
    if (fromCache || importing) return; // the server may still have it
    importing = true;
    try {
      const legacy = await fetchLegacy(); // bring over the old GitHub data if this phone had it
      await backend().transact(cur => cur || clone(legacy || DEFAULT_STATE));
      if (legacy) toast("Moved your data over from GitHub ✨");
      forgetLegacy();
    } catch (e) {
      setStatus(explain(e), true);
    } finally {
      importing = false;
    }
    return; // the snapshot fires again with the new document
  }
  const next = normalize(clone(data));
  // A fresh, empty space but this phone still has the old GitHub data: offer to bring it over.
  if (legacyCreds() && !importing) {
    if (!Object.keys(next.checks).length) {
      importing = true;
      const legacy = await fetchLegacy();
      if (legacy) {
        await backend().transact(() => clone(legacy)).catch(e => setStatus(explain(e), true));
        toast("Moved your data over from GitHub ✨");
      }
      importing = false;
    }
    forgetLegacy();
  }
  const firstLoad = !remote;
  if (remote) announce(remote, next);
  remote = next;
  rebuild();
  const known = resolveMe();
  if (firstLoad) { watchCalendars(); if (cfg.calendar) setTimeout(() => syncCalendar(false), 300); }
  render();
  setStatus("");
  if (!known) {
    // Not linked yet: link this account to the player this phone already uses, or ask once.
    if (cfg.me !== null) claimPlayer(cfg.me);
    else if (!$("whoDialog").open) askWho();
  }
}

const myEmail = () => ((user && user.email) || "").toLowerCase();

// Pick this phone's player from the signed-in Google account. True if linked.
function resolveMe() {
  const i = state.emails.findIndex(e => e && e.toLowerCase() === myEmail());
  if (i < 0) return false;
  if (cfg.me !== i) cfg.me = i;
  return true;
}

// Link the signed-in Google account to player p (and unlink it from the other).
function claimPlayer(p) {
  const email = myEmail();
  if (!email) return;
  cfg.me = p;
  doOp(s => {
    s.emails = [0, 1].map(i => (i === p ? email : (s.emails[i] || "").toLowerCase() === email ? null : s.emails[i]));
  }, `${state.people[p]} is ${email}`);
}

// ---------- boot ----------
$("prevDay").onclick = () => { viewDate = addDays(viewDate, -1); render(); };
$("nextDay").onclick = () => { viewDate = addDays(viewDate, 1); render(); };
$("todayBtn").onclick = () => { viewDate = todayKey(); render(); };
document.querySelectorAll(".tabbar [data-tab]").forEach(b => {
  b.onclick = () => {
    if (b.dataset.tab === "settings") return openSettings();
    tab = b.dataset.tab;
    if (tab === "cal") viewDate = todayKey();
    render();
    window.scrollTo && window.scrollTo(0, 0);
  };
});
$("moodCard").onclick = () => openMoodPicker();
$("missCard").onclick = e => {
  opMiss(todayKey(), me());
  burst(e.clientX, e.clientY, ["💗", "💕", "💖"], 9, 80);
  const c = $("missCard");
  c.classList.remove("pop"); void c.offsetWidth; c.classList.add("pop");
  setStatus(`Sent 💗 to ${state.people[1 - me()]}`);
};
wireSettings();
wireWishes();
$("placesOptIn").onclick = () => setLocation(true);

$("signInBtn").onclick = doSignIn;
$("signInDialog").addEventListener("cancel", e => e.preventDefault());
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    render(); // also rolls over to a new day
    if (cfg.calendar && Date.now() - calLastSync > 10 * 60 * 1000) syncCalendar(false);
  }
  else { flush(); sendNotify(); }
});
window.addEventListener("beforeunload", e => {
  if (pending.length || flushing) { flush(); e.preventDefault(); }
});

// ---------- stay up to date ----------
// Phones keep old copies of the page around (GitHub allows 10 minutes, home-screen
// apps sometimes longer). When the app comes back to the front, ask for the
// current page and reload if a newer version has been published.
const MY_VERSION = ((document.documentElement || {}).dataset || {}).version || "";
let lastUpdateCheck = 0;
async function checkForUpdate() {
  if (!MY_VERSION || Date.now() - lastUpdateCheck < 60000) return;
  lastUpdateCheck = Date.now();
  try {
    const html = await (await fetch(`./?check=${Date.now()}`, { cache: "no-store" })).text();
    const live = (html.match(/data-version="([^"]+)"/) || [])[1];
    if (live && live !== MY_VERSION && !pending.length && !flushing) location.reload();
  } catch (_) { /* offline: try again later */ }
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkForUpdate(); });
setTimeout(checkForUpdate, 3000);

function boot() { backend().onUser(onUser); }
if (window.PunchBackend) boot();
else {
  window.addEventListener("punchin-backend", boot, { once: true });
  setTimeout(() => {
    if (!window.PunchBackend) setStatus("Couldn't load sign-in. Check your connection and reopen the app.", true);
  }, 10000);
}
