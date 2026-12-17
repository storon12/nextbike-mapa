# Nextbike – mapa jízd

Webová verze programů ze složky `Nextbike/PROGRAMY/MAPA` (původně Streamlit):

- **Mapa jízd** (`/`): přehrání výpůjček jednoho dne na mapě. Město se pozná z dat, přehrávání běží v prohlížeči (deck.gl + MapLibre, podklad OpenFreeMap), počasí z Open-Meteo.
- **Predikce** (přepínač režimu při spuštění a v hlavičce): přehrání predikovaného dne z připraveného souboru včetně aktuálního počtu kol na stanicích a přesunů kol dodávkou. Formát souboru a postup, jak predikci z dat jiných měst vytvořit, popisuje [docs/PREDIKCE.md](docs/PREDIKCE.md); ukázka je v `docs/predikce-ukazka.csv`.
- **Eko analýza** (`/eko`): socioekonomický model z `EKO_MODEL` – přínosy vs. platby města za zvolené období.

Data (export „Rentals – All Rentals … Raw Data“, CSV oddělené tabulátorem) se nahrávají v prohlížeči a nikam se neodesílají. Jména, e-maily a telefony se při načtení zahodí; zbytek zůstane jen v IndexedDB daného prohlížeče.

`public/stations.json` je vygenerovaný ze `Stations.csv` (veřejný seznam stanic Nextbike).

Přístup chrání jedno heslo z proměnné prostředí `APP_PASSWORD` (lokálně v `.env.local`, na Vercelu v Settings → Environment Variables). Volitelně `AUTH_SECRET` – změna kterékoliv z nich odhlásí všechny.

```bash
npm install
npm run dev
```

Nasazení: GitHub → Vercel (stejně jako CRM), každý push do `main` se nasadí sám.
