# Goose Metrics: UX redesign plan

Build plan for a UI-only redesign of the Goose Metrics puppy log. Written to be executed by another model, step by step. Line numbers refer to commit `b76b308` on branch `claude/goose-metrics-ux-improvements-5860d3`; check them before you edit.

## Goal

Two people (Max and Kara) log their puppy's pees, poops, meals, sleep, activity and weight on iPhones. Today the app is one long scroll. After this work:

1. **Tapping a status card logs that event.** The separate grid of log buttons goes away, replaced by a **＋ menu**. The **Potty: pee + poop** combo button stays on the main screen.
2. **Tabs instead of one scroll:** **Now · History · ＋ · Trends**.
3. **A Trends tab** with useful patterns (nap timing and length, potty timing, accidents over time, meals, activity), with **weight at the top of Trends**.

## Hard constraints (read first)

The app is already installed on two phones and connected to a Google Sheet. **Nothing may force either person to set the app up again.**

- **Do not edit `apps-script/Code.gs`.** Changing it means a manual redeploy in Google.
- **Do not change the Sheet's columns** (`COLUMNS` in `app.js:15`), the event `type` keys in `config.js` (`pee`, `poop`, `meal`, `sleep_start`, `wake`, `walk`, `play`, `training`, `weight`), or the values written to `detail` (`outside` / `inside`, `crate` / `nap`).
- **Do not rename or reshape `localStorage` keys** (`goose.settings`, `goose.cache`, `goose.queue`, `goose.lastSync`, `goose.noNightBreaks`). New keys are fine.
- **Do not change the sync logic** (`sync`, `syncOnce`, `api`, `saveEvents`, `upsert`, `visibleEvents`).
- **Do not change the URL**, `manifest.webmanifest`'s `start_url` / `scope`, or the icons.
- **No libraries, frameworks or build step.** It's plain JS. The page's Content-Security-Policy (`index.html:6`) is `default-src 'self'`, so no CDN, no inline `<script>`, and **no `style="…"` attributes** (they're blocked). Set dynamic sizes through the DOM instead, e.g. `el.style.width = '40%'`, as `sleepBattery` does at `app.js:380`. SVG geometry attributes (`x`, `width`, `cx`…) are fine.
- **Never put data in HTML strings.** Build all DOM with the `h()` helper (`app.js:300`), which inserts text as text nodes.
- The repo is **public** on GitHub. Never commit the web-app URL, the key, or real log data.

## How the code works (what you need to know)

- `app.js` is one IIFE. `render()` (`app.js:647`) redraws everything from `visibleEvents()` (newest first) and `sleepSessions(list)` (oldest first, inferred: any non-sleep event after `sleep_start` ends the session, except night potty breaks).
- `render()` runs after every save and sync, and every 30 s (`TICK_MS`).
- **`mount(container, ...nodes)`** (`app.js:312`) swaps a container's children **only if the resulting `innerHTML` differs**. So when nothing visible changed, the *old* nodes stay, with their *old* event listeners. Any value a click handler needs that can change without the markup changing must be read at click time, or also be put in a `data-` attribute so that a change forces a swap (see the nudge at `app.js:503`).
- **`card({...})`** (`app.js:352`) builds a status card. `renderCards` (`app.js:392`) builds the six cards.
- **`openNew(kind, at)`** (`app.js:665`) opens the logging sheet (`<dialog id="sheet">`). `kind` is a type key, or `'potty'` (pee + poop saved together), or `'sleep'` (the sheet decides asleep vs woke up). **`openSheet(draft)`** (`app.js:705`) builds the fields from `draft.type` / `draft.kind`. `submitSheet` (`app.js:815`) saves; `kind === 'potty'` saves two events.
- The Sheet's `list` action returns events from the last `days` days, **plus every weigh-in and every accident (`detail: inside`) ever logged.** So `visibleEvents()` can hold accidents and weigh-ins far older than the window. Anything that counts per day or per week must cut to its own window.
- `sw.js` serves the cached app first and refreshes it in the background, so phones show a new version **the second time** the app is opened. The cache name must be bumped for each release.

## Step 0: Config (one line)

In `config.js`:

- `historyDays: 14` → `historyDays: 28`. Update the comment: four whole weeks, for week-over-week trends.
- Update the `types` comment ("Order here is the order of the log buttons") to say it's the order of the buttons in the ＋ menu.

This needs no server change: the app already sends `days: CONFIG.historyDays` (`app.js:156`) and `Code.gs` accepts any number.

---

## Phase 1: Tappable cards, ＋ menu, tabs, History

### 1.1 Markup (`index.html`)

Restructure `<main id="home">`. Keep the topbar (title, age, sync status, settings button) above the tabs and visible on every tab.

```html
<main id="home" hidden>
  <header class="topbar">…unchanged…</header>

  <section id="view-now" class="view" aria-label="Now">
    <section id="nudge" aria-label="Reminders"></section>
    <section id="cards" class="cards" aria-label="Time since"></section>
    <div id="potty-row"></div>          <!-- the big pee + poop button -->
  </section>

  <section id="view-history" class="view" aria-labelledby="history-heading" hidden>
    <h2 id="history-heading">History</h2>
    <div id="history-filter"></div>
    <div id="feed"></div>
    <footer class="footer">
      <button type="button" id="export" class="link-btn">Export CSV</button>
    </footer>
  </section>

  <section id="view-trends" class="view" aria-labelledby="trends-heading" hidden>
    <h2 id="trends-heading">Trends</h2>
    <section aria-labelledby="weight-heading">
      <h3 id="weight-heading">Weight</h3>
      <div id="weight" class="panel"></div>
    </section>
    <div id="trends"></div>
  </section>
</main>

<nav id="tabbar" class="tabbar" aria-label="Sections" hidden>
  <button type="button" data-view="now">…icon… <span>Now</span></button>
  <button type="button" data-view="history">… <span>History</span></button>
  <button type="button" id="open-add" class="tab-add" aria-label="Log something">＋</button>
  <button type="button" data-view="trends">… <span>Trends</span></button>
</nav>

<dialog id="add-menu" aria-labelledby="add-title">
  <div class="sheet-head">
    <h2 id="add-title">Log</h2>
    <button type="button" id="add-close" class="icon-btn" aria-label="Close">✕</button>
  </div>
  <div id="add-grid" class="quick"></div>
</dialog>
```

- Remove the old "Log" section (`#quick`) and the old Today/Weight sections. Their content moves as above.
- The tab bar is outside `<main>` so it can be `position: fixed`. Show it in `showHome()` and hide it in `showSetup()`.
- Tab icons: use emoji or simple text (🏠 / 📋 / 📈). No icon font, no external SVGs needed.
- Mark the active tab with `aria-current="page"`.

### 1.2 Styles (`styles.css`)

- `.tabbar`: `position: fixed; left: 0; right: 0; bottom: 0;` with a 4-column grid, background `var(--bg)`, a top border `var(--line)`, and `padding-bottom: env(safe-area-inset-bottom)` (the viewport already has `viewport-fit=cover`). Each button is at least 56px tall. Active tab is `var(--text)`; inactive is `var(--muted)`.
- `.tab-add`: a round accent button (`var(--accent)`), ~52px, raised slightly above the bar. It's the most obvious control.
- `main#home` gets `padding-bottom` of tab-bar height + safe area, so the last content isn't hidden behind the bar.
- **Tappable cards:** cards become `<button>` elements (see 1.4). Reset button styles so they look exactly like today's cards: `text-align: left; width: 100%; display: block; font: inherit; color: inherit`. Keep the amber/red backgrounds. Add a small "＋" in the top-right of `.card-label` (e.g. a `.card-add` span, `var(--muted)`, `aria-hidden`). Add `:active` feedback (the global `button:active { opacity: .7 }` already does this).
- Inside a `<button>`, use `<span>`s with `display: block` instead of `<div>`s (buttons may only contain phrasing content).
- `#add-menu` reuses the `#sheet` dialog styles (bottom sheet). Give the shared rules a selector for both, rather than copying them.
- The potty combo button on Now: full width, styled like today's `.quick .combo`.

### 1.3 Tab switching (`app.js`)

Add a small view controller near `render()`:

```js
const VIEWS = ['now', 'history', 'trends'];
let view = 'now';

function showView(name, { scroll = true } = {}) {
  view = VIEWS.includes(name) ? name : 'now';
  VIEWS.forEach((v) => { $(`view-${v}`).hidden = v !== view; });
  document.querySelectorAll('#tabbar [data-view]').forEach((b) => {
    if (b.dataset.view === view) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  history.replaceState(null, '', view === 'now' ? location.pathname : `#${view}`);
  if (scroll) window.scrollTo(0, 0);
  render();
}
```

- Wire the tab buttons once at start-up: `$('tabbar').addEventListener('click', …)` reading `e.target.closest('[data-view]')`.
- Use `replaceState`, not `pushState`. The installed app has no back button, and a stack of tab entries would serve no purpose.
- **The app always opens on Now.** Don't restore a tab from the hash at launch (a reopened app should show the status cards first).
- **`render()` draws only the visible tab:**
  - Always: age, `renderStatus()`.
  - Now: `renderNudge`, `renderCards`, `renderPottyRow`.
  - History: `renderHistory`.
  - Trends: `renderWeight`, `renderTrends`.

  `sleepSessions(list)` is cheap; compute it once per `render()`.

### 1.4 Tappable cards

Change `card()` to accept `kind` (and optionally `label` text for accessibility). When `kind` is set, render a `<button type="button" class="card …" data-kind="…" aria-label="Log …">` whose click calls `openNew(kind)`. Otherwise keep the `<article>`.

The handler must not capture anything that changes over time: `openNew('sleep')` already decides asleep vs woke up when it's called (`app.js:668`), so a closure over `kind` alone is safe with `mount()`.

| Card | `kind` | Opens |
|---|---|---|
| 💧 Last pee (including "Nothing logged yet") | `pee` | Pee, Outside preselected |
| 💩 Last poop | `poop` | Poop, Outside preselected |
| 🏠 Accident-free | `accident` | **new:** "Log accident" (see 1.5) |
| 🍖 Last meal | `meal` | Meal, last amount preselected (existing behaviour) |
| 🦮 Walk / play | `activity` | **new:** Walk / Play / Training picker (see 1.5) |
| 😴 / ☀️ Sleep | `sleep` | Woke up if napping, otherwise Fell asleep (existing) |

`nothingYet()` cards must be tappable too, with the same `kind`.

### 1.5 New sheet kinds: `accident` and `activity`

In `openNew`:

- **`accident`:** `type: 'pee'`, `detail: 'inside'`. In `openSheet`, when `kind === 'accident'`, show a **What** choice (`[['pee','Pee'],['poop','Poop']]`) that sets `draft.type`, *and* the existing Where choice (Inside preselected, Outside still selectable). Title: "Log accident". It saves **one** event. Toast: `Logged pee inside` / `Logged poop inside`.
- **`activity`:** `type` = the type of the most recent `walk` / `play` / `training` event, or `'walk'` if none. Show a **What** choice (`Walk` / `Play` / `Training`) at the top. Switching type must rebuild the fields (Training shows Skill; all three show Minutes). The simplest way: on change, call `openSheet({ ...draft, type: v, detail: '' })` to rebuild the body.
  - **Guard `showModal()`**: only call it if `!$('sheet').open` (calling it on an open dialog can throw in older Safari).
  - Keep `draft.offset` / `draft.time` / `draft.who` / `draft.notes` across the rebuild.

`openEdit` is unchanged: editing an existing walk shows the walk sheet without the picker, as it does today. `submitSheet` needs no change beyond the toast label, since both kinds save `[build(type)]`.

### 1.6 ＋ menu

- `$('open-add')` opens `<dialog id="add-menu">` with `showModal()`.
- `#add-grid` holds, in this order:
  - **Potty: pee + poop** (wide, `kind: 'potty'`) first;
  - then one button per `CONFIG.types` key, skipping `wake`. `sleep_start` becomes one Sleep button that reads "Woke up" with ☀️ while he's napping, otherwise "Sleep" with 😴 (move this logic over from `renderQuick`, `app.js:522`, then delete `renderQuick`);
  - plus **Accident** (`kind: 'accident'`, ⚠️).
