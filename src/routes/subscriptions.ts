import { Hono } from "hono";
import { db } from "../lib/db.js";
import { authMiddleware } from "../middleware/auth.js";
import { verifySubscriptionTx } from "../lib/chain-verify.js";

const subscriptions = new Hono();
subscriptions.use("*", authMiddleware);

// GET /api/subscriptions — List my active subscriptions
subscriptions.get("/", async (c) => {
  const { userId } = c.get("user");

  const subs = await db.subscription.findMany({
    where: { subscriberId: userId, status: "active" },
    include: {
      creator: {
        select: {
          id:                  true,
          username:            true,
          displayName:         true,
          subscriptionPriceWei: true,
        },
      },
    },
    orderBy: { startedAt: "desc" },
  });

  return c.json({
    subscriptions: subs.map((s) => ({
      id:                    s.id,
      creatorId:             s.creatorId,
      creatorUsername:       s.creator.username,
      creatorDisplayName:    s.creator.displayName,
      status:                s.status,
      priceWei:              s.priceWei?.toString(),
      startedAt:             s.startedAt,
      expiresAt:             s.expiresAt,
      txHash:                s.txHash,
    })),
  });
});

// POST /api/subscriptions/subscribe/:creatorId — Subscribe to a creator
//
// Architecture: user signs the subscribe() tx in MetaMask (frontend),
// then sends the txHash to the backend for verification.
// If creator has price=0, txHash is optional (free tier).
subscriptions.post("/subscribe/:creatorId", async (c) => {
  const { userId } = c.get("user");
  const creatorId  = c.req.param("creatorId");
  const body       = await c.req.json<{ txHash?: string }>();
  const txHash     = body.txHash;

  if (userId === creatorId) {
    return c.json({ error: "Cannot subscribe to yourself" }, 400);
  }

  const creator = await db.user.findUnique({ where: { id: creatorId } });
  if (!creator) {
    return c.json({ error: "Creator not found" }, 404);
  }

  // Check for existing active subscription
  const existing = await db.subscription.findUnique({
    where: { subscriberId_creatorId: { subscriberId: userId, creatorId } },
  });
  if (existing?.status === "active") {
    return c.json({ error: "Already subscribed" }, 409);
  }

  const priceWei = creator.subscriptionPriceWei;

  // If creator has a price, verify the on-chain subscription tx
  if (priceWei > 0n) {
    if (!txHash) {
      return c.json({ error: "On-chain payment required. Provide txHash." }, 402);
    }

    // Prevent tx reuse
    const txReused = await db.subscription.findFirst({
      where: { txHash, status: "active" },
    });
    if (txReused) {
      return c.json({ error: "This transaction has already been used" }, 409);
    }

    // Fetch subscriber's EVM address for event verification
    const subscriber = await db.user.findUnique({ where: { id: userId } });
    if (!subscriber?.evmAddress) {
      return c.json({ error: "Subscriber EVM wallet not linked" }, 400);
    }
    if (!creator.evmAddress) {
      return c.json({ error: "Creator EVM wallet not linked" }, 400);
    }

    const verification = await verifySubscriptionTx(
      txHash,
      creator.evmAddress,
      subscriber.evmAddress,
    );

    if (!verification.valid) {
      return c.json(
        { error: `Payment verification failed: ${verification.error}` },
        402,
      );
    }

    if (verification.error) {
      // Passed with warning (graceful degradation) — log it
      console.warn("[Sub] Verification passed with warning:", verification.error);
    }
  }

  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + 30);

  const subscription = await db.subscription.upsert({
    where: { subscriberId_creatorId: { subscriberId: userId, creatorId } },
    update: {
      status:    "active",
      priceWei,
      startedAt: new Date(),
      expiresAt,
      txHash:    txHash ?? null,
    },
    create: {
      subscriberId: userId,
      creatorId,
      status:    "active",
      priceWei,
      expiresAt,
      txHash:    txHash ?? null,
    },
  });

  return c.json({ subscription }, 201);
});

// DELETE /api/subscriptions/subscribe/:creatorId — Cancel subscription
subscriptions.delete("/subscribe/:creatorId", async (c) => {
  const { userId } = c.get("user");
  const creatorId  = c.req.param("creatorId");

  const subscription = await db.subscription.findUnique({
    where: { subscriberId_creatorId: { subscriberId: userId, creatorId } },
  });
  if (!subscription) {
    return c.json({ error: "Subscription not found" }, 404);
  }

  await db.subscription.update({
    where: { id: subscription.id },
    data:  { status: "cancelled" },
  });

  return c.json({ message: "Subscription cancelled" });
});

export default subscriptions;
