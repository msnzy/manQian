/* ============================================================================
 * 漫嵌：OCR 识字页（ocr）
 *
 * 负责 OCR 服务的 HTTP 调用与按需拉起、选区识别、结果卡片、编辑模式文本编辑、行选中/排序/合并、
 * 右键菜单、字体识别与报告入口、生成文字图层、快捷键与低层轮询清理。
 * 由 js/main.js 按功能拆分而来；脚本按顺序加载于 main.js 之前，仍共享全局函数/变量，
 * 保留原函数名与事件委托，兼容 CEP 11（仅 ES5 语法）。
 * ========================================================================== */

// ========== 选区 OCR：识别 Photoshop 选区里的文字（PP-OCRv6 medium） ==========
var FT_OCR_PORT = 0;     // 当前 OCR 服务端口（由 local-service.js 动态分配并持久化到 service-state.json）
var FT_REPORT_PORT = 0;  // 当前字体报告服务端口（按需动态分配）
var g_ocrServiceToken = ""; // 本地服务访问令牌（与 configDir/.service-token 持久化文件一致）
var g_ocrData = null;        // 最近一次识别结果（已合并段落）
var g_ocrBusy = false;       // 正在识别中（防重入）
var g_ocrReturn = "main";    // 从哪一页进入 OCR 页
var g_ocrOpenAt = 0;         // 刚打开 OCR 页的时间：屏蔽同一次点击穿透到「开始识别」按钮
var g_ocrSelInfo = null;     // 最近一次识别的选区信息（bounds 用于把文字生成在选区原位置）
var g_ocrGenerating = false; // 正在生成文字图层（防重入）
var g_ocrTxtMode = false;    // 是否处于 TXT 统一编辑模式
var g_ocrTxtInputTimer = 0;  // TXT 输入框输入防抖定时器（合并连续按键，避免每按一下重绘整个列表）
var g_ocrTxtGutterTimer = 0; // TXT 行号栏延迟渲染定时器（快速连点 TXT/完成 时只保留最后一次）
var g_ocrSelected = {};      // 列表中被选中的行：{ idx: true }
var g_ocrSelAnchor = -1;     // Shift 连选的起始行
var g_ocrClearConfirm = false; // 「清除」按钮已变成「确定」，等待再次点击确认
var g_ocrFontBusy = false;   // 正在右键「识别字体」（防重入）
var g_ocrReportSpawnAt = 0;  // 最近一次成功打开按需报告服务的时间（仅用于状态记录）
var g_ocrReportOpening = false; // 正在启动/切换报告页（防止连续点击打开多个浏览器标签页）
var g_ocrReportPendingRid = ""; // 打开过程中又点了其它字体的「查看详细信息」，等待切换成最新报告
var g_ocrHealth = null;      // /health 返回的设备信息（用于推理设备状态显示）
var g_ocrSessionRestored = false;
var g_ocrSessionSaveTimer = 0;
// 新增设置项默认值：g_settings 整体序列化保存，无需改动 main.js 的加载逻辑
if (typeof g_settings !== "undefined") {
    if (g_settings.ocrDevice !== "auto" && g_settings.ocrDevice !== "cpu" && g_settings.ocrDevice !== "gpu") {
        g_settings.ocrDevice = "auto";
    }
}

function ocrNodeRequire(name) {
    try { return require(name); } catch (e) { return null; }
}

function ocrExtensionRoot() {
    if (typeof window.ftProgramRoot === "function") {
        var pr = window.ftProgramRoot();
        if (pr) return pr;
    }
    return String(cs.getSystemPath(SystemPath.EXTENSION) || "")
        .replace(/\\/g, "/").replace(/\/+$/, "");
}

function ocrPythonLaunch() {
    if (window.FTLocalService && window.FTLocalService.pythonLaunch) {
        return window.FTLocalService.pythonLaunch(ocrExtensionRoot());
    }
    return {
        exe: "python",
        env: ((typeof process !== "undefined" && process.env) ? process.env : {}),
        bundled: false
    };
}

// 本地服务访问令牌：持久化在 configDir/.service-token，面板重载后继续复用，防止本机其他程序/网页直接调用服务
function ocrServiceToken() {
    if (!g_ocrServiceToken) {
        g_ocrServiceToken = (window.FTLocalService && window.FTLocalService.getToken)
            ? window.FTLocalService.getToken(getConfigDir())
            : "";
    }
    return g_ocrServiceToken;
}

function ocrSetBusy(b, keepRunIdle) {
    g_ocrBusy = !!b;
    if (!keepRunIdle) {
        $("#ocr_run").toggleClass("busy", !!b).prop("disabled", !!b).attr("aria-busy", g_ocrBusy ? "true" : "false");
    }
    $("#ocr_generate_all").prop("disabled", !!b);
    $(".ocr_line button").prop("disabled", !!b);
    ocrSyncRunButton();
    ocrSyncToolButtons();
}

// 正在进行的本地服务请求：面板卸载 / 热重载时统一 destroy，避免遗留连接与响应回调
var g_ocrActiveRequests = [];

// 本地服务的 HTTP 请求（Node http，仅访问 127.0.0.1）；port 由服务管理器动态分配，每次请求自动附带访问令牌
function ocrHttpPort(port, method, path, bodyObj, timeoutMs, cb) {
    var http = ocrNodeRequire("http");
    if (!http) { cb(new Error("当前环境不支持 HTTP 请求")); return; }
    var B = getBufferCtor();
    if (!B) { cb(new Error("当前环境不支持 Buffer")); return; }
    if (!port) { cb(new Error("本地服务尚未就绪")); return; }
    var payload = bodyObj ? new B(JSON.stringify(bodyObj), "utf8") : null;
    var headers = {};
    var token = ocrServiceToken();
    if (token) headers["X-MF-Token"] = token;
    if (payload) {
        headers["Content-Type"] = "application/json; charset=utf-8";
        headers["Content-Length"] = payload.length;
    }
    var done = false;
    var req = null;
    function removeActive() {
        if (!req) return;
        var ai = g_ocrActiveRequests.indexOf(req);
        if (ai >= 0) g_ocrActiveRequests.splice(ai, 1);
    }
    function finish(err, obj, raw, status) {
        if (done) return;
        done = true;
        removeActive();
        cb(err, obj, raw, status);
    }
    try {
        req = http.request({
            host: "127.0.0.1", port: port, path: path, method: method, headers: headers
        }, function (res) {
            var chunks = [];
            res.on("data", function (c) { chunks.push(c); });
            res.on("error", function (eRes) { finish(eRes); });
            res.on("aborted", function () { finish(new Error("响应中断")); });
            res.on("end", function () {
                var text = "";
                try { text = B.concat(chunks).toString("utf8"); } catch (eDec) { text = ""; }
                var obj = null;
                try { obj = JSON.parse(text); } catch (eP) { obj = null; }
                finish(null, obj, text, res.statusCode);
            });
        });
        g_ocrActiveRequests.push(req);
    } catch (eReq) { finish(eReq); return; }
    req.on("error", function (err) { finish(err); });
    req.on("close", function () {
        // 连接关闭后确保从活跃列表移除（正常结束 finish 已移除，这里做兜底）
        if (!done && req) {
            var ci = g_ocrActiveRequests.indexOf(req);
            if (ci >= 0) g_ocrActiveRequests.splice(ci, 1);
        }
    });
    try {
        req.setTimeout(timeoutMs || 5000, function () {
            try { req.destroy(); } catch (eD) { }
            finish(new Error("请求超时"));
        });
    } catch (eT) { }
    if (payload) req.write(payload);
    req.end();
}

function ocrHttp(method, path, bodyObj, timeoutMs, cb) {
    ocrHttpPort(FT_OCR_PORT, method, path, bodyObj, timeoutMs, cb);
}

// ---------- 推理设备（auto / cpu / gpu，与修补页一致） ----------
function ocrDeviceGet() {
    var d = (typeof g_settings !== "undefined") ? g_settings.ocrDevice : "auto";
    return (d === "cpu" || d === "gpu") ? d : "auto";
}

