# SiteScope

SiteScope is a local technical SEO workspace. SiteScope supports single-page audits, same-origin site crawls, local history and page-level evidence. Existing Stage 1 workspaces migrate automatically on startup.

## Launch on Windows

Install Node.js 24 LTS (24.12 or later). Open Command Prompt in the project folder and run:

```cmd
npm ci
npm run dev
```

Open http://127.0.0.1:3000. The command starts the frontend and backend together. Press Ctrl+C to stop. After dependency installation, the dashboard can run offline.

For a production build:

```cmd
npm run build
npm start
```

Use `set "SITESCOPE_PORT=3010"` before startup if port 3000 is occupied, then open http://127.0.0.1:3010. The service listens on the IPv4 loopback interface. Data lives in `.local/workspace.sqlite` by default. Override the containing directory with `SITESCOPE_DATA_DIR`. Stop the application before copying the workspace directory for backup.

## Run a site crawl

1. Open **New audit** and choose **Site crawl**.
2. Enter the canonical starting URL for a public site you intend to audit. The crawler follows initial redirects to the same hostname or its www alias and can upgrade HTTP to HTTPS. It then fixes the crawl scope to the resolved origin.
3. Set an HTML page limit of 1–100, depth of 0–10 (the seed is depth 0), 1–4 concurrent pages, and request spacing of 200–2,000 ms.
4. Start the crawl. **Pause** lets the active batch finish, **Resume** continues the queue, and **Cancel crawl** aborts active requests and saves collected results.
5. Open the result to inspect individual URLs, discovered internal/external links, and aggregate findings. External links are discovered without requesting them.

The active queue lasts while the server is running. Results are saved on completion or cancellation. Navigation and browser reload preserve access to the currently running crawl.

## Check sitemap coverage and technical indexability

Leave **Check XML sitemaps** selected for a site crawl. Open the saved result to review documents checked, invalid locations, and listed URLs matched to crawl evidence. The sitemap phase uses a separate document request limit and examines same-origin XML sitemap and sitemap index files. A listed URL without matching evidence remains unverified. Enable **Audit sitemap-only URLs** to spend any remaining crawl budget on URLs found only in the sitemap. These results are labelled separately and their links do not expand the crawl.

The **Audit summary** shows coverage and prioritises findings. HTML pages, assets, failed checks and excluded destinations have separate counts. Redirect counts reflect observed hops. The Issue explorer can filter confirmed issues, potential issues, recommendations, observations, passed checks and untested checks.

**Page inspection** shows the technical indexability signals observed in the response. Use **Findings** to review conflicting directives, canonical relationships, and sitemap URLs that redirected, returned 404 or 410, declared noindex or pointed their canonical elsewhere. Search engine indexing requires independent confirmation.

## Compare raw and browser-rendered HTML

After installing the project dependencies, install Chromium once from Command Prompt.

```cmd
npx playwright install chromium
```

Choose **New audit → Single page**, enter the URL and select **Compare with browser-rendered HTML**. Open **Browser rendering** in the saved audit to compare metadata, links, headings and JSON-LD counts. Console and request diagnostics show where the capture was limited.

Rendering uses allowed same-origin resources in a short capture window. Third-party scripts, service workers, WebSockets, redirected subresources and later interactions are outside this coverage. A page that depends on them can produce a limited or partial snapshot. The raw audit remains available independently.

## Manage websites and share findings

Use **Websites** to edit a project, start an audit with its URL prefilled, or browse its history. Deleting a website can keep its saved results as unassociated audits or permanently remove its associated history.

A crawl uses a separate HTTP request cap of four times its HTML page limit, up to 400. Assets and redirects use the request budget. The result distinguishes queued or interrupted work from URLs excluded at the depth and frontier limits.

Use **Copy findings** or **Download Markdown** on a saved audit. Both include all stored findings and coverage, irrespective of the filters on screen.

## Recover an interrupted crawl

Completed batches are checkpointed locally. After an application stop, open **New audit** to resume from the last checkpoint or save a limited result. Recovery is explicit. The crawler rechecks robots before resuming network requests and can replay the unfinished batch. Each job has a 30-minute active-time ceiling, excluding pauses. Run one SiteScope server per workspace.

Audit history loads the latest 100 results initially. Use **Load older audits** to extend the current list. Search and outcome filters apply to the loaded results.

## Back up and restore your workspace

In Command Prompt, run the following from the project folder. Choose a new backup filename and a new restore directory.

```cmd
npm run backup -- "sitescope-backup.sqlite"
npm run restore -- "sitescope-backup.sqlite" "workspace-restored"
set "SITESCOPE_DATA_DIR=workspace-restored"
npm run dev
```

The backup includes projects, settings, saved audits and checkpoints. SQLite creates a consistent copy while the workspace is open. Restore can be tested in the new directory before you switch your daily workspace to it. Keep the original workspace available until you have inspected the restored audits.

## Inspect incoming and outgoing links

Open an audit's **Summary & evidence**. Expand **Internal link inventory** to see inspected HTML pages, their discovery source and their incoming and outgoing counts. Select a URL and open its **Link evidence**. Use **Incoming links** or **Outgoing links**, then filter by URL, label or placement. The observed response column distinguishes known HTTP status, redirects, exclusions and unverified destinations.

Counts describe the saved crawl. Redirecting targets keep separate evidence and sitemap-only pages with no observed incoming links are review candidates. Older snapshots keep their known destinations and may lack link labels or placement details.

