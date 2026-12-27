/* ============================================================================
 * 漫嵌：搜索（search）
 *
 * 负责离线拼音首字母 / 假名罗马音搜索、结果高亮与数量汇总、
 * 搜索输入防抖、Ctrl+A 全选当前筛选结果、Ctrl+F 聚焦搜索与 Esc 清空搜索。
 * 由 js/main.js 按功能拆分而来；脚本按顺序加载于 main.js 之前，仍共享全局函数/变量，
 * 保留原函数名与事件委托，兼容 CEP 11（仅 ES5 语法）。
 * ========================================================================== */

//---------------
// 拼音首字母搜索：使用插件目录内的 node_modules/pinyin（CommonJS）
// 注意：CEP 面板里直接 require("pinyin") 会报 Cannot find module（模块解析不搜 node_modules），
// 所以用插件目录的绝对路径去 require；找不到再依次试其它路径。
var pinyin = null;
function ftLoadPinyinModule() {
    if (pinyin) return pinyin;
    if (typeof require !== "function") return null;
    var cands = [];
    try {
        var pageDir = decodeURIComponent(String(location.pathname || "")).replace(/\\/g, "/").replace(/\/[^\/]*$/, "");
        if (/^\/[A-Za-z]:/.test(pageDir)) pageDir = pageDir.slice(1);
        if (pageDir) cands.push(pageDir + "/node_modules/pinyin");
    } catch (eDir) { }
    try {
        if (typeof ocrExtensionRoot === "function") {
            var er = String(ocrExtensionRoot() || "").replace(/\/+$/, "");
            if (er) cands.push(er + "/node_modules/pinyin");
        }
    } catch (eRoot) { }
    try {
        if (typeof ftProgramBaseDir === "function") {
            var pb = String(ftProgramBaseDir() || "").replace(/\/+$/, "");
            if (pb) cands.push(pb + "/node_modules/pinyin");
        }
    } catch (ePb) { }
    cands.push("pinyin");
    for (var i = 0; i < cands.length; i++) {
        try {
            var m = require(cands[i]);
            if (m && typeof m === "function") { pinyin = m; return pinyin; }
        } catch (eTry) { }
    }
    try { console.log("[漫嵌] 拼音模块不可用，拼音搜索将被禁用"); } catch (eLog) { }
    return null;
}
ftLoadPinyinModule();

// 拼音/罗马音转换结果缓存：避免每次输入都对全部字体重新转换（这是原来搜索卡顿的主因）
var _pyCache = {};
var _kanaCache = {};
var _cacheSizes = { py: 0, kana: 0 };
var _CACHE_LIMIT = 3000;

// 原来的实现每次写入都 Object.keys(cache).length 统计条目数，缓存满 3000 条后
// 每存一条都要遍历 3000 个键（O(n²)）。这里改用计数器，超限时整体清空即可。
function _cacheStore(cache, key, value, sizeKey) {
    if (!Object.prototype.hasOwnProperty.call(cache, key)) {
        if (sizeKey && _cacheSizes[sizeKey] >= _CACHE_LIMIT) {
            for (var k in cache) { if (Object.prototype.hasOwnProperty.call(cache, k)) delete cache[k]; }
            _cacheSizes[sizeKey] = 0;
        }
        if (sizeKey) _cacheSizes[sizeKey]++;
    }
    cache[key] = value;
    return value;
}

