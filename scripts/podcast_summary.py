"""Podcasts: Link (YouTube, Podcast-Folge/Audio, Artikel) -> deutsche Kurzfassung + wichtigste Punkte mit Originalzitat und Zeitmarke.
Aufruf durch .github/workflows/podcast-issue.yml (Issue "podcast: <link>" oder "podcast-delete: <id>").
Nur Standardbibliothek (+ ffmpeg/ffprobe fuer Audio). Gemini-Gratisstufe, Schluessel aus env GEMINI_API_KEY (wird nie ausgegeben).
Ergebnis: data/podcasts.json  {"generated_at":..., "items":[...]} (neueste zuerst).
Schreibt /tmp/summary.md (Antwort ans Issue) und /tmp/state (ok|fehler)."""
import json, os, re, sys, time, hashlib, html, subprocess, tempfile, urllib.request, urllib.error, urllib.parse
from datetime import datetime, timezone

API = "https://generativelanguage.googleapis.com/v1beta"
UPLOAD = "https://generativelanguage.googleapis.com/upload/v1beta/files"
# nur Modelle, die im Gratis-Kontingent laufen (wie scripts/ai_summary.py); erstes verfuegbares gewinnt
# (gemini-2.5-* ist fuer neue Nutzer abgeschaltet, Stand Dez. 2026)
MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-flash-lite-latest", "gemini-2.5-flash-lite"]
PATH = "data/podcasts.json"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
MAX_S = 3 * 3600          # laenger als 3 Std: ablehnen
CHUNK_S = 50 * 60         # laengere Quellen in 50-Min-Teilen verarbeiten (Gratis-Tokenlimit pro Minute)
KEY = os.environ.get("GEMINI_API_KEY", "")


class Fehler(Exception):
    """Fehler mit verstaendlichem deutschem Text fuer die App."""


def log(*a): print(*a, flush=True)
def now_iso(): return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
def ss(x): return str(x or "").strip().replace("ß", "ss")


def http(url, data=None, headers=None, timeout=60, method=None):
    h = {"User-Agent": UA, "Accept-Language": "de-CH,de;q=0.9,en;q=0.8"}
    h.update(headers or {})
    req = urllib.request.Request(url, data=data, headers=h, method=method)
    return urllib.request.urlopen(req, timeout=timeout)


def get_text(url, timeout=40):
    with http(url, timeout=timeout) as r:
        ct = r.headers.get("Content-Type", "")
        raw = r.read(8_000_000)
        cs = re.search(r"charset=([\w-]+)", ct)
        return raw.decode(cs.group(1) if cs else "utf-8", "replace"), ct, r.geturl()


def gerr(e):
    if isinstance(e, urllib.error.HTTPError):
        try: msg = json.loads(e.read()).get("error", {}).get("message", "")
        except Exception: msg = ""
        return e.code, msg[:300]
    return 0, str(e)[:300]


# ---------- Quellen erkennen ----------
def yt_id(url):
    m = re.search(r"(?:youtube\.com/(?:watch\?(?:.*&)?v=|shorts/|live/|embed/)|youtu\.be/|music\.youtube\.com/watch\?v=)([\w-]{11})", url)
    return m.group(1) if m else None


def yt_meta(vid):
    meta = {"titel": "", "quelle": "", "dauer_s": 0, "datum": ""}
    try:
        with http("https://www.youtube.com/oembed?format=json&url=" + urllib.parse.quote("https://www.youtube.com/watch?v=" + vid), timeout=20) as r:
            o = json.loads(r.read()); meta["titel"] = o.get("title", ""); meta["quelle"] = o.get("author_name", "")
    except Exception as e:
        code, _ = gerr(e)
        if code in (401, 403, 404): raise Fehler("Das YouTube-Video ist privat, gelöscht oder nicht öffentlich. Bitte ein öffentliches Video verwenden.")
    try:   # 1) YouTube-Player-Schnittstelle (liefert Dauer/Datum auch dort, wo die Seite 429 meldet)
        for cn, cv in (("WEB", "2.20241201.00.00"), ("MWEB", "2.20241202.07.00")):
            body = json.dumps({"videoId": vid, "context": {"client": {"clientName": cn, "clientVersion": cv, "hl": "en"}}}).encode()
            with http("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", data=body, headers={"Content-Type": "application/json"}, timeout=25) as r:
                o = json.loads(r.read())
            if (o.get("videoDetails") or {}).get("lengthSeconds"): break
            log("YouTube-Player", cn, (o.get("playabilityStatus") or {}).get("status"))
        vd = o.get("videoDetails") or {}; mf = (o.get("microformat") or {}).get("playerMicroformatRenderer") or {}
        meta["dauer_s"] = int(vd.get("lengthSeconds") or 0); meta["datum"] = (mf.get("publishDate") or mf.get("uploadDate") or "")[:10]
        meta["titel"] = meta["titel"] or vd.get("title", ""); meta["quelle"] = meta["quelle"] or vd.get("author", "")
        if vd.get("isLive") or vd.get("isLiveContent") and not meta["dauer_s"]: raise Fehler("Das ist eine laufende Live-Sendung. Bitte nach dem Ende nochmals versuchen.")
        if meta["dauer_s"]: return meta
    except Fehler: raise
    except Exception as e: log("YouTube-Player nicht lesbar:", gerr(e))
    try:
        t, _, _ = get_text("https://www.youtube.com/watch?v=%s&hl=en" % vid, timeout=25)
        m = re.search(r'"lengthSeconds":"(\d+)"', t); meta["dauer_s"] = int(m.group(1)) if m else 0
        m = re.search(r'"(?:publishDate|uploadDate)":"(\d{4}-\d\d-\d\d)', t); meta["datum"] = m.group(1) if m else ""
        if '"isLiveContent":true' in t and '"isLive":true' in t: raise Fehler("Das ist eine laufende Live-Sendung. Bitte nach dem Ende nochmals versuchen.")
    except Fehler: raise
    except Exception as e: log("YouTube-Seite nicht lesbar:", gerr(e))
    return meta


