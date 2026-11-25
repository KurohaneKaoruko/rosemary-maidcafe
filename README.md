# 🌿 Rosemary MaidCafe

一款基于 React 19 + Vite + Tailwind CSS 4 + Tauri 2 的模拟经营女仆咖啡厅游戏。

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](./LICENSE)


## 🏗️ 仓库结构（pnpm workspaces）

```
.
├── apps/
│   ├── web/                    # React 19 + Vite 应用（静态站点部署）
│   │   ├── index.html          # Vite 入口 HTML
│   │   ├── src/
│   │   │   ├── main.tsx        # React 挂载入口
│   │   │   ├── App.tsx         # 根组件
│   │   │   ├── components/     # UI 组件（cafe/game/modals/panels/ui）
│   │   │   ├── data/           # 静态数据（女仆/事件/菜单/任务…）
│   │   │   ├── hooks/          # React hooks
│   │   │   ├── systems/        # 游戏系统逻辑
│   │   │   ├── types/          # TS 类型
│   │   │   ├── utils/          # 工具函数
│   │   │   └── __tests__/      # 集成测试
│   │   ├── public/             # 静态资源（favicon + 144 张女仆图片）
│   │   ├── vite.config.ts      # Vite 配置（dev/build/preview）
│   │   ├── vitest.config.ts    # 单元/集成测试
│   │   └── vercel.json         # Vercel 静态部署配置
│   │
│   └── desktop/                # Tauri 桌面壳
│       ├── src-tauri/          # Rust + Tauri 配置
│       │   ├── src/{main.rs, secure_save.rs, staffing_sim.rs}
│       │   ├── Cargo.toml / Cargo.lock
│       │   ├── tauri.conf.json # 关键路径已指向 apps/web/dist
│       │   ├── capabilities/   # 权限声明
│       │   └── icons/          # 应用图标
│       └── scripts/            # 构建辅助（maid manifest、release、icons）
│
├── package.json                # workspaces 根（pnpm scripts 聚合）
├── pnpm-workspace.yaml
└── progress.md                 # 项目历史
```

## ✨ 特性

- 🎀 **女仆养成** — 雇佣不同性格的女仆，通过服务升级、分配技能点或每日定向研修培养服务、关怀与应急专长
- ☕ **顾客服务** — 普通顾客 / VIP / 评论家等客群；服务满意度影响小费、声望与女仆经验
- 📊 **每日接待复盘** — 查看服务量、顾客流失、满意度、小费及各女仆表现
- 🎯 **成长目标** — 通过持续经营解锁奖励
- 📋 **菜单经营** — 30+ 饮品甜点、自定义定价
- 🏠 **设施升级** — 扩张店面、装饰、解锁新区域
- 🎲 **经营决策** — 营业中使用有成本与冷却的运营指令，调整客流、服务效率和顾客耐心
- ⚠️ **随机事件** — 处理营运意外并选择应对策略
- 🏆 **成就系统** — 20+ 成就、丰厚奖励
- 🎵 **音频系统** — WebAudio 内置 BGM / 音效
- 💾 **本地存档** — Web 使用 localStorage，桌面版使用安全存档文件；当前版本不提供导入导出
- 🀄 **界面语言** — 当前界面为简体中文
- 🖥️ **桌面端** — Tauri 2 打包，Rust 后端（含 secure_save 加密、staffing 模拟、staffing_sim 性能密集计算）

### 体验女仆专长培养

1. 在「女仆」中雇佣女仆，选中卡片即可打开详情中的「专长培养」；咖啡厅首页也提供直达入口。
2. 接待顾客会获得经验，升级奖励 1 个专长点，可自由投入服务、关怀或应急。服务提高日常速度，关怀提高满意度，应急在高峰或拥挤时收益更高。每条路线最高 10 级。
3. 每人每天可购买一次定向研修，立即提升所选专长 1 级并获得 40 经验。费用为 `120 + 当前专长等级 × 40` 金币，体力消耗 20、疲劳增加 8；需要空闲、体力至少 40、疲劳不高于 70。暂停时可准备研修。
4. 继续营业，观察首页的小费与接待经验；21:00 日结可查看接待量、流失、平均满意度和各女仆表现，调整第二天的培养路线。
5. 使用设置里的保存按钮，或等待自动保存。研修日期、专长点和本日复盘会被保存；旧存档缺少这些数据时自动补默认值。现有紧凑存档不保存场内顾客，重载会释放对应的女仆占用。

## 📋 环境要求

| 用途 | 要求 |
| --- | --- |
| 仅 Web 开发 | Node.js 20+、pnpm 9+ |
| 桌面打包 | 上面的 + Rust toolchain（cargo 1.57+）、平台构建工具（Windows: MSVC，macOS: Xcode CLT，Linux: webkit2gtk-4.1 等） |

## 🚀 开发

