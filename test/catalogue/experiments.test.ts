import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import {
  CatalogueValidationError,
  findCatalogueEntry,
  loadCatalogue,
  validateCatalogueDocument,
  validateCatalogueEntry,
  validateSettingsAgainstEntry,
  type CatalogueEntry
} from "../../src/catalogue/experiments.js";

test("loadCatalogue reads and validates the real vision/catalogue/experiments.json", () => {
  const catalogue = loadCatalogue();
  assert.ok(catalogue.length > 0);
  for (const entry of catalogue) {
    assert.equal(typeof entry.id, "string");
    assert.ok(entry.id.length > 0);
    assert.equal(typeof entry.description, "string");
    assert.ok(Object.keys(entry.settings).length > 0);
  }
});

test("every real catalogue entry passes validateCatalogueEntry with no problems", () => {
  const catalogue = loadCatalogue();
  catalogue.forEach((entry, index) => {
    const problems = validateCatalogueEntry(entry, index);
    assert.deepEqual(problems, [], `entry ${entry.id} should be valid`);
  });
});

test("the real catalogue has unique entry ids", () => {
  const catalogue = loadCatalogue();
  const ids = catalogue.map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("validateCatalogueEntry rejects a non-object entry", () => {
  assert.deepEqual(validateCatalogueEntry("not an object", 0), ["entries[0] must be an object"]);
});

test("validateCatalogueEntry rejects a missing id or description", () => {
  const problems = validateCatalogueEntry({ settings: { x: { type: "number", min: 0, max: 1 } } }, 0);
  assert.ok(problems.some((p) => p.includes("id must be")));
  assert.ok(problems.some((p) => p.includes("description must be")));
});

test("validateCatalogueEntry rejects an entry with no settings", () => {
  const problems = validateCatalogueEntry({ id: "x", description: "d", settings: {} }, 0);
  assert.ok(problems.some((p) => p.includes("at least one setting")));
});

test("validateCatalogueEntry rejects a number setting with min greater than max", () => {
  const problems = validateCatalogueEntry(
    { id: "x", description: "d", settings: { v: { type: "number", min: 5, max: 1 } } },
    0
  );
  assert.ok(problems.some((p) => p.includes("greater than max")));
});

test("validateCatalogueEntry rejects an enum setting with an empty values array", () => {
  const problems = validateCatalogueEntry(
    { id: "x", description: "d", settings: { v: { type: "enum", values: [] } } },
    0
  );
  assert.ok(problems.some((p) => p.includes("non-empty values array")));
});

test("validateCatalogueEntry rejects an unknown setting type", () => {
  const problems = validateCatalogueEntry(
    { id: "x", description: "d", settings: { v: { type: "weird" } } },
    0
  );
  assert.ok(problems.some((p) => p.includes("unknown type")));
});

test("validateCatalogueEntry accepts a boolean setting with no extra fields", () => {
  const problems = validateCatalogueEntry(
    { id: "x", description: "d", settings: { v: { type: "boolean" } } },
    0
  );
  assert.deepEqual(problems, []);
});

test("validateCatalogueDocument rejects duplicate entry ids", () => {
  const document = {
    entries: [
      { id: "dup", description: "d", settings: { v: { type: "boolean" } } },
      { id: "dup", description: "d2", settings: { v: { type: "boolean" } } }
    ]
  };
  const problems = validateCatalogueDocument(document);
  assert.ok(problems.some((p) => p.includes("is not unique")));
});

test("validateCatalogueDocument rejects an empty entries array", () => {
  assert.ok(validateCatalogueDocument({ entries: [] }).some((p) => p.includes("at least one entry")));
});

test("validateCatalogueDocument rejects a non-array entries field", () => {
  assert.deepEqual(validateCatalogueDocument({ entries: "nope" }), [
    "the catalogue document's entries field must be an array"
  ]);
});

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nsv-catalogue-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("loadCatalogue throws CatalogueValidationError on an invalid document", () => {
  const path = join(dir, "bad-catalogue.json");
  writeFileSync(path, JSON.stringify({ entries: [{ id: "", description: "", settings: {} }] }));
  assert.throws(() => loadCatalogue(path), CatalogueValidationError);
});

test("loadCatalogue returns the entries of a valid document", () => {
  const path = join(dir, "good-catalogue.json");
  const document = {
    entries: [{ id: "x", description: "d", settings: { v: { type: "boolean" } } }]
  };
  writeFileSync(path, JSON.stringify(document));
  const catalogue = loadCatalogue(path);
  assert.deepEqual(catalogue, document.entries);
});

test("findCatalogueEntry finds an entry by id, or returns undefined", () => {
  const catalogue: CatalogueEntry[] = [{ id: "a", description: "d", settings: {} }];
  assert.equal(findCatalogueEntry(catalogue, "a"), catalogue[0]);
  assert.equal(findCatalogueEntry(catalogue, "b"), undefined);
});

test("validateSettingsAgainstEntry rejects a missing required setting", () => {
  const entry: CatalogueEntry = { id: "x", description: "d", settings: { imgsz: { type: "enum", values: [512] } } };
  const problems = validateSettingsAgainstEntry(entry, {});
  assert.ok(problems.some((p) => p.includes("is required")));
});

test("validateSettingsAgainstEntry rejects an extra setting not declared by the entry", () => {
  const entry: CatalogueEntry = { id: "x", description: "d", settings: { imgsz: { type: "enum", values: [512] } } };
  const problems = validateSettingsAgainstEntry(entry, { imgsz: 512, extra: 1 });
  assert.ok(problems.some((p) => p.includes("is not a setting")));
});

test("validateSettingsAgainstEntry rejects a number outside its range", () => {
  const entry: CatalogueEntry = { id: "x", description: "d", settings: { scale: { type: "number", min: 0, max: 1 } } };
  assert.ok(validateSettingsAgainstEntry(entry, { scale: 5 }).length > 0);
  assert.deepEqual(validateSettingsAgainstEntry(entry, { scale: 0.5 }), []);
});

test("validateSettingsAgainstEntry rejects a non-integer for an integer setting", () => {
  const entry: CatalogueEntry = { id: "x", description: "d", settings: { epochs: { type: "integer", min: 1, max: 100 } } };
  assert.ok(validateSettingsAgainstEntry(entry, { epochs: 5.5 }).length > 0);
  assert.deepEqual(validateSettingsAgainstEntry(entry, { epochs: 30 }), []);
});

test("validateSettingsAgainstEntry rejects a non-boolean for a boolean setting", () => {
  const entry: CatalogueEntry = { id: "x", description: "d", settings: { cos_lr: { type: "boolean" } } };
  assert.ok(validateSettingsAgainstEntry(entry, { cos_lr: "yes" }).length > 0);
  assert.deepEqual(validateSettingsAgainstEntry(entry, { cos_lr: true }), []);
});

test("validateSettingsAgainstEntry rejects a value not in an enum setting's values", () => {
  const entry: CatalogueEntry = { id: "x", description: "d", settings: { imgsz: { type: "enum", values: [512, 640, 768] } } };
  assert.ok(validateSettingsAgainstEntry(entry, { imgsz: 999 }).length > 0);
  assert.deepEqual(validateSettingsAgainstEntry(entry, { imgsz: 640 }), []);
});
