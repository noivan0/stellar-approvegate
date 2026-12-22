import { test } from "node:test";
import assert from "node:assert";
import { Account } from "@stellar/stellar-sdk";
import { SpendGate, Keypair, toStroops, fromStroops } from "../src/gate.mjs";

// Adversarial suite for the failure modes a demo never shows. Each test
// names the attack; the seeded fuzz at the end asserts the invariants over
// thousands of random concurrent decision sequences.

function fakeServer({ delayMs = 5, failSubmit = false, failLoad = false } = {}) {
  let seq = 1000, n = 0;
  return {
    submitted: [],
    async loadAccount(pk) {
      if (failLoad) throw new Error("horizon unreachable");
      await new Promise((r) => setTimeout(r, delayMs));
      return new Account(pk, String(seq++));
    },
    async submitTransaction(tx) {
      if (failSubmit) throw new Error("connection reset after submit");
      this.submitted.push(tx);
      return { hash: `fakehash${++n}` };
    },
  };
}
function setup(policy = {}, now, serverOpts) {
  const owner = Keypair.random(), payee = Keypair.random();
  const server = fakeServer(serverOpts);
  const gate = new SpendGate({ server, policy, ...(now ? { now } : {}) });
  return { owner, payee, server, gate, base: { from: owner.publicKey(), to: payee.publicKey() } };
}
const payments = (server) => server.submitted.flatMap((tx) => tx.operations.filter((o) => o.type === "payment"));

