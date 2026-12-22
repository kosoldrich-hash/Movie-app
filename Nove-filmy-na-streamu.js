// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-purple; icon-glyph: film;

/*
 * Nové filmy na streamu – CZ 🇨🇿 · PL 🇵🇱 · Criterion Channel 🇺🇸
 * --------------------------------------------------------------
 * Aplikace + widget pro Scriptable (iOS). Data: JustWatch (bez API klíče).
 *
 * Aplikace: spusť skript v Scriptable. Ukáže aktuální týden (Po–Ne),
 *   při scrollování dolů načítá starší týdny. Filtry podle země a služby.
 *   Klepnutím na film otevřeš detail (banner, popis v AJ, režie, herci,
 *   IMDb hodnocení, kde je film dostupný).
 * Widget: přidej widget Scriptable a vyber tento skript.
 *   Parametr widgetu (volitelný): CZ | PL | CRC | název služby (např. Netflix)
 *
 * Sdílení: pošli tento .js soubor komukoliv (AirDrop, iMessage, odkaz) –
 *   otevře ho ve Scriptable a funguje hned, nic se nenastavuje.
 * Aktualizace: skript si sám stahuje novou verzi z GitHubu (UPDATE_URL).
 *   Stačí nahrát novou verzi do repozitáře a zvýšit VERSION.
 */

const VERSION = "1.7.3";
// GitHub API (necachuje se jako raw.githubusercontent.com, takže nová verze je vidět hned)
const UPDATE_URL = "https://api.github.com/repos/kosoldrich-hash/Movie-app/contents/Nove-filmy-na-streamu.js?ref=main";
const UPDATE_EVERY_HOURS = 6;

// ===================== NASTAVENÍ =====================
const CONFIG = {
  regions: ["CZ", "PL"],          // země, kde sledujeme nové filmy
  criterion: true,                // přidat nové filmy na Criterion Channel (US)
  language: "en",                 // jazyk názvů a popisů
  monetization: ["FLATRATE"],     // FLATRATE = předplatné; přidej "FREE", "ADS" pro zdarma
  onlyServices: [],               // např. ["Netflix", "HBO Max"] – prázdné = všechny
  maxPerDay: 300,                 // max. titulů na den a zemi
  cacheHoursToday: 2,             // jak často obnovovat dnešek
};
// =====================================================

const API = "https://apis.justwatch.com/graphql";
const IMG = "https://images.justwatch.com";
const FLAGS = { CZ: "🇨🇿", PL: "🇵🇱", US: "🇺🇸" };
const GENRES = {
  act: "Action", ani: "Animation", cmy: "Comedy", crm: "Crime", doc: "Documentary",
  drm: "Drama", eur: "European", fml: "Family", fnt: "Fantasy", hst: "History",
  hrr: "Horror", msc: "Music", rma: "Romance", scf: "Sci-Fi", spt: "Sport",
  trl: "Thriller", war: "War", wsn: "Western", rly: "Reality", mys: "Mystery",
};

// ---------- Cache ----------
const fm = FileManager.local();
const CACHE_DIR = fm.joinPath(fm.cacheDirectory(), "nove-filmy-cache");
if (!fm.fileExists(CACHE_DIR)) fm.createDirectory(CACHE_DIR, true);

function cacheGet(key, maxAgeH) {
  const p = fm.joinPath(CACHE_DIR, key + ".json");
  if (!fm.fileExists(p)) return null;
  if (maxAgeH != null) {
    const age = (Date.now() - fm.modificationDate(p).getTime()) / 36e5;
    if (age > maxAgeH) return null;
  }
  try { return JSON.parse(fm.readString(p)); } catch (e) { return null; }
}
function cacheSet(key, val) {
  fm.writeString(fm.joinPath(CACHE_DIR, key + ".json"), JSON.stringify(val));
}

// ---------- Dates ----------
function ymd(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function mondayOf(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = (x.getDay() + 6) % 7; // Po = 0
  return addDays(x, -dow);
}
function weekDates(offset) {
  const today = new Date();
  const mon = addDays(mondayOf(today), -7 * offset);
  const out = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(mon, i);
    if (d <= today) out.push(ymd(d));
  }
  return { start: ymd(mon), end: ymd(addDays(mon, 6)), dates: out };
}

// ---------- GraphQL ----------
function titleFields(icons) {
  const pkg = icons ? "clearName icon" : "clearName";
  return `
  __typename
  ... on Movie {
    id
    objectId
    content(country: $country, language: $language) {
      title
      fullPath
      originalReleaseYear
      runtime
      shortDescription
      posterUrl
      backdrops { backdropUrl }
      scoring { imdbScore imdbVotes }
      externalIds { imdbId }
      genres { shortName }
      credits { role name }
    }
    offCZ: offers(country: $cz, platform: $platform) { monetizationType package { ${pkg} } }
    offPL: offers(country: $pl, platform: $platform) { monetizationType package { ${pkg} } }
    offUS: offers(country: $us, platform: $platform) { monetizationType package { ${pkg} } }
  }`;
}

const VARS_DEF = `$country: Country!, $date: Date!, $language: Language!, $filter: TitleFilter, $after: String, $first: Int!, $platform: Platform!, $cz: Country!, $pl: Country!, $us: Country!`;

function buildQuery(full, icons) {
  const pkg = icons ? "clearName shortName icon" : "clearName shortName";
  const extraDef = full ? ", $priceDrops: Boolean!, $pageType: NewPageType!" : "";
  const extraArg = full ? ", priceDrops: $priceDrops, pageType: $pageType" : "";
  return `query NewTitles(${VARS_DEF}${extraDef}) {
  newTitles(country: $country, date: $date, filter: $filter, after: $after, first: $first${extraArg}) {
    pageInfo { endCursor hasNextPage }
    edges {
      newOffer(platform: $platform) { monetizationType package { ${pkg} } }
      node { ${titleFields(icons)} }
    }
  }
}`;
}
// varianty od nejbohatší po záložní (kdyby JustWatch změnil schéma)
const QUERY_MODES = [
  { full: true, icons: true }, { full: false, icons: true },
  { full: true, icons: false }, { full: false, icons: false },
];
let queryMode = 0;

async function gql(query, variables, timeout) {
  const r = new Request(API);
  r.method = "POST";
  r.timeoutInterval = timeout || 30;
  r.headers = {
    "Content-Type": "application/json",
    "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
  };
  r.body = JSON.stringify({ query, variables });
  const res = await r.loadJSON();
  if (res.errors && !res.data) throw new Error(res.errors.map((e) => e.message).join("; "));
  return res.data;
}

async function gqlNewTitles(vars) {
  let lastErr;
  for (let i = queryMode; i < QUERY_MODES.length; i++) {
    const m = QUERY_MODES[i];
    try {
      const v = m.full ? { ...vars, priceDrops: false, pageType: "NEW" } : vars;
      const d = await gql(buildQuery(m.full, m.icons), v);
      queryMode = i;
      return d;
    } catch (e) {
      lastErr = e;
      console.warn(`Dotaz (varianta ${i}) selhal: ${e.message}`);
    }
  }
  throw lastErr;
}

// ---------- Moje služby (uložená volba) ----------
const PREFS_FILE = fm.joinPath(fm.documentsDirectory(), "nove-filmy-prefs.json");
function loadPrefs() {
  try {
    if (fm.fileExists(PREFS_FILE)) {
      const p = JSON.parse(fm.readString(PREFS_FILE));
      if (p.services) p.services = [...new Set(p.services.map(canon).filter(Boolean))];
      return p;
    }
  } catch (e) {}
  return { services: null }; // null = všechny služby
}
function savePrefs(p) { fm.writeString(PREFS_FILE, JSON.stringify(p)); }

// Půjčovny/obchody (jednotlivé filmy k zapůjčení nebo koupi)
const STORE_RE = /^(amazon video|amazon|apple tv|apple itunes|itunes|google play( movies)?|microsoft store|rakuten tv|youtube|chili|sky store|vudu|fandango( at home)?|o2 tv videotéka|kinobox|aerovod|dafilms|cineman|player\.pl|ipla)$/i;
function isStore(x) {
  if (Array.isArray(x.monetizationTypes) && x.monetizationTypes.length) {
    const t = x.monetizationTypes;
    return !t.some((m) => ["FLATRATE", "FREE", "ADS"].includes(m)) && t.some((m) => ["RENT", "BUY"].includes(m));
  }
  return STORE_RE.test(x.clearName || x.name || "");
}
async function fetchPackages() {
  const c = cacheGet("packages-v5", 24 * 7);
  if (c) return c;
  const out = {};
  for (const country of ["CZ", "PL", "US"]) {
    let list = [];
    for (const fields of ["clearName icon monetizationTypes", "clearName icon", "clearName"]) {
      try {
        const d = await gql(
          `query P($country: Country!, $platform: Platform!) { packages(country: $country, platform: $platform) { ${fields} } }`,
          { country, platform: "WEB" });
        const m = new Map();
        for (const x of d.packages || []) {
          const n = canon(x.clearName), ic = iconUrl(x);
          if (!n) continue;
          if (!m.has(n) || (n === x.clearName && ic)) m.set(n, { name: n, icon: ic || (m.get(n) || {}).icon || null, store: isStore(x) });
        }
        list = [...m.values()];
        break;
      } catch (e) { console.warn(`Seznam služeb ${country}: ${e.message}`); }
    }
    if (country === "US") list = list.filter((x) => /criterion/i.test(x.name));
    out[country] = list;
  }
  if (out.CZ.length || out.PL.length) cacheSet("packages-v5", out);
  return out;
}

