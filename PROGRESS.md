# Development progress

## Stage 1

- Created the React dashboard and responsive component styling, including navigation for each planned audit workflow.
- Implemented SQLite-backed registration, exact normalised URL duplicate handling, a saved projects table and persistent workspace naming.
- Added one-process, same-origin development and production startup with loopback binding and local assets.
- Added fixture tests for URL handling, name validation and storage, plus Chromium smoke tests for the built dashboard and API.

## Stage 1 limitations at delivery

The dashboard could register websites and manage the workspace name. Audit execution, page inspection, issue analysis, schema, comparisons and reports are marked as future stages. Stage 9 expands project lifecycle management. Cloud verification uses Linux. Windows Command Prompt instructions use portable npm scripts and still need a native Windows run.

## Stage 2 plan from the Stage 1 handoff

Implement bounded plain HTTP and HTTPS fetches with private-address denial, validated destination pinning and redirect checks. Establish robots policy before fetching pages. Add Cheerio rules for status, title, meta description, headings, canonicals and indexing directives. Save a single-page audit with page evidence and clear severity, confidence and test status. Verify rules and network behaviour with controlled fixtures.

## Verification recorded

- Vite production build and TypeScript check passed.
- Four automated URL, name and SQLite tests passed.
- Chromium passed the production dashboard smoke test at widths from 320 to 1440 pixels, including duplicate URL handling, saved settings after reload, a cross-origin API rejection and invalid-input handling.
- Chromium opened the development build and exercised the website dialog.


## Stage 2

- Added single-page audit runs with optional project association, raw HTML and HTTP evidence, saved run history, and searchable findings filtered by severity.
- Added DNS destination screening and connection pinning, robots.txt policy, redirect protection, network and body limits, and one active audit per process.
- Added baseline rules for status, title, meta description, headings, canonicals, general noindex, language, viewport and image alt attributes.
- Added a SQLite migration that preserves Stage 1 records and stores each result with its summary in one write. Dashboard metrics now use saved audits.

## Stage 2 verification

The production build, TypeScript check, fixture suites and Chromium workflow passed on Linux. Fixtures cover robots policy and redirects, destination validation, HTML rules, migration and retained history. Browser tests exercised both a rejected private address and a saved completed fixture across the real local API.

## Stage 2 limitations and handoff

Native Windows execution and live public-site retrieval were not verified in this Cloud run. Stage 2 audits one raw HTML page at a time, using direct connections and identity encoding. It does not execute JavaScript, verify links, crawl sitemaps or confirm search engine indexing. Robots policy fails closed when unavailable. The latest 100 audits are listed and all records remain stored locally.

Stage 3 will add a bounded same-site crawl queue, link discovery, URL deduplication, configurable pacing and limits, progress, pause and cancellation. Add persistent job recovery and crawl coverage indicators as the queue grows.


## Stage 3

- Added a site crawl form with URL and depth limits, concurrency, request spacing, and live progress.
- Implemented breadth-first scheduling, exact-origin scope, fragment deduplication, robots reuse, redirect request budgeting, pause/resume, cancellation and partial results.
- Added internal/external link evidence and broken internal link findings for observed 404 and 410 responses.
- Added crawl records to existing SQLite history. Crawl summaries open a URL selector and aggregate issue explorer. Existing single-page records remain compatible.
- Added eight deterministic crawl tests and expanded the Chromium workflow to verify the crawl form, persistence, scope protection and history.

The queue lives in memory while the Node process runs. Stopping the application interrupts unsaved jobs. Seed redirects to another origin require starting a new crawl at the target. External links are discovery evidence. Native Windows execution remains unverified.

Next, implement sitemap coverage and canonical/indexability relationships with controlled fixtures. Add checkpoint recovery for interrupted jobs in reliability work.

### Stage 3 verification

The TypeScript check, Vite production build, 20 automated tests and Chromium workflow passed on Linux. Browser coverage confirmed that a blocked crawl is recorded and discoverable in saved history. The deterministic crawl fixtures verified successful multi-page traversal, limits, spacing and controls. Live public-site retrieval was outside this verification run.

## Stage 4

