# Prediktivní režim mapy – formát dat a postup predikce

Tento dokument je určený hlavně pro Clauda (nebo kohokoliv), kdo bude za týden nebo za rok
připravovat predikci provozu sdílených kol pro mapu v tomto repozitáři a nemá kontext
z dřívějších rozhovorů. Obsahuje všechno potřebné: k čemu predikce slouží, přesný formát
souboru, pravidla konzistence, postup výpočtu z dat jiných měst a kontrolu výsledku.

> **Rychlý start pro Clauda:** přečti si sekce 2 (formát) a 3 (pravidla), potom postupuj
> podle sekce 4. Vzorová simulace je v `scripts/predikce/ukazka_predikce.py`, kontrola
> výsledku v `scripts/predikce/zkontroluj_predikci.py`, ukázkový soubor v
> `docs/predikce-ukazka.csv`. Hotový soubor musí projít kontrolou bez chyb.

---

## 1. O co jde

Aplikace (Next.js, `npm run dev`, stránka `/`) přehrává na mapě výpůjčky Nextbike během
jednoho dne. Při otevření se zeptá, v jakém režimu se bude pracovat (přepínač je pak
i v hlavičce):

| Režim | Co se nahrává | Co mapa ukazuje |
|---|---|---|
| **Reálná data** | skutečný export výpůjček (CSV z Officu / XLSX z nextSTATS) | jízdy kol |
| **Predikce** | soubor vygenerovaný podle tohoto dokumentu | jízdy kol **+ aktuální počet kol na každé stanici + přesuny kol dodávkou provozovatele** |

Data obou režimů se ukládají v prohlížeči (IndexedDB) zvlášť a nikam se neodesílají.

Predikce typicky odpovídá na otázku „jak by vypadal běžný den v městě X“, kde X ještě
systém nemá (nebo ho rozšiřuje), a odhaduje se z dat měst, kde Nextbike už jezdí.

V mapě v režimu Predikce:

- **Stanice** jsou kroužky s číslem = počet kol, který na stanici v daný okamžik stojí.
  Barva: červená = prázdná (0), žlutá = málo kol (≤ 2 nebo ≤ 20 % kapacity),
  modrá = v pořádku, fialová = plná (≥ kapacita; jen když je kapacita zadaná).
- **Dodávka** (oranžová ikona) jede po přerušované čáře ze zdrojové stanice do cílové,
  nad ní je počet převážených kol. Při naložení a vyložení stanice oranžově blikne.
- Na časové ose jsou oranžové značky v časech, kdy dodávka vyjíždí.
- Panel vlevo nahoře ukazuje navíc *Na stanicích*, *V dodávkách* a *Přesuny* (hotové / celkem).
- V hlavičce v seznamu souborů se zobrazí varování, když predikce není konzistentní
  (např. stanice se dostane do záporných čísel).

---

## 2. Formát souboru

Soubor má **stejné sloupce jako export výpůjček** (aby šel zpracovat stejně) a navíc pár
sloupců pro stav stanic a přesuny. Každý řádek je jeden záznam, typ záznamu určuje
sloupec `record_type`.

### 2.1 Technické náležitosti

- **CSV oddělené tabulátorem** (doporučeno, jako export Nextbike), případně čárkou nebo
  středníkem; kódování UTF-8. Nebo **XLSX** – čte se první list, první řádek je záhlaví.
- Názvy sloupců na velikosti písmen nezáleží, pořadí sloupců je libovolné, chybějící
  volitelné sloupce nevadí. Prázdná buňka = hodnota není.
- **Časy**: `YYYY-MM-DD HH:MM:SS` (např. `2027-05-12 07:45:00`), místní čas města,
  bez časového pásma. Přijímá se i `D. M. YYYY HH:MM`.
- **Souřadnice**: desetinná čísla WGS84 (`50.2092`, `15.8328`), desetinná tečka.
- Soubor může obsahovat jeden den nebo víc dní; v mapě se den vybírá v přehrávači.
  Den se v mapě nabídne, jen když v něm začíná aspoň jedna výpůjčka.

### 2.2 Sloupce

