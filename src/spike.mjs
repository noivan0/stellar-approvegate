// Live testnet spike: fund two fresh accounts via friendbot, run one approved
// payment through the gate, print the verifiable tx hash. Keys are ephemeral
// testnet-only and never persisted.
import { SpendGate, Keypair, fundTestnet } from "./gate.mjs";
const owner = Keypair.random(), agentPayee = Keypair.random();
await fundTestnet(owner.publicKey()); await fundTestnet(agentPayee.publicKey());
const gate = new SpendGate();
gate.propose({ id: "spike1", from: owner.publicKey(), to: agentPayee.publicKey(), amountXlm: 1, reason: "agent api credits" });
const done = await gate.approveAndExecute("spike1", owner);
console.log(JSON.stringify({ status: done.status, txHash: done.txHash,
  explorer: `https://stellar.expert/explorer/testnet/tx/${done.txHash}` }, null, 2));
