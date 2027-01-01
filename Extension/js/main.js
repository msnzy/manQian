/**
 * 漫嵌 · 字体面板
 */
var cs = new CSInterface();
var g_vmod = 2;
var g_fsize = 16;

// 程序根目录：新结构为「<扩展目录>/Extension」（顶层只有包装 CSXS/manifest.xml）；
// 旧的扁平结构或浏览器预览直接返回 <扩展目录>。统一通过 js/local-service.js 的 ftProgramRoot 解析。
function ftProgramBaseDir() {
    var root = "";
    try {
        if (typeof window.ftProgramRoot === "function") root = String(window.ftProgramRoot() || "");
    } catch (eRoot) { root = ""; }
    if (!root) {
        try { root = String(cs.getSystemPath(SystemPath.EXTENSION) || ""); } catch (e2) { root = ""; }
        root = root.replace(/\\/g, "/").replace(/\/+$/, "");
    }
    return root;
}

var g_pickfont = {};
var g_pickLastGroup;
var g_pickLastGroup_element;
// 当前选中的是「字体」还是「整个字体组」：组选择时不显示「移入」栏
var g_pickMode = "font";
// Shift 多选的起点（记 key 而不是元素，列表重绘后仍能定位）
var g_pickAnchor = null;

// 标签拖动排序（标签栏与设置页共用）
var g_dragSort = null;

// 结束 / 取消当前拖动，清理所有临时视觉元素
function dragSortClear() {
    var d = g_dragSort;
    g_dragSort = null;
    if (!d) return;
    $(d.item).removeClass("tag-drag-src");
    $(d.container).removeClass("tag-drag-active");
    if (d.ghost && d.ghost.parentNode) d.ghost.parentNode.removeChild(d.ghost);
    if (d.line && d.line.parentNode) d.line.parentNode.removeChild(d.line);
}

// cfg = { item, container, itemsFn, onCommit(target, before), onTap }
function dragSortBegin(cfg, ev) {
    dragSortClear();
    var rect = null;
    try { rect = cfg.item.getBoundingClientRect(); } catch (eR) { rect = null; }
    var offX = rect ? (ev.clientX - rect.left) : 0;
    var offY = rect ? (ev.clientY - rect.top) : 0;
    g_dragSort = {
        item: cfg.item,
        container: cfg.container,
        itemsFn: cfg.itemsFn,
        onCommit: cfg.onCommit,
        onTap: cfg.onTap || null,
        startX: ev.pageX,
        startY: ev.pageY,
        offsetX: offX,
        offsetY: offY,
        moved: false,
        dropTarget: null,
        dropBefore: false,
        ghost: null,
        line: null,
        ghostW: 0,
        ghostH: 0
    };
}

function dragSortOthers(d) {
    var list = d.itemsFn();
    var out = [];
    for (var i = 0; i < list.length; i++) {
        if (list[i] !== d.item && list[i].parentNode === d.container) out.push(list[i]);
    }
    return out;
}

// 拖动幽灵块：已移到 tags.js

// 幽灵块定位 / 插入指示线：已移到 tags.js
function dragSortMove(e) {
    var d = g_dragSort;
    if (!d) return;

    if (!d.moved) {
        if (Math.abs(e.pageX - d.startX) < 5 && Math.abs(e.pageY - d.startY) < 5) return;
        d.moved = true;
        $(d.item).addClass("tag-drag-src");
        $(d.container).addClass("tag-drag-active");
        dragSortGhost(d, e);
        dragSortLine(d);
    }

    if (d.ghost) dragSortPlaceGhost(d, e);

    // 只在当前分类容器内找目标：拖出分类范围就取消落位
    var items = dragSortOthers(d);
    var best = null;
    var before = false;
    var cr = d.container.getBoundingClientRect();
    var isCard = !!(d.item.classList && d.item.classList.contains("tm_group"));
    var outMargin = isCard ? 12 : 6;
    if (e.clientX < cr.left - outMargin || e.clientX > cr.right + outMargin ||
        e.clientY < cr.top - outMargin || e.clientY > cr.bottom + outMargin) {
        items = [];
    }
    if (items.length) {
        if (isCard) {
            // 大类卡片纵向排序：以目标卡片中线为准，拖动超过 1/2 才切换前后
            for (var ci = 0; ci < items.length; ci++) {
                var rb = items[ci].getBoundingClientRect();
                var cy = rb.top + rb.height / 2;
                if (e.clientY < cy) { best = items[ci]; before = true; break; }
                best = items[ci]; before = false;
            }
        } else {
            // 标签胶囊（可能多行）：先找所在行，再以同行标签中线为准（过半才换位）
            var rows = [], rowOrder = [];
            for (var ri = 0; ri < items.length; ri++) {
                var rc = items[ri].getBoundingClientRect();
                var rcy = rc.top + rc.height / 2;
                var key = null;
                for (var rk = 0; rk < rowOrder.length; rk++) {
                    if (Math.abs(rowOrder[rk] - rcy) <= Math.max(8, rc.height * 0.55)) { key = rk; break; }
                }
                if (key === null) {
                    key = rows.length;
                    rows.push([]);
                    rowOrder.push(rcy);
                }
                rows[key].push(items[ri]);
            }
            var bestRow = 0, bestDy = Infinity;
            for (var rr = 0; rr < rows.length; rr++) {
                var dy = Math.abs(e.clientY - rowOrder[rr]);
                if (dy < bestDy) { bestDy = dy; bestRow = rr; }
            }
            var rowItems = rows[bestRow] || [];
            rowItems.sort(function (a, b) { return a.getBoundingClientRect().left - b.getBoundingClientRect().left; });
            for (var xi = 0; xi < rowItems.length; xi++) {
                var rx = rowItems[xi].getBoundingClientRect();
                var cx = rx.left + rx.width / 2;
                if (e.clientX < cx) { best = rowItems[xi]; before = true; break; }
                best = rowItems[xi]; before = false;
            }
        }
    }
    d.dropTarget = best;
    d.dropBefore = before;

    if (d.line) {
        if (best) {
            var br = best.getBoundingClientRect();
            if (isCard) {
                d.line.style.left = Math.max(0, Math.round(br.left - cr.left)) + "px";
                d.line.style.width = Math.max(20, Math.round(br.width)) + "px";
                d.line.style.height = "2px";
                d.line.style.top = Math.round((before ? br.top - cr.top - 2 : br.bottom - cr.top)) + "px";
            } else {
                var lineLeft = (before ? br.left : br.right) - cr.left - 1;
                d.line.style.left = Math.max(0, Math.round(lineLeft)) + "px";
                d.line.style.top = Math.round(br.top - cr.top + 2) + "px";
                d.line.style.height = Math.max(10, Math.round(br.height - 4)) + "px";
            }
            d.line.style.opacity = "1";
        } else {
            d.line.style.opacity = "0";
        }
    }
}

// 落位 + FLIP 位移动画，让标签平滑滑到新位置
function dragSortCommit() {
    var d = g_dragSort;
    if (!d) return;

    if (!d.moved) {
        var tap = d.onTap;
        dragSortClear();
        if (tap) tap();
        return;
    }

    var target = d.dropTarget;
    var before = d.dropBefore;
    if (!target || target === d.item || !d.onCommit) {
        dragSortClear();
        return;
    }

    var moving = dragSortOthers(d);
    moving.push(d.item);
    var oldRects = [];
    for (var i = 0; i < moving.length; i++) oldRects.push(moving[i].getBoundingClientRect());

    dragSortClear();
    d.onCommit(target, before);

    for (var j = 0; j < moving.length; j++) {
        var el = moving[j];
        if (!el.parentNode) continue;
        var nr = el.getBoundingClientRect();
        var dx = oldRects[j].left - nr.left;
        var dy = oldRects[j].top - nr.top;
        if (!dx && !dy) continue;
        (function (node, mx, my) {
            node.style.transition = "none";
            node.style.transform = "translate(" + mx + "px," + my + "px)";
            window.requestAnimationFrame(function () {
                node.style.transition = "transform .18s cubic-bezier(.22, .61, .36, 1)";
                node.style.transform = "";
                setTimeout(function () {
                    node.style.transition = "";
                    node.style.transform = "";
                }, 240);
            });
        })(el, dx, dy);
    }
}

var g_themeOverride = ""; // ""=auto（跟随 Photoshop）, "light"=浅色, "dark"=深色
var g_groupStates = {};   // groupName -> checked（true 为收起），跨重绘保留组的展开状态
var g_overHeightDirty = false; // 标签栏在隐藏状态下没量到高度，回到主界面时要补量一次

//-------------------------------通用工具------------------------------------

//-------------------------------全局提示卡片------------------------------------
// 整个插件的提示统一为底部居中的小卡片（与 OCR 识别页同款）：
// - 图标统一线框优先：成功 / 普通 fa-check-circle-o、warn fa-exclamation-circle（FA4.7 无线框版）、error fa-times-circle-o
// - 同时只显示一条；新提示出现时直接替换文字 / 图标并重新计时，不重复播入场动画
// - 显示 2 秒（warn / error 3.6 秒）后淡出，220ms 后加 hide 收尾
// - 切换页面时立即清空，避免残留
var g_noticeActive = false;     // 提示正在显示或淡出中（字体检测页用来避让 #fc_clipbar）
var g_noticeTimer = 0;          // 自动关闭计时
var g_noticeEndTimer = 0;       // 淡出后收尾计时
var g_noticeDelayTimer = 0;     // 等「已复制字体」提示条淡出后再淡入提示的延时
var g_fcClipHideTimer = 0;      // 已复制字体提示条淡出后加 hide 的计时

function ftNoticeIcon(type) {
    if (type === "warn") return "fa-exclamation-circle";
    if (type === "error") return "fa-times-circle-o";
    return "fa-check-circle-o";
}

function ftNoticeBar() {
    var $bar = $("#ft_noticebar");
    if ($bar.length === 0) {
        $bar = $(
            '<div class="fc_noticebar hide" id="ft_noticebar">' +
            '<i class="fa fa-check-circle-o"></i>' +
            '<span class="fc_notice_text"></span>' +
            '</div>'
        ).appendTo("body");
    }
    return $bar;
}

// 字体检测页的「已复制字体」提示条（#fc_clipbar）：和普通提示共用底部位置，
// 普通提示显示时先淡出，普通提示消失后再淡入回来，保证同时只出现一条
function fcShowClipBarAnimated() {
    if (!g_fontClip || g_noticeActive) return;
    var $bar = $("#fc_clipbar");
    if (!$bar.length) return;
    if (g_fcClipHideTimer) { clearTimeout(g_fcClipHideTimer); g_fcClipHideTimer = 0; }
    $bar.removeClass("hide");
    if (!$bar.hasClass("show")) {
        $bar.removeClass("show");
        void $bar[0].offsetWidth;   // 重排一次，让淡入动画重新开始
        $bar.addClass("show");
    }
}

function fcHideClipBarAnimated(immediate) {
    var $bar = $("#fc_clipbar");
    if (!$bar.length) return;
    if (immediate) {
        if (g_fcClipHideTimer) { clearTimeout(g_fcClipHideTimer); g_fcClipHideTimer = 0; }
        $bar.removeClass("show").addClass("hide");
        return;
    }
    if ($bar.hasClass("hide")) return;
    // 已经在淡出中：保留原有收尾计时，避免被重复调用不断推迟
    if (!$bar.hasClass("show")) {
        if (!g_fcClipHideTimer) {
            g_fcClipHideTimer = setTimeout(function () {
                g_fcClipHideTimer = 0;
                if (!$bar.hasClass("show")) $bar.addClass("hide");
            }, 220);
        }
        return;
    }
    if (g_fcClipHideTimer) { clearTimeout(g_fcClipHideTimer); g_fcClipHideTimer = 0; }
    $bar.removeClass("show");
    g_fcClipHideTimer = setTimeout(function () {
        g_fcClipHideTimer = 0;
        if (!$bar.hasClass("show")) $bar.addClass("hide");
    }, 220);
}

function ftShowNoticeBarIn() {
    var $bar = ftNoticeBar();
    if (!$bar.length) return;
    $bar.removeClass("hide");
    $bar.removeClass("show");
    void $bar[0].offsetWidth;   // 重排一次，让淡入动画重新开始
    $bar.addClass("show");
}

function ftScheduleNoticeDismiss(type) {
    if (g_noticeTimer) clearTimeout(g_noticeTimer);
    g_noticeTimer = setTimeout(function () {
        g_noticeTimer = 0;
        ftDismissNotice();
    }, type === "error" || type === "warn" ? 3600 : 2000);
}

function ftDismissNotice() {
    var $bar = $("#ft_noticebar");
    if (!$bar.length) { g_noticeActive = false; return; }
    if (g_noticeTimer) { clearTimeout(g_noticeTimer); g_noticeTimer = 0; }
    if (g_noticeEndTimer) { clearTimeout(g_noticeEndTimer); g_noticeEndTimer = 0; }
    $bar.removeClass("show");
    g_noticeEndTimer = setTimeout(function () {
        g_noticeEndTimer = 0;
        $bar.addClass("hide");
        g_noticeActive = false;
        // 提示消失后，若还有已复制的字体，再把「已复制字体」提示条淡入回来
        if (g_fontClip) fcShowClipBarAnimated();
    }, 220);
}

function ftHideNoticeNow() {
    if (g_noticeTimer) { clearTimeout(g_noticeTimer); g_noticeTimer = 0; }
    if (g_noticeEndTimer) { clearTimeout(g_noticeEndTimer); g_noticeEndTimer = 0; }
    if (g_noticeDelayTimer) { clearTimeout(g_noticeDelayTimer); g_noticeDelayTimer = 0; }
    var $bar = $("#ft_noticebar");
    if ($bar.length) $bar.removeClass("show warn error").addClass("hide");
    g_noticeActive = false;
    if (g_fontClip) fcShowClipBarAnimated();
}

// 计算底部提示卡片应抬多高：避开当前页面底部的固定按钮栏 / 选择操作栏，避免遮挡按钮
function ftNoticeBottomOffset() {
    var page = (typeof currentAppPage === "function") ? currentAppPage() : "";
    var vh = window.innerHeight || $(window).height() || 0;
    if (!(vh > 0)) return 0;
    var top = vh;
    function avoid(sel) {
        var el = document.querySelector(sel);
        if (!el) return;
        var cs = window.getComputedStyle(el);
        if (!cs || cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) === 0) return;
        var r = el.getBoundingClientRect();
        if (!(r.width > 0) || !(r.height > 0)) return;
        // 只考虑贴近面板底部的控件，避免把普通内容算进去
        if (r.bottom < vh - 80 || r.top < vh * 0.5) return;
        if (r.top < top) top = r.top;
    }
    if (page === "main") {
        avoid(".page1 .foot");
        if (document.body.classList.contains("picking")) avoid(".page1 .editmod");
    } else if (page === "ocr") {
        avoid(".page5 .ocr_doc_foot");
    } else if (page === "repair") {
        avoid(".page6 .repair_status");
    }
    if (top >= vh) return 0;
    return Math.max(16, Math.round(vh - top + 10));
}

// 提示正在显示时页面底部布局变化（如开始选择字体出现操作栏、窗口缩放）→ 实时重算高度
function ftRefreshNoticeBottom() {
    var $bar = $("#ft_noticebar");
    if (!$bar.length || !$bar.hasClass("show") || $bar.hasClass("notice-center")) return;
    var off = ftNoticeBottomOffset();
    $bar.css("bottom", off > 0 ? off + "px" : "");
}

$(window).on("resize", function () { ftRefreshNoticeBottom(); });

// 全局唯一提示入口：text 提示文字，type 为 "" / "warn" / "error"；center=true 时在面板上下左右居中显示
// isHtml=true 时 text 作为 HTML 渲染（调用方需自行转义用户内容，用于局部加粗等）
function showFtNotice(text, type, center, sticky, isHtml) {
    var $bar = ftNoticeBar();
    if (!$bar.length) return;
    if (g_noticeTimer) { clearTimeout(g_noticeTimer); g_noticeTimer = 0; }
    if (g_noticeEndTimer) { clearTimeout(g_noticeEndTimer); g_noticeEndTimer = 0; }
    if (g_noticeDelayTimer) { clearTimeout(g_noticeDelayTimer); g_noticeDelayTimer = 0; }

    if (center) {
        $bar.addClass("notice-center").css("bottom", "");
    } else {
        $bar.removeClass("notice-center");
        var bottomOff = ftNoticeBottomOffset();
        $bar.css("bottom", bottomOff > 0 ? bottomOff + "px" : "");
    }
    $bar.removeClass("hide warn error").addClass(type || "");
    $bar.children(".fa").attr("class", "fa " + ftNoticeIcon(type));
    $bar.find(".fc_notice_text")[isHtml ? "html" : "text"](String(text || ""));

    g_noticeActive = true;
    // 已经在显示中：直接换文字并重新计时，不重复播入场动画（与 OCR 识别页一致）
    if ($bar.hasClass("show")) {
        if (!sticky) ftScheduleNoticeDismiss(type);
        return;
    }

    // 字体检测页：若「已复制字体」提示条正在显示，先让它淡出，再淡入普通提示
    var page = (typeof currentAppPage === "function") ? currentAppPage() : "";
    var $clip = $("#fc_clipbar");
    var clipVisible = page === "fontcheck" && $clip.length > 0 && !$clip.hasClass("hide") && $clip.hasClass("show");
    if (clipVisible) {
        fcHideClipBarAnimated(false);
        // 等「已复制字体」提示条淡出一点，再淡入新提示，过渡更自然
        g_noticeDelayTimer = setTimeout(function () {
            g_noticeDelayTimer = 0;
            ftShowNoticeBarIn();
            if (!sticky) ftScheduleNoticeDismiss(type);
        }, 140);
    } else {
        ftShowNoticeBarIn();
        if (!sticky) ftScheduleNoticeDismiss(type);
    }
}

// 非阻塞提示条，替代原来会阻塞 Photoshop 的 alert（所有页面统一走底部提示卡片）
function showToast(text, type, sticky) {
    showFtNotice(text, type, false, sticky);
}

// 带简单 HTML（如局部加粗）的提示条：html 需由调用方转义用户输入
function showToastHtml(html, type, sticky) {
    showFtNotice(html, type, false, sticky, true);
}

// 关键前置条件提示（无文字图层 / 无可筛选字体等）：统一为警告样式
function showNotice(title) {
    showFtNotice(title, "warn");
}

// 复制文本到剪贴板（CEP 里 navigator.clipboard 不一定可用，用临时 textarea 兜底）
function copyTextToClipboard(text) {
    try {
        var ta = document.createElement("textarea");
        ta.value = String(text);
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        ta.style.top = "0";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        var ok = false;
        try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
        document.body.removeChild(ta);
        return ok;
    }
    catch (e) {
        return false;
    }
}

// 不再覆盖全局 alert：各调用点统一用 showToast(text, "error" / "warn")，
// 既能带上错误级别，也避免遮蔽浏览器内置函数。

// 是否正处于输入法（IME）组合中。
// 组合期间不能阻止按键默认行为、不能重设 input.value，否则会打断组合、表现为「打不出字」。
function isImeComposing(e) {
    if (window.inputCPLock) return true;
    var oe = (e && e.originalEvent) ? e.originalEvent : e;
    if (!oe) return false;
    if (oe.isComposing) return true;
    // 229 = 按键被输入法接管（Chrome / CEP 里判断 IME 组合最可靠的信号）
    if (oe.keyCode === 229 || oe.which === 229) return true;
    return false;
}

