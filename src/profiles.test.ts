import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  DEFAULT_LOCAL_BASE_URL,
  PROFILES_FILE_MODE,
  TOKEN_DIR_MODE,
  TOKEN_FILE_MODE,
  TOKENS_DIR_NAME,
  createDefaultProfilesConfig,
  defaultTokenFilePath,
  deleteProfile,
  getAutoOpenProfile,
  getProfileTokenSummary,
  listProfiles,
  loadProfiles,
  resolveAuthHeader,
  resolveProfileAuth,
  resolveProfileHeaders,
  resolveProfilesPath,
  saveProfiles,
  selectProfile,
  setOpenOnBoot,
  upsertProfile,
  validateProfilesConfig,
  writeProfileTokenFile,
} from "./profiles.ts";

describe("profiles", () => {
  it("keeps the secret-free openOnBoot flag and lastUsedAt valid across edits", () => {
    const example = loadProfiles(path.resolve(process.cwd(), "profiles.example.json"));
    assert.equal(example.openOnBoot, "tailscale");
    assert.equal(listProfiles(example).find((p) => p.name === "tailscale")?.openOnBoot, true);
    assert.equal(example.profiles.tailscale?.lastUsedAt, "2026-01-01T12:00:00.000Z");

    assert.throws(
      () => validateProfilesConfig({ openOnBoot: "ghost", profiles: example.profiles }),
      /openOnBoot "ghost" does not match/,
    );
    assert.throws(
      () =>
        validateProfilesConfig({
          profiles: { a: { kind: "local", baseUrl: "http://x", lastUsedAt: "soon" } },
        }),
      /lastUsedAt must be an ISO date/,
    );

    const upserted = upsertProfile(example, "extra", { kind: "local", baseUrl: "http://127.0.0.1:1" });
    assert.equal(upserted.openOnBoot, "tailscale");
    assert.equal(deleteProfile(example, "tailscale").openOnBoot, undefined);
    assert.equal(setOpenOnBoot(example, "local").openOnBoot, "local");
    assert.equal("openOnBoot" in setOpenOnBoot(example, undefined), false);

    // Auto-open only when the flagged profile's credential resolves.
    assert.equal(getAutoOpenProfile(example, {}), undefined);
    assert.equal(
      getAutoOpenProfile(example, { OPENCODE_TAILSCALE_PASSWORD: "t" })?.name,
      "tailscale",
    );
    assert.equal(getAutoOpenProfile(setOpenOnBoot(example, undefined), {}), undefined);
  });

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
    const none = () => false;
    assert.equal(resolveProfilesPath(undefined, {}, "/work", "/home/me", none), "/home/me/.config/opencard/profiles.json");
    assert.equal(
      resolveProfilesPath(undefined, { XDG_CONFIG_HOME: "/cfg" }, "/work", "/home/me", none),
      "/cfg/opencard/profiles.json",
    );
    assert.equal(
      resolveProfilesPath(undefined, {}, "/work", "/home/me", (p) => p === "/work/profiles.json"),
      "/work/profiles.json",
      "an existing profiles.json in the working folder still wins",
    );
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

  it("resolves defaultTokenFilePath and sanitizes unsafe profile names", () => {
    assert.equal(TOKENS_DIR_NAME, "tokens");
    assert.equal(TOKEN_DIR_MODE, 0o700);
    assert.equal(TOKEN_FILE_MODE, 0o600);

    const profilesPath = "/tmp/opencard-cfg/profiles.json";
    assert.equal(
      defaultTokenFilePath("tailscale", profilesPath),
      "/tmp/opencard-cfg/tokens/tailscale.token",
    );
    assert.equal(
      defaultTokenFilePath("../my prod/server", profilesPath),
      "/tmp/opencard-cfg/tokens/my-prod-server.token",
    );
    assert.equal(
      defaultTokenFilePath("..", profilesPath),
      "/tmp/opencard-cfg/tokens/profile.token",
    );
    assert.throws(
      () => defaultTokenFilePath("   ", profilesPath),
      /non-empty string/,
    );
  });

  it("writes token files atomically with 0o700 dir and 0o600 file modes", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opencard-token-write-"));
    try {
      const profilesPath = path.join(tmpDir, "profiles.json");
      assert.throws(
        () => writeProfileTokenFile("prod", "", { profilesPath }),
        /must not be empty/,
      );
      assert.throws(
        () => writeProfileTokenFile("prod", "   \n", { profilesPath }),
        /must not be empty/,
      );
      assert.throws(
        () => writeProfileTokenFile("prod", "bad\nsecret", { profilesPath }),
        /newline or NUL/,
      );

      const tokenPath = writeProfileTokenFile("prod", "super-secret-value\n", {
        profilesPath,
      });
      assert.equal(tokenPath, path.join(tmpDir, "tokens", "prod.token"));

      const dirStat = fs.statSync(path.dirname(tokenPath));
      assert.equal(dirStat.mode & 0o777, TOKEN_DIR_MODE);
      const fileStat = fs.statSync(tokenPath);
      assert.equal(fileStat.mode & 0o777, TOKEN_FILE_MODE);
      assert.equal(fs.readFileSync(tokenPath, "utf8"), "super-secret-value\n");

      const header = resolveAuthHeader({ kind: "bearer", file: tokenPath }, {});
      assert.equal(header, "Bearer super-secret-value");

      const customHomeToken = writeProfileTokenFile("custom", "pw-xyz", {
        tokenPath: "~/.config/opencard/tokens/custom.token",
        homeDir: tmpDir,
      });
      assert.equal(
        customHomeToken,
        path.join(tmpDir, ".config", "opencard", "tokens", "custom.token"),
      );
      assert.equal(fs.statSync(customHomeToken).mode & 0o777, TOKEN_FILE_MODE);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("upserts and deletes profiles immutably while keeping profiles.json free of secrets", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opencard-upsert-"));
    try {
      const profilesPath = path.join(tmpDir, "profiles.json");
      const base = createDefaultProfilesConfig();
      const tokenPath = writeProfileTokenFile("workstation", "top-secret-99", {
        profilesPath,
      });

      const added = upsertProfile(
        base,
        "workstation",
        {
          kind: "tailscale",
          baseUrl: "http://100.64.0.10:49374/",
          tokenRef: { kind: "bearer", file: tokenPath },
        },
        true,
      );

      // Input config is not mutated.
      assert.equal(base.defaultProfile, "local");
      assert.equal(base.profiles.workstation, undefined);

      assert.equal(added.defaultProfile, "workstation");
      assert.equal(added.profiles.workstation?.baseUrl, "http://100.64.0.10:49374");

      saveProfiles(added, { path: profilesPath });
      const persistedText = fs.readFileSync(profilesPath, "utf8");
      assert.equal(persistedText.includes("top-secret-99"), false);

      assert.throws(
        () =>
          upsertProfile(base, "bad", {
            kind: "tailscale",
            baseUrl: "http://100.64.0.10:49374",
            tokenRef: { kind: "bearer", file: tokenPath },
            headers: { Authorization: "Bearer raw-secret" },
          }),
        /must not store a literal Authorization header/,
      );

      const afterDeleteDefault = deleteProfile(added, "workstation");
      assert.equal(afterDeleteDefault.defaultProfile, "local");
      assert.equal(afterDeleteDefault.profiles.workstation, undefined);

      assert.throws(
        () => deleteProfile(afterDeleteDefault, "local"),
        /last remaining profile/,
      );
      assert.throws(
        () => deleteProfile(afterDeleteDefault, "missing"),
        /Unknown profile "missing"/,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("summarizes profile token status without exposing raw secrets", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opencard-summary-"));
    try {
      const noneSummary = getProfileTokenSummary({
        kind: "local",
        baseUrl: DEFAULT_LOCAL_BASE_URL,
      });
      assert.deepEqual(noneSummary, {
        configured: false,
        kind: "none",
        label: "none",
      });

      const envSet = getProfileTokenSummary(
        {
          kind: "local",
          baseUrl: DEFAULT_LOCAL_BASE_URL,
          tokenRef: { kind: "basic", env: "OPENCODE_PASSWORD", username: "opencode" },
        },
        { OPENCODE_PASSWORD: "very-secret-password" },
      );
      assert.deepEqual(envSet, {
        configured: true,
        kind: "basic",
        label: "env:OPENCODE_PASSWORD (set)",
      });
      assert.equal(envSet.label.includes("very-secret-password"), false);

      const envMissing = getProfileTokenSummary(
        {
          kind: "local",
          baseUrl: DEFAULT_LOCAL_BASE_URL,
          tokenRef: { kind: "basic", env: "OPENCODE_PASSWORD" },
        },
        {},
      );
      assert.deepEqual(envMissing, {
        configured: false,
        kind: "basic",
        label: "env:OPENCODE_PASSWORD (missing)",
      });

      const tokenPath = writeProfileTokenFile("prod", "file-secret-xyz", {
        tokenPath: "~/.config/opencard/tokens/prod.token",
        homeDir: tmpDir,
      });
      const fileSaved = getProfileTokenSummary(
        {
          kind: "reverse-proxy",
          baseUrl: "https://opencode.example.com",
          tokenRef: { kind: "bearer", file: tokenPath },
        },
        {},
        tmpDir,
      );
      assert.deepEqual(fileSaved, {
        configured: true,
        kind: "bearer",
        label: "file:~/.config/opencard/tokens/prod.token (saved)",
      });
      assert.equal(fileSaved.label.includes("file-secret-xyz"), false);

      const fileMissing = getProfileTokenSummary(
        {
          kind: "reverse-proxy",
          baseUrl: "https://opencode.example.com",
          tokenRef: { kind: "bearer", file: "~/.config/opencard/tokens/absent.token" },
        },
        {},
        tmpDir,
      );
      assert.deepEqual(fileMissing, {
        configured: false,
        kind: "bearer",
        label: "file:~/.config/opencard/tokens/absent.token (missing)",
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
