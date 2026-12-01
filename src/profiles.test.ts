import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  DEFAULT_LOCAL_BASE_URL,
  PROFILES_FILE_MODE,
  listProfiles,
  loadProfiles,
  resolveAuthHeader,
  resolveProfileAuth,
  resolveProfileHeaders,
  resolveProfilesPath,
  saveProfiles,
  selectProfile,
  validateProfilesConfig,
} from "./profiles.ts";

describe("profiles", () => {
  it("loads profiles.example.json cleanly with all 5 connection modes", () => {
    const examplePath = path.resolve(process.cwd(), "profiles.example.json");
    const config = loadProfiles(examplePath);

    assert.equal(config.defaultProfile, "local");
    assert.deepEqual(Object.keys(config.profiles), [
      "local",
      "ssh-tunnel",
      "tailscale",
      "reverse-proxy",
      "opentunnel",
    ]);
    assert.equal(config.profiles.local?.baseUrl, DEFAULT_LOCAL_BASE_URL);
    assert.equal(config.profiles["ssh-tunnel"]?.kind, "ssh-tunnel");
    assert.ok(config.profiles["ssh-tunnel"]?.sshTunnel?.host);
  });

  it("falls back to default in-memory local profile when profiles.json is missing", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opencard-profiles-"));
    try {
      const config = loadProfiles({ cwd: tmpDir, env: {} });
      assert.equal(config.defaultProfile, "local");
      assert.equal(config.profiles.local?.kind, "local");
      assert.equal(config.profiles.local?.baseUrl, DEFAULT_LOCAL_BASE_URL);
      const selected = selectProfile(config);
      assert.equal(selected.name, "local");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("resolves custom path from explicit arg or OPENCARD_PROFILES env var", () => {
    assert.equal(
      resolveProfilesPath("/tmp/custom.json", { OPENCARD_PROFILES: "/tmp/env.json" }, "/work"),
      "/tmp/custom.json",
    );
    assert.equal(
      resolveProfilesPath(undefined, { OPENCARD_PROFILES: "alt/profiles.json" }, "/work"),
      "/work/alt/profiles.json",
    );
    assert.equal(resolveProfilesPath(undefined, {}, "/work"), "/work/profiles.json");
  });

  it("saves profiles.json with 0o600 permissions and strips transient Authorization headers", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opencard-save-"));
    try {
      const target = path.join(tmpDir, "nested", "profiles.json");
      const savedPath = saveProfiles(
        {
          defaultProfile: "prod",
          profiles: {
            prod: {
              kind: "reverse-proxy",
              baseUrl: "https://opencode.example.com/",
              tokenRef: { kind: "bearer", env: "OPENCODE_TOKEN" },
              headers: {
                Authorization: "Bearer should-not-be-saved",
                "X-Client": "opencard",
              },
            },
          },
        },
        target,
      );

      assert.equal(savedPath, target);
      const stat = fs.statSync(target);
      assert.equal(stat.mode & 0o777, PROFILES_FILE_MODE);

      const raw = JSON.parse(fs.readFileSync(target, "utf8")) as {
        profiles: { prod: { baseUrl: string; headers?: Record<string, string> } };
      };
      assert.equal(raw.profiles.prod.baseUrl, "https://opencode.example.com");
      assert.equal(raw.profiles.prod.headers?.Authorization, undefined);
      assert.equal(raw.profiles.prod.headers?.["X-Client"], "opencard");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("rejects literal secret keys in tokenRef on load/validate", () => {
    assert.throws(
      () =>
        validateProfilesConfig({
          profiles: {
            bad: {
              kind: "tailscale",
              baseUrl: "http://100.64.0.10:49374",
              tokenRef: {
                kind: "bearer",
                token: "literal-secret",
              },
            },
          },
        }),
      /never a literal "token" secret/,
    );
  });

  it("resolves Bearer and Basic Authorization headers from env and token files", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opencard-auth-"));
    try {
      const tokenFile = path.join(tmpDir, "api.token");
      fs.writeFileSync(tokenFile, "file-secret-123\n", { mode: 0o600 });

      const bearer = resolveAuthHeader(
        { kind: "bearer", env: "MY_TOKEN" },
        { MY_TOKEN: "env-token-abc" },
      );
      assert.equal(bearer, "Bearer env-token-abc");

      const fromFile = resolveAuthHeader({ kind: "bearer", file: tokenFile }, {});
      assert.equal(fromFile, "Bearer file-secret-123");

      const basic = resolveAuthHeader(
        { kind: "basic", env: "OPENCODE_PASSWORD" },
        { OPENCODE_PASSWORD: "pw!" },
      );
      assert.equal(
        basic,
        `Basic ${Buffer.from("opencode:pw!", "utf8").toString("base64")}`,
      );

      const headers = resolveProfileHeaders(
        {
          kind: "local",
          baseUrl: DEFAULT_LOCAL_BASE_URL,
          headers: { "X-Test": "1" },
          tokenRef: { kind: "basic", env: "OPENCODE_PASSWORD" },
        },
        { OPENCODE_PASSWORD: "pw!" },
      );
      assert.deepEqual(headers, {
        "X-Test": "1",
        Authorization: `Basic ${Buffer.from("opencode:pw!", "utf8").toString("base64")}`,
      });

      const missing = resolveProfileAuth(
        {
          kind: "tailscale",
          baseUrl: "http://100.64.0.10:49374",
          tokenRef: { kind: "bearer", env: "MISSING_ENV" },
        },
        {},
      );
      assert.equal(missing.resolved, false);
      assert.equal(missing.missingRef?.env, "MISSING_ENV");
      assert.deepEqual(missing.headers, {});
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("lists and selects profiles properly", () => {
    const config = loadProfiles(path.resolve(process.cwd(), "profiles.example.json"));
    const listed = listProfiles(config);
    assert.equal(listed.length, 5);
    assert.equal(listed.find((p) => p.isDefault)?.name, "local");

    assert.equal(selectProfile(config, "tailscale").profile.kind, "tailscale");
    assert.throws(() => selectProfile(config, "missing"), /Unknown profile "missing"/);
  });
});
