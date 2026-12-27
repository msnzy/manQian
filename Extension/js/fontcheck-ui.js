/* ============================================================================
 * 漫嵌：字体检测页（fontcheck）
 *
 * 负责当前文档文字图层扫描、字体统计、缺失/未收录检查、应用字体剪贴板、
 * 右键菜单、图层定位/独显与检测结果复制。页面只在打开字体检测页时检测与轮询。
 * 由 js/main.js 按功能拆分而来；脚本按顺序加载于 main.js 之前，仍共享全局函数/变量，
 * 保留原函数名与事件委托，兼容 CEP 11（仅 ES5 语法）。
 * ========================================================================== */

var g_fontCheckData = null;   // 最近一次检测结果
var g_fcIsoSnap = null;       // 点图层/字体胶囊前记录的图层可见性快照（"id:0/1,..."），取消时用它还原
var g_fcAnchor = null;        // 字体检测里 Shift 范围多选的锚点行
var g_fcAllSel = false;       // 「文字图层」全选是否处于开启状态（再点一次 / Esc 取消）
var g_fcPrevSelIds = "";     // 全选之前 Photoshop 里选中的图层 id（取消全选时还原它）

// 使用字体定位 / 字体检测前，先确认当前 Photoshop 文档里有没有文字图层
var g_docTextCheckBusy = false;
function psCheckDocHasTextLayers(onOk) {
    if (g_docTextCheckBusy) return;
    if (typeof cs === "undefined" || !cs || typeof cs.evalScript !== "function") {
        if (typeof onOk === "function") onOk({});
        return;
    }
    g_docTextCheckBusy = true;
    cs.evalScript("ps_checkDocTextLayers()", function (r) {
        g_docTextCheckBusy = false;
        var obj = null;
        try { obj = JSON.parse(String(r === undefined || r === null ? "" : r)); } catch (e) { obj = null; }
        if (!obj || !obj.ok) {
            if (obj && obj.reason === "no-doc") {
                showNotice("当前文档没有文字图层");
            } else {
                showNotice("读取 Photoshop 文档失败");
            }
            return;
        }
        if (!obj.hasTextLayer) {
            showNotice("当前文档没有文字图层");
            return;
        }
        if (typeof onOk === "function") onOk(obj);
    });
}

// 打开「字体检测」独立页面并自动检测一次
var g_fcpReturn = "main";   // 检测页返回时回到进入前的那一页

// 先把内容同步画出来再显示，避免切页后空一帧、随后内容才出现（看起来像闪一下）
function openFontCheckPage() {
    if (g_fontCheckData) renderFontCheckResult(g_fontCheckData);
    runFontCheck(!!g_fontCheckData);
    startFontCheckDocPoll();
    showAppPage("fontcheck");
}

// 主界面右上角的「字体检测」入口：文档里没有文字图层时直接在外面提示，不进入检测页
$(document).on("click", "#fontcheck_buttom", function () {
    psCheckDocHasTextLayers(function () {
        g_fcpReturn = "main";
        openFontCheckPage();
    });
});

// 字体检测页：轮询 Photoshop 活动文档签名，打开新文档 / 切换文档时自动重新检测。
// 按需初始化：首次打开字体检测页时才启动定时器，未使用检测功能的用户不产生任何轮询。
var g_fcDocSig = null;
var g_fcDocPollIntervalId = 0;

function ftFontCheckDocPoll() {
    if (typeof currentAppPage === "function" && currentAppPage() !== "fontcheck") {
        g_fcDocSig = null;
        return;
    }
    // 面板被折叠 / 隐藏时不轮询 Photoshop
    if (typeof document !== "undefined" && document.hidden) return;
    if (typeof cs === "undefined" || !cs || typeof cs.evalScript !== "function") return;
    cs.evalScript("ps_getDocSignature()", function (r) {
        var sig = String(r === undefined || r === null ? "" : r);
        if (!sig) { g_fcDocSig = null; return; }
        if (g_fcDocSig === null) { g_fcDocSig = sig; return; }
        if (sig !== g_fcDocSig) {
            g_fcDocSig = sig;
            fcResetSelectionState();
            if (typeof runFontCheck === "function") runFontCheck(!!g_fontCheckData);
        }
    });
}

function startFontCheckDocPoll() {
    if (g_fcDocPollIntervalId) return;
    g_fcDocPollIntervalId = setInterval(ftFontCheckDocPoll, 1500);
}

// 检测页返回 → 回到进来的那一页
$(document).on("click", ".fcp_return", function () {
    closeFontCheckMenu();
    showAppPage(g_fcpReturn === "settings" ? "settings" : "main");
});

// 「重新检测」：重新扫描当前文档的所有文字图层（不复用上一轮结果）
$(document).on("click", "#fontcheck_run", function () {
    fcResetSelectionState();
    runFontCheck(false);
});

// 面板字体列表里所有已收录的 PostScript 名（用于标记「未收录」）
function buildKnownPSMap() {
    // value 带上面板里的显示名，检测页既能判断「是否收录」也能直接取名字，
    // 不用每个字体再全表扫描一次
    var map = Object.create(null);
    (function walk(list) {
        if (!list) return;
        for (var i = 0; i < list.length; i++) {
            var it = list[i];
            if (!it) continue;
            if (it._type === "group") { walk(it.fonts); continue; }
            var ps = it.postScriptName || "";
            if (ps) {
                var key = String(ps).toLowerCase();
                if (!map[key]) map[key] = { family: it.family || "", name: it.name || "", style: it.style || "" };
            }
        }
    })(fontages.list);
    return map;
}
// 把 PostScript 名转成更好看的显示名（优先用面板里收录的 family）
function psToDisplayName(ps, knownMap) {
    if (!ps) return "（未知字体）";
    // 以前完全忽略传入的 map 而每次全表扫描，检测页「图层 × 字体」双循环里退化成 O(n³)
    var map = knownMap || buildKnownPSMap();
    var key = String(ps).toLowerCase();
    var hit = Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
    if (hit && (hit.family || hit.name)) return hit.family || hit.name;
    // 兜底：只去掉 Adobe 子集前缀（如 ABCDEF+），其余照原样显示更利于用户辨认
    return String(ps).replace(/^[A-Z]{6}\+/, "");
}