- Tapping a button closes the menu **first**, then calls `openNew(kind)`. Don't stack two modal dialogs.
- Build the grid when the menu opens (not in `render()`), so the Sleep/Woke label is always current.
- Close on ✕, on a backdrop tap (copy the `#sheet` backdrop handler, `app.js:1038`), and on Escape (the browser default for `<dialog>`).

### 1.7 Potty row on Now

`renderPottyRow()`: `mount($('potty-row'), …)` a single full-width button, "💧💩 Potty: pee + poop outside", `data-kind="potty"`, calling `openNew('potty')`.

### 1.8 History tab

Replace `renderFeed` with `renderHistory(list, sessions)`:

- **Window:** only events from local midnight `CONFIG.historyDays - 1` days ago through now. This drops the all-time accidents and weigh-ins the Sheet also sends.
- **Grouped by day, newest first.** Headings: "Today", "Yesterday", then `Thu, Dec 10` (`toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })`).
- **A summary line under each heading** (`.day-summary`, muted, 13px), e.g. `6 pees · 2 poops · 1 inside · 3 meals · 14h 20m sleep · 35 min active`:
  - Leave out any zero part, except "0 inside" (good news worth seeing) on a day that has potty events.
  - Sleep = `sleptBetween(sessions, dayStart, dayEnd)`. For today, use `Date.now()` as the end and write "so far".
