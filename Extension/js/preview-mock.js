/* ============================================================================
 * VS Code / 浏览器预览用的 CEP 环境模拟（只在「不在 Photoshop 里」时生效）
 *
 * - 真机：CEP 会提前注入 window.__adobe_cep__，本文件什么都不做，零影响。
 * - 预览：补齐 __adobe_cep__ / cep.fs / evalScript，方便直接看界面。
 *   不伪造任何字体或图层数据（预览环境没有真实 Photoshop，字体列表为空）。
 * - 数据用 localStorage 保存（键名 __ft_preview_fs__），刷新后设置、标签都还在。
 * ========================================================================== */
(function () {
    // 真机 CEP 里 __adobe_cep__ / cep 已由宿主注入，这里必须原样跳过，不能覆盖
    if (window.__adobe_cep__ && window.__adobe_cep__.getHostEnvironment) return;
    if (window.cep && window.cep.fs) return;
    if (window.__FT_NO_PREVIEW__) return;

    var LS_KEY = "__ft_preview_fs__";
    var ROOT = "C:/FTPreview/fontags";

    var mem = {};
    try { mem = JSON.parse(localStorage.getItem(LS_KEY) || "{}") || {}; } catch (e) { mem = {}; }
    try { localStorage.removeItem(ROOT + "/fontages.json"); } catch (e2) { }

    function saveMem() {
        try { localStorage.setItem(LS_KEY, JSON.stringify(mem)); } catch (e) { }
    }
    function norm(p) {
        return String(p === undefined || p === null ? "" : p).replace(/\\/g, "/").replace(/\/+$/, "");
    }

    // ---------- 字体列表：预览环境没有真实 Photoshop，所以不伪造任何字体 ----------
    // 只返回空列表，界面结构与交互仍然可以预览；真实字体请以 Photoshop 里的面板为准。
    function sampleFontList() {
        return { list: [] };
    }

    // ---------- cep.fs ----------
    window.cep = {
        fs: {
            readFile: function (p) {
                var k = norm(p);
                if (Object.prototype.hasOwnProperty.call(mem, k)) return { err: 0, data: mem[k] };
                return { err: 9, data: null };
            },
            writeFile: function (p, data) {
                mem[norm(p)] = String(data);
                saveMem();
                return { err: 0 };
            },
            makedir: function () { return { err: 0 }; },
            deleteFile: function (p) { delete mem[norm(p)]; saveMem(); return { err: 0 }; },
            readdir: function () { return { err: 0, data: [] }; },
            stat: function () { return { err: 0, data: { size: 0, isFile: true, isDirectory: false } }; },
            showSaveDialogEx: function () { return { err: 8, data: [] }; },   // 8 = 用户取消
            showOpenDialogEx: function () { return { err: 8, data: [] }; }
        }
    };

    // ---------- evalScript：把 PS 端几个接口做个轻量实现 ----------
    function reply(obj) { return JSON.stringify(obj); }

    function demoTextLayers() {
        return { ok: true, docName: "", layers: [] };
    }

    window.__adobe_cep__ = {
        getHostEnvironment: function () {
            return JSON.stringify({
                appName: "PHXS",
                appVersion: [25, 0, 0],
                appLocale: "zh_CN",
                appUILocale: "zh_CN",
                isAppOnline: true,
                appId: "PHXS",
                appVersionString: "25.0.0"
            });
        },
        getSystemPath: function (which) {
            if (which === "extension") return "C:/FTPreview/Extension";
            return "C:/FTPreview";       // userData
        },
        getExtensionID: function () { return "com.nullice.psex.preview"; },
        getExtensionId: function () { return "com.nullice.psex.preview"; },
        getExtensionStatus: function () { return 0; },
        getCurrentApiVersion: function () { return { major: 9, minor: 0, micro: 0 }; },
        getExtensions: function () { return []; },
        evalScript: function (script, callback) {
            var s = String(script || "");
            var result = "0";
            try {
                if (/getFontsJson\s*\(/.test(s)) {
                    result = JSON.stringify(sampleFontList());
                } else if (/getTextLayersJson\s*\(/.test(s)) {
                    result = reply(demoTextLayers());
                } else if (/ps_checkDocTextLayers\s*\(/.test(s)) {
                    // 与 jsx_main.jsx 的返回结构保持一致，预览模式下允许进入字体检测页
                    result = reply({ ok: true, reason: "", message: "", docName: "", hasTextLayer: true });
                } else if (/getCurrentTextFontInfo\s*\(/.test(s)) {
                    // 与 jsx_main.jsx 的返回结构保持一致，否则预览里点「定位当前字体」会解析失败
                    result = reply({
                        hasText: false, fontName: "", family: "", style: "",
                        postScriptName: "", layerName: "", items: [], layerCount: 0
                    });
                } else if (/ps_selectLayerById\s*\(/.test(s) || /ps_applyFontToLayer\s*\(/.test(s) ||
                    /ps_applyLayerFont\s*\(/.test(s)) {
                    result = reply({ ok: true });
                }
            } catch (e) { result = "EvalScript error: " + e; }

            if (typeof callback === "function") {
                setTimeout(function () { callback(result); }, 60);   // 模拟 PS 的异步回调
            }
            return result;
        },
        addEventListener: function () { },
        removeEventListener: function () { },
        dispatchEvent: function () { },
        openURLInDefaultBrowser: function (url) {
            try { window.open(url, "_blank"); } catch (e) { }
        },
        getNetworkPreferences: function () { return "{}"; },
        setNetworkPreferences: function () { },
        getScaleFactor: function () { return window.devicePixelRatio || 1; },
        getHostCapabilities: function () {
            return { EXTENDED_PANEL_MENU: true, EXTENDED_PANEL_ICONS: true };
        },
        resizeWindow: function () { },
        requestOpenExtension: function () { },
        installExtension: function () { },
        uninstallExtension: function () { }
    };

    window.__FT_PREVIEW__ = true;
    console.log("[漫嵌] 预览模式：已启用 CEP 模拟环境（数据保存在 localStorage）");
})();
