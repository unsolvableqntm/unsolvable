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
| `lib/prize.mjs` | Weekly mining table: blocks per miner, team keys listed apart |
| `server.mjs` | A full node |
| `web/` | Explorer, wallet, miner (CPU and WebGPU) and docs, served by the node |
| `extension/` | Unsolvable Wallet for Chrome (Manifest V3) |
| `lib/bridge.mjs` | Bridge encodings shared by the guardians and the bridge page: ids, digests, calldata, events |
| `lib/guardian.mjs` | Bridge guardian and relayer, run inside a mainnet node when configured (off by default) |
| `contracts/` | The ERC-20 the web wallet deploys; the bridge vault (Unsolvable) and bridge contract (Robinhood Chain) |
| `qa/core.test.mjs` | Consensus tests, run on every push |
| `qa/bridge.test.mjs`, `qa/bridge-e2e.mjs` | Bridge vault tests (in `npm test`); end-to-end run against a local Robinhood Chain |
| `tools/mainnet-genesis.mjs` | Writes a mainnet genesis: chain id 1601, the vault holding the reserve, guardian keys |
| `tools/guardian-keys.mjs` | Makes the three guardian keys and the relayer key, one file each, never overwritten |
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

## Mining leaderboard

Every node serves a weekly table of the canonical blocks per miner at `/api/prize?week=N` (weeks start Monday 00:00 UTC; team keys listed apart). The page is `/leaderboard`.

## Bridge (not open yet)

$UNSOLVABLE on Robinhood Chain and the native coin of the mainnet, one for one. At mainnet genesis, `UnsolvableVault` sits at `0x0000000000000000000000000000000000000f05` holding a reserve equal to the token's total supply. A deposit into `UnsolvableBridgeRH` on Robinhood Chain is released from that reserve once 2 of 3 guardians have signed it with SLH-DSA (checked on chain through `0x…0f01`); a lock into the vault is claimed back on Robinhood Chain with 2 of 3 guardian signatures from their Robinhood keys. Neither side mints.

    cd contracts && forge test        # Robinhood Chain contract
    npm test                          # includes the vault tests
    npm run test:bridge-e2e           # needs anvil: local Robinhood Chain + two mainnet nodes, both directions

The mainnet genesis is `genesis.mainnet.json` (chain id 1601, genesis hash `0x66ddd909530a08f8ebd09bb00d91b41f04a034ff0242ef3e4d7e04e5879cd28b`): the vault holds 1,000,000,000 coins, the total supply of $UNSOLVABLE (`0xBc434abB8b52C7573E19601Bf088dC63FE13Ae4d` on Robinhood Chain), and the three guardian public keys sit in its storage. Run a mainnet node with `node server.mjs --mainnet`: it loads `genesis.mainnet.json`, joins through the bootnodes written in it and keeps its blocks in `./data-mainnet`.

The page is `/bridge`; it shows the readiness list until the bridge opens.

## Wallet extension

    npm ci
    npm run build:extension

Chrome: load `extension/dist` in `chrome://extensions` (Developer mode, Load unpacked). Firefox (128 or newer): `extension/dist-firefox`, in `about:debugging` → This Firefox → Load Temporary Add-on, pick its `manifest.json`. The extension injects an EIP-1193 provider as `window.unsolvable`, announced with EIP-6963. `personal_sign` returns an SLH-DSA signature that contracts verify at `0x…0f01`.

## Status

Testnet. Not audited. Do not use it to hold anything of value.

## License

MIT
