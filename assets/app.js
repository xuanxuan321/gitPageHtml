// ==========================================================================
// SIGNAL · 每日 AI 情报晨报前端引擎
// ==========================================================================

// 1. Progressive enhancement: Popover polyfill only when unsupported
if (!Object.hasOwn(HTMLElement.prototype, "popover")) {
  import("https://unpkg.com/@oddbird/popover-polyfill@latest/dist/popover.min.js").catch(() => {});
}

// 2. Fallback for scroll-state sticky top-bar hiding when unsupported
if (!CSS.supports("container-type", "scroll-state")) {
  const bar = document.getElementById("topBar");
  let lastY = window.scrollY;
  window.addEventListener(
    "scroll",
    () => {
      const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      const y = Math.max(0, Math.min(window.scrollY, maxY));
      if (Math.abs(y - lastY) < 4) return;
      bar?.classList.toggle("is-hidden", y > lastY && y > (bar?.offsetHeight || 56));
      lastY = y;
    },
    { passive: true }
  );
}

// --------------------------------------------------------------------------
// 主题控制：默认跟随系统，一键切换反色；切回与系统一致时自动恢复跟随系统
// --------------------------------------------------------------------------
const THEME_KEY = "signal-color-scheme";
const colorMeta = document.querySelector('meta[name="color-scheme"]');
const darkMedia = window.matchMedia("(prefers-color-scheme: dark)");
const themeToggleBtn = document.getElementById("themeToggle");
const themeStatusText = document.getElementById("themeStatusText");

function getSystemScheme() {
  return darkMedia.matches ? "dark" : "light";
}

function getStoredScheme() {
  try {
    const val = localStorage.getItem(THEME_KEY);
    return val === "light" || val === "dark" ? val : null;
  } catch {
    return null;
  }
}

function getEffectiveScheme() {
  return getStoredScheme() || getSystemScheme();
}

function syncThemeUI() {
  const stored = getStoredScheme();
  const sys = getSystemScheme();
  const effective = stored || sys;
  if (colorMeta) {
    colorMeta.content = stored ?? "light dark";
  }
  if (themeStatusText) {
    if (!stored) {
      themeStatusText.textContent = sys === "dark" ? "自动 · 深" : "自动 · 浅";
    } else {
      themeStatusText.textContent = stored === "dark" ? "深色模式" : "浅色模式";
    }
  }
  if (themeToggleBtn) {
    const nextLabel = effective === "dark" ? "切换到浅色模式" : "切换到深色模式";
    themeToggleBtn.setAttribute("aria-label", `${nextLabel}（当前：${themeStatusText?.textContent || ""}）`);
    themeToggleBtn.title = `${nextLabel} (T)`;
  }
}

function toggleTheme() {
  const currentRendered = getEffectiveScheme();
  const target = currentRendered === "dark" ? "light" : "dark";
  const sys = getSystemScheme();
  try {
    if (target === sys) {
      localStorage.removeItem(THEME_KEY);
    } else {
      localStorage.setItem(THEME_KEY, target);
    }
  } catch {
    // 即使 storage 不可用，仍更新 meta 应用主题
    if (colorMeta) colorMeta.content = target === sys ? "light dark" : target;
  }
  syncThemeUI();
  const stored = getStoredScheme();
  showToast(stored ? (stored === "dark" ? "已切换至深色模式" : "已切换至浅色模式") : "已恢复跟随系统主题");
}

themeToggleBtn?.addEventListener("click", toggleTheme);
darkMedia.addEventListener("change", syncThemeUI);
window.addEventListener("storage", (e) => {
  if (e.key === THEME_KEY) syncThemeUI();
});
syncThemeUI();

// --------------------------------------------------------------------------
// 全局状态
// --------------------------------------------------------------------------
const state = {
  manifest: null,
  availableDates: [], // 升序排列 ['2026-12-15', ...]
  dateMap: new Map(), // date -> entry
  currentDate: null,
  calYear: 2026,
  calMonth: 11, // 0-indexed (11 = December)
  data: {
    trends: null,
    x: null,
    release: null,
  },
  trendsCategory: "all",
  trendsQuery: "",
  xView: "both",
  releaseTool: "all",
  releaseQuery: "",
  expandedTools: new Set(),
};

// --------------------------------------------------------------------------
// 工具函数
// --------------------------------------------------------------------------
function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatRichText(str) {
  const safe = escapeHtml(str);
  return safe
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}

