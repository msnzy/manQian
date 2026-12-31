/**
 * 
 */

// 全局卸载清理钩子：各模块把定时器 / 监听器 / 观察器 / 滚动条等清理函数注册进来，
// 面板重载或关闭时统一执行，避免旧页面实例残留继续轮询、监听或持有 DOM。
window.__ftCleanupFns = window.__ftCleanupFns || [];
window.__ftRegisterCleanup = function (fn) {
    if (typeof fn === "function") window.__ftCleanupFns.push(fn);
};

//----------------


// 顶部工具条这一行比「收起态」的语言栏矮 8px，少占一点高度给字体列表；工具条仍在框内垂直居中。
// 基准取语言栏的 min-height，不取展开后的实际高度：展开标签栏 / 标签换行会把栏
// 撑到几百 px，工具条、按钮、搜索框不该跟着一起被拉高。
// 大标签：三栏等高。注入兜底规则，保证即使 CSS 尚未同步到扩展安装目录也能生效；
// 名称盒与展开图标和 panel.css 一样，对齐到「第一行标签」的水平线
// （名称 top:8px/高26px，图标 top:10px/高22px，中心都是 21px）。
// 收起时名称盒正好整栏上下居中；展开成多行标签后也不会滑到整栏中间。
// 小标签盒子由 panel.css 的 .bottom_bar 负责在栏内垂直居中。
function injectBarTitleFix() {
    if (document.getElementById("ft-bar-title-fix")) return;
    $("<style id='ft-bar-title-fix'>")
        .text(".topnav{position:relative;box-sizing:border-box}" +
            ".topnav>*{position:absolute;top:50%;margin-top:-12px}" +
            ".topnav i{color:inherit}" +
            ".chosebar{min-height:44px;box-sizing:border-box}" +
            ".chosebar.bar-leaving{min-height:0}" +
            ".chosebar .title{top:8px;height:26px;line-height:26px;" +
            "margin:0;-webkit-transform:none;transform:none;" +
            "display:-webkit-flex;display:flex;" +
            "-webkit-align-items:center;align-items:center}" +
            ".chosebar .title>span{display:inline-block;" +
            "vertical-align:middle;line-height:1;" +
            "position:relative;top:0px}" +
            ".bar_switch{top:10px;height:22px;line-height:22px;" +
            "-webkit-transform:none;transform:none;" +
            "display:-webkit-flex;display:flex;" +
            "-webkit-align-items:center;align-items:center;" +
            "-webkit-justify-content:center;justify-content:center}" +
            ".bar_switch i{line-height:1}")
        .appendTo("head");
}

function syncTopToolbarToBar() {
    injectBarTitleFix();
    var box = document.querySelector(".chosebar_box");
    if (!box) return;
    var bar = null;
    for (var i = 0; i < box.children.length; i++) {
        var el = box.children[i];
        if (el.classList && el.classList.contains("chosebar") && el.getClientRects().length > 0) {
            bar = el;
            break;
        }
    }
    if (!bar) return;                         // 切到设置/检测页时保持上一次的值

    // 只按「收起态」的栏高算：用 CSS 的 min-height（默认 44px，主题可覆盖）。
    // 不能用 outerHeight —— 语言栏展开出第二行标签、或标签换行把栏撑高时，
    // 工具条会被一起拉高，按钮和搜索框也跟着往下跑。
    var view = bar.ownerDocument.defaultView || window;
    var base = parseFloat(view.getComputedStyle(bar).minHeight);
    // 折叠动画中的 .bar-leaving 把 min-height 设为 0，这里兜回默认栏高
    if (!isFinite(base) || base < 24) base = 44;

    // 只调整框高；按钮和搜索框的垂直位置由 CSS 的 top:50% + margin-top:-12px
    // 结构性居中，这里不再写死 top，避免 inline style 把居中覆盖掉。
    // 高度没变就不写，避免每次 refWindowSize 都触发一次布局。
    var h = Math.max(32, Math.round(base) - 8) + "px";
    var topnav = document.querySelector(".topnav");
    if (topnav && topnav.style.height !== h) topnav.style.height = h;
}

// 收起态的所有大类栏严格等高：语言 / 自定义 / 收藏，以及在设置里新建的大类。
// 基准取语言栏的 min-height（默认 44px，主题可覆盖）；谁展开谁自己变高，
// 不会把其它栏一起拉高，也不会裁掉展开栏里的标签。
function syncCollapsedBarHeights() {
    // 不限定可见：被「更多」收起 / 临时隐藏的栏也先把高度写好，
    // 等它显示出来时就已经是统一高度了，不用等下一次重算。
    var box = document.querySelector(".chosebar_box");
    if (!box) return;

    var base = 44;
    var lang = document.getElementById("bar_lang");
    if (lang && lang.getClientRects().length > 0) {
        var view = lang.ownerDocument.defaultView || window;
        var mh = parseFloat(view.getComputedStyle(lang).minHeight);
        if (isFinite(mh) && mh >= 24) base = Math.round(mh);
    }
    var basePx = base + "px";

    for (var i = 0; i < box.children.length; i++) {
        var el = box.children[i];
        if (!el.classList || !el.classList.contains("chosebar")) continue;
        if (el.classList.contains("bar-leaving")) continue;
        var cb = null;
        for (var c = 0; c < el.children.length; c++) {
            var ch = el.children[c];
            if (ch.tagName === "INPUT" && ch.type === "checkbox") { cb = ch; break; }
        }
        // checkbox 选中 = 收起：固定成统一高度；取消选中 = 展开：
        // 清掉内联 height，让这一栏的内容自己把它撑高，别的栏不受影响。
        // 只在值真的变化时写入 style，快速连点展开 / 收起时不再反复触发布局。
        var want = (cb && !cb.checked) ? "" : basePx;
        if (el.style.height !== want) el.style.height = want;
    }
}

// 字体组展开 / 收起、全部展开 / 收起后列表内容高度变了：需要刷新 nicescroll 滚动条
var g_listScrollbarDirty = false;

function refWindowSize() {
    // 合并同一帧内的多次调用，避免频繁读取 offset 造成的布局抖动
    if (refWindowSize._pending) return;
    refWindowSize._pending = true;

    requestAnimationFrame(function () {
        refWindowSize._pending = false;

        // 先按收起态栏高校正顶部工具条，并让未展开的大类栏严格等高，
        // 后面的 fit() 才能量到正确的 offset
        syncTopToolbarToBar();
        syncCollapsedBarHeights();

        var winH = window.innerHeight || $(window).height();
        // 面板刚创建/被隐藏时可能量到 0 或异常高度，跳过本次，等待后续校正
        if (!winH || winH < 60) return;
        refWindowSize._lastH = window.innerHeight;
        refWindowSize._lastW = window.innerWidth;

        var scrollY = window.pageYOffset || document.documentElement.scrollTop || 0;
        var bodyPicking = document.body.classList.contains("picking");
        var editmod = document.querySelector(".editmod");
        var foot = document.querySelector(".foot");

        // 选中字体时底部工具栏占用的高度（按实际渲染高度计算）
        var extra = 0;
        if (bodyPicking) {
            var editH = editmod ? editmod.offsetHeight : 0;
            // 操作栏是浮在底栏上方的圆角浮层，额外留出 8px 间距
            extra = (editH && editH > 0) ? editH + 12 : 78;
        }
        var footH = (foot && foot.offsetHeight) || 45;
        var base = winH - footH - extra - 4;

        // 操作栏浮在底栏上方 8px（底栏在窄面板下可能换成两行）
        if (editmod) {
            var wantBottom = (footH + 8) + "px";
            if (editmod.style.bottom !== wantBottom) editmod.style.bottom = wantBottom;
        }

        // 面板高度不足时让标签栏区域自身滚动，保证字体列表始终留有显示空间
        var chb = document.querySelector(".chosebar_box");
        if (chb && chb.getClientRects().length > 0) {
            var listRoom = 72;              // 至少留 3 行字体
            var chbTop = chb.getBoundingClientRect().top + scrollY;
            var chbMax = winH - footH - extra - 4 - chbTop - listRoom;
            if (chbMax < 48) chbMax = 48;
            var needScroll = chb.scrollHeight > chbMax;
            var wantMaxH = needScroll ? (chbMax + "px") : "none";
            if (chb.style.maxHeight !== wantMaxH) chb.style.maxHeight = wantMaxH;
            var wantOverflow = needScroll ? "auto" : "";
            if (chb.style.overflowY !== wantOverflow) chb.style.overflowY = wantOverflow;
        }

        var scrollbarDirty = g_listScrollbarDirty;
        g_listScrollbarDirty = false;

        function fit(sel) {
            var el = document.querySelector(sel);
            if (!el) return;
            if (el.getClientRects().length === 0) return;

            var oldH = el.clientHeight;
            var oldTop = el.scrollTop;
            var wasAtBottom = oldH > 0 && (oldTop + oldH >= el.scrollHeight - 2);

            var target;
            // 空容器（例如尚未搜索时的结果列表）不占高度，否则会把底部工具栏挤出面板
            if (el.children.length === 0) {
                target = 0;
            } else {
                var top = el.getBoundingClientRect().top + scrollY;
                target = Math.max(0, base - top);
            }
            var hStr = target + "px";
            var changed = false;
            if (el.style.height !== hStr) {
                el.style.height = hStr;
                changed = true;
            }
            if (changed && bodyPicking) {
                // 选中后操作栏浮在底部，列表可视高度会缩小；若原先已滚到底部，
                // 保持贴底显示，避免最后几行被操作栏遮挡；否则如果最后选中的一行
                // 被新底部裁切，主动滚动让它完整露在操作栏上方。
                if (wasAtBottom) {
                    el.scrollTop = el.scrollHeight;
                } else {
                    var picked = el.querySelectorAll(".pick, .pickG");
                    if (picked.length) {
                        var lastPicked = picked[picked.length - 1];
                        var pr = lastPicked.getBoundingClientRect();
                        var er = el.getBoundingClientRect();
                        if (pr.bottom > er.bottom - 4) {
                            el.scrollTop += (pr.bottom - er.bottom + 12);
                        }
                    }
                }
            }
            if (!changed && !scrollbarDirty) return;
            var $el = $(el);
            var ns = $el.getNiceScroll && $el.getNiceScroll();
            if (ns && ns.length) ns.resize();
        }

        fit('.fontlist');
        fit('.fontlist_search');
    });
}
refWindowSize()

