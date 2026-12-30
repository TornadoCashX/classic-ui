# Release Changes: Problems Fixed and Implementation

This document lists the problems fixed on branch `fix/relayer-fee-consistency` and how each was addressed. It also explains why legacy mainnet relayer `4.1.6` is intentionally not supported.

## 1. Proofs could use a stale withdrawal fee

**Problem:** Proof generation read `rootState.fees.withdrawalFeeViaRelayer`, a Vuex value used for previews. A relayer change, a failed quote, or an older asynchronous response could leave a value there that did not match the final selected relayer and refund.

**Fix:** Withdrawal fee construction and proof generation were separated.

- `buildWithdrawalQuote` in `store/fees.js` builds a frozen quote with `relayerAddress`, `fee`, `networkFee`, `refund`, and `defaultRefund`.
- `requestWithdrawalQuote` is the single entry point used before proof generation.
- `createSnarkProof` no longer reads the preview fee. It uses only the final returned quote for the proof relayer, fee, and refund fields.
- Each quote is bound to its exact note identity (`netId`, currency, amount) and relayer endpoint (address and URL). A supplied or in-flight quote for another note or a changed relayer is rejected before witness generation.
- Generated proofs persist this binding alongside `relayer/fee/refund` arguments. Relayer submission revalidates the proof arguments against the binding and current relayer before any HTTP request.
- The preview fee remains UI state only.

## 2. Switching relayers or editing the ETH purchase could use old values

**Problem:** Changing the selected relayer did not reliably invalidate the previous quote. Custom ETH refund entry could also be compared as a float or overwritten by the default oracle result.

**Fix:**

- Saving a relayer in `RelayerTab` and selecting one in `pickRandomRelayer` now invalidate the old quote and request a fresh one.
- Both relayer-selection paths also delete every cached proof, and Withdraw disables starting a relayer proof while relayer discovery is running. A proof that finishes for an older relayer is refused at submission instead of being sent to the replacement endpoint.
- Custom ETH purchase mode is tracked explicitly with `isEthToReceiveCustom`.
- `buildWithdrawalQuote` computes the default refund locally without mutating application state.
- Only a successful quote from the current request may update the effective ETH purchase preference. A custom value is preserved.

## 3. Failed or superseded quotes could leave stale fee data

**Problem:** A failed quote or a response from an older request could leave an old fee visible or overwrite a newer quote.

**Fix:** A quote generation state machine was added with `withdrawalQuote`, `quoteStatus`, `quoteError`, and `quoteGeneration`.

- Starting, failing, or invalidating a quote clears the previous quote and preview fees.
- Only the current generation may commit a success or failure.
- `Withdraw.vue` disables withdrawal while quoting, displays quote errors, and hides stale totals.
- The note watcher carries a monotonic generation. A slower older `loadDepositEvent` result cannot overwrite the statistic or start a quote for the newer note; it also cannot clear the newer handler's loading state.
- Network changes restore the retained note's own currency/amount when that note belongs to the target network. Proof-bound quote requests additionally reject any selection that differs from the parsed note.
- Each withdrawal regenerates its proof instead of reusing an old one.

## 4. Mainnet ERC-20 proofs used a zero refund

**Problem:** Mainnet ERC-20 withdrawals require the relayer to receive native ETH for the user's gas refund, but proof generation used a zero refund while fee previews could include a non-zero refund.

**Fix:** The same refund value is now bound to both the fee and the proof.

- Native-coin withdrawals use `refund = defaultRefund = 0`.
- Mainnet ERC-20 withdrawals calculate the default native refund, or use the explicitly selected custom refund.
- The same decimal refund string is passed to the fee oracle and stored in `quote.refund`.
- The final proof reads the refund from that quote.
- On sidechains, the temporary proof used only for calldata and gas estimation uses zero fee and zero refund placeholders. The final proof uses the real quote returned by the oracle.

