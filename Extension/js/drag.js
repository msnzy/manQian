/* ============================================================================
 * 漫嵌：拖拽模块（drag）
 *
 * 字体 / 字体组列表内拖拽排序、拖入 / 拖出字体组、拖到顶部标签栏打标签、
 * 原生拖动影像与拖拽时的自动滚动。
 * 由 js/main.js 按功能拆分而来；脚本按顺序加载于 main.js 之前，仍共享全局函数/变量，
 * 保留原函数名与事件委托，兼容 CEP 11（仅 ES5 语法）。
 * ========================================================================== */

// ========== 拖拽重排 ==========
function dragReorderFontages(srcId, srcIsGroup, targetId, targetIsGroup, insertBefore, dropOnGroup) {
    var srcInfo = findItemPosById(fontages.list, srcId, srcIsGroup);
    var tgtInfo = findItemPosById(fontages.list, targetId, targetIsGroup);

    if (!srcInfo || !tgtInfo) return;
    // 字体组不能被放进另一个组里（由调用方给出提示），这里只处理同层重排

    // 从源位置取出
    var srcItem = removeItemFromList(srcInfo);

    var tgtList, tgtIdx;

    if (dropOnGroup && targetIsGroup) {
        // 拖到组头上 → 放入该组的 fonts 数组末尾
        tgtList = tgtInfo.groupFonts;
        tgtIdx = tgtList.length;
    } else if (tgtInfo.inGroup) {
        // 目标在组内 → 放入该组的 fonts 数组
        tgtList = tgtInfo.groupFonts || fontages.list;
        tgtIdx = tgtInfo.idx;
        // 如果源和目标在同一组内，调整索引
        if (srcInfo.groupFonts === tgtList && srcInfo.idx < tgtIdx) tgtIdx--;
        if (!insertBefore) tgtIdx++;
    } else {
        // 目标在顶层 → 放入顶层 list
        tgtList = fontages.list;
        tgtIdx = tgtInfo.idx;
        if (srcInfo.parentList === fontages.list && srcInfo.idx < tgtIdx) tgtIdx--;
        if (!insertBefore) tgtIdx++;
    }

    // 插入
    if (tgtIdx >= tgtList.length) {
        tgtList.push(srcItem);
    } else {
        tgtList.splice(tgtIdx, 0, srcItem);
    }
}

// 通过 ID 或组名查找项目位置
function findItemPosById(list, id, isGroup, groupFontsRef) {
    for (var i = 0; i < list.length; i++) {
        if (isGroup && list[i]._type === "group") {
            if (list[i].groupName === id) {
                return { idx: i, parentList: list, groupFonts: list[i].fonts, inGroup: false };
            }
            var found = findItemPosById(list[i].fonts, id, isGroup, list[i].fonts);
            if (found) return found;
        } else if (!isGroup && list[i]._type === "font") {
            var numId = parseInt(id.replace("fid", ""));
            if (!isNaN(numId) && list[i]._id === numId) {
                return { idx: i, parentList: list, groupFonts: groupFontsRef || null, inGroup: !!groupFontsRef };
            }
        } else if (list[i]._type === "group") {
            var found = findItemPosById(list[i].fonts, id, isGroup, list[i].fonts);
            if (found) return found;
        }
    }
    return null;
}

// 从列表中移除项目并返回
function removeItemFromList(posInfo) {
    return posInfo.parentList.splice(posInfo.idx, 1)[0];
}

// 多选拖拽：把多个字体一起移到目标位置（移动，不是复制）
function dragMoveFontsTo(fontIds, targetId, targetIsGroup, insertBefore, dropOnGroup) {
    if (!fontIds || !fontIds.length) return false;
    // 拖到选中项自己身上：什么都不做
    if (!targetIsGroup && fontIds.indexOf(targetId) !== -1) return false;

    var items = [];
    var i;
    for (i = 0; i < fontIds.length; i++) {
        var pos = findItemPosById(fontages.list, fontIds[i], false);
        if (pos) items.push(removeItemFromList(pos));
    }
    if (!items.length) return false;

    var tgtInfo = findItemPosById(fontages.list, targetId, targetIsGroup);
    if (!tgtInfo) {
        for (i = 0; i < items.length; i++) fontages.list.push(items[i]);
        return false;
    }

    var tgtList, tgtIdx;
    if (dropOnGroup && targetIsGroup) {
        tgtList = tgtInfo.groupFonts;
        tgtIdx = tgtList.length;
    } else if (tgtInfo.inGroup) {
        tgtList = tgtInfo.groupFonts || fontages.list;
        tgtIdx = tgtInfo.idx;
        if (!insertBefore) tgtIdx++;
    } else {
        tgtList = fontages.list;
        tgtIdx = tgtInfo.idx;
        if (!insertBefore) tgtIdx++;
    }

    for (i = 0; i < items.length; i++) tgtList.splice(tgtIdx + i, 0, items[i]);
    return true;
}

// 多选拖拽：把多个字体组一起移动（字体组只能排在最外层）
function dragMoveGroupsTo(names, targetId, targetIsGroup, insertBefore, dropOnGroup) {
    if (!names || !names.length) return false;
    if (targetIsGroup && names.indexOf(targetId) !== -1) return false;

    var items = [];
    var i;
    for (i = 0; i < names.length; i++) {
        var pos = findItemPosById(fontages.list, names[i], true);
        if (pos) items.push(removeItemFromList(pos));
    }
    if (!items.length) return false;

    var tgtInfo = findItemPosById(fontages.list, targetId, targetIsGroup);
    if (!tgtInfo) {
        for (i = 0; i < items.length; i++) fontages.list.push(items[i]);
        return false;
    }

    var tgtIdx = tgtInfo.idx;
    if (!insertBefore) tgtIdx++;
    for (i = 0; i < items.length; i++) fontages.list.splice(tgtIdx + i, 0, items[i]);
    return true;
}


// ========== 列表内拖拽（字体 / 字体组）==========
var g_listDrag = null;      // { id, isGroup, label, committed, addedTags, savedBarStates, entered }
var g_listDragY = 0;
var g_tagDropChip = null;
var g_tagHoverTimer = 0;
var g_dragOutside = false;   // 拖动指针是否离开了面板
var g_dragCanceled = false;  // 是否按了 Esc 取消
var g_dragLastX = -1;        // 最近一次 dragover 的指针位置（判断松手时是否还在面板内）
var g_dragLastY = -1;
var g_dragRefreshed = false; // 落位时已经刷新过列表，收尾时不再重复刷新
var g_scrollSuppress = false; // 落位定位时不要用标签记忆的滚动位置

// 松手时指针是否还在面板窗口内（native drag 的 dragleave 在元素间移动时 relatedTarget 常为 null，
// 不能只靠 g_dragOutside 判断）
function ftDragPointInsidePanel() {
    if (typeof g_dragLastX === "number" && g_dragLastX >= 0 && typeof g_dragLastY === "number" && g_dragLastY >= 0) {
        var w = window.innerWidth || 0, h = window.innerHeight || 0;
        if (!w || !h) return true;
        return g_dragLastX <= w && g_dragLastY <= h;
    }
    return !g_dragOutside;
}

// 拖动结束但没收到 drop（例如拖到标签上时视图已切走）：
// 若已经进入某个标签且指针还在面板内，默认把拖动的字体/字体组放进该标签并保持该标签视图
function ftFinishUnexpectedDragEnd() {
    var d = g_listDrag;
    if (!d) return;
    if (!d.committed) {
        var canceled = g_dragCanceled;
        var inside = !canceled && ftDragPointInsidePanel();
        if (d.entered && inside) {
            d.committed = true;
            commitTagDrop(d, d.entered);
            d.savedBarStates = null;
            listDragEnd();
            return;
        }
        if (canceled || !inside) { listDragEnd(); return; }
        commitDragInside();
        return;
    }
    listDragEnd();
}

