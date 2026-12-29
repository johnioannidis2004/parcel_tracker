import { Globe, angleBetween, toVector } from './globe.js';
import { combobox } from './combobox.js';
import { findPlace, suggestPlaces } from './places.js';
import { buildSamples } from './samples.js';
import { isLinked, readLink, saveLink, sync } from './daybook.js';
import {
  STATUSES, addNumber, askCarrier, checkKey, fetchParcels, getKey, isBehind, keepNews, listAccount, loadCarriers, readResult,
  setKey, statusOf,
} from './tracking.js';

const STORE = 'parcel-globe.parcels.v1';
const REFRESH_EVERY = 15 * 60e3;
const NEW_PARCEL_CHECKS = [5e3, 15e3, 30e3, 60e3, 120e3, 300e3]; // a fresh number takes a while to fill in

const $ = (id) => document.getElementById(id);

/* ---------- small helpers ---------- */

const SVG_TAGS = new Set(['svg', 'use', 'line', 'circle', 'rect', 'path']);

function h(tag, props = {}, ...children) {
  const el = SVG_TAGS.has(tag) ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) el.addEventListener(name.slice(2), value);
    else el.setAttribute(name, value === true ? '' : value);
  }
  el.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return el;
}

const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
const icon = (name) => h('svg', { class: 'icon', 'aria-hidden': 'true' }, h('use', { href: `#i-${name}` }));

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
function ago(iso) {
  if (!iso) return '';
  const seconds = (new Date(iso) - Date.now()) / 1000;
  if (!Number.isFinite(seconds)) return '';
  if (Math.abs(seconds) < 45) return 'just now';
  for (const [unit, size, limit] of [['minute', 60, 3600], ['hour', 3600, 86400], ['day', 86400, 86400 * 60], ['month', 86400 * 30.4, Infinity]]) {
    if (Math.abs(seconds) < limit) return relative.format(Math.round(seconds / size), unit);
  }
  return '';
}

function formatDate(iso, options) {
  const date = new Date(iso);
  return !iso || Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(undefined, options).format(date);
}

/* ---------- state ---------- */

readLink();
let parcels = readParcels();
let selectedId = null;
let syncing = false;
let syncError = '';
let syncedAt = '';
let daybookError = '';
let asking = {}; // the latest on-demand check: { id, busy, message, failed }

function readParcels() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE));
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

function save() {
  try {
    localStorage.setItem(STORE, JSON.stringify(parcels));
    saveLink();
  } catch {
    if (!isLinked()) toast('This browser is not letting the page save, so parcels will be gone when you close it.');
  }
}

const senderOf = (parcel) => parcel.userSender || parcel.sender || null;
const destOf = (parcel) => parcel.userDest || parcel.dest || null;
const nameOf = (parcel) => parcel.name || parcel.number;
const isDelivered = (parcel) => parcel.status === 'Delivered';
const lastOf = (parcel) => parcel.last || (isDelivered(parcel) ? destOf(parcel) : null);
const placesOf = (parcel) => [senderOf(parcel), lastOf(parcel), destOf(parcel)].filter(Boolean);
const find = (id) => parcels.find((parcel) => parcel.id === id);

function setParcels(next) {
  parcels = next;
  save();
  render();
  syncDaybook();
}

const patch = (id, changes) => setParcels(parcels.map((parcel) => (parcel.id === id ? { ...parcel, ...changes } : parcel)));

/* ---------- Daybook ---------- */

const ownParcels = () => parcels.filter((parcel) => !parcel.sample);

async function syncDaybook() {
  if (!isLinked()) return;
  const before = daybookError;
  try {
    await sync(ownParcels, adoptParcels);
    daybookError = '';
  } catch (error) {
    daybookError = error instanceof TypeError ? '' : error.message; // TypeError: offline
  }
  if (before !== daybookError) render();
}

function adoptParcels(theirs) {
  const next = theirs.map((parcel) => keepNews(find(parcel.id), parcel));
  const ids = (list) => list.map((parcel) => parcel.id).sort().join();
  const arrived = ids(next) !== ids(ownParcels());
  const changed = JSON.stringify(next) !== JSON.stringify(ownParcels());
  parcels = [...parcels.filter((parcel) => parcel.sample), ...next];
  save();
  if (!changed) return;
  if (location.hash.startsWith('#parcel/') && !selectedId) route();
  else render();
  if (arrived && !selectedId) frameAll();
  if (parcels.some((parcel) => parcel.needsPlaces)) refresh();
}

/* ---------- globe ---------- */

const globe = new Globe({ dots: $('globe-dots'), overlay: $('globe-overlay'), onPick: (id) => open(id) });

