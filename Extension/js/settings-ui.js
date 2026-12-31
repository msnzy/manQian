/* ============================================================================
 * 漫嵌：设置页与输入/标签栏控制（settings）
 *
 * 负责设置页大类标题同步、输入框轻度清洗、输入法组合状态跟踪（IME）、
 * 标签栏「更多」展开/收起与显隐控制。
 * 由 js/main.js 按功能拆分而来；脚本按顺序加载于 main.js 之前，仍共享全局函数/变量，
 * 保留原函数名与事件委托，兼容 CEP 11（仅 ES5 语法）。
 * ========================================================================== */

//------------------setting page-----------


function displayDIYTagsName() {
    // 栏标题统一由大类名称决定（比老的 tagNames 更新、更一致）
    ensureTagGroups();
    var groups = g_settings.tagGroups;
    for (var i = 0; i < groups.length; i++) {
        setBarTitle("#" + categoryBarId(groups[i].id), groups[i].name);
    }
}

// 标签输入框的轻度清洗（中文逗号 → 英文逗号、压缩连续空格）
// 注意：绝不能在输入法组合过程中重设 value，否则会打断组合、表现为「打不出字」
$(document).on("input", ".cook_inp, .edit_tags", function (e) {
    var el = e.target;

    // 预览文字 / 搜索框保留用户原始输入（空格有意义），不做清洗
    if ($(el).hasClass("preview_text") || $(el).hasClass("search_inp")) return;

    var oe = e.originalEvent;
    if (inputCPLock || (oe && oe.isComposing)) return;

    var v = el.value;
    // 只有真的含有需要清洗的字符时才重设 value
    if (!/[，、]|  /.test(v)) return;

    var nv = v.replace(/[，、]/g, ",").replace(/ +/g, " ");
    if (nv !== v) el.value = nv;
});



var inputCPLock = false;

// 统一在所有文本输入框上跟踪输入法组合状态
var g_imeSelector = ".cook_inp, .edit_tags, .tm_inp, .tm_rename, .gn_rename";

$(document).on("compositionstart", g_imeSelector, function (e) {
    inputCPLock = true;
});

$(document).on("compositionend", g_imeSelector, function (e) {
    inputCPLock = false;
    // 输入法上屏后再刷新一次列表（组合期间跳过了刷新）
    if ($(e.target).hasClass("preview_text")) fontlistDisplayFromPreview(true);
});

// 兜底：输入框失去焦点时复位组合状态。
// 某些输入法/场景下可能只发 compositionstart 不发 compositionend，
// 状态卡住会让之后所有「回车确认」都失效。
$(document).on("blur focusout", g_imeSelector, function () {
    inputCPLock = false;
    if (typeof g_previewComposing !== "undefined") g_previewComposing = false;
});



/*var node = document.querySelector('.search_inp');
var cpLock = false;
node.addEventListener('compositionstart', function(){
    ftDebug("compositionstart")
    cpLock = true;
})
node.addEventListener('compositionend', function(){
    cpLock = false;
    ftDebug("compositionend")
})
node.addEventListener('input', function(){
    if(!cpLock)ftDebug(this.value);
});*/

// ========== 标签栏显示/隐藏 ==========
// 主界面大类超过设定数量时，用顶部的「更多」图标按钮展开 / 收起（状态会记住）
$(document).on("click", "#barmore_buttom", function () {
    // 立即翻转「要展开还是要收起」的意图，避免动画期间连点时状态错乱
    var wantExpand = !g_settings.tagBarsExpanded;
    g_settings.tagBarsExpanded = wantExpand;
    saveSettings();

    // 打断上一次还没播完的动画（同时作废旧定时器），连点再快也只播最新这一次
    resetCollapsingBars();

    if (wantExpand) {
        // 展开：先切状态，再把刚出现的几行依次淡入
        var $incoming = $(".chosebar_box > .chosebar.bar-collapsed");
        applyCategoryBarLimit();
        animateCategoryBarsIn($incoming);
        scheduleOverHeightCheck();
        if (typeof refWindowSize === "function") refWindowSize();
        return;
    }

    // 收起：要折叠的几行先平滑卷起，动画结束后再真正折叠
    var plan = categoryBarPlan();
    var $outgoing = $();
    for (var i = plan.limit; i < plan.visible.length; i++) {
        $outgoing = $outgoing.add($("#" + categoryBarId(plan.visible[i].id)));
    }

    collapseBarsSmoothly($outgoing, function () {
        applyCategoryBarLimit();
        scheduleOverHeightCheck();
        if (typeof refWindowSize === "function") refWindowSize();
    });
});

// 设置页：是否显示「更多」按钮（单个按钮切换）
$(document).on("click", "#tagmore_toggle", function () {
    g_settings.tagMoreEnabled = !g_settings.tagMoreEnabled;
    if (!g_settings.tagMoreEnabled) {
        g_settings.tagBarsExpanded = false;
        resetCollapsingBars();
    }
    saveSettings();
    syncTagMoreControls();
    applyCategoryBarLimit();
    showOverHeightBut();
    if (typeof refWindowSize === "function") refWindowSize();
});

