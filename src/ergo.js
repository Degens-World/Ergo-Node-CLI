import { createWriteStream, existsSync, openSync, readdirSync } from "node:fs";
import { mkdir, open, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import blakejs from "blakejs";
import semver from "semver";

import { PROFILES_HOME, updateProfile, upsertProfile } from "./storage.js";

const { blake2bHex } = blakejs;

const RELEASE_REPO = "ergoplatform/ergo";
const RELEASES_API = `https://api.github.com/repos/${RELEASE_REPO}/releases`;

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function normalizePathForConfig(filePath) {
  return filePath.replace(/\\/g, "/");
}

async function pathExists(targetPath) {
  try {
    await stat(targetPath);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") {
      return false;
    }

    throw error;
  }
}

export function getDefaultApiPort(network) {
  return network === "testnet" ? 9052 : 9053;
}

export function getDefaultProfileHome(name) {
  return path.join(PROFILES_HOME, name);
}

export function inferVersionFromJar(jarPath) {
  const match = path.basename(jarPath).match(/^ergo-(.+)\.jar$/i);
  return match?.[1] ?? null;
}

export function createApiKeyHash(apiKey) {
  return blake2bHex(apiKey, undefined, 32);
}

export function buildApiBaseUrl(profile) {
  const host = profile.api?.host ?? "127.0.0.1";
  const port = profile.api?.port ?? getDefaultApiPort(profile.network);
  return `http://${host}:${port}`;
}

export function buildPanelUrl(profile) {
  return `${buildApiBaseUrl(profile)}/panel`;
}

export function buildSwaggerUrl(profile) {
  return `${buildApiBaseUrl(profile)}/swagger`;
}

function buildApiHeaders(profile, authenticated) {
  const headers = {
    Accept: "application/json",
  };

  if (authenticated && profile.api?.apiKey) {
    headers.api_key = profile.api.apiKey;
  }

  return headers;
}

