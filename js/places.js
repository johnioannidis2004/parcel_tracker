// Turns place names into coordinates with the Open-Meteo geocoder (GeoNames data).
// A place is { lat, lng, label, country, precision: 'city' | 'country' }.

const API = 'https://geocoding-api.open-meteo.com/v1/search';
const CACHE_KEY = 'parcel-globe.places.v1';
const CACHE_LIMIT = 600;

const cache = new Map(readCache());

function readCache() {
  try {
    return Object.entries(JSON.parse(localStorage.getItem(CACHE_KEY)) || {});
  } catch {
    return [];
  }
}

function remember(key, value) {
  cache.set(key, value);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(cache)));
  } catch { /* storage is full or blocked: the in-memory copy still works */ }
}

async function query(name, { country = '', count = 10 } = {}) {
  const key = `${name.toLowerCase()}|${country}|${count}`;
  if (cache.has(key)) return cache.get(key);
  const url = `${API}?${new URLSearchParams({ name, count, language: 'en', ...(country && { countryCode: country }) })}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error('Place search is not available right now.');
  const results = ((await response.json()).results || []).map((r) => ({
    name: r.name, country: r.country_code, region: r.admin1 || '', kind: r.feature_code || '',
    lat: r.latitude, lng: r.longitude, population: r.population || 0,
  }));
  remember(key, results);
  return results;
}

/* ---------- countries ---------- */

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
const countryCodes = new Map();
for (let a = 65; a <= 90; a++) {
  for (let b = 65; b <= 90; b++) {
    const code = String.fromCharCode(a, b);
    const name = regionNames.of(code);
    // Retired codes share a name with the current one (FX and FR are both "France") and find no places.
    const current = new Intl.Locale(`und-${code}`).region === code;
    if (current && name !== code) countryCodes.set(name.toLowerCase(), code);
  }
}
const ALIASES = {
  usa: 'US', 'u.s.a.': 'US', 'united states of america': 'US', uk: 'GB', 'great britain': 'GB', england: 'GB',
  scotland: 'GB', wales: 'GB', 'northern ireland': 'GB', korea: 'KR', 'republic of korea': 'KR', 'korea, republic of': 'KR',
  'russian federation': 'RU', 'hong kong': 'HK', 'hong kong sar': 'HK', macau: 'MO', macao: 'MO', 'viet nam': 'VN',
  'czech republic': 'CZ', turkey: 'TR', turkiye: 'TR', uae: 'AE', 'mainland china': 'CN', 'peoples republic': 'CN',
  "people's republic of china": 'CN', 'the netherlands': 'NL', holland: 'NL', myanmar: 'MM', burma: 'MM',
};
for (const [name, code] of Object.entries(ALIASES)) countryCodes.set(name, code);

export function countryName(code) {
  try {
    return regionNames.of(code);
  } catch {
    return code;
  }
}

async function findCountry(code) {
  if (!/^[A-Z]{2}$/.test(code || '')) return null;
  const name = countryName(code);
  const results = await query(name, { country: code });
  const match = results.find((r) => r.kind.startsWith('PCL')) || results[0];
  return match ? { lat: match.lat, lng: match.lng, label: name, country: code, precision: 'country' } : null;
}

/* ---------- cities ---------- */

const US_STATES = Object.fromEntries((
  'AL Alabama,AK Alaska,AZ Arizona,AR Arkansas,CA California,CO Colorado,CT Connecticut,DE Delaware,FL Florida,'
  + 'GA Georgia,HI Hawaii,ID Idaho,IL Illinois,IN Indiana,IA Iowa,KS Kansas,KY Kentucky,LA Louisiana,ME Maine,'
  + 'MD Maryland,MA Massachusetts,MI Michigan,MN Minnesota,MS Mississippi,MO Missouri,MT Montana,NE Nebraska,'
  + 'NV Nevada,NH New Hampshire,NJ New Jersey,NM New Mexico,NY New York,NC North Carolina,ND North Dakota,OH Ohio,'
  + 'OK Oklahoma,OR Oregon,PA Pennsylvania,RI Rhode Island,SC South Carolina,SD South Dakota,TN Tennessee,TX Texas,'
  + 'UT Utah,VT Vermont,VA Virginia,WA Washington,WV West Virginia,WI Wisconsin,WY Wyoming'
).split(',').map((entry) => [entry.slice(0, 2), entry.slice(3)]));

const label = (r) => {
  const country = countryName(r.country);
  return r.name === country ? r.name : `${r.name}, ${country}`;
};
const toPlace = (r) => ({ lat: r.lat, lng: r.lng, label: label(r), country: r.country, precision: 'city' });

/** Suggestions for the From / To fields. */
export async function suggestPlaces(text) {
  const results = await query(text.trim(), { count: 6 });
  return results.map((r) => ({
    label: label(r),
    hint: r.kind.startsWith('PCL') ? 'Country' : r.region,
    value: { ...toPlace(r), precision: r.kind.startsWith('PCL') ? 'country' : 'city' },
  }));
}

/** Best match for text typed without choosing a suggestion, e.g. "Lyon" or "Lyon, France". */
export async function findPlace(text) {
  return fromText(text, '');
}

async function findCity(name, { country = '', state = '' } = {}) {
  if (name.length < 2) return null;
  let results = (await query(name, { country })).filter((r) => !r.kind.startsWith('PCL'));
  if (state) {
    const wanted = state.toLowerCase();
    const inState = results.filter((r) => r.region.toLowerCase() === wanted);
    if (inState.length) results = inState;
  }
  const exact = results.filter((r) => r.name.toLowerCase() === name.toLowerCase());
  const best = (exact.length ? exact : results).sort((a, b) => b.population - a.population)[0];
  return best ? toPlace(best) : null;
}

/* ---------- carrier wording, e.g. "LEIPZIG - GERMANY" or "Los Angeles, CA" ---------- */

const FACILITY_WORDS = new RegExp(`\\b(${[
  'international', 'intl', 'int\'l', 'distribution', 'sorting', 'sort', 'processing', 'operations?', 'logistics', 'delivery',
  'service', 'customs', 'airport', 'gateway', 'facility', 'cent(?:er|re)', 'hub', 'depot', 'warehouse', 'office',
  'station', 'terminal', 'branch', 'post', 'mail', 'unit', 'parcel', 'regional', 'network', 'city', 'area',
  'isc', 'nmc', 'ndc', 'dc', 'usps', 'dhl', 'ups', 'fedex', 'tnt', 'gls', 'dpd', 'ems',
].join('|')})\\b\\.?`, 'gi');

const tidy = (text) => text.replace(/[\d#_*]+/g, ' ').replace(/\s+/g, ' ').trim();

async function fromText(text, knownCountry) {
  const plain = text.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ');
  const parts = plain.split(/\s*[,;/|]\s*|\s+[-–]\s+/).map(tidy).filter(Boolean);
  if (!parts.length) return null;

  let country = knownCountry;
  let hint = '';
  const names = [];
  for (const part of parts) {
    const code = countryCodes.get(part.toLowerCase());
    if (code) country = country || code;
    else if (/^[A-Z]{2}$/.test(part)) hint = part; // "CA": California, or Canada
    else names.push(part);
  }

  for (const name of [...names, ...names.map((n) => tidy(n.replace(FACILITY_WORDS, ' ')))]) {
    if (!name) continue;
    if (country) {
      const city = await findCity(name, { country, state: country === 'US' ? US_STATES[hint] : '' });
      if (city) return city;
    } else if (hint) {
      const options = [];
      if (US_STATES[hint]) {
        const found = (await query(name, { country: 'US' })).filter((r) => r.region === US_STATES[hint]);
        options.push(...found);
      }
      options.push(...await query(name, { country: hint }));
      const best = options.sort((a, b) => b.population - a.population)[0];
      if (best) return toPlace(best);
    } else {
      const city = await findCity(name);
      if (city) return city;
    }
  }
  if (country) return findCountry(country);
  if (hint && countryName(hint) !== hint) return findCountry(hint);
  return null;
}

/** Best place for what a carrier reported: coordinates, then city, then free text, then country. */
export async function locate({ lat, lng, city, state, country, text } = {}) {
  const code = /^[A-Za-z]{2}$/.test(country || '') ? country.toUpperCase() : countryCodes.get((country || '').toLowerCase()) || '';
  if (Number.isFinite(lat) && Number.isFinite(lng) && (lat || lng)) {
    const name = [city, code && countryName(code)].filter(Boolean).join(', ') || text || `${lat.toFixed(1)}, ${lng.toFixed(1)}`;
    return { lat, lng, label: name, country: code, precision: 'city' };
  }
  if (city) {
    const found = await findCity(tidy(city), { country: code, state: US_STATES[state] || state || '' });
    if (found) return found;
  }
  if (text) {
    const found = await fromText(text, code);
    if (found) return found;
  }
  return findCountry(code);
}
