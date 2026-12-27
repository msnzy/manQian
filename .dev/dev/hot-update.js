#!/usr/bin/env node
/* ============================================================================
 * 漫嵌开发部署 / 热更新脚本（仅开发用，不随发布包分发）
 *
 * 项目结构（本脚本位于 漫嵌/.dev/dev/hot-update.js，开发资料统一隐藏）：
 *   漫嵌/Extension/   程序文件夹（所有功能代码与资源，含 node_modules/pinyin）
 *   漫嵌/Fonts/       外层字体库（与程序文件夹平级）
 *   漫嵌/一键安装.cmd 外层一键安装入口
 *
 * 安装结构：
 *   %APPDATA%\Adobe\CEP\extensions\漫嵌\Extension   程序
 *   %APPDATA%\Adobe\CEP\extensions\漫嵌\Fonts       外层字体库
 *   %APPDATA%\Adobe\CEP\extensions\漫嵌\CSXS\manifest.xml  CEP 顶层包装清单
 *
 * 用法：
 *   node dev/hot-update.js                一次性把 Extension 同步到 CEP 安装目录并触发热重载（默认不同步 runtime/）
 *   node dev/hot-update.js --with-runtime 同时同步自包含运行时 runtime/python（约 827MB）
 *   node dev/hot-update.js --watch        监听文件变化：保存后自动同步并触发热重载
 *   node dev/hot-update.js --dest=<目录>  指定目标程序扩展目录
 *
 * 说明：
 *   - 程序同步到 extensions\漫嵌\Extension，外层 Fonts 同步到 extensions\漫嵌\Fonts
 *     （只补充缺失字体，保留用户整理好的分组/顺序/标签）；
 *   - 热重载轮询只在程序目录存在 .hotreload-dev 标记时启用（本脚本自动写入）。
 * ========================================================================== */
"use strict";

var fs = require("fs");
var path = require("path");
var os = require("os");

var ROOT = path.resolve(__dirname, "..", "..");
var PROGRAM_ROOT = path.join(ROOT, "Extension");
var FONTS_ROOT = path.join(ROOT, "Fonts");
var APPDATA = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
var DEFAULT_DEST = path.join(APPDATA, "Adobe", "CEP", "extensions", "漫嵌", "Extension");

var MANAGED_DIRS = ["css", "js", "jsx", "ocr", "repair", "font", "icon", "CSXS", "tools", "node_modules"];
var MANAGED_FILES = ["index.html", "preview.html", "mimetype", "package.json"];
var IGNORE_NAMES = { ".DS_Store": 1, "Thumbs.db": 1, ".hotreload": 1, ".hotreload-dev": 1, "deploy.log": 1, "hot-update.pid": 1, "__pycache__": 1 };
var IGNORE_DIRS = { dev: 1, ".git": 1, "__pycache__": 1, dist: 1, tests: 1, Fonts: 1 };
var BIG_BINARY_EXT = /\.(safetensors|ttf|otf|ttc|otc|png|jpg|jpeg|webp|zip|7z|dll|pyd|exe|bin)$/i;

var args = process.argv.slice(2);
function argValue(name) {
    for (var i = 0; i < args.length; i++) {
        if (args[i].indexOf(name + "=") === 0) return args[i].slice(name.length + 1);
    }
    return "";
}
var DEST = argValue("--dest") ? path.resolve(argValue("--dest")) : DEFAULT_DEST;
var WRAPPER_ROOT = path.dirname(DEST);
var FONTS_DEST = path.join(WRAPPER_ROOT, "Fonts");
var WATCH = args.indexOf("--watch") !== -1;
var QUIET = args.indexOf("--quiet") !== -1;
var WITH_RUNTIME = args.indexOf("--with-runtime") !== -1;
if (WITH_RUNTIME) MANAGED_DIRS.push("runtime");

function log(msg) {
    if (QUIET) return;
    console.log("[" + new Date().toISOString().replace("T", " ").slice(0, 19) + "] " + msg);
}

function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
}

function collectFiles() {
    var out = [];
    function walk(base, rel) {
        var full = path.join(base, rel);
        var entries;
        try { entries = fs.readdirSync(full, { withFileTypes: true }); } catch (e) { return; }
        for (var i = 0; i < entries.length; i++) {
            var ent = entries[i];
            var name = ent.name;
            if (IGNORE_NAMES[name]) continue;
            if (ent.isDirectory()) {
                if (IGNORE_DIRS[name]) continue;
                walk(base, rel ? path.join(rel, name) : name);
            } else if (ent.isFile()) {
                out.push(rel ? path.join(rel, name) : name);
            }
        }
    }
    for (var f = 0; f < MANAGED_FILES.length; f++) {
        if (fs.existsSync(path.join(PROGRAM_ROOT, MANAGED_FILES[f]))) out.push(MANAGED_FILES[f]);
    }
    for (var d = 0; d < MANAGED_DIRS.length; d++) {
        var relDir = MANAGED_DIRS[d];
        if (fs.existsSync(path.join(PROGRAM_ROOT, relDir))) walk(PROGRAM_ROOT, relDir);
    }
    return out;
}

