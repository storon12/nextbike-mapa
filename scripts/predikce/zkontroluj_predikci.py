#!/usr/bin/env python3
"""Zkontroluje soubor s predikcí dřív, než se nahraje do mapy.

Počítá stavy stanic stejně jako aplikace (lib/prediction.ts): stanice se
hledá podle názvu (start_place / end_place), jinak nejbližší do 80 m.
Vypíše chyby (soubor mapa odmítne nebo zobrazí nesmysl) a varování
(soubor se zobrazí, ale predikce není konzistentní).

Použití:
    python3 scripts/predikce/zkontroluj_predikci.py soubor.csv [--van-capacity 12]
CSV/TSV jen se standardní knihovnou, XLSX potřebuje openpyxl.
Návratový kód 0 = bez chyb, 1 = chyby.
"""

import argparse
import csv
import math
import re
import sys
from collections import defaultdict
from datetime import datetime

MATCH_M = 80
TYPES = {"rental", "stock", "relocation"}


def read_rows(path):
    if path.lower().endswith(".xlsx"):
        from openpyxl import load_workbook  # pip install openpyxl
        ws = load_workbook(path, read_only=True, data_only=True).worksheets[0]
        it = ws.iter_rows(values_only=True)
        head = [str(h or "").strip().lower() for h in next(it)]
        return head, [dict(zip(head, r)) for r in it if any(c not in (None, "") for c in r)]
    with open(path, newline="", encoding="utf-8-sig") as f:
        sample = f.read(4096)
        f.seek(0)
        dialect = csv.Sniffer().sniff(sample, delimiters="\t,;")
        rd = csv.DictReader(f, dialect=dialect)
        rd.fieldnames = [h.strip().lower() for h in rd.fieldnames]
        return rd.fieldnames, list(rd)


def when(v):
    if isinstance(v, datetime):
        return v
    s = str(v or "").strip()
    m = re.match(r"(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?", s)
    if m:
        return datetime(*(int(x or 0) for x in m.groups()))
    m = re.match(r"(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?", s)
    if m:
        d, mo, y, h, mi, se = m.groups()
        return datetime(int(y), int(mo), int(d), int(h), int(mi), int(se or 0))
    return None


def fnum(v):
    try:
        return float(str(v).replace(",", "."))
    except (TypeError, ValueError):
        return math.nan


