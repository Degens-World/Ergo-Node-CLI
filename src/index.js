#!/usr/bin/env node

import path from "node:path";
import { randomBytes } from "node:crypto";

import chalk from "chalk";
import { Command } from "commander";
import inquirer from "inquirer";

import { launchDashboard } from "./dashboard.js";
import {
  buildPanelUrl,
  buildSwaggerUrl,
  createManagedProfile,
  formatRelativeTime,
  getDefaultApiPort,
  getDefaultProfileHome,
  getNodeSnapshot,
  inferVersionFromJar,
  isProcessRunning,
  pickExistingDefaults,
  registerExistingProfile,
  startNode,
  stopNode,
  streamNodeMessages,
  upgradeNode,
} from "./ergo.js";
import {
  getSelectedProfile,
  listProfilesSorted,
  loadState,
  setCurrentProfile,
} from "./storage.js";

function randomApiKey() {
  return randomBytes(16).toString("hex");
}

function printSection(title, rows) {
  console.log(`\n${chalk.bold(title)}`);
  for (const [label, value] of rows) {
    console.log(`${chalk.cyan(label.padEnd(16))}${value}`);
  }
}

function normalizeProfileName(value) {
  return String(value).trim().replace(/\s+/g, "-").toLowerCase();
}

function parseNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

async function promptForCreate(options = {}) {
  const answers = await inquirer.prompt([
    {
      type: "input",
      name: "name",
      message: "Profile name:",
      default: options.name,
      filter: normalizeProfileName,
      validate: (value) => (value ? true : "Profile name is required."),
    },
    {
      type: "list",
      name: "network",
      message: "Network:",
      default: options.network ?? "mainnet",
      choices: ["mainnet", "testnet"],
    },
    {
      type: "input",
      name: "homeDir",
      message: "Node home directory:",
      default: (answersSoFar) =>
        options.homeDir ?? getDefaultProfileHome(answersSoFar.name),
    },
    {
      type: "input",
      name: "apiHost",
      message: "REST API host:",
      default: options.apiHost ?? "127.0.0.1",
    },
    {
      type: "input",
      name: "apiPort",
      message: "REST API port:",
      default: (answersSoFar) =>
        options.apiPort ?? getDefaultApiPort(answersSoFar.network),
      filter: (value) => parseNumber(value, 9053),
    },
    {
      type: "password",
      name: "apiKey",
      message: "REST API key:",
      default: options.apiKey ?? randomApiKey(),
      mask: "*",
    },
    {
      type: "input",
      name: "heapMb",
      message: "JVM heap (MB):",
      default: options.heapMb ?? 4096,
      filter: (value) => parseNumber(value, 4096),
    },
    {
      type: "input",
      name: "javaPath",
      message: "Java executable:",
      default: options.javaPath ?? "java",
    },
    {
      type: "input",
      name: "version",
      message: "Ergo node version (blank = latest stable):",
      default: options.version ?? "",
    },
  ]);

  return {
    ...answers,
    version: answers.version || undefined,
  };
}

async function promptForExisting(options = {}) {
  const answers = await inquirer.prompt([
    {
      type: "input",
      name: "name",
      message: "Profile name:",
      default: options.name,
      filter: normalizeProfileName,
      validate: (value) => (value ? true : "Profile name is required."),
    },
    {
      type: "list",
      name: "network",
      message: "Network:",
      default: options.network ?? "mainnet",
      choices: ["mainnet", "testnet"],
    },
    {
      type: "input",
      name: "homeDir",
      message: "Existing node home directory:",
      default: options.homeDir,
      validate: (value) => (value ? true : "Node home directory is required."),
    },
    {
      type: "input",
      name: "jarPath",
      message: "Path to ergo JAR:",
      default: (answersSoFar) =>
        options.jarPath ?? pickExistingDefaults(answersSoFar.homeDir).jarPath ?? "",
      validate: (value) => (value ? true : "JAR path is required."),
    },
    {
      type: "input",
      name: "confPath",
      message: "Path to ergo.conf:",
      default: (answersSoFar) =>
        options.confPath ??
        pickExistingDefaults(answersSoFar.homeDir).confPath ??
        path.join(answersSoFar.homeDir, "config", "ergo.conf"),
      validate: (value) => (value ? true : "Config path is required."),
    },
    {
      type: "input",
      name: "apiHost",
      message: "REST API host:",
      default: options.apiHost ?? "127.0.0.1",
    },
    {
      type: "input",
      name: "apiPort",
      message: "REST API port:",
      default: (answersSoFar) =>
        options.apiPort ?? getDefaultApiPort(answersSoFar.network),
      filter: (value) => parseNumber(value, 9053),
    },
    {
      type: "password",
      name: "apiKey",
      message: "REST API key:",
      default: options.apiKey ?? randomApiKey(),
      mask: "*",
    },
    {
      type: "input",
      name: "heapMb",
      message: "JVM heap (MB):",
      default: options.heapMb ?? 4096,
      filter: (value) => parseNumber(value, 4096),
    },
    {
      type: "input",
      name: "javaPath",
      message: "Java executable:",
      default: options.javaPath ?? "java",
    },
  ]);

  return answers;
}