function showOnGlobe() {
  globe.setParcels(parcels.map((parcel) => ({
    id: parcel.id,
    name: nameOf(parcel),
    tone: statusOf(parcel).tone,
    delivered: isDelivered(parcel) && Boolean(destOf(parcel)),
    sender: senderOf(parcel),
    last: lastOf(parcel),
    dest: destOf(parcel),
  })));
  globe.select(selectedId);

  const counts = { attention: 0, moving: 0, delivered: 0 };
  for (const parcel of parcels) counts[statusOf(parcel).group]++;
  $('globe-summary').textContent = parcels.length
    ? `${parcels.length} parcels: ${counts.moving} on the way, ${counts.attention} needing attention, ${counts.delivered} delivered.`
    : 'No parcels yet.';
}

const frameAll = (options) => globe.frame(parcels.flatMap(placesOf), options);

globe.landReady.then((loaded) => {
  if (loaded) return;
  $('stage-note').textContent = 'The land outlines did not load. Your parcels are still placed correctly.';
  $('stage-note').hidden = false;
});

/* ---------- navigation: #parcel/<id> opens a parcel ---------- */

function open(id) {
  location.hash = `parcel/${encodeURIComponent(id)}`;
}

function closeDetail() {
  history.pushState(null, '', location.pathname + location.search);
  route();
}

