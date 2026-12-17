# Audiobookshelf Custom Modifications (`v2.39.0-custom`)

This document tracks all custom features, fixes, and architectural modifications made to Audiobookshelf in the `Cobolt78/audiobookshelf` repository.

---

## 1. Discover Shelf Series Recommendations

### Summary
* **Problem**: Upstream Audiobookshelf completely excludes series books from the "Discover" shelf if any book in that series has been started or finished. Additionally, Sequelize's `separate: true` with `limit: 1` combined with an outer limit caused a severe probability bias that resulted in only standalone (non-series) books appearing in Discover.
* **Fix**:
  1. Updated `getDiscoverLibraryItems` in `server/utils/queries/libraryItemsBookFilters.js`.
  2. Removed `limit: 1` from the separate include so all books are evaluated, and JavaScript maps to find the first unread/unstarted book for each series.
  3. Included unstarted series books in the random pool alongside standalone books.

### Modified Files:
* `server/utils/queries/libraryItemsBookFilters.js`

---

## 2. Bandwidth & Data Usage Tracking per User

### Summary
* **Problem**: Audiobookshelf natively tracks playback duration (listening sessions/minutes), but has no way to track network egress or data usage (MB/GB transferred). When users download full audiobooks or stream high-bitrate files, server bandwidth is consumed without any visibility for the administrator.
* **Feature**:
  1. **Zero-Overhead In-Memory Buffer**: Middleware captures outgoing wire/socket bytes across all HTTP requests (streaming audio, HLS chunks, item downloads, ebooks, covers, and API responses). Data is aggregated in an in-memory map and batched into SQLite every 60 seconds (and on server shutdown) via atomic UPSERT transactions.
  2. **Categorization**: Automatically classifies traffic into:
     - `Streaming`: Audio playback, HLS segment requests, session audio streams.
     - `Downloads`: Explicit item downloads, zip archives, ebook file downloads.
     - `Other`: Cover images, API JSON responses, web client assets, RSS feeds.
  3. **Attribution**: Identifies the authenticated user (`req.user.id`), attributes HLS stream segments to the active session user, and attributes unauthenticated/public traffic to `Anonymous / Public`.
  4. **Toggle Setting**: Added `enableBandwidthTracking` to Server Settings. Admins can toggle bandwidth tracking ON or OFF at any time in **Settings > General**.
  5. **Admin Dashboard (`/config/bandwidth`)**:
     - **Summary KPI Cards**: Data transferred Today, Last 7 Days, This Month, This Year, and All-Time with Internet (WAN) vs Local (LAN) breakdown.
     - **Timeline Chart**: Interactive daily transfer bar chart with hover tooltips and category breakdown.
     - **Time Range Filters**: Today, Last 7 Days, Last 30 Days, This Year, All Time.
     - **Traffic Type Filters**: All Traffic, Internet Only (WAN), and Local Only (LAN).
     - **User Breakdown Table**: Complete breakdown showing each user's username, Internet (WAN) bytes, Local (LAN) bytes, streaming bytes, download bytes, total bytes, and percentage bar of total traffic.
     - **User Filter**: Filter chart and stats by specific user or view all users combined.
     - **Clear Records**: Admin action to reset/clear historical bandwidth statistics.
     - **UI Alignment & Stacking Fixes**: Resolved vertical offset of User Filter dropdown and fixed z-index stacking context to prevent chart bars from overlaying open dropdown menu options.
  6. **Local Network vs Internet (LAN / WAN) Tracking**: Automatically detects private RFC 1918 subnets (`192.168.x.x`, `10.x.x.x`, `172.16.x.x`, loopback, IPv6 local) vs external remote WAN IPs (including Cloudflare and reverse proxy headers) to distinguish data leaving the home internet from local Wi-Fi traffic.
  7. **User Profile Integration (`/config/users/:id`)**: Displays the user's total data transferred alongside their total listening time.
  8. **Book & Media Item Activity Breakdown**:
     - Added `BandwidthItemStat` model and `bandwidthItemStats` table tracking per-user, per-day, and per-book egress (`libraryItemId`, `itemName`, `category`, `bytesLocal`, `bytesInternet`, `bytesTotal`, `requests`).
     - Identifies titles and items from `/api/items/:id/...`, active playback sessions (`/public/session/:id/track/:index`), and HLS streams (`/hls/:stream/:file`) with in-memory caching.
     - Displays dedicated "Book & Media Activity Breakdown" table when a user is selected or date is filtered.
  9. **Interactive Date Bar Filtering & User Breakdown**:
     - Clicking any bar in the timeline chart filters stats, user breakdown, and book activity specifically to that single date, with a one-click "✕ Clear Date Filter" button.
     - Fixed user breakdown aggregation to strictly filter by selected date and compute user percentage against the selected date's traffic volume (or overall range total when no date is selected).
     - Displays total data volume and user count on the selected date breakdown header.
     - Fixed tooltips and summary metrics to dynamically reflect the selected traffic filter (All, Internet WAN, or Local LAN) with explicit notices for historical data recorded prior to LAN/WAN separation.
  10. **Streamlined Navigation & Clickable Users**:
      - Clicking any user in the "Data Usage Breakdown by User" table immediately selects and navigates to that user's detailed view.
      - Added a prominent "Back to All Users" button in the top toolbar and above the breakdown tables.
  11. **Hybrid High-Resolution Drill-Down Architecture**:
      - **24-Hour Time-of-Day (Hourly) Breakdown**:
        - Added `BandwidthHourlyStat` model and `bandwidthHourlyStats` table tracking hourly egress (`date`, `hour`, `bytesStream`, `bytesDownload`, `bytesOther`, `bytesLocal`, `bytesInternet`, `bytesTotal`, `requests`).
        - When a single date is selected or filtered, an interactive 24-hour histogram (`00:00` to `23:00`) is rendered showing the exact hours of traffic spikes, request volume, and category distribution.
      - **Rolling 48-Hour High-Resolution 10-Minute Area Waveform**:
        - Added `BandwidthTimeStat` model and `bandwidthTimeStats` table capturing 10-minute intervals (`bucketTime`, `timeLabel`, `date`, `hour`, `minute`).
        - **Automatic 48-Hour Pruning**: Prunes rows older than 48 hours on every periodic flush to cap table size at ~1,440 rows (~200 KB in SQLite) preventing long-term database bloat.
        - **Smooth SVG Area/Line Waveform**: Built a lightweight native SVG area and line waveform covering 288 contiguous time buckets over 48 hours. Zero DOM overhead or heavy chart dependencies.
        - **Interactive Crosshair HUD**: Moving mouse across the waveform displays a vertical crosshair guide and floating telemetry HUD pill showing exact time bucket, ~Mbps burst rate, MB transferred, WAN vs LAN, and category breakdown.
  12. **Accurate Item Activity Categorization & Multi-Activity Attribution**:
      - Aggregation dynamically designates the primary activity (`stream`, `download`, or `other`) according to the highest transfer volume.
      - Secondary activity indicators (e.g. `+27.29 KB other`) with detailed breakdown tooltips on the Book & Media Activity table.
  13. **Expanded Full-Width Responsive Dashboard Layout**:
      - Replaced the constrained 900px form wrapper with an expanded responsive layout for the Bandwidth Stats dashboard (`configContentWide`).
  14. **Hairpin NAT Auto-Detection, Local Interface Enumeration & Classification**:
      - Auto-detects server public WAN IP with a 6-hour refresh schedule to classify hairpin NAT loopback traffic as Local (LAN).
      - Enumerates host adapter addresses (`os.networkInterfaces()`) and supports Carrier-Grade NAT (`100.64.0.0/10`) for Tailscale / NetBird.
      - Added `bandwidthLocalSubnets` in Server Settings with CIDR bitmask evaluation and configuration input in **Settings > General**.

