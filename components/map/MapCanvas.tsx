'use client'

import { useEffect, useImperativeHandle, useRef, type RefObject } from 'react'
import maplibregl from 'maplibre-gl'
import { MapboxOverlay } from '@deck.gl/mapbox'
import { IconLayer, PathLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers'
import { PathStyleExtension, type PathStyleExtensionProps } from '@deck.gl/extensions'
import { TripsLayer } from '@deck.gl/geo-layers'
import type { PickingInfo } from '@deck.gl/core'
import type { Station } from '@/lib/geo'
import { positionAt, type LngLat, type Trip } from '@/lib/trips'
import { formatClock, nf } from '@/lib/rides'
import { countAt, stationLevel, type PStation, type Relocation, type StationLevel } from '@/lib/prediction'

export type DrawStats = { active: number; docked: number; inVans: number; vans: number; relocDone: number }

export type MapCanvasHandle = {
  draw: (t: number, speed: number) => DrawStats
  fitTo: (bounds: [LngLat, LngLat] | null, center: LngLat, zoom?: number) => void
}

type Props = {
  handleRef: RefObject<MapCanvasHandle | null>
  trips: Trip[]
  stations: Station[]
  dark: boolean
  // Prediktivní režim (jinak prázdné pole)
  pStations: PStation[]
  relocations: Relocation[]
  dayStartMs: number
}

type Head = { trip: Trip; pos: LngLat }
type Pulse = { pos: LngLat; age: number; kind: 'start' | 'end' | 'van' }
type Dock = { st: PStation; count: number; level: StationLevel }
type Van = { rel: Relocation; pos: LngLat; left: boolean; a: number; b: number }

const STYLE = {
  light: 'https://tiles.openfreemap.org/styles/positron',
  dark: 'https://tiles.openfreemap.org/styles/dark',
}

type RGB = [number, number, number]
type Palette = { bike: RGB; station: RGB; start: RGB; end: RGB; halo: RGB; van: RGB; levels: Record<StationLevel, RGB>; label: RGB }
const PALETTE: Record<'light' | 'dark', Palette> = {
  light: {
    bike: [228, 0, 124], station: [0, 95, 149], start: [228, 0, 124], end: [0, 95, 149], halo: [255, 255, 255], van: [232, 120, 0],
    levels: { empty: [200, 38, 58], low: [214, 150, 0], ok: [0, 95, 149], full: [104, 52, 170] }, label: [255, 255, 255],
  },
  dark: {
    bike: [255, 61, 159], station: [79, 176, 230], start: [255, 61, 159], end: [79, 176, 230], halo: [10, 15, 31], van: [255, 158, 46],
    levels: { empty: [255, 92, 112], low: [240, 184, 40], ok: [60, 150, 210], full: [168, 120, 240] }, label: [10, 15, 31],
  },
}

// Barvy stavů stanic pro legendu (CSS).
export const LEVEL_CSS: Record<StationLevel, string> = {
  empty: 'rgb(200 38 58)', low: 'rgb(214 150 0)', ok: 'rgb(0 95 149)', full: 'rgb(104 52 170)',
}

function vanIcon(color: RGB, left: boolean) {
  const c = `rgb(${color.join(',')})`
  const flip = left ? ' transform="translate(48 0) scale(-1 1)"' : ''
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="36" viewBox="0 0 48 36"><g${flip}>
<path d="M3 7a3 3 0 0 1 3-3h22a3 3 0 0 1 3 3v19H3z" fill="${c}" stroke="#fff" stroke-width="2"/>
<path d="M31 12h7.5l6.5 7.5V26H31z" fill="${c}" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>
<path d="M34 14.5h4l3.6 4.3H34z" fill="#fff" opacity=".85"/>
<circle cx="11" cy="27" r="4.5" fill="#1d2540" stroke="#fff" stroke-width="2"/><circle cx="36" cy="27" r="4.5" fill="#1d2540" stroke="#fff" stroke-width="2"/>
</g></svg>`
  return { url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, width: 48, height: 36, anchorY: 18, id: `van-${left ? 'l' : 'r'}-${c}` }
}

const dashExt = [new PathStyleExtension({ dash: true })]

// Délky efektů v reálných sekundách; přepočítávají se podle rychlosti přehrávání,
// aby stopa a záblesky vypadaly stejně při 30× i 1200×.
const TRAIL_REAL_S = 1.5
const PULSE_REAL_S = 1.4

const TIP_STYLE = {
  background: 'var(--surface)',
  color: 'var(--ink)',
  border: '1px solid var(--line)',
  borderRadius: '8px',
  padding: '8px 10px',
  fontFamily: 'var(--font-sans)',
  fontSize: '13px',
  boxShadow: 'var(--shadow)',
}

const clockOf = (s: number) => formatClock(((s % 86400) + 86400) % 86400)

function tooltip(info: PickingInfo) {
  const obj = info.object as Partial<Head & Dock & Van> | undefined
  if (obj?.st) {
    const { st, count } = obj as Dock
    return {
      html: `<div style="font-weight:600">${escapeHtml(st.name)}</div>
        <div>${nf.format(count)} ${count === 1 ? 'kolo' : count >= 2 && count <= 4 ? 'kola' : 'kol'}${st.capacity ? ` z ${nf.format(st.capacity)} stojanů` : ''}</div>`,
      style: TIP_STYLE,
    }
  }
  if (obj?.rel) {
    const { rel, a, b } = obj as Van
    return {
      html: `<div style="font-weight:600">Přesun dodávkou: ${nf.format(rel.bikes)} kol</div>
        <div>${escapeHtml(rel.from || '?')} → ${escapeHtml(rel.to || '?')}</div>
        <div>${clockOf(a)}–${clockOf(b)}</div>`,
      style: TIP_STYLE,
    }
  }
  const head = obj as Head | undefined
  if (!head?.trip) return null
  const t = head.trip
  const dur = Math.round((t.b - t.a) / 60)
  return {
    html: `<div style="font-weight:600">${escapeHtml(t.from || '?')} → ${escapeHtml(t.loop ? 'zpět na stejné místo' : t.to || '?')}</div>
      <div>${clockOf(t.a)}–${clockOf(t.b)} · ${dur} min · kolo ${t.bike || '?'}</div>`,
    style: TIP_STYLE,
  }
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

export default function MapCanvas({ handleRef, trips, stations, dark, pStations, relocations, dayStartMs }: Props) {
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const overlayRef = useRef<MapboxOverlay | null>(null)
  const props = useRef({ trips, stations, dark, pStations, relocations, dayStartMs })
  useEffect(() => {
    props.current = { trips, stations, dark, pStations, relocations, dayStartMs }
  }, [trips, stations, dark, pStations, relocations, dayStartMs])
  // Pole stanic se mění jen při změně počtu kol, aby deck.gl nepřepočítával vrstvy každý snímek.
  const docks = useRef<{ src: PStation[]; counts: Int32Array; data: Dock[] }>({ src: [], counts: new Int32Array(0), data: [] })

  useEffect(() => {
    const map = new maplibregl.Map({
      container: container.current!,
      style: dark ? STYLE.dark : STYLE.light,
      center: [15.5, 49.8],
      zoom: 6.5,
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
    })
    map.touchZoomRotate.disableRotation()
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')
    const overlay = new MapboxOverlay({ interleaved: false, layers: [], getTooltip: tooltip })
    map.addControl(overlay)
    mapRef.current = map
    overlayRef.current = overlay
    return () => {
      map.remove()
      mapRef.current = null
      overlayRef.current = null
    }
    // Mapa se vytváří jen jednou; změnu motivu řeší efekt níže.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const styledDark = useRef(dark)
  useEffect(() => {
    if (styledDark.current === dark) return
    styledDark.current = dark
    mapRef.current?.setStyle(dark ? STYLE.dark : STYLE.light)
  }, [dark])

  useImperativeHandle(handleRef, () => ({
    fitTo(bounds, center, zoom = 13) {
      const map = mapRef.current
      if (!map) return
      if (bounds) map.fitBounds(bounds, { padding: { top: 120, bottom: 200, left: 60, right: 60 }, maxZoom: 15, duration: 600 })
      else map.jumpTo({ center, zoom })
    },
    draw(t, speed) {
      const overlay = overlayRef.current
      if (!overlay) return { active: 0, docked: 0, inVans: 0, vans: 0, relocDone: 0 }
      const { trips, stations, dark, pStations, relocations, dayStartMs } = props.current
      const c = PALETTE[dark ? 'dark' : 'light']
      const pulseLen = PULSE_REAL_S * speed

      const heads: Head[] = []
      const pulses: Pulse[] = []
      for (const trip of trips) {
        if (trip.a > t) break // jízdy jsou seřazené podle začátku
        if (t <= trip.b) heads.push({ trip, pos: positionAt(trip, t) })
        const sinceStart = t - trip.a
        if (sinceStart <= pulseLen) pulses.push({ pos: trip.path[0], age: sinceStart / pulseLen, kind: 'start' })
        const sinceEnd = t - trip.b
        if (sinceEnd >= 0 && sinceEnd <= pulseLen) pulses.push({ pos: trip.path[trip.path.length - 1], age: sinceEnd / pulseLen, kind: 'end' })
      }

      // --- Predikce: stavy stanic a dodávky ---
      const nowMs = dayStartMs + t * 1000
      const dc = docks.current
      if (dc.src !== pStations) docks.current = { src: pStations, counts: new Int32Array(pStations.length).fill(-1e9), data: [] }
      let changed = docks.current.data.length !== pStations.length
      let docked = 0
      pStations.forEach((st, i) => {
        const n = countAt(st, nowMs)
        docked += Math.max(0, n)
        if (docks.current.counts[i] !== n) { docks.current.counts[i] = n; changed = true }
      })
      if (changed) {
        docks.current.data = pStations.map((st, i) => {
          const count = docks.current.counts[i]
          return { st, count, level: stationLevel(count, st.capacity) }
        })
      }
      const vans: Van[] = []
      let inVans = 0
      let relocDone = 0
      for (const rel of relocations) {
        const a = (rel.t0 - dayStartMs) / 1000
        const b = (rel.t1 - dayStartMs) / 1000
        if (a > t) break // přesuny jsou seřazené podle začátku
        if (b < t) relocDone++
        if (t <= b) {
          const f = b > a ? (t - a) / (b - a) : 1
          vans.push({ rel, a, b, left: rel.eLng < rel.sLng, pos: [rel.sLng + (rel.eLng - rel.sLng) * f, rel.sLat + (rel.eLat - rel.sLat) * f] })
          inVans += rel.bikes
        }
        const vanPulse = pulseLen * 1.6
        if (t - a <= vanPulse) pulses.push({ pos: [rel.sLng, rel.sLat], age: (t - a) / vanPulse, kind: 'van' })
        if (t - b >= 0 && t - b <= vanPulse) pulses.push({ pos: [rel.eLng, rel.eLat], age: (t - b) / vanPulse, kind: 'van' })
      }
      const predict = pStations.length > 0 || relocations.length > 0

      overlay.setProps({
        layers: [
          new ScatterplotLayer<Station>({
            id: 'stations',
            data: predict ? [] : stations,
            getPosition: (s) => [s.lng, s.lat],
            getRadius: 4,
            radiusUnits: 'pixels',
            getFillColor: [...c.station, 150],
            stroked: true,
            getLineColor: [...c.halo, 200],
            lineWidthUnits: 'pixels',
            getLineWidth: 1,
          }),
          new TripsLayer<Trip>({
            id: 'trails',
            data: trips,
            getPath: (d) => d.path,
            getTimestamps: (d) => d.ts,
            getColor: c.bike,
            opacity: 0.55,
            widthUnits: 'pixels',
            getWidth: 3,
            capRounded: true,
            jointRounded: true,
            fadeTrail: true,
            trailLength: Math.max(90, TRAIL_REAL_S * speed),
            currentTime: t,
          }),
          new ScatterplotLayer<Pulse>({
            id: 'pulses',
            data: pulses.filter((p) => p.kind !== 'van'),
            getPosition: (p) => p.pos,
            getRadius: (p) => 6 + p.age * 18,
            radiusUnits: 'pixels',
            filled: false,
            stroked: true,
            lineWidthUnits: 'pixels',
            getLineWidth: 2,
            getLineColor: (p) => [...(p.kind === 'start' ? c.start : c.end), Math.round(220 * (1 - p.age))],
          }),
          new PathLayer<Van, PathStyleExtensionProps<Van>>({
            id: 'van-routes',
            data: vans,
            getPath: (v) => [[v.rel.sLng, v.rel.sLat], [v.rel.eLng, v.rel.eLat]],
            getColor: [...c.van, 200],
            widthUnits: 'pixels',
            getWidth: 2.5,
            getDashArray: [3, 2],
            dashJustified: true,
            extensions: dashExt,
          }),
          new ScatterplotLayer<Dock>({
            id: 'docks',
            data: docks.current.data,
            pickable: true,
            getPosition: (d) => [d.st.lng, d.st.lat],
            getRadius: (d) => (d.count >= 100 ? 14 : 11),
            radiusUnits: 'pixels',
            getFillColor: (d) => c.levels[d.level],
            stroked: true,
            getLineColor: c.halo,
            lineWidthUnits: 'pixels',
            getLineWidth: 2,
          }),
          new TextLayer<Dock>({
            id: 'dock-counts',
            data: docks.current.data,
            getPosition: (d) => [d.st.lng, d.st.lat],
            getText: (d) => String(d.count),
            getSize: 12,
            getColor: c.label,
            fontFamily: 'IBM Plex Sans, system-ui, sans-serif',
            fontWeight: 700,
            getTextAnchor: 'middle',
            getAlignmentBaseline: 'center',
            characterSet: '-0123456789',
          }),
          new ScatterplotLayer<Pulse>({
            id: 'van-pulses',
            data: pulses.filter((p) => p.kind === 'van'),
            getPosition: (p) => p.pos,
            getRadius: (p) => 12 + p.age * 26,
            radiusUnits: 'pixels',
            filled: false,
            stroked: true,
            lineWidthUnits: 'pixels',
            getLineWidth: 3,
            getLineColor: (p) => [...c.van, Math.round(230 * (1 - p.age))],
          }),
          new ScatterplotLayer<Head>({
            id: 'bikes',
            data: heads,
            pickable: true,
            getPosition: (h) => h.pos,
            getRadius: 6,
            radiusUnits: 'pixels',
            getFillColor: c.bike,
            stroked: true,
            getLineColor: c.halo,
            lineWidthUnits: 'pixels',
            getLineWidth: 2,
          }),
          new IconLayer<Van>({
            id: 'vans',
            data: vans,
            pickable: true,
            getPosition: (v) => v.pos,
            getIcon: (v) => vanIcon(c.van, v.left),
            getSize: 34,
            sizeUnits: 'pixels',
          }),
          new TextLayer<Van>({
            id: 'van-bikes',
            data: vans,
            getPosition: (v) => v.pos,
            getText: (v) => String(v.rel.bikes),
            getSize: 12,
            getColor: c.van,
            fontFamily: 'IBM Plex Sans, system-ui, sans-serif',
            fontWeight: 700,
            getPixelOffset: [0, -24],
            background: true,
            getBackgroundColor: c.halo,
            getBorderColor: c.van,
            getBorderWidth: 1.5,
            backgroundPadding: [5, 2, 5, 2],
            characterSet: '0123456789',
          }),
        ],
      })
      return { active: heads.length, docked, inVans, vans: vans.length, relocDone }
    },
  }))

  return <div ref={container} className="map-canvas" />
}
