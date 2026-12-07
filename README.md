# Aktien-Radar

Statische PWA (GitHub Pages) mit Kursen und Nachrichten zur eigenen Watchlist. Deutsch (de-CH), mobile zuerst.

Live: https://ayoub971-prog.github.io/aktien-radar/

## Aufbau
- `watchlist.json`: Standardliste (Kuerzel, Name, Sektor, Suchbegriffe) und Marktthemen.
- `scripts/fetch_data.py`: holt Kurse (Yahoo Finance chart API) und Nachrichten (Yahoo-RSS, Google-News-RSS de/en), schreibt `data/quotes.json` und `data/news.json`.
- `.github/workflows/update.yml`: laeuft per Cron (werktags tagsueber alle 20 Min, sonst stuendlich) und manuell; committet die JSON-Dateien.
- `.github/workflows/watchlist-issue.yml`: traegt Aktien ein/aus, wenn der Repo-Besitzer ein Issue mit Titel `Watchlist: ...` und JSON im Text anlegt (die App erzeugt dieses Issue per Knopf).
- `scripts/build_catalog.py`: baut `data/catalog.json` (Suchindex S&P 500 aus Wikipedia plus Watchlist).
- `app.js`, `index.html`, `sw.js`: die App (Service Worker: Huelle aus Cache, `data/*.json` zuerst Netz, sonst letzter Stand).

## Grenzen
Kurse koennen bis zu 15 Minuten verzoegert sein. GitHub-Cron kann 10 bis 30 Minuten Verzug haben. Etiketten sind reine Stichwort-Treffer, keine Prognose, keine Anlageberatung.

## Podcasts (ab v38)
Seite `#/podcasts` (Reiter «Podcasts» unten). Link einfügen → «Zusammenfassen» (einzelne Folge, Video, Artikel) oder «Als Kanal abonnieren» (YouTube-Kanal, Apple-Podcasts-/Spotify-Show, RSS).
- Absenden: `ghSubmit(title, body)` in `app.js`. Mit gespeichertem GitHub-Zugang (`localStorage['ar.ghzugang']`, fine-grained Token nur fuer dieses Repo, «Issues: Read and write») still per GitHub-API, sonst vorbereiteter Link `issues/new`. Auch «Aktie hinzufuegen» nutzt das, wenn ein Zugang gespeichert ist.
- `.github/workflows/podcast-issue.yml` + `scripts/podcast_summary.py`: Issue `podcast: <link>` bzw. `podcast-delete: <id>` (nur ayoub971-prog). YouTube-URL geht direkt an Gemini; Podcast-Audio (Apple-Lookup, RSS-Enclosure, mp3) per ffmpeg verkleinert und ueber die Gemini-Files-API; Artikel als Text. Ueber 50 Min. in Teilen, max. 3 Std. Ergebnis `data/podcasts.json`.
- `.github/workflows/podcast-kanaele.yml` + `scripts/podcast_kanaele.py`: Issue `kanal: <link>` / `kanal-remove: <id>`, dazu alle 4 Std. neue Folgen (YouTube-RSS ohne Shorts, Podcast-RSS). Keine KI. Ergebnis `data/podcast-kanaele.json`.
- Gleichzeitige Laeufe: eigene Concurrency-Gruppe je Issue; beim Push-Konflikt wird der neueste Stand geholt und nur die eigene Aenderung erneut angewendet (`podcast_summary.py --apply`).
- PDF lokal mit `vendor/jspdf.umd.min.js`, Vorlesen mit der Geraetestimme. Gesehen/NEU, ausgeblendete Eintraege: nur lokal (`ar.podseen`, `ar.podhide`, `ar.kanhide`, `ar.podpend`).
