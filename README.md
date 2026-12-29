# Parcel Globe

Track parcels from any carrier and see all of them at once on a globe made of dots. Each parcel shows three places:

- **Ring**: the sender
- **Dot**: the last known location. The dots around it light up.
- **Square**: the delivery address. It turns green when the parcel arrives.

A solid line is the part already travelled and a dotted line is what is left. The globe is see-through, so parcels on the far side stay visible.

## Live tracking

Carrier data comes from [17TRACK](https://www.17track.net/), which covers more than 3,000 carriers. You need your own key:

1. Create an account at [api.17track.net](https://api.17track.net/). New accounts get 200 parcels free.
2. Copy the security key from [Settings](https://api.17track.net/admin/settings).
3. On the site, choose **Connect** at the bottom of the parcel list and paste the key.

Without a key you can still add parcels and fill in the cities yourself.

### How fresh the news is

17TRACK asks each carrier by itself every 6 to 24 hours and saves the answer. While this site is open it reads that saved copy every 15 minutes, which is free. The copy can be behind what the 17TRACK website shows.

**Ask the carrier now**, on a parcel's page, gets the latest. It uses 1 of the parcels left in your 17TRACK account. 17TRACK cannot do this for USPS, Royal Mail, Australia Post and a few others.

## Daybook

[Daybook](https://open-daybook.vercel.app) can show this page and shares one parcel list with it. Open this page from Daybook once in each browser. After that, adding, editing or removing a parcel in either place shows up in the other, and the 17TRACK key is shared too. The rules for combining two lists are in `js/daybook.js`.

## Where data is kept

- Parcels and the 17TRACK key are saved in your browser only, unless you linked Daybook. Then your Daybook account keeps a copy of both. This site itself has no database and no login.
- On another device, connect the same key and choose **Add them** to bring over the parcels in your 17TRACK account. Parcels you filled in by hand stay on the device where you added them.
- City names are looked up with Open-Meteo. Tracking numbers and the key go to 17TRACK, through `api/track.py`, which does not store them.

## How it is built

No build step and no packages: plain HTML, CSS and JavaScript, plus one Python function using only the standard library.

| File | What it does |
| --- | --- |
| `js/globe.js` | The globe: WebGL dots, routes, markers, camera, mouse, touch and keyboard |
| `js/app.js` | Parcel list, details, forms, refreshing |
| `js/tracking.js` | Turns 17TRACK data into parcels |
| `js/daybook.js` | Shares the parcel list with Daybook |
| `js/places.js` | Turns carrier wording such as "LEIPZIG - GERMANY" into coordinates |
| `api/track.py` | Passes requests to 17TRACK, because it cannot be called from a web page |

Run it locally with Python 3.11 or newer:

```
python dev/serve.py          # real 17TRACK
python dev/serve.py --fake   # stand-in data, key: local-test-key-0001
python dev/test_track.py     # tests for the relay
node dev/test_tracking.mjs   # tests for keeping the newest news
node dev/test_places.mjs     # tests for reading country names
node dev/test_daybook.mjs    # tests for sharing the list
```

## Credits

Places by [Open-Meteo](https://open-meteo.com/) and [GeoNames](https://www.geonames.org/) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). Open-Meteo is free for non-commercial use. Land outlines by [Natural Earth](https://www.naturalearthdata.com/).