function renderFontCheckIdle(msg) {
    $("#fontcheck_result").html('<div class="fc_idle">' + escapeHtml(msg || "点上面的「重新检测」，查看每个文字图层用了什么字体。") + "</div>");
    $("#fontcheck_copy").addClass("hide");
    $("#fontcheck_locate_layer").addClass("hide");
}

var g_fcRescanPending = false;   // 扫描进行中又请求刷新时，等这次结束后补扫一次

function runFontCheck(keepResult) {
    var $btn = $("#fontcheck_run");
    if ($btn.hasClass("busy")) { g_fcRescanPending = true; return; }
    g_fcRescanPending = false;
    $btn.addClass("busy");
    // 不显示「正在扫描…」占位提示：有上一轮结果就保留到新结果回来再替换，没有则等结果直接渲染

    // 字体是否可用以 Fonts 文件夹扫描 / 自动安装的结果为准（不再扫描 Photoshop 字体列表）
    cs.evalScript("getTextLayersJson()", function (result) {
        $btn.removeClass("busy");
        handleFontCheckData(result);
        // 扫描期间又有刷新请求：补扫一次，保证界面显示最新状态
        if (g_fcRescanPending) {
            g_fcRescanPending = false;
            runFontCheck(true);
        }
    });
}

function handleFontCheckData(result) {
    var data = null;
    try { data = JSON.parse(result); } catch (e) { data = null; }

    if (!data) {
        renderFontCheckIdle("检测失败：无法从 Photoshop 获取文档信息。");
        return;
    }
    if (!data.ok) {
        var msg = data.reason === "no-doc"
            ? "当前没有打开的文档，请先在 Photoshop 里打开一个文档。"
            : "检测失败，请确认当前文档处于可编辑状态。";
        renderFontCheckIdle(msg);
        return;
    }
    if (!data.layers || !data.layers.length) {
        renderFontCheckIdle("文档「" + escapeHtml(data.docName) + "」里没有文字图层（空文字图层会自动跳过）。");
        return;
    }

    g_fontCheckData = data;
    renderFontCheckResult(data);
}

function formatLayerSizes(ly) {
    var sizes = ly.sizes || [];
    if (!sizes.length) return "";
    var parts = [];
    for (var i = 0; i < sizes.length; i++) {
        var n = Number(sizes[i]);
        parts.push(isFinite(n) ? n.toFixed(2) : String(sizes[i]));
    }
    return parts.join(" / ") + " pt";
}

// 每种字体一个固定的标签颜色：同一个字体在「字体统计」和「图层明细」里颜色一致，
// 不同字体尽量用不同的颜色（先按名字算一个起始色，撞色就往后顺延）
var FC_TAG_COLOR_COUNT = 6;

function fcHashColorIndex(ps) {
    var s = String(ps || "").toLowerCase();
    var h = 0;
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 1000003;
    return h % FC_TAG_COLOR_COUNT;
}

// taken = { 颜色序号: PostScript 名 }，保证同一次检测里不会有两种字体用同一个颜色
function fcColorIndexFor(ps, taken) {
    var start = fcHashColorIndex(ps);
    for (var i = 0; i < FC_TAG_COLOR_COUNT; i++) {
        var c = (start + i) % FC_TAG_COLOR_COUNT;
        if (taken[c] === undefined || taken[c] === ps) return c;
    }
    return start;
}