// 「更多」数量输入 / 滚轮连续调整时：视觉刷新合并到下一帧，只做一次重排
var g_tagMoreRefreshPending = false;
function scheduleTagMoreRefresh() {
    if (g_tagMoreRefreshPending) return;
    g_tagMoreRefreshPending = true;
    requestAnimationFrame(function () {
        g_tagMoreRefreshPending = false;
        if (!g_settings.tagMoreEnabled) return;
        applyCategoryBarLimit();
        showOverHeightBut();
        if (typeof refWindowSize === "function") refWindowSize();
    });
}

$(document).on("input change", "#tagmore_limit", function () {
    var n = parseInt(this.value, 10);
    if (!isFinite(n)) return;
    n = Math.max(1, Math.min(20, n));
    g_settings.tagMoreLimit = n;
    saveSettings();
    if (g_settings.tagMoreEnabled) scheduleTagMoreRefresh();
});

$(document).on("blur", "#tagmore_limit", function () {
    // 失焦时把输入框回正为合法值
    this.value = Math.round(g_settings.tagMoreLimit) || g_barMoreDefaultLimit;
});

// 数字框不显示上下箭头，改成鼠标滚轮调整（滚一格 ±1，范围 1–20）
// 直接绑在元素上而不是 document：新版 Chromium 把 document 上的 wheel 监听
// 默认当成 passive，preventDefault 会失效，滚轮会连带滚动整页设置。
$("#tagmore_limit").on("wheel", function (e) {
    var oe = e.originalEvent || e;
    // 阻止页面跟着滚（输入框自己吃掉这次滚轮）
    e.preventDefault();
    e.stopPropagation();

    // 不同设备 / 浏览器给的方向既可能是 deltaY，也可能是 wheelDelta
    var delta = 0;
    if (typeof oe.deltaY === "number" && oe.deltaY !== 0) delta = oe.deltaY;
    else if (typeof oe.wheelDelta === "number" && oe.wheelDelta !== 0) delta = -oe.wheelDelta;
    if (!delta) return;

    var cur = parseInt(this.value, 10);
    if (!isFinite(cur)) cur = Math.round(g_settings.tagMoreLimit) || g_barMoreDefaultLimit;

    var n = Math.max(1, Math.min(20, cur + (delta > 0 ? -1 : 1)));
    if (n === cur) {
        this.value = n;      // 到边界时也把非数字输入回正
        return;
    }

    this.value = n;
    g_settings.tagMoreLimit = n;
    saveSettings();
    if (g_settings.tagMoreEnabled) scheduleTagMoreRefresh();
});

// 标签栏最终显隐全部交给 applyCategoryBarLimit 统一处理。
// 旧的 hiddenBars / .toggle_bar_btn 机制早已没有对应 DOM，且 syncBarToggleButtons
// 会在写入后立刻清空状态，属于遗留死代码，已移除；
// 现在真正生效的是 tagGroups[].hiddenBar（设置页右键菜单，随设置一起持久化）。
function applyBarVisibility() {
    applyCategoryBarLimit();
}

/* ============================================================================
 * 设置页「OCR 生成图层字体」选择器（从 js/main.js 拆出）
 * 数据来自 fontages.list（只列 Fonts 字体库里的字体）；卡片 + 内联搜索面板 + 事件绑定。
 * ========================================================================== */

// ========== 设置页「OCR 生成图层字体」选择器 ==========
// 与定位字体、字体检测、当前文档字体一样，这里只列出 Fonts 字体库里的字体（数据来自 fontages.list）。
// UI：卡片式当前字体 + 内联搜索面板（分组、PostScript 提示、选中勾、空态引导），窄面板也能完整显示。
var g_ocrFontPickerEntries = [];
var g_ocrFontPickerSeen = {};
var g_ocrFontPickerQuery = "";

function ocrGenerateFontStyleLabel(style) {
    var s = String(style || "").trim();
    if (!s) return "";
    var low = s.toLowerCase();
    if (low === "regular" || low === "normal" || low === "roman" || low === "book") return "";
    var MAP = {
        thin: "极细", extralight: "极细", ultralight: "极细", light: "细体",
        medium: "中等", semibold: "半粗", demibold: "中粗", bold: "粗体",
        extrabold: "特粗", ultrabold: "特粗", heavy: "特粗", black: "黑体",
        italic: "斜体", oblique: "斜体"
    };
    return MAP[low] || s;
}

function ocrGenerateFontDisplayName(f) {
    if (!f) return "";
    var displayName = $.trim(String(f.displayName || ""));
    if (displayName) return displayName;
    var fam = $.trim(String(f.family || ""));
    var name = $.trim(String(f.name || ""));
    var ps = $.trim(String(f.postScriptName || ""));
    var label = fam || name || ps;
    var rawStyle = $.trim(String(f.style || ""));
    if (!rawStyle) return label;
    var szh = ocrGenerateFontStyleLabel(rawStyle);
    if (!szh) return label;
    // family 已经包含字重（如 Bold / 粗体）时不重复追加
    if (label.toLowerCase().indexOf(rawStyle.toLowerCase()) !== -1 || label.indexOf(szh) !== -1) return label;
    return label + " " + szh;
}

