# Release Fix Notes

[中文版本](RELEASE_AUDIT.md)

This document records in plain language the release fixes on the `fix/relayer-fee-consistency` branch, the changes made for each area, and the verification actually completed before release.

## 1. Withdrawal Fee Cache Problems

### 1.1 A proof could use an old withdrawal fee

**Issue observed:** When generating the zero-knowledge proof, the code read the fee shown in the UI preview. After changing relayers, failing a quote, or receiving an old response late, that preview could describe something other than the final relayer and refund.

**Resolution:**

- Showing a quote and generating a proof are now separate steps.
- A final quote first records the relayer address, fee, network fee, and refund. The proof uses only that final quote, never the preview value.
- Every quote is tied to one specific note (chain, currency, amount) and one specific relayer (address, URL).
- After proving, submission checks again that the proof arguments still match the saved quote and current relayer. If they do not match, nothing is sent.

### 1.2 Changing the relayer or editing the ETH refund still used old values

**Previous behavior:** Changing relayers did not reliably invalidate the old quote. A user-entered ETH refund could also be compared as a floating-point number or overwritten by the default value.

**Changes made:**

- Saving or randomly selecting a relayer immediately invalidates the old quote and asks for a new one.
- Changing relayers deletes cached proofs, and a relayer proof cannot start while discovery is running.
- A proof generated for an old relayer is refused at submission even if it finishes later.
- Custom ETH purchase mode has its own flag. Only a quote from the current request may update that preference, so a user-entered value is not overwritten by the default refund.

### 1.3 A failed or late quote left stale fees on the page

**Background:** A failed quote could leave the previous fee behind. A slower old response could overwrite a newer quote or a newer note page.

**What changed:**

- Quotes now have explicit states: generating, ready, failed, and invalidated.
- Starting a quote, failing it, or invalidating it clears the old quote and preview fees.
- Only the newest request may update the result; older responses are ignored when they arrive late.
- Withdrawal is disabled while a quote is pending and old totals are hidden. Quote failures are shown as errors.
- Note loading also has a version number. A slow old note cannot overwrite a newer note or clear the newer note's loading state.
- Every withdrawal generates a fresh proof instead of reusing an old one.

## 2. Ethereum ERC-20 Refund Mechanism

**Risk in the old flow:** Mainnet ERC-20 withdrawals need native ETH to refund the user's gas. The proof contained a zero refund while the UI preview could show a non-zero refund.

**Implementation:**

- Native-coin withdrawals use zero refund.
- Mainnet ERC-20 withdrawals use the default native-coin refund or the user's custom value.
- The same refund value is now used for both the fee quote and the final proof.
- On sidechains, the temporary proof used only to estimate gas contains zero fee and zero refund placeholders. The proof submitted for the real withdrawal uses the actual relayer quote.

## 3. Relayer Discovery Through Multicall3

**What users experienced:**

- Reading too many relayers at once with too high a gas limit caused some public RPCs to reject the whole batch.
- Old logic could drop a failed batch, or cache an incomplete list as complete because one entry or one empty ENS resolver failed.
- When the whole node was rate-limiting or down, continuing to split batches only multiplied requests.

**How it now works:**

- Initial batches are now 20 entries instead of 100, with a 10 million gas limit instead of 30 million.
- Batches split only for clear size or capacity errors, for example 20 → 10 → 5.
- Individual entries may fail without destroying healthy relayer results.
- After a failed batch, both halves and all following chunks are still checked; positions at the start or middle are not skipped.
- Whole-node errors such as HTTP 429, timeout, connection loss, bad gateway, and rate limiting stop the check instead of causing more splitting.
- Incomplete results are not cached. Cache keys use the actual relayer identity list, and requests are deduplicated with defensive copies of cached results.

## 4. Relayer Version Admission

**Issue observed:** Mainnet allowed old relayers with incompatible fee policies. Sidechains rejected every prerelease, which also blocked the official Docker image `5.0.0-beta.12`.

**Resolution:**

- Version rules now live in one shared utility.
- Mainnet accepts stable `4.x` versions from `4.1.8` onward. It explicitly rejects `4.1.6`, `4.1.7`, older versions, and prereleases.
- Sidechains accept stable `5.x` and the one verified prerelease `5.0.0-beta.12`.
- Other prereleases and incompatible major versions are rejected.

Section 14 explains why `4.1.6` and `4.1.7` are excluded.