function renderFontCheckResult(data) {
    var known = buildKnownPSMap();
    var host = g_hostFontNames || {};
    var hasHost = Object.keys(host).length > 0;
    var layers = data.layers;
    // 重新渲染结果行：之前的全选状态与全选前快照作废
    g_fcAllSel = false;
    g_fcPrevSelIds = "";

    // 统计字体使用情况
    var usage = {};
    var order = [];
    var problemCount = 0;
    for (var i = 0; i < layers.length; i++) {
        var fs = layers[i].fonts || [];
        if (!fs.length) {
            if (usage["__none__"] === undefined) { usage["__none__"] = { count: 0, missing: true }; order.push("__none__"); }
            usage["__none__"].count++;
            continue;
        }
        for (var j = 0; j < fs.length; j++) {
            var ps = fs[j];
            if (usage[ps] === undefined) {
                var key = String(ps).toLowerCase();
                var inPanel = !!known[key];
                var installed = !hasHost || !!host[key];
                usage[ps] = {
                    count: 0,
                    missing: !inPanel,
                    noinstall: !installed,
                    bad: !inPanel || !installed
                };
                order.push(ps);
                if (usage[ps].bad) problemCount++;
            }
            usage[ps].count++;
        }
    }
    order.sort(function (a, b) { return usage[b].count - usage[a].count; });

    // 「无字体信息」是统计占位项，不能算进「N 种字体」；同时统计不在字体库中的字体数用于提醒
    var realFontCount = 0;
    var missingPanelCount = 0;
    for (var rf = 0; rf < order.length; rf++) {
        if (order[rf] === "__none__") continue;
        realFontCount++;
        if (usage[order[rf]] && usage[order[rf]].missing) missingPanelCount++;
    }

    var html = [];

    html.push('<div class="fc_summary">');
    html.push('<div class="fc_stat fc_stat_click" data-act="select-all" title="点击在 Photoshop 图层面板中选中所有文字图层（再点一次取消，并恢复之前选中的图层）"><b>' + layers.length + '</b><span>文字图层</span></div>');
    html.push('<div class="fc_stat fc_stat_click" data-act="doc-filter" title="点击跳转到主界面，只显示当前文档字体（仅匹配 Fonts 字体库）"><b>' + realFontCount + '</b><span>种字体</span></div>');
    html.push('<div class="fc_stat fc_stat_click' + (problemCount ? ' warn' : '') + '" data-act="missing" title="' +
        (problemCount ? "点击高亮并在 Photoshop 图层面板中选中使用缺失/未收录字体的图层" : "当前文档没有使用缺失/未收录字体的图层") +
        '"><b>' + problemCount + '</b><span>缺失/未收录</span></div>');
    html.push("</div>");

    if (missingPanelCount > 0) {
        html.push('<div class="fc_lib_hint">' +
            '<i class="fa fa-info-circle"></i>' +
            '<span>带「缺失/未收录」的 ' + missingPanelCount + ' 种字体不在字体库中（系统字体也需放入 Fonts 文件夹）</span>' +
            '<button type="button" class="fc_lib_manage">打开字体库</button>' +
            '</div>');
    }

    html.push('<div class="fc_fonts">');
    // 先给每种字体定一个颜色（同一字体概览与明细共用），并尽量让不同字体颜色不同
    var fcTakenColor = {};
    var fcColorOf = {};
    for (var c0 = 0; c0 < order.length; c0++) {
        if (order[c0] === "__none__") continue;
        var ci = fcColorIndexFor(order[c0], fcTakenColor);
        fcTakenColor[ci] = order[c0];
        fcColorOf[order[c0]] = "fc_c" + ci;
    }

    for (var k = 0; k < order.length; k++) {
        var key = order[k];
        if (key === "__none__") {
            html.push('<span class="fc_chip none" title="该图层的字体无法读取">无字体信息<i>×' + usage[key].count + "</i></span>");
            continue;
        }
        var cls = usage[key].bad ? "fc_chip miss" : ("fc_chip " + (fcColorOf[key] || ""));
        var tip = usage[key].missing
            ? "不在字体库中；点击可高亮并选中使用它的图层"
            : (usage[key].noinstall
                ? "这台机器的 Photoshop 里没有安装这个字体"
                : "点击高亮下面使用它的图层并在 Photoshop 中选中；右键在字体列表中定位");
        html.push('<span class="' + cls + ' fc_chip_loc" data-ps="' + escapeHtml(key) + '" title="' + escapeHtml(tip + "（" + key + "）") + '">' +
            escapeHtml(psToDisplayName(key, known)) + "<i>×" + usage[key].count + "</i></span>");
    }
    html.push("</div>");

    html.push('<div class="fc_layers">');
    for (var n = 0; n < layers.length; n++) {
        var ly = layers[n];
        var chips = "";
        var fs2 = ly.fonts || [];
        if (!fs2.length) {
            chips = '<span class="fc_lf none">无字体信息</span>';
        }
        else {
            for (var m = 0; m < fs2.length; m++) {
                var fkey = fs2[m];
                var miss = usage[fkey] ? usage[fkey].bad : !known[String(fkey).toLowerCase()];
                var dispName = psToDisplayName(fkey, known);
                chips += '<span class="fc_lf' + (miss ? " miss" : (" " + (fcColorOf[fkey] || ""))) + '"' +
                    ' data-ps="' + escapeHtml(fkey) + '"' +
                    ' title="点击在字体列表中定位「' + escapeHtml(dispName) + '」">' +
                    escapeHtml(dispName) + "</span>";
            }
        }

        var meta = [];
        if (ly.path) meta.push('<span class="fc_group" title="所在图层组">' + escapeHtml(ly.path) + "</span>");
        var sizeTxt = formatLayerSizes(ly);
        if (sizeTxt) {
            // 字号颜色跟着前面第一个字体标签走，保持同一字体同一配色
            var sizeCls = "";
            if (fs2.length) {
                var f0 = fs2[0];
                var firstMiss = usage[f0] ? usage[f0].bad : !known[String(f0).toLowerCase()];
                sizeCls = firstMiss ? " miss" : (" " + (fcColorOf[f0] || ""));
            }
            meta.push('<span class="fc_size' + sizeCls + '">' + escapeHtml(sizeTxt) + "</span>");
        }
        if (ly.visible === false) meta.push('<span class="fc_hidden">已隐藏</span>');

        html.push('<div class="fc_layer" data-lid="' + escapeHtml(ly.id) + '"' +
            ' data-name="' + escapeHtml(ly.name) + '"' +
            ' data-path="' + escapeHtml(ly.path || "") + '"' +
            ' data-fonts="' + escapeHtml(fs2.join("|")) + '"' +
            ' title="点击在 Photoshop 中选中这个图层">' +
            '<div class="fc_lmain">' +
            '<div class="fc_lname">' + escapeHtml(ly.name) + "</div>" +
            '<div class="fc_lfonts">' + chips + meta.join("") + "</div>" +
            "</div>" +
            '<div class="fc_lacts">' +
            '<i class="fa ' + (ly.visible === false ? "fa-eye-slash" : "fa-eye") + ' fc_act" data-act="vis" title="在 Photoshop 里显示 / 隐藏这个文字图层（快速对比排版）"></i>' +
            '<i class="fa fa-clone fc_act" data-act="copy" title="复制这个图层的字体（一个图层有多个字体时复制第一个）"></i>' +
            '<i class="fa fa-check fc_act fc_act_apply" data-act="apply" title="把已复制的字体应用到这个图层"></i>' +
            '<i class="fa fa-crosshairs fc_act" data-act="find" title="在字体列表中定位这个图层的字体（一个图层有多个字体时定位第一个）"></i>' +
            "</div>" +
            "</div>");
    }
    html.push("</div>");

    $("#fontcheck_result").html(html.join(""));
    $("#fontcheck_copy").removeClass("hide");
    $("#fontcheck_locate_layer").removeClass("hide");
    syncFcApplyState();
    // 重新检测后颜色分配可能变化：已复制字体提示条跟着换成新配色
    if (g_fontClip) {
        g_fontClip.colorClass = fontCheckColorClassFor(g_fontClip.ps);
        refreshFontClipBar();
    }
}

// ---------- 检测结果的通用操作 ----------

// 通用定位：先按当前选中的标签找；找不到再回到「全部」找一次
// 返回 "current" / "all" / ""（真没有）
function locateInCurrentThenAll(info) {
    if (typeof tryLocateInCurrent !== "function" || !info) return "";

    // 定位前不再折叠所有字体组（整屏跳动太突然）；只展开定位到的那个组，滚动也改成平滑

    // 目标标签所在的大类如果被折叠了，先展开，否则用户看不到定位到哪个标签
    expandBarOfLocatedFont(info);

    if (typeof getbooList === "function") getbooList();
    if (tryLocateInCurrent(info)) return "current";

    // 已经是「全部」了就没必要再试一次
    var filtered = false;
    $(".chooser_input").each(function () { if (!this.checked) filtered = true; });
    if (!filtered) return "";

    $(".chooser_input").each(function () { this.checked = true; });
    if (typeof getbooList === "function") getbooList();
    if (tryLocateInCurrent(info)) return "all";
    return "";
}