function parseDateParts(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return { y, m, d };
}

function getWeekdayCN(dateStr) {
  const { y, m, d } = parseDateParts(dateStr);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const names = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
  return names[dt.getUTCDay()];
}

function getDayOfYear(dateStr) {
  const { y, m, d } = parseDateParts(dateStr);
  const start = Date.UTC(y, 0, 0);
  const curr = Date.UTC(y, m - 1, d);
  return Math.floor((curr - start) / 86400000);
}

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("is-visible"), 2200);
}

async function copyText(text, label = "已复制到剪贴板") {
  try {
    await navigator.clipboard.writeText(text);
    showToast(label);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    showToast(label);
  }
}

async function fetchJson(url) {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// --------------------------------------------------------------------------
// 初始化与数据加载
// --------------------------------------------------------------------------
async function init() {
  try {
    const manifest = await fetchJson("data/manifest.json");
    state.manifest = manifest;
    const entries = (manifest.dates || []).slice().sort((a, b) => a.date.localeCompare(b.date));
    state.availableDates = entries.map((e) => e.date);
    state.dateMap = new Map(entries.map((e) => [e.date, e]));

    if (state.availableDates.length === 0) {
      renderEmptyGlobal("暂无归档数据，请先生成至少一期晨报数据。");
      return;
    }

    const urlDate = new URLSearchParams(window.location.search).get("date");
    const targetDate =
      urlDate && state.dateMap.has(urlDate)
        ? urlDate
        : manifest.latest && state.dateMap.has(manifest.latest)
          ? manifest.latest
          : state.availableDates[state.availableDates.length - 1];

    await loadDate(targetDate, false);
    bindGlobalEvents();
    setupScrollSpy();
  } catch (err) {
    console.error(err);
    renderEmptyGlobal("未能加载晨报索引（data/manifest.json），请检查部署文件是否完整。");
  }
}

function renderEmptyGlobal(message) {
  document.getElementById("frontpageGrid").innerHTML = `<div class="empty-state">${escapeHtml(message)}</div>`;
}

async function loadDate(dateStr, updateUrl = true) {
  state.currentDate = dateStr;
  const { y, m } = parseDateParts(dateStr);
  state.calYear = y;
  state.calMonth = m - 1;
  state.trendsCategory = "all";
  state.trendsQuery = "";
  state.releaseTool = "all";
  state.releaseQuery = "";
  state.expandedTools.clear();

  const trendsInput = document.getElementById("trendsSearchInput");
  const releaseInput = document.getElementById("releaseSearchInput");
  if (trendsInput) trendsInput.value = "";
  if (releaseInput) releaseInput.value = "";

  if (updateUrl) {
    const url = new URL(window.location.href);
    url.searchParams.set("date", dateStr);
    window.history.replaceState({}, "", url);
  }

  const entry = state.dateMap.get(dateStr) || { sections: {} };
  const secs = entry.sections || {};

  const [trends, xData, release] = await Promise.all([
    secs.trends ? fetchJson(`data/${dateStr}/trends.json`).catch(() => null) : Promise.resolve(null),
    secs.x ? fetchJson(`data/${dateStr}/x.json`).catch(() => null) : Promise.resolve(null),
    secs.release ? fetchJson(`data/${dateStr}/release.json`).catch(() => null) : Promise.resolve(null),
  ]);

  state.data = { trends, x: xData, release };

  updateDateControls();
  renderCalendar();
  renderMasthead();
  renderTrendsSection();
  renderXSection();
  renderReleaseSection();
}

// --------------------------------------------------------------------------
// 顶部日期控制 & 月历选择器
// --------------------------------------------------------------------------
function updateDateControls() {
  const dateStr = state.currentDate;
  const { y, m, d } = parseDateParts(dateStr);
  const weekday = getWeekdayCN(dateStr);
  const shortDay = weekday.replace("星期", "周");

  const labelEl = document.getElementById("currentDateLabel");
  if (labelEl) labelEl.textContent = `${dateStr} · ${shortDay}`;

  const idx = state.availableDates.indexOf(dateStr);
  const prevBtn = document.getElementById("prevDateBtn");
  const nextBtn = document.getElementById("nextDateBtn");
  if (prevBtn) prevBtn.disabled = idx <= 0;
  if (nextBtn) nextBtn.disabled = idx === -1 || idx >= state.availableDates.length - 1;

  document.title = `SIGNAL · ${dateStr} 每日 AI 情报晨报`;

  const issueCode = document.getElementById("issueCode");
  if (issueCode) {
    const doy = String(getDayOfYear(dateStr)).padStart(3, "0");
    issueCode.textContent = `VOL. ${y} · NO. ${doy}`;
  }

  const fullDateEl = document.getElementById("mastheadDateFull");
  if (fullDateEl) {
    fullDateEl.textContent = `${y} 年 ${m} 月 ${d} 日 · ${weekday}`;
  }

  const syncEl = document.getElementById("issueSyncTime");
  if (syncEl) {
    const readyCount = ["trends", "x", "release"].filter((k) => Boolean(state.data[k])).length;
    const fetchedAt = state.data.trends?.fetchedAt || `${dateStr} 08:00`;
    syncEl.textContent = `${fetchedAt} · ${readyCount}/3 源同步`;
  }
}

function renderCalendar() {
  const year = state.calYear;
  const month = state.calMonth; // 0-11
  const monthLabel = document.getElementById("calMonthLabel");
  if (monthLabel) monthLabel.textContent = `${year} 年 ${month + 1} 月`;

  const archiveCountEl = document.getElementById("calArchiveCount");
  if (archiveCountEl) archiveCountEl.textContent = `共 ${state.availableDates.length} 期归档`;

  const grid = document.getElementById("calGrid");
  if (!grid) return;

  const firstWeekday = new Date(Date.UTC(year, month, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();

  let html = "";
  for (let i = 0; i < firstWeekday; i++) {
    html += `<span class="cal-cell is-empty" aria-hidden="true"></span>`;
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const iso = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const entry = state.dateMap.get(iso);
    const isSelected = iso === state.currentDate;

    if (entry) {
      const s = entry.sections || {};
      const dots = [
        s.trends ? '<i class="dot dot-trends"></i>' : "",
        s.x ? '<i class="dot dot-x"></i>' : "",
        s.release ? '<i class="dot dot-release"></i>' : "",
      ].join("");
      html += `
        <button type="button"
          class="cal-cell is-available${isSelected ? " is-selected" : ""}"
          data-cal-date="${iso}"
          aria-pressed="${isSelected ? "true" : "false"}"
          title="${iso}（点击查看本期）">
          <span>${day}</span>
          <span class="cal-dots">${dots}</span>
        </button>`;
    } else {
      html += `<span class="cal-cell" aria-disabled="true"><span>${day}</span><span class="cal-dots"></span></span>`;
    }
  }

  grid.innerHTML = html;
}

function closeCalendarPopover() {
  const pop = document.getElementById("calendarPopover");
  if (pop && typeof pop.hidePopover === "function") {
    try {
      pop.hidePopover();
    } catch {}
  }
}

// --------------------------------------------------------------------------
// 头版刊头（KPI 指标 + 编辑部导读 + TOP 1 立项推荐）
// --------------------------------------------------------------------------
function renderMasthead() {
  const { trends, x, release } = state.data;

  const trendsCount = trends?.items?.length || 0;
  const xCount = (x?.streams || []).reduce((acc, s) => acc + (s.picks?.length || 0), 0);
  const xRawTotal = (x?.streams || []).reduce((acc, s) => acc + (s.totalScanned || 0), 0);
  const releaseFeatures = (release?.tools || []).reduce((acc, t) => acc + (t.features?.length || 0), 0);
  const releaseUpdatedTools = (release?.tools || []).filter((t) => (t.features?.length || 0) > 0).length;

  const metricsEl = document.getElementById("mastheadMetrics");
  if (metricsEl) {
    metricsEl.innerHTML = `
      <a href="#section-trends" class="metric-card reveal-in">
        <div class="metric-top"><span>热点选题</span><i class="dot dot-trends"></i></div>
        <div class="metric-val">${trendsCount}</div>
        <div class="metric-sub">4 大板块精选</div>
      </a>
      <a href="#section-x" class="metric-card reveal-in" style="animation-delay:60ms">
        <div class="metric-top"><span>X 深度精选</span><i class="dot dot-x"></i></div>
        <div class="metric-val">${xCount}</div>
        <div class="metric-sub">筛自 ${xRawTotal || "—"} 条推文</div>
      </a>
      <a href="#section-release" class="metric-card reveal-in" style="animation-delay:120ms">
        <div class="metric-top"><span>工具新功能</span><i class="dot dot-release"></i></div>
        <div class="metric-val">${releaseFeatures}</div>
        <div class="metric-sub">${releaseUpdatedTools}/${release?.tools?.length || 4} 款有新特性</div>
      </a>
    `;
  }

  const frontEl = document.getElementById("frontpageGrid");
  if (!frontEl) return;

  const leadText = trends?.editorialLead || "本期聚焦全网 AI 热点、X 24 小时开发者动态与核心研发工具版本更新。";
  const platforms = trends?.platforms || [];
  const topPick = trends?.topPick;

  frontEl.innerHTML = `
    <article class="editorial-lead reveal-in">
      <div>
        <div class="lead-label">
          <span>EDITORIAL BRIEFING</span>
          <span>·</span>
          <span>今日全网核心风向</span>
        </div>
        <p class="lead-text">${formatRichText(leadText)}</p>
      </div>
      ${
        platforms.length
          ? `<div class="lead-platforms">
              ${platforms.map((p) => `<span class="platform-chip">${escapeHtml(p)}</span>`).join("")}
            </div>`
          : ""
      }
    </article>

    ${
      topPick
        ? `<aside class="top-pick-card reveal-in" style="animation-delay:80ms">
            <div>
              <span class="top-pick-badge">★ 今日推荐立项选题 TOP 1</span>
              <h2 class="top-pick-title">${escapeHtml(topPick.title)}</h2>
              <p class="top-pick-reason">${formatRichText(topPick.reason)}</p>
            </div>
            <div class="top-pick-actions">
              <button type="button" class="action-btn is-primary" data-copy="${escapeHtml(topPick.title)}" data-copy-label="已复制 TOP 1 爆款标题">
                复制标题
              </button>
              ${
                topPick.sourceUrl
                  ? `<a href="${escapeHtml(topPick.sourceUrl)}" target="_blank" rel="noopener noreferrer" class="action-btn">
                      ${escapeHtml(topPick.sourceLabel || "查看参考原帖")} ↗
                    </a>`
                  : ""
              }
            </div>
          </aside>`
        : `<aside class="top-pick-card"><div class="empty-state">本期暂无 TOP 1 推荐选题</div></aside>`
    }
  `;
}

// --------------------------------------------------------------------------
// 板块 01：AI 每日热点选题库
// --------------------------------------------------------------------------
const CATEGORY_META = {
  feature: { label: "AI 新功能速递", cls: "cat-feature" },
  tool: { label: "新颖实用 AI 工具", cls: "cat-tool" },
  tip: { label: "实用 AI 提效技巧", cls: "cat-tip" },
  agent: { label: "AI 编程与 Agent 落地", cls: "cat-agent" },
};

function renderTrendsSection() {
  const trends = state.data.trends;
  const metaEl = document.getElementById("trendsMeta");
  const filterEl = document.getElementById("trendsCategoryFilters");
  const gridEl = document.getElementById("trendsGrid");

  if (!trends || !trends.items?.length) {
    if (metaEl) metaEl.textContent = "今日未同步";
    if (filterEl) filterEl.innerHTML = "";
    if (gridEl) gridEl.innerHTML = `<div class="empty-state">本期暂无 AI 热点选题数据。</div>`;
    return;
  }

  if (metaEl) {
    metaEl.textContent = `共 ${trends.items.length} 张选题卡 · 抓取于 ${trends.fetchedAt || state.currentDate}`;
  }

  // 构建分类胶囊
  const counts = { all: trends.items.length };
  for (const item of trends.items) {
    counts[item.categoryKey] = (counts[item.categoryKey] || 0) + 1;
  }

  const pills = [
    { key: "all", label: "全部选题", count: counts.all },
    ...Object.entries(CATEGORY_META).map(([key, info]) => ({
      key,
      label: info.label,
      count: counts[key] || 0,
    })),
  ];

  if (filterEl) {
    filterEl.innerHTML = pills
      .map(
        (p) => `
        <button type="button"
          class="filter-pill${state.trendsCategory === p.key ? " is-active" : ""}"
          data-trend-cat="${p.key}"
          role="tab"
          aria-selected="${state.trendsCategory === p.key}">
          <span>${escapeHtml(p.label)}</span>
          <span class="pill-count">${p.count}</span>
        </button>`
      )
      .join("");
  }

  renderTrendsCards();
}

function renderTrendsCards() {
  const trends = state.data.trends;
  const gridEl = document.getElementById("trendsGrid");
  if (!trends || !gridEl) return;

  const q = state.trendsQuery.trim().toLowerCase();
  const filtered = trends.items.filter((item) => {
    if (state.trendsCategory !== "all" && item.categoryKey !== state.trendsCategory) {
      return false;
    }
    if (!q) return true;
    const haystack = [
      item.title,
      item.fact,
      item.value,
      item.audience,
      item.platformHeat,
      item.hook,
      ...(item.titleSuggestions || []),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });

  if (!filtered.length) {
    gridEl.innerHTML = `<div class="empty-state" style="grid-column:1/-1">没有匹配「${escapeHtml(state.trendsQuery)}」的热点选题。</div>`;
    return;
  }

  gridEl.innerHTML = filtered
    .map((item, idx) => {
      const cat = CATEGORY_META[item.categoryKey] || { label: item.categoryName || "热点", cls: "cat-feature" };
      const num = String(item.order || idx + 1).padStart(2, "0");

      return `
      <article class="trend-card reveal-in">
        <div>
          <div class="trend-card-head">
            <div class="trend-badges">
              <span class="cat-badge ${cat.cls}">${escapeHtml(cat.label)}</span>
              ${item.difficulty ? `<span class="diff-badge">${escapeHtml(item.difficulty)}</span>` : ""}
            </div>
            <span class="trend-index">#${num}</span>
          </div>

          <h3 class="trend-title">${escapeHtml(item.title)}</h3>
          <p class="trend-fact">${formatRichText(item.fact)}</p>

          ${
            item.platformHeat
              ? `<div class="trend-heat"><strong>热度表现：</strong>${formatRichText(item.platformHeat)}</div>`
              : ""
          }

          ${
            item.sources?.length
              ? `<div class="trend-links">
                  ${item.sources
                    .map(
                      (s) =>
                        `<a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer" class="source-link">${escapeHtml(s.label)} ↗</a>`
                    )
                    .join("")}
                </div>`
              : ""
          }
        </div>

        <details class="creator-kit">
          <summary>博主选题与创作工具箱</summary>
          <div class="kit-body">
            ${
              item.titleSuggestions?.length
                ? `<div class="kit-block">
                    <div class="kit-label"><span>🎬 爆款标题参考</span></div>
                    <ul class="kit-title-list">
                      ${item.titleSuggestions
                        .map(
                          (t) => `
                          <li class="kit-title-item">
                            <span>${escapeHtml(t)}</span>
                            <button type="button" class="copy-mini-btn" data-copy="${escapeHtml(t)}" data-copy-label="标题已复制">复制</button>
                          </li>`
                        )
                        .join("")}
                    </ul>
                  </div>`
                : ""
            }

            ${
              item.hook
                ? `<div class="kit-block">
                    <div class="kit-label">
                      <span>🪝 前 3 秒黄金 Hook</span>
                      <button type="button" class="copy-mini-btn" data-copy="${escapeHtml(item.hook)}" data-copy-label="开篇 Hook 已复制">复制</button>
                    </div>
                    <p class="kit-hook">${escapeHtml(item.hook)}</p>
                  </div>`
                : ""
            }

            <div class="kit-meta-grid">
              ${item.outline ? `<div><strong>内容大纲：</strong>${escapeHtml(item.outline)}</div>` : ""}
              ${item.audience ? `<div><strong>针对人群：</strong>${escapeHtml(item.audience)}</div>` : ""}
              ${item.painPoint ? `<div><strong>核心痛点：</strong>${escapeHtml(item.painPoint)}</div>` : ""}
              ${item.value ? `<div><strong>价值提炼：</strong>${escapeHtml(item.value)}</div>` : ""}
              ${item.gettingStarted ? `<div><strong>上手提示：</strong>${formatRichText(item.gettingStarted)}</div>` : ""}
            </div>
          </div>
        </details>
      </article>`;
    })
    .join("");
}

// --------------------------------------------------------------------------
// 板块 02：X (Twitter) 信息流精选
// --------------------------------------------------------------------------
function renderXSection() {
  const x = state.data.x;
  const metaEl = document.getElementById("xMeta");
  const container = document.getElementById("xStreamsContainer");

  if (!x || !x.streams?.length) {
    if (metaEl) metaEl.textContent = "今日未同步";
    if (container) container.innerHTML = `<div class="empty-state">本期暂无 X 信息流精选数据。</div>`;
    return;
  }

  const totalScanned = x.streams.reduce((a, s) => a + (s.totalScanned || 0), 0);
  const totalPicks = x.streams.reduce((a, s) => a + (s.picks?.length || 0), 0);
  if (metaEl) metaEl.textContent = `近 24h 扫描 ${totalScanned} 条 · 精选 ${totalPicks} 条`;

  const visibleStreams =
    state.xView === "both" ? x.streams : x.streams.filter((s) => s.key === state.xView);

  container.classList.toggle("is-single", visibleStreams.length === 1);

  container.innerHTML = visibleStreams
    .map((stream) => {
      const isForyou = stream.key === "foryou";
      return `
      <div class="x-stream-col reveal-in">
        <div class="x-summary-card${isForyou ? " is-foryou" : ""}">
          <div class="x-summary-head">
            <h3 class="x-summary-title">${escapeHtml(stream.title)}</h3>
            <span class="x-summary-count">24h 共 ${stream.totalScanned} 条 → 精选 ${stream.picks.length} 条</span>
          </div>
          ${stream.timeSpan ? `<div class="x-time-span">${escapeHtml(stream.timeSpan)}</div>` : ""}
          ${stream.overviewIntro ? `<p class="x-overview-intro">${escapeHtml(stream.overviewIntro)}</p>` : ""}
          ${
            stream.themes?.length
              ? `<ol class="x-theme-list">
                  ${stream.themes
                    .map((th) => `<li><strong>${escapeHtml(th.title)}：</strong>${formatRichText(th.detail)}</li>`)
                    .join("")}
                </ol>`
              : ""
          }
        </div>

        ${stream.picks
          .map(
            (pick, idx) => `
          <article class="tweet-card">
            <div class="tweet-head">
              <div class="tweet-author">
                <span class="tweet-rank">${idx + 1}</span>
                <span class="tweet-handle">${escapeHtml(pick.handle)}</span>
              </div>
              <a href="${escapeHtml(pick.url)}" target="_blank" rel="noopener noreferrer" class="source-link">
                查看原帖 ↗
              </a>
            </div>
            <h4 class="tweet-title">${escapeHtml(pick.title)}</h4>
            <p class="tweet-points">${formatRichText(pick.summary)}</p>
            <div class="tweet-why">
              <strong>为什么值得你关注：</strong>${formatRichText(pick.reason)}
            </div>
          </article>`
          )
          .join("")}
      </div>`;
    })
    .join("");
}

// --------------------------------------------------------------------------
// 板块 03：AI 研发工具 Release 新功能日报
// --------------------------------------------------------------------------
function renderReleaseSection() {
  const release = state.data.release;
  const metaEl = document.getElementById("releaseMeta");
  const matrixEl = document.getElementById("releaseMatrix");
  const filtersEl = document.getElementById("releaseToolFilters");

  if (!release || !release.tools?.length) {
    if (metaEl) metaEl.textContent = "今日未同步";
    if (matrixEl) matrixEl.innerHTML = "";
    if (filtersEl) filtersEl.innerHTML = "";
    document.getElementById("releaseGroups").innerHTML = `<div class="empty-state">本期暂无工具 Release 更新数据。</div>`;
    return;
  }

  const totalFeatures = release.tools.reduce((a, t) => a + (t.features?.length || 0), 0);
  if (metaEl) metaEl.textContent = `追踪 ${release.tools.length} 款工具 · 新增 ${totalFeatures} 项新功能`;

  // 4 卡矩阵
  if (matrixEl) {
    matrixEl.innerHTML = release.tools
      .map((tool) => {
        const count = tool.features?.length || 0;
        const selected = state.releaseTool === tool.key;
        return `
        <button type="button"
          class="release-stat-card${selected ? " is-selected" : ""}"
          data-release-tool="${escapeHtml(tool.key)}">
          <div class="rs-name">${escapeHtml(tool.name)}</div>
          <div class="rs-ver">${escapeHtml(tool.from)} → ${escapeHtml(tool.to)}</div>
          <span class="rs-badge ${count > 0 ? "has-new" : "no-new"}">
            ${count > 0 ? `+${count} 项新功能` : "无新功能"}
          </span>
        </button>`;
      })
      .join("");
  }

  // 工具筛选胶囊
  if (filtersEl) {
    const pills = [
      { key: "all", label: "全部工具", count: totalFeatures },
      ...release.tools.map((t) => ({
        key: t.key,
        label: t.name,
        count: t.features?.length || 0,
      })),
    ];
    filtersEl.innerHTML = pills
      .map(
        (p) => `
        <button type="button"
          class="filter-pill${state.releaseTool === p.key ? " is-active" : ""}"
          data-release-tool="${escapeHtml(p.key)}"
          role="tab"
          aria-selected="${state.releaseTool === p.key}">
          <span>${escapeHtml(p.label)}</span>
          <span class="pill-count">${p.count}</span>
        </button>`
      )
      .join("");
  }

  renderReleaseGroups();
}

function parseFeatureBadge(text) {
  const match = text.match(/^\[([^\]]+)\]\s*(.*)$/);
  if (match) {
    return { tag: match[1], body: match[2] };
  }
  return { tag: "", body: text };
}

function renderReleaseGroups() {
  const release = state.data.release;
  const groupsEl = document.getElementById("releaseGroups");
  if (!release || !groupsEl) return;

  const q = state.releaseQuery.trim().toLowerCase();
  const visibleTools =
    state.releaseTool === "all"
      ? release.tools
      : release.tools.filter((t) => t.key === state.releaseTool);

  const DEFAULT_SHOW = 8;

  const cardsHtml = visibleTools
    .map((tool) => {
      const allFeatures = tool.features || [];
      const matched = q
        ? allFeatures.filter((f) => f.toLowerCase().includes(q))
        : allFeatures;

      if (q && matched.length === 0) return "";

      const isExpanded = Boolean(q) || state.expandedTools.has(tool.key) || matched.length <= DEFAULT_SHOW;
      const shown = isExpanded ? matched : matched.slice(0, DEFAULT_SHOW);
      const hiddenCount = matched.length - shown.length;

      return `
      <article class="release-group-card reveal-in">
        <div class="rg-header">
          <div class="rg-title-wrap">
            <h3 class="rg-title">${escapeHtml(tool.name)}</h3>
            <span class="rg-version-pill">${escapeHtml(tool.from)} → ${escapeHtml(tool.to)}</span>
          </div>
          <span class="rs-badge ${allFeatures.length > 0 ? "has-new" : "no-new"}">
            ${q ? `匹配 ${matched.length} / ${allFeatures.length} 项` : allFeatures.length > 0 ? `共 ${allFeatures.length} 项新功能` : "本周期无新功能"}
          </span>
        </div>

        ${
          allFeatures.length === 0
            ? `<div class="rg-empty">${escapeHtml(tool.note || "本周期版本更新仅包含常规优化与问题修复，无新功能。")}</div>`
            : `<ol class="rg-list">
                ${shown
                  .map((item, idx) => {
                    const { tag, body } = parseFeatureBadge(item);
                    return `
                    <li class="rg-item">
                      <span class="rg-item-num">${String(idx + 1).padStart(2, "0")}</span>
                      <div class="rg-text">
                        ${tag ? `<span class="rg-tag">${escapeHtml(tag)}</span>` : ""}
                        <span>${formatRichText(body)}</span>
                      </div>
                    </li>`;
                  })
                  .join("")}
              </ol>
              ${
                !q && matched.length > DEFAULT_SHOW
                  ? `<div class="rg-expand-bar">
                      <button type="button" class="action-btn" data-toggle-expand="${escapeHtml(tool.key)}">
                        ${isExpanded ? "收起长列表" : `展开其余 ${hiddenCount} 项新功能（查看全部 ${matched.length} 项）`}
                      </button>
                    </div>`
                  : ""
              }`
        }
      </article>`;
    })
    .filter(Boolean)
    .join("");

  groupsEl.innerHTML =
    cardsHtml || `<div class="empty-state">没有匹配「${escapeHtml(state.releaseQuery)}」的新功能条目。</div>`;
}

// --------------------------------------------------------------------------
// 全局事件绑定与快捷键
// --------------------------------------------------------------------------
function bindGlobalEvents() {
  // 前一日 / 后一日
  document.getElementById("prevDateBtn")?.addEventListener("click", () => stepDate(-1));
  document.getElementById("nextDateBtn")?.addEventListener("click", () => stepDate(1));

  // 月历翻月
  document.getElementById("calPrevMonth")?.addEventListener("click", () => {
    state.calMonth -= 1;
    if (state.calMonth < 0) {
      state.calMonth = 11;
      state.calYear -= 1;
    }
    renderCalendar();
  });

  document.getElementById("calNextMonth")?.addEventListener("click", () => {
    state.calMonth += 1;
    if (state.calMonth > 11) {
      state.calMonth = 0;
      state.calYear += 1;
    }
    renderCalendar();
  });

  // 回到最新一期
  document.getElementById("calGoLatest")?.addEventListener("click", () => {
    const latest = state.availableDates[state.availableDates.length - 1];
    if (latest) {
      loadDate(latest);
      closeCalendarPopover();
    }
  });

  // 月历点击日期
  document.getElementById("calGrid")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-cal-date]");
    if (!btn) return;
    const dateStr = btn.dataset.calDate;
    if (dateStr && dateStr !== state.currentDate) {
      loadDate(dateStr);
    }
    closeCalendarPopover();
  });

  // 热点分类筛选
  document.getElementById("trendsCategoryFilters")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-trend-cat]");
    if (!btn) return;
    state.trendsCategory = btn.dataset.trendCat;
    renderTrendsSection();
  });

  // 热点搜索
  document.getElementById("trendsSearchInput")?.addEventListener("input", (e) => {
    state.trendsQuery = e.target.value;
    renderTrendsCards();
  });

  // X 双流切换
  document.querySelector(".x-tabs")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-x-view]");
    if (!btn) return;
    state.xView = btn.dataset.xView;
    document.querySelectorAll(".x-tab").forEach((el) => {
      const active = el.dataset.xView === state.xView;
      el.classList.toggle("is-active", active);
      el.setAttribute("aria-selected", String(active));
    });
    renderXSection();
  });

  // Release 工具筛选（点击顶部矩阵卡或胶囊）
  const handleToolFilter = (e) => {
    const btn = e.target.closest("[data-release-tool]");
    if (!btn) return;
    const clicked = btn.dataset.releaseTool;
    // 点击已选中的矩阵卡可切回全部
    state.releaseTool = state.releaseTool === clicked && btn.classList.contains("release-stat-card") ? "all" : clicked;
    renderReleaseSection();
  };
  document.getElementById("releaseMatrix")?.addEventListener("click", handleToolFilter);
  document.getElementById("releaseToolFilters")?.addEventListener("click", handleToolFilter);

  // Release 搜索
  document.getElementById("releaseSearchInput")?.addEventListener("input", (e) => {
    state.releaseQuery = e.target.value;
    renderReleaseGroups();
  });

  // Release 展开/收起长列表 & 全局复制按钮委托
  document.addEventListener("click", (e) => {
    const expandBtn = e.target.closest("[data-toggle-expand]");
    if (expandBtn) {
      const key = expandBtn.dataset.toggleExpand;
      if (state.expandedTools.has(key)) {
        state.expandedTools.delete(key);
      } else {
        state.expandedTools.add(key);
      }
      renderReleaseGroups();
      return;
    }

    const copyBtn = e.target.closest("[data-copy]");
    if (copyBtn) {
      copyText(copyBtn.dataset.copy, copyBtn.dataset.copyLabel || "已复制");
    }
  });

  // 键盘快捷键
  document.addEventListener("keydown", (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || e.metaKey || e.ctrlKey || e.altKey) return;

    if (e.key === "[") {
      stepDate(-1);
    } else if (e.key === "]") {
      stepDate(1);
    } else if (e.key === "t" || e.key === "T") {
      toggleTheme();
    } else if (e.key === "/") {
      e.preventDefault();
      document.getElementById("trendsSearchInput")?.focus();
    }
  });
}

function stepDate(delta) {
  const idx = state.availableDates.indexOf(state.currentDate);
  const nextIdx = idx + delta;
  if (nextIdx >= 0 && nextIdx < state.availableDates.length) {
    loadDate(state.availableDates[nextIdx]);
    showToast(`已切换至 ${state.availableDates[nextIdx]} 期`);
  }
}

function setupScrollSpy() {
  const sections = [
    { id: "masthead", nav: "overview" },
    { id: "section-trends", nav: "trends" },
    { id: "section-x", nav: "x" },
    { id: "section-release", nav: "release" },
  ];
  const observer = new IntersectionObserver(
    (entries) => {
      const visible = entries.filter((en) => en.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio);
      if (!visible.length) return;
      const hit = sections.find((s) => s.id === visible[0].target.id);
      if (!hit) return;
      document.querySelectorAll(".nav-pill").forEach((pill) => {
        pill.classList.toggle("is-active", pill.dataset.nav === hit.nav);
      });
    },
    { rootMargin: "-20% 0px -65% 0px", threshold: [0.05, 0.25] }
  );

  sections.forEach((s) => {
    const el = document.getElementById(s.id);
    if (el) observer.observe(el);
  });
}

init();