// Samostatné okno „Moje služby“ (nativní seznam se zaškrtávacími řádky)
async function showServicesWindow(seen, icons) {
  seen = seen || { CZ: [], PL: [], US: [] };
  icons = icons || {};
  let pk = { CZ: [], PL: [], US: [] };
  try { pk = await fetchPackages(); } catch (e) {}
  for (const r in pk) for (const x of pk[r]) if (x.icon && !icons[x.name]) icons[x.name] = x.icon;
  const prefs = loadPrefs();
  const all = new Set();
  const lists = {};
  const storeFlags = {};
  for (const r of ["CZ", "PL", "US"]) {
    const isSt = (n) => (pk[r] || []).some((x) => x.name === n && x.store) || STORE_RE.test(n);
    for (const x of pk[r] || []) if (r !== "US" && (x.store || STORE_RE.test(x.name))) (storeFlags[x.name] = storeFlags[x.name] || []).push(FLAGS[r]);
    for (const n of (seen.rent && seen.rent[r]) || []) if (r !== "US") { storeFlags[n] = storeFlags[n] || []; if (!storeFlags[n].includes(FLAGS[r])) storeFlags[n].push(FLAGS[r]); }
    // co je v datech jako předplatné, je stream služba (i když se jmenuje jako obchod, např. Apple TV)
    const main = [...new Set(seen[r] || [])].sort((a, b) => a.localeCompare(b));
    const other = (pk[r] || []).map((x) => x.name).filter((n) => !main.includes(n) && !isSt(n)).sort((a, b) => a.localeCompare(b));
    lists[r] = { main, other };
    main.concat(other).forEach((n) => all.add(n));
  }
  // známé půjčovny, kdyby je JustWatch nevrátil v seznamu
  for (const n of ["Amazon Video", "Google Play Movies"]) for (const f of [FLAGS.CZ, FLAGS.PL]) {
    storeFlags[n] = storeFlags[n] || [];
    if (!storeFlags[n].includes(f)) storeFlags[n].push(f);
  }
  const stores = Object.keys(storeFlags).sort((a, b) => a.localeCompare(b));
  stores.forEach((n) => all.add(n));
  (prefs.services || []).forEach((n) => all.add(n));
  let sel = prefs.services ? new Set(prefs.services) : new Set(all);
  let showStream = prefs.showStream !== false;
  let showVod = !!prefs.showVod;

  const t = new UITable();
  t.showSeparators = true;
  const streamNames = () => {
    const s = new Set();
    for (const r of ["CZ", "PL", "US"]) lists[r].main.concat(lists[r].other).forEach((n) => s.add(n));
    return [...s];
  };
  const visible = () => (showStream ? streamNames() : []).concat(showVod ? stores : []);
  const build = () => {
    t.removeAllRows();
    const vis = visible();
    const h = new UITableRow();
    h.isHeader = true; h.height = 60;
    const hc = h.addText("My streaming services", `Selected ${vis.filter((n) => sel.has(n)).length} of ${vis.length}. Tap to check/uncheck, then close the window (Done).`);
    hc.titleFont = Font.boldSystemFont(18); hc.subtitleFont = Font.systemFont(12);
    t.addRow(h);

    const modeHdr = new UITableRow();
    modeHdr.isHeader = true;
    modeHdr.addText("What to show").titleFont = Font.boldSystemFont(15);
    t.addRow(modeHdr);
    const modeRow = (on, label, toggle) => {
      const row = new UITableRow();
      row.height = 46; row.dismissOnSelect = false;
      row.addText(on ? "☑️" : "⬜️").widthWeight = 10;
      row.addText(label).widthWeight = 90;
      row.onSelect = () => { toggle(); build(); };
      t.addRow(row);
    };
    modeRow(showStream, "📺 Stream – included in subscription", () => { showStream = !showStream; });
    modeRow(showVod, "💲 Video on demand – rent / buy", () => {
      showVod = !showVod;
      if (showVod && !stores.some((n) => sel.has(n))) stores.forEach((n) => sel.add(n));
    });

    if (vis.length) {
      const btns = new UITableRow();
      const b1 = btns.addButton("✅ Select all"); b1.onTap = () => { vis.forEach((n) => sel.add(n)); build(); };
      const b2 = btns.addButton("⬜️ Deselect all"); b2.onTap = () => { vis.forEach((n) => sel.delete(n)); build(); };
      t.addRow(btns);
    }

    const addRow = (n, label) => {
      const row = new UITableRow();
      row.height = 44;
      row.dismissOnSelect = false;
      row.addText(sel.has(n) ? "☑️" : "⬜️").widthWeight = 10;
      if (icons[n]) row.addImageAtURL(icons[n]).widthWeight = 10;
      else row.addText("").widthWeight = 10;
      row.addText(label || n).widthWeight = 80;
      row.onSelect = () => { if (sel.has(n)) sel.delete(n); else sel.add(n); build(); };
      t.addRow(row);
    };
    const header = (title, sub) => {
      const r = new UITableRow();
      r.isHeader = true; r.height = sub ? 54 : 40;
      const c = r.addText(title, sub || null);
      c.titleFont = Font.boldSystemFont(15); c.subtitleFont = Font.systemFont(11);
      t.addRow(r);
    };
    const names = { CZ: "🇨🇿 Czechia", PL: "🇵🇱 Poland", US: "🇺🇸 USA" };

    if (showStream) {
      for (const r of ["CZ", "PL", "US"]) {
        const main = lists[r].main;
        if (!main.length) continue;
        header(`📺 ${names[r]}`);
        main.forEach((n) => addRow(n));
      }
    }
    if (showVod && stores.length) {
      header("💲 Video on demand", "Movies you pay for separately. Their icons show a $ badge.");
      for (const n of stores) addRow(n, `${n}  ${storeFlags[n].join("")}`);
    }
    if (showStream) {
      for (const r of ["CZ", "PL", "US"]) {
        const other = lists[r].other;
        if (!other.length) continue;
        header(`More subscriptions ${names[r]}`);
        other.forEach((n) => addRow(n));
      }
    }
    if (!showStream && !showVod) header("Turn on Stream or Video on demand");
    t.reload();
  };
  build();
  await t.present(false);
  const services = sel.size && sel.size < all.size ? [...sel] : null;
  const out = { services, showStream, showVod };
  savePrefs(out);
  return out;
}

// ---------- Vyhledávání ----------
function buildSearchQuery(field, icons) {
  const vars = VARS_DEF.replace("$date: Date!, ", "").replace("$after: String, ", "");
  return `query Search(${vars}) {
  res: ${field}(country: $country, filter: $filter, first: $first) {
    edges { node { ${titleFields(icons)} } }
  }
}`;
}
let searchMode = null; // naposledy fungující varianta dotazu { field, icons }
async function searchMovies(q, opts) {
  opts = opts || {};
  const browse = !!opts.browse;
  const countries = browse ? CONFIG.regions : [CONFIG.regions[0] || "CZ"];
  const baseFilter = browse
    ? { objectTypes: ["MOVIE"], monetizationTypes: opts.mon && opts.mon.length ? opts.mon : CONFIG.monetization }
    : { searchQuery: q, objectTypes: ["MOVIE"] };
  const filters = browse && opts.genres && opts.genres.length
    ? [{ ...baseFilter, genres: opts.genres }, baseFilter] // záloha bez žánru, žánr se pak dofiltruje v aplikaci
    : [baseFilter];
  const modes = [{ field: "popularTitles", icons: true }, { field: "popularTitles", icons: false }, { field: "searchTitles", icons: true }];
  if (searchMode) modes.unshift(searchMode);
  async function forCountry(country) {
    let lastErr;
    for (const filter of filters) for (const m of modes) {
      try {
        const d = await gql(buildSearchQuery(m.field, m.icons), {
          country, language: CONFIG.language, first: browse ? 60 : 30, platform: "WEB",
          filter, cz: "CZ", pl: "PL", us: "US",
        }, 12);
        searchMode = m;
        return ((d.res && d.res.edges) || []).filter((e) => e.node && e.node.__typename === "Movie").map((e) => normalize(e.node));
      } catch (e) { lastErr = e; console.warn(`Search ${country} (${m.field}) failed: ${e.message}`); }
    }
    throw lastErr;
  }
  // země paralelně, ať to netrvá dlouho
  const res = await Promise.all(countries.map((c) => forCountry(c).then((x) => ({ ok: x }), (e) => ({ err: e }))));
  const icMap = {}, seen = new Set(), items = [];
  for (const r of res) for (const m of r.ok || []) {
    Object.assign(icMap, m.icons);
    if (!seen.has(m.id)) { seen.add(m.id); items.push(m); }
  }
  if (!items.length && res.every((r) => r.err)) throw res[0].err;
  return { q, items, icons: icMap };
}

let criterionShortName = null;
async function getCriterionShortName() {
  if (criterionShortName) return criterionShortName;
  const c = cacheGet("crc-package", 24 * 30);
  if (c) return (criterionShortName = c);
  try {
    const d = await gql(
      `query P($country: Country!, $platform: Platform!) { packages(country: $country, platform: $platform) { clearName shortName } }`,
      { country: "US", platform: "WEB" }
    );
    const p = (d.packages || []).find((x) => /criterion/i.test(x.clearName));
    criterionShortName = p ? p.shortName : "crc";
  } catch (e) {
    criterionShortName = "crc";
  }
  cacheSet("crc-package", criterionShortName);
  return criterionShortName;
}