function route({ instant = false } = {}) {
  const id = decodeURIComponent(location.hash.replace(/^#parcel\//, ''));
  const parcel = location.hash.startsWith('#parcel/') ? find(id) : null;
  const before = selectedId;
  selectedId = parcel ? parcel.id : null;
  if (before !== selectedId && !asking.busy) asking = {};
  render();
  if (parcel) globe.frame(placesOf(parcel), { instant });
  else if (before || instant) frameAll({ instant });
  if (before === selectedId) return;
  $('panel').scrollTop = 0;
  const target = selectedId ? $('panel').querySelector('.detail h2') : $('panel').querySelector(`[data-key="row-${CSS.escape(before)}"]`);
  target?.focus({ preventScroll: Boolean(selectedId) });
}

addEventListener('hashchange', () => route());
addEventListener('popstate', () => route());

/* ---------- panel ---------- */

function render() {
  const panel = $('panel');
  const focusKey = panel.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  const scroll = panel.scrollTop;
  const parcel = find(selectedId);
  panel.replaceChildren(...(parcel ? detailView(parcel) : listView()));
  panel.scrollTop = scroll;
  if (focusKey) panel.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
  showOnGlobe();
}

function listView() {
  const live = parcels.some((parcel) => parcel.live);
  const connected = Boolean(getKey());
  const foot = [
    h('p', { class: 'credits' },
      'Places by ', link('https://open-meteo.com/', 'Open-Meteo'), ' and ', link('https://www.geonames.org/', 'GeoNames'), ', ',
      link('https://creativecommons.org/licenses/by/4.0/', 'CC BY 4.0'), '. Map by ', link('https://www.naturalearthdata.com/', 'Natural Earth'), '.'),
    h('div', { class: 'panel-foot' },
      h('span', {}, connected ? 'Live tracking is on' : 'Live tracking is off'),
      h('button', { class: 'text-button', type: 'button', 'data-key': 'connect', onclick: openConnect }, connected ? 'Manage' : 'Connect')),
  ];

  if (!parcels.length) {
    return [
      h('div', { class: 'empty' },
        h('h2', {}, 'See every parcel on one globe'),
        h('p', {}, 'Add a tracking number to see where a parcel was sent from, where it was last seen and where it is going.'),
        h('div', { class: 'empty-actions' },
          h('button', { class: 'button primary', type: 'button', 'data-key': 'add', onclick: () => openForm() }, icon('plus'), 'Add parcel'),
          h('button', { class: 'button', type: 'button', onclick: addSamples }, 'Try with samples'))),
      ...foot,
    ];
  }

  const groups = [['attention', 'Needs attention'], ['moving', 'On the way'], ['delivered', 'Delivered']];
  return [
    h('div', { class: 'panel-actions' },
      h('button', { class: 'button primary', type: 'button', 'data-key': 'add', onclick: () => openForm() }, icon('plus'), 'Add parcel'),
      live && connected && h('button', {
        class: `icon-button${syncing ? ' is-busy' : ''}`, type: 'button', 'data-key': 'refresh',
        'aria-label': 'Check for updates', onclick: () => refresh({ byHand: true }),
      }, icon('refresh'))),
    live && syncError && h('p', { class: 'sync is-error', role: 'alert' }, syncError),
    daybookError && h('p', { class: 'sync is-error', role: 'alert' }, daybookError),
    live && !syncError && syncedAt && h('p', { class: 'sync' },
      `Read from 17TRACK ${ago(syncedAt)}. 17TRACK asks carriers only every 6 to 24 hours. Open a parcel to ask its carrier now.`),
    parcels.some((parcel) => parcel.sample) && h('div', { class: 'strip' },
      h('span', {}, parcels.every((parcel) => parcel.sample) ? 'These are made-up samples.' : 'Some of these are made-up samples.'),
      h('button', { class: 'text-button', type: 'button', onclick: removeSamples }, 'Remove samples')),
    ...groups.flatMap(([group, title]) => {
      const members = parcels.filter((parcel) => statusOf(parcel).group === group).sort(byLatest);
      return members.length ? [
        h('h2', { class: 'group-title' }, `${title} (${members.length})`),
        h('ul', {}, members.map((parcel) => h('li', {}, row(parcel)))),
      ] : [];
    }),
    ...foot,
  ].filter(Boolean);
}

const latestTime = (parcel) => parcel.events?.[0]?.time || parcel.last?.time || parcel.addedAt || '';
const byLatest = (a, b) => (Date.parse(latestTime(b)) || 0) - (Date.parse(latestTime(a)) || 0);

function lastSeenText(parcel) {
  const last = lastOf(parcel);
  if (!last) return parcel.note || 'No location shared yet';
  const where = last.label.replace(/^(?=United |Netherlands|Philippines|Bahamas|Maldives)/, 'the ');
  return `${isDelivered(parcel) ? 'Delivered' : 'Last seen'} in ${[where, ago(last.time)].filter(Boolean).join(', ')}`;
}

/** Why a parcel stopped updating, or the newest update when it is not the one the last known location came from. */
function newsText(parcel) {
  if (parcel.note && parcel.noteCode !== 'pending' && lastOf(parcel)) return parcel.note;
  const event = parcel.events?.[0];
  if (!event?.text || isDelivered(parcel) || event.time === lastOf(parcel)?.time) return '';
  return [event.text, ago(event.time)].filter(Boolean).join(', ');
}

function row(parcel) {
  const status = statusOf(parcel);
  const news = newsText(parcel);
  return h('button', { class: `row tone-${status.tone}`, type: 'button', 'data-key': `row-${parcel.id}`, onclick: () => open(parcel.id) },
    h('span', { class: 'row-top' },
      h('span', { class: `row-name${parcel.name ? '' : ' mono'}` }, nameOf(parcel)),
      h('span', { class: `status tone-${status.tone}` }, status.label)),
    trackLine(parcel),
    h('span', { class: 'ends' },
      h('span', {}, shortPlace(senderOf(parcel)) || 'Sender not shared'),
      h('span', {}, shortPlace(destOf(parcel)) || 'Delivery not shared')),
    h('span', { class: 'row-last' }, lastSeenText(parcel)),
    news && h('span', { class: 'row-news' }, news));
}

const shortPlace = (place) => place && place.label.split(',')[0];

/** How far along the route the parcel is, 0 to 1, by distance. */
function progress(parcel) {
  if (isDelivered(parcel)) return 1;
  const sender = senderOf(parcel);
  const dest = destOf(parcel);
  const last = lastOf(parcel);
  if (!last || !sender) return 0;
  if (!dest) return 0.5;
  const at = (place) => toVector(place.lat, place.lng);
  const done = angleBetween(at(sender), at(last));
  const left = angleBetween(at(last), at(dest));
  return done + left < 0.001 ? 0 : done / (done + left);
}

function trackLine(parcel) {
  const x = `${(3 + progress(parcel) * 94).toFixed(1)}%`;
  const delivered = isDelivered(parcel);
  return h('svg', { class: 'track', 'aria-hidden': 'true' },
    !delivered && h('line', { class: 'ahead', x1: x, y1: 9, x2: '97%', y2: 9 }),
    h('line', { x1: '3%', y1: 9, x2: x, y2: 9 }),
    h('circle', { class: 'place', cx: '3%', cy: 9, r: 6 }),
    h('svg', { x: '97%', y: 9, overflow: 'visible' }, h('rect', { class: `place${delivered ? ' reached' : ''}`, x: -6, y: -6, width: 12, height: 12, rx: 2.5 })),
    !delivered && lastOf(parcel) && h('circle', { class: 'here', cx: x, cy: 9, r: 5.5 }));
}

function carrierCheck(parcel) {
  const { busy, message, failed } = asking.id === parcel.id ? asking : {};
  const asked = parcel.carrierAskedAt && (parcel.carrierAnswered === false
    ? `17TRACK could not reach the carrier on its last try, ${ago(parcel.carrierAskedAt)}.`
    : `17TRACK last asked the carrier ${ago(parcel.carrierAskedAt)}.`);
  return h('div', { class: 'carrier-check' },
    h('p', {}, asked ? `${asked} It does this by itself every 6 to 24 hours.` : '17TRACK asks the carrier by itself every 6 to 24 hours.'),
    h('button', { class: `button primary${busy ? ' is-busy' : ''}`, type: 'button', 'data-key': 'ask', onclick: () => askNow(parcel.id) },
      icon('refresh'), busy ? 'Asking the carrier…' : 'Ask the carrier now'),
    message && h('p', { class: failed ? 'field-error' : null, role: 'alert' }, message),
    h('p', { class: 'hint' }, 'Uses 1 of the parcels left in your 17TRACK account.'));
}

function detailView(parcel) {
  const status = statusOf(parcel);
  const sender = senderOf(parcel);
  const last = lastOf(parcel);
  const dest = destOf(parcel);
  const delivered = isDelivered(parcel);
  const placeNote = (place, own) => {
    if (own) return 'Set by you';
    if (place?.precision === 'country') return 'The carrier shared only the country';
    return place?.source === 'scan' ? 'First scan by the carrier' : '';
  };
  const place = (title, value, note, mark, ahead) => h('div', { class: ahead ? 'ahead' : null },
    mark, h('dt', {}, title),
    h('dd', {}, value ? value.label : 'Not shared yet', note && h('small', {}, note)));
  const ring = h('svg', { viewBox: '0 0 22 22', 'aria-hidden': 'true' }, h('circle', { class: 'place', cx: 11, cy: 11, r: 7 }));
  const dot = h('svg', { viewBox: '0 0 22 22', 'aria-hidden': 'true' }, h('circle', { class: 'here', cx: 11, cy: 11, r: 6 }));
  const square = h('svg', { viewBox: '0 0 22 22', 'aria-hidden': 'true' }, h('rect', { class: `place${delivered ? ' reached' : ''}`, x: 4, y: 4, width: 14, height: 14, rx: 3 }));
  // The carrier's own calendar date, whatever time zone this browser is in.
  const eta = !delivered && parcel.eta && formatDate(`${parcel.eta.slice(0, 10)}T12:00`, { weekday: 'long', day: 'numeric', month: 'long' });

  return [
    h('div', { class: 'detail-bar' },
      h('button', { class: 'button', type: 'button', 'data-key': 'back', onclick: closeDetail }, icon('back'), 'All parcels'),
      h('div', { class: 'detail-tools' },
        !parcel.sample && h('button', { class: 'icon-button', type: 'button', 'data-key': 'edit', 'aria-label': 'Edit parcel', onclick: () => openForm(parcel) }, icon('edit')),
        h('button', { class: 'icon-button', type: 'button', 'data-key': 'remove', 'aria-label': 'Remove parcel', onclick: () => removeParcel(parcel) }, icon('trash')))),
    h('article', { class: `detail tone-${status.tone}` },
      h('h2', { tabindex: '-1' }, nameOf(parcel)),
      h('p', { class: `status tone-${status.tone}` }, status.label),
      parcel.note && h('p', { class: 'detail-note' }, parcel.note),
      h('div', { class: 'number' },
        h('span', { class: 'mono' }, parcel.number),
        h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Copy tracking number', onclick: () => copy(parcel.number) }, icon('copy'))),
      h('p', { class: 'carrier' }, [parcel.sample ? 'Made-up sample' : parcel.carrierName, eta && `Expected ${eta}`].filter(Boolean).join('. ') || 'Carrier not known yet'),
      h('dl', { class: 'places' },
        place('Sender', sender, placeNote(sender, parcel.userSender), ring),
        !delivered && place('Last known location', last, [last?.time && ago(last.time), placeNote(last)].filter(Boolean).join('. '), dot, true),
        place(delivered ? 'Delivered to' : 'Delivery', dest, placeNote(dest, parcel.userDest), square)),
      parcel.live && !delivered && parcel.noteCode !== 'unregistered' && getKey() && carrierCheck(parcel),
      parcel.events?.length ? [
        h('h3', {}, 'History'),
        h('ol', { class: 'events' }, parcel.events.map((event) => h('li', {},
          h('p', {}, event.text || 'Update'),
          h('time', { datetime: event.time }, [event.location, formatDate(event.time, { dateStyle: 'medium', timeStyle: 'short' })].filter(Boolean).join(', '))))),
      ] : null,
      h('div', { class: 'detail-links' },
        !parcel.sample && (!parcel.live || parcel.noteCode === 'unregistered') && getKey() && h('button', { class: 'button primary', type: 'button', onclick: () => goLive(parcel) }, 'Track this live'),
        !parcel.sample && h('a', { class: 'button', href: `https://t.17track.net/en#nums=${encodeURIComponent(parcel.number)}`, target: '_blank', rel: 'noopener' }, 'Open in 17TRACK', icon('link')),
        parcel.carrierUrl && h('a', { class: 'button', href: parcel.carrierUrl, target: '_blank', rel: 'noopener' }, 'Carrier website', icon('link')))),
  ];
}

/* ---------- actions ---------- */

let toastTimer = 0;
function toast(message, action) {
  const box = $('toast');
  clearTimeout(toastTimer);
  box.replaceChildren(message, ...(action ? [h('button', {
    class: 'text-button', type: 'button', onclick: () => { box.hidden = true; action.run(); },
  }, action.label)] : []));
  box.hidden = false;
  toastTimer = setTimeout(() => { box.hidden = true; }, action ? 8000 : 4000);
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Tracking number copied');
  } catch {
    toast('Copying is blocked in this browser. Select the number instead.');
  }
}

function removeParcel(parcel) {
  const before = parcels;
  setParcels(parcels.filter((other) => other.id !== parcel.id));
  closeDetail();
  toast(`${nameOf(parcel)} removed`, { label: 'Undo', run: () => { setParcels(before); frameAll(); } });
}

function addSamples() {
  setParcels([...parcels, ...buildSamples()]);
  frameAll();
}

function removeSamples() {
  setParcels(parcels.filter((parcel) => !parcel.sample));
  frameAll();
}

/* ---------- live updates ---------- */

async function applyResult(id, result, { onDemand = false } = {}) {
  if (!find(id) || !result) return;
  const changes = await readResult(find(id), result);
  const parcel = find(id);
  if (!parcel || (!onDemand && isBehind(parcel, result))) return; // removed, or overtaken by an on-demand check
  if (changes.needsPlaces) syncError = 'Place search did not answer, so the map may be behind. The next check tries again.';
  if (onDemand) changes.askedAt = changes.carrierAskedAt || changes.checkedAt;
  const before = placesOf(parcel).length;
  patch(id, changes);
  if (id === selectedId && placesOf(find(id)).length !== before) globe.frame(placesOf(find(id)));
}

async function refresh({ byHand = false, only } = {}) {
  if (syncing || !getKey()) return;
  // carrierAskedAt is missing on parcels saved before places in France and seven other countries were found: read those again too.
  const wanted = (parcel) => parcel.needsPlaces || !isDelivered(parcel) || parcel.carrierAskedAt === undefined;
  const due = parcels.filter((parcel) => parcel.live && (only ? parcel.id === only : byHand || wanted(parcel)));
  if (!due.length) return;
  syncing = true;
  render();
  try {
    const found = await fetchParcels(due);
    syncError = '';
    await Promise.all(due.map((parcel) => applyResult(parcel.id, found.get(parcel.number))));
    syncedAt = new Date().toISOString();
  } catch (error) {
    syncError = error.message;
  }
  syncing = false;
  render();
}

async function askNow(id) {
  if (asking.busy) return;
  const parcel = find(id);
  const key = (event) => `${event.time}|${event.text}`;
  const known = new Set((parcel.events || []).map(key));
  asking = { id, busy: true };
  render();
  try {
    const result = await askCarrier(parcel);
    if (!['ok', 'pending'].includes(result.state)) throw new Error(result.message);
    const fresh = (result.events || []).filter((event) => !known.has(key(event))).length;
    // An empty answer must not wipe the history that is already here.
    if (result.events?.length) await applyResult(id, result, { onDemand: true });
    let message = fresh ? `${fresh} new ${fresh === 1 ? 'update' : 'updates'} from the carrier.` : 'The carrier has nothing newer.';
    if (!result.events?.length && !known.size) {
      message = 'The carrier has nothing on this number. If the 17TRACK website does show updates, edit this parcel and choose the carrier named there.';
    }
    const left = await checkKey().catch(() => null);
    if (Number.isFinite(left?.remaining)) message += ` ${left.remaining} of ${left.total} parcels left in your 17TRACK account.`;
    asking = { id, message };
  } catch (error) {
    asking = { id, message: error.message, failed: true };
  }
  render();
}

function watchNew(id, step = 0) {
  if (step >= NEW_PARCEL_CHECKS.length) return;
  setTimeout(async () => {
    if (find(id)?.noteCode !== 'pending') return;
    await refresh({ only: id });
    watchNew(id, step + 1);
  }, NEW_PARCEL_CHECKS[step]);
}

async function goLive(parcel) {
  try {
    const result = await addNumber(parcel);
    if (result.state === 'carrier_unknown') {
      openForm({ ...parcel, live: true });
      showError('f-carrier', result.message);
      return;
    }
    if (!['ok', 'pending'].includes(result.state)) throw new Error(result.message);
    // What was typed by hand stays as the route until it is cleared in the form.
    if (!parcel.live) patch(parcel.id, { live: true, userSender: parcel.userSender || parcel.sender, userDest: parcel.userDest || parcel.dest });
    await applyResult(parcel.id, result);
    watchNew(parcel.id);
  } catch (error) {
    toast(error.message);
  }
}

setInterval(() => { if (!document.hidden) refresh(); }, REFRESH_EVERY);
setInterval(() => { if (!document.hidden) syncDaybook(); }, 60e3);
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) return;
  await syncDaybook();
  if (Date.now() - Date.parse(syncedAt || 0) > REFRESH_EVERY) refresh();
});

