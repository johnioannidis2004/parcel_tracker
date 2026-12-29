// Rules for not going back to older news: node dev/test_tracking.mjs
import { isBehind, keepNews } from '../js/tracking.js';

function is(actual, expected, what) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${what}: got ${JSON.stringify(actual)}`);
}

const old = [{ time: '2026-12-27T21:10:00+01:00', text: 'Sorted' }];
const news = [{ time: '2026-12-29T06:15:00+01:00', text: 'Out for delivery' }, ...old];
const saved = (time, events) => ({ state: 'ok', synced: { time }, events });
const asked = { id: 'a', live: true, name: 'mine', carrierKey: 1, askedAt: '2026-12-29T08:00:00Z', status: 'OutForDelivery', events: news };

is(isBehind(asked, saved('2026-12-28T02:00:00Z', old)), true, 'older saved copy');
is(isBehind(asked, { state: 'pending' }), true, 'no saved copy yet');
is(isBehind(asked, saved('2026-12-28T02:00:00Z', news)), false, 'same news');
is(isBehind(asked, saved('2026-12-29T14:00:00Z', old)), false, 'carrier asked again since, and withdrew an update');
is(isBehind({ ...asked, askedAt: undefined }, saved('2026-12-28T02:00:00Z', old)), false, 'never asked on demand');
is(isBehind(asked, { state: 'unregistered' }), false, 'a problem to show');

const theirs = { id: 'a', live: true, name: 'renamed', carrierKey: 1, status: 'InTransit', events: old, needsPlaces: true };
const kept = keepNews(asked, theirs);
is([kept.name, kept.status, kept.events.length, Boolean(kept.needsPlaces)], ['renamed', 'OutForDelivery', 2, false], 'edits from Daybook, news from here');
is(keepNews(asked, { ...theirs, carrierKey: 2 }).status, 'InTransit', 'another carrier was chosen');
is(keepNews({ ...asked, askedAt: undefined }, theirs), theirs, 'never asked on demand');
is(keepNews(undefined, theirs), theirs, 'new from Daybook');
console.log('ok');
