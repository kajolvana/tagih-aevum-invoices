// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Invoice} from "../../src/Invoice.sol";
import {Signing} from "../Signing.sol";

interface ITUSD8 is IERC20 {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function authorizationState(address, bytes32) external view returns (bool);
}

/// @notice Runs Invoice against the REAL tUSD8 on a local fork of Aevum testnet. No funds needed:
///         `deal` writes a balance into the fork only.
///         Run with: make test-fork   (or: forge test --match-path 'test/fork/*' --fork-url aevum --evm-version shanghai)
contract InvoiceForkTest is Test {
    ITUSD8 constant TUSD8 = ITUSD8(0x456569838f1d43009A91ebA4263147Afd7233483);

    function test_realTusd8_createAndPay() public {
        address merchant = makeAddr("merchant");
        (address buyer, uint256 key) = makeAddrAndKey("buyer");
        Invoice invoice = new Invoice(TUSD8, merchant);
        deal(address(TUSD8), buyer, 10e6);

        bytes32 id = keccak256("fork-invoice");
        vm.prank(merchant);
        invoice.createInvoice(id, 5e6, 0, "Fork invoice", "");

        vm.startPrank(buyer);
        TUSD8.approve(address(invoice), 5e6);
        invoice.pay(id);
        vm.stopPrank();

        assertEq(TUSD8.balanceOf(merchant), 5e6);
        assertEq(TUSD8.balanceOf(buyer), 5e6);
        assertTrue(invoice.isPaid(id));
    }

    function test_realTusd8_payWithAuthorization() public {
        address merchant = makeAddr("merchant");
        (address buyer, uint256 key) = makeAddrAndKey("buyer");
        Invoice invoice = new Invoice(TUSD8, merchant);
        deal(address(TUSD8), buyer, 10e6);

        bytes32 id = keccak256("fork-invoice-gasless");
        vm.prank(merchant);
        invoice.createInvoice(id, 5e6, 0, "Fork invoice gasless", "");

        uint256 deadline = block.timestamp + 1 hours;
        Signing.Auth memory a = Signing.Auth({
            from: buyer,
            to: address(invoice),
            value: 5e6,
            validAfter: 0,
            validBefore: deadline,
            nonce: invoice.authorizationNonce(id)
        });
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, key, TUSD8.DOMAIN_SEPARATOR(), a);

        vm.prank(makeAddr("relayer"));
        invoice.payWithAuthorization(id, buyer, 0, deadline, v, r, s);

        assertEq(TUSD8.balanceOf(merchant), 5e6);
        assertEq(TUSD8.balanceOf(buyer), 5e6);
        assertTrue(TUSD8.authorizationState(buyer, invoice.authorizationNonce(id)));
    }

    function test_realTusd8_exactAmountIsEnforced() public {
        // There is no amount parameter to lie about: pay() reads the invoice, and a
        // signature for any other value is rejected by the token itself.
        address merchant = makeAddr("merchant");
        (address buyer, uint256 key) = makeAddrAndKey("buyer");
        Invoice invoice = new Invoice(TUSD8, merchant);
        deal(address(TUSD8), buyer, 10e6);

        bytes32 id = keccak256("fork-invoice-exact");
        vm.prank(merchant);
        invoice.createInvoice(id, 5e6, 0, "Exact amount", "");

        uint256 deadline = block.timestamp + 1 hours;
        Signing.Auth memory a = Signing.Auth({
            from: buyer,
            to: address(invoice),
            value: 4e6, // 1 tUSD8 short of the invoice
            validAfter: 0,
            validBefore: deadline,
            nonce: invoice.authorizationNonce(id)
        });
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, key, TUSD8.DOMAIN_SEPARATOR(), a);

        vm.prank(makeAddr("relayer"));
        vm.expectRevert();
        invoice.payWithAuthorization(id, buyer, 0, deadline, v, r, s);
        assertFalse(invoice.isPaid(id));
    }
}
