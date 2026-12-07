/* Aktien-Radar - statische PWA, liest data/quotes.json und data/news.json (per GitHub-Action aktualisiert) */
(function () {
'use strict';
var REPO = 'ayoub971-prog/aktien-radar';
var APP_VERSION = 'v38';
var SECTOR_ORDER = ['Halbleiter/Hardware', 'Software/KI', 'Energie', 'Industrie/Luftfahrt', 'Finanzen', 'Rohstoffe/Gold', 'Konsum/Internet', 'Gesundheit', 'ETFs/Indizes', 'Sonstige'];
var TAGS = [
  { n: 'Quartalszahlen', re: /quartalszahl|quartalsergebnis|quartalsbericht|jahreszahlen|halbjahreszahlen|geschäftszahlen|\bearnings\b|quarterly results|\bq[1-4]\b.{0,12}(results|earnings|revenue)|(results|earnings) for (the )?(first|second|third|fourth)|\bumsatz\b|\bbilanz\b/i },
  { n: 'Gewinnwarnung', re: /gewinnwarnung|profit warning|senkt (die |seine |ihre )?(prognose|ziele)|cuts? (its )?(outlook|guidance|forecast)|lowers? (its )?(outlook|guidance)|warns? (of|on) (profit|earnings|sales)/i },
  { n: 'Übernahme', re: /übernahme|übernimmt|fusion|akquisition|\bacquires?\b|\bacquisition\b|\bmerger\b|\btakeover\b|\bbuyout\b|\bkauft\b.{0,30}(firma|unternehmen|startup)/i },
  { n: 'Klage', re: /\bklage\b|\bklagen\b|verklagt|\blawsuit\b|\bsues?\b|\bsued\b|kartell|antitrust|ermittlung|investigation|\bprobe\b|strafe|\bsettlement\b|\bsec charges\b/i },
  { n: 'Zoll', re: /\bzoll\b|\bzölle\b|\bzöllen\b|\btariffs?\b|handelskrieg|handelskonflikt|trade war|exportkontroll|export controls?|sanktion|sanctions?|embargo/i },
  { n: 'Zinsentscheid', re: /zinsentscheid|zinssenkung|zinserhöhung|leitzins|\bfed\b|\bfomc\b|\bsnb\b|\bezb\b|\becb\b|interest rates?|rate (cut|hike|decision)|powell|notenbank|nationalbank|federal reserve/i },
  { n: 'Rückruf', re: /rückruf|rückrufaktion|\brecalls?\b/i },
  { n: 'Prognose', re: /prognose|ausblick|\bguidance\b|\bforecast\b|\boutlook\b/i },
  { n: 'Upgrade/Downgrade', re: /\bupgrades?\b|\bdowngrades?\b|hochgestuft|abgestuft|heraufgestuft|herabgestuft|kaufempfehlung|kursziel|price target|\boutperform\b|\bunderperform\b|\boverweight\b|\bunderweight\b|analyst/i }
];
var NEW_GAP_MS = 30 * 60 * 1000;
var DAY = 86400000;

/* ---------- Hilfen ---------- */
function $(id) { return document.getElementById(id); }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
var errCount = 0;
function showErr(msg, kind) {
  try {
    var b = $('errBanner'); if (!b) return;
    if (errCount >= 4) return; errCount++;
    var d = document.createElement('div'); d.className = 'banner' + (kind === 'warn' ? '' : ' err'); d.textContent = msg; b.appendChild(d);
  } catch (e) {}
}
window.addEventListener('error', function (e) { showErr('Fehler: ' + (e && e.message ? e.message : 'unbekannt')); });
window.addEventListener('unhandledrejection', function (e) { showErr('Fehler: ' + (e && e.reason && e.reason.message ? e.reason.message : String(e && e.reason))); });

var store = {};
function lsGet(k) { try { var v = localStorage.getItem(k); return v === null ? (store[k] === undefined ? null : store[k]) : v; } catch (e) { return store[k] === undefined ? null : store[k]; } }
function lsSet(k, v) { store[k] = v; try { localStorage.setItem(k, v); } catch (e) {} }
function loadState() {
  var s = null; try { s = JSON.parse(lsGet('ar.state') || 'null'); } catch (e) {}
  if (!s || typeof s !== 'object') s = {};
  s.hidden = s.hidden instanceof Array ? s.hidden : []; s.custom = s.custom instanceof Array ? s.custom : [];
  s.order = s.order instanceof Array ? s.order : []; s.sec = s.sec && typeof s.sec === 'object' ? s.sec : {};
  s.sort = s.sort || 'eigene';
  // Alias: lokal per Kürzel hinzugefügtes BYD/BYDDY -> 1211.HK (Standardliste)
  var AL = { 'BYD': '1211.HK', 'BYDDY': '1211.HK', 'BYDDF': '1211.HK' };
  s.custom = s.custom.filter(function (c) { var t = AL[String(c.symbol).toUpperCase()] || (/^byd\b/i.test(c.name || '') && String(c.symbol).toUpperCase() !== '1211.HK' ? '1211.HK' : null); if (!t) return true; s.order = s.order.map(function (o) { return o === c.symbol ? t : o; }); return false; });
  s.order = s.order.filter(function (o, i) { return s.order.indexOf(o) === i; });
  return s;
}
var S = loadState();
function saveState() { lsSet('ar.state', JSON.stringify(S)); }

function fmtNum(x, d) {
  if (x == null || isNaN(x)) return '-';
  try { return new Intl.NumberFormat('de-CH', { minimumFractionDigits: d, maximumFractionDigits: d }).format(x); } catch (e) { return Number(x).toFixed(d); }
}
function fmtPrice(x) { return fmtNum(x, Math.abs(x) < 10 ? 3 : 2); }
function fmtSigned(x, d) { if (x == null || isNaN(x)) return '-'; return (x > 0 ? '+' : (x < 0 ? '-' : '')) + fmtNum(Math.abs(x), d); }
function ago(iso) {
  if (!iso) return 'unbekannt';
  var t = Date.parse(iso); if (isNaN(t)) return 'unbekannt';
  var m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'gerade eben';
  if (m < 60) return 'vor ' + m + ' Min';
  var h = Math.round(m / 60); if (h < 24) return 'vor ' + h + ' Std';
  var d = Math.round(h / 24); if (d === 1) return 'gestern';
  return 'vor ' + d + ' Tagen';
}
function fmtD(iso) { var t = Date.parse(iso || ''); if (isNaN(t)) return '-'; try { return new Date(t).toLocaleDateString('de-CH', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' }); } catch (e) { return iso.slice(0, 10); } }
function fmtDT(iso) {
  var t = Date.parse(iso || ''); if (isNaN(t)) return '-';
  try { return new Date(t).toLocaleString('de-CH', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); } catch (e) { return iso; }
}
function tagsFor(title) { var r = []; for (var i = 0; i < TAGS.length; i++) if (TAGS[i].re.test(title)) r.push(TAGS[i].n); return r; }

/* ---------- Daten ---------- */
var DEF = null, Q = null, N = null, CAT = null, dataErrors = [];
function getJSON(url) {
  return fetch(url, { cache: 'no-cache' }).then(function (r) {
    if (!r.ok) throw new Error(url + ' (HTTP ' + r.status + ')');
    return r.json();
  });
}
/* Audio-Sitzung: Podcast, Audioliste und Vorlesetexte werden nur beim Öffnen der App übernommen (Kaltstart oder
   nach >10 Min im Hintergrund ohne Wiedergabe). Kurse/News laden weiter normal. */
var SNAPWANT = { pod: true, aud: true, ai: true }, SNAP_AI = null, LAT = { pod: null, aud: null }, hiddenAt = 0;
document.addEventListener('visibilitychange', function () {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  // Sperrbildschirm zählt nie als „geschlossen“: Läuft Audio oder ist der Podcast mitten drin pausiert, bleibt alles fest.
  var busy = (POD.playing || POD.i > 0 || POD.si > 0 || POD.t > 0) || (P.playing || (P.sym && (P.idx > 0 || P.t > 0)));
  if (hiddenAt && Date.now() - hiddenAt > (+lsGet('ar.snapms') || 10 * 60e3) && !busy) SNAPWANT = { pod: true, aud: true, ai: true };
}, true);
function loadData() {
  var jobs = [
    getJSON('watchlist.json').then(function (d) { DEF = d; lsSet('ar.cache.wl', JSON.stringify(d)); }),
    getJSON('data/quotes.json').then(function (d) { Q = d; lsSet('ar.cache.q', JSON.stringify(d)); }),
    getJSON('data/news.json').then(function (d) { N = d; try { localStorage.setItem('ar.cache.n', JSON.stringify(d)); } catch (e) {} })
  ];
  var ij = getJSON('data/insights.json').then(function (d) { I = d; try { localStorage.setItem('ar.cache.i', JSON.stringify(d)); } catch (e) {} },
    function () { if (!I) { try { I = JSON.parse(localStorage.getItem('ar.cache.i') || 'null'); } catch (e) {} } });
  jobs.push(ij.then(function () {}, function () {}));
  var aj = getJSON('data/ai.json').then(function (d) { AI = d; if (SNAPWANT.ai || !SNAP_AI) { SNAP_AI = d; SNAPWANT.ai = false; } try { localStorage.setItem('ar.cache.ai', JSON.stringify(d)); } catch (e) {} },
    function () { if (!AI) { try { AI = JSON.parse(localStorage.getItem('ar.cache.ai') || 'null'); } catch (e) {} } });
  jobs.push(aj.then(function () {}, function () {}));
  // Per Kurzbefehl hinzugefügte Aktien automatisch einblenden (auch wenn früher entfernt)
  jobs.push(getJSON('data/added.json').then(function (d) { ADDED = d;
    var it = (d && d.items) || [], last = S.addSeen || 0, mx = last, ch = false;
    for (var i = 0; i < it.length; i++) {
      if (!(it[i].at > last)) continue; mx = Math.max(mx, it[i].at);
      var hi = S.hidden.indexOf(it[i].symbol); if (hi >= 0) { S.hidden.splice(hi, 1); ch = true; }
      if (S.order.length && S.order.indexOf(it[i].symbol) < 0) { S.order.push(it[i].symbol); ch = true; }
    }
    if (mx !== last || ch) { S.addSeen = mx; saveState(); }
  }, function () {}));
  jobs.push(getJSON('data/audio/index.json').then(function (d) { LAT.aud = d; if (SNAPWANT.aud || !AUD) { AUD = d; SNAPWANT.aud = false; } }, function () {}));
  jobs.push(podLoad());
  return Promise.all(jobs.map(function (j, i) { return j.then(function () { return null; }, function (e) { return { i: i, e: e }; }); })).then(function (res) {
    dataErrors = []; disTitles = null;
    var keys = ['ar.cache.wl', 'ar.cache.q', 'ar.cache.n'];
    for (var k = 0; k < res.length; k++) {
      if (res[k]) {
        var cached = null; try { cached = JSON.parse(lsGet(keys[res[k].i]) || 'null'); } catch (e) {}
        if (cached) { if (res[k].i === 0) DEF = DEF || cached; if (res[k].i === 1) Q = Q || cached; if (res[k].i === 2) N = N || cached; }
        dataErrors.push((cached ? 'Zeige zuletzt gespeicherte Daten. ' : 'Keine Daten. ') + 'Grund: ' + res[k].e.message);
      }
    }
    if (!DEF) DEF = { sectors: SECTOR_ORDER, stocks: [], market_topics: [] };
    if (!Q) Q = { quotes: {}, generated_at: null };
    if (!N) N = { items: [], generated_at: null };
    prepNews();
  });
}
var byId = {}, I = null, AI = null;
function prepNews() {
  var it = N.items || [];
  for (var i = 0; i < it.length; i++) { it[i]._t = Date.parse(it[i].published) || 0; it[i]._tags = tagsFor(it[i].title + ' ' + (it[i].title_de || '')); }
  it.sort(function (a, b) { return b._t - a._t; });
}

/* ---------- Watchlist (Standard + lokal) ---------- */
function stockList() {
  var out = [], seen = {}, i;
  var defs = (DEF && DEF.stocks) || [];
  for (i = 0; i < defs.length; i++) {
    var d = defs[i];
    if (S.hidden.indexOf(d.symbol) >= 0) continue;
    out.push({ symbol: d.symbol, name: d.name, sector: S.sec[d.symbol] || d.sector || 'Sonstige', custom: false }); seen[d.symbol] = 1;
  }
  for (i = 0; i < S.custom.length; i++) {
    var c = S.custom[i]; if (seen[c.symbol]) continue;
    out.push({ symbol: c.symbol, name: c.name || c.symbol, sector: S.sec[c.symbol] || c.sector || 'Sonstige', custom: true }); seen[c.symbol] = 1;
  }
  return out;
}
function orderedList() {
  var l = stockList(), pos = {}, i;
  for (i = 0; i < S.order.length; i++) pos[S.order[i]] = i;
  var base = {}; for (i = 0; i < l.length; i++) base[l[i].symbol] = i;
  l.sort(function (a, b) {
    var pa = pos[a.symbol] === undefined ? 100000 + base[a.symbol] : pos[a.symbol];
    var pb = pos[b.symbol] === undefined ? 100000 + base[b.symbol] : pos[b.symbol];
    return pa - pb;
  });
  return l;
}
function quoteOf(sym) { return Q && Q.quotes ? Q.quotes[sym] : null; }

/* ---------- Neu-Markierung ---------- */
var baseline = 0;
function initBaseline() {
  var now = Date.now(), last = parseInt(lsGet('ar.last') || '0', 10), base = parseInt(lsGet('ar.base') || '0', 10);
  if (!last || !base) base = now;                      // erster Besuch: nichts als neu markieren
  else if (now - last > NEW_GAP_MS) base = last;       // neuer Besuch: alles seit dem letzten Besuch ist neu
  lsSet('ar.base', String(base)); lsSet('ar.last', String(now)); baseline = base;
}
function touchLast() { lsSet('ar.last', String(Date.now())); }
function isNew(it) { return it._t > baseline; }
function newCount(sym) {
  var it = N.items || [], c = 0;
  for (var i = 0; i < it.length; i++) { if (it[i]._t <= baseline) break; if (it[i].symbols && it[i].symbols.indexOf(sym) >= 0) c++; }
  return c;
}

/* ---------- Darstellung ---------- */
function sparkSvg(q, w, h) {
  var pts = q && q.spark_day && q.spark_day.length >= 8 ? q.spark_day : (q && q.spark_5d && q.spark_5d.length >= 2 ? q.spark_5d : null);
  var up = q && q.change != null ? q.change >= 0 : true, col = up ? '#38c172' : '#ef5350';
  if (!pts) return '<svg class="spark" viewBox="0 0 100 32" aria-hidden="true"></svg>';
  var day = pts === q.spark_day, mn = Math.min.apply(null, pts), mx = Math.max.apply(null, pts);
  if (day && q.prev_close != null) { mn = Math.min(mn, q.prev_close); mx = Math.max(mx, q.prev_close); }
  var rg = mx - mn || 1, d = [], i;
  for (i = 0; i < pts.length; i++) d.push((i / (pts.length - 1) * 100).toFixed(1) + ',' + (30 - (pts[i] - mn) / rg * 28).toFixed(1));
  var base = day && q.prev_close != null ? '<line x1="0" x2="100" y1="' + (30 - (q.prev_close - mn) / rg * 28).toFixed(1) + '" y2="' + (30 - (q.prev_close - mn) / rg * 28).toFixed(1) + '" stroke="#6b7076" stroke-width="1" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>' : '';
  return '<svg class="spark" viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true">' + base + '<polyline fill="none" stroke="' + col + '" stroke-width="1.8" vector-effect="non-scaling-stroke" stroke-linejoin="round" points="' + d.join(' ') + '"/></svg>';
}
function chgPill(q) {
  if (!q || q.change_pct == null) return '<span class="chg flat">-</span>';
  var cls = q.change_pct > 0.005 ? 'up' : (q.change_pct < -0.005 ? 'down' : 'flat');
  return '<span class="chg ' + cls + '">' + fmtSigned(q.change_pct, 2) + ' %</span>';
}
var MV_UP = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="5,15 12,8 19,15"/></svg>';
var MV_DN = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="5,9 12,16 19,9"/></svg>';

function rowHtml(s, showMove) {
  var q = quoteOf(s.symbol), nn = newCount(s.symbol);
  var right, sub;
  if (q) {
    right = '<div class="p">' + fmtPrice(q.price) + '</div>' + chgPill(q);
    sub = '<span>' + (q.currency || '') + ' ' + fmtSigned(q.change, Math.abs(q.price) < 10 ? 3 : 2) + '</span><span>Kurs ' + esc(ago(q.market_time)) + '</span>' + (q.stale ? '<span class="pill warn">Kurs veraltet</span>' : '') + (nn ? '<span class="new">' + nn + ' neu</span>' : '');
  } else {
    right = '<span class="pill warn">wartet</span>';
    sub = '<span>Daten werden beim nächsten Update geladen (siehe Liste)</span>';
  }
  var mv = showMove ? '<div class="mv"><button class="small" data-mv="up" data-s="' + esc(s.symbol) + '" aria-label="Nach oben">' + MV_UP + '</button><button class="small" data-mv="down" data-s="' + esc(s.symbol) + '" aria-label="Nach unten">' + MV_DN + '</button></div>' : '';
  return '<a class="row" href="#/s/' + encodeURIComponent(s.symbol) + '"><div class="l"><b>' + esc(s.symbol) + '</b><span>' + esc(s.name) + '</span></div>' + (q ? sparkSvg(q) : '<div></div>') + '<div class="r" style="display:flex;align-items:center;justify-content:flex-end"><div>' + right + '</div>' + mv + '</div><div class="sub">' + sub + '</div></a>';
}

function statusLine() {
  var qa = Q && Q.generated_at, na = N && N.generated_at;
  var old = qa && (Date.now() - Date.parse(qa) > 3 * 3600 * 1000);
  var h = '<p class="tiny">Kurse: Stand ' + esc(ago(qa)) + ' | Nachrichten: Stand ' + esc(ago(na)) + ' | Quelle Yahoo Finance, ggf. 15 Min verzögert | App ' + APP_VERSION + (fxNote() ? '<br>' + esc(fxNote()) : '') + '</p>';
  if (old) h += '<div class="banner">Die Daten sind älter als 3 Stunden. Die automatische Aktualisierung auf GitHub hat sich verspätet (kommt vor) oder ist ausgefallen. Es wird der letzte bekannte Stand gezeigt.</div>';
  for (var i = 0; i < dataErrors.length; i++) h += '<div class="banner err">' + esc(dataErrors[i]) + '</div>';
  if (Q && Q.errors && Q.errors.length) h += '<div class="banner">Beim letzten Update ohne Kurs: ' + esc(Q.errors.map(function (e) { return e.symbol; }).join(', ')) + '</div>';
  return h;
}

function viewHome() {
  var list = stockList(), h = podHtml() + '<a href="#/sendung" id="sendBtn" class="podBtn sendBtn">🎧 Sendung für mich (deine Aktien)</a>' + selHtml() + pendHtml();
  h += '<div class="bar"><select id="sortSel" aria-label="Sortierung">' +
    '<option value="eigene">Eigene Reihenfolge</option><option value="az">Name A-Z</option><option value="sektor">Nach Sektor</option><option value="tag">Tagesveränderung</option></select>' +
    '<button id="reloadBtn" class="small">Aktualisieren</button></div>';
  h += '<div class="srch"><input type="search" id="hq" placeholder="Aktie suchen…" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false"><button id="hqX" type="button" aria-label="Suche löschen" hidden>×</button></div>';
  h += statusLine();
  var mode = S.sort, i;
  if (!list.length) h += '<p class="muted">Die Liste ist leer. Unter "Liste" kannst du Aktien hinzufügen.</p>';
  if (mode === 'az') {
    list.sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; });
    for (i = 0; i < list.length; i++) h += rowHtml(list[i], false);
  } else if (mode === 'tag') {
    list.sort(function (a, b) {
      var qa = quoteOf(a.symbol), qb = quoteOf(b.symbol);
      var pa = qa && qa.change_pct != null ? qa.change_pct : -1e9, pb = qb && qb.change_pct != null ? qb.change_pct : -1e9;
      return pb - pa;
    });
    for (i = 0; i < list.length; i++) h += rowHtml(list[i], false);
  } else if (mode === 'sektor') {
    var groups = {}, order = SECTOR_ORDER.slice();
    for (i = 0; i < list.length; i++) { var sc = list[i].sector; if (order.indexOf(sc) < 0) order.push(sc); (groups[sc] = groups[sc] || []).push(list[i]); }
    for (var g = 0; g < order.length; g++) {
      var gl = groups[order[g]]; if (!gl) continue;
      gl.sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; });
      h += '<div class="sector">' + esc(order[g]) + '</div>';
      for (i = 0; i < gl.length; i++) h += rowHtml(gl[i], false);
    }
  } else {
    list = orderedList();
    for (i = 0; i < list.length; i++) h += rowHtml(list[i], true);
    h += '<p class="tiny">Mit den Pfeilen rechts änderst du die Reihenfolge.</p>';
  }
  $('view').innerHTML = h;
  $('sortSel').value = mode;
  $('sortSel').onchange = function () { S.sort = $('sortSel').value; saveState(); route(); };
  $('reloadBtn').onclick = function () { reload(true); };
  var hq = $('hq');
  try { hq.value = sessionStorage.getItem('ar_q') || ''; } catch (e) {}
  hq.oninput = function () { try { sessionStorage.setItem('ar_q', hq.value); } catch (e) {} homeFilter(); };
  $('hqX').onclick = function () { hq.value = ''; hq.oninput(); hq.focus(); };
  homeFilter();
  bindPod(); bindSel();
}
function homeFilter() {
  var hq = $('hq'); if (!hq) return;
  var q = hq.value.trim().toLowerCase(), rows = document.querySelectorAll('#view a.row'), n = 0, i;
  $('hqX').hidden = !q;
  for (i = 0; i < rows.length; i++) {
    var b = rows[i].querySelector('.l b'), sp = rows[i].querySelector('.l span');
    var t = ((b ? b.textContent : '') + ' ' + (sp ? sp.textContent : '')).toLowerCase();
    var ok = !q || t.indexOf(q) >= 0; rows[i].style.display = ok ? '' : 'none'; if (ok) n++;
  }
  var secs = document.querySelectorAll('#view .sector');
  for (i = 0; i < secs.length; i++) { var e = secs[i].nextElementSibling, any = false; while (e && e.classList.contains('row')) { if (e.style.display !== 'none') any = true; e = e.nextElementSibling; } secs[i].style.display = any ? '' : 'none'; }
  var m = $('hqNone');
  if (q && !n) { if (!m) { m = document.createElement('p'); m.id = 'hqNone'; m.className = 'muted'; hq.parentNode.parentNode.insertBefore(m, hq.parentNode.nextSibling); } m.textContent = 'Keine Aktie gefunden für «' + hq.value.trim() + '».'; }
  else if (m) m.parentNode.removeChild(m);
}

function offBadge(it) { return it.official ? '<span class="offb">Offiziell' + (it.official === 'sec' ? ' · SEC' : '') + '</span>' : ''; }
function origLine(it) { return it.title_de && it.title_de !== it.title ? '<div class="orig">' + esc(it.title) + '</div>' : ''; }
function newsHtml(it, showSyms) {
  var h = '<div class="news' + (it.official ? ' off' : '') + '"><div class="m">' + offBadge(it) + (isNew(it) ? '<span class="new">Neu</span>' : '') + '<span>' + esc(it.source) + '</span><span>' + esc(ago(it.published)) + '</span>' + (disputed(it) ? '<span class="dis">Die Quellen sind sich uneinig</span>' : '');
  if (showSyms && it.symbols) for (var s = 0; s < it.symbols.length && s < 3; s++) h += '<span class="sym">' + esc(it.symbols[s]) + '</span>';
  h += '</div><a class="t" href="' + esc(it.link) + '" target="_blank" rel="noopener noreferrer">' + esc(it.title_de || it.title) + '</a>' + origLine(it) + (srcDesc(it.source, it.official) ? '<div class="sdesc">' + esc(it.source) + ': ' + esc(srcDesc(it.source, it.official)) + '</div>' : '') + '<div class="m">';
  for (var t = 0; t < it._tags.length; t++) h += '<span class="tag">' + esc(it._tags[t]) + '</span>';
  return h + '</div></div>';
}

function viewDetail(sym) {
  var l = stockList(), s = null, i;
  for (i = 0; i < l.length; i++) if (l[i].symbol === sym) s = l[i];
  if (!s) { var defs = (DEF && DEF.stocks) || []; for (i = 0; i < defs.length; i++) if (defs[i].symbol === sym) s = { symbol: sym, name: defs[i].name }; }
  if (!s) { $('view').innerHTML = '<a class="back" href="#/">Zurück</a><p class="muted">Aktie nicht gefunden.</p>'; return; }
  var q = quoteOf(sym), h = '<a class="back" href="' + backHash() + '">Zurück zur Liste</a><h2 style="margin-top:4px">' + esc(s.name) + '</h2><div class="muted">' + esc(sym) + (q && q.exchange ? ' - ' + esc(q.exchange) : '') + '</div>';
  if (q) {
    h += '<div class="big">' + fmtPrice(q.price) + ' <span style="font-size:18px" class="muted">' + esc(q.currency || '') + '</span></div>';
    h += '<div style="margin:6px 0">' + chgPill(q) + ' <span class="muted">' + fmtSigned(q.change, Math.abs(q.price) < 10 ? 3 : 2) + '</span></div>';
    if (fxNote()) h += '<div class="tiny">' + esc(fxNote()) + (q.orig_currency ? ' (gehandelt in ' + esc(q.orig_currency) + ')' : '') + '</div>';
    h += aiHtml(sym, s);
    h += askHtml(s);
    h += '<div class="card" style="padding:8px"><svg viewBox="0 0 100 32" preserveAspectRatio="none" style="width:100%;height:110px;display:block">' + sparkSvg(q).replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '') + '</svg><div class="tiny" style="padding:4px 6px">' + (q.spark_day && q.spark_day.length >= 8 ? 'Verlauf des letzten Handelstags (gestrichelt: Vortagesschluss)' : 'Verlauf der letzten 5 Handelstage') + '</div></div>';
    h += '<div class="kv"><div><span>Vortagesschluss</span>' + fmtPrice(q.prev_close) + '</div><div><span>Letzter Kurs</span>' + esc(fmtDT(q.market_time)) + '</div><div><span>52 Wochen Hoch</span>' + fmtPrice(q.high52) + '</div><div><span>52 Wochen Tief</span>' + fmtPrice(q.low52) + '</div><div><span>Daten geholt</span>' + esc(ago(q.fetched_at)) + '</div><div><span>Sektor</span>' + esc(s.sector || '-') + '</div></div>';
    if (q.stale) h += '<div class="banner">Kurs konnte beim letzten Update nicht geholt werden: ' + esc(q.error || '') + '</div>';
  } else h += aiHtml(sym, s) + '<div class="banner">Für diese Aktie gibt es noch keine Kurse und Nachrichten. Tippe auf den Knopf, dann auf GitHub unten auf "Create" bzw. "Submit new issue". Nach etwa 2 bis 5 Minuten sind die Daten da (dann oben "Aktualisieren"). Du kannst auch einfach Mika schreiben.<br><a class="pill" target="_blank" rel="noopener noreferrer" style="display:inline-block;margin-top:10px;padding:10px 16px;color:var(--text)" href="' + reqLink([{ symbol: s.symbol, name: s.name, sector: s.sector }]) + '">Daten für ' + esc(s.symbol) + ' anfordern</a></div>';
  h += insightsHtml(sym, q);
  h += '<p style="margin:10px 0"><button id="dReload">Aktualisieren</button> <a class="pill" href="https://finance.yahoo.com/quote/' + encodeURIComponent(sym) + '" target="_blank" rel="noopener noreferrer">Auf Yahoo Finance öffnen</a></p>';
  var items = (N.items || []).filter(function (x) { return x.symbols && x.symbols.indexOf(sym) >= 0; });
  var wk = Date.now() - 7 * DAY;   // offizielle Meldungen der letzten 7 Tage zuerst, sonst neueste zuerst
  items = items.filter(function (x) { return x.official && x._t >= wk; }).concat(items.filter(function (x) { return !(x.official && x._t >= wk); }));
  var nn = items.filter(isNew).length;
  h += '<h2>Meldungen (' + items.length + (nn ? ', ' + nn + ' neu' : '') + ')</h2><p class="tiny">Offizielle Mitteilungen der letzten 7 Tage oben, sonst neueste zuerst. Zuordnung per Suchbegriff (Firmenname), nicht jede Meldung betrifft die Aktie direkt.</p>';
  if (!items.length) h += '<p class="muted">Keine Meldungen gefunden.</p>';
  var shown = 0; for (i = 0; i < items.length; i++) { if (items[i].official || shown < 60) { h += newsHtml(items[i], false); if (!items[i].official) shown++; } }
  h += '<a class="back backBottom" href="' + backHash() + '">← Zurück zur Liste</a>';
  h += '<div style="height:70px"></div><a class="backFloat" href="' + backHash() + '">← Zurück zur Liste</a>';
  $('view').innerHTML = h;
  if ($('dReload')) $('dReload').onclick = function () { reload(true); };
  bindPlayer(sym);
  bindAsk(s);
  window.scrollTo(0, 0);
}
/* ---------- KI-Zusammenfassung (journalistisch) + Vorlesen ---------- */
var SRC_JS = { 'reuters': 'internationale Nachrichtenagentur', 'bloomberg': 'US-Finanznachrichtendienst', "barron's": 'US-Finanzmagazin', 'yahoo': 'Finanzportal, bündelt Meldungen verschiedener Anbieter', 'cnbc': 'US-Wirtschaftssender', 'finanzen.net': 'deutsches Finanzportal', 'finanzen.ch': 'Schweizer Finanzportal' };
function srcMap() { return (AI && AI.sources) || SRC_JS; }
function srcDesc(src, official) {
  if (official === 'sec') return 'Pflichtmeldung bei der US-Börsenaufsicht SEC';
  if (official) return 'Mitteilung der Firma selbst';
  var m = srcMap(), s = String(src || '').toLowerCase(), ks = Object.keys(m).sort(function (a, b) { return b.length - a.length; });
  for (var i = 0; i < ks.length; i++) if (s.indexOf(ks[i]) >= 0) return m[ks[i]];
  return '';
}
function aiOf(sym) { return AI && AI.stocks ? AI.stocks[sym] : null; }
var disTitles = null;
function disputed(it) {
  if (!disTitles) { disTitles = {}; var st = (AI && AI.stocks) || {};
    for (var k in st) { var w = st[k].widersprueche || []; for (var i = 0; i < w.length; i++) for (var j = 0; j < w[i].seiten.length; j++) if (w[i].seiten[j].titel) disTitles[w[i].seiten[j].titel] = 1; } }
  return !!disTitles[it.title];
}
function srcSpan(e) {
  if (!e.quelle) return '';
  var d = e.desc || srcDesc(e.quelle);
  return ' <span class="src">' + esc(e.quelle) + (d && d.toLowerCase().indexOf(e.quelle.toLowerCase()) < 0 ? ', ' + esc(d) : (d ? '' : '')) + '</span>';
}
function stmtList(arr, cls) {
  var h = '<ul class="sumb ' + (cls || '') + '">';
  for (var i = 0; i < arr.length; i++) h += '<li>' + (arr[i].rechtlich ? '<span class="law">Rechtliches</span> ' : '') + esc(arr[i].text) + srcSpan(arr[i]) + '</li>';
  return h + '</ul>';
}
function fallbackSpeech(sym, s) {
  var x = I && I.stocks ? I.stocks[sym] : null, t = (s && s.name ? s.name + '. ' : '');
  if (x && x.summary) {
    t += x.summary.text.join(' ').replace(/×/g, ' mal').replace(/Ø/g, 'durchschnittliches').replace(/%/g, 'Prozent').replace(/Std\./g, 'Stunden') + ' ';
    var b = x.summary.bullets || [];
    for (var i = 0; i < b.length && i < 4; i++) { var d = srcDesc(b[i].source, b[i].official); t += (b[i].official ? 'Mitteilung der Firma: ' : 'Laut ' + b[i].source + (d ? ', ' + d : '') + ': ') + (b[i].title_de || b[i].title).replace(/[.!?]*$/, '.') + ' '; }
  } else t += 'Noch keine Zusammenfassung vorhanden. ';
  return t + 'Keine Anlageberatung.';
}
function speechFor(sym, s) {
  var a = (SNAP_AI && SNAP_AI.stocks && SNAP_AI.stocks[sym]) || aiOf(sym);   // Audio-Text: fester Stand dieser Sitzung
  if (a && a.vorlesetext) return { text: a.vorlesetext, id: a.id || a.generated_at, ai: true };
  var t = fallbackSpeech(sym, s); return { text: t, id: 'x' + hashStr(t), ai: false };
}
function hashStr(t) { var h = 0; for (var i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }
function aiHtml(sym, s) {
  var a = aiOf(sym), h = '<div class="card ai"><h3 style="margin-top:0">Zusammenfassung der Quellen</h3>';
  h += '<div class="player" id="pl"><button id="plPlay" class="primary">▶ Vorlesen</button><button id="plPause" hidden>❚❚ Pause</button><button id="plStop" hidden>■ Stop</button><span id="plNew" class="new" hidden>Neu</span><span id="plInfo" class="tiny"></span>' + rateHtml() + '<button type="button" class="txtBtn" data-txt="' + esc(sym) + '">📄 Als Text / PDF</button></div>';
  h += '<a class="backTop" href="' + backHash() + '">← Zurück zur Aktie in der Liste</a>';
  h += '<button type="button" id="askJump" style="display:block;width:100%;margin:8px 0 4px">🤖 KI fragen</button>';
  if (!a) {
    h += '<p class="tiny">Die KI-Zusammenfassung ist für diese Aktie noch nicht erstellt. Vorgelesen wird die einfache Zusammenfassung aus den Schlagzeilen.</p>' + insiderHtml(sym, null) + '</div>';
    return h;
  }
  h += '<div class="risk"><h3>Risiken und Negatives</h3>' + (a.risiken && a.risiken.length ? stmtList(a.risiken) : '<p class="sumt">In den vorliegenden Meldungen nichts gefunden.</p>') + '</div>';
  h += '<h3>Kurzüberblick</h3>' + stmtList(a.kurzueberblick || []);
  if (a.widersprueche && a.widersprueche.length) {
    h += '<h3>Widersprüche zwischen Quellen</h3>';
    for (var i = 0; i < a.widersprueche.length; i++) { var w = a.widersprueche[i];
      h += '<div class="wid"><span class="dis">Die Quellen sind sich uneinig</span> <b>' + esc(w.thema) + '</b>' + stmtList(w.seiten.map(function (x) { return { text: x.text, quelle: x.quelle, desc: x.desc }; })) + '</div>'; }
  } else h += '<h3>Widersprüche zwischen Quellen</h3><p class="sumt">Keine Widersprüche in den vorliegenden Meldungen.</p>';
  if (a.analysten && a.analysten.length && !(a.bewertungen && a.bewertungen.length)) h += '<h3>Analysten</h3>' + stmtList(a.analysten);
  if (a.bewertungen && a.bewertungen.length) {
    h += '<h3>Analysten-Bewertungen</h3>';
    for (var bi = 0; bi < a.bewertungen.length; bi++) { var b = a.bewertungen[bi];
      h += '<div class="bew"><div><b>' + esc(b.firma || 'Analyst') + '</b>' + (b.datum ? ' <span class="tiny">' + esc(String(b.datum).replace(/^(\d{4})-(\d\d)-(\d\d)$/, '$3.$2.$1')) + '</span>' : '') + '</div>' +
        '<div>' + (b.rating ? '<span class="rat">' + esc(b.rating) + '</span>' : '') + (b.kursziel ? ' Kursziel <b>' + esc(b.kursziel) + '</b>' : '') + '</div>' +
        (b.warum ? '<div class="sumt">' + esc(b.warum) + '</div>' : '') + '<div>' + srcSpan(b) + '</div></div>'; }
  }
  var fa = a.firma_aktuell || {};
  if ((fa.aufwertend && fa.aufwertend.length) || (fa.abwertend && fa.abwertend.length)) {
    h += '<h3>Was die Firma gerade macht</h3>';
    if (fa.aufwertend && fa.aufwertend.length) h += '<div class="auf"><b>▲ Wertet auf</b>' + stmtList(fa.aufwertend) + '</div>';
    if (fa.abwertend && fa.abwertend.length) h += '<div class="ab"><b>▼ Wertet ab</b>' + stmtList(fa.abwertend) + '</div>';
  }
  if (a.kennzahlen && a.kennzahlen.length) {
    h += '<h3>Kennzahlen kurz erklärt</h3>';
    for (var ki = 0; ki < a.kennzahlen.length; ki++) { var k = a.kennzahlen[ki];
      h += '<div class="kz' + (k.wichtig ? ' wichtig' : '') + '"><div>' + (k.wichtig ? '🚨 ' : '') + '<b>' + esc(k.name) + '</b>' + (k.wert ? ': ' + esc(k.wert) : '') + '</div>' +
        (k.grund ? '<div class="sumt">' + esc(k.grund) + '</div>' : '') + (k.erklaerung ? '<div class="tiny">Erklärt: ' + esc(k.erklaerung) + '</div>' : '') + '<div>' + srcSpan(k) + '</div></div>'; }
  }
  h += insiderHtml(sym, a) + chefsHtml(a);
  h += '<p class="tiny">Von einer KI (Google Gemini) neutral aus ' + (a.n_meldungen || 'den') + ' Schlagzeilen und den Analystendaten zusammengefasst, Stand ' + esc(ago(a.generated_at)) + '. Nur Schlagzeilen ausgewertet, Fehler möglich. Keine Anlageberatung.</p></div>';
  return h;
}
/* Player: Satzweise (iOS pausiert/fortsetzt speechSynthesis unzuverlässig). Position pro Aktie in localStorage. */
var P = { sym: null, sents: [], idx: 0, playing: false, id: null, tok: 0 };
var AUD = null, AEL = null;   // Gemini-Stimme: data/audio/index.json + ein <audio>-Element
function audioFor(sym, sp) {
  var e = AUD && AUD.stocks && AUD.stocks[sym];
  return (sp.ai && e && e.file && e.id && e.id === sp.id) ? e : null;   // nur wenn zur aktuellen Zusammenfassung passend
}
function audSrc(e) { var b = (AUD && AUD.base) || (POD.doc && POD.doc.audio_base) || 'data/audio/'; return b + encodeURIComponent(e.file) + '?v=' + e.hash; }
function engName(e) { return e && e.engine === 'edge' ? 'MP3-Stimme' : 'Gemini-Stimme'; }
function aEl() { if (!AEL) { AEL = new Audio(); AEL.crossOrigin = 'anonymous'; AEL.preload = 'none'; } return AEL; }
function fmtT(s) { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + ('0' + s % 60).slice(-2); }
function splitSents(t) { return (t.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g) || [t]).map(function (x) { return x.trim(); }).filter(function (x) { return x.length > 1; }); }
function posGet(sym) { try { return JSON.parse(lsGet('ar.tts.' + sym) || 'null'); } catch (e) { return null; } }
function posSet(sym, o) { lsSet('ar.tts.' + sym, JSON.stringify(o)); }
function pickVoice() {
  var ss = window.speechSynthesis; if (!ss) return null;
  var v = ss.getVoices().filter(function (x) { return /^de/i.test(x.lang); });
  var good = function (x) { return /premium|enhanced|erweitert|neural|natural/i.test(x.name + ' ' + (x.voiceURI || '')); };
  var hq = v.filter(good); if (hq.length) v = hq.concat(v.filter(function (x) { return !good(x); }));
  var fem = ['anna', 'petra', 'helena', 'marlene', 'vicki', 'katja', 'seraphina', 'leni', 'sandy', 'shelley', 'flo', 'google deutsch'];
  for (var f = 0; f < fem.length; f++) for (var i = 0; i < v.length; i++) if (v[i].name.toLowerCase().indexOf(fem[f]) >= 0 && /ch/i.test(v[i].lang)) return v[i];
  for (f = 0; f < fem.length; f++) for (i = 0; i < v.length; i++) if (v[i].name.toLowerCase().indexOf(fem[f]) >= 0) return v[i];
  return v[0] || null;
}
function plUI() {
  if (!$('pl')) return;
  var st = posGet(P.sym) || {}, resumable = !P.playing && P.idx > 0 && P.idx < P.sents.length;
  if (P.audio) resumable = !P.playing && P.t > 0;
  $('plPlay').textContent = P.playing ? '▶ Läuft' : (resumable ? '▶ Weiter' : '▶ Vorlesen');
  $('plPlay').disabled = P.playing;
  $('plPause').hidden = !P.playing; $('plStop').hidden = !(P.playing || resumable); $('plStop').textContent = P.playing ? '■ Stop' : '↺ Von vorn';
  $('plNew').hidden = !!st.heard;
  if (P.audio) { $('plInfo').textContent = engName(P.audio) + (P.playing || resumable ? ' · ' + fmtT(P.t) + (P.audio.dur ? ' / ' + fmtT(P.audio.dur) : '') : ''); return; }
  $('plInfo').textContent = 'Noch kein Audio für diese Zusammenfassung, es kommt mit dem nächsten Update.'; $('plPlay').disabled = true;
}
function plSave() { var st = posGet(P.sym) || {}; posSet(P.sym, { id: P.id, idx: P.idx, t: P.t || 0, heard: !!st.heard }); }
function plAudioPlay() {
  var a = aEl(), src = audSrc(P.audio), tok = ++P.tok, last = 0;
  if (a.dataset.src !== src) { a.src = src; a.dataset.src = src; }
  var seek = function () { try { if (Math.abs(a.currentTime - P.t) > 1) a.currentTime = P.t; } catch (e) {} };
  a.onloadedmetadata = seek;
  a.ontimeupdate = function () { if (tok !== P.tok) return; P.t = a.currentTime; if (P.t - last > 2 || P.t < last) { last = P.t; plSave(); plUI(); } };
  a.onended = function () { if (tok !== P.tok) return; P.playing = false; P.t = 0; posSet(P.sym, { id: P.id, idx: 0, t: 0, heard: true }); plUI(); };
  a.onerror = function () { if (tok !== P.tok) return; P.audio = null; P.playing = false; plUI(); };   // Datei fehlt: noch kein Audio
  seek();
  applyRate(a); var pr = a.play(); if (pr && pr.catch) pr.catch(function () { if (tok !== P.tok) return; P.playing = false; plUI(); });
  plUI();
}
function plSpeak() {
  var ss = window.speechSynthesis; if (!ss) return;
  if (P.idx >= P.sents.length) { P.playing = false; P.idx = 0; posSet(P.sym, { id: P.id, idx: 0, heard: true }); plUI(); return; }
  var tok = ++P.tok, u = new SpeechSynthesisUtterance(P.sents[P.idx]), v = pickVoice();
  u.lang = v ? v.lang : 'de-DE'; if (v) u.voice = v; u.rate = speechRate();
  u.onend = function () { if (tok !== P.tok || !P.playing) return; P.idx++; plSave(); plSpeak(); };
  u.onerror = function () { if (tok !== P.tok) return; P.playing = false; plUI(); };
  ss.speak(u); plUI();
}
function plStopSpeech() { P.tok++; try { if (AEL) AEL.pause(); } catch (e) {} try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (e) {} }
function bindPlayer(sym) {
  if (!$('pl')) return;
  var s = null, l = stockList(); for (var i = 0; i < l.length; i++) if (l[i].symbol === sym) s = l[i];
  var sp = speechFor(sym, s);
  if (P.playing && P.sym === sym && P.id === sp.id) { plUI(); }
  else {
    if (P.playing) plStopSpeech();
    P = { sym: sym, sents: splitSents(sp.text), idx: 0, t: 0, playing: false, id: sp.id, tok: P.tok, audio: audioFor(sym, sp) };
    var st = posGet(sym);
    if (st && st.id === sp.id) { P.idx = Math.min(st.idx || 0, P.sents.length); P.t = +st.t || 0; }
    else posSet(sym, { id: sp.id, idx: 0, heard: false });   // neuere Zusammenfassung: alte Position verwerfen
  }
  $('plPlay').onclick = plResume;
  function plResume() {
    if (typeof POD !== 'undefined' && POD.playing) podPause();
    plStopSpeech(); P.playing = true; plMeta();
    if (P.audio) return plAudioPlay();
    P.playing = false; plUI();   // v35: keine Gerätestimme (stoppt bei Sperre)
  }
  function plPauseNow() { if (P.audio && AEL) { try { P.t = AEL.currentTime; } catch (e) {} } P.playing = false; plStopSpeech(); plSave(); plUI(); plMeta(); }
  function plMeta() {
    if (!('mediaSession' in navigator) || (typeof POD !== 'undefined' && POD.playing)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title: (s ? s.name : sym), artist: 'Aktien-Radar · Vorlesen' });
      navigator.mediaSession.playbackState = P.playing ? 'playing' : 'paused';
      navigator.mediaSession.setActionHandler('play', function () { if (!P.playing) plResume(); });
      navigator.mediaSession.setActionHandler('pause', plPauseNow);
      try { navigator.mediaSession.setActionHandler('stop', plPauseNow); } catch (e) {}
      navigator.mediaSession.setActionHandler('previoustrack', null); navigator.mediaSession.setActionHandler('nexttrack', null);
    } catch (e) {}
  }
  $('plPause').onclick = plPauseNow;
  $('plStop').onclick = function () {
    if (P.playing) return plPauseNow();   // Stop = sofort anhalten, Stelle bleibt
    P.idx = 0; P.t = 0; if (AEL) try { AEL.currentTime = 0; } catch (e) {} plSave(); plUI();   // im Pausenzustand: von vorn
  };
  plMeta();
  plUI();
}
window.addEventListener('hashchange', function () { if (P.playing && location.hash.indexOf(encodeURIComponent(P.sym)) < 0 && location.hash.indexOf(P.sym) < 0) { P.playing = false; plStopSpeech(); plSave(); } });
document.addEventListener('visibilitychange', function () { if (document.hidden && P.playing && !P.audio) { P.playing = false; plStopSpeech(); plSave(); plUI(); } });