// 定位的字体属于某个被「更多」折叠起来的大类时，自动展开标签栏
function expandBarOfLocatedFont(info) {
    if (!info || typeof fontages === "undefined" || !fontages.index) return;
    var f = null;
    if (info.postScriptName) {
        for (var i = 0; i < fontages.list.length; i++) {
            var it = fontages.list[i];
            if (it._type === "group") {
                var fs = it.fonts || [];
                for (var g = 0; g < fs.length; g++) {
                    if (fs[g].postScriptName === info.postScriptName) { f = fs[g]; break; }
                }
            }
            else if (it.postScriptName === info.postScriptName) f = it;
            if (f) break;
        }
    }
    if (!f) return;

    ensureTagGroups();
    var groups = g_settings.tagGroups;
    var need = false;
    for (var k = 0; k < groups.length; k++) {
        if (!(f[groups[k].field] || []).length) continue;
        if ($("#" + categoryBarId(groups[k].id)).hasClass("bar-collapsed")) need = true;
    }
    if (!need || g_settings.tagBarsExpanded) return;
    g_settings.tagBarsExpanded = true;
    saveSettings();
    applyCategoryBarLimit();
    if (typeof refWindowSize === "function") refWindowSize();
}

// 在面板主界面的字体列表中「定位」某个字体（与左上角准星定位同一套高亮逻辑，不用搜索）
// 顺序：先按当前选中的标签找 → 找不到再回到「全部」找 → 都没有才算真没有
function locateFontInList(ps) {
    if (!ps) return;
    var known = buildKnownPSMap();
    var name = psToDisplayName(ps, known);
    var key = String(ps).toLowerCase();
    // 面板字体列表里没有收录这个字体：留在当前页只提示，不跳转（提醒只识别 Fonts 字体库）
    if (!Object.prototype.hasOwnProperty.call(known, key)) {
        showToast("「" + name + "」不在字体库中", "warn");
        return;
    }
    var info = { postScriptName: ps, family: "", style: "" };

    closeFontCheckMenu();
    showAppPage("main");

    setTimeout(function () {
        // 搜索框是临时条件，定位前清掉（不清标签筛选，先在当前标签范围内找）
        $(".search_inp").val("");
        if ($(".fontlist_search").is(":visible")) seacher_start("");

        var where = locateInCurrentThenAll(info);
        // 正常定位成功（在当前标签或「全部」里找到）不再给提示，只有真找不到才警告
        if (where !== "current" && where !== "all")
            showToast("「" + name + "」不在字体库中", "warn");
    }, 80);
}

// ---------- 字体内部剪贴板：把某个图层的字体复制到另一个图层 ----------
var g_fontClip = null;   // { ps, name, colorClass }
var FC_CLIP_COLOR_CLASSES = "fc_c0 fc_c1 fc_c2 fc_c3 fc_c4 fc_c5 miss";

// 找字体检测页里这个字体用的颜色类（fc_c0..fc_c5，缺失字体为 miss）
function fontCheckColorClassFor(ps) {
    var key = String(ps || "").toLowerCase();
    if (!key) return "";
    var found = "";
    $(".page4 .fc_chip_loc, .page4 .fc_lf").each(function () {
        if (found) return;
        if (String($(this).attr("data-ps") || "").toLowerCase() !== key) return;
        var cn = " " + String(this.className || "") + " ";
        var m = cn.match(/\s(fc_c\d+)\s/);
        if (m) found = m[1];
        else if (/\smiss\s/.test(cn)) found = "miss";
    });
    return found;
}

function syncFcApplyState() {
    $(".fc_act_apply").toggleClass("fc_act_off", !g_fontClip);
}

function refreshFontClipBar() {
    var $bar = $("#fc_clipbar");
    if ($bar.length) {
        if (g_fontClip) {
            var $name = $bar.find(".fc_clip_name");
            $name.text(g_fontClip.name);
            $name.removeClass(FC_CLIP_COLOR_CLASSES);
            if (g_fontClip.colorClass) $name.addClass(g_fontClip.colorClass);
            // 普通提示正在显示时先不显示，等它消失后由 ftDismissNotice 自动淡入
            if (!g_noticeActive) fcShowClipBarAnimated();
            else fcHideClipBarAnimated(false);
        } else {
            fcHideClipBarAnimated(false);
        }
    }
    syncFcApplyState();
}

// 复制字体提示条里显示的字体名：优先「字族 + 字形」（如 華康方圓體W7(P) Regular）
function fontClipLabel(ps, knownMap) {
    var map = knownMap || buildKnownPSMap();
    var base = psToDisplayName(ps, map);
    var key = String(ps || "").toLowerCase();
    var hit = Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
    var style = hit && hit.style ? String(hit.style) : "";
    if (style && base.toLowerCase().indexOf(style.toLowerCase()) === -1) {
        return base + " " + style;
    }
    return base;
}

function setFontClip(ps) {
    if (!ps) return;
    var known = buildKnownPSMap();
    g_fontClip = { ps: ps, name: fontClipLabel(ps, known), colorClass: fontCheckColorClassFor(ps) };
    refreshFontClipBar();
    // 不再弹底部黑色 toast：已复制字体的提示由页面底部的 .fc_clipbar 承担
    copyTextToClipboard(ps);
}

$(document).on("click", "#fc_clip_clear", function () {
    g_fontClip = null;
    refreshFontClipBar();
    renderFontCheckResultIfAny();
});

function renderFontCheckResultIfAny() {
    if (g_fontCheckData) renderFontCheckResult(g_fontCheckData);
}

