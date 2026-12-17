import { cityFinder, haversineKm, type Area, type City } from './geo'
import { num, readTable, validCoord, wallClock, type DataFormat, type FileReport, type Ride, type Row } from './rides'

// Prediktivní režim. Soubor má stejné sloupce jako export výpůjček a navíc
// sloupec record_type, který říká, co řádek znamená:
//   rental     – výpůjčka (jako v reálném exportu)
//   stock      – stav stanice: kolik kol na ní stojí v čase start_time
//   relocation – přesun kol dodávkou provozovatele ze start_place do end_place
// Celý formát je popsaný v docs/PREDIKCE.md.

export type StockRow = { name: string; lat: number; lng: number; t: number; bikes: number; capacity: number | null; city: string }

export type Relocation = {
  id: number
  t0: number
  t1: number
  sLat: number
  sLng: number
  eLat: number
  eLng: number
  bikes: number
  from: string
  to: string
  city: string
}

export type PredictionReport = FileReport & {
  stock: number
  relocations: number
  relocatedBikes: number
}

export type PredictionFile = {
  report: PredictionReport
  rides: Ride[]
  rideCity: string[]
  stock: StockRow[]
  relocations: Relocation[]
}

const REQUIRED = ['record_type', 'start_time', 'start_lat', 'start_lng']

const TYPE_ALIASES: Record<string, 'rental' | 'stock' | 'relocation'> = {
  rental: 'rental', ride: 'rental', vypujcka: 'rental', 'výpůjčka': 'rental', '': 'rental',
  stock: 'stock', station: 'stock', stav: 'stock',
  relocation: 'relocation', rebalancing: 'relocation', van: 'relocation', presun: 'relocation', 'přesun': 'relocation',
}

const str = (v: unknown) => String(v ?? '').trim()

export async function parsePredictionFile(file: File, format: DataFormat = 'auto'): Promise<PredictionFile> {
  const { fields, rows } = await readTable(file, format)
  if (!fields.includes('record_type') && fields.includes('uid')) {
    throw new Error(
      `Soubor ${file.name} vypadá jako běžný export výpůjček, ne jako predikce (chybí sloupec record_type). ` +
      'Pro reálná data přepni nahoře režim na „Reálná data“.',
    )
  }
  const missing = REQUIRED.filter((c) => !fields.includes(c))
  if (missing.length) {
    throw new Error(`Soubor ${file.name} nevypadá jako soubor s predikcí (chybí sloupce: ${missing.join(', ')}). Formát popisuje docs/PREDIKCE.md.`)
  }
  if (!rows.length) throw new Error(`Soubor ${file.name} neobsahuje žádné řádky.`)

  const report: PredictionReport = {
    file: file.name, rows: rows.length, kept: 0, invalid: 0, duplicates: 0, noStart: 0, noEnd: 0,
    stock: 0, relocations: 0, relocatedBikes: 0,
  }
  const rides: Ride[] = []
  const rideCity: string[] = []
  const stock: StockRow[] = []
  const relocations: Relocation[] = []
  const seen = new Set<number>()
  let auto = -1 // záporná ID pro řádky bez uid
  const unknownTypes = new Set<string>()

  rows.forEach((row: Row) => {
    const rawType = str(row.record_type).toLowerCase()
    const type = TYPE_ALIASES[rawType]
    if (!type) { unknownTypes.add(rawType); report.invalid++; return }
    if (str(row.invalid) === '1') { report.invalid++; return }
    const city = str(row.city)
    const t0 = wallClock(row.start_time)
    const sLat = num(row.start_lat), sLng = num(row.start_lng)
    if (!Number.isFinite(t0) || !validCoord(sLat, sLng)) { report.noStart++; return }

    if (type === 'stock') {
      const bikes = Math.round(num(row.bikes))
      if (!Number.isFinite(bikes) || bikes < 0) { report.noStart++; return }
      const cap = Math.round(num(row.capacity))
      stock.push({ name: str(row.start_place), lat: sLat, lng: sLng, t: t0, bikes, capacity: cap > 0 ? cap : null, city })
      report.stock++
      return
    }

    let id = Number(row.uid)
    if (!str(row.uid) || !Number.isFinite(id)) id = auto--
    const key = type === 'relocation' ? -1e12 - Math.abs(id) : id
    if (seen.has(key)) { report.duplicates++; return }
    seen.add(key)

    const t1 = wallClock(row.end_time)
    const eLat = num(row.end_lat), eLng = num(row.end_lng)
    const endOk = Number.isFinite(t1) && t1 >= t0 && validCoord(eLat, eLng)

    if (type === 'relocation') {
      const bikes = Math.round(num(row.bikes))
      if (!endOk || !Number.isFinite(bikes) || bikes <= 0) { report.noEnd++; return }
      relocations.push({ id, t0, t1, sLat, sLng, eLat, eLng, bikes, from: str(row.start_place), to: str(row.end_place), city })
      report.relocations++
      report.relocatedBikes += bikes
      return
    }

    if (!Number.isFinite(t1) || t1 < t0) { report.noStart++; return }
    const end = validCoord(eLat, eLng)
    if (!end) report.noEnd++
    rides.push({
      id, t0, t1, sLat, sLng,
      eLat: end ? eLat : NaN, eLng: end ? eLng : NaN,
      bike: Number(row.bike_id) || 0,
      from: str(row.start_place ?? row.start_place_id),
      to: str(row.end_place ?? row.end_place_id),
    })
    rideCity.push(city)
  })

  if (unknownTypes.size) {
    throw new Error(
      `Soubor ${file.name} obsahuje neznámé hodnoty ve sloupci record_type: ${[...unknownTypes].slice(0, 5).map((t) => `„${t}“`).join(', ')}. ` +
      'Povolené jsou rental, stock a relocation.',
    )
  }
  if (!rides.length && !relocations.length && !stock.length) {
    throw new Error(`V souboru ${file.name} není žádný platný řádek (zkontroluj časy a souřadnice).`)
  }

  // Výpůjčky seřadit podle začátku a s nimi i jejich města.
  const order = rides.map((_, i) => i).sort((a, b) => rides[a].t0 - rides[b].t0)
  report.kept = rides.length
  return {
    report,
    rides: order.map((i) => rides[i]),
    rideCity: order.map((i) => rideCity[i]),
    stock,
    relocations: relocations.sort((a, b) => a.t0 - b.t0),
  }
}

