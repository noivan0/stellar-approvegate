// ApproveGate on Stellar: an AI agent proposes a payment; a human approves or
// rejects it in the inbox; only an approved proposal is ever signed.
// Every decision — approve, reject, or policy block — is anchored on-chain as
// a manageData receipt, so anyone can verify gate behaviour from tx hashes.
//
// Hardening (2026-12-23, adversarial review of v1): the naive version of this
// gate fails in ways a demo never shows, each reproduced before fixing:
//  1. Double-spend race — status flipped only after `await submit`, so two
//     concurrent approvals (or approve+reject) all signed. Fix: the decision
//     is claimed synchronously (`deciding`) before any await; a submit whose
//     outcome is unknown quarantines the proposal (`unknown`) instead of
//     returning it to pending where a retry could pay twice.
//  2. Cap-splitting — a per-proposal cap alone lets an agent drain 10x the
//     cap as 10 in-cap proposals. Fix: rolling-window aggregate cap that
//     also counts in-flight (`deciding`) reservations, so concurrent
//     approvals cannot race past it either.
//  3. Float money — 0.1+0.2 XLM and Infinity were accepted amounts. Fix:
//     exact stroop (1e-7 XLM) integer arithmetic; >7 decimal places,
//     non-finite and non-positive amounts are refused at proposal time.
//  4. Expiry leak — a tx approved 1ms before expiry stayed valid 60s past
//     it. Fix: tx timeBounds maxTime is clamped to the proposal expiry, and
//     the boundary instant itself is already expired.
//  5. Receipt ambiguity — manageData name/value truncation made distinct
//     long ids/reasons collide. Fix: receipts carry a SHA-256 digest of the
//     canonical proposal; long ids are named by digest.
//  6. Audit rewriting — the in-memory audit log was a plain array. Fix:
//     hash-chained entries; verifyAuditChain() detects any edit/reorder.
//
// Prior work: the propose/approve/reject/audit state machine is reused from
// our DecisionDeck inbox. New for Stellar: testnet funding, payment execution,
// manageData decision receipts, limit/expiry policy enforcement.
import { createHash } from "node:crypto";
import { Keypair, Horizon, TransactionBuilder, Networks, Operation, Asset, Memo, StrKey } from "@stellar/stellar-sdk";

export const TESTNET = {
  horizon: "https://horizon-testnet.stellar.org",
  friendbot: "https://friendbot.stellar.org",
  explorerTx: (h) => `https://stellar.expert/explorer/testnet/tx/${h}`,
};

export const DEFAULT_POLICY = {
  maxPerProposalXlm: 25,
  // Aggregate ceiling over a rolling window: the anti-splitting bound.
  maxWindowXlm: 50,
  windowMs: 24 * 60 * 60_000,
  proposalTtlMs: 15 * 60_000,
};

const STROOPS_PER_XLM = 10_000_000n;
const sha256 = (s) => createHash("sha256").update(s).digest("hex");

// Exact decimal -> stroops. Numbers go through their shortest string form,
// so 0.30000000000000004 (17 dp) is refused rather than silently rounded.
export function toStroops(amountXlm) {
  const s = typeof amountXlm === "number" ? String(amountXlm) : amountXlm;
  if (typeof s !== "string" || !/^\d+(\.\d{1,7})?$/.test(s.trim()))
    throw new Error(`amount must be a positive decimal with at most 7 places (1 stroop), got ${amountXlm}`);
  const [whole, frac = ""] = s.trim().split(".");
  const stroops = BigInt(whole) * STROOPS_PER_XLM + BigInt(frac.padEnd(7, "0"));
  if (stroops <= 0n) throw new Error("amount must be positive");
  return stroops;
}
export const fromStroops = (stroops) => {
  const w = stroops / STROOPS_PER_XLM, f = String(stroops % STROOPS_PER_XLM).padStart(7, "0").replace(/0+$/, "");
  return f ? `${w}.${f}` : `${w}`;
};

// Digest binding a receipt to the exact proposal the human saw.
export function proposalDigest(p) {
  return sha256(JSON.stringify([p.id, p.from, p.to, p.amountStroops, p.reason, p.agent, p.createdAt, p.expiresAt]));
}