| Sloupec | Povinný | rental | stock | relocation | Význam |
|---|---|---|---|---|---|
| `record_type` | **ano** | `rental` | `stock` | `relocation` | typ záznamu |
| `uid` | doporučený | ✓ | – | ✓ | celé číslo, unikátní v rámci typu; stejné uid ve dvou souborech se počítá jednou |
| `city` | doporučený | ✓ | ✓ | ✓ | název města/oblasti, jak se má ukázat v mapě (jinak se město určí podle nejbližších stanic Nextbike) |
| `bike_id` | ne | ✓ | – | – | číslo kola (jen do bublinky) |
| `start_time` | **ano** | začátek jízdy | čas, ke kterému platí stav | odjezd dodávky = naložení kol | |
| `end_time` | rental, relocation | konec jízdy | – | příjezd = vyložení kol | |
| `start_place` | doporučený | stanice startu | **název stanice** | zdrojová stanice | text; podle názvu se záznamy párují se stanicemi |
| `end_place` | doporučený | stanice cíle | – | cílová stanice | |
| `start_lat`, `start_lng` | **ano** | místo startu | poloha stanice | poloha zdrojové stanice | |
| `end_lat`, `end_lng` | rental, relocation | místo cíle | – | poloha cílové stanice | |
| `bikes` | stock, relocation | – | **počet kol na stanici** | **počet převážených kol** (> 0) | celé číslo |
| `capacity` | ne | – | počet stojanů stanice | – | celé číslo; bez něj se stanice nikdy neoznačí jako plná |
| `invalid` | ne | `1` = řádek ignorovat | | | jako v exportu |

Ostatní sloupce (např. ze skutečného exportu) se ignorují.

### 2.3 Typy záznamů

**`stock` – stav stanice.** Říká: „v čase `start_time` stojí na stanici `start_place`
přesně `bikes` kol“. Každá stanice má mít aspoň jeden stock řádek, typicky v `00:00:00`
prvního dne. Další stock řádek téže stanice (např. ráno dalšího dne) stav **přepíše** –
hodí se pro vícedenní soubory, kde se každý den začíná znovu. Stanice z řádků stock
definují seznam stanic v mapě (proto je u stock řádků i poloha a kapacita).

**`rental` – výpůjčka.** Jako řádek reálného exportu. Ve chvíli `start_time` ubere jedno
kolo stanici v místě startu, ve chvíli `end_time` přidá jedno kolo stanici v místě cíle.
Kolo mezitím jede po mapě. Výpůjčka, která nezačíná/nekončí u stanice (volné odstavení
kola), se do stavu stanic nepočítá, ale na mapě se zobrazí.

**`relocation` – přesun kol dodávkou provozovatele.** V `start_time` se na stanici
`start_place` naloží `bikes` kol (stav klesne), dodávka jede přímo do `end_place`
a v `end_time` se kola vyloží (stav stoupne). Typicky z plné stanice na prázdnou.

### 2.4 Jak se záznamy párují se stanicemi

Pro výpůjčky a přesuny aplikace hledá stanici takto (stejně počítá i kontrolní skript):

1. podle **názvu** (`start_place` / `end_place`) – musí se přesně shodovat s názvem
   ve stock řádku (na velikosti písmen nezáleží),
2. jinak **nejbližší stanice do 80 m** podle souřadnic,
3. jinak se záznam ke stanici nepřiřadí (u přesunu se pro to místo založí nová stanice se stavem 0).

Nejjistější je používat u všech záznamů přesně stejné názvy i souřadnice stanic jako ve stock řádcích.

### 2.5 Okružní jízda dodávky

Jeden řádek relocation = jedna cesta z jedné stanice do jedné stanice. Když dodávka
nabírá na více místech, rozdělte trasu na navazující úseky se **stejným časem konce
a začátku**. Příklad: naloží 6 kol na A, přejede na C, naloží 4, odveze všech 10 na B:

```
relocation  A → C  bikes 6   07:00 – 07:10
relocation  C → B  bikes 10  07:10 – 07:25
```

Na C se v 07:10 přičte 6 a odečte 10, výsledkem je správně −4 (mezistav není vidět).

### 2.6 Ukázka (sloupce oddělené tabulátorem, zkráceno)

```
record_type  uid        city             bike_id  start_time           end_time             start_place    end_place      start_lat  start_lng  end_lat    end_lng    bikes  capacity
stock                   Ukázka predikce           2027-05-12 00:00:00                       Velké náměstí                 50.2092    15.8328                          9      20
rental       900000001  Ukázka predikce  40017    2027-05-12 05:12:00  2027-05-12 05:24:00  Kukleny        Velké náměstí  50.204832  15.794095  50.2092    15.8328
relocation   800000001  Ukázka predikce           2027-05-12 06:40:00  2027-05-12 06:52:00  Slezské Př.    Labská louka   50.226315  15.84824   50.217162  15.834994  3
```

Celý funkční příklad: `docs/predikce-ukazka.csv` (vygeneruje ho `python3 scripts/predikce/ukazka_predikce.py`).

---

## 3. Pravidla konzistence (co musí platit)

