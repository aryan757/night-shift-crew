# Night-Shift Vision Lab — Approved Plan

This document is the full approved plan, recorded verbatim (with the
answered question and the five numbered fixes folded in) for reference
during Build. It supersedes the earlier SonarQube-issue-fixing plan from
Milestone 1 onward; Milestone 1 itself (the TypeScript + Omega scaffold)
is kept as the foundation and is not restated here beyond noting it is done.

## Objective

Replace the SonarQube-cleanup crew with "Night-Shift Vision Lab" — a
TypeScript (Omega) crew that, over one unattended night, evaluates a YOLO
breast-tumour detector trained on BUSI-WHU, diagnoses its failures,
proposes and runs exactly one experiment at a time (via Tirion editing a
Python training package inside an isolated worktree), keeps only genuine
validation improvements that also pass local tests, code review, and the
SonarQube quality gate — merging them into `main` for the demo — and
writes a morning report comparing the night's champion to a baseline
computed once at setup. Crash-resumable at the shift and per-experiment
level, research-demo framing only (not a medical device).

## What prompted it

The user's full replacement spec, confirmed against the existing
Milestone-1 scaffold (kept as-is); the dataset/trial files on disk at the
exact paths named, with the trial run's `train.log`/`results.csv`/
`README.txt` matching the stated baseline (test mAP50 0.721, ~30 s/epoch
on MPS); `yolo26n.pt` confirmed as a real pretrained Ultralytics detector
(AGPL-3.0); the venv at `/Users/aryan/.venvs/nightshift-vision/bin/python`
resolving to a real CPython 3.12; and `npm audit` showing the
`glob`/`minimatch` moderate advisories were fixed only by upgrading to
`c8@12.0.0`. This revision folds in the user's answer on attempt capping
and five corrections: AUTO_MERGE=true for the demo with merge-forward
semantics and a persisted "night champion," worktree-sourced training/eval
with a test proving it, an allow-list (not deny-list) of Tirion-editable
paths, a measured-noise floor under the champion margin, and a baseline
computed once at setup and reused every night.

## Scope change from the accepted Milestone-1 plan

Everything from Milestone 2 onward in the old SonarQube-cleaner plan is
replaced. Milestone 1 (Node 22 + TypeScript + Omega scaffold,
`@future-agi/omega-*` only, lazy env config, keyless tests, committed
`b4ee20a`) stays as the foundation. The crew now improves code and a model
inside this repository (a `vision/` Python package), not a separate target
repo: branches and PRs are opened against this repo's own `main`, and the
SonarQube project scanned is this repo (org `aryan757`, project
`aryan757_night-shift-crew`).

## Constraints

(From the task, cumulative with Milestone 1's; this revision's changes
marked FIX 1–5 or "Answered" where they apply.)

- Keep the TypeScript + Omega setup and package choice; never install
  anything from the `@omega` scope.
- Data (`BUSI_ZIP_PATH`, `BUSI_XLSX_PATH`) lives outside the repo and is
  never committed; both files are checksum-verified (sha256 values given)
  before any use. Licence CC BY 4.0: the README credits the dataset's
  authors.
- `vision/` is a Python 3.12 package (data prep, training, evaluation,
  Ultralytics) driven only as subprocess tool steps emitting JSON on
  stdout; the interpreter path comes from `VISION_PYTHON`.