// 取每个字的首字母拼音（多音字给出若干组合，最多 8 种，避免组合爆炸）
function strToPinyinStr(str) {
    var text = String(str);
    if (Object.prototype.hasOwnProperty.call(_pyCache, text)) return _pyCache[text];
    if (!pinyin && typeof ftLoadPinyinModule === "function") ftLoadPinyinModule();

    var result;
    var hasHan = /[\u3400-\u9FFF\uF900-\uFAFF]/.test(text);
    if (!hasHan || !pinyin) {
        result = [text];
    }
    else {
        var py;
        try {
            py = pinyin(text, { style: pinyin.STYLE_FIRST_LETTER, heteronym: true });
        }
        catch (e) {
            py = null;
        }

        if (!py) {
            result = [text];
        }
        else {
            result = [""];
            for (var i = 0; i < py.length; i++) {
                var variants = py[i];
                if (!variants || variants.length === 0) {
                    for (var a = 0; a < result.length; a++) result[a] += text.charAt(i);
                    continue;
                }
                if (variants.length === 1) {
                    for (var b = 0; b < result.length; b++) result[b] += variants[0];
                }
                else {
                    var base = result.slice();
                    result = [];
                    for (var v = 0; v < variants.length && v < 8; v++) {
                        for (var c = 0; c < base.length; c++) {
                            result.push(base[c] + variants[v]);
                        }
                    }
                }
            }
        }
    }
    return _cacheStore(_pyCache, text, result, "py");
}

function strToKanaStr(str) {
    var text = String(str);
    if (Object.prototype.hasOwnProperty.call(_kanaCache, text)) return _kanaCache[text];
    var result = /[\u3040-\u30FF]/.test(text) ? wanakana.toRomaji(text) : text;
    return _cacheStore(_kanaCache, text, result, "kana");
}