async function promptForProfileSelection(message = "Select a profile:") {
  const state = await loadState();
  const profiles = listProfilesSorted(state);

  if (profiles.length === 0) {
    throw new Error("No profiles are configured yet.");
  }

  const answer = await inquirer.prompt([
    {
      type: "list",
      name: "name",
      message,
      choices: profiles.map((profile) => ({
        name:
          profile.name === state.currentProfile
            ? `${profile.name} (current)`
            : profile.name,
        value: profile.name,
      })),
    },
  ]);

  return answer.name;
}

function renderStatus(snapshot) {
  const info = snapshot.info ?? {};
  printSection("Node Status", [
    ["Profile", snapshot.profile.name],
    ["Network", snapshot.profile.network],
    ["Process", snapshot.local.running ? "running" : "stopped"],
    ["PID", snapshot.local.pid ?? "n/a"],
    ["Started", formatRelativeTime(snapshot.local.startedAt)],
    [
      "Version",
      snapshot.profile.version ??
        inferVersionFromJar(snapshot.profile.jarPath) ??
        "n/a",
    ],
    ["Jar", snapshot.profile.jarPath],
    ["Config", snapshot.profile.confPath],
    ["Panel", buildPanelUrl(snapshot.profile)],
    ["Swagger", buildSwaggerUrl(snapshot.profile)],
    ["API", snapshot.info ? "reachable" : snapshot.apiError ?? "offline"],
    ["Node Name", info.name ?? "n/a"],
    ["App Version", info.appVersion ?? "n/a"],
    ["Peers", info.peersCount ?? "n/a"],
  ]);
}

function renderSync(snapshot) {
  if (!snapshot.info || !snapshot.sync) {
    printSection("Sync Status", [["API", snapshot.apiError ?? "offline"]]);
    return;
  }

  printSection("Sync Status", [
    ["Full Height", snapshot.sync.fullHeight],
    ["Headers", snapshot.sync.headersHeight],
    ["Peer Height", snapshot.sync.maxPeerHeight],
    ["Behind", snapshot.sync.behind],
    ["Progress", `${snapshot.sync.progress.toFixed(2)}%`],
    ["Synced", snapshot.sync.synced ? "yes" : "no"],
  ]);
}

function renderWallet(snapshot) {
  if (!snapshot.wallet) {
    printSection("Wallet Status", [["API", snapshot.walletError ?? "unavailable"]]);
    return;
  }

  printSection("Wallet Status", [
    ["Initialized", String(snapshot.wallet.isInitialized)],
    ["Unlocked", String(snapshot.wallet.isUnlocked)],
    ["Wallet Height", snapshot.wallet.walletHeight ?? "n/a"],
    ["Change Address", snapshot.wallet.changeAddress ?? "n/a"],
    ["Error", snapshot.wallet.error ?? "none"],
  ]);
}

async function handleCreate(options = {}) {
  const answers = await promptForCreate(options);
  const result = await createManagedProfile(answers);

  printSection("Created Profile", [
    ["Profile", result.profile.name],
    ["Home", result.profile.homeDir],
    ["Version", result.profile.version],
    ["Jar", result.profile.jarPath],
    ["Config", result.profile.confPath],
    ["Panel", buildPanelUrl(result.profile)],
  ]);
}

