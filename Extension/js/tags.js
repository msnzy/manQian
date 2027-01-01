/* ============================================================================
 * 漫嵌：标签体系（tags）
 *
 * 标签大类（语言 / 自定义 / 用户新建）与分类栏、标签筛选栏渲染、
 * 设置页标签管理（增删 / 改名 / 排序）与相关事件绑定。
 * 由 js/main.js 按功能拆分而来；脚本按顺序加载于 main.js 之前，仍共享全局函数/变量，
 * 保留原函数名与事件委托，兼容 CEP 11（仅 ES5 语法）。
 * ========================================================================== */

// ========== 标签大类（语言 / 自定义 / 用户新建） ==========
// 每个大类对应字体上的一个字段（tags_lang / tags_user / tags_c1 …），
// 保存到 settings.json 的 tagGroups 里，右键可重命名 / 隐藏 / 删除（语言大类锁定）。
var g_tagGroupsInitialized = false;

// 不再自动生成语言 / 漫画等标签；「功能」栏的标签全部由用户右键手动添加 / 删除
var BUILTIN_LANG_TAGS = [];

function isBuiltinLangTag(name) {
    return BUILTIN_LANG_TAGS.indexOf(name) !== -1;
}

// 默认标签大类：语言 / 厂商 / 自定义（每个大类都可以显示或隐藏，也可以改名/删除/新建）
function defaultTagGroups() {
    return [
        {
            id: "la", name: "语言", field: "tags_lang", locked: true, visible: true,
            tags: [], order: [], hidden: [], hiddenBar: false
        },
        {
            id: "vendor", name: "厂商", field: "tags_vendor", locked: true, visible: true,
            tags: [], order: [], hidden: [], hiddenBar: false
        },
        {
            id: "us", name: "自定义", field: "tags_user", locked: false, visible: true,
            tags: [], order: [], hidden: [], hiddenBar: false
        }
    ];
}

function cleanTagArray(arr) {
    var out = [];
    if (!$.isArray(arr)) return out;
    for (var i = 0; i < arr.length; i++) {
        if (typeof arr[i] === "string" && arr[i] && out.indexOf(arr[i]) === -1) out.push(arr[i]);
    }
    return out;
}

// 读取标签大类配置：新格式保留用户新建/删除/显示隐藏状态；旧格式把「功能」标签迁移到「自定义」
function readTagGroupsFromSettings(s) {
    function cleanArr(v) { return $.isArray(v) ? cleanTagArray(v) : []; }
    function normGroup(src) {
        if (!src || typeof src !== "object") return null;
        var id = String(src.id || "");
        if (!id) return null;
        var name = $.trim(String(src.name || "")) || id;
        var field = String(src.field || ("tags_" + id));
        var locked = (field === "tags_lang" || field === "tags_vendor");
        var visible = (src.visible !== undefined) ? !!src.visible : !src.hiddenBar;
        return {
            id: id,
            name: name,
            field: field,
            locked: locked,
            visible: visible,
            tags: cleanArr(src.tags),
            order: cleanArr(src.order),
            hidden: cleanArr(src.hidden),
            hiddenBar: !visible
        };
    }

        if (s && Number(s.tagSchemaVersion) >= 2 && $.isArray(s.tagGroups)) {
        var out = [];
        for (var i = 0; i < s.tagGroups.length; i++) {
            var ng = normGroup(s.tagGroups[i]);
            if (ng) out.push(ng);
        }
        // 新版本允许用户把大类全部删完，保留空数组，不再自动补回默认分类
        return out;
    }

    // 旧版（v1）：只有「功能」大类（id=la, tags_lang）+ 可能残留的「自定义」
    var groups = defaultTagGroups();
    var us = groups[2];
    function mergeToUs(arr, orderArr) {
        arr = cleanTagArray(arr);
        for (var a = 0; a < arr.length; a++) {
            if (arr[a] === "已收藏" || arr[a] === "未收藏") continue;
            if (us.tags.indexOf(arr[a]) === -1) us.tags.push(arr[a]);
        }
        orderArr = cleanTagArray(orderArr);
        for (var o = 0; o < orderArr.length; o++) {
            if (us.order.indexOf(orderArr[o]) === -1) us.order.push(orderArr[o]);
        }
    }
    if (s && $.isArray(s.tagGroups)) {
        var oldLa = findTagGroupIn(s.tagGroups, "la");
        var oldUs = findTagGroupIn(s.tagGroups, "us");
        if (oldLa) mergeToUs(oldLa.tags, oldLa.order);
        if (oldUs) mergeToUs(oldUs.tags, oldUs.order);
        // 旧版用户自建大类（如果存在）也保留
        for (var g = 0; g < s.tagGroups.length; g++) {
            var raw = s.tagGroups[g];
            if (!raw || raw.id === "la" || raw.id === "us" || raw.id === "vendor") continue;
            var extra = normGroup(raw);
            if (extra) groups.push(extra);
        }
    }
    if (s) {
        mergeToUs(s.langTags, s.langOrder);
        mergeToUs(s.customTags, s.userOrder);
    }
    return groups;
}

function findTagGroupIn(groups, id) {
    for (var i = 0; i < groups.length; i++) {
        if (groups[i].id === id) return groups[i];
    }
    return null;
}

function ensureTagGroups() {
    // 首次启动初始化默认大类；用户把大类全部删光后保持空数组，不再补回默认分类
    if (!$.isArray(g_settings.tagGroups) || (!g_settings.tagGroups.length && !g_tagGroupsInitialized)) {
        g_settings.tagGroups = defaultTagGroups();
        g_tagGroupsInitialized = true;
    }
    var groups = g_settings.tagGroups;
    for (var i = 0; i < groups.length; i++) {
        var g = groups[i];
        if (!g) continue;
        if (!g.id) g.id = "c" + (i + 1);
        if (!g.name) g.name = g.id;
        if (!g.field) g.field = "tags_" + g.id;
        g.locked = (g.field === "tags_lang" || g.field === "tags_vendor");
        if (typeof g.visible !== "boolean") g.visible = !g.hiddenBar;
        if (!$.isArray(g.tags)) g.tags = [];
        if (!$.isArray(g.order)) g.order = [];
        if (!$.isArray(g.hidden)) g.hidden = [];
        g.hidden = [];
        g.hiddenBar = !g.visible;
    }
    return g_settings.tagGroups;
}

// 老版本默认会建一个空的「自定义」大类（没有任何标签）。
// 只要它从没被用过（自己没标签、字体上也没有 tags_user 的值），就把它去掉；
// 一旦里面真的有标签就保留，避免把用户的标签藏起来。
var g_dropEmptyUserGroupDone = false;
var g_fontsLoadedOnce = false;      // 字体列表是否已经读过一遍（读过才能判断标签有没有被用过）

function dropEmptyLegacyUserGroup() {
    // 新版默认保留「自定义」大类（即使暂时为空，也可以显示 / 隐藏）
    g_dropEmptyUserGroupDone = true;
}

function tagGroupById(id) {
    ensureTagGroups();
    return findTagGroupIn(g_settings.tagGroups, String(id || ""));
}

function tagGroupOfField(field) {
    ensureTagGroups();
    for (var i = 0; i < g_settings.tagGroups.length; i++) {
        if (g_settings.tagGroups[i].field === field) return g_settings.tagGroups[i];
    }
    return null;
}

// 大类的 id → 主界面标签栏的元素 id（语言 / 自定义沿用老的 bar_lang / bar_user）
function categoryBarId(id) {
    if (id === "la") return "bar_lang";
    if (id === "us") return "bar_user";
    return "bar_" + id;
}

function categoryKindOfBarId(barId) {
    if (barId === "bar_lang") return "la";
    if (barId === "bar_user") return "us";
    if (!barId || barId.indexOf("bar_") !== 0) return "";
    return barId.slice(4);
}

// 标签栏标题：名字长时按文字实际宽度让出空间，让小标签永远不会贴到标题上
var g_barTitleMinW = 28;    // 标题最小占宽
var g_barTitleMaxW = 104;   // 标题最大占宽（超出用省略号）
var g_barTitleGap = 8;      // 标题与小标签之间的最小间距
var g_barChipsMinLeft = 68; // 标签区默认左边距（与 12px 标题起点 + 66px 对齐）
var g_barTitleProbe = null; // 测量文字宽度用的隐藏节点（不依赖标签栏当前是否可见）

// 用离屏节点量文字宽度：即使标签栏被隐藏 / 还没排版，也能量准
function measureBarTitleText(text, $sp) {
    if (!g_barTitleProbe) {
        g_barTitleProbe = document.createElement("span");
        g_barTitleProbe.style.cssText =
            "position:absolute;left:-9999px;top:-9999px;visibility:hidden;white-space:nowrap;" +
            "padding:0;margin:0;border:0;line-height:normal;";
        document.body.appendChild(g_barTitleProbe);
    }
    if ($sp && $sp.length) {
        var cs = window.getComputedStyle($sp[0]);
        g_barTitleProbe.style.fontFamily = cs.fontFamily;
        g_barTitleProbe.style.fontSize = cs.fontSize;
        g_barTitleProbe.style.fontWeight = cs.fontWeight;
        g_barTitleProbe.style.letterSpacing = cs.letterSpacing;
    }
    g_barTitleProbe.textContent = text;
    return Math.round(g_barTitleProbe.offsetWidth || 0) + 2;
}

function setBarTitle(barSel, name) {
    var $bar = $(barSel);
    if (!$bar.length) return;
    var $title = $bar.children(".title");
    var $sp = $title.children("span");
    var $bottom = $bar.children(".bottom_bar");
    if (!$title.length || !$sp.length) return;

    $sp.text(name);
    var natural = measureBarTitleText(name, $sp);
    var w = Math.max(g_barTitleMinW, Math.min(natural, g_barTitleMaxW));
    $title.css("width", w + "px");

    if ($bottom.length) {
        $bottom.css("margin-left", Math.max(g_barChipsMinLeft, 12 + w + g_barTitleGap) + "px");
    }
}

// 新建大类：找一个没被占用的 id
function nextCategoryId() {
    ensureTagGroups();
    var n = 1;
    while (findTagGroupIn(g_settings.tagGroups, "c" + n)) n++;
    return "c" + n;
}

function nextCategoryName() {
    ensureTagGroups();
    var base = "新大类";
    var used = {};
    for (var i = 0; i < g_settings.tagGroups.length; i++) used[$.trim(g_settings.tagGroups[i].name).toLowerCase()] = true;
    if (!used[base.toLowerCase()]) return base;
    var n = 2;
    while (used[(base + " " + n).toLowerCase()]) n++;
    return base + " " + n;
}

