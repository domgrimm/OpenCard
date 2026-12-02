import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const PROFILE_KINDS = [
  "local",
  "ssh-tunnel",
  "tailscale",
  "reverse-proxy",
  "opentunnel",
] as const;

export type ProfileKind = (typeof PROFILE_KINDS)[number];

export const AUTH_KINDS = ["bearer", "basic", "none"] as const;

export type AuthKind = (typeof AUTH_KINDS)[number];

export interface AuthRef {
  kind: AuthKind;
  /** Environment variable name holding the token or password (e.g. OPENCODE_TOKEN, OPENCODE_PASSWORD). */
  env?: string;
  /** Path to a file containing the token or password (supports ~/ expansion). */
  file?: string;
  /** HTTP Basic auth username (defaults to "opencode"). */
  username?: string;
}

export interface SshTunnelHint {
  host: string;
  remotePort?: number;
  localPort?: number;
  command?: string;
}

export interface Profile {
  kind: ProfileKind;
  baseUrl: string;
  description?: string;
  tokenRef?: AuthRef;
  headers?: Record<string, string>;
  sshTunnel?: SshTunnelHint;
  /** ISO timestamp of the last successful connect (shown in the servers list). */
  lastUsedAt?: string;
}

export interface ProfilesConfig {
  defaultProfile?: string;
  /** Profile opened automatically after the 3s boot countdown. */
  openOnBoot?: string;
  profiles: Record<string, Profile>;
}

export type EnvMap = Record<string, string | undefined>;

export interface LoadProfilesOptions {
  path?: string;
  env?: EnvMap;
  cwd?: string;
}

export interface SaveProfilesOptions {
  path?: string;
  env?: EnvMap;
  cwd?: string;
}

export interface ProfileSummary {
  name: string;
  profile: Profile;
  isDefault: boolean;
  openOnBoot?: boolean;
}

export interface ResolvedProfileAuth {
  headers: Record<string, string>;
  authorization?: string;
  resolved: boolean;
  missingRef?: AuthRef;
}

export interface WriteProfileTokenFileOptions {
  profilesPath?: string;
  tokenPath?: string;
  env?: EnvMap;
  cwd?: string;
  homeDir?: string;
}

export interface ProfileTokenSummary {
  configured: boolean;
  kind: AuthKind;
  label: string;
}

export const DEFAULT_LOCAL_BASE_URL = "http://127.0.0.1:4096";
export const PROFILES_FILE_NAME = "profiles.json";
export const PROFILES_ENV_VAR = "OPENCARD_PROFILES";
export const PROFILES_FILE_MODE = 0o600;
export const TOKENS_DIR_NAME = "tokens";
export const TOKEN_DIR_MODE = 0o700;
export const TOKEN_FILE_MODE = 0o600;

export const DEFAULT_LOCAL_PROFILE: Profile = {
  kind: "local",
  baseUrl: DEFAULT_LOCAL_BASE_URL,
  description: "Local OpenCode server (127.0.0.1:4096)",
  tokenRef: {
    kind: "basic",
    env: "OPENCODE_PASSWORD",
    username: "opencode",
  },
};