## 5. Incomplete relayer discovery from Multicall3

**Problem:** The relayer registry read up to 100 entries in one Multicall3 `eth_call` with a 30M gas limit. Restrictive public RPCs rejected the whole request, and the old logic dropped the failed chunk. A single malformed entry or a zero ENS resolver could also cause partial results to be cached as complete.

**Fix:** `services/registry/index.js` now uses:

- initial batches of 20 instead of 100;
- a 10M `eth_call` gas limit instead of 30M;
- recursive splitting of failed batches, for example 20 to 10 to 5;
- per-call failure isolation through `allowFailure`;
- no caching of partial results;
- both halves and all subsequent chunks are always probed after a rejection, so an unavailable entry at the first or a middle position cannot skip healthy siblings;
- node-wide transport/rate-limit errors (HTTP 429, timeout, connection failure, gateway/unavailable response) are classified as fatal for that validation pass and stop further chunk calls instead of recursively amplifying requests; unknown rejection/capacity errors still isolate possible poison entries by splitting;
- cache keys based on the actual relayer identity list rather than list length;
- in-flight request deduplication and defensive copies of cached results.

## 6. Relayer version admission allowed incompatible mainnet nodes and rejected the official sidechain image

**Problem:** Mainnet accepted relayers with old fee policies, including `4.1.6` and `4.1.7`, which are not aligned with the new `0.05 gwei` tip floor. The sidechain policy rejected every prerelease version, which excluded the Docker Hub v5 relayer `5.0.0-beta.12`.

**Fix:** Version admission was centralized in `utils/relayerCompatibility.js`.

- Mainnet accepts stable `4.x` versions from `4.1.8` onward and explicitly blocks `4.1.6` and `4.1.7`, along with older versions and prereleases.
- Sidechains accept stable `5.x` versions and the exact verified prerelease `5.0.0-beta.12`.
- Arbitrary prereleases and incompatible major versions are rejected.

The mainnet `4.1.6` and `4.1.7` exclusions are intentional; their rationale is described in section 14.

## 7. Reward account binding was inconsistent

**Problem:** `rewardAccount` was checked against the registered relayer only on mainnet, using a case-sensitive comparison. The old check also relied on a network-specific condition spread through the status action.

**Fix:** Reward-address policy is explicit.

- On mainnet, a known registered relayer must advertise a `rewardAccount` equal to its registered address, compared case-insensitively.
- Custom mainnet relayers remain exempt because they have no registered address.
- Sidechain relayers are not required to use the registered owner as `rewardAccount`; they may use a separate reward address.
- The on-chain check that the registered event address matches the Aggregator owner remains in place.

## 8. Injected wallet connection supported only one effective provider

**Problem:** All injected-wallet choices used `window.ethereum`. When several extensions were installed, only the provider exposed on that global could be reached, and wallet identity relied on flags such as `isMetaMask`. WalletConnect v1 was obsolete and WalletConnect v2 would introduce a project ID and relay dependency.

**Fix:** Injected browser wallets are discovered through EIP-6963 without WalletConnect.

- `plugins/eip6963.js` starts client-only discovery by listening for `eip6963:announceProvider` and dispatching `eip6963:requestProvider`.
- `services/injectedWallets.js` stores `{uuid, name, icon, rdns, provider}`. Provider objects stay outside Vuex.
- Vuex stores only `{uuid, name, icon, rdns}` metadata plus the selected UUID and RDNS.
- The connect modal renders the wallets actually discovered and their icons.
- `this.$provider.initProvider` receives the selected provider through a managed facade, so all requests go to that wallet.
- A legacy `window.ethereum` entry is exposed only when no EIP-6963 wallet announces. Saved wallets that disappear are not silently replaced.
- UUID/RDNS selection is persisted and restored on reload.
- Saved legacy `metamask` sessions try EIP-6963 `io.metamask` first, then migrate through the legacy injected entry; old injected MetaMask exposing `isMetaMask` is identified as `io.metamask` for capability checks. Old generic/mobile wallet names resume through the legacy entry instead of being unconditionally logged out.
- The provider selection is committed before cold-load unsupported-chain detection, so `checkMismatchNetwork` can resolve the saved provider and display the network mismatch state.
- EIP-6963 discovery does not imply MetaMask's encryption API support. All injected wallets default to `isPartialSupport:true`; only the `io.metamask` RDNS is treated as full on-chain-account support. Other wallets keep recovery-key backup available without offering unsupported `eth_getEncryptionPublicKey`/`eth_decrypt`.