function listDragBox() {
    // 搜索时主列表是隐藏的：拖拽落点/插入线要画在当前可见的列表里
    var $s = $(".fontlist_search");
    if ($s.length && $s.is(":visible")) return $s;
    return $(".fontlist");
}

function listDragClearHint() {
    $(".fontlist .group").removeClass("drop-into");
    $(".drop_line").remove();
}

function listDragClearUI() {
    $(".fontitem").removeClass("drag-src drag-before drag-over");
    listDragClearHint();
    $(".chosebar").removeClass("tag-drop-zone");
    clearTagDropChip();
    clearDragFollow();
    if ($(".drag-away").length) {
        // 只把「拿在手上」的样式摘掉；筛选状态已经是最新的，不必再刷一遍列表
        $(".drag-away").removeClass("drag-away");
        g_listDragBlocksCache = null;
        if (!g_dragRefreshed) getbooList();
    }
}

function listDragEnd() {
    var d = g_listDrag;
    g_listDrag = null;
    g_listDragBlocksCache = null;
    if (d && !d.committed) rollbackListDrag(d);
    listDragClearUI();
}

// 拖动影像里这一行显示的文字
function dragGhostLabel(id) {
    var el = document.getElementById(id);
    if (el) {
        var t = $.trim($(el).children("span").first().text());
        if (t) return t;
    }
    var f = fontages.index(String(id).replace("fid", ""));
    return f ? f.name : String(id);
}

// 取字体组里第一个字体与组内字体数量（拖动字体组时用于预览组名与该组的数量）
function dragGhostGroupInfo(gname) {
    var info = { font: null, count: 0 };
    var idx = fontages.findGroupIndex(gname);
    if (idx === -1) return info;
    var grp = fontages.list[idx];
    if (grp && grp.fonts) {
        info.count = grp.fonts.length;
        if (grp.fonts.length) info.font = grp.fonts[0];
    }
    return info;
}

// 拖动影像：跟着鼠标走的是条目（多选则整叠），使用被拖动字体本身来预览
function buildDragGhost(d) {
    if (!d) return null;

    var box = document.createElement("div");
    box.className = "drag_ghost";

    var rows = [];
    if (d.multiGroups && d.multiGroups.length) {
        for (var mg = 0; mg < d.multiGroups.length && rows.length < 4; mg++) {
            var gname = d.multiGroups[mg];
            var gi = dragGhostGroupInfo(gname);
            rows.push({ text: gname, group: true, font: gi.font, count: gi.count });
        }
    } else if (d.isGroup) {
        var sgi = dragGhostGroupInfo(d.id);
        rows.push({ text: d.id, group: true, font: sgi.font, count: sgi.count });
    } else if (d.multi && d.multi.length > 1) {
        for (var i = 0; i < d.multi.length && rows.length < 4; i++) {
            var f = fontages.index(String(d.multi[i]).replace("fid", ""));
            rows.push({ text: dragGhostLabel(d.multi[i]), font: f });
        }
    } else {
        var sf = fontages.index(String(d.id).replace("fid", ""));
        rows.push({ text: dragGhostLabel(d.id), font: sf });
    }
    if (!rows.length) rows.push({ text: d.label });

    // 多选时若名字重复（例如显示的是字族名），补上样式方便区分
    for (var q = 0; q < rows.length; q++) {
        if (!rows[q].font || !rows[q].font.style) continue;
        var dup = 0;
        for (var w = 0; w < rows.length; w++) {
            if (rows[w].text === rows[q].text) dup++;
        }
        if (dup > 1 && rows[q].text.indexOf(rows[q].font.style) === -1) {
            rows[q].text = rows[q].text + " " + rows[q].font.style;
        }
    }

    var stack = document.createElement("div");
    stack.className = "dg_stack";
    for (var r = 0; r < rows.length; r++) {
        var row = document.createElement("div");
        row.className = "dg_row" + (rows[r].group ? " dg_group" : "");
        var fo = rows[r].font;
        if (fo) {
            try { if (typeof ftInjectFaceAlias === "function") ftInjectFaceAlias(ftFontFaceAlias(fo)); } catch (eGhostFace) { }
            row.style.fontFamily = ftFontCssFamily(fo);
            row.style.fontWeight = String(ftFontWeightOf(fo));
            row.style.fontStyle = ftFontStyleOf(fo);
        }
        if (typeof g_fsize === "number" && g_fsize > 0) {
            row.style.fontSize = Math.max(12, Math.min(26, g_fsize)) + "px";
        }
        if (rows[r].group) {
            var ico = document.createElement("i");
            ico.className = "fa fa-folder-o dg_ico";
            row.appendChild(ico);
        }
        var txt = document.createElement("span");
        txt.className = "dg_text";
        txt.textContent = rows[r].text;
        row.appendChild(txt);
        if (rows[r].group) {
            // 每个字体组右侧都显示组内字体数量（与列表组头一致）
            var cnt = document.createElement("span");
            cnt.className = "dg_count";
            cnt.textContent = rows[r].count;
            row.appendChild(cnt);
        }
        stack.appendChild(row);
    }

    // 多选字体时显示总数量；多选字体组时每行已有各自数量，只有超出 4 行才补一个 +N
    if (d.multiGroups && d.multiGroups.length) {
        var hiddenGroups = d.multiGroups.length - rows.length;
        if (hiddenGroups > 0 && stack.children.length) {
            var more = document.createElement("span");
            more.className = "dg_badge";
            more.textContent = "+" + hiddenGroups;
            stack.children[stack.children.length - 1].appendChild(more);
        }
    } else {
        var total = (d.multi && d.multi.length) ? d.multi.length : rows.length;
        if (total > 1) {
            var badge = document.createElement("span");
            badge.className = "dg_badge";
            badge.textContent = total;
            // 角标放在第一行末尾，避免超出原生拖动位图被裁掉
            if (stack.children.length) stack.children[0].appendChild(badge);
        }
    }

    box.appendChild(stack);
    document.body.appendChild(box);
    return box;
}

// ===== 拖动影像：交给浏览器原生绘制，可以跟着鼠标跑到面板窗口外面 =====
function startNativeDragGhost(d, oe) {
    var ghost = buildDragGhost(d);
    if (!ghost) return;
    ghost.className = "drag_ghost";
    // 放在光标位置渲染一帧（setDragImage 要求元素在文档里且已渲染），随后立刻移除
    ghost.style.position = "fixed";
    ghost.style.left = Math.round((oe.clientX || 0) - 16) + "px";
    ghost.style.top = Math.round((oe.clientY || 0) - 12) + "px";
    ghost.style.transform = "none";
    ghost.style.opacity = "1";
    ghost.style.pointerEvents = "none";
    document.body.appendChild(ghost);
    try {
        if (oe.dataTransfer && oe.dataTransfer.setDragImage) {
            // 抓取点：让影像落在鼠标右下一点，和原来的手感一致
            oe.dataTransfer.setDragImage(ghost, 16, 12);
        }
    }
    catch (e) { }
    // 浏览器已经拷走这张图，元素可以立刻移除
    setTimeout(function () { try { $(ghost).remove(); } catch (e2) { } }, 0);
}

// 拖动结束后的收尾：停掉自动滚动，清掉可能残留的拖影
function clearDragFollow() {
    stopAutoScrollWhileDrag();
    $(".drag_follow").remove();
}