const FORBIDDEN_SECRET_KEYS = new Set([
  "token",
  "password",
  "secret",
  "value",
  "apikey",
  "api_key",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isProfileKind(value: unknown): value is ProfileKind {
  return typeof value === "string" && (PROFILE_KINDS as readonly string[]).includes(value);
}

function isAuthKind(value: unknown): value is AuthKind {
  return typeof value === "string" && (AUTH_KINDS as readonly string[]).includes(value);
}

function expandHome(filePath: string, homeDir: string = os.homedir()): string {
  if (filePath === "~") return homeDir;
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
    return path.join(homeDir, filePath.slice(2));
  }
  return filePath;
}

function cloneProfile(profile: Profile): Profile {
  return {
    kind: profile.kind,
    baseUrl: profile.baseUrl,
    ...(profile.description !== undefined ? { description: profile.description } : {}),
    ...(profile.tokenRef !== undefined ? { tokenRef: { ...profile.tokenRef } } : {}),
    ...(profile.headers !== undefined ? { headers: { ...profile.headers } } : {}),
    ...(profile.sshTunnel !== undefined ? { sshTunnel: { ...profile.sshTunnel } } : {}),
    ...(profile.lastUsedAt !== undefined ? { lastUsedAt: profile.lastUsedAt } : {}),
  };
}

/**
 * Returns a fresh default configuration containing only the in-memory `local` profile.
 */
export function createDefaultProfilesConfig(): ProfilesConfig {
  return {
    defaultProfile: "local",
    profiles: {
      local: cloneProfile(DEFAULT_LOCAL_PROFILE),
    },
  };
}

/**
 * Resolves the profiles.json path from an explicit override, OPENCARD_PROFILES, or cwd.
 */
export function resolveProfilesPath(
  customPath?: string,
  env: EnvMap = process.env,
  cwd: string = process.cwd(),
  homeDir: string = os.homedir(),
  exists: (target: string) => boolean = fs.existsSync,
): string {
  const candidate = customPath?.trim() || env[PROFILES_ENV_VAR]?.trim();
  if (!candidate) {
    const legacy = path.resolve(cwd, PROFILES_FILE_NAME);
    // Earlier versions kept profiles.json in the working folder; keep using one that exists.
    if (exists(legacy)) return legacy;
    const configHome = env.XDG_CONFIG_HOME?.trim() || path.join(homeDir, ".config");
    return path.join(configHome, "opencard", PROFILES_FILE_NAME);
  }
  return path.resolve(cwd, expandHome(candidate, homeDir));
}

function sanitizeTokenFileName(profileName: string): string {
  const trimmed = profileName.trim();
  if (!trimmed) {
    throw new Error("Profile name must be a non-empty string");
  }
  const sanitized = trimmed
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "");
  return sanitized || "profile";
}

function formatTokenFileLabel(filePath: string, homeDir: string): string {
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
    return filePath;
  }
  const normalizedHome = homeDir.replace(/[\\/]+$/, "");
  if (!normalizedHome) {
    return filePath;
  }
  if (filePath === normalizedHome) {
    return "~";
  }
  if (
    filePath.startsWith(`${normalizedHome}/`) ||
    filePath.startsWith(`${normalizedHome}\\`)
  ) {
    return `~/${filePath.slice(normalizedHome.length + 1)}`;
  }
  return filePath;
}

/**
 * Resolves `<dirname(profilesPath)>/tokens/<safe-name>.token` for a profile's token file.
 */
export function defaultTokenFilePath(
  profileName: string,
  profilesPath?: string,
  env: EnvMap = process.env,
  cwd: string = process.cwd(),
  homeDir: string = os.homedir(),
): string {
  const resolvedProfiles = resolveProfilesPath(profilesPath, env, cwd, homeDir);
  const safeName = sanitizeTokenFileName(profileName);
  return path.join(path.dirname(resolvedProfiles), TOKENS_DIR_NAME, `${safeName}.token`);
}

function normalizeOptions(
  options?: LoadProfilesOptions | SaveProfilesOptions | string,
): { path?: string; env: EnvMap; cwd: string } {
  if (typeof options === "string") {
    return { path: options, env: process.env, cwd: process.cwd() };
  }
  return {
    path: options?.path,
    env: options?.env ?? process.env,
    cwd: options?.cwd ?? process.cwd(),
  };
}

function assertNoSecretKeys(obj: Record<string, unknown>, context: string): void {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_SECRET_KEYS.has(key.toLowerCase())) {
      throw new Error(
        `${context} must store a token reference (env/file), never a literal "${key}" secret`,
      );
    }
  }
}

function validateAuthRef(raw: unknown, profileName: string): AuthRef {
  if (!isPlainObject(raw)) {
    throw new Error(`Profile "${profileName}".tokenRef must be an object`);
  }
  assertNoSecretKeys(raw, `Profile "${profileName}".tokenRef`);

  if (!isAuthKind(raw.kind)) {
    throw new Error(
      `Profile "${profileName}".tokenRef.kind must be one of: ${AUTH_KINDS.join(", ")}`,
    );
  }
  if (raw.env !== undefined && (typeof raw.env !== "string" || raw.env.trim() === "")) {
    throw new Error(`Profile "${profileName}".tokenRef.env must be a non-empty string`);
  }
  if (raw.file !== undefined && (typeof raw.file !== "string" || raw.file.trim() === "")) {
    throw new Error(`Profile "${profileName}".tokenRef.file must be a non-empty string`);
  }
  if (raw.username !== undefined && (typeof raw.username !== "string" || raw.username.trim() === "")) {
    throw new Error(`Profile "${profileName}".tokenRef.username must be a non-empty string`);
  }

  return {
    kind: raw.kind,
    ...(raw.env !== undefined ? { env: raw.env.trim() } : {}),
    ...(raw.file !== undefined ? { file: raw.file.trim() } : {}),
    ...(raw.username !== undefined ? { username: raw.username.trim() } : {}),
  };
}

