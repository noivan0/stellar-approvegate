# DoraHacks submission packet — Stellar Hacks: Full Orbit

Official spec re-verified 2026-12-20 against
https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail :
judging = **Working product 30 / Innovation 25 / Market fit 25 / Code quality 20**
(the integration/completeness variant seen in secondary summaries is NOT on the
official page). Requirements: public open-source repo with clear README;
something running on Stellar (testnet or mainnet) with contract IDs or tx
hashes; clear run instructions; demo video optional. Deadline Dec 29, 2026
20:00 UTC (= Dec 30 05:00 KST). Top 10 paid in XLM ($3,000 / $2,000 / $1,250 /
$1,000 / $750 / $400×5).

---

## Project name
ApproveGate — agents propose, you sign

## Tagline / one-liner
A human-in-the-loop payment gate on Stellar: AI agents propose payments, only
owner-approved proposals are signed, and every decision — approved, rejected,
or policy-blocked — is anchored on-chain as a verifiable receipt.

## Description (Build page body)
Agents got wallets in 2026 — x402 and MPP payments are live on Stellar mainnet.
The missing piece is owner control: how do you know your agent only paid for
what you agreed to?

ApproveGate is an approval inbox between the agent and the chain. The agent
proposes a payment with a human-readable reason; it holds no key. The owner
sees the proposal next to the policy (per-proposal cap, expiry, owner-only
signer) and approves or rejects. Only an approved proposal is signed — and
policy is re-checked at signing time, so an over-limit or expired proposal is
blocked even if the owner clicks approve. Every decision is anchored on-chain
as a manageData receipt (`gate:<id>` → `approved:…` / `rejected:…` /
`blocked:…`), atomically in the same transaction as the payment when one
happens. Rejections and blocks are first-class on-chain evidence, not server
logs you have to trust.

Verified live on Stellar testnet (Horizon read-back in the repo's
evidence.json):
- Approved 12 XLM: tx 41e92e05a742361b458fbc47e95911a77a086ad50a977194ffaec38793f5b92e (ledger 6339921) — payment + receipt in one tx
- Rejected 8 XLM: tx 70db2838d17b094dcdfab54afb16fe4a06ce22086d934b6738941b187b3b13b7 (ledger 6339922) — receipt only, no payment op
- Blocked 400 XLM vs 25 XLM cap: tx 0868bb2adbdad860aadd3e88cfd5ebb4502b08ad1229092ee6ea9ee0af772231 (ledger 6339923) — blocked receipt, no payment op

Run it: `npm install && npm start` → http://localhost:4173 (ephemeral
friendbot-funded testnet accounts, no secrets, no mainnet assets).
`npm test` runs 17 offline tests (7 unit + 10 adversarial/property, incl.
3,000-decision seeded fuzz: concurrent double-approve, cap-splitting,
stroop-boundary, expiry-clamp, receipt-collision, audit-chain tamper);
`npm run evidence` reproduces the live testnet evidence run. Final
re-verification 2026-12-29: 17/17 pass, all three tx hashes above still
return 200 on Horizon testnet.

Prior work, stated plainly: the propose/approve/reject/audit inbox state
machine is reused from our existing DecisionDeck approval inbox. Everything
Stellar-specific — account lifecycle, payment execution, manageData decision
receipts, signing-time policy enforcement, inbox UI, tests, evidence run — is
new for this hackathon. No Soroban contract, deliberately: the trust model is
"owner is the only signer," which a contract cannot strengthen; native
payment + manageData gives atomic payment-and-receipt with zero contract risk.

Honest limitations: the demo signer key lives in the server process
(ephemeral testnet); production would sign in the owner's wallet
(Freighter/Varial) with the server holding no key. Proposals are in-memory;
the on-chain receipts are the durable record. Native XLM only.

## GitHub repo
https://github.com/noivan0/stellar-approvegate

## Demo video
demo/approvegate-demo.mp4 in the repo (58s: real inbox UI → approve/reject/
blocked on live testnet → Horizon read-back page). Upload/host link to fill at
submission time.

## Tech stack
Stellar testnet, @stellar/stellar-sdk 17.5.0, Horizon, manageData receipts,
Node.js 20+ (zero-dependency HTTP server), node:test.

## Tracks / tags
Agent payments · human-in-the-loop · payments · developer tooling

## Team
Solo builder (OGAMDO).
