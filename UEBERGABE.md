# Übergabe Aktien-Radar (für Menschen und andere KIs)

Stand: v38 (Dezember 2026). Live: https://ayoub971-prog.github.io/aktien-radar/ · Repo: ayoub971-prog/aktien-radar.
Statische PWA (GitHub Pages), Daten kommen nur aus GitHub Actions, die JSON-Dateien in `data/` committen. Keine Server, keine Kosten.
KI: Google Gemini, nur Gratisstufe, Repo-Secret `GEMINI_API_KEY` (nie ausgeben, nie ins Repo). Schreibweise in der App: Deutsch (de-CH, «ss» statt «ß»), Beträge in USD.

## Seite «Podcasts» (v38)
**Bedienung:** Reiter «Podcasts» unten → Link einfügen (Knopf «📋 Einfügen») →
- «✨ Zusammenfassen»: eine Folge / ein Video / ein Artikel. Dauert meist 3–10 Minuten (Video 20–40 Min.: ca. 3–6 Min.; lange Audio-Folgen über 50 Min. werden in Teilen verarbeitet und brauchen 10–20 Min.). Status in der Liste: «⏳ wird erstellt …» → «✅ fertig» oder «❌ nicht möglich» mit Grund.
- «➕ Als Kanal abonnieren»: YouTube-Kanal (`youtube.com/@name`, Kanal- oder Video-Link), Apple-Podcasts-Sendung, Spotify-Sendung (nur wenn es denselben Podcast öffentlich gibt) oder RSS-Feed. Neue Folgen kommen alle 4 Std. von selbst, ohne KI. Kanal-Knopf zeigt «N neu» und das Datum der neusten Folge.
- In einem Kanal: pro Folge «▶ Original», «✨ Zusammenfassen» bzw. «📖 Zusammenfassung» + «📄 Als PDF», «✓ gesehen»/«↺ als neu». Ungesehen = orange mit «NEU», gesehen = grau mit ✓ (automatisch beim Öffnen von Original oder Zusammenfassung).
- Zusammenfassung: Kurzfassung (3–5 Sätze), 5–10 wichtigste Punkte, erwähnte Firmen (Kursziele in USD umgerechnet über `data/fx.json`). Zu jedem Punkt das Originalzitat in der Originalsprache («Quelle (englisch): …») mit Zeitmarke; der Link springt an die Stelle (YouTube `&t=`, Audio `#t=`, Artikel Textstelle). Unsichere Stellen sind markiert.
- «📄 Als PDF» erzeugt die PDF im Browser (jsPDF lokal in `vendor/`) und öffnet das Teilen-Menü (S25/iPad) bzw. lädt sie herunter. «🔊 Vorlesen» liest mit der Gerätestimme.
- Löschen (🗑, mit Rückfrage): sofort auf diesem Gerät; mit GitHub-Zugang auch für alle Geräte.

**Absenden:** `ghSubmit()` in `app.js`. Standard: Die App öffnet die vorbereitete GitHub-Seite «New issue» (man muss in diesem Browser bei GitHub angemeldet sein und «Submit new issue» tippen). Optional: unter «Liste» → «Stilles Absenden» einen fine-grained GitHub-Token speichern (nur Repo aktien-radar, Berechtigung «Issues: Read and write»). Er bleibt nur im localStorage des Geräts (`ar.ghzugang`) und wird nie committet.

**Technik:**
| Teil | Datei |
|---|---|
| Zusammenfassen | `.github/workflows/podcast-issue.yml`, `scripts/podcast_summary.py` → `data/podcasts.json` |
| Kanäle | `.github/workflows/podcast-kanaele.yml` (Issue + Cron `41 */4 * * *`), `scripts/podcast_kanaele.py` → `data/podcast-kanaele.json` |
| App | `app.js` (Block «v38», Funktionen `pc…`), CSS in `index.html` («v38: Podcasts-Seite») |

Gemini-Modelle (in dieser Reihenfolge, nur Gratis): gemini-3.5-flash-lite, gemini-3.1-flash-lite, gemini-flash-lite-latest. gemini-2.5-* ist für neue Nutzer abgeschaltet. Bei «503 high demand» wird automatisch gewartet und das nächste Modell versucht.

**Geht:** YouTube (öffentliche Videos, auch Shorts/Live-Aufzeichnungen, bis 3 Std.), Apple-Podcasts-Folgen und -Sendungen, direkte MP3/M4A-Links, RSS-Feeds, Podcast-Seiten mit eingebettetem Audio, frei lesbare Artikel.
**Geht nicht:** Spotify-exklusive Sendungen und Spotify-Folgenlinks (geschützt, App sagt das), Bezahlschranken/Login-Seiten, private/altersbeschränkte Videos, laufende Livestreams, über 3 Std. Gratis-Tageslimit von Gemini: bei sehr vielen Aufträgen am selben Tag kommt «ausgelastet, später nochmals».

**Grenzen:** KI-Zusammenfassung kann Fehler haben (Zahlen/Zeitmarken einzeln prüfen). Zeitmarken bei Audio und Video sind meist auf wenige Sekunden genau. Zitate in nicht-lateinischer Schrift (z. B. Japanisch) fehlen in der PDF (Standardschrift), in der App sind sie da.

**Testen:** `python3 /workspace/aktien/test_v38.py` (lokaler Server auf Port 8765, Chrome, 412×915).
