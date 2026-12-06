import { pluginCatalogResponse } from "../../../lib/plugin-catalog-response"; // flag
import * as catalog from "../../../lib/plugin-catalog-response.ts"; // flag
import "../../../lib/plugin-catalog-response"; // flag
import { PLUGIN_CATALOG_INDEX } from "../../../lib/plugin-catalog.generated"; // flag
import "../../../lib/plugin-catalog.generated.js"; // flag

import type { PluginCatalogDetail } from "../../../lib/plugin-catalog.generated";
import { createFileRoute } from "@tanstack/solid-router";

export async function handleCatalog(request: Request, detail?: PluginCatalogDetail): Promise<Response> {
  void createFileRoute;
  void detail;
  void pluginCatalogResponse;
  void catalog;
  void PLUGIN_CATALOG_INDEX;
  const mod = await import("../../../lib/plugin-catalog-response");
  return mod.pluginCatalogResponse(request);
}