### Modified Files:
* `server/models/BandwidthStat.js`
* `server/models/BandwidthItemStat.js`
* `server/models/BandwidthHourlyStat.js`
* `server/models/BandwidthTimeStat.js`
* `server/managers/BandwidthManager.js`
* `server/Database.js`
* `server/Server.js`
* `server/objects/settings/ServerSettings.js`
* `server/controllers/StatsController.js`
* `server/routers/ApiRouter.js`
* `client/pages/config/index.vue`
* `client/components/app/ConfigSideNav.vue`
* `client/pages/config.vue`
* `client/pages/config/bandwidth.vue`
* `client/pages/config/users/_id/index.vue`
* `test/server/managers/BandwidthManager.test.js`

---

## 3. Series Metadata Scanner, iTunes Fallback & Real-Time Reconciliation

### Summary
* **Problem**: Upstream Audiobookshelf has no visibility into missing books within a series or upcoming audiobook releases. External applications (such as Books On Demand) and users had no automated mechanism to know when books were missing, lacked author and narrator details in provider feeds, had no fallback when Audible lacks a series entry, and had to wait for periodic scans to clear entries after adding or matching missing books.
* **Feature**:
  1. **Audible Metadata Provider Integration (`server/providers/Audible.js`)**:
     - Queries Audible search and series catalog APIs across configurable regions (`us`, `uk`, `de`, `fr`, `jp`, etc.).
     - Parses series structure, volume numbering, release dates, ASINs, covers, and contributors (`authors` and `narrators`).
     - Extracts comma-separated author and narrator names for every candidate book.
     - Categorizes books into `owned` (already in library), `missing` (released books missing from library), and `upcoming` (future release dates).
  2. **SeriesProviderEntry Model, Migration & Idempotent Schema Check (`server/models/SeriesProviderEntry.js`)**:
     - Database table `seriesProviderEntries` persists entries with `libraryId`, `seriesId`, `seriesName`, `title`, `author` (`TEXT`), `narrator` (`TEXT`), `position`, `releaseDate`, `asin`, `coverUrl`, `summary`, `provider` (`'audible'` | `'itunes'`), and `entryType` (`upcoming` vs `missing`).
     - Added migration `server/migrations/v2.37.3-add-author-narrator-to-series-provider-entries.js` to add `author` and `narrator` columns cleanly.
     - Implemented idempotent startup column verification in `Database.ensureSeriesProviderColumns()` and `SeriesProviderManager.ensureColumns()` so legacy databases without a version bump never encounter `no such column` runtime errors.
  3. **iTunes Fallback Scraper with Anti-False-Positive Validation (`server/providers/iTunes.js`)**:
     - Fallback mechanism triggered in `SeriesProviderManager` when Audible returns no series matches or child entries.
     - Queries iTunes audiobook search (`media: 'audiobook'`, `entity: 'audiobook'`) with polite backoff and rate-limit (HTTP 429) retry handling.
     - **Strict Validation**:
       1. **Author Verification**: If series authors are known, matches candidate's `artistName` against known authors by exact match, substring, or surname + first-initial.
       2. **Series Match**: Verifies collection name contains the normalized series title or core series name without common suffixes (trilogy, saga, chronicles).
       3. **Ownership Check**: Cross-references against library owned books by normalized title, base title, clean title, or sequence number.
     - Standardizes entry shape with `provider: 'itunes'` and `asin: null`.
  4. **Automatic Real-Time Reconciliation (`SeriesProviderManager.reconcileBookAgainstProviderEntries`)**:
     - When a book is added, quick-matched, or metadata-edited, immediately reconciles against `seriesProviderEntries` to purge stale entries without waiting for scheduled scans.
     - **Strict Series Scoping**: Scoped strictly to the book's assigned `seriesId`(s) in `bookSeries` so unassigned books do not prematurely clear provider entries.
     - Deletes matching entries by ASIN (case-insensitive), sequence (numeric equality), or title (normalized, clean, or base title).
     - Hooked into:
       - `server/controllers/LibraryItemController.js`: `updateMedia`
       - `server/scanner/Scanner.js`: `quickMatchLibraryItem`
       - `server/scanner/BookScanner.js`: `scanExistingBookLibraryItem` and `scanNewBookLibraryItem`
  5. **SeriesProviderManager (`server/managers/SeriesProviderManager.js`)**:
     - Manages background scan execution, cancellation, live rate limiting protection, and real-time WebSocket progress broadcasts (`series_provider_scan_progress`, `series_provider_scan_completed`, `series_provider_scan_cancelled`, `series_provider_scan_failed`).
     - Exposes REST endpoints `/api/libraries/:id/series-provider/scan`, `/cancel`, `/status`, and `/api/libraries/:id/upcoming-releases`.

### Modified Files:
* `server/providers/Audible.js`
* `server/providers/iTunes.js`
* `server/models/SeriesProviderEntry.js`
* `server/migrations/v2.37.1-create-series-provider-entries.js`
* `server/migrations/v2.37.3-add-author-narrator-to-series-provider-entries.js`
* `server/managers/SeriesProviderManager.js`
* `server/controllers/LibraryController.js`
* `server/controllers/LibraryItemController.js`
* `server/controllers/SeriesController.js`
* `server/scanner/BookScanner.js`
* `server/scanner/Scanner.js`
* `test/server/providers/iTunes.test.js`
* `test/server/providers/Audible.test.js`
* `test/server/models/SeriesProviderEntry.test.js`
* `test/server/managers/SeriesProviderManager.test.js`
* `test/server/controllers/SeriesProviderEndpoints.test.js`

---

## 4. Automated Scheduling & Quick vs Full Audible Scan