- Data prep: verify both checksums; convert each `gt/NNNNN_anno.bmp` mask
  to one YOLO box per connected region of ≥50 px **area** (connected-
  components pixel count, not bounding-box width); class for every box in
  an image comes from that image's own xlsx `Benign(0)\nmalignant(1)`
  value (kept **per image**, not resolved per patient — the user confirmed
  box classes stay per-image). Split 70/15/15 **by patient**, stratified
  by class, seed 42; the stratification label for a multi-image patient
  uses majority vote **only to decide which split that patient's images go
  into** — kept simple, since the dataset has no patients whose images
  actually disagree on class, so this is a no-op safeguard, not an active
  resolution path, and is tested as such (a synthetic fixture with a
  genuinely mixed-class patient is used only to prove the vote logic
  doesn't crash, not to claim real data exercises it). Split saved as a
  committed JSON file listing image names only; a test asserts no patient
  id appears in two splits, including the 38 multi-image patients.
- Fairness, code-enforced: experiments compared only on validation; the
  test split runs exactly once per night, by the reporter, for the
  champion only. Fixed seed, `deterministic=True`, same committed split
  for every experiment. Protected paths (split JSON, evaluation/metric
  code, data-prep code) are checked, but **(FIX 3) the enforcement
  mechanism is now an allow-list, not a deny-list**: Tirion's diff may
  touch only `vision/train/**`, `vision/augment/**`, and
  `configs/experiments/**`; any other changed path — explicitly including
  `src/`, `.github/`, tests of protected code, `champion.json`,
  `data/split.json`, evaluation/metric code, and
  `sonar-project.properties` — is rejected by code before training starts,
  with no training attempt spent on it.
- `champion.json` (committed) records: current best model's val
  mAP50-95, its git commit, its experiment id, **(FIX 5) the baseline's
  test-split score computed once at setup**, and **(FIX 4) the measured
  train-to-train noise floor**. A challenger must beat the champion's val
  mAP50-95 by `CHAMPION_MARGIN_MAP50_95`, which **(FIX 4) must be set
  larger than the measured noise** — enforced by a startup/CI assertion,
  not just documentation.
- Agent team: Evaluator and Trainer are `toolStep`s (subprocess to
  `vision/`); Analyst, Planner, Reviewer (agent half), and Reporter are
  real `agentStep`s on `OMEGA_MODEL`, tested with a scripted fake model.
  Planner's choice always passes a code-side catalogue/allow-list
  validator that can override or reject it. Reviewer's agent read of the
  diff is paired with the unconditional allow-list code guard (FIX 3).
  Judge's champion/challenger decision is entirely code; an agent only
  narrates it.
- **(Answered)** No per-experiment attempt cap at the Planner level. If
  three experiments targeting the same named failure cluster are all
  rejected (by tests, reviewer, or gate), the Planner must choose a
  different cluster for the rest of the night — enforced by checking, in
  the on-disk experiment history, how many of the most recent experiments
  targeting a given cluster were rejected, and refusing a fourth proposal
  against that cluster (cluster identity must therefore be a stable, named
  field the Analyst/Planner write to history, not free text). **Within
  one experiment**, if Tirion's change fails local tests or the reviewer,
  it is retried up to 2 times inside that same experiment (same branch,
  new commits) before the experiment itself is abandoned as a loss — this
  is a smaller, separate counter from the "3 rejected experiments per
  cluster" rule above.
- Fixer drives `tirion --prompt --format result-json
  --prompt-permission-mode fail-on-ask` inside a `tirion worktree add`
  worktree on branch `exp/<id>`; exit 75 is retried within the same
  attempt.
- **(FIX 2)** Each experiment's training and evaluation subprocess calls
  run the Python code **from that experiment's own worktree checkout**,
  never from the main checkout's `vision/` — the Trainer/Evaluator tool
  steps resolve `vision/`'s path from the experiment's worktree directory,
  not a fixed repo-root path. A test proves this: a worktree-local change
  to a harmless marker inside the allow-listed `vision/train/` (e.g., a
  distinguishing constant) is picked up by that experiment's training/eval
  run and does not appear when the main checkout's copy is used, catching
  an implementation that accidentally shells out against the main
  checkout.
- Trainer runs with a wall-clock time limit per experiment and, on
  restart, resumes from that experiment's `last.pt` via Ultralytics'
  `resume=True`.
- **(FIX 1)** Judge/merge semantics for the demo: `AUTO_MERGE=true` is the
  **run configuration** used for the demo night, while the **code's own
  default** (if `AUTO_MERGE` is unset) remains `false`, so the
  safety-first default from Milestone 1's design is preserved and the demo
  explicitly opts in. On a win, after local tests, the reviewer, and the
  pushed commit's SonarQube `pullRequest`-scoped quality gate all pass,
  and `AUTO_MERGE=true`, the experiment's PR merges into `main`
  automatically; **the next experiment's worktree branches from the new
  `main`**, and its challenger is compared against the newly-merged
  "night champion," not the night's original starting champion. A
  **"night champion"** record (model path/commit/experiment id/val
  mAP50-95) is kept in the shift's persisted run state, separate from the
  setup-time `champion.json`'s baseline fields, so a kill-and-restart
  mid-shift reads the correct current best from disk rather than
  reverting to the night's starting champion. If `AUTO_MERGE=false` (code
  default, non-demo runs), a winning PR is left open for a human and the
  **next experiment still branches from the pre-merge `main`** and
  compares against the same not-yet-merged champion, since nothing
  merged.
