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

// 不再自动生成语言 / 漫画等标签；「功能」栏的标签全部由用户右键手动添加 / 删除
var BUILTIN_LANG_TAGS = [];

function isBuiltinLangTag(name) {
    return BUILTIN_LANG_TAGS.indexOf(name) !== -1;
}

// 主界面只保留「功能」栏，标签由用户自己维护
function defaultTagGroups() {
    return [
        {
            id: "la", name: "功能", field: "tags_lang", locked: true,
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

// 只保留「功能」栏：读取用户右键添加并保存下来的标签；第一次升级时清掉旧版自动生成的标签
function readTagGroupsFromSettings(s) {
    var groups = defaultTagGroups();
    var la = groups[0];
    if (s && s.funcBarCleaned) {
        var oldLa = $.isArray(s.tagGroups) ? findTagGroupIn(s.tagGroups, "la") : null;
        var legacyHidden = (s.hiddenTags && typeof s.hiddenTags === "object") ? cleanTagArray(s.hiddenTags.lang) : [];
        if (oldLa) {
            // 正常路径：settings.json 的 tagGroups 里的 la 配置（tags / order / hidden）
            la.tags = $.isArray(oldLa.tags) ? cleanTagArray(oldLa.tags) : cleanTagArray(s.langTags);
            la.order = $.isArray(oldLa.order) ? cleanTagArray(oldLa.order) : cleanTagArray(s.langOrder);
            la.hidden = $.isArray(oldLa.hidden) ? cleanTagArray(oldLa.hidden) : legacyHidden;
        } else {
            // 兼容只有旧字段的 settings.json：功能标签配置仍从 langTags / langOrder / hiddenTags.lang 恢复
            la.tags = cleanTagArray(s.langTags);
            la.order = cleanTagArray(s.langOrder);
            la.hidden = legacyHidden;
        }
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
    // 只保留一个「功能」栏：不自动生成任何标签，但保留用户手动添加的标签
    if (!$.isArray(g_settings.tagGroups)) g_settings.tagGroups = [];
    var la = findTagGroupIn(g_settings.tagGroups, "la");
    if (!la) la = defaultTagGroups()[0];
    la.id = "la";
    la.name = "功能";
    la.field = "tags_lang";
    la.locked = true;
    if (!$.isArray(la.tags)) la.tags = [];
    if (!$.isArray(la.order)) la.order = [];
    // 已删除「隐藏标签」功能：清掉旧数据里被隐藏的标签，全部正常显示
    la.hidden = [];
    la.hiddenBar = false;
    g_settings.tagGroups = [la];
    return g_settings.tagGroups;
}

// 老版本默认会建一个空的「自定义」大类（没有任何标签）。
// 只要它从没被用过（自己没标签、字体上也没有 tags_user 的值），就把它去掉；
// 一旦里面真的有标签就保留，避免把用户的标签藏起来。
var g_dropEmptyUserGroupDone = false;
var g_fontsLoadedOnce = false;      // 字体列表是否已经读过一遍（读过才能判断标签有没有被用过）

function dropEmptyLegacyUserGroup() {
    if (g_dropEmptyUserGroupDone) return;
    // 字体还没读到，判断不了字体上有没有标签，等下一轮再试
    if (!g_fontsLoadedOnce) return;
    if (typeof fontages === "undefined" || !fontages || !$.isArray(fontages.list)) return;

    var idx = -1;
    for (var i = 0; i < g_settings.tagGroups.length; i++) {
        if (g_settings.tagGroups[i].id === "us") { idx = i; break; }
    }
    if (idx === -1) { g_dropEmptyUserGroupDone = true; return; }

    var grp = g_settings.tagGroups[idx];
    g_dropEmptyUserGroupDone = true;                       // 只判断一次，避免反复扫描字体
    if (grp.hiddenBar) return;                             // 用户自己隐藏过，说明是主动留着的
    if (grp.tags && grp.tags.length) return;
    if (grp.order && grp.order.length) return;

    var used = false;
    eachFont(function (f) {
        if (used) return;
        var arr = f.tags_user;
        if (arr && arr.length) used = true;
    });
    if (used) return;

    g_settings.tagGroups.splice(idx, 1);
    g_settings.customTags = [];
    g_settings.userOrder = [];
    if (g_settings.hiddenTags && typeof g_settings.hiddenTags === "object") g_settings.hiddenTags.user = [];
    saveSettings();

    // 主界面那一栏和设置页里的那一块一起去掉
    ensureCategoryBars();
    renderTagManage();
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

// 「语言」这个内置大类始终占一个标签栏位置，即使暂时没有标签也显示
var g_builtinCategoryIds = null;

function categoryAlwaysVisible(id) {
    if (!g_builtinCategoryIds) {
        g_builtinCategoryIds = {};
        var defs = defaultTagGroups();
        for (var i = 0; i < defs.length; i++) g_builtinCategoryIds[defs[i].id] = true;
    }
    return !!g_builtinCategoryIds[id];
}

// 一个大类当前有没有真实标签（只有占位「无」算没有）
function categoryHasTags(id) {
    var pool = poolOfGroup(id) || [];
    for (var i = 0; i < pool.length; i++) {
        if (pool[i] && pool[i] !== "无") return true;
    }
    return false;
}

// 主界面是否要显示这一栏：有标签，或者是内置大类
function categoryShowsOnBar(id) {
    return categoryHasTags(id) || categoryAlwaysVisible(id);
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
            $bar.addClass("bar-empty").removeClass("bar-collapsed");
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

// 标签栏元素 → 大类简写（la / us / c1 … / fv）
function barNameOfBarEl(el) {
    var node = el;
    while (node && node !== document) {
        if (node.className && String(node.className).indexOf("chosebar") !== -1) {
            if (node.id === "bar_fav") return "fv";
            return categoryKindOfBarId(node.id);
        }
        node = node.parentNode;
    }
    return "";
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

    var pool = tagPoolOfBar(bar);
    var extra = extraTagsOfBar(bar);

    if (pool.indexOf(name) !== -1 || extra.indexOf(name) !== -1) {
        // 同一个大类里的标签不能重名（不同大类之间可以重名）
        showToast("这个大类里已经有标签「" + name + "」了，同一大类内不能重名", "warn");
        return;
    }

    extra.push(name);
    saveSettings();
    tagFliter_barRefur();
    reloadChooserBar(true);
    renderTagManage();
}

function removeTagEverywhere(bar, name) {
    var field = tagFieldOfBar(bar);
    if (!field) return 0;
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
        sigParts.push(sg.id + "\u0001" + sg.name + "\u0001" + spool.join("\u0002"));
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
                '<div class="tm_row">' +
                '<span class="tm_gname"></span>' +
                '<input type="text" class="cook_inp tm_inp" placeholder="输入功能名称，回车添加" />' +
                '<button class="rito-button tm_add" title="添加标签"><i class="fa fa-plus"></i> 添加</button>' +
                '</div>' +
                '<div class="tm_list"></div>'
            );
            $group.find(".tm_inp").attr("data-bar", g.id);
            $group.find(".tm_add").attr("data-bar", g.id);
            // 插在提示文字之前，保持「先有的大类在前」
            var $anchor = $wrap.children(".tm_hint");
            if ($anchor.length) $group.insertBefore($anchor);
            else $wrap.append($group);
        }
        $group.find(".tm_gname").text(g.name + ":");
        $group.find(".tm_gname").attr("title", "双击改名，右键可「重命名 / 删除」");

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
        if (!shown) $list.append('<span class="tm_empty">还没有标签，在上方输入名称添加</span>');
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

function renameTagCategory(id, newName) {
    var g = tagGroupById(id);
    if (!g) return false;
    if (g.locked) {
        showToast("「" + g.name + "」是固定大类，不能改名", "warn");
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
    if (g.locked) {
        showToast("「" + g.name + "」是固定大类，不能删除", "warn");
        return;
    }

    var count = 0;
    eachFont(function (f) {
        var arr = f[g.field];
        if (arr && arr.length) count++;
        f[g.field] = [];
    });

    for (var i = g_settings.tagGroups.length - 1; i >= 0; i--) {
        if (g_settings.tagGroups[i] === g) g_settings.tagGroups.splice(i, 1);
    }

    saveSettings();
    nowSave();
    tagFliter_barRefur();
    reloadChooserBar(true);
    renderTagManage();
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

// 大类标题的右键菜单
function openCategoryMenu(x, y, id) {
    closeFontCheckMenu();
    var g = tagGroupById(id);
    if (!g) return;

    var items = [];
    if (!g.locked) {
        items.push({ act: "CRENAME", icon: "fa-pencil", text: "重命名大类" });
        items.push({ sep: true });
        items.push({ act: "CDELETE", icon: "fa-trash-o", text: "删除这个大类（连标签一起清除）" });
    } else {
        items.push({ act: "CLOCKED", icon: "fa-lock", text: "「" + g.name + "」是固定大类" });
    }

    var html = [];
    for (var i = 0; i < items.length; i++) {
        var it = items[i];
        if (it.sep) { html.push('<div class="fc_menu_sep"></div>'); continue; }
        html.push('<div class="fc_menu_item" data-act="' + it.act + '">' +
            '<i class="fa ' + it.icon + '"></i><span>' + escapeHtml(it.text) + "</span></div>");
    }

    var $menu = $('<div class="fc_menu tag_menu cat_menu"></div>').html(html.join(""));
    $("body").append($menu);
    var w = $menu.outerWidth(), h = $menu.outerHeight();
    $menu.css({
        left: Math.max(2, Math.min(x, window.innerWidth - w - 4)) + "px",
        top: Math.max(2, Math.min(y, window.innerHeight - h - 4)) + "px"
    });
    $menu.data("cat", id);
}

// 大类名称的内联改名（回车确认、Esc 取消）
function startCategoryRename(id) {
    var g = tagGroupById(id);
    if (!g) return;
    if (g.locked) {
        showToast("「" + g.name + "」是固定大类，不能改名", "warn");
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
    $name.addClass("hide");
    $inp.insertAfter($name);

    var done = false;
    function finish(commit) {
        if (done) return;
        var val = $.trim($inp.val());

        if (!commit || !val || val === g.name) {
            done = true;
            $inp.remove();
            $name.removeClass("hide");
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
        ? ("再点一次将删除大类「" + tag + "」，该大类下所有标签和字体上的对应内容都会被清除")
        : ("再点一次将删除标签「" + tag + "」，字体上的这个标签也会被清除"), "warn");

    g_tagMenuArmTimer = setTimeout(function () {
        g_tagMenuArmTimer = null;
        disarmTagMenu();
    }, 5000);
}

// 在设置页的标签上直接改名（回车确认、Esc 取消）
function startTagRename(bar, tag) {
    var $chip = tagChipOf(bar, tag);
    if (!$chip.length) return;

    var $old = $chip.find(".tm_rename");
    if ($old.length) { $old[0].focus(); return; }

    var $name = $chip.find(".tm_name");
    var $inp = $('<input type="text" class="tm_rename" />').val(tag);
    $name.addClass("hide");
    $chip.addClass("renaming").append($inp);

    function close() {
        $inp.remove();
        $chip.removeClass("renaming");
        $name.removeClass("hide");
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

// 大类右键菜单：整块都能触发；标签胶囊 / 输入框 / 添加按钮上的右键仍交给各自的处理器，避免弹出两个菜单。
$(document).on("contextmenu", ".tm_group", function (e) {
    if ($(e.target).closest(".tm_chip, .tm_inp, .tm_add").length) return;
    e.preventDefault();
    e.stopPropagation();
    var id = $(this).attr("data-bar");
    openCategoryMenu(e.clientX, e.clientY, id);
    return false;
});

$(document).on("dblclick", ".tm_group .tm_gname", function (e) {
    e.preventDefault();
    startCategoryRename($(this).closest(".tm_group").attr("data-bar"));
    return false;
});

// 新建标签大类
$(document).on("click", ".tm_newgroup", function () {
    var g = createTagCategory(nextCategoryName());
    if (!g) return;
    // 建完直接进入改名状态，方便立刻起名字
    startCategoryRename(g.id);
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

    dragSortBegin({
        item: chip,
        container: listEl,
        itemsFn: function () {
            return $(listEl).children(".tm_chip").get();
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
