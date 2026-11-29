// Simplified liveries: body, tail, accent (tail stripe / engines).
// These are colour hints only, not official artwork.

export const AIRLINES = {
  BAW: { name: 'British Airways', body: '#f4f6f9', belly: '#1b2a5c', tail: '#1b2a5c', tailArt: ['ribbon', '#c8102e', '#ffffff'], engine: '#1b2a5c', winglet: '#f4f6f9', titles: 'BRITISH AIRWAYS', titleColor: '#1b2a5c', accent: '#c8102e' },
  SHT: { name: 'British Airways Shuttle', body: '#f4f6f9', belly: '#1b2a5c', tail: '#1b2a5c', tailArt: ['ribbon', '#c8102e', '#ffffff'], engine: '#1b2a5c', winglet: '#f4f6f9', titles: 'BRITISH AIRWAYS', titleColor: '#1b2a5c', accent: '#c8102e' },
  KLC: { name: 'KLM Cityhopper', body: '#00a1de', belly: '#f1f5f8', cheat: '#00337f', tail: '#f4f6f8', tailArt: ['disc', '#00a1de'], engine: '#f1f5f8', winglet: '#00a1de', titles: 'KLM', titleColor: '#ffffff', accent: '#00a1de' },
  CLH: { name: 'Lufthansa CityLine', body: '#f4f4f4', tail: '#05164d', tailArt: ['disc', '#ffffff', '#05164d'], titles: 'Lufthansa', titleColor: '#05164d', winglet: '#05164d', accent: '#ffffff' },
  LGL: { name: 'Luxair', body: '#f6f6f6', tail: '#00a3e0', tailArt: ['half', '#0077c8'], titles: 'LUXAIR', titleColor: '#0077c8', engine: '#00a3e0', accent: '#0077c8' },
  OAW: { name: 'Helvetic Airways', body: '#f6f6f6', tail: '#e2001a', tailArt: ['cross', '#ffffff'], titles: 'helvetic', titleColor: '#e2001a', winglet: '#e2001a', accent: '#ffffff' },
  CFE: { name: 'BA CityFlyer', body: '#f4f6f9', belly: '#1b2a5c', tail: '#1b2a5c', tailArt: ['ribbon', '#c8102e', '#ffffff'], engine: '#1b2a5c', winglet: '#f4f6f9', titles: 'BRITISH AIRWAYS', titleColor: '#1b2a5c', accent: '#c8102e' },
  EFW: { name: 'BA Euroflyer', body: '#f4f6f9', belly: '#1b2a5c', tail: '#1b2a5c', tailArt: ['ribbon', '#c8102e', '#ffffff'], engine: '#1b2a5c', winglet: '#f4f6f9', titles: 'BRITISH AIRWAYS', titleColor: '#1b2a5c', accent: '#c8102e' },
  VIR: { name: 'Virgin Atlantic', body: '#f6f4f5', tail: '#da0530', accent: '#5b0f2e' },
  AAL: { name: 'American Airlines', body: '#c9d1d7', tail: '#0078d2', accent: '#c30019' },
  UAL: { name: 'United', body: '#f2f4f7', tail: '#0a2f6b', accent: '#2f7dd1', belly: '#2f6db5' },
  DAL: { name: 'Delta', body: '#f3f4f6', tail: '#0a2b5c', accent: '#c01933', belly: '#0a2b5c' },
  ACA: { name: 'Air Canada', body: '#f3f3f3', tail: '#111111', accent: '#d22630' },
  WJA: { name: 'WestJet', body: '#f3f3f3', tail: '#00a7b5', accent: '#1d3c6e' },
  JBU: { name: 'JetBlue', body: '#f3f4f6', tail: '#003876', accent: '#2b74c7' },
  DLH: { name: 'Lufthansa', body: '#f4f4f4', tail: '#05164d', tailArt: ['disc', '#ffffff', '#05164d'], titles: 'Lufthansa', titleColor: '#05164d', winglet: '#05164d', accent: '#ffffff' },
  SWR: { name: 'Swiss', body: '#f6f6f6', tail: '#e30613', tailArt: ['cross', '#ffffff'], titles: 'SWISS', titleColor: '#e30613', winglet: '#e30613', accent: '#ffffff' },
  AUA: { name: 'Austrian', body: '#f6f6f6', tail: '#e5022d', tailArt: ['bands', ['#ffffff']], titles: 'Austrian', titleColor: '#e5022d', accent: '#ffffff' },
  BEL: { name: 'Brussels Airlines', body: '#f4f4f4', tail: '#00205b', accent: '#e4002b' },
  AFR: { name: 'Air France', body: '#f6f6f6', tail: '#f6f6f6', tailArt: ['bands', ['#002157', '#002157', '#e3001b']], titles: 'AIRFRANCE', titleColor: '#002157', accent: '#002157', stripe: '#e3001b' },
  KLM: { name: 'KLM', body: '#00a1de', belly: '#f1f5f8', cheat: '#00337f', tail: '#f4f6f8', tailArt: ['disc', '#00a1de'], engine: '#f1f5f8', winglet: '#00a1de', titles: 'KLM', titleColor: '#ffffff', accent: '#00a1de' },
  IBE: { name: 'Iberia', body: '#f6f6f6', tail: '#d7192d', tailArt: ['half', '#fcb813'], titles: 'IBERIA', titleColor: '#d7192d', accent: '#fcb813' },
  VLG: { name: 'Vueling', body: '#f6f6f6', tail: '#ffcc00', accent: '#4d4d4d' },
  EIN: { name: 'Aer Lingus', body: '#f4f6f5', tail: '#006272', tailArt: ['disc', '#6ac04d'], titles: 'Aer Lingus', titleColor: '#006272', engine: '#006272', winglet: '#006272', accent: '#6ac04d' },
  ICE: { name: 'Icelandair', body: '#f4f4f4', tail: '#002d72', accent: '#f9b000' },
  SAS: { name: 'SAS', body: '#f3f3f3', tail: '#00205b', accent: '#00205b' },
  FIN: { name: 'Finnair', body: '#f6f6f6', tail: '#0b1560', accent: '#0b1560' },
  TAP: { name: 'TAP Air Portugal', body: '#f6f6f6', tail: '#e30613', accent: '#00a650' },
  AEE: { name: 'Aegean', body: '#f6f6f6', tail: '#0b2b6b', accent: '#3fa9f5' },
  ITY: { name: 'ITA Airways', body: '#0b3c8e', belly: '#0b3c8e', tail: '#f4f4f4', tailArt: ['bands', ['#009246', '#ffffff', '#ce2b37']], titles: 'ITA AIRWAYS', titleColor: '#ffffff', engine: '#0b3c8e', winglet: '#0b3c8e', accent: '#009246' },
  LOT: { name: 'LOT Polish', body: '#f4f4f4', tail: '#11397e', tailArt: ['disc', '#ffffff'], titles: 'LOT', titleColor: '#11397e', accent: '#ffffff' },
  THY: { name: 'Turkish Airlines', body: '#f6f6f6', tail: '#c8102e', accent: '#ffffff' },
  UAE: { name: 'Emirates', body: '#f6f6f6', tail: '#d71a21', accent: '#00843d' },
  QTR: { name: 'Qatar Airways', body: '#f2efed', tail: '#5c0632', accent: '#5c0632' },
  ETD: { name: 'Etihad', body: '#eae4da', tail: '#c6a878', accent: '#8c6b3f' },
  GFA: { name: 'Gulf Air', body: '#f6f6f6', tail: '#b4975a', accent: '#c8102e' },
  OMA: { name: 'Oman Air', body: '#f6f6f6', tail: '#2b7a78', accent: '#c4a464' },
  SVA: { name: 'Saudia', body: '#f3f1ec', tail: '#1e7a5b', accent: '#b18c4c' },
  KAC: { name: 'Kuwait Airways', body: '#f6f6f6', tail: '#003c71', accent: '#00a3d9' },
  RJA: { name: 'Royal Jordanian', body: '#f2f2f2', tail: '#5b2a41', accent: '#c7a66b' },
  ELY: { name: 'El Al', body: '#f6f6f6', tail: '#0d3d8e', accent: '#0d3d8e' },
  MSR: { name: 'EgyptAir', body: '#f6f6f6', tail: '#0a2a5c', accent: '#c4a34b' },
  RAM: { name: 'Royal Air Maroc', body: '#f6f6f6', tail: '#c8102e', accent: '#00843d' },
  ETH: { name: 'Ethiopian', body: '#f6f6f6', tail: '#2f8f3d', accent: '#f2c500', stripe: '#d0202e' },
  KQA: { name: 'Kenya Airways', body: '#f6f6f6', tail: '#c8102e', accent: '#111111' },
  SAA: { name: 'South African', body: '#f6f6f6', tail: '#003a70', accent: '#f2a900' },
  AIC: { name: 'Air India', body: '#f6f6f6', tail: '#c8102e', accent: '#7b2a8c' },
  PIA: { name: 'PIA', body: '#f6f6f6', tail: '#00693e', accent: '#00693e' },
  ALK: { name: 'SriLankan', body: '#f6f6f6', tail: '#1f3e8c', accent: '#e4572e' },
  SIA: { name: 'Singapore Airlines', body: '#f6f6f6', tail: '#003a70', accent: '#f2a900' },
  MAS: { name: 'Malaysia Airlines', body: '#f6f6f6', tail: '#003b7e', accent: '#d71920' },
  THA: { name: 'Thai Airways', body: '#f6f6f6', tail: '#5b2a86', accent: '#d4a72c' },
  CPA: { name: 'Cathay Pacific', body: '#f0f2f2', tail: '#006564', accent: '#006564' },
  CCA: { name: 'Air China', body: '#f6f6f6', tail: '#f6f6f6', accent: '#d71920', stripe: '#d71920' },
  CES: { name: 'China Eastern', body: '#f6f6f6', tail: '#c8102e', accent: '#0a3d91' },
  CSN: { name: 'China Southern', body: '#f6f6f6', tail: '#5fa4d6', accent: '#d71920' },
  JAL: { name: 'Japan Airlines', body: '#f6f6f6', tail: '#f6f6f6', accent: '#cc0000', stripe: '#cc0000' },
  ANA: { name: 'All Nippon Airways', body: '#f6f6f6', tail: '#13448f', accent: '#13448f' },
  KAL: { name: 'Korean Air', body: '#a9d3ec', tail: '#f6f6f6', accent: '#1a4f9c', stripe: '#d71920' },
  AAR: { name: 'Asiana', body: '#eeeeea', tail: '#8c8c8c', accent: '#c8102e' },
  VIV: { name: 'Vietnam Airlines', body: '#f6f6f6', tail: '#00557f', accent: '#d4a72c' },
  QFA: { name: 'Qantas', body: '#f6f6f6', tail: '#e40000', accent: '#ffffff' },
  ANZ: { name: 'Air New Zealand', body: '#f6f6f6', tail: '#111111', accent: '#ffffff' },
  LAN: { name: 'LATAM', body: '#f6f6f6', tail: '#1b0088', accent: '#e8114b' },
  TAM: { name: 'LATAM Brasil', body: '#f6f6f6', tail: '#1b0088', accent: '#e8114b' },
  AVA: { name: 'Avianca', body: '#f6f6f6', tail: '#da291c', accent: '#da291c' },
  AMX: { name: 'Aeroméxico', body: '#f6f6f6', tail: '#0b2343', accent: '#0b2343' },
  LOG: { name: 'Loganair', body: '#f6f6f6', tail: '#21307a', tailArt: ['bands', ['#c8102e', '#21307a', '#c8102e']], titles: 'Loganair', titleColor: '#21307a', accent: '#c8102e' },
  BCS: { name: 'DHL', body: '#ffcc00', tail: '#ffcc00', accent: '#d40511' },
  DHK: { name: 'DHL Air UK', body: '#ffcc00', tail: '#ffcc00', accent: '#d40511' },
  FDX: { name: 'FedEx', body: '#f6f6f6', tail: '#4d148c', accent: '#ff6600' },
  UPS: { name: 'UPS', body: '#5e4b3c', tail: '#351c15', accent: '#ffb500' },
  CLX: { name: 'Cargolux', body: '#f6f6f6', tail: '#c8102e', accent: '#0b2b6b' },
  GTI: { name: 'Atlas Air', body: '#f6f6f6', tail: '#0b2b6b', accent: '#c8102e' },
  RRR: { name: 'Royal Air Force', body: '#8c9399', tail: '#8c9399', accent: '#3d4247' },
}

