# Sapphire: how it works

The living reference for Sapphire's architecture, features, logic and decisions, plus a running
list of open questions and tasks. **Read this first** before changing anything, and **update it in
the same commit** as any change to features, logic, data, settings or decisions (see
[Keeping this document current](#keeping-this-document-current)).

Last full audit: 2026-11-22.

---

## 1. What Sapphire is

A personal, self-hosted manga / manhwa / manhua reader, named after Dan's cat (cat logo and
branding). One user (Dan), one household. It runs as a Docker stack on a NAS and is used as a web
app (installable PWA) on PC, phone and tablet, with reading progress shared across devices.

Goals, in Dan's words: read from the free sites he already uses, always from whichever source is
furthest ahead; resume anywhere; get alerts for new chapters of series he's caught up on; discover
new series with sorting, filters, recommendations and "similar to this"; and keep 18+ content in a
separate, PIN-protected mode that never mixes with the regular side.

Sources come from community Keiyoushi (Mihon/Tachiyomi) extensions. Sapphire ships no sources.

## 2. Deployment and environment

| Piece | Where |
| --- | --- |
| NAS | UGREEN DXP2800 (Intel N100, ~8 GB RAM), 1 TB M.2 for Docker (volume2). Managed with the UGOS Docker app ("Project" pointing at `/volume2/docker/sapphire/deploy`). No git on the NAS. |
| Stack | [`deploy/docker-compose.yml`](../deploy/docker-compose.yml): `sapphire` (this app, port 8080), `engine` (Suwayomi-Server, headless), `flaresolverr` (Cloudflare solver), `ntfy` (push), `watchtower` (updates the app) and `watchtower-engine` (updates the engine on request only). |
| Remote access | Tailscale as a whole-NAS container in host network mode ([`deploy/docker-compose.tailscale.yml`](../deploy/docker-compose.tailscale.yml)). HTTPS through `tailscale serve` (README has the steps). Any published NAS port is reachable over the tailnet at `http://<nas-name>:<port>`. |
| Image | Built by GitHub Actions ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)) on every push to `main`, published to `ghcr.io/danjaekim/sapphire:latest`. Watchtower pulls it every 6 h, or at once through Settings > Update now. |
| Repo | github.com/danjaekim/SapphireReader (public, so the version check needs no token). |
| Data | `DATA_DIR` (`/data` in the image): `app/sapphire.db` (SQLite through `node:sqlite`), `app/backups` (daily snapshots, newest 7 kept, and up to 3 made before a restore), `app/restore` (a restore on its way), downloaded chapters and covers, `covers/` (small copies of covers, up to 300 MB; safe to delete). |

Workflow decisions: changes go straight to `main` (no PRs). Commit messages end with the
co-author and session lines the session asks for. Never put credentials, PINs or tokens in the
repo or in notes.

Environment variables are documented in [`server/src/config.ts`](../server/src/config.ts) and the
compose file: `ENGINE_URL/USER/PASSWORD`, `NTFY_URL/TOPIC/USER/PASSWORD`, `PUBLIC_URL` (where taps
on alerts go; should be the Tailscale https address), `CHECK_INTERVAL_HOURS` (6), `UPDATE_URL/TOKEN`
(Watchtower), `ENGINE_UPDATE_URL/TOKEN` (engine Watchtower), `UPDATE_REPO`, `UPDATE_GITHUB_TOKEN`,
`UPDATE_IMAGE`, `LOG_LEVEL`.

Logs (Dec 25): the app writes only warnings and errors, plus one line at each start; `LOG_LEVEL=info` logs every request
while looking into something. A request's query string (search words, titles) is never written (`logging.ts`). The compose
file caps every container's log at three files of 10 MB; that reaches the NAS only when its own copy of the compose file
is edited.

## 3. Architecture

```
browser (React PWA, hash routes)  --HTTP JSON-->  Sapphire server (Fastify, Node 22)
                                                     |  SQLite (node:sqlite) = all of Sapphire's own state
                                                     |  GraphQL + file proxy
                                                     v
                                               Suwayomi engine (headless) --> FlareSolverr --> sites
                                                     ^ runs Keiyoushi extensions
Sapphire server --> ntfy (push)    --> AniList / MangaUpdates (ratings, recommendations, tracking)
                --> Watchtower(s) (updates)   --> GHCR / GitHub (version checks)
```

- **The engine is only a runtime for extensions.** Sapphire keeps its own library, progress,
  read marks, downloads, settings and recommendations. It never uses the engine's library, UI or
  update checks (`UPDATE_INTERVAL=0`). Covers and pages are proxied through Sapphire so devices
  never talk to the engine. The engine has no port on the NAS: only Sapphire reaches it, inside the stack (Dan, Dec 25).
- **One process serves everything.** The server serves the built web app from `WEB_DIR` and the
  API under `/api`. Hashed files under `assets/` are cached for good, everything else is re-checked, and
  `webfiles.test.ts` guards that and that nothing outside the folder is served. A service worker (web) caches the app shell and offline chapters.
- **Series identity.** A *listing* is one series on one source, identified by the engine's manga id
  (`mangaId`, the number in `#/series/1234`). Listings are grouped into one *series* by a normalized
  title key (`normalizeTitle`: lowercase, accents and punctuation stripped, `&` → `and`), with
  manual merges applied as aliases (see §5.6). Search results, "Also on", library matching,
  progress carry-over and recommendations all use that key.

### 3.1 Code map

**Server (`server/src`)**

