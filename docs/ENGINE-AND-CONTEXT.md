# Codex 引擎、项目技能与长上下文

## 独立维护

mcodex 有三个分别维护的组件：Node 包装器、官方 Codex 引擎、Rust 隧道客户端。SG 服务端独立升级，HK 仅转发 WSS。系统全局 `codex` 更新不会改变 npm 包内固定的 Codex 依赖。

默认使用包内已验证的 Codex；设置 `MCODEX_CODEX_BIN` 才会使用外部引擎。变量接受官方可执行文件或 JS launcher 的路径，不接受 mcodex 本身。`mcodex engine status` 显示实际版本、来源、路径和兼容状态。`mcodex engine check` 只读取官方 npm 元数据，不自动更新、不改变用户选择，也不需要网关 Token。

```sh
npm install -g @openai/codex@0.180.0
MCODEX_CODEX_BIN="$(command -v codex)" mcodex engine status
MCODEX_CODEX_BIN="$(command -v codex)" mcodex
# 回到包内默认引擎：
unset MCODEX_CODEX_BIN
```

这让你可以先独立试用新 Codex，再决定是否切换。未验收的显式外部版本会提示未知兼容状态，不能视为已通过协议测试。每次 mcodex 默认引擎更新前，维护者需运行真实官方 CLI 的工具调用、SSE、本地压缩、resume 和取消测试；启动版本检查只是其中一部分。公开仓库的引擎工作流检查实际启动，私有网关仓库负责完整协议矩阵。没有自动安装或自动激活最新版本的机制。捆绑引擎启动时覆盖 `check_for_update_on_startup=false`，避免官方提示的 `npm install -g @openai/codex` 更新到无关的全局安装；显式外部引擎不覆盖该设置。

私有仓库的手动候选工作流接受明确的官方版本，在隔离 npm 安装后校验实际 `--version`，再运行工具调用、SSE、本地压缩、resume、取消和无重放测试。候选通过也不会自动改默认版本或兼容白名单，维护者仍需审核并提交。公开仓库的引擎矩阵检查版本识别、启动和本地工作目录回归，不能代替完整协议测试。

## 模型目录

运行包 0.3.5 和 0.3.6 对应 [Codex 0.180.0 官方目录](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/models-manager/models.json)，包含 GPT-6.3 Astra、GPT-6.2 Astra、GPT-6.2 Sol 和 GPT-6.1 Terra 等模型。GPT-6.3 Astra 的最低客户端版本是 0.177.0，两个 6.2 模型要求至少 0.166.0。

1. `mcodex doctor` 显示网关返回的账号目录。按 [Sign in with ChatGPT 模型发现说明](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)，可用范围随账号变化。能列出某个 ID 不能保证当次生成一定成功。
2. 对有匹配目录的引擎，`/model` 按网关顺序展示账号目录与官方可见模型的交集。每次启动只在私有隧道目录生成临时文件，结束后清理。模型提示、工具定义、推理等级与上下文窗口来自对应版本的官方目录。网关仅提供 ID 和顺序。隐藏模型不会提升为可见候选，指向不可用模型的升级建议会被移除。
3. `-m`、`--model` 或 `-c model=...` 可临时覆盖旧默认模型。若指定 ID 未命中本机缓存，启动会重新读取网关目录。显式选择不可用模型时会提示检查 `mcodex doctor`，不会替换为其他模型重试。
4. 0.3.5 起，只有 `login --model <id>` 将模型保存在 mcodex 的连接设置中。重新登录时省略 `--model` 可清除此默认值。
5. 0.3.6 搭配 Codex 0.180.0 时，普通本地新会话和 `exec` 依次采用本次指定的模型、网关仍提供的 Codex 偏好、连接默认值、网关首个有效 ID。如果连接默认值已下架且没有可用的更高优先级选择，启动会提示改用 `-m`。mcodex 只识别 `$CODEX_HOME/config.toml`（默认 `~/.codex/config.toml`）中由 `/model` 保存的简单顶层 `model` 字段，不写入此文件。推理强度由 Codex 读取和保存。

新会话使用 `--model` 传入模型，兼容旧的简单 `-c model=...` 写法。恢复、分叉、显式 profile 和远程会话不会被追加默认模型。本地交互启动显式传入 `--no-daemon`，让临时隧道配置与当前进程一起退出。它不会修改官方 Codex 的后台服务设置。使用单独的项目配置或手动覆盖推理强度时，其他配置冲突仍可能触发 Codex 的提示。

若新 ID 只出现在 `doctor` 中，可用 `mcodex engine status` 确认引擎版本。网关返回但引擎尚未收录的 ID 仍可通过 `-m` 指定，此时 Codex 可能提示缺少元数据。不要套用其他型号的上下文窗口或工具能力。