function validateSshTunnel(raw: unknown, profileName: string): SshTunnelHint {
  if (!isPlainObject(raw)) {
    throw new Error(`Profile "${profileName}".sshTunnel must be an object`);
  }
  if (typeof raw.host !== "string" || raw.host.trim() === "") {
    throw new Error(`Profile "${profileName}".sshTunnel.host must be a non-empty string`);
  }
  if (raw.remotePort !== undefined && (typeof raw.remotePort !== "number" || !Number.isInteger(raw.remotePort) || raw.remotePort <= 0 || raw.remotePort > 65535)) {
    throw new Error(`Profile "${profileName}".sshTunnel.remotePort must be a valid TCP port`);
  }
  if (raw.localPort !== undefined && (typeof raw.localPort !== "number" || !Number.isInteger(raw.localPort) || raw.localPort <= 0 || raw.localPort > 65535)) {
    throw new Error(`Profile "${profileName}".sshTunnel.localPort must be a valid TCP port`);
  }
  if (raw.command !== undefined && typeof raw.command !== "string") {
    throw new Error(`Profile "${profileName}".sshTunnel.command must be a string`);
  }

  return {
    host: raw.host.trim(),
    ...(raw.remotePort !== undefined ? { remotePort: raw.remotePort } : {}),
    ...(raw.localPort !== undefined ? { localPort: raw.localPort } : {}),
    ...(raw.command !== undefined ? { command: raw.command } : {}),
  };
}

function validateProfile(raw: unknown, name: string): Profile {
  if (!isPlainObject(raw)) {
    throw new Error(`Profile "${name}" must be an object`);
  }
  assertNoSecretKeys(raw, `Profile "${name}"`);

  if (!isProfileKind(raw.kind)) {
    throw new Error(
      `Profile "${name}".kind must be one of: ${PROFILE_KINDS.join(", ")}`,
    );
  }

  if (typeof raw.baseUrl !== "string" || raw.baseUrl.trim() === "") {
    throw new Error(`Profile "${name}".baseUrl must be a non-empty URL string`);
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(raw.baseUrl);
  } catch {
    throw new Error(`Profile "${name}".baseUrl is not a valid URL: ${raw.baseUrl}`);
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`Profile "${name}".baseUrl must use http:// or https://`);
  }

  if (raw.description !== undefined && typeof raw.description !== "string") {
    throw new Error(`Profile "${name}".description must be a string`);
  }

  const tokenRef =
    raw.tokenRef !== undefined ? validateAuthRef(raw.tokenRef, name) : undefined;

  let headers: Record<string, string> | undefined;
  if (raw.headers !== undefined) {
    if (!isPlainObject(raw.headers)) {
      throw new Error(`Profile "${name}".headers must be an object`);
    }
    headers = {};
    for (const [k, v] of Object.entries(raw.headers)) {
      if (typeof v !== "string") {
        throw new Error(`Profile "${name}".headers["${k}"] must be a string`);
      }
      if (tokenRef && k.toLowerCase() === "authorization") {
        throw new Error(
          `Profile "${name}".headers must not store a literal Authorization header when tokenRef is configured`,
        );
      }
      headers[k] = v;
    }
  }

  const sshTunnel =
    raw.sshTunnel !== undefined ? validateSshTunnel(raw.sshTunnel, name) : undefined;

  if (
    raw.lastUsedAt !== undefined &&
    (typeof raw.lastUsedAt !== "string" || Number.isNaN(Date.parse(raw.lastUsedAt)))
  ) {
    throw new Error(`Profile "${name}".lastUsedAt must be an ISO date string`);
  }

  return {
    kind: raw.kind,
    baseUrl: raw.baseUrl.trim().replace(/\/+$/, ""),
    ...(raw.description !== undefined ? { description: raw.description } : {}),
    ...(tokenRef !== undefined ? { tokenRef } : {}),
    ...(headers !== undefined ? { headers } : {}),
    ...(sshTunnel !== undefined ? { sshTunnel } : {}),
    ...(raw.lastUsedAt !== undefined ? { lastUsedAt: raw.lastUsedAt } : {}),
  };
}