// 主界面是否要显示这一栏：由大类自己的「显示」开关决定（默认显示，即使暂时没有标签）
function categoryShowsOnBar(id) {
    var g = tagGroupById(id);
    if (!g) return false;
    return g.visible !== false && !g.hiddenBar;
}

// 主界面直接显示几个标签大类（这个数量不含「收藏」栏），超过就收进「更多」
var g_barMoreDefaultLimit = 3;

// 当前应该显示哪些大类、最多显示几个、多出几个（供显隐与折叠动效共用）
function categoryBarPlan() {
    ensureTagGroups();
    var groups = g_settings.tagGroups;
    var visible = [];

    for (var i = 0; i < groups.length; i++) {
        var g = groups[i];
        if (!$("#" + categoryBarId(g.id)).length) continue;
        if (!categoryShowsOnBar(g.id)) continue;   // 没有标签的大类不占位置（内置大类除外）
        if (g.hiddenBar) continue;              // 用户隐藏的整栏收起
        visible.push(g);
    }

    var limit = Math.round(g_settings.tagMoreLimit);
    if (!(limit > 0)) limit = g_barMoreDefaultLimit;

    // 关掉「更多」按钮时不做任何折叠，所有大类都直接显示
    var over = g_settings.tagMoreEnabled ? Math.max(0, visible.length - limit) : 0;

    return { visible: visible, limit: limit, over: over };
}

// 顶部「更多」图标按钮：只在「开启」且确实有多余大类时出现
function updateBarMoreButton(over, expanded) {
    var $btn = $("#barmore_buttom");
    if (!$btn.length) return;

    var show = !!g_settings.tagMoreEnabled && over > 0;
    $btn.toggleClass("hide", !show);
    $("body").toggleClass("has-barmore", show);

    if (!show) {
        $btn.removeClass("on");
        $btn.find(".bm_num").text("0");
        $btn.attr("title", "展开更多标签");
        return;
    }

    if (expanded) {
        $btn.addClass("on");
        $btn.attr("title", "收起更多标签");
    } else {
        $btn.removeClass("on");
        $btn.find(".bm_num").text(String(over));
        $btn.attr("title", "展开更多标签");
    }
}

// 主界面标签栏的最终显隐：没标签的不显示、用户隐藏的不显示、超出设定数量的折叠
function applyCategoryBarLimit() {
    ensureTagGroups();
    var plan = categoryBarPlan();
    var expanded = !!g_settings.tagBarsExpanded;

    // 先把每一栏的「空 / 隐藏」状态摆正
    for (var i = 0; i < g_settings.tagGroups.length; i++) {
        var g = g_settings.tagGroups[i];
        var $bar = $("#" + categoryBarId(g.id));
        if (!$bar.length) continue;

        if (!categoryShowsOnBar(g.id)) {
            $bar.removeClass("bar-empty bar-collapsed").addClass("hide");
            continue;
        }
        $bar.removeClass("bar-empty");
        if (g.hiddenBar) {
            $bar.removeClass("bar-collapsed").addClass("hide");
            continue;
        }
        $bar.removeClass("hide");
    }

    var over = plan.over;
    for (var v = 0; v < plan.visible.length; v++) {
        var $b = $("#" + categoryBarId(plan.visible[v].id));
        var collapse = (over > 0 && !expanded && v >= plan.limit);
        $b.toggleClass("bar-collapsed", collapse);
        // 折叠状态下量不到尺寸，只在展开时重算标题占宽
        if (!collapse) setBarTitle($b, plan.visible[v].name);
    }

    updateBarMoreButton(over, expanded);
}

// 标签栏展开 / 收起动画的取消令牌与定时器：快速连点时旧动画的定时器全部作废
var g_barAnimToken = 0;
var g_barAnimTimers = [];

function clearBarAnimTimers() {
    for (var i = 0; i < g_barAnimTimers.length; i++) clearTimeout(g_barAnimTimers[i]);
    g_barAnimTimers.length = 0;
}

// 标签栏展开 / 收起后的高度检查合并到下一帧（连点「更多」时只量一次）
var g_overHeightCheckPending = false;
function scheduleOverHeightCheck() {
    if (g_overHeightCheckPending) return;
    g_overHeightCheckPending = true;
    requestAnimationFrame(function () {
        g_overHeightCheckPending = false;
        if (typeof showOverHeightBut === "function") showOverHeightBut();
    });
}

// 展开时让新出现的标签栏逐行淡入，避免内容突然跳出来
function animateCategoryBarsIn($bars) {
    if (!$bars || !$bars.length) return;
    var token = g_barAnimToken;
    var els = $bars.get();
    // 先统一去掉旧动画，只触发一次重排（原来每个栏都读一次 offsetWidth，栏多时会卡）
    for (var i = 0; i < els.length; i++) els[i].classList.remove("bar-enter");
    if (els.length) void els[0].offsetWidth;
    for (var j = 0; j < els.length; j++) {
        (function (el, idx) {
            el.style.webkitAnimationDelay = (idx * 40) + "ms";
            el.style.animationDelay = (idx * 40) + "ms";
            el.classList.add("bar-enter");
            var t = setTimeout(function () {
                if (token !== g_barAnimToken) return;
                el.classList.remove("bar-enter");
                el.style.webkitAnimationDelay = "";
                el.style.animationDelay = "";
            }, 380 + idx * 40);
            g_barAnimTimers.push(t);
        })(els[j], j);
    }
}

// 收起时让整行高度平滑卷起 + 淡出，卷完再真正折叠（避免「啪」地消失）
function collapseBarsSmoothly($rows, done) {
    if (!$rows || !$rows.length) { if (done) done(); return; }
    var token = g_barAnimToken;

    var rows = [];
    $rows.each(function (idx) {
        var el = this;
        var cs = window.getComputedStyle(el);
        // 内联 height 是内容高度（.chosebar 为 content-box），要扣掉上下边框才不会差 2px
        var bt = parseFloat(cs.borderTopWidth) || 0;
        var bb = parseFloat(cs.borderBottomWidth) || 0;
        var h = Math.max(0, Math.round(el.getBoundingClientRect().height - bt - bb));
        el.classList.remove("bar-enter");
        rows.push(el);
        el.style.overflow = "hidden";
        el.style.height = h + "px";
        el.style.webkitTransitionDelay = (idx * 16) + "ms";
        el.style.transitionDelay = (idx * 16) + "ms";
        el.classList.add("bar-leaving");
    });

    // 先让浏览器接受起始高度，再改成 0，否则没有过渡
    if (rows.length) void rows[0].offsetWidth;

    for (var i = 0; i < rows.length; i++) {
        rows[i].style.height = "0px";
        rows[i].style.opacity = "0";
        rows[i].style.webkitTransform = "translateY(-3px)";
        rows[i].style.transform = "translateY(-3px)";
    }

    var wait = 270 + (rows.length - 1) * 16;
    var t = setTimeout(function () {
        if (token !== g_barAnimToken) return;   // 已被新的点击打断，不再回写旧动画样式
        for (var j = 0; j < rows.length; j++) {
            var el = rows[j];
            el.classList.remove("bar-leaving");
            el.style.overflow = "";
            el.style.height = "";
            el.style.opacity = "";
            el.style.webkitTransform = "";
            el.style.transform = "";
            el.style.webkitTransitionDelay = "";
            el.style.transitionDelay = "";
        }
        if (done) done();
    }, wait);
    g_barAnimTimers.push(t);
}

// 打断上一次未完成的展开 / 收起动画：清掉定时器与内联样式，避免高度残留或旧动画回写
function resetCollapsingBars() {
    g_barAnimToken++;
    clearBarAnimTimers();
    $(".chosebar.bar-leaving, .chosebar.bar-enter").each(function () {
        this.classList.remove("bar-leaving");
        this.classList.remove("bar-enter");
        this.style.overflow = "";
        this.style.height = "";
        this.style.opacity = "";
        this.style.webkitTransform = "";
        this.style.transform = "";
        this.style.webkitTransitionDelay = "";
        this.style.transitionDelay = "";
        this.style.webkitAnimationDelay = "";
        this.style.animationDelay = "";
    });
}


// ========== 标签管理（设置页）：添加 / 删除 语言 与 自定义 标签 ==========

function tagFieldOfBar(bar) {
    var g = tagGroupById(bar);
    return g ? g.field : "";
}

function tagPoolOfBar(bar) {
    return poolOfGroup(bar);
}

// 手动添加的标签白名单（大类自己的 tags 数组）
function extraTagsOfBar(bar) {
    var g = tagGroupById(bar);
    if (!g) return [];
    if (!$.isArray(g.tags)) g.tags = [];
    return g.tags;
}

// 标签栏的顺序表（左右拖动调整后保存）；收藏栏固定两项，不参与排序
function tagOrderOfBar(bar) {
    var g = tagGroupById(bar);
    if (!g) return null;
    if (!$.isArray(g.order)) g.order = [];
    return g.order;
}

// 按保存的顺序排列标签：已记录顺序的在前，新出现的标签保持原顺序排在后面
function sortTagsByOrder(bar, list) {
    var order = tagOrderOfBar(bar);
    if (!order || !order.length || !list || list.length < 2) return list;

    var rank = {};
    for (var i = 0; i < order.length; i++) rank[order[i]] = i;

    var known = [];
    var unknown = [];
    for (var j = 0; j < list.length; j++) {
        if (rank[list[j]] !== undefined) known.push(list[j]);
        else unknown.push(list[j]);
    }
    if (!known.length) return list;
    known.sort(function (a, b) { return rank[a] - rank[b]; });
    return known.concat(unknown);
}

// 把已保存的顺序直接套用到现成的标签栏上（不重绘，避免丢失当前勾选状态）
function applyOrderToBar(barName) {
    if (barName === "fv") return;
    var barId = categoryBarId(barName);

    var bottom = document.querySelector("#" + barId + " .bottom_bar");
    if (!bottom) return;
    var order = tagOrderOfBar(barName);
    if (!order || !order.length) return;

    // 「全部」永远排第一，从它后面开始排
    var allInput = bottom.querySelector("input.input_all");
    var anchor = allInput ? allInput.nextElementSibling : null;
    if (!anchor || anchor.tagName !== "LABEL") return;

    var cursor = anchor;
    for (var i = 0; i < order.length; i++) {
        var input = document.getElementById("ctag_" + barName + "_" + order[i]);
        if (!input || input.parentNode !== bottom) continue;
        var label = input.nextElementSibling;
        if (!label || label.tagName !== "LABEL") continue;

        // 先把 input 挪到游标后面，再把 label 挪到 input 后面，
        // 保证「input 紧跟 label」的相邻关系，否则 :checked+label 配色会失效
        bottom.insertBefore(input, cursor.nextSibling);
        bottom.insertBefore(label, input.nextSibling);
        cursor = label;
    }
}

