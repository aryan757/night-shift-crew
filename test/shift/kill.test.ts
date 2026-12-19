import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";

// A real OS-level SIGKILL test: this spawns src/shift/cli.ts as a genuine child process, kills it
// with a real SIGKILL while experiment 3 of 5 is genuinely in flight (not a thrown exception), then
// spawns a fresh process against the same on-disk state and proves the shift resumes correctly.

const PROJECT_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CLI_PATH = join(PROJECT_ROOT, "src", "shift", "cli.ts");

const ITEMS = [
  { experimentId: "exp-1", score: 1 },
  { experimentId: "exp-2", score: 2 },
  { experimentId: "exp-3", score: 3 },
  { experimentId: "exp-4", score: 4 },
  { experimentId: "exp-5", score: 5 }
];

interface Paths {
  readonly shiftStorePath: string;
  readonly experimentStorePath: string;
  readonly workflowCheckpointPath: string;
  readonly childCheckpointsPath: string;
  readonly resultPath: string;
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function readExperimentStore(path: string): Record<string, Record<string, { attempts: number; done: boolean }>> {
  if (!existsSync(path)) return {};
  return readJson(path) as Record<string, Record<string, { attempts: number; done: boolean }>>;
}

function attemptsOf(path: string, experimentId: string, step: string): number {
  return readExperimentStore(path)[experimentId]?.[step]?.attempts ?? 0;
}

async function waitFor(check: () => boolean, timeoutMs: number, description: string): Promise<void> {
  const startedAt = Date.now();
  while (!check()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`timed out after ${timeoutMs}ms waiting for: ${description}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function spawnCli(paths: Paths, extraEnv: Record<string, string> = {}) {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", CLI_PATH],
    {
      cwd: PROJECT_ROOT,
      env: {
        ...process.env,
        NSV_SHIFT_STORE_PATH: paths.shiftStorePath,
        NSV_EXPERIMENT_STORE_PATH: paths.experimentStorePath,
        NSV_WORKFLOW_CHECKPOINT_PATH: paths.workflowCheckpointPath,
        NSV_CHILD_CHECKPOINTS_PATH: paths.childCheckpointsPath,
        NSV_RESULT_PATH: paths.resultPath,
        NSV_ITEMS_JSON: JSON.stringify(ITEMS),
        ...extraEnv
      },
      stdio: "ignore"
    }
  );
  return child;
}

function waitForExit(child: ReturnType<typeof spawn>): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
}

let dir: string;

after(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test(
  "a real SIGKILL mid-experiment-3-of-5, then a restart, resumes correctly",
  { timeout: 30_000 },
  async () => {
    dir = mkdtempSync(join(tmpdir(), "nsv-kill-test-"));
    const paths: Paths = {
      shiftStorePath: join(dir, "shift-state.json"),
      experimentStorePath: join(dir, "experiment-store.json"),
      workflowCheckpointPath: join(dir, "workflow-checkpoint.json"),
      childCheckpointsPath: join(dir, "child-checkpoints.json"),
      resultPath: join(dir, "result.json")
    };

    const child1 = spawnCli(paths, {
      NSV_KILL_TEST_DELAY_EXPERIMENT_ID: "exp-3",
      NSV_KILL_TEST_DELAY_MS: "1500"
    });

    // exp-3's evaluate step records its first attempt immediately on entry, before the delay
    // begins; once that is on disk, the process is genuinely sleeping inside experiment 3 of 5.
    await waitFor(
      () => attemptsOf(paths.experimentStorePath, "exp-3", "evaluate") >= 1,
      15_000,
      "experiment 3's evaluate step to start"
    );

    const exit1 = await (async () => {
      const exited = waitForExit(child1);
      child1.kill("SIGKILL");
      return exited;
    })();
    assert.equal(exit1.signal, "SIGKILL");

    // Right after the kill: experiments 1 and 2 had already fully finished (train, evaluate,
    // merge) before experiment 3 ever started, since maxConcurrency is 1. The night champion
    // the merge steps wrote must already reflect experiment 2 (score 2 beats experiment 1's 1),
    // surviving the kill on disk.
    const stateAfterKill = readJson(paths.shiftStorePath) as {
      roundNumber: number;
      shiftStartedAt: string;
      nightChampion: { experimentId: string; score: number } | null;
    };
    assert.equal(stateAfterKill.roundNumber, 0, "the round has not finished yet");
    assert.equal(stateAfterKill.nightChampion?.experimentId, "exp-2");
    assert.equal(stateAfterKill.nightChampion?.score, 2);
    assert.equal(attemptsOf(paths.experimentStorePath, "exp-1", "train"), 1);
    assert.equal(attemptsOf(paths.experimentStorePath, "exp-1", "evaluate"), 1);
    assert.equal(attemptsOf(paths.experimentStorePath, "exp-1", "merge"), 1);
    assert.equal(attemptsOf(paths.experimentStorePath, "exp-2", "train"), 1);
    assert.equal(attemptsOf(paths.experimentStorePath, "exp-2", "evaluate"), 1);
    assert.equal(attemptsOf(paths.experimentStorePath, "exp-2", "merge"), 1);
    assert.equal(attemptsOf(paths.experimentStorePath, "exp-3", "train"), 1);
    assert.equal(attemptsOf(paths.experimentStorePath, "exp-4", "train"), 0, "experiment 4 never started");

    // Restart: a fresh process, no artificial delay this time, reading the same on-disk state.
    const child2 = spawnCli(paths);
    const exit2 = await waitForExit(child2);
    assert.equal(exit2.code, 0);

    const result = readJson(paths.resultPath) as {
      status: string;
      output: Array<{ experimentId: string; merged: boolean }>;
      shiftState: { roundNumber: number; shiftStartedAt: string; nightChampion: { experimentId: string } | null };
    };
    assert.equal(result.status, "succeeded");
    assert.deepEqual(
      result.output.map((entry) => entry.experimentId),
      ["exp-1", "exp-2", "exp-3", "exp-4", "exp-5"]
    );
    assert.ok(result.output.every((entry) => entry.merged === true));

    // The shift kept the same start time across the kill and restart, and the round that was
    // interrupted finished, advancing the round counter by exactly one (not starting a new shift
    // and not finishing the round twice).
    assert.equal(result.shiftState.shiftStartedAt, stateAfterKill.shiftStartedAt);
    assert.equal(result.shiftState.roundNumber, 1);
    assert.equal(result.shiftState.nightChampion?.experimentId, "exp-5");

    // Experiments 1 and 2, already fully succeeded map items before the kill, were never re-run at
    // all after the restart: Omega's own map-step resume skips a succeeded item entirely.
    assert.equal(attemptsOf(paths.experimentStorePath, "exp-1", "train"), 1);
    assert.equal(attemptsOf(paths.experimentStorePath, "exp-1", "evaluate"), 1);
    assert.equal(attemptsOf(paths.experimentStorePath, "exp-1", "merge"), 1);
    assert.equal(attemptsOf(paths.experimentStorePath, "exp-2", "train"), 1);
    assert.equal(attemptsOf(paths.experimentStorePath, "exp-2", "evaluate"), 1);
    assert.equal(attemptsOf(paths.experimentStorePath, "exp-2", "merge"), 1);

    // Experiment 3, killed mid-evaluate, resumes: its train step (already completed inside its own
    // child workflow before the kill) does not re-run, but its evaluate step, which had not
    // finished, runs again from scratch (no durable tool journal is configured) and this time
    // completes; its merge then runs exactly once.
    assert.equal(attemptsOf(paths.experimentStorePath, "exp-3", "train"), 1);
    assert.equal(attemptsOf(paths.experimentStorePath, "exp-3", "evaluate"), 2);
    assert.equal(attemptsOf(paths.experimentStorePath, "exp-3", "merge"), 1);

    // Experiments 4 and 5, never started before the kill, each run exactly once after the restart.
    for (const experimentId of ["exp-4", "exp-5"]) {
      assert.equal(attemptsOf(paths.experimentStorePath, experimentId, "train"), 1);
      assert.equal(attemptsOf(paths.experimentStorePath, experimentId, "evaluate"), 1);
      assert.equal(attemptsOf(paths.experimentStorePath, experimentId, "merge"), 1);
    }
  }
);