// 拖动到列表上下边缘时自动滚动，长列表里也能随便拖
var g_dragScrollRaf = null;
var g_dragScrollDelta = 0;
var g_dragScrollRunning = false;

var g_dragScrollBox = null;

function autoScrollWhileDrag(clientY) {
    var box = g_dragScrollBox;
    if (!box || !box.isConnected) box = g_dragScrollBox = listDragBox()[0] || null;
    if (!box) return;
    var r = box.getBoundingClientRect();
    var edge = 34;
    var delta = 0;
    if (clientY < r.top + edge) delta = -Math.min(12, Math.max(2, (r.top + edge - clientY) / 3));
    else if (clientY > r.bottom - edge) delta = Math.min(12, Math.max(2, (clientY - (r.bottom - edge)) / 3));

    g_dragScrollDelta = delta;
    if (!delta || g_dragScrollRunning) return;

    g_dragScrollRunning = true;
    (function step() {
        if (!g_dragScrollDelta || !g_listDrag) {
            g_dragScrollRunning = false;
            g_dragScrollRaf = null;
            return;
        }
        var before = box.scrollTop;
        box.scrollTop = before + g_dragScrollDelta;
        if (box.scrollTop === before) {          // 已经到顶 / 到底
            g_dragScrollRunning = false;
            g_dragScrollRaf = null;
            return;
        }
        g_dragScrollRaf = requestAnimationFrame(step);
    })();
}

function stopAutoScrollWhileDrag() {
    g_dragScrollDelta = 0;
    if (g_dragScrollRunning) {
        if (g_dragScrollRaf) cancelAnimationFrame(g_dragScrollRaf);
        g_dragScrollRunning = false;
        g_dragScrollRaf = null;
    }
}

// 只跟 dragover：drag 事件在鼠标移出窗口时坐标会变成 (0,0)，会让拖影瞬间跳到左上角
// 拖动结束后的收尾：停掉自动滚动，清掉可能残留的拖影
$(document).on("dragover.dragfollow", function (e) {
    var oe = e.originalEvent || e;
    if (!g_listDrag || !oe.clientY) return;
    autoScrollWhileDrag(oe.clientY);
});

// 在面板外松手：拖拽结束事件照常触发，这里统一清理，不留下残留影像
$(document).on("drop.dragfollow dragend.dragfollow", function () {
    clearDragFollow();
});

// 插入位置指示线：相对滚动容器定位，随内容一起滚动
function listDropLine(clientTop, clientLeft, clientWidth) {
    var $box = listDragBox();
    if (!$box.length) return;
    var br = $box[0].getBoundingClientRect();
    var $line = $box.children(".drop_line");
    if (!$line.length) $line = $('<div class="drop_line"></div>').appendTo($box);
    var top = Math.round(clientTop - br.top + $box[0].scrollTop) - 1;
    var left = Math.round(clientLeft - br.left);
    var width = Math.round(clientWidth);
    // 位置没变就不要重复写样式，避免拖过同一行时抖动
    if ($line.data("ftTop") === top && $line.data("ftLeft") === left && $line.data("ftWidth") === width) return;
    $line.data({ ftTop: top, ftLeft: left, ftWidth: width }).css({
        top: top,
        left: left,
        width: width
    });
}

// 判断当前拖动目标是否就是正在拖动的条目本身（含多选字体 / 多选字体组）
function listDragTargetIsSelf($t) {
    var d = g_listDrag;
    if (!d || !$t || !$t.length) return false;
    if ($t.hasClass("groupItem")) {
        var gname = $t.attr("font_group_name") || "";
        if (d.multiGroups && d.multiGroups.length) return d.multiGroups.indexOf(gname) !== -1;
        return !!d.isGroup && d.id === gname;
    }
    var tid = $t.attr("id") || "";
    if (d.multi && d.multi.length) return d.multi.indexOf(tid) !== -1;
    return !d.isGroup && d.id === tid;
}

function listDragClearPreview() {
    $(".fontlist .group.drop-into").removeClass("drop-into");
    $(".drop_line").remove();
}

// 根据鼠标位置算出「插到哪」，并给出对应的视觉提示
function listDropPreview($t, y) {
    var d = g_listDrag;
    if (!d) return;

    // 拖到自己身上（最上/最下项拖到自己上/下方）不显示插入线或高亮
    if (listDragTargetIsSelf($t)) {
        listDragClearPreview();
        return;
    }

    var rect = $t[0].getBoundingClientRect();
    var before = y < rect.top + rect.height / 2;

    if ($t.hasClass("groupItem")) {
        var $g = $t.closest(".group");
        if (!$g.length) return;
        var gr = $g[0].getBoundingClientRect();
        // 字体拖到组头下半部分 → 直接放进这个组
        if (!d.isGroup && !before) {
            $(".fontlist .group.drop-into").not($g).removeClass("drop-into");
            $(".drop_line").remove();
            $g.addClass("drop-into");
            return;
        }
        $(".fontlist .group.drop-into").removeClass("drop-into");
        // 字体组只能排在最外层，拖到组头上时按整块的上/下位置排序
        if (d.isGroup) listDropLine(before ? gr.top : gr.bottom, gr.left, gr.width);
        else listDropLine(gr.top, gr.left, gr.width);
        return;
    }

    $(".fontlist .group.drop-into").removeClass("drop-into");
    listDropLine(before ? rect.top : rect.bottom, rect.left, rect.width);
}

// 取列表里可见的顶层块（散字体 .fontitem 或字体组 .group），按视觉顺序
// 拖动时缓存块列表与内容坐标（相对滚动内容顶部），滚动时只需换算而不重复测量全部节点
var g_listDragBlocksCache = null;

function listTopLevelBlockCache() {
    var $box = listDragBox();
    if (!$box.length) return null;
    var box = $box[0];
    var cache = g_listDragBlocksCache;
    if (cache && cache.box === box) return cache;
    var br = box.getBoundingClientRect();
    var st = box.scrollTop;
    var items = [];
    var children = box.children;
    for (var i = 0; i < children.length; i++) {
        var el = children[i];
        if (!el || !el.classList) continue;
        var itemEl = null;
        var isGroup = false;
        if (el.classList.contains("group")) {
            itemEl = el.querySelector(".groupItem");
            if (!itemEl) continue;
            isGroup = true;
        } else if (el.classList.contains("fontitem")) {
            itemEl = el;
        } else {
            continue;
        }
        var r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        items.push({
            el: el,
            $item: $(itemEl),
            isGroup: isGroup,
            top: r.top - br.top + st,
            height: r.height,
            left: r.left - br.left,
            width: r.width
        });
    }
    cache = { box: box, items: items };
    g_listDragBlocksCache = cache;
    return cache;
}

function listTopLevelBlocks() {
    var cache = listTopLevelBlockCache();
    if (!cache) return [];
    var out = [];
    for (var i = 0; i < cache.items.length; i++) {
        out.push({ el: cache.items[i].el, $item: cache.items[i].$item, isGroup: cache.items[i].isGroup });
    }
    return out;
}