// 把「已复制的字体」应用到某个图层
function applyClipFontToLayer(lid, $row) {
    if (!g_fontClip) {
        showToast("请先在源图层上点「复制字体」，再来目标图层应用", "warn");
        return;
    }
    // data-lid 会拼进 evalScript 表达式，强制转成数字，避免属性被污染时形成注入
    var layerId = parseInt(lid, 10);
    if (!lid || !layerId || isNaN(layerId)) {
        showToast("图层 ID 无效，无法应用字体", "warn");
        return;
    }

    var clipPs = g_fontClip.ps;
    var clipName = g_fontClip.name;
    var oldFonts = layerFontListOf($row);
    var layerName = $row.attr("data-name") || "";
    var safe = safeEvalArg(clipPs);
    cs.evalScript("ps_applyFontToLayer(" + layerId + ", '" + safe + "')", function (r) {
        var ok = false;
        var reason = "";
        try {
            var o = JSON.parse(r);
            ok = o.ok === true;
            reason = o.reason || "";
        } catch (e) { ok = false; }

        if (ok) {
            // 重新检测一次，刷新这一行的字体（保留旧结果直到新结果回来，避免界面闪一下空白提示）
            setTimeout(function () { runFontCheck(true); }, 120);
        }
        else if (reason === "not-text") {
            showToast("该图层不是文字图层", "warn");
        }
        else {
            showToast("应用失败：图层可能已锁定，或字体与图层不兼容", "warn");
        }
    });
}
function layerFontListOf($row) {
    var raw = $row.attr("data-fonts") || "";
    if (!raw) return [];
    return raw.split("|");
}

// 重置字体检测页的全选 / 选择状态（重新检测、切换页面 / 文档时调用）
function fcResetSelectionState() {
    g_fcAllSel = false;
    g_fcPrevSelIds = "";
}

// 同步某一行图层的可见性图标与「已隐藏」标记
function setLayerRowVisibleUI($row, visible) {
    if (!$row || !$row.length) return;
    var $ic = $row.find('.fc_act[data-act="vis"]');
    if (visible) $ic.removeClass("fa-eye-slash").addClass("fa-eye");
    else $ic.removeClass("fa-eye").addClass("fa-eye-slash");
    var $meta = $row.find(".fc_lfonts");
    var $hid = $meta.find(".fc_hidden");
    if (visible) {
        $hid.remove();
    } else if (!$hid.length) {
        $meta.append('<span class="fc_hidden">已隐藏</span>');
    }
}

// Esc：字体检测页里取消「全选文字图层」，恢复之前选中的图层
$(document).on("keydown", function (e) {
    if (typeof currentAppPage === "function" && currentAppPage() !== "fontcheck") return;
    if (isImeComposing(e)) return;
    if ((e.key === "Escape" || e.keyCode === 27) && g_fcAllSel) {
        e.preventDefault();
        fcCancelSelectAll();
    }
});

// 行内图标按钮
$(document).on("click", ".fc_act", function (e) {
    e.stopPropagation();
    var act = $(this).attr("data-act");
    var $row = $(this).closest(".fc_layer");
    var fonts = layerFontListOf($row);

    if (act === "vis") {
        var lid = parseInt($row.attr("data-lid"), 10);
        if (!lid) { showToast("图层 ID 无效", "warn"); return; }
        var $ic = $(this);
        // 当前状态由图标决定：fa-eye-slash = 当前隐藏，fa-eye = 当前可见
        var prevVis = $ic.hasClass("fa-eye-slash") ? 0 : 1;
        cs.evalScript("ps_toggleLayerVisible(" + lid + ")", function (r) {
            var st = String(r === undefined || r === null ? "" : r);
            if (st !== "1" && st !== "0") { showToast("无法切换该图层的可见性（可能已被锁定）", "warn"); return; }
            var nowVis = st === "1" ? 1 : 0;
            setLayerRowVisibleUI($row, nowVis === 1);
        });
        return;
    }
    if (act === "copy") {
        if (!fonts.length) { showToast("这个图层没有可复制的字体", "warn"); return; }
        setFontClip(fonts[0]);
        return;
    }
    if (act === "apply") {
        applyClipFontToLayer($row.attr("data-lid"), $row);
        return;
    }
    if (act === "find") {
        if (!fonts.length) { showToast("这个图层没有可定位的字体", "warn"); return; }
        locateFontInList(fonts[0]);
        return;
    }
});

// 点击图层行里的字体标签 → 在字体列表中定位这个字体
$(document).on("click", ".fc_lf", function (e) {
    e.stopPropagation();
    var ps = $(this).attr("data-ps");
    if (!ps) return;
    locateFontInList(ps);
});

// 点击行 → 在 Photoshop 中独显并选中对应图层。
// 支持 Ctrl/Cmd 点选多选、Shift 范围多选；多选的图层一起独显。
// 只有点面板空白处、没有任何行选中时才恢复原样。
$(document).on("click", ".fc_layer", function (e) {
    var $row = $(this);
    var lid = parseInt($row.attr("data-lid"), 10);
    if (!lid || isNaN(lid)) return;
    // 手动点行：不再算「全选」状态
    g_fcAllSel = false;
    g_fcPrevSelIds = "";

    if (e.ctrlKey || e.metaKey) {
        // Ctrl/Cmd：切换这一行
        $row.toggleClass("fc_sel");
    } else if (e.shiftKey && g_fcAnchor) {
        // Shift：从锚点到当前行范围多选
        var $rows = $(".fc_layer");
        var a = $rows.index(g_fcAnchor);
        var b = $rows.index($row);
        if (a === -1) a = b;
        var lo = Math.min(a, b), hi = Math.max(a, b);
        $(".fc_layer.fc_sel").removeClass("fc_sel");
        for (var i = lo; i <= hi; i++) $rows.eq(i).addClass("fc_sel");
    } else {
        // 普通点击：单选
        markLayerRowsSelected($row);
    }
    g_fcAnchor = $row;

    // 收集所有选中行的图层 id，一起独显；没有选中则恢复
    var ids = [];
    $(".fc_layer.fc_sel").each(function () {
        var l = parseInt($(this).attr("data-lid"), 10);
        if (l) ids.push(l);
    });
    if (!ids.length) { fcRestoreLayers(); return; }

    fcIsolateLayers(ids, function () {
        if (ids.length === 1) {
            cs.evalScript("ps_selectLayerById(" + ids[0] + ")", function (r) {
                if (String(r) !== "1") showToast("无法选中该图层（可能已锁定或隐藏）", "warn");
            });
        } else {
            cs.evalScript("ps_selectLayersByIds('" + ids.join(",") + "')", function () { });
        }
    });
});

// ---------- 右键菜单 ----------
function closeFontCheckMenu() {
    disarmTagMenu();
    $(".fc_menu").remove();
}