def km(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * 6371 * math.asin(math.sqrt(h))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("file")
    ap.add_argument("--van-capacity", type=int, default=None, help="max. kol v jedné dodávce")
    args = ap.parse_args()

    head, rows = read_rows(args.file)
    errors, warns = [], []
    for c in ("record_type", "start_time", "start_lat", "start_lng"):
        if c not in head:
            errors.append(f"chybí sloupec {c}")
    if errors:
        print("\n".join("CHYBA: " + e for e in errors))
        return 1

    stations = {}  # klíč -> dict
    events = defaultdict(list)  # klíč -> [(čas, 0=stav/1=změna, hodnota)]
    rides, rels, uids = [], [], set()
    for i, r in enumerate(rows, start=2):
        t = str(r.get("record_type") or "").strip().lower()
        if t not in TYPES:
            errors.append(f"řádek {i}: neznámý record_type „{t}“")
            continue
        t0 = when(r.get("start_time"))
        lat, lng = fnum(r.get("start_lat")), fnum(r.get("start_lng"))
        if t0 is None or math.isnan(lat) or math.isnan(lng):
            errors.append(f"řádek {i}: chybí nebo je špatně start_time / start_lat / start_lng")
            continue
        name = str(r.get("start_place") or "").strip()
        if t == "stock":
            b = fnum(r.get("bikes"))
            if math.isnan(b) or b < 0:
                errors.append(f"řádek {i}: stock bez platného počtu kol (bikes)")
                continue
            key = name.lower() or f"{lat:.5f},{lng:.5f}"
            cap = fnum(r.get("capacity"))
            stations.setdefault(key, {"name": name or key, "pos": (lat, lng), "cap": None})
            if not math.isnan(cap) and cap > 0:
                stations[key]["cap"] = int(cap)
            events[key].append((t0, 0, int(b)))
            continue
        uid = str(r.get("uid") or "").strip()
        if uid:
            if (t, uid) in uids:
                warns.append(f"řádek {i}: duplicitní uid {uid} (aplikace ho započítá jen jednou)")
            uids.add((t, uid))
        t1 = when(r.get("end_time"))
        elat, elng = fnum(r.get("end_lat")), fnum(r.get("end_lng"))
        if t1 is None or t1 < t0:
            errors.append(f"řádek {i}: end_time chybí nebo je před start_time")
            continue
        item = {"row": i, "t0": t0, "t1": t1, "from": name, "to": str(r.get("end_place") or "").strip(),
                "s": (lat, lng), "e": (elat, elng)}
        if t == "relocation":
            b = fnum(r.get("bikes"))
            if math.isnan(b) or b <= 0 or math.isnan(elat):
                errors.append(f"řádek {i}: relocation potřebuje bikes > 0 a cílové souřadnice")
                continue
            item["bikes"] = int(b)
            rels.append(item)
        else:
            rides.append(item)

    if not stations:
        warns.append("žádné řádky stock – stavy stanic začnou od nuly")

    def match(name, pos):
        if name and name.lower() in stations:
            return name.lower()
        if math.isnan(pos[0]):
            return None
        best, bd = None, MATCH_M / 1000
        for k, s in stations.items():
            d = km(pos, s["pos"])
            if d < bd:
                best, bd = k, d
        return best

    unmatched = 0
    for rel in rels:
        a, b = match(rel["from"], rel["s"]), match(rel["to"], rel["e"])
        if a is None or b is None:
            warns.append(f"řádek {rel['row']}: přesun z/do místa, které není mezi stanicemi (stock)")
        if a:
            events[a].append((rel["t0"], 1, -rel["bikes"]))
        if b:
            events[b].append((rel["t1"], 1, rel["bikes"]))
        if args.van_capacity and rel["bikes"] > args.van_capacity:
            warns.append(f"řádek {rel['row']}: dodávka veze {rel['bikes']} kol, víc než kapacita {args.van_capacity}")
    for ride in rides:
        a = match(ride["from"], ride["s"])
        if a:
            events[a].append((ride["t0"], 1, -1))
        else:
            unmatched += 1
        b = match(ride["to"], ride["e"])
        if b:
            events[b].append((ride["t1"], 1, 1))
    if unmatched and stations:
        warns.append(f"{unmatched} výpůjček nezačíná u žádné stanice (do {MATCH_M} m nebo podle názvu)")

    negative, over = [], []
    for k, evs in events.items():
        evs.sort(key=lambda e: (e[0], e[1]))
        v, low, high, low_t = 0, 0, 0, None
        for t, kind, x in evs:
            v = x if kind == 0 else v + x
            if v < low:
                low, low_t = v, t
            high = max(high, v)
        s = stations.get(k)
        if low < 0:
            negative.append(f"{s['name'] if s else k} (min {low} v {low_t:%H:%M})")
        if s and s["cap"] and high > s["cap"] * 1.5:
            over.append(f"{s['name']} (max {high} kol, kapacita {s['cap']})")
    if negative:
        errors.append("počet kol klesne pod nulu na stanicích: " + "; ".join(negative[:10]))
    if over:
        warns.append("stanice výrazně přeplněné (>150 % kapacity): " + "; ".join(over[:10]))

    days = sorted({r["t0"].date() for r in rides})
    print(f"Soubor: {args.file}")
    print(f"  výpůjček: {len(rides)}, stanic: {len(stations)}, přesunů: {len(rels)} "
          f"({sum(r['bikes'] for r in rels)} kol), dny: {', '.join(map(str, days)) or '–'}")
    for w in warns[:30]:
        print("VAROVÁNÍ: " + w)
    for e in errors[:30]:
        print("CHYBA: " + e)
    if not errors:
        print("OK – soubor je připravený k nahrání do mapy (režim Predikce).")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
