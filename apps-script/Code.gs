/**
 * Goose Metrics: the Google Sheet side. Paste into Extensions → Apps Script.
 *
 * Needs a Script Property named KEY (Project Settings → Script properties).
 * After editing this file: Deploy → Manage deployments → edit → New version.
 *
 * Every request is a POST with a JSON body: { key, action, ... }
 *   list  { days }    recent events, plus every weigh-in and every accident inside
 *   save  { events }  add or update by id (deleting = saving with deleted: true)
 *   csv   {}          every event that isn't deleted, as CSV text
 */

const SHEET_NAME = 'Events';
const HEADERS = ['id', 'timestamp_iso', 'date', 'time', 'type', 'detail',
  'duration_min', 'weight_lb', 'who', 'notes', 'created_at', 'deleted'];
// Kept as plain text so Sheets doesn't reformat dates, times or "1/2".
const TEXT_COLUMNS = ['id', 'timestamp_iso', 'date', 'time', 'type', 'detail', 'who', 'notes', 'created_at'];
const ISO_PATTERN = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)(?::\d\d(?:\.\d+)?)?([+-]\d\d:\d\d|Z)$/;

/** Run once from the editor: creates the tab and triggers Google's permission prompt. */
function setup() {
  getSheet_();
}

/** Opening the URL in a browser just confirms the deployment is alive. No data. */
function doGet() {
  return json_({ ok: true, service: 'goose-metrics' });
}

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    const secret = PropertiesService.getScriptProperties().getProperty('KEY');
    if (!secret) return json_({ ok: false, error: 'the KEY script property is not set' });
    if (body.key !== secret) return json_({ ok: false, error: 'unauthorized' });

    return json_(withLock_(() => {
      switch (body.action) {
        case 'list':
          return { ok: true, events: readEvents_(Number(body.days) || 14) };
        case 'save':
          return Object.assign({ ok: true }, saveEvents_(body.events || []));
        case 'csv':
          return { ok: true, csv: toCsv_(readEvents_(Infinity)) };
        default:
          return { ok: false, error: 'unknown action' };
      }
    }));
  } catch (error) {
    console.error(error);
    return json_({ ok: false, error: String(error.message || error) });
  }
}

function json_(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

/** One request at a time, so two phones can't write the same row. */
function withLock_(work) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const result = work();
    SpreadsheetApp.flush(); // finish writing before the next request gets in
    return result;
  } finally {
    lock.releaseLock();
  }
}