Mapa počítá stav stanice jako: poslední `stock` − výpůjčky, které na ní začaly
\+ výpůjčky, které na ní skončily − naložená kola + vyložená kola. Aby to dávalo
smysl, musí predikce splňovat:

1. **Stav stanice nikdy neklesne pod 0.** Výpůjčka nesmí začít na prázdné stanici
   a dodávka nesmí naložit víc kol, než na stanici stojí. (Kontrola to hlásí jako chybu.)
2. **Počet kol v systému sedí.** Součet kol na stanicích + kola na cestě + kola v dodávkách
   je v každém okamžiku stejný (kromě kol odstavených mimo stanice). Proto je nejlepší data
   **simulovat** – po minutách odebírat a přidávat kola – a ne generovat výpůjčky a stavy nezávisle.
3. **Časy dávají smysl:** `end_time ≥ start_time`; jízdy trvají realisticky (3–40 min,
   ~12 km/h po silnici ≈ vzdušná vzdálenost × 1,3); dodávka ~20 km/h ve městě + 5–10 min
   na nakládku/vykládku; jedna dodávka nedělá dva přesuny současně.
4. **Kapacity:** stanice může být přeplněná (Nextbike umí vracet i nad kapacitu), ale
   dlouhodobě > 150 % kapacity je podezřelé. Dodávka veze nejvýš tolik kol, kolik pobere
   (typicky 10–20 podle vozidla – zeptej se uživatele).
5. **Přesuny dávají provozní smysl:** odvážet se má z (téměř) plných stanic na (téměř)
   prázdné, v pracovní době směny, ne každých pár minut tam a zpět.
6. **uid** výpůjček i přesunů jsou unikátní (přesuny mohou mít vlastní řadu, např. 800000001…).

---

## 4. Jak predikci vytvořit z dat jiných měst

### 4.1 Co si od uživatele vyžádat (když to v zadání chybí)

- **Cílové město a síť stanic:** seznam stanic s názvem, polohou (lat/lng) a kapacitou;
  případně jen oblast a počet stanic, pak navrhni rozmístění (centrum, nádraží, školy,
  nemocnice, sídliště, obchodní centra) a nech ho schválit.
- **Velikost flotily** (počet kol) a **den/dny**, které se mají predikovat (pracovní den
  vs. víkend, měsíc – sezónnost je velká).
- **Referenční města:** exporty výpůjček z měst, kde systém jezdí, ideálně podobné
  velikosti. Formát je stejný jako pro režim Reálná data:
  - CSV z Officu (tabulátor): `uid, start_time, end_time, start_lat, start_lng, end_lat,
    end_lng, bike_id, start_place_id, end_place_id, invalid, …`
  - XLSX z nextSTATS: totéž, jen `start_place` / `end_place` místo `*_place_id`.
  - Řádky s `invalid = 1` vyřadit. Osobní údaje (jména, e-maily, telefony) nepoužívat a nikam nepřenášet.
- **Provoz přesunů:** počet dodávek, kapacita dodávky, směna (např. 6–22 h), jak často
  dispečink kontroluje stav, a prahy (kdy je stanice „plná“/„prázdná“).
- Volitelně počet obyvatel, studentů, pracovních míst, poloha zastávek MHD – pro
  odhad atraktivity stanic.

### 4.2 Kalibrace z referenčních měst

Z exportů spočítej (po městech a typu dne – pracovní den / sobota / neděle):

1. **Intenzita:** výpůjčky na kolo a den (RBD) a výpůjčky na stanici a den. Pro cílové
   město: `denní výpůjčky ≈ flotila × RBD` podobných měst (pozor na sezónu a první rok
   provozu – nový systém má obvykle nižší RBD).
2. **Denní profil:** podíl výpůjček v každé hodině (nebo 15 min). Pracovní den má ranní
   (7–9 h) a odpolední (15–18 h) špičku, víkend jeden plochý vrchol odpoledne.
3. **Délky a trvání jízd:** rozdělení vzdušné vzdálenosti a trvání; podíl jízd
   „zpět na stejnou stanici“; pokles poptávky se vzdáleností (pro gravitační model
   odhadni `β` v `P(cíl) ∝ atraktivita × exp(−β · vzdálenost)`).
4. **Asymetrie toků:** ráno se jezdí z obytných čtvrtí a od nádraží do centra/škol/práce,
   odpoledne opačně. Spočítej podíl odjezdů/příjezdů podle typu stanice a hodiny – právě
   to způsobuje plnění a vyprazdňování stanic a potřebu přesunů.
5. **Stavy stanic a přesuny v referenčním městě** (pokud jsou data): jak často a kolik
   kol provozovatel převáží. Když nejsou, odhadni z nerovnováhy toků.
