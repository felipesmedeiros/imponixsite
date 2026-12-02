import vinext from "vinext";
import { defineConfig } from "vite";
import hostingConfig from "./.openai/hosting.json";
import { sites } from "./build/sites-vite-plugin";
import { buildNoemaLocalizedKits } from "./scripts/build-noema-localized-kits.mjs";
import { buildDesktopPressKits } from "./scripts/build-desktop-press-kits.mjs";
import { buildObservatories } from "./scripts/build-observatories.mjs";
import observatoryCloudflare from "./observatory/cloudflare.json";

const SITE_CREATOR_PLACEHOLDER_DATABASE_ID =
  "00000000-0000-4000-8000-000000000000";

const { d1, r2 } = hostingConfig;

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";

const localBindingConfig = {
  account_id: observatoryCloudflare.accountId,
  main: "./worker/index.ts",
  compatibility_flags: ["nodejs_compat"],
  triggers: { crons: ["*/5 * * * *"] },
  // Public pages are served by the VPS; these existing services stay at the edge.
  routes: [
    { pattern: "imponix.com/observatory*", zone_name: "imponix.com" },
    { pattern: "imponix.com/api/analytics*", zone_name: "imponix.com" },
    { pattern: "imponix.com/_vinext/image*", zone_name: "imponix.com" },
  ],
  analytics_engine_datasets: [
    {
      binding: "ANALYTICS_ENGINE",
      dataset: "Imponix_Website",
    },
  ],
  d1_databases: [
    {
      binding: "OBSERVATORY_DB",
      database_name: observatoryCloudflare.databaseName,
      database_id: observatoryCloudflare.databaseId,
    },
    ...(d1 ? [
        {
          binding: d1,
          database_name: "site-creator-d1",
          database_id: SITE_CREATOR_PLACEHOLDER_DATABASE_ID,
        },
      ] : []),
  ],
  r2_buckets: r2
    ? [
        {
          binding: r2,
          bucket_name: "site-creator-r2",
        },
      ]
    : [],
};

export default defineConfig(async () => {
  const publicStaticBuild = process.env.IMPONIX_BUILD_TARGET === "static";
  // Generate before Vite copies public assets, including direct `vinext build` runs.
  buildNoemaLocalizedKits();
  buildDesktopPressKits();
  if (!publicStaticBuild) await buildObservatories();
  // The public VPS artifact contains only exported pages and browser assets.
  // Observatory storage, authentication and analytics remain in the Worker.
  if (publicStaticBuild) return { plugins: [vinext(), sites()] };
  // Keep Wrangler and Miniflare state project-local. These are non-secret tool
  // settings; application environment belongs in ignored `.env*` files.
  process.env.WRANGLER_WRITE_LOGS ??= "false";
  process.env.WRANGLER_LOG_PATH ??= ".wrangler/logs";
  process.env.MINIFLARE_REGISTRY_PATH ??= ".wrangler/registry";

  // Wrangler snapshots its log path while the Cloudflare plugin is imported.
  const { cloudflare } = await import("@cloudflare/vite-plugin");

  return {
    server: isCodexSeatbeltSandbox
      ? { watch: { useFsEvents: false, usePolling: true } }
      : undefined,
    plugins: [
      vinext(),
      sites(),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        config: localBindingConfig,
      }),
    ],
  };
});