## Verify

1. Open **New audit** and enter a public page you intend to audit. You can optionally choose a saved website project.
2. Run the audit. Inspect the HTTP response and raw HTML evidence, then open **Findings** and try the severity or search filters.
3. Reload and open **Audit history** to verify the saved result. To check the protection flow, enter `http://127.0.0.1/` and verify that SiteScope records a limited result with a blocked destination, without fetching that address.

Run status describes the evidence captured. Combined runs show coverage for each selected browser or security diagnostic. Limited results record reasons such as robots restrictions, fetch errors or unsupported content. Requests are direct HTTP or HTTPS on standard ports, with a 20-second network budget. The auditor requests identity encoding and records a limitation if a server insists on compression. Robots.txt is checked before page requests, and its failure blocks further access except for HTTP 404 or 410. History displays the latest 100 records, with counts across all saved runs.

Install Chromium and run the portable verification suite from the project folder:

```cmd
npx playwright install chromium
npm run verify
```

The browser test creates and cleans up a temporary SQLite workspace. To use a compatible installed Chromium instead, set `SITESCOPE_TEST_CHROMIUM` to its executable path.

See [PROJECT.md](PROJECT.md) for architecture and [ROADMAP.md](ROADMAP.md) for development stages.


## Technical and rendering selection

Use **+ New audit** under **Workspace**. Technical SEO is selected by default. Select **Rendering Analysis** to compare raw and rendered evidence on one URL. To run rendering alone, also deselect Technical SEO. The browser installation instructions above apply.

The **Structured data** view shows the inventory and supported evidence per URL. Google rich-result eligibility is untested. In any audit, use the export format selector for TXT, CSV or JSON in addition to Markdown.


## Sitemap reconciliation and rendering evidence

New site crawls reconcile sitemap URLs by default when XML inspection is enabled. Use the reconciliation checkbox to inspect XML without fetching additional sitemap entries. When the crawl has capacity, it checks eligible sitemap-only URLs first and then listed URLs skipped by link depth. The crawl still respects robots, origin, query and request budgets.

For selected-page rendering, enable **Rendering Analysis** and enter up to four additional URLs, one per line. Each URL is saved as a separate audit. **Capture screenshot** adds a downloadable PNG of the bounded viewport when capture succeeds. Browser diagnostics distinguish upstream HTTP errors, policy blocks and unattributed console messages. Markdown and TXT can use a summary or detailed profile.


## Performance and Security

Under **New audit**, select **Performance**, **Security**, or both in the **Performance & Security** group. Deselect **Technical SEO** to run only the selected diagnostics. Choose **Desktop** or **Mobile** for Performance. When Rendering Analysis is also selected, it shares that viewport and browser session. For browser-based diagnostics install Chromium with `npx playwright install chromium`.

The saved **Summary & evidence** shows Chromium lab measurements (LCP, CLS, FCP and blocking time within the capture window), resource counts and body sizes, observed render blockers, and passive security evidence. Security checks HTTP versus HTTPS, available certificate evidence, selected response headers, cookie flags and HTTP subresource declarations. Detailed Markdown and TXT include diagnostic evidence. JSON contains the saved diagnostic objects.

Performance uses a single bounded snapshot with same-origin GET, identity encoding, no throttling and no field data. Resource body bytes exclude protocol overhead. The mobile mode emulates the viewport and touch input. Missing timeline entries are marked unavailable. Security checks one received response and selected static HTML attributes. It does not assess ports, cipher suites, scripts or CSS for vulnerabilities. Content Analysis remains a separate planned module.


## Download reports and manage saved audits

When a crawl is saved, **Download report** appears next to **View crawl results** on the **New audit** screen. You can also use **Reports** to download SiteScope PDFs for earlier audits, or choose **Download PDF report** in a saved result. PDF generation runs locally. Each report describes the checks and their coverage, then groups fixes by severity and shows representative affected URLs and evidence. Use detailed Markdown, TXT or JSON for complete evidence. If PDF dependencies are missing after a Git update, stop SiteScope, run `npm ci` from the project folder, and restart it. Saved audits stay in the local database.

In global or website-specific **Audit history**, select the trash icon for a saved audit and confirm deletion. This removes that audit and its evidence from SQLite without removing its website registration, other audits or previously downloaded files.

Technical SEO now flags same-page and observed cross-page fragment links whose targets are absent from bounded raw HTML evidence. These are manual-review findings because JavaScript can add IDs after loading.


## Compare saved audits and choose a report format

Open **Compare audits**, choose the current run, and select an earlier run of the same starting URL and audit type. Expand HTTP status changes or review new, recurring, no-longer-observed and unverified findings. A run can be complete within its configured scope while other URLs remain outside the observed inventory. Changes to module selection, crawl coverage or ruleset can limit comparison.

In a saved result, choose **Executive summary**, **Actionable findings** or **Full technical report** for Markdown or TXT. JSON and CSV remain available. Use **Download PDF report** for the branded client report with all saved findings and observations, or **Download full technical text** for the saved URL and rule-level detail. Both are also available under **Reports**. Earliest audits may lack evaluation outcomes or recorded duration.

The controlled site in `test/fixtures/validation/site.ts` runs through the same crawl engine using the test transport. Run `npm run verify` to reproduce the rule and browser checks.

## Local operation

SiteScope runs locally with a Node.js backend and SQLite. The repository contains source code and synthetic test fixtures. Saved audits and exported reports are created locally.
