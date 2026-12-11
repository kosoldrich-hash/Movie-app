// Instalátor „Nové filmy“ pro Scriptable – vlož, spusť, hotovo.
const url = "https://raw.githubusercontent.com/kosoldrich-hash/Movie-app/main/Nove-filmy-na-streamu.js";
const code = await new Request(url + "?t=" + Date.now()).loadString();
let fm = FileManager.iCloud();
try { fm.documentsDirectory(); } catch (e) { fm = FileManager.local(); }
fm.writeString(fm.joinPath(fm.documentsDirectory(), "Nové filmy.js"), code);
const a = new Alert();
a.title = "Hotovo";
a.message = "Skript „Nové filmy“ je nainstalovaný. Najdeš ho v seznamu skriptů.";
a.addAction("OK");
await a.present();
