# SPlayer-Next 个人定制分支维护与上游合并说明

> **给后续接手的 LLM / 开发者**：本文件记录了当前定制分支 `custom/win11-acrylic-apple-motion` 相对官方仓库 `https://github.com/SPlayer-Dev/SPlayer-Next`（`origin/dev`）的全部改动意图、严格约束、逐提交冲突解决指南、验证命令与本地热更新流程。合并官方新版本时，请严格按本文执行，不要遗漏约束或跳过校验。

---

## 1. 仓库与本地安装信息

- **上游官方仓库**：`upstream` → `https://github.com/SPlayer-Dev/SPlayer-Next.git`（跟踪 `upstream/dev` 或官方 Release tag 如 `v1.x.x`）
- **个人 Fork 仓库**：`origin` → `https://github.com/nivalis2284-art/SPlayer-Next.git`
- **定制分支**：`custom/win11-acrylic-apple-motion`
- **基线提交**：`d69b83f3`（紧邻官方 `v1.2.2-beta.4`）
- **用户本地安装路径**：`E:\Music\SPlayer-Next\`
  - 主程序：`E:\Music\SPlayer-Next\SPlayer-Next.exe`
  - 官方原版备份：`E:\Music\SPlayer-Next\resources\app.asar.bak`
  - 原生 Rust 模块目录：`E:\Music\SPlayer-Next\resources\native\`

---

## 2. 必须遵守的硬性约束（合并时严禁破坏）

1. **绝不改动全屏播放页（`.player-panel`）**：
   - 所有视觉、毛玻璃与动效规则必须限定在 `.player-shell`、`#app footer` 与 `:not(.text-cover)` 主页面弹层中。
   - 右键/歌曲菜单中的「开启相似歌曲连播」通过 `useTrackMenu(..., { showSimilarAutoplay: true })` 仅在 `SongList.vue` 和 `PlayerBar.vue` 显式开启，不得影响全屏播放器内菜单。
   - 不得改动 `FullPlayer/` 目录以及与全屏共享封面过渡（`data-player-transition`）冲突的逻辑（`TrackInfo.vue` 的封面切换 `<Transition>` 必须在 `playerTransitionActive` 为真时禁用）。
2. **防止切页右侧滚动条闪现抽搐**：
   - `src/styles/custom-theme.css` 中的 `.player-shell > div > main:has(> .h-full) { overflow-y: clip; }` 必须保留，且 `.route-fade-enter-from` / `.route-zoom-leave-to` 不得把全高页面撑出外层 `<main>` 高度。
3. **默认「纯色背景」必须 100% 不透明**：
   - 仅当用户在「设置 → 外观设置 → 外观风格」选择 `mica`（Win11 云母，底层调用 Electron `tabbed` 仅透壁纸）或 `acrylic`（Win11 毛玻璃）时，才启用窗口透明与 DWM 材质；`solid` 与 `image` 必须通过 `setBackgroundMaterial("none")` 恢复实色底，防止深色模式透出背后窗口。
4. **保持低上游冲突与干净提交**：
   - 主页面全部自定义样式与动效集中放在独立文件 `src/styles/custom-theme.css`；`src/main.ts` 仅保留 1 行 `import "@/styles/custom-theme.css";`。
   - 临时改 `package.json` 版本号用于构建后必须立即 `git checkout -- package.json` 还原，切勿把版本号修改提交到定制分支。

---

## 3. 定制提交清单与冲突处理策略

按时间顺序（`git log --reverse upstream/dev..HEAD`）：

