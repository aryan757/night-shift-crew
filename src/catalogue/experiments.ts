/**
 * Loads and validates `vision/catalogue/experiments.json`: the single, protected-path source of
 * truth for every experiment the Planner may propose (see that file's own `$comment` and
 * docs/PLAN.md's allow-list, FIX 3). This module never writes that file; it only reads and
 * validates it.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export type CatalogueSettingType = "number" | "integer" | "boolean" | "enum";

export interface CatalogueNumberSetting {
  readonly type: "number" | "integer";
  readonly min: number;
  readonly max: number;
}

export interface CatalogueBooleanSetting {
  readonly type: "boolean";
}

export interface CatalogueEnumSetting {
  readonly type: "enum";
  readonly values: readonly (string | number | boolean)[];
}

export type CatalogueSetting = CatalogueNumberSetting | CatalogueBooleanSetting | CatalogueEnumSetting;

export interface CatalogueEntry {
  readonly id: string;
  readonly description: string;
  readonly settings: Readonly<Record<string, CatalogueSetting>>;
}

export class CatalogueValidationError extends Error {
  constructor(public readonly problems: readonly string[]) {
    super(`Invalid experiment catalogue:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    this.name = "CatalogueValidationError";
  }
}

// src/catalogue/experiments.ts -> src/catalogue -> src -> repo root -> vision/catalogue/experiments.json
const DEFAULT_CATALOGUE_PATH = fileURLToPath(
  new URL("../../vision/catalogue/experiments.json", import.meta.url)
);

/** Every problem found with one catalogue entry's shape; empty when the entry is valid. */
export function validateCatalogueEntry(entry: unknown, index: number): string[] {
  const problems: string[] = [];
  const label = `entries[${index}]`;

  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    return [`${label} must be an object`];
  }
  const record = entry as Record<string, unknown>;

  if (typeof record.id !== "string" || record.id.trim() === "") {
    problems.push(`${label}.id must be a non-empty string`);
  }
  if (typeof record.description !== "string" || record.description.trim() === "") {
    problems.push(`${label}.description must be a non-empty string`);
  }

  const settings = record.settings;
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) {
    problems.push(`${label}.settings must be an object`);
    return problems;
  }
  const settingEntries = Object.entries(settings as Record<string, unknown>);
  if (settingEntries.length === 0) {
    problems.push(`${label}.settings must declare at least one setting`);
  }

  for (const [settingName, rawSetting] of settingEntries) {
    const settingLabel = `${label}.settings.${settingName}`;
    if (typeof rawSetting !== "object" || rawSetting === null || Array.isArray(rawSetting)) {
      problems.push(`${settingLabel} must be an object`);
      continue;
    }
    const setting = rawSetting as Record<string, unknown>;
    const type = setting.type;
    if (type === "number" || type === "integer") {
      if (typeof setting.min !== "number" || typeof setting.max !== "number") {
        problems.push(`${settingLabel} of type ${type} must have numeric min and max`);
      } else if (setting.min > setting.max) {
        problems.push(`${settingLabel} has min (${setting.min}) greater than max (${setting.max})`);
      }
    } else if (type === "boolean") {
      // No further fields required.
    } else if (type === "enum") {
      if (!Array.isArray(setting.values) || setting.values.length === 0) {
        problems.push(`${settingLabel} of type enum must have a non-empty values array`);
      }
    } else {
      problems.push(`${settingLabel} has an unknown type ${JSON.stringify(type)}`);
    }
  }

  return problems;
}

/** Every problem with the whole catalogue document: each entry's own shape, unique ids across the
 * whole document, and a non-empty entries list. */
export function validateCatalogueDocument(document: unknown): string[] {
  const problems: string[] = [];
  if (typeof document !== "object" || document === null || Array.isArray(document)) {
    return ["the catalogue document must be an object"];
  }
  const entries = (document as Record<string, unknown>).entries;
  if (!Array.isArray(entries)) {
    return ["the catalogue document's entries field must be an array"];
  }
  if (entries.length === 0) {
    problems.push("the catalogue document must declare at least one entry");
  }

  const seenIds = new Set<string>();
  entries.forEach((entry, index) => {
    problems.push(...validateCatalogueEntry(entry, index));
    const id = (entry as Record<string, unknown> | null)?.id;
    if (typeof id === "string") {
      if (seenIds.has(id)) {
        problems.push(`entries[${index}].id "${id}" is not unique`);
      }
      seenIds.add(id);
    }
  });

  return problems;
}

/** Reads and validates the catalogue file at `path` (default: `vision/catalogue/experiments.json`),
 * throwing `CatalogueValidationError` if it fails shape validation. */
export function loadCatalogue(path: string = DEFAULT_CATALOGUE_PATH): CatalogueEntry[] {
  const raw = readFileSync(path, "utf8");
  const document = JSON.parse(raw) as unknown;
  const problems = validateCatalogueDocument(document);
  if (problems.length > 0) {
    throw new CatalogueValidationError(problems);
  }
  return (document as { entries: CatalogueEntry[] }).entries;
}

export function findCatalogueEntry(
  catalogue: readonly CatalogueEntry[],
  catalogueEntryId: string
): CatalogueEntry | undefined {
  return catalogue.find((entry) => entry.id === catalogueEntryId);
}

/** Every problem with `settings` against `entry`'s declared settings: a value outside its range or
 * of the wrong type, a declared setting that is missing, or a setting `entry` does not declare. */
export function validateSettingsAgainstEntry(
  entry: CatalogueEntry,
  settings: Readonly<Record<string, unknown>>
): string[] {
  const problems: string[] = [];
  const declaredNames = new Set(Object.keys(entry.settings));
  const givenNames = new Set(Object.keys(settings));

  for (const name of declaredNames) {
    if (!givenNames.has(name)) {
      problems.push(`settings.${name} is required by catalogue entry "${entry.id}" but was not given`);
    }
  }
  for (const name of givenNames) {
    if (!declaredNames.has(name)) {
      problems.push(`settings.${name} is not a setting of catalogue entry "${entry.id}"`);
    }
  }

  for (const [name, setting] of Object.entries(entry.settings)) {
    if (!givenNames.has(name)) continue;
    const value = settings[name];
    if (setting.type === "number") {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        problems.push(`settings.${name} must be a number`);
      } else if (value < setting.min || value > setting.max) {
        problems.push(`settings.${name} (${value}) is outside the allowed range [${setting.min}, ${setting.max}]`);
      }
    } else if (setting.type === "integer") {
      if (typeof value !== "number" || !Number.isInteger(value)) {
        problems.push(`settings.${name} must be an integer`);
      } else if (value < setting.min || value > setting.max) {
        problems.push(`settings.${name} (${value}) is outside the allowed range [${setting.min}, ${setting.max}]`);
      }
    } else if (setting.type === "boolean") {
      if (typeof value !== "boolean") {
        problems.push(`settings.${name} must be a boolean`);
      }
    } else if (setting.type === "enum") {
      if (!setting.values.includes(value as string | number | boolean)) {
        problems.push(`settings.${name} (${JSON.stringify(value)}) is not one of ${JSON.stringify(setting.values)}`);
      }
    }
  }

  return problems;
}
