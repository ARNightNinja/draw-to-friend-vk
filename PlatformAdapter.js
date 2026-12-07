// VK Bridge is initialized before Defold reads the language and saved progress.
window.PlatformAdapter = (() => {
    const storageKey = "draw_to_friend_progress_v1";
    const launch = new URLSearchParams(location.search);
    let sdk, restored = "", canSave = false, pendingSave, writing = false;
    let hiddenByHost = false, ready = false, video = false, adResult = "";
    let bannerRequested = false, bannerClosed = false, nextBannerAttempt = 0;

    let hostInsets = {}, layoutRevision = 0, mobileControls = false;

    function updateInsets(insets) {
        if (!insets) return;
        const previous = hostInsets;
        hostInsets = insets;
        if (["top","right","bottom","left"].some(edge => insets[edge] !== previous[edge])) layoutRevision++;
    }

    function safeArea() {
        const style = getComputedStyle(document.getElementById("device-safe-area"));
        const rect = document.getElementById("canvas").getBoundingClientRect();
        const edge = name => Math.max(0, Number(hostInsets[name]) || 0, parseFloat(style[name]) || 0);
        // Fractions of the displayed canvas map CSS pixels to Defold units at any render scale.
        const w = Math.max(1, rect.width), h = Math.max(1, rect.height);
        return {left:edge("left")/w, right:edge("right")/w, top:edge("top")/h, bottom:edge("bottom")/h,
            cornerWidth:mobileControls ? 96/w : 0, cornerHeight:mobileControls ? 48/h : 0};
    }

    async function send(method, params, timeout = 5000) {
        let timer;
        try {
            return await Promise.race([sdk.send(method, params), new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error(method + " timed out")), timeout);
            })]);
        } finally { clearTimeout(timer); }
    }

    async function showBanner() {
        if (!sdk || !ready || hiddenByHost || document.hidden || video || bannerRequested ||
            bannerClosed || Date.now() < nextBannerAttempt) return;
        bannerRequested = true;
        nextBannerAttempt = Date.now() + 60000;
        try {
            const ad = await send("VKWebAppShowBannerAd", {
                banner_location: "bottom", layout_type: "resize",
                height_type: "compact", orientation: "horizontal", can_close: true
            });
            bannerRequested = ad.result === true;
            if (bannerRequested && ad.layout_type === "overlay") {
                // Older clients can fall back to covering the game's bottom controls.
                await send("VKWebAppHideBannerAd");
                bannerClosed = true;
            }
        } catch { bannerRequested = false; }
    }

    async function flush() {
        if (!canSave || writing || pendingSave === undefined) return;
        const value = pendingSave;
        pendingSave = undefined;
        writing = true;
        try {
            await send("VKWebAppStorageSet", {key: storageKey, value});
        } catch {
            if (pendingSave === undefined) { pendingSave = value; return; }
        } finally { writing = false; }
        if (pendingSave !== undefined) void flush();
    }

    async function init(bridge) {
        if (!bridge || !(bridge.isWebView() || (bridge.isEmbedded() && launch.has("vk_app_id")))) return;
        sdk = bridge;
        mobileControls = bridge.isWebView() || (launch.get("vk_platform") || "").startsWith("mobile_");
        layoutRevision++;
        sdk.subscribe(({detail}) => {
            if (detail.type === "VKWebAppUpdateConfig" || detail.type === "VKWebAppUpdateInsets") {
                updateInsets(detail.data?.insets);
            }
            if (detail.type === "VKWebAppViewHide") { hiddenByHost = true; void flush(); }
            if (detail.type === "VKWebAppViewRestore") { hiddenByHost = false; void showBanner(); }
            if (detail.type === "VKWebAppBannerAdClosedByUser") bannerClosed = true;
        });
        const initialInsets = hostInsets;
        try { await send("VKWebAppInit"); }
        catch { sdk = undefined; return; }
        if (mobileControls) {
            void send("VKWebAppGetConfig").then(config => {
                if (hostInsets === initialInsets) updateInsets(config.insets);
            }).catch(() => {});
        }
        try {
            const {keys} = await send("VKWebAppStorageGet", {keys: [storageKey]});
            const entry = keys.find(item => item.key === storageKey);
            if (!entry || !entry.value) { canSave = true; return; }
            if (Number.isFinite(JSON.parse(entry.value)?.savedAt)) {
                restored = entry.value;
                canSave = true;
            }
        } catch { /* Defold retains its device save when VK storage is unavailable. */ }
    }

    async function request(kind) {
        if (video || adResult) return;
        video = true;
        let earned = false;
        try {
            const params = {ad_format: kind === "rewarded" ? "reward" : "interstitial"};
            if (sdk && !hiddenByHost && !document.hidden &&
                (await send("VKWebAppCheckNativeAds", params)).result === true &&
                !hiddenByHost && !document.hidden) {
                const shown = await send("VKWebAppShowNativeAds", params, 180000);
                earned = kind === "rewarded" && shown.result === true;
            }
        } catch { /* Cancellation and no fill both complete without a reward. */ }
        finally { adResult = earned ? "yes" : "no"; video = false; }
    }

    document.addEventListener("visibilitychange", () => {
        if (document.hidden) void flush(); else void showBanner();
    });
    window.addEventListener("pagehide", flush);
    window.addEventListener("orientationchange", () => { layoutRevision++; });
    document.addEventListener("DOMContentLoaded", () => {
        if (window.ResizeObserver) {
            new ResizeObserver(() => { layoutRevision++; }).observe(document.getElementById("device-safe-area"));
        }
    });
    return {
        init, request, safeArea,
        get layoutRevision() { return layoutRevision; },
        loaded() { ready = true; void showBanner(); },
        playing(active) { if (active) void showBanner(); },
        read: () => restored,
        save(value) { pendingSave = value; void flush(); },
        language: () => launch.get("vk_language") || navigator.language || "ru",
        flags: () => hiddenByHost || document.hidden ? 1 : 0,
        result() { const value = adResult; adResult = ""; return value; }
    };
})();
