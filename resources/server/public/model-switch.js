/*
 * model-switch.js — 对话框上方的模型切换条
 *
 * 注入方式与 /selection-dock.js、/asset-capture.js 一致：
 * 由 index.html 里的 <script> 加载，自带早退守卫，不依赖 webpack 模块。
 *
 * 行为：
 *   GET  /api/model-switch         —— 扫描 settings.json 列出可用模型、set.json 当前模型
 *   POST /api/model-switch {model} —— 写入 set.json 的 strong/kb/weak/premium 并热重载
 *
 * 挂载点：textarea[data-testid="chat-input-textarea"] 所在的输入行（div.max-w-3xl）
 * 之前；React 重渲染把条子吞掉时由 MutationObserver 重新挂载。
 *
 * 诊断：各阶段通过 GET /api/model-switch?debug=<stage> 上报，
 * 服务器日志（socralab_debug.log）可看到渲染进程走到了哪一步。
 */
(function () {
  "use strict";

  if (typeof window === "undefined" || window.__SOCRATOPIA_MODEL_SWITCH__) return;
  window.__SOCRATOPIA_MODEL_SWITCH__ = "1";

  var BAR_ID = "socratopia-model-switch-bar";
  var state = null;      // 最近一次 GET 的结果
  var busy = false;      // POST 进行中
  var retries = 0;
  var beaconed = {};     // 每个阶段只上报一次

  function beacon(stage) {
    if (beaconed[stage]) return;
    beaconed[stage] = 1;
    try {
      fetch("/api/model-switch?debug=" + encodeURIComponent(stage)).catch(function () {
        delete beaconed[stage];
      });
    } catch (e) {}
  }
  beacon("script-loaded");

  function api(path, opts) {
    return fetch(path, opts).then(function (r) { return r.json(); });
  }

  function refresh() {
    api("/api/model-switch").then(function (d) {
      state = d;
      retries = 0;
      beacon("state-ok-models-" + (d && d.models ? d.models.length : "x"));
      render();
    }).catch(function (e) {
      beacon("state-fail-" + (e && e.message ? String(e.message).slice(0, 40) : "unknown"));
      // 鉴权令牌尚未就绪时静默重试几次
      if (retries < 10) {
        retries += 1;
        setTimeout(refresh, 2000);
      } else {
        render();
      }
    });
  }

  function findRow() {
    var ta = document.querySelector('textarea[data-testid="chat-input-textarea"]');
    if (!ta) return null;
    var row = ta.closest("div.max-w-3xl");
    if (!row) {
      beacon("closest-miss");
      row = ta.parentElement;
    }
    return row;
  }

  function ensureBar() {
    var row = findRow();
    if (!row || !row.parentNode) {
      beacon("row-missing");
      return;
    }
    beacon("row-found");
    var bar = document.getElementById(BAR_ID);
    if (bar && bar.parentNode === row.parentNode && bar.nextSibling === row) return;
    if (!bar) {
      bar = document.createElement("div");
      bar.id = BAR_ID;
    }
    row.parentNode.insertBefore(bar, row);
    render();
  }

  function pill(text, active, title) {
    var b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    if (title) b.title = title;
    b.style.cssText =
      "font-size:11px;line-height:1;padding:4px 10px;border-radius:999px;" +
      "border:1px solid " + (active ? "var(--accent-solid)" : "var(--border)") + ";" +
      "color:" + (active ? "var(--accent)" : "var(--foreground)") + ";" +
      "background:" + (active ? "var(--accent-bg)" : "transparent") + ";" +
      "cursor:pointer;white-space:nowrap;max-width:220px;overflow:hidden;" +
      "text-overflow:ellipsis;opacity:" + (busy ? "0.6" : "1") + ";";
    return b;
  }

  function render() {
    var bar = document.getElementById(BAR_ID);
    if (!bar) return;
    bar.textContent = "";
    bar.style.cssText =
      "display:flex;align-items:center;gap:6px;flex-wrap:wrap;" +
      "max-width:56rem;margin:0 auto 4px;padding:0 2px;";

    if (!state || state.ok === false || !state.models || !state.models.length) {
      if (retries >= 10) {
        // 彻底失败也要露出一点痕迹，别无声消失
        bar.style.display = "flex";
        var err = document.createElement("span");
        err.textContent = "模型切换条加载失败";
        err.style.cssText = "font-size:11px;color:#c00;opacity:0.7;";
        bar.appendChild(err);
      } else {
        bar.style.display = "none";
      }
      return;
    }
    bar.style.display = "flex";

    var label = document.createElement("span");
    label.textContent = "模型";
    label.style.cssText = "font-size:11px;color:var(--foreground);opacity:0.55;padding:0 2px;";
    bar.appendChild(label);

    var roleTip = "";
    if (state.roles) {
      roleTip = Object.keys(state.roles).map(function (k) {
        return k + ": " + state.roles[k];
      }).join(" · ");
    }

    state.models.forEach(function (m) {
      var active = state.current === m;
      var b = pill(m, active, roleTip || m);
      b.addEventListener("click", function () {
        if (busy || active) return;
        busy = true;
        render();
        api("/api/model-switch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: m })
        }).then(function (d) {
          if (d && d.state) state = d.state;
        }).catch(function () {}).then(function () {
          busy = false;
          render();
        });
      });
      bar.appendChild(b);
    });

    if (state.mixed) {
      var hint = document.createElement("span");
      hint.textContent = "分层不同，点任一项统一";
      hint.style.cssText = "font-size:11px;color:var(--foreground);opacity:0.45;";
      bar.appendChild(hint);
    }
  }

  // React 换对话/重建输入区时重新挂条
  var pending = null;
  var observer = new MutationObserver(function () {
    if (pending) return;
    pending = setTimeout(function () {
      pending = null;
      ensureBar();
    }, 300);
  });

  function start() {
    if (!document.body) {
      setTimeout(start, 200);
      return;
    }
    observer.observe(document.body, { childList: true, subtree: true });
    ensureBar();
    refresh();
    // 外部手改 settings.json 后，切回窗口时刷新一次
    window.addEventListener("focus", refresh);
  }

  start();
})();