- **Filter chips** above the list, using `choices()` with `className: 'chips'`: All · Potty · Sleep · Food · Activity.
  - Potty = `pee` / `poop`; Sleep = `sleep_start` / `wake`; Food = `meal`; Activity = `walk` / `play` / `training`; weigh-ins only show under All.
  - Keep the selection in a module variable (`historyFilter`), not in storage.
  - Day summaries always describe the whole day, whatever the filter. Hide days with no matching rows.
- **Paging:** render the first 7 days. If there are more, end with a "Show earlier days" button that adds 7 more (module variable `historyShown`, reset to 7 when the tab is opened; not to be confused with `CONFIG.historyDays`). This keeps the 30-second re-render cheap.
- Rows stay exactly as today (`row()` in `renderFeed`, `app.js:555`): tap to edit.
- Empty state: "Nothing logged in the last 28 days." (use `CONFIG.historyDays`).

### 1.9 Release housekeeping

- `sw.js`: `CACHE = 'goose-shell-v4'`. `SHELL` stays the same unless you add files.
- Delete dead code: `renderQuick`, `renderFeed`, and the CSS for `.quick` *if* `#add-grid` no longer uses it (it can reuse it).

### Phase 1 acceptance checks

- [ ] Opening the app shows the Now tab: nudge (when due), six cards and the potty button. No log-button grid.
- [ ] Each card opens the right sheet (table in 1.4). Closing it without saving changes nothing.
- [ ] Sleep card: when awake, it opens "Fell asleep"; when napping, it opens "Woke up". Check it again 30+ seconds after the state changed, with no reload, to catch stale `mount()` listeners.
- [ ] The Accident-free card logs one inside pee or poop, and the accident-free timer resets.
- [ ] The Walk/play card: switching Walk → Training shows Skill; the time and note you'd entered survive the switch.
- [ ] ＋ opens the menu; every button opens the right sheet, and the menu is closed underneath.
- [ ] The potty combo saves two events (pee + poop), and Undo removes both.
- [ ] Tabs switch without a reload; the active tab is marked; the page scrolls to the top.
- [ ] Nothing is hidden behind the tab bar, including on an iPhone with a home indicator.
- [ ] History shows up to 28 days, with summaries, filters and paging. Tapping a row edits it.
- [ ] Export CSV still works from History.
- [ ] Settings (⚙︎) still opens setup; Cancel returns to Now; the tab bar is hidden on the setup screen.
- [ ] No errors in the console; dark mode looks right.