export class SpendGate {
  constructor({ server = new Horizon.Server(TESTNET.horizon), policy = {}, now = () => Date.now() } = {}) {
    this.server = server;
    this.policy = { ...DEFAULT_POLICY, ...policy };
    this.maxPerProposalStroops = toStroops(this.policy.maxPerProposalXlm);
    this.maxWindowStroops = toStroops(this.policy.maxWindowXlm);
    this.now = now;
    this.proposals = new Map();
    this.audit = [];
  }

  propose({ id, from, to, amountXlm, reason, agent = "agent" }) {
    if (!id || typeof id !== "string" || this.proposals.has(id)) throw new Error(`duplicate or missing id: ${id}`);
    if (!StrKey.isValidEd25519PublicKey(from ?? "")) throw new Error("from is not a valid Stellar account");
    if (!StrKey.isValidEd25519PublicKey(to ?? "")) throw new Error("to is not a valid Stellar account");
    if (from === to) throw new Error("self-payment proposals are refused");
    const stroops = toStroops(amountXlm);
    if (!reason || typeof reason !== "string") throw new Error("reason is required — the human approves a reason, not just a number");
    const createdAt = this.now();
    const p = {
      id, from, to, amountXlm: Number(fromStroops(stroops)), amountStroops: stroops.toString(),
      reason, agent, status: "pending",
      createdAt, expiresAt: createdAt + this.policy.proposalTtlMs,
      decidedAt: null, txHash: null, decision: null,
    };
    p.digest = proposalDigest(p);
    this.proposals.set(id, p);
    this.#log(id, "proposed", { amountStroops: p.amountStroops, agent, digest: p.digest });
    return p;
  }

  list() { return [...this.proposals.values()].map((p) => ({ ...p })); }

  // Stroops already committed in the rolling window: executed payments plus
  // in-flight decisions (reservations), so concurrency cannot split past it.
  committedStroops(excludeId = null) {
    const since = this.now() - this.policy.windowMs;
    let total = 0n;
    for (const p of this.proposals.values()) {
      if (p.id === excludeId) continue;
      if ((p.status === "executed" || p.status === "unknown") && (p.decidedAt ?? 0) >= since) total += BigInt(p.amountStroops);
      else if (p.status === "deciding" && p.decisionKind === "approve") total += BigInt(p.amountStroops);
    }
    return total;
  }

  blockReason(p) {
    if (BigInt(p.amountStroops) > this.maxPerProposalStroops)
      return `over-limit: ${fromStroops(BigInt(p.amountStroops))} XLM exceeds the ${this.policy.maxPerProposalXlm} XLM per-proposal cap`;
    if (this.now() >= p.expiresAt) return "expired: proposal window has closed";
    if (this.committedStroops(p.id) + BigInt(p.amountStroops) > this.maxWindowStroops)
      return `window-limit: rolling ${this.policy.windowMs / 3600000}h aggregate would exceed ${this.policy.maxWindowXlm} XLM (cap-splitting refused)`;
    return null;
  }

