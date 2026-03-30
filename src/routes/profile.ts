import { Hono } from "hono";
import { db } from "../lib/db.js";
import { authMiddleware } from "../middleware/auth.js";

const profile = new Hono();
profile.use("*", authMiddleware);

// GET /api/profile/me
profile.get("/me", async (c) => {
  const { userId } = c.get("user");

  const user = await db.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      username: true,
      displayName: true,
      bio: true,
      xHandle: true,
      aleoAddress: true,
      evmAddress: true,
      subscriptionPriceWei: true,
      createdAt: true,
    },
  });

  if (!user) {
    return c.json({ error: "User not found" }, 404);
  }

  return c.json({
    user: {
      ...user,
      subscriptionPriceMicrocredits: user.subscriptionPriceWei.toString(), // kept for frontend compat
    },
  });
});

// PUT /api/profile/me
profile.put("/me", async (c) => {
  const { userId } = c.get("user");
  const body = await c.req.json<{
    username?: string;
    displayName?: string;
    bio?: string;
    xHandle?: string;
    subscriptionPriceMicrocredits?: number; // frontend sends as Wei value
  }>();

  if (body.username) {
    const existing = await db.user.findUnique({ where: { username: body.username } });
    if (existing && existing.id !== userId) {
      return c.json({ error: "Username already taken" }, 409);
    }
  }

  const user = await db.user.update({
    where: { id: userId },
    data: {
      ...(body.username !== undefined && { username: body.username }),
      ...(body.displayName !== undefined && { displayName: body.displayName }),
      ...(body.bio !== undefined && { bio: body.bio }),
      ...(body.xHandle !== undefined && { xHandle: body.xHandle }),
      ...(body.subscriptionPriceMicrocredits !== undefined && {
        subscriptionPriceWei: BigInt(body.subscriptionPriceMicrocredits),
      }),
    },
    select: {
      id: true,
      email: true,
      username: true,
      displayName: true,
      bio: true,
      xHandle: true,
      aleoAddress: true,
      evmAddress: true,
      subscriptionPriceWei: true,
    },
  });

  return c.json({
    user: {
      ...user,
      subscriptionPriceMicrocredits: user.subscriptionPriceWei.toString(),
    },
  });
});

// POST /api/profile/connect-wallet
// Accepts EVM address (checksummed) — kept as /connect-wallet for frontend API compat
profile.post("/connect-wallet", async (c) => {
  const { userId } = c.get("user");
  const { evmAddress } = await c.req.json<{ evmAddress?: string; aleoAddress?: string }>();

  const address = evmAddress;
  if (!address) {
    return c.json({ error: "EVM address is required" }, 400);
  }

  // Ensure the wallet isn't already connected to a different account
  const existing = await db.user.findUnique({ where: { evmAddress: address } });
  if (existing && existing.id !== userId) {
    return c.json({ error: "Wallet already connected to another account" }, 409);
  }

  const user = await db.user.update({
    where: { id: userId },
    data: { evmAddress: address },
    select: { id: true, evmAddress: true },
  });

  return c.json({ user });
});

export default profile;