### Summary
* **Feature**:
  1. **Configurable Background Sync (`CronManager.js`)**:
     - Added dedicated scheduled cron task in `CronManager.js` for Audible series synchronization.
     - Configurable via server/library settings (`seriesScraperSchedule`), defaulting to every 7 days on Monday at 3:00 AM (`0 3 * * 1`).
     - Added dedicated GUI configuration in **Settings > Libraries > Edit Library > Scanner Settings**.
  2. **Audible Quick Scan vs Full Scan**:
     - **Quick Scan (`quick: true`)**: Filters series pool to only new series added since the last scan or series with modified books, avoiding redundant Audible API queries and minimizing memory/CPU usage.
     - **Full Scan (`quick: false`)**: Re-scans all series across the entire library.
     - Accessible via split button dropdown in Series view and library action menus.

### Modified Files:
* `server/managers/CronManager.js`
* `server/models/Library.js`
* `client/components/modals/libraries/ScheduleScan.vue`
* `client/components/tables/library/LibrariesTable.vue`

---

## 5. Series Completion & Upcoming Releases Web UI

### Summary
* **Feature**:
  1. **Series Completion Filters (`server/utils/queries/seriesFilters.js`)**:
     - Added Completion filters to the Series page filter dropdown:
       - `Has Missing Books`: Series with one or more missing books detected.
       - `Complete Series`: Series with all published books present in the library.
       - `Has Upcoming Releases`: Series with confirmed future audiobook release dates on Audible.
     - Added sorting options by upcoming release date (`upcomingDate`) and missing books count (`missingBooks`).
  2. **Series Cards Badges & Progress Display (`LazySeriesCard.vue`)**:
     - Added clear read progress indicator (e.g. `5/8 Read`) replacing ambiguous percentages.
     - Added missing books indicator (e.g. `2 Missing`) and upcoming release badge (`Upcoming Release`).
     - Added series book number badge `#X` on individual book covers.
  3. **External Series Tracking Panel (`SeriesProviderEntries.vue`)**:
     - Dedicated section on series details page (`/library/:library/series/:id`) displaying:
       - Upcoming Releases grid with cover art, series position badge, release date, summary, and direct Audible pre-order link.
       - Missing Books from Library grid with position numbers and Audible store links.
       - Instant "Re-check Audible" button to refresh data for that series.
  4. **Home Shelf "Upcoming in Series"**:
     - Added a dedicated personalized home shelf displaying books in series that have upcoming releases.

### Modified Files:
* `client/components/cards/LazySeriesCard.vue`
* `client/components/widgets/SeriesProviderEntries.vue`
* `client/pages/library/_library/series/_id.vue`
* `server/utils/queries/seriesFilters.js`
* `server/utils/queries/libraryFilters.js`

---

## 6. Interactive Home Shelf Navigation & Subfilter Resolution

