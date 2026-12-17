#!/usr/bin/env python3
"""Vygeneruje malý ukázkový soubor s predikcí pro prediktivní režim mapy.

Je to zároveň nejjednodušší referenční implementace simulace, která dává
konzistentní data: výpůjčka začne jen tam, kde kolo opravdu stojí, a dodávka
odveze jen kola, která na stanici jsou. Skutečná predikce (docs/PREDIKCE.md)
nahradí poptávku a cíle jízd modelem z dat jiných měst, ale smyčka simulace
a zápis souboru zůstanou stejné.

Použití:
    python3 scripts/predikce/ukazka_predikce.py [výstup.csv]
Bez argumentu zapíše docs/predikce-ukazka.csv. Jen standardní knihovna.
"""

import csv
import math
import random
import sys
from datetime import datetime, timedelta
from pathlib import Path

SEED = 7
DAY = datetime(2027, 5, 12)  # středa
CITY = "Ukázka predikce"
CENTER = (50.2092, 15.8328)  # lat, lng
VAN_CAPACITY = 12            # kol v jedné dodávce
VAN_SPEED_KMH = 20
LOAD_MIN = 6                 # nakládka / vykládka (min)
BIKE_SPEED_KMH = 12
CHECK_EVERY_MIN = 15         # jak často dispečink kontroluje stanice
SHIFT = (6 * 60, 22 * 60)    # směna dodávky (minuty od půlnoci)

STATIONS = [
    # název, vzdálenost od centra (km), směr (°), kapacita, typ (center/residential/mixed)
    ("Velké náměstí", 0.0, 0, 20, "center"),
    ("Hlavní nádraží", 1.1, 260, 24, "center"),
    ("Masarykovo náměstí", 0.7, 200, 16, "center"),
    ("Fakultní nemocnice", 2.0, 300, 16, "mixed"),
    ("Univerzita", 1.6, 330, 18, "center"),
    ("Moravské Předměstí – sever", 2.4, 120, 12, "residential"),
    ("Moravské Předměstí – jih", 2.6, 150, 12, "residential"),
    ("Slezské Předměstí", 2.2, 30, 12, "residential"),
    ("Pražské Předměstí", 1.9, 230, 12, "residential"),
    ("Kukleny", 2.8, 260, 10, "residential"),
    ("Třebeš", 3.0, 90, 10, "residential"),
    ("Aupark", 1.4, 170, 14, "mixed"),
    ("Sportovní hala", 1.3, 60, 12, "mixed"),
    ("Labská louka", 0.9, 10, 10, "mixed"),
]

# Podíl denních výpůjček v jednotlivých hodinách (pracovní den, dvě špičky).
HOURLY = [2, 1, 1, 1, 1, 3, 12, 30, 34, 18, 15, 17, 21, 20, 22, 26, 35, 38, 28, 20, 15, 11, 7, 4]
DAILY_RIDES = 420


def km(a, b):
    r = 6371
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


def offset(center, dist_km, bearing_deg):
    lat = center[0] + dist_km * math.cos(math.radians(bearing_deg)) / 111.32
    lng = center[1] + dist_km * math.sin(math.radians(bearing_deg)) / (111.32 * math.cos(math.radians(center[0])))
    return round(lat, 6), round(lng, 6)


def ts(minute):
    return (DAY + timedelta(minutes=minute)).strftime("%Y-%m-%d %H:%M:%S")


def weight(kind, hour, as_origin):
    """Ráno se jezdí z bydlení do centra, odpoledne zpět – vzniká nerovnováha."""
    morning, evening = 6 <= hour < 10, 15 <= hour < 19
    if kind == "residential":
        return 3.0 if (morning and as_origin) or (evening and not as_origin) else 1.0
    if kind == "center":
        return 3.0 if (morning and not as_origin) or (evening and as_origin) else 1.5
    return 1.5