### 安装依赖

```bash
pnpm install
```

### 仅 Web（静态站点开发）

```bash
pnpm web:dev          # http://localhost:3527
pnpm web:lint
pnpm web:test
pnpm web:build        # 产物在 apps/web/dist/（纯静态，可部署到任意静态托管）
pnpm web:start        # 本地预览构建产物
```

### 仅桌面（Tauri 窗口）

```bash
pnpm desktop:dev      # 启动 Rust + Tauri 壳，自动拉起 web 子包 dev server
pnpm desktop:build    # 构建安装包（产物在 apps/desktop/src-tauri/target/release/bundle/）
```

桌面 `tauri build` 会自动跑 `pnpm --filter @rosemary/web build` 并设置 `TAURI_BUILD=true`，Vite 构建产物落在 `apps/web/dist/`，再被 Tauri 包装进桌面应用。

当前桌面构建前命令使用 POSIX 环境变量语法，Windows 默认构建会在 `TAURI_BUILD=true` 处失败。在仓库根目录的 PowerShell 7 中，可使用临时配置构建调试版：

```powershell
$env:TAURI_BUILD = 'true'
$rosemaryBuildConfig = Join-Path ([System.IO.Path]::GetTempPath()) 'rosemary-desktop-build.json'
@{ build = @{ beforeBuildCommand = 'pnpm --filter @rosemary/web build' } } | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath $rosemaryBuildConfig -Encoding utf8NoBOM
pnpm --filter @rosemary/desktop exec tauri build --debug --no-bundle --config $rosemaryBuildConfig
```

该命令已验证可生成 `apps/desktop/src-tauri/target/debug/rosemary-maidcafe.exe`；安装包生成和桌面窗口交互需另行验证。

### 跨子包组合命令

| 目标 | 命令 |
| --- | --- |
| 跑 web 测试 | `pnpm web:test` |
| 跑 web lint | `pnpm web:lint` |
| 桌面打包 | `pnpm desktop:build` |
| 桌面打包 dry-run | `pnpm desktop:build` 后跑 `pnpm release:dry-run` |
| 升级版本号（统一更新根 package.json / tauri.conf.json / Cargo.toml） | `pnpm release -- 0.2.0` 或 `pnpm release -- patch` |

## 🌐 部署到 Vercel（或其他静态托管）

1. 在 Vercel 控制台导入 `KurohaneKaoruko/Rosemary-Maidcafe` 仓库
2. Root Directory 设为 `apps/web`
3. Vercel 会读 `apps/web/vercel.json`，自动用 `pnpm install --frozen-lockfile` 安装、`pnpm --filter @rosemary/web build` 构建
4. 构建产物是 `apps/web/dist/` 纯静态站点，同样可以部署到 Netlify / GitHub Pages / Cloudflare Pages 等任何静态托管

## 🖥️ 桌面打包产物位置

构建后产物位置（依据平台不同而不同）：

- Windows: `apps/desktop/src-tauri/target/release/bundle/{msi,nsis}/`
- macOS:   `apps/desktop/src-tauri/target/release/bundle/{dmg,macos}/`
- Linux:   `apps/desktop/src-tauri/target/release/bundle/{deb,appimage,rpm}/`

## 🔄 从旧仓库迁移过来的变更

- 旧仓库 `Rosemary-Maidcafe-NextJS`（原 Next.js 技术栈）的 Web 应用 与 `Rosemary-Maidcafe-Tauri` 的桌面版已经合并
- **代码以 Tauri 版为基底**（commit `refactor/monorepo-web-desktop` 之前的历史），后续更新都进本仓库
- Tauri 仓库旧的 `src-next/` 已经全部迁到 `apps/web/src/`
- 包管理器从 npm 切换到 **pnpm + workspaces**
- 引入 vitest 配置（来自原 Web 仓库），i18n、guide 系统的源码（在原 Web 仓库中独有）一并迁入
- 2026-10: 技术栈从 Next.js 迁移到 **React 19 + Vite 7**（纯 SPA），移除 SSR 相关配置；女仆图片从 `src/assets` 移到 `public/`，`next/image` 替换为原生 `<img loading="lazy">`

## 📜 历史

详见 `progress.md`。

## 📄 许可证

本项目基于 [GNU Affero General Public License v3.0（AGPL-3.0-or-later）](./LICENSE) 发布。

- 任何修改版或衍生作品都必须同样以 AGPL-3.0 开源
- 若将本项目（含修改版）作为网络服务提供，必须向该服务的用户提供完整源代码
- 完整许可证文本见 [`LICENSE`](./LICENSE)

## 当前桌面应用元信息

- Product Name: `Rosemary MaidCafe`
- Binary Name: `rosemary-maidcafe`
- Identifier: `com.rosemary.maidcafe`
- Window Title: `迷迭香咖啡厅`
