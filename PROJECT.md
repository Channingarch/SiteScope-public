# SiteScope

SiteScope is a technical SEO audit workbench for website owners and consultants. The primary target is one Windows computer running Node.js. Website projects and audit records live in SQLite. The scope excludes keyword and backlink tools, content generation, search volume, payments, authentication and public deployment.

## Requirements

- Support single-page and site-wide audits with URL normalisation, status and redirect tracking, link discovery, bounded concurrency and response sizes, progress, pause and cancel, and robots.txt compliance by default.
- Analyse metadata, headings, canonicals, indexing directives, sitemap coverage, URL consistency, indexability, internal links and orphan risk. Technical indexability describes eligibility, while confirmed indexing requires supporting data from an independent source.
- Compare raw and rendered HTML using Playwright. Capture rendering errors and identify metadata, links, structured data and content added or changed by JavaScript.
- Inspect JSON-LD vocabulary, entities, breadcrumbs, references and cross-page consistency. Track Google rich result eligibility separately from general Schema.org validation.
- Integrate Lighthouse for lab metrics and resource diagnostics. Represent real-user measurements only when a separately identified field data source is available.
- Inspect HTTPS, headers, caching, compression, mixed content, hreflang, favicon and custom 404 behaviour.
- Record Critical, High, Medium, Low, Informational, Passed and Not tested outcomes with explanations, affected URLs, evidence, potential impact, severity, confidence, remediation and references where available. Distinguish confirmed faults, recommendations, heuristics and manual review. Avoid arbitrary scores and ranking predictions.
- Support project history, audit diffs, filters, CSV and JSON exports and branded PDF reports with executive summaries, prioritised remediation and page details.

## Stage 1 architecture

- `src/client/` serves a React workbench with an accessible navigation shell, local Inter font, shared CSS design tokens and a same-origin API client. Hash navigation works on the built static server.
- `src/server/index.ts` owns startup. The Node HTTP server serves the frontend and API on one socket. Development uses Vite middleware. Production serves the Vite build. Both bind to 127.0.0.1 and restrict Host and Origin.
- `src/server/api.ts` validates bounded JSON requests for listing workspace data, adding projects and renaming a workspace.
- `src/server/store.ts` owns SQLite statements and schema migrations. Stage 1 saves website registrations and the workspace name.
- `src/shared/` contains the workspace contract, URL normalisation and input validation. URL normalisation is separate from destination safety.
- Reporting will consume persisted audit snapshots independently of React and fetching.

SQLite uses Node's bundled node:sqlite, which avoids a separate database install and native npm builds on Windows. Use Node.js 24 LTS (24.12 or later). The database defaults to .local/workspace.sqlite with SQLite-managed WAL files. Store paths and port are configurable through environment variables. The project registrar stores addresses without connecting to them.


## Stage 2 architecture

- `src/audit/transport.ts` validates standard-port destinations, screens all DNS answers for public addresses and local interfaces, and pins a vetted address to each connection while preserving the hostname for HTTP and TLS. Each request uses its own connection with TLS verification.
- `src/audit/run.ts` checks robots.txt independently for each page origin, limits redirects, distinguishes complete and limited runs, and enforces a shared 20-second request budget. HTML is limited to 2 MiB and robots.txt to 500 KiB. HTTP 404 and 410 robots responses are treated as absent. Other unsuccessful or ambiguous robots responses block further access.
- `src/audit/analysis.ts` uses Cheerio for raw HTML evidence and baseline technical rules. Severity and finding type are separate fields. Stage 2 records general noindex signals and preserves scoped header evidence for review.
- SQLite schema version 2 adds saved audits and summary records. The migration runs transactionally and preserves existing projects and settings. The workspace API supports running, listing and retrieving audits. One job runs at a time per application process.
- `src/client/Audits.tsx` provides an audit form, history, page evidence and evidence-based findings with search and severity filters. The dashboard shows saved run totals. Audit results store evidence and summary data without retaining source HTML.


## Stage 3 architecture

- `src/audit/crawl.ts` owns the breadth-first frontier, limits, request pacing, active page batches, cancellation and result aggregation. The existing single-page audit handles page checks with a shared robots cache, request budget and redirect scope during crawls.
- A single active audit or crawl is allowed per process. `/api/crawls` starts a job, `/api/crawls/current` exposes progress, and job-specific endpoints control pause, resume and cancel. The crawl survives browser navigation while its local server is running.
- Crawl records use the existing SQLite audit schema and add a type marker and nested page snapshots. Completed and cancelled evidence is saved atomically. The active frontier lives in memory. Browser reload recovers controls while the server runs. Server restart loses active jobs.
- The scope is the exact origin of the starting URL. Cross-origin page redirects are reported without following them. Link extraction uses the document base, removes fragments, normalises URLs through WHATWG URL and preserves query order and path spelling. Up to 150 unique URLs per scope group are retained per page. External links are reported as discovered only.
- The URL cap applies to frontier admission and unique page requests, including redirects. Robots requests have a separate bounded allowance. Pause drains the active batch. Cancel aborts in-flight requests and saves completed evidence. A 429 or 503 stops additional batches.

