/* asset-capture.js — asset-layer companion script for the renderer.
 *
 * Hand-written companion script (same idiom as close-reading-skill-menu.js).
 * The compiled React bundle gives no cheap seam for a new button, so this file
 * owns its own DOM — but since 2026-11 the two floating entries it used to own
 * (「截取屏幕区域」 and 「引用本页教材插图」) are retired: the tutor draws its
 * own figures (```svg / ```interaction fences) and the textbook-page crop
 * pipeline (book://) is gone.  What stays is the shared kernel every asset
 * anchor depends on:
 *
 *   window.__SOCRATOPIA_ASSET_URL__   — build /api/assets/<id> URLs
 *   window.__SOCRATOPIA_ASSET_META__  — fetch asset metadata (corner badges)
 *   window.__SOCRATOPIA_ASSET_FIT__   — stamp intrinsic size onto shrunken imgs
 *   window.__SOCRATOPIA_ASSET_OPEN__  — click-to-zoom lightbox
 *   api._blobUrl / api._releaseBlob   — authenticated blob URLs for <img>
 *   api._refreshFigureContext         — profile/world/textbook scope, reused by
 *                                       selection-dock.js
 *
 * Figures therefore enter a message as markdown anchors produced by the tutor
 * (```svg -> asset://, ```interaction -> interactive://), never as user-picked
 * screen or textbook crops.
 */
