# ApproveGate — agents propose, you sign

![ApproveGate approval inbox on Stellar testnet](docs/media/inbox.png)

**Judge path (60 seconds):** watch the [58s demo](demo/approvegate-demo.mp4) →
click any tx hash in [Verified on Stellar testnet](#verified-on-stellar-testnet)
→ `npm install && npm test` (17/17, offline) → `npm start` for the live inbox.

| Judging criterion | Where the proof is |
|---|---|
| Working product (30) | Live testnet approve/reject/blocked txs + Horizon read-back in `evidence.json`; one-command run |
| Innovation (25) | Rejections and policy blocks anchored on-chain as first-class receipts, atomically with payment; agent holds no key |
| Market fit (25) | Owner-consent layer for 2026 agent payments (x402/MPP on Stellar); named users below |
| Code quality (20) | 17 tests incl. 3,000-decision fuzz; adversarial hardening table; zero-dependency server |

AI agents are getting wallets. The missing piece is not another way for an
agent to spend — it is a way for the **owner to stay the signer**. ApproveGate
is a human-in-the-loop payment gate on Stellar:

1. An agent **proposes** a payment (amount, payee, and a human-readable reason).
2. The proposal lands in the owner's **approval inbox** with the policy shown
   next to it (per-proposal cap, expiry window, signer = owner only).
3. Only an **approved** proposal is signed and submitted. A **rejected**
   proposal signs no payment. An approval that violates policy (over the cap,
   or after the proposal expired) is **blocked at signing time**.
4. **Every decision is anchored on-chain** as a `manageData` receipt
   (`gate:<proposal-id>` → `approved:…` / `rejected:…` / `blocked:…`), so the
   gate's behaviour is verifiable from transaction hashes alone — no trust in
   our server logs required.

## Why this, why now

Stellar's 2026 mixtape put agent payments on mainnet (x402, MPP, agent CLI
commands). The moment an agent can pay, the owner's question becomes: *"How do
I know it only paid for what I agreed to?"* ApproveGate answers it with the
smallest possible trust surface: the agent holds **no key**, the owner signs
**only what they approved**, and the chain itself keeps the receipt — including
for rejections and policy blocks, which is exactly the evidence an audit needs.

## Who it is for

- **Solo builders and small teams running spending agents** (research, data,
  infra top-ups) who want a hard cap and an approve/reject tap instead of a
  hot wallet in the agent.
- **Finance/ops owners** who must answer "what did the agent try to spend,
  and who said yes?" — including the refusals, which is why rejected and
  blocked decisions are anchored too.
- **Agent-platform developers** who need a drop-in owner-consent gate:
  `src/gate.mjs` is the whole policy/signing core, framework-free.

Demo video (58s, real inbox → live testnet decisions → Horizon read-back):
[demo/approvegate-demo.mp4](demo/approvegate-demo.mp4)

## How to run

Requirements: Node.js 20+. No environment variables, no secrets, no mainnet
assets — the demo creates ephemeral Stellar **testnet** accounts and funds
them via friendbot.

```bash
npm install
npm start          # approval inbox at http://localhost:4173
npm test           # 17 offline tests: 7 unit + 10 adversarial/property (fake Horizon, real tx building)
npm run evidence   # live testnet run: approve + reject + blocked, writes evidence.json
```

First boot funds two ephemeral accounts via friendbot (parallel, usually
under ~15s; the console prints the inbox URL when ready). In the inbox you can approve/reject the three seeded agent proposals (watch
the 400 XLM GPU request get blocked by the 25 XLM cap) and simulate new agent
proposals from the form. Each decision links to its receipt transaction on
Stellar Expert.

## Verified on Stellar testnet

