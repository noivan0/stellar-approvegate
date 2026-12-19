// Live testnet evidence run: approved payment, rejected receipt, and a
// policy-blocked approval — each read back from Horizon and written to
// evidence.json. Ephemeral friendbot-funded accounts; no real assets.
import { writeFile } from "node:fs/promises";
import { SpendGate, Keypair, fundTestnet, readBackTx } from "./gate.mjs";

const owner = Keypair.random(), payee = Keypair.random();
await fundTestnet(owner.publicKey());
await fundTestnet(payee.publicKey());
const gate = new SpendGate();
const base = { from: owner.publicKey(), to: payee.publicKey() };

gate.propose({ ...base, id: "ev-approve", amountXlm: 12, reason: "inference API credits", agent: "research-agent" });
gate.propose({ ...base, id: "ev-reject", amountXlm: 8, reason: "dataset license", agent: "data-agent" });
gate.propose({ ...base, id: "ev-blocked", amountXlm: 400, reason: "burst GPU rental", agent: "ml-agent" });

const results = [];
for (const [id, fn] of [
  ["ev-approve", () => gate.approveAndExecute("ev-approve", owner)],
  ["ev-reject", () => gate.reject("ev-reject", owner, "not this week")],
  ["ev-blocked", () => gate.approveAndExecute("ev-blocked", owner)],
]) {
  const p = await fn();
  const rb = await readBackTx(p.txHash);
  results.push({ id, status: p.status, decision: p.decision, ...rb });
  console.log(id, p.status, p.txHash, "ledger", rb.ledger, "ops", rb.operations.map((o) => o.type).join("+"));
}
await writeFile(new URL("../evidence.json", import.meta.url),
  JSON.stringify({ network: "stellar-testnet", owner: owner.publicKey(), payee: payee.publicKey(), results }, null, 2));
console.log("evidence.json written");
