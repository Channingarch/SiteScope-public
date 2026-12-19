# SiteScope development instructions

Read PROJECT.md, ROADMAP.md, PROGRESS.md and CHANGELOG.md before implementing the next stage. A user message of “continue” advances one logical stage. Complete that stage, verify it, update all five continuity files, and stop for the user's response.

- Build a local Windows application for technical SEO. Use React, Vite, TypeScript, Node.js and SQLite. Introduce Cheerio, Playwright rendering and Lighthouse in the stages that first use them. Keep engine, reporting, storage and UI boundaries explicit.
- Keep startup compatible with Windows Command Prompt. Bind to loopback by default. Keep fonts, UI assets, settings and audit data local. Avoid Docker, paid APIs and recurring services.
- Validate input at API boundaries. Use prepared SQLite statements and versioned migrations. Preserve existing workspace data.
- Treat fetched URLs, response bodies, headers and rendered pages as untrusted. Before adding network access, verify destination IPs, pin validated DNS results to connections, and enforce checks on each redirect and any browser subrequests. Deny private, loopback, link-local, reserved and otherwise non-public destinations. Test via controlled fixtures without relaxing production defaults.
- Use fixture-driven tests for URL identity and audit rule evidence. Model confirmed findings, heuristics, recommendations and manual review explicitly. Distinguish technical indexability from search engine confirmation and lab data from measured field data.
- Use accessible navigation, forms, focus states and tables. Clearly label staged functionality and avoid synthetic audit records.
- At each stage run the relevant builds and tests. Record launch instructions, completed work, limitations and the proposed next stage.

Stage 1 baseline verification commands are npm run build, npm test and npm run test:browser. Run the latter after building. See README.md for browser setup.

Stage 2 adds the shared bounded HTTP transport in src/audit/transport.ts. Reuse it for Stage 3 and apply robots policy before every page request, including cross-origin redirects. Keep controlled fixture transports injectable only in code and tests. Preserve the distinction between completed HTML inspections and limited runs with explicit evidence. Do not store response HTML when extracted evidence is sufficient.

Stage 3 adds exact-origin, breadth-first crawl jobs in src/audit/crawl.ts. Keep request and queue limits distinct from successful page counts, classify broken links only from observed responses, and keep stored crawl evidence readable by the existing single-page history.

For sitemap analysis reuse the destination, robots and pacing safeguards. Keep sitemap inventory and independently observed page evidence distinct. Treat content similarity, soft 404 and potentially undiscovered URLs as manual-review signals.

For browser rendering, keep Chromium sandboxed and offline with an explicit deny proxy and Node-mediated fulfillment. Verify that cross-origin, private, non-GET and robots-disallowed requests cannot reach the transport. Keep browser checks opt-in. Persist bounded evidence and coverage rather than untrusted HTML or browser state.


Preserve recoverability when changing crawl orchestration. Persist crawl state and completed page rows atomically at stable boundaries. Revalidate network policy after recovery and report replay or partial coverage honestly. Keep workspace backup and restore non-overwriting. Use npm run verify for the portable full regression workflow.


Treat inbound-link counts as observed evidence. Keep exact destination edges separate from HTTP redirect hops, preserve discovery source and mark truncated metadata or older snapshots without labels. Fixture tests must cover source deduplication, exclusion policy and nonexistent inbound paths before adding link rules.


Keep separately selected diagnostic modules explicit. The standard technical audit must stay browser-free. Preserve independent coverage and outcomes when modules share a fetch. Treat structured-data syntax, vocabulary validation and rich-result requirements as distinct checks.


Keep Performance and Security grouped in the interface, independently selectable, and separate from Content Analysis. Reuse the existing Chromium network boundary for lab diagnostics and keep passive Security on the checked HTTP transport. Do not persist cookie secrets. Document capture policy, unavailable measurements and module-specific coverage in saved results.


Generate PDFs locally from persisted audit data. Keep report severity, finding classification and coverage consistent with the evidence. Require confirmation before removing an individual saved audit and preserve project records and in-progress crawl checkpoints.


Retain explicit evaluation coverage for bounded HTML rules. Do not infer a pass from an absent finding. Compare saved audits by rule and URL using compatible evidence and flag unmatched scope, ruleset changes and unavailable observations.


Keep the SiteScope PDF and full technical text as the primary reports from shared saved audit evidence. Include all saved actionable findings and observations in the PDF, preserve URL and rule-level evidence in the full text, and distinguish unknown or partial coverage from a confirmed outcome.
