"""Podcast-/YouTube-Kanaele (Abos) fuer die Seite «Podcasts».
- Issue "kanal: <link>"           -> Kanal aufloesen und eintragen (YouTube @handle/Kanal-URL, Apple-Podcasts-Show, Spotify-Show mit oeffentlichem RSS, RSS-Feed)
- Issue "kanal-remove: <id>"      -> Kanal entfernen
- ohne Issue (Cron/Dispatch)      -> neue Folgen aller Kanaele holen (nur Listen, KEINE KI-Zusammenfassung)
Nur Standardbibliothek, kein Schluessel noetig. Ergebnis: data/podcast-kanaele.json. Antwort: /tmp/summary.md, /tmp/state."""
import json, os, re, sys, time, html, hashlib, urllib.parse
sys.path.insert(0, os.path.dirname(__file__))
from podcast_summary import http, get_text, gerr, yt_id, now_iso, find_url, Fehler, log, rss_audio  # noqa: F401

PATH = "data/podcast-kanaele.json"
MAX_FOLGEN = 30


def hid(s): return hashlib.sha1(s.encode()).hexdigest()[:10]


def tag(x, name):
    m = re.search(r"<%s(?:\s[^>]*)?>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?</%s>" % (re.escape(name), re.escape(name)), x, re.S)
    return html.unescape(m.group(1).strip()) if m else ""


def to_ymd(s):
    s = (s or "").strip()
    m = re.match(r"(\d{4}-\d\d-\d\d)", s)
    from datetime import datetime, timezone
    from email.utils import parsedate_to_datetime
    if m and "T" not in s[:19]: return m.group(1)
    try:
        d = datetime.fromisoformat(s.replace("Z", "+00:00")) if m else parsedate_to_datetime(s)
        if d.tzinfo is None: d = d.replace(tzinfo=timezone.utc)
        return d.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except Exception: return ""


def dur_s(v):
    v = (v or "").strip()
    if re.match(r"^\d+$", v): return int(v)
    m = re.match(r"^(?:(\d+):)?(\d+):(\d\d)$", v)
    return int(m.group(1) or 0) * 3600 + int(m.group(2)) * 60 + int(m.group(3)) if m else 0


# ---------- Aufloesen ----------
def resolve(url):
    if not re.match(r"^https?://", url): raise Fehler("Das ist kein gültiger Link. Er muss mit https:// beginnen.")
    host = urllib.parse.urlparse(url).netloc.lower()
    if "youtube.com" in host or "youtu.be" in host: return resolve_yt(url)
    if "podcasts.apple.com" in host: return resolve_apple(url)
    if "spotify.com" in host: return resolve_spotify(url)
    try: t, ct, final = get_text(url)
    except Exception as e: raise Fehler("Der Link lässt sich nicht öffnen (%s)." % (gerr(e)[0] or "keine Verbindung"))
    if not re.search(r"<rss|<feed", t[:3000]):
        m = re.search(r'<link[^>]+type=["\']application/rss\+xml["\'][^>]*href=["\']([^"\']+)', t, re.I) or re.search(r'<link[^>]+href=["\']([^"\']+)["\'][^>]*type=["\']application/rss\+xml', t, re.I)
        if not m: raise Fehler("Hier habe ich keinen Podcast-Feed gefunden. Bitte einen YouTube-Kanal, Apple-Podcasts-Link oder RSS-Feed einfügen.")
        final = urllib.parse.urljoin(final, html.unescape(m.group(1))); t, _, _ = get_text(final)
    ch = re.search(r"<channel>(.*?)<item", t, re.S)
    name = tag(ch.group(1), "title") if ch else tag(t, "title")
    seite = tag(ch.group(1), "link") if ch else ""
    bild = re.search(r'<itunes:image[^>]+href="([^"]+)"', t)
    return {"art": "podcast", "name": name or host, "url": seite or url, "feed": final, "bild": bild.group(1) if bild else ""}