(function () {
  "use strict";

  if (typeof window === "undefined" || window.__SOCRATOPIA_ASSET_CAPTURE__) return;

  var SCOPE_KEY = "socratopia_asset_scope";
  var api = { version: 2 };
  window.__SOCRATOPIA_ASSET_CAPTURE__ = api;

  var scope = null;
  var scopeInflight = null;

  // ---- scope ---------------------------------------------------------------
  // The asset route does not need a scope to READ (an `asset://` id resolves by
  // scan) but POST has to name the world, so resolve it once, lazily, from the
  // app's own APIs and remember it for the session.
  function loadStoredScope() {
    try {
      var raw = window.sessionStorage.getItem(SCOPE_KEY) || window.localStorage.getItem(SCOPE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (parsed && parsed.profileId && parsed.worldId) return parsed;
    } catch (_) {}
    return null;
  }

  function storeScope(value) {
    try {
      var raw = JSON.stringify(value);
      window.sessionStorage.setItem(SCOPE_KEY, raw);
      window.localStorage.setItem(SCOPE_KEY, raw);
    } catch (_) {}
  }

  // Retries cover the window where the app's /api fetch wrapper (auth header)
  // has not been installed yet.
  function getJSON(url) {
    var attempt = 0;
    function once() {
      return window.fetch(url, { headers: { Accept: "application/json" } }).then(function (response) {
        if ((response.status === 401 || response.status === 403) && attempt < 4) {
          attempt += 1;
          return new Promise(function (r) { setTimeout(r, 250 * attempt); }).then(once);
        }
        if (!response.ok) throw new Error("HTTP " + response.status);
        return response.json();
      });
    }
    return once();
  }

  function resolveScope(force) {
    if (scope && !force) return Promise.resolve(scope);
    if (scopeInflight) return scopeInflight;
    scopeInflight = getJSON("/api/profile").then(function (profiles) {
      var profileId = profiles && (profiles.activeProfileId ||
        (Array.isArray(profiles.profiles) && profiles.profiles[0] && profiles.profiles[0].id));
      if (!profileId) throw new Error("未找到档案");
      return getJSON("/api/world?profileId=" + encodeURIComponent(profileId)).then(function (worlds) {
        var active = worlds && worlds.active;
        var worldId = (active && (active.worldId || active.id)) ||
          (Array.isArray(worlds.worlds) && worlds.worlds[0] && worlds.worlds[0].id);
        if (!worldId) throw new Error("未找到世界");
        scope = { profileId: profileId, worldId: worldId };
        storeScope(scope);
        window.__SOCRATOPIA_ASSET_SCOPE__ = scope;
        return scope;
      });
    }).then(function (value) {
      scopeInflight = null;
      return value;
    }, function (error) {
      scopeInflight = null;
      throw error;
    });
    return scopeInflight;
  }

  // ---- shared helpers ------------------------------------------------------
  api.url = function (assetId, variant) {
    var url = "/api/assets/" + encodeURIComponent(assetId);
    var params = [];
    if (variant === "thumb") params.push("thumb=1");
    if (variant === "meta") params.push("meta=1");
    if (scope) {
      params.push("profileId=" + encodeURIComponent(scope.profileId));
      params.push("worldId=" + encodeURIComponent(scope.worldId));
    }
    return params.length ? url + "?" + params.join("&") : url;
  };
  window.__SOCRATOPIA_ASSET_URL__ = api.url;

  // Metadata (kind / page / caption) for the provenance badge.  Cached per id; the
  // record never changes because an asset id is content-addressed by creation.
  var metaCache = Object.create(null);
  api.metaCache = metaCache;
  api.meta = function (assetId, callback) {
    if (!assetId) return null;
    var hit = metaCache[assetId];
    if (hit) {
      if (callback) callback(hit);
      return hit;
    }
    if (metaCache[assetId] === null) {
      // in flight: remember the callback
      (api.metaWaiters = api.metaWaiters || Object.create(null))[assetId] =
        (api.metaWaiters[assetId] || []).concat(callback ? [callback] : []);
      return null;
    }
    metaCache[assetId] = null;
    var waiters = api.metaWaiters || (api.metaWaiters = Object.create(null));
    waiters[assetId] = callback ? [callback] : [];
    fetch(api.url(assetId, "meta"), { cache: "no-store" })
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(function (body) {
        var asset = body && body.asset ? body.asset : null;
        metaCache[assetId] = asset || {};
        (waiters[assetId] || []).forEach(function (fn) { try { fn(metaCache[assetId]); } catch (_) {} });
        waiters[assetId] = [];
      })
      .catch(function () {
        metaCache[assetId] = {};
        (waiters[assetId] || []).forEach(function (fn) { try { fn(metaCache[assetId]); } catch (_) {} });
        waiters[assetId] = [];
      });
    return null;
  };
  api.metaLabel = function (asset) {
    if (!asset || typeof asset !== "object") return "";
    if (asset.kind === "svg") return "AI 自绘";
    if (asset.kind === "screenshot") return "截图";
    if (asset.kind === "interactive") return "交互动画";
    return "插图";
  };
  window.__SOCRATOPIA_ASSET_META__ = api.meta;
  window.__SOCRATOPIA_ASSET_META_LABEL__ = api.metaLabel;

  // A figure whose source carries no intrinsic dimensions — an SVG with only a
  // `viewBox`, which is exactly what the figure guide tells the tutor to draw —
  // renders 0x0 inside the shrink-to-fit badge wrapper: Blink resolves the img's
  // `max-width:100%` against a wrapper width that is itself derived from the img, so
  // the circle collapses to zero.  The badge (absolutely positioned, `right:6`) then
  // escapes to the left of the bubble and wraps one character per line ("AI/自/绘").
  // Stamping the decoded natural size onto the element gives it a definite size, so
  // the wrapper and the badge follow the picture again.  Called from the renderer's
  // img `onLoad` and from the hydration sweep below.
  api.fitImage = function (img) {
    try {
      if (!img || !img.setAttribute || !img.naturalWidth || !img.naturalHeight) return false;
      var rect = typeof img.getBoundingClientRect === "function" ? img.getBoundingClientRect() : null;
      if (rect && rect.width > 0) return false;
      img.setAttribute("width", String(img.naturalWidth));
      img.setAttribute("height", String(img.naturalHeight));
      return true;
    } catch (_) { return false; }
  };
  window.__SOCRATOPIA_ASSET_FIT__ = api.fitImage;

  function toast(message, tone) {
    var el = document.createElement("div");
    el.setAttribute("data-socratopia-toast", "1");
    el.textContent = message;
    el.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);bottom:28px;z-index:2147483600;" +
      "padding:8px 14px;border-radius:9999px;font-size:13px;line-height:1.4;max-width:70vw;text-align:center;" +
      "color:#fff;box-shadow:0 6px 24px rgba(0,0,0,.28);pointer-events:none;opacity:0;transition:opacity .16s;" +
      "background:" + (tone === "error" ? "rgba(190,60,60,.94)" : "rgba(40,42,48,.94)");
    (document.body || document.documentElement).appendChild(el);
    requestAnimationFrame(function () { el.style.opacity = "1"; });
    setTimeout(function () {
      el.style.opacity = "0";
      setTimeout(function () { el.remove(); }, 200);
    }, tone === "error" ? 4200 : 2400);
  }
  api.toast = toast;

  // ---- authenticated image loading --------------------------------------------
  // <img src> cannot carry the capability header, so /api/assets URLs 401 when
  // used directly (P0 real-machine bug: bubbles showed the alt text instead of
  // the thumbnail).  Fetch through the app's auth-injecting window.fetch and
  // swap in a blob: URL.  Cached per URL for the session.
  var blobCache = {};
  var hydrateDebug = { sweeps: 0, found: 0, ok: 0, fail: 0, lastError: null, attempts: {} };
  window.__SOCRATOPIA_ASSET_HYDRATE_DEBUG__ = hydrateDebug;

  // Fire-and-forget breadcrumb.  The renderer console is invisible unless the app
  // runs with --enable-logging, so a bogus /api/assets/__probe id (400) doubles as
  // a channel into the server log: there the real src strings, the global's type
  // and the failure counts become readable.  Never throws, never blocks.
  var beaconed = {};
  function beacon(stage, extra) {
    try {
      if (typeof window.fetch !== "function") return;
      var parts = ["stage=" + encodeURIComponent(stage)];
      Object.keys(extra || {}).forEach(function (key) {
        var value = extra[key];
        if (value === undefined || value === null || value === "") return;
        parts.push(encodeURIComponent(key) + "=" + encodeURIComponent(String(value).slice(0, 200)));
      });
      window.fetch("/api/assets/__probe?" + parts.join("&"), { headers: { Accept: "application/json" }, cache: "no-store" })
        .then(function () {}, function () {});
    } catch (_) { /* diagnostics must never break rendering */ }
  }
  function beaconOnce(key, stage, extra) {
    if (beaconed[key]) return;
    beaconed[key] = true;
    beacon(stage, extra);
  }
  api._beacon = beacon;
  api._beaconOnce = beaconOnce;

  // `location` is a global outside the sandboxed smoke-test DOM, hence the guard.
  function pageHref() {
    try {
      if (typeof location === "undefined" || !location) return "";
      return String(location.pathname || "") + String(location.search || "");
    } catch (_) {
      return "";
    }
  }
  api._pageHref = pageHref;

  function assetIdOf(src) {
    if (!src) return "";
    if (src.indexOf("asset://") === 0) return src.slice("asset://".length).split(/[?#]/)[0];
    var match = /\/api\/assets\/([^/?#]+)/.exec(src);
    return match ? decodeURIComponent(match[1]) : "";
  }
  api._assetIdOf = assetIdOf;

  // Last resort so a failure is never a silent broken icon: a visible "打开图片"
  // link (click = lightbox, which re-fetches through the authenticated channel).
  function markFailure(img, assetUrl, reason) {
    if (!img || !img.setAttribute) return;
    img.setAttribute("data-socratopia-asset-failed", "1");
    var parent = img.parentNode;
    if (!parent || typeof parent.appendChild !== "function") return;
    var already = parent.querySelector && parent.querySelector("[data-socratopia-asset-link]");
    var id = assetIdOf(assetUrl);
    beaconOnce("fail:" + assetUrl, "blob-fail", {
      src: (img.getAttribute && img.getAttribute("src")) || "",
      url: assetUrl,
      id: id,
      err: reason || "",
    });
    if (already) return;
    var link = document.createElement("a");
    link.setAttribute("data-socratopia-asset-link", "1");
    link.href = assetUrl;
    link.textContent = "打开图片";
    link.title = reason ? "图片未能直接加载（" + reason + "）" : "图片未能直接加载";
    link.style.cssText = "display:inline-block;margin:0 6px;font-size:12px;opacity:.7;text-decoration:underline;cursor:pointer";
    link.addEventListener("click", function (event) {
      event.preventDefault();
      if (id && api.open) api.open(id);
      else if (window.open) window.open(assetUrl, "_blank");
    });
    parent.appendChild(link);
  }
  api._markFailure = markFailure;

  function blobUrl(assetUrl) {
    if (blobCache[assetUrl]) return blobCache[assetUrl];
    var promise = Promise.resolve(null);
    if (window.fetch && window.URL && typeof window.URL.createObjectURL === "function") {
      // no-store matters: an early 401 (capability not minted yet) used to be able to
      // shadow every later attempt through the HTTP cache, and the sweep would then
      // "retry" straight into the same cached failure.
      promise = window.fetch(assetUrl, { headers: { Accept: "image/*" }, cache: "no-store" }).then(function (response) {
        if (!response.ok) throw new Error("HTTP " + response.status);
        return response.blob();
      }).then(function (blob) {
        return window.URL.createObjectURL(blob);
      }).catch(function (error) {
        hydrateDebug.lastError = error ? String(error && error.message || error) : "unknown";
        // A transient failure (capability not minted yet at boot, server restart)
        // must not brick this URL for the whole session: drop the cached promise so
        // the next sweep retries instead of replaying the same rejection.
        delete blobCache[assetUrl];
        return null;
      });
    } else {
      hydrateDebug.lastError = "no fetch/createObjectURL";
    }
    blobCache[assetUrl] = promise;
    return promise;
  }
  api._blobUrl = blobUrl;

  // `blobCache` is keyed by the REQUEST url, not by the object URL it resolves to,
  // so invalidating has to start from the request url: delete that entry and revoke
  // whatever object URL it produced. Revoking only the object URL leaves the cached
  // (already revoked) URL in place, and the next viewer of that page gets it back
  // and cannot decode it.
  function releaseBlob(assetUrl) {
    if (!assetUrl) return;
    var pending = blobCache[assetUrl];
    if (!pending) return;
    delete blobCache[assetUrl];
    Promise.resolve(pending).then(function (objectUrl) {
      if (!objectUrl) return;
      try {
        window.URL.revokeObjectURL(objectUrl);
      } catch (_) {}
    }, function () {});
  }
  api._releaseBlob = releaseBlob;

  // Converts rendered asset <img> elements (markdown thumbnails) to blob URLs.
  // Accepts an explicit list so the smoke test can drive it without a real DOM.
  // Two DOM shapes must be caught:
  //   1. src="/api/assets/..."  — rendered after __SOCRATOPIA_ASSET_URL__ was installed
  //   2. src="asset://<id>"     — rendered BEFORE this script ran (React keeps the
  //      raw protocol URL; the browser cannot load it, hence the broken image)
  var lastHydrateToast = "";
  function hydrateImages(imgs) {
    var list = imgs;
    if (!list) {
      if (typeof document.querySelectorAll !== "function") return;
      list = document.querySelectorAll('img[src^="asset://"], img[src*="/api/assets/"], img[src*="page-image=1"]');
      // The asset route resolves an id without a scope, but a scope keeps the URL
      // shape identical to what the app itself emits; resolve it once, then re-sweep.
      if (!scope) {
        resolveScope().then(function () { if (scope) hydrateImages([]); }, function () {});
      }
      if (!list.length && document.querySelectorAll("img").length) {
        // Nothing matched although <img> exists: record what the DOM actually holds.
        var all = document.querySelectorAll("img");
        beaconOnce("no-asset-img:" + all.length, "no-asset-img", {
          href: pageHref(),
          imgs: all.length,
          urlGlobal: typeof window.__SOCRATOPIA_ASSET_URL__,
          sample: Array.prototype.map.call(all, function (one) { return one.getAttribute && one.getAttribute("src"); }).slice(0, 4).join(" | "),
        });
      }
    }
    var found = 0;
    Array.prototype.forEach.call(list, function (img) {
      if (!img || (img.getAttribute && img.getAttribute("data-socratopia-asset-hydrated"))) return;
      var src = img.src || (img.getAttribute && img.getAttribute("src")) || "";
      if (src.indexOf("blob:") === 0) return;
      var assetUrl = src;
      if (src.indexOf("asset://") === 0) {
        assetUrl = api.url(src.slice("asset://".length), "thumb");
      } else if (src.indexOf("/api/assets/") === -1 && src.indexOf("page-image=1") === -1) {
        return;
      }
      found += 1;
      beaconOnce("found:" + assetUrl, "sweep-found", { src: src.slice(0, 120), url: assetUrl.slice(0, 160) });
      if (img.setAttribute) img.setAttribute("data-socratopia-asset-hydrated", "1");
      blobUrl(assetUrl).then(function (objectUrl) {
        if (objectUrl) {
          // Same self-heal as the renderer's onLoad: an intrinsic-size-less SVG would
          // otherwise come back as a 0x0 <img> the moment the blob lands.
          if (typeof img.addEventListener === "function") {
            img.addEventListener("load", function () { api.fitImage(img); });
          }
          img.src = objectUrl;
          hydrateDebug.ok += 1;
        } else {
          hydrateDebug.fail += 1;
          var attempts = (hydrateDebug.attempts[assetUrl] = (hydrateDebug.attempts[assetUrl] || 0) + 1);
          // Three strikes, then leave a visible way in instead of a dead icon.
          if (attempts >= 3) markFailure(img, assetUrl, hydrateDebug.lastError);
          if (img.removeAttribute) img.removeAttribute("data-socratopia-asset-hydrated"); // retry next sweep
        }
      });
    });
    hydrateDebug.sweeps += 1;
    hydrateDebug.found += found;
    // The sweep runs every 1.2s while a chat is on screen, so a toast on every
    // newly-found image gets noisy ("图片加载: 发现2 成功2 失败0").  Off by default:
    // a real failure stays visible in place through markFailure() after three strikes.
    // Flip HYDRATE_TOAST to true when debugging hydration.
    var HYDRATE_TOAST = false;
    if (HYDRATE_TOAST && found > 0) {
      var signature = found + "/" + hydrateDebug.ok + "/" + hydrateDebug.fail + "/" + (hydrateDebug.lastError || "");
      if (signature !== lastHydrateToast) {
        lastHydrateToast = signature;
        toast("图片加载: 发现" + found + " 成功" + hydrateDebug.ok + " 失败" + hydrateDebug.fail +
          (hydrateDebug.lastError ? " (" + hydrateDebug.lastError + ")" : ""),
          hydrateDebug.fail > 0 ? "error" : undefined);
      }
    }
  }
  api._hydrateImages = hydrateImages;

  // ---- click-to-zoom -------------------------------------------------------
  var lightbox = null;
  api.open = function (assetId) {
    if (!assetId) return;
    if (!lightbox) {
      lightbox = document.createElement("div");
      lightbox.setAttribute("data-socratopia-asset-lightbox", "1");
      lightbox.style.cssText = "position:fixed;inset:0;z-index:2147483500;display:none;align-items:center;" +
        "justify-content:center;background:rgba(0,0,0,.72);cursor:zoom-out;padding:24px;box-sizing:border-box";
      var img = document.createElement("img");
      img.style.cssText = "max-width:96vw;max-height:92vh;border-radius:8px;box-shadow:0 12px 48px rgba(0,0,0,.5);background:#fff";
      lightbox.appendChild(img);
      // An intrinsic-size-less SVG opens as a 0x0 flex item without this.
      img.addEventListener("load", function () { api.fitImage(img); });
      lightbox.addEventListener("click", function () { lightbox.style.display = "none"; });
      (document.body || document.documentElement).appendChild(lightbox);
      var onKey = function (event) {
        if (event.key === "Escape" && lightbox.style.display === "flex") lightbox.style.display = "none";
      };
      document.addEventListener("keydown", onKey, true);
    }
    var target = api.url(assetId, null);
    lightbox.firstChild.alt = "asset " + assetId;
    lightbox.style.display = "flex";
    if (window.fetch && window.URL && typeof window.URL.createObjectURL === "function") {
      blobUrl(target).then(function (objectUrl) {
        lightbox.firstChild.src = objectUrl || target;
      });
    } else {
      lightbox.firstChild.src = target;
    }
  };
  window.__SOCRATOPIA_ASSET_OPEN__ = api.open;
  // ---- reading-context observation ------------------------------------------
  // A classroom session may or may not sit on a textbook, and the compiled app
  // gives no seam to read the active conversation.  Two app APIs are enough: the
  // server answers "does this world have an active textbook" (GET /api/textbook
  // -> activeTextbookId) and the app's own /api/reading-context call names the
  // conversation it is teaching.  selection-dock.js reuses the resolved scope
  // through api._refreshFigureContext(); nothing here creates a figure.
  var FIGURE_POLL_MS = 6000;
  var figureContext = null;
  var figurePolledAt = 0;
  var figurePollInflight = null;

  function queryParam(url, key) {
    var match = new RegExp("[?&]" + key + "=([^&#]*)").exec(String(url || ""));
    if (!match) return "";
    try { return decodeURIComponent(match[1]); } catch (_) { return ""; }
  }

  function observeReadingContext(input) {
    var raw = typeof input === "string" ? input : (input && input.url);
    if (!raw || raw.indexOf("/api/reading-context") === -1) return;
    var textbookId = queryParam(raw, "textbookId");
    var profileId = queryParam(raw, "profileId");
    var worldId = queryParam(raw, "worldId");
    if (!textbookId || !profileId || !worldId) return;
    figureContext = {
      profileId: profileId,
      worldId: worldId,
      textbookId: textbookId,
      conversationId: queryParam(raw, "conversationId")
    };
  }
  api._observeReadingContext = observeReadingContext;

  // The app patches window.fetch for its capability header and its own module
  // fetch goes through __SOCRATOPIA_NATIVE_FETCH__ instead, so wrap both.  The
  // marker keeps a function from being wrapped twice by the periodic re-check.
  function observedFetch(fn) {
    var wrapped = function (input, init) {
      observeReadingContext(input);
      return fn.apply(this, arguments);
    };
    wrapped.__socratopiaFigureObserver = true;
    return wrapped;
  }

  function observeFetch() {
    if (typeof window.fetch === "function" && !window.fetch.__socratopiaFigureObserver) {
      window.fetch = observedFetch(window.fetch);
    }
    if (typeof window.__SOCRATOPIA_NATIVE_FETCH__ === "function" &&
      !window.__SOCRATOPIA_NATIVE_FETCH__.__socratopiaFigureObserver) {
      window.__SOCRATOPIA_NATIVE_FETCH__ = observedFetch(window.__SOCRATOPIA_NATIVE_FETCH__);
    }
  }
  api._observeFetch = observeFetch;

  // Throttled "which textbook is this world on" refresh; never rejects, so an
  // unreachable API keeps the entry hidden instead of breaking boot.
  function refreshFigureContext(force) {
    if (figurePollInflight) return figurePollInflight;
    var now = Date.now();
    if (!force && now - figurePolledAt < FIGURE_POLL_MS) return Promise.resolve(figureContext);
    figurePolledAt = now;
    // Wrapped so a synchronous failure (no window.fetch yet) becomes a rejection
    // instead of escaping boot().
    figurePollInflight = Promise.resolve().then(function () {
      return resolveScope();
    }).then(function (resolved) {
      return getJSON("/api/textbook?profileId=" + encodeURIComponent(resolved.profileId) +
        "&worldId=" + encodeURIComponent(resolved.worldId));
    }).then(function (data) {
      var textbookId = data && typeof data.activeTextbookId === "string" ? data.activeTextbookId : "";
      if (textbookId) {
        figureContext = {
          profileId: (figureContext && figureContext.profileId) || scope.profileId,
          worldId: (figureContext && figureContext.worldId) || scope.worldId,
          textbookId: textbookId,
          conversationId: (figureContext && figureContext.conversationId) || ""
        };
      } else if (figureContext) {
        figureContext.textbookId = "";
      }
      return figureContext;
    }).catch(function () {
      return figureContext;
    }).then(function (value) {
      figurePollInflight = null;
      return value;
    }, function (error) {
      figurePollInflight = null;
      throw error;
    });
    return figurePollInflight;
  }
  api._refreshFigureContext = refreshFigureContext;

  function boot() {
    observeFetch();
    scope = loadStoredScope();
    if (scope) window.__SOCRATOPIA_ASSET_SCOPE__ = scope;
    // One breadcrumb per page load: the renderer's capability surface, so a broken
    // thumbnail can be diagnosed from the server log alone.
    beacon("boot", {
      href: pageHref(),
      urlGlobal: typeof window.__SOCRATOPIA_ASSET_URL__,
      fetch: typeof window.fetch,
      createObjectURL: typeof (window.URL && window.URL.createObjectURL),
      scope: scope ? "stored" : "none",
      imgs: typeof document.querySelectorAll === "function" ? document.querySelectorAll("img").length : -1,
    });
    hydrateImages();
    // The body may be replaced by the router; keep converting freshly rendered
    // asset thumbnails to blob URLs.
    setInterval(function () {
      observeFetch();
      hydrateImages();
    }, 2000);
  }

  // Installed before the app's async chunk can capture window.fetch: the chunk
  // may run during parsing, i.e. before DOMContentLoaded reaches boot().
  observeFetch();

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