function addTagToBar(bar, name) {
    name = $.trim(name || "");
    if (!name) return;
    if (name === "无") {
        showToast("「无」是保留名称，不能用作标签", "warn");
        return;
    }
    if (!tagFieldOfBar(bar)) return;   // 大类不存在（例如刚被删除）
    if (!ensureTagCategoryOperable(bar)) return;

    var pool = tagPoolOfBar(bar);
    var extra = extraTagsOfBar(bar);

    if (pool.indexOf(name) !== -1 || extra.indexOf(name) !== -1) {
        // 同一个大类里的标签不能重名（不同大类之间可以重名）
        showToast("这个大类里已经有标签「" + name + "」了，同一大类内不能重名", "warn");
        return;
    }

    extra.push(name);
    ftOrderTagLast(tagGroupById(bar), name);
    saveSettings();
    tagFliter_barRefur();
    reloadChooserBar(true);
    renderTagManage();
}

function removeTagEverywhere(bar, name) {
    var field = tagFieldOfBar(bar);
    if (!field) return 0;
    if (!ensureTagCategoryOperable(bar)) return 0;
    var count = 0;

    (function walk(list) {
        for (var i = 0; i < list.length; i++) {
            if (list[i]._type === "font") {
                var arr = list[i][field];
                if (arr && arr.length) {
                    var idx = arr.indexOf(name);
                    if (idx !== -1) {
                        arr.splice(idx, 1);
                        count++;
                    }
                }
            }
            else if (list[i]._type === "group") {
                walk(list[i].fonts);
            }
        }
    })(fontages.list);

    var extra = extraTagsOfBar(bar);
    var ei = extra.indexOf(name);
    if (ei !== -1) extra.splice(ei, 1);

    // 大类自己的标签 / 顺序表里也删掉
    var g = tagGroupById(bar);
    if (g) {
        var ti = (g.tags || []).indexOf(name);
        if (ti !== -1) g.tags.splice(ti, 1);
        var oi = (g.order || []).indexOf(name);
        if (oi !== -1) g.order.splice(oi, 1);
    }

    saveSettings();
    nowSave();
    tagFliter_barRefur();
    reloadChooserBar(true);
    renderTagManage();
    return count;
}

var g_lastTagManageSig = "";

function renderTagManage() {
    ensureTagGroups();
    var $wrap = $(".tagmanage");
    if (!$wrap.length) return;
    // 只有当前处于设置页 / 筛选栏设置页时才真正渲染；其它页面直接跳过（进入对应页面时会再次调用）
    if (typeof currentAppPage === "function") {
        var curPage = currentAppPage();
        if (curPage !== "settings" && curPage !== "filtersettings") return;
    }

    var groups = g_settings.tagGroups;

    // 先算一遍每个大类的标签池与整体签名：内容没变就直接跳过 DOM 重建，
    // 这样反复点「设置 / 返回」不会每次都把所有标签胶囊重新建一遍
    var pools = {};
    var sigParts = [];
    for (var sb = 0; sb < groups.length; sb++) {
        var sg = groups[sb];
        var spool = tagPoolOfBar(sg.id).slice();
        var sextra = extraTagsOfBar(sg.id);
        for (var se = 0; se < sextra.length; se++) {
            if (spool.indexOf(sextra[se]) === -1) spool.push(sextra[se]);
        }
        spool = sortTagsByOrder(sg.id, spool);
        pools[sg.id] = spool;
        sigParts.push(sg.id + "\u0001" + sg.name + "\u0001" + (sg.visible !== false ? "1" : "0") +
            "\u0001" + spool.join("\u0002"));
    }
    var sig = sigParts.join("\u0003");
    if (sig === g_lastTagManageSig && $wrap.children(".tm_group").length === groups.length) return;
    g_lastTagManageSig = sig;

    // 结构：每个大类一块；块内「标题 + 添加输入 + 标签胶囊」
    for (var b = 0; b < groups.length; b++) {
        var g = groups[b];
        var $group = $wrap.children('.tm_group[data-bar="' + g.id + '"]');
        if (!$group.length) {
            $group = $('<div class="tm_group"></div>').attr("data-bar", g.id);
            $group.append(
                '<div class="tm_head_row">' +
                '<span class="tm_gname"></span>' +
                '<span class="tm_head_acts">' +
                '<button type="button" class="tm_vis" title="在主界面显示 / 隐藏该大类"><i class="fa fa-toggle-on"></i></button>' +
                '<button type="button" class="tm_scan" title="将该大类的所有字体标签置为「无」（点两次确认）"><i class="fa fa-refresh"></i></button>' +
                '<button type="button" class="tm_delcat" title="删除这个大类（点两次确认）"><i class="fa fa-trash-o"></i></button>' +
                '</span>' +
                '</div>' +
                '<div class="tm_row">' +
                '<input type="text" class="cook_inp tm_inp" placeholder="输入标签名称，回车添加" />' +
                '<button class="rito-button tm_add" title="添加标签"><i class="fa fa-plus"></i> 添加</button>' +
                '</div>' +
                '<div class="tm_list"></div>'
            );
            $group.find(".tm_inp").attr("data-bar", g.id);
            $group.find(".tm_add").attr("data-bar", g.id);
            $group.find(".tm_vis,.tm_scan,.tm_delcat").attr("data-bar", g.id);
            // 插在提示文字之前，保持「先有的大类在前」
            var $anchor = $wrap.children(".tm_hint");
            if ($anchor.length) $group.insertBefore($anchor);
            else $wrap.append($group);
        }
        var isHidden = g.visible === false || g.hiddenBar;
        $group.toggleClass("cat-hidden", isHidden);
        $group.find(".tm_gname").text(g.name + ":");
        $group.find(".tm_gname").attr("title", g.locked ? "固定名称，不能修改" : "双击改名，右键可「重命名 / 删除」");
        var $delcat = $group.find(".tm_delcat");
        $delcat.attr("data-bar", g.id)
            .attr("title", "删除这个大类（点两次确认）")
            .removeClass("confirm");
        // 每个大类标题右侧（眼睛右边）都有重置按钮：点击两次确认后把该大类在所有字体上的标签置为「无」
        $group.find(".tm_scan").removeClass("hide confirm")
            .attr("data-bar", g.id)
            .attr("title", "将「" + g.name + "」的所有字体标签置为「无」（点两次确认）");
        var $vis = $group.find(".tm_vis");
        $vis.attr("data-bar", g.id)
            .attr("title", isHidden ? "已隐藏，点击显示" : "显示中，点击隐藏")
            .toggleClass("off", isHidden)
            .find("i").attr("class", isHidden ? "fa fa-eye-slash" : "fa fa-eye");

        var $list = $group.find(".tm_list");
        $list.empty();
        $list.attr("id", "tm_list_" + g.id);

        var pool = pools[g.id] || [];

        var shown = 0;
        for (var i = 0; i < pool.length; i++) {
            if (!pool[i] || pool[i] === "无") continue;
            var $chip = $('<span class="tm_chip"></span>')
                .attr("data-bar", g.id)
                .attr("data-tag", pool[i])
                .attr("title", "双击改名，右键可「重命名 / 删除」");
            if (g.id === "la" && isBuiltinLangTag(pool[i])) $chip.addClass("tm_builtin_lang");
            $chip.append($('<span class="tm_name"></span>').text(pool[i]));
            $list.append($chip);
            shown++;
        }
        if (!shown) $list.addClass("is-empty");
        else $list.removeClass("is-empty");
    }

    // 按设置里的大类顺序重排 DOM，确保新建语言 / 厂商置顶时立即生效
    for (var ordb = 0; ordb < groups.length; ordb++) {
        var $og = $wrap.children('.tm_group[data-bar="' + groups[ordb].id + '"]');
        if ($og.length) $wrap.append($og);
    }

    // 删掉已经没有对应大类的块
    var alive = {};
    for (var a = 0; a < groups.length; a++) alive[groups[a].id] = true;
    $wrap.children(".tm_group").each(function () {
        if (!alive[$(this).attr("data-bar")]) $(this).remove();
    });

    // 「新建标签大类」按钮已固定在区块标题右上角（和刷新 / 重置图标排在一起），
    // 这里不再动态创建，只保留 .tm_hint 作为新大类插入时的锚点。
}

// ---------- 大类操作：新建 / 重命名 / 删除 ----------

// 大类重名判断：忽略大小写与首尾空格，exceptId 用于改名时排除自己
function categoryNameTaken(name, exceptId) {
    var key = $.trim(String(name || "")).toLowerCase();
    if (!key) return null;
    ensureTagGroups();
    for (var i = 0; i < g_settings.tagGroups.length; i++) {
        var g = g_settings.tagGroups[i];
        if (exceptId && g.id === exceptId) continue;
        if ($.trim(g.name || "").toLowerCase() === key) return g;
    }
    return null;
}

function createTagCategory(name) {
    ensureTagGroups();
    name = $.trim(name || "");
    if (!name) name = nextCategoryName();

    var exist = categoryNameTaken(name, "");
    if (exist) {
        showToast("已经有大类叫「" + exist.name + "」了，大类名称不能重复", "warn");
        return null;
    }

    var id = nextCategoryId();
    var group = {
        id: id,
        name: name,
        field: "tags_" + id,
        locked: false,
        visible: true,
        tags: [],
        order: [],
        hidden: [],
        hiddenBar: false
    };
    g_settings.tagGroups.splice(g_settings.tagGroups.length, 0, group);

    // 字体上的新字段先初始化为空数组
    eachFont(function (f) {
        if (!$.isArray(f[group.field])) f[group.field] = [];
    });

    saveSettings();
    nowSave();
    tagFliter_barRefur();
    reloadChooserBar(true);
    renderTagManage();
    return group;
}