WalletConnect was removed completely: its connector service, store branches, reconnection flow, socket listeners, button, styles, icon, environment variable, and `@walletconnect/web3-provider` dependency were deleted. Only cleanup of old `walletconnect` browser storage remains, so stale sessions are discarded and the user reconnects with an injected wallet.

## 9. Wallet initialization and event listeners caused duplicate or stale behavior

**Problem:** During connection, `onSetInitializeData` could start a second initialization before the first one marked the session initialized. This registered duplicate account and chain listeners. The underlying `nuxt-web3-provider` also kept its own reload listeners after logout or a wallet switch, so an event from an inactive wallet could reload the page.

**Fix:** In `store/metamask.js`:

- the session is marked initialized before `onNetworkChanged` runs;
- a managed provider facade tracks both the application's listeners and the internal listeners attached by `nuxt-web3-provider`;
- logout and wallet switches remove all tracked listeners from the old provider;
- `chainChanged` uses the chain ID from the event instead of a captured initial value.
- Cold-load migration commits the discovered wallet selection before checking its chain. Mismatch detection now compares the wallet-reported chain with the application's selected network instead of comparing two values from the same wallet. An unsupported wallet chain sets the mismatch warning and returns without starting a second initialization or deleting the saved provider selection.

The wallet buttons were also simplified so only the real EIP-6963 icon is rendered. The inherited empty `::before` icon was removed and the icon was set to 36 by 36 pixels.

## 10. Mainnet gas lookup called a discontinued third-party API

**Problem:** When the mainnet EIP-1559 estimate failed, the legacy fallback in `@tornado/gas-price-oracle` requested `https://etherchain.org/api/gasnow`. That service is discontinued, caused CORS errors, leaked a user request to a third party, and delayed the next fallback.

**Fix:** `utils/gasOracle.js` configures the mainnet oracle created in `store/fees.js`:

- the reduced `minPriority` tip floor remains `0.05 gwei`;
- the Etherchain entry is removed from `offChainOracles`;
- the EIP-1559 primary path remains;
- if EIP-1559 estimation fails, fallback proceeds to the on-chain Chainlink oracle and then the configured RPC gas price without calling Etherchain.

## 11. A fresh browser could report a false new-version notice

**Problem:** The layout displayed the new-version notice whenever the notification flag was empty, including the first visit in a clean browser.

**Fix:** `utils/versionNotice.js` records the deployed application version in `seenAppVersion`.

Browsers from the previous UI with the legacy `hasNotify` flag but no `seenAppVersion` are treated as returning users (`legacy-notified` baseline), so the first upgraded visit can announce the commit change. Truly fresh browsers still establish a silent baseline.

- A first visit only establishes a baseline.
- Reopening the same deployed version does not notify.
- A notice appears only for a returning browser when the deployed version changes.
- Debug or missing versions and unavailable local storage fail silently.

## 12. The static event-cache updater could silently keep incomplete and stale data

**Problem:** Published `static/events/*.json.gz` files are point-in-time snapshots. The old `scripts/updateEvents.js` refreshed them with a single legacy RPC path: fixed 10,000-block `eth_getLogs` ranges through the first configured RPC. Public providers rejected requests with `request exceeds the allowed range or size` or a block-range server limit. The helper caught each error, logged it, did not retry a smaller range, and still allowed the caller to write the merged cache. That could leave missing deposits or withdrawals, stale snapshots, incorrect leaf-index continuity, or a Merkle tree that did not match mainnet. The browser runtime has Graph and RPC delta logic, but that does not repair an incomplete offline snapshot before publication.