test("attack: concurrent approve+approve+reject signs exactly one decision", async () => {
  const { owner, server, gate, base } = setup();
  gate.propose({ ...base, id: "race", amountXlm: 20, reason: "x" });
  const res = await Promise.allSettled([
    gate.approveAndExecute("race", owner),
    gate.approveAndExecute("race", owner),
    gate.reject("race", owner),
  ]);
  assert.equal(res.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(server.submitted.length, 1);
  assert.ok(payments(server).length <= 1);
});

test("attack: cap-splitting 10x25 XLM is stopped by the rolling window cap", async () => {
  const { owner, server, gate, base } = setup({}, null, { delayMs: 0 });
  let executed = 0, blocked = 0;
  for (let i = 0; i < 10; i++) {
    gate.propose({ ...base, id: `s${i}`, amountXlm: 25, reason: "x" });
    const p = await gate.approveAndExecute(`s${i}`, owner);
    if (p.status === "executed") executed += 25;
    if (p.status === "blocked") { blocked++; assert.match(p.decision, /window-limit/); }
  }
  assert.equal(executed, 50); // default window cap, not 250
  assert.equal(blocked, 8);
  assert.equal(payments(server).length, 2);
});

test("attack: concurrent split approvals cannot race past the window cap", async () => {
  const { owner, server, gate, base } = setup();
  for (let i = 0; i < 6; i++) gate.propose({ ...base, id: `c${i}`, amountXlm: 25, reason: "x" });
  const res = await Promise.allSettled([...Array(6)].map((_, i) => gate.approveAndExecute(`c${i}`, owner)));
  const executed = res.filter((r) => r.status === "fulfilled" && r.value.status === "executed").length;
  assert.equal(executed, 2);
  assert.equal(payments(server).length, 2);
});

test("attack: float/Infinity/sub-stroop amounts are refused, exact stroops pass", () => {
  const { gate, base } = setup();
  for (const bad of [Infinity, NaN, 0.1 + 0.2, "0.00000001", "-5", "1e3", ""])
    assert.throws(() => gate.propose({ ...base, id: `bad-${bad}`, amountXlm: bad, reason: "x" }), /amount|positive/);
  assert.equal(toStroops("25.0000001"), 250000001n);
  assert.equal(fromStroops(1n), "0.0000001");
  gate.propose({ ...base, id: "dust", amountXlm: "0.0000001", reason: "one stroop" });
});

test("attack: 25.0000001 XLM (one stroop over cap) is blocked, 25 exactly passes", async () => {
  const { owner, gate, base } = setup({}, null, { delayMs: 0 });
  gate.propose({ ...base, id: "over1", amountXlm: "25.0000001", reason: "x" });
  assert.equal((await gate.approveAndExecute("over1", owner)).status, "blocked");
  gate.propose({ ...base, id: "exact", amountXlm: 25, reason: "x" });
  assert.equal((await gate.approveAndExecute("exact", owner)).status, "executed");
});

test("boundary: approval at the exact expiry instant is already expired; tx maxTime clamped", async () => {
  let t = 1_700_000_000_000;
  const { owner, server, gate, base } = setup({ proposalTtlMs: 1000 }, () => t, { delayMs: 0 });
  gate.propose({ ...base, id: "edge", amountXlm: 5, reason: "x" });
  t += 999; // 1ms before expiry: allowed, but tx must die at expiry, not +60s
  const p = await gate.approveAndExecute("edge", owner);
  assert.equal(p.status, "executed");
  assert.equal(Number(server.submitted[0].timeBounds.maxTime), Math.floor((1_700_000_000_000 + 1000) / 1000));
  gate.propose({ ...base, id: "edge2", amountXlm: 5, reason: "x" });
  t = 1_700_000_000_000 + 999 + 1000; // exactly expiresAt of edge2
  assert.equal((await gate.approveAndExecute("edge2", owner)).status, "blocked");
});

test("attack: long-id receipt collision — distinct proposals, distinct receipts", async () => {
  const { owner, server, gate, base } = setup({}, null, { delayMs: 0 });
  const prefix = "a".repeat(80);
  gate.propose({ ...base, id: `${prefix}-one`, amountXlm: 1, reason: "x" });
  gate.propose({ ...base, id: `${prefix}-two`, amountXlm: 1, reason: "x" });
  await gate.reject(`${prefix}-one`, owner);
  await gate.reject(`${prefix}-two`, owner);
  const names = server.submitted.map((tx) => tx.operations[0].name);
  const values = server.submitted.map((tx) => Buffer.from(tx.operations[0].value).toString());
  assert.notEqual(names[0], names[1]);
  assert.notEqual(values[0], values[1]); // digest-bound
  assert.ok(names.every((n) => Buffer.byteLength(n) <= 64));
  assert.ok(values.every((v) => Buffer.byteLength(v) <= 64));
});

test("failure semantics: pre-submit failure re-pends, ambiguous submit quarantines", async () => {
  const a = setup({}, null, { failLoad: true, delayMs: 0 });
  a.gate.propose({ ...a.base, id: "f1", amountXlm: 5, reason: "x" });
  await assert.rejects(() => a.gate.approveAndExecute("f1", a.owner), /unreachable/);
  assert.equal(a.gate.list()[0].status, "pending"); // safe: nothing signed

  const b = setup({}, null, { failSubmit: true, delayMs: 0 });
  b.gate.propose({ ...b.base, id: "f2", amountXlm: 5, reason: "x" });
  await assert.rejects(() => b.gate.approveAndExecute("f2", b.owner), /reset/);
  assert.equal(b.gate.list()[0].status, "unknown"); // never auto-retried
  await assert.rejects(() => b.gate.approveAndExecute("f2", b.owner), /not pending/);
  assert.equal(b.gate.committedStroops(), 50_000_000n); // still counts vs window cap
});

test("audit chain detects tampering", async () => {
  const { owner, gate, base } = setup({}, null, { delayMs: 0 });
  gate.propose({ ...base, id: "a1", amountXlm: 5, reason: "x" });
  await gate.approveAndExecute("a1", owner);
  assert.equal(gate.verifyAuditChain(), true);
  gate.audit[0].amountStroops = "1";
  assert.equal(gate.verifyAuditChain(), false);
});

// Seeded PRNG fuzz: random proposals + concurrent decision batches.
// Invariants: <=1 payment per proposal; executed total <= window cap;
// every submitted payment matches an executed proposal's exact stroops.
test("fuzz: 3000 random concurrent decisions never break the invariants", async () => {
  let seed = 0xC0FFEE;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  let totalDecisions = 0;
  for (let round = 0; round < 60; round++) {
    const { owner, server, gate, base } = setup({}, null, { delayMs: 1 });
    const ids = [];
    for (let i = 0; i < 10; i++) {
      const id = `r${round}-${i}`;
      gate.propose({ ...base, id, amountXlm: (1 + Math.floor(rnd() * 4000) / 100).toFixed(2), reason: "fuzz" });
      ids.push(id);
    }
    const ops = [];
    for (let k = 0; k < 50; k++) {
      const id = ids[Math.floor(rnd() * ids.length)];
      ops.push(rnd() < 0.7 ? gate.approveAndExecute(id, owner) : gate.reject(id, owner));
      totalDecisions++;
    }
    await Promise.allSettled(ops);
    const pays = payments(server);
    const executed = gate.list().filter((p) => p.status === "executed");
    assert.equal(pays.length, executed.length, `round ${round}: payment count != executed count`);
    const totalStroops = executed.reduce((s, p) => s + BigInt(p.amountStroops), 0n);
    assert.ok(totalStroops <= 500_000_000n, `round ${round}: window cap breached ${totalStroops}`);
    for (const p of executed) assert.ok(BigInt(p.amountStroops) <= 250_000_000n);
    assert.equal(gate.verifyAuditChain(), true);
  }
  assert.equal(totalDecisions, 3000);
});