// ---------- Normalizace ----------
function img(tpl, profile, format) {
  if (!tpl) return null;
  if (/^https?:/.test(tpl)) return tpl;
  return IMG + tpl.replace("{profile}", profile).replace("{format}", format || "jpg");
}
// Sloučení variant stejné služby (např. „SkyShowtime Amazon Channel“ → „SkyShowtime“)
function canon(name) {
  if (!name) return name;
  let n = String(name).trim();
  // kanály objednané přes jinou platformu (např. „SkyShowtime Amazon Channel“) vynecháváme
  if (/\s(amazon|apple tv|roku premium|prime video)\s+channels?$/i.test(n)) return null;
  // varianty s reklamou / tarify
  n = n.replace(/\s+(standard|basic|premium)?\s*with ads$/i, "");
  n = n.replace(/\s+plus$/i, "+");
  if (/^sky\s*showtime/i.test(n)) return "SkyShowtime";
  if (/^amazon prime video/i.test(n)) return "Amazon Prime Video";
  if (/^(hbo\s*)?max$/i.test(n)) return "HBO Max";
  if (/^netflix/i.test(n)) return "Netflix";
  return n;
}
function iconUrl(pkg) {
  return pkg && pkg.icon ? img(pkg.icon, "s100", "png") : null;
}
function services(offers, icons) {
  const ok = new Set(["FLATRATE", "FREE", "ADS"]);
  const s = new Set();
  for (const o of offers || []) if (ok.has(o.monetizationType) && o.package) {
    const n = canon(o.package.clearName);
    if (!n) continue;
    s.add(n);
    const u = iconUrl(o.package);
    // ikonu bereme hlavně z hlavní varianty služby
    if (u && icons && (!icons[n] || n === o.package.clearName)) icons[n] = u;
  }
  return [...s];
}
function rentals(offers, icons) {
  const s = new Set();
  for (const o of offers || []) if ((o.monetizationType === "RENT" || o.monetizationType === "BUY") && o.package) {
    const n = canon(o.package.clearName);
    if (!n) continue;
    s.add(n);
    const u = iconUrl(o.package);
    if (u && icons && !icons[n]) icons[n] = u;
  }
  return [...s];
}
function normalize(node) {
  const c = node.content || {};
  const credits = c.credits || [];
  const icons = {};
  const cz = services(node.offCZ, icons), pl = services(node.offPL, icons);
  const us = services(node.offUS, icons);
  return {
    id: node.objectId || node.id,
    title: c.title,
    year: c.originalReleaseYear,
    runtime: c.runtime,
    desc: c.shortDescription,
    poster: img(c.posterUrl, "s332"),
    posterLarge: img(c.posterUrl, "s592"),
    backdrop: img(((c.backdrops || [])[0] || {}).backdropUrl, "s1440"),
    imdb: c.scoring ? c.scoring.imdbScore : null,
    imdbVotes: c.scoring ? c.scoring.imdbVotes : null,
    imdbId: c.externalIds ? c.externalIds.imdbId : null,
    jw: c.fullPath ? "https://www.justwatch.com" + c.fullPath : null,
    genres: (c.genres || []).map((g) => GENRES[g.shortName] || g.shortName),
    directors: credits.filter((x) => x.role === "DIRECTOR").map((x) => x.name),
    cast: credits.filter((x) => x.role === "ACTOR").slice(0, 8).map((x) => x.name),
    avail: {
      CZ: cz,
      PL: pl,
      US: us.filter((n) => /criterion/i.test(n)),
    },
    rent: { CZ: rentals(node.offCZ, icons), PL: rentals(node.offPL, icons) },
    icons,
  };
}

// Načte nové filmy pro jeden den a jednu "zemi" (CZ, PL, nebo CRC = Criterion US)
async function fetchDay(region, date, lite, mon) {
  mon = mon || CONFIG.monetization;
  const vod = mon.includes("RENT") || mon.includes("BUY");
  const key = `v7_${region}_${date}_${mon.join("-")}` + (lite ? "_w" : "");
  const isToday = date === ymd(new Date());
  const cached = cacheGet(key, isToday ? CONFIG.cacheHoursToday : null);
  if (cached) return cached;

  const country = region === "CRC" ? "US" : region;
  const filter = { objectTypes: ["MOVIE"], monetizationTypes: mon };
  if (region === "CRC") filter.packages = [await getCriterionShortName()];

  const out = [];
  let after = null;
  do {
    const d = await gqlNewTitles({
      country, date, language: CONFIG.language, filter, after, first: lite ? 30 : 100,
      platform: "WEB", cz: "CZ", pl: "PL", us: "US",
    });
    const nt = d.newTitles;
    for (const e of nt.edges || []) {
      if (!e.node || e.node.__typename !== "Movie") continue;
      const pkg = e.newOffer && e.newOffer.package;
      const movie = normalize(e.node);
      // JustWatch občas nevrátí, na které službě je film nový: vezmeme službu z aktuální nabídky,
      // a když ani ta není, film přeskočíme (dřív se ukazoval jako „Ostatní“)
      let service = pkg ? canon(pkg.clearName) : null;
      if (!pkg) service = ((vod ? movie.rent[region] : movie.avail[region === "CRC" ? "US" : region]) || [])[0] || null;
      if (!service) continue;
      if (region === "CRC" && !/criterion/i.test(service)) continue;
      const ic = iconUrl(pkg);
      if (ic && (!movie.icons[service] || pkg.clearName === service)) movie.icons[service] = ic;
      out.push({ date, region, service, movie, vod });
    }
    after = nt.pageInfo && nt.pageInfo.hasNextPage ? nt.pageInfo.endCursor : null;
  } while (after && !lite && out.length < CONFIG.maxPerDay);

  cacheSet(key, out);
  return out;
}

async function pool(tasks, n) {
  const res = new Array(tasks.length);
  let i = 0;
  async function worker() {
    while (i < tasks.length) { const k = i++; res[k] = await tasks[k](); }
  }
  await Promise.all(Array.from({ length: Math.min(n, tasks.length) }, worker));
  return res;
}

// Vrátí týden: { start, end, groups: [{service, items:[{movie, date, regions[]}]}] }
async function getWeek(offset) {
  const w = weekDates(offset);
  const regions = [...CONFIG.regions, ...(CONFIG.criterion ? ["CRC"] : [])];
  const prefs = loadPrefs();
  const tasks = [];
  const errors = [];
  // novinky podle volby v Moje služby: stream (předplatné) a/nebo video on demand (půjčení/koupě)
  if (prefs.showStream !== false) for (const r of regions) for (const d of w.dates)
    tasks.push(() => fetchDay(r, d).catch((e) => { errors.push(`${r} ${d}: ${e.message}`); return []; }));
  if (prefs.showVod) for (const r of CONFIG.regions) for (const d of w.dates)
    tasks.push(() => fetchDay(r, d, false, ["RENT", "BUY"]).catch((e) => { errors.push(`VOD ${r} ${d}: ${e.message}`); return []; }));
  const all = (await pool(tasks, 4)).flat();

  // sloučit stejný film na stejné službě (např. Netflix CZ + PL)
  const map = new Map();
  const icons = {};
  for (const e of all) {
    Object.assign(icons, e.movie.icons || {});
    if (CONFIG.onlyServices.length && !CONFIG.onlyServices.some((s) => e.service.toLowerCase().includes(s.toLowerCase()))) continue;
    const svc = e.region === "CRC" ? "Criterion Channel" : e.service;
    const k = svc + "|" + (e.vod ? "$" : "") + "|" + e.movie.id;
    const reg = e.region === "CRC" ? "US" : e.region;
    if (!map.has(k)) map.set(k, { service: svc, vod: !!e.vod, movie: e.movie, date: e.date, regions: [reg] });
    else {
      const x = map.get(k);
      if (!x.regions.includes(reg)) x.regions.push(reg);
      if (e.date < x.date) x.date = e.date;
    }
  }
  const byService = {};
  for (const x of map.values()) { const gk = (x.vod ? "$|" : "") + x.service; (byService[gk] = byService[gk] || []).push(x); }
  const groups = Object.keys(byService).map((gk) => ({
    service: gk.replace(/^\$\|/, ""),
    vod: gk.startsWith("$|"),
    icon: icons[gk.replace(/^\$\|/, "")] || null,
    items: byService[gk].sort((a, b) => b.date.localeCompare(a.date) || (b.movie.imdb || 0) - (a.movie.imdb || 0)),
  })).sort((a, b) => (a.vod - b.vod) || b.items.length - a.items.length);

  return { offset, start: w.start, end: w.end, groups, icons, errors };
}