function ocrDeviceRender() {
    var pref = ocrDeviceGet();
    var h = g_ocrHealth;
    var gpuOk = !!(h && h.cuda_available);
    $(".page8 .ocrset_dev_seg .rp_seg_btn").each(function () {
        var d = String($(this).attr("data-device") || "auto");
        $(this).toggleClass("on", d === pref);
        if (d === "gpu") {
            $(this).prop("disabled", !!h && !gpuOk).toggleClass("is-disabled", !!h && !gpuOk);
            $(this).attr("title", gpuOk ? "使用 NVIDIA GPU（CUDA）推理，速度更快"
                : (h ? "当前运行时为 CPU 版 PyTorch（或没有可用显卡），GPU 不可用" : "正在检测 GPU…"));
        }
    });
    var $notes = $("#ocr_device_note");
    if (!$notes.length) return;
    $(".ocrset_dev_status").removeClass("ok warn");
    $notes.removeClass("ok warn");
    if (!h) { $notes.attr("title", "").text("正在检测推理设备…"); return; }
    var fullName = String(h.device_name || "CUDA");
    var shortName = fullName.replace(/^NVIDIA\s+/i, "").replace(/\s*\(.*$/, "");
    var cls = "";
    if (gpuOk) {
        if (h.device === "cuda") {
            cls = "ok";
            $notes.attr("title", "GPU · " + fullName + " · 已启用 CUDA 加速")
                .text("GPU · " + shortName + " · CUDA 加速");
        } else if (pref === "cpu") {
            $notes.attr("title", "已手动指定 CPU 推理").text("CPU · 已手动指定");
        } else {
            $notes.attr("title", "当前 CPU，下次识别将自动切换 GPU").text("CPU · 下次识别将使用 GPU");
        }
    } else {
        cls = "warn";
        $notes.attr("title", "内置运行时为 CPU 版 PyTorch，GPU 不可用")
            .text("CPU · 当前运行时不支持 GPU");
    }
    if (cls) {
        $(".ocrset_dev_status").addClass(cls);
        $notes.addClass(cls);
    }
}

function ocrDeviceNoteDevice(res) {
    if (!res || (!res.device && !res.device_pref)) return;
    if (!g_ocrHealth) g_ocrHealth = {};
    if (res.device) g_ocrHealth.device = res.device;
    if (res.device_name) g_ocrHealth.device_name = res.device_name;
    if (res.device_pref) g_ocrHealth.device_pref = res.device_pref;
    if (typeof res.cuda_available === "boolean") g_ocrHealth.cuda_available = res.cuda_available;
    ocrDeviceRender();
}

function ocrDeviceSet(pref) {
    pref = (pref === "cpu" || pref === "gpu") ? pref : "auto";
    g_settings.ocrDevice = pref;
    if (typeof saveSettingsNow === "function") saveSettingsNow();
    ocrDeviceRender();
    ensureOcrServer(function () { }, function (err) {
        if (err) { showToast("切换设备失败：" + err.message, "error"); return; }
        ocrHttp("POST", "/device", { device: pref }, 15000, function (err2, res) {
            if (err2 || !res || !res.ok) {
                showToast("切换设备失败：" + ((err2 && err2.message) || (res && res.error) || "未知错误"), "error");
                return;
            }
            ocrDeviceNoteDevice(res);
        });
    });
}

// 确保 OCR 服务可用（统一由 local-service.js 管理：动态端口、令牌、运行时快速回退）
// progress 参数保留用于兼容旧调用（不再显示任何进度文案）
function ocrServerSpec() {
    return {
        name: "ocr",
        label: "OCR",
        serviceName: "manqian-ocr",
        script: ocrExtensionRoot() + "/model/ocr/ocr_server.py",
        extensionRoot: ocrExtensionRoot(),
        configDir: getConfigDir(),
        stateKey: "ocrPort",
        logFile: "ocr-server.log",
        healthPath: "/health",
        // 需要支持 /ocr 的 crop 参数与省略号规范化（api >= 7）；旧进程不匹配会自动重启换新
        minApi: 7,
        extraEnv: { FONTAGS_OCR_DEVICE: ocrDeviceGet() },
        ready: function (obj) { return !!(obj && obj.ok && obj.ready); },
        fatal: function (obj) { return (obj && obj.error) ? String(obj.error) : ""; },
        startupTimeoutMs: 30000
    };
}

function ensureOcrServer(progress, cb) {
    if (typeof cb !== "function") cb = function () { };
    if (!window.FTLocalService || !window.FTLocalService.ensureService) {
        cb(new Error("本地服务管理器缺失（js/local-service.js 未加载）"));
        return;
    }
    var spec = ocrServerSpec();
    window.FTLocalService.ensureService(spec, function (err, res) {
        if (window.__ftAppUnloading) return;
        if (err) { cb(err); return; }
        FT_OCR_PORT = res.port;
        if (res && res.health) ocrDeviceNoteDevice(res.health);
        cb(null, res.health);
    });
}

// 后台预热 OCR 服务（进入 OCR 页时调用）
function ocrSpawnServer() {
    ensureOcrServer(function () { }, function () { });
    return true;
}

// ---------- 段落合并：把同一句话被折行 / 分列切开的碎片合成一段 ----------
// 服务端已经做了初步合并（块内用 \n 保留折行）；这里统一把折行拼成连续文字，
// 再按几何位置把仍然分开的相邻行 / 列合并成同一段，保证「一句话跨两行」只出现一条结果。
function ocrIsPunctOnlyText(text) {
    var s = String(text === undefined || text === null ? "" : text).replace(/\s+/g, "");
    if (!s) return false;
    return !/[0-9A-Za-z\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(s);
}

// 把连续的点/省略号收成一个三点省略号「…」，避免 OCR 把三点的「...」显示成六点「……」
function ocrCollapseEllipsis(text) {
    return String(text === undefined || text === null ? "" : text).replace(/(?:\.{3,}|．{3,}|…+|‥+)/g, "…");
}

function ocrJoinTextPieces(a, b, vertical) {
    a = String(a === undefined || a === null ? "" : a).replace(/^\s+|\s+$/g, "");
    b = String(b === undefined || b === null ? "" : b).replace(/^\s+|\s+$/g, "");
    if (!a) return b;
    if (!b) return a;
    if (vertical) return a + b;
    // 保留原有标点（包括英文行尾连字符），只在英文/数字之间补空格
    var ac = a.charAt(a.length - 1), bc = b.charAt(0);
    // 只在英文/数字之间补空格，中文与标点符号之间不补空格
    if (/[A-Za-z0-9]/.test(ac) && /[A-Za-z0-9]/.test(bc)) return a + " " + b;
    return a + b;
}

function ocrFlattenText(text, vertical) {
    var parts = String(text === undefined || text === null ? "" : text).split(/\r?\n/);
    var out = "";
    for (var i = 0; i < parts.length; i++) out = ocrJoinTextPieces(out, parts[i], vertical);
    return out;
}

// 保留原始折行（用于生成文字图层时按原稿行数排版，如一段话 3 行就生成 3 行）
function ocrSplitRawLines(text) {
    var parts = String(text === undefined || text === null ? "" : text).split(/\r?\n/);
    var out = [];
    for (var i = 0; i < parts.length; i++) {
        var t = parts[i].replace(/^\s+|\s+$/g, "");
        if (t) out.push(t);
    }
    return out;
}

function ocrMedianNum(arr) {
    if (!arr || !arr.length) return 0;
    var s = arr.slice(0).sort(function (x, y) { return x - y; });
    var m = Math.floor(s.length / 2);
    return (s.length % 2) ? Number(s[m]) : (Number(s[m - 1]) + Number(s[m])) / 2;
}

// 多段文字合并成一段时，字体识别结果取综合匹配度最高的那一段
function ocrPickBestFontMatch(list) {
    var best = null;
    var bestScore = -1;
    for (var i = 0; i < list.length; i++) {
        var fm = list[i];
        if (!fm || !fm.name) continue;
        var s = Number(fm.score) || 0;
        if (s > bestScore) { best = fm; bestScore = s; }
    }
    return best;
}

function ocrFinalizeParagraphs(paragraphs, res) {
    // 不重新排序：完全按 OCR 识别出来的先后顺序与每段原始行序输出，不改动文字语序
    var out = [];
    for (var j = 0; j < paragraphs.length; j++) {
        var p = paragraphs[j];
        if (!p.text) continue;
        var box = p.box || null;
        if (box) box = [Math.round(box[0]), Math.round(box[1]), Math.round(box[2]), Math.round(box[3])];
        var item = {
            text: ocrCollapseEllipsis(p.text),
            score: Number(p.score) || 0,
            vertical: !!p.vertical,
            box: box,
            fontPx: Number(p.fontPx) || 0
        };
        // 一段话原稿有多行（如 3 行）时保留原始折行，生成文字图层时按这些行排版
        if (p.lines && p.lines.length > 1) item.lineTexts = p.lines.slice(0);
        if (p.imageId) item.imageId = p.imageId;   // 对应 /ocr 缓存中的选区原图
        if (p.fontMatch && p.fontMatch.name) item.fontMatch = p.fontMatch;
        out.push(item);
    }
    var result = res || {};
    result.lines = out;
    result.count = out.length;
    return result;
}

function ocrNormalizeParagraphs(res) {
    var src = (res && res.lines) ? res.lines : [];
    var items = [];
    for (var i = 0; i < src.length; i++) {
        var ln = src[i] || {};
        var rawLines = ocrSplitRawLines(ln.text);
        var text = ocrCollapseEllipsis(ocrFlattenText(ln.text, !!ln.vertical));
        if (!text) continue;
        if (!rawLines.length) rawLines = [text];
        var box = ($.isArray(ln.box) && ln.box.length >= 4)
            ? [Number(ln.box[0]) || 0, Number(ln.box[1]) || 0, Number(ln.box[2]) || 0, Number(ln.box[3]) || 0]
            : null;
        var b = box || [0, 0, 0, 0];
        var w = Math.max(1, b[2] - b[0]);
        var h = Math.max(1, b[3] - b[1]);
        items.push({
            text: text,
            lines: rawLines,
            score: Number(ln.score) || 0,
            vertical: !!ln.vertical,
            box: box,
            fontPx: Number(ln.fontPx) || (ln.vertical ? w : h),
            imageId: String((res && res.imageId) || ln.imageId || ""),
            fontMatch: (ln.fontMatch && ln.fontMatch.name) ? ln.fontMatch : null,
            _w: w,
            _h: h,
            _idx: i
        });
        // 单独的标点碎片（如竖排中的 ？ ～ ！ —）容易被误判成横排：竖长框按竖排处理
        if (!items[items.length - 1].vertical && box && ocrIsPunctOnlyText(text) && h >= w * 1.15) {
            items[items.length - 1].vertical = true;
        }
    }
    if (items.length <= 1) return ocrFinalizeParagraphs(items, res);

    var n = items.length;
    var parent = [];
    for (i = 0; i < n; i++) parent[i] = i;
    function find(x) {
        while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
        return x;
    }
    function union(a, b) {
        var ra = find(a), rb = find(b);
        if (ra !== rb) parent[rb] = ra;
    }

    for (i = 0; i < n; i++) {
        if (!items[i].box) continue;
        for (var j = i + 1; j < n; j++) {
            if (!items[j].box) continue;
            if (!!items[i].vertical !== !!items[j].vertical) continue;
            var A = items[i], B = items[j];
            var punctOnly = ocrIsPunctOnlyText(A.text) || ocrIsPunctOnlyText(B.text);
            if (!A.vertical) {
                // 横排：上下相邻的两行，或同一行里被切开的标点碎片
                var acy = (A.box[1] + A.box[3]) / 2;
                var bcy = (B.box[1] + B.box[3]) / 2;
                var U = (acy <= bcy) ? A : B;
                var L = (acy <= bcy) ? B : A;
                var mh = Math.max(U._h, L._h);
                var vgap = L.box[1] - U.box[3];
                if (punctOnly && Math.abs(acy - bcy) <= mh * 0.65) {
                    var hgap = Math.max(0, Math.max(A.box[0], B.box[0]) - Math.min(A.box[2], B.box[2]));
                    if (hgap <= mh * 2.2) union(i, j);
                    continue;
                }
                if (vgap < -0.65 * mh || vgap > 2.0 * mh) continue;
                var xov = Math.max(0, Math.min(U.box[2], L.box[2]) - Math.max(U.box[0], L.box[0]));
                var minw = Math.max(1, Math.min(U._w, L._w));
                var cdiff = Math.abs((U.box[0] + U.box[2]) / 2 - (L.box[0] + L.box[2]) / 2);
                var ldiff = Math.abs(U.box[0] - L.box[0]);
                var aligned = (xov / minw >= 0.15) || (cdiff <= 1.6 * mh) || (ldiff <= 1.5 * mh);
                if (!aligned) continue;
                var endsSentence = /[。！？!?…‥」』）】》〉.]$/.test(U.text);
                var maxGap = endsSentence ? (1.45 * mh) : (1.95 * mh);
                if (vgap <= maxGap) union(i, j);
            } else {
                // 竖排：左右相邻的两列（从右往左读）
                var acx = (A.box[0] + A.box[2]) / 2;
                var bcx = (B.box[0] + B.box[2]) / 2;
                var R = (acx >= bcx) ? A : B;
                var Lc = (acx >= bcx) ? B : A;
                var unit = Math.max(4, (R.fontPx + Lc.fontPx) / 2 || R._w);
                // 右列在左列右边：两列之间的水平间距 = 右列左边缘 - 左列右边缘
                var gapX = R.box[0] - Lc.box[2];
                if (gapX < -0.65 * unit || gapX > (punctOnly ? 2.2 : 1.7) * unit) continue;
                var yov = Math.max(0, Math.min(R.box[3], Lc.box[3]) - Math.max(R.box[1], Lc.box[1]));
                var minh = Math.max(1, Math.min(R._h, Lc._h));
                var topDiff = Math.abs(R.box[1] - Lc.box[1]);
                if (yov / minh >= (punctOnly ? 0.12 : 0.25) || topDiff <= (punctOnly ? 2.0 : 1.6) * unit) union(i, j);
            }
        }
    }

    var groups = {};
    var groupOrder = [];
    for (i = 0; i < n; i++) {
        var root = find(i);
        if (!groups[root]) {
            groups[root] = [];
            groupOrder.push(root);
        }
        groups[root].push(items[i]);
    }
    var merged = [];
    for (var goi = 0; goi < groupOrder.length; goi++) {
        var parts = groups[groupOrder[goi]];
        // 段内也严格保持 OCR 识别出来的先后顺序，不按坐标重排
        parts.sort(function (p, q) { return p._idx - q._idx; });
        var vertical = !!parts[0].vertical;
        var text = "";
        var scoreW = 0, totalW = 0;
        var boxes = [], fpxList = [], allLines = [], fontMatches = [];
        var groupImageId = "";
        for (var k = 0; k < parts.length; k++) {
            var p = parts[k];
            if (!groupImageId && p.imageId) groupImageId = p.imageId;
            text = ocrJoinTextPieces(text, p.text, vertical);
            if (p.lines && p.lines.length) {
                for (var lpi = 0; lpi < p.lines.length; lpi++) allLines.push(p.lines[lpi]);
            } else if (p.text) {
                allLines.push(p.text);
            }
            var wlen = Math.max(1, p.text.length);
            scoreW += p.score * wlen;
            totalW += wlen;
            if (p.box) boxes.push(p.box);
            if (p.fontPx > 0) fpxList.push(p.fontPx);
            if (p.fontMatch) fontMatches.push(p.fontMatch);
        }
        var ubox = null;
        if (boxes.length) {
            ubox = [boxes[0][0], boxes[0][1], boxes[0][2], boxes[0][3]];
            for (k = 1; k < boxes.length; k++) {
                ubox[0] = Math.min(ubox[0], boxes[k][0]);
                ubox[1] = Math.min(ubox[1], boxes[k][1]);
                ubox[2] = Math.max(ubox[2], boxes[k][2]);
                ubox[3] = Math.max(ubox[3], boxes[k][3]);
            }
        }
        merged.push({
            text: ocrCollapseEllipsis(text),
            lines: allLines,
            score: totalW > 0 ? scoreW / totalW : 0,
            vertical: vertical,
            box: ubox,
            fontPx: ocrMedianNum(fpxList),
            imageId: groupImageId,
            fontMatch: ocrPickBestFontMatch(fontMatches)
        });
    }
    return ocrFinalizeParagraphs(merged, res);
}

// 内联 SVG 图标：不依赖 Font Awesome，渲染更清晰统一
var OCR_ICO_SCAN = '<svg class="ocr_svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8V6a2 2 0 0 1 2-2h2"/><path d="M16 4h2a2 2 0 0 1 2 2v2"/><path d="M20 16v2a2 2 0 0 1-2 2h-2"/><path d="M8 20H6a2 2 0 0 1-2-2v-2"/><path d="M8 9h8"/><path d="M8 12.5h5"/><path d="M8 16h8"/></svg>';
var OCR_ICO_SPIN = '<svg class="ocr_svg ocr_spin" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 3a9 9 0 1 0 9 9"/></svg>';

function ocrSyncRunButton() {
    var $run = $("#ocr_run");
    if (!$run.length) return;
    if (g_ocrBusy) {
        if (g_ocrFontBusy) {
            // 识别字体期间「开始识别」按钮保持原样，不显示忙碌样式和「识别中…」
            $run.html(OCR_ICO_SCAN + '<span>开始识别</span>');
            $run.attr("title", "识别 Photoshop 当前选区里的文字（Ctrl+Enter）：每次识别会追加到现有结果下方");
            return;
        }
        $run.html(OCR_ICO_SPIN + '<span>识别中…</span>');
        $run.attr("title", "正在识别 Photoshop 选区里的文字，请稍候");
        return;
    }
    // 固定显示「开始识别」：每次识别都会把新内容追加到现有结果下方
    $run.html(OCR_ICO_SCAN + '<span>开始识别</span>');
    $run.attr("title", "识别 Photoshop 当前选区里的文字（Ctrl+Enter）：每次识别会追加到现有结果下方");
}

// 编辑模式统一文本编辑框：停靠在右下角，每行一段、带序号（1、2、3…），可统一编辑所有文字
function ocrResizeTextbox() {
    // 高度由 CSS 控制（右下角抽屉式长框），无需按内容调整
}


// TXT 模式：不带序号的纯文本，每行一段

// 取一段话的原始各行（一段话可能是多行，如 3 行）
function ocrParagraphLines(ln) {
    if (!ln) return [];
    var arr = [];
    if (ln.lineTexts && ln.lineTexts.length) {
        for (var i = 0; i < ln.lineTexts.length; i++) {
            arr.push(String(ln.lineTexts[i] === undefined || ln.lineTexts[i] === null ? "" : ln.lineTexts[i]));
        }
        return arr;
    }
    var t = String(ln.text === undefined || ln.text === null ? "" : ln.text);
    return t.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
}

// 编辑模式文本：段内多行连续排列，不同段话之间空一行（空行是分段标记）；多个空行退出后自动合并成一个
function ocrFormatTxtEditor(lines) {
    if (!lines || !lines.length) return "";
    var out = [];
    for (var i = 0; i < lines.length; i++) {
        var segs = ocrParagraphLines(lines[i]);
        if (!segs.length) segs = [""];
        out.push(segs.join("\n"));
    }
    return out.join("\n\n");
}

// 解析编辑框文本：空行分段；没有空行隔开的多行属于同一段话
function ocrParseTxtEditor(raw) {
    var src = String(raw === undefined || raw === null ? "" : raw).replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    var blocks = [];
    var cur = [];
    for (var i = 0; i < src.length; i++) {
        var line = String(src[i]).replace(/^\s+|\s+$/g, "");
        if (!line) {
            if (cur.length) { blocks.push(cur); cur = []; }
            continue;
        }
        cur.push(line);
    }
    if (cur.length) blocks.push(cur);
    return blocks;
}

// ---------- TXT 编辑器行号栏（固定不可选中，随滚动同步） ----------
var g_ocrTxtMirror = null;

function ocrTxtMirrorEnsure() {
    if (g_ocrTxtMirror && document.body.contains(g_ocrTxtMirror)) return;
    var el = document.createElement("div");
    el.id = "ocr_txt_mirror";
    el.style.cssText = "position:absolute;left:-9999px;top:0;visibility:hidden;white-space:pre-wrap;word-break:break-word;box-sizing:border-box;padding:0;margin:0;";
    document.body.appendChild(el);
    g_ocrTxtMirror = el;
}

function ocrSyncTxtGutterScroll() {
    var ta = $("#ocr_textbox")[0];
    var inner = $("#ocr_txt_gutter_inner")[0];
    if (!ta || !inner) return;
    var top = ta.scrollTop || 0;
    inner.style.webkitTransform = "translateY(" + (-top) + "px)";
    inner.style.transform = "translateY(" + (-top) + "px)";
}

function ocrRenderTxtGutter() {
    var $ta = $("#ocr_textbox");
    var $inner = $("#ocr_txt_gutter_inner");
    if (!$ta.length || !$inner.length) return;
    var ta = $ta[0];
    ocrTxtMirrorEnsure();
    var mirror = g_ocrTxtMirror;
    var cs = window.getComputedStyle(ta);
    var padL = parseFloat(cs.paddingLeft) || 0;
    var padR = parseFloat(cs.paddingRight) || 0;
    var w = ta.clientWidth - padL - padR;
    if (ta.offsetParent === null || !(w > 0)) w = 280;
    mirror.style.width = Math.max(40, w) + "px";
    mirror.style.fontFamily = cs.fontFamily;
    mirror.style.fontSize = cs.fontSize;
    mirror.style.fontWeight = cs.fontWeight;
    mirror.style.letterSpacing = cs.letterSpacing;
    mirror.style.lineHeight = cs.lineHeight;
    var lh = parseFloat(cs.lineHeight) || 22;
    var fontSize = parseFloat(cs.fontSize) || 14;
    var availW = Math.max(40, w);
    var raw = String(ta.value || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    var lines = raw.split("\n");
    var html = [];
    var num = 0;
    for (var i = 0; i < lines.length; i++) {
        var t = lines[i];
        var h = lh;
        if (t !== "") {
            // 先按字符宽度估算：明显放得下的单行不需要写 mirror 再读 offsetHeight，
            // 否则每一行都会强制浏览器同步重排，长文本时光标移动都会卡。
            var estW = 0;
            for (var ci = 0; ci < t.length; ci++) {
                estW += t.charCodeAt(ci) > 0x2E7F ? 1.0 : 0.58;
            }
            if (estW * fontSize > availW * 0.9) {
                mirror.textContent = t;
                var mh = mirror.offsetHeight;
                if (mh > 0 && mh >= lh) h = mh;
            }
        }
        // 每一行都编号（包括刚插入的空行）：在 2 和 3 之间换行立即变成 1、2、3、4
        num++;
        html.push('<div class="ocr_txt_ln" style="height:' + h + 'px;">' + num + '</div>');
    }
    $inner.html(html.join(""));
    ocrSyncTxtGutterScroll();
}


function ocrUpdateTextboxFromLines() {
    var lines = (g_ocrData && g_ocrData.lines) ? g_ocrData.lines : [];
    $("#ocr_textbox").val(ocrFormatTxtEditor(lines));
}

function ocrSyncToolButtons() {
    var lines = (g_ocrData && g_ocrData.lines) ? g_ocrData.lines : [];
    var hasLines = lines.length > 0;
    var hasText = g_ocrTxtMode ? !!String($("#ocr_textbox").val() || "").replace(/\s+/g, "") : hasLines;
    if (!hasLines && !g_ocrTxtMode) {
        try { ocrResetClearConfirm(); } catch (eClr) { }
    }
    $("#ocr_select_all").prop("disabled", !hasText);
    $("#ocr_clear").prop("disabled", !hasText || !!g_ocrBusy);
    $("#ocr_generate_all").prop("disabled", !!g_ocrBusy || !hasText);
    // 空态时不允许切入空白 TXT 编辑器；已经在 TXT 模式时保留「完成」按钮以便返回
    $("#ocr_txt_toggle").prop("disabled", !hasText && !g_ocrTxtMode);
    $("#ocr_empty_state").toggleClass("hide", hasLines);
}

// ---------- OCR 会话按文档持久化（避免中途关面板丢失未生成的识别文本） ----------
function ocrNodeFs() {
    try { return (typeof require === "function") ? require("fs") : null; } catch (e) { return null; }
}

function ocrSessionFilePath() {
    var dir = (typeof getConfigDir === "function") ? getConfigDir() : "";
    return dir ? String(dir).replace(/\\/g, "/") + "/ocr-session.json" : "";
}

function ocrSessionScheduleSave() {
    if (g_ocrSessionSaveTimer) clearTimeout(g_ocrSessionSaveTimer);
    g_ocrSessionSaveTimer = setTimeout(function () {
        g_ocrSessionSaveTimer = 0;
        ocrSessionSaveNow();
    }, 400);
}

function ocrSessionSaveNow() {
    var fs = ocrNodeFs();
    var path = ocrSessionFilePath();
    if (!fs || !path) return;
    var writeNow = function (key) {
        try {
            if (!g_ocrData || !g_ocrData.lines || !g_ocrData.lines.length) {
                try { fs.unlinkSync(path); } catch (eU) { }
                return;
            }
            var obj = { key: String(key || ""), savedAt: Date.now(), selInfo: g_ocrSelInfo, data: g_ocrData };
            var tmp = path + ".tmp";
            fs.writeFileSync(tmp, JSON.stringify(obj), "utf8");
            fs.renameSync(tmp, path);
        } catch (e) { }
    };
    try {
        if (typeof cs !== "undefined" && cs && typeof cs.evalScript === "function") {
            cs.evalScript("ps_getDocSignature()", function (sig) { writeNow(sig); });
        } else writeNow("");
    } catch (eCs) { writeNow(""); }
}

function ocrSessionRestoreAsync() {
    if (g_ocrSessionRestored) return;
    g_ocrSessionRestored = true;
    var fs = ocrNodeFs();
    var path = ocrSessionFilePath();
    if (!fs || !path || typeof cs === "undefined" || !cs || typeof cs.evalScript !== "function") return;
    try {
        cs.evalScript("ps_getDocSignature()", function (sig) {
            var raw = "";
            try { raw = fs.readFileSync(path, "utf8"); } catch (e) { return; }
            var obj = null;
            try { obj = JSON.parse(raw); } catch (e2) { return; }
            if (!obj || !obj.data || !obj.data.lines || !obj.data.lines.length) return;
            if (String(obj.key || "") !== String(sig || "")) return;
            g_ocrSelInfo = obj.selInfo || null;
            renderOcrResults(obj.data);
        });
    } catch (e) { }
}

// 编辑模式：普通模式是模块列表，点「编辑」才切换到统一文本编辑框（空行分段，每行都有编号）
function ocrSetTxtMode(on) {
    on = !!on;
    if (on === g_ocrTxtMode) return;
    // 退出前先取消尚未执行的防抖同步，下面的 ocrSyncFromTextbox 会读取最新内容
    if (g_ocrTxtInputTimer) { clearTimeout(g_ocrTxtInputTimer); g_ocrTxtInputTimer = 0; }
    if (g_ocrTxtGutterTimer) { clearTimeout(g_ocrTxtGutterTimer); g_ocrTxtGutterTimer = 0; }
    if (!on) {
        ocrSyncFromTextbox();
        g_ocrTxtMode = false;
        ocrUpdateTextboxFromLines();
    } else {
        g_ocrTxtMode = true;
        ocrUpdateTextboxFromLines();
    }
    $("#ocr_doc").toggleClass("txt-mode", g_ocrTxtMode);
    $("#ocr_result").toggleClass("hide", g_ocrTxtMode);
    $("#ocr_txt_editor").toggleClass("hide", !g_ocrTxtMode);
    $("#ocr_doc_title").text(g_ocrTxtMode ? "编辑文本面板" : "识别文本面板");
    // 右下角按钮：编辑 / 完成（图标随状态切换）
    $("#ocr_txt_toggle").toggleClass("on", g_ocrTxtMode);
    $("#ocr_txt_toggle").find("span:last").text(g_ocrTxtMode ? "完成" : "编辑");
    $("#ocr_txt_toggle .ocr_txt_ico_doc").toggleClass("hide", g_ocrTxtMode);
    $("#ocr_txt_toggle .ocr_txt_ico_done").toggleClass("hide", !g_ocrTxtMode);
    // 左下角按钮：普通模式「生成图层」，TXT 模式变为「保存 TXT」
    $("#ocr_generate_all").toggleClass("ocr_save_txt", g_ocrTxtMode);
    $("#ocr_generate_all").find("span:last").text(g_ocrTxtMode ? "保存 TXT" : "生成图层");
    $("#ocr_generate_all").attr("title", g_ocrTxtMode
        ? "把当前 TXT 文本保存到电脑（可选择保存位置）"
        : "把文稿里的文字生成到 Photoshop 图层面板");
    $("#ocr_generate_all .ocr_gen_ico").toggleClass("hide", g_ocrTxtMode);
    $("#ocr_generate_all .ocr_save_ico").toggleClass("hide", !g_ocrTxtMode);
    ocrSyncToolButtons();
    if (g_ocrTxtMode) {
        // 等布局完成后再按实际宽度渲染行号，保证换行也对得齐；
        // 用可取消的定时器，快速连点 编辑 / 完成 时不会堆叠多次行号渲染
        if (g_ocrTxtGutterTimer) clearTimeout(g_ocrTxtGutterTimer);
        g_ocrTxtGutterTimer = setTimeout(function () {
            g_ocrTxtGutterTimer = 0;
            try {
                if (!g_ocrTxtMode) return;
                ocrRenderTxtGutter();
                $("#ocr_textbox").scrollTop(0);
                ocrSyncTxtGutterScroll();
                $("#ocr_textbox").focus();
            } catch (eG) { }
        }, 0);
    }
}

// TXT 模式下保存文本：调用 JSX 保存到原文档目录（已存在同名文件时二次确认，不静默覆盖）
function ocrSaveTxtFile() {
    var txt = String($("#ocr_textbox").val() || "");
    if (!txt.replace(/\s+/g, "")) { showToast("没有可保存的文本", "warn"); return; }
    function doSave(overwrite) {
        var payload = { text: txt, baseName: "识别文本" };
        if (overwrite) payload.overwrite = true;
        cs.evalScript(ftJsxJsonExpr("ps_ocrSaveTxtFile", payload), function (r) {
            var obj = null;
            try { obj = JSON.parse(String(r === undefined || r === null ? "" : r)); } catch (e) { obj = null; }
            if (obj && obj.ok) {
                showToast("已保存：" + (obj.path || ""));
            } else if (obj && obj.reason === "cancel") {
                // 用户取消保存
            } else if (obj && obj.reason === "exists") {
                var okOverwrite = false;
                try { okOverwrite = window.confirm("文件已存在，是否覆盖？\n" + (obj.path || "")); } catch (eCfm) { okOverwrite = false; }
                if (okOverwrite) doSave(true);
            } else {
                var m = "保存失败：" + ((obj && (obj.message || obj.reason)) || "未知错误");
                showToast(m, "warn");
            }
        });
    }
    doSave(false);
}

$(document).on("click", "#ocr_txt_toggle", function () {
    ocrSetTxtMode(!g_ocrTxtMode);
});

function ocrSyncFromTextbox() {
    var raw = String($("#ocr_textbox").val() || "");
    var blocks = ocrParseTxtEditor(raw);
    var old = (g_ocrData && g_ocrData.lines) ? g_ocrData.lines : [];
    var out = [];
    for (var i = 0; i < blocks.length; i++) {
        var segs = blocks[i];
        if (!segs || !segs.length) continue;
        var t = segs.join("\n");
        var prev = old[out.length] || null;
        var prevText = prev ? ocrParagraphLines(prev).join("\n") : "";
        var same = prev && prevText === t;
        var item = {
            id: (same && prev && prev.id) ? prev.id : "",
            text: t,
            score: prev ? (Number(prev.score) || 0) : 0,
            vertical: prev ? !!prev.vertical : false,
            box: prev && $.isArray(prev.box) ? prev.box.slice(0) : null,
            absBox: prev && $.isArray(prev.absBox) ? prev.absBox.slice(0) : null,
            fontPx: prev ? (Number(prev.fontPx) || 0) : 0,
            layerId: prev ? (prev.layerId || 0) : 0,
            imageId: prev ? (prev.imageId || "") : "",
            origText: prev ? (prev.origText || "") : "",
            // 字体识别结果来自原选区图像，编辑文字不影响，继续沿用
            fontMatch: prev && prev.fontMatch ? prev.fontMatch : null
        };
        if (same) {
            if (prev.lineTexts && prev.lineTexts.length) item.lineTexts = prev.lineTexts.slice(0);
        } else if (segs.length > 1) {
            // 段内多行：保留为同一段话的多行
            item.lineTexts = segs.slice(0);
        }
        out.push(item);
    }
    if (!g_ocrData) {
        g_ocrData = {
            ok: true, lines: [], count: 0,
            width: (g_ocrSelInfo && g_ocrSelInfo.width) || 0,
            height: (g_ocrSelInfo && g_ocrSelInfo.height) || 0
        };
    }
    g_ocrData.lines = out;
    g_ocrData.count = out.length;
    ocrRenderCards(out);
    ocrSyncRunButton();
    ocrSyncToolButtons();
    try { refWindowSize(); } catch (eR) { }
}

// 原稿样式徽标：颜色块 / 描边 / 斜体 / 旋转（生成文字图层时会按这个还原）
// 渲染模块列表：左侧序号 + 拖动柄，右侧文字模块（方向 / 置信度 / 已生成 / 重新生成）
function ocrRenderCards(lines) {
    if (!lines || !lines.length) {
        $("#ocr_result").html("");
        return;
    }
    var html = [];
    for (var i = 0; i < lines.length; i++) {
        var ln = lines[i] || {};
        var sc = Number(ln.score) || 0;
        var score = Math.round(sc * 100);
        var low = sc > 0 && sc < 0.8;
        // 一段话原来是几行（如 3 行）就按几行展示，保留原稿换行
        var showText = (ln.lineTexts && ln.lineTexts.length > 1) ? ln.lineTexts.join("\n") : (ln.text || "");
        html.push(
            '<div class="ocr_line' + (low ? " ocr_low" : "") + (g_ocrSelected[i] ? " selected" : "") + '"' +
            ' data-idx="' + i + '" data-score="' + sc.toFixed(3) + '" data-vertical="' + (ln.vertical ? "1" : "0") + '" data-layer="' + (ln.layerId ? "1" : "0") + '">' +
            '<div class="ocr_row_no" title="按住拖动排序；拖到另一段上可合并">' +
            '<span class="ocr_no">' + (i + 1) + '</span>' +
            '<span class="ocr_grip">' +
            '<svg viewBox="0 0 10 14" width="10" height="14">' +
            '<circle cx="2.5" cy="2" r="1.1" fill="currentColor"/><circle cx="7.5" cy="2" r="1.1" fill="currentColor"/>' +
            '<circle cx="2.5" cy="7" r="1.1" fill="currentColor"/><circle cx="7.5" cy="7" r="1.1" fill="currentColor"/>' +
            '<circle cx="2.5" cy="12" r="1.1" fill="currentColor"/><circle cx="7.5" cy="12" r="1.1" fill="currentColor"/>' +
            '</svg>' +
            '</span>' +
            '</div>' +
            '<div class="ocr_row_main">' +
            '<div class="ocr_row_top">' +
            '<div class="ocr_text_col">' +
            '<div class="ocr_text_view">' + escapeHtml(showText) + '</div>' +
            '<textarea class="ocr_text_edit" rows="1" spellcheck="false" title="Ctrl+Enter 保存 · Esc 取消 · Enter 换行" style="display:none;"></textarea>' +
            '<div class="ocr_row_meta">' +
            '<button type="button" class="ocr_dir_btn' + (ln.vertical ? " vertical" : "") + '" title="点击切换横排 / 竖排（生成文字图层时生效）">' + (ln.vertical ? "竖排" : "横排") + '</button>' +
            (score > 0 ? '<span class="ocr_conf' + (low ? " low" : "") + '" title="' + (low ? "识别置信度较低，建议核对" : "文字识别置信度") + '"><i class="fa ' + (low ? "fa-exclamation-circle" : "fa-check-circle-o") + '"></i>' + score + '%</span>' : '') +
            '<span class="ocr_done_badge' + (ln.layerId ? " on" : "") + '" title="已生成 Photoshop 文字图层"><i class="fa fa-check-circle-o"></i>已生成</span>' +
            '</div>' +
            '</div>' +
            ocrFontHintHtml(ln, i) +
            '</div>' +
            '</div>' +
            '</div>'
        );
    }
    $("#ocr_result").html(html.join(""));
    ocrApplyRowSelection();
    ocrSessionScheduleSave();
}

// 放在每段文本右上角的字体推测提示（去掉 Aa 图标、无卡片底色，融入行背景）
function ocrFontHintHtml(ln, idx) {
    var fm = ln && ln.fontMatch;
    if (!fm || !fm.name) return "";
    var pct = Math.round((Number(fm.score) || 0) * 100);
    var name = String(fm.name);
    var tip = "推测字体：" + name + "（基于 YuzuMarker 字体识别模型，整张选区外扩图像，仅中文字体）｜匹配度 " + pct + "%";
    return '<div class="ocr_font_hint">' +
        '<div class="ocr_font_head" title="' + escapeHtml(tip) + '">' +
        '<span class="ocr_font_meta">' +
        '<span class="ocr_font_lbl">推测字体：</span>' +
        '<span class="ocr_font_name" title="点击复制字体名称">' + escapeHtml(name) + '</span>' +
        '</span>' +
        '</div>' +
        '<button type="button" class="ocr_font_more" data-idx="' + idx + '" title="在浏览器中查看所有中文相似候选字体详情">' +
        '<span>查看详细信息</span>' +
        '</button>' +
        '</div>';
}

function ocrOpenInBrowser(url) {
    try {
        if (typeof cs !== "undefined" && cs && typeof cs.openURLInDefaultBrowser === "function") {
            cs.openURLInDefaultBrowser(url);
            return;
        }
    } catch (e1) { }
    try {
        if (window.cep && window.cep.util && typeof window.cep.util.openURLInDefaultBrowser === "function") {
            window.cep.util.openURLInDefaultBrowser(url);
            return;
        }
    } catch (e2) { }
    try {
        if (window.__adobe_cep__ && typeof window.__adobe_cep__.openURLInDefaultBrowser === "function") {
            window.__adobe_cep__.openURLInDefaultBrowser(url);
            return;
        }
    } catch (e3) { }
    try { window.open(url, "_blank"); } catch (e4) { }
}

// 确保按需字体报告服务就绪并选中 rid；cb(err, openUrl)
// 已有浏览器标签页在查看报告时只切换报告内容（不打开新标签页）；没有时才返回需要打开的 URL。
function ocrReportEnsureAndSelect(rid, cb) {
    var done = false;
    function finish(err, openUrl) {
        if (done) return;
        done = true;
        cb(err, openUrl);
    }
    if (!window.FTLocalService || !window.FTLocalService.ensureService) {
        finish(new Error("本地服务管理器缺失（js/local-service.js 未加载）"));
        return;
    }
    var initialRid = g_ocrReportPendingRid || rid || "";
    var spec = {
        name: "report",
        label: "字体报告",
        serviceName: "manqian-report",
        script: ocrExtensionRoot() + "/model/ocr/report_server.py",
        extensionRoot: ocrExtensionRoot(),
        configDir: getConfigDir(),
        stateKey: "reportPort",
        logFile: "report-server.log",
        healthPath: "/health",
        extraArgs: initialRid ? ["--rid", String(initialRid)] : [],
        ready: function (obj) { return !!(obj && obj.ok); },
        startupTimeoutMs: 15000
    };
    function selectNow(clientActive) {
        var target = g_ocrReportPendingRid || rid;
        g_ocrReportPendingRid = "";
        ocrHttpPort(FT_REPORT_PORT, "GET", "/select?rid=" + encodeURIComponent(target), null, 3000, function (err, obj) {
            if (err || !obj || !obj.ok) {
                var reason = (obj && obj.error) ? obj.error : (err ? err.message : "未知错误");
                finish(new Error("切换字体报告失败：" + reason));
                return;
            }
            g_ocrReportSpawnAt = 0;
            finish(null, clientActive ? "" : ("http://127.0.0.1:" + FT_REPORT_PORT + "/font-report/" +
                encodeURIComponent(target) + "?token=" + encodeURIComponent(ocrServiceToken())));
        });
    }
    window.FTLocalService.ensureService(spec, function (err, res) {
        if (err) {
            finish(new Error("无法启动字体报告服务：" + err.message));
            return;
        }
        FT_REPORT_PORT = res.port;
        var active = !!(res.health && res.health.client_active);
        selectNow(active);
    });
}

function ocrOpenFontReportRid(rid) {
    rid = String(rid || "");
    if (!rid) return;
    if (g_ocrReportOpening) {
        g_ocrReportPendingRid = rid;
        return;
    }
    g_ocrReportOpening = true;
    g_ocrReportPendingRid = "";
    ocrReportEnsureAndSelect(rid, function (err, openUrl) {
        g_ocrReportOpening = false;
        if (err) {
            showToast(err.message || "打开字体报告失败", "warn");
            g_ocrReportPendingRid = "";
            return;
        }
        if (g_ocrReportPendingRid) {
            var next = g_ocrReportPendingRid;
            g_ocrReportPendingRid = "";
            ocrOpenFontReportRid(next);
            return;
        }
        if (openUrl) ocrOpenInBrowser(openUrl);
    });
}

function ocrOpenFontReport(idx) {
    var ln = (g_ocrData && g_ocrData.lines) ? g_ocrData.lines[idx] : null;
    var fm = ln && ln.fontMatch;
    if (!fm || !fm.reportId) return;
    ocrOpenFontReportRid(fm.reportId);
}

$(document).on("click", ".ocr_font_more", function (e) {
    e.preventDefault();
    e.stopPropagation();
    var idx = parseInt($(this).attr("data-idx"), 10);
    if (isNaN(idx)) return;
    ocrOpenFontReport(idx);
});

// 点击识别出的字体名：把完整字体名复制到剪贴板（成功不弹提示，失败才警告）
$(document).on("click", ".ocr_font_name", function (e) {
    e.preventDefault();
    e.stopPropagation();
    var name = $.trim($(this).text() || "");
    if (!name) return;
    if (!copyTextToClipboard(name)) showToast("复制失败", "warn");
});

// 把选中状态映射到列表行上
function ocrApplyRowSelection() {
    $("#ocr_result .ocr_line").each(function () {
        var idx = parseInt($(this).attr("data-idx"), 10);
        $(this).toggleClass("selected", !!g_ocrSelected[idx]);
    });
}

function renderOcrIdle() {
    g_ocrData = null;
    g_ocrSelInfo = null;
    g_ocrSelected = {};
    g_ocrSelAnchor = -1;
    ocrResetClearConfirm();
    var $res = $("#ocr_result");
    if (!$res.length) return;
    $res.html("");
    $("#ocr_textbox").val("");
    ocrSyncRunButton();
    ocrSyncToolButtons();
    ocrSessionRestoreAsync();
}

function renderOcrResults(res) {
    g_ocrData = res;
    g_ocrSelected = {};
    g_ocrSelAnchor = -1;
    ocrResetClearConfirm();
    var lines = (res && res.lines) ? res.lines : [];
    ocrRenderCards(lines);
    ocrUpdateTextboxFromLines();
    ocrSyncRunButton();
    ocrSyncToolButtons();
    try { refWindowSize(); } catch (eR) { }
}

// ---------- 选区坐标记录与模块排序 / 合并 / 拆分 / 右键菜单 ----------
// 识别完成后，把每段相对选区的 box 换算成文档绝对坐标存进 absBox，供右键「定位选区」使用
function ocrAttachAbsBoxes(res) {
    if (!res || !res.lines || !g_ocrSelInfo || !g_ocrSelInfo.bounds) return;
    var b = g_ocrSelInfo.bounds;
    for (var i = 0; i < res.lines.length; i++) {
        var ln = res.lines[i];
        if (!ln || !ln.box || ln.box.length < 4) continue;
        ln.absBox = [
            Number(b[0]) + Number(ln.box[0]),
            Number(b[1]) + Number(ln.box[1]),
            Number(b[0]) + Number(ln.box[2]),
            Number(b[1]) + Number(ln.box[3])
        ];
    }
}

function ocrEnsureAbsBox(ln) {
    if (!ln) return null;
    if ($.isArray(ln.absBox) && ln.absBox.length >= 4) return ln.absBox;
    var sel = g_ocrSelInfo && g_ocrSelInfo.bounds;
    if (ln.box && ln.box.length >= 4 && sel && sel.length >= 4) {
        ln.absBox = [
            Number(sel[0]) + Number(ln.box[0]),
            Number(sel[1]) + Number(ln.box[1]),
            Number(sel[0]) + Number(ln.box[2]),
            Number(sel[1]) + Number(ln.box[3])
        ];
        return ln.absBox;
    }
    if (sel && sel.length >= 4) return sel.slice(0);
    return null;
}

function ocrMergeLines(idxA, idxB) {
    if (g_ocrBusy || !g_ocrData || !g_ocrData.lines) return;
    var lines = g_ocrData.lines;
    var i1 = Math.min(idxA, idxB), i2 = Math.max(idxA, idxB);
    if (i1 === i2 || !lines[i1] || !lines[i2]) return;
    var first = lines[i1], second = lines[i2];
    var t1 = String(first.text || ""), t2 = String(second.text || "");
    var w1 = Math.max(1, t1.length), w2 = Math.max(1, t2.length);
    first.score = ((Number(first.score) || 0) * w1 + (Number(second.score) || 0) * w2) / (w1 + w2);
    first.text = ocrJoinTextPieces(t1, t2, first.vertical);
    if (first.lineTexts && second.lineTexts) first.lineTexts = first.lineTexts.concat(second.lineTexts);
    else { try { delete first.lineTexts; } catch (eLT) { first.lineTexts = null; } }
    if (first.box && second.box) {
        first.box = [
            Math.min(first.box[0], second.box[0]),
            Math.min(first.box[1], second.box[1]),
            Math.max(first.box[2], second.box[2]),
            Math.max(first.box[3], second.box[3])
        ];
    } else if (!first.box && second.box) {
        first.box = second.box.slice(0);
    }
    if (first.absBox && second.absBox) {
        first.absBox = [
            Math.min(first.absBox[0], second.absBox[0]),
            Math.min(first.absBox[1], second.absBox[1]),
            Math.max(first.absBox[2], second.absBox[2]),
            Math.max(first.absBox[3], second.absBox[3])
        ];
    } else if (!first.absBox && second.absBox) {
        first.absBox = second.absBox.slice(0);
    }
    if (!first.imageId && second.imageId) first.imageId = second.imageId;
    // 合并两段时优先保留综合匹配度更高的字体识别结果
    var mergedFm = ocrPickBestFontMatch([first.fontMatch, second.fontMatch]);
    if (mergedFm) first.fontMatch = mergedFm;
    lines.splice(i2, 1);
    g_ocrData.count = lines.length;
    renderOcrResults(g_ocrData);
}

function ocrDeleteLine(idx) {
    if (g_ocrBusy || !g_ocrData || !g_ocrData.lines || !g_ocrData.lines[idx]) return;
    g_ocrData.lines.splice(idx, 1);
    g_ocrData.count = g_ocrData.lines.length;
    if (!g_ocrData.lines.length) {
        renderOcrIdle();
        try { refWindowSize(); } catch (eR) { }
        return;
    }
    renderOcrResults(g_ocrData);
}

function ocrLocateLine(idx) {
    var ln = (g_ocrData && g_ocrData.lines) ? g_ocrData.lines[idx] : null;
    if (!ln) return;
    var box = ocrEnsureAbsBox(ln);
    if (!box) { showToast("这段文字没有记录选区位置", "warn"); return; }
    var payload = { box: box, layerId: ln.layerId || 0 };
    cs.evalScript(ftJsxJsonExpr("ps_ocrLocateBox", payload), function (r) {
        var obj = null;
        try { obj = JSON.parse(String(r === undefined || r === null ? "" : r)); } catch (e) { obj = null; }
        if (obj && obj.ok) {
            } else {
            var m = "定位选区失败：" + ((obj && (obj.message || obj.reason)) || "请确认 Photoshop 中已打开文档");
            showToast(m, "warn");
        }
    });
}

// 右键「识别字体」：直接用 OCR 时缓存的选区原图按该行文字框裁剪识别，
// 不调用定位选区 / 复制选区，不改动 Photoshop 里的选区与当前图层。
function ocrRecognizeFont(idx) {
    if (g_ocrBusy || g_ocrFontBusy) return;
    var ln = (g_ocrData && g_ocrData.lines) ? g_ocrData.lines[idx] : null;
    if (!ln) return;
    var box = ($.isArray(ln.box) && ln.box.length >= 4)
        ? [Number(ln.box[0]) || 0, Number(ln.box[1]) || 0, Number(ln.box[2]) || 0, Number(ln.box[3]) || 0]
        : null;
    if (!box) { showToast("这段文字没有记录选区位置", "warn"); return; }
    var imageId = String(ln.imageId || (g_ocrData && g_ocrData.imageId) || "");
    g_ocrFontBusy = true;
    // 只禁用其它操作防并发修改；「开始识别」按钮保持原样（不显示忙碌样式与「识别中…」）
    ocrSetBusy(true, true);
    function finishFont(errMsg) {
        if (errMsg) {
            g_ocrFontBusy = false;
            ocrSetBusy(false);
            showToast(errMsg, "warn");
        }
    }
    ensureOcrServer(function () { }, function (err) {
        if (err) {
            finishFont("字体识别服务不可用：" + err.message);
            return;
        }
        ocrHttp("POST", "/font", {
            imageId: imageId,
            box: box,
            text: String(ln.text || ""),
            vertical: !!ln.vertical
        }, 180000, function (err2, res, raw, status) {
            if (err2 || !res) {
                finishFont("字体识别请求失败：" + (err2 ? err2.message : ("HTTP " + status)));
                return;
            }
            if (!res.ok) {
                finishFont("字体识别失败：" + (res.error || "未知错误"));
                return;
            }
            ocrDeviceNoteDevice(res);
            var fm = res.fontMatch;
            if (!fm || !fm.name) {
                finishFont("字体识别失败：没有返回结果");
                return;
            }
            var cur = (g_ocrData && g_ocrData.lines) ? g_ocrData.lines[idx] : null;
            if (!cur) {
                finishFont("这段文字已不存在");
                return;
            }
            cur.fontMatch = fm;
            g_ocrFontBusy = false;
            ocrSetBusy(false);
            renderOcrResults(g_ocrData);
        });
    });
}

// ---------- 监测已生成的 PS 图层：图层被删除后自动取消「已生成」状态 ----------
var g_ocrCheckingLayers = false;

function ocrCollectLayerIds() {
    var lines = (g_ocrData && g_ocrData.lines) ? g_ocrData.lines : [];
    var ids = [];
    for (var i = 0; i < lines.length; i++) {
        var id = Number(lines[i] && lines[i].layerId) || 0;
        if (id > 0 && ids.indexOf(id) < 0) ids.push(id);
    }
    return ids;
}

function ocrCheckGeneratedLayers() {
    if (g_ocrBusy || g_ocrGenerating || g_ocrCheckingLayers) return;
    // 面板被折叠 / 切到后台时不轮询 Photoshop，回到可见时会立刻补检一次
    if (typeof document !== "undefined" && document.hidden) return;
    if (typeof currentAppPage === "function" && currentAppPage() !== "ocr") return;
    var ids = ocrCollectLayerIds();
    if (!ids.length) return;
    if (typeof cs === "undefined" || !cs || typeof cs.evalScript !== "function") return;
    g_ocrCheckingLayers = true;
    var payload = { ids: ids };
    cs.evalScript(ftJsxJsonExpr("ps_ocrCheckLayers", payload), function (r) {
        g_ocrCheckingLayers = false;
        var obj = null;
        try { obj = JSON.parse(String(r === undefined || r === null ? "" : r)); } catch (e) { obj = null; }
        if (!obj || !obj.ok) return;
        var alive = obj.alive || [];
        var aliveMap = {};
        for (var a = 0; a < alive.length; a++) aliveMap[Number(alive[a])] = true;
        var lines = (g_ocrData && g_ocrData.lines) ? g_ocrData.lines : [];
        for (var i = 0; i < lines.length; i++) {
            var ln = lines[i];
            var lid = Number(ln && ln.layerId) || 0;
            if (lid > 0 && !aliveMap[lid]) {
                ln.layerId = 0;
                var $row = $('#ocr_result .ocr_line[data-idx="' + i + '"]');
                $row.attr("data-layer", "0");
                $row.find(".ocr_done_badge").removeClass("on");
            }
        }
    });
}

// 按需初始化：首次进入 OCR 页时才启动图层存活轮询定时器，主界面空闲时不产生轮询
var g_ocrLayerPollIntervalId = 0;

function startOcrLayerPoll() {
    if (g_ocrLayerPollIntervalId) return;
    g_ocrLayerPollIntervalId = setInterval(function () {
        try { ocrCheckGeneratedLayers(); } catch (ePoll) { }
    }, 3500);
}

function stopOcrLayerPoll() {
    if (!g_ocrLayerPollIntervalId) return;
    clearInterval(g_ocrLayerPollIntervalId);
    g_ocrLayerPollIntervalId = 0;
}

function ftOcrOnWindowFocus() {
    try { ocrCheckGeneratedLayers(); } catch (eFocus) { }
}
$(window).on("focus.ftocr", ftOcrOnWindowFocus);

function ftOcrOnVisibilityChange() {
    if (!document.hidden) {
        try { ocrCheckGeneratedLayers(); } catch (eVis) { }
    }
}
if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", ftOcrOnVisibilityChange);
}

// ---------- 右键菜单 ----------
var g_ocrCtxIdx = -1;

function ocrHideCtxMenu() {
    $("#ocr_ctx_menu").addClass("hide");
    g_ocrCtxIdx = -1;
}

function ocrShowCtxMenu(idx, x, y) {
    var $m = $("#ocr_ctx_menu");
    if (!$m.length) return;
    g_ocrCtxIdx = idx;
    var ln = (g_ocrData && g_ocrData.lines) ? g_ocrData.lines[idx] : null;
    var hasBox = !!(ln && ocrEnsureAbsBox(ln));
    var $loc = $m.find('[data-act="locate"]');
    $loc.prop("disabled", !hasBox).css("opacity", hasBox ? "" : ".45");
    // 识别字体直接用 OCR 缓存的选区原图按行框裁剪，不依赖定位选区的文档绝对坐标
    var canFont = !!(ln && $.isArray(ln.box) && ln.box.length >= 4);
    var $font = $m.find('[data-act="font"]');
    $font.prop("disabled", !canFont).css("opacity", canFont ? "" : ".45");
    var $regen = $m.find('[data-act="regen"]');
    $regen.text(ln && ln.layerId ? "重新生成图层" : "生成文字图层");
    $m.removeClass("hide");
    var mw = $m.outerWidth() || 140;
    var mh = $m.outerHeight() || 180;
    var vw = $(window).width() || 350;
    var vh = $(window).height() || 480;
    var left = Math.max(2, Math.min(x, vw - mw - 4));
    var top = Math.max(2, Math.min(y, vh - mh - 4));
    $m.css({ left: left + "px", top: top + "px" });
}

$(document).on("contextmenu", "#ocr_result .ocr_line", function (e) {
    if (g_ocrTxtMode || g_ocrBusy) return;
    e.preventDefault();
    var idx = parseInt($(this).attr("data-idx"), 10);
    if (isNaN(idx)) return;
    ocrShowCtxMenu(idx, e.clientX, e.clientY);
});

$(document).on("mousedown", function (e) {
    if ($(e.target).closest("#ocr_ctx_menu").length) return;
    if (g_ocrCtxIdx >= 0) ocrHideCtxMenu();
});

$(document).on("keydown", function (e) {
    if (e.which === 27) {
        ocrHideCtxMenu();
    }
});

$(document).on("click", ".ocr_ctx_item", function () {
    var act = $(this).attr("data-act");
    var idx = g_ocrCtxIdx;
    ocrHideCtxMenu();
    if (idx < 0) return;
    if (act === "locate") ocrLocateLine(idx);
    else if (act === "font") ocrRecognizeFont(idx);
    else if (act === "regen") ocrGenerateLayers(idx);
    else if (act === "edit") {
        var $row = $('.ocr_line[data-idx="' + idx + '"]');
        if ($row.length) ocrStartLineEdit($row.find(".ocr_text_view"));
    } else if (act === "copy") {
        var ln = (g_ocrData && g_ocrData.lines) ? g_ocrData.lines[idx] : null;
        var t = ln ? String(ln.text || "") : "";
        if (!t) showToast("这段文字是空的", "warn");
        else if (!copyTextToClipboard(t)) showToast("复制失败", "warn");
    } else if (act === "delete") {
        ocrDeleteLine(idx);
    }
});

// ---------- 文本行选中（单击 / Ctrl 点选 / Shift 连选） ----------
$(document).on("click", "#ocr_result .ocr_line", function (e) {
    if (g_ocrDragJustDragged) return;
    if (g_ocrTxtMode || g_ocrBusy) return;
    if ($(e.target).closest("button, textarea, input, .ocr_row_no, .ocr_font_hint").length) return;
    var idx = parseInt($(this).attr("data-idx"), 10);
    if (isNaN(idx)) return;
    var ctrl = e.ctrlKey || e.metaKey;
    var shift = e.shiftKey;
    if (shift && g_ocrSelAnchor >= 0) {
        var a = Math.min(g_ocrSelAnchor, idx);
        var b = Math.max(g_ocrSelAnchor, idx);
        if (!ctrl) g_ocrSelected = {};
        for (var i = a; i <= b; i++) g_ocrSelected[i] = true;
    } else if (ctrl) {
        if (g_ocrSelected[idx]) delete g_ocrSelected[idx];
        else g_ocrSelected[idx] = true;
        g_ocrSelAnchor = idx;
    } else {
        g_ocrSelected = {};
        g_ocrSelected[idx] = true;
        g_ocrSelAnchor = idx;
    }
    ocrApplyRowSelection();
});

// 点击面板其他区域、或点击插件外部（窗口失焦）时取消文本行选中
$(document).on("click", function (e) {
    if (!g_ocrSelected || !Object.keys(g_ocrSelected).length) return;
    if ($(e.target).closest("#ocr_result .ocr_line, #ocr_ctx_menu, #ocr_select_all").length) return;
    g_ocrSelected = {};
    g_ocrSelAnchor = -1;
    ocrApplyRowSelection();
});

$(window).on("blur", function () {
    if (g_ocrSelected && Object.keys(g_ocrSelected).length) {
        g_ocrSelected = {};
        g_ocrSelAnchor = -1;
        ocrApplyRowSelection();
    }
    ocrResetClearConfirm();
});

// ---------- 拖动排序 / 拖到另一段合并 ----------
var g_ocrDrag = null;
var g_ocrDragTimer = null;
var g_ocrDragPending = null;   // 在文字区域按下、还没超过拖动阈值的候选拖动
var g_ocrDragJustDragged = false;

function ocrDragSnippet(ln) {
    var s = "";
    if (ln) {
        var segs = ocrParagraphLines(ln);
        s = segs.length ? String(segs[0] || "") : String(ln.text || "");
    }
    s = s.replace(/\s+/g, " ").replace(/^\s+|\s+$/g, "");
    if (s.length > 30) s = s.substring(0, 30) + "…";
    return s || "（空文字）";
}

function ocrDragGhostMove(x, y) {
    var $g = $(".page5 .ocr_drag_ghost");
    if (!$g.length) return;
    var w = $g.outerWidth() || 160;
    var vw = $(window).width() || 350;
    var left = x + 14;
    if (left + w > vw - 6) left = Math.max(6, x - w - 10);
    $g.css({ left: left + "px", top: (y + 16) + "px" });
}

function ocrDragGhostShow(indices, x, y) {
    var $g = $(".page5 .ocr_drag_ghost");
    if (!$g.length) {
        $g = $('<div class="ocr_drag_ghost"></div>').appendTo(".page5");
    }
    var lines = (g_ocrData && g_ocrData.lines) ? g_ocrData.lines : [];
    var parts = [];
    for (var i = 0; i < indices.length; i++) {
        if (lines[indices[i]]) parts.push(ocrDragSnippet(lines[indices[i]]));
        if (parts.length >= 3) break;
    }
    var label = (indices.length > 1)
        ? ("字组 " + indices.length + " 段 · " + parts.join(" / "))
        : (parts[0] || "（空文字）");
    $g.text(label);
    var maxW = Math.max(120, ($(".page5").width() || 320) - 40);
    $g.css({ "max-width": maxW + "px" });
    ocrDragGhostMove(x, y);
}

var g_ocrDragRaf = 0;

// 拖动过程中缓存行矩形：只有滚动 / 窗口尺寸变化才重新测量，避免每次 mousemove 都全表布局
function ocrDragRowsCache(d) {
    var container = document.getElementById("ocr_result");
    if (!container) return null;
    var st = container.scrollTop;
    var vw = window.innerWidth || 0, vh = window.innerHeight || 0;
    if (d.rows && d.rowsScroll === st && d.rowsVW === vw && d.rowsVH === vh) {
        return { container: container, rows: d.rows, dragged: d.draggedRects || [] };
    }
    var rows = [];
    var dragged = [];
    var list = container.querySelectorAll(".ocr_line");
    for (var i = 0; i < list.length; i++) {
        var el = list[i];
        var ridx = parseInt(el.getAttribute("data-idx"), 10);
        if (isNaN(ridx)) continue;
        var r = el.getBoundingClientRect();
        if (d.indices.indexOf(ridx) >= 0) {
            dragged.push({ top: r.top, bottom: r.bottom });
        } else {
            rows.push({ el: el, idx: ridx, top: r.top, bottom: r.bottom, height: r.height });
        }
    }
    d.rows = rows;
    d.draggedRects = dragged;
    d.rowsScroll = st;
    d.rowsVW = vw;
    d.rowsVH = vh;
    return { container: container, rows: rows, dragged: dragged };
}

function ocrDragScheduleUpdate(x, y) {
    if (!g_ocrDrag) return;
    g_ocrDrag.lastX = x;
    g_ocrDrag.lastY = y;
    if (g_ocrDragRaf) return;
    g_ocrDragRaf = requestAnimationFrame(function () {
        g_ocrDragRaf = 0;
        if (!g_ocrDrag) return;
        ocrDragUpdateTarget(g_ocrDrag.lastX, g_ocrDrag.lastY);
    });
}

function ocrDragUpdateTarget(x, y) {
    if (!g_ocrDrag) return;
    var d = g_ocrDrag;
    if (!d.moved) return;

    // 拖动浮标跟随鼠标，显示被拖动文字（字组则显示字组概要）
    if (!d.ghostShown) {
        d.ghostShown = true;
        ocrDragGhostShow(d.indices, x, y);
    } else {
        ocrDragGhostMove(x, y);
    }

    // 拖到列表上下边缘时自动滚动
    var cache = ocrDragRowsCache(d);
    var container = cache ? cache.container : null;
    var cr = null;
    if (container) {
        cr = container.getBoundingClientRect();
        var edge = 30;
        if (y < cr.top + edge) container.scrollTop -= 12;
        else if (y > cr.bottom - edge) container.scrollTop += 12;
    }

    // 只清理上一次高亮的那一行，不再每次全表 removeClass
    if (d.hoverEl) {
        d.hoverEl.classList.remove("drop-before", "drop-after", "drop-merge");
        d.hoverEl = null;
    }
    d.target = null;
    d.mode = null;

    // 鼠标仍在被拖动的行区域里时不显示放置提示
    if (cache && cache.dragged) {
        for (var di = 0; di < cache.dragged.length; di++) {
            var dr = cache.dragged[di];
            if (y >= dr.top && y <= dr.bottom) return;
        }
    }

    var rows = cache ? cache.rows : [];
    if (!rows.length) return;

    // 拖到列表最底 / 最顶边缘时，强制放到最后 / 最前（即使最后一行是多行文字组）
    if (cr) {
        if (y >= cr.bottom - 30) {
            var lastEdgeRow = rows[rows.length - 1];
            d.target = lastEdgeRow.idx; d.mode = "after";
            lastEdgeRow.el.classList.add("drop-after");
            d.hoverEl = lastEdgeRow.el;
            return;
        }
        if (y <= cr.top + 30) {
            var firstEdgeRow = rows[0];
            d.target = firstEdgeRow.idx; d.mode = "before";
            firstEdgeRow.el.classList.add("drop-before");
            d.hoverEl = firstEdgeRow.el;
            return;
        }
    }

    var found = false;
    for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        if (y >= row.top && y <= row.bottom) {
            var rel = (y - row.top) / Math.max(1, row.height);
            var allowMerge = (d.indices.length === 1);
            // 只有正中间一小段是「合并」，上下两侧分别是放前面 / 放后面，避免多行文字组过高时误判
            if (allowMerge && rel > 0.42 && rel < 0.58) {
                d.target = row.idx; d.mode = "merge";
                row.el.classList.add("drop-merge");
            } else if (rel < 0.5) {
                d.target = row.idx; d.mode = "before";
                row.el.classList.add("drop-before");
            } else {
                d.target = row.idx; d.mode = "after";
                row.el.classList.add("drop-after");
            }
            d.hoverEl = row.el;
            found = true;
            break;
        }
    }
    if (!found) {
        // 鼠标在行间隙、列表顶部或底部之外：按位置插入到最前 / 最后
        for (var j = 0; j < rows.length; j++) {
            if (y < rows[j].top) {
                d.target = rows[j].idx; d.mode = "before";
                rows[j].el.classList.add("drop-before");
                d.hoverEl = rows[j].el;
                found = true;
                break;
            }
        }
        if (!found) {
            var last = rows[rows.length - 1];
            d.target = last.idx; d.mode = "after";
            last.el.classList.add("drop-after");
            d.hoverEl = last.el;
        }
    }
}

function ocrBeginRowDrag(idx, e) {
    ocrHideCtxMenu();
    var indices = [idx];
    if (g_ocrSelected && g_ocrSelected[idx] && Object.keys(g_ocrSelected).length > 1) {
        indices = Object.keys(g_ocrSelected).map(function (k) {
            return parseInt(k, 10);
        }).filter(function (n) {
            return !isNaN(n);
        }).sort(function (a, b) {
            return a - b;
        });
    }
    if (g_ocrDragTimer) { clearInterval(g_ocrDragTimer); g_ocrDragTimer = null; }
    g_ocrDrag = {
        idx: idx,
        indices: indices,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        moved: true,
        target: null,
        mode: null,
        ghostShown: false,
        rows: null,
        draggedRects: null,
        hoverEl: null
    };
    $("#ocr_result .ocr_line").each(function () {
        var ri = parseInt($(this).attr("data-idx"), 10);
        if (indices.indexOf(ri) >= 0) $(this).addClass("dragging");
    });
    $("body").addClass("ocr_dragging");
    try { window.getSelection().removeAllRanges(); } catch (eSel) { }
    // 鼠标停在列表边缘不动时也能持续自动滚动并重新计算放置目标
    g_ocrDragTimer = setInterval(function () {
        if (!g_ocrDrag) return;
        ocrDragScheduleUpdate(g_ocrDrag.lastX, g_ocrDrag.lastY);
    }, 35);
    ocrDragUpdateTarget(e.clientX, e.clientY);
}

// 按住左侧序号/六点直接开始拖动
$(document).on("mousedown", "#ocr_result .ocr_row_no", function (e) {
    if (e.which !== 1) return;
    if (g_ocrTxtMode || g_ocrBusy) return;
    var $row = $(this).closest(".ocr_line");
    var idx = parseInt($row.attr("data-idx"), 10);
    if (isNaN(idx)) return;
    e.preventDefault();
    g_ocrDragPending = null;
    ocrBeginRowDrag(idx, e);
});

// 在文字区域按下时先记录候选，移动超过阈值再进入拖动（单击仍是选中行）
$(document).on("mousedown", "#ocr_result .ocr_line", function (e) {
    if (e.which !== 1) return;
    if (g_ocrTxtMode || g_ocrBusy) return;
    if ($(e.target).closest(".ocr_row_no, button, textarea, input, .ocr_font_hint").length) return;
    var idx = parseInt($(this).attr("data-idx"), 10);
    if (isNaN(idx)) return;
    g_ocrDragPending = { idx: idx, startX: e.clientX, startY: e.clientY };
});

$(document).on("mousemove", function (e) {
    if (!g_ocrDrag && g_ocrDragPending) {
        var dx = e.clientX - g_ocrDragPending.startX;
        var dy = e.clientY - g_ocrDragPending.startY;
        if (Math.abs(dx) > 6 || Math.abs(dy) > 6) {
            var p = g_ocrDragPending;
            g_ocrDragPending = null;
            ocrBeginRowDrag(p.idx, { clientX: e.clientX, clientY: e.clientY });
        }
        return;
    }
    if (!g_ocrDrag) return;
    var d = g_ocrDrag;
    d.lastX = e.clientX;
    d.lastY = e.clientY;
    if (Math.abs(e.clientY - d.startY) > 3) d.moved = true;
    if (!d.moved) return;
    ocrDragScheduleUpdate(e.clientX, e.clientY);
});

$(document).on("mouseup", function (e) {
    if (!g_ocrDrag) {
        g_ocrDragPending = null;
        return;
    }
    // 以松手位置再算一次目标，避免快速拖动时用的是过时的目标
    if (typeof e.clientY === "number") {
        g_ocrDrag.lastX = e.clientX;
        g_ocrDrag.lastY = e.clientY;
        if (Math.abs(e.clientY - g_ocrDrag.startY) > 3) g_ocrDrag.moved = true;
        ocrDragUpdateTarget(e.clientX, e.clientY);
    }
    var d = g_ocrDrag;
    g_ocrDrag = null;
    if (g_ocrDragRaf) { cancelAnimationFrame(g_ocrDragRaf); g_ocrDragRaf = 0; }
    if (g_ocrDragTimer) { clearInterval(g_ocrDragTimer); g_ocrDragTimer = null; }
    $("body").removeClass("ocr_dragging");
    $(".page5 .ocr_drag_ghost").remove();
    $("#ocr_result .ocr_line").removeClass("dragging drop-before drop-after drop-merge");
    if (!d.moved) { g_ocrDragPending = null; return; }
    g_ocrDragJustDragged = true;
    setTimeout(function () { g_ocrDragJustDragged = false; }, 80);
    if (d.target === null) return;
    if (d.indices.indexOf(d.target) >= 0) return;
    if (d.mode === "merge") {
        if (d.indices.length === 1) ocrMergeLines(d.idx, d.target);
        return;
    }
    if (!g_ocrData || !g_ocrData.lines) return;
    var lines = g_ocrData.lines;
    if (!lines.length) return;
    var targetLn = lines[d.target];
    if (!targetLn) return;
    var draggedSet = {};
    for (var k = 0; k < d.indices.length; k++) draggedSet[d.indices[k]] = true;
    var draggedLines = [];
    var remaining = [];
    for (var i = 0; i < lines.length; i++) {
        if (draggedSet[i]) draggedLines.push(lines[i]);
        else remaining.push(lines[i]);
    }
    var tpos = remaining.indexOf(targetLn);
    if (tpos < 0) return;
    var at = d.mode === "after" ? tpos + 1 : tpos;
    var newLines = remaining.slice(0, at).concat(draggedLines, remaining.slice(at));
    var same = newLines.length === lines.length;
    for (var s = 0; same && s < newLines.length; s++) {
        if (newLines[s] !== lines[s]) same = false;
    }
    if (same) return;
    var $resBox = $("#ocr_result");
    var keepScroll = $resBox.length ? $resBox[0].scrollTop : 0;
    g_ocrData.lines = newLines;
    g_ocrData.count = newLines.length;
    renderOcrResults(g_ocrData);
    if ($resBox.length) $resBox[0].scrollTop = keepScroll;
});

$(window).on("blur", function () {
    g_ocrDragPending = null;
    if (!g_ocrDrag) return;
    g_ocrDrag = null;
    if (g_ocrDragRaf) { cancelAnimationFrame(g_ocrDragRaf); g_ocrDragRaf = 0; }
    if (g_ocrDragTimer) { clearInterval(g_ocrDragTimer); g_ocrDragTimer = null; }
    $("body").removeClass("ocr_dragging");
    $(".page5 .ocr_drag_ghost").remove();
    $("#ocr_result .ocr_line").removeClass("dragging drop-before drop-after drop-merge");
});

// 编辑框随内容高度自适应，保留多行文字
function ocrResizeLineEdit($edit) {
    if (!$edit || !$edit.length) return;
    var el = $edit[0];
    try {
        el.style.height = "auto";
        var h = el.scrollHeight;
        // scrollHeight 不含上下边框（box-sizing: border-box），补 2px 避免多行时末行被裁
        if (h > 0) el.style.height = Math.max(26, h + 2) + "px";
    } catch (e) { }
}

// 进入行内编辑（仅由卡片左下角编辑按钮触发）：支持多行，Ctrl+Enter / 失焦保存，Enter 换行，Esc 取消
function ocrStartLineEdit($view) {
    var $row = $view.closest(".ocr_line");
    if (!$row.length || $row.hasClass("editing")) return;
    var $edit = $row.find(".ocr_text_edit");
    var text = $view.text() || "";
    // 原文保持显示不隐藏、不重排；输入框在原文后面出现，文字零位移
    $row.addClass("editing");
    $edit.val(text).show();
    ocrResizeLineEdit($edit);
    try {
        $edit[0].focus();
        // 光标落在末尾，不自动全选：避免进入编辑就出现一整块刺眼的选中高亮
        var len = ($edit.val() || "").length;
        if ($edit[0].setSelectionRange) {
            try { $edit[0].setSelectionRange(len, len); } catch (eSel) { }
        }
    } catch (e) {
        try { $edit.focus(); } catch (e2) { }
    }
}

function ocrFinishLineEdit($row, cancel) {
    if (!$row.hasClass("editing")) return;
    var $edit = $row.find(".ocr_text_edit");
    var $view = $row.find(".ocr_text_view");
    var idx = parseInt($row.attr("data-idx"), 10);
    var ln = (g_ocrData && g_ocrData.lines && g_ocrData.lines[idx]) ? g_ocrData.lines[idx] : null;
    var oldText = ln ? (ln.text || "") : ($view.text() || "");
    var val = cancel ? oldText : String($edit.val() || "").replace(/^\s+|\s+$/g, "");
    // 手动「添加一段文字」后没输入内容就取消 / 失焦：直接移除这个空段落
    if (ln && ln._isNew && (!val || cancel)) {
        g_ocrData.lines.splice(idx, 1);
        g_ocrData.count = g_ocrData.lines.length;
        $row.removeClass("editing");
        $edit.hide();
        if (!g_ocrData.lines.length) renderOcrIdle();
        else renderOcrResults(g_ocrData);
        return;
    }
    if (!cancel && !val) {
        val = oldText;
        showToast("文字不能为空，已恢复原文", "warn");
    }
    var changed = !cancel && val !== oldText;
    if (changed && ln) {
        ln.text = val;
        // 文字被手动修改后不再沿用原稿折行，生成时按选区框自动重新折行
        try { delete ln.lineTexts; } catch (eLT) { ln.lineTexts = null; }
    }
    if (!cancel && ln) {
        try { delete ln._isNew; } catch (eDel) { ln._isNew = false; }
    }
    $row.removeClass("editing");
    $edit.hide();
    $view.text(val).show();
    if (changed) {
        $row.addClass("ocr_saved");
        setTimeout(function () { $row.removeClass("ocr_saved"); }, 900);
        ocrUpdateTextboxFromLines();
        if (ln && ln.layerId) {
            
        }
    }
}

function ocrSelectionErrorText(reason, message) {
    if (reason === "no-doc") return "请先在 Photoshop 里打开要识别的文档";
    if (reason === "no-selection") return "请先在 Photoshop 里框选要识别的文字区域";
    if (reason === "too-small") return "选区太小了，请重新框选要识别的文字区域";
    if (reason === "copy-failed") return "复制选区失败：" + (message || "剪贴板可能被其他程序占用，请重试");
    return "读取选区失败：" + (message || reason || "未知错误");
}

function runOcrSelection() {
    if (g_ocrBusy) return;
    ocrSetBusy(true);

    // 开始识别前先判断有没有获得选区：没有选区直接提示，不启动 OCR 引擎
    cs.evalScript("ps_ocrCheckSelection()", function (chkRaw) {
        var chk = null;
        try { chk = JSON.parse(String(chkRaw === undefined || chkRaw === null ? "" : chkRaw)); } catch (eChk) { chk = null; }
        if (!chk || !chk.ok) {
            ocrSetBusy(false);
            var msg = chk
                ? ocrSelectionErrorText(chk.reason, chk.message)
                : "读取 Photoshop 选区失败，请确认已打开文档并建立选区";
            showToast(msg, "warn");
            return;
        }

        // 已有选区：无损复制到剪贴板，不在 Photoshop 里创建任何临时文档；
        // 如果当前是背景图层，JSX 会先释放背景图层再读取选区。
        cs.evalScript("ps_copySelectionToClipboard()", function (r) {
            var info = null;
            try { info = JSON.parse(String(r === undefined || r === null ? "" : r)); } catch (eParse) { info = null; }

            if (!info) {
                ocrSetBusy(false);
                var mFail = "读取 Photoshop 选区失败，请确认已打开文档并建立选区";
                showToast(mFail, "error");
                return;
            }
            if (!info.ok) {
                ocrSetBusy(false);
                var msg = ocrSelectionErrorText(info.reason, info.message);
                showToast(msg, "warn");
                return;
            }

            // 背景图层释放是内部处理步骤，不在界面上提示
            ensureOcrServer(function () { }, function (err) {
                if (err) {
                    ocrSetBusy(false);
                    var msgErr = "OCR 引擎不可用：" + err.message;
                    showToast(msgErr, "error");
                    return;
                }
                var reqBody = {
                    clipboard: true, max_side: 1800,
                    origin: info.origin || [0, 0],
                    origSize: info.origSize || [info.width, info.height]
                };
                ocrHttp("POST", "/ocr", reqBody, 300000, function (err2, res, raw, status) {
                    ocrSetBusy(false);
                    if (err2 || !res) {
                        var m1 = "OCR 请求失败：" + (err2 ? err2.message : ("HTTP " + status));
                        showToast(m1, "error");
                        return;
                    }
                    if (!res.ok) {
                        var m2 = "OCR 失败：" + (res.error || "未知错误");
                        showToast(m2, "error");
                        return;
                    }
                    ocrDeviceNoteDevice(res);
                    // 防止其他程序刚好改写剪贴板，导致识别到不属于选区的内容：
                    // 优先用剪贴板实际尺寸（含外扩）与 copyWidth/copyHeight 比对；旧服务回退原选区尺寸
                    var chkW = info.copyWidth || info.width;
                    var chkH = info.copyHeight || info.height;
                    var gotW = res.clipWidth || res.width;
                    var gotH = res.clipHeight || res.height;
                    if (chkW && gotW && chkH && gotH &&
                        (Math.abs(gotW - chkW) > 2 || Math.abs(gotH - chkH) > 2)) {
                        var mSize = "读取到的剪贴板内容与选区不一致，请重试";
                        showToast(mSize, "warn");
                        return;
                    }
                    // 记录选区位置；每次识别都把新段落追加到现有结果下方，不再覆盖已有文字
                    var nextSelInfo = {
                        bounds: info.bounds,
                        width: info.width,
                        height: info.height,
                        resolution: info.resolution || 72
                    };
                    res = ocrNormalizeParagraphs(res);
                    var newLines = (res && res.lines) ? res.lines : [];
                    var oldLines = (g_ocrData && g_ocrData.lines) ? g_ocrData.lines.slice(0) : [];
                    if (!newLines.length) {
                        // 新选区没有识别到文字：保留现有结果，不清空
                        if (!oldLines.length) {
                            g_ocrSelInfo = nextSelInfo;
                            ocrAttachAbsBoxes(res);
                            renderOcrResults(res);
                        }
                        var mEmpty = "选区里没有识别到文字，请确认选区包含文字，或文字太小 / 太模糊";
                        showToast(mEmpty, "warn");
                        return;
                    }
                    g_ocrSelInfo = nextSelInfo;
                    ocrAttachAbsBoxes(res);
                    if (oldLines.length) {
                        res.lines = oldLines.concat(newLines);
                        res.count = res.lines.length;
                    }
                    renderOcrResults(res);
                                var lowCount = 0;
                    for (var li = 0; li < newLines.length; li++) {
                        var sc = Math.round((Number(newLines[li].score) || 0) * 100);
                        if (sc > 0 && sc < 80) lowCount++;
                    }
                    if (lowCount > 0) {
                        showToast("有 " + lowCount + " 段置信度较低，建议核对", "warn");
                    }
                });
            });
        });
    });
}

function openOcrPage() {
    // 已经在 OCR 页时忽略重复点击，避免把「返回目标」覆盖成 main
    if (currentAppPage() === "ocr") return;
    g_ocrOpenAt = Date.now();
    g_ocrReturn = (currentAppPage() === "settings") ? "settings" : "main";
    if (!g_ocrData) {
        renderOcrIdle();
    }
    showAppPage("ocr");
    startOcrLayerPoll();
    // 进入 OCR 识别面板时自动切换到选区套索工具（失败静默，不影响其它功能）
    try {
        ftEvalJsxFresh("ps_ocrSelectLassoTool()", function () { });
    } catch (eLasso) { }
    // 提前把 OCR 引擎拉起来，用户点「开始识别」时更快
    setTimeout(function () { ocrSpawnServer(); }, 300);
    // 预取 Photoshop 当前可用字体表，生成文字图层选字体时优先挑 PS 真正已加载的字重
    try { ocrPsFontMapRefresh(); } catch (ePsMap) { }
}

// 鼠标在 OCR 入口停留约 0.5 秒时静默预热本地 OCR 服务（不打开页面、不弹提示；
// 未真正使用 OCR 的用户不会触发，避免无谓占用内存；已启动/正在启动由 local-service 去重）
var g_ocrHoverPrewarmTimer = 0;
$(document).on("mouseenter", "#ocr_buttom", function () {
    if (g_ocrHoverPrewarmTimer) clearTimeout(g_ocrHoverPrewarmTimer);
    g_ocrHoverPrewarmTimer = setTimeout(function () {
        g_ocrHoverPrewarmTimer = 0;
        if (window.__ftAppUnloading) return;
        try { ocrSpawnServer(); } catch (ePw) { }
    }, 500);
});
$(document).on("mouseleave", "#ocr_buttom", function () {
    if (g_ocrHoverPrewarmTimer) {
        clearTimeout(g_ocrHoverPrewarmTimer);
        g_ocrHoverPrewarmTimer = 0;
    }
});

$(document).on("click", "#ocr_buttom", function () {
    openOcrPage();
});
$(document).on("contextmenu", "#ocr_buttom", function (e) {
    e.preventDefault();
    e.stopPropagation();
    if (typeof showAppPage === "function") showAppPage("ocrsettings", true);
    if (typeof fillOcrGenerateFontPicker === "function") fillOcrGenerateFontPicker();
    return false;
});
$(document).on("click", ".page8 .ocrset_return", function (e) {
    e.preventDefault();
    if (typeof showAppPage === "function") showAppPage("main", true);
    return false;
});

$(document).on("click", ".ocr_return", function () {
    showAppPage(g_ocrReturn === "settings" ? "settings" : "main");
});

$(document).on("click", "#ocr_run", function () {
    // 从主界面入口切进来时，同一次点击可能落到同位置的「开始识别」按钮上；只允许进入后手动点击
    if (Date.now() - g_ocrOpenAt < 450) return;
    runOcrSelection();
});

// 判断字体是否属于中文（字体数据里的语言标签字段是 tags_lang，不是 lang）
function ocrFontIsChinese(f) {
    if (!f) return false;
    if (f.tags_lang && f.tags_lang.length) {
        for (var i = 0; i < f.tags_lang.length; i++) {
            if (String(f.tags_lang[i]).indexOf("中") >= 0) return true;
        }
    }
    return String(f.lang || "").indexOf("中") >= 0;
}

// ---------- Photoshop 当前可用字体表缓存（OCR 选字避免挑中「Fonts 里有文件但系统/PS 未加载」的字重） ----------
var g_psFontPsReady = false;
var g_psFontPsMap = {};
var g_psFontPsAt = 0;

function ocrPsFontMapRefresh(cb) {
    var done = (typeof cb === "function") ? cb : function () { };
    if (typeof cs === "undefined" || !cs || typeof cs.evalScript !== "function") { done(false); return; }
    try {
        cs.evalScript("ps_getAvailableFontPs()", function (r) {
            var s = String(r === undefined || r === null ? "" : r);
            if (s && s.indexOf("EvalScript") !== 0) {
                var arr = s.split("|");
                if (arr.length) {
                    var map = {};
                    for (var i = 0; i < arr.length; i++) {
                        var k = String(arr[i] || "").toLowerCase();
                        if (k) map[k] = true;
                    }
                    g_psFontPsMap = map;
                    g_psFontPsReady = true;
                    g_psFontPsAt = Date.now();
                }
            }
            done(g_psFontPsReady);
        });
    } catch (e) { done(false); }
}

function ocrFontInPs(f) {
    if (!f || !f.postScriptName) return false;
    // 还没拿到 PS 字体表时不做过滤，避免误把全部字体当不可用（JSX 侧仍会校验并回读）
    if (!g_psFontPsReady) return true;
    return !!g_psFontPsMap[String(f.postScriptName).toLowerCase()];
}

// 由于缺字换了字体，记录换字体信息供生成后提示：null 表示无需提示
var g_ocrFontPickInfo = null;

function ocrFontLabelOf(f) {
    if (!f) return "";
    return String(f.displayName || f.name || f.family || f.postScriptName || "");
}

function ocrFontGroupKeyOf(ps) {
    try {
        var key = String(ps || "").toLowerCase();
        var list = (typeof fontages !== "undefined" && fontages && fontages.list) ? fontages.list : [];
        for (var i = 0; i < list.length; i++) {
            var it = list[i];
            if (!it || !it.fonts || !it.fonts.length) continue;
            for (var j = 0; j < it.fonts.length; j++) {
                if (String(it.fonts[j].postScriptName || "").toLowerCase() === key) return String(it.groupName || ("#g" + i));
            }
        }
    } catch (e) { }
    return "";
}

function ocrFontLangOverlap(a, b) {
    if (!a || !b) return false;
    var la = a.tags_lang || [], lb = b.tags_lang || [];
    for (var i = 0; i < la.length; i++) {
        for (var j = 0; j < lb.length; j++) {
            if (String(la[i]) && String(la[i]) === String(lb[j])) return true;
        }
    }
    return false;
}

function ocrFontCovers(f, chars) {
    var FF = (typeof FontFolder !== "undefined" && FontFolder) ? FontFolder : null;
    if (!f || !f._cmapRanges || !f._cmapRanges.length || !FF || typeof FF.cmapCoverage !== "function") {
        return { total: chars.length, covered: chars.length, missing: [] };
    }
    try { return FF.cmapCoverage(f._cmapRanges, chars); } catch (e) { }
    return { total: chars.length, covered: chars.length, missing: [] };
}

// 列出生成文字时的候选字体（按优先级去重）：指定 → 上次 → 选中 → 中文字体 → 任意
function ocrCollectGenerateFonts() {
    var out = [], seenPs = {};
    if (typeof fontages === "undefined" || !fontages || !fontages.list) return out;
    function addFont(f) {
        if (!f || !f.postScriptName) return;
        var key = String(f.postScriptName).toLowerCase();
        if (!key || seenPs[key]) return;
        seenPs[key] = true;
        out.push(f);
    }
    function findByPs(ps) {
        if (!ps) return null;
        try {
            if (typeof fontages.findByPSName === "function") {
                var f = fontages.findByPSName(ps);
                if (f && f.postScriptName) return f;
            }
        } catch (e0) { }
        return null;
    }
    // 1) 设置页明确选定的字体
    addFont(findByPs(String((g_settings && g_settings.ocrGenerateFont) || "")));
    // 2) 自动：优先上次使用的字体
    addFont(findByPs(String((g_settings && g_settings.ocrGenerateFontLast) || "")));
    // 3) 当前选中的字体
    var picked = Object.keys(g_pickfont || {});
    for (var p = 0; p < picked.length; p++) {
        try { addFont(fontages.index(String(picked[p]))); } catch (e1) { }
    }
    // 4) 中文字体 → 任意字体（按字体库顺序）
    var list = fontages.list;
    for (var i = 0; i < list.length; i++) {
        var it = list[i];
        if (!it) continue;
        if (it.fonts && it.fonts.length) {
            for (var j = 0; j < it.fonts.length; j++) {
                if (ocrFontIsChinese(it.fonts[j])) addFont(it.fonts[j]);
            }
        } else if (it.postScriptName && ocrFontIsChinese(it)) addFont(it);
    }
    for (var i2 = 0; i2 < list.length; i2++) {
        var it2 = list[i2];
        if (!it2) continue;
        if (it2.fonts && it2.fonts.length) {
            for (var j2 = 0; j2 < it2.fonts.length; j2++) addFont(it2.fonts[j2]);
        } else if (it2.postScriptName) addFont(it2);
    }
    return out;
}

// 生成文字图层使用的字体：按「指定 → 上次 → 选中 → 中文字体 → 任意」的优先级，
// 优先选字形能 100% 覆盖待生成文字的字体（按字体 cmap 检查），避免 PS 静默回退到其它字体；
// 首选缺字时换用覆盖率最高的字体（同字体组 / 同语言标签优先），并在生成后提示。
function ocrPickGenerateFont(text) {
    g_ocrFontPickInfo = null;
    try {
        var target = String(text === undefined || text === null ? "" : text);
        var compact = target.replace(/[\s\r\n]+/g, "");
        var cands = ocrCollectGenerateFonts();
        if (!cands.length) return "";
        var chosen = cands[0];
        if (compact) {
            var covs = [];
            var maxRatio = -1;
            for (var i = 0; i < cands.length; i++) {
                var cv = ocrFontCovers(cands[i], compact);
                var total = cv.total || 0;
                var ratio = total > 0 ? (cv.covered / total) : 1;
                covs.push({ f: cands[i], cov: cv, ratio: ratio, avail: ocrFontInPs(cands[i]) });
                if (ratio > maxRatio) maxRatio = ratio;
            }
            var first = covs[0];
            var firstLabel = ocrFontLabelOf(first.f);
            var exactAvail = null, exactAny = null;
            for (var ie = 0; ie < covs.length; ie++) {
                var ce = covs[ie];
                if (ce.cov.total > 0 && (!ce.cov.missing || !ce.cov.missing.length)) {
                    if (!exactAny) exactAny = ce;
                    if (ce.avail && !exactAvail) { exactAvail = ce; break; }
                }
            }
            if (exactAvail) {
                chosen = exactAvail.f;
                if (first.f !== chosen) {
                    if (!first.avail) {
                        g_ocrFontPickInfo = {
                            requested: firstLabel,
                            chosen: ocrFontLabelOf(chosen),
                            missing: [],
                            chosenMissing: [],
                            fullCover: true,
                            unavailable: true
                        };
                    } else if (first.cov.missing && first.cov.missing.length) {
                        g_ocrFontPickInfo = {
                            requested: firstLabel,
                            chosen: ocrFontLabelOf(chosen),
                            missing: first.cov.missing.slice(0),
                            chosenMissing: [],
                            fullCover: true
                        };
                    }
                }
            } else {
                // 没有任何「100% 覆盖且 PS 可用」的字体：优先在 PS 可用字体里选覆盖率最高的
                // （同字体组 / 同语言标签优先，其次保持原候选优先级）；若一个可用字体都没有则按原优先级选覆盖最高者
                var pool = [];
                for (var ia = 0; ia < covs.length; ia++) if (covs[ia].avail) pool.push(covs[ia]);
                if (!pool.length) pool = covs;
                var poolMax = -1;
                for (var im = 0; im < pool.length; im++) {
                    if (pool[im].ratio > poolMax) poolMax = pool[im].ratio;
                }
                var firstGroup = ocrFontGroupKeyOf(first.f.postScriptName);
                var best = pool[0];
                var bestScore = -1e18;
                for (var k = 0; k < pool.length; k++) {
                    var ck = pool[k];
                    if (ck.ratio < poolMax - 1e-9) continue;
                    var aff = 0;
                    if (firstGroup && ocrFontGroupKeyOf(ck.f.postScriptName) === firstGroup) aff += 2;
                    if (ocrFontLangOverlap(first.f, ck.f)) aff += 1;
                    var sc = aff * 10 - k * 0.001;
                    if (sc > bestScore) { bestScore = sc; best = ck; }
                }
                chosen = best.f;
                var noExact = !exactAny;
                if (!first.avail) {
                    g_ocrFontPickInfo = {
                        requested: firstLabel,
                        chosen: ocrFontLabelOf(chosen),
                        missing: (first.cov.missing || []).slice(0),
                        chosenMissing: (best.cov.missing || []).slice(0),
                        fullCover: false,
                        unavailable: true
                    };
                } else if (noExact) {
                    g_ocrFontPickInfo = {
                        requested: firstLabel,
                        chosen: ocrFontLabelOf(chosen),
                        missing: (first.cov.missing || []).slice(0),
                        chosenMissing: (best.cov.missing || []).slice(0),
                        fullCover: false
                    };
                }
            }
        }
        var chosenPs = String(chosen.postScriptName || "");
        // 记下本次实际用到的字体，下次「自动」优先用它
        if (chosenPs && g_settings && g_settings.ocrGenerateFontLast !== chosenPs) {
            g_settings.ocrGenerateFontLast = chosenPs;
            try { if (typeof saveSettings === "function") saveSettings(); } catch (eSave) { }
        }
        return chosenPs;
    } catch (e) { return ""; }
}

function ocrJoinMissingChars(chars) {
    var s = String((chars || []).join(""));
    if (s.length > 8) s = s.substring(0, 8) + "…";
    return s;
}

// 生成文字图层：onlyIdx 为数字时只生成该段（生成后在图层面板中选中），否则生成全部段落。
// 文字会放回选区原位置（选区 bounds + 段落在选区内的相对 box），并自动折行 / 缩放保证落在选区里。
function ocrGenerateLayers(onlyIdx) {
    if (g_ocrGenerating || g_ocrBusy) return;
    if (!g_ocrData || !g_ocrData.lines || !g_ocrData.lines.length) {
        showToast("没有可生成的文字", "warn");
        return;
    }
    // 手动输入的文字没有选区信息：给一个默认位置，照样能生成到图层面板
    if (!g_ocrSelInfo || !g_ocrSelInfo.bounds || g_ocrSelInfo.bounds.length < 4) {
        g_ocrSelInfo = {
            bounds: [0, 0, 400, 240],
            width: 400,
            height: 240,
            resolution: 72
        };
    }
    // 如果还有正在编辑的行，先保存
    $("#ocr_result .ocr_line.editing").each(function () {
        ocrFinishLineEdit($(this), false);
    });

    var indices = [];
    if (typeof onlyIdx === "number" && onlyIdx >= 0) {
        if (!g_ocrData.lines[onlyIdx]) return;
        indices.push(onlyIdx);
    } else {
        for (var i = 0; i < g_ocrData.lines.length; i++) indices.push(i);
    }
    var payloadLines = [];
    for (var j = 0; j < indices.length; j++) {
        var idx = indices[j];
        var ln = g_ocrData.lines[idx];
        if (!ln) continue;
        var text = String(ln.text === undefined || ln.text === null ? "" : ln.text).replace(/^\s+|\s+$/g, "");
        if (!text || !text.replace(/\s+/g, "")) continue;
        payloadLines.push({
            key: idx,
            layerId: ln.layerId || 0,
            text: text,
            lineTexts: (ln.lineTexts && ln.lineTexts.length) ? ln.lineTexts.slice(0) : null,
            box: ln.box || [0, 0, g_ocrSelInfo.width || 1, g_ocrSelInfo.height || 1],
            absBox: (ln.absBox && ln.absBox.length >= 4) ? ln.absBox.slice(0) : null,
            vertical: !!ln.vertical,
            fontPx: Number(ln.fontPx) || 0,
            fixedBox: !!ln.fromDetectBox
        });
    }
    if (!payloadLines.length) {
        showToast("没有可生成的文字", "warn");
        return;
    }
    var single = (typeof onlyIdx === "number" && onlyIdx >= 0);
    var totalOcrRows = (g_ocrData && g_ocrData.lines) ? g_ocrData.lines.length : 0;
    ocrDispatchGenerateLayers(payloadLines, single, totalOcrRows);
}

// 发送生成请求前先确保拿到最新的 Photoshop 可用字体表（OCR 选字据此排除未安装字重）
function ocrDispatchGenerateLayers(payloadLines, single, totalOcrRows) {
    // 待生成文字全部字符用于字体覆盖检查（cmap）：缺字时自动改用覆盖字体并提示
    var genTextAll = "";
    for (var gt = 0; gt < payloadLines.length; gt++) genTextAll += String(payloadLines[gt].text || "") + "\n";
    g_ocrGenerating = true;
    $("#ocr_generate_all").prop("disabled", true).addClass("busy");
    $(".ocr_line button").prop("disabled", true);

    var startSend = function () {
        var genFontPs = ocrPickGenerateFont(genTextAll);
        var genPickInfo = g_ocrFontPickInfo;
        var hasFixedBoxes = false;
        for (var fx = 0; fx < payloadLines.length; fx++) {
            if (payloadLines[fx].fixedBox) { hasFixedBoxes = true; break; }
        }
        var payload = {
            bounds: g_ocrSelInfo.bounds,
            width: g_ocrSelInfo.width || 0,
            height: g_ocrSelInfo.height || 0,
            resolution: g_ocrSelInfo.resolution || 72,
            font: genFontPs,
            selectMode: "layer",
            // 全部生成、或结果只有这一段（含右键重新生成该段）时允许 JSX 按选区统一排版；
            // 多段结果中右键单独重新生成某一段时保持其原位置，避免占满整个选区
            layoutAll: (!single || totalOcrRows <= 1),
            // 整页找字产生的段落各自带检测框，生成时按各自框定位，不再在并集里重新均匀排列
            fixedBoxes: hasFixedBoxes,
            lines: payloadLines
        };
        ftEvalJsxJson("ps_ocrGenerateTextLayers", payload, function (r) {
            g_ocrGenerating = false;
            $("#ocr_generate_all").prop("disabled", false).removeClass("busy");
            $(".ocr_line button").prop("disabled", false);
            var obj = null;
            try { obj = JSON.parse(String(r === undefined || r === null ? "" : r)); } catch (eParse) { obj = null; }
            if (!obj || !obj.ok) {
                var m = "生成文字失败：" + ((obj && (obj.message || obj.reason)) || "请确认 Photoshop 中已打开文档");
                showToast(m, "error");
                return;
            }
            var layers = obj.layers || [];
            for (var k = 0; k < layers.length; k++) {
                var it = layers[k];
                var idx = Number(it.key);
                if (g_ocrData && g_ocrData.lines && g_ocrData.lines[idx]) {
                    g_ocrData.lines[idx].layerId = it.id;
                }
                var $row = $('.ocr_line[data-idx="' + idx + '"]');
                $row.attr("data-layer", "1");
                $row.find('.ocr_done_badge').addClass("on");
            }
            ocrSessionScheduleSave();
            // 字体提示（精简，只提示一次）：优先报告 JSX 回读到的真实回退；其次报告预检换字体
            if (obj.fontError) {
                showToast("字体「" + obj.fontError + "」未生效，Photoshop 已回退字体", "warn");
            } else if (genPickInfo) {
                if (genPickInfo.unavailable) {
                    showToast("「" + genPickInfo.requested + "」不可用，已改用「" + genPickInfo.chosen + "」", "warn");
                } else {
                    var missTxt = ocrJoinMissingChars(genPickInfo.missing);
                    if (genPickInfo.fullCover) {
                        showToast("「" + genPickInfo.requested + "」缺少 " + missTxt + "，已改用「" + genPickInfo.chosen + "」", "warn");
                    } else {
                        var stillMiss = (genPickInfo.chosenMissing && genPickInfo.chosenMissing.length)
                            ? "（仍缺 " + ocrJoinMissingChars(genPickInfo.chosenMissing) + "）" : "";
                        showToast("「" + genPickInfo.requested + "」缺少 " + missTxt + "，已用覆盖最多的「" + genPickInfo.chosen + "」" + stillMiss, "warn");
                    }
                }
            } else if (obj.fallbackFonts && obj.fallbackFonts.length) {
                var fbNames = [];
                for (var fbi = 0; fbi < obj.fallbackFonts.length && fbi < 2; fbi++) {
                    fbNames.push(String(obj.fallbackFonts[fbi].font || ""));
                }
                showToast("部分字符缺字，PS 已回退为 " + fbNames.join("、"), "warn");
            }
        });
    };

    var stale = !g_psFontPsReady || (Date.now() - g_psFontPsAt > 15000);
    if (stale && typeof cs !== "undefined" && cs && typeof cs.evalScript === "function") {
        var fired = false;
        var go = function () { if (fired) return; fired = true; startSend(); };
        var tm = setTimeout(go, 2500);
        ocrPsFontMapRefresh(function () {
            clearTimeout(tm);
            go();
        });
    } else {
        startSend();
    }
}

$(document).on("click", "#ocr_generate_all", function () {
    if (g_ocrTxtMode) {
        ocrSaveTxtFile();
        return;
    }
    ocrGenerateLayers(null);
});

$(document).on("input", ".ocr_text_edit", function () {
    ocrResizeLineEdit($(this));
});

// 顶部文本框：识别结果会自动放进去；手动修改 / 输入会实时同步到下方段落卡片
// 输入时合并连续按键（防抖 120ms）：长文本下每按一个键都重绘卡片列表 + 行号栏会很卡
$(document).on("input", "#ocr_textbox", function () {
    ocrResizeTextbox();
    if (g_ocrTxtInputTimer) clearTimeout(g_ocrTxtInputTimer);
    g_ocrTxtInputTimer = setTimeout(function () {
        g_ocrTxtInputTimer = 0;
        if (!g_ocrTxtMode) return;
        ocrRenderTxtGutter();
        ocrSyncFromTextbox();
    }, 120);
});

$(document).on("scroll", "#ocr_textbox", function () {
    ocrSyncTxtGutterScroll();
});

$(window).on("resize", function () {
    if (g_ocrTxtMode) ocrRenderTxtGutter();
});

$(document).on("keydown", ".ocr_text_edit", function (e) {
    if (isImeComposing(e)) return;
    var $row = $(this).closest(".ocr_line");
    if (e.which === 13) {
        if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            ocrFinishLineEdit($row, false);
            return false;
        }
        // 普通回车在编辑框里换行，不要把多行文字压成一行
        return true;
    }
    if (e.which === 27) {
        e.preventDefault();
        ocrFinishLineEdit($row, true);
        return false;
    }
});

