// Keeps parcels and the 17TRACK key in step with Daybook (open-daybook.vercel.app).
// Daybook opens this page with #daybook=<pass>. Nothing here runs until that has happened once.

import { getKey, setKey } from './tracking.js';

const API = 'https://open-daybook.vercel.app/api/parcels';
const STORE = 'parcel-globe.daybook';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const byId = (list) => new Map(list.map((parcel) => [parcel.id, parcel]));

/** What this page changed since the last sync: [id, parcel or null, whether it is new]. */
export function changesSince(base, mine) {
  const before = byId(base);
  const after = byId(mine);
  return [
    ...mine.filter((parcel) => !same(before.get(parcel.id), parcel)).map((parcel) => [parcel.id, parcel, !before.has(parcel.id)]),
    ...base.filter((parcel) => !after.has(parcel.id)).map((parcel) => [parcel.id, null, false]),
  ];
}

/** Daybook's list, keeping whatever changed here while the request was on its way. */
export function merge(sent, now, theirs) {
  const before = byId(sent);
  const after = byId(now);
  const changedHere = (id) => !same(before.get(id), after.get(id));
  return [
    ...theirs.map((parcel) => (changedHere(parcel.id) ? after.get(parcel.id) : parcel)).filter(Boolean),
    ...now.filter((parcel) => changedHere(parcel.id) && !theirs.some((other) => other.id === parcel.id)),
  ];
}

let link = { pass: '', who: '', key: '', base: [] };
let running = false;
let again = false;

/** Call before anything reads the address or saved parcels. */
export function readLink() {
  try {
    link = { ...link, ...JSON.parse(localStorage.getItem(STORE)) };
  } catch { /* blocked storage: linked until the page closes */ }
  const given = new URLSearchParams(location.hash.slice(1));
  if (!given.get('daybook')) return;
  link.pass = given.get('daybook');
  const open = given.get('open');
  // The pass must not stay in the address bar or the history.
  history.replaceState(null, '', location.pathname + (open ? `#parcel/${encodeURIComponent(open)}` : ''));
}

export const isLinked = () => Boolean(link.pass);

/** Saved together with the parcels, so the two always describe the same moment. */
export function saveLink() {
  if (link.who || link.pass) localStorage.setItem(STORE, JSON.stringify(link));
}

/** Sends changes, then hands Daybook's current list to adopt(). read() returns this page's parcels. */
export async function sync(read, adopt) {
  if (!isLinked()) return;
  if (running) {
    again = true;
    return;
  }
  running = true;
  try {
    do {
      again = false;
      const sent = read();
      const key = getKey();
      const response = await fetch(API, {
        method: 'POST',
        headers: { Authorization: `Bearer ${link.pass}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ changes: changesSince(link.base, sent), key: key === link.key ? undefined : key }),
      });
      if (response.status === 401) link.pass = '';
      if (!response.ok) throw new Error(response.status === 401
        ? 'The link with Daybook ended. Open this page from Daybook again to reconnect it.'
        : 'Daybook did not take the latest changes. Trying again in a minute.');
      const reply = await response.json();
      if (link.who && link.who !== reply.who) {
        // Another person's Daybook: treat everything here as new to it.
        link = { ...link, who: reply.who, key: '', base: [] };
        again = true;
        continue;
      }
      if (getKey() === key) setKey(reply.key);
      link = { ...link, who: reply.who, key: reply.key, base: reply.parcels };
      adopt(merge(sent, read(), reply.parcels));
    } while (again);
  } finally {
    running = false;
  }
}