// ===================== WIDGET =====================
// Aplikace ukládá novinky pro widget, aby widget nemusel nic dlouho stahovat
// (iOS dává widgetu jen pár vteřin a málo paměti).
const WIDGET_FILE = fm.joinPath(fm.documentsDirectory(), "nove-filmy-widget.json");
function compactItem(it) {
  const m = it.movie;
  const icons = {};
  for (const r of ["CZ", "PL", "US"]) for (const n of m.avail[r]) if (m.icons && m.icons[n]) icons[n] = m.icons[n];
  if (m.icons && m.icons[it.service]) icons[it.service] = m.icons[it.service];
  return { service: it.service, vod: !!it.vod, date: it.date, regions: it.regions,
    movie: { id: m.id, title: m.title, poster: m.poster, backdrop: m.backdrop, jw: m.jw, imdb: m.imdb, avail: m.avail, icons } };
}
function saveWidgetData(weeksList) {
  const items = [];
  for (const wk of weeksList) for (const g of wk.groups) for (const it of g.items) items.push(compactItem(it));
  items.sort((a, b) => b.date.localeCompare(a.date) || (b.movie.imdb || 0) - (a.movie.imdb || 0));
  try { fm.writeString(WIDGET_FILE, JSON.stringify({ saved: Date.now(), items: items.slice(0, 150) })); } catch (e) { console.warn(e); }
}
function loadWidgetData() {
  try { if (fm.fileExists(WIDGET_FILE)) return JSON.parse(fm.readString(WIDGET_FILE)); } catch (e) {}
  return null;
}
// Rychlé stažení posledních 3 dnů (jen CZ + PL, max 30 titulů na den)
async function fetchWidgetFresh() {
  const today = new Date();
  const tasks = [];
  for (const r of CONFIG.regions) for (let i = 0; i < 3; i++) tasks.push(() => fetchDay(r, ymd(addDays(today, -i)), true).catch(() => []));
  const all = (await pool(tasks, 6)).flat();
  const map = new Map();
  for (const e of all) {
    const k = e.service + "|" + e.movie.id;
    if (!map.has(k)) map.set(k, { service: e.service, movie: e.movie, date: e.date, regions: [e.region] });
    else if (!map.get(k).regions.includes(e.region)) map.get(k).regions.push(e.region);
  }
  return [...map.values()].map(compactItem);
}
async function loadImg(url) {
  if (!url) return null;
  const key = "img_" + url.replace(/[^a-z0-9]/gi, "_").slice(-120);
  const p = fm.joinPath(CACHE_DIR, key);
  if (fm.fileExists(p)) return fm.readImage(p);
  try {
    const im = await new Request(url).loadImage();
    fm.writeImage(p, im);
    return im;
  } catch (e) { return null; }
}

// ztmaví spodní část obrázku, aby byl čitelný text
function darken(image) {
  const ctx = new DrawContext();
  ctx.size = image.size;
  ctx.drawImageInRect(image, new Rect(0, 0, image.size.width, image.size.height));
  const h = image.size.height;
  for (let i = 0; i < 20; i++) {
    ctx.setFillColor(new Color("#000", 0.04 * i));
    ctx.fillRect(new Rect(0, h * (0.4 + i * 0.03), image.size.width, h * 0.03 + 1));
  }
  return ctx.getImage();
}

let WSEL = null; // vybrané služby pro widget
function availFor(m, r) { return m.avail[r].filter((n) => !WSEL || WSEL.has(n)); }
function flagsFor(m) {
  let s = "";
  if (availFor(m, "CZ").length) s += FLAGS.CZ;
  if (availFor(m, "PL").length) s += FLAGS.PL;
  if (availFor(m, "US").length) s += FLAGS.US;
  return s;
}

async function buildWidget() {
  const size = config.widgetFamily || "large";
  const param = (args.widgetParameter || "").trim();
  const count = { small: 1, medium: 4, large: 8 }[size] || 8;
  const prefs = loadPrefs();
  WSEL = prefs.services ? new Set(prefs.services) : null;

  let items = [];
  const stored = loadWidgetData();
  const fresh = stored && Date.now() - stored.saved < 6 * 36e5;
  if (stored) items = stored.items.slice();
  if (!fresh) {
    const got = await Promise.race([
      fetchWidgetFresh().catch(() => null),
      new Promise((res) => Timer.schedule(12000, false, () => res(null))),
    ]);
    if (got && got.length) {
      const ids = new Set(got.map((x) => x.service + "|" + x.movie.id));
      items = got.concat(items.filter((x) => !ids.has(x.service + "|" + x.movie.id)));
    }
  }
  items = items.filter((it) => !WSEL || WSEL.has(it.service));
  if (param) {
    const P = param.toUpperCase();
    items = items.filter((it) =>
      P === "CRC" ? it.service === "Criterion Channel"
      : P === "CZ" || P === "PL" ? it.regions.includes(P)
      : it.service.toLowerCase().includes(param.toLowerCase()));
  }
  // nejnovější nahoře, v rámci dne podle IMDb; bez duplicit napříč službami
  const seen = new Set();
  items = items.sort((a, b) => b.date.localeCompare(a.date) || (b.movie.imdb || 0) - (a.movie.imdb || 0))
    .filter((it) => (seen.has(it.movie.id) ? false : (seen.add(it.movie.id), true)))
    .slice(0, count);

  const w = new ListWidget();
  w.backgroundColor = new Color("#121018");
  w.url = URLScheme.forRunningScript();
  w.refreshAfterDate = new Date(Date.now() + 3 * 36e5);

  if (!items.length) {
    const t = w.addText(loadWidgetData() ? "No new movies" : "Open the app once to load the data");
    t.textColor = Color.white(); t.font = Font.mediumSystemFont(13);
    return w;
  }

  if (size === "small") {
    const it = items[0];
    const bg = await loadImg(it.movie.backdrop || it.movie.poster);
    if (bg) w.backgroundImage = darken(bg);
    w.addSpacer();
    const t = w.addText(it.movie.title || "");
    t.font = Font.boldSystemFont(14); t.textColor = Color.white(); t.lineLimit = 2;
    t.shadowColor = Color.black(); t.shadowRadius = 3;
    const row = w.addStack();
    row.centerAlignContent();
    const logo = await loadImg((it.movie.icons || {})[it.service]);
    if (logo) {
      const li = row.addImage(logo);
      li.imageSize = new Size(14, 14); li.cornerRadius = 3;
      row.addSpacer(4);
    }
    const s = row.addText(`${logo ? "" : it.service + " "}${flagsFor(it.movie)}`);
    s.font = Font.systemFont(10); s.textColor = new Color("#eee"); s.lineLimit = 1;
    s.shadowColor = Color.black(); s.shadowRadius = 3;
    if (it.movie.jw) w.url = it.movie.jw;
    return w;
  }

  const head = w.addStack();
  const ht = head.addText("🎬 New on streaming");
  ht.font = Font.boldSystemFont(13); ht.textColor = Color.white();
  head.addSpacer();
  const hp = head.addText(param || "CZ · PL · CC");
  hp.font = Font.systemFont(11); hp.textColor = new Color("#999");
  w.addSpacer(6);

  const rows = size === "large" ? 2 : 1;
  const perRow = 4;
  const posterW = 68, posterH = 100;
  const imgs = await Promise.all(items.map((it) => loadImg(it.movie.poster ? it.movie.poster.replace("/s332/", "/s166/") : null)));
  const logos = await Promise.all(items.map((it) => loadImg((it.movie.icons || {})[it.service])));
  for (let r = 0; r < rows; r++) {
    const row = w.addStack();
    row.spacing = 8;
    for (let c = 0; c < perRow; c++) {
      const i = r * perRow + c;
      const col = row.addStack();
      col.layoutVertically();
      col.size = new Size(posterW, 0);
      if (i >= items.length) continue;
      const it = items[i];
      if (it.movie.jw) col.url = it.movie.jw;
      if (imgs[i]) {
        const im = col.addImage(imgs[i]);
        im.imageSize = new Size(posterW, posterH);
        im.cornerRadius = 6;
      } else {
        const ph = col.addStack(); ph.size = new Size(posterW, posterH);
        ph.backgroundColor = new Color("#333"); ph.cornerRadius = 6;
      }
      col.addSpacer(3);
      const t = col.addText(it.movie.title || "");
      t.font = Font.semiboldSystemFont(9); t.textColor = Color.white(); t.lineLimit = 1;
      const cap = col.addStack();
      cap.centerAlignContent();
      const logo = logos[i];
      if (logo) {
        const li = cap.addImage(logo);
        li.imageSize = new Size(10, 10); li.cornerRadius = 3;
        cap.addSpacer(3);
      }
      const s = cap.addText(logo ? flagsFor(it.movie) : `${flagsFor(it.movie)} ${it.service}`);
      s.font = Font.systemFont(8); s.textColor = new Color("#aaa"); s.lineLimit = 1;
    }
    if (r < rows - 1) w.addSpacer(8);
  }
  return w;
}

