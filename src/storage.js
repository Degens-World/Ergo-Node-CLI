import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const APP_HOME = path.join(os.homedir(), ".ergo-node-cli");
export const PROFILES_HOME = path.join(APP_HOME, "profiles");
const STATE_PATH = path.join(APP_HOME, "state.json");
const STATE_VERSION = 1;

function cloneDefaultState() {
  return {
    version: STATE_VERSION,
    currentProfile: null,
    profiles: {},
  };
}

export async function ensureAppHome() {
  await mkdir(PROFILES_HOME, { recursive: true });
}

export async function loadState() {
  await ensureAppHome();

  try {
    const raw = await readFile(STATE_PATH, "utf8");
    const parsed = JSON.parse(raw);

    return {
      ...cloneDefaultState(),
      ...parsed,
      profiles: {
        ...(parsed?.profiles ?? {}),
      },
    };
  } catch (error) {
    if (error.code === "ENOENT") {
      return cloneDefaultState();
    }

    throw error;
  }
}

export async function saveState(state) {
  await ensureAppHome();
  await writeFile(STATE_PATH, JSON.stringify(state, null, 2), "utf8");
}

export async function upsertProfile(profile, options = {}) {
  const { setCurrent = true } = options;
  const state = await loadState();

  state.profiles[profile.name] = profile;
  if (setCurrent || !state.currentProfile) {
    state.currentProfile = profile.name;
  }

  await saveState(state);
  return { state, profile: state.profiles[profile.name] };
}

export async function setCurrentProfile(name) {
  const state = await loadState();

  if (!state.profiles[name]) {
    throw new Error(`Profile "${name}" does not exist.`);
  }

  state.currentProfile = name;
  await saveState(state);
  return state;
}

export async function getSelectedProfile(name) {
  const state = await loadState();
  const selectedName = name ?? state.currentProfile;

  if (!selectedName) {
    throw new Error("No profile selected. Create one or run `ergo-node use <profile>`.");
  }

  const profile = state.profiles[selectedName];
  if (!profile) {
    throw new Error(`Profile "${selectedName}" does not exist.`);
  }

  return { state, profile };
}

export async function updateProfile(name, updater) {
  const state = await loadState();
  const current = state.profiles[name];

  if (!current) {
    throw new Error(`Profile "${name}" does not exist.`);
  }

  const next = await updater(structuredClone(current));
  state.profiles[name] = next;
  await saveState(state);
  return { state, profile: next };
}

export function listProfilesSorted(state) {
  return Object.values(state.profiles).sort((left, right) =>
    left.name.localeCompare(right.name),
  );
}
