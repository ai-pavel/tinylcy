// Everything that is specific to the airport being modelled. The client, the
// server and the map builder all read it from here.

export const AIRPORT = {
  code: 'LCY',
  icao: 'EGLC',
  name: 'London City',
  title: 'Tiny LCY',
  // aerodrome reference point: the origin of the local metre grid
  origin: { lat: 51.505278, lon: 0.055278 },
  // map area: south, west, north, east
  bbox: [51.4915, 0.018, 51.5185, 0.093],
  timezone: 'Europe/London',
  mapFile: 'eglc.json',
  // London City has no jet bridges: passengers walk to the aircraft
  jetBridges: false,
  // radius of the ADS-B query round the airport, nautical miles
  trafficRadiusNm: 15,
  // rail stations shown on the map, matched to OpenStreetMap names, with the
  // TfL stop points whose arrivals are listed
  stations: [
    { key: 'LCY', name: 'London City Airport', match: 'London City Airport', stops: ['940GZZDLLCA'] },
    { key: 'KGV', name: 'King George V', match: 'King George V', stops: ['940GZZDLKGV'] },
    { key: 'PDK', name: 'Pontoon Dock', match: 'Pontoon Dock', stops: ['940GZZDLPDK'] },
  ],
  lines: { dlr: 'DLR' },
  // the light-rail line drawn with moving trains: its stations west to east,
  // and how to tell an eastbound train from its destination
  railLine: { order: ['PDK', 'LCY', 'KGV'], eastbound: /Woolwich/i },
}