def resolve_yt(url):
    v = yt_id(url)
    m = re.search(r"/channel/(UC[\w-]{22})", url)
    try:
        page, _, final = get_text(("https://www.youtube.com/watch?v=" + v) if v and not m else url.split("?")[0] if not m else "https://www.youtube.com/channel/" + m.group(1))
    except Exception as e:
        raise Fehler("Der YouTube-Kanal lässt sich nicht öffnen (%s). Bitte den Link prüfen." % (gerr(e)[0] or "keine Verbindung"))
    cid = m.group(1) if m else None
    if not cid:
        mm = (re.search(r'"channelId":"(UC[\w-]{22})"', page) if v else None) or re.search(r'"externalId":"(UC[\w-]{22})"', page) or \
             re.search(r'<link rel="canonical" href="https://www\.youtube\.com/channel/(UC[\w-]{22})"', page) or re.search(r'"browseId":"(UC[\w-]{22})"', page)
        if not mm: raise Fehler("Den YouTube-Kanal habe ich nicht gefunden. Bitte den Kanal-Link einfügen (z. B. https://www.youtube.com/@kanalname).")
        cid = mm.group(1)
    if v:  # Video-Link: Kanalseite nachladen
        page, _, _ = get_text("https://www.youtube.com/channel/" + cid)
    name = html.unescape((re.search(r'<meta property="og:title" content="([^"]+)"', page) or [None, ""])[1])
    bild = (re.search(r'<meta property="og:image" content="([^"]+)"', page) or [None, ""])[1]
    hdl = re.search(r'"canonicalBaseUrl":"/(@[^"]+)"', page) or re.search(r'"vanityChannelUrl":"https?://www\.youtube\.com/(@[^"]+)"', page)
    return {"art": "youtube", "name": name or cid, "url": "https://www.youtube.com/" + (urllib.parse.unquote(hdl.group(1)) if hdl else "channel/" + cid),
            "feed": "https://www.youtube.com/feeds/videos.xml?playlist_id=UULF" + cid[2:], "feed2": "https://www.youtube.com/feeds/videos.xml?channel_id=" + cid,
            "channel_id": cid, "bild": html.unescape(bild)}


def itunes(path):
    with http("https://itunes.apple.com/" + path, timeout=40) as r: return json.loads(r.read()).get("results", [])


def resolve_apple(url):
    m = re.search(r"/id(\d+)", url)
    if not m: raise Fehler("Im Apple-Podcasts-Link fehlt die Nummer (…/id123…).")
    res = [x for x in itunes("lookup?id=" + m.group(1)) if x.get("feedUrl")]
    if not res: raise Fehler("Dieser Podcast hat bei Apple keinen öffentlichen Feed.")
    s = res[0]
    return {"art": "podcast", "name": s.get("collectionName", ""), "url": (s.get("collectionViewUrl") or url).split("?")[0], "feed": s["feedUrl"], "bild": s.get("artworkUrl600", "")}


def resolve_spotify(url):
    if "/episode/" in url: raise Fehler("Das ist eine einzelne Spotify-Folge. Für ein Abo bitte den Link zur Sendung (…/show/…) einfügen.")
    name = ""
    try:
        with http("https://open.spotify.com/oembed?url=" + urllib.parse.quote(url.split("?")[0]), timeout=20) as r: name = json.loads(r.read()).get("title", "").strip()
    except Exception: pass
    if not name:
        try: page, _, _ = get_text(url.split("?")[0])
        except Exception: page = ""
        name = html.unescape((re.search(r'<meta property="og:title" content="([^"]+)"', page) or [None, ""])[1]).strip()
    if not name: raise Fehler("Die Spotify-Sendung lässt sich nicht lesen. Bitte denselben Podcast als Apple-Podcasts- oder YouTube-Link einfügen.")
    norm = lambda s: re.sub(r"[^a-z0-9]", "", s.lower())
    for x in itunes("search?entity=podcast&limit=10&term=" + urllib.parse.quote(name)):
        if x.get("feedUrl") and norm(x.get("collectionName", "")) == norm(name):
            return {"art": "podcast", "name": x["collectionName"], "url": url.split("?")[0], "feed": x["feedUrl"], "bild": x.get("artworkUrl600", ""), "via": "Spotify-Sendung, Folgen über den öffentlichen Feed"}
    raise Fehler("«%s» gibt es nur auf Spotify (kein öffentlicher Feed). Spotify-exklusive Sendungen kann die App nicht lesen." % name)


# ---------- Folgen ----------
YT_DUR = {}


def yt_dauer(vid):
    from podcast_summary import yt_meta
    try: return int(yt_meta(vid).get("dauer_s") or 0)
    except Exception: return 0


