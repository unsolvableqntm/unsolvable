// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;
import { UnsolvableBridgeRH, IERC20 } from "../src/UnsolvableBridgeRH.sol";
import { TestToken } from "../src/TestToken.sol";

interface Vm {
    function sign(uint256 pk, bytes32 digest) external returns (uint8 v, bytes32 r, bytes32 s);
    function addr(uint256 pk) external returns (address);
    function prank(address who) external;
    function expectRevert(bytes calldata msg_) external;
}

contract BridgeRHTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    TestToken token; UnsolvableBridgeRH bridge;
    uint256[3] keys = [uint256(0xA11CE), uint256(0xB0B), uint256(0xC4A1)];
    address user = address(0xBEEF);

    function setUp() public {
        token = new TestToken(1_000_000 ether);
        address[3] memory g = [vm.addr(keys[0]), vm.addr(keys[1]), vm.addr(keys[2])];
        bridge = new UnsolvableBridgeRH(IERC20(address(token)), g, 2);
        token.transfer(user, 1000 ether);
    }
    function sig(uint256 k, bytes32 d) internal returns (bytes memory) { (uint8 v, bytes32 r, bytes32 s) = vm.sign(k, d); return abi.encodePacked(r, s, v); }

    function test_deposit_moves_tokens_and_counts() public {
        vm.prank(user); token.approve(address(bridge), 300 ether);
        vm.prank(user); bridge.deposit(300 ether, address(0x1234));
        require(token.balanceOf(address(bridge)) == 300 ether, "bridge holds the deposit");
        require(bridge.depositNonce() == 1, "nonce counts");
    }
    function test_release_with_two_guardians_once() public {
        vm.prank(user); token.approve(address(bridge), 300 ether);
        vm.prank(user); bridge.deposit(300 ether, address(0x1234));
        bytes32 id = keccak256("lock 0"); address to = address(0xCAFE);
        bytes32 d = bridge.releaseDigest(id, to, 100 ether);
        bytes[] memory s = new bytes[](2); s[0] = sig(keys[0], d); s[1] = sig(keys[2], d);
        bridge.release(id, to, 100 ether, s);
        require(token.balanceOf(to) == 100 ether, "paid");
        vm.expectRevert(bytes("already released"));
        bridge.release(id, to, 100 ether, s);
    }
    function test_one_guardian_twice_is_not_two() public {
        vm.prank(user); token.approve(address(bridge), 300 ether);
        vm.prank(user); bridge.deposit(300 ether, address(0x1234));
        bytes32 id = keccak256("lock 1"); bytes32 d = bridge.releaseDigest(id, address(0xCAFE), 1 ether);
        bytes[] memory s = new bytes[](2); s[0] = sig(keys[1], d); s[1] = sig(keys[1], d);
        vm.expectRevert(bytes("not enough guardian signatures"));
        bridge.release(id, address(0xCAFE), 1 ether, s);
    }
    function test_stranger_and_wrong_amount_refused() public {
        vm.prank(user); token.approve(address(bridge), 300 ether);
        vm.prank(user); bridge.deposit(300 ether, address(0x1234));
        bytes32 id = keccak256("lock 2"); bytes32 d = bridge.releaseDigest(id, address(0xCAFE), 1 ether);
        bytes[] memory s = new bytes[](2); s[0] = sig(keys[0], d); s[1] = sig(0xDEAD, d);
        vm.expectRevert(bytes("not enough guardian signatures"));
        bridge.release(id, address(0xCAFE), 1 ether, s);
        s[1] = sig(keys[1], d);
        vm.expectRevert(bytes("not enough guardian signatures"));
        bridge.release(id, address(0xCAFE), 50 ether, s);
        bridge.release(id, address(0xCAFE), 1 ether, s);
        require(token.balanceOf(address(0xCAFE)) == 1 ether, "honest pair pays");
    }
}