Added technical indexability evidence, Googlebot directive conflict checks, Open Graph and Twitter metadata, observed canonical relationships, and duplicate, slash and soft-404 review signals. Site crawls can inspect bounded sitemap indexes and URL sets, with cross-checks for observed redirects, exclusions and missing resources. Results list sitemap locations without independently observed crawl evidence. Existing audit snapshots remain readable.

Current limitations include bounded UTF-8 XML and gzip sitemap coverage, HTML-based canonicals, and no automatic fetching of sitemap-only locations. Cross-host variants and confirmed orphan coverage need additional URL and inbound-link sources. The audit cannot confirm search engine indexing.

Stage 5 adds browser rendering and raw versus rendered comparisons. Establish a subrequest safety boundary and fixture coverage before enabling rendering.

Stage 4 verification passed on Linux with the production build, TypeScript check, 24 automated tests and the Chromium workflow. The tests covered malformed and gzip sitemaps, sitemap scope and robots policy, canonical loops, and saved sitemap and indexability views. Live public-site crawling and native Windows execution were outside this verification run.

## v0.4.1 stability refinement

- Added seed alias resolution, corrected heading whitespace, and excluded Cloudflare email helpers.
- Added per-type crawl coverage, opt-in sitemap-only URL auditing and explanations for limited or zero-HTML crawls.
- Prioritised actionable findings and affected URLs, with classification filters.
- Preserved the SQLite schema and compatibility with existing crawl snapshots.


Stage 5 awaits approval.

Verification passed on Linux with the TypeScript and production build, 29 automated tests, and the Chromium regression workflow. New fixtures cover seed redirects and robots policy, heading whitespace, Cloudflare exclusions, coverage and sitemap-only URL budgeting.


## Stage 5

- Added opt-in single-page Chromium rendering with raw and browser DOM comparisons for titles, descriptions, robots directives, canonicals, headings, links and JSON-LD block counts.
- Added console and script errors, failed requests and separate policy blocks, with review findings for client-dependent content, duplicate post-render declarations, route changes and potential soft 404s.
- Kept v0.4.1 crawl, sitemap, coverage and summary features and the existing SQLite schema. Raw audit results remain available if Chromium cannot launch or the snapshot is incomplete.
- Browser coverage is bounded. The renderer skips cross-origin resources, writes, WebSockets, service workers, redirects and additional full-page navigations. It does not attempt full-site rendering or simulate an authenticated session. Native Windows and live-site rendering were outside this verification run.

Next, add structured data inspection with per-block JSON-LD parsing, entity and reference diagnostics, and separate Schema.org and rich result checks.

Verification passed on Linux with the production build, TypeScript check, 29 automated regression tests, two sandboxed Chromium rendering tests and the production dashboard workflow. The rendering fixture detected raw-to-browser changes and confirmed that forbidden destinations did not reach the private loopback listener.

## Local workbench refinement and roadmap review

Refined page and request budgets, crawl coverage, sitemap provenance, excluded email helpers and heading extraction. Added website edit and delete with history options, complete Markdown export, scoped history and evidence-aware link browsing. Reworked the interface in neutral charcoal.

SITESCOPE-ROADMAP-AUDIT.txt contains an assessment and proposed sequencing for review. The active development roadmap is unchanged. The refinement is local and awaits approval before any publication or next stage.



## Reliability pass

Implemented resumable local crawl checkpoints, limited reports for interrupted jobs, and a cumulative 30-minute active crawl ceiling. Completed phase data is committed transactionally. Restart recovery requires an explicit operator action. Added history pagination, tested online SQLite backup and separate restore, and a portable verification command.

The first revised roadmap item has progressed. Native Windows verification remains outstanding. Keep one server per workspace. On a crash the last incomplete batch can replay, and time spent since the last checkpoint is not recorded. A network reconnect or policy change can alter the result of retried requests. The next proposed work is inbound and outbound link evidence with discovery provenance.

Linux verification passed for the production build, TypeScript, 37 automated tests, the Chromium dashboard with recovered partial results, and two Chromium render tests. Backup and restore were also exercised through the documented CLI with a temporary workspace. No live sites were requested for the recovery workflow.


## Internal-link evidence pass

- Added bounded raw HTML labels, rel evidence, placement and occurrence counts without changing the network policies.
- Added a sortable inspected URL inventory, incoming and outgoing tables, placement and label search, and navigation to observed response evidence.
- Added evidence for internal links pointing to redirects and manual review for inspected sitemap-only URLs with no observed incoming links.
- Old snapshots still derive edges from their saved URL lists and display absent labels as unavailable. Markdown reports include link coverage and per-page incoming source counts.

