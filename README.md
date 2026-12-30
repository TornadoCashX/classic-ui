# Tornado Cash Classic UI

> Self-hostable Tornado Cash UI software for interacting with the protocol

## Building locally

- Install [Node.js](https://nodejs.org) version 16
  - If you are using [nvm](https://github.com/creationix/nvm#installation) (recommended) running `nvm use` will automatically choose the right node version for you.
- Install [Yarn](https://yarnpkg.com/en/docs/install)
- Install dependencies: `yarn`
- Copy the `.env.example` file to `.env`
  - Replace environment variables with your own personal.
- Build the project to the `./dist/` folder with `yarn generate`.

## Development builds

To start a development build (e.g. with logging and file watching) run `yarn dev`.

## Deploy on IPFS

- Make sure you set `PINATA_API_KEY` and `PINATA_SECRET_API_KEY` environment variables in `.env`
- To deploy a production build run `yarn deploy-ipfs`.

## Mainnet RPC startup health

`utils/rpcHealth.js` performs startup-only checks for the mainnet RPC configured in
`networkConfig.js`: `eth_chainId`, latest block timestamp, `eth_call` on a known
pool view, `eth_feeHistory`, `eth_maxPriorityFeePerGas` and `eth_gasPrice`. Each
request has a 2.5 second timeout. A fresh block and successful `eth_call` and
`eth_feeHistory` are required; missing optional fee methods marks the candidate
as `degraded`.

Healthy candidates are preferred over degraded ones in configured order. The
chosen URL stays fixed until the next startup or network check. This is not a
background RPC pool and does not retry individual gas or price requests on
another endpoint. `getLogs` and `archiveState` are reported as `null` because
they are not measured by the startup check.

A user-selected custom RPC is never silently replaced by a predefined candidate:
if it fails, the UI keeps that choice and reports that the RPC is down. RPC
candidates should be re-probed operationally before release; their listing is
not a guarantee of third-party availability or privacy.

Run the RPC checks and their regressions locally with:

```bash
yarn test test/rpc-health.spec.js test/rpc-selection.spec.js --runInBand --coverage=false
yarn test --runInBand --coverage=false
```

## Architecture

For detailed explanation on how things work, checkout [Nuxt.js docs](https://nuxtjs.org).

## Audit

[TornadoCash_Classic_dApp_audit_Decurity.pdf](https://ipfs.io/ipfs/QmXzmwfsb4GwzmPD7W9VDNHh7ttyYKgXCY74973QMZqBDA)

## Update cached files

- To update deposit and withdrawal events use `yarn update:events {chainId} {optional: tokenOrEvent} {optional: tokenOrEvent}`
- To update encrypted notes use `yarn update:encrypted {chainId}`
- To update merkle tree use `yarn update:tree {chainId}`

#### NOTE!

`yarn update:events` now publishes both uncompressed JSON and the canonical
`.json.gz` through temporary-file renames, with the gzip artifact published
last; runtime and tree scripts can consume the refreshed cache immediately
without running `yarn update:zip` first. The two files are not one filesystem
transaction, but the served gzip is always a complete old or new snapshot.
`yarn update:zip` no longer recompresses event files from stale plain JSON; it
validates those gzip files and handles the remaining legacy compressed artifacts.

`yarn update:events` backfills historical events from The Graph, fetches the recent
head with an RPC `eth_getLogs` request, and validates the merged result before
publishing its JSON and gzip artifacts via temporary-file renames. Deposit caches must match
on-chain `nextIndex` and the rebuilt Merkle root must match `getLastRoot` at the
snapshot block. Missing caches start at the network deployment block. Withdrawal
caches are rebuilt from the full Graph history on every refresh so holes left by
old RPC updaters are filled. Fresh Graph/RPC rows are authoritative and replace
old cached metadata. If a previously cached withdrawal is absent from the fresh
Graph result, its successful transaction receipt and pool `Withdrawal` log are
read through RPC to recover authoritative `to`, `fee`, block and timestamp fields;
an unavailable receipt/log aborts the refresh. The final set is checked for
unique, well-formed records.

Optional environment variables for a refresh:

```bash
# Override the RPC used by the event updater (including legacy encrypted-note sync)
UPDATE_RPC_URL=https://your-reliable-ethereum-rpc

# Override the Graph gateway API key
GRAPH_API_KEY=your_graph_gateway_key

# Number of recent blocks fetched through RPC instead of Graph (default: 10)
UPDATE_RPC_TAIL_BLOCKS=10

# Write validated JSON and gzip artifacts to another directory for a dry run
UPDATE_EVENTS_OUTPUT_DIR=/tmp/classic-ui-events-refresh/
```

A Graph error, RPC range failure that cannot be reduced further, missing event
index, count mismatch or root mismatch aborts the process without replacing the
existing cache. RPC retry limits apply to the whole failed range; only confirmed
range/size errors are recursively split. `update:encrypted`, `update:tree`,
`update:zip` and the static build remain separate subsequent steps.

`yarn update:encrypted` now uses the same bounded adaptive RPC reader. An RPC
failure aborts instead of writing a partial encrypted-note cache. After all
events are fetched and validated, both plain JSON and canonical `.json.gz` are
published through temporary-file renames. Its incremental checkpoint uses the
maximum cached block because encrypted notes are stored newest-first.
`yarn update:zip` validates the canonical gzip artifact for encrypted notes and
event caches; missing, corrupt, non-array or duplicate files fail the command
instead of being treated as empty.

`UPDATE_EVENTS_OUTPUT_DIR=/tmp/.../` also redirects encrypted-note output for a
dry run. `UPDATE_RPC_URL` should point to a reliable RPC with the required log
range support.

Mainnet RPC startup selection probes candidates sequentially in configured
priority order and stops at the first healthy node. It only continues to a
backup when a candidate is invalid or degraded; it does not contact every public
provider in parallel. Freshness prefers the RPC HTTP `Date` header when present
so a skewed local device clock does not automatically reject a healthy node.

### Release RPC availability decision

This static release deliberately accepts startup-only RPC selection and does not
silently switch RPCs during an active fee quote or proof. The residual risk is
availability, not proof correctness: if the selected public RPC fails after
startup, gas/price refreshes can fail until the user retries or reloads. This was
accepted for the static-release scope because no controlled production RPC
endpoint or reverse proxy is provisioned in this repository. Before a later
release, add a controlled primary RPC/proxy or operation-level Fees/Price
failover with quote invalidation; do not add a global transparent Web3 provider
without dedicated regression coverage.

`releaseChains` identifies the seven networks with published static caches and
strict release validation: Ethereum, Optimism, BSC, Gnosis, Polygon, Arbitrum
and Avalanche. ETC and Sepolia remain selectable for live Graph operation but
are outside the static release artifact validator.

The release snapshots for those seven chains are refreshed through The Graph
(`id_gt` cursor pages) plus the recent adaptive RPC head. Encrypted notes use
the same Graph backfill plus adaptive RPC tail and resume from the maximum cached
block. After validation, `yarn update:zip` inflates and checks all 84 event
snapshots, seven encrypted-note snapshots and their non-empty tree slices/bloom
artifacts. The current generated release caches are stored under `static/events`
and `static/trees`.

### Example for Ethereum Mainnet:

You may set in [`networkConfig.js`](./networkConfig.js) the `blockSyncInterval` (def: 10_000) to the maximum value allowed by your RPC provider. Command usage follows below.

```bash
# Updating events with just the required chain id parameter
yarn update:events 1
# Updating events for only one token across all instances on that network
yarn update:events 1 dai
# Updating events for only one event on only some network
yarn update:events 1 deposit
# Both
yarn update:events 1 dai deposit
# Updating encrypted notes for some chain id
yarn update:encrypted 1
# Updating trees for some chain id
yarn update:tree 1
# Finally zips must be updated
yarn update:zip
```

### Example for Binance Smart Chain:

```bash
yarn update:events 56
yarn update:events 56 bnb
yarn update:events 56 bnb deposit
yarn update:encrypted 56
yarn update:tree 56
yarn update:zip
```
