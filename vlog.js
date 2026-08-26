/* vlog.js -- verbose remote logging for the LOCAL poop2jb / poop2jb-test sites.
 * ===========================================================================
 * The page already beacons to `log/<line>` (p2jb.html:1010-1041), and that works
 * -- the host has 112 of those lines. Two things are missing when a run actually
 * goes wrong, and both matter:
 *
 *   1. HOT RUNS ARE QUEUED, NOT SENT.
 *      jbMarkSink() routes marks to queueEvent() whenever chainMarksQuiet is
 *      set, and the runner sets it for every `entry.hot` step (p2jb.html:1690).
 *      Queued marks are flushed later -- but a hot step is exactly the step that
 *      kills the WebProcess, and a dead process flushes nothing. So the most
 *      important window is the one guaranteed to be lost.
 *
 *   2. NOTHING SURVIVES THE CRASH.
 *      When the renderer dies the page is gone: no console, no queue, no trail.
 *      slopdev solved this with a localStorage crumb trail replayed on the next
 *      load, and the same trick applies here.
 *
 * This file adds, without touching any existing call site:
 *   - immediate (unqueued) send of every window.jb.mark, so hot steps are on the
 *     server BEFORE the step can kill the process
 *   - a localStorage crumb trail, replayed as PREV-* lines on the next load
 *   - window.onerror / unhandledrejection / visibilitychange capture
 *   - a wrap of main.js's global log(), so all ~97 UI log lines are mirrored
 *
 * OFF by default. Enable per-run with ?vlog=1, or persistently by setting
 * localStorage["p2jb:vlog"] = "1". Off, this file costs one function call per
 * mark and nothing else -- it must never change how a run behaves by default.
 */
(function () {
    "use strict";

    var ON = false;
    try {
        ON = /[?&]vlog=1/.test(location.search) ||
             localStorage.getItem("p2jb:vlog") === "1";
    } catch (e) { }
    if (/[?&]vlog=0/.test(location.search)) ON = false;

    var CRUMB = "p2jb:vlog-crumbs";
    var seq = 0;
    var dead = false;          /* set if the server stops accepting, as the page's own beacon does */

    function clean(s) {
        return String(s).replace(/[^\x20-\x7e]/g, "?").slice(0, 300);
    }

    /* Synchronous XHR on purpose: an async Image() beacon can still be in flight
     * when the process dies, which is the exact case this exists for. The page's
     * own logger already uses sync XHR for the same reason. */
    function send(line) {
        if (dead) return;
        try {
            var x = new XMLHttpRequest();
            x.open("GET", "log/" + encodeURIComponent(line), false);
            x.send();
            if (x.status && (x.status < 200 || x.status >= 300)) dead = true;
        } catch (e) { dead = true; }
    }

    function crumb(tag) {
        try {
            var p = localStorage.getItem(CRUMB) || "";
            localStorage.setItem(CRUMB, p + (p ? ">" : "") + String(tag).slice(0, 40));
        } catch (e) { }
    }

    function vlog(tag, extra) {
        if (!ON) return;
        seq++;
        send("v" + seq + "-" + clean(tag) + (extra === undefined || extra === "" ? "" : "-" + clean(extra)));
        crumb(tag);
    }
    window.__vlog = vlog;

    if (!ON) return;

    /* Replay whatever the last run left behind, then clear it. If the previous
     * run died, this is the only record of how far it got. */
    try {
        var prev = localStorage.getItem(CRUMB);
        if (prev) {
            localStorage.removeItem(CRUMB);
            var parts = prev.split(">");
            send("v0-PREV-TRAIL-steps=" + parts.length);
            send("v0-PREV-LAST=" + clean(parts.slice(-12).join("<")));
        }
    } catch (e) { }
    vlog("VLOG-ON", "verbose logging active; hot marks are sent immediately, not queued");

    /* Errors and page-death signals. */
    window.addEventListener("error", function (ev) {
        vlog("JS-ERROR", (ev && ev.message ? ev.message : "?")
            + " @" + (ev && ev.filename ? String(ev.filename).split("/").pop() : "?")
            + ":" + (ev && ev.lineno ? ev.lineno : "?"));
    });
    window.addEventListener("unhandledrejection", function (ev) {
        var r = ev && ev.reason;
        vlog("JS-REJECT", r && r.message ? r.message : String(r));
    });
    document.addEventListener("visibilitychange", function () {
        vlog("VISIBILITY", document.visibilityState);
    });
    window.addEventListener("pagehide", function () { vlog("PAGEHIDE", ""); });

    /* Mirror window.jb.mark immediately, regardless of chainMarksQuiet.
     * jbMarkSink is installed by p2jb.html's inline script, which runs after this
     * file, so wrap lazily and re-check for a while rather than racing it. */
    var wrapped = false;
    function wrapMark() {
        if (wrapped) return true;
        if (!window.jb || typeof window.jb.mark !== "function") return false;
        var orig = window.jb.mark;
        if (orig.__vlogWrapped) { wrapped = true; return true; }
        var w = function (tag, extra) {
            try { vlog(tag, extra); } catch (e) { }
            return orig.apply(this, arguments);
        };
        w.__vlogWrapped = true;
        window.jb.mark = w;
        wrapped = true;
        vlog("VLOG-HOOK", "window.jb.mark wrapped -- hot marks now reach the server before the step runs");
        return true;
    }
    if (!wrapMark()) {
        var tries = 0;
        var iv = setInterval(function () {
            if (wrapMark() || ++tries > 200) clearInterval(iv);
        }, 25);
    }

    /* Mirror main.js's global log(). main.js is a classic script, so its `log`
     * is a property of the global object and its own internal calls resolve
     * through it -- replacing it here captures all ~97 call sites. */
    var logTries = 0;
    var logIv = setInterval(function () {
        if (typeof window.log === "function" && !window.log.__vlogWrapped) {
            var ol = window.log;
            var wl = function (s, level) {
                try { vlog("UI", s); } catch (e) { }
                return ol.apply(this, arguments);
            };
            wl.__vlogWrapped = true;
            window.log = wl;
            vlog("VLOG-HOOK", "main.js log() wrapped");
            clearInterval(logIv);
        } else if (++logTries > 200) {
            clearInterval(logIv);
        }
    }, 25);
})();
