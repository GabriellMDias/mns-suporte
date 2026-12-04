import { describe, expect, it } from "vitest";
import {
  clientConfigFrom,
  configReference,
  parseServerConfig,
  serverConfigSchema,
  whatsappAdminFrom,
} from "../src/config.js";

describe("API configuration boundary", () => {
  it("documents every schema field exactly once", () => {
    expect(configReference.map((entry) => entry.key).sort()).toEqual(
      Object.keys(serverConfigSchema.properties).sort(),
    );
    expect(new Set(configReference.map((entry) => entry.name)).size).toBe(
      configReference.length,
    );
  });
  it("accepts the configured administrator username or email alias", () => {
    const env = {
      ORION_ENV: "test",
      MNS_ADMIN_PASSWORD_HASH:
        "scrypt:" + "0".repeat(64) + ":" + "1".repeat(128),
      MNS_ADMIN_SESSION_SECRET: "2".repeat(64),
      MNS_ADMIN_ORIGIN: "http://127.0.0.1:5173",
    };
    const alias =
      "TI+" + "local".repeat(10) + "@suporte.administrativo.example.test";
    for (const username of ["ti-local", alias]) {
      const config = parseServerConfig({
        ...env,
        MNS_ADMIN_USERNAME: username,
      });
      expect(whatsappAdminFrom(config)?.username).toBe(username);
    }
    const invalid = parseServerConfig({
      ...env,
      MNS_ADMIN_USERNAME: "ti+local",
    });
    expect(whatsappAdminFrom(invalid)).toBeUndefined();
  });

  it("requires an explicit environment before startup", () => {
    expect(() => parseServerConfig({})).toThrow("Invalid API configuration");
  });

  it("parses typed values, uses loopback defaults, and freezes the result", () => {
    const config = parseServerConfig({
      ORION_ENV: "test",
      ORION_API_PORT: "0",
      ORION_TRACE_SAMPLE_RATIO: "0.25",
    });
    expect(config).toMatchObject({
      environment: "test",
      releaseId: "local",
      host: "127.0.0.1",
      port: 0,
      traceSampleRatio: 0.25,
    });
    expect(Object.isFrozen(config)).toBe(true);
    expect(() => Object.assign(config, { port: 42 })).toThrow();
    expect(clientConfigFrom(config)).toEqual({});
    expect(Object.isFrozen(clientConfigFrom(config))).toBe(true);
  });

  it.each([
    { ORION_ENV: "other" },
    { ORION_ENV: "test", ORION_API_PORT: "abc" },
    { ORION_ENV: "test", ORION_API_PORT: "-1" },
    { ORION_ENV: "test", ORION_SHUTDOWN_TIMEOUT_MS: "0" },
    { ORION_ENV: "test", ORION_TRACE_SAMPLE_RATIO: "2" },
    { ORION_ENV: "test", ORION_RELEASE_ID: "candidate with spaces" },
    {
      ORION_ENV: "test",
      ORION_OTLP_ENDPOINT: "https://user:secret@example.test",
    },
    { ORION_ENV: "test", ORION_OTLP_ENDPOINT: "file:///tmp/collector" },
  ])("rejects unsafe or malformed configuration %#", (env) => {
    expect(() => parseServerConfig(env)).toThrow("Invalid API configuration");
  });

  it("classifies every setting and keeps the database credential restricted", () => {
    expect(
      configReference.every((item) => typeof item.secret === "boolean"),
    ).toBe(true);
    expect(
      configReference.find((item) => item.name === "ORION_DATABASE_URL"),
    ).toMatchObject({
      classification: "RESTRICTED",
      secret: true,
      visibility: "server",
    });
    expect(
      parseServerConfig({ ORION_ENV: "test", ORION_RELEASE_ID: "build.42" })
        .releaseId,
    ).toBe("build.42");
  });

  it("configures bearer verification as a complete server-only boundary independent of the database", () => {
    const identity = {
      ORION_ENV: "test",
      ORION_TOKEN_ISSUER: "https://issuer.example.test/",
      ORION_TOKEN_AUDIENCE: "example-api",
      ORION_TOKEN_JWKS_URL: "https://issuer.example.test/jwks",
    };
    expect(() => parseServerConfig(identity)).not.toThrow();
    for (const key of [
      "ORION_TOKEN_ISSUER",
      "ORION_TOKEN_AUDIENCE",
      "ORION_TOKEN_JWKS_URL",
    ])
      expect(() =>
        parseServerConfig({ ...identity, [key]: undefined }),
      ).toThrow("incomplete access-token verification");
    expect(() => parseServerConfig({ ORION_ENV: "production" })).not.toThrow();
    const databaseOnly = {
      ORION_ENV: "test",
      ORION_DATABASE_URL:
        "postgresql://runtime:synthetic@127.0.0.1:5432/example",
    };
    expect(() => parseServerConfig(databaseOnly)).not.toThrow();
    expect(
      clientConfigFrom(parseServerConfig({ ...identity, ...databaseOnly })),
    ).toEqual({});
    expect(() =>
      parseServerConfig({
        ...identity,
        ORION_ENV: "production",
        ORION_TOKEN_JWKS_URL: "http://issuer.example.test/jwks",
      }),
    ).toThrow();
    expect(() =>
      parseServerConfig({
        ...identity,
        ORION_TOKEN_JWKS_URL: "http://127.0.0.1:8080/jwks",
      }),
    ).not.toThrow();
  });

  it("does not expose migration credentials in runtime configuration", () => {
    const config = parseServerConfig({
      ORION_ENV: "test",
      ORION_MIGRATION_DATABASE_URL:
        "postgresql://migration:synthetic@127.0.0.1/example",
    });
    expect(JSON.stringify(config)).not.toContain("migration");
  });
});
