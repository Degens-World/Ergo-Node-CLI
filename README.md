# Ergo Node CLI

Ergo Node CLI is a Node.js terminal application for running and managing Ergo node profiles from one place.

It supports:

- Creating a new managed Ergo node profile
- Registering an existing node installation
- Selecting the active profile
- Starting and stopping the node
- Upgrading the node JAR from official `ergoplatform/ergo` releases
- Checking node status, sync status, and wallet status
- Streaming the live node message output
- Opening a live terminal dashboard

## Requirements

- Node.js 22+
- Java installed and available as `java`, or another configured JVM path

## Install

```powershell
npm install
```

## Run

Interactive mode:

```powershell
npm start
```

Direct commands:

```powershell
node .\src\index.js create
node .\src\index.js use-existing
node .\src\index.js profiles
node .\src\index.js use my-node
node .\src\index.js start
node .\src\index.js stop
node .\src\index.js upgrade --version 5.0.15
node .\src\index.js node-status
node .\src\index.js sync-status
node .\src\index.js wallet-status
node .\src\index.js messages
node .\src\index.js dashboard
```

If installed globally or linked locally, the same commands work with `ergo-node` instead of `node .\src\index.js`.

## Notes

- Managed profiles are stored under `%USERPROFILE%\.ergo-node-cli\profiles`.
- Profile metadata is stored in `%USERPROFILE%\.ergo-node-cli\state.json`.
- Managed node configs are generated with a REST API key hash in `scorex.restApi.apiKeyHash`.
- The CLI stores the plain REST API key locally in its state file so it can call authenticated node endpoints such as `/wallet/status` and `/node/shutdown`.
- `messages` tails both `node.log` and `node-error.log` and keeps streaming until `Ctrl+C`.
