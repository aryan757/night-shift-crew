# Night-Shift Vision Lab

[![SonarQube Quality gate](https://sonarcloud.io/api/project_badges/quality_gate?project=aryan757_night-shift-crew)](https://sonarcloud.io/summary/new_code?id=aryan757_night-shift-crew)
[![CI](https://img.shields.io/github/actions/workflow/status/aryan757/night-shift-crew/ci.yml?branch=main&label=CI)](https://github.com/aryan757/night-shift-crew/actions)
[![License: AGPL-3.0](https://img.shields.io/github/license/aryan757/night-shift-crew)](LICENSE)

> An autonomous agent crew that spends the night trying to make a breast-tumour
> detector better — and is honest in the morning about whether it managed to.

![Sample BUSI-WHU ultrasound frames with their ground-truth tumour boxes: green boxes mark benign tumours, red boxes mark malignant ones](docs/dataset-preview.png)

<sub>Sample frames from the **BUSI-WHU** ultrasound dataset with their
ground-truth tumour boxes — **green = benign**, **red = malignant**. This is the
labelled data the detector learns from and is scored against each night.</sub>

### At a glance

- **What it does** — every night, unattended, it tries to improve a YOLO
  breast-tumour detector on ultrasound images, one training experiment at a
  time, and keeps only changes that *genuinely* beat the current best model.
- **How it decides** — a crew of agents (built on **Omega**) diagnoses the
  detector's weakest point, **[Tirion](https://www.tirioncode.com/)** writes the
  experiment code inside an isolated git worktree, and a change merges into
  `main` **only** after local tests, an agent review, a code-only win/lose
  judge, **and** a passing **[SonarQube Cloud](https://www.sonarsource.com/products/sonarqube/cloud/)**
  quality gate (the green badge above).
- **Crash-proof** — kill it mid-run and restart; it resumes the same night from
  where it stopped (the "pull-the-plug" test).
- **Honest by design** — across the real demo nights nothing beat the baseline
  by the required margin, so, correctly, **nothing was merged**. The crew never
  ships a regression. (Full numbers in [Results](#results).)

A TypeScript (Omega) agent crew that, over one unattended night, improves a
YOLO breast-tumour detector trained on the BUSI-WHU ultrasound dataset.
Each night it diagnoses the detector's current failures, proposes and runs
exactly one training experiment at a time — via [Tirion](https://www.tirioncode.com/)
editing a small Python training package inside an isolated git worktree —
and keeps only genuine, validation-measured improvements that also pass
local tests, an agent code review, and the [SonarQube Cloud](https://www.sonarsource.com/products/sonarqube/cloud/)
quality gate, merging them into `main`. In the morning it writes a report
comparing the night's best model ("champion") against a baseline measured
once at setup. The whole run is crash-resumable: killing the process and
restarting it continues the same night instead of starting over.

> **Research demo, not a medical device.** Nothing this project produces is
> a diagnosis or a clinical recommendation.

## One night, one experiment at a time

```
 ┌─────────────┐   ┌─────────┐   ┌─────────┐   ┌──────────────┐
 │  Evaluator  │──▶│ Analyst │──▶│ Planner │──▶│ Tirion fixer │
 │ (val split) │   │ (agent) │   │ (agent) │   │ (worktree)   │
 └─────────────┘   └─────────┘   └─────────┘   └──────┬───────┘
                                                        ▼
                                              ┌─────────────────┐
                                              │ allow-list guard │
                                              └────────┬─────────┘
                                                        ▼
                                                ┌──────────────┐
                                                │   Reviewer   │
                                                │   (agent)    │
                                                └──────┬───────┘
                                                        ▼
                                                ┌──────────────┐
                                                │   Trainer    │
                                                │ (worktree)   │
                                                └──────┬───────┘
                                                        ▼
                                                ┌──────────────┐
                                                │    Judge     │
                                                │   (code)     │
                                                └──────┬───────┘
                                                        ▼
                                           ┌─────────────────────────┐
                                           │ PR + SonarQube gate      │
                                           └────────┬─────────────────┘
                                                     ▼
                                           ┌─────────────────────────┐
                                           │ merge into main, or      │
                                           │ leave the PR open        │
                                           └────────┬─────────────────┘
                                                     ▼
                                         (repeat until SHIFT_HOURS elapses)
                                                     ▼
                                              ┌─────────────┐
                                              │  Reporter   │
                                              │   (agent)   │
                                              └─────────────┘
```

If a step rejects the experiment (a failed local test, a rejected review, an
allow-list violation, or a losing Judge decision), the Fixer gets up to two
more retries inside the same experiment before it is recorded as a loss, and
the Planner moves on to the next one.

## How Tirion, Omega and SonarQube are each used

| Tool | Build time (writing this project) | Night time (running `npm run shift`) |
| --- | --- | --- |
| **Tirion** | Wrote essentially all of this project's TypeScript and Python code, under Claude Code's research, setup and review. | Runs as the **Fixer**: inside a `tirion worktree add` worktree, it edits only `vision/train/**`, `vision/augment/**` and `configs/experiments/**` to implement one Planner-chosen experiment, then commits. If Tirion is unavailable (quota/usage-limit, or the per-night cap is hit) a no-Tirion fallback writes the experiment's settings directly, with no model call. |
| **Omega** ([`@future-agi/omega-*`](https://github.com/future-agi/omega)) | The agent/workflow framework this whole crew, and its own keyless tests, are built on. | Runs the real Analyst, Planner, Reviewer and Reporter `agentStep`s on `OMEGA_MODEL`, and the shift/experiment `mapStep` workflow with its checkpoint-based resume. |
| **SonarQube Cloud** | Scans this repo's own code on every push/PR (`.github/workflows/ci.yml`); fixing its findings was Milestone 1's original project seed. | After a winning experiment's PR is pushed, the night waits for SonarQube to scan that exact commit, then reads its pull-request quality gate (`project_status({ pullRequest })`); a missing/`NONE`/unresolved result is never read as a pass, and a merge never happens without `OK`. |

## Setup

### Requirements

- Node.js `>= 22.18.0`.
- A Python 3.12 virtualenv with `ultralytics` and its dependencies installed
  (this project's own `vision/` package is run as a plain script directory
  from inside that venv, never pip-installed).
- `gh` (the GitHub CLI), logged in (`gh auth status`) against the repo you
  will push branches and PRs to.
- `git`.
- [`tirion`](https://www.tirioncode.com/) installed and configured
  (`tirion auth`), unless you only intend to run the no-Tirion fallback.
- A SonarQube Cloud project for this repo
  (`sonar-project.properties`'s `sonar.projectKey`), with **Automatic
  Analysis off**: this repo's own CI (`.github/workflows/ci.yml`) runs the
  scan on every push to `main` and every pull request into `main`, using a
  `SONAR_TOKEN` repository secret. The night then reads the quality-gate
  result CI produced for that pull request — it never triggers a scan itself.

### Environment variables

Copy `.env.example` to `.env` and fill in what you need; every value is read
lazily, so a command that doesn't touch a given integration runs fine
without it set.

`.env` is git-ignored and never committed. `npm run shift` and
`npm run setup-baseline` load it automatically via Node's built-in
`--env-file-if-exists=.env` (Node ≥22.9); a real environment variable
already set still wins over anything `.env` sets. Nothing in this project
ever prints or logs `.env`'s contents.

- **Omega agents** — `OMEGA_MODEL`, a `provider:model` string (e.g.
  `anthropic:claude-opus-5-5` or `openai:gpt-4o-mini`). Omega's own
  `createProviderFromModel` reads the matching vendor API key straight from
  the environment/`.env` following its own vendor-prefix convention:
  `anthropic:`/`claude:` → `ANTHROPIC_API_KEY`, `openai:` →
  `OPENAI_API_KEY`, and so on for every other vendor it supports. A startup
  check verifies both are set before anything else runs.
- **Tirion** — `TIRION_BUILD_BASE_MODEL` (optional, passed through as
  `--build-base-model`; leave unset to use Tirion's own configured
  provider).
- **Absolute executable paths** (`src/config/bins.ts`) — `GIT_BIN`,
  `GH_BIN`, `TIRION_BIN` (each has a sensible macOS/Linux default; a startup
  check requires every one to resolve to an absolute, existing, executable
  path, never a bare name the OS's `PATH` could hijack), and
  `VISION_PYTHON`, the venv interpreter above — has no default, must be set.
- **Dataset** — `BUSI_ZIP_PATH`, `BUSI_XLSX_PATH`: local paths to BUSI-WHU's
  zip and patient-info spreadsheet, kept outside this repo. `VISION_DATA_DIR`
  (the converted YOLO dataset) and `VISION_WORK_DIR` (training/eval
  artifacts and weights, git-ignored) — both required, and both checked to
  exist by `npm run shift`'s startup check.
- **SonarQube** — `SONARQUBE_URL` (default `https://sonarcloud.io`),
  `SONARQUBE_PROJECT_KEY`. The night needs **no SonarQube token**: this
  project is public on SonarQube Cloud, and the night reads a pull request's
  quality gate through SonarQube's public, read-only Web API.
- **GitHub** — nothing to set. The night pushes branches and opens/merges
  PRs through `gh`'s own login (`gh auth status`), never a `GITHUB_TOKEN`.
- **Shift/attempt limits** — `SHIFT_HOURS` (default `6.5`),
  `EPOCHS_OVERRIDE` (rehearsal mode only, see below),
  `EXPERIMENT_TIME_LIMIT_MINUTES`, `MAX_EXPERIMENTS_PER_NIGHT` (default
  `20`), `MAX_TIRION_RUNS_PER_NIGHT` (default `12` — Tirion spends your
  Claude plan quota; once hit, the night switches to the no-Tirion
  fallback rather than stopping), `CHAMPION_MARGIN_MAP50_95` (a startup
  check requires this to exceed the measured noise floor in
  `champion.json`).
- **`AUTO_MERGE`** — the code's own default is **`false`** (a winning PR is
  left open for a human); the **demo run configuration sets it to `true`
  explicitly** so a winning experiment's PR merges into `main`
  automatically and the next experiment branches from the new `main`.
  Setting it is a deliberate, run-specific opt-in, never the shipped
  default.
- **Storage** — `RUN_STORE_PATH` (default `./runs`; each night gets its own
  `runs/<night>/` subfolder — `shift.log`, `report.md`, `report.html` —
  never auto-committed; commit `runs/` by hand in the morning),
  `NSV_NIGHT_ID` (optional, names a specific night's folder).

See `.env.example` for the exact, currently-accurate list with inline
comments.

### Prepare the dataset

```bash
source /path/to/your/venv/bin/activate   # the VISION_PYTHON venv
cd vision
python -m dataprep.prepare \
  --zip-path "$BUSI_ZIP_PATH" --xlsx-path "$BUSI_XLSX_PATH" \
  --data-dir "$VISION_DATA_DIR"
```

This checksum-verifies both input files, converts every mask to YOLO boxes,
and writes the committed, patient-stratified `data/split.json`.

### Measure the baseline, once

```bash
npm run setup-baseline
```

Trains the baseline configuration, evaluates it on val and once on test,
measures the train-to-train noise floor (two seeds), and writes
`champion.json` with the baseline's scores, the measured noise, and
`CHAMPION_MARGIN_MAP50_95` — failing loudly if the margin doesn't exceed the
noise.

### Rehearse before the real night

```bash
SHIFT_HOURS=0.25 EPOCHS_OVERRIDE=1 npm run shift
```

A short, real run (no fakes) that finishes in minutes: `EPOCHS_OVERRIDE`
overrides every experiment's own epoch count, and `SHIFT_HOURS=0.25` ends
the shift quickly. Use this to confirm your `.env`, venv, `gh` login and
Tirion setup all actually work before committing to a full night.

### Run the real night

```bash
caffeinate -ims npm run shift
```

Keep the Mac plugged in with its lid open, or `caffeinate`'s own sleep
prevention won't help once the lid closes. The shift logs a timestamped
line per step, plus a heartbeat every 5 minutes (including during idle
waits and backoffs), to `runs/<night>/shift.log` — never a secret or API
key. It repeats one experiment at a time until `SHIFT_HOURS` has elapsed (or
`MAX_EXPERIMENTS_PER_NIGHT` is hit, in which case it keeps heartbeating
until `SHIFT_HOURS` anyway), then runs the Reporter.

## The pull-the-plug test

Kill the process at any point during a real run (`Ctrl-C`, or a harsher
`kill -9` on its PID) and run `npm run shift` again. You should see:

- the same shift start time in `runs/<night>/shift.log` (a "shift resumed"
  line, not a second "shift started" line);
- no duplicated PR or merge for an experiment that had already finished
  before the kill;
- a killed-mid-training experiment resuming from its own `last.pt` via
  Ultralytics' `resume=True`, not starting over;
- the correct current night champion (not the night's original starting
  champion) read back from disk.

This is exercised automatically, with fakes, in
`test/shift/orchestrator.test.ts` and `test/shift/kill.test.ts` (a real
`SIGKILL` sent to a real subprocess mid-experiment).

## Fairness and safety

- The train/val/test split is **patient-level** (`data/split.json`,
  70/15/15, seed 42): no patient's images appear in two splits.
- Every experiment is compared only on the **validation** split; the
  **test** split runs exactly **once per night**, by the Reporter, for the
  final champion only — enforced in code
  (`agents/reporter.ts`'s `runChampionTestSplitOnce`).
- A challenger must beat the current champion's val mAP50-95 by
  `CHAMPION_MARGIN_MAP50_95`, which a startup check requires to exceed the
  **measured train-to-train noise floor** (`vision/scripts/measure_noise.py`,
  two different seeds) — so a win can't just be noise.
- Tirion's diff may touch **only** an allow-list of paths — `vision/train/**`,
  `vision/augment/**`, `configs/experiments/**` — checked in code
  (`src/allowlist/diff-guard.ts`) before any training attempt is spent and
  before the agent Reviewer is even asked; every other path, including this
  project's own `src/`, tests, `champion.json`, `data/split.json`, and
  evaluation/metric code, is explicitly rejected.
- The win/lose decision (the **Judge**) is entirely code
  (`src/steps/judge.ts`); an agent only narrates the result in the report.
- **Nothing merges** into `main` without local tests passing, the agent
  Reviewer approving, the Judge deciding a win, **and** that exact commit's
  SonarQube pull-request quality gate reading `OK` — a missing, `NONE`, or
  not-yet-analysed gate result is always treated as unresolved, never a
  pass.

## Results

Across the demo nights (`runs/`), the crew ran unattended, end to end, and
explored the catalogue — image size, augmentation (mosaic, mixup,
copy-paste, flip, geometry, HSV-value), loss weights, optimizer/learning
rate, and longer training. Every experiment was trained and judged on the
held-out **validation** split against the baseline (val mAP50-95 **0.579**).
None beat it by the required `CHAMPION_MARGIN_MAP50_95` margin — the best
challenger reached **0.562** — so, by design, **nothing was merged**: the
baseline's 30-epoch configuration proved robust for this dataset and compute
budget. The runs are fully deterministic (fixed seeds), so the same
experiment reproduces the same score to the bit.

This is the honest outcome of real runs, not a tuned demo. The crew's job is
to keep only genuine, noise-beating improvements, and when there are none it
correctly keeps none — it never merges a regression. See each night's
`runs/<night>/report.md` (and the matching `report.html`) for the
per-experiment detail: experiments tried, why each was rejected, and the
baseline's test-split score.

## Dataset credit

This project trains on **BUSI_WHU: Breast Cancer Ultrasound Image Dataset**
(version 3), by Jin Huang, Jingwen Zhang, Yimin Zhang, Xiaoxiao Li, Xiao Ma,
Jingwen Deng, Hui Shen, Du Wang, Liye Mei and Cheng Lei. Mendeley Data,
[DOI 10.17632/k6cpmwybk3.3](https://data.mendeley.com/datasets/k6cpmwybk3),
licensed **CC BY 4.0**.

The dataset itself is **not included in this repository**; set
`BUSI_ZIP_PATH`/`BUSI_XLSX_PATH` to your own local copy. This project makes
changes to the original data before training on it: `vision/dataprep`
converts each tumour mask to YOLO detection boxes and creates a committed,
patient-level train/val/test split (`data/split.json`) — neither is part of
the original dataset.

## AI tools used to build this project

- **Tirion** — the main builder: wrote essentially all of this project's
  TypeScript and Python code, milestone by milestone, and is also the
  **Fixer** this project runs every night.
- **Claude Code** — research, environment setup, prompt and plan writing,
  code review, and real (not automated) manual checks: short real YOLO
  training and evaluation runs, and kill-and-restart tests of the shift
  runner.

## License

[AGPL-3.0-only](LICENSE) — this project depends on
[Ultralytics YOLO](https://github.com/ultralytics/ultralytics) at runtime
(`vision/train`, `vision/eval`), which is itself licensed AGPL-3.0; this
project's own license follows.