const UNKNOWN_TAILS = ['#5b7fa6', '#7a6aa0', '#5f9a8b', '#b0785a', '#7d8a96', '#a05c6b']

// Aircraft parked without a flight number only broadcast their registration;
// for the home carrier the registration usually gives the operator away.
const REG_HINTS = [[/^G-LC[A-Z]/, 'CFE']]

export function airlineOf(callsign, reg) {
  const m = callsign && callsign.match(/^([A-Z]{3})\d/)
  if (m) return { code: m[1], ...(AIRLINES[m[1]] || {}) }
  const hint = reg && REG_HINTS.find(([re]) => re.test(reg))
  if (hint) return { code: hint[1], ...AIRLINES[hint[1]] }
  return null
}

export function liveryOf(callsign, hex, reg) {
  const a = airlineOf(callsign, reg)
  if (a && a.body) return a
  let h = 0
  for (const ch of hex || '') h = (h * 31 + ch.charCodeAt(0)) >>> 0
  const tail = UNKNOWN_TAILS[h % UNKNOWN_TAILS.length]
  return { code: a?.code || null, name: null, body: '#eef0f2', tail, accent: tail }
}

// length, span (metres), engines, display name
export const TYPES = {
  A318: [31.4, 34.1, 2, 'Airbus A318'],
  A319: [33.8, 35.8, 2, 'Airbus A319'],
  A320: [37.6, 35.8, 2, 'Airbus A320'],
  A321: [44.5, 35.8, 2, 'Airbus A321'],
  A19N: [33.8, 35.8, 2, 'Airbus A319neo'],
  A20N: [37.6, 35.8, 2, 'Airbus A320neo'],
  A21N: [44.5, 35.8, 2, 'Airbus A321neo'],
  A332: [58.8, 60.3, 2, 'Airbus A330-200'],
  A333: [63.7, 60.3, 2, 'Airbus A330-300'],
  A338: [58.8, 64.0, 2, 'Airbus A330-800'],
  A339: [63.7, 64.0, 2, 'Airbus A330-900'],
  A343: [63.6, 60.3, 4, 'Airbus A340-300'],
  A346: [75.3, 63.5, 4, 'Airbus A340-600'],
  A359: [66.8, 64.8, 2, 'Airbus A350-900'],
  A35K: [73.8, 64.8, 2, 'Airbus A350-1000'],
  A388: [72.7, 79.8, 4, 'Airbus A380'],
  BCS1: [35.0, 35.1, 2, 'Airbus A220-100'],
  BCS3: [38.7, 35.1, 2, 'Airbus A220-300'],
  B737: [33.6, 35.8, 2, 'Boeing 737-700'],
  B738: [39.5, 35.8, 2, 'Boeing 737-800'],
  B739: [42.1, 35.8, 2, 'Boeing 737-900'],
  B38M: [39.5, 35.9, 2, 'Boeing 737 MAX 8'],
  B39M: [42.2, 35.9, 2, 'Boeing 737 MAX 9'],
  B744: [70.7, 64.4, 4, 'Boeing 747-400'],
  B748: [76.3, 68.4, 4, 'Boeing 747-8'],
  B752: [47.3, 38.0, 2, 'Boeing 757-200'],
  B763: [54.9, 47.6, 2, 'Boeing 767-300'],
  B764: [61.4, 51.9, 2, 'Boeing 767-400'],
  B772: [63.7, 60.9, 2, 'Boeing 777-200'],
  B77L: [63.7, 64.8, 2, 'Boeing 777-200LR'],
  B77W: [73.9, 64.8, 2, 'Boeing 777-300ER'],
  B778: [70.9, 71.8, 2, 'Boeing 777-8'],
  B779: [76.7, 71.8, 2, 'Boeing 777-9'],
  B788: [56.7, 60.1, 2, 'Boeing 787-8'],
  B789: [62.8, 60.1, 2, 'Boeing 787-9'],
  B78X: [68.3, 60.1, 2, 'Boeing 787-10'],
  E170: [29.9, 26.0, 2, 'Embraer 170'],
  E175: [31.7, 26.0, 2, 'Embraer 175'],
  E190: [36.2, 28.7, 2, 'Embraer 190'],
  E195: [38.7, 28.7, 2, 'Embraer 195'],
  E290: [36.3, 33.7, 2, 'Embraer E190-E2'],
  E295: [41.5, 35.1, 2, 'Embraer E195-E2'],
  AT76: [27.2, 27.1, 2, 'ATR 72-600'],
  DH8D: [32.8, 28.4, 2, 'Dash 8-400'],
  CRJ9: [36.4, 24.9, 2, 'Bombardier CRJ900'],
  GLF6: [30.4, 30.4, 2, 'Gulfstream G650'],
  GLF5: [29.4, 28.5, 2, 'Gulfstream G550'],
  GLEX: [30.3, 28.6, 2, 'Bombardier Global Express'],
  GL7T: [33.8, 31.7, 2, 'Bombardier Global 7500'],
  CL35: [20.9, 19.5, 2, 'Challenger 350'],
  CL60: [20.9, 19.6, 2, 'Challenger 650'],
  F900: [20.2, 19.3, 3, 'Dassault Falcon 900'],
  FA7X: [23.2, 26.2, 3, 'Dassault Falcon 7X'],
  PC12: [14.4, 16.3, 1, 'Pilatus PC-12'],
  EC35: [12.2, 10.2, 0, 'Airbus H135'],
  EC45: [13.0, 11.0, 0, 'Airbus H145'],
  A139: [16.7, 13.8, 0, 'Leonardo AW139'],
  A169: [14.6, 12.1, 0, 'Leonardo AW169'],
}

const BY_CATEGORY = {
  A1: [10, 11, 1],
  A2: [20, 20, 2],
  A3: [38, 35, 2],
  A4: [47, 38, 2],
  A5: [66, 62, 2],
  A6: [15, 10, 1],
  A7: [13, 11, 0],
}

export function dimensionsOf(type, category) {
  const t = TYPES[type]
  if (t) return { length: t[0], span: t[1], engines: t[2], name: t[3], rotor: t[2] === 0 }
  const c = BY_CATEGORY[category] || BY_CATEGORY.A3
  return { length: c[0], span: c[1], engines: c[2], name: null, rotor: category === 'A7' }
}