/**
 * Validates an untrusted parsed JSON value into a normalized ProfilesConfig.
 */
export function validateProfilesConfig(raw: unknown): ProfilesConfig {
  if (!isPlainObject(raw)) {
    throw new Error("Profiles config must be a JSON object");
  }
  if (!isPlainObject(raw.profiles)) {
    throw new Error('Profiles config must include a "profiles" object');
  }

  const entries = Object.entries(raw.profiles);
  if (entries.length === 0) {
    throw new Error("Profiles config must define at least one profile");
  }

  const profiles: Record<string, Profile> = {};
  for (const [name, entry] of entries) {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new Error("Profile names must be non-empty strings");
    }
    profiles[trimmed] = validateProfile(entry, trimmed);
  }

  let defaultProfile: string | undefined;
  if (raw.defaultProfile !== undefined) {
    if (typeof raw.defaultProfile !== "string" || raw.defaultProfile.trim() === "") {
      throw new Error("defaultProfile must be a non-empty string");
    }
    defaultProfile = raw.defaultProfile.trim();
    if (!(defaultProfile in profiles)) {
      throw new Error(
        `defaultProfile "${defaultProfile}" does not match any configured profile (${Object.keys(profiles).join(", ")})`,
      );
    }
  }

  let openOnBoot: string | undefined;
  if (raw.openOnBoot !== undefined) {
    if (typeof raw.openOnBoot !== "string" || raw.openOnBoot.trim() === "") {
      throw new Error("openOnBoot must be a non-empty profile name");
    }
    openOnBoot = raw.openOnBoot.trim();
    if (!(openOnBoot in profiles)) {
      throw new Error(
        `openOnBoot "${openOnBoot}" does not match any configured profile (${Object.keys(profiles).join(", ")})`,
      );
    }
  }

  return {
    ...(defaultProfile !== undefined ? { defaultProfile } : {}),
    ...(openOnBoot !== undefined ? { openOnBoot } : {}),
    profiles,
  };
}

function sanitizeAuthRefForSave(ref: AuthRef): AuthRef {
  return {
    kind: ref.kind,
    ...(ref.env !== undefined ? { env: ref.env } : {}),
    ...(ref.file !== undefined ? { file: ref.file } : {}),
    ...(ref.username !== undefined ? { username: ref.username } : {}),
  };
}

function sanitizeProfileForSave(profile: Profile): Profile {
  const tokenRef = profile.tokenRef ? sanitizeAuthRefForSave(profile.tokenRef) : undefined;

  let headers: Record<string, string> | undefined;
  if (profile.headers) {
    const filtered: Record<string, string> = {};
    for (const [k, v] of Object.entries(profile.headers)) {
      // Never persist Authorization header when a tokenRef is used.
      if (tokenRef && k.toLowerCase() === "authorization") continue;
      filtered[k] = v;
    }
    if (Object.keys(filtered).length > 0) {
      headers = filtered;
    }
  }

  return {
    kind: profile.kind,
    baseUrl: profile.baseUrl,
    ...(profile.description !== undefined ? { description: profile.description } : {}),
    ...(tokenRef !== undefined ? { tokenRef } : {}),
    ...(headers !== undefined ? { headers } : {}),
    ...(profile.sshTunnel !== undefined ? { sshTunnel: { ...profile.sshTunnel } } : {}),
    ...(profile.lastUsedAt !== undefined ? { lastUsedAt: profile.lastUsedAt } : {}),
  };
}

/**
 * Strips any transient Authorization headers or unexpected secret keys before persistence.
 */