// ===================== APLIKACE (WebView) =====================
const HTML = `<!DOCTYPE html><html><head>
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<style>
:root{--bg:#0f0e14;--card:#1b1924;--muted:#9a96a8;--acc:#b28cff}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;background:var(--bg);color:#eee;font:15px -apple-system,system-ui,sans-serif;padding-bottom:40px}
header{position:sticky;top:0;z-index:5;background:rgba(15,14,20,.92);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);padding:14px 14px 8px}
h1{font-size:22px;margin:0 0 8px}
.chips{display:flex;gap:6px;overflow-x:auto;padding-bottom:6px;scrollbar-width:none}
.chips::-webkit-scrollbar{display:none}
.chip{flex:none;padding:6px 11px;border-radius:16px;background:var(--card);color:#ddd;font-size:13px;border:1px solid #2a2735}
.chip.on{background:var(--acc);color:#111;border-color:var(--acc);font-weight:600}
.week{padding:4px 14px}
.week h2{font-size:17px;margin:18px 0 4px;color:#fff}
.svc{margin:14px 0 6px;font-size:13px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--acc)}
.svc span{color:var(--muted);font-weight:500}
.card{display:flex;gap:11px;background:var(--card);border-radius:12px;padding:9px;margin-bottom:8px}
.card img{width:62px;height:92px;border-radius:7px;object-fit:cover;background:#2a2735;flex:none}
.card .t{font-weight:650;font-size:15px;line-height:1.25}
.meta{color:var(--muted);font-size:12px;margin-top:3px}
.flags{font-size:15px;margin-top:5px;letter-spacing:2px}
.imdb{display:inline-block;background:#f5c518;color:#000;font-weight:700;font-size:11px;padding:1px 5px;border-radius:4px;margin-right:6px}
.empty,.status{color:var(--muted);text-align:center;padding:16px;font-size:13px}
.err{color:#ff8a8a;font-size:11px;padding:4px 14px;white-space:pre-wrap}
#sentinel{height:60px}
#filters{display:none;padding:2px 0 6px}
#filters .lbl{font-size:11px;color:var(--muted);margin:6px 0 4px;text-transform:uppercase;letter-spacing:.04em}
#filters .chips{flex-wrap:wrap;overflow:visible}
.fbtn{margin-top:8px;width:100%;padding:10px;border-radius:10px;border:0;background:var(--acc);color:#111;font-weight:700;font-size:14px}
.vod{position:relative;display:inline-block;vertical-align:middle;margin-right:3px}
.vod .logo{margin-right:0}
.vod:after{content:"$";position:absolute;right:-3px;bottom:-3px;font-size:8px;font-weight:800;background:#f5c518;color:#000;border-radius:50%;width:10px;height:10px;line-height:10px;text-align:center}
.gear{position:absolute;top:12px;right:12px;background:var(--card);color:#ddd;border:1px solid #2a2735;border-radius:16px;padding:5px 10px;font-size:13px}
#settings{position:fixed;inset:0;background:var(--bg);z-index:25;overflow-y:auto;display:none;padding:14px 14px 90px}
#settings h3{margin:4px 0 4px;font-size:20px}
#settings h4{margin:18px 0 6px;font-size:13px;color:var(--acc);text-transform:uppercase;letter-spacing:.04em}
#settings .sub{color:var(--muted);font-size:12px;margin:10px 0 4px}
.srow{display:flex;align-items:center;gap:8px;padding:9px 10px;background:var(--card);border-radius:10px;margin-bottom:5px;font-size:15px}
.srow input{width:20px;height:20px;accent-color:#b28cff;margin:0}
.sbar{position:fixed;left:0;right:0;bottom:0;padding:10px 14px 24px;background:rgba(15,14,20,.95);display:flex;gap:8px;z-index:26}
.sbar button{flex:1;padding:12px;border-radius:10px;border:0;font-weight:600;font-size:14px;background:#2a2735;color:#fff}
.sbar button.pri{background:var(--acc);color:#111}
.search{width:100%;margin:0 0 8px;padding:9px 12px;border-radius:10px;border:1px solid #2a2735;background:var(--card);color:#fff;font-size:16px;outline:none}
.search:focus{border-color:var(--acc)}
#results{padding:4px 14px}
.logo,.card img.logo{width:20px;height:20px;border-radius:5px;object-fit:contain;vertical-align:middle;margin-right:2px;flex:none;background:none}
.lbadge{display:inline-block;vertical-align:middle;font-size:9px;font-weight:700;background:#2a2735;color:#ddd;border-radius:4px;padding:2px 4px;margin-right:2px;max-width:70px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.avl{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;margin-top:6px}
.avl .g{display:flex;align-items:center;gap:2px}
.avl .f{font-size:13px;margin-right:2px}
.svc .logo{width:20px;height:20px;margin-right:6px}
#modal .av .s{display:inline-flex;align-items:center;margin:3px 10px 3px 0}
#modal .av .s .logo{width:22px;height:22px;margin-right:6px}
.spin{width:22px;height:22px;border:3px solid #333;border-top-color:var(--acc);border-radius:50%;animation:s 1s linear infinite;margin:10px auto}
@keyframes s{to{transform:rotate(360deg)}}
#modal{position:fixed;inset:0;background:var(--bg);z-index:20;overflow-y:auto;display:none}
#modal .banner{width:100%;aspect-ratio:16/9;object-fit:cover;display:block;background:#222}
#modal .bwrap{position:relative}
#modal .bwrap:after{content:"";position:absolute;inset:0;background:linear-gradient(transparent 50%,var(--bg))}
#modal .close{position:fixed;top:12px;right:12px;z-index:30;background:rgba(0,0,0,.6);color:#fff;border:0;border-radius:50%;width:34px;height:34px;font-size:18px}
#modal .body{padding:0 16px 40px;margin-top:-40px;position:relative;z-index:2}
#modal .top{display:flex;gap:14px;align-items:flex-end}
#modal .top img{width:96px;border-radius:9px;box-shadow:0 6px 20px rgba(0,0,0,.5)}
#modal h3{font-size:22px;margin:0}
#modal p{line-height:1.45;color:#ddd}
#modal .row{margin:6px 0;font-size:14px}
#modal .row b{color:var(--muted);font-weight:500;display:inline-block;min-width:78px}
#modal .av{background:var(--card);border-radius:10px;padding:10px 12px;margin-top:12px}
#modal .av div{margin:4px 0;font-size:14px}
#modal .btns{display:flex;gap:8px;margin-top:16px}
#modal .btns button{flex:1;padding:11px;border-radius:10px;border:0;font-weight:600;font-size:14px}
.b-imdb{background:#f5c518;color:#000}.b-jw{background:#2a2735;color:#fff}
</style></head><body>
<header><button id="setbtn" class="gear">⚙️ My services</button><h1>🎬 Movie Night <small style="font-size:11px;color:#9a96a8;font-weight:400">v__VERSION__</small></h1>
<div id="notice" class="err" style="display:none;padding:4px 0 8px;color:#b28cff"></div>
<input id="q" class="search" type="search" placeholder="🔍 Search a movie – is it streaming?" autocomplete="off" autocorrect="off">
<div class="chips" id="modes"></div><div id="filters"></div><div class="chips" id="regions"></div><div class="chips" id="services"></div></header>
<div id="results" style="display:none"></div><div id="list"></div><div id="status" class="status"><div class="spin"></div>Loading…</div><div id="sentinel"></div>
<div id="settings"><h3>My streaming services</h3>
<div class="meta">Check the services you use. The app and widget will show only those. Your choice is saved.</div>
<div id="slist"></div>
<div class="sbar" id="sbar"><button id="sall">Select all</button><button id="snone">Deselect all</button><button id="ssave" class="pri">Save</button></div></div>
<div id="modal"><button class="close" onclick="closeModal()">✕</button><div id="mbody"></div></div>
<script>
window.onerror=function(msg,src,line){const e=document.getElementById("status");if(e)e.innerHTML+='<div class="err">JS error: '+String(msg).replace(/</g,"&lt;")+' (line '+line+')</div>';};
function notice(t){const n=document.getElementById("notice");n.textContent=t;n.style.display="block"}
const FLAGS={CZ:"🇨🇿",PL:"🇵🇱",US:"🇺🇸"};
const ICONS={};
let SEL=null,SHOW_STREAM=true,SHOW_VOD=false;
function okSvc(n){return !SEL||SEL.has(n)}
// filtr země a služeb platí i pro ikony v kartě a v detailu filmu
function REGS(){if(!fRegion.size)return ["CZ","PL","US"];return [...fRegion].map(k=>k==="CRC"?"US":k)}
function okF(n){return searching()||!fService.size||fService.has(n)}
function A(m,r){return SHOW_STREAM&&REGS().includes(r)?m.avail[r].filter(n=>okSvc(n)&&okF(n)):[]}
function V(m,r){return SHOW_VOD&&REGS().includes(r)&&m.rent&&m.rent[r]?m.rent[r].filter(okSvc):[]}
function vodLogo(n){return '<span class="vod" title="'+esc(n)+'">'+(ICONS[n]?logo(n):'<span class="lbadge">'+esc(n)+'</span>')+'</span>'}
function logo(n,cls){const u=ICONS[n];return u?'<img class="logo'+(cls?' '+cls:'')+'" src="'+esc(u)+'" alt="'+esc(n)+'">':'<span class="lbadge">'+esc(n)+'</span>'}
function availRow(m,only){let h="";for(const r of (only?[only]:["CZ","PL","US"])){const l=A(m,r),v=V(m,r).filter(n=>!l.includes(n));if(!l.length&&!v.length)continue;
  h+='<span class="g"><span class="f">'+FLAGS[r]+'</span>'+l.slice(0,5).map(n=>logo(n)).join("")+(l.length>5?'<span class="meta">+'+(l.length-5)+'</span>':'')+v.slice(0,4).map(vodLogo).join("")+'</span>'}
  return h?'<div class="avl">'+h+'</div>':''}
const weeks=[];let loading=true,done=false;let fRegion=new Set();let fService=new Set();const movies={};
let __q=[],__w=null;
function send(m){const s=JSON.stringify(m);if(__w){const w=__w;__w=null;w(s)}else __q.push(s)}
window.__next=function(cb){if(__q.length)cb(__q.shift());else __w=cb};
function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]))}
function fmtD(s){const [y,m,d]=s.split("-");return ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][+m-1]+" "+(+d)}
function flags(m){let s="";if(A(m,"CZ").length)s+=FLAGS.CZ;if(A(m,"PL").length)s+=FLAGS.PL;if(A(m,"US").length)s+=FLAGS.US+'<small style="font-size:10px;letter-spacing:0;color:#9a96a8"> CC</small>';return s}
function okRegion(it){
  if(!fRegion.size)return true;
  if(fRegion.has("CRC")&&it.service==="Criterion Channel")return true;
  return it.service!=="Criterion Channel"&&it.regions.some(r=>fRegion.has(r))}
function okItem(it){return okMovie(it.movie)&&(it.vod?SHOW_VOD:SHOW_STREAM)&&okRegion(it)&&okSvc(it.service)&&(!fService.size||fService.has(it.service))}
function modeChips(){const M=[["S","📺 Stream",SHOW_STREAM],["V","💲 Video on demand",SHOW_VOD]];
  const n=fGenres.size+(fImdb?1:0)+(fYear?1:0);
  document.getElementById("modes").innerHTML=M.map(([k,l,on])=>'<div class="chip'+(on?' on':'')+'" onclick="setMode(\\''+k+'\\')">'+(on?'☑︎ ':'☐ ')+l+'</div>').join("")
   +'<div class="chip'+(n||fOpen?' on':'')+'" onclick="toggleFilters()">🎚 Filters'+(n?' ('+n+')':'')+'</div>'}
// ---- filtry: žánr, IMDb, rok
const GENRE_LIST=[["Action","Action","act"],["Comedy","Comedy","cmy"],["Drama","Drama","drm"],["Thriller","Thriller","trl"],["Horror","Horror","hrr"],["Sci-Fi","Sci-Fi","scf"],["Fantasy","Fantasy","fnt"],["Crime","Crime","crm"],["Romance","Romance","rma"],["Animation","Animation","ani"],["Documentary","Documentary","doc"],["Family","Family","fml"],["History","History","hst"],["War","War","war"],["Western","Western","wsn"],["Music","Music","msc"],["Sport","Sport","spt"],["European","European","eur"]];
const GENRE_ALIAS={akce:"act",akcni:"act",action:"act",komedie:"cmy",comedy:"cmy",drama:"drm",thriller:"trl",horor:"hrr",horror:"hrr",scifi:"scf","sci-fi":"scf",fantasy:"fnt",krimi:"crm",crime:"crm",romanticky:"rma",romance:"rma",romanticke:"rma",animovany:"ani",animace:"ani",animation:"ani",dokument:"doc",dokumentarni:"doc",documentary:"doc",rodinny:"fml",family:"fml",historicky:"hst",history:"hst",valecny:"war",war:"war",western:"wsn",hudebni:"msc",music:"msc",sport:"spt",sportovni:"spt"};
function genreCode(v){const k=v.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/\\s+/g,"");return GENRE_ALIAS[k]||null}
let fGenres=new Set(),fImdb=0,fYear=0,fOpen=false;
function okMovie(m){if(fGenres.size&&!m.genres.some(g=>fGenres.has(g)))return false;if(fImdb&&!((m.imdb||0)>=fImdb))return false;if(fYear&&!((m.year||0)>=fYear))return false;return true}
function toggleFilters(){fOpen=!fOpen;renderFilters();modeChips()}
function renderFilters(){const F=document.getElementById("filters");F.style.display=fOpen?"block":"none";if(!fOpen)return;
  const chip=(on,l,js)=>'<div class="chip'+(on?' on':'')+'" onclick="'+js+'">'+l+'</div>';
  F.innerHTML='<div class="lbl">Genre</div><div class="chips">'+GENRE_LIST.map(([en,cz])=>chip(fGenres.has(en),(fGenres.has(en)?'☑︎ ':'☐ ')+cz,"togG(\\'"+en+"\\')")).join("")+'</div>'
   +'<div class="lbl">IMDb rating</div><div class="chips">'+[[0,"All"],[6,"6+"],[7,"7+"],[8,"8+"]].map(([v,l])=>chip(fImdb===v,l,"setImdb("+v+")")).join("")+'</div>'
   +'<div class="lbl">Release year</div><div class="chips">'+[[0,"All"],[2020,"2020+"],[2010,"2010+"],[2000,"2000+"],[1990,"1990+"]].map(([v,l])=>chip(fYear===v,l,"setYear("+v+")")).join("")+'</div>'
   +'<button class="fbtn" onclick="browseFilters()">🔍 Find movies by filters</button>'
   +((fGenres.size||fImdb||fYear)?'<button class="fbtn" style="background:#2a2735;color:#fff" onclick="clearFilters()">Clear filters</button>':'')}
function applyFilters(){renderFilters();modeChips();render();renderSearch()}
function togG(g){if(fGenres.has(g))fGenres.delete(g);else fGenres.add(g);applyFilters()}
function setImdb(v){fImdb=v;applyFilters()}
function setYear(v){fYear=v;applyFilters()}
function clearFilters(){fGenres=new Set();fImdb=0;fYear=0;applyFilters()}
function curMon(){const m=[];if(SHOW_STREAM)m.push("FLATRATE","FREE","ADS");if(SHOW_VOD)m.push("RENT","BUY");return m.length?m:["FLATRATE"]}
function startSearch(key,label,payload){sq=key;showResults(true);document.getElementById("results").innerHTML='<div class="spin"></div>';send(Object.assign({type:"search",q:key},payload));searchLabel=label}
let searchLabel="";
function browseFilters(){const codes=GENRE_LIST.filter(([en])=>fGenres.has(en)).map(x=>x[2]);fOpen=false;renderFilters();modeChips();
  startSearch("#filtry","Movies by filters",{browse:true,genres:codes,mon:curMon()})}
function closeResults(){sq="";lastSearch=null;document.getElementById("q").value="";showResults(false)}
function showResults(on){const R=document.getElementById("results"),L=document.getElementById("list"),S=document.getElementById("status"),SV=document.getElementById("services");
  R.style.display=on?"":"none";L.style.display=on?"none":"";S.style.display=on?"none":"";SV.style.display=on?"none":"";if(!on)setTimeout(check,50)}
function setMode(k){if(k==="S")SHOW_STREAM=!SHOW_STREAM;else SHOW_VOD=!SHOW_VOD;modeChips();
  send({type:"mode",showStream:SHOW_STREAM,showVod:SHOW_VOD});
  if(searching())renderSearch();else resetWeeks()}
function chips(){modeChips();
  const R=[["ALL","All"],["CZ","🇨🇿 Czechia"],["PL","🇵🇱 Poland"],["CRC","🇺🇸 Criterion"]];
  document.getElementById("regions").innerHTML=R.map(([k,l])=>'<div class="chip'+((k==="ALL"?!fRegion.size:fRegion.has(k))?' on':'')+'" onclick="setR(\\''+k+'\\')">'+(k==="ALL"?'':(fRegion.has(k)?'☑︎ ':'☐ '))+l+'</div>').join("");
  const cnt={};for(const w of weeks)for(const g of w.groups)for(const it of g.items)if((it.vod?SHOW_VOD:SHOW_STREAM)&&okRegion(it)&&okSvc(it.service))cnt[g.service]=(cnt[g.service]||0)+1;
  const svcs=Object.keys(cnt).sort((a,b)=>cnt[b]-cnt[a]);
  document.getElementById("services").innerHTML=['<div class="chip'+(!fService.size?' on':'')+'" onclick="setS(\\'ALL\\')">All services</div>'].concat(svcs.map(s=>'<div class="chip'+(fService.has(s)?' on':'')+'" onclick="setS('+esc(JSON.stringify(s)).replace(/"/g,"&quot;")+')">'+(fService.has(s)?'☑︎ ':'☐ ')+(ICONS[s]?logo(s):'')+esc(s)+' <span style="opacity:.6">'+cnt[s]+'</span></div>')).join("")}
function setR(k){if(k==="ALL")fRegion=new Set();else if(fRegion.has(k))fRegion.delete(k);else fRegion.add(k);render();renderSearch()}
function setS(s){if(s==="ALL")fService=new Set();else if(fService.has(s))fService.delete(s);else fService.add(s);render()}
function render(){
  chips();let h="";
  for(const w of weeks){
    h+='<div class="week"><h2>'+(w.offset===0?"This week":w.offset===1?"Last week":"Week")+' · '+fmtD(w.start)+' – '+fmtD(w.end)+'</h2>';
    let any=false;
    for(const g of w.groups){const its=g.items.filter(okItem);if(!its.length)continue;any=true;
      h+='<div class="svc">'+(g.vod?(ICONS[g.service]?vodLogo(g.service):'💲 '):(ICONS[g.service]?logo(g.service):''))+esc(g.service)+(g.vod?' <span>· 💲 rent/buy</span>':'')+' <span>· '+its.length+'</span></div>';
      for(const it of its){const m=it.movie;movies[m.id]=m;
        h+='<div class="card" onclick="openM(\\''+m.id+'\\',\\''+esc(it.service)+'\\',\\''+it.date+'\\')"><img loading="lazy" src="'+esc(m.poster||"")+'"><div>'
        +'<div class="t">'+esc(m.title)+'</div>'
        +'<div class="meta">'+(m.imdb?'<span class="imdb">IMDb '+m.imdb.toFixed(1)+'</span>':'')+esc([m.year,m.genres.slice(0,2).join(", ")].filter(Boolean).join(" · "))+'</div>'
        +(m.directors.length?'<div class="meta">Director: '+esc(m.directors.slice(0,2).join(", "))+'</div>':'')
        +'<div class="meta">Added '+fmtD(it.date)+' '+it.regions.map(r=>FLAGS[r]).join("")+'</div>'
        +availRow(m)+'</div></div>'}}
    if(!any)h+='<div class="empty">No movies match the filter</div>';
    if(w.errors&&w.errors.length)h+='<div class="err">⚠️ '+esc(w.errors.slice(0,3).join("\\n"))+'</div>';
    h+='</div>'}
  document.getElementById("list").innerHTML=h}
function openM(id,svc,date){const m=movies[id];
  const av=["CZ","PL","US"].map(r=>A(m,r).length?'<div>'+FLAGS[r]+' '+A(m,r).map(n=>'<span class="s">'+(ICONS[n]?logo(n):'')+esc(n)+'</span>').join("")+'</div>':'').join("")||'<div style="color:#9a96a8">'+(SEL?'Not on your services':'Not on any subscription right now')+'</div>';
  const rentHtml=m.rent?["CZ","PL"].map(r=>{const l=V(m,r);return l.length?'<div>'+FLAGS[r]+' '+l.map(n=>'<span class="s">'+(ICONS[n]?logo(n):'')+esc(n)+'</span>').join("")+'</div>':''}).join(""):"";
  document.getElementById("mbody").innerHTML=
   '<div class="bwrap"><img class="banner" src="'+esc(m.backdrop||m.posterLarge||"")+'"></div><div class="body"><div class="top">'
   +(m.posterLarge?'<img src="'+esc(m.posterLarge)+'">':'')+'<div><h3>'+esc(m.title)+'</h3><div class="meta">'+esc([m.year,m.runtime?m.runtime+" min":null].filter(Boolean).join(" · "))+'</div>'
   +(m.imdb?'<div style="margin-top:6px"><span class="imdb">IMDb '+m.imdb.toFixed(1)+'</span><span class="meta">'+(m.imdbVotes?m.imdbVotes.toLocaleString("en-US")+" votes":"")+'</span></div>':'')+'</div></div>'
   +'<div class="flags" style="font-size:20px;margin-top:12px">'+flags(m)+'</div>'
   +(m.desc?'<p>'+esc(m.desc)+'</p>':'<p class="meta">No description available.</p>')
   +(m.directors.length?'<div class="row"><b>Director</b>'+esc(m.directors.join(", "))+'</div>':'')
   +(m.cast.length?'<div class="row"><b>Cast</b>'+esc(m.cast.join(", "))+'</div>':'')
   +(m.genres.length?'<div class="row"><b>Genre</b>'+esc(m.genres.join(", "))+'</div>':'')
   +(svc?'<div class="row"><b>New on</b>'+esc(svc)+' · '+fmtD(date)+'</div>':'')
   +'<div class="av"><div style="color:#9a96a8;font-size:12px">WHERE TO WATCH (subscription/free)</div>'+av+'</div>'
   +(rentHtml?'<div class="av"><div style="color:#9a96a8;font-size:12px">💲 VIDEO ON DEMAND (RENT / BUY)</div>'+rentHtml+'</div>':'')
   +'<div class="btns">'+(m.imdbId?'<button class="b-imdb" onclick="send({type:\\'open\\',url:\\'https://www.imdb.com/title/'+m.imdbId+'/\\'})">IMDb</button>':'')
   +(m.jw?'<button class="b-jw" onclick="send({type:\\'open\\',url:'+esc(JSON.stringify(m.jw)).replace(/"/g,"&quot;")+'})">JustWatch</button>':'')+'</div></div>';
  const md=document.getElementById("modal");md.style.display="block";md.scrollTop=0;document.body.style.overflow="hidden"}
function closeModal(){document.getElementById("modal").style.display="none";document.body.style.overflow=""}
let sq="",st=null,lastSearch=null;
function searching(){return sq.length>=2}
document.getElementById("q").addEventListener("input",e=>{clearTimeout(st);const v=e.target.value.trim();sq=v;searchLabel="";
  if(v.length<2){showResults(false);lastSearch=null;return}
  showResults(true);document.getElementById("results").innerHTML='<div class="spin"></div>';
  const g=genreCode(v);
  st=setTimeout(()=>{if(g){const en=(GENRE_LIST.find(x=>x[2]===g)||[])[1];searchLabel="Genre: "+en;send({type:"search",q:v,browse:true,genres:[g],mon:curMon()})}else send({type:"search",q:v})},450)});
function searchResults(r){if(r.q!==sq)return;Object.assign(ICONS,r.icons||{});lastSearch=r;renderSearch()}
function renderSearch(){const r=lastSearch;if(!r)return;
  const R=document.getElementById("results");
  if(r.error){R.innerHTML='<div class="err">⚠️ '+esc(r.error)+'</div>';return}
  const regs=fRegion.size?REGS():null,reg=null;
  const items=(regs?r.items.filter(m=>regs.some(g=>A(m,g).length||V(m,g).length)):r.items).filter(okMovie);
  const head='<div class="meta" style="display:flex;justify-content:space-between;align-items:center;margin:4px 0 8px"><span>'+esc(searchLabel||"Search results")+' · '+items.length+'</span><span class="chip" onclick="closeResults()">✕ Close</span></div>';
  if(!items.length){R.innerHTML=head+'<div class="empty">'+(regs&&r.items.length?'None of the results are streaming in '+regs.map(g=>FLAGS[g]).join(" "):'Nothing found')+'</div>';return}
  R.innerHTML=head+items.map(m=>{movies[m.id]=m;const any=A(m,"CZ").length||A(m,"PL").length||A(m,"US").length||V(m,"CZ").length||V(m,"PL").length;
    return '<div class="card" onclick="openM(\\''+m.id+'\\')"><img loading="lazy" src="'+esc(m.poster||"")+'"><div>'
    +'<div class="t">'+esc(m.title)+'</div>'
    +'<div class="meta">'+(m.imdb?'<span class="imdb">IMDb '+m.imdb.toFixed(1)+'</span>':'')+esc([m.year,m.genres.slice(0,2).join(", ")].filter(Boolean).join(" · "))+'</div>'
    +(m.directors.length?'<div class="meta">Director: '+esc(m.directors.slice(0,2).join(", "))+'</div>':'')
    +(any?availRow(m,reg):'<div class="meta" style="margin-top:6px">❌ '+(SEL?'Not on your services':'Not streaming in CZ/PL or on Criterion')+\'</div>')+'</div></div>'}).join("")}
// ---- nastavení služeb
let PK=null,draft=null;
function updGear(){document.getElementById("setbtn").textContent=SEL?"⚙️ My services ("+SEL.size+")":"⚙️ My services"}
function resetWeeks(){weeks.length=0;done=false;loading=true;document.getElementById("list").innerHTML="";document.getElementById("status").innerHTML='<div class="spin"></div>Reloading with new settings…'}
function addIcons(ic){for(const n in ic)ICONS[n]=ic[n];if(weeks.length)render();renderSearch()}
function setPrefs(p){SEL=p&&p.services?new Set(p.services):null;SHOW_STREAM=!p||p.showStream!==false;SHOW_VOD=!!(p&&p.showVod);updGear();if(weeks.length)render();renderSearch()}
function packagesList(p){PK=p;for(const r in p)for(const x of p[r])if(x.icon&&!ICONS[x.name])ICONS[x.name]=x.icon;renderSettings()}
function seenNames(){const s={CZ:new Set(),PL:new Set(),US:new Set()};const add=m=>{for(const r of ["CZ","PL","US"])for(const n of m.avail[r])s[r].add(n)};
  for(const w of weeks)for(const g of w.groups)for(const it of g.items){add(it.movie);if(it.service==="Criterion Channel")s.US.add(it.service)}
  if(lastSearch)for(const m of lastSearch.items)add(m);return s}
function allNames(){const s=new Set(),seen=seenNames();for(const r in seen)for(const n of seen[r])s.add(n);if(PK)for(const r in PK)for(const x of PK[r])s.add(x.name);if(SEL)for(const n of SEL)s.add(n);return [...s]}
function isOn(n){return draft?draft.has(n):true}
function renderSettings(){if(document.getElementById("settings").style.display!=="block")return;
  const seen=seenNames();let h="";
  for(const [r,label] of [["CZ","🇨🇿 Czechia"],["PL","🇵🇱 Poland"],["US","🇺🇸 USA"]]){
    const main=[...seen[r]].sort((a,b)=>a.localeCompare(b));
    const other=(PK&&PK[r]?PK[r].map(x=>x.name):[]).filter(n=>!seen[r].has(n)).sort((a,b)=>a.localeCompare(b));
    if(!main.length&&!other.length)continue;
    h+='<h4>'+label+'</h4>';
    const row=n=>'<label class="srow"><input type="checkbox" data-n="'+esc(n)+'"'+(isOn(n)?' checked':'')+'>'+(ICONS[n]?logo(n):'')+esc(n)+'</label>';
    h+=main.map(row).join("");
    if(other.length)h+='<div class="sub">More services in this country</div>'+other.map(row).join("")}
  if(!PK)h+='<div class="status"><div class="spin"></div>Loading services…</div>';
  document.getElementById("slist").innerHTML=h}
document.getElementById("setbtn").addEventListener("click",()=>{const seen=seenNames(),o={};for(const r in seen)o[r]=[...seen[r]];
  const rent={CZ:new Set(),PL:new Set()};const addR=m=>{if(m.rent)for(const r of ["CZ","PL"])for(const n of m.rent[r]||[])rent[r].add(n)};
  for(const w of weeks)for(const g of w.groups)for(const it of g.items)addR(it.movie);if(lastSearch)lastSearch.items.forEach(addR);
  o.rent={CZ:[...rent.CZ],PL:[...rent.PL]};send({type:"settings",seen:o,icons:ICONS})});
document.getElementById("slist").addEventListener("change",e=>{const n=e.target.dataset.n;if(n==null)return;if(!draft)draft=new Set(allNames());if(e.target.checked)draft.add(n);else draft.delete(n);renderSettings()});
document.getElementById("sall").addEventListener("click",()=>{draft=null;renderSettings()});
document.getElementById("snone").addEventListener("click",()=>{draft=new Set();renderSettings()});
document.getElementById("ssave").addEventListener("click",()=>{SEL=draft&&draft.size?new Set(draft):null;send({type:"savePrefs",services:SEL?[...SEL]:null});
  document.getElementById("settings").style.display="none";document.body.style.overflow="";fService=new Set();updGear();render();renderSearch()});
function receive(w){Object.assign(ICONS,w.icons||{});weeks.push(w);loading=false;
  document.getElementById("status").innerHTML="";render();check()}
function fail(msg){loading=false;document.getElementById("status").innerHTML='<div class="err">⚠️ '+esc(msg)+'</div><div class="chip" style="display:inline-block;margin-top:8px" onclick="more()">Try again</div>'}
function more(){if(loading||done)return;loading=true;document.getElementById("status").innerHTML='<div class="spin"></div>Loading older week…';send({type:"more",offset:weeks.length})}
function check(){if(searching())return;const r=document.getElementById("sentinel").getBoundingClientRect();if(r.top<innerHeight+600)more()}
addEventListener("scroll",check,{passive:true});
</script></body></html>`;

