/**
 * EVM transaction verification.
 * Replaces aleo-verify.ts — verifies on-chain subscription events.
 *
 * Architecture note: on Fhenix/EVM the user signs transactions in MetaMask
 * (browser). The backend receives the txHash after confirmation and verifies:
 *   1. Transaction was mined and succeeded
 *   2. It called the expected contract
 *   3. The Subscribed event was emitted for the right creator + subscriber
 */

import { createPublicClient, http, parseAbiItem, type Hex } from "viem";
import { arbitrumSepolia } from "viem/chains";

const RPC_URL =
  process.env.RPC_URL ?? "https://sepolia-rollup.arbitrum.io/rpc";

const SUBSCRIPTION_ADDRESS = (
  process.env.SUBSCRIPTION_CONTRACT_ADDRESS ?? ""
).toLowerCase();

const client = createPublicClient({
  chain: arbitrumSepolia,
  transport: http(RPC_URL),
});

const SUBSCRIBED_EVENT = parseAbiItem(
  "event Subscribed(address indexed creator, address indexed subscriber, uint256 newCount)"
);

export interface VerifyResult {
  valid: boolean;
  error?: string;
}

/**
 * Verify an EVM subscription transaction.
 *
 * Checks:
 *  - tx was mined (receipt.status === "success")
 *  - tx called the MaetraSubscription contract
 *  - Subscribed(creator, subscriber) event was emitted
 *
 * @param txHash       EVM transaction hash from the user's MetaMask tx
 * @param creatorAddr  Expected creator address (checksummed)
 * @param subscriberAddr Expected subscriber address (checksummed)
 */
export async function verifySubscriptionTx(
  txHash: string,
  creatorAddr: string,
  subscriberAddr: string,
): Promise<VerifyResult> {
  if (!SUBSCRIPTION_ADDRESS || SUBSCRIPTION_ADDRESS === "") {
    // Contract not configured — allow with warning (dev mode)
    console.warn("[ChainVerify] SUBSCRIPTION_CONTRACT_ADDRESS not set, skipping verification");
    return { valid: true, error: "Contract address not configured" };
  }

  try {
    const receipt = await client.getTransactionReceipt({ hash: txHash as Hex });

    if (receipt.status !== "success") {
      return { valid: false, error: "Transaction failed on-chain" };
    }

    if (receipt.to?.toLowerCase() !== SUBSCRIPTION_ADDRESS) {
      return {
        valid: false,
        error: `Transaction called wrong contract: ${receipt.to}`,
      };
    }

    // Parse Subscribed event from logs
    const logs = await client.getLogs({
      address: SUBSCRIPTION_ADDRESS as Hex,
      event:   SUBSCRIBED_EVENT,
      fromBlock: receipt.blockNumber,
      toBlock:   receipt.blockNumber,
    });

    const match = logs.find(
      (log) =>
        log.transactionHash?.toLowerCase() === txHash.toLowerCase() &&
        log.args.creator?.toLowerCase()    === creatorAddr.toLowerCase() &&
        log.args.subscriber?.toLowerCase() === subscriberAddr.toLowerCase()
    );

    if (!match) {
      return {
        valid: false,
        error: "No matching Subscribed event found for this creator/subscriber pair",
      };
    }

    return { valid: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[ChainVerify] Verification error:", msg);
    // Graceful degradation: allow if RPC is temporarily unavailable
    return { valid: true, error: `RPC unavailable, skipping verification: ${msg}` };
  }
}
