import {
  createHash,
  createHmac,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { WhatsAppAdminConfig } from "../../../config.js";
import type { Database } from "../../../database.js";

const derive = promisify(scrypt);
const lifetimeSeconds = 8 * 60 * 60;
const throttleSeconds = 60;
export const adminActor = "d4cc0198-276c-48ab-929c-0a48361c62f4";

function equal(a: string, b: string) {
  return timingSafeEqual(
    createHash("sha256").update(a).digest(),
    createHash("sha256").update(b).digest(),
  );
}

export function createAdminSession(
  store: Database,
  config: WhatsAppAdminConfig | undefined,
) {
  const secure = config?.origin.startsWith("https:") ?? false;
  const cookieName = secure ? "__Host-mns-admin" : "mns-admin";
  function digest(token: string) {
    return createHmac("sha256", config!.sessionSecret)
      .update(config!.username)
      .update(":")
      .update(config!.passwordHash)
      .update(":")
      .update(token)
      .digest("hex");
  }
  function tokenFrom(request: FastifyRequest) {
    const cookies = request.headers.cookie?.split(";") ?? [];
    const tokens = cookies
      .map((cookie) => cookie.trim())
      .filter((cookie) => cookie.startsWith(cookieName + "="));
    const token =
      tokens.length === 1 ? tokens[0].slice(cookieName.length + 1) : "";
    return /^[a-f0-9]{64}$/.test(token) ? token : undefined;
  }
  function cookie(reply: FastifyReply, value: string, maxAge: number) {
    reply.header(
      "Set-Cookie",
      cookieName +
        "=" +
        value +
        "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" +
        maxAge +
        (secure ? "; Secure" : ""),
    );
  }
  return {
    configured: !!config,
    trustedOrigin: (request: FastifyRequest) =>
      !!config && request.headers.origin === config.origin,
    async verify(request: FastifyRequest) {
      if (!config) return null;
      const token = tokenFrom(request);
      if (!token) return null;
      return store.whatsAppAdminSession.findUnique({
        where: { tokenDigest: digest(token), expiresAt: { gt: new Date() } },
        select: { expiresAt: true },
      });
    },
    async login(
      request: FastifyRequest,
      reply: FastifyReply,
      username: string,
      password: string,
    ) {
      if (!config) return null;
      const now = new Date();
      const cutoff = new Date(now.getTime() - throttleSeconds * 1000);
      // One account-wide budget shared by all replicas, independent of proxy headers.
      const allowed = await store.$queryRaw<{ attempts: number }[]>`
        INSERT INTO whatsapp_admin_throttle (id, started_at, attempts) VALUES (1, ${now}, 1)
        ON CONFLICT (id) DO UPDATE SET
          started_at = CASE WHEN whatsapp_admin_throttle.started_at <= ${cutoff} THEN ${now} ELSE whatsapp_admin_throttle.started_at END,
          attempts = CASE WHEN whatsapp_admin_throttle.started_at <= ${cutoff} THEN 1 ELSE whatsapp_admin_throttle.attempts + 1 END
        WHERE whatsapp_admin_throttle.started_at <= ${cutoff} OR whatsapp_admin_throttle.attempts < 12
        RETURNING attempts
      `;
      if (!allowed.length) {
        reply.header("Retry-After", String(throttleSeconds));
        return "limited";
      }
      const [, salt, expected] = config.passwordHash.split(":");
      const actual = (await derive(
        password,
        Buffer.from(salt, "hex"),
        64,
      )) as Buffer;
      const passwordMatches = timingSafeEqual(
        actual,
        Buffer.from(expected, "hex"),
      );
      if (!equal(username, config.username) || !passwordMatches) return null;
      const token = randomBytes(32).toString("hex");
      const expiresAt = new Date(now.getTime() + lifetimeSeconds * 1000);
      const previous = tokenFrom(request);
      await store.$transaction(async (tx) => {
        if (previous)
          await tx.whatsAppAdminSession.deleteMany({
            where: { tokenDigest: digest(previous) },
          });
        await tx.whatsAppAdminSession.create({
          data: { tokenDigest: digest(token), expiresAt },
        });
      });
      cookie(reply, token, lifetimeSeconds);
      return { username: config.username, expiresAt: expiresAt.toISOString() };
    },
    async logout(request: FastifyRequest, reply: FastifyReply) {
      const token = tokenFrom(request);
      if (config && token)
        await store.whatsAppAdminSession.deleteMany({
          where: { tokenDigest: digest(token) },
        });
      cookie(reply, "", 0);
    },
    async current(request: FastifyRequest) {
      const session = await this.verify(request);
      return session && config
        ? {
            username: config.username,
            expiresAt: session.expiresAt.toISOString(),
          }
        : null;
    },
  };
}

export type AdminSession = ReturnType<typeof createAdminSession>;
