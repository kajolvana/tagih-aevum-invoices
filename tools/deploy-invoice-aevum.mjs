// Deploy Tagih Invoice.sol to Aevum testnet (chain 44005) with the Muse TESTNET wallet.
// Key is read from its file path at runtime and NEVER printed or logged.
// Usage: node tools/deploy-invoice-aevum.mjs
import { readFileSync } from "node:fs";
import { JsonRpcProvider, Wallet, ContractFactory } from "/home/hatch/workspace/aiprove/node_modules/ethers/lib.commonjs/ethers.js";

const RPC = "https://rpc-test.qday.info";
const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
const KEY_PATH = "/home/hatch/workspace/muse-wallet/private-key.txt";
const ARTIFACT = "/home/hatch/workspace/aevum-builder/contracts/out/Invoice.sol/Invoice.json";

const key = readFileSync(KEY_PATH, "utf8").trim();
const artifact = JSON.parse(readFileSync(ARTIFACT, "utf8"));
const provider = new JsonRpcProvider(RPC);
const wallet = new Wallet(key, provider);

const net = await provider.getNetwork();
console.log("chainId  ", net.chainId.toString());
console.log("deployer ", wallet.address);
console.log("token    ", TUSD8);
console.log("merchant ", wallet.address);
console.log("balance  ", (await provider.getBalance(wallet.address)).toString(), "wei tQDAY");

const factory = new ContractFactory(artifact.abi, artifact.bytecode, wallet);
const contract = await factory.deploy(TUSD8, wallet.address, { gasPrice: 1_000_000_000n });
console.log("deployTx ", contract.deploymentTransaction().hash);
const receipt = await contract.waitForDeployment();
const address = await contract.getAddress();
console.log("Invoice  ", address);
console.log("block    ", receipt.deploymentTransaction().blockNumber);
console.log("explorer ", `https://explorer-test.qday.info/address/${address}`);
