# Unsolvable

[![tests](https://github.com/unsolvableqntm/unsolvable/actions/workflows/test.yml/badge.svg)](https://github.com/unsolvableqntm/unsolvable/actions/workflows/test.yml)

A blockchain with nothing for an AI to solve.

Every account signs with **SLH-DSA** (NIST FIPS 205), a signature scheme built on hash functions alone. Every block is sealed with **Keccak-256** proof of work. Contracts run in the **EVM** at Shanghai rules. There is no elliptic curve and no lattice anywhere in consensus: `ecrecover` and the BN254 precompiles are removed, and transactions signed the Ethereum way are refused.

- Testnet explorer, wallet and browser mining: https://unsolvablequantum.com
- Protocol, byte for byte: https://unsolvablequantum.com/docs
- Every rule and the test behind it: https://unsolvablequantum.com/verification
- X: https://x.com/unsolvableqntm

The testnet is public and its coins have no value.

## What is in this repository

| Path | What it is |
|---|---|
| `lib/config.mjs` | Consensus constants: chain id 1600, gas, rewards, difficulty, domain tags |
| `lib/pq.mjs` | Keys, addresses, transaction encoding, SLH-DSA signing, the proof-of-work search loop. Shared by the node and the browser |
| `lib/chain.mjs` | Block validation, execution, rewards, fork choice (heaviest total difficulty), the mempool |
| `lib/api.mjs` | JSON-RPC (`eth_*` reads, `pq_*` native methods), REST API, server-sent events, faucet |
| `lib/p2p.mjs` | Block and transaction gossip between nodes over HTTP |
| `lib/miner.mjs` | CPU miner (worker threads) |
| `lib/prize.mjs` | Weekly miner prize table: blocks per miner, team keys excluded, payout addresses linked on chain |
| `server.mjs` | A full node |
| `web/` | Explorer, wallet, miner (CPU and WebGPU) and docs, served by the node |
| `extension/` | Unsolvable Wallet for Chrome (Manifest V3) |
| `contracts/` | The ERC-20 the web wallet deploys |
| `qa/core.test.mjs` | Consensus tests, run on every push |
| `tools/verify-release.mjs` | Checks a release: SLH-DSA signature by the pinned key, then SHA-256 of each file |

## Run a node

Node.js 20 or newer.

    npm ci --omit=dev
    node server.mjs

With no `--peer`, the node joins through the bootnodes listed in `genesis.json`, downloads every block and re-checks all of it: the proof of work, every signature, the key each account currently answers to, then it re-executes every transaction and compares the state root.

Options: `--mine 0xADDRESS` mines to that address, `--threads N`, `--port 8545`, `--data ./data`, `--public-url https://your.host` lets peers push blocks to you.

- JSON-RPC: `http://localhost:8545/rpc` (reads work with viem, ethers and cast)
- Explorer: `http://localhost:8545/explorer`

The genesis hash is printed at start-up and must be `0x80431762d330fc543e5243f699bb3cff37ede4b598c8daa567c97aeba7b434f7`.

## Verify a release

Every download (the node archive, the wallet extension) is listed in `SHA256SUMS`, and that file is signed with SLH-DSA-SHAKE-128f by the release key

    0x52e92ae74faf2c012f59c7a72c3383f4af42549886831a363d181910a045b923

which is pinned in `tools/verify-release.mjs`:

    node tools/verify-release.mjs                      # checks the signature published on the site
    node tools/verify-release.mjs ./my-downloads       # also checks the files you downloaded

## Tests

    npm ci
    npm test

The tests run on an in-memory chain: SLH-DSA transfers, rewards paid one block late, the intrinsic gas check, contract deployment, removed precompiles, the SLH-DSA verify precompile, refused signatures (invalid, wrong chain, foreign key), key rotation, forged blocks (bad seal, forged state root, unauthorised transaction), a reorganisation to a heavier branch, strict transaction decoding and the difficulty rule.

## The design in short

- **Accounts.** An address is `keccak256("PQAI_ADDR_V1" ‖ alg ‖ publicKey)[12:]`. Keys are SLH-DSA-SHAKE-128f: 32-byte public key, 17,088-byte signature.
- **Key rotation.** A rotation transaction records the commitment of a new key. From that block on, the account only answers to the new key; its address, balance and contracts do not change.
- **Transactions.** An RLP list of 13 fields. The signature covers `keccak256("PQAI_TX_V1" ‖ rlp(first ten fields))`. Signature checks cost 150,000 gas, burned.
- **Blocks.** `keccak256(sealHash ‖ nonce) ≤ 2^256 / difficulty`, a 10-second target, difficulty following an exponential rule with a 40-second half-life. The reward (2 coins plus tips) is paid by the next block.
- **Contracts.** Standard EVM. Contracts check account signatures through the precompile at `0x0000000000000000000000000000000000000f01` instead of `ecrecover`.

Full specification: https://unsolvablequantum.com/docs

## Miner prize

Every week (Monday 00:00 UTC) half of the creator fees the token earns on Robinhood Chain go to the testnet's miners, pro rata to the canonical blocks they sealed. A miner links the Robinhood Chain address that gets paid with a transaction to `0x0000000000000000000000000000000000000f04` whose data is that 20-byte address, signed by its own SLH-DSA key. Every node serves the same table at `/api/prize?week=N`.

## Wallet extension

    npm ci
    npm run build:extension

Chrome: load `extension/dist` in `chrome://extensions` (Developer mode, Load unpacked). Firefox (128 or newer): `extension/dist-firefox`, in `about:debugging` → This Firefox → Load Temporary Add-on, pick its `manifest.json`. The extension injects an EIP-1193 provider as `window.unsolvable`, announced with EIP-6963. `personal_sign` returns an SLH-DSA signature that contracts verify at `0x…0f01`.

## Status

Testnet. Not audited. Do not use it to hold anything of value.

## License

MIT