- A missing or `NONE` `project_status({ pullRequest })` result is
  "unresolved," never a pass, and never costs an attempt; the gate is
  never substituted with `main`'s own status.
- Durability: shift runner repeats experiments until `SHIFT_HOURS`
  (default 6.5) elapses, heartbeats on an empty round, backoff on rate
  limits, `MAX_EXPERIMENTS_PER_NIGHT`/`MAX_TIRION_RUNS_PER_NIGHT` caps,
  shift start time/round state persisted to disk. Each experiment is its
  own child workflow (`mapStep`, `maxConcurrency: 1`) with nested
  checkpoints. One branch and one PR per experiment id. After a kill and
  restart: finished experiments and steps don't re-run; training resumes
  from its last epoch; the shift resumes the same shift (not a new one);
  **and (FIX 1) the correct night champion is re-read from persisted run
  state, not re-derived from scratch**.
- A timestamped log of every step goes to this repo's own `runs/`
  (committed); weights, the converted dataset, and `tirion worktree`s
  stay git-ignored.
- Testing: nothing needs the real dataset, a GPU, or any key — tiny
  synthetic images/masks, a fake trainer, a scripted Omega model, a fake
  `tirion` executable. ≥80% coverage for TypeScript (`c8`) and Python
  (`pytest-cov`), both sent to SonarQube.
- CI: GitHub Actions on pushes to `main` and PRs into `main`; install
  without `torch` where a job doesn't need it; typecheck, tests with
  coverage, then the SonarQube scan (org `aryan757`, project
  `aryan757_night-shift-crew`, `SONAR_TOKEN` secret, `sonarcloud.io`).
  Actions pinned to full commit SHAs, minimal `permissions:`,
  `fetch-depth: 0`.
- A manual (not CI-wired) smoke script runs one real 2-epoch training and
  one real `tirion --prompt` call against a throwaway branch, placed right
  after the Fixer/Trainer milestones.
