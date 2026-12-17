import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agentStep,
  defineWorkflow,
  inputStep,
  mapStep,
  outputStep,
  tool,
  toolStep
} from "@future-agi/omega-core";
import { scriptedModel } from "@future-agi/omega-core/testing";

// Milestone 1 acceptance: confirm the renamed package (@future-agi/omega-core
// instead of the cookbook's own workspace name @omega/core) exposes the API
// surface every later milestone depends on, and that a workflow with an
// agentStep runs with no API key via a scripted fake model.

test("the renamed package exposes the workflow builders this project uses", () => {
  for (const builder of [defineWorkflow, inputStep, outputStep, agentStep, toolStep, mapStep, tool]) {
    assert.equal(typeof builder, "function");
  }
  assert.equal(typeof AgentWorkflowRunner, "function");
  assert.equal(typeof OmegaRuntime, "function");
  assert.equal(typeof ProviderRegistry, "function");
  assert.equal(typeof ToolRegistry, "function");
});

test("a workflow with an agentStep runs end to end with no API key, via a scripted model", async () => {
  const model = scriptedModel({
    id: "test-scripted-model",
    turns: [{ content: "ranked: none yet" }]
  });

  const rankerSpec = {
    id: "ranker",
    name: "Ranker",
    instructions: "Rank the input issues.",
    model: model.id,
    tools: []
  };

  const workflow = defineWorkflow({
    id: "smoke-workflow",
    name: "Smoke workflow",
    steps: [
      inputStep(),
      agentStep("ranker", rankerSpec),
      outputStep("final", { inputFrom: "nodes.ranker.content" })
    ]
  }).workflow;

  const runtime = new OmegaRuntime({ tools: new ToolRegistry(), providers: new ProviderRegistry().register(model) });
  const runner = new AgentWorkflowRunner({ runtime, agents: [rankerSpec], onEvent: () => {} });

  const run = await runner.run(workflow, { input: { issues: [] } });

  assert.equal(run.status, "succeeded");
  assert.equal(run.output, "ranked: none yet");
});
