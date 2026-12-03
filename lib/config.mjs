// Consensus parameters of the testnet. Anything here changes the chain: a node with other values
// computes other block hashes and rejects the network's blocks. Brand-facing text lives in brand.mjs.

export const CHAIN_ID = 1600n;            // 1600 = width in bits of the Keccak-f permutation
export const NETWORK = 'testnet';

// One hash function: Keccak. Signatures are SLH-DSA-SHAKE-128f (FIPS 205, built on SHAKE256 = Keccak),
// proof of work is Keccak-256, addresses and the state trie are Keccak-256.
export const ALG_SLH_SHAKE_128F = 1;
export const ALGS = { [ALG_SLH_SHAKE_128F]: { name: 'SLH-DSA-SHAKE-128f', pk: 32, sk: 64, sig: 17088 } };

export const DOMAIN_TX = 'PQAI_TX_V1';      // prefix of every signed transaction digest
export const DOMAIN_ADDR = 'PQAI_ADDR_V1';  // prefix of the address derivation
export const DOMAIN_KEY = 'PQAI_KEY_V1';    // prefix of a key commitment

export const TX_KIND_CALL = 0;     // value transfer, contract call or contract creation (to empty)
export const TX_KIND_ROTATE = 1;   // replace the account's authorised key, same address

export const BLOCK_TIME = 10;                         // seconds, target
export const BLOCK_GAS_LIMIT = 30_000_000n;
export const BASE_FEE = 1_000_000_000n;               // 1 gwei per gas, burned
export const MIN_GAS_PRICE = BASE_FEE;                // anything above the base fee goes to the miner
export const VERIFY_GAS = 150_000n;                   // charged per transaction for the signature check (burned);
                                                      // caps a block at ~190 signatures, ~9 s of single-thread checks
export const ROTATE_GAS = 50_000n;                    // execution cost of a key rotation
export const MAX_TX_BYTES = 128 * 1024;
export const BLOCK_REWARD = 2n * 10n ** 18n;          // 2 coins per block (testnet, no value)

export const GENESIS_DIFFICULTY = 2_000_000n;         // ~one CPU thread at ~10 s
export const MIN_DIFFICULTY = 100_000n;
export const MAX_FUTURE_SECONDS = 15;

// System addresses. 0x…0f01 verifies an SLH-DSA signature from a contract, 0x…0f02 returns the key
// commitment an account currently answers to, 0x…0f00 holds those commitments (written by consensus only).
export const KEY_REGISTRY = '0x0000000000000000000000000000000000000f00';
export const PRECOMPILE_SLH_VERIFY = '0x0000000000000000000000000000000000000f01';
export const PRECOMPILE_KEY_OF = '0x0000000000000000000000000000000000000f02';
export const SLH_VERIFY_GAS = 300_000n;
export const KEY_OF_GAS = 2_600n;
// Rewards are paid one block late: block N's reward and tips are credited when block N+1 executes.
// Tips collect in FEE_POT during a block. A block's execution (and state root) therefore does not
// depend on who mines it, so one candidate serves every miner and only the seal differs.
export const FEE_POT = '0x0000000000000000000000000000000000000f03';
// Precompiles that rely on elliptic curves are removed from the EVM: ecrecover (secp256k1) and the
// three BN254 operations. Shanghai rules carry no KZG or BLS12-381 precompile.
export const REMOVED_PRECOMPILES = [
  '0x0000000000000000000000000000000000000001',
  '0x0000000000000000000000000000000000000006',
  '0x0000000000000000000000000000000000000007',
  '0x0000000000000000000000000000000000000008',
];

export const DOMAIN_BLOCK = 'PQAI_BLOCK_V1'; // prefix of the seal hash
export const MAX_EXTRA_BYTES = 32;
// Difficulty (integer only, same on every node): each block multiplies the parent's difficulty by
// 2^((BLOCK_TIME - dt) / DIFF_HALF_LIFE), dt = seconds since the parent. Fast blocks raise it, and a
// stalled chain lowers it continuously with the clock: it halves every DIFF_HALF_LIFE seconds of
// silence, so the network recovers in minutes when a large miner leaves. Never under MIN_DIFFICULTY.
export const DIFF_HALF_LIFE = 40n;
