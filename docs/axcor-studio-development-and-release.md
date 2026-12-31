# Axcor Studio 开发与发布指南

## 从源码启动

本地服务的安装方式见[使用者 README](../README.md#准备环境)。

按 README 准备对应的 Node.js、npm 和本地服务。在仓库根目录执行：

```bash
npm ci
npm run start
```

## 开发与验证

桌面端使用 Electron Forge、Vite 和 React。主进程入口是 [src/main.ts](../src/main.ts)，渲染层在 [src/renderer/](../src/renderer/)，通过 [src/preload.ts](../src/preload.ts) 暴露的 Electron IPC 接口调用主进程。共享接口在 [src/shared/](../src/shared/)。Controller API 由主进程访问。

本地和远程的会话导入都依赖 Workflow Controller 的 `GET /api/v1/sessions/{session_id}/transcript-source` 接口。Context Insight 需要能读取同一台主机上的会话转录文件。

远程工作区的文件助手安装在 SSH 用户的 `~/.local/share/axcor-studio/helpers/` 下。

### 导航与侧栏

以下是现有导航的实现入口。改版目标见[工作台交互](design/workbench.md)。

在 [导航 schema](../src/renderer/workbench/navigation.tsx) 中登记入口 ID、本地化标题、图标和目的地类型。侧栏入口在 `App.tsx` 的 `sidebarViews` 中提供内容和可选的标题栏操作。渲染器统一使用 `SidebarFrame` 处理标题、边距和滚动，新面板可复用 `SidebarSection`、`SidebarAction` 以及 `sidebar-*` 的列表和表单样式。

### 验证

每次测试前按[工程与验证约定](agents/engineering.md#工程入口与测试)安装并检查 Electron。在仓库根目录执行以下检查。

```bash
npm run format:check
npm run lint
npm run typecheck
npm test
npm run test:e2e
```

CI 在 Electron E2E 前运行 `bash scripts/prepare-runtime.sh --service-tests`。本地执行同一命令后，完整 E2E 会自动包含[真实 Controller 联调](../README.md#真实-controller-联调)和[真实 Insight 联调](../README.md#真实-insight-联调)。前者用真实 Graph 插件执行本地 Bash 工作流，用模拟 Claude CLI 验证 Agent Traceback 插件的会话回滚，并验证复用、冲突重试和退出回收。后者验证跨端口复用、崩溃恢复和退出回收。两组分别使用另一个服务的本地夹具，均无需模型凭据。

依赖中固定了 `@electron/rebuild` 版本，避免旧版本引入托管在 GitHub 上的 `@electron/node-gyp` 源码依赖。

单独运行受影响的单元测试可用 `node --test --import tsx tests/<name>.test.ts`。验证特定界面或跨进程流程可用 `npm run test:e2e -- tests/e2e/<name>.spec.ts`。

## 本地打包

| 命令              | 产物                                        |
| ----------------- | ------------------------------------------- |
| `npm run package` | 在 `out/` 下生成对应平台的应用目录。        |
| `npm run make`    | 先打包应用，再在 `out/make/` 下生成分发包。 |

[Forge 配置](../forge.config.ts)启用了 macOS ZIP、Windows Squirrel 和 ZIP，以及 Linux DEB、RPM 和 ZIP。平台配置表示可生成的目标格式，实际分发前需要在目标系统上验证启动。Windows 构建必须在 Windows runner 上执行，不能把 macOS 生成的包当作 Windows 验证结果。

Windows 使用 `services.zip` 解包内置服务，macOS 使用 `services.tar.gz`。若构建目录没有对应服务包，应用会跳过内置服务解包并按 PATH 查找 `workflow-controller` 和 `context-insight`，适合先验证界面和远程工作区。要发布可离线运行的 Windows 包，必须在 Windows runner 上先准备 Windows 版本的 Node.js、Python、Controller、Graph、Breather、Agent Traceback 和 Context Insight，再将它们打入 `.runtime/services.zip`。

Windows 打包钩子会调用 `scripts/bundle-runtime.ps1`。该脚本要求 `.runtime/services-root/` 已包含 `bin/`、Python 运行时和 Context Insight 文件，并生成 `services.zip` 及 `services.sha256`。服务目录中的 Windows launcher 应使用 `.exe` 或 `.cmd` 文件名。

macOS arm64 打包前先执行 `bash scripts/prepare-runtime.sh`。Forge 在同架构主机上运行 `scripts/bundle-runtime.sh`，把预构建的 Insight、当前 Node.js 和独立 Python 3.12 及服务依赖打入资源目录。请使用可独立运行的 Node.js 发行版和干净的构建环境。验证脚本会在临时目录解包并核对服务版本及 Graph、Breather、Agent Traceback 三个插件的版本和加载情况。

修改 Forge 或 Vite 打包配置后，依次运行 `npm run package` 和 `npm run verify:package`。

## 版本号

版本号采用 `X.Y.Z` 格式。根据本次发布的变更决定递增哪一段：

- **X（主版本）**：引入破坏性变更，已有用户需要修改命令、配置或数据才能继续使用。
- **Y（次版本）**：新增向后兼容的功能，或弃用仍可继续使用的旧接口。
- **Z（修订版本）**：修复缺陷，保持现有用法兼容。

## 发布流程

| 流水线                                              | 触发方式与产物                                                                                                                      |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| [CI](../.github/workflows/ci.yml)                   | PR 指向 `main`，或由 CD 调用。在 macOS 26 arm64 上检查版本元数据、Prettier 格式、lint、类型、单元测试和 Electron E2E。              |
| [Tag Release](../.github/workflows/tag-release.yml) | 更新 `main` 且改动 `package.json` 时，对比本次推送前后的版本。版本变化时在推送后的提交创建 `vX.Y.Z` 标签，并显式在该标签上触发 CD。 |
| [CD](../.github/workflows/cd.yml)                   | 由 Tag Release 调用或手动运行。先复用 CI，再在 macOS 26 上构建 arm64 ZIP，检查 ASAR 内容，并解压 ZIP 验证签名和启动。               |

发布时运行 `npm version <版本> --no-git-tag-version`，将 `package.json` 和 `package-lock.json` 一起提交并合入 `main`。CD 在打包前运行 `bash scripts/prepare-runtime.sh`，实际安装 Context Insight、Workflow Controller Kernel、Graph、Breather 和 Agent Traceback 插件并核对版本。脚本失败或版本不符会阻止打包和发布。

运行环境依赖统一声明在 `package.json` 的 `runtimeDependencies`。升级 Axcor 时，在这里更新发布标签和组件版本。准备脚本根据这份声明从 GitHub Release 下载 wheel，发布时复用同一脚本校验版本。

CI、运行环境校验、打包、签名和启动检查通过后，CD 自动发布 GitHub Release，附上 macOS arm64 ZIP、`SHA256SUMS.txt` 和自动生成的发布说明。

CD 通过 `workflow_dispatch` 触发。在 **Actions → CD → Run workflow** 可选择分支试打包，产物保存在该次运行的 Artifacts 中。如果需要在已有版本标签上重跑发布，执行 `gh workflow run cd.yml --ref v0.1.0 -f create_release=true`，将示例标签换成目标版本。

首次导入 `main` 时跳过自动打标。若要发布导入时已有的版本，先在对应提交创建并推送版本标签，再用上述命令运行 CD。

macOS 包使用 ad-hoc 签名。面向公众分发时，按需接入 macOS Developer ID 签名和公证。