| File | What it does |
| --- | --- |
| `index.ts` | Starts the app; schedules the library check and daily backups. |
| `logging.ts` | Log level (`LOG_LEVEL`) and keeping query strings out of the log. |
| `cachecleanup.ts` | Removes expired `mb_tag.*`, `mb_tagpage.*` and `mu_recs.*` settings rows, at start and daily. |
| `schedule.ts` | The library check's timer (every `CHECK_INTERVAL_HOURS`, 0 = off), with or without ntfy. |
| `app.ts` | `buildApp`: makes the shared pieces (database, locks, downloader), the 18+ hook and list-cache hook, then adds each `routes/` file and the web app. Exports `buildApp`, `AppOptions` and `VERSION`. |
| `routes/context.ts` | `AppContext`: what the routes files share. Each `xRoutes(ctx)` adds its routes and returns what others call as `ctx.x.name(...)`; use those inside handlers, not while a file is being set up. Also `pageOf`, `shown`, `LockedError`, `VERSION`. |
| `routes/series.ts` | Chapter list and detail caches, `syncReading`, the series page (`/api/manga/:id`, `/saved`), Also on, latest, chapter copies, marking chapters read. |
| `routes/library.ts` | Library, Home, Updates, history, likes, shelves, progress, reader settings. |
| `routes/checks.ts` | Checking for new chapters (`runCheck`), auto-download, auto-delete, auto-switch and move offers. |
| `routes/browse.ts`, `routes/sources.ts` | Search, genres, Discover, ratings; sources, extensions and their icons. |
| `routes/taste.ts`, `routes/recs.ts` | Hidden, favorite and primary tags and taste signals; For you and its caching, like, not interested. |
| `routes/similar.ts`, `routes/mangabaka.ts` | Similar; MangaBaka matching, tag browsing, taste vectors and Similar picks. |
| `routes/merges.ts` | Merges, versions, suggested merges, `refreshAliases`. |
| `routes/collections.ts` | Doujin collections (§5.11): finding related entries, the strip, the edit page, and `searchFor`, the search shared with Similar's rows. |
| `routes/adult.ts` | 18+ lock, PIN and passkeys, 18+ marks. |
| `routes/downloads.ts`, `routes/covers.ts` | NAS downloads and chapter pages; covers. |
| `routes/system.ts` | Health, status, app and engine updates, changelog, backups, trackers, test alert. |
| `store.ts` | `Store`: the SQLite schema (created and migrated in the constructor) and every query. |
| `config.ts` | Environment → `Config`. |
| `engine.ts` | GraphQL client for the engine; file downloads; engine version. |
| `search.ts` | Source list and scopes (`inScope`, `scopedSources`), `searchAll`, `groupHits`, `interleaveGroups`, title keys and merge aliases (`normalizeTitle`, `rawTitleKey`, `displayTitle`, `primaryCover`, `primaryDescription`), `titleMatch` / `rankByQuery`, series details and chapter lists (live, and the engine's saved copy: `fetchStoredManga`, `fetchStoredChapters`), reading order. |
| `browse.ts` | Genre browsing and sorting across sources: maps canonical genres and sort orders onto each source's own filters, text fallback, `orderGroups`. |
| `knownby.ts` | Adds series the engine knows are by the person or circle searched for (`withKnownBy`), which a site's own search can miss. |
| `genres.ts` | Canonical genre keys and labels (`canonKey`, `canonLabel`) so spellings across sources match. |
| `discover.ts` | Popular/Latest lists, `centralSum`, `commonFactor`, `tagWeights` (rarity; no longer used by recommendations), Similar series, For you quick rows (`planShelves`, `recommendShelves`), format tags. |
| `deep.ts` | For you "Best matches" and "Your theme" rows (`findThemes`, `deepRecommendations`). |
| `alsoliked.ts` | "Readers of X also liked" rows (AniList and MangaUpdates recommendations). |
| `ratings.ts` | AniList scores/popularity (and MangaUpdates fallback), cached in `anilist_meta` / `mu_meta`; `rankByAnilist` for rating/popular sorts. |
| `passkeys.ts` | `Passkeys`: Face ID / fingerprint unlock for 18+ mode on `@simplewebauthn/server` (registration and login options, verification, one-use challenges). |
| `adult.ts` | `AdultGate`: PIN, unlock sessions (cookie `sapphire_18`, 2 h idle lock). |
| `adultcheck.ts` | Classifies series on mixed sources as adult: known tags, AniList's adult flag, then the source's tags. |
| `description.ts` | Splits a description into story, alternative titles, stats (incl. a leading `★★★★✬ 9.1 (89)` rating line), facets, `tags` and `info` (author, artist, status, year from a leading year line or a ToonGod-style "also known as… written by… is about X story" blurb). Drops upload/source notes, `Links:` lists, and site ad paragraphs ("Read the latest…", "Browse more than…", "Connect with X on Social Media"); unescapes Markdown. Strips `**bold**` and `#` heading marks first so labels like `**Alternative Names:**` are found. |
| `checker.ts` | The library check: re-reads chapter lists, records new chapters, pushes alerts for caught-up series. |
| `downloader.ts` | Saves chapters to the NAS one at a time; serves saved pages and covers. |
| `notify.ts` | ntfy client. |
| `tracker.ts` | AniList tracking (token, search, set progress). |
| `bakatags.ts` | MangaBaka tag vectors, cosine, taste vector, `boostFrom`. |
| `mergehints.ts` | Suggested merges: `splitVersion` ("X (Uncensored)" → base + label), `suggestMerges` (pairs by same MangaBaka entry, same base name, or same tidied doujin name via `shownKey`), `pairKey`. |
| `collections.ts` | Doujin collections from names alone: `readTitle` (name → base + part), `relatedTo`, `placeOf` (label → order), `slotsOf` (reading order, copies sharing a spot), `nextSlot`. |
| `mangabaka.ts` | MangaBaka client on the **v1** API (`search`, `series`, `similar`, `byTag`) (v2 records have no tags and no plain title; verified live Nov 23) (spaced calls: search 2.5s apart, others 0.5s), tolerant parsing of `tags_v2` (name, path, weight, genre, spoiler), content rating, provider ids; `findOnBaka` matching. |
| `covers.ts` | `CoverCache`: small WebP copies of covers (through `sharp`), kept on disk. |
| `gather.ts` | Asking many sources for a page: `gather` (hands over what's there after a moment), `sourcePage` (one source's list and whether it has more), `Trail` (skips sources that failed or ran out on later pages). |
| `answers.ts` | `AnswerCache`: keeps Search, genre and Discover lists for a few minutes; hands out a list's first part while slow sources are still out. |
| `recent.ts` | `RecentMap`: a Map that keeps only the entries used last (chapter lists: 400 series). |
| `updater.ts`, `engineupdate.ts` | "Is a newer version out?" for the app (GHCR digests + commits) and the engine (GitHub releases); asking Watchtower to update. |
| `extensions.ts` | Install/update/remove extensions through the engine. |
| `librarybulk.ts` | The Library's Select mode: shelves, mark read, download, remove and restore for many series at once. |
| `backup.ts` | Daily database snapshot, the copy in the second place, listing them. |
| `restore.ts` | Checking a backup, staging it, swapping it in at the next start, undoing that; `/api/backups*` routes. |
| `test-engine.ts`, `*.test.ts` | Fake engine and vitest tests (web code is tested from here too, e.g. `titles.test.ts`). |

**Web (`web/src`)**

| File | What it does |
| --- | --- |
| `Backups.tsx` | Settings > Backup: the list, second place status, restore sheet. |
| `main.tsx`, `App.tsx` | Entry, shell (side menu on desktop; top bar, drawer and bottom tab bar on phones), routing, Settings page sections (theme, automation, hidden tags, favorite tags, notifications, backups, updates), `<Toaster/>`. |
| `route.ts` | Hash routes: `#/` pages (`home, search, library, discover, discover-18, downloads, updates, history, sources, status`=Settings, `merges`), `#/series/:id`, `#/collection/:id` (`?edit=1` edits it), `#/read/:id/:chapter` (`?page=N`, counted from 0, opens that page; with no `page` it resumes your saved place). |
| `ErrorBoundary.tsx` | Error screen (Reload, Go to Home) when a page crashes while drawing: one inside the menus that clears when you go elsewhere, one around the whole app. |
| `offlineLock.ts` | 18+ unlock with no NAS: local PIN hash, passkey ids, last known lock state. |
| `connection.ts` | Online/offline state (`apiFetch`, `useOffline`), the offline progress queue and its flush. |
| `api.ts` | Typed client for every endpoint, `thumbnailUrl` (card, small or full size, with a cover version bump after merges). |
| `Home.tsx`, `Search.tsx`, `SearchStart.tsx`, `Library.tsx`, `Discover.tsx`, `Updates.tsx`, `History.tsx`, `Liked.tsx`, `Downloads.tsx`, `Sources.tsx`, `SeriesPage.tsx`, `Reader.tsx`, `Trackers.tsx`, `AdultLock.tsx` (PIN pad, Face ID button and setup), `passkey.ts` (browser side of passkeys), `Merges.tsx` | The pages. `SwitchSource.tsx` is the switch button for a source that's down (§5.7). `Merges.tsx` also exports `CompareSheet`, the side-by-side compare used before any suggested merge. |
| `CollectionPage.tsx`, `collections.ts` | A collection's page and its edit mode (drag to reorder, Add an entry sheet); labels and which chapter an entry opens at. The strip is `series/CollectionStrip.tsx`. |
| `series/` | The series page's pieces; `SeriesPage.tsx` keeps the state, loading and actions and passes them down. `ChapterList.tsx` (tools, notices, rows), `OneChapter.tsx` (page previews for one-chapter series, `DownloadButton`), `Tags.tsx`, `ManageSheet.tsx` (⋯), `versions.tsx` (`VersionChip`, `DisplaySheet`), `BakaSheet.tsx`, `MergeSheet.tsx`, `AlsoOn.tsx`, `Similar.tsx` (also "Same series, another listing?"), `PageParts.tsx` (`PinBar`, `LoadError`, `SideFacts`), `parts.tsx` (chapter labels, names, skeletons). |
| `Results.tsx` | The card grid used everywhere (lazy chapter lookups for near-screen cards, ratings badge, add-to-library, Not interested, Select mode). |
| `FilterBar.tsx`, `SortSelect.tsx`, `genres.ts` | Sticky filter bar: tabs, genre sheet, source sheet, sort. |
| `libraryCheck.ts` | `useLibraryCheck`: starts a check for new chapters and follows its progress (Library, Updates). |
| `usePaged.ts` | Paged loading with an in-memory cache that restores lists and scroll on Back (`clearPagedCache`), one-page-ahead prefetch, and `mergeLate` (slow sources' series slotted in below what's on screen). |
| `coverload.ts` | Which covers the browser loads when: ones near the screen first (`useCoverTurn`), the next page's when those are done (`warmCovers`). |
| `shared.ts` | Library id cache and toggle, ratings batching, hidden-adult checks (`useHiddenAdult`, `resetHiddenCache`). |
| `useDialog.ts` | Focus and Escape for every dialog. A new dialog puts its ref on the `role="dialog"` element. |
| `icons.tsx` | The line icons (menu, tab bar, search, theme, lock, shelf delete, phone saving). Typed marks such as ✓ ★ ♥ ✕ stay as text. |
| `storageSpace.ts` | Room used and left for offline chapters, and how sizes are written. |
| `updatesCount.tsx` | The number on the Updates tab and menu entry. |
| `titles.ts` | `tidyTitle`: display-only cleanup of doujin-style titles. An identical copy lives at `server/src/titles.ts` (used for merge suggestions); a test fails if the two differ. |
| `offline.tsx`, `parallel.ts`, `useDownloads.ts` | On-device offline chapters (Cache Storage, https only), `saveManyOffline`, auto-remove setting, `OfflineHome`; NAS downloads. |
| `windowing.ts` | Draws only the rows near the screen of a long list (the series page's chapters). |
| `toast.tsx` | `toast()` / `toastError()` confirmations. |
| `update.tsx`, `theme.ts`, `util.ts`, `Loading.tsx`, `styles.css` | Update cards, light/dark/auto theme, helpers, spinner, all styles (CSS variables for both themes). |

### 3.2 Data model (SQLite tables in `store.ts`)

The database runs in WAL mode with `synchronous = NORMAL` (Dec 25): a power cut can't damage it, but may lose the last
moments of changes. Writes that belong together go through `store.transaction()`, which nested calls join and which must
not contain anything asynchronous. Use `store.libraryItem(id)` for one series; `library()` reads them all.

| Table | Holds |
| --- | --- |
| `library` | Library series: manga id, source, title, adult flag, genres, known chapter numbers, last check. |
| `progress`, `chapters_read`, `read_numbers` | Place in each series (chapter, page, offset, `page_count`: how many pages that chapter has), read chapter ids, read chapter numbers (carried across sources). |
| `updates` | New chapters found by checks (Updates page, alerts). |
| `downloads` | NAS downloads and their status. |
| `categories`, `library_categories` | Library shelves. |
| `switch_offers` | "Move to X?" offers (kind `ahead` / `other-version` / `back`, `to_version`), dismissals. |
| `settings` | Key/value settings: `automation`, `hidden_tags`, `favorite_tags`, `favorite_tags.adult`, `adult_pin`, `adult_sessions`, `source_adult`, `source_nocheck`, `anilist_token`/`anilist_user`, week-long caches `mb_tag.*` / `mb_tagpage.*` / `mu_recs.*` (expired ones removed at start and daily), per-device and per-series reader prefs, `autoswitch.checked.<id>`. |
| `series_meta` | Title/source/adult of every series opened (History). |
| `series_tags` | Tags seen per listing (tag statistics, Similar, For you, hidden tags). |
| `series_adult`, `adult_override` | Adult classification of mixed-source series; per-title manual marks (1 = 18+, 0 = not 18+). |
| `source_health` | Per-source success/failure and timing (Sources page). |
| `anilist_meta`, `mu_meta` | Cached AniList and MangaUpdates ratings. |
| `mb_links` | MangaBaka entry per title key (`mb_id` null = not found), `manual` flag, cached series JSON (`data`), `fetched_at`. |
| `tracker_links` | AniList links per series. |
| `title_alias`, `title_primary` | Manual merges (alias key → canonical key, with listing ids) and how a merged series is shown (name, cover listing, description listing, tags listing). |
| `adult_passkeys` | Passkeys that can unlock 18+ mode: credential id, public key, signature counter, transports, name. Public keys only. |
| `merge_dismissed` | Suggested-merge pairs answered "Not the same" (`pair` = sorted title keys), never suggested again. |
| `listing_versions`, `version_prefs` | Version labels per listing (Uncensored, Censored…) and the preferred version per series. |
| `collections`, `collection_items`, `collection_checks` | Doujin collections: name, makers and whether you edited it; its listings with part label, position (`pos`, once arranged) and `state` (`in`, or `out` = taken out by you); when to look for related entries of a listing again. |
| `seen_listings` | Listings found together as "Also on", so each copy lists the others. |
| `likes`, `not_interested` | Likes (count toward For you) and "Not interested" (never suggested; tags count against). |
| `rec_cache` | Saved For you answers per kind and page. |

Schema changes are made in the `Store` constructor with `CREATE TABLE IF NOT EXISTS` and guarded
`ALTER TABLE ... ADD COLUMN` (try/catch), so old databases upgrade on start. Keep it that way.

## 4. Features (what the user sees)

- **Home**: Continue reading (tidied titles and the furthest chapter read, like Library), new chapters for caught-up series, Recommended for you.
- **Search**: across all in-scope sources; results grouped per series and ranked by how well the
  title matches the query, then number of sources, then each site's own order interleaved
  (`rankByQuery`). Sort (best match, popular, latest, rating, newest, A–Z), stackable genre filter,
  source filter, recent searches and browse-by-genre when empty.
- **Series page layout (Nov 23 tidy-up)**: the intro card holds title, alt names, ratings (plus a version
  chip), description, then one tag row (source tags filled, MangaBaka core/defining outlined, capped at
  ~16 with "+N more" opening all incl. minor; ☆ Favorites toggles star mode), facets, and the MangaBaka 18+
  question. Rarely used controls (18+ mark, version label, merged names/unmerge, name/cover/description,
  merge, MangaBaka match) live in a **Manage** sheet (⋯ button beside Like; Like and Manage are icon-only on
  phones). The left column keeps cover, counts, info list, Also on and tracking. Also on rows: source name over its
  version chip, latest chapter right-aligned; a source further ahead shows its chapter in the accent color
  with a "+N" badge (chapters ahead of this listing) instead of a separate "further ahead" tag.
- **Series page**: two-column layout with blurred cover / AniList banner background, tidy title with
  full title and alternative names, ratings (AniList, site stats), description split into story and
  facets (description-derived tags, author, artist, status and year fill in only what the source's own
  fields lack; these tags are display-only and don't feed recommendations or filters), tags (star mode for favorite tags), chapters (Find chapter box and a fixed-width sort pill with a direction arrow, same 36px height) with multi-select (shift-click ranges, mark
  read/unread, download), "mark earlier chapters read?" prompt, "Also on" other sources with chapter
  counts and version tags, Similar series, AniList tracking, like, add to library with shelves,
  18+ marks, merge tools (merge by name or series number, unmerge, name/cover/description choice,
  version labels), detailed MangaBaka tags with a match picker (§5.10). Lists of more than 80 chapters draw only the rows
  near the screen, 40 at a time (`useWindowedRows` in `windowing.ts`, Dec 25), so the browser's own "find in page" only
  sees those; Find chapter searches them all. On phones, once the title and Read button scroll out of view, a bar pinned to the
  top (back, cover, title, Start reading / Continue) slides in (`PinBar` in `series/PageParts.tsx`, portaled to
  `body` so it sits above the top bar).
- **Reader**: scroll (webtoon) or paged mode (LTR/RTL), per device with fallback to shared prefs,
  remembers place to the pixel, bottom bar on phones, end-of-chapter screen with next chapter and
  like, offline pages when saved on device. On open it asks for the engine's saved copy of the series
  (`/api/manga/:id/saved`, fast) alongside the live answer, so your place is known before the pages
  arrive; if the place still turns up after the pages loaded, it jumps there then (Dan, Dec 18: chapters
  opened at the top the first time and only resumed on the second open, because the slow live answer
  came after the pages). It then stays on that place while the pages above it load and change height, until you
  scroll (`keepPlace`, Dec 25: Safari before iOS 27 has no scroll anchoring and drifted to another page).
  ⚙ also has settings kept on the device (`readerSettings.ts`, localStorage `sapphire.reader`;
  Dec 25): page width in scroll mode (400 to 1600 px, hidden on phones), brightness (a black layer over the pages, down to
  20%) and auto-scroll speed. Auto-scroll (`useAutoScroll` in `autoScroll.ts`; ▶ in the bottom bar or in ⚙, scroll mode
  only) starts only when pressed; a touch, wheel, click, scroll key, menu or leaving the app pauses it. It waits for pages still
  loading, stops at the bottom, and keeps the screen awake where the browser allows (https only).
  **Continue into the next chapter** (Dec 25; same settings, off by default, scroll mode only) adds the next chapter under a
  divider once you're within four pages of the end (`open` in `Reader.tsx` lists the chapters on the page). The chapter
  crossing the middle of the screen is the one being read (`flow`): crossing over saves the one you leave (finished going
  forward, unless some of its pages never loaded), removes it from the device if auto-remove is on, and swaps the
  address without touching the scroll, so the header, page slider, buttons and progress all follow. Loading the next chapter
  marks nothing. Chapters more than one back become empty boxes of the same height; scrolling back brings them back. Previous,
  Next and the chapter picker still open a chapter fresh. The end screen shows after the last chapter, or when the
  next one can't be loaded.
- **Doujin collections** (Dan, Dec 26; 18+ doujins only for now): parts of one series that a site lists as separate series.
  The series page shows them in a strip under the buttons (order, which one you're on, read, next), with **View all** for the
  collection's page: progress, Start/Continue, every part, compilations on their own below. At the end of the reader, a
  "Next in collection" card opens the next part. **Edit** renames, reorders (drag, or arrow keys on the handle), relabels,
  splits copies, removes, puts back and adds entries (more by the same artist, a search, or a series address); **Reset to
  automatic** drops your changes. The series page's Manage sheet starts one by hand when nothing was found. Logic in §5.11.
- **Library**: shelves as a tab row. Deleting a shelf (Edit shelves) has no confirm; the toast's **Undo** brings it
  back with its name, place and series (`DELETE /api/library-bulk/shelf/:id`, `POST /api/library-bulk/shelf-restore`;
  the deleted shelf is kept in memory for 10 minutes and written back in one transaction), sorts (recently read, recently updated = when a check last found a chapter,
  most unread, A–Z), unread counts, caught-up states. Filters (Dec 25; `libraryFilter.ts`, `LibraryFilters.tsx`) by
  tag (all picked), source (any picked) and reading state (Unread, which includes series not started; Not started;
  Caught up), kept in the address (`?tag=&source=&show=`). Their choices come only from the series listed, so 18+
  sources and tags never show while locked, and an address naming one is ignored. **Select** (Dec 25;
  `LibrarySelect.tsx`) acts on several series at once: move to a shelf (or add to it, keeping the others), mark
  read, download unread, remove. Mark read and Download ask first with the chapter count, Remove asks above 10
  series. Shelf moves and removals have Undo; marking read doesn't. Only series currently shown count as picked,
  and ones that failed are named and stay picked. The server side is `librarybulk.ts` (`/api/library-bulk/shelves`,
  `read`, `download`, `remove`, `restore`): each writes in one `store.transaction` and uses the engine's saved
  chapter lists, never the source sites; downloads join the usual one-at-a-time queue. Removed entries are kept in
  memory for 10 minutes for Undo. Tapping a cover in Continue reading opens the reader at your place, or at the next
  unread chapter once you've finished the one you were on (`openChapterId`, Dec 25; Library asks
  `GET /api/manga/:id/open` when tapped, Home gets it with `/api/home`); in Everything else
  (caught up or not started) it opens the series page (Dan, Dec 5). The card's "Ch. X of Y" and bar use
  `readThrough` (furthest finished chapter on any source) when it's ahead of the saved place.
- **Discover / Discover (18+)**: For you, Popular, Latest, Top rated, Newest, A–Z, genre filters
  with sort, source filter, Select mode to mark many series 18+ / not 18+ at once.
- **Updates**: new chapters, "Check now", and move offers (see §5.7). The tab and menu entry show how many rows of new
  chapters it has (`updatesCount.tsx`, `GET /api/updates/count`; 18+ ones only while unlocked; 99+ above 99, nothing at
  zero or offline), asked again on each page change, on coming back to the app and after a check the page followed. Each
  new-chapter row has an **Open** button on desktop (the title goes to the series); on phones the whole row is that Open
  link and there's no button.
- **History**: everything opened, filterable, removable.
- **Liked** (nav, route `liked`, Dan Dec 5): every series you ♥'d, in the library or not, newest like first
  (`GET /api/likes`, `store.likes`; 18+ ones only while unlocked). Tabs All / Not 18+ / 18+ appear only while 18+ mode
  is on and something 18+ is liked. Title filter; ♥ on each cover unlikes (with Undo). Dan chose a page with tabs over
  Library filters, since liked series needn't be in the library.
- **Suggested merges** (nav, route `merges`): pairs of listings that look like one series (§5.6), each with
  **Compare & merge** and **Not the same**. The series page shows the same kind of pair above Similar
  ("Same series, another listing?") when Similar finds it.
- **Downloads**: NAS downloads per series and chapters saved on this device. The device section says about how much
  room Sapphire is using and how much is left (`storageSpace.ts`, from the browser's `navigator.storage.estimate()`;
  sizes only, hidden where the browser doesn't say) and warns under 200 MB or 10%. The first save also asks the browser
  to keep the saved chapters when space runs low (`navigator.storage.persist()`).
- **Sources**: install/update/remove extensions, health and speed per source, mark a source 18+ or
  not, skip a source in checks, genre support per source.
- **Settings** (route `status`): theme (auto/light/dark), automation (auto-download next N
  chapters, auto-switch offers, auto-delete read downloads), hidden tags, favorite tags (regular and
  18+), notifications test, backups (list, download, restore), app and engine versions with Update now buttons.
- **Toasts** confirm actions (marks, merges, multi-chapter marks, moves, removals, extension and
  source changes, For you refresh, card add/remove with Undo) and say when adding, removing or checking for chapters failed.
- **Pop-ups from the keyboard** (`useDialog.ts`, used by every dialog): focus moves into it when it opens (onto a
  text field only where there's no touch keyboard to pop up), Tab and Shift+Tab stay inside (plus a toast's button),
  Escape closes the top one and nothing behind it (the reader doesn't also leave), and focus goes back to what opened it.
- **Icons** are one set of simple line drawings in the text colour; the active tab and menu entry show theirs in the accent colour.
- **PWA**: installable, PNG icons, service worker; offline chapters need https (Tailscale serve).

## 5. Logic and decisions

### 5.1 Sources, scopes and 18+

- Only English and multi-language sources are used. The same site installed twice is shown once.
- **Scopes**: `safe` (non-18+ sources), `adult` (18+ sources), `all`. Requests use `all` when 18+
  mode is unlocked, else `safe`. A source's 18+ flag comes from the extension unless Dan overrides
  it on the Sources page (`source_adult`).
- **Debug mode (Dan, Nov 24, "more incognito")** is the user-facing name of the 18+ mode toggle (menu row)
  and its PIN/Face ID dialog only (`AdultLock.tsx`); everything else, in the app and in this document,
  still says 18+. While it's off, the Sources page hides installed extensions whose sources are all 18+
  (an extension with any regular source stays); they come back when it's on.
  The page no longer has an "Also answering" line of sources without a row of their own (removed Dec 27): it
  named the hidden 18+ ones.
- **18+ mode** is behind a 4–8 digit PIN (`AdultGate`). Unlock is per browser (HttpOnly cookie),
  survives restarts, locks after 2 h idle; phones start locked on a fresh app open. Locked: no 18+
  sources, no 18+ series anywhere, Discover (18+) hidden. 18+ titles never appear in push
  notifications or tab titles.
- **Face ID unlock** (`passkeys.ts`, `passkey.ts`, Dan Nov 23, 18+ only for now): a passkey (WebAuthn, platform
  authenticator, user verification required) turns on 18+ mode instead of the PIN. Setup is in the 18+
  dialog while it's on ("Set up Face ID on this device", also Remove); adding or removing needs 18+ already
  on, so the PIN stays the root of trust and the fallback. Unlock: `POST /api/adult/passkey/login/options`
  then `/login/verify` → same session cookie as the PIN. Endpoints: `GET /api/adult/passkeys`,
  `POST /api/adult/passkey/register/{options,verify}`, `DELETE /api/adult/passkeys/:id`;
  `/api/adult` also says `passkey: true` when one exists: opening the 18+ lock then asks for Face ID at
  once (Dan, Nov 23), with the PIN pad and a "Use Face ID" button underneath if it's cancelled. Login asks
  only for on-device (`internal`) passkeys, so phones skip the "use another device" choice. Passkeys only
  work over https or localhost: the server takes the page's `Origin` header as origin and its hostname as the
  relying-party id and refuses plain http (`PUBLIC_URL` is not checked: it's often still the LAN address), so use the Tailscale
  https address (a passkey made on one address doesn't work on another). Challenges last 5 minutes, one use.
  Not covered: locking the whole app (still the open app-password question).
- **Leak audit (Dec 5)**: while locked, every listing route (library, history, likes, updates, offers,
  downloads, not-interested, categories, counts) drops 18+ rows (`adult` column). Direct-id routes
  (`/api/manga/:id*`, `/api/read/:id*`, chapter pages, `/api/dl/...`) return 403 "18+ mode is locked." when
  `store.knownAdult(id)` (series_adult, then adult-flagged library/series_meta/likes/not_interested rows)
  or the stored download is 18+ (`onRequest` hook, `LockedError` in `seriesPayload`). The NAS queue overview
  and its counts exclude 18+ chapters (`queueOverview`, `Downloader.batch(withAdult)`). Search, Similar and
  MangaBaka browse drop titles marked 18+ (`withoutMarked`); `groupRatings` trusts your own mark first. The
  "On this device" list on Downloads only shows chapters saved as not 18+ while locked. The Reader and
  series page show an "18+ mode is locked." screen on a 403. Covered by `adultleak.test.ts`. Known gap:
  `/api/sources` still lists 18+ source names (the Sources page hides them client-side).
- **Mixed sources** (regular sources with some adult series): series are classified by
  `classifyAdult` (cached tags → AniList adult flag → source tags) and hidden while locked.
- **Manual marks** per title (`adult_override`): "18+" moves a series to the 18+ side everywhere;
  "not 18+" shows a series from an 18+ source on the regular side (locked search also searches 18+
  sources for those titles). Marking not 18+ needs 18+ unlocked. Bulk marks from Discover's Select
  mode use `PUT /api/adult-marks`.
- The 18+ side has its own library section, Discover page, favorite tags and recommendations; the
  two never mix.

### 5.2 Search, grouping and ranking

`searchAll` asks every in-scope source in parallel (8 s timeout each), groups hits by title key
(`groupHits`, merged series shown with their primary name/cover), interleaves the sites' lists rank
by rank, then `rankByQuery` orders by title match: exact (100) > starts with query (80) > phrase
(60) > all words (40) > some words (<30); ties go to more sources, then site order. Sorting other
than best match goes through each source's own sort filter (`browse.ts`); sources without that
sort are listed as unsorted. Ratings sorts use AniList (`rankByAnilist`).

**Covers** (Dec 25, `covers.ts`): grids ask for `/api/manga/:id/thumbnail?w=480` and list thumbnails for `?w=160`, WebP
copies made once from the original (two at a time, one core each, to suit the N100) and kept in `<DATA_DIR>/covers`, the
ones used longest ago dropped over 300 MB. The series page asks without `w` for the original, with the small copy behind it while
it loads. Browsers keep a cover for a day, then ask whether it changed (ETag). The server looks at the original again
once a copy is a day old, so a cover changed by the site shows within about two days. Covers of series known to be
18+ are checked with the server every time, so the browser's own copy can't show one while locked. If `sharp` can't run or
can't read a picture, the original is sent. Covers saved for offline are the originals; the service worker ignores `w` when
matching them.

**Repeated lists** (Dec 25, `answers.ts`): the server keeps what the sites answered to a search, genre or Discover list
(per 18+ side, sort, page and picked sources) for 5 minutes, 1 minute when a site didn't answer, and not at all when
nothing was found; at most 60 lists. 18+ marks are applied each time a list is served, and hidden tags after that by the
page (`/api/classify`). Changing marks, merges, versions, sources or extensions forgets them all. For you has its own (§5.5).

**Slow sources don't hold a page up** (Dec 26, `gather.ts`; Dan: "is it slow because we're waiting for all of them?"
Yes: every page took as long as the slowest source, so one dead source cost 8 to 10 s per page). Every source is still
asked at once, with the same caps (8 s Search, 10 s Discover and genres), but `/api/search`, `/api/browse` and
`/api/discover` answer after 1.2 s if 12 series are in, or after 3 s with whatever is in, marked `partial` with how many
sources are still out (`waiting`, shown in the line over the grid). The page then asks for the same address with `full=1`, which
waits for the rest and shares the same requests. Late series are slotted in where they'd have been, but never above or
between the cards on screen (`mergeLate`). When every source is quick there's one answer, as before.
- **Later pages ask fewer sources**: one that failed or said it has no next page is skipped for the rest of that list
  (`Trail`; page 1 always asks everyone again). When nobody has more, the answer says `more: false` and the list ends.
- Top rated and Most popular first show with the AniList scores known within 1.2 s; the full answer waits up to 8 s for
  the rest, and scores that come later are kept for next time.
- 18+ Discover shows its own sources' series without waiting for the mixed sources' to be checked.
- The plain-text fallback for genres is only used when the list never had a genre match (it used to pad the end).

**Covers ahead of time**: as each source answers, the server starts fetching those covers (`routes/covers.ts` `warm`: 12 at once,
4 per site, in display order), so they're on the NAS before cards ask. In the browser, only covers near the screen are
requested, and one that scrolls away before arriving is dropped (`coverload.ts`): plain http allows six requests at a time,
so the visible ones used to queue behind everything scrolled past. Chapter lookups start once a card has stayed near the
screen for half a second, 4 at a time over https and 2 over plain http.

Measured on ten made-up sources (0.35 to 3.5 s, two dead; Dec 26): first cards 8 to 10 s before, 1.4 s after; first
screen's covers 13 to 14.5 s before, about 2.4 s after. Not measured on Dan's NAS.

Loading more (Search and Discover grids; Dan, Nov 24: "load more is slow", both the next page and its
covers): `usePaged` asks for
the next page as soon as the current one is shown and holds it; scrolling within 2.5 screens of the end
(`rootMargin: 0 0 250% 0`, was 600px) appends it, usually at once, and asks for the one after. Costs one
extra page request per list opened even if you never scroll. When a page arrives (page 1 too) its covers
are loaded in the background (`warmCovers`: low priority, 4 at a time, each URL once per tab, only while no cover on
screen is still loading). Skeleton cards stand at the end of the
grid while more exist, and covers fade in over their placeholder instead of drawing in pieces.
The next-page placeholders sit in the grid itself (`SkeletonCard`), counted from the grid's measured column
count so they finish the last partial row and add one more row; a cover still loading shimmers in its card
(`.gridCover:has(img.loading)`), so half-loaded cards look alive.
First loads show skeletons too (Dan, Nov 24): Search and Discover show the status line over a grid of
placeholder cards (`SkeletonResults` in `Results.tsx`), For you shows placeholder shelves (`SkeletonShelves`),
and its "Best matches" and "Readers also liked" rows show placeholder cards while they're worked out.

**Searching an author, artist or circle** (Dec 26): the names on a series page run a plain search, and a site's text search can miss
works its artist page lists. Confirmed on NHentai.xxx: every title with `"` in it is missing, and its extension has no artist
filter. So page 1 of a search also gets every series the engine has read details for whose author or artist, or
Artists/Groups/Circles line in the description, is exactly that name (`withKnownBy`). No site is asked, and the 18+ lock, source filter and marks
apply as usual. Works never opened in Sapphire can still be missing. Collections and "Same group" use the same lookup.

### 5.3 Chapters, progress and "best source"

Chapter lists are cached 10 minutes. Progress and read marks are stored per listing, and read
chapter *numbers* are kept so they carry across sources (switching, merged copies). Cards look up
each source's latest chapter lazily (only near the screen, 4 at a time, 2 retries) and link to the
furthest-ahead listing.
A listing whose chapters have no number (most doujins: one chapter called "Chapter", -1 in the engine) shows "1 chapter · Source";
until Dec 26 it wrongly said "couldn't load", with a retry that had nothing to redo.

A chapter counts as read when the reader saves it as finished: in scroll mode when the last page's bottom
is in view (saved at once, not on the 2-second scroll save), in paged mode on the last page or end
screen, and always when you go on with "Next" from the end. Leaving a chapter for another one saves your
place first. Reaching the end only counts once the last page has loaded and no page is still missing
(`complete` in `Reader.tsx`; Dan, Dec 23): failed pages are short boxes, so a chapter with several of them
could show its end and be marked read halfway through. "Next" on the end screen still finishes it regardless.
(Fix, Nov 23: before this, moving to the next chapter within 2 seconds of reaching the end
dropped the save, so chapters read straight through were often left unread and their downloads kept.)

Chapter ids don't last (Dan, Dec 25: a series he was one chapter behind on showed "154 unread of 154"). The engine
gives chapters new ids when a site changes their addresses, and read marks and the saved place are kept by id. So
`syncReading` (`routes/series.ts`) lines reading up with every chapter list Sapphire gets, by number: chapters whose number is in
`read_numbers` count as read, and the place moves to its chapter's current id (`moveProgressTo`). It runs on the saved
copy of the series too, not just the live answer, so a source that's down doesn't hide what you've read. That the ids
changed on Dan's MangaFire listing is inferred from his screenshots, not seen in the data. Marking read/unread falls
back to the engine's saved list when the source is down (`chaptersOrSaved`), and marking unread covers every copy of the chapter.

The series page counts unread like the library: chapters past the furthest one finished (or the one you're on).
Earlier ones without a mark (say an extra 10.5 another source doesn't have) are listed as "N earlier chapters aren't
marked read" and keep their open circle.

Opening a chapter (`GET /api/chapters/:id/pages`): the NAS copy, else the source. If the id is your saved place but the
engine has replaced it, the answer is `{ pages: [], movedTo }` and the reader goes to the new id. If the source fails, a
copy of the same chapter number saved on the NAS (another copy, or under an old id) is used; the reader names its series
in the `x-sapphire-series` header for this. "Try again" on the whole-chapter error asks for the pages again (it used to
reload through a link, which did nothing on the iPhone app).

MangaFire's "CloudflareBypassException" (looked into Dec 25 from Dan's trace; not checked on the NAS): it is thrown when the
solver answers without a `cf_clearance` cookie. The stable engine (v2.4.2366, whose line numbers match Dan's trace) sends
every 403 or 503 from a site behind Cloudflare to the solver, below the extension's own handling, so a refusal by the site
itself looks the same and the extension never sees it. Updating the extension to 1.6.45 didn't help. Suwayomi issue 2260 is
the same error on MangaFire, caused by its own captcha (`captcha_required`) and cleared by solving it in the engine's
WebView (`:4567/webview`, no longer reachable from outside the stack), but Dan ruled out
solving puzzles by hand (Dec 25). The engine fix (checking `cf-mitigated`, PR 2599) is only
in preview builds from v2.4.2524 on; those also carry a one-way database change (user accounts), so don't switch without
backing up `data/engine`. The page says "The site refused the request" rather than blaming Cloudflare. The solver (Byparr)
isn't covered by either Watchtower, so it only updates when its image is pulled by hand.

Failed pages (Dan, Dec 23: "Try again" never worked). It used to ask the engine for the same page again, which
kept failing when the image link the engine holds had expired, or when the page came from a NAS download that
auto-delete had removed while the chapter was open. Now a retry (`/api/read/…?retry=N&chapter=<id>`) fetches the chapter's
page list again first (`refreshedPages`, shared for 10 s by pages that fail together). The first retry is
automatic, and Try again retries every failed page at once. `/api/dl/…` gets the page from the source when the
download is gone, or from the second retry on (a bad file). Pages wait up to 60 s for the engine (was 20 s), and an empty
or text answer counts as a failed page.

Series page loading (Dan, Nov 24: "very slow", asked for progressive loading). The live answer
(`GET /api/manga/:id`) waits on the source site for the chapter list (`fetchChapters`, up to 30 s), so the
page loads in steps:
1. A skeleton in the page's own layout (cover, title, chips, chapter rows) instead of a spinner.
2. `GET /api/manga/:id/saved`: what the engine saved last time (`manga { initialized }` plus
   `chapters(condition: {mangaId})`, no source site), or the chapter list fetched in the last 10 minutes.
   Same shape as the live answer plus `saved: true`; it skips the live answer's bookkeeping (chapter
   numbers, read carry-over). 404 when the engine has nothing.
3. The live answer replaces it. While it's coming the chapter heading says "Checking <source> for new
   chapters…" (skeleton rows if the saved copy had no chapters). If the live answer fails after a saved copy
   showed, the page stays up with a note and Try again instead of the error screen.
Coming back to a series in the same tab shows its last live answer at once (memory only, never 18+ ones)
while the live one reloads. Server side, `detailsFor` answers from the engine's saved details when the
series has been filled in before and refreshes from the source behind it (stale-while-revalidate; `fresh`
callers such as the library check still wait for the source), and `listSources` is kept for a minute
instead of being asked twice per page. Similar shows skeleton cards while it searches. Assumes the
engine's GraphQL has `manga.initialized` and top-level `chapters(condition)`; if not, the saved step 404s
and the page behaves as before.

### 5.4 Library check, alerts and automation

Every `CHECK_INTERVAL_HOURS` (6; 0 turns it off) the checker re-reads each library series,
records new chapters, and pushes an ntfy alert for series you were caught up on. The scheduled check runs whether or
not ntfy is set up (Dec 25; before, no `NTFY_URL` meant no scheduled check at all): without it only the alerts are
skipped. After a check:
auto-switch offers (§5.7), auto-download of the next N unread chapters (default 3, 0–10), and
auto-delete of read NAS downloads (every read one, the last you finished too since Nov 25). Opening the series also runs the cleanup (a chapter marked read some other way, e.g. on another
source, no longer leaves its download behind). The library's unread count treats everything up to the furthest chapter
finished on any source of the series (`read_numbers`) as read, so a saved place left behind it can't show phantom
unread chapters; the series page's "Next" button points at the next chapter you haven't read, not just the one after your place (Dec 5).
Library and Continue reading cards show how far you are by chapters, or **by pages for a series with one chapter** (Dan, Dec 26:
its bar only ever said 0% or 100%): "Page 5 of 24" with the bar to match, "Read" once finished (`LibraryItem.pages`, `placeOf`
in `util.ts`). The series page's button does the same: "Continue page 5" instead
of the chapter's name. The reader sends the chapter's page count with your place; for places saved before that, `/api/library` and `/api/home`
ask the engine once for the count it has stored (no site call). Until a count is known only "Page 5" shows. A half-read lone
chapter without a number sits under Continue reading in the Library too.
Your place is the furthest you've got: `PUT /api/progress/:id` for a chapter numbered below the current place, while the
place's chapter is finished, doesn't move the place (finishing that older chapter still marks it read). So opening an
older chapter from a stale link or re-reading never pulls "Continue" back (Dan, Dec 5: the library card opened the
already-read latest chapter and the place ended up one behind). "Mark unread" still moves it back on purpose. Sources can be excluded from checks.

**Pace and progress** (Dec 25): up to 4 sources are checked side by side; one source gets one request at a time with a
3 s pause between them (`SourceTurns` in `checker.ts`), and looking at other listings waits its turn there too. One check
runs at a time. **Check for new chapters** / **Check now** uses no pauses; pressed while the scheduled check runs, it joins
that one and drops its remaining pauses. `POST /api/library/check` starts it and answers at once; `GET /api/library/check`
gives `{running, done, total, failed}`, which the page (`useLibraryCheck` in `libraryCheck.ts`) asks for every second to
show "Checking 40 of 150…". While locked the counts leave 18+ series out. Series whose source didn't answer are
counted in a toast. `POST /api/library/refresh` (one long request) stays for app copies older than this.

**Chapters out on another source first** (Dan, Nov 23): for a series you're caught up on, the check also
reads the chapter lists of its other listings Sapphire already knows (`seen_listings` for its name and
merged names, i.e. what "Also on" found; no new searches; up to 4, sources in its 18+ scope, sharing ≥60% of
chapter numbers). If one has a chapter past yours, it adds an Updates entry for *that* listing
(`updates.elsewhere = 1`, tag "not on your source yet", Open goes to that listing) and pushes "Chapter N is
out on X (not on Y yet)" once per new number (`elsewhere.<mangaId>` setting = highest announced). When your
own source later gets that chapter it's a normal update but no second push. Series you're behind on aren't
looked up elsewhere. The Updates page and the home page's new chapters come from `updateFeed` (Dan, Dec 5): one row per library
series (grouped by title key), at its newest chapter, with `unread` = how many you're behind. Your library's own
source is shown when it has that chapter; another source only when yours is behind and no move offer covers it.
A series drops off once you've read up to its newest chapter (`read_numbers`, any source). Open goes to the
next chapter you haven't read (`openChapterId`, from the newest chapter list Sapphire has, else the engine's saved one (`knownChapters`); no site call), else the series.
Move offers ("ahead"/"other-version") are dropped when read once your own source has caught up, and show your
source's current latest. Separate from move offers (§5.7), which still search and ask before moving.

### 5.5 Recommendations

- **Taste** per side: library series (weighted by reading and recency) and likes, plus favorite tags
  as a stand-in series (`FAVORITES_ID = -1`, weight 6). A series counts once however many listings of it you have
  (`likedSeries` groups by `normalizeTitle`, so other sources and merged names join): at its strongest weight,
  with the union of its listings' tags; a ♥ on another listing of a library series adds +3 to it (Nov 25). Since Nov 24 (Dan: "rarity doesn't equate to how
  telling a tag is") tags are weighted by how central they are to each of your series, not by rarity:
  `importanceFor` gives a primary tag 3, then MangaBaka's rank for it (core 2, defining 1.5, recurrent 1,
  incidental 0.6; a source tag MangaBaka doesn't list 0.8), else 1. A tag's taste weight is the sum over
  your series of series weight × importance (`tasteWeights`); `planShelves` picks each series' pairs from
  its most central tags; `findThemes` counts a shared pair by the series' weight × √(importance of both)
  and picks a third tag by summed importance. The MangaBaka taste vector counts liked series' primary tags
  double (`withPrimary`). The global tag weight for recommendations is flat (`flatWeight`). Primary tags
  are part of the For you cache key, and setting them clears the For you cache (`recCacheClear`) so the next
  visit rebuilds instead of waiting out the 3h gap. Primary tags the source doesn't list (MangaBaka or
  description tags) are added to that series' tags for taste. In `planShelves` a series with 2+ primary tags
  votes only for pairs of them, and one with a single primary tag only for pairs that include it, so its
  "Because you read" row is never its generic tags (Dan, Nov 25: "Romance + Drama" despite primaries). A pair a
  site can't filter by finds nothing and the next pair is tried as usual.
- **Candidates weighed the same way** (Dan, Nov 25): a suggested series' own tags count by how central they
  are to it (`candidateImportance`: its primary tags, else its MangaBaka ranks, else unknown). Quick rows add
  up taste × importance scaled so the candidate's average tag counts 1 (`centralSum`), so having MangaBaka
  data is no bonus by itself but a match on its core tags beats one on its incidental ones; Best matches and
  theme rows weight both sides of `tasteFit` by it. Cache keys carry "importance-v2".
  Format tags are ignored; hidden tags never seed or show.
- **Quick rows** (`/api/for-you`): `planShelves` picks tag pairs that describe parts of your library
  ("Because you read X"), searches them per source, falls back to other mixes then single tags,
  nudged by AniList score.
- **Deep rows** (`/api/for-you/deep`): "Best matches" (a wide pool ranked by full tag list fit) and
  up to 3 "Your theme" rows (tag combos shared by 2+ of your series). Built for many-tag 18+ series.
- **Also liked rows** (`/api/for-you/also-liked`): "Readers of X also liked", found on your sources by
  exact name. Two lists take turns (same series once): AniList's community recommendations and, since Nov 25,
  MangaUpdates' (readers' picks, then category picks) as MangaBaka passes them on in the full record
  (`source.manga_updates.response.recommendations` / `category_recommendations`, fetched with
  `GET /v1/series/{id}?schema=full`, falling back to the plain record; `parseUpdatesRecs`; cached a week as
  `mu_recs.<mbId>`, matches as `mu_match.*`). A series MangaBaka knows but AniList doesn't (many 18+ ones) now
  gets a row too. The header says which lists it came from ("from AniList and MangaUpdates"). The ordinary
  page skips picks MangaBaka rates explicit. Field names are from the API docs, not checked live.
- **Not interested** never suggests a series again and counts its tags against.
- **Similar** on the series page: by the series' most central tags, both together then one. Without
  primary tags, its source-side pick weighs each tag by how central it is to the series (`importanceFor`:
  MangaBaka's rank, else 1) with very common genres at half (`commonFactor`), not by rarity (Dan, Nov 25).
- **Primary tags** (Dan, Nov 24): on the series page, "◇ Primary" (next to "☆ Favorites") lets you tap up
  to 8 tags the series is really about: source tags, MangaBaka tags, and parody/group/character names.
  They're stored per series (setting `primary_tags.<title key>`, `PUT /api/manga/:id/primary-tags`,
  returned as `primaryTags` with the series), shown first in each tag list with an accent ring (a
  favorite that's also primary keeps its fill and gets the ring too). Similar then matches on them:
  source genres among them are browsed together (`primaryBrowse` in `discover.ts`); if nothing carries
  them all, every set with one left out is tried and the ones that find something are offered as chips
  ("Showing series with A, B" plus other sets, `GET /api/manga/:id/similar?tags=a|b`, not saved);
  MangaBaka tags among them replace the automatic tag pick and candidates carrying more of them come
  first. With no primary tags, or when primary genres find nothing at all, the automatic method is used.
- **Filtering by MangaBaka tags** (Dan, Nov 24): outlined MangaBaka tags on a series page are links to
  Search (Discover 18+ when the series is 18+ or MangaBaka rates it erotica/pornographic) with `mb=<id>:<name>`.
  `MbTagBar` shows them as removable chips with a box to add more by name (`GET /api/mangabaka/tags?q=`,
  MangaBaka `/v1/tags`, response shape not yet checked live). `GET /api/mangabaka/browse?tag=..&genre=..&page=&adult=`
  asks MangaBaka for one page of 30 series with the first tag (`byTag`, cached a week as `mb_tagpage.*`; the 18+
  page asks pornographic and erotica separately), keeps records carrying every other picked tag (by id) and any
  source genres picked alongside (by name), keeps the page's rating (18+ page explicit only, else none), then
  looks each up on your sources by title (`findOnSources`, 4 at a time). Answers say `more` while MangaBaka
  filled the page, which `usePaged` honours (a page can find nothing on your sources but have more after it).
  Apples to apples: MangaBaka tags are only ever matched against MangaBaka records, never a site's filters.
- **Same parody / group / character rows** under Similar: from the description's Parodies/Groups/
  Characters lists, each name searched across your sources (`searchAll`). Primary names first, then the
  first parody and first group (characters only when picked as primary), at most three rows, same
  content-rating rule as Similar, minus series already in the main grid. Similar and these rows leave out entries of the
  series' own collection (§5.11).
  Content rating (Dan, Nov 24): an explicit series (MangaBaka erotica/pornographic, else 18+ source or
  mark) only suggests explicit series, and any other series never suggests explicit ones. A suggestion's
  rating comes from its MangaBaka record where known, else any listing on an 18+ source, marked or
  classified 18+, or tagged Adult/Hentai/Smut/Erotica/Uncensored on its source (`groupRatings`); for an
  explicit series, suggestions of unknown rating are left out.
- **Caching** (decision, Nov 22): answers are saved in `rec_cache` per kind and side. They are
  reused while the taste key (likes/library weights, favorite tags, library size) is unchanged, for
  up to 24 h. When the taste changes they rebuild on the next visit, but no sooner than 3 h after the
  last build (`REC_MIN_GAP_MS`); meanwhile the page says "taste changed since" and offers
  **Refresh** (`?refresh=1`). Not interested, hidden tags, owned series and 18+ marks are filtered
  at read time, so they never force a rebuild. An empty answer is never saved,
  only remembered in memory for 10 minutes (`REC_EMPTY_MS`, Dec 25), so a visit doesn't start the search over each time; failed rebuilds fall
  back to the last answer. Merges still clear all saved answers.

### 5.6 Titles, merges and display

- `tidyTitle` (web, display only) cleans doujin-style names: drops `[circle]`, `{group}`, tags like
  `[English]`/`[Digital]`, trailing notes like "Uncensored", and keeps the most English of
  "A | B" names. The full title still drives search, matching and sorting, and is shown under the
  heading. Long names in row headings and subtitles are shortened with an ellipsis.
- **Merges** (`title_alias`): any listing name can be merged into a series' canonical key, so
  differently named listings count as one series everywhere (search, Also on, library, progress
  carry-over, recommendations). Merge search finds listings by name or by series number / pasted
  `/series/1234` address and leaves out the series itself and what's already merged.
  Merge, unmerge and "make main" only need the series' name, so they use the name Sapphire last saw it under
  (`titleForMerge`, falling back to reading the source) and never wait on a slow or blocked site (Nov 25: unmerge
  failed with "Couldn't change that"). The series page's merge-change toast now says the real reason. The real cause of that failure was Fastify's default
  100-character limit on path parameters: the unmerge URL carries the listing's name key, and long doujin
  titles went over it (414 shown as "Bad Request"), so the server is built with `maxParamLength: 1000`.
- **Display choice** (`title_primary`): name, cover, description and tags (Dan, Dec 26) can each come from any merged
  listing (Manage > "Name, cover, tags…"). The description is read live from the chosen
  listing (falls back to the opened one's). Chosen tags (`tags_manga_id`, `chosenTagsFrom`, `shownAbout`) replace the opened
  listing's everywhere the series' own tags count: its page, Similar, the Library's filters and For you. They're the listing's own tags plus
  ones its description names; parodies, characters and the like stay with the description. Each listing's own tags stay stored as they were,
  so "Each source's own" undoes it at once. Hidden tags still go by each listing's own.
  The series page's sheets are portaled to the body: inside the page they sat under the phone's tab bar. Unmerging a listing the display used resets the display.
  Covers redirect to the chosen listing (`?raw=1` skips that for previews).
- **Suggested merges** (`mergehints.ts`, `GET /api/merge-suggestions`, `POST /api/merge-suggestions/dismiss
  {key} | {a, b}`): from every known listing (`knownListings`: opened, library, seen together), pairs that
  match the same MangaBaka entry (listed first) or have the same name once a version word is taken off
  ("Uncensored", "Censored", "Raw", "Colored"/"Full color", "Official"; bracketed or trailing). A plain
  base group alone isn't a pair. Since Nov 25 (Dan: doujin names carry too many tags and notes to match),
  listings also pair when the name shown after `tidyTitle` agrees, without a version word (`shownKey`;
  at least one of them doujin-style, and at least 6 letters left so "Ch. 1" can't pair). Order: MangaBaka,
  version, tidied name; the card says "Same title once the tags and notes are tidied away". Already merged listings share a key so never pair; dismissed pairs stay
  gone; 18+ listings are left out while 18+ is locked. Similar also splits such listings out of its
  groups into `sameSeries` for the series-page prompt. Nothing merges without a tap.
- **Compare before merging** (`CompareSheet`): both listings side by side (cover, full source title,
  source, chapter count and latest, recent scanlators, description excerpt) plus an optional page
  preview from the newest chapter number both have (stepping pages in sync), so quality or censorship
  can be judged. When they share no number but each has exactly one chapter (one-shots, doujin, whose
  numbering needn't agree; Dan, Nov 25), it compares those two chapters ("the only chapter"). Chapter 0
  counts as a number; unnumbered (-1) chapters don't. Dan picks which listing is **main** (default: the plainly named one, else the one with
  more chapters) and each side's version label (prefilled from its set version or its name's version
  word), then Merge calls the merge endpoint on the main listing and sets changed labels. Decision (Dan,
  Nov 23): never merge a suggestion without seeing this compare first.
- **Also on** remembers listings found together (`seen_listings`) so each copy lists the others even
  when a site's own search can't find them by another site's name.

### 5.7 Versions and move offers

- Each listing can carry a version label (Uncensored, Censored, Colored, Raw, Official or custom).
  A series can prefer one; with no choice, a listing labeled "Uncensored" is preferred.
  Result cards (Search, Discover, Home, series page rows) open a listing in the preferred version when the
  results include one (`SeriesGroup.prefer`, set from `refreshAliases` in `routes/merges.ts`), the furthest ahead among
  them; ties and the pre-load link go to the main listing (`groupOpenId`). Before Dec 6 a card opened the
  listing with the most chapters, so a one-chapter series opened whichever site answered first.
- **Auto-switch** (only for caught-up library series, at most every 20 h each) searches every
  merged name, keeps listings sharing ≥70% of chapter numbers, and asks first (never moves
  silently):
  - `back`: reading a non-preferred version and the preferred one has caught up → offer to move back;
  - `ahead`: same version further ahead elsewhere → "Move to X?";
  - `other-version`: only another version has newer chapters → "Continue in the Censored version?".
- Accepting moves the library entry, read chapters (by number), place and shelves. Declining hides
  the offer until that source gets even further ahead. Changing labels drops pending offers.

**Switch source by hand** (Dan, Dec 25): wherever a source can't be reached (the series page's "list saved last time" note
and its full error, and the reader's "Couldn't load this chapter's pages"), a switch button sits next to Try again
(`SwitchSource.tsx`): "Switch to X" with one other source, "Switch source" with a list when there are several, using the
same sources as Also on. `POST /api/manga/:id/switch` (`{ to, chapterNumber? }`) only accepts listings in `seen_listings`
for the series. In the library, the entry, shelves, read chapters and place move (`store.switchSource`), with Undo in the
toast; otherwise the other listing just opens. From the reader the same chapter number opens there. Nothing is needed
from the old source: its chapter list comes from the engine's saved copy (accepting a "Move to X?" offer too). NAS
downloads of the old listing stay. Also on starts from saved details and gives each source 20 s, so a dead one doesn't hold it up.

**Source link and chapter names** (Dan, Dec 25): Source in the series page's info list opens the series on that source's own
site in a new tab, from the engine's `realUrl` (`manga.url` on the series answer, http(s) only). The engine fills it when it
reads a series' details, so until then the name is plain text. Chapter names drop the number they repeat, for display only
(`chapterName` in `web/src/util.ts`, also in the reader's top bar): "Ch. 434 - Unholy Night" shows "Unholy Night". A name
that is only "Chapter 152" stays, and so does one whose number isn't the chapter's own; a volume in front is kept. Names
start in one column and wrap there (`.chNum` / `.chName`); phones still show only the number.

### 5.7b Chapters listed twice (Dan, Dec 5)

Some sources list a chapter more than once: MangaFire has an official copy (scanlator `official`, its blue check)
and a fan translation (no scanlator) of the same number. By default the series page and reader show one copy per
chapter number, official first (`applyCopies` in `web/src/copies.ts`; server twin `oneCopyEach` in
`server/src/copies.ts` for auto-download and Updates' Open). A "Copies:" chip row (Official / Not official or the
group names / All copies) appears above the chapter list when a series has duplicates; the pick is saved per listing
(setting `chapter_copies.<mangaId>`, `PUT /api/manga/:id/chapter-copies`, `copyPref` on the series answer). A
chapter read under the hidden copy counts as read, and your place moves to the shown copy. The MangaFire extension
has its own "merge chapters" preference (off by default) that would do this in the engine; Sapphire does it itself so
it works for any source and can be switched per series.

### 5.8 Downloads and offline

NAS downloads (one chapter at a time) read without the source; covers are saved too. On-device
offline chapters use Cache Storage and the service worker, and only work over https.

- *Failed downloads of read chapters* (Dan, Dec 5): `autoDeleteFor` clears a failed download row once its chapter is read
  (even with auto-delete off), and the chapter list hides the ⚠ retry mark on read chapters straight away.
- *Progress* (Dan, Dec 5: couldn't tell stuck from slow): the downloader keeps the page progress of the chapter
  downloading now in memory (`Downloader.progress`: done, total once the page list is in, `lastAt`), returned as
  `progress` on `/api/downloads` and `/api/manga/:id/downloads` (polled every 2 s). `ProgressBar` (`progress.tsx`)
  shows "Getting the page list…" (sliding bar) then "Page N of M", and "No progress for a while" after 30 s without a
  page. The series page shows one bar for the NAS chapter in progress (with how many wait) and one for saving to this
  device (`saveManyOffline` reports pages through `onPage`); chapter rows show the NAS percentage; Downloads shows a
  bar per downloading chapter.
- *Download unread / Cancel* (Dan, Dec 25: tapped Download all by mistake, it queued the whole series and couldn't be
  stopped): "Download all" is gone from the series page; **Download unread (N)** takes only chapters past the furthest
  one read (on a series not started, that's all of them). Older ones can still be ticked and downloaded. While a series
  has downloads waiting or running, **Cancel all** sits beside its progress bar (`DELETE /api/manga/:id/downloads/queue`,
  `Downloader.cancelSeries`): it drops the waiting ones and stops the current one at once; saved chapters stay.
- *Retries* (Dan, Dec 25; `Downloader.waits`): a page that fails is tried twice more (after 2 s and 6 s, with the page list
  asked for again once, since image links expire), unless the source refused it (403, 429, 503). A chapter that still
  fails goes back in the queue to be tried after 1 min, 10 min and 1 hour, then stays failed. Three different chapters
  of one source failing in a row rests that whole source for 15 min, 1 h and 3 h, then its waiting chapters fail too.
  The chapter waits are saved (`downloads.attempts`, `retry_at`), so a restart carries on; a source's trouble is kept in
  memory only. Downloads shows "trying again at 3:40 PM" with a **Retry** button (`POST /api/downloads/:id/retry`), and
  asking for a chapter by hand starts it over at once. Auto-download no longer re-queues a chapter that used up its tries.
  Resting chapters aren't counted in the queue overview.
- *Queue overview* (Dan, Dec 5, mock A): while the NAS queue works, Downloads opens with a summary card ("3 of 12"
  chapters, overall bar counting the current chapter's pages, time left from the last 5 chapters' average, Waiting /
  Series / Failed), the chapter downloading now with its page bar, and Up next in queue order (4 shown, "+ N more", Clear
  waiting → `DELETE /api/downloads/queue`). `queue` on `GET /api/downloads` (`queueOverview`); the batch (`Downloader.batch`,
  memory only) runs from the queue leaving empty until it's empty again. While locked, 18+ chapters aren't counted or named in it at all.

- *Saving to this device* fetches three pages at a time (`PAGES_AT_ONCE`, `inParallel` in `parallel.ts`; Dec 25), like the
  NAS downloader. A page that fails stops the rest, and the chapter only counts as saved once every page is in.

**Offline mode on phones** (Dan, Nov 23, all four parts):
- *Detection* (`connection.ts`): every API call goes through `apiFetch`; a failed connection, a proxy's own 502-504 page
  (Tailscale while the app restarts; Sapphire's own errors are JSON), or a response
  the service worker answered from its cache (it adds `x-sapphire-offline: 1`), marks the app offline.
  `/api/health` is pinged every 15 s while offline (and on the browser's `online` event or the app
  becoming visible) to come back.
- *Series page offline* (Dan, Dec 5): the normal `SeriesPage`, built from the `/api/manga/:id` copy saved with each
  chapter (the service worker answers it from Cache Storage). Same layout, cover, info, description and tags; the
  chapter list ("On this device") holds only chapters saved here (any saved chapter missing from that copy is added from
  its index entry; with no tick box the title gets 16px left padding, matching the ✕ on the right), read state merges `readHere()`, and the main button is the first saved chapter not read
  ("All read ✓" when none). Left out offline: Library/Like/Manage, NAS download and Save-to-phone buttons, chapter
  selection, mark read, Also on, Similar and merge prompts; each row has ✕ (remove from this device) instead. It
  reloads when the NAS comes back. With no saved copy, nothing of the series on this device, or an 18+ series while
  locked, it falls back to `OfflineHome` filtered to that series. Thumbnails asked for with `?v=` fall back to the
  saved copy without it. A series with one chapter saved still gets the chapter list (the one-chapter layout is
  only for series that have one chapter), and the page waits for the on-device list (kept in memory between visits)
  before drawing, so it doesn't redraw on Back (Dan, Dec 5: flicker). Going Back from the reader lands on the series page, not the library (Dec 5).
- *Opening the app with no connection* (Dan, Dec 5: a blank page and iOS's "Turn off Airplane Mode" when the app was
  launched while already offline): the service worker precaches the page and its built files when it installs
  or updates (`precacheShell`), and a failed page load falls back to that copy, so the app and its offline
  library open even as the first thing after an update. Open the app once online after an update.
- *Opening a saved chapter* (Dan, Dec 5): the service worker answers `/api/chapters/:id/pages` from the saved copy
  first (a saved chapter's page list never changes), so the reader doesn't sit on "Loading pages from the source…"
  waiting for a request to a missing or slow connection to fail. Other API calls stay network-first. The reader's chapter loading screen is a
  fixed full-screen black overlay (`.readerLoading`) with the cat centred, not a block at the top of the page.
- *Offline home* (`OfflineHome` in `offline.tsx`): while offline, an amber bar shows and every page except
  Downloads and series pages (see above) shows what's saved on this device, grouped by series,
  with "Read Chapter N" for the first one not read here. 18+ series are listed only if 18+ mode was on;
  saves from before offline mode are back-filled with the 18+ flag and chapter number when online.
- *Progress while offline*: `saveProgress` queues saves in localStorage (`sapphire.pending`: the latest
  place per series plus every finished chapter, each once) and remembers finished chapters locally
  (`sapphire.readHere`). The queue is sent when the NAS is back, each series' saves in order;
  a newer save for a series with something queued joins the queue behind it. Offline progress can overwrite a place set later on another device.
  Until the queue is sent, `series()` / `seriesSaved()` put the newest queued place (`pendingPlace`) over the
  answer's `progress` (often the service worker's older copy), so reopening a chapter offline resumes where
  you stopped (Dec 18; before this it went back to the place from the last online visit).
- *Saves that fail while online* (Dec 25) use the same queue: no connection, a proxy error, 5xx, 408 or 429 keep the
  save and retry after 5 s, doubling up to 5 minutes (and when the app next opens). Only Sapphire's own 4xx answer
  drops one. Before this, any answer at all emptied the queue, so a restart behind Tailscale lost progress.
- *Saving many*: series page "Save next 5 to phone" (unread from your place on) and "Save to phone" for
  ticked chapters (`saveManyOffline`); rows show a phone icon when saved here.
- *Tidy*: moving forward from a finished chapter removes its copy on this device (toggle on Downloads ›
  On this device, `sapphire.offline.autoRemove`, default on). Offline, the reader's previous/next skip to
  chapters saved here, and the end screen says when none are left.
- *18+ offline* (`offlineLock.ts`, Dan Nov 23): with no NAS the phone checks the lock itself, since it only
  guards what's saved there. The PIN is checked against a PBKDF2-SHA256 hash (310k rounds, random salt) kept
  in localStorage after the PIN last worked online (5 wrong tries → 5-minute wait); Face ID asks for this
  site's passkey with user verification and accepts it if the authenticator data shows the same site and
  the UV flag (no signature check: there's no NAS to issue a challenge). Passkey ids are learned when Face ID
  is set up or used, and replaced by the NAS's list whenever the 18+ dialog opens online. The last known
  "PIN set / Face ID set up" is kept so the lock looks right offline. Setting or changing the PIN needs the
  NAS. An offline unlock (`AdultState.offline`) ends when the NAS is back; its own lock decides again.
  Trade-off: someone who could read the phone's app storage could brute-force a short PIN's hash offline.
- Limits: the app must be opened online once after an update for the phone to pick it up. Auto-delete removes downloaded chapters once they're read (finished in the reader or marked read by
hand), except the chapter your place is on; finishing or marking also tops up auto-download.

### 5.9 Updates and backups

Settings compares the running image with the newest on GHCR (by digest; commit label for the
version), and the engine with the newest Suwayomi release. Installed and Latest each show when they were built
(Dan, Dec 5): CI bakes `APP_BUILT` (UTC build time) into the image next to `APP_VERSION`; for the latest image and
older builds without it, the image config's `created` time is read from GHCR (`latestBuilt`, `currentBuilt` on `/api/update`).
*Changelog* (Dan, Dec 5): each version is one commit on main, so the changelog is the commit messages
(`GET /api/changelog` → `changelog()` in `updater.ts`: last 60 commits from GitHub, subject as the summary, body as bullet
points (`detailItems`: `- ` lines, else one per sentence; trailers dropped) shown as a list; when GitHub's API refuses (60 calls/hour per address unauthenticated, shared with the update
check) or can't be reached it reads the public `commits/main.atom` feed instead (last 20, `commitsFeed`), cached 10 min). Software update has a Changelog link ("What's new in the latest version"
when one is available) opening a sheet: Installed and Latest tagged, versions newer than installed marked New, ones
not yet built "Not ready yet". Commit subjects are therefore written as plain user-facing lines (CLAUDE.md). Update now asks Watchtower over its HTTP
API; the engine updates only on request.

**Backups and restore (Dan, Dec 25):** the database is snapshotted daily into `backups/` (7 kept; written aside, then
renamed) and can be downloaded from Settings > Backup (`Backups.tsx`).
- *Second place*: `BACKUP_DIR_2` (off by default; a mounted folder on another drive) gets a copy of each snapshot, 7 kept.
  A failure there never affects the main backup, and if the main one fails the second still gets its own. The folder is
  never created by the app (missing = drive not there). `backup-status.json` in the data folder holds the last success
  and the latest error per place, shown in Settings, with a warning when both places are on the same drive.
- *Restore*: from the list (either place) or an uploaded file (streamed, 1 GB limit). `POST /api/backups/check` or
  `/upload` first shows series, chapters read and last reading for the backup next to now; the sheet says what is lost.
  A file must be an undamaged Sapphire database (integrity check, expected tables, no triggers or views) and not
  from a newer version (`SCHEMA_VERSION` in `store.ts`, saved as `user_version`: raise it when an older version would
  misread a change). Only names matching the backup pattern are ever opened.
- *Swap* (`restore.ts`): a copy is migrated by opening it with `Store`, everything as it is now is saved as
  `before-restore-*.db` (3 kept, listed too, so a restore can be undone), and the copy waits as `restore/pending.db`. The
  app then exits with code 0, which `launch.mjs` passes on, so Docker's restart policy starts the container again
  (not a failed start). `applyPendingRestore` runs before the database is opened: it moves the current files (with
  `-wal`/`-shm`) to `restore/old/` and the copy into place. `old/` is deleted once the app is listening. If it can't start,
  the same start puts the old database back; if it was cut off, the next one does. `restore/last.json` says how it went.
- *What a restore keeps from today*: the list of downloaded chapters (it has to match the files on disk) and, when a PIN is
  set, the PIN and passkeys. 18+ mode is locked afterwards.
- *Lock*: download, check, upload and restore need 18+ mode unlocked once a PIN is set (backups hold the 18+ library and
  the PIN's hash); dates and sizes are listed either way.
- Limits: needs a restart policy (the compose file has one). Saved series point at the engine's own ids, so a backup
  fits the engine data it was made with (`data/engine` isn't in it).

**Failed-update fallback (Dan, Dec 6, after a build crashed on start and needed UGOS to recover):** each image carries
the image it replaced in `/app/previous` (Dockerfile `previous` stage from `PREVIOUS_IMAGE`, default
`ghcr.io/danjaekim/sapphire:latest`; its dist, node_modules, web build and `version.json`). The image runs
`server/launch.mjs` (plain JS, no deps): it starts `dist/index.js` and waits up to 2 min (`STARTUP_TIMEOUT_MS`) for
`/api/health`. On a crash or timeout it writes `<DATA_DIR>/startup-problem.json` (time, failed build, trimmed error)
and runs the previous version with `SAPPHIRE_FALLBACK=1` and its own `APP_VERSION`/`APP_BUILT`, so Settings shows it as
installed and offers the next update. `GET /api/startup-problem` returns the problem only in fallback mode, and
`StartupProblem.tsx` shows a red banner with "Show error" and a link to Software update. If the previous version also
fails (or there is none), the launcher serves a rescue page on the same port with the error and an Update now button
(`POST /rescue/update` → Watchtower). A clean start deletes the file. Limits: only start-up failures (a crash after
`/api/health` answered just restarts the container); a database change the new version made before crashing stays;
the first fallback only gets the banner once the previous version has this code.

### 5.10 MangaBaka (detailed tags)

- Why: source tags are often generic. MangaBaka (api.mangabaka.org, public, no key; CC BY-NC-SA,
  credited on the page) has nested tags weighted per series (core, defining, recurrent, incidental) and
  a content rating (safe, suggestive, erotica, pornographic; sexual content only).
- Matching (`findOnBaka`): searches the shown title, source title, merged names and description alt
  names (max 3 searches). A result with the same AniList id (tracker link, else `anilist_meta`) wins; else
  an exact normalized title/alt-title match, rejected if it points at a different AniList entry. Near
  misses never match.
- Cache: per title key in `mb_links`; a match is re-read after 14 days, a miss retried after 7. Manual
  picks (or "It isn't on MangaBaka") stick until "Find it automatically". If MangaBaka is unreachable the
  last known data is served (`status: "unavailable"`).
- Display (Dan, Nov 23: matching and display first): the series page loads it after the page. It shows
  core and defining tags the source's list lacks as outlined chips, minor ones behind "+N minor", and
  spoiler tags never (dropped server-side). A credit line shows the content rating when it isn't safe,
  plus "Wrong match?" / "Find it", which opens a picker sheet (search by name, address or number).
- Endpoints: `GET/PUT/DELETE /api/manga/:id/mangabaka` (`?refresh=1`; PUT `{mbId}` or `{mbId: null}`),
  `GET /api/mangabaka/search?q=`.
- Recommendations (`bakatags.ts`; Dan's go, Nov 23): a series' MangaBaka tags become a vector: core 3,
  defining 2, recurrent 1, incidental 0.35, unweighted 0.5; genres x0.3; spoilers dropped. Each tag gives its
  ancestors 0.35 per level (never the top-level bucket like "Themes"). Similarity is cosine.
  - Taste: liked series' vectors summed by liking weight (not-interested ones at -0.8). For you and the deep
    rows multiply each candidate's fit by `boostFrom(cosine)`: 1 with no data, 0.85 to 1.65 with data, so
    having data is not itself a bonus. Candidates still come from source genre browsing; MangaBaka only re-ranks.
  - Similar (rebuilt Nov 24 at Dan's ask, "match on the detailed tags"): the candidate pool is MangaBaka's
    own similar list (`GET /v1/series/{id}/similar`, +0.1 head start since it also weighs author/relations)
    plus the series carrying this one's most telling tags (4, or 5 for explicit series; core, then defining,
    then recurrent, MangaBaka's order within a rank (not rarity, since Nov 25); no genres, spoilers or broad tags: demographics like
    Seinen, Male/Female Lead, Adult/Smut-style labels, any tag on over 15,000 series), one
    `GET /v1/series/search?tag=ID&limit=50` each, cached a week as `mb_tag.<id>`. For an explicit series the
    search adds `content_rating=<its rating>` (cached as `mb_tag.<id>.<rating>`), since unfiltered pools were
    mostly safe titles that the rating gate then dropped (Dan, Nov 24: "very thin"). Every candidate is ranked
    by cosine of its whole weighted tag vector against this series (kept above 0.12), held to the same content
    rating, and the best are looked for on your sources (4 at a time; best 30 stopping at 12, or best 60
    stopping at 16 for explicit series; `findOnSources`, cached a week under `baka_match.*`). The genre-based
    results follow, boosted by closeness, minus any MangaBaka knows are unrelated (cosine < 0.08). "Matched
    mostly on" names this series' specific tags (broad ones left out) the found ones share most. First open of
    a series costs 4 to 5 tag searches (2.5 s apart) plus source searches; later opens reuse the caches.
    `GET /api/manga/:id/similar?debug=1` skips the hour cache and adds `debug` (MangaBaka id/rating, tags
    searched, pool size, candidates ranked/tried/found, genre results found/kept) for checking on the NAS.
    MangaBaka records saved before tag ids were kept (all tags lack `id`) are fetched again on the next
    lookup (at most hourly), since without ids no tag searches can run (Dan's debug output, Nov 24: `telling: []`).
    (Multi-tag search can't do AND: repeated `tag=` keeps only the first, commas match nothing; checked live
    Nov 23. Whether v1 search honours `content_rating` is not yet checked live; if ignored, nothing is lost.)
  - Background lookups (`enrichBaka`): liked series and up to 20 candidates per For you / deep / Similar
    build are looked up one at a time; tag-search results are cached too. The For you and deep cache keys
    include how many liked series have MangaBaka tags, so new tags bring a rebuild (within the 3h gap rule).
- 18+ offer: a series MangaBaka rates erotica or pornographic that isn't 18+ (and not marked not 18+)
  shows "Move it to 18+?" with Mark as 18+ / Keep it here. Keep marks it not 18+, or when 18+ mode is
  locked remembers the answer on that device (localStorage `bakaAdultKept.<id>`).

### 5.11 Doujin collections (Dan, Dec 26)

Different works that belong together, unlike merges (one work on several listings); the two never mix, and progress stays per entry.

- **Which series**: 18+ (source or mark), and doujin-like: a `[Circle (Artist)]` in the title, Artists/Groups in the description, a
  doujin genre, or a single chapter. Everything here needs 18+ unlocked: `/api/collections/*` answers 403 while locked, and
  `/api/manga/:id/collection` answers `null`. Dan chose 18+ doujins first; other series with a "2" are more often seasons.
- **Finding** (`detect` in `routes/collections.ts`): searching a name directly is hit and miss (Dan), so it searches the sources for
  the artist and circle (at most two names) and also for the work's own name on 18+ sources, keeps 18+ results, then
  compares names. The circle search is shared with Similar's "Same group" row (`searchFor`, kept 10 minutes), so opening a doujin adds
  about two searches, once a week.
- **Comparing** (`relatedTo`): every name in a title ("A | B") is read as base + part: numbers, "Ch./Vol./Part 2", "#2", roman numerals,
  Zenpen/Kouhen, 前編/後編, ranges and Soushuuhen/Compilation (compilations), After/Extra/Omake (extras). Entries that share a
  base with this one, or with one that does, belong. A title that names other makers never joins. "Base: subtitle" joins only when
  another entry is called just "Base". Numbers above 199 count as years or part of the name. No part = part 1.
- **When**: the first time a doujin opens it's looked up behind the page (like Similar) and saved. After that the saved one shows at
  once, and new parts are looked for in the background every 7 days, or after 6 hours when an 18+ source didn't answer.
- **Order** (`slotsOf`): parts by number, extras, then compilations. Uploads of the same part share one spot ("2 copies"), opening the one
  you started, else an uncensored one. A part counts as read when any copy, or a read compilation covering it, is read. Next never
  goes to a compilation, and after one goes to the first part it doesn't cover.
- **Edits always win**: once edited, later finds only add entries (slotted in by part), and one you took out isn't added back.
  They appear without asking (decision, Dan Dec 26: a wrong one is harmless, unlike a merge). A listing is in one collection at a time.
- Endpoints: `GET|POST /api/manga/:id/collection`, `GET|PUT /api/collections/:id`, `POST /api/collections/:id/reset`,
  `GET /api/collections/:id/more`.

## 6. Testing and running

- `cd server && npm ci && npx vitest run`: all server tests, plus web code that needs no browser
  (`npm ci` in `web/` first).
- `cd web && npx tsc --noEmit -p .`: type check the web app.
- `cd e2e && npm ci && npm test`: opens the main screens in a real browser at phone and desktop size (build `web/`
  first). `e2e/app.mjs` starts a fake engine (`engine.mjs`) and the real server on free ports with a new seeded database
  (`seed.ts`) for each spec file and worker (`test.use({ library })`), blocks the internet, and fails a test when the page throws. CI runs it before building the
  image. Playwright is pinned to the version the cloud workspace has.
- Local run: `cd server && npm run dev` and `cd web && npm run dev`.
- The cloud sandbox can't reach the manga sites; UI changes are checked against the fake engine above.

## 7. Open questions and tasks

Keep this list current: add items when they come up, remove them when done or dropped.

**Waiting on Dan**
- Add an app password? Asked, no answer yet.
- Discover: keep Popular/Latest/Top rated/Newest/A–Z as tabs, or one "Browse" tab with a Sort
  dropdown? Offered, no answer yet.
- Tailscale HTTPS works (Dan, Nov 23). `PUBLIC_URL` may still be the LAN http address; set it to the https
  address so notification taps open over https.
- The compose file on the NAS is Dan's own copy (it holds passwords), so these from Dec 25 only take effect once Dan edits
  it and redeploys (README has the steps): close engine port 4567 (delete `ports:` under `engine`); optionally the log size
  limits (`logging:` on each service) and a second backup folder (`BACKUP_DIR_2` and its volume).
- GHCR package visibility: if private, Watchtower needs `/root/.docker/config.json` mounted.

**Deferred by Dan (revisit later)**
- MangaFire refusing requests (§5.3): Dan won't solve puzzles by hand, and is fine waiting for the next stable engine
  release or dropping the source (Dec 25). Try it again after that release.
- Alert quiet hours / daily digest.
- MyAnimeList and MangaUpdates trackers (AniList is done).
- Exclude-per-tag and All/Any genre matching in filters.
- Status filter (needs per-series lookups).

**Not yet verified against live sources**
- Faster Search and Discover (Dec 26): measured on made-up slow and dead sources. How much Dan's NAS gains, and whether every
  extension reports its last page correctly (one that wrongly says "no more" would end early), isn't known.
- Author search filled in from the engine's stored authors (Dec 26): the query matches the engine's code, but only ran on a fake engine.
- Doujin collections (Dec 26): tested on made-up titles, a fake engine and in Playwright. How well Dan's sources answer a search for
  an artist's or circle's name isn't known; where they answer poorly, collections have gaps. Dragging not tried on an iPhone.
- Continuous reading and auto-scroll (Dec 25): checked in Playwright, not on Dan's iPhone (whether swapping the address
  mid-flick interrupts the scroll, and memory over a long session).
- Suggested merges and the compare sheet on Dan's real listings (page previews depend on the sources serving pages).
- MangaBaka: effect of the re-ranking on real For you rows, and the new Similar, not yet judged by Dan.
- For you deep rows and AniList "also liked" rows on real sources.
- Reader resuming on first open and offline (Dec 18): checked in Playwright with a slow fake series answer,
  not yet on Dan's phone.
- Reading matched to new chapter ids, and opening a chapter from another NAS copy while MangaFire is out of
  reach (Dec 25): checked against a fake engine and in Playwright, not yet on Dan's NAS.
- Source link (Dec 25): checked against a fake engine and in Playwright; whether each source gives the engine a working
  address isn't checked on Dan's NAS.
- Page retry with refreshed links (Dec 23): tested against a fake engine; that expired links are what failed on
  Dan's sources is an inference. It relies on the engine's `fetchChapterPages` storing fresh links each time.
- MangaUpdates recommendations through MangaBaka (`?schema=full` and the `response` field names) and the
  candidate-side importance weighting (Nov 25).
- Version-aware move offers and the "Also on" memory on Dan's real libraries.

## Keeping this document current

Any change to features, logic, data model, settings, endpoints, deployment or decisions must
update this document **in the same commit**: the relevant section, the code map or data model if
files or tables changed, and §7 (add new open questions, remove finished ones). Update the
"Last full audit" date when the whole document is re-checked against the code. When something
here turns out to be wrong, fix it rather than working around it.