**Fix:** The event refresh was changed to **The Graph historical backfill + adaptive RPC head + on-chain validation + atomic replacement**.

- Added `scripts/helpers/graphBackfill.js`.
  - Calls The Graph directly from Node with native `fetch`; it does not depend on browser storage or the frontend Apollo client.
  - Reads `_meta.block.number` to determine the indexed height.
  - Backfills deposits and withdrawals with `blockNumber_gte` and `blockNumber_lte`.
  - Paginates with immutable entity IDs through ordered `id_gt` cursors instead of `skip` or overlapping block-number pages.
  - Checks HTTP and GraphQL errors, retries transient failures with exponential backoff, and throws on failure instead of returning partial pages.
  - Supports `GRAPH_API_KEY` for the gateway key.
- Added `scripts/helpers/eventRanges.js` for the recent RPC tail.
  - The last 10 blocks are reserved for RPC by default through `UPDATE_RPC_TAIL_BLOCKS`; they do not rely solely on Graph's indexing edge.
  - Each initial RPC request covers at most 10,000 blocks.
  - Errors indicating a range or response-size limit recursively split the inclusive range in half.
  - Rate-limit and transient errors retry the same range with exponential backoff.
  - A single block that still cannot be fetched is fatal; the updater no longer skips a failed chunk.
- Reworked `scripts/updateEvents.js`.
  - Deposits merge from the cached tail. Withdrawals always rebuild from the full Graph history beginning at the deployment block, filling historical holes left by old RPC updaters. Fresh Graph/RPC records are authoritative and replace cached metadata.
  - If a previously cached withdrawal is absent from the fresh Graph/RPC result, the updater reads its on-chain transaction receipt, requires a successful transaction and matching pool `Withdrawal` event/nullifier, and recovers authoritative `to`, `fee`, block number and block timestamp. Missing receipts/logs abort; stale cached fields never override fresh metadata.
  - A missing gzip cache initializes empty at the deployment block; a corrupt existing gzip aborts instead of being treated as empty.
  - Merges the existing snapshot, Graph historical events, and RPC-tail events.
  - Deduplicates deposits by `leafIndex` and withdrawals by `nullifierHash`; conflicting duplicates abort the update.
  - Deposit validation requires `leafIndex` to be continuous from zero, valid commitments and transaction hashes, and monotonic block numbers.
  - Withdrawal validation requires unique nullifiers, valid recipients and transaction hashes, and monotonic block numbers.
  - On-chain deposit validation calls `nextIndex()` and `getLastRoot()` at the fixed target snapshot block. The merged event count must equal `nextIndex`, and the locally rebuilt MiMC Merkle root must equal the contract's last root.
  - On-chain withdrawal validation checks a deterministic sample of merged nullifiers with `isSpent(bytes32)` in addition to the complete uniqueness/structure checks.
  - Output is published only after all validations pass: both plain JSON and the canonical `.json.gz` are written to temporary files, the gzip is inflated and checked, then renamed into place with the canonical gzip last. Runtime and tree readers therefore see the old complete snapshot or the new complete snapshot. Any Graph, RPC, continuity, count, or root failure exits non-zero and leaves the existing canonical cache untouched.
  - RPC retries are bounded per failed range; only confirmed range/size errors are split, preventing persistent rate limits from recursively multiplying requests.
  - The encrypted-note updater now uses The Graph `encryptedNotes` backfill plus the adaptive strict RPC tail. Failed RPC chunks throw instead of being swallowed, events are validated/deduplicated, and canonical JSON plus gzip are published through temporary renames only after the fetch succeeds. Its resume checkpoint is the maximum cached block (encrypted notes are stored newest-first), avoiding a rescan from the oldest cached event. `update:zip` validates encrypted-note and event gzip files directly with missing files disallowed and fails on corrupt/non-array/duplicate artifacts; its async entrypoint has an explicit catch and non-zero exit code.
  - Graph requests use the project's explicit `node-fetch` dependency. The per-attempt deadline covers response headers and body parsing, passes `timeout` and an abort signal to the transport, and keeps the updater compatible with Node 14.
  - `UPDATE_RPC_URL` selects a dedicated or archival RPC for the refresh without editing `networkConfig.js`. `UPDATE_EVENTS_OUTPUT_DIR` allows a local dry run without replacing tracked caches. `scripts/helpers/download.js` also respects the RPC override for the separate encrypted-note updater.

