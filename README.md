# 每日自动签到 · 运行看板（公开状态页）

一个纯静态的公开网站（GitHub Pages），用图形化卡片展示两个私有仓库里自动签到任务的运行情况：

- **TRAE 每日签到**：今日积分、额外奖励、最近运行结果、连续正常天数、登录状态
- **豆包每日签到**：今日奖励额度、连续签到天数、累计额度、最近运行结果、连续正常天数、登录状态

## 工作原理

1. 本仓库只存放静态页面（`index.html`、`assets/`）和两份脱敏后的状态文件 `status/trae.json`、`status/doubao.json`。
2. 两个签到仓库（私有）的 GitHub Actions 工作流在每次运行结束后执行 `scripts/publish-status.mjs`，读取 `data/state.json` 生成脱敏摘要，用仓库 Secret `STATUS_SYNC_TOKEN` 通过 GitHub API 更新本仓库的 `status/<project>.json`。
3. GitHub Pages 直接托管本仓库的 `main` 分支根目录，页面每 60 秒自动拉取一次状态文件。

## 隐私说明

公开的状态文件里**不包含**任何 Cookie、令牌、主密钥、账号昵称、手机号/用户名等敏感信息，只包含：今日签到状态、奖励额度数字、连续天数、最近运行时间、运行是否正常、登录是否过期、账号数量。

## 本地预览

直接用浏览器打开 `index.html` 即可（或 `npx serve .`）。首次同步前状态文件为占位内容，页面会显示「等待首次状态同步」。

## 手动刷新状态（可选）

在任一签到仓库的 Actions 页面点击 **Run workflow**；工作流结束时会自动更新本仓库的状态文件。若只想验证页面：在浏览器控制台执行 `location.reload()` 即可。