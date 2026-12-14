export function renderConsoleHtml(initialToken: string): string {
  const safeToken = JSON.stringify(initialToken);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Antigravity (pi-agy-bridge) 控制台 & 编排</title>
<style>
  :root {
    --bg: #0f1117;
    --bg-elev: #171a23;
    --bg-card: #1d212d;
    --bg-soft: #252a38;
    --border: #2e3446;
    --text: #e6e9f2;
    --muted: #9aa3b8;
    --accent: #8b5cf6;
    --accent-soft: rgba(139, 92, 246, 0.16);
    --green: #10b981;
    --green-soft: rgba(16, 185, 129, 0.16);
    --amber: #f59e0b;
    --red: #ef4444;
    --blue: #3b82f6;
    --radius: 10px;
  }
  :root[data-theme="light"] {
    --bg: #f6f7fb;
    --bg-elev: #ffffff;
    --bg-card: #ffffff;
    --bg-soft: #eef1f7;
    --border: #dde2ee;
    --text: #181c26;
    --muted: #60697e;
    --accent: #7c3aed;
    --accent-soft: rgba(124, 58, 237, 0.10);
    --green: #059669;
    --green-soft: rgba(5, 150, 105, 0.10);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--text);
    font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
  }
  .shell { max-width: 1120px; margin: 0 auto; padding: 16px; display: flex; flex-direction: column; gap: 14px; }
  .topbar {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 12px 16px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
  }
  .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 15px; }
  .logo {
    width: 28px; height: 28px; border-radius: 8px;
    background: linear-gradient(135deg, var(--accent), var(--blue));
    display: grid; place-items: center; color: #fff; font-weight: 800; font-size: 13px;
  }
  .pill {
    display: inline-flex; align-items: center; gap: 5px;
    padding: 2px 9px; border-radius: 999px; font-size: 12px; font-weight: 600;
    background: var(--bg-soft); border: 1px solid var(--border); color: var(--muted);
  }
  .pill.ok { color: var(--green); border-color: var(--green); background: var(--green-soft); }
  .pill.err { color: var(--red); border-color: var(--red); }
  .pill.accent { color: var(--accent); border-color: var(--accent); background: var(--accent-soft); }
  .spacer { margin-left: auto; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .quota-strip {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px;
  }
  .quota-card {
    background: var(--bg-card); border: 1px solid var(--border); border-radius: 8px;
    padding: 8px 12px; display: flex; flex-direction: column; gap: 5px;
  }
  .quota-head { display: flex; justify-content: space-between; font-size: 12px; color: var(--muted); }
  .bar-track { height: 6px; border-radius: 99px; background: var(--bg-soft); overflow: hidden; }
  .bar-fill { height: 100%; background: var(--green); transition: width .25s ease; }
  .bar-fill.warn { background: var(--amber); }
  .bar-fill.low { background: var(--red); }

  .tabs { display: flex; gap: 6px; border-bottom: 1px solid var(--border); padding-bottom: 8px; flex-wrap: wrap; }
  .tab-btn {
    background: transparent; border: 1px solid transparent; color: var(--muted);
    padding: 7px 14px; border-radius: 8px; cursor: pointer; font-weight: 600; font-size: 13px;
    display: inline-flex; align-items: center; gap: 6px;
  }
  .tab-btn:hover { background: var(--bg-soft); color: var(--text); }
  .tab-btn.active { background: var(--accent-soft); color: var(--accent); border-color: var(--accent); }

  .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 14px; }
  .card {
    background: var(--bg-card); border: 1px solid var(--border); border-radius: var(--radius);
    padding: 14px 16px; display: flex; flex-direction: column; gap: 10px;
  }
  .card-title {
    font-size: 13px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em;
    color: var(--muted); display: flex; align-items: center; justify-content: space-between; gap: 8px;
  }
  .row {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 8px 0; border-top: 1px solid var(--border); flex-wrap: wrap;
  }
  .row:first-of-type { border-top: none; padding-top: 2px; }
  .row-meta { flex: 1 1 240px; }
  .row-label { font-weight: 600; font-size: 13.5px; }
  .row-desc { font-size: 12px; color: var(--muted); margin-top: 2px; }
  .row-ctrl { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

  button.btn {
    background: var(--bg-soft); color: var(--text); border: 1px solid var(--border);
    border-radius: 7px; padding: 6px 12px; font-size: 12.5px; font-weight: 600; cursor: pointer;
  }
  button.btn:hover { border-color: var(--accent); }
  button.btn.primary { background: var(--accent); color: #fff; border-color: var(--accent); }
  button.btn.danger { color: var(--red); border-color: var(--red); }
  button.btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .seg { display: inline-flex; background: var(--bg-soft); border-radius: 8px; padding: 2px; border: 1px solid var(--border); }
  .seg button {
    background: transparent; border: none; color: var(--muted); padding: 4px 10px;
    border-radius: 6px; font-size: 12px; font-weight: 600; cursor: pointer;
  }
  .seg button.active { background: var(--bg-card); color: var(--text); box-shadow: 0 1px 2px rgba(0,0,0,.2); }

  select, input[type="text"], input[type="number"], textarea {
    background: var(--bg-soft); color: var(--text); border: 1px solid var(--border);
    border-radius: 7px; padding: 6px 9px; font-size: 12.5px; font-family: inherit;
  }
  input[type="text"], input[type="number"] { min-width: 180px; }
  textarea { width: 100%; min-height: 70px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }

  .seat-card {
    border: 1px solid var(--border); border-left-width: 4px; border-radius: 8px;
    padding: 9px 12px; background: var(--bg-elev); display: flex; flex-wrap: wrap;
    align-items: center; gap: 8px 12px;
  }
  .seat-card.planner { border-left-color: var(--accent); }
  .seat-card.executor { border-left-color: var(--green); }
  .step-list { display: flex; flex-direction: column; gap: 6px; max-height: 360px; overflow-y: auto; }
  .step-row {
    display: flex; align-items: center; gap: 8px; font-size: 12.5px; padding: 5px 8px;
    border-radius: 6px; background: var(--bg-elev); border: 1px solid var(--border);
  }
  .step-brief { flex: 1; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .log-box {
    background: #0b0d12; color: #cbd5e1; border: 1px solid var(--border); border-radius: 8px;
    padding: 8px 10px; font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace;
    max-height: 220px; overflow-y: auto; white-space: pre-wrap; word-break: break-word;
  }
  .plan-box {
    background: var(--bg-elev); border: 1px solid var(--border); border-radius: 8px;
    padding: 10px 12px; max-height: 300px; overflow-y: auto; font-size: 13px; line-height: 1.55;
  }
  .plan-box pre { background: #0b0d12; padding: 8px; border-radius: 6px; overflow-x: auto; }
  .model-item {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 7px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-elev);
  }
  .toast {
    position: fixed; right: 18px; bottom: 18px; background: var(--bg-elev); color: var(--text);
    border: 1px solid var(--accent); border-radius: 8px; padding: 9px 14px; font-size: 12.5px;
    box-shadow: 0 8px 24px rgba(0,0,0,.35); opacity: 0; pointer-events: none; transition: opacity .2s;
  }
  .toast.show { opacity: 1; }
  .banner {
    background: var(--accent-soft); border: 1px solid var(--accent); border-radius: 8px;
    padding: 9px 12px; font-size: 12.5px; color: var(--text);
  }
  .hidden { display: none !important; }
  code { background: var(--bg-soft); padding: 1px 5px; border-radius: 4px; font-size: 12px; }
</style>
</head>
<body>
<div class="shell">
  <div class="topbar">
    <div class="brand">
      <div class="logo">AGY</div>
      <div>
        <div>pi-agy-bridge 控制台</div>
        <div id="subline" style="font-size:11.5px;font-weight:400;color:var(--muted)">正在连接 Pi 会话…</div>
      </div>
    </div>
    <span id="auth-pill" class="pill">检查登录中</span>
    <span id="sse-pill" class="pill">SSE 连接中</span>
    <div class="spacer">
      <button class="btn" id="btn-refresh-quota">刷新配额</button>
      <button class="btn" id="btn-theme">切换明暗</button>
      <button class="btn danger" id="btn-shutdown" title="关闭后台 Web 服务">关闭服务</button>
    </div>
  </div>

  <div id="quota-strip" class="quota-strip"></div>

  <div class="tabs" role="tablist">
    <button class="tab-btn active" data-tab="orchestration">◈ 编排 <span id="badge-orch" class="pill">IDLE</span></button>
    <button class="tab-btn" data-tab="models">模型与编排 <span id="badge-models" class="pill">0</span></button>
    <button class="tab-btn" data-tab="features">功能与界面</button>
    <button class="tab-btn" data-tab="runtime">运行与生态</button>
  </div>

  <div id="panel-orchestration" class="tab-panel"></div>
  <div id="panel-models" class="tab-panel hidden"></div>
  <div id="panel-features" class="tab-panel hidden"></div>
  <div id="panel-runtime" class="tab-panel hidden"></div>
</div>
<div id="toast" class="toast"></div>

<script>
const TOKEN = ${safeToken};
let state = { status: null, orchestration: null, mcpTools: [], ecosystem: null, convList: "" };
let activeTab = location.hash.replace(/^#/, "") || "orchestration";
if (!["orchestration","models","features","runtime"].includes(activeTab)) activeTab = "orchestration";

function esc(s) {
  return String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}
function fmtTok(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return "—";
  if (n < 1000) return String(n);
  if (n < 1e6) return (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k";
  return (n / 1e6).toFixed(2) + "M";
}
function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + TOKEN,
      ...(opts.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
  return data;
}

async function patchConfig(patch) {
  try {
    const res = await api("/api/config", { method: "PATCH", body: JSON.stringify(patch) });
    if (state.status) state.status.config = res.config;
    toast("设置已保存并热生效");
    await refreshAll();
  } catch (e) {
    toast("保存失败: " + e.message);
  }
}

function setTab(tab) {
  activeTab = tab;
  location.hash = "#" + tab;
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("hidden", p.id !== "panel-" + tab));
  if (tab === "runtime") {
    if (state.status) void refreshAll();
    void loadRuntimeExtras();
  }
}
document.querySelectorAll(".tab-btn").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));

function renderTop() {
  const s = state.status;
  if (!s) return;
  document.getElementById("subline").textContent =
    \`agy \${s.agyVersion || "未探测"} · 传输: \${s.config.transport.toUpperCase()} · 权限: \${s.config.permissionMode} · 模型: \${s.currentModel || "未选中"}\`;
  const authPill = document.getElementById("auth-pill");
  if (!s.agyBin) {
    authPill.textContent = "未安装 agy CLI";
    authPill.className = "pill err";
  } else if (s.quota && s.quota.signedIn === false) {
    authPill.textContent = "未登录（请在终端运行 agy 登录）";
    authPill.className = "pill err";
  } else {
    authPill.textContent = "当前系统账户已就绪";
    authPill.className = "pill ok";
  }

  const strip = document.getElementById("quota-strip");
  const buckets = s.quota?.buckets || [];
  if (buckets.length === 0) {
    strip.innerHTML = s.quota?.error
      ? \`<div class="quota-card"><div class="quota-head"><span>配额状态</span><span>\${esc(s.quota.error)}</span></div></div>\`
      : "";
  } else {
    strip.innerHTML = buckets.map((b) => {
      const cls = b.remainingPercent <= 15 ? "low" : b.remainingPercent <= 40 ? "warn" : "";
      const reset = b.resetAt ? new Date(b.resetAt).toLocaleString() : "—";
      return \`<div class="quota-card">
        <div class="quota-head"><span><b>\${esc(b.family)}</b> · \${b.window === "5h" ? "5小时滚动" : "7天周额度"}</span><span><b>\${b.remainingPercent}%</b></span></div>
        <div class="bar-track"><div class="bar-fill \${cls}" style="width:\${b.remainingPercent}%"></div></div>
        <div class="quota-head"><span>重置时间</span><span>\${esc(reset)}</span></div>
      </div>\`;
    }).join("");
  }

  const orch = state.orchestration;
  const badgeOrch = document.getElementById("badge-orch");
  badgeOrch.textContent = orch?.live ? "LIVE" : "IDLE";
  badgeOrch.className = orch?.live ? "pill ok" : "pill";
  document.getElementById("badge-models").textContent = String((s.catalog || []).length);
}

function renderMdSimple(md) {
  return esc(md)
    .replace(/^### (.+)$/gm, "<h4>$1</h4>")
    .replace(/^## (.+)$/gm, "<h3>$1</h3>")
    .replace(/^# (.+)$/gm, "<h2>$1</h2>")
    .replace(/\\*\\*([^*]+)\\*\\*/g, "<b>$1</b>")
    .replace(/\`([^\`]+)\`/g, "<code>$1</code>")
    .replace(/\\n/g, "<br/>");
}

function renderOrchestration() {
  const el = document.getElementById("panel-orchestration");
  const snap = state.orchestration;
  if (state.status?.config?.showOrchestration === false) {
    el.innerHTML = \`<div class="card"><div class="row-desc">编排显示已关闭（showOrchestration = false），可在「功能与界面」重新启用。</div></div>\`;
    return;
  }
  if (!snap) {
    el.innerHTML = \`<div class="card">
      <div class="card-title">◈ 实时编排视图</div>
      <div style="color:var(--muted);line-height:1.7">本会话还没有编排数据。<br/>使用 Pi 切换到 Antigravity 的 <code>Orchestrator</code> 模型发起一轮对话后，这里将通过 SSE 实时展示双席位统计、Planner 计划、待办清单、子代理与步骤流。</div>
    </div>\`;
    return;
  }
  const used = snap.context?.used;
  const size = snap.context?.size;
  const pct = used !== undefined && size ? Math.min(100, Math.round((used / size) * 100)) : 0;

  const seatsHtml = snap.seats.length > 0
    ? snap.seats.map((s) => \`<div class="seat-card \${esc(s.role)}">
        <span class="pill \${s.role === "planner" ? "accent" : s.role === "executor" ? "ok" : ""}">\${esc(s.role)}</span>
        <b>\${esc(s.short)}</b>
        <span class="spacer" style="font-size:12px;color:var(--muted)">
          <span>\${s.calls}×</span>
          <span>ctx \${fmtTok(s.contextTokens)}\${s.cacheReadTokens !== undefined ? " (cache " + fmtTok(s.cacheReadTokens) + ")" : ""}</span>
          <span>↑\${fmtTok(s.inputTokens)} ↓\${fmtTok(s.outputTokens)}</span>
        </span>
      </div>\`).join("")
    : \`<div style="color:var(--muted)">当前为单模型会话（未触发 Orchestrator 双席位切换）。</div>\`;

  const todosHtml = snap.todos.length > 0
    ? snap.todos.map((t) => {
        const icon = t.state === "done" ? "✓" : t.state === "in_progress" ? "▶" : "○";
        const col = t.state === "done" ? "var(--green)" : t.state === "in_progress" ? "var(--accent)" : "var(--muted)";
        return \`<div style="display:flex;gap:8px;align-items:baseline;\${t.state==="done"?"color:var(--muted);text-decoration:line-through":""}"><span style="color:\${col};font-weight:700">\${icon}</span><span>\${esc(t.text)}</span></div>\`;
      }).join("")
    : \`<div style="color:var(--muted)">暂无待办条目</div>\`;

  const stepsHtml = snap.steps.length > 0
    ? snap.steps.map((st) => {
        const sc = st.seat === "planner" ? "accent" : st.seat === "executor" ? "ok" : "";
        const stIcon = st.state === "ACTIVE" ? "●" : st.state === "ERROR" || st.state === "CANCELED" ? "✗" : "✓";
        const stCol = st.state === "ACTIVE" ? "var(--amber)" : st.state === "DONE" ? "var(--green)" : "var(--red)";
        return \`<div class="step-row">
          <span style="color:\${stCol};font-weight:700">\${stIcon}</span>
          <span class="pill \${sc}">\${esc(st.seat === "unknown" ? "agy" : st.seat)}</span>
          <span class="step-brief" title="\${esc(st.brief)}">\${esc(st.brief)}</span>
        </div>\`;
      }).join("")
    : \`<div style="color:var(--muted)">暂无工具步骤</div>\`;

  const bgHtml = snap.background.length > 0
    ? snap.background.map((b) => \`<div style="margin-top:8px">
        <div style="font-size:12px;font-weight:600;margin-bottom:4px">\${esc(b.taskId)}\${b.skipped>0?\` (跳过 \${b.skipped} 行)\`:""}</div>
        <div class="log-box">\${esc(b.lines.join("\\n"))}</div>
      </div>\`).join("")
    : "";

  el.innerHTML = \`
    <div style="display:flex;flex-direction:column;gap:14px">
      <div class="card">
        <div class="card-title">
          <span>席位 & 1M 上下文</span>
          <span class="pill \${snap.live?"ok":""}">\${snap.live?"● 运行中":"○ 空闲"}\${snap.title ? " · " + esc(snap.title) : ""}</span>
        </div>
        \${seatsHtml}
        <div style="margin-top:4px">
          <div class="quota-head"><span>上下文窗口占有量</span><span>\${used !== undefined && size ? fmtTok(used) + " / " + fmtTok(size) + " (" + pct + "%)" : "等待读数"}</span></div>
          <div class="bar-track" style="margin-top:4px"><div class="bar-fill" style="width:\${pct}%;background:var(--accent)"></div></div>
        </div>
      </div>
      <div class="grid-2">
        <div class="card">
          <div class="card-title">Planner 计划</div>
          \${snap.plan ? \`<div class="plan-box">\${renderMdSimple(snap.plan.text)}</div>\` : \`<div style="color:var(--muted)">本轮暂无计划文本</div>\`}
        </div>
        <div class="card">
          <div class="card-title"><span>待办清单</span><span>\${snap.todos.filter(x=>x.state==="done").length}/\${snap.todos.length}</span></div>
          \${todosHtml}
        </div>
      </div>
      <div class="card">
        <div class="card-title"><span>步骤流</span><span>\${snap.steps.length} 条</span></div>
        <div class="step-list">\${stepsHtml}</div>
      </div>
      \${snap.subagents.length > 0 || snap.background.length > 0 ? \`<div class="card">
        <div class="card-title">子代理 & 后台任务</div>
        \${snap.subagents.map(s=>\`<div class="row"><div><b>\${esc(s.role)}</b> (\${esc(s.typeName)})</div><span class="pill \${s.running?"accent":"ok"}">\${esc(s.lastAction)}</span></div>\`).join("")}
        \${bgHtml}
      </div>\` : ""}
    </div>\`;
}

function renderModels() {
  const el = document.getElementById("panel-models");
  const s = state.status;
  if (!s) return;
  const cfg = s.config;
  const catalog = s.catalog || [];
  const roles = s.orchestratorRoles || { planner: [], executor: [] };

  const effortsFor = (modelId) => {
    const m = catalog.find((x) => x.id === modelId);
    return m?.efforts || ["low","medium","high","xhigh"];
  };

  const selectedSet = new Set(cfg.selectedModels || []);
  const hiddenSet = new Set(cfg.hiddenModels || []);
  const unrestricted = selectedSet.size === 0;

  const modelRows = catalog.map((m) => {
    const visible = (unrestricted || selectedSet.has(m.id)) && !hiddenSet.has(m.id);
    const effortTags = m.efforts.length > 0 ? m.efforts.join(" / ") : (m.id.startsWith("gemini-pro-orchestrator") ? "Orchestrator（自动沿用下方席位配置）" : "固定档位");
    return \`<div class="model-item">
      <div>
        <div><b>\${esc(m.name)}</b> <code>\${esc(m.id)}</code></div>
        <div style="font-size:11.5px;color:var(--muted)">Shift+Tab 思考档位: \${esc(effortTags)} · 上下文 \${fmtTok(m.contextWindow)}</div>
      </div>
      <label style="display:flex;align-items:center;gap:6px;cursor:pointer">
        <input type="checkbox" class="chk-model" data-id="\${esc(m.id)}" \${visible ? "checked" : ""} />
        <span>在 Pi 显示</span>
      </label>
    </div>\`;
  }).join("");

  const plannerEfforts = effortsFor(cfg.orchestratorPlannerModel || "gemini-4-neon");
  const executorEfforts = effortsFor(cfg.orchestratorExecutorModel || "gemini-4-hydrogen");

  el.innerHTML = \`
    <div style="display:flex;flex-direction:column;gap:14px">
      <div class="banner">
        💡 <b>思考强度说明：</b>普通模型直接在 Pi 中按 <code>Shift+Tab</code> 即可精确循环切换该模型支持的档位；
        <b>Orchestrator</b> 模型不在 Pi 里按 Shift+Tab，而是自动沿用下方配置的 Planner / Executor 席位模型与档位（通过 <code>--settings</code> 生效）。
      </div>

      <div class="card">
        <div class="card-title">Orchestrator 席位配置</div>
        <div class="row">
          <div class="row-meta"><div class="row-label">Planner 模型与思考强度</div><div class="row-desc">负责架构分析、拆解任务与制定计划</div></div>
          <div class="row-ctrl">
            <select id="sel-orch-planner-model">
              <option value="">自动 (agy 默认)</option>
              \${roles.planner.map((id) => \`<option value="\${esc(id)}" \${cfg.orchestratorPlannerModel===id?"selected":""}>\${esc(id)}</option>\`).join("")}
            </select>
            <select id="sel-orch-planner-effort">
              <option value="">默认</option>
              \${plannerEfforts.map((e) => \`<option value="\${esc(e)}" \${cfg.orchestratorPlannerEffort===e?"selected":""}>\${esc(e)}</option>\`).join("")}
            </select>
          </div>
        </div>
        <div class="row">
          <div class="row-meta"><div class="row-label">Executor 模型与思考强度</div><div class="row-desc">负责实际读写代码与命令执行</div></div>
          <div class="row-ctrl">
            <select id="sel-orch-executor-model">
              <option value="">自动 (agy 默认)</option>
              \${roles.executor.map((id) => \`<option value="\${esc(id)}" \${cfg.orchestratorExecutorModel===id?"selected":""}>\${esc(id)}</option>\`).join("")}
            </select>
            <select id="sel-orch-executor-effort">
              <option value="">默认</option>
              \${executorEfforts.map((e) => \`<option value="\${esc(e)}" \${cfg.orchestratorExecutorEffort===e?"selected":""}>\${esc(e)}</option>\`).join("")}
            </select>
          </div>
        </div>
        <div class="row">
          <div class="row-meta"><div class="row-label">非 Orchestrator 默认兜底思考强度</div><div class="row-desc">当会话未通过 Shift+Tab 指定时使用的默认档位</div></div>
          <div class="row-ctrl">
            <div class="seg" id="seg-default-effort">
              \${["", "low", "medium", "high", "xhigh"].map((v) => \`<button data-val="\${v}" class="\${cfg.defaultEffort===v?"active":""}">\${v || "auto"}</button>\`).join("")}
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>模型目录与可见性</span>
          <button class="btn" id="btn-refresh-models">刷新 agy models</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px">\${modelRows}</div>
      </div>
    </div>\`;

  document.getElementById("sel-orch-planner-model").onchange = (e) => patchConfig({ orchestratorPlannerModel: e.target.value });
  document.getElementById("sel-orch-planner-effort").onchange = (e) => patchConfig({ orchestratorPlannerEffort: e.target.value });
  document.getElementById("sel-orch-executor-model").onchange = (e) => patchConfig({ orchestratorExecutorModel: e.target.value });
  document.getElementById("sel-orch-executor-effort").onchange = (e) => patchConfig({ orchestratorExecutorEffort: e.target.value });
  document.querySelectorAll("#seg-default-effort button").forEach((btn) => {
    btn.onclick = () => patchConfig({ defaultEffort: btn.dataset.val });
  });
  document.getElementById("btn-refresh-models").onclick = async () => {
    try {
      await api("/api/models/refresh", { method: "POST" });
      toast("模型目录已刷新");
      await refreshAll();
    } catch (e) {
      toast("刷新失败: " + e.message);
    }
  };
  document.querySelectorAll(".chk-model").forEach((chk) => {
    chk.onchange = () => {
      const checked = Array.from(document.querySelectorAll(".chk-model")).filter((c) => c.checked).map((c) => c.dataset.id);
      const allIds = catalog.map((m) => m.id);
      const hidden = allIds.filter((id) => !checked.includes(id));
      void patchConfig({ selectedModels: [], hiddenModels: hidden });
    };
  });
}

function toggleRow(key, label, desc, val) {
  return \`<div class="row">
    <div class="row-meta"><div class="row-label">\${esc(label)}</div><div class="row-desc">\${esc(desc)}</div></div>
    <div class="row-ctrl">
      <div class="seg">
        <button data-cfg="\${key}" data-val="true" class="\${val?"active":""}">开启</button>
        <button data-cfg="\${key}" data-val="false" class="\${!val?"active":""}">关闭</button>
      </div>
    </div>
  </div>\`;
}

function renderFeatures() {
  const el = document.getElementById("panel-features");
  const s = state.status;
  if (!s) return;
  const cfg = s.config;
  const catalog = (s.catalog || []).filter((m) => !m.id.startsWith("gemini-pro-orchestrator"));

  el.innerHTML = \`
    <div style="display:flex;flex-direction:column;gap:14px">
      <div class="banner">
        🛡️ <b>保守默认 / 避免插件冲突：</b>为防止与你已安装的其他 Pi 扩展抢占命令或快捷键，<code>/atw</code>、顶级 <code>/a*</code> 快捷命令、编排全局快捷键、<code>agy_ask</code> 与反向 MCP 桥接<b>默认均关闭</b>。请在此按需启用；涉及新增/移除命令、快捷键、工具或 Provider ID 的变更，保存后需在 Pi 中执行 <code>/reload</code>。
      </div>

      <div class="card">
        <div class="card-title">/atw 旁路只读提问</div>
        \${toggleRow("btwEnabled", "启用顶级 /atw 命令（修改需 /reload）", "默认关闭以避免顶层命令冲突；未开启时仍可使用 /agy btw", cfg.btwEnabled)}
        <div class="row">
          <div class="row-meta"><div class="row-label">/atw 模型与思考强度</div><div class="row-desc">留空默认使用 Gemini 4 Hydrogen · medium</div></div>
          <div class="row-ctrl">
            <select id="sel-btw-model">
              <option value="">自动 (Gemini 4 Hydrogen)</option>
              \${catalog.map((m) => \`<option value="\${esc(m.id)}" \${cfg.btwModel===m.id?"selected":""}>\${esc(m.name)}</option>\`).join("")}
            </select>
            <select id="sel-btw-effort">
              \${["low","medium","high"].map((e) => \`<option value="\${e}" \${cfg.btwEffort===e?"selected":""}>\${e}</option>\`).join("")}
            </select>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-title">快捷斜杠命令 & 委托工具</div>
        \${toggleRow("slashCommandsEnabled", "注册顶级 /a* 快捷命令（修改需 /reload）", "默认关闭；开启后注册 /aplan /agoal /agrill /aboost /aswarm /ateamwork /aschedule /abrowser /acmd /acompact /afork /alearn", cfg.slashCommandsEnabled)}
        \${toggleRow("askTool", "启用 agy_ask 委托工具（修改需 /reload）", "默认关闭；开启后允许非 Antigravity 模型单次委托 Antigravity", cfg.askTool)}
      </div>

      <div class="card">
        <div class="card-title">界面显示与快捷键</div>
        \${toggleRow("showOrchestration", "启用 Orchestrator 编排功能", "关闭后隐藏编排视图、终端摘要条与模型选择器中的 Orchestrator 模型", cfg.showOrchestration)}
        \${toggleRow("orchestrationWidget", "终端底部显示 1 行编排摘要", "仅在使用 Orchestrator 模型时显示在编辑器上方，随时可用 /agy orch 打开浮层", cfg.orchestrationWidget)}
        <div class="row">
          <div class="row-meta"><div class="row-label">编排详情全局快捷键（修改需 /reload）</div><div class="row-desc">默认关闭以防与终端/tmux/其他扩展冲突，推荐空置或按需选用 alt+o / ctrl+shift+o</div></div>
          <div class="row-ctrl">
            <select id="sel-orch-shortcut">
              <option value="" \${!cfg.orchestrationShortcut?"selected":""}>关闭（仅用 /agy orch）</option>
              <option value="alt+o" \${cfg.orchestrationShortcut==="alt+o"?"selected":""}>alt+o</option>
              <option value="ctrl+shift+o" \${cfg.orchestrationShortcut==="ctrl+shift+o"?"selected":""}>ctrl+shift+o</option>
              \${cfg.orchestrationShortcut && !["alt+o","ctrl+shift+o"].includes(cfg.orchestrationShortcut) ? \`<option value="\${esc(cfg.orchestrationShortcut)}" selected>\${esc(cfg.orchestrationShortcut)}</option>\` : ""}
            </select>
            <input type="text" id="inp-orch-shortcut" placeholder="自定义如 alt+o (留空关闭)" value="\${esc(cfg.orchestrationShortcut || "")}" style="width:165px" />
            <button class="btn" id="btn-save-shortcut">应用</button>
          </div>
        </div>
        \${toggleRow("nativeSubagents", "显示 agy 原生子代理记录", "从下一轮起在编排面板追踪 invoke_subagent。Pi 的 subagent 由反向 MCP 工具桥控制。", cfg.nativeSubagents)}
      </div>
    </div>\`;

  el.querySelectorAll("button[data-cfg]").forEach((btn) => {
    btn.onclick = () => patchConfig({ [btn.dataset.cfg]: btn.dataset.val === "true" });
  });
  document.getElementById("sel-btw-model").onchange = (e) => patchConfig({ btwModel: e.target.value });
  document.getElementById("sel-btw-effort").onchange = (e) => patchConfig({ btwEffort: e.target.value });
  document.getElementById("sel-orch-shortcut").onchange = (e) => patchConfig({ orchestrationShortcut: e.target.value });
  document.getElementById("btn-save-shortcut").onclick = () => patchConfig({ orchestrationShortcut: document.getElementById("inp-orch-shortcut").value });
}

async function loadRuntimeExtras() {
  try {
    state.ecosystem = await api("/api/ecosystem");
    renderRuntime();
  } catch (e) {
    toast("加载运行态信息失败: " + e.message);
  }
}

function renderRuntime() {
  const el = document.getElementById("panel-runtime");
  const s = state.status;
  if (!s) return;
  const cfg = s.config;

  const toolsHtml = (state.mcpTools || []).map((t) => {
    const locked = !["exposed", "disabled"].includes(t.status);
    const checked = t.status === "exposed";
    const tag = checked && cfg.mcpBridge && cfg.enabled ? "ok" : t.status === "disabled" ? "err" : "";
    const label = {
      builtin_excluded: "默认已屏蔽 (agy 自带)",
      internal_excluded: "内部或隐藏工具",
      inactive: "当前 Pi 会话不可用",
      not_allowlisted: "未列入允许名单",
      exposed: cfg.mcpBridge && cfg.enabled ? "已选用，Antigravity 回合可用" : "启用桥接后可用",
      disabled: "已禁用",
    }[t.status];
    return \`<div class="model-item">
      <div>
        <div><code>\${esc(t.name)}</code> <span class="pill \${tag}">\${label}</span></div>
        <div style="font-size:11.5px;color:var(--muted)">\${esc((t.description || "").slice(0, 90))}</div>
      </div>
      <label style="display:flex;align-items:center;gap:6px">
        <input type="checkbox" class="chk-mcp-tool" data-name="\${esc(t.name)}" \${checked?"checked":""} \${locked?"disabled":""} />
        <span>暴露</span>
      </label>
    </div>\`;
  }).join("");

  const eco = state.ecosystem;
  const pluginsHtml = eco ? (eco.plugins.length > 0 ? eco.plugins.map((p) => \`
    <div class="model-item">
      <div><b>\${esc(p.id)}</b> \${p.version ? \`<code>v\${esc(p.version)}</code>\` : ""}</div>
      <button class="btn \${p.enabled?"":"primary"}" data-plugin-id="\${esc(p.id)}" data-enable="\${!p.enabled}">\${p.enabled ? "禁用" : "启用"}</button>
    </div>\`).join("") : \`<div style="color:var(--muted)">未检测到 agy plugin</div>\`) : \`<div style="color:var(--muted)">加载中…</div>\`;

  el.innerHTML = \`
    <div style="display:flex;flex-direction:column;gap:14px">
      <div class="card">
        <div class="card-title">执行传输与权限</div>
        <div class="row">
          <div class="row-meta"><div class="row-label">传输通道 (Transport)</div><div class="row-desc">ACP 为持久化 JSON-RPC 会话池；含 Orchestrator 席位覆盖时自动走 CLI --settings</div></div>
          <div class="row-ctrl"><div class="seg">
            <button data-cfg="transport" data-val="acp" class="\${cfg.transport==="acp"?"active":""}">acp</button>
            <button data-cfg="transport" data-val="cli" class="\${cfg.transport==="cli"?"active":""}">cli</button>
          </div></div>
        </div>
        <div class="row">
          <div class="row-meta"><div class="row-label">权限模式 (Permission Mode)</div><div class="row-desc">公开默认使用保守的 accept-edits；确认信任工作区后可切至 auto / skip，plan 为只读</div></div>
          <div class="row-ctrl"><div class="seg">
            \${["accept-edits","auto","skip","plan"].map((m) => \`<button data-cfg="permissionMode" data-val="\${m}" class="\${cfg.permissionMode===m?"active":""}">\${m}</button>\`).join("")}
          </div></div>
        </div>
        <div class="row">
          <div class="row-meta"><div class="row-label">Provider ID（修改需 /reload）</div><div class="row-desc">默认 antigravity；若与其他插件 Provider 冲突可自定义为如 agy-bridge</div></div>
          <div class="row-ctrl">
            <input type="text" id="inp-provider-id" placeholder="antigravity" value="\${esc(cfg.providerId || "antigravity")}" style="width:180px" />
          </div>
        </div>
        \${toggleRow("sandbox", "启用 OS 沙箱 (--sandbox)", "受限于 agy 上游限制，请勿与 skip 同时滥用", cfg.sandbox)}
        \${toggleRow("cloakSystemPrompt", "中立化系统提示词注入", "避免把宿主特定路径/名称直接暴露给上游提示词", cfg.cloakSystemPrompt)}
        <div class="row">
          <div class="row-meta"><div class="row-label">默认 --agent 与附加目录 (--add-dir)</div><div class="row-desc">多个目录请用逗号分隔</div></div>
          <div class="row-ctrl">
            <input type="text" id="inp-agent" placeholder="默认 agent (可空)" value="\${esc(cfg.agent)}" />
            <input type="text" id="inp-add-dirs" placeholder="附加目录 dir1,dir2" value="\${esc((cfg.addDirs||[]).join(","))}" />
            <button class="btn primary" id="btn-save-runtime">保存文本项</button>
          </div>
        </div>
        <div class="row">
          <div class="row-meta"><div class="row-label">提示词上限 / 自动压缩阈值</div><div class="row-desc">超出 promptMaxBytes 自动采用 8:2 截断并写入临时 .md</div></div>
          <div class="row-ctrl">
            <input type="number" id="inp-prompt-max" value="\${cfg.promptMaxBytes}" min="16000" max="500000" />
            <input type="text" id="inp-compact-override" placeholder="AGY_CLI_AUTO_COMPACT_OVERRIDE" value="\${esc(cfg.autoCompactOverride)}" />
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-title">反向 MCP 桥（让 agy 按需调用 Pi 生态工具，零修改 Pi 源码）</div>
        \${toggleRow("mcpBridge", "启用反向 MCP 工具桥", "默认关闭以避免将大量未知第三方工具自动暴露给 agy；开启后仅在切换至 Antigravity 模型时惰性启动", cfg.mcpBridge)}
        <div class="row">
          <div class="row-meta"><div class="row-label">内置工具过滤作用域</div><div class="row-desc">host-only 自动屏蔽 read/write/edit/bash/grep/find/ls，避免与 agy 原生工具重复</div></div>
          <div class="row-ctrl"><div class="seg">
            <button data-cfg="mcpBridgeScope" data-val="host-only" class="\${cfg.mcpBridgeScope==="host-only"?"active":""}">host-only (推荐)</button>
            <button data-cfg="mcpBridgeScope" data-val="all" class="\${cfg.mcpBridgeScope==="all"?"active":""}">all</button>
          </div></div>
        </div>
        \${toggleRow("mcpSchemaDoctor", "Schema Doctor（自动补全数组 items）", "防止第三方工具因缺少 items 触发 400 INVALID_ARGUMENT", cfg.mcpSchemaDoctor)}
        \${toggleRow("askQuestionBridge", "在 Pi 中回答 agy 原生提问", "仅用于 ACP 表单。第三方 ask_user 由上方反向 MCP 工具桥和下方工具勾选控制。", cfg.askQuestionBridge)}
        <div style="display:flex;flex-direction:column;gap:8px;margin-top:6px">\${toolsHtml}</div>
      </div>

      <div class="card">
        <div class="card-title">Antigravity 定制生态 & 对话存储</div>
        \${eco ? \`<div style="font-size:12.5px;color:var(--muted)">Skills: <b>\${eco.skills.length}</b> · Rules: <b>\${eco.rules.length}</b> · Agents: <b>\${eco.agents.length}</b> · 全局 MCP: <b>\${eco.mcpServers.length}</b></div>\` : ""}
        <div style="display:flex;flex-direction:column;gap:8px">\${pluginsHtml}</div>
        <div class="row">
          <div class="row-meta"><div class="row-label">agy 对话存储管理</div><div class="row-desc">调用官方 agy conversations 命令检查或清理历史对话库</div></div>
          <div class="row-ctrl">
            <button class="btn" id="btn-conv-list">查看列表</button>
            <button class="btn" id="btn-conv-compact">压缩</button>
            <button class="btn danger" id="btn-conv-clean">清理</button>
          </div>
        </div>
        \${state.convList ? \`<div class="log-box">\${esc(state.convList)}</div>\` : ""}
      </div>
    </div>\`;

  el.querySelectorAll("button[data-cfg]").forEach((btn) => {
    btn.onclick = () => {
      const k = btn.dataset.cfg;
      const raw = btn.dataset.val;
      const v = raw === "true" ? true : raw === "false" ? false : raw;
      void patchConfig({ [k]: v });
    };
  });
  document.getElementById("btn-save-runtime").onclick = () => {
    void patchConfig({
      providerId: document.getElementById("inp-provider-id").value,
      agent: document.getElementById("inp-agent").value,
      addDirs: document.getElementById("inp-add-dirs").value.split(",").map((s) => s.trim()).filter(Boolean),
      promptMaxBytes: Number(document.getElementById("inp-prompt-max").value) || 150000,
      autoCompactOverride: document.getElementById("inp-compact-override").value,
    });
  };
  el.querySelectorAll(".chk-mcp-tool").forEach((chk) => {
    chk.onchange = () => {
      const disabled = new Set(cfg.mcpDisabledTools || []);
      for (const c of el.querySelectorAll(".chk-mcp-tool")) {
        if (c.disabled) continue;
        if (c.checked) disabled.delete(c.dataset.name);
        else disabled.add(c.dataset.name);
      }
      void patchConfig({ mcpDisabledTools: [...disabled] });
    };
  });
  el.querySelectorAll("button[data-plugin-id]").forEach((btn) => {
    btn.onclick = async () => {
      try {
        await api("/api/ecosystem/plugin", {
          method: "POST",
          body: JSON.stringify({ id: btn.dataset.pluginId, enable: btn.dataset.enable === "true" }),
        });
        toast("插件状态已更新");
        await loadRuntimeExtras();
      } catch (e) {
        toast("操作失败: " + e.message);
      }
    };
  });
  const bindConv = (id, fn) => { const b = document.getElementById(id); if (b) b.onclick = fn; };
  bindConv("btn-conv-list", async () => {
    const r = await api("/api/conversations");
    state.convList = r.output || "(empty)";
    renderRuntime();
  });
  bindConv("btn-conv-compact", async () => {
    const r = await api("/api/conversations/action", { method: "POST", body: JSON.stringify({ action: "compact" }) });
    state.convList = r.output || "(done)";
    renderRuntime();
  });
  bindConv("btn-conv-clean", async () => {
    const r = await api("/api/conversations/action", { method: "POST", body: JSON.stringify({ action: "clean" }) });
    state.convList = r.output || "(done)";
    renderRuntime();
  });
}

function renderAll() {
  renderTop();
  renderOrchestration();
  renderModels();
  renderFeatures();
  if (activeTab === "runtime") renderRuntime();
}

let refreshId = 0;
async function refreshAll() {
  const id = ++refreshId;
  const [st, orch, mcp] = await Promise.all([
    api("/api/status"), api("/api/orchestration"), activeTab === "runtime" ? api("/api/mcp-tools") : null,
  ]);
  if (id !== refreshId) return;
  if (mcp) state.mcpTools = mcp.tools || [];
  state.status = st;
  state.orchestration = orch.orchestration ?? null;
  renderAll();
}

function connectSse() {
  const es = new EventSource("/api/events?token=" + encodeURIComponent(TOKEN));
  const pill = document.getElementById("sse-pill");
  es.onopen = () => { pill.textContent = "● SSE 实时同步"; pill.className = "pill ok"; };
  es.onerror = () => { pill.textContent = "○ SSE 重连中"; pill.className = "pill err"; };
  es.addEventListener("orchestration", (ev) => {
    try {
      state.orchestration = JSON.parse(ev.data);
      renderTop();
      renderOrchestration();
    } catch {}
  });
  es.addEventListener("config", () => { void refreshAll(); });
  es.addEventListener("status", () => { void refreshAll(); });
}

document.getElementById("btn-theme").onclick = () => {
  const cur = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", cur);
};
document.getElementById("btn-refresh-quota").onclick = async () => {
  try {
    const q = await api("/api/quota/refresh", { method: "POST" });
    if (state.status) state.status.quota = q.quota;
    renderTop();
    toast("配额已刷新");
  } catch (e) {
    toast("刷新失败: " + e.message);
  }
};
document.getElementById("btn-shutdown").onclick = async () => {
  await api("/api/shutdown", { method: "POST" }).catch(() => {});
  toast("控制台服务已关闭");
};

setInterval(() => {
  void api("/api/heartbeat", { method: "POST" }).catch(() => {});
}, 30000);

setTab(activeTab);
void refreshAll().then(connectSse);
</script>
</body>
</html>`;
}