The refresh remains a separate pre-build step. Because `update:events` publishes canonical gzip directly, `yarn update:tree` can consume the refreshed cache immediately. `update:zip` no longer overwrites event gzip files from stale plain JSON; it validates the canonical event files and handles other legacy compressed artifacts. Then generate the static build, validate it, and publish a new CID. The event updater does not silently reuse an old validated file after a failure.

## 13. Mainnet RPC startup selection accepted unreachable or unsuitable endpoints

**Problem:** Mainnet configured eight public RPC candidates and selected the first one for which `eth_getChainId` succeeded. That did not establish a fresh synced block, working contract calls or EIP-1559 fee support. Candidates also change availability, rate limits and CORS policy over time. Replacing a failed user-selected custom RPC with a predefined public endpoint could silently violate the user's RPC/privacy choice.

**Fix (phase one, startup only):**

- Added `utils/rpcHealth.js`.
  - Sends bounded JSON-RPC probes with a 2.5 second deadline per request and structured timeout/HTTP/JSON-RPC errors.
  - Checks `eth_chainId`, latest block number/timestamp/base fee, a read-only `eth_call`, `eth_feeHistory` for one recent block at P50, `eth_maxPriorityFeePerGas` and `eth_gasPrice`.
  - Requires the expected chain, a fresh non-future block, successful `eth_call` and valid `eth_feeHistory` base fees. Missing optional `maxPriority` or `gasPrice` marks the node `degraded` rather than rejecting it.
  - Returns measured capability observations and latency. Unmeasured `getLogs` and archive-state capabilities are explicitly `null`, not false; no claim is made about maximum log range.
  - Does not poll in the background, route individual requests or retry fee/price calculations on another endpoint.
- Updated mainnet defaults in `networkConfig.js`.
  - Keeps four candidates that were probed live at implementation time: PublicNode, dRPC, SentioRPC and Pocket. PublicNode is the initial preferred candidate.
  - Removed the duplicate MEV Blocker entries and endpoints that failed the probe (bad gateway, HTTP 410, HTTP 429 or dead DNS) from the default list.
  - Adds mainnet `rpcHealth` thresholds (`timeoutMs`, `maxBlockAgeMs`). This is a point-in-time operational choice, not a guarantee of future availability or privacy.
- Updated `store/settings.js`.
  - Mainnet checks use the new health observations. When the saved predefined endpoint fails, configured candidates are probed sequentially in priority order and stop at the first healthy node. Degraded nodes are only retained if no healthy candidate exists. This preserves healthy-over-degraded preference without disclosing one failed lookup to every public provider simultaneously.
  - Freshness prefers the RPC response's HTTP `Date` header over the local device clock, avoiding false stale/future rejection when a user's clock is skewed; providers/mocks without that header fall back to local time.
  - Records RPC provenance (`default` or `custom`). A failed custom RPC throws the existing RPC-down error and does not fall through to predefined candidates or overwrite the saved choice. A custom RPC missing only optional fee methods remains usable as degraded.
  - Sidechain selection retains its existing `Web3.getChainId` path in this phase.