## 5. Sidechains No Longer Require the Registered Address as `rewardAccount`

**Previous behavior:** `rewardAccount` was checked only on mainnet, using a case-sensitive comparison. The rule was spread across network-specific conditions and was unclear.

**Changes made:**

- On mainnet, a relayer with a registered address must advertise that registered address as `rewardAccount`. The comparison ignores letter case.
- Custom mainnet relayers have no registered address and remain exempt from that rule.
- On sidechains, `rewardAccount` does not have to be the registered address; a separate reward address is allowed.
- The on-chain check that the registration event address is the Aggregator owner remains in place.

## 6. Injected Browser Wallets Now Use EIP-6963 Discovery

**Background:** Every injected wallet had to fight over the same `window.ethereum`. When several extensions were installed, only the one holding that global could be reached. Wallet identity also relied on flags such as `isMetaMask`. WalletConnect v1 was obsolete, while v2 would add a project ID and another relay dependency.

**What changed:**

- Wallets are discovered through the EIP-6963 standard: listen for wallet announcements and actively request the provider list.
- Each wallet is identified by UUID, name, icon, RDNS, and provider. Provider objects stay outside Vuex; only the necessary metadata and current selection are stored.
- The connect modal shows the wallets that actually announced themselves. Whichever wallet the user selects receives every later request.
- The old `window.ethereum` compatibility entry appears only when no EIP-6963 wallet announces itself.
- The selected wallet is restored after reload. If a saved wallet is temporarily missing, it is not silently replaced by another wallet.
- Saved old `metamask` sessions first look for official `io.metamask`, then migrate through the legacy injected entry. An older MetaMask exposing `isMetaMask` is still identified as `io.metamask`.
- Old `generic`, mobile, and other legacy wallet names migrate to the generic legacy entry instead of being unconditionally logged out.
- EIP-6963 discovery only shows that a wallet can be selected; it does not prove support for MetaMask's encryption/account API. Only `io.metamask` is treated as full support. Other injected wallets are partial-support: they can connect and keep recovery-key backup, but the app does not call encryption APIs they do not support.
- WalletConnect v1 was removed completely: connector code, dependency, UI, icon, and environment variable. Only cleanup of old browser storage remains, so stale sessions expire and users reconnect with an injected wallet.

## 7. Duplicate or Stale Wallet Initialization and Event Listeners

**Risk in the old flow:**

- Initialization could start a second time before the first run marked the session ready, registering account and chain listeners twice.
- The underlying Web3 provider kept its own reload listeners after logout or a wallet change, so events from an old wallet could still reload the page.
- On cold load with an unsupported network, the code compared the wrong values, thought the network was fine, and started initialization again. It could delete the saved wallet choice.

**Implementation:**

- The session is marked initialized before network changes are processed.
- A managed provider layer records both the app's listeners and the internal listeners added by the underlying library. Logout and wallet switches remove all of them from the old provider.
- The `chainChanged` handler uses the chain ID from the event instead of the old value captured at startup.
- Cold load saves the discovered wallet before comparing the wallet's actual chain with the app's selected network.
- An unsupported chain shows only the network mismatch warning and stops further initialization. The saved provider, UUID, and RDNS remain, and no second initialization starts.
- Wallet buttons show only the real 36×36 EIP-6963 icon. The inherited empty `::before` icon was removed.

## 8. Removed the Discontinued Mainnet Gas API

**What users experienced:** When the mainnet EIP-1559 estimate failed, the old gas oracle called `https://etherchain.org/api/gasnow`. That service is discontinued. The call caused cross-origin errors, sent user requests to a third party, and delayed the next fallback.

**How it now works:**

- Etherchain was removed from the offline fallback list.
- The mainnet minimum priority tip floor of `0.05 gwei` remains.
- EIP-1559 is still tried first. On failure, fallback goes to on-chain Chainlink and then the configured RPC gas price without contacting Etherchain.

### 8.1 Why ETH Continues to Use the Current 0.05 gwei Minimum Tip

Ethereum mainnet (ETH) continues to use the current `0.05 gwei` minimum priority fee. This value was decided after sampling actual gas conditions and selecting a value from those observations: sampling shows the network's real fee level, and the chosen value needs to cover normal inclusion without unnecessarily raising withdrawal costs. This release therefore keeps the current `0.05 gwei` on ETH; it is not an unchecked legacy default. If the RPC recommends a higher priority fee, the frontend still follows that higher suggestion; `0.05 gwei` is a floor, not a fixed total gas price.