// 鼠标落在列表空白区域（例如最后一个字体组下方）时，算出应插到哪个块之前/之后
function listEmptyAreaDropTarget(clientY) {
    var cache = listTopLevelBlockCache();
    if (!cache || !cache.items.length) return null;
    var box = cache.box;
    var br = box.getBoundingClientRect();
    var st = box.scrollTop;
    var cy = clientY - br.top + st;
    var items = cache.items;
    function rectOf(it) {
        return {
            top: br.top + it.top - st,
            bottom: br.top + it.top + it.height - st,
            left: br.left + it.left,
            width: it.width
        };
    }
    var last = null;
    for (var i = 0; i < items.length; i++) {
        var it = items[i];
        var top = it.top;
        var bottom = top + it.height;
        if (cy < top) {
            return { $item: it.$item, before: true, rect: rectOf(it) };
        }
        if (cy >= top && cy <= bottom) {
            return { $item: it.$item, before: cy < top + it.height / 2, rect: rectOf(it) };
        }
        last = it;
    }
    if (last) return { $item: last.$item, before: false, rect: rectOf(last) };
    return null;
}

// 空白区域的放置预览：只画插入线，不触发「放进字体组」
function listDropPreviewAtPoint(clientY) {
    var d = g_listDrag;
    if (!d) return;
    var tgt = listEmptyAreaDropTarget(clientY);
    if (!tgt || !tgt.$item || !tgt.$item.length) {
        listDragClearPreview();
        return;
    }
    // 最顶/最底项拖到自身外侧空白区时，不显示多余的插入线
    if (listDragTargetIsSelf(tgt.$item)) {
        listDragClearPreview();
        return;
    }
    var r = tgt.rect;
    $(".fontlist .group.drop-into").removeClass("drop-into");
    listDropLine(tgt.before ? r.top : r.bottom, r.left, r.width);
}


// 重排后的位移动画（FLIP）：先记下旧位置，重建 DOM 后从旧位置滑到新位置
function listItemKey(el) {
    var $el = $(el);
    if ($el.hasClass("groupItem")) return "g:" + ($el.attr("font_group_name") || "");
    return $el.attr("id") || "";
}

function captureListRects($box) {
    var map = {};
    $box.find(".fontitem").each(function () {
        var k = listItemKey(this);
        if (k) map[k] = this.getBoundingClientRect();
    });
    return map;
}

function playListFlip($box, before) {
    if (!window.Element || !Element.prototype.animate) return;
    $box.find(".fontitem").each(function () {
        var b = before[listItemKey(this)];
        if (!b) return;
        var a = this.getBoundingClientRect();
        var dy = b.top - a.top;
        if (Math.abs(dy) < 1.5) return;
        try {
            this.animate(
                [{ transform: "translateY(" + Math.round(dy) + "px)" }, { transform: "translateY(0)" }],
                { duration: 260, easing: "cubic-bezier(.22,.68,.24,1)" }
            );
        } catch (e) { }
    });
}

// 找拖动项在列表里的第一个可见元素
function findDraggedEl(d) {
    if (!d) return null;
    var $box = listDragBox();
    if (d.multiGroups && d.multiGroups.length) {
        var hitG = $box.find(".groupItem").filter(function () {
            return d.multiGroups.indexOf($(this).attr("font_group_name") || "") !== -1;
        }).first()[0];
        return hitG || null;
    }
    if (!d.isGroup) {
        var ids = (d.multi && d.multi.length) ? d.multi : [d.id];
        for (var i = 0; i < ids.length; i++) {
            var el = document.getElementById(ids[i]);
            if (el && el.offsetParent !== null) return el;
        }
        return null;
    }
    var hit = $box.find(".groupItem").filter(function () {
        return ($(this).attr("font_group_name") || "") === d.id;
    }).first()[0];
    return hit || null;
}

// 落位即定格：停掉自动滚动；已经在视野里就完全不动，否则一次性居中
function locateDraggedItem(d) {
    stopAutoScrollWhileDrag();
    var $box = listDragBox();
    if (!$box.length) return;
    var box = $box[0];
    var el = findDraggedEl(d);
    if (!el) return;
    var r = el.getBoundingClientRect();
    var br = box.getBoundingClientRect();
    if (r.top >= br.top && r.bottom <= br.bottom) return;
    var max = Math.max(0, box.scrollHeight - box.clientHeight);
    var top = box.scrollTop + (r.top - br.top) - Math.max(0, (box.clientHeight - r.height) / 2);
    box.scrollTop = Math.max(0, Math.min(max, Math.round(top)));
}

// 落位后的轻微高亮
function flashListItem($box, d) {
    if (!d) return;
    var $moved = $();

    if (d.multiGroups && d.multiGroups.length) {
        $moved = $box.find(".groupItem").filter(function () {
            return d.multiGroups.indexOf($(this).attr("font_group_name") || "") !== -1;
        });
    } else if (d.multi && d.multi.length) {
        for (var m = 0; m < d.multi.length; m++) {
            $moved = $moved.add($box.find("#" + d.multi[m]));
        }
    } else if (d.isGroup) {
        $moved = $box.find(".groupItem").filter(function () {
            return ($(this).attr("font_group_name") || "") === d.id;
        }).first();
    } else {
        $moved = $box.find("#" + d.id);
    }
    if (!$moved.length) return;

    $moved.addClass("drop-flash");
    setTimeout(function () { $moved.removeClass("drop-flash"); }, 900);

    locateDraggedItem(d);
}