This is intentionally not the full Capability-aware RPC Pool. Once a startup choice succeeds it remains fixed; a runtime failure does not auto-switch. Fees/price actions, quote/proof lifecycle, Web3 provider and relayer submission are unchanged. Full runtime failover and capability routing remain separate future work.

### 13.1 Verification performed

- The full regression suite passed: 13 suites and 157 tests. This includes the original RPC health/selection tests plus coverage for stale-note identity, proof/relayer binding, expected-note forwarding before oracle calls, wallet-proof preservation, inherited token-key rejection, Multicall poison positions, node-wide RPC failures without request amplification, bounded RPC retries, missing/corrupt cache initialization, canonical gzip publication, sequential private RPC fallback, HTTP Date freshness under a skewed local clock, newest-first encrypted-note checkpoints, legacy MetaMask identification, Graph body-stall deadlines, encrypted-note Graph mapping, and one-shot wallet fee fallback.
- ESLint on the changed files, `git diff --check`, and the Node 20 `yarn build:lts` production build passed.
- A live probe through the committed health utility checked PublicNode, SentioRPC, Pocket and dRPC. All four returned the same recent mainnet block and passed the required `eth_call` and `eth_feeHistory` checks. PublicNode, SentioRPC and Pocket were `healthy`; dRPC was `degraded` because its optional priority-fee suggestion failed transiently in that sample. It remained valid and ranked after healthy candidates.
- Unmeasured `getLogs` and archive-state capabilities stayed `null`. The probe did not submit transactions or change proof/wallet behavior.
- A live dry run of the hardened updater rebuilt all four mainnet ETH withdrawal histories from deployment through block 26,744,054. Fresh Graph records were authoritative; 24 / 14 / 7 / 5 cached-only withdrawals for 1 / 10 / 0.1 / 100 ETH were absent from that Graph snapshot and were successfully recovered from verified on-chain receipts/logs. Final unique counts were 74,395 / 97,590 / 80,868 / 49,728 for 0.1 / 1 / 10 / 100 ETH. The recent RPC tail and on-chain spent samples passed, and written canonical gzip files loaded through the existing cache reader.
- A live incremental ETH deposit run validated four pools against on-chain `nextIndex` and rebuilt MiMC roots through block 26,744,085 and published both artifacts. Graph requests ran through the explicit `node-fetch` transport. Dry-run artifacts were written only under `/tmp`.
- A live encrypted-note helper probe fetched 13 `EncryptedNote` events from a small recent mainnet range and returned only typed events; pointing it at an unreachable RPC rejected with `Invalid JSON RPC response` instead of returning the sentinel partial input. A live Graph transport probe returned metadata plus 224 deposits over a small range through the abortable node-fetch path.
- All seven release chains were refreshed into `/tmp/release-refresh` first, then installed: 84 Deposit/Withdrawal snapshots plus 7 encrypted-note snapshots. Deposit snapshots passed on-chain `nextIndex` and rebuilt root checks; Withdrawal snapshots passed uniqueness, recovered cached-only receipts where Graph lagged, and on-chain spent samples. Empty native pools are accepted only with zero events and zero on-chain deposit count.
- Strict `yarn update:zip` completed exit 0 over 84 event logs and 7 encrypted-note logs, validating all release-chain canonical gzip files and the generated native tree slices/bloom artifacts. Tree rebuilds for all seven chains completed exit 0; empty native pools are skipped instead of failing BloomFilter construction.
- Default `yarn test` coverage collection completes after removing unsupported optional chaining syntax from the wallet modal. Coverage currently instruments only untested Vue components and therefore reports zero percentages, so it is not used as a quantitative threshold.

### 13.2 Release decision on runtime RPC failure