// 安全转义传入 evalScript 的字符串参数：防止单引号、反斜杠等破坏 JS 字符串
function safeEvalArg(str) {
    if (str === undefined || str === null) return "";
    // 这些值会被拼进 ExtendScript 的字符串字面量：除引号与反斜杠外，
    // 双引号、行分隔符也要转义，否则某些字体名会直接破坏表达式
    return String(str)
        .replace(/\\/g, "\\\\")
        .replace(/'/g, "\\'")
        .replace(/"/g, '\\"')
        .replace(/\n/g, "\\n")
        .replace(/\r/g, "\\r")
        .replace(/\u2028/g, "\\u2028")
        .replace(/\u2029/g, "\\u2029");
}

// 转义正则元字符，避免用户输入的 "(" "*" 等让 new RegExp 抛异常
function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// 把输入框里的标签文本切成数组：支持中英文逗号、顿号，自动去空格与空项
// 取字体真正用于筛选的标签（空标签视为 "无"，但绝不修改字体本身的数据）
// 大多数字体标签本来就没有空项：直接返回原数组，避免筛选时给每个字体都新建数组
function effectiveTags(tags) {
    if (tags && tags.length) {
        var clean = true;
        for (var i = 0; i < tags.length; i++) {
            var t = tags[i];
            if (t === "" || t === null || t === undefined) { clean = false; break; }
        }
        if (clean) return tags;
        var result = [];
        for (var j = 0; j < tags.length; j++) {
            var tj = tags[j];
            if (tj !== "" && tj !== null && tj !== undefined) result.push(tj);
        }
        return result.length ? result : ["无"];
    }
    return ["无"];
}

// 用于 style="font-family: ..." 的字体名：去掉引号/反斜杠，
// 以及会跳出当前 CSS 声明的 ; { }，避免异常字体名破坏整条 style
function stripCssQuotes(s) {
    return String(s === undefined || s === null ? "" : s)
        .replace(/["'\\]/g, "")
        .replace(/[;{}]/g, "");
}

// 字体渲染辅助：每个字体文件使用独立的 @font-face 别名（用相对路径+样式做 key，避免同名
// 字体文件/可变字体实例/副本互相覆盖，导致错用字体）；并按字体自身字重/斜体声明描述符与行内样式。
var g_ftFaceAliasCache = Object.create(null);
var g_ftFaceAliasOwner = Object.create(null);
function ftFontFaceKey(font) {
    if (!font) return "";
    // 扫描记录（rec.file / relPath）与列表字体对象（font._file）都必须得到同一个 key：
    // 统一取文件名（basename）+ PostScript 名 + 样式，避免改名/分组后别名对不上导致字体加载失败。
    var raw = String(font.file || font._file || font.relPath || font.filePath || "").replace(/\\/g, "/");
    var slash = raw.lastIndexOf("/");
    var file = (slash >= 0 ? raw.substring(slash + 1) : raw).toLowerCase();
    var ps = String(font.postScriptName || "").toLowerCase();
    var name = String(font.name || "").toLowerCase();
    var style = String(font.style || "").toLowerCase();
    if (file) return "file:" + file + "|ps:" + ps + "|st:" + style;
    return "meta:" + (ps || name) + "|" + style;
}
function ftFontFaceAlias(font) {
    var key = ftFontFaceKey(font);
    if (!key) return "";
    var hit = g_ftFaceAliasCache[key];
    if (hit) return hit;
    var h = 2166136261;
    for (var i = 0; i < key.length; i++) {
        h ^= key.charCodeAt(i);
        h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    var base = "FTF" + ("0000000" + h.toString(36)).slice(-7);
    var alias = base;
    var n = 2;
    while (g_ftFaceAliasOwner[alias] && g_ftFaceAliasOwner[alias] !== key) {
        alias = base + "_" + n;
        n++;
    }
    g_ftFaceAliasOwner[alias] = key;
    g_ftFaceAliasCache[key] = alias;
    return alias;
}
function ftFontWeightOf(font) {
    if (!font) return 400;
    var numW = Number(font.weight) || 0;
    if (numW > 0) return Math.max(1, Math.min(1000, Math.round(numW)));
    var txt = [font.style, font.name, font.family].join(" ").toLowerCase();
    if (/(^|[^a-z])(extra|ultra)[\s\-_]?light([^a-z]|$)/.test(txt)) return 200;
    if (/(^|[^a-z])thin([^a-z]|$)/.test(txt)) return 100;
    if (/(^|[^a-z])(semi|demi)[\s\-_]?bold([^a-z]|$)/.test(txt)) return 600;
    if (/(^|[^a-z])(extra|ultra)[\s\-_]?bold([^a-z]|$)/.test(txt)) return 800;
    if (/(^|[^a-z])(black|heavy)([^a-z]|$)/.test(txt)) return 900;
    if (/(^|[^a-z])light([^a-z]|$)/.test(txt)) return 300;
    if (/(^|[^a-z])medium([^a-z]|$)/.test(txt)) return 500;
    if (/(^|[^a-z])bold([^a-z]|$)/.test(txt)) return 700;
    // 华康等字体以 W3 / W5 / W7 / W8 / W9 / W12 / W14 标记字重
    var m = txt.match(/w(\d{1,2})(?!\d)/);
    if (m) {
        var n = parseInt(m[1], 10);
        if (n >= 1 && n <= 9) return n * 100;
        if (n >= 10 && n <= 14) return 900;
    }
    return 400;
}
function ftFontStyleOf(font) {
    var txt = [font && font.style, font && font.name, font && font.postScriptName].join(" ").toLowerCase();
    return /(^|[^a-z])(italic|oblique)([^a-z]|$)/.test(txt) ? "italic" : "normal";
}
function ftFontCssFamily(font, aliasOpt) {
    if (!font) return "sans-serif";
    // 只使用「本字体文件专属 @font-face 别名 + 系统通用 sans-serif」：
    // 不再把字体名/字族/PS 名放进 fallback，避免别名未注入或加载失败时
    // 浏览器匹配到系统里同名字族但字重/设计不同的字体（错用字体）。
    var alias = aliasOpt || ftFontFaceAlias(font);
    if (!alias) return "sans-serif";
    return "'" + alias + "', sans-serif";
}
function ftFontInlineCss(font, aliasOpt) {
    return "font-family: " + ftFontCssFamily(font, aliasOpt) +
        "; font-weight: " + ftFontWeightOf(font) +
        "; font-style: " + ftFontStyleOf(font) + ";";
}

// 收藏星标：实心星=已收藏，空心星=未收藏
function setStarState($icon, faved) {
    if (!$icon || !$icon.length) return;
    if (faved) {
        $icon.addClass("faved fa-star").removeClass("fa-star-o");
    } else {
        $icon.removeClass("faved fa-star").addClass("fa-star-o");
    }
}

// 标签复选框/名称通过 id 直接查找：标签文本里可能含有 . # 空格 等 CSS 选择器关键字
function getTagCheckbox(bar, tag) {
    return document.getElementById("ctag_" + bar + "_" + tag);
}

function getTagLabel(bar, tag) {
    return document.getElementById("ltag_" + bar + "_" + tag);
}

//-------------------------------设置持久化------------------------------------

var g_settings = {
    theme: "",
    fontSize: 18,
    viewMode: 2,
    previewText: "",
    // 标签筛选栏是否隐藏（持久化：重启面板后保持上次的显隐状态）
    tagsFilterHidden: false,
    // 筛选栏拆分隐藏 / 字体组拆开显示（右键筛选栏按钮设置）
    filterBarHideFunc: false,
    filterBarHideFav: false,
    flattenFontGroups: false,
    // 界面文字的简繁显示："auto" = 跟随宿主界面语言，"sc" = 简体，"tc" = 繁体（台湾用语）
    uiLang: "auto",
    // 字体列表名称是否改用界面字体显示（false = 保持字体本身效果；预览模式不受影响）
    fontNameUiFont: true,
    // 标记：列表名称字体新默认（界面字体）已生效过（老设置里存的旧默认「字体本身」忽略一次，之后用户选择照常保存）
    fontNameUiDefaultV2: true,
    // 用户手动添加、可以随时把字体移进去的自定义标签
    // 标签大类：语言 / 厂商 / 自定义 / 用户新建的大类（name 可改，field 决定存在字体的哪个字段上）
    tagGroups: [],
    // 标签数据结构版本：2 = 按大类分开存储（旧版 1 = 功能标签在 tags_lang / Fonts.json 扁平 tags）
    tagSchemaVersion: 1,
    // 主界面标签大类是否已展开（超出设定数量时点顶部「更多」展开，状态会记住）
    tagBarsExpanded: false,
    // 是否在主界面顶部显示「更多」图标按钮
    tagMoreEnabled: true,
    // 主界面直接显示几个标签大类，超过这个数量就收进「更多」（不含收藏栏）
    tagMoreLimit: 3,
    // 是否已经完成「功能栏手动维护」的首次清理（清掉旧版自动生成的语言等标签）
    funcBarCleaned: false,
    // 是否已经完成一次「从字体文件自动识别语言 / 厂商」的首次填充
    autoTagLangVendorDone: false,
    // OCR 生成图层字体：OCR 识别文字生成文字图层时使用的字体（postScriptName；空字符串 = 自动：优先当前选中的字体）
    ocrGenerateFont: "",
    ocrGenerateFontLast: "",   // 上次 OCR 生成文字实际用到的字体 PostScript 名（「自动」时优先用它）
    // 自定义字体显示名称：按 PostScript 名（小写）记录，重命名后随设置备份/恢复
    fontDisplayNames: {},
    // 修补参数（修补页面板可调）：上下文 / 膨胀 / 羽化 / 推理最大边 / 推理设备 auto|cpu|gpu
    repairParams: { ctx: 448, dilate: 2, feather: 1, maxSide: 1536, device: "auto" },
    // 面板尺寸记忆：上次关闭时的面板宽高（下次打开时尝试恢复）
    panelSize: null
};
var g_settingsSaveTimer = null;
// 恢复默认中：面板重载前 beforeunload 里的 saveSettingsNow 不能再把旧设置写回去
var g_settingsResetPending = false;

// 插件根目录：<extensions>/漫嵌（CEP 扩展目录；新结构里程序在 Extension/ 子目录）
function getPluginRootDir() {
    var root = "";
    try { root = String(cs.getSystemPath(SystemPath.EXTENSION) || ""); } catch (e1) { root = ""; }
    root = root.replace(/\\/g, "/").replace(/\/+$/, "");
    if (!root) {
        try { root = String(ftProgramBaseDir() || ""); } catch (e2) { root = ""; }
        if (/\/Extension$/i.test(root)) root = root.replace(/\/Extension$/i, "");
    }
    return root;
}

// 插件运行数据（设置 / fontages.json / 服务日志 / 修补临时图等）统一放在插件目录内：
// <extensions>/漫嵌/data，不再写到 %APPDATA%/fonttags（或旧版 fontags）
function getConfigDir() {
    var root = getPluginRootDir();
    if (root) return root + "/data";
    try { return String(ftProgramBaseDir() || "").replace(/\\/g, "/").replace(/\/+$/, "") + "/data"; } catch (e) { }
    return "";
}

// 「强制重新扫描」标记：存在该文件时，下次面板启动会丢掉 fontages.json，完全按 PS 重新扫描
function forceRescanFlagPath() {
    return getConfigDir() + "/.rescan";
}

function forceRescanRequested() {
    try {
        if (!window.cep || !window.cep.fs) return false;
        var r = window.cep.fs.readFile(forceRescanFlagPath());
        return !!(r && r.err === 0);
    } catch (e) {
        return false;
    }
}

function clearForceRescan() {
    try {
        if (window.cep && window.cep.fs) window.cep.fs.deleteFile(forceRescanFlagPath());
    } catch (e) { }
}

// 旧版本把配置放在 nullice.psex 里。这个目录已经废弃：只搬一次，之后即使删掉
// fontags/fontages.json 也不会再把旧数据搬回来（否则「重新导入系统字体」会被旧数据覆盖）
function getLegacyConfigDir() {
    return cs.getSystemPath(SystemPath.USER_DATA) + "/nullice.psex";
}

function migrateLegacyConfig() {
    try {
        if (!window.cep || !window.cep.fs) return;
        var newDir = getConfigDir();
        var marker = newDir + "/.migrated";

        // 已经迁移过（或者新目录本来就有数据）→ 什么都不做
        var mark = window.cep.fs.readFile(marker);
        if (mark && mark.err === 0) return;
        var probe = window.cep.fs.readFile(newDir + "/fontages.json");
        if (probe && probe.err === 0) { writeMarker(); return; }
        var probeSet = window.cep.fs.readFile(newDir + "/settings.json");
        if (probeSet && probeSet.err === 0) { writeMarker(); return; }

        // 旧数据目录（只读取搬走，不在旧位置创建任何东西）
        var userData = cs.getSystemPath(SystemPath.USER_DATA);
        var oldDirs = [getLegacyConfigDir(), userData + "/fonttags", userData + "/fontags"];
        var names = ["fontages.json", "settings.json", "font-install-cache.json"];
        var copied = 0;
        for (var di = 0; di < oldDirs.length; di++) {
            var oldDir = String(oldDirs[di] || "").replace(/\\/g, "/").replace(/\/+$/, "");
            if (!oldDir || oldDir === newDir) continue;
            for (var ni = 0; ni < names.length; ni++) {
                var nm = names[ni];
                var r = window.cep.fs.readFile(oldDir + "/" + nm);
                if (!r || r.err !== 0) continue;
                var exists = window.cep.fs.readFile(newDir + "/" + nm);
                if (exists && exists.err === 0) continue;
                mkdirp(newDir);
                window.cep.fs.writeFile(newDir + "/" + nm, r.data);
                copied++;
            }
        }
        if (copied > 0) ftDebug("[漫嵌] 已把旧数据迁移到插件目录 data（" + copied + " 个文件）");
        writeMarker();

        function writeMarker() {
            mkdirp(newDir);
            try { window.cep.fs.writeFile(marker, "1"); } catch (e) { }
        }
    }
    catch (e) {
        ftDebug("迁移旧配置失败：" + e);
    }
}

// cep.fs.makedir 只能建一层，这里逐级创建
function mkdirp(dir) {
    if (!dir) return;
    var parts = String(dir).replace(/\\/g, "/").split("/");
    var cur = "";
    for (var i = 0; i < parts.length; i++) {
        var p = parts[i];
        if (!p) { if (i === 0) cur = ""; continue; }
        cur = cur ? (cur + "/" + p) : p;
        if (p.indexOf(":") !== -1 && cur.indexOf(":") === cur.length - 1) continue;   // 盘符
        try { window.cep.fs.makedir(cur); } catch (e) { }
    }
}

function getSettingsPath() {
    return getConfigDir() + "/settings.json";
}

function loadSettings() {
    try {
        var res = window.cep.fs.readFile(getSettingsPath());
        if (res.err !== 0 || !res.data) return;
        var s = JSON.parse(res.data);
        if (!s || typeof s !== "object") return;

        if (s.theme === "light" || s.theme === "dark" || s.theme === "") g_settings.theme = s.theme;
        if (typeof s.fontSize === "number") g_settings.fontSize = Math.max(8, Math.min(70, Math.round(s.fontSize)));
        // 旧版「名」视图已移除：viewMode 1 自动并入「名称」视图（2）
        if (s.viewMode === 1) g_settings.viewMode = 2;
        else if (s.viewMode === 2 || s.viewMode === 3) g_settings.viewMode = s.viewMode;
        // 预览文字不再保留上次内容：每次启动/切到预览视图都回到默认「预览文字」
        if (typeof s.tagsFilterHidden === "boolean") g_settings.tagsFilterHidden = s.tagsFilterHidden;
        if (typeof s.filterBarHideFunc === "boolean") g_settings.filterBarHideFunc = s.filterBarHideFunc;
        if (typeof s.filterBarHideFav === "boolean") g_settings.filterBarHideFav = s.filterBarHideFav;
        if (typeof s.flattenFontGroups === "boolean") g_settings.flattenFontGroups = s.flattenFontGroups;
        if (s.uiLang === "auto" || s.uiLang === "sc" || s.uiLang === "tc") g_settings.uiLang = s.uiLang;
        // 列表名称字体：新默认「界面字体」；老设置文件里存的旧默认忽略一次，之后用户的选择照常保存
        if (s.fontNameUiDefaultV2 === true && typeof s.fontNameUiFont === "boolean") {
            g_settings.fontNameUiFont = s.fontNameUiFont;
        } else {
            g_settings.fontNameUiFont = true;
        }
        if (typeof s.tagBarsExpanded === "boolean") g_settings.tagBarsExpanded = s.tagBarsExpanded;
        if (typeof s.tagMoreEnabled === "boolean") g_settings.tagMoreEnabled = s.tagMoreEnabled;
        if (typeof s.tagMoreLimit === "number" && isFinite(s.tagMoreLimit)) {
            g_settings.tagMoreLimit = Math.max(1, Math.min(20, Math.round(s.tagMoreLimit)));
        }
        if (typeof s.funcBarCleaned === "boolean") g_settings.funcBarCleaned = s.funcBarCleaned;
        if (typeof s.autoTagLangVendorDone === "boolean") g_settings.autoTagLangVendorDone = s.autoTagLangVendorDone;
        g_settings.tagSchemaVersion = (Number(s.tagSchemaVersion) >= 2) ? 2 : 1;
        if (typeof s.ocrGenerateFont === "string") g_settings.ocrGenerateFont = s.ocrGenerateFont;
        if (typeof s.ocrGenerateFontLast === "string") g_settings.ocrGenerateFontLast = s.ocrGenerateFontLast;
        if (s.fontDisplayNames && typeof s.fontDisplayNames === "object") {
            var fdn = {};
            for (var fdnk in s.fontDisplayNames) {
                if (!Object.prototype.hasOwnProperty.call(s.fontDisplayNames, fdnk)) continue;
                var fdnv = s.fontDisplayNames[fdnk];
                if (typeof fdnv === "string" && fdnv) fdn[String(fdnk).toLowerCase()] = fdnv;
            }
            g_settings.fontDisplayNames = fdn;
        }
        // 面板尺寸：只接受合法数值
        if (s.panelSize && typeof s.panelSize === "object") {
            var pw = Number(s.panelSize.w), ph = Number(s.panelSize.h);
            if (isFinite(pw) && isFinite(ph) && pw >= 200 && ph >= 300 && pw <= 9000 && ph <= 9000) {
                g_settings.panelSize = { w: Math.round(pw), h: Math.round(ph) };
            }
        }
        // 修补参数：逐项夹紧到合法范围，非法值回退默认
        if (s.repairParams && typeof s.repairParams === "object") {
            var rp0 = s.repairParams;
            var rpD = g_settings.repairParams;
            var _rpNum = function (v, lo, hi, dft) {
                var n = Number(v);
                if (!isFinite(n)) return dft;
                return Math.max(lo, Math.min(hi, n));
            };
            rpD.ctx = Math.round(_rpNum(rp0.ctx, 0, 1024, 448));
            rpD.dilate = Math.round(_rpNum(rp0.dilate, 0, 8, 2));
            rpD.feather = Math.round(_rpNum(rp0.feather, 0, 4, 1) * 2) / 2;
            rpD.maxSide = Math.round(_rpNum(rp0.maxSide, 128, 4096, 1536));
            rpD.device = (rp0.device === "cpu" || rp0.device === "gpu") ? rp0.device : "auto";
        }
        // 标签大类：新格式直接用 tagGroups；旧格式迁移直接从原始设置对象 s 读取
        g_settings.tagGroups = readTagGroupsFromSettings(s);
        g_tagGroupsInitialized = true;
        // 老版本用 tagNames 给「自定义」改过名，迁移成大类的名字（语言已改为新默认）
        if (s.tagNames && typeof s.tagNames === "object") {
            var legacyUs = $.trim(s.tagNames.user || "");
            var usG = findTagGroupIn(g_settings.tagGroups, "us");
            if (legacyUs && legacyUs !== "自定义" && legacyUs !== "功能" && usG) usG.name = legacyUs;
        }

        g_themeOverride = g_settings.theme;
        g_fsize = g_settings.fontSize;
        g_vmod = g_settings.viewMode;
    }
    catch (e) {
        ftDebug("读取设置失败：" + e);
    }
}

// 原子写文件：先写 <path>.tmp 再 rename 覆盖目标（同盘 rename 是原子操作），
// 避免写到一半崩溃/断电把 settings.json、Fonts.json 写坏。CEP 带 Node 时用 fs；否则退回 cep.fs.writeFile。
function ftWriteFileAtomic(filePath, data) {
    try {
        if (typeof require === "function") {
            var fs = require("fs");
            if (fs && typeof fs.writeFileSync === "function" && typeof fs.renameSync === "function") {
                var tmp = filePath + ".tmp";
                fs.writeFileSync(tmp, data, "utf8");
                try {
                    fs.renameSync(tmp, filePath);
                } catch (eRename) {
                    // 极端情况（目标被占用）rename 失败：退回直接覆盖，至少不丢数据
                    try { fs.writeFileSync(filePath, data, "utf8"); } catch (eW) { }
                    try { fs.unlinkSync(tmp); } catch (eU) { }
                }
                return { err: 0 };
            }
        }
    } catch (e) { }
    try { return window.cep.fs.writeFile(filePath, data); } catch (e2) { return { err: 1 }; }
}

function saveSettingsNow() {
    if (g_settingsResetPending) return;
    if (g_settingsSaveTimer) {
        clearTimeout(g_settingsSaveTimer);
        g_settingsSaveTimer = null;
    }
    try {
        var dir = getConfigDir();
        window.cep.fs.makedir(dir);
        ftWriteFileAtomic(getSettingsPath(), JSON.stringify(g_settings));
    }
    catch (e) {
        ftDebug("保存设置失败：" + e);
    }
}

function saveSettings() {
    if (g_settingsSaveTimer) clearTimeout(g_settingsSaveTimer);
    g_settingsSaveTimer = setTimeout(saveSettingsNow, 300);
}


//------------------------------Fontages------------------------------------
var Fontages = function () {
    this.length = 0;

    this.font =
    {
        name: "",
        family: "",
        postScriptName: "",
        style: "",

        firstName: "",
        tags_lang: [],       //语言
        tags_vendor: [],     //厂商
        tags_user: [],       //用户自定义
        tags_favorite: false, //收藏

        _visiable: false,
        _id: 0,
        _type: "Font"
    };
    this.list = [];
    // ID→字体引用索引，加速 O(1) 查找，替代原来的 O(n) 全扫描
    this._byId = {};
    // PostScript 名→字体引用索引：扫描新增 / 清理无效字体原本是 O(n²)
    this._byPS = Object.create(null);
    // 索引是否已建立：index()/findByPSName() 每次都用它判断，避免 Object.keys 全表扫描
    this._indexBuilt = false;
};

// 重建索引（在数据结构变更后调用）：一次遍历同时建 ID 与 PostScript 名两张表
Fontages.prototype._rebuildIndex = function () {
    var byId = {};
    var byPS = Object.create(null);
    function scan(list) {
        for (var i = 0; i < list.length; i++) {
            var it = list[i];
            if (!it) continue;
            if (it._type === "font") {
                if (it._id !== undefined) byId[it._id] = it;
                var ps = String(it.postScriptName === undefined || it.postScriptName === null
                    ? "" : it.postScriptName);
                // 保留第一个匹配，与原来线性扫描的返回顺序一致
                if (ps && !byPS[ps]) byPS[ps] = it;
            } else if (it._type === "group") {
                scan(it.fonts || []);
            }
        }
    }
    scan(this.list);
    this._byId = byId;
    this._byPS = byPS;
    this._indexBuilt = true;
};

Fontages.prototype.getNewId = function () {
    this._rebuildIndex();
    var t_id = this.length;
    while (this._byId[t_id] !== undefined) {
        t_id++;
    }
    return t_id;
}

Fontages.prototype.add = function (name, family, postScriptName, style, id) {
    var font =
    {
        name: name,
        family: family,
        postScriptName: postScriptName,
        style: style,

        firstname: "",
        tags_lang: [],    //语言（新字体默认无标签）
        tags_vendor: [],  //厂商
        tags_user: [],       //用户自定义
        tags_favorite: false, //收藏

        _visiable: true,
        _id: id,
        _type: "font"
    };

    this._byId[id] = font;
    var psKey = String(postScriptName === undefined || postScriptName === null ? "" : postScriptName);
    if (psKey && !this._byPS[psKey]) this._byPS[psKey] = font;
    this._indexBuilt = true;
    this.list[this.list.length] = font;
};

Fontages.prototype.index = function (id, indexmod) {
    // 优先使用 O(1) 索引查找
    if (!this._indexBuilt) this._rebuildIndex();
    var font = this._byId[id];
    if (font === undefined) return undefined;
    if (indexmod) {
        // 需要返回位置信息时，回退到扫描方式
        var nowGroup = -1;
        return scanByFontId(this.list, id);
    }
    return font;

    function scanByFontId(list, id) {
        for (var i = 0; i < list.length; i++) {
            if (list[i]._type == "font") {
                if (list[i]._id == id) {
                    return { font: i, group: nowGroup };
                }
            }
            else if (list[i]._type == "group") {
                nowGroup = i;
                var result = scanByFontId(list[i].fonts, id);
                nowGroup = -1;
                if (result != undefined) {
                    return result;
                }
            }
        }
    }
}
Fontages.prototype.findByPSName = function (PSName) {
    if (PSName === undefined || PSName === null) return undefined;
    // 外部直接改过 list 时索引可能还没建，补建一次；正常路径全程 O(1)
    if (!this._indexBuilt) this._rebuildIndex();
    return this._byPS[String(PSName)];
}

Fontages.prototype.restVisiable = function () {
    _restVisiable_0(this.list);

    function _restVisiable_0(list) {
        for (var i = 0; i < list.length; i++) {
            if (list[i]._type == "font") {
                list[i]._visiable = true;
            }
            else if (list[i]._type == "group") {
                _restVisiable_0(list[i].fonts);
            }
        }
    }
};

Fontages.prototype.createGroup = function (name, pos) {
    // 同名组已存在时直接复用，避免出现两个名字一样的组
    var exist = this.findGroupIndex(name);
    if (exist !== -1) return exist;

    var fontGroup =
    {
        groupName: name,
        fonts: [],
        _type: "group"
    };
    if (pos == undefined) {
        this.list[this.list.length] = fontGroup;
        return (this.list.length - 1);
    }
    else {
        this.list.splice(pos, 0, fontGroup);
        return (pos);
    }

};


Fontages.prototype.dismissEmptyGroup = function (onlyNames) {
    for (var i = 0; i < this.list.length; i++) {
        if (this.list[i]._type == "group") {
            if (this.list[i].fonts.length <= 0) {
                // 传入了名字列表时，只删除这些组（保留用户手动创建的空组）
                if (onlyNames && onlyNames.indexOf(this.list[i].groupName) === -1) continue;
                this.list.splice(i, 1);
                i--;
            }
        }

    }
}

// 合并同名字体组：保留第一个，把后出现的同名组里的字体并进来
// （扫描新增字体、旧数据都可能产生两个同名的组，这里统一自愈）
Fontages.prototype.mergeSameNameGroups = function () {
    var first = {};
    var removed = 0;

    for (var i = 0; i < this.list.length; i++) {
        var item = this.list[i];
        if (!item || item._type !== "group") continue;

        var name = item.groupName;
        if (!first.hasOwnProperty(name)) {
            first[name] = item;
            continue;
        }

        var target = first[name];
        var fonts = item.fonts || [];
        for (var j = 0; j < fonts.length; j++) {
            var f = fonts[j];
            var exists = false;
            for (var k = 0; k < target.fonts.length; k++) {
                if (f.postScriptName && target.fonts[k].postScriptName === f.postScriptName) {
                    exists = true;
                    break;
                }
            }
            if (!exists) target.fonts.push(f);
        }

        this.list.splice(i, 1);
        i--;
        removed++;
    }

    if (removed) this._rebuildIndex();
    return removed;
}

Fontages.prototype.removeFontFromGroup = function (fid, insertOffset) {

    var o = this.index(fid, true);
    if (o != undefined) {
        if (o.group >= 0) {
            var font = copyFont(this.index(fid));
            font._type = "font";
            this.list[o.group].fonts.splice(o.font, 1);
            this.list.splice(o.group + 1 + (insertOffset || 0), 0, font);
            this._byId[font._id] = font;
        }
    }
    else {
        //ftDebug("Index 未找到");
    }
}

Fontages.prototype.findGroupIndex = function (name) {
    for (var i = 0; i < this.list.length; i++) {
        if (this.list[i]._type == "group" && this.list[i].groupName === name) {
            return i;
        }
    }
    return -1;
}

Fontages.prototype.removeUnableFonts = function (o) {

    // 宿主返回的结构是 { list: [...], length: N }；以前直接按 o.length 循环取 o.list[i]，
    // 一旦两者对不上（或 length 缺失）就会读出 undefined 并报错，这里统一用 list 本身来循环
    var src = (o && o.list) ? o.list : [];
    var Temp_fontages = new Fontages();

    for (var i = 0; i < src.length; i++) {
        var it = src[i];
        if (!it) continue;
        var nm = it.name || it.family || it.postScriptName || "";
        if (!nm) continue;
        var psName = it.postScriptName || it.name || it.family || "";
        Temp_fontages.length++;
        Temp_fontages.add(it.name || nm, it.family || nm, psName, it.style || "", i);
    }

    // 这是实例方法，必须操作 this；以前写死全局 fontages，
    // 对任何其它 Fontages 实例调用都会改错对象
    var removedCount = _removeuf(this.list);
    if (removedCount > 0) {
        this.length = Math.max(0, this.length - removedCount);
        this._rebuildIndex();
    }
    function _removeuf(list) {
        var removed = 0;
        for (var i = 0; i < list.length; i++) {
            if (list[i]._type == "font") {

                if (Temp_fontages.findByPSName(list[i].postScriptName) === undefined) {
                    ftDebug("remve unable font:" + list[i].name);
                    list.splice(i, 1);
                    i--;
                    removed++;
                }
            }
            else if (list[i]._type == "group") {
                removed += _removeuf(list[i].fonts);
            }
        }
        return removed;
    }
}

Fontages.prototype.moveFontToGroup = function (fid, group) {

    var o = this.index(fid, true);
    if (o != undefined) {
        if (o.group >= 0) {
            if (o.group != group) {
                var font = copyFont(this.index(fid));
                this.list[o.group].fonts.splice(o.font, 1);
                this.list[group].fonts.push(font);
                this._byId[font._id] = font;
            }
        }
        else {
            var font = copyFont(this.index(fid));

            this.list[group].fonts.push(font);
            this.list.splice(o.font, 1);
            this._byId[font._id] = font;

            if (o.font < group) {
                return -1;
            }
        }
    }
    else {
        //ftDebug("Index 未找到");
    }
}


//----------------------------------------------------fromJSX


// JSX 文件指纹（mtime + 大小）：文件没变且本面板会话已经加载过最新版本时，直接调用宿主函数，
// 不再每次重新 $.evalFile 解析 170KB 的 jsx_main.jsx（面板启动时的 loadJSX 仍会加载一次）。
var g_jsxFreshSig = "";
var g_jsxFreshReady = false;
var g_jsxFreshSigCache = "";
var g_jsxFreshSigCacheAt = 0;
var FT_JSX_SIG_CACHE_MS = 1200;
function ftJsxMainFile() {
    return (ftProgramBaseDir() + "/jsx/jsx_main.jsx").replace(/\\/g, "/");
}
function ftJsxMainSig() {
    var force = arguments[0];
    var now = Date.now();
    if (!force && g_jsxFreshSigCache && now - g_jsxFreshSigCacheAt < FT_JSX_SIG_CACHE_MS) {
        return g_jsxFreshSigCache;
    }
    try {
        if (typeof require !== "function") return "";
        var fs = require("fs");
        var st = fs.statSync(ftJsxMainFile());
        var t = 0;
        try { t = st.mtimeMs || (st.mtime && st.mtime.getTime()) || 0; } catch (eT) { t = 0; }
        var sig = String(t) + ":" + String(st.size);
        g_jsxFreshSigCache = sig;
        g_jsxFreshSigCacheAt = now;
        return sig;
    } catch (e) { return ""; }
}
// 立即重新加载最新 jsx_main.jsx 并执行指定脚本：避免面板刚打开/热重载时
// 异步 loadJSX 还没完成，第一次点击生成仍调用到旧版 JSX 函数。
// 加载成功后记住文件指纹，后续调用直接执行脚本（不再重复解析整个 JSX）。
function ftEvalJsxFresh(script, callback) {
    var cb = callback || function () { };
    var sig = ftJsxMainSig();
    if (sig && g_jsxFreshReady && sig === g_jsxFreshSig) {
        try { cs.evalScript(script, cb); } catch (eCall) { try { cb(""); } catch (eCb) { } }
        return;
    }
    var extensionRoot = ftProgramBaseDir() + "/jsx/";
    var expr = '$.evalFile("' + extensionRoot.replace(/"/g, '\\"') + 'jsx_main.jsx"); ' + script;
    try {
        cs.evalScript(expr, function (r) {
            var raw = String(r === undefined || r === null ? "" : r).toLowerCase();
            // 宿主端返回 EvalScript error / Error: 时不记住指纹，下次仍重新 evalFile
            if (raw.indexOf("evalscript error") === -1 && raw.indexOf("error:") !== 0) {
                g_jsxFreshSig = sig;
                g_jsxFreshReady = true;
            }
            try { cb(r); } catch (eCb2) { }
        });
    } catch (eFresh) {
        try { cs.evalScript(script, cb); } catch (eFresh2) {
            if (callback) callback("");
        }
    }
}

// 向 JSX 传 JSON：超过阈值时先把 JSON 写到 <configDir>/jsx-payload.json，只传 {"__payloadFile": path}
// （避免超长字符串直接拼进 evalScript；JSX 侧由 _ftMaybeFilePayload 间接读取）
var FT_JSX_PAYLOAD_LIMIT = 6000;
function ftJsxJsonExpr(fnName, payloadObj) {
    var json = JSON.stringify(payloadObj);
    var arg = json;
    if (json && json.length > FT_JSX_PAYLOAD_LIMIT) {
        try {
            var dir = getConfigDir();
            mkdirp(dir);
            // 唯一文件名：避免两个面板 / 两次大载荷并发写同一个文件互相覆盖
            var p = dir + "/jsx-payload-" +
                ((typeof process !== "undefined" && process && process.pid) ? process.pid : "0") + "-" +
                Date.now() + "-" + Math.floor(Math.random() * 1000000) + ".json";
            ftWriteFileAtomic(p, json);
            arg = JSON.stringify({ __payloadFile: p });
        } catch (e) { arg = json; }
    }
    return fnName + "('" + safeEvalArg(arg) + "')";
}
function ftEvalJsxJson(fnName, payloadObj, callback) {
    var cb = callback || function () { };
    try { ftEvalJsxFresh(ftJsxJsonExpr(fnName, payloadObj), cb); } catch (e) { cb(""); }
}

function loadJSX(fileName) {
    // Windows 下 getSystemPath 返回的是反斜杠路径，直接拼进 ExtendScript 字符串
    // 会被当成转义符吞掉（C:\Users\... -> C:Users...），必须统一换成正斜杠。
    // 引号也要转义，避免扩展目录里含 " 时破坏表达式。
    var extensionRoot = ftProgramBaseDir() + "/jsx/";
    var expr = '$.evalFile("' + extensionRoot.replace(/"/g, '\\"') + fileName + '")';
    cs.evalScript(expr, function (r) {
        // 以前没有回调，加载失败完全静默，表现为「定位/检测字体报错」却查不到原因
        var raw = String(r === undefined || r === null ? "" : r);
        if (raw.toLowerCase().indexOf("error") !== -1) {
            ftDebug("[漫嵌] 加载 " + fileName + " 失败：" + raw);
            showToast("加载 " + fileName + " 失败，部分功能可能不可用", "error");
        }
    });
}
loadJSX("json2.js");

// manifest.xml 的 ScriptPath 只在扩展启动时加载一次宿主端脚本，
// 改完 jsx_main.jsx 必须重启 Photoshop 才生效。这里在面板页面加载时再 evalFile 一次，
// 让「关闭再打开插件面板」也能用上最新的宿主端函数（重复定义同名函数无副作用）。
loadJSX("jsx_main.jsx");

// 排查「改了没生效」用：控制台首行会打印面板是否重新加载、以及实际加载的扩展目录。
// 如果这里显示的目录不是你在改的项目目录，说明 Photoshop 加载的是另一份副本。
ftDebug("[漫嵌] 面板已加载 | 程序目录：" + ftProgramBaseDir() +
    " | 字体库：" + getFontsFolderPath());


// CEP 里 Node 的 Buffer 一般是全局的，但混合上下文下不一定，这里做一次兜底
// CEP 里 Node 的 Buffer 一般是全局的，但混合上下文下不一定，这里做一次兜底
var g_BufferCtor = null;
function getBufferCtor() {
    if (g_BufferCtor) return g_BufferCtor;
    try { if (typeof Buffer !== "undefined") g_BufferCtor = Buffer; } catch (e) { }
    if (!g_BufferCtor) {
        try { g_BufferCtor = require("buffer").Buffer; } catch (e2) { }
    }
    return g_BufferCtor;
}

// 记住 Photoshop 报告的字体名（字体检测用它判断「这个字体到底装没装」）
var g_hostFontNames = {};

function rememberHostFonts(psList) {
    if (!psList) return;
    for (var i = 0; i < psList.length; i++) {
        var ps = psList[i] && psList[i].postScriptName;
        if (ps) g_hostFontNames[String(ps).toLowerCase()] = true;
    }
}

// 用当前确认已安装的字体集合重建名单（清掉卸载/删除/安装失败的残留项）
function setHostFontNames(psList) {
    g_hostFontNames = Object.create(null);
    rememberHostFonts(psList);
}


// 当前正在显示的是哪个页面（main / settings / fontcheck / ocr / repair）
function currentAppPage() {
    if ($(".page8").is(":visible")) return "ocrsettings";
    if ($(".page7").is(":visible")) return "filtersettings";
    if ($(".page6").is(":visible")) return "repair";
    if ($(".page5").is(":visible")) return "ocr";
    if ($(".page4").is(":visible")) return "fontcheck";
    if ($(".page3").is(":visible")) return "settings";
    return "main";
}

// 扫描并发控制：多个入口都能触发 refurFontags，两个并发的「扫描新增」会拿到
// 相同的 lastId 生成重复 _id，旧回调还会覆盖新的 fontages 并把中间态写盘。
var g_scanBusy = false;
var g_scanSeq = 0;
var g_scanQueue = [];

// 当前 Fonts 文件夹（外层字体库与程序文件夹平级）：
// - 新结构：<程序文件夹>/../Fonts
//   工作区：漫嵌/Extension 与 漫嵌/Fonts；安装后：extensions/漫嵌/Extension 与 extensions/漫嵌/Fonts
// - 兼容旧安装：<程序文件夹>/Fonts（历史版本字体放在扩展目录内）
// - 支持环境变量 FONTAGS_FONTS_DIR 覆盖（开发调试 / 自定义字体库位置）
function getFontsFolderPath() {
    function normPath(p) {
        return String(p === undefined || p === null ? "" : p).replace(/\\/g, "/").replace(/\/+$/, "");
    }
    try {
        if (typeof process !== "undefined" && process.env && process.env.FONTAGS_FONTS_DIR) {
            var envDir = normPath(process.env.FONTAGS_FONTS_DIR);
            if (envDir) return envDir;
        }
    } catch (eEnv) { }
    var root = normPath(ftProgramBaseDir());
    if (!root) return "";
    var parent = root.replace(/\/[^\/]+$/, "");
    var sibling = parent ? (parent + "/Fonts") : "";
    var legacy = root + "/Fonts";
    try {
        if (typeof require === "function") {
            var fsMod = require("fs");
            if (sibling && fsMod.existsSync(sibling)) return sibling;
            if (fsMod.existsSync(legacy)) return legacy;
            // Fonts 文件夹不存在时自动建空文件夹，不再报「未找到 Fonts 文件夹」
            if (sibling) { fsMod.mkdirSync(sibling, { recursive: true }); return sibling; }
        }
    } catch (eFs) { }
    if (sibling) mkdirp(sibling);
    return sibling || legacy;
}

// 把 Fonts 文件夹里的字体一次性注入 @font-face：
// - 每个字体文件独立别名（防同名/同族字重冲突），font-display:block 避免先显示兜底字体再跳变；
// - 所有规则在列表渲染前一次性写入同一个 <style>：展开字体组时不再动态注入样式，避免首次展开
//   触发整面板样式重算/重绘；浏览器只对实际显示的字体行加载字体文件；
// - 鼠标悬停 / 按下 / 聚焦组头时提前 document.fonts.load() 预热该组字体，点开时无需等待加载。
var g_faceRuleByAlias = Object.create(null);
var g_faceRuleTextByAlias = Object.create(null);   // alias → 已生成的 @font-face 文本（增量更新时复用）
var g_faceInjectedAlias = Object.create(null);
var g_faceRecByAlias = Object.create(null);
var g_faceAliasCount = 0;
var g_faceInjectedCount = 0;
var g_ftPrewarmPending = Object.create(null);
var g_ftPrewarmBound = false;

function ftFaceFormatHint(rec) {
    var rel = String((rec && (rec.relPath || rec.file)) || "").toLowerCase();
    if (/\.ttf$/.test(rel)) return " format('truetype')";
    if (/\.otf$/.test(rel)) return " format('opentype')";
    return "";
}
function ftFaceUrl(rel) {
    var parts = String(rel || "").replace(/\\/g, "/").split("/");
    for (var p = 0; p < parts.length; p++) parts[p] = encodeURIComponent(parts[p]);
    // 字体库与程序文件夹平级：新结构为 <程序目录>/../Fonts（工作区 漫嵌/Fonts、安装后 extensions/Fonts）；
    // 兼容旧布局（字体在扩展目录内）时相对路径退回 Fonts/
    var prefix = "../Fonts/";
    try {
        var extRoot = ftProgramBaseDir();
        var folder = getFontsFolderPath();
        if (extRoot && folder === extRoot + "/Fonts") prefix = "Fonts/";
    } catch (ePrefix) { prefix = "../Fonts/"; }
    return prefix + parts.join("/");
}

// 有些字体（例如字体管家系列）的 vhea 表版本号写成了 0x00010001，
// Windows / Photoshop 能正常显示，但 Chromium 的 OTS 校验会直接拒绝加载，
// 导致列表名称和预览都退回系统默认字体。这里在加载前检测并修正字体副本到 data/fontcache，
// 不改动 Fonts 里的原字体文件。
// key = 相对路径 + 文件大小 + mtime；内容变化或文件尚未写完时自动失效，失败不缓存永久空值
var g_ftDisplayUrlCache = Object.create(null);
function ftEncodeUrlPath(rel) {
    var parts = String(rel || "").replace(/\\/g, "/").split("/");
    for (var i = 0; i < parts.length; i++) parts[i] = encodeURIComponent(parts[i]);
    return parts.join("/");
}
function ftMkdirIfNeeded(fsMod, dir) {
    try {
        if (fsMod.existsSync(dir)) return true;
        fsMod.mkdirSync(dir);
        return true;
    } catch (e) { }
    // 兼容不支持 recursive 的旧 Node：逐级创建
    var parts = String(dir || "").replace(/\\/g, "/").split("/");
    var cur = "";
    for (var i = 0; i < parts.length; i++) {
        var seg = parts[i];
        if (!seg) { if (i === 0) cur = "/"; continue; }
        cur = cur ? (cur.replace(/\/$/, "") + "/" + seg) : seg;
        try { if (!fsMod.existsSync(cur)) fsMod.mkdirSync(cur); } catch (e2) { }
    }
    try { return fsMod.existsSync(dir); } catch (e3) { return false; }
}
function ftFontDisplayCacheRel(rec) {
    var rel = String((rec && (rec.relPath || rec.file)) || "").replace(/\\/g, "/");
    if (!rel) return "";
    if (typeof require !== "function") return "";
    var result = "";
    try {
        var fsMod = require("fs");
        var folder = getFontsFolderPath();
        if (!folder) return "";
        var abs = String(folder).replace(/\\/g, "/").replace(/\/+$/, "") + "/" + rel;
        var st = fsMod.statSync(abs);
        if (!st || !st.isFile()) return "";
        var mtime = 0;
        try { mtime = Math.floor(Number(st.mtimeMs || (st.mtime && st.mtime.getTime && st.mtime.getTime()) || 0)); } catch (eMt) { }
        var key = (rel.toLowerCase() + "|" + String(st.size || 0) + "|" + String(mtime));
        // 同路径字体内容被替换（size/mtime 变化）自动失效；读失败 / 半截文件不写永久空缓存
        if (Object.prototype.hasOwnProperty.call(g_ftDisplayUrlCache, key)) return g_ftDisplayUrlCache[key];

        var fd = fsMod.openSync(abs, "r");
        var hdr = new Uint8Array(12);
        var got = 0;
        try { got = fsMod.readSync(fd, hdr, 0, 12, 0); } finally { }
        if (got < 12) { try { fsMod.closeSync(fd); } catch (eC1) { } return ""; }
        var sig = String.fromCharCode(hdr[0], hdr[1], hdr[2], hdr[3]);
        // TTC 字体集合先跳过（内部每个子字体表偏移不同）
        if (sig === "ttcf") { try { fsMod.closeSync(fd); } catch (eC2) { } return ""; }
        var numTables = (hdr[4] << 8) | hdr[5];
        if (!numTables || numTables > 1024) { try { fsMod.closeSync(fd); } catch (eC3) { } return ""; }
        var dirBuf = new Uint8Array(numTables * 16);
        try { fsMod.readSync(fd, dirBuf, 0, numTables * 16, 12); } catch (eDir) { }
        var vheaOff = 0;
        for (var t = 0; t < numTables; t++) {
            var base = t * 16;
            var tag = String.fromCharCode(dirBuf[base], dirBuf[base + 1], dirBuf[base + 2], dirBuf[base + 3]);
            if (tag === "vhea") {
                vheaOff = ((dirBuf[base + 8] << 24) | (dirBuf[base + 9] << 16) | (dirBuf[base + 10] << 8) | dirBuf[base + 11]) >>> 0;
                break;
            }
        }
        if (!vheaOff) { try { fsMod.closeSync(fd); } catch (eC4) { } return ""; }
        var verBuf = new Uint8Array(4);
        try { fsMod.readSync(fd, verBuf, 0, 4, vheaOff); } catch (eVer) { }
        try { fsMod.closeSync(fd); } catch (eC5) { }
        var ver = ((verBuf[0] << 24) | (verBuf[1] << 16) | (verBuf[2] << 8) | verBuf[3]) >>> 0;
        // 1.0 / 1.1 都是标准版本；其它（如 0x00010001）改成 1.0 再给 Chromium 加载
        if (ver === 0x00010000 || ver === 0x00011000) return "";
        var data = fsMod.readFileSync(abs);
        if (vheaOff + 4 > data.length) return "";
        data[vheaOff] = 0;
        data[vheaOff + 1] = 1;
        data[vheaOff + 2] = 0;
        data[vheaOff + 3] = 0;
        var h = 2166136261;
        for (var k = 0; k < key.length; k++) {
            h ^= key.charCodeAt(k);
            h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
        }
        var ext = /\.otf$/i.test(rel) ? ".otf" : ".ttf";
        var cacheName = "ft" + ("0000000" + h.toString(36)).slice(-7) + ext;
        var cfgDir = getConfigDir();
        var baseDir = ftProgramBaseDir();
        if (!cfgDir || !baseDir) return "";
        var cacheDir = String(cfgDir).replace(/\\/g, "/").replace(/\/+$/, "") + "/fontcache";
        if (!ftMkdirIfNeeded(fsMod, cacheDir)) return "";
        var cacheAbs = cacheDir + "/" + cacheName;
        if (!fsMod.existsSync(cacheAbs)) fsMod.writeFileSync(cacheAbs, data);
        var pathMod = require("path");
        var relFromExt = pathMod.relative(String(baseDir).replace(/\\/g, "/"), cacheAbs);
        result = ftEncodeUrlPath(relFromExt);
        g_ftDisplayUrlCache[key] = result;
    } catch (eCache) {
        result = "";
    }
    return result;
}
function ftFontFaceUrlForRec(rec) {
    var rel = String((rec && (rec.relPath || rec.file)) || "");
    var safeUrl = "";
    try { safeUrl = ftFontDisplayCacheRel(rec); } catch (eSafe) { safeUrl = ""; }
    if (safeUrl) return safeUrl;
    return ftFaceUrl(rel);
}
// @font-face 的本地字体名兜底：文件字体万一加载失败，若系统已安装同名字体仍能正确预览
function ftFontLocalFallbackCss(rec) {
    if (!rec) return "";
    var cands = [rec.postScriptName, rec.displayName, rec.name, rec.family];
    var seen = Object.create(null);
    var out = "";
    for (var i = 0; i < cands.length; i++) {
        var nm = stripCssQuotes(cands[i]).replace(/^\s+|\s+$/g, "");
        if (!nm) continue;
        var k = nm.toLowerCase();
        if (seen[k]) continue;
        seen[k] = true;
        out += ', local("' + nm + '")';
    }
    return out;
}
function ftFaceStyleEl() {
    var $style = $("#ft_fonts_folder_faces");
    if (!$style.length) $style = $('<style id="ft_fonts_folder_faces"></style>').appendTo("head");
    return $style;
}
function ftAppendFaceRules(aliases) {
    var add = [];
    for (var i = 0; i < aliases.length; i++) {
        var alias = aliases[i];
        if (!alias || g_faceInjectedAlias[alias]) continue;
        var rule = g_faceRuleByAlias[alias];
        if (!rule) continue;
        g_faceRuleTextByAlias[alias] = rule;
        g_faceInjectedAlias[alias] = true;
        g_faceInjectedCount++;
        add.push(rule);
    }
    if (!add.length) return false;
    try {
        ftFaceStyleEl().get(0).appendChild(document.createTextNode(add.join("\n") + "\n"));
    } catch (e) { }
    return true;
}
function ftInjectFaceAlias(alias) {
    if (!alias) return false;
    return ftAppendFaceRules([alias]);
}
function ftEnsureAllFaceAliases() {
    // 所有规则在注入字体列表时已一次性追加过：用计数快速短路，避免每次列表重绘 / 悬停都遍历全部别名
    var ruleCount = 0;
    for (var alias in g_faceRuleByAlias) {
        if (Object.prototype.hasOwnProperty.call(g_faceRuleByAlias, alias)) ruleCount++;
    }
    if (ruleCount === g_faceAliasCount && ruleCount === g_faceInjectedCount) return false;
    var list = [];
    for (var alias2 in g_faceRuleByAlias) {
        if (Object.prototype.hasOwnProperty.call(g_faceRuleByAlias, alias2)) list.push(alias2);
    }
    return ftAppendFaceRules(list);
}
function ftEnsureFaceFromCssFamily(cssFamily) {
    var s = String(cssFamily || "");
    var m = /['"](FTF[A-Za-z0-9_]+)['"]/.exec(s);
    if (m) ftInjectFaceAlias(m[1]);
}
function ftPrewarmAlias(alias) {
    if (!alias || typeof document === "undefined" || !document.fonts || typeof document.fonts.load !== "function") return;
    if (g_ftPrewarmPending[alias]) return;
    var rec = g_faceRecByAlias[alias];
    var w = rec ? ftFontWeightOf(rec) : 400;
    var st = rec ? ftFontStyleOf(rec) : "normal";
    var query = st + " " + w + " 16px '" + alias + "'";
    g_ftPrewarmPending[alias] = true;
    try {
        var p = document.fonts.load(query);
        if (p && typeof p.then === "function") {
            p.then(function () { delete g_ftPrewarmPending[alias]; }, function () { delete g_ftPrewarmPending[alias]; });
        } else {
            delete g_ftPrewarmPending[alias];
        }
    } catch (eLoad) {
        delete g_ftPrewarmPending[alias];
    }
}
// 悬停组头时最多预热多少个字体：整组几百个字体一次性 document.fonts.load 会吃满内存，
// 只预热排在前面、展开后首先可见的一小部分。
var FT_PREWARM_MAX = 24;
function ftPrewarmGroupElement(grp) {
    if (!grp || !grp.querySelectorAll) return;
    var items = grp.querySelectorAll(".fontitem[data-face-alias]");
    var n = items.length < FT_PREWARM_MAX ? items.length : FT_PREWARM_MAX;
    for (var i = 0; i < n; i++) {
        try { ftPrewarmAlias(items[i].getAttribute("data-face-alias")); } catch (eP) { }
    }
}
var g_ftPrewarmHandlers = null;
function ftBindPrewarm() {
    if (g_ftPrewarmBound || typeof document === "undefined") return;
    g_ftPrewarmBound = true;
    function findGroupLabel(t) {
        if (!t || !t.closest) return null;
        return t.closest(".fontlist .group > label, .fontlist_search .group > label");
    }
    function prewarmFromEvent(e) {
        var label = findGroupLabel(e.target);
        if (label && label.parentNode) ftPrewarmGroupElement(label.parentNode);
    }
    g_ftPrewarmHandlers = prewarmFromEvent;
    document.addEventListener("mouseover", prewarmFromEvent, true);
    document.addEventListener("mousedown", prewarmFromEvent, true);
    document.addEventListener("focusin", prewarmFromEvent, true);
}
// 列表渲染 / 增量更新后调用：规则已一次性写入，这里只确保规则存在并绑定悬停预热，
// 不再逐行注入样式或创建观察器，避免首次展开字体组时触发整面板刷新。
function ftObserveFontItems(root) {
    ftEnsureAllFaceAliases();
    ftBindPrewarm();
}
function ftFaceRecSame(a, b) {
    return !!(a && b && a.file === b.file && a.relPath === b.relPath && a._relPath === b._relPath &&
        a.postScriptName === b.postScriptName && a.name === b.name && a.family === b.family &&
        a.style === b.style && a.weight === b.weight);
}
function ftBuildFaceRule(rec, alias) {
    var fileUrl = ftFontFaceUrlForRec(rec);
    return "@font-face{font-family:'" + alias + "';src:url(\"" + fileUrl + "\")" +
        ftFaceFormatHint(rec) + ftFontLocalFallbackCss(rec) + ";font-weight:" + ftFontWeightOf(rec) +
        ";font-style:" + ftFontStyleOf(rec) + ";font-display:block;}";
}
function injectFontFolderFaces(records, incremental) {
    var recs = records || [];
    var prevRules = g_faceRuleByAlias;
    var prevRecs = g_faceRecByAlias;
    var prevCount = g_faceAliasCount;
    var nextRules = Object.create(null);
    var nextRecs = Object.create(null);
    var aliases = [];
    for (var i = 0; i < recs.length; i++) {
        var rec = recs[i];
        if (!rec || !rec.file) continue;
        var alias = ftFontFaceAlias(rec);
        if (!alias || nextRules[alias]) continue;
        var cached = incremental ? g_faceRuleTextByAlias[alias] : "";
        var rule = (cached && ftFaceRecSame(prevRecs[alias], rec)) ? cached : ftBuildFaceRule(rec, alias);
        nextRules[alias] = rule;
        nextRecs[alias] = rec;
        aliases.push(alias);
    }

    var added = [], removed = [], changed = [];
    if (incremental && prevCount) {
        for (var a in prevRules) {
            if (Object.prototype.hasOwnProperty.call(prevRules, a) && !nextRules[a]) removed.push(a);
        }
        for (var b = 0; b < aliases.length; b++) {
            var al = aliases[b];
            if (!prevRules[al]) added.push(al);
            else if (prevRules[al] !== nextRules[al]) changed.push(al);
        }
    }

    var patched = false;
    var el = null;
    try {
        el = ftFaceStyleEl().get(0);
        var diffCount = added.length + removed.length + changed.length;
        var sheet = el && el.sheet;
        // 少数规则变化时通过 CSSOM 精确增删，避免整张 @font-face 样式表重建与 Chromium 全量重解析
        if (incremental && prevCount && diffCount > 0 && diffCount <= 64 &&
            diffCount <= Math.max(16, aliases.length * 0.2) && sheet && sheet.cssRules) {
            var idxByAlias = {};
            var cssRules = sheet.cssRules;
            for (var ri = 0; ri < cssRules.length; ri++) {
                var m = /font-family:\s*['"]?(FTF[A-Za-z0-9_]+)/i.exec(cssRules[ri].cssText || "");
                if (m) idxByAlias[m[1]] = ri;
            }
            var hasAll = true;
            var delList = removed.concat(changed);
            for (var di = 0; di < delList.length; di++) {
                if (idxByAlias[delList[di]] === undefined) { hasAll = false; break; }
            }
            if (hasAll) {
                delList.sort(function (x, y) { return idxByAlias[y] - idxByAlias[x]; });
                for (var dj = 0; dj < delList.length; dj++) {
                    try { sheet.deleteRule(idxByAlias[delList[dj]]); } catch (eDel) { hasAll = false; }
                }
                var insList = added.concat(changed);
                for (var ii = 0; ii < insList.length; ii++) {
                    try { sheet.insertRule(nextRules[insList[ii]], sheet.cssRules.length); } catch (eIns) { hasAll = false; }
                }
                patched = hasAll;
            }
        }
    } catch (ePatch) { patched = false; }

    if (!patched) {
        // 首次加载或大范围变化：一次性写入整张样式表
        try {
            var rules = [];
            for (var c = 0; c < aliases.length; c++) rules.push(nextRules[aliases[c]]);
            var want = rules.join("\n");
            if (el.textContent !== want) el.textContent = want;
        } catch (eAll) { }
        g_faceRuleTextByAlias = nextRules;
    } else {
        var nextText = Object.create(null);
        for (var tk in nextRules) {
            if (Object.prototype.hasOwnProperty.call(nextRules, tk)) nextText[tk] = g_faceRuleTextByAlias[tk] || nextRules[tk];
        }
        g_faceRuleTextByAlias = nextText;
    }

    g_faceRuleByAlias = nextRules;
    g_faceRecByAlias = nextRecs;
    g_faceInjectedAlias = Object.create(null);
    g_faceAliasCount = aliases.length;
    g_faceInjectedCount = 0;
    for (var k = 0; k < aliases.length; k++) {
        g_faceInjectedAlias[aliases[k]] = true;
        g_faceInjectedCount++;
    }
    ftBindPrewarm();
}

// 字体组名规整为可用的文件夹名
function normalizeGroupName(name) {
    if (typeof FontFolder !== "undefined" && FontFolder && typeof FontFolder.safeGroupName === "function") {
        return FontFolder.safeGroupName(name);
    }
    var s = String(name || "").replace(/[\\/:*?"<>|\r\n\t]/g, "_").replace(/^\.+/, "").replace(/[. ]+$/, "");
    return s || "字体组";
}

// 按 Fonts 文件夹结构重建字体列表：子文件夹 = 字体组，顺序由 Fonts.json / 组名.json 还原；
// 只保留同名字体的收藏状态，不再带任何标签（中文 / 英文等都不需要了）
function applyScannedFonts(scanRes, addmod) {
    function metaOf(rec) {
        return {
            name: rec.name || rec.family || rec.postScriptName || "",
            family: rec.family || rec.name || rec.postScriptName || "",
            ps: rec.postScriptName || rec.name || rec.family || "",
            style: rec.style || ""
        };
    }

    var oldByPS = Object.create(null);
    var maxOldId = 0;
    (function walk(list) {
        if (!list) return;
        for (var i = 0; i < list.length; i++) {
            var it = list[i];
            if (!it) continue;
            if (it._type === "group") { walk(it.fonts); continue; }
            var ps = String(it.postScriptName || "").toLowerCase();
            if (ps && !oldByPS[ps]) oldByPS[ps] = it;
            var oid = parseInt(it._id, 10);
            if (!isNaN(oid) && oid > maxOldId) maxOldId = oid;
        }
    })(fontages.list);

    var keepFuncTags = !!(g_settings && g_settings.funcBarCleaned);
    if (!keepFuncTags) {
        // 第一次升级到「功能栏手动维护」时，清掉旧版自动生成的语言 / 自定义标签
        g_settings.funcBarCleaned = true;
        saveSettings();
    }
    // 大类字段只需取一次，避免每个字体都调用 ensureTagGroups
    var tagGroupsForFont = (typeof ensureTagGroups === "function") ? ensureTagGroups() : [];
    var customTagFields = [];
    for (var gfi = 0; gfi < tagGroupsForFont.length; gfi++) {
        var gff = tagGroupsForFont[gfi] && tagGroupsForFont[gfi].field;
        if (gff && customTagFields.indexOf(gff) === -1) customTagFields.push(gff);
    }
    function cleanLangTags(arr) {
        var out = [];
        if (!$.isArray(arr)) return out;
        // 每个大类只能有一个标签：只保留第一个有效值
        for (var i = 0; i < arr.length; i++) {
            if (arr[i] && arr[i] !== "无") { out.push(arr[i]); break; }
        }
        return out;
    }
    function arrCopy(v) {
        if (!$.isArray(v)) return [];
        // 标签大类字段只保留第一个有效值（一个字体同一大类只能有一个标签）
        for (var i = 0; i < v.length; i++) {
            if (v[i] && v[i] !== "无") return [v[i]];
        }
        return [];
    }
    function buildNewFont(rec, id) {
        var m = metaOf(rec);
        var old = oldByPS[m.ps.toLowerCase()];
        var jm = (rec && rec.meta && typeof rec.meta === "object") ? rec.meta : null;
        var src = jm || old || {};
        var langTags = cleanLangTags(src.tags_lang);
        // 新导入的字体第一次入库时，从字体文件元数据自动识别语言 / 厂商（用户之后清空不会被反复覆盖）
        var isNewImport = !jm && !old;
        // 没有详细 JSON 时沿用旧版升级清理逻辑；有 JSON 时按备份内容完整还原
        if (!jm && !keepFuncTags) langTags = [];
        if (isNewImport && !langTags.length && rec && rec.lang) langTags = [String(rec.lang)];
        // 新导入 / 新扫描的字体不再自动分配语言标签，默认标签保持为空（界面显示为「无」）
        var fav = src.tags_favorite;
        if (fav === undefined && src.favorite !== undefined) fav = src.favorite;
        if (fav === undefined && src._favorite !== undefined) fav = src._favorite;
        var psKey = String(m.ps || "").toLowerCase();
        var customDisplayName = "";
        try {
            if (g_settings && g_settings.fontDisplayNames && g_settings.fontDisplayNames[psKey]) {
                customDisplayName = String(g_settings.fontDisplayNames[psKey]);
            }
        } catch (eCustomName) { customDisplayName = ""; }
        var savedFullName = (jm && jm.name) ? String(jm.name) : "";
        var savedDisplayFamily = (jm && jm.family) ? String(jm.family) : "";
        var fileDisplayName = (rec && rec.displayName) ? String(rec.displayName) : "";
        // 旧版 JSON 里保存的只是字族名（等于字体文件字族）时，改用字体文件内的本地化安装完整名称；
        // 只有用户重命名过（与字族不同）的值才优先使用。
        var savedCustomName = (savedDisplayFamily && savedDisplayFamily !== m.family) ? savedDisplayFamily : "";
        var displayName = customDisplayName || savedCustomName || fileDisplayName || m.family;
        var font = {
            name: savedFullName || m.name,
            family: m.family,
            displayName: displayName,
            postScriptName: m.ps,
            style: m.style,
            weight: (rec && Number(rec.weight)) || 0,
            firstname: src.firstname || (old && old.firstname) || "",
            tags_lang: langTags,
            tags_vendor: (isNewImport && rec && rec.vendor && !(src.tags_vendor && src.tags_vendor.length)) ? [String(rec.vendor)] : arrCopy(src.tags_vendor),
            tags_user: arrCopy(src.tags_user),
            tags_favorite: !!fav,
            _file: rec.file || "",
            _relPath: String(rec.relPath || (rec.group ? rec.group + "/" : "") + (rec.file || "") || "").replace(/\\/g, "/"),
            _cmapRanges: (rec && rec.cmap && rec.cmap.length) ? rec.cmap : null,
            _origFamily: m.family,
            _visiable: true,
            _id: id,
            _type: "font"
        };
        // 自定义标签大类（tags_c1 …）与其它额外 tags_* 字段（旧版 tags_com/type/weight/other 不再读写）
        for (var k in src) {
            if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
            if (k.indexOf("tags_") !== 0 || k === "tags_favorite") continue;
            if (k === "tags_lang" || k === "tags_vendor" || k === "tags_user") continue;
            if (k === "tags_com" || k === "tags_type" || k === "tags_weight" || k === "tags_other") continue;
            if ($.isArray(src[k])) font[k] = arrCopy(src[k]);
        }
        if (jm) {
            for (var mk in jm) {
                if (!Object.prototype.hasOwnProperty.call(jm, mk)) continue;
                if (font[mk] !== undefined) continue;
                if (mk === "_id" || mk === "_type" || mk === "_file" || mk === "_visiable" ||
                    mk === "file" || mk === "visible" || mk === "name" || mk === "family" ||
                    mk === "postScriptName" || mk === "style" || mk === "firstname" ||
                    mk === "tags_favorite" || mk.indexOf("tags_") === 0) continue;
                try {
                    if ($.isArray(jm[mk])) font[mk] = jm[mk].slice();
                    else if (jm[mk] === null || typeof jm[mk] === "string" || typeof jm[mk] === "number" || typeof jm[mk] === "boolean") {
                        font[mk] = jm[mk];
                    }
                } catch (eExtra) { }
            }
        }
        // 保证设置里的自定义标签字段有数组（大类列表已在循环外缓存）
        for (var cg = 0; cg < customTagFields.length; cg++) {
            var cf = customTagFields[cg];
            if (cf && !$.isArray(font[cf])) font[cf] = [];
        }
        return font;
    }

    var items = (scanRes && scanRes.items) || [];
    var result = new Fontages();
    var finalList = [];
    var nextId = maxOldId + 1;
    var keptOldIds = Object.create(null);
    function makeFont(rec) {
        var m = metaOf(rec);
        var old = oldByPS[m.ps.toLowerCase()];
        // 已存在的字体沿用旧 _id：删掉 / 新增其他字体时其余字体的 DOM 标识不变，
        // 界面可以只增量更新变化的那几项，不会整表重排或丢失高亮 / 选中状态。
        var id;
        if (old && old._id !== undefined && old._id !== null && !keptOldIds[old._id]) {
            id = old._id;
            keptOldIds[id] = true;
        } else {
            id = nextId++;
        }
        var f = buildNewFont(rec, id);
        result.length++;
        return f;
    }

    for (var i = 0; i < items.length; i++) {
        var item = items[i];
        if (!item) continue;
        if (item.type === "group") {
            var gf = [];
            var groupRecs = item.fonts || [];
            for (var g = 0; g < groupRecs.length; g++) gf.push(makeFont(groupRecs[g]));
            finalList.push({
                groupName: item.name || "字体组",
                fonts: gf,
                _type: "group"
            });
        } else if (item.type === "font") {
            var topRecs = item.fonts || [];
            for (var f = 0; f < topRecs.length; f++) finalList.push(makeFont(topRecs[f]));
        }
    }

    result.list = finalList;
    result._rebuildIndex();
    return result;
}

// 只调整节点顺序：已经排在正确位置的不搬动，减少布局计算与重排
function syncNodeOrder(parent, desiredNodes, startAfter) {
    var cursor = startAfter || null;
    for (var i = 0; i < desiredNodes.length; i++) {
        var node = desiredNodes[i];
        var wantNext = cursor ? cursor.nextSibling : parent.firstChild;
        if (node === wantNext) {
            cursor = node;
            continue;
        }
        parent.insertBefore(node, wantNext);
        cursor = node;
    }
}

// 让新增 / 局部更新的字体项保持两套标签就绪：
//   .ft_lname   = 字族名称（含同容器重名消歧），名称视图显示
//   .ft_lpreview = 当前预览文字，预览视图显示（空预览时不显示，回退到名称标签）
// 是否显示预览标签由 body.ft-view-preview 类统一控制，切换模式本身不再写这些文字。
// $scope 可选：只对该容器内做重名消歧，搜索结果不必重新扫描主列表
function applyFontViewModeToItems($items, $scope) {
    if (!$items || !$items.length) return;
    var vmod = (typeof g_vmod !== "undefined") ? g_vmod : 2;
    var arr = $items.get();

    // 1) 名称标签始终预先写好（即使当前是预览视图，之后切回名称也不用再改 DOM）
    for (var i = 0; i < arr.length; i++) {
        var el = arr[i];
        if (!el || !el.classList || el.classList.contains("groupItem")) continue;
        var spanName = el.querySelector("span.ft_lname") || el.querySelector("span");
        if (!spanName) continue;
        var v = el.getAttribute("font_display") || el.getAttribute("font_family") || "";
        if (spanName.textContent !== v) spanName.textContent = v;
    }
    // 名称直接使用 font_display（字体文件安装名称），不再额外拼接字重后缀

    // 2) 预览标签：只写 .ft_lpreview；模式显隐交给 body.ft-view-preview
    var previewText = $(".preview_text").val();
    var previewEmpty = (typeof previewTextIsEmpty === "function")
        ? previewTextIsEmpty()
        : (previewText === undefined || previewText === null || $.trim(String(previewText)) === "");
    if (vmod === 3 && !previewEmpty) {
        for (var j = 0; j < arr.length; j++) {
            var el3 = arr[j];
            if (!el3 || !el3.classList || el3.classList.contains("groupItem")) continue;
            var spanPrev = el3.querySelector("span.ft_lpreview");
            if (spanPrev && spanPrev.textContent !== previewText) spanPrev.textContent = previewText;
        }
        if (document.body) document.body.classList.add("ft-view-preview");
    } else if (document.body) {
        document.body.classList.remove("ft-view-preview");
    }
}

// Fonts 文件夹发生增删时的增量 DOM 更新：只插入 / 移除变化的那几项，
// 保留其余节点、展开状态、选中高亮与滚动位置，避免整表重绘造成闪烁、抖动和重新布局。
// 返回 true 表示已增量更新完成；返回 false 时调用方回退到整表重绘。
function applyFontsFolderDelta(oldFontages, newFontages) {
    if (!newFontages || !newFontages.list) return false;
    var $box = $(".fontlist");
    if (!$box.length) return false;
    var box = $box[0];
    if (!box) return false;
    // 主列表尚未完成首次渲染时交给整表重绘
    if (!box.querySelector(".fontitem")) return false;

    // 更新前记下视口顶部第一项的位置，更新后保持它在屏幕同一位置（不跳动）
    var prevTop = box.scrollTop;
    var boxRect = box.getBoundingClientRect();
    var anchorEl = null;
    var anchorTop = 0;

    // 一次原生遍历同时收集现有行 / 字体组 / 锚点候选，避免多次 jQuery / querySelectorAll 全表扫描
    var existingGroups = {};
    var existingFontEls = {};
    var maxGroupNum = 0;
    var allRows = [];
    var topKids = box.children;
    for (var ki = 0; ki < topKids.length; ki++) {
        var childEl = topKids[ki];
        if (!childEl || !childEl.classList) continue;
        if (childEl.classList.contains("fontitem") && !childEl.classList.contains("groupItem")) {
            if (childEl.id) existingFontEls[childEl.id] = childEl;
            allRows.push(childEl);
        } else if (childEl.classList.contains("group_inp")) {
            var grpEl = childEl.nextElementSibling;
            if (!grpEl || !grpEl.classList || !grpEl.classList.contains("group")) continue;
            var giEl = grpEl.querySelector(".groupItem");
            var gname0 = giEl ? (giEl.getAttribute("font_group_name") || "") : "";
            if (!gname0) continue;
            existingGroups[gname0] = { input: childEl, group: grpEl };
            if (giEl) allRows.push(giEl);
            var gkids = grpEl.children;
            for (var gj = 0; gj < gkids.length; gj++) {
                var gel = gkids[gj];
                if (!gel || !gel.classList) continue;
                if (gel.classList.contains("fontitem") && !gel.classList.contains("groupItem")) {
                    if (gel.id) existingFontEls[gel.id] = gel;
                    allRows.push(gel);
                }
            }
            var n1 = parseInt(String(childEl.id).replace(/^cgroup/, ""), 10);
            if (!isNaN(n1) && n1 > maxGroupNum) maxGroupNum = n1;
            var n2 = parseInt(String(grpEl.id).replace(/^group/, ""), 10);
            if (!isNaN(n2) && n2 > maxGroupNum) maxGroupNum = n2;
        }
    }

    // 只在确实滚动过时计算视口顶部锚点；列表在顶部（scrollTop=0）时可以直接跳过
    if (prevTop > 0) {
        // 可见行按 DOM 顺序自上而下排列：二分查找视口顶部锚点，避免对每一行都调用
        // getBoundingClientRect() 触发全表强制同步布局
        var visibleRows = [];
        for (var ai = 0; ai < allRows.length; ai++) {
            if (allRows[ai].offsetParent !== null) visibleRows.push(allRows[ai]);
        }
        var lo = 0, hi = visibleRows.length - 1;
        while (lo <= hi) {
            var mid = (lo + hi) >> 1;
            var mr = visibleRows[mid].getBoundingClientRect();
            if (mr.bottom > boxRect.top + 0.5) {
                anchorEl = visibleRows[mid];
                anchorTop = mr.top;
                hi = mid - 1;
            } else {
                lo = mid + 1;
            }
        }
    }

    var newFontEls = [];
    var usedFontEls = {};
    var usedGroups = {};
    var desiredTop = [];
    var newGroupCounter = maxGroupNum;

    function getOrCreateFontEl(font) {
        var id = "fid" + font._id;
        var el = existingFontEls[id];
        if (!el) {
            var tmp = document.createElement("div");
            tmp.innerHTML = fontItemHtml(font);
            el = tmp.firstChild;
            existingFontEls[id] = el;
            newFontEls.push(el);
        }
        usedFontEls[id] = true;
        return el;
    }

    for (var i = 0; i < newFontages.list.length; i++) {
        var item = newFontages.list[i];
        if (!item) continue;
        if (item._type === "font") {
            desiredTop.push(getOrCreateFontEl(item));
            continue;
        }
        if (item._type !== "group") continue;

        var gname = item.groupName || "字体组";
        usedGroups[gname] = true;
        var g = existingGroups[gname];
        var gFonts = item.fonts || [];

        if (!g) {
            // 新出现的字体组：按统一模板建出整组，再替换其中已存在的字体节点，避免重复 id
            newGroupCounter++;
            var wrap = document.createElement("div");
            wrap.innerHTML = fontGroupHtml(newGroupCounter, item);
            var newInput = wrap.firstChild;
            var newGroupDiv = newInput ? newInput.nextSibling : null;
            if (!newInput || !newGroupDiv) continue;
            if (g_groupStates.hasOwnProperty(gname)) newInput.checked = !!g_groupStates[gname];
            for (var z0 = 0; z0 < gFonts.length; z0++) {
                var gf = gFonts[z0];
                var gidKey = "fid" + gf._id;
                var oldEl = existingFontEls[gidKey];
                var builtEl = newGroupDiv.querySelector("#" + gidKey);
                if (oldEl && builtEl && oldEl !== builtEl) {
                    builtEl.parentNode.replaceChild(oldEl, builtEl);
                } else if (!oldEl && builtEl) {
                    existingFontEls[gidKey] = builtEl;
                    newFontEls.push(builtEl);
                }
                usedFontEls[gidKey] = true;
            }
            g = { input: newInput, group: newGroupDiv };
            existingGroups[gname] = g;
            desiredTop.push(g.input, g.group);
            continue;
        }

        // 已有字体组：同步组内字体顺序、增删变化的字体项
        var groupDiv = g.group;
        var label = groupDiv.firstChild; // 组头 label 固定在最前
        var desiredFonts = [];
        for (var z = 0; z < gFonts.length; z++) {
            desiredFonts.push(getOrCreateFontEl(gFonts[z]));
        }
        var $emptyTip = $(groupDiv).children(".group_empty");
        if (gFonts.length) {
            if ($emptyTip.length) $emptyTip.remove();
        } else if (!$emptyTip.length) {
            var tip = document.createElement("div");
            tip.className = "group_empty";
            tip.textContent = "空组 · 把字体拖到这里就能放进来";
            groupDiv.appendChild(tip);
        }
        syncNodeOrder(groupDiv, desiredFonts, label);
        desiredTop.push(g.input, g.group);
    }

    // 先按新顺序排好顶层节点（移动字体时也会把它从旧组里带出来），再清理被删掉的项
    syncNodeOrder(box, desiredTop, null);

    for (var fid in existingFontEls) {
        if (!Object.prototype.hasOwnProperty.call(existingFontEls, fid)) continue;
        if (usedFontEls[fid]) continue;
        var deadFont = existingFontEls[fid];
        if (deadFont && deadFont.parentNode) deadFont.parentNode.removeChild(deadFont);
    }
    for (var eg in existingGroups) {
        if (!Object.prototype.hasOwnProperty.call(existingGroups, eg)) continue;
        if (usedGroups[eg]) continue;
        var deadGroup = existingGroups[eg];
        if (deadGroup.input && deadGroup.input.parentNode) deadGroup.input.parentNode.removeChild(deadGroup.input);
        if (deadGroup.group && deadGroup.group.parentNode) deadGroup.group.parentNode.removeChild(deadGroup.group);
    }

    if (newFontEls.length) applyFontViewModeToItems($(newFontEls));
    _updateGroupNumbers();

    // 复用现有筛选 / 显隐逻辑与新列表核对（不会重建 DOM）
    getbooList();
    // 只在筛选后测一次锚点位置并一次性校正滚动，避免更新前/后重复读取几何信息
    var targetScroll = prevTop;
    if (anchorEl && box.contains(anchorEl)) {
        var afterTop = anchorEl.getBoundingClientRect().top;
        targetScroll = prevTop + (afterTop - anchorTop);
    }
    var maxScroll = Math.max(0, box.scrollHeight - box.clientHeight);
    if (targetScroll < 0) targetScroll = 0;
    if (targetScroll > maxScroll) targetScroll = maxScroll;
    box.scrollTop = targetScroll;
    g_scrollKeyCache = listScrollKey();
    ftSetScrollMemo(g_scrollKeyCache, box.scrollTop);
    if (typeof ftInvalidatePreviewSpans === "function") ftInvalidatePreviewSpans();

    // 只重绑事件，不改动已有节点外观
    try { if (typeof ftObserveFontItems === "function") ftObserveFontItems(box); } catch (eObs2) { }
    bindFontListEvents($box);
    var ns = $box.getNiceScroll && $box.getNiceScroll();
    if (ns && ns.length) ns.resize();
    return true;
}

// 最近一次 Fonts 扫描结果缓存：语言/厂商分类扫描与后续自动填充复用，避免重复同步扫盘
var g_lastFontScanRecords = null;

function refurFontags(addmod, keepPage, done, retried, quiet) {
    // keepPage：扫描结束后回到扫描前所在的页面
    // quiet：Fonts 文件夹监听触发的静默更新，只增量改变化的那几项，不整表重绘 / 不滚动定位
    var backTo = keepPage ? currentAppPage() : "main";
    var mySeq;

    if (retried) {
        // 自动重试属于同一轮扫描，沿用原来的序号与锁
        mySeq = g_scanSeq;
    }
    else {
        if (g_scanBusy) {
            g_scanQueue.push({ addmod: addmod, keepPage: keepPage, done: done, quiet: quiet });
            return;
        }
        g_scanBusy = true;
        mySeq = ++g_scanSeq;
    }

    function finish(ok, count) {
        if (mySeq !== g_scanSeq) return;      // 已被更新的扫描取代
        g_scanBusy = false;
        if (typeof done === "function") {
            try { done(ok, count); } catch (e) { ftDebug("扫描结束回调出错：" + e); }
        }
        // 异步执行排队的操作，避免与 done 里的后续动作抢同一把锁
        if (g_scanQueue.length) {
            setTimeout(function () {
                var next = g_scanQueue.shift();
                refurFontags(next.addmod, next.keepPage, next.done, false, next.quiet);
            }, 0);
        }
    }

    function fail(msg, err) {
        ftDebug("[漫嵌] " + msg + (err ? "：" + err : ""));
        $(".load_screen").hide();
        showToast(msg, "error");
        finish(false, 0);
    }

    if (typeof FontFolder === "undefined" || !FontFolder || typeof FontFolder.scan !== "function") {
        fail("字体文件夹模块未加载");
        return;
    }

    var folder = getFontsFolderPath();
    var scanRes;
    try {
        scanRes = FontFolder.scan(folder);
    } catch (eScan) {
        fail("读取 Fonts 字体文件夹失败", eScan);
        return;
    }
    if (!scanRes || !scanRes.ok) {
        // 浏览器预览环境没有 Node：按空列表显示，不弹错误
        if (scanRes && scanRes.unsupported) {
            ftDebug("[漫嵌] " + (scanRes.error || "预览环境无法读取 Fonts 文件夹"));
            if (!addmod) fontages = new Fontages();
            injectFontFolderFaces([]);
            showfontages();
            showAppPage(backTo);
            $(".load_screen").hide();
            finish(true, fontages.length);
            return;
        }
        fail("读取 Fonts 字体文件夹失败：" + ((scanRes && scanRes.error) || folder), "");
        return;
    }

    var records = scanRes.fonts || [];
    g_lastFontScanRecords = records;
    var scanFolder = scanRes.folder || folder;
    var uiApplied = false;
    function applyScanUI() {
        if (uiApplied) return;
        uiApplied = true;
        try {
            injectFontFolderFaces(records, !!quiet);
            // 先清空旧名单（卸载/删除的字体不再算已安装），等 ensureInstalled 回执后按真实结果重建
            try { setHostFontNames([]); } catch (eRH) { }

            var addedCount = 0;
            var prevFontages = fontages;
            fontages = applyScannedFonts(scanRes, addmod);
            migrateFontTagsToV2IfNeeded();
            autoTagLangVendorOnce(records);
            addedCount = fontages.length;

            if (quiet && applyFontsFolderDelta(prevFontages, fontages)) {
                // 静默增量更新成功：不重绘整份列表、不重建标签栏、不滚动定位
                g_fontsLoadedOnce = true;
                if (keepPage && currentAppPage() !== "main") renderTagManage();
                if (keepPage && typeof ftRefreshSettingFontsUI === "function") ftRefreshSettingFontsUI();
            } else {
                showfontages();
                showAppPage(backTo);
                if (keepPage) renderTagManage();
                if (keepPage && typeof ftRefreshSettingFontsUI === "function") ftRefreshSettingFontsUI();
            }
            $(".load_screen").hide();
            // 只有结构 / 元数据确实变化时才清掉同步指纹并立即全量落盘；
            // 文件监听的重复静默重扫只走防抖保存，避免多轮全量序列化
            var curSyncSig = folderStructureSignature();
            var structureChanged = !g_lastFolderSyncSig || curSyncSig !== g_lastFolderSyncSig;
            if (structureChanged) g_lastFolderSyncSig = null;
            if (quiet && structureChanged) {
                try { nowSaveNow(); } catch (eNow) { nowSave(); }
            } else {
                nowSave();
            }
            if (addmod) {
                showToast(addedCount
                    ? ("已找到 " + addedCount + " 个字体")
                    : "Fonts 文件夹没有新字体");
            }
            finish(true, fontages.length);
        } catch (err) {
            ftDebug("[漫嵌] 处理 Fonts 字体列表时出错：" + err);
            $(".load_screen").hide();
            showToast("处理字体列表时出错，请重试", "error");
            finish(false, 0);
        }
    }

    // 先用扫描结果立刻刷新界面（不再等系统字体安装完成：字体导入 / 放入 Fonts 文件夹后立刻可见）
    applyScanUI();

    // 后台把 Fonts 里的字体安装到系统：安装结果只影响提示与「系统已安装」名单，不阻塞列表刷新
    try {
        FontFolder.ensureInstalled(records, scanFolder, function (instRes) {
            // 只有最新一轮扫描的回执才能更新「已安装」名单，避免慢回调覆盖新扫描结果
            if (g_lastFontScanRecords === records) {
                try {
                    var failedFiles = Object.create(null);
                    if (instRes && instRes.failed) {
                        for (var ff = 0; ff < instRes.failed.length; ff++) {
                            var failItem = instRes.failed[ff];
                            var failName = failItem && (failItem.file || failItem);
                            if (failName) failedFiles[String(failName).toLowerCase()] = true;
                        }
                    }
                    var usableRecords = [];
                    for (var ur = 0; ur < records.length; ur++) {
                        var recFile = String(records[ur] && records[ur].file || "").toLowerCase();
                        if (failedFiles[recFile]) continue;
                        usableRecords.push(records[ur]);
                    }
                    setHostFontNames(usableRecords);
                } catch (eUse) { }
            }
            if (instRes && (instRes.error || (instRes.failed && instRes.failed.length))) {
                var instErr = "";
                if (instRes.error) {
                    instErr = String(instRes.error);
                    ftDebug("[漫嵌] 自动安装字体提示：" + instErr);
                } else {
                    var firstFail = instRes.failed[0];
                    var failLabel = (firstFail && (firstFail.file || firstFail)) || "";
                    instErr = "部分字体安装失败：" + failLabel + (instRes.failed.length > 1 ? (" 等 " + instRes.failed.length + " 个") : "");
                    ftDebug("[漫嵌] 部分字体自动安装失败：" + JSON.stringify(instRes.failed));
                }
                try { showToast("字体自动安装失败：" + String(instErr).slice(0, 120), "warn"); } catch (eInstToast) { }
            }
            if (instRes && instRes.added && instRes.added.length) {
                showToast("已安装 " + instRes.added.length + " 个字体到系统");
                try { cs.evalScript("ps_refreshFonts()", function () { }); } catch (eR) { }
            }
        });
    } catch (eInst) {
        ftDebug("[漫嵌] 自动安装字体出错：" + eInst);
    }
}

// ========== Fonts 文件夹自动监听：文件增删后自动更新字体列表 ==========
var g_fontsFolderSig = "";
var g_fontsWatchTimer = null;
var g_fontsWatchPending = null;
var g_fontsWatchPendingAt = 0;
var g_fontsWatchForce = false;

function fontFolderSignatureNow(force) {
    if (typeof FontFolder === "undefined" || !FontFolder || typeof FontFolder.signature !== "function") return "";
    var folder = getFontsFolderPath();
    if (!folder) return "";
    try { return FontFolder.signature(folder, !!force); } catch (e) { return ""; }
}

var g_lastBaselineAt = 0;
function refreshFontsFolderBaseline(force) {
    // 同一次同步/重扫流程里可能连续调用两次，短时间内的重复基线刷新直接合并
    var now = Date.now();
    if (!force && g_lastBaselineAt && now - g_lastBaselineAt < 250 && g_fontsFolderSig) {
        g_fontsWatchPending = null;
        return;
    }
    g_lastBaselineAt = now;
    g_fontsFolderSig = fontFolderSignatureNow();
    g_fontsWatchPending = null;
    ftRearmFontsFolderFsWatch();
}

// ---------- fs.watch：文件系统事件触发，字体放进 Fonts 文件夹后立刻刷新（事件驱动，不持续轮询） ----------
var g_fontsFsWatchers = [];
var g_fontsFsWatchMap = Object.create(null);
var g_fontsFsDebounce = null;

function ftCloseFontsFolderFsWatch() {
    for (var i = 0; i < g_fontsFsWatchers.length; i++) {
        try { g_fontsFsWatchers[i].close(); } catch (eC) { }
    }
    g_fontsFsWatchers = [];
    g_fontsFsWatchMap = Object.create(null);
}

function ftRearmFontsFolderFsWatch() {
    var fs = null;
    try { fs = require("fs"); } catch (eFs) { fs = null; }
    if (!fs || typeof fs.watch !== "function") return;
    var dir = "";
    try { dir = String(getFontsFolderPath() || "").replace(/\\/g, "/").replace(/\/+$/, ""); } catch (eDir) { dir = ""; }
    if (!dir) return;
    // 增量维护监听：目录集合没变时只保留已有 watcher，不反复关闭重开（减少资源抖动）
    var desired = Object.create(null);
    desired[dir.toLowerCase()] = dir;
    try {
        var names = fs.readdirSync(dir);
        for (var i = 0; i < names.length; i++) {
            var nm = names[i];
            if (!nm || nm.charAt(0) === ".") continue;
            var fp = dir + "/" + nm;
            try { if (fs.statSync(fp).isDirectory()) desired[fp.toLowerCase()] = fp; } catch (eS) { }
        }
    } catch (eR) { }
    // 关闭已不存在目录的 watcher
    for (var k in g_fontsFsWatchMap) {
        if (!Object.prototype.hasOwnProperty.call(g_fontsFsWatchMap, k)) continue;
        if (desired[k]) continue;
        try { g_fontsFsWatchMap[k].close(); } catch (eClose) { }
        delete g_fontsFsWatchMap[k];
    }
    // 为新目录添加 watcher
    function addWatch(d) {
        var key = d.toLowerCase();
        if (g_fontsFsWatchMap[key]) return;
        try {
            var w = fs.watch(d, { persistent: false }, function (evt, filename) {
                // 字体文件被同名覆盖时目录 mtime 不变，需要强制校验文件状态；
                // 仅 JSON 变化时走目录缓存分支（缓存里会额外 stat JSON 文件），避免每次保存都全量扫盘。
                var nm = String(filename || "");
                var needForce = !nm || /\.(ttf|otf|ttc|otc)$/i.test(nm) || !/\.json$/i.test(nm);
                ftScheduleFontsFolderRescan(120, needForce);
            });
            if (w && typeof w.on === "function") {
                w.on("error", function () {
                    try { w.close(); } catch (eWc) { }
                    if (g_fontsFsWatchMap[key] === w) delete g_fontsFsWatchMap[key];
                });
            }
            g_fontsFsWatchMap[key] = w;
            g_fontsFsWatchers.push(w);
        } catch (eW) { }
    }
    for (var dk in desired) {
        if (Object.prototype.hasOwnProperty.call(desired, dk)) addWatch(desired[dk]);
    }
    // 同步数组引用（清理已关闭的 watcher）
    var nextList = [];
    for (var mk in g_fontsFsWatchMap) {
        if (Object.prototype.hasOwnProperty.call(g_fontsFsWatchMap, mk)) nextList.push(g_fontsFsWatchMap[mk]);
    }
    g_fontsFsWatchers = nextList;
}

// 文件系统事件触发后：合并短时间内的多次变化，签名确实变了才扫描
function ftScheduleFontsFolderRescan(delay, force) {
    if (force) g_fontsWatchForce = true;
    if (g_fontsFsDebounce) clearTimeout(g_fontsFsDebounce);
    g_fontsFsDebounce = setTimeout(function () {
        g_fontsFsDebounce = null;
        if (g_scanBusy) { ftScheduleFontsFolderRescan(200, g_fontsWatchForce); return; }
        var useForce = g_fontsWatchForce;
        g_fontsWatchForce = false;
        // 字体文件可能被原地覆盖（目录 mtime 不变），需要时强制读一次真实文件状态
        var sig = fontFolderSignatureNow(useForce);
        if (!sig || sig === g_fontsFolderSig) return;
        g_fontsFolderSig = sig;
        g_fontsWatchPending = null;
        rescanFontsFolderFromWatcher();
    }, delay || 260);
}

function rescanFontsFolderFromWatcher() {
    // quiet=true：增量更新列表，不整表重绘、不自动滚动 / 折叠展开字体组，避免界面跳动
    // 后台监听只刷新界面，不再弹提示打扰用户
    refurFontags(false, true, function () {
        refreshFontsFolderBaseline();
    }, false, true);
}

// 回到面板 / 切回前台时补检一次（防止后台时 fs.watch 事件或轮询被系统/Chromium 节流而漏掉）
function ftCheckFontsFolderOnFocus() {
    try { if (document.hidden) return; } catch (eH) { }
    if (g_scanBusy) return;
    // 切回前台时强制绕过高频目录缓存，能发现后台期间被同名覆盖的字体文件
    var sig = fontFolderSignatureNow(true);
    if (!sig || sig === g_fontsFolderSig) return;
    g_fontsFolderSig = sig;
    g_fontsWatchPending = null;
    rescanFontsFolderFromWatcher();
}

function startFontsFolderWatcher() {
    if (g_fontsWatchTimer) return;
    if (typeof FontFolder === "undefined" || !FontFolder || typeof FontFolder.signature !== "function") return;
    var sig0 = fontFolderSignatureNow();
    if (!sig0) return; // 浏览器预览没有 Node 时不启动
    g_fontsFolderSig = sig0;
    // 优先只用 fs.watch 事件驱动（不持续轮询扫描目录，内存 / CPU 开销更低）；
    // 只有环境没有 fs.watch 时才退回低频轮询
    var hasFsWatch = false;
    try {
        var fsMod = require("fs");
        hasFsWatch = !!(fsMod && typeof fsMod.watch === "function");
    } catch (eFsWatch) { hasFsWatch = false; }
    ftRearmFontsFolderFsWatch();
    if (hasFsWatch) return;
    if (typeof setInterval !== "function") return;
    g_fontsWatchTimer = setInterval(function () {
        var sig = fontFolderSignatureNow();
        if (!sig) return;
        if (sig === g_fontsFolderSig) {
            g_fontsWatchPending = null;
            return;
        }
        if (g_scanBusy) return;
        if (g_fontsWatchPending !== sig) {
            g_fontsWatchPending = sig;
            g_fontsWatchPendingAt = Date.now();
            return;
        }
        if (Date.now() - g_fontsWatchPendingAt < 600) return;
        g_fontsFolderSig = sig;
        g_fontsWatchPending = null;
        rescanFontsFolderFromWatcher();
    }, 3000);
}

try {
    $(window).on("focus.ftFontsWatch", function () { ftCheckFontsFolderOnFocus(); });
    document.addEventListener("visibilitychange", function () {
        try { if (!document.hidden) ftCheckFontsFolderOnFocus(); } catch (eVis) { }
    });
} catch (eWatchBind) { }

function showfontages() {
    // 字体已经读到了，之后才能判断「自定义」大类里的标签有没有被用过
    g_fontsLoadedOnce = true;

    fontagasToHTML(fontages);
    ftRenderLibEmptyTip();

    // chooserToHTML 会把所有标签复选框重建为「全选」，先保存再恢复，
    // 否则扫描新增 / 刷新 / 恢复备份后用户的筛选条件会被静默重置
    var barStates = captureBarStates();
    tagFliter_barRefur();
    chooserToHTML();
    applyBarStates(barStates);
    applyBarVisibility();
    // 按恢复后的勾选/隐藏状态筛一遍，否则被隐藏标签的字体在上次退出后还会冒出来
    try {
        getbooList();
    } catch (e) {
        ftDebug("首次筛选失败：" + e);
    }
    // 使用 requestAnimationFrame 替代长延迟 setTimeout，在下次重绘后执行
    requestAnimationFrame(function () {
        requestAnimationFrame(function () {
            showOverHeightBut();
        });
    });
    refWindowSize();

    // 字体、标签池都就绪了：再清掉老版本留下、从没用过的空「自定义」大类
    // （放在最后，删掉后重建标签栏 / 标签管理时用的是最新的标签池）
    if (typeof dropEmptyLegacyUserGroup === "function") dropEmptyLegacyUserGroup();
}

// Fonts 字体库为空时在主列表给出持久引导（列表被重建后由 showfontages 重新追加）
function ftRenderLibEmptyTip() {
    var $list = $(".fontlist");
    if (!$list.length) return;
    $list.find(".lib-empty-tip").remove();
    var libEmpty = (ftCountLibraryFonts() === 0);
    // 字体库为空（例如恢复默认后）：隐藏空的标签筛选栏，主界面只保留居中的安装引导
    $("body").toggleClass("ft-lib-empty", libEmpty);
    if (!libEmpty) return;
    var html = '<div class="empty_tip lib-empty-tip">' +
        '<div class="lib-empty-title">请先安装字体</div>' +
        '<ol class="lib-empty-steps"><li><b>1</b><span>将字体拖入插件</span></li><li><b>2</b><span>打开文件夹，字体拖入自动扫描</span></li><li><b>3</b><span>导入备份恢复</span></li></ol>' +
        '<div class="lib-empty-actions">' +
        '<button type="button" class="lib-empty-btn lib-empty-import-font" title="打开 Fonts 字体文件夹，把字体文件拖进去即可自动安装"><span class="ft_ico ft_ico_open" aria-hidden="true"></span><span class="lib-empty-label">打开文件夹</span></button>' +
        '<button type="button" class="lib-empty-btn lib-empty-import-backup" title="从备份 zip 导入设置与字体库"><span class="ft_ico ft_ico_import" aria-hidden="true"></span><span class="lib-empty-label">导入备份</span></button>' +
        '</div></div>';
    $list.append(html);
}

// 空库引导：导入字体 = 打开 Fonts 文件夹（拖入字体自动安装）；导入备份 = 选择 zip 走恢复流程
$(document).on("click", ".lib-empty-import-font", function (e) { e.preventDefault(); ftOpenFontsFolder(); });
$(document).on("click", ".lib-empty-import-backup", function (e) { e.preventDefault(); if (typeof ftPickBackupZip === "function") ftPickBackupZip(); });

function showOverHeightBut() {
    // 主界面被设置页/检测页盖住时，标签栏量不到真实高度（scrollHeight 恒为 0），
    // 这时如果照常判断会把「展开/收起」按钮永久隐藏掉。先记个标记，等回到主界面再量。
    if (!$(".page1").is(":visible")) {
        g_overHeightDirty = true;
        return;
    }
    g_overHeightDirty = false;

    $(".bottom_bar").each(function () {
        // 单行标签的高度（随字号变化），超过它才需要展开/收起按钮
        var rowH = 0;
        var $chip = $(this).find(".chooser, .chooser_all").first();
        if ($chip.length) rowH = Math.ceil($chip.outerHeight(true));
        var limit = rowH ? rowH + 12 : 29;

        if ($(this).get(0).scrollHeight > limit) {
            $(this).siblings().filter(".bar_switch").removeClass("hide");
        }
        else {
            $(this).siblings().filter(".bar_switch").addClass("hide");
        }

    })
}


// 轻量级字体对象复制（替代 $.extend(true, {}, ...) 深拷贝）
function copyFont(f) {
    var out = {
        name: f.name,
        family: f.family,
        postScriptName: f.postScriptName,
        style: f.style,
        firstname: f.firstname,
        tags_lang: f.tags_lang ? f.tags_lang.slice() : [],
        tags_vendor: f.tags_vendor ? f.tags_vendor.slice() : [],
        tags_user: f.tags_user ? f.tags_user.slice() : [],
        tags_favorite: !!f.tags_favorite,
        _file: f._file || "",
        _relPath: f._relPath || "",
        _visiable: f._visiable,
        _id: f._id,
        _type: f._type
    };
    // 用户新建的标签大类字段（tags_c1、tags_c2 …）也要跟着复制，否则移动 / 备份会丢数据
    for (var k in f) {
        if (k.indexOf("tags_") !== 0) continue;
        if (out[k] !== undefined) continue;
        if ($.isArray(f[k])) out[k] = f[k].slice();
    }
    return out;
}



// ========== 无损 DOM 重排 ==========
// 更新组头中的字体数量显示（根据当前筛选条件显示可见字体数量）
function _updateGroupNumbers() {
    $(".group").each(function () {
        var count = $(this).children(".fontitem:not(.groupItem):not(.hide)").length;
        $(this).find(".font_number").text(count);
    });
}

// 保存所有组的展开/收起状态（按 groupName 索引）
function saveGroupStates(container) {
    var states = {};
    $(container || ".fontlist").children(".group_inp").each(function () {
        var $group = $(this).next(".group");
        var gname = $group.find(".groupItem").first().attr("font_group_name");
        if (gname) {
            states[gname] = this.checked; // true=收起, false=展开
        }
    });
    return states;
}

// 恢复组的展开/收起状态
function restoreGroupStates(states, container) {
    if (!states) return;
    $(container || ".fontlist").children(".group_inp").each(function () {
        var $group = $(this).next(".group");
        var gname = $group.find(".groupItem").first().attr("font_group_name");
        if (gname && states.hasOwnProperty(gname)) {
            this.checked = states[gname];
        }
    });
}


// HTML 转义（字体列表 / 字体组模板共用）
var FT_HTML_ESC_RE = /[&<>"']/g;
var FT_HTML_ESC_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
function ftEscHtml(s) {
    var str = String(s === undefined || s === null ? "" : s);
    return str.replace(FT_HTML_ESC_RE, function (ch) { return FT_HTML_ESC_MAP[ch]; });
}

// 把界面文案按当前界面语言（简/繁）转换；用于位于 i18n 跳过区域（如搜索结果容器）里的界面文字
function ftUiT(s) {
    try {
        if (window.ftUI && typeof window.ftUI.T === "function") return window.ftUI.T(s);
    } catch (e) { }
    return String(s === undefined || s === null ? "" : s);
}

// 搜索结果中高亮直接匹配到的文字片段（转义后插入 <mark>）
function ftSearchHighlightHtml(text, keyword) {
    var raw = String(text === undefined || text === null ? "" : text);
    var kw = String(keyword === undefined || keyword === null ? "" : keyword);
    if (!kw) return ftEscHtml(raw);
    var lower = raw.toLowerCase();
    var kl = kw.toLowerCase();
    if (!kl) return ftEscHtml(raw);
    var out = [];
    var pos = 0;
    var idx;
    while ((idx = lower.indexOf(kl, pos)) !== -1) {
        if (idx > pos) out.push(ftEscHtml(raw.slice(pos, idx)));
        out.push('<mark class="ft_search_hit">' + ftEscHtml(raw.slice(idx, idx + kw.length)) + "</mark>");
        pos = idx + kw.length;
    }
    out.push(ftEscHtml(raw.slice(pos)));
    return out.join("");
}

// 单个字体项 HTML：整份重绘与 Fonts 文件夹增量更新共用，保证结构完全一致
function fontItemHtml(font) {
    var esc = ftEscHtml;
    var str1 = ' font_name="' + esc(font.name) + '" ';
    str1 += ' font_family="' + esc(font.family) + '" ';
    str1 += ' font_display="' + esc(font.displayName || font.family || "") + '" ';
    str1 += ' font_postscriptname="' + esc(font.postScriptName) + '" ';
    str1 += ' font_style="' + esc(font.style) + '" ';
    str1 += ' id="fid' + font._id + '" ';
    var faceAlias = ftFontFaceAlias(font);
    str1 += ' data-face-alias="' + esc(faceAlias) + '" ';
    var strf = ftFontInlineCss(font, faceAlias);
    str1 += ' style="' + esc(strf) + '" ';

    var favClass = font.tags_favorite ? ' faved' : '';
    var favItemClass = font.tags_favorite ? ' faved-item' : '';
    var starIcon = font.tags_favorite ? 'fa-star' : 'fa-star-o';

    // 名称（字族）与预览文字各占一个 span：切换「名称 / 预览」只切 body.ft-view-preview 类，
    // 不需要逐行改写文字、不重建节点、不触发整页重绘；预览文字变化时只更新隐藏的 .ft_lpreview
    return '<div class="fontitem' + favItemClass + '"' + str1 + ">\n" +
        '<span class="ft_lname">' + esc(font.displayName || font.family || font.name || "") + '<\/span>' +
        '<span class="ft_lpreview"><\/span>' +
        ' <div class="opbar"><i class="fa fa-folder-open-o act_buttom act_apply" title="定位字体"><\/i><i class="fa fa-info-circle act_buttom act_info" title="字体信息"><\/i><i class="fa ' + starIcon + ' act_buttom act_fav' + favClass + '" title="收藏字体"><\/i> <\/div>'
        + '<\/div>';
}

// 字体组（input.group_inp + div.group 两段 HTML，结构必须保持相邻）
function fontGroupHtml(gid, item) {
    var esc = ftEscHtml;
    var gFonts = item.fonts || [];
    var f0 = gFonts.length ? gFonts[0] : null;
    var o = {
        group_id: gid,
        font_name: f0 ? f0.name : item.groupName,
        font_style: f0 ? f0.style : "",
        font_family: f0 ? f0.family : item.groupName,
        font_postscriptname: f0 ? f0.postScriptName : "",
        group_style: f0 ? ftFontCssFamily(f0) : "inherit",
        group_alias: f0 ? ftFontFaceAlias(f0) : "",
        font_group_name: item.groupName,
        font_number: gFonts.length
    };
    var inner = [];
    if (!gFonts.length) {
        inner.push('<div class="group_empty">空组 · 把字体拖到这里就能放进来</div>');
    }
    for (var z = 0; z < gFonts.length; z++) {
        inner.push(fontItemHtml(gFonts[z]));
    }
    var attrs = ' font_style="' + esc(o.font_style) + '"'
        + ' font_group_name="' + esc(o.font_group_name) + '"'
        + ' font_name="' + esc(o.font_name) + '"'
        + ' font_family="' + esc(o.font_family) + '"'
        + ' font_postscriptname="' + esc(o.font_postscriptname) + '"'
        + ' data-face-alias="' + esc(o.group_alias) + '"';
    return '<input type="checkbox" id="cgroup' + gid + '" checked="checked" class="group_inp">'
        + '<div class="group" id="group' + gid + '">'
        + '<label for="cgroup' + gid + '">'
        + '<div class="fontitem groupItem" ' + attrs + ' style="font-family: ' + esc(o.group_style) + ' ;">'
        + '<span> ' + esc(o.font_group_name) + ' </span>'
        + '<span class="font_number">' + esc(o.font_number) + '</span>'
        + '<div class="opbar"><i class="fa fa-folder-open-o act_buttom act_group_locate" title="定位字体组"></i><i class="fa fa-info-circle act_buttom act_info" title="字体组信息"></i><i class="fa fa-star-o act_buttom act_fav" title="收藏字体组"></i></div>'
        + '</div></label>'
        + inner.join("")
        + '</div>';
}

// niceScroll.resize() 会同步读取 scrollHeight/offsetHeight；刚写入 1500+ 行 DOM 后立刻调用会强制整表同步布局。
// 合并到下一帧统一 resize（多次重绘共用同一个 rAF），避免阻塞重绘 / 搜索输入响应。
var g_niceScrollResizeRaf = 0;
function ftScheduleNiceScrollResize() {
    if (g_niceScrollResizeRaf) return;
    g_niceScrollResizeRaf = requestAnimationFrame(function () {
        g_niceScrollResizeRaf = 0;
        var listEls = document.querySelectorAll(".fontlist, .fontlist_search");
        for (var li = 0; li < listEls.length; li++) {
            var el = listEls[li];
            if (!el.getClientRects || el.getClientRects().length === 0) continue;
            var $el = $(el);
            var ns = $el.getNiceScroll && $el.getNiceScroll();
            if (ns && ns.length && typeof ns.resize === "function") ns.resize();
        }
    });
}

function fontagasToHTML(fontagesIn, HTMLnode) {
    HTMLnode = typeof HTMLnode !== 'undefined' ? HTMLnode : ".fontlist";
    var $container = $(HTMLnode);

    var isMainList = (HTMLnode === ".fontlist");
    // 重绘前记录滚动位置与组的展开状态，避免每次操作后列表跳回顶部、组全部收起。
    // 搜索结果容器总是显示在顶部，不读 scrollTop / 不扫主列表：对可见的 1500+ 行列表读 scrollTop
    // 会强制同步布局，是搜索结果刷新卡顿的主要来源。
    var prevScroll = isMainList ? $container.scrollTop() : 0;
    if (isMainList) {
        var prevGroupStates = saveGroupStates(".fontlist");
        for (var gk in prevGroupStates) {
            g_groupStates[gk] = prevGroupStates[gk];
        }
    }

    var groupCounter = 0;

    // 整份列表一次写入：模板与增量更新共用，保证 DOM 结构完全一致
    var parts = [];

    for (var i = 0; i < fontagesIn.list.length; i++) {
        var item = fontagesIn.list[i];
        if (!item) continue;

        if (item._type == "font") {
            parts.push(fontItemHtml(item));
            continue;
        }
        if (item._type != "group") continue;

        var gFonts = item.fonts || [];
        // 空组只在主列表里显示（搜索结果里没有字体就没必要出现）
        if (!gFonts.length && HTMLnode !== ".fontlist") continue;

        groupCounter++;
        // input.group_inp 必须紧跟 div.group，restoreGroupStates 依赖这个结构
        parts.push(fontGroupHtml(groupCounter, item));
    }

    // 整份列表一次写入：DOM 插入次数从「字体数」降到 1
    $container.html(parts.join(""));
    if (isMainList) {
        // 新写入的 HTML 已带正确字族名，只需做重名消歧，避免整表回写 1500+ 个 textContent
        if (typeof ftPrepareLabelsForRenderedContainer === "function") ftPrepareLabelsForRenderedContainer($container);
        else if (typeof markFontNameLabelsDirty === "function") markFontNameLabelsDirty();
    } else if (typeof ftInvalidatePreviewSpans === "function") {
        ftInvalidatePreviewSpans();
    }


    // 只有主列表重绘才应用全局视图设置；搜索结果只需刷新搜索容器自己的显示方式，
    // 否则每次搜索都会把主列表上千个字体项的文字和重名检测全部重算一遍
    if (isMainList) {
        rufSetting();
    } else {
        applyFontViewModeToItems($container.find(".fontitem"), $container);
    }

    // 恢复组的展开/收起状态
    if (isMainList) {
        restoreGroupStates(g_groupStates, ".fontlist");
        if (typeof updateSpeadButtonTitle === "function") updateSpeadButtonTitle();
    }

    // 恢复滚动位置（搜索列表总是从顶部开始）
    if (isMainList && prevScroll > 0) {
        $container.scrollTop(prevScroll);
    }
    // niceScroll.resize() 会同步读取 scrollHeight/offsetHeight；刚写入上千行 DOM 后立刻调用会强制同步整表布局。
    // 合并到下一帧统一 resize，避免阻塞重绘 / 搜索输入响应。
    // 虚拟滚动：按当前字号实测一行高度，写进 CSS 变量给屏幕外行占位（content-visibility: auto）
    try {
        var rowEl = $container.find(".fontitem:not(.groupItem)")[0];
        if (rowEl && rowEl.offsetHeight > 0) {
            document.body.style.setProperty("--ft-row-h", (rowEl.offsetHeight + 4) + "px");
        }
    } catch (eRowH) { }
    ftScheduleNiceScrollResize();

    // @font-face 规则已一次性注入；这里绑定组头悬停预热（首次展开不再动态注入样式或重建列表）
    try { if (typeof ftObserveFontItems === "function") ftObserveFontItems($container[0]); } catch (eObs) { }
    bindFontListEvents($container);
}

// ========== 外部字体文件拖入导入（主界面） ==========
// 浏览器 / CEP 通过 FileReader 读取拖入文件为 ArrayBuffer，再交给 FontFolder.importFontFiles()
// 复制到外层 Fonts 字体库；File API 不依赖 CEP 的 file.path，兼容真机与预览。
var g_ftFileDropDepth = 0;

function ftFileDragData(e) {
    var oe = (e && e.originalEvent) ? e.originalEvent : e;
    return (oe && oe.dataTransfer) ? oe.dataTransfer : null;
}
function ftIsFileDragEvent(e) {
    var dt = ftFileDragData(e);
    if (!dt) return false;
    var types = dt.types || [];
    for (var i = 0; i < types.length; i++) {
        if (String(types[i]).toLowerCase() === "files") return true;
    }
    try {
        if (dt.files && dt.files.length > 0) return true;
    } catch (eFiles) { }
    return false;
}
function ftDropOverlayVisible(show) {
    var $ov = $("#ft_font_drop_overlay");
    if (!$ov.length) return;
    $ov.toggleClass("show", !!show).attr("aria-hidden", show ? "false" : "true");
}
function ftCanDropFontFiles() {
    try {
        var pg = currentAppPage();
        return pg === "main" || pg === "settings";
    } catch (ePage) { return false; }
}

// 设置页「字体库」与「OCR 生成图层字体」联动刷新（导入、删除、外部 Fonts 变化后调用）
function ftRefreshSettingFontsUI() {
    if (typeof updateFontLibCardInfo === "function") updateFontLibCardInfo();
    if (typeof fillOcrGenerateFontPicker === "function") fillOcrGenerateFontPicker();
}

function ftImportDroppedFontFiles(fileList, options) {
    var files = [];
    try {
        if (fileList) {
            for (var i = 0; i < fileList.length; i++) files.push(fileList[i]);
        }
    } catch (eList) { }
    if (!files.length) return;
    if (typeof FontFolder === "undefined" || !FontFolder || typeof FontFolder.importFontFiles !== "function" ||
        typeof require !== "function") {
        showToast("当前环境不支持导入字体", "warn");
        return;
    }
    var folder = getFontsFolderPath();
    if (!folder) {
        showToast("未找到 Fonts 字体文件夹", "error");
        return;
    }
    var accepted = [];
    var skippedOther = [];
    for (var fi = 0; fi < files.length; fi++) {
        var f = files[fi];
        var name = String((f && f.name) || "");
        if (!/\.(ttf|otf|ttc|otc)$/i.test(name)) {
            skippedOther.push(name || "未命名文件");
            continue;
        }
        accepted.push(f);
    }
    if (!accepted.length) {
        showToast("请拖入字体文件（ttf/otf/ttc/otc）", "warn");
        return;
    }
    var items = [];
    var readFailed = [];
    var idx = 0;
    function finishAll() {
        if (!items.length) {
            showToast("读取拖入的字体文件失败", "warn");
            return;
        }
        var res = null;
        try {
            res = FontFolder.importFontFiles(folder, items);
        } catch (eImp) {
            ftDebug("[漫嵌] 导入字体失败：" + eImp);
            res = { ok: false, imported: [], skipped: [], failed: [{ name: "", error: String(eImp) }], error: String(eImp) };
        }
        if (!res || res.error) {
            showToast("导入字体失败：" + ((res && res.error) || "未知错误"), "error");
            return;
        }
        var imported = res.imported || [];
        var skipped = res.skipped || [];
        var failed = res.failed || [];
        if (!imported.length) {
            var reason = (skipped[0] && skipped[0].reason) || (failed[0] && failed[0].error) || "没有新增字体";
            var totalNo = skippedOther.length + skipped.length + failed.length + readFailed.length;
            showToast("没有导入新字体：" + reason + (totalNo > 1 ? "（共 " + totalNo + " 个未导入）" : ""), "warn");
            return;
        }
        var keepPage = !!(options && options.keepPage) ||
            (typeof currentAppPage === "function" && currentAppPage() !== "main");
        refurFontags(false, keepPage, function () {
            refreshFontsFolderBaseline();
            if (typeof ftRefreshSettingFontsUI === "function") ftRefreshSettingFontsUI();
            var skipTotal = skippedOther.length + skipped.length + failed.length + readFailed.length;
            var msg = "已导入 " + imported.length + " 个字体" + (skipTotal > 0 ? ("，跳过/失败 " + skipTotal + " 个") : "");
            showToast(msg);
        }, false, false);
    }
    function nextRead() {
        if (idx >= accepted.length) { finishAll(); return; }
        var file = accepted[idx++];
        var reader = null;
        try { reader = new FileReader(); } catch (eReader) { readFailed.push(String(file && file.name || "")); nextRead(); return; }
        reader.onload = function () {
            try { items.push({ name: String(file.name || ""), data: reader.result }); }
            catch (ePush) { readFailed.push(String(file.name || "")); }
            nextRead();
        };
        reader.onerror = function () {
            readFailed.push(String(file.name || ""));
            nextRead();
        };
        try {
            reader.readAsArrayBuffer(file);
        } catch (eRead) {
            readFailed.push(String(file.name || ""));
            nextRead();
        }
    }
    nextRead();
}

$(document).on("dragenter.ftFontDrop", function (e) {
    if (!ftIsFileDragEvent(e)) return;
    // 文件拖拽阻止浏览器默认行为（避免把文件当页面打开）；仅主界面显示“松开导入”提示
    e.preventDefault();
    if (!ftCanDropFontFiles()) return;
    g_ftFileDropDepth++;
    ftDropOverlayVisible(true);
});
$(document).on("dragover.ftFontDrop", function (e) {
    if (!ftIsFileDragEvent(e)) return;
    e.preventDefault();
    var dt = ftFileDragData(e);
    try { dt.dropEffect = ftCanDropFontFiles() ? "copy" : "none"; } catch (eDropEffect) { }
});
$(document).on("dragleave.ftFontDrop", function (e) {
    if (!ftIsFileDragEvent(e)) return;
    if (g_ftFileDropDepth > 0) g_ftFileDropDepth--;
    if (g_ftFileDropDepth <= 0) {
        g_ftFileDropDepth = 0;
        ftDropOverlayVisible(false);
    }
});
$(document).on("drop.ftFontDrop", function (e) {
    if (!ftIsFileDragEvent(e)) return;
    e.preventDefault();
    g_ftFileDropDepth = 0;
    ftDropOverlayVisible(false);
    if (!ftCanDropFontFiles()) {
        showToast("请回到字体列表或设置页拖入字体文件", "warn");
        return;
    }
    var dt = ftFileDragData(e);
    var files = dt ? dt.files : null;
    ftImportDroppedFontFiles(files, { keepPage: currentAppPage() !== "main" });
});

// ========== 设置页「字体库」卡片 ==========
// 统计 Fonts 字体库里的字体数量（按字体条目算，不是文件夹数量）
function ftCountLibraryFonts() {
    var count = 0;
    try {
        var list = (typeof fontages !== "undefined" && fontages && fontages.list) ? fontages.list : [];
        function walk(arr) {
            for (var i = 0; i < arr.length; i++) {
                var it = arr[i];
                if (!it) continue;
                if (it._type === "group" || it.fonts) walk(it.fonts || []);
                else if (it.postScriptName || it._type === "font") count++;
            }
        }
        walk(list);
    } catch (e) { count = 0; }
    return count;
}

// 字体库卡片：只更新字体计数（路径行已删除，悬停图标/标题提示可把字体拖入插件界面安装）
function updateFontLibCardInfo() {
    var $card = $("#font_lib_card");
    if (!$card.length) return;
    var count = ftCountLibraryFonts();
    $("#font_lib_count").text(count + " 个字体");
    $card.toggleClass("is-empty", count === 0);
}

// 通过系统资源管理器打开 Fonts 文件夹（方便用户直接把字体文件拖/放进去）
function ftOpenFontsFolder() {
    var folder = "";
    try { folder = getFontsFolderPath(); } catch (eF) { folder = ""; }
    if (!folder) {
        showToast("未找到 Fonts 字体文件夹", "warn");
        return false;
    }
    var ok = false;
    try {
        if (typeof openFolderWithDefaultManager === "function") ok = openFolderWithDefaultManager(folder, false);
    } catch (eOpen) { ok = false; }
    if (!ok) {
        showToast("请手动打开 Fonts 文件夹：" + folder.replace(/\//g, "\\"), "warn");
    }
    return ok;
}

$(document).on("click", "#font_lib_open_btn", function (e) {
    e.preventDefault();
    ftOpenFontsFolder();
});

// 「卸载字体」：卸载已不在 Fonts 文件夹里的（由插件装进系统的）字体
function ftUninstallMissingFonts() {
    var cp = null;
    try { cp = (typeof require === "function") ? require("child_process") : null; } catch (eCp) { cp = null; }
    if (!cp) { showToast("当前环境不支持卸载字体（缺少 Node）", "warn"); return; }
    var launch = (window.FTLocalService && window.FTLocalService.pythonLaunch)
        ? window.FTLocalService.pythonLaunch(ftProgramBaseDir(), {}) : null;
    if (!launch || !launch.exe) { showToast("找不到内置 Python 运行时", "error"); return; }
    var script = String(ftProgramBaseDir() || "").replace(/\\/g, "/") + "/tools/font_install.py";
    var cachePath = getConfigDir() + "/font-install-cache.json";
    var fontsDir = getFontsFolderPath();
    if (!fontsDir) { showToast("未找到 Fonts 字体文件夹", "error"); return; }
    var args = [script, "--prune", cachePath, fontsDir];
    try {
        cp.execFile(launch.exe, args, { env: launch.env, timeout: 120000, maxBuffer: 1024 * 1024 }, function (err, stdout, stderr) {
            var out = String(stdout || "").trim();
            var obj = null;
            try { obj = JSON.parse(out); } catch (eP) { obj = null; }
            if (!obj) {
                showToast("卸载字体失败：" + String(stderr || (err && err.message) || err || "没有返回结果").slice(0, 160), "error");
                return;
            }
            if (!obj.ok && obj.error) { showToast("卸载字体失败：" + String(obj.error).slice(0, 160), "error"); return; }
            var n = (obj.removed && obj.removed.length) || 0;
            if (n > 0) {
                showToast("已卸载 " + n + " 个不在 Fonts 文件夹里的字体");
                try { cs.evalScript("ps_refreshFonts()", function () { }); } catch (eR) { }
            } else {
                showToast("没有需要卸载的字体");
            }
        });
    } catch (e) { showToast("卸载字体失败：" + e, "error"); }
}

$(document).on("click", "#font_lib_uninstall_btn", function (e) {
    e.preventDefault();
    ftUninstallMissingFonts();
});

// 字体列表交互事件统一委托到 document，只绑定一次：
// 以前每次重绘都给上千个字体项逐个绑定 click/mousedown/contextmenu/drag 等事件（上万次绑定），
// 既拖慢整表重绘/搜索，又在重绘时反复创建销毁大量闭包。委托后列表重绘不再重复绑定任何项级事件。
var g_fontListDelegatesBound = false;
function ftBindFontListDelegates() {
    // 操作栏图标按下不触发外层字体项的选中/拖拽逻辑（委托一次，替代以前给每个字体项 3 个图标逐个绑定）
    $(document).on("mousedown.ftactstop", ".act_buttom", function (e) { return false; });
    // 字体信息浮层的下拉菜单挂在 body 上：点菜单和下拉按钮以外的地方自动收起
    $(document).on("mousedown.ftinfomenu", function (e) {
        if ($(e.target).closest(".ft_info_menu, .info_pick").length) return;
        if ($(".ft_info_menu").length) {
            $(".ft_info_menu").remove();
            $(".fontitem .info_pick.open").removeClass("open");
        }
    });
    // 点击面板外（Photoshop 画布 / 其它程序）导致面板失焦或隐藏时，同样收起下拉菜单并清除按钮激活态
    $(window).off("blur.ftinfomenu").on("blur.ftinfomenu", function () {
        if (!$(".ft_info_menu").length) return;
        $(".ft_info_menu").remove();
        $(".fontitem .info_pick.open").removeClass("open");
    });
    $(document).off("visibilitychange.ftinfomenu").on("visibilitychange.ftinfomenu", function () {
        if (!document.hidden || !$(".ft_info_menu").length) return;
        $(".ft_info_menu").remove();
        $(".fontitem .info_pick.open").removeClass("open");
    });
    $(document).on("click.ftlistinfo", ".fontlist .act_info, .fontlist_search .act_info", act_info);

    // 收藏星标点击
    $(document).on("click.ftlistfav", ".fontlist .act_fav, .fontlist_search .act_fav", function (e) {
        e.stopPropagation();
        e.preventDefault();
        var $item = $(this).closest(".fontitem");

        if ($item.hasClass("groupItem")) {
            // 组收藏：切换组内所有字体的收藏状态
            var gname = $item.attr("font_group_name");
            var allFaved = true;
            var newState = false;
            // 先检查是否全部已收藏
            for (var i = 0; i < fontages.list.length; i++) {
                if (fontages.list[i]._type === "group" && fontages.list[i].groupName === gname) {
                    for (var j = 0; j < fontages.list[i].fonts.length; j++) {
                        if (!fontages.list[i].fonts[j].tags_favorite) { allFaved = false; break; }
                    }
                    // 全部取反
                    newState = !allFaved;
                    for (var j = 0; j < fontages.list[i].fonts.length; j++) {
                        fontages.list[i].fonts[j].tags_favorite = newState;
                    }
                    break;
                }
            }
            if (newState) {
                setStarState($(this), true);
                $item.addClass("faved-item");
            } else {
                setStarState($(this), false);
                $item.removeClass("faved-item");
            }
            // 同步组内每个字体的星标状态
            var $groupDiv = $item.closest(".group");
            $groupDiv.find(".fontitem:not(.groupItem)").each(function () {
                if (newState) {
                    setStarState($(this).find(".act_fav"), true);
                    $(this).addClass("faved-item");
                } else {
                    setStarState($(this).find(".act_fav"), false);
                    $(this).removeClass("faved-item");
                }
            });
            nowSave();
            getbooList();
        } else {
            var fid = $item.attr("id").slice(3);
            var font = fontages.index(fid);
            if (font) {
                font.tags_favorite = !font.tags_favorite;
                var isNowFaved = font.tags_favorite;
                if (isNowFaved) {
                    setStarState($(this), true);
                    $item.addClass("faved-item");
                } else {
                    setStarState($(this), false);
                    $item.removeClass("faved-item");
                }
                // 如果字体在组内，同步更新组星标
                var $parentGroup = $item.closest(".group");
                if ($parentGroup.length > 0) {
                    var $groupItem = $parentGroup.find(".groupItem");
                    var gname = $groupItem.attr("font_group_name");
                    for (var gi = 0; gi < fontages.list.length; gi++) {
                        if (fontages.list[gi]._type === "group" && fontages.list[gi].groupName === gname) {
                            var allFavedNow = fontages.list[gi].fonts.length > 0;
                            for (var gj = 0; gj < fontages.list[gi].fonts.length; gj++) {
                                if (!fontages.list[gi].fonts[gj].tags_favorite) { allFavedNow = false; break; }
                            }
                            if (allFavedNow) {
                                setStarState($groupItem.find(".act_fav"), true);
                                $groupItem.addClass("faved-item");
                            } else {
                                setStarState($groupItem.find(".act_fav"), false);
                                $groupItem.removeClass("faved-item");
                            }
                            break;
                        }
                    }
                }
                nowSave();
                getbooList();
            }
        }
        return false;
    });


    $(document).on("contextmenu.ftlistctx", ".fontlist .fontitem, .fontlist_search .fontitem", function (e) {
        // 右键交给 mousedown.fontpick 处理（选中字体 / 字体组），这里只屏蔽浏览器原生菜单；
        // 「创建字体组 / 移除」操作在底部操作栏（.editmod）里按选中字体是否已在字体组中动态显示
        e.preventDefault();
        if ($(this).parent().hasClass("fontlist_search") || $(this).hasClass("groupItem")) return false;
        // 如果刚才的右键恰好把唯一选中的字体取消了，这里把它重新选上，保证底部操作栏有操作对象
        if (!$(".fontlist .fontitem.pick:not(.groupItem)").length) {
            $(this).addClass("pick");
            refPickfont();
        }
        return false;
    });


    $(document).on("click.ftgrouplocate", ".fontlist .act_group_locate, .fontlist_search .act_group_locate", function (e) {
        e.preventDefault();
        e.stopPropagation();
        var $gi = $(this).closest(".fontitem.groupItem");
        var gname = String($gi.attr("font_group_name") || "");
        var dir = getFontsFolderPath();
        if (!gname || !dir) return false;
        var folder = String(dir).replace(/\\/g, "/").replace(/\/+$/, "") + "/" + gname;
        var ok = false;
        try { if (typeof openFolderWithDefaultManager === "function") ok = openFolderWithDefaultManager(folder, true); } catch (eOpen) { ok = false; }
        if (!ok) showToast("未找到字体组文件夹：" + folder.replace(/\//g, "\\"), "warn");
        return false;
    });

    $(document).on("click.ftlistapply", ".fontlist .fontitem:not(.groupItem), .fontlist_search .fontitem:not(.groupItem)",

        function (e) {
            // 信息 / 收藏按钮的点击由各自处理器消费（原来直接绑定时 stopPropagation 会阻止冒泡到这里）
            if ($(e.target).closest(".act_info, .act_fav").length) return;
            // 「定位字体」：打开面板内的定位器（可直接输入路径或用应用内选择器选择，不强制打开系统文件管理器）
            if ($(e.target).hasClass("act_apply")) {
                var locFid = ($(this).attr("id") || "").slice(3);
                var locFont = fontages.index(locFid);
                if (locFont) locateFontInFontsFolder(locFont);
                return;
            }
            // Shift + 左键是用来范围多选的，不应用字体
            if (e.shiftKey) return;
            // 左键应用字体时：清除通过右键产生的 pick/pickG 选择，以及定位产生的临时高亮
            $(".pick").removeClass("pick");
            $(".pickG").removeClass("pickG");
            $(".located").removeClass("located");
            g_pickMode = "font";
            refPickfont();

            // 安全转义：防止字体名中的单引号/反斜杠等特殊字符破坏 JS 字符串
            var safePSName = safeEvalArg($(this).attr("font_postscriptname"));
            var safeFamily = safeEvalArg($(this).attr("font_family"));
            var safeStyle = safeEvalArg($(this).attr("font_style"));

            cs.evalScript(
                "ps_applyLayerFont('" + safePSName + "' , '" + safeFamily + "' , '" + safeStyle + "')",
                function (result) {
                    var info = null;
                    try { info = JSON.parse(result); } catch (err) { info = null; }
                    if (!info || info.ok !== false) return;

                    if (info.reason === "no-doc") {
                        showToast("请先打开一个文档", "warn");
                    } else if (info.reason === "not-text") {
                        showToast("当前图层不是文字图层", "warn");
                    } else {
                        showToast("应用字体失败：" + (info.message || "该字体可能不可用"), "error");
                    }
                }
            )
        }
    );

    // 组项左键：交给 label 原生行为展开/收起，不做额外处理

    // ===== Shift 多选 + 取消选择 =====
    // 行 key：字体用 id，字体组用组名
    function rowKey(el) {
        var $el = $(el);
        if ($el.hasClass("groupItem")) return "g:" + ($el.attr("font_group_name") || "");
        return $el.attr("id") || "";
    }

    function listPickRows() {
        return $(".fontlist .fontitem:not(.hide):not(.drag-away)").toArray();
    }

    function rowIndexOfKey(key) {
        var rows = listPickRows();
        for (var i = 0; i < rows.length; i++) {
            if (rowKey(rows[i]) === key) return i;
        }
        return -1;
    }

    function fontsOfGroupRow(el) {
        return $(el).parent().parent().children().filter(".fontitem:not(.groupItem)");
    }

    // 把「起点 → 当前行」之间所有字体都选中（途经的字体组整组选中）
    function selectRangeTo(el) {
        if (!g_pickAnchor) return false;
        var rows = listPickRows();
        var a = rowIndexOfKey(g_pickAnchor.key);
        var b = rows.indexOf(el);
        if (a === -1 || b === -1) return false;

        var lo = Math.min(a, b), hi = Math.max(a, b);
        for (var i = lo; i <= hi; i++) {
            var $r = $(rows[i]);
            if ($r.hasClass("groupItem")) {
                $r.addClass("pickG");
                fontsOfGroupRow(rows[i]).addClass("pick");
            }
            else {
                $r.addClass("pick");
            }
        }

        var $t = $(el);
        if ($t.hasClass("groupItem")) {
            g_pickMode = "group";
            g_pickLastGroup = fontages.findGroupIndex($t.attr("font_group_name"));
            g_pickLastGroup_element = $t;
        }
        else {
            g_pickMode = "font";
            g_pickLastGroup = -1;
            g_pickLastGroup_element = -1;
        }
        return true;
    }

    // 取消所有选择（点面板外面 / 点计数徽章时用）
    function clearAllPicks() {
        $(".pick").removeClass("pick");
        $(".pickG").removeClass("pickG");
        $(".located").removeClass("located");
        g_pickMode = "font";
        g_pickLastGroup = -1;
        g_pickLastGroup_element = -1;
        g_pickAnchor = null;
        refPickfont();
    }
    window.ftClearAllPicks = clearAllPicks;

    $(document).on("mousedown.ftlistpick", ".fontlist .fontitem, .fontlist_search .fontitem", function (e) {
        // 操作栏图标（定位 / 信息 / 收藏 / 复制）自己消费按下事件，不触发字体项选择逻辑
        if (e.target && $(e.target).closest(".act_buttom").length) return;
        if (e.target && $(e.target).closest(".info_box").length) return;
        var inSearch = $(this).parent().hasClass("fontlist_search");

        // Shift + 单击 / 右键：范围多选（不切换当前项，也不应用字体）
        if (e.shiftKey && !inSearch && g_pickAnchor && rowKey(this) !== g_pickAnchor.key) {
            if (selectRangeTo(this)) {
                g_pickAnchor = { key: rowKey(this) };
                refPickfont();
                return false;
            }
        }

        if (e.which == 3 && !inSearch) {
            // 清掉浏览器残留的整页文字选区（Ctrl+A 后可能选中页面文字），避免影响右键选择
            try { if (window.getSelection) window.getSelection().removeAllRanges(); } catch (eSel) { }
            $(".pick.located").removeClass("pick located");
            $(".pickG.located").removeClass("pickG located");

            if ($(this).hasClass("groupItem")) {
                var $fontsInGroup = $(this).parent().parent().children().filter(".fontitem:not(.groupItem)");

                // 空组：只选中组本身（没有字体可选），这样仍能改名 / 解散
                if ($fontsInGroup.length === 0) {
                    if ($(this).hasClass("pickG")) {
                        $(this).removeClass("pickG");
                        g_pickLastGroup = -1;
                        g_pickLastGroup_element = -1;
                        g_pickMode = "font";
                    }
                    else {
                        $(".pick").removeClass("pick");
                        $(".pickG").removeClass("pickG");
                        $(this).addClass("pickG");
                        g_pickLastGroup = fontages.findGroupIndex($(this).attr("font_group_name"));
                        g_pickLastGroup_element = $(this);
                        g_pickMode = "group";
                    }
                    refPickfont();
                    return false;
                }

                // 检查是否全部字体已选中：如果全部已选中则取消全部，否则选中全部
                var allPicked = true;
                $fontsInGroup.each(function () {
                    if (!$(this).hasClass("pick")) { allPicked = false; return false; }
                });
                if (allPicked) {
                    // 全部取消选中
                    $fontsInGroup.each(function () {
                        $(this).removeClass("pick");
                    });
                    $(this).removeClass("pickG");
                    g_pickLastGroup = -1;
                    g_pickLastGroup_element = -1;
                    g_pickMode = "font";
                } else {
                    // 全部选中（整组选择：不显示「移入」栏）
                    $fontsInGroup.each(function () {
                        $(this).addClass("pick");
                    });
                    $(this).addClass("pickG");
                    var gIdx = fontages.findGroupIndex($(this).attr("font_group_name"));
                    g_pickLastGroup = gIdx;
                    g_pickLastGroup_element = $(this);
                    g_pickMode = "group";
                }
                refPickfont();
            } else {
                fontItemPick($(this));
                if ($(this).parent().hasClass("group")) {
                    if ($(this).parent().children().hasClass("pick")) {
                        $(this).parent().find(".groupItem").addClass("pickG");
                    } else {
                        $(this).parent().find(".groupItem").removeClass("pickG");
                    }
                }
            }
            // 记下这次点击的位置，作为 Shift 多选的起点
            g_pickAnchor = { key: rowKey(this) };
            return false;
        }

        function fontItemPick(e) {
            g_pickMode = "font";
            if (e.hasClass("pick")) {
                e.removeClass("pick");
                refPickfont();
                return 0;
            } else {
                e.addClass("pick");
                refPickfont();
                return 1;
            }
        }
    }
    );

}

// 给字体列表容器绑定交互事件（整份重绘后、以及 Fonts 文件夹增量更新后共用）
// 现在只做少量按渲染容器必要的初始化，事件本体已在 ftBindFontListDelegates 里委托一次。
function bindFontListEvents($container) {
    if (!g_fontListDelegatesBound) {
        g_fontListDelegatesBound = true;
        ftBindFontListDelegates();
    }
    if (!$container || !$container.length) return;

    // 主列表和搜索结果都支持拖拽（排序 / 拖入标签）：给字体项补 draggable 属性，拖拽事件同样只委托绑定一次
    var listBox = $container[0];
    var dragItems = listBox.querySelectorAll(".fontitem");
    for (var di = 0; di < dragItems.length; di++) {
        if (dragItems[di].getAttribute("draggable") !== "true") dragItems[di].setAttribute("draggable", "true");
    }
    if (typeof bindListDrag === "function") bindListDrag($container);

    // 初始化组星标的收藏状态（全部子字体收藏才亮星，并加 faved-item）
    var groupItems = $container.find(".groupItem .act_fav");
    if (!groupItems.length) return;
    var groupFavAll = Object.create(null);
    for (var gfi = 0; gfi < fontages.list.length; gfi++) {
        var gfit = fontages.list[gfi];
        if (!gfit || gfit._type !== "group") continue;
        var allFavFlag = (gfit.fonts || []).length > 0;
        for (var gfj = 0; allFavFlag && gfj < gfit.fonts.length; gfj++) {
            if (!gfit.fonts[gfj].tags_favorite) allFavFlag = false;
        }
        groupFavAll[gfit.groupName] = allFavFlag;
    }
    groupItems.each(function () {
        var $groupItem = $(this).closest(".groupItem");
        var gname = $groupItem.attr("font_group_name");
        if (groupFavAll[gname]) {
            setStarState($(this), true);
            $groupItem.addClass("faved-item");
        }
    });
}

//---

// 这个字体现在属于哪个字体组（不在组里就返回空）
function groupNameOfFont(font) {
    if (!font) return "";
    for (var i = 0; i < fontages.list.length; i++) {
        var it = fontages.list[i];
        if (!it || it._type !== "group") continue;
        var fs = it.fonts || [];
        for (var j = 0; j < fs.length; j++) {
            if (fs[j]._id === font._id || fs[j] === font) return it.groupName;
        }
    }
    return "";
}

// 取某个字体在 Fonts 文件夹里的实际文件路径（优先用扫描记录里的相对路径，支持不同组同名文件）
function fontFileDiskPath(font) {
    if (!font || !font._file) return "";
    var folder = getFontsFolderPath();
    if (!folder) return "";
    var dir = String(folder).replace(/\\/g, "/").replace(/\/+$/, "");
    var group = groupNameOfFont(font);
    var safeGroup = group;
    if (group && typeof FontFolder !== "undefined" && FontFolder && typeof FontFolder.safeGroupName === "function") {
        safeGroup = FontFolder.safeGroupName(group);
    }
    // 只有相对路径指向的组与当前所在组一致时才采用；若刚移动过组则回退到按当前组拼路径
    var rel = String(font._relPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (rel && rel.indexOf("..") === -1) {
        var slash = rel.lastIndexOf("/");
        var relGroup = slash >= 0 ? rel.slice(0, slash) : "";
        if (relGroup === (safeGroup || "")) return dir + "/" + rel;
    }
    return group ? (dir + "/" + safeGroup + "/" + font._file) : (dir + "/" + font._file);
}

// 把路径转成 Windows 反斜杠形式
function ftPathToWindows(p) {
    return String(p === undefined || p === null ? "" : p).replace(/\//g, "\\");
}

// 读取注册表默认值（REG_SZ / REG_EXPAND_SZ），失败返回空串
function readRegistryDefault(cp, key) {
    try {
        var out = cp.execFileSync("reg.exe", ["query", key, "/ve"], {
            encoding: "utf8", windowsHide: true, timeout: 1500
        });
        var lines = String(out || "").split(/\r?\n/);
        for (var i = 0; i < lines.length; i++) {
            var m = lines[i].match(/REG_(?:EXPAND_)?SZ\s+(.*)$/);
            if (m) return m[1].replace(/\s+$/, "");
        }
    } catch (e) { }
    return "";
}

// 检测系统注册的「文件夹默认打开程序」（例如第三方文件管理器 Pulse），返回 { exe, base, args } 或 null
function getDefaultFolderHandler(cp, env) {
    var keys = [
        "HKCU\\Software\\Classes\\Directory\\shell\\open\\command",
        "HKCU\\Software\\Classes\\Folder\\shell\\open\\command",
        "HKCU\\Software\\Classes\\Drive\\shell\\open\\command"
    ];
    for (var i = 0; i < keys.length; i++) {
        var cmd = readRegistryDefault(cp, keys[i]);
        if (!cmd) continue;
        var exe = "", args = "";
        var s = cmd.replace(/^\s+/, "");
        if (s.charAt(0) === '"') {
            var end = s.indexOf('"', 1);
            if (end > 1) {
                exe = s.substring(1, end);
                args = s.substring(end + 1).replace(/^\s+/, "");
            }
        } else {
            var sp = s.search(/\s/);
            if (sp > 0) {
                exe = s.substring(0, sp);
                args = s.substring(sp + 1).replace(/^\s+/, "");
            } else {
                exe = s;
            }
        }
        if (!exe) continue;
        exe = exe.replace(/%([^%]+)%/g, function (all, name) {
            return (env && env[name]) ? env[name] : all;
        });
        var base = exe.replace(/\\/g, "/").split("/").pop().toLowerCase();
        if (!base || base === "explorer.exe") continue;   // 系统资源管理器：交给下面的 /select 逻辑
        return { exe: exe, base: base, args: args, raw: cmd };
    }
    return null;
}

// 打开文件夹或在文件管理器中选中文件。
// Windows 下优先尊重用户注册的默认文件夹管理器（如 Pulse 用 --reveal-item 选中文件）；
// 没有第三方管理器或启动失败时，回退到 explorer.exe /select（选中文件）或 cmd start（打开文件夹）。
function openFolderWithDefaultManager(path, selectFile) {
    var target = ftPathToWindows(path);
    if (!target) return false;
    try {
        var cp = require("child_process");
        var platform = (typeof process !== "undefined" && process && process.platform) || "win32";
        var env = (typeof process !== "undefined" && process && process.env) || {};
        var fs = null;
        try { fs = require("fs"); } catch (eFs) { fs = null; }

        function parentDir(p) {
            var m = String(p || "").match(/^(.*)[\\\/][^\\\/]+$/);
            return (m && m[1]) ? m[1] : p;
        }
        function openDirDefault(dirPath) {
            var d = ftPathToWindows(dirPath);
            return cp.spawn("cmd.exe", ["/d", "/s", "/c", 'start "" "' + d + '"'], {
                detached: true,
                stdio: "ignore",
                windowsVerbatimArguments: true,
                windowsHide: true
            });
        }
        function spawnExplorerSelect(filePath) {
            // explorer.exe /select,"完整路径"：打开所在文件夹并选中文件。
            // 注意：不能加 windowsHide，隐藏启动会导致资源管理器窗口不显示 / 定位无响应。
            var windir = env.WINDIR || "C:\\Windows";
            var explorerExe = windir + "\\explorer.exe";
            try {
                if (fs && !fs.existsSync(explorerExe)) explorerExe = "explorer.exe";
            } catch (eExe) { explorerExe = "explorer.exe"; }
            var c = cp.spawn(explorerExe, ['/select,"' + filePath + '"'], {
                detached: true,
                stdio: "ignore",
                windowsVerbatimArguments: true
            });
            c.on("error", function (eSel) {
                ftDebug("[漫嵌] explorer /select 启动失败，改为打开文件夹：" + eSel);
                try {
                    var fb = openDirDefault(parentDir(filePath));
                    if (fb && typeof fb.unref === "function") fb.unref();
                } catch (eFb) { }
            });
            return c;
        }

        var child;
        if (platform === "win32") {
            var isFile = false;
            var isDir = false;
            try {
                if (fs && fs.existsSync(target)) {
                    var stSel = fs.statSync(target);
                    isFile = stSel.isFile();
                    isDir = stSel.isDirectory();
                }
            } catch (eStat) {
                if (selectFile) isFile = true;
            }
            var selectItem = !!(selectFile && (isFile || isDir));

            var handler = null;
            try { handler = getDefaultFolderHandler(cp, env); } catch (eH) { handler = null; }

            if (handler) {
                var spawnManager = function (argsArr, verbatim) {
                    var opts = { detached: true, stdio: "ignore" };
                    if (verbatim) opts.windowsVerbatimArguments = true;
                    return cp.spawn(handler.exe, argsArr, opts);
                };
                if (selectItem) {
                    var isPulse = (handler.base === "pulse.exe") ||
                        (/--shell-open/i.test(handler.args) && /pulse/i.test(handler.exe));
                    if (isPulse) {
                        // Pulse：--reveal-item 打开所在文件夹并选中该文件
                        child = spawnManager(["--reveal-item", target], false);
                    } else if (/(^|\s)(\/select|-select|--select|--reveal-item)([=,]|\s|$)/i.test(handler.args)) {
                        // 注册命令本身带选中参数（例如 /select="%1"）：直接把文件路径代入
                        child = spawnManager([handler.args.replace(/%1|%V/gi, target)], true);
                    } else if (handler.base === "xyplorer.exe") {
                        // XYplorer：/select="完整路径" 会打开文件夹并选中文件
                        child = spawnManager(['/select="' + target + '"'], true);
                    } else {
                        // 其它第三方管理器：用它的默认打开命令打开所在文件夹（尊重用户替换的资源管理器）
                        var parent = parentDir(target);
                        var openArgs = handler.args ? handler.args.replace(/%1|%V/gi, parent) : ('"' + parent + '"');
                        child = spawnManager([openArgs], true);
                    }
                } else {
                    // 打开文件夹（系统字体目录 / 配置目录等）：也走用户注册的默认文件管理器
                    var openTarget = isFile ? parentDir(target) : target;
                    var dirArgs = handler.args ? handler.args.replace(/%1|%V/gi, openTarget) : ('"' + openTarget + '"');
                    child = spawnManager([dirArgs], true);
                }
                // 第三方管理器启动失败时回退到系统资源管理器 / cmd start
                (function (isSel, tgt) {
                    child.on("error", function (eMgr) {
                        ftDebug("[漫嵌] 默认文件管理器启动失败，回退到系统资源管理器：" + eMgr);
                        try {
                            var fb = (isSel && (isFile || isDir)) ? spawnExplorerSelect(tgt) : openDirDefault(isSel ? parentDir(tgt) : tgt);
                            if (fb && typeof fb.unref === "function") fb.unref();
                        } catch (eFb2) { }
                    });
                })(selectFile, target);
            } else if (selectItem) {
                child = spawnExplorerSelect(target);
            } else {
                child = openDirDefault(isFile ? parentDir(target) : target);
            }
        } else if (platform === "darwin") {
            // macOS：open -R 会在访达中打开所在文件夹并选中文件
            if (selectFile) {
                child = cp.spawn("open", ["-R", target], { detached: true, stdio: "ignore" });
            } else {
                child = cp.spawn("open", [target], { detached: true, stdio: "ignore" });
            }
        } else {
            var dirNix = target;
            if (selectFile) dirNix = parentDir(dirNix);
            child = cp.spawn("xdg-open", [dirNix], { detached: true, stdio: "ignore" });
        }
        if (!child) return false;
        child.on("error", function (e) {
            ftDebug("[漫嵌] 打开文件夹失败：" + e);
        });
        if (typeof child.unref === "function") child.unref();
        return true;
    } catch (e) {
        ftDebug("[漫嵌] 打开文件夹出错：" + e);
        return false;
    }
}

// 「定位字体」：打开系统文件夹并选中 Fonts 中对应的字体文件
function locateFontInFontsFolder(font) {
    if (!font) return false;
    var filePath = fontFileDiskPath(font);
    if (!filePath) {
        showToast("找不到该字体对应的 Fonts 文件", "warn");
        return false;
    }
    var winPath = ftPathToWindows(filePath);
    try {
        var fs = require("fs");
        if (!fs.existsSync(winPath)) {
            showToast("找不到字体文件（可能已被删除）", "warn");
            return false;
        }
    } catch (eFs) { }
    if (!openFolderWithDefaultManager(winPath, true)) {
        showToast("定位字体失败", "error");
        return false;
    }
    return true;
}

// ========== 字体详细信息浮层：标签大类 / 字体组 / 收藏 可交互 ==========
// 保留旧函数名兼容；现在默认第一个大类是「语言」
function ftFuncTagInfo() {
    ensureTagGroups();
    var g = tagGroupById("la");
    if (!g) g = { id: "la", name: "语言", field: "tags_lang", tags: [], order: [] };
    return { group: g, field: g.field || "tags_lang", name: g.name || "语言" };
}

// 字体身上实际的大类标签（去掉空值和「无」）
function ftFontFuncTags(font, field) {
    var out = [];
    var arr = (font && font[field]) ? font[field] : [];
    for (var i = 0; i < arr.length; i++) {
        var t = arr[i];
        if (t && t !== "无" && out.indexOf(t) === -1) out.push(t);
    }
    return out;
}

// 字体组在某大类下的标签：汇总组内字体出现过的所有标签
function ftGroupTagsValues(groupFonts, field) {
    var out = [];
    var list = groupFonts || [];
    for (var i = 0; i < list.length; i++) {
        var ts = ftFontFuncTags(list[i], field);
        for (var j = 0; j < ts.length; j++) {
            if (out.indexOf(ts[j]) === -1) out.push(ts[j]);
        }
    }
    return out;
}

// 字体组的「功能」：取组内字体里出现最多的功能标签（都没有则返回 ""，表示无）
function ftGroupFuncTag(groupItem, field) {
    var fonts = (groupItem && groupItem.fonts) || [];
    var counts = {};
    var best = "", bestN = 0;
    for (var i = 0; i < fonts.length; i++) {
        var ts = ftFontFuncTags(fonts[i], field);
        for (var j = 0; j < ts.length; j++) {
            var k = ts[j];
            counts[k] = (counts[k] || 0) + 1;
            if (counts[k] > bestN) { bestN = counts[k]; best = k; }
        }
    }
    return best;
}

// 字体的功能为 func 时可选的字体组：func 为空（无）→ 全部字体组；否则只列同功能的字体组
function ftEligibleGroupNames(func, field) {
    var names = [];
    for (var i = 0; i < fontages.list.length; i++) {
        var it = fontages.list[i];
        if (!it || it._type !== "group") continue;
        if (func && ftGroupFuncTag(it, field) !== func) continue;
        names.push(it.groupName || "");
    }
    return names;
}

// 把字体移出所在字体组（放回顶层、紧跟原组后面）；整组被移空时顺带移除空组。返回被移空的组名数组。
function ftMoveFontOutOfGroup(fid) {
    var idStr = String(fid);
    var newList = [];
    var emptied = [];
    var moved = false;
    for (var i = 0; i < fontages.list.length; i++) {
        var it = fontages.list[i];
        if (!it) continue;
        if (it._type === "group") {
            var fonts = it.fonts || [];
            var stay = [], out = [];
            for (var j = 0; j < fonts.length; j++) {
                var f = fonts[j];
                if (f && String(f._id) === idStr) { out.push(f); moved = true; }
                else stay.push(f);
            }
            if (!out.length) { newList.push(it); continue; }
            if (!stay.length) {
                emptied.push(it.groupName);
                for (var oi = 0; oi < out.length; oi++) newList.push(out[oi]);
            } else {
                it.fonts = stay;
                newList.push(it);
                for (var oi2 = 0; oi2 < out.length; oi2++) newList.push(out[oi2]);
            }
        } else {
            newList.push(it);
        }
    }
    if (!moved) return null;
    fontages.list = newList;
    return emptied;
}

// 把字体移进指定字体组（组不存在时新建）。返回被移空的组名数组。
function ftMoveFontIntoGroup(fid, gname) {
    var target = fontages.findGroupIndex(gname);
    if (target === -1) target = fontages.createGroup(gname);
    var pos = fontages.index(fid, true);
    if (!pos) return null;
    if (pos.group === target) return null;
    var fromName = "";
    if (pos.group >= 0 && fontages.list[pos.group]) fromName = fontages.list[pos.group].groupName || "";
    fontages.moveFontToGroup(fid, target);
    var emptied = [];
    if (fromName) {
        var fi = fontages.findGroupIndex(fromName);
        if (fi !== -1 && (!fontages.list[fi].fonts || !fontages.list[fi].fonts.length)) {
            emptied.push(fromName);
            fontages.list.splice(fi, 1);
        }
    }
    return emptied;
}

// 字体组变动后：整理数据 → 同步 Fonts 文件夹 → 重绘列表 / 刷新计数 / 保存
function ftAfterGroupChange(emptied) {
    try { fontages.mergeSameNameGroups(); } catch (eM) { }
    try { fontages._rebuildIndex(); } catch (eR) { }
    try { syncFontsFolderStructure(emptied || []); } catch (eS) { }
    fontagasToHTML(fontages);
    getbooList();
    try { _updateGroupNumbers(); } catch (eU) { }
    try { refWindowSize(); } catch (eW) { }
    // 搜索态下：getbooList 已在输入框有词时重绘搜索结果，这里兜底输入框为空的情况
    if (typeof seacher_start === "function") {
        var $sbox = $(".fontlist_search");
        if ($sbox.length && $sbox.is(":visible")) {
            var kw = String($(".search_inp").val() || "") || String(typeof g_lastSearchKeyword === "string" ? g_lastSearchKeyword : "");
            if (kw) seacher_start(kw);
        }
    }
    nowSave();
}

// ---------- 字体拖入字体组后的标签冲突处理 ----------

// 找到字体当前所在的字体组对象（不在组内返回 null）
function ftGroupOfFont(font) {
    if (!font) return null;
    for (var i = 0; i < fontages.list.length; i++) {
        var it = fontages.list[i];
        if (!it || it._type !== "group") continue;
        var arr = it.fonts || [];
        for (var j = 0; j < arr.length; j++) {
            if (arr[j] === font) return it;
        }
    }
    return null;
}

// 组内每个大类的主要标签（取组内现有成员出现最多的标签；组内该大类没有标签则不出现在结果里）
function ftGroupTagSnapshot(groupFonts) {
    ensureTagGroups();
    var groups = g_settings.tagGroups || [];
    var snap = {};
    for (var gi = 0; gi < groups.length; gi++) {
        var field = groups[gi].field;
        var counts = {}, best = "", bestN = 0;
        for (var fi = 0; fi < groupFonts.length; fi++) {
            var vals = ftFontFuncTags(groupFonts[fi], field);
            for (var vi = 0; vi < vals.length; vi++) {
                var t = vals[vi];
                counts[t] = (counts[t] || 0) + 1;
                if (counts[t] > bestN) { bestN = counts[t]; best = t; }
            }
        }
        if (best) snap[field] = best;
    }
    return snap;
}

// 把快照里的组标签写到字体上；返回是否有改动
function ftApplyGroupTagsToFonts(fonts, snap) {
    var changed = false;
    if (!fonts || !snap) return changed;
    for (var i = 0; i < fonts.length; i++) {
        var f = fonts[i];
        if (!f) continue;
        for (var field in snap) {
            if (!Object.prototype.hasOwnProperty.call(snap, field)) continue;
            var cur = $.isArray(f[field]) ? f[field] : [];
            if (cur.length === 1 && cur[0] === snap[field]) continue;
            f[field] = [snap[field]];
            changed = true;
        }
    }
    return changed;
}

function ftRefreshAfterGroupTagSync() {
    try { nowSave(); } catch (e1) { }
    try { tagFliter_barRefur(); } catch (e2) { }
    try { reloadChooserBar(true); } catch (e3) { }
    try { getbooList(); } catch (e4) { }
}

// 字体拖入字体组后的标签规则（自动处理，无需弹窗）：
// - 字体组已有该大类标签：字体组原有标签不变，移入字体改为跟随组标签（组没有的大类保持字体自己的标签）
// - 字体组没有该大类标签：不改字体标签，字体组自然继承移入字体的标签
function ftHandleGroupTagConflicts(movedFonts) {
    if (!movedFonts || !movedFonts.length) return;
    ensureTagGroups();
    var buckets = [];
    for (var i = 0; i < movedFonts.length; i++) {
        var f = movedFonts[i];
        if (!f) continue;
        var grp = ftGroupOfFont(f);
        if (!grp) continue;
        var bucket = null;
        for (var bi = 0; bi < buckets.length; bi++) {
            if (buckets[bi].group === grp) { bucket = buckets[bi]; break; }
        }
        if (!bucket) { bucket = { group: grp, fonts: [] }; buckets.push(bucket); }
        bucket.fonts.push(f);
    }
    for (var bj = 0; bj < buckets.length; bj++) {
        (function (bucket) {
            var members = bucket.group.fonts || [];
            var peers = [];
            for (var m = 0; m < members.length; m++) {
                if (bucket.fonts.indexOf(members[m]) === -1) peers.push(members[m]);
            }
            if (!peers.length) return;   // 空组 / 只有刚移入的字体：保留字体标签，组继承它
            var snap = ftGroupTagSnapshot(peers);
            var hasAny = false;
            for (var k in snap) { if (Object.prototype.hasOwnProperty.call(snap, k)) { hasAny = true; break; } }
            if (!hasAny) return;         // 组里所有大类都没有标签：保留字体标签，组继承它
            // 只覆盖组已有标签的大类，组没有标签的大类保持字体原标签
            if (ftApplyGroupTagsToFonts(bucket.fonts, snap)) ftRefreshAfterGroupTagSync();
        })(buckets[bj]);
    }
}

//U+3040–U+309F 平假名
//U+30A0–U+30FF 片假名
//U+31F0-U+31FF 日文片假名拼音扩展
//U+1100-U+11FF 韩文字母
//U+4E00–U+9FBF 汉字

function fontGetLang(fontText) {
    var reg = /[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF]/;
    if (reg.test(fontText)) return "日文";

    reg = /[\u1100-\u11FF\uAC00-\uD7AF]/;
    if (reg.test(fontText)) return "韩文";

    reg = /[\u4E00-\u9FFF\u3400-\u4DBF]/;
    if (reg.test(fontText)) return "中文";

    return "英文";
}

// 常见日文 / 韩文 / 中文（简繁）字体的名字特征。
// 光看"有没有汉字"会把只有汉字的日文/韩文字体误判成中文
// （例如 小塚明朝、Malgun Gothic 的中文名），所以这里按名字里的关键词再兜一次底。
var LANG_NAME_HINTS = [
    ["日文", [
        "kozuka", "kozgo", "kozmin", "kozgopr", "kozminpr", "小塚", "小塚ゴシック",
        "yu gothic", "yu mincho", "yu-gothic", "yu-mincho", "游ゴシック", "游明朝",
        "meiryo", "メイリオ", "ms gothic", "ms pgothic", "ms ui gothic", "msgothic",
        "ｍｓ ゴシック", "ｍｓ ｐゴシック", "ゴシック", "明朝", "mincho",
        "hiragino", "ヒラギノ", "toppan", "凸版", "shippori", "zen ", "zen-",
        "kaisei", "yomogi", "kosugi", "sawarabi", "kurenaido", "klee", "dela",
        "mplus", "m plus", "genjyu", "keifont", "hannari", "tsukushi", "rounded mplus",
        "noto sans jp", "notosansjp", "noto serif jp", "notoserifjp",
        "source han sans jp", "sourcehansansjp", "source han serif jp", "sourcehanserifjp",
        "biz ud", "bizud"
    ]],
    ["韩文", [
        "malgun", "맑은", "gulim", "굴림", "batang", "바탕", "dotum", "돋움",
        "gungsuh", "궁서", "nanum", "나눔", "noto sans kr", "notosanskr",
        "noto serif kr", "notoserifkr", "source han sans kr", "sourcehansanskr",
        "source han serif kr", "sourcehanserifkr", "black han sans", "do hyeon",
        "jua", "gugi", "ibm plex sans kr", "ibmplexsanskr", "seoul"
    ]],
    ["中文", [
        "yahei", "ya hei", "雅黑", "黑体", "宋体", "楷体", "仿宋", "等线", "新宋",
        "simsun", "simhei", "kaiti", "fangsong", "dengxian", "nsimsun",
        "jhenghei", "mingliu", "細明體", "细明体", "正黑",
        "pingfang", "ping fang", "苹方", "source han sans sc", "sourcehansanssc",
        "source han sans tc", "sourcehansanstc", "noto sans sc", "notosanssc",
        "noto sans tc", "notosanstc", "noto serif sc", "notoserifsc",
        "noto serif tc", "notoseriftc", "han sans cn", "hansanscn", "wenquanyi",
        "文泉驿", "方正", "汉仪", "华文", "华康", "華康", "文鼎", "造字工房"
    ]]
];

// 判断字体语言：优先看字体文件索引（applyFontMetaFromFiles 已经处理），
// 这里用「名字」兜底，尽量让日文/韩文字体不会被算成中文
function guessLangByName(name, family, psName) {
    var parts = [name || "", family || "", psName || ""];
    var text = parts.join(" ");

    // 1) 假名 / 韩文直接判定
    var byChar = fontGetLang(text);
    if (byChar === "日文" || byChar === "韩文") return byChar;

    // 2) 日文 / 韩文名字关键词（中文类关键词放到后面，避免华康/方正等被粗判成「中文」）
    var lower = text.toLowerCase();
    for (var i = 0; i < LANG_NAME_HINTS.length; i++) {
        var lang = LANG_NAME_HINTS[i][0];
        if (lang === "中文") continue;
        var keys = LANG_NAME_HINTS[i][1];
        for (var k = 0; k < keys.length; k++) {
            if (lower.indexOf(keys[k]) !== -1) return lang;
        }
    }

    // 3) PostScript 名里的区域后缀，例如 NotoSansJP-Regular / SourceHanSansKR
    var ps = String(psName || "").toLowerCase();
    if (/(^|[^a-z])(jp|jpn)([^a-z]|$)/.test(ps)) return "日文";
    if (/(^|[^a-z])(kr|kor)([^a-z]|$)/.test(ps)) return "韩文";

    // 4) 简繁区分：名字里出现特征字形时给出更具体的语言标签
    var hasSimp = /[华体简圆汉这发国东车门马爱龙风书图报综艺细纸软亚]/.test(text);
    var hasTrad = /[華體簡圓漢這發國東車門馬愛龍風書圖報綜藝細紙軟亞]/.test(text);
    if (hasSimp && !hasTrad) return "简体中文";
    if (hasTrad && !hasSimp) return "繁体中文";

    // 5) PostScript / 名字里的简繁英文标记
    if (/(^|[^a-z])(sc|chs|cn|gb|simplified)([^a-z]|$)/.test(ps)) return "简体中文";
    if (/(^|[^a-z])(tc|tw|hk|hant|big5|traditional)([^a-z]|$)/.test(ps)) return "繁体中文";

    // 6) 含汉字 → 中文，否则英文
    if (byChar === "中文") return "中文";
    return "英文";
}

var INCS = [
    ["方正", ""],
    ["汉仪", ""],
    ["华文", ""],
    ["造字工房", ""],
    ["迷你", ""],
    ["新蒂", ""],
    ["叶根友", ""],
    ["张海山", ""],
    ["华康", ""],
    ["汉鼎", ""],
    ["长城", ""],
    ["超世纪", ""],
    ["文鼎", ""],
    ["金梅", ""],
    ["全真", ""],
    ["蒙纳", "蒙纳"],
    ["Monotype", "蒙纳"],
    ["Adobe", "Adobe"],
    ["Microsoft", "微软"],
    ["微软", "微软"],
    ["微軟", "微软"],
    ["ＭＳ", "微软"],
    ["四通利方", "四通利方"],
    ["超研泽", "超研泽"],
    ["昆仑", "昆仑"],
    ["TypeLand", "文悦"],
    ["文悦", "文悦"],
    ["A-OTF", "森泽"],
    ["U-OTF", "森泽"],
    ["G-OTF", "森泽"],
    ["Morisawa", "森泽"],
    ["Google", "Google"],
    ["Apple", "Apple"],
    ["ITC", "ITC"],
    ["Linotype", "Linotype"],
    ["URW", "URW"]
];


function fontGetInc(name, family) {
    for (var i = 0; i < INCS.length; i++) {
        var key = INCS[i][0];
        if (family.slice(0, key.length) === key || name.slice(0, key.length) === key) {
            return INCS[i][1] || key;
        }
    }
    return "其他";
}


var WEIGHT = {
    极粗: [/Heavy/i, /ExBold/i, /Extra-bold/i, /^H$/i, /^W[8-9]$/i, /Black/i],
    粗: [/^Bold$/i, /Semibold/i, /^B$/i, /Demibold/i, /^W[6-7]$/i, /Semi-bold/i, /^Bold/i],
    中等: [/Medium/i, /Regular/i, /Normal/i, /^M$/i, /^R$/i, /^W[4-5]$/i, /Book/i],
    细: [/Semilight/i, /^Light$/i, /^L$/i, /^W[2-3]$/i],
    极细: [/ExtraLight/i, /ExLight/i, /Extra-light/i, /Thin/i, /UltLight/i, /UltraLight/i, /^EL$/i, /Ultra Light/i],
    窄: [/\BCom/, /\BCond/, /Condensed/i, /Narrow/i],
    宽: [/Expanded/i],
    斜: [/Italic/i, /Slanted/i],
}

function fontGetWeigth(style) {
    var result = [];
    var bool = false;
    for (var i in WEIGHT) {
        bool = false;
        for (var z = 0; z < WEIGHT[i].length; z++) {
            bool = WEIGHT[i][z].test(style);
            if (bool) {
                result.push(i);
                break;
            }
        }
    }
    return result;
}

//----------------------------------------------------

var pool_com = [];
var pool_lang = [];
var pool_type = [];
var pool_weight = [];
var pool_user = [];
var pool_fav = [];


// 把设置页的控件同步成当前值
function syncTagMoreControls() {
    var $btn = $("#tagmore_toggle");
    if ($btn.length) {
        // 开关的样子交给 CSS（.on），这里只切状态，不再改内部结构
        var on = !!g_settings.tagMoreEnabled;
        $btn.toggleClass("on", on);
        $btn.attr("aria-pressed", on ? "true" : "false");
        $btn.attr("title", on
            ? "点击关闭：主界面会直接显示所有标签大类"
            : "点击开启：大类超出设定数量时收进「更多」");
    }
    var num = $("#tagmore_limit");
    if (num.length) {
        num.val(Math.round(g_settings.tagMoreLimit) || g_barMoreDefaultLimit);
        num.prop("disabled", !g_settings.tagMoreEnabled);
    }
}


// 按大类动态生成主界面上的标签栏（语言 / 自定义 / 用户新建），插在收藏栏之前
function ensureCategoryBars() {
    ensureTagGroups();
    var $box = $(".chosebar_box");
    if (!$box.length) return;

    var groups = g_settings.tagGroups;
    var wanted = {};

    for (var i = 0; i < groups.length; i++) {
        var g = groups[i];
        var barId = categoryBarId(g.id);
        wanted[barId] = true;

        var $bar = $("#" + barId);
        if (!$bar.length) {
            $bar = $('<div class="chosebar"></div>').attr("id", barId);
            $bar.append('<div class="title"><span></span></div>');
            $bar.append('<input type="checkbox" id="dd_' + g.id + '" checked="checked">');
            $bar.append('<label for="dd_' + g.id + '" class="bar_switch" title="展开/收起该栏标签"><i class="fa fa-angle-double-down"></i></label>');
            $bar.append('<div class="bottom_bar"></div>');
            $box.append($bar);
        }
        // 标题文字跟随大类名称（同时按文字宽度让出标签区的位置）
        setBarTitle($bar, g.name);
        // 大类自己的显示开关：隐藏后整栏收起（数据仍保留，设置里可以重新打开）
        $bar.toggleClass("hide", !(g.visible !== false && !g.hiddenBar));
    }

    // 删掉已经没有对应大类的栏
    $box.children(".chosebar").each(function () {
        var id = this.id || "";
        if (id === "bar_fav") return;
        if (id.indexOf("bar_") === 0 && !wanted[id]) $(this).remove();
    });

    // 旧版本在标签栏里塞过一个「更多」行按钮，这里清掉（现在改成顶部图标按钮）
    $box.children(".bar_more").remove();

    // 大类栏统一排在「收藏」栏之前（收藏永远是最后一行）
    var $fav = $("#bar_fav");
    if ($fav.length) {
        for (var k = 0; k < groups.length; k++) {
            var $b = $("#" + categoryBarId(groups[k].id));
            if ($b.length) $b.insertBefore($fav);
        }
    }
}


// 每个大类当前的标签池（id → 标签数组）；pool_lang / pool_user 仍保留给旧代码用
var g_pools = {};
var g_chooserGlobalEventsBound = false;
// 含被隐藏标签的完整顺序（只用于设置页展示顺序，隐藏后位置不会变）
var g_poolsAll = {};

function poolOfGroup(id) {
    if (!g_pools[id]) g_pools[id] = [];
    return g_pools[id];
}

function tagFliter_barRefur() {
    pool_com = [];
    pool_type = [];
    pool_weight = [];
    pool_fav = ["已收藏", "未收藏"];

    ensureTagGroups();
    g_pools = {};
    g_poolsAll = {};

    var groups = g_settings.tagGroups;
    var pools = {};
    var seen = {};
    for (var gi = 0; gi < groups.length; gi++) {
        pools[groups[gi].id] = [];
        seen[groups[gi].id] = Object.create(null);
    }

    // 一次遍历所有字体，同时为每个大类收集标签。
    // 原来每个大类都各自递归一次全表，大类多时是「大类数 × 全字体」。
    function addTag(id, tag) {
        if (!tag || seen[id][tag]) return;
        seen[id][tag] = true;
        pools[id].push(tag);
    }
    (function walk(list) {
        for (var i = 0; i < list.length; i++) {
            var it = list[i];
            if (!it) continue;
            if (it._type === "group") { walk(it.fonts || []); continue; }
            for (var j = 0; j < groups.length; j++) {
                // effectiveTags 只读，不会把占位「无」写回字体数据
                var tags = effectiveTags(it[groups[j].field]);
                for (var t = 0; t < tags.length; t++) addTag(groups[j].id, tags[t]);
            }
        }
    })(fontages.list);

    for (var k = 0; k < groups.length; k++) {
        var g = groups[k];
        var pool = pools[g.id];
        // 手动添加过、但还没有字体使用的标签也要保留在标签栏里
        for (var t = 0; t < g.tags.length; t++) {
            if (g.tags[t] && pool.indexOf(g.tags[t]) === -1) pool.push(g.tags[t]);
        }
        arryUnique(pool);
        // 先记下「含被隐藏标签」的完整顺序：设置页按这个顺序显示，隐藏后标签位置不会跳
        g_poolsAll[g.id] = pool.slice();
        // 被隐藏的标签不显示在标签栏里（字体数据里仍然保留）
        removeHiddenTags(pool, g.hidden);
        g_pools[g.id] = pool;
    }

    pool_lang = poolOfGroup("la");
    pool_user = poolOfGroup("us");

    function removeHiddenTags(pool, hidden) {
        if (!hidden || !hidden.length) return;
        for (var h = pool.length - 1; h >= 0; h--) {
            if (hidden.indexOf(pool[h]) !== -1) pool.splice(h, 1);
        }
    }
}


// 记录当前各标签的勾选状态（重建标签栏后用于恢复，避免筛选条件被重置）
// 包括「全部」勾选框：单标签栏「只选该标签」与「全部」状态要能区分
function captureBarStates() {
    var states = {};
    $(".chooser_input").each(function () {
        var barId = $(this).closest(".chosebar").attr("id");
        if (!barId) return;
        if (this.classList && this.classList.contains("input_all")) {
            states[barId + "\u0001__all__"] = this.checked;
            return;
        }
        var tag = $(this).attr("data-tag");
        if (tag !== undefined) {
            states[barId + "\u0001" + tag] = this.checked;
        }
    });
    return states;
}

function applyBarStates(states) {
    if (!states) return;
    $(".chooser_input").each(function () {
        var barId = $(this).closest(".chosebar").attr("id");
        if (!barId) return;
        var key;
        if (this.classList && this.classList.contains("input_all")) {
            key = barId + "\u0001__all__";
        } else {
            var tag = $(this).attr("data-tag");
            if (tag === undefined) return;
            key = barId + "\u0001" + tag;
        }
        if (Object.prototype.hasOwnProperty.call(states, key)) {
            this.checked = states[key];
        }
    });
}


function chooserToHTML() {

    ensureCategoryBars();

    ensureTagGroups();
    var groups = g_settings.tagGroups;
    for (var gi = 0; gi < groups.length; gi++) {
        var g = groups[gi];
        chooserToHTML_bar(poolOfGroup(g.id), "#" + categoryBarId(g.id) + ">.bottom_bar", g.id);
    }
    chooserToHTML_bar(pool_fav, "#bar_fav>.bottom_bar", "fv");
    showOverHeightBut();
    refPickfont();
    // 没有标签的大类不显示；超出 4 个的大类折叠进「更多」
    applyCategoryBarLimit();

    function chooserToHTML_bar(pool, bar, barName) {
        var $bar = $(bar);
        // 按用户拖动过的顺序渲染
        var ordered = sortTagsByOrder(barName, pool);

        // 现有 DOM 里的标签与目标一致时不重建（避免重置标签 / 刷新筛选时所有小标签闪一下）
        var curTags = [];
        $bar.children(".chooser_input:not(.input_all)").each(function () {
            curTags.push(String($(this).attr("data-tag") || ""));
        });
        var same = $bar.children(".chooser_input.input_all").length === 1 && curTags.length === ordered.length;
        if (same) {
            for (var si = 0; si < ordered.length; si++) {
                if (curTags[si] !== String(ordered[si])) { same = false; break; }
            }
        }
        if (same) {
            // 只同步「无」的隐藏状态与空栏提示，保留现有勾选状态和筛选高亮
            if (barName != "fv") {
                var noLabel0 = document.getElementById("ltag_" + barName + "_无");
                if (noLabel0) noLabel0.classList.add("hide");
            }
            refreshBarEmptyHint(barName);
            return;
        }

        $bar.html("");
        var o = { "bar": barName };
        $bar.append($("#tmpl_bar_item_all").tmpl(o));
        for (var i = 0; i < ordered.length; i++) {
            o = {
                "name": ordered[i],
                "bar": barName
            };

            $bar.append($("#tmpl_bar_item").tmpl(o));
        }


        $bar.children().filter(".chooser_input").each(function () {
            $(this)[0].checked = true;
        })

        if (pool.length == 1 && pool[0] == "无" && barName != "fv") {
            $bar.parent().removeClass("bar-empty");
        }
        else {
            $bar.parent().removeClass("bar-empty");
        }

        // 「无」只是内部占位，不在界面上出现
        if (barName != "fv") {
            var noLabel = document.getElementById("ltag_" + barName + "_无");
            if (noLabel) noLabel.classList.add("hide");
        }
        refreshBarEmptyHint(barName);
        // 重建后所有标签默认勾选，先清掉「筛选中」状态
        $bar.parent().removeClass("bar-filtering");

    }

    //-------------绑定事件----------

    // .act_buttom 的 mousedown 阻止冒泡已统一委托到 document（见 ftBindFontListDelegates），不再给每个图标单独绑定


    //------------------------


    //------标签按钮------------------------

    $(".chooser_input:not(.input_all)").off("change.tagfilter").on("change.tagfilter", getbooList);


    $(".chooser_input+label").off("mousedown.tagmd").on("mousedown.tagmd", function (e) {
        e.stopPropagation();

        var isAll = $(this).hasClass("chooser_all");
        // 用 getElementById 而不是 $("#id")：标签文本可能包含 . # 空格 等选择器字符
        var inputEl = document.getElementById($(this).attr("for"));
        if (!inputEl) return false;
        var $input = $(inputEl);
        var $bar = $(this).parent();
        var $siblings = $bar.children().filter(".chooser_input:not(.input_all)");
        var $allInputs = $bar.children().filter(".input_all");
        // 「无」是界面上隐藏的内部占位，判断「是否还有选中的标签」时不算它
        var $visSiblings = $siblings.filter(function () {
            return $(this).attr("data-tag") !== "无";
        });

        // Shift + 左键：像右键一样切换标签勾选，用于多选 / 取消多个标签（功能栏也支持）
        if (e.which == 1 && e.shiftKey) {
            e.preventDefault();
            if (isAll) {
                $siblings.each(function () {
                    $(this).get(0).checked = true;
                });
                $allInputs.each(function () { this.checked = true; });
                getbooList();
            } else {
                if ($input.get(0).checked) {
                    $input.get(0).checked = false;
                    // 取消到没有任何标签时，视为回到「全部」：重新全选标签，显示全部字体
                    if ($visSiblings.filter(":checked").length === 0) {
                        $siblings.each(function () {
                            $(this).get(0).checked = true;
                        });
                        $allInputs.each(function () { this.checked = true; });
                    }
                } else {
                    $input.get(0).checked = true;
                }
                getbooList();
            }
            return false;
        }

        if (e.which == 1 && e.shiftKey == false) {
            // 点一下标签 = 只显示这一个标签的字体；标签排序只在筛选栏设置里的标签分类中拖动
            var soloTap = function () {
                $siblings.each(function () {
                    $(this).get(0).checked = false;
                });
                $input.get(0).checked = true;
                // 单标签栏「只选这个标签」与「全部」UI 上容易一样：必须把「全部」取消勾选，
                // 否则筛选状态会被当成「全部」导致点这一下没反应
                $allInputs.each(function () { this.checked = false; });
                getbooList();
            };

            if (isAll) {
                // ===== 「全部」左键：全选 =====
                var allChecked = true;
                $siblings.each(function () {
                    if (!$(this).get(0).checked) { allChecked = false; return false; }
                });
                if (!allChecked || !$input.get(0).checked) {
                    $siblings.each(function () {
                        $(this).get(0).checked = true;
                    });
                    $input.get(0).checked = true;
                    getbooList();
                }
                // 已全部选中 → 不做任何事（保持全部显示）
                return false;
            }

            soloTap();
            return false;
        }
        if (e.which == 3) {
            // ===== 右键：多选切换 =====
            if (isAll) {
                // 右键「全部」→ 全选所有标签
                $siblings.each(function () {
                    $(this).get(0).checked = true;
                });
                $input.get(0).checked = true;
                $allInputs.each(function () { this.checked = true; });
                getbooList();
            } else {
                // 右键普通标签 → 多选切换
                if ($input.get(0).checked) {
                    $input.get(0).checked = false;
                    // 取消到没有任何标签时，视为回到「全部」：重新全选标签，显示全部字体
                    if ($visSiblings.filter(":checked").length === 0) {
                        $siblings.each(function () {
                            $(this).get(0).checked = true;
                        });
                        $allInputs.each(function () { this.checked = true; });
                    }
                } else {
                    // 当前未选中 → 加入多选
                    $input.get(0).checked = true;
                }
                getbooList();
            }
        }
        return false;

    });

    // 标签左右拖动排序：全局委托事件只绑定一次（以前每次 chooserToHTML 都重复解绑/绑定）
    if (!g_chooserGlobalEventsBound) {
    g_chooserGlobalEventsBound = true;
    $(document).off("mousemove.tagdrag").on("mousemove.tagdrag", dragSortMove);
    $(document).off("mouseup.tagdrag").on("mouseup.tagdrag", dragSortCommit);
    $(window).off("blur.tagdrag").on("blur.tagdrag", dragSortClear);

// 点面板外面（窗口失去焦点）→ 取消字体 / 字体组的选择，以及吸管取色等。
// 字体检测的独显【不】在这里取消——取消独显只通过「点面板空白处」触发。
$(window).off("blur.pickclear").on("blur.pickclear", function () {
    if (g_listDrag) return;                       // 正在拖动，别打断
    if ($(".fc_menu").length) return;             // 右键菜单开着
    if ($(".gn_rename, .tm_rename, .tm_cat_rename").length) return;   // 正在改名
    if ($("body").hasClass("picking") && typeof window.ftClearAllPicks === "function") {
        window.ftClearAllPicks();
    }
    // 顺手释放顶部按钮的焦点，避免看起来一直处于「激活」状态
    $("#fontcheck_locate_layer, #fontcheck_copy, #fontcheck_run").blur();
});

// 点面板里除了「字体 / 标签 / 图层」以外的地方，都取消当前选中
// （只有点这些"可选中"的东西才保留选中：字体行、字体组头、标签胶囊、图层行、右键菜单、底部操作栏等）
// 注意：用来「操作当前选中字体」的按钮也必须在这里，否则点它时会先把选中清空，
// 结果「新建字体组」永远只能建出空组。
var FT_SELECTION_KEEP = [
    ".fontitem", ".fc_layer", ".fc_chip", ".fc_lf", ".fc_act", ".opbar", ".info_box",
    ".fc_menu", ".editmod", ".fc_clipbar", ".fc_tools", ".fc_rep_mask",
    ".tm_chip", ".tm_group", ".chooser", ".chooser_all", ".chooser_input",
    ".newgroup_buttom", ".act_buttom", ".spead_buttom",
    ".gn_rename", ".tm_rename", ".tm_cat_rename",
    // 底部栏（名称 / 预览切换、预览文字输入框、字号 +/-）：属于视图控制，点击不应清空已选字体
    ".foot"
].join(", ");

$(document).off("mousedown.blankclear").on("mousedown.blankclear", function (e) {
    if (e.which === 3) return;                     // 右键另行处理
    if (g_listDrag) return;                        // 正在拖动
    if ($(".fc_menu").length) return;              // 右键菜单开着

    var t = e.target;
    // 拖滚动条不算点空白
    if (t && t.classList && t.classList.contains("fontlist") && t.clientWidth && e.offsetX >= t.clientWidth) return;
    if ($(t).closest(FT_SELECTION_KEEP).length) return;

    if ($("body").hasClass("picking") && typeof window.ftClearAllPicks === "function") {
        window.ftClearAllPicks();
    }
    $(".fc_layer.fc_sel").removeClass("fc_sel");
    // 没有任何图层选中 → 退出独显，把 Photoshop 图层可见性还原
    if (typeof fcRestoreLayers === "function") fcRestoreLayers();
});
    }

// 阻止所有标签 label 的原生点击切换行为，由 mousedown 处理器统一控制复选框状态
    $(".chooser_input+label").off("click.tagprevent").on("click.tagprevent", function (e) {
        e.preventDefault();
    });


    $(".input_all").off("change.tagall").on("change.tagall", function () {

        var bool = $(this).get(0).checked;

        $(this).parent().children().filter(".chooser_input:not(.input_all)").each(function () {
            $(this).get(0).checked = bool;
        });

        getbooList()
    });


}


function refPickfont() {
    g_pickfont = {};
    $(".pick:not(.located)").each(function () {
        g_pickfont[$(this).attr("id").slice(3)] = $(this).attr("id").slice(3);
    });

    var len = Object.getOwnPropertyNames(g_pickfont).length;
    var pickingGroup = (g_pickMode === "group") && g_pickLastGroup >= 0 && $(".groupItem.pickG").length > 0;
    var isPicking = len > 0 || pickingGroup;
    var wasPicking = $("body").hasClass("picking");
    if (pickingGroup) {
        // 选中字体组时明确显示「X 组 · Y 个字体」，避免把组内字体数误看成选中的组数；
        // 窄面板（<=320px）下 CSS 会隐藏后半段字体数，只保留「X 组」防止操作栏溢出
        var pickedGroups = collectFullyPickedGroupNames();
        var groupCount = pickedGroups.length || 1;
        $(".picknumber").text(groupCount);
        $(".pickunit_g").text(" 组");
        // 与选字体时一致：只显示选了几个（不再追加「· N 个字体」，否则窄面板下底部操作栏会出界）
        $(".pickunit_f").text("");
    } else {
        $(".picknumber").text(len);
        $(".pickunit_g").text("");
        $(".pickunit_f").text("");
    }
    $("body").toggleClass("picking", isPicking);
    if (typeof ftRefreshNoticeBottom === "function") ftRefreshNoticeBottom();
    // 选中字体后允许选择字体名文字：由 CSS（body.picking .fontlist .fontitem）控制，
    // 不再给列表里每个字体项逐个写内联样式（字体多时每次点击都会卡一下）

    if (wasPicking !== isPicking) {
        refWindowSize();
    }

    // g_pickLastGroup 可能因为列表重建而失效，这里做一次有效性校验
    var groupItem = (g_pickLastGroup != undefined && g_pickLastGroup >= 0) ? fontages.list[g_pickLastGroup] : null;
    if (!groupItem || groupItem._type !== "group") {
        g_pickLastGroup = -1;
        g_pickLastGroup_element = -1;
    }

    syncPickModeUI();
    if (typeof updateSpeadButtonTitle === "function") updateSpeadButtonTitle();
}

// 当前“整组都被选中”的字体组：组内所有字体都是 .pick（空组则看组头 .pickG）
function collectFullyPickedGroupNames() {
    var out = [];
    $(".fontlist .group").each(function () {
        var $grp = $(this);
        var $header = $grp.find(".groupItem").first();
        var gname = $header.attr("font_group_name") || "";
        if (!gname) return;
        var $fonts = $grp.children(".fontitem:not(.groupItem)");
        var full;
        if ($fonts.length === 0) {
            full = $header.hasClass("pickG");
        } else {
            full = true;
            $fonts.each(function () {
                if (!$(this).hasClass("pick")) { full = false; return false; }
            });
        }
        if (full) out.push(gname);
    });
    // 按 fontages.list 顺序排列
    var order = {};
    for (var i = 0; i < fontages.list.length; i++) {
        var it = fontages.list[i];
        if (it && it._type === "group") order[it.groupName] = i;
    }
    out.sort(function (a, b) {
        var ia = order[a] === undefined ? 1e9 : order[a];
        var ib = order[b] === undefined ? 1e9 : order[b];
        return ia - ib;
    });
    return out;
}

// 当前选择涉及的“完整字体组”（排序 / 解散只对这些整组生效）
function collectPickedGroupNames() {
    return collectFullyPickedGroupNames();
}

// 有选中字体、但没有整组全选的字体组（此时底部提供「移除」）
function collectPartialPickedGroupNames() {
    var fullMap = {};
    var full = collectFullyPickedGroupNames();
    for (var f = 0; f < full.length; f++) fullMap[full[f]] = true;
    var seen = {};
    var out = [];
    $(".fontlist .fontitem.pick:not(.groupItem)").each(function () {
        var $grp = $(this).closest(".group");
        if (!$grp.length) return;
        var gname = $grp.find(".groupItem").first().attr("font_group_name") || "";
        if (!gname || fullMap[gname] || seen[gname]) return;
        seen[gname] = true;
        out.push(gname);
    });
    return out;
}

// 仅当“只选中了一个完整字体组”时返回组名；多选字体 / 多选多个组时返回空（不显示重命名）
function singlePickedGroupName() {
    var full = collectFullyPickedGroupNames();
    if (full.length !== 1) return "";
    var name = full[0];
    var outside = false;
    $(".fontlist .fontitem.pick:not(.groupItem)").each(function () {
        var $grp = $(this).closest(".group");
        var gn = $grp.length ? ($grp.find(".groupItem").first().attr("font_group_name") || "") : "";
        if (gn !== name) { outside = true; return false; }
    });
    if (outside) return "";
    return name;
}

// 按当前选择切换底部操作栏：
//   整组全选 → 重命名（单组）/ 排序 / 解散
//   只选了组内部分字体 → 移除（把字体移出所在字体组）
//   选中的字体不在字体组中 → 创建字体组（放进一个新组）
function syncPickModeUI() {
    var fullGroups = collectFullyPickedGroupNames();
    var partialGroups = collectPartialPickedGroupNames();
    var singleGroup = singlePickedGroupName();
    var hasGroupActs = fullGroups.length > 0;
    var hasPartial = partialGroups.length > 0;

    // 选中的字体里是否有「不在任何字体组中」的字体：底部显示「创建字体组」；否则在组内只显示「移除」
    var hasOutGroupFont = false;
    var pickedIds = Object.keys(g_pickfont || {});
    for (var pi = 0; pi < pickedIds.length; pi++) {
        var pf = fontages.index(pickedIds[pi]);
        if (pf && !groupNameOfFont(pf)) { hasOutGroupFont = true; break; }
    }
    var showActions = hasGroupActs || hasPartial || hasOutGroupFont;
    var canRemoveFonts = pickedIds.length > 0 && !hasGroupActs;

    // 选择变化后取消底部（如有）的确认态
    if (typeof resetFontRemoveConfirm === "function") resetFontRemoveConfirm();

    var $groupActs = $(".pick_group_actions");
    var $hint = $(".pick_hint");
    if ($groupActs.length) {
        $groupActs.toggleClass("hide", !showActions);
        $groupActs.find(".act_group_rename").toggleClass("hide", !singleGroup);
        $groupActs.find(".act_group_sort, .act_group_dissolve").toggleClass("hide", !hasGroupActs);
        $groupActs.find(".act_group_create").toggleClass("hide", !hasOutGroupFont);
        $groupActs.find(".act_font_out").toggleClass("hide", !hasPartial);
        if (hasGroupActs) {
            var gdesc = !!g_groupSortDesc[fullGroups[0]];
            var $sortBtn = $groupActs.find(".act_group_sort");
            $sortBtn.find("i").attr("class", "fa " + (gdesc ? "fa-sort-amount-desc" : "fa-sort-amount-asc"));
            $sortBtn.attr("title", gdesc
                ? "按字重倒序排序（粗→细），再点一次切换为正序"
                : "按字重正序排序（细→粗），再点一次切换为倒序");
        }
    }
    if ($hint.length) $hint.toggleClass("hide", showActions);
}

// 结构变更后按 id 恢复选中状态（重建 DOM 会丢失 .pick 类）
function reapplyPicks(ids) {
    if (!ids || !ids.length) {
        // 空组没有字体可高亮，仍要把组标题恢复成选中态
        if (g_pickMode === "group" && g_pickLastGroup >= 0) {
            var g0 = fontages.list[g_pickLastGroup];
            if (g0 && g0._type === "group") highlightPickedGroup(g0.groupName);
        }
        refPickfont();
        return;
    }
    var $list = $(".fontlist").length ? $(".fontlist") : $(document);
    for (var i = 0; i < ids.length; i++) {
        $list.find("#fid" + ids[i]).addClass("pick");
    }
    // 整组选中时把组标题也高亮回来
    if (g_pickMode === "group" && g_pickLastGroup >= 0) {
        var g = fontages.list[g_pickLastGroup];
        if (g && g._type === "group") highlightPickedGroup(g.groupName);
    }
    refPickfont();
}

// 高亮某个字体组的标题行（组选择状态的视觉反馈）
function highlightPickedGroup(groupName) {
    if (!groupName) return;
    $(".groupItem").removeClass("pickG");
    var $item = $(".groupItem").filter(function () {
        return $(this).attr("font_group_name") === groupName;
    }).first();
    if ($item.length) {
        $item.addClass("pickG");
        g_pickLastGroup_element = $item;
    }
}

function arryUnique(arry) {
    var hash = {};
    var temp = [];

    for (var i = 0; i < arry.length; i++) {
        if (!hash[arry[i]]) {
            hash[arry[i]] = true;
            temp.push(arry[i]);
        }
    }
    arry.splice(0, arry.length);

    for (var z = 0; z < temp.length; z++) {
        arry.push(temp[z]);
    }
}


//---------------------Fliter - UI-----------------------------

var booList_lang = {};
var booList_user = {};
var booList_fav = {};
// 每个大类各自的勾选状态：{ la: {...}, us: {...}, c1: {...} }
var g_barChecked = {};

// 读取某一标签栏的勾选状态；找不到复选框时默认显示（true），避免误隐藏字体
function collectBarChecked(barName, pool) {
    var map = {};
    for (var i = 0; i < pool.length; i++) {
        var cb = getTagCheckbox(barName, pool[i]);
        map[pool[i]] = cb ? cb.checked : true;
    }
    return map;
}

// 被隐藏的标签 → 按「字段」整理成集合：这些标签对应的字体一律不在列表里显示
function buildHiddenTagFieldMap() {
    var map = {};
    ensureTagGroups();
    var groups = g_settings.tagGroups;
    for (var i = 0; i < groups.length; i++) {
        var hidden = hiddenTagsOf(groups[i].id);
        if (!hidden || !hidden.length) continue;
        var set = {};
        for (var h = 0; h < hidden.length; h++) set[hidden[h]] = true;
        map[groups[i].field] = set;
    }
    return map;
}

// 每个「标签筛选组合」各自的滚动位置：切到别的标签再切回来，还停在原来的地方
var g_scrollMemo = {};
var g_scrollMemoKeys = [];
var G_SCROLL_MEMO_MAX = 60;
var g_scrollKeyCache = "";

// 缓存有上限，避免长时间使用中不断切换筛选组合导致 g_scrollMemo 无限增长
function ftSetScrollMemo(key, value) {
    if (!Object.prototype.hasOwnProperty.call(g_scrollMemo, key)) {
        g_scrollMemoKeys.push(key);
        if (g_scrollMemoKeys.length > G_SCROLL_MEMO_MAX) {
            var oldKey = g_scrollMemoKeys.shift();
            try { delete g_scrollMemo[oldKey]; } catch (e) { g_scrollMemo[oldKey] = undefined; }
        }
    }
    g_scrollMemo[key] = value;
}

function listScrollKey() {
    var parts = [];
    var bars = document.querySelectorAll(".chosebar");
    for (var bi = 0; bi < bars.length; bi++) {
        var bar = bars[bi];
        var on = [];
        var inputs = bar.querySelectorAll(".chooser_input");
        for (var ii = 0; ii < inputs.length; ii++) {
            var inp = inputs[ii];
            if (inp.classList.contains("input_all")) continue;
            if (inp.checked) on.push(inp.getAttribute("data-tag"));
        }
        parts.push(bar.id + ":" + on.join("|"));
    }
    return parts.join(";");
}

// 滚动时实时记下当前标签下的位置（scroll 事件不冒泡，必须直接绑在元素上）
function bindListScrollMemo() {
    $(".fontlist").off("scroll.listmemo").on("scroll.listmemo", function () {
        if (!g_scrollKeyCache) g_scrollKeyCache = listScrollKey();
        ftSetScrollMemo(g_scrollKeyCache, this.scrollTop);
    });
}

bindListScrollMemo();

//选择器被改变
function getbooList() {
    var $box = $(".fontlist");
    var box = $box.length ? $box[0] : null;

    // 复选框此时已经是新状态：先确定新的筛选签名
    var key = listScrollKey();
    g_scrollKeyCache = key;

    // 重绘时浏览器可能触发 scroll（滚动锚定），那些事件会把这个标签的位置写进 memo；
    // 所以必须在重绘之前先把要恢复的位置取出来
    var y = g_scrollMemo[key];
    if (y === undefined) y = 0;

    getbooListCore();

    if (!box) return;
    if (g_scrollSuppress) {
        ftSetScrollMemo(key, box.scrollTop);
        return;
    }
    var max = Math.max(0, box.scrollHeight - box.clientHeight);
    y = Math.max(0, Math.min(max, y));
    if (Math.abs(box.scrollTop - y) > 1) box.scrollTop = y;
    // 记下恢复后的真实位置，避免后续杂散 scroll 事件把它冲掉
    ftSetScrollMemo(key, box.scrollTop);
}
function getbooListCore() {
    // 「无」是隐藏的内部占位标签：只有当该栏所有可见标签都勾选（等价于「全部」）时才勾选它，
    // 否则只勾选部分具体标签时会把没打标签的字体也带出来。
    // 用原生 DOM 遍历，避免每次筛选都为每个复选框创建 jQuery 包装对象。
    var choseBars = document.querySelectorAll(".chosebar");
    for (var cbi = 0; cbi < choseBars.length; cbi++) {
        // 「无」只有在「全部」状态下才算选中；只选唯一一个可见标签时（「全部」已取消）不能把「无」带回来，
        // 否则单标签栏点标签和点「全部」没区别，等于点不动
        var allInp = choseBars[cbi].querySelector(".input_all");
        var allChecked = !allInp || allInp.checked;
        var noneInputs = [];
        var cInputs = choseBars[cbi].querySelectorAll(".chooser_input");
        for (var cii = 0; cii < cInputs.length; cii++) {
            var cInp = cInputs[cii];
            if (cInp.classList.contains("input_all")) continue;
            if (cInp.getAttribute("data-tag") === "无") { noneInputs.push(cInp); continue; }
            if (!cInp.checked) allChecked = false;
        }
        for (var cni = 0; cni < noneInputs.length; cni++) noneInputs[cni].checked = allChecked;
    }

    fontages.restVisiable();

    // 每个大类各自收集勾选状态
    ensureTagGroups();
    g_barChecked = {};
    var groups = g_settings.tagGroups;
    for (var gi = 0; gi < groups.length; gi++) {
        g_barChecked[groups[gi].id] = collectBarChecked(groups[gi].id, poolOfGroup(groups[gi].id));
    }
    booList_lang = g_barChecked["la"] || {};
    booList_user = g_barChecked["us"] || {};
    booList_fav = collectBarChecked("fv", pool_fav);

    refurDisplay();


    input_allRef();


    function input_allRef() {
        var allInputs = document.querySelectorAll(".input_all");
        for (var ai = 0; ai < allInputs.length; ai++) {
            var allEl = allInputs[ai];
            // 「全部」一旦被取消（例如点选单个标签做筛选）不能因为可见标签恰好全勾选就被自动勾回来：
            // 单标签栏里「只选这个标签」与「全部」否则无法区分
            var bool = !!allEl.checked;
            var parent = allEl.parentNode;
            if (parent && bool) {
                var sibs = parent.children;
                for (var si = 0; si < sibs.length; si++) {
                    var sib = sibs[si];
                    if (sib === allEl || !sib.classList || !sib.classList.contains("chooser_input")) continue;
                    if (!sib.checked) { bool = false; break; }
                }
            }
            allEl.checked = bool;
            // 只有当某栏存在未勾选标签（真的在筛选）时才高亮该栏的胶囊按钮
            var bar = allEl.closest ? allEl.closest(".chosebar") : null;
            if (bar) bar.classList.toggle("bar-filtering", !bool);
        }
    }

    // 如果有搜索关键词，在切换标签后重新搜索
    var curKw = $(".search_inp").val();
    if (curKw) {
        seacher_start(curKw);
    }
}


// 一次勾选变化可能连续触发多次筛选，下面几个测量都会读 offset / scrollHeight
// 强制同步重排；合并到同一帧只做一次，避免反复 layout thrashing
var g_layoutRefreshPending = false;
function scheduleLayoutRefresh() {
    if (g_layoutRefreshPending) return;
    g_layoutRefreshPending = true;
    requestAnimationFrame(function () {
        g_layoutRefreshPending = false;
        _updateGroupNumbers();
        showOverHeightBut();
    });
}

// ========== 当前文档字体筛选 ==========
// 点顶部「文」按钮：读取当前 Photoshop 文档所有文字图层用到的字体，只显示字体列表里匹配的字体。
var g_docFontFilter = { active: false, psSet: Object.create(null), count: 0, docName: "" };

function updateDocFontButton() {
    // 筛选开启时给 body 加类：列表里的字体组会扁平展开成单个字体项显示
    if (document.body) document.body.classList.toggle("doc-font-filter", !!g_docFontFilter.active);
    var $btn = $("#docfont_buttom");
    if (!$btn.length) return;
    $btn.toggleClass("on", !!g_docFontFilter.active);
    var $num = $btn.find(".df_num");
    if (g_docFontFilter.active) {
        $num.text(g_docFontFilter.count).removeClass("hide");
        $btn.attr("title", "只看当前文档字体（" + g_docFontFilter.count + " 个，点击关闭）");
    } else {
        $num.addClass("hide");
        $btn.attr("title", "只看当前文档字体");
    }
}

function docFontMatches(f) {
    if (!f) return false;
    var ps = String(f.postScriptName || "").toLowerCase();
    return !!(ps && g_docFontFilter.psSet[ps]);
}

function applyDocFontFilter(list) {
    if (!g_docFontFilter.active) return;
    for (var i = 0; i < list.length; i++) {
        var it = list[i];
        if (!it) continue;
        if (it._type === "group") {
            applyDocFontFilter(it.fonts || []);
            continue;
        }
        if (it._visiable && !docFontMatches(it)) it._visiable = false;
    }
}

// 应用/取消「只看当前文档字体」：按钮状态与列表筛选必须在同一帧内完成
// （先把 body 加上 doc-font-filter 再等 110ms 才筛选，会先闪一帧全部字体）
function ftRefreshDocFontFilterUI() {
    getbooList();
    updateDocFontButton();
}

function setDocFontFilterOff() {
    if (!g_docFontFilter.active) return;
    g_docFontFilter.active = false;
    g_docFontFilter.psSet = Object.create(null);
    g_docFontFilter.count = 0;
    g_docFontFilter.docName = "";
    if (typeof g_listScrollbarDirty !== "undefined") g_listScrollbarDirty = true;
    ftRefreshDocFontFilterUI();
}

// 按当前文档用到的字体名单计算「当前文档字体」筛选结果；没有可筛选字体时直接提示并返回 null
function prepareDocFontFilter(usedNames) {
    if (!usedNames || !usedNames.length) {
        showNotice("当前文档没有可筛选的字体");
        return null;
    }
    var psSet = Object.create(null);
    var unique = [];
    for (var i = 0; i < usedNames.length; i++) {
        var raw = String(usedNames[i] || "");
        var key = raw.toLowerCase();
        if (!key || psSet[key]) continue;
        psSet[key] = true;
        unique.push(raw);
    }
    if (!unique.length) {
        showNotice("当前文档没有可筛选的字体");
        return null;
    }
    // 统计字体列表里能匹配上的字体（PostScriptName 忽略大小写）
    var matchedKeys = Object.create(null);
    var matchCount = 0;
    (function walk(list) {
        for (var wi = 0; wi < list.length; wi++) {
            var it = list[wi];
            if (!it) continue;
            if (it._type === "group") { walk(it.fonts || []); continue; }
            var k = String(it.postScriptName || "").toLowerCase();
            if (k && psSet[k] && !matchedKeys[k]) {
                matchedKeys[k] = true;
                matchCount++;
            }
        }
    })(fontages.list);
    if (!matchCount) {
        showNotice("当前文档字体都不在字体库中");
        return null;
    }
    var missing = [];
    for (var u = 0; u < unique.length; u++) {
        if (!matchedKeys[String(unique[u]).toLowerCase()]) missing.push(unique[u]);
    }
    return { psSet: psSet, matchCount: matchCount, missing: missing };
}

function applyDocFontFilterPrepared(prepared, docName) {
    if (!prepared) return false;
    g_docFontFilter.active = true;
    g_docFontFilter.psSet = prepared.psSet;
    g_docFontFilter.count = prepared.matchCount;
    g_docFontFilter.docName = docName || "";
    if (typeof g_listScrollbarDirty !== "undefined") g_listScrollbarDirty = true;
    ftRefreshDocFontFilterUI();
    if (prepared.missing.length) {
        showToast("已只看当前文档字体（" + prepared.missing.length + " 个不在字体库）", "warn");
    }
    return true;
}

// 按当前文档用到的字体名单开启「当前文档字体」筛选（供主界面按钮扫描与字体检测页「N 种字体」共用）
function applyDocFontFilterByNames(usedNames, docName) {
    return applyDocFontFilterPrepared(prepareDocFontFilter(usedNames), docName);
}

function scanDocFontsForFilter() {
    if (typeof cs === "undefined" || !cs || typeof cs.evalScript !== "function") {
        showNotice("当前环境无法读取文档字体");
        return;
    }
    cs.evalScript("getTextLayersJson()", function (r) {
        var obj = null;
        try { obj = JSON.parse(String(r === undefined || r === null ? "" : r)); } catch (e) { obj = null; }
        if (!obj || !obj.ok) {
            if (obj && obj.reason === "no-doc") showNotice("当前文档没有文字图层");
            else showNotice("读取当前文档字体失败");
            return;
        }
        var layers = obj.layers || [];
        var usedNames = [];
        var textCount = 0;
        for (var i = 0; i < layers.length; i++) {
            var ly = layers[i] || {};
            var fonts = ly.fonts || [];
            if (!fonts.length) continue;
            textCount++;
            for (var j = 0; j < fonts.length; j++) {
                var raw = String(fonts[j] || "");
                if (raw) usedNames.push(raw);
            }
        }
        if (!textCount || !usedNames.length) {
            showNotice("当前文档没有文字图层");
            return;
        }
        applyDocFontFilterByNames(usedNames, obj.docName || "");
    });
}

function toggleDocFontFilter() {
    if (g_docFontFilter.active) {
        setDocFontFilterOff();
        return;
    }
    // 先确认有文档且有文字图层（和定位字体 / 字体检测保持同样的前置提示）
    if (typeof psCheckDocHasTextLayers === "function") {
        psCheckDocHasTextLayers(function () { scanDocFontsForFilter(); });
    } else {
        scanDocFontsForFilter();
    }
}

$(document).on("click", "#docfont_buttom", function () {
    toggleDocFontFilter();
});

function refurDisplay() {
    var visible = 0;

    ensureTagGroups();
    var hiddenMap = buildHiddenTagFieldMap();
    for (var gi = 0; gi < g_settings.tagGroups.length; gi++) {
        var g = g_settings.tagGroups[gi];
        if (g.visible === false || g.hiddenBar) continue;   // 隐藏的大类不参与筛选
        dealFontDisplay(fontages.list, g.field, g_barChecked[g.id] || {}, hiddenMap[g.field]);
    }

    dealFontDisplayFav(fontages.list, booList_fav);

    // 当前文档字体筛选：在标签筛选结果上再叠加一层（不改变标签池，标签栏不会因此消失）
    if (g_docFontFilter.active) applyDocFontFilter(fontages.list);

    var visibleFontCount = applyVisible(fontages.list);
    hideEmptyGourp();
    hideUnusedBar();
    scheduleLayoutRefresh();
    // 内部已用 rAF 合并，这里保持同步调用：getbooList 紧接着要按列表高度恢复滚动位置
    refWindowSize();

    // 筛选后一个字体都没有时给出提示，避免用户面对空白列表不知所措。
    // 可见数量在 applyVisible 遍历时顺手统计，不再额外做一次全列表 querySelectorAll。
    var oldTip = document.querySelector(".fontlist .filter-empty-tip");
    var oldLibTip = document.querySelector(".fontlist .lib-empty-tip");
    if (visibleFontCount === 0) {
        if (ftCountLibraryFonts() === 0) {
            // 字体库本身为空：只显示带安装/拖入引导的空库提示，不再叠一条筛选为空提示
            if (oldTip) oldTip.parentNode.removeChild(oldTip);
            if (!oldLibTip) ftRenderLibEmptyTip();
        } else {
            if (oldLibTip) oldLibTip.parentNode.removeChild(oldLibTip);
            if (!oldTip) {
                var tipBox = document.querySelector(".fontlist");
                if (tipBox) {
                    var tipEl = document.createElement("div");
                    tipEl.className = "empty_tip filter-empty-tip";
                    tipEl.textContent = "当前筛选条件下没有字体，点击各栏的「全部」可重置筛选";
                    tipBox.appendChild(tipEl);
                }
            }
        }
    } else {
        if (oldTip) oldTip.parentNode.removeChild(oldTip);
        if (oldLibTip) oldLibTip.parentNode.removeChild(oldLibTip);
    }


    //-------------

    function dealFontDisplay(list, tags, booList, hiddenSet) {
        for (var i = 0; i < list.length; i++) {
            if (list[i]._type == "font") {
                if (list[i]._visiable == true) {
                    // 被隐藏的标签：带着它的字体整体不显示，不能跑到别的标签下冒出来
                    if (hiddenSet && tagHasHidden(list[i][tags], hiddenSet)) {
                        list[i]._visiable = false;
                    }
                    else {
                        list[i]._visiable = tagIsin(list[i][tags], booList);
                    }
                }
            }
            else if (list[i]._type == "group") {
                dealFontDisplay(list[i].fonts, tags, booList, hiddenSet);
            }
        }
    }

    function tagHasHidden(tags, hiddenSet) {
        var list = effectiveTags(tags);
        for (var i = 0; i < list.length; i++) {
            if (hiddenSet[list[i]]) return true;
        }
        return false;
    }

    function dealFontDisplayFav(list, booList) {
        var showFaved = booList["已收藏"];
        var showUnfaved = booList["未收藏"];
        // 两个都选中或都没选中 = 不筛选
        if (showFaved === showUnfaved) return;

        for (var i = 0; i < list.length; i++) {
            if (list[i]._type == "font") {
                if (list[i]._visiable == true) {
                    if (showFaved && !list[i].tags_favorite) {
                        list[i]._visiable = false;
                    }
                    if (showUnfaved && list[i].tags_favorite) {
                        list[i]._visiable = false;
                    }
                }
            }
            else if (list[i]._type == "group") {
                dealFontDisplayFav(list[i].fonts, booList);
            }
        }
    }

    function tagIsin(tags, booList) {

        var list = effectiveTags(tags);
        var b = false;
        for (var i = 0; i < list.length; i++) {
            var v = booList[list[i]];
            // v == true 表示该标签被勾选（初始计数为 1），命中后累加用于统计标签使用情况
            if (v > 0) {
                b = true;
                booList[list[i]] = v + 1;
            }
            else if (v == 0) {
                booList[list[i]] = -1;
            }
        }
        //ftDebug(b);
        return b;

    }


    function applyVisible(list) {
        var count = 0;
        for (var i = 0; i < list.length; i++) {
            if (list[i]._type == "font") {
                var el = document.getElementById("fid" + list[i]._id);
                if (!el) continue;
                if (list[i]._visiable == true) {
                    el.classList.remove("hide");
                    count++;
                }
                else {
                    el.classList.add("hide");
                }
            }
            else if (list[i]._type == "group") {
                count += applyVisible(list[i].fonts);
            }
        }
        return count;
    }


    function hideEmptyGourp() {
        // 原生 DOM 遍历：组很多时比 jQuery 的 children().filter(":not(.hide)") 快得多
        var groups = document.getElementsByClassName("group");
        for (var gi = 0; gi < groups.length; gi++) {
            var el = groups[gi];
            var kids = el.children;
            var visibleKids = 0;
            for (var ci = 0; ci < kids.length; ci++) {
                if (!kids[ci].classList.contains("hide")) visibleKids++;
            }
            if (visibleKids <= 1) el.classList.add("hide");
            else el.classList.remove("hide");
        }
    }


}

// hideUnusedBar / refreshBarEmptyHint 已移到 tags.js

//---------------------SAVE--------------


//window.cep.fs.makedir ( __dirname + "/UserData")

var g_lastFontagesJson = null;

// 写盘用的精简字体记录：只保留重建列表 / 恢复标签收藏需要的字段，
// 不写 _visiable 等运行时字段，fontages.json 体积更小、序列化更快。
function fontForDisk(f) {
    if (!f) return null;
    if (f._type === "group") {
        var fonts = [];
        var list = f.fonts || [];
        for (var i = 0; i < list.length; i++) {
            var sub = fontForDisk(list[i]);
            if (sub) fonts.push(sub);
        }
        return { groupName: f.groupName, _type: "group", fonts: fonts };
    }
    var rec = {
        name: f.name || "",
        family: f.family || "",
        postScriptName: f.postScriptName || "",
        style: f.style || "",
        firstname: f.firstname || "",
        _file: f._file || "",
        _type: "font",
        tags_favorite: !!f.tags_favorite
    };
    if (f._id !== undefined) rec._id = f._id;
    // 所有持久化标签数组（含用户新建大类的 tags_c1、tags_c2 …）；空数组与旧版废弃字段不再写盘
    for (var k in f) {
        if (!Object.prototype.hasOwnProperty.call(f, k)) continue;
        if (k.indexOf("tags_") !== 0 || k === "tags_favorite") continue;
        if (k === "tags_com" || k === "tags_type" || k === "tags_weight" || k === "tags_other") continue;
        if ($.isArray(f[k]) && f[k].length) rec[k] = f[k];
    }
    return rec;
}

function saveFontages(fileName) {
    // 只保存 list 数据（精简字段），不保存 font 模板、length 和运行时字段
    try {
        if (!window.cep || !window.cep.fs) throw new Error("cep.fs 不可用");
        var list = [];
        for (var i = 0; i < fontages.list.length; i++) {
            var rec = fontForDisk(fontages.list[i]);
            if (rec) list.push(rec);
        }
        var data = JSON.stringify({ version: 2, list: list });
        // 内容没变化时跳过写盘（例如重复触发的保存）
        if (data === g_lastFontagesJson) return;
        var result = ftWriteFileAtomic(fileName, data);
        if (!result || result.err !== 0) {
            showToast("保存字体列表失败：" + fileName +
                "（err " + (result ? result.err : "unknown") + "）", "error");
            return;
        }
        g_lastFontagesJson = data;
    }
    catch (e) {
        ftDebug("保存字体列表失败：" + e);
        showToast("保存字体列表失败：" + e, "error");
    }
}


function loadFontages(fileName, silent) {
    var result;
    try {
        if (!window.cep || !window.cep.fs) return false;
        result = window.cep.fs.readFile(fileName);
    }
    catch (e) {
        ftDebug("读取字体列表失败：" + e);
        if (!silent) showToast("读取字体列表失败：" + e, "error");
        return false;
    }
    if (!result || result.err !== 0) {
        // 第一次使用（或文件被删除）时不弹错误，交给调用方走扫描流程
        if (!silent) {
            showToast("读取错误：" + fileName +
                "（err " + (result ? result.err : "unknown") + "）", "error");
        }
        return false;
    }

    var parsed;
    try {
        parsed = JSON.parse(result.data);
    }
    catch (e) {
        showToast("读取错误：字体列表文件已损坏\n" + fileName, "error");
        return false;
    }
    var list;
    // 兼容多种格式：{list:[...]} 或 {fontages:{list:[...]}} 或直接数组
    if (parsed && $.isArray(parsed.list)) {
        list = parsed.list;
    } else if (parsed && parsed.fontages && $.isArray(parsed.fontages.list)) {
        list = parsed.fontages.list;
    } else if ($.isArray(parsed)) {
        list = parsed;
    } else {
        showToast("读取错误：文件格式不正确", "error");
        return false;
    }
    fontages = new Fontages();
    fontages.list = list;
    g_lastFontagesJson = null;
    // 重新计算 length
    fontages.length = 0;
    function recalcLen(arr) {
        for (var i = 0; i < arr.length; i++) {
            if (!arr[i]) continue;
            if (arr[i]._type === "font") fontages.length++;
            else if (arr[i]._type === "group" && $.isArray(arr[i].fonts)) recalcLen(arr[i].fonts);
        }
    }
    recalcLen(list);
    fontages._rebuildIndex();
    // 兼容旧数据
    _migrateFontData(fontages.list);
    // 老数据里可能残留同名的字体组，读取时自愈合并
    fontages.mergeSameNameGroups();
    return true;
}

function _migrateFontData(list) {
    // 大类字段只取一次（原来每个字体 / 每个组都调 ensureTagGroups）
    var grps = (typeof ensureTagGroups === "function") ? ensureTagGroups() : [];
    var customFields = [];
    for (var cg = 0; cg < grps.length; cg++) {
        var cf = grps[cg] && grps[cg].field;
        if (cf && customFields.indexOf(cf) === -1) customFields.push(cf);
    }
    // 每个大类只能有一个标签：旧数据里同大类存了多个（如「字体管家、文渊」）时只保留第一个有效值
    function oneTag(arr) {
        if (!$.isArray(arr)) return [];
        for (var k = 0; k < arr.length; k++) {
            if (arr[k] && arr[k] !== "无") return [arr[k]];
        }
        return [];
    }
    function walk(arr) {
        if (!$.isArray(arr)) return;
        for (var i = 0; i < arr.length; i++) {
            var it = arr[i];
            if (!it) continue;
            if (it._type === "font") {
                // 保留已有标签 / 收藏数据（只去掉占位用的「无」，同大类多标签收敛为一个）
                it.tags_lang = oneTag(it.tags_lang);
                var allTagFields = ["tags_vendor", "tags_user"];
                for (var tf = 0; tf < allTagFields.length; tf++) {
                    it[allTagFields[tf]] = oneTag(it[allTagFields[tf]]);
                }
                for (var cf2 = 0; cf2 < customFields.length; cf2++) {
                    it[customFields[cf2]] = oneTag(it[customFields[cf2]]);
                }
                // 清理旧版功能栏废弃字段
                delete it.tags_com;
                delete it.tags_type;
                delete it.tags_weight;
                delete it.tags_other;
                if (it.tags_favorite === undefined) it.tags_favorite = false;
            } else if (it._type === "group") {
                walk(it.fonts);
            }
        }
    }
    walk(list);
}

var g_fontagesSaveTimer = null;

function nowSaveNow() {
    if (g_fontagesSaveTimer) {
        clearTimeout(g_fontagesSaveTimer);
        g_fontagesSaveTimer = null;
    }
    if (!window.cep || !window.cep.fs) return;
    var p1 = getConfigDir();
    window.cep.fs.makedir(p1);
    saveFontages(p1 + "/fontages.json");
    // 同步写入 Fonts.json / 组名.json，保证收藏、标签等详细信息随 Fonts 文件夹保存
    try {
        if (typeof fontages !== "undefined" && fontages && fontages.list &&
            typeof syncFontsFolderStructure === "function") {
            syncFontsFolderStructure();
        }
    } catch (eMetaSync) {
        ftDebug("[漫嵌] 写入字体详细信息失败：" + eMetaSync);
    }
}

// 写入合并 + 防抖：连续操作（收藏、拖拽、改标签）时不会反复同步写大文件造成卡顿
function nowSave() {
    if (g_fontagesSaveTimer) clearTimeout(g_fontagesSaveTimer);
    g_fontagesSaveTimer = setTimeout(nowSaveNow, 250);
}


// 标签被删掉后，如果原来只勾选了那个标签，重建后会出现「没有任何可见标签被勾选」导致列表空白；
// 这种情况统一回退到该栏的「全部」
function normalizeBarCheckedStates() {
    $(".chosebar").each(function () {
        var $bar = $(this);
        var anyChecked = false;
        $bar.find(".chooser_input:not(.input_all)").each(function () {
            var t = $(this).attr("data-tag");
            if (t === "无") return;
            if (this.checked) anyChecked = true;
        });
        if (!anyChecked) {
            $bar.find(".chooser_input").each(function () {
                this.checked = true;
            });
        }
    });
}

// 重置标签后：如果某个大类栏当前的筛选组合已经匹配不到任何字体
// （例如当前单选的小标签下只有刚被重置的这个字体 / 字体组），直接把该栏切回「全部」
function ftResetEmptyFilterBarsToAll() {
    ensureTagGroups();
    var groups = g_settings.tagGroups || [];
    for (var gi = 0; gi < groups.length; gi++) {
        var g = groups[gi];
        if (!g || !g.field) continue;
        var $bottom = $("#" + categoryBarId(g.id) + " > .bottom_bar");
        if (!$bottom.length) continue;
        var $all = $bottom.children(".input_all");
        if ($all.length && $all.get(0).checked) continue;
        var checked = {};
        var anyChecked = false;
        $bottom.children(".chooser_input:not(.input_all)").each(function () {
            if (this.checked) {
                checked[String($(this).attr("data-tag") || "")] = true;
                anyChecked = true;
            }
        });
        if (!anyChecked) continue;
        var hit = false;
        (function walk(list) {
            for (var i = 0; i < list.length && !hit; i++) {
                var it = list[i];
                if (!it) continue;
                if (it._type === "group") { walk(it.fonts || []); continue; }
                if (it._type !== "font") continue;
                var tags = effectiveTags(it[g.field]);
                for (var t = 0; t < tags.length; t++) {
                    if (checked[tags[t]]) { hit = true; break; }
                }
            }
        })(fontages.list);
        if (!hit) {
            // 切回「全部」：所有标签与「全部」勾选框一起勾选
            $bottom.children(".chooser_input").each(function () { this.checked = true; });
        }
    }
}

function reloadChooserBar(preserve) {
    var states = preserve ? captureBarStates() : null;
    tagFliter_barRefur();
    chooserToHTML();
    if (preserve) {
        applyBarStates(states);
        normalizeBarCheckedStates();
    }
    getbooList();
    // 合并进统一的布局刷新帧调度，避免额外 100ms 定时器造成延迟重排 / 轻微跳动
    scheduleLayoutRefresh();
}


function rufSetting() {
    // 列表整表重绘后只同步一次名称标签（含重名消歧）；之后切换视图只切 body 类
    if (typeof ensureFontNameLabels === "function") ensureFontNameLabels();
    if (g_vmod == 3) {
        $("#previewON")[0].checked = true;
        if (typeof ftSetPreviewTextInputVisible === "function") ftSetPreviewTextInputVisible(true);
        else $(".preview_text").css("display", "block");
        // 列表刚重绘过，缓存必须失效后再写一次
        if (typeof invalidatePreviewText === "function") invalidatePreviewText();
        fontlistDisplayFromPreview();
    } else {
        // 名称视图（兼容旧版 viewMode=1）
        g_vmod = 2;
        $("#view_mod2_inp")[0].checked = true;
        fontlistDisplayFromFamily();
    }

    // 列表每次重绘都会走到这里，用一条 CSS 规则代替对上千元素逐个写内联样式
    applyFontSize();
}

// 主界面点击「预览」按钮时：若 Photoshop 当前活动图层是文字图层，
// 把该文字图层的文字同步到预览框并刷新字体预览；不是文字图层时不做任何修改。
// 在预览界面停留时，会轮询 Photoshop 活动文字图层，切换文字图层或图层文字变化后自动切换下方预览文字。
var g_previewTextSyncSeq = 0;
var FT_PREVIEW_MAX_CHARS = 8;   // 文字图层内容过长时预览框最多只显示 8 个字
// 当前预览文字来自文字图层时的完整文字（按原始换行拆好的行数组），供预览悬停提示浮层显示全部文字
var g_previewLayerTextLines = [];
var PREVIEW_LAYER_POLL_INTERVAL = 800;   // 预览视图下轮询活动文字图层切换的间隔（毫秒）
var g_previewPollBusy = false;
var g_previewPollReady = false;          // 首次轮询只记录基线，不覆盖已有预览文字
var g_previewPollLayerKey = "";
var g_previewPollSig = "";

function ftPreviewLayerKeyFromResp(obj) {
    if (!obj) return "";
    var docId = String(obj.docId === undefined || obj.docId === null ? "" : obj.docId);
    var layerId = String(obj.layerId === undefined || obj.layerId === null ? "" : obj.layerId);
    return docId + "|" + layerId;
}

function ftPreviewLayerTextSig(lines, flat) {
    if (lines && lines.length) return lines.join("\u0001");
    return String(flat === undefined || flat === null ? "" : flat);
}

function applyPreviewTextFromLayerResp(obj, animate) {
    var lines = ftPreviewLayerLinesFromResp(obj);
    var flat = lines.length ? lines.join(" ") : String(obj.text === undefined || obj.text === null ? "" : obj.text);
    var text = ftPreviewTextLimit(flat);
    var $inp = $(".preview_text");
    if (!$inp.length) return;
    g_previewLayerTextLines = lines;
    g_previewPollLayerKey = ftPreviewLayerKeyFromResp(obj);
    g_previewPollSig = ftPreviewLayerTextSig(lines, flat);
    g_previewPollReady = true;
    // 无损刷新：只在预览文字真正变化时就地更新文字内容；
    // 不重播列表淡入/位移动画、不重绘节点、不改滚动位置，避免切换文字图层时界面抖一下
    var prevVal = String($inp.val() === undefined || $inp.val() === null ? "" : $inp.val());
    if (prevVal !== text) {
        $inp.val(text);
        if (typeof invalidatePreviewText === "function") invalidatePreviewText();
        if (typeof fontlistDisplayFromPreview === "function") fontlistDisplayFromPreview(true);
    }
    if (typeof g_settings !== "undefined" && g_settings.previewText !== text) {
        g_settings.previewText = text;
        saveSettings();
    }
    // 悬停浮层正在显示时，同步刷新字体显示面板里的完整文字
    if (typeof refreshVisiblePreviewFontTip === "function") refreshVisiblePreviewFontTip();
}

function ftPreviewLayerLinesFromResp(obj) {
    var lines = [];
    if (obj && Object.prototype.toString.call(obj.lines) === "[object Array]") {
        for (var i = 0; i < obj.lines.length; i++) {
            lines.push(String(obj.lines[i] === undefined || obj.lines[i] === null ? "" : obj.lines[i]));
        }
    }
    if (lines.length) return lines;
    var raw = String(obj && obj.text !== undefined && obj.text !== null ? obj.text : "");
    if (raw === "") return [];
    var parts = raw.split(/\r\n|\r|\n/);
    for (var j = 0; j < parts.length; j++) lines.push(parts[j]);
    return lines;
}

function ftPreviewTextLimit(text) {
    var s = String(text === undefined || text === null ? "" : text);
    if (s.length <= FT_PREVIEW_MAX_CHARS) return s;
    // 按字符截取（代理对算一个字符，避免把 emoji 等截成半个乱码）
    var out = [];
    for (var i = 0; i < s.length && out.length < FT_PREVIEW_MAX_CHARS;) {
        var code = s.charCodeAt(i);
        if (code >= 0xD800 && code <= 0xDBFF && i + 1 < s.length) {
            out.push(s.substr(i, 2));
            i += 2;
        } else {
            out.push(s.charAt(i));
            i += 1;
        }
    }
    return out.join("");
}

function cancelPreviewTextSync() {
    g_previewTextSyncSeq++;
}

function syncPreviewTextFromActiveTextLayer() {
    var seq = ++g_previewTextSyncSeq;
    try {
        ftEvalJsxFresh("ps_getActiveTextLayerContent()", function (raw) {
            // 只接受最后一次点击的返回；期间切到「名称」视图后不再覆盖
            if (seq !== g_previewTextSyncSeq) return;
            if (g_vmod !== 3) return;
            var obj = null;
            try { obj = JSON.parse(String(raw === undefined || raw === null ? "" : raw)); } catch (eP) { obj = null; }
            if (!obj) return;
            if (obj.isText !== true) {
                // 非文字图层：不改预览文字，只记录当前活动图层；之后切回文字图层时轮询才会更新
                g_previewPollLayerKey = ftPreviewLayerKeyFromResp(obj);
                g_previewPollSig = "";
                g_previewPollReady = true;
                return;
            }
            applyPreviewTextFromLayerResp(obj, true);
        });
    } catch (e) { }
}

// 预览界面轮询：切换 Photoshop 文字图层（或图层文字被修改）时，自动把下方预览文字切到新图层文字
function pollActiveTextLayerForPreview() {
    if (g_previewPollBusy) return;
    if (typeof g_vmod === "undefined" || g_vmod !== 3) return;
    if (typeof currentAppPage === "function" && currentAppPage() !== "main") return;
    if (typeof document !== "undefined" && document.hidden) return;
    if (typeof cs === "undefined" || !cs || typeof cs.evalScript !== "function") return;
    g_previewPollBusy = true;
    try {
        cs.evalScript("ps_getActiveTextLayerContent()", function (raw) {
            g_previewPollBusy = false;
            if (typeof g_vmod === "undefined" || g_vmod !== 3) return;
            var obj = null;
            try { obj = JSON.parse(String(raw === undefined || raw === null ? "" : raw)); } catch (eP) { obj = null; }
            if (!obj) return;
            var layerKey = ftPreviewLayerKeyFromResp(obj);
            var isText = obj.isText === true;
            var lines = isText ? ftPreviewLayerLinesFromResp(obj) : [];
            var flat = isText ? (lines.length ? lines.join(" ") : String(obj.text === undefined || obj.text === null ? "" : obj.text)) : "";
            var sig = isText ? ftPreviewLayerTextSig(lines, flat) : "";
            if (!g_previewPollReady) {
                // 页面刚打开就处于预览视图时，首次只记录当前活动图层作为基线，不主动覆盖已有预览文字
                g_previewPollReady = true;
                g_previewPollLayerKey = layerKey;
                g_previewPollSig = sig;
                return;
            }
            if (isText) {
                if (layerKey === g_previewPollLayerKey && sig === g_previewPollSig) return;
                applyPreviewTextFromLayerResp(obj, true);
            } else {
                // 切到非文字图层：保持原预览文字不变，只记录图层变化；切回文字图层时会触发更新
                g_previewPollLayerKey = layerKey;
                g_previewPollSig = "";
            }
        });
    } catch (ePollLayer) {
        g_previewPollBusy = false;
    }
}
var g_previewPollIntervalId = 0;
function ftSyncPreviewTextPoll() {
    var need = false;
    try {
        need = (typeof g_vmod !== "undefined" && g_vmod === 3) &&
            (typeof currentAppPage === "function" && currentAppPage() === "main") &&
            !(typeof document !== "undefined" && document.hidden);
    } catch (eNeed) { need = false; }
    if (need) {
        if (!g_previewPollIntervalId) {
            g_previewPollIntervalId = setInterval(pollActiveTextLayerForPreview, PREVIEW_LAYER_POLL_INTERVAL);
        }
    } else if (g_previewPollIntervalId) {
        clearInterval(g_previewPollIntervalId);
        g_previewPollIntervalId = 0;
    }
}

//------------------main---------

// 包在 IIFE 里：以前全局 `var event` 会覆盖浏览器内置的 window.event
(function () {
    var persistEvent = new CSEvent();
    persistEvent.type = "com.adobe.PhotoshopPersistent"; // 注册持久化运行事件
    persistEvent.scope = "APPLICATION";
    persistEvent.extensionId = cs.getExtensionID();
    cs.dispatchEvent(persistEvent);
})();


displayDIYTagsName();

// 应用持久化的界面设置（主题、字号、视图模式、标签栏显隐、自定义标签名）
function initUIFromSettings() {
    applyThemeOverride();
    applyFontNameUiSetting();
    applyBarVisibility();
    if (typeof applyTagsFilterVisibility === "function") applyTagsFilterVisibility();
    displayDIYTagsName();

    // 预览文字不保留上次内容：启动时使用默认预览文字
    var defPreviewText = (typeof ftDefaultPreviewText === "function") ? ftDefaultPreviewText() : "预览文字";
    g_settings.previewText = defPreviewText;
    $(".preview_text").val(defPreviewText);
    $(".srang").text(g_fsize);
    rufSetting();

    // 设置页「字体检测」初始为空状态
    if (typeof renderFontCheckIdle === "function") renderFontCheckIdle();
    // 选区 OCR 页初始为空状态
    if (typeof renderOcrIdle === "function") renderOcrIdle();

    // 界面文字的简繁显示（跟随系统 / 固定简体 / 固定繁体·台湾用语）
    if (typeof ftUIInit === "function") ftUIInit();
    // 界面语言应用后按当前简繁重新设置默认预览文字，并刷新预览视图
    if (typeof resetPreviewTextToDefault === "function") resetPreviewTextToDefault(false);
    if (typeof g_vmod !== "undefined" && g_vmod === 3 && typeof fontlistDisplayFromPreview === "function") {
        if (typeof invalidatePreviewText === "function") invalidatePreviewText();
        fontlistDisplayFromPreview(true);
    }
}

// 设置页「主题」状态说明：与界面语言提示分开类名，避免被 i18n.js 的 .ui_lang_hint 覆盖
function syncThemeHint() {
    var label = g_themeOverride === "light" ? "浅色" : (g_themeOverride === "dark" ? "深色" : "跟随 Photoshop");
    $(".ui_theme_hint").text("当前主题：" + label);
}

// 设置页「列表名称字体」：只切换 body 类，无需整表重绘（预览视图仍由 .fontitem 内联字体渲染）
function applyFontNameUiSetting() {
    var useUi = !!(g_settings && g_settings.fontNameUiFont);
    $("body").toggleClass("font-name-ui", useUi);
    $(".ui_fontname_opt").each(function () {
        var mine = String($(this).attr("data-fontname") || "font");
        $(this).toggleClass("on", (mine === "ui") === useUi);
    });
}

$(document).on("click", ".ui_fontname_opt", function () {
    var v = String($(this).attr("data-fontname") || "font");
    g_settings.fontNameUiFont = (v === "ui");
    applyFontNameUiSetting();
    saveSettings();
});

// ========== 主题切换 ==========
function applyThemeOverride() {
    var $darkLink = $("#css_dark");
    var $topcoat = $("#css_topcoat");
    var $icon = $(".theme_toggle_buttom i");
    var $toggle = $(".theme_toggle_buttom");
    var $body = $("body");

    $body.removeClass("theme-light theme-dark");

    if (g_themeOverride === "light") {
        // href 没变就不重设，避免重复点击主题按钮时反复请求 CSS
        if ($topcoat.attr("href") !== "css/topcoat-desktop-light.css") {
            $topcoat.attr("href", "css/topcoat-desktop-light.css");
        }
        // href="" 会被浏览器解析成当前页面地址，导致又把 index.html 当 CSS 请求一次
        if ($darkLink.attr("href") !== undefined) $darkLink.removeAttr("href");
        if (!$darkLink.prop("disabled")) $darkLink.prop("disabled", true);
        $body.addClass("theme-light").removeClass("ps-dark");
        $body.css("background-color", "#e8e8e8");
        $(".fontlist_box").css("background-color", "rgba(31, 31, 29, 0.04)");
        $(".search_inp, .preview_text").css("color", "#3F3F3F");
        $(".foot").css("box-shadow", "0 1px 0 rgba(85, 85, 85, 0.1) inset");
        $icon.attr("class", "fa fa-sun-o");
        $toggle.attr("title", "主题：浅色（点击切换为深色）");
    } else if (g_themeOverride === "dark") {
        if ($topcoat.attr("href") !== "css/topcoat-desktop-dark.css") {
            $topcoat.attr("href", "css/topcoat-desktop-dark.css");
        }
        if ($darkLink.prop("disabled")) $darkLink.prop("disabled", false);
        if ($darkLink.attr("href") !== "css/dark2.css") $darkLink.attr("href", "css/dark2.css");
        $body.addClass("theme-dark ps-dark");
        $body.css("background-color", "#323232");
        $(".fontlist_box").css("background-color", "rgba(0, 0, 0, 0.15)");
        $(".search_inp, .preview_text").css("color", "#cccccc");
        $(".foot").css("box-shadow", "0 1px 0 rgba(34, 33, 33, 0.52) inset");
        $icon.attr("class", "fa fa-moon-o");
        $toggle.attr("title", "主题：深色（点击切换为跟随 Photoshop）");
    } else {
        // auto: 清空手动样式，让 PS_theme.js 和 dark CSS 接管
        $body.css("background-color", "");
        $(".fontlist_box").css("background-color", "");
        $(".search_inp, .preview_text").css("color", "");
        $(".foot").css("box-shadow", "");
        if (typeof setUIColors === "function") {
            setUIColors();
        }
        // setUIColors 会改写图标，这里统一为「跟随」状态
        $icon.attr("class", "fa fa-adjust");
        $toggle.attr("title", "主题：跟随 Photoshop（点击切换为浅色）");
    }

    // 同步设置页里的主题选项
    var activeTheme = g_themeOverride || "auto";
    $(".ui_theme_opt").each(function () {
        $(this).toggleClass("on", String($(this).attr("data-theme") || "auto") === activeTheme);
    });

    syncThemeHint();
    g_settings.theme = g_themeOverride;
    saveSettings();
}

$(document).on("click", ".ui_theme_opt", function () {
    var v = String($(this).attr("data-theme") || "auto");
    if (v !== "light" && v !== "dark") v = "";
    if (g_themeOverride === v) return;
    g_themeOverride = v;
    applyThemeOverride();
});

// 字体信息是只读的（内容来自备份 / 恢复用的字体数据），这里不再提供编辑入口


var fontages = new Fontages();

migrateLegacyConfig();
loadSettings();
initUIFromSettings();

// ---------- 面板尺寸记忆：恢复上次尺寸 + 拖大小时防抖记录 ----------
function ftApplyPanelSize() {
    var s = g_settings && g_settings.panelSize;
    if (!s || !(s.w > 0) || !(s.h > 0)) return;
    var w = Math.max(290, Math.min(9000, Math.round(s.w)));
    var h = Math.max(480, Math.min(9000, Math.round(s.h)));
    try {
        if (typeof window.__adobe_cep__ !== "undefined" && window.__adobe_cep__ && typeof window.__adobe_cep__.resizeContent === "function") {
            window.__adobe_cep__.resizeContent(w, h);
        }
    } catch (e) { }
}

function ftBindPanelSizeMemo() {
    var timer = 0;
    $(window).on("resize", function () {
        if (timer) clearTimeout(timer);
        timer = setTimeout(function () {
            timer = 0;
            var w = Math.round(window.innerWidth), h = Math.round(window.innerHeight);
            if (!(w > 0) || !(h > 0)) return;
            if (g_settings.panelSize && g_settings.panelSize.w === w && g_settings.panelSize.h === h) return;
            g_settings.panelSize = { w: w, h: h };
            saveSettings();
        }, 500);
    });
}
try { ftApplyPanelSize(); } catch (eApplyPS) { }
try { ftBindPanelSizeMemo(); } catch (eBindPS) { }

// 字体来源统一改为扩展目录下的 Fonts 文件夹：每次启动都重新扫描，
// 并读取旧的 fontages.json 以保留同名字体的收藏、分组和顺序
var g_forceRescanAtBoot = forceRescanRequested();
if (g_forceRescanAtBoot) {
    try {
        if (window.cep && window.cep.fs) window.cep.fs.deleteFile(getConfigDir() + "/fontages.json");
    } catch (e) { }
    g_lastFontagesJson = null;
    g_lastFolderSyncSig = null;
    fontages = new Fontages();
} else {
    loadFontages(getConfigDir() + "/fontages.json", true);
}
refurFontags(false, false, function (ok) {
    if (!g_forceRescanAtBoot) return;
    if (ok) {
        clearForceRescan();
        _migrateFontData(fontages.list);
        nowSaveNow();
        return;
    }
    showToast("读取字体库失败，请重新打开面板", "error");
});
refreshFontsFolderBaseline();
startFontsFolderWatcher();

// 设置里可能有用户新建的标签大类：不管字体列表有没有加载，都先把标签栏建出来
try {
    ensureTagGroups();
    ensureCategoryBars();
    displayDIYTagsName();
    // 字体列表还没读到时，也先把设置里保存的标签显示出来，避免标签栏一片空白
    if (!$(".chosebar_box > .chosebar > .bottom_bar").children().length) {
        tagFliter_barRefur();
        chooserToHTML();
    }
    renderTagManage();
    syncTagMoreControls();
    fillOcrGenerateFontPicker();
} catch (e) {
    ftDebug("初始化标签大类失败：" + e);
}

//-------选中字体操作--------------------------------


// 「解散」：把组内字体放回列表并删除这个组（空组直接删掉），点两次确认
// 把当前选中的字体放进一个新组（原顶部「新建字体组」按钮已改为「修补图像」入口，
// 选中不在组内的字体后底部操作栏显示「创建字体组」按钮；没有选中字体时创建空组）
function ftCreateGroupFromPicked() {
    var ids = Object.keys(g_pickfont);
    var name = pf_newGroup();
    if (!name) return;

    fontagasToHTML(fontages);
    getbooList();
    reapplyPicks(ids);
    highlightPickedGroup(name);
    _updateGroupNumbers();
    refPickfont();
    refWindowSize();

    // 空组：自动展开，直接看到「空组」提示
    if (!ids.length) {
        setGroupExpanded(name, true);
        var $item = $(".groupItem").filter(function () {
            return $(this).attr("font_group_name") === name;
        }).first();
        if ($item.length) $item[0].scrollIntoView({ block: "center" });
    }

    // 创建成功不再弹提示（组会高亮/滚动到可见，足够直观）
}


// 「改名」：给当前选中的整个字体组重命名（输入框就在第一行里）
// 统一的重命名实现：idx 是组在 fontages.list 里的位置
// 打开「设置标签」时的下拉框：每个标签大类一行
// ========== 字体检测：扫描当前文档的所有文字图层 ==========

// 统一的应用页面切换（main / settings / fontcheck / ocr）
// 只同步标签栏的「全部」复选框和筛选高亮，不重绘字体列表。
// 设置页里隐藏 / 显示标签会重建标签栏，返回主界面时用它保证界面和真实勾选一致。
function syncBarCheckedUI() {
    $(".chosebar").each(function () {
        var $bar = $(this);
        var $chips = $bar.find(".chooser_input:not(.input_all)");
        if (!$chips.length) return;          // 标签栏还没渲染好，别动它的状态
        var all = true;
        $chips.each(function () {
            if ($(this).attr("data-tag") === "无") return;
            if (!this.checked) all = false;
        });
        $bar.find('.chooser_input[data-tag="无"]').each(function () { this.checked = all; });
        $bar.find(".input_all").each(function () { this.checked = all; });
        $bar.toggleClass("bar-filtering", !all);
    });
}

// 切页防抖：右上角「设置」按钮和设置页「返回」按钮在同一屏幕位置，
// 快速连点（双击）时第二次点击会落在刚切出来的另一页的按钮上，导致刚返回又被点回设置。
// 这里记录最近一次切页时间与目标页，极短时间内忽略反方向的切页点击。
var g_pageSwitchAt = 0;
var g_pageSwitchTo = "";
var g_overHeightRaf1 = 0;
var g_overHeightRaf2 = 0;
var g_overHeightTimer = 0;

// 回到主界面后的标签栏高度 / 展开图标测量：多次调用合并到同一轮 rAF + 定时器
function scheduleMainPageMeasure() {
    if (typeof showOverHeightBut !== "function") return;
    showOverHeightBut();
    // 布局稳定后再量一次；面板在后台时 rAF 可能被暂停，再加定时器兜底
    if (g_overHeightRaf1) cancelAnimationFrame(g_overHeightRaf1);
    if (g_overHeightRaf2) cancelAnimationFrame(g_overHeightRaf2);
    g_overHeightRaf1 = requestAnimationFrame(function () {
        g_overHeightRaf1 = 0;
        g_overHeightRaf2 = requestAnimationFrame(function () {
            g_overHeightRaf2 = 0;
            showOverHeightBut();
        });
    });
    if (g_overHeightTimer) clearTimeout(g_overHeightTimer);
    g_overHeightTimer = setTimeout(function () {
        g_overHeightTimer = 0;
        showOverHeightBut();
    }, 120);
}

function showAppPage(which, force) {
    if (which !== "settings" && which !== "fontcheck" && which !== "ocr" && which !== "repair" && which !== "filtersettings" && which !== "ocrsettings") which = "main";
    var now = Date.now();
    if (!force && which !== g_pageSwitchTo && now - g_pageSwitchAt < 280) return;

    var cur = currentAppPage();
    // 标记当前页面，供底部提示卡片避让对应页面的固定按钮栏（见 panel.css）
    $("body").removeClass("ft-page-main ft-page-settings ft-page-fontcheck ft-page-ocr ft-page-repair ft-page-filtersettings ft-page-ocrsettings").addClass("ft-page-" + which);
    if (cur !== which) {
        g_pageSwitchAt = now;
        g_pageSwitchTo = which;
        // 进入字体检测页时重置上一次的全选状态；离开时由 fcRestoreLayers 还原独显与原来的选中
        if (which === "fontcheck" && cur !== "fontcheck" && typeof fcResetSelectionState === "function") fcResetSelectionState();
        // 切页时隐藏全局底部提示卡片，避免切页后残留
        ftHideNoticeNow();
        // 离开字体检测页时：还原独显 + 恢复 Photoshop 原来选中的图层
        if (which !== "fontcheck" && typeof fcRestoreLayers === "function") fcRestoreLayers();
        $(".page1, .page2, .page3, .page4, .page5, .page6, .page7, .page8").hide();
        if (which === "settings") $(".page3").show();
        else if (which === "fontcheck") $(".page4").show();
        else if (which === "ocr") $(".page5").show();
        else if (which === "repair") $(".page6").show();
        else if (which === "filtersettings") $(".page7").show();
        else if (which === "ocrsettings") $(".page8").show();
        else $(".page1").show();
    } else {
        g_pageSwitchAt = now;
        g_pageSwitchTo = which;
    }

    if (which === "filtersettings") {
        if (typeof applyFilterDisplayOptions === "function") applyFilterDisplayOptions();
        // 进入筛选栏设置页时刷新标签分类列表（有签名缓存，内容没变不会重建 DOM）
        if (typeof renderTagManage === "function") renderTagManage();
    }
    if (which === "ocrsettings") {
        if (typeof fillOcrGenerateFontPicker === "function") fillOcrGenerateFontPicker();
        if (typeof ocrGenerateFontMenuOpen === "function") ocrGenerateFontMenuOpen(false);
    }

    // 进入设置页时刷新标签管理（内部有签名缓存，内容没变不会重建 DOM）并同步「更多」/字体库/OCR 生成图层字体设置项
    if (which === "settings") {
        if (typeof renderTagManage === "function") renderTagManage();
        if (typeof syncTagMoreControls === "function") syncTagMoreControls();
        if (typeof updateFontLibCardInfo === "function") updateFontLibCardInfo();
        if (typeof fillOcrGenerateFontPicker === "function") fillOcrGenerateFontPicker();
        if (typeof ocrGenerateFontMenuOpen === "function") ocrGenerateFontMenuOpen(false);
    }

    if (typeof refWindowSize === "function") refWindowSize();

    // 轮询按页面启停：离开 OCR / 修补页就停表，避免后台空转与多余 evalScript
    if (typeof ftSyncPreviewTextPoll === "function") { try { ftSyncPreviewTextPoll(); } catch (ePollP) { } }
    if (which === "ocr") {
        if (typeof startOcrLayerPoll === "function") { try { startOcrLayerPoll(); } catch (ePollO) { } }
    } else if (typeof stopOcrLayerPoll === "function") {
        try { stopOcrLayerPoll(); } catch (ePollO2) { }
    }
    if (which !== "repair" && typeof window !== "undefined" && typeof window.repairStopPoll === "function") {
        try { window.repairStopPoll(); } catch (ePollR) { }
    }

    // 回到主界面：立刻同步一次标签栏状态和展开图标，避免残留一帧旧状态。
    // 设置页的进入 / 返回现在也统一走这里（以前 ui.js 直接 show/hide，会跳过重算）。
    if (which === "main") {
        syncBarCheckedUI();
        scheduleMainPageMeasure();
    }
}

function escapeHtml(s) {
    var str = String(s === undefined || s === null ? "" : s);
    return str.replace(FT_HTML_ESC_RE, function (ch) { return FT_HTML_ESC_MAP[ch]; });
}

// ========== 字体组：底部操作栏里的重命名 / 排序 / 解散 ==========
// 组名是用户可改的，可能含引号 / 方括号等选择器特殊字符，
// 直接拼进 [attr="..."] 会破坏选择器甚至抛异常，改为遍历比较属性值
function findGroupHeaderByName(gname) {
    return $('.fontlist .fontitem.groupItem').filter(function () {
        return $(this).attr('font_group_name') === gname;
    }).first();
}

$(document).on("click", ".act_group_rename", function () {
    var gname = singlePickedGroupName();
    if (!gname) { showToast("只能对单个字体组重命名", "warn"); return; }
    var $header = findGroupHeaderByName(gname);
    startGroupRename($header, gname);
});

$(document).on("click", ".act_group_sort", function () {
    var names = collectPickedGroupNames();
    if (!names.length) { showToast("请先选中字体或字体组", "warn"); return; }
    // 对同一组连续点击「排序」：第一次小→大（正序），再点一次大→小（倒序），来回切换
    var last = g_groupSortDesc[names[0]];
    var desc = (last === undefined) ? false : !last;
    for (var i = 0; i < names.length; i++) g_groupSortDesc[names[i]] = desc;
    sortFontGroupsByPostScriptName(names, false, desc);
    var $btn = $(this);
    $btn.find("i").attr("class", "fa " + (desc ? "fa-sort-amount-desc" : "fa-sort-amount-asc"));
    $btn.attr("title", desc
        ? "按字重倒序排序（粗→细），再点一次切换为正序"
        : "按字重正序排序（细→粗），再点一次切换为倒序");
});

var g_groupDissolveTimer = null;

// 取消底部（如有）的删除字体确认态（目前删除功能已移到字体详细信息里）
function resetFontRemoveConfirm() { }

// 查找字体文件在 Fonts 下的相对路径（优先按当前分组布局，找不到再按文件名递归兜底）
function ftFontRelativePathInFolder(font, dir) {
    if (!font || !dir) return "";
    var fs = null;
    try { if (typeof require === "function") fs = require("fs"); } catch (eFs) { fs = null; }
    function norm(p) {
        return String(p || "").replace(/\\/g, "/").replace(/\/+$/, "");
    }
    var base = norm(dir);
    var disk = norm(fontFileDiskPath(font));
    if (disk && disk.indexOf(base + "/") === 0) {
        var rel = disk.slice(base.length + 1);
        if (!fs || fs.existsSync(disk)) return rel;
    }
    if (!fs) return "";
    var wantFile = String(font._file || "").toLowerCase();
    if (!wantFile) return "";
    var found = "";
    (function walk(curDir, relPrefix) {
        if (found) return;
        var names = [];
        try { names = fs.readdirSync(curDir); } catch (eRd) { return; }
        for (var i = 0; i < names.length; i++) {
            var nm = names[i];
            if (!nm || nm.charAt(0) === ".") continue;
            var fp = curDir + "/" + nm;
            var st = null;
            try { st = fs.statSync(fp); } catch (eSt) { continue; }
            if (!st) continue;
            if (st.isDirectory()) {
                walk(fp, relPrefix + nm + "/");
            } else if (st.isFile() && nm.toLowerCase() === wantFile) {
                found = relPrefix + nm;
                return;
            }
        }
    })(base, "");
    return found;
}

// 调用内置字体工具（tools/font_install.py）的统一入口：args 为参数数组（如 ["--recycle", p1, p2]）
function ftRunFontInstallTool(args, cb) {
    var cp = null;
    try { cp = (typeof require === "function") ? require("child_process") : null; } catch (eCp) { cp = null; }
    if (!cp) { cb("当前环境不支持（缺少 Node）", null); return; }
    var launch = (window.FTLocalService && window.FTLocalService.pythonLaunch)
        ? window.FTLocalService.pythonLaunch(ftProgramBaseDir(), {}) : null;
    if (!launch || !launch.exe) { cb("找不到内置 Python 运行时", null); return; }
    var script = String(ftProgramBaseDir() || "").replace(/\\/g, "/") + "/tools/font_install.py";
    var all = [script].concat(args || []);
    try {
        cp.execFile(launch.exe, all, { env: launch.env, timeout: 120000, maxBuffer: 1024 * 1024 }, function (err, stdout, stderr) {
            var text = String(stdout || "").trim();
            var obj = null;
            var start = text.indexOf("{"), end = text.lastIndexOf("}");
            if (start !== -1 && end >= start) {
                try { obj = JSON.parse(text.slice(start, end + 1)); } catch (eP) { obj = null; }
            }
            if (!obj) { cb(String(stderr || (err && err.message) || err || "没有返回结果").slice(0, 160), null); return; }
            cb(null, obj);
        });
    } catch (e) { cb(String(e), null); }
}

// 从插件字体库删除选中字体：直接把 Fonts 下的字体文件移到 Windows 回收站（可从回收站还原），
// 不卸载 Windows 已安装字体；删除后重新扫描刷新列表与 JSON。
// 删除整个字体组：把字体组文件夹作为一个整体送入回收站
function removeFontGroupFromLibrary(groupName) {
    groupName = String(groupName || "");
    if (!groupName) return 0;
    var folder = getFontsFolderPath();
    if (!folder) { showToast("未找到 Fonts 字体文件夹", "error"); return 0; }
    var dir = String(folder).replace(/\\/g, "/").replace(/\/+$/, "");
    var groupPath = dir + "/" + groupName;
    var exists = false;
    try { exists = require("fs").existsSync(groupPath); } catch (eEx) { exists = false; }
    if (!exists) {
        var ids = [];
        for (var i = 0; i < fontages.list.length; i++) {
            var it = fontages.list[i];
            if (it && it._type === "group" && it.groupName === groupName) {
                var gf = it.fonts || [];
                for (var j = 0; j < gf.length; j++) if (gf[j] && gf[j]._id !== undefined) ids.push(String(gf[j]._id));
                break;
            }
        }
        if (ids.length) return removePickedFontsFromLibrary(ids);
        showToast("找不到字体组文件夹", "warn");
        return 0;
    }
    ftRunFontInstallTool(["--recycle", groupPath], function (err, obj) {
        if (err) { showToast("删除字体组失败：" + err, "error"); return; }
        var recycled = (obj && obj.recycled && obj.recycled.length) || 0;
        if (!recycled) {
            var fe = obj && obj.failed && obj.failed[0] && (obj.failed[0].error || obj.failed[0].file);
            showToast("删除字体组失败" + (fe ? ("：" + fe) : ""), "error");
            return;
        }
        try { if (typeof window.ftClearAllPicks === "function") window.ftClearAllPicks(); } catch (eClr) { }
        $(".pick").removeClass("pick");
        $(".pickG").removeClass("pickG");
        refPickfont();
        refurFontags(false, false, function () {
            refreshFontsFolderBaseline();
            showToast("已删除字体组「" + groupName + "」，可在回收站还原");
        }, false, false);
    });
    return 1;
}

// 删除字体后：如果某个字体组文件夹里已经没有字体文件，就把空文件夹一起删除
function ftPruneEmptyFontGroupDirs(dir) {
    try {
        var fs = require("fs");
        if (!fs || !dir) return;
        var names = fs.readdirSync(dir) || [];
        for (var i = 0; i < names.length; i++) {
            var nm = names[i];
            if (!nm || nm.charAt(0) === ".") continue;
            var p = dir + "/" + nm;
            var st = null;
            try { st = fs.statSync(p); } catch (eSt) { continue; }
            if (!st || !st.isDirectory()) continue;
            var sub = [];
            try { sub = fs.readdirSync(p) || []; } catch (eSub) { continue; }
            var hasFont = false;
            for (var j = 0; j < sub.length; j++) {
                if (/\.(ttf|otf|ttc|otc)$/i.test(sub[j])) { hasFont = true; break; }
            }
            if (hasFont) continue;
            // 旧版残留的组 JSON 也一并清掉，再删空文件夹
            for (var k = 0; k < sub.length; k++) {
                if (/\.json$/i.test(sub[k])) {
                    try { fs.unlinkSync(p + "/" + sub[k]); } catch (eDelJson) { }
                }
            }
            try {
                if (fs.readdirSync(p).length === 0) fs.rmdirSync(p);
            } catch (eRmdir) { }
        }
    } catch (e) { }
}

function removePickedFontsFromLibrary(ids) {
    if (!ids || !ids.length) return 0;
    var folder = getFontsFolderPath();
    if (!folder) {
        showToast("未找到 Fonts 字体文件夹", "error");
        return 0;
    }
    var dir = String(folder).replace(/\\/g, "/").replace(/\/+$/, "");
    var relPaths = [];
    var seen = {};
    for (var i = 0; i < ids.length; i++) {
        var f = fontages.index(ids[i]);
        if (!f) continue;
        var rel = ftFontRelativePathInFolder(f, dir);
        if (!rel) continue;
        var key = rel.toLowerCase();
        if (!seen[key]) {
            seen[key] = true;
            relPaths.push(rel);
        }
    }
    if (!relPaths.length) {
        showToast("找不到字体文件", "warn");
        return 0;
    }
    var absPaths = [];
    for (var k = 0; k < relPaths.length; k++) absPaths.push(dir + "/" + relPaths[k]);
    ftRunFontInstallTool(["--recycle"].concat(absPaths), function (err, obj) {
        if (err) { showToast("删除字体失败：" + err, "error"); return; }
        var recycled = (obj && obj.recycled && obj.recycled.length) || 0;
        var failed = (obj && obj.failed && obj.failed.length) || 0;
        if (!recycled) {
            var fe = obj && obj.failed && obj.failed[0] && (obj.failed[0].error || obj.failed[0].file);
            showToast("删除字体失败" + (fe ? ("：" + fe) : ""), "error");
            return;
        }
        // 清理空字体组文件夹（字体全部删完时连同文件夹一起删除）
        try { ftPruneEmptyFontGroupDirs(dir); } catch (ePrune) { }
        // 清理选中并重新扫描；扫描结束后同步 Fonts.json / 组名.json
        try {
            if (typeof window.ftClearAllPicks === "function") window.ftClearAllPicks();
        } catch (eClr) { }
        $(".pick").removeClass("pick");
        $(".pickG").removeClass("pickG");
        refPickfont();
        refurFontags(false, false, function () {
            refreshFontsFolderBaseline();
            showToast("已删除 " + recycled + " 个字体" + (failed ? ("（" + failed + " 个失败）") : "") + "，可在回收站还原");
        }, false, false);
    });
    return relPaths.length;
}

$(document).on("click", ".act_group_dissolve", function () {
    var $btn = $(this);
    var names = collectPickedGroupNames();
    if (!names.length) { showToast("请先选中字体或字体组", "warn"); return; }

    if (!$btn.hasClass("confirm")) {
        $(".act_group_dissolve.confirm").removeClass("confirm").find("span").text("解散");
        clearTimeout(g_groupDissolveTimer);
        $btn.addClass("confirm").find("span").text(names.length > 1 ? ("确认解散 " + names.length + " 组") : "确认解散");
        g_groupDissolveTimer = setTimeout(function () {
            $btn.removeClass("confirm").find("span").text("解散");
            g_groupDissolveTimer = null;
        }, 3000);
        return;
    }

    clearTimeout(g_groupDissolveTimer);
    g_groupDissolveTimer = null;
    $btn.removeClass("confirm").find("span").text("解散");
    dissolveFontGroups(names);
});

// 把选中的组内字体移出所在字体组（放回字体列表、紧跟原组后面）；整组被移空时顺带移除空组
function movePickedFontsOutOfGroups() {
    var ids = Object.keys(g_pickfont || {});
    if (!ids.length) {
        showToast("请先选中要移出的字体", "warn");
        return 0;
    }
    var idMap = {};
    for (var i = 0; i < ids.length; i++) idMap[String(ids[i])] = true;

    var moved = 0;
    var emptied = [];
    var newList = [];
    for (var li = 0; li < fontages.list.length; li++) {
        var it = fontages.list[li];
        if (!it) continue;
        if (it._type === "group") {
            var fonts = it.fonts || [];
            var stay = [];
            var out = [];
            for (var fi = 0; fi < fonts.length; fi++) {
                var f = fonts[fi];
                if (f && idMap[String(f._id)]) { out.push(f); moved++; }
                else stay.push(f);
            }
            if (!out.length) { newList.push(it); continue; }
            if (stay.length === 0) {
                emptied.push(it.groupName);
                // 整组被移空：不再保留这个空组，直接按顺序把字体放回顶层
                for (var oi0 = 0; oi0 < out.length; oi0++) newList.push(out[oi0]);
            } else {
                it.fonts = stay;
                newList.push(it);
                for (var oi = 0; oi < out.length; oi++) newList.push(out[oi]);
            }
        } else {
            newList.push(it);
        }
    }
    if (!moved) {
        showToast("选中的字体不在字体组里", "warn");
        return 0;
    }

    fontages.list = newList;
    fontages.mergeSameNameGroups();
    fontages._rebuildIndex();
    syncFontsFolderStructure(emptied);

    g_pickMode = "font";
    g_pickLastGroup = -1;
    g_pickLastGroup_element = -1;

    fontagasToHTML(fontages);
    getbooList();
    reapplyPicks(ids);
    _updateGroupNumbers();
    refPickfont();
    refWindowSize();
    nowSave();
    return moved;
}

$(document).on("click", ".act_font_out", function () {
    movePickedFontsOutOfGroups();
});

$(document).on("click", ".act_group_create", function () {
    ftCreateGroupFromPicked();
});

// 估算文字宽度（用组头实际字体测量，保证重命名输入框能完整装下组名）
function ftMeasureGroupNameWidth(text, el) {
    try {
        var cvs = ftMeasureGroupNameWidth._cvs;
        if (!cvs) { cvs = document.createElement("canvas"); ftMeasureGroupNameWidth._cvs = cvs; }
        var ctx = cvs.getContext("2d");
        var cs2 = window.getComputedStyle(el);
        var fw = cs2.fontWeight || "normal";
        var fs = cs2.fontSize || "14px";
        var ff = cs2.fontFamily || "sans-serif";
        ctx.font = fw + " " + fs + " " + ff;
        return Math.ceil(ctx.measureText(String(text || "")).width);
    } catch (e) {
        return String(text || "").length * 14;
    }
}

// 字体组改名：输入框直接出现在组名位置（同一行内），不增加新行、不遮挡组名，宽度按文字自适应
function startGroupRename($header, gname) {
    var $header2 = ($header && $header.length) ? $header : findGroupHeaderByName(gname);
    if (!$header2.length) return;
    var $span = $header2.children("span").first();
    if ($header2.find(".gn_rename").length) {
        $header2.find(".gn_rename")[0].focus();
        return;
    }

    var $inp = $('<input type="text" class="gn_rename" />').val(gname);
    // 先记录原始组头高度，再插入输入框 / 隐藏组名
    var origHeaderHeight = 0;
    var origHeightStyle = $header2[0].style.height || "";
    try { origHeaderHeight = $header2[0].getBoundingClientRect().height; } catch (eH0) { origHeaderHeight = 0; }
    // 插到组名 span 的位置，原组名先隐藏，避免盖字 / 出现第二行
    $inp.insertBefore($span.length ? $span : $header2.children(".font_number").first());
    var spanDisplay = "";
    if ($span.length) {
        spanDisplay = $span[0].style.display || "";
        $span[0].style.display = "none";
    }
    // 锁定组头原来的高度，编辑输入框出现 / 消失时高度不跳动
    if (origHeaderHeight > 0) $header2[0].style.height = origHeaderHeight + "px";

    function fitWidth() {
        var text = String($inp.val() === undefined || $inp.val() === null ? "" : $inp.val());
        var tw = ftMeasureGroupNameWidth(text, $header2[0]);
        var avail = 0;
        try { avail = $header2.innerWidth() - 24 - 88; } catch (eAv) { avail = 0; }
        if (!(avail > 56)) avail = 56;
        var w = tw + 22;
        if (w < 56) w = 56;
        if (w > avail) w = avail;
        $inp.css("width", Math.round(w) + "px");
    }
    fitWidth();

    var done = false;
    function restoreHeaderHeight() {
        try { $header2[0].style.height = origHeightStyle; } catch (eRH) { }
    }
    function finish(commit) {
        if (done) return;
        if ($span.length) $span[0].style.display = spanDisplay;
        var val = $.trim($inp.val());
        if (!commit || !val || val === gname) {
            done = true;
            $inp.remove();
            restoreHeaderHeight();
            return;
        }
        val = normalizeGroupName(val);
        if (fontages.findGroupIndex(val) !== -1) {
            showToast("已经有同名的字体组了", "warn");
            if ($span.length) $span[0].style.display = "none";
            $inp.addClass("dup")[0].focus();
            $inp[0].select();
            return;
        }
        done = true;
        $inp.remove();
        restoreHeaderHeight();
        renameFontGroup(gname, val);
    }

    $inp.on("input", function () { $inp.removeClass("dup"); fitWidth(); });
    $inp.on("keydown", function (e) {
        if (isImeComposing(e)) return;
        if (e.which === 13) { e.preventDefault(); finish(true); }
        else if (e.which === 27) { e.preventDefault(); finish(false); }
    });
    $inp.on("blur", function () { finish(true); });
    $inp.on("mousedown click", function (e) { e.stopPropagation(); });

    try { $inp[0].focus(); $inp[0].select(); } catch (e) { }
}

function renameFontGroup(oldName, newName) {
    var idx = fontages.findGroupIndex(oldName);
    if (idx === -1) return false;
    var ids = Object.keys(g_pickfont);
    fontages.list[idx].groupName = newName;
    fontages.mergeSameNameGroups();
    fontages._rebuildIndex();
    syncFontsFolderStructure([oldName]);
    fontagasToHTML(fontages);
    getbooList();
    reapplyPicks(ids);
    _updateGroupNumbers();
    refPickfont();
    refWindowSize();
    nowSave();
    return true;
}

// 解散一个或多个字体组：组内字体按原顺序展开回列表，再删除这些组
function dissolveFontGroups(names) {
    if (!names || !names.length) return 0;
    var nameSet = {};
    var listNames = [];
    for (var ni = 0; ni < names.length; ni++) {
        if (!names[ni] || nameSet[names[ni]]) continue;
        nameSet[names[ni]] = true;
        listNames.push(names[ni]);
    }
    var ids = Object.keys(g_pickfont);
    var newList = [];
    var dissolved = 0;
    var totalInner = 0;
    for (var i = 0; i < fontages.list.length; i++) {
        var it = fontages.list[i];
        if (it && it._type === "group" && nameSet[it.groupName]) {
            var inner = (it.fonts || []).slice();
            for (var j = 0; j < inner.length; j++) newList.push(inner[j]);
            totalInner += inner.length;
            dissolved++;
        } else {
            newList.push(it);
        }
    }
    if (!dissolved) return 0;
    fontages.list = newList;

    fontages.length = 0;
    (function count(list) {
        for (var ci = 0; ci < list.length; ci++) {
            if (list[ci] && list[ci]._type === "font") fontages.length++;
            else if (list[ci] && list[ci]._type === "group") count(list[ci].fonts || []);
        }
    })(fontages.list);

    g_pickfont = {};
    g_pickMode = "font";
    g_pickLastGroup = -1;
    g_pickLastGroup_element = -1;

    fontages.mergeSameNameGroups();
    fontages._rebuildIndex();
    syncFontsFolderStructure(listNames);

    fontagasToHTML(fontages);
    getbooList();
    reapplyPicks(ids);
    _updateGroupNumbers();
    refPickfont();
    refWindowSize();
    nowSave();
    return dissolved;
}

// 组头样式跟随组内首个字体更新（排序后首个字体可能变化）
function refreshGroupHeaderFontStyle($header, grp) {
    if (!$header || !$header.length || !grp) return;
    var fonts = grp.fonts || [];
    var f0 = fonts.length ? fonts[0] : null;
    if (!f0) return;
    $header.attr("font_name", f0.name || "");
    $header.attr("font_family", f0.family || "");
    $header.attr("font_postscriptname", f0.postScriptName || "");
    $header.attr("font_style", f0.style || "");
    var hAlias = ftFontFaceAlias(f0);
    if (hAlias) {
        try { if (typeof ftInjectFaceAlias === "function") ftInjectFaceAlias(hAlias); } catch (eHFace) { }
        $header.attr("data-face-alias", hAlias);
    }
    $header.attr("style", "font-family: " + ftFontCssFamily(f0) + " ;");
}

// 记录每个字体组上一次排序方向（true = 倒序 / 大→小）
var g_groupSortDesc = {};

// 计算某个字体组按字重排序后的顺序（不再依赖 PostScript 名）；已有序时返回 null
// desc=true 时按倒序（粗→细）排
function sortedGroupFontsByPS(grp, comparePS, desc) {
    var fonts = grp && grp.fonts ? grp.fonts : [];
    var rows = [];
    var i;
    for (i = 0; i < fonts.length; i++) rows.push({ f: fonts[i], idx: i });
    rows.sort(function (a, b) {
        var wa = ftFontWeightOf(a.f);
        var wb = ftFontWeightOf(b.f);
        if (wa !== wb) return desc ? (wb - wa) : (wa - wb);
        // 字重相同：按显示名称 / 文件名自然顺序打破平分，不用 PostScript 名
        var la = String((a.f && (a.f.displayName || a.f.family || a.f.name)) || "").toLowerCase();
        var lb = String((b.f && (b.f.displayName || b.f.family || b.f.name)) || "").toLowerCase();
        if (la !== lb) return la < lb ? -1 : 1;
        var fa = String((a.f && a.f._file) || "").toLowerCase();
        var fb = String((b.f && b.f._file) || "").toLowerCase();
        if (fa !== fb) return fa < fb ? -1 : 1;
        return desc ? (b.idx - a.idx) : (a.idx - b.idx);
    });
    var same = true;
    for (i = 0; i < rows.length; i++) {
        if (rows[i].f !== fonts[i]) { same = false; break; }
    }
    if (same) return null;
    var sorted = [];
    for (i = 0; i < rows.length; i++) sorted.push(rows[i].f);
    return sorted;
}

// 仅搬动主列表中某个组内的字体节点，保留行元素、选中高亮与滚动位置
function applyGroupSortDom(gname, grp) {
    var $box = $(".fontlist");
    if (!$box.length) return false;
    var $groupDiv = $();
    $box.children(".group_inp").each(function () {
        var $grp = $(this).next(".group");
        if (!$grp.length) return;
        var gnAttr = $grp.find(".groupItem").first().attr("font_group_name") || "";
        if (gnAttr === gname) { $groupDiv = $grp; return false; }
    });
    if (!$groupDiv.length) return false;
    var groupDiv = $groupDiv[0];
    var label = groupDiv.firstChild;
    var fonts = grp.fonts || [];
    var nodes = [];
    for (var n = 0; n < fonts.length; n++) {
        var el = groupDiv.querySelector("#fid" + fonts[n]._id);
        if (!el) return false;
        nodes.push(el);
    }
    syncNodeOrder(groupDiv, nodes, label);
    refreshGroupHeaderFontStyle($groupDiv.find(".groupItem").first(), grp);
    return true;
}

// 按字重排序一个或多个字体组
// desc=true 时按倒序（粗→细）排
function sortFontGroupsByPostScriptName(names, silent, desc) {
    if (!names || !names.length) return 0;
    var comparePS = null;

    var pickedIds = Object.keys(g_pickfont);
    var changedGroups = 0;
    var totalFonts = 0;
    var domFailed = false;
    for (var gi = 0; gi < names.length; gi++) {
        var gname = names[gi];
        var idx = fontages.findGroupIndex(gname);
        if (idx === -1) continue;
        var grp = fontages.list[idx];
        if (!grp || grp._type !== "group") continue;
        totalFonts += (grp.fonts || []).length;
        var sorted = sortedGroupFontsByPS(grp, comparePS, !!desc);
        if (!sorted) continue;
        grp.fonts = sorted;
        changedGroups++;
        if (!domFailed && !applyGroupSortDom(gname, grp)) domFailed = true;
    }

    if (!changedGroups) return 0;

    // 只更新 JSON 中的顺序，不移动字体文件，也不会触发重新扫描
    syncFontsFolderStructure();
    if (domFailed) {
        fontagasToHTML(fontages);
        getbooList();
        reapplyPicks(pickedIds);
        refPickfont();
        refWindowSize();
    } else if ($(".search_inp").val() && typeof seacher_start === "function") {
        // 搜索框有内容时，搜索结果也按新顺序刷新
        seacher_start($(".search_inp").val());
    }
    nowSave();
    return changedGroups;
}

// 「新建组」的默认名字（空组用）
function nextEmptyGroupName() {
    var base = "新建组";
    if (fontages.findGroupIndex(base) === -1) return base;
    var n = 2;
    while (fontages.findGroupIndex(base + " " + n) !== -1) n++;
    return base + " " + n;
}

// 把选中的字体 id 按它们在列表里出现的先后排序
// （g_pickfont 的键是字体 id，Object.keys 只保证数字升序，不等于列表里的显示顺序）
function sortFontIdsByListOrder(ids) {
    var order = {};
    var seq = 0;
    (function walk(list) {
        for (var i = 0; i < list.length; i++) {
            if (!list[i]) continue;
            if (list[i]._type === "group") walk(list[i].fonts || []);
            else if (list[i]._type === "font") order[list[i]._id] = seq++;
        }
    })(fontages.list);

    return ids.slice().sort(function (a, b) {
        var ia = order[a], ib = order[b];
        if (ia === undefined) ia = Number.MAX_VALUE;
        if (ib === undefined) ib = Number.MAX_VALUE;
        return ia - ib;
    });
}

function pf_newGroup() {
    var ids = [];
    for (var k in g_pickfont) { ids.push(g_pickfont[k]); }

    var name, insertAt;

    if (!ids.length) {
        // 没有选中字体时也可以先建一个空组，之后再往里移字体
        // 空组插到列表最上面，一眼就能看到
        name = nextEmptyGroupName();
        insertAt = 0;
    }
    else {
        // 「第一个字体」按列表里显示的先后顺序算
        ids = sortFontIdsByListOrder(ids);
        var first = fontages.index(ids[0]);
        if (!first) return null;

        // 以第一个字体的字族为组名（面板默认按「族」显示，组名和看到的字族一致），重名时自动加序号
        name = normalizeGroupName($.trim(first.family || "") || $.trim(first.name || "") || "字体组");
        if (fontages.findGroupIndex(name) !== -1) {
            var base = name;
            var n = 2;
            while (fontages.findGroupIndex(base + " " + n) !== -1) n++;
            name = base + " " + n;
        }

        var o = fontages.index(ids[0], true);
        insertAt = o ? (o.group >= 0 ? o.group : o.font) : fontages.list.length;
    }

    var pos = fontages.createGroup(name, insertAt);

    for (var i = 0; i < ids.length; i++) {
        var previous = fontages.moveFontToGroup(ids[i], pos);
        if (previous === -1) {
            pos--;
        }
    }

    fontages.mergeSameNameGroups();
    fontages._rebuildIndex();
    // 新建完成后把该组作为默认目标组，方便继续往里移字体
    g_pickLastGroup = fontages.findGroupIndex(name);
    g_pickLastGroup_element = -1;
    g_pickMode = "group";
    syncFontsFolderStructure();
    nowSave();
    return name;
}

// 展开/收起指定字体组（g_groupStates 里 true 表示收起）
function setGroupExpanded(groupName, expanded) {
    var $item = $(".groupItem").filter(function () {
        return $(this).attr("font_group_name") === groupName;
    }).first();
    if (!$item.length) return;

    var $group = $item.closest(".group");
    var gid = $group.attr("id") || "";
    var chk = document.getElementById("cgroup" + gid.replace("group", ""));
    if (chk) chk.checked = !expanded;
    g_groupStates[groupName] = !expanded;
}


// ========== 面板卸载 / 热重载统一清理：定时器、监听器、观察器、滚动条、进行中的请求与运行时缓存 ==========
// 旧版本每个模块各自 setInterval / addEventListener，面板热重载或关闭后旧页面实例仍可能继续轮询/持有 DOM。
var g_appCleanedUp = false;
function ftRunAppCleanup() {
    if (g_appCleanedUp) return;
    g_appCleanedUp = true;
    window.__ftAppUnloading = true;

    // 1) 先落盘，避免防抖保存丢失最后一次修改
    try {
        if (g_fontagesSaveTimer) { clearTimeout(g_fontagesSaveTimer); g_fontagesSaveTimer = null; }
        nowSaveNow();
    } catch (eSave1) { }
    try {
        if (g_settingsSaveTimer) { clearTimeout(g_settingsSaveTimer); g_settingsSaveTimer = null; }
        saveSettingsNow();
    } catch (eSave2) { }

    // 2) 清理所有常驻 interval / 一次性 timeout / rAF
    try { if (g_fontsWatchTimer) { clearInterval(g_fontsWatchTimer); g_fontsWatchTimer = null; } } catch (eT1) { }
    try { ftCloseFontsFolderFsWatch(); if (g_fontsFsDebounce) { clearTimeout(g_fontsFsDebounce); g_fontsFsDebounce = null; } } catch (eT1b) { }
    try { if (g_previewPollIntervalId) { clearInterval(g_previewPollIntervalId); g_previewPollIntervalId = 0; } } catch (eT2) { }
    try { if (g_fcDocPollIntervalId) { clearInterval(g_fcDocPollIntervalId); g_fcDocPollIntervalId = 0; } } catch (eT3) { }
    try { if (g_ocrLayerPollIntervalId) { clearInterval(g_ocrLayerPollIntervalId); g_ocrLayerPollIntervalId = 0; } } catch (eT4) { }
    try { if (g_ocrDragTimer) { clearInterval(g_ocrDragTimer); g_ocrDragTimer = null; } } catch (eT5) { }
    try { if (g_noticeTimer) { clearTimeout(g_noticeTimer); g_noticeTimer = 0; } } catch (eT6) { }
    try { if (g_noticeEndTimer) { clearTimeout(g_noticeEndTimer); g_noticeEndTimer = 0; } } catch (eT7) { }
    try { if (g_noticeDelayTimer) { clearTimeout(g_noticeDelayTimer); g_noticeDelayTimer = 0; } } catch (eT8) { }
    try { if (g_fcClipHideTimer) { clearTimeout(g_fcClipHideTimer); g_fcClipHideTimer = 0; } } catch (eT9) { }
    try { if (g_tagHoverTimer) { clearTimeout(g_tagHoverTimer); g_tagHoverTimer = 0; } } catch (eT10) { }
    try { if (g_tagMenuArmTimer) { clearTimeout(g_tagMenuArmTimer); g_tagMenuArmTimer = 0; } } catch (eT11) { }
    try { if (g_overHeightTimer) { clearTimeout(g_overHeightTimer); g_overHeightTimer = 0; } } catch (eT12) { }
    try { if (g_ocrTxtInputTimer) { clearTimeout(g_ocrTxtInputTimer); g_ocrTxtInputTimer = 0; } } catch (eT13) { }
    try { if (g_ocrTxtGutterTimer) { clearTimeout(g_ocrTxtGutterTimer); g_ocrTxtGutterTimer = 0; } } catch (eT14) { }
    try { if (g_ocrHoverPrewarmTimer) { clearTimeout(g_ocrHoverPrewarmTimer); g_ocrHoverPrewarmTimer = 0; } } catch (eT14b) { }
    try { if (searchInputTimer) { clearTimeout(searchInputTimer); searchInputTimer = null; } } catch (eT15) { }
    try { if (g_groupDissolveTimer) { clearTimeout(g_groupDissolveTimer); g_groupDissolveTimer = null; } } catch (eT16) { }
    try {
        if (typeof g_barAnimTimers !== "undefined" && g_barAnimTimers) {
            for (var bi = 0; bi < g_barAnimTimers.length; bi++) clearTimeout(g_barAnimTimers[bi]);
            g_barAnimTimers.length = 0;
        }
    } catch (eT17) { }
    try {
        if (typeof cancelAnimationFrame === "function") {
            if (g_dragScrollRaf) cancelAnimationFrame(g_dragScrollRaf);
            if (g_overHeightRaf1) cancelAnimationFrame(g_overHeightRaf1);
            if (g_overHeightRaf2) cancelAnimationFrame(g_overHeightRaf2);
            if (g_niceScrollResizeRaf) cancelAnimationFrame(g_niceScrollResizeRaf);
        }
    } catch (eT18) { }

    // 3) 移除直接绑定在 document / window 上的一次性监听
    try {
        if (g_ftPrewarmHandlers) {
            document.removeEventListener("mouseover", g_ftPrewarmHandlers, true);
            document.removeEventListener("mousedown", g_ftPrewarmHandlers, true);
            document.removeEventListener("focusin", g_ftPrewarmHandlers, true);
            g_ftPrewarmHandlers = null;
        }
    } catch (eL1) { }
    try { $(window).off("focus.ftocr"); } catch (eL2) { }
    try { if (typeof document !== "undefined") document.removeEventListener("visibilitychange", ftOcrOnVisibilityChange); } catch (eL3) { }
    try { $(document).off(); } catch (eL4a) { }
    try { $(window).off(); } catch (eL4b) { }

    // 4) 关闭仍在进行的本地 OCR / 修补服务 HTTP 请求，避免连接与回调残留
    try {
        if (typeof g_ocrActiveRequests !== "undefined" && g_ocrActiveRequests) {
            for (var ri = 0; ri < g_ocrActiveRequests.length; ri++) {
                try {
                    var acReq = g_ocrActiveRequests[ri];
                    if (acReq && typeof acReq.destroy === "function") acReq.destroy();
                } catch (eReqD) { }
            }
            g_ocrActiveRequests.length = 0;
        }
    } catch (eL5) { }

    // 5) 清空运行时缓存，避免旧页面上下文继续持有大对象
    try { _pyCache = {}; _kanaCache = {}; _cacheSizes.py = 0; _cacheSizes.kana = 0; } catch (eC1) { }
    try { g_scrollMemo = {}; g_scrollMemoKeys.length = 0; g_scrollKeyCache = ""; } catch (eC2) { }
    try { g_ocrSelected = {}; } catch (eC4) { }
    try {
        g_faceRuleByAlias = Object.create(null);
        g_faceInjectedAlias = Object.create(null);
        g_faceRecByAlias = Object.create(null);
        g_ftPrewarmPending = Object.create(null);
        g_ftFaceAliasCache = Object.create(null);
        g_ftFaceAliasOwner = Object.create(null);
    } catch (eC5) { }
    try { g_fontagesSaveTimer = null; g_settingsSaveTimer = null; } catch (eC6) { }

    // 6) 执行其它模块（ui.js / repair.js / PS_theme.js / hot-reload.js）注册的清理函数
    try {
        var fns = (window.__ftCleanupFns || []).slice();
        window.__ftCleanupFns = [];
        for (var fi = 0; fi < fns.length; fi++) {
            try { fns[fi](); } catch (eFn) { }
        }
    } catch (eRun) { }
}
window.__ftRunAppCleanup = ftRunAppCleanup;

// 关闭面板 / 热重载前立即落盘并完整清理
window.addEventListener("beforeunload", ftRunAppCleanup);
window.addEventListener("pagehide", ftRunAppCleanup);

// 每次打开插件都回到主界面：不记录 / 恢复上次停留的页面；
// 面板被隐藏后重新显示（Photoshop 的 CEP 面板关闭再打开时页面会保留）也统一回到主界面
function ftResetToMainOnShow(ev) {
    var d = ev && ev.data;
    var visible = (d === true || d === "true" || d === 1 || d === "1");
    if (ev && !visible) return;
    try { if (typeof showAppPage === "function") showAppPage("main", true); } catch (e) { }
    // 回到主界面不算一次用户切页，清掉防连点计时，保证立刻点击设置 / OCR 等按钮能正常切页
    try { g_pageSwitchAt = 0; g_pageSwitchTo = ""; } catch (e2) { }
}
function ftBindPanelShowReset() {
    if (typeof window === "undefined" || typeof window.__adobe_cep__ === "undefined" || !window.__adobe_cep__) return;
    try {
        if (typeof cs !== "undefined" && cs && typeof cs.addEventListener === "function") {
            cs.addEventListener("com.adobe.csxs.events.panelWindowStatusChanged", ftResetToMainOnShow);
            cs.addEventListener("com.adobe.csxs.events.WindowVisibilityChanged", ftResetToMainOnShow);
        }
    } catch (eVis) { }
}

try { showAppPage("main", true); } catch (eStartMain) { }
try { g_pageSwitchAt = 0; g_pageSwitchTo = ""; } catch (eStartMain2) { }
ftBindPanelShowReset();

refWindowSize()