// 按类型新建大类：lang=语言、vendor=厂商（固定名称 + 支持扫描）、custom=自定义
function createTagCategoryTyped(kind) {
    ensureTagGroups();
    if (kind === "lang" || kind === "vendor") {
        var field = kind === "lang" ? "tags_lang" : "tags_vendor";
        var fixedName = kind === "lang" ? "语言" : "厂商";
        var exist = null;
        for (var i = 0; i < g_settings.tagGroups.length; i++) {
            if (g_settings.tagGroups[i].field === field) { exist = g_settings.tagGroups[i]; break; }
        }
        if (exist) {
            showToast("已经有「" + fixedName + "」分类了", "warn");
            return null;
        }
        var id = (kind === "lang") ? "la" : "vendor";
        if (findTagGroupIn(g_settings.tagGroups, id)) id = nextCategoryId();
        var group = {
            id: id,
            name: fixedName,
            field: field,
            locked: true,
            visible: true,
            tags: [],
            order: [],
            hidden: [],
            hiddenBar: false
        };
        var insertAt = 0;
        if (kind === "vendor") {
            // 厂商排在语言后面；若没有语言，则厂商排最前面
            insertAt = g_settings.tagGroups.length;
            for (var li = 0; li < g_settings.tagGroups.length; li++) {
                if (g_settings.tagGroups[li].field === "tags_lang") { insertAt = li + 1; break; }
            }
        }
        g_settings.tagGroups.splice(insertAt, 0, group);
        // 语言、厂商固定排在所有大类最前面，顺序为：语言、厂商
        (function () {
            var langG = null, vendorG = null, rest = [];
            var list = g_settings.tagGroups || [];
            for (var k = 0; k < list.length; k++) {
                if (list[k].field === "tags_lang") langG = list[k];
                else if (list[k].field === "tags_vendor") vendorG = list[k];
                else rest.push(list[k]);
            }
            g_settings.tagGroups = (langG ? [langG] : []).concat(vendorG ? [vendorG] : []).concat(rest);
        })();
        eachFont(function (f) { if (!$.isArray(f[field])) f[field] = []; });
        saveSettings();
        nowSave();
        tagFliter_barRefur();
        ensureCategoryBars();
        reloadChooserBar(true);
        renderTagManage();
        if (typeof refWindowSize === "function") refWindowSize();
        // 新建语言 / 厂商大类时立即从字体文件扫描一次标签
        try { scanCategoryTags(group.id); } catch (eScanNew) { }
        return group;
    }
    var g = createTagCategory(nextCategoryName());
    return g;
}

function renameTagCategory(id, newName) {
    var g = tagGroupById(id);
    if (!g) return false;
    if (g.locked) {
        showToast("「" + g.name + "」是固定名称，不能修改", "warn");
        return false;
    }
    newName = $.trim(newName || "");
    if (!newName || newName === g.name) return false;

    var dup = categoryNameTaken(newName, g.id);
    if (dup) {
        showToast("已经有大类叫「" + dup.name + "」了，大类名称不能重复", "warn");
        return false;
    }

    var old = g.name;
    g.name = newName;
    saveSettings();
    // 栏标题 + 设置页标题都跟着改（标题宽度重新按文字宽度计算）
    setBarTitle("#" + categoryBarId(g.id), newName);
    renderTagManage();
    if (typeof refWindowSize === "function") refWindowSize();
    return true;
}

function deleteTagCategory(id) {
    var g = tagGroupById(id);
    if (!g) return;

    var count = 0;
    eachFont(function (f) {
        var arr = f[g.field];
        if (arr && arr.length) count++;
        f[g.field] = [];
    });

    for (var i = g_settings.tagGroups.length - 1; i >= 0; i--) {
        if (g_settings.tagGroups[i] === g) g_settings.tagGroups.splice(i, 1);
    }

    syncCategoryBarHiddenSetting();
    saveSettings();
    nowSave();
    tagFliter_barRefur();
    reloadChooserBar(true);
    renderTagManage();
    if (typeof applyFilterDisplayOptions === "function") applyFilterDisplayOptions();
    if (typeof refWindowSize === "function") refWindowSize();
}

// 遍历所有字体（含组内）
function eachFont(fn) {
    (function walk(list) {
        for (var i = 0; i < list.length; i++) {
            if (!list[i]) continue;
            if (list[i]._type === "group") walk(list[i].fonts || []);
            else if (list[i]._type === "font") fn(list[i]);
        }
    })(fontages.list);
}

// 大类名称的内联改名（回车确认、Esc 取消）
function startCategoryRename(id) {
    var g = tagGroupById(id);
    if (!g) return;
    if (g.locked) {
        showToast("「" + g.name + "」是固定名称，不能修改", "warn");
        return;
    }
    if (g.visible === false || g.hiddenBar) {
        showToast("该大类已隐藏，请先显示再操作", "warn");
        return;
    }

    var $group = $('.tm_group[data-bar="' + id + '"]');
    if (!$group.length) return;
    var $name = $group.find(".tm_gname").first();
    if ($group.find(".tm_cat_rename").length) {
        $group.find(".tm_cat_rename")[0].focus();
        return;
    }

    var $inp = $('<input type="text" class="tm_cat_rename" />').val(g.name);
    // 锁定卡片当前宽高，同时让改名输入框绝对定位覆盖在标题上，不把下方内容往下挤
    var origH = $group[0].style.height || "";
    var origW = $group[0].style.width || "";
    var origBoxSizing = $group[0].style.boxSizing || "";
    var rect0 = null;
    try { rect0 = $group[0].getBoundingClientRect(); } catch (eRect0) { rect0 = null; }
    if (rect0 && rect0.height > 0) {
        $group[0].style.boxSizing = "border-box";
        $group[0].style.height = rect0.height + "px";
    }
    if (rect0 && rect0.width > 0) $group[0].style.width = rect0.width + "px";
    var nameRect = null;
    var headRow = $group.find(".tm_head_row")[0];
    var headRect = null;
    try { nameRect = $group.find(".tm_gname")[0].getBoundingClientRect(); } catch (eNR) { nameRect = null; }
    try { headRect = headRow ? headRow.getBoundingClientRect() : null; } catch (eHR) { headRect = null; }
    function restoreBox() {
        $group[0].style.height = origH;
        $group[0].style.width = origW;
        $group[0].style.boxSizing = origBoxSizing;
    }
    $name.addClass("hide");
    $inp.insertAfter($name);
    if (nameRect) {
        $inp.css({ width: Math.max(56, Math.min(190, Math.round(nameRect.width + 18))) + "px" });
    }
    if (headRect && headRect.height > 0) {
        $inp.css({ height: Math.round(headRect.height) + "px" });
    }

    var done = false;
    function finish(commit) {
        if (done) return;
        var val = $.trim($inp.val());

        if (!commit || !val || val === g.name) {
            done = true;
            $inp.remove();
            $name.removeClass("hide");
            restoreBox();
            return;
        }
        // 大类名称不能重复：留着重命名框，改好再回车
        var dup = categoryNameTaken(val, id);
        if (dup) {
            showToast("已经有大类叫「" + dup.name + "」了，换个名字", "warn");
            $inp.addClass("dup")[0].focus();
            $inp[0].select();
            return;
        }

        done = true;
        $inp.remove();
        $name.removeClass("hide");
        restoreBox();
        renameTagCategory(id, val);
    }

    $inp.on("input", function () { $inp.removeClass("dup"); });

    $inp.on("keydown", function (e) {
        if (isImeComposing(e)) return;
        if (e.which === 13) { e.preventDefault(); finish(true); }
        else if (e.which === 27) { e.preventDefault(); finish(false); }
    });
    $inp.on("blur", function () { finish(true); });
    $inp.on("mousedown", function (e) { e.stopPropagation(); });

    $inp[0].focus();
    $inp[0].select();
}

// 找到设置页里某个标签的 chip
function tagChipOf(bar, tag) {
    return $("#tm_list_" + bar + " .tm_chip").filter(function () {
        return $(this).attr("data-tag") === tag;
    }).first();
}

// 右键菜单：重命名 / 删除
function openTagMenu(x, y, bar, tag) {
    closeFontCheckMenu();
    if (!ensureTagCategoryOperable(bar)) return;

    var items = [
        { act: "RENAME", icon: "fa-pencil", text: "重命名" },
        { sep: true },
        { act: "DELETE", icon: "fa-trash-o", text: "删除" }
    ];

    var html = [];
    for (var i = 0; i < items.length; i++) {
        var it = items[i];
        if (it.sep) { html.push('<div class="fc_menu_sep"></div>'); continue; }
        html.push('<div class="fc_menu_item" data-act="' + it.act + '">' +
            '<i class="fa ' + it.icon + '"></i><span>' + escapeHtml(it.text) + "</span></div>");
    }

    var $menu = $('<div class="fc_menu tag_menu"></div>').html(html.join(""));
    $("body").append($menu);

    var w = $menu.outerWidth();
    var h = $menu.outerHeight();
    $menu.css({
        left: Math.max(2, Math.min(x, window.innerWidth - w - 4)) + "px",
        top: Math.max(2, Math.min(y, window.innerHeight - h - 4)) + "px"
    });
    $menu.data("bar", bar).data("tag", tag);
}

// 重命名：字体数据、白名单、顺序表里的旧名一起换掉
function renameTagEverywhere(bar, oldName, newName) {
    oldName = $.trim(oldName || "");
    newName = $.trim(newName || "");
    if (!oldName || !newName || oldName === newName) return 0;
    if (!ensureTagCategoryOperable(bar)) return 0;
    if (newName === "无") {
        showToast("「无」是保留名称，不能用作标签", "warn");
        return 0;
    }

    var extra = extraTagsOfBar(bar);
    var pool = tagPoolOfBar(bar);
    var field = tagFieldOfBar(bar);
    if (!field) return 0;   // 大类不存在
    if ((pool.indexOf(newName) !== -1 || extra.indexOf(newName) !== -1) && newName !== oldName) {
        showToast("这个大类里已经有标签「" + newName + "」了，同一大类内不能重名", "warn");
        return 0;
    }

    var count = 0;
    (function walk(list) {
        for (var i = 0; i < list.length; i++) {
            if (list[i]._type === "group") { walk(list[i].fonts || []); continue; }
            if (list[i]._type !== "font") continue;
            var arr = list[i][field];
            if (!arr || !arr.length) continue;
            for (var j = 0; j < arr.length; j++) {
                if (arr[j] === oldName) { arr[j] = newName; count++; }
            }
            arryUnique(arr);
        }
    })(fontages.list);

    var ei = extra.indexOf(oldName);
    if (ei !== -1) extra[ei] = newName;
    else if (extra.indexOf(newName) === -1) extra.push(newName);

    var order = tagOrderOfBar(bar);
    if (order) {
        var oi = order.indexOf(oldName);
        if (oi !== -1) order[oi] = newName;
    }

    saveSettings();
    nowSave();
    reloadChooserBar(true);
    renderTagManage();
    return count;
}

