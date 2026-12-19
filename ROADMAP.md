# Development roadmap

| Stage | Deliverable | Status |
| --- | --- | --- |
| 1 | Windows-compatible startup, project architecture, dashboard, design system, persistent workspace and website registration | Complete |
| 2 | Safe single-page fetch, Cheerio analysis, rules and evidence, SQLite audit records and results interface | Complete |
| 3 | Full-site crawl queue, discovery, robots, pause, cancel, progress and limits | Complete |
| 4 | Metadata and canonical relationships, sitemap audits, indexability, duplicate and undiscovered URL heuristics | Complete |
| 5 | Playwright rendering, raw/rendered differences, console and network diagnostics | Complete |
| 6 | Structured data inventory, bounded JSON-LD syntax and entity diagnostics | Complete (initial rules) |
| 7 | Internal linking, depth, anchor and link placement evidence | Complete (tabular) |
| 8 | Independent Chromium lab Performance and passive HTTP Security audits | Initial delivery complete |
| 9 | Expanded project management, audit history and website and historical comparisons | Planned |
| 10 | PDF reports, branding, prioritised remediation, CSV and JSON exports | Planned |
| 11 | End-to-end tests, optimisation, reliability and Windows verification | In progress |
| 12+ | Additional capabilities based on audit evidence and actual workflow needs | Planned |

Consider adding sitemap fixtures for uncommon encodings, report redaction for sensitive URL parameters, and a workspace backup and restore workflow. Pull Windows smoke testing forward if a native runner becomes available.


Stage 3 should build on the tested fetch and robots boundaries, with a bounded same-site frontier, deterministic URL identity, a resumable job model, progress reporting and explicit cancellation. Keep link discovery distinct from link verification and document how redirect targets affect scope.


Stage 4 will add sitemap and sitemap index discovery and validation, canonical relationship checks, and evidence-backed technical indexability classification. Persisting checkpoints for interrupted crawls remains a reliability improvement.


Stage 5 supports opt-in single-page rendering. Future rendering work can evaluate crawl sampling and cross-origin resource policies, while keeping the same network protections and explicit coverage.


## Revised near-term ordering

Reliability was pulled forward based on the roadmap audit. Crawl checkpoints, backups, history pagination and a portable verification command are implemented. A native Windows smoke run remains outstanding. The internal-link and discovery evidence pass is complete. Structured data and technical configuration are next. Follow with comparisons and data exports, lab performance, and consultant deliverables. Details and acceptance criteria are in SITESCOPE-ROADMAP-AUDIT.txt.


The link inventory and drill-down are the current visualisation. Defer a graph and owner-supplied URL imports until site-wide evidence and consultant workflows demonstrate a need. Keep explicit sitemap provenance and saved crawl scope in any future comparison.


## Expanded diagnostic brief

The first delivery adds query-variant coverage, technical and rendering selection, structured data inventory, and audit exports. Continue technical work with sitemap-only and selected-URL inputs, fragment resolution, sitemap and hreflang reconciliation, and clearer grouped result evidence. Performance and Security now share an opt-in group with independent selections. Keep Content Analysis separate. A policy-compatible Lighthouse workflow, accessibility diagnostics and cancellable browser jobs remain follow-ups. Finish with scope-aware audit comparison and consultant reporting.


## Reporting delivery

SiteScope PDFs and individual history deletion are available. The PDF is a client-facing summary with a fixed brand and representative evidence. Configurable branding, document accessibility and scope-aware audit comparisons remain follow-ups. Raw HTML fragment validation now covers same-page links and destinations inspected during a site crawl.


## Refinement and validation delivery

Controlled crawl and browser fixtures now exercise the audit engine and report profiles. Scope-aware historical comparison is available for matched audit starts and types. Remaining work includes richer module-specific historical evidence, broader phrase and language fixtures for soft 404 and primary-content checks, and Windows verification.


## Client report refinement

The SiteScope PDF and full technical text are now the primary downloads. Follow-up work includes native Windows validation, broader script and language support for PDF fonts, and coverage-aware historical performance comparisons.
