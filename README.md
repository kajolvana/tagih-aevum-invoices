# Tagih — Aevum Invoices

Invoice untuk merchant kecil, dibayar dengan **tUSD8** di **QDay Aevum testnet** (chain `44005`).
Merchant membuat invoice, mengirim link bayar ke pembeli, dan pembeli membayar **tepat sejumlah
tagihan** — tidak lebih, tidak kurang — secara standard (approve + pay) atau gasless (tanda tangan
EIP-3009, relayer yang mengirim). Kwitansi dibaca langsung dari chain.

Dibangun untuk **Aevum Builder Challenge #1** (DoraHacks, deadline submit **11 Des 2026 15:00 WIB**).

> **Judging counts activity on Aevum.** Contracts, payments and transfers must happen on Aevum testnet. Settling only on another chain doesn't count.

---

## Contents

- [Masalah yang diselesaikan](#masalah-yang-diselesaikan)
- [Cara kerja](#cara-kerja)
- [Arsitektur](#arsitektur)
- [Alamat kontrak](#alamat-kontrak)
- [Quickstart — reproduce di fork lokal (tanpa dana)](#quickstart--reproduce-di-fork-lokal-tanpa-dana)
- [Verifikasi end-to-end](#verifikasi-end-to-end)
- [Deploy ke Aevum testnet](#deploy-ke-aevum-testnet)
- [Deploy web app ke Vercel](#deploy-web-app-ke-vercel)
- [Network details](#network-details)
- [Get test tokens](#get-test-tokens)
- [Teknologi](#teknologi)
- [Batasan yang diketahui + roadmap](#batasan-yang-diketahui--roadmap)
- [Project layout](#project-layout)
- [Commands](#commands)
- [Submitting your project](#submitting-your-project)
- [Things that differ from Ethereum](#things-that-differ-from-ethereum)
- [FAQ](#faq)
- [Kredit & lisensi](#kredit--lisensi)

---

## Masalah yang diselesaikan

Warung, freelancer, dan penjual kecil di Indonesia masih menagih lewat chat: kirim nomor rekening,
pembeli transfer manual, penjual cek mutasi satu-satu. Tidak ada kwitansi yang bisa diverifikasi
pihak ketiga, dan jumlah yang dibayar bisa salah.

Stablecoin checkout generik (contohnya `Checkout.sol` di starter kit) tidak cukup untuk menagih,
karena kontraknya **tidak pernah memutuskan harga**: siapa pun bisa memanggil `pay(orderId, 1)`
dan menandai order sebagai lunas dengan 0,000001 tUSD8 — bahkan mendahului pembeli asli, yang
transaksinya lalu gagal dengan `AlreadyPaid`. Aplikasi harus memeriksa jumlah *sesudah* bayar,
dan kwitansi "lunas" saja tidak membuktikan apa-apa.

**Tagih memindahkan harga ke dalam kontrak.** Saat merchant membuat invoice, jumlahnya dikunci
di chain, terikat pada invoice id:

- `pay(invoiceId)` **tidak punya parameter jumlah** — kontrak membaca jumlah dari invoice.
- `payWithAuthorization(...)` juga tanpa jumlah — tanda tangan EIP-3009 harus mengotorisasi
  tepat jumlah invoice, dengan nonce yang terikat invoice id, jadi tidak bisa dipakai ulang
  untuk invoice lain atau jumlah lain.
- Invoice id dibuat dari 32 byte acak — tidak bisa ditebak, hanya pemilik link bayar yang bisa membayar.
- Invoice bisa dibatalkan merchant sebelum dibayar; yang dibatalkan tidak bisa dibayar lagi.
- Event `Paid(invoiceId, payer, amount)` + `invoiceOf(invoiceId)` adalah kwitansi yang bisa
  dipercaya begitu saja: jumlah di kwitansi **hanya bisa** sama dengan harga yang ditetapkan merchant.

---

## Cara kerja

**Merchant — buat invoice** (`/invoices/new`, wallet merchant):

```
merchant ── createInvoice(id, amount, dueAt, title, note) ──▶ Invoice
         id = keccak256(32 byte acak) — dibuat aplikasi, tidak bisa ditebak
         kirim link /pay/<id> ke pembeli (chat / email / QR)
```

**Pembeli — bayar lewat link** (`/pay/[invoiceId]`), dua mode:

Standard (dua transaksi, pembeli bayar gas):

```
pembeli ── approve(Invoice, amount) ──▶ tUSD8
pembeli ── pay(invoiceId) ───────────▶ Invoice ── transferFrom ──▶ merchant
```

Gasless (satu tanda tangan, pembeli tidak butuh tQDAY):

```
pembeli ── sign ReceiveWithAuthorization(from, to=Invoice, value=amount, nonce=authorizationNonce(id))
relayer ── payWithAuthorization(invoiceId, from, …, v, r, s) ──▶ Invoice
           Invoice ── receiveWithAuthorization ──▶ tUSD8 ──▶ Invoice ──▶ merchant
```

**Kwitansi** (`/receipts/invoice/[invoiceId]`): dibaca dari `Invoice.invoiceOf` + event `Paid` di
transaksi — bukan dari database aplikasi. Dashboard merchant (`/invoices`) menampilkan semua
invoice (lunas / belum / jatuh tempo / dibatalkan), total masuk, total yang masih ditagih, dan
aktivitas pembayaran terakhir.

---

## Arsitektur

```
contracts/src/Invoice.sol        satu kontrak per merchant (merchant + token immutable)
  ├─ createInvoice / cancelInvoice   (hanya merchant)
  ├─ pay / payWithAuthorization      (siapa pun, jumlah dibaca dari invoice)
  └─ invoiceOf / isPaid / isCancelled / isOverdue / authorizationNonce

contracts/src/Checkout.sol       (starter kit, tetap ada — dipakai halaman /checkout)

packages/aevum/                  chain config, invoiceAbi + checkoutAbi, EIP-3009 typed data,
                                 getLogsChunked (log limit 1.000 blok)

web/ (Next.js, wagmi + RainbowKit)
  ├─ /invoices            dashboard merchant + aktivitas pembayaran
  ├─ /invoices/new        form buat invoice
  ├─ /pay/[invoiceId]     halaman bayar (link yang dibagikan)
  ├─ /receipts/invoice/…  kwitansi dari chain
  ├─ /api/relay           relayer gasless — Checkout DAN Invoice (kind=invoice),
  │                        jumlah divalidasi ke invoice di chain, bukan harga hardcode
  └─ /checkout, /activity, /docs, /  (halaman starter kit, tetap berfungsi)
```

Relayer (`web/src/app/api/relay/route.ts`) membayar gas untuk siapa pun yang memanggilnya, jadi
ada pagarnya — dipertahankan dari starter kit, diperluas untuk invoice:

- Hanya memanggil `payWithAuthorization` di kontrak Invoice/Checkout **milikmu**, tidak pernah call lain.
- Hanya merelay jumlah yang **sama persis dengan invoice di chain** (untuk Checkout: harga yang
  ditetapkan aplikasi). Pembayaran debu untuk menghabiskan gas ditolak.
- Melewati invoice yang sudah lunas/dibatalkan/tidak ada, atau yang sedang dikirim; simulasi dulu
  sebelum mengirim, jadi tanda tangan jelek/kedaluwarsa tidak menghabiskan gas.
- Menolak key publik anvil di network sungguhan, membatasi jendela tanda tangan 1 jam, rate-limit
  per IP dan per pembayar, plus batas harian.
- **Limitnya ada di memori proses.** Untuk `next start` di satu server itu cukup. Di serverless
  (Vercel dsb.) tiap instance punya salinannya sendiri — pindahkan ke shared store (Redis, database)
  sebelum mengandalkan ini. Set `TRUSTED_IP_HEADER` ke header IP klien host-mu
  (`x-vercel-forwarded-for` di Vercel, `cf-connecting-ip` di belakang Cloudflare).

---

## Alamat kontrak

| Kontrak | Chain | Alamat |
|---|---|---|
| tUSD8 | Aevum testnet (44005) | [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483) |
| Invoice (Tagih) | Aevum testnet (44005) | [`0x21D847b98362F466FA04599b18F34c2B117aEB93`](https://explorer-test.qday.info/address/0x21D847b98362F466FA04599b18F34c2B117aEB93) — deploy tx [`0x519219b2205ee11926e737563a84dc19ec61970e7057ea1b0b7269f25988b113`](https://explorer-test.qday.info/tx/0x519219b2205ee11926e737563a84dc19ec61970e7057ea1b0b7269f25988b113), blok 4653957, 2 Des 2026. Live E2E terverifikasi: invoice demo 1,00 tUSD8 dibuat + dibayar lunas (`pay` [`0xb1552ae724d616c94857a34d9d003e0c219126c2059afd6d1d82f6b70fc4cf5b`](https://explorer-test.qday.info/tx/0xb1552ae724d616c94857a34d9d003e0c219126c2059afd6d1d82f6b70fc4cf5b), blok 4651188, `isPaid` true). |
| Invoice (Tagih) | Local fork (440050) | `0x37f40EeAfDF2cCa106a119808997624A48272A06` (merchant: anvil #0, verifikasi lokal 2 Des 2026) |
| Checkout (starter kit) | Aevum testnet (44005) | TBD (deploy bila dibutuhkan) |

**Contract verification:** verifier explorer belum berfungsi, jadi `forge verify-contract` gagal
untuk saat ini. Cantumkan alamat kontrak + link ke source (commit yang persis) di README dan
submission. Perintahnya, bila sudah kembali:

```bash
forge verify-contract <address> src/Invoice.sol:Invoice --chain-id 44005 \
  --verifier blockscout --verifier-url https://explorer-test.qday.info/api/
```

---

## Quickstart — reproduce di fork lokal (tanpa dana)

Butuh [Node 22+](https://nodejs.org), [pnpm](https://pnpm.io/installation) dan
[Foundry](https://book.getfoundry.sh/getting-started/installation) (`foundryup`).

```bash
git clone --recursive <repo-ini>
cd <repo-ini>
make install          # Solidity libs + JS packages
make check            # build, Shanghai opcode check, unit tests, fork tests, typecheck
```

Jalankan seluruh aplikasi di **salinan lokal Aevum**, dengan tUSD8 asli dan saldo test gratis:

```bash
# terminal 1: salinan lokal Aevum testnet di 127.0.0.1:8555 (chain 440050)
make fork

# terminal 2: deploy Invoice dan beri dirimu uang test
make deploy-invoice-fork              # mencetak alamat Invoice
make deal TO=<alamat wallet kamu>     # 100 tUSD8 + 10 tQDAY, hanya di fork

cp web/.env.example web/.env.local
#   NEXT_PUBLIC_NETWORKS=fork
#   NEXT_PUBLIC_INVOICE_FORK=<alamat dari deploy-invoice-fork>
#   RELAYER_PRIVATE_KEY=<key test>   (opsional: mengaktifkan mode gasless)
make dev                              # http://localhost:3000
```

Gunakan switcher **Local fork / Aevum testnet** di header aplikasi. Pertama kali memilih fork,
wallet menawarkan untuk menambahkan network "Aevum fork (local)"; setelah itu pindah network
tinggal satu klik, dan network testnet aslimu tidak tersentuh.

**Kenapa fork punya chain ID sendiri (440050):** fork menyalin state Aevum (akun, saldo, tUSD8),
tapi apa pun yang kamu tanda tangani di sana — misalnya otorisasi EIP-3009 atau permit — tidak
bisa di-replay di testnet asli, dan wallet tidak pernah mencampur keduanya. `make deploy-invoice-fork`
juga deploy dari alamat acak yang tidak ada key-nya, jadi alamat kontraknya tidak bisa diklaim
di testnet asli.

Untuk relayer lokal, key default anvil mana pun bisa dipakai (key-nya publik, jadi relayer
menolaknya di chain apa pun kecuali `make fork` dan `make anvil`). Saat menambahkan `aevum`,
isi `RELAYER_PRIVATE_KEY` dengan key wallet test yang baru.

Mau chain kosong, bukan fork? `make anvil` + `make deploy-invoice-local` men-deploy `MockUSD8`
(desimal, domain EIP-712, dan fungsi EIP-3009 sama seperti tUSD8) yang bisa di-mint siapa pun
dengan `make mint`.

> Catatan lingkungan: di VM ini `next dev`/`next build` default (Turbopack) gagal pada font loader
> `next/font/google` (`Can't resolve '@vercel/turbopack-next/internal/font/google/font'`) — masalah
> starter kit + environment, bukan kode aplikasi. Gunakan `npx next dev --webpack` /
> `npx next build --webpack` untuk menjalankan/membangun secara lokal. Di Vercel, build default
> tetap dipakai.

---

## Verifikasi end-to-end

`make check` menjalankan: build + cek opcode Shanghai, **36 unit test** (25 Invoice + 11 Checkout),
**6 fork test** melawan tUSD8 asli (3 Invoice + 3 Checkout), dan typecheck semua workspace.

Alur lengkap di fork lokal — buat invoice → bayar standard → bayar gasless via relayer → batalkan
invoice → relayer menolak jumlah yang diubah — bisa dijalankan ulang dengan:

```bash
# terminal 1: make fork ; terminal 2: make deploy-invoice-fork
# terminal 3: pnpm dev (di web/) — lihat Quickstart untuk .env.local
RPC_URL=http://127.0.0.1:8555 INVOICE_ADDRESS=0x... MERCHANT_KEY=0x... BUYER_KEY=0x... \
  pnpm example e2e-fork
```

Script itu (`examples/src/e2e-fork.ts`) hanya memakai key default anvil yang publik (fork/lokal saja).
Hasil verifikasi 2 Des 2026 (fork chain 440050, Invoice `0x37f40E…2A06`, merchant anvil #0,
buyer anvil #1, relayer anvil #2):

| Cek | Hasil |
|---|---|
| `Invoice.token()` = tUSD8 asli | ✓ `0x4565…3483` |
| Buat invoice #1 (12,50 tUSD8, jatuh tempo 7 hari) | ✓ tx `0x0c3c31a5f1e14a98f944157873a2e721bd5cb0961566b818650ea58f201fe3b4` |
| Bayar standard: merchant terima tepat 12,50 tUSD8 | ✓ tx `0x4d604e89299ff78baff00eedb2804e380146b975e13c8143d9b4bc0ee7698c67` |
| Bayar kedua invoice yang sama ditolak (`AlreadyPaid`) | ✓ |
| Buat invoice #2 (5,00 tUSD8) + bayar gasless via relayer | ✓ tx `0xc05e9c5e7d9fbdb7ac29736cbb002d4b69e16457fb1912559b1c78461c21dec8` (blok 4650219), `isPaid` true, payer = buyer |
| Buat invoice #3 lalu batalkan; bayar ditolak (`InvoiceIsCancelled`) | ✓ |
| Relayer menolak jumlah yang diubah (0,01 vs 7,00) | ✓ HTTP 400 "The amount doesn't match this invoice." |
| `next build --webpack`: 11 route, termasuk `/invoices`, `/pay/[invoiceId]`, `/receipts/invoice/[invoiceId]` | ✓ |
| Web `next start`: `/`, `/invoices`, `/invoices/new`, `/checkout`, `/activity`, `/docs`, `/pay/<id>`, `/receipts/invoice/<id>` | ✓ HTTP 200; relay GET `{"enabled":true,"relayer":"0x3C44…29BC"}` |

Invoice di fork: #1 `0xc9323f13…09046a` (lunas, standard), #2 `0xd7abe866…c9139` (lunas, gasless),
#3 `0x9226ad62…1a479` (dibatalkan), #4 `0x574e3126…531f92` (belum dibayar).

---

## Deploy ke Aevum testnet

Jauhkan key deployer dari file dan shell history. Keystore terenkripsi Foundry meminta key sekali
dan password setiap kali:

```bash
cast wallet import aevum-deployer --interactive   # paste key wallet TEST
cast wallet address --account aevum-deployer      # danai alamat ini dari faucet

make deploy-invoice-aevum ACCOUNT=aevum-deployer  # memakai tUSD8 asli; MERCHANT default = deployer
# MERCHANT=0x... make deploy-invoice-aevum ACCOUNT=aevum-deployer   untuk mengirim pembayaran ke alamat lain
```

Lalu isi `NEXT_PUBLIC_INVOICE_AEVUM` di `web/.env.local` dan tambahkan `aevum` ke `NEXT_PUBLIC_NETWORKS`.

> Gunakan wallet yang dibuat hanya untuk testing. Jangan pernah paste private key ke chat, issue, atau file yang di-commit.

---

## Deploy web app ke Vercel

Deploy kontrak dulu ([di atas](#deploy-ke-aevum-testnet)), lalu **Add New → Project** di Vercel,
import repo ini, set **Root Directory** ke `web`, dan isi variabel berikut:

| Variable | Value |
|---|---|
| `NEXT_PUBLIC_NETWORKS` | `aevum`. Online, batasi ke `aevum`: dengan `fork`/`local`, pengunjung mendapat opsi "Local fork" yang mengarah ke 127.0.0.1 *mereka sendiri*. |
| `NEXT_PUBLIC_INVOICE_AEVUM` | Alamat Invoice dari `make deploy-invoice-aevum`. |
| `TRUSTED_IP_HEADER` | `x-vercel-forwarded-for`. Relayer memakai header ini untuk rate-limit, dan pengunjung tidak bisa memalsukannya. |

Opsional, di **Project Settings → Environment Variables** (lalu redeploy):

| Variable | Value |
|---|---|
| `RELAYER_PRIVATE_KEY` | Mengaktifkan mode gasless. Wallet **baru** dengan sedikit tQDAY, jangan wallet yang menyimpan hal lain, jangan key anvil (relayer menolaknya di Aevum). Tandai Sensitive. |
| `NEXT_PUBLIC_DEPLOY_BLOCK_AEVUM` | Blok deploy-mu. Dashboard/activity mulai memindai dari sana. |
| `NEXT_PUBLIC_WC_PROJECT_ID` | Mengaktifkan WalletConnect (wallet mobile via QR). Gratis di [cloud.reown.com](https://cloud.reown.com). |
| `NEXT_PUBLIC_REPO_URL` | Repo-mu, untuk link Source di halaman Docs. |

Tetap hubungkan seluruh repo (bukan hanya `web/`): aplikasi mengimpor `packages/aevum` lewat
pnpm workspace, dan Vercel membaca `pnpm-lock.yaml` di root repo.

> **Limit relayer ada di memori.** Di Vercel tiap instance fungsi punya salinannya sendiri, jadi
> limit itu memperlambat penyerang tapi tidak menghentikannya. Simpan tQDAY sedikit saja di relayer,
> dan pindahkan limit ke shared store (misalnya Upstash Redis) bila aplikasi mendapat traffic nyata.

---

## Network details

| | |
|---|---|
| Network | QDay Aevum Testnet |
| Chain ID | `44005` |
| RPC | `https://rpc-test.qday.info` (HTTPS only, no WebSocket) |
| Explorer | https://explorer-test.qday.info |
| Gas token | tQDAY (18 decimals) |
| Gas price | about 1 gwei. 1 tQDAY covers hundreds of contract calls. |
| EVM version | **Shanghai** |
| tUSD8 | [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483), 6 decimals, USDC-style (EIP-2612 `permit`, EIP-3009 signed transfers), EIP-712 domain `name: "tUSD8"`, `version: "2"` |
| Multicall3 | `0xcA11bde05977b3631167028862bE2a173976CA11` |

Semua ini ada di [`packages/aevum/src/chain.ts`](packages/aevum/src/chain.ts) dan
[`contracts.ts`](packages/aevum/src/contracts.ts).

---

## Get test tokens

- **Discord faucet (untuk peserta Builder Challenge):** gabung [QDay Discord](https://discord.gg/bYPhjmrSfK), react ✅ di `#verify`, lalu jalankan `/faucet <alamatmu>`. Dapat **1 tQDAY + 5 tUSD8**, sekali per akun Discord dan sekali per alamat. Tidak butuh saldo Ethereum mainnet.
- **Web faucet:** https://faucet.qday.info. Cek halaman itu untuk aturannya.
- **Local fork:** `make deal TO=<address>` untuk saldo test tanpa batas. Tidak ada yang keluar dari mesinmu.

1 tQDAY sudah lebih dari cukup untuk development: deploy `Invoice` biayanya jauh di bawah 0,01 tQDAY.

---

## Teknologi

- **Solidity 0.8.24, Foundry, OpenZeppelin** — `Invoice.sol` (SafeERC20, EIP-3009), `evm_version = "shanghai"`.
- **Next.js 16 (App Router), TypeScript, wagmi + RainbowKit** — dashboard, form, halaman bayar, kwitansi.
- **viem** — client chain, EIP-712 typed data, multicall, chunked `eth_getLogs`.
- **tUSD8** — token USDC-style (6 desimal, EIP-2612 + EIP-3009) di Aevum testnet.
- **Relayer gasless** — route Next.js (`/api/relay`), EIP-3009 `receiveWithAuthorization`.

---

## Batasan yang diketahui + roadmap

**Batasan saat ini:**

- Satu kontrak = satu merchant (merchant immutable saat deploy). Merchant lain harus deploy kontrak sendiri. Ini disengaja agar sederhana dan aman untuk demo; factory multi-merchant ada di roadmap.
- Merchant yang sama tidak bisa mengubah jumlah invoice setelah dibuat — harus batalkan dan buat baru.
- Judul/catatan tersimpan on-chain sebagai string (mahal gas untuk teks panjang; dibatasi 120/280 karakter di UI).
- Dashboard memindai event dari 20.000 blok terakhir (atau dari `deployBlock` bila diisi) — untuk riwayat lebih panjang, simpan event ke database.
- Relayer limit di memori proses (lihat [Arsitektur](#arsitektur)).
- Pembayaran yang sudah lewat jatuh tempo tetap diterima (dashboard hanya menandainya) — kebijakan penolakan keterlambatan belum ada.
- Tidak ada pengingat jatuh tempo / notifikasi email — merchant harus membuka dashboard.
- Verifikasi kontrak di explorer belum tersedia (lihat [Alamat kontrak](#alamat-kontrak)).

**Roadmap singkat:**

1. Factory kontrak: satu deploy untuk banyak merchant, tiap merchant punya alamat Invoice sendiri.
2. Pembayaran sebagian (cicilan) + denda keterlambatan opsional.
3. Pengingat jatuh tempo (email/Telegram) + ekspor CSV untuk pembukuan.
4. Mode "minta persetujuan": merchant menyetujui pembayaran besar sebelum relayer mengirim.
5. Dukungan token lain di Aevum + harga dalam mata uang lokal (IDR) di UI.

---

## Project layout

```
contracts/            Foundry project
  src/Invoice.sol       kontrak Tagih (baru)
  src/Checkout.sol      kontrak contoh starter kit (tetap ada)
  src/mocks/MockUSD8.sol  tUSD8 lokal (siapa pun bisa mint)
  test/                 unit tests + test/fork (tUSD8 asli di fork)
  script/Deploy.s.sol         deploy Checkout
  script/DeployInvoice.s.sol  deploy Invoice (baru)
packages/aevum/       chain config, ABIs (invoiceAbi baru), EIP-3009 typed data, getLogsChunked
web/                  Next.js app (wagmi + RainbowKit)
  src/app/page.tsx        Setup check (starter kit)
  src/app/invoices/       dashboard merchant + form buat invoice (baru)
  src/app/pay/[invoiceId]/  halaman bayar via link (baru)
  src/app/receipts/invoice/ kwitansi invoice dari chain (baru)
  src/app/checkout/       checkout standard + gasless (starter kit)
  src/app/receipts/       kwitansi checkout (starter kit)
  src/app/activity/       event Paid, dibaca 1.000 blok per chunk
  src/app/api/relay/      relayer gasless — Checkout + Invoice
  src/app/globals.css     semua warna dan font
  src/lib/invoice.ts      helper invoice (baru)
examples/             runnable TypeScript scripts (starter kit)
  src/e2e-fork.ts       verifikasi end-to-end di fork lokal (baru)
tools/check-shanghai.mjs  menggagalkan build bila ada opcode Cancun
LICENSE, NOTICE.md     MIT license and third-party licenses
```

---

## Commands

```
make install        Fetch Solidity libs and JS packages
make build          Compile contracts and check they are Shanghai-safe
make test           Unit tests (local, no network)
make test-fork      Tests against the real tUSD8 on a local fork of Aevum
make check          Build, tests and typecheck (CI also runs pnpm build)
make anvil          Empty local chain (31337) with Aevum's EVM rules
make fork           Local copy of Aevum testnet on 127.0.0.1:8555 (chain 440050)
make deploy-local   Deploy MockUSD8 + Checkout to `make anvil`
make deploy-fork    Deploy Checkout (real tUSD8) to `make fork`
make deploy-aevum   Deploy Checkout to Aevum testnet (ACCOUNT=<keystore>)
make deploy-invoice-local   Deploy MockUSD8 + Invoice to `make anvil`
make deploy-invoice-fork    Deploy Invoice (real tUSD8) to `make fork`
make deploy-invoice-aevum   Deploy Invoice to Aevum testnet (ACCOUNT=<keystore>)
make mint           `make anvil` only: mint MockUSD8 (TO=, CHECKOUT=, AMOUNT=)
make deal           `make fork` only: give TO tUSD8 and tQDAY
make dev            Start the web app on http://localhost:3000
```

Examples (copy `examples/.env.example` to `examples/.env` first):

```bash
pnpm example check-setup      # chain, block, gas price and balances of ADDRESS
pnpm example pay-gasless      # BUYER_KEY signs, RELAYER_KEY submits
pnpm example read-payments    # every Paid event, 1,000 blocks at a time
```

---

## Submitting your project

Buat juri mudah memeriksa aktivitas on-chain-mu:

- Alamat kontrak di Aevum testnet (`44005`), dengan link explorer.
- Link ke commit persis yang kamu deploy.
- Beberapa transaction hash yang menunjukkan aplikasi bekerja (halaman kwitansi dan activity menampilkannya).
- Video demo singkat atau URL live.

Baca aturan resmi di halaman challenge DoraHacks. Aturan itu menang atas apa pun di sini.

---

## Things that differ from Ethereum

| | What happens | What to do |
|---|---|---|
| **Shanghai EVM** | Cancun opcodes (`MCOPY`, `TSTORE`/`TLOAD`, blob ops) don't exist. Code compiled for Cancun deploys fine, then reverts with `invalid opcode`. | Keep `evm_version = "shanghai"` in `foundry.toml` (already set). `make build` runs [`tools/check-shanghai.mjs`](tools/check-shanghai.mjs) to catch it. Don't use OpenZeppelin's `*Transient` contracts. |
| **anvil hides it** | A plain `anvil --fork-url` runs Cancun, so bad bytecode passes local tests. | Always add `--hardfork shanghai` (the Makefile does). |
| **1,000-block log limit** | `eth_getLogs` over more than 1,000 blocks fails. | Use `getLogsChunked` from `@aevum-kit/aevum`. Store your deploy block and start from there. |
| **No WebSocket RPC** | `watchContractEvent` over WS won't connect. | Poll over HTTPS (viem's default for `http()` transports). |
| **Explorer verification** | Not working yet. | See [Alamat kontrak](#alamat-kontrak). |
| **Legacy transactions** | The kit's scripts and relayer send legacy (type 0) transactions, the same as QDay's own faucet. | `--legacy` in `forge script`, `type: "legacy"` in viem. |

---

## FAQ

**Apakah harus memakai Checkout?** Tidak. Tagih memakai `Invoice.sol` sendiri; `Checkout` tetap ada sebagai contoh starter kit dan halaman `/checkout` tetap berfungsi.

**Bisakah pembeli membayar kurang dari tagihan?** Tidak — kontrak tidak menerima parameter jumlah. Satu-satunya jumlah yang bisa bergerak adalah jumlah invoice.

**Bisakah tanda tangan gasless dipakai ulang?** Tidak. Nonce EIP-3009 terikat pada `(kontrak, invoiceId)`, dan token menandai nonce itu sudah dipakai setelah sekali jalan. Kontrak juga menolak pembayaran kedua untuk invoice yang sama.

**Apakah merchant bisa mengubah jumlah setelah invoice dibuat?** Tidak. Hanya bisa membatalkan lalu membuat invoice baru.

**Bisakah pakai account abstraction?** Tidak wajib untuk challenge ini, dan tidak ada bundler/paymaster resmi yang didukung. Wallet biasa + pembayaran tUSD8 sudah cukup. Untuk menghemat gas pengguna, pakai mode gasless di aplikasi ini (EIP-3009 + relayer).

**Bisakah pakai Hardhat?** Ya. Set `evmVersion: "shanghai"` di pengaturan Solidity, dan `hardfork: "shanghai"` untuk network Hardhat.

**Transaksiku gagal dengan `invalid opcode`.** Kamu mengompilasi untuk Cancun. Lihat [Things that differ from Ethereum](#things-that-differ-from-ethereum).

**`eth_getLogs` error pada range besar.** Bagi menjadi chunk 1.000 blok dengan `getLogsChunked`.

**Di mana bertanya?** Di channel Builder Challenge [QDay Discord](https://discord.gg/bYPhjmrSfK) (verifikasi dulu untuk melihatnya), Senin–Jumat, 10:00–18:00 HKT.

**`pnpm audit` melaporkan advisory high di `zod` dan `decode-uri-component`.** Keduanya masuk lewat WalletConnect (`@reown/appkit-wallet` mem-pin `zod` 3.22.4; `@walletconnect/utils` 2.21 memakai `query-string`). Keduanya hanya jalan di browser, hanya tercapai bila kamu set `NEXT_PUBLIC_WC_PROJECT_ID`, dan paling buruk memperlambat tab pengguna sendiri. Route relayer tidak memuatnya.

---

## Kredit & lisensi

**Tagih** dibangun di atas **Aevum Starter Kit** (MIT, © 2026 PQA Labs) — kontrak `Checkout.sol`,
web app, package `@aevum-kit/aevum`, dan tooling Foundry/Next.js berasal dari starter kit itu
([github.com/qday-io/aevum-starter-kit](https://github.com/qday-io/aevum-starter-kit)). Lisensi MIT
starter kit dipertahankan di [LICENSE](LICENSE); lisensi pihak ketiga ada di [NOTICE.md](NOTICE.md).

Kontrak dan kode baru Tagih (`contracts/src/Invoice.sol`, `contracts/test/Invoice.t.sol`,
`contracts/test/fork/InvoiceFork.t.sol`, `contracts/script/DeployInvoice.s.sol`,
`web/src/app/invoices/`, `web/src/app/pay/`, `web/src/app/receipts/invoice/`,
`web/src/lib/invoice.ts`, `examples/src/e2e-fork.ts`, dan perubahan relayer) juga berlisensi MIT.

Aturan lisensi dari penyelenggara: boilerplate, scaffolding, dan template diizinkan selama
lisensinya memperbolehkan. Bila memakai starter kit ini, pertahankan file `LICENSE`-nya (atau
pemberitahuan copyright-nya) dan sebutkan di README — seperti yang dilakukan di sini.
