import Papa from 'papaparse'
import { excelSerialToWallClock, readFirstSheet } from './xlsx'

// Jedna výpůjčka. Časy jsou "nástěnné" (Date.UTC z místního času v exportu),
// takže výpočty nezávisí na časovém pásmu prohlížeče.
export type Ride = {
  id: number
  t0: number
  t1: number
  sLat: number
  sLng: number
  eLat: number // NaN, když export cílovou polohu nemá
  eLng: number
  bike: number
  from: string
  to: string
}

export type FileReport = {
  file: string
  rows: number
  kept: number
  invalid: number
  duplicates: number
  noStart: number
  noEnd: number
}

export type DataFormat = 'auto' | 'csv' | 'xlsx'

export const FORMAT_LABELS: Record<DataFormat, string> = {
  auto: 'Rozpoznat automaticky',
  csv: 'CSV – export z Officu',
  xlsx: 'XLSX – export z nextSTATS',
}

export type Row = Record<string, unknown>

// Starý CSV export má stanice ve sloupcích start_place_id / end_place_id,
// nový XLSX v start_place / end_place. Ostatní potřebné sloupce jsou stejné.
const REQUIRED = ['uid', 'start_time', 'end_time', 'start_lat', 'start_lng', 'end_lat', 'end_lng']

export function num(v: unknown): number {
  if (v == null) return NaN
  const s = String(v).trim().replace(',', '.')
  return s ? Number(s) : NaN
}

export function wallClock(v: unknown): number {
  // XLSX může mít čas jako Excelové sériové číslo.
  if (typeof v === 'number') return Number.isFinite(v) && v > 1 ? excelSerialToWallClock(v) : NaN
  const s = String(v ?? '').trim()
  const iso = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s)
  if (iso) return Date.UTC(+iso[1], +iso[2] - 1, +iso[3], +iso[4], +iso[5], +(iso[6] ?? 0))
  const cz = /^(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s)
  if (cz) return Date.UTC(+cz[3], +cz[2] - 1, +cz[1], +cz[4], +cz[5], +(cz[6] ?? 0))
  return NaN
}

export const validCoord = (lat: number, lng: number) =>
  Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180

const isZip = async (file: File) => {
  const b = new Uint8Array(await file.slice(0, 4).arrayBuffer())
  return b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04
}

function readCsv(file: File): Promise<{ fields: string[]; rows: Row[] }> {
  return new Promise((resolve, reject) => {
    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: true,
      transformHeader: (h) => h.trim().toLowerCase(),
      complete: (res) => resolve({ fields: res.meta.fields ?? [], rows: res.data }),
      error: (err) => reject(new Error(`Soubor ${file.name} se nepodařilo přečíst: ${err.message}`)),
    })
  })
}

async function readXlsx(file: File): Promise<{ fields: string[]; rows: Row[] }> {
  let sheet
  try {
    sheet = await readFirstSheet(file)
  } catch (e) {
    throw new Error(`Soubor ${file.name} se nepodařilo přečíst jako XLSX: ${e instanceof Error ? e.message : e}.`)
  }
  const [head = [], ...body] = sheet.rows
  const fields = head.map((h) => String(h).trim().toLowerCase())
  const rows: Row[] = []
  for (const r of body) {
    if (r.every((c) => c === '')) continue
    const o: Row = {}
    fields.forEach((f, i) => { if (f) o[f] = r[i] ?? '' })
    rows.push(o)
  }
  return { fields, rows }
}

// Přečte CSV/TSV nebo XLSX jako tabulku se záhlavím převedeným na malá písmena.
export async function readTable(file: File, format: DataFormat = 'auto'): Promise<{ fields: string[]; rows: Row[] }> {
  if (file.size === 0) throw new Error(`Soubor ${file.name} je prázdný.`)
  const zip = await isZip(file)
  const kind = format === 'auto' ? (zip ? 'xlsx' : 'csv') : format
  if (kind === 'csv' && zip) {
    throw new Error(`Soubor ${file.name} je XLSX, ale jako formát je vybrané CSV. Přepni formát na XLSX (nebo Automaticky) a nahraj ho znovu.`)
  }
  if (kind === 'xlsx' && !zip) {
    throw new Error(`Soubor ${file.name} není XLSX, ale jako formát je vybrané XLSX. Přepni formát na CSV (nebo Automaticky) a nahraj ho znovu.`)
  }
  return kind === 'xlsx' ? readXlsx(file) : readCsv(file)
}

// Z exportu se berou jen sloupce potřebné pro mapu a výpočty. Jména, e-maily,
// telefony a ID zákazníků se do paměti aplikace vůbec neuloží.
export async function parseRentalsFile(file: File, format: DataFormat = 'auto'): Promise<{ rides: Ride[]; report: FileReport }> {
  const { fields, rows } = await readTable(file, format)
  const missing = REQUIRED.filter((c) => !fields.includes(c))
  if (missing.length) {
    throw new Error(`Soubor ${file.name} nevypadá jako export výpůjček z Nextbike (chybí sloupce: ${missing.join(', ')}).`)
  }
  if (!rows.length) {
    throw new Error(`Soubor ${file.name} neobsahuje žádné výpůjčky – je v něm jen řádek se záhlavím sloupců. Export byl stažený prázdný, zkontroluj při stahování vybrané město a období.`)
  }

  const fromCol = fields.includes('start_place_id') ? 'start_place_id' : 'start_place'
  const toCol = fields.includes('end_place_id') ? 'end_place_id' : 'end_place'
  const report: FileReport = { file: file.name, rows: rows.length, kept: 0, invalid: 0, duplicates: 0, noStart: 0, noEnd: 0 }
  const seen = new Set<number>()
  const rides: Ride[] = []
  for (const row of rows) {
    const id = Number(row.uid)
    if (!Number.isFinite(id)) continue
    if (seen.has(id)) { report.duplicates++; continue }
    seen.add(id)
    if (String(row.invalid ?? '').trim() === '1') { report.invalid++; continue }
    const t0 = wallClock(row.start_time)
    const t1 = wallClock(row.end_time)
    const sLat = num(row.start_lat), sLng = num(row.start_lng)
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 < t0 || !validCoord(sLat, sLng)) { report.noStart++; continue }
    let eLat = num(row.end_lat), eLng = num(row.end_lng)
    if (!validCoord(eLat, eLng)) { eLat = NaN; eLng = NaN; report.noEnd++ }
    rides.push({
      id, t0, t1, sLat, sLng, eLat, eLng,
      bike: Number(row.bike_id) || 0,
      from: String(row[fromCol] ?? '').trim(),
      to: String(row[toCol] ?? '').trim(),
    })
  }
  report.kept = rides.length
  rides.sort((a, b) => a.t0 - b.t0)
  return { rides, report }
}

export const DAY_MS = 86_400_000

export function dayKey(t: number): string {
  return new Date(t).toISOString().slice(0, 10)
}

export function dayStart(key: string): number {
  const [y, m, d] = key.split('-').map(Number)
  return Date.UTC(y, m - 1, d)
}

export function formatDay(key: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'numeric', year: 'numeric' }) {
  return new Intl.DateTimeFormat('cs-CZ', { ...opts, timeZone: 'UTC' }).format(dayStart(key))
}

export function formatClock(sec: number, withSeconds = false) {
  const s = Math.max(0, Math.min(86399, Math.floor(sec)))
  const hh = String(Math.floor(s / 3600)).padStart(2, '0')
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0')
  return withSeconds ? `${hh}:${mm}:${String(s % 60).padStart(2, '0')}` : `${hh}:${mm}`
}

export const nf = new Intl.NumberFormat('cs-CZ')
