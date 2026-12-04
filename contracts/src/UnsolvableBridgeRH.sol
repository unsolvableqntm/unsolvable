// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface IERC20 {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address who) external view returns (uint256);
}

/// Robinhood Chain side of the Unsolvable bridge. `deposit` takes $UNSOLVABLE into this contract; the guardians
/// then release the same amount of native coins from the reserve on Unsolvable. `release` is the way back: it pays
/// out tokens held here once `threshold` guardians have signed a lock made on Unsolvable. It never mints.
contract UnsolvableBridgeRH {
    IERC20 public immutable token;
    uint256 public immutable threshold;
    address[3] public guardians;
    uint256 public depositNonce;
    mapping(bytes32 => bool) public released;

    event Deposited(uint256 indexed nonce, address indexed from, address indexed unsolvableRecipient, uint256 amount);
    event Released(bytes32 indexed lockId, address indexed to, uint256 amount);

    constructor(IERC20 token_, address[3] memory guardians_, uint256 threshold_) {
        require(threshold_ >= 1 && threshold_ <= 3, "bad threshold");
        token = token_; guardians = guardians_; threshold = threshold_;
    }

    function deposit(uint256 amount, address unsolvableRecipient) external {
        require(amount > 0, "nothing to deposit");
        require(unsolvableRecipient != address(0), "no recipient");
        uint256 before = token.balanceOf(address(this));
        require(token.transferFrom(msg.sender, address(this), amount), "transfer failed");
        uint256 received = token.balanceOf(address(this)) - before;
        emit Deposited(depositNonce++, msg.sender, unsolvableRecipient, received);
    }

    function releaseDigest(bytes32 lockId, address to, uint256 amount) public view returns (bytes32) {
        return keccak256(abi.encodePacked("UNSOLVABLE_BRIDGE_RETURN_V1", block.chainid, address(this), lockId, to, amount));
    }

    function release(bytes32 lockId, address to, uint256 amount, bytes[] calldata sigs) external {
        require(!released[lockId], "already released");
        bytes32 d = releaseDigest(lockId, to, amount);
        uint256 seen; uint256 valid;
        for (uint256 i = 0; i < sigs.length; i++) {
            address signer = recover(d, sigs[i]);
            for (uint256 g = 0; g < 3; g++) {
                if (signer != address(0) && signer == guardians[g] && seen & (1 << g) == 0) { seen |= 1 << g; valid++; }
            }
        }
        require(valid >= threshold, "not enough guardian signatures");
        released[lockId] = true;
        emit Released(lockId, to, amount);
        require(token.transfer(to, amount), "transfer failed");
    }

    function recover(bytes32 d, bytes calldata sig) internal pure returns (address) {
        if (sig.length != 65) return address(0);
        bytes32 r = bytes32(sig[0:32]); bytes32 s = bytes32(sig[32:64]); uint8 v = uint8(sig[64]);
        if (v < 27) v += 27;
        if (uint256(s) > 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0) return address(0);
        return ecrecover(d, v, r, s);
    }
}