/* ---------- add / edit form ---------- */

const fromBox = combobox($('f-from'), suggestPlaces);
const toBox = combobox($('f-to'), suggestPlaces);
const lastBox = combobox($('f-last'), suggestPlaces);
const carrierBox = combobox($('f-carrier'), async (text) => {
  const words = text.toLowerCase().split(/\s+/);
  const matches = (await loadCarriers()).filter((c) => words.every((word) => c.name.toLowerCase().includes(word)));
  matches.sort((a, b) => a.name.length - b.name.length);
  return matches.slice(0, 30).map((c) => ({ label: c.name, hint: c.country, value: c }));
});
$('f-status').append(...Object.entries(STATUSES).filter(([key]) => key !== 'Expired').map(([key, { label }]) => h('option', { value: key }, label)));

let editing = null;
let liveForm = false;

function showError(field, message) {
  const input = $(field);
  $(`${field}-error`).textContent = message;
  $(`${field}-error`).hidden = false;
  input.setAttribute('aria-invalid', 'true');
  input.setAttribute('aria-errormessage', `${field}-error`);
  const details = input.closest('details');
  if (details) details.open = true;
  input.focus();
}

function clearErrors() {
  for (const box of $('parcel-form').querySelectorAll('.field-error, .form-error')) box.hidden = true;
  for (const input of $('parcel-form').querySelectorAll('[aria-invalid]')) input.removeAttribute('aria-invalid');
}