// 收集 Fonts 字体库里的字体选项（保留原顺序与分组；value 用 postScriptName）
function collectOcrGenerateFontEntries() {
    var entries = [];
    var seen = Object.create(null);
    function addFont(f, groupName) {
        if (!f || !f.postScriptName) return;
        var ps = String(f.postScriptName);
        if (!ps || seen[ps]) return;
        seen[ps] = true;
        entries.push({
            type: "font",
            ps: ps,
            label: ocrGenerateFontDisplayName(f),
            family: String(f.displayName || f.family || ""),
            name: String(f.name || ""),
            style: String(f.style || ""),
            group: String(groupName || "")
        });
    }
    var list = (typeof fontages !== "undefined" && fontages && fontages.list) ? fontages.list : [];
    for (var i = 0; i < list.length; i++) {
        var it = list[i];
        if (!it) continue;
        if (it.fonts && it.fonts.length) {
            var gname = String(it.groupName || "字体组");
            for (var j = 0; j < it.fonts.length; j++) addFont(it.fonts[j], gname);
        } else {
            addFont(it, "");
        }
    }
    return { entries: entries, seen: seen };
}

function ocrFontSearchMatches(entry, kw) {
    if (!kw) return true;
    var hay = String(entry.label || "") + " " + String(entry.ps || "") + " " + String(entry.family || "") + " " + String(entry.name || "");
    if (hay.toLowerCase().indexOf(kw) !== -1) return true;
    // 与主搜索一致：支持拼音首字母 / 假名罗马音（如 hk 搜「华康」）
    if (/[a-z0-9]/i.test(kw)) {
        try {
            if (typeof strToPinyinStr === "function") {
                var arr = strToPinyinStr(entry.label || "");
                for (var i = 0; i < arr.length; i++) {
                    if (String(arr[i]).toLowerCase().indexOf(kw) !== -1) return true;
                }
            }
        } catch (ePy) { }
        try {
            if (typeof strToKanaStr === "function") {
                if (String(strToKanaStr(entry.label || "")).toLowerCase().indexOf(kw) !== -1) return true;
            }
        } catch (eKana) { }
    }
    return false;
}

function renderOcrGenerateFontOptions(keyword) {
    var $menu = $("#ocr_generate_font_menu");
    if (!$menu.length) return;
    var kw = $.trim(String(keyword === undefined || keyword === null ? "" : keyword)).toLowerCase();
    g_ocrFontPickerQuery = kw;
    var current = String((g_settings && g_settings.ocrGenerateFont) || "");
    var entries = g_ocrFontPickerEntries || [];
    var html = [];

    // 自动（优先上次使用的字体）
    html.push('<button type="button" class="ocrgf_opt ocrgf_auto' + (!current ? " on" : "") +
        '" data-value="" role="option" aria-selected="' + (!current ? "true" : "false") + '">' +
        '<span class="ocrgf_opt_ico"><i class="fa fa-history"></i></span>' +
        '<span class="ocrgf_opt_body">' +
        '<span class="ocrgf_opt_name">自动（优先上次使用的字体）</span>' +
        '<span class="ocrgf_opt_desc">OCR 生成时优先使用上次使用的字体</span>' +
        '</span><span class="ocrgf_check"><i class="fa fa-check"></i></span></button>');
    html.push('<div class="ocrgf_sep"></div>');
    if (current && !g_ocrFontPickerSeen[current]) {
        html.push('<button type="button" class="ocrgf_opt on" data-value="' + escapeHtml(current) +
            '" role="option" aria-selected="true">' +
            '<span class="ocrgf_opt_ico"><i class="fa fa-exclamation-triangle"></i></span>' +
            '<span class="ocrgf_opt_body">' +
            '<span class="ocrgf_opt_name">已移除的字体（生成时回退为自动）</span>' +
            '</span><span class="ocrgf_check"><i class="fa fa-check"></i></span></button>');
    }

    var shown = 0;
    var lastGroup = null;
    for (var i = 0; i < entries.length; i++) {
        var e = entries[i];
        if (!e || e.type !== "font") continue;
        if (kw && !ocrFontSearchMatches(e, kw)) continue;
        if (e.group !== lastGroup) {
            if (e.group) {
                html.push('<div class="ocrgf_group ocrgf_user">' + escapeHtml(e.group) + '</div>');
            }
            lastGroup = e.group;
        }
        shown++;
        var on = !!current && e.ps === current;
        // 只显示字体组名（不显示 PostScript 名；搜索仍可用 PostScript 匹配）
        var desc = e.group ? e.group : "";
        html.push('<button type="button" class="ocrgf_opt ocrgf_user' + (on ? " on" : "") +
            '" data-value="' + escapeHtml(e.ps) + '" role="option" aria-selected="' + (on ? "true" : "false") +
            '" title="' + escapeHtml(e.label) + '">' +
            '<span class="ocrgf_opt_ico"><i class="fa fa-font"></i></span>' +
            '<span class="ocrgf_opt_body">' +
            '<span class="ocrgf_opt_name">' + escapeHtml(e.label) + '</span>' +
            (desc ? '<span class="ocrgf_opt_desc">' + escapeHtml(desc) + '</span>' : '') +
            '</span><span class="ocrgf_check"><i class="fa fa-check"></i></span></button>');
    }

    if (!entries.length) {
        html.push('<div class="ocrgf_empty"><b>Fonts 字体库还没有字体</b>' +
            '请点击上方「字体库 → 安装字体」，或把字体文件拖入面板 / 放进 Fonts 文件夹后再选择。</div>');
    } else if (!shown && kw) {
        html.push('<div class="ocrgf_empty">没有匹配的字体<br>试试字体名、PostScript 名或拼音首字母</div>');
    }

    $menu.html(html.join(""));
    try { $menu[0].scrollTop = 0; } catch (eScroll) { }
    var total = entries.length;
    var countText = total
        ? (kw ? ("找到 " + shown + " / " + total + " 个字体") : ("共 " + total + " 个字体"))
        : "字体库为空";
    $("#ocr_generate_font .ocrgf_count").text(countText);
}