function insightsHtml(sym, q) {
  var x = I && I.stocks ? I.stocks[sym] : null, h = '', i;
  var cur = (q && q.currency) || '';
  h += '<div class="card ins"><h3 style="margin-top:0">Kurz-Zusammenfassung</h3>';
  if (!x) h += '<p class="muted">keine Daten</p>';
  else {
    for (i = 0; i < x.summary.text.length; i++) h += '<p class="sumt">' + esc(x.summary.text[i]) + '</p>';
    if (x.summary.bullets.length) {
      h += '<ul class="sumb">';
      for (i = 0; i < x.summary.bullets.length; i++) { var b = x.summary.bullets[i]; h += '<li>' + offBadge(b) + ' <a href="' + esc(b.link) + '" target="_blank" rel="noopener noreferrer">' + esc(b.title_de || b.title) + '</a>' + origLine(b) + ' <span class="tiny">' + esc(b.source) + ', ' + esc(ago(b.published)) + '</span></li>'; }
      h += '</ul>';
    }
    h += '<p class="tiny">Automatisch aus den Schlagzeilen ausgewählt (offizielle und seriöse Quellen bevorzugt), automatisch ins Deutsche übersetzt.</p>';
  }
  h += '</div><div class="card ins"><h3 style="margin-top:0">Analysten</h3>';
  var a = x && x.analyst ? x.analyst : {};
  if (a.consensus) {
    var c = a.consensus, t = c.kaufen + c.halten + c.verkaufen;
    h += '<div class="cons"><span class="cb" style="flex:' + c.kaufen + '"></span><span class="ch" style="flex:' + c.halten + '"></span><span class="cs" style="flex:' + c.verkaufen + '"></span></div>';
    h += '<div class="kv"><div><span>Kaufen</span>' + c.kaufen + '</div><div><span>Halten</span>' + c.halten + '</div><div><span>Verkaufen</span>' + c.verkaufen + '</div><div><span>Analysten total</span>' + t + '</div></div>';
  } else h += '<p class="muted">Empfehlungen: keine Daten</p>';
  if (a.target) {
    var g = a.target;
    h += '<div class="kv"><div><span>Ø Kursziel</span>' + fmtPrice(g.mean) + ' ' + esc(cur) + '</div><div><span>Potenzial</span>' + (g.upside_pct == null ? 'keine Daten' : '<b class="' + (g.upside_pct >= 0 ? 'up' : 'down') + '">' + fmtSigned(g.upside_pct, 1) + ' %</b>') + '</div><div><span>Höchstes Ziel</span>' + (g.high ? fmtPrice(g.high) : 'keine Daten') + '</div><div><span>Tiefstes Ziel</span>' + (g.low ? fmtPrice(g.low) : 'keine Daten') + '</div></div>';
  } else h += '<p class="muted">Kursziele: keine Daten</p>';
  h += '<div class="kv"><div><span>Nächste Quartalszahlen</span>' + (a.next_earnings ? esc(fmtD(a.next_earnings)) : 'keine Daten') + '</div></div>';
  if (a.changes && a.changes.length) {
    h += '<h3>Hoch-/Herabstufungen (letzte 4 Monate)</h3><ul class="sumb">';
    for (i = 0; i < a.changes.length; i++) { var ch = a.changes[i];
      h += '<li><b>' + esc(ch.firm) + '</b>: ' + esc(ch.action) + (ch.to ? ' (' + (ch.from && ch.from !== ch.to ? esc(ch.from) + ' → ' : '') + esc(ch.to) + ')' : '') + (ch.pt ? ', ' + esc(ch.pt_action || 'Kursziel') + ' ' + (ch.pt_prior ? fmtPrice(ch.pt_prior) + ' → ' : '') + fmtPrice(ch.pt) : '') + ' <span class="tiny">' + esc(fmtD(ch.date)) + '</span></li>'; }
    h += '</ul>';
  }
  if (x && x.analyst_news && x.analyst_news.length) {
    h += '<h3>Analysten in den News</h3><ul class="sumb">';
    for (i = 0; i < x.analyst_news.length; i++) { var n = x.analyst_news[i]; h += '<li><a href="' + esc(n.link) + '" target="_blank" rel="noopener noreferrer">' + esc(n.title_de || n.title) + '</a>' + origLine(n) + ' <span class="tiny">' + esc(n.source) + ', ' + esc(ago(n.published)) + '</span></li>'; }
    h += '</ul>';
  }
  h += '<p class="tiny">Quelle: Yahoo Finance (Konsens der Banken/Analysten)' + (x && x.analyst_at ? ', Stand ' + esc(ago(x.analyst_at)) : '') + '. Keine Anlageberatung.</p></div>';
  return h;
}

var nf = { sym: '', tag: '', q: '', only: false, limit: 60 };
function viewNews() {
  var list = stockList(), h = '<h2 style="margin-top:6px">Alle Nachrichten</h2><div id="newsPod"></div>';
  h += '<div class="bar"><select id="fSym"><option value="">Alle Aktien</option>';
  var sorted = list.slice().sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; });
  for (var i = 0; i < sorted.length; i++) h += '<option value="' + esc(sorted[i].symbol) + '">' + esc(sorted[i].name) + ' (' + esc(sorted[i].symbol) + ')</option>';
  h += '</select></div><div class="bar"><select id="fTag"><option value="">Alle Themen</option>';
  for (i = 0; i < TAGS.length; i++) h += '<option value="' + esc(TAGS[i].n) + '">' + esc(TAGS[i].n) + '</option>';
  h += '</select></div><div class="bar"><input type="search" id="fQ" placeholder="Suchen in Titeln" autocomplete="off"></div>';
  h += '<div class="bar"><label class="chk"><input type="checkbox" id="fNew"> Nur neue seit dem letzten Besuch</label><span style="flex:1"></span><button class="small" id="readBtn">Alle als gelesen</button></div>';
  h += '<p class="tiny" id="nCount"></p><div id="nList"></div>';
  $('view').innerHTML = h;
  $('fSym').value = nf.sym; $('fTag').value = nf.tag; $('fQ').value = nf.q; $('fNew').checked = nf.only;
  function upd() { nf.sym = $('fSym').value; nf.tag = $('fTag').value; nf.q = $('fQ').value; nf.only = $('fNew').checked; nf.limit = 60; fillNews(list); }
  $('fSym').onchange = upd; $('fTag').onchange = upd; $('fNew').onchange = upd; $('fQ').oninput = upd;
  $('readBtn').onclick = function () { baseline = Date.now(); lsSet('ar.base', String(baseline)); fillNews(list); };
  fillNews(list);
}
function fillNews(list) {
  var have = {}, i; for (i = 0; i < list.length; i++) have[list[i].symbol] = 1;
  var q = nf.q.toLowerCase().replace(/^\s+|\s+$/g, '');
  var res = (N.items || []).filter(function (x) {
    if (!x.symbols || !x.symbols.length) return false;
    var inList = false; for (var k = 0; k < x.symbols.length; k++) if (have[x.symbols[k]]) inList = true;
    if (!inList) return false;
    if (nf.sym && x.symbols.indexOf(nf.sym) < 0) return false;
    if (nf.tag && x._tags.indexOf(nf.tag) < 0) return false;
    if (nf.only && !isNew(x)) return false;
    if (q && (x.title + ' ' + (x.title_de || '') + ' ' + x.source).toLowerCase().indexOf(q) < 0) return false;
    return true;
  });
  var h = '';
  for (i = 0; i < res.length && i < nf.limit; i++) h += newsHtml(res[i], true);
  if (res.length > nf.limit) h += '<p style="text-align:center"><button id="moreBtn">Mehr anzeigen</button></p>';
  if (!res.length) h = '<p class="muted">Keine Meldungen für diese Auswahl.</p>';
  $('nCount').textContent = res.length + ' Meldungen, neueste zuerst. Nachrichten: Stand ' + ago(N.generated_at) + '.';
  $('nList').innerHTML = h;
  if ($('moreBtn')) $('moreBtn').onclick = function () { nf.limit += 60; fillNews(list); };
  NEWSRES = res; var nd = $('nList').querySelectorAll('.news'); for (i = 0; i < nd.length && i < res.length; i++) { nd[i].setAttribute('data-esym', res[i].id || ''); if (ESEL && ENT_CTX === 'news') { nd[i].classList.add('selMode'); if (ESELNOW.indexOf(res[i].id) >= 0) nd[i].classList.add('selOn'); } }
  newsPod();
}