def apple_audio(url):
    m = re.search(r"/id(\d+)", url); ep = re.search(r"[?&]i=(\d+)", url)
    if not m: return None
    with http("https://itunes.apple.com/lookup?id=%s&entity=podcastEpisode&limit=300" % m.group(1), timeout=30) as r:
        res = json.loads(r.read()).get("results", [])
    show = next((x for x in res if x.get("wrapperType") == "track" and x.get("kind") == "podcast"), {})
    eps = [x for x in res if x.get("kind") == "podcast-episode" or x.get("wrapperType") == "podcastEpisode"]
    e = next((x for x in eps if ep and str(x.get("trackId")) == ep.group(1)), None) or (eps[0] if eps and not ep else None)
    if not e:
        feed = show.get("feedUrl")
        if feed: return rss_audio(feed, want_title=None)
        raise Fehler("Diese Podcast-Folge wurde bei Apple Podcasts nicht gefunden. Bitte den Link zur einzelnen Folge verwenden.")
    return {"audio": e.get("episodeUrl"), "titel": e.get("trackName", ""), "quelle": e.get("collectionName", "") or show.get("collectionName", ""),
            "dauer_s": int((e.get("trackTimeMillis") or 0) / 1000), "datum": (e.get("releaseDate") or "")[:10]}


def rss_audio(feed_url, want_title=None, text=None):
    if text is None: text, _, _ = get_text(feed_url)
    items = re.findall(r"<item[\s>].*?</item>", text, re.S)
    if not items: return None
    pick = items[0]
    if want_title:
        for it in items:
            if want_title.lower()[:40] in html.unescape(it).lower(): pick = it; break
    enc = re.search(r'<enclosure[^>]+url="([^"]+)"', pick)
    if not enc: return None
    t = re.search(r"<title>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?</title>", pick, re.S)
    ch = re.search(r"<channel>.*?<title>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?</title>", text, re.S)
    d = re.search(r"<pubDate>(.*?)</pubDate>", pick)
    datum = ""
    if d:
        try: datum = datetime.strptime(d.group(1).strip()[:25].strip(), "%a, %d %b %Y %H:%M:%S").strftime("%Y-%m-%d")
        except Exception: pass
    return {"audio": html.unescape(enc.group(1)), "titel": html.unescape(t.group(1).strip()) if t else "",
            "quelle": html.unescape(ch.group(1).strip()) if ch else "", "dauer_s": 0, "datum": datum}


def html_text(page):
    p = re.sub(r"(?is)<(script|style|noscript|svg|nav|footer|header|aside|form)[^>]*>.*?</\1>", " ", page)
    art = re.search(r"(?is)<article[^>]*>(.*?)</article>", p)
    body = art.group(1) if art and len(art.group(1)) > 2000 else p
    body = re.sub(r"(?i)<(br|p|div|h\d|li)[^>]*>", "\n", body)
    t = html.unescape(re.sub(r"<[^>]+>", " ", body))
    t = re.sub(r"[ \t\r\f\v]+", " ", t); t = re.sub(r"\n\s*\n+", "\n\n", t)
    return t.strip()