$(document).on("blur", ".ocr_text_edit", function () {
    ocrFinishLineEdit($(this).closest(".ocr_line"), false);
});

// 每段方向切换：横排 / 竖排（生成文字图层时按该方向创建）
$(document).on("click", ".ocr_dir_btn", function () {
    var $row = $(this).closest(".ocr_line");
    if ($row.hasClass("editing")) ocrFinishLineEdit($row, false);
    var idx = parseInt($row.attr("data-idx"), 10);
    var ln = (g_ocrData && g_ocrData.lines && g_ocrData.lines[idx]) ? g_ocrData.lines[idx] : null;
    if (!ln) return;
    ln.vertical = !ln.vertical;
    // 方向切换后原来的按行折行不再适用，交给生成时按新方向自动折行
    try { delete ln.lineTexts; } catch (eLT) { ln.lineTexts = null; }
    $(this).toggleClass("vertical", !!ln.vertical).text(ln.vertical ? "竖排" : "横排");
    $row.attr("data-vertical", ln.vertical ? "1" : "0");
});

// 清除当前识别结果（选区位置也一起重置）
function ocrClearAllResults() {
    renderOcrIdle();
    ocrSessionScheduleSave();
    try { refWindowSize(); } catch (eR) { }
}

// 「清除」需要二次确认：第一次点击变成「确定」，再点一次才真正清除；
// 没点确定就点了其他位置（或面板失焦），按钮恢复成「清除」
function ocrSetClearConfirm(on) {
    var $btn = $("#ocr_clear");
    if (!$btn.length) return;
    g_ocrClearConfirm = !!on;
    $btn.toggleClass("confirm", g_ocrClearConfirm);
    $btn.find("span").text(g_ocrClearConfirm ? "确定" : "清除");
    $btn.attr("title", g_ocrClearConfirm ? "再点一次确认清除（点击其他位置取消）" : "清除当前内容");
}