async function runApp() {
  console.log("1) Start aplikace v" + VERSION);
  const wv = new WebView();
  let open = true;
  // nejdřív ukázat okno, pak do něj nahrát stránku
  const presented = wv.present(true).then(() => { open = false; console.log("Okno zavřeno"); });
  console.log("2) Okno zobrazeno, nahrávám stránku (" + HTML.length + " znaků)");
  await Promise.race([
    wv.loadHTML(HTML.replace("__VERSION__", VERSION)),
    new Promise((res) => Timer.schedule(8000, false, () => { console.warn("loadHTML trvá přes 8 s"); res(); })),
  ]);
  console.log("3) Stránka nahraná");
  try {
    const ok = await wv.evaluateJavaScript("typeof receive");
    console.log("4) JS stránky: receive = " + ok);
    await wv.evaluateJavaScript(`setPrefs(${JSON.stringify(loadPrefs())})`);
  } catch (e) { console.error("4) JS stránky nefunguje: " + e); }
  // aktualizace na pozadí, aplikace se ukáže hned
  selfUpdate(true).then((upd) => {
    if (upd) wv.evaluateJavaScript(`notice(${JSON.stringify("New version " + upd + " installed. Close and run again.")})`).catch(() => {});
  });

  const appWeeks = [];
  let gen = 0;
  async function sendWeek(offset) {
    const myGen = gen;
    try {
      console.log(`5) Načítám týden ${offset}…`);
      const wk = await getWeek(offset);
      if (offset <= 1) { appWeeks[offset] = wk; saveWidgetData(appWeeks.filter(Boolean)); }
      console.log(`6) Týden ${offset}: ${wk.groups.reduce((n, g) => n + g.items.length, 0)} filmů, chyby: ${wk.errors.length}` + (wk.errors.length ? " – " + wk.errors[0] : ""));
      if (myGen !== gen) return; // nastavení se mezitím změnilo
      await wv.evaluateJavaScript(`receive(${JSON.stringify(wk)})`);
    } catch (e) {
      console.error(e);
      try { await wv.evaluateJavaScript(`fail(${JSON.stringify(String(e.message || e))})`); } catch (e2) { console.error(e2); }
    }
  }
  const pkPromise = fetchPackages().catch(() => null);
  await sendWeek(0);
  // ikony ze seznamu služeb (stejné jako v okně Moje služby) i pro karty filmů
  const pk = await pkPromise;
  if (pk) {
    const ic = {};
    for (const r in pk) for (const x of pk[r]) if (x.icon) ic[x.name] = x.icon;
    try { await wv.evaluateJavaScript(`addIcons(${JSON.stringify(ic)})`); } catch (e) { console.warn(e); }
  }

  while (open) {
    const raw = await Promise.race([wv.evaluateJavaScript("__next(completion)", true), presented]);
    if (!open || !raw) break;
    let msg; try { msg = JSON.parse(raw); } catch (e) { continue; }
    // načítání týdnů běží na pozadí, aby neblokovalo hledání
    if (msg.type === "more") sendWeek(msg.offset);
    else if (msg.type === "open") Safari.open(msg.url);
    else if (msg.type === "savePrefs") savePrefs({ ...loadPrefs(), services: msg.services });
    else if (msg.type === "mode") {
      const p = { ...loadPrefs(), showStream: !!msg.showStream, showVod: !!msg.showVod };
      // první zapnutí VOD: vybrat všechny půjčovny, pokud má uživatel vlastní výběr služeb
      if (p.showVod && p.services && !p.services.some((n) => STORE_RE.test(n))) p.services = p.services.concat(["Amazon Video", "Apple TV", "Google Play Movies", "Rakuten TV"]);
      savePrefs(p);
      await wv.evaluateJavaScript(`setPrefs(${JSON.stringify(p)});resetWeeks()`);
      appWeeks.length = 0; gen++;
      sendWeek(0);
    }
    else if (msg.type === "settings") {
      const p = await showServicesWindow(msg.seen, msg.icons);
      await wv.evaluateJavaScript(`setPrefs(${JSON.stringify(p)});resetWeeks()`);
      appWeeks.length = 0; gen++;
      sendWeek(0);
    }
    else if (msg.type === "packages") {
      let pk;
      try { pk = await fetchPackages(); } catch (e) { pk = { CZ: [], PL: [], US: [] }; }
      await wv.evaluateJavaScript(`packagesList(${JSON.stringify(pk)})`);
    }
    else if (msg.type === "search") {
      // hledání běží na pozadí s časovým limitem, aby se aplikace nezasekla
      (async () => {
        let r;
        try {
          r = await Promise.race([
            searchMovies(msg.q, { browse: msg.browse, genres: msg.genres, mon: msg.mon }),
            new Promise((_, rej) => Timer.schedule(20000, false, () => rej(new Error("Search timed out, try again")))),
          ]);
        } catch (e) { r = { q: msg.q, items: [], error: String(e.message || e) }; }
        try { await wv.evaluateJavaScript(`searchResults(${JSON.stringify(r)})`); } catch (e) { console.error(e); }
      })();
    }
  }
}