// 右键菜单里的「删除」需要点两次：第一次只把这一项变成确认态并给出提示
var g_tagMenuArmTimer = null;

function disarmTagMenu() {
    if (g_tagMenuArmTimer) {
        clearTimeout(g_tagMenuArmTimer);
        g_tagMenuArmTimer = null;
    }
    $(".fc_menu.tag_menu .fc_menu_item.confirming").each(function () {
        var $item = $(this);
        var orig = $item.attr("data-orig-text");
        if (orig) $item.find("span").text(orig);
        $item.removeClass("confirming").removeAttr("data-orig-text");
    });
}

function armTagMenuItem($menu, $item, act, tag) {
    disarmTagMenu();

    var $span = $item.find("span");
    if (!$item.attr("data-orig-text")) $item.attr("data-orig-text", $span.text());
    $item.addClass("confirming");
    $span.text(act === "CATDELETE" ? "再点一次确认删除大类" : "再点一次确认删除");

    showToast(act === "CATDELETE"
        ? ("再点一次确认删除「" + tag + "」大类")
        : ("再点一次确认删除标签「" + tag + "」"), "error");

    g_tagMenuArmTimer = setTimeout(function () {
        g_tagMenuArmTimer = null;
        disarmTagMenu();
    }, 5000);
}

// 在设置页的标签上直接改名（回车确认、Esc 取消）
function startTagRename(bar, tag) {
    if (!ensureTagCategoryOperable(bar)) return;
    var $chip = tagChipOf(bar, tag);
    if (!$chip.length) return;

    var $old = $chip.find(".tm_rename");
    if ($old.length) { $old[0].focus(); return; }

    var $name = $chip.find(".tm_name");
    var $inp = $('<input type="text" class="tm_rename" />').val(tag);
    // 锁定标签胶囊当前宽高，输入框出现 / 消失时不改变面板尺寸
    var chipEl = $chip[0];
    var origW = chipEl.style.width || "";
    var origH = chipEl.style.height || "";
    var origBS = chipEl.style.boxSizing || "";
    var rect0 = null;
    try { rect0 = chipEl.getBoundingClientRect(); } catch (eRect0) { rect0 = null; }
    if (rect0 && rect0.width > 0 && rect0.height > 0) {
        chipEl.style.boxSizing = "border-box";
        chipEl.style.width = rect0.width + "px";
        chipEl.style.height = rect0.height + "px";
    }
    function restoreChipBox() {
        chipEl.style.width = origW;
        chipEl.style.height = origH;
        chipEl.style.boxSizing = origBS;
    }
    $name.addClass("hide");
    $chip.addClass("renaming").append($inp);

    function close() {
        $inp.remove();
        $chip.removeClass("renaming");
        $name.removeClass("hide");
        restoreChipBox();
    }

    var done = false;
    function finish(commit) {
        if (done) return;
        var val = $.trim($inp.val());

        if (!commit || !val || val === tag) {
            done = true;
            close();
            return;
        }
        // 同一个大类里不能重名：留着重命名框，改好再回车
        if (val === "无") {
            showToast("「无」是保留名称，不能用作标签", "warn");
            $inp.addClass("dup")[0].focus();
            $inp[0].select();
            return;
        }
        var pool = tagPoolOfBar(bar);
        var extra = extraTagsOfBar(bar);
        if (pool.indexOf(val) !== -1 || extra.indexOf(val) !== -1) {
            showToast("这个大类里已经有标签「" + val + "」了，同一大类内不能重名", "warn");
            $inp.addClass("dup")[0].focus();
            $inp[0].select();
            return;
        }

        done = true;
        close();
        renameTagEverywhere(bar, tag, val);
    }

    $inp.on("input", function () { $inp.removeClass("dup"); });

    $inp.on("keydown", function (e) {
        if (isImeComposing(e)) return;
        if (e.which === 13) { e.preventDefault(); finish(true); }
        else if (e.which === 27) { e.preventDefault(); finish(false); }
    });
    $inp.on("blur", function () { finish(true); });
    $inp.on("mousedown", function (e) { e.stopPropagation(); });

    $inp[0].focus();
    $inp[0].select();
}


// 跟手的「幽灵块」：克隆一个标签贴在鼠标上，让拖动更有实体感
function dragSortGhost(d, e) {
    var r = d.item.getBoundingClientRect();
    var cs = window.getComputedStyle(d.item);
    var g = d.item.cloneNode(true);

    // 大类卡片：保留卡片内容与作用域样式，使用不透明卡片底色
    if (d.item.classList && d.item.classList.contains("tm_group")) {
        var darkCard = !!(document.body && (document.body.classList.contains("ps-dark") || document.body.classList.contains("theme-dark")));
        g.removeAttribute("id");
        g.className = "tag-drag-ghost tm_card_ghost tm_group";
        g.style.position = "fixed";
        g.style.zIndex = "9999";
        g.style.pointerEvents = "none";
        g.style.margin = "0";
        g.style.boxSizing = "border-box";
        g.style.width = r.width + "px";
        g.style.height = r.height + "px";
        g.style.overflow = "hidden";
        g.style.padding = cs.padding;
        g.style.backgroundColor = darkCard ? "#32363b" : "#f5f8fb";
        g.style.color = darkCard ? "#e4ecf4" : "#263949";
        g.style.border = darkCard ? "1px solid rgba(110, 180, 235, 0.38)" : "1px solid rgba(59, 157, 234, 0.34)";
        g.style.borderRadius = cs.borderRadius;
        g.style.boxShadow = "0 10px 24px rgba(0, 0, 0, 0.30)";
        g.style.transform = "scale(1.008)";
        g.style.opacity = "1";
        g.style.left = (e.clientX - d.offsetX) + "px";
        g.style.top = (e.clientY - d.offsetY) + "px";
        // 挂在原容器里，才能继续命中 .page7 .ft_tagmanage 下的配色 / 间距样式
        d.container.appendChild(g);
        d.ghost = g;
        d.ghostW = r.width;
        d.ghostH = r.height;
        dragSortPlaceGhost(d, e);
        return;
    }

    // 克隆体会被 append 到 body，这里把关键样式内联过来
    g.removeAttribute("id");
    g.className = "tag-drag-ghost";
    var del = g.querySelector(".tm_del");
    if (del) del.parentNode.removeChild(del);
    g.style.position = "fixed";
    g.style.zIndex = "9999";
    g.style.pointerEvents = "none";
    g.style.margin = "0";
    g.style.boxSizing = "border-box";
    g.style.display = "-webkit-flex";
    g.style.display = "flex";
    g.style.alignItems = "center";
    g.style.justifyContent = "center";
    g.style.width = r.width + "px";
    g.style.height = r.height + "px";
    g.style.padding = cs.padding;
    g.style.fontSize = cs.fontSize;
    g.style.fontFamily = cs.fontFamily;
    g.style.lineHeight = cs.lineHeight;
    g.style.color = cs.color;
    g.style.backgroundColor = cs.backgroundColor;
    g.style.border = cs.border;
    g.style.borderRadius = cs.borderRadius;
    g.style.whiteSpace = "nowrap";
    g.style.boxShadow = "0 8px 18px rgba(0, 0, 0, 0.3)";
    g.style.transform = "scale(1.04)";
    // 标签胶囊拖动：幽灵块使用随主题的不透明底色，挂在原列表容器里继承样式
    if (d.item.classList && d.item.classList.contains("tm_chip")) {
        var darkGhost = !!(document.body && (document.body.classList.contains("ps-dark") || document.body.classList.contains("theme-dark")));
        g.className = "tag-drag-ghost tm-chip-ghost tm_chip";
        g.style.backgroundColor = darkGhost ? "#2f4f68" : "#e7f3fd";
        g.style.color = darkGhost ? "#e6f2ff" : "#1e6198";
        g.style.borderColor = darkGhost ? "rgba(110, 180, 235, 0.55)" : "rgba(59, 157, 234, 0.55)";
        g.style.opacity = "1";
    }
    g.style.left = (e.clientX - d.offsetX) + "px";
    g.style.top = (e.clientY - d.offsetY) + "px";

    if (d.item.classList && (d.item.classList.contains("tm_chip") || d.item.classList.contains("tm_group"))) {
        d.container.appendChild(g);
    } else {
        document.body.appendChild(g);
    }
    d.ghost = g;
    d.ghostW = r.width;
    d.ghostH = r.height;
    dragSortPlaceGhost(d, e);
}


function dragSortPlaceGhost(d, e) {
    if (!d || !d.ghost) return;
    var left = e.clientX - d.offsetX;
    var maxLeft = window.innerWidth - d.ghostW - 4;
    if (left > maxLeft) left = maxLeft;
    if (left < 2) left = 2;
    var top = e.clientY - d.offsetY;
    var maxTop = window.innerHeight - d.ghostH - 4;
    if (top > maxTop) top = maxTop;
    if (top < 2) top = 2;
    d.ghost.style.left = Math.round(left) + "px";
    d.ghost.style.top = Math.round(top) + "px";
}

function dragSortLine(d) {
    var line = document.createElement("div");
    line.className = "tag-drop-line" + ((d.item.classList && d.item.classList.contains("tm_group")) ? " tag-drop-line-h" : "");
    d.container.appendChild(line);
    d.line = line;
}

function ensureTagCategoryOperable(id) {
    var g = tagGroupById(id);
    if (!g) return null;
    if (g.visible === false || g.hiddenBar) {
        showToast("该大类已隐藏，请先显示再操作", "warn");
        return null;
    }
    return g;
}

// 所有标签分类都隐藏时，自动打开上方「隐藏分类栏」开关
function syncCategoryBarHiddenSetting() {
    ensureTagGroups();
    var groups = g_settings.tagGroups || [];
    if (!groups.length) return false;
    var anyVisible = false;
    for (var i = 0; i < groups.length; i++) {
        if (groups[i].visible !== false && !groups[i].hiddenBar) { anyVisible = true; break; }
    }
    if (!anyVisible && !g_settings.filterBarHideFunc) {
        g_settings.filterBarHideFunc = true;
        if (g_settings.filterBarHideFav) g_settings.tagsFilterHidden = true;
        saveSettings();
        if (typeof applyFilterDisplayOptions === "function") applyFilterDisplayOptions();
        return true;
    }
    return false;
}