| Decision | Proposal | Tx hash | Ledger | On-chain contents |
|---|---|---|---|---|
| Approved | 12 XLM inference API credits | [`41e92e05…f5b92e`](https://stellar.expert/explorer/testnet/tx/41e92e05a742361b458fbc47e95911a77a086ad50a977194ffaec38793f5b92e) | 6339921 | `payment` 12 XLM + `manageData gate:ev-approve = approved:12XLM:inference API credits` |
| Rejected | 8 XLM dataset license | [`70db2838…3b13b7`](https://stellar.expert/explorer/testnet/tx/70db2838d17b094dcdfab54afb16fe4a06ce22086d934b6738941b187b3b13b7) | 6339922 | `manageData gate:ev-reject = rejected:not this week` — **no payment op** |
| Blocked (over limit) | 400 XLM GPU burst vs 25 XLM cap | [`0868bb2a…772231`](https://stellar.expert/explorer/testnet/tx/0868bb2adbdad860aadd3e88cfd5ebb4502b08ad1229092ee6ea9ee0af772231) | 6339923 | `manageData gate:ev-blocked = blocked:over-limit` — **no payment op** |
| Spike (first live tx) | 1 XLM agent API credits | [`83f0426e…aeb34b`](https://stellar.expert/explorer/testnet/tx/83f0426edff6589b32e11594979287f378e36c5d4bbceb4246dbb2ad51aeb34b) | 6339846 | `payment` + receipt, memo `ApproveGate spike1` |

Full Horizon read-back for the first three: [`evidence.json`](evidence.json).
Re-verified 2026-12-29 (deadline eve): `npm test` 17/17 pass and all three
transaction hashes still resolve (HTTP 200) on Horizon testnet.

## Architecture

```
agent ──propose(amount, payee, reason)──▶ SpendGate (src/gate.mjs)
                                             │  pending proposal + policy
owner ──approve / reject (inbox UI)───────▶  │
                                             ├─ approve ─▶ policy re-check ─▶ sign payment+receipt tx ─▶ Horizon
                                             ├─ reject ──▶ sign receipt-only tx ──────────────────────▶ Horizon
                                             └─ blocked ─▶ sign blocked-receipt tx (no payment) ──────▶ Horizon
audit log (in-memory) + manageData receipts (on-chain, permanent)
```

- `src/gate.mjs` — the gate: proposal state machine, limit/expiry policy,
  signing, receipts, Horizon read-back. The only module that touches keys.
- `src/server.mjs` — zero-dependency HTTP server; boots ephemeral testnet
  accounts, seeds proposals, serves the inbox and JSON API.
- `src/inbox.html` — the approval inbox UI (no build step).
- `src/evidence.mjs` — reproducible live evidence run.
- `test/gate.test.mjs` — 7 tests: approved tx shape, rejection/blocked
  receipt-only shape, expiry block, double-decision and wrong-signer refusal,
  validation, audit order.
- `test/hardening.test.mjs` — 10 adversarial tests (below).

### Design decisions

- **No Soroban contract, deliberately.** The trust model is "owner is the only
  signer"; a contract cannot strengthen that, it can only add deploy/auth
  surface. Native payment + `manageData` receipts give atomicity (payment and
  its approval receipt land in the same transaction) with zero contract risk.
  A contract becomes interesting for multi-owner thresholds — noted as future
  work, not faked here.
- **Policy is re-checked at signing time**, not just proposal time, so an
  approval clicked after expiry or above a lowered cap still cannot spend.
- **Rejections and blocks are first-class on-chain events.** Most approval
  tools only log what was paid; auditors ask what was *refused*.

## Adversarial hardening — the part a demo never shows

An approval gate that only works when everyone clicks once, slowly, in
order, is not a gate. We attacked our own v1 and reproduced, then fixed:

| Attack (reproduced on v1) | Fix | Proof |
|---|---|---|
| Concurrent approve+approve+reject all signed — **double payment** (status flipped only after `await submit`) | Decision claimed synchronously before any await; ambiguous submit outcome quarantines as `unknown`, never re-pends for a retry | adversarial test + fuzz |
| Cap-splitting: 10×25 XLM proposals drained **250 XLM** under a 25 cap | Rolling 24h aggregate cap (50 XLM) counting in-flight reservations, so concurrent splits cannot race past it | executed total = 50, 8 blocked |
| `Infinity` and `0.30000000000000004` XLM accepted as amounts | Exact stroop integer arithmetic; >7dp / non-finite refused; 25.0000001 (1 stroop over) blocked | boundary tests |
| Approval 1ms before expiry produced a tx valid 60s **past** expiry | Tx `timeBounds.maxTime` clamped to proposal expiry; boundary instant already expired | maxTime asserted |
| Long proposal ids collided after 64-byte receipt truncation | Receipts carry a SHA-256 digest of the canonical proposal; long ids named by digest | distinct name+value asserted |
| Audit log was a rewritable array | Hash-chained entries, `verifyAuditChain()` | tamper test |

Seeded fuzz: **3,000 random concurrent approve/reject decisions** across 60
rounds assert ≤1 payment per proposal, executed total ≤ window cap, and an
intact audit chain. `npm test` — 17/17 offline, no network, no secrets.

## Prior work & what's new

The propose/approve/reject/audit inbox state machine is reused from our
existing DecisionDeck approval inbox. Everything Stellar-specific is new for
this hackathon: testnet account lifecycle, payment execution, `manageData`
decision receipts, limit/expiry policy enforcement at signing time, the inbox
UI, tests, and the evidence run.

## Honest limitations

- Demo signer key lives in the server process (ephemeral testnet account). In
  production the owner would sign in their wallet (Freighter/Varial) and the
  server would hold no key; the gate logic is unchanged.
- Proposals/audit are in-memory; receipts on-chain are the durable record.
- Native XLM only; issued assets and path payments are a small extension.

## License

MIT