No generic graph, imported owner URL inventory or fragment-target validation is included. Technical indexability and link coverage remain distinct, and raw HTML cannot prove that a page is orphaned. Next, add structured data parsing and entity diagnostics, then the remaining technical-configuration rules.



## Technical audit expansion

Reviewed the expanded brief against the existing crawler, persistence, browser boundary and report model. Implemented the first prioritised delivery: the thin white sidebar New audit pill, query-variant coverage and security-preserving crawl limits, canonical and hreflang checks, structured data and evidence exports. Added Technical SEO and Rendering Analysis controls with individual and combined execution on a single URL. Rendering limits do not erase a completed technical audit.

The wider brief remains staged. Performance and accessibility engines, independent security and content suites, sitemap-only and selected-URL run modes, fragment validation, full structured-data requirements, module-level cancellation and run comparison are outstanding. See ROADMAP.md.

Linux verification passed with the production build, TypeScript, 45 automated tests, the Chromium dashboard, and two sandboxed rendering tests. Native Windows remains unverified.


## Coverage, reporting and rendering follow-up

Sitemap inspection now enables reconciliation by default for new audits. The crawl uses remaining capacity for sitemap-only destinations first, then listed URLs skipped by link discovery limits. Already attempted targets are not blindly retried. Reports preserve unverified destinations and distinguish the stop reason from coverage. Successful non-HTML assets are recorded without HTML findings.

Audit reports separate actionable findings from observations, passed, untested and not-applicable checks. Markdown and TXT have summary and detailed options. TXT retains decoded text, the detailed report includes structured entities and supported findings, and link evidence distinguishes contextual markup from navigation and footer markup.

The existing sandboxed renderer now separates policy blocks, upstream failures and successful requests. Browser messages captured alongside blocked resources may be unattributed and require reproduction. Rendering compares bounded main-content and entity evidence as well as existing metadata, link and heading fields, records capture settings, and can optionally save a viewport PNG. Up to five explicit URLs can render sequentially as individual audit records. Technical SEO remains browser-free unless rendering is chosen. Performance, accessibility, security and content modules remain planned.

The production build, TypeScript, 49 automated tests, the production dashboard workflow and three rendering workflows passed on Linux. Fixtures covered sitemap reconciliation beyond link depth, asset classification, actionable counts and plain-text entity handling. Browser verification covered selected-URL batching, raw-versus-rendered evidence, third-party blocking and PNG capture without loosening the sandbox. Native Windows execution remains unverified.


## Stage 8 initial delivery · Performance and Security

- Added independent Performance and Security selections in one group, with Content Analysis identified separately. Standard Technical SEO keeps its browser-free default.
- Added desktop and mobile Chromium lab metrics, resource body sizes, observed render blockers, cache and encoding evidence, and capture limits. Rendering can share the selected Chromium profile and session.
- Added passive HTTPS and redirect evidence, verified TLS metadata when available, security headers, cookie flags and static mixed-content findings. Security alone starts no browser and does not fetch declared resources.
- Added diagnostic coverage to saved results, history and exports using optional fields compatible with existing audit records.
- Verified the production build and TypeScript checks, 52 automated fixture tests, one end-to-end dashboard test, and four sandboxed Chromium tests on Linux with `SITESCOPE_TEST_CHROMIUM=/usr/bin/chromium npm run verify`.
- Remaining work includes native Windows verification and broader coverage for Lighthouse, compression and performance optimization. The current lab capture does not load cross-origin resources or measure field experience. Passive Security does not scan other ports, network services or external subresources.
- Proposed next stage is a separate, independently selectable Content Analysis workflow grounded in the existing saved page evidence.


## SiteScope reports and audit history