function getSheet_() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = book.getSheetByName(SHEET_NAME) || book.insertSheet(SHEET_NAME);
  const header = readHeader_(sheet);
  const missing = HEADERS.filter((name) => header.indexOf(name) === -1);
  if (missing.length) {
    sheet.getRange(1, header.length + 1, 1, missing.length).setValues([missing]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/** Columns are found by name, so you can reorder them or add your own. */
function readHeader_(sheet) {
  if (sheet.getLastColumn() === 0) return [];
  return sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0].map((name) => name.trim());
}

function readRows_(sheet) {
  const values = sheet.getDataRange().getDisplayValues();
  const header = values[0].map((name) => name.trim());
  const rows = values.slice(1).map((cells, i) => {
    const record = {};
    header.forEach((name, c) => { record[name] = cells[c]; });
    return { number: i + 2, record: record };
  });
  return { header: header, rows: rows };
}

function writeCell_(sheet, header, rowNumber, name, value) {
  const cell = sheet.getRange(rowNumber, header.indexOf(name) + 1);
  if (TEXT_COLUMNS.indexOf(name) !== -1) cell.setNumberFormat('@');
  cell.setValue(value);
}

function saveEvents_(events) {
  const sheet = getSheet_();
  const table = readRows_(sheet);
  const rowById = {};
  table.rows.forEach((row) => { if (row.record.id) rowById[row.record.id] = row.number; });

  // Read the sheet's size once: reading between writes forces Sheets to flush each one.
  let last = sheet.getLastRow();
  let capacity = sheet.getMaxRows();
  const saved = [];
  const rejected = [];
  events.forEach((event) => {
    const problem = validate_(event);
    if (problem) {
      rejected.push({ id: event && event.id, error: problem });
      return;
    }
    const parts = ISO_PATTERN.exec(event.timestamp_iso);
    const record = {
      id: event.id,
      timestamp_iso: event.timestamp_iso,
      date: parts[1],
      time: parts[2],
      type: event.type,
      detail: text_(event.detail),
      duration_min: number_(event.duration_min),
      weight_lb: number_(event.weight_lb),
      who: text_(event.who),
      notes: text_(event.notes),
      created_at: text_(event.created_at) || new Date().toISOString(),
      deleted: event.deleted === true,
    };

    let rowNumber = rowById[event.id];
    const isNew = !rowNumber;
    if (isNew) {
      if (last >= capacity) {
        sheet.insertRowsAfter(capacity, 500);
        capacity += 500;
      }
      rowNumber = ++last;
      rowById[event.id] = rowNumber;
    }
    HEADERS.forEach((name) => {
      if (name === 'created_at' && !isNew) return; // keep when it was first logged
      writeCell_(sheet, table.header, rowNumber, name, record[name]);
    });
    saved.push(event.id);
  });
  return { saved: saved, rejected: rejected };
}

function validate_(event) {
  // typeof first: a regex would read a missing value as the text "undefined".
  if (!event || typeof event.id !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(event.id)) return 'bad id';
  if (typeof event.type !== 'string' || !/^[a-z][a-z0-9_]{0,29}$/.test(event.type)) return 'bad type';
  if (!ISO_PATTERN.test(event.timestamp_iso) || isNaN(Date.parse(event.timestamp_iso))) return 'bad timestamp';
  return '';
}

/** Strings only, and never a live formula. */
function text_(value) {
  const text = String(value === undefined || value === null ? '' : value).slice(0, 500);
  return text.charAt(0) === '=' ? "'" + text : text;
}

function number_(value) {
  if (value === '' || value === null || value === undefined) return '';
  const number = Number(value);
  return isFinite(number) ? number : '';
}

/**
 * Reads events, and tidies hand edits as it goes: gives hand-added rows an id,
 * and brings timestamp_iso in line when the date or time column was changed.
 */
function readEvents_(days) {
  const sheet = getSheet_();
  const table = readRows_(sheet);
  const zone = SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone();
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const seen = {};
  const events = [];

  table.rows.forEach((row) => {
    const record = row.record;
    const type = record.type.trim().toLowerCase().replace(/\s+/g, '_');
    if (!type || record.deleted.trim().toUpperCase() === 'TRUE') return;

    const timestamp = resolveTimestamp_(record, zone);
    if (!timestamp) return;
    if (timestamp !== record.timestamp_iso) {
      writeCell_(sheet, table.header, row.number, 'timestamp_iso', timestamp);
    }

    let id = record.id.trim();
    if (!id || seen[id]) { // a new or copy-pasted row
      id = Utilities.getUuid();
      writeCell_(sheet, table.header, row.number, 'id', id);
    }
    seen[id] = true;

    // Weigh-ins and accidents go back all-time, for the weight chart and the accident-free timer.
    const accident = (type === 'pee' || type === 'poop')
      && String(record.detail).trim().toLowerCase() === 'inside';
    if (type !== 'weight' && !accident && Date.parse(timestamp) < cutoff) return;
    events.push({
      id: id,
      timestamp_iso: timestamp,
      type: type,
      detail: record.detail,
      duration_min: number_(record.duration_min),
      weight_lb: number_(record.weight_lb),
      who: record.who,
      notes: record.notes,
      created_at: record.created_at,
      deleted: false,
    });
  });
  return events;
}

/** The date and time columns are what people edit, so they win over timestamp_iso. */
function resolveTimestamp_(record, zone) {
  const stored = record.timestamp_iso.trim();
  const parts = ISO_PATTERN.exec(stored);
  const date = parseDate_(record.date) || (parts && parts[1]);
  const time = parseTime_(record.time) || (parts && parts[2]);
  if (!date || !time) return '';
  if (parts && parts[1] === date && parts[2] === time) return stored;
  if (parts) return date + 'T' + time + ':00' + parts[3];
  const local = Utilities.parseDate(date + ' ' + time, zone, 'yyyy-MM-dd HH:mm');
  return Utilities.formatDate(local, zone, "yyyy-MM-dd'T'HH:mm:ssXXX");
}

/** Accepts 2026-12-07 or 12/7/2026. */
function parseDate_(value) {
  const text = String(value || '').trim();
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (match) return match[1] + '-' + pad_(match[2]) + '-' + pad_(match[3]);
  match = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(text);
  if (!match) return '';
  const year = match[3].length === 2 ? '20' + match[3] : match[3];
  return year + '-' + pad_(match[1]) + '-' + pad_(match[2]);
}

/** Accepts 14:05, 2:05 PM or 2pm. */
function parseTime_(value) {
  const match = /^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(?:([ap])\.?m?\.?)?$/i.exec(String(value || '').trim());
  if (!match || (match[2] === undefined && !match[3])) return '';
  let hour = Number(match[1]);
  if (match[3]) hour = (hour % 12) + (match[3].toLowerCase() === 'p' ? 12 : 0);
  const minute = Number(match[2] || 0);
  return hour < 24 && minute < 60 ? pad_(hour) + ':' + pad_(minute) : '';
}

function pad_(value) {
  return ('0' + value).slice(-2);
}

function toCsv_(events) {
  const cell = (value) => {
    const text = String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  const lines = events
    .sort((a, b) => Date.parse(a.timestamp_iso) - Date.parse(b.timestamp_iso))
    .map((event) => {
      const parts = ISO_PATTERN.exec(event.timestamp_iso);
      const full = Object.assign({}, event, { date: parts[1], time: parts[2], deleted: 'FALSE' });
      return HEADERS.map((name) => cell(full[name])).join(',');
    });
  return [HEADERS.join(',')].concat(lines).join('\r\n');
}
