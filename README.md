# SIGNAL · 每日 AI 情报晨报

托管于 GitHub Pages 的个人每日 AI 情报晨报站点：[https://xuanxuan321.github.io/gitPageHtml/](https://xuanxuan321.github.io/gitPageHtml/)

## 三大情报源

每天按日期分目录存放在 `data/YYYY-MM-DD/` 下，三个定时任务各自写入独立 JSON 文件，互不覆盖：

- `data/YYYY-MM-DD/trends.json` — AI 每日热点与博主选题库（四大板块 + 导读 + TOP 1 推荐）
- `data/YYYY-MM-DD/x.json` — X (Twitter) 近 24 小时 Following / For You 双流综述与精选
- `data/YYYY-MM-DD/release.json` — AI 研发工具 Release 新功能日报（Antigravity 2.0 / CLI、OpenAI 生态、Claude Code）

## 自动索引与部署

推送至 `main` 分支后，GitHub Actions（`.github/workflows/update-index.yml`）会自动执行：

1. 运行 `python3 scripts/generate_manifest.py` 扫描全部归档日期并刷新 `data/manifest.json`
2. 自动部署至 GitHub Pages

## 保留页面

- `guangxi-trip.html` — 广西行程页（独立保留）