// 把「拖到某个条目上」的落位逻辑抽成公共函数：条目自身和列表空白区域共用
function doListDropOnItem($t, clientY, forceBefore, forceOutsideGroup) {
    var d = g_listDrag;
    if (!d || !$t || !$t.length) {
        listDragEnd();
        return;
    }
    var targetIsGroup = $t.hasClass("groupItem");
    var targetId = targetIsGroup ? ($t.attr("font_group_name") || "") : ($t.attr("id") || "");
    var rect = $t[0].getBoundingClientRect();
    var before = (typeof forceBefore === "boolean")
        ? !!forceBefore
        : ((clientY || 0) < rect.top + rect.height / 2);
    // 只有直接拖到字体组头下半部分才「放进组」；空白区域的「组后面」按外层排序处理
    var dropOnGroup = !d.isGroup && targetIsGroup && !before && !forceOutsideGroup;
    var srcId = d.id;
    var srcIsGroup = d.isGroup;
    var entered = d.entered;
    var multi = d.multi;
    var multiGroups = d.multiGroups;

    if (!targetId || (!multi && !multiGroups && srcId === targetId)) {
        // 只是放回原位：面板内松手不算取消，已进入的标签照常落地
        commitDragInside();
        return;
    }

    // 字体组只能待在最外层，不能被放进另一个组
    if (srcIsGroup) {
        var tgtPos = findItemPosById(fontages.list, targetId, targetIsGroup);
        if (tgtPos && tgtPos.inGroup) {
            commitDragInside();
            showToast("字体组不能放进另一个组", "warn");
            return;
        }
    }

    var $box = listDragBox();
    var beforeRects = captureListRects($box);

    // 记录被移动的字体对象：拖进字体组后用于检查 / 处理标签冲突
    var movedFontObjs = [];
    if (!srcIsGroup) {
        var moveIds = (multi && multi.length > 1) ? multi : [srcId];
        for (var mfi = 0; mfi < moveIds.length; mfi++) {
            var mf = fontages.index(String(moveIds[mfi]).replace("fid", ""));
            if (mf) movedFontObjs.push(mf);
        }
    }

    var movedCount = 1;
    if (multiGroups && multiGroups.length > 1) {
        // 多选的字体组：整批在最外层重排（落在自己身上视为放回原位）
        if (multiGroups.indexOf(targetId) !== -1) {
            commitDragInside();
            return;
        }
        dragMoveGroupsTo(multiGroups, targetId, targetIsGroup, before, dropOnGroup);
        movedCount = multiGroups.length;
    } else if (multi && multi.length > 1) {
        // 多选：整批移动；落在选中项自己身上就当作「放回原位」（不算取消）
        if (multi.indexOf(targetId) !== -1) {
            commitDragInside();
            return;
        }
        dragMoveFontsTo(multi, targetId, targetIsGroup, before, dropOnGroup);
        movedCount = multi.length;
    } else {
        dragReorderFontages(srcId, srcIsGroup, targetId, targetIsGroup, before, dropOnGroup);
    }
    fontages._rebuildIndex();
    syncFontsFolderStructure();

    // 已经「进入」某个标签时，落位即提交这个标签
    d.committed = true;
    if (entered) finalizeEnteredTag(d);
    else nowSave();

    // 放进收起的组里时自动展开，让用户看到落点
    if (dropOnGroup) g_groupStates[targetId] = false;

    // 拖完不整表重绘：用增量同步把 DOM 调成新模型（只移动 / 增删变化的那几项），避免整屏刷新
    if (!(typeof applyFontsFolderDelta === "function" && applyFontsFolderDelta(null, fontages))) {
        fontagasToHTML(fontages);
    }
    getbooList();
    _updateGroupNumbers();
    refWindowSize();

    // 在搜索结果里拖动排序后，按新顺序重绘搜索结果（输入框有搜索词时 getbooList 内部已重跑 seacher_start，
    // 这里兵底输入框为空的情况）
    if (typeof seacher_start === "function") {
        var $sbox = $(".fontlist_search");
        if ($sbox.length && $sbox.is(":visible")) {
            var inpKw = String($(".search_inp").val() || "");
            var skw = inpKw || String(typeof g_lastSearchKeyword === "string" ? g_lastSearchKeyword : "");
            if (skw && !inpKw) seacher_start(skw);
        }
    }

    // 多选移动后保持选中状态（重建 DOM 会丢掉 pick 样式）
    if (multi && multi.length > 1) {
        for (var q = 0; q < multi.length; q++) $box.find("#" + multi[q]).addClass("pick");
        if (typeof refPickfont === "function") refPickfont();
    }
    if (multiGroups && multiGroups.length > 1) {
        var firstGroupIdx = -1;
        $box.find(".groupItem").each(function () {
            var nm = $(this).attr("font_group_name") || "";
            if (multiGroups.indexOf(nm) === -1) return;
            $(this).addClass("pickG");
            // 组内字体一起恢复选中，避免组头是选中态、底部计数却是 0
            $(this).parent().parent().children().filter(".fontitem:not(.groupItem)").addClass("pick");
            if (firstGroupIdx < 0) firstGroupIdx = fontages.findGroupIndex(nm);
        });
        // 组顺序变了，默认目标组的下标要重新指向移动后的第一个组
        if (firstGroupIdx >= 0) {
            g_pickMode = "group";
            g_pickLastGroup = firstGroupIdx;
            g_pickLastGroup_element = -1;
        }
        if (typeof refPickfont === "function") refPickfont();
    }

    playListFlip($box, beforeRects);
    flashListItem($box, d);
    g_dragRefreshed = true;
    listDragEnd();

    // 拖进字体组：按组内已有标签处理标签冲突（不同则询问是否同步）
    if (movedFontObjs.length && typeof ftHandleGroupTagConflicts === "function") {
        ftHandleGroupTagConflicts(movedFontObjs);
    }
}

var g_listDragBound = false;
function bindListDrag($scope) {
    // 拖拽事件统一委托到 .fontlist_box，只绑定一次；重绘 / 增量更新不再给每个字体项单独绑 5 个事件
    if (g_listDragBound) return;
    var $zone = $(".fontlist_box");
    if (!$zone.length) return;
    g_listDragBound = true;
    $zone.off(".listdrag");

    $zone.on("dragstart.listdrag", ".fontlist .fontitem, .fontlist_search .fontitem", function (e) {
        // 当前文档字体筛选时列表是扁平展示（顺序来自文档字体），不支持拖动排序
        if (typeof g_docFontFilter !== "undefined" && g_docFontFilter.active) return false;

        var isGroup = $(this).hasClass("groupItem");
        var id = isGroup ? ($(this).attr("font_group_name") || "") : ($(this).attr("id") || "");
        if (!id) return false;

        var label = isGroup ? id : $.trim($(this).children("span").first().text() || id);

        // 多选拖拽：拖动的是已选中的字体时，所有选中的字体一起移动
        var multi = null;
        if (!isGroup && $(this).hasClass("pick")) {
            var pickedCount = Object.keys(g_pickfont).length;
            if (pickedCount > 1) {
                multi = [];
                (function walk(list) {
                    for (var i = 0; i < list.length; i++) {
                        if (list[i]._type === "font") {
                            if (g_pickfont[String(list[i]._id)] !== undefined) multi.push("fid" + list[i]._id);
                        } else if (list[i]._type === "group") {
                            walk(list[i].fonts);
                        }
                    }
                })(fontages.list);
                if (multi.length < 2) multi = null;
            }
        }

        // 多选的字「字体组」也支持一起拖动
        var multiGroups = null;
        if (isGroup && $(this).hasClass("pickG")) {
            var pickedGroups = {};
            $(".fontlist .groupItem.pickG").each(function () {
                pickedGroups[$(this).attr("font_group_name") || ""] = true;
            });
            if (pickedGroups[id]) {
                var names = [];
                for (var gi = 0; gi < fontages.list.length; gi++) {
                    var git = fontages.list[gi];
                    if (git && git._type === "group" && pickedGroups[git.groupName]) names.push(git.groupName);
                }
                if (names.length > 1) multiGroups = names;
            }
        }
        if (multi) label = multi.length + " 个字体";
        else if (multiGroups) label = multiGroups.length + " 个字体组";

        g_listDrag = {
            id: id,
            isGroup: isGroup,
            label: label,
            multi: multi,
            multiGroups: multiGroups,
            committed: false,
            addedTags: [],
            savedBarStates: null,
            entered: null
        };
        g_listDragBlocksCache = null;

        var oe = e.originalEvent;
        if (oe.dataTransfer) {
            oe.dataTransfer.effectAllowed = "move";
            oe.dataTransfer.setData("text/plain", id);
            // 用浏览器原生拖影：由系统绘制，可以跟着鼠标跑到面板窗口外面（DOM 拖影做不到）
            startNativeDragGhost(g_listDrag, oe);
        }
        g_dragOutside = false;
        g_dragCanceled = false;
        g_dragRefreshed = false;
        g_dragLastX = typeof oe.clientX === "number" ? oe.clientX : -1;
        g_dragLastY = typeof oe.clientY === "number" ? oe.clientY : -1;
        if (multi) $(".fontitem.pick").addClass("drag-src");
        else if (multiGroups) $(".fontlist .groupItem.pickG").addClass("drag-src");
        else $(this).addClass("drag-src");
        g_listDragY = oe.clientY || 0;
    });

    $zone.on("dragend.listdrag", ".fontlist .fontitem, .fontlist_search .fontitem", function () {
        ftFinishUnexpectedDragEnd();
    });

    $zone.on("dragover.listdrag", ".fontlist .fontitem, .fontlist_search .fontitem", function (e) {
        if (!g_listDrag) return;
        var oe = e.originalEvent;
        g_listDragY = oe.clientY;
        oe.preventDefault();
        if (oe.dataTransfer) oe.dataTransfer.dropEffect = "move";
        listDropPreview($(this), oe.clientY);
        autoScrollWhileDrag(oe.clientY);
    });

    $zone.on("dragleave.listdrag", ".fontlist .fontitem, .fontlist_search .fontitem", function (e) {
        var to = e.originalEvent && e.originalEvent.relatedTarget;
        if (to && (this === to || $.contains(this, to))) return;
        listDragClearHint();
    });

    $zone.on("drop.listdrag", ".fontlist .fontitem, .fontlist_search .fontitem", function (e) {
        e.preventDefault();
        var oe = e.originalEvent || e;
        doListDropOnItem($(this), oe.clientY);
    });

    // 列表空白区域（例如最后一个字体组下方）也能放下：绑在容器上，按坐标算插入位置
    $zone.on("dragover.listdrag", function (e) {
        if (!g_listDrag) return;
        var oe = e.originalEvent || e;
        var $tg = $(oe.target);
        if ($tg.closest(".fontitem").length) return;           // 条目自身已处理（含放进组）
        if ($tg.closest(".topsl").length) return;
        if (!oe.clientY) return;
        g_listDragY = oe.clientY;
        oe.preventDefault();
        if (oe.dataTransfer) oe.dataTransfer.dropEffect = "move";
        listDropPreviewAtPoint(oe.clientY);
        autoScrollWhileDrag(oe.clientY);
    });

    $zone.on("dragleave.listdrag", function (e) {
        var to = e.originalEvent && e.originalEvent.relatedTarget;
        if (to && (this === to || $.contains(this, to))) return;
        listDragClearHint();
    });

    $zone.on("drop.listdrag", function (e) {
        if (!g_listDrag) return;
        var oe = e.originalEvent || e;
        var $tg = $(oe.target);
        if ($tg.closest(".fontitem").length) return;           // 条目自身 drop 已处理
        if ($tg.closest(".topsl").length) return;
        e.preventDefault();
        var cy = oe.clientY || g_listDragY || 0;
        var tgt = listEmptyAreaDropTarget(cy);
        if (!tgt || !tgt.$item || !tgt.$item.length) {
            listDragEnd();
            return;
        }
        // 空白区域放置：按外层排序（放在组后面不算“移入组”）
        doListDropOnItem(tgt.$item, cy, tgt.before, true);
    });
}