// 字体检测页的图层行不再提供右键菜单（定位等操作已移到行右侧图标）
$(document).on("contextmenu", ".fc_layer", function (e) {
    e.preventDefault();
    e.stopPropagation();
    closeFontCheckMenu();
    return false;
});

$(document).on("click", ".fc_menu_item", function () {
    var $menu = $(this).closest(".fc_menu");
    var act = $(this).attr("data-act");

    // 字体组的右键菜单（重命名 / 解散）已改为底部操作栏按钮，这里保留兼容
    if ($menu.hasClass("gn_menu")) {
        closeFontCheckMenu();
        return;
    }

    // 大类标题的右键菜单
    if ($menu.hasClass("cat_menu")) {
        var cid = $menu.data("cat");
        if (!cid) { closeFontCheckMenu(); return; }
        var cat = tagGroupById(cid);
        if (!cat) { closeFontCheckMenu(); return; }

        if (act === "CLOCKED") { closeFontCheckMenu(); return; }

        if (act === "CRENAME") {
            closeFontCheckMenu();
            startCategoryRename(cid);
            return;
        }
        if (act === "CDELETE") {
            // 和标签的删除一样：点两次才真正执行
            var $ci = $(this);
            if (!$ci.hasClass("confirming")) {
                armTagMenuItem($menu, $ci, "CATDELETE", cat.name);
                return;
            }
            closeFontCheckMenu();
            disarmTagMenu();
            deleteTagCategory(cid);
            return;
        }
        closeFontCheckMenu();
        return;
    }

    // 设置页标签管理的右键菜单
    if ($menu.hasClass("tag_menu")) {
        var bar = $menu.data("bar");
        var tag = $menu.data("tag");
        if (!bar || !tag) { closeFontCheckMenu(); return; }

        // 「删除」会改字体数据：要点两次，第二次才真正执行
        if (act === "DELETE") {
            var $this = $(this);
            if (!$this.hasClass("confirming")) {
                armTagMenuItem($menu, $this, "DELETE", tag);
                return;   // 菜单保持打开，等待第二次点击
            }
            closeFontCheckMenu();
            disarmTagMenu();
            removeTagEverywhere(bar, tag);
            return;
        }

        closeFontCheckMenu();
        disarmTagMenu();
        if (act === "RENAME") startTagRename(bar, tag);
        return;
    }

    closeFontCheckMenu();
});

// 点空白处 / Esc / 滚动关闭菜单
$(document).on("mousedown", function (e) {
    if (!$(e.target).closest(".fc_menu").length) closeFontCheckMenu();
});
$(document).on("keydown", function (e) {
    if (e.which === 27) closeFontCheckMenu();
});
$(document).on("scroll", function () { closeFontCheckMenu(); });
$(window).on("blur", function () { closeFontCheckMenu(); });

// 点字体统计胶囊 → 高亮下面所有用到这个字体的图层，并在 Photoshop 里同时选中它们
// （右键还是在字体列表中定位这个字体）
$(document).on("click", ".fc_chip_loc", function (e) {
    e.stopPropagation();
    activateLayersUsingFont($(this).attr("data-ps"));
});

$(document).on("contextmenu", ".fc_chip_loc", function (e) {
    e.preventDefault();
    e.stopPropagation();
    closeFontCheckMenu();
    var ps = $(this).attr("data-ps");
    if (ps) locateFontInList(ps);
    return false;
});

// 找出所有用到这个字体的图层行
function layerRowsUsingFont(ps) {
    var key = String(ps || "").toLowerCase();
    var out = [];
    if (!key) return out;
    $(".fc_layer").each(function () {
        var list = layerFontListOf($(this));
        for (var i = 0; i < list.length; i++) {
            if (String(list[i]).toLowerCase() === key) { out.push(this); return; }
        }
    });
    return out;
}

// 让目标行滚到可见区域（CEP 里 scrollIntoView 的 options 不一定支持，手动算）
function scrollLayerRowIntoView(el) {
    var page = document.querySelector(".page4");
    if (!page || !el) return;
    var pr = page.getBoundingClientRect();
    var er = el.getBoundingClientRect();
    if (er.top < pr.top + 10) page.scrollTop += (er.top - pr.top) - 40;
    else if (er.bottom > pr.bottom - 10) page.scrollTop += (er.bottom - pr.bottom) + 40;
}

// 点击概览里的「文字图层」数字：高亮所有图层行，并在 Photoshop 图层面板中同时选中所有文字图层
$(document).on("click", ".fc_stat_click[data-act='select-all']", function () {
    selectAllFontCheckLayers();
});

// 点击概览里的「N 种字体」：跳回主界面并开启「当前文档字体」筛选（和点主界面第 4 个图标效果一致）
$(document).on("click", ".fc_stat_click[data-act='doc-filter']", function () {
    jumpToDocFontFilterFromCheck();
});

// 点击概览里的「缺失/未收录」：高亮并在 Photoshop 图层面板中同时选中用到这些字体的图层
$(document).on("click", ".fc_stat_click[data-act='missing']", function () {
    activateLayersUsingMissingFonts();
});

function jumpToDocFontFilterFromCheck() {
    if (!g_fontCheckData || !g_fontCheckData.layers || !g_fontCheckData.layers.length) {
        showNotice("当前文档没有文字图层");
        return;
    }
    var usedNames = [];
    for (var i = 0; i < g_fontCheckData.layers.length; i++) {
        var fs = g_fontCheckData.layers[i].fonts || [];
        for (var j = 0; j < fs.length; j++) {
            if (fs[j]) usedNames.push(fs[j]);
        }
    }
    // 先校验字体能否匹配到字体列表；没有可筛选的字体时只提示，不跳转
    var prepared = prepareDocFontFilter(usedNames);
    if (!prepared) return;
    // 主动跳转：绕过切页防连点冷却，再按当前文档字体开启筛选
    if (typeof showAppPage === "function") showAppPage("main", true);
    applyDocFontFilterPrepared(prepared, g_fontCheckData.docName || "");
}

