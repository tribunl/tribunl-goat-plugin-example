import assert from "node:assert/strict";
import test from "node:test";

import { PluginBase, createTool } from "@goat-sdk/core";
import { z } from "zod";
import { TribunlClient } from "@tribunl/sdk";
import { tribunl } from "../src/index.mjs";

// Mock bridge: free reads plus a judged verdict. No account, no
// spend, no signing. judgedAt is 49h ago so the 48h appeal window
// has closed and a complete verdict is final.
function mockBridge(verdict = "complete") {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), method: init?.method ?? "GET" });
    const reply = (json) => ({ status: 200, text: async () => JSON.stringify(json) });
    if (String(url).includes("/precedent")) {
      return reply({ verdicts: [{ verdict: "reject", reason: "claims uncited" }] });
    }
    if (String(url).includes("/reputation")) {
      return reply({ agentId: "estate:vault:007", verdicts: 3, complete: 2, reject: 1 });
    }
    if ((init?.method ?? "GET") === "POST") return reply({ result: { task: { id: "task-1" } } });
    return reply({
      id: "task-1",
      status: { state: "TASK_STATE_COMPLETED" },
      artifacts: [
        { name: "tribunl-verdict-text", parts: [{ text: `${verdict}: summary` }] },
        { name: "tribunl-verdict-data", parts: [{ data: {
          verdict,
          leaf: "0x" + "ab".repeat(32),
          rubricVersion: "core@1.0.0",
          receiptUrl: "https://thetribunl.com/verdicts/task-1",
          tvfSigner: "0x2e00640fb3a1bef2a12dbe6c77a995178c782f43",
          evidenceBundle: {
            jobId: 9000000011, verdict,
            evidenceHash: "0x" + "11".repeat(32),
            evaluator: "0xEE06d152480b1D5A99047E803018F0B4B8ccd1d1",
            judgedAt: new Date(Date.now() - 49 * 3600 * 1000).toISOString(),
            checks: [{ id: "claims-cited", result: verdict === "complete" ? "pass" : "fail", detail: "ok" }],
          },
        } }] },
      ],
    });
  };
  return { fetchImpl, calls };
}

function makePlugin(overrides = {}) {
  const bridge = mockBridge(overrides.verdict ?? "complete");
  const plugin = tribunl({
    PluginBase, createTool, z,
    client: new TribunlClient({ apiKey: "test-key", fetch: bridge.fetchImpl }),
    ...overrides.options,
  });
  return { plugin, bridge };
}

const toolByName = (plugin, name) => {
  const tool = plugin.getTools({}).find((t) => t.name === name);
  assert.ok(tool, `tool ${name} registered`);
  return tool;
};

const job = {
  brief: "Research memo", deliverable: "Memo text", jobValueUsd: 500,
  checklist: "core-research", idempotencyKey: "goat-job-1",
};

test("plugin shape: PluginBase instance, chain-agnostic, four tools with release", () => {
  const { plugin } = makePlugin({ options: { release: async () => {}, maxJobValueUsd: 500 } });
  assert.ok(plugin instanceof PluginBase);
  assert.equal(plugin.name, "tribunl");
  assert.equal(plugin.supportsChain({ type: "evm" }), true);
  assert.equal(plugin.supportsChain({ type: "solana" }), true);
  assert.deepEqual(
    plugin.getTools({}).map((t) => t.name),
    ["tribunl_precedent_check", "tribunl_reputation", "tribunl_evaluate", "tribunl_pay_on_complete"],
  );
});

test("pay gate tool is not registered without a developer release callback", () => {
  const { plugin } = makePlugin();
  assert.deepEqual(
    plugin.getTools({}).map((t) => t.name),
    ["tribunl_precedent_check", "tribunl_reputation", "tribunl_evaluate"],
  );
  assert.throws(() => tribunl({ PluginBase, createTool, z, release: async () => {} }));
  assert.throws(() => tribunl({}));
});

test("precedent and reputation tools are free reads", async () => {
  const { plugin, bridge } = makePlugin();
  const precedent = await toolByName(plugin, "tribunl_precedent_check")
    .execute({ outcome: "reject", rubric: "core", limit: 5 });
  assert.equal(precedent.verdicts[0].verdict, "reject");
  const reputation = await toolByName(plugin, "tribunl_reputation")
    .execute({ agentId: "estate:vault:007" });
  assert.equal(reputation.complete, 2);
  assert.ok(bridge.calls.every((c) => c.method === "GET"));
});

test("evaluate tool returns the verdict and moves no money", async () => {
  const { plugin } = makePlugin();
  const result = await toolByName(plugin, "tribunl_evaluate").execute(job);
  assert.equal(result.verdict, "complete");
});

test("pay gate releases exactly once on final complete, duplicate does not re-release", async () => {
  let releases = 0;
  const { plugin } = makePlugin({
    options: { release: async () => { releases += 1; }, maxJobValueUsd: 500 },
  });
  const gate = toolByName(plugin, "tribunl_pay_on_complete");
  const first = await gate.execute(job);
  assert.equal(first.state, "released");
  assert.equal(first.receipt.rail, "goat");
  const second = await gate.execute(job);
  assert.equal(second.state, "released");
  assert.equal(releases, 1);
});

test("pay gate holds on reject and releases nothing", async () => {
  let releases = 0;
  const { plugin } = makePlugin({
    verdict: "reject",
    options: { release: async () => { releases += 1; }, maxJobValueUsd: 500 },
  });
  const result = await toolByName(plugin, "tribunl_pay_on_complete").execute(job);
  assert.equal(result.state, "held");
  assert.equal(releases, 0);
});

test("pay gate refuses over the developer cap before judging", async () => {
  let releases = 0;
  const { plugin, bridge } = makePlugin({
    options: { release: async () => { releases += 1; }, maxJobValueUsd: 100 },
  });
  const result = await toolByName(plugin, "tribunl_pay_on_complete").execute(job);
  assert.equal(result.state, "held");
  assert.match(result.reason, /exceeds developer cap/);
  assert.equal(releases, 0);
  assert.equal(bridge.calls.length, 0);
});

test("tool parameters validate through the zod schema", () => {
  const { plugin } = makePlugin({ options: { release: async () => {}, maxJobValueUsd: 500 } });
  const gate = toolByName(plugin, "tribunl_pay_on_complete");
  assert.equal(gate.parameters.safeParse(job).success, true);
  assert.equal(gate.parameters.safeParse({ brief: "x" }).success, false);
  // Release, cap, and finality are not tool parameters.
  const shape = Object.keys(gate.parameters.shape);
  assert.ok(!shape.includes("release"));
  assert.ok(!shape.includes("maxJobValueUsd"));
  assert.ok(!shape.includes("finality"));
});