async function requestJson(profile, endpoint, options = {}) {
  const { authenticated = false, method = "GET", body } = options;
  const response = await fetch(`${buildApiBaseUrl(profile)}${endpoint}`, {
    method,
    headers: {
      ...buildApiHeaders(profile, authenticated),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const contentType = response.headers.get("content-type") ?? "";
  const payload = contentType.includes("application/json")
    ? await response.json()
    : await response.text();

  if (!response.ok) {
    const message =
      typeof payload === "string"
        ? payload
        : payload?.reason ?? payload?.detail ?? JSON.stringify(payload);
    throw new Error(`Request ${endpoint} failed: ${response.status} ${message}`);
  }

  return payload;
}

async function fetchRelease(version) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "ergo-node-cli",
  };

  const candidates = version
    ? [`${RELEASES_API}/tags/v${version}`, `${RELEASES_API}/tags/${version}`]
    : [`${RELEASES_API}/latest`];

  let lastError = null;
  for (const candidate of candidates) {
    const response = await fetch(candidate, { headers });
    if (response.ok) {
      const release = await response.json();
      const assets = Array.isArray(release.assets) ? release.assets : [];
      const jarAsset =
        assets.find((asset) => /^ergo-.*\.jar$/i.test(asset.name)) ?? null;

      if (!jarAsset) {
        throw new Error("No Ergo node JAR asset was found in the selected release.");
      }

      return {
        version: String(release.tag_name ?? "").replace(/^v/, ""),
        rawTag: release.tag_name,
        jarAsset,
      };
    }

    lastError = new Error(
      `GitHub release lookup failed with status ${response.status}.`,
    );
  }

  throw lastError ?? new Error("Unable to resolve the requested Ergo release.");
}

async function downloadToFile(url, targetPath) {
  const response = await fetch(url, {
    headers: {
      Accept: "application/octet-stream",
      "User-Agent": "ergo-node-cli",
    },
  });

  if (!response.ok || !response.body) {
    throw new Error(`Download failed: ${response.status} ${response.statusText}`);
  }

  await mkdir(path.dirname(targetPath), { recursive: true });
  const body = Readable.fromWeb(response.body);
  const file = createWriteStream(targetPath);
  await pipeline(body, file);
}

function buildManagedConfig(profile) {
  const dataDir = normalizePathForConfig(path.join(profile.homeDir, "data"));
  const walletDir = normalizePathForConfig(
    path.join(profile.homeDir, "wallet", "keystore"),
  );
  const apiKeyHash = createApiKeyHash(profile.api.apiKey);
  const bindAddress = `${profile.api.host}:${profile.api.port}`;

  return `ergo {
  directory = "${dataDir}"

  node {
    mining = false
  }

  wallet {
    secretStorage {
      secretDir = "${walletDir}"
    }
  }
}

scorex {
  restApi {
    bindAddress = "${bindAddress}"
    apiKeyHash = "${apiKeyHash}"
  }

  network {
    nodeName = "${profile.name}"
  }
}
`;
}

async function persistManagedConfig(profile) {
  await mkdir(path.dirname(profile.confPath), { recursive: true });
  await mkdir(path.join(profile.homeDir, "data"), { recursive: true });
  await mkdir(path.join(profile.homeDir, "wallet", "keystore"), {
    recursive: true,
  });
  await writeFile(profile.confPath, buildManagedConfig(profile), "utf8");
}

function resolveAssetTargetPath(profileHome, version) {
  return path.join(profileHome, "bin", `ergo-${version}.jar`);
}

export async function createManagedProfile(options) {
  const profileHome = options.homeDir ?? getDefaultProfileHome(options.name);
  const release = await fetchRelease(options.version);
  const jarPath = resolveAssetTargetPath(profileHome, release.version);

  if (!(await pathExists(jarPath))) {
    await downloadToFile(release.jarAsset.browser_download_url, jarPath);
  }

  const profile = {
    name: options.name,
    kind: "managed",
    network: options.network,
    homeDir: profileHome,
    jarPath,
    confPath: path.join(profileHome, "config", "ergo.conf"),
    javaPath: options.javaPath ?? "java",
    heapMb: Number(options.heapMb),
    version: release.version,
    api: {
      host: options.apiHost,
      port: Number(options.apiPort),
      apiKey: options.apiKey,
    },
    releaseRepo: RELEASE_REPO,
    runtime: {
      pid: null,
      startedAt: null,
      logPath: path.join(profileHome, "logs", "node.log"),
      errorLogPath: path.join(profileHome, "logs", "node-error.log"),
      command: null,
    },
  };

  await mkdir(path.join(profileHome, "logs"), { recursive: true });
  await persistManagedConfig(profile);
  return upsertProfile(profile);
}

export async function registerExistingProfile(options) {
  if (!(await pathExists(options.jarPath))) {
    throw new Error(`JAR not found: ${options.jarPath}`);
  }

  if (!(await pathExists(options.confPath))) {
    throw new Error(`Config file not found: ${options.confPath}`);
  }

  const profile = {
    name: options.name,
    kind: "existing",
    network: options.network,
    homeDir: options.homeDir,
    jarPath: options.jarPath,
    confPath: options.confPath,
    javaPath: options.javaPath ?? "java",
    heapMb: Number(options.heapMb),
    version: inferVersionFromJar(options.jarPath),
    api: {
      host: options.apiHost,
      port: Number(options.apiPort),
      apiKey: options.apiKey,
    },
    releaseRepo: RELEASE_REPO,
    runtime: {
      pid: null,
      startedAt: null,
      logPath:
        options.logPath ?? path.join(options.homeDir, "logs", "node.log"),
      errorLogPath:
        options.errorLogPath ??
        path.join(options.homeDir, "logs", "node-error.log"),
      command: null,
    },
  };

  await mkdir(path.dirname(profile.runtime.logPath), { recursive: true });
  await mkdir(path.dirname(profile.runtime.errorLogPath), { recursive: true });
  return upsertProfile(profile);
}

export function isProcessRunning(pid) {
  if (!pid) {
    return false;
  }

  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function killProcess(pid) {
  if (!pid) {
    return;
  }

  if (process.platform === "win32") {
    await new Promise((resolve, reject) => {
      const child = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });

      child.on("exit", (code) => {
        if (code === 0 || code === 128 || code === 255) {
          resolve();
          return;
        }

        reject(new Error(`taskkill exited with code ${code}.`));
      });
      child.on("error", reject);
    });
    return;
  }

  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    process.kill(pid, "SIGTERM");
  }
}

async function readTail(filePath, lineCount = 25) {
  if (!(await pathExists(filePath))) {
    return "";
  }

  const raw = await readFile(filePath, "utf8");
  return raw.split(/\r?\n/).slice(-lineCount).join("\n");
}

async function readChunk(filePath, start, end) {
  const length = Math.max(end - start, 0);
  if (length === 0) {
    return "";
  }

  const handle = await open(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, start);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await handle.close();
  }
}