// 重绘设置页「OCR 生成图层字体」选择器卡片与选项
function fillOcrGenerateFontPicker() {
    var $root = $("#ocr_generate_font");
    if (!$root.length) return;
    var current = String((g_settings && g_settings.ocrGenerateFont) || "");
    var data = collectOcrGenerateFontEntries();
    g_ocrFontPickerEntries = data.entries;
    g_ocrFontPickerSeen = data.seen;
    var entries = data.entries;

    var curLabel = "自动（优先上次字体）";
    var curSub = "优先使用上次生成文字用的字体";
    if (current) {
        var found = null;
        for (var i = 0; i < entries.length; i++) {
            if (entries[i].ps === current) { found = entries[i]; break; }
        }
        if (found) {
            curLabel = found.label;
            curSub = found.group ? ("字体组：" + found.group) : "来自 Fonts 字体库";
        } else {
            curLabel = "（已移除的字体，将回退为自动）";
            curSub = "该字体已不在字体库中";
        }
    }
    $root.toggleClass("has-value", !!current);
    var $val = $root.find(".ocrgf_value");
    var $sub = $root.find(".ocrgf_sub");
    // 字体名 / PostScript 是用户数据：加 ocrgf_user 让 i18n 跳过简繁转换；「自动」的说明保持界面文案
    $val.toggleClass("ocrgf_user", !!current);
    $sub.toggleClass("ocrgf_user", !!current);
    $val.text(curLabel);
    $sub.text(curSub);

    renderOcrGenerateFontOptions($root.hasClass("open") ? $("#ocr_generate_font_search").val() : "");
}

function ocrGenerateFontMenuOpen(open) {
    var $root = $("#ocr_generate_font");
    if (!$root.length) return;
    $root.toggleClass("open", !!open);
    $("#ocr_generate_font_btn").attr("aria-expanded", open ? "true" : "false");
    var $panel = $("#ocr_generate_font_panel");
    $panel.toggleClass("hide", !open);
    if (open) {
        $("#ocr_generate_font_search").val("");
        renderOcrGenerateFontOptions("");
        // 直接把菜单滚到当前选中项（同步执行）：之前用定时器延迟滚动会先闪一帧顶部，还会把设置页一起滚动
        try {
            var menu = document.getElementById("ocr_generate_font_menu");
            if (menu) {
                var on = menu.querySelector(".ocrgf_opt.on");
                if (on) {
                    var mr = menu.getBoundingClientRect();
                    var or = on.getBoundingClientRect();
                    var top = menu.scrollTop + (or.top - mr.top) - (menu.clientHeight - or.height) / 2;
                    var maxTop = menu.scrollHeight - menu.clientHeight;
                    if (maxTop < 0) maxTop = 0;
                    if (!(top > 0)) top = 0;
                    if (top > maxTop) top = maxTop;
                    menu.scrollTop = top;
                } else {
                    menu.scrollTop = 0;
                }
            }
        } catch (eSc) { }
    } else {
        $("#ocr_generate_font_search").val("");
    }
}

$(document).on("click", "#ocr_generate_font_btn", function (e) {
    e.preventDefault();
    e.stopPropagation();
    ocrGenerateFontMenuOpen(!$("#ocr_generate_font").hasClass("open"));
});

$(document).on("click", "#ocr_generate_font_close", function (e) {
    e.preventDefault();
    e.stopPropagation();
    ocrGenerateFontMenuOpen(false);
});

$(document).on("click", "#ocr_generate_font_menu .ocrgf_opt", function (e) {
    e.preventDefault();
    e.stopPropagation();
    g_settings.ocrGenerateFont = String($(this).attr("data-value") || "");
    saveSettings();
    ocrGenerateFontMenuOpen(false);
    fillOcrGenerateFontPicker();
});

$(document).on("input", "#ocr_generate_font_search", function () {
    renderOcrGenerateFontOptions($(this).val());
});

$(document).on("click", function (e) {
    if (!$(e.target).closest("#ocr_generate_font").length) ocrGenerateFontMenuOpen(false);
});

$(document).on("keydown", function (e) {
    if (e.which === 27 && $("#ocr_generate_font").hasClass("open")) {
        ocrGenerateFontMenuOpen(false);
    }
});

