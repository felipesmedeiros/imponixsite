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
It verifies hashes, imports only into disposable local D1, checks the 28 GSC,
40 NOEMA and 12 Photoncytosis Demo snapshots, compares complete API/JSON/CSV
exports with source data, and rechecks all five original archives byte for byte.
The full edition has no source history; reading it shows an empty state without
inserting a row. Its first explicitly requested download/report can start one.
Missing histories for the other editions remain errors.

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

Open /observatory/sales/ through the same Cloudflare Access application.
Sales reports are stored in a separate table in the Observatory D1 binding.
The first valid import creates the table. The Worker never stores the raw
report, earning IDs or transaction IDs.

- Import one complete calendar month per storefront. Steam accepts the
  Steam Sales by Country CSV for net units and net storefront sales. Use the
  downloadable sales template for figures from the All platforms statement.
  The two imports supplement each other. Microsoft accepts the documented
  [Earnings → Store CSV](https://learn.microsoft.com/en-us/partner-center/earnings/earnings-store)
  or the same template. A Microsoft export can cover several months. The
  import uses transactions for the selected month. Rows with only an
  earning date use the earning month.
- Enter only paid base-game copies in the template. Use USD throughout and the
  publisher's share for earnings. Leave unavailable amounts blank and enter
  zero when the report confirms zero. The Microsoft parser uses paid Game
  purchases for copy counts and includes eligible add-on sales in cash totals.
- Review the product-to-game mapping and totals before saving. A new upload
  replaces the existing report of the same type, storefront and month only after
  confirmation. Reimporting identical figures has no effect.
- Payouts use the separate template. Enter the total paid to the studio in USD
  for that storefront and payment month. Payouts and reported earnings are
  independent figures.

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
uses the app credential to import paid game acquisitions and gross USD sales
for the current and two previous months. Financial statements take precedence
for figures they provide. Earnings and refund figures do not come from Insights.

Cloudflare checks for due work every five minutes. Microsoft Store sales use
the hourly Acquisitions export for recent dates and a daily export for older
dates. Steam and Microsoft earnings refresh approximately daily. Steam imports
available daily reports from the first game release and applies later corrections
to the affected Pacific dates, including dates in older months. Microsoft requests
an Earnings export, checks it as it processes, and saves rows for the current and
previous transaction months.
Automatic reports are stored separately from uploaded statements. Steam's
API provides storefront sales and returns. Publisher earnings from Steam
and cash payouts use statement imports. Microsoft fields appear when the
authorized export supplies them.
