# Private Observatory

The website Worker handles `/observatory` and all its child routes before the
public website router. Dashboard assets are embedded in the Worker, outside the
public asset directory. History is read from `OBSERVATORY_DB`; builds and source
synchronization never import or replace database contents.

## Connection and security

- `cloudflare.json` contains the account and existing D1 database identifiers.
  Vite emits the `OBSERVATORY_DB` binding in `dist/server/wrangler.json`.
- `access.json` contains the existing Access team's domain, application audience,
  and the sole allowed email, `imponixgamestudio@gmail.com`. These identifiers are
  public configuration, not API credentials.
- Every private page, script, API and export verifies the Access JWT signature
  against the team's HTTPS JWKS, plus issuer, audience, validity times and email.
  An email header alone cannot grant entry. Missing/invalid tokens fail closed.
- The existing Access application must cover `imponix.com/observatory` and its
  descendants. The Worker adds its own verification for alternate entry points.
- Responses prohibit caching and indexing. Writes require a matching Origin.
- `OBSERVATORY_LOCAL_DEV=1` is accepted only on loopback hosts. The preview helper
  sets it in memory; it is deliberately absent from deployment configuration.

This follows [Cloudflare's JWT validation guidance](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/).

## Gameplay dashboards

The hub opens the released Steam apps for Game Store Chronicle (`3463400`),
Photoncytosis (`5372120`), NOEMA (`5253880`), Muchi (`5473030`) and Veil of
Shadows (`2613120`). NOEMA's gameplay measurements come from Steam. Its Xbox
sales are available in the Sales dashboard.

Select **Download Steam data** to save a snapshot. The newer dashboards show an
empty history until the first download. Steam totals compare across snapshots
from the same app. The retired NOEMA and Photoncytosis demo histories remain
in D1 under the original stream names for archival verification.

## Local verification without publication

Build and run the security/storage tests:

```powershell
node node_modules/vinext/dist/cli.js build
node --test tests/observatory.test.mjs tests/observatory-refresh-runtime.test.mjs
```

Run the built website in Cloudflare's local workerd runtime and D1 emulator,
using the exact backup set already verified after the production D1 import:

```powershell
npm run observatory:preview -- --backup .observatory-data/backups/2026-10-23T14-23-12.299Z-6275b5c2 --check
```

Omit `--check` to keep the preview at `http://127.0.0.1:4191/observatory/` open
until Ctrl+C. Port 4190 is a restricted browser/Fetch port and must not be used.
The helper uses Miniflare supplied with Wrangler and enumerates the production
build's modules explicitly, including its dynamic imports.

The helper requires a validated manifest and matching `d1-verification.json`.
It verifies hashes, imports only into disposable local D1, and compares Game
Store Chronicle's API/JSON/CSV exports with source data. It verifies the retired
demo archives byte for byte and confirms the retired app IDs are outside the
active dashboard API. The newer full-game dashboards start with empty histories
when using this backup.

Signed authentication tests use ephemeral local keys with the real application
configuration. They check accepted owner tokens, rejected outsiders, wrong
audiences, expired tokens and unauthenticated requests. This does not constitute
a real Cloudflare email/PIN sign-in, which must be checked after publication.
External downloads are blocked in this preview; it does not contact Steam or
modify the production database. Local D1 is discarded when the preview stops.
Results go to ignored `.observatory-data/local-test-report.json`.

The refresh regression test runs the built Worker with mocked Steam responses
and local D1. It checks multi-request downloads for all editions, saves a new
snapshot while retaining previous snapshots and exact backups, and rejects
upstream redirects without following them. The cloud transport translates the
Node downloaders' `redirect: 'error'` to Workers-compatible `manual` mode.

[Cloudflare documents the separation between local and production D1](https://developers.cloudflare.com/d1/best-practices/local-development/).
No remote binding or `--remote` option is used here.

## Publication boundary

These settings are prepared locally. Building and previewing do not attach a
binding to the deployed Worker. A separately authorized publication is needed
before the live website can serve these observatories. Do not enable the local
development flag in Cloudflare. Do not repeat the history import during builds
or deployment; the existing production D1 histories and archives must remain.

Source synchronization reads the canonical game tools and copies only their
application code/assets, excluding `.data`. Cloud copy/API-path adaptations
belong in `scripts/sync-observatories.mjs` so later updates retain them.

## Studio sales

Open /observatory/sales/ through the same Cloudflare Access application. Sales
and earnings use the storefront APIs. The dashboard uses `≈` for estimates and
`*` for figures with incomplete coverage. Imported sales statements remain in
D1 for historical reference. The Worker never stores raw reports, earning IDs
or transaction IDs.

Payouts use a separate CSV template. Enter the total paid to the studio in USD
for that storefront and payment month. Payouts and earnings are independent
figures.

### GST/QST threshold

The private `GET /observatory/sales/api/threshold` route estimates studio
royalties across both storefronts independently of the dashboard filters.
It reads automatic reports only. Payout imports and archived statements do
not add revenue. Daily amounts use the Bank of Canada FXUSDCAD rate on that
date or the most recent prior observation within seven days. When a reported
monthly royalty replaces daily estimates, conversion uses the month end
or today for an open month. The Worker caches public quotes in `sales_fx`
and checks for updates hourly on demand. No sales data leaves the Worker.

Warnings appear at C$25,000, C$28,000 and C$30,000. The tracker distinguishes
reaching the limit from exceeding it. Dates follow Québec calendar quarters.
The running four-quarter figure is an early warning. The other checks cover a
single quarter and four completed quarters. The timing comparison shifts
royalties to 30 days after month-end for Steam and 45 for Microsoft.
Actual earlier payments, payment holds, other taxable supplies and associated
businesses require separate review. This is a planning estimate.

### Connect automatic sales sync

Set the following as encrypted secrets under **Workers & Pages →
imponix-game-studio-site → Settings → Variables and Secrets**. Save the values
directly in Cloudflare.

| Secret | Value |
| --- | --- |
| `STEAM_FINANCIAL_API_KEY` | Key from an Imponix Steamworks [Financial API Group](https://partner.steamgames.com/doc/webapi/IPartnerFinancialsService). |
| `MS_EARNINGS_TENANT_ID` | Directory (tenant) ID of the organization enrolled in Partner Center. |
| `MS_EARNINGS_CLIENT_ID` | Application (client) ID of a single-tenant Microsoft Entra Web app. |
| `MS_EARNINGS_CLIENT_SECRET` | Client secret value for that app. |

Register the Microsoft Web redirect URI
`https://imponix.com/observatory/sales/api/microsoft-callback`. Follow
[Microsoft's Earnings API registration steps](https://learn.microsoft.com/en-us/partner-center/developer/earnings-payments)
to add Microsoft Dev Center delegated `user_impersonation` and obtain tenant
consent as required. Once the app settings are present, open **Sales →
Automatic sync → Connect Microsoft** and sign in with a Partner Center
**Financial contributor** account. Reconnect after changing the client secret.

Associate the same Entra app in **Partner Center → User management → Microsoft
Entra applications** with read-only **Acquisitions** access for the products to
sync. The [Apps and Games Downloads Hub API](https://learn.microsoft.com/en-us/partner-center/insights/apps-games-get-started)
uses the app credential to import paid game acquisitions, tax and platform
data for the current and two previous months. Acquisitions omit refunds.

Cloudflare checks for due work every five minutes. Microsoft Store sales use
the hourly Acquisitions export for recent dates and a daily export for older
dates. Steam and Microsoft earnings refresh approximately daily. Steam imports
available daily reports from the first game release and applies later corrections
to the affected Pacific dates, including dates in older months. Microsoft requests
an Earnings export, checks it as it processes, and saves rows for the current and
previous transaction months.
Steam estimates use 70% of the tax- and return-adjusted USD net sales from the
Financial API. Microsoft uses the Earnings export for Imponix earnings and
computes net sales from transactions with USD amounts and remitted tax.
Acquisition estimates use prices after sales tax and the standard Imponix
share of 70% for Xbox console games or 88% for Windows PC games where the
platform is known. Estimates precede any later refunds in Insights and other
payout deductions. Microsoft acquisition estimates are used when the posted
transactions are unavailable or the acquisition count is ahead of them.
When the scheduled report omits a recent title's tax information, the worker
also checks Microsoft's Xbox acquisitions API for detailed sales on the same
dates. If whether the price includes tax is unspecified, the estimate deducts
the reported tax from acquisition prices.