## 工作目录与 shell 启动配置

mcodex 的 Codex 子进程从调用时的实际工作目录启动；`HOME` 和 `CODEX_HOME` 用于用户配置，不作为工作目录。`--cd` / `-C` 原样交给 Codex，resume 也保留官方的目录选择流程，不强行覆盖恢复会话的目录。交互启动显示的是启动目录，显式 `--cd` 或 resume 的选择可能使实际会话目录不同。

已在隔离 Linux 容器中用官方 Codex 0.163.0 复现：从 `/home/pushaowei` 启动、`HOME=/root`，登录配置执行 `cd /root`，同时禁用 shell snapshot。模型收到的 `<cwd>` 正确，但工具的 `bash -lc` 在初始化后进入 `/root`，相对路径读取失败。仅把 `allow_login_shell` 改为 `false` 后，`bash -c` 保持工作目录并正确读取文件。正常生成的默认 snapshot 能保护该测试的目录；仅有 `HOME=/root` 或过时的 `PWD` 并不会必然导致故障。未检查具体机器的 profile 时，不能将该复现视为其唯一原因。

mcodex 因此默认通过进程参数设置 `allow_login_shell=false`，避免模型工具在无快照路径重新执行登录配置。它不修改用户的配置文件、主目录、沙箱或审批策略。当前终端导出的环境仍会继承；只定义在登录配置中的变量/函数可能不再可用。需要原行为时，显式运行 `mcodex -c allow_login_shell=true`，并确保登录配置不无条件切目录。

运行包 0.3.1 补充了另一条可复现路径：非登录 Bash 仍读取 `BASH_ENV`，Zsh 仍读取 `.zshenv`。其中的 `cd "$HOME"` 可使 0.3.0 的工具进入主目录，即使会话 `<cwd>` 正确且 `allow_login_shell=false`。现在每个 Codex 进程使用临时私有启动文件，先记住本次 shell 的实际入口目录，执行原来的非登录初始化，再恢复该目录。环境变量、函数和选项仍可初始化，`--cd` 和模型显式选择的有效 workdir 也分别保持；没有用一个固定会话目录覆盖所有工具。

这些启动文件由当前用户拥有，目录 `0700`、文件 `0600`，在 Codex 正常退出、错误或取消后清理。原有初始化文件不改写；HOME/CODEX_HOME 仍保持。显式登录 shell 保留原启动行为，命令体内的 `cd` 也仍有效；这不是目录访问锁。BASH_ENV/ENV 使用文件路径（支持相对路径、`~` 和普通环境变量引用），不会对路径执行命令替换或 eval。

同时修复了配置作用域问题：官方 0.163.0 在 `exec` 后收到 `-c` 时，会替换根级的整组 `-c`，连包装器的网关和 shell 配置也会丢失。mcodex 现在将用户的 `-c`/`--config`（含连写形式）与包装器默认值放在同一作用域，用户配置按原顺序后置，最后一个值优先。`--` 后的字面参数保持不变。这使 `mcodex exec -c features.shell_snapshot=false ...` 也能保持网关路由和工作目录修复。

已有版本可临时运行：

```sh
cd /home/pushaowei
mcodex --cd /home/pushaowei -c allow_login_shell=false
```

新代码的 `mcodex doctor --local` 无需连接网关，即显示启动目录、`HOME`、`CODEX_HOME` 和包装器 shell 默认值。仍有目录问题时，比较会话 `<cwd>`、工具的 `pwd`、`--cd`/resume 选择和实际引擎版本；不要用改 `HOME` 的方式纠正工作区，这可能导致登录、技能和历史记录加载位置变化。

维护者可运行 `node scripts/verify-workspace.mjs`：本机 Responses fixture 给真实引擎发送固定的 `pwd` 和文件读取工具调用，不调用模型。通过 `MCODEX_WORKSPACE_TEST_CODEX_BIN` 指定待测官方引擎。该测试在临时目录与独立配置下运行，覆盖登录 shell 失败对照、无快照路径、默认快照、三种显式目录参数，以及非登录 Bash/Zsh 初始化和模型选择 workdir。`MCODEX_WORKSPACE_REQUIRE_ZSH=1` 要求 Zsh 用例不得跳过，发行 CI 会先确保安装 Zsh；本地可用 `MCODEX_WORKSPACE_TEST_FILTER` 按用例名称筛选。它仅为固定测试命令关闭 OS 沙箱，不作为沙箱兼容性验证，也不改变 mcodex 的生产审批设置。