function seacher_start(keyword) {

    keyword = $.trim(keyword == undefined || keyword === null ? "" : keyword);
    // 记住当前搜索词：搜索结果里拖动排序后要按它重绘搜索结果
    g_lastSearchKeyword = keyword;

    if (keyword == "") {
        var searchBox0 = document.querySelector(".fontlist_search");
        var mainBox0 = document.querySelector(".fontlist");
        if (searchBox0) {
            searchBox0.style.display = "none";
            $(searchBox0).empty();   // 走 jQuery empty 清理旧节点上的事件/数据，避免信息浮层等残留
        }
        if (mainBox0) mainBox0.style.display = "";
        if (typeof ftInvalidatePreviewSpans === "function") ftInvalidatePreviewSpans();
        refWindowSize();
        return;
    }

    // 转义正则元字符，用户输入 "(" "*" "[" 等不会再让搜索崩掉
    var escaped = escapeRegExp(keyword);
    var startReg = new RegExp("^" + escaped, "i");
    var anyReg = new RegExp(escaped, "i");

    var tempFontages = new Fontages();
    // 用无原型对象，避免字体名恰好是 "constructor" 等键时与 Object.prototype 冲突
    var addedPS = Object.create(null);

    // 扁平化遍历所有字体（修复原 getNewId + index 方式的 ID 遗漏 bug）
    function eachFont(list, callback) {
        for (var i = 0; i < list.length; i++) {
            if (list[i]._type === "font") {
                callback(list[i]);
            } else if (list[i]._type === "group") {
                eachFont(list[i].fonts, callback);
            }
        }
    }

    var visibleFonts = [];
    var visibleIdMap = {};
    eachFont(fontages.list, function (f) {
        if (f._visiable) {
            visibleFonts.push(f);
            visibleIdMap[String(f._id)] = f;
        }
    });

    // 预提取去重键与搜索字段，匹配阶段不再反复拼字符串 / 反复做属性查找
    var vCount = visibleFonts.length;
    var vKeys = new Array(vCount);
    var vFamily = new Array(vCount);
    var vName = new Array(vCount);
    var vDisplay = new Array(vCount);
    for (var vk = 0; vk < vCount; vk++) {
        var vf = visibleFonts[vk];
        var vps = vf.postScriptName;
        vKeys[vk] = vps ? String(vps) : ("#id" + vf._id);
        vFamily[vk] = typeof vf.family === "string" ? vf.family : null;
        vName[vk] = typeof vf.name === "string" ? vf.name : null;
        vDisplay[vk] = typeof vf.displayName === "string" ? vf.displayName : null;
    }
    function tryAddIndex(idx) {
        // 没有 postScriptName 的字体不能共用同一个空键，否则搜索结果会被去重成只剩一个
        var dedupeKey = vKeys[idx];
        if (addedPS[dedupeKey]) return;
        addedPS[dedupeKey] = true;
        tempFontages.list.push(visibleFonts[idx]);
        tempFontages.length++;
    }

    // 匹配器按优先级排列：开头匹配 > 任意位置匹配 > 拼音 > 假名罗马音
    var matchers = [
        function (val) { return val !== null && startReg.test(val); },
        function (val) { return val !== null && anyReg.test(val); }
    ];

    // 关键词不含拉丁字母时，拼音/罗马音结果不可能命中，直接跳过（大字体库下明显更快）
    if (/[a-z0-9]/i.test(keyword)) {
        matchers.push(function (val) {
            if (val === null) return false;
            var arr = strToPinyinStr(val);
            for (var i = 0; i < arr.length; i++) {
                if (anyReg.test(arr[i])) return true;
            }
            return false;
        });
        matchers.push(function (val) {
            return val !== null && anyReg.test(strToKanaStr(val));
        });
    }

    // 字体组名称命中搜索词时，整组显示出来（包含组内可见字体）
    for (var gi = 0; gi < fontages.list.length; gi++) {
        var topItem = fontages.list[gi];
        if (!topItem || topItem._type !== "group" || !topItem.groupName) continue;
        var groupName = String(topItem.groupName);
        var groupMatched = false;
        for (var gm = 0; gm < matchers.length; gm++) {
            if (matchers[gm](groupName)) { groupMatched = true; break; }
        }
        if (!groupMatched) continue;
        var groupFonts = [];
        var gList = topItem.fonts || [];
        for (var gfi = 0; gfi < gList.length; gfi++) {
            var gf = gList[gfi];
            if (!gf || !gf._visiable) continue;
            var gkey = gf.postScriptName ? String(gf.postScriptName) : ("#id" + gf._id);
            if (addedPS[gkey]) continue;
            addedPS[gkey] = true;
            groupFonts.push(gf);
        }
        if (groupFonts.length) {
            tempFontages.list.push({ _type: "group", groupName: groupName, fonts: groupFonts });
            tempFontages.length += groupFonts.length;
        }
    }

    // 保持原来的匹配优先级与结果顺序；已命中的字体后续匹配器直接跳过，避免重复测试/重复正则
    for (var m = 0; m < matchers.length; m++) {
        var matcher = matchers[m];
        for (var fi = 0; fi < 3; fi++) {
            var vals = fi === 0 ? vFamily : (fi === 1 ? vName : vDisplay);
            for (var k = 0; k < vCount; k++) {
                if (addedPS[vKeys[k]]) continue;
                if (matcher(vals[k])) tryAddIndex(k);
            }
        }
    }

    fontagasToHTML(tempFontages, ".fontlist_search");

    var $search = $(".fontlist_search");
    if (tempFontages.length === 0) {
        $search.append('<div class="empty_tip">' + ftEscHtml(ftUiT("没有匹配的字体")) + '</div>');
    } else {
        // 搜索结果直接展开各组，避免匹配到的字体被折叠隐藏
        $search.find(".group_inp").prop("checked", false);
        // 逐行补充：匹配片段高亮
        $search.find(".fontitem:not(.groupItem)").each(function () {
            var $row = $(this);
            var fid = String($row.attr("id") || "").slice(3);
            var sf = visibleIdMap[fid] || null;
            if (!sf) return;
            var $label = $row.find(".ft_lname").first();
            if ($label.length) {
                // 保留主列表同款的重名消歧后缀（如「文渊圆体 Heavy」），只对名称做关键词高亮
                var shownLabel = String($label.text() || sf.family || sf.name || "");
                $label.html(ftSearchHighlightHtml(shownLabel, keyword));
            }
        });
        $search.prepend('<div class="font_search_summary">' + ftEscHtml(ftUiT("找到")) + " <b>" + tempFontages.length + "</b> " + ftEscHtml(ftUiT("个字体")) + "</div>");
    }

    // 直接切 inline display，避免 jQuery hide()/show() 读取计算样式触发同步布局（实测可阻塞搜索输入约 190ms）
    var mainBox = document.querySelector(".fontlist");
    var searchBox = document.querySelector(".fontlist_search");
    if (mainBox) mainBox.style.display = "none";
    if (searchBox) searchBox.style.display = "flex";
    // 搜索列表滚回顶部放到下一帧：刚写入 1500+ 行并切换显示后同步设置 scrollTop
    // 会强制浏览器立刻对整表做布局
    if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(function () {
            if (searchBox && searchBox.style.display !== "none") searchBox.scrollTop = 0;
        });
    } else if (searchBox) {
        searchBox.scrollTop = 0;
    }

    refWindowSize();
};