function listDestFiles() {
    var out = [];
    function walk(rel) {
        var full = path.join(DEST, rel);
        var entries;
        try { entries = fs.readdirSync(full, { withFileTypes: true }); } catch (e) { return; }
        for (var i = 0; i < entries.length; i++) {
            var ent = entries[i];
            var name = ent.name;
            if (IGNORE_NAMES[name]) continue;
            if (ent.isDirectory()) {
                if (IGNORE_DIRS[name]) continue;
                walk(path.join(rel, name));
            } else if (ent.isFile()) {
                out.push(path.join(rel, name));
            }
        }
    }
    for (var f = 0; f < MANAGED_FILES.length; f++) {
        if (fs.existsSync(path.join(DEST, MANAGED_FILES[f]))) out.push(MANAGED_FILES[f]);
    }
    for (var d = 0; d < MANAGED_DIRS.length; d++) {
        var relDir = MANAGED_DIRS[d];
        if (fs.existsSync(path.join(DEST, relDir))) walk(relDir);
    }
    return out;
}

function sameFile(a, b) {
    try {
        var sa = fs.statSync(a);
        var sb = fs.statSync(b);
        if (sa.size !== sb.size) return false;
        // 大二进制（模型/字体/运行时 dll 等）按大小判断，避免每次同步把数百 MB 全量读入内存比较
        if (sa.size > 1024 * 1024 && BIG_BINARY_EXT.test(a)) return true;
        return fs.readFileSync(a).equals(fs.readFileSync(b));
    } catch (e) {
        return false;
    }
}

function touchHotReload(changed) {
    var stamp = {
        stamp: String(Date.now()) + "-" + Math.random().toString(36).slice(2, 7),
        at: new Date().toISOString(),
        source: PROGRAM_ROOT,
        changed: changed || []
    };
    fs.writeFileSync(path.join(DEST, ".hotreload"), JSON.stringify(stamp), "utf8");
    // 开发标记：面板里的 js/hot-reload.js 只有看到它才会启用轮询
    try { fs.writeFileSync(path.join(DEST, ".hotreload-dev"), "1", "utf8"); } catch (eDev) { }
}