// 左键非字体/非控制面板区域：取消所有选择
$(document).on("mousedown", function (e) {
    var ignore = ".fontitem, .editmod, .foot, .chosebar_box, .search_inp, .filter_buttom, .reset_buttom, .spead_buttom, .search_buttom, .newgroup_buttom, .fc_menu";
    if (e.which == 1 && !$(e.target).closest(ignore).length) {
        $(".pick").removeClass("pick");
        $(".pickG").removeClass("pickG");
        $(".located").removeClass("located");
        if (typeof window.g_pickMode !== "undefined") window.g_pickMode = "font";
        if (typeof refPickfont === "function") refPickfont();
        if (typeof window.g_pickLastGroup !== "undefined") { window.g_pickLastGroup = -1; window.g_pickLastGroup_element = -1; }
    }
});

// 全局禁用右键菜单，字体项除外
$(document).on("contextmenu", function (e) {
    if (!$(e.target).closest(".fontitem").length) {
        return false;
    }
});









// 滚动定位辅助：柔和滑到目标行（不直接用 scrollIntoView 的瞬时跳转，避免“突然闪一下”）
function ftScrollRowIntoView(el, block) {
    if (!el) return;
    try {
        if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: block || "center", behavior: "smooth" });
    } catch (e) {
        try { if (typeof el.scrollIntoView === "function") el.scrollIntoView(); } catch (e2) { }
    }
}

// 字体列表使用原生细滚动条（panel.css 里的 ::-webkit-scrollbar 样式）。
// 不再启用 niceScroll：它的悬浮滑条在展开/收起字体组、定位滚动时反复显示/隐藏淡入淡出，
// 就是用户看到的“右边闪烁的滚动条”。

// 当前选中的完整字体组（用于右上角展开按钮：只展开选中的组）
function ftSelectedGroupNamesForExpand() {
    try {
        if (typeof collectFullyPickedGroupNames === "function") {
            var names = collectFullyPickedGroupNames();
            if (names && names.length) return names;
        }
    } catch (e) { }
    return [];
}

// 收集每个字体组的 checkbox 与组名
function ftGroupInfoList() {
    var out = [];
    var inputs = document.querySelectorAll(".group_inp");
    for (var i = 0; i < inputs.length; i++) {
        var inp = inputs[i];
        var grp = inp.nextElementSibling;
        var header = grp ? grp.querySelector(".groupItem") : null;
        var name = header ? (header.getAttribute("font_group_name") || "") : "";
        out.push({ input: inp, name: name });
    }
    return out;
}

// 根据当前选中的组 / 各组展开状态更新右上角展开按钮的图标与提示（提示保持精简）
// 合并到下一帧执行，连续快速展开/收起时只检查一次
var g_speadTitleRaf = 0;
function updateSpeadButtonTitle() {
    if (g_speadTitleRaf) return;
    if (typeof requestAnimationFrame === "function") {
        g_speadTitleRaf = requestAnimationFrame(function () {
            g_speadTitleRaf = 0;
            updateSpeadButtonTitleNow();
        });
        return;
    }
    updateSpeadButtonTitleNow();
}
function updateSpeadButtonTitleNow() {
    var btn = document.querySelector(".spead_buttom");
    if (!btn) return;
    var selected = ftSelectedGroupNamesForExpand();
    var list = ftGroupInfoList();
    function setBtnState(wantBool, title) {
        if (wantBool) {
            if (!btn.classList.contains("bool_t")) btn.classList.add("bool_t");
        } else {
            if (btn.classList.contains("bool_t")) btn.classList.remove("bool_t");
        }
        if (btn.getAttribute("title") !== title) btn.setAttribute("title", title);
    }
    if (selected.length) {
        var map = {};
        for (var s = 0; s < selected.length; s++) map[selected[s]] = true;
        var anyCollapsed = false, any = false;
        for (var i = 0; i < list.length; i++) {
            if (!map[list[i].name]) continue;
            any = true;
            if (list[i].input.checked) anyCollapsed = true;
        }
        setBtnState(any && !anyCollapsed, anyCollapsed ? "展开所选组" : "收起所选组");
        return;
    }
    var allExpanded = list.length > 0;
    for (var j = 0; j < list.length; j++) {
        if (list[j].input.checked) { allExpanded = false; break; }
    }
    setBtnState(allExpanded, allExpanded ? "收起所有组" : "展开所有组");
}

$(document).on('click', ".spead_buttom", function () {
    var selected = ftSelectedGroupNamesForExpand();
    var list = ftGroupInfoList();
    var targetMap = null;
    var expandMode = false;
    if (selected.length) {
        // 勾选了字体组：只操作选中的组（有收起的就展开，全部已展开就收起）
        targetMap = {};
        for (var s = 0; s < selected.length; s++) targetMap[selected[s]] = true;
        for (var k = 0; k < list.length; k++) {
            if (targetMap[list[k].name] && list[k].input.checked) { expandMode = true; break; }
        }
    } else {
        // 没有勾选字体组：默认展开所有组；按钮为「收起」态时再点则收起所有组
        expandMode = !this.classList.contains("bool_t");
    }
    for (var i = 0; i < list.length; i++) {
        var it = list[i];
        if (targetMap && !targetMap[it.name]) continue;
        it.input.checked = !expandMode;   // checked = 收起
        if (it.name && typeof g_groupStates !== "undefined") g_groupStates[it.name] = !expandMode;
    }
    updateSpeadButtonTitle();
    // 展开/收起只改变列表内容高度，列表自身高度不变，无需重新测量整个面板布局（避免快速连点抖动）
    ftClampFontListScrollSoon();
});

// 字体组展开 / 收起后下一帧把滚动位置限制在内容范围内，防止下方内容越出列表边界；
// 多次快速点击时合并到同一帧，不重复触发布局测量
var g_clampListScrollRaf = 0;
function ftClampFontListScrollSoon() {
    if (typeof requestAnimationFrame !== "function" || g_clampListScrollRaf) return;
    g_clampListScrollRaf = requestAnimationFrame(function () {
        g_clampListScrollRaf = 0;
        try {
            var els = document.querySelectorAll(".fontlist, .fontlist_search");
            for (var i = 0; i < els.length; i++) {
                var el = els[i];
                if (!el || el.getClientRects().length === 0) continue;
                var max = Math.max(0, el.scrollHeight - el.clientHeight);
                if (el.scrollTop > max) el.scrollTop = max;
                if (el.scrollTop < 0) el.scrollTop = 0;
            }
        } catch (e) { }
    });
}

// 单个字体组展开 / 收起：同步状态并按帧合并滚动条刷新
$(document).on("change", ".group_inp", function () {
    var gname = "";
    var grp = this.nextElementSibling;
    if (grp) {
        var header = grp.querySelector(".groupItem");
        if (header) gname = header.getAttribute("font_group_name") || "";
    }
    if (gname && typeof g_groupStates !== "undefined") g_groupStates[gname] = this.checked;
    // 不在这里做字体预热（悬停/按下时已预热），避免快速连续展开收起时重复触发字体加载造成闪烁
    updateSpeadButtonTitle();
    ftClampFontListScrollSoon();
});

// 鼠标移上去前也同步一次提示（选中状态变化后立刻显示正确文案）
$(document).on("mouseenter", ".spead_buttom", function () {
    updateSpeadButtonTitle();
});

//----------------

$(document).on('click', ".bar_switch", function () {
    refWindowSize();

});

// 展开 / 收起某一栏后立刻同步高度：收起态保持统一高度，只有被展开的那一栏变高。
// 监听 checkbox 的 change（切换后的状态才准），不能只靠 refWindowSize 的重算，
// 因为同一帧内的多次调用会被合并，展开那一栏可能仍留着上一次的收起高度。
$(document).on('change', '.chosebar > input[type="checkbox"]', function () {
    syncCollapsedBarHeights();
    refWindowSize();
});


$(document).on('click', ".filter_buttom", function () {
    toggleTagsFilter();
});

$(document).on('click', ".reset_buttom", function () {
    // 定位字体前先确认当前文档里有没有文字图层；没有就直接在外面提示
    if (typeof psCheckDocHasTextLayers === "function") {
        psCheckDocHasTextLayers(function () { locateCurrentFont(); });
    } else {
        locateCurrentFont();
    }
});


// 独立设置项：分别隐藏功能栏 / 收藏栏、拆开字体组，并同步设置页开关
function applyFilterDisplayOptions() {
    var s = (typeof g_settings !== "undefined" && g_settings) ? g_settings : {};
    var masterHidden = !!s.tagsFilterHidden;
    var hideFunc = masterHidden || !!s.filterBarHideFunc;
    var hideFav = masterHidden || !!s.filterBarHideFav;
    $("body")
        .toggleClass("ft-hide-bar-func", hideFunc)
        .toggleClass("ft-hide-bar-fav", hideFav)
        .toggleClass("ft-flatten-groups", !!s.flattenFontGroups)
        .toggleClass("ft-hide-cat-settings", hideFunc);
    $(".page7 .ftset_item").each(function () {
        var key = String($(this).attr("data-key") || "");
        if (!key) return;
        var on = false;
        if (key === "filterBarHideFunc") on = hideFunc;
        else if (key === "filterBarHideFav") on = hideFav;
        else on = !!s[key];
        $(this).toggleClass("on", on)
            .removeClass("disabled-by-parent")
            .attr("aria-disabled", "false");
    });
}

// 按当前设置应用筛选栏显隐 / 字体组拆开状态（启动与切换时调用）
function applyTagsFilterVisibility() {
    var s = (typeof g_settings !== "undefined" && g_settings) ? g_settings : {};
    var hidden = !!s.tagsFilterHidden;
    $(".chosebar_box").toggleClass("hide", hidden);
    $(".fontlist_box").toggleClass("top7", hidden);
    $(".topsl").toggleClass("hide", hidden);
    applyFilterDisplayOptions();
    var $btn = $(".filter_buttom");
    $btn.toggleClass("off", hidden);
    $btn.attr("title", (hidden ? "显示筛选栏" : "隐藏筛选栏") + "（右键设置）");
    if (typeof refWindowSize === "function") refWindowSize();
}

// 左键：只隐藏 / 显示筛选栏
function toggleTagsFilter() {
    if (typeof g_settings === "undefined" || !g_settings) return;
    var next = !g_settings.tagsFilterHidden;
    g_settings.tagsFilterHidden = next;
    // 从主界面重新显示整条筛选栏时，把分类栏 / 收藏栏也一起恢复显示
    if (!next) {
        g_settings.filterBarHideFunc = false;
        g_settings.filterBarHideFav = false;
    }
    if (typeof saveSettings === "function") saveSettings();
    applyTagsFilterVisibility();
    $(".search_inp").val("");
    if ($(".fontlist_search").is(":visible")) seacher_start("");
}

function ftOpenFilterSettingsPage() {
    if (typeof showAppPage === "function") showAppPage("filtersettings", true);
    applyFilterDisplayOptions();
}

