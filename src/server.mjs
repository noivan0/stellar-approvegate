// ApproveGate demo server: zero-dependency Node HTTP server.
// On boot it creates two ephemeral Stellar testnet accounts (friendbot-funded,
// keys never leave this process), seeds three agent proposals, and serves the
// approval inbox. Approve/Reject buttons sign real testnet transactions.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { SpendGate, Keypair, fundTestnet, readBackTx, TESTNET } from "./gate.mjs";

const PORT = process.env.PORT || 4173;
const owner = Keypair.random();
const payee = Keypair.random();
const gate = new SpendGate();

console.log("Funding ephemeral testnet accounts via friendbot…");
await Promise.all([fundTestnet(owner.publicKey()), fundTestnet(payee.publicKey())]);
console.log("Owner:", owner.publicKey());

gate.propose({ id: "api-credits", from: owner.publicKey(), to: payee.publicKey(), amountXlm: 12,
  reason: "Top up inference API credits for the research agent", agent: "research-agent" });
gate.propose({ id: "dataset-license", from: owner.publicKey(), to: payee.publicKey(), amountXlm: 8,
  reason: "License the Q4 market dataset the agent found", agent: "data-agent" });
gate.propose({ id: "gpu-burst", from: owner.publicKey(), to: payee.publicKey(), amountXlm: 400,
  reason: "Burst GPU rental for a fine-tune run", agent: "ml-agent" });

const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
const state = () => ({
  owner: owner.publicKey(), payee: payee.publicKey(), policy: gate.policy,
  proposals: gate.list(), audit: gate.audit,
});

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(await readFile(new URL("./inbox.html", import.meta.url)));
    }
    if (req.method === "GET" && url.pathname === "/api/state") return json(res, 200, state());
    const vm = url.pathname.match(/^\/verify\/([0-9a-f]{64})$/);
    if (req.method === "GET" && vm) {
      const rb = await readBackTx(vm[1]);
      const rows = rb.operations.map((o) => o.type === "payment"
        ? `<tr><td>payment</td><td>${o.amount} XLM → ${o.to}</td></tr>`
        : `<tr><td>manageData receipt</td><td>${o.name} = <b>${o.value}</b></td></tr>`).join("");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>ApproveGate receipt — Horizon read-back</title><style>
body{margin:0;background:#faf7f2;color:#1c1917;font:16px/1.6 Georgia,serif}
.wrap{max-width:880px;margin:0 auto;padding:48px 24px}h1{font-size:34px;margin:0 0 6px}
.mono{font-family:ui-monospace,Menlo,monospace;font-size:13px;word-break:break-all;color:#57534e}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #e7e0d4;border-radius:10px;overflow:hidden;margin-top:22px}
td{padding:16px 18px;border-bottom:1px solid #e7e0d4;vertical-align:top}td:first-child{width:200px;color:#b45309;font-family:ui-monospace,Menlo,monospace;font-size:13px}
.ok{color:#166534;font-weight:700}a{color:#b45309}</style></head><body><div class="wrap">
<div class="mono">STELLAR TESTNET · HORIZON READ-BACK</div><h1>Decision receipt</h1>
<p class="mono">tx ${rb.hash}<br>ledger ${rb.ledger} · ${rb.createdAt} · memo “${rb.memo}” · <span class="ok">${rb.successful ? "successful" : "failed"}</span></p>
<table>${rows}</table>
<p>This page is rendered from a live Horizon query — the same data any judge can fetch at
<span class="mono">horizon-testnet.stellar.org/transactions/${rb.hash}/operations</span>,
or view on <a href="${rb.explorer}">Stellar Expert</a>.</p>
<p><a href="/">← Back to the approval inbox</a></p></div></body></html>`);
    }
    if (req.method === "POST" && url.pathname === "/api/propose") {
      let body = ""; for await (const c of req) body += c;
      const { amountXlm, reason, agent } = JSON.parse(body || "{}");
      const id = `p-${Date.now().toString(36)}`;
      gate.propose({ id, from: owner.publicKey(), to: payee.publicKey(),
        amountXlm: Number(amountXlm), reason: String(reason || ""), agent: agent || "agent" });
      return json(res, 200, state());
    }
    const m = url.pathname.match(/^\/api\/(approve|reject)\/([\w-]+)$/);
    if (req.method === "POST" && m) {
      const [, action, id] = m;
      const p = action === "approve"
        ? await gate.approveAndExecute(id, owner)
        : await gate.reject(id, owner, "not this week");
      const readBack = p.txHash ? await readBackTx(p.txHash) : null;
      return json(res, 200, { ...state(), last: { id, status: p.status, txHash: p.txHash,
        explorer: p.txHash ? TESTNET.explorerTx(p.txHash) : null, readBack } });
    }
    json(res, 404, { error: "not found" });
  } catch (e) { json(res, 400, { error: String(e.message || e) }); }
}).listen(PORT, () => console.log(`ApproveGate inbox → http://localhost:${PORT}`));