| 顺序  | 提交类型与摘要                                                                                                                          | 核心文件                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | 上游合并 / 冲突处理指南                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | `fix(netease): 切回客户端 eapi 修复新建歌单与修改简介 403`                                                                              | `electron/main/apis/netease/modules/playlist_create.ts`<br>`electron/main/apis/netease/modules/playlist_desc_update.ts`<br>`electron/main/apis/netease/modules/playlist.spec.ts`                                                                                                                                                                                                                                                                                          | **先检查官方是否已修复**：若上游新版本已将这两个接口改走 `eapi`（或不再走会 403 的 `createWebOption`），**直接跳过（drop）此提交**；否则保留我方 `eapi` 改动。                                                                                                                                                                                                                                                                                                                  |
| 2 & 3 | `feat(ui): 主页面新增 Win11 原生毛玻璃与 Apple 风格编排动效`<br>`feat(ui): 外观风格支持纯色/云母/毛玻璃切换并升级第二档 Apple 编排动效` | **独立文件**：`src/styles/custom-theme.css`<br>**少量挂接**：`src/main.ts`、`src/types/theme.ts`、`src/stores/theme.ts`、`src/settings/categories/appearance.ts`、`src/layouts/MainLayout.vue`、`src/components/player/TrackInfo.vue`、`electron/main/window/{main.ts,index.ts,main.spec.ts}`、`electron/main/ipc/theme.ts`、`electron/preload/{index.ts,index.d.ts}`                                                                                                     | - 若上游新增了 `AppearanceStyle` 选项，合并两边的联合类型和下拉项，保留 `mica`/`acrylic`。<br>- 若上游调整了 `MainLayout.vue` 路由或滚动记忆逻辑，保留上游主逻辑，仅重新挂回 `routeDirection` 与 `<main :data-route-dir="routeDirection">`。<br>- 若上游重构了 `Home.vue` / `Stats.vue` / `MainLayout.vue` 的 DOM class，检查 `src/styles/custom-theme.css` 中对应的选择器是否仍能命中。<br>- （可选）以后 rebase 时可将提交 2 和 3 squash 成单个 `feat(ui)` 提交减少二次冲突。 |
| 4     | `feat(stats): 统计页总时长接入全来源真实累计收听时长`                                                                                   | `src/pages/Stats.vue`<br>`src/components/stats/StatsOverview.vue`                                                                                                                                                                                                                                                                                                                                                                                                         | 若上游官方自己把统计页改造成了流媒体收听统计，优先采用官方实现并核对「总时长」是否已接入 `totalListenedMs`；否则保留我方 `playSummary.totalListenedMs` 与 `onActivated` 刷新逻辑。                                                                                                                                                                                                                                                                                              |
| 5     | `feat(player): 新增网易云单曲相似歌曲无限自动连播`                                                                                      | **独立文件**：`electron/main/apis/netease/modules/simi_song.ts`、`src/core/player/autoplay.ts`、`src/core/player/autoplay.spec.ts`<br>**少量挂接**：`electron/main/apis/netease/{index.ts,modules/index.ts}`、`src/apis/recommend/netease.ts`、`src/stores/status.ts`、`src/core/player/index.ts`、`src/components/list/{QueuePopover.vue,SongList.vue}`、`src/components/player/PlayerBar.vue`、`src/composables/useTrackMenu.ts`、`src/i18n/locales/{zh-CN,en-US}.json` | - 若上游官方原生实现了相似歌曲自动连播，先对比功能后决定是否 drop。<br>- 若 `src/core/player/index.ts` 冲突：只需在 `loadTrack` 成功处、`playFrom`、`playNow`、`nextTrack` 队列末尾、`removeFromQueue` 重新挂入 `autoplay` / `refillSimilarAutoplay` 钩子即可，不要覆盖上游对播放引擎的修复。<br>- 若 `zh-CN.json` / `en-US.json` 冲突：保留双方 key，确保包含 `settings.appearanceStyle.{mica,acrylic}`、`player.similarAutoplay.*`、`songList.context.similarAutoplay`。      |
| 6     | `docs(custom): 新增上游合并维护说明与本地热更新脚本`                                                                                    | `CUSTOM_MAINTENANCE.md`<br>`scripts/patch-local-asar.ts`                                                                                                                                                                                                                                                                                                                                                                                                                  | 独立新增文件，无冲突，始终保留。                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 7     | `feat(mcp): 新增网易云歌单整理 MCP 工具集`                                                                                              | **独立文件**：`electron/main/services/mcp/neteasePlaylistTools.ts`、`electron/main/services/mcp/neteasePlaylistTools.spec.ts`<br>**少量挂接**：`electron/main/services/mcp/server.ts`（+2 行）                                                                                                                                                                                                                                                                            | 几乎零冲突；若上游未来在 `server.ts` 新增原生网易云歌单工具，核对同名工具避免重复注册即可。                                                                                                                                                                                                                                                                                                                                                                                     |
| 8     | `fix(netease): 听歌打卡切换至 clientlog eapi + macOS 身份修复静默丢弃`                                                                  | `electron/main/apis/netease/modules/scrobble.ts`<br>`electron/main/apis/netease/modules/scrobble.test.ts`<br>`electron/main/services/neteaseScrobble.ts`<br>`electron/main/services/neteaseScrobble.spec.ts`<br>`electron/main/services/neteaseScrobbleMeta.test.ts`<br>`shared/utils/neteaseScrobble.ts`                                                                                                                                                                 | **先检查官方是否已修复**：若上游新版本已彻底修复「网页日志接口」/ NCBL 打卡静默丢弃且实测「最近播放」与「听歌时长」均正常入账，可考虑 drop 此提交；否则保留我方 `clientlog.music.163.com` + `eapi` + `OS_MAP.osx` + `startplay`/`play(end=playend, sourceId)` 改动。                                                                                                                                                                                                            |

