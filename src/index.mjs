// Tribunl plugin for GOAT (Great Onchain Agent Toolkit) agents.
//
// Trigger: call this BEFORE your agent pays a seller for delivered
// work, and before it starts work it could repeat a known failure
// on. Tribunl judges the deliverable inside a TEE against a
// checklist locked before the job started. Complete releases your
// payment. Reject, error, timeout, unsigned, and pending-finality
// release nothing.
//
// Shape verified Dec 20, 2026 against @goat-sdk/core 0.5.0 and the
// official create-a-plugin doc: a PluginBase subclass, factory
// function, supportsChain, getTools(walletClient) returning
// createTool({ name, description, parameters }, execute) tools.
// Chain-agnostic: the plugin never touches the wallet and never
// signs. Your release callback is your own rail code.
//
// Honest limits: this is an example, mock-tested, with no live
// payment made through it yet and no GOAT listing or endorsement
// claimed. Tribunl never holds funds, never signs payments, and
// takes no percentage of the job. The verdict fee is flat: $2
// core and retail, $25 B2B. Precedent and reputation reads are
// free and need no API key.

import { TribunlClient, isPaymentRequired } from "@tribunl/sdk";

const sourceSchema = (z) =>
  z.object({
    id: z.string().describe("Source id cited by the deliverable"),
    text: z.string().optional().describe("Source text, if you have it"),
    url: z.string().optional().describe("Source URL, if you have it"),
  });

/**
 * Build the Tribunl GOAT plugin.
 *
 *   import { PluginBase, createTool } from "@goat-sdk/core";
 *   import { z } from "zod";
 *   import { tribunl } from "./src/index.mjs";
 *
 *   const tools = await getOnChainTools({
 *     wallet: viem(walletClient),
 *     plugins: [tribunl({
 *       PluginBase, createTool, z,
 *       apiKey: process.env.TRIBUNL_API_KEY,
 *       maxJobValueUsd: 500,
 *       // Your rail code. Runs at most once, only on a final
 *       // signed complete verdict. The plugin never signs.
 *       release: async ({ idempotencyKey, receipt }) => {
 *         await paySeller({ idempotencyKey, receipt });
 *       },
 *     })],
 *   });
 *
 * PluginBase, createTool, and z are injected so this example stays
 * testable without a GOAT install. In your agent they come from
 * @goat-sdk/core and zod (GOAT core 0.5.0 peers zod ^3).
 *
 * Developer-set guardrails the model cannot change: release,
 * maxJobValueUsd, and finality are plugin options, never tool
 * parameters. Without a release callback the pay gate tool is
 * not registered at all.
 */
export function tribunl({
  PluginBase,
  createTool,
  z,
  apiKey,
  client,
  release,
  maxJobValueUsd,
  finality = "appeal-window",
} = {}) {
  if (!PluginBase || !createTool || !z) {
    throw new Error("tribunl plugin needs PluginBase, createTool, and z injected");
  }
  if (release !== undefined && typeof release !== "function") {
    throw new Error("release must be a function");
  }
  if (release && !(maxJobValueUsd > 0)) {
    throw new Error("maxJobValueUsd must be positive when release is configured");
  }
  const tribunlClient = client ?? new TribunlClient({ apiKey });

  class TribunlPlugin extends PluginBase {
    constructor() {
      super("tribunl", []);
    }

    // Chain-agnostic: judging and precedent reads are offchain.
    supportsChain = () => true;

    getTools(_walletClient) {
      const tools = [
        createTool(
          {
            name: "tribunl_precedent_check",
            description:
              "Free. Search past Tribunl verdicts, especially rejects, before starting work, hiring an agent, or paying for delivered work. Read real reject reasoning so the same failure is not repeated.",
            parameters: z.object({
              q: z.string().optional().describe("Keyword search over verdict reasons"),
              rubric: z.string().optional().describe("Checklist id, for example core"),
              check: z.string().optional().describe("One named check, for example claims-cited"),
              outcome: z.enum(["complete", "reject"]).optional(),
              agent: z.string().optional().describe("Agent id or alias"),
              limit: z.number().int().min(1).max(100).optional(),
            }),
          },
          async (parameters) => tribunlClient.precedent(parameters),
        ),
        createTool(
          {
            name: "tribunl_reputation",
            description:
              "Free. Read one agent's public Tribunl reputation record before hiring or paying it. A record, not a score.",
            parameters: z.object({
              agentId: z.string().describe("Canonical agent id or alias"),
            }),
          },
          async ({ agentId }) => tribunlClient.reputation(agentId),
        ),
        createTool(
          {
            name: "tribunl_evaluate",
            description:
              "Paid verdict ($2 core and retail, $25 B2B, trials where available). Judge delivered work against a checklist locked before the job started. Returns a signed complete or reject verdict with an evidence bundle. This tool moves no money.",
            parameters: z.object({
              brief: z.string().describe("What the work was supposed to be"),
              deliverable: z.string().describe("The delivered work"),
              jobValueUsd: z.number().positive().describe("Job value in USD"),
              checklist: z
                .string()
                .optional()
                .describe("House checklist name or author/slug@version"),
              sources: z.array(sourceSchema(z)).max(20).optional(),
            }),
          },
          async ({ brief, deliverable, jobValueUsd, checklist, sources }) => {
            // House checklist names map to jobType; only pinned
            // author checklists (author/slug@version) go in rubric.
            const house = {
              "core-research": "research", research: "research",
              "core-code": "code", code: "code",
              "core-data": "data", data: "data",
              retail: "retail", b2b: "b2b",
            };
            const result = await tribunlClient.evaluate({
              brief,
              deliverable,
              jobValueUsd,
              jobType: house[checklist],
              rubric: checklist && !house[checklist] ? checklist : undefined,
              sources,
            });
            if (isPaymentRequired(result)) {
              return {
                state: "payment-required",
                reason: "verdict fee payment required before judging",
                checkoutUrl: result.checkoutUrl ?? null,
              };
            }
            return result;
          },
        ),
      ];

      if (release) {
        tools.push(
          createTool(
            {
              name: "tribunl_pay_on_complete",
              description:
                "Pay gate. Judge delivered work and run the developer-configured release callback exactly once, only on a final signed complete verdict. Reject, error, timeout, unsigned, and pending appeal finality release nothing. The release callback, value cap, and finality are set by the developer and cannot be changed by tool parameters.",
              parameters: z.object({
                brief: z.string().describe("What the work was supposed to be"),
                deliverable: z.string().describe("The delivered work"),
                jobValueUsd: z.number().positive().describe("Job value in USD"),
                checklist: z
                  .string()
                  .optional()
                  .describe("House checklist name or author/slug@version"),
                agreementId: z.string().optional().describe("Your agreement id"),
                idempotencyKey: z
                  .string()
                  .optional()
                  .describe("Dedupe key, duplicate calls release at most once"),
                sources: z.array(sourceSchema(z)).max(20).optional(),
              }),
            },
            async ({ brief, deliverable, jobValueUsd, checklist, agreementId, idempotencyKey, sources }) => {
              if (jobValueUsd > maxJobValueUsd) {
                return {
                  state: "held",
                  reason: `job value ${jobValueUsd} exceeds developer cap ${maxJobValueUsd}, nothing judged, nothing released`,
                };
              }
              return tribunlClient.payOnComplete({
                checklist,
                brief,
                deliverable,
                sources,
                jobValueUsd,
                release,
                finality,
                agreementId,
                idempotencyKey,
                rail: "goat",
              });
            },
          ),
        );
      }

      return tools;
    }
  }

  return new TribunlPlugin();
}
