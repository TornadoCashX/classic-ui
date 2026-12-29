# Classic UI 上线前修改说明与审计记录

- 日期：2026-12-29
- 基线：`1d258f8`（`Mainnet gas defaults for Glamsterdam`）
- 分支：`fix/relayer-fee-consistency`
- 目标：修复主网提现费用/退款一致性、relayer发现、版本策略、钱包连接及失效gas外连，并完成本地端到端验证。

## 1. 结论

当前修改在约定范围内完成了费用快照、退款绑定、异步报价生命周期、relayer发现、版本策略、EIP-6963多钱包发现和失效GasNow清理。自动化回归、lint、生产构建以及本地真实主网/BSC/Polygon fork测试均已完成。

上线前仍需在发布流水线和真实钱包环境完成第8节的发布检查项。本文件记录的证据来自本地Anvil fork和Docker relayer，不等同于真实主网资金交易。

## 2. 费用与proof一致性

### 2.1 不可变quote与唯一报价入口

- `store/fees.js`
  - `buildWithdrawalQuote`只构造冻结的新quote，不读写旧预览fee，也不在构造过程中修改application状态。
  - `requestWithdrawalQuote`是生成proof前的唯一报价入口，使用generation丢弃过期成功/失败响应。
  - 新增`withdrawalQuote`、`quoteStatus`、`quoteError`、`quoteGeneration`。
  - 请求开始、失败、invalidate时清空旧quote、preview fee和networkFee；仅当前generation可提交结果。
- `store/application.js`
  - proof只消费最终quote中的`relayerAddress/fee/refund`，不再读取`rootState.fees.withdrawalFeeViaRelayer`。
  - 主网ERC-20的默认退款由本地oracle计算，自定义退款显式保存；非自定义报价成功后才更新有效ETH purchase状态。
  - `parseWithdrawalQuote`要求fee/refund/relayer地址为非负/有效值。

### 2.2 退款与费用同源

- 原生币：`refund = defaultRefund = 0`。
- 主网ERC-20：同一份`refund.toString(10)`既进入oracle费用计算，也进入`quote.refund`及最终proof。
- 自定义ETH purchase不再被默认oracle结果覆盖，也不再通过浮点比较猜测用户是否编辑。
- BSC/Polygon等侧链：dummy proof只使用`fee=0/refund=0`占位并用于估gas；最终proof使用真实报价返回的fee/refund/relayer。

### 2.3 UI与生命周期

- `components/settings/tabs/RelayerTab.vue`：保存或随机重选relayer后立即invalidate并刷新报价。
- `store/relayer.js`：`pickRandomRelayer`设置新选中节点后立即invalidate。
- `components/withdraw/Withdraw.vue`：报价期间禁用提现按钮，失败时显示错误并隐藏旧的费用总额；每次提现重新生成proof。

## 3. Relayer发现与版本策略

### 3.1 Multicall3容错

`services/registry/index.js`：

- Multicall3初始chunk从100降为20；
- `eth_call` gas上限从30,000,000调整为10,000,000；
- 批次因RPC请求限制/gas限制失败时递归二分；
- `allowFailure`逐项隔离失败，不完整结果不缓存；
- RPC整体不可用时提前终止；
- 缓存key从候选数量改为实际relayer身份列表，并返回副本；
- 合并同身份列表的并发验证请求。

### 3.2 版本策略

新增`utils/relayerCompatibility.js`：

| 网络 | 接受 | 拒绝 |
|---|---|---|
| Ethereum主网 | 稳定`4.1.8+`的4.x | `4.1.7`及更早、prerelease、其他major |
| BSC/Polygon等侧链 | 稳定`5.x`、精确白名单`5.0.0-beta.12` | 其他beta/prerelease、4.x、6.x |

主网不再接受仍使用旧3 gwei tip策略的4.1.6等节点，避免逆向激励和旧协议长期维护成本。未来主网4.2+及侧链新稳定5.x会按semver放行，发布时仍需确认协议兼容性。

### 3.3 rewardAccount绑定

- 仅Ethereum主网已知注册relayer要求HTTP `/status.rewardAccount`等于链上注册地址；
- 比较大小写无关；
- 主网custom relayer豁免；
- BSC、Polygon及其他侧链不要求等于注册owner，侧链可以选择独立reward账户；
- 主网链上`owner`与事件注册地址的原有校验保留。

## 4. 钱包连接

### 4.1 纯客户端EIP-6963发现

新增：