def meta_tag(page, prop):
    m = re.search(r'<meta[^>]+(?:property|name)=["\']%s["\'][^>]+content=["\']([^"\']+)' % re.escape(prop), page, re.I) or \
        re.search(r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+(?:property|name)=["\']%s["\']' % re.escape(prop), page, re.I)
    return html.unescape(m.group(1)).strip() if m else ""


def detect(url):
    """-> dict kind=youtube|audio|artikel plus Metadaten."""
    if not re.match(r"^https?://", url): raise Fehler("Das ist kein gültiger Link. Er muss mit https:// beginnen.")
    host = urllib.parse.urlparse(url).netloc.lower()
    if "spotify.com" in host:
        raise Fehler("Spotify lässt sich nicht lesen (geschützt). Bitte denselben Podcast als YouTube- oder Apple-Podcasts-Link einfügen.")
    if "audible." in host or "netflix." in host:
        raise Fehler("Diese Seite ist geschützt und lässt sich nicht lesen.")
    vid = yt_id(url)
    if vid:
        m = yt_meta(vid); m.update(kind="youtube", vid=vid, basis="https://www.youtube.com/watch?v=" + vid); return m
    if "podcasts.apple.com" in host:
        a = apple_audio(url)
        if a: a.update(kind="audio", basis=a["audio"]); return a
    if re.search(r"\.(mp3|m4a|aac|ogg|opus|wav)(\?|$)", url, re.I):
        return {"kind": "audio", "audio": url, "basis": url, "titel": urllib.parse.unquote(url.split("?")[0].rsplit("/", 1)[-1]), "quelle": host, "dauer_s": 0, "datum": ""}
    try:
        page, ct, final = get_text(url)
    except Exception as e:
        code, msg = gerr(e)
        if code in (401, 403): raise Fehler("Die Seite verweigert den Zugriff (Anmeldung oder Bezahlschranke). Bitte einen frei zugänglichen Link verwenden.")
        if code == 404: raise Fehler("Die Seite wurde nicht gefunden (Fehler 404). Bitte den Link prüfen.")
        raise Fehler("Die Seite lässt sich nicht öffnen (%s). Bitte später nochmals versuchen oder einen anderen Link verwenden." % (code or "keine Verbindung"))
    if "xml" in ct or re.match(r"\s*<\?xml|\s*<rss", page):
        a = rss_audio(url, text=page)
        if a: a.update(kind="audio", basis=a["audio"]); return a
    titel = meta_tag(page, "og:title") or (re.search(r"(?is)<title[^>]*>(.*?)</title>", page) or [None, ""])[1]
    titel = html.unescape(str(titel)).strip()
    quelle = meta_tag(page, "og:site_name") or host.replace("www.", "")
    datum = (meta_tag(page, "article:published_time") or meta_tag(page, "datePublished"))[:10]
    if not datum:
        m = re.search(r'"datePublished"\s*:\s*"(\d{4}-\d\d-\d\d)', page); datum = m.group(1) if m else ""
    audio = meta_tag(page, "og:audio") or meta_tag(page, "og:audio:url") or meta_tag(page, "twitter:player:stream")
    if not audio:
        m = re.search(r'(?:src|href|contentUrl|"url")\s*[=:]\s*["\'](https?://[^"\']+?\.(?:mp3|m4a)(?:\?[^"\']*)?)["\']', page, re.I)
        audio = html.unescape(m.group(1)) if m else ""
    text = html_text(page)
    words = len(text.split())
    emb = re.search(r"(?:youtube\.com/embed/|youtube-nocookie\.com/embed/|youtu\.be/)([\w-]{11})", page)
    if audio and words < 2500:
        return {"kind": "audio", "audio": urllib.parse.urljoin(final, audio), "basis": urllib.parse.urljoin(final, audio), "titel": titel, "quelle": quelle, "dauer_s": 0, "datum": datum, "seite": final}
    if words >= 250:
        return {"kind": "artikel", "text": text[:120000], "basis": final, "titel": titel, "quelle": quelle, "dauer_s": int(words / 200 * 60), "datum": datum, "woerter": words}
    if emb:
        m = yt_meta(emb.group(1)); m.update(kind="youtube", vid=emb.group(1), basis="https://www.youtube.com/watch?v=" + emb.group(1)); return m
    if audio:
        return {"kind": "audio", "audio": urllib.parse.urljoin(final, audio), "basis": urllib.parse.urljoin(final, audio), "titel": titel, "quelle": quelle, "dauer_s": 0, "datum": datum}
    raise Fehler("Auf dieser Seite habe ich weder Text noch Audio noch Video gefunden (vielleicht nur mit Anmeldung sichtbar). Bitte einen YouTube-, Apple-Podcasts- oder Artikel-Link verwenden.")


# ---------- Gemini ----------
def gpost(path, body, timeout=600):
    req = urllib.request.Request(API + path, data=json.dumps(body).encode(), headers={"Content-Type": "application/json", "x-goog-api-key": KEY})
    with urllib.request.urlopen(req, timeout=timeout) as r: return json.loads(r.read())


MODEL_OK = []


def gen(parts, max_tokens=8192):
    body = {"contents": [{"role": "user", "parts": parts}],
            "generationConfig": {"responseMimeType": "application/json", "temperature": 0.15, "maxOutputTokens": max_tokens,
                                 "mediaResolution": "MEDIA_RESOLUTION_LOW"}}
    last = ""
    order = (MODEL_OK or MODELS) + [x for x in MODELS if x not in MODEL_OK]
    for runde in range(2):
      for m in order:
        for attempt in range(3):
            try:
                d = gpost("/models/%s:generateContent" % m, body)
                cand = (d.get("candidates") or [{}])[0]
                txt = "".join(p.get("text", "") for p in (cand.get("content") or {}).get("parts", []) if not p.get("thought"))
                mm = re.search(r"\{.*\}", txt, re.S)
                if not mm: raise ValueError("keine JSON-Antwort (%s)" % cand.get("finishReason"))
                MODEL_OK[:] = [m]; log("Modell", m, "Tokens", (d.get("usageMetadata") or {}).get("totalTokenCount"))
                return json.loads(mm.group(0)), m
            except urllib.error.HTTPError as e:
                code, msg = gerr(e); last = "%s %s" % (code, msg); log("Gemini", m, code, msg[:200])
                if code == 404 or (code == 400 and "model" in msg.lower() and "not" in msg.lower()): break   # Modell gibt es nicht -> naechstes
                if code == 429: time.sleep(35 * (attempt + 1)); continue
                if code in (500, 503, 504): time.sleep(15 * (attempt + 1) + 30 * runde); continue
                if code == 400 and re.search(r"token|too long|exceed", msg, re.I): raise Fehler("Die Quelle ist für die Gratis-KI zu lang. Bitte eine kürzere Folge (unter 2 Stunden) verwenden.")
                if code in (400, 403) and re.search(r"video|youtube|file|access|permission|private", msg, re.I): raise Fehler("Die KI kann dieses Video nicht öffnen (privat, altersbeschränkt oder gesperrt).")
                break
            except (ValueError, json.JSONDecodeError) as e:
                last = str(e); log("Antwort unbrauchbar", m, e); time.sleep(5); continue
            except Exception as e:
                last = str(e)[:200]; log("Netzfehler", m, last); time.sleep(10); continue
      time.sleep(30)
    if "429" in last: raise Fehler("Die Gratis-KI ist gerade ausgelastet (Tageslimit). Bitte in ein paar Stunden nochmals «Zusammenfassen» tippen.")
    raise Fehler("Die KI hat keine brauchbare Antwort geliefert. Bitte später nochmals versuchen.")


def upload_file(path, mime):
    size = os.path.getsize(path)
    h = {"x-goog-api-key": KEY, "X-Goog-Upload-Protocol": "resumable", "X-Goog-Upload-Command": "start",
         "X-Goog-Upload-Header-Content-Length": str(size), "X-Goog-Upload-Header-Content-Type": mime, "Content-Type": "application/json"}
    req = urllib.request.Request(UPLOAD, data=json.dumps({"file": {"display_name": os.path.basename(path)}}).encode(), headers=h)
    with urllib.request.urlopen(req, timeout=60) as r: up = r.headers.get("x-goog-upload-url")
    with open(path, "rb") as f: data = f.read()
    req = urllib.request.Request(up, data=data, headers={"Content-Length": str(size), "X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize"})
    with urllib.request.urlopen(req, timeout=600) as r: fobj = json.loads(r.read())["file"]
    for _ in range(60):
        if fobj.get("state") == "ACTIVE": break
        if fobj.get("state") == "FAILED": raise Fehler("Die Audio-Datei konnte von der KI nicht gelesen werden.")
        time.sleep(5)
        req = urllib.request.Request(API + "/" + fobj["name"], headers={"x-goog-api-key": KEY})
        with urllib.request.urlopen(req, timeout=30) as r: fobj = json.loads(r.read())
    return fobj


def delete_file(fobj):
    try:
        req = urllib.request.Request(API + "/" + fobj["name"], headers={"x-goog-api-key": KEY}, method="DELETE")
        urllib.request.urlopen(req, timeout=30).close()
    except Exception: pass


REGELN = """Regeln (sehr wichtig):
- Nichts erfinden. Nur was in der Quelle wirklich gesagt bzw. geschrieben wird. Keine eigenen Meinungen, keine Anlageberatung.
- Alles auf Deutsch (Schweizer Schreibweise: immer "ss", nie "ß"), einfache, klare Sätze.
- Zu JEDEM Punkt ein kurzes wörtliches Originalzitat (max. 25 Wörter) in der ORIGINALSPRACHE der Quelle, nicht übersetzt.
- Zeitmarke "zeit" im Format MM:SS (bzw. H:MM:SS) ab Beginn %(bezug)s, genau dort, wo das Zitat gesagt wird. %(zeitregel)s Nie eine Zeit nach dem Ende der Aufnahme.
- Bist du bei einer Stelle unsicher (schlecht verständlich, Zahl unklar, Zitat nicht ganz sicher wörtlich), setze "unsicher": true.
- Zahlen, Daten und Namen exakt wie gesagt (z. B. "November 20" = 20. November, nicht das Jahr 2020). Namen richtig schreiben (wie im Titel/Kanal).
- Kurse, Kursziele und Beträge zu Aktien: so wie genannt, mit Währung (betrag als Zahl, waehrung als ISO-Code, z. B. USD, EUR, CHF).
"""

SCHEMA = """Antworte NUR mit JSON in genau diesem Format:
{"titel": "kurzer deutscher Titel", "sprecher": ["Name (Rolle)"], "sprache": "ISO-Code der Quelle, z. B. en oder de",
 "kurzfassung": "3 bis 5 Sätze auf Deutsch",
 "punkte": [{"text": "wichtiger Punkt auf Deutsch (1-2 Sätze)", "zitat": "Originalzitat", "zeit": "02:03", "unsicher": false}],
 "firmen": [{"name": "Firma", "ticker": "Börsenkürzel falls bekannt, sonst leer", "aussage": "was über die Firma/Aktie gesagt wird (Deutsch)", "zitat": "Originalzitat", "zeit": "07:36", "kurs": {"betrag": 0, "waehrung": "USD", "art": "Kursziel|Kurs|leer"}, "unsicher": false}],
 "dauer": "Gesamtlänge der Aufnahme als MM:SS bzw. H:MM:SS (leer bei Text)",
 "hinweis": "kurzer Hinweis auf schwer verständliche/ungenaue Stellen, sonst leer"}
punkte: 5 bis 10 (die wichtigsten, in zeitlicher Reihenfolge). firmen: nur Firmen/Aktien, über die eine Aussage gemacht wird (sonst leere Liste)."""


def prompt_for(meta, teil=None):
    kind = meta["kind"]
    zeitregel = "Bei Text-Quellen (Artikel) immer leer lassen." if kind == "artikel" else "Prüfe die Zeitmarke genau."
    bezug = "dieses Ausschnitts" if teil else ("der Aufnahme" if kind != "artikel" else "(bei Artikeln 0)")
    p = "Du bist ein sorgfältiger Finanzjournalist. Fasse diese Quelle für einen Schweizer Privatanleger zusammen.\n"
    p += "Quelle: %s | Titel: %s | Kanal/Sendung: %s | Veröffentlicht: %s\n" % ({"youtube": "YouTube-Video", "audio": "Podcast-Audio", "artikel": "Artikel"}[kind], meta.get("titel", ""), meta.get("quelle", ""), meta.get("datum") or "unbekannt")
    if teil: p += "Dies ist Teil %d von %d (von %s bis %s der ganzen Aufnahme). Zeitmarken relativ zum Beginn DIESES Ausschnitts.\n" % (teil[0], teil[1], mmss(teil[2]), mmss(teil[3]))
    return p + REGELN % {"bezug": bezug, "zeitregel": zeitregel} + SCHEMA


def mmss(s):
    s = int(s or 0); h, r = divmod(s, 3600); m, x = divmod(r, 60)
    return "%d:%02d:%02d" % (h, m, x) if h else "%d:%02d" % (m, x)


def merge(meta, teile):
    if len(teile) == 1: return teile[0]
    p = ("Hier sind Zusammenfassungen von %d aufeinanderfolgenden Teilen derselben Quelle (Titel: %s). Fasse sie zu EINER Zusammenfassung zusammen. "
         "Übernimm Zitate und Zeitmarken UNVERÄNDERT aus den Teilen (Feld zeit_s, Sekunden, schon absolut; gib es als \"zeit_s\" zurück). Wähle die 5 bis 10 wichtigsten Punkte insgesamt. Nichts hinzuerfinden.\n" % (len(teile), meta.get("titel", "")))
    p += SCHEMA + "\n\nTeile:\n" + json.dumps(teile, ensure_ascii=False)
    out, _ = gen([{"text": p}])
    return out


def fix_times(res, start, laenge):
    """Zeitmarken eines Ausschnitts absolut machen (Modell gibt manchmal schon absolute Zeiten)."""
    xs = [e for e in (res.get("punkte") or []) + (res.get("firmen") or []) if isinstance(e, dict)]
    for e in xs:
        if e.get("zeit_s") in (None, "") and e.get("zeit") not in (None, ""): e["zeit_s"] = to_s(e.get("zeit"))
    absolut = any((to_s(e.get("zeit_s")) or 0) > laenge + 30 for e in xs)
    for e in xs:
        t = to_s(e.get("zeit_s"))
        if t is not None: e["zeit_s"] = t if absolut else t + start
    return res


def to_s(v):
    if v is None or v == "": return None
    if isinstance(v, (int, float)): return int(v)
    m = re.match(r"^(?:(\d+):)?(\d+):(\d\d)$", str(v).strip())
    if m: return int(m.group(1) or 0) * 3600 + int(m.group(2)) * 60 + int(m.group(3))
    try: return int(float(v))
    except Exception: return None


def run_youtube(meta):
    url = meta["basis"]; dur = meta.get("dauer_s") or 0
    if dur > MAX_S: raise Fehler("Das Video ist länger als 3 Stunden. Das schafft die Gratis-KI nicht.")
    if dur <= CHUNK_S + 600:
        part = {"file_data": {"file_uri": url}, "video_metadata": {"fps": 0.05}}
        out, m = gen([part, {"text": prompt_for(meta)}]); return [fix_times(out, 0, dur or 10 ** 6)], m
    n = -(-dur // CHUNK_S); teile = []
    for i in range(n):
        a, b = i * CHUNK_S, min(dur, (i + 1) * CHUNK_S)
        part = {"file_data": {"file_uri": url}, "video_metadata": {"fps": 0.05, "start_offset": "%ds" % a, "end_offset": "%ds" % b}}
        out, m = gen([part, {"text": prompt_for(meta, (i + 1, n, a, b))}]); teile.append(fix_times(out, a, b - a)); time.sleep(8)
    return teile, m


def run_audio(meta):
    tmp = tempfile.mkdtemp()
    src = os.path.join(tmp, "src")
    try:
        with http(meta["audio"], timeout=120) as r, open(src, "wb") as f:
            total = 0
            while True:
                b = r.read(1 << 20)
                if not b: break
                total += len(b); f.write(b)
                if total > 600 * (1 << 20): raise Fehler("Die Audio-Datei ist zu gross (über 600 MB).")
    except Fehler: raise
    except Exception as e:
        code, _ = gerr(e); raise Fehler("Die Audio-Datei lässt sich nicht herunterladen (%s)." % (code or "keine Verbindung"))
    try:
        dur = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", src], capture_output=True, text=True, timeout=120).stdout.strip() or 0)
    except Exception: dur = 0
    if dur <= 0: raise Fehler("Die Datei ist keine lesbare Audio-Datei.")
    if dur > MAX_S: raise Fehler("Die Folge ist länger als 3 Stunden. Das schafft die Gratis-KI nicht.")
    meta["dauer_s"] = int(dur)
    n = max(1, -(-int(dur) // CHUNK_S)); teile = []; m = ""
    for i in range(n):
        a = i * CHUNK_S; b = min(int(dur), (i + 1) * CHUNK_S)
        out_p = os.path.join(tmp, "teil%d.mp3" % i)
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", str(a), "-t", str(b - a), "-i", src, "-ac", "1", "-ar", "16000", "-b:a", "32k", out_p], check=True, timeout=900)
        fobj = upload_file(out_p, "audio/mpeg")
        try:
            out, m = gen([{"file_data": {"file_uri": fobj["uri"], "mime_type": "audio/mpeg"}}, {"text": prompt_for(meta, (i + 1, n, a, b) if n > 1 else None)}])
        finally: delete_file(fobj)
        teile.append(fix_times(out, a, b - a)); time.sleep(6)
    return teile, m


def run_artikel(meta):
    out, m = gen([{"text": prompt_for(meta) + "\n\nText der Quelle:\n" + meta["text"]}])
    for e in (out.get("punkte") or []) + (out.get("firmen") or []):
        if isinstance(e, dict): e["zeit_s"] = None
    return [out], m


# ---------- Aufbereiten ----------
def load_fx():
    try: return (json.load(open("data/fx.json")) or {}).get("per_usd") or {}
    except Exception: return {}


def kurs_usd(k, fx):
    if not isinstance(k, dict): return ""
    try: b = float(k.get("betrag") or 0)
    except Exception: b = 0
    if not b: return ""
    cur = str(k.get("waehrung") or "USD").upper().strip(); art = ss(k.get("art")).replace("leer", "").strip("| ")
    if cur in ("USD", "US$", "$"): return ("%s: " % art if art else "") + "%s USD" % fmt_num(b)
    r = fx.get(cur)
    if not r: return ("%s: " % art if art else "") + "%s %s (nicht umgerechnet)" % (fmt_num(b), cur)
    return ("%s: " % art if art else "") + "ca. %s USD (genannt: %s %s)" % (fmt_num(b / r), fmt_num(b), cur)


def fmt_num(x):
    s = ("%.2f" % x) if x < 100 else ("%.0f" % x)
    s = s.rstrip("0").rstrip(".") if "." in s else s
    ip, _, dp = s.partition(".")
    ip = "{:,}".format(int(ip)).replace(",", "’")
    return ip + ("." + dp if dp else "")


LANG = {"en": "Englisch", "de": "Deutsch", "fr": "Französisch", "it": "Italienisch", "es": "Spanisch", "ja": "Japanisch", "zh": "Chinesisch", "pt": "Portugiesisch", "nl": "Niederländisch", "ko": "Koreanisch", "ru": "Russisch", "ar": "Arabisch", "tr": "Türkisch", "hi": "Hindi", "pl": "Polnisch", "sv": "Schwedisch"}


def zt(e):
    t = to_s(e.get("zeit_s"))
    return t if t is not None else to_s(e.get("zeit"))


def clean(res, meta, fx):
    for e in [x for x in res.get("firmen") or [] if isinstance(x, dict)]: e["zeit_s"] = zt(e)
    lang = str(res.get("sprache") or "").lower()[:2] or "de"
    def pt(e):
        return {"text": ss(e.get("text")), "zitat": str(e.get("zitat") or "").strip().strip('"„“'), "zeit_s": zt(e), "unsicher": bool(e.get("unsicher"))}
    punkte = [pt(e) for e in (res.get("punkte") or []) if isinstance(e, dict) and e.get("text")][:10]
    if meta["kind"] != "artikel": punkte.sort(key=lambda e: e["zeit_s"] if e["zeit_s"] is not None else 10 ** 7)
    if not meta.get("dauer_s") and meta["kind"] != "artikel": meta["dauer_s"] = to_s(res.get("dauer")) or to_s(res.get("dauer_s")) or 0
    lim = meta.get("dauer_s") or 0
    if lim:   # Zeitmarken nach dem Ende sind sicher falsch -> weglassen und als unsicher markieren
        for e in punkte + [f for f in res.get("firmen") or [] if isinstance(f, dict)]:
            t = to_s(e.get("zeit_s"))
            if t is not None and t > lim + 5: e["zeit_s"] = None; e["unsicher"] = True
    firmen = []
    for e in (res.get("firmen") or [])[:15]:
        if not isinstance(e, dict) or not e.get("name"): continue
        firmen.append({"name": ss(e.get("name")), "ticker": ss(e.get("ticker")).upper()[:12], "aussage": ss(e.get("aussage")),
                       "zitat": str(e.get("zitat") or "").strip().strip('"„“'), "zeit_s": e.get("zeit_s"),
                       "kurs_usd": kurs_usd(e.get("kurs"), fx), "unsicher": bool(e.get("unsicher"))})
    if not punkte: raise Fehler("Die KI hat in dieser Quelle keine verwertbaren Punkte gefunden.")
    return {"titel": ss(res.get("titel")) or ss(meta.get("titel")), "titel_original": meta.get("titel", ""),
            "sprecher": [ss(x) for x in (res.get("sprecher") or []) if x][:8], "sprache": lang, "sprache_name": LANG.get(lang, lang.upper()),
            "kurzfassung": ss(res.get("kurzfassung")), "punkte": punkte, "firmen": firmen, "hinweis": ss(res.get("hinweis"))}


def pid(url): return hashlib.sha1(norm(url).encode()).hexdigest()[:10]


def norm(url):
    u = url.strip()
    v = yt_id(u)
    if v: return "https://www.youtube.com/watch?v=" + v
    return re.sub(r"#.*$", "", u)


def load():
    try: d = json.load(open(PATH, encoding="utf-8"))
    except Exception: d = {}
    d.setdefault("items", []); return d


def save(d):
    d["generated_at"] = now_iso()
    d["items"].sort(key=lambda x: x.get("requested_at") or "", reverse=True)
    with open(PATH, "w", encoding="utf-8") as f: json.dump(d, f, ensure_ascii=False, indent=1)


def summary(txt, state):
    open("/tmp/summary.md", "w").write(txt); open("/tmp/state", "w").write(state)


def find_url(title, body):
    for s in (body or "", title or ""):
        m = re.search(r"https?://[^\s<>\"')\]]+", s)
        if m: return m.group(0).rstrip(".,;")
    return ""


def main():
    title = os.environ.get("ISSUE_TITLE", ""); body = os.environ.get("ISSUE_BODY", ""); num = os.environ.get("ISSUE_NUMBER", "")
    created = os.environ.get("ISSUE_CREATED", "") or now_iso()
    d = load()
    if title.lower().startswith("podcast-delete:"):
        ids = re.findall(r"\b[0-9a-f]{10}\b", title + " " + body)
        n = apply_op({"delete": ids}); summary("🗑️ Gelöscht: %d Eintrag/Einträge." % n, "ok"); return
    url = find_url(title, body)
    if not url: summary("❌ Kein Link gefunden. Bitte in der App einen Link einfügen.", "fehler"); return
    u = norm(url); i = pid(u)
    item = {"id": i, "url": u, "link_eingabe": url, "issue": int(num) if num.isdigit() else None, "requested_at": created, "status": "fehler"}
    t0 = time.time()
    try:
        if not KEY: raise Fehler("Die KI ist im Repository nicht eingerichtet.")
        meta = detect(url)
        for k_, rx in (("titel", r"(?m)^Titel:\s*(.+)$"), ("quelle", r"(?m)^Quelle:\s*(.+)$"), ("datum", r"(?m)^Datum:\s*(\d{4}-\d\d-\d\d)"), ("seite", r"(?m)^Seite:\s*(https?://\S+)")):
            mm = re.search(rx, body or "")
            if mm and (not meta.get(k_) or (k_ == "titel" and meta["kind"] == "audio")): meta[k_] = mm.group(1).strip()
        log("Art:", meta["kind"], "Dauer:", meta.get("dauer_s"), "Titel:", meta.get("titel", "")[:80])
        item.update(art=meta["kind"], quelle=ss(meta.get("quelle")), titel_original=meta.get("titel", ""), datum=meta.get("datum", ""), basis=meta.get("basis", u))
        if meta.get("seite"): item["seite"] = meta["seite"]
        if not meta.get("dauer_s") and meta["kind"] == "youtube": meta["dauer_s"] = 0
        teile, model = {"youtube": run_youtube, "audio": run_audio, "artikel": run_artikel}[meta["kind"]](meta)
        res = merge(meta, teile)
        item.update(clean(res, meta, load_fx()))
        item.update(status="fertig", dauer_s=int(meta.get("dauer_s") or 0), modell=model, teile=len(teile))
        if meta.get("woerter"): item["woerter"] = meta["woerter"]
        msg = "✅ Fertig: **%s** (%s, %d Punkte). In der App unter «Podcasts»." % (item["titel"], item["sprache_name"], len(item["punkte"]))
        state = "ok"
    except Fehler as e:
        item.update(fehler=str(e)); msg = "❌ " + str(e); state = "fehler"
    except Exception as e:
        log("Unerwarteter Fehler:", repr(e)[:300])
        item.update(fehler="Unerwarteter Fehler beim Verarbeiten. Bitte später nochmals versuchen."); msg = "❌ " + item["fehler"]; state = "fehler"
    item["done_at"] = now_iso(); item["sekunden"] = int(time.time() - t0)
    apply_op({"put": item}); summary(msg, state); log(msg)


OP = "/tmp/podcast-op.json"


def apply_op(op=None):
    """Aenderung auf den AKTUELLEN Stand von data/podcasts.json anwenden (auch nach git reset bei gleichzeitigen Laeufen)."""
    if op is None: op = json.load(open(OP))
    else: json.dump(op, open(OP, "w"), ensure_ascii=False)
    d = load(); n = 0
    if op.get("delete"):
        before = len(d["items"]); d["items"] = [x for x in d["items"] if x.get("id") not in op["delete"]]; n = before - len(d["items"])
    if op.get("put"):
        item = op["put"]; i = item["id"]
        old = next((x for x in d["items"] if x.get("id") == i), None)
        d["items"] = [x for x in d["items"] if x.get("id") != i]
        if item.get("status") != "fertig" and old and old.get("status") == "fertig":   # alte fertige Version behalten, nur Fehler vermerken
            old.update(letzter_fehler=item.get("fehler"), letzter_versuch=item["done_at"]); d["items"].append(old)
        else: d["items"].append(item)
        n = 1
    save(d); return n


if __name__ == "__main__":
    if "--apply" in sys.argv: apply_op()
    else: main()
