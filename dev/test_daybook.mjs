// Rules for combining this page's parcels with Daybook's: node dev/test_daybook.mjs
import assert from 'node:assert/strict';
import { changesSince, merge } from '../js/daybook.js';

const p = (id, name = id) => ({ id, name });

assert.deepEqual(changesSince([p('a'), p('b'), p('c')], [p('a'), p('b', 'new name'), p('d')]),
  [['b', p('b', 'new name'), false], ['d', p('d'), true], ['c', null, false]]);
assert.deepEqual(changesSince([p('a')], [p('a')]), []);

// Their additions, edits and removals arrive.
assert.deepEqual(merge([p('a'), p('b')], [p('a'), p('b')], [p('a', 'theirs'), p('c')]), [p('a', 'theirs'), p('c')]);
// Changes made here while the request was running survive.
assert.deepEqual(merge([p('a'), p('b')], [p('a', 'mine'), p('new')], [p('a'), p('b')]), [p('a', 'mine'), p('new')]);
console.log('ok');
