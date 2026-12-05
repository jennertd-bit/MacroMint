(() => {
    const host = window.location.hostname;
    const isLocal = host === "localhost" || host === "127.0.0.1";
    const canonicalHost = "macromint.fit";

   if (!isLocal) {
         const needsHttps = host === canonicalHost && window.location.protocol !== "https:";
         const isNetlifyHost = host.endsWith("netlify.app");
         if (needsHttps || isNetlifyHost) {
                 const target = `https://${canonicalHost}${window.location.pathname}${window.location.search}${window.location.hash}`;
                 window.location.replace(target);
                 return;
         }
   }
})();

window.MACROMINT_API = window.MACROMINT_API || "https://macromint-api.onrender.com";

// ---------------------------------------------------------------------------
// Cold-start handling. The API runs on Render's free plan, which sleeps after
// ~15 idle minutes and takes 30-60s to wake. Every API call waits until
// /v1/health answers (showing a "waking up" banner if that is slow), so the
// real request is sent exactly once, to a server that is up. Only GETs are
// retried after a network error; POSTs are never resent, so a signup or save
// cannot be duplicated.
// ---------------------------------------------------------------------------
(() => {
    if (window.__macromintWakeInstalled) return;
    window.__macromintWakeInstalled = true;

    const nativeFetch = window.fetch.bind(window);
    const SHOW_BANNER_AFTER_MS = 2500;
    const HEALTH_TIMEOUT_MS = 10000;
    const GIVE_UP_AFTER_MS = 120000;
    const AWAKE_FOR_MS = 10 * 60 * 1000;
    const RETRYABLE_STATUS = new Set([502, 503, 504]);

    let lastAwakeAt = 0;
    let wakePromise = null;
    let wakeStartedAt = 0;
    let waiters = 0;
    let bannerTimer = null;

    const apiBase = () => (window.MACROMINT_API || "").replace(/\/$/, "");
    const urlOf = (input) =>
        typeof input === "string" ? input : input instanceof URL ? input.href : input && input.url ? input.url : "";

    const banner = () => {
        let el = document.getElementById("mm-wake-banner");
        if (el || !document.body) return el;
        el = document.createElement("div");
        el.id = "mm-wake-banner";
        el.setAttribute("role", "status");
        el.setAttribute("aria-live", "polite");
        el.style.cssText = [
            "position:fixed", "left:50%", "top:calc(env(safe-area-inset-top, 0px) + 12px)",
            "transform:translateX(-50%)", "z-index:2147483647", "max-width:calc(100% - 24px)",
            "padding:10px 16px", "border-radius:999px", "background:#0f172a", "color:#fff",
            "font:500 14px/1.3 system-ui,-apple-system,sans-serif", "box-shadow:0 6px 24px rgba(0,0,0,.25)",
            "display:none", "align-items:center", "gap:10px", "text-align:center",
        ].join(";");
        el.innerHTML =
            '<span style="width:14px;height:14px;flex:none;border-radius:50%;border:2px solid rgba(255,255,255,.35);border-top-color:#34d399;animation:mmspin .8s linear infinite"></span>' +
            '<span id="mm-wake-text"></span>' +
            "<style>@keyframes mmspin{to{transform:rotate(360deg)}}</style>";
        document.body.appendChild(el);
        return el;
    };

    const showBanner = (text) => {
        const el = banner();
        if (!el) return;
        el.querySelector("#mm-wake-text").textContent = text;
        el.style.display = "flex";
    };
    const hideBanner = () => {
        const el = document.getElementById("mm-wake-banner");
        if (el) el.style.display = "none";
    };

    const updateBanner = () => {
        if (!wakePromise || waiters === 0) return hideBanner();
        const elapsed = Date.now() - wakeStartedAt;
        if (elapsed < SHOW_BANNER_AFTER_MS) return hideBanner();
        showBanner(
            elapsed < 20000
                ? "Waking up the MacroMint server\u2026"
                : "Still waking up \u2014 this can take up to a minute the first time\u2026"
        );
    };

    const pingHealth = async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
        try {
            const res = await nativeFetch(`${apiBase()}/v1/health`, { cache: "no-store", signal: controller.signal });
            return res.ok;
        } catch {
            return false;
        } finally {
            clearTimeout(timer);
        }
    };

    const ensureAwake = () => {
        if (Date.now() - lastAwakeAt < AWAKE_FOR_MS) return Promise.resolve();
        if (wakePromise) return wakePromise;
        wakeStartedAt = Date.now();
        bannerTimer = setInterval(updateBanner, 500);
        wakePromise = (async () => {
            while (Date.now() - wakeStartedAt < GIVE_UP_AFTER_MS) {
                if (await pingHealth()) {
                    lastAwakeAt = Date.now();
                    return;
                }
                await new Promise((r) => setTimeout(r, 2000));
            }
            // Gave up: let the real request go through and fail with its own error.
        })().finally(() => {
            clearInterval(bannerTimer);
            wakePromise = null;
            hideBanner();
        });
        return wakePromise;
    };

    const waitForServer = async () => {
        waiters += 1;
        updateBanner();
        try {
            await ensureAwake();
        } finally {
            waiters -= 1;
            updateBanner();
        }
    };

    window.fetch = async (input, init) => {
        const base = apiBase();
        const url = urlOf(input);
        if (!base || !url.startsWith(base) || url.startsWith(`${base}/v1/health`)) {
            return nativeFetch(input, init);
        }

        await waitForServer();

        const method = ((init && init.method) || (input && input.method) || "GET").toUpperCase();
        const canRetry = method === "GET" && typeof input === "string";

        try {
            const res = await nativeFetch(input, init);
            if (RETRYABLE_STATUS.has(res.status)) {
                lastAwakeAt = 0;
                if (canRetry) {
                    await waitForServer();
                    return nativeFetch(input, init);
                }
            } else {
                lastAwakeAt = Date.now();
            }
            return res;
        } catch (error) {
            if (error && error.name === "AbortError") throw error;
            lastAwakeAt = 0;
            if (!canRetry) throw error;
            await waitForServer();
            return nativeFetch(input, init);
        }
    };

    // Start waking the server as soon as the page opens, before anyone taps a button.
    window.macromintEnsureAwake = ensureAwake;
    ensureAwake();
})();
