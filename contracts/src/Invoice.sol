// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @notice EIP-3009 (USDC-style) signed transfers. tUSD8 on Aevum implements this.
interface IERC3009 {
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

/// @title Tagih — Aevum Invoices
/// @notice Invoices for small merchants, paid in tUSD8. Each invoice id can be paid once,
///         for exactly the amount the merchant set when the invoice was created.
///
///         This fixes the weakness of a bare checkout (see the starter kit's Checkout.sol):
///         there, anyone can pay any order with any amount, because the contract never
///         decides the price — the app has to check it afterwards. Here the amount lives
///         ON CHAIN, pinned to the invoice id at creation:
///           - `pay` takes NO amount argument. It reads the amount from the invoice.
///           - `payWithAuthorization` takes NO amount argument either. The EIP-3009
///             signature must authorize exactly the invoice amount, and its nonce is
///             bound to the invoice id, so it cannot be replayed onto another invoice.
///         A receipt is therefore trustworthy by construction: `Paid` + `invoiceOf`
///         can only ever show the merchant's price, never a payer-chosen number.
/// @dev Two ways to pay:
///      1. `pay`: the buyer approves this contract, then calls `pay` (two transactions,
///         buyer pays gas).
///      2. `payWithAuthorization`: the buyer signs an EIP-3009 message off-chain and
///         anyone (your backend, a relayer, the merchant) submits it. The buyer needs
///         no native gas.
///      The merchant is fixed at deploy time, like the starter kit's Checkout: one
///      contract per merchant. An invoice id must be unguessable — the app builds it
///      from 32 random bytes — so only someone with the merchant's link can pay it.
contract Invoice {
    using SafeERC20 for IERC20;

    struct InvoiceData {
        uint256 amount;
        uint64 dueAt; // 0 = no due date
        uint64 createdAt;
        uint64 paidAt;
        address payer;
        bool paid;
        bool cancelled;
        string title;
        string note;
    }

    IERC20 public immutable token;
    address public immutable merchant;

    mapping(bytes32 invoiceId => InvoiceData) private _invoices;

    event InvoiceCreated(
        bytes32 indexed invoiceId, address indexed merchant, uint256 amount, uint64 dueAt, string title
    );
    event Paid(bytes32 indexed invoiceId, address indexed payer, uint256 amount);
    event InvoiceCancelled(bytes32 indexed invoiceId);

    error NotMerchant(address caller);
    error ZeroAmount();
    error ZeroAddress();
    error InvoiceExists(bytes32 invoiceId);
    error UnknownInvoice(bytes32 invoiceId);
    error AlreadyPaid(bytes32 invoiceId);
    error InvoiceIsCancelled(bytes32 invoiceId);
    error InvalidDueDate(uint64 dueAt);

    constructor(IERC20 token_, address merchant_) {
        if (address(token_) == address(0) || merchant_ == address(0)) revert ZeroAddress();
        token = token_;
        merchant = merchant_;
    }

    /// @notice Create an invoice. Only the merchant. `dueAt` is 0 for "no due date",
    ///         otherwise a unix timestamp in the future.
    function createInvoice(
        bytes32 invoiceId,
        uint256 amount,
        uint64 dueAt,
        string calldata title,
        string calldata note
    ) external {
        if (msg.sender != merchant) revert NotMerchant(msg.sender);
        if (amount == 0) revert ZeroAmount();
        if (dueAt != 0 && dueAt <= block.timestamp) revert InvalidDueDate(dueAt);
        if (_invoices[invoiceId].createdAt != 0) revert InvoiceExists(invoiceId);

        _invoices[invoiceId] = InvoiceData({
            amount: amount,
            dueAt: dueAt,
            createdAt: uint64(block.timestamp),
            paidAt: 0,
            payer: address(0),
            paid: false,
            cancelled: false,
            title: title,
            note: note
        });
        emit InvoiceCreated(invoiceId, merchant, amount, dueAt, title);
    }

    /// @notice Cancel an unpaid invoice. Only the merchant. A cancelled invoice can never be paid.
    function cancelInvoice(bytes32 invoiceId) external {
        if (msg.sender != merchant) revert NotMerchant(msg.sender);
        InvoiceData storage inv = _invoices[invoiceId];
        if (inv.createdAt == 0) revert UnknownInvoice(invoiceId);
        if (inv.paid) revert AlreadyPaid(invoiceId);
        if (inv.cancelled) revert InvoiceIsCancelled(invoiceId);
        inv.cancelled = true;
        emit InvoiceCancelled(invoiceId);
    }

    /// @notice Pay an invoice with tokens you have approved to this contract.
    /// @dev The amount is read from the invoice — the payer cannot choose it.
    function pay(bytes32 invoiceId) external {
        InvoiceData storage inv = _invoices[invoiceId];
        if (inv.createdAt == 0) revert UnknownInvoice(invoiceId);
        if (inv.cancelled) revert InvoiceIsCancelled(invoiceId);
        if (inv.paid) revert AlreadyPaid(invoiceId);

        inv.paid = true;
        inv.payer = msg.sender;
        inv.paidAt = uint64(block.timestamp);
        emit Paid(invoiceId, msg.sender, inv.amount);
        token.safeTransferFrom(msg.sender, merchant, inv.amount);
    }

    /// @notice Pay an invoice with an EIP-3009 `ReceiveWithAuthorization` signed by `from`.
    /// @dev The signed nonce must be `authorizationNonce(invoiceId)` and the signed value
    ///      must be the invoice amount. That ties the signature to this invoice and this
    ///      exact price, so a relayer can't reuse it for another invoice or amount.
    ///      `to` in the signed message must be this contract.
    function payWithAuthorization(
        bytes32 invoiceId,
        address from,
        uint256 validAfter,
        uint256 validBefore,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        InvoiceData storage inv = _invoices[invoiceId];
        if (inv.createdAt == 0) revert UnknownInvoice(invoiceId);
        if (inv.cancelled) revert InvoiceIsCancelled(invoiceId);
        if (inv.paid) revert AlreadyPaid(invoiceId);

        inv.paid = true;
        inv.payer = from;
        inv.paidAt = uint64(block.timestamp);
        emit Paid(invoiceId, from, inv.amount);
        IERC3009(address(token)).receiveWithAuthorization(
            from, address(this), inv.amount, validAfter, validBefore, authorizationNonce(invoiceId), v, r, s
        );
        token.safeTransfer(merchant, inv.amount);
    }

    /// @notice The EIP-3009 nonce a buyer must sign to pay `invoiceId` through this contract.
    function authorizationNonce(bytes32 invoiceId) public view returns (bytes32) {
        return keccak256(abi.encode(address(this), invoiceId));
    }

    function invoiceOf(bytes32 invoiceId) external view returns (InvoiceData memory) {
        return _invoices[invoiceId];
    }

    function isPaid(bytes32 invoiceId) external view returns (bool) {
        return _invoices[invoiceId].paid;
    }

    function isCancelled(bytes32 invoiceId) external view returns (bool) {
        return _invoices[invoiceId].cancelled;
    }

    /// @notice True when the invoice exists, is unpaid, not cancelled, and its due date passed.
    function isOverdue(bytes32 invoiceId) external view returns (bool) {
        InvoiceData storage inv = _invoices[invoiceId];
        return inv.createdAt != 0 && !inv.paid && !inv.cancelled && inv.dueAt != 0
            && block.timestamp > inv.dueAt;
    }
}