function setTagCategoryVisible(id, visible) {
    var g = tagGroupById(id);
    if (!g) return;
    g.visible = !!visible;
    g.hiddenBar = !g.visible;
    syncCategoryBarHiddenSetting();
    saveSettings();
    ensureCategoryBars();
    reloadChooserBar(true);
    renderTagManage();
    if (typeof applyFilterDisplayOptions === "function") applyFilterDisplayOptions();
    if (typeof refWindowSize === "function") refWindowSize();
}

// 语言 / 厂商大类：从字体文件重新扫描并更新标签
function scanCategoryTags(id) {
    var g = ensureTagCategoryOperable(id);
    if (!g) return false;
    if (g.field !== "tags_lang" && g.field !== "tags_vendor") return false;
    if (typeof FontFolder === "undefined" || !FontFolder || typeof FontFolder.scan !== "function") {
        showToast("当前环境无法扫描字体文件", "warn");
        return false;
    }
    var folder = (typeof getFontsFolderPath === "function") ? getFontsFolderPath() : "";
    var recs = (typeof g_lastFontScanRecords !== "undefined" && g_lastFontScanRecords && g_lastFontScanRecords.length)
        ? g_lastFontScanRecords : null;
    if (!recs) {
        var scanRes = null;
        try { scanRes = FontFolder.scan(folder); } catch (eScan) { scanRes = null; }
        if (!scanRes || !scanRes.ok) {
            showToast("扫描字体失败：" + ((scanRes && scanRes.error) || "无法读取 Fonts 文件夹"), "error");
            return false;
        }
        recs = scanRes.fonts || [];
        if (typeof g_lastFontScanRecords !== "undefined") g_lastFontScanRecords = recs;
    }
    var byPs = {}, byFile = {};
    for (var i = 0; i < recs.length; i++) {
        var r = recs[i] || {};
        if (r.postScriptName) byPs[String(r.postScriptName).toLowerCase()] = r;
        if (r.file) byFile[String(r.file).toLowerCase()] = r;
    }
    var field = g.field;
    var changed = 0;
    (function walk(list) {
        for (var k = 0; k < list.length; k++) {
            var it = list[k];
            if (!it) continue;
            if (it._type === "group") { walk(it.fonts || []); continue; }
            if (it._type !== "font") continue;
            var rec = byPs[String(it.postScriptName || "").toLowerCase()] || byFile[String(it._file || "").toLowerCase()];
            if (!rec) continue;
            var val = (field === "tags_lang") ? rec.lang : rec.vendor;
            val = val ? String(val) : "";
            if (!val) continue;
            var cur = $.isArray(it[field]) ? it[field] : [];
            if (cur.length === 1 && cur[0] === val) continue;
            it[field] = [val];
            changed++;
        }
    })(fontages.list);
    saveSettings();
    if (typeof nowSave === "function") nowSave();
    tagFliter_barRefur();
    reloadChooserBar(true);
    if (typeof getbooList === "function") getbooList();
    renderTagManage();
    showToast("已扫描「" + g.name + "」，更新 " + changed + " 个字体");
    return true;
}

// 设置页大类标题右侧的刷新按钮：把该大类在所有字体（含字体组内字体）上的标签全部置为「无」
// （语言 / 厂商 / 其它大类通用；字体组标签由组内字体聚合，会随之变为「无」）
function clearCategoryTags(id) {
    var g = tagGroupById(id);
    if (!g) return false;
    var field = g.field;
    if (!field) return false;
    eachFont(function (f) {
        f[field] = [];
    });
    if (typeof ftResetEmptyFilterBarsToAll === "function") ftResetEmptyFilterBarsToAll();
    saveSettings();
    if (typeof nowSave === "function") nowSave();
    tagFliter_barRefur();
    reloadChooserBar(true);   // 内部已含一次 getbooList，且未变化的标签栏不会重建 DOM
    renderTagManage();
    return true;
}

// 重置字体标签（字体详细信息右下角刷新按钮）：
// 所有大类标签一律清空为「无」（包括语言 / 厂商），收藏星标不变
function ftResetFontTags(fonts) {
    if (!fonts || !fonts.length) return false;
    ensureTagGroups();
    var groups = g_settings.tagGroups || [];
    var fields = ["tags_lang", "tags_vendor", "tags_user"];
    for (var gi = 0; gi < groups.length; gi++) {
        var gf = groups[gi] && groups[gi].field;
        if (gf && fields.indexOf(gf) === -1) fields.push(gf);
    }
    for (var fi = 0; fi < fonts.length; fi++) {
        var f = fonts[fi];
        if (!f || f._type !== "font") continue;
        for (var k = 0; k < fields.length; k++) {
            var cur = f[fields[k]];
            if (!$.isArray(cur) || cur.length) f[fields[k]] = [];
        }
    }
    // 若当前单选的小标签下只有被重置的这个字体 / 字体组，直接切回「全部」而不是停在空列表
    if (typeof ftResetEmptyFilterBarsToAll === "function") ftResetEmptyFilterBarsToAll();
    if (typeof nowSave === "function") nowSave();
    tagFliter_barRefur();
    reloadChooserBar(true);   // 内部已含一次 getbooList，且未变化的标签栏不会重建 DOM（不再全栏闪一下）
    renderTagManage();
    return true;
}

// 拖动大类卡片后，把 DOM 顺序同步回 g_settings.tagGroups
function syncTagCategoryOrderFromDom() {
    var order = [];
    $(".tagmanage .tm_group").each(function () {
        var id = String($(this).attr("data-bar") || "");
        if (id) order.push(id);
    });
    if (!order.length) return;
    var old = g_settings.tagGroups || [];
    var byId = {};
    for (var i = 0; i < old.length; i++) byId[old[i].id] = old[i];
    var next = [];
    for (var j = 0; j < order.length; j++) {
        if (byId[order[j]]) { next.push(byId[order[j]]); delete byId[order[j]]; }
    }
    for (var k = 0; k < old.length; k++) {
        if (byId[old[k].id]) next.push(old[k]);
    }
    g_settings.tagGroups = next;
    saveSettings();
    ensureCategoryBars();
    reloadChooserBar(true);
    if (typeof refWindowSize === "function") refWindowSize();
}

// 点击「新建大类」弹出类型菜单：语言 / 厂商 / 自定义
function openNewCategoryMenu($btn) {
    $(".tm_new_menu").remove();
    ensureTagGroups();
    var hasLang = false, hasVendor = false;
    for (var i = 0; i < g_settings.tagGroups.length; i++) {
        if (g_settings.tagGroups[i].field === "tags_lang") hasLang = true;
        if (g_settings.tagGroups[i].field === "tags_vendor") hasVendor = true;
    }
    // 语言和厂商都已经存在：点击新建大类直接新建自定义大类，不再弹出菜单
    if (hasLang && hasVendor) {
        $(".tm_new_menu").remove();
        var customG = createTagCategoryTyped("custom");
        if (customG) startCategoryRename(customG.id);
        return;
    }
    var items = [];
    if (!hasLang) items.push({ kind: "lang", icon: "fa-language", label: "新建语言分类", tip: "固定名称，支持扫描" });
    if (!hasVendor) items.push({ kind: "vendor", icon: "fa-building-o", label: "新建厂商分类", tip: "固定名称，支持扫描" });
    if (items.length) items.push({ sep: true });
    items.push({ kind: "custom", icon: "fa-tag", label: "新建自定义大类", tip: "名称可修改" });
    var html = [];
    for (var j = 0; j < items.length; j++) {
        var it = items[j];
        if (it.sep) { html.push('<div class="tm_new_sep"></div>'); continue; }
        html.push('<button type="button" class="tm_new_item' + (it.disabled ? " disabled" : "") + '" data-kind="' + it.kind + '">' +
            '<i class="fa ' + it.icon + '"></i><span class="tm_new_lbl">' + escapeHtml(it.label) + '</span>' +
            '<span class="tm_new_tip">' + escapeHtml(it.tip) + '</span></button>');
    }
    var $menu = $('<div class="tm_new_menu"></div>').html(html.join(""));
    $("body").append($menu);
    var r = $btn[0].getBoundingClientRect();
    var mw = $menu.outerWidth(), mh = $menu.outerHeight();
    var left = Math.max(6, Math.min(r.right - mw, window.innerWidth - mw - 6));
    var top = r.bottom + 5;
    if (top + mh > window.innerHeight - 6) top = Math.max(6, r.top - mh - 5);
    $menu.css({ left: Math.round(left) + "px", top: Math.round(top) + "px" });
}


$(document).on("click", ".tm_vis", function (e) {
    e.preventDefault();
    e.stopPropagation();
    var id = $(this).attr("data-bar");
    var g = tagGroupById(id);
    if (!g) return false;
    setTagCategoryVisible(id, g.visible === false);
    return false;
});

// 大类删除：右上角红色按钮，点击两次确认
var g_catDelArmTimer = 0;
var g_catDelArmId = "";
function resetCatDelArm() {
    if (g_catDelArmTimer) { clearTimeout(g_catDelArmTimer); g_catDelArmTimer = 0; }
    g_catDelArmId = "";
    $(".tm_delcat.confirm").removeClass("confirm").attr("title", "删除这个大类（点两次确认）");
}
$(document).on("click", ".tm_delcat", function (e) {
    e.preventDefault();
    e.stopPropagation();
    var id = String($(this).attr("data-bar") || "");
    var g = tagGroupById(id);
    if (!g) return false;
    if (g.visible === false || g.hiddenBar) {
        showToast("该大类已隐藏，请先显示再操作", "warn");
        return false;
    }
    // 删除与重置的确认状态互斥
    if (typeof resetCatResetArm === "function") resetCatResetArm();
    if (!$(this).hasClass("confirm") || g_catDelArmId !== id) {
        resetCatDelArm();
        $(this).addClass("confirm").attr("title", "再点一次确认删除");
        g_catDelArmId = id;
        showToast("再点一次确认删除「" + g.name + "」大类", "error");
        g_catDelArmTimer = setTimeout(resetCatDelArm, 3000);
        return false;
    }
    resetCatDelArm();
    deleteTagCategory(id);
    return false;
});

