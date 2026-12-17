'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { parseRentalsFile, type DataFormat, type FileReport, type Ride } from './rides'
import { detectAreas, loadStations, type Area, type StationData } from './geo'
import { buildPrediction, parsePredictionFile, type PredictionFile, type PredictionModel, type PredictionReport } from './prediction'

type SavedFile = { report: FileReport; rides: Ride[] }
type Saved = { files: SavedFile[] }
type SavedPrediction = { files: PredictionFile[] }

// Režim mapy: reálná data z exportu, nebo predikce (včetně stavů stanic a přesunů
// dodávkou). Volí se při každém otevření aplikace; v rámci záložky prohlížeče
// si ho pamatuje sessionStorage, takže obnovení stránky se znovu neptá.
export type Mode = 'real' | 'predict'
const MODE_KEY = 'nextbike-mode'

// Nahraná data zůstávají jen v IndexedDB tohoto prohlížeče, aby se po návratu
// na stránku nemusela nahrávat znovu. Na server se nic neposílá.
const DB_NAME = 'nextbike-mapa'
const STORE = 'data'

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T | undefined> {
  try {
    const db = await openDb()
    return await new Promise<T>((resolve, reject) => {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE))
      req.onsuccess = () => resolve(req.result as T)
      req.onerror = () => reject(req.error)
    })
  } catch {
    return undefined
  }
}

type DataState = {
  ready: boolean
  mode: Mode | null
  setMode: (m: Mode) => void
  prediction: PredictionModel | null
  busy: boolean
  error: string | null
  rides: Ride[]
  reports: (FileReport | PredictionReport)[]
  areas: Area[]
  rideArea: Int32Array
  stations: StationData | null
  format: DataFormat
  setFormat: (f: DataFormat) => void
  addFiles: (files: File[]) => Promise<void>
  removeFile: (name: string) => void
  dismissError: () => void
}

const DataContext = createContext<DataState | null>(null)

export function DataProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<Saved>({ files: [] })
  const [savedPred, setSavedPred] = useState<SavedPrediction>({ files: [] })
  const [mode, setModeState] = useState<Mode | null>(null)

  const setMode = useCallback((m: Mode) => {
    setModeState(m)
    setError(null)
    try { sessionStorage.setItem(MODE_KEY, m) } catch {}
  }, [])
  const [stations, setStations] = useState<StationData | null>(null)
  const [format, setFormatState] = useState<DataFormat>('auto')

  const setFormat = useCallback((f: DataFormat) => {
    setFormatState(f)
    try { localStorage.setItem('nextbike-format', f) } catch {}
  }, [])

  useEffect(() => {
    if (window.location.pathname === '/login') return
    loadStations().then(setStations).catch(() => setError('Seznam stanic se nepodařilo načíst. Zkus stránku obnovit.'))
    Promise.all([
      idb<Saved>('readonly', (s) => s.get('saved')),
      idb<SavedPrediction>('readonly', (s) => s.get('saved-predict')),
    ]).then(([v, p]) => {
      // Vybraný formát nahrávaných dat si prohlížeč pamatuje.
      const f = localStorage.getItem('nextbike-format')
      if (f === 'csv' || f === 'xlsx' || f === 'auto') setFormatState(f)
      const m = sessionStorage.getItem(MODE_KEY)
      if (m === 'real' || m === 'predict') setModeState(m)
      if (v?.files?.length) setSaved(v)
      if (p?.files?.length) setSavedPred(p)
      setReady(true)
    })
  }, [])

  const addFiles = useCallback(async (files: File[]) => {
    if (!files.length) return
    setBusy(true)
    setError(null)
    try {
      if (mode === 'predict') {
        const results = await Promise.allSettled(files.map((f) => parsePredictionFile(f, format)))
        const errors = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected').map((r) => String(r.reason?.message ?? r.reason))
        const ok = results.filter((r): r is PromiseFulfilledResult<PredictionFile> => r.status === 'fulfilled').map((r) => r.value)
        if (errors.length) setError(errors.join(' '))
        if (!ok.length) return
        setSavedPred((prev) => {
          const names = new Set(ok.map((o) => o.report.file))
          const next = { files: [...prev.files.filter((f) => !names.has(f.report.file)), ...ok] }
          void idb('readwrite', (s) => s.put(next, 'saved-predict'))
          return next
        })
        return
      }
      const results = await Promise.allSettled(files.map((f) => parseRentalsFile(f, format)))
      const errors = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected').map((r) => String(r.reason?.message ?? r.reason))
      const ok = results.filter((r): r is PromiseFulfilledResult<{ rides: Ride[]; report: FileReport }> => r.status === 'fulfilled').map((r) => r.value)
      if (errors.length) setError(errors.join(' '))
      if (!ok.length) return
      setSaved((prev) => {
        // Soubor se stejným názvem nahradí předchozí verzi, ostatní zůstanou.
        const names = new Set(ok.map((o) => o.report.file))
        const next = { files: [...prev.files.filter((f) => !names.has(f.report.file)), ...ok] }
        void idb('readwrite', (s) => s.put(next, 'saved'))
        return next
      })
    } finally {
      setBusy(false)
    }
  }, [format, mode])

  const removeFile = useCallback((name: string) => {
    if (mode === 'predict') {
      setSavedPred((prev) => {
        const next = { files: prev.files.filter((f) => f.report.file !== name) }
        void idb('readwrite', (s) => (next.files.length ? s.put(next, 'saved-predict') : s.delete('saved-predict')))
        return next
      })
      return
    }
    setSaved((prev) => {
      const next = { files: prev.files.filter((f) => f.report.file !== name) }
      void idb('readwrite', (s) => (next.files.length ? s.put(next, 'saved') : s.delete('saved')))
      return next
    })
  }, [mode])

  // Stejná výpůjčka ve více souborech se započítá jen jednou.
  const realRides = useMemo(() => {
    if (saved.files.length === 1) return saved.files[0].rides
    const byId = new Map<number, Ride>()
    for (const f of saved.files) for (const r of f.rides) byId.set(r.id, r)
    return [...byId.values()].sort((a, b) => a.t0 - b.t0)
  }, [saved])

  const real = useMemo(
    () => (stations && realRides.length ? detectAreas(realRides, stations.cities) : { areas: [], rideArea: new Int32Array(0) }),
    [realRides, stations],
  )

  const prediction = useMemo(
    () => (stations && savedPred.files.length ? buildPrediction(savedPred.files, stations.cities) : null),
    [savedPred, stations],
  )

  const predict = mode === 'predict'
  const value: DataState = {
    ready, busy, error, stations, mode, setMode,
    prediction: predict ? prediction : null,
    areas: predict ? prediction?.areas ?? [] : real.areas,
    rideArea: predict ? prediction?.rideArea ?? new Int32Array(0) : real.rideArea,
    rides: predict ? prediction?.rides ?? [] : realRides,
    reports: predict ? savedPred.files.map((f) => f.report) : saved.files.map((f) => f.report),
    format, setFormat,
    addFiles, removeFile, dismissError: () => setError(null),
  }

  return <DataContext.Provider value={value}>{children}</DataContext.Provider>
}

export function useData() {
  const ctx = useContext(DataContext)
  if (!ctx) throw new Error('useData must be used inside DataProvider')
  return ctx
}
