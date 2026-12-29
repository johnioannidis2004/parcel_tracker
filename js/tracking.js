// Live tracking: calls to /api/track, and turning carrier data into parcels.

import { locate } from './places.js';

const KEY_NAME = 'parcel-globe.17track-key';
const BATCH = 40;

export const STATUSES = {
  NotFound: { label: 'Waiting for first scan', tone: 'wait', group: 'moving' },
  InfoReceived: { label: 'Label created', tone: 'wait', group: 'moving' },
  InTransit: { label: 'On the way', tone: 'move', group: 'moving' },
  OutForDelivery: { label: 'Out for delivery', tone: 'move', group: 'moving' },
  AvailableForPickup: { label: 'Ready to collect', tone: 'alert', group: 'attention' },
  DeliveryFailure: { label: 'Delivery failed', tone: 'alert', group: 'attention' },
  Exception: { label: 'Problem reported', tone: 'alert', group: 'attention' },
  Expired: { label: 'No updates for a long time', tone: 'alert', group: 'attention' },
  Delivered: { label: 'Delivered', tone: 'done', group: 'delivered' },
};

export const statusOf = (parcel) => STATUSES[parcel.status] || STATUSES.NotFound;

/* ---------- key ---------- */

let sessionKey = '';

export function getKey() {
  try {
    return localStorage.getItem(KEY_NAME) || sessionKey;
  } catch {
    return sessionKey;
  }
}

export function setKey(key) {
  sessionKey = key;
  try {
    if (key) localStorage.setItem(KEY_NAME, key);
    else localStorage.removeItem(KEY_NAME);
  } catch { /* blocked storage: the key lasts until the page closes */ }
}

/* ---------- API ---------- */

export class TrackingError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

async function ask(body, key = getKey()) {
  let response;
  try {
    response = await fetch('/api/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Track-Key': key },
      body: JSON.stringify(body),
    });
  } catch {
    throw new TrackingError('offline', 'You appear to be offline. Check your connection and try again.');
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    throw new TrackingError(result?.error?.code || 'server', result?.error?.message || 'The tracking service did not answer. Try again in a minute.');
  }
  return result;
}

const toItem = (parcel) => ({ number: parcel.number, carrier: parcel.carrierKey || undefined, tag: parcel.name || undefined });

export const checkKey = (key) => ask({ action: 'check' }, key);

export async function addNumber(parcel) {
  const { results } = await ask({ action: 'add', items: [toItem(parcel)] });
  return results[0];
}

export async function fetchParcels(parcels) {
  const found = new Map();
  for (let i = 0; i < parcels.length; i += BATCH) {
    const { results } = await ask({ action: 'fetch', items: parcels.slice(i, i + BATCH).map(toItem) });
    for (const result of results) found.set(result.number, result);
  }
  return found;
}

/** Has 17TRACK ask the carrier right away. Uses 1 of the parcels left in the account. */
export async function askCarrier(parcel) {
  const { results } = await ask({ action: 'now', items: [toItem(parcel)] });
  return results[0] || { state: 'error', message: '17TRACK sent back an empty answer. Try again later.' };
}

export async function listAccount() {
  const items = [];
  for (let page = 1, pages = 1; page <= Math.min(pages, 10); page++) {
    const result = await ask({ action: 'list', page });
    items.push(...result.items);
    pages = result.pages;
  }
  return items;
}

let carriers;
export function loadCarriers() {
  carriers ??= fetch('https://res.17track.net/asset/carrier/info/apicarrier.all.json')
    .then((response) => {
      if (!response.ok) throw new Error();
      return response.json();
    })
    .then((list) => list.map((c) => ({ key: c.key, name: c._name, country: c._country_iso || '' })))
    .catch(() => {
      carriers = undefined;
      throw new Error('The carrier list did not load. Try again.');
    });
  return carriers;
}

/* ---------- carrier data -> parcel ---------- */

// Newest place the carrier mentioned. If that is only a country, prefer a city
// from a slightly older scan in the same country.
async function lastKnown(events) {
  let country = null;
  for (const event of events.slice(0, 15)) {
    if (!event.location && !Object.keys(event.place).length) continue;
    const place = await locate({ ...event.place, text: event.location });
    if (!place) continue;
    const seen = { ...place, time: event.time };
    if (country && place.country !== country.country) return country;
    if (place.precision === 'city') return country ? { ...seen, time: country.time } : seen;
    country ??= seen;
  }
  return country;
}

const at = (time) => Date.parse(time) || 0;
const newest = (events) => at(events?.[0]?.time);

/**
 * 17TRACK's saved copy can be older than what an on-demand check already brought (askedAt).
 * True when taking it would put the parcel back in time.
 */
export function isBehind(parcel, result) {
  if (!parcel.askedAt) return false;
  if (result.state === 'pending') return true;
  return result.state === 'ok' && at(result.synced?.time) < at(parcel.askedAt) && newest(result.events) < newest(parcel.events);
}

const FROM_CARRIER = ['checkedAt', 'note', 'noteCode', 'status', 'carrierKey', 'carrierName', 'carrierUrl', 'eta', 'events',
  'sender', 'dest', 'last', 'needsPlaces', 'carrierAskedAt', 'carrierAnswered', 'askedAt'];

/** Daybook reads the same saved copy, so its version of a parcel must not undo an on-demand check either. */
export function keepNews(mine, theirs) {
  const behind = mine?.askedAt && theirs.live && mine.carrierKey === theirs.carrierKey && newest(theirs.events) < newest(mine.events);
  return behind ? { ...theirs, ...Object.fromEntries(FROM_CARRIER.map((name) => [name, mine[name]])) } : theirs;
}

/** Returns the fields to change on a parcel after hearing back from 17TRACK. */
export async function readResult(parcel, result) {
  const now = new Date().toISOString();
  if (result.state !== 'ok') {
    return { checkedAt: now, note: result.message, noteCode: result.state };
  }
  let places;
  try {
    places = { ...await readPlaces(result), needsPlaces: false };
  } catch {
    places = { needsPlaces: true }; // the map waits for the next check, the news does not
  }
  return {
    checkedAt: now,
    carrierAskedAt: result.synced?.time || '',
    carrierAnswered: result.synced?.ok !== false,
    note: '',
    noteCode: '',
    status: result.status,
    carrierKey: result.carrier.key || parcel.carrierKey,
    carrierName: result.carrier.name || parcel.carrierName,
    carrierUrl: /^https?:\/\//.test(result.carrier.url || '') ? result.carrier.url : '',
    eta: result.eta.to || result.eta.from || '',
    events: result.events.map(({ time, text, location, place }) => ({
      time, text, location: location || [place.city, place.country].filter(Boolean).join(', '),
    })),
    ...places, // needsPlaces is also set by Daybook, when it heard news but could not look up the places
  };
}

async function readPlaces(result) {
  const delivered = result.status === 'Delivered';
  const [reportedSender, reportedDest, last] = await Promise.all([
    locate(result.sender), locate(result.recipient), lastKnown(result.events),
  ]);

  let sender = reportedSender;
  if (!sender || sender.precision === 'country') {
    // The first scan is usually near the sender, and more exact than a country.
    const first = [...result.events].reverse().find((event) => event.location || event.place.city);
    const scan = first && await locate({ ...first.place, text: first.location });
    if (scan && (!sender || (scan.country === sender.country && scan.precision === 'city'))) sender = { ...scan, source: 'scan' };
  }
  let dest = reportedDest;
  if (delivered && last && (!dest || (dest.precision === 'country' && last.country === dest.country))) dest = last;

  return { sender, dest, last };
}