## Stage 4 architecture

- The page audit stores an evidence-based technical indexability status derived from response status, applicable general and Googlebot robots directives and HTML canonicals. Social metadata is recorded separately.
- Crawl-level analysis detects observed canonical chains, loops and redirects, exact normalised text and metadata matches, and slash variants among inspected URLs. Soft 404 indicators and duplicate signals require manual review.
- The optional sitemap phase checks robots declarations and the conventional sitemap path through the same origin, robots and pacing boundary. It validates well-formed UTF-8 XML and bounded gzip payloads, follows sitemap indexes, and compares listed locations against independently observed page evidence. It budgets 12 documents and HTTP attempts, 2 MiB per response and decompressed XML, and 1,000 distinct retained URLs.
- Sitemap-only URLs remain unverified and can be investigated as potentially undiscovered. This stage does not infer confirmed orphan pages from a bounded crawl. HTTP Link-header canonicals and wider host/scheme comparison remain future work.

## v0.4.1 stability refinement

Seed redirects may switch between a hostname and its www alias or upgrade HTTP to HTTPS. The resolved origin then governs internal navigation. Each hop still checks destinations and applicable robots policy, consumes the same request budget, and uses the existing pinned transport. Unrelated hosts and HTTPS downgrades remain out of scope.

HTML heading extraction preserves authored inline whitespace and converts explicit line breaks into spaces. Cloudflare email helpers are excluded before queueing. Saved crawl snapshots add optional coverage and incomplete reasons, and older records derive coverage from their existing evidence.

When enabled, sitemap-only audits use the remaining shared URL budget. URL discovery provenance distinguishes seed, internal link and sitemap-only entries. Sitemap-only links cannot expand the page frontier. The summary ranks findings by classification and severity, with remediation and affected URLs ahead of HTTP and HTML detail.


## Stage 5 browser rendering

- Single-page audits can opt into a bounded Chromium comparison using the exact HTML response used for the raw audit. Crawl jobs continue using the v0.4.1 raw HTML engine and saved records remain readable.
- Chromium runs sandboxed with an offline, disposable browser context. Requests are intercepted, with eligible same-origin GETs paced and fulfilled through the existing robots-checked, DNS-pinned Node transport. A local reject-only proxy, DNS restrictions and WebSocket interception provide additional isolation. Subresource redirects, service workers, navigations, writes and third-party requests are outside this renderer's coverage. Cookie and authorization headers are excluded from forwarded requests.
- A render samples shortly after page load, with a ten-second browser capture deadline, thirty subresource attempts, a 1 MiB per-resource ceiling, 5 MiB aggregate subresource transfer budget and a 512 Ki-character DOM evidence ceiling. It keeps metadata, headings, discovered links, body text length, repeated JSON-LD counts, bounded console errors and request diagnostics. Raw page evidence is retained if Chromium or the snapshot is unavailable.
- Findings distinguish observed metadata changes from possible client-dependent content, duplicated declarations, route changes and soft 404s. Browser rendering supplies technical evidence and does not establish search engine indexing. Structured data vocabulary and entity validation start in Stage 6.

## Local workbench refinement

HTML analysis and HTTP attempts now have separate budgets. The frontier uses a bounded multiple of the page allowance and tracks omitted URLs. Existing version-2 SQLite snapshots remain readable. Project edits preserve history; deleting a project atomically detaches or deletes associated snapshots. Complete Markdown is produced from persisted audit data and can be copied or downloaded without external services. The charcoal interface includes scoped project history and searchable discovered links.


## Reliability and workspace recovery

SQLite schema version 3 introduces a single checkpoint slot and append-only completed page evidence for the active crawl. The checkpoint records the scoped frontier, observed requests, saved sitemap inventory, provenance and cumulative active time. The saved report replaces its checkpoint in one transaction. A restart offers explicit resume or a saved partial audit. An unfinished batch can be replayed, with fresh robots validation. The active-time budget is 30 minutes excluding pauses; time since the last successful checkpoint may be lost in an abrupt shutdown. Operate one SiteScope server per workspace.

Audit history uses a stable timestamp/ID cursor and continues to show project-scoped totals. Backup uses SQLite's online API with an integrity check and a non-overwriting destination. Restore copies into a new workspace directory.


## Link and discovery evidence

Raw link extraction retains up to 150 distinct HTTP destinations per scope and inspects at most 4,000 link elements per page for this evidence. For each retained destination it records occurrence counts, up to four HTML label samples, observed landmark categories and up to eight rel tokens. The stored URL lists remain the crawl frontier input. HTML labels are approximations based on raw markup.

A shared graph indexes distinct source pages by final response URL and exact target URL. Response observations preserve redirects separately. The interface provides a sortable HTML inventory, incoming and outgoing tables with link placement and label filters, and drill-down to saved response evidence. Old snapshots can supply edges from their URL lists while unavailable labels are shown as unrecorded. The sitemap inventory preserves discovered locations when available. Findings cover observed internal redirects and manual review of sitemap-only pages with no observed incoming links.