/* ========== 备份：全量导出 / 导入（设置 + Fonts 字体库）+ 恢复默认 ========== */
function ftSettingsPickPath(res) {
    if (!res) return "";
    if (res.err !== undefined && res.err !== 0) return "";
    var d = res.data;
    if (d === undefined || d === null) return "";
    if (Object.prototype.toString.call(d) === "[object Array]") return String(d[0] || "");
    return String(d || "");
}

function ftBackupStamp() {
    var d = new Date();
    function p2(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + "-" + p2(d.getHours()) + p2(d.getMinutes());
}

function ftDesktopDir() {
    try {
        var osMod = require("os");
        var home = osMod.homedir ? osMod.homedir() : (process.env.USERPROFILE || "");
        var d = String(home || "").replace(/\\/g, "/").replace(/\/+$/, "") + "/Desktop";
        var fsMod = require("fs");
        if (!fsMod.existsSync(d)) fsMod.mkdirSync(d, { recursive: true });
        return d;
    } catch (e) { }
    try { return String(process.env.USERPROFILE || "").replace(/\\/g, "/").replace(/\/+$/, "") + "/Desktop"; } catch (e2) { return ""; }
}

function ftFormatSize(bytes) {
    var n = Number(bytes) || 0;
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + " MB";
    if (n >= 1024) return (n / 1024).toFixed(1) + " KB";
    return n + " B";
}

function ftElapsed(t0) {
    return ((Date.now() - t0) / 1000).toFixed(1) + "s";
}

// 面板内确认弹层（替代系统 JavaScript Confirm 框）；onCancel 可选，取消/关闭时调用
// opts.danger=true：危险操作确认（取消蓝色、确认红色；恢复默认两级确认都使用该样式）
function ftShowConfirm(title, message, onConfirm, onCancel, opts) {
    var danger = !!(opts && opts.danger);
    $(".ft_confirm_mask").remove();
    var html = '<div class="ft_confirm_mask' + (danger ? " ft_confirm_danger" : "") + '">' +
        '<div class="ft_confirm_box" role="dialog">' +
        '<div class="ft_confirm_title">' + escapeHtml(title) + '</div>' +
        '<div class="ft_confirm_msg">' + escapeHtml(message).replace(/\n/g, "<br>") + '</div>' +
        '<div class="ft_confirm_btns">' +
        '<button type="button" class="ft_confirm_cancel">取消</button>' +
        '<button type="button" class="ft_confirm_ok">确认</button>' +
        '</div></div></div>';
    var $mask = $(html).appendTo("body");
    var done = false;
    function close(ok) {
        if (done) return;
        done = true;
        $(document).off("keydown.ftconfirm");
        $mask.remove();
        if (!ok && onCancel) { try { onCancel(); } catch (eC) { } }
    }
    $mask.on("click", ".ft_confirm_cancel", function () { close(false); });
    $mask.on("click", ".ft_confirm_ok", function () {
        close(true);
        if (onConfirm) onConfirm();
    });
    $mask.on("mousedown", function (e) { if (e.target === $mask[0]) close(false); });
    $(document).on("keydown.ftconfirm", function (e) {
        if (e.which === 27 || e.keyCode === 27) close(false);
    });
}

// 递归删除目录内的全部内容，保留目录本身（空 Fonts 文件夹由 getFontsFolderPath 确保存在）
function ftRmContents(dir) {
    if (!dir) return 0;
    var removed = 0;
    try {
        var fsMod = require("fs");
        function rm(path) {
            var st = fsMod.lstatSync(path);
            if (st.isDirectory() && !st.isSymbolicLink()) {
                var kids = fsMod.readdirSync(path);
                for (var i = 0; i < kids.length; i++) rm(path + "/" + kids[i]);
                fsMod.rmdirSync(path);
            } else {
                fsMod.unlinkSync(path);
            }
        }
        var entries = fsMod.readdirSync(dir);
        for (var i = 0; i < entries.length; i++) {
            try { rm(dir + "/" + entries[i]); removed++; } catch (e1) { }
        }
        if (!fsMod.existsSync(dir)) fsMod.mkdirSync(dir, { recursive: true });
        return removed;
    } catch (e) { }
    try {
        if (!window.cep || !window.cep.fs) return 0;
        var r = window.cep.fs.readdir(dir);
        var names = (r && r.err === 0 && r.data) ? r.data : [];
        for (var j = 0; j < names.length; j++) {
            var p = dir + "/" + names[j];
            try {
                var st2 = window.cep.fs.stat(p);
                if (st2 && st2.err === 0 && st2.data && st2.data.isDirectory) window.cep.fs.deleteDir(p);
                else window.cep.fs.deleteFile(p);
                removed++;
            } catch (e2) { }
        }
        mkdirp(dir);
    } catch (e3) { }
    return removed;
}

// 调用内置运行时执行 tools/backup.py：kind = "export" | "import"
function ftBackupRun(kind, zipPath, cb) {
    var cp = null;
    try { cp = (typeof require === "function") ? require("child_process") : null; } catch (e) { cp = null; }
    if (!cp) { cb("当前环境不支持调用备份工具（缺少 Node）"); return; }
    var launch = (window.FTLocalService && window.FTLocalService.pythonLaunch)
        ? window.FTLocalService.pythonLaunch(ftProgramBaseDir(), {}) : null;
    if (!launch || !launch.exe) { cb("找不到内置 Python 运行时"); return; }
    var script = String(ftProgramBaseDir() || "").replace(/\\/g, "/") + "/tools/backup.py";
    var args = [script, kind === "export" ? "--export" : "--import", zipPath,
        "--config", getConfigDir(), "--fonts", getFontsFolderPath()];
    try {
        cp.execFile(launch.exe, args, { env: launch.env, timeout: 900000, maxBuffer: 1024 * 1024 }, function (err, stdout, stderr) {
            var out = String(stdout || "").trim();
            var obj = null;
            try { obj = JSON.parse(out); } catch (eP) { obj = null; }
            if (!obj) { cb(String(stderr || (err && err.message) || err || "备份工具没有返回结果").slice(0, 200)); return; }
            if (!obj.ok) { cb(obj.error || "操作失败"); return; }
            cb(null, obj);
        });
    } catch (e) { cb(String(e)); }
}

$(document).on("click", "#settings_export_btn", function (e) {
    e.preventDefault();
    var desk = ftDesktopDir();
    var path = "";
    var hasDlg = false;
    try {
        hasDlg = !!(window.cep && window.cep.fs && typeof window.cep.fs.showSaveDialogEx === "function");
    } catch (e0) { hasDlg = false; }
    if (hasDlg) {
        var r = null;
        try {
            r = window.cep.fs.showSaveDialogEx("导出漫嵌备份", desk, ["zip"], "manqian-backup-" + ftBackupStamp() + ".zip");
        } catch (eDlg) {
            showToast("打开保存对话框失败：" + eDlg, "warn");
            return;
        }
        // 用户取消（err 为 8 或其它非 0 错误码，或者没有返回路径）：直接结束，不导出、不使用默认路径
        if (!r || (r.err !== undefined && r.err !== 0 && r.err !== 8)) {
            if (r && r.err !== undefined && r.err !== 0 && r.err !== 8) showToast("选择导出位置失败：" + r.err, "warn");
            return;
        }
        path = ftSettingsPickPath(r);
        if (!path) return;
    } else {
        // 非 CEP 环境（预览 / 测试）兜底：默认保存到桌面
        path = desk || getConfigDir();
        if (!path) { showToast("找不到可保存备份的位置", "error"); return; }
        path += "/manqian-backup-" + ftBackupStamp() + ".zip";
    }
    if (!/\.zip$/i.test(path)) path += ".zip";
    // 导出提示固定贴在面板下方居中，避免居中卡片遮挡备份按钮；sticky 让它一直显示到导出结束
    showToast("正在导出备份…", "", true);
    var t0 = Date.now();
    ftBackupRun("export", path, function (err, obj) {
        if (err) { showToast("导出备份失败：" + err, "error"); return; }
        showToast("已导出 " + ftFormatSize(obj.size) + "（字体 " + obj.fonts + " 个文件），用时 " + ftElapsed(t0), "ok");
    });
});

var g_ftBackupTempZipPath = "";

function ftCleanupBackupTempZip() {
    var p = g_ftBackupTempZipPath;
    g_ftBackupTempZipPath = "";
    if (!p) return;
    try { require("fs").unlinkSync(p); } catch (e) { }
}

// 导入备份后原地热应用：重新读取设置并刷新标签栏 / 字体列表，不重启面板、保留当前页面
// 用 quiet 增量刷新 + 单帧恢复滚动/尺寸，避免整表重排造成界面抖动
function ftApplyImportedBackupLive(done) {
    var settingsSig = "";
    try { settingsSig = JSON.stringify(g_settings || {}); } catch (eSig) { }
    var scrollSel = [".fontlist", ".chosebar_box", ".page3", "#fontcheck_result"];
    var scrollSnap = {};
    function saveScroll() {
        for (var i = 0; i < scrollSel.length; i++) {
            var el = document.querySelector(scrollSel[i]);
            scrollSnap[scrollSel[i]] = el ? el.scrollTop : 0;
        }
    }
    function restoreScroll() {
        for (var i = 0; i < scrollSel.length; i++) {
            var el = document.querySelector(scrollSel[i]);
            if (el && scrollSnap[scrollSel[i]]) el.scrollTop = scrollSnap[scrollSel[i]];
        }
    }
    try {
        saveScroll();
        if (document.body) document.body.classList.add("ft-importing");
        if (typeof loadSettings === "function") loadSettings();
        var settingsChanged = true;
        try { settingsChanged = (JSON.stringify(g_settings || {}) !== settingsSig); } catch (eSig2) { }
        // 兼容旧备份里的 fontages.json（收藏 / 标签 / 分组顺序）；新备份以 Fonts/Fonts.json 为准，再由 refurFontags 扫描合并
        try {
            if (typeof g_lastFontagesJson !== "undefined") g_lastFontagesJson = null;
            var loadedFa = (typeof loadFontages === "function") ? loadFontages(getConfigDir() + "/fontages.json", true) : false;
            if (!loadedFa && typeof Fontages === "function") fontages = new Fontages();
        } catch (eF) { }
        if (settingsChanged) {
            if (typeof ensureTagGroups === "function") ensureTagGroups();
            if (typeof ensureCategoryBars === "function") ensureCategoryBars();
            if (typeof displayDIYTagsName === "function") displayDIYTagsName();
            if (typeof initUIFromSettings === "function") initUIFromSettings();
            if (typeof renderTagManage === "function") renderTagManage();
            if (typeof syncTagMoreControls === "function") syncTagMoreControls();
            if (typeof applyBarVisibility === "function") applyBarVisibility();
            if (typeof fillOcrGenerateFontPicker === "function") fillOcrGenerateFontPicker();
            if (typeof updateFontLibCardInfo === "function") updateFontLibCardInfo();
            if (typeof repairParamsSyncUI === "function") { try { repairParamsSyncUI(); } catch (eR) { } }
        }
        var finish = function () {
            try { if (typeof refreshFontsFolderBaseline === "function") refreshFontsFolderBaseline(); } catch (eB) { }
            if (typeof ftRefreshSettingFontsUI === "function") { try { ftRefreshSettingFontsUI(); } catch (eF2) { } }
            // 所有 DOM 变更收敛到同一帧后只刷新一次布局并恢复滚动位置
            requestAnimationFrame(function () {
                restoreScroll();
                if (document.body) document.body.classList.remove("ft-importing");
                if (typeof refWindowSize === "function") refWindowSize();
                if (done) done();
            });
        };
        if (typeof refurFontags === "function") refurFontags(false, true, finish, false, true);
        else finish();
    } catch (e) {
        if (document.body) document.body.classList.remove("ft-importing");
        restoreScroll();
        if (done) done();
    }
}

// 导入备份：选好 zip 后的确认与导入流程
function ftImportBackupChosen(path) {
    path = String(path || "");
    if (!path) { ftCleanupBackupTempZip(); return; }
    ftShowConfirm("导入备份", "会覆盖同名的设置与字体文件，不会删除备份之后新增的字体，确定继续吗？", function () {
        showToast("正在导入备份…", "", true);
        var t0 = Date.now();
        ftBackupRun("import", path, function (err, obj) {
            ftCleanupBackupTempZip();
            if (err) { showToast("导入备份失败：" + err, "error"); return; }
            // 原地生效，不再重启面板：重新读取设置并刷新字体列表
            ftApplyImportedBackupLive(function () {
                showToast("已导入字体 " + obj.fonts + " 个文件，用时 " + ftElapsed(t0), "ok");
            });
        });
    }, function () {
        ftCleanupBackupTempZip();
    });
}

// 解析所选文件本地路径：优先 File.path；部分 CEP 版本没有该属性时，把内容写入临时 zip 再导入
function ftResolvePickedBackupPath(fileObj, cb) {
    var direct = "";
    try { direct = String(fileObj && fileObj.path || ""); } catch (e0) { direct = ""; }
    if (direct) { cb(direct); return; }
    try {
        var fsMod = require("fs");
        var osMod = require("os");
        var pathMod = require("path");
        var BufferCtor = (typeof Buffer !== "undefined") ? Buffer : require("buffer").Buffer;
        var tmpDir = pathMod.join(osMod.tmpdir ? osMod.tmpdir() : (process.env.TEMP || ""), "manqian-backup-import");
        try { fsMod.mkdirSync(tmpDir, { recursive: true }); } catch (eMk) { }
        var safeName = String(fileObj.name || "backup.zip").replace(/[\\\/:*?"<>|]+/g, "_");
        var tmpPath = pathMod.join(tmpDir, "picked-" + Date.now() + "-" + safeName);
        var fr = new FileReader();
        fr.onload = function () {
            try {
                fsMod.writeFileSync(tmpPath, BufferCtor.from(fr.result));
                g_ftBackupTempZipPath = tmpPath;
                cb(tmpPath);
            } catch (eW) {
                showToast("读取所选备份文件失败：" + eW, "warn");
            }
        };
        fr.onerror = function () { showToast("读取所选备份文件失败", "warn"); };
        fr.readAsArrayBuffer(fileObj);
    } catch (e) {
        showToast("无法获取所选备份文件的路径：" + e, "warn");
    }
}

// 备用方式：用隐藏的 <input type="file"> 调起 Chromium 的现代系统打开对话框（无法指定初始目录）
var g_ftBackupFileInput = null;
function ftPickBackupZipLegacy() {
    var inp = g_ftBackupFileInput;
    if (!inp || !document.body.contains(inp)) {
        inp = document.createElement("input");
        inp.type = "file";
        inp.accept = ".zip,application/zip,application/x-zip-compressed";
        inp.style.position = "fixed";
        inp.style.left = "-9999px";
        inp.style.top = "-9999px";
        inp.style.width = "1px";
        inp.style.height = "1px";
        inp.style.opacity = "0";
        inp.setAttribute("aria-hidden", "true");
        document.body.appendChild(inp);
        g_ftBackupFileInput = inp;
        inp.addEventListener("change", function () {
            var f = (inp.files && inp.files[0]) ? inp.files[0] : null;
            try { inp.value = ""; } catch (e1) { }
            if (!f) return;   // 取消：不做任何处理
            ftResolvePickedBackupPath(f, function (path) {
                if (path) ftImportBackupChosen(path);
            });
        });
    }
    try { inp.value = ""; } catch (e0) { }
    try { inp.click(); } catch (eDlg) { showToast("打开备份文件选择框失败：" + eDlg, "warn"); }
}

// Web / 预览环境：File System Access API（新版 Chromium 支持 startIn 默认桌面）→ 隐藏 input 兜底
function ftPickBackupZipWeb() {
    if (typeof window.showOpenFilePicker === "function") {
        try {
            var pickerOpts = {
                multiple: false,
                startIn: "desktop",
                types: [{ description: "漫嵌备份 (*.zip)", accept: { "application/zip": [".zip"] } }]
            };
            var pickPromise = window.showOpenFilePicker(pickerOpts);
            if (pickPromise && typeof pickPromise.then === "function") {
                pickPromise.then(function (handles) {
                    var h = handles && handles[0];
                    if (!h || typeof h.getFile !== "function") return;
                    h.getFile().then(function (file) {
                        ftResolvePickedBackupPath(file, function (path) {
                            if (path) ftImportBackupChosen(path);
                        });
                    }, function () { showToast("读取所选备份文件失败", "warn"); });
                }, function (err) {
                    var nm = err && err.name ? String(err.name) : "";
                    if (nm === "AbortError") return;   // 用户取消
                    ftPickBackupZipLegacy();
                });
                return;
            }
        } catch (ePick) { }
    }
    ftPickBackupZipLegacy();
}

// 桌面 CEP 环境：内置 Python 直接 COM 调 IFileOpenDialog（现代样式 + 默认桌面 + zip 过滤）
// 省去 PowerShell 冷启动与 WinForms 程序集加载（约 1.5s），对话框约 0.2s 弹出
// 取消返回空字符串，环境不支持/启动失败返回 "__error__" 交给 Web 方式兜底
function ftPickBackupZipNative(cb) {
    var cp = null;
    try { cp = (typeof require === "function") ? require("child_process") : null; } catch (e0) { cp = null; }
    if (!cp || typeof cp.execFile !== "function") { cb("__error__"); return; }
    var launch = (window.FTLocalService && window.FTLocalService.pythonLaunch)
        ? window.FTLocalService.pythonLaunch(ftProgramBaseDir(), {}) : null;
    if (!launch || !launch.exe) { cb("__error__"); return; }
    var script = String(ftProgramBaseDir() || "").replace(/\\/g, "/") + "/tools/pick_backup.py";
    try {
        cp.execFile(launch.exe, [script],
            { env: launch.env, windowsHide: true, encoding: "utf8", maxBuffer: 64 * 1024, timeout: 1800000 },
            function (err, stdout) {
                var obj = null;
                try { obj = JSON.parse(String(stdout || "").trim()); } catch (eP) { obj = null; }
                if (!obj || !obj.ok) { cb("__error__"); return; }
                cb(String(obj.path || ""));
            });
    } catch (eExec) { cb("__error__"); }
}

// 导入备份：CEP 内优先用系统现代对话框并默认打开桌面；不可用时退回 Web 方式
function ftPickBackupZip() {
    ftCleanupBackupTempZip();
    ftPickBackupZipNative(function (picked) {
        if (picked === "__error__" || picked === "__unsupported__") { ftPickBackupZipWeb(); return; }
        if (picked) ftImportBackupChosen(picked);
    });
}

$(document).on("click", "#settings_import_btn", function (e) {
    e.preventDefault();
    ftPickBackupZip();
});

$(document).on("click", "#settings_reset_btn", function (e) {
    e.preventDefault();
    ftShowConfirm("恢复默认", "会清空所有设置、标签分类、OCR 与修补参数，以及 Fonts 字体库里的全部字体（不会卸载 Windows 系统字体）。确定继续吗？", function () {
        // 二级确认：恢复默认不可撤销，必须再次确认后才真正清空数据
        ftShowConfirm("再次确认恢复默认", "此操作不可撤销：所有设置、标签分类以及 Fonts 字体库里的全部字体都会被永久清空。确定继续吗？", function () {
            // 先把“不再回写旧设置”的开关打开：面板重载前 beforeunload 里的 saveSettingsNow 会把旧设置写回去
            try { g_settingsResetPending = true; } catch (eFlag) { }
            if (g_settingsSaveTimer) { clearTimeout(g_settingsSaveTimer); g_settingsSaveTimer = null; }
            // 删除全部配置与 Fonts 字体库内容；getFontsFolderPath 会保留空的 Fonts 文件夹
            ftRmContents(getConfigDir());
            ftRmContents(getFontsFolderPath());
            // 写入只保留「标签分类为空」的极简设置：重载后不会自动补回默认的 语言 / 厂商 / 自定义 大类，
            // 与主界面隐藏分类栏、筛选栏设置里的标签分类列表为空保持一致；其余设置项全部走默认值
            try { ftWriteFileAtomic(getSettingsPath(), JSON.stringify({ tagSchemaVersion: 2, tagGroups: [] })); } catch (eSet) { }
            // 立即隐藏标签筛选栏（字体库已清空，重载后也会保持空库状态）
            try { document.body.classList.add("ft-lib-empty"); } catch (eEmpty) { }
            setTimeout(function () { try { location.reload(); } catch (eR) { } }, 500);
        }, null, { danger: true });
    }, null, { danger: true });
});
