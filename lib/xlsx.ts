// Minimální čtečka XLSX bez závislostí: rozbalí ZIP pomocí DecompressionStream
// prohlížeče a přečte první list jako tabulku. Hodnoty buněk jsou text, nebo
// číslo u číselných buněk (časy mohou být Excelové sériové číslo).

export type Cell = string | number
export type Sheet = { name: string; rows: Cell[][] }

type ZipEntry = { method: number; compSize: number; offset: number }

function readZipDir(buf: ArrayBuffer): Map<string, ZipEntry> {
  const v = new DataView(buf)
  // Konec centrálního adresáře hledáme od konce (komentář může mít až 64 kB).
  let eocd = -1
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65_557); i--) {
    if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('není to platný soubor XLSX')
  const count = v.getUint16(eocd + 10, true)
  let p = v.getUint32(eocd + 16, true)
  const dec = new TextDecoder()
  const entries = new Map<string, ZipEntry>()
  for (let i = 0; i < count; i++) {
    if (v.getUint32(p, true) !== 0x02014b50) throw new Error('poškozený soubor XLSX')
    const method = v.getUint16(p + 10, true)
    const compSize = v.getUint32(p + 20, true)
    const nameLen = v.getUint16(p + 28, true)
    const extraLen = v.getUint16(p + 30, true)
    const commentLen = v.getUint16(p + 32, true)
    const local = v.getUint32(p + 42, true)
    const name = dec.decode(new Uint8Array(buf, p + 46, nameLen))
    const lNameLen = v.getUint16(local + 26, true)
    const lExtraLen = v.getUint16(local + 28, true)
    entries.set(name, { method, compSize, offset: local + 30 + lNameLen + lExtraLen })
    p += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

async function readEntry(buf: ArrayBuffer, entries: Map<string, ZipEntry>, name: string): Promise<string | null> {
  const e = entries.get(name)
  if (!e) return null
  const data = new Uint8Array(buf, e.offset, e.compSize)
  if (e.method === 0) return new TextDecoder().decode(data)
  if (e.method !== 8) throw new Error('nepodporovaná komprese v souboru XLSX')
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return await new Response(stream).text()
}

const parseXml = (s: string) => new DOMParser().parseFromString(s, 'application/xml')

// Text z <si>/<is> včetně formátovaných úseků <r><t>, bez fonetiky <rPh>.
function richText(el: Element): string {
  let out = ''
  for (const t of el.getElementsByTagName('t')) {
    if (t.parentElement?.localName === 'rPh') continue
    out += t.textContent ?? ''
  }
  return out
}

function colIndex(ref: string): number {
  let n = 0
  for (const ch of ref) {
    const c = ch.charCodeAt(0)
    if (c < 65 || c > 90) break
    n = n * 26 + (c - 64)
  }
  return n - 1
}

function resolvePath(target: string): string {
  if (target.startsWith('/')) return target.slice(1)
  const parts = ('xl/' + target).split('/')
  const out: string[] = []
  for (const p of parts) {
    if (p === '..') out.pop()
    else if (p !== '.') out.push(p)
  }
  return out.join('/')
}

export async function readFirstSheet(file: File): Promise<Sheet> {
  const buf = await file.arrayBuffer()
  const entries = readZipDir(buf)

  const wb = await readEntry(buf, entries, 'xl/workbook.xml')
  if (!wb) throw new Error('v souboru chybí sešit Excelu')
  const sheetEl = parseXml(wb).getElementsByTagName('sheet')[0]
  if (!sheetEl) throw new Error('sešit neobsahuje žádný list')
  const name = sheetEl.getAttribute('name') ?? ''
  const rid = [...sheetEl.attributes].find((a) => a.localName === 'id')?.value

  let sheetPath = 'xl/worksheets/sheet1.xml'
  const rels = await readEntry(buf, entries, 'xl/_rels/workbook.xml.rels')
  if (rels && rid) {
    const rel = [...parseXml(rels).getElementsByTagName('Relationship')].find((r) => r.getAttribute('Id') === rid)
    const target = rel?.getAttribute('Target')
    if (target) sheetPath = resolvePath(target)
  }

  const shared: string[] = []
  const ss = await readEntry(buf, entries, 'xl/sharedStrings.xml')
  if (ss) for (const si of parseXml(ss).getElementsByTagName('si')) shared.push(richText(si))

  const xml = await readEntry(buf, entries, sheetPath)
  if (!xml) throw new Error('v souboru chybí list s daty')
  const rows: Cell[][] = []
  for (const row of parseXml(xml).getElementsByTagName('row')) {
    const cells: Cell[] = []
    let next = 0
    for (const c of row.getElementsByTagName('c')) {
      const ref = c.getAttribute('r')
      const idx = ref ? colIndex(ref) : next
      next = idx + 1
      const t = c.getAttribute('t')
      const raw = c.getElementsByTagName('v')[0]?.textContent ?? ''
      let val: Cell
      if (t === 's') val = shared[Number(raw)] ?? ''
      else if (t === 'inlineStr') val = richText(c.getElementsByTagName('is')[0] ?? c)
      else if (t === 'str' || t === 'e') val = raw
      else if (t === 'b') val = raw === '1' ? 1 : 0
      else val = raw === '' ? '' : Number(raw)
      cells[idx] = val
    }
    rows.push(Array.from(cells, (x) => x ?? ''))
  }
  return { name, rows }
}

// Excel ukládá datum jako počet dní od 30. 12. 1899 (místní čas bez pásma).
export function excelSerialToWallClock(serial: number): number {
  return Math.round((Date.UTC(1899, 11, 30) + serial * 86_400_000) / 1000) * 1000
}
