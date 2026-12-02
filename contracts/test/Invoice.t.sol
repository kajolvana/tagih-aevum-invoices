// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Invoice} from "../src/Invoice.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";
import {Signing} from "./Signing.sol";

contract InvoiceTest is Test {
    MockUSD8 token;
    Invoice invoice;
    address merchant = makeAddr("merchant");
    address buyer;
    uint256 buyerKey;
    address relayer = makeAddr("relayer");
    address stranger = makeAddr("stranger");

    bytes32 constant INV = keccak256("invoice-1");
    uint256 constant PRICE = 5e6; // 5 tUSD8

    function setUp() public {
        (buyer, buyerKey) = makeAddrAndKey("buyer");
        token = new MockUSD8();
        invoice = new Invoice(IERC20(address(token)), merchant);
        token.mint(buyer, 100e6);
    }

    function _create() internal {
        vm.prank(merchant);
        invoice.createInvoice(INV, PRICE, 0, "Jasa desain logo", "Terima kasih");
    }

    // ---------- createInvoice ----------

    function test_createInvoice_storesFieldsAndEmits() public {
        vm.prank(merchant);
        vm.expectEmit(true, true, false, true, address(invoice));
        emit Invoice.InvoiceCreated(INV, merchant, PRICE, 0, "Jasa desain logo");
        invoice.createInvoice(INV, PRICE, 0, "Jasa desain logo", "Terima kasih");

        Invoice.InvoiceData memory inv = invoice.invoiceOf(INV);
        assertEq(inv.amount, PRICE);
        assertEq(inv.dueAt, 0);
        assertEq(inv.createdAt, block.timestamp);
        assertEq(inv.paidAt, 0);
        assertEq(inv.payer, address(0));
        assertFalse(inv.paid);
        assertFalse(inv.cancelled);
        assertEq(inv.title, "Jasa desain logo");
        assertEq(inv.note, "Terima kasih");
        assertFalse(invoice.isPaid(INV));
        assertFalse(invoice.isCancelled(INV));
        assertFalse(invoice.isOverdue(INV));
    }

    function test_createInvoice_withDueDate() public {
        uint64 due = uint64(block.timestamp + 7 days);
        vm.prank(merchant);
        invoice.createInvoice(INV, PRICE, due, "Langganan bulanan", "");
        assertEq(invoice.invoiceOf(INV).dueAt, due);
        assertFalse(invoice.isOverdue(INV));
    }

    function test_createInvoice_revertsWhenNotMerchant() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Invoice.NotMerchant.selector, stranger));
        invoice.createInvoice(INV, PRICE, 0, "x", "");
    }

    function test_createInvoice_revertsOnZeroAmount() public {
        vm.prank(merchant);
        vm.expectRevert(Invoice.ZeroAmount.selector);
        invoice.createInvoice(INV, 0, 0, "x", "");
    }

    function test_createInvoice_revertsOnPastDueDate() public {
        vm.warp(1000);
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(Invoice.InvalidDueDate.selector, uint64(999)));
        invoice.createInvoice(INV, PRICE, uint64(999), "x", "");
    }

    function test_createInvoice_revertsOnDuplicateId() public {
        _create();
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(Invoice.InvoiceExists.selector, INV));
        invoice.createInvoice(INV, PRICE, 0, "x", "");
    }

    function test_constructor_rejectsZeroAddress() public {
        vm.expectRevert(Invoice.ZeroAddress.selector);
        new Invoice(IERC20(address(0)), merchant);
        vm.expectRevert(Invoice.ZeroAddress.selector);
        new Invoice(IERC20(address(token)), address(0));
    }

    // ---------- pay (approve + call): the amount is NOT a parameter ----------

    function test_pay_movesFundsAndRecords() public {
        _create();
        vm.startPrank(buyer);
        token.approve(address(invoice), PRICE);
        vm.expectEmit(true, true, false, true, address(invoice));
        emit Invoice.Paid(INV, buyer, PRICE);
        invoice.pay(INV);
        vm.stopPrank();

        assertEq(token.balanceOf(merchant), PRICE);
        assertEq(token.balanceOf(address(invoice)), 0);
        assertTrue(invoice.isPaid(INV));
        Invoice.InvoiceData memory inv = invoice.invoiceOf(INV);
        assertEq(inv.payer, buyer);
        assertEq(inv.amount, PRICE);
        assertEq(inv.paidAt, block.timestamp);
    }

    function test_pay_revertsOnUnknownInvoice() public {
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(Invoice.UnknownInvoice.selector, INV));
        invoice.pay(INV);
    }

    function test_pay_revertsOnSecondPayment() public {
        _create();
        vm.startPrank(buyer);
        token.approve(address(invoice), 2 * PRICE);
        invoice.pay(INV);
        vm.expectRevert(abi.encodeWithSelector(Invoice.AlreadyPaid.selector, INV));
        invoice.pay(INV);
        vm.stopPrank();
    }

    function test_pay_revertsWithoutApproval() public {
        _create();
        vm.prank(buyer);
        vm.expectRevert();
        invoice.pay(INV);
        assertFalse(invoice.isPaid(INV));
    }

    function test_pay_revertsWithInsufficientBalance() public {
        _create();
        address poor = makeAddr("poor");
        vm.prank(poor);
        vm.expectRevert();
        invoice.pay(INV);
    }

    // ---------- cancelInvoice ----------

    function test_cancelInvoice_merchantCanCancelUnpaid() public {
        _create();
        vm.prank(merchant);
        vm.expectEmit(true, false, false, true, address(invoice));
        emit Invoice.InvoiceCancelled(INV);
        invoice.cancelInvoice(INV);
        assertTrue(invoice.isCancelled(INV));
    }

    function test_cancelInvoice_revertsWhenNotMerchant() public {
        _create();
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Invoice.NotMerchant.selector, stranger));
        invoice.cancelInvoice(INV);
    }

    function test_cancelInvoice_revertsWhenPaid() public {
        _create();
        vm.startPrank(buyer);
        token.approve(address(invoice), PRICE);
        invoice.pay(INV);
        vm.stopPrank();
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(Invoice.AlreadyPaid.selector, INV));
        invoice.cancelInvoice(INV);
    }

    function test_cancelledInvoiceCannotBePaid() public {
        _create();
        vm.prank(merchant);
        invoice.cancelInvoice(INV);
        vm.startPrank(buyer);
        token.approve(address(invoice), PRICE);
        vm.expectRevert(abi.encodeWithSelector(Invoice.InvoiceIsCancelled.selector, INV));
        invoice.pay(INV);
        vm.stopPrank();
    }

    // ---------- overdue ----------

    function test_isOverdue_flagsLateUnpaidInvoice() public {
        uint64 due = uint64(block.timestamp + 1 days);
        vm.prank(merchant);
        invoice.createInvoice(INV, PRICE, due, "x", "");
        assertFalse(invoice.isOverdue(INV));
        vm.warp(due + 1);
        assertTrue(invoice.isOverdue(INV));
        // A late payment is still accepted; only the dashboard flags it.
        vm.startPrank(buyer);
        token.approve(address(invoice), PRICE);
        invoice.pay(INV);
        vm.stopPrank();
        assertFalse(invoice.isOverdue(INV));
        assertTrue(invoice.isPaid(INV));
    }

    function test_isOverdue_falseWithoutDueDate() public {
        _create();
        vm.warp(block.timestamp + 365 days);
        assertFalse(invoice.isOverdue(INV));
    }

    // ---------- payWithAuthorization (EIP-3009, gasless for the buyer) ----------

    function _sign(bytes32 invoiceId, uint256 value, uint256 validBefore)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        Signing.Auth memory a = Signing.Auth({
            from: buyer,
            to: address(invoice),
            value: value,
            validAfter: 0,
            validBefore: validBefore,
            nonce: invoice.authorizationNonce(invoiceId)
        });
        return Signing.signReceive(vm, buyerKey, token.DOMAIN_SEPARATOR(), a);
    }

    function test_payWithAuthorization_relayerSubmits() public {
        _create();
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(INV, PRICE, deadline);

        vm.prank(relayer); // the buyer never sends a transaction
        invoice.payWithAuthorization(INV, buyer, 0, deadline, v, r, s);

        assertEq(token.balanceOf(merchant), PRICE);
        assertEq(token.balanceOf(buyer), 95e6);
        assertEq(invoice.invoiceOf(INV).payer, buyer);
        assertTrue(invoice.isPaid(INV));
    }

    function test_payWithAuthorization_signatureIsBoundToInvoice() public {
        _create();
        bytes32 other = keccak256("invoice-2");
        vm.prank(merchant);
        invoice.createInvoice(other, PRICE, 0, "Invoice lain", "");
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(INV, PRICE, deadline);

        // Same signature, different invoice id: the nonce no longer matches, so it fails.
        vm.prank(relayer);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        invoice.payWithAuthorization(other, buyer, 0, deadline, v, r, s);
    }

    function test_payWithAuthorization_signatureForOtherAmountFails() public {
        // The payer cannot make the contract move a different amount: the signature must
        // cover exactly the invoice amount, and the contract never takes an amount argument.
        _create();
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(INV, PRICE + 1, deadline);

        vm.prank(relayer);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        invoice.payWithAuthorization(INV, buyer, 0, deadline, v, r, s);
    }

    function test_payWithAuthorization_expired() public {
        _create();
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(INV, PRICE, deadline);
        vm.warp(deadline);

        vm.expectRevert(MockUSD8.AuthorizationExpired.selector);
        invoice.payWithAuthorization(INV, buyer, 0, deadline, v, r, s);
    }

    function test_payWithAuthorization_noReplay() public {
        _create();
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(INV, PRICE, deadline);
        invoice.payWithAuthorization(INV, buyer, 0, deadline, v, r, s);

        vm.expectRevert(abi.encodeWithSelector(Invoice.AlreadyPaid.selector, INV));
        invoice.payWithAuthorization(INV, buyer, 0, deadline, v, r, s);
    }

    function test_payWithAuthorization_cancelledInvoiceReverts() public {
        _create();
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(INV, PRICE, deadline);
        vm.prank(merchant);
        invoice.cancelInvoice(INV);

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(Invoice.InvoiceIsCancelled.selector, INV));
        invoice.payWithAuthorization(INV, buyer, 0, deadline, v, r, s);
    }

    // ---------- fuzz ----------

    function testFuzz_createAndPay(uint256 amount) public {
        amount = bound(amount, 1, 100e6);
        bytes32 id = keccak256(abi.encode(amount, block.timestamp));
        vm.prank(merchant);
        invoice.createInvoice(id, amount, 0, "fuzz", "");
        vm.startPrank(buyer);
        token.approve(address(invoice), amount);
        invoice.pay(id);
        vm.stopPrank();
        assertEq(token.balanceOf(merchant), amount);
        assertEq(invoice.invoiceOf(id).amount, amount);
    }
}
