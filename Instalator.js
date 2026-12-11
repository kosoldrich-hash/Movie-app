// Instalátor „Movie Night“ pro Scriptable – vlož, spusť, hotovo.
const r = new Request("https://api.github.com/repos/kosoldrich-hash/Movie-app/contents/Nove-filmy-na-streamu.js?ref=main");
r.headers = { Accept: "application/vnd.github.raw", "User-Agent": "Scriptable" };
const code = await r.loadString();
let fm = FileManager.iCloud();
try { fm.documentsDirectory(); } catch (e) { fm = FileManager.local(); }
fm.writeString(fm.joinPath(fm.documentsDirectory(), "Movie Night.js"), code);
const v = (code.match(/const VERSION = "([0-9.]+)"/) || [])[1] || "?";
const a = new Alert();
a.title = "Hotovo";
a.message = "Skript „Movie Night“ verze " + v + " je nainstalovaný.";
a.addAction("OK");
await a.present();
