// Made-up parcels for trying the globe. They are marked as samples everywhere.

const CITIES = {
  shenzhen: [22.55, 114.07, 'Shenzhen, China', 'CN'],
  leipzig: [51.34, 12.37, 'Leipzig, Germany', 'DE'],
  london: [51.51, -0.13, 'London, United Kingdom', 'GB'],
  kyoto: [35.02, 135.75, 'Kyoto, Japan', 'JP'],
  anchorage: [61.22, -149.9, 'Anchorage, United States', 'US'],
  chicago: [41.85, -87.65, 'Chicago, United States', 'US'],
  bogota: [4.61, -74.08, 'Bogotá, Colombia', 'CO'],
  miami: [25.77, -80.19, 'Miami, United States', 'US'],
  toronto: [43.7, -79.42, 'Toronto, Canada', 'CA'],
  saoPaulo: [-23.55, -46.64, 'São Paulo, Brazil', 'BR'],
  lisbon: [38.72, -9.13, 'Lisbon, Portugal', 'PT'],
  sydney: [-33.87, 151.21, 'Sydney, Australia', 'AU'],
  singapore: [1.29, 103.85, 'Singapore', 'SG'],
  capeTown: [-33.93, 18.42, 'Cape Town, South Africa', 'ZA'],
  nairobi: [-1.28, 36.82, 'Nairobi, Kenya', 'KE'],
  mumbai: [19.07, 72.88, 'Mumbai, India', 'IN'],
};

const SAMPLES = [
  ['Headphones', 'InTransit', 'shenzhen', 'leipzig', 'london', [[5, 'Departed sorting centre', 'leipzig'], [31, 'Arrived at sorting centre', 'leipzig'], [74, 'Picked up', 'shenzhen']]],
  ['Ceramic mugs', 'InTransit', 'kyoto', 'anchorage', 'chicago', [[11, 'In transit', 'anchorage'], [40, 'Picked up', 'kyoto']]],
  ['Coffee beans', 'Exception', 'bogota', 'miami', 'toronto', [[20, 'Held by customs: invoice needed', 'miami'], [52, 'Picked up', 'bogota']]],
  ['Surfboard fins', 'InTransit', 'sydney', 'singapore', 'capeTown', [[8, 'Arrived at hub', 'singapore'], [33, 'Picked up', 'sydney']]],
  ['Woven basket', 'OutForDelivery', 'nairobi', 'mumbai', 'mumbai', [[2, 'With the delivery driver', 'mumbai'], [70, 'Picked up', 'nairobi']]],
  ['Vinyl records', 'Delivered', 'saoPaulo', 'lisbon', 'lisbon', [[26, 'Delivered', 'lisbon'], [120, 'Picked up', 'saoPaulo']]],
];

export function buildSamples() {
  const place = (id) => {
    const [lat, lng, label, country] = CITIES[id];
    return { lat, lng, label, country, precision: 'city' };
  };
  const hoursAgo = (hours) => new Date(Date.now() - hours * 3600e3).toISOString();
  return SAMPLES.map(([name, status, sender, last, dest, events], index) => ({
    id: `sample-${index + 1}`,
    number: `SAMPLE-00${index + 1}`,
    name,
    sample: true,
    live: false,
    status,
    carrierName: 'Sample carrier',
    sender: place(sender),
    last: { ...place(last), time: hoursAgo(events[0][0]) },
    dest: place(dest),
    events: events.map(([hours, text, where]) => ({ time: hoursAgo(hours), text, location: CITIES[where][2] })),
    addedAt: hoursAgo(events.at(-1)[0]),
  }));
}
