// Country names in carrier wording lead to the right country: node dev/test_places.mjs
// Uses a stand-in for the place search, so it needs no connection.
import { locate } from '../js/places.js';

const realFetch = globalThis.fetch;
let asked;
globalThis.fetch = async (url) => {
  asked = new URL(url).searchParams.get('countryCode');
  const results = [{ name: 'Testville', country_code: asked, feature_code: 'PPL', latitude: 1, longitude: 2, population: 10 }];
  return { ok: true, json: async () => ({ results }) };
};

const COUNTRIES = {
  France: 'FR', 'United Kingdom': 'GB', Russia: 'RU', Serbia: 'RS', Benin: 'BJ', 'Burkina Faso': 'BF', 'Timor-Leste': 'TL',
  Germany: 'DE', Greece: 'GR', China: 'CN', 'United States': 'US', UK: 'GB', USA: 'US', 'Hong Kong': 'HK',
};
try {
  for (const [name, code] of Object.entries(COUNTRIES)) {
    asked = undefined;
    // The name of the place differs each time, so nothing comes from the saved answers.
    const place = await locate({ text: `TESTVILLE ${name.replace(/[^a-z]/gi, 'x')}, ${name.toUpperCase()}` });
    if (asked !== code || place?.country !== code) throw new Error(`${name}: looked in ${asked}, expected ${code}`);
  }
} finally {
  globalThis.fetch = realFetch;
}
console.log('ok');