- LICENSE changes to AGPL-3.0 (Ultralytics' own licence requires it);
  README updated accordingly, crediting BUSI-WHU (CC BY 4.0).
- `engines.node` becomes `>=22.18.0`; `c8`/`glob`/`minimatch` moderate
  advisories resolved via `c8@12.0.0`, re-verified against existing
  coverage gates.
- Work rule: one milestone at a time; after each, run all tests (TS and,
  once it exists, Python), commit with a message ending `Built-with:
  Tirion`, then stop and wait. Never push unless told to.

## Environment variables (additive to Milestone 1's, same lazy-read convention)

`VISION_PYTHON`, `BUSI_ZIP_PATH`, `BUSI_XLSX_PATH`, `VISION_DATA_DIR`,
`VISION_WORK_DIR` (git-ignored), `CHAMPION_MARGIN_MAP50_95` (validated at
startup/CI to exceed the measured noise floor stored in `champion.json`),
`EXPERIMENT_TIME_LIMIT_MINUTES`, `SHIFT_HOURS` (default 6.5),
`MAX_EXPERIMENTS_PER_NIGHT`, `MAX_TIRION_RUNS_PER_NIGHT`, `AUTO_MERGE`
(code default `false`; demo runs set `true` explicitly),
`GITHUB_TOKEN`/`GH_REPO` (this repo itself), `OMEGA_MODEL`,
`RUN_STORE_PATH`. Milestone 1's `TARGET_REPO_*`/`SONARQUBE_*`
project-pointer vars are retired or repointed at this repo; `SONAR_TOKEN`
stays a CI secret.

## Project layout (additions to Milestone 1's `src/`)

```
vision/
  dataprep/{checksums.py,masks_to_boxes.py,patient_split.py}
  eval/{evaluate.py,error_report.py}        # allow-list-protected: not under vision/train or vision/augment
  metrics/compare.py                        # allow-list-protected
  train/{trainer.py,resume.py}              # Tirion-editable
  augment/                                  # Tirion-editable (new, per FIX 3's allow-list)
  catalogue/experiments.py                  # allowed-experiment schema, code-validated
  scripts/measure_noise.py                  # FIX 4: trains baseline twice, records the val mAP50-95 delta
  pyproject.toml, tests/ (pytest + pytest-cov), conftest.py with synthetic fixtures
configs/experiments/                        # Tirion-editable experiment config files
src/
  agents/{analyst,planner,reviewer,reporter}.ts
  steps/{evaluator,trainer,judge}.ts         # resolve vision/ from the experiment's worktree path (FIX 2)
  allowlist/diff-guard.ts                    # FIX 3: allow-list check, runs before any training
  shift/runner.ts                           # persists night-champion state (FIX 1)
  tirion/runner.ts
  git/branch-pr.ts                           # merges on win when AUTO_MERGE=true (FIX 1); next branch from new main
  sonarqube/client.ts                        # scan-of-exact-commit wait and project_status({ pullRequest })
  checkpoint/{shift-store.ts,experiment-store.ts}
  workflow.ts
  config/env.ts
  log.ts
data/split.json
champion.json                               # + baseline test score (FIX 5) + measured noise (FIX 4)
runs/<night>/{report.md,report.html,*.log}
.github/workflows/ci.yml
sonar-project.properties
LICENSE (AGPL-3.0)
```

## Milestones

Small, sequential; Milestone 1 already done and committed.

1. **(Done)** Node 22 + TypeScript + Omega scaffold, lazy env config,
   keyless smoke tests. Committed `b4ee20a`.

2. **(Done)** CI + SonarQube scan for this repo, plus the carried-over
   audit fix. `.github/workflows/ci.yml`: typecheck+TS-test job (no
   Python/torch), then a SonarQube job (org `aryan757`, project
   `aryan757_night-shift-crew`, `SONAR_TOKEN`, `sonarcloud.io`), actions
   pinned to full SHAs, minimal `permissions:`, `fetch-depth: 0`. Upgraded
   `c8` to `12.0.0`, re-verified the 80% gate and lcov reporter against
   Milestone 1's tests. Bumped `engines.node` to `>=22.18.0`. Acceptance:
   workflow YAML parses; `npm audit` clean; a deliberately-undercovered
   scratch test fails the gate before reverting; Milestone 1's suite still
   passes under `c8@12`. Committed `8570b0b`.

3. **Python data prep with the patient-level split.** Checksum
   verification against the given sha256 values; mask→box conversion via
   connected-components area ≥50 px, one box per region, class taken per
   image from the xlsx; 70/15/15 patient-stratified split (seed 42,
   majority vote only for stratification, tested with a synthetic
   mixed-class-patient fixture to prove the vote path doesn't crash, while
   the plan does not claim the real dataset exercises it) →
   `data/split.json`. Tests (tiny synthetic bmp/xlsx fixtures): no patient
   id in two splits; multi-region masks yield correct box counts;
   sub-50px regions dropped; multi-image patients stay together; bad
   checksum raises before any conversion. `pytest-cov` wired into CI with
   an 80% gate, sent to SonarQube alongside TS lcov.

4. **Evaluator, Trainer (with resume), and the noise-measurement script.**
   `vision/eval/evaluate.py` + `error_report.py`: per-image errors grouped
   by gt cm², `scale_category`, and class. `vision/train/trainer.py` +
   `resume.py`: time-limited training, resuming from `last.pt` via
   `resume=True` on restart. `vision/scripts/measure_noise.py` **(FIX
   4)**: trains the baseline configuration twice with two DIFFERENT seeds
   (e.g. 42 and 43), since `deterministic=True` with the same seed can
   give zero difference and would understate the real noise floor;
   records the absolute val mAP50-95 delta between the two runs, and
   writes that delta into `champion.json` as the noise floor; a startup
   check (and a CI test) asserts `CHAMPION_MARGIN_MAP50_95 >
   measured_noise`, failing loudly if misconfigured. Tests use a fake/tiny trainer stub (no GPU/real weights
   needed): a killed-and-restarted run continues from its recorded epoch;
   the evaluator's grouped error report is schema-stable; the noise
   script's margin-vs-noise assertion fails on a deliberately too-small
   margin and passes on a valid one.

5. **Shift runner and per-experiment checkpoint skeleton, with a kill
   test, including night-champion persistence.** `shift/runner.ts`,
   `checkpoint/shift-store.ts`, `checkpoint/experiment-store.ts`,
   `defineWorkflow`+`mapStep` over a stub experiment list
   (`maxConcurrency: 1`), nested checkpoints. **(FIX 1)** The shift's
   persisted state includes a "night champion" record, read at the start
   of each experiment and updated on a merge. All stubs, no key/real
   training. Tests: `SIGKILL` mid-experiment-3-of-5, restart, assert
   experiments 1–2 don't re-run and 3 resumes mid-way; shift-level
   kill/restart keeps the same shift start time and round count; a kill
   right after a stub "merge" step, followed by restart, reads back the
   same night-champion record rather than the original starting champion.

6. **Analyst and Planner (real Omega agents), with cluster-level
   exhaustion.** `agents/analyst.ts`: structured failure clusters, each
   with a stable named identity (not free text) written to the experiment
   history. `agents/planner.ts`: proposes one experiment from the
   allowed catalogue or a small named code change; every proposal passes
   a code-side validator that rejects a catalogue violation or a repeat;
   **(Answered)** the validator also counts, per named cluster, how many
   of the most recent experiments against it were rejected, and refuses a
   fourth proposal against an exhausted cluster, forcing the Planner to
   target a different cluster. Tests with a scripted fake model: an
   invalid/catalogue-violating proposal is rejected regardless of the
   agent's text; a repeat proposal is rejected; three rejected experiments
   against one cluster block a fourth against that same cluster while a
   proposal against a different cluster still passes.

7. **Tirion fixer, allow-list reviewer guard, and the manual smoke
   script.** `tirion/runner.ts` driving `tirion --prompt --format
   result-json --prompt-permission-mode fail-on-ask` in a `tirion worktree
   add` worktree on `exp/<id>`; exit 75 retried within the attempt;
   **(Answered)** a failed local-test or reviewer-rejected attempt is
   retried up to 2 more times inside the same experiment (new commits,
   same branch) before the experiment counts as a loss.
   `src/allowlist/diff-guard.ts` **(FIX 3)**: rejects any diff touching a
   path outside `vision/train/**`, `vision/augment/**`,
   `configs/experiments/**` — explicitly tested against `src/`,
   `.github/`, protected tests, `champion.json`, `data/split.json`,
   `vision/eval/**`, `vision/metrics/**`, and `sonar-project.properties`
   — running before the agent reviewer and before any training attempt is
   spent. `agents/reviewer.ts` then reads the (already allow-list-cleared)
   diff for a structured approve/reject verdict. Tests: an
   out-of-allow-list diff is rejected by code alone, no training attempt
   consumed, reviewer never invoked; a clean diff reaches the agent, which
   can still reject it, consuming one of the 2 in-experiment retries; a
   third consecutive failure (tests, reviewer, or allow-list) ends the
   experiment as a loss. After this milestone, add the manual
   `scripts/smoke-real-tirion.sh` (documented, run by hand, not in CI)
   running one real 2-epoch training and one real `tirion --prompt` call
   on a throwaway branch.

8. **Worktree-sourced execution, Judge, PR, and the quality gate.**
   **(FIX 2)** `steps/evaluator.ts`/`steps/trainer.ts` resolve the
   `vision/` path from the experiment's own worktree directory, never a
   fixed main-checkout path; a dedicated test modifies a distinguishing
   marker only inside one experiment's worktree copy of `vision/train/`
   and asserts that experiment's training/eval subprocess observes the
   marker while a parallel check against the main checkout does not,
   catching an implementation that silently shells out against the wrong
   tree. `steps/judge.ts` (code-decided, agent-narrated) compares
   challenger vs. the **current night champion** (not always the original
   `champion.json`) on val mAP50-95 by `CHAMPION_MARGIN_MAP50_95`. On a
   win: `git/branch-pr.ts` pushes the branch, opens/reuses the PR into
   `main`; `sonarqube/client.ts` waits for the scan of that exact commit,
   then calls `project_status({ pullRequest })` — missing/`NONE` is
   "unresolved," re-polled, never a pass, never consumes an attempt.
   Tests against fake git/`gh`/SonarQube: a PR already open for an
   experiment id is reused, not duplicated; `NONE`/missing never reads as
   a pass; a margin-violating "win" is rejected.

9. **Merge semantics, baseline, and Reporter.** **(FIX 1)** On a win with
   local tests, reviewer, and gate all passed: if `AUTO_MERGE=true` (the
   demo's run configuration; code default stays `false`), the PR merges
   into `main`, the night-champion record updates, and the **next**
   experiment's worktree branches from the new `main`; if
   `AUTO_MERGE=false`, the PR is left open and the next experiment still
   branches from the unchanged `main`/champion. **(FIX 5)** The baseline
   test-split score is computed exactly once, at setup, and stored in
   `champion.json`; every night's report compares the current champion's
   one test-split run to that stored baseline, never recomputing it.
   `agents/reporter.ts`: `runs/<night>/report.md` + `report.html` —
   experiments tried, kept/rejected and why, the val curve, the champion's
   test-split score vs. the stored baseline, example still-missed images,
   honest failures; the test split runs exactly once per night, enforced
   in code. Tests with a scripted fake model: merge-then-rebranch-from-
   new-main is exercised with a fake git remote across two consecutive
   experiments; a non-merging (`AUTO_MERGE=false`) run keeps branching
   from the same starting point across experiments; the report always
   reads the stored baseline, never a freshly computed one; every outcome
   category appears when present and is omitted when absent.

10. **Full-night orchestration.** Wire shift runner, per-experiment
    `mapStep` workflow, Evaluator → Analyst → Planner → Fixer → allow-list
    guard → Reviewer → Trainer (worktree-sourced) → Judge →
    merge-or-leave-open → Reporter into one run, enforcing
    `MAX_EXPERIMENTS_PER_NIGHT`/`MAX_TIRION_RUNS_PER_NIGHT` and the
    per-cluster exhaustion rule. Integration tests, all keyless/fake: a
    multi-round shift with an empty round (heartbeat observed); a
    `SIGKILL` mid-experiment-3-of-5 full-stack restart proving experiments
    1–2 and their git/PR/merge side effects aren't repeated, training
    resumes from its last epoch, and the night champion read back matches
    what had actually merged before the kill; per-night caps stopping new
    experiments/Tirion runs once hit while the shift keeps heartbeating
    until `SHIFT_HOURS` elapses; three cluster-exhausted rejections
    forcing a cluster switch mid-shift.

11. **LICENSE and README.** Replace `LICENSE` with AGPL-3.0. Update
    `README.md`: real "Running it" setup (every env var including
    `AUTO_MERGE`'s demo-vs-default distinction, `VISION_PYTHON`,
    `BUSI_ZIP_PATH`/`BUSI_XLSX_PATH`), BUSI-WHU CC BY 4.0 credit,
    research-demo/not-a-medical-device framing, the SonarQube Automatic
    Analysis prerequisite, a short note on the allow-list (what Tirion may
    and may not touch) and the merge-forward-on-win semantics used for the
    demo, a list of every AI tool used to build the project (Tirion as
    the main builder, plus Claude Code for research, setup, and review),
    and documentation of how to run the pull-the-plug (kill and resume)
    test.

## Open implementation defaults (stated rather than blocking)

Python packaging via `pyproject.toml` with `uv`; `pytest` + `pytest-cov`;
the HTML report as a small hand-written template; per-cluster exhaustion
counts the 3 most recent experiments *against that cluster specifically*
(not the 3 most recent experiments overall) — flagged here in case a
different window was intended, but proceeding with this reading since it
matches "3 experiments targeting the same failure cluster."

## Carry out in

Build — one cohesive TypeScript+Python project where later milestones'
code depends on interfaces (checkpoint stores, the split file, the
allow-list guard, the experiment workflow, the Tirion runner, the
SonarQube client) earlier milestones define, so the work is sequential;
per the stated work rule, Build runs one milestone at a time, tests and
commits after each with `Built-with: Tirion`, and stops for the user's
go-ahead before the next, never pushing until told to.
