/* ============================================================================
 * 漫嵌 开发热更新（只在 Photoshop CEP 真机的扩展目录里生效）
 *
 * 配合 .dev/dev/hot-update.js --watch 使用：
 *   - watcher 监听项目目录，把改动的文件同步到 CEP 扩展目录，并写入 .hotreload；
 *   - 本脚本定时读取扩展目录里的 .hotreload，发现变化后先落盘设置再 location.reload()；
 *   - 页面重载时 main.js 会重新 evalFile(jsx_main.jsx)，所以 html / css / js / jsx
 *     修改都能在打开着的面板里自动生效，不需要重启 Photoshop；
 *   - 浏览器预览（__FT_PREVIEW__）或没有 Node 环境时自动跳过，零影响。
 * ========================================================================== */
(function (window) {
    if (window.__FT_PREVIEW__) return;
    if (!window.__adobe_cep__ || typeof window.require !== "function") return;

    var fs = null;
    try { fs = window.require("fs"); } catch (e) { fs = null; }
    if (!fs) return;

    var cs = null;
    try { cs = new CSInterface(); } catch (e2) { cs = null; }
    if (!cs || typeof cs.getSystemPath !== "function") return;

    var extDir = "";
    try {
        if (typeof window.ftProgramRoot === "function") extDir = String(window.ftProgramRoot() || "");
    } catch (eRoot) { extDir = ""; }
    if (!extDir) {
        try {
            extDir = String(cs.getSystemPath(SystemPath.EXTENSION) || "")
                .replace(/\\/g, "/").replace(/\/+$/, "");
        } catch (e3) { extDir = ""; }
    }
    if (!extDir) return;

    // 生产/普通安装不轮询：只有扩展目录存在开发标记 .hotreload-dev（.dev/dev/hot-update.js 自动写入）时才启用热重载
    try {
        if (!fs.existsSync(extDir + "/.hotreload-dev")) return;
    } catch (eGate) { return; }

    var STAMP_FILE = extDir + "/.hotreload";
    var lastStamp = readStamp();
    var pendingTimer = 0;
    var reloading = false;

    function readStamp() {
        try {
            var raw = fs.readFileSync(STAMP_FILE, "utf8");
            var o = JSON.parse(raw);
            return (o && o.stamp) ? String(o.stamp) : String(raw || "");
        } catch (e) {
            return "";
        }
    }

    function isBusy() {
        try {
            if (window.g_listDrag) return true;                 // 正在拖动字体
            if (window.g_dragSort) return true;                 // 正在拖动排序标签
            if (window.inputCPLock) return true;                // 输入法组合中
            if (window.g_ocrBusy) return true;                  // 正在 OCR 识别
            if (window.document.querySelector(".fc_menu")) return true;          // 右键菜单打开中
        } catch (e) { }
        return false;
    }

    function flushState() {
        try { if (typeof window.saveSettingsNow === "function") window.saveSettingsNow(); } catch (e) { }
        try { if (typeof window.nowSaveNow === "function") window.nowSaveNow(); } catch (e2) { }
    }

    function check() {
        if (reloading) return;
        var cur = readStamp();
        if (!cur || cur === lastStamp) return;

        // 正在操作时先缓一缓，等用户松手再刷新，避免打断拖拽 / 输入 / OCR
        if (isBusy()) {
            if (!pendingTimer) {
                pendingTimer = setTimeout(function () {
                    pendingTimer = 0;
                    check();
                }, 500);
            }
            return;
        }

        lastStamp = cur;
        reloading = true;
        console.log("[漫嵌] 检测到文件更新，正在热重载面板…");
        flushState();
        try {
            window.location.reload();
        } catch (e3) {
            reloading = false;
        }
    }

    var hotReloadTimer = setInterval(check, 700);
    try {
        window.addEventListener("beforeunload", function () {
            if (hotReloadTimer) { clearInterval(hotReloadTimer); hotReloadTimer = 0; }
            if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = 0; }
        });
    } catch (eUnload) { }
})(window);
