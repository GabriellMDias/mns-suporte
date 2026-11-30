import { createHash, createHmac, randomInt } from "node:crypto";
import { normalizeEmail } from "../../email-address.js";

export type MessengerIdentity = Readonly<{
  businessPhoneId: string;
  senderBusinessId?: string | null;
  senderPhone?: string | null;
}>;

const exactNumericCode = /^[0-9]{6}$/u;
const mentionedNumericCode = /(?<![0-9])[0-9]{6}(?![0-9])/gu;
// Pending codes from the preceding release remain valid until they expire.
const exactLegacyCode = /^MNS-[A-HJ-NP-Z2-9]{8}$/iu;
const mentionedLegacyCode = /MNS-[A-HJ-NP-Z2-9]{8}/giu;

export function scopeOf(messenger: MessengerIdentity): string | undefined {
  const address = messenger.senderBusinessId
    ? ["business", messenger.senderBusinessId]
    : messenger.senderPhone
      ? ["phone", messenger.senderPhone]
      : undefined;
  if (!address) return undefined;
  return createHash("sha256")
    .update(JSON.stringify([messenger.businessPhoneId, address]))
    .digest("hex");
}

export function newIdentityCode(): string {
  return String(randomInt(1_000_000)).padStart(6, "0");
}

export function mayContainNumericIdentityCode(body: string): boolean {
  return body.search(mentionedNumericCode) !== -1 && !normalizeEmail(body);
}

export function identityCodeDigest(
  secret: string,
  scope: string,
  code: string,
): string {
  return createHmac("sha256", Buffer.from(secret, "hex"))
    .update("identity-code:" + scope + ":" + code.toUpperCase())
    .digest("hex");
}

export function protectIdentityCode(
  body: string,
  messenger: MessengerIdentity,
  secret: string | undefined,
  alreadyVerified = false,
):
  | { type: "text"; body: string }
  | { type: "verification_code"; digest?: string } {
  const candidate = body.trim();
  if (
    exactLegacyCode.test(candidate) ||
    (!alreadyVerified && exactNumericCode.test(candidate))
  ) {
    const scope = scopeOf(messenger);
    return {
      type: "verification_code",
      ...(secret && scope
        ? { digest: identityCodeDigest(secret, scope, candidate) }
        : {}),
    };
  }
  const text = body.replace(mentionedLegacyCode, "[código removido]");
  return {
    type: "text",
    body:
      !alreadyVerified && mayContainNumericIdentityCode(text)
        ? text.replace(mentionedNumericCode, "[código removido]")
        : text,
  };
}