// ---------------------------------------------------------------------------
// Model pro mapu: stanice s časovou řadou počtu kol.

export type PStation = {
  key: string
  name: string
  lat: number
  lng: number
  capacity: number | null
  area: number
  // Časy událostí (ms, nástěnný čas) a počet kol po každé z nich.
  times: Float64Array
  values: Int32Array
  start: number // stav před první událostí
  min: number
}

export type PredictionModel = {
  rides: Ride[]
  rideArea: Int32Array
  areas: Area[]
  stations: PStation[]
  relocations: (Relocation & { area: number })[]
  warnings: string[]
}

const MATCH_M = 80

const stationKey = (name: string, lat: number, lng: number) =>
  name ? `n:${name.toLowerCase()}` : `p:${lat.toFixed(5)},${lng.toFixed(5)}`

export function buildPrediction(files: PredictionFile[], cities: City[]): PredictionModel {
  // --- Výpůjčky ze všech souborů (stejné uid jen jednou) ---
  const byId = new Map<number, { r: Ride; city: string }>()
  for (const f of files) f.rides.forEach((r, i) => byId.set(r.id, { r, city: f.rideCity[i] ?? '' }))
  const rideList = [...byId.values()].sort((a, b) => a.r.t0 - b.r.t0)
  const relList = new Map<number, Relocation>()
  for (const f of files) for (const r of f.relocations) relList.set(r.id, r)
  const rels = [...relList.values()].sort((a, b) => a.t0 - b.t0)

  // --- Stanice ze stavů (a z cílů přesunů, kdyby stav chyběl) ---
  type Draft = { key: string; name: string; lat: number; lng: number; capacity: number | null; city: string; events: [number, 0 | 1, number][] }
  const drafts = new Map<string, Draft>()
  const ensure = (name: string, lat: number, lng: number, city: string, capacity: number | null = null) => {
    const k = stationKey(name, lat, lng)
    let d = drafts.get(k)
    if (!d) { d = { key: k, name: name || 'Stanice bez názvu', lat, lng, capacity, city, events: [] }; drafts.set(k, d) }
    if (capacity != null) d.capacity = capacity
    return d
  }
  for (const f of files) for (const s of f.stock) ensure(s.name, s.lat, s.lng, s.city, s.capacity).events.push([s.t, 0, s.bikes])

  // Hledání stanice k místu výpůjčky: podle názvu, jinak nejbližší do 80 m.
  const grid = new Map<string, Draft[]>()
  const cell = (lat: number, lng: number) => `${Math.floor(lat * 500)}:${Math.floor(lng * 300)}`
  const index = () => {
    grid.clear()
    for (const d of drafts.values()) {
      const k = cell(d.lat, d.lng)
      const l = grid.get(k)
      if (l) l.push(d)
      else grid.set(k, [d])
    }
  }
  const match = (name: string, lat: number, lng: number): Draft | null => {
    if (name) {
      const d = drafts.get(stationKey(name, 0, 0))
      if (d) return d
    }
    if (!validCoord(lat, lng)) return null
    const gy = Math.floor(lat * 500), gx = Math.floor(lng * 300)
    let best: Draft | null = null
    let bestD = MATCH_M / 1000
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (const d of grid.get(`${gy + dy}:${gx + dx}`) ?? []) {
          const dist = haversineKm(lat, lng, d.lat, d.lng)
          if (dist < bestD) { bestD = dist; best = d }
        }
      }
    }
    return best
  }

  index()
  for (const r of rels) {
    ;(match(r.from, r.sLat, r.sLng) ?? ensure(r.from, r.sLat, r.sLng, r.city)).events.push([r.t0, 1, -r.bikes])
    index()
    ;(match(r.to, r.eLat, r.eLng) ?? ensure(r.to, r.eLat, r.eLng, r.city)).events.push([r.t1, 1, r.bikes])
    index()
  }
  let unmatched = 0
  for (const { r } of rideList) {
    const a = match(r.from, r.sLat, r.sLng)
    if (a) a.events.push([r.t0, 1, -1])
    else unmatched++
    if (Number.isFinite(r.eLat)) {
      const b = match(r.to, r.eLat, r.eLng)
      if (b) b.events.push([r.t1, 1, 1])
    }
  }

  // --- Časová řada pro každou stanici ---
  const warnings: string[] = []
  const negative: string[] = []
  const draftList = [...drafts.values()]
  const series = draftList.map((d) => {
    // Při shodném čase se nejdřív nastaví stav, potom se počítají změny.
    d.events.sort((a, b) => a[0] - b[0] || a[1] - b[1])
    const times = new Float64Array(d.events.length)
    const values = new Int32Array(d.events.length)
    let v = 0
    let min = Infinity
    d.events.forEach(([t, kind, x], i) => {
      v = kind === 0 ? x : v + x
      times[i] = t
      values[i] = v
      if (v < min) min = v
    })
    const firstSet = d.events.find((e) => e[1] === 0)
    if (min < 0) negative.push(d.name)
    return { times, values, start: firstSet && d.events[0][1] === 0 ? firstSet[2] : 0, min: Number.isFinite(min) ? min : 0 }
  })
  if (negative.length) {
    warnings.push(`Na ${negative.length} stanicích klesne počet kol pod nulu (např. ${negative.slice(0, 3).join(', ')}) – predikce nesedí se stavem stanic.`)
  }
  if (unmatched && drafts.size) {
    warnings.push(`${unmatched} výpůjček nezačíná u žádné stanice ze souboru (do 80 m nebo podle názvu), do stavů stanic se nepočítají.`)
  }
  if (!files.some((f) => f.stock.length)) {
    warnings.push('Soubor neobsahuje řádky stock se stavem stanic, počty kol na stanicích proto začínají od nuly.')
  }

  // --- Města (oblasti) ---
  // Sloupec city má přednost; jinak se vezme nejbližší město se stanicemi Nextbike.
  const nearest = cityFinder(cities)
  const custom = new Map<string, number>()
  const areaOf = (city: string, lat: number, lng: number) => {
    if (city) {
      let k = custom.get(city)
      if (k === undefined) { k = -2 - custom.size; custom.set(city, k) }
      return k
    }
    return nearest(lat, lng)
  }
  const rideArea = new Int32Array(rideList.map(({ r, city }) => areaOf(city, r.sLat, r.sLng)))
  const stations: PStation[] = draftList.map((d, i) => ({
    key: d.key, name: d.name, lat: d.lat, lng: d.lng, capacity: d.capacity,
    area: areaOf(d.city, d.lat, d.lng), ...series[i],
  }))
  const relocations = rels.map((r) => ({ ...r, area: areaOf(r.city, r.sLat, r.sLng) }))

  const acc = new Map<number, { n: number; lat: number; lng: number; k: number }>()
  const add = (a: number, lat: number, lng: number, ride: boolean) => {
    const o = acc.get(a) ?? { n: 0, lat: 0, lng: 0, k: 0 }
    if (ride) o.n++
    o.lat += lat; o.lng += lng; o.k++
    acc.set(a, o)
  }
  rideList.forEach(({ r }, i) => add(rideArea[i], r.sLat, r.sLng, true))
  for (const s of stations) add(s.area, s.lat, s.lng, false)
  const customName = new Map([...custom.entries()].map(([name, k]) => [k, name]))
  const areas: Area[] = [...acc.entries()]
    .map(([a, o]) => ({
      name: a >= 0 ? cities[a].name : a === -1 ? 'Mimo známé stanice' : customName.get(a)!,
      lat: a >= 0 && !o.k ? cities[a].lat : o.lat / o.k,
      lng: a >= 0 && !o.k ? cities[a].lng : o.lng / o.k,
      cityIndex: a,
      rides: o.n,
    }))
    .sort((x, y) => y.rides - x.rides)

  return { rides: rideList.map((x) => x.r), rideArea, areas, stations, relocations, warnings }
}

// Počet kol na stanici v čase t (ms).
export function countAt(s: PStation, t: number): number {
  const { times, values } = s
  let lo = 0, hi = times.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid] <= t) lo = mid + 1; else hi = mid }
  return lo === 0 ? s.start : values[lo - 1]
}

export type StationLevel = 'empty' | 'low' | 'ok' | 'full'

export function stationLevel(count: number, capacity: number | null): StationLevel {
  if (count <= 0) return 'empty'
  if (capacity && count >= capacity) return 'full'
  if (count <= 2 || (capacity && count / capacity <= 0.2)) return 'low'
  return 'ok'
}
