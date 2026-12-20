/**
 * The Judge (docs/PLAN.md Milestone 8): entirely code, no model call. Compares a challenger
 * experiment's val mAP50-95 against the CURRENT night champion (read fresh from the shift state
 * each time, never the night's original starting champion -- see `checkpoint/shift-store.ts`'s
 * `NightChampion`), and decides a win only when the challenger beats it by strictly more than
 * `CHAMPION_MARGIN_MAP50_95`.
 */

import type { NightChampion } from "../checkpoint/shift-store.js";

export interface JudgeDecision {
  readonly won: boolean;
  readonly challengerScore: number;
  readonly championScore: number | null;
  readonly margin: number;
  readonly delta: number | null;
}

/** `challengerScore` wins only when there is a current champion AND
 * `challengerScore - championScore > margin` (strictly more, not equal to or greater-or-equal --
 * matching measure_noise.py's own `assert_margin_exceeds_noise`'s strict-inequality convention).
 * With no champion yet (`nightChampion` is `null`), there is nothing to beat, so this returns
 * `won: false`: the very first experiment of a night cannot win against an absent champion by this
 * function alone -- the caller is expected to seed `champion.json`'s baseline/setup champion before
 * any experiment runs, per docs/PLAN.md FIX 5. */
export function judgeExperiment(
  challengerScore: number,
  nightChampion: NightChampion | null,
  marginMap5095: number
): JudgeDecision {
  if (nightChampion === null) {
    return { won: false, challengerScore, championScore: null, margin: marginMap5095, delta: null };
  }
  const delta = challengerScore - nightChampion.score;
  return {
    won: delta > marginMap5095,
    challengerScore,
    championScore: nightChampion.score,
    margin: marginMap5095,
    delta
  };
}