- Completed crawl controls, saved audit views and Reports now download local SiteScope PDFs. The PDF uses the website's published theme colour with a text wordmark, embedded fonts, a scope summary, saved coverage, and severity-grouped remediation with sample evidence.
- Global and website-specific audit history now offer individual deletion with confirmation. Deletion removes only the selected saved audit and leaves active checkpoints intact.
- Added raw HTML fragment checks for the same page and directly inspected crawl destinations. Missing anchors are manual-review signals, with no extra fetches and no missing-target claim on truncated or unavailable target inventories.
- The production build, 56 automated tests, the dashboard browser workflow and four rendering tests passed on Linux. Verified downloads before opening crawl results, report downloads from history, delete confirmation and persistence, multi-page PDF generation and file readability. Native Windows verification remains outstanding.
- The earlier development brief was available locally. The newly referenced Technical Audit Engine Refinement and Validation attachment was missing. Scope-aware comparisons, configurable report branding and the new attachment's requirements remain follow-ups.


## Technical audit refinement and validation

- Added a controlled multi-page site fixture with healthy, defective and repaired responses. Validated heading boundaries, metadata limits, contextual/navigation/footer classification, canonical chains and loops, conflicting canonicals, soft 404 signals, duplicate and similar primary content, and JSON-LD consistency and cross-page references. Existing sandboxed browser tests continue to verify raw versus rendered evidence.
- Saved baseline rule evaluation coverage and kept it distinct from finding records, unique rules, affected URLs and analysed pages. Reports now give separate HTTP, rendering and performance coverage. The full, actionable and executive profiles share the same saved evidence.
- Added historical comparison for matching start URLs and audit types, with rule and target identity, observed HTTP changes and explicit unverified states for coverage-sensitive changes.
- Verified TypeScript and the production build, 60 automated tests, one production dashboard browser test and four sandboxed Chromium tests on Linux. Generated and checked a three-page branded PDF and full technical TXT from the controlled fixture. The fixture sample is not an audit of a live site.
- Native Windows remains unverified. Similarity and soft 404 checks are limited heuristics. JSON-LD cross-page checks use bounded, inspected same-origin documents without following references. Historical comparison has no performance trend analysis and avoids inferring resolutions from missing diagnostic evidence.


## PDF branding refinement

- Applied the SiteScope Audit title and brand colour to the opening page. Continuation pages start with audit content and use a numbered footer.
- The production build and automated test suites passed. Verified the title and domain appear once in the revised three-page fixture PDF and reviewed the first two pages visually.


## PDF download reliability follow-up

- The PDF renderer falls back to built-in fonts when the custom font files are missing or cannot be opened. A missing PDF dependency now returns a specific reinstall message in the download UI. Other renderer errors remain available in the server terminal.
- The reported Windows error was unavailable during testing. The known missing-dependency failure was reproduced independently, and native Windows verification is pending.


## SiteScope client report and full technical text

- Put SiteScope branding on the first page, added summary metrics and audit identification, and retained all saved actionable and informational evidence with page numbering. Unverified sitemap destinations list the saved reason when available, including blocked access and HTTP responses that prevented verification.
- Made the full technical text a primary download in saved results and Reports. It includes detailed link and rule evidence. A new outcome ledger separates per-rule results from finding records and leaves earlier outcomes unknown where evidence is absent.
- The TypeScript and production build passed with 66 automated tests, one dashboard browser workflow and four sandboxed rendering tests on Linux. The clean fixture yielded a one-page PDF. The six-page client fixture retained all 17 actionable and informational findings, their URLs, evidence and recommendations. Verified both report downloads.
- Remaining limitations include native Windows verification, external CSS heading layouts outside the recognised block convention, historical audits with missing duration or per-rule outcomes, and untested search engine indexing or real-user field performance.

### Files modified in this reporting stage

- Audit engine and storage: `src/audit/analysis.ts`, `src/audit/crawl.ts`, `src/audit/indexability.ts`, `src/audit/run.ts`, `src/audit/sitemaps.ts`, `src/server/store.ts`.
- Reports, comparison and download interface: `src/shared/audit.ts`, `src/shared/comparison.ts`, `src/shared/report.ts`, `src/report/pdf.ts`, `src/server/api.ts`, `src/client/App.tsx`, `src/client/Audits.tsx`.
- Tests and fixtures: `test/dashboard.browser.ts`, `test/pdf.test.ts`, `test/validation.test.ts`, `test/fixtures/validation/report-site.ts`.
- Project notes: `AGENTS.md`, `CHANGELOG.md`, `PROGRESS.md`, `PROJECT.md`, `README.md`, `ROADMAP.md`.