$('.search_inp').on("input", function () {

    var res_text = $(this).val();
    if (res_text == undefined || res_text == "") {
        seacher_start(res_text);
        return;
    }

    if (searchInputTimer) clearTimeout(searchInputTimer);
    searchInputTimer = setTimeout(function () {
        searchInputTimer = null;
        if ($('.search_inp').val() == res_text) {
            seacher_start(res_text);
        }
    }, 220);
});

// 当前搜索词（搜索结果里拖动排序后重绘用）
var g_lastSearchKeyword = "";
var searchInputTimer = null;

// Ctrl/Cmd+A：不在输入框内时全选当前标签筛选后的可见字体，并进入与右键选择一致的选中态
function selectAllVisibleFonts() {
    if (currentAppPage() !== "main") return false;
    var $search = $(".fontlist_search");
    var useSearch = $search.is(":visible") && $search.find(".fontitem:not(.groupItem):not(.hide)").length > 0;
    var $scope = useSearch ? $search : $(".fontlist");
    if (!$scope.length) return false;
    // 当前标签筛选后的可见字体：隐藏字体带 .hide，不参与全选
    var $rows = $scope.find(".fontitem:not(.groupItem):not(.hide)");

    $(".pick").removeClass("pick");
    $(".pickG").removeClass("pickG");
    $(".located").removeClass("located");
    if (!$rows.length) {
        g_pickMode = "font";
        g_pickLastGroup = -1;
        g_pickLastGroup_element = -1;
        g_pickAnchor = null;
        refPickfont();
        return false;
    }

    $rows.addClass("pick");
    // 与右键选中字体一致：组内有选中字体时，组头显示选中态
    $scope.find(".group").each(function () {
        var $grp = $(this);
        if ($grp.children(".fontitem:not(.groupItem).pick").length > 0) {
            $grp.find(".groupItem").addClass("pickG");
        } else {
            $grp.find(".groupItem").removeClass("pickG");
        }
    });
    g_pickMode = "font";
    g_pickLastGroup = -1;
    g_pickLastGroup_element = -1;
    var first = $rows.first();
    g_pickAnchor = first.length ? { key: first.attr("id") || "" } : null;
    refPickfont();
    return true;
}

// Esc 清空搜索，Ctrl/Cmd+F 聚焦搜索框
$(document).on("keydown", function (e) {
    // 输入法组合中（Esc 取消组合 / 回车上屏）不要插手
    if (isImeComposing(e)) return;

    var isSearching = $(e.target).hasClass("search_inp");
    if (e.keyCode === 27 && isSearching) {
        $(".search_inp").val("");
        seacher_start("");
    }
    if ((e.ctrlKey || e.metaKey) && (e.keyCode === 70 || e.keyCode === 102)) {
        e.preventDefault();
        $(".search_inp").focus().select();
    }
    // Ctrl/Cmd+A：输入框内仍按正常全选文字；列表区域改为全选字体，避免原生文字选区残留导致右键选不了
    if ((e.ctrlKey || e.metaKey) && (e.keyCode === 65 || e.keyCode === 97)) {
        var tgt = e.target;
        var tag = (tgt && tgt.tagName || "").toLowerCase();
        var editable = tag === "input" || tag === "textarea" || tag === "select" ||
            (tgt && tgt.isContentEditable) || $(tgt).closest(".edit_tags, [contenteditable='true']").length > 0;
        if (!editable) {
            e.preventDefault();
            try { if (window.getSelection) window.getSelection().removeAllRanges(); } catch (eSel) { }
            selectAllVisibleFonts();
        }
    }
});