function selectAllFontCheckLayers() {
    if (!g_fontCheckData || !g_fontCheckData.layers || !g_fontCheckData.layers.length) {
        showToast("还没有检测到文字图层，先点「重新检测」", "warn");
        return;
    }
    // 已经全选 → 再点一次就是取消：清掉高亮，并把 Photoshop 里选中的图层恢复成全选之前的
    if (g_fcAllSel) {
        fcCancelSelectAll();
        return;
    }
    var rows = $(".fc_layer").get();
    if (!rows.length) {
        showToast("检测结果里没有文字图层", "warn");
        return;
    }

    var ids = [];
    for (var i = 0; i < rows.length; i++) {
        var lid = parseInt($(rows[i]).attr("data-lid"), 10);
        if (lid) ids.push(lid);
    }
    if (!ids.length) return;

    var doSelect = function () {
        cs.evalScript("ps_selectLayersByIds('" + ids.join(",") + "')", function (r) {
            var raw = String(r === undefined || r === null ? "" : r);
            var detail = "";
            var di = raw.indexOf("|");
            if (di >= 0) { detail = raw.slice(di + 1); raw = raw.slice(0, di); }
            var n = parseInt(raw, 10) || 0;
            if (detail) console.log("[漫嵌] Photoshop 多选文字图层返回：" + raw + "（" + detail + "）");
            if (n <= 0) {
                showToast("已高亮 " + ids.length + " 个文字图层，但 Photoshop 里一个都没选中（图层可能已锁定或隐藏）", "warn");
            } else if (n < ids.length) {
                showToast("Photoshop 里选中了 " + n + " / " + ids.length +
                    " 个文字图层（其余可能被锁定、隐藏，或位于锁定组内）", "warn");
            }
        });
    };
    var beginSelectAll = function () {
        $(".fc_layer.fc_sel").removeClass("fc_sel");
        $(rows).addClass("fc_sel");
        g_fcAnchor = $(rows[0]);
        g_fcAllSel = true;
        // 之前若处于独显状态，先还原图层可见性再选中，避免被隐藏的图层选不上
        if (g_fcIsoSnap !== null && typeof fcRestoreLayers === "function") {
            fcRestoreLayers(doSelect);
        } else {
            doSelect();
        }
    };
    // 先记下 Photoshop 当前选中的图层（取消全选时还原成它）
    cs.evalScript("ps_getSelectedLayerIds()", function (r) {
        g_fcPrevSelIds = String(r === undefined || r === null ? "" : r).trim();
        beginSelectAll();
    });
}

// 高亮给定的图层行，独显并在 Photoshop 里同时选中它们
function highlightAndSelectLayerRows(rows) {
    markLayerRowsSelected(rows);
    scrollLayerRowIntoView(rows[0]);

    var ids = [];
    for (var i = 0; i < rows.length; i++) {
        var lid = parseInt($(rows[i]).attr("data-lid"), 10);
        if (lid) ids.push(lid);
    }
    if (!ids.length) return;

    // 先独显这些图层，再在 Photoshop 里同时选中它们
    fcIsolateLayers(ids, function () {
        cs.evalScript("ps_selectLayersByIds('" + ids.join(",") + "')", function (r) {
            var raw = String(r === undefined || r === null ? "" : r);
            var detail = "";
            var di = raw.indexOf("|");
            if (di >= 0) { detail = raw.slice(di + 1); raw = raw.slice(0, di); }
            var n = parseInt(raw, 10) || 0;
            if (detail) console.log("[漫嵌] Photoshop 多选图层返回：" + raw + "（" + detail + "）");

            // 正常全部选中时不再给提示：左侧图层面板已高亮、插件里对应行也已高亮，足够直观；
            // 只有「一个都没选上」或「只选上一部分」才提示原因（图层可能被锁定/隐藏/在锁定组内）
            if (n <= 0) {
                showToast("已高亮 " + ids.length + " 个图层，但 Photoshop 里一个都没选中（图层可能已锁定或隐藏）", "warn");
            } else if (n < ids.length) {
                showToast("Photoshop 里选中了 " + n + " / " + ids.length +
                    " 个图层（其余可能被锁定、隐藏，或位于锁定的图层组内）", "warn");
            }

        });
    });
}

// 点击字体统计胶囊：把下面所有使用它的图层标记为选中，并在 PS 里同时选中这些图层
// （这些图层已全部选中时再点一次 = 取消选中，并还原 Photoshop 图层可见性）
function activateLayersUsingFont(ps) {
    var rows = layerRowsUsingFont(ps);
    if (!rows.length) {
        showToast("没有图层使用这个字体", "warn");
        return 0;
    }
    highlightAndSelectLayerRows(rows);
    return rows.length;
}

// 找出所有用到「缺失 / 未收录」字体的图层行（判定口径与检测页统计一致）
function layerRowsUsingMissingFonts() {
    var known = buildKnownPSMap();
    var host = g_hostFontNames || {};
    var hasHost = Object.keys(host).length > 0;
    var out = [];
    $(".fc_layer").each(function () {
        var list = layerFontListOf($(this));
        for (var i = 0; i < list.length; i++) {
            var key = String(list[i] || "").toLowerCase();
            if (!key) continue;
            if (!known[key] || (hasHost && !host[key])) { out.push(this); return; }
        }
    });
    return out;
}

// 点击概览里的「缺失/未收录」：高亮并在 PS 里选中用到这些字体的图层
function activateLayersUsingMissingFonts() {
    var rows = layerRowsUsingMissingFonts();
    if (!rows.length) {
        showToast("没有使用缺失或未收录字体的图层", "warn");
        return 0;
    }
    highlightAndSelectLayerRows(rows);
    return rows.length;
}

// 把给定的图层行设为「选中」状态（会清掉其它行的选中态）
function markLayerRowsSelected(rows) {
    // 手动选了其它行：不再处于「全选」状态（旧的全选前快照作废）
    g_fcAllSel = false;
    g_fcPrevSelIds = "";
    $(".fc_layer.fc_sel").removeClass("fc_sel");
    $(rows).addClass("fc_sel");
}

// ---------- 字体检测：点图层 / 字体胶囊时，让 Photoshop 里只显示对应图层（独显） ----------

