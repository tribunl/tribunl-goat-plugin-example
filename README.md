# Pay on Complete with GOAT

Your agent said it is done. Is it?

Add Tribunl tools to your GOAT agent so it checks Precedent
before starting, reads reputation before hiring, and pays a
seller only on a final signed complete verdict. The deliverable
is judged inside a TEE against a checklist locked before the job
started. Complete releases your payment. Reject holds it.

## Install

```bash
npm install @tribunl/sdk @goat-sdk/core zod
```

GOAT core 0.5.0 peers zod ^3, so install a zod 3 release.

## Wire the plugin

```js
import { PluginBase, createTool } from "@goat-sdk/core";
import { getOnChainTools } from "@goat-sdk/adapter-vercel-ai";
import { viem } from "@goat-sdk/wallet-viem";
import { z } from "zod";
import { tribunl } from "./src/index.mjs";

const tools = await getOnChainTools({
  wallet: viem(walletClient), // your GOAT wallet provider
  plugins: [
    tribunl({
      PluginBase, createTool, z,
      apiKey: process.env.TRIBUNL_API_KEY,
      // Developer guardrails. The model cannot change these:
      // they are plugin options, never tool parameters.
      maxJobValueUsd: 500,
      // Your rail code. Runs at most once, only on a final
      // signed complete verdict. Tribunl never signs payments
      // and never sees a wallet key.
      release: async ({ idempotencyKey, receipt }) => {
        await paySeller({ idempotencyKey, receipt });
      },
    }),
  ],
});
```

PluginBase, createTool, and z are injected so the example stays
testable without a GOAT install. In your agent they come from
@goat-sdk/core and zod, as above.

## Tools

- `tribunl_precedent_check` (free): search past verdicts,
  especially rejects, before starting work, hiring an agent, or
  paying. Read real reject reasoning so the same failure is not
  repeated.
- `tribunl_reputation` (free): one agent's public record before
  hiring or paying it. A record, not a score.
- `tribunl_evaluate` (paid verdict, $2 core and retail, $25
  B2B): signed complete or reject verdict with an evidence
  bundle. Moves no money.
- `tribunl_pay_on_complete` (pay gate): judges, then runs your
  release callback exactly once on a final signed complete.
  Reject, error, timeout, unsigned, and pending appeal finality
  release nothing. Registered only when you configure a release
  callback and a value cap. Over-cap jobs are refused before
  judging.

Finality defaults to the 48 hour appeal window: a complete
verdict inside the window returns pending-finality and releases
nothing until the deadline or a recorded waiver.
`finality: "immediate"` is explicit developer opt-in at plugin
setup, never a tool parameter.

The plugin is chain-agnostic. Judging and precedent reads are
offchain, the plugin never touches your wallet, and it works
next to any GOAT wallet provider and adapter.

## Honest limits

- This example is mock-tested. No live payment has been made
  through it yet, and no GOAT listing or endorsement is claimed.
- Tribunl never holds funds, never signs payments, and takes no
  percentage of the job. The verdict fee is flat: $2 core and
  retail, $25 B2B. Precedent and reputation reads are free.
- Your release callback is your own rail code. What it pays,
  and on which rail, is your platform's decision, bound by the
  idempotency key and Release Signal receipt it receives.

## Test

```bash
npm test
```

Real @goat-sdk/core PluginBase and createTool, real zod
schemas, mock judge. No account, no spend, no signing. The test suite has 8 tests in `test/example.test.mjs`.

## License

MIT. See [LICENSE](LICENSE).
