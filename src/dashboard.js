import path from "node:path";

import blessed from "blessed";

import {
  buildPanelUrl,
  buildSwaggerUrl,
  formatRelativeTime,
  getNodeSnapshot,
} from "./ergo.js";

function line(label, value) {
  return `${label}: ${value ?? "n/a"}`;
}

function formatPercent(value) {
  return Number.isFinite(value) ? `${value.toFixed(2)}%` : "n/a";
}

function clip(value, maxLength = 56) {
  const text = String(value ?? "n/a");
  if (text.length <= maxLength) {
    return text;
  }

  return `${text.slice(0, Math.max(maxLength - 3, 1))}...`;
}

export async function launchDashboard(profile) {
  const screen = blessed.screen({
    smartCSR: true,
    title: `Ergo Node Dashboard - ${profile.name}`,
  });

  const header = blessed.box({
    top: 0,
    left: 0,
    width: "100%",
    height: 3,
    tags: true,
    padding: { left: 1, right: 1 },
    style: {
      fg: "white",
      bg: "blue",
    },
  });

  const processBox = blessed.box({
    top: 3,
    left: 0,
    width: "50%",
    height: 10,
    border: "line",
    label: " Process ",
    tags: true,
    padding: { left: 1, right: 1 },
    scrollable: true,
  });

  const syncBox = blessed.box({
    top: 3,
    left: "50%",
    width: "50%",
    height: 10,
    border: "line",
    label: " Sync ",
    tags: true,
    padding: { left: 1, right: 1 },
    scrollable: true,
  });

  const walletBox = blessed.box({
    top: 13,
    left: 0,
    width: "50%",
    height: 11,
    border: "line",
    label: " Wallet ",
    tags: true,
    padding: { left: 1, right: 1 },
    scrollable: true,
  });

  const detailsBox = blessed.box({
    top: 13,
    left: "50%",
    width: "50%",
    height: 11,
    border: "line",
    label: " Details ",
    tags: true,
    padding: { left: 1, right: 1 },
    scrollable: true,
  });

  const footer = blessed.box({
    bottom: 0,
    left: 0,
    width: "100%",
    height: 3,
    tags: true,
    padding: { left: 1, right: 1 },
    style: {
      fg: "black",
      bg: "white",
    },
  });

  screen.append(header);
  screen.append(processBox);
  screen.append(syncBox);
  screen.append(walletBox);
  screen.append(detailsBox);
  screen.append(footer);

  let closed = false;

  function applyLayout() {
    const width = screen.width;
    const height = screen.height;
    const footerHeight = 3;
    const headerHeight = 3;
    const bodyTop = headerHeight;
    const bodyHeight = Math.max(height - headerHeight - footerHeight, 12);
    const stacked = width < 140;

    if (stacked) {
      const available = Math.max(bodyHeight - 1, 12);
      const boxHeight = Math.max(Math.floor(available / 4), 6);
      const lastHeight = Math.max(available - boxHeight * 3, 6);

      processBox.top = bodyTop;
      processBox.left = 0;
      processBox.width = "100%";
      processBox.height = boxHeight;

      syncBox.top = bodyTop + boxHeight;
      syncBox.left = 0;
      syncBox.width = "100%";
      syncBox.height = boxHeight;

      walletBox.top = bodyTop + boxHeight * 2;
      walletBox.left = 0;
      walletBox.width = "100%";
      walletBox.height = boxHeight;

      detailsBox.top = bodyTop + boxHeight * 3;
      detailsBox.left = 0;
      detailsBox.width = "100%";
      detailsBox.height = lastHeight;
      return;
    }

    const leftWidth = Math.floor(width / 2);
    const rightWidth = Math.max(width - leftWidth, 1);
    const topHeight = Math.max(Math.floor(bodyHeight / 2), 8);
    const bottomHeight = Math.max(bodyHeight - topHeight, 8);

    processBox.top = bodyTop;
    processBox.left = 0;
    processBox.width = leftWidth;
    processBox.height = topHeight;

    syncBox.top = bodyTop;
    syncBox.left = leftWidth;
    syncBox.width = rightWidth;
    syncBox.height = topHeight;

    walletBox.top = bodyTop + topHeight;
    walletBox.left = 0;
    walletBox.width = leftWidth;
    walletBox.height = bottomHeight;

    detailsBox.top = bodyTop + topHeight;
    detailsBox.left = leftWidth;
    detailsBox.width = rightWidth;
    detailsBox.height = bottomHeight;
  }

  async function refresh() {
    const snapshot = await getNodeSnapshot(profile);
    const running = snapshot.local.running
      ? "{green-fg}running{/green-fg}"
      : "{red-fg}stopped{/red-fg}";
    const apiState = snapshot.info
      ? "{green-fg}online{/green-fg}"
      : "{red-fg}offline{/red-fg}";

    header.setContent(
      ` Ergo Node Dashboard | profile=${snapshot.profile.name} | network=${snapshot.profile.network} | api=${apiState} `,
    );

    processBox.setContent(
      [
        line("State", running),
        line("PID", snapshot.local.pid ?? "n/a"),
        line("Started", formatRelativeTime(snapshot.local.startedAt)),
        line(
          "Version",
          clip(
            snapshot.profile.version ?? path.basename(snapshot.profile.jarPath),
            40,
          ),
        ),
        line("Jar", clip(path.basename(snapshot.profile.jarPath), 40)),
        line("Config", clip(snapshot.profile.confPath)),
        line("Panel", clip(buildPanelUrl(snapshot.profile), 44)),
      ].join("\n"),
    );

    if (snapshot.sync) {
      syncBox.setContent(
        [
          line("Progress", formatPercent(snapshot.sync.progress)),
          line("Synced", snapshot.sync.synced ? "yes" : "no"),
          line("Full Height", snapshot.sync.fullHeight),
          line("Headers", snapshot.sync.headersHeight),
          line("Peer Target", snapshot.sync.maxPeerHeight),
          line("Behind", snapshot.sync.behind),
          line("Peers", snapshot.info?.peersCount ?? "n/a"),
        ].join("\n"),
      );
    } else {
      syncBox.setContent(snapshot.apiError ?? "Node API is not reachable.");
    }

    if (snapshot.wallet) {
      walletBox.setContent(
        [
          line("Initialized", snapshot.wallet.isInitialized),
          line("Unlocked", snapshot.wallet.isUnlocked),
          line("Wallet Height", snapshot.wallet.walletHeight),
          line("Change Address", snapshot.wallet.changeAddress ?? "n/a"),
          line("Error", snapshot.wallet.error ?? "none"),
        ].join("\n"),
      );
    } else {
      walletBox.setContent(snapshot.walletError ?? "Wallet API is not reachable.");
    }

    detailsBox.setContent(
      [
        line("Home", clip(snapshot.profile.homeDir)),
        line(
          "REST",
          snapshot.profile.api
            ? `${snapshot.profile.api.host}:${snapshot.profile.api.port}`
            : "n/a",
        ),
        line("Swagger", clip(buildSwaggerUrl(snapshot.profile), 44)),
        line("Heap", `${snapshot.profile.heapMb} MB`),
        line("Log", clip(snapshot.profile.runtime?.logPath ?? "n/a")),
        line(
          "Error Log",
          clip(snapshot.profile.runtime?.errorLogPath ?? "n/a"),
        ),
        line("Last Update", new Date().toLocaleTimeString()),
      ].join("\n"),
    );

    footer.setContent(" q or Ctrl+C to quit ");
    screen.render();
  }

  screen.key(["q", "C-c"], () => {
    closed = true;
    screen.destroy();
  });

  screen.on("resize", () => {
    applyLayout();
    screen.render();
  });

  applyLayout();
  await refresh();
  const timer = setInterval(async () => {
    if (closed) {
      clearInterval(timer);
      return;
    }

    try {
      await refresh();
    } catch (error) {
      footer.setContent(` dashboard refresh error: ${error.message} `);
      screen.render();
    }
  }, 2500);
}