- `plugins/eip6963.js`
- `services/injectedWallets.js`

行为：

- 监听`eip6963:announceProvider`并派发`eip6963:requestProvider`；
- 校验并保存`{uuid,name,icon,rdns,provider}`；
- provider实例保存在Vuex外的客户端registry；
- Vuex只保存`{uuid,name,icon,rdns}`metadata和选中`uuid/rdns`；
- 钱包延迟announce可等待；保存的钱包缺失时要求重连，不静默替换；
- 仅当没有EIP-6963钱包时，延迟启用单个legacy `window.ethereum` fallback；
- 所有业务连接逻辑不再直接访问`window.ethereum`。

### 4.2 选择和初始化

- `store/metamask.js`
  - `selectedWallet`来自metadata；
  - `getEthereumProvider`从registry取得选中真实provider；
  - `askPermission`用选中provider调用`this.$provider.initProvider(selectedProvider,{})`；
  - walletName使用钱包公布名称；
  - 修复首次初始化重复执行；
  - 使用受控provider facade统一跟踪`nuxt-web3-provider`内部监听器；
  - 登出/切换时移除旧provider全部监听器，旧钱包事件不再刷新或影响新钱包。
- `middleware/provider.js`
  - 优先按`walletUuid`、再按`walletRdns`恢复；
  - 旧`metamask`持久化值迁移为`io.metamask`；
  - 无法匹配的旧值清除并要求重选。
- `components/web3Connect/Modal.vue`
  - 根据发现结果动态显示钱包名称、图标和按钮；
  - 图标仅接受合法`data:image/...`，显示为36×36px；
  - 不再叠加全局`::before`占位图标，按钮高度紧凑。
- `components/web3Connect/Button.vue`
  - 使用发现列表；移动端只有一个发现钱包时自动连接，多钱包打开弹窗。

### 4.3 移除WalletConnect

- 删除`services/walletConnect.js`；
- 删除仅用于WalletConnect重连的`components/Loaders/ApproveLoader.vue`；
- 删除WalletConnect按钮、store分支、socket监听、重连、样式、图标和`WC_BRIDGE`配置；
- 从`package.json`移除`@walletconnect/web3-provider@1.7.8`，同步更新`yarn.lock`；
- middleware只保留清理旧`walletconnect/walletconnectTimeStamp`本地存储的逻辑；
- 不引入WalletConnect v2或`WC_PROJECT_ID`。

当前支持边界：桌面浏览器注入钱包及手机钱包内置DApp浏览器中的injected provider。EIP-6963不能做电脑二维码、手机远程签名；跨设备场景不在本版本支持范围。

## 5. Gas oracle与Console

新增`utils/gasOracle.js`，并在`store/fees.js`的主网`TornadoFeeOracleV4`中使用：

- 保留主网`minPriority = 0.05 gwei`；
- 从legacy off-chain oracle中移除已失效的Etherchain GasNow；
- 保留EIP-1559主路径、Chainlink on-chain及RPC fallback。

修复后实际浏览器检查：

```text
TornadoFeeOracleV4
offChainOracles: []
onChainOracles: [chainlink]
minPriority: 0.05
gasPriceParams: { maxFeePerGas, maxPriorityFeePerGas }
```

全新浏览器22秒审计没有CORS或runtime异常；唯一warning为开发模式HMR `hot-update.js` preload提示，不进入生产构建。

## 6. 版本更新提示

- `layouts/default.vue`不再首次访问就根据`hasNotify`弹出New version；
- 新增`utils/versionNotice.js`：
  - 首次访问只保存`seenAppVersion`；
  - 相同部署commit不提示；
  - 仅回访浏览器检测到部署commit变化时提示；
  - debug/缺版本/localStorage不可用时安全降级。

## 7. 验证记录

### 7.1 自动化

环境：Node `v20.19.5`，Yarn `1.22.22`。

```text
Test Suites: 7 passed, 7 total
Tests:       78 passed, 78 total
ESLint（变更文件）通过
git diff --check 通过
yarn build:lts 通过（Nuxt Client Compiled successfully）
```

测试文件：