### Summary
* **Problem**: Upstream Audiobookshelf home shelves (Continue Listening, Continue Series, Recently Added, etc.) had non-interactive placarded headers. When navigation was initially added, clicking a shelf header routed to the library page showing all books sorted newest to oldest because unencoded filter IDs (`progress.in-progress`) produced binary garbage when passed through Base64 decoders.
* **Fix**:
  1. **Clickable Shelf Placards**:
     - Both standard bookshelf view ([`BookShelfRow.vue`](file:///c:/Audiobookshelf%20Project/My%20Versions/audiobookshelf-core-2.37.1/client/components/app/BookShelfRow.vue)) and detail slider view ([`BookShelfCategorized.vue`](file:///c:/Audiobookshelf%20Project/My%20Versions/audiobookshelf-core-2.37.1/client/components/app/BookShelfCategorized.vue)) feature interactive headers with hover states and chevron indicators.
     - **Continue Listening**: Routes to library filtered to `in-progress` books sorted by most recent progress (`filter=progress.<encoded 'in-progress'>&sort=progress&desc=1`).
     - **Continue Series**: Routes to library filtered to `continue-series` items (`filter=progress.<encoded 'continue-series'>`).
     - **Listen Again / Read Again**: Routes to library filtered to `finished` books sorted by completion date (`filter=progress.<encoded 'finished'>&sort=progress.finishedAt&desc=1`).
     - **Recently Added / Recent Episodes**: Clears prior filters and sorts by `addedAt` descending (`filter=all&sort=addedAt&desc=1`).
     - **Recent Series**: Routes to Series page sorted by `addedAt` descending (`/series?filter=all&sort=addedAt&desc=1`).
     - **Upcoming Series**: Routes to Series page filtered to `completion.has-upcoming` (`/series?filter=completion.<encoded 'has-upcoming'>`).
     - **Newest Authors**: Routes to `/authors?sort=addedAt&desc=1`.
     - **Discover Shelf**: Includes dedicated re-roll button (`refresh`) allowing users to instantly generate fresh recommendations.
  2. **Dual Base64 / Plain-Text Filter Decoding**:
     - Updated `decode(text)` in [`libraryFilters.js`](file:///c:/Audiobookshelf%20Project/My%20Versions/audiobookshelf-core-2.37.1/server/utils/queries/libraryFilters.js), [`seriesFilters.js`](file:///c:/Audiobookshelf%20Project/My%20Versions/audiobookshelf-core-2.37.1/server/utils/queries/seriesFilters.js), and [`init.client.js`](file:///c:/Audiobookshelf%20Project/My%20Versions/audiobookshelf-core-2.37.1/client/plugins/init.client.js) to verify Base64 re-encoding integrity and gracefully fall back to plain text, eliminating corrupted query strings.
  3. **Subfilter Selection Checkmarks & Header Sync**:
     - Updated [`LibraryFilterSelect.vue`](file:///c:/Audiobookshelf%20Project/My%20Versions/audiobookshelf-core-2.37.1/client/components/controls/LibraryFilterSelect.vue) so subfilters (`In Progress`, `Continue Series`, `Finished`, `Has Upcoming Releases`) correctly display highlighted yellow text and checkmarks in the dropdown menu.
     - Added `isItemActive(item)` to keep parent categories highlighted when viewing top-level filter categories.

### Modified Files:
* `client/components/app/BookShelfCategorized.vue`
* `client/components/app/BookShelfRow.vue`
* `client/components/controls/LibraryFilterSelect.vue`
* `client/plugins/init.client.js`
* `server/utils/queries/libraryFilters.js`
* `server/utils/queries/seriesFilters.js`

---

## 7. Library Tooltips & Audible Scan Progress Bar

### Summary
* **Feature**:
  1. **Comprehensive Library Tooltips**:
     - Added explicit tooltips in Settings > Libraries explaining exactly what each scan option does and does not do:
       - **Scan**: Discovers new, moved, or deleted audio files and rescans embedded metadata. Does not query external providers or overwrite manual changes.
       - **Match Books**: Searches the configured metadata provider for unmatched books and fills empty details. Does not overwrite existing details.
       - **Audible Scan**: Queries Audible for series structure, upcoming releases, and missing books. Does not modify audio files or book metadata.
  2. **Audible Series Scan Progress Widget**:
     - Replaced the opaque `<ui-btn :loading="true">` with a custom toolbar progress pill in [`BookShelfToolbar.vue`](file:///c:/Audiobookshelf%20Project/My%20Versions/audiobookshelf-core-2.37.1/client/components/app/BookShelfToolbar.vue).
     - Displays fully visible, crisp progress text: **`100 of 3,000 series scanned (3%)`**.
     - Features an active progress bar fill track underneath that smoothly animates from 0% to 100%.
     - Displays the currently queried series name in an informative hover tooltip without causing button jitter.
     - Includes an integrated `✕` cancel button on the right to abort scans on demand.

### Modified Files:
* `client/components/app/BookShelfToolbar.vue`
* `client/components/tables/library/LibrariesTable.vue`
* `server/managers/SeriesProviderManager.js`
* `client/strings/en-us.json`

---

## 8. Build & Packaging Instructions

### Standalone Windows Executable:
```powershell
# 1. Compile Client Nuxt Assets
cd client
npm run generate
cd ..

# 2. Compile Server TypeScript
npm run build:server

# 3. Package Windows Binary (dist/win/audiobookshelf.exe)
npx pkg --config package.json -t node24-win-x64 -o ./dist/win/audiobookshelf -C GZip dist-server/index.js
```

### Local Deployment & Verification:
```powershell
Stop-Process -Name "RestartOnCrash" -Force -ErrorAction SilentlyContinue
Stop-Process -Name "audiobookshelf", "AudiobookshelfTray" -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2
Copy-Item -Path ".\dist\win\audiobookshelf.exe" -Destination "C:\Users\David\AppData\Local\Programs\Audiobookshelf\audiobookshelf.exe" -Force
Set-ItemProperty -Path "HKCU:\Software\Audiobookshelf" -Name "AppVersion" -Value "v2.39.0.1"
Set-ItemProperty -Path "HKCU:\Software\Audiobookshelf" -Name "ServerVersion" -Value "v2.39.0"
Start-Process -FilePath "C:\Users\David\AppData\Local\Programs\Audiobookshelf\AudiobookshelfTray.exe" -WorkingDirectory "C:\Users\David\AppData\Local\Programs\Audiobookshelf"
# Verify server health:
curl.exe http://127.0.0.1:13381/audiobookshelf/ping
Start-Process -FilePath "C:\Users\David\Desktop\Apps\RestartOnCrash.exe" -WorkingDirectory "C:\Users\David\Desktop\Apps"
```

### Git & Patch Synchronization:
```powershell
# Regenerate patch against upstream baseline (UTF-8 output)
git diff --output=custom_changes.patch v2.39.0 -- ":!custom_changes.patch"
```

---

## 9. Library Playlist Minification Optimization (`minified=1`)

### Problem Statement
- `GET /api/libraries/:id/playlists` previously expanded every single playlist item via `libraryItem.toOldJSONExpanded()`, cloning all audio files, tracklists, chapters, and directory library files for every book in every playlist.
- For libraries with multiple playlists containing dozens of audiobooks, this caused massive single-threaded CPU hangs (15–40s) in Node.js and generated 10–30+ MB payloads, causing severe loading hangs in mobile clients such as Campfire.

### Solution & Architecture
- Implemented `toOldJSONMinified()` on the `Playlist` model in `server/models/Playlist.js`, which utilizes `libraryItem.toOldJSONMinified()` for books (matching the existing minified pattern for podcast episodes).
- Updated `getUserPlaylistsForLibrary` in `server/controllers/LibraryController.js` to accept the `?minified=1` query parameter (which the official web client already passes in `LazyBookshelf.vue`).
- Preserved complete backward compatibility: clients omitting `minified=1` continue to receive the expanded payload, while `minified=1` slashes server query execution to ~50ms and reduces payload size by ~99.9%.

---

## 10. Playlist Card Book Count Badge

### Summary
Displays the total number of books in each playlist at a glance on the playlist card cover in the top-right corner on the playlists bookshelf page (`/library/{id}/bookshelf/playlists`).

### Key Details
- Added a badge at `top: 0.375em, right: 0.375em` on the playlist cover in `LazyPlaylistCard.vue`.
- Uses a faded dark background (`bg-black/75` with `box-shadow-md`) and crisp white font (`text-white font-medium`) ensuring sharp readability across all covers, including bright and pure white cover art.
- Moved the hover edit button to the top-left corner (`left: 0.5em`) so it never overlaps or obscures the item count badge.
- Dynamic scaling: font and padding scale proportionally with the user's `sizeMultiplier` setting.

---

## 11. Book Details Audio Specs Display (Format, Bitrate, Sample Rate & Audio Channels)

### Summary
Displays the file format (e.g. `M4B`, `MP3`), audio bitrate, sample rate, and audio channels directly on the book details page around the file size, and persists `sampleRate` on `AudioFile` records during scans.

### Key Details
- Located in `client/components/content/LibraryItemDetails.vue` in strict order: `Duration`, `Format`, `Size`, `Bitrate`, `Sample Rate`, `Audio Channels`.
- **Format**: Extracts the uppercase file format (`M4B`, `MP3`, `M4A`, etc., or eBook format fallback when no audio files exist), joining multiple distinct formats if tracks differ.
- **Bitrate**: Formats bitrates in standard `kbps` (e.g., `128 kbps`, `64 kbps`) with duration-weighted average (`~128 kbps`) and tooltip when tracks vary, plus `(media.size * 8) / media.duration` fallback.
- **Sample Rate**: Persists `sampleRate` (in Hz from `ffprobe`) in `server/objects/files/AudioFile.js` (`setDataFromProbe`, `toJSON`, `construct`, `updateFromScan`) and formats as `kHz` (e.g., `44.1 kHz`, `22.05 kHz`, `48 kHz`) with range + tooltip if multi-track files differ.
- **Audio Channels**: Formats `channels` / `channelLayout` cleanly (`Mono (1 ch)`, `Stereo (2 ch)`, or `<layout> (<n> ch)`) with mixed-track range + tooltip if tracks differ.
- **eBook / Podcast Awareness**: Automatically hides all three rows for eBooks or text-only media and podcasts where audio book tracks do not apply.

### Modified Files:
* `client/components/content/LibraryItemDetails.vue`
* `client/strings/en-us.json`
* `server/objects/files/AudioFile.js`
* `server/models/Book.js`
* `test/server/objects/AudioFile.test.js`

---

## 12. Clickable Search Category Headings & Full Results Expansion

### Summary
Removes the 12-item viewing dead-end on library search results (`/library/{id}/search?q=...`) by making all search shelf headings (`Books`, `Series`, `Podcasts`, `Episodes`, `Authors`, `Narrators`, `Tags`) clickable to open a full-page responsive grid showing **all** matching results for that category.

### Key Details
- **Backend Search API** (`server/controllers/LibraryController.js`, `libraryItemFilters.js`, `libraryItemsBookFilters.js`, `libraryItemsPodcastFilters.js`, `authorFilters.js`):
  - `GET /api/libraries/:id/search` now supports `limit=0` (uncapped results) and optional `category` filtering (`books`, `series`, `podcasts`, `episodes`, `authors`, `narrators`, `tags`) while preserving the `limit=12` default when omitted.
- **Clickable Shelf Headings**:
  - Updated `BookShelfCategorized.vue` and `BookShelfRow.vue` so search shelf headers render the interactive chevron indicator (`chevron_right`) and route to `/library/{id}/search?q={query}&category={category}` when clicked (in both Standard and Detail bookshelf views).
- **Expanded Category Grid View** (`client/pages/library/_library/search.vue`):
  - Displays a header bar with an **All Search Results** back button, category title, and exact total result count.
  - Renders all matching cards cleanly using native ABS card components (`LazyBookCard`, `LazySeriesCard`, `AuthorCard`, `NarratorCard`, `GroupCard`) and preserves browser back/forward navigation.

### Modified Files:
* `client/components/app/BookShelfCategorized.vue`
* `client/components/app/BookShelfRow.vue`
* `client/pages/library/_library/search.vue`
* `server/controllers/LibraryController.js`
* `server/utils/queries/libraryItemFilters.js`
* `server/utils/queries/libraryItemsBookFilters.js`
* `server/utils/queries/libraryItemsPodcastFilters.js`
* `server/utils/queries/authorFilters.js`
* `test/server/controllers/LibrarySearch.test.js`

---

## 13. Series Batch Actions & Field-Selective Matching (`Match (Select Fields)`)

### Summary
Adds bulk management actions directly to the Series page 3-dots menu (`Quick Match`, `Match (Select Fields)`, `Quick Embed Metadata`, `Re-Scan`, `Download`) and introduces a granular field-picker matching workflow (`Match (Select Fields)` / `Match Books (Select Fields)`) for multi-book selections, series pages, and library-wide matching.

### Key Details
- **Series Page 3-Dots Menu (`client/components/app/BookShelfToolbar.vue`)**:
  - Added admin actions (`Quick Match`, `Match (Select Fields)`, `Quick Embed Metadata`, `Re-Scan`) and permission-gated `Download` (up to the 40-book URL limit) operating on `seriesLibraryItemIds`.
  - Updated `BatchQuickMatchModel.vue` and `client/store/globals.js` (`openBatchQuickMatchForItems`) so Quick Match can target an entire series directly without entering selection mode.
- **Granular Field-Selective Match Modal (`client/components/modals/BatchSelectiveMatchModal.vue`)**:
  - Lets users pick exact fields (`Cover Art`, `Description`, `Author`, `Narrator`, `Title`, `Subtitle`, `Series`, `Publisher`, `Publish Year`, `Genres`, `Tags`, `Language`, `ASIN`, `ISBN`, `Explicit`, `Abridged`) plus provider and an **Overwrite existing values** toggle.
  - **Strict Unchecked Field Ignore**: Any unchecked field is strictly ignored (never filled or overwritten, even if blank).
  - **Library ASIN/ISBN Skip Awareness & Override**: In **Settings → Libraries → ⋮ → Match Books (Select Fields)** (`LibraryItem.vue`, `LibrariesTable.vue`), inspects `skipMatchingMediaWithAsin` and `skipMatchingMediaWithIsbn`, warns the user clearly if active, and offers a toggle to ignore that skip setting for that run.
  - Saves field selections and overwrite preference to `localStorage`.
- **Backend Selective Match & Library Override (`server/scanner/Scanner.js`, `LibraryItemController.js`, `LibraryController.js`, `ApiRouter.js`)**:
  - Added `shouldUpdateField` and `sanitizeSelectedFields` in `Scanner.js` so `quickMatchLibraryItem` and `quickMatchBookBuildUpdatePayload` respect `selectedFields` and `overrideExisting`.
  - Added `POST /api/libraries/:id/matchall` accepting `{ provider, selectedFields, overrideExisting, ignoreSkipAsinIsbn }`.

### Modified Files:
* `client/components/app/Appbar.vue`
* `client/components/app/BookShelfToolbar.vue`
* `client/components/modals/BatchQuickMatchModel.vue`
* `client/components/modals/BatchSelectiveMatchModal.vue`
* `client/components/tables/library/LibrariesTable.vue`
* `client/components/tables/library/LibraryItem.vue`
* `client/layouts/default.vue`
* `client/store/globals.js`
* `client/strings/en-us.json`
* `server/controllers/LibraryController.js`
* `server/controllers/LibraryItemController.js`
* `server/routers/ApiRouter.js`
* `server/scanner/Scanner.js`
* `test/server/scanner/SelectiveMatch.test.js`

---

## 14. DailyLog In-Memory RAM Cap & Tail-Streaming Startup Protection

### Summary
* **Problem**: `DailyLog.appendLog()` pushed every single log entry of the day onto an unbounded `this.logs` array in RAM, and `DailyLog.loadLogs()` read and parsed the entire same-day log file into memory at startup (`fileUtils.readTextFile`), even though `LogManager.getMostRecentCurrentDailyLogs()` only ever returns `.slice(-5000)`. When `DEBUG` logging combined with heavy library scans produced ~1.14–1.25 GB daily log files, retained V8 heap grew to the ~4.16 GB Node heap limit and crashed the server (`exit code 134`, `JavaScript heap out of memory`).
* **Fix**:
  1. Capped in-memory `DailyLog.logs` at `5000` entries in `server/objects/DailyLog.js` (`appendLog` trims periodically past `5500` back to the latest `5000`, while still persisting every line to disk).
  2. Replaced full-file read in `loadLogs()` with tail-window `fs.createReadStream` (`MAX_TAIL_READ_BYTES = 10 MB`) via `readline`, keeping at most `5000` parsed entries in memory and only rewriting bad lines when scanning from byte `0` (`!isTailRead`).
  3. Added automated unit tests in `test/server/objects/DailyLog.test.js` covering append trimming, large-file tail streaming, and malformed-line cleanup.

### Modified Files:
* `server/objects/DailyLog.js`
* `test/server/objects/DailyLog.test.js`

---

## 15. Modified Files Inventory

| File Path | Description |
| :--- | :--- |
| `CUSTOM_MODIFICATIONS.md` | Comprehensive documentation of all custom features and modifications |
| `GEMINI.md` | Antigravity paired-programming invariants and upgrade retention protocol |
| `custom_changes.patch` | Unified Git diff against upstream `v2.39.0` baseline |
| `client/components/app/Appbar.vue` | Multi-book selection menu trigger for `Match (Select Fields)` |
| `client/components/app/BookShelfCategorized.vue` | Interactive shelf header clicks, discover re-roll, search heading navigation, and encoded filter routing |
| `client/components/app/BookShelfRow.vue` | Interactive shelf header clicks, search heading navigation, placards, and discover refresh button |
| `client/components/app/BookShelfToolbar.vue` | Audible scan progress bar/menu and Series 3-dots actions (Quick Match, Selective Match, Quick Embed, Re-Scan, Download) |
| `client/components/app/ConfigSideNav.vue` | Sidebar navigation links to Bandwidth Stats and Security |
| `client/components/app/LazyBookshelf.vue` | Bottom slot on `series-books` page for external series tracking panel |
| `client/components/cards/LazySeriesCard.vue` | Series read badges (X/Y Read), missing books count, and upcoming release indicators |
| `client/components/cards/LazyPlaylistCard.vue` | Playlist cover item count badge in top-right corner with faded dark background |
| `client/components/content/LibraryItemDetails.vue` | File format, audio bitrate, sample rate, and audio channels display on book details page |
| `client/components/controls/LibraryFilterSelect.vue` | Subfilter selection checkmarks, parent category highlight, `Tags (1 or Fewer)` missing filter, and Base64 label resolution |
| `client/components/controls/SortSelect.vue` | Selected sort title tooltip and dynamic-width dropdown menu (`w-max max-w-xs`) |
| `client/components/modals/BatchQuickMatchModel.vue` | Supports explicit target item IDs for Series Quick Match |
| `client/components/modals/BatchSelectiveMatchModal.vue` | Field-picker selective match modal with localStorage presets and ASIN/ISBN skip override |
| `client/components/modals/libraries/EditModal.vue` | Scrollable tab body with pinned footer and default Audible series scraper settings |
| `client/components/modals/libraries/ScheduleScan.vue` | Audible series scan automated schedule configuration |
| `client/components/tables/library/LibrariesTable.vue` | Action tooltips for Scan, Match Books, Match Books (Select Fields), and Audible Scan |
| `client/components/tables/library/LibraryItem.vue` | Context menu triggers for Match Books (Select Fields) and Audible quick & full scan |
| `client/components/widgets/SeriesProviderEntries.vue` | Series upcoming releases and missing books cards with Audible links |
| `client/layouts/default.vue` | Mounts `BatchSelectiveMatchModal` globally |
| `client/pages/config.vue` | Route title mapper & full-width layout for bandwidth and security dashboards |
| `client/pages/config/bandwidth.vue` | Responsive Bandwidth Stats dashboard with 48h SVG waveform, 24h hourly breakdown, item breakdown, and date filters |
| `client/pages/config/security.vue` | Admin Security & Brute-Force Protection dashboard with live client IP diagnostics, active bans, Gotify alerts, and event log |
| `client/pages/config/index.vue` | Bandwidth tracking toggle and custom local LAN subnets/IPs input in Settings > General |
| `client/pages/config/users/_id/index.vue` | Data transferred stat on user profile card |
| `client/pages/library/_library/bookshelf/_id.vue` | Enables `watchQuery: true` so shelf query/filter transitions trigger `asyncData` refreshes |
| `client/pages/library/_library/search.vue` | Expandable full-category search results grid with `?category=` routing |
| `client/pages/library/_library/series/_id.vue` | Mounts external series tracking panel on series details page |
| `client/plugins/init.client.js` | Resilient Base64 decode fallback to plain text |
| `client/store/globals.js` | State and mutations for Series Quick Match target IDs and Selective Match modal config |
| `client/store/user.js` | Default library sort order for new users (Added Date, newest first) |
| `client/strings/en-us.json` | English string localizations for scan actions, selective match, series badges, and tooltips |
| `server/scanner/Scanner.js` | Quick match item update path, selective field matching, ASIN/ISBN skip override, and reconciliation hook |
| `test/server/scanner/SelectiveMatch.test.js` | Automated unit tests for selective field matching, strict ignore, and ASIN/ISBN skip override |
| `server/Auth.js` | Pre-limiter silent ban guard middleware on `/login` and `/auth/refresh` plus failed refresh token tracking |
| `server/Database.js` | Registered Bandwidth, SeriesProviderEntry, SecurityBan, and SecurityEvent models, schema sync, and idempotent column verification |
| `server/Server.js` | Global real-IP context middleware, `/api` silent ban guard, HTTP security headers, hardened session cookie, bandwidth middleware, and shutdown flush |
| `server/SocketAuthority.js` | Socket.IO `auth` silent ban check, same-origin/mobile CORS & `allowRequest` validation, 15s unauth socket timeout, and `canUpdate` check on cover search |
| `server/auth/LocalAuthStrategy.js` | Spoof-proof real IP logging, bcrypt cost 12 with transparent hash upgrade-on-login, dummy compare on missing/inactive users, and SecurityManager hooks |
| `server/auth/TokenManager.js` | Spoof-proof real client IP recording for created sessions and logout cleanup of `lastRefreshToken` grace tokens |
| `server/controllers/LibraryController.js` | Series provider scan/cancel/status/missing/upcoming endpoints, uncapped category search, and tag access filtering |
| `server/controllers/LibraryItemController.js` | Media updates and batch updates with real-time series provider reconciliation hook |
| `server/controllers/SecurityController.js` | Admin-only REST controller for security overview, settings, manual ban/unban, event clearing, and Gotify test alerts |
| `server/controllers/SeriesController.js` | Series detail response extended with provider tracking data |
| `server/controllers/StatsController.js` | REST controller methods for bandwidth stats with trafficType and date params |
| `server/managers/ApiCacheManager.js` | Bypasses response cache when `refreshDiscover` query parameter is set |
| `server/managers/BandwidthManager.js` | In-memory buffering, request categorization, 10m/hourly buckets, auto-pruning, public WAN IP detection, CIDR evaluation, and spoof-proof real IP resolution |
| `server/managers/CronManager.js` | Scheduled cron job for automated Audible series scraper sync |
| `server/managers/SecurityManager.js` | Sliding-window brute-force detection, persistent 60m silent bans, admin IP tracking, and Gotify push alerting |
| `server/managers/SeriesProviderManager.js` | Background scan execution, quick scan delta logic, iTunes fallback, real-time book reconciliation, rate limiting, and WebSocket events |
| `server/migrations/v2.37.1-create-series-provider-entries.js` | Sequelize database migration creating `seriesProviderEntries` table |
| `server/migrations/v2.37.3-add-author-narrator-to-series-provider-entries.js` | Sequelize migration adding author and narrator columns to `seriesProviderEntries` |
| `server/models/BandwidthHourlyStat.js` | Sequelize model and table definition for 24-hour hourly bandwidth stats |
| `server/models/BandwidthItemStat.js` | Sequelize model and table definition for per-item/book bandwidth stats |
| `server/models/BandwidthStat.js` | Sequelize model and table definition for user bandwidth stats |
| `server/models/BandwidthTimeStat.js` | Sequelize model and table definition for rolling 48-hour 10-minute bandwidth stats |
| `server/models/Book.js` | JSDoc `sampleRate` property on `AudioFileObject` |
| `server/models/Library.js` | Added `seriesScraperSchedule` and `seriesScraperLastScan` settings |
| `server/models/LibraryItem.js` | Added `upcoming-series` personalized home shelf (`getSeriesWithUpcomingReleases`) |
| `server/models/Playlist.js` | Added `toOldJSONMinified()` and optional minification parameter to `getOldPlaylistsForUserAndLibrary` |
| `server/models/SecurityBan.js` | Sequelize model and table definition for persistent IP bans |
| `server/models/SecurityEvent.js` | Sequelize model and table definition for security audit & brute-force events |
| `server/models/SeriesProviderEntry.js` | Model definition for upcoming and missing series entries with author and narrator fields |
| `server/models/User.js` | Added `isTagAccessible` helper for filtering inaccessible tag names |
| `server/objects/settings/ServerSettings.js` | `enableBandwidthTracking`, `bandwidthLocalSubnets`, and `security*` brute-force/Gotify settings (secret token stripped from browser JSON) |
| `server/objects/DailyLog.js` | 5,000-entry in-memory log cap and 10 MB tail-streaming startup loader |
| `server/objects/files/AudioFile.js` | Persist and sync `sampleRate` from `MediaProbeData` |
| `server/providers/Audible.js` | Audible series catalog scraper, strict author/series validation, contributor parsing, hierarchy parser, and release categorization |
| `server/providers/iTunes.js` | iTunes audiobook series scraper, anti-false-positive author & series matching, ownership filtering, and rate pacing |
| `server/routers/ApiRouter.js` | Route definitions for `/stats/bandwidth`, `/security/*`, and series-provider endpoints |
| `server/scanner/BookScanner.js` | Book scan paths with real-time series provider reconciliation hook |
| `server/scanner/Scanner.js` | Quick match item update path with real-time series provider reconciliation hook |
| `server/utils/clientIp.js` | Spoof-proof real client IP resolver for Cloudflare + Synology reverse proxy with Cloudflare CIDR verification |
| `server/utils/queries/authorFilters.js` | Uncapped author search support when `limit=0` |
| `server/utils/queries/libraryFilters.js` | Series upcoming home shelf feed, category/limit search forwarding, and dual Base64/plain-text decoder |
| `server/utils/queries/libraryItemsBookFilters.js` | Series discovery filtering, category/limit book search, `tags-one-or-fewer` missing filter, and removed single-item limit |
| `server/utils/queries/libraryItemsPodcastFilters.js` | Category/limit podcast search support |
| `server/utils/queries/seriesFilters.js` | Series completion filters (Has Missing, Complete, Has Upcoming) and sorting |
| `test/server/controllers/LibrarySearch.test.js` | Automated unit tests for LibraryController.search limit=0 and category filtering |
| `test/server/controllers/SeriesProviderEndpoints.test.js` | Automated unit tests for series provider endpoints and completion filters |
| `test/server/SocketAuthority.test.js` | Automated unit tests for Socket.IO origin validation and cover search permissions |
| `test/server/auth/LocalAuthStrategy.test.js` | Automated unit tests for bcrypt cost 12 hashing, transparent `$2a$08$` upgrade, and dummy compare timing protection |
| `test/server/auth/TokenManager.test.js` | Automated unit tests for JWT validation, session rotation, and logout cleanup of `lastRefreshToken` |
| `test/server/managers/BandwidthManager.test.js` | Automated unit test suite verifying bandwidth user breakdown date and trafficType filtering |
| `test/server/managers/SecurityManager.test.js` | Automated unit tests for sliding-window brute-force detection, silent bans, persistence, allowlist, and Gotify alerts |
| `test/server/managers/SeriesProviderManager.test.js` | Automated unit tests for SeriesProviderManager scan, iTunes fallback, and real-time reconciliation |
| `test/server/objects/AudioFile.test.js` | Automated unit tests verifying `AudioFile` `sampleRate` and channel metadata persistence |
| `test/server/objects/DailyLog.test.js` | Automated unit tests verifying `DailyLog` 5,000-line RAM cap and tail-streaming startup loader |
| `test/server/models/SeriesProviderEntry.test.js` | Automated unit tests for SeriesProviderEntry model, migrations, and schema |
| `test/server/providers/Audible.test.js` | Automated unit tests for Audible series catalog and contributor parsing |
| `test/server/providers/iTunes.test.js` | Automated unit tests for iTunes series scraper, anti-false-positive filtering, and position parsing |
| `test/server/queries/BookTagFilter.test.js` | Automated unit test verifying `missing.tags-one-or-fewer` returns 0/1-tag books and excludes 2+ tags |
| `test/server/utils/clientIp.test.js` | Automated unit tests for spoof-proof real client IP resolution, Cloudflare CIDR matching, and spoof detection |

---

## 16. New User Default Sort & Tag Access Filtering

### Summary
1. **First-Time Library Sort Default (Newest First)**:
   - Changed the default library sort for users who have not yet configured sorting from `Title (A–Z)` to `Added Date (Newest → Oldest)`.
   - Updated `orderBy: 'addedAt'` and `orderDesc: true` in `client/store/user.js` so the very first visit to a library bookshelf shows the most recently added books first.
   - Only affects users without persisted settings (settings are stored per-browser in `localStorage`); existing users with a saved sort are unaffected.

2. **Hide Inaccessible Tag Names in Library Filter**:
   - Added `isTagAccessible(tag)` to `server/models/User.js`, mirroring `checkCanAccessLibraryItemWithTags` for a single tag (handles both allowlist and denylist `selectedTagsNotAccessible` modes).
   - Filtered the `filterdata.tags` list returned by `GET /api/libraries/:id?include=filterdata` and `GET /api/libraries/:id/filterdata` in `server/controllers/LibraryController.js` so users no longer see tag names they cannot access in the library filter dropdown.
   - Uses a shallow copy of the globally cached filter data so the shared cache is never mutated.

### Modified Files:
* `client/store/user.js`
* `server/models/User.js`
* `server/controllers/LibraryController.js`

---

## 17. Brute-Force Rate Limiting, Spoof-Proof Real Client IP & Gotify Security Alerts (Phase 1)

### Summary
* **Problem**: Upstream Audiobookshelf's built-in `RateLimiterFactory` uses a single global bucket (`'local-login'`) with 40 attempts / 10 minutes (creating a global login DoS vector), emits noisy `HTTP 429` + `RateLimit-*` headers, does not track per-IP sliding windows or persist bans, and `server/libs/requestIp` trusts spoofable `X-Client-IP` and left-most `X-Forwarded-For` headers before `CF-Connecting-IP`.
* **Feature**:
  1. **Spoof-Proof Real Client IP Resolver (`server/utils/clientIp.js`)**:
     - Only trusts forwarded headers when the TCP socket peer matches `securityTrustedProxies` (default `127.0.0.1, ::1, 192.168.61.249` for Synology Reverse Proxy).
     - Verifies Synology's immediate peer IP (`X-Real-IP` / right-most `X-Forwarded-For`) against official Cloudflare IPv4/IPv6 CIDR ranges (bundled + 24-hour refresh) before trusting `CF-Connecting-IP`.
     - Ignores `X-Client-IP` and left-most `X-Forwarded-For`; detects forged `CF-Connecting-IP` headers from non-Cloudflare peers (`spoofAttempt: true`).
     - Integrated across `LocalAuthStrategy.js`, `TokenManager.js`, `BandwidthManager.js`, `SocketAuthority.js`, and `SecurityManager.js`.
  2. **Sliding-Window Brute-Force Protection & Silent IP Bans (`server/managers/SecurityManager.js`, `SecurityBan`, `SecurityEvent`)**:
     - Tracks failed login attempts per real client IP in a 15-minute sliding window; reaching 6 failures triggers a persistent 60-minute silent IP ban stored in `securityBans` (survives server restarts) and resets on successful login from an unbanned IP.
     - Pre-limiter guards on `POST /login` (randomized 40–120ms delay + indistinguishable `401 Unauthorized` with zero `RateLimit-*`/`Retry-After` headers), `POST /auth/refresh`, `/api/*`, and Socket.IO `auth`.
     - Default ban-exempt allowlist: `192.168.61.0/24, 127.0.0.1, ::1, 100.105.0.0/16` (still logs and can alert).
     - Automatic 30-day / 10,000-row retention pruning for `securityEvents`.
  3. **Gotify Push Alerting (`http://192.168.61.225:8888`)**:
     - Configurable Markdown Gotify alerts with cooldown deduplication for: IP bans, early warnings (default 3 failures or any failed attempt targeting `root`/admin), direct-origin bypass / spoofed `CF-Connecting-IP` headers, and admin logins from a brand-new IP (seeded from existing sessions on startup).
     - `securityGotifyToken` is stored in `ServerSettings` and stripped from `toJSONForBrowser()` and admin API responses (`hasGotifyToken`).
  4. **Admin Security Dashboard (`/config/security` & `server/controllers/SecurityController.js`)**:
     - Displays detected real-IP diagnostics, 24h KPIs, active bans table with live expiry countdown + manual ban/unban, brute-force & proxy configuration, Gotify alert configuration + "Send Test Alert" button, and filterable security event logs.

### Modified / New Files:
* `server/utils/clientIp.js`
* `server/models/SecurityBan.js`
* `server/models/SecurityEvent.js`
* `server/managers/SecurityManager.js`
* `server/controllers/SecurityController.js`
* `server/objects/settings/ServerSettings.js`
* `server/Database.js`
* `server/Server.js`
* `server/Auth.js`
* `server/auth/LocalAuthStrategy.js`
* `server/auth/TokenManager.js`
* `server/managers/BandwidthManager.js`
* `server/SocketAuthority.js`
* `server/routers/ApiRouter.js`
* `client/pages/config/security.vue`
* `client/components/app/ConfigSideNav.vue`
* `client/pages/config.vue`
* `test/server/utils/clientIp.test.js`
* `test/server/managers/SecurityManager.test.js`

---

## 18. Server, Cookie, Socket.IO & Authentication Hardening (Phase 2)

### Summary
1. **HTTP Security Headers & Session Cookie Hardening (`server/Server.js`)**:
   - Added `X-Content-Type-Options: nosniff`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`, `X-Permitted-Cross-Domain-Policies: none`, and `X-Frame-Options: SAMEORIGIN` (paired with `Content-Security-Policy: frame-ancestors 'self'` when `allowIframe` is disabled).
   - Hardened `express-session` cookies with `httpOnly: true` and `sameSite: 'lax'`.
2. **Bcrypt Cost 12, Silent Hash Upgrade & Timing-Safe Login (`server/auth/LocalAuthStrategy.js`)**:
   - Raised `BCRYPT_ROUNDS` from `8` to `12` for all newly hashed passwords.
   - Added transparent re-hashing on successful login whenever a stored `$2a$08$` hash is encountered, upgrading user hashes seamlessly without password resets.
   - Added a constant-time dummy `bcrypt.compare` against a valid cost-12 hash for missing, inactive, or passwordless non-root accounts to eliminate username enumeration via response timing.
3. **Socket.IO Hardening (`server/SocketAuthority.js`)**:
   - Replaced wildcard `cors: { origin: '*' }` with `isSocketOriginAllowed(req)` (`cors` + `allowRequest`), permitting native mobile apps without an `Origin` header, same-origin web hosts (`host` / `x-forwarded-host`), `capacitor://localhost`, `http/https://localhost`, and `ServerSettings.allowedOrigins`.
   - Added a 15-second timeout disconnecting unauthenticated sockets that fail to complete `auth`.
   - Restricted `handleCoverSearch` to users with `canUpdate` or `isAdminOrUp` privileges.
4. **Logout Token Cleanup & Refresh Brute-Force Protection (`server/auth/TokenManager.js`, `server/Auth.js`, `server/managers/SecurityManager.js`)**:
   - Updated `TokenManager.invalidateRefreshToken` to delete sessions matching either `refreshToken` or `lastRefreshToken` so rotated grace tokens cannot be replayed after logout.
   - Added `SecurityManager.recordFailedRefresh` (sharing `recordAuthFailure` sliding-window tracking with `recordFailedLogin`) to rate-limit/ban repeated malformed refresh token attempts on `POST /auth/refresh` while ignoring normal expired-session tokens.

### Modified / New Files:
* `server/Server.js`
* `server/auth/LocalAuthStrategy.js`
* `server/SocketAuthority.js`
* `server/auth/TokenManager.js`
* `server/Auth.js`
* `server/managers/SecurityManager.js`
* `test/server/auth/LocalAuthStrategy.test.js`
* `test/server/auth/TokenManager.test.js`
* `test/server/managers/SecurityManager.test.js`
* `test/server/SocketAuthority.test.js`