6. Ověř, že výsledné parametry dávají v referenčním městě realistický den (zpětná kontrola).

### 4.3 Přenos na cílové město

- Každé stanici přiřaď **typ** (centrum / obytná / smíšená / dopravní uzel) a **váhu
  atraktivity** (podle typu, vzdálenosti od centra, obyvatel/POI v okolí 300 m).
- Rozděl denní výpůjčky na hodiny podle profilu a na stanice podle váhy a typu
  (odjezdová váha se mění v čase – viz asymetrie).
- Cíl jízdy volit gravitačním modelem s `β` z referenčních měst; malý podíl jízd vrátit
  na stejnou stanici.
- Počáteční stav: kola rozděl na stanice tak, jak by je ráno rozvezl provozovatel
  (obytné stanice plnější, centrum polovina), součet = flotila (minus kola v servisu).

### 4.4 Simulace dne (zaručí konzistenci)

Postupuj po minutách (viz `scripts/predikce/ukazka_predikce.py`, funkce `main`):

1. vyložit kola, jejichž jízda nebo přesun v tuto minutu končí,
2. vygenerovat poptávku (Poissonův proces podle hodinového profilu a vah stanic);
   **je-li stanice prázdná, výpůjčka nevznikne** (nenaplněná poptávka – dobré ji
   spočítat a uživateli zmínit),
3. u vzniklé výpůjčky odebrat kolo, zvolit cíl a trvání, naplánovat příjezd,
4. dispečink: v pracovní době každých N minut najít stanice nad horním prahem
   (např. ≥ 80–90 % kapacity) a pod dolním prahem (≤ 20 % nebo ≤ 2 kola);
   volná dodávka naloží `min(kapacita dodávky, přebytek, potřeba)` kol a odveze je;
   dodávka je obsazená do příjezdu + vykládky,
5. vše zapisovat jako řádky `rental` / `relocation`; na začátek dát řádky `stock`.

Více dodávek = seznam dodávek se stavem „volná od“. Pro více dní buď simuluj
kontinuálně (stav přechází přes noc, přidej noční přesuny), nebo každý den začni
novými stock řádky v 00:00.

Generátor piš jako samostatný skript (Python, jen standardní knihovna nebo pandas)
s pevným `seed`, aby šel výsledek zopakovat, a parametry nahoře v souboru.

### 4.5 Kontrola a předání

```bash
python3 scripts/predikce/zkontroluj_predikci.py vystup.csv --van-capacity 12
```

Skript musí skončit „OK“. Projdi i varování. Pak uživateli shrň: počet výpůjček za den,
RBD, počet stanic, počet přesunů a převezených kol, nenaplněnou poptávku, předpoklady
(sezóna, flotila, kapacita dodávky) a z jakých měst se kalibrovalo.

Soubor se nahraje v aplikaci: otevřít mapu → zvolit **Predikce** → „Nahrát predikci“
(nebo přetáhnout soubor do okna). Soubor se stejným názvem nahradí předchozí verzi.

---

## 5. Kde je to v kódu

| Soubor | Co dělá |
|---|---|
| `lib/prediction.ts` | čtení souboru (`parsePredictionFile`), párování se stanicemi a časové řady stavů (`buildPrediction`, `countAt`), barevné úrovně (`stationLevel`) |
| `lib/store.tsx` | režim (`mode`, v `sessionStorage`), ukládání dat obou režimů zvlášť v IndexedDB (`saved` / `saved-predict`) |
| `components/AppShell.tsx` | dialog výběru režimu při spuštění, přepínač v hlavičce, přehled nahraných souborů a varování |
| `components/map/MapCanvas.tsx` | vykreslení stanic s počty, dodávek, tras a záblesků (deck.gl) |
| `components/map/MapPage.tsx` | statistiky, legenda, značky přesunů na časové ose |
| `scripts/predikce/` | ukázková simulace a kontrola souboru |

Když se formát změní, uprav **současně** `lib/prediction.ts`, kontrolní skript a tento dokument.

---

## 6. Šablona zadání pro Clauda

> Přečti `docs/PREDIKCE.md` v repozitáři nextbike-mapa. Připrav predikci provozu pro
> město **…** na **pracovní den v … 2027**. Stanice: **(soubor / seznam)**. Flotila **…** kol.
> Referenční data: **(cesty k exportům)**. Přesuny: **… dodávky po … kolech, směna …–… h**.
> Výstup: CSV podle sekce 2, ověřený `zkontroluj_predikci.py`, a krátké shrnutí předpokladů.