// ===================== AKTUALIZACE =====================
function newer(a, b) {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return false;
}
// Vrátí novou verzi (string), pokud se skript aktualizoval, jinak null.
async function selfUpdate(force) {
  if (!UPDATE_URL) return null;
  const stamp = fm.joinPath(CACHE_DIR, "last-update-check");
  if (!force && fm.fileExists(stamp) && (Date.now() - fm.modificationDate(stamp).getTime()) / 36e5 < UPDATE_EVERY_HOURS) return null;
  fm.writeString(stamp, String(Date.now()));
  try {
    const r = new Request(UPDATE_URL);
    r.headers = { Accept: "application/vnd.github.raw", "User-Agent": "Scriptable" };
    r.timeoutInterval = 10;
    const code = await r.loadString();
    const m = code.match(/const VERSION = "([0-9.]+)"/);
    if (!m || !code.includes("getWeek(") || !newer(m[1], VERSION)) return null;
    const self = module.filename;
    const target = FileManager.iCloud().isFileStoredIniCloud(self) ? FileManager.iCloud() : FileManager.local();
    target.writeString(self, code);
    console.log(`Aktualizováno ${VERSION} → ${m[1]}`);
    return m[1];
  } catch (e) {
    console.warn("Kontrola aktualizace selhala: " + e.message);
    return null;
  }
}

// ===================== START =====================
if (config.runsInWidget) {
  let w;
  try {
    w = await buildWidget();
  } catch (e) {
    w = new ListWidget();
    w.backgroundColor = new Color("#121018");
    const t = w.addText("⚠️ " + String(e.message || e));
    t.textColor = Color.white(); t.font = Font.systemFont(11);
  }
  Script.setWidget(w);
  await selfUpdate(false); // nová verze se projeví při dalším obnovení widgetu
} else if (args.queryParameters && args.queryParameters.sluzby) {
  await showServicesWindow(null, null);
} else if (args.queryParameters && args.queryParameters.preview) {
  const w = await buildWidget();
  await w[{ small: "presentSmall", medium: "presentMedium" }[args.queryParameters.preview] || "presentLarge"]();
} else {
  try {
    await runApp();
  } catch (e) {
    console.error(e);
    const a = new Alert();
    a.title = "Error";
    a.message = String(e.message || e);
    a.addAction("OK");
    await a.present();
  }
}
Script.complete();