$('parcel-form').addEventListener('input', ({ target }) => {
  if (!target.hasAttribute('aria-invalid')) return;
  target.removeAttribute('aria-invalid');
  $(`${target.id}-error`).hidden = true;
});

function openForm(parcel = null) {
  editing = parcel;
  liveForm = parcel ? parcel.live : Boolean(getKey());
  clearErrors();
  $('parcel-title').textContent = parcel ? 'Edit parcel' : 'Add a parcel';
  $('parcel-submit').textContent = parcel ? 'Save' : 'Add parcel';
  $('manual-notice').hidden = liveForm || Boolean(getKey());
  $('f-number').value = parcel?.number || '';
  $('f-number').readOnly = Boolean(parcel);
  $('f-name').value = parcel?.name || '';
  carrierBox.set(parcel?.carrierName || '', parcel?.carrierKey ? { key: parcel.carrierKey, name: parcel.carrierName } : null);
  $('f-carrier-hint').hidden = !liveForm;
  const from = parcel && (liveForm ? parcel.userSender : senderOf(parcel));
  const to = parcel && (liveForm ? parcel.userDest : destOf(parcel));
  fromBox.set(from?.label || '', from || null);
  toBox.set(to?.label || '', to || null);
  lastBox.set(parcel?.last?.label || '', parcel?.last || null);
  $('f-status').value = parcel?.status || 'InTransit';
  $('route-fields').classList.toggle('is-fixed', !liveForm);
  $('route-fields').open = !liveForm || Boolean(from || to);
  for (const field of $('route-fields').querySelectorAll('[data-manual]')) field.hidden = liveForm;
  if (!$('parcel-dialog').open) $('parcel-dialog').showModal();
  $(parcel ? 'f-name' : 'f-number').focus();
}