$(document).on("contextmenu", ".filter_buttom", function (e) {
    e.preventDefault();
    e.stopPropagation();
    ftOpenFilterSettingsPage();
    return false;
});
$(document).on("keydown.ftInfoEsc", function (e) {
    if (e.which === 27 || e.keyCode === 27) {
        $(".ft_info_menu").remove();
        $(".fontitem .info_pick.open").removeClass("open");
    }
});
$(document).on("click", ".page7 .ftset_return", function (e) {
    e.preventDefault();
    if (typeof showAppPage === "function") showAppPage("main", true);
    return false;
});
$(document).on("click", ".page7 .ftset_item", function (e) {
    e.preventDefault();
    var key = String($(this).attr("data-key") || "");
    if (!key || typeof g_settings === "undefined" || !g_settings) return;
    // 非筛选栏开关（例如拆开字体组）直接切换，不要影响筛选栏总开关
    if (key !== "filterBarHideFunc" && key !== "filterBarHideFav") {
        g_settings[key] = !g_settings[key];
        if (typeof saveSettings === "function") saveSettings();
        applyTagsFilterVisibility();
        return;
    }
    var wasMaster = !!g_settings.tagsFilterHidden;
    var oldEffFunc = wasMaster || !!g_settings.filterBarHideFunc;
    if (wasMaster) {
        // 主界面隐藏整条筛选栏时，进入设置两个子项显示为开；
        // 点掉其中一个，就显示对应的那一部分，另一个保持隐藏
        g_settings.tagsFilterHidden = false;
        if (key === "filterBarHideFunc") {
            g_settings.filterBarHideFunc = false;
            g_settings.filterBarHideFav = true;
        } else if (key === "filterBarHideFav") {
            g_settings.filterBarHideFav = false;
            g_settings.filterBarHideFunc = true;
        }
    } else {
        g_settings[key] = !g_settings[key];
        g_settings.tagsFilterHidden = !!(g_settings.filterBarHideFunc && g_settings.filterBarHideFav);
    }
    // 关闭「隐藏分类栏」时，如果原因是所有分类都被逐个隐藏，则把分类恢复显示
    var newEffFunc = !!g_settings.tagsFilterHidden || !!g_settings.filterBarHideFunc;
    if (oldEffFunc && !newEffFunc && typeof ensureTagGroups === "function") {
        ensureTagGroups();
        var groups = g_settings.tagGroups || [];
        var anyVisible = false;
        for (var gi = 0; gi < groups.length; gi++) {
            if (groups[gi].visible !== false && !groups[gi].hiddenBar) { anyVisible = true; break; }
        }
        if (groups.length && !anyVisible) {
            for (var gj = 0; gj < groups.length; gj++) {
                groups[gj].visible = true;
                groups[gj].hiddenBar = false;
            }
            if (typeof ensureCategoryBars === "function") ensureCategoryBars();
            if (typeof reloadChooserBar === "function") reloadChooserBar(true);
            if (typeof renderTagManage === "function") renderTagManage();
        }
    }
    if (typeof saveSettings === "function") saveSettings();
    applyTagsFilterVisibility();
});
$(document).on("keydown", ".page7 .ftset_item", function (e) {
    if (e.which === 13 || e.which === 32) { e.preventDefault(); $(this).trigger("click"); }
});

// 兼容旧调用：左键点击筛选栏按钮按三态循环

// 从 PS 读取当前选中文字图层使用的字体，并在字体列表 / 检测页里定位
function locateCurrentFont() {
    cs.evalScript('getCurrentTextFontInfo()', function (result) {
        try {
            var info = JSON.parse(result);
            if (!info || !info.hasText) {
                // 文档里有文字图层但当前没有选中文字图层（不能默认用最上面的图层去定位）
                if (typeof showNotice === "function") {
                    showNotice("请先选择文字图层");
                } else {
                    showToast("请先选择文字图层", "warn");
                }
                return;
            }

            // PS 里多选了多个文字图层、且字体不一样时，一次把这几个字体都定位出来
            var items = (info.items && info.items.length) ? info.items : [info];
            ftDebug("[漫嵌] 定位字体：选中文字图层 " +
                (info.layerCount === undefined ? "?" : info.layerCount) +
                " 个 / 不同字体 " + items.length + " 个" +
                (info.debug ? "（" + info.debug + "）" : "") +
                (info.items ? "" : "（JSX 没返回 items，多半是改完没重启 Photoshop）") +
                (items.length ? "：" + items.map(function (x) {
                    return x.family || x.postScriptName || x.fontName || "?";
                }).join("、") : ""));
            if (items.length > 1) {
                locateMultipleCurrentFonts(items);
                return;
            }

            var fontName = info.family || info.postScriptName || info.fontName || "未知字体";

            // 先在当前标签范围内找，找不到再回到「全部」找一次（和检测页的「定位」一致）
            var where = "";
            if (typeof locateInCurrentThenAll === "function") where = locateInCurrentThenAll(info);
            else if (typeof tryLocateInCurrent === "function" && tryLocateInCurrent(info)) where = "current";

            // 正常定位成功不再提示，只有真找不到才警告（明确提醒只识别 Fonts 字体库）
            if (where !== "current" && where !== "all") {
                showToast("「" + fontName + "」不在字体库中", "warn");
            }
        }
        catch (e) {
            ftDebug(e);
            showToast("定位失败：无法解析当前字体信息", "error");
        }
    });
}

// 一次定位多个字体：先切到「全部」，保证这些字体都不会被标签筛选藏起来；
// 再逐个高亮（第二次起不清掉前面已定位的），最后滚到第一个匹配项。
function locateMultipleCurrentFonts(items) {
    if (typeof getbooList !== "function" || typeof tryLocateInCurrent !== "function") {
        showToast("当前环境不支持多字体定位", "warn");
        return;
    }

    // 定位前不再折叠所有字体组（那样会整屏跳动）；只展开定位到的组即可

    $(".chooser_input").each(function () { this.checked = true; });

    $(".pick").removeClass("pick");
    $(".pickG").removeClass("pickG");
    $(".located").removeClass("located");
    if (typeof refPickfont === "function") refPickfont();
    getbooList();

    var names = [];
    var missing = [];
    var seen = {};
    for (var i = 0; i < items.length; i++) {
        var it = items[i];
        if (!it) continue;
        var key = String(it.postScriptName || it.family || it.fontName || "").toLowerCase();
        if (key && seen[key]) continue;
        if (key) seen[key] = true;
        if (tryLocateInCurrent(it, true)) {
            names.push(it.family || it.postScriptName || it.fontName || "未知字体");
        } else {
            missing.push(it.family || it.postScriptName || it.fontName || "未知字体");
        }
    }

    var $first = $(".located").first();
    if ($first.length) ftScrollRowIntoView($first[0], "center");

    // 有缺失时明确提示缺少哪些字体（并提醒系统已安装的字体也需放入 Fonts）
    if (missing.length) {
        showToast("字体库缺少：" + missing.join("、"), "warn");
    }
}

// keepExisting = true 时保留已有高亮，用于「一次定位多个字体」逐个追加
function tryLocateInCurrent(info, keepExisting) {
    if (!keepExisting) {
        $(".pick").removeClass("pick");
        $(".pickG").removeClass("pickG");
        $(".located").removeClass("located");
        if (typeof refPickfont === "function") refPickfont();
    }

    // 优先按字族定位组
    var groupResult = findMatchingGroupByFamily(info.family);
    if (groupResult) {
        var $groupItem = $(".groupItem").filter(function () {
            return $(this).attr("font_group_name") == groupResult.groupName;
        }).first();

        if ($groupItem.length > 0 && !$groupItem.hasClass("hide")) {
            var $group = $groupItem.closest('.group');
            var gid = $group.attr('id');
            var chk = gid ? document.getElementById('cgroup' + gid.replace('group', '')) : null;
            // 展开定位到的这个组（保持原来的直接展开方式）
            if (typeof setGroupExpanded === "function") setGroupExpanded(groupResult.groupName, true);
            if (chk) chk.checked = false;
            $groupItem.addClass("pickG located");
            g_pickLastGroup = groupResult.index;
            g_pickLastGroup_element = $groupItem;
            ftScrollRowIntoView($groupItem[0], "center");
            // 找到组内匹配的特定字体
            var matchedFont = findMatchingFont(info);
            var $targetFont;
            if (matchedFont) {
                $targetFont = $group.find(".fontitem[id='fid" + matchedFont._id + "']");
            }
            if (!$targetFont || $targetFont.length === 0) {
                $targetFont = $group.find('.fontitem:not(.groupItem):not(.hide)').first();
            }
            if ($targetFont.length > 0) {
                $targetFont.addClass('pick located');
            }
            return true;
        }
    }

    // 回退：按字体匹配
    var matchedFont = findMatchingFont(info);
    if (matchedFont) {
        var target = $(".fontitem[id='fid" + matchedFont._id + "']");
        if (target.length > 0 && !target.hasClass("hide")) {
            var $group2 = target.closest('.group');
            if ($group2.length > 0) {
                // 展开这个字体所在的组（原本是收起状态时做一次柔和展开动画）
                var $gi2 = $group2.find(".groupItem").first();
                var gn2 = $gi2.attr("font_group_name");
                var gid2 = $group2.attr('id');
                var chk2 = gid2 ? document.getElementById('cgroup' + gid2.replace('group', '')) : null;
                if (gn2 && typeof setGroupExpanded === "function") setGroupExpanded(gn2, true);
                if (chk2) chk2.checked = false;
            }
            target.addClass('pick located');
            ftScrollRowIntoView(target[0], "center");
            return true;
        }
    }
    return false;
}

function findMatchingFont(info) {
    function scan(list) {
        for (var i = 0; i < list.length; i++) {
            if (list[i]._type == "font") {
                var samePostScript = info.postScriptName && list[i].postScriptName == info.postScriptName;
                var sameName = info.fontName && list[i].name == info.fontName;
                var sameFamilyStyle = info.family && info.style && list[i].family == info.family && list[i].style == info.style;
                if (samePostScript || sameName || sameFamilyStyle) {
                    return list[i];
                }
            }
            else if (list[i]._type == "group") {
                var result = scan(list[i].fonts);
                if (result) {
                    return result;
                }
            }
        }
        return null;
    }

    return scan(fontages.list);
}