| 文件 | 覆盖范围 |
|---|---|
| `test/withdrawal-fee-snapshot.spec.js` | fee/refund绑定、旧fee不进入proof、主网及BSC/Polygon侧链 |
| `test/withdrawal-quote-lifecycle.spec.js` | 报价失败、切换失效、generation竞态 |
| `test/relayer-registry.spec.js` | Multicall3拆批、部分失败不缓存、并发去重 |
| `test/relayer-compatibility.spec.js` | 主网/侧链版本策略、主网rewardAccount绑定 |
| `test/eip6963-discovery.spec.js` | 多钱包发现、metadata与provider隔离、legacy fallback、等待announce |
| `test/gas-oracle-provider.spec.js` | Etherchain移除、Chainlink保留、0.05 gwei tip |
| `test/version-notice.spec.js` | 首次访问、同版本、升级、debug降级 |

`.babelrc`仅在test环境加入class-properties插件，供Jest解析既有registry class fields。

### 7.2 主网真实fork + Docker relayer

环境：Anvil主网fork、本地Docker relayer 4.1.8业务源码。该镜像是用可运行依赖迁移重建的4.1.8，并非官方历史lockfile原封镜像。

三笔均真实生成Groth16 proof、广播并`CONFIRMED`：

| 用例 | 交易 | 结果 |
|---|---|---|
| 原生ETH 0.1 | `0xad5aa70508d1d4ab74d2fc2ffe52d730db258a57377a050f490ae22e9fb89b2d` | `status=1`，gas 393771，收款人收到0.1 ETH减fee |
| DAI 100默认ETH退款 | `0xa31a370a0194f57cab2f2c35332949c06b13e224afdea5228a522953fe66aad6` | `status=1`，gas 443897，真实收到默认ETH退款 |
| DAI 100自定义0.001 ETH退款 | `0xa602394051a6bc6f200c8905d17c89d30de05ffa74197707a19a702362f89df3` | `status=1`，gas 384697，完整收到0.001 ETH自定义退款 |

核对：

- 收款人ETH增加`1122820456770000 wei` = 默认退款`122820456770000 wei` + 自定义`1000000000000000 wei`；
- 两笔DAI relayer收入合计`5750737327034461220 raw DAI`，与fee总和一致；
- 收款人DAI余额与净提现金额一致；
- 三个nullifier均已花费。

### 7.3 BSC/Polygon真实fork + 官方Docker v5

实际Docker Hub拉取运行：

```text
tornadocash/relayer:v5.0.0-beta.12
sha256:226f339ac8180053874a3c39d43dee114edf529cf72ac9df997727ca1d957f1b
```

Docker Hub `latest`内部为3.0.3，没有稳定v5标签，因此验证对象是官方beta12。

#### BSC

- 网络：Anvil fork chainId 56；
- 实例：BNB 100池`0x1E34A77868E19A6647b1f2F47B51ed72dEDE95DD`；
- 充值tx：`0xd490e45c09d7946eca354f714fd31188c288950c366673f43ae62ea91643adb3`，`status=1`，gas 894514；
- 前端实际报价：fee `0.0514935239 BNB`，其中serviceFee `0.05 BNB`、networkFee `0.0014935239 BNB`，refund=0；
- 官方v5 worker：sent fee `0.0514935239`，desired fee `0.05039`，feePercent `0.05`，通过校验并广播；
- 提现tx：`0x4095ad90a4a7de41f94dc5d1bb9b79ee003756024c1e77f686ee13bb09fc1814`，`status=1`，block 142230586，gas 357268；
- 收款人实际收到`99.9485064761 BNB = 100 - fee`，nullifier `isSpent=true`。

#### Polygon

- 网络：Anvil fork chainId 137，最终使用`polygon.drpc.org`上游；
- 实例：MATIC 100000池`0xa5C2254e4253490C54cef0a4347fddb8f75A4998`；
- 充值tx：`0xdb6c105f6149aa8455ada1d5c563bda380744d471529cca7c7e98e7e35848680`；
- 前端实际报价：fee `70.178181821644992919 MATIC`，其中serviceFee `70 MATIC`、networkFee `0.178181821644992919 MATIC`，refund=0；
- 官方v5 worker：sent fee `70.178181821644992919`，desired fee `70.10856809506621`，feePercent `70`，通过校验并广播；
- 提现tx：`0x7438cc8039911be7c03cd73093bbe23026eff0e6ad2c58a487c2b7c19e902ce0`，`status=1`，block 99911138，gas 357316；
- 收款人实际收到`99929821818178355007081 wei MATIC = 100000e18 - fee`，nullifier `isSpent=true`。

两条侧链测试均使用当前前端真实生成的514 hex Groth16 proof；官方v5 job API最终为`MINED`。本地测试通过手动`evm_mine`推进区块，未将旧版TxManager确认状态推进到`CONFIRMED`，但链上receipt为`status=1`，收款人余额和nullifier均一致。

