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

/** Returns the fields to change on a parcel after hearing back from 17TRACK. */
export async function readResult(parcel, result) {
  const now = new Date().toISOString();
  if (result.state !== 'ok') {
    return { checkedAt: now, note: result.message, noteCode: result.state };
  }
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

  return {
    checkedAt: now,
    note: '',
    noteCode: '',
    needsPlaces: false, // Daybook sets this when it heard news but could not look up the places
    status: result.status,
    carrierKey: result.carrier.key || parcel.carrierKey,
    carrierName: result.carrier.name || parcel.carrierName,
    carrierUrl: /^https?:\/\//.test(result.carrier.url || '') ? result.carrier.url : '',
    eta: result.eta.to || result.eta.from || '',
    events: result.events.map(({ time, text, location, place }) => ({
      time, text, location: location || [place.city, place.country].filter(Boolean).join(', '),
    })),
    sender, dest, last,
  };
}