// 在 fontages 列表中按字族匹配并返回组信息 { index: <listIndex>, groupName: <name> }
function findMatchingGroupByFamily(family) {
    if (!family) return null;

    // 1) 直接匹配组名
    for (var i = 0; i < fontages.list.length; i++) {
        if (fontages.list[i]._type == "group" && fontages.list[i].groupName == family) {
            return { index: i, groupName: fontages.list[i].groupName };
        }
    }

    // 2) 宽松匹配：按组内字体的 postScriptName / name / family 匹配
    for (var i = 0; i < fontages.list.length; i++) {
        if (fontages.list[i]._type == "group") {
            var fonts = fontages.list[i].fonts;
            for (var j = 0; j < fonts.length; j++) {
                var f = fonts[j];
                if (!f) continue;
                if (f.postScriptName && f.postScriptName == family) {
                    return { index: i, groupName: fontages.list[i].groupName };
                }
                if (f.name && f.name == family) {
                    return { index: i, groupName: fontages.list[i].groupName };
                }
                if (f.family && f.family == family) {
                    return { index: i, groupName: fontages.list[i].groupName };
                }
            }
        }
    }

    // 第 3 段旧循环与第 2 段的 postScriptName 判断完全重复，已删除（少一次全表 O(n²)）

    return null;
}

function ftUIOnWindowResize() {
    refWindowSize();
    // CEP 里 resize 事件有时早于最终尺寸，补一次延迟校正
    clearTimeout(refWindowSize._retry);
    refWindowSize._retry = setTimeout(refWindowSize, 120);

    // 宽度变化后标签行数会变，重新判断各栏是否需要「展开」按钮
    clearTimeout(refWindowSize._barRetry);
    refWindowSize._barRetry = setTimeout(function () {
        if (typeof showOverHeightBut === "function") showOverHeightBut();
    }, 160);
}
$(window).on("resize.ftui", ftUIOnWindowResize);

// 面板停靠/拆分时偶尔会漏掉 resize 事件，这里做低频兜底检查；隐藏时不做无意义比对，卸载时清理
var g_uiResizeFallbackTimer = setInterval(function () {
    if (document.hidden) return;
    var w = window.innerWidth, h = window.innerHeight;
    if (w !== refWindowSize._lastW || h !== refWindowSize._lastH) {
        refWindowSize();
    }
}, 400);

// CEP 面板首次打开时窗口尺寸往往稍后才最终确定，这里再补两次校正，
// 避免底部工具栏在首帧被算到面板之外（表现为「最下面的按钮不见了」）。
var g_uiBootTimers = [];
$(function () {
    g_uiBootTimers.push(setTimeout(refWindowSize, 150));
    g_uiBootTimers.push(setTimeout(refWindowSize, 500));
});

// 面板从后台被切换回前台时也校正一次（CEP 里不一定触发 resize）
function ftUIOnVisibilityChange() {
    if (!document.hidden) refWindowSize();
}
document.addEventListener("visibilitychange", ftUIOnVisibilityChange);

// 字号 +1 / -1 按钮
var g_fontSizeStyle = null;
var g_fontSizeApplied = null;
function applyFontSize() {
    $(".srang").text(g_fsize);
    // 一条规则覆盖所有字体项；字号没变时连规则都不用重写
    if (g_fontSizeStyle && g_fontSizeApplied === g_fsize) return;
    if (!g_fontSizeStyle) {
        g_fontSizeStyle = $('<style id="ft_fontsize_style"></style>').appendTo("head");
    }
    g_fontSizeStyle.text(".fontitem{font-size:" + g_fsize + "px !important;}");
    g_fontSizeApplied = g_fsize;
}

function saveFontSize() {
    if (typeof g_settings !== "undefined") {
        g_settings.fontSize = g_fsize;
        saveSettings();
    }
}

$('#size_up').on('click', function () {
    if (g_fsize < 70) g_fsize++;
    applyFontSize();
    saveFontSize();
});

$('#size_down').on('click', function () {
    if (g_fsize > 8) g_fsize--;
    applyFontSize();
    saveFontSize();
});

// 预览文字默认值：固定为「預覽文字」（不跟随界面语言，也不沿用之前的预览文字）
function ftDefaultPreviewText() {
    return "預覽文字";
}

// 把预览文字重置为默认值：不保留之前的预览文字
function resetPreviewTextToDefault(save) {
    var t = ftDefaultPreviewText();
    var $inp = $(".preview_text");
    if ($inp.length && $inp.val() !== t) $inp.val(t);
    if (typeof g_previewLayerTextLines !== "undefined") g_previewLayerTextLines = [];
    if (typeof g_settings !== "undefined" && g_settings) {
        g_settings.previewText = t;
        if (save && typeof saveSettings === "function") saveSettings();
    }
    if (typeof invalidatePreviewText === "function") invalidatePreviewText();
    return t;
}

$('#view_mod2').mousedown(function () {
    if (typeof cancelPreviewTextSync === "function") cancelPreviewTextSync();
    if (typeof hidePreviewFontTip === "function") hidePreviewFontTip();
    if (typeof resetPreviewFontZoom === "function") resetPreviewFontZoom();
    invalidatePreviewText();
    fontlistDisplayFromFamily();
    saveViewMode();
});


$('#view_mod3').mouseup(
    function () {
        var wasPreview = (typeof g_vmod !== "undefined" && g_vmod === 3);
        if (typeof hidePreviewFontTip === "function") hidePreviewFontTip();
        if (typeof resetPreviewFontZoom === "function") resetPreviewFontZoom();
        // 从名称切换到预览视图时，预览文字回到默认「预览文字」，不保留之前输入/同步的文字
        if (!wasPreview) resetPreviewTextToDefault(true);
        $(".preview_text").css("display", "block");
        if (typeof ftSetPreviewTextInputVisible === "function") ftSetPreviewTextInputVisible(true);
        invalidatePreviewText();
        fontlistDisplayFromPreview();
        saveViewMode();
        // 活动图层是文字图层时，把该图层文字同步进预览框（非文字图层保持原预览文字）
        if (typeof syncPreviewTextFromActiveTextLayer === "function") syncPreviewTextFromActiveTextLayer();
    });


// 预览文字：合并连续输入，一帧（约 16ms）内只刷新一次列表
// 用 setTimeout 而不是 requestAnimationFrame：面板在后台/被挂起时 rAF 可能不触发，
// 一旦漏掉一帧，靠 id 判断的「进行中」标记就会永远为真，导致之后再也不刷新。
var g_previewComposing = false;
var g_previewTimer = 0;

function schedulePreviewRefresh() {
    if (g_previewTimer) clearTimeout(g_previewTimer);
    g_previewTimer = setTimeout(function () {
        g_previewTimer = 0;
        fontlistDisplayFromPreview();
    }, 16);
}

$('.preview_text')
    .on("compositionstart", function () {
        // 输入法组合期间不要改动列表 DOM，否则会打断组合（表现为「打不出字」）
        g_previewComposing = true;
    })
    .on("compositionend", function () {
        g_previewComposing = false;
        if (typeof g_previewLayerTextLines !== "undefined") g_previewLayerTextLines = [];
        fontlistDisplayFromPreview(true);
        if (typeof g_settings !== "undefined") {
            g_settings.previewText = $(this).val();
            saveSettings();
        }
    })
    .on("input", function (e) {
        var oe = e.originalEvent;
        if (g_previewComposing || (oe && oe.isComposing)) return;

        // 手动改了预览文字：不再对应原来的文字图层，悬停提示里不再显示旧图层的完整文字
        if (typeof g_previewLayerTextLines !== "undefined") g_previewLayerTextLines = [];
        schedulePreviewRefresh();

        if (typeof g_settings !== "undefined") {
            g_settings.previewText = $(this).val();
            saveSettings();
        }
    });

function saveViewMode() {
    if (typeof g_settings !== "undefined") {
        g_settings.viewMode = g_vmod;
        saveSettings();
    }
}


// 取字体项的第一个直接子 span（列表里的显示文字）
function ftFirstChildSpan(el) {
    if (!el) return null;
    for (var n = el.firstChild; n; n = n.nextSibling) {
        if (n.nodeType === 1 && n.tagName === "SPAN") return n;
    }
    return null;
}

// 按「名称」显示列表文字：原生 DOM 遍历，且文字没变就不写 textContent，
// 避免每次搜索 / 切换视图都把上千个节点重设一遍造成无谓的重排
function applyFontListLabelMode() {
    var attr = "font_family";
    var nodes = document.querySelectorAll(".fontitem:not(.groupItem)");
    for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        var span = ftFirstChildSpan(el);
        if (!span) continue;
        var v = el.getAttribute(attr) || "";
        if (span.textContent !== v) span.textContent = v;
    }
    var groupItems = document.querySelectorAll(".groupItem");
    for (var j = 0; j < groupItems.length; j++) {
        var gel = groupItems[j];
        var gspan = null;
        for (var n = gel.firstChild; n; n = n.nextSibling) {
            if (n.nodeType === 1 && n.tagName === "SPAN" && String(n.className).indexOf("font_number") === -1) {
                gspan = n;
                break;
            }
        }
        if (!gspan) continue;
        var gv = gel.getAttribute("font_group_name") || "";
        if (gspan.textContent !== gv) gspan.textContent = gv;
    }
}

// 显示 / 隐藏底栏预览文字输入框：输入框始终占位（只切 visibility），
// 名称 / 预览切换时底栏高度固定为「出现输入框」的高度，不再闪烁抖动
function ftSetPreviewTextInputVisible(show) {
    var inps = document.querySelectorAll(".preview_text");
    for (var i = 0; i < inps.length; i++) {
        inps[i].style.display = "block";
        inps[i].style.visibility = show ? "visible" : "hidden";
        inps[i].style.pointerEvents = show ? "auto" : "none";
    }
}

function fontlistDisplayFromFamily() {
    g_vmod = 2;
    ftSetPreviewTextInputVisible(false);
    if (document.body && document.body.classList.contains("ft-view-preview")) {
        document.body.classList.remove("ft-view-preview");
    }
    // 名称标签在列表渲染 / 增量更新时已预写入隐藏的 .ft_lname span，这里仅在脏标记存在时同步一次
    ensureFontNameLabels();
}


/**
 * 可变字体（Variable Font）会被 Photoshop 拆成大量命名实例导出，
 * 例如 Acumin Variable Concept 有 90 个实例，它们的 name / family 完全相同，
 * 只有 style（ExtraCondensed Thin、Wide Black Italic …）不同。
 * 这里在同一容器内出现重名时补上样式名，避免列表看起来像重复 Bug。
 * $scope 可选（jQuery 对象）：只处理指定容器，搜索结果渲染时无需重扫主列表。
 */
