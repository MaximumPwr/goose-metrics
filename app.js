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

  // ---------- the sitter's link ----------

  // sitter.html#s=<deployment>&g=<key> is the sitter's own page. Browsers never send
  // the part after # to the server, so GitHub can't see it. It's a separate page, with
  // no app manifest, because the manifest makes a home-screen shortcut open the app's
  // setup screen instead of the page it was saved from.
  const isGuest = document.body.dataset.page === 'sitter';
  const link = new URLSearchParams(location.hash.slice(1));
  // Links sent before the sitter had a separate page point here.
  if (!isGuest && link.has('g')) {
    location.replace(`sitter.html${location.hash}`);
    return;
  }
  const EXEC_URL = /^https:\/\/script\.google\.com\/macros\/s\/([\w-]+)\/exec$/;

  // The key goes last: some apps drop a trailing "-" from a link, and a key never ends in one.
  function guestLink(url, key) {
    const match = EXEC_URL.exec(url);
    return `${new URL('sitter.html', location.href)}#s=${match ? match[1] : encodeURIComponent(url)}&g=${key}`;
  }

  // The link in the address bar or, if a shortcut lost it, the one used here last time.
  function linkSettings() {
    if (!link.get('g')) {
      const saved = store.get('link', '');
      if (!saved) return null;
      new URLSearchParams(saved).forEach((value, name) => link.set(name, value));
      history.replaceState(null, '', `#${saved}`); // so a bookmark or shortcut made now is complete
    }
    const s = link.get('s') || '';
    return { person: 'Guest', url: /^https?:/.test(s) ? s : `https://script.google.com/macros/s/${s}/exec`, key: link.get('g') };
  }

  // ---------- storage ----------

  // The sitter's page keeps its own data, so opening the link on a phone that
  // already has the app can't touch that phone's setup.
  const PREFIX = isGuest ? 'goose-guest.' : 'goose.';

  const store = {
    get(name, fallback) {
      try {
        const raw = localStorage.getItem(PREFIX + name);
        return raw === null ? fallback : JSON.parse(raw);
      } catch {
        return fallback;
      }
    },
    set(name, value) {
      localStorage.setItem(PREFIX + name, JSON.stringify(value));
    },
  };

  let settings = isGuest ? linkSettings() : store.get('settings', null); // { person, url, key }
  let cache = store.get('cache', []);         // what the Sheet last told us (or everything, in local mode)
  let queue = store.get('queue', []);         // [{ stamp, event }] not yet confirmed by the Sheet
  let lastSync = store.get('lastSync', 0);
  let syncError = null;                       // { kind, text }
  let guest = store.get('guest', null);       // { name, notes }, plus { key } on Max's and Kara's phones

  const isLocal = () => !settings || !settings.url;

  function persist() {
    store.set('cache', cache);
    store.set('queue', queue);
    store.set('lastSync', lastSync);
    store.set('guest', guest);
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
  function everything() {
    return upsert(cache, queue.map((q) => q.event))
      .filter((e) => !e.deleted && !Number.isNaN(timeOf(e)))
      .sort((a, b) => timeOf(b) - timeOf(a));
  }

  // The log itself. Stays are saved as events too, but nothing happened to Goose
  // at that moment, so they're kept apart: see stays().
  const visibleEvents = () => everything().filter((e) => e.type !== 'away');

  // ---------- stays away ----------

  // A stay is one "away" event: when it starts, how long it is (duration_min) and
  // who he's with (detail). Oldest first.
  const stays = () => everything().filter((e) => e.type === 'away').reverse().map((event) => ({
    event,
    name: String(event.detail || '') || 'a sitter',
    start: timeOf(event),
    end: timeOf(event) + (Number(event.duration_min) || 0) * MIN_MS,
  }));

  const stayAt = (away, at) => away.find((s) => at >= s.start && at < s.end) || null;
  const touchesStay = (away, from, to) => away.some((s) => from < s.end && to > s.start);
  // The one happening now or, failing that, the next one planned.
  const nextStay = (now) => stays().find((s) => s.end > now) || null;
  // Warnings count from when he got back: nobody was logging for you before that.
  const homeSince = (away, now) => Math.max(0, ...away.map((s) => s.end).filter((end) => end <= now));
  const owners = CONFIG.people.join(' or ');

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
        ? { kind: 'auth', text: isGuest ? 'This link has been turned off' : 'Wrong key' }
        : { kind: 'server', text: `Sheet error: ${error.message}` };
    }
    return { kind: 'network', text: isGuest ? 'No connection' : "Can't reach the Sheet" };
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
      if (isGuest) {
        guest = result.guest;
        settings.person = guest.name;
      }
      lastSync = Date.now();
      syncError = null;
      persist();
    } catch (error) {
      if (conn !== settings) return;
      syncError = describeError(error);
      if (isGuest && syncError.kind === 'auth') {
        // Turned off: don't leave the log and care notes behind on their phone.
        cache = [];
        guest = null;
        persist();
      }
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
  // "today, 5:00 PM", "Tue, 5:00 PM", or with the date once it's a week or more off.
  const dayAndClock = (ms) => `${isSameDay(ms, Date.now()) ? 'today'
    : new Date(ms).toLocaleDateString([], Math.abs(ms - Date.now()) < 6 * DAY_MS
      ? { weekday: 'short' } : { weekday: 'short', month: 'short', day: 'numeric' })}, ${clock(ms)}`;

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

  // Each of these takes the moment to judge him at (default: now), so a past day
  // can be measured against the age he was then.
  function ageDays(at = Date.now()) {
    const day = new Date(at);
    day.setHours(0, 0, 0, 0);
    // Rounded, so a daylight saving change can't lose a day.
    return Math.round((day - new Date(`${CONFIG.birthday}T00:00`)) / DAY_MS);
  }

  const ageWeeks = (at) => Math.floor(ageDays(at) / 7);
  const ageMonths = (at) => ageDays(at) / (365.25 / 12);
  const rowAt = (rows, at) => rows.find((row) => row.untilWeeks === null || ageWeeks(at) < row.untilWeeks);
  const guide = (at) => rowAt(CONFIG.ageGuide, at);
  const stage = (at) => rowAt(CONFIG.stages, at);
  // One walk, in minutes: a few minutes per month of age, up to a ceiling.
  const exerciseMin = (at) => Math.min(CONFIG.exerciseMaxMin, Math.floor(ageMonths(at) * CONFIG.exerciseMinPerMonthOfAge));
  // Roughly how long a puppy can hold it: his age in months plus one, to the nearest half hour, up to a ceiling.
  const holdHours = (at) => Math.min(CONFIG.holdMaxHours, Math.round((ageMonths(at) + 1) * 2) / 2);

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
  // A stay starting or ending closes an open nap, or a forgotten "woke up" would run
  // for days. Overnight it's only a time on the calendar (often midnight), so he sleeps
  // on until the next entry, or until night.wakeBy if there isn't one. Sleeps closed
  // this way have an end but no endEvent: nobody knows when he really woke.
  function sleepSessions(list, away = stays()) {
    // At the same minute, "asleep" goes last: "pee, then crate" isn't a wake-up.
    const ordered = list.slice().sort((a, b) =>
      timeOf(a) - timeOf(b) || (a.type === 'sleep_start') - (b.type === 'sleep_start'));
    const sessions = [];
    let open = null;
    const handovers = away.flatMap((s) => [s.start, s.end]);
    // When to stop waiting for a wake-up, and the end to assume then.
    const limitOf = (start, nightEnd) => {
      const handover = Math.min(...handovers.filter((at) => at > start)); // Infinity if there's none
      if (nightEnd === null) return { giveUpAt: handover, assumedEnd: handover };
      const wakeBy = new Date(nightEnd).setHours(CONFIG.night.wakeBy);
      return { giveUpAt: handover < wakeBy ? wakeBy : handover, assumedEnd: Math.max(handover, nightEnd) };
    };
    const giveUpIfPast = (at) => {
      if (!open || at < open.giveUpAt) return;
      open.end = open.assumedEnd;
      open = null;
    };

    for (const event of ordered) {
      const at = timeOf(event);
      giveUpIfPast(at);
      if (event.type === 'sleep_start') {
        if (open) continue;
        const overnight = isNightHour(at);
        const nightEnd = overnight ? nightEndAfter(at) : null;
        open = {
          start: at,
          end: null,
          startEvent: event,
          endEvent: null,
          overnight,
          nightEnd,
          nightBreaks: [], // times he went out and came back to bed
          ...limitOf(at, nightEnd),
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
    giveUpIfPast(Date.now());
    return sessions;
  }

  const wakeUnknown = (session) => session.end !== null && !session.endEvent;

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

  // ---------- house training ----------

  // The run since the last pee or poop inside, and the longest run between two of them.
  // `list` is newest first, and holds every accident ever logged.
  function accidentStreak(list, now) {
    const times = list.filter(isAccident).map(timeOf);
    // Nothing inside yet: count from the first entry. Weigh-ins can be from before he came home.
    const logged = list.filter((e) => e.type !== 'weight').map(timeOf);
    const since = times.length ? times[0] : logged.length ? Math.min(...logged) : null;
    return {
      run: since === null ? null : Math.max(0, now - since),
      best: Math.max(0, ...gapsBetween(times.slice().reverse())),
    };
  }

  // Whose watch the accidents happened on. `list` is newest first and holds every
  // accident ever. days: calendar days since that person's last one, null if none.
  function watchScore(list, now) {
    const key = (name) => String(name || '').trim().toLowerCase();
    const accidents = list.filter(isAccident);
    const people = CONFIG.people.map((name) => {
      const theirs = accidents.filter((e) => key(e.who) === key(name));
      const days = theirs.length
        ? Math.max(0, Math.round((startOfDay(now) - startOfDay(timeOf(theirs[0]))) / DAY_MS)) : null;
      return { name, count: theirs.length, days };
    });
    // The longest clean run wins, and never having had one beats any run. A tie wins nothing.
    const run = (person) => person.days ?? Infinity;
    const best = Math.max(...people.map(run));
    const leaders = people.filter((p) => run(p) === best);
    // Sitters are listed under their own name, but aren't in the running.
    const known = CONFIG.people.map(key);
    const others = new Map();
    for (const event of accidents) {
      const name = key(event.who);
      if (!name || known.includes(name)) continue;
      others.set(name, { name: others.get(name)?.name || String(event.who).trim(), count: (others.get(name)?.count || 0) + 1 });
    }
    return {
      total: accidents.length,
      unassigned: accidents.filter((e) => !key(e.who)).length,
      others: [...others.values()],
      people,
      winner: leaders.length === 1 ? leaders[0].name : null,
    };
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

  // Pee and meal warnings come from his age row; the rest from CONFIG.thresholds.
  const limitFor = (key) => guide()[key] || CONFIG.thresholds[key];

  const joined = (parts) => parts.filter(Boolean).flatMap((part, i) => (i ? [' · ', part] : [part]));

  // What a screen reader hears after a card's contents.
  const CARD_ACTIONS = {
    pee: 'log a pee',
    poop: 'log a poop',
    accident: 'log an accident',
    meal: 'log a meal',
    activity: 'log a walk, play or training',
    sleep: 'log sleep',
  };

  // A status card, and the button that logs its kind of event. The click handler
  // may only use `kind`: mount() keeps the old nodes (and handlers) when the markup
  // is unchanged, so anything else could be stale. openNew() decides the rest at tap time.
  // Only <span>s inside, because a button can't hold <div>s.
  function card({ kind, label, value, status = '', flag = '', sub = [], wide = false, extra = [] }) {
    return h('button', {
      type: 'button',
      class: `card ${status} ${wide ? 'wide' : ''}`,
      'data-kind': kind,
      onclick: () => openNew(kind),
    },
    h('span', { class: 'card-label' },
      h('span', null, label),
      h('span', { class: 'card-end' },
        status && h('span', { class: 'card-flag' }, flag || (status === 'red' ? 'Overdue' : 'Soon')),
        h('span', { class: 'card-add', 'aria-hidden': 'true' }, '＋'))),
    h('span', { class: 'card-value' }, ...[value].flat()),
    h('span', { class: 'card-sub' }, joined(sub)),
    extra,
    h('span', { class: 'sr-only' }, `Tap to ${CARD_ACTIONS[kind]}`));
  }

  const nothingYet = (kind, label, wide) => card({ kind, label, value: '—', sub: ['Nothing logged yet'], wide });

  // Sleep in the last 24h against what's usual at his age, plus the recent average.
  function sleepBattery(list, sessions, away) {
    const now = Date.now();
    const [low, high] = guide().sleepHours;
    const slept = sleptBetween(sessions, now - DAY_MS, now);

    // Only whole days the log actually covers. Old weigh-ins don't count as logging.
    const oldest = Math.min(...list.filter((e) => e.type !== 'weight').map(timeOf));
    const logged = Math.max(0, Math.min(7, Math.floor((now - oldest) / DAY_MS)));
    // Leave out days he was away: a sitter may not have logged every nap.
    const home = Array.from({ length: logged }, (_, i) => now - i * DAY_MS)
      .filter((end) => !touchesStay(away, end - DAY_MS, end));
    const days = home.length;
    const average = days > 0 && mean(home.map((end) => sleptBetween(sessions, end - DAY_MS, end)));

    // No warning colour until there's a full day to judge.
    const short = low * HOUR_MS - slept;
    const tone = days < 1 || touchesStay(away, now - DAY_MS, now) ? '' : short <= 0 ? 'good' : short <= 2 * HOUR_MS ? 'amber' : 'red';

    const fill = h('span', { class: `battery-fill ${tone}` });
    // Set through the DOM: the page's security policy blocks style="" attributes.
    fill.style.width = `${Math.min(100, (slept / (high * HOUR_MS)) * 100).toFixed(1)}%`;

    return [
      h('span', { class: 'battery', 'aria-hidden': 'true' }, fill),
      h('span', { class: 'battery-text' },
        h('strong', null, `${duration(slept)} of ${low}–${high}h`), ' in the last 24h'),
      h('span', { class: 'card-sub' },
        `${days > 0 ? `${days}-day avg ${duration(average)}` : logged > 0 ? 'Average paused while away' : 'Less than a day logged'} · guide at ${ageWeeks()} wks`),
    ];
  }

  // Progress toward house-trained, with a tick at each week.
  function houseTraining(run, best) {
    const goal = CONFIG.houseTrainedDays;
    const done = run >= goal * DAY_MS;

    const fill = h('span', { class: `battery-fill ${done ? 'good' : ''}` });
    fill.style.width = `${Math.min(100, (run / (goal * DAY_MS)) * 100).toFixed(1)}%`;
    const ticks = [];
    for (let day = 7; day < goal; day += 7) {
      const tick = h('span', { class: 'battery-tick' });
      tick.style.left = `${((day / goal) * 100).toFixed(1)}%`;
      ticks.push(tick);
    }

    return [
      h('span', { class: 'battery', 'aria-hidden': 'true' }, fill, ticks),
      h('span', { class: 'battery-text' }, done
        ? h('strong', null, `${goal / 7} weeks accident-free: house-trained 🎉`)
        : [h('strong', null, `Day ${Math.floor(run / DAY_MS) + 1} of ${goal}`), ' toward house-trained']),
      best > run && h('span', { class: 'card-sub' },
        `Best streak ${best >= DAY_MS ? `${Math.floor(best / DAY_MS)}d` : duration(best)}`),
    ];
  }

  function renderCards(list, sessions) {
    const now = Date.now();
    const latest = (types) => list.find((e) => types.includes(e.type));
    const away = stays();
    const back = homeSince(away, now);
    // No warnings while someone else has him: there's nothing you can do about them.
    const warn = (limit, at) => (stayAt(away, now) ? '' : levelFor(limit, now - Math.max(at, back)));

    const potty = (type, label) => {
      const last = latest([type]);
      if (!last) return nothingYet(type, label);
      const since = now - timeOf(last);
      const where = isAccident(last)
        ? h('span', { class: 'accident' }, '⚠ Inside')
        : capitalize(detailOf(last));
      return card({
        kind: type,
        label,
        value: bigAgo(since),
        status: warn(limitFor(type), timeOf(last)),
        sub: [where, clockOrDate(timeOf(last)), last.who],
      });
    };

    // Counts up from the last pee or poop inside. No warning colours: a big number is good news.
    const accidentFree = () => {
      const last = list.find(isAccident);
      const { run, best } = accidentStreak(list, now);
      return card({
        kind: 'accident',
        label: '🏠 Accident-free',
        value: last ? duration(run) : 'No accidents yet 🎉',
        sub: last
          ? [
            h('span', { class: 'accident' }, `⚠ ${typeInfo(last.type).label} inside`),
            clockOrDate(timeOf(last)),
            last.who,
          ]
          : ['Nothing logged inside'],
        extra: run !== null && houseTraining(run, best),
        wide: true,
      });
    };

    const meal = () => {
      const label = '🍖 Last meal';
      const last = latest(['meal']);
      if (!last) return nothingYet('meal', label);
      const since = now - timeOf(last);
      const today = list.filter((e) => e.type === 'meal' && isSameDay(timeOf(e), now)).length;
      const { mealsPerDay } = guide();
      return card({
        kind: 'meal',
        label,
        value: bigAgo(since),
        status: today >= mealsPerDay ? '' : warn(limitFor('meal'), timeOf(last)),
        sub: [`${today} of ${mealsPerDay} today`, detailOf(last), last.who],
      });
    };

    // Today's total against a guide. No warning colours: more isn't better for a young puppy.
    const activity = () => {
      const today = list.filter((e) => ACTIVITY.includes(e.type) && isSameDay(timeOf(e), now));
      const minutes = today.reduce((sum, e) => sum + (Number(e.duration_min) || 0), 0);
      const met = list.filter((e) => e.type === 'social' && isSameDay(timeOf(e), now)).length;
      return card({
        kind: 'activity',
        label: '🦮 Walk / play',
        value: [`${minutes} min`, h('small', null, ' today')],
        sub: [
          `${today.length} ${today.length === 1 ? 'session' : 'sessions'}`,
          `walks ~${exerciseMin()} min each, up to ${CONFIG.walksPerDay} a day`,
        ],
        extra: met > 0 && h('span', { class: 'card-sub' }, `🐾 ${met} new today`),
      });
    };

    const sleep = () => {
      const last = sessions[sessions.length - 1];
      if (!last) return nothingYet('sleep', '😴 Sleep', true);
      const napping = last.end === null;
      const changed = napping ? last.start : last.end;
      const since = now - changed;
      const unknown = wakeUnknown(last);
      const status = napping ? '' : warn(guide().awake, changed);
      return card({
        kind: 'sleep',
        label: napping ? '😴 Sleep' : '☀️ Sleep',
        value: unknown ? 'Awake' : `${napping ? 'Napping' : 'Awake'} ${duration(since)}`,
        status,
        flag: status === 'red' ? 'Overtired' : 'Nap soon',
        sub: unknown ? ["Last wake-up wasn't logged"] : [
          `since ${clockOrDate(changed)}`,
          napping && capitalize(detailOf(last.startEvent)),
          (napping ? last.startEvent : last.endEvent).who,
        ],
        extra: sleepBattery(list, sessions, away),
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
    const missing = night && night.end !== null
      && !touchesStay(stays(), night.start, now)
      && isSameDay(night.end, now) && new Date(now).getHours() < 12
      && night.end - night.start > holdHours() * HOUR_MS
      && !night.nightBreaks.length
      && store.get('noNightBreaks', null) !== night.startEvent.id;
    if (!missing) return mount($('nudge'));

    const id = night.startEvent.id;
    const middle = Math.max(night.start + MIN_MS,
      Math.min((night.start + night.end) / 2, night.nightEnd - 30 * MIN_MS));
    const where = detailOf(night.startEvent) === 'crate' ? 'in the crate' : 'asleep';

    mount($('nudge'), h('div', { class: 'nudge' },
      h('strong', null, 'No night potty breaks logged'),
      h('p', null, `${duration(night.end - night.start)} ${where}, he can usually hold ~${holdHours()}h`),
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

  // ---------- ＋ menu ----------

  // Built each time it opens, so Sleep / Woke up always matches how he is right now.
  function openAddMenu() {
    const napping = isNapping(sleepSessions(visibleEvents()));
    const button = (kind, emoji, label, extra) => h('button', {
      type: 'button',
      class: extra,
      'data-kind': kind,
      onclick: () => {
        // Close first: two modal dialogs must never be open at once.
        $('add-menu').close();
        openNew(kind);
      },
    }, h('span', { class: 'emoji', 'aria-hidden': 'true' }, emoji), h('span', null, label));

    const buttons = Object.keys(CONFIG.types)
      .filter((type) => type !== 'wake')
      .map((type) => {
        if (type !== 'sleep_start') return button(type, typeInfo(type).emoji, typeInfo(type).label);
        return napping
          ? button('sleep', typeInfo('wake').emoji, 'Woke up')
          : button('sleep', typeInfo('sleep_start').emoji, 'Sleep');
      });

    $('add-grid').replaceChildren(
      button('potty', '💧💩', 'Potty: pee + poop outside', 'combo'),
      ...buttons,
      button('accident', '⚠️', 'Accident'));
    if (!$('add-menu').open) $('add-menu').showModal();
    $('add-menu').scrollTop = 0;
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

  // ---------- history ----------

  const HISTORY_FILTERS = {
    all: null,
    potty: POTTY,
    sleep: ['sleep_start', 'wake'],
    food: ['meal'],
    activity: [...ACTIVITY, 'social'],
  };
  const HISTORY_CHIPS = [['all', 'All'], ['potty', 'Potty'], ['sleep', 'Sleep'], ['food', 'Food'], ['activity', 'Activity']];
  const DAYS_PER_PAGE = 7;

  let historyFilter = 'all';
  let historyShown = DAYS_PER_PAGE; // days on screen; not to be confused with CONFIG.historyDays

  const startOfDay = (ms) => {
    const d = new Date(ms);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };

  // Calendar arithmetic, so a daylight saving change can't land on the wrong day.
  const addDays = (ms, days) => {
    const d = new Date(ms);
    d.setDate(d.getDate() + days);
    return d.getTime();
  };

  const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  // " · 🧳 with Linda" on days he was away.
  function awayNote(away, dayStart) {
    const stay = away.find((s) => touchesStay([s], dayStart, addDays(dayStart, 1)));
    return stay ? ` · 🧳 with ${stay.name}` : '';
  }

  function dayHeading(dayStart, now) {
    const today = startOfDay(now);
    if (dayStart === today) return 'Today';
    if (dayStart === addDays(today, -1)) return 'Yesterday';
    return new Date(dayStart).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  }

  // "6 pees · 2 poops · 1 inside · 3 meals · 14h 20m sleep · 35 min active", always for the whole day.
  function daySummary(events, sessions, dayStart, now) {
    const of = (type) => events.filter((e) => e.type === type).length;
    const pees = of('pee');
    const poops = of('poop');
    const inside = events.filter(isAccident).length;
    const meals = of('meal');
    const isToday = dayStart === startOfDay(now);
    const slept = sleptBetween(sessions, dayStart, isToday ? now : addDays(dayStart, 1));
    const active = events.filter((e) => ACTIVITY.includes(e.type))
      .reduce((sum, e) => sum + (Number(e.duration_min) || 0), 0);
    return [
      pees > 0 && count(pees, 'pee'),
      poops > 0 && count(poops, 'poop'),
      // "0 inside" is good news worth seeing.
      (inside > 0 || pees + poops > 0) && `${inside} inside`,
      meals > 0 && count(meals, 'meal'),
      slept >= MIN_MS && `${duration(slept)} sleep${isToday ? ' so far' : ''}`,
      active > 0 && `${active} min active`,
    ].filter(Boolean).join(' · ');
  }

  function renderHistory(list, sessions) {
    const now = Date.now();
    const windowStart = addDays(startOfDay(now), -(CONFIG.historyDays - 1));
    // The Sheet also sends every weigh-in and accident ever, so cut to our own window.
    const inWindow = list.filter((e) => timeOf(e) >= windowStart);

    mount($('history-filter'), choices(HISTORY_CHIPS, historyFilter, (value) => {
      historyFilter = value;
      historyShown = DAYS_PER_PAGE;
      render();
    }, { className: 'chips' }).el);

    const sessionById = new Map(sessions.map((s) => [s.startEvent.id, s]));
    const row = (event) => h('li', null,
      h('button', { type: 'button', class: 'feed-item', 'data-id': event.id, onclick: () => openEdit(event.id) },
        h('span', { class: 'feed-time' }, clock(timeOf(event))),
        h('span', { 'aria-hidden': 'true' }, typeInfo(event.type).emoji),
        h('span', { class: 'feed-main' },
          eventSummary(event, sessionById.get(event.id)),
          event.notes && h('span', { class: 'feed-note' }, String(event.notes))),
        h('span', { class: 'feed-who' }, event.who)));

    if (!inWindow.length) {
      return mount($('feed'), h('p', { class: 'empty panel' }, `Nothing logged in the last ${CONFIG.historyDays} days.`));
    }

    // Newest first, so days come out newest first too.
    const days = new Map();
    for (const event of inWindow) {
      const key = startOfDay(timeOf(event));
      if (!days.has(key)) days.set(key, []);
      days.get(key).push(event);
    }

    const types = HISTORY_FILTERS[historyFilter];
    const matching = [...days].map(([dayStart, events]) => ({
      dayStart,
      events,
      shown: types ? events.filter((e) => types.includes(e.type)) : events,
    })).filter((day) => day.shown.length);

    if (!matching.length) {
      return mount($('feed'), h('p', { class: 'empty panel' }, `Nothing like that in the last ${CONFIG.historyDays} days.`));
    }

    const page = matching.slice(0, historyShown);
    const away = stays();
    mount($('feed'),
      page.map((day) => h('section', { class: 'day' },
        h('h3', { class: 'day-heading' }, dayHeading(day.dayStart, now) + awayNote(away, day.dayStart)),
        h('p', { class: 'day-summary' }, daySummary(day.events, sessions, day.dayStart, now)),
        h('ul', { class: 'feed-list' }, day.shown.map(row)))),
      matching.length > page.length && h('button', {
        type: 'button',
        class: 'link-btn more-days',
        onclick: () => {
          historyShown += DAYS_PER_PAGE;
          render();
        },
      }, 'Show earlier days'));
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';

  // points: weigh-ins, oldest first.
  function sparkline(points, { tall = false } = {}) {
    const NS = SVG_NS;
    const xs = points.map((p) => timeOf(p));
    const ys = points.map((p) => Number(p.weight_lb));
    const scale = (value, values, size) => {
      const min = Math.min(...values);
      const range = Math.max(...values) - min;
      return range ? 2 + ((value - min) / range) * (size - 4) : size / 2;
    };
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', tall ? 'sparkline tall' : 'sparkline');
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

  // ---------- trends ----------
  // Every number here is worked out from the log each time it's drawn and never
  // saved, like sleepSessions(): edit or undo an entry and the trends follow.

  const TREND_DAYS = 28;      // charts show four whole weeks
  const RECENT_DAYS = 7;      // "recent" = the last 7 complete days, so a half-logged today can't drag averages down
  const MIN_LOGGED_DAYS = 3;  // fewer than this and a block says what it needs instead of showing numbers
  const MIN_DAY_EVENTS = 5;   // a day with this many entries (weigh-ins aside) counts as logged
  const MIN_SAMPLES = 3;      // a median or percentage needs at least this many examples
  const MAX_GAP_MS = 6 * HOUR_MS; // a longer gap between two events is missed logging, not a pattern

  const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

  // The middle value, not the average: one forgotten "woke up" makes a 9 hour nap
  // and would drag a mean far off.
  function median(values) {
    if (!values.length) return null;
    const sorted = values.slice().sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  // Clock times as minutes since noon, so 23:30 and 00:30 sit an hour apart
  // (690 and 750) instead of 23 hours apart, and average to midnight.
  const sinceNoon = (ms) => {
    const d = new Date(ms);
    return (d.getHours() * 60 + d.getMinutes() + 720) % 1440;
  };

  const clockOfNoonMinutes = (minutes) => {
    const total = (Math.round(minutes) + 720) % 1440;
    return clock(new Date(2000, 0, 1, Math.floor(total / 60), total % 60).getTime());
  };

  const hourLabel = (hour) => `${hour % 12 || 12}${hour < 12 ? 'a' : 'p'}`;
  const tidy = (n) => String(Number(n.toFixed(1)));
  const percent = (part, whole) => `${Math.round((part / whole) * 100)}%`;
  const andList = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
  const shortDuration = (ms) => duration(ms).replace(/ 0m$/, '');

  // Everything a block needs, worked out once per draw.
  function trendContext(list, sessions, now) {
    const today = startOfDay(now);
    // The last 28 complete days, oldest first (the last one is yesterday).
    const days = Array.from({ length: TREND_DAYS }, (_, i) => startOfDay(addDays(today, i - TREND_DAYS)));
    // Weigh-ins aside, oldest first. The Sheet also sends every accident ever, so cut to our own window.
    const allEvents = list.filter((e) => e.type !== 'weight' && timeOf(e) >= days[0] && timeOf(e) <= now).reverse();
    // A sitter logs less, and a strange house isn't his routine, so averages and tips
    // use only his time at home. Accidents and the timeline use everything.
    const away = stays();
    const events = allEvents.filter((e) => !stayAt(away, timeOf(e)));
    const homeSessions = sessions.filter((s) => !wakeUnknown(s) && !touchesStay(away, s.start, s.end ?? now));
    const byDay = new Map();
    for (const event of events) {
      const key = startOfDay(timeOf(event));
      if (!byDay.has(key)) byDay.set(key, []);
      byDay.get(key).push(event);
    }
    const awayDays = new Set(days.filter((d) => touchesStay(away, d, addDays(d, 1))));
    const logged = new Set(days.filter((d) => !awayDays.has(d) && (byDay.get(d) || []).length >= MIN_DAY_EVENTS));
    const recent = days.slice(-RECENT_DAYS);
    return {
      list, now, today, days, recent, events, allEvents, byDay, logged, away, awayDays,
      sessions: homeSessions, allSessions: sessions,
      fortnight: days.slice(-14),
      missing: Math.max(0, MIN_LOGGED_DAYS - recent.filter((d) => logged.has(d)).length),
    };
  }

  const inDays = (ms, days) => ms >= days[0] && ms < addDays(days[days.length - 1], 1);
  const loggedIn = (ctx, days) => days.filter((d) => ctx.logged.has(d));
  const eventsOn = (ctx, day) => ctx.byDay.get(day) || [];
  const dayLabel = (day) => shortDate(day);
  const gapsBetween = (times) => times.slice(1).map((t, i) => t - times[i]);

  // How often each detail was logged, ignoring case, most frequent first.
  function tally(events) {
    const counts = new Map();
    for (const event of events) {
      const name = detailOf(event).trim() || 'Other';
      const key = name.toLowerCase();
      counts.set(key, { name: counts.get(key)?.name || name, n: (counts.get(key)?.n || 0) + 1 });
    }
    return [...counts.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  }

  const tallyList = (items) => h('ul', { class: 'skill-list' }, items.map((s) => h('li', null, `${s.name} × ${s.n}`)));

  // Events of one type in the last 7 days, today included.
  const thisWeek = (ctx, type) => ctx.events.filter((e) => e.type === type && timeOf(e) >= addDays(ctx.today, 1 - RECENT_DAYS));

  // The window closing depends only on his age, so it shows before there's anything logged.
  function socialWindow() {
    const left = CONFIG.socialWindowWeeks * 7 - ageDays();
    return left > 0 ? { weeksLeft: Math.max(1, Math.round(left / 7)) } : null;
  }

  function socialStats(ctx) {
    const events = thisWeek(ctx, 'social');
    const done = tally(events);
    const have = new Set(done.map((s) => s.name.toLowerCase()));
    return { total: events.length, done, missing: CONFIG.socialKinds.filter((k) => !have.has(k.toLowerCase())) };
  }

  // --- charts: a few small hand-rolled SVG helpers, no library ---

  function svgEl(tag, attrs, ...children) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attrs || {})) {
      if (value !== undefined && value !== null && value !== false) el.setAttribute(name, value);
    }
    el.append(...children.flat());
    return el;
  }

  // "latest 17h, lowest 14h, highest 19h": what a screen reader hears for a chart.
  function describeValues(values, format) {
    const have = values.filter((v) => v !== null && v !== undefined);
    if (!have.length) return 'no data';
    return `latest ${format(have[have.length - 1])}, lowest ${format(Math.min(...have))}, highest ${format(Math.max(...have))}`;
  }

  // One bar per value (null = nothing logged). band: a shaded [low, high] range, e.g. the sleep guide,
  // or one range per bar when the guide changes along the chart; equal neighbours merge into one block.
  // Labels go underneath as HTML: SVG text would stretch with the chart.
  function bars(values, { labels = [], band = null, tone = '', label, hours = false }) {
    const n = values.length;
    const bands = band && (Array.isArray(band[0]) ? band : values.map(() => band));
    const top = Math.max(1, ...(bands || []).map((b) => b[1]), ...values.filter((v) => v !== null)) * 1.08;
    const svg = svgEl('svg', {
      class: 'chart-svg', viewBox: `0 0 ${n * 10} 100`, preserveAspectRatio: 'none', role: 'img', 'aria-label': label,
    });
    for (let from = 0, to = 0; bands && from < n; from = to) {
      const [low, high] = bands[from];
      to = from + 1;
      while (to < n && bands[to][0] === low && bands[to][1] === high) to += 1;
      svg.append(svgEl('rect', {
        class: 'band', x: from * 10, width: (to - from) * 10,
        y: (100 - (high / top) * 100).toFixed(2), height: (((high - low) / top) * 100).toFixed(2),
      }));
    }
    values.forEach((value, i) => {
      if (value === null || value <= 0) return;
      const height = Math.min(100, (value / top) * 100);
      svg.append(svgEl('rect', {
        class: `bar ${tone}`, x: i * 10 + 1.5, width: 7, y: (100 - height).toFixed(2), height: height.toFixed(2),
      }));
    });
    // Every bar is labelled when there are few; otherwise the first, middle and last.
    // A 24-bar hour chart gets 12a / 6a / 12p / 6p instead.
    const every = !hours && n <= RECENT_DAYS;
    const shown = hours ? [0, 6, 12, 18].map(hourLabel)
      : every ? labels
      : [labels[0], labels[Math.floor((n - 1) / 2)], labels[n - 1]];
    return h('div', { class: 'chart' }, svg,
      h('div', { class: `chart-labels ${every ? 'every' : ''} ${hours ? 'quarters' : ''}`, 'aria-hidden': 'true' },
        shown.map((text) => h('span', null, text))));
  }

  // How often something happens at each hour of the day.
  function hourHistogram(times, { tone = '', what }) {
    const counts = hourCounts(times);
    const peak = counts.indexOf(Math.max(...counts));
    const label = times.length
      ? `${what}. Busiest hour is ${hourLabel(peak)}, with ${count(counts[peak], 'time')} out of ${times.length}.`
      : `${what}. Nothing to show.`;
    return bars(counts, { tone, label, hours: true });
  }

  // Sleep as intervals he was actually asleep for, without the night potty breaks.
  function sleepIntervals(session, now) {
    const end = session.end ?? now;
    const out = [];
    let from = session.start;
    for (const at of session.nightBreaks) {
      if (at > from) out.push([from, Math.min(at, end)]);
      from = Math.max(from, Math.min(at + CONFIG.nightBreakMin * MIN_MS, end));
    }
    if (end > from) out.push([from, end]);
    return out;
  }

  // The last 7 days, one row each (today on top), across 24 hours.
  function timeline(ctx) {
    const W = 340;
    const LABEL = 34;
    const PLOT = 298;
    const ROW = 22;
    const TOP = 16;
    const rows = [ctx.today, ...ctx.days.slice(-(RECENT_DAYS - 1)).reverse()];
    const H = TOP + rows.length * ROW + 2;
    const totals = ctx.allEvents.filter((e) => inDays(timeOf(e), [rows[rows.length - 1], ctx.today]));
    const total = (type) => totals.filter((e) => e.type === type).length;
    const accidents = totals.filter(isAccident).length;

    const svg = svgEl('svg', {
      class: 'timeline', viewBox: `0 0 ${W} ${H}`, role: 'img',
      'aria-label': `Timeline of the last 7 days by time of day, with sleep, pees, poops, meals and accidents. `
        + `In total: ${count(total('pee'), 'pee')}, ${count(total('poop'), 'poop')}, ${count(total('meal'), 'meal')}, ${count(accidents, 'accident')}.`,
    });

    [['12a', 0, 'start'], ['6a', 0.25, 'middle'], ['12p', 0.5, 'middle'], ['6p', 0.75, 'middle'], ['12a', 1, 'end']]
      .forEach(([text, at, anchor]) => {
        svg.append(svgEl('text', { class: 'tl-axis', x: LABEL + at * PLOT, y: 9, 'text-anchor': anchor }, text));
        svg.append(svgEl('line', { class: 'tl-grid', x1: LABEL + at * PLOT, x2: LABEL + at * PLOT, y1: TOP, y2: H - 2 }));
      });

    rows.forEach((dayStart, i) => {
      const dayEnd = addDays(dayStart, 1);
      const y = TOP + i * ROW;
      const mid = y + ROW / 2;
      const x = (ms) => LABEL + ((Math.min(Math.max(ms, dayStart), dayEnd) - dayStart) / (dayEnd - dayStart)) * PLOT;

      svg.append(svgEl('text', { class: 'tl-label', x: 0, y: mid + 3.5 },
        new Date(dayStart).toLocaleDateString([], { weekday: 'short' })));
      svg.append(svgEl('rect', { class: 'tl-track', x: LABEL, y: y + 3, width: PLOT, height: ROW - 6, rx: 3 }));

      // An overnight session shows on both days it touches.
      for (const session of ctx.allSessions) {
        for (const [from, to] of sleepIntervals(session, ctx.now)) {
          if (to <= dayStart || from >= dayEnd) continue;
          svg.append(svgEl('rect', {
            class: 'tl-sleep', x: x(from).toFixed(1), y: y + 3, width: (x(to) - x(from)).toFixed(1), height: ROW - 6,
          }));
        }
      }

      for (const event of ctx.allEvents.filter((e) => startOfDay(timeOf(e)) === dayStart)) {
        const cx = x(timeOf(event)).toFixed(1);
        if (event.type === 'meal') {
          svg.append(svgEl('rect', { class: 'tl-meal', x: Number(cx) - 2, y: mid - 5, width: 4, height: 10, rx: 1 }));
        } else if (isAccident(event)) {
          svg.append(svgEl('circle', { class: 'tl-ring', cx, cy: mid, r: 6 }));
          svg.append(svgEl('circle', { class: 'tl-accident', cx, cy: mid, r: 3 }));
        } else if (event.type === 'pee' || event.type === 'poop') {
          svg.append(svgEl('circle', { class: `tl-${event.type}`, cx, cy: mid, r: 3 }));
        }
      }
    });
    return svg;
  }

  // --- numbers that a block and the suggestions both use ---

  const mondayOf = (ms) => addDays(startOfDay(ms), -((new Date(ms).getDay() + 6) % 7));

  // The longest a night went without him waking to go out.
  const longestStretch = (session) => Math.max(...gapsBetween([session.start, ...session.nightBreaks, session.end]));

  const daytimeNaps = (ctx) => ctx.sessions.filter((s) => !s.overnight && s.end !== null && inDays(s.start, ctx.recent));

  // Awake window: end of one sleep to the start of the next, both in the daytime.
  function awakeWindows(ctx) {
    const windows = [];
    ctx.sessions.forEach((session, i) => {
      const next = ctx.sessions[i + 1];
      if (!next || session.end === null || !inDays(session.end, ctx.recent)) return;
      if (isNightHour(session.end) || isNightHour(next.start)) return;
      const gap = next.start - session.end;
      if (gap > 0 && gap <= MAX_GAP_MS) windows.push(gap);
    });
    return windows;
  }

  const recentNights = (ctx) => ctx.sessions
    .filter((s) => s.overnight && s.end !== null && s.end >= ctx.recent[0] && s.end <= ctx.now);

  // Hours asleep on each of the 28 days, null where the day wasn't logged.
  const sleepPerDay = (ctx) => ctx.days.map((d) => (ctx.logged.has(d)
    ? sleptBetween(ctx.allSessions, d, addDays(d, 1)) / HOUR_MS : null));

  // How long since his last outside pee, at the moment of each accident.
  const sinceOutsidePee = (ctx, accidents) => accidents.map((a) => {
    const before = ctx.list.find((e) => e.type === 'pee' && !isAccident(e) && timeOf(e) < timeOf(a));
    return before ? timeOf(a) - timeOf(before) : null;
  }).filter((gap) => gap !== null && gap <= MAX_GAP_MS);

  const hourCounts = (times) => {
    const counts = Array(24).fill(0);
    times.forEach((ms) => { counts[new Date(ms).getHours()] += 1; });
    return counts;
  };

  // --- the blocks. Each returns the nodes that go inside its panel. ---

  const lead = (text) => h('p', { class: 'trend-lead' }, text);
  const sub = (text) => h('p', { class: 'trend-sub' }, text);
  const chartTitle = (text) => h('p', { class: 'chart-title' }, text);

  // A number against what's typical at his age. low = null means "up to high".
  function baseline(value, [low, high], what, format = tidy) {
    const at = Math.round(value * 10) / 10; // judge what's on screen, so "12" is never "above 12"
    // \u00a0 keeps each arrow on the same line as its word.
    const verdict = low !== null && at < low ? '↓\u00a0below' : at > high ? '↑\u00a0above' : 'in\u00a0range';
    const range = low === null ? `up to ${format(high)}`
      : low === high ? format(low)
      : `${format(low)}–${format(high)}`;
    return h('p', { class: 'trend-baseline' }, `Typical at ${ageWeeks()} wks: ${range} ${what} · ${verdict}`);
  }

  function timelineBlock(ctx) {
    return [
      lead('Sleep, potty trips and meals, day by day.'),
      timeline(ctx),
      h('div', { class: 'legend' },
        h('span', null, h('i', { class: 'swatch sleep' }), 'Sleep'),
        h('span', null, h('i', { class: 'swatch pee' }), 'Pee'),
        h('span', null, h('i', { class: 'swatch poop' }), 'Poop'),
        h('span', null, h('i', { class: 'swatch meal' }), 'Meal'),
        h('span', null, h('i', { class: 'swatch accident' }), 'Accident')),
    ];
  }

  function napsBlock(ctx) {
    const naps = daytimeNaps(ctx);
    if (naps.length < MIN_SAMPLES) return [sub('Not enough naps logged this week to show a pattern.')];

    const loggedDays = loggedIn(ctx, ctx.recent);
    const perDay = mean(loggedDays.map((d) => naps.filter((s) => startOfDay(s.start) === d).length));
    const typical = median(naps.map((s) => s.end - s.start));
    const longest = Math.max(...naps.map((s) => s.end - s.start));

    const awake = awakeWindows(ctx);
    const readyAfter = awake.length >= MIN_SAMPLES ? median(awake) : null;

    const starts = ctx.sessions
      .filter((s) => !s.overnight && inDays(s.start, ctx.fortnight)).map((s) => s.start);
    const { amber, red } = guide().awake;
    return [
      lead(`About ${tidy(perDay)} naps a day, usually ${duration(typical)} long.`),
      baseline(perDay, guide().napsPerDay, 'a day'),
      readyAfter !== null && lead(`Usually ready for a nap after about ${duration(readyAfter)} awake.`),
      readyAfter !== null && baseline(readyAfter, [amber * MIN_MS, red * MIN_MS], 'awake', shortDuration),
      sub(`Longest nap this week: ${duration(longest)}.`),
      chartTitle('When he naps (last 14 days)'),
      hourHistogram(starts, { tone: 'sleep', what: 'Nap start times over the last 14 days' }),
    ];
  }

  function nightsBlock(ctx) {
    const nights = recentNights(ctx);
    if (nights.length < MIN_SAMPLES) return [sub('Not enough nights logged this week to show a pattern.')];

    const bed = median(nights.map((s) => sinceNoon(s.start)));
    const up = median(nights.map((s) => sinceNoon(s.end)));
    const breaks = mean(nights.map((s) => s.nightBreaks.length));

    const last14 = ctx.sessions
      .filter((s) => s.overnight && s.end !== null && s.end >= ctx.fortnight[0] && s.end <= ctx.now).slice(-14);
    const hours = last14.map((s) => longestStretch(s) / HOUR_MS);
    const stretch = median(nights.map(longestStretch));
    const hold = holdHours() * HOUR_MS;
    return [
      lead(`Usually asleep around ${clockOfNoonMinutes(bed)} and up around ${clockOfNoonMinutes(up)}.`),
      lead(`Longest stretch without a break: usually ${duration(stretch)}.`),
      baseline(stretch, [hold - HOUR_MS / 2, hold + HOUR_MS / 2], 'at a stretch', shortDuration),
      sub(`${tidy(breaks)} potty ${breaks === 1 ? 'break' : 'breaks'} a night on average.`),
      baseline(breaks, guide().nightBreaks, 'breaks a night'),
      chartTitle('Longest stretch each night (hours)'),
      bars(hours, {
        tone: 'sleep',
        labels: last14.map((s) => dayLabel(s.end)),
        label: `Longest stretch asleep each night, last ${last14.length} nights: ${describeValues(hours, (v) => duration(v * HOUR_MS))}.`,
      }),
    ];
  }

  function totalSleepBlock(ctx) {
    const [low, high] = guide().sleepHours;
    const perDay = sleepPerDay(ctx);
    const week = perDay.slice(-RECENT_DAYS).filter((v) => v !== null);
    const average = mean(week);
    return [
      lead(`Averaging ${duration(average * HOUR_MS)} a day over the last week.`),
      baseline(average, [low, high], 'hours a day (shaded)'),
      bars(perDay, {
        tone: 'sleep',
        band: ctx.days.map((d) => guide(d).sleepHours), // each day against the guide for the age he was
        labels: ctx.days.map(dayLabel),
        label: `Sleep per day for the last 28 days, shaded with the guide for his age on each day (${low} to ${high} hours today): ${describeValues(perDay, (v) => duration(v * HOUR_MS))}.`,
      }),
    ];
  }

  // First event of one of `types` from `from` to `from + limit`, or null. `events` is oldest first.
  function firstWithin(events, types, from, limit) {
    return events.find((e) => types.includes(e.type) && timeOf(e) >= from && timeOf(e) <= from + limit) || null;
  }

  // For each trigger: did the follow-up happen in time, and how long after?
  function followUps(ctx, triggers, types, limit, endEventCounts = false) {
    const cutoff = ctx.now - limit; // a trigger too recent to have had its chance proves nothing
    const lags = [];
    let total = 0;
    for (const trigger of triggers) {
      if (trigger.at < ctx.fortnight[0] || trigger.at > cutoff) continue;
      total += 1;
      if (endEventCounts && trigger.endEvent && types.includes(trigger.endEvent.type)) {
        lags.push(0); // the wake-up and the pee were one entry
        continue;
      }
      const found = firstWithin(ctx.events, types, trigger.at, limit);
      if (found) lags.push(timeOf(found) - trigger.at);
    }
    return { total, lags };
  }

  // Did he pee soon after waking or playing, and poop after eating?
  function pottyFollowUps(ctx) {
    const wakings = ctx.sessions.filter((s) => s.end !== null).map((s) => ({ at: s.end, endEvent: s.endEvent }));
    const meals = ctx.events.filter((e) => e.type === 'meal').map((e) => ({ at: timeOf(e) }));
    const active = ctx.events.filter((e) => ACTIVITY.includes(e.type)).map((e) => ({ at: timeOf(e) }));
    return {
      afterWaking: followUps(ctx, wakings, ['pee'], 30 * MIN_MS, true),
      afterMeal: followUps(ctx, meals, ['poop'], 90 * MIN_MS),
      afterActive: followUps(ctx, active, ['pee'], 30 * MIN_MS),
    };
  }

  function pottyBlock(ctx) {
    const weeks = [3, 2, 1, 0]; // weeks ago; 0 = the last 7 days
    const weekDays = (w) => ctx.days.slice(TREND_DAYS - RECENT_DAYS * (w + 1), TREND_DAYS - RECENT_DAYS * w);
    // Per logged day, so a week with a gap in the logging isn't unfairly low.
    const perDay = (type, w) => {
      const days = loggedIn(ctx, weekDays(w));
      if (days.length < MIN_LOGGED_DAYS) return null;
      return days.reduce((sum, d) => sum + eventsOn(ctx, d).filter((e) => e.type === type).length, 0) / days.length;
    };
    const pees = weeks.map((w) => perDay('pee', w));
    const poops = weeks.map((w) => perDay('poop', w));
    const weekLabels = ['21–28d ago', '14–21d ago', '7–14d ago', 'last 7d'];

    const peeTimes = ctx.events.filter((e) => e.type === 'pee' && inDays(timeOf(e), ctx.recent));
    const gaps = [];
    peeTimes.forEach((e, i) => {
      const next = peeTimes[i + 1];
      if (!next) return;
      const a = timeOf(e);
      const b = timeOf(next);
      if (isNightHour(a) || isNightHour(b) || startOfDay(a) !== startOfDay(b) || b - a > MAX_GAP_MS) return;
      gaps.push(b - a);
    });

    const { afterWaking, afterMeal, afterActive } = pottyFollowUps(ctx);

    const lines = [];
    if (afterWaking.total >= MIN_SAMPLES + 2) {
      lines.push(`Pees within 30 min of waking ${percent(afterWaking.lags.length, afterWaking.total)} of the time.`);
    }
    if (afterMeal.total >= MIN_SAMPLES + 2 && afterMeal.lags.length >= MIN_SAMPLES + 2) {
      lines.push(`Poops about ${duration(median(afterMeal.lags))} after a meal (${afterMeal.lags.length} of ${count(afterMeal.total, 'meal')}).`);
    }
    if (afterActive.total >= MIN_SAMPLES + 2) {
      lines.push(`Pees within 30 min of a walk, play or training ${percent(afterActive.lags.length, afterActive.total)} of the time.`);
    }

    const poopTimes = ctx.events.filter((e) => e.type === 'poop' && inDays(timeOf(e), ctx.fortnight)).map(timeOf);
    return [
      lead(`About ${tidy(pees[3])} pees and ${tidy(poops[3])} poops a day over the last week.`),
      baseline(pees[3], guide().peesPerDay, 'pees a day'),
      baseline(poops[3], guide().poopsPerDay, 'poops a day'),
      gaps.length >= MIN_SAMPLES && lead(`Usually about ${duration(median(gaps))} between pees in the daytime.`),
      gaps.length >= MIN_SAMPLES
        && baseline(median(gaps), [null, holdHours() * HOUR_MS], 'between pees', shortDuration),
      ...lines.map(sub),
      chartTitle('Pees per day, by week'),
      bars(pees, {
        tone: 'pee', labels: weekLabels,
        label: `Pees per day, by week, oldest first: ${pees.map((v) => (v === null ? 'no data' : tidy(v))).join(', ')}.`,
      }),
      chartTitle('Poops per day, by week'),
      bars(poops, {
        tone: 'poop', labels: weekLabels,
        label: `Poops per day, by week, oldest first: ${poops.map((v) => (v === null ? 'no data' : tidy(v))).join(', ')}.`,
      }),
      chartTitle('When he poops (last 14 days)'),
      hourHistogram(poopTimes, { tone: 'poop', what: 'Poop times over the last 14 days' }),
    ];
  }

  const statList = (rows) => h('ul', { class: 'stat-list' },
    rows.map(([name, text]) => h('li', null, h('span', null, name), h('span', null, text))));

  // All-time, so it shows even when the last 4 weeks are clean.
  function watchNodes(ctx) {
    const score = watchScore(ctx.list, ctx.now);
    if (!score.total) return [];
    const rows = score.people.map((p) => {
      const record = p.count === 0 ? 'none yet'
        : `${count(p.count, 'accident')} · ${p.days === 0 ? 'accident today' : `${count(p.days, 'day')} clean`}`;
      return [p.name, p.name === score.winner ? `${record} 🏆` : record];
    });
    score.others.forEach((o) => rows.push([o.name, count(o.count, 'accident')]));
    if (score.unassigned) rows.push(['Unassigned', count(score.unassigned, 'accident')]);
    return [chartTitle('On whose watch (all time)'), statList(rows)];
  }

  function accidentsBlock(ctx) {
    const accidents = ctx.allEvents.filter(isAccident);
    if (!accidents.length) return [lead('No accidents in the last 4 weeks. 🎉'), ...watchNodes(ctx)];

    // Four weeks starting on Monday; the last one is this week so far.
    const monday = mondayOf(ctx.today);
    const starts = [3, 2, 1, 0].map((w) => addDays(monday, -7 * w));
    const perWeek = starts.map((from) => accidents.filter((e) => timeOf(e) >= from && timeOf(e) < addDays(from, 7)).length);
    const labels = starts.map((from, i) => (i === 3 ? 'this week' : i === 2 ? 'last week' : shortDate(from)));

    const potty = ctx.events.filter((e) => POTTY.includes(e.type) && inDays(timeOf(e), ctx.recent));
    const inside = potty.filter(isAccident).length;

    const sinceOutside = sinceOutsidePee(ctx, ctx.events.filter(isAccident));

    return [
      lead(`${count(perWeek[3], 'accident')} this week, ${perWeek[2]} last week.`),
      potty.length >= MIN_SAMPLES && sub(`Inside ${percent(inside, potty.length)} of potty trips over the last week.`),
      sinceOutside.length >= MIN_SAMPLES && sub(`Accidents happen about ${duration(median(sinceOutside))} after his last outside pee.`),
      ageWeeks() < CONFIG.accidentNoteUntilWeeks && h('p', { class: 'trend-baseline' }, CONFIG.accidentNote),
      ...watchNodes(ctx),
      chartTitle('Accidents per week'),
      bars(perWeek, {
        tone: 'accident', labels,
        label: `Accidents per week, oldest first: ${perWeek.join(', ')}.`,
      }),
      chartTitle('When accidents happen (last 28 days)'),
      hourHistogram(accidents.map(timeOf), { tone: 'accident', what: 'Accident times over the last 28 days' }),
    ];
  }

  // "1/2 cup", "3/4 cup", "1 cup", "1 1/4 cup", "2 cups" -> cups. null if it isn't an amount in cups.
  function cupsOf(detail) {
    const match = String(detail).trim().toLowerCase()
      .match(/^(?:(\d+(?:\.\d+)?)\s*)?(?:(\d+)\s*\/\s*(\d+)\s*)?cups?$/);
    if (!match || (match[1] === undefined && match[2] === undefined)) return null;
    if (match[3] !== undefined && Number(match[3]) === 0) return null;
    return (match[1] ? Number(match[1]) : 0) + (match[2] ? Number(match[2]) / Number(match[3]) : 0);
  }

  function mealsBlock(ctx) {
    // The 1st, 2nd, 3rd... meal of each recent day. The count in force at the start
    // of the week, so a switch from 3 meals to 2 doesn't hide the third one.
    const perDay = guide(ctx.recent[0]).mealsPerDay;
    const times = Array.from({ length: perDay }, () => []);
    for (const day of loggedIn(ctx, ctx.recent)) {
      eventsOn(ctx, day).filter((e) => e.type === 'meal').slice(0, perDay)
        .forEach((e, i) => times[i].push(sinceNoon(timeOf(e))));
    }
    const usual = times.filter((t) => t.length >= MIN_SAMPLES).map((t) => clockOfNoonMinutes(median(t)));

    let skipped = 0;
    const cups = ctx.fortnight.map((day) => {
      const meals = eventsOn(ctx, day).filter((e) => e.type === 'meal');
      if (!ctx.logged.has(day) || !meals.length) return null;
      const amounts = meals.map((e) => cupsOf(detailOf(e)));
      if (amounts.includes(null)) {
        skipped += 1;
        return null;
      }
      return amounts.reduce((a, b) => a + b, 0);
    });
    const have = cups.filter((v) => v !== null);

    if (!usual.length && have.length < MIN_SAMPLES) return [sub('Not enough meals logged this week to show a pattern.')];
    return [
      usual.length > 0 && lead(`Meals around ${andList(usual)}.`),
      have.length >= MIN_SAMPLES && lead(`About ${tidy(median(have))} ${median(have) === 1 ? 'cup' : 'cups'} a day.`),
      skipped > 0 && sub(`${count(skipped, 'day')} left out because an amount wasn't in cups.`),
      have.length >= MIN_SAMPLES && chartTitle('Food per day (cups, last 14 days)'),
      have.length >= MIN_SAMPLES && bars(cups, {
        tone: 'meal', labels: ctx.fortnight.map(dayLabel),
        label: `Food per day in cups, last 14 days: ${describeValues(cups, tidy)}.`,
      }),
    ];
  }

  function activityBlock(ctx) {
    const minutes = ctx.fortnight.map((day) => (ctx.logged.has(day)
      ? eventsOn(ctx, day).filter((e) => ACTIVITY.includes(e.type))
        .reduce((sum, e) => sum + (Number(e.duration_min) || 0), 0)
      : null));
    const recentMinutes = minutes.slice(-RECENT_DAYS).filter((v) => v !== null);
    const each = exerciseMin();
    // The guide is for one walk. Play is free and training is brain work, so they're left out.
    const lengths = ctx.recent.flatMap((day) => eventsOn(ctx, day))
      .filter((e) => e.type === 'walk' && Number(e.duration_min) > 0)
      .map((e) => Number(e.duration_min));

    // Training sessions per skill over the last 7 days, most practised first.
    const ranked = tally(ctx.recent.flatMap((day) => eventsOn(ctx, day)).filter((e) => e.type === 'training'));

    return [
      lead(`About ${Math.round(median(recentMinutes))} min a day of walks, play and training.`),
      lengths.length >= MIN_SAMPLES
        ? baseline(median(lengths), [null, each], 'per walk', (v) => `${Math.round(v)} min`)
        : sub(`Guide: about ${each} min per walk, up to ${CONFIG.walksPerDay} a day, at ${ageWeeks()} wks.`),
      chartTitle('Minutes per day (last 14 days)'),
      bars(minutes, {
        tone: '', labels: ctx.fortnight.map(dayLabel),
        label: `Active minutes per day, last 14 days: ${describeValues(minutes, (v) => `${Math.round(v)} min`)}.`,
      }),
      ranked.length > 0 && chartTitle('Training this week'),
      ranked.length > 0 && tallyList(ranked),
    ];
  }

  function socialBlock(ctx) {
    const { total, done, missing } = socialStats(ctx);
    const open = socialWindow();
    return [
      lead(total ? `${count(total, 'new experience')} in the last 7 days.` : 'Nothing new logged in the last 7 days.'),
      done.length > 0 && tallyList(done),
      missing.length > 0 && sub(`Not yet this week: ${andList(missing)}.`),
      open && sub(`Window closes around ${CONFIG.socialWindowWeeks} wks: about ${count(open.weeksLeft, 'week')} left.`),
    ];
  }

  // --- suggestions ---

  const MIN_FOLLOW_UPS = MIN_SAMPLES + 2; // the same bar the Potty block sets for its percentages

  // What to do next, from the log and his age. Nothing until there are enough days
  // logged, and each rule wants its own examples too. Lowest rank matters most.
  // `block` is the Trends heading the tip also appears under.
  function suggestions(ctx) {
    if (ctx.missing > 0 || stayAt(ctx.away, ctx.now)) return [];
    const tips = [];
    const tip = (rank, block, text) => tips.push({ rank, block, text });
    const { amber, red } = guide().awake;

    const days = Math.floor((accidentStreak(ctx.list, ctx.now).run ?? 0) / DAY_MS);
    const trained = days >= CONFIG.houseTrainedDays; // then old accidents have nothing left to teach
    if (days > 0 && days % 7 === 0 && days < CONFIG.houseTrainedDays) {
      tip(1, 'Accidents', `${count(days / 7, 'week')} accident-free! `
        + `${count((CONFIG.houseTrainedDays - days) / 7, 'more week')} to go.`);
    }

    const accidents = trained ? [] : ctx.events.filter(isAccident);
    const since = sinceOutsidePee(ctx, accidents);
    if (since.length >= MIN_SAMPLES && median(since) >= 45 * MIN_MS) {
      const every = Math.round((median(since) - 15 * MIN_MS) / (5 * MIN_MS)) * 5 * MIN_MS;
      tip(2, 'Accidents', `Take him out every ~${shortDuration(every)}: `
        + `accidents tend to come ${shortDuration(median(since))} after an outside pee.`);
    }

    const { missing } = socialStats(ctx);
    if (ageWeeks() < CONFIG.socialTipsUntilWeeks && missing.length) {
      const kind = missing[ageDays() % missing.length]; // a different one each day
      // While the window is open this matters; after it, it's a nudge that ranks last.
      tip(socialWindow() ? 3 : 12, 'Socialization', CONFIG.socialIdeas[kind] || `Nothing under ${kind} this week: give it a try.`);
    }

    const hours = hourCounts(accidents.map(timeOf));
    const peak = hours.indexOf(Math.max(...hours));
    if (hours[peak] >= MIN_SAMPLES && hours[peak] >= accidents.length / 4) {
      tip(4, 'Accidents', `Accidents bunch up around ${hourLabel(peak)}: add a trip out just before.`);
    }

    const { afterWaking, afterMeal } = pottyFollowUps(ctx);
    if (afterWaking.total >= MIN_FOLLOW_UPS && afterWaking.lags.length / afterWaking.total < 0.8) {
      tip(5, 'Potty', 'Take him straight out after every nap.');
    }
    if (afterMeal.total >= MIN_FOLLOW_UPS && afterMeal.lags.length >= MIN_FOLLOW_UPS) {
      const head = Math.round((median(afterMeal.lags) / MIN_MS - 5) / 5) * 5 * MIN_MS;
      tip(6, 'Potty', head > 0 ? `Head out about ${shortDuration(head)} after meals.` : 'Head out right after meals.');
    }

    // Without logged naps, "not enough sleep" would only mean "not logged".
    const slept = sleepPerDay(ctx).slice(-RECENT_DAYS).filter((v) => v !== null);
    if (daytimeNaps(ctx).length >= MIN_SAMPLES && mean(slept) < guide().sleepHours[0]) {
      tip(7, 'Total sleep', `Less sleep than usual for his age: try a crate nap after ~${shortDuration(amber * MIN_MS)} awake.`);
    }
    const windows = awakeWindows(ctx);
    if (windows.length >= MIN_SAMPLES && median(windows) > red * MIN_MS) {
      tip(8, 'Naps', `Naps are coming late: aim to settle him after ${shortDuration(amber * MIN_MS)}–${shortDuration(red * MIN_MS)} awake.`);
    }

    const nights = recentNights(ctx);
    if (nights.length >= MIN_SAMPLES && mean(nights.map((s) => s.nightBreaks.length)) > guide().nightBreaks[1]) {
      tip(9, 'Nights', 'Lots of night wake-ups: ease off water an hour or two before bed, and make the last trip out right before sleep.');
    }

    const practised = new Set(tally(thisWeek(ctx, 'training')).map((s) => s.name.toLowerCase()));
    const skill = stage().skills.find((name) => !practised.has(name.toLowerCase()));
    if (skill) tip(10, 'Activity and training', `Try ${skill} this week: it's a good one for his age.`);
    if (!touchesStay(ctx.away, addDays(ctx.today, -2), ctx.now)
      && !thisWeek(ctx, 'training').some((e) => timeOf(e) >= addDays(ctx.today, -2))) {
      tip(11, 'Activity and training', 'No training in 3 days: short 5-minute sessions, a few times a day, work well.');
    }

    return tips.sort((a, b) => a.rank - b.rank);
  }

  const tipLine = (tip) => h('p', { class: 'tip-line' }, '💡 ', tip.text);

  // What one row of the age table says, as [label, text, unit], in the order they're listed.
  function guideFacts(row) {
    const range = ([low, high]) => (low === high ? `${low}` : `${low}–${high}`);
    const mins = (m) => shortDuration(m * MIN_MS);
    return [
      ['sleep', `${range(row.sleepHours)}h`, ''],
      ['awake up to', mins(row.awake.red), ''],
      ['nap soon after', mins(row.awake.amber), ''],
      ['naps', range(row.napsPerDay), ' a day'],
      ['pees', range(row.peesPerDay), ' a day'],
      ['poops', range(row.poopsPerDay), ' a day'],
      ['pee warning', mins(row.pee.amber), ''],
      ['night breaks', range(row.nightBreaks), ''],
      ['meals', `${row.mealsPerDay}`, ' a day'],
      ['meal warning', mins(row.meal.amber), ''],
    ];
  }

  // What differs between two rows. Worked out from the table itself, so editing it updates the text.
  function guideChanges(from, to) {
    const before = guideFacts(from);
    return guideFacts(to)
      .map(([label, text, unit], i) => ({ label, unit, was: before[i][1], now: text }))
      .filter((c) => c.was !== c.now);
  }

  // For a week after he moves into a new row: what moved. Always: what the next row changes.
  function ageSteps() {
    const rows = CONFIG.ageGuide;
    const at = rows.indexOf(guide());
    const days = ageDays();
    const steps = { moved: null, next: null };

    if (at > 0 && days - rows[at - 1].untilWeeks * 7 < RECENT_DAYS) {
      const changes = guideChanges(rows[at - 1], rows[at]);
      if (changes.length) {
        steps.moved = `New at ${rows[at - 1].untilWeeks} weeks: `
          + changes.map((c) => `${c.label} ${c.was} → ${c.now}${c.unit}`).join(' · ');
      }
    }

    if (rows[at].untilWeeks !== null) {
      const changes = guideChanges(rows[at], rows[at + 1]);
      const left = rows[at].untilWeeks * 7 - days;
      const away = left < 7 ? count(left, 'day') : count(Math.round(left / 7), 'week');
      if (changes.length) {
        steps.next = `At ${rows[at].untilWeeks} weeks (${away} away): `
          + changes.map((c) => `${c.label} ${c.now}${c.unit}`).join(' · ');
      }
    }
    return steps;
  }

  // The top of Trends. The stage needs only his age, so it shows before any logging.
  function renderThisWeek(tips) {
    const { name, about, focus } = stage();
    const extraDays = ageDays() % 7;
    const { moved, next } = ageSteps();
    mount($('this-week'),
      h('p', { class: 'trend-sub' }, `${ageWeeks()} wks${extraDays ? ` ${count(extraDays, 'day')}` : ''}`),
      h('p', { class: 'trend-lead' }, name),
      h('p', { class: 'week-about' }, about),
      h('ul', { class: 'focus-list' }, focus.map((item) => h('li', null, item))),
      moved && h('p', { class: 'age-note' }, moved),
      next && h('p', { class: 'age-note later' }, next),
      tips.slice(0, 3).map(tipLine));
  }

  // The one most useful tip, on Now.
  let tipMemo = null;

  function renderTip(list, sessions) {
    const now = Date.now();
    // Now redraws every 30 s: only work it out again when the log changes, or on the hour.
    const hour = Math.floor(now / HOUR_MS);
    if (!tipMemo || tipMemo.cache !== cache || tipMemo.queue !== queue || tipMemo.hour !== hour) {
      tipMemo = { cache, queue, hour, tip: suggestions(trendContext(list, sessions, now))[0] };
    }
    const { tip } = tipMemo;
    mount($('tip'), tip && h('button', { type: 'button', class: 'tip', onclick: () => showView('trends') },
      h('span', { 'aria-hidden': 'true' }, '💡'),
      h('span', null, tip.text)));
  }

  // --- weekly recap: the last finished Monday to Sunday, against the week before ---

  function weekFigures(ctx, from) {
    const to = addDays(from, 7);
    const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
    const perDay = sleepPerDay(ctx);
    const nights = ctx.sessions.filter((s) => s.overnight && s.end !== null && s.end >= from && s.end < to);
    return {
      logged: loggedIn(ctx, days).length,
      accidents: ctx.allEvents.filter((e) => isAccident(e) && timeOf(e) >= from && timeOf(e) < to).length,
      sleep: mean(perDay.filter((v, i) => v !== null && inDays(ctx.days[i], days))),
      night: nights.length ? Math.max(...nights.map(longestStretch)) : null,
      // ctx.list is newest first, so this is the latest weigh-in by the end of the week.
      weighIn: ctx.list.find((e) => e.type === 'weight' && Number(e.weight_lb) > 0 && timeOf(e) < to),
    };
  }

  // "3 fewer than the week before". diff is this week less the one before, already rounded.
  const versus = (diff, [up, down], format) => (diff === 0 ? 'same as the week before'
    : `${format(Math.abs(diff))} ${diff > 0 ? up : down} than the week before`);

  function recapBlock(ctx) {
    const from = addDays(mondayOf(ctx.today), -7);
    const week = weekFigures(ctx, from);
    const heading = lead(`${shortDate(from)} – ${shortDate(addDays(from, 6))}`);
    if (week.logged < MIN_LOGGED_DAYS) {
      return [heading, sub(`Not enough logged that week for a recap (${count(week.logged, 'day')} of ${MIN_LOGGED_DAYS}).`)];
    }

    const before = weekFigures(ctx, addDays(from, -7));
    const comparable = before.logged >= MIN_LOGGED_DAYS;
    // A value, plus how it changed when both weeks have it.
    const row = (value, now, then, words, format) => (comparable && now !== null && then !== null
      ? `${value} · ${versus(now - then, words, format)}` : value);
    const minutes = (ms) => (ms === null ? null : Math.floor(ms / MIN_MS));
    const hoursToMinutes = (hours) => (hours === null ? null : Math.floor(hours * 60));
    const span = (m) => shortDuration(m * MIN_MS);

    let weight = 'no weigh-ins yet';
    if (week.weighIn) {
      const pounds = (e) => (e ? Math.round(Number(e.weight_lb) * 10) : null); // tenths, so the difference is exact
      weight = comparable && before.weighIn?.id === week.weighIn.id
        ? `${week.weighIn.weight_lb} lb · no new weigh-in`
        : row(`${week.weighIn.weight_lb} lb`, pounds(week.weighIn), pounds(before.weighIn),
          ['heavier', 'lighter'], (tenths) => `${(tenths / 10).toFixed(1)} lb`);
    }

    return [
      heading,
      statList([
        ['Accidents', row(String(week.accidents), week.accidents, before.accidents, ['more', 'fewer'], String)],
        ['Sleep per day', row(shortDuration(week.sleep * HOUR_MS),
          hoursToMinutes(week.sleep), hoursToMinutes(before.sleep), ['more', 'less'], span)],
        ['Longest night stretch', week.night === null ? 'no nights logged'
          : row(shortDuration(week.night), minutes(week.night), minutes(before.night), ['longer', 'shorter'], span)],
        ['Weight', weight],
      ]),
      !comparable && sub('Not enough logged the week before to compare.'),
    ];
  }

  const BLOCKS = [
    // anytime: it checks its own two weeks, not the last 7 days.
    ['Weekly recap', recapBlock, { anytime: true }],
    // sitter: includes a sitter's entries, so it has something to show even when a stay
    // leaves too few days at home for the averages.
    ['Daily timeline', timelineBlock, { sitter: true }],
    ['Naps', napsBlock],
    ['Nights', nightsBlock],
    ['Total sleep', totalSleepBlock],
    ['Potty', pottyBlock],
    ['Accidents', accidentsBlock, { sitter: true }],
    ['Meals', mealsBlock],
    ['Activity and training', activityBlock],
    // anytime: a count and a deadline, so it doesn't wait for days of logging.
    ['Socialization', socialBlock, { anytime: true }],
  ];

  function trendBlock(ctx, tips, [title, build, { anytime = false, sitter = false } = {}]) {
    const wasAway = ctx.recent.some((d) => ctx.awayDays.has(d));
    const body = ctx.missing > 0 && !anytime && !(sitter && wasAway)
      ? [h('p', { class: 'empty' }, `Needs ${count(ctx.missing, 'more day')} of logging${wasAway ? " (days he's away don't count)" : ''}`)]
      : build(ctx);
    return h('section', null,
      h('h3', { class: 'block-heading' }, title),
      h('div', { class: 'panel' }, body, tips.filter((t) => t.block === title).map(tipLine)));
  }

  // --- weight: the top of the Trends tab ---

  let weightsExpanded = false;

  // Pounds a week: a least-squares line through the last 28 days of weigh-ins.
  // Needs two weigh-ins at least 5 days apart, or the line would be guesswork.
  function weightPerWeek(weights, now) {
    const recent = weights.filter((e) => timeOf(e) >= now - TREND_DAYS * DAY_MS);
    if (recent.length < 2) return null;
    const xs = recent.map((e) => timeOf(e) / DAY_MS);
    if (Math.max(...xs) - Math.min(...xs) < 5) return null;
    const ys = recent.map((e) => Number(e.weight_lb));
    const meanX = mean(xs);
    const meanY = mean(ys);
    const slope = xs.reduce((sum, x, i) => sum + (x - meanX) * (ys[i] - meanY), 0)
      / xs.reduce((sum, x) => sum + (x - meanX) ** 2, 0);
    return slope * 7;
  }

  function renderWeight(list, now) {
    const weights = list.filter((e) => e.type === 'weight' && Number(e.weight_lb) > 0);
    if (!weights.length) {
      mount($('weight'), h('p', { class: 'empty' }, 'No weigh-ins yet.'));
      return;
    }
    const [latest, previous] = weights;
    const change = previous && Number(latest.weight_lb) - Number(previous.weight_lb);
    const perWeek = weightPerWeek(weights, now);
    const oldestFirst = weights.slice().reverse();
    const pounds = weights.map((e) => Number(e.weight_lb));
    const trend = perWeek === null ? null
      : Math.abs(perWeek) < 0.05 ? 'Holding steady'
      : `${perWeek > 0 ? 'Gaining' : 'Losing'} ~${Math.abs(perWeek).toFixed(1)} lb a week`;

    mount($('weight'),
      h('div', { class: 'weight-latest' }, `${latest.weight_lb} lb`),
      previous && h('div', { class: 'card-sub' },
        `${change >= 0 ? '+' : '−'}${Math.abs(change).toFixed(1)} lb since ${shortDate(timeOf(previous))}`),
      trend && h('p', { class: 'trend-lead' }, trend),
      weights.length > 1 && sparkline(oldestFirst, { tall: true }),
      weights.length > 1 && h('div', { class: 'chart-labels' },
        h('span', null, shortDate(timeOf(oldestFirst[0]))),
        h('span', null, `low ${Math.min(...pounds).toFixed(1)} · high ${Math.max(...pounds).toFixed(1)} lb`),
        h('span', null, shortDate(timeOf(oldestFirst[oldestFirst.length - 1])))),
      h('ul', { class: 'weight-list' }, (weightsExpanded ? weights : weights.slice(0, 5)).map((e) => h('li', null,
        h('button', { type: 'button', 'data-id': e.id, onclick: () => openEdit(e.id) },
          h('span', null, shortDate(timeOf(e))),
          h('span', null, `${e.weight_lb} lb`))))),
      weights.length > 5 && h('button', {
        type: 'button',
        class: 'link-btn',
        onclick: () => {
          weightsExpanded = !weightsExpanded;
          render();
        },
      }, weightsExpanded ? 'Show fewer' : `Show all ${weights.length}`));
  }

  // What the Trends tab was last drawn from. cache and queue are replaced, never edited
  // in place, so comparing them is an exact "has anything changed?", edits included.
  let trendsDrawn = null;

  function renderTrends(list, sessions) {
    const now = Date.now();
    const state = { cache, queue, day: dateStamp(now), expanded: weightsExpanded };
    if (trendsDrawn && Object.keys(state).every((key) => trendsDrawn[key] === state[key])) return;
    trendsDrawn = state;

    renderWeight(list, now);
    const ctx = trendContext(list, sessions, now);
    const tips = suggestions(ctx);
    renderThisWeek(tips);
    mount($('trends'), BLOCKS.map((block) => trendBlock(ctx, tips, block)));
  }

  function renderStatus(el = $('sync-status')) {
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

  // ---------- tabs ----------

  const VIEWS = ['now', 'history', 'trends'];
  let view = 'now';

  // Settings is a tab too, but it opens the setup screen rather than a view.
  function markTab(active) {
    $('tabbar').querySelectorAll('button').forEach((b) => {
      if (b === active) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
  }

  function showView(name, { scroll = true } = {}) {
    view = VIEWS.includes(name) ? name : 'now';
    VIEWS.forEach((v) => { $(`view-${v}`).hidden = v !== view; });
    markTab(document.querySelector(`#tabbar [data-view="${view}"]`));
    // replaceState, not pushState: an installed app has no back button to use a stack of tabs.
    history.replaceState(null, '', view === 'now' ? location.pathname : `#${view}`);
    if (view === 'history') historyShown = DAYS_PER_PAGE;
    if (scroll) window.scrollTo(0, 0);
    render();
  }

  // Only the visible tab is drawn; the others catch up when opened.
  function render() {
    if (isGuest) return renderGuest();
    if ($('home').hidden) return;
    const list = visibleEvents();
    const sessions = sleepSessions(list);
    $('age').textContent = `· ${ageWeeks()} wks`;
    renderStatus();
    if (view === 'now') {
      renderStay();
      renderNudge(sessions);
      renderTip(list, sessions);
      renderCards(list, sessions);
    } else if (view === 'history') {
      renderHistory(list, sessions);
    } else {
      renderTrends(list, sessions);
    }
  }

  // ---------- logging sheet ----------

  let draft = null;

  // kind: a type key, or 'potty' (pee + poop), 'sleep' (asleep or woke up, whichever is next),
  // 'accident' (a pee or poop inside) or 'activity' (walk, play or training).
  // at: preset the time instead of "Now".
  function openNew(kind, at) {
    const list = visibleEvents();
    const type = kind === 'potty' || kind === 'accident' ? 'pee'
      : kind === 'sleep' ? (isNapping(sleepSessions(list)) ? 'wake' : 'sleep_start')
      : kind === 'activity' ? (list.find((e) => ACTIVITY.includes(e.type))?.type || 'walk')
      : kind;
    const lastMeal = list.find((e) => e.type === 'meal');
    openSheet({
      kind,
      original: null,
      type,
      detail: kind === 'accident' ? 'inside'
        : POTTY.includes(type) ? 'outside'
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
      : kind === 'accident' ? 'Log accident'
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

    if (kind === 'accident') {
      body.push(field('What', choices([['pee', 'Pee'], ['poop', 'Poop']], draft.type,
        (v) => { draft.type = v; }).el));
    }

    if (kind === 'activity') {
      // Rebuild the sheet on a switch: Training has a Skill field the others don't.
      // The time, who and note live in draft, so they survive the rebuild.
      body.push(field('What', choices(ACTIVITY.map((t) => [t, typeInfo(t).label]), draft.type,
        (v) => openSheet({ ...draft, type: v, detail: '' })).el));
    }

    // For an accident, `who` means who was watching, so the question says so.
    const whoHeading = () => (POTTY.includes(draft.type) && draft.detail === 'inside' ? 'On whose watch?' : 'Who');
    // While he's away, whoever has him can be picked too, and a sitter's entry keeps its name.
    const names = [...new Set([...CONFIG.people, original?.who, stayAt(stays(), Date.now())?.name].filter(Boolean))];
    const who = field(whoHeading(), choices(names.map((p) => [p, p]), draft.who,
      (v) => { draft.who = v; }).el);

    if (kind === 'potty' || POTTY.includes(draft.type)) {
      body.push(field('Where', choices([['outside', 'Outside'], ['inside', 'Inside (accident)']],
        draft.detail, (v) => {
          draft.detail = v;
          who.querySelector('legend').textContent = whoHeading();
        }).el));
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

    if (draft.type === 'social') {
      body.push(inputWithChips('What', CONFIG.socialKinds, 'detail',
        { type: 'text', placeholder: 'Something else' }, (o) => o));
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

    body.push(who);

    const notes = h('input', { type: 'text', 'aria-label': 'Note', placeholder: 'Optional' });
    notes.value = draft.notes;
    notes.addEventListener('input', () => { draft.notes = notes.value; });
    body.push(field('Note', notes));

    $('sheet-body').replaceChildren(...body);
    // Rebuilding an open sheet (the walk / play picker) must not call showModal() again: it can throw in older Safari.
    if (!$('sheet').open) $('sheet').showModal();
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

    const label = kind === 'potty' ? 'pee + poop'
      : kind === 'accident' ? `${typeInfo(type).label.toLowerCase()} ${String(draft.detail).trim()}`
      : typeInfo(type).label.toLowerCase();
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
    const rows = everything().reverse().map((event) => {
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
    // First run has nowhere to go back to, so the tab bar only shows once the phone is set up.
    $('tabbar').hidden = !settings;
    markTab($('open-settings'));
    $('add-menu').close();
    window.scrollTo(0, 0);
    $('setup').hidden = false;
    setupPerson = settings?.person || null;
    $('setup-people').replaceChildren(...choices(CONFIG.people.map((p) => [p, `I'm ${p}`]), setupPerson,
      (v) => { setupPerson = v; }).el.childNodes);
    $('setup-url').value = settings?.url || '';
    $('setup-key').value = settings?.key || '';
    $('setup-error').hidden = true;
    $('setup-cancel').hidden = !settings;
    $('setup-sitter').hidden = Boolean(settings);
    $('setup-local').textContent = settings?.url
      ? 'Disconnect (keep data on this phone)'
      : 'Try it on this phone only';

    const onPhone = isLocal() ? everything().length : 0;
    $('setup-upload-row').hidden = onPhone === 0;
    $('setup-upload-text').textContent = `Also send the ${onPhone} ${onPhone === 1 ? 'entry' : 'entries'} already on this phone`;
    renderStaySettings();
    loadGuest();
  }

  // Lands on Now unless a tab was tapped: a reopened app should show the status cards first.
  function showHome(name = 'now') {
    $('setup').hidden = true;
    $('home').hidden = false;
    $('tabbar').hidden = false;
    showView(name);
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
        queue = everything().map((event) => ({ stamp: newId(), event }));
      }
      cache = [];
    } else if (conn.url !== settings.url) {
      cache = [];
    }
    if (conn.url !== settings?.url) guest = null; // a different Sheet has its own link and care notes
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
    cache = everything();
    queue = [];
    guest = null;
    settings = { person: setupPerson, url: '', key: '' };
    syncError = null;
    store.set('settings', settings);
    persist();
    showHome();
  }

  // ---------- planning a stay ----------

  // On Now, while he's away.
  function renderStay() {
    const now = Date.now();
    const stay = stayAt(stays(), now);
    if (!stay) return mount($('stay'));
    const theirs = visibleEvents().filter((e) => timeOf(e) >= stay.start);
    mount($('stay'), h('div', { class: 'nudge stay' },
      h('strong', null, `🧳 ${CONFIG.pupName} is with ${stay.name} until ${dayAndClock(stay.end)}`),
      h('p', null, theirs.length
        ? `${count(theirs.length, 'entry', 'entries')} so far, the last one ${ago(now - timeOf(theirs[0]))}`
        : 'Nothing logged there yet. Warnings are off.'),
      h('div', { class: 'nudge-actions' },
        h('button', { type: 'button', class: 'primary', onclick: endStay }, "He's back"),
        h('button', { type: 'button', class: 'secondary', onclick: openStay }, 'Change'))));
  }

  function endStay() {
    const now = Date.now();
    const stay = stayAt(stays(), now);
    if (!stay) return render();
    // Rounded down, so the stay is over right now rather than in a few seconds.
    saveEvents([{ ...stay.event, duration_min: Math.floor((now - stay.start) / MIN_MS) }]);
    toast('Welcome home, Goose!', 'Undo', () => saveEvents([stay.event]));
  }

  // On the Settings screen.
  function renderStaySettings() {
    $('stay-settings').hidden = !settings;
    if (!settings) return;
    const stay = nextStay(Date.now());
    const hasLink = !isLocal() && guest?.key;
    mount($('stay-panel'),
      stay
        ? [h('p', { class: 'trend-lead' }, `With ${stay.name}`),
          h('p', { class: 'trend-sub' }, capitalize(`${dayAndClock(stay.start)} to ${dayAndClock(stay.end)}`))]
        : h('p', { class: 'trend-sub' }, 'Turns warnings off and keeps those days out of your averages. You can give his sitter a link to log from.'),
      h('button', { type: 'button', class: stay ? 'secondary' : 'primary', onclick: openStay }, stay ? 'Change the stay or care notes' : 'Plan a stay'),
      hasLink && h('button', { type: 'button', class: 'primary', onclick: shareGuestLink }, 'Send them the link'),
      hasLink && h('p', { class: 'trend-sub' }, 'The link works until you turn it off, so it can be used again next time.'),
      hasLink && h('button', { type: 'button', class: 'link-btn', onclick: turnOffLink }, 'Turn off link'));
  }

  // The other phone may have made or turned off the link since.
  async function loadGuest() {
    if (isLocal()) return;
    const conn = settings;
    try {
      const result = await api('guest', {}, conn);
      if (conn !== settings) return;
      guest = result.guest;
      persist();
      renderStaySettings();
    } catch {
      // Offline, or the Sheet has the older script: keep what this phone knew.
    }
  }

  function openStay() {
    const now = Date.now();
    const stay = nextStay(now);
    // Until 6 PM three days later is only a starting point.
    const until = new Date(addDays(startOfDay(now), 3));
    until.setHours(18);
    $('stay-title').textContent = stay ? 'Change the stay' : 'Plan a stay';
    $('stay-name').value = stay ? stay.name : guest?.name && guest.name !== 'Guest' ? guest.name : '';
    $('stay-from').value = inputTime(stay ? stay.start : now);
    $('stay-until').value = inputTime(stay ? stay.end : until.getTime());
    // Once there's a link, only "Turn off link" ends it, so the tick box would mislead.
    const hasLink = Boolean(guest?.key);
    $('stay-link-row').hidden = isLocal() || hasLink;
    $('stay-link').checked = !isLocal() && (!stay || hasLink);
    $('stay-notes-row').hidden = !$('stay-link').checked;
    $('stay-notes').value = guest?.notes || '';
    $('stay-error').hidden = true;
    $('stay-delete').hidden = !stay;
    $('stay-sheet').showModal();
    $('stay-sheet').scrollTop = 0;
  }

  async function submitStay(submitEvent) {
    submitEvent.preventDefault();
    const fail = (message) => {
      $('stay-error').textContent = message;
      $('stay-error').hidden = false;
    };
    $('stay-error').hidden = true;

    const now = Date.now();
    const name = $('stay-name').value.trim();
    const start = Date.parse($('stay-from').value);
    const end = Date.parse($('stay-until').value);
    if (!name) return fail("Enter who's looking after him.");
    // Their name marks their entries, so it can't be one of yours.
    if (CONFIG.people.some((p) => p.toLowerCase() === name.toLowerCase())) return fail('Use a name other than yours.');
    if (Number.isNaN(start) || Number.isNaN(end)) return fail('Pick when he goes and when he comes back.');
    if (end <= start) return fail('He has to come back after he leaves.');
    if (end <= now) return fail('That stay is already over.');

    const wantsLink = !isLocal() && $('stay-link').checked;
    if (wantsLink) {
      const button = $('stay-save');
      button.disabled = true;
      button.textContent = 'Saving…';
      try {
        guest = (await api('guest_save', { name, notes: $('stay-notes').value })).guest;
      } catch (error) {
        // The care notes are still in the box, so nothing typed is lost.
        return fail(error instanceof ApiError && error.message === 'unknown action'
          ? "The Sheet's script needs its update first: see “Update the script” in SETUP.md. Or untick the link to save the stay without one."
          : `${describeError(error).text}. Nothing was saved, so try again.`);
      } finally {
        button.disabled = false;
        button.textContent = 'Save';
      }
    }

    const existing = nextStay(now)?.event;
    $('stay-sheet').close();
    saveEvents([{
      id: existing?.id || newId(),
      created_at: existing?.created_at || localIso(now),
      timestamp_iso: localIso(start),
      type: 'away',
      detail: name,
      duration_min: Math.round((end - start) / MIN_MS),
      weight_lb: '',
      who: settings.person,
      notes: '',
      deleted: false,
    }]);
    renderStaySettings();
    if (wantsLink) toast('Stay saved', 'Send them the link', shareGuestLink, 20000);
    else toast('Stay saved');
  }

  function cancelStay() {
    const stay = nextStay(Date.now());
    $('stay-sheet').close();
    if (!stay) return;
    saveEvents([{ ...stay.event, deleted: true }]);
    renderStaySettings();
    toast('Stay cancelled', 'Undo', () => {
      saveEvents([stay.event]);
      renderStaySettings();
    });
  }

  async function shareGuestLink() {
    const url = guestLink(settings.url, guest.key);
    const text = `Here's ${CONFIG.pupName}'s page. Tap to see how he's doing, and to log pees, poops, meals and naps:`;
    try {
      if (navigator.share) {
        await navigator.share({ text, url });
      } else {
        await navigator.clipboard.writeText(`${text} ${url}`);
        toast('Link copied');
      }
    } catch (error) {
      if (error.name !== 'AbortError') toast("Couldn't share the link");
    }
  }

  async function turnOffLink() {
    if (!window.confirm('Turn off the link? It stops working for good, and next time you would send a new one.')) return;
    try {
      guest = (await api('guest_off', {})).guest;
      persist();
      renderStaySettings();
      toast('Link turned off');
    } catch (error) {
      toast(`${describeError(error).text}. The link is still on.`);
    }
  }

  // ---------- the sitter's page ----------

  let guestOffset = 0; // minutes ago, for the next thing logged
  let guestWhen = null;
  let guestTapped = { kind: '', at: 0 };

  const guestButton = (kind, emoji, label, extra, onclick = () => guestLog(kind)) => h('button', {
    type: 'button', class: extra, 'data-kind': kind, onclick,
  }, h('span', { class: 'emoji', 'aria-hidden': 'true' }, emoji), h('span', null, label));

  function startGuest() {
    $('guest-title').textContent = CONFIG.pupName;
    $('guest-sync').addEventListener('click', () => sync());
    $('guest-accident-close').addEventListener('click', () => $('guest-accident').close());
    $('guest').hidden = false;
    $('guest-link-form').addEventListener('submit', useGuestLink);
    if (!settings || !validEndpoint(settings.url)) {
      $('guest-lead').textContent = settings
        ? `This link looks incomplete. Open the one ${owners} sent you again, or paste it here.`
        : `Paste the link ${owners} sent you. You only need to do this once.`;
      $('guest-link-form').hidden = false;
      settings = null; // nothing to sync with
      return;
    }
    store.set('link', location.hash.slice(1));
    // What's stored may be from an earlier link. Entries still waiting to send are kept.
    if (store.get('linkKey', null) !== settings.key) {
      cache = [];
      guest = null;
      lastSync = 0;
      store.set('linkKey', settings.key);
      persist();
    }
    if (guest) settings.person = guest.name;
    guestWhen = choices([[0, 'Now'], [15, '15m ago'], [30, '30m ago'], [60, '1h ago']], 0,
      (minutes) => { guestOffset = minutes; });
    $('guest-when').append(guestWhen.el);
    $('guest-accident-buttons').append(
      guestButton('accident-pee', '💧', 'Pee', '', () => guestLog('pee', 'inside')),
      guestButton('accident-poop', '💩', 'Poop', '', () => guestLog('poop', 'inside')));
    // Coming back later, "1h ago" would be a leftover.
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') resetGuestWhen(); });
    render();
    sync();
  }

  // Finds the link in whatever was pasted, so copying the whole text message works too.
  function useGuestLink(submitEvent) {
    submitEvent.preventDefault();
    const match = /#(s=[^&\s]+&g=[A-Za-z0-9]+)/.exec($('guest-link').value);
    $('guest-link-error').hidden = Boolean(match);
    if (!match) return;
    location.hash = match[1];
    location.reload();
  }

  function resetGuestWhen() {
    guestOffset = 0;
    guestWhen.set(0);
  }

  function guestLog(kind, where = 'outside') {
    const now = Date.now();
    // A double tap is one pee, not two.
    if (guestTapped.kind === kind && now - guestTapped.at < 1500) return;
    guestTapped = { kind, at: now };

    const list = visibleEvents();
    const type = kind === 'sleep' ? (isNapping(sleepSessions(list)) ? 'wake' : 'sleep_start') : kind;
    const event = {
      id: newId(),
      created_at: localIso(now),
      timestamp_iso: localIso(now - guestOffset * MIN_MS),
      type,
      detail: POTTY.includes(type) ? where
        : type === 'meal' ? detailOf(list.find((e) => e.type === 'meal') || {})
        : '',
      duration_min: '',
      weight_lb: '',
      who: settings.person,
      notes: '',
      deleted: false,
    };
    if ($('guest-accident').open) $('guest-accident').close();
    resetGuestWhen();
    saveEvents([event]);
    const what = isAccident(event) ? `${typeInfo(type).label.toLowerCase()} inside` : typeInfo(type).label.toLowerCase();
    toast(`Logged ${what}, ${clock(timeOf(event))}`, 'Undo', () => saveEvents([{ ...event, deleted: true }]), 10000);
  }

  const guestCard = (label, value, sub, status = '', flag = '') => h('div', { class: `card ${status}` },
    h('span', { class: 'card-label' }, h('span', null, label), status && h('span', { class: 'card-flag' }, flag)),
    h('span', { class: 'card-value' }, ...[value].flat()),
    h('span', { class: 'card-sub' }, sub));

  function renderGuest() {
    if (!settings) return;
    renderStatus($('guest-sync'));
    const now = Date.now();
    const stay = nextStay(now);
    const live = Boolean(stay) && stay.start <= now;
    $('guest-live').hidden = !live;
    $('guest-lead').textContent = syncError?.kind === 'auth' ? `This link has been turned off. Ask ${owners} for a new one.`
      : live ? `${CONFIG.pupName} is with you until ${dayAndClock(stay.end)}`
      : stay ? `${CONFIG.pupName} arrives ${dayAndClock(stay.start)}. You'll be able to log from then.`
      : lastSync ? `${CONFIG.pupName} is home with ${CONFIG.people.join(' and ')}. If you still have him, ask them to change the dates.`
      : syncError ? "Can't load the page yet. Check your connection."
      : 'Loading…';

    mount($('guest-notes'), guest?.notes && [h('h2', null, 'Care notes'), h('div', { class: 'panel care-notes' }, guest.notes)]);

    const list = visibleEvents();
    const today = list.filter((e) => isSameDay(timeOf(e), now));
    mount($('guest-today'), live && today.length > 0 && [h('h2', null, 'Today so far'),
      h('ul', { class: 'feed-list' }, today.map((event) => h('li', null, h('div', { class: 'feed-item' },
        h('span', { class: 'feed-time' }, clock(timeOf(event))),
        h('span', { 'aria-hidden': 'true' }, typeInfo(event.type).emoji),
        h('span', { class: 'feed-main' }, eventSummary(event)),
        h('span', { class: 'feed-who' }, event.who)))))]);
    if (!live) return;

    const sessions = sleepSessions(list);
    const napping = isNapping(sessions);
    const latest = (type) => list.find((e) => e.type === type);
    const flags = { amber: 'Soon', red: 'Overdue' };

    const pee = latest('pee');
    const peeCard = () => {
      if (!pee) return guestCard('💧 Last pee', '—', 'Nothing logged yet');
      const next = timeOf(pee) + limitFor('pee').amber * MIN_MS;
      // Let a sleeping puppy sleep.
      const status = napping ? '' : levelFor(limitFor('pee'), now - timeOf(pee));
      return guestCard('💧 Last pee', bigAgo(now - timeOf(pee)),
        napping ? 'Take him out when he wakes' : next > now ? `Next trip by ~${clock(next)}` : 'Time for a trip out',
        status, status === 'amber' ? 'Due' : flags[status]);
    };
    const poopCard = () => {
      const poop = latest('poop');
      if (!poop) return guestCard('💩 Last poop', '—', 'Nothing logged yet');
      const status = napping ? '' : levelFor(limitFor('poop'), now - timeOf(poop));
      return guestCard('💩 Last poop', bigAgo(now - timeOf(poop)), clockOrDate(timeOf(poop)), status, flags[status]);
    };
    const mealCard = () => {
      const meal = latest('meal');
      const { mealsPerDay } = guide();
      const had = today.filter((e) => e.type === 'meal').length;
      const sub = `${had} of ${mealsPerDay} today`;
      if (!meal) return guestCard('🍖 Last meal', '—', sub);
      const status = napping || had >= mealsPerDay ? '' : levelFor(limitFor('meal'), now - timeOf(meal));
      return guestCard('🍖 Last meal', bigAgo(now - timeOf(meal)), sub, status, flags[status]);
    };
    const sleepCard = () => {
      const last = sessions[sessions.length - 1];
      if (!last || wakeUnknown(last)) return guestCard('☀️ Sleep', 'Awake', 'Tap below when he falls asleep');
      const since = now - (napping ? last.start : last.end);
      const status = napping ? '' : levelFor(guide().awake, since);
      return guestCard(napping ? '😴 Asleep' : '☀️ Awake', duration(since),
        `since ${clockOrDate(napping ? last.start : last.end)}`, status, status === 'red' ? 'Overtired' : 'Nap soon');
    };
    mount($('guest-cards'), peeCard(), poopCard(), mealCard(), sleepCard());

    mount($('guest-buttons'),
      guestButton('pee', '💧', 'Pee', ''),
      guestButton('poop', '💩', 'Poop', ''),
      guestButton('meal', '🍖', 'Ate', ''),
      guestButton('accident', '⚠️', 'Accident', 'alert', () => $('guest-accident').showModal()),
      napping
        ? guestButton('sleep', '☀️', 'Woke up', 'wide')
        : guestButton('sleep', '😴', 'Fell asleep', 'wide'));
  }

  // ---------- start ----------

  function refresh() {
    if (document.visibilityState !== 'visible') return;
    render();
    sync();
  }

  function startOwner() {
    $('title').textContent = CONFIG.pupName;
    $('stay-form').addEventListener('submit', submitStay);
    $('stay-close').addEventListener('click', () => $('stay-sheet').close());
    $('stay-delete').addEventListener('click', cancelStay);
    $('stay-link').addEventListener('change', () => { $('stay-notes-row').hidden = !$('stay-link').checked; });
    $('open-settings').addEventListener('click', showSetup);
    $('sync-status').addEventListener('click', () => {
      if (isLocal() || syncError?.kind === 'auth') showSetup();
      else sync();
    });
    $('setup-form').addEventListener('submit', connect);
    $('setup-local').addEventListener('click', useLocal);
    $('setup-cancel').addEventListener('click', () => showHome());
    $('sheet-form').addEventListener('submit', submitSheet);
    $('sheet-delete').addEventListener('click', deleteFromSheet);
    $('sheet-close').addEventListener('click', () => $('sheet').close());
    $('sheet').addEventListener('click', (e) => { if (e.target === $('sheet')) $('sheet').close(); });
    $('export').addEventListener('click', exportCsv);
    $('potty-btn').addEventListener('click', () => openNew('potty'));
    $('open-add').addEventListener('click', openAddMenu);
    $('add-close').addEventListener('click', () => $('add-menu').close());
    $('add-menu').addEventListener('click', (e) => { if (e.target === $('add-menu')) $('add-menu').close(); });
    $('tabbar').addEventListener('click', (e) => {
      const tab = e.target.closest('[data-view]');
      if (!tab) return;
      // From Settings, any other tab leaves without saving, the same as Cancel.
      if ($('home').hidden) showHome(tab.dataset.view);
      else showView(tab.dataset.view);
    });
    if (settings) {
      showHome();
      sync();
    } else {
      showSetup();
    }
  }

  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('focus', refresh);
  window.addEventListener('online', refresh);
  setInterval(() => { if (document.visibilityState === 'visible') sync(); }, POLL_MS);
  setInterval(render, TICK_MS);

  // Following a link inside an open tab changes only the part after #, which doesn't
  // reload the page by itself.
  window.addEventListener('hashchange', () => {
    const next = new URLSearchParams(location.hash.slice(1));
    if (next.has('g') && (next.get('g') !== link.get('g') || next.get('s') !== link.get('s'))) location.reload();
  });

  if (isGuest) startGuest();
  else startOwner();

  // Only affects how fast the app opens; everything works without it.
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
