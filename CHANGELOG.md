# Changelog

## Unreleased SiteScope report branding

- Applied the SiteScope radar logo, wordmark and filenames to PDF exports.

## Unreleased client and technical reporting

- Expanded SiteScope PDFs with coverage cards, all actionable and informational evidence, audit identifiers, measured durations and checked pagination.
- Made the full technical text a primary download alongside the PDF with rule, URL and sitemap evidence.
- Corrected heading breaks for the observed block layout, added observed canonical redirect-chain evidence and guarded historical comparisons after incomplete runs.

## Unreleased PDF download reliability

- Preserved PDF downloads when custom font files are unavailable and surfaced repair instructions when the PDF engine could not load.
- Added regression coverage for both failure modes.

## Unreleased PDF branding

- Made SiteScope Audit the first-page title and replaced repeated branding on continuation pages with simple page numbers.

## Unreleased technical audit refinement

- Added controlled good, defective and repaired crawl fixtures and explicit bounded rule evaluation records.
- Improved heading whitespace, canonical prioritisation, near-duplicate content and cross-page JSON-LD reference review.
- Added executive, actionable and full technical report profiles with separate audit coverage and counts.
- Added coverage-aware historical comparison for saved runs of the same starting URL.

## Unreleased SiteScope reporting

- Added branded PDFs to completed crawl controls, saved audit results and the Reports view.
- Added confirmation-based deletion in global and website audit history.
- Added bound-aware fragment link findings for targets absent from inspected raw HTML.

## Unreleased Performance and Security

- Grouped independent single-page Performance and Security options while keeping Content Analysis separate.
- Added bounded Chromium LCP, CLS, FCP, blocking time, resource accounting and render-blocking evidence with desktop and mobile viewports.
- Added passive HTTPS, TLS, security header, cookie flag and mixed-content checks.
- Persisted independent diagnostic coverage and added it to history, page evidence and detailed exports.

## Unreleased coverage and rendering follow-up

- Reconciled eligible sitemap URLs skipped by link traversal and recorded successful non-HTML assets without HTML findings.
- Separated actionable counts from other check states and added summary/detailed Markdown and TXT.
- Added contextual placement, structured-entity export and decoded TXT headings.
- Added policy-aware rendering diagnostics, successful request evidence, content diffs, capture settings, optional PNG and selected-URL batches.

## Unreleased technical audit expansion

- Moved the New audit action to the first Workspace sidebar item and styled it as a thin white pill.
- Added a bounded query-variant frontier, hreflang and canonical checks, and sitemap coverage review.
- Added a structured data inventory with JSON-LD syntax, selected entity checks and typed Microdata and RDFa evidence.
- Added independent technical and rendering selection for single-page audits and TXT, CSV and JSON export.

## 0.6.0 · 2026-12-13

### Link evidence

- Added incoming and outgoing link evidence, searchable HTML labels, placement, rel and observed response status.
- Added a sortable page inventory with sitemap and crawl discovery provenance.
- Added evidence-backed internal redirect recommendations and manual-review sitemap link gaps.

### Reliability

- Added durable crawl checkpoints, explicit resume, and partial results after interruption.
- Added a 30-minute active crawl deadline and stable audit-history pagination.
- Added verified SQLite backup and restore into a new directory, and a portable verification command.

### Workbench refinements

- Separate HTML and request budgets and expose queue, sitemap and exclusion coverage.
- Add website editing and deletion with optional audit-history retention.
- Add complete Markdown reporting and searchable link evidence.
- Replace the green theme with a neutral charcoal workbench layout.

## 0.5.0 · 2026-12-10

- Added optional sandboxed Chromium rendering for single-page audits with raw versus rendered metadata, headings, link and JSON-LD evidence.
- Captured console errors, page exceptions, failed requests and network-policy blocks.
- Added rendering findings for metadata changes, repeated declarations, client-dependent content and possible SPA routing or soft 404 behaviour.
- Preserved v0.4.1 crawl defaults and stored audit compatibility.

## 0.4.1 · 2026-12-10

- Resolve HTTPS upgrades and www aliases at the seed before fixing the crawl origin.
- Preserve heading word boundaries and exclude Cloudflare email-protection helper links.
- Add opt-in sitemap-only page checks and keep their discovery provenance.
- Report HTML, assets, redirects, failures and exclusions separately and explain incomplete crawls.
- Prioritise remediation and affected URLs in audit summaries and filter findings by classification.

## 0.4.0 · 2026-12-10

- Added XML sitemap and sitemap index inspection with bounded gzip decoding, inventory coverage and observed URL conflicts.
- Added technical indexability evidence, canonical relationship checks, directive conflicts and social metadata.
- Added duplicate and soft-404 review signals, slash variant checks and UI evidence panels.

## 0.3.0 · 2026-12-10

- Added bounded same-origin site crawls with robots compliance, configurable depth and URL limits, request spacing and concurrency.
- Added live crawl progress, pause/resume, cancellation and locally saved crawl results.
- Added internal and external link discovery, confirmed broken-link findings, per-URL inspection and aggregate issue filters.
- Added controlled crawl fixtures and expanded production browser coverage.

## 0.2.0 · 2026-12-10

- Added single-page audit execution and evidence views with searchable, severity-filtered findings.
- Implemented destination checks, DNS pinning, robots policy, redirect handling, and bounded response reads.
- Added Cheerio-based HTML checks and preserved baseline indexability signals for review.
- Added a SQLite audit migration, local history and live dashboard counts.
- Added controlled audit fixtures, migration tests and production browser coverage.

## 0.1.0 · 2026-12-10

- Established the local SiteScope workspace using React, Vite, TypeScript, Node.js and SQLite.
- Built a responsive dashboard, website registration and listing, audit-history empty state and local workspace settings.
- Added a same-origin loopback API, duplicate URL validation, test fixtures and a browser smoke suite.
- Documented Windows launch commands, architectural boundaries and the incremental auditing roadmap.
