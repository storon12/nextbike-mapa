'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { useData, type Mode } from '@/lib/store'
import { FORMAT_LABELS, nf, type DataFormat } from '@/lib/rides'

export function PickFiles({ className, children, id }: { className?: string; children: React.ReactNode; id?: string }) {
  const { addFiles, busy, format } = useData()
  const input = useRef<HTMLInputElement>(null)
  return (
    <label
      className={className}
      role="button"
      tabIndex={0}
      aria-disabled={busy}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.current?.click() }
      }}
    >
      <input
        ref={input}
        id={id}
        type="file"
        accept={ACCEPT[format]}
        multiple
        hidden
        onChange={(e) => {
          void addFiles([...(e.target.files ?? [])])
          e.target.value = ''
        }}
      />
      {children}
    </label>
  )
}

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const ACCEPT: Record<DataFormat, string> = {
  auto: `.csv,.tsv,.txt,.xlsx,text/csv,text/tab-separated-values,${XLSX_MIME}`,
  csv: '.csv,.tsv,.txt,text/csv,text/tab-separated-values',
  xlsx: `.xlsx,${XLSX_MIME}`,
}

// Výběr formátu nahrávaných dat: starý CSV export z Officu, nebo nový XLSX z nextSTATS.
export function FormatSelect({ compact }: { compact?: boolean }) {
  const { format, setFormat } = useData()
  return (
    <label className={compact ? 'format-select compact' : 'format-select'}>
      <span>Formát dat</span>
      <select value={format} onChange={(e) => setFormat(e.target.value as DataFormat)} aria-label="Formát nahrávaných dat">
        {(Object.keys(FORMAT_LABELS) as DataFormat[]).map((f) => (
          <option key={f} value={f}>{compact && f !== 'auto' ? f.toUpperCase() : FORMAT_LABELS[f]}</option>
        ))}
      </select>
    </label>
  )
}

// Přepínač režimu v hlavičce.
export function ModeSwitch() {
  const { mode, setMode } = useData()
  return (
    <div className="mode-switch" role="radiogroup" aria-label="Režim mapy">
      {(Object.keys(MODES) as Mode[]).map((m) => (
        <button key={m} role="radio" aria-checked={mode === m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>
          {MODES[m].short}
        </button>
      ))}
    </div>
  )
}

const MODES: Record<Mode, { short: string; title: string; text: string }> = {
  real: {
    short: 'Reálná data',
    title: 'Ukázka reálných dat',
    text: 'Přehrání skutečných výpůjček z exportu Nextbike (CSV z Officu nebo XLSX z nextSTATS).',
  },
  predict: {
    short: 'Predikce',
    title: 'Predikce',
    text: 'Predikovaný provoz z připraveného souboru: jízdy, aktuální počet kol na stanicích a přesuny kol dodávkou.',
  },
}

// Volba režimu při otevření aplikace.
function ModeChooser() {
  const { setMode } = useData()
  return (
    <div className="mode-wrap" role="dialog" aria-modal="true" aria-labelledby="mode-title">
      <div className="mode-dialog">
        <h1 id="mode-title">S jakými daty budeš pracovat?</h1>
        <div className="mode-cards">
          {(Object.keys(MODES) as Mode[]).map((m) => (
            <button key={m} className={`mode-card ${m}`} onClick={() => setMode(m)}>
              <span className="mode-icon" aria-hidden="true">{m === 'real' ? <RealIcon /> : <VanIcon />}</span>
              <strong>{MODES[m].title}</strong>
              <span>{MODES[m].text}</span>
            </button>
          ))}
        </div>
        <p className="hint">Režim jde kdykoliv přepnout v hlavičce. Data obou režimů se ukládají zvlášť.</p>
      </div>
    </div>
  )
}

function RealIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="6" cy="16" r="3.5" /><circle cx="18" cy="16" r="3.5" /><path d="M6 16l4-7h5l3 7M10 9l-1.5-3H6.5M14 6h2.5" />
    </svg>
  )
}

export function VanIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 6.5h11v9h-11zM13.5 9.5h4l3 3.2v2.8h-7" /><circle cx="6.5" cy="17" r="1.8" /><circle cx="16.5" cy="17" r="1.8" />
    </svg>
  )
}

