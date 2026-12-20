/**
 * Builds the short catalogue summary text handed to the Planner agent as its input (see
 * `agents/pipeline.ts`'s `catalogueSummary`): one line per allowed experiment, naming its id,
 * description, and each setting's allowed range/values, so the Planner can propose a value within
 * range without needing the raw JSON schema.
 */

import type { CatalogueEntry, CatalogueSetting } from "../catalogue/experiments.js";

function settingRangeText(name: string, setting: CatalogueSetting): string {
  if (setting.type === "boolean") {
    return `${name} (boolean)`;
  }
  if (setting.type === "enum") {
    return `${name} (one of ${JSON.stringify(setting.values)})`;
  }
  return `${name} (${setting.type} in [${setting.min}, ${setting.max}])`;
}

/** Builds one line of text per catalogue entry: its id, description, and every setting's allowed
 * range/values, in a stable order (entries as given, settings in their own declared key order). */
export function buildCatalogueSummary(catalogue: readonly CatalogueEntry[]): string {
  if (catalogue.length === 0) {
    return "No catalogue entries are available.";
  }
  const lines = catalogue.map((entry) => {
    const settingsText = Object.entries(entry.settings)
      .map(([name, setting]) => settingRangeText(name, setting))
      .join(", ");
    return `- ${entry.id}: ${entry.description} Settings: ${settingsText}.`;
  });
  return lines.join("\n");
}