def folgen_yt(k, alt):
    try: t, _, _ = get_text(k["feed"])
    except Exception:
        t, _, _ = get_text(k.get("feed2") or k["feed"])
    out = []
    for e in re.findall(r"<entry>.*?</entry>", t, re.S)[:MAX_FOLGEN]:
        vid = tag(e, "yt:videoId"); link = "https://www.youtube.com/watch?v=" + vid
        f = {"id": hid(link), "titel": tag(e, "title"), "datum": to_ymd(tag(e, "published")), "link": link, "sum_link": link}
        f["dauer_s"] = alt.get(f["id"], {}).get("dauer_s") or yt_dauer(vid)
        out.append(f)
    return out


def folgen_rss(k, alt):
    t, _, _ = get_text(k["feed"])
    out = []
    for it in re.findall(r"<item[\s>].*?</item>", t, re.S)[:MAX_FOLGEN]:
        enc = re.search(r'<enclosure[^>]+url="([^"]+)"', it)
        audio = html.unescape(enc.group(1)) if enc else ""
        seite = tag(it, "link")
        link = seite or audio
        if not link: continue
        f = {"id": hid(audio or link), "titel": tag(it, "title"), "datum": to_ymd(tag(it, "pubDate")), "link": link, "sum_link": audio or link, "dauer_s": dur_s(tag(it, "itunes:duration"))}
        out.append(f)
    return out


def refresh(k):
    alt = {f["id"]: f for f in k.get("folgen", [])}
    try:
        neu = folgen_yt(k, alt) if k["art"] == "youtube" else folgen_rss(k, alt)
        for f in neu: f["first_seen"] = alt.get(f["id"], {}).get("first_seen") or now_iso()
        k["folgen"] = neu[:MAX_FOLGEN]; k["checked_at"] = now_iso(); k.pop("fehler", None)
        return len([f for f in neu if f["id"] not in alt])
    except Exception as e:
        k["fehler"] = "Neue Folgen konnten zuletzt nicht geladen werden (%s)." % (gerr(e)[0] or "keine Verbindung"); log(k["name"], k["fehler"]); return 0


def load():
    try: d = json.load(open(PATH, encoding="utf-8"))
    except Exception: d = {}
    d.setdefault("kanaele", []); return d


def save(d):
    d["generated_at"] = now_iso()
    with open(PATH, "w", encoding="utf-8") as f: json.dump(d, f, ensure_ascii=False, indent=1)


def summary(txt, state):
    open("/tmp/summary.md", "w").write(txt); open("/tmp/state", "w").write(state)


def main():
    title = os.environ.get("ISSUE_TITLE", ""); body = os.environ.get("ISSUE_BODY", "")
    d = load()
    if title.lower().startswith("kanal-remove:"):
        ids = re.findall(r"\b[0-9a-f]{10}\b", title + " " + body)
        n = len(d["kanaele"]); d["kanaele"] = [k for k in d["kanaele"] if k["id"] not in ids]; save(d)
        summary("🗑️ Kanal entfernt (%d)." % (n - len(d["kanaele"])), "ok"); return
    if title.lower().startswith("kanal:"):
        url = find_url(title, body)
        try:
            if not url: raise Fehler("Kein Link gefunden.")
            k = resolve(url)
            k["id"] = hid(k["feed"]); k["eingabe"] = url; k["added_at"] = now_iso()
            old = next((x for x in d["kanaele"] if x["id"] == k["id"]), None)
            if old: k["folgen"] = old.get("folgen", []); k["added_at"] = old.get("added_at", k["added_at"])
            refresh(k)
            if not k.get("folgen") and k.get("fehler"): raise Fehler("Der Kanal wurde gefunden, aber die Folgenliste lässt sich nicht laden.")
            d["kanaele"] = [x for x in d["kanaele"] if x["id"] != k["id"]] + [k]; save(d)
            summary("✅ Kanal eingetragen: **%s** (%d Folgen). In der App unter «Podcasts»." % (k["name"], len(k.get("folgen", []))), "ok")
        except Fehler as e:
            d.setdefault("fehler", []).append({"eingabe": url, "fehler": str(e), "at": now_iso()}); d["fehler"] = d["fehler"][-10:]; save(d)
            summary("❌ " + str(e), "fehler")
        return
    neu = 0
    for k in d["kanaele"]:
        neu += refresh(k); time.sleep(1)
    save(d); summary("Kanäle geprüft: %d neue Folgen." % neu, "ok"); log("neue Folgen:", neu)


if __name__ == "__main__":
    main()