const NAV = [
  { href: '/', label: 'Mapa jízd' },
  { href: '/eko', label: 'Eko analýza' },
]

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const { ready, mode, prediction, rides, reports, busy, error, dismissError, addFiles, removeFile } = useData()
  const [showFiles, setShowFiles] = useState(false)
  const [dragging, setDragging] = useState(false)
  const popRef = useRef<HTMLDivElement>(null)

  // Soubory jde přetáhnout kamkoliv na stránku.
  useEffect(() => {
    let depth = 0
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files')
    const enter = (e: DragEvent) => { if (hasFiles(e)) { depth++; setDragging(true) } }
    const leave = (e: DragEvent) => { if (hasFiles(e) && --depth <= 0) { depth = 0; setDragging(false) } }
    const over = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault() }
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth = 0
      setDragging(false)
      void addFiles([...(e.dataTransfer?.files ?? [])])
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragleave', leave)
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('dragover', over)
      window.removeEventListener('drop', drop)
    }
  }, [addFiles])

  useEffect(() => {
    if (!showFiles) return
    const close = (e: MouseEvent) => {
      if (!popRef.current?.contains(e.target as Node)) setShowFiles(false)
    }
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [showFiles])

  if (pathname === '/login') return <div className="app">{children}</div>

  const excluded = reports.reduce((s, r) => s + r.invalid + r.noStart, 0)
  const noEnd = reports.reduce((s, r) => s + r.noEnd, 0)

  return (
    <div className="app">
      <header className="topbar">
        <Link href="/" className="brand" aria-label="Nextbike – mapa jízd">
          <span className="logo" aria-hidden="true" />
          <span>Nextbike</span>
        </Link>
        <nav className="nav">
          {NAV.map((n) => (
            <Link key={n.href} href={n.href} aria-current={pathname === n.href ? 'page' : undefined}>
              {n.label}
            </Link>
          ))}
        </nav>
        <ModeSwitch />
        <div className="spacer" />
        {rides.length > 0 && (
          <div className="data-chip" ref={popRef}>
            <button className="btn btn-ghost" onClick={() => setShowFiles((v) => !v)} aria-expanded={showFiles}>
              <span className="fileinfo">
                {reports.length === 1 ? reports[0].file : `${reports.length} soubory`} ·{' '}
              </span>
              <b className="num">{nf.format(rides.length)}</b>&nbsp;jízd
            </button>
            {showFiles && (
              <div className="files-pop">
                <div className="label">Nahrané soubory</div>
                <ul>
                  {reports.map((r) => (
                    <li key={r.file}>
                      <span className="fname" title={r.file}>{r.file}</span>
                      <button className="btn btn-ghost" onClick={() => removeFile(r.file)}>Odebrat</button>
                      <span className="fmeta num">
                        {'stock' in r
                          ? `${nf.format(r.kept)} jízd · ${nf.format(r.stock)} stavů stanic · ${nf.format(r.relocations)} přesunů (${nf.format(r.relocatedBikes)} kol)`
                          : `${nf.format(r.kept)} jízd z ${nf.format(r.rows)} řádků`}
                      </span>
                    </li>
                  ))}
                </ul>
                {prediction?.warnings.map((w) => <p key={w} className="note warn-note">{w}</p>)}
                <p className="note">
                  Vyřazeno {nf.format(excluded)} neplatných nebo nespuštěných výpůjček a duplicit.{' '}
                  {noEnd > 0 && <>U {nf.format(noEnd)} jízd chybí cílová poloha, na mapě se nezobrazí a do ujetých km se nepočítají. </>}
                  Data jsou uložená jen v tomto prohlížeči.
                </p>
                <FormatSelect />
                <PickFiles className="btn">Přidat další soubor</PickFiles>
              </div>
            )}
          </div>
        )}
        <FormatSelect compact />
        <PickFiles className={`btn ${rides.length ? '' : 'btn-primary'}`}>{busy ? 'Načítám…' : mode === 'predict' ? 'Nahrát predikci' : 'Nahrát data'}</PickFiles>
        {process.env.NODE_ENV !== 'development' && <form
          method="post"
          action="/api/logout"
          onSubmit={() => {
            // Nahraná data nemají na zařízení zůstat po odhlášení.
            try { indexedDB.deleteDatabase('nextbike-mapa') } catch {}
          }}
        >
          <button className="btn btn-ghost logout" type="submit">Odhlásit</button>
        </form>}
      </header>
      {error && (
        <div className="banner" role="alert">
          <p>{error}</p>
          <button className="btn btn-ghost" onClick={dismissError}>Zavřít</button>
        </div>
      )}
      <main className="main">{children}</main>
      {dragging && <div className="drop-overlay">{mode === 'predict' ? 'Pusť soubor s predikcí' : 'Pusť soubor s výpůjčkami'}</div>}
      {ready && !mode && <ModeChooser />}
    </div>
  )
}