export function sanitizeProfilesConfig(config: ProfilesConfig): ProfilesConfig {
  const profiles: Record<string, Profile> = {};
  for (const [name, profile] of Object.entries(config.profiles)) {
    profiles[name] = sanitizeProfileForSave(profile);
  }
  return {
    ...(config.defaultProfile !== undefined ? { defaultProfile: config.defaultProfile } : {}),
    ...(config.openOnBoot !== undefined ? { openOnBoot: config.openOnBoot } : {}),
    profiles,
  };
}

/**
 * Loads profiles from disk, or falls back to an in-memory `local` profile if missing.
 */
export function loadProfiles(options?: LoadProfilesOptions | string): ProfilesConfig {
  const { path: customPath, env, cwd } = normalizeOptions(options);
  const filePath = resolveProfilesPath(customPath, env, cwd);

  let rawText: string;
  try {
    rawText = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    if ((err as { code?: string } | null)?.code === "ENOENT") {
      return createDefaultProfilesConfig();
    }
    throw err;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new Error(
      `Failed to parse profiles file ${filePath}: ${(err as Error).message}`,
    );
  }

  return validateProfilesConfig(parsed);
}

function writeFileAtomic(
  targetPath: string,
  payload: string,
  fileMode: number,
  dirMode: number,
  ensureDirMode: boolean = false,
): string {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true, mode: dirMode });
  if (ensureDirMode) {
    fs.chmodSync(dir, dirMode);
  }

  // Write to a sibling temp file with 0o600 before renaming so secrets/refs never expose a 0o644 window.
  const tmpPath = path.join(
    dir,
    `.${path.basename(targetPath)}.tmp-${process.pid}-${Date.now()}`,
  );

  try {
    fs.writeFileSync(tmpPath, payload, { encoding: "utf8", mode: fileMode });
    fs.chmodSync(tmpPath, fileMode);
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup failure when rethrowing primary write error.
    }
    throw err;
  }

  return targetPath;
}

/**
 * Sanitizes, validates, and atomically writes profiles.json with mode 0o600.
 */
export function saveProfiles(
  config: ProfilesConfig,
  options?: SaveProfilesOptions | string,
): string {
  const { path: customPath, env, cwd } = normalizeOptions(options);
  const targetPath = resolveProfilesPath(customPath, env, cwd);

  const sanitized = sanitizeProfilesConfig(config);
  const validated = validateProfilesConfig(sanitized);
  const payload = `${JSON.stringify(validated, null, 2)}\n`;

  return writeFileAtomic(targetPath, payload, PROFILES_FILE_MODE, TOKEN_DIR_MODE);
}

/**
 * Validates a non-empty secret, ensures the tokens directory (0o700), and atomically writes a 0o600 token file.
 */
export function writeProfileTokenFile(
  profileName: string,
  secret: string,
  options?: WriteProfileTokenFileOptions,
): string {
  if (typeof secret !== "string") {
    throw new Error("Token secret must be a string");
  }
  const normalized = secret.replace(/[\r\n]+$/, "");
  if (normalized.trim().length === 0) {
    throw new Error("Token secret must not be empty");
  }
  if (/[\r\n\0]/.test(normalized)) {
    throw new Error("Token secret must not contain newline or NUL characters");
  }

  const env = options?.env ?? process.env;
  const cwd = options?.cwd ?? process.cwd();
  const homeDir = options?.homeDir ?? os.homedir();
  const targetPath = options?.tokenPath?.trim()
    ? path.resolve(cwd, expandHome(options.tokenPath.trim(), homeDir))
    : defaultTokenFilePath(profileName, options?.profilesPath, env, cwd, homeDir);

  return writeFileAtomic(
    targetPath,
    `${normalized}\n`,
    TOKEN_FILE_MODE,
    TOKEN_DIR_MODE,
    true,
  );
}

/**
 * Returns a new validated ProfilesConfig with the named profile inserted or updated.
 */
export function upsertProfile(
  config: ProfilesConfig,
  name: string,
  profile: Profile,
  setAsDefault: boolean = false,
): ProfilesConfig {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error("Profile name must be a non-empty string");
  }

  const nextProfiles: Record<string, Profile> = {};
  for (const [existingName, existingProfile] of Object.entries(config.profiles)) {
    nextProfiles[existingName] = cloneProfile(existingProfile);
  }
  nextProfiles[trimmed] = validateProfile(profile, trimmed);

  const nextDefault = setAsDefault ? trimmed : config.defaultProfile;
  return validateProfilesConfig({
    ...(nextDefault !== undefined ? { defaultProfile: nextDefault } : {}),
    ...(config.openOnBoot !== undefined ? { openOnBoot: config.openOnBoot } : {}),
    profiles: nextProfiles,
  });
}