var mf = { topic: '', q: '', limit: 60 };
function viewMarkt() {
  var topics = (DEF && DEF.market_topics) || [], h = '<h2 style="margin-top:6px">Marktweit</h2><p class="tiny">Themen, die viele Aktien betreffen können: Zölle, Zinsen, Notenbanken, KI-Chips, Exportkontrollen.</p>';
  h += '<div class="bar"><select id="mTopic"><option value="">Alle Themen</option>';
  for (var i = 0; i < topics.length; i++) h += '<option value="' + esc(topics[i].topic) + '">' + esc(topics[i].label) + '</option>';
  h += '</select></div><div class="bar"><input type="search" id="mQ" placeholder="Suchen in Titeln" autocomplete="off"></div><p class="tiny" id="mCount"></p><div id="newsPod"></div><div id="mList"></div>';
  $('view').innerHTML = h;
  $('mTopic').value = mf.topic; $('mQ').value = mf.q;
  function fill() {
    var q = mf.q.toLowerCase();
    var res = (N.items || []).filter(function (x) { return x.topic && (!mf.topic || x.topic === mf.topic) && (!q || (x.title + ' ' + (x.title_de || '') + ' ' + x.source).toLowerCase().indexOf(q) >= 0); });
    var out = '';
    for (var k = 0; k < res.length && k < mf.limit; k++) out += newsHtml(res[k], false);
    if (res.length > mf.limit) out += '<p style="text-align:center"><button id="mMore">Mehr anzeigen</button></p>';
    if (!res.length) out = '<p class="muted">Keine Meldungen.</p>';
    $('mCount').textContent = res.length + ' Meldungen, neueste zuerst.';
    $('mList').innerHTML = out;
    if ($('mMore')) $('mMore').onclick = function () { mf.limit += 60; fill(); };
    NEWSRES = res; var nd = $('mList').querySelectorAll('.news');
    for (var j = 0; j < nd.length && j < res.length; j++) { nd[j].setAttribute('data-esym', res[j].id || ''); if (ESEL && ENT_CTX === 'markt') { nd[j].classList.add('selMode'); if (ESELNOW.indexOf(res[j].id) >= 0) nd[j].classList.add('selOn'); } }
    marktPod();
  }
  $('mTopic').onchange = function () { mf.topic = $('mTopic').value; mf.limit = 60; fill(); };
  $('mQ').oninput = function () { mf.q = $('mQ').value; mf.limit = 60; fill(); };
  fill();
}

/* ---------- Liste verwalten ---------- */
var addMsg = '';
function loadCatalog() {
  if (CAT) return Promise.resolve(CAT);
  return getJSON('data/catalog.json').then(function (d) { CAT = d.items || []; return CAT; }, function () { CAT = []; return CAT; });
}
function searchStocks(term) {
  var t = term.toLowerCase().replace(/^\s+|\s+$/g, ''), out = [], seen = {};
  if (t.length < 1) return out;
  var pool = [], i, defs = (DEF && DEF.stocks) || [];
  for (i = 0; i < defs.length; i++) pool.push({ s: defs[i].symbol, n: defs[i].name, sec: defs[i].sector });
  pool = pool.concat(CAT || []);
  var scored = [];
  for (i = 0; i < pool.length; i++) {
    var p = pool[i]; if (seen[p.s]) continue;
    var sl = p.s.toLowerCase(), nl = (p.n || '').toLowerCase(), sc = -1;
    if (sl === t) sc = 0; else if (sl.indexOf(t) === 0) sc = 1; else if (nl.indexOf(t) === 0) sc = 2; else if (nl.indexOf(t) >= 0) sc = 3; else if (sl.indexOf(t) >= 0) sc = 4;
    if (sc >= 0) { seen[p.s] = 1; scored.push({ sc: sc, p: p }); }
  }
  scored.sort(function (a, b) { return a.sc - b.sc || (a.p.n < b.p.n ? -1 : 1); });
  for (i = 0; i < scored.length && i < 8; i++) out.push(scored[i].p);
  return out;
}
function inList(sym) { var l = stockList(); for (var i = 0; i < l.length; i++) if (l[i].symbol.toUpperCase() === sym.toUpperCase()) return true; return false; }
function addStock(sym, name, sector) {
  sym = String(sym).replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z0-9^.=\-]{1,16}$/.test(sym)) { addMsg = 'Ungültiges Kürzel.'; return; }
  var hi = S.hidden.indexOf(sym);
  if (hi >= 0) { S.hidden.splice(hi, 1); addMsg = sym + ' ist wieder in der Liste.'; }
  else if (inList(sym)) { addMsg = sym + ' ist schon in der Liste.'; return; }
  else {
    var isDef = false, defs = (DEF && DEF.stocks) || [];
    for (var i = 0; i < defs.length; i++) if (defs[i].symbol === sym) isDef = true;
    if (!isDef) S.custom.push({ symbol: sym, name: name || sym, sector: sector || 'Sonstige' });
    addMsg = sym + ' hinzugefügt.' + (quoteOf(sym) || isDef ? '' : ' Daten werden beim nächsten Update geladen (siehe unten, "Daten anfordern").');
  }
  S.order = S.order.filter(function (x) { return x !== sym; }); S.order.push(sym);
  saveState();
}
function reqLink(add) { return 'https://github.com/' + REPO + '/issues/new?title=' + encodeURIComponent('Watchlist: ' + add.map(function (a) { return a.symbol; }).join(', ')) + '&body=' + encodeURIComponent('Bitte nicht ändern, wird automatisch verarbeitet:\n\n' + JSON.stringify({ add: add, remove: [] })); }
function pendingList() { return stockList().filter(function (s) { return !quoteOf(s.symbol); }); }
function exportPayload() {
  var add = pendingList().map(function (s) { return { symbol: s.symbol, name: s.name, sector: s.sector }; });
  var defs = (DEF && DEF.stocks) || [], rem = [];
  for (var i = 0; i < S.hidden.length; i++) rem.push(S.hidden[i]);
  return { add: add, remove: rem };
}
function sectorOptions(sel) {
  var o = '', secs = SECTOR_ORDER;
  for (var i = 0; i < secs.length; i++) o += '<option' + (secs[i] === sel ? ' selected' : '') + '>' + esc(secs[i]) + '</option>';
  return o;
}
function viewList() {
  var h = ghAddHtml() + '<h2 style="margin-top:6px">Nur auf diesem Gerät hinzufügen</h2><p class="tiny">Suche nach Name oder Kürzel (Auswahl aus ca. 500 US-Aktien plus deine Liste). Andere Börsen: Kürzel direkt eingeben, z. B. NESN.SW.</p>';
  h += '<input type="search" id="aq" placeholder="z. B. Nvidia oder NVDA" autocomplete="off" autocapitalize="none"><div id="ares"></div>';
  if (addMsg) h += '<div class="banner" style="border-color:#2e6b44;background:#13261a;color:#9be3b3">' + esc(addMsg) + '</div>';
  var list = orderedList();
  h += '<h2>Meine Liste (' + list.length + ')</h2>';
  for (var i = 0; i < list.length; i++) {
    var s = list[i];
    h += '<div class="res" style="align-items:flex-start"><div style="min-width:0"><b>' + esc(s.symbol) + '</b><span>' + esc(s.name) + (quoteOf(s.symbol) ? '' : ' - noch ohne Daten') + '</span>' +
      '<select data-sec="' + esc(s.symbol) + '" style="margin-top:6px;padding:6px 8px;font-size:14px">' + sectorOptions(s.sector) + '</select></div>' +
      '<div style="display:flex;gap:6px;align-items:center"><button class="small" data-mv="up" data-s="' + esc(s.symbol) + '" aria-label="Nach oben">' + MV_UP + '</button><button class="small" data-mv="down" data-s="' + esc(s.symbol) + '" aria-label="Nach unten">' + MV_DN + '</button><button class="small danger" data-del="' + esc(s.symbol) + '">🗑 Entfernen</button></div></div>';
  }
  var pend = pendingList();
  h += '<h2>Daten anfordern</h2><div class="card">';
  if (pend.length || S.hidden.length) {
    h += '<p class="tiny" style="margin-top:0">' + (pend.length ? 'Neu hinzugefügt, aber noch ohne Daten: <b>' + esc(pend.map(function (p) { return p.symbol; }).join(', ')) + '</b>. ' : '') + 'Die Kurse und Nachrichten holt eine GitHub-Action. Damit sie neue Aktien kennt, muss sie davon erfahren. Ohne Server und ohne Zugangsdaten auf dem Handy geht das so:</p>';
  } else h += '<p class="tiny" style="margin-top:0">Alle Aktien in deiner Liste haben Daten. Wenn du etwas hinzufügst, das noch keine Daten hat, erscheinen hier die Wege dafür.</p>';
  h += '<p class="tiny"><b>Weg 1 (ohne Mika):</b> "Per GitHub anfordern" öffnet ein vorbereitetes Issue. Du musst auf github.com angemeldet sein und "Submit new issue" tippen. Eine Action trägt die Aktien ein und holt sofort die Daten (ca. 1 bis 2 Minuten, dann hier "Aktualisieren").</p>';
  h += '<p class="tiny"><b>Weg 2:</b> "Watchlist exportieren" teilt den Stand per Teilen-Menü (z. B. an Mika), der sie einträgt.</p>';
  h += '<div style="display:flex;gap:8px;flex-wrap:wrap"><a class="pill" id="ghLink" target="_blank" rel="noopener noreferrer" style="padding:10px 16px;color:var(--text)">Per GitHub anfordern</a><button id="expBtn" class="primary">Watchlist exportieren</button></div><p class="tiny" id="expMsg"></p></div>';
  h += '<h2>Fragen (Gemini)</h2><div class="card"><p class="tiny" style="margin-top:0">' + (askKey() ? 'Ein Gemini-Schlüssel ist auf diesem Gerät gespeichert' + (askKeySrc() === 'lehrerin' ? ' (von der Lehrerin übernommen)' : '') + '. Er bleibt nur auf diesem Gerät.' : 'Für „Fragen“ braucht es einmalig deinen Gemini-Schlüssel. Er wird nur auf diesem Gerät gespeichert, nie im Code oder im Internet.') + '</p><input type="password" id="gkIn" placeholder="Gemini-Schlüssel einfügen" autocomplete="off" autocapitalize="none" spellcheck="false"><p style="margin:8px 0 0"><button id="gkSave" class="primary small">Speichern</button> ' + (lsGet('ar.gkey') ? '<button id="gkDel" class="small danger">Schlüssel löschen</button>' : '') + '</p><p class="tiny" id="gkMsg"></p></div>';
  h += ghZugangHtml();
  h += '<h2>Anzeige</h2><p><button id="resetBtn" class="danger">Standardliste wiederherstellen</button></p><p class="tiny">Setzt entfernte Aktien, eigene Reihenfolge und eigene Sektoren zurück und löscht lokal hinzugefügte Aktien.</p>';
  $('view').innerHTML = h;
  bindGhAdd(); bindGhZugang();
  var aq = $('aq');
  function showRes() {
    var r = searchStocks(aq.value), o = '';
    for (var k = 0; k < r.length; k++) {
      var already = inList(r[k].s);
      o += '<div class="res"><div style="min-width:0"><b>' + esc(r[k].s) + '</b><span>' + esc(r[k].n) + ' - ' + esc(r[k].sec || '') + '</span></div><button class="small primary" data-add="' + esc(r[k].s) + '" data-n="' + esc(r[k].n) + '" data-sec="' + esc(r[k].sec || 'Sonstige') + '"' + (already ? ' disabled' : '') + '>' + (already ? 'In Liste' : 'Hinzufügen') + '</button></div>';
    }
    var t = aq.value.replace(/\s+/g, '');
    if (t && /^[A-Za-z0-9^.=\-]{1,16}$/.test(t) && !inList(t)) o += '<div class="res"><div><b>' + esc(t.toUpperCase()) + '</b><span>Kürzel direkt hinzufügen (Name und Sektor frei wählbar)</span><input type="text" id="dName" placeholder="Name (optional)" style="margin-top:6px;padding:6px 8px"><select id="dSec" style="margin-top:6px;padding:6px 8px">' + sectorOptions('Sonstige') + '</select></div><button class="small primary" id="dAdd" data-sym="' + esc(t) + '">Hinzufügen</button></div>';
    $('ares').innerHTML = o;
  }
  loadCatalog().then(function () { if (aq.value) showRes(); });
  aq.oninput = showRes;
  $('ares').onclick = function (e) {
    var b = e.target; while (b && b !== this && !b.getAttribute('data-add') && b.id !== 'dAdd') b = b.parentNode;
    if (!b || b === this) return;
    if (b.id === 'dAdd') addStock(b.getAttribute('data-sym'), $('dName').value, $('dSec').value);
    else addStock(b.getAttribute('data-add'), b.getAttribute('data-n'), b.getAttribute('data-sec'));
    viewList();
  };
  var payload = exportPayload(), json = JSON.stringify(payload);
  $('ghLink').href = 'https://github.com/' + REPO + '/issues/new?title=' + encodeURIComponent('Watchlist: Änderung') + '&body=' + encodeURIComponent('Bitte nicht ändern, wird automatisch verarbeitet:\n\n' + json);
  $('expBtn').onclick = function () {
    var text = 'Aktien-Radar: Watchlist-Änderung für watchlist.json\n' + json;
    function copyFallback() {
      try { navigator.clipboard.writeText(text).then(function () { $('expMsg').textContent = 'In die Zwischenablage kopiert. Jetzt bei Mika einfügen.'; }, function () { $('expMsg').textContent = 'Teilen nicht möglich. Text: ' + text; }); }
      catch (e) { $('expMsg').textContent = 'Teilen nicht möglich. Text: ' + text; }
    }
    if (navigator.share) { navigator.share({ title: 'Aktien-Radar Watchlist', text: text }).then(function () { $('expMsg').textContent = 'Geteilt.'; }, function (e) { if (e && e.name !== 'AbortError') copyFallback(); }); }
    else copyFallback();
  };
  $('gkSave').onclick = function () { var v = $('gkIn').value.trim(); if (!/^[A-Za-z0-9_\-]{20,}$/.test(v)) { $('gkMsg').textContent = 'Das sieht nicht wie ein Gemini-Schlüssel aus.'; return; } lsSet('ar.gkey', v); viewList(); };
  if ($('gkDel')) $('gkDel').onclick = function () { try { localStorage.removeItem('ar.gkey'); } catch (e) {} viewList(); };
  $('resetBtn').onclick = function () { if (confirm('Standardliste wiederherstellen? Eigene Änderungen gehen verloren.')) { S.hidden = []; S.custom = []; S.order = []; S.sec = {}; saveState(); addMsg = ''; viewList(); } };
}

/* ---------- Ereignisse (Reihenfolge, Entfernen, Sektor) ---------- */
function move(sym, dir) {
  var l = orderedList().map(function (x) { return x.symbol; }), i = l.indexOf(sym), j = i + (dir === 'up' ? -1 : 1);
  if (i < 0 || j < 0 || j >= l.length) return;
  var t = l[i]; l[i] = l[j]; l[j] = t; S.order = l; saveState();
}
document.addEventListener('click', function (e) {
  var b = e.target; while (b && b !== document && !(b.getAttribute && (b.getAttribute('data-mv') || b.getAttribute('data-del')))) b = b.parentNode;
  if (!b || b === document) return;
  var sym = b.getAttribute('data-s') || b.getAttribute('data-del');
  if (b.getAttribute('data-mv')) { e.preventDefault(); e.stopPropagation(); move(sym, b.getAttribute('data-mv')); route(); }
  else if (b.getAttribute('data-del')) {
    var inDef = ((DEF && DEF.stocks) || []).some(function (x) { return x.symbol === sym; });
    if (!confirm(inDef ? sym + ' dauerhaft entfernen?\n\nDanach öffnet sich GitHub: Tippe oben rechts auf „Abschicken“ (in Safari: grüner Knopf „Create“).' : sym + ' aus der Liste entfernen?')) return;
    if (inDef) { pendAdd('remove', sym); window.open(ghIssueUrl('remove: ' + sym), '_blank'); }
    var ci = -1; for (var i = 0; i < S.custom.length; i++) if (S.custom[i].symbol === sym) ci = i;
    if (ci >= 0) S.custom.splice(ci, 1); else if (S.hidden.indexOf(sym) < 0) S.hidden.push(sym);
    S.order = S.order.filter(function (x) { return x !== sym; });
    saveState(); addMsg = sym + ' entfernt.'; route();
  }
}, true);
document.addEventListener('change', function (e) {
  var t = e.target; if (t && t.getAttribute && t.getAttribute('data-sec') && t.tagName === 'SELECT') { S.sec[t.getAttribute('data-sec')] = t.value; saveState(); }
});

/* ===== v38: Absenden an GitHub (gekapselt, auch für «Aktie hinzufügen» nutzbar) =====
   Mit gespeichertem GitHub-Zugang (fine-grained Token, nur dieses Repository, «Issues: Read and write") wird still per API gesendet.
   Ohne Zugang öffnet sich (synchron im Klick, kein Popup-Blocker) die vorbereitete GitHub-Seite «New issue». Der Zugang bleibt nur auf diesem Gerät (localStorage). */
var GH_TOK_KEY = 'ar.ghzugang';
function ghTok() { return lsGet(GH_TOK_KEY) || ''; }
var GH_HINT = '\n\nWird automatisch verarbeitet. Tippe oben rechts auf „Submit new issue“ bzw. „Abschicken“ (Safari: grüner Knopf „Create“). Die Antwort kommt hier als Kommentar.';
function ghIssueLink(title, body, label) { return 'https://github.com/' + REPO + '/issues/new?' + (label ? 'labels=' + encodeURIComponent(label) + '&' : '') + 'title=' + encodeURIComponent(title) + '&body=' + encodeURIComponent((body || '') + GH_HINT); }
function ghOpen(url) { var w = null; try { w = window.open(url, '_blank'); } catch (e) {} if (!w) location.href = url; }
function ghSubmit(title, body, label) {
  title = String(title).slice(0, 250);
  var t = ghTok();
  if (!t) { ghOpen(ghIssueLink(title, body, label)); return Promise.resolve({ mode: 'link' }); }
  var link = ghIssueLink(title, body, label);
  return fetch('https://api.github.com/repos/' + REPO + '/issues', { method: 'POST', headers: { 'Authorization': 'Bearer ' + t, 'Accept': 'application/vnd.github+json', 'Content-Type': 'application/json' }, body: JSON.stringify({ title: title, body: body || '' }) })
    .then(function (r) {
      if (r.ok) return r.json().then(function (j) { return { mode: 'api', number: j.number, url: j.html_url }; });
      var e = new Error(r.status === 401 ? 'Der gespeicherte GitHub-Zugang ist ungültig oder abgelaufen.' : (r.status === 403 || r.status === 404) ? 'Der GitHub-Zugang darf in diesem Repository keine Issues anlegen.' : 'GitHub antwortet nicht (Fehler ' + r.status + ').');
      e.link = link; throw e;
    }, function () { var e = new Error('Keine Verbindung zu GitHub.'); e.link = link; throw e; });
}
function ghFail(e) { if (confirm(e.message + '\n\nStattdessen über die GitHub-Seite senden?')) ghOpen(e.link); }
function ghZugangHtml() {
  var has = !!ghTok();
  return '<h2>Stilles Absenden (optional)</h2><div class="card"><p class="tiny" style="margin-top:0">' + (has ? '✅ Ein GitHub-Zugang ist auf diesem Gerät gespeichert. Aufträge (Podcasts, Aktie hinzufügen) gehen ohne GitHub-Seite direkt weg.' :
    'Ohne Einrichtung öffnet die App für Aufträge eine GitHub-Seite (dort angemeldet sein und «Submit new issue» tippen). Mit einem persönlichen GitHub-Zugang (fine-grained, nur Repository «aktien-radar», Berechtigung «Issues: Read and write») sendet die App still. Er bleibt nur auf diesem Gerät.') +
    '</p><input type="password" id="ghzIn" placeholder="GitHub-Zugang einfügen (github_pat_…)" autocomplete="off" autocapitalize="none" spellcheck="false"><p style="margin:8px 0 0"><button id="ghzSave" class="primary small">Speichern</button> ' + (has ? '<button id="ghzDel" class="small danger">Zugang löschen</button>' : '') + '</p><p class="tiny" id="ghzMsg"></p></div>';
}
function bindGhZugang() {
  if (!$('ghzSave')) return;
  $('ghzSave').onclick = function () {
    var v = $('ghzIn').value.trim(); if (!/^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/.test(v)) { $('ghzMsg').textContent = 'Das sieht nicht wie ein GitHub-Zugang aus (beginnt mit github_pat_).'; return; }
    $('ghzMsg').textContent = 'Prüfe …';
    fetch('https://api.github.com/repos/' + REPO, { headers: { 'Authorization': 'Bearer ' + v, 'Accept': 'application/vnd.github+json' } }).then(function (r) {
      if (!r.ok) { $('ghzMsg').textContent = r.status === 401 ? 'GitHub kennt diesen Zugang nicht (ungültig oder abgelaufen).' : 'Dieser Zugang sieht das Repository nicht. Bitte «aktien-radar» freigeben.'; return; }
      lsSet(GH_TOK_KEY, v); viewList();
    }, function () { $('ghzMsg').textContent = 'Keine Verbindung zu GitHub.'; });
  };
  if ($('ghzDel')) $('ghzDel').onclick = function () { if (!confirm('GitHub-Zugang von diesem Gerät löschen?')) return; try { localStorage.removeItem(GH_TOK_KEY); } catch (e) {} delete store[GH_TOK_KEY]; viewList(); };
}

/* ===== v38: Seite «Podcasts» – Kurzfassung per KI (GitHub-Action + Gemini-Gratisstufe), Kanäle/Abos, PDF, Vorlesen =====
   Daten: data/podcasts.json (Zusammenfassungen), data/podcast-kanaele.json (Kanäle + Folgen). Lokal: ar.podpend, ar.podhide, ar.podseen. */