// 独显 ids 这些图层。第一次调用前抓一份全体图层可见性快照，取消时用它整体还原。
// onDone 在 Photoshop 完成独显后回调，便于随后再选中图层 / 切文字工具。
function fcIsolateLayers(ids, onDone) {
    var clean = [];
    for (var i = 0; i < ids.length; i++) {
        var v = parseInt(ids[i], 10);
        if (v && !isNaN(v)) clean.push(v);
    }
    if (!clean.length) {
        fcRestoreLayers();
        if (typeof onDone === "function") onDone();
        return;
    }

    var doIsolate = function () {
        cs.evalScript("ps_isolateLayers('" + clean.join(",") + "')", function (r) {
            var ok = String(r === undefined || r === null ? "" : r);
            if (ok !== "1") showToast("独显失败（可能没有可用文档）", "warn");
            if (typeof onDone === "function") onDone();
        });
    };

    if (g_fcIsoSnap !== null) {
        doIsolate();
        return;
    }
    cs.evalScript("ps_getAllLayerVisibility()", function (r) {
        var raw = String(r === undefined || r === null ? "" : r);
        // 拿不到快照就不独显，否则取消时无法还原
        if (!raw || raw.indexOf(":") < 0) {
            showToast("读取图层可见性失败，无法独显", "warn");
            if (typeof onDone === "function") onDone();
            return;
        }
        g_fcIsoSnap = raw;
        doIsolate();
    });
}

// 把 Photoshop 里选中的图层还原成全选之前那一个（没记到就清掉文字图层选中）
function fcRestorePrevSelection(onDone) {
    var prev = g_fcPrevSelIds;
    g_fcPrevSelIds = "";
    if (prev) {
        cs.evalScript("ps_selectLayersByIds('" + prev + "')", function () {
            if (typeof onDone === "function") onDone();
        });
    } else {
        cs.evalScript("ps_clearTextLayerSelection()", function () {
            if (typeof onDone === "function") onDone();
        });
    }
}

// 取消「文字图层」全选：清掉行高亮，并把 Photoshop 里选中的图层恢复成全选之前那个
function fcCancelSelectAll(onDone) {
    if (!g_fcAllSel) {
        if (typeof onDone === "function") onDone();
        return;
    }
    g_fcAllSel = false;
    $(".fc_layer.fc_sel").removeClass("fc_sel");
    fcRestorePrevSelection(onDone);
}

// 取消独显：还原 Photoshop 图层可见性 + 清掉文字图层选中（一次 evalScript 完成，减少往返）
function fcRestoreLayers(onDone) {
    var needCancelAll = g_fcAllSel;
    var snap = g_fcIsoSnap;
    // 只有之前真的独显/选中过（有快照或全选过）才需要还原，避免打开面板就干扰 PS 当前选择
    if (snap === null && !needCancelAll) {
        if (typeof onDone === "function") onDone();
        return;
    }
    g_fcIsoSnap = null;
    if (needCancelAll) {
        g_fcAllSel = false;
        $(".fc_layer.fc_sel").removeClass("fc_sel");
    }
    if (snap !== null) {
        cs.evalScript("ps_exitIsolation('" + snap + "')", function () {
            if (needCancelAll) fcRestorePrevSelection(onDone);
            else if (typeof onDone === "function") onDone();
        });
    } else {
        fcRestorePrevSelection(onDone);
    }
}

// 定位到 Photoshop 里当前选中的文字图层：高亮所有对应行、滚动到第一个，并独显这些图层
$(document).on("click", "#fontcheck_locate_layer", function () {
    var $btn = $(this);
    // 点完立即释放焦点，避免按钮看起来一直处于「激活」状态
    $btn.blur();
    if (!g_fontCheckData) { showToast("还没有检测结果，先点「重新检测」", "warn"); return; }
    cs.evalScript("ps_getSelectedLayerIds()", function (r) {
        var raw = String(r === undefined || r === null ? "" : r).trim();
        if (!raw) { showToast("Photoshop 里没有选中的图层", "warn"); return; }

        // 多选时把每个选中图层都映射到对应行
        var ids = raw.split(",");
        var rows = [];
        var matched = [];
        for (var i = 0; i < ids.length; i++) {
            var id = ids[i].replace(/\s/g, "");
            if (!id) continue;
            var $row = $('.fc_layer[data-lid="' + id + '"]');
            if ($row.length) { rows.push($row[0]); matched.push(id); }
        }
        if (!rows.length) {
            showToast("Photoshop 里选中的不是本次检测到的文字图层", "warn");
            return;
        }

        markLayerRowsSelected(rows);
        // 定位后让这些文字图层在 Photoshop 里独显
        fcIsolateLayers(matched);

        // 多选时依次滚动到每一行，逐个展示定位结果（先第一个、再第二个……）
        var idx = 0;
        (function step() {
            if (idx >= rows.length) return;
            scrollLayerRowIntoView(rows[idx]);
            idx++;
            if (idx < rows.length) setTimeout(step, 120);
        })();
    });
});

// 复制检测结果
$(document).on("click", "#fontcheck_copy", function () {
    var data = g_fontCheckData;
    if (!data || !data.layers) return;

    var known = buildKnownPSMap();
    var lines = [];
    lines.push("文档：" + data.docName + "（" + data.layers.length + " 个文字图层）");

    var usage = {};
    for (var i = 0; i < data.layers.length; i++) {
        var fs = data.layers[i].fonts || [];
        for (var j = 0; j < fs.length; j++) usage[fs[j]] = (usage[fs[j]] || 0) + 1;
    }
    var fontList = [];
    for (var k in usage) fontList.push(psToDisplayName(k, known) + " × " + usage[k]);
    if (fontList.length) lines.push("字体：" + fontList.join("、"));
    lines.push("");

    for (var n = 0; n < data.layers.length; n++) {
        var ly = data.layers[n];
        var names = [];
        var lf = ly.fonts || [];
        for (var m = 0; m < lf.length; m++) names.push(psToDisplayName(lf[m], known));
        var sz = formatLayerSizes(ly);
        lines.push((n + 1) + ". " + (ly.path ? ly.path + " / " : "") + ly.name +
            " → " + (names.length ? names.join(", ") : "（无字体信息）") +
            (sz ? "（" + sz + "）" : "") +
            (ly.visible === false ? "［已隐藏］" : ""));
    }

    var text = lines.join("\n");
    if (!copyTextToClipboard(text)) {
        showToast("复制失败，请手动选择文本", "warn");
    }
});