// ========== 把字体 / 字体组拖到顶部标签栏 ==========
function tagOfChooserLabel($label) {
    $label = $($label);
    var bar = $label.closest(".chosebar").attr("id") || "";
    var kind = "";
    if (bar === "bar_fav") kind = "fv";
    else kind = categoryKindOfBarId(bar);
    if (!kind) return null;
    if (kind !== "fv" && !tagGroupById(kind)) return null;
    // 拖到「全部」= 清除该大类下的标签（变为「无」）
    if ($label.hasClass("chooser_all")) return { kind: kind, tag: "全部" };

    // 用 label 的 for 找对应 input（不依赖相邻关系，避免排序后取错）
    var el = null;
    var forId = $label.attr("for");
    if (forId) el = document.getElementById(forId);
    if (!el) el = $label.prev("input.chooser_input")[0];
    if (!el) return null;

    var tag = el.getAttribute("data-tag");
    if (!tag) {
        // 兜底：id 形如 ctag_us_标签名
        var prefix = "ctag_" + kind + "_";
        var id = el.id || "";
        if (id.indexOf(prefix) === 0) tag = id.slice(prefix.length);
    }
    if (!tag) return null;
    return { kind: kind, tag: tag };
}

function clearTagDropChip() {
    if (g_tagHoverTimer) {
        clearTimeout(g_tagHoverTimer);
        g_tagHoverTimer = 0;
    }
    $(".chooser.tag-drop, .chooser_all.tag-drop").removeClass("tag-drop");
    $("#tag_drop_tip").remove();
    g_tagDropChip = null;
}

function tagDropTip($label, text) {
    var $tip = $("#tag_drop_tip");
    if (!$tip.length) $tip = $('<div id="tag_drop_tip"></div>').appendTo("body");
    $tip.text(text);
    var r = $label[0].getBoundingClientRect();
    var w = $tip.outerWidth();
    var h = $tip.outerHeight();
    var left = Math.min(Math.max(4, r.left + r.width / 2 - w / 2), window.innerWidth - w - 4);
    var top = r.top - h - 6;
    // 贴着面板顶部时改到标签下方，避免提示被裁掉
    if (top < 2) top = r.bottom + 6;
    $tip.css({ left: Math.round(left), top: Math.round(top) });
}

function markTagDropChip($label, d) {
    if (g_tagDropChip && g_tagDropChip[0] === $label[0]) return;
    $(".chooser.tag-drop, .chooser_all.tag-drop").removeClass("tag-drop");
    $label.addClass("tag-drop");
    g_tagDropChip = $label;

    var info = tagOfChooserLabel($label);
    if (!info) return;

    if (info.tag === "全部") {
        tagDropTip($label, "松手即可清除本栏标签（设为「无」）");
    } else {
        // 已经是当前所在的标签：不再重复「进入」，只更新提示
        if (d.entered && d.entered.kind === info.kind && d.entered.tag === info.tag) {
            tagDropTip($label, "松手即可放入「" + info.tag + "」");
            return;
        }
    }

    var tipText;
    if (info.tag === "全部") tipText = "移出本栏标签 →「无」";
    else if (d.multiGroups && d.multiGroups.length > 1) {
        tipText = d.multiGroups.length + " 个字体组的 " + collectDropFonts(d).length + " 个字体 →「" + info.tag + "」";
    }
    else if (d.multi && d.multi.length > 1) tipText = d.multi.length + " 个字体 →「" + info.tag + "」";
    else if (d.isGroup) tipText = "组内字体 →「" + info.tag + "」";
    else tipText = "加入「" + info.tag + "」";
    tagDropTip($label, tipText);

    // 拖到标签上就立刻「进入」这个标签：切到该标签的视图，拖动不中断，可以继续微调落点
    // （不再需要悬停等待，松手在标签上也会直接落地）
    if (g_tagHoverTimer) { clearTimeout(g_tagHoverTimer); g_tagHoverTimer = 0; }
    enterTagForDrag(info);
}

function flashTagChip(kind, tag) {
    if (tag === "全部") return;   // 「全部」是清除操作，没有对应标签芯片
    var el = document.getElementById("ltag_" + kind + "_" + tag);
    if (!el) return;
    el.classList.add("tag-pop");
    setTimeout(function () { el.classList.remove("tag-pop"); }, 700);
}

// 拖动中的项目对应的字体（组 → 组内所有字体；多选 → 选中所有字体）
function collectDropFonts(d) {
    var fonts = [];
    if (!d) return fonts;

    if (d.multiGroups && d.multiGroups.length) {
        for (var g = 0; g < d.multiGroups.length; g++) {
            var gi = fontages.findGroupIndex(d.multiGroups[g]);
            if (gi === -1) continue;
            var gfonts = fontages.list[gi].fonts || [];
            for (var k = 0; k < gfonts.length; k++) fonts.push(gfonts[k]);
        }
        return fonts;
    }

    if (d.multi && d.multi.length) {
        for (var m = 0; m < d.multi.length; m++) {
            var fm = fontages.index(String(d.multi[m]).replace("fid", ""));
            if (fm) fonts.push(fm);
        }
        return fonts;
    }

    if (d.isGroup) {
        var gi = fontages.findGroupIndex(d.id);
        if (gi === -1) return fonts;
        var arr = fontages.list[gi].fonts || [];
        for (var i = 0; i < arr.length; i++) fonts.push(arr[i]);
    } else {
        var f = fontages.index(String(d.id).replace("fid", ""));
        if (f) fonts.push(f);
    }
    return fonts;
}