var PCS = { d: null, k: null, at: 0, timer: null, spk: 0 };
function pcJ(k, def) { try { return JSON.parse(lsGet(k) || '') || def; } catch (e) { return def; } }
function pcPutJ(k, v) { lsSet(k, JSON.stringify(v)); }
function pcNorm(u) { u = String(u || '').trim(); var m = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/|music\.youtube\.com\/watch\?v=)([\w-]{11})/.exec(u); return m ? 'https://www.youtube.com/watch?v=' + m[1] : u.replace(/#.*$/, ''); }
function pcSafe(u) { return /^https?:\/\//i.test(String(u || '')) ? String(u) : '#'; }
function pcLoad(force) {
  if (!force && PCS.d && Date.now() - PCS.at < 60e3) return Promise.resolve();
  var t = '?t=' + Date.now();
  return Promise.all([getJSON('data/podcasts.json' + t)['catch'](function () { return PCS.d || { items: [], err: 1 }; }),
    getJSON('data/podcast-kanaele.json' + t)['catch'](function () { return PCS.k || { kanaele: [], err: 1 }; })]).then(function (r) { PCS.d = r[0] || { items: [] }; PCS.k = r[1] || { kanaele: [] }; PCS.d.items = PCS.d.items || []; PCS.k.kanaele = PCS.k.kanaele || []; PCS.at = Date.now(); });
}
function pcItems() { var hide = pcJ('ar.podhide', []); return ((PCS.d && PCS.d.items) || []).filter(function (x) { return hide.indexOf(x.id) < 0; }); }
function pcKan() { var hide = pcJ('ar.kanhide', []); return ((PCS.k && PCS.k.kanaele) || []).filter(function (x) { return hide.indexOf(x.id) < 0; }); }
function pcItemFor(url) { var n = pcNorm(url); return pcItems().filter(function (x) { return x.url === n; })[0] || null; }
function pcPend() {
  var l = pcJ('ar.podpend', []), now = Date.now(), items = (PCS.d && PCS.d.items) || [], ks = (PCS.k && PCS.k.kanaele) || [], kf = (PCS.k && PCS.k.fehler) || [];
  var after = function (iso, p) { return iso && Date.parse(iso) > p.at - 60e3; };
  l = l.filter(function (p) {
    if (now - p.at > 3 * 3600e3) return false;
    if (p.kind === 'sum') return !items.some(function (x) { return x.url === p.url && (after(x.done_at, p) || after(x.letzter_versuch, p)); });
    if (p.kind === 'kanal') {
      var f = kf.filter(function (x) { return pcNorm(x.eingabe) === p.url && after(x.at, p); })[0];
      if (f) { p.fehler = f.fehler; return now - p.at < 30 * 60e3; }
      return !ks.some(function (k) { return pcNorm(k.eingabe) === p.url && after(k.checked_at, p); });
    }
    return false;
  });
  pcPutJ('ar.podpend', l); return l;
}
function pcPendFor(url) { var n = pcNorm(url); return pcPend().filter(function (p) { return p.kind === 'sum' && p.url === n; })[0] || null; }
function pcSeen() { return pcJ('ar.podseen', {}); }
function pcSetSeen(ids, on) { var s = pcSeen(); ids.forEach(function (i) { if (on) s[i] = Date.now(); else delete s[i]; }); pcPutJ('ar.podseen', s); }
function pcSeenByUrl(url) { var n = pcNorm(url), ids = []; pcKan().forEach(function (k) { (k.folgen || []).forEach(function (f) { if (pcNorm(f.sum_link) === n || pcNorm(f.link) === n) ids.push(f.id); }); }); if (ids.length) pcSetSeen(ids, true); }
function pcDate(iso) { if (!iso) return ''; var d = new Date(/T/.test(iso) ? iso : iso + 'T12:00:00'); if (isNaN(d)) return ''; return d.toLocaleDateString('de-CH', { weekday: 'short', day: 'numeric', month: 'numeric', year: 'numeric' }); }
function pcDur(s) { s = +s || 0; if (!s) return ''; var h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); if (m === 60) { h++; m = 0; } return h ? h + ' Std. ' + (m ? m + ' Min.' : '') : Math.max(1, m) + ' Min.'; }
function pcT(s) { s = +s || 0; var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (x < 10 ? '0' : '') + x; }
function pcJump(it, s) {
  if (s == null || !it.basis) return '';
  if (it.art === 'youtube') return it.basis + '&t=' + s + 's';
  if (it.art === 'audio') return it.basis + '#t=' + s;
  return '';
}
function pcFrag(it, z) { if (it.art !== 'artikel' || !z) return ''; var w = String(z).split(/\s+/).slice(0, 7).join(' '); return (it.basis || it.url) + '#:~:text=' + encodeURIComponent(w); }
function pcLang(it) { return (it.sprache_name || 'Original').toLowerCase(); }
function pcSubmitSum(url, extra) {
  var n = pcNorm(url);
  var l = pcPend().filter(function (p) { return !(p.kind === 'sum' && p.url === n); }); l.push({ kind: 'sum', url: n, at: Date.now(), titel: (extra && extra.titel) || '' }); pcPutJ('ar.podpend', l);
  var body = 'Link: ' + url + (extra && extra.titel ? '\nTitel: ' + extra.titel : '') + (extra && extra.quelle ? '\nQuelle: ' + extra.quelle : '') + (extra && extra.datum ? '\nDatum: ' + String(extra.datum).slice(0, 10) : '') + (extra && extra.seite && extra.seite !== url ? '\nSeite: ' + extra.seite : '');
  return ghSubmit('podcast: ' + url, body).then(function (r) { return r; }, function (e) { pcPutJ('ar.podpend', pcPend().filter(function (p) { return !(p.kind === 'sum' && p.url === n); })); ghFail(e); throw e; });
}
function pcSubmitKanal(url) {
  var n = pcNorm(url), l = pcPend().filter(function (p) { return !(p.kind === 'kanal' && p.url === n); }); l.push({ kind: 'kanal', url: n, at: Date.now() }); pcPutJ('ar.podpend', l);
  return ghSubmit('kanal: ' + url, 'Link: ' + url).then(function (r) { return r; }, function (e) { pcPutJ('ar.podpend', pcPend().filter(function (p) { return !(p.kind === 'kanal' && p.url === n); })); ghFail(e); throw e; });
}
function pcPoll() {
  clearTimeout(PCS.timer);
  if (!pcPend().length) return;
  PCS.timer = setTimeout(function () { if (!/^#\/podcasts/.test(location.hash) || document.visibilityState !== 'visible') return; pcLoad(true).then(pcRender); }, 20000);
}
function pcRender() {
  var h = location.hash, m;
  try { pcRender2(h); } catch (e) { showErr('Anzeige-Fehler (Podcasts): ' + e.message); }
}
function pcRender2(h) {
  var m;
  if ((m = /^#\/podcasts\/p\/([0-9a-f]+)/.exec(h))) viewPodItem(m[1]);
  else if ((m = /^#\/podcasts\/k\/([0-9a-f]+)/.exec(h))) viewPodKanal(m[1]);
  else if (/^#\/podcasts/.test(h)) viewPodcasts();
}
function pcStatus(it, p) {
  if (p) return '<span class="pSt run">⏳ wird erstellt …</span>';
  if (!it) return '';
  if (it.status === 'fertig') return '<span class="pSt ok">✅ fertig</span>';
  return '<span class="pSt err">❌ nicht möglich</span>';
}
function viewPodcasts() {
  var v = $('view');
  if (!PCS.d) { v.innerHTML = '<h2>🎙 Podcasts</h2><p class="tiny">Lade …</p>'; pcLoad().then(function () { if (/^#\/podcasts$/.test(location.hash)) pcRender(); }); return; }
  var pend = pcPend(), tok = !!ghTok();
  var h = '<h2>🎙 Podcasts</h2><div class="card podIn"><label for="podUrl" class="pLbl">Link einfügen</label>' +
    '<div class="podUrlRow"><input type="url" id="podUrl" placeholder="YouTube-, Podcast- oder Artikel-Link" inputmode="url" autocomplete="off" autocapitalize="none" spellcheck="false"><button type="button" id="podPaste" class="podPaste">📋 Einfügen</button></div>' +
    '<button type="button" id="podSum" class="podBtn pBig">✨ Zusammenfassen</button><button type="button" id="podAbo" class="podBtn pBig pAbo">➕ Als Kanal abonnieren</button>' +
    '<p class="tiny" id="podMsg" style="margin-bottom:0"><b>Zusammenfassen:</b> eine Folge, ein Video oder ein Artikel (dauert meist 3–10 Minuten, lange Folgen länger). <b>Kanal abonnieren:</b> YouTube-Kanal (z. B. youtube.com/@name) oder Podcast (Apple Podcasts, Spotify, RSS). Neue Folgen erscheinen von selbst (alle 4 Std.), zusammengefasst wird nur, wenn du es antippst.' + (tok ? '' : ' Danach öffnet sich GitHub: dort «Submit new issue» tippen.') + '</p></div>';
  var ks = pcKan(), seen = pcSeen();
  var kp = pend.filter(function (p) { return p.kind === 'kanal'; });
  if (ks.length || kp.length) {
    h += '<h3>Meine Kanäle</h3><div class="pList">';
    kp.forEach(function (p) { h += '<div class="pRow pPend"><b>' + esc(p.url.replace(/^https?:\/\/(www\.)?/, '')) + '</b>' + (p.fehler ? '<span class="pSt err">❌ ' + esc(p.fehler) + '</span>' : '<span class="pSt run">⏳ wird eingetragen … (ca. 1–2 Min.)</span>') + '</div>'; });
    ks.forEach(function (k) {
      var f = k.folgen || [], neu = f.filter(function (x) { return !seen[x.id]; }).length, last = f[0];
      h += '<a class="pRow pKan" href="#/podcasts/k/' + esc(k.id) + '"><span class="pIc">' + (k.art === 'youtube' ? '▶️' : '🎧') + '</span><span class="pMain"><b>' + esc(k.name) + '</b><span class="tiny">' + (last ? 'Neuste Folge: ' + esc(pcDate(last.datum)) : 'noch keine Folgen') + (k.fehler ? ' · ⚠️ zuletzt nicht erreichbar' : '') + '</span></span>' + (neu ? '<span class="pNeu">' + neu + ' neu</span>' : '<span class="pOk">✓</span>') + '</a>';
    });
    h += '</div>';
  }
  var items = pcItems(), sp = pend.filter(function (p) { return p.kind === 'sum'; });
  h += '<h3>Zusammenfassungen</h3>';
  if (!items.length && !sp.length) h += '<p class="tiny">Noch keine. Füge oben einen Link ein und tippe «Zusammenfassen».</p>';
  h += '<div class="pList">';
  sp.forEach(function (p) {
    var it = pcItemFor(p.url); if (it) return;   // läuft neu, Eintrag unten zeigt Status
    var late = Date.now() - p.at > 15 * 60e3;
    h += '<div class="pRow pPend"><b>' + esc(p.titel || p.url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 70)) + '</b>' + pcStatus(null, p) + (late ? '<span class="tiny">Dauert länger als üblich. <a class="pA" href="https://github.com/' + REPO + '/issues?q=is%3Aissue+podcast" target="_blank" rel="noopener">Auf GitHub nachsehen</a></span>' : '') + '</div>';
  });
  items.forEach(function (it) {
    var p = pcPendFor(it.url);
    h += '<div class="pRowW"><a class="pRow" href="#/podcasts/p/' + esc(it.id) + '"><span class="pIc">' + (it.art === 'youtube' ? '▶️' : it.art === 'artikel' ? '📰' : '🎧') + '</span><span class="pMain"><b>' + esc(it.titel || it.titel_original || it.url) + '</b><span class="tiny">' + esc([it.quelle, pcDate(it.datum || it.requested_at), pcDur(it.dauer_s)].filter(Boolean).join(' · ')) + '</span>' + pcStatus(it, p) + '</span></a>' +
      '<button type="button" class="pDel" data-pdel="' + esc(it.id) + '" aria-label="Löschen">🗑</button></div>';
  });
  h += '</div><p class="disc">KI-Zusammenfassungen (Google Gemini, Gratisstufe) können Fehler enthalten. Bei Wichtigem immer mit der Quelle vergleichen. Keine Anlageberatung.</p>';
  v.innerHTML = h;
  var inp = $('podUrl');
  function val() { var u = inp.value.trim(); var m = /https?:\/\/\S+/.exec(u); if (!m) { $('podMsg').innerHTML = '<b class="down">Bitte einen Link einfügen, der mit https:// beginnt.</b>'; inp.focus(); return ''; } return m[0]; }
  $('podSum').onclick = function () { var u = val(); if (!u) return; pcSubmitSum(u).then(function (r) { inp.value = ''; viewPodcasts(); pcPoll(); }, function () {}); };
  $('podAbo').onclick = function () { var u = val(); if (!u) return; pcSubmitKanal(u).then(function () { inp.value = ''; viewPodcasts(); pcPoll(); }, function () {}); };
  $('podPaste').onclick = function () { if (navigator.clipboard && navigator.clipboard.readText) navigator.clipboard.readText().then(function (t) { inp.value = (t || '').trim(); }, function () { inp.focus(); }); else inp.focus(); };
  Array.prototype.forEach.call(v.querySelectorAll('[data-pdel]'), function (b) {
    b.onclick = function () {
      var id = b.getAttribute('data-pdel'), it = pcItems().filter(function (x) { return x.id === id; })[0];
      if (!confirm('«' + ((it && (it.titel || it.url)) || '') + '» wirklich löschen?')) return;
      var hd = pcJ('ar.podhide', []); hd.push(id); pcPutJ('ar.podhide', hd);
      if (ghTok()) ghSubmit('podcast-delete: ' + id, 'Löschen auf allen Geräten.').then(function () {}, function () {});
      viewPodcasts();
    };
  });
  pcPoll();
}
function viewPodKanal(id) {
  var v = $('view');
  if (!PCS.k) { v.innerHTML = '<p class="tiny">Lade …</p>'; pcLoad().then(pcRender); return; }
  var k = pcKan().filter(function (x) { return x.id === id; })[0];
  if (!k) { v.innerHTML = '<a class="back" href="#/podcasts">‹ Podcasts</a><p>Diesen Kanal gibt es nicht mehr.</p>'; return; }
  var seen = pcSeen(), f = k.folgen || [];
  var h = '<a class="back" href="#/podcasts">‹ Podcasts</a><h2>' + (k.art === 'youtube' ? '▶️ ' : '🎧 ') + esc(k.name) + '</h2>' +
    '<a class="podBtn pLink" href="' + esc(pcSafe(k.url)) + '" target="_blank" rel="noopener">Kanal öffnen ↗</a>' +
    (k.via ? '<p class="tiny">' + esc(k.via) + '</p>' : '') + (k.fehler ? '<p class="banner">' + esc(k.fehler) + '</p>' : '') +
    '<p class="tiny">' + f.length + ' Folgen · zuletzt geprüft ' + esc(pcDate(k.checked_at)) + '. Neue Folgen kommen von selbst (alle 4 Std.).</p>' +
    '<div class="pTwo"><button type="button" id="kAll" class="small">✓ Alle als gesehen</button><button type="button" id="kNone" class="small">↺ Alle als neu</button></div><div class="pList">';
  f.forEach(function (x) {
    var it = pcItemFor(x.sum_link), p = pcPendFor(x.sum_link), s = !!seen[x.id];
    h += '<div class="pFolge' + (s ? ' seen' : ' neu') + '"><div class="pFT">' + (s ? '<span class="pOk">✓</span> ' : '<span class="pNeu">NEU</span> ') + '<b>' + esc(x.titel) + '</b></div>' +
      '<div class="tiny">' + esc([pcDate(x.datum), pcDur(x.dauer_s)].filter(Boolean).join(' · ')) + '</div><div class="pAct">' +
      '<a class="pB" href="' + esc(pcSafe(x.link)) + '" target="_blank" rel="noopener" data-seen="' + esc(x.id) + '">▶ Original</a>' +
      (p ? '<span class="pB pBusy">⏳ wird erstellt …</span>' : it && it.status === 'fertig' ? '<a class="pB pGo" href="#/podcasts/p/' + esc(it.id) + '" data-seen="' + esc(x.id) + '">📖 Zusammenfassung</a><button type="button" class="pB" data-ppdf="' + esc(it.id) + '">📄 Als PDF</button>' :
        '<button type="button" class="pB pGo" data-fsum="' + esc(x.id) + '">✨ Zusammenfassen</button>' + (it && it.fehler ? '<span class="tiny down">' + esc(it.fehler) + '</span>' : '')) +
      '<button type="button" class="pB pSm" data-tog="' + esc(x.id) + '">' + (s ? '↺ als neu' : '✓ gesehen') + '</button></div></div>';
  });
  h += '</div><p style="margin-top:22px"><button type="button" id="kDel" class="danger">Kanal entfernen</button></p>';
  v.innerHTML = h;
  Array.prototype.forEach.call(v.querySelectorAll('[data-seen]'), function (a) { a.addEventListener('click', function () { pcSetSeen([a.getAttribute('data-seen')], true); setTimeout(function () { if (location.hash === '#/podcasts/k/' + id) viewPodKanal(id); }, 300); }); });
  Array.prototype.forEach.call(v.querySelectorAll('[data-tog]'), function (b) { b.onclick = function () { var i = b.getAttribute('data-tog'); pcSetSeen([i], !pcSeen()[i]); viewPodKanal(id); }; });
  Array.prototype.forEach.call(v.querySelectorAll('[data-ppdf]'), function (b) { b.onclick = function () { var it = pcItems().filter(function (x) { return x.id === b.getAttribute('data-ppdf'); })[0]; if (it) { b.textContent = '⏳ PDF …'; pcPdf(it).then(function (m) { b.textContent = '📄 Als PDF'; if (m) alert(m); }); } }; });
  Array.prototype.forEach.call(v.querySelectorAll('[data-fsum]'), function (b) { b.onclick = function () { var x = f.filter(function (y) { return y.id === b.getAttribute('data-fsum'); })[0]; if (!x) return; pcSubmitSum(x.sum_link, { titel: x.titel, quelle: k.name, datum: x.datum, seite: x.link }).then(function () { pcSetSeen([x.id], true); viewPodKanal(id); pcPoll(); }, function () {}); }; });
  $('kAll').onclick = function () { pcSetSeen(f.map(function (x) { return x.id; }), true); viewPodKanal(id); };
  $('kNone').onclick = function () { pcSetSeen(f.map(function (x) { return x.id; }), false); viewPodKanal(id); };
  $('kDel').onclick = function () {
    if (!confirm('Kanal «' + k.name + '» wirklich entfernen?')) return;
    var hd = pcJ('ar.kanhide', []); hd.push(k.id); pcPutJ('ar.kanhide', hd);
    ghSubmit('kanal-remove: ' + k.id, 'Kanal «' + k.name + '» entfernen.').then(function () {}, function () {});
    location.hash = '#/podcasts';
  };
  pcPoll();
}
function pcQuote(it, z, s, uns) {
  if (!z) return uns ? '<div class="pUns">⚠️ unsicher – bitte im Original prüfen</div>' : '';
  var j = pcJump(it, s) || pcFrag(it, z);
  return '<div class="pQ"><span class="pQL">Quelle (' + esc(pcLang(it)) + ')' + (s != null && it.art !== 'artikel' ? ', ' + pcT(s) : '') + ':</span> «' + esc(z) + '»' +
    (j ? ' <a class="pTm" href="' + esc(pcSafe(j)) + '" target="_blank" rel="noopener">' + (it.art === 'artikel' ? 'Stelle im Artikel ↗' : '▶ ' + pcT(s) + ' anhören') + '</a>' : '') + (uns ? '<div class="pUns">⚠️ unsicher – bitte im Original prüfen</div>' : '') + '</div>';
}
function viewPodItem(id) {
  var v = $('view');
  if (!PCS.d) { v.innerHTML = '<p class="tiny">Lade …</p>'; pcLoad().then(pcRender); return; }
  var it = pcItems().filter(function (x) { return x.id === id; })[0];
  if (!it) { v.innerHTML = '<a class="back" href="#/podcasts">‹ Podcasts</a><p>Diese Zusammenfassung gibt es nicht mehr.</p>'; return; }
  pcSeenByUrl(it.url);
  var p = pcPendFor(it.url), orig = pcSafe(it.seite || it.basis || it.url);
  var h = '<a class="back" href="#/podcasts">‹ Podcasts</a><h2 class="pH">' + esc(it.titel || it.titel_original || 'Podcast') + '</h2>';
  if (it.titel_original && it.titel_original !== it.titel) h += '<p class="tiny">Originaltitel: ' + esc(it.titel_original) + '</p>';
  h += '<div class="kv pKv">' + [['Quelle', it.quelle], ['Sprecher', (it.sprecher || []).join(', ')], ['Dauer', it.art === 'artikel' ? (it.woerter ? 'ca. ' + Math.max(1, Math.round(it.woerter / 200)) + ' Min. Lesezeit' : '') : pcDur(it.dauer_s)], ['Datum', pcDate(it.datum)], ['Sprache', it.sprache_name], ['Erstellt', pcDate(it.done_at)]]
    .filter(function (r) { return r[1]; }).map(function (r) { return '<div><span>' + r[0] + '</span>' + esc(r[1]) + '</div>'; }).join('') + '</div>';
  h += '<a class="podBtn pLink" href="' + esc(orig) + '" target="_blank" rel="noopener">Original öffnen ↗</a>';
  if (p) h += '<div class="banner pend">⏳ Wird gerade neu erstellt … (meist 3–10 Minuten)</div>';
  if (it.status !== 'fertig') {
    h += '<div class="banner err">❌ ' + esc(it.fehler || 'Nicht möglich.') + '</div><button type="button" id="pAgain" class="podBtn pBig">🔄 Nochmals versuchen</button>';
    v.innerHTML = h; bindAgain(); return;
  }
  h += '<div class="pWarn">🤖 KI-Zusammenfassung. Sie kann Fehler enthalten. Bei Wichtigem bitte mit der Quelle vergleichen' + (it.sprache !== 'de' ? ': Zu jedem Punkt steht das Originalzitat auf ' + esc(it.sprache_name) + ' mit Zeitmarke.' : '.') + '</div>';
  h += '<div class="pTwo"><button type="button" id="pPdf" class="podBtn">📄 Als PDF</button><button type="button" id="pSpk" class="podBtn pSpk">🔊 Vorlesen</button></div><p class="tiny" id="pMsg"></p>';
  if (it.letzter_fehler) h += '<p class="tiny">Letzter Neuversuch ging nicht: ' + esc(it.letzter_fehler) + '</p>';
  h += '<h3>Kurzfassung</h3><p class="pTxt">' + esc(it.kurzfassung) + '</p><h3>Die wichtigsten Punkte</h3><ol class="pPts">';
  (it.punkte || []).forEach(function (x) { h += '<li><div class="pTxt">' + esc(x.text) + '</div>' + pcQuote(it, x.zitat, x.zeit_s, x.unsicher) + '</li>'; });
  h += '</ol>';
  if ((it.firmen || []).length) {
    h += '<h3>Erwähnte Aktien und Firmen</h3>';
    it.firmen.forEach(function (x) { h += '<div class="bew"><b>' + esc(x.name) + '</b>' + (x.ticker ? ' <span class="sym">' + esc(x.ticker) + '</span>' : '') + '<div class="pTxt">' + esc(x.aussage) + '</div>' + (x.kurs_usd ? '<div class="pKurs">' + esc(x.kurs_usd) + '</div>' : '') + pcQuote(it, x.zitat, x.zeit_s, x.unsicher) + '</div>'; });
  }
  if (it.hinweis) h += '<h3>Ungenaue Stellen</h3><p class="pTxt">⚠️ ' + esc(it.hinweis) + '</p>';
  h += '<button type="button" id="pAgain" class="podBtn pAbo" style="margin-top:18px">🔄 Neu zusammenfassen</button><p class="disc">Zusammengefasst von Google Gemini (' + esc(it.modell || '') + ', Gratisstufe). Keine Anlageberatung.</p>';
  v.innerHTML = h; bindAgain();
  $('pPdf').onclick = function () { var b = this; b.textContent = '⏳ PDF wird erstellt …'; pcPdf(it).then(function (m) { b.textContent = '📄 Als PDF'; $('pMsg').textContent = m || ''; }); };
  $('pSpk').onclick = function () { pcSpeak(it, this); };
  function bindAgain() { var b = $('pAgain'); if (b) b.onclick = function () { if (!confirm('Diese Quelle neu zusammenfassen?')) return; pcSubmitSum(it.link_eingabe || it.url, { titel: it.titel_original, quelle: it.quelle, datum: it.datum, seite: it.seite }).then(function () { viewPodItem(id); pcPoll(); }, function () {}); }; }
  pcPoll();
}
/* Vorlesen mit der Gerätestimme (satzweise, wie der Aktien-Player) */
function pcSpeak(it, btn) {
  var S = window.speechSynthesis; if (!S) { alert('Vorlesen geht in diesem Browser nicht.'); return; }
  if (PCS.spk) { PCS.spk = 0; S.cancel(); btn.textContent = '🔊 Vorlesen'; return; }
  try { plStopSpeech(); } catch (e) {}
  var txt = [it.titel, 'Kurzfassung.', it.kurzfassung, 'Die wichtigsten Punkte.'].concat((it.punkte || []).map(function (x, i) { return (i + 1) + '. ' + x.text; }))
    .concat((it.firmen || []).length ? ['Erwähnte Firmen.'].concat(it.firmen.map(function (x) { return x.name + ': ' + x.aussage; })) : []).join(' ');
  var parts = txt.match(/[^.!?]+[.!?]*/g) || [txt], tok = ++PCS.spk + 0, i = 0;
  var vs = S.getVoices() || [], voice = vs.filter(function (x) { return /^de-CH/i.test(x.lang); })[0] || vs.filter(function (x) { return /^de/i.test(x.lang); })[0];
  btn.textContent = '⏹ Stopp';
  (function next() {
    if (PCS.spk !== tok) return;
    if (i >= parts.length) { PCS.spk = 0; btn.textContent = '🔊 Vorlesen'; return; }
    var u = new SpeechSynthesisUtterance(parts[i++].trim()); u.lang = voice ? voice.lang : 'de-CH'; if (voice) u.voice = voice; u.rate = +(lsGet('ar.podrate') || 1);
    u.onend = next; u.onerror = next; S.speak(u);
  })();
}
window.addEventListener('hashchange', function () { if (PCS.spk) { PCS.spk = 0; try { window.speechSynthesis.cancel(); } catch (e) {} } });
/* PDF lokal im Browser (vendor/jspdf, kein CDN) */
function pcPdfBuild(it) {
  return loadJsPdf().then(function (J) {
    var doc = new J({ unit: 'mm', format: 'a4' }), W = 210, H = 297, M = 16, y = M;
    function need(hh) { if (y + hh > H - M - 6) { doc.addPage(); y = M; } }
    function para(txt, size, style, color, url, gap, ind) {
      if (!txt) return;
      doc.setFont('helvetica', style || 'normal'); doc.setFontSize(size); doc.setTextColor(color ? color[0] : 20, color ? color[1] : 20, color ? color[2] : 20);
      var x = M + (ind || 0), ls = doc.splitTextToSize(pdfSafe(txt), W - 2 * M - (ind || 0)), lh = size * 0.42;
      for (var i = 0; i < ls.length; i++) { need(lh); y += lh; if (url) doc.textWithLink(ls[i], x, y, { url: url }); else doc.text(ls[i], x, y); }
      y += gap == null ? 2 : gap;
    }
    function head(t) { need(16); y += 4; doc.setDrawColor(31, 157, 85); doc.setLineWidth(0.7); doc.line(M, y, W - M, y); y += 2; para(t, 17, 'bold', [20, 110, 60], null, 2); }
    var lang = pcLang(it), blue = [30, 90, 200], grey = [90, 90, 90];
    function quote(z, s, uns, ind) {
      if (z) para('Quelle (' + lang + ')' + (s != null && it.art !== 'artikel' ? ', ' + pcT(s) : '') + ': «' + z + '»', 12.5, 'italic', grey, null, 1, ind);
      var j = z ? (pcJump(it, s) || pcFrag(it, z)) : '';
      if (j) para(it.art === 'artikel' ? 'Stelle im Artikel öffnen' : 'Im Original anhören ab ' + pcT(s), 12.5, 'bold', blue, j, 1, ind);
      if (uns) para('Achtung: unsicher - bitte im Original prüfen', 12, 'bold', [180, 60, 0], null, 1, ind);
      y += 2;
    }
    para(it.titel || it.titel_original, 22, 'bold', null, null, 2);
    if (it.titel_original && it.titel_original !== it.titel) para('Originaltitel: ' + it.titel_original, 12, 'normal', grey, null, 1);
    para([it.quelle, (it.sprecher || []).join(', '), pcDate(it.datum), it.art === 'artikel' ? '' : pcDur(it.dauer_s), it.sprache_name].filter(Boolean).join(' · '), 13, 'normal', grey, null, 1);
    var orig = it.seite || it.basis || it.url;
    para('Original: ' + orig, 12, 'normal', blue, orig, 3);
    para('KI-Zusammenfassung (Google Gemini). Sie kann Fehler enthalten. Bei Wichtigem bitte mit der Quelle vergleichen' + (it.sprache !== 'de' ? ' - zu jedem Punkt steht das Originalzitat auf ' + it.sprache_name + ' mit Zeitmarke.' : '.'), 12, 'bold', [150, 90, 0], null, 2);
    head('Kurzfassung'); para(it.kurzfassung, 14, 'normal', null, null, 2);
    head('Die wichtigsten Punkte');
    (it.punkte || []).forEach(function (x, i) { para((i + 1) + '. ' + x.text, 14, 'bold', null, null, 1); quote(x.zitat, x.zeit_s, x.unsicher, 6); });
    if ((it.firmen || []).length) { head('Erwähnte Aktien und Firmen'); it.firmen.forEach(function (x) { para(x.name + (x.ticker ? ' (' + x.ticker + ')' : ''), 14, 'bold', null, null, 1); para(x.aussage, 13.5, 'normal', null, null, 1, 6); if (x.kurs_usd) para(x.kurs_usd, 13, 'bold', null, null, 1, 6); quote(x.zitat, x.zeit_s, x.unsicher, 6); }); }
    if (it.hinweis) { head('Ungenaue Stellen'); para(it.hinweis, 13, 'normal', null, null, 2); }
    para('Erstellt mit Aktien-Radar am ' + new Date().toLocaleString('de-CH') + '. Keine Anlageberatung.', 10, 'normal', grey, null, 0);
    var n = doc.getNumberOfPages();
    for (var i = 1; i <= n; i++) { doc.setPage(i); doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(120, 120, 120); doc.text('Seite ' + i + ' / ' + n, W - M, H - 8, { align: 'right' }); }
    var name = 'Podcast-' + pdfSafe(it.titel || 'Zusammenfassung').replace(/[^A-Za-z0-9ÄÖÜäöü]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) + '.pdf';
    return { blob: doc.output('blob'), name: name, title: it.titel || 'Podcast' };
  });
}
function pcPdf(it) {
  return pcPdfBuild(it).then(function (r) {
    var file = null; try { file = new File([r.blob], r.name, { type: 'application/pdf' }); } catch (e) {}
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) return navigator.share({ files: [file], title: r.title }).then(function () { return ''; }, function (e) { return e && e.name === 'AbortError' ? '' : pcDl(r); });
    return pcDl(r);
  }, function () { return 'PDF-Werkzeug konnte nicht geladen werden (offline?).'; });
}
function pcDl(r) { var a = document.createElement('a'); a.href = URL.createObjectURL(r.blob); a.download = r.name; document.body.appendChild(a); a.click(); a.remove(); return 'PDF gespeichert (Downloads).'; }
window.AR_podPdfBuild = pcPdfBuild;   // für Tests

/* ---------- Routing ---------- */
function setTab(t) {
  var a = document.querySelectorAll('#tabs a');
  for (var i = 0; i < a.length; i++) a[i].className = a[i].getAttribute('data-t') === t ? 'on' : '';
}
function route() {
  var h = location.hash || '#/', m;
  try {
    if ((m = /^#\/s\/(.+)$/.exec(h))) { setTab('home'); viewDetail(decodeURIComponent(m[1])); }
    else if (h === '#/news') { setTab('news'); viewNews(); }
    else if (h === '#/markt') { setTab('markt'); viewMarkt(); }
    else if (h === '#/liste') { setTab('liste'); viewList(); }
    else if (h === '#/sendung') { setTab('home'); SN.show = 'mine'; viewSendung(); }
    else if (h === '#/nachdenken') { setTab('entdecken'); SN.show = 'ent'; viewSendung(); }
    else if (h === '#/entdecken') { setTab('entdecken'); viewEntdecken(); }
    else if (/^#\/podcasts/.test(h)) { setTab('podcasts'); pcRender(); }
    else { setTab('home'); viewHome(); }
  } catch (err) { showErr('Anzeige-Fehler: ' + err.message); }
  updatePill();
}
/* ---------- Zurück zur Liste: Position merken ---------- */
var POS_KEY = 'ar_lastpos';
function getPos() { try { return JSON.parse(sessionStorage.getItem(POS_KEY) || localStorage.getItem(POS_KEY) || 'null'); } catch (e) { return null; } }
function backHash() { var p = getPos(); return p && p.view === '#/liste' ? '#/liste' : '#/'; }
document.addEventListener('click', function (e) {
  var a = e.target && e.target.closest ? e.target.closest('a.row') : null;
  if (!a) return;
  var m = /#\/s\/(.+)$/.exec(a.getAttribute('href') || '');
  if (!m) return;
  var v = location.hash === '#/liste' ? '#/liste' : '#/';
  var d = JSON.stringify({ sym: decodeURIComponent(m[1]), y: window.scrollY || 0, view: v });
  try { sessionStorage.setItem(POS_KEY, d); localStorage.setItem(POS_KEY, d); } catch (er) {}
}, true);
function restorePos(tries) {
  var p = getPos(), h = location.hash || '#/';
  if (h === '#') h = '#/';
  if (!p || p.view !== h) { window.scrollTo(0, 0); return; }
  var rows = document.querySelectorAll('#view a.row'), el = null;
  for (var i = 0; i < rows.length; i++) if (rows[i].getAttribute('href') === '#/s/' + encodeURIComponent(p.sym)) { el = rows[i]; break; }
  if (!el) { if ((tries || 0) < 20) setTimeout(function () { restorePos((tries || 0) + 1); }, 150); else window.scrollTo(0, p.y || 0); return; }
  window.scrollTo(0, p.y || 0);
  var r = el.getBoundingClientRect();
  if (r.top < 60 || r.bottom > window.innerHeight - 90) window.scrollTo(0, Math.max(0, window.scrollY + r.top - window.innerHeight / 3));
  el.classList.add('rowFlash');
  setTimeout(function () { el.classList.remove('rowFlash'); }, 1800);
}
window.addEventListener('hashchange', function () {
  route();
  var h = location.hash || '#/';
  if (h === '#/' || h === '#' || h === '#/liste') restorePos(0); else window.scrollTo(0, 0);
});
function updatePill() {
  var p = $('netPill'), on = navigator.onLine !== false, qa = Q && Q.generated_at;
  p.textContent = (on ? 'Online' : 'Offline') + (qa ? ' - Stand ' + ago(qa) : '');
  p.className = 'pill' + (on ? '' : ' warn');
}
var lastLoad = 0, loading = false;
function reload(manual) {
  if (loading) return; loading = true;
  var b = $('reloadBtn'); if (b) b.textContent = 'Lade...';
  loadData().then(function () { lastLoad = Date.now(); loading = false; if (manual || !/^#\/(liste|s\/)/.test(location.hash)) route(); else updatePill(); }, function (e) { loading = false; showErr('Laden fehlgeschlagen: ' + e.message); });
}
window.addEventListener('online', function () { reload(false); });
window.addEventListener('offline', updatePill);
// Akku schonen: kein Timer/Polling. Neu geladen wird nur beim Öffnen, beim Zurückholen in den Vordergrund und per Knopf.
document.addEventListener('visibilitychange', function () { touchLast(); if (document.visibilityState === 'visible') { if (Date.now() - lastLoad > 30 * 1000) reload(false); else updatePill(); } });
window.addEventListener('pageshow', function (e) { if (e.persisted && Date.now() - lastLoad > 30 * 1000) reload(false); });

/* ---------- Start ---------- */
initBaseline();
loadData().then(function () { lastLoad = Date.now(); route(); }, function (e) { showErr('Start fehlgeschlagen: ' + e.message); });
if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
  var hadCtrl = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', function () {
    // neue App-Version hat uebernommen: einmal neu laden (Schutz gegen Endlosschleife)
    if (!hadCtrl) return;
    var last = 0; try { last = +sessionStorage.getItem('ar.swReload') || 0; } catch (e) {}
    if (Date.now() - last < 30000) return;
    try { sessionStorage.setItem('ar.swReload', String(Date.now())); } catch (e) {}
    location.reload();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(function (reg) {
    try { reg.update(); } catch (e) {}
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') reg.update().catch(function () {}); });
  }).catch(function (e) { showErr('Offline-Modus nicht verfügbar: ' + e.message, 'warn'); });
}
/* ---------- Versionsprüfung: alte Home-Bildschirm-App selbst reparieren ---------- */
function verCheck() {
  if (!/^https?:$/.test(location.protocol)) return;
  fetch('version.json?t=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (v) {
    if (!v || !v.version || v.version === APP_VERSION) return;
    var k = 'ar.verfix.' + v.version; if (lsGet(k)) return;   // nur einmal pro Version
    lsSet(k, '1');
    var p = [];
    if (window.caches) p.push(caches.keys().then(function (ks) { return Promise.all(ks.map(function (x) { return caches.delete(x); })); }));
    if (navigator.serviceWorker) p.push(navigator.serviceWorker.getRegistrations().then(function (rs) { return Promise.all(rs.map(function (r) { return r.unregister(); })); }));
    Promise.all(p).catch(function () {}).then(function () { location.replace(location.pathname + '?v=' + encodeURIComponent(v.version) + location.hash); });
  }).catch(function () {});
}
verCheck();
document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') verCheck(); });
/* ---------- Fragen zur Aktie (Gemini + Google-Suche) ----------
   Schlüssel nur auf dem Gerät: eigener (ar.gkey) oder der Lehrerin (gleiche Herkunft ayoub971-prog.github.io). */
var ASK_MODELS = ['gemini-3.5-flash-lite', 'gemini-2.5-flash'];
var askMem = null, ASK_HIST = {}, ASK_TIMEOUT = +(lsGet('ar.askto') || 45000);
function lehrerinKey() { try { var v = localStorage.getItem('lehrerin.key'); return v ? JSON.parse(v) : ''; } catch (e) { return ''; } }
function askKeySrc() { return lsGet('ar.gkey') ? 'eigen' : (lehrerinKey() || askMem ? 'lehrerin' : ''); }
function askKey() { return lsGet('ar.gkey') || lehrerinKey() || askMem || ''; }
// Lehrerin speichert den Schlüssel zusätzlich in IndexedDB 'lehrerin-kv' (gleiche Herkunft)
(function () { try { var r = indexedDB.open('lehrerin-kv'); r.onupgradeneeded = function () { try { r.transaction.abort(); } catch (e) {} };
  r.onsuccess = function () { var d = r.result; try { if (!d.objectStoreNames.contains('kv')) { d.close(); return; } var g = d.transaction('kv').objectStore('kv').get('key'); g.onsuccess = function () { if (g.result) askMem = String(g.result); d.close(); }; } catch (e) { d.close(); } }; } catch (e) {} })();
function askHtml(s) {
  return '<div class="card" id="askCard" style="margin-bottom:80px;scroll-margin-top:12px"><div class="h" style="font-weight:700;color:var(--accent);letter-spacing:.06em;font-size:14px">🤖 KI FRAGEN ZU ' + esc(s.name.toUpperCase()) + '</div>' +
    '<p class="tiny" style="margin:4px 0 8px">Frag alles zu dieser Aktie, z. B. „Warum hat die Firma Probleme?“, „Was sagt UBS?“ oder „Was bedeutet das?“. Danach kannst du nachfragen („Warum?“, „Ich will mehr wissen“). Die KI sucht im Internet und nennt Quellen.</p><div id="askOut"></div>' +
    '<div style="display:flex;gap:8px"><input type="search" id="askIn" placeholder="Deine Frage …" autocomplete="off" style="flex:1"><button id="askMic" aria-label="Sprechen">🎤</button></div>' +
    '<p style="margin:8px 0 0"><button id="askGo" class="primary">Fragen</button> <button id="askSpeak" hidden>▶ Vorlesen</button></p><button id="askNew" class="small" hidden>Neues Gespräch</button></p><p class="tiny" id="askHint"></p></div>';
}
function askErr(e) {
  var st = e && e.status, m = (e && e.message) || '';
  if (m === 'TIMEOUT') return 'Gemini hat nach 45 Sekunden nicht geantwortet. Bitte nochmals versuchen (evtl. ist die Verbindung schwach).';
  if (m === 'NOKEY') return 'Es fehlt der Gemini-Schlüssel auf diesem iPhone. Tippe unten auf „Schlüssel eintragen“ und füge ihn einmal ein.';
  if (st === 429 || /quota|exhausted|rate/i.test(m)) return 'Gemini-Kontingent erschöpft (Fehler ' + (st || '429') + '). Das Gratis-Kontingent ist für den Moment aufgebraucht. Bitte später nochmals versuchen.';
  if (st === 400 && /api key|API_KEY/i.test(m) || st === 401 || st === 403 && /key|permission|denied/i.test(m)) return 'Der Gemini-Schlüssel wird abgelehnt (Fehler ' + st + '). Bitte „Schlüssel eintragen“ und einen gültigen Schlüssel einfügen.';
  if (!st) return 'Keine Verbindung zu Gemini (' + (m || 'Netzwerkfehler') + '). Bitte Internet prüfen und nochmals versuchen.';
  return 'Gemini meldet Fehler ' + st + ': ' + m.slice(0, 200);
}
function askNeedsKeyBtn(e) { var st = e && e.status, m = (e && e.message) || ''; return m === 'NOKEY' || st === 401 || (st === 400 && /api key|API_KEY/i.test(m)) || (st === 403 && /key|permission|denied/i.test(m)); }
// Gratis-Schlüssel: Google-Suche ist dort laut Google nicht verfügbar -> Fehler. Dann ohne Suche, mit den Meldungen der App.
function askSearchBlocked(e) { var st = e && e.status, m = (e && e.message) || ''; return st === 429 || /search|ground|tool|billing|quota|limit|paid|not supported|not available/i.test(m) && (st === 400 || st === 403 || st === 429); }
function askMaterial(sym) {
  var it = ((N && N.items) || []).filter(function (x) { return x.symbols && x.symbols.indexOf(sym) >= 0; }).slice(0, 40), out = [];
  for (var i = 0; i < it.length; i++) out.push({ n: i + 1, t: it[i].title_de || it[i].title, src: it[i].source || '', d: (it[i].published || '').slice(0, 10), uri: it[i].link });
  return out;
}
function askGemini(body) {
  var k = askKey(); if (!k) return Promise.reject(new Error('NOKEY'));
  var i = 0;
  function go() {
    var ac = null; try { ac = new AbortController(); } catch (e) {}
    var opt = { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': k }, body: JSON.stringify(body) }; if (ac) opt.signal = ac.signal;
    var tm, timeout = new Promise(function (_, rej) { tm = setTimeout(function () { try { ac && ac.abort(); } catch (e) {} var e = new Error('TIMEOUT'); rej(e); }, ASK_TIMEOUT); });
    return Promise.race([fetch('https://generativelanguage.googleapis.com/v1beta/models/' + ASK_MODELS[i] + ':generateContent', opt), timeout])
      .then(function (r) { clearTimeout(tm); return r; }, function (e) { clearTimeout(tm); if (e && e.name === 'AbortError') e = new Error('TIMEOUT'); throw e; })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) { var e = new Error((j.error && j.error.message) || ('HTTP ' + r.status)); e.status = r.status; throw e; } return j; }); })
      .catch(function (e) { if (i < ASK_MODELS.length - 1 && (e.status === 404 || (e.status === 400 && /model|tool|search/i.test(e.message)))) { i++; return go(); } throw e; });
  }
  return go();
}
function askGoKey() { location.hash = '#/liste'; setTimeout(function () { var g = $('gkIn'); if (g) { g.scrollIntoView({ block: 'center' }); g.focus(); } }, 400); }
function askLinkify(t) { return esc(t).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>'); }
function bindAsk(s) {
  if (!$('askGo')) return;
  if ($('askJump')) $('askJump').onclick = function () { $('askCard').scrollIntoView({ behavior: 'smooth', block: 'start' }); setTimeout(function () { $('askIn').focus(); }, 400); };
  var last = '';
  var hist = ASK_HIST[s.symbol] || (ASK_HIST[s.symbol] = []), busy = false, busyIv = null;
  function render() {
    var h = '';
    for (var i = 0; i < hist.length; i++) {
      var m = hist[i];
      if (m.err) { h += '<div style="margin:10px 0;padding:8px 12px;border-radius:12px;border:1px solid #7a3030;color:#ff9a96">⚠️ ' + esc(m.text) + (m.keyBtn ? '<br><button type="button" class="small primary askKeyB" style="margin-top:8px">Schlüssel eintragen</button>' : '') + '</div>'; continue; }
      if (m.role === 'user') h += '<div style="margin:10px 0 0 30px;padding:8px 12px;border-radius:14px;background:var(--panel2);text-align:right">' + esc(m.text) + '</div>';
      else {
        h += '<div style="margin:10px 0;line-height:1.5">' + askLinkify(m.text) + '</div>';
        if (m.src && m.src.length) { h += '<div class="tiny"><b>Quellen:</b>'; for (var k = 0; k < m.src.length && k < 8; k++) h += '<br>' + (/^\[/.test(m.src[k].title || '') ? '' : (k + 1) + '. ') + '<a href="' + esc(m.src[k].uri) + '" target="_blank" rel="noopener noreferrer">' + esc(m.src[k].title || m.src[k].uri) + '</a>'; h += '</div>'; }
      }
    }
    if (hist.length) h += '<p class="tiny">Antworten von Gemini. Bitte Quellen prüfen. Keine Anlageberatung.</p>';
    if (busy) h += '<div id="askBusy" style="margin:10px 0;color:var(--accent);font-weight:600">🤖 Denke nach … <span class="tiny" id="askBusyT"></span></div>';
    $('askOut').innerHTML = h; $('askNew').hidden = !hist.length;
    var kb = document.querySelectorAll('.askKeyB'); for (var q = 0; q < kb.length; q++) kb[q].onclick = askGoKey;
    if (hist.length || busy) { var kids = $('askOut').children, lastEl = kids[kids.length - 1]; if (busy) lastEl = $('askBusy'); else { for (var z = kids.length - 1; z >= 0; z--) if (!/tiny/.test(kids[z].className)) { lastEl = kids[z]; break; } } if (lastEl && lastEl.scrollIntoView) setTimeout(function () { try { lastEl.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { lastEl.scrollIntoView(); } }, 50); }
    var la = null; for (i = hist.length - 1; i >= 0; i--) if (hist[i].role === 'model' && !hist[i].err) { la = hist[i]; break; }
    last = la ? la.text : ''; $('askSpeak').hidden = !la;
  }
  render();
  $('askNew').onclick = function () { hist.length = 0; render(); $('askIn').focus(); };
  $('askGo').onclick = function () { try { askRun(); } catch (ex) { busy = false; clearInterval(busyIv); $('askGo').disabled = false; hist.push({ role: 'model', err: true, text: 'Interner Fehler: ' + (ex && ex.message || ex) }); render(); } };
  function askRun() {
    var qq = $('askIn').value.trim(); if (!qq) { $('askHint').textContent = 'Schreib oder sprich zuerst eine Frage.'; return; }
    if (!askKey()) { $('askHint').innerHTML = esc(askErr(new Error('NOKEY'))) + '<br><button type="button" id="askKeyBtn" class="small primary" style="margin-top:8px">Schlüssel eintragen</button>'; $('askKeyBtn').onclick = askGoKey; return; }
    hist.push({ role: 'user', text: qq }); $('askIn').value = ''; try { $('askIn').blur(); } catch (e) {}
    busy = true; var t0 = Date.now(); render(); $('askHint').textContent = ''; $('askGo').disabled = true;
    busyIv = setInterval(function () { var el = $('askBusyT'); if (el) el.textContent = Math.round((Date.now() - t0) / 1000) + ' s'; }, 1000);
    var today = new Date().toISOString().slice(0, 10);
    var sys = 'Heute ist ' + today + '. Du hilfst einem Privatanleger aus der Schweiz, die Aktie ' + s.name + ' (Kürzel ' + s.symbol + ') zu verstehen. Alle Fragen beziehen sich auf diese Firma, ausser er sagt etwas anderes. ' +
      'Nenne alle Geldbeträge nur in US-Dollar (andere Währungen umrechnen, gerundet). Suche für jede Antwort mit Google nach aktuellen, seriösen Quellen. Antworte auf Deutsch (Schweizer Rechtschreibung, kein ß), kurz, klar und einfach, wie ein guter Journalist: höchstens 6 kurze Sätze, schwierige Wörter kurz erklären. ' +
      'Nenne bei Fakten, wer es wann gesagt hat (mit Datum). Erfinde nichts: nur, was in den gefundenen Quellen steht. Bei Nachfragen wie „Warum?“ oder „Ich will mehr wissen“ beziehe dich auf das bisherige Gespräch. ' +
      'Wenn du nichts Verlässliches findest, schreibe genau: „Dazu habe ich keine verlässliche Quelle gefunden.“ Keine Kauf- oder Verkaufsempfehlung.';
    var contents = hist.filter(function (m) { return !m.err; }).slice(-12).map(function (m) { return { role: m.role, parts: [{ text: m.text }] }; });
    function show(txt, src, note) { busy = false; hist.push({ role: 'model', text: txt + (note ? '\n\n' + note : ''), src: src }); $('askHint').innerHTML = ''; render(); }
    function fail(e) { busy = false; hist.push({ role: 'model', err: true, text: askErr(e), keyBtn: askNeedsKeyBtn(e) }); render(); }
    function textOf(j) { var c = j.candidates && j.candidates[0]; return { c: c, txt: c && c.content && c.content.parts ? c.content.parts.map(function (p) { return p.text || ''; }).join('').trim() : '' }; }
    askGemini({ systemInstruction: { parts: [{ text: sys }] }, contents: contents, tools: [{ google_search: {} }], generationConfig: { temperature: 0.2, maxOutputTokens: 900 } })
      .then(function (j) {
        try {
        var r = textOf(j), gm = (r.c && r.c.groundingMetadata) || {}, ch = gm.groundingChunks || [], seen = {}, src = [];
        for (var i = 0; i < ch.length; i++) { var w = ch[i].web; if (w && w.uri && !seen[w.uri]) { seen[w.uri] = 1; src.push(w); } }
        if (!r.txt) return show('Dazu habe ich keine verlässliche Quelle gefunden.', []);
        show(r.txt, src, src.length ? '' : '(Hinweis: Gemini hat zu dieser Antwort keine Links mitgeliefert. Bitte mit Vorsicht lesen.)');
        } catch (ex) { fail(ex); }
      }, function (e) {
        try {
        if (!askSearchBlocked(e)) return fail(e);
        // Ohne Internetsuche: nur aus den gesammelten Meldungen der App antworten
        var mat = askMaterial(s.symbol);
        if (!mat.length) return fail(e);
        $('askHint').textContent = 'Internetsuche nicht verfügbar – ich antworte aus den Meldungen der App …';
        var sys2 = sys.replace(/Suche für jede Antwort mit Google[^.]*\./, '') + ' Du hast KEINE Internetsuche. Nutze NUR die nummerierten MELDUNGEN unten und setze nach jeder Aussage die Nummer in eckigen Klammern, z. B. [3]. Steht die Antwort nicht in den Meldungen, schreibe genau: „Dazu habe ich in den Meldungen der App nichts gefunden.“\n\nMELDUNGEN:\n' +
          mat.map(function (m) { return '[' + m.n + '] ' + m.d + ' – ' + m.src + ': ' + m.t; }).join('\n');
        return askGemini({ systemInstruction: { parts: [{ text: sys2 }] }, contents: contents, generationConfig: { temperature: 0.2, maxOutputTokens: 900 } }).then(function (j) {
          var r = textOf(j), used = {}, src = [];
          (r.txt.match(/\[(\d{1,2})\]/g) || []).forEach(function (x) { var n = +x.replace(/\D/g, ''); if (mat[n - 1] && !used[n]) { used[n] = 1; src.push({ uri: mat[n - 1].uri, title: '[' + n + '] ' + mat[n - 1].src + ', ' + mat[n - 1].d + ': ' + mat[n - 1].t }); } });
          show(r.txt || 'Dazu habe ich in den Meldungen der App nichts gefunden.', src, '(Ohne Internetsuche: Mit dem Gratis-Schlüssel erlaubt Google keine Suche, darum stammt die Antwort nur aus den Meldungen, die die App gesammelt hat.)');
        }, fail);
        } catch (ex) { fail(ex); }
      })
      .then(null, function (ex) { fail(ex); })
      .then(function () { busy = false; clearInterval(busyIv); var g = $('askGo'); if (g) g.disabled = false; if ($('askBusy')) render(); });
  }
  $('askIn').onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); $('askGo').onclick(); } };
  $('askSpeak').onclick = function () {
    var ss = window.speechSynthesis; if (!ss) return;
    if (ss.speaking) { ss.cancel(); $('askSpeak').textContent = '▶ Vorlesen'; return; }
    try { if (P.playing) { P.playing = false; plStopSpeech(); plSave(); plUI(); } } catch (e) {}
    var u = new SpeechSynthesisUtterance(last.replace(/\*\*/g, '')); u.lang = 'de-CH'; var v = pickVoice(); if (v) { u.voice = v; u.lang = v.lang; }
    u.onend = u.onerror = function () { $('askSpeak') && ($('askSpeak').textContent = '▶ Vorlesen'); };
    ss.cancel(); ss.speak(u); $('askSpeak').textContent = '■ Stop';
  };
  var mr = null, recog = null;
  $('askMic').onclick = function () {
    var btn = $('askMic');
    if (mr && mr.state === 'recording') { mr.stop(); return; }
    if (recog) { recog.stop(); return; }
    var IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SR && !IOS) {
      recog = new SR(); recog.lang = 'de-CH'; recog.interimResults = true;
      recog.onresult = function (e) { var t = ''; for (var i = 0; i < e.results.length; i++) t += e.results[i][0].transcript; $('askIn').value = t; };
      recog.onend = function () { recog = null; btn.textContent = '🎤'; if ($('askIn').value.trim()) $('askGo').onclick(); };
      recog.onerror = function (e) { $('askHint').textContent = 'Spracheingabe ging nicht (' + e.error + '). Du kannst auch tippen.'; };
      recog.start(); btn.textContent = '⏹'; $('askHint').textContent = 'Ich höre zu …'; return;
    }
    if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder)) { $('askHint').textContent = 'Tippe auf das 🎤 der iPhone-Tastatur.'; return; }
    if (!askKey()) { $('askHint').textContent = askErr(new Error('NOKEY')); return; }
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      var type = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].filter(function (t) { return MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t); })[0] || '';
      mr = type ? new MediaRecorder(stream, { mimeType: type }) : new MediaRecorder(stream); var parts = [];
      mr.ondataavailable = function (e) { if (e.data && e.data.size) parts.push(e.data); };
      mr.onstop = function () {
        stream.getTracks().forEach(function (t) { t.stop(); }); btn.textContent = '🎤';
        var mime = (mr.mimeType || type || 'audio/mp4').split(';')[0], blob = new Blob(parts, { type: mime }); mr = null;
        if (blob.size < 800) { $('askHint').textContent = 'Ich habe nichts gehört.'; return; }
        $('askHint').textContent = 'Wird erkannt …';
        var fr = new FileReader(); fr.onload = function () {
          askGemini({ contents: [{ role: 'user', parts: [{ inlineData: { mimeType: mime, data: String(fr.result).split(',')[1] } }, { text: 'Schreib genau auf, was in dieser Aufnahme auf Deutsch (evtl. Schweizerdeutsch) gesagt wird, in Hochdeutsch. Gib NUR den Text zurück. Wenn nichts Verständliches gesagt wird, gib „-“ zurück.' }] }], generationConfig: { temperature: 0, maxOutputTokens: 200 } })
            .then(function (j) { var t = ((j.candidates && j.candidates[0] && j.candidates[0].content.parts[0].text) || '').trim().replace(/^["„“]|["“”]$/g, ''); if (!t || t === '-') { $('askHint').textContent = 'Ich habe dich nicht verstanden. Nochmals?'; return; } $('askIn').value = t; $('askGo').onclick(); }, function (e) { $('askHint').textContent = askErr(e); });
        }; fr.readAsDataURL(blob);
      };
      mr.start(250); btn.textContent = '⏹'; $('askHint').textContent = 'Ich höre zu … (zum Beenden ⏹ antippen)';
      setTimeout(function () { if (mr && mr.state === 'recording') mr.stop(); }, 20000);
    }, function () { $('askHint').textContent = 'Das Mikrofon ist nicht erlaubt. Bitte in den iPhone-Einstellungen › Safari › Mikrofon erlauben.'; });
  };
}

/* ===== Podcast: alle Aktien am Stück (data/podcast.json), Segment für Segment ===== */
var POD = { doc: null, segs: [], i: 0, sents: [], si: 0, t: 0, playing: false, tok: 0, el: null, gen: null };
function podLoad() {
  return getJSON('data/podcast.json').then(function (d) { LAT.pod = d; if (SNAPWANT.pod || !POD.doc) { POD.doc = d; POD.segs = []; SNAPWANT.pod = false; } }, function () {});
}
function podNewReady() { return !!(LAT.pod && POD.doc && LAT.pod.generated_at && LAT.pod.generated_at !== POD.doc.generated_at); }
function podPreload() {
  for (var j = POD.i + 1; j < POD.segs.length; j++) if (POD.segs[j].audio) {
    var src = audSrc(POD.segs[j].audio);
    if (!POD.pre || POD.pre.dataset.src !== src) { POD.pre = new Audio(); POD.pre.preload = 'auto'; POD.pre.muted = true; POD.pre.src = src; POD.pre.dataset.src = src; try { POD.pre.load(); } catch (e) {} }
    return;
  }
}
function podBuild() {
  var d = POD.doc || {}, map = {}, segs = [], l = orderedList(), i;
  (d.segments || []).forEach(function (x) { map[x.symbol] = x; });
  for (i = 0; i < l.length; i++) {
    var s = l[i], x = map[s.symbol], sp = speechFor(s.symbol, s);
    var text = x ? x.text : (sp.ai ? (sp.text.toLowerCase().indexOf(s.name.toLowerCase()) === 0 ? sp.text : s.name + ': ' + sp.text) : null);
    if (!text) continue;
    if (POD.sel && POD.sel.indexOf(s.symbol) < 0) continue;
    var au = audioFor(s.symbol, sp);
    segs.push({ sym: s.symbol, name: s.name, text: text, audio: (x && au) ? au : null });
  }
  var n = segs.length;
  POD.off = POD.sel ? 0 : 1; POD.tail = POD.sel ? 0 : 1;
  if (POD.sel) { POD.segs = segs = segs.filter(function (x) { return x.audio; }); POD.gen = 'sel|' + (d.generated_at || '') + '|' + segs.map(function (x) { return x.sym; }).join(','); return; }   // Auswahl: nur MP3-Abschnitte, ohne Intro/Outro
  segs.unshift({ sym: '_intro', name: 'Einleitung', audio: d.intro ? d.intro_audio || null : null, text: d.intro || ('Willkommen beim Aktien-Radar. Heute geht es um ' + n + ' Aktien aus deiner Liste. Alles stammt aus den gesammelten Meldungen. Keine Anlageberatung.') });
  segs.push({ sym: '_outro', name: 'Schluss', audio: d.outro ? d.outro_audio || null : null, text: d.outro || 'Das war der Aktien-Radar-Überblick. Keine Anlageberatung.' });
  segs = segs.filter(function (x) { return x.audio; }); POD.off = segs[0] && segs[0].sym === '_intro' ? 1 : 0; POD.tail = segs.length && segs[segs.length - 1].sym === '_outro' ? 1 : 0;
  POD.segs = segs; POD.gen = (d.generated_at || '') + '|' + segs.map(function (x) { return x.sym; }).join(',');
}
function podKey() { return POD.sel ? 'ar.pod.sel' : 'ar.pod'; }
function podSave() { var g = POD.segs[POD.i]; lsSet(podKey(), JSON.stringify({ gen: POD.gen, doc: (POD.doc && POD.doc.generated_at) || '', sym: g && g.sym, h: g && hashStr(g.text + (g.audio ? g.audio.hash : '')), si: POD.si, t: POD.t })); }
function podRestore() {
  var o = null; try { o = JSON.parse(lsGet(podKey()) || 'null'); } catch (e) {}
  POD.i = 0; POD.si = 0; POD.t = 0;
  if (!o) return;
  // Nur weitermachen, wenn es derselbe Podcast ist und er mitten drin war; sonst von vorn.
  if (!POD.doc || o.doc !== POD.doc.generated_at) return;
  var last = -1; for (var k = 0; k < POD.segs.length; k++) if (POD.segs[k].sym === o.sym) last = k;
  if (last < 0 || last >= POD.segs.length - 1 - (POD.tail || 0)) return;   // letzte Aktie oder Schluss: neu beginnen
  if (POD.sel && o.gen !== POD.gen) return;
  for (var i = 0; i < POD.segs.length; i++) if (POD.segs[i].sym === o.sym) { POD.i = i; var g = POD.segs[i]; if (o.h === hashStr(g.text + (g.audio ? g.audio.hash : ''))) { POD.si = o.si || 0; POD.t = o.t || 0; } }
}
function podUI() {
  var b = $('podBtn'); if (b) b.textContent = POD.sel ? '🎙 Ganzer Podcast' : POD.playing ? '❚❚ Podcast pausieren' : ((POD.i > 0 || POD.si > 0 || POD.t > 0) ? '🎙 Podcast fortsetzen' : '🎙 Podcast starten');
  var c = $('podCtl'); if (!c) return;
  var seg = POD.segs[POD.i];
  c.hidden = !POD.segs.length || (!POD.sel && !POD.playing && POD.i === 0 && POD.si === 0 && !POD.t);
  if ($('podNow')) $('podNow').textContent = seg ? 'Jetzt: ' + seg.name + (POD.sel ? ' · ' + podPos() + ' / ' + podTotal() + ' (Auswahl)' : '') : '';
  if ($('podInfo')) $('podInfo').textContent = seg ? (podPos() + ' / ' + podTotal() + (POD.sel ? ' (Auswahl) · ' : ' Aktien · ') + (seg.audio ? engName(seg.audio) : 'noch kein Audio')) : '';
  if ($('podPP')) $('podPP').textContent = POD.playing ? '❚❚' : '▶';
  if ($('podNewHint')) $('podNewHint').hidden = !podNewReady();
  var dv = POD.doc && POD.doc.generated_at ? new Date(POD.doc.generated_at).toLocaleString('de-CH', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  if ($('podVer')) $('podVer').textContent = dv ? 'Podcast vom ' + dv : '';
  var ps = $('podStartNote'); if (ps) ps.textContent = dv ? 'Podcast vom ' + dv + ((POD.i > 0 || POD.si > 0 || POD.t > 0) ? ' · bei ' + (POD.segs[POD.i] ? POD.segs[POD.i].name : '') : '') : '';
}
function podTotal() { return POD.segs.length - (POD.off || 0) - (POD.tail || 0); }
function podPos() { return Math.max(1, Math.min(POD.i - (POD.off || 0) + 1, podTotal())); }
function podMeta() {
  if (!('mediaSession' in navigator)) return;
  var seg = POD.segs[POD.i];
  try {
    navigator.mediaSession.metadata = new MediaMetadata({ title: 'Jetzt: ' + (seg ? seg.name : ''), artist: POD.sel ? 'Aktien-Radar · Auswahl ' + podPos() + '/' + podTotal() : 'Aktien-Radar Podcast', album: 'Zusammenfassung' });
    navigator.mediaSession.playbackState = POD.playing ? 'playing' : 'paused';
    navigator.mediaSession.setActionHandler('play', function () { if (!POD.playing) podPlay(); });
    navigator.mediaSession.setActionHandler('pause', function () { podPause(); });
    try { navigator.mediaSession.setActionHandler('stop', function () { podPause(); }); } catch (e) {}
    navigator.mediaSession.setActionHandler('previoustrack', function () { podJump(-1); });
    navigator.mediaSession.setActionHandler('nexttrack', function () { podJump(1); });
  } catch (e) {}
}
function podHalt() { POD.tok++; try { if (POD.el) POD.el.pause(); } catch (e) {} try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (e) {} }
function podNext() { POD.i++; POD.si = 0; POD.t = 0; if (POD.i >= POD.segs.length) { POD.playing = false; POD.i = 0; podSave(); podUI(); podMeta(); return; } podSave(); podRun(); }
/* ===== v35: eine durchgehende MP3 pro Wiedergabeliste (läuft auch bei gesperrtem Bildschirm) ===== */
var CATS = {}, CATP = {}, CATK = [];
var BR1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], BR2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
function mp3Frames(buf) {   // MP3-Rahmen ohne ID3/Xing-Kopf, dazu exakte Dauer
  var b = new Uint8Array(buf), p = 0, n = b.length, out = [], dur = 0, start = -1, first = true;
  if (n > 10 && b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) p = 10 + ((b[6] & 127) << 21 | (b[7] & 127) << 14 | (b[8] & 127) << 7 | (b[9] & 127)) + ((b[5] & 16) ? 10 : 0);
  function cut() { if (start >= 0) { out.push(b.subarray(start, p)); start = -1; } }
  while (p + 4 <= n) {
    if (b[p] !== 0xFF || (b[p + 1] & 0xE0) !== 0xE0) { cut(); p++; continue; }
    var ver = (b[p + 1] >> 3) & 3, lay = (b[p + 1] >> 1) & 3, bri = b[p + 2] >> 4, sri = (b[p + 2] >> 2) & 3, pad = (b[p + 2] >> 1) & 1;
    if (lay !== 1 || ver === 1 || bri === 0 || bri === 15 || sri === 3) { cut(); p++; continue; }
    var m1 = ver === 3, br = (m1 ? BR1 : BR2)[bri] * 1000, sr = [44100, 48000, 32000][sri] / (m1 ? 1 : (ver === 2 ? 2 : 4));
    var len = Math.floor((m1 ? 144 : 72) * br / sr) + pad; if (len < 8 || p + len > n) break;
    if (first) {
      first = false; var mono = (b[p + 3] >> 6) === 3, q = p + 4 + (m1 ? (mono ? 17 : 32) : (mono ? 9 : 17));
      var tag = String.fromCharCode(b[q], b[q + 1], b[q + 2], b[q + 3]), vb = String.fromCharCode(b[p + 36], b[p + 37], b[p + 38], b[p + 39]);
      if (tag === 'Xing' || tag === 'Info' || vb === 'VBRI') { cut(); p += len; continue; }
    }
    if (start < 0) start = p;
    dur += (m1 ? 1152 : 576) / sr; p += len;
  }
  cut();
  return { parts: out, dur: dur };
}
function catBuild(key, urls) {
  if (CATS[key]) return Promise.resolve(CATS[key]);
  if (CATP[key]) return CATP[key];
  CATP[key] = Promise.all(urls.map(function (u) {
    if (!u) return null;
    return fetch(u).then(function (r) { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }).then(mp3Frames, function () { return null; });
  })).then(function (fr) {
    var parts = [], offs = [], durs = [], t = 0;
    fr.forEach(function (f) { offs.push(t); var d = f && f.dur > 0.2 ? f.dur : 0; durs.push(d); if (d) { parts = parts.concat(f.parts); t += d; } });
    var c = { url: URL.createObjectURL(new Blob(parts, { type: 'audio/mpeg' })), offs: offs, durs: durs, total: t };
    CATS[key] = c; CATK.push(key); delete CATP[key];
    while (CATK.length > 3) { var old = CATK.shift(); if (CATS[old] && (!POD.el || POD.el.dataset.src !== CATS[old].url)) { try { URL.revokeObjectURL(CATS[old].url); } catch (e) {} delete CATS[old]; } else CATK.push(old), CATK.length > 6 && CATK.shift(); }
    return c;
  }, function (e) { delete CATP[key]; throw e; });
  return CATP[key];
}
function catIdx(c, ct) { var j = c.offs.length - 1; while (j > 0 && (c.offs[j] > ct + 0.05 || !c.durs[j])) j--; return j; }
// o: owner, segs, src(audio), i, t, ok(), pos(j,t), next(), end(), blocked(), curI()
function catRun(o) {
  if (!POD.el) { POD.el = new Audio(); POD.el.crossOrigin = 'anonymous'; POD.el.preload = 'auto'; }
  var a = POD.el; a.dataset.owner = o.owner;
  var urls = o.segs.map(function (s) { return s.audio ? o.src(s.audio) : null; }), key = o.owner + '|' + urls.join('|'), c = CATS[key];
  function whole() {
    if (!c.durs[o.i]) { var j = o.i; while (j < c.durs.length && !c.durs[j]) j++; if (j >= c.durs.length) return o.end(); o.i = j; o.t = 0; }
    var target = c.offs[o.i] + Math.min(o.t || 0, Math.max(0, c.durs[o.i] - 0.5));
    if (a.dataset.src !== c.url) { a.src = c.url; a.dataset.src = c.url; }
    var seek = function () { try { if (Math.abs(a.currentTime - target) > 0.4) a.currentTime = target; } catch (e) {} };
    a.onloadedmetadata = seek;
    a.ontimeupdate = function () { if (!o.ok()) return; var ct = a.currentTime, j = catIdx(c, ct); o.pos(j, Math.max(0, ct - c.offs[j])); };
    a.onended = function () { if (o.ok()) o.end(); };
    a.onerror = function () { if (!o.ok()) return; delete CATS[key]; o.blocked(); };
    seek(); applyRate(a); var pr = a.play(); if (pr && pr.catch) pr.catch(function () { if (o.ok()) o.blocked(); });
    o.pos(o.i, o.t || 0);
  }
  if (c) return whole();
  var seg = o.segs[o.i]; if (!seg || !seg.audio) return o.next();
  var src = urls[o.i], t0 = o.t || 0;
  if (a.dataset.src !== src) { a.src = src; a.dataset.src = src; }
  var seek = function () { try { if (Math.abs(a.currentTime - t0) > 1) a.currentTime = t0; } catch (e) {} };
  a.onloadedmetadata = seek;
  a.ontimeupdate = function () { if (o.ok()) o.pos(o.i, a.currentTime); };
  a.onended = function () { if (o.ok()) o.next(); };
  a.onerror = function () { if (o.ok()) { seg.audio = null; o.next(); } };
  seek(); applyRate(a); var pr = a.play(); if (pr && pr.catch) pr.catch(function () { if (o.ok()) o.blocked(); });
  catBuild(key, urls).then(function (cc) {
    if (!o.ok() || a.dataset.owner !== o.owner || a.paused || a.dataset.src !== src) return;
    c = cc; o.i = o.curI(); o.t = a.currentTime; whole();
  }, function () {});
}
function catSaver(save) { var last = 0; return function () { var n = Date.now(); if (n - last > 2000) { last = n; save(); } }; }
var podSv = catSaver(function () { podSave(); });
function podRun() {
  var seg = POD.segs[POD.i], tok = ++POD.tok; if (!seg) return;
  podUI(); podMeta();
  catRun({ owner: 'pod', segs: POD.segs, src: audSrc, i: POD.i, t: POD.t, ok: function () { return tok === POD.tok && POD.playing; },
    pos: function (j, t) { if (j !== POD.i) { POD.i = j; POD.si = 0; POD.t = t; podSave(); podUI(); podMeta(); } POD.t = t; podSv(); },
    next: function () { podNext(); }, end: function () { POD.playing = false; POD.i = 0; POD.t = 0; podSave(); podUI(); podMeta(); },
    blocked: function () { POD.playing = false; podUI(); podMeta(); }, curI: function () { return POD.i; } });
}
function podPlay() {
  if (!POD.segs.length) podBuild();
  if (P.playing) { plStopSpeech(); P.playing = false; try { plSave(); plUI(); } catch (e) {} }
  POD.playing = true; podRun();
}
function podPause() { if (!POD.playing) return; var g = POD.segs[POD.i]; POD.playing = false; podHalt(); podSave(); podUI(); podMeta(); }
function podJump(d) {
  var was = POD.playing; podHalt();
  POD.i = Math.max(0, Math.min(POD.segs.length - 1, POD.i + d)); POD.si = 0; POD.t = 0; podSave();
  if (was) { POD.playing = true; podRun(); } else { podUI(); podMeta(); }
}
function podHtml() {
  return '<button type="button" id="podBtn" class="podBtn">🎙 Podcast starten</button><div id="podStartNote" class="tiny" style="margin:-4px 0 8px;text-align:center"></div>' +
    '<div id="podCtl" class="podCtl" hidden><div><b id="podNow"></b> <span id="podInfo" class="tiny"></span></div>' +
    '<div id="podNewHint" class="tiny" hidden>🆕 Neuer Podcast bereit, wird beim nächsten Öffnen geladen.</div><div id="podVer" class="tiny"></div><div class="podRow"><button type="button" id="podPrev" aria-label="Vorherige Aktie">⏮</button><button type="button" id="podPP" class="primary" aria-label="Play/Pause">▶</button><button type="button" id="podNext" aria-label="Nächste Aktie">⏭</button></div><button type="button" id="podRestart" class="small" style="margin-top:6px">↺ Von vorn</button>' + rateHtml() + '</div>' +
    '<button type="button" class="txtBtn" data-txt="pod">📄 Als Text / PDF</button>';
}
function bindPod() {
  if (!$('podBtn')) return;
  if (!POD.playing) { podBuild(); podRestore(); }
  $('podBtn').onclick = function () {
    if (POD.sel) { podHalt(); POD.playing = false; POD.sel = null; podBuild(); podRestore(); return podPlay(); }   // zurück zum ganzen Podcast
    POD.playing ? podPause() : podPlay();
  };
  $('podPP').onclick = function () { POD.playing ? podPause() : podPlay(); };
  $('podPrev').onclick = function () { podJump(-1); };
  $('podNext').onclick = function () { podJump(1); };
  $('podRestart').onclick = function () { var was = POD.playing; podHalt(); POD.i = 0; POD.si = 0; POD.t = 0; podSave(); if (was) { POD.playing = true; podRun(); } else { podUI(); podMeta(); } };
  podUI();
}
/* ===== Tempo (alle Audios) ===== */
var RATE = (function () { var r = parseFloat(lsGet('ar.rate')); return r >= 0.75 && r <= 2 ? r : 1; })();
function applyRate(el) { if (!el) return; try { el.preservesPitch = true; el.webkitPreservesPitch = true; el.defaultPlaybackRate = RATE; el.playbackRate = RATE; } catch (e) {} }
function speechRate() { return Math.min(2, 0.95 * RATE); }
function rateFmt(r) { return (Math.round(r * 100) / 100).toString().replace('.', ',') + '×'; }
function setRate(r) {
  RATE = Math.max(0.75, Math.min(2, Math.round(r * 20) / 20)); lsSet('ar.rate', String(RATE));
  applyRate(AEL); applyRate(POD.el); pxSync();
  var sl = document.querySelectorAll('.rateSl'), vl = document.querySelectorAll('.rateV'), i;
  for (i = 0; i < sl.length; i++) sl[i].value = RATE;
  for (i = 0; i < vl.length; i++) vl[i].textContent = rateFmt(RATE);
}
function rateHtml() {   // v37: grosser Player (Play/Pause, Fortschritt, ±15 s, Tempo, Höhen/Tiefen)
  var q = [0.75, 1, 1.25, 1.5, 1.75, 2];
  return '<div class="px"><button type="button" class="pxPP" aria-label="Play/Pause">▶</button>' +
    '<div class="pxBar"><span class="pxCur">00:00</span><input type="range" class="pxSeek" min="0" max="1000" step="1" value="0" aria-label="Position"><span class="pxDur">00:00</span></div>' +
    '<div class="pxSkip"><button type="button" class="pxB" data-skip="-15">⏪ 15 s</button><button type="button" class="pxF" data-skip="15">15 s ⏩</button></div>' +
    '<div class="rate"><div class="pxLbl">🎚️ Tempo</div><div class="rateV pxBig">' + rateFmt(RATE) + '</div>' +
    '<input type="range" class="rateSl" min="0.75" max="2" step="0.05" value="' + RATE + '" aria-label="Tempo">' +
    '<div class="rateQ">' + q.map(function (r) { return '<button type="button" data-rate="' + r + '"' + (Math.abs(r - RATE) < 0.01 ? ' class="on"' : '') + '>' + rateFmt(r) + '</button>'; }).join('') + '</div></div>' +
    ['hi', 'lo'].map(function (k) { return '<div class="pxEq"><div class="pxEqT"><span>🔉 ' + (k === 'hi' ? 'Höhen' : 'Tiefen') + '</span><b class="eqV" data-eqv="' + k + '">' + eqFmt(EQ[k]) + '</b></div><input type="range" class="eqSl" data-eq="' + k + '" min="-12" max="12" step="1" value="' + EQ[k] + '" aria-label="' + (k === 'hi' ? 'Höhen' : 'Tiefen') + '"></div>'; }).join('') +
    '<button type="button" class="pxReset">Klang zurücksetzen</button><div class="pxNote tiny"></div></div>';
}
/* ===== v37 Klang: Höhen/Tiefen via Web Audio (nur wenn ≠ 0 dB), Sperrbildschirm-sicher ===== */
var EQ = (function () { var o = { hi: 0, lo: 0 }; try { var j = JSON.parse(lsGet('ar.eq') || '{}'); ['hi', 'lo'].forEach(function (k) { var v = parseInt(j[k], 10); if (v >= -12 && v <= 12) o[k] = v; }); } catch (e) {} return o; })();
var IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
var AX = null, AXN = [];   // AudioContext + [{el, hi, lo}]
function eqFmt(v) { return (v > 0 ? '+' : '') + v + ' dB'; }
function eqOn() { return EQ.hi !== 0 || EQ.lo !== 0; }
function eqWire(el) {   // erst verbinden, wenn wirklich EQ gewünscht (sonst bleibt reines <audio> = sicher im Hintergrund)
  if (!el || !eqOn()) return null;
  for (var i = 0; i < AXN.length; i++) if (AXN[i].el === el) return AXN[i];
  try {
    var C = window.AudioContext || window.webkitAudioContext; if (!C) return null;
    if (!AX) AX = new C();
    var src = AX.createMediaElementSource(el), hi = AX.createBiquadFilter(), lo = AX.createBiquadFilter();
    hi.type = 'highshelf'; hi.frequency.value = 3000; lo.type = 'lowshelf'; lo.frequency.value = 250;
    src.connect(lo); lo.connect(hi); hi.connect(AX.destination);
    var n = { el: el, hi: hi, lo: lo }; AXN.push(n); eqApply(); return n;
  } catch (e) { return null; }
}
function eqVis() { return !document.hidden; }
function eqApply() {   // iOS: im Hintergrund flach (Filter 0 dB) + Kontext wach halten; sonst Werte anwenden
  var flat = IOS && !eqVis();
  AXN.forEach(function (n) { try { n.hi.gain.value = flat ? 0 : EQ.hi; n.lo.gain.value = flat ? 0 : EQ.lo; } catch (e) {} });
  if (AX && AX.state !== 'running') { try { AX.resume(); } catch (e) {} }
}
function eqSet(k, v) {
  EQ[k] = Math.max(-12, Math.min(12, Math.round(v))); lsSet('ar.eq', JSON.stringify(EQ));
  if (eqOn()) { eqWire(AEL); eqWire(POD.el); }
  eqApply(); pxSync();
}
document.addEventListener('visibilitychange', eqApply);
if (window.addEventListener) window.addEventListener('pageshow', eqApply);
function pxEl() {   // aktives Audio: das spielende, sonst zuletzt benutzte
  var c = [POD.el, AEL].filter(Boolean), i;
  for (i = 0; i < c.length; i++) if (!c[i].paused) return c[i];
  return PXL || c[0] || null;
}
var PXL = null;
document.addEventListener('play', function (e) { if (e.target && e.target.tagName === 'AUDIO' || e.target instanceof Audio) { PXL = e.target; if (eqOn()) eqWire(e.target); eqApply(); } }, true);
function pxT(t) { if (!isFinite(t) || t < 0) t = 0; t = Math.floor(t); var h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = t % 60; return (h ? h + ':' : '') + (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s; }
var PXDRAG = false;
function pxSync() {
  var a = pxEl(), d = a && isFinite(a.duration) ? a.duration : 0, ct = a ? a.currentTime : 0, play = a && !a.paused;
  var ss = window.speechSynthesis; if (!play && ss && ss.speaking && !ss.paused) play = true;
  var px = document.querySelectorAll('.px'), i;
  for (i = 0; i < px.length; i++) {
    var p = px[i], pp = p.querySelector('.pxPP'); pp.textContent = play ? '❚❚' : '▶'; pp.classList.toggle('on', !!play);
    p.querySelector('.pxCur').textContent = pxT(ct); p.querySelector('.pxDur').textContent = pxT(d);
    if (!PXDRAG) p.querySelector('.pxSeek').value = d ? Math.round(ct / d * 1000) : 0;
    p.querySelector('.pxSeek').style.setProperty('--p', (d ? ct / d * 100 : 0) + '%');
    var qb = p.querySelectorAll('[data-rate]'); for (var j = 0; j < qb.length; j++) qb[j].classList.toggle('on', Math.abs(parseFloat(qb[j].getAttribute('data-rate')) - RATE) < 0.01);
    ['hi', 'lo'].forEach(function (k) { var s = p.querySelector('[data-eq="' + k + '"]'); if (document.activeElement !== s) s.value = EQ[k]; p.querySelector('[data-eqv="' + k + '"]').textContent = eqFmt(EQ[k]); });
    p.querySelector('.pxNote').textContent = eqOn() && IOS ? 'Hinweis iPhone: Höhen/Tiefen wirken bei offenem Bildschirm; gesperrt läuft die Sendung normal weiter.' : '';
  }
}
setInterval(pxSync, 500);
function pxMainBtn(p) {   // vorhandenen Play/Pause-Knopf des Players benutzen (Logik bleibt unverändert)
  var box = p.closest('.podCtl, .player') || document;
  var ids = ['snPP', 'podPP', 'entPP', 'plPause', 'plPlay'];
  for (var i = 0; i < ids.length; i++) { var b = box.querySelector('#' + ids[i]); if (b && !b.hidden) return b; }
  return null;
}
document.addEventListener('click', function (e) {
  var t = e.target.closest && e.target.closest('.px button'); if (!t) return;
  var p = t.closest('.px'), a = pxEl();
  if (t.classList.contains('pxPP')) { var b = pxMainBtn(p); if (b) b.click(); setTimeout(pxSync, 150); return; }
  if (t.hasAttribute('data-skip')) { if (a && isFinite(a.duration)) { try { a.currentTime = Math.max(0, Math.min(a.duration - 0.5, a.currentTime + parseFloat(t.getAttribute('data-skip')))); } catch (x) {} } pxSync(); return; }
  if (t.classList.contains('pxReset')) { EQ.hi = 0; EQ.lo = 0; lsSet('ar.eq', JSON.stringify(EQ)); eqApply(); pxSync(); return; }
});
document.addEventListener('input', function (e) {
  var t = e.target; if (!t.classList) return;
  if (t.classList.contains('eqSl')) return eqSet(t.getAttribute('data-eq'), parseFloat(t.value));
  if (t.classList.contains('pxSeek')) { PXDRAG = true; var a = pxEl(); if (a && isFinite(a.duration)) t.parentNode.querySelector('.pxCur').textContent = pxT(t.value / 1000 * a.duration); }
});
document.addEventListener('change', function (e) {
  var t = e.target; if (!t.classList || !t.classList.contains('pxSeek')) return;
  PXDRAG = false; var a = pxEl(); if (a && isFinite(a.duration)) { try { a.currentTime = t.value / 1000 * a.duration; } catch (x) {} } pxSync();
});
document.addEventListener('input', function (e) { if (e.target.classList && e.target.classList.contains('rateSl')) setRate(parseFloat(e.target.value)); });
document.addEventListener('click', function (e) {
  var b = e.target.closest && e.target.closest('[data-rate]'); if (b) { setRate(parseFloat(b.getAttribute('data-rate'))); return; }
  var t = e.target.closest && e.target.closest('[data-txt]'); if (t) { txtMenu(t.getAttribute('data-txt')); }
});
/* ===== Als Text / PDF ===== */
function txtDoc(what) {
  if (what === 'pod') {
    if (!POD.segs.length) podBuild();
    return { title: 'Aktien-Radar Podcast', parts: POD.segs.map(function (g) { return { h: g.name, t: g.text }; }) };
  }
  var s = null, l = stockList(); for (var i = 0; i < l.length; i++) if (l[i].symbol === what) s = l[i];
  return { title: (s ? s.name : what) + ' – Aktien-Radar', parts: [{ h: s ? s.name + ' (' + what + ')' : what, t: speechFor(what, s).text }].concat(extraParts(what, aiOf(what))) };
}
function txtPlain(d) { return d.title + '\n\n' + d.parts.map(function (p) { return p.h + '\n' + p.t; }).join('\n\n'); }
function ovl(html) {
  var o = document.createElement('div'); o.className = 'ovl'; o.innerHTML = '<div class="ovlIn">' + html + '</div>';
  o.addEventListener('click', function (e) { if (e.target === o || (e.target.closest && e.target.closest('.ovlX'))) o.remove(); });
  document.body.appendChild(o); return o;
}
function txtMenu(what) {
  var o = ovl('<h3 style="margin-top:0">📄 Als Text / PDF</h3><button type="button" class="primary big" id="txShow">Text anzeigen</button><button type="button" class="big" id="txPdf">PDF speichern</button><button type="button" class="ovlX big">Abbrechen</button><p class="tiny" id="txMsg"></p>');
  o.querySelector('#txShow').onclick = function () { o.remove(); txtShow(what); };
  o.querySelector('#txPdf').onclick = function () { o.querySelector('#txMsg').textContent = 'PDF wird erstellt …'; txtPdf(what).then(function (m) { o.querySelector('#txMsg').textContent = m || ''; if (!m) o.remove(); }); };
}
function txtShow(what) {
  var d = txtDoc(what), h = '<button type="button" class="primary big" id="txCopy">📋 Alles kopieren</button><p class="tiny" id="txOk"></p><h2>' + esc(d.title) + '</h2>';
  d.parts.forEach(function (p) { h += '<h3>' + esc(p.h) + '</h3><p class="txP">' + esc(p.t) + '</p>'; });
  h += '<button type="button" class="ovlX big">Schliessen</button>';
  var o = ovl(h); o.classList.add('full');
  o.querySelector('#txCopy').onclick = function () {
    var t = txtPlain(d), ok = function () { o.querySelector('#txOk').textContent = '✓ Kopiert – jetzt z. B. in Notizen einfügen.'; };
    var fb = function () { var ta = document.createElement('textarea'); ta.value = t; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.top = '0'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.focus(); ta.setSelectionRange(0, t.length); var r = false; try { r = document.execCommand('copy'); } catch (e) {} ta.remove(); r ? ok() : (o.querySelector('#txOk').textContent = 'Kopieren nicht möglich – Text lange drücken und „Alles auswählen“.'); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(ok, fb); else fb();
  };
}
var JSPDF = null;
function loadJsPdf() {
  if (JSPDF) return JSPDF;
  JSPDF = new Promise(function (res, rej) { var s = document.createElement('script'); s.src = 'vendor/jspdf.umd.min.js'; s.onload = function () { res(window.jspdf.jsPDF); }; s.onerror = function () { JSPDF = null; rej(); }; document.head.appendChild(s); });
  return JSPDF;
}
function pdfSafe(t) { return String(t).replace(/[\u2018\u2019\u201A]/g, "'").replace(/[\u201C\u201D\u201E«»]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...').replace(/[^\x00-\xFF]/g, ''); }
function txtPdf(what) {
  var d = txtDoc(what);
  return loadJsPdf().then(function (J) {
    var doc = new J({ unit: 'mm', format: 'a4' }), W = 210, M = 18, y = M, LH = 6;
    var line = function (txt, size, bold, gap) {
      doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size);
      var ls = doc.splitTextToSize(pdfSafe(txt), W - 2 * M), lh = size * 0.45;
      for (var i = 0; i < ls.length; i++) { if (y + lh > 297 - M) { doc.addPage(); y = M; } doc.text(ls[i], M, y); y += lh; }
      y += gap || 0;
    };
    line(d.title, 20, true, 2);
    line('Stand ' + new Date().toLocaleString('de-CH') + ' · Nur aus gesammelten Quellen zusammengefasst. Keine Anlageberatung.', 9, false, 6);
    d.parts.forEach(function (p) { if (y > 297 - M - 30) { doc.addPage(); y = M; } doc.setDrawColor(31, 157, 85); doc.setLineWidth(0.6); doc.line(M, y - 4, W - M, y - 4); line(p.h, 14, true, 1); line(p.t, 11, false, 6); });
    var name = (what === 'pod' ? 'Aktien-Radar-Podcast' : 'Aktien-Radar-' + what.replace(/[^A-Za-z0-9.-]/g, '_')) + '.pdf';
    var blob = doc.output('blob'), file = null;
    try { file = new File([blob], name, { type: 'application/pdf' }); } catch (e) {}
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) return navigator.share({ files: [file], title: d.title }).then(function () { return ''; }, function () { return 'Teilen abgebrochen.'; });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); return '';
  }, function () { return 'PDF-Werkzeug konnte nicht geladen werden (offline?).'; });
}
function fmtUsd(v) { if (!v) return ''; return v >= 1e6 ? (v / 1e6).toFixed(1).replace('.', ',') + ' Mio. USD' : Math.round(v).toLocaleString('de-CH') + ' USD'; }
function fmtYmd(d) { return String(d || '').replace(/^(\d{4})-(\d\d)-(\d\d)$/, '$3.$2.$1'); }
function insiderData(sym) { var x = I && I.stocks && I.stocks[sym]; return (x && x.insider) || []; }
function insLine(t) {
  return (t.code === 'P' ? '🟢 ' : t.code === 'S' ? '🔴 ' : '') + t.wer + ' (' + t.rolle + '): ' + t.art + ' – ' + t.aktien.toLocaleString('de-CH') + ' Aktien' +
    (t.wert ? ', ca. ' + fmtUsd(t.wert) : '') + ', ' + fmtYmd(t.datum) + (t.plan_10b5_1 ? ' · geplanter Verkauf (Plan 10b5-1)' : '');
}
function insiderHtml(sym, a) {
  var l = insiderData(sym), rel = l.filter(function (t) { return t.relevant; }).slice(0, 8), rout = l.filter(function (t) { return !t.relevant; }).slice(0, 10);
  var news = (a && a.insider) || [];
  if (!rel.length && !rout.length && !news.length) return '';
  var h = '<h3>Insider-Käufe und -Verkäufe</h3><p class="tiny">Insider sind Chefs, Verwaltungsräte und Grossaktionäre. Kaufen sie mit eigenem Geld Aktien, kann das Vertrauen in die Firma zeigen. Ein Verkauf sagt oft weniger, weil Insider auch wegen Steuern, Hauskauf oder vorab geplanter Verkaufspläne verkaufen.</p>';
  if (rel.length) { h += '<ul class="sumb">'; rel.forEach(function (t) { h += '<li>' + esc(insLine(t)) + ' <a class="src" href="' + esc(t.link) + '" target="_blank" rel="noopener">SEC EDGAR, US-Börsenaufsicht (Form 4)</a></li>'; }); h += '</ul>'; }
  else if (l.length) h += '<p class="sumt">In den SEC-Meldungen der letzten Monate keine echten Käufe oder Verkäufe, nur Routine.</p>';
  if (rout.length) { h += '<details class="tiny"><summary>Routine (' + rout.length + '): Optionsausübungen, Steuer-Einbehalt, Zuteilungen – meist wenig aussagekräftig</summary><ul class="sumb">'; rout.forEach(function (t) { h += '<li>' + esc(insLine(t)) + '</li>'; }); h += '</ul></details>'; }
  if (news.length) h += '<p class="tiny" style="margin-bottom:0">In Meldungen erwähnt:</p>' + stmtList(news);
  return h;
}
function chefsHtml(a) {
  if (!a || !a.chefs || !a.chefs.length) return '';
  var h = '<h3>Was sagen die Chefs</h3>';
  a.chefs.forEach(function (c) {
    h += '<div class="bew"><div><b>' + esc(c.name || c.rolle || 'Management') + '</b>' + (c.name && c.rolle ? ' <span class="tiny">' + esc(c.rolle) + '</span>' : '') + (c.datum ? ' <span class="tiny">' + esc(fmtYmd(c.datum)) + '</span>' : '') + '</div>' +
      '<div class="sumt">' + esc(c.aussage) + '</div>' + (c.bedeutung ? '<div class="tiny">Bedeutung: ' + esc(c.bedeutung) + '</div>' : '') + '<div>' + srcSpan(c) + '</div></div>';
  });
  return h;
}
function extraParts(sym, a) {
  var p = [], rel = insiderData(sym).filter(function (t) { return t.relevant; }).slice(0, 8);
  if (rel.length || (a && a.insider && a.insider.length)) p.push({ h: 'Insider-Käufe und -Verkäufe', t: rel.map(insLine).concat(((a && a.insider) || []).map(function (e) { return e.text + (e.quelle ? ' (' + e.quelle + ')' : ''); })).join('\n') + (rel.length ? '\nQuelle: SEC EDGAR, US-Börsenaufsicht (Form 4).' : '') });
  if (a && a.chefs && a.chefs.length) p.push({ h: 'Was sagen die Chefs', t: a.chefs.map(function (c) { return (c.name || c.rolle || 'Management') + (c.name && c.rolle ? ' (' + c.rolle + ')' : '') + (c.datum ? ', ' + fmtYmd(c.datum) : '') + ': ' + c.aussage + (c.bedeutung ? ' Bedeutung: ' + c.bedeutung : '') + (c.quelle ? ' (' + c.quelle + ')' : ''); }).join('\n') });
  return p;
}
function fxNote() { var f = Q && Q.fx; return f && f.date ? 'Alle Beträge in USD umgerechnet, Kurs vom ' + fmtYmd(f.date) + ' (EZB)' : ''; }
/* ===== Aktie dauerhaft hinzufügen/entfernen per GitHub-Issue (kein Token nötig) ===== */
function ghIssueUrl(title) {
  return 'https://github.com/' + REPO + '/issues/new?labels=aktie&title=' + encodeURIComponent(title) +
    '&body=' + encodeURIComponent('Wird automatisch verarbeitet. Tippe oben rechts auf „Abschicken“ (in Safari: grüner Knopf „Create“). Die Antwort kommt hier als Kommentar.');
}
function pendGet() { try { return JSON.parse(lsGet('ar.pend') || '[]'); } catch (e) { return []; } }
function pendSet(l) { lsSet('ar.pend', JSON.stringify(l)); }
function pendAdd(op, q) { var l = pendGet().filter(function (p) { return !(p.op === op && p.q.toLowerCase() === q.toLowerCase()); }); l.push({ op: op, q: q, at: Date.now() }); pendSet(l); }
var ADDED = null;
function pendCheck() {
  var l = pendGet(), now = Date.now(), defs = (DEF && DEF.stocks) || [], it = (ADDED && ADDED.items) || [];
  l = l.filter(function (p) {
    if (now - p.at > 6 * 3600e3) return false;
    var ql = p.q.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (p.op === 'add') return !it.some(function (x) { return x.at * 1000 > p.at - 60e3 && (x.symbol.toLowerCase().replace(/[^a-z0-9]/g, '') === ql || x.name.toLowerCase().replace(/[^a-z0-9]/g, '').indexOf(ql) >= 0); });
    return defs.some(function (s) { return s.symbol.toUpperCase() === p.q.toUpperCase(); });
  });
  pendSet(l); return l;
}
function pendHtml() {
  var l = pendCheck(); if (!l.length) return '';
  return l.map(function (p) {
    var late = Date.now() - p.at > 20 * 60e3;
    return '<div class="banner pend">' + (p.op === 'add' ? '⏳ <b>' + esc(p.q) + '</b> wird hinzugefügt … dauert ca. 5–10 Min.' : '⏳ <b>' + esc(p.q) + '</b> wird entfernt … dauert ca. 5 Min.') +
      (late ? ' Dauert länger als üblich – <a href="https://github.com/' + REPO + '/issues?q=is%3Aissue" target="_blank" rel="noopener">Antwort auf GitHub ansehen</a>.' : '') + '</div>';
  }).join('');
}
function ghAddHtml() {
  return '<div class="card ghAdd"><h3 style="margin-top:0">➕ Aktie hinzufügen</h3><p class="tiny" style="margin-top:0">Gilt dauerhaft für alle Geräte. Danach öffnet sich GitHub: Tippe oben rechts auf „Abschicken“ (in Safari: grüner Knopf „Create“).</p>' +
    '<input type="text" id="ghq" placeholder="Name oder Kürzel, z. B. Apple" autocomplete="off" autocapitalize="words">' +
    '<button type="button" id="ghAdd" class="podBtn" style="margin-top:8px">➕ Aktie hinzufügen</button>' + pendHtml() + '</div>';
}
function bindGhAdd() {
  if (!$('ghAdd')) return;
  $('ghAdd').onclick = function () {
    var q = $('ghq').value.replace(/\s+/g, ' ').trim();
    if (!q) { $('ghq').focus(); return; }
    if (!/^[A-Za-z0-9ÄÖÜäöüéèàç^.=&' \-]{1,40}$/.test(q)) { alert('Bitte nur Name oder Kürzel (ohne Sonderzeichen).'); return; }
    pendAdd('add', q);
    if (!ghTok()) { window.open(ghIssueUrl('add: ' + q), '_blank'); route(); return; }   // v38: mit GitHub-Zugang still senden
    ghSubmit('add: ' + q, 'Wird automatisch verarbeitet.', 'aktie').then(function () { route(); }, function (e) { ghFail(e); route(); });
  };
  $('ghq').onkeydown = function (e) { if (e.key === 'Enter') $('ghAdd').onclick(); };
}
/* ===== Auswahl: nur bestimmte Aktien als Podcast ===== */
var SELMODE = false, SELNOW = [];
function selSaved() { try { return JSON.parse(lsGet('ar.sel') || '[]'); } catch (e) { return []; } }
function selHtml() {
  var sv = selSaved().filter(function (x) { return !!quoteOf(x) || true; });
  return '<div class="selRow"><button type="button" id="selTog" class="small">' + (SELMODE ? '✕ Auswahl beenden' : '☑ Auswählen') + '</button>' +
    (!SELMODE && sv.length ? '<button type="button" id="selMine" class="small">▶ Meine Auswahl (' + sv.length + ')</button>' : '') + '</div>' +
    (SELMODE ? '<p class="tiny" style="margin:4px 0 8px">Tippe auf die Aktien, die du hören willst.</p><div id="selBar" class="selBar"><button type="button" id="selPlay" class="podBtn" style="margin:0">▶ Auswahl abspielen (<span id="selN">0</span>)</button><button type="button" id="selNone" class="small">Alle abwählen</button></div>' : '');
}
function selMark() {
  var rows = document.querySelectorAll('#view a.row');
  for (var i = 0; i < rows.length; i++) { var sym = rowSym(rows[i]); rows[i].classList.toggle('selOn', SELMODE && SELNOW.indexOf(sym) >= 0); rows[i].classList.toggle('selMode', SELMODE); }
  if ($('selN')) $('selN').textContent = SELNOW.length;
  if ($('selPlay')) $('selPlay').disabled = !SELNOW.length;
}
function rowSym(r) { var m = (r.getAttribute('href') || '').match(/#\/s\/(.+)$/); return m ? decodeURIComponent(m[1]) : ''; }
function selPlayList(list) {
  if (!list.length) return;
  lsSet('ar.sel', JSON.stringify(list));
  podHalt(); POD.playing = false; POD.sel = list.slice(); podBuild(); podRestore();
  if (!POD.segs.length) { alert('Für diese Aktien gibt es noch keinen Bericht.'); POD.sel = null; podBuild(); return; }
  SELMODE = false; route(); podPlay();
}
function bindSel() {
  if (!$('selTog')) return;
  $('selTog').onclick = function () { SELMODE = !SELMODE; if (SELMODE) SELNOW = selSaved(); route(); };
  if ($('selMine')) $('selMine').onclick = function () { selPlayList(selSaved()); };
  if ($('selPlay')) $('selPlay').onclick = function () { var l = orderedList().map(function (x) { return x.symbol; }).filter(function (x) { return SELNOW.indexOf(x) >= 0; }); selPlayList(l); };
  if ($('selNone')) $('selNone').onclick = function () { SELNOW = []; selMark(); };
  selMark();
}
var LP = null, LPDONE = 0;
document.addEventListener('touchstart', function (e) {
  var r = e.target.closest && e.target.closest('#view a.row'); if (!r || SELMODE || e.target.closest('[data-mv]')) return;
  var sym = rowSym(r);
  LP = setTimeout(function () { LP = null; LPDONE = Date.now(); SELMODE = true; SELNOW = [sym]; try { navigator.vibrate && navigator.vibrate(20); } catch (x) {} route(); }, 550);
}, { passive: true });
['touchend', 'touchmove', 'touchcancel'].forEach(function (t) { document.addEventListener(t, function () { if (LP) { clearTimeout(LP); LP = null; } }, { passive: true }); });
document.addEventListener('contextmenu', function (e) { if (e.target.closest && e.target.closest('#view a.row')) e.preventDefault(); });
function selHead() { location.hash = '#/'; SELMODE = !SELMODE; if (SELMODE) SELNOW = selSaved(); route(); window.scrollTo(0, 0); }
document.addEventListener('DOMContentLoaded', function () {});
(function () { var h = document.querySelector('header.top'); if (!h || $('selHead')) return; var bt = document.createElement('button'); bt.id = 'selHead'; bt.type = 'button'; bt.className = 'small'; bt.textContent = '☑'; bt.title = 'Aktien auswählen'; bt.setAttribute('aria-label', 'Aktien für Podcast auswählen'); bt.onclick = selHead; h.insertBefore(bt, $('netPill')); })();
document.addEventListener('click', function (e) {
  if (!SELMODE) return;
  if (Date.now() - LPDONE < 800) { e.preventDefault(); e.stopPropagation(); return; }
  var r = e.target.closest && e.target.closest('#view a.row'); if (!r) return;
  if (e.target.closest('[data-mv]')) return;
  e.preventDefault(); e.stopPropagation();
  var sym = rowSym(r), k = SELNOW.indexOf(sym);
  if (k >= 0) SELNOW.splice(k, 1); else SELNOW.push(sym);
  selMark();
}, true);
/* ===== Entdecken: auffaellige Aktien aus S&P 500 + Nasdaq-100 + Liste (data/entdecken.json, von GitHub Actions) ===== */
var ENT = null, ENT_TAB = (function () { try { return localStorage.getItem('ar.entTab') || 'potenzial'; } catch (e) { return 'potenzial'; } })();
var ENT_LISTS = [['potenzial', 'Grösstes Potenzial', 'Abstand zum Ø Kursziel der Analysten (mind. 8 Analysten), plus Hoch-/Abstufungen der letzten 3 Wochen.'],
  ['wachstum', 'Stärkstes Wachstum', 'Kursentwicklung der letzten 3 Monate.'],
  ['zahlen', 'Frische Zahlen', 'Quartalszahlen der letzten 3 Wochen: Gewinn je Aktie gegenüber der Erwartung der Analysten.'],
  ['gegenteil', 'Gegenteil', 'Grösste Verlierer im letzten Monat, Zahlen unter Erwartung, Abstufungen.']];
function entUsd(x) { return x == null ? '–' : x.toLocaleString('de-CH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' USD'; }
function entInList(sym) { return ((DEF && DEF.stocks) || []).some(function (s) { return s.symbol.toUpperCase() === sym.toUpperCase(); }); }
function entPend(sym) { return pendGet().some(function (p) { return p.op === 'add' && p.q.toUpperCase() === sym.toUpperCase(); }); }
function viewEntdecken() {
  var v = $('view'); if (NL(ENT_CTX)) { ESEL = false; ESELNOW = []; ENT_CTX = ENT_TAB; }
  if (!ENT) {
    v.innerHTML = '<h2>Entdecken</h2><p class="tiny">Lade …</p>';
    getJSON('data/entdecken.json?t=' + Math.floor(Date.now() / 600e3)).then(function (d) { ENT = d || { lists: {} }; if (ENTWANT || !ENS.doc) { ENS.doc = ENT; ENS.segs = []; ENTWANT = false; } if (location.hash === '#/entdecken') viewEntdecken(); })
      ['catch'](function () { ENT = { lists: {}, err: 1 }; if (location.hash === '#/entdecken') viewEntdecken(); });
    return;
  }
  var cur = ENT_LISTS.filter(function (l) { return l[0] === ENT_TAB; })[0] || ENT_LISTS[0], items = (ENT.lists || {})[cur[0]] || [];
  var h = '<h2>Entdecken</h2><div class="entChips">' + ENT_LISTS.map(function (l) { return '<button type="button" class="entChip' + (l[0] === cur[0] ? ' on' : '') + '" data-ent="' + l[0] + '">' + l[1] + '</button>'; }).join('') + '</div>';
  h += '<p class="tiny">' + esc(cur[2]) + (ENT.generated_at ? ' Stand: ' + new Date(ENT.generated_at).toLocaleString('de-CH', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + '.' : '') +
    (ENT.universe ? ' Aus ' + ENT.universe + ' Aktien (S&P 500, Nasdaq-100, deine Liste).' : '') + '</p>';
  h += '<a href="#/nachdenken" id="ndBtn" class="podBtn sendBtn">🧠 Podcast Zum Nachdenken (Aktien ausserhalb deiner Liste)</a>';
  h += entPodHtml(cur[0], items.length);
  if (!items.length) h += '<div class="banner">' + (ENT.err ? 'Die Entdecken-Daten konnten nicht geladen werden.' : 'Für diese Liste gibt es im Moment keine Daten.') + '</div>';
  h += items.map(function (x, i) {
    var inL = entInList(x.symbol), pend = entPend(x.symbol);
    var btn = inL ? '<span class="pill">✓ auf deiner Liste</span>' : pend ? '<span class="pill">⏳ wird hinzugefügt</span>' : '<button type="button" class="small entAdd" data-add="' + esc(x.symbol) + '">+ auf Liste</button>';
    return '<div class="erow' + (ESEL ? ' selMode' + (ESELNOW.indexOf(x.symbol) >= 0 ? ' selOn' : '') : '') + '" data-esym="' + esc(x.symbol) + '"><div class="eTop"><div class="eL"><b>' + (i + 1) + '. ' + esc(x.name) + '</b><span>' + esc(x.symbol) + '</span></div><div class="eR"><b>' + entUsd(x.price_usd) + '</b><span class="eM">' + esc(x.metric) + '</span></div></div>' +
      '<div class="eWhy">' + esc(x.reason) + (x.ai ? '<div class="eAi">' + esc(x.ai) + ' <span class="tag">KI</span></div>' : '') + '</div><div class="eAct">' + (inL ? '<a class="small" href="#/s/' + encodeURIComponent(x.symbol) + '">Details ›</a>' : '') + btn + '</div></div>';
  }).join('');
  h += '<p class="disc">Zum Lernen, keine Anlageberatung. Quellen: ' + esc((ENT.sources || ['Yahoo Finance']).join(', ')) + '. Kurse ggf. verzögert, alle Beträge in USD. Nur tatsächlich abgerufene Daten; fehlt etwas, wird es nicht gezeigt.</p>';
  v.innerHTML = h; window.scrollTo(0, 0);
  var c = v.querySelectorAll('[data-ent]'); for (var i = 0; i < c.length; i++) c[i].onclick = function () { ENT_TAB = this.getAttribute('data-ent'); try { localStorage.setItem('ar.entTab', ENT_TAB); } catch (e) {} viewEntdecken(); };
  var a = v.querySelectorAll('[data-add]'); for (var j = 0; j < a.length; j++) a[j].onclick = function () { var q = this.getAttribute('data-add'); pendAdd('add', q); window.open(ghIssueUrl('add: ' + q), '_blank'); viewEntdecken(); };
  ENT_CTX = cur[0]; bindEntPod(cur[0]);
}

/* ===== Entdecken-Podcast: gleiche Logik wie Startseite, eigener Stand; nutzt dasselbe <audio>-Element (POD.el) ===== */
var ENS = { doc: null, k: null, segs: [], i: 0, si: 0, t: 0, playing: false, tok: 0, sel: null, gen: '' }, ENTWANT = false, ESEL = false, ESELNOW = [], entHid = 0;
function entBusy() { return ENS.playing || ENS.i > 0 || ENS.si > 0 || ENS.t > 0; }
document.addEventListener('visibilitychange', function () {
  if (document.hidden) { entHid = Date.now(); return; }
  var busy = entBusy() || POD.playing || POD.i > 0 || POD.t > 0 || P.playing;
  if (entHid && Date.now() - entHid > (+lsGet('ar.snapms') || 10 * 60e3) && !busy) { ENTWANT = true; ENT = null; if (location.hash === '#/entdecken') viewEntdecken(); }
}, true);
var ENT_CTX = 'potenzial', NEWSRES = [], ENEWS_CAP = (+lsGet('ar.newsCap') || 30);
function NL(k) { return k === 'news' || k === 'markt'; }
function topicLabel(t) { var a = (DEF && DEF.market_topics) || []; for (var i = 0; i < a.length; i++) if (a[i].topic === t) return a[i].label; return t || 'Markt'; }
function entName(k) { if (k === 'news') return 'Nachrichten'; if (k === 'markt') return 'Marktweit'; var l = ENT_LISTS.filter(function (x) { return x[0] === k; })[0]; return l ? l[1] : k; }
function entSrc(a) { var b = (ENS.doc && ENS.doc.audio_base) || 'data/audio/'; return b + a.file.split('/').map(encodeURIComponent).join('/') + '?v=' + a.hash; }
function newsSay(x, mk) {
  var defs = (DEF && DEF.stocks) || [], nm = null;
  for (var i = 0; i < (x.symbols || []).length && !nm; i++) for (var j = 0; j < defs.length; j++) if (defs[j].symbol === x.symbols[i] && x.symbols[i].charAt(0) !== '^') { nm = defs[j].name; break; }
  nm = nm || 'deinem Markt';
  var t = (x.title_de || x.title || '').replace(/ß/g, 'ss').replace(/(US\$|\$)\s?([\d.,]+)\s*(Mrd\.?|Milliarden|Mio\.?|Millionen|bn)?/g, function (m, c, n, u) { return n + ' ' + (u ? ({ 'Mrd': 'Milliarden', 'Mrd.': 'Milliarden', 'bn': 'Milliarden', 'Mio': 'Millionen', 'Mio.': 'Millionen' }[u] || u) + ' ' : '') + 'Dollar'; })
    .replace(/\bUS-Dollar\b|\bUSD\b/g, 'Dollar').replace(/[\d.,]+\s*(Mrd\.?|Milliarden|Mio\.?|Millionen)?\s*(Euro|EUR|€|CHF|Franken|Pfund|£)|(€|£|CHF)\s?[\d.,]+\s*(Mrd\.?|Mio\.?|Milliarden|Millionen)?/g, 'ein Betrag in Fremdwährung');
  if (mk) { var tl = topicLabel(x.topic); return 'Zum Thema ' + tl + '. ' + (x.source || 'Eine Quelle') + ' meldet: ' + t.replace(/[.\s]+$/, '') + '. Das war eine Meldung zum Thema ' + tl + '.'; }
  return 'Zur Aktie ' + nm + '. ' + (x.source || 'Eine Quelle') + ' meldet: ' + t.replace(/[.\s]+$/, '') + '. Das war eine Meldung zu ' + nm + '.';
}
function entBuild(k, sel) {
  if (NL(k)) {   // v35: Sammel-Folgen (neueste / je Aktie / je Thema), alle als MP3
    var D = (ENS.doc || {})[k === 'news' ? 'news_dig' : 'markt_dig'] || {}, G = (k === 'news' ? D.stocks : D.topics) || {}, keys = [], segs = [];
    var fs = k === 'news' ? nf.sym : mf.topic, filt = k === 'news' ? (nf.sym || nf.tag || nf.q || nf.only) : (mf.topic || mf.q);
    var src = sel ? NEWSRES.filter(function (x) { return sel.indexOf(x.id) >= 0; }) : NEWSRES;
    if (!sel && !filt && D.latest) segs.push({ sym: 'latest', name: D.latest.name, text: D.latest.say, audio: D.latest.audio || null });
    if (sel || filt) {
      if (fs && !sel) keys = G[fs] ? [fs] : [];
      else src.forEach(function (x) { (k === 'news' ? (x.symbols || []) : [x.topic]).forEach(function (g) { if (G[g] && keys.indexOf(g) < 0) keys.push(g); }); });
      keys.forEach(function (g) { var d = G[g]; segs.push({ sym: g, name: d.name + ' · ' + d.n + (d.n === 1 ? ' Meldung' : ' Meldungen'), text: d.say, audio: d.audio || null }); });
    }
    ENS.k = k; ENS.sel = sel || null; ENS.missing = segs.filter(function (x) { return !x.audio; }).length;
    ENS.segs = segs.filter(function (x) { return x.audio; });
    ENS.gen = k + '|' + ((ENS.doc || {}).generated_at || '') + '|' + ENS.segs.map(function (x) { return x.sym; }).join(',');
    return;
  }
  var d = ENS.doc || {}, items = ((d.lists || {})[k] || []).filter(function (x) { return x.say && (!sel || sel.indexOf(x.symbol) >= 0); });
  var segs = items.filter(function (x) { return x.audio; }).map(function (x) { return { sym: x.symbol, name: x.name, text: x.say, audio: x.audio }; });
  var it = (d.intros || {})[k];
  if (!sel && it && it.say && segs.length) segs.unshift({ sym: '_intro', name: 'Erklärung: ' + entName(k), text: it.say, audio: it.audio || null });
  ENS.k = k; ENS.sel = sel || null; ENS.segs = segs; ENS.gen = (d.generated_at || '') + '|' + k + '|' + segs.map(function (x) { return x.sym; }).join(',');
}
function entSave() { var g = ENS.segs[ENS.i]; lsSet('ar.ent.pod', JSON.stringify({ gen: ENS.gen, sym: g && g.sym, si: ENS.si, t: ENS.t })); }
function entRestore() {
  ENS.i = 0; ENS.si = 0; ENS.t = 0;
  var o = null; try { o = JSON.parse(lsGet('ar.ent.pod') || 'null'); } catch (e) {}
  if (!o || o.gen !== ENS.gen) return;
  for (var i = 0; i < ENS.segs.length; i++) if (ENS.segs[i].sym === o.sym) { ENS.i = i; ENS.si = o.si || 0; ENS.t = o.t || 0; }
}
function entHalt() { ENS.tok++; try { if (POD.el && POD.el.dataset.owner === 'ent') POD.el.pause(); } catch (e) {} try { if (!POD.playing && !P.playing) window.speechSynthesis && window.speechSynthesis.cancel(); } catch (e) {} }
function entPause() { if (!ENS.playing) return; var g = ENS.segs[ENS.i]; ENS.playing = false; entHalt(); entSave(); entUI(); entMeta(); }
function entPreload() {
  for (var j = ENS.i + 1; j < ENS.segs.length; j++) if (ENS.segs[j].audio) {
    var src = entSrc(ENS.segs[j].audio);
    if (!ENS.pre || ENS.pre.dataset.src !== src) { ENS.pre = new Audio(); ENS.pre.preload = 'auto'; ENS.pre.muted = true; ENS.pre.src = src; ENS.pre.dataset.src = src; try { ENS.pre.load(); } catch (e) {} }
    return;
  }
}
function entNext() { ENS.i++; ENS.si = 0; ENS.t = 0; if (ENS.i >= ENS.segs.length) { ENS.playing = false; ENS.i = 0; entSave(); entUI(); entMeta(); return; } entSave(); entRun(); }
var entSv = catSaver(function () { entSave(); });
function entRun() {
  var seg = ENS.segs[ENS.i], tok = ++ENS.tok; if (!seg) return;
  entUI(); entMeta();
  catRun({ owner: 'ent', segs: ENS.segs, src: entSrc, i: ENS.i, t: ENS.t, ok: function () { return tok === ENS.tok && ENS.playing; },
    pos: function (j, t) { if (j !== ENS.i) { ENS.i = j; ENS.si = 0; ENS.t = t; entSave(); entUI(); entMeta(); } ENS.t = t; entSv(); },
    next: function () { entNext(); }, end: function () { ENS.playing = false; ENS.i = 0; ENS.t = 0; entSave(); entUI(); entMeta(); },
    blocked: function () { ENS.playing = false; entUI(); entMeta(); }, curI: function () { return ENS.i; } });
}
function entPlay() {
  if (!ENS.segs.length) return;
  if (POD.playing) podPause();
  if (P.playing) { plStopSpeech(); P.playing = false; try { plSave(); plUI(); } catch (e) {} }
  ENS.playing = true; entRun();
}
function entJump(d) { var was = ENS.playing; entHalt(); ENS.i = Math.max(0, Math.min(ENS.segs.length - 1, ENS.i + d)); ENS.si = 0; ENS.t = 0; entSave(); if (was) { ENS.playing = true; entRun(); } else { entUI(); entMeta(); } }
function entPos() { var off = ENS.segs[0] && ENS.segs[0].sym === '_intro' ? 1 : 0; return { p: Math.max(1, ENS.i - off + 1), n: ENS.segs.length - off }; }
function entMeta() {
  if (!('mediaSession' in navigator)) return;
  var seg = ENS.segs[ENS.i], q = entPos();
  try {
    navigator.mediaSession.metadata = new MediaMetadata({ title: 'Jetzt: ' + (seg ? seg.name : ''), artist: 'Aktien-Radar · Entdecken ' + entName(ENS.k) + (ENS.sel ? ' · Auswahl' : '') + ' ' + q.p + '/' + q.n, album: 'Entdecken' });
    navigator.mediaSession.playbackState = ENS.playing ? 'playing' : 'paused';
    navigator.mediaSession.setActionHandler('play', function () { if (!ENS.playing) entPlay(); });
    navigator.mediaSession.setActionHandler('pause', function () { entPause(); });
    try { navigator.mediaSession.setActionHandler('stop', function () { entPause(); }); } catch (e) {}
    navigator.mediaSession.setActionHandler('previoustrack', function () { entJump(-1); });
    navigator.mediaSession.setActionHandler('nexttrack', function () { entJump(1); });
  } catch (e) {}
}
function entUI() {
  var cur = ENT_CTX, same = ENS.k === cur && !ENS.sel, b = $('entPodBtn');
  if (b) b.textContent = ENS.k === cur && !ENS.sel && !ENS.segs.length ? '🎙 Noch kein Audio für diese Auswahl' : same && ENS.playing ? '❚❚ Podcast pausieren' : same && (ENS.i > 0 || ENS.si > 0 || ENS.t > 0) ? '🎙 Podcast fortsetzen' : '🎙 Podcast: ' + entName(cur);
  var c = $('entCtl'); if (!c) return;
  var seg = ENS.segs[ENS.i], q = entPos();
  c.hidden = !ENS.segs.length || (!ENS.playing && ENS.i === 0 && !ENS.si && !ENS.t && !ENS.sel);
  if ($('entNow')) $('entNow').textContent = seg ? 'Jetzt: ' + seg.name : '';
  if ($('entInfo')) $('entInfo').textContent = seg ? entName(ENS.k) + (ENS.sel ? ' (Auswahl)' : '') + ' · ' + q.p + ' / ' + q.n + ' · ' + (seg.audio ? (ENS.playing || ENS.t ? fmtT(ENS.t) + (seg.audio.dur ? ' / ' + fmtT(seg.audio.dur) : '') + ' · ' : '') + 'MP3-Stimme' : 'noch kein Audio') : '';
  if ($('entPP')) $('entPP').textContent = ENS.playing ? '❚❚' : '▶';
  if ($('entSelN')) $('entSelN').textContent = ESELNOW.length;
  if ($('entSelPlay')) $('entSelPlay').disabled = !ESELNOW.length;
}
setInterval(function () { if (ENS.playing && $('entInfo')) entUI(); }, 1000);
function entPodHtml(k, n) {
  if (!n) return '';
  var dv = ENS.doc && ENS.doc.generated_at ? new Date(ENS.doc.generated_at).toLocaleString('de-CH', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  var newer = ENT && ENS.doc && ENT.generated_at !== ENS.doc.generated_at;
  return '<button type="button" id="entPodBtn" class="podBtn">🎙 Podcast</button><div class="tiny" style="margin:-4px 0 8px;text-align:center">' + (dv ? 'Audio vom ' + dv : '') + (newer ? ' · 🆕 Neuer Stand wird beim nächsten Öffnen geladen.' : '') + '</div>' +
    '<div id="entCtl" class="podCtl" hidden><div><b id="entNow"></b> <span id="entInfo" class="tiny"></span></div><div class="podRow"><button type="button" id="entPrev" aria-label="Vorherige Aktie">⏮</button><button type="button" id="entPP" class="primary" aria-label="Play/Pause">▶</button><button type="button" id="entNext" aria-label="Nächste Aktie">⏭</button></div><button type="button" id="entRestart" class="small" style="margin-top:6px">↺ Von vorn</button>' + rateHtml() + '</div>' +
    (NL(k) ? '<p class="tiny" style="margin:4px 0 8px">' + (k === 'news' ? 'Ohne Filter: die neuesten 30 Meldungen als eine Folge. Mit Filter: eine Folge je Aktie.' : 'Ohne Filter: die neuesten 20 Marktmeldungen. Mit Filter: eine Folge je Thema.') + '</p>' : '') +
    '<div class="selRow"><button type="button" id="entSelTog" class="small">' + (ESEL ? '✕ Auswahl beenden' : '☑ Auswählen') + '</button><button type="button" class="small" data-txt="ent">📄 Als Text / PDF</button></div>' +
    (ESEL ? '<p class="tiny" style="margin:4px 0 8px">Tippe auf die Aktien, die du hören willst.</p><div class="selBar"><button type="button" id="entSelPlay" class="podBtn" style="margin:0">▶ Auswahl abspielen (<span id="entSelN">0</span>)</button><button type="button" id="entSelNone" class="small">Alle abwählen</button></div>' : '');
}
function bindEntPod(k) {
  if (!$('entPodBtn')) return;
  if (!ENS.playing && (NL(k) || !(ENS.k === k && !ENS.sel && ENS.segs.length))) { entBuild(k); entRestore(); }
  $('entPodBtn').onclick = function () {
    if (ENS.k !== k || ENS.sel) { entHalt(); ENS.playing = false; entBuild(k); entRestore(); return entPlay(); }
    ENS.playing ? entPause() : entPlay();
  };
  $('entPP').onclick = function () { ENS.playing ? entPause() : entPlay(); };
  $('entPrev').onclick = function () { entJump(-1); };
  $('entNext').onclick = function () { entJump(1); };
  $('entRestart').onclick = function () { var was = ENS.playing; entHalt(); ENS.i = 0; ENS.si = 0; ENS.t = 0; entSave(); if (was) { ENS.playing = true; entRun(); } else { entUI(); entMeta(); } };
  var rer = function () { if (k === 'markt') marktPod(); else if (k === 'news') newsPod(); else viewEntdecken(); };
  if ($('newsCap')) $('newsCap').onchange = function () { ENEWS_CAP = +this.value; lsSet('ar.newsCap', String(ENEWS_CAP)); if (!(ENS.k === k && ENS.playing)) { entBuild(k); entRestore(); } entUI(); };
  $('entSelTog').onclick = function () { ESEL = !ESEL; if (!ESEL) ESELNOW = []; rer(); };
  if ($('entSelNone')) $('entSelNone').onclick = function () { ESELNOW = []; rer(); };
  if ($('entSelPlay')) $('entSelPlay').onclick = function () {
    var order = (NL(k) ? NEWSRES.map(function (x) { return x.id; }) : (((ENS.doc || {}).lists || {})[k] || []).map(function (x) { return x.symbol; })).filter(function (s) { return ESELNOW.indexOf(s) >= 0; });
    entHalt(); ENS.playing = false; entBuild(k, order); ESEL = false; ESELNOW = []; rer(); entPlay();
  };
  var rows = document.querySelectorAll(NL(k) ? (k === 'markt' ? '#mList' : '#nList') + ' .news[data-esym]' : '#view .erow');
  for (var i = 0; i < rows.length; i++) if (!rows[i]._eb && (rows[i]._eb = 1)) rows[i].addEventListener('click', function (e) {
    if (!ESEL) return;
    if (NL(k)) e.preventDefault(); else if (e.target.closest && e.target.closest('button,a')) return;
    var s = this.getAttribute('data-esym'), j = ESELNOW.indexOf(s); if (j >= 0) ESELNOW.splice(j, 1); else ESELNOW.push(s);
    this.classList.toggle('selOn', j < 0); entUI();
  });
  entUI();
}
// Startseiten-Podcast oder Vorlesen startet: Entdecken pausieren (ein Audio zur Zeit)
var _podPlay0 = podPlay; podPlay = function () { if (ENS.playing) entPause(); if (POD.el) POD.el.dataset.owner = 'pod'; return _podPlay0.apply(this, arguments); };
var _plAP0 = plAudioPlay; plAudioPlay = function () { if (ENS.playing) entPause(); if (POD.el) POD.el.dataset.owner = ''; return _plAP0.apply(this, arguments); };
var _plSp0 = plSpeak; plSpeak = function () { if (ENS.playing) entPause(); return _plSp0.apply(this, arguments); };
var _txtDoc0 = txtDoc; txtDoc = function (what) {
  if (what !== 'ent') return _txtDoc0(what);
  if (NL(ENT_CTX)) { if (!(ENS.k === ENT_CTX && ENS.segs.length)) entBuild(ENT_CTX); return { title: 'Aktien-Radar ' + entName(ENT_CTX), parts: ENS.segs.map(function (g) { return { h: g.name, t: g.text }; }) }; }
  var k = ENT_TAB, d = ENS.doc || ENT || {}, items = (d.lists || {})[k] || [], it = (d.intros || {})[k];
  return { title: 'Aktien-Radar Entdecken: ' + entName(k), parts: (it && it.say ? [{ h: 'Erklärung', t: it.say }] : []).concat(items.map(function (x) { return { h: x.name + ' (' + x.symbol + ')', t: x.say || x.reason }; })) };
};

function entLoad(cb) {
  if (ENS.doc) return cb();
  getJSON('data/entdecken.json?t=' + Math.floor(Date.now() / 600e3)).then(function (d) { if (!ENT) ENT = d; if (!ENS.doc) { ENS.doc = d; ENTWANT = false; } cb(); }, function () { ENS.doc = { lists: {} }; cb(); });
}
function newsPod() {
  var b = $('newsPod'); if (!b) return;
  if (ENT_CTX !== 'news') { ESEL = false; ESELNOW = []; }
  ENT_CTX = 'news';
  entLoad(function () {
    if (!$('newsPod')) return;
    b.innerHTML = entPodHtml('news', NEWSRES.length);
    bindEntPod('news');
  });
}

function marktPod() {
  var b = $('newsPod'); if (!b) return;
  if (ENT_CTX !== 'markt') { ESEL = false; ESELNOW = []; }
  ENT_CTX = 'markt';
  entLoad(function () {
    if (!$('newsPod') || !$('mList')) return;
    b.innerHTML = entPodHtml('markt', NEWSRES.length);
    bindEntPod('markt');
  });
}


/* ===== v34 Sendung: Episoden (MP3-Kapitel), Kapitelsprung, Fortsetzen pro Episode ===== */
var SN = { doc: null, docs: {}, show: 'mine', ep: null, i: 0, t: 0, playing: false, tok: 0 };
/* v36: zwei Podcasts: 'mine' = Sendung für mich (Startseite), 'ent' = Zum Nachdenken (Entdecken). Je Episode eine ganze MP3 (full). */
var SN_SHOW = { mine: { hash: '#/sendung', file: 'data/sendung.json', back: '#/', backT: '‹ Startseite', icon: '🎧', label: 'Sendung für mich' },
  ent: { hash: '#/nachdenken', file: 'data/nachdenken.json', back: '#/entdecken', backT: '‹ Entdecken', icon: '🧠', label: 'Zum Nachdenken' } };
function snHere() { return location.hash === SN_SHOW[SN.show].hash; }
function snPosAll() { try { return JSON.parse(lsGet('ar.sendung.pos') || '{}') || {}; } catch (e) { return {}; } }
function snSave() { if (!SN.ep) return; var m = snPosAll(); m[SN.ep.id] = { i: SN.i, t: SN.t, at: Date.now() }; lsSet('ar.sendung.pos', JSON.stringify(m)); }
function snSel(ep) { snHalt(); SN.playing = false; SN.ep = ep; var p = snPosAll()[ep.id] || {}; SN.i = Math.min(p.i || 0, ep.chapters.length - 1); SN.t = p.t || 0; }
function snSrc(a) { var d = (SN.ep && SN.docs[SN.ep.show || 'mine']) || SN.doc, b = (d && d.audio_base) || 'data/audio/'; return b + a.file; }
function snFull(ep, key) {
  if (!ep.full || !ep.full.marks || CATS[key]) return;
  var durs = ep.chapters.map(function (c) { return (c.audio && c.audio.dur) || 0; }), offs = ep.chapters.map(function () { return 0; });
  ep.full.marks.forEach(function (m) { offs[m[0]] = m[1]; });
  for (var i = 1; i < offs.length; i++) if (!durs[i]) offs[i] = offs[i - 1] + durs[i - 1];
  CATS[key] = { url: snSrc(ep.full), durs: durs, offs: offs };
}
function snHalt() { SN.tok++; try { if (POD.el && POD.el.dataset.owner === 'sn') POD.el.pause(); } catch (e) {} try { if (!POD.playing && !ENS.playing && !P.playing) window.speechSynthesis && window.speechSynthesis.cancel(); } catch (e) {} }
function snPause() { if (!SN.playing) return; var c = SN.ep.chapters[SN.i]; SN.playing = false; snHalt(); snSave(); snUI(); snMeta(); }
function snNext() { SN.i++; SN.t = 0; if (SN.i >= SN.ep.chapters.length) { SN.playing = false; SN.i = 0; snSave(); snUI(); snMeta(); return; } snSave(); snRun(); }
var snSv = catSaver(function () { snSave(); snUI(); });
function snRun() {
  var c = SN.ep && SN.ep.chapters[SN.i], tok = ++SN.tok; if (!c) return;
  snUI(); snMeta();
  snFull(SN.ep, 'sn|' + SN.ep.chapters.map(function (s) { return s.audio ? snSrc(s.audio) : null; }).join('|'));
  catRun({ owner: 'sn', segs: SN.ep.chapters, src: snSrc, i: SN.i, t: SN.t, ok: function () { return tok === SN.tok && SN.playing; },
    pos: function (j, t) { if (j !== SN.i) { SN.i = j; SN.t = t; snSave(); snUI(); snMeta(); } SN.t = t; snSv(); },
    next: function () { snNext(); }, end: function () { SN.playing = false; SN.i = 0; SN.t = 0; snSave(); snUI(); snMeta(); },
    blocked: function () { SN.playing = false; snUI(); snMeta(); }, curI: function () { return SN.i; } });
}
function snPlay() {
  if (!SN.ep) return;
  if (POD.playing) podPause(); if (ENS.playing) entPause();
  if (P.playing) { plStopSpeech(); P.playing = false; try { plSave(); plUI(); } catch (e) {} }
  SN.playing = true; snRun();
}
function snGo(i) { var was = SN.playing; snHalt(); SN.i = Math.max(0, Math.min(SN.ep.chapters.length - 1, i)); SN.t = 0; snSave(); if (was) { SN.playing = true; snRun(); } else snPlay(); }
function snNextStock(d) { var cs = SN.ep.chapters, j = SN.i + d; while (j >= 0 && j < cs.length && !cs[j].sym) j += d; if (j < 0 || j >= cs.length) j = Math.max(0, Math.min(cs.length - 1, SN.i + d)); snGo(j); }
function snMeta() {
  if (!('mediaSession' in navigator) || !SN.ep) return;
  var c = SN.ep.chapters[SN.i];
  try {
    navigator.mediaSession.metadata = new MediaMetadata({ title: c ? c.name : '', artist: 'Aktien-Radar · ' + SN.ep.title + ' · Kapitel ' + (SN.i + 1) + '/' + SN.ep.chapters.length, album: SN_SHOW[SN.ep.show || 'mine'].label });
    navigator.mediaSession.playbackState = SN.playing ? 'playing' : 'paused';
    navigator.mediaSession.setActionHandler('play', function () { if (!SN.playing) snPlay(); });
    navigator.mediaSession.setActionHandler('pause', function () { snPause(); });
    navigator.mediaSession.setActionHandler('previoustrack', function () { snGo(SN.i - 1); });
    navigator.mediaSession.setActionHandler('nexttrack', function () { snGo(SN.i + 1); });
  } catch (e) {}
}
function snEpDur(ep) { var s = 0; ep.chapters.forEach(function (c) { s += (c.audio && c.audio.dur) || 0; }); return s; }
function snDone(ep) { var p = snPosAll()[ep.id]; if (!p) return 0; var s = 0; for (var i = 0; i < p.i && i < ep.chapters.length; i++) s += (ep.chapters[i].audio && ep.chapters[i].audio.dur) || 0; return s + (p.t || 0); }
function snUI() {
  if (!SN.ep || !snHere() || (SN.ep.show || 'mine') !== SN.show) return;
  var c = SN.ep.chapters[SN.i], b = $('snPP');
  if (b) b.textContent = SN.playing ? '❚❚ Pause' : (SN.i > 0 || SN.t > 1 ? '▶ Weiterhören' : '▶ Abspielen');
  if ($('snNow')) $('snNow').textContent = 'Kapitel ' + (SN.i + 1) + ' / ' + SN.ep.chapters.length + ': ' + (c ? c.name : '');
  if ($('snInfo')) $('snInfo').textContent = c && c.audio ? fmtT(SN.t) + (c.audio.dur ? ' / ' + fmtT(c.audio.dur) : '') + ' · MP3-Stimme' : 'Gerätestimme';
  var r = document.querySelectorAll('#snCh [data-ch]'); for (var i = 0; i < r.length; i++) r[i].classList.toggle('on', +r[i].getAttribute('data-ch') === SN.i);
}
function fmtMin(s) { return Math.max(1, Math.round(s / 60)) + ' Min.'; }
function snDate(ep) { var d = new Date(ep.date + 'T12:00:00'); return d.toLocaleDateString('de-CH', { weekday: 'long', day: 'numeric', month: 'long' }); }
function viewSendung() {
  var v = $('view'), sh = SN.show, S = SN_SHOW[sh];
  if (!SN.docs[sh]) {
    v.innerHTML = '<h2>' + S.icon + ' ' + S.label + '</h2><p class="tiny">Lade …</p>';
    getJSON(S.file + '?t=' + Math.floor(Date.now() / 600e3)).then(function (d) { SN.docs[sh] = d || { episodes: [] }; (SN.docs[sh].episodes || []).forEach(function (e) { e.show = sh; }); if (snHere()) viewSendung(); }, function () { SN.docs[sh] = { episodes: [], err: 1 }; if (snHere()) viewSendung(); });
    return;
  }
  SN.doc = SN.docs[sh];
  var eps = SN.doc.episodes || [];
  if (!eps.length) { v.innerHTML = '<h2>' + S.icon + ' ' + S.label + '</h2><div class="banner">' + (SN.doc.err ? 'Der Podcast konnte nicht geladen werden.' : 'Noch keine Episode vorhanden.') + '</div><a class="small" href="' + S.back + '">‹ Zurück</a>'; return; }
  if (!SN.ep || eps.indexOf(SN.ep) < 0) snSel(eps[0]);
  var ep = SN.ep, h = '<a class="small" href="' + S.back + '">' + S.backT + '</a><h2>' + S.icon + ' ' + esc(ep.title) + '</h2>';
  h += '<p class="tiny">' + (sh === 'ent' ? 'Auffällige Aktien ausserhalb deiner Liste: Gewinner, Chancen (Ø Kursziel mind. 30 % höher, mind. 8 Analysten), schlecht bewertete Aktien, Verlierer. ' : 'Nur deine Aktien: Meldungen zu Produkten, Partnern, Aufträgen, Quartalszahlen, Wochenrückblick. ') + (ep.full ? 'Eine durchgehende MP3. ' : '') + fmtMin(snEpDur(ep)) + ' · ' + ep.chapters.length + ' Kapitel · Stimme: Leni (Schweiz). Erstellt ' + new Date(ep.generated_at).toLocaleString('de-CH', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) + '.</p>';
  h += '<div class="podCtl snCtl"><div><b id="snNow"></b><br><span id="snInfo" class="tiny"></span></div>' +
    '<button type="button" id="snPP" class="podBtn" style="margin:8px 0">▶ Abspielen</button>' +
    '<div class="podRow"><button type="button" id="snPrev" aria-label="Vorheriges Kapitel">⏮ Kapitel</button><button type="button" id="snNextS" aria-label="Nächste Aktie">⏭ Aktie</button><button type="button" id="snNext" aria-label="Nächstes Kapitel">Kapitel ⏭</button></div>' +
    rateHtml() + '<button type="button" class="txtBtn" data-txt="sendung">📄 Als Text / PDF</button></div>';
  h += '<h3>Kapitel</h3><div id="snCh" class="snList">' + ep.chapters.map(function (c, i) { return '<button type="button" class="snRow" data-ch="' + i + '"><span>' + (i + 1) + '. ' + esc(c.name) + '</span><span class="tiny">' + (c.audio && c.audio.dur ? fmtT(c.audio.dur) : '') + '</span></button>'; }).join('') + '</div>';
  h += '<h3>Episoden</h3><div class="snList">' + eps.map(function (e) { var d = snEpDur(e), dn = snDone(e); return '<button type="button" class="snRow' + (e.id === ep.id ? ' on' : '') + '" data-ep="' + esc(e.id) + '"><span>' + (sh === 'ent' ? (e.kind === 'woche' ? '🧠 Woche' : '🧠 Zum Nachdenken') : e.kind === 'woche' ? '📅 Wochenrückblick' : '☀️ Morgen') + ' · ' + esc(snDate(e)) + '</span><span class="tiny">' + fmtMin(d) + (dn > 5 ? ' · gehört ' + Math.min(100, Math.round(dn / Math.max(d, 1) * 100)) + '%' : '') + '</span></button>'; }).join('') + '</div>';
  h += '<p class="disc">Zum Lernen, keine Anlageberatung. Erstellt nur aus abgerufenen Daten (' + esc(SN.doc.source || 'Yahoo Finance, SEC EDGAR, Schlagzeilen') + '). Text: ' + esc(ep.writer || '') + '. Beträge in USD. Fehlt etwas, wird es gesagt.</p>';
  v.innerHTML = h; window.scrollTo(0, 0);
  $('snPP').onclick = function () { SN.playing ? snPause() : snPlay(); };
  $('snPrev').onclick = function () { snGo(SN.i - 1); };
  $('snNext').onclick = function () { snGo(SN.i + 1); };
  $('snNextS').onclick = function () { snNextStock(1); };
  var r = v.querySelectorAll('[data-ch]'); for (var i = 0; i < r.length; i++) r[i].onclick = function () { snGo(+this.getAttribute('data-ch')); };
  var q = v.querySelectorAll('[data-ep]'); for (var j = 0; j < q.length; j++) q[j].onclick = function () { var id = this.getAttribute('data-ep'); if (id === SN.ep.id) return; snSel(eps.filter(function (e) { return e.id === id; })[0]); viewSendung(); };
  snUI();
}
var _podPlay1 = podPlay; podPlay = function () { if (SN.playing) snPause(); return _podPlay1.apply(this, arguments); };
var _entPlay1 = entPlay; entPlay = function () { if (SN.playing) snPause(); return _entPlay1.apply(this, arguments); };
var _plAP1 = plAudioPlay; plAudioPlay = function () { if (SN.playing) snPause(); return _plAP1.apply(this, arguments); };
var _plSp1 = plSpeak; plSpeak = function () { if (SN.playing) snPause(); return _plSp1.apply(this, arguments); };
var _txtDoc1 = txtDoc; txtDoc = function (what) {
  if (what !== 'sendung') return _txtDoc1(what);
  var ep = SN.ep || {}; return { title: 'Aktien-Radar ' + (ep.title || 'Podcast'), parts: (ep.chapters || []).map(function (c) { return { h: c.name, t: c.say }; }) };
};
})();
