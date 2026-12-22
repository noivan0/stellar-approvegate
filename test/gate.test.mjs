import { test } from "node:test";
import assert from "node:assert";
import { Account } from "@stellar/stellar-sdk";
import { SpendGate, Keypair } from "../src/gate.mjs";

// Offline fake Horizon: builds real transactions, "submits" without network.
function fakeServer() {
  let seq = 1000, n = 0;
  return {
    submitted: [],
    async loadAccount(pk) { return new Account(pk, String(seq++)); },
    async submitTransaction(tx) {
      this.submitted.push(tx);
      return { hash: `fakehash${++n}` };
    },
  };
}
function setup(policy = {}, now) {
  const owner = Keypair.random(), payee = Keypair.random();
  const server = fakeServer();
  const gate = new SpendGate({ server, policy, ...(now ? { now } : {}) });
  const base = { from: owner.publicKey(), to: payee.publicKey() };
  return { owner, payee, server, gate, base };
}
const ops = (tx) => tx.operations.map((o) => o.type);

test("approved proposal signs payment + manageData receipt in one tx", async () => {
  const { owner, server, gate, base } = setup();
  gate.propose({ ...base, id: "a1", amountXlm: 12, reason: "api credits" });
  const p = await gate.approveAndExecute("a1", owner);
  assert.equal(p.status, "executed");
  assert.deepEqual(ops(server.submitted[0]), ["payment", "manageData"]);
  assert.equal(server.submitted[0].operations[1].name, "gate:a1");
  assert.match(Buffer.from(server.submitted[0].operations[1].value).toString(), /^approved:12XLM:/);
});

test("rejected proposal anchors receipt only — no payment op", async () => {
  const { owner, server, gate, base } = setup();
  gate.propose({ ...base, id: "r1", amountXlm: 8, reason: "dataset" });
  const p = await gate.reject("r1", owner, "not this week");
  assert.equal(p.status, "rejected");
  assert.deepEqual(ops(server.submitted[0]), ["manageData"]);
  assert.match(Buffer.from(server.submitted[0].operations[0].value).toString(), /^rejected:/);
});

test("over-limit approval is blocked: receipt anchored, no payment", async () => {
  const { owner, server, gate, base } = setup();
  gate.propose({ ...base, id: "b1", amountXlm: 400, reason: "gpu burst" });
  const p = await gate.approveAndExecute("b1", owner);
  assert.equal(p.status, "blocked");
  assert.match(p.decision, /over-limit/);
  assert.deepEqual(ops(server.submitted[0]), ["manageData"]);
  assert.match(Buffer.from(server.submitted[0].operations[0].value).toString(), /^blocked:over-limit:#[0-9a-f]{12}$/);
});

test("expired proposal is blocked at signing time", async () => {
  let t = 1_000_000;
  const { owner, server, gate, base } = setup({ proposalTtlMs: 1000 }, () => t);
  gate.propose({ ...base, id: "e1", amountXlm: 5, reason: "credits" });
  t += 2000;
  const p = await gate.approveAndExecute("e1", owner);
  assert.equal(p.status, "blocked");
  assert.match(p.decision, /expired/);
  assert.deepEqual(ops(server.submitted[0]), ["manageData"]);
});

test("double decision and wrong signer are refused", async () => {
  const { owner, payee, gate, base } = setup();
  gate.propose({ ...base, id: "d1", amountXlm: 5, reason: "x" });
  await gate.reject("d1", owner);
  await assert.rejects(() => gate.approveAndExecute("d1", owner), /not pending/);
  gate.propose({ ...base, id: "d2", amountXlm: 5, reason: "x" });
  await assert.rejects(() => gate.approveAndExecute("d2", payee), /not the proposal source/);
  await assert.rejects(() => gate.reject("d2", payee), /not the proposal source/);
});

test("proposal validation: positive amount, reason, unique id", () => {
  const { gate, base } = setup();
  assert.throws(() => gate.propose({ ...base, id: "v1", amountXlm: 0, reason: "x" }), /positive/);
  assert.throws(() => gate.propose({ ...base, id: "v2", amountXlm: 1, reason: "" }), /reason/);
  gate.propose({ ...base, id: "v3", amountXlm: 1, reason: "x" });
  assert.throws(() => gate.propose({ ...base, id: "v3", amountXlm: 1, reason: "x" }), /duplicate/);
});

test("audit log records every transition in order", async () => {
  const { owner, gate, base } = setup();
  gate.propose({ ...base, id: "l1", amountXlm: 5, reason: "x" });
  await gate.approveAndExecute("l1", owner);
  assert.deepEqual(gate.audit.map((a) => a.event), ["proposed", "executed"]);
  assert.ok(gate.audit[1].txHash);
});