Polygon首次使用PublicNode fork时worker已通过fee校验，但上游归档RPC返回403导致广播阶段失败；切换到dRPC重建fork后相同proof成功，不属于前端fee或proof错误。

### 7.4 钱包运行时验证

在隔离headless Chrome注入EIP-6963 MetaMask/Rabby，并故意令`window.ethereum`指向Decoy：

- 初始只发现两个metadata，没有provider进入Vuex，也没有向任何provider发起请求；
- 弹窗只显示MetaMask/Rabby及合法图标，不显示WalletConnect；
- 点击Rabby后`walletName=Rabby`、`ethAccount`为Rabby账户，请求只发往Rabby；
- 刷新后根据持久化uuid/rdns恢复Rabby；
- 登出清除provider、账户、选中uuid/rdns和全部监听器；
- 切换MetaMask后请求只发往MetaMask，旧Rabby监听器数量为0；
- 再触发旧Rabby `accountsChanged`不会刷新页面或改变MetaMask会话；
- 修复前同一流程中初始化及`eth_requestAccounts`重复，切换后旧Rabby仍保留2个内部监听器并触发页面reload；修复后已复测正常。

该验证使用模拟provider，不是MetaMask/Rabby真实扩展或真实手机钱包。

## 8. 上线前检查清单

### 必须完成

1. 固定最终commit并在干净环境执行`yarn install --frozen-lockfile`、78项测试和Node20生产构建；建议显式声明Babel class-properties devDependency。
2. 使用真实MetaMask/Rabby同时安装场景和真实手机钱包内置浏览器完成授权、拒绝、锁定、切账户、切链、刷新恢复、切换和登出验收。
3. 产品确认不再支持跨设备WalletConnect扫码；手机只支持钱包内置DApp浏览器或钱包官方deeplink打开本站。
4. 确认线上已有足够主网4.1.8/4.1.9 relayer，以及BSC/Polygon官方`5.0.0-beta.12`节点健康可用；确认主网生产relayer镜像确实包含新gas/tip策略。
5. 明确未来主网稳定4.2+及侧链新稳定5.x的放行策略；当前按semver自动接受，未经协议验证前可考虑收紧为精确白名单。
6. 启动或部署最终生产构建，检查production console，并对最终IPFS制品做真实小额提现验证。
7. 基于最终commit重新生成IPFS及Content Hash，确保发布的hash包含本文档和全部修改。

### 已知边界与运营注意

- 公共RPC可能限流；此前模拟测试曾观察到Pocket预算错误，全新浏览器审计未复现。属于外部可用性风险，可后续增加健康切换和退避。
- 主网已知注册relayer验证rewardAccount与注册地址一致；侧链按产品决定不验证，允许独立reward账户。
- EIP-6963钱包能力依赖钱包实现；不支持的旧钱包只走legacy fallback。PC二维码手机签名不受支持。
- 真实主网验证是在Anvil fork完成；侧链是在fork和官方beta12 Docker完成，不等同于真实公共网络资金交易。
- 主网gas仍可能因RPC估算失败进入Legacy fallback，但已不会再访问失效的Etherchain；最终fallback为Chainlink/RPC。

## 9. 变更文件索引

核心业务：

- `store/fees.js`、`store/application.js`、`store/relayer.js`、`store/metamask.js`
- `services/registry/index.js`、`services/injectedWallets.js`
- `components/settings/tabs/RelayerTab.vue`、`components/withdraw/Withdraw.vue`
- `components/web3Connect/Button.vue`、`components/web3Connect/Modal.vue`
- `components/MetamaskNavbarIcon.vue`、`components/Loaders/Loader.vue`
- `layouts/default.vue`、`middleware/provider.js`
- `plugins/eip6963.js`

工具与兼容：

- `utils/gasOracle.js`、`utils/relayerCompatibility.js`、`utils/versionNotice.js`
- `constants/variables.js`、`services/index.js`、`nuxt.config.js`
- `.babelrc`、`.env.example`、`package.json`、`yarn.lock`
- `assets/styles/components/_button.scss`、`_icon.scss`、`_wallets.scss`

删除：

- `services/walletConnect.js`
- `components/Loaders/ApproveLoader.vue`
- `assets/img/walletConnect.svg`

新增测试：`test/`下7个对应spec，共1385行。