官方行为依据：[shell 参数构造](https://github.com/openai/codex/blob/rust-v0.163.0/codex-rs/core/src/shell.rs)、[shell snapshot](https://github.com/openai/codex/blob/rust-v0.163.0/codex-rs/core/src/shell_snapshot.rs)。

## 本地并行 agent 与订阅请求格式

运行包 0.3.2 修复 `subscription_sharing_unsupported_capability` / `param=input` 的一条可复现路径：官方 Codex 0.162.1 / 0.163.0 的部分模型目录选择 v2 协作模式，子 agent 首个请求包含 `agent_message`，订阅共享接口不接受此类型。仅设置 `features.multi_agent_v2=false` 不足以覆盖模型目录中的版本选择。

Codex 0.162.1 / 0.163.0 使用原有兼容目录，0.180.0 使用独立的新版兼容目录。每个随包目录只将声明的 `multi_agent_version` 从 `v2` 改为 `v1`。启动时再按账号筛选显示项，并关闭显式 v2 特性。单元测试还原并比较原目录的 SHA-256。源文件、版本、摘要与变更模型列表见 `src/agent-compatibility.json`，目录遵循上游 Apache-2.0 许可证。

本地并行 agent 继续通过普通 function/custom 工具调用运行，子任务结果保留；不改写、丢弃或解密请求历史。对未知外部引擎不套用旧版目录。显式 CLI 的 `model_catalog_json` 或 v2 开关仍优先，使用者需自行保证兼容。用户配置文件不改写。

升级后新建会话：

```sh
mcodex update
mcodex runtime status
mcodex
```

已经使用 v2 并写入 `agent_message` 的旧会话不自动迁移；`continue` 或 resume 可继续携带不受支持的历史，需在新会话中交接进度。已有记录与加密内容保持原样，不能把更改新会话默认值视为修复了旧历史。

维护者运行 `node scripts/verify-agents.mjs`：隔离 HOME/CODEX_HOME、真实官方引擎、固定 loopback 响应，并预设用户配置启用 v2。修复前两个子请求包含 `agent_message` 并失败；修复后两个真实子请求必须重叠，且主 agent 必须收到两份完成结果。发行验收从解压运行包加载实际业务代码和引擎再运行此测试，不调用生产模型。

依据：[官方预览限制](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)、[错误恢复](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery)。官方允许通过受支持的 function/custom 工具调用协调本地 agent；该能力与 Responses 的托管 `multi_agent` 功能不同。

## OpenSpec

OpenSpec 的全局 CLI 安装与项目集成是两件事。项目没有 `openspec/` 和 `.agents/skills/openspec-*` 时，仅升级 CLI 不会生成项目技能。

在你实际使用的项目根目录运行：

```sh
openspec --version
openspec init --tools codex
openspec list --json
```

已有 OpenSpec 集成时运行 `openspec update` 更新项目文件。新版 Codex 集成使用 `.agents/skills/`；CLI/IDE 里调用 `$openspec-propose "需求"`、`$openspec-apply-change` 等技能，桌面可从 Skills 选择。旧全局 `/openspec-proposal` 等命令可能引用已不存在的 `openspec/AGENTS.md` 或 `project.md`，应迁移到当前技能入口。

mcodex 保留调用时的工作目录、`HOME` 和 `CODEX_HOME`，不创建隔离的用户技能目录。如果某个项目仍看不到技能，先确认当前目录和生成文件，再重启该项目的 Codex 会话。不要在错误的上层目录批量初始化无关项目。

依据：[OpenSpec 支持工具](https://github.com/Fission-AI/OpenSpec/blob/main/docs/supported-tools.md)、[迁移说明](https://github.com/Fission-AI/OpenSpec/blob/main/docs/migration-guide.md)。

## 长上下文错误分类

请求体字节数和模型上下文 token 数不能互换。大型工具输出、图片或长历史可能首先撞到传输上限；这发生在模型推理之前。

| 错误 | 排查方向 |
| --- | --- |
| 413 / `request_body_too_large` | 本机、协商协议或服务端的请求体字节上限 |
| 429 / 内存 admission budget 错误 | 同时传输的大请求占满内存预算，减少并发或稍后重试 |
| 上游 400 / `context_length_exceeded` | 模型实际 token 窗口、压缩行为、单项工具输出过大 |
| 503 / `Server connection interrupted` | WSS 连接中断；已提交请求不会自动重放 |
| 504 / 上游响应头或流超时 | 对照服务端和客户端对应阶段的超时预算 |

运行包 0.3.6 包含原生客户端 0.4.4。请执行 `mcodex doctor` 检查实际连接。

- 显示 `streaming uploads enabled; no fixed request-body cap` 时，v2 隧道不限制请求体总字节数。大于 `single-frame threshold` 或长度未知的 Responses 请求按块传输。网关将分块写入匿名临时文件，完整校验后转发一次。磁盘余量、并发、超时和上游限制仍然有效。
- 显示 `request-body cap` 时，该值就是当前连接的总量上限。旧 v1 为 1 MiB。未协商分块的 v2 取两端配置的较小值，最多 32 MiB。网关管理员可升级到 0.4.4 并在配置顶层启用 `streaming_uploads = true`，重启服务后重新连接。

长对话和多张图片可能让整个 JSON 请求体超过限制。原生 0.4.3 在上传未完成时拒绝请求，有时会让 Codex 只显示 `stream disconnected before completion: error sending request`。该错误也可能来自其他连接故障。原生 0.4.4 会限时逐块丢弃已拒绝的本地上传，使 Codex 能显示 413、请求大小和本次上限。可在接近上限前运行 `/compact`，已经超限时可新开会话并减少图片数量。

放宽字节上限不会扩大模型本身的上下文窗口。mcodex 不强设 `model_context_window` 或压缩阈值，不截断消息，也不在连接中断后重放可能已执行的工具请求。自定义 loopback provider 在已验收的 Codex 版本中使用本地压缩；它与公共 API 的 remote compact 接口不同，不能只添加一个路径就宣称兼容。

在 0.163.0 的真实 app-server 验收中，单条超过 1,048,576 字符的文本输入触发了官方 `input_too_large`，请求尚未进入网关。这是该输入接口的字符限制，不能与隧道字节上限、整个会话的 token 窗口混为一谈。

出现问题时保留脱敏后的完整状态码、错误码、实际引擎版本、原生版本和发生阶段即可；不要提交连接 Token、OAuth 文件、完整请求历史或私有仓库内容。`mcodex doctor --local` 无需连接 Token，`mcodex doctor` 可继续检查网关和只读诊断。

依据：[官方配置项](https://learn.chatgpt.com/docs/config-file/config-reference)、[官方变更记录](https://learn.chatgpt.com/docs/changelog)。

## 0.4.2 的上传与预算修复

已复现旧客户端在大请求慢写入时误断线：Ping 还排在请求数据之后，就开始计算等待 Pong 的期限，健康连接最终变成 503。0.4.2 将排队、发送和成功写出分开计时，只有实际写出的 Ping 才等待 Pong；写入本身有独立的有限预算，真实丢失 Pong 仍会触发重连。心跳 RTT 排除 Ping 在本机发送队列等待大请求的时间，仍包含网络、中继与远端处理。

客户端取消 HTTP 请求时，排队或正在写出的原始请求数据仍计入共享内存预算，直到写出或丢弃后才释放。预算不是整个进程 RSS 的保证，JSON 编解码、TLS、系统 socket 及其他元数据还有额外开销。

原生客户端配置 `write_timeout_seconds=30`，SG 默认的心跳失联预算为 45 秒。不要仅增大客户端写入预算就预期无限慢的上传可以继续；两端失联预算和实际带宽也必须协调。此修复不重放已经提交的生成，也不更改模型 token 窗口或增加订阅额度。

## 安装来源与错误定位

npm 工作目录修复版为 mcodex 0.2.3，沿用原生 npm 包 0.1.3、原生二进制和 SG 服务端 0.4.2、默认官方 Codex 0.163.0。可运行 `npm install -g @m9rco/mcodex@0.2.3` 升级，再用 `doctor --local` 核对实际安装。GitHub 一键安装归档仍为 0.2.1，不包含此次工作目录修复；该旧归档和三个原生包此前均已通过公开下载校验。旧主包 0.1.5 使用原生 0.3.5，仍受 1 MiB 上限约束；GitHub Release 与 npm 发行分别验收。

`doctor` 和启动失败只显示白名单内的错误阶段、错误码、状态及可用的重试时间，不输出远端原始响应、请求历史或 Token。握手 429 通常需要先检查同一网关的隧道数量和帧预留预算；默认 128 MiB 原始请求预算分出 64 MiB 给连接帧池，16 MiB v2 隧道可预留 4 条，并非 64 个模型并发都能开独立连接。每个 mcodex 进程会建立自己的隧道，比较探测同时使用两条。不要把握手 429 当作 OpenAI 模型速率限制；上游 429 还需核对上游错误本身。

目前没有取得名为 “Loog limit” 的原始错误。已证实并修复的是分发旧版本、慢上传假心跳超时及取消时预算过早释放；不能据此断言所有含 limit 的错误都来自同一原因。