  async reject(id, signerKeypair, why = "rejected by owner") {
    const p = this.#claim(id, signerKeypair, "reject");
    try {
      const hash = await this.#receiptTx(p, signerKeypair, `rejected:${why}`);
      p.status = "rejected"; p.decision = why; p.txHash = hash; p.decidedAt = this.now();
      this.#log(id, "rejected", { why, txHash: hash });
      return p;
    } catch (e) { this.#settleFailure(p, e); throw e; }
  }

  async approveAndExecute(id, signerKeypair) {
    const p = this.#claim(id, signerKeypair, "approve");
    try {
      const blocked = this.blockReason(p);
      if (blocked) {
        const hash = await this.#receiptTx(p, signerKeypair, `blocked:${blocked.split(":")[0]}`);
        p.status = "blocked"; p.decision = blocked; p.txHash = hash; p.decidedAt = this.now();
        this.#log(id, "blocked", { why: blocked, txHash: hash });
        return p;
      }
      const account = await this.server.loadAccount(p.from);
      const tx = new TransactionBuilder(account, {
        fee: "100", networkPassphrase: Networks.TESTNET,
        // The signed tx can never land after the approval window closes.
        timebounds: { minTime: 0, maxTime: Math.floor(Math.min(this.now() + 60_000, p.expiresAt) / 1000) },
      })
        .addOperation(Operation.payment({ destination: p.to, asset: Asset.native(), amount: fromStroops(BigInt(p.amountStroops)) }))
        .addOperation(Operation.manageData({ name: this.#receiptName(p), value: this.#receiptValue(p, `approved:${fromStroops(BigInt(p.amountStroops))}XLM:${p.reason}`) }))
        .addMemo(Memo.text(`ApproveGate ${p.id}`.slice(0, 28)))
        .build();
      tx.sign(signerKeypair);
      p.submitAttempted = true;
      const res = await this.server.submitTransaction(tx);
      p.status = "executed"; p.decision = "approved by owner"; p.txHash = res.hash; p.decidedAt = this.now();
      this.#log(id, "executed", { txHash: res.hash, amountStroops: p.amountStroops });
      return p;
    } catch (e) { this.#settleFailure(p, e); throw e; }
  }

  // Synchronous claim: the ONLY pending->deciding transition, taken before
  // any await, so exactly one decision per proposal can ever be in flight.
  #claim(id, signerKeypair, kind) {
    const p = this.proposals.get(id);
    if (!p) throw new Error(`unknown proposal ${id}`);
    if (p.status !== "pending") throw new Error(`${id} is ${p.status}, not pending`);
    if (signerKeypair.publicKey() !== p.from) throw new Error("signer is not the proposal source account");
    p.status = "deciding"; p.decisionKind = kind; p.submitAttempted = false;
    return p;
  }

  // Failure before submit is safe to retry (nothing was signed into the
  // network). Failure during/after submit is ambiguous — the tx may have
  // landed — so the proposal is quarantined as `unknown`, never re-pended.
  #settleFailure(p, e) {
    if (p.submitAttempted) {
      p.status = "unknown"; p.decision = `submit outcome unknown: ${e.message}`; p.decidedAt = this.now();
      this.#log(p.id, "unknown", { why: e.message });
    } else {
      p.status = "pending"; p.decisionKind = null;
      this.#log(p.id, "decision_failed_pre_submit", { why: e.message });
    }
  }

  #receiptName(p) {
    const name = `gate:${p.id}`;
    return Buffer.byteLength(name) <= 64 ? name : `gate:#${sha256(p.id).slice(0, 16)}`;
  }
  #receiptValue(p, base) {
    const suffix = `:#${p.digest.slice(0, 12)}`;
    const room = 64 - Buffer.byteLength(suffix);
    let v = base;
    while (Buffer.byteLength(v) > room) v = v.slice(0, -1);
    return v + suffix;
  }

  async #receiptTx(p, signerKeypair, value) {
    const account = await this.server.loadAccount(p.from);
    const tx = new TransactionBuilder(account, { fee: "100", networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.manageData({ name: this.#receiptName(p), value: this.#receiptValue(p, value) }))
      .addMemo(Memo.text(`ApproveGate ${p.id}`.slice(0, 28)))
      .setTimeout(60).build();
    tx.sign(signerKeypair);
    p.submitAttempted = true;
    const res = await this.server.submitTransaction(tx);
    return res.hash;
  }

  #log(id, event, extra = {}) {
    const prev = this.audit.length ? this.audit[this.audit.length - 1].hash : "genesis";
    const entry = { id, event, at: new Date(this.now()).toISOString(), ...extra, prev };
    entry.hash = sha256(JSON.stringify(entry));
    this.audit.push(entry);
  }

  verifyAuditChain() {
    let prev = "genesis";
    for (const e of this.audit) {
      const { hash, ...rest } = e;
      if (e.prev !== prev || sha256(JSON.stringify(rest)) !== hash) return false;
      prev = hash;
    }
    return true;
  }
}

export async function fundTestnet(publicKey) {
  const r = await fetch(`${TESTNET.friendbot}?addr=${encodeURIComponent(publicKey)}`);
  if (!r.ok) throw new Error(`friendbot ${r.status}`);
  return r.json();
}

export async function readBackTx(hash, server = new Horizon.Server(TESTNET.horizon)) {
  const tx = await server.transactions().transaction(hash).call();
  const ops = await server.operations().forTransaction(hash).call();
  return {
    hash, successful: tx.successful, ledger: tx.ledger_attr ?? tx.ledger,
    memo: tx.memo ?? null, createdAt: tx.created_at,
    operations: ops.records.map((o) => o.type === "payment"
      ? { type: "payment", amount: o.amount, to: o.to }
      : o.type === "manage_data"
        ? { type: "manage_data", name: o.name, value: Buffer.from(o.value, "base64").toString("utf8") }
        : { type: o.type }),
    explorer: TESTNET.explorerTx(hash),
  };
}

export { Keypair };