---

## Phase 2: Trends tab

New section in `app.js`: `// ---------- trends ----------`. All metrics are **pure functions of `(list, sessions, now)`**, computed fresh from the log and never saved (same principle as `sleepSessions`).

### 2.1 Shared rules

- **Days** are local calendar days (midnight to midnight).
- **"Recent" = the last 7 complete days** (yesterday and the 6 before), so a half-logged today doesn't drag averages down. Trend charts show 4 weeks.
- **A day counts as logged** if it has ≥ 5 non-weight events. Per-day averages divide by logged days only, not calendar days.
- **Show a metric only with enough data:** ≥ 3 logged days in its window. Otherwise show the block's title with muted text: "Needs 2 more days of logging". Never show a number computed from 0 or 1 samples.
- **Use the median for durations and gaps, not the mean.** One forgotten "woke up" makes a 9-hour "nap", and a mean would be badly skewed by it. Also drop gaps longer than 6 h as missed logging.
- **Average clock times across midnight correctly** (bedtime 23:30 and 00:30 must average to 00:00, not noon). Convert to minutes since noon, average, convert back.
- **Lead every block with one plain-English sentence**, e.g. *"Usually ready for a nap after about 1h 10m awake."* Put the chart under it. Format durations with the existing `duration()` and clock times with `clock()`.
- Only compute when the Trends tab is visible. Cache the result keyed on `list.length`, `lastSync`, `queue.length` and today's `dateStamp`, so the 30-second tick doesn't recompute it.

