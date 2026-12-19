# ApproveGate demo video — storyboard (target ≤ 2:00, 1280×800)

Real UI recording (Playwright) against the live testnet demo server; captions
are a bottom bar over the actual screen, never full-screen text cards.

| # | Scene (real screen) | Action | Caption | ~s |
|---|---|---|---|---|
| 1 | Inbox loads: 3 agent proposals, policy panel, audit log | hold, slow scroll to policy | "Agents propose. Only you sign." | 10 |
| 2 | Proposal `api-credits` 12 XLM | click **Approve & sign**, wait for testnet confirmation | "Approve → payment + approval receipt land in one transaction" | 18 |
| 3 | Proposal `dataset-license` 8 XLM | click **Reject**, wait | "Reject → no payment. The refusal itself is recorded on-chain" | 15 |
| 4 | Proposal `gpu-burst` 400 XLM | click **Approve & sign** → BLOCKED badge | "400 XLM vs a 25 XLM cap: blocked at signing time, block anchored on-chain" | 18 |
| 5 | Audit log panel | scroll into view, hold | "Every decision in the audit log — and verifiable on-chain" | 8 |
| 6 | Stellar Expert testnet tx page (approved tx) | open receipt link, scroll to operations | "Verify it yourself: payment + manageData receipt, same tx" | 20 |
| 7 | Back to inbox, all three decided | hold | "ApproveGate — the owner stays the signer" | 6 |

Total ≈ 95s. Verification: extract frames at each scene boundary and inspect
visually (UI legible, badges correct, explorer page real) before delivery.
