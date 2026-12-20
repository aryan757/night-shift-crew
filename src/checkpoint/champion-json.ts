/**
 * Reads and merges `champion.json`: the setup-time baseline record (written once, by hand, via
 * `npm run setup-baseline`) and the measured noise floor (written by `vision/scripts/
 * measure_noise.py`). This module only merges keys in -- it never recomputes or overwrites a key
 * another writer (Python's own `write_noise_to_champion_json`, or an earlier run of this module)
 * already set, except the key a given merge call is explicitly updating.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type ChampionJsonData = Record<string, unknown>;

/** Reads `champion.json` at `path`, or `{}` when it does not exist yet. */
export function readChampionJson(path: string): ChampionJsonData {
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, "utf8")) as ChampionJsonData;
}

/** Overwrites `champion.json` at `path` with exactly `data`. Writes to a temp file and renames it,
 * so a kill mid-write leaves the previous file intact. */
export function writeChampionJson(path: string, data: ChampionJsonData): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmpPath = `${path}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`);
  renameSync(tmpPath, path);
}

/** Merges `patch`'s keys into the existing `champion.json` at `path` (creating the file if it does
 * not exist), overwriting only the keys `patch` names and leaving every other existing key --
 * including ones a different writer (Python's `measure_noise.py`) set -- untouched. Returns the
 * merged document. */
export function mergeChampionJson(path: string, patch: ChampionJsonData): ChampionJsonData {
  const merged = { ...readChampionJson(path), ...patch };
  writeChampionJson(path, merged);
  return merged;
}