### 2.2 Charts (hand-rolled, no library)

Write two or three small helpers and reuse them. Follow `sparkline()` (`app.js:580`) for SVG: `createElementNS`, a `viewBox`, `preserveAspectRatio`, `vector-effect: non-scaling-stroke`, colours from CSS classes / `currentColor`, and an `aria-label` that states the data in words.

- **`bars(values, { labels, max, band })`**: vertical bars, for daily and weekly counts. `band` = an optional shaded `[low, high]` range (the sleep guide). Label every bar only if there are ≤ 7; otherwise label the first, middle and last.
- **`hourHistogram(times)`**: 24 one-hour buckets, with labels at 12a / 6a / 12p / 6p.
- **`timeline(days)`**: see 2.3.

Colours: add CSS variables for chart series that work in both light and dark mode (pee: blue, poop: brown, meal: green or orange, accident: the existing red, sleep: muted indigo or grey). Check contrast against `var(--card)` in both modes.

### 2.3 Blocks, in order

**1. Weight** (top of the tab; move the existing `renderWeight` here)

- Latest weight and the change since the previous weigh-in (existing).
- **Average gain per week:** a least-squares slope over weigh-ins in the last 28 days, × 7 days. Show it only with ≥ 2 weigh-ins at least 5 days apart: "Gaining ~0.9 lb a week".
- A bigger chart: the existing sparkline at ~120px tall, with the first and last date and the min and max weight labelled. Use **all** weigh-ins (the Sheet sends all of them).
- The full list of weigh-ins, newest first, each tappable to edit (existing; show all instead of 5, inside a scroll-limited or "Show all" list).

**2. Daily timeline**: the overview chart.

- One row per day for the last 7 days, today on top, x-axis 00:00–24:00 (labels 12a, 6a, 12p, 6p, 12a).
- Shaded bars for sleep: each session clipped to that day (overnight sessions split across two rows), with gaps for night breaks.
- Markers: 💧 pee (blue dot), 💩 poop (brown dot), 🍖 meal (a tick or square), accidents as red dots with a ring. Small legend underneath.
- Row label: weekday (`Mon`). ~22px per row.

**3. Naps** (daytime sessions: `!session.overnight` and `end !== null`)

- Sentence: *"About 4 naps a day, usually 1h 15m long."*
- Naps per logged day (mean), median nap length, longest nap in the last 7 days.
- **Awake window:** the time from the end of one session to the start of the next, when both are daytime (not `isNightHour`), dropping gaps > 6 h. Report the median: *"Usually ready for a nap after about 1h 10m awake."* Compare it with `guide().awake.amber` for his age in a muted sub-line.
- Chart: `hourHistogram` of nap start times over the last 14 days ("When he naps").