/** The chosen place, or the best match for typed text; null when empty, undefined after showing an error. */
async function readPlace(field, box) {
  const text = $(field).value.trim();
  if (!text) return null;
  if (box.get()) return box.get();
  try {
    const place = await findPlace(text);
    if (place) return place;
    showError(field, `No place called "${text}" was found. Try the nearest city.`);
  } catch (error) {
    showError(field, error.message);
  }
  return undefined;
}

$('parcel-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if ($('parcel-submit').disabled) return;
  clearErrors();
  const number = $('f-number').value.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z0-9-]{5,50}$/.test(number)) {
    return showError('f-number', number ? 'A tracking number has 5 to 50 letters, digits or hyphens.' : 'Enter the tracking number.');
  }
  if (!editing && parcels.some((parcel) => parcel.number === number)) {
    return showError('f-number', 'This parcel is already on your globe.');
  }

  const label = $('parcel-submit').textContent;
  $('parcel-submit').disabled = true;
  $('parcel-submit').textContent = editing ? 'Saving…' : 'Adding…';
  try {
    await submitParcel(number);
  } catch (error) {
    $('parcel-form-error').textContent = error.message;
    $('parcel-form-error').hidden = false;
  } finally {
    $('parcel-submit').disabled = false;
    $('parcel-submit').textContent = label;
  }
});