function normalizeChunk(text) {
  return String(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function emitChunk(state, label, chunk, onLine) {
  const combined = `${state.partial}${normalizeChunk(chunk)}`;
  const segments = combined.split("\n");
  state.partial = segments.pop() ?? "";

  for (const line of segments) {
    onLine(label, line);
  }
}

async function refreshProfileState(profile) {
  if (profile.runtime?.pid && !isProcessRunning(profile.runtime.pid)) {
    const next = {
      ...profile,
      runtime: {
        ...profile.runtime,
        pid: null,
      },
    };
    await updateProfile(profile.name, async () => next);
    return next;
  }

  return profile;
}

export async function startNode(profile) {
  profile = await refreshProfileState(profile);

  if (profile.runtime?.pid && isProcessRunning(profile.runtime.pid)) {
    throw new Error(
      `Profile "${profile.name}" is already running with PID ${profile.runtime.pid}.`,
    );
  }

  if (profile.kind === "managed") {
    await persistManagedConfig(profile);
  }

  if (!(await pathExists(profile.jarPath))) {
    throw new Error(`JAR not found: ${profile.jarPath}`);
  }

  if (!(await pathExists(profile.confPath))) {
    throw new Error(`Config file not found: ${profile.confPath}`);
  }

  await mkdir(path.dirname(profile.runtime.logPath), { recursive: true });
  await mkdir(path.dirname(profile.runtime.errorLogPath), { recursive: true });

  const outFd = openSync(profile.runtime.logPath, "a");
  const errFd = openSync(profile.runtime.errorLogPath, "a");
  const args = [
    `-Xmx${profile.heapMb}m`,
    "-jar",
    profile.jarPath,
    profile.network === "testnet" ? "--testnet" : "--mainnet",
    "-c",
    profile.confPath,
  ];

  const child = spawn(profile.javaPath ?? "java", args, {
    cwd: profile.homeDir,
    detached: true,
    stdio: ["ignore", outFd, errFd],
    windowsHide: true,
  });

  child.unref();
  await sleep(1500);

  if (!isProcessRunning(child.pid)) {
    const stderrTail = await readTail(profile.runtime.errorLogPath);
    throw new Error(
      `Node process exited immediately.\n${stderrTail || "No stderr output captured."}`,
    );
  }

  const next = {
    ...profile,
    runtime: {
      ...profile.runtime,
      pid: child.pid,
      startedAt: new Date().toISOString(),
      command: [profile.javaPath ?? "java", ...args].join(" "),
    },
  };

  await updateProfile(profile.name, async () => next);
  return next;
}

export async function stopNode(profile) {
  profile = await refreshProfileState(profile);

  if (!profile.runtime?.pid) {
    return profile;
  }

  try {
    await requestJson(profile, "/node/shutdown", {
      authenticated: true,
      method: "POST",
    });
  } catch {
    // Ignore and fall back to process termination.
  }

  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (!isProcessRunning(profile.runtime.pid)) {
      break;
    }
    await sleep(1000);
  }

  if (isProcessRunning(profile.runtime.pid)) {
    await killProcess(profile.runtime.pid);
  }

  for (let attempt = 0; attempt < 10; attempt += 1) {
    if (!isProcessRunning(profile.runtime.pid)) {
      break;
    }
    await sleep(500);
  }

  const next = {
    ...profile,
    runtime: {
      ...profile.runtime,
      pid: null,
    },
  };

  await updateProfile(profile.name, async () => next);
  return next;
}

export async function upgradeNode(profile, options = {}) {
  const wasRunning = profile.runtime?.pid && isProcessRunning(profile.runtime.pid);
  const release = await fetchRelease(options.version);
  const nextJarPath = resolveAssetTargetPath(profile.homeDir, release.version);

  if (wasRunning) {
    await stopNode(profile);
    profile = {
      ...profile,
      runtime: {
        ...profile.runtime,
        pid: null,
      },
    };
  }

  if (!(await pathExists(nextJarPath))) {
    await downloadToFile(release.jarAsset.browser_download_url, nextJarPath);
  }

  const next = {
    ...profile,
    jarPath: nextJarPath,
    version: release.version,
  };

  await updateProfile(profile.name, async () => next);

  if (wasRunning || options.restart) {
    return startNode(next);
  }

  return next;
}

export async function fetchNodeInfo(profile) {
  return requestJson(profile, "/info");
}

export async function fetchWalletStatus(profile) {
  return requestJson(profile, "/wallet/status", { authenticated: true });
}

export function summarizeSync(info) {
  const fullHeight = Number(info?.fullHeight ?? 0);
  const headersHeight = Number(info?.headersHeight ?? 0);
  const maxPeerHeight = Number(info?.maxPeerHeight ?? 0);
  const targetHeight = Math.max(fullHeight, headersHeight, maxPeerHeight);
  const behind = Math.max(targetHeight - fullHeight, 0);
  const progress =
    targetHeight > 0
      ? Math.min((fullHeight / targetHeight) * 100, 100)
      : 0;

  return {
    fullHeight,
    headersHeight,
    maxPeerHeight,
    targetHeight,
    behind,
    progress,
    synced: targetHeight > 0 ? behind <= 2 : false,
  };
}

export async function getNodeSnapshot(profile) {
  const current = await refreshProfileState(profile);
  const local = {
    running: isProcessRunning(current.runtime?.pid),
    pid: current.runtime?.pid ?? null,
    startedAt: current.runtime?.startedAt ?? null,
  };

  let info = null;
  let wallet = null;
  let apiError = null;
  let walletError = null;

  try {
    info = await fetchNodeInfo(current);
  } catch (error) {
    apiError = error.message;
  }

  try {
    wallet = await fetchWalletStatus(current);
  } catch (error) {
    walletError = error.message;
  }

  return {
    profile: current,
    local,
    info,
    wallet,
    sync: info ? summarizeSync(info) : null,
    apiError,
    walletError,
  };
}

export async function streamNodeMessages(profile, options = {}) {
  const {
    lines = 30,
    pollMs = 1000,
    signal,
    onLine = () => {},
    onStatus = () => {},
  } = options;

  const sources = [
    { label: "OUT", filePath: profile.runtime?.logPath },
    { label: "ERR", filePath: profile.runtime?.errorLogPath },
  ].filter((source) => source.filePath);

  const states = new Map();

  for (const source of sources) {
    const state = {
      size: 0,
      partial: "",
    };

    if (await pathExists(source.filePath)) {
      const tail = await readTail(source.filePath, lines);
      if (tail) {
        for (const line of normalizeChunk(tail).split("\n")) {
          if (line.length > 0) {
            onLine(source.label, line);
          }
        }
      }

      const currentStat = await stat(source.filePath);
      state.size = currentStat.size;
    }

    states.set(source.filePath, state);
  }

  if (sources.length === 0) {
    onStatus("No log files are configured for this profile.");
    return;
  }

  onStatus("Streaming node messages. Press Ctrl+C to stop.");

  while (!signal?.aborted) {
    for (const source of sources) {
      const state = states.get(source.filePath);
      if (!state) {
        continue;
      }

      let currentStat = null;
      try {
        currentStat = await stat(source.filePath);
      } catch (error) {
        if (error.code === "ENOENT") {
          continue;
        }

        throw error;
      }

      if (currentStat.size < state.size) {
        state.size = 0;
        state.partial = "";
      }

      if (currentStat.size > state.size) {
        const chunk = await readChunk(source.filePath, state.size, currentStat.size);
        emitChunk(state, source.label, chunk, onLine);
        state.size = currentStat.size;
      }
    }

    await sleep(pollMs);
  }

  for (const source of sources) {
    const state = states.get(source.filePath);
    if (state?.partial) {
      onLine(source.label, state.partial);
    }
  }
}

export function formatRelativeTime(isoTimestamp) {
  if (!isoTimestamp) {
    return "n/a";
  }

  const deltaMs = Date.now() - new Date(isoTimestamp).getTime();
  if (!Number.isFinite(deltaMs) || deltaMs < 0) {
    return isoTimestamp;
  }

  const seconds = Math.floor(deltaMs / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (days > 0) {
    return `${days}d ${hours % 24}h ago`;
  }

  if (hours > 0) {
    return `${hours}h ${minutes % 60}m ago`;
  }

  if (minutes > 0) {
    return `${minutes}m ${seconds % 60}s ago`;
  }

  return `${seconds}s ago`;
}

export function pickExistingDefaults(homeDir) {
  const entries = {
    jarPath: null,
    confPath: null,
  };

  try {
    if (!existsSync(homeDir)) {
      return entries;
    }

    const directJar = path.join(homeDir, "ergo.jar");
    if (existsSync(directJar)) {
      entries.jarPath = directJar;
    }

    if (!entries.jarPath) {
      const binDir = path.join(homeDir, "bin");
      if (existsSync(binDir)) {
        const jars = readdirSync(binDir)
          .filter((name) => /^ergo-.*\.jar$/i.test(name))
          .map((name) => path.join(binDir, name))
          .sort((left, right) => {
            const leftVersion = inferVersionFromJar(left);
            const rightVersion = inferVersionFromJar(right);
            if (
              leftVersion &&
              rightVersion &&
              semver.valid(leftVersion) &&
              semver.valid(rightVersion)
            ) {
              return semver.rcompare(leftVersion, rightVersion);
            }
            return path.basename(left).localeCompare(path.basename(right));
          });

        entries.jarPath = jars[0] ?? null;
      }
    }

    const possibleConf = [
      path.join(homeDir, "ergo.conf"),
      path.join(homeDir, "config", "ergo.conf"),
    ];
    entries.confPath =
      possibleConf.find((candidate) => existsSync(candidate)) ?? null;
  } catch {
    return entries;
  }

  return entries;
}
