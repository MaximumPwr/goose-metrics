'use strict';

(() => {
  const CONFIG = window.GOOSE_CONFIG;
  const POLL_MS = 60 * 1000;
  const TICK_MS = 30 * 1000;
  const TIMEOUT_MS = 20 * 1000;
  const STALE_MS = 3 * 60 * 1000;
  const BATCH = 20; // so a long offline backlog can't outlast the request timeout
  const MIN_MS = 60 * 1000;
  const HOUR_MS = 60 * MIN_MS;
  const DAY_MS = 24 * HOUR_MS;
  const POTTY = ['pee', 'poop'];
  const ACTIVITY = ['walk', 'play', 'training'];
  const COLUMNS = ['id', 'timestamp_iso', 'date', 'time', 'type', 'detail',
    'duration_min', 'weight_lb', 'who', 'notes', 'created_at', 'deleted'];

  const $ = (id) => document.getElementById(id);

  // ---------- storage ----------

  const store = {
    get(name, fallback) {
      try {
        const raw = localStorage.getItem('goose.' + name);
        return raw === null ? fallback : JSON.parse(raw);
      } catch {
        return fallback;
      }
    },
    set(name, value) {
      localStorage.setItem('goose.' + name, JSON.stringify(value));
    },
  };

  let settings = store.get('settings', null); // { person, url, key }
  let cache = store.get('cache', []);         // what the Sheet last told us (or everything, in local mode)
  let queue = store.get('queue', []);         // [{ stamp, event }] not yet confirmed by the Sheet
  let lastSync = store.get('lastSync', 0);
  let syncError = null;                       // { kind, text }

  const isLocal = () => !settings || !settings.url;

  function persist() {
    store.set('cache', cache);
    store.set('queue', queue);
    store.set('lastSync', lastSync);
  }

  // ---------- events ----------

  const newId = () => (crypto.randomUUID
    ? crypto.randomUUID()
    : Date.now().toString(36) + Math.random().toString(36).slice(2, 10));

  const timeOf = (event) => Date.parse(event.timestamp_iso);

  function upsert(list, changes) {
    const byId = new Map(list.map((e) => [e.id, e]));
    changes.forEach((e) => byId.set(e.id, e));
    return [...byId.values()];
  }

  // Newest first. Unsent changes win over what the Sheet last said.
  function visibleEvents() {
    return upsert(cache, queue.map((q) => q.event))
      .filter((e) => !e.deleted && !Number.isNaN(timeOf(e)))
      .sort((a, b) => timeOf(b) - timeOf(a));
  }

  function saveEvents(changes) {
    if (isLocal()) {
      cache = upsert(cache, changes);
    } else {
      const ids = new Set(changes.map((e) => e.id));
      queue = queue
        .filter((q) => !ids.has(q.event.id))
        .concat(changes.map((event) => ({ stamp: newId(), event })));
    }
    persist();
    render();
    sync();
  }

  // ---------- API ----------

  class ApiError extends Error {}

  async function api(action, payload, conn = settings) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await fetch(conn.url, {
        method: 'POST',
        // text/plain keeps this a "simple" request: Apps Script can't answer a CORS preflight.
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ ...payload, action, key: conn.key }),
        signal: controller.signal,
      });
      const data = await response.json();
      // Apps Script always answers 200, so success lives in the body.
      if (!data.ok) throw new ApiError(data.error || 'unknown error');
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  function describeError(error) {
    if (error instanceof ApiError) {
      return error.message === 'unauthorized'
        ? { kind: 'auth', text: 'Wrong key' }
        : { kind: 'server', text: `Sheet error: ${error.message}` };
    }
    return { kind: 'network', text: "Can't reach the Sheet" };
  }

  let syncing = null;
  let syncAgain = false;

  // One sync at a time, so an older "list" reply can never overwrite a newer save.
  function sync() {
    if (isLocal()) return Promise.resolve();
    if (syncing) {
      syncAgain = true;
      return syncing;
    }
    syncing = (async () => {
      do {
        syncAgain = false;
        await syncOnce();
      } while (syncAgain && !syncError);
    })().finally(() => { syncing = null; });
    return syncing;
  }

  async function syncOnce() {
    const conn = settings;
    try {
      if (queue.length) {
        const sent = queue.slice(0, BATCH);
        const result = await api('save', { events: sent.map((q) => q.event) }, conn);
        if (conn !== settings) return;
        const rejected = new Set((result.rejected || []).map((r) => r.id));
        // Match on stamp, not event id: an edit made while this was in flight stays queued.
        const sentStamps = new Set(sent.map((q) => q.stamp));
        cache = upsert(cache, sent.map((q) => q.event).filter((e) => !rejected.has(e.id)));
        queue = queue.filter((q) => !sentStamps.has(q.stamp));
        persist();
        if (rejected.size) toast(`The Sheet refused ${rejected.size} ${rejected.size === 1 ? 'entry' : 'entries'}`);
        if (queue.length) {
          syncAgain = true; // send the next batch before asking for the list
          return;
        }
      }
      const result = await api('list', { days: CONFIG.historyDays }, conn);
      if (conn !== settings) return;
      cache = result.events;
      lastSync = Date.now();
      syncError = null;
      persist();
    } catch (error) {
      if (conn !== settings) return;
      syncError = describeError(error);
    }
    render();
  }

  // ---------- formatting ----------

  const pad = (n) => String(n).padStart(2, '0');

  function duration(ms) {
    const minutes = Math.max(0, Math.floor(ms / 60000));
    if (minutes < 60) return `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ${minutes % 60}m`;
    return `${Math.floor(hours / 24)}d ${hours % 24}h`;
  }

  const ago = (ms) => (ms < 60000 ? 'just now' : `${duration(ms)} ago`);
  // The same, with a smaller "ago" so the big number fits on one line of a card.
  const bigAgo = (ms) => (ms < 60000 ? 'just now' : [duration(ms), h('small', null, ' ago')]);
  const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const shortDate = (ms) => new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' });
  const isSameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
  const clockOrDate = (ms) => (isSameDay(ms, Date.now()) ? clock(ms) : `${shortDate(ms)}, ${clock(ms)}`);

  function dateStamp(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  // Value format of <input type="datetime-local">.
  function inputTime(ms) {
    const d = new Date(ms);
    return `${dateStamp(ms)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  // ISO 8601 with the local offset, so the Sheet column is readable.
  function localIso(ms) {
    const d = new Date(ms);
    const offset = -d.getTimezoneOffset();
    const sign = offset < 0 ? '-' : '+';
    const abs = Math.abs(offset);
    return `${inputTime(ms)}:${pad(d.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
  }

  const typeInfo = (type) => CONFIG.types[type] || { label: type, emoji: '•' };
  const detailOf = (event) => String(event.detail || '');
  const isAccident = (event) => POTTY.includes(event.type) && detailOf(event).toLowerCase() === 'inside';
  const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);

  // ---------- age ----------

  function ageDays() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    // Rounded, so a daylight saving change can't lose a day.
    return Math.round((today - new Date(`${CONFIG.birthday}T00:00`)) / DAY_MS);
  }

  const ageWeeks = () => Math.floor(ageDays() / 7);
  const ageMonths = () => ageDays() / (365.25 / 12);
  const guide = () => CONFIG.ageGuide.find((row) => row.untilWeeks === null || ageWeeks() < row.untilWeeks);

  // ---------- sleep ----------

  function isNightHour(ms) {
    const hour = new Date(ms).getHours();
    const { start, end } = CONFIG.night;
    return start > end ? hour >= start || hour < end : hour >= start && hour < end;
  }

  // The first time the clock reads night.end after ms.
  function nightEndAfter(ms) {
    const d = new Date(ms);
    d.setHours(CONFIG.night.end, 0, 0, 0);
    if (d.getTime() <= ms) d.setDate(d.getDate() + 1);
    return d.getTime();
  }

  // Worked out from the log every time and never saved, so editing or undoing an
  // entry moves the wake-up with it. Oldest first; end is null while he's asleep.
  function sleepSessions(list) {
    // At the same minute, "asleep" goes last: "pee, then crate" isn't a wake-up.
    const ordered = list.slice().sort((a, b) =>
      timeOf(a) - timeOf(b) || (a.type === 'sleep_start') - (b.type === 'sleep_start'));
    const sessions = [];
    let open = null;

    for (const event of ordered) {
      const at = timeOf(event);
      if (event.type === 'sleep_start') {
        if (open) continue;
        const overnight = isNightHour(at);
        open = {
          start: at,
          end: null,
          startEvent: event,
          endEvent: null,
          overnight,
          nightEnd: overnight ? nightEndAfter(at) : null,
          nightBreaks: [], // times he went out and came back to bed
        };
        sessions.push(open);
      } else if (open) {
        if (open.overnight && POTTY.includes(event.type) && at < open.nightEnd) {
          // Pee + poop on one trip out is a single break.
          const previous = open.nightBreaks[open.nightBreaks.length - 1];
          if (previous === undefined || at - previous >= CONFIG.nightBreakMin * MIN_MS) {
            open.nightBreaks.push(at);
          }
        } else {
          open.end = at;
          open.endEvent = event;
          open = null;
        }
      }
    }
    return sessions;
  }

  const isNapping = (sessions) => sessions.length > 0 && sessions[sessions.length - 1].end === null;

  // Milliseconds asleep between two moments, not counting night breaks.
  function sleptBetween(sessions, from, to) {
    const overlap = (start, end) => Math.max(0, Math.min(end, to) - Math.max(start, from));
    return sessions.reduce((total, session) => {
      const end = session.end ?? Date.now();
      const awake = session.nightBreaks.reduce(
        (sum, at) => sum + overlap(at, Math.min(at + CONFIG.nightBreakMin * MIN_MS, end)), 0);
      return total + overlap(session.start, end) - awake;
    }, 0);
  }

  // ---------- DOM helpers ----------

  // Text always goes in as text nodes, so nothing typed into the Sheet can run as HTML.
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [name, value] of Object.entries(attrs || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (name.startsWith('on')) el.addEventListener(name.slice(2), value);
      else el.setAttribute(name, value === true ? '' : value);
    }
    el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false && c !== ''));
    return el;
  }

  // Swap content only when it changed, so a background refresh can't eat a tap mid-press.
  function mount(container, ...nodes) {
    const next = container.cloneNode(false);
    next.append(...nodes.flat().filter(Boolean));
    if (next.innerHTML !== container.innerHTML) container.replaceChildren(...next.childNodes);
  }

  // A row of toggle buttons. Returns { el, set } and calls onPick on taps.
  function choices(options, selected, onPick, { className = 'segmented', clearable = false } = {}) {
    let current = selected;
    const buttons = options.map(([value, label]) => h('button', {
      type: 'button',
      onclick: () => {
        set(clearable && current === value ? null : value);
        onPick(current);
      },
    }, label));
    function set(value) {
      current = value;
      buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(options[i][0] === value)));
    }
    set(selected);
    return { el: h('div', { class: className }, buttons), set };
  }

  const field = (label, ...children) => h('fieldset', null, h('legend', null, label), ...children);

  // ---------- rendering ----------

  function levelFor(limit, ms) {
    if (!limit) return '';
    const minutes = ms / MIN_MS;
    if (limit.red != null && minutes >= limit.red) return 'red';
    if (limit.amber != null && minutes >= limit.amber) return 'amber';
    return '';
  }

  const level = (key, ms) => levelFor(CONFIG.thresholds[key], ms);

  const joined = (parts) => parts.filter(Boolean).flatMap((part, i) => (i ? [' · ', part] : [part]));

  function card({ label, value, status = '', flag = '', sub = [], wide = false, extra = [] }) {
    return h('article', { class: `card ${status} ${wide ? 'wide' : ''}` },
      h('div', { class: 'card-label' },
        h('span', null, label),
        status && h('span', { class: 'card-flag' }, flag || (status === 'red' ? 'Overdue' : 'Soon'))),
      h('div', { class: 'card-value' }, ...[value].flat()),
      h('div', { class: 'card-sub' }, joined(sub)),
      extra);
  }

  const nothingYet = (label, wide) => card({ label, value: '—', sub: ['Nothing logged yet'], wide });

  // Sleep in the last 24h against what's usual at his age, plus the recent average.
  function sleepBattery(list, sessions) {
    const now = Date.now();
    const [low, high] = guide().sleepHours;
    const slept = sleptBetween(sessions, now - DAY_MS, now);

    // Only whole days the log actually covers. Old weigh-ins don't count as logging.
    const oldest = Math.min(...list.filter((e) => e.type !== 'weight').map(timeOf));
    const days = Math.min(7, Math.floor((now - oldest) / DAY_MS));
    const average = days > 0 && sleptBetween(sessions, now - days * DAY_MS, now) / days;

    // No warning colour until there's a full day to judge.
    const short = low * HOUR_MS - slept;
    const tone = days < 1 ? '' : short <= 0 ? 'good' : short <= 2 * HOUR_MS ? 'amber' : 'red';

    const fill = h('div', { class: `battery-fill ${tone}` });
    // Set through the DOM: the page's security policy blocks style="" attributes.
    fill.style.width = `${Math.min(100, (slept / (high * HOUR_MS)) * 100).toFixed(1)}%`;

    return [
      h('div', { class: 'battery', 'aria-hidden': 'true' }, fill),
      h('div', { class: 'battery-text' },
        h('strong', null, `${duration(slept)} of ${low}–${high}h`), ' in the last 24h'),
      h('div', { class: 'card-sub' },
        days > 0 ? `${days}-day avg ${duration(average)}` : 'Less than a day logged'),
    ];
  }

  function renderCards(list, sessions) {
    const now = Date.now();
    const latest = (types) => list.find((e) => types.includes(e.type));

    const potty = (type, label) => {
      const last = latest([type]);
      if (!last) return nothingYet(label);
      const since = now - timeOf(last);
      const where = isAccident(last)
        ? h('span', { class: 'accident' }, '⚠ Inside')
        : capitalize(detailOf(last));
      return card({
        label,
        value: bigAgo(since),
        status: level(type, since),
        sub: [where, clockOrDate(timeOf(last)), last.who],
      });
    };

    // Counts up from the last pee or poop inside. No warning colours: a big number is good news.
    const accidentFree = () => {
      const label = '🏠 Accident-free';
      const last = list.find(isAccident);
      if (!last) return card({ label, value: 'No accidents yet 🎉', sub: ['Nothing logged inside'], wide: true });
      return card({
        label,
        value: duration(now - timeOf(last)),
        sub: [
          h('span', { class: 'accident' }, `⚠ ${typeInfo(last.type).label} inside`),
          clockOrDate(timeOf(last)),
          last.who,
        ],
        wide: true,
      });
    };

    const meal = () => {
      const label = '🍖 Last meal';
      const last = latest(['meal']);
      if (!last) return nothingYet(label);
      const since = now - timeOf(last);
      const today = list.filter((e) => e.type === 'meal' && isSameDay(timeOf(e), now)).length;
      return card({
        label,
        value: bigAgo(since),
        status: today >= CONFIG.mealsPerDay ? '' : level('meal', since),
        sub: [`${today} of ${CONFIG.mealsPerDay} today`, detailOf(last), last.who],
      });
    };

    // Today's total against a guide. No warning colours: more isn't better for a young puppy.
    const activity = () => {
      const today = list.filter((e) => ACTIVITY.includes(e.type) && isSameDay(timeOf(e), now));
      const minutes = today.reduce((sum, e) => sum + (Number(e.duration_min) || 0), 0);
      const each = Math.floor(ageMonths() * CONFIG.exerciseMinPerMonthOfAge);
      return card({
        label: '🦮 Walk / play',
        value: [`${minutes} min`, h('small', null, ' today')],
        sub: [
          `${today.length} ${today.length === 1 ? 'session' : 'sessions'}`,
          `guide ~${each} min each at ${ageWeeks()} wks`,
        ],
      });
    };

    const sleep = () => {
      const last = sessions[sessions.length - 1];
      if (!last) return nothingYet('😴 Sleep', true);
      const napping = last.end === null;
      const changed = napping ? last.start : last.end;
      const since = now - changed;
      const status = napping ? '' : levelFor(guide().awake, since);
      return card({
        label: napping ? '😴 Sleep' : '☀️ Sleep',
        value: `${napping ? 'Napping' : 'Awake'} ${duration(since)}`,
        status,
        flag: status === 'red' ? 'Overtired' : 'Nap soon',
        sub: [
          `since ${clockOrDate(changed)}`,
          napping && capitalize(detailOf(last.startEvent)),
          (napping ? last.startEvent : last.endEvent).who,
        ],
        extra: sleepBattery(list, sessions),
        wide: true,
      });
    };

    mount($('cards'), potty('pee', '💧 Last pee'), potty('poop', '💩 Last poop'), accidentFree(),
      meal(), activity(), sleep());
  }

  // The morning after: night potty breaks are easy to forget to write down.
  function renderNudge(sessions) {
    const now = Date.now();
    const night = sessions.filter((s) => s.overnight).pop();
    const holdHours = ageMonths() + 1; // roughly how long a puppy can hold it
    const missing = night && night.end !== null
      && isSameDay(night.end, now) && new Date(now).getHours() < 12
      && night.end - night.start > holdHours * HOUR_MS
      && !night.nightBreaks.length
      && store.get('noNightBreaks', null) !== night.startEvent.id;
    if (!missing) return mount($('nudge'));

    const id = night.startEvent.id;
    const middle = Math.max(night.start + MIN_MS,
      Math.min((night.start + night.end) / 2, night.nightEnd - 30 * MIN_MS));
    const where = detailOf(night.startEvent) === 'crate' ? 'in the crate' : 'asleep';

    mount($('nudge'), h('div', { class: 'nudge' },
      h('strong', null, 'No night potty breaks logged'),
      h('p', null, `${duration(night.end - night.start)} ${where}, he can usually hold ~${Math.round(holdHours * 2) / 2}h`),
      // mount() only swaps nodes when the HTML differs, so what the taps use is in data- attributes too.
      h('div', { class: 'nudge-actions' },
        h('button', {
          type: 'button',
          class: 'primary',
          'data-time': inputTime(middle),
          onclick: () => openNew('pee', middle),
        }, 'Add night pee'),
        h('button', {
          type: 'button',
          class: 'secondary',
          'data-id': id,
          onclick: () => {
            store.set('noNightBreaks', id);
            render();
          },
        }, 'None last night'))));
  }

  function renderQuick(sessions) {
    const napping = isNapping(sessions);
    const button = (kind, emoji, label, extra) => h('button', {
      type: 'button',
      class: extra,
      'data-kind': kind,
      onclick: () => openNew(kind),
    }, h('span', { class: 'emoji', 'aria-hidden': 'true' }, emoji), h('span', null, label));

    const buttons = Object.keys(CONFIG.types)
      .filter((type) => type !== 'wake')
      .map((type) => {
        if (type !== 'sleep_start') return button(type, typeInfo(type).emoji, typeInfo(type).label);
        return napping
          ? button('sleep', typeInfo('wake').emoji, 'Woke up')
          : button('sleep', typeInfo('sleep_start').emoji, 'Sleep');
      });

    mount($('quick'), button('potty', '💧💩', 'Potty: pee + poop outside', 'combo'), buttons);
  }

  function eventSummary(event, session) {
    const parts = [typeInfo(event.type).label];
    if (isAccident(event)) parts.push(h('span', { class: 'accident' }, '⚠ Inside'));
    else if (event.detail) parts.push(event.type === 'sleep_start' ? capitalize(detailOf(event)) : detailOf(event));
    if (event.duration_min) parts.push(`${event.duration_min} min`);
    if (event.weight_lb) parts.push(`${event.weight_lb} lb`);
    if (session) parts.push(session.end === null ? 'ongoing' : duration(session.end - session.start));
    return joined(parts);
  }

  function renderFeed(list, sessions) {
    const sessionById = new Map(sessions.map((s) => [s.startEvent.id, s]));
    const row = (event) => h('li', null,
      h('button', { type: 'button', class: 'feed-item', 'data-id': event.id, onclick: () => openEdit(event.id) },
        h('span', { class: 'feed-time' }, clock(timeOf(event))),
        h('span', { 'aria-hidden': 'true' }, typeInfo(event.type).emoji),
        h('span', { class: 'feed-main' },
          eventSummary(event, sessionById.get(event.id)),
          event.notes && h('span', { class: 'feed-note' }, String(event.notes))),
        h('span', { class: 'feed-who' }, event.who)));

    const now = Date.now();
    const yesterdayNoon = new Date(now);
    yesterdayNoon.setHours(12, 0, 0, 0);
    yesterdayNoon.setDate(yesterdayNoon.getDate() - 1);

    const today = list.filter((e) => isSameDay(timeOf(e), now));
    const yesterday = list.filter((e) => isSameDay(timeOf(e), yesterdayNoon));

    mount($('feed'),
      today.length
        ? h('ul', { class: 'feed-list' }, today.map(row))
        : h('p', { class: 'empty panel' }, 'Nothing logged today.'),
      yesterday.length > 0 && h('h3', { class: 'day-heading' }, 'Yesterday'),
      yesterday.length > 0 && h('ul', { class: 'feed-list' }, yesterday.map(row)));
  }

  function sparkline(points) {
    const NS = 'http://www.w3.org/2000/svg';
    const xs = points.map((p) => timeOf(p));
    const ys = points.map((p) => Number(p.weight_lb));
    const scale = (value, values, size) => {
      const min = Math.min(...values);
      const range = Math.max(...values) - min;
      return range ? 2 + ((value - min) / range) * (size - 4) : size / 2;
    };
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'sparkline');
    svg.setAttribute('viewBox', '0 0 100 40');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `Weight trend from ${ys[0]} to ${ys[ys.length - 1]} pounds`);
    const line = document.createElementNS(NS, 'polyline');
    line.setAttribute('points', points
      .map((p, i) => `${scale(xs[i], xs, 100).toFixed(2)},${(40 - scale(ys[i], ys, 40)).toFixed(2)}`)
      .join(' '));
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', 'currentColor');
    line.setAttribute('stroke-width', '2.5');
    line.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.append(line);
    return svg;
  }

  function renderWeight(list) {
    const weights = list.filter((e) => e.type === 'weight' && Number(e.weight_lb) > 0);
    if (!weights.length) {
      mount($('weight'), h('p', { class: 'empty' }, 'No weigh-ins yet.'));
      return;
    }
    const [latest, previous] = weights;
    const change = previous && Number(latest.weight_lb) - Number(previous.weight_lb);
    mount($('weight'),
      h('div', { class: 'weight-latest' }, `${latest.weight_lb} lb`),
      previous && h('div', { class: 'card-sub' },
        `${change >= 0 ? '+' : '−'}${Math.abs(change).toFixed(1)} lb since ${shortDate(timeOf(previous))}`),
      weights.length > 1 && sparkline(weights.slice().reverse()),
      h('ul', { class: 'weight-list' }, weights.slice(0, 5).map((e) => h('li', null,
        h('button', { type: 'button', 'data-id': e.id, onclick: () => openEdit(e.id) },
          h('span', null, shortDate(timeOf(e))),
          h('span', null, `${e.weight_lb} lb`))))));
  }

  function renderStatus() {
    const el = $('sync-status');
    const since = ago(Date.now() - lastSync);
    const waiting = queue.length ? `${queue.length} waiting to send` : '';
    let text;
    let warn = false;
    if (isLocal()) {
      text = 'On this phone only · tap to connect';
    } else if (syncError) {
      text = [syncError.text, waiting, lastSync && `updated ${since}`].filter(Boolean).join(' · ');
      warn = true;
    } else if (waiting) {
      text = `Sending… ${waiting}`;
    } else {
      text = lastSync ? `Updated ${since}` : 'Loading…';
      warn = lastSync > 0 && Date.now() - lastSync > STALE_MS;
    }
    el.textContent = text;
    el.classList.toggle('warn', warn);
  }

  function render() {
    if ($('home').hidden) return;
    const list = visibleEvents();
    const sessions = sleepSessions(list);
    $('age').textContent = `· ${ageWeeks()} wks`;
    renderStatus();
    renderNudge(sessions);
    renderCards(list, sessions);
    renderQuick(sessions);
    renderFeed(list, sessions);
    renderWeight(list);
  }

  // ---------- logging sheet ----------

  let draft = null;

  // at: preset the time instead of "Now".
  function openNew(kind, at) {
    const list = visibleEvents();
    const type = kind === 'potty' ? 'pee'
      : kind === 'sleep' ? (isNapping(sleepSessions(list)) ? 'wake' : 'sleep_start')
      : kind;
    const lastMeal = list.find((e) => e.type === 'meal');
    openSheet({
      kind,
      original: null,
      type,
      detail: POTTY.includes(type) ? 'outside'
        : type === 'meal' ? detailOf(lastMeal || {})
        : type === 'sleep_start' ? 'crate'
        : '',
      duration: '',
      weight: '',
      who: settings.person,
      notes: '',
      offset: at ? null : 0,
      time: at ? inputTime(at) : null,
    });
  }

  function openEdit(id) {
    const event = visibleEvents().find((e) => e.id === id);
    if (!event) return;
    openSheet({
      kind: event.type === 'sleep_start' || event.type === 'wake' ? 'sleep' : event.type,
      original: event,
      type: event.type,
      detail: POTTY.includes(event.type) ? detailOf(event).toLowerCase() : detailOf(event),
      duration: event.duration_min || '',
      weight: event.weight_lb || '',
      who: event.who,
      notes: event.notes || '',
      offset: null,
      time: inputTime(timeOf(event)),
    });
  }

  function openSheet(next) {
    draft = next;
    const { kind, original } = draft;
    const title = kind === 'potty' ? 'Potty: pee + poop'
      : kind === 'sleep' ? 'Sleep'
      : typeInfo(draft.type).label;
    $('sheet-title').textContent = original ? `Edit: ${title}` : title;
    $('sheet-delete').hidden = !original;
    $('sheet-error').hidden = true;

    const body = [];
    let focusTarget = $('sheet-save');

    // A text/number input plus one-tap chips that fill it in.
    const inputWithChips = (label, options, key, attrs, format) => {
      const input = h('input', { ...attrs, 'aria-label': label });
      input.value = draft[key];
      const row = choices(options.map((o) => [String(o), format(o)]), String(draft[key]), (value) => {
        draft[key] = value || '';
        input.value = draft[key];
      }, { className: 'chips', clearable: true });
      input.addEventListener('input', () => {
        draft[key] = input.value;
        row.set(input.value);
      });
      return field(label, row.el, input);
    };

    if (kind === 'potty' || POTTY.includes(draft.type)) {
      body.push(field('Where', choices([['outside', 'Outside'], ['inside', 'Inside (accident)']],
        draft.detail, (v) => { draft.detail = v; }).el));
    }

    if (kind === 'sleep') {
      const place = field('Where', choices([['crate', 'Crate'], ['nap', 'Somewhere else']],
        draft.detail, (v) => { draft.detail = v; }).el);
      place.hidden = draft.type === 'wake';
      body.push(field('What happened', choices(
        [['sleep_start', 'Fell asleep'], ['wake', 'Woke up']], draft.type, (v) => {
          draft.type = v;
          place.hidden = v === 'wake';
          if (v === 'sleep_start' && !draft.detail) {
            draft.detail = 'crate';
            place.querySelector('button').setAttribute('aria-pressed', 'true');
          }
        }).el), place);
    }

    if (draft.type === 'meal') {
      body.push(inputWithChips('Amount', CONFIG.mealAmounts, 'detail',
        { type: 'text', placeholder: 'Other amount' }, (o) => o));
    }

    if (draft.type === 'training') {
      body.push(inputWithChips('Skill', CONFIG.skills, 'detail',
        { type: 'text', placeholder: 'Other skill' }, (o) => o));
    }

    if (ACTIVITY.includes(draft.type)) {
      body.push(inputWithChips('Minutes (optional)', CONFIG.durations, 'duration',
        { type: 'number', inputmode: 'numeric', min: '0', placeholder: 'Other length' }, (o) => `${o}`));
    }

    if (draft.type === 'weight') {
      const input = h('input', {
        type: 'number', inputmode: 'decimal', step: '0.1', min: '0',
        'aria-label': 'Weight in pounds', placeholder: 'Pounds',
      });
      input.value = draft.weight;
      input.addEventListener('input', () => { draft.weight = input.value; });
      body.push(field('Weight (lb)', input));
      if (!original) focusTarget = input;
    }

    const timeInput = h('input', { type: 'datetime-local', 'aria-label': 'Date and time' });
    timeInput.value = draft.time || inputTime(Date.now());
    let nudges = null;
    if (!original) {
      nudges = choices([[0, 'Now'], [5, '−5m'], [15, '−15m'], [30, '−30m']], draft.offset, (minutes) => {
        draft.offset = minutes;
        draft.time = null;
        timeInput.value = inputTime(Date.now() - minutes * 60000);
      }, { className: 'segmented' });
    }
    timeInput.addEventListener('input', () => {
      draft.time = timeInput.value;
      draft.offset = null;
      nudges?.set(null);
    });
    body.push(field('When', nudges?.el, timeInput));

    body.push(field('Who', choices(CONFIG.people.map((p) => [p, p]), draft.who,
      (v) => { draft.who = v; }).el));

    const notes = h('input', { type: 'text', 'aria-label': 'Note', placeholder: 'Optional' });
    notes.value = draft.notes;
    notes.addEventListener('input', () => { draft.notes = notes.value; });
    body.push(field('Note', notes));

    $('sheet-body').replaceChildren(...body);
    $('sheet').showModal();
    $('sheet').scrollTop = 0;
    focusTarget.focus({ preventScroll: true });
  }

  function sheetError(message) {
    $('sheet-error').textContent = message;
    $('sheet-error').hidden = false;
  }

  function submitSheet(submitEvent) {
    submitEvent.preventDefault();
    const { kind, original, type } = draft;
    const now = Date.now();

    let when;
    if (original && draft.time === inputTime(timeOf(original))) when = timeOf(original);
    else if (draft.time !== null) when = Date.parse(draft.time);
    else when = now - draft.offset * 60000;

    if (Number.isNaN(when)) return sheetError('Pick a date and time.');
    if (when > now + 2 * 60000) return sheetError('That time is in the future.');

    const weight = type === 'weight' ? Number(draft.weight) : '';
    if (type === 'weight' && !(weight > 0 && weight < 300)) return sheetError('Enter a weight in pounds.');

    const minutes = ACTIVITY.includes(type) && draft.duration !== '' ? Number(draft.duration) : '';
    if (minutes !== '' && !(minutes >= 0 && minutes <= 1440)) return sheetError('Enter the length in minutes.');

    const build = (eventType) => ({
      id: original ? original.id : newId(),
      created_at: original?.created_at || localIso(now),
      timestamp_iso: localIso(when),
      type: eventType,
      detail: eventType === 'wake' || eventType === 'weight' ? '' : String(draft.detail).trim(),
      duration_min: minutes,
      weight_lb: weight,
      who: draft.who || '',
      notes: draft.notes.trim(),
      deleted: false,
    });

    const changes = kind === 'potty' ? POTTY.map(build) : [build(type)];
    $('sheet').close();
    saveEvents(changes);

    const label = kind === 'potty' ? 'pee + poop' : typeInfo(type).label.toLowerCase();
    toast(original ? 'Saved' : `Logged ${label}`, 'Undo', () => saveEvents(
      original ? [original] : changes.map((e) => ({ ...e, deleted: true }))));
  }

  function deleteFromSheet() {
    const { original } = draft;
    $('sheet').close();
    saveEvents([{ ...original, deleted: true }]);
    toast('Deleted', 'Undo', () => saveEvents([original]));
  }

  // ---------- toast ----------

  let toastTimer = null;

  function toast(text, actionLabel, action, ms = 6000) {
    const button = $('toast-action');
    $('toast-text').textContent = text;
    button.hidden = !actionLabel;
    button.textContent = actionLabel || '';
    button.onclick = () => {
      $('toast').hidden = true;
      action();
    };
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, ms);
  }

  // ---------- export ----------

  function localCsv() {
    const cell = (value) => (/[",\r\n]/.test(String(value)) ? `"${String(value).replace(/"/g, '""')}"` : String(value));
    const rows = visibleEvents().reverse().map((event) => {
      const full = {
        ...event,
        date: dateStamp(timeOf(event)),
        time: inputTime(timeOf(event)).slice(11),
        deleted: 'FALSE',
      };
      return COLUMNS.map((column) => cell(full[column] ?? '')).join(',');
    });
    return [COLUMNS.join(','), ...rows].join('\r\n');
  }

  async function exportCsv() {
    const button = $('export');
    button.disabled = true;
    try {
      const csv = isLocal() ? localCsv() : (await api('csv', {})).csv;
      const file = new File([csv], `goose-metrics-${dateStamp(Date.now())}.csv`, { type: 'text/csv' });
      // iOS only opens the share sheet straight from a tap, hence the second button.
      if (navigator.canShare?.({ files: [file] })) {
        toast('CSV ready', 'Save or share', () => navigator.share({ files: [file] }).catch(() => {}), 20000);
      } else {
        toast('CSV ready', 'Download', () => {
          const link = h('a', { href: URL.createObjectURL(file), download: file.name });
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        }, 20000);
      }
    } catch (error) {
      toast(`Export failed. ${describeError(error).text}.`);
    } finally {
      button.disabled = false;
    }
  }

  // ---------- setup ----------

  let setupPerson = null;

  function showSetup() {
    $('home').hidden = true;
    $('setup').hidden = false;
    setupPerson = settings?.person || null;
    $('setup-people').replaceChildren(...choices(CONFIG.people.map((p) => [p, `I'm ${p}`]), setupPerson,
      (v) => { setupPerson = v; }).el.childNodes);
    $('setup-url').value = settings?.url || '';
    $('setup-key').value = settings?.key || '';
    $('setup-error').hidden = true;
    $('setup-cancel').hidden = !settings;
    $('setup-local').textContent = settings?.url
      ? 'Disconnect (keep data on this phone)'
      : 'Try it on this phone only';

    const onPhone = isLocal() ? visibleEvents().length : 0;
    $('setup-upload-row').hidden = onPhone === 0;
    $('setup-upload-text').textContent = `Also send the ${onPhone} ${onPhone === 1 ? 'entry' : 'entries'} already on this phone`;
  }

  function showHome() {
    $('setup').hidden = true;
    $('home').hidden = false;
    render();
  }

  function setupError(message) {
    $('setup-error').textContent = message;
    $('setup-error').hidden = false;
  }

  function validEndpoint(url) {
    try {
      const parsed = new URL(url);
      if (parsed.origin === location.origin) return true; // local testing
      return parsed.origin === 'https://script.google.com' && parsed.pathname.endsWith('/exec');
    } catch {
      return false;
    }
  }

  async function connect(submitEvent) {
    submitEvent.preventDefault();
    $('setup-error').hidden = true;
    const conn = { person: setupPerson, url: $('setup-url').value.trim(), key: $('setup-key').value.trim() };
    if (!conn.person) return setupError('Pick whose phone this is.');
    if (!validEndpoint(conn.url)) {
      return setupError('The URL should start with https://script.google.com/ and end in /exec.');
    }
    if (!conn.key) return setupError('Enter the secret key.');

    const button = $('setup-save');
    button.disabled = true;
    button.textContent = 'Connecting…';
    try {
      await api('list', { days: 1 }, conn);
    } catch (error) {
      const { kind, text } = describeError(error);
      return setupError(kind === 'network'
        ? "Can't reach the Sheet. Check your signal, the URL, and that web app access is set to Anyone."
        : `${text}.`);
    } finally {
      button.disabled = false;
      button.textContent = 'Connect to the Sheet';
    }

    if (isLocal()) {
      // Saving is by id, so sending the same entry twice is harmless.
      if ($('setup-upload').checked) {
        queue = visibleEvents().map((event) => ({ stamp: newId(), event }));
      }
      cache = [];
    } else if (conn.url !== settings.url) {
      cache = [];
    }
    settings = conn;
    syncError = null;
    lastSync = 0;
    store.set('settings', settings);
    persist();
    showHome();
    sync();
  }

  function useLocal() {
    if (!setupPerson) return setupError('Pick whose phone this is.');
    cache = visibleEvents();
    queue = [];
    settings = { person: setupPerson, url: '', key: '' };
    syncError = null;
    store.set('settings', settings);
    persist();
    showHome();
  }

  // ---------- start ----------

  function refresh() {
    if (document.visibilityState !== 'visible') return;
    render();
    sync();
  }

  $('title').textContent = CONFIG.pupName;
  $('open-settings').addEventListener('click', showSetup);
  $('sync-status').addEventListener('click', () => {
    if (isLocal() || syncError?.kind === 'auth') showSetup();
    else sync();
  });
  $('setup-form').addEventListener('submit', connect);
  $('setup-local').addEventListener('click', useLocal);
  $('setup-cancel').addEventListener('click', showHome);
  $('sheet-form').addEventListener('submit', submitSheet);
  $('sheet-delete').addEventListener('click', deleteFromSheet);
  $('sheet-close').addEventListener('click', () => $('sheet').close());
  $('sheet').addEventListener('click', (e) => { if (e.target === $('sheet')) $('sheet').close(); });
  $('export').addEventListener('click', exportCsv);

  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('focus', refresh);
  window.addEventListener('online', refresh);
  setInterval(() => { if (document.visibilityState === 'visible') sync(); }, POLL_MS);
  setInterval(render, TICK_MS);

  if (settings) {
    showHome();
    sync();
  } else {
    showSetup();
  }

  // Only affects how fast the app opens; everything works without it.
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