// 给字体打标签：语言 / 自定义是「移入」——替换掉原来的标签，不做叠加复制
function addTagRecords(fonts, info) {
    var recs = [];
    var field = info.kind === "la" ? "tags_lang" : (info.kind === "us" ? "tags_user" : tagFieldOfBar(info.kind));

    for (var i = 0; i < fonts.length; i++) {
        var f = fonts[i];
        if (info.kind === "fv") {
            var want = (info.tag === "已收藏");
            if (!!f.tags_favorite !== want) {
                recs.push({ font: f, field: "tags_favorite", prev: !!f.tags_favorite });
                f.tags_favorite = want;
            }
            continue;
        }

        var prev = (f[field] || []).slice();
        var next;
        if (info.tag === "全部") {
            if (prev.length === 0) continue;   // 已经是无标签
            next = [];                         // 清除本栏标签 → 「无」
        } else {
            // 每个大类只能有一个标签：拖入新标签直接替换原有标签
            if (prev.length === 1 && prev[0] === info.tag) continue;
            next = [info.tag];
        }
        recs.push({ font: f, field: field, prev: prev });
        f[field] = next;
    }
    return recs;
}

function undoTagRecords(recs) {
    if (!recs) return;
    for (var i = 0; i < recs.length; i++) {
        var r = recs[i];
        r.font[r.field] = r.prev;
    }
}

// 只改动目标栏的筛选状态，其它栏（语言 / 厂商 / 功能 / 收藏）保持原样
// 「全部」= 目标栏所有标签都勾选（含「无」），以便看到清除标签后的字体
function soloBarTag(kind, tag) {
    var barSel = (kind === "fv") ? "#bar_fav" : ("#" + categoryBarId(kind));
    var isAll = (tag === "全部");
    $(barSel).find(".chooser_input:not(.input_all)").each(function () {
        this.checked = isAll || ($(this).attr("data-tag") === tag);
    });
    $(barSel).find(".input_all").each(function () { this.checked = isAll; });
}

// 拖动中的条目从列表里挪开（仍保留渲染，原生拖动不会中断）
function markDraggedOffscreen(d) {
    if (!d) return;

    if (d.multiGroups && d.multiGroups.length) {
        $(".fontlist .groupItem").each(function () {
            var nm = $(this).attr("font_group_name") || "";
            if (d.multiGroups.indexOf(nm) === -1) return;
            var gEl = $(this).closest(".group")[0];
            if (gEl) {
                gEl.classList.remove("hide");
                gEl.classList.add("drag-away");
            }
        });
        g_listDragBlocksCache = null;
        return;
    }

    if (d.isGroup) {
        var $hit = $(".fontlist .groupItem").filter(function () {
            return ($(this).attr("font_group_name") || "") === d.id;
        }).first();
        var gEl = $hit.closest(".group")[0];
        if (gEl) {
            gEl.classList.remove("hide");
            gEl.classList.add("drag-away");
        }
        g_listDragBlocksCache = null;
        return;
    }

    var ids = (d.multi && d.multi.length) ? d.multi : [d.id];
    for (var i = 0; i < ids.length; i++) {
        var el = document.getElementById(ids[i]);
        if (!el) continue;
        el.classList.remove("hide");
        el.classList.add("drag-away");
        var g = $(el).closest(".group")[0];
        if (g) g.classList.remove("hide");
    }
    g_listDragBlocksCache = null;
}

// 记录 / 恢复所有标签栏的筛选状态（含「全部」勾选框）：拖动过程中只在当前悬停栏做临时预览
function captureDragBarStates() {
    var all = {};
    $(".chosebar").each(function () {
        var id = this.id;
        if (!id) return;
        var inp = this.querySelector("input.input_all");
        all[id] = inp ? !!inp.checked : false;
    });
    return { tags: captureBarStates(), all: all };
}

function restoreDragBarStates(states) {
    if (!states) return;
    applyBarStates(states.tags || states);
    if (states.all) {
        $(".chosebar").each(function () {
            var id = this.id;
            if (!id || !Object.prototype.hasOwnProperty.call(states.all, id)) return;
            var inp = this.querySelector("input.input_all");
            if (inp) inp.checked = !!states.all[id];
        });
    }
}

// 悬停标签 → 进入该标签：只切视图，字体还没真正放进去（松手才放）
function enterTagForDrag(info) {
    var d = g_listDrag;
    if (!d || !info) return;
    if (d.entered && d.entered.kind === info.kind && d.entered.tag === info.tag) return;

    var fonts = collectDropFonts(d);
    if (!fonts.length) {
        if (g_tagDropChip) tagDropTip(g_tagDropChip, "这个字体组里还没有字体");
        return;
    }

    // 切换悬停目标时先恢复到拖动前的筛选，再只对当前这一栏做临时预览；
    // 这样拖动路过其它标签栏不会把它们的筛选状态改掉
    if (!d.savedBarStates) d.savedBarStates = captureDragBarStates();
    else restoreDragBarStates(d.savedBarStates);
    d.entered = info;
    d.tagApplied = false;

    soloBarTag(info.kind, info.tag);
    // 搜索结果视图里不重刷列表：getbooList 会重绘搜索结果 DOM，把拖动源销毁，原生拖动会被打断（标签就放不进去）
    var inSearchView = false;
    try { inSearchView = $(".fontlist_search").length > 0 && $(".fontlist_search").is(":visible"); } catch (eSv) { }
    if (!inSearchView) getbooList();
    markDraggedOffscreen(d);

    if (g_tagDropChip) tagDropTip(g_tagDropChip, info.tag === "全部" ? "松手即可清除本栏标签（设为「无」）" : "松手即可放入「" + info.tag + "」（也可拖到具体位置）");
}

// 把「进入」的标签真正打到字体上（只做一次）
function applyEnteredTagToDrag(d) {
    if (!d || !d.entered || d.tagApplied) return;
    var fonts = collectDropFonts(d);
    if (!fonts.length) return;
    d.addedTags = addTagRecords(fonts, d.entered);
    d.tagApplied = true;
}

// 记住标签，即使暂时没有字体用它也留在标签栏里
function rememberTagName(field, name) {
    if (!name) return false;
    var g = tagGroupOfField(field);
    if (!g) return false;

    var changed = false;
    // 之前「解散」过的标签，一旦又有字体用它，就重新显示出来
    var hi = g.hidden.indexOf(name);
    if (hi !== -1) { g.hidden.splice(hi, 1); changed = true; }

    if (g.tags.indexOf(name) === -1) {
        g.tags.push(name);
        if (typeof ftOrderTagLast === "function") ftOrderTagLast(g, name);   // 新标签固定排在最后
        changed = true;
    }
    return changed;
}

// 某个大类的标签白名单（手动加过、但暂时没有字体使用的标签）
// 被「解散」的标签列表（解散 = 从标签栏移除，字体上的标签值保留）
function hiddenTagsOf(bar) {
    var g = tagGroupById(bar);
    if (g) return g.hidden;
    return [];
}

// 移入之后，原来那个标签可能一个字体都不剩了，仍然把它留在标签栏里
function rememberPrevTags(recs) {
    if (!recs || !recs.length) return;
    var changed = false;
    for (var i = 0; i < recs.length; i++) {
        var r = recs[i];
        if (r.field === "tags_favorite" || !r.prev || !r.prev.length) continue;
        for (var j = 0; j < r.prev.length; j++) {
            if (rememberTagName(r.field, r.prev[j])) changed = true;
        }
    }
    if (changed) saveSettings();
}

