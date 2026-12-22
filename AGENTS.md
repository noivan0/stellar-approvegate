# ApproveGate — judge quickstart

```bash
npm install
npm test           # 17 offline tests (7 unit + 10 adversarial/fuzz), no network, no secrets
npm start          # inbox at http://localhost:4173 (first boot funds ephemeral
                   # testnet accounts via friendbot, ~15s; URL prints when ready)
npm run evidence   # optional: fresh live testnet approve/reject/blocked run
```

- Node.js 20+ (see `engines` in package.json). No environment variables.
- Verify without running anything: the three testnet tx hashes and Horizon
  read-back are in README.md ("Verified on Stellar testnet") and evidence.json.
- Core logic: `src/gate.mjs`. Server/UI: `src/server.mjs`, `src/inbox.html`.
- Honest scope: demo signer is an ephemeral testnet key in the server process;
  production signing belongs in the owner's wallet. No Soroban contract, by
  design — rationale in README.md.