async function handleUseExisting(options = {}) {
  const answers = await promptForExisting(options);
  const result = await registerExistingProfile(answers);

  printSection("Registered Profile", [
    ["Profile", result.profile.name],
    ["Home", result.profile.homeDir],
    ["Version", result.profile.version ?? "unknown"],
    ["Jar", result.profile.jarPath],
    ["Config", result.profile.confPath],
  ]);
}

async function handleUse(name) {
  await setCurrentProfile(name);
  console.log(`Current profile set to ${chalk.green(name)}.`);
}

async function handleProfiles() {
  const state = await loadState();
  const profiles = listProfilesSorted(state);

  if (profiles.length === 0) {
    console.log("No profiles configured.");
    return;
  }

  console.log(chalk.bold("\nProfiles"));
  for (const profile of profiles) {
    const marker = profile.name === state.currentProfile ? "*" : " ";
    const running =
      profile.runtime?.pid && isProcessRunning(profile.runtime.pid)
        ? "running"
        : "stopped";
    console.log(
      `${marker} ${profile.name}  ${profile.network}  ${running}  ${profile.homeDir}`,
    );
  }
}

async function handleStart(profileName) {
  const { profile } = await getSelectedProfile(profileName);
  const updated = await startNode(profile);

  printSection("Node Started", [
    ["Profile", updated.name],
    ["PID", updated.runtime.pid],
    ["Command", updated.runtime.command],
    ["Log", updated.runtime.logPath],
    ["Error Log", updated.runtime.errorLogPath],
    ["Panel", buildPanelUrl(updated)],
  ]);
}

async function handleStop(profileName) {
  const { profile } = await getSelectedProfile(profileName);
  const updated = await stopNode(profile);

  printSection("Node Stopped", [
    ["Profile", updated.name],
    ["PID", updated.runtime.pid ?? "cleared"],
  ]);
}

async function handleUpgrade(profileName, version) {
  const { profile } = await getSelectedProfile(profileName);
  const updated = await upgradeNode(profile, { version });

  printSection("Node Upgraded", [
    ["Profile", updated.name],
    ["Version", updated.version ?? "unknown"],
    ["Jar", updated.jarPath],
    ["Running", updated.runtime?.pid ? "yes" : "no"],
  ]);
}

async function handleNodeStatus(profileName) {
  const { profile } = await getSelectedProfile(profileName);
  const snapshot = await getNodeSnapshot(profile);
  renderStatus(snapshot);
}

async function handleSyncStatus(profileName) {
  const { profile } = await getSelectedProfile(profileName);
  const snapshot = await getNodeSnapshot(profile);
  renderSync(snapshot);
}

async function handleWalletStatus(profileName) {
  const { profile } = await getSelectedProfile(profileName);
  const snapshot = await getNodeSnapshot(profile);
  renderWallet(snapshot);
}

async function handleDashboard(profileName) {
  const { profile } = await getSelectedProfile(profileName);
  await launchDashboard(profile);
}

async function handleMessages(profileName, options = {}) {
  const { profile } = await getSelectedProfile(profileName);
  const controller = new AbortController();
  let closed = false;

  const stopStreaming = () => {
    if (closed) {
      return;
    }

    closed = true;
    controller.abort();
    process.stdout.write("\nStopped node message stream.\n");
  };

  process.once("SIGINT", stopStreaming);

  try {
    console.log(
      chalk.bold(
        `\nNode message stream for ${profile.name} (${profile.network})`,
      ),
    );

    await streamNodeMessages(profile, {
      lines: options.lines ?? 30,
      signal: controller.signal,
      onStatus: (message) => {
        console.log(chalk.yellow(message));
      },
      onLine: (label, line) => {
        const prefix =
          label === "ERR" ? chalk.red("[ERR]") : chalk.gray("[OUT]");
        console.log(`${prefix} ${line}`);
      },
    });
  } finally {
    process.removeListener("SIGINT", stopStreaming);
  }
}