## 9. False New-Version Notice and Upgrade Notice for Existing Users

**Issue observed:** The “new version” notice appeared whenever the notification flag was empty, so even the first visit in a clean browser reported an update.

**Resolution:**

- The deployed application version is recorded in `seenAppVersion`.
- A completely new browser only establishes a baseline and shows no notice. Reopening the same deployed version also shows no notice.
- A notice appears only for a returning user when the deployed version changes.
- Browsers from the old UI that have the legacy `hasNotify` flag but no saved version are treated as returning users, so their first visit after upgrading can announce the new commit.
- Debug builds, missing versions, or unavailable local storage fail silently instead of showing an error.

## 10. Static Events, Encrypted Notes, and Tree Caches

### 10.1 The old refresh tool could silently leave incomplete data

**Previous behavior:** Static event caches are point-in-time snapshots. The old tool asked only the first RPC for fixed 10,000-block `eth_getLogs` ranges. Public RPCs often rejected those ranges or responses as too large. A helper swallowed the error, and the main flow still merged and wrote the cache. That could leave missing withdrawals, broken leaf-index continuity, stale data, or a Merkle tree that did not match the chain.

### 10.2 Graph supplies history, RPC supplies the newest blocks

**Changes made:**

- The Graph is queried with ordered immutable entity IDs to backfill Deposit and Withdrawal history from the deployment block.
- The latest 10 blocks are left to RPC by default, so the process does not rely only on Graph's indexing edge.
- Each RPC request covers at most 10,000 blocks. Clear range or response-size errors split the range in half. Rate limits and transient failures retry only the same range, with a bounded number of exponential backoff attempts.
- If even one block still cannot be read, the refresh stops. Failed ranges are never skipped.
- Graph requests have a deadline covering both response headers and body, and abort on timeout. A failure never returns a partial page.

### 10.3 Deposits and withdrawals are checked for completeness differently

**Deposits:**

- Merge incrementally from the cached tail. Check leafIndex continuity from zero, valid commitments and transaction hashes, and correct block order.
- At the fixed target block, read `nextIndex()` and `getLastRoot()` from the chain.
- Event count must equal `nextIndex`, and the locally rebuilt MiMC Merkle root must equal the on-chain last root.
- An empty pool may be published only if the chain really has zero deposits and the empty-tree root matches.

**Withdrawals:**

- Rebuild from full Graph history beginning at the deployment block every time. Fresh authoritative data replaces old cached fields, repairing historical holes left by the old updater.
- If the old cache contains a withdrawal that the fresh result does not return, read its on-chain transaction receipt. Require the transaction to have succeeded, the event to belong to the correct pool, and the nullifier to match. Then recover the real recipient, fee, block number, and block timestamp. If the receipt or log cannot be found, stop instead of presenting old fields as fresh data.
- Check unique nullifiers, valid recipients and transaction hashes, and block order. Also sample `isSpent` on-chain to confirm withdrawals really happened.

### 10.4 Encrypted notes use Graph plus RPC, and resume from the correct block

**Problems in the earlier flow:**

- Scanning with RPC alone was slow, and failures could be skipped before writing an incomplete file.
- Encrypted notes are stored newest-first, but the old code treated the last array entry as the latest block. Every run therefore rescanned from a very old block.

**What changed:**

- The Graph `encryptedNotes` index supplies history in pages, and strict RPC fills the latest tail.
- The resume point is now the maximum block number in the cache, not the last array position.
- Block number, transaction hash, and ciphertext are validated. A failure exits without writing a partial file.

### 10.5 Files are replaced only after validation

**Implementation:**

- Write temporary JSON and gzip files, inflate the gzip to check it, then rename into place with the canonical gzip last.
- Readers see either the complete old snapshot or the complete new snapshot, never a half-written gzip.
- A missing cache may initialize for the first time. An existing corrupt, duplicate, or wrongly structured cache stops the run.
- Refreshed event gzip files can be consumed directly by the Tree builder.

### 10.6 Tree and release validation now really fail on errors

**Problems in the earlier flow:** The Tree script only printed errors and still exited successfully. The old zip validator could overwrite event gzip files from stale plain JSON and treated missing files as empty caches.

**How it now works:**