def main(out_path):
    rnd = random.Random(SEED)
    st = []
    next_bike = 40001
    for name, d, b, cap, kind in STATIONS:
        lat, lng = offset(CENTER, d, b)
        n0 = round(cap * (0.7 if kind == "residential" else 0.45))
        bikes = list(range(next_bike, next_bike + n0))
        next_bike += n0
        st.append({"name": name, "pos": (lat, lng), "cap": cap, "kind": kind, "bikes": bikes, "n0": n0})

    rows = []
    for s in st:  # stav stanic na začátku dne
        rows.append({"record_type": "stock", "start_time": ts(0), "start_place": s["name"],
                     "start_lat": s["pos"][0], "start_lng": s["pos"][1], "bikes": s["n0"], "capacity": s["cap"]})

    arrivals = []  # (minuta, stanice, kolo)
    van_free_at = SHIFT[0]
    van_busy = None  # (minuta příjezdu, cílová stanice, kola)
    uid = 900000001
    rel_id = 1

    for minute in range(24 * 60):
        hour = minute // 60
        # 1) dojezdy a vyložení dodávky
        for a in [a for a in arrivals if a[0] <= minute]:
            st[a[1]]["bikes"].append(a[2])
            arrivals.remove(a)
        if van_busy and van_busy[0] <= minute:
            st[van_busy[1]]["bikes"].extend(van_busy[2])
            van_busy = None

        # 2) nové výpůjčky (Poissonův proces podle hodinového profilu)
        rate = DAILY_RIDES * HOURLY[hour] / sum(HOURLY) / 60
        for _ in range(sum(1 for _ in range(6) if rnd.random() < rate / 6)):
            ow = [weight(s["kind"], hour, True) for s in st]
            o = rnd.choices(range(len(st)), ow)[0]
            if not st[o]["bikes"]:
                continue  # prázdná stanice: zákazník kolo nenajde, výpůjčka nevznikne
            dw = [weight(s["kind"], hour, False) / (0.4 + km(st[o]["pos"], s["pos"])) if i != o else 0.15
                  for i, s in enumerate(st)]
            d = rnd.choices(range(len(st)), dw)[0]
            dist = km(st[o]["pos"], st[d]["pos"]) * 1.3
            dur = max(3, round(dist / BIKE_SPEED_KMH * 60 + rnd.uniform(1, 8)))
            bike = st[o]["bikes"].pop(rnd.randrange(len(st[o]["bikes"])))
            arrivals.append((minute + dur, d, bike))
            rows.append({"record_type": "rental", "uid": uid, "bike_id": bike,
                         "start_time": ts(minute), "end_time": ts(minute + dur),
                         "start_place": st[o]["name"], "end_place": st[d]["name"],
                         "start_lat": st[o]["pos"][0], "start_lng": st[o]["pos"][1],
                         "end_lat": st[d]["pos"][0], "end_lng": st[d]["pos"][1]})
            uid += 1

        # 3) dispečink: z nejplnější stanice odvézt kola na nejprázdnější
        if (van_busy is None and SHIFT[0] <= minute < SHIFT[1] and minute >= van_free_at
                and minute % CHECK_EVERY_MIN == 0):
            fill = [len(s["bikes"]) / s["cap"] for s in st]
            src = max(range(len(st)), key=lambda i: fill[i])
            dst = min(range(len(st)), key=lambda i: fill[i])
            surplus = len(st[src]["bikes"]) - round(st[src]["cap"] * 0.5)
            need = round(st[dst]["cap"] * 0.5) - len(st[dst]["bikes"])
            n = min(VAN_CAPACITY, surplus, need)
            if fill[src] >= 0.8 and n >= 3:
                load = [st[src]["bikes"].pop() for _ in range(n)]
                travel = km(st[src]["pos"], st[dst]["pos"]) * 1.4 / VAN_SPEED_KMH * 60
                t1 = minute + LOAD_MIN + round(travel)
                van_busy = (t1, dst, load)
                van_free_at = t1 + LOAD_MIN
                rows.append({"record_type": "relocation", "uid": f"R{rel_id}",
                             "start_time": ts(minute), "end_time": ts(t1),
                             "start_place": st[src]["name"], "end_place": st[dst]["name"],
                             "start_lat": st[src]["pos"][0], "start_lng": st[src]["pos"][1],
                             "end_lat": st[dst]["pos"][0], "end_lng": st[dst]["pos"][1], "bikes": n})
                rel_id += 1

    cols = ["record_type", "uid", "city", "bike_id", "start_time", "end_time", "start_place", "end_place",
            "start_lat", "start_lng", "end_lat", "end_lng", "bikes", "capacity"]
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    with open(out_path, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, cols, delimiter="\t", extrasaction="ignore")
        w.writeheader()
        for r in rows:
            r = {**r, "city": CITY}
            if isinstance(r.get("uid"), str):  # uid přesunů jako číslo, aby se nepletlo s výpůjčkami
                r["uid"] = 800000000 + int(r["uid"][1:])
            w.writerow(r)
    n_rel = sum(1 for r in rows if r["record_type"] == "relocation")
    n_ride = sum(1 for r in rows if r["record_type"] == "rental")
    print(f"{out_path}: {n_ride} výpůjček, {len(st)} stanic, {n_rel} přesunů dodávkou")


if __name__ == "__main__":
    default = Path(__file__).resolve().parents[2] / "docs" / "predikce-ukazka.csv"
    main(sys.argv[1] if len(sys.argv) > 1 else default)
