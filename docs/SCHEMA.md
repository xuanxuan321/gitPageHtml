# SIGNAL 每日情报晨报 · JSON 数据契约

三个定时任务各自产出对应板块的 JSON 文件，然后调用原子发布脚本完成校验、本地锁同步、刷新 `data/manifest.json` 并推送至 `origin main`（触发 GitHub Pages 自动重部署）：

```bash
python3 /Users/shaojianheng/code/gitPageHtml/scripts/publish_section.py \
  --date YYYY-MM-DD \
  --section <trends|x|release> \
  --input /tmp/<section>-YYYY-MM-DD.json
```

> 真实样例可直接参考仓库内的 `data/2026-12-15/trends.json`、`data/2026-12-15/x.json`、`data/2026-12-15/release.json`。

---

## 1. `trends.json`（AI 每日热点与选题追踪）

```json
{
  "date": "YYYY-MM-DD",
  "fetchedAt": "YYYY-MM-DD HH:MM CST",
  "platforms": ["AIbase 日报", "36氪", "Product Hunt", "GitHub Trending", "小红书", "抖音", "YouTube", "X (Twitter)"],
  "editorialLead": "今日全网核心风向总结（支持 **加粗**）",
  "topPick": {
    "title": "《今日 TOP 1 推荐爆款标题》",
    "reason": "推荐理由",
    "sourceLabel": "参考原帖名称",
    "sourceUrl": "https://..."
  },
  "items": [
    {
      "order": 1,
      "categoryKey": "feature | tool | tip | agent",
      "categoryName": "AI 新功能速递 | 新颖实用 AI 工具 | 实用 AI 提效技巧 | AI 编程与 Agent 落地",
      "title": "热点标题",
      "difficulty": "🟢 零代码小白即用 | 🟡 低门槛配置 | 🔴 进阶开发 / 架构思维",
      "fact": "核心事实与工具介绍（支持 **加粗** 与 `行内代码`）",
      "audience": "针对人群",
      "painPoint": "核心痛点",
      "value": "价值提炼",
      "titleSuggestions": ["《爆款标题参考 1》", "《爆款标题参考 2》"],
      "hook": "前 3 秒黄金吸睛 Hook",
      "outline": "内容大纲建议",
      "gettingStarted": "上手提示",
      "platformHeat": "平台热度数据表现",
      "sources": [
        { "label": "来源名称", "url": "https://..." }
      ]
    }
  ]
}
```

---

## 2. `x.json`（X 信息流总结）

```json
{
  "date": "YYYY-MM-DD",
  "generatedAt": "YYYY-MM-DD HH:MM CST",
  "streams": [
    {
      "key": "following",
      "title": "Following 关注流精选",
      "totalScanned": 60,
      "timeSpan": "时间跨度说明",
      "overviewIntro": "整体综述引导句",
      "themes": [
        { "title": "主题名", "detail": "主题详细总结" }
      ],
      "picks": [
        {
          "handle": "@username",
          "title": "推文主题标题",
          "url": "https://x.com/...",
          "summary": "要点总结",
          "reason": "结合个人简介的定制关注理由"
        }
      ]
    },
    {
      "key": "foryou",
      "title": "For You 算法流精选",
      "totalScanned": 51,
      "timeSpan": "时间跨度说明",
      "overviewIntro": "整体综述引导句",
      "themes": [
        { "title": "主题名", "detail": "主题详细总结" }
      ],
      "picks": [
        {
          "handle": "@username",
          "title": "推文主题标题",
          "url": "https://x.com/...",
          "summary": "要点总结",
          "reason": "结合个人简介的定制关注理由"
        }
      ]
    }
  ]
}
```

---

## 3. `release.json`（AI 研发工具 Release 新功能日报）

```json
{
  "date": "YYYY-MM-DD",
  "checkedAt": "YYYY-MM-DD HH:MM CST",
  "filterNote": "仅关注新功能，已过滤 Bug 修复与常规优化增强",
  "tools": [
    {
      "key": "antigravity-2 | antigravity-cli | openai-ecosystem | claude-code",
      "name": "工具展示名",
      "from": "旧版本或旧日期",
      "to": "新版本或新日期",
      "note": "无新功能时的说明（可选）",
      "features": [
        "[v1.5.30] 新功能详细描述，支持 `行内代码` 与 **加粗**"
      ]
    }
  ]
}
```