---

## 4. 给 LLM 的标准升级合并流程（Step-by-Step）

当用户说“帮我拉取最新官方 SPlayer-Next 并合并定制改动”时，按以下步骤执行：

### Step 1：拉取上游并确认目标版本

```powershell
git fetch upstream --tags
# 推荐以用户本地刚安装好的官方版本 tag（如 v1.2.3）或最新 upstream/dev 为目标
git log --oneline HEAD..upstream/dev
```

- **安全备份**：变基前先打一个备份分支，出问题可秒回滚：
  ```powershell
  git branch backup/pre-rebase-$(Get-Date -Format yyyyMMdd-HHmm)
  ```

### Step 2：Rebase 到目标上游版本

```powershell
# 若同步到开发分支：
git rebase upstream/dev
# 若同步到与本地安装包完全一致的官方 tag（热更新最安全）：
# git rebase v1.x.x
# 校验通过后同步推送回个人 Fork：
# git push --force-with-lease origin custom/win11-acrylic-apple-motion
```

- 按上表第 3 节规则逐一解决冲突；若上游已原生修复 `playlist_create` / `playlist_desc_update` 的 403，执行 `git rebase --skip` 跳过提交 1。
- **Windows 环境注意**：本机 `corepack enable` 无管理员权限，直接执行裸 `pnpm` 可能报 command not found。跑命令或触发 Husky pre-commit 前，先将 corepack 缓存的 pnpm 目录临时加入当前会话 `PATH`：
  ```powershell
  $pnpmDir = (Get-ChildItem "$env:LOCALAPPDATA\node\corepack\v1\pnpm" -Directory | Sort-Object Name -Descending | Select-Object -First 1).FullName
  $env:PATH = "$pnpmDir;$env:PATH"
  ```

### Step 3：同步依赖并运行全量验证（不可跳过）