function ocrResetClearConfirm() {
    if (!g_ocrClearConfirm) return;
    ocrSetClearConfirm(false);
}

// 当前面板里有没有文字：模块模式看识别结果，TXT 模式看输入框内容
function ocrHasAnyText() {
    if (g_ocrTxtMode) return !!String($("#ocr_textbox").val() || "").replace(/\s+/g, "");
    return !!(g_ocrData && g_ocrData.lines && g_ocrData.lines.length);
}

// 全选当前所有识别文字：模块模式下选中全部文本行，TXT 模式下选中输入框内容
$(document).on("click", "#ocr_select_all", function () {
    if (!ocrHasAnyText()) return;
    if (g_ocrTxtMode) {
        var el = $("#ocr_textbox")[0];
        if (!el) return;
        try { el.focus(); el.select(); } catch (e) { }
        return;
    }
    var lines = (g_ocrData && g_ocrData.lines) ? g_ocrData.lines : [];
    g_ocrSelected = {};
    for (var i = 0; i < lines.length; i++) g_ocrSelected[i] = true;
    g_ocrSelAnchor = 0;
    ocrApplyRowSelection();
});

$(document).on("click", "#ocr_clear", function () {
    if (g_ocrBusy) return;
    if (!ocrHasAnyText()) {
        ocrResetClearConfirm();
        return;
    }
    if (!g_ocrClearConfirm) {
        ocrSetClearConfirm(true);
        return;
    }
    ocrSetClearConfirm(false);
    ocrClearAllResults();
});

// 处于「确定」状态时，点击面板里的其他任何位置都恢复成「清除」
$(document).on("click", function (e) {
    if (!g_ocrClearConfirm) return;
    if ($(e.target).closest("#ocr_clear").length) return;
    ocrResetClearConfirm();
});

// OCR 设置：推理设备
$(document).on("click", ".page8 .ocrset_dev_seg .rp_seg_btn", function () {
    if ($(this).prop("disabled")) return;
    ocrDeviceSet(String($(this).attr("data-device") || "auto"));
});

ocrDeviceRender();

// 快捷键：Ctrl+Enter 开始识别
$(document).on("keydown", function (e) {
    if (typeof currentAppPage === "function" && currentAppPage() !== "ocr") return;
    if (isImeComposing(e)) return;
    var t = e.target || {};
    var tag = String(t.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || t.isContentEditable) return;
    var mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    if (e.which === 13) {
        e.preventDefault();
        runOcrSelection();
        return false;
    }
});