// 旧版（v1）的「功能」标签全部保存在 tags_lang，Fonts.json 也是扁平 tags；
// 新版默认大类为「语言 / 厂商 / 自定义」，首次启动时把旧标签统一迁移到「自定义」不丢数据。
function migrateFontTagsToV2IfNeeded() {
    if (Number(g_settings && g_settings.tagSchemaVersion) >= 2) return false;
    var grps = (typeof ensureTagGroups === "function") ? ensureTagGroups() : [];
    (function walk(list) {
        for (var i = 0; i < list.length; i++) {
            var it = list[i];
            if (!it) continue;
            if (it._type === "group") { walk(it.fonts || []); continue; }
            if (it._type !== "font") continue;
            if (!$.isArray(it.tags_user)) it.tags_user = [];
            var old = $.isArray(it.tags_lang) ? it.tags_lang : [];
            for (var j = 0; j < old.length; j++) {
                var t = String(old[j] || "");
                if (t && t !== "无" && it.tags_user.indexOf(t) === -1) it.tags_user.push(t);
            }
            it.tags_lang = [];
            for (var g = 0; g < grps.length; g++) {
                var f = grps[g] && grps[g].field;
                if (f && !$.isArray(it[f])) it[f] = [];
            }
            if (!$.isArray(it.tags_vendor)) it.tags_vendor = [];
        }
    })(fontages.list);
    g_settings.tagSchemaVersion = 2;
    saveSettings();
    return true;
}

// 大类只剩一个标签时始终显示它，不要显示「暂无标签」
function hideUnusedBar() {
    ensureTagGroups();
    for (var gi = 0; gi < g_settings.tagGroups.length; gi++) {
        var g = g_settings.tagGroups[gi];
        var pool = poolOfGroup(g.id) || [];
        var realTags = [];
        for (var pt = 0; pt < pool.length; pt++) {
            if (pool[pt] && pool[pt] !== "无") realTags.push(pool[pt]);
        }
        var singleTag = (realTags.length === 1) ? realTags[0] : "";
        _hideUnusedBar_0(g_barChecked[g.id] || {}, g.id, g, singleTag);
    }

    function _hideUnusedBar_0(booList, barName, group, singleTag) {
        var manual = group ? group.tags : [];
        for (var i in booList) {
            var label = getTagLabel(barName, i);
            if (!label) continue;
            if (i === "无") {
                label.classList.add("hide");
                continue;
            }
            if (singleTag && i === singleTag) {
                label.classList.remove("hide");
                continue;
            }
            if (manual.indexOf(i) !== -1) {
                label.classList.remove("hide");
                continue;
            }
            if (booList[i] == 0 || booList[i] == 1 || booList[i] === false) {
                label.classList.add("hide");
            }
            else if (booList[i] != undefined) {
                label.classList.remove("hide");
            }
        }
    }

    for (var hi = 0; hi < g_settings.tagGroups.length; hi++) {
        refreshBarEmptyHint(g_settings.tagGroups[hi].id);
    }
}

function refreshBarEmptyHint(barName) {
    var el = document.getElementById(barName === "fv" ? "bar_fav" : categoryBarId(barName));
    if (!el) return;
    var bottom = el.querySelector(".bottom_bar");
    if (!bottom) return;

    var shown = 0;
    var labels = bottom.querySelectorAll("label.chooser");
    for (var i = 0; i < labels.length; i++) {
        if (!labels[i].classList.contains("hide")) shown++;
    }

    var hint = bottom.querySelector(".bar_hint");
    // 大类没有标签时只保留「全部」，不显示「暂无标签」；只有收藏栏保留空状态提示
    if (shown > 0 || barName !== "fv") {
        if (hint) hint.parentNode.removeChild(hint);
        return;
    }
    if (!hint) {
        hint = document.createElement("span");
        hint.className = "bar_hint";
        bottom.appendChild(hint);
    }
    hint.textContent = "暂无收藏";
}

// 首次升级 / 首次导入：从字体文件扫描结果里自动填入「语言」「厂商」标签（只做一次，不覆盖已有标签）
function autoTagLangVendorOnce(records) {
    if (!g_settings || g_settings.autoTagLangVendorDone) return false;
    var recs = records || [];
    var byPs = {}, byFile = {};
    for (var i = 0; i < recs.length; i++) {
        var r = recs[i] || {};
        if (r.postScriptName) byPs[String(r.postScriptName).toLowerCase()] = r;
        if (r.file) byFile[String(r.file).toLowerCase()] = r;
        if (r.relPath) byFile[String(r.relPath).replace(/\\/g, "/").toLowerCase()] = r;
    }
    ensureTagGroups();
    var langGroup = null, vendorGroup = null;
    for (var gi = 0; gi < g_settings.tagGroups.length; gi++) {
        var grp = g_settings.tagGroups[gi];
        if (grp.field === "tags_lang") langGroup = grp;
        else if (grp.field === "tags_vendor") vendorGroup = grp;
    }
    var changed = false;
    (function walk(list) {
        for (var k = 0; k < list.length; k++) {
            var it = list[k];
            if (!it) continue;
            if (it._type === "group") { walk(it.fonts || []); continue; }
            if (it._type !== "font") continue;
            var rec = byPs[String(it.postScriptName || "").toLowerCase()] || byFile[String(it._file || "").toLowerCase()];
            if (!rec) continue;
            if (langGroup && rec.lang && !(it.tags_lang && it.tags_lang.length)) {
                it.tags_lang = [String(rec.lang)];
                changed = true;
            }
            if (vendorGroup && rec.vendor && !(it.tags_vendor && it.tags_vendor.length)) {
                it.tags_vendor = [String(rec.vendor)];
                changed = true;
            }
        }
    })(fontages.list);
    g_settings.autoTagLangVendorDone = true;
    saveSettings();
    return changed;
}

// 字体详情里要显示的标签大类（按设置里的显示开关过滤）
function ftVisibleTagGroups() {
    ensureTagGroups();
    var out = [];
    for (var i = 0; i < g_settings.tagGroups.length; i++) {
        var g = g_settings.tagGroups[i];
        if (!g) continue;
        if (g.visible === false || g.hiddenBar) continue;
        out.push(g);
    }
    return out;
}

// 某个大类下可选的标签（按 order 排序；忽略内部占位「无」）
function ftTagsOrderedForGroup(g) {
    if (!g) return [];
    var src = (poolOfGroup(g.id) || []).slice();
    var extra = (g.tags || []);
    for (var e = 0; e < extra.length; e++) {
        if (extra[e] && src.indexOf(extra[e]) === -1) src.push(extra[e]);
    }
    var order = g.order || [];
    function ordOf(t) { var i = order.indexOf(t); return i === -1 ? 9999 : i; }
    var out = [];
    for (var i = 0; i < src.length; i++) {
        var t = src[i];
        if (!t || t === "无" || out.indexOf(t) !== -1) continue;
        out.push(t);
    }
    out.sort(function (a, b) { return ordOf(a) - ordOf(b); });
    return out;
}

// 新创建的标签固定排在最后：先把当前展示顺序固化进 g.order，再把新标签追加到末尾
function ftOrderTagLast(g, name) {
    if (!g || !name) return;
    if (!$.isArray(g.order)) g.order = [];
    if (g.order.indexOf(name) !== -1) return;
    var cur = ftTagsOrderedForGroup(g);
    for (var i = 0; i < cur.length; i++) {
        if (cur[i] === name) continue;
        if (g.order.indexOf(cur[i]) === -1) g.order.push(cur[i]);
    }
    if (g.order.indexOf(name) === -1) g.order.push(name);
}

$(document).on("click", ".tm_add", function () {
    var bar = $(this).attr("data-bar");
    var $inp = $('.tm_inp[data-bar="' + bar + '"]');
    addTagToBar(bar, $inp.val());
    $inp.val("").focus();
});

$(document).on("keydown", ".tm_inp", function (e) {
    // 输入法组合中按回车是「上屏候选词」，不能当成添加标签
    if (isImeComposing(e)) return;
    if (e.which !== 13) return;
    e.preventDefault();
    var bar = $(this).attr("data-bar");
    addTagToBar(bar, $(this).val());
    $(this).val("");
});

// 设置页的标签：右键菜单（重命名 / 解散 / 删除）+ 双击改名
$(document).on("contextmenu", ".tm_chip", function (e) {
    e.preventDefault();
    e.stopPropagation();
    openTagMenu(e.clientX, e.clientY, $(this).attr("data-bar"), $(this).attr("data-tag"));
    return false;
});

$(document).on("dblclick", ".tm_chip", function (e) {
    if ($(e.target).is("input")) return;
    startTagRename($(this).attr("data-bar"), $(this).attr("data-tag"));
    return false;
});

// 大类卡片右键不再弹出菜单（重命名走双击，删除在右上角按钮）
$(document).on("contextmenu", ".tm_group", function (e) {
    if ($(e.target).closest(".tm_chip").length) return;
    e.preventDefault();
    return false;
});

$(document).on("dblclick", ".tm_group .tm_gname", function (e) {
    e.preventDefault();
    startCategoryRename($(this).closest(".tm_group").attr("data-bar"));
    return false;
});

// 新建标签大类：弹出类型菜单（语言 / 厂商 / 自定义）
$(document).on("click", ".tm_newgroup", function (e) {
    e.preventDefault();
    e.stopPropagation();
    openNewCategoryMenu($(this));
    return false;
});

$(document).on("click", ".tm_new_item", function (e) {
    e.preventDefault();
    e.stopPropagation();
    if ($(this).hasClass("disabled")) return false;
    var kind = String($(this).attr("data-kind") || "");
    $(".tm_new_menu").remove();
    var g = createTagCategoryTyped(kind);
    if (g && kind === "custom") startCategoryRename(g.id);
    return false;
});

$(document).on("click", function (e) {
    if ($(e.target).closest(".tm_new_menu, .tm_newgroup").length) return;
    $(".tm_new_menu").remove();
});

$(document).on("keydown", function (e) {
    if (e.which === 27 || e.keyCode === 27) $(".tm_new_menu").remove();
});