```powershell
corepack pnpm install
corepack pnpm run typecheck:node
corepack pnpm run typecheck:web
corepack pnpm exec eslint electron/main/window/main.ts electron/main/ipc/theme.ts electron/preload/index.ts electron/preload/index.d.ts electron/main/apis/netease/modules/simi_song.ts electron/main/apis/netease/modules/scrobble.ts electron/main/apis/netease/modules/scrobble.test.ts electron/main/services/neteaseScrobble.ts electron/main/services/neteaseScrobble.spec.ts electron/main/services/neteaseScrobbleMeta.test.ts shared/utils/neteaseScrobble.ts electron/main/services/mcp/server.ts electron/main/services/mcp/neteasePlaylistTools.ts electron/main/services/mcp/neteasePlaylistTools.spec.ts src/stores/theme.ts src/stores/status.ts src/pages/Stats.vue src/components/stats/StatsOverview.vue src/layouts/MainLayout.vue src/components/player/TrackInfo.vue src/components/list/QueuePopover.vue src/composables/useTrackMenu.ts src/apis/recommend/netease.ts src/core/player/autoplay.ts src/core/player/autoplay.spec.ts src/core/player/index.ts
corepack pnpm run test:node
corepack pnpm run test:web
```

- 所有 Typecheck、ESLint、Node 测试与 Vitest 测试必须全部通过。

### Step 4：判断能否安全热更新本地 `app.asar`（关键检查！）

先检查**本地已安装版本**（如 `v1.2.3`）与**当前分支基线**之间，`native/` 或 `package.json`（Electron / `better-sqlite3` 等原生依赖）有无变更：

```powershell
# 查看本地已安装版本号
(Get-Item "E:\Music\SPlayer-Next\SPlayer-Next.exe").VersionInfo | Select-Object ProductVersion, FileVersion
# 对比该版本 tag 与当前 HEAD 的原生差异
git diff --stat v<本地版本号>..HEAD -- native/ package.json
```

- **情况 A（推荐日常路径）**：用户已先通过官方安装包把 `E:\Music\SPlayer-Next` 升级到最新官方版，且本仓库也 rebase 到**同一个官方 tag**（`native/` 与 `package.json` 差异为空）→ **可秒级热更新 `app.asar`**：
  ```powershell
  # 1. 临时将 package.json 的 version 设为与本地一致（如 1.2.3）构建 out/，构建后立即还原
  $installedVer = (Get-Item "E:\Music\SPlayer-Next\SPlayer-Next.exe").VersionInfo.FileVersion
  try {
    $pkgPath = Join-Path (Get-Location) "package.json"
    $origPkg = Get-Content -Raw -Encoding UTF8 $pkgPath
    $patchedPkg = $origPkg -replace '"version":\s*"[^"]+"', ('"version": "' + $installedVer + '"')
    [System.IO.File]::WriteAllText($pkgPath, $patchedPkg, (New-Object System.Text.UTF8Encoding($false)))
    $env:SKIP_NATIVE_BUILD = "true"
    corepack pnpm exec electron-vite build
  } finally {
    git checkout -- package.json
  }

  # 2. 关闭正在运行的 SPlayer-Next，执行自动备份与校验热更新，然后重启
  Get-Process -Name "SPlayer-Next" -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep -Milliseconds 900
  corepack pnpm exec tsx scripts/patch-local-asar.ts --install-dir "E:\Music\SPlayer-Next"
  Start-Process -FilePath "E:\Music\SPlayer-Next\SPlayer-Next.exe" -WorkingDirectory "E:\Music\SPlayer-Next"
  ```
- **情况 B**：`native/` 或 `electron` / `better-sqlite3` 发生了变更，或用户尚未升级官方本体 → **严禁直接拿旧原生模块热更**！应二选一：
  1. 先让用户安装对应的最新官方 Release，再执行情况 A；
  2. 或在本机跑完整构建（本机已装 `rustc` 与 `VS 2022 BuildTools`）：
     ```powershell
     corepack pnpm run build:win -- --x64 --publish never
     ```

---

## 5. 一键还原官方原版

若热更新后遇到异常，先彻底退出托盘中的 SPlayer-Next，再执行：

```powershell
Copy-Item "E:\Music\SPlayer-Next\resources\app.asar.bak" "E:\Music\SPlayer-Next\resources\app.asar" -Force
```