**4. Nights** (`session.overnight` and `end !== null`)

- Median bedtime (`start`) and wake-up time (`end`), averaged across midnight correctly (2.1).
- Night breaks per night (mean of `nightBreaks.length`).
- **Longest stretch:** the median over nights of the longest gap in `[start, ...nightBreaks, end]`. This is the number to watch as he learns to hold it.
- Chart: `bars` of the longest stretch per night, last 14 nights.

**5. Total sleep**

- `sleptBetween` per day for the last 28 complete days. `bars` with `band: guide().sleepHours`.
- Sentence: *"Averaging 17h 30m a day over the last week (guide for 11 weeks: 18–20h)."*

**6. Potty**

- Pees and poops per logged day (last 7 days), each with a 4-week trend (weekly mean per logged day).
- **Time between pees:** the median gap between consecutive pees when both are daytime (not `isNightHour`) and on the same day, dropping gaps > 6 h.
- **After triggers.** For each trigger in the last 14 days, look for the first matching event after it, within a limit:
  - Waking (any daytime session `end`, **plus** each overnight session's `end`) → pee within 30 min. **Note:** `sleepSessions` often ends a session *with* the pee (`session.endEvent.type === 'pee'`). Count that as a pee at 0 minutes.
  - Meal → poop within 90 min.
  - `play` / `walk` / `training` → pee within 30 min.

  Report, e.g., *"Poops about 25 min after a meal (11 of 14 meals)"* and *"Pees within 30 min of waking 90% of the time."* Show the median lag only when ≥ 5 matches are found.
- Chart: `hourHistogram` of poop times over the last 14 days ("When he poops"). Optionally the same for pees.

**7. Accidents** (**only events inside the window**, since the Sheet sends every accident ever)

- Accidents per week for the last 4 weeks, as `bars` with the week starting Monday. Label it "this week" / "last week" / dates.
- Inside rate over the last 7 days: inside ÷ all potty events, as a %.
- `hourHistogram` of accident times over the last 28 days.
- **Time since the last outside pee before each accident** (median): *"Accidents happen about 2h 40m after his last outside pee."* This suggests how often to take him out.
- If there are no accidents in the window: a single positive line, no charts.

**8. Meals**

- Median time of the 1st, 2nd and 3rd meal of the day (sort each day's meals; up to `CONFIG.mealsPerDay`): *"Meals around 7:05, 12:10 and 5:20."*
- Food per day: parse `detail` amounts like `1/2 cup`, `3/4 cup`, `1 cup`, `1 1/4 cup` into cups. Skip any day that has an unparseable amount, and say so in a sub-line. `bars` over 14 days.

**9. Activity and training**

- Activity minutes per day (walk + play + training `duration_min`), `bars` over 14 days, against the per-session guide from `exerciseMinPerMonthOfAge`.
- Training sessions per skill in the last 7 days (group by `detail`, case-insensitive), as a short list with counts, most first.

### Phase 2 acceptance checks

- [ ] With fewer than 3 logged days, every block shows "Needs N more days of logging" and no numbers.
- [ ] With the seed data (below), every block shows sensible values; the timeline shows naps around 9–10, 14–15 and 19–20, and a night from ~22:30 to ~06:30 with a break around 02:30.
- [ ] Bedtime averages correctly across midnight. Test with bedtimes 23:30 and 00:30, which should give about 00:00.
- [ ] Accident counts include only the last 4 weeks, even when older accidents exist in the cache.
- [ ] A forgotten wake-up (a 9-hour "nap") doesn't move the median nap length much.
- [ ] Switching tabs back and forth doesn't recompute trends (check with a `console.count` during development, then remove it).
- [ ] Charts are readable in light and dark mode, and each has a meaningful `aria-label`.
- [ ] Weight shows at the top, with gain per week once there are ≥ 2 weigh-ins 5+ days apart; tapping a weigh-in opens it for editing.

---

## Testing locally

**Never test against the real Sheet,** and never paste the seed script into the installed app on a phone: it overwrites the phone's local log.

1. The project lives in a Google Drive folder. The Browser pane's `preview_start` dev server **can't read it** (macOS permission error). Serve it from a background shell command instead, on a port not used before (earlier origins keep old test data):

   ```bash
   python3 -m http.server 8743 --bind 127.0.0.1
   ```

   Run that from the worktree root, then open `http://127.0.0.1:8743/` in the Browser pane. The service worker may fail to register in the pane; that's expected and harmless.
2. On the setup screen, pick a person and tap **Try it on this phone only** (local mode, no Sheet).
3. Load 28 days of fake data by running this in the page (e.g. with the browser JavaScript tool). It reloads the page when done:

```js
(() => {
  const pad = (n) => String(n).padStart(2, '0');
  const iso = (ms) => {
    const d = new Date(ms);
    const o = -d.getTimezoneOffset();
    const a = Math.abs(o);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:00${o < 0 ? '-' : '+'}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
  };
  const now = Date.now();
  const H = 3600e3;
  const M = 60e3;
  const jitter = () => (Math.random() * 16 - 8) * M;
  const events = [];
  let n = 0;
  const add = (ms, type, extra = {}) => {
    if (ms > now) return;
    events.push({
      id: `seed-${n++}`, timestamp_iso: iso(ms), created_at: iso(ms), type,
      detail: '', duration_min: '', weight_lb: '', who: n % 2 ? 'Max' : 'Kara',
      notes: '', deleted: false, ...extra,
    });
  };
  for (let d = 27; d >= 0; d--) {
    const day = new Date(now);
    day.setHours(0, 0, 0, 0);
    day.setDate(day.getDate() - d);
    const t = day.getTime();
    const accidentOdds = 0.15 * (d / 27); // fewer accidents as the weeks go on
    const where = () => (Math.random() < accidentOdds ? 'inside' : 'outside');
    add(t + 2.5 * H + jitter(), 'pee', { detail: 'outside' });   // night break
    add(t + 6.5 * H + jitter(), 'pee', { detail: 'outside' });   // morning: ends the night
    for (const hour of [7, 12, 17]) {
      add(t + hour * H + jitter(), 'meal', { detail: '1/2 cup' });
      add(t + hour * H + 25 * M + jitter(), 'poop', { detail: where() });
    }
    for (const hour of [8, 10.5, 13, 15.5, 18, 20.5]) add(t + hour * H + jitter(), 'pee', { detail: where() });
    for (const hour of [9, 14, 19]) {
      add(t + hour * H + jitter(), 'sleep_start', { detail: 'crate' });
      add(t + (hour + 1.2) * H + jitter(), 'wake');
    }
    add(t + 11 * H, 'walk', { duration_min: 15 });
    add(t + 16 * H, 'play', { duration_min: 10 });
    add(t + 16.5 * H, 'training', { detail: ['Sit', 'Name', 'Come'][d % 3], duration_min: 5 });
    add(t + 22.5 * H + jitter(), 'pee', { detail: 'outside' });
    add(t + 22.75 * H, 'sleep_start', { detail: 'crate' });
    if (d % 4 === 0) add(t + 9.5 * H, 'weight', { weight_lb: (18 - d * 0.25).toFixed(1) });
  }
  localStorage.setItem('goose.cache', JSON.stringify(events));
  localStorage.setItem('goose.queue', '[]');
  localStorage.setItem('goose.settings', JSON.stringify({ person: 'Max', url: '', key: '' }));
  location.reload();
})();
```

4. Go through the acceptance checks for the phase. Use the browser pane's mobile preset (375×812) for layout. Check the console for errors, and check dark mode.
5. Stop the server when done.

## Shipping

- Work on the current branch. Commit each phase separately, with a clear message. The repo uses a repo-local git identity (`MaximumPwr` with GitHub's no-reply email): don't change the git config.
- **Don't push to `main` or open a PR without Max's OK.** Pushing to `main` publishes straight to both phones through GitHub Pages.
- After it's published, each phone shows the new version the second time the app is opened. No setup is needed on either phone.

## Out of scope

- Any change to `Code.gs`, the Sheet, or the sync protocol.
- New event types, push notifications, or sharing beyond Export CSV.
- Swipe gestures between tabs.