- `updateTree` throws on leafIndex or compression errors and exits non-zero. Empty native pools are skipped instead of making BloomFilter fail on zero events.
- `update:zip` validates canonical gzip only and never overwrites it from old plain JSON.
- Missing, corrupt, non-gzip, non-array, or duplicate data fails.
- Native Tree bloom filters and generated slices are also checked. The library emits only non-empty slices, so bloom is required, a non-empty pool must have at least slice1, and every slice that exists must inflate and have the right structure.
- The seven chains with published static artifacts are explicit in `releaseChains`: Ethereum, Optimism, BSC, Gnosis, Polygon, Arbitrum, and Avalanche. ETC and Sepolia remain usable with live Graph data but are outside static release validation.

## 11. Mainnet RPC Selection at Startup

**What users experienced:** The old check accepted an RPC as soon as `eth_chainId` responded. The node might be out of sync, unable to call contracts, or unable to provide EIP-1559 data. Silently replacing a user-selected custom RPC would also change the user's node and privacy choice without permission.

**Resolution (startup only):**

- Each request has a 2.5-second deadline. Checks cover chain ID, latest block number and timestamp, latest base fee, one read-only contract call, EIP-1559 fee history, priority-fee suggestion, and gas price.
- A wrong chain, old block, future block, failed contract call, or invalid fee data makes a node unusable.
- A missing optional priority-fee or gas-price suggestion only marks the node degraded; it is not discarded.
- The mainnet defaults are now four live-probed candidates: PublicNode, dRPC, SentioRPC, and Pocket, with PublicNode first. Duplicate and unhealthy old entries were removed.
- When a saved public node fails, candidates are tried one at a time in priority order and stop at the first healthy node. Degraded nodes are used only if no healthy node exists. One failed lookup is not broadcast to every public provider at once.
- Block freshness prefers the RPC's HTTP `Date` header so a wrong local computer clock does not cause a false rejection. Local time is used only when that header is absent.
- Default and custom RPCs are distinct. A failed custom RPC reports the original node error and does not silently switch to a public provider or overwrite the saved choice.

### 11.1 Decision on RPC Failure After Startup

**This release explicitly accepts selecting an RPC only at startup and not switching automatically while running.**

Reason: the repository does not provision a controlled public RPC domain or reverse proxy, so we cannot claim a controlled primary is live. Transparently changing nodes between quoting and proving would also require invalidating old quotes and rebinding proofs. A global transparent proxy would be unsafe without dedicated handling.

The known impact is availability only:

- If the selected public RPC fails after startup, gas and token-price refreshes may fail until the user retries or reloads.
- A bound withdrawal quote, proof, and relayer are never switched to another node or relayer, so the financial parameters stay correct.

Later releases should either deploy a controlled primary RPC/same-origin proxy as the preferred endpoint, or add operation-level failover for fees and token prices that invalidates old quotes on a switch.

## 12. Useless Retry When a Wallet Does Not Support EIP-1559

**Issue observed:** When a wallet error mentioned `EIP-1559`, the code called the send function again with `eipDisable: true`, but the function never used that parameter. The retry sent the same fee fields again and could recurse repeatedly.

**Changes made:**

- Wallet fee parameters are built by a separate function.
- Normal mainnet EIP-1559 quoting still calculates `2 × baseFee + tip` to leave room for base-fee growth, without changing the original state object.
- When mainnet has no EIP-1559 estimate, legacy `gasPrice` is removed so the wallet estimates fees itself.
- On an explicit EIP-1559 rejection retry, `maxFeePerGas`, `maxPriorityFeePerGas`, and `gasPrice` are all removed so the wallet chooses its own legacy fee.
- The call retries at most once. If the retry also fails, the error is returned directly and no recursion continues.
- Non-mainnet chains keep their normal fee parameters.

## 13. What Was Actually Verified

### 13.1 Automated Tests, Static Checks, and Builds

- Regression tests: 13 suites, 157 tests, all passed.
- ESLint on changed files passed.
- `git diff --check` passed.
- The Node 20 production build passed. `yarn generate:lts` was also run to produce a final `dist/` containing the refreshed caches.

Coverage includes stale fees and cross-note mixing, relayer/proof binding, custom refunds, Multicall3 bad entries and whole-node failure, bounded RPC retry, cache integrity, sequential RPC fallback, HTTP `Date`, Graph response-body timeout, Graph encrypted-note mapping, legacy MetaMask identification, and one-shot wallet fee fallback.

### 13.2 Real Data Refresh for Seven Release Chains

All results were first written to a temporary directory and installed only after validation:

- 84 event gzip snapshots: 42 Deposit instances and 42 Withdrawal instances.
- 7 encrypted-note gzip snapshots.
- Native trees rebuilt successfully for all four mainnet ETH pools, Optimism, BSC, and the other release chains. Every non-empty native pool succeeded; empty pools were skipped by rule.

Validation performed:

- Deposits: event count equals on-chain `nextIndex`, and locally rebuilt root equals on-chain `getLastRoot`.
- Withdrawals: full rebuild from deployment, unique nullifiers, cached-only withdrawals missing from Graph recovered from verified on-chain receipts, then sampled to confirm they were spent.
- Empty pools: published only when on-chain count is zero and empty-tree root matches. A non-empty pool missing data cannot pass as empty.

Encrypted-note totals after refresh:

```text
Ethereum   3334 → 8229
Optimism     33 →   37
BSC       13674 → 14494
Gnosis      362 →  362 (nothing new)
Polygon    2631 → 2669
Arbitrum    481 →  509
Avalanche   918 →  926
```

### 13.3 Strict Release Validation

- `updateTree` exited 0 for all seven chains. Empty pools were skipped; other pools produced bloom filters and their non-empty slices.
- `yarn update:zip` actually exited 0.
- It read and validated 84 event logs, 7 encrypted-note logs, and their Tree artifacts, with nothing missing or corrupt.

### 13.4 Real Browser Smoke Tests

Real headless Google Chrome opened a freshly generated local production site with mocked EIP-1193 providers injected. Three legacy-session and abnormal cases were tested.

**Legacy MetaMask:**

- The saved `provider=metamask` session restored through `legacy-injected`.
- It was identified as `io.metamask`, the account logged in, and support remained full rather than partial.
- Page exceptions: 0. Console errors: 0.

**Legacy generic wallet:**

- The saved `provider=generic` session restored and logged in through the generic legacy entry.
- It remained partial-support and did not call MetaMask-only encryption APIs.
- Page exceptions: 0. Console errors: 0.

**Cold load on an unsupported network:**

- A saved EIP-6963 wallet reported unsupported chain `0x2711`.
- The page showed the warning that the app network does not match the wallet network.
- Saved `provider=injected`, UUID, and RDNS were all preserved.
- No second initialization started. Page exceptions: 0. Console errors: 0.

### 13.5 Remaining Non-Blocking Limitations

- Coverage tooling currently includes only Vue components without direct unit tests, so it reports zero and is not a quantitative gate. Regression assurance comes from the 157 tests.
- No automatic RPC switch after startup is an explicitly accepted availability limitation. See 11.1.
- Static caches are point-in-time snapshots. New on-chain events after publication are expected and do not mean the published files are wrong.

## 14. Why Mainnet Relayers `4.1.6` and `4.1.7` Are Blocked

This is an intentional compatibility policy, not an accidental version-check omission.

### 14.1 Their Fee Policies Differ From the New UI

- The new mainnet UI targets the new gas model and uses a minimum priority fee of `0.05 gwei`. If the RPC recommends more, it follows the higher suggestion.
- `4.1.6` still uses the old `3 gwei` minimum tip policy and older gas assumptions. It rejects quotes from the new UI.
- `4.1.7` already uses dynamic gas and an 800,000 base gas limit, but its minimum tip is still `0.3 gwei`. When the network suggestion is below that, it also rejects new-UI quotes.

Supporting both old and new versions would force the frontend to keep several old fee calculations, tip floors, and gas defaults. The same proof could be too low for one version and overpay for another, adding complexity and error risk.

### 14.2 Keeping Old Nodes Would Harm Migration

Old nodes that pay a higher tip are more attractive to block builders. If the new UI kept offering old nodes with `3 gwei` or `0.3 gwei` policies next to new nodes, relayer operators would have reason to stay on old versions or even revert from `0.05 gwei`. The frontend therefore does not select either version, so client rules and relayer upgrades move forward together.

### 14.3 Scope of the Exclusion

- Mainnet accepts only stable `4.x` versions from `4.1.8` onward.
- `4.1.6`, `4.1.7`, older versions, and prereleases are not selected or used as fallback.
- `4.1.8` and `4.1.9` align the mainnet tip floor with the new UI at `0.05 gwei`.
- `4.1.7` may accept a quote when the live network suggestion happens to be high enough, but it still fails in low-fee conditions and harms migration incentives, so it remains unsupported.