function disambiguateLabels($scope) {
    // 名称已经直接使用字体文件内的安装名称，不再根据字重自行拼接后缀
    return;
    var roots = [];
    if ($scope && $scope.length) {
        var scoped = $scope.get();
        for (var s = 0; s < scoped.length; s++) roots.push(scoped[s]);
    } else {
        var listEls = document.querySelectorAll(".fontlist, .fontlist_search");
        for (var r = 0; r < listEls.length; r++) roots.push(listEls[r]);
    }

    for (var ri = 0; ri < roots.length; ri++) {
        var root = roots[ri];
        if (!root) continue;
        var containers = [root];
        var groups = root.querySelectorAll(".group");
        for (var g = 0; g < groups.length; g++) containers.push(groups[g]);

        for (var c = 0; c < containers.length; c++) {
            var box = containers[c];
            var map = Object.create(null);
            var order = [];
            var kids = box.children;
            for (var k = 0; k < kids.length; k++) {
                var el = kids[k];
                if (!el.classList || !el.classList.contains("fontitem") || el.classList.contains("groupItem")) continue;
                var span = ftFirstChildSpan(el);
                if (!span) continue;
                var txt = span.textContent;
                if (map[txt]) {
                    map[txt].push(el);
                } else {
                    map[txt] = [el];
                    order.push(txt);
                }
            }

            for (var oi = 0; oi < order.length; oi++) {
                var key = order[oi];
                var items = map[key];
                if (items.length < 2) continue;
                for (var i = 0; i < items.length; i++) {
                    var style = items[i].getAttribute("font_style") || "";
                    if (!style) continue;
                    var sp = ftFirstChildSpan(items[i]);
                    if (!sp) continue;
                    var newTxt = key + " " + style;
                    if (sp.textContent !== newTxt) sp.textContent = newTxt;
                }
            }
        }
    }
}


// 上次写入列表的预览文字：值没变就不重复遍历 DOM
var g_lastPreviewText = null;
// 列表重建后名称标签（.ft_lname）需要同步一次；平时切换「名称 / 预览」只切 body 类，不再改 DOM 文本
var g_nameLabelsDirty = true;
// 预览文字 span 的节点列表缓存：每次输入预览文字都 querySelectorAll 全量扫描（1500+ 节点）没必要，
// 列表重绘 / 搜索重绘 / 增量更新时失效重建
var g_previewSpanCache = null;

function ftInvalidatePreviewSpans() {
    g_previewSpanCache = null;
}

function getPreviewSpans() {
    if (g_previewSpanCache) return g_previewSpanCache;
    g_previewSpanCache = document.querySelectorAll(".fontitem:not(.groupItem)>span.ft_lpreview");
    return g_previewSpanCache;
}

function markFontNameLabelsDirty() {
    g_nameLabelsDirty = true;
    g_previewSpanCache = null;
}

// 主列表整表重绘后：新写入的 HTML 已带正确字族名，只需做重名消歧并失效预览 span 缓存，
// 不再遍历 1500+ 节点逐个读属性 / 回写 textContent（原来这一步在每次整表重绘里约占 6~7ms）
function ftPrepareLabelsForRenderedContainer($container) {
    g_nameLabelsDirty = false;
    g_previewSpanCache = null;
    if (typeof disambiguateLabels === "function") disambiguateLabels($container);
}

function ensureFontNameLabels() {
    if (!g_nameLabelsDirty) return;
    g_nameLabelsDirty = false;
    applyFontListLabelMode();
    disambiguateLabels();
}

function invalidatePreviewText() {
    g_lastPreviewText = null;
}

// ========== 预览模式：鼠标悬停在字体项上显示该字体名称 ==========
// 预览模式下列表里每行显示的都是同一段预览文字，悬停时用轻量浮层提示这一行是什么字体。
var g_previewTipEl = null;

function ensurePreviewFontTip() {
    if (g_previewTipEl && g_previewTipEl.parentNode) return g_previewTipEl;
    var el = document.getElementById("ft_preview_font_tip");
    if (!el) {
        el = document.createElement("div");
        el.id = "ft_preview_font_tip";
        el.className = "ft_preview_font_tip";
        el.setAttribute("aria-hidden", "true");
        var fam = document.createElement("div");
        fam.className = "ft_preview_tip_family";
        var sample = document.createElement("div");
        sample.className = "ft_preview_tip_sample hide";
        el.appendChild(fam);
        el.appendChild(sample);
        document.body.appendChild(el);
    }
    g_previewTipEl = el;
    return el;
}

// 浮层顶部只显示字体字族；下方大字体区域直接显示文本图层全部文字（不再有独立的底部小字块）
function setPreviewFontTipContent(el, label) {
    var fam = el.querySelector(".ft_preview_tip_family");
    if (!fam) {
        el.textContent = label;
        return;
    }
    if (fam.textContent !== label) fam.textContent = label;
}

function previewFontTipLabel($item) {
    // 优先显示字族（中文字体名），没有字族再退回全名 / PostScript 名
    var family = $.trim(String($item.attr("font_display") || $item.attr("font_family") || ""));
    var name = $.trim(String($item.attr("font_name") || ""));
    var style = $.trim(String($item.attr("font_style") || ""));
    var ps = $.trim(String($item.attr("font_postscriptname") || ""));
    var label = family || name || ps;
    if (!label) return "";
    // 非 Regular 的样式若没包含在字族里，补在末尾，方便区分同族不同字重
    if (style && style.toLowerCase() !== "regular" && label.toLowerCase().indexOf(style.toLowerCase()) === -1) {
        label += " · " + style;
    }
    return label;
}

function hidePreviewFontTip() {
    if (!g_previewTipEl) return;
    // 已经隐藏时不再写 DOM：预览模式下鼠标在字体行上移动会高频触发这里，
    // 每次 classList.remove / setAttribute 都会产生无意义样式计算
    if (!g_previewTipEl.classList.contains("show") && g_previewTipEl.getAttribute("aria-hidden") === "true") return;
    g_previewTipEl.classList.remove("show");
    g_previewTipEl.setAttribute("aria-hidden", "true");
}

function updatePreviewFontTip(e) {
    if (typeof g_vmod === "undefined" || g_vmod !== 3) {
        hidePreviewFontTip();
        return;
    }
    var $item = $(this);
    // 组标题仍然显示组名，不需要提示；操作图标自带 title，悬停时让出位置
    if ($item.hasClass("groupItem") || (e.target && $(e.target).closest(".opbar").length)) {
        hidePreviewFontTip();
        return;
    }
    // 只有悬停达到通用时间、进入了放大字体面板状态才显示浮层；
    // 之前不显示半成品/过渡面板，避免鼠标扫过时闪现或界面抖动
    if (!g_previewZoomActive || g_previewZoomItem !== this) {
        hidePreviewFontTip();
        return;
    }
    // 已经显示时鼠标在行内移动不需要重复刷新/重排，避免界面抖动
    if (g_previewTipEl && g_previewTipEl.classList.contains("show")) return;
    showPreviewFontPanel(this, $item);
}

// 计算居中面板的垂直位置：优先放在悬停字体行下方，下方空间不够就放在上方，避免遮挡该行
function positionPreviewFontPanelForRow(tip, el) {
    if (!tip || !el || !el.getBoundingClientRect) return;
    var vw = window.innerWidth || document.documentElement.clientWidth || 350;
    var vh = window.innerHeight || document.documentElement.clientHeight || 800;
    var h = tip.offsetHeight || 0;
    var row = el.getBoundingClientRect();
    var gap = 8;
    var edge = 6;
    var below = vh - row.bottom - gap;
    var above = row.top - gap;
    var top;
    if (below >= h + edge) {
        top = row.bottom + gap;
    } else if (above >= h + edge) {
        top = row.top - gap - h;
    } else if (below >= above) {
        top = row.bottom + gap;
        if (top + h > vh - edge) top = vh - edge - h;
    } else {
        top = row.top - gap - h;
        if (top < edge) top = edge;
    }
    if (top < edge) top = edge;
    if (top + h > vh - edge) top = Math.max(edge, vh - edge - h);
    var topStr = Math.round(top) + "px";
    if (tip.style.top !== topStr) tip.style.top = topStr;
}

// 显示居中字体显示面板（水平居中，垂直方向避开悬停的字体行）
function showPreviewFontPanel(el, $item) {
    if (!$item || !$item.length) return;
    // 预览文字为空时列表按字体名称显示（与名称视图一致），不再弹出只有字族的空壳浮层
    if (previewTextIsEmpty()) {
        hidePreviewFontTip();
        return;
    }
    var label = previewFontTipLabel($item);
    if (!label) {
        hidePreviewFontTip();
        return;
    }
    var tip = ensurePreviewFontTip();
    setPreviewFontTipContent(tip, label);
    var vw = window.innerWidth || document.documentElement.clientWidth || 350;
    var maxWStr = Math.min(320, vw - 24) + "px";
    if (tip.style.maxWidth !== maxWStr) tip.style.maxWidth = maxWStr;
    refreshPreviewFontSample(tip, $item);
    positionPreviewFontPanelForRow(tip, el);
    if (!tip.classList.contains("show")) {
        tip.classList.add("show");
        tip.setAttribute("aria-hidden", "false");
    }
}

// 预览文字 / 文字图层变化时，如果浮层正在显示，就地刷新其内容（不重新弹出）
function refreshVisiblePreviewFontTip() {
    if (!g_previewTipEl || !g_previewTipEl.classList.contains("show")) return;
    if (!g_previewZoomActive || !g_previewZoomItem) return;
    showPreviewFontPanel(g_previewZoomItem, $(g_previewZoomItem));
}

$(document).on("mousemove", ".fontlist .fontitem, .fontlist_search .fontitem", updatePreviewFontTip);
$(document).on("mousedown", hidePreviewFontTip);
$(window).on("resize.ftui blur.ftui", hidePreviewFontTip);

// ========== 预览模式：鼠标悬停达到常见软件的悬停反馈时间（约 0.5 秒）后，
// 在插件面板正中显示字体显示面板：顶部字体字族 + 中间大字体显示预览文字（用对应字体） ==========
var PREVIEW_FONT_ZOOM_DELAY = 500;
var g_previewZoomTimer = 0;
var g_previewZoomItem = null;     // 正在计时 / 已显示字体显示面板的字体项
var g_previewZoomActive = false;  // 当前项是否已到悬停时间、需要显示字体显示面板

function hidePreviewFontSample(el) {
    if (!el) return;
    var smp = el.querySelector(".ft_preview_tip_sample");
    if (!smp) return;
    // 只在状态确实需要变化时才写 DOM，避免鼠标移动时反复触发样式重算
    if (!smp.classList.contains("hide")) smp.classList.add("hide");
    if (smp.textContent !== "") smp.textContent = "";
    if (smp.style.fontFamily !== "") smp.style.fontFamily = "";
    if (smp.style.fontWeight !== "") smp.style.fontWeight = "";
    if (smp.style.fontStyle !== "") smp.style.fontStyle = "";
    if (smp.style.fontSize !== "") smp.style.fontSize = "";
}

// 预览文字是否为空（空白也算空）：空时列表回退为显示字体名称
function previewTextIsEmpty() {
    var inp = document.querySelector(".preview_text");
    var t = inp ? inp.value : "";
    return t === undefined || t === null || $.trim(String(t)) === "";
}