// 提交标签：写设置 + 提示（返回是否新增了标签，需要重建标签栏）
function saveEnteredTag(d, info) {
    if (!d || !info) return false;
    rememberPrevTags(d.addedTags);
    var changed = false;
    // 收藏栏的「已收藏 / 未收藏」不是标签，不需要记进标签列表
    if (info.kind !== "fv") {
        if (info.tag !== "全部") changed = rememberTagName(tagFieldOfBar(info.kind), info.tag);
        if (changed) saveSettings();
    }

    nowSave();
    flashTagChip(info.kind, info.tag);
    // 拖到「收藏 / 未收藏」：星标和收藏样式要跟着模型一起变
    if (info.kind === "fv") syncFavoriteMarks();

    // 移入 / 标记结果界面已直接反映（包括字体已在目标标签里），不再弹任何提示
    return changed;
}

// 让列表里每一行（含组头）的星标 / 收藏样式和模型保持一致
function syncFavoriteMarks() {
    $(".fontlist .fontitem").each(function () {
        var $el = $(this);
        var faved = false;

        if ($el.hasClass("groupItem")) {
            var gi = fontages.findGroupIndex($el.attr("font_group_name") || "");
            if (gi !== -1) {
                var gfonts = fontages.list[gi].fonts || [];
                faved = gfonts.length > 0;
                for (var i = 0; i < gfonts.length; i++) {
                    if (!gfonts[i].tags_favorite) { faved = false; break; }
                }
            }
        } else {
            var f = fontages.index(String($el.attr("id") || "").replace("fid", ""));
            faved = !!(f && f.tags_favorite);
        }

        setStarState($el.find(".act_fav"), faved);
        if (faved) $el.addClass("faved-item");
        else $el.removeClass("faved-item");
    });
}

// 落位后的收尾：摘掉拖动过程的临时样式，只为一次刷新
function finishDragVisuals() {
    g_dragRefreshed = true;
    $(".fontitem").removeClass("drag-away drag-src drag-before drag-over");
    $(".group").removeClass("drag-away");
    g_listDragBlocksCache = null;
    listDragClearHint();
    clearTagDropChip();
}

// 悬停标签后直接在标签上松手：落地标签，并恢复拖动前的标签筛选状态
function commitTagDrop(d, info) {
    if (!d || !info) return;
    if (!(d.entered && d.entered.kind === info.kind && d.entered.tag === info.tag)) {
        d.entered = info;
        d.tagApplied = false;
    }
    applyEnteredTagToDrag(d);

    var barChanged = saveEnteredTag(d, info);

    // 先收掉临时样式，再只刷新一次，避免连续布局/滚动造成「抽搐」
    finishDragVisuals();
    // 松手后所有标签栏恢复成拖动前的筛选状态（悬停时的临时预览不留下），界面保持原样
    if (d.savedBarStates) {
        restoreDragBarStates(d.savedBarStates);
        d.savedBarStates = null;
    }
    g_scrollSuppress = true;   // 不要用标签记忆的位置，落位后统一定位
    if (barChanged) reloadChooserBar(true);   // 内部已经含一次 getbooList
    else getbooList();
    g_scrollSuppress = false;
    locateDraggedItem(d);
    flashListItem(listDragBox(), d);
}

// 在列表里落位时：标签落地，位置也落地
function finalizeEnteredTag(d) {
    if (!d || !d.entered) return;
    applyEnteredTagToDrag(d);
    saveEnteredTag(d, d.entered);
}

// 取消拖动：撤掉已经写进字体的标签、恢复原来的标签筛选
function rollbackListDrag(d) {
    if (!d) return;
    var dirty = false;

    if (d.tagApplied && d.addedTags && d.addedTags.length) {
        undoTagRecords(d.addedTags);
        dirty = true;
    }
    d.addedTags = [];
    d.tagApplied = false;
    d.entered = null;

    if (d.savedBarStates) {
        restoreDragBarStates(d.savedBarStates);
        d.savedBarStates = null;
        dirty = true;
    }

    if (dirty) {
        syncFavoriteMarks();
        getbooList();
    }
}

// 在面板里松手（没落到具体目标）：不取消，保留已经「进入」的标签
function commitDragInside() {
    var d = g_listDrag;
    if (!d) return;
    d.committed = true;
    if (d.entered) {
        finalizeEnteredTag(d);
        finishDragVisuals();
        // 同样恢复拖动前的标签筛选状态，只保留标签写入结果
        if (d.savedBarStates) {
            restoreDragBarStates(d.savedBarStates);
            d.savedBarStates = null;
        }
        g_scrollSuppress = true;
        getbooList();
        g_scrollSuppress = false;
        locateDraggedItem(d);
        flashListItem(listDragBox(), d);
    } else {
        nowSave();
    }
    d.savedBarStates = null;
    listDragEnd();
}
function bindTagDropZone() {
    var SEL = ".bottom_bar label.chooser, .bottom_bar label.chooser_all";

    $(document).on("dragover.tagdrop", SEL, function (e) {
        var d = g_listDrag;
        if (!d) return;
        var oe = e.originalEvent;
        if (oe.dataTransfer) oe.dataTransfer.dropEffect = "copy";
        e.preventDefault();
        markTagDropChip($(this), d);
    });

    $(document).on("dragleave.tagdrop", SEL, function () {
        if (g_tagDropChip && g_tagDropChip[0] === this) clearTagDropChip();
    });

    $(document).on("drop.tagdrop", SEL, function (e) {
        var d = g_listDrag;
        if (!d) return;
        e.preventDefault();
        e.stopPropagation();

        var info = tagOfChooserLabel($(this));
        clearTagDropChip();
        if (!info) { listDragEnd(); return; }

        var fonts = collectDropFonts(d);
        if (!fonts.length) {
            listDragEnd();
            showToast("这个字体组里还没有字体", "warn");
            return;
        }

        d.committed = true;
        commitTagDrop(d, info);
        d.savedBarStates = null;
        listDragEnd();
    });

    // 拖到其它地方时清掉标签高亮，避免残留
    $(document).on("dragover.tagdropclear", function (e) {
        if (!g_tagDropChip) return;
        var t = e.target;
        if (t && $(t).closest("label.chooser, label.chooser_all").length) return;
        clearTagDropChip();
    });
}

// 面板内任意位置都能松手；只有拖到面板外（或按 Esc）才算取消
function bindDragWatch() {
    $(document).on("dragover.dragwatch", function (e) {
        if (!g_listDrag) return;
        g_dragOutside = false;
        e.preventDefault();
        var oe = e.originalEvent;
        if (oe && typeof oe.clientX === "number" && oe.clientX >= 0) g_dragLastX = oe.clientX;
        if (oe && typeof oe.clientY === "number" && oe.clientY >= 0) g_dragLastY = oe.clientY;
        if (oe.dataTransfer && !$(e.target).closest("label.chooser, label.chooser_all").length) {
            oe.dataTransfer.dropEffect = "move";
        }
    });

    $(document).on("dragleave.dragwatch", function (e) {
        if (!g_listDrag) return;
        var oe = e.originalEvent;
        if (!oe.relatedTarget) g_dragOutside = true;
    });

    $(document).on("drop.dragwatch", function () {
        if (!g_listDrag || g_listDrag.committed) return;
        commitDragInside();
    });

    // 兜底：source 元素的 dragend 没跑到时也要收尾
    $(document).on("dragend.dragwatch", function () {
        ftFinishUnexpectedDragEnd();
    });

    $(document).on("keydown.dragwatch", function (e) {
        if (!g_listDrag) return;
        if (e.keyCode === 27 || e.which === 27) g_dragCanceled = true;
    });
}

bindTagDropZone();
bindDragWatch();
