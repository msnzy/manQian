/* ============================================================================
 * 漫嵌 LaMa 漫画修补面板逻辑
 *
 * - 入口：顶部工具栏「修补图像」按钮打开修补页；
 * - 开始修补：把 Photoshop 当前选区缓存到临时 Alpha 通道，只导出「选区 + 四周余量」的小窗口原图与窗口蒙版（无损 PNG，
 *   在临时副本里裁切导出，不改动用户文档），
 *   调用本地 repair/repair_server.py（端口由 js/local-service.js 动态分配）基于整幅画面推理（不调整选区明暗度/颜色），
 *   再把 RGBA 结果贴回「修补图层」文件夹中的「LaMa_修复」图层；
 * - 修补面板列表：与 PS 里「修补图层」文件夹/子文件夹一一对应：小眼睛切显隐（与文件夹联动）、
 *   单击图层激活并框选对应选区、外层修补选区/文件夹右键可重新修补、文件夹内版本互斥独显、
 *   自动轮询同步 PS 中的变化。
 * ========================================================================== */
(function () {
    "use strict";

    var FT_REPAIR_PORT = 0;  // 当前修补服务端口（由 local-service.js 动态分配）
    var FT_REPAIR_POLL_MS = 3000;

    var g_repairReturn = "main";
    var g_repairOpenAt = 0;
    var g_repairBusy = false;
    var g_repairRunning = false;
    var g_repairSpawnAt = 0;
    var g_repairLayers = [];
    var g_repairCollapsed = {};
    var g_repairActiveName = "";
    var g_repairCtxName = "";
    var g_repairPollTimer = null;
    var g_repairSig = "";
    var g_repairActionSeq = 0;
    var g_repairCompareOn = false;
    var g_repairCompareSnap = null;
    var g_repairGroupVisible = true;
    var g_repairAltOn = false;
    var g_repairAltName = "";
    var g_repairAltSnap = null;

    function rp$(id) { return $("#" + id); }

    function repairJsxCall(fnName, payload, cb) {
        var script = fnName + "(";
        if (payload !== null && payload !== undefined) {
            script += "'" + safeEvalArg(JSON.stringify(payload)) + "'";
        }
        script += ")";
        try {
            ftEvalJsxFresh(script, function (r) {
                var raw = String(r === undefined || r === null ? "" : r);
                var obj = null;
                try { obj = JSON.parse(raw); } catch (e) { obj = null; }
                if (typeof cb === "function") cb(obj, raw);
            });
        } catch (e) {
            if (typeof cb === "function") cb(null, String(e));
        }
    }

    function repairReasonText(res) {
        if (!res) return "Photoshop 没有响应";
        switch (res.reason) {
            case "no-doc": return "请先打开一个 Photoshop 文档";
            case "no-active-layer": return res.message || "请先在 Photoshop 中选中一个图层";
            case "single-version": return res.message || "该修补选区只有一个版本，无需采用";
            case "no-selection": return "请先在 Photoshop 里框选需要修补的区域";
            case "too-small": return "选区太小，请重新框选";
            case "bad-json": return "请求格式异常";
            case "no-output": return "缺少修复结果文件";
            case "no-output-file": return res.message || "修复结果文件不存在";
            case "no-layer": return "找不到对应的修补图层（可能已被删除）";
            case "multi-version": return res.message || "请先为多版本的修补选区选择要采用的版本";
            case "no-layer-selection": return res.message || "无法从该图层读取选区（图层可能为空）";
            case "duplicate-failed": return res.message || "无法把修复图层复制到当前文档";
            default: return res.message || res.reason || "操作失败";
        }
    }

    function repairSetStatus(text, kind) {
        var $s = rp$("repair_status");
        var $t = rp$("repair_status_text");
        if ($t.length) $t.text(text || "准备就绪");
        if (!$s.length) return;
        $s.removeClass("ok warn error busy");
        if (kind === "ok" || kind === "warn" || kind === "error" || kind === "busy") $s.addClass(kind);
    }

    function repairUpdateUI() {
        var busy = !!g_repairBusy;
        var hasLayers = repairCountLayers(g_repairLayers || []) > 0;
        var $run = rp$("repair_run");
        if ($run.length) {
            $run.prop("disabled", busy).toggleClass("busy", busy).toggleClass("is-running", !!g_repairRunning);
            $run.find(".repair_run_label").text(g_repairRunning ? "修补中" : "开始修补");
        }
        rp$("repair_adopt_all_btn").prop("disabled", busy || !hasLayers);
        rp$("repair_compare_btn").prop("disabled", busy || !hasLayers);
    }

    function repairFail(msg) {
        g_repairRunning = false;
        g_repairBusy = false;
        repairSetStatus(msg, "error");
        repairUpdateUI();
        showToast(msg, "error");
    }

    // ---------- 修补参数面板（上下文 / 膨胀 / 羽化 / 最大边 / 推理设备） ----------
    var REPAIR_PARAM_DEFAULTS = { ctx: 448, dilate: 2, feather: 1, maxSide: 1536, device: "auto" };
    var REPAIR_PARAM_LIMITS = { ctx: [0, 1024], dilate: [0, 8], feather: [0, 4], maxSide: [128, 4096] };
    var REPAIR_PARAM_PRESETS = {
        fast: { ctx: 256, dilate: 2, feather: 1, maxSide: 1024 },
        default: { ctx: 448, dilate: 2, feather: 1, maxSide: 1536 },
        fine: { ctx: 640, dilate: 3, feather: 1.5, maxSide: 2048 },
        best: { ctx: 768, dilate: 4, feather: 2, maxSide: 3072 }
    };
    var REPAIR_PRESET_LABELS = { fast: "快速", default: "默认", fine: "精细", best: "最佳" };
    var g_repairHealth = null;      // 最近一次服务端 /health（用于判断 GPU 是否可用）
    var g_repairParamsOpen = false;

    function repairParamClamp(key, v) {
        var lim = REPAIR_PARAM_LIMITS[key] || [0, 1e9];
        var n = Number(v);
        if (!isFinite(n)) return REPAIR_PARAM_DEFAULTS[key];
        n = Math.max(lim[0], Math.min(lim[1], n));
        return key === "feather" ? Math.round(n * 2) / 2 : Math.round(n);
    }

    function repairParamsGet() {
        var src = (typeof g_settings === "object" && g_settings && g_settings.repairParams) || {};
        return {
            ctx: repairParamClamp("ctx", src.ctx),
            dilate: repairParamClamp("dilate", src.dilate),
            feather: repairParamClamp("feather", src.feather),
            maxSide: repairParamClamp("maxSide", src.maxSide),
            device: (src.device === "cpu" || src.device === "gpu") ? src.device : "auto"
        };
    }

    function repairParamsSave(p) {
        if (typeof g_settings !== "object" || !g_settings) return;
        g_settings.repairParams = { ctx: p.ctx, dilate: p.dilate, feather: p.feather, maxSide: p.maxSide, device: p.device };
        if (typeof saveSettings === "function") saveSettings();
    }

    function repairParamsMatchPreset(p) {
        for (var name in REPAIR_PARAM_PRESETS) {
            if (!REPAIR_PARAM_PRESETS.hasOwnProperty(name)) continue;
            var pre = REPAIR_PARAM_PRESETS[name];
            if (p.ctx === pre.ctx && p.dilate === pre.dilate && p.feather === pre.feather && p.maxSide === pre.maxSide) return name;
        }
        return "";
    }

    function repairShortGpuName(name) {
        var raw = String(name || "").trim();
        if (!raw) return "";
        var s = raw
            .replace(/^NVIDIA\s+(GeForce\s+)?/i, "")
            .replace(/^AMD\s+(Radeon\s+)?/i, "")
            .replace(/^Intel(\(R\))?\s+/i, "")
            .trim();
        return s || raw;
    }

    var g_repairCpuModelCache = null;
    function repairCpuModel() {
        if (g_repairCpuModelCache !== null) return g_repairCpuModelCache;
        var model = "";
        try {
            if (typeof require === "function") {
                var osMod = require("os");
                if (osMod && typeof osMod.cpus === "function") {
                    var list = osMod.cpus();
                    if (list && list.length && list[0] && list[0].model) model = String(list[0].model).trim();
                }
            }
        } catch (eCpu) { model = ""; }
        g_repairCpuModelCache = model;
        return model;
    }

    function repairShortCpuName(name) {
        var raw = String(name || "").trim();
        if (!raw) return "";
        var s = raw
            .replace(/^\d+(st|nd|rd|th)\s+Gen\s+/i, "")
            .replace(/^Intel\(R\)\s+/i, "")
            .replace(/^Core\(TM\)\s+/i, "")
            .replace(/^Xeon\(R\)\s+/i, "Xeon ")
            .replace(/^AMD\s+/i, "")
            .replace(/^Ryzen\s+(AMD\s+)?/i, "Ryzen ")
            .replace(/\s+\d+-Core\s+Processor$/i, "")
            .replace(/\s+Processor$/i, "")
            .replace(/\s+CPU\s+@.*$/i, "")
            .trim();
        return s || raw;
    }

    function repairDeviceRender() {
        var p = repairParamsGet();
        var h = g_repairHealth;
        var known = !!h;
        var gpuOk = known && !!h.cuda_available;
        var $gpu = $('.page6 .rp_seg_btn[data-device="gpu"]');
        $gpu.prop("disabled", known && !gpuOk).toggleClass("is-disabled", known && !gpuOk);
        $gpu.attr("title", gpuOk ? "用显卡加速，更快"
            : (known ? "当前显卡不可用" : "正在检测显卡…"));
        var $note = rp$("repair_device_note");
        if (!$note.length) return;
        $note.removeClass("ok warn");
        if (!known) {
            $note.attr("title", "正在检测设备…").text("检测中…");
            return;
        }
        var gpuFull = String(h.device_name || "").trim();
        var gpuShort = repairShortGpuName(gpuFull);
        var cpuFull = repairCpuModel();
        var cpuShort = repairShortCpuName(cpuFull);
        var mode = p.device;
        var text = "";
        var title = "";
        var ok = true;
        if (mode === "gpu") {
            if (!gpuOk) { text = "无显卡"; ok = false; title = "未检测到可用显卡"; }
            else { text = gpuShort || "有显卡"; title = "使用显卡：" + (gpuFull || text); }
        } else if (mode === "cpu") {
            text = cpuShort || "CPU";
            title = "使用 CPU：" + (cpuFull || text);
        } else if (gpuOk) {
            // 自动：按实际会调用的设备显示（有可用显卡显示显卡型号，否则显示 CPU 型号）
            text = gpuShort || "有显卡";
            title = "自动选择显卡：" + (gpuFull || text);
        } else {
            text = cpuShort || "CPU";
            title = "自动选择 CPU：" + (cpuFull || text);
        }
        $note.addClass(ok ? "ok" : "warn").text(text).attr("title", title);
    }

    function repairParamsSyncUI() {
        var p = repairParamsGet();
        var map = { ctx: "repair_ctx", dilate: "repair_dilate", feather: "repair_feather", maxSide: "repair_maxside" };
        for (var key in map) {
            if (!map.hasOwnProperty(key)) continue;
            var $inp = rp$(map[key]);
            if (!$inp.length) continue;
            $inp.val(p[key]);
            var lim = REPAIR_PARAM_LIMITS[key];
            var pct = Math.round((p[key] - lim[0]) / (lim[1] - lim[0]) * 100);
            try { $inp[0].style.setProperty("--rp-pct", pct + "%"); } catch (ePct) { }
            var $v = rp$(map[key] + "_val");
            if ($v.length) $v.text(String(p[key]));
        }
        var preset = repairParamsMatchPreset(p);
        $(".page6 .rp_chip").each(function () {
            $(this).toggleClass("on", String($(this).attr("data-preset") || "") === preset);
        });
        var $sum = rp$("repair_params_sum");
        if ($sum.length) {
            $sum.text(preset ? (REPAIR_PRESET_LABELS[preset] || "自定义") : "自定义");
        }
        $(".page6 .rp_seg_btn").each(function () {
            $(this).toggleClass("on", String($(this).attr("data-device") || "auto") === p.device);
        });
        repairDeviceRender();
    }

    // 服务端返回的 device 字段（每次修补响应都带）：把面板上的设备状态刷新到最新
    function repairNoteDevice(res) {
        if (!res || !res.device) return;
        if (!g_repairHealth) g_repairHealth = {};
        g_repairHealth.device = res.device;
        g_repairHealth.device_name = res.device_name || g_repairHealth.device_name || "";
        repairDeviceRender();
    }

    // ---------- 修补图层列表（与 PS「修补图层」文件夹/子文件夹一一对应） ----------
    function repairRootNum(name) {
        var m = /^修补选区(\d+)/.exec(String(name || ""));
        return m ? parseInt(m[1], 10) : 0;
    }

    function repairVersionNum(name) {
        var m = /^修补选区\d+_(\d+)(?:\s*\[最终\])?$/.exec(String(name || ""));
        return m ? parseInt(m[1], 10) : 0;
    }

    function repairStripFinalName(name) {
        return String(name || "").replace(/\s*\[最终\]\s*$/, "");
    }

    function repairSortByKey(arr, keyFn) {
        for (var i = 0; i < arr.length; i++) {
            for (var j = i + 1; j < arr.length; j++) {
                if (keyFn(arr[j]) < keyFn(arr[i])) { var t = arr[i]; arr[i] = arr[j]; arr[j] = t; }
            }
        }
        return arr;
    }

    function repairCountLayers(items) {
        var n = 0;
        for (var i = 0; i < items.length; i++) {
            var it = items[i] || {};
            if (it.type === "folder") n += repairCountLayers(it.children || []);
            else n++;
        }
        return n;
    }

    function repairBuildLayerRow(rec, isChild, multi) {
        var name = String(rec.name || "");
        var visible = !!rec.visible;
        var $row = $("<div class='repair_layer_row'></div>");
        $row.attr("data-name", name);
        if (!visible) $row.addClass("is-hidden");
        if (g_repairActiveName === name) $row.addClass("active");
        var $eye = $("<i class='repair_layer_eye fa'></i>");
        $eye.addClass(visible ? "fa-eye" : "fa-eye-slash");
        if (!visible) $eye.addClass("off");
        $eye.attr("title", isChild ? "点击单独显示该版本，Alt+点击独显" : (visible ? "点击隐藏该图层，Alt+点击独显" : "点击显示该图层，Alt+点击独显"));
        var $thumb = $("<span class='repair_layer_thumb'><i class='fa fa-paint-brush'></i></span>");
        $thumb.attr("title", "修补图层");
        var $nm = $("<span class='repair_layer_name'></span>");
        $nm.text(name);
        $nm.attr("title", name);
        $row.append($eye).append($thumb).append($nm);
        // 仅当一个修补选区存在多个版本时，才在版本行提供「采用」入口
        if (isChild && multi) {
            var $adopt = $("<i class='repair_layer_adopt fa fa-check'></i>");
            $adopt.attr("title", "采用该版本（只保留此版本）");
            $row.append($adopt);
        }
        if (!isChild) {
            var $more = $("<i class='repair_layer_more fa fa-ellipsis-v'></i>");
            $more.attr("title", "重新修补");
            $row.append($more);
        }
        return $row;
    }

    function repairBuildFolder(rec) {
        var name = String(rec.name || "");
        var visible = !!rec.visible;
        var children = rec.children || [];
        var collapsed = !!g_repairCollapsed[name];
        var $folder = $("<div class='repair_layer_folder'></div>");
        $folder.attr("data-folder", name);
        if (collapsed) $folder.addClass("is-collapsed");
        if (!visible) $folder.addClass("is-hidden-folder");
        var $head = $("<div class='repair_layer_folder_head'></div>");
        $head.attr("data-name", name);
        $head.attr("data-visible", visible ? "1" : "0");
        var $caret = $("<i class='repair_layer_folder_caret fa'></i>").addClass(collapsed ? "fa-caret-right" : "fa-caret-down");
        var $eye = $("<i class='repair_layer_eye fa'></i>").addClass(visible ? "fa-eye" : "fa-eye-slash");
        if (!visible) $eye.addClass("off");
        $eye.attr("title", visible ? "点击隐藏该文件夹，Alt+点击独显" : "点击显示该文件夹，Alt+点击独显");
        var $ficon = $("<i class='repair_layer_folder_icon fa'></i>").addClass(collapsed ? "fa-folder-o" : "fa-folder-open-o");
        var $nm = $("<span class='repair_layer_name'></span>").text(name);
        $nm.attr("title", name);
        var $cnt = $("<span class='repair_layer_folder_count'></span>").text(children.length > 0 ? (children.length + " 版") : "");
        var $fmore = $("<i class='repair_layer_more fa fa-ellipsis-v'></i>");
        $fmore.attr("title", "重新修补");
        $head.append($caret).append($eye).append($ficon).append($nm).append($cnt).append($fmore);
        var $children = $("<div class='repair_layer_folder_children'></div>");
        var sorted = repairSortByKey(children.slice(0), function (r) {
            var v = repairVersionNum(r && r.name);
            return v > 0 ? v : 999999;
        });
        var multi = sorted.length > 1;
        for (var j = 0; j < sorted.length; j++) {
            var crec = sorted[j] || {};
            if (!crec.name) continue;
            var $row = repairBuildLayerRow(crec, true, multi);
            $row.addClass("is-child");
            $children.append($row);
        }
        $folder.append($head).append($children);
        return $folder;
    }

    function repairUpdateEye($eye, visible, isChild, isFolder) {
        visible = !!visible;
        var wantIcon = visible ? "fa-eye" : "fa-eye-slash";
        if (!$eye.hasClass(wantIcon)) {
            $eye.toggleClass("fa-eye", visible).toggleClass("fa-eye-slash", !visible);
        }
        $eye.toggleClass("off", !visible);
        var title;
        if (isFolder) title = visible ? "点击隐藏该文件夹，Alt+点击独显" : "点击显示该文件夹，Alt+点击独显";
        else if (isChild) title = "点击单独显示该版本，Alt+点击独显";
        else title = visible ? "点击隐藏该图层，Alt+点击独显" : "点击显示该图层，Alt+点击独显";
        if ($eye.attr("title") !== title) $eye.attr("title", title);
    }

    function repairSyncRowState($row, visible, isChild) {
        $row.toggleClass("is-hidden", !visible);
        var $eye = $row.children(".repair_layer_eye");
        if ($eye.length) repairUpdateEye($eye, visible, !!isChild, false);
    }

    function repairSyncFolderState($folder, rec) {
        var visible = !!rec.visible;
        $folder.toggleClass("is-hidden-folder", !visible);
        var $head = $folder.children(".repair_layer_folder_head");
        var visAttr = visible ? "1" : "0";
        if ($head.attr("data-visible") !== visAttr) $head.attr("data-visible", visAttr);
        var $headEye = $head.children(".repair_layer_eye");
        if ($headEye.length) repairUpdateEye($headEye, visible, false, true);
        var kids = rec.children || [];
        $folder.children(".repair_layer_folder_children").children(".repair_layer_row").each(function () {
            var $row = $(this);
            var nm = String($row.attr("data-name") || "");
            for (var j = 0; j < kids.length; j++) {
                if (kids[j] && kids[j].name === nm) { repairSyncRowState($row, !!kids[j].visible, true); break; }
            }
        });
    }

    function repairSyncActiveClass() {
        $(".page6 .repair_layer_row").each(function () {
            var nm = String($(this).attr("data-name") || "");
            $(this).toggleClass("active", !!g_repairActiveName && nm === g_repairActiveName);
        });
    }

    function repairNormalizeLayers(items) {
        var arr = (items || []).slice(0);
        repairSortByKey(arr, function (r) {
            var n = repairRootNum(r && r.name);
            return n > 0 ? n : 999999;
        });
        for (var i = 0; i < arr.length; i++) {
            var it = arr[i] || {};
            if (it.type === "folder") {
                it.children = repairSortByKey((it.children || []).slice(0), function (c) {
                    var v = repairVersionNum(c && c.name);
                    return v > 0 ? v : 999999;
                });
            }
        }
        return arr;
    }

    function repairStructureSignature(layers) {
        var parts = [];
        for (var i = 0; i < layers.length; i++) {
            var r = layers[i] || {};
            if (!r.name) continue;
            if (r.type === "folder") {
                var kids = r.children || [];
                var ks = [];
                for (var j = 0; j < kids.length; j++) if (kids[j] && kids[j].name) ks.push(kids[j].name);
                parts.push("F:" + r.name + "[" + ks.join(",") + "]");
            } else {
                parts.push("L:" + r.name);
            }
        }
        return parts.join("|");
    }

    function repairRenderDom() {
        var $wrap = rp$("repair_layers");
        if (!$wrap.length) return;
        $wrap.empty();
        var layers = g_repairLayers || [];
        for (var i = 0; i < layers.length; i++) {
            var rec = layers[i] || {};
            if (!rec.name) continue;
            if (rec.type === "folder") $wrap.append(repairBuildFolder(rec));
            else $wrap.append(repairBuildLayerRow(rec));
        }
    }

    function repairSyncLayerDom(forceRebuild) {
        var $wrap = rp$("repair_layers");
        if (!$wrap.length) return;
        var layers = g_repairLayers || [];
        repairUpdateUI();
        var $empty = rp$("repair_empty");
        var $cnt = rp$("repair_layer_count");
        var total = repairCountLayers(layers);
        if ($cnt.length) {
            var cntText = total ? (total + " 层") : "";
            if ($cnt.text() !== cntText) $cnt.text(cntText);
        }
        if (!layers.length) {
            g_repairSig = "";
            $wrap.empty();
            if ($empty.length) $empty.removeClass("hide");
            return;
        }
        if ($empty.length) $empty.addClass("hide");
        var sig = repairStructureSignature(layers);
        if (forceRebuild || sig !== g_repairSig || !$wrap.children().length) {
            repairRenderDom();
            g_repairSig = sig;
            return;
        }
        // 结构未变：只原地更新显隐/高亮，避免快速点击时整表重建闪烁
        for (var i = 0; i < layers.length; i++) {
            var rec = layers[i] || {};
            if (!rec.name) continue;
            if (rec.type === "folder") {
                var $folder = $wrap.children(".repair_layer_folder").filter(function () { return $(this).attr("data-folder") === rec.name; }).first();
                if ($folder.length) repairSyncFolderState($folder, rec);
            } else {
                var $row = $wrap.children(".repair_layer_row").filter(function () { return $(this).attr("data-name") === rec.name; }).first();
                if ($row.length) repairSyncRowState($row, !!rec.visible, false);
            }
        }
        repairSyncActiveClass();
    }

    function repairRenderLayers() {
        repairSyncLayerDom(true);
    }

    function repairIsChildName(name) {
        var layers = g_repairLayers || [];
        for (var i = 0; i < layers.length; i++) {
            var it = layers[i] || {};
            if (it.type === "folder") {
                var ch = it.children || [];
                for (var j = 0; j < ch.length; j++) if (ch[j] && ch[j].name === name) return true;
            }
        }
        return false;
    }

    function repairApplyVisibilityLocal(name, visible, solo) {
        var layers = g_repairLayers || [];
        for (var i = 0; i < layers.length; i++) {
            var it = layers[i] || {};
            if (it.name === name) {
                it.visible = !!visible;
                if (it.type === "folder" && !visible) {
                    var kids0 = it.children || [];
                    for (var k0 = 0; k0 < kids0.length; k0++) if (kids0[k0]) kids0[k0].visible = false;
                }
            }
            if (it.type === "folder") {
                var kids = it.children || [];
                if (solo && visible) {
                    var matched = false;
                    for (var j = 0; j < kids.length; j++) if (kids[j] && kids[j].name === name) { matched = true; break; }
                    if (matched) {
                        it.visible = true;
                        for (var k = 0; k < kids.length; k++) if (kids[k]) kids[k].visible = (kids[k].name === name);
                    }
                } else {
                    for (var m = 0; m < kids.length; m++) if (kids[m] && kids[m].name === name) kids[m].visible = !!visible;
                }
            }
        }
        repairSyncLayerDom(false);
    }

    function repairApplyLayers(res) {
        if (!res || typeof res.layers === "undefined") return;
        g_repairLayers = repairNormalizeLayers(res.layers || []);
        if (typeof res.groupVisible !== "undefined") g_repairGroupVisible = !!res.groupVisible;
        if (g_repairActiveName && !repairFindItemByName(g_repairLayers, g_repairActiveName)) {
            g_repairActiveName = "";
        }
        repairSyncLayerDom(false);
    }

    function repairRefreshLayers(cb) {
        var seq = g_repairActionSeq;
        repairJsxCall("ps_repairListLayers", {}, function (res) {
            if (seq === g_repairActionSeq && res && res.ok) {
                repairApplyLayers(res);
            }
            if (typeof cb === "function") cb(res);
        });
    }

    function repairSetLayerVisible(name, visible, solo) {
        repairWithTemporaryModesCleared(function () {
            var seq = ++g_repairActionSeq;
            // 先本地即时更新（无闪烁），再以 Photoshop 返回结果为准
            repairApplyVisibilityLocal(name, !!visible, solo);
            var payload = { name: name, visible: !!visible };
            if (solo) payload.solo = true;
            repairJsxCall("ps_repairSetLayerVisible", payload, function (res) {
                if (seq !== g_repairActionSeq) return;
                if (res && res.ok) {
                    repairApplyLayers(res);
                } else {
                    showToast("切换显示状态失败：" + repairReasonText(res), "error");
                    repairRefreshLayers();
                }
            });
        });
    }

    function repairActivateLayer(name) {
        repairWithTemporaryModesCleared(function () {
            var seq = ++g_repairActionSeq;
            g_repairActiveName = name;
            if (repairIsChildName(name)) {
                repairApplyVisibilityLocal(name, true, true);
            } else {
                repairSyncActiveClass();
            }
            repairJsxCall("ps_repairActivateLayer", { name: name }, function (res) {
                if (seq !== g_repairActionSeq) return;
                if (res && res.ok) {
                    g_repairActiveName = name;
                    repairApplyLayers(res);
                    repairSetStatus("已选中 " + name, "ok");
                } else {
                    showToast("选择修补图层失败：" + repairReasonText(res), "error");
                    repairRefreshLayers();
                }
            });
        });
    }

    function repairCloseContextMenu() {
        rp$("repair_ctx_menu").addClass("hide");
        g_repairCtxName = "";
    }

    // ---------- 对比原图 / Alt+眼睛独显 / 采用与全部采用 ----------
    function repairUpdateCompareUI() {
        var $b = rp$("repair_compare_btn");
        if ($b.length) {
            $b.toggleClass("on", !!g_repairCompareOn).attr("aria-pressed", g_repairCompareOn ? "true" : "false");
            $b.attr("title", g_repairCompareOn ? "再点一下恢复修补图层" : "隐藏修补结果看原图");
        }
        var $t = rp$("repair_compare_text");
        if ($t.length) $t.text(g_repairCompareOn ? "退出对比" : "对比原图");
        $(".page6").toggleClass("is-comparing", !!g_repairCompareOn);
    }

    function repairUpdateAltUI() {
        $(".page6").toggleClass("is-alt-solo", !!g_repairAltOn);
    }

    // 记录当前面板可见性状态（随 JSX stop 调用传回，避免依赖 ExtendScript 跨调用全局状态）
    function repairBuildVisibilitySnapshot() {
        var items = [];
        var layers = g_repairLayers || [];
        for (var i = 0; i < layers.length; i++) {
            var it = layers[i] || {};
            if (!it.name) continue;
            if (it.type === "folder") {
                items.push({ name: it.name, visible: !!it.visible, isFolder: true });
                var ch = it.children || [];
                for (var j = 0; j < ch.length; j++) {
                    if (ch[j] && ch[j].name) items.push({ name: ch[j].name, visible: !!ch[j].visible, isFolder: false });
                }
            } else {
                items.push({ name: it.name, visible: !!it.visible, isFolder: false });
            }
        }
        return { groupVisible: (typeof g_repairGroupVisible === "boolean") ? g_repairGroupVisible : true, items: items };
    }

    // 若临时预览（对比原图/Alt 独显）开启，先恢复原状态再执行动作，保证三种功能互不冲突
    function repairWithTemporaryModesCleared(fn) {
        if (typeof fn !== "function") return;
        if (g_repairAltOn) {
            repairAltSoloStop(function () { repairWithTemporaryModesCleared(fn); });
            return;
        }
        if (g_repairCompareOn) {
            repairCompareStop(true, function () { repairWithTemporaryModesCleared(fn); });
            return;
        }
        fn();
    }

    function repairCompareStart() {
        if (g_repairBusy || g_repairCompareOn) return;
        g_repairCompareSnap = repairBuildVisibilitySnapshot();
        g_repairCompareOn = true;
        repairUpdateCompareUI();
        repairSetStatus("对比原图中（再点一次恢复）");
        var seq = ++g_repairActionSeq;
        repairJsxCall("ps_repairCompareStart", {}, function (res) {
            if (seq !== g_repairActionSeq) return;
            if (!res || !res.ok) {
                g_repairCompareOn = false;
                g_repairCompareSnap = null;
                repairUpdateCompareUI();
                repairSetStatus("准备就绪");
                showToast("对比原图失败：" + repairReasonText(res), "error");
            }
        });
    }

    function repairCompareStop(silent, cb) {
        var snap = g_repairCompareSnap;
        g_repairCompareOn = false;
        g_repairCompareSnap = null;
        repairUpdateCompareUI();
        var seq = ++g_repairActionSeq;
        repairJsxCall("ps_repairCompareStop", { snapshot: snap }, function (res) {
            if (res && res.ok) repairApplyLayers(res);
            if (seq === g_repairActionSeq) {
                if (res && res.ok) { if (!silent) repairSetStatus("已恢复显示", "ok"); }
                else if (!silent) showToast("退出对比失败：" + repairReasonText(res), "error");
            }
            if (typeof cb === "function") cb();
        });
    }

    function repairToggleCompare() {
        if (g_repairBusy) return;
        if (g_repairCompareOn) { repairCompareStop(); return; }
        if (g_repairAltOn) {
            repairAltSoloStop(function () { if (!g_repairBusy) repairCompareStart(); });
            return;
        }
        repairCompareStart();
    }

    // ---------- Alt + 点击小眼睛独显（再次 Alt+点击同一眼睛恢复） ----------
    function repairAltSoloToggle(name) {
        if (g_repairBusy || !name) return;
        if (g_repairAltOn && g_repairAltName === name) {
            repairAltSoloStop();
            return;
        }
        function doSolo() {
            if (g_repairBusy || !name) return;
            if (!g_repairAltOn) g_repairAltSnap = repairBuildVisibilitySnapshot();
            g_repairAltOn = true;
            g_repairAltName = name;
            repairUpdateAltUI();
            var seq = ++g_repairActionSeq;
            repairJsxCall("ps_repairAltSoloStart", { name: name }, function (res) {
                if (!res || !res.ok || res.active === false) {
                    if (seq === g_repairActionSeq) {
                        g_repairAltOn = false;
                        g_repairAltName = "";
                        g_repairAltSnap = null;
                        repairUpdateAltUI();
                        showToast("独显失败：" + repairReasonText(res), "error");
                    }
                    return;
                }
                if (seq === g_repairActionSeq) {
                    repairApplyLayers(res);
                    repairSyncActiveClass();
                    if (g_repairAltOn) repairSetStatus("独显：" + name, "ok");
                }
            });
        }
        if (g_repairCompareOn) repairCompareStop(true, doSolo);
        else doSolo();
    }

    function repairAltSoloStop(cb) {
        if (!g_repairAltOn) {
            if (typeof cb === "function") cb();
            return;
        }
        var snap = g_repairAltSnap;
        g_repairAltOn = false;
        g_repairAltName = "";
        g_repairAltSnap = null;
        repairUpdateAltUI();
        var seq = ++g_repairActionSeq;
        repairJsxCall("ps_repairAltSoloStop", { snapshot: snap }, function (res) {
            if (res && res.ok) repairApplyLayers(res);
            if (seq === g_repairActionSeq && res && res.ok) repairSetStatus("已恢复显示", "ok");
            if (typeof cb === "function") cb();
        });
    }

    // ---------- 采用 / 全部采用 ----------
    function repairAdoptVersion(name) {
        if (g_repairBusy || !name) return;
        repairWithTemporaryModesCleared(function () {
            if (g_repairBusy) return;
            var seq = ++g_repairActionSeq;
            repairJsxCall("ps_repairAdoptVersion", { name: name }, function (res) {
                if (seq !== g_repairActionSeq) return;
                if (res && res.ok) {
                    var adopted = res.layerName || name;
                    g_repairActiveName = adopted;
                    repairApplyLayers(res);
                    repairSetStatus("已采用 " + adopted, "ok");
                } else {
                    showToast("采用失败：" + repairReasonText(res), "error");
                }
            });
        });
    }

    function repairAdoptAll() {
        if (g_repairBusy) return;
        repairWithTemporaryModesCleared(function () {
            if (g_repairBusy) return;
            g_repairBusy = true;
            repairUpdateUI();
            repairSetStatus("正在采用…", "busy");
            var seq = ++g_repairActionSeq;
            repairJsxCall("ps_repairAdoptAll", { configDir: getConfigDir() }, function (res) {
                if (seq !== g_repairActionSeq) return;
                g_repairBusy = false;
                repairUpdateUI();
                if (res && res.ok) {
                    g_repairActiveName = res.layerName || "";
                    repairApplyLayers(res);
                    repairSetStatus(res.merged
                        ? ("已全部采用（" + (Number(res.adoptedCount) || 0) + "）并合并为智能对象" + (res.mergedName ? ("「" + res.mergedName + "」") : ""))
                        : ("已全部采用（" + (Number(res.adoptedCount) || 0) + "）"), "ok");
                } else {
                    repairFail("采用失败：" + repairReasonText(res));
                }
            });
        });
    }

    function repairFindParentFolderOfChild(name) {
        var layers = g_repairLayers || [];
        for (var i = 0; i < layers.length; i++) {
            var it = layers[i] || {};
            if (it.type !== "folder") continue;
            var ch = it.children || [];
            for (var j = 0; j < ch.length; j++) {
                if (ch[j] && ch[j].name === name) return it;
            }
        }
        return null;
    }

    function repairOpenContextMenu(name, x, y) {
        var $m = rp$("repair_ctx_menu");
        if (!$m.length) return;
        var item = repairFindItemByName(g_repairLayers || [], name) || {};
        var isFolder = (item.type === "folder");
        var isChild = repairIsChildName(name);
        var canRegen = !isChild;
        var canAdopt = false;
        if (isChild) {
            var pf = repairFindParentFolderOfChild(name);
            canAdopt = !!(pf && (pf.children || []).length > 1);
        }
        if (!canRegen && !canAdopt) {
            repairCloseContextMenu();
            return;
        }
        g_repairCtxName = name;
        $m.find(".repair_ctx_item[data-act='regen']").toggleClass("hide", !canRegen);
        $m.find(".repair_ctx_item[data-act='adopt']").toggleClass("hide", !canAdopt);
        var w = 150, h = 76;
        var winW = (typeof window !== "undefined" && window.innerWidth) ? window.innerWidth : 320;
        var winH = (typeof window !== "undefined" && window.innerHeight) ? window.innerHeight : 600;
        var left = Math.max(4, Math.min(x, winW - w));
        var top = Math.max(4, Math.min(y, winH - h));
        $m.css({ left: left + "px", top: top + "px" }).removeClass("hide");
    }

    function repairPageVisible() {
        try {
            if (typeof currentAppPage === "function") return currentAppPage() === "repair";
        } catch (e) { }
        try {
            var $p = $(".page6");
            return $p.length > 0 && $p.is(":visible");
        } catch (e2) { return false; }
    }

    function repairOnWindowFocus() {
        if (!g_repairBusy && !g_repairCompareOn && !g_repairAltOn && repairPageVisible()) repairRefreshLayers();
    }
    function repairStartPoll() {
        if (g_repairPollTimer) return;
        g_repairPollTimer = setInterval(function () {
            if (typeof document !== "undefined" && document.hidden) return;
            if (g_repairBusy || g_repairCompareOn || g_repairAltOn) return;
            if (!repairPageVisible()) return;
            repairRefreshLayers();
        }, FT_REPAIR_POLL_MS);
        // 窗口重新获得焦点时立即同步一次（在 PS 图层面板删除/改名后能马上反映）
        $(window).off("focus.ftrepair").on("focus.ftrepair", repairOnWindowFocus);
        if (typeof window.__ftRegisterCleanup === "function") {
            window.__ftRegisterCleanup(function () {
                try { if (g_repairPollTimer) clearInterval(g_repairPollTimer); } catch (e1) { }
                g_repairPollTimer = null;
                try { $(window).off("focus.ftrepair"); } catch (e2) { }
            });
        }
    }

    function repairStopPoll() {
        if (g_repairPollTimer) {
            try { clearInterval(g_repairPollTimer); } catch (eSp) { }
            g_repairPollTimer = null;
        }
    }
    window.repairStopPoll = repairStopPoll;

    // ---------- 本地 LaMa 修补服务（由 js/local-service.js 统一管理：动态端口 / 令牌 / 运行时快速回退） ----------
    function repairEnsureServer(cb) {
        if (typeof cb !== "function") cb = function () { };
        if (!window.FTLocalService || !window.FTLocalService.ensureService) {
            cb(new Error("本地服务管理器缺失（js/local-service.js 未加载）"));
            return;
        }
        var spec = {
            name: "repair",
            label: "LaMa 修补",
            serviceName: "manqian-repair",
            script: ocrExtensionRoot() + "/model/repair/repair_server.py",
            extensionRoot: ocrExtensionRoot(),
            configDir: getConfigDir(),
            stateKey: "repairPort",
            logFile: "repair-server.log",
            healthPath: "/health",
            ready: function (obj) { return !!(obj && obj.ok && obj.ready); },
            fatal: function (obj) { return (obj && obj.error) ? String(obj.error) : ""; },
            startupTimeoutMs: 30000
        };
        window.FTLocalService.ensureService(spec, function (err, res) {
            if (window.__ftAppUnloading) return;
            if (err) { cb(err); return; }
            FT_REPAIR_PORT = res.port;
            cb(null, res.health);
        });
    }

    function repairNewJobId() {
        return "job-" + Date.now() + "-" + Math.floor(Math.random() * 1000000);
    }

    // 每次修补使用独立 job 目录：roi.png / mask.png / out_*.png 不再跨面板互相覆盖
    function repairGetWorkDir(jobId) {
        var fs = ocrNodeRequire("fs");
        var dir = getConfigDir() + "/repair";
        if (jobId) dir += "/" + String(jobId).replace(/[^A-Za-z0-9_-]/g, "");
        try {
            if (fs) {
                if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
                return dir;
            }
        } catch (e) { }
        return "";
    }

    function repairCleanOldOutputs(dir) {
        try {
            var fs = ocrNodeRequire("fs");
            if (!fs) return;
            var names = fs.readdirSync(dir) || [];
            for (var i = 0; i < names.length; i++) {
                if (/^out_.*\.png$/i.test(names[i])) {
                    try { fs.unlinkSync(dir + "/" + names[i]); } catch (e1) { }
                }
            }
        } catch (e2) { }
    }

    // 仅清理超过 30 分钟的历史 job 目录，正在进行的其它面板作业不受影响
    function repairPruneOldJobs(rootDir, activeJobId) {
        try {
            var fs = ocrNodeRequire("fs");
            if (!fs || !fs.existsSync(rootDir)) return;
            var names = fs.readdirSync(rootDir) || [];
            var cutoff = Date.now() - 30 * 60 * 1000;
            for (var i = 0; i < names.length; i++) {
                var nm = names[i];
                if (!/^job-\d+-\d+$/.test(nm) || nm === activeJobId) continue;
                var p = rootDir + "/" + nm;
                try {
                    var st = fs.statSync(p);
                    if (!st.isDirectory() || st.mtimeMs >= cutoff) continue;
                    var files = fs.readdirSync(p) || [];
                    for (var j = 0; j < files.length; j++) {
                        try { fs.unlinkSync(p + "/" + files[j]); } catch (eF) { }
                    }
                    try { fs.rmdirSync(p); } catch (eRm) { }
                } catch (eSt) { }
            }
        } catch (ePrune) { }
    }

    // ---------- 修补流水线：导出选区 → 启动服务 → 推理 → 贴回 ----------
    function repairStartPipeline(opts) {
        opts = opts || {};
        var regenLayerName = String(opts.regenLayerName || "");
        var jobId = repairNewJobId();
        repairPruneOldJobs(getConfigDir() + "/repair", jobId);
        var workDir = repairGetWorkDir(jobId);
        if (!workDir) {
            repairFail("无法创建修补临时目录");
            return;
        }
        repairCleanOldOutputs(workDir);

        // 后台预热服务，与 PS 导出选区并行
        setTimeout(function () { repairEnsureServer(function (err, health) { if (!err && health) { g_repairHealth = health; repairDeviceRender(); } }); }, 0);

        repairSetStatus(regenLayerName ? "重新修补中…" : "修补中…", "busy");

        var prepPayload = { exportDir: workDir };
        repairJsxCall("ps_repairPrepare", prepPayload, function (prep, rawPrep) {
            if (!prep || !prep.ok) {
                repairFail("准备选区失败：" + repairReasonText(prep));
                return;
            }
            var outPath = workDir + "/out_" + Date.now() + ".png";
            repairEnsureServer(function (err, health) {
                if (!err && health) { g_repairHealth = health; repairDeviceRender(); }
                if (err) {
                    repairFail("修补服务不可用：" + err.message);
                    return;
                }
                var rp = repairParamsGet();
                var reqBody = {
                    image_path: prep.imagePath,
                    mask_path: prep.maskPath,
                    output_path: outPath,
                    debug: true,
                    max_side: rp.maxSide,
                    device: rp.device
                };
                // 图像在文档里的原点（整幅导出时为 [0,0]）：服务端据此把 paste_rect 换算回文档坐标
                if (prep.origin && prep.origin.length >= 2) {
                    reqBody.origin = [Number(prep.origin[0]) || 0, Number(prep.origin[1]) || 0];
                }
                // 首次修补与重新修补都使用面板上方的当前参数（上下文 / 膨胀 / 羽化）
                reqBody.ctx = rp.ctx;
                reqBody.dilate_px = rp.dilate;
                reqBody.feather_px = rp.feather;
                ocrHttpPort(FT_REPAIR_PORT, "POST", "/repair", reqBody, 600000, function (err2, res, raw2, statusCode) {
                    if (err2 || !res) {
                        repairFail("修补请求失败：" + (err2 ? err2.message : ("HTTP " + statusCode)));
                        return;
                    }
                    if (!res.ok) {
                        if (res.loading) repairFail("LaMa 模型正在加载，请稍后重试");
                        else repairFail("修补失败：" + (res.error || "未知错误"));
                        return;
                    }
                    repairNoteDevice(res);
                    repairSetStatus("应用中…", "busy");
                    var applyPayload = {
                        outputPath: res.output_path,
                        pasteRect: res.paste_rect
                    };
                    if (regenLayerName) applyPayload.regenLayerName = regenLayerName;
                    repairJsxCall("ps_repairApply", applyPayload, function (appRes, rawApp) {
                        if (!appRes || !appRes.ok) {
                            repairFail("贴回图层失败：" + repairReasonText(appRes));
                            return;
                        }
                        g_repairRunning = false;
                        g_repairBusy = false;
                        var finalName = appRes.layerName || "";
                        var finalFolder = appRes.folderName || "";
                        g_repairActiveName = finalName;
                        if (finalFolder) g_repairCollapsed[finalFolder] = false;
                        repairSetStatus(appRes.regen ? ("已重新修补 " + finalName) : ("已生成 " + finalName), "ok");
                        repairUpdateUI();
                        repairRefreshLayers();
                    });
                });
            });
        });
    }

    // ---------- 开始修补 / 重新修补 ----------
    function repairGenerate() {
        if (g_repairBusy) return;
        repairWithTemporaryModesCleared(function () {
            if (g_repairBusy) return;
            g_repairBusy = true;
            g_repairRunning = true;
            repairUpdateUI();
            repairStartPipeline({});
        });
    }

    function repairFindItemByName(items, name) {
        for (var i = 0; i < items.length; i++) {
            var it = items[i] || {};
            if (it.name === name) return it;
            if (it.type === "folder") {
                var ch = it.children || [];
                for (var j = 0; j < ch.length; j++) {
                    if (ch[j] && ch[j].name === name) return ch[j];
                }
            }
        }
        return null;
    }

    function repairRegenerateLayer(name) {
        if (g_repairBusy) return;
        if (!name) return;
        repairWithTemporaryModesCleared(function () {
            if (g_repairBusy) return;
            // 目标若是外层「修补选区N」文件夹：取当前可见版本（否则取最新一版）来加载该选区的选区
            var activateName = name;
            var item = repairFindItemByName(g_repairLayers || [], name);
            if (item && item.type === "folder") {
                var ch = item.children || [];
                var pick = null, last = null;
                for (var i = 0; i < ch.length; i++) {
                    var c = ch[i] || {};
                    if (!c.name) continue;
                    last = c;
                    if (c.visible && !pick) pick = c;
                }
                if (pick) activateName = pick.name;
                else if (last) activateName = last.name;
            }
            g_repairBusy = true;
            g_repairRunning = true;
            repairUpdateUI();
            repairSetStatus("重新修补中…", "busy");
            repairJsxCall("ps_repairActivateLayer", { name: activateName }, function (res) {
                if (!res || !res.ok) {
                    repairFail("载入图层选区失败：" + repairReasonText(res));
                    return;
                }
                g_repairActiveName = activateName;
                repairApplyLayers(res);
                repairStartPipeline({ regenLayerName: name });
            });
        });
    }

    function repairClearSelection() {
        if (!g_repairActiveName) return;
        g_repairActiveName = "";
        repairSyncActiveClass();
    }

    // ---------- 页面进入 / 返回 ----------
    function openRepairPage() {
        if (typeof currentAppPage === "function" && currentAppPage() === "repair") return;
        g_repairOpenAt = Date.now();
        g_repairReturn = (typeof currentAppPage === "function" && currentAppPage() === "settings") ? "settings" : "main";
        if (typeof showAppPage === "function") showAppPage("repair");
        try { ftEvalJsxFresh("ps_ocrSelectLassoTool()", function () { }); } catch (eLasso) { }
        repairSetStatus("准备就绪");
        repairRefreshLayers();
        repairStartPoll();
        setTimeout(function () {
            repairEnsureServer(function (err, health) {
                if (!err && health) { g_repairHealth = health; repairDeviceRender(); }
            });
        }, 250);
    }

    $(document).on("click", "#repair_buttom", function () {
        openRepairPage();
    });

    $(document).on("click", ".repair_return", function () {
        if (g_repairBusy) {
            showToast("正在修补中，请稍候", "warn");
            return;
        }
        repairCloseContextMenu();
        repairClearSelection();
        if (typeof showAppPage === "function") showAppPage(g_repairReturn === "settings" ? "settings" : "main");
    });

    $(document).on("click", "#repair_run", function () {
        // 从主界面入口切进来时，同一次点击可能落到同位置的「开始修补」按钮上；只允许进入后手动点击
        if (Date.now() - g_repairOpenAt < 450) return;
        repairGenerate();
    });

    // ---- 修补参数面板：展开 / 收起、滑块、预设、恢复默认、推理设备 ----
    $(document).on("click", "#repair_params_toggle", function () {
        g_repairParamsOpen = !g_repairParamsOpen;
        $(this).attr("aria-expanded", g_repairParamsOpen ? "true" : "false");
        rp$("repair_params").toggleClass("hide", !g_repairParamsOpen);
        if (g_repairParamsOpen) repairParamsSyncUI();
    });

    $(document).on("input", ".page6 .rp_range", function () {
        var key = String($(this).attr("data-param") || "");
        if (!REPAIR_PARAM_LIMITS.hasOwnProperty(key)) return;
        var p = repairParamsGet();
        p[key] = repairParamClamp(key, this.value);
        repairParamsSave(p);
        repairParamsSyncUI();
    });

    $(document).on("click", ".page6 .rp_chip", function () {
        var name = String($(this).attr("data-preset") || "");
        var pre = REPAIR_PARAM_PRESETS[name];
        if (!pre) return;
        var p = repairParamsGet();
        p.ctx = pre.ctx; p.dilate = pre.dilate; p.feather = pre.feather; p.maxSide = pre.maxSide;
        repairParamsSave(p);
        repairParamsSyncUI();
    });

    $(document).on("click", "#repair_params_reset", function () {
        var p = repairParamsGet();
        p.ctx = REPAIR_PARAM_DEFAULTS.ctx;
        p.dilate = REPAIR_PARAM_DEFAULTS.dilate;
        p.feather = REPAIR_PARAM_DEFAULTS.feather;
        p.maxSide = REPAIR_PARAM_DEFAULTS.maxSide;
        repairParamsSave(p);
        repairParamsSyncUI();
    });

    $(document).on("click", ".page6 .rp_seg_btn", function () {
        if ($(this).prop("disabled")) return;
        var d = String($(this).attr("data-device") || "auto");
        var p = repairParamsGet();
        p.device = (d === "cpu" || d === "gpu") ? d : "auto";
        repairParamsSave(p);
        repairParamsSyncUI();
    });

    // 对比原图：切换显示原图 / 恢复修补图层
    $(document).on("click", "#repair_compare_btn", function () { repairToggleCompare(); });

    // 采用 / 全部采用：鼠标按下就立即响应（避免第一次点击只被面板 / 窗口聚焦吃掉），
    // click 仅作键盘 / 兼容入口；同一动作 450ms 内去重，不会重复执行
    var g_repairAdoptGuard = {};
    function repairAdoptOnce(key, fn) {
        var now = Date.now();
        if (g_repairAdoptGuard[key] && now - g_repairAdoptGuard[key] < 450) return;
        g_repairAdoptGuard[key] = now;
        if (typeof fn === "function") fn();
    }

    function repairHandleAdoptVersion(name) {
        if (!name) return;
        repairAdoptOnce("ver:" + name, function () {
            if (g_repairBusy) return;
            repairAdoptVersion(name);
        });
    }

    function repairHandleAdoptAll() {
        repairAdoptOnce("all", function () {
            if (g_repairBusy) return;
            repairAdoptAll();
        });
    }

    // 全部采用
    $(document).on("mousedown", "#repair_adopt_all_btn", function (e) {
        if (e.button !== undefined && e.button !== 0) return;
        repairHandleAdoptAll();
    });
    $(document).on("click", "#repair_adopt_all_btn", function () { repairHandleAdoptAll(); });

    // 采用（仅多版本修补选区显示）
    $(document).on("mousedown", ".page6 .repair_layer_adopt", function (e) {
        if (e.button !== undefined && e.button !== 0) return;
        var name = String($(this).closest(".repair_layer_row").attr("data-name") || "");
        repairHandleAdoptVersion(name);
    });
    $(document).on("click", ".page6 .repair_layer_adopt", function (e) {
        e.preventDefault();
        e.stopPropagation();
        var name = String($(this).closest(".repair_layer_row").attr("data-name") || "");
        repairHandleAdoptVersion(name);
    });

    // Esc 退出对比 / 关闭菜单
    $(document).on("keydown", function (e) {
        var key = e.key || "";
        if (key === "Escape") {
            if (g_repairCompareOn) repairCompareStop();
            if (!rp$("repair_ctx_menu").hasClass("hide")) repairCloseContextMenu();
        }
    });

    // 点击空白区域（面板内 / 面板外）取消修补图层选中
    $(document).on("mousedown", function (e) {
        if (!repairPageVisible()) return;
        var $t = $(e.target);
        if ($t.closest(".repair_layer_row, .repair_layer_folder_head, .repair_layer_eye, .repair_layer_more, .repair_layer_adopt, #repair_ctx_menu, .repair_ctx_item, #repair_run, #repair_compare_btn, #repair_adopt_all_btn, .repair_return").length) return;
        repairClearSelection();
    });
    $(window).on("blur", function () { repairClearSelection(); });
    $(document).on("visibilitychange", function () { if (document.hidden) repairClearSelection(); });

    // 文件夹头部小眼睛：Alt+左键独显；普通点击切换整个「修补选区N」文件夹的显示/隐藏
    $(document).on("click", ".page6 .repair_layer_folder_head .repair_layer_eye", function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (g_repairBusy) return;
        var $head = $(this).closest(".repair_layer_folder_head");
        var name = String($head.attr("data-name") || "");
        if (!name) return;
        var alt = !!(e.altKey || (e.originalEvent && e.originalEvent.altKey));
        if (alt) { repairAltSoloToggle(name); return; }
        var wantVisible = $head.attr("data-visible") !== "1";
        repairSetLayerVisible(name, wantVisible);
    });

    // 点击文件夹头部：折叠 / 展开（只影响面板显示，不同步 PS；原地切换 class，避免重建闪烁）
    $(document).on("click", ".page6 .repair_layer_folder_head", function (e) {
        if (g_repairBusy) return;
        var $head = $(this);
        var name = String($head.attr("data-name") || "");
        if (!name) return;
        var $folder = $head.closest(".repair_layer_folder");
        if (!$folder.length) return;
        var collapsed = !$folder.hasClass("is-collapsed");
        g_repairCollapsed[name] = collapsed;
        $folder.toggleClass("is-collapsed", collapsed);
        $head.find(".repair_layer_folder_caret").toggleClass("fa-caret-right", collapsed).toggleClass("fa-caret-down", !collapsed);
        $head.find(".repair_layer_folder_icon").toggleClass("fa-folder-o", collapsed).toggleClass("fa-folder-open-o", !collapsed);
    });

    // 小眼睛：Alt+左键独显；文件夹内子项互斥独显；其余切换显示/隐藏
    $(document).on("click", ".page6 .repair_layer_eye", function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (g_repairBusy) return;
        if ($(this).closest(".repair_layer_folder_head").length) return;
        var $row = $(this).closest(".repair_layer_row");
        var name = String($row.attr("data-name") || "");
        if (!name) return;
        var alt = !!(e.altKey || (e.originalEvent && e.originalEvent.altKey));
        if (alt) { repairAltSoloToggle(name); return; }
        if ($row.hasClass("is-child")) {
            repairSetLayerVisible(name, true, true); // 互斥独显：只显示当前项
            return;
        }
        var wantVisible = $row.hasClass("is-hidden"); // 当前隐藏→点击后显示
        repairSetLayerVisible(name, wantVisible);
    });

    // 行尾/文件夹头「更多」按钮：打开与右键相同的操作菜单（仅外层可用）
    $(document).on("click", ".page6 .repair_layer_more", function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (g_repairBusy) return;
        var $row = $(this).closest(".repair_layer_row");
        if ($row.length && $row.hasClass("is-child")) return;
        if (!$row.length) $row = $(this).closest(".repair_layer_folder_head");
        var name = String($row.attr("data-name") || "");
        if (!name) return;
        var rect = this.getBoundingClientRect ? this.getBoundingClientRect() : { left: 0, bottom: 0 };
        if ($row.length) {
            g_repairActiveName = name;
            repairSyncActiveClass();
        }
        repairOpenContextMenu(name, rect.left - 110, rect.bottom + 4);
    });

    // 单击行：激活图层并框选该图层对应选区（文件夹内子项同时互斥独显）
    $(document).on("click", ".page6 .repair_layer_row", function (e) {
        if (g_repairBusy) return;
        var name = String($(this).attr("data-name") || "");
        if (!name) return;
        repairActivateLayer(name);
    });

    // 右键：外层可重新修补，多版本子项可「采用」
    $(document).on("contextmenu", ".page6 .repair_layer_row", function (e) {
        e.preventDefault();
        if (g_repairBusy) return;
        var name = String($(this).attr("data-name") || "");
        if (!name) return;
        g_repairActiveName = name;
        repairSyncActiveClass();
        repairOpenContextMenu(name, e.clientX || e.pageX || 0, e.clientY || e.pageY || 0);
    });

    // 右键外层修补选区文件夹：重新修补
    $(document).on("contextmenu", ".page6 .repair_layer_folder_head", function (e) {
        e.preventDefault();
        if (g_repairBusy) return;
        var name = String($(this).attr("data-name") || "");
        if (!name) return;
        repairOpenContextMenu(name, e.clientX || e.pageX || 0, e.clientY || e.pageY || 0);
    });

    $(document).on("click", ".page6 .repair_ctx_item", function (e) {
        e.preventDefault();
        e.stopPropagation();
        var act = String($(this).attr("data-act") || "");
        var name = g_repairCtxName;
        repairCloseContextMenu();
        if (act === "regen" && name) repairRegenerateLayer(name);
        else if (act === "adopt" && name) repairHandleAdoptVersion(name);
    });

    $(document).on("click", function () {
        if (!rp$("repair_ctx_menu").hasClass("hide")) repairCloseContextMenu();
    });

    // 初始化 UI 状态
    $(function () {
        repairUpdateUI();
        repairUpdateCompareUI();
        repairUpdateAltUI();
        repairSetStatus("准备就绪");
        repairRefreshLayers();
        repairStartPoll();
        repairParamsSyncUI();
    });
})();