/**
 * Returns a new validated ProfilesConfig with the named profile removed.
 */
export function deleteProfile(config: ProfilesConfig, name: string): ProfilesConfig {
  const trimmed = name.trim();
  if (!trimmed || !(trimmed in config.profiles)) {
    throw new Error(
      `Unknown profile "${trimmed || name}". Available profiles: ${Object.keys(config.profiles).join(", ")}`,
    );
  }

  const nextProfiles: Record<string, Profile> = {};
  for (const [existingName, existingProfile] of Object.entries(config.profiles)) {
    if (existingName !== trimmed) {
      nextProfiles[existingName] = cloneProfile(existingProfile);
    }
  }

  const remainingNames = Object.keys(nextProfiles);
  if (remainingNames.length === 0) {
    throw new Error("Cannot delete the last remaining profile");
  }

  let nextDefault = config.defaultProfile;
  if (nextDefault === trimmed) {
    nextDefault = "local" in nextProfiles ? "local" : remainingNames[0];
  }
  const nextOpenOnBoot = config.openOnBoot === trimmed ? undefined : config.openOnBoot;

  return validateProfilesConfig({
    ...(nextDefault !== undefined ? { defaultProfile: nextDefault } : {}),
    ...(nextOpenOnBoot !== undefined ? { openOnBoot: nextOpenOnBoot } : {}),
    profiles: nextProfiles,
  });
}

/**
 * Lists all configured profiles with their default status.
 */
export function listProfiles(config: ProfilesConfig): ProfileSummary[] {
  const entries = Object.entries(config.profiles);
  const effectiveDefault =
    config.defaultProfile ?? ("local" in config.profiles ? "local" : entries[0]?.[0]);

  return entries.map(([name, profile]) => ({
    name,
    profile,
    isDefault: name === effectiveDefault,
    ...(config.openOnBoot === name ? { openOnBoot: true } : {}),
  }));
}

/**
 * Returns a new validated ProfilesConfig with `openOnBoot` set to `name`
 * (or cleared when `name` is undefined).
 */
export function setOpenOnBoot(config: ProfilesConfig, name: string | undefined): ProfilesConfig {
  const { openOnBoot: _previous, ...rest } = config;
  return validateProfilesConfig(name === undefined ? rest : { ...rest, openOnBoot: name });
}

/**
 * Returns the profile marked to open on boot when its credentials resolve,
 * so the boot countdown never starts for a profile that would fail auth.
 */
