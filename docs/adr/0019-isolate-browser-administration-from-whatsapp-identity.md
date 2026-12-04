# ADR-0019: Isolate Browser Administration from WhatsApp Identity

**Status:** proposed

**Date:** 2026-12-04

## Context

This derived product needs one operator account for a same-origin internal
console. GLPI requester identity identifies employees in the WhatsApp workflow.
The foundation's optional JWT integration already protects machine-readable
link operations using issuer-granted scopes.

## Decision

The product will use an independently configured administrator account and
opaque PostgreSQL-backed browser sessions for console routes. Store only a keyed
token digest and expiry. Cookie operations require the configured browser origin
for unsafe methods. Existing JWT consumers continue through their original
verification and scope checks on the link operations.

## Rationale

A session table supports immediate logout, expiration and consistent behavior
across replicas. Separate credentials keep browser access independent of
employee verification. Missing console credentials leave the WhatsApp module
and its integrations available.

## Alternatives Considered

### Require a corporate OIDC provider for the browser

The foundation already supports JWT validation, but a browser sign-in provider
is outside this product increment. The scoped bearer boundary remains available
for existing issuer integrations independently of the new browser account.

## Consequences

- Production requires HTTPS on the same browser origin and a separately managed
  username, scrypt digest and session key.
- One account has one shared login-attempt budget and one stable audit actor.
- Changing the credentials or session signing key invalidates existing cookies.
- The existing inbox, outbound workers and GLPI requester checks retain their
  authentication sources.

## References

- [Foundation JWT boundary](0012-verify-jwt-access-tokens-at-the-first-api-boundary.md)
- [Web operations deployment and data definitions](../runbooks/web-operations.md)
