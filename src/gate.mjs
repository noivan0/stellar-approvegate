// ApproveGate on Stellar: an AI agent proposes a payment; a human approves or
// rejects it in the inbox; only an approved proposal is ever signed.
// Every decision — approve, reject, or policy block — is anchored on-chain as
// a manageData receipt, so anyone can verify gate behaviour from tx hashes.
//
// Prior work: the propose/approve/reject/audit state machine is reused from
// our DecisionDeck inbox. New for Stellar: testnet funding, payment execution,
// manageData decision receipts, limit/expiry policy enforcement.
import { Keypair, Horizon, TransactionBuilder, Networks, Operation, Asset, Memo } from "@stellar/stellar-sdk";

export const TESTNET = {
  horizon: "https://horizon-testnet.stellar.org",
  friendbot: "https://friendbot.stellar.org",
  explorerTx: (h) => `https://stellar.expert/explorer/testnet/tx/${h}`,
};

export const DEFAULT_POLICY = {
  maxPerProposalXlm: 25,
  proposalTtlMs: 15 * 60_000,
};

export class SpendGate {
  constructor({ server = new Horizon.Server(TESTNET.horizon), policy = {}, now = () => Date.now() } = {}) {
    this.server = server;
    this.policy = { ...DEFAULT_POLICY, ...policy };
    this.now = now;
    this.proposals = new Map();
    this.audit = [];
  }

  propose({ id, from, to, amountXlm, reason, agent = "agent" }) {
    if (!id || this.proposals.has(id)) throw new Error(`duplicate or missing id: ${id}`);
    if (!(amountXlm > 0)) throw new Error("amount must be positive");
    if (!reason) throw new Error("reason is required — the human approves a reason, not just a number");
    const p = {
      id, from, to, amountXlm, reason, agent, status: "pending",
      createdAt: this.now(), expiresAt: this.now() + this.policy.proposalTtlMs,
      txHash: null, decision: null,
    };
    this.proposals.set(id, p);
    this.#log(id, "proposed", { amountXlm, agent });
    return p;
  }

  list() { return [...this.proposals.values()].map((p) => ({ ...p })); }

  blockReason(p) {
    if (p.amountXlm > this.policy.maxPerProposalXlm)
      return `over-limit: ${p.amountXlm} XLM exceeds the ${this.policy.maxPerProposalXlm} XLM per-proposal cap`;
    if (this.now() > p.expiresAt) return "expired: proposal window has closed";
    return null;
  }

  async reject(id, signerKeypair, why = "rejected by owner") {
    const p = this.#pending(id);
    this.#assertSigner(p, signerKeypair);
    const hash = await this.#receiptTx(p, signerKeypair, `rejected:${why}`);
    p.status = "rejected"; p.decision = why; p.txHash = hash;
    this.#log(id, "rejected", { why, txHash: hash });
    return p;
  }

  async approveAndExecute(id, signerKeypair) {
    const p = this.#pending(id);
    this.#assertSigner(p, signerKeypair);
    const blocked = this.blockReason(p);
    if (blocked) {
      const hash = await this.#receiptTx(p, signerKeypair, `blocked:${blocked.split(":")[0]}`);
      p.status = "blocked"; p.decision = blocked; p.txHash = hash;
      this.#log(id, "blocked", { why: blocked, txHash: hash });
      return p;
    }
    const account = await this.server.loadAccount(p.from);
    const tx = new TransactionBuilder(account, { fee: "100", networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: p.to, asset: Asset.native(), amount: String(p.amountXlm) }))
      .addOperation(Operation.manageData({
        name: `gate:${p.id}`.slice(0, 64),
        value: `approved:${p.amountXlm}XLM:${p.reason}`.slice(0, 64),
      }))
      .addMemo(Memo.text(`ApproveGate ${p.id}`.slice(0, 28)))
      .setTimeout(60).build();
    tx.sign(signerKeypair);
    const res = await this.server.submitTransaction(tx);
    p.status = "executed"; p.decision = "approved by owner"; p.txHash = res.hash;
    this.#log(id, "executed", { txHash: res.hash });
    return p;
  }

  async #receiptTx(p, signerKeypair, value) {
    const account = await this.server.loadAccount(p.from);
    const tx = new TransactionBuilder(account, { fee: "100", networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.manageData({ name: `gate:${p.id}`.slice(0, 64), value: value.slice(0, 64) }))
      .addMemo(Memo.text(`ApproveGate ${p.id}`.slice(0, 28)))
      .setTimeout(60).build();
    tx.sign(signerKeypair);
    const res = await this.server.submitTransaction(tx);
    return res.hash;
  }

  #assertSigner(p, kp) {
    if (kp.publicKey() !== p.from) throw new Error("signer is not the proposal source account");
  }
  #pending(id) {
    const p = this.proposals.get(id);
    if (!p) throw new Error(`unknown proposal ${id}`);
    if (p.status !== "pending") throw new Error(`${id} is ${p.status}, not pending`);
    return p;
  }
  #log(id, event, extra = {}) { this.audit.push({ id, event, at: new Date(this.now()).toISOString(), ...extra }); }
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