// 生成 CEP 顶层包装清单（extensions\漫嵌\CSXS\manifest.xml），入口都指向 ./Extension/...
function writeWrapperManifest() {
    if (path.basename(DEST) !== "Extension") return;
    var src = path.join(PROGRAM_ROOT, "CSXS", "manifest.xml");
    if (!fs.existsSync(src)) return;
    try {
        var text = fs.readFileSync(src, "utf8");
        text = text.replace(/(<(?:MainPath|ScriptPath)>\s*)\.\//g, "$1./Extension/");
        text = text.replace(/(<Icon\b[^>]*>\s*)\.\//g, "$1./Extension/");
        var cxs = path.join(WRAPPER_ROOT, "CSXS");
        ensureDir(cxs);
        var manifestPath = path.join(cxs, "manifest.xml");
        fs.writeFileSync(manifestPath, text, "utf8");
        if (process.platform === "win32") {
            try {
                var cp = require("child_process");
                cp.execFileSync("attrib", ["+h", manifestPath], { windowsHide: true });
                cp.execFileSync("attrib", ["+h", cxs], { windowsHide: true });
            } catch (eHide) { }
        }
    } catch (eWrap) {
        log("写入顶层包装清单失败：" + eWrap.message);
    }
}

// 收集已安装 Fonts 下的字体文件名（小写）：保留用户已整理的字体组结构，不重复复制
function collectFontBasenames(dir) {
    var out = {};
    function walk(d) {
        var entries;
        try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
        for (var i = 0; i < entries.length; i++) {
            var ent = entries[i];
            if (ent.isDirectory()) walk(path.join(d, ent.name));
            else if (ent.isFile()) out[ent.name.toLowerCase()] = true;
        }
    }
    walk(dir);
    return out;
}

// 将工作区外层 Fonts 补充到安装目录同级的 Fonts（只补缺失，不覆盖已有文件与标签 JSON）
function syncOuterFonts(forceStamp) {
    if (!fs.existsSync(FONTS_ROOT)) return [];
    var changed = [];
    try {
        ensureDir(FONTS_DEST);
        var destNames = collectFontBasenames(FONTS_DEST);
        var hasRootJson = fs.existsSync(path.join(FONTS_DEST, "Fonts.json"));
        function walk(srcDir, rel) {
            var entries;
            try { entries = fs.readdirSync(srcDir, { withFileTypes: true }); } catch (e) { return; }
            for (var i = 0; i < entries.length; i++) {
                var ent = entries[i];
                var name = ent.name;
                if (IGNORE_NAMES[name] || name === "__pycache__" || name === ".removed") continue;
                var srcFull = path.join(srcDir, name);
                var relNext = rel ? path.join(rel, name) : name;
                if (ent.isDirectory()) { walk(srcFull, relNext); continue; }
                if (!ent.isFile()) continue;
                var low = name.toLowerCase();
                var isFont = /\.(ttf|otf|ttc|otc)$/i.test(low);
                if (isFont && destNames[low]) continue;
                if (/\.json$/i.test(low) && hasRootJson) continue;
                var dstFull = path.join(FONTS_DEST, relNext);
                if (fs.existsSync(dstFull)) continue;
                try {
                    ensureDir(path.dirname(dstFull));
                    fs.copyFileSync(srcFull, dstFull);
                    destNames[low] = true;
                    changed.push("Fonts/" + relNext.replace(/\\/g, "/"));
                } catch (eCopyFont) {
                    log("复制字体失败 Fonts/" + relNext + "：" + eCopyFont.message);
                }
            }
        }
        walk(FONTS_ROOT, "");
    } catch (eFonts) {
        log("同步外层 Fonts 失败：" + eFonts.message);
    }
    return changed;
}

function syncOnce(forceStamp) {
    ensureDir(DEST);
    var files = collectFiles();
    var changed = [];

    for (var i = 0; i < files.length; i++) {
        var rel = files[i];
        var relPosix = rel.replace(/\\/g, "/");
        var src = path.join(PROGRAM_ROOT, rel);
        var dst = path.join(DEST, rel);
        if (sameFile(src, dst)) continue;
        try {
            ensureDir(path.dirname(dst));
            fs.copyFileSync(src, dst);
            changed.push(relPosix);
        } catch (eCopy) {
            log("复制失败 " + relPosix + "：" + eCopy.message);
        }
    }

    // 删除程序目录里已经不存在的旧文件（不触碰外层 Fonts）
    var destFiles = listDestFiles();
    var wanted = {};
    for (var wi = 0; wi < files.length; wi++) wanted[files[wi].replace(/\\/g, "/")] = true;
    for (var k = 0; k < destFiles.length; k++) {
        var drel = destFiles[k].replace(/\\/g, "/");
        if (!wanted[drel]) {
            try {
                fs.unlinkSync(path.join(DEST, destFiles[k]));
                changed.push("(删除) " + drel);
            } catch (eDel) {
                log("删除旧文件失败 " + drel + "：" + eDel.message);
            }
        }
    }

    writeWrapperManifest();
    var fontChanges = syncOuterFonts(forceStamp);
    if (fontChanges.length) {
        if (changed.length < 50) changed = changed.concat(fontChanges);
        else changed.push("(+ " + fontChanges.length + " 个新字体到外层 Fonts)");
    }

    if (changed.length || forceStamp) {
        touchHotReload(changed);
        if (changed.length) log("已同步 " + changed.length + " 个改动到 " + DEST + "（Fonts 同步到 " + FONTS_DEST + "），面板将自动热重载");
        else log("没有文件改动，已发送热重载信号");
    }
    return changed;
}

function fingerprint() {
    var files = collectFiles().sort();
    var parts = [];
    for (var i = 0; i < files.length; i++) {
        try {
            var st = fs.statSync(path.join(PROGRAM_ROOT, files[i]));
            parts.push(files[i] + ":" + st.size + ":" + Math.round(st.mtimeMs));
        } catch (e) { }
    }
    return parts.join("|");
}

if (WATCH) {
    log("监听程序目录：" + PROGRAM_ROOT);
    log("同步目标扩展目录：" + DEST);
    log("外层字体库目录：" + FONTS_DEST);
    syncOnce(true);
    var lastFp = fingerprint();
    setInterval(function () {
        var fp = fingerprint();
        if (fp === lastFp) return;
        lastFp = fp;
        syncOnce(true);
    }, 600);
}
else {
    syncOnce(true);
}