## Technical audit expansion

The crawl admits at most 20 query-bearing variants per origin and path from links and optional sitemap inputs. Query strings are preserved, and additional distinct variants are reported as exclusions. Redirects retain their existing bounded fetch path. Checkpoint recovery reconstructs variant counts from admitted URLs.

Technical SEO remains HTTP-only by default. The module selector supports technical-only, rendering-only, or combined single-page audits. Browser coverage is reported separately; a limited rendering result preserves technical findings. Other diagnostic modules remain planned.

Technical audits store bounded raw structured-data evidence. The scanner inventories typed Microdata and RDFa declarations, parses JSON-LD and records selected entities and references. It does not expand JSON-LD contexts, validate the whole Schema.org vocabulary, or assess eligibility for Google rich results. Findings cover observed syntax and limited relationship checks. CSV exports escape spreadsheet formulas; TXT and Markdown use the complete findings report, and JSON preserves the saved result.

## Coverage and bounded render evidence

New crawls reconcile eligible unreached sitemap locations when XML inspection is enabled unless the operator opts out. Crawl stop reason and coverage are distinct. Successful assets retain their HTTP evidence without HTML-specific findings. Detailed reports use optional saved fields so legacy audit records remain usable.

Browser rendering records successful requests, policy blocks, upstream HTTP evidence and unattributed messages separately. Rendered main-content and entity evidence uses bounded raw/rendered samples. Capture settings and optional viewport PNG data are stored locally. Selected-URL batches invoke the same sandbox sequentially and save each snapshot independently.


## Stage 8 Performance and Security architecture

- The API validates optional Performance profile and Security selection independently from Technical SEO and Rendering. They support single-page audits, with existing explicit Rendering batches able to share selected diagnostics. The standard crawl and default single-page workflow do not launch a browser.
- Performance uses an isolated Chromium execution world for browser timeline evidence inside the existing sandbox. The result records viewport, duration, observed window, network restrictions and request coverage separately from rendering comparison. Received bytes and document request time come from the checked transport. Lab evidence is bounded to the observed window. Lighthouse and real-user field measurements remain outstanding.
- Security observes the final HTTP response and extracts selected HTML subresource declarations without making additional requests. TLS certificate metadata comes from the verified connection. Save bounded cookie attributes and mixed-content references, omitting cookie values and URL queries from that evidence. Protocol verification, DNS pinning, robots and redirect checks continue to apply.
- Diagnostic evidence is optional in the existing audit JSON. History retains selected module labels and omits diagnostic detail. Markdown, TXT, and JSON export preserve the module coverage. Content Analysis has a separate planned execution path.


## Reporting and fragment validation

- The local API renders SiteScope PDF reports with PDFKit from immutable saved audit evidence. The crawl status exposes report readiness after SQLite persistence. The report groups repeated actionable findings by severity and rule, with context, remediation and representative URL evidence.
- Individual audit deletion uses the saved audit ID in a prepared statement. Projects and current crawl checkpoints remain separate. History reloads after a confirmed deletion.
- Raw HTML analysis retains a bounded inventory of element IDs, legacy anchors and same-origin fragment links. Cross-page checks reuse observed HTML and make no additional requests. Missing targets are manual-review findings. Incomplete target inventories and unverified destinations do not establish a failure.


## Controlled validation, report profiles and historical comparison

- The HTML inspector records bounded per-rule execution states separately from findings. Reports distinguish confirmed issues, recommendations, manual review, recorded passes, partial coverage and inapplicable checks. Older snapshots retain their recorded evidence without a migration.
- Canonical relationship recommendations use observed URLs. Primary content comparison captures exact hashes and bounded hashed five-word shingles after removing common structural boilerplate. Matching content, HTTP 200 error labels and cross-page JSON-LD reference gaps remain review signals.
- Reports offer executive, actionable and full technical Markdown or TXT. All profiles identify module coverage and saved evaluation counts. JSON preserves the stored evidence, CSV exports finding records, and the SiteScope PDF groups priority fixes.
- Audit comparison works on saved runs of the same starting URL and audit type. It reports rule and URL changes, changed response status and differences in observed URL sets. Coverage and technical ruleset differences qualify what can be inferred from absent records.


## Client and internal audit reports

- The client PDF preserves the first-page SiteScope branding and includes all saved actionable findings and observations. Rule groups consolidate identical evidence while retaining affected URLs, explanations, severity and recommended actions. Page numbers are added after pagination.
- The full technical text presents rule and URL evaluation outcomes, link placement and labels, sitemap exceptions and module coverage from the same saved data. New audits retain measured active duration and explicit, evaluated passes. Earlier snapshots may lack duration or an evaluation outcome.
- Historical comparisons qualify findings absent from a later incomplete audit as unverified. Raw HTML heading extraction respects structural breaks and the observed block display convention. SiteScope does not infer general external CSS layout from class names.