This static release accepts startup-only RPC selection as a documented availability limitation. It does not transparently switch a selected RPC in the middle of a fee quote or proof. If the chosen public endpoint fails after startup, gas/price refreshes can fail until retry/reload; proof safety is unaffected because proofs remain bound to their final quote and relayer. No controlled public RPC domain/proxy is available in the repository deployment, so a controlled primary could not honestly be declared live. A later release should add either that controlled entrypoint or operation-level Fees/Token-price failover with quote invalidation. The seven static release chains are listed in `releaseChains`; `updateZip` strictly validates only those published artifacts.

### 13.3 Wallet fee fallback and browser smoke verification

The wallet `eipDisable` retry is no longer an unchanged recursive call. `buildWalletGasParams` removes all fee fields on an explicit EIP-1559-rejection retry so the wallet chooses its legacy fee; the retry is attempted at most once. Mainnet `2 * baseFee + tip` and sidechain passthrough are covered by unit tests.

Real headless Google Chrome tests against a freshly generated production build verified:

- saved legacy `metamask` restores through `legacy-injected`, is identified as `io.metamask`, logs in with the mock account and remains full-support;
- saved legacy `generic` restores through the legacy provider as partial-support and does not offer full encryption capability;
- a cold-loaded EIP-6963 provider on unsupported chain `0x2711` sets `mismatchNetwork=true`, shows the mismatch banner, preserves `provider=injected` plus saved UUID/RDNS, and raises no page exception or console error.

## 14. Why mainnet relayers `4.1.6` and `4.1.7` are blocked

The exclusion of `4.1.6` and `4.1.7` is a deliberate compatibility policy, not an accidental version-check omission. Both can reject quotes from the new UI, but they do so for different reasons.

### 14.1 Different gas and priority-fee policy

- The updated mainnet frontend targets the Glamsterdam-era gas model and uses a `0.05 gwei` priority-fee floor. A higher RPC suggestion is still followed.
- `4.1.6` uses the older mainnet fee policy with a `3 gwei` tip floor and older gas assumptions. The upgrade proposal records that `4.1.6` relayers reject quotes from the new UI.
- `4.1.7` is not the legacy `3 gwei` policy: it already uses Glamsterdam dynamic gas with an `800,000` base gas limit and a `0.3 gwei` tip floor. Upstream confirms that this floor rejects quotes from the new UI when the live network suggestion is below it. The fee check requires the higher tip while the new frontend quotes with the lower floor.

Keeping these behaviors would require the client to maintain version-specific fee calculations, tip floors, gas defaults, and proof-time pricing. A quote computed for one policy may be too low for a node following another policy, or may overpay under the new model. Supporting both would therefore expand the client's compatibility branches and still leave a risk of fee rejection or inconsistent refunds.

### 14.2 Accepting `4.1.6` or `4.1.7` creates a harmful incentive

If the frontend continued to select `4.1.6` or `4.1.7` alongside newer relayers, operators could remain on the higher-tip policies of `3 gwei` or `0.3 gwei`. Old nodes paying a higher priority fee are more attractive to block builders, so they can win withdrawals against relayers that migrated to the new `0.05 gwei` policy. Relayers would then rationally stay on or revert to an older version.

The frontend therefore refuses both versions instead of feeding that adverse selection. Migration requires the client admission policy and the relayer fleet to move forward together.

### 14.3 Scope of the exclusion

- Mainnet accepts stable versions from `4.1.8` onward; `4.1.6`, `4.1.7`, older versions, and prereleases are rejected.
- `4.1.8` and `4.1.9` align the mainnet tip floor with the new UI at `0.05 gwei`.
- The policy is enforced before a relayer is selected. An excluded node is not used as a fallback.
- `4.1.7` may accept a quote when the live priority-fee suggestion is already at or above its floor, but it is not supported or selected because low-fee conditions cause rejection and its higher tip harms migration incentives.
- This policy alone does not claim that every old relayer proof must fail. It states that these fee/tip behaviors are outside the supported release contract and would undermine migration if accepted.