function getPreviewZoomSampleText() {
    // 悬停面板只显示预览框里的预览文字，不再显示文字图层的全部文字
    var inp = document.querySelector(".preview_text");
    return String((inp && inp.value) || "");
}

// 填充/刷新浮层里的放大字体显示区域：文字用该行字体，字号取当前预览字号约 2 倍并按最长行适配面板宽度
function refreshPreviewFontSample(el, $item) {
    if (!el) return;
    var smp = el.querySelector(".ft_preview_tip_sample");
    if (!smp) return;
    if (!g_previewZoomActive || !$item || !$item.length) {
        hidePreviewFontSample(el);
        return;
    }
    var sample = getPreviewZoomSampleText();
    if (sample === "") {
        hidePreviewFontSample(el);
        return;
    }
    var fam = "";
    try { fam = $item[0].style.fontFamily || ""; } catch (eFam) { fam = ""; }
    if (!fam) {
        try { fam = window.getComputedStyle($item[0]).fontFamily || ""; } catch (eFam2) { fam = ""; }
    }
    if (fam) {
        try { if (typeof ftEnsureFaceFromCssFamily === "function") ftEnsureFaceFromCssFamily(fam); } catch (eFaceEnsure) { }
        if (smp.style.fontFamily !== fam) smp.style.fontFamily = fam;
    }
    // 同步该行的字重 / 斜体，让放大预览与列表行使用同一字面（避免默认字重造成粗细不一致）
    var wt = "";
    var stl = "";
    try { wt = $item[0].style.fontWeight || ""; stl = $item[0].style.fontStyle || ""; } catch (eFace) { }
    if (wt && smp.style.fontWeight !== wt) smp.style.fontWeight = wt;
    if (stl && smp.style.fontStyle !== stl) smp.style.fontStyle = stl;
    var vw = window.innerWidth || document.documentElement.clientWidth || 350;
    var maxW = Math.min(320, vw - 24);
    var maxWStr = maxW + "px";
    if (el.style.maxWidth !== maxWStr) el.style.maxWidth = maxWStr;
    // 字号比之前稍微小一点（约当前预览字号的 2 倍），并保证整段预览文字能在一行内放下
    var basePx = Math.max(22, Math.round((typeof g_fsize !== "undefined" ? g_fsize : 16) * 2));
    if (basePx > 64) basePx = 64;
    var lines = sample.split("\n");
    var maxChars = 0;
    for (var li = 0; li < lines.length; li++) {
        var n = 0;
        var line = lines[li];
        for (var i = 0; i < line.length; i++) {
            var code = line.charCodeAt(i);
            if (code >= 0xD800 && code <= 0xDBFF && i + 1 < line.length) { n++; i++; } else n++;
        }
        if (n > maxChars) maxChars = n;
    }
    var contentW = maxW - 24;   // 面板左右 padding 各 12px
    if (maxChars > 0) {
        var fit = Math.floor(contentW / maxChars);
        if (fit < basePx) basePx = Math.max(12, fit);
    }
    if (smp.textContent !== sample) smp.textContent = sample;
    var sizeStr = basePx + "px";
    if (smp.style.fontSize !== sizeStr) smp.style.fontSize = sizeStr;
    if (smp.classList.contains("hide")) smp.classList.remove("hide");
}

function resetPreviewFontZoom() {
    if (g_previewZoomTimer) {
        try { clearTimeout(g_previewZoomTimer); } catch (eZt) { }
        g_previewZoomTimer = 0;
    }
    g_previewZoomActive = false;
    g_previewZoomItem = null;
    hidePreviewFontSample(g_previewTipEl);
    hidePreviewFontTip();
}

function onPreviewFontItemEnter(e) {
    if (typeof g_vmod === "undefined" || g_vmod !== 3) return;
    var el = this;
    if (!el || $(el).hasClass("groupItem")) return;
    // 换到另一行：清掉上一行的计时和面板，重新计时
    if (g_previewZoomItem === el && (g_previewZoomTimer || g_previewZoomActive)) return;
    resetPreviewFontZoom();
    g_previewZoomItem = el;
    g_previewZoomTimer = setTimeout(function () {
        g_previewZoomTimer = 0;
        if (typeof g_vmod === "undefined" || g_vmod !== 3) return;
        if (!g_previewZoomItem || g_previewZoomItem !== el) return;
        if (!el.parentNode) return;
        if (!$(el).is(":hover")) return;
        if (previewTextIsEmpty()) return;
        g_previewZoomActive = true;
        // 达到悬停时间后一次性显示完整字体显示面板（没有中间的过渡面板）
        showPreviewFontPanel(el, $(el));
    }, PREVIEW_FONT_ZOOM_DELAY);
}

function onPreviewFontItemLeave() {
    var el = this;
    if (g_previewZoomItem !== el) return;
    resetPreviewFontZoom();
}

$(document).on("mouseenter", ".fontlist .fontitem, .fontlist_search .fontitem", onPreviewFontItemEnter);
$(document).on("mouseleave", ".fontlist .fontitem, .fontlist_search .fontitem", function (e) {
    hidePreviewFontTip();
    onPreviewFontItemLeave.call(this, e);
});
function ftUIOnPreviewScroll() {
    hidePreviewFontTip();
    resetPreviewFontZoom();
}
try {
    window.addEventListener("scroll", ftUIOnPreviewScroll, true);
} catch (eScrollTip2) { }
$(window).on("blur.ftui", resetPreviewFontZoom);

// 注册 ui.js 模块卸载清理：定时器、窗口/文档监听、预览浮层状态与 niceScroll 实例
window.__ftRegisterCleanup(function () {
    try { if (g_uiResizeFallbackTimer) clearInterval(g_uiResizeFallbackTimer); } catch (e1) { }
    g_uiResizeFallbackTimer = 0;
    try { clearTimeout(refWindowSize._retry); } catch (e2) { }
    try { clearTimeout(refWindowSize._barRetry); } catch (e3) { }
    refWindowSize._retry = 0;
    refWindowSize._barRetry = 0;
    try {
        for (var bi = 0; bi < g_uiBootTimers.length; bi++) clearTimeout(g_uiBootTimers[bi]);
    } catch (e4) { }
    g_uiBootTimers.length = 0;
    try { if (g_previewTimer) clearTimeout(g_previewTimer); } catch (e5) { }
    g_previewTimer = 0;
    try { if (g_previewZoomTimer) clearTimeout(g_previewZoomTimer); } catch (e6) { }
    g_previewZoomTimer = 0;
    try { document.removeEventListener("visibilitychange", ftUIOnVisibilityChange); } catch (e7) { }
    try { window.removeEventListener("scroll", ftUIOnPreviewScroll, true); } catch (e8) { }
    try { $(window).off(".ftui"); } catch (e9) { }
    g_previewSpanCache = null;
    g_previewTipEl = null;
    g_previewZoomItem = null;
    g_previewZoomActive = false;
    // 销毁 niceScroll 实例，移除它绑在 document/window 上的全局监听
    try {
        var listEls = document.querySelectorAll(".fontlist, .fontlist_search");
        for (var li = 0; li < listEls.length; li++) {
            var $el = $(listEls[li]);
            var ns = $el.getNiceScroll && $el.getNiceScroll();
            if (ns && typeof ns.remove === "function") ns.remove();
        }
    } catch (e10) { }
});

function fontlistDisplayFromPreview(force) {
    g_vmod = 3;
    var inp = document.querySelector(".preview_text");
    var t = inp ? inp.value : "";
    if (t === undefined || t === null || $.trim(String(t)) === "") {
        // 预览文字被删空：只把列表切回名称标签显示（名称 span 已预先写好，不重写任何文字）
        g_lastPreviewText = t;
        if (document.body && document.body.classList.contains("ft-view-preview")) {
            document.body.classList.remove("ft-view-preview");
        }
        ensureFontNameLabels();
        return;
    }
    if (!force && t === g_lastPreviewText) {
        if (document.body) document.body.classList.add("ft-view-preview");
        return;
    }
    g_lastPreviewText = t;

    // 只刷新隐藏的预览文字 span（.ft_lname 名称标签保持不动）；切换模式本身只靠 body 类控制显隐
    // 组头（.groupItem）保留组名，不参与预览文字替换
    var nodes = getPreviewSpans();
    for (var i = 0; i < nodes.length; i++) {
        if (nodes[i].textContent !== t) nodes[i].textContent = t;
    }
    if (document.body) document.body.classList.add("ft-view-preview");
}


//$(".srang").val($(".sizeranger").val());


$(".page1").show();
$(".page2").hide();
$(".page3").hide();
$(".page4").hide();
$(".page5").hide();
$(".page6").hide();
$(".page7").hide();
$(".page8").hide();



new Clipboard('.act_copy');




// 页面切换统一走 main.js 的 showAppPage()：它会在回到主界面时重新测量标签栏
// 高度、重算「展开/收起」下拉图标。以前这里直接 show/hide，在设置里隐藏或
// 显示小标签后返回，图标会一直停在上一次的状态（一行放得下却仍显示，或反过来）。
$("#setting_buttom").bind("click", function () {
    showAppPage("settings");
});


$(".return_buttom").bind("click", function () {
    showAppPage("main");
});

// 重命名字体显示名称：按 PostScript 名存入设置（备份可恢复），并同步字体库 JSON 与列表显示
function ftRenameFontDisplayName(font, newName) {
    if (!font) return false;
    newName = $.trim(String(newName === undefined || newName === null ? "" : newName));
    if (!newName) return false;
    var psKey = String(font.postScriptName || "").toLowerCase();
    if (!g_settings.fontDisplayNames || typeof g_settings.fontDisplayNames !== "object") g_settings.fontDisplayNames = {};
    var orig = String(font._origFamily || "");
    if (psKey) {
        if (orig && newName === orig) delete g_settings.fontDisplayNames[psKey];
        else g_settings.fontDisplayNames[psKey] = newName;
    }
    font.displayName = newName;
    saveSettings();
    try {
        var wantId = "fid" + font._id;
        $(".fontlist .fontitem, .fontlist_search .fontitem").each(function () {
            var $row = $(this);
            if ($row.hasClass("groupItem")) return;
            if (String($row.attr("id") || "") !== wantId) return;
            $row.attr("font_display", newName);
            $row.children(".ft_lname").text(newName).attr("title", newName);
        });
    } catch (eDom) { }
    nowSave();
    return true;
}