async function submitParcel(number) {
  const from = await readPlace('f-from', fromBox);
  if (from === undefined) return;
  const to = await readPlace('f-to', toBox);
  if (to === undefined) return;
  const carrier = carrierBox.get();
  const parcel = {
    ...(editing || { id: `p-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, addedAt: new Date().toISOString(), status: 'NotFound', events: [] }),
    number,
    name: $('f-name').value.trim(),
    live: liveForm,
    carrierName: carrier?.name || $('f-carrier').value.trim(),
    carrierKey: carrier?.key || null,
  };

  let result = null;
  if (liveForm) {
    parcel.userSender = from;
    parcel.userDest = to;
    const newCarrier = editing && parcel.carrierKey && parcel.carrierKey !== editing.carrierKey;
    if (!editing || newCarrier || !find(editing.id)?.live) {
      if (!carrier && parcel.carrierName) return showError('f-carrier', 'Choose a carrier from the list, or leave this empty.');
      result = await addNumber(parcel);
      if (result.state === 'carrier_unknown') return showError('f-carrier', result.message);
      if (!['ok', 'pending'].includes(result.state)) throw new Error(result.message);
      // What the other carrier said does not belong to this one.
      if (newCarrier) {
        Object.assign(parcel, {
          status: 'NotFound', events: [], sender: null, dest: null, last: null, eta: '', carrierUrl: '', askedAt: '', carrierAskedAt: '',
        });
      }
    }
  } else {
    if (!from) return showError('f-from', 'Enter the city it was sent from.');
    if (!to) return showError('f-to', 'Enter the city it is going to.');
    const last = await readPlace('f-last', lastBox);
    if (last === undefined) return;
    const status = $('f-status').value;
    const moved = last && last.label !== editing?.last?.label;
    Object.assign(parcel, {
      sender: from, dest: to, userSender: null, userDest: null, status,
      last: last && { ...last, time: moved ? new Date().toISOString() : last.time },
    });
  }

  const known = Boolean(find(parcel.id));
  setParcels(known ? parcels.map((other) => (other.id === parcel.id ? parcel : other)) : [...parcels, parcel]);
  $('parcel-dialog').close();
  if (result) {
    await applyResult(parcel.id, result);
    watchNew(parcel.id);
  }
  if (selectedId === parcel.id) route();
  else open(parcel.id);
}

/* ---------- live tracking dialog ---------- */

function openConnect() {
  if ($('parcel-dialog').open) $('parcel-dialog').close();
  drawConnect();
  $('connect-dialog').showModal();
  if (getKey()) loadAccount();
}

function drawConnect({ error = '', account = null, busy = false } = {}) {
  const body = $('connect-body');
  const foot = $('connect-foot');
  if (!getKey()) {
    const typed = $('f-key')?.value || '';
    body.replaceChildren(
      h('p', {}, 'Parcel Globe reads carrier data through 17TRACK, which covers more than 3,000 carriers. You need your own key. New accounts get 200 parcels free.'),
      h('ol', {},
        h('li', {}, 'Create an account at ', link('https://api.17track.net/', 'api.17track.net'), '.'),
        h('li', {}, 'Open ', link('https://api.17track.net/admin/settings', 'Settings'), ' there and copy the security key.'),
        h('li', {}, 'Paste it here.')),
      h('div', { class: 'field' },
        h('label', { for: 'f-key' }, '17TRACK key'),
        h('input', { id: 'f-key', class: 'mono', type: 'password', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'f-key-hint', 'aria-invalid': error ? 'true' : null }),
        h('p', { class: 'hint', id: 'f-key-hint' }, `Saved in this browser${isLinked() ? ' and in your Daybook account' : ' only'}. It is sent to 17TRACK when parcels are checked.`),
        error && h('p', { class: 'field-error', role: 'alert' }, error)));
    $('f-key').value = typed;
    foot.replaceChildren(
      h('button', { class: 'button', type: 'button', onclick: () => $('connect-dialog').close() }, 'Cancel'),
      h('button', { class: 'button primary', type: 'submit', disabled: busy }, busy ? 'Checking…' : 'Connect'));
    return;
  }
  const others = (account?.items || []).filter((item) => !parcels.some((parcel) => parcel.number === item.number));
  body.replaceChildren(
    h('p', {}, 'Live tracking is on. This page reads 17TRACK every 15 minutes while it is open, and 17TRACK asks the carriers every 6 to 24 hours.'),
    account && Number.isFinite(account.remaining) && h('p', {}, `${account.remaining} of ${account.total} parcels left in your 17TRACK account. A new parcel uses 1, and so does “Ask the carrier now”. Everything else is free.`),
    others.length > 0 && h('div', { class: 'notice' },
      h('p', {}, `Your 17TRACK account has ${others.length} ${others.length === 1 ? 'parcel that is' : 'parcels that are'} not on this globe.`),
      h('button', { class: 'text-button', type: 'button', onclick: () => importParcels(others) }, others.length === 1 ? 'Add it' : 'Add them')),
    error && h('p', { class: 'form-error', role: 'alert' }, error));
  foot.replaceChildren(
    h('button', { class: 'button', type: 'button', onclick: disconnect }, 'Remove key'),
    h('button', { class: 'button primary', type: 'button', onclick: () => $('connect-dialog').close() }, 'Done'));
}

async function loadAccount() {
  try {
    const [quota, items] = await Promise.all([checkKey(), listAccount()]);
    drawConnect({ account: { ...quota, items } });
  } catch (error) {
    drawConnect({ error: error.message });
  }
}

$('connect-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const key = $('f-key')?.value.trim();
  if (getKey()) return;
  if (!key) {
    drawConnect({ error: 'Paste your 17TRACK key first.' });
    $('f-key').focus();
    return;
  }
  drawConnect({ busy: true });
  try {
    await checkKey(key);
  } catch (error) {
    drawConnect({ error: error.message });
    $('f-key').focus();
    return;
  }
  setKey(key);
  syncDaybook();
  syncError = '';
  drawConnect();
  render();
  loadAccount();
  refresh();
});

function disconnect() {
  setKey('');
  syncDaybook();
  $('connect-dialog').close();
  render();
  toast('Key removed. Your parcels stay here but will not update.');
}

function importParcels(items) {
  const added = items.map((item) => ({
    id: `p-${item.number}`, number: item.number, name: item.tag || '', live: true, status: 'NotFound', events: [],
    carrierKey: item.carrier || null, carrierName: '', addedAt: new Date().toISOString(),
  }));
  setParcels([...parcels, ...added]);
  $('connect-dialog').close();
  refresh().then(() => { if (!selectedId) frameAll(); });
}

/* ---------- page controls ---------- */

$('connect-from-form').addEventListener('click', openConnect);
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('click', (event) => {
    if (event.target.closest('[data-close]')) dialog.close();
  });
}

$('zoom-in').addEventListener('click', () => globe.zoomBy(1.5));
$('zoom-out').addEventListener('click', () => globe.zoomBy(1 / 1.5));
$('show-all').addEventListener('click', () => (selectedId ? closeDetail() : frameAll()));

function setMotion(moving) {
  globe.setMoving(moving);
  $('motion-toggle').setAttribute('aria-label', moving ? 'Pause the globe' : 'Let the globe move');
  $('motion-toggle').querySelector('use').setAttribute('href', moving ? '#i-pause' : '#i-play');
}
$('motion-toggle').addEventListener('click', () => setMotion(!globe.moving));
setMotion(!matchMedia('(prefers-reduced-motion: reduce)').matches);

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $('theme-toggle').setAttribute('aria-label', theme === 'dark' ? 'Switch to light colours' : 'Switch to dark colours');
  $('theme-toggle').querySelector('use').setAttribute('href', theme === 'dark' ? '#i-sun' : '#i-moon');
  document.querySelector('meta[name="theme-color"]').content = theme === 'dark' ? '#101d38' : '#ffffff';
  globe.refreshColors();
}
$('theme-toggle').addEventListener('click', () => {
  const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  setTheme(theme);
  try {
    localStorage.setItem('parcel-globe.theme', theme);
  } catch { /* the choice lasts until the page closes */ }
});
setTheme(document.documentElement.dataset.theme);
document.fonts.ready.then(() => globe.requestDraw());

route({ instant: true });
if (isLinked()) syncDaybook().then(() => refresh()); // Daybook may bring the key and more parcels
else refresh();
for (const parcel of parcels) if (parcel.noteCode === 'pending') watchNew(parcel.id);