export function getAutoOpenProfile(
  config: ProfilesConfig,
  env: EnvMap = process.env,
  homeDir: string = os.homedir(),
): { name: string; profile: Profile } | undefined {
  const name = config.openOnBoot;
  const profile = name !== undefined ? config.profiles[name] : undefined;
  if (name === undefined || !profile) {
    return undefined;
  }
  try {
    return resolveProfileAuth(profile, env, homeDir).resolved ? { name, profile } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Selects a profile by explicit name, config.defaultProfile, `local`, or first entry.
 */
export function selectProfile(
  config: ProfilesConfig,
  name?: string,
): { name: string; profile: Profile } {
  const names = Object.keys(config.profiles);
  if (names.length === 0) {
    throw new Error("No profiles configured");
  }

  const requested = name?.trim();
  const target =
    requested || config.defaultProfile || ("local" in config.profiles ? "local" : names[0]);
  if (!target) {
    throw new Error("No profiles configured");
  }

  const profile = config.profiles[target];
  if (!profile) {
    throw new Error(
      `Unknown profile "${target}". Available profiles: ${names.join(", ")}`,
    );
  }

  return { name: target, profile };
}

/**
 * Resolves a secret string from an AuthRef (env var first, then token file).
 */
export function resolveToken(
  ref?: AuthRef,
  env: EnvMap = process.env,
  homeDir: string = os.homedir(),
): string | undefined {
  if (!ref || ref.kind === "none") {
    return undefined;
  }

  if (ref.env) {
    const envVal = env[ref.env];
    if (typeof envVal === "string" && envVal.length > 0) {
      return envVal;
    }
  }

  if (ref.file) {
    const resolvedPath = expandHome(ref.file, homeDir);
    try {
      const content = fs.readFileSync(resolvedPath, "utf8").replace(/[\r\n]+$/, "");
      if (content.length > 0) {
        return content;
      }
    } catch (err) {
      if ((err as { code?: string } | null)?.code !== "ENOENT") {
        throw err;
      }
    }
  }

  return undefined;
}

/**
 * Resolves an HTTP Authorization header value (`Bearer <token>` or `Basic <base64>`).
 */
export function resolveAuthHeader(
  ref?: AuthRef,
  env: EnvMap = process.env,
  homeDir: string = os.homedir(),
): string | undefined {
  if (!ref || ref.kind === "none") {
    return undefined;
  }

  const secret = resolveToken(ref, env, homeDir);
  if (!secret) {
    return undefined;
  }

  if (ref.kind === "bearer") {
    return `Bearer ${secret}`;
  }

  const username = ref.username || "opencode";
  const encoded = Buffer.from(`${username}:${secret}`, "utf8").toString("base64");
  return `Basic ${encoded}`;
}

/**
 * Resolves runtime HTTP headers and auth resolution status for a profile.
 */
export function resolveProfileAuth(
  profile: Profile,
  env: EnvMap = process.env,
  homeDir: string = os.homedir(),
): ResolvedProfileAuth {
  const headers: Record<string, string> = {};
  if (profile.headers) {
    for (const [k, v] of Object.entries(profile.headers)) {
      headers[k] = v;
    }
  }

  const ref = profile.tokenRef;
  if (!ref || ref.kind === "none") {
    return { headers, resolved: true };
  }

  const authorization = resolveAuthHeader(ref, env, homeDir);
  if (!authorization) {
    return { headers, resolved: false, missingRef: ref };
  }

  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === "authorization") {
      delete headers[key];
    }
  }
  headers.Authorization = authorization;

  return { headers, authorization, resolved: true };
}

/**
 * Convenience helper returning ready-to-use HTTP headers for `@opencode/client`.
 */
export function resolveProfileHeaders(
  profile: Profile,
  env: EnvMap = process.env,
  homeDir: string = os.homedir(),
): Record<string, string> {
  return resolveProfileAuth(profile, env, homeDir).headers;
}

/**
 * Summarizes a profile's auth configuration and availability without ever returning the raw secret.
 */
export function getProfileTokenSummary(
  profile: Profile,
  env: EnvMap = process.env,
  homeDir: string = os.homedir(),
): ProfileTokenSummary {
  const ref = profile.tokenRef;
  if (!ref || ref.kind === "none") {
    return { configured: false, kind: "none", label: "none" };
  }

  if (ref.env) {
    const envVal = env[ref.env];
    if (typeof envVal === "string" && envVal.length > 0) {
      return {
        configured: true,
        kind: ref.kind,
        label: `env:${ref.env} (set)`,
      };
    }
  }

  if (ref.file) {
    const displayPath = formatTokenFileLabel(ref.file, homeDir);
    let hasSecret = false;
    let readError = false;
    try {
      const secret = resolveToken({ kind: ref.kind, file: ref.file }, env, homeDir);
      hasSecret = Boolean(secret && secret.length > 0);
    } catch {
      readError = true;
    }
    if (hasSecret) {
      return {
        configured: true,
        kind: ref.kind,
        label: `file:${displayPath} (saved)`,
      };
    }
    if (readError) {
      return {
        configured: false,
        kind: ref.kind,
        label: `file:${displayPath} (unreadable)`,
      };
    }
    if (!ref.env) {
      return {
        configured: false,
        kind: ref.kind,
        label: `file:${displayPath} (missing)`,
      };
    }
    return {
      configured: false,
      kind: ref.kind,
      label: `env:${ref.env} / file:${displayPath} (missing)`,
    };
  }

  if (ref.env) {
    return {
      configured: false,
      kind: ref.kind,
      label: `env:${ref.env} (missing)`,
    };
  }

  return {
    configured: false,
    kind: ref.kind,
    label: `${ref.kind} (unconfigured)`,
  };
}