function act_info(event) {

    if ($(this).hasClass("info_open")) {
        $(".ft_info_menu").remove();
        $(".fontitem .info_pick.open").removeClass("open");
        var $closeItem = $(this).closest(".fontitem");
        $closeItem.children(".opbar").css({ top: "", webkitTransform: "", transform: "" });
        try { $closeItem[0].style.removeProperty("--ft-head-center"); } catch (eHc2) { }
        $closeItem.removeClass("info_expanded");
        $(this).removeClass("info_open");
        $(this).parent().removeClass("info_open");
        $(this).parent().siblings().filter(".info_box").remove();
        return false;
    }

    $(this).addClass("info_open");
    $(this).parent().addClass("info_open");

    var $item = $(this).closest(".fontitem");
    // 记录展开前右侧三按钮的实际位置与标题行中心，展开后保持原位不动
    var $itemOpbar = $item.children(".opbar");
    var keepOpTop = null;
    var keepHeadCenter = null;
    if ($itemOpbar.length) {
        try {
            var itemRect0 = $item[0].getBoundingClientRect();
            var opRect0 = $itemOpbar[0].getBoundingClientRect();
            if (itemRect0.height > 0) keepHeadCenter = Math.round(itemRect0.height / 2);
            if (opRect0.height > 0) keepOpTop = Math.round(opRect0.top - itemRect0.top);
        } catch (eOpRect) { keepOpTop = null; keepHeadCenter = null; }
    }
    var isGroup = $item.hasClass("groupItem");
    var font = null;
    var groupFonts = null;
    var groupName = "";

    if (isGroup) {
        // 组信息：显示字体组本身的名称、字体数量、功能与删除
        groupName = String($item.attr("font_group_name") || "");
        for (var i = 0; i < fontages.list.length; i++) {
            if (fontages.list[i]._type === "group" && fontages.list[i].groupName === groupName) {
                groupFonts = fontages.list[i].fonts || [];
                if (groupFonts.length > 0) font = groupFonts[0];
                break;
            }
        }
        if (!groupFonts) groupFonts = [];
    } else {
        var fid = $item.attr("id").slice(3);
        font = fontages.index(fid);
        if (!font) return false;
    }

    var funcInfo = ftFuncTagInfo();
    var funcField = funcInfo.field;
    var tagGroups = (typeof ftVisibleTagGroups === "function") ? ftVisibleTagGroups() : [funcInfo.group];
    var funcVals = font ? ftFontFuncTags(font, funcField) : [];
    function tagValsFor(g) {
        if (!g) return [];
        return isGroup ? ftGroupTagsValues(groupFonts, g.field) : (font ? ftFontFuncTags(font, g.field) : []);
    }
    function updateTagPickBtn($btn, g) {
        if (!$btn || !$btn.length || !g) return;
        var vals = tagValsFor(g);
        $btn.toggleClass("is_empty", !vals.length)
            .find(".info_pick_txt").text(vals.length ? vals.join("、") : "无");
    }
    var curGroup = "";
    if (!isGroup) {
        try { curGroup = groupNameOfFont(font) || ""; } catch (eG) { curGroup = ""; }
    }

    // 组显示字体组名称；字体显示安装名称（font.displayName）
    var infoDisplayName = isGroup
        ? groupName
        : String(font.displayName || font.family || font.name || "");
    var o = {
        family: infoDisplayName,
        PostScriptName: isGroup ? "" : font.postScriptName
    };

    var $box = $('#tmpl_info_box').tmpl(o);
    var $ul = $box.find("ul").first();
    if (isGroup) {
        var $staticRows = $box.find(".info_static li");
        var $row2 = $staticRows.eq(1);
        $row2.find(".info_label").text("字体数量").attr("title", "字体数量");
        $row2.find(".info_val").text(String(groupFonts.length) + " 个字体").removeClass("cantedit");
    }

    // 标签大类行：每个显示中的大类一行，点击右侧胶囊弹出多选 / 单选菜单
    if (font) {
        for (var tg = 0; tg < tagGroups.length; tg++) {
            var tagG = tagGroups[tg];
            if (!tagG) continue;
            var tagVals = tagValsFor(tagG);
            $ul.append(
                '<li class="info_ctrl_row info_tag_row" data-group="' + escapeHtml(tagG.id) + '">' +
                '<span class="info_label" title="' + escapeHtml(tagG.name) + '">' + escapeHtml(tagG.name) + '</span>' +
                '<button type="button" class="info_pick info_tag_pick' + (tagVals.length ? "" : " is_empty") + '" data-group="' + escapeHtml(tagG.id) + '" title="点击选择' + escapeHtml(tagG.name) + '标签">' +
                '<span class="info_pick_txt">' + escapeHtml(tagVals.length ? tagVals.join("、") : "无") + '</span>' +
                '<i class="fa fa-angle-down info_pick_caret" aria-hidden="true"></i>' +
                '</button>' +
                '</li>'
            );
        }
    }

    // 「字体组」行：字体可以切换到功能匹配的字体组（功能为「无」时可选全部字体组）
    if (!isGroup) {
        $ul.append(
            '<li class="info_ctrl_row info_group_row">' +
            '<span class="info_label">字体组</span>' +
            '<button type="button" class="info_pick info_group_pick' + (curGroup ? "" : " is_empty") + '" data-ctrl="group" title="点击切换字体组">' +
            '<span class="info_pick_txt">' + escapeHtml(curGroup || "未分组") + '</span>' +
            '<i class="fa fa-angle-down info_pick_caret" aria-hidden="true"></i>' +
            '</button>' +
            '</li>'
        );
    }

    // 「删除」行：点击两次确认后把该字体（字体组头 = 整组字体）从字体库删除（送入回收站）
    // （字体文件可在回收站还原；不会卸载系统已安装的字体）
    $ul.append(
        '<li class="info_ctrl_row info_del_row">' +
        '<span class="info_label">删除</span>' +
        '<button type="button" class="info_del_btn" data-ctrl="del" title="' + (isGroup ? "从字体库删除字体组内全部字体（字体文件送入回收站，可在回收站还原；点两次确认）" : "从字体库删除字体（字体文件送入回收站，可在回收站还原；点两次确认）") + '">' +
        '<i class="fa fa-trash-o" aria-hidden="true"></i>' +
        '<span class="info_del_txt">' + (isGroup ? "删除字体组" : "删除字体") + '</span>' +
        '</button>' +
        // 同一行右侧：重置标签（所有大类标签一律清空为「无」）
        '<button type="button" class="info_reset_btn" title="' +
        (isGroup ? "重置组内所有字体标签为「无」" : "重置所有标签为「无」") +
        '" aria-label="重置标签"><i class="fa fa-refresh" aria-hidden="true"></i></button>' +
        '</li>'
    );

    $box.on("click", ".info_reset_btn", function (e) {
        e.preventDefault();
        e.stopPropagation();
        closeInfoMenus();
        var targets = isGroup ? (groupFonts || []) : [font];
        if (typeof ftResetFontTags === "function") ftResetFontTags(targets);
        // 立即刷新当前展开面板里的标签按钮，不用重新打开
        for (var rtg = 0; rtg < tagGroups.length; rtg++) {
            var rtGroup = tagGroups[rtg];
            if (!rtGroup) continue;
            var $rtBtn = $box.find('.info_tag_pick[data-group="' + rtGroup.id + '"]');
            if ($rtBtn.length) updateTagPickBtn($rtBtn, rtGroup);
        }
        return false;
    });

    // 每个可复制的字段行尾放一个复制图标（平时隐藏，悬停该行才出现）
    $box.find("li").each(function () {
        var $li = $(this);
        if (!$li.find(".info_val").length) return;
        $li.append('<i class="fa fa-files-o info_copy_ico" aria-hidden="true"></i>');
    });

    $(this).parent().after($box);
    $item.addClass("info_expanded");
    if (keepHeadCenter !== null) {
        try { $item[0].style.setProperty("--ft-head-center", keepHeadCenter + "px"); } catch (eHc) { }
    }
    if (keepOpTop !== null && $itemOpbar.length) {
        $itemOpbar.css({ top: keepOpTop + "px", webkitTransform: "none", transform: "none" });
    }

    // 空内容统一显示「无」，不要留白；空值不提供复制
    $box.find(".info_val").each(function () {
        var $v = $(this);
        var raw = $.trim($v.text());
        $v.attr("data-raw", raw);
        if (!raw) {
            $v.text("无").addClass("is_empty");
            $v.closest("li").addClass("info_no_copy");
        }
    });

    // 信息只读字段：点任意一项（或行尾复制图标）就把它的内容复制到剪贴板，方便备份 / 恢复时对照
    $box.find(".info_val, .info_copy_ico").on("click", function (e) {
        if ($(e.target).closest(".info_name_inp").length || $(this).hasClass("info_name_editing")) return false;
        e.preventDefault();
        e.stopPropagation();
        var $li = $(this).closest("li");
        var text = $.trim($li.find(".info_val").first().attr("data-raw") || "");
        if (!text) return false;
        if (!copyTextToClipboard(text)) {
            showToast("复制失败，请手动选中复制", "warn");
            return false;
        }
        // 轻量反馈：行尾复制图标短暂变成对勾
        var $ico = $li.find(".info_copy_ico");
        var prevTimer = $li.data("infoCopyTimer");
        if (prevTimer) clearTimeout(prevTimer);
        $li.addClass("info_copied");
        $ico.removeClass("fa-files-o").addClass("fa-check");
        var timer = setTimeout(function () {
            $li.removeClass("info_copied");
            $ico.removeClass("fa-check").addClass("fa-files-o");
            $li.removeData("infoCopyTimer");
        }, 1100);
        $li.data("infoCopyTimer", timer);
        return false;
    });

    // 「名称」双击重命名：字体按 PostScript 名保存；字体组直接重命名字体组
    $box.on("dblclick", ".info_name_val", function (e) {
        e.preventDefault();
        e.stopPropagation();
        var $val = $(this);
        if ($val.hasClass("info_name_editing")) return false;
        var oldText = $.trim($val.text());
        var wasEmpty = $val.hasClass("is_empty") || !oldText || oldText === "无";
        var editStart = wasEmpty ? "" : oldText;
        var maxW = 0;
        try { maxW = Math.max(90, Math.round($val.width())); } catch (eW) { maxW = 160; }
        var $inp = $('<input type="text" class="info_name_inp" />').val(editStart);
        $val.addClass("info_name_editing").removeClass("is_empty").text("").append($inp);
        function fitNameWidth() {
            var tw = (typeof ftMeasureGroupNameWidth === "function") ? ftMeasureGroupNameWidth(String($inp.val() || ""), $val[0]) : 120;
            var w = Math.max(60, Math.min(maxW, tw + 18));
            $inp.css("width", Math.round(w) + "px");
        }
        fitNameWidth();
        var editDone = false;
        function finishNameEdit(commit) {
            if (editDone) return;
            editDone = true;
            var val = $.trim($inp.val());
            $inp.remove();
            $val.removeClass("info_name_editing");
            if (!commit || !val) {
                $val.text(wasEmpty ? "无" : oldText);
                if (wasEmpty) $val.addClass("is_empty");
                return;
            }
            $val.text(val).removeClass("is_empty").attr("data-raw", val);
            if (isGroup) {
                if (val === groupName) return;
                var norm = (typeof normalizeGroupName === "function") ? normalizeGroupName(val) : val;
                if (fontages.findGroupIndex(norm) !== -1) {
                    if (typeof showToast === "function") showToast("已经有同名的字体组了", "warn");
                    $val.text(groupName).attr("data-raw", groupName);
                    return;
                }
                if (typeof renameFontGroup === "function") renameFontGroup(groupName, norm);
            } else {
                ftRenameFontDisplayName(font, val);
            }
        }
        $inp.on("input", fitNameWidth);
        $inp.on("keydown", function (ev) {
            if (isImeComposing(ev)) return;
            if (ev.which === 13) { ev.preventDefault(); finishNameEdit(true); }
            else if (ev.which === 27) { ev.preventDefault(); finishNameEdit(false); }
        });
        $inp.on("blur", function () { finishNameEdit(true); });
        $inp.on("mousedown click dblclick", function (ev) { ev.stopPropagation(); });
        try { $inp[0].focus(); $inp[0].select(); } catch (eF) { }
        return false;
    });

    // ---------- 交互控件：功能 / 字体组 下拉菜单，收藏切换 ----------
    // 下拉菜单挂在 body 上（fixed 定位）：字体行本身 overflow: hidden，菜单放信息框里会被裁掉
    function closeInfoMenus() {
        $(".ft_info_menu").remove();
        $(".fontitem .info_pick.open").removeClass("open");
    }

    function openMenu($btn, items, onPick, opts) {
        var wasOpen = $btn.hasClass("open");
        closeInfoMenus();
        if (wasOpen) return;
        $btn.addClass("open");
        var $menu = $('<div class="info_menu ft_info_menu" role="menu"></div>');
        for (var mi = 0; mi < items.length; mi++) {
            var it = items[mi] || {};
            if (it.empty) {
                $menu.append('<div class="info_menu_empty">' + escapeHtml(it.empty) + '</div>');
                continue;
            }
            if (it.header) {
                $menu.append('<div class="info_menu_head">' + escapeHtml(it.header) + '</div>');
                continue;
            }
            $menu.append(
                '<button type="button" class="info_menu_item' + (it.on ? " on" : "") + (it.cls ? (" " + it.cls) : "") + '" role="menuitem" data-val="' +
                escapeHtml(it.value === undefined || it.value === null ? "" : String(it.value)) + '">' +
                '<span class="info_menu_txt">' + escapeHtml(it.label || "") + '</span>' +
                '<i class="fa fa-check" aria-hidden="true"' + (it.on ? "" : ' style="display:none"') + '></i>' +
                '</button>'
            );
        }
        if (opts && opts.addInput) {
            $menu.append(
                '<div class="info_menu_add">' +
                '<input type="text" class="cook_inp info_menu_add_inp" placeholder="' + escapeHtml(opts.placeholder || "输入新标签") + '" />' +
                '<button type="button" class="info_menu_add_btn">添加</button>' +
                '</div>'
            );
        }
        // 先隐藏并移出可视区域，量完尺寸定位后再显示，避免快速切换下拉时在左上角闪一下
        $menu.css({ visibility: "hidden", left: "-9999px", top: "-9999px" });
        if (opts && opts.menuClass) $menu.addClass(opts.menuClass);
        $("body").append($menu);
        var r = $btn[0].getBoundingClientRect();
        if (opts && opts.menuWidth === "match") {
            var mw0 = Math.max(108, Math.round(r.width));
            $menu.css({ width: mw0, minWidth: mw0, maxWidth: mw0 });
        } else if (opts && opts.menuWidth) {
            $menu.css({ width: Math.round(opts.menuWidth), minWidth: Math.round(opts.menuWidth) });
        } else {
            $menu.css({ minWidth: Math.max(108, Math.round(r.width)) });
        }
        var mw = $menu.outerWidth();
        var mh = $menu.outerHeight();
        var left = Math.round(r.left);
        if (left + mw > window.innerWidth - 6) left = Math.max(6, window.innerWidth - 6 - mw);
        var top = Math.round(r.bottom + 4);
        if (top + mh > window.innerHeight - 6) {
            var up = Math.round(r.top - mh - 4);
            if (up >= 4) top = up;
        }
        $menu.css({ left: left, top: top, visibility: "visible" });
        $menu.on("click", ".info_menu_item", function (e) {
            e.preventDefault();
            e.stopPropagation();
            var $item = $(this);
            var val = String($item.attr("data-val") || "");
            closeInfoMenus();
            if (val === "__clear__") onPick("", false, true);
            else onPick(val, true, false);
            return false;
        });
        if (opts && typeof opts.onAdd === "function") {
            function submitAdd() {
                var $inp = $menu.find(".info_menu_add_inp");
                var v = $.trim($inp.val() || "");
                if (!v) { try { $inp[0].focus(); } catch (eF) { } return; }
                var ok = opts.onAdd(v);
                if (ok !== false) $inp.val("");
            }
            $menu.on("click", ".info_menu_add_btn", function (e) {
                e.preventDefault();
                e.stopPropagation();
                submitAdd();
                return false;
            });
            $menu.on("keydown", ".info_menu_add_inp", function (e) {
                if (isImeComposing(e)) return;
                if (e.which === 13) { e.preventDefault(); submitAdd(); }
            });
        }
        $menu.on("click", function (e) {
            e.stopPropagation();
            return false;
        });
    }

    // 标签大类下拉：每个大类只能有一个标签，选中后自动收起；可直接输入新标签
    $box.on("click", ".info_tag_pick", function () {
        var $btn = $(this);
        var gid = String($btn.attr("data-group") || "");
        var g = tagGroupById(gid);
        if (!g) return false;
        var vals = tagValsFor(g);
        var items = [];
        if (vals.length) {
            items.push({ label: "无", value: "__clear__", cls: "danger" });
        }
        var tags = (typeof ftTagsOrderedForGroup === "function") ? ftTagsOrderedForGroup(g) : [];
        for (var ti = 0; ti < tags.length; ti++) {
            items.push({ label: tags[ti], value: tags[ti], on: vals.indexOf(tags[ti]) !== -1 });
        }
        if (!tags.length) items.push({ empty: "还没有标签，在下方输入添加" });
        function applyValue(val, on, clear) {
            var targets = isGroup ? (groupFonts || []) : [font];
            var field = g.field;
            for (var k = 0; k < targets.length; k++) {
                var f = targets[k];
                if (!f) continue;
                if (!$.isArray(f[field])) f[field] = [];
                if (clear || !val || !on) {
                    // 清空 / 取消勾选当前标签 = 该大类为「无」
                    f[field] = [];
                    continue;
                }
                // 每个大类只能有一个标签：选新标签直接替换原有标签
                f[field] = [val];
            }
            // 新标签写入大类标签白名单并持久化到设置，筛选栏设置页同步显示；顺序固定排在最后
            var addedTag = false;
            if (val && g.tags.indexOf(val) === -1) {
                g.tags.push(val);
                if (typeof ftOrderTagLast === "function") ftOrderTagLast(g, val);
                addedTag = true;
            }
            if (addedTag && typeof saveSettings === "function") saveSettings();
            if (typeof nowSave === "function") nowSave();
            if (typeof tagFliter_barRefur === "function") tagFliter_barRefur();
            if (typeof reloadChooserBar === "function") reloadChooserBar(true);
            if (typeof getbooList === "function") getbooList();
            if (typeof renderTagManage === "function") renderTagManage();
            updateTagPickBtn($btn, g);
        }
        openMenu($btn, items, function (val, on, clear) {
            applyValue(val, on, clear);
        }, {
            addInput: true,
            placeholder: "输入新标签",
            menuClass: "ft_tag_menu",
            menuWidth: "match",
            onAdd: function (val) {
                if (val === "无") { showToast("「无」是保留名称，不能用作标签", "warn"); return false; }
                applyValue(val, true, false);
                closeInfoMenus();
                return true;
            }
        });
        return false;
    });

    // 「字体组」下拉（列出全部字体组）
    $box.on("click", ".info_group_pick", function () {
        var funcNow = "";
        var names = ftEligibleGroupNames(funcNow, funcField);
        var list = names.slice(0);
        if (curGroup && list.indexOf(curGroup) === -1) list.unshift(curGroup);
        var items = [];
        if (curGroup) items.push({ label: "移出字体组", value: "", cls: "danger" });
        for (var ni = 0; ni < list.length; ni++) {
            items.push({ label: list[ni], value: list[ni], on: list[ni] === curGroup });
        }
        if (!list.length) items.push({ empty: "还没有字体组" });
        openMenu($(this), items, function (val) {
            if (val === curGroup) return;
            var emptied = val ? ftMoveFontIntoGroup(font._id, val) : ftMoveFontOutOfGroup(font._id);
            if (emptied === null) return;
            ftAfterGroupChange(emptied);
            // 移入字体组后：按组内已有标签处理冲突（不同则询问是否同步为组标签）
            if (val && typeof ftHandleGroupTagConflicts === "function") ftHandleGroupTagConflicts([font]);
        });
        return false;
    });

    // 「删除」：点两次确认后删除字体（字体组头 = 删除整组字体）
    var infoDelTimer = 0;
    function resetInfoDel() {
        if (infoDelTimer) { clearTimeout(infoDelTimer); infoDelTimer = 0; }
        $box.find(".info_del_btn").removeClass("confirm").find(".info_del_txt").text(isGroup ? "删除字体组" : "删除字体");
    }
    $box.on("click", ".info_del_btn", function () {
        closeInfoMenus();
        var $btn = $(this);
        if (!$btn.hasClass("confirm")) {
            $btn.addClass("confirm").find(".info_del_txt").text("确认删除");
            if (infoDelTimer) clearTimeout(infoDelTimer);
            infoDelTimer = setTimeout(function () { infoDelTimer = 0; resetInfoDel(); }, 3000);
            return false;
        }
        resetInfoDel();
        if (isGroup) {
            if (typeof removeFontGroupFromLibrary === "function") removeFontGroupFromLibrary(groupName);
            return false;
        }
        var ids = [];
        if (isGroup) {
            var gf = groupFonts || [];
            for (var gi = 0; gi < gf.length; gi++) {
                if (gf[gi] && gf[gi]._id !== undefined) ids.push(String(gf[gi]._id));
            }
        } else if (font && font._id !== undefined) {
            ids.push(String(font._id));
        }
        if (ids.length && typeof removePickedFontsFromLibrary === "function") {
            removePickedFontsFromLibrary(ids);
        }
        return false;
    });

    $box.on("click", function () {
        closeInfoMenus();
        return false;
    });
    return false;
}