// 大类重置（刷新）：眼睛右边的橙黄色按钮，点击两次确认后将该大类所有字体标签置为「无」
var g_catResetArmTimer = 0;
var g_catResetArmId = "";
function resetCatResetArm() {
    if (g_catResetArmTimer) { clearTimeout(g_catResetArmTimer); g_catResetArmTimer = 0; }
    g_catResetArmId = "";
    $(".tm_scan.confirm").removeClass("confirm")
        .attr("title", "将该大类的所有字体标签置为「无」（点两次确认）");
}
$(document).on("click", ".tm_scan", function (e) {
    e.preventDefault();
    e.stopPropagation();
    var id = String($(this).attr("data-bar") || "");
    var g = tagGroupById(id);
    if (!g) return false;
    if (g.visible === false || g.hiddenBar) {
        showToast("该大类已隐藏，请先显示再操作", "warn");
        return false;
    }
    // 重置与删除的确认状态互斥
    if (typeof resetCatDelArm === "function") resetCatDelArm();
    if (!$(this).hasClass("confirm") || g_catResetArmId !== id) {
        resetCatResetArm();
        $(this).addClass("confirm").attr("title", "再点一次确认重置为「无」");
        g_catResetArmId = id;
        showToastHtml("再点一次将所有字体「<b>" + escapeHtml(g.name) + "</b>」标签置为无", "warn");
        g_catResetArmTimer = setTimeout(resetCatResetArm, 3000);
        return false;
    }
    resetCatResetArm();
    clearCategoryTags(id);
    return false;
});

// 拖动大类卡片：除输入框 / 按钮 / 标签胶囊等功能控件外，整个面板都可以按住拖动
$(document).on("mousedown", ".tagmanage .tm_group", function (e) {
    if (e.which !== 1) return;
    if ($(e.target).closest("input, button, textarea, select, .tm_chip, .tm_rename, .tm_cat_rename").length) return;
    var card = this;
    var id = String($(card).attr("data-bar") || "");
    var grp = tagGroupById(id);
    if (grp && (grp.visible === false || grp.hiddenBar)) return false;
    var wrapEl = card.parentNode;
    dragSortBegin({
        item: card,
        container: wrapEl,
        itemsFn: function () {
            return $(wrapEl).children(".tm_group").not(".tag-drag-ghost").get();
        },
        onCommit: function (target, before) {
            if (before) $(target).before(card);
            else $(target).after(card);
            syncTagCategoryOrderFromDom();
        }
    }, e);
    return false;
});

//------设置页：标签管理里的标签也可以左右拖动排序------
$(document).on("mousedown", ".tm_chip", function (e) {
    if (e.which !== 1) return;
    if ($(e.target).is("input")) return;   // 改名输入框不参与拖动

    var chip = this;
    var $list = $(chip).parent(".tm_list");
    if (!$list.length) return;
    var listEl = $list.get(0);
    var barName = (listEl.id || "").replace("tm_list_", "");
    if (!barName) return;
    var grpNow = tagGroupById(barName);
    if (!grpNow || grpNow.visible === false || grpNow.hiddenBar) return false;

    dragSortBegin({
        item: chip,
        container: listEl,
        itemsFn: function () {
            return $(listEl).children(".tm_chip").not(".tag-drag-ghost").get();
        },
        onCommit: function (target, before) {
            if (before) $(target).before(chip);
            else $(target).after(chip);

            var order = tagOrderOfBar(barName);
            if (!order) return;
            var names = [];
            $(listEl).children(".tm_chip").each(function () {
                names.push($(this).find(".tm_name").text());
            });
            order.length = 0;
            for (var i = 0; i < names.length; i++) order.push(names[i]);
            saveSettings();
            applyOrderToBar(barName);
        }
    }, e);
    return false;
});

// 导出单个字体的详细信息（收藏、功能 / 自定义标签、可见性等），随 Fonts.json / 组名.json 一起保存
function fontMetaForJson(f) {
    if (!f) return null;
    var rec = {
        file: f._file || "",
        relPath: f._relPath || "",
        name: f.name || "",
        family: f.displayName || f.family || "",
        postScriptName: f.postScriptName || "",
        style: f.style || "",
        firstname: f.firstname || "",
        tags_lang: $.isArray(f.tags_lang) ? f.tags_lang.slice() : [],
        tags_vendor: $.isArray(f.tags_vendor) ? f.tags_vendor.slice() : [],
        tags_user: $.isArray(f.tags_user) ? f.tags_user.slice() : [],
        tags_favorite: !!f.tags_favorite
    };
    for (var k in f) {
        if (!Object.prototype.hasOwnProperty.call(f, k)) continue;
        if (k === "_id" || k === "_type" || k === "_file" || k === "_visiable" || k.charAt(0) === "_") continue;
        if (k === "file" || k === "visible" || k === "name" || k === "family" ||
            k === "postScriptName" || k === "style" || k === "firstname" ||
            k === "tags_lang" || k === "tags_vendor" || k === "tags_com" || k === "tags_type" ||
            k === "tags_weight" || k === "tags_user" || k === "tags_other" ||
            k === "tags_favorite") continue;
        if (k === "tags_com" || k === "tags_type" || k === "tags_weight" || k === "tags_other") continue;
        var v = f[k];
        if (typeof v === "function") continue;
        try {
            if ($.isArray(v)) rec[k] = v.slice();
            else if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean") rec[k] = v;
            else if (typeof v === "object") rec[k] = JSON.parse(JSON.stringify(v));
        } catch (eCopy) { }
    }
    return rec;
}

// Fonts 文件夹结构 / 字体元数据指纹：没有任何变化时跳过整轮 syncLayout
// （避免每次保存收藏 / 标签都重新构建并序列化全部字体的 JSON）
var g_lastFolderSyncSig = null;
var g_lastFolderLayoutSig = null;

function fontDiskMetaSig(f) {
    var s = (f.name || "") + "\u0001" + (f.family || "") + "\u0001" + (f.postScriptName || "") +
        "\u0001" + (f.style || "") + "\u0001" + (f.firstname || "") +
        "\u0001" + (f.tags_favorite ? "1" : "0");
    for (var k in f) {
        if (!Object.prototype.hasOwnProperty.call(f, k)) continue;
        if (k.indexOf("tags_") !== 0 || k === "tags_favorite") continue;
        if ($.isArray(f[k])) s += "\u0005" + k + "=" + f[k].join("\u0006");
    }
    return s;
}

function folderStructureSignature() {
    var parts = [];
    for (var i = 0; i < fontages.list.length; i++) {
        var top = fontages.list[i];
        if (!top) continue;
        if (top._type === "group") {
            var inner = top.fonts || [];
            var gparts = [];
            for (var j = 0; j < inner.length; j++) {
                var gf = inner[j];
                if (!gf || !gf._file) continue;
                gparts.push(gf._file + "\u0001" + fontDiskMetaSig(gf));
            }
            parts.push("G\u0002" + (top.groupName || "字体组") + "\u0002" + gparts.join("\u0003"));
        } else if (top._type === "font") {
            if (!top._file) continue;
            parts.push("F\u0002" + top._file + "\u0001" + fontDiskMetaSig(top));
        }
    }
    return parts.join("\u0004");
}

// 只包含文件归属 / 分组 / 顺序的结构指纹（不含收藏、标签等元数据）：
// 结构没变时只需更新 Fonts.json，无需遍历 Fonts 目录树检查文件移动
function folderLayoutSignature() {
    var parts = [];
    for (var i = 0; i < fontages.list.length; i++) {
        var top = fontages.list[i];
        if (!top) continue;
        if (top._type === "group") {
            var inner = top.fonts || [];
            var gparts = [];
            for (var j = 0; j < inner.length; j++) {
                var gf = inner[j];
                if (!gf || !gf._file) continue;
                gparts.push(gf._file);
            }
            parts.push("G\u0002" + (top.groupName || "字体组") + "\u0002" + gparts.join("\u0003"));
        } else if (top._type === "font") {
            if (!top._file) continue;
            parts.push("F\u0002" + top._file);
        }
    }
    return parts.join("\u0004");
}

// 把当前内存里的字体列表结构（分组 + 顺序 + 字体详细信息）写回 Fonts 文件夹与 Fonts.json / 组名.json
function syncFontsFolderStructure(cleanupGroups) {
    if (typeof FontFolder === "undefined" || !FontFolder || typeof FontFolder.syncLayout !== "function") return null;
    var folder = getFontsFolderPath();
    if (!folder) return null;
    var cleanup = cleanupGroups || [];
    var baseSig = folderStructureSignature();
    if (!cleanup.length && baseSig === g_lastFolderSyncSig) {
        return { ok: true, skipped: true, moved: [] };
    }
    var layoutSig = folderLayoutSignature();
    var skipFileScan = (!cleanup.length && layoutSig === g_lastFolderLayoutSig);
    var items = [];
    for (var i = 0; i < fontages.list.length; i++) {
        var top = fontages.list[i];
        if (!top) continue;
        if (top._type === "group") {
            var files = [];
            var fontMetas = [];
            var seenFiles = Object.create(null);
            var list = top.fonts || [];
            for (var j = 0; j < list.length; j++) {
                var f = list[j];
                if (!f || !f._file) continue;
                if (!seenFiles[f._file]) {
                    seenFiles[f._file] = true;
                    files.push(f._file);
                    fontMetas.push(fontMetaForJson(f));
                }
            }
            items.push({ type: "group", name: top.groupName || "字体组", files: files, fonts: fontMetas });
        } else if (top._type === "font") {
            if (top._file) items.push({ type: "font", file: top._file, meta: fontMetaForJson(top) });
        }
    }
    try {
        var res = FontFolder.syncLayout(folder, items, { cleanupGroups: cleanup, skipFileScan: skipFileScan });
        if (res && !res.ok) {
            ftDebug("[漫嵌] 同步 Fonts 文件夹失败：" + res.error);
            showToast("同步 Fonts 文件夹失败：" + (res.error || "未知错误"), "error");
        } else if (res && res.ok) {
            g_lastFolderSyncSig = baseSig;
            g_lastFolderLayoutSig = layoutSig;
            // 只有字体文件真的被移进 / 移出组文件夹时才需要重新扫描并注入 @font-face；
            // 单纯排序只更新了 Fonts.json / 组名.json，不改 DOM 字体样式，避免界面闪一下
            if (res.moved && res.moved.length) {
                try {
                    var fresh = FontFolder.scan(folder);
                    if (fresh && fresh.ok) injectFontFolderFaces(fresh.fonts);
                } catch (eFace) { }
            }
            // 这是我们自己整理 Fonts 文件夹引起的变化，刷新监听基线，避免又触发一次重扫
            refreshFontsFolderBaseline();
        }
        return res;
    } catch (e) {
        ftDebug("[漫嵌] 同步 Fonts 文件夹出错：" + e);
        return null;
    }
}

