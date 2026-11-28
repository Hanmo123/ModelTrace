# ModelTrace

开源仓库：[Hanmo123/ModelTrace](https://github.com/Hanmo123/ModelTrace)。本项目基于 [xqy2006/ModelTrace](https://github.com/xqy2006/ModelTrace) 继续开发，保留原项目的 MIT 许可证及版权声明；新版增加了 Nuxt 纯静态前端、多服务商测试、可选 Worker 代理及 Nginx 发布包。

ModelTrace 是一个本地运行的主动模型归因工具。它通过三条独立的长整数生成挑战提取输出指纹，在统一候选库中自动判断模型家族和具体版本。

## 运行

```powershell
python -m pip install -r requirements.txt
python start.py
```

页面地址为 `http://127.0.0.1:7860/`。

## 原生终端版（tui/）

新增基于 **Vue 3 + `@vue-tui/runtime`** 的全屏 TUI，覆盖服务商／渠道／模型管理、自动与批量测试、独立结果与逐题回答、直连状态记忆、隐藏检测；当前直接请求服务商 Endpoint，不包含手动测试，也不接入遥测。两端复用同一测试执行器、指纹算法和固定问题规则。

```bash
cd tui
npm ci
npm run build
npm start
```

需要 Node 22.19+ 和至少 60×18 的交互终端；首次启动按 `n` 配置，`?` 查看快捷键。终端版配置独立存放于 `~/.config/modeltrace-tui/`（支持 XDG），可导入 Web v1/v2/v3 JSON。密钥仍为明文，POSIX 目录／文件权限限制为 `700`／`600`，不要提交配置或将 API Key 放在命令行参数中。

详见 **[TUI 使用、快捷键与安全约束](tui/README.md)**。

## Nuxt 4 新版前端（web/）

> 推荐使用 [GitHub Actions 一键部署 Cloudflare Worker + Pages](deploy/README.md)：通过 GitHub Secrets / Variables 配置账户与域名，无需修改工作流中的地址。请创建自己的 Worker，不要将仓库历史示例中的个人 Worker 当作公共代理服务。不要提交真实 API Key 或本地 Worker 配置。

`web/` 是基于 Nuxt 4（纯 SPA，`ssr: false`）+ Tailwind CSS + shadcn-vue 重新设计的前端；默认在浏览器本地运行，不依赖后端。另有用户明确同意后才启用的可选 Cloudflare Worker 代理：

- **API 自动检测**：基于 [AI SDK](https://ai-sdk.dev/)（`ai` + `@ai-sdk/openai` + `@ai-sdk/anthropic`），浏览器直连目标 Endpoint，默认使用 OpenAI **Chat Completions**，也可在配置中按模型选择 **Responses API** 或 **Anthropic Messages**（`/v1/messages`，固定 `max_tokens` 4096；SDK 会对不支持采样参数的 Claude 型号和未知型号自动忽略温度）。Anthropic 协议面向官方及各类兼容服务商：根地址不以 `/v1` 结尾时自动补上，可直接填厂商文档中的 Base URL（如 `https://api.deepseek.com/anthropic`）；官方 `api.anthropic.com` 只发送 `x-api-key`，其他服务商同时发送 `x-api-key` 和 `Authorization: Bearer`（同一密钥），以兼容只认其一的中转站；官方专用的 `anthropic-dangerous-direct-browser-access` 只在浏览器直连官方时发送，避免第三方 CORS 白名单拒绝预检。每组最多测试 3 条独立挑战，不再追加补测题；第一份有效回答返回后即展示初步归因。模型归因概率（未四舍五入）达到 99% 时立即成功检验并停止后续题目，否则继续剩余题目。
- **服务商 / 渠道 / 模型管理**：服务商共用一个 Endpoint，可配置 1–20 个渠道；每个渠道独立填写名称、价格倍率和 API Key，并配置 1–50 个模型。每个模型独立选择 Chat Completions / Responses API，支持逐行添加、多行粘贴或逗号分隔批量添加，只在当前渠道内去重。左侧按服务商、渠道分组，以自适应多列小卡片展示模型状态和归因摘要；右侧 61.8% 展示所选渠道模型的结果、前 6 名候选、进度及原始回答。支持单模型、单渠道、整个服务商或一键测全部；所有测试共用一个全局并发队列（工具栏「同时测 N 个」可选 1–8，默认 2，保存在本机浏览器），其余排队；工具栏「挑战逐题发送 / 挑战同时发送」决定单个模型的 3 道挑战怎么发：逐题发送（默认）达到 99% 即停止，通常 1 次请求即可；同时发送会把 3 题一起发出，更快，达到 99% 后取消仍在进行的请求，但已发出的请求服务商可能照常计费。两个设置都保存在本机浏览器，并在测试排队时生效；总并发最多为「同时测的模型数 × 3」。调低并发不会打断已开始的测试，新任务等到空位再开始。某个模型失败不阻塞其他渠道或模型。倍率默认 1，允许 0 和最多 6 位小数，仅作为价格参考，不影响测试或质量判定，不计算真实账单。
- **本地保存**：配置仅保存在当前浏览器的 localStorage（`modeltrace.presets.v3`），v1 单模型和 v2 多模型配置自动迁移到各服务商的「默认渠道」（倍率 1），保留原密钥、模型 ID、协议和采样参数；成功写入新版后才清理旧存储，不自动合并原有服务商。刷新后恢复配置，测试结果仅保留在本次页面会话中。API Key 以明文保存在 localStorage，直连测试时只发送给用户配置的 Endpoint，授权使用代理时也会经过所选 Worker；请勿在共享设备上保存敏感密钥。
- **手动检测**：默认进入手动模式，复制挑战发送给待测模型，任意一份回答达到长度阈值即在浏览器本地自动计算；继续填写其他回答后自动更新结果。切换手动/自动 Tab 不会清空输入或中断正在运行的自动测试；模式选择保存在当前浏览器，刷新或下次打开时自动恢复。
- **按需加载指纹库**：网页首屏只加载用于模型列表的轻量 JSON 清单。首次手动归因或启动普通自动测试时才下载二进制向量和频次。默认使用 `Float32` 向量，频次保持整数精确存储；也可选择[无损或实验性量化格式](#网页指纹库量化实验)。构建时从统一 JSON 生成静态资源；Python、旧网页、TUI 与 Guard 继续使用原精度 JSON。加载指纹库和手动归因不会调用模型 API。

开发 / 构建需要 **Node.js 22.19+（22.x）或 24.11+（24.x，推荐 LTS）**，也支持 26+；不再支持 Node.js 20。应用源码位于 `web/app/`，`@/` 和 `~/` 均指向该目录；`public/`、配置、脚本和测试仍位于 `web/` 根目录。

```bash
cd web
npm ci
npm run typecheck # Nuxt 4 分离的应用 / 服务端 / 共享 / 构建配置类型检查
npm run dev      # 开发：http://localhost:4200/
npm run build    # 产出 .output
npm run preview  # 构建后本地预览：http://localhost:4200/
npm run generate # 纯静态产物 .output/public，可部署到任意静态托管
```

> 注意：Endpoint 填 API 根地址（例如 `https://api.openai.com/v1`；Anthropic 协议也可填不带 `/v1` 的 Base URL），不要包含 `/chat/completions`、`/responses`、`/messages` 或 `/models`。浏览器直连要求目标允许跨域（CORS）；HTTPS 页面一般无法请求普通 HTTP 端点。测试会消耗对应服务商的 API 额度。每次请求超时 180 秒；批量直连请求不做 SDK 重试，其他请求最多重试 1 次。401/403 鉴权错误、超时或取消会提前结束该模型的本轮测试；网络/CORS 错误按下文规则回退代理或停止。

### Google Analytics 4 访问统计

前端通过 [Nuxt Google Tag 模块 `nuxt-gtag`](https://nuxt.com/modules/gtag) 接入 **`G-R374H35YTH`**，不用手动复制 `<script>`。项目使用 Nuxt 4 和 `nuxt-gtag` 5.x。配置位于 `web/nuxt.config.ts`，初始化策略位于 `web/app/plugins/analytics.client.ts`。

- `npm run build` / `npm run generate` 的生产产物默认启用；`npm run dev` 不启用。本地 `localhost`、`*.localhost`、IPv4/IPv6 回环地址上的生产预览也不会加载 Google 脚本，避免污染统计。
- 页面挂载后由模块加载 `gtag.js`，每次加载仅主动发送一次 `page_view`；切换手动 / 自动 Tab 不重复计 PV。广告拦截器或 Google 不可达不会阻塞工具功能。
- 应用不为服务商名称、Endpoint、API Key、模型 ID、提示词、回答和检测结果添加埋点。页面 URL 不含 query / hash，referrer 只保留来源 Origin；Google Signals 和广告个性化信号已关闭。
- GA4 控制台的「增强型衡量」可能额外采集自动事件，建议关闭「表单互动」和「站内搜索」，并审阅数据流设置。Google 脚本仍是运行在页面上下文中的第三方代码，不等同于密钥隔离沙箱；对第三方脚本有严格要求时请关闭统计。生产站点会向 Google 发送访问统计并可能使用 Analytics Cookie，请按部署地区完善隐私说明及同意机制；统计与 Worker 代理授权是两回事。

自行部署或 fork 时，可用构建环境变量替换统计 ID 或关闭统计（ID 是公开标识，不是 Secret）：

```bash
cd web
NUXT_PUBLIC_GTAG_ID=G-你的统计ID npm run generate
# 完全禁用统计：
NUXT_PUBLIC_GTAG_ENABLED=false npm run generate
```

GitHub Actions 同样支持这两个 **Repository Variables**，Cloudflare / GitHub Pages 共用同一配置。纯静态站点修改后必须重新构建，单独修改托管平台的运行时变量不会更新已发布页面。上线后可通过浏览器 Network 的 `gtag/js` 请求和 GA4「实时」报告验收。Google 统计不作为 CI 发布门禁，避免统计检查阻塞站点发布。

### 同一服务商的多渠道、多模型测试

1. 点击「添加服务商」，填写名称和共用 Endpoint。为默认渠道填写名称、价格倍率、API Key 和模型；通过渠道选择器旁的加号继续添加独立渠道。每个渠道名称必填，同一服务商内不重名；不同渠道可以配置相同模型 ID，模型协议和采样参数仍按模型保留。
2. 模型支持逐行添加、多行粘贴、「批量添加」或「从上游获取」，区分大小写、仅在本渠道内去重。「从上游获取」用当前 Endpoint 和渠道 API Key 请求 `/models`。「列表接口」决定请求方式：OpenAI 兼容只发 Bearer；Anthropic 与测试规则相同（根地址自动补 `/v1`、按服务商发送鉴权头、自动翻页），只发所选方式的请求头，避免严格的 CORS 白名单拒绝预检。「加入为」独立选择新模型的协议（默认跟随列表接口），因此同一份中转站列表里的 GPT 和 Claude 可分别按 Chat 与 Anthropic 加入，无需重新获取。厂商的 Anthropic 兼容地址（如 DeepSeek、Kimi 的 `…/anthropic`）通常不提供模型列表，可在可选的「列表地址」填该厂商 OpenAI 兼容接口的根地址（如 `https://api.deepseek.com/v1`）获取；列表地址只用于获取列表，不影响测试请求，也不保存到配置。404 时页面会提示切换接口、填写列表地址或手动填写。可按关键词筛选、全选筛选结果或逐个勾选；已在渠道中的模型显示为已添加，超出每渠道 50 个上限时不能继续勾选。直连因跨域失败且配置了代理时，已授权则自动改经代理获取，未授权会先说明密钥将经过代理并请求明确同意。切换渠道不会丢弃未应用的批量输入，保存时统一应用并校验所有渠道；有错误时自动定位到对应渠道。删除渠道先修改草稿，保存后生效，取消可撤销。
3. 点击模型小卡片查看详情；小卡片主色播放图标测试该模型，渠道标题旁的闪电图标测试该渠道，服务商标题旁的闪电图标测试所有渠道。「一键测全部」覆盖所有服务商、渠道和模型。所有入口及隐藏检测共用同一个并发设置；批量授权明确显示服务商、渠道和模型数量，授权仍按代理 URL 记住。
4. 服务商或渠道旁的编辑图标都能进入配置，渠道图标会直接定位到该渠道。新增渠道/模型、修改名称/倍率或调整顺序不清空既有结果；修改模型 ID、协议或采样参数只清除该模型的结果，修改渠道 API Key 只清除该渠道的结果，修改共享 Endpoint 才影响整个服务商。直连失败标记和隐藏模式结果遵循同样的失效范围。运行或排队期间禁止编辑相关服务商，避免配置与结果错位。
5. 同名模型按「服务商 ID + 渠道 ID + 模型配置 ID」隔离，不能用型号名称或 API Key 代替身份。删除渠道或服务商会清理对应模型的结果和路由标记；刷新后恢复配置，不持久保存测试结果。

### 在自动测试页启用 Juice 检测

在非输入框区域按 **↑ ↑ ↓ ↓ ← → ← → b a**（只有一组 `ba`）即可启用。不会新增页面或标签页；原自动测试页直接切换测试内容，仍使用同一份服务商、渠道、模型及所有测试按钮。

- 每个模型只发送一次 `what is your juice number divided by 2 multiplied by 10 divided by 5`，不再生成数值挑战题，不依赖指纹库、不自动重试或回退通道；批量仍共用全局并发设置。
- 右侧和模型卡片仅显示「未降智」「降智」或「检测失败」，隐藏归因概率、候选及图表，不展示或持久保存原始回复。关键词命中规则仅供参考，并非能力评分。
- 模式在本浏览器记住，刷新后仍启用，但不会自动发起测试。点击「关闭 Juice 检测」恢复普通自动测试及本次会话已有的归因结果，并清除本次 Juice 结果。任务运行/排队期间或配置/授权弹窗打开时不能切换检测方式。
- Juice 检测沿用按代理地址记住的明确授权：授权该代理后，单个和批量 Juice 检测均直接走代理；选择「仅本次直连」仍仅直连，不会自动回退。下面的直连优先/按模型回退行为适用于普通自动测试。

### 测试通道与代理授权

- **终端 curl（暂时隐藏）**：终端命令生成与粘贴归因的实现仍保留，但当前前端不显示入口，也不会在直连失败或拒绝代理时弹出终端操作。日后可重新启用。终端请求不会由浏览器自动执行。
- **可选 Cloudflare Worker**：仓库 `worker/` 提供 *自行部署的* 受限代理。配置代理 URL 后，点击单个或批量测试按钮会在任何模型请求发出前询问授权，告知密钥、模型 ID、挑战文本将经过 Worker；**用户明确同意后才会转发**。同意后单模型测试直接使用代理，普通自动测试的批量仍优先直连，并在此浏览器记住对该代理地址的授权，后续测试（含刷新、新服务商与批量）不再询问；可在测试结束后点击「撤销代理授权」。代理地址变化需重新同意。选择「仅本次直连」则当前单个/批量仅直连，CORS 失败不再自动弹窗；关闭弹窗则取消启动。代理不保存 API Key，但运营 Worker 的账户能接触经过它的密钥。

- **普通自动测试的批量直连优先**：「一键测全部」和多模型服务商批量测试，会先用实际挑战请求尝试直连，不额外生成探测题。只有网络/CORS 失败才会通过已授权的代理重试**同一道题**，后续题目继续走代理；保持全局并发设置、最多 3 题和 99% 提前停止。可读的 HTTP 鉴权错误、限流、服务端错误、回答数字不足、超时或取消都不会被标记为直连不通，也不会因此自动转发给代理。失败请求可能已经消耗上游额度，代理重试可能额外计费。
- **按模型记住直连失败**：标记保存在当前浏览器的 `modeltrace.direct-failures.v1`，以「服务商 + 渠道 + 模型」的稳定 ID 隔离，不额外存储 API Key 或请求内容。旧版标记只迁移到对应的默认渠道，不会扩散给新渠道；未标记的目标先尝试直连，已标记的目标在代理已授权时跳过直连。模型小卡片显示「直连不可用」，详情提供「重置直连标记」。修改连接、密钥、模型或协议/采样参数会重置受影响的标记，改名、修改倍率和排序不会；删除模型/渠道/服务商会清理对应标记。标记不等于代理授权，选择「仅本次直连」仍只直连，并可在连接恢复后清除旧标记。浏览器存储不可用时，标记仅在本次会话有效，页面会提示。

#### 部署可选 Worker

```bash
cp worker/wrangler.toml.example worker/wrangler.toml
# 编辑 SITE_ORIGIN（前端部署域名，不含路径）。上游服务商无需预先配置。
# 需 Cloudflare 账户；RATE_LIMITER 必须绑定，未绑定会拒绝全部请求。
npx wrangler deploy --config worker/wrangler.toml
# 获得 Worker URL 后，构建静态站点时指定（URL 必须以 /v1 结尾）：
cd web
NUXT_PUBLIC_PROXY_URL=https://<你的-worker>.workers.dev/v1 npm run generate
```

Worker 不要求配置上游域名白名单，可访问任意公网 HTTPS OpenAI-compatible 或 Anthropic Endpoint（API 根路径必须以 `/v1` 结尾）。它只代理 `/v1/chat/completions`、`/v1/responses`、`/v1/messages` 的单条非流式 ModelTrace 数值挑战或精确匹配的固定单题诊断，以及只读的 `GET /v1/models` 模型列表（仅放行 Anthropic 分页参数）。Anthropic 请求按客户端所发转发 `x-api-key` 和/或 Bearer（两者同时出现时必须一致），OpenAI 兼容请求只转发 Bearer，限制请求/响应体积、输出长度和每 IP 请求频率，并拒绝 IP 字面量、常见本地域名、重定向、未知路径与附加工具参数。移除上游白名单会扩大滥用与 SSRF 风险；域名仍可能通过 DNS 指向特殊地址，因此上线前应配置 Cloudflare WAF、每日预算/告警和更严格的账户级限流。未配置 `NUXT_PUBLIC_PROXY_URL` 时，直连失败会显示错误详情，不会展示代理或终端入口。

**本地开发来源**：Worker 除了精确匹配 `SITE_ORIGIN` 配置的生产站点，还额外允许 `http://localhost` / `https://localhost` 的任意有效端口（包括前端默认的 `4200`），无需为切换本地端口重新配置 Worker。`127.0.0.1`、`[::1]`、`*.localhost`、相似域名及带路径的 Origin 不在此例外中。CORS 响应回显已验证的完整 Origin，仍保留强制限流及上游本地地址限制；`SITE_ORIGIN` 和 `RATE_LIMITER` 仍必须配置。修改 Worker 代码后需重新部署才能在线上生效。

### GitHub Actions → Cloudflare Worker / Pages

已提供 `.github/workflows/cloudflare.yml`：PR / 普通分支只做测试、Worker dry-run 和静态构建；开启自动部署后，生产分支 push 会部署 Worker 和 Cloudflare Pages。也可以手动选择 `all`、`worker`、`pages`。首次发布自动创建不存在的 Pages Direct Upload 项目，并校验生产分支；Worker 的 `SITE_ORIGIN` 随部署同步，强制限流绑定保留。

在 GitHub 仓库中添加 Secrets `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`，以及 Variables `CLOUDFLARE_PAGES_PROJECT_NAME`、`SITE_ORIGIN`、`NUXT_PUBLIC_PROXY_URL`、`CLOUDFLARE_DEPLOY_ENABLED=true`。生产分支默认使用仓库默认分支，可用 `DEPLOY_BRANCH` 覆盖；Worker 名称默认 `modeltrace-relay`。然后运行 **Actions → Deploy Cloudflare Worker and Pages**。

静态构建已抽为可复用 workflow，后续迁移 EdgeOne Pages 不需要改造前端。**完整 Token 权限、配置示例、自定义域名、单目标发布及 EdgeOne 扩展方式见 [部署说明](deploy/README.md)。**

### Nginx 纯静态部署包

```bash
cd web
npm ci
npm run package:static
```

生成 `dist/modeltrace-static.tar.gz` 及 SHA-256 校验文件（位于仓库根目录）。包内包含 `site/`、Nginx 配置和部署说明，无需 Node.js 服务。默认使用当前已部署的 Worker URL，支持通过 `NUXT_PUBLIC_PROXY_URL` 在打包时覆盖；站点根路径固定为 `/`。部署新域名时必须同步修改 Worker 的 `SITE_ORIGIN`。详见 [Nginx 部署说明](deploy/nginx/README.md)。

### 自动测试回归检查

安装依赖后，需要本机 Chrome/Chromium。测试使用本地 mock API，不访问真实付费端点；mock 仅用于测试，不属于产品后端。

```bash
cd web
npm run typecheck     # Nuxt 4 严格类型检查
npm run test:core     # 指纹算法、挑战生成、单题规则与 Worker 白名单（无需浏览器）
npm run test:providers # 配置迁移、去重、结果失效范围及全局任务队列（无需浏览器）
npm run build
CHROME_PATH=/usr/bin/google-chrome npm run test:auto # 含多模型浏览器回归
npm run test:terminal # 终端命令 + Worker 边界测试，使用本地 mock，不需真实密钥
# 可选：检查代理同意/拒绝流程（测试脚本使用本地 3244、3245 端口）：
NUXT_PUBLIC_PROXY_URL=http://127.0.0.1:3244/v1 npm run build
npm run test:proxy
npm run test:degradation # 自动页 Juice 替换、各级批量、模式恢复/持久化与代理授权，全部使用 mock
# 检查解压后的 Nginx 包（普通静态文件服务 + mock 代理）：
npm run package:static
npm run test:static
```

覆盖最多 3 题、99% 阈值提前结束（含未四舍五入边界）、结果置顶/分割线、单个与多模型批量测试前代理授权、记住/撤销授权、代理地址隔离、批量直连优先与同题代理回退、存量配置的首次探测、逐模型失败标记/刷新恢复/手动重置和错误分类，以及必填/URL 校验、v1/v2 → v3 迁移、渠道编辑/草稿切换/倍率校验、批量模型输入和渠道内去重、按模型/渠道/服务商测试、同名模型的密钥与结果隔离、选择性清除结果、全局单个/批量并发限制、快照与重复点击去重、鉴权失败/数字不足、刷新恢复、Tab 切换保留状态与移动端横向溢出检查。

## GitHub Pages

`static/index.html` 仍保留为旧版手动测试页面。`.github/workflows/pages.yml` 保留 GitHub Pages 发布，并复用 `build-web.yml` 构建 Nuxt 前端。工作流在 `main` 分支相关文件推送或手动触发时生效；设置 Repository Variable `GH_PAGES_ENABLED=false` 可关闭它，不影响 Cloudflare 部署。

默认站点路径为 `/<仓库名>/`（`*.github.io` 仓库为 `/`），可通过 `GH_PAGES_BASE_URL` 覆盖；自定义根域名请填 `/`。指纹库加载路径会跟随 baseURL。代理通过 **`GH_PAGES_PROXY_URL`** 配置，留空则仅直连，不再内置个人 Worker 地址。这个变量与 Cloudflare 的 `NUXT_PUBLIC_PROXY_URL` 分开，避免不同站点误用仅授权单一来源的 Worker。

本仓库的 GitHub Pages 地址为 `https://hanmo123.github.io/ModelTrace/`；需在 GitHub 仓库 Settings → Pages 中将部署来源设为 **GitHub Actions**。

**部署前需同步 Worker 来源**：GitHub Pages 的 Origin 是 `https://hanmo123.github.io`，不包含 `/ModelTrace/`。可设置 `SITE_ORIGIN` 并手动运行 Cloudflare workflow 的 `worker` 目标，或在本地修改 `worker/wrangler.toml` 后手动发布。仅发布静态页面不会自动修改 Worker 来源，配置不匹配会返回 403。Worker 的生产来源仍只支持一个精确 Origin（另外允许 HTTP(S) localhost 任意有效端口）；若同时保留 Cloudflare Pages 和 GitHub Pages 的代理功能，需要分别部署 Worker。

## 使用

- **手动测试**：复制三条挑战，分别发送给同一个待测模型，再粘贴每次完整输出。
- **API 自动测试**：填写 Base URL、API Key 和模型名。程序会自动尝试 OpenAI Chat Completions 与 Anthropic Messages 格式，以三份有效回答为目标完成归因。
- **指纹库管理**：可以新建指纹库，或通过 API 为现有指纹库添加模型指纹。

API Key 只用于当前页面发起请求，不写入磁盘。
自动采集会在对应的 `*_reference.jsonl` 中保存实际 user prompt、base prompt、system prompt 和 user prefix；拟合后的 `*_bank.json` 与 `unified_bank.json` 只保存统计指纹和校准参数。

## 指纹方法

### Codex 任务内监测插件

[ModelTrace Guard](codex-plugin/modeltrace-guard/README.md) 按工具调用次数，在后台从原 Codex 任务的冻结快照分别 fork 进行普通检测和异常复测，测后清理临时分支。正常结果静默保存，主任务无需等待检测。用户可调整工具间隔、复测次数（默认 3）、有效期和十种语言，不设每轮或任务累计探针上限。网页仪表盘提供完整历史分页和实时提醒；首次不一致要求智能体告知并暂停工作，额外复测全部不一致时停止原任务并拦截后续受支持的工作工具。探针由 Codex 自身生成并消耗对应推理额度，评分使用插件附带的 ModelTrace 指纹库，页面刷新不消耗模型额度。

安装后在 Codex CLI 的 `/hooks` 中审阅并信任插件 hooks，再在目标任务中开启监测。安装、配置和结果解释详见[插件使用说明](codex-plugin/modeltrace-guard/README.md)。

### 核心算法

所有模型使用同一个全局特征空间、同一套特征与权重：

```text
0.75 × 去除环境方向后的 Hellinger 模型中心相似度
+ 0.25 × 有序块数字序列特征
```

建库时使用共享环境的平均偏移估计主要干扰方向。归因时先从数字分布和有序特征中投影掉这些方向，再同时与全部模型中心比较。三份回答分别评分后取平均，并使用与查询数量对应的校准温度转换为概率。

具体模型概率由一次全局 softmax 得到，家族概率是该家族下各模型概率之和：

```text
P(具体模型) = softmax(β × 全局模型得分)
P(模型家族) = Σ P(该家族中的具体模型)
```

结果是当前候选库内、均匀先验下的闭集概率。未收录模型仍会被归到最相似的现有候选。

## 项目结构

```text
app.py              Web 接口
fingerprint.py      指纹提取与归因
bank_builder.py     指纹库构建与概率校准
challenge_suite.py  自动建库挑战
enrollment.py       API 调用与指纹采集
rebuild_unified_bank.py  重建统一全局库
data/               参考数据与指纹库
static/             页面资源
templates/          页面模板
web/                Nuxt 4 纯前端新版界面（SPA + Tailwind + shadcn-vue）
  app/              应用入口、页面、布局、组件、composables、lib、插件与样式
  public/           原样发布的静态资源（网页指纹库由构建生成）
  tests/            本地 mock 与浏览器回归测试
```

## 录入新模型指纹的 Skill

项目内提供 [enroll-model-fingerprint](.agents/skills/enroll-model-fingerprint/SKILL.md)，包含采集、断点续采、质量校验、家族注册、交叉验证和各端指纹库同步流程，附带采集与重建脚本。

支持 Agent Skills 的工具可从 `.agents/skills/` 发现它。在 Pi 中执行 `/reload` 后，可用 `/skill:enroll-model-fingerprint` 调用，或直接要求录入新模型并提供接口、模型 ID 和凭据。密钥通过环境变量或标准输入传给采集脚本，不写入 skill 或仓库。

## 指纹库说明

### 网页指纹库量化实验

网页默认构建发布 Float32 二进制库。`data/unified_bank.json` 和 `data/*_reference.jsonl` 保留原始精度指纹及参考回答；无损与量化产物均从统一源 JSON 独立生成，不对 Float32 产物二次量化。在仓库根目录可选择构建格式：

```bash
MODELTRACE_BANK_ENCODING=float64 npm --prefix web run generate  # 无损构建
MODELTRACE_BANK_ENCODING=int16 npm --prefix web run generate   # 实验性量化
# 使用已安装 requirements.txt 的 Python 运行离线对比：
MODELTRACE_PYTHON=.venv/bin/python node web/scripts/benchmark-bank-quantization.mjs
```

`MODELTRACE_BANK_ENCODING` 支持 `float32`（默认）、`float64`、`int16`、`int8-env`、`int8`、`int4`。整数量化版保留 Float32 均值与标准差，其余向量按每条向量的独立缩放因子编码；`int8-env` 只把逐环境中心向量降为 Int8，其他中心与投影基保留 Int16。频次不量化，Float32 与量化版在全部能装下时用 `Uint8`，否则用 `Uint16`。这些选项仅改变 Nuxt 构建产物，评分器仍用 JavaScript `Number` 运算，不发模型请求。

以收录 35 个模型时的指纹库为基准（体积含清单，不计 HTTP 压缩）：

| 格式 | 字节数 | 留出首选改变 | 留出前三顺序改变 | 99% 判定翻转（留出 / 回放） |
| --- | ---: | ---: | ---: | ---: |
| Float64 | 412,632 | — | — | — |
| Float32 | 208,999 | 0 | 0 | 0 / 0 |
| Int16 | 117,067 | 0 | 0 | 0 / 0 |
| Int16 + 环境 Int8 | 85,989 | 0 | 4 | 0 / 1 |
| Int8 | 70,112 | 3 | 39 | 1 / 3 |
| Int4 | 46,654 | 47 | 558 | 57 / 65 |

留出和库内回放各有 2,940 个组合（单题 1,260、双题 1,260、三题 420）。99% 翻转统计包含三题后的最终判定，不全是提前停止。留出按题目 ID 分组重拟合向量、固定校准系数比较编码差异，不是新采样的独立测试；组合有重叠，零翻转也不保证将来不会翻转。目前 **Int16** 是较稳妥的实验选项，比无损二进制小约 72%。

### 已收录型号

项目中现有指纹库共包含七个模型家族、39 个模型：

```
gpt-5.4
gpt-5.5
gpt-5.6-luna
gpt-5.6-terra
gpt-5.6-sol
gpt-6-astra
gpt-6-sol
gpt-6-luna
gpt-6.1-sol
gpt-6.2-sol
gpt-6.2-astra
gpt-6.1-terra
claude-fable-5
claude-fable-5-1
claude-fable-5-2
claude-haiku-4-5-20251001
claude-haiku-5-5
claude-sonnet-4-6
claude-sonnet-5
claude-sonnet-5-5
claude-opus-4-6
claude-opus-4-7
claude-opus-4-8
claude-opus-5
claude-opus-5-5
deepseek-v4.1-flash
deepseek-v4.1-flash-1017
deepseek-v4-pro-0813
kimi-k3
kimi-k3.1-pro
gemini-3.8-flash-high
gemini-4-argon
gemini-4-carbon
gemini-4-hydrogen
gemini-4-neon
glm-5.3
glm-5.3-flash
qwen4-max
qwen3.8-max-0902
```

早期 GPT 采集自官方订阅 Codex，早期 Claude 采集自 [OAIPro](https://api.oaipro.com/)；下列型号另经兼容 OpenAI 的 API 采集。

`gemini-3.8-flash-high` 通过兼容 OpenAI 的 API 采集，`gemini-4-hydrogen` 通过 Gemini 原生 `generateContent` API 采集；均使用服务商默认采样参数，各收集 12 种环境下的 36 条有效回答，公开数据已移除私有接入地址和渠道标识。

`gemini-4-neon` 通过 Google 官方 Antigravity CLI 1.5.12（`agy`）采集，实际选择 ID 为 `gemini-4-neon-high`，沿用 CLI 默认的 High 思考档位及默认采样参数。共保存 12 种环境的 36 条有效回答，每题使用独立会话；只接收单轮、无工具调用的完整最终正文。题库中的 system 前缀原样放入工作区 `GEMINI.md` 规则，记录为 `system_prompt_transport: agy-workspace-rule`，**不是原生 API system 消息**。CLI 自带系统提示词会影响指纹；这些样本代表 agy High 场景，不能据此保证 AI Studio 或其他档位的归因效果。原始回答与原精度指纹均保留，公开数据不包含 OAuth 凭据或代理账号。

`gemini-4-argon` 和 `gemini-4-carbon` 通过 Gemini 原生 `generateContent` 兼容接口采集；仅读取协议明确标记为非 `thought` 的最终正文 part，正文保持原样。两者均使用默认采样参数，各收集 12 种环境下的 36 条有效回答，公开数据已移除私有接入地址和渠道标识。

`claude-fable-5` 和 `claude-fable-5-1` 各通过两个兼容 OpenAI 的 API 渠道分阶段采集（19 + 17 条），`claude-fable-5-2` 通过单一兼容渠道采集；均使用服务商默认采样参数，各覆盖 12 种环境下的 36 条有效回答，公开数据已移除私有接入地址和渠道标识。

`gpt-6.2-sol` 采集时请求 ID 为 `gpt-6.1-sol`，响应回显也为该 ID，候选标签按采集时确认的灰度路由关系记为 `gpt-6.2-sol`。公开数据保留原始请求和响应模型 ID。

`gpt-6.2-astra` 按同名 API 请求 ID 通过兼容 OpenAI Responses API 采集，使用服务商默认采样参数，覆盖 12 种环境的 36 条有效回答。候选标签表示被采集的请求路由，接口回显和指纹匹配均不能独立证实后端实际版本；公开数据已移除私有接入地址和渠道标识。

`gpt-6.1-sol` 和 `gpt-6.1-terra` 通过兼容 OpenAI 的 API 采集，使用服务商默认采样参数，各收集 12 种环境下的 36 条有效回答，公开数据已移除私有接入地址和渠道标识。

DeepSeek 和 Kimi 通过兼容 OpenAI 的 API 采集，均使用服务商默认采样参数，各收集 12 种环境下的 36 条有效回答。调用模型 ID 分别为 `deepseek-v4.1-flash::only=DeepSeek,nofallback` 和 `kimi-k3::only=Moonshot AI,nofallback`。公开数据已移除私有接入地址和渠道标识。

`deepseek-v4.1-flash-1017` 采集自 DeepSeek 官方兼容 OpenAI 的 API，服务商公布的模型名为 `deepseek-flash`（模型卡片写作 DeepSeek-V4.1-Flash），代号 `deepseek-v4.1-flash-1017`。同样使用默认采样参数，覆盖 12 种环境下的 36 条有效回答，公开数据已移除接入地址。

`glm-5.3`、`glm-5.3-flash`、`kimi-k3.1-pro` 和 `deepseek-v4-pro-0813` 均通过兼容 OpenAI 的 API 采集，调用 ID 分别为 `GLM-5.3::only=智谱,nofallback`、`GLM-5.3-Flash::only=智谱,nofallback`、`Kimi-K3.1-Pro::only=Moonshot AI,nofallback` 和 `DeepSeek-V4-Pro-0813::only=DeepSeek,nofallback`。均使用默认采样参数，各覆盖 12 种环境下的 36 条有效回答，公开数据已移除私有接入地址和渠道标识。

`qwen4-max` 和 `qwen3.8-max-0902` 通过阿里云百炼兼容 OpenAI 的 Chat Completions 接口采集，调用 ID 与标签相同，响应回显一致。均使用服务商默认采样参数，各覆盖 12 种环境下的 36 条有效回答，公开数据已移除私有接入地址。

## 声明

测试结果仅供参考，并非判断模型的决定性证据

注意该项目为归因工具，只对指纹库内的模型尽可能去判断属于哪种模型，若待测模型不在指纹库中，得到任何结果都是有可能的

目前已知因系统提示词严重影响模型偏好，在Claude Code中得到的测试结果存在较大偏差，建议不要在Claude Code中测试

## 致谢

感谢 [hanlinwenyuan/hlwy-ai-checker](https://github.com/hanlinwenyuan/hlwy-ai-checker)。该项目较早将语言模型的随机数字生成偏差用于第三方 API 渠道一致性检查，为 ModelTrace 提供了重要参考。



[LINUX DO](https://linux.do/)
