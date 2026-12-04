// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// Bridge vault on the Unsolvable chain, placed at genesis with the whole bridge reserve as its balance.
/// It never mints: `release` pays out of the reserve once `threshold` guardians have signed the release with
/// SLH-DSA (FIPS 205), each signature checked by the chain's native precompile at 0x…0f01. `lock` takes coins
/// back into the reserve for the way back to Robinhood Chain.
contract UnsolvableVault {
    address internal constant SLH_VERIFY = address(0xf01);
    uint256 internal constant SIG_BYTES = 17088;

    uint256 public threshold;                      // slot 0, set at genesis
    bytes32[3] public guardians;                   // slots 1..3, SLH-DSA-SHAKE-128f public keys, set at genesis
    mapping(bytes32 => bool) public released;      // slot 4: deposit ids already paid
    uint256 public lockNonce;                      // slot 5

    event Released(bytes32 indexed depositId, address indexed to, uint256 amount);
    event Locked(uint256 indexed nonce, address indexed from, address indexed rhRecipient, uint256 amount);

    function releaseDigest(bytes32 depositId, address to, uint256 amount) public view returns (bytes32) {
        return keccak256(abi.encodePacked("UNSOLVABLE_BRIDGE_RELEASE_V1", block.chainid, address(this), depositId, to, amount));
    }

    function release(bytes32 depositId, address to, uint256 amount, uint8[] calldata who, bytes[] calldata sigs) external {
        require(!released[depositId], "already released");
        require(who.length >= threshold && who.length == sigs.length, "not enough signatures");
        bytes32 d = releaseDigest(depositId, to, amount);
        uint256 seen;
        for (uint256 i = 0; i < who.length; i++) {
            uint256 g = who[i];
            require(g < 3, "unknown guardian");
            require(seen & (1 << g) == 0, "same guardian twice");
            seen |= 1 << g;
            require(sigs[i].length == SIG_BYTES, "bad signature length");
            (bool ok, bytes memory out) = SLH_VERIFY.staticcall(abi.encodePacked(guardians[g], d, sigs[i]));
            require(ok && out.length == 32 && uint256(bytes32(out)) == 1, "signature does not verify");
        }
        released[depositId] = true;
        emit Released(depositId, to, amount);
        (bool sent, ) = to.call{value: amount}("");
        require(sent, "payment failed");
    }

    function lock(address rhRecipient) external payable {
        require(msg.value > 0, "nothing to lock");
        require(rhRecipient != address(0), "no recipient");
        emit Locked(lockNonce++, msg.sender, rhRecipient, msg.value);
    }
}