async function interactiveMenu() {
  let exit = false;

  while (!exit) {
    const state = await loadState();
    const answer = await inquirer.prompt([
      {
        type: "list",
        name: "action",
        message: `Current profile: ${state.currentProfile ?? "none"}`,
        choices: [
          { name: "Create new managed node", value: "create" },
          { name: "Register existing node", value: "existing" },
          { name: "Select current profile", value: "use" },
          { name: "List profiles", value: "profiles" },
          { name: "Start current node", value: "start" },
          { name: "Stop current node", value: "stop" },
          { name: "Upgrade current node", value: "upgrade" },
          { name: "Node status", value: "node-status" },
          { name: "Sync status", value: "sync-status" },
          { name: "Wallet status", value: "wallet-status" },
          { name: "Node dashboard", value: "dashboard" },
          { name: "Node message stream", value: "messages" },
          { name: "Exit", value: "exit" },
        ],
      },
    ]);

    switch (answer.action) {
      case "create":
        await handleCreate();
        break;
      case "existing":
        await handleUseExisting();
        break;
      case "use": {
        const name = await promptForProfileSelection();
        await handleUse(name);
        break;
      }
      case "profiles":
        await handleProfiles();
        break;
      case "start":
        await handleStart();
        break;
      case "stop":
        await handleStop();
        break;
      case "upgrade": {
        const response = await inquirer.prompt([
          {
            type: "input",
            name: "version",
            message: "Version to install (blank = latest stable):",
            default: "",
          },
        ]);
        await handleUpgrade(undefined, response.version || undefined);
        break;
      }
      case "node-status":
        await handleNodeStatus();
        break;
      case "sync-status":
        await handleSyncStatus();
        break;
      case "wallet-status":
        await handleWalletStatus();
        break;
      case "dashboard":
        await handleDashboard();
        break;
      case "messages":
        await handleMessages();
        break;
      case "exit":
        exit = true;
        break;
      default:
        break;
    }
  }
}

const program = new Command();

program
  .name("ergo-node")
  .description(
    "Manage Ergo node profiles, process lifecycle, status, upgrades, and a live dashboard.",
  )
  .version("0.1.0");

program
  .command("create")
  .description("Create a new managed Ergo node profile.")
  .action(() => handleCreate());

program
  .command("use-existing")
  .description("Register an existing Ergo node installation as a managed profile.")
  .action(() => handleUseExisting());

program.command("profiles").description("List configured profiles.").action(() => handleProfiles());

program
  .command("use")
  .argument("<name>", "Profile name")
  .description("Select the current profile.")
  .action((name) => handleUse(name));

program
  .command("start")
  .argument("[profile]", "Profile name")
  .description("Start the selected Ergo node.")
  .action((profile) => handleStart(profile));

program
  .command("stop")
  .argument("[profile]", "Profile name")
  .description("Stop the selected Ergo node.")
  .action((profile) => handleStop(profile));

program
  .command("upgrade")
  .argument("[profile]", "Profile name")
  .option("-v, --version <version>", "Specific Ergo version to install")
  .description("Download and switch the node JAR to the latest or requested release.")
  .action((profile, options) => handleUpgrade(profile, options.version));

program
  .command("node-status")
  .argument("[profile]", "Profile name")
  .description("Show node process and API status.")
  .action((profile) => handleNodeStatus(profile));

program
  .command("sync-status")
  .argument("[profile]", "Profile name")
  .description("Show current blockchain synchronization status.")
  .action((profile) => handleSyncStatus(profile));

program
  .command("wallet-status")
  .argument("[profile]", "Profile name")
  .description("Show wallet initialization and unlock status.")
  .action((profile) => handleWalletStatus(profile));

program
  .command("dashboard")
  .argument("[profile]", "Profile name")
  .description("Open the live terminal dashboard.")
  .action((profile) => handleDashboard(profile));

program
  .command("messages")
  .argument("[profile]", "Profile name")
  .option("-n, --lines <count>", "How many recent lines to print first", "30")
  .description("Stream the node log output from stdout and stderr.")
  .action((profile, options) =>
    handleMessages(profile, { lines: parseNumber(options.lines, 30) }),
  );

program.command("menu").description("Open the interactive menu.").action(() => interactiveMenu());

async function main() {
  if (process.argv.length <= 2) {
    await interactiveMenu();
    return;
  }

  await program.parseAsync(process.argv);
}

main().catch((error) => {
  console.error(chalk.red(`Error: ${error.message}`));
  process.exitCode = 1;
});
