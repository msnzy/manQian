/**
 * 漫嵌 - 宿主端脚本（Photoshop / Illustrator / InDesign）
 */

// 构造状态 JSON（不依赖 JSON 对象在旧版宿主里是否存在）
function _ftJson(obj) {
    var parts = [];
    for (var k in obj) {
        if (!obj.hasOwnProperty(k)) continue;
        var v = obj[k];
        if (v === null || v === undefined) {
            parts.push('"' + k + '":null');
        }
        else if (typeof v === "number" || typeof v === "boolean") {
            parts.push('"' + k + '":' + v);
        }
        else {
            var s = String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\u0000-\u001F\u007F]/g, " ");
            parts.push('"' + k + '":"' + s + '"');
        }
    }
    return "{" + parts.join(",") + "}";
}

// 字符串转义（ExtendScript 里 JSON.stringify 对宿主对象不一定可靠，这里自己拼）
function _ftStr(v) {
    if (v === null || v === undefined) return "";
    try { return String(v); } catch (e) { return ""; }
}

function _ftEsc(s) {
    return _ftStr(s)
        .replace(/\\/g, "\\\\")
        .replace(/"/g, '\\"')
        // 所有 C0 控制字符都会让拼出来的 JSON 非法，不只是 \r \n \t
        .replace(/[\u0000-\u001F\u007F]/g, " ");
}

// 不依赖宿主是否内置 JSON、也不依赖 json2.js 是否加载成功：
// 本项目返回的数据结构只有 字符串 / 数字 / 布尔 / null / 数组 / 简单对象，自己序列化即可。
// 这样即使 $.evalFile 加载 json2.js 失败，字体定位与字体检测也不会整体失效。
function _ftStringify(v) {
    if (v === null || v === undefined) return "null";
    var t = typeof v;
    if (t === "number") return isFinite(v) ? String(v) : "null";
    if (t === "boolean") return v ? "true" : "false";
    if (t === "string") return '"' + _ftEsc(v) + '"';

    var arr = [];
    if (v instanceof Array) {
        for (var i = 0; i < v.length; i++) arr.push(_ftStringify(v[i]));
        return "[" + arr.join(",") + "]";
    }
    if (t === "object") {
        for (var k in v) {
            if (!v.hasOwnProperty(k)) continue;
            if (v[k] === undefined || typeof v[k] === "function") continue;
            arr.push('"' + _ftEsc(k) + '":' + _ftStringify(v[k]));
        }
        return "{" + arr.join(",") + "}";
    }
    return "null";
}

// 自动安装 Fonts 文件夹里的新字体后，让 Photoshop 重新读取系统字体列表
function ps_refreshFonts() {
    try {
        _ftInvalidatePsFontCache();
        if (app && typeof app.refreshFonts == "function") app.refreshFonts();
        return "1";
    } catch (e) {
        return "0";
    }
}

// 当前 Photoshop 可用字体的 PostScript 名（竖线分隔，轻量，给 OCR 选字等做可用性过滤）
function ps_getAvailableFontPs() {
    try {
        _ftPsFontSet(true);
        var out = [];
        for (var k in _ftPsFontCache) {
            if (Object.prototype.hasOwnProperty.call(_ftPsFontCache, k)) out.push(k);
        }
        return out.join("|");
    } catch (e) {
        return "";
    }
}



// 按 PostScript 名补出 family / style / 显示名，供面板在字体列表里定位
function _ftFontInfoByPostScript(ps, layerName) {
    var one = {
        hasText: true,
        fontName: ps,
        family: "",
        style: "",
        postScriptName: ps,
        layerName: layerName || ""
    };
    // textItem.font 是 PostScript 名，而 app.fonts.getByName 查的是显示名，
    // 直接查经常取不到，导致 family 为空；优先在 textFonts 里精确匹配。
    try {
        var fontRef = null;
        var tf = null;
        try { tf = app.textFonts; } catch (eT) { tf = null; }
        if (tf) {
            for (var fi = 0; fi < tf.length; fi++) {
                try {
                    if (String(tf[fi].postScriptName || "") === String(ps)) {
                        fontRef = tf[fi];
                        break;
                    }
                } catch (eF) { }
            }
        }
        if (!fontRef) {
            try { fontRef = app.fonts.getByName(ps); } catch (eG) { }
        }
        if (fontRef) {
            one.fontName = fontRef.name || one.fontName;
            one.family = fontRef.family || "";
            one.style = fontRef.style || one.style;
        }
    }
    catch (e) {
        one.family = "";
    }
    return one;
}

// 用 Action Manager 读「当前选中的图层 ID 列表」。
// 某些 Photoshop 版本里 doc.activeLayers 不返回完整的多选结果，用这个兜底。
// _ftSelAmReadOk 标记 Action Manager 是否真的读到了选中列表（哪怕是空列表）：
// 读到空列表 = 当前没有选中任何图层；完全读不到（老版本不支持）才允许退回 activeLayer。
var _ftSelAmReadOk = false;
function _ftSelectedLayerIds() {
    _ftSelAmReadOk = false;
    var ids = [];
    var seen = {};
    function add(id) {
        var k = String(id);
        if (!k || k === "undefined" || k === "null" || k === "0" || seen[k]) return;
        seen[k] = true;
        ids.push(Number(id));
    }
    // 方案 A：targetLayers（选中图层引用列表）→ getReference(i).getIdentifier()
    try {
        var ref = new ActionReference();
        ref.putProperty(charIDToTypeID("Prpr"), stringIDToTypeID("targetLayers"));
        ref.putEnumerated(charIDToTypeID("Dcmn"), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
        var desc = executeActionGet(ref);
        if (desc.hasKey(stringIDToTypeID("targetLayers"))) {
            _ftSelAmReadOk = true;
            var list = desc.getList(stringIDToTypeID("targetLayers"));
            for (var i = 0; i < list.count; i++) {
                try { add(list.getReference(i).getIdentifier()); } catch (eR) { }
            }
        }
    } catch (e) { }
    // 方案 B：targetLayersIDs（选中图层 ID 列表）→ getInteger(i)
    if (!ids.length) {
        try {
            var ref2 = new ActionReference();
            ref2.putProperty(charIDToTypeID("Prpr"), stringIDToTypeID("targetLayersIDs"));
            ref2.putEnumerated(charIDToTypeID("Dcmn"), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
            var desc2 = executeActionGet(ref2);
            if (desc2.hasKey(stringIDToTypeID("targetLayersIDs"))) {
                _ftSelAmReadOk = true;
                var list2 = desc2.getList(stringIDToTypeID("targetLayersIDs"));
                for (var j = 0; j < list2.count; j++) {
                    try { add(list2.getInteger(j)); } catch (eI) {
                        try { add(list2.getReference(j).getIdentifier()); } catch (eK) { }
                    }
                }
            }
        } catch (e2) { }
    }
    return ids;
}

// 当前选中文字图层用到的所有字体。
//
// 最早只读 activeLayer 的 textItem.font，所以一次只能定位一个字体；改成多选后仍可能
// 只剩一个，是因为 doc.activeLayers / layer.textItem.font 在多选时不一定反映每个图层。
// 现在改为：用 Action Manager 拿选中图层 ID 列表，再逐个用与「字体检测」相同的
// textStyleRange 方式读字体（那套已能正确列出每个图层的字体），按 PostScript 名去重
// 放进 items，面板据此一次定位多个字体。
function getCurrentTextFontInfo() {
    var result = {
        hasText: false,
        fontName: "",
        family: "",
        style: "",
        postScriptName: "",
        layerName: "",
        items: [],
        layerCount: 0
    };

    try {
        if (app.documents.length === 0) {
            return _ftStringify(result);
        }
        var doc = app.activeDocument;

        // 1) 选中图层 ID：把 Action Manager 和 activeLayers 两个来源【合并去重】。
        //    之前是「AM 为空才用 activeLayers」，但有些 Photoshop 版本 AM 只返回活动图层
        //    那一个，导致后面永远只处理一个图层。改成两者取并集，谁给得多都能用上。
        var ids = [];
        var idSet = {};
        var amIds = [];
        var amReadOk = false;
        try {
            amIds = _ftSelectedLayerIds();
            amReadOk = _ftSelAmReadOk === true;
        } catch (eAm) { amIds = []; amReadOk = false; }
        var alCount = 0;
        var alReadOk = false;
        for (var ai = 0; ai < amIds.length; ai++) {
            var ak = String(amIds[ai]);
            if (idSet[ak]) continue;
            idSet[ak] = true;
            ids.push(amIds[ai]);
        }
        try {
            var al = doc.activeLayers;
            if (al && typeof al.length === "number") {
                alReadOk = true;
                alCount = al.length;
                for (var a = 0; a < al.length; a++) {
                    var lid = al[a].id;
                    var lk = String(lid);
                    if (idSet[lk]) continue;
                    idSet[lk] = true;
                    ids.push(lid);
                }
            }
        } catch (eA) { }
        // 只有两个来源都完全读不到（很老的 Photoshop 不支持这些接口）才退回 activeLayer。
        // 如果接口能正常读取但列表为空，说明当前没有选中任何图层——不能默认用最上面的图层，
        // 否则在「未选中状态」下会把最上面的文字图层当成选中项去定位。
        var usedFallback = false;
        if (!ids.length && !amReadOk && !alReadOk) {
            try { ids.push(doc.activeLayer.id); usedFallback = true; } catch (eB) { }
        }
        // 诊断：前端会把它打到控制台，能看出两个来源各给了几个图层
        result.debug = "am=" + amIds.length + (amReadOk ? "" : "?") + ",al=" + alCount + (alReadOk ? "" : "?") + "=>" + ids.length + (usedFallback ? ",fallback" : "");

        // 2) 逐层读字体：用 _ftTextLayerInfo（AM textStyleRange），失败再退回 textItem.font
        var seen = {};
        var textCount = 0;
        for (var i = 0; i < ids.length; i++) {
            var layer = null;
            try { layer = _ftFindLayerById(doc.layers, ids[i]); } catch (eF) { layer = null; }
            if (!layer) continue;
            var isText = false;
            try { isText = (layer.kind == LayerKind.TEXT); } catch (eK) { isText = false; }
            if (!isText) continue;
            textCount++;

            var fonts = [];
            try {
                var info = _ftTextLayerInfo(layer);
                fonts = info.fonts || [];
            } catch (eI) { fonts = []; }
            if (!fonts.length) {
                try {
                    var fb = String(layer.textItem.font || "");
                    if (fb) fonts = [fb];
                } catch (eT) { }
            }

            for (var j = 0; j < fonts.length; j++) {
                var ps = String(fonts[j] || "");
                if (!ps) continue;
                var key = ps.toLowerCase();
                if (seen[key]) continue;   // 多个图层用同一个字体只定位一次
                seen[key] = true;
                var nm = "";
                try { nm = layer.name; } catch (eN) { nm = ""; }
                result.items.push(_ftFontInfoByPostScript(ps, nm));
            }
        }
        result.layerCount = textCount;

        // 旧字段仍填第一个字体，兼容预览等原有调用方
        if (result.items.length) {
            var first = result.items[0];
            result.hasText = true;
            result.fontName = first.fontName;
            result.family = first.family;
            result.style = first.style;
            result.postScriptName = first.postScriptName;
            result.layerName = first.layerName;
        }
    }
    catch (e) {
        result.hasText = false;
    }

    return _ftStringify(result);
}

// ---------- 保留横排/竖排与逐字样式的字体替换 ----------
// 直接设置 textItem.font 可能重置字符级排版属性（直排内横排、标准垂直罗马对齐等）；
// 用 Action Manager 完整复制 textKey，只替换各 textStyleRange 的 fontPostScriptName，
// 其余样式（方向、逐字格式、颜色、混合字体分段）原样保留。
function _ftCopyAmDesc(src) {
    var dst = new ActionDescriptor();
    for (var i = 0; i < src.count; i++) {
        var k = src.getKey(i), tp = src.getType(k);
        try {
            if (tp == DescValueType.BOOLEANTYPE) dst.putBoolean(k, src.getBoolean(k));
            else if (tp == DescValueType.INTEGERTYPE) dst.putInteger(k, src.getInteger(k));
            else if (tp == DescValueType.DOUBLETYPE) dst.putDouble(k, src.getDouble(k));
            else if (tp == DescValueType.STRINGTYPE) dst.putString(k, src.getString(k));
            else if (tp == DescValueType.UNITDOUBLE) dst.putUnitDouble(k, src.getUnitDoubleType(k), src.getUnitDoubleValue(k));
            else if (tp == DescValueType.ENUMERATEDTYPE) dst.putEnumerated(k, src.getEnumerationType(k), src.getEnumerationValue(k));
            else if (tp == DescValueType.OBJECTTYPE) dst.putObject(k, src.getObjectType(k), _ftCopyAmDesc(src.getObjectValue(k)));
            else if (tp == DescValueType.LISTTYPE) dst.putList(k, _ftCopyAmList(src.getList(k)));
            else if (tp == DescValueType.REFERENCETYPE) dst.putReference(k, src.getReference(k));
            else if (tp == DescValueType.CLASSTYPE) dst.putClass(k, src.getClass(k));
            else if (tp == DescValueType.ALIASTYPE) dst.putPath(k, src.getPath(k));
            else if (tp == DescValueType.RAWTYPE) dst.putData(k, src.getData(k));
        } catch (e) { }
    }
    return dst;
}

function _ftCopyAmList(src) {
    var dst = new ActionList();
    for (var i = 0; i < src.count; i++) {
        var tp = src.getType(i);
        try {
            if (tp == DescValueType.OBJECTTYPE) dst.putObject(src.getObjectType(i), _ftCopyAmDesc(src.getObjectValue(i)));
            else if (tp == DescValueType.INTEGERTYPE) dst.putInteger(src.getInteger(i));
            else if (tp == DescValueType.DOUBLETYPE) dst.putDouble(src.getDouble(i));
            else if (tp == DescValueType.STRINGTYPE) dst.putString(src.getString(i));
            else if (tp == DescValueType.BOOLEANTYPE) dst.putBoolean(src.getBoolean(i));
            else if (tp == DescValueType.UNITDOUBLE) dst.putUnitDouble(src.getUnitDoubleType(i), src.getUnitDoubleValue(i));
            else if (tp == DescValueType.ENUMERATEDTYPE) dst.putEnumerated(src.getEnumerationType(i), src.getEnumerationValue(i));
            else if (tp == DescValueType.REFERENCETYPE) dst.putReference(src.getReference(i));
        } catch (e) { }
    }
    return dst;
}

// Photoshop 当前可用字体 PostScript 名集合缓存（避免每个文字图层重复遍历 500+ 字体表）
var _ftPsFontCache = null;
var _ftPsFontCacheAt = 0;
function _ftInvalidatePsFontCache() {
    _ftPsFontCache = null;
    _ftPsFontCacheAt = 0;
}
function _ftPsFontSet(force) {
    var now = (new Date()).getTime();
    if (!force && _ftPsFontCache && (now - _ftPsFontCacheAt) < 8000) return _ftPsFontCache;
    var set = {};
    var lists = [];
    try { lists.push(app.textFonts); } catch (e1) { }
    try { lists.push(app.fonts); } catch (e2) { }
    for (var li = 0; li < lists.length; li++) {
        var arr = lists[li];
        try {
            for (var i = 0; i < arr.length; i++) {
                try {
                    var pn = String(arr[i].postScriptName || arr[i].postscriptName || "");
                    if (pn) set[pn.toLowerCase()] = 1;
                } catch (e3) { }
            }
        } catch (e4) { }
    }
    _ftPsFontCache = set;
    _ftPsFontCacheAt = now;
    return set;
}

function _ftFontAvailableInPs(fontpsname, refreshIfMissing) {
    var want = String(fontpsname || "").toLowerCase();
    if (!want) return false;
    var set = _ftPsFontSet(false);
    if (set[want]) return true;
    if (refreshIfMissing) {
        set = _ftPsFontSet(true);
        return !!set[want];
    }
    return false;
}

// 读取图层真实使用的字体列表（AM textStyleRange；DOM textItem.font getter 在 PS 24.6 不可靠）
function _ftTextLayerHasFont(layer, fontpsname) {
    var want = String(fontpsname || "").toLowerCase();
    if (!want || !layer) return false;
    try {
        var info = _ftTextLayerInfo(layer);
        var fs = (info && info.fonts) ? info.fonts : [];
        for (var i = 0; i < fs.length; i++) {
            if (String(fs[i] || "").toLowerCase() === want) return true;
        }
    } catch (e) { }
    return false;
}

function _ftSetTextLayerFontAm(layer, fontpsname) {
    var ref = new ActionReference();
    ref.putIdentifier(charIDToTypeID("Lyr "), layer.id);
    var tk = _ftCopyAmDesc(executeActionGet(ref).getObjectValue(stringIDToTypeID("textKey")));
    var ranges = tk.getList(stringIDToTypeID("textStyleRange"));
    var nl = new ActionList();
    for (var i = 0; i < ranges.count; i++) {
        var r = _ftCopyAmDesc(ranges.getObjectValue(i));
        var st = _ftCopyAmDesc(r.getObjectValue(stringIDToTypeID("textStyle")));
        st.putString(stringIDToTypeID("fontPostScriptName"), fontpsname);
        r.putObject(stringIDToTypeID("textStyle"), stringIDToTypeID("textStyle"), st);
        nl.putObject(stringIDToTypeID("textStyleRange"), r);
    }
    tk.putList(stringIDToTypeID("textStyleRange"), nl);
    var d = new ActionDescriptor();
    d.putReference(charIDToTypeID("null"), ref);
    d.putObject(charIDToTypeID("T   "), charIDToTypeID("TxLr"), tk);
    executeAction(charIDToTypeID("setd"), d, DialogModes.NO);
}

function _ftApplyFontToTextLayer(layer, fontpsname) {
    if (!layer || !fontpsname) throw new Error("font-not-available");
    if (!_ftFontAvailableInPs(fontpsname, true)) throw new Error("font-not-available");
    var ok = false;
    try {
        _ftSetTextLayerFontAm(layer, fontpsname);
        ok = _ftTextLayerHasFont(layer, fontpsname);
    } catch (eAm) { ok = false; }
    if (!ok) {
        // 老版本兜底：DOM 赋值后再用 AM 回读校验（ti.font 对字体表外的字体静默失败，不抛异常）
        try {
            layer.textItem.font = fontpsname;
            ok = _ftTextLayerHasFont(layer, fontpsname);
        } catch (eDom) { ok = false; }
    }
    if (!ok) throw new Error("font-not-applied");
    return true;
}

/**
 * 把字体应用到当前文字图层。
 * 返回 JSON 状态，供面板给出明确提示（成功返回 {"ok":true}）。
 */
function ps_applyLayerFont(fontpsname, name, fontStyle) {

    if (app.name == "Adobe InDesign") {
        if (!app.documents.length) return _ftJson({ ok: false, reason: "no-doc" });
        try {
            for (var i = 0; i < app.selection.length; i++) {
                if (app.selection[i].constructor.name == "TextFrame") {
                    for (var ii = 0; ii < app.selection[i].paragraphs.length; ii++) {
                        app.selection[i].paragraphs[ii].appliedFont = app.fonts.item(name);
                        app.selection[i].paragraphs[ii].fontStyle = fontStyle;
                    }
                }
                else if (app.selection[i].constructor.name == "Text") {
                    app.selection[i].appliedFont = app.fonts.item(name);
                    app.selection[i].fontStyle = fontStyle;
                }
            }
            return _ftJson({ ok: true });
        }
        catch (e) {
            return _ftJson({ ok: false, reason: "error", message: e });
        }
    }
    else if (app.name == "Adobe Illustrator") {
        if (!app.documents.length) return _ftJson({ ok: false, reason: "no-doc" });
        try {
            for (var i = 0; i < app.selection.length; i++) {
                if (app.selection[i].constructor.name == "TextFrame") {
                    app.selection[i].textRange.characterAttributes.textFont = app.textFonts.getByName(fontpsname);
                }
            }
            return _ftJson({ ok: true });
        }
        catch (e) {
            return _ftJson({ ok: false, reason: "error", message: e });
        }
    }

    //PhotoShop
    if (!app.documents.length) {
        return _ftJson({ ok: false, reason: "no-doc" });
    }

    try {
        var doc = app.activeDocument;
        // 在 Photoshop 里同时选中了多个文字图层时，逐个应用字体。
        // 旧版 Photoshop 没有 activeLayers，回退到 activeLayer 单个图层。
        var layers = [];
        try {
            var al = doc.activeLayers;
            if (al && typeof al.length === "number" && al.length > 0) {
                for (var a = 0; a < al.length; a++) layers.push(al[a]);
            }
        } catch (eA) { }
        if (!layers.length) layers.push(doc.activeLayer);

        var applied = 0;
        var lastErr = "";
        for (var li = 0; li < layers.length; li++) {
            var layer = layers[li];
            if (!layer || layer.kind != LayerKind.TEXT) continue;
            try {
                // 保留每层的横排/竖排与逐字样式（直排内横排等），含混合格式文字
                _ftApplyFontToTextLayer(layer, fontpsname);
                applied++;
            } catch (eL) {
                lastErr = String(eL.message || eL);   // 单个图层失败不影响其它图层
            }
        }

        if (!applied) {
            // 刚自动安装的字体可能还没进当前会话的字体表：刷新一次再试
            try {
                if (app && typeof app.refreshFonts == "function") app.refreshFonts();
                for (var lj = 0; lj < layers.length; lj++) {
                    var layer2 = layers[lj];
                    if (!layer2 || layer2.kind != LayerKind.TEXT) continue;
                    try {
                        _ftApplyFontToTextLayer(layer2, fontpsname);
                        applied++;
                    } catch (eL2) {
                        lastErr = String(eL2.message || eL2);
                    }
                }
            } catch (eRf) { }
        }
        if (!applied) {
            return _ftJson({ ok: false, reason: "not-text", message: lastErr });
        }
        return _ftJson({ ok: true, count: applied });
    }
    catch (e) {
        return _ftJson({ ok: false, reason: "error", message: e });
    }
}


// ============ 字体检测：扫描当前文档所有文字图层 ============

function _ftPushUnique(arr, v) {
    for (var n = 0; n < arr.length; n++) {
        if (arr[n] === v) return false;
    }
    arr.push(v);
    return true;
}

// 读取文字样式里「实际显示的字号」：impliedFontSize 会把自由变换（Ctrl+T）的缩放算进去，
// 和 Photoshop 字符面板显示的字号一致；只读 size 拿到的是缩放前的原始字号，会不准。
function _ftTextStyleFontSize(style) {
    try {
        var k = stringIDToTypeID("impliedFontSize");
        if (style.hasKey(k)) {
            var v = 0;
            try { v = style.getDouble(k); } catch (e1) {
                try { v = style.getUnitDoubleValue(k); } catch (e2) { v = 0; }
            }
            if (v > 0) return v;
        }
    } catch (e0) { }
    try { return style.getDouble(stringIDToTypeID("size")); } catch (e3) { return 0; }
}

// 取一个文字图层的字体与字号（支持混合字体/混合字号）
function _ftTextLayerInfo(layer) {
    var info = { fonts: [], sizes: [] };

    // 1) Action Manager：逐段读取文字样式，混合字体/字号都能拿到
    try {
        var ref = new ActionReference();
        ref.putIdentifier(charIDToTypeID("Lyr "), layer.id);
        var desc = executeActionGet(ref);
        var textKey = desc.getObjectValue(stringIDToTypeID("textKey"));
        var ranges = textKey.getList(stringIDToTypeID("textStyleRange"));

        for (var i = 0; i < ranges.count; i++) {
            var r = ranges.getObjectValue(i);
            var style = r.getObjectValue(stringIDToTypeID("textStyle"));

            var ps = "";
            try { ps = style.getString(stringIDToTypeID("fontPostScriptName")); } catch (e1) { ps = ""; }
            if (ps) _ftPushUnique(info.fonts, ps);

            // 字号以「点」为单位（优先取包含缩放后的实际字号）
            var sz = _ftTextStyleFontSize(style);
            if (sz > 0) {
                var rounded = Math.round(sz * 100) / 100;
                _ftPushUnique(info.sizes, rounded);
            }
        }
    }
    catch (e) { }

    // 2) 兜底：脚本接口（整层字体 / 字号）
    if (!info.fonts.length) {
        try {
            var f = layer.textItem.font;
            if (f) _ftPushUnique(info.fonts, f);
        } catch (e3) { }
    }
    if (!info.sizes.length) {
        try {
            var v = layer.textItem.size;
            var pt = v.as("pt");
            if (pt > 0) _ftPushUnique(info.sizes, Math.round(pt * 100) / 100);
        } catch (e4) { }
    }

    return info;
}

// 递归收集文字图层
function _ftWalkTextLayers(layers, path, out) {
    for (var i = 0; i < layers.length; i++) {
        var ly = layers[i];
        var name = "";
        try { name = ly.name; } catch (e) { name = "?"; }

        // 图层组：递归
        if (ly.typename === "LayerSet") {
            _ftWalkTextLayers(ly.layers, path ? (path + " / " + name) : name, out);
            continue;
        }

        var isText = false;
        try { isText = (ly.kind == LayerKind.TEXT); } catch (e2) { isText = false; }
        if (!isText) continue;

        // 空文字图层（没有文字内容）没有可检查的字体，直接跳过
        var contents = "";
        try { contents = String(ly.textItem.contents || ""); } catch (e6) { contents = ""; }
        if (!contents.replace(/[\s\r\n]/g, "")) continue;

        var info = _ftTextLayerInfo(ly);

        var visible = true;
        try { visible = ly.visible; } catch (e4) { visible = true; }

        out.push({
            name: name,
            path: path,
            id: ly.id,
            visible: visible,
            sizes: info.sizes,
            fonts: info.fonts
        });
    }
}

function getTextLayersJson() {
    var res = {
        ok: false,
        reason: "",
        docName: "",
        layers: []
    };

    try {
        if (app.documents.length === 0) {
            res.reason = "no-doc";
            return _ftStringify(res);
        }

        var doc = app.activeDocument;
        res.docName = doc.name;

        _ftWalkTextLayers(doc.layers, "", res.layers);
        res.ok = true;
    }
    catch (e) {
        res.ok = false;
        res.reason = "error";
    }

    return _ftStringify(res);
}

// ---------- 轻量检查：当前文档里有没有带文字内容的文字图层 ----------
function _ftHasTextLayerRec(layers) {
    if (!layers) return false;
    for (var i = 0; i < layers.length; i++) {
        var ly = layers[i];
        if (!ly) continue;
        var isGroup = false;
        try { isGroup = (ly.typename === "LayerSet"); } catch (e0) { isGroup = false; }
        if (isGroup) {
            if (_ftHasTextLayerRec(ly.layers)) return true;
            continue;
        }
        var isText = false;
        try { isText = (ly.kind == LayerKind.TEXT); } catch (e1) { isText = false; }
        if (!isText) continue;
        var contents = "";
        try { contents = String(ly.textItem.contents || ""); } catch (e2) { contents = ""; }
        if (contents.replace(/[\s\r\n]/g, "")) return true;
    }
    return false;
}

function ps_checkDocTextLayers() {
    var res = { ok: false, reason: "", message: "", docName: "", hasTextLayer: false };
    try {
        if (app.documents.length === 0) {
            res.reason = "no-doc";
            return _ftStringify(res);
        }
        var doc = app.activeDocument;
        res.docName = String(doc.name || "");
        res.hasTextLayer = _ftHasTextLayerRec(doc.layers);
        res.ok = true;
        return _ftStringify(res);
    } catch (e) {
        res.ok = false;
        res.reason = "error";
        res.message = String(e);
        return _ftStringify(res);
    }
}

// 当前文档里实际被选中的图层数（用来确认多选是否真的生效）。
// 旧版 Photoshop 没有 activeLayers 属性，这时返回 -1 表示「无法确认」，
// 不能当成 0 —— 以前正是把 0 当成失败，才误报「只选中了 1 / N 个图层」。
function _ftActiveLayerCount() {
    try {
        var al = app.activeDocument.activeLayers;
        if (al && typeof al.length === "number") return al.length;
    } catch (e) { }
    return -1;
}

// 一次选中多个图层（ids 用逗号分隔），用于「点字体统计胶囊 → 选中所有使用该字体的图层」
//
// 正确写法：先单独选中第一个（清掉旧选择），其余图层用
// selectionModifier = addToSelection 逐个「追加」到选区。
// 以前用的是 layerIDs 列表 + 重复 slct，后者每次都会替换当前选择，
// 结果永远只剩 1 个图层，面板也就一直提示「1 / 5」。
function ps_selectLayersByIds(csvIds) {
    var ids = [];
    var parts = String(csvIds || "").split(",");
    for (var i = 0; i < parts.length; i++) {
        var v = parseInt(parts[i], 10);
        if (v && !isNaN(v)) ids.push(v);
    }
    if (!ids.length) return "0";
    if (ids.length === 1) return ps_selectLayerById(ids[0]) === "1" ? "1" : "0";

    var errs = [];
    var done = 0;

    // 1) 选中第一个，同时清掉之前的选择
    try {
        if (ps_selectLayerById(ids[0]) === "1") done = 1;
        else errs.push("first:选中失败");
    } catch (e0) { errs.push("first:" + e0.message); }

    // 2) 其余逐个以「添加到选区」方式追加，单个图层失败不影响其它图层
    for (var c = 1; c < ids.length; c++) {
        try {
            var desc = new ActionDescriptor();
            var ref = new ActionReference();
            ref.putIdentifier(charIDToTypeID("Lyr "), ids[c]);
            desc.putReference(charIDToTypeID("null"), ref);
            desc.putEnumerated(stringIDToTypeID("selectionModifier"),
                stringIDToTypeID("selectionModifierType"),
                stringIDToTypeID("addToSelection"));
            desc.putBoolean(charIDToTypeID("MkVs"), true);
            executeAction(charIDToTypeID("slct"), desc, DialogModes.NO);
            done++;
        } catch (eC) {
            errs.push("id" + ids[c] + ":" + eC.message);
        }
    }

    var actual = _ftActiveLayerCount();
    // activeLayers 可用时以实际选中数为准；不可用时用「成功执行的动作数」，
    // 避免把「宿主不提供该属性」误判成「只选中 1 个」
    var result = (actual >= 0) ? actual : done;
    return String(result) + (errs.length ? "|" + errs.join(" ; ") : "");
}

function ps_selectLayerById(layerId) {
    try {
        var ref = new ActionReference();
        ref.putIdentifier(charIDToTypeID("Lyr "), layerId);
        var desc = new ActionDescriptor();
        desc.putReference(charIDToTypeID("null"), ref);
        // MkVs=true：选中时让该层在图层面板里可见并展开所在组，便于用户一眼看到是哪一个
        desc.putBoolean(charIDToTypeID("MkVs"), true);
        executeAction(charIDToTypeID("slct"), desc, DialogModes.NO);
        return "1";
    }
    catch (e) {
        return "0";
    }
}

// ---------- 独显图层：只显示指定图层、其余隐藏；用于字体检测里点图层 / 点字体胶囊 ----------

// 递归遍历所有图层（含图层组本身）
function _ftWalkAllLayers(layers, fn) {
    for (var i = 0; i < layers.length; i++) {
        var ly = layers[i];
        fn(ly);
        var kids = null;
        try { kids = ly.layers; } catch (e) { kids = null; }
        if (kids && kids.length) _ftWalkAllLayers(kids, fn);
    }
}

// 返回当前文档所有图层（含组）的可见性快照： "id:0/1,id:0/1,..."
function ps_getAllLayerVisibility() {
    try {
        if (app.documents.length === 0) return "";
        var doc = app.activeDocument;
        var parts = [];
        _ftWalkAllLayers(doc.layers, function (ly) {
            var v = true;
            try { v = ly.visible; } catch (e) { v = true; }
            parts.push(String(ly.id) + ":" + (v ? 1 : 0));
        });
        return parts.join(",");
    } catch (e) { return ""; }
}

// 按快照 "id:0/1,..." 还原图层可见性：只写和当前不一致的层，避免逐层全量写入拖慢速度
function ps_setLayerVisibility(csv) {
    try {
        if (app.documents.length === 0) return "0";
        var doc = app.activeDocument;
        var map = {};
        var segs = String(csv || "").split(",");
        for (var i = 0; i < segs.length; i++) {
            var s = segs[i];
            var c = s.indexOf(":");
            if (c > 0) map[s.substring(0, c)] = (s.substring(c + 1) === "1");
        }
        _ftWalkAllLayers(doc.layers, function (ly) {
            var key = String(ly.id);
            if (map[key] === undefined) return;
            var want = map[key];
            var cur = true;
            try { cur = ly.visible; } catch (e) { cur = true; }
            if (cur !== want) { try { ly.visible = want; } catch (e2) { } }
        });
        return "1";
    } catch (e) { return "0"; }
}

// 退出独显：只还原图层可见性；Photoshop 里选中的图层由前端随后恢复
// （fcRestorePrevSelection：有原选中就恢复原选中，没有才清掉文字图层选中）
function ps_exitIsolation(csv) {
    try {
        ps_setLayerVisibility(csv);
        return "1";
    } catch (e) { return "0"; }
}

// 独显：只在「文字图层」之间进行——目标文字图层显示、其它文字图层隐藏；
// 非文字图层（背景/线稿等）保持原样不动；目标文字图层的祖先组设为可见，确保它不被所在组隐藏。
function ps_isolateLayers(csvIds) {
    try {
        if (app.documents.length === 0) return "0";
        var doc = app.activeDocument;
        var set = {};
        var segs = String(csvIds || "").split(",");
        for (var i = 0; i < segs.length; i++) {
            var s = segs[i].replace(/\s/g, "");
            if (s) set[s] = true;
        }

        function setVis(ly, v) {
            var cur = true;
            try { cur = ly.visible; } catch (e) { cur = true; }
            if (cur !== v) { try { ly.visible = v; } catch (e2) { } }
        }

        // 先标记「含目标文字图层的祖先组」，这些组要保持可见，否则目标在隐藏组里会看不到
        var ancestors = {};
        (function markAncestors(layers) {
            var any = false;
            for (var i = 0; i < layers.length; i++) {
                var ly = layers[i];
                var kids = null;
                try { kids = ly.layers; } catch (e) { kids = null; }
                var hasKids = !!(kids && kids.length);
                var childAny = false;
                if (hasKids) childAny = markAncestors(kids);
                if (!!set[String(ly.id)] || childAny) any = true;
                if (hasKids && childAny) ancestors[String(ly.id)] = true;
            }
            return any;
        })(doc.layers);

        // 独显只在「文字图层」之间进行：目标文字图层显示、其它文字图层隐藏；
        // 目标所在的祖先组设为可见；非文字图层（背景/线稿等）和无关组一律不动，保持原样
        _ftWalkAllLayers(doc.layers, function (ly) {
            var key = String(ly.id);
            var isText = false;
            try { isText = (ly.kind === LayerKind.TEXT); } catch (eT) { isText = false; }
            if (isText) {
                setVis(ly, !!set[key]);
            } else if (ancestors[key]) {
                setVis(ly, true);
            }
        });

        return "1";
    } catch (e) { return "0"; }
}

// 取消 Photoshop 里文字图层的选中：优先把活动图层切到背景层，其次切到任意非文字图层；
// 全是文字图层时尝试「取消选择所有图层」。用于面板里没有任何图层被选中时与之联动。
function ps_clearTextLayerSelection() {
    try {
        if (app.documents.length === 0) return "0";
        var doc = app.activeDocument;

        // 当前活动图层不是文字图层 → 已经满足「没有文字图层被选中」
        var cur = null;
        try { cur = doc.activeLayer; } catch (e) { cur = null; }
        if (cur) {
            var curIsText = false;
            try { curIsText = (cur.kind === LayerKind.TEXT); } catch (eC) { curIsText = false; }
            if (!curIsText) return "1";
        }

        // 优先背景层
        var target = null;
        try { target = doc.backgroundLayer; } catch (eB) { target = null; }
        if (target) {
            try { doc.activeLayer = target; return "1"; } catch (eS) { target = null; }
        }

        // 否则找第一个「非文字」的普通图层
        _ftWalkAllLayers(doc.layers, function (ly) {
            if (target) return;
            var isGroup = false;
            try { isGroup = (ly.typename === "LayerSet"); } catch (eT) { isGroup = false; }
            if (isGroup) return;
            var isText = false;
            try { isText = (ly.kind === LayerKind.TEXT); } catch (eK) { isText = false; }
            if (!isText) target = ly;
        });
        if (target) {
            try { doc.activeLayer = target; return "1"; } catch (eS2) { }
        }

        // 文档里只有文字图层和图层组时：退而选中任意图层组（组不是文字图层，取消后不再停在文字图层上）
        _ftWalkAllLayers(doc.layers, function (ly) {
            if (target) return;
            var isGroup = false;
            try { isGroup = (ly.typename === "LayerSet"); } catch (eT2) { isGroup = false; }
            if (isGroup) target = ly;
        });
        if (target) {
            try { doc.activeLayer = target; return "1"; } catch (eS3) { }
        }

        // 全是文字图层：尝试取消选择所有图层（ActionManager，两种写法都试）
        try {
            var desc = new ActionDescriptor();
            var ref = new ActionReference();
            ref.putClass(charIDToTypeID("Lyr "));
            desc.putReference(charIDToTypeID("null"), ref);
            desc.putBoolean(charIDToTypeID("Dslc"), true);
            executeAction(charIDToTypeID("slct"), desc, DialogModes.NO);
            return "1";
        } catch (eD) { }
        try {
            var desc2 = new ActionDescriptor();
            var ref2 = new ActionReference();
            ref2.putEnumerated(charIDToTypeID("Lyr "), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
            desc2.putReference(charIDToTypeID("null"), ref2);
            desc2.putBoolean(stringIDToTypeID("deselect"), true);
            executeAction(charIDToTypeID("slct"), desc2, DialogModes.NO);
            return "1";
        } catch (eD2) { return "0"; }

    } catch (e) { return "0"; }
}

// 返回当前活动文档的签名（文档名 + 文档数量），供前端轮询判断是否打开了新文档 / 切换了文档
function ps_getDocSignature() {
    try {
        if (app.documents.length === 0) return "";
        var d = app.activeDocument;
        var nm = "";
        try { nm = String(d.name || ""); } catch (e1) { nm = ""; }
        return nm + "|" + String(app.documents.length);
    } catch (e) { return ""; }
}

// 切换某个文字图层在 Photoshop 里的可见性，返回切换后的状态："1"=可见，"0"=隐藏
function ps_toggleLayerVisible(layerId) {
    try {
        if (app.documents.length === 0) return "";
        var layer = _ftFindLayerById(app.activeDocument.layers, layerId);
        if (!layer) return "";
        layer.visible = !layer.visible;
        return layer.visible ? "1" : "0";
    } catch (e) { return ""; }
}

// 返回 Photoshop 当前所有选中图层的 id（逗号分隔），多选时能拿到全部。
// 复用 _ftSelectedLayerIds（targetLayersIDs）并与 activeLayers 合并去重，
// 因为某些 PS 版本单用 activeLayers 只会返回一个。
function ps_getSelectedLayerIds() {
    try {
        if (app.documents.length === 0) return "";
        var doc = app.activeDocument;
        var seen = {};
        var ids = [];
        function add(id) {
            var k = String(id);
            if (!k || k === "null" || k === "undefined" || seen[k]) return;
            seen[k] = true;
            ids.push(k);
        }
        try { var am = _ftSelectedLayerIds(); for (var i = 0; i < am.length; i++) add(am[i]); } catch (e1) { }
        try {
            var arr = doc.activeLayers;
            if (arr) for (var j = 0; j < arr.length; j++) { try { add(arr[j].id); } catch (e2) { } }
        } catch (e3) { }
        if (!ids.length) { try { add(doc.activeLayer.id); } catch (e4) { } }
        return ids.join(",");
    } catch (e) { return ""; }
}

// 主界面「预览」按钮：当前活动图层是文字图层时返回它的文字内容；不是文字图层则 isText=false。
// 只读取活动图层本身，图层组 / 普通图层一律按非文字图层处理，不改动任何文档内容。
function ps_getActiveTextLayerContent() {
    var res = { ok: false, isText: false, reason: "", text: "", lines: [], layerId: "", docId: "" };
    try {
        if (app.documents.length === 0) {
            res.reason = "no-doc";
            return _ftStringify(res);
        }
        var doc = app.activeDocument;
        var layer = null;
        try { layer = doc.activeLayer; } catch (eL) { layer = null; }
        if (!layer) {
            res.reason = "no-layer";
            return _ftStringify(res);
        }
        // 文档 / 图层标识：预览界面切换文字图层时用于判断活动图层是否变化
        try { res.docId = (doc.id === undefined || doc.id === null) ? "" : String(doc.id); } catch (eDoc) { res.docId = ""; }
        try { res.layerId = (layer.id === undefined || layer.id === null) ? "" : String(layer.id); } catch (eId) { res.layerId = ""; }
        var isGroup = false;
        try { isGroup = (layer.typename === "LayerSet"); } catch (eT) { isGroup = false; }
        var isText = false;
        if (!isGroup) {
            try { isText = (layer.kind == LayerKind.TEXT); } catch (eK) { isText = false; }
        }
        if (!isText) {
            res.reason = "not-text";
            return _ftStringify(res);
        }
        var rawText = "";
        try { rawText = String(layer.textItem.contents || ""); } catch (eC) { rawText = ""; }
        // 保留原始换行：按行拆成数组返回（_ftEsc 会把 \r \n 控制字符替换成空格，不能直接放进字符串）
        var lines = [];
        if (rawText !== "") {
            var parts = rawText.split(/\r\n|\r|\n/);
            for (var li = 0; li < parts.length; li++) lines.push(parts[li]);
            // 文字末尾多出的换行空行不算文字内容
            while (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
        }
        res.ok = true;
        res.isText = true;
        res.text = lines.join(" ");
        res.lines = lines;
        return _ftStringify(res);
    } catch (e) {
        res.ok = false;
        res.isText = false;
        res.reason = "error";
        return _ftStringify(res);
    }
}

// 递归按 id 找图层对象（含组内图层）
function _ftFindLayerById(layers, id) {
    for (var i = 0; i < layers.length; i++) {
        var ly = layers[i];
        if (ly.typename === "LayerSet") {
            var found = _ftFindLayerById(ly.layers, id);
            if (found) return found;
        }
        else if (String(ly.id) === String(id)) {
            return ly;
        }
    }
    return null;
}

// 把某个字体应用到指定 id 的文字图层（供检测结果里「复制 → 应用到另一层」）
function ps_applyFontToLayer(layerId, fontpsname) {
    try {
        if (app.documents.length === 0) return _ftJson({ ok: false, reason: "no-doc" });
        if (!fontpsname) return _ftJson({ ok: false, reason: "no-font" });

        var doc = app.activeDocument;
        var layer = _ftFindLayerById(doc.layers, layerId);

        if (!layer) return _ftJson({ ok: false, reason: "no-layer" });
        if (layer.kind != LayerKind.TEXT) return _ftJson({ ok: false, reason: "not-text" });

        try {
            _ftApplyFontToTextLayer(layer, fontpsname);
        } catch (eF1) {
            try {
                if (app && typeof app.refreshFonts == "function") {
                    _ftInvalidatePsFontCache();
                    app.refreshFonts();
                }
                _ftApplyFontToTextLayer(layer, fontpsname);
            } catch (eF2) {
                throw eF1;
            }
        }
        return _ftJson({ ok: true });
    }
    catch (e) {
        return _ftJson({ ok: false, reason: "error", message: e });
    }
}

// 只替换文字图层里命中的字体区间（保留同一图层其它字体 / 混合样式）；返回是否改动
function _ftReplaceLayerFontRangesAm(layer, fontMap) {
    var ref = new ActionReference();
    ref.putIdentifier(charIDToTypeID("Lyr "), layer.id);
    var tk = _ftCopyAmDesc(executeActionGet(ref).getObjectValue(stringIDToTypeID("textKey")));
    var ranges = tk.getList(stringIDToTypeID("textStyleRange"));
    var nl = new ActionList();
    var changed = false;
    for (var i = 0; i < ranges.count; i++) {
        var r = _ftCopyAmDesc(ranges.getObjectValue(i));
        var st = _ftCopyAmDesc(r.getObjectValue(stringIDToTypeID("textStyle")));
        var fps = "";
        try { fps = String(st.getString(stringIDToTypeID("fontPostScriptName")) || ""); } catch (e0) { fps = ""; }
        var to = fps ? fontMap[fps.toLowerCase()] : "";
        if (to) {
            st.putString(stringIDToTypeID("fontPostScriptName"), to);
            r.putObject(stringIDToTypeID("textStyle"), stringIDToTypeID("textStyle"), st);
            changed = true;
        }
        nl.putObject(stringIDToTypeID("textStyleRange"), r);
    }
    if (!changed) return false;
    tk.putList(stringIDToTypeID("textStyleRange"), nl);
    var d = new ActionDescriptor();
    d.putReference(charIDToTypeID("null"), ref);
    d.putObject(charIDToTypeID("T   "), charIDToTypeID("TxLr"), tk);
    executeAction(charIDToTypeID("setd"), d, DialogModes.NO);
    return true;
}

// 缺失字体一键替换：mappingJson = [{"from":"MissingPS","to":"AvailablePS"}]。
// 优先精确替换命中的文字样式区间；失败或回读仍有残留时对该图层整体应用替换字体。
function ps_replaceMissingFonts(mappingJson) {
    var res = { ok: false, reason: "", message: "", replaced: 0, matched: 0, failed: [] };
    try {
        if (app.documents.length === 0) { res.reason = "no-doc"; return _ftStringify(res); }
        var list = [];
        try { list = JSON.parse(String(mappingJson || "[]")); } catch (eP) { list = null; }
        if (!list) {
            try { list = eval("(" + String(mappingJson || "[]") + ")"); } catch (eP2) { list = []; }
        }
        if (!list || !list.length) { res.reason = "no-mapping"; return _ftStringify(res); }
        var map = {}, mapKeys = [];
        for (var i = 0; i < list.length; i++) {
            var from = String((list[i] || {}).from || "");
            var to = String((list[i] || {}).to || "");
            if (!from || !to) continue;
            if (!_ftFontAvailableInPs(to, true)) {
                res.failed.push({ font: to, error: "font-not-available" });
                continue;
            }
            var fk = from.toLowerCase();
            if (!map[fk]) mapKeys.push(fk);
            map[fk] = to;
        }
        if (!mapKeys.length) { res.reason = "no-available-font"; return _ftStringify(res); }
        var doc = app.activeDocument;
        var matched = 0, replaced = 0;
        _ftWalkAllLayers(doc.layers, function (ly) {
            var isText = false;
            try { isText = (ly.kind === LayerKind.TEXT); } catch (eT) { isText = false; }
            if (!isText) return;
            var before = [];
            try { before = _ftTextLayerInfo(ly).fonts || []; } catch (eI) { before = []; }
            var hitKeys = [];
            for (var b = 0; b < before.length; b++) {
                var bk = String(before[b] || "").toLowerCase();
                if (!map[bk]) continue;
                var seenKey = false;
                for (var hk = 0; hk < hitKeys.length; hk++) if (hitKeys[hk] === bk) { seenKey = true; break; }
                if (!seenKey) hitKeys.push(bk);
            }
            if (!hitKeys.length) return;
            matched++;
            var ok = false;
            try { ok = _ftReplaceLayerFontRangesAm(ly, map); } catch (eAm) { ok = false; }
            // 回读确认命中的旧字体已不存在
            var after = [];
            try { after = _ftTextLayerInfo(ly).fonts || []; } catch (eI2) { after = []; }
            var stillOld = false;
            for (var a = 0; a < after.length; a++) {
                if (map[String(after[a] || "").toLowerCase()]) { stillOld = true; break; }
            }
            if (!ok || stillOld) {
                var target = map[hitKeys[0]];
                try {
                    _ftApplyFontToTextLayer(ly, target);
                    ok = true;
                } catch (eWhole) { ok = false; }
            }
            if (ok) replaced++;
            else res.failed.push({ id: Number(ly.id), name: String(ly.name || ""), error: "apply-failed" });
        });
        res.ok = true;
        res.matched = matched;
        res.replaced = replaced;
        res.reason = matched ? "" : "not-found";
    } catch (e) {
        res.ok = false;
        res.reason = "error";
        res.message = String(e);
    }
    return _ftStringify(res);
}

// ============ 选区 OCR：释放背景图层 / 无损复制选区 / 在选区内生成文字图层 ============
function _ftOcrErrMsg(e) {
    try { if (e && e.message) return String(e.message); } catch (e1) { }
    try { return String(e); } catch (e2) { }
    return "";
}

// 当前活动图层是背景图层（Background）时，先把它释放为普通图层（Layer 0）。
// 背景图层默认锁定，释放后再进行选区拷贝与生成文字图层，避免锁定层导致的操作失败。
function _ftOcrReleaseBackground(doc) {
    var released = false;
    try {
        if (!doc) return false;
        var layer = doc.activeLayer;
        if (!layer) return false;
        var isBg = false;
        try { isBg = !!layer.isBackgroundLayer; } catch (e0) { isBg = false; }
        if (!isBg) return false;

        // 优先用脚本属性直接把 Background 转为普通图层
        try { layer.isBackgroundLayer = false; } catch (e1) { }
        try { layer.allLocked = false; } catch (e2) { }

        // 兜底：个别版本属性赋值不生效时，用 Action Manager 去掉 background 标记
        try {
            var stillBg = false;
            try { stillBg = !!layer.isBackgroundLayer; } catch (e3) { stillBg = false; }
            if (stillBg) {
                var d = new ActionDescriptor();
                var r = new ActionReference();
                r.putEnumerated(charIDToTypeID("Lyr "), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
                d.putReference(charIDToTypeID("null"), r);
                var d2 = new ActionDescriptor();
                d2.putBoolean(stringIDToTypeID("background"), false);
                d.putObject(charIDToTypeID("T   "), charIDToTypeID("Lyr "), d2);
                executeAction(charIDToTypeID("setd"), d, DialogModes.NO);
            }
        } catch (eAM) { }
        released = true;
    } catch (e) { }
    return released;
}

// 开始识别前的选区检查：只判断有没有文档 / 选区，不拷贝、不修改文档。
// 返回：{ok, reason, message, width, height, resolution, bounds}
// reason: no-doc / no-selection / too-small / error
function ps_ocrCheckSelection() {
    var res = {
        ok: false, reason: "", message: "",
        width: 0, height: 0, resolution: 72, bounds: []
    };
    try {
        if (app.documents.length === 0) {
            res.reason = "no-doc";
            return _ftStringify(res);
        }
        var doc = app.activeDocument;
        try { res.resolution = Number(doc.resolution) || 72; } catch (eRes) { res.resolution = 72; }

        var hasSel = false;
        try {
            var sb = doc.selection.bounds;
            if (sb && sb.length >= 4) hasSel = true;
        } catch (eSel) { hasSel = false; }
        if (!hasSel) {
            try {
                var selRef = new ActionReference();
                selRef.putProperty(stringIDToTypeID("property"), stringIDToTypeID("selection"));
                selRef.putEnumerated(charIDToTypeID("Dcmn"), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
                var selDesc = executeActionGet(selRef);
                hasSel = selDesc.hasKey(stringIDToTypeID("selection"));
            } catch (eSel2) { hasSel = false; }
        }
        if (!hasSel) {
            res.reason = "no-selection";
            return _ftStringify(res);
        }

        var b = doc.selection.bounds;
        var x1 = Math.round(Number(b[0].as("px")));
        var y1 = Math.round(Number(b[1].as("px")));
        var x2 = Math.round(Number(b[2].as("px")));
        var y2 = Math.round(Number(b[3].as("px")));
        var docW = 0, docH = 0;
        try { docW = Math.round(Number(doc.width.as("px"))); } catch (eW) { docW = 0; }
        try { docH = Math.round(Number(doc.height.as("px"))); } catch (eH) { docH = 0; }
        if (docW > 0) { if (x1 < 0) x1 = 0; if (x2 > docW) x2 = docW; }
        if (docH > 0) { if (y1 < 0) y1 = 0; if (y2 > docH) y2 = docH; }
        if (x2 <= x1 || y2 <= y1) {
            res.reason = "too-small";
            return _ftStringify(res);
        }
        res.ok = true;
        res.bounds = [x1, y1, x2, y2];
        res.width = x2 - x1;
        res.height = y2 - y1;
    } catch (e) {
        res.ok = false;
        res.reason = res.reason || "error";
        res.message = _ftOcrErrMsg(e);
    }
    return _ftStringify(res);
}

// 返回：{ok, reason, message, width, height, resolution, bounds, releasedBackground,
//        copyBounds, copyWidth, copyHeight, pad:[L,T,R,B], origin:[L,T], origSize:[W,H]}
// reason: no-doc / no-selection / too-small / copy-failed / error
function ps_copySelectionToClipboard() {
    var res = {
        ok: false, reason: "", message: "",
        width: 0, height: 0, resolution: 72,
        bounds: [], releasedBackground: false
    };
    try {
        if (app.documents.length === 0) {
            res.reason = "no-doc";
            return _ftStringify(res);
        }
        var doc = app.activeDocument;
        try { res.resolution = Number(doc.resolution) || 72; } catch (eRes) { res.resolution = 72; }

        // 1) 检查有没有选区：没有选区时 selection.bounds 会抛错，再用 Action Manager 兜底确认
        var hasSel = false;
        try {
            var sb = doc.selection.bounds;
            if (sb && sb.length >= 4) hasSel = true;
        } catch (eSel) { hasSel = false; }
        if (!hasSel) {
            try {
                var selRef = new ActionReference();
                selRef.putProperty(stringIDToTypeID("property"), stringIDToTypeID("selection"));
                selRef.putEnumerated(charIDToTypeID("Dcmn"), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
                var selDesc = executeActionGet(selRef);
                hasSel = selDesc.hasKey(stringIDToTypeID("selection"));
            } catch (eSel2) { hasSel = false; }
        }
        if (!hasSel) {
            res.reason = "no-selection";
            return _ftStringify(res);
        }

        // 2) 如果当前在背景图层上，先释放背景图层，再做选区处理
        res.releasedBackground = _ftOcrReleaseBackground(doc);

        // 3) 选区边界换算为像素，并夹在画布范围内（选区本身保留在 PS 里，不取消选区）
        var b = doc.selection.bounds;
        var x1 = Math.round(Number(b[0].as("px")));
        var y1 = Math.round(Number(b[1].as("px")));
        var x2 = Math.round(Number(b[2].as("px")));
        var y2 = Math.round(Number(b[3].as("px")));
        var docW = 0, docH = 0;
        try { docW = Math.round(Number(doc.width.as("px"))); } catch (eW) { docW = 0; }
        try { docH = Math.round(Number(doc.height.as("px"))); } catch (eH) { docH = 0; }
        if (docW > 0) { if (x1 < 0) x1 = 0; if (x2 > docW) x2 = docW; }
        if (docH > 0) { if (y1 < 0) y1 = 0; if (y2 > docH) y2 = docH; }
        if (x2 <= x1 || y2 <= y1) {
            res.reason = "too-small";
            return _ftStringify(res);
        }
        res.bounds = [x1, y1, x2, y2];
        res.width = x2 - x1;
        res.height = y2 - y1;

        // 4) 外扩真实像素：选区贴得太紧时，检测器缺少上下文会漏行/切短；
        //    四周各补一小圈文档里的真实像素（约短边 10%，8~32px），复制后恢复原选区。
        var origW = x2 - x1, origH = y2 - y1;
        var padBase = Math.round(Math.min(origW, origH) * 0.10);
        if (padBase < 8) padBase = 8;
        if (padBase > 32) padBase = 32;
        var padL = Math.min(padBase, Math.max(0, x1));
        var padT = Math.min(padBase, Math.max(0, y1));
        var padR = Math.min(padBase, docW > 0 ? Math.max(0, docW - x2) : padBase);
        var padB = Math.min(padBase, docH > 0 ? Math.max(0, docH - y2) : padBase);
        var hasPad = (padL > 0 || padT > 0 || padR > 0 || padB > 0);
        res.origSize = [origW, origH];
        res.pad = [padL, padT, padR, padB];
        res.origin = [padL, padT];
        res.copyBounds = [x1 - padL, y1 - padT, x2 + padR, y2 + padB];
        res.copyWidth = res.copyBounds[2] - res.copyBounds[0];
        res.copyHeight = res.copyBounds[3] - res.copyBounds[1];
        if (hasPad) {
            try {
                doc.selection.select([[x1 - padL, y1 - padT], [x2 + padR, y1 - padT], [x2 + padR, y2 + padB], [x1 - padL, y2 + padB]], SelectionType.REPLACE, 0, false);
            } catch (eSelExp) {
                hasPad = false;
                res.pad = [0, 0, 0, 0];
                res.origin = [0, 0];
                res.copyBounds = [x1, y1, x2, y2];
                res.copyWidth = origW;
                res.copyHeight = origH;
            }
        }

        // 5) 合并拷贝（可见图层的合成结果）到剪贴板；剪贴板偶尔被占用时自动重试
        // 复制前临时隐藏 OCR 选区框图层，避免把框线一起拷进剪贴板
        var copied = false;
        var lastErr = "";
        try {
            for (var attempt = 0; attempt < 4 && !copied; attempt++) {
                try {
                    doc.selection.copy(true);
                    copied = true;
                } catch (eCopy) {
                    lastErr = _ftOcrErrMsg(eCopy);
                    try { $.sleep(120); } catch (eSleep) { }
                }
            }
            // 个别情况下合并拷贝不可用：退回当前图层的普通拷贝
            if (!copied) {
                try {
                    doc.selection.copy();
                    copied = true;
                } catch (eCopy2) {
                    lastErr = _ftOcrErrMsg(eCopy2);
                }
            }
        } finally {
            // 复制完恢复用户原来的选区
            if (hasPad) {
                try { doc.selection.select([[x1, y1], [x2, y1], [x2, y2], [x1, y2]], SelectionType.REPLACE, 0, false); } catch (eSelRestore) { }
            }
        }
        if (!copied) {
            res.reason = "copy-failed";
            res.message = lastErr;
            return _ftStringify(res);
        }
        res.ok = true;
    }
    catch (e) {
        res.ok = false;
        res.reason = res.reason || "error";
        res.message = _ftOcrErrMsg(e);
    }
    return _ftStringify(res);
}

function _ftOcrFindLayerById(container, id) {
    if (!container || !container.layers) return null;
    var target = Number(id);
    if (!(target > 0)) return null;
    for (var i = 0; i < container.layers.length; i++) {
        var l = container.layers[i];
        try { if (Number(l.id) === target) return l; } catch (eId) { }
        try {
            if (l.typename === "LayerSet") {
                var found = _ftOcrFindLayerById(l, id);
                if (found) return found;
            }
        } catch (eSet) { }
    }
    return null;
}

function _ftOcrFindOrCreateGroup(doc) {
    var name = "OCR 生成文字";
    try {
        for (var i = 0; i < doc.layerSets.length; i++) {
            try {
                if (String(doc.layerSets[i].name) === name) return doc.layerSets[i];
            } catch (eN) { }
        }
    } catch (eL) { }
    var g = doc.layerSets.add();
    g.name = name;
    return g;
}

// 设置图层颜色标记（图层面板里的颜色标签），用文件夹的橙黄色
function _ftOcrSetLayerColor(layer, colorName) {
    if (!layer) return;
    try {
        var d = new ActionDescriptor();
        var r = new ActionReference();
        r.putIdentifier(charIDToTypeID("Lyr "), layer.id);
        d.putReference(charIDToTypeID("null"), r);
        var d2 = new ActionDescriptor();
        d2.putEnumerated(stringIDToTypeID("color"), stringIDToTypeID("color"), stringIDToTypeID(colorName));
        d.putObject(charIDToTypeID("T   "), charIDToTypeID("Lyr "), d2);
        executeAction(charIDToTypeID("setd"), d, DialogModes.NO);
        return;
    } catch (e1) { }
    try {
        var d3 = new ActionDescriptor();
        var r3 = new ActionReference();
        r3.putIdentifier(charIDToTypeID("Lyr "), layer.id);
        d3.putReference(charIDToTypeID("null"), r3);
        var d4 = new ActionDescriptor();
        d4.putEnumerated(charIDToTypeID("Clr "), charIDToTypeID("Clr "), stringIDToTypeID(colorName));
        d3.putObject(charIDToTypeID("T   "), charIDToTypeID("Lyr "), d4);
        executeAction(charIDToTypeID("setd"), d3, DialogModes.NO);
    } catch (e2) { }
}

function _ftOcrCharWidth(ch, fpx) {
    var code = ch.charCodeAt(0);
    if (code > 0x2E7F) return fpx * 1.0;          // 中日韩全角字符
    if (ch === " ") return fpx * 0.34;
    if (code >= 48 && code <= 57) return fpx * 0.56;
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) return fpx * 0.58;
    if (code >= 33 && code <= 126) return fpx * 0.46;
    return fpx * 0.6;
}

function _ftOcrWrapHorizontal(text, maxWidth, fpx) {
    if (!(maxWidth > 0)) return text;
    // 避头尾：行首不能出现收尾标点，行尾不能出现开头标点
    var closing = "，。！？、；：,.!?;:」』）】》〉…—～%";
    var opening = "「『（【《〈“‘([{";
    var lines = [];
    var cur = "";
    var curW = 0;
    for (var i = 0; i < text.length; i++) {
        var ch = text.charAt(i);
        if (ch === " " && cur === "") continue;   // 行首不留空格
        var cw = _ftOcrCharWidth(ch, fpx);
        var isClosing = closing.indexOf(ch) >= 0;
        if (cur.length > 0 && curW + cw > maxWidth * 1.01 && !isClosing) {
            // 若行尾是开引号 / 开括号，把它挪到下一行开头
            var carry = "";
            while (cur.length > 1 && opening.indexOf(cur.charAt(cur.length - 1)) >= 0) {
                carry = cur.charAt(cur.length - 1) + carry;
                cur = cur.substring(0, cur.length - 1);
            }
            lines.push(cur.replace(/\s+$/g, ""));
            cur = carry + ch;
            curW = 0;
            for (var ci = 0; ci < cur.length; ci++) curW += _ftOcrCharWidth(cur.charAt(ci), fpx);
            continue;
        }
        cur += ch;
        curW += cw;
    }
    if (cur.length > 0 || !lines.length) lines.push(cur);
    return lines.join("\r");
}

function _ftOcrWrapVertical(text, maxHeight, fpx) {
    var maxChars = 1;
    if (maxHeight > 0 && fpx > 0) maxChars = Math.max(1, Math.floor(maxHeight / (fpx * 1.02)));
    // 避头尾：标点必须跟在前一个字后面，不能单独跑到下一列开头
    var closing = "，。！？、；：,.!?;:」』）】》〉…—～%";
    var opening = "「『（【《〈“‘([{";
    var cols = [];
    var cur = "";
    for (var i = 0; i < text.length; i++) {
        var ch = text.charAt(i);
        if (cur.length >= maxChars && closing.indexOf(ch) < 0) {
            var carry = "";
            while (cur.length > 1 && opening.indexOf(cur.charAt(cur.length - 1)) >= 0) {
                carry = cur.charAt(cur.length - 1) + carry;
                cur = cur.substring(0, cur.length - 1);
            }
            cols.push(cur);
            cur = carry + ch;
            continue;
        }
        cur += ch;
    }
    if (cur.length > 0 || !cols.length) cols.push(cur);
    return cols.join("\r");
}

// 按原稿折行排版：一段话原来有几行（如 3 行）就保留几行，每行超宽时再在行内折行
function _ftOcrWrapPreservedLines(lineTexts, bw, bh, fpx, vertical) {
    if (!lineTexts || !lineTexts.length) return "";
    var out = [];
    for (var i = 0; i < lineTexts.length; i++) {
        var s = String(lineTexts[i] === undefined || lineTexts[i] === null ? "" : lineTexts[i]);
        s = s.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n/g, "");
        s = s.replace(/^\s+|\s+$/g, "");
        if (!s) continue;
        out.push(vertical ? _ftOcrWrapVertical(s, bh, fpx) : _ftOcrWrapHorizontal(s, bw, fpx));
    }
    return out.join("\r");
}

function _ftOcrWrapText(text, bw, bh, fpx, vertical, lineTexts) {
    if (lineTexts && lineTexts.length) {
        var preserved = _ftOcrWrapPreservedLines(lineTexts, bw, bh, fpx, vertical);
        if (preserved) return preserved;
    }
    var s = String(text === undefined || text === null ? "" : text);
    s = s.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    var segs = s.split("\n");
    var out = [];
    for (var i = 0; i < segs.length; i++) {
        var seg = segs[i];
        if (seg === "" && segs.length > 1) continue;
        out.push(vertical ? _ftOcrWrapVertical(seg, bh, fpx) : _ftOcrWrapHorizontal(seg, bw, fpx));
    }
    return out.join("\r");
}

function _ftOcrBoundsPx(layer) {
    var b = layer.bounds;
    return [b[0].as("px"), b[1].as("px"), b[2].as("px"), b[3].as("px")];
}

// 多段文字图层在选区内排版：
// - 四边到选区边框的距离 = 字间距的一半；字间距（相邻图层间隙）G => 四边边距 G/2；
// - 统一求解放大比例 s 与 G：排版方向（横排按宽、竖排按高）F0*s + G = flowSel；
//   排列方向（横排按高、竖排按宽）n*inkSum? 对多层为 stackSum*s + n*G = stackSel。
// items: [{ layer, vertical, boxCx, boxCy }]；横排上→下排列，竖排右→左排列。
// 只有所有图层方向一致时才调整；任一图层超出选区（如多次选区追加）时不调整，保持原位置。
function _ftOcrDistributeLayers(items, selX, selY, selX2, selY2) {
    if (!items || items.length < 2) return false;
    var selW = Math.max(1, selX2 - selX);
    var selH = Math.max(1, selY2 - selY);
    var allVert = true, allHorz = true;
    for (var i = 0; i < items.length; i++) {
        if (items[i].vertical) allHorz = false;
        else allVert = false;
    }
    if (!allVert && !allHorz) return false;

    var list = items.slice(0);
    list.sort(function (a, b) {
        if (allVert) {
            // 竖排：按从右到左的列顺序排列
            if (Math.abs(b.boxCx - a.boxCx) > 0.5) return b.boxCx - a.boxCx;
            return a.boxCy - b.boxCy;
        }
        // 横排：按从上到下的行顺序排列
        if (Math.abs(a.boxCy - b.boxCy) > 0.5) return a.boxCy - b.boxCy;
        return a.boxCx - b.boxCx;
    });

    var info = [];
    var maxW = 0, maxH = 0, totalW = 0, totalH = 0;
    for (var k = 0; k < list.length; k++) {
        var lyr = list[k].layer;
        var lb = _ftOcrBoundsPx(lyr);
        var w = Math.max(0, lb[2] - lb[0]);
        var h = Math.max(0, lb[3] - lb[1]);
        info.push({ layer: lyr, w: w, h: h, cx: (lb[0] + lb[2]) / 2, cy: (lb[1] + lb[3]) / 2 });
        if (w > maxW) maxW = w;
        if (h > maxH) maxH = h;
        totalW += w;
        totalH += h;
    }
    var n = info.length;
    var flowSel = allVert ? selH : selW;     // 排版方向（竖排高度 / 横排宽度）
    var stackSel = allVert ? selW : selH;    // 排列方向（竖排宽度 / 横排高度）
    var flowMax = allVert ? maxH : maxW;
    var stackSum = allVert ? totalW : totalH;
    if (!(flowMax > 0.01) || !(stackSum > 0.01)) return false;

    // 联立：flowMax*s + G = flowSel；stackSum*s + n*G = stackSel（含两侧 G/2 边距）
    // 解得：s = (stackSel - n*flowSel) / (stackSum - n*flowMax)
    var minGap = Math.max(0.5, Math.min(2, flowSel * 0.005));
    var scale = 1, gap = 0, solved = false;
    var denom = stackSum - n * flowMax;
    // 若排版方向与排列方向尺寸比例相同（denom≈0），联立无解，走温和放大回退
    if (Math.abs(denom) > 0.001) {
        var sc = (stackSel - n * flowSel) / denom;
        if (sc > 0.05 && sc < 50) {
            var g = flowSel - flowMax * sc;
            if (g > 0.05) {
                scale = sc;
                gap = g;
                solved = true;
            }
        }
    }
    if (!solved) {
        // 回退：先尽量沿排版方向放大，再把剩余空间在排列方向按「边距 = 间距/2」分配
        var marginFlow = Math.max(1, Math.min(10, flowSel * 0.012));
        scale = (flowSel - marginFlow * 2) / flowMax;
        if (scale > 0.05 && scale < 50) {
            var stackAfter = stackSum * scale;
            if (stackAfter > stackSel - n * minGap) {
                scale = Math.max(0.05, (stackSel - n * minGap) / stackSum);
            }
            gap = flowSel - flowMax * scale;
            if (gap < minGap) {
                scale = Math.max(0.05, (flowSel - minGap) / flowMax);
                gap = flowSel - flowMax * scale;
            }
        } else {
            scale = 1;
            gap = (stackSel - stackSum) / n;
        }
    }
    if (!(scale > 0.05) || scale > 50) return false;
    if (!(gap > 0.05)) gap = minGap;

    // 按统一比例绕各自中心缩放，再把每段沿排版方向对齐到选区中心
    var flowCenter = allVert ? (selY + selH / 2) : (selX + selW / 2);
    var doScale = Math.abs(scale - 1) > 0.005;
    for (var si = 0; si < n; si++) {
        var it = info[si];
        if (doScale) {
            try { it.layer.resize(scale * 100, scale * 100, AnchorPosition.TOPLEFT); } catch (eResize) { }
        }
        var nb = _ftOcrBoundsPx(it.layer);
        it.w = Math.max(0, nb[2] - nb[0]);
        it.h = Math.max(0, nb[3] - nb[1]);
        it.cx = (nb[0] + nb[2]) / 2;
        it.cy = (nb[1] + nb[3]) / 2;
        if (allVert) {
            var dyFlow = flowCenter - it.cy;
            if (Math.abs(dyFlow) > 0.01) {
                try { it.layer.translate(UnitValue(0, "px"), UnitValue(dyFlow, "px")); } catch (eFlowY) { }
                it.cy = flowCenter;
            }
        } else {
            var dxFlow = flowCenter - it.cx;
            if (Math.abs(dxFlow) > 0.01) {
                try { it.layer.translate(UnitValue(dxFlow, "px"), UnitValue(0, "px")); } catch (eFlowX) { }
                it.cx = flowCenter;
            }
        }
    }

    // 用缩放后的实际尺寸重新算排列方向间距：stackSel = sum + (n-1)*gap + 2*(gap/2) = sum + n*gap
    var total = 0;
    for (var ti = 0; ti < n; ti++) total += allVert ? info[ti].w : info[ti].h;
    var gapActual = (stackSel - total) / n;
    if (!(gapActual > 0)) gapActual = Math.max(0, gapActual);

    if (allVert) {
        var cursorR = selX2 - gapActual / 2;
        for (var wi = 0; wi < n; wi++) {
            var itw = info[wi];
            var targetCx = cursorR - itw.w / 2;
            var dx = targetCx - itw.cx;
            if (Math.abs(dx) > 0.01) {
                try { itw.layer.translate(UnitValue(dx, "px"), UnitValue(0, "px")); } catch (eTrW) { }
            }
            cursorR -= itw.w + gapActual;
        }
        return true;
    }

    var cursorT = selY + gapActual / 2;
    for (var hi = 0; hi < n; hi++) {
        var ith = info[hi];
        var targetCy = cursorT + ith.h / 2;
        var dy = targetCy - ith.cy;
        if (Math.abs(dy) > 0.01) {
            try { ith.layer.translate(UnitValue(0, "px"), UnitValue(dy, "px")); } catch (eTrH) { }
        }
        cursorT += ith.h + gapActual;
    }
    return true;
}

// 单个文字图层内含多行/多列（OCR 把整段合成一个图层）时的排版：
// 选区宽高 + 文档 PPI + 该段的分段数（行数/列数）决定字号与行距：
//   * 先以参考字号实测当前字体/文字的真实度量（排版方向长度、排列方向外沿墨迹、leading 响应斜率）；
//   * 按「文字块四边到选区边框距离相等 = m」联立求解：m = MARGIN_RATIO × 字号，
//     排版方向总长 + 2m = 选区高/宽，排列方向总长（含列距/行距）+ 2m = 选区宽/高；
//   * 列间距/行间距限制在 [MIN_GAP_RATIO, MAX_GAP_RATIO] × 字号 的视觉合适范围；
//     选区比例过于极端时优先保证完整落在选区内并在选区内居中；
//   * 字号按文档 PPI 换算成 pt 直接设置 ti.size（不做 layer.resize 缩放），
//     再用实测 bounds 迭代微调字号与 leading，最后居中到选区；
//     若仍超出选区，只缩小字号/行距（不会留下自由变换缩放残留）。
function _ftOcrLayoutSingleMultilineLayer(layer, ti, nLines, vert, selX, selY, selX2, selY2, resUnit, refPx) {
    if (!layer || !ti) return false;
    nLines = Math.round(Number(nLines)) || 0;
    if (nLines < 1) return false;
    var ppi = Number(resUnit) || 72;
    if (!(ppi > 0)) ppi = 72;
    var selW = Math.max(1, selX2 - selX);
    var selH = Math.max(1, selY2 - selY);
    var flowSel = vert ? selH : selW;    // 排版方向：竖排高度 / 横排宽度
    var stackSel = vert ? selW : selH;   // 排列方向：竖排宽度 / 横排高度
    var MARGIN_RATIO = 0.12;   // 四边边距 = 0.12 × 字号（保证上下左右留白一致）
    var MIN_GAP_RATIO = 0.12;  // 最小可视列间距/行间距（× 字号）
    var MAX_GAP_RATIO = 0.50;  // 最大可视列间距/行间距（× 字号）
    var MEASURE_PX = 100;      // 测量用参考字号（px）

    var prevAuto = null, prevLead = null;
    try { prevAuto = ti.useAutoLeading; } catch (ePA) { }
    try { prevLead = ti.leading; } catch (ePL) { }
    function restoreLead() {
        try {
            if (prevAuto === true) ti.useAutoLeading = true;
            else if (prevAuto === false) {
                try { ti.useAutoLeading = false; } catch (eRA1) { }
                if (prevLead !== null && prevLead !== undefined) ti.leading = prevLead;
            }
        } catch (eRestore) { }
    }
    function setSizePx(px) {
        if (!(px > 0)) return false;
        var pt = px * 72.0 / ppi;
        try { ti.size = UnitValue(pt, "pt"); } catch (eSz1) {
            try { ti.size = pt; } catch (eSz2) { return false; }
        }
        return true;
    }
    function setLeadPx(px) {
        if (!(px > 0)) px = 0.01;
        try { ti.useAutoLeading = false; } catch (eAL) {
            try { ti.autoLeading = false; } catch (eAL2) { }
        }
        var pt = px * 72.0 / ppi;
        try { ti.leading = UnitValue(pt, "pt"); } catch (eLd) {
            try { ti.leading = pt; } catch (eLd2) { return false; }
        }
        return true;
    }
    function flowOf(b) { return vert ? (b[3] - b[1]) : (b[2] - b[0]); }
    function stackOf(b) { return vert ? (b[2] - b[0]) : (b[3] - b[1]); }

    // 1) 以参考字号实测当前文字（按当前分段/内容）的真实度量
    if (!setSizePx(MEASURE_PX)) { restoreLead(); return false; }
    var F = 0, A = 0, slope = 0;
    if (nLines >= 2) {
        var L1 = MEASURE_PX * 0.8, L2 = MEASURE_PX * 1.8;
        if (!setLeadPx(L1)) { restoreLead(); return false; }
        var b1 = _ftOcrBoundsPx(layer);
        if (!setLeadPx(L2)) { restoreLead(); return false; }
        var b2 = _ftOcrBoundsPx(layer);
        var s1 = stackOf(b1), s2 = stackOf(b2);
        slope = (s2 - s1) / (L2 - L1);   // 每 px leading 对应的排列方向尺寸变化
        if (!(slope > 0.05)) { restoreLead(); return false; }
        var outerInk = s1 - slope * L1;   // 首尾两列/行外沿墨迹厚度（参考字号下，px）
        var flowPx = Math.max(flowOf(b1), flowOf(b2));
        F = flowPx / MEASURE_PX;          // 排版方向长度 / 字号
        A = outerInk / MEASURE_PX;        // 单列/行墨迹厚度 / 字号（近似）
    } else {
        if (!setLeadPx(MEASURE_PX * 1.2)) { restoreLead(); return false; }
        var b0 = _ftOcrBoundsPx(layer);
        F = flowOf(b0) / MEASURE_PX;
        A = stackOf(b0) / MEASURE_PX;
    }
    if (!(F > 0.05) || !(A > 0.005)) { restoreLead(); return false; }

    // 2) 根据选区宽高与分段数求字号、行距初值（px；设置时再按 PPI 换算 pt）
    var s = 0, lam = 0; // s: 字号px；lam: leading / 字号（像素比）
    var mode = "equal";
    if (nLines >= 2) {
        var sFlow = flowSel / (F + 2 * MARGIN_RATIO);
        var mFlow = MARGIN_RATIO * sFlow;
        var availStack = stackSel - 2 * mFlow - A * sFlow;
        var L0 = availStack / slope;
        var gapRatio0 = (L0 - A * sFlow) / sFlow;
        if (L0 > 0 && gapRatio0 >= MIN_GAP_RATIO && gapRatio0 <= MAX_GAP_RATIO) {
            // 常见情况：选区和文字比例匹配 → 四边边距完全相等，列距/行距落在合适范围
            s = sFlow;
            lam = L0 / s;
            mode = "equal";
        } else if (gapRatio0 > MAX_GAP_RATIO) {
            // 选区相对过宽：限制最大间距，左右居中（上下边距保持 MARGIN_RATIO）
            s = sFlow;
            lam = A + MAX_GAP_RATIO;
            mode = "maxgap";
        } else {
            // 选区相对过窄：按宽度限制字号并使用最小间距，上下居中
            lam = A + MIN_GAP_RATIO;
            s = stackSel / (A + slope * lam + 2 * MARGIN_RATIO);
            var maxByFlow = flowSel / (F + 2 * MARGIN_RATIO);
            if (s > maxByFlow) s = maxByFlow;
            mode = "mingap";
        }
    } else {
        // 单行/单列：没有行距可调，按两个方向分别受限取较小字号
        var sFlow1 = flowSel / (F + 2 * MARGIN_RATIO);
        var sStack1 = stackSel / (A + 2 * MARGIN_RATIO);
        s = Math.min(sFlow1, sStack1);
        lam = 0;
        mode = "single";
    }
    if (!(s > 0.5)) { restoreLead(); return false; }
    if (s < 1) s = 1;
    if (s > 2000) s = 2000;

    // 3) 先按初值应用，再用实测 bounds 迭代微调（消除字形取整误差）
    var curS = s, curLam = lam;
    for (var it = 0; it < 3; it++) {
        if (!setSizePx(curS)) { restoreLead(); return false; }
        if (nLines >= 2) {
            if (!setLeadPx(curLam * curS)) { restoreLead(); return false; }
        }
        var b = _ftOcrBoundsPx(layer);
        var actFlow = flowOf(b);
        var actStack = stackOf(b);
        if (!(actFlow > 0.01) || !(actStack > 0.01)) break;
        var nextS = curS;
        var nextLam = curLam;
        if (mode === "equal") {
            nextS = curS * flowSel / (actFlow + 2 * MARGIN_RATIO * curS);
            var wantStack = stackSel - 2 * MARGIN_RATIO * nextS;
            var curL = curLam * curS;
            var nextL = curL + (wantStack - actStack - A * (nextS - curS)) / slope;
            if (nextL < 0.1 * nextS) nextL = 0.1 * nextS;
            nextLam = nextL / nextS;
        } else if (mode === "maxgap") {
            nextS = curS * flowSel / (actFlow + 2 * MARGIN_RATIO * curS);
        } else if (mode === "mingap") {
            var byStack = curS * stackSel / (actStack + 2 * MARGIN_RATIO * curS);
            var byFlow = curS * flowSel / (actFlow + 2 * MARGIN_RATIO * curS);
            nextS = Math.min(byStack, byFlow);
        } else {
            var byFlowS = curS * flowSel / (actFlow + 2 * MARGIN_RATIO * curS);
            var byStackS = curS * stackSel / (actStack + 2 * MARGIN_RATIO * curS);
            nextS = Math.min(byFlowS, byStackS);
        }
        if (!(nextS > 0.1)) break;
        if (nextS < 0.5) nextS = 0.5;
        if (nextS > 2000) nextS = 2000;
        if (Math.abs(nextS - curS) < 0.02 && Math.abs(nextLam - curLam) < 0.0005) {
            curS = nextS; curLam = nextLam;
            break;
        }
        curS = nextS;
        curLam = nextLam;
    }

    // 4) 最终应用并做安全收缩：任何情况下文字 bounds 都不能超出选区
    if (!setSizePx(curS)) { restoreLead(); return false; }
    if (nLines >= 2) {
        if (!setLeadPx(curLam * curS)) { restoreLead(); return false; }
    }
    var fb = _ftOcrBoundsPx(layer);
    var fw = Math.max(0.01, fb[2] - fb[0]);
    var fh = Math.max(0.01, fb[3] - fb[1]);
    if (fw > selW - 0.5 || fh > selH - 0.5) {
        var shrinkW = (selW - 0.5) / fw;
        var shrinkH = (selH - 0.5) / fh;
        var shrink = Math.min(shrinkW, shrinkH);
        if (!(shrink > 0.05)) shrink = 0.05;
        if (shrink < 1) {
            curS *= shrink;
            if (!setSizePx(curS)) { restoreLead(); return false; }
            if (nLines >= 2) {
                if (!setLeadPx(curLam * curS)) { restoreLead(); return false; }
            }
            fb = _ftOcrBoundsPx(layer);
        }
    }

    // 5) 居中到选区中心（四边等边距时上下左右留白一致）
    var fcx = (fb[0] + fb[2]) / 2;
    var fcy = (fb[1] + fb[3]) / 2;
    var tcx = (selX + selX2) / 2;
    var tcy = (selY + selY2) / 2;
    try { layer.translate(UnitValue(tcx - fcx, "px"), UnitValue(tcy - fcy, "px")); } catch (eTr) { }
    return true;
}

// ============ 选区 OCR：在选区原位置生成可编辑文字图层，并在图层面板中选中 ============
// payload JSON:
// { bounds:[x1,y1,x2,y2], resolution, font, selectMode:"layer"|"group",
//   lines:[{key, layerId, text, box:[x1,y1,x2,y2], vertical, fontPx}] }
// box 坐标相对于选区左上角；文字按框宽 / 框高折行并缩放，保证落在选区内的原位置。
// 已带 layerId 且图层还存在时更新原图层，否则新建；最后把图层设为当前图层（右侧图层面板中选中）。

// 竖排 OCR 文字里「～ … |」等明显有方向的标点统一上下排列：
// 半角 | 默认会被 PS 的标准垂直罗马对齐转成横躺，给这些字符段设 baselineDirection=upright（直立），
// 不改变文字内容，只改对应字符段的排版方向，保证编辑性。
// 成对的书名号 / 引号 / 括号（「」『』（）【】《》〈〉“”‘’）不在此列，保持默认竖排转换。
var FT_OCR_VERT_UPRIGHT_PUNCT = "～~〜〰…‥|｜│︱‖";

function _ftOcrIsVertUprightPunct(ch) {
    return FT_OCR_VERT_UPRIGHT_PUNCT.indexOf(ch) >= 0;
}

function _ftOcrForceVerticalPunctuation(layer) {
    if (!layer || layer.kind != LayerKind.TEXT) return;
    try {
        if (layer.textItem.direction != Direction.VERTICAL) return;
        var ref = new ActionReference();
        ref.putIdentifier(charIDToTypeID("Lyr "), layer.id);
        var tk = _ftCopyAmDesc(executeActionGet(ref).getObjectValue(stringIDToTypeID("textKey")));
        var ranges = tk.getList(stringIDToTypeID("textStyleRange"));
        var text = String(tk.getString(stringIDToTypeID("textKey")) || "");
        var nl = new ActionList();
        var changed = false;
        for (var i = 0; i < ranges.count; i++) {
            var r = _ftCopyAmDesc(ranges.getObjectValue(i));
            var from = r.getInteger(stringIDToTypeID("from"));
            var to = r.getInteger(stringIDToTypeID("to"));
            if (to <= from) { nl.putObject(stringIDToTypeID("textStyleRange"), r); continue; }
            var st = _ftCopyAmDesc(r.getObjectValue(stringIDToTypeID("textStyle")));
            var segStart = from, want = _ftOcrIsVertUprightPunct(text.charAt(from));
            for (var p = from + 1; p <= to; p++) {
                var w = (p < to) ? _ftOcrIsVertUprightPunct(text.charAt(p)) : false;
                if (w != want) {
                    var sr = _ftCopyAmDesc(r);
                    sr.putInteger(stringIDToTypeID("from"), segStart);
                    sr.putInteger(stringIDToTypeID("to"), p);
                    if (want) {
                        var sst = _ftCopyAmDesc(st);
                        sst.putEnumerated(stringIDToTypeID("baselineDirection"), stringIDToTypeID("baselineDirection"), stringIDToTypeID("upright"));
                        sr.putObject(stringIDToTypeID("textStyle"), stringIDToTypeID("textStyle"), sst);
                        changed = true;
                    }
                    nl.putObject(stringIDToTypeID("textStyleRange"), sr);
                    segStart = p;
                    want = w;
                }
            }
        }
        if (!changed) return;
        tk.putList(stringIDToTypeID("textStyleRange"), nl);
        var d = new ActionDescriptor();
        d.putReference(charIDToTypeID("null"), ref);
        d.putObject(charIDToTypeID("T   "), charIDToTypeID("TxLr"), tk);
        executeAction(charIDToTypeID("setd"), d, DialogModes.NO);
    } catch (e) { }
}

function ps_ocrGenerateTextLayers(payloadJson) {
    var res = {
        ok: false, reason: "", message: "", count: 0, created: 0, updated: 0,
        layers: [], groupName: "", releasedBackground: false, fontError: ""
    };
    try {
        if (!payloadJson) {
            res.reason = "no-payload";
            return _ftStringify(res);
        }
        var data = null;
        var rawPayload = String(payloadJson);
        try { data = JSON.parse(rawPayload); } catch (eJson1) { data = null; }
        if (!data) {
            try {
                var here = new File($.fileName).parent;
                var json2File = new File(here.fsName + "/json2.js");
                if (json2File.exists) $.evalFile(json2File);
                data = JSON.parse(rawPayload);
            } catch (eJson2) { data = null; }
        }
        if (!data) {
            try { data = eval("(" + rawPayload + ")"); } catch (eJson3) { data = null; }
        }
        data = _ftMaybeFilePayload(data);
        if (!data) {
            res.reason = "bad-json";
            res.message = "无法解析选区文字数据";
            return _ftStringify(res);
        }
        if (app.documents.length === 0) {
            res.reason = "no-doc";
            return _ftStringify(res);
        }
        var doc = app.activeDocument;

        // 生成前也确保背景图层已经释放（用户可能又点回了背景图层）
        res.releasedBackground = _ftOcrReleaseBackground(doc);

        var bounds = data.bounds || [];
        if (bounds.length < 4) {
            res.reason = "no-bounds";
            return _ftStringify(res);
        }
        var selX = Number(bounds[0]) || 0;
        var selY = Number(bounds[1]) || 0;
        var selX2 = Number(bounds[2]) || 0;
        var selY2 = Number(bounds[3]) || 0;
        var selW = Math.max(1, selX2 - selX);
        var selH = Math.max(1, selY2 - selY);
        // 识别时用户框选的选区原点（相对 box 换算文档绝对坐标用；后面排版目标框可能改成单段文字框）
        var selOriginX = selX, selOriginY = selY;

        var lines = data.lines || [];
        if (!lines.length) {
            res.reason = "no-lines";
            return _ftStringify(res);
        }
        var validLineCount = 0;
        for (var vc = 0; vc < lines.length; vc++) {
            if (String((lines[vc] || {}).text || "").replace(/\s+/g, "")) validLineCount++;
        }
        // 单段排版目标框：优先用该段 OCR 文字框（absBox，即右键「定位选区」框出的范围，
        // 也就是这一段话对应的选区/文字区域）；用户框选的区域可能比文字大很多（例如套索圈选气泡），
        // 直接按整个框选区域放大会导致文字超出文字框。没有文字框时再退回当前 PS 选区 / 识别 bounds。
        var layoutBoundsFromCurrent = false;
        if (validLineCount === 1) {
            var onlyLn = null;
            for (var vl = 0; vl < lines.length; vl++) {
                if (String((lines[vl] || {}).text || "").replace(/\s+/g, "")) { onlyLn = lines[vl]; break; }
            }
            var targetBox = null;
            if (onlyLn) {
                try {
                    var ob = onlyLn.absBox;
                    if (ob && ob.length >= 4) {
                        var ot1 = Number(ob[0]) || 0, ot2 = Number(ob[1]) || 0;
                        var ot3 = Number(ob[2]) || 0, ot4 = Number(ob[3]) || 0;
                        if (ot3 - ot1 >= 4 && ot4 - ot2 >= 4) targetBox = [ot1, ot2, ot3, ot4];
                    }
                } catch (eOnlyBox) { targetBox = null; }
                if (!targetBox) {
                    try {
                        var rbox = onlyLn.box;
                        if (rbox && rbox.length >= 4) {
                            var rt1 = Math.round(selOriginX + (Number(rbox[0]) || 0));
                            var rt2 = Math.round(selOriginY + (Number(rbox[1]) || 0));
                            var rt3 = Math.round(selOriginX + (Number(rbox[2]) || 0));
                            var rt4 = Math.round(selOriginY + (Number(rbox[3]) || 0));
                            if (rt3 - rt1 >= 4 && rt4 - rt2 >= 4) targetBox = [rt1, rt2, rt3, rt4];
                        }
                    } catch (eOnlyRBox) { targetBox = null; }
                }
            }
            if (targetBox) {
                selX = targetBox[0]; selY = targetBox[1];
                selX2 = targetBox[2]; selY2 = targetBox[3];
                selW = Math.max(1, selX2 - selX);
                selH = Math.max(1, selY2 - selY);
                layoutBoundsFromCurrent = true;
            } else {
                try {
                    var csb = doc.selection.bounds;
                    if (csb && csb.length >= 4) {
                        var csx1 = Math.round(Number(csb[0].as("px")));
                        var csy1 = Math.round(Number(csb[1].as("px")));
                        var csx2 = Math.round(Number(csb[2].as("px")));
                        var csy2 = Math.round(Number(csb[3].as("px")));
                        if (csx2 - csx1 >= 4 && csy2 - csy1 >= 4) {
                            selX = csx1; selY = csy1; selX2 = csx2; selY2 = csy2;
                            selW = Math.max(1, selX2 - selX);
                            selH = Math.max(1, selY2 - selY);
                            layoutBoundsFromCurrent = true;
                        }
                    }
                } catch (eCurSel) { }
            }
        }
        var resUnit = Number(data.resolution) || 72;
        if (!(resUnit > 0)) resUnit = 72;
        var fontName = String(data.font || "");
        var selectMode = String(data.selectMode || "layer");
        // 只有「生成图层」全部生成时才做选区均匀排版；右键重新生成单个图层保持原位置
        var layoutAll = (data.layoutAll === undefined) ? true : !!data.layoutAll;
        // 整页找字流程：每段都有自己的检测框（absBox），按各自框定位即可，不再把多段在并集里重新均匀排列
        var fixedBoxes = !!data.fixedBoxes;
        var group = _ftOcrFindOrCreateGroup(doc);
        // 兼容旧版前端/右键重新生成：如果 OCR 分组里只有当前这一段文字（唯一文字图层），
        // 即使前端发送 layoutAll=false 也执行选区排版，避免第一次/单独重生成走回自动行距旧路径。
        if (!layoutAll && validLineCount === 1) {
            try {
                var ocrTextLayerCount = 0;
                for (var gci = 0; gci < group.layers.length; gci++) {
                    try {
                        if (group.layers[gci].typename === "ArtLayer" && group.layers[gci].kind === LayerKind.TEXT) ocrTextLayerCount++;
                    } catch (eCntOne) { }
                }
                if (ocrTextLayerCount <= 1) layoutAll = true;
            } catch (eGroupCnt) { }
        }
        _ftOcrSetLayerColor(group, "orange");
        var lastLayer = null;
        var created = 0;
        var updated = 0;
        var layoutItems = [];
        var genLayers = [];
        var layoutSameSel = true;
        // 多个段落各自的 OCR 文字框并集：多层均匀排版时以这个范围作为目标框（避免按比文字大很多的框选区域放大）
        var unionX1 = 1e9, unionY1 = 1e9, unionX2 = -1e9, unionY2 = -1e9;

        for (var i = 0; i < lines.length; i++) {
            var ln = lines[i] || {};
            var text = String(ln.text || "");
            if (!text.replace(/\s+/g, "")) continue;

            var box = ln.box || [0, 0, selW, selH];
            var bx = Number(box[0]) || 0;
            var by = Number(box[1]) || 0;
            var bw = Math.max(1, (Number(box[2]) || 0) - bx);
            var bh = Math.max(1, (Number(box[3]) || 0) - by);
            var absX = selOriginX + bx;
            var absY = selOriginY + by;
            // 多次识别追加时，每段自带文档绝对坐标（absBox），优先用它定位和排版
            try {
                var ab = ln.absBox || null;
                if (ab && ab.length >= 4) {
                    var aX = Number(ab[0]) || 0;
                    var aY = Number(ab[1]) || 0;
                    var aW = (Number(ab[2]) || 0) - aX;
                    var aH = (Number(ab[3]) || 0) - aY;
                    absX = aX;
                    absY = aY;
                    if (aW > 0) bw = Math.max(1, aW);
                    if (aH > 0) bh = Math.max(1, aH);
                }
            } catch (eAbs) { }
            var vert = !!ln.vertical;

            var fontPx = Number(ln.fontPx) || 0;
            if (!(fontPx > 0)) {
                if (vert) fontPx = Math.min(bw, bh / Math.max(1, text.length));
                else fontPx = bh;
                if (!(fontPx > 0)) fontPx = 12;
            }
            if (fontPx < 4) fontPx = 4;
            if (fontPx > 600) fontPx = 600;

            // 原稿折行（如一段话 3 行）优先保留；用户改过文字则按框自动折行
            var lineTexts = null;
            try {
                if (ln.lineTexts && ln.lineTexts.length > 1) lineTexts = ln.lineTexts;
            } catch (eLT) { lineTexts = null; }

            // 先按目标框宽 / 高折行；放不下时按比例缩小字号重新折行（保留原稿行数）
            var wrapped = _ftOcrWrapText(text, bw, bh, fontPx, vert, lineTexts);
            for (var iter = 0; iter < 5; iter++) {
                var segs = wrapped.split("\r");
                if (vert) {
                    var needW = segs.length * fontPx;
                    if (segs.length > 1 && needW > bw * 1.02) {
                        fontPx = Math.max(4, fontPx * (bw / needW) * 0.98);
                        wrapped = _ftOcrWrapText(text, bw, bh, fontPx, vert, lineTexts);
                        continue;
                    }
                    // 竖排时还要保证每列高度不超过框高
                    var maxLen = 1;
                    for (var vi = 0; vi < segs.length; vi++) {
                        if (segs[vi].length > maxLen) maxLen = segs[vi].length;
                    }
                    var needHv = maxLen * fontPx * 1.02;
                    if (needHv > bh * 1.02) {
                        fontPx = Math.max(4, fontPx * (bh / needHv) * 0.98);
                        wrapped = _ftOcrWrapText(text, bw, bh, fontPx, vert, lineTexts);
                        continue;
                    }
                } else {
                    var needH = segs.length * fontPx * 1.22;
                    if (segs.length > 1 && needH > bh * 1.02) {
                        fontPx = Math.max(4, fontPx * (bh / needH) * 0.98);
                        wrapped = _ftOcrWrapText(text, bw, bh, fontPx, vert, lineTexts);
                        continue;
                    }
                }
                break;
            }
            var lineCount = 1;
            try { lineCount = wrapped.split("\r").length; } catch (eLC) { lineCount = 1; }
            var boxInsideSel = true;
            try {
                if (absX < selX - 2 || absY < selY - 2 || absX + bw > selX2 + 2 || absY + bh > selY2 + 2) {
                    boxInsideSel = false;
                }
            } catch (eInside) { }

            // 重新生成时删除旧图层并新建：旧的自由变换缩放/行距等状态会残留，
            // 导致直接在旧图层上设置字号时实际渲染尺寸被残留缩放放大或缩小。
            var layerId = Number(ln.layerId) || 0;
            if (layerId > 0) {
                var oldLayer = _ftOcrFindLayerById(doc, layerId);
                if (oldLayer) {
                    try {
                        if (oldLayer.kind === LayerKind.TEXT) oldLayer.remove();
                    } catch (eRemoveOld) { }
                }
            }
            var isNew = true;
            var layer = group.artLayers.add();
            layer.kind = LayerKind.TEXT;
            // 图层名直接用识别出的文字（不再加 OCR 前缀）
            var layerName = text.replace(/\s+/g, " ").replace(/^\s+|\s+$/g, "").substring(0, 16);
            if (!layerName) layerName = "文字";
            layer.name = layerName;
            _ftOcrSetLayerColor(layer, "orange");
            var ti = layer.textItem;
            // 先设横排 / 竖排方向，再写入内容，保证标点符号按对应方向排版
            if (vert) {
                try { ti.direction = Direction.VERTICAL; } catch (eDirV) { }
            } else {
                try { ti.direction = Direction.HORIZONTAL; } catch (eDirH) { }
            }
            // Photoshop 文字的换行 / 换列分隔符是 \r
            ti.contents = wrapped;

            if (fontName) {
                var fontApplied = false;
                try {
                    _ftApplyFontToTextLayer(layer, fontName);
                    fontApplied = _ftTextLayerHasFont(layer, fontName);
                } catch (eFont1) { fontApplied = false; }
                if (!fontApplied) {
                    // 刚安装的字体可能还没进当前 Photoshop 会话的字体表：刷新字体重试一次
                    try {
                        _ftInvalidatePsFontCache();
                        if (app && typeof app.refreshFonts === "function") app.refreshFonts();
                        _ftApplyFontToTextLayer(layer, fontName);
                        fontApplied = _ftTextLayerHasFont(layer, fontName);
                    } catch (eFont2) { fontApplied = false; }
                }
                if (!fontApplied) res.fontError = String(fontName);
            }

            // 单个文字图层（单段，含单行或多行/多列）：结合选区宽高、PPI 与分段数直接计算字号与行距
            if (layoutAll && validLineCount === 1 && lineCount >= 1 && (boxInsideSel || layoutBoundsFromCurrent)) {
                try {
                    var color0 = new SolidColor();
                    color0.rgb.red = 0;
                    color0.rgb.green = 0;
                    color0.rgb.blue = 0;
                    ti.color = color0;
                } catch (eColor0) { }
                var fittedDirect = false;
                try {
                    fittedDirect = _ftOcrLayoutSingleMultilineLayer(layer, ti, lineCount, vert,
                        selX, selY, selX2, selY2, resUnit, fontPx);
                } catch (eDirect) { fittedDirect = false; }
                if (fittedDirect) {
                    if (vert) _ftOcrForceVerticalPunctuation(layer);
                    genLayers.push(layer);
                    if (isNew) created++; else updated++;
                    lastLayer = layer;
                    res.layers.push({
                        key: ln.key,
                        id: Number(layer.id),
                        name: String(layer.name),
                        created: isNew
                    });
                    continue;
                }
            }

            var sizePt = fontPx * 72.0 / resUnit;
            try { ti.size = UnitValue(sizePt, "pt"); }
            catch (eSize1) { try { ti.size = sizePt; } catch (eSize2) { } }

            try {
                var color = new SolidColor();
                color.rgb.red = 0;
                color.rgb.green = 0;
                color.rgb.blue = 0;
                ti.color = color;
            } catch (eColor) { }

            // 目标位置：该段的文档绝对坐标（多次追加识别时各自不同）
            try { ti.position = [UnitValue(absX, "px"), UnitValue(absY + fontPx, "px")]; }
            catch (ePos1) { try { ti.position = [absX, absY + fontPx]; } catch (ePos2) { } }

            // 按选区大小把文字等比缩放填充：恰好贴满选区，并在选区框内上下左右居中
            try {
                var lb = layer.bounds;
                var lw = lb[2].as("px") - lb[0].as("px");
                var lh = lb[3].as("px") - lb[1].as("px");
                var sx = (bw > 0 && lw > 0) ? (bw / lw) : 1;
                var sy = (bh > 0 && lh > 0) ? (bh / lh) : 1;
                var sc = Math.min(sx, sy);
                if (sc > 0.05 && sc < 100 && Math.abs(sc - 1) > 0.02) {
                    layer.resize(sc * 100, sc * 100, AnchorPosition.TOPLEFT);
                    lb = layer.bounds;
                }
                var lcx = (lb[0].as("px") + lb[2].as("px")) / 2;
                var lcy = (lb[1].as("px") + lb[3].as("px")) / 2;
                var tcx = absX + bw / 2;
                var tcy = absY + bh / 2;
                layer.translate(UnitValue(tcx - lcx, "px"), UnitValue(tcy - lcy, "px"));
            } catch (eBounds) { }

            // 记录目标框位置，稍后在选区内均匀排列（每次选区追加的多段若混在一起则保持原位）
            if (!boxInsideSel) layoutSameSel = false;
            if (absX < unionX1) unionX1 = absX;
            if (absY < unionY1) unionY1 = absY;
            if (absX + bw > unionX2) unionX2 = absX + bw;
            if (absY + bh > unionY2) unionY2 = absY + bh;
            layoutItems.push({
                layer: layer,
                vertical: vert,
                boxCx: absX + bw / 2,
                boxCy: absY + bh / 2,
                nLines: lineCount
            });

            genLayers.push(layer);
            if (isNew) created++; else updated++;
            lastLayer = layer;
            res.layers.push({
                key: ln.key,
                id: Number(layer.id),
                name: String(layer.name),
                created: isNew
            });
        }

        // 多个文字图层在同一选区内：四边边距 = 层间距的一半；统一按选区均匀排版
        // 目标范围优先用各段 OCR 文字框的并集；没有可用文字框时退回识别选区 bounds。
        try {
            if (layoutAll && !fixedBoxes && layoutSameSel && layoutItems.length >= 2) {
                var distX1 = selX, distY1 = selY, distX2 = selX2, distY2 = selY2;
                if (unionX2 - unionX1 >= 4 && unionY2 - unionY1 >= 4) {
                    distX1 = unionX1; distY1 = unionY1; distX2 = unionX2; distY2 = unionY2;
                }
                _ftOcrDistributeLayers(layoutItems, distX1, distY1, distX2, distY2);
            }
        } catch (eLayout) { }

        // 竖排段落里的「～ … |」等方向性标点统一上下排列（放在所有缩放 / 排版之后）
        for (var pi = 0; pi < layoutItems.length; pi++) {
            if (layoutItems[pi].vertical) _ftOcrForceVerticalPunctuation(layoutItems[pi].layer);
        }

        if (!lastLayer) {
            try { if (group.artLayers.length === 0 && group.layers.length === 0) group.remove(); } catch (eRm) { }
            res.reason = "no-lines";
            return _ftStringify(res);
        }

        // 生成后回读每个文字图层的实际字体段：找出 PS 静默回退到其它字体的字符（缺字回退）
        var fbMap = {}, fbOrder = [];
        for (var gi2 = 0; gi2 < genLayers.length; gi2++) {
            var fl = genLayers[gi2];
            if (!fl) continue;
            try {
                var fref = new ActionReference();
                fref.putIdentifier(charIDToTypeID("Lyr "), fl.id);
                var ftk = executeActionGet(fref).getObjectValue(stringIDToTypeID("textKey"));
                var ftext = String(ftk.getString(stringIDToTypeID("textKey")) || "");
                var frs = ftk.getList(stringIDToTypeID("textStyleRange"));
                for (var fri = 0; fri < frs.count; fri++) {
                    var fr = frs.getObjectValue(fri);
                    var fst = fr.getObjectValue(stringIDToTypeID("textStyle"));
                    var fps = String(fst.getString(stringIDToTypeID("fontPostScriptName")) || "");
                    if (!fps || fps.toLowerCase() === String(fontName || "").toLowerCase()) continue;
                    var fchars = ftext.substring(fr.getInteger(stringIDToTypeID("from")), fr.getInteger(stringIDToTypeID("to"))).replace(/[\r\n]/g, "");
                    if (!fchars) continue;
                    if (!fbMap[fps]) { fbMap[fps] = ""; fbOrder.push(fps); }
                    for (var fci = 0; fci < fchars.length; fci++) {
                        var ch1 = fchars.charAt(fci);
                        if (fbMap[fps].indexOf(ch1) < 0) fbMap[fps] += ch1;
                    }
                }
            } catch (eFb) { }
        }
        res.fallbackFonts = [];
        for (var foi = 0; foi < fbOrder.length; foi++) {
            res.fallbackFonts.push({ font: fbOrder[foi], chars: fbMap[fbOrder[foi]] });
        }

        res.ok = true;
        res.count = res.layers.length;
        res.created = created;
        res.updated = updated;
        res.groupName = group.name;
        // 选中到右侧图层面板：把最后生成的文字图层设为当前图层
        try {
            if (selectMode === "group") doc.activeLayer = group;
            else doc.activeLayer = lastLayer;
        } catch (eAct) { }
        return _ftStringify(res);
    }
    catch (e) {
        res.ok = false;
        res.reason = res.reason || "error";
        res.message = _ftOcrErrMsg(e);
        return _ftStringify(res);
    }
}

// ============ 选区 OCR：自动切换到套索工具 ============
// 进入 OCR 识别面板时由面板调用，让 Photoshop 直接处于选区套索工具状态。
function ps_ocrSelectLassoTool() {
    // 1) 优先用 app.currentTool（较新版本支持）
    try {
        if (app && typeof app.currentTool !== "undefined") {
            app.currentTool = "lassoTool";
            try {
                if (String(app.currentTool).toLowerCase().indexOf("lasso") >= 0) return "1";
            } catch (eChk) { return "1"; }
        }
    } catch (e1) { }
    // 2) Action Manager 选择套索工具
    try {
        var d = new ActionDescriptor();
        var r = new ActionReference();
        r.putClass(stringIDToTypeID("lassoTool"));
        d.putReference(charIDToTypeID("null"), r);
        executeAction(charIDToTypeID("slct"), d, DialogModes.NO);
        return "1";
    } catch (e2) { }
    // 3) 旧版工具 class id 回退
    try {
        var d3 = new ActionDescriptor();
        var r3 = new ActionReference();
        r3.putClass(charIDToTypeID("LssT"));
        d3.putReference(charIDToTypeID("null"), r3);
        executeAction(charIDToTypeID("slct"), d3, DialogModes.NO);
        return "1";
    } catch (e3) { }
    return "0";
}

// ============ 选区 OCR：定位选区 ============
// payload JSON: { box:[x1,y1,x2,y2], layerId }
// 在 Photoshop 文档中重新选中该区域（蚁线高亮），并尽量选中对应的文字图层。
function ps_ocrLocateBox(payloadJson) {
    var res = { ok: false, reason: "", message: "" };
    try {
        if (!payloadJson) {
            res.reason = "no-payload";
            return _ftStringify(res);
        }
        var data = null;
        var raw = String(payloadJson);
        try { data = JSON.parse(raw); } catch (eJ1) { data = null; }
        if (!data) {
            try {
                var here = new File($.fileName).parent;
                var j2 = new File(here.fsName + "/json2.js");
                if (j2.exists) $.evalFile(j2);
                data = JSON.parse(raw);
            } catch (eJ2) { data = null; }
        }
        if (!data) {
            try { data = eval("(" + raw + ")"); } catch (eJ3) { data = null; }
        }
        data = _ftMaybeFilePayload(data);
        if (!data) {
            res.reason = "bad-json";
            res.message = "无法解析选区位置";
            return _ftStringify(res);
        }
        if (app.documents.length === 0) {
            res.reason = "no-doc";
            return _ftStringify(res);
        }
        var doc = app.activeDocument;
        var box = data.box || [];
        if (!box || box.length < 4) {
            res.reason = "no-box";
            res.message = "没有记录选区位置";
            return _ftStringify(res);
        }
        var x1 = Number(box[0]) || 0;
        var y1 = Number(box[1]) || 0;
        var x2 = Number(box[2]) || 0;
        var y2 = Number(box[3]) || 0;
        if (x2 <= x1) x2 = x1 + 1;
        if (y2 <= y1) y2 = y1 + 1;
        // 先选中对应的文字图层（如果已经生成过），方便在右侧图层面板同步定位
        try {
            var layerId = Number(data.layerId) || 0;
            if (layerId > 0) {
                var layer = _ftOcrFindLayerById(doc, layerId);
                if (layer) {
                    try { doc.activeLayer = layer; } catch (eAct) { }
                }
            }
        } catch (eLayer) { }
        // 在文档中重新框选记录下来的区域
        doc.selection.select([[x1, y1], [x2, y1], [x2, y2], [x1, y2]], SelectionType.REPLACE, 0, false);
        res.ok = true;
        res.box = [x1, y1, x2, y2];
        return _ftStringify(res);
    } catch (e) {
        res.ok = false;
        res.reason = "exception";
        res.message = _ftOcrErrMsg(e);
        return _ftStringify(res);
    }
}

// ============ 选区 OCR：保存 TXT 文本 ============
// payload JSON: { text, baseName }
// 打开系统保存对话框让用户自己选保存目录（如桌面），写入 UTF-8 编码的 .txt 文件。
function ps_ocrSaveTxtFile(payloadJson) {
    var res = { ok: false, reason: "", message: "", path: "" };
    try {
        var data = null;
        var raw = String(payloadJson || "");
        try { data = JSON.parse(raw); } catch (eJ1) { data = null; }
        if (!data) {
            try {
                var here = new File($.fileName).parent;
                var j2 = new File(here.fsName + "/json2.js");
                if (j2.exists) $.evalFile(j2);
                data = JSON.parse(raw);
            } catch (eJ2) { data = null; }
        }
        if (!data) {
            try { data = eval("(" + raw + ")"); } catch (eJ3) { data = null; }
        }
        data = _ftMaybeFilePayload(data);
        if (!data) {
            res.reason = "bad-json";
            res.message = "无法解析要保存的文本";
            return _ftStringify(res);
        }
        var text = String(data.text === undefined || data.text === null ? "" : data.text);
        // 默认文件名用当前文档名（去掉扩展名）：010.webp → 010.txt；取不到文档名时退回 payload 里的默认名
        var baseName = String(data.baseName || "识别文本");
        // 默认保存路径：原文档所在文件夹（文档已保存到磁盘时直接写到这里）；未保存的文档再弹文件夹选择
        var docFolder = "";
        try {
            if (app.documents.length > 0) {
                var doc = app.activeDocument;
                var rawDocName = String(doc.name || "").replace(/^\s+|\s+$/g, "");
                var docName = rawDocName.replace(/\.[^.\\\/]+$/, "");
                if (docName) baseName = docName;
                var dp = doc.path;
                // 用「文档文件确实存在于该文件夹」确认是已保存文档，避免未标题文档把 txt 写到默认目录
                if (dp && dp.fsName && (new File(dp.fsName + "/" + rawDocName)).exists) {
                    docFolder = String(dp.fsName);
                }
            }
        } catch (eDocName) { }
        var out = null;
        if (docFolder) {
            out = new File(docFolder + "/" + baseName + ".txt");
        }
        if (!out) {
            var dialogAvailable = false;
            try {
                var dlg = new File();
                if (typeof dlg.saveDialog === "function") {
                    dialogAvailable = true;
                    out = dlg.saveDialog("保存 TXT 文本", "*.txt");
                }
            } catch (eDlg) {
                dialogAvailable = false;
                out = null;
            }
            if (!dialogAvailable) {
                // 兜底：选择文件夹后按默认文件名保存
                var folder = Folder.selectDialog("选择保存 TXT 文本的文件夹");
                if (!folder) {
                    res.reason = "cancel";
                    return _ftStringify(res);
                }
                out = new File(folder.fsName + "/" + baseName + ".txt");
            }
        }
        if (!out) {
            res.reason = "cancel";
            return _ftStringify(res);
        }
        var chosen = String(out.fsName || "");
        if (chosen && !/\.txt$/i.test(chosen)) {
            out = new File(chosen + ".txt");
        }
        res.path = String(out.fsName || "");
        // 已存在同名文件且未确认覆盖时返回 exists，由面板弹确认后再带 overwrite=true 重试，避免静默覆盖
        var allowOverwrite = !!data.overwrite;
        if (!allowOverwrite && out.exists) {
            res.ok = false;
            res.reason = "exists";
            res.message = "目标文件已存在：" + res.path;
            return _ftStringify(res);
        }
        try { out.encoding = "UTF-8"; } catch (eEnc) { }
        if (!out.open("w")) {
            res.ok = false;
            res.reason = "open-failed";
            res.message = "无法写入文件：" + res.path;
            return _ftStringify(res);
        }
        out.write(text);
        out.close();
        res.ok = true;
        return _ftStringify(res);
    } catch (e) {
        res.ok = false;
        res.reason = "exception";
        res.message = _ftOcrErrMsg(e);
        return _ftStringify(res);
    }
}

// ============ 选区 OCR：检测已生成的文字图层是否还存在 ============
// payload JSON: { ids: [layerId, ...] }
// 返回 { ok:true, alive:[仍然存在的图层 id...] }，面板据此刷新「已生成」状态。
function ps_ocrCheckLayers(payloadJson) {
    var res = { ok: false, reason: "", message: "", alive: [] };
    try {
        if (app.documents.length === 0) {
            res.reason = "no-doc";
            return _ftStringify(res);
        }
        var data = null;
        var raw = String(payloadJson || "");
        try { data = JSON.parse(raw); } catch (e1) { data = null; }
        if (!data) {
            try {
                var here = new File($.fileName).parent;
                var j2 = new File(here.fsName + "/json2.js");
                if (j2.exists) $.evalFile(j2);
                data = JSON.parse(raw);
            } catch (e2) { data = null; }
        }
        if (!data) {
            try { data = eval("(" + raw + ")"); } catch (e3) { data = null; }
        }
        data = _ftMaybeFilePayload(data);
        if (!data) {
            res.reason = "bad-json";
            return _ftStringify(res);
        }
        var ids = data.ids || [];
        var doc = app.activeDocument;
        var alive = [];
        // 一次遍历整个文档收集仍然存在的目标图层 id（原来是每个 id 递归扫一遍文档，O(ids × layers)）
        var want = {};
        var order = [];
        for (var i = 0; i < ids.length; i++) {
            var id = Number(ids[i]) || 0;
            if (id <= 0) continue;
            var key = String(id);
            if (!want[key]) { want[key] = true; order.push(id); }
        }
        var found = {};
        function _ftOcrCollectAlive(layers) {
            if (!layers) return;
            for (var li = 0; li < layers.length; li++) {
                var ly = layers[li];
                var lid = 0;
                try { lid = Number(ly.id); } catch (eId) { lid = 0; }
                if (lid > 0 && want[String(lid)]) found[String(lid)] = true;
                try {
                    if (ly.typename === "LayerSet" && ly.layers) _ftOcrCollectAlive(ly.layers);
                } catch (eKids) { }
            }
        }
        _ftOcrCollectAlive(doc.layers);
        for (var oi = 0; oi < order.length; oi++) {
            if (found[String(order[oi])]) alive.push(order[oi]);
        }
        res.ok = true;
        res.alive = alive;
        return _ftStringify(res);
    } catch (e) {
        res.ok = false;
        res.reason = "exception";
        res.message = _ftOcrErrMsg(e);
        return _ftStringify(res);
    }
}

// ============ LaMa 漫画修补：整幅图导出 / 推理 / 直接贴回单一修复层 ============
// 设计要点：
// 1) 开始修补时把 Photoshop 当前选区存进临时 Alpha 通道（支持不规则选区），导出「整幅原图 + 全幅选区蒙版」；
// 2) 交给本地 repair_server.py 基于整幅画面推理（不做选区锁色/明暗度调整），输出 RGBA（仅修补区可见）；
// 3) 贴回时按 pasteRect 精确对齐，统一放进顶层「修补图层」图层组，不需要图层蒙版、候选、对比/采纳。
var FT_REPAIR_SEL_CHANNEL = "LaMa_选区缓存";
var FT_REPAIR_BASE_NAME = "修补选区";
var FT_REPAIR_FINAL_TAG = " [最终]";
var FT_REPAIR_GROUP_NAME = "修补图层";
// 修补目标图层的持久化记录文件（与面板 configDir 一致：<插件>/data/repair/repair-target.json）
// 开始修补时记录用户选中的图层；全部采用时优先用它创建智能对象。
var FT_REPAIR_TARGET_FILE = "";
try {
    var _ftJsxFile = new File($.fileName);
    if (_ftJsxFile && _ftJsxFile.parent && _ftJsxFile.parent.parent && _ftJsxFile.parent.parent.parent) {
        FT_REPAIR_TARGET_FILE = _ftJsxFile.parent.parent.parent.fsName.replace(/\\/g, "/") + "/data/repair/repair-target.json";
    }
} catch (eTargetFile) { FT_REPAIR_TARGET_FILE = ""; }
// 临时预览（对比原图 / Alt 独显）的可见性快照，用于原样恢复。
// 注意：面板每次 ftEvalJsxFresh 都会重新 $.evalFile 本文件，普通全局变量会被重置，
// 因此状态必须挂在 $.global 上，才能在多次调用之间保持。
if (typeof $.global.__ftRepairUiState === "undefined" || !$.global.__ftRepairUiState) {
    $.global.__ftRepairUiState = { compareSnap: null, altSnap: null };
}
var FT_REPAIR_UI_STATE = $.global.__ftRepairUiState;

// 超长 payload 走临时文件：面板把 JSON 写到 <configDir>/jsx-payload.json，这里只收到 {"__payloadFile":"..."}
function _ftMaybeFilePayload(data) {
    if (!data || typeof data !== "object" || !data.__payloadFile) return data;
    try {
        var f = new File(String(data.__payloadFile));
        if (!f.exists) return data;
        f.encoding = "UTF-8";
        f.open("r");
        var txt = f.read();
        f.close();
        var d2 = null;
        try { d2 = JSON.parse(txt); } catch (e1) { d2 = null; }
        if (!d2) { try { d2 = eval("(" + txt + ")"); } catch (e2) { d2 = null; } }
        return d2 || data;
    } catch (e) { return data; }
}

function _ftRepairParsePayload(payloadJson) {
    if (!payloadJson) return null;
    var raw = String(payloadJson);
    var data = null;
    try { data = JSON.parse(raw); } catch (e1) { data = null; }
    if (!data) {
        try {
            var here = new File($.fileName).parent;
            var j2 = new File(here.fsName + "/json2.js");
            if (j2.exists) $.evalFile(j2);
            data = JSON.parse(raw);
        } catch (e2) { data = null; }
    }
    if (!data) {
        try { data = eval("(" + raw + ")"); } catch (e3) { data = null; }
    }
    return _ftMaybeFilePayload(data);
}

function _ftRepairGetChannel(doc, name) {
    if (!doc || !doc.channels) return null;
    try {
        for (var i = 0; i < doc.channels.length; i++) {
            var ch = doc.channels[i];
            try {
                if (String(ch.name) === name) return ch;
            } catch (eN) { }
        }
    } catch (eL) { }
    return null;
}

function _ftRepairRestoreComponentChannels(doc) {
    if (!doc) return;
    try { doc.activeChannels = doc.componentChannels; } catch (e1) { }
    try { doc.activeChannels = [doc.channels[0], doc.channels[1], doc.channels[2]]; } catch (e2) { }
}

// 递归收集文档内所有图层（含图层组里的）名称
function _ftRepairCollectNames(container, names) {
    if (!container || !container.layers) return names;
    try {
        for (var i = 0; i < container.layers.length; i++) {
            var L = container.layers[i];
            try { names.push(String(L.name)); } catch (eN) { }
            try {
                if (L.typename === "LayerSet") _ftRepairCollectNames(L, names);
            } catch (eT) { }
        }
    } catch (e) { }
    return names;
}

function _ftRepairFindGroup(doc) {
    if (!doc) return null;
    try {
        for (var i = 0; i < doc.layers.length; i++) {
            var L = doc.layers[i];
            try {
                if (L.typename === "LayerSet" && String(L.name) === FT_REPAIR_GROUP_NAME) return L;
            } catch (eN) { }
        }
    } catch (e) { }
    return null;
}

// 找到或创建顶层「修补图层」图层组（放在最上面）
function _ftRepairEnsureGroup(doc) {
    var g = _ftRepairFindGroup(doc);
    if (g) {
        try { g.allLocked = false; } catch (eLk) { }
        _ftRepairUnlockParents(g);
        try { g.move(doc, ElementPlacement.PLACEATBEGINNING); } catch (eMv) { }
        try { g.visible = true; } catch (eVis) { }
        return g;
    }
    g = doc.layerSets.add();
    try { g.name = FT_REPAIR_GROUP_NAME; } catch (eNm) { }
    try { g.allLocked = false; } catch (eLk2) { }
    try { g.move(doc, ElementPlacement.PLACEATBEGINNING); } catch (eMv2) { }
    return g;
}

// 「设为最终版」通过图层名后缀持久化在文档里（如「修补选区1_2 [最终]」）
function _ftRepairStripFinal(name) {
    var s = String(name || "");
    var suf = FT_REPAIR_FINAL_TAG;
    if (s.length >= suf.length && s.substring(s.length - suf.length) === suf) {
        return s.substring(0, s.length - suf.length);
    }
    return s;
}

function _ftRepairIsFinalName(name) {
    var s = String(name || "");
    var suf = FT_REPAIR_FINAL_TAG;
    return (s.length >= suf.length && s.substring(s.length - suf.length) === suf);
}

// 解析「修补选区N」或「修补选区N_M」名称（可带 [最终] 后缀）；不匹配返回 null
function _ftRepairParseName(name) {
    var s = _ftRepairStripFinal(name);
    var m = /^修补选区(\d+)(?:_(\d+))?$/.exec(s);
    if (!m) return null;
    var root = parseInt(m[1], 10);
    var ver = m[2] ? parseInt(m[2], 10) : 0;
    if (!(root > 0)) return null;
    return { root: root, ver: ver };
}

function _ftRepairRootNum(name) {
    var p = _ftRepairParseName(name);
    return p ? p.root : 0;
}

// 「修补图层」组内已使用的最大修补选区编号
function _ftRepairMaxRootNumber(group) {
    var mx = 0;
    if (!group) return mx;
    try {
        for (var i = 0; i < group.layers.length; i++) {
            var n = _ftRepairRootNum(group.layers[i].name);
            if (n > mx) mx = n;
        }
    } catch (e) { }
    return mx;
}

// 递归查找普通像素图层（含子文件夹内）
function _ftRepairFindArtLayer(container, name) {
    if (!container) return null;
    try {
        for (var i = 0; i < container.layers.length; i++) {
            var L = container.layers[i];
            if (L.typename === "ArtLayer") {
                if (String(L.name) === name) return L;
            } else if (L.typename === "LayerSet") {
                var r = _ftRepairFindArtLayer(L, name);
                if (r) return r;
            }
        }
    } catch (e) { }
    return null;
}

// 递归查找任意图层/图层组（含子文件夹内）
function _ftRepairFindAnyLayer(container, name) {
    if (!container) return null;
    try {
        for (var i = 0; i < container.layers.length; i++) {
            var L = container.layers[i];
            if (String(L.name) === name) return L;
            if (L.typename === "LayerSet") {
                var r = _ftRepairFindAnyLayer(L, name);
                if (r) return r;
            }
        }
    } catch (e) { }
    return null;
}

function _ftRepairFindLayerParent(container, layer) {
    if (!container) return null;
    try {
        for (var i = 0; i < container.layers.length; i++) {
            var L = container.layers[i];
            if (L.typename === "LayerSet") {
                for (var j = 0; j < L.layers.length; j++) {
                    if (L.layers[j] === layer) return L;
                }
                var r = _ftRepairFindLayerParent(L, layer);
                if (r) return r;
            }
        }
    } catch (e) { }
    return null;
}

function _ftRepairFindLayerById(container, id) {
    if (!container || !(Number(id) > 0)) return null;
    try {
        for (var i = 0; i < container.layers.length; i++) {
            var ly = container.layers[i];
            try { if (Number(ly.id) === Number(id)) return ly; } catch (eId) { }
            if (ly.typename === "LayerSet") {
                var r = _ftRepairFindLayerById(ly, id);
                if (r) return r;
            }
        }
    } catch (e) { }
    return null;
}

// 解锁图层（背景图层 / 上锁的图层）以便移动或合并
function _ftRepairUnlockLayer(layer) {
    if (!layer) return;
    try { if (layer.typename === "ArtLayer" && layer.isBackgroundLayer) layer.isBackgroundLayer = false; } catch (eBg) { }
    try { layer.allLocked = false; } catch (e1) { }
    try { layer.pixelsLocked = false; } catch (e2) { }
    try { layer.positionLocked = false; } catch (e3) { }
    try { layer.transparentPixelsLocked = false; } catch (e4) { }
}

// 连带解锁所在图层组（父链）
function _ftRepairUnlockParents(layer) {
    try {
        var p = layer ? layer.parent : null;
        var guard = 0;
        while (p && p.typename === "LayerSet" && guard < 50) {
            try { p.allLocked = false; } catch (e1) { }
            p = p.parent;
            guard++;
        }
    } catch (e) { }
}

// 记录图层在所属容器中的位置（用于合并后把智能对象放回原位置）
function _ftRepairCapturePlacement(layer) {
    var info = { parent: null, below: null, above: null };
    if (!layer) return info;
    try {
        var parent = layer.parent;
        info.parent = parent;
        var arr = parent.layers;
        var idx = -1;
        for (var i = 0; i < arr.length; i++) {
            if (arr[i] === layer || Number(arr[i].id) === Number(layer.id)) { idx = i; break; }
        }
        if (idx >= 0) {
            if (idx + 1 < arr.length) info.below = arr[idx + 1];
            if (idx - 1 >= 0) info.above = arr[idx - 1];
        }
    } catch (e) { }
    return info;
}

// 把合并后的智能对象移回原被修补图层的位置（优先放到原下方兄弟之上；没有则原上方兄弟之下；否则放底部）
function _ftRepairMoveToPlacement(so, place, skipLayer) {
    if (!so || !place || !place.parent) return;
    try {
        var below = place.below, above = place.above;
        if (below && below !== skipLayer && below !== so) {
            try { so.move(below, ElementPlacement.PLACEBEFORE); return; } catch (e1) { }
        }
        if (above && above !== skipLayer && above !== so) {
            try { so.move(above, ElementPlacement.PLACEAFTER); return; } catch (e2) { }
        }
        try { so.move(place.parent, ElementPlacement.PLACEATEND); return; } catch (e3) { }
    } catch (e) { }
}

// 把图层加入当前多选（ActionManager：selectionModifier = addToSelection）
function _ftRepairAddLayerToSelection(layer) {
    var d = new ActionDescriptor();
    var r = new ActionReference();
    r.putIdentifier(charIDToTypeID("Lyr "), Number(layer.id));
    d.putReference(charIDToTypeID("null"), r);
    d.putEnumerated(stringIDToTypeID("selectionModifier"), stringIDToTypeID("selectionModifierType"), stringIDToTypeID("addToSelection"));
    executeAction(stringIDToTypeID("select"), d, DialogModes.NO);
}

// 把多个图层（按 top→bottom 顺序）合并成一个内部结构扁平的智能对象（只有 1 个图层时也直接转为智能对象）
function _ftRepairMergeLayersIntoFlatSO(doc, layers, outName) {
    if (!doc || !layers || !layers.length) return null;
    try {
        for (var i = layers.length - 1; i >= 0; i--) {
            try { layers[i].move(doc, ElementPlacement.PLACEATBEGINNING); } catch (eMv) { }
        }
        doc.activeLayer = layers[0];
        for (var k = 1; k < layers.length; k++) {
            _ftRepairAddLayerToSelection(layers[k]);
        }
        executeAction(stringIDToTypeID("newPlacedLayer"), undefined, DialogModes.NO);
        var so = doc.activeLayer;
        try { so.name = outName; } catch (eN) { }
        try { _ftOcrSetLayerColor(so, "blue"); } catch (eC) { }
        return so;
    } catch (e) {
        return null;
    }
}

// 收集容器内所有修补选区图层（递归展开版本文件夹），编号大的（较新的）在前（top）
function _ftRepairCollectPatchesNewestTop(container) {
    var list = [];
    try {
        for (var i = 0; i < container.layers.length; i++) {
            var ly = container.layers[i];
            if (ly.typename === "LayerSet") {
                var inner = _ftRepairCollectPatchesNewestTop(ly);
                for (var j = 0; j < inner.length; j++) list.push(inner[j]);
                continue;
            }
            if (_ftRepairRootNum(ly.name) > 0) list.push(ly);
        }
    } catch (e) { }
    for (var a = 0; a < list.length; a++) {
        for (var b = a + 1; b < list.length; b++) {
            var ka = _ftRepairRootNum(list[a].name);
            var kb = _ftRepairRootNum(list[b].name);
            if (kb > ka) { var t = list[a]; list[a] = list[b]; list[b] = t; }
        }
    }
    return list;
}

// 把已有智能对象无损展开为普通图层（不打开嵌入内容的临时 .psb 文档窗口）：
// 供第二次 / 多次全部采用时，把旧补丁层与底图原地取回，再与新补丁层一起重新合成新的智能对象。
// 返回展开后的顶层图层数组（top→bottom，已拍平内部的包装图层组）；失败返回 null。
function _ftRepairConvertSmartObjectToLayers(doc, so) {
    if (!doc || !so) return null;
    var prevDialogs = null;
    try {
        prevDialogs = app.displayDialogs;
        app.displayDialogs = DialogModes.NO;
        _ftRepairRestoreComponentChannels(doc);
        _ftRepairUnlockLayer(so);
        _ftRepairUnlockParents(so);
        try { doc.selection.deselect(); } catch (eDs) { }
        _ftRepairRestoreComponentChannels(doc);
        var parent = null;
        try { parent = so.parent; } catch (eP) { parent = null; }
        if (!parent) return null;
        // 记录转换前文档里已有的全部图层 id，用于识别转换后新生成的图层
        var before = {};
        (function markIds(container) {
            try {
                for (var i = 0; i < container.layers.length; i++) {
                    var L = container.layers[i];
                    try { before[String(L.id)] = true; } catch (eId) { }
                    if (L.typename === "LayerSet") markIds(L);
                }
            } catch (eM) { }
        })(doc);
        doc.activeLayer = so;
        executeAction(stringIDToTypeID("placedLayerConvertToLayers"), undefined, DialogModes.NO);
        // 拍平转换生成的包装图层组：把组内图层原样搬到组所在位置，不留嵌套文件夹
        try {
            var sets = [];
            (function findSets(container) {
                for (var i = 0; i < container.layers.length; i++) {
                    var S = container.layers[i];
                    if (S.typename === "LayerSet") { sets.push(S); findSets(S); }
                }
            })(parent);
            for (var si = sets.length - 1; si >= 0; si--) {
                var set = sets[si];
                var isNewSet = false;
                try { isNewSet = !before[String(set.id)]; } catch (eSid) { isNewSet = false; }
                if (!isNewSet) continue;
                var kids = [];
                for (var k = 0; k < set.layers.length; k++) kids.push(set.layers[k]);
                for (var kk = 0; kk < kids.length; kk++) {
                    try { kids[kk].move(set, ElementPlacement.PLACEBEFORE); } catch (eMk) { }
                }
                try { set.remove(); } catch (eRm) { }
            }
        } catch (eFlat) { }
        // 按父容器 top→bottom 顺序收集转换出来的新图层
        var out = [];
        try {
            for (var oi = 0; oi < parent.layers.length; oi++) {
                var OL = parent.layers[oi];
                if (String(OL.typename) !== "ArtLayer") continue;
                var oid = "";
                try { oid = String(OL.id); } catch (eOid) { oid = ""; }
                if (oid && !before[oid]) out.push(OL);
            }
        } catch (eOut) { }
        return out.length ? out : null;
    } catch (e) {
        return null;
    } finally {
        try { if (prevDialogs !== null) app.displayDialogs = prevDialogs; } catch (eD) { }
    }
}

// 修补目标图层记录：记录开始修补时用户选中的图层（docId / layerId / 名称），
// 落在插件 data/repair/repair-target.json，面板重载 / 重启 Photoshop 后仍能找回该图层。
function _ftRepairTargetFileFromDir(dirOrFile) {
    var p = String(dirOrFile || "").replace(/\\/g, "/").replace(/\/+$/, "");
    if (!p) return FT_REPAIR_TARGET_FILE;
    if (/repair-target\.json$/i.test(p)) return p;
    if (/\/repair$/i.test(p)) return p + "/repair-target.json";
    if (/\/data$/i.test(p)) return p + "/repair/repair-target.json";
    return p + "/repair-target.json";
}

function _ftRepairNativePath(p) {
    // ExtendScript 的 File / Folder 在 Windows 上需要反斜杠，正斜杠会导致 parent 解析错误
    return String(p === undefined || p === null ? "" : p).replace(/\//g, "\\");
}

function _ftRepairTargetRecordsRead(filePath) {
    var list = [];
    if (!filePath) return list;
    try {
        var f = new File(_ftRepairNativePath(filePath));
        if (!f.exists) return list;
        f.encoding = "UTF-8";
        f.open("r");
        var raw = f.read();
        f.close();
        var data = null;
        try { data = JSON.parse(raw); } catch (e1) { data = null; }
        if (!data) {
            try { data = eval("(" + raw + ")"); } catch (e2) { data = null; }
        }
        if (data && data.records && data.records.length) {
            for (var i = 0; i < data.records.length; i++) list.push(data.records[i]);
        } else if (data && data.layerId) {
            list.push(data);
        }
    } catch (eRead) { }
    return list;
}

function _ftRepairTargetRecordWrite(filePath, doc, layer) {
    if (!filePath || !doc || !layer) return;
    try {
        var arr = _ftRepairTargetRecordsRead(filePath);
        var did = Number(doc.id) || 0;
        var out = [];
        for (var i = 0; i < arr.length; i++) {
            var it = arr[i] || {};
            if (did && Number(it.docId) === did) continue; // 同一文档只保留最新记录
            out.push(it);
        }
        var dpath = "";
        try { dpath = String(doc.path || ""); } catch (eDocPath) { dpath = ""; }
        out.push({
            docId: did,
            docName: String(doc.name || ""),
            docPath: dpath,
            layerId: Number(layer.id) || 0,
            layerName: String(layer.name || ""),
            updatedAt: (new Date()).getTime()
        });
        if (out.length > 30) out = out.slice(out.length - 30);
        var parts = [];
        for (var j = 0; j < out.length; j++) {
            var o = out[j] || {};
            parts.push('{"docId":' + (Number(o.docId) || 0)
                + ',"docName":"' + _ftEsc(o.docName)
                + '","docPath":"' + _ftEsc(o.docPath)
                + '","layerId":' + (Number(o.layerId) || 0)
                + ',"layerName":"' + _ftEsc(o.layerName)
                + '","updatedAt":' + (Number(o.updatedAt) || 0) + '}');
        }
        var txt = '{"records":[' + parts.join(",") + ']}';
        var f = new File(_ftRepairNativePath(filePath));
        try {
            var dir = f.parent;
            if (dir && !dir.exists) dir.create();
        } catch (eDir) { }
        f.encoding = "UTF-8";
        f.open("w");
        f.write(txt);
        f.close();
    } catch (eWrite) { }
}

function _ftRepairTargetFindByName(doc, name) {
    var want = String(name || "");
    if (!doc || !want) return null;
    var found = null;
    (function walk(container) {
        try {
            for (var i = 0; i < container.layers.length; i++) {
                if (found) return;
                var L = container.layers[i];
                if (String(L.typename) === "ArtLayer") {
                    if (String(L.name) === want && _ftRepairRootNum(L.name) <= 0) { found = L; return; }
                } else if (String(L.typename) === "LayerSet") {
                    walk(L);
                    if (found) return;
                }
            }
        } catch (eW) { }
    })(doc);
    return found;
}

// 解析「被修补的图层」：优先本次会话记录，其次从插件数据目录的持久化记录里找回；
// 不做“组下方紧邻图层”之类的猜测，避免合并错图层。
function _ftRepairResolveTarget(doc, g, recordPath) {
    if (!doc) return null;
    var target = null;
    var info = null;
    try { info = $.global.__ftRepairLastTarget; } catch (eInfo) { info = null; }
    if (info && Number(info.docId) === Number(doc.id)) {
        target = _ftRepairFindLayerById(doc, Number(info.layerId));
    }
    if (target && String(target.typename) !== "ArtLayer") target = null;
    if (target && _ftRepairRootNum(target.name) > 0) target = null;
    if (target) {
        var tParent = null;
        try { tParent = target.parent; } catch (eTP) { tParent = null; }
        if (tParent === g) target = null;
    }
    if (!target) {
        var recs = _ftRepairTargetRecordsRead(recordPath || FT_REPAIR_TARGET_FILE);
        var did = Number(doc.id) || 0;
        var dn = String(doc.name || "");
        var dp = "";
        try { dp = String(doc.path || ""); } catch (eDp) { dp = ""; }
        var hit = null;
        var hitTime = -1;
        for (var i = 0; i < recs.length; i++) {
            var r = recs[i] || {};
            if (did && Number(r.docId) === did) { hit = r; break; }
            if (dn && String(r.docName) === dn) {
                var samePath = (!r.docPath || !dp || String(r.docPath) === dp);
                if (samePath && (Number(r.updatedAt) || 0) > hitTime) { hit = r; hitTime = Number(r.updatedAt) || 0; }
            }
        }
        if (hit) {
            if (Number(hit.layerId) > 0 && (did === 0 || Number(hit.docId) === did)) {
                target = _ftRepairFindLayerById(doc, Number(hit.layerId));
            }
            if (!target && hit.layerName) target = _ftRepairTargetFindByName(doc, hit.layerName);
            if (target) {
                if (String(target.typename) !== "ArtLayer" || _ftRepairRootNum(target.name) > 0) target = null;
                else {
                    try {
                        $.global.__ftRepairLastTarget = { docId: Number(doc.id), layerId: Number(target.id), layerName: String(target.name || "") };
                    } catch (eCache) { }
                }
            }
        }
    }
    return target;
}

// 全部采用后的合并：把「修补图层」组里的修补选区与被修补的图层合并为一个智能对象
// - 第一次合并：多选修补选区 + 被修补的图层 → 一个内部扁平的智能对象（不嵌套文件夹/智能对象）；
// - 已有智能对象（第二次及以后）：把新的修补选区写入智能对象内部最上层（原有修补选区保留、一起按编号重排）；
// - 智能对象内部：修补选区按序号编号（最新的在最上面），被修补的图层在最下面；
// - 智能对象放回原被修补图层的位置，原「修补图层」文件夹删除；
// - 被修补图层是背景图层 / 上锁图层时先解锁。
function _ftRepairMergeGroupToSmartObject(doc, g, recordPath) {
    if (!doc || !g) return null;
    var recFile = _ftRepairTargetFileFromDir(recordPath);
    var prevDialogs = null;
    try {
        prevDialogs = app.displayDialogs;
        app.displayDialogs = DialogModes.NO;
        _ftRepairRestoreComponentChannels(doc);
        try { g.allLocked = false; } catch (eGl) { }
        _ftRepairUnlockParents(g);

        // 1) 找到「被修补的图层」：开始修补时记录的选中图层（会话缓存 + 持久化记录）
        var target = _ftRepairResolveTarget(doc, g, recFile);

        // 2) 被修补图层已是智能对象（上次合并的）：
        //    不打开智能对象内容（不会出现临时 .psb 文档），把旧智能对象展开成普通图层后，
        //    与新修补选区一起重新合成一个新的智能对象（旧补丁层保留、继续参与编号，不烘入底图）
        var targetIsSO = false;
        try { targetIsSO = !!(target && String(target.kind) === "LayerKind.SMARTOBJECT"); } catch (eKind) { targetIsSO = false; }
        if (targetIsSO) {
            var newPatches = _ftRepairCollectPatchesNewestTop(g);
            if (!newPatches.length) return null;
            _ftRepairUnlockLayer(target);
            _ftRepairUnlockParents(target);
            var prevSoName = "";
            try { prevSoName = String(target.name || ""); } catch (eSoN) { prevSoName = ""; }
            var placeSo = _ftRepairCapturePlacement(target);
            var oldLayers = _ftRepairConvertSmartObjectToLayers(doc, target);
            if (!oldLayers || !oldLayers.length) return null;
            var oldPatches = [];
            var others = [];
            for (var oi = 0; oi < oldLayers.length; oi++) {
                var oldLy = oldLayers[oi];
                if (_ftRepairRootNum(oldLy.name) > 0) oldPatches.push(oldLy);
                else others.push(oldLy);
            }
            // 新补丁（最新在前）+ 旧补丁（原顺序）一起按 top→bottom 重新编号 修补选区1、2、…
            var mergedPatches = newPatches.concat(oldPatches);
            for (var mpi = 0; mpi < mergedPatches.length; mpi++) {
                try { mergedPatches[mpi].name = FT_REPAIR_BASE_NAME + (mpi + 1); } catch (eNmp) { }
                try { mergedPatches[mpi].visible = true; } catch (eVmp) { }
            }
            var soOutName = prevSoName;
            if (!soOutName && others.length) {
                try { soOutName = String(others[others.length - 1].name || ""); } catch (eOn) { soOutName = ""; }
            }
            if (!soOutName) soOutName = FT_REPAIR_GROUP_NAME;
            var mergeAll = mergedPatches.concat(others);
            if (!mergeAll.length) return null;
            _ftRepairRestoreComponentChannels(doc);
            var soRebuilt = _ftRepairMergeLayersIntoFlatSO(doc, mergeAll, soOutName);
            if (!soRebuilt) return null;
            _ftRepairMoveToPlacement(soRebuilt, placeSo, g);
            try { g.remove(); } catch (eRmG2) { }
            try {
                $.global.__ftRepairLastTarget = { docId: Number(doc.id), layerId: Number(soRebuilt.id), layerName: String(soRebuilt.name || "") };
                _ftRepairTargetRecordWrite(recFile, doc, soRebuilt);
            } catch (eRec3) { }
            return soRebuilt;
        }

        // 3) 首次合并（普通图层 / 背景图层 / 上锁图层）
        var base = target;
        var place = null;
        if (target) {
            _ftRepairUnlockLayer(target);
            _ftRepairUnlockParents(target);
            var refLayer = g;
            var targetOutside = false;
            try { targetOutside = !!(target.parent && target.parent !== g); } catch (eRp) { targetOutside = false; }
            if (targetOutside) refLayer = target;
            place = _ftRepairCapturePlacement(refLayer);
            if (place && (place.below === g || place.above === g)) {
                var placeG = _ftRepairCapturePlacement(g);
                if (placeG && (placeG.below || placeG.above || placeG.parent)) place = placeG;
            }
        } else {
            place = _ftRepairCapturePlacement(g);
        }
        // 没有记录时兜底：组内已有非修补选区图层（如用户手动放进来的底图）
        if (!base) {
            for (var bi = g.layers.length - 1; bi >= 0; bi--) {
                var bl = g.layers[bi];
                if (String(bl.typename) === "ArtLayer" && _ftRepairRootNum(bl.name) <= 0) { base = bl; break; }
            }
        }

        // 修补选区（最新的在上）按顺序重新编号：修补选区1、2、…
        var patches = _ftRepairCollectPatchesNewestTop(g);
        if (!patches.length) return null;
        for (var pi = 0; pi < patches.length; pi++) {
            try { patches[pi].name = FT_REPAIR_BASE_NAME + (pi + 1); } catch (eRn) { }
        }
        var baseName = "";
        if (base) { try { baseName = String(base.name || ""); } catch (eBn) { baseName = ""; } }
        if (!baseName) baseName = FT_REPAIR_GROUP_NAME;

        var mergeList = patches.slice(0);
        if (base) mergeList.push(base);
        if (!mergeList.length) return null;

        _ftRepairRestoreComponentChannels(doc);
        var so = _ftRepairMergeLayersIntoFlatSO(doc, mergeList, baseName);
        if (!so) return null;

        _ftRepairMoveToPlacement(so, place, g);
        try { g.remove(); } catch (eRmG) { }
        try {
            $.global.__ftRepairLastTarget = { docId: Number(doc.id), layerId: Number(so.id), layerName: String(so.name || "") };
            _ftRepairTargetRecordWrite(recFile, doc, so);
        } catch (eRec) { }
        return so;
    } catch (e) {
        return null;
    } finally {
        try { if (prevDialogs !== null) app.displayDialogs = prevDialogs; } catch (eD) { }
    }
}

function _ftRepairFindSubFolder(group, name) {
    if (!group) return null;
    try {
        for (var i = 0; i < group.layers.length; i++) {
            var L = group.layers[i];
            if (L.typename === "LayerSet" && String(L.name) === name) return L;
        }
    } catch (e) { }
    return null;
}

// 取「修补选区N_M」中的版本号 M（忽略 [最终] 后缀；不匹配返回 0）
function _ftRepairVersionNumber(name, rootNum) {
    var s = _ftRepairStripFinal(name);
    var prefix = FT_REPAIR_BASE_NAME + rootNum + "_";
    if (s.indexOf(prefix) === 0) {
        var v = parseInt(s.substring(prefix.length), 10);
        if (v > 0) return v;
    }
    return 0;
}

// 「修补图层」组内直接子项（图层/文件夹）按编号 N 升序排列（PS 面板 top→bottom 递增）
function _ftRepairSortRootChildren(group) {
    if (!group) return;
    try {
        var items = [];
        for (var i = 0; i < group.layers.length; i++) items.push(group.layers[i]);
        for (var a = 0; a < items.length; a++) {
            for (var b = a + 1; b < items.length; b++) {
                var ka = _ftRepairRootNum(items[a].name); if (ka <= 0) ka = 0;
                var kb = _ftRepairRootNum(items[b].name); if (kb <= 0) kb = 0;
                // 较新的修补选区（编号大）排前面（top）；非修补选区图层（编号 0）排最后（底部）
                if (kb > ka) { var t = items[a]; items[a] = items[b]; items[b] = t; }
            }
        }
        for (var k = 0; k < items.length; k++) {
            try { items[k].move(group, ElementPlacement.PLACEATEND); } catch (eMv) { }
        }
    } catch (e) { }
}

// 子文件夹内版本图层按版本号升序排列（top→bottom：_1, _2, _3…）
function _ftRepairSortFolderChildren(folder, rootNum) {
    if (!folder) return;
    try {
        var items = [];
        for (var i = 0; i < folder.layers.length; i++) items.push(folder.layers[i]);
        for (var a = 0; a < items.length; a++) {
            for (var b = a + 1; b < items.length; b++) {
                var va = _ftRepairVersionNumber(items[a].name, rootNum); if (va <= 0) va = 999999;
                var vb = _ftRepairVersionNumber(items[b].name, rootNum); if (vb <= 0) vb = 999999;
                if (vb < va) { var t = items[a]; items[a] = items[b]; items[b] = t; }
            }
        }
        for (var k = 0; k < items.length; k++) {
            try { items[k].move(folder, ElementPlacement.PLACEATEND); } catch (eMv2) { }
        }
    } catch (e2) { }
}

// 「修补选区N」文件夹内互斥独显：只显示 target，同文件夹其它版本全部隐藏
function _ftRepairSoloShow(doc, group, target) {
    if (!doc || !target) return;
    try {
        var parent = _ftRepairFindLayerParent(doc, target);
        if (parent && parent !== group) {
            try { parent.visible = true; } catch (ePv) { }
            for (var i = 0; i < parent.layers.length; i++) {
                var sib = parent.layers[i];
                if (sib.typename !== "ArtLayer") continue;
                try { sib.visible = (sib === target); } catch (eSv) { }
            }
        }
    } catch (e) { }
}

function _ftRepairSnapValid(doc, snap) {
    if (!snap) return false;
    try {
        var g = _ftRepairFindGroup(doc);
        if (!g) return false;
        if (snap.groupId && Number(g.id) !== snap.groupId) return false;
        return true;
    } catch (e) { return false; }
}

function _ftRepairRestoreVisibility(doc, g, snap) {
    if (!doc || !g || !snap) return;
    try { g.visible = true; } catch (eG) { }
    var items = snap.items || [];
    // 先恢复文件夹可见性，再恢复图层可见性（避免父文件夹隐藏影响子层属性）
    for (var pass = 0; pass < 2; pass++) {
        for (var i = 0; i < items.length; i++) {
            var it = items[i] || {};
            var isFolder = !!it.isFolder;
            if (pass === 0 && !isFolder) continue;
            if (pass === 1 && isFolder) continue;
            var L = _ftRepairFindAnyLayer(g, it.name);
            if (L) { try { L.visible = !!it.visible; } catch (eL) { } }
        }
    }
    try { g.visible = !!snap.groupVisible; } catch (eGV) { }
}

// 执行会改动可见性的操作前，先退出临时对比/Alt 独显并恢复原状态，避免相互冲突
function _ftRepairClearTemporaryModes(doc) {
    if (!doc) return;
    var g = _ftRepairFindGroup(doc);
    if (g) {
        if (FT_REPAIR_UI_STATE.compareSnap && _ftRepairSnapValid(doc, FT_REPAIR_UI_STATE.compareSnap)) {
            _ftRepairRestoreVisibility(doc, g, FT_REPAIR_UI_STATE.compareSnap);
        }
        if (FT_REPAIR_UI_STATE.altSnap && _ftRepairSnapValid(doc, FT_REPAIR_UI_STATE.altSnap)) {
            _ftRepairRestoreVisibility(doc, g, FT_REPAIR_UI_STATE.altSnap);
        }
    }
    FT_REPAIR_UI_STATE.compareSnap = null;
    FT_REPAIR_UI_STATE.altSnap = null;
}

// 把当前文档的合并可见图层直接保存为 PNG 副本
// asCopy=true：只保存副本到 outPath，不改变当前文档路径、不创建任何临时文档/临时 PSD
function _ftRepairSavePng(doc, outPath) {
    var prevDialogs = null;
    try {
        prevDialogs = app.displayDialogs;
        app.displayDialogs = DialogModes.NO;
        _ftRepairRestoreComponentChannels(doc);
        var png = new PNGSaveOptions();
        png.compression = 6;
        png.interlaced = false;
        doc.saveAs(new File(outPath), png, true, Extension.LOWERCASE);
    } finally {
        try { if (prevDialogs !== null) app.displayDialogs = prevDialogs; } catch (eD) { }
    }
}

// 导出选区蒙版 PNG（白=选区，黑=其它）：
// 在当前文档临时建一个蒙版图层，导出后立刻删掉——不新建任何文档、不留残余图层；
// 整个准备过程已经被 ps_repairPrepare 包进一次 suspendHistory，Ctrl+Z 不会停在中间步骤。
function _ftRepairExportMaskPng(doc, channelName, maskPath) {
    var prevDialogs = null;
    var prevUnits = null;
    var prevLayer = null;
    var maskLayer = null;
    try { prevLayer = doc.activeLayer; } catch (ePrev) { prevLayer = null; }
    try {
        prevDialogs = app.displayDialogs;
        prevUnits = app.preferences.rulerUnits;
        app.displayDialogs = DialogModes.NO;
        app.preferences.rulerUnits = Units.PIXELS;
        _ftRepairRestoreComponentChannels(doc);

        var ch = _ftRepairGetChannel(doc, channelName);
        if (!ch) throw new Error("没有选区缓存通道，无法导出蒙版");

        maskLayer = doc.artLayers.add();
        maskLayer.name = "__ft_lama_mask_tmp__";
        maskLayer.move(doc, ElementPlacement.PLACEATBEGINNING);
        doc.activeLayer = maskLayer;
        var black = new SolidColor();
        black.rgb.red = 0; black.rgb.green = 0; black.rgb.blue = 0;
        var white = new SolidColor();
        white.rgb.red = 255; white.rgb.green = 255; white.rgb.blue = 255;
        doc.selection.selectAll();
        doc.selection.fill(black, ColorBlendMode.NORMAL, 100, false);
        doc.selection.load(ch, SelectionType.REPLACE);
        doc.selection.fill(white, ColorBlendMode.NORMAL, 100, false);
        try { doc.selection.deselect(); } catch (eDe) { }
        _ftRepairRestoreComponentChannels(doc);
        _ftRepairSavePng(doc, maskPath);
    } finally {
        try { if (maskLayer) doc.activeLayer = maskLayer; } catch (eAct) { }
        try { if (maskLayer) maskLayer.remove(); } catch (eRm) { }
        try { if (prevLayer) doc.activeLayer = prevLayer; } catch (eBack) { }
        _ftRepairRestoreComponentChannels(doc);
        try { if (prevUnits !== null) app.preferences.rulerUnits = prevUnits; } catch (eU) { }
        try { if (prevDialogs !== null) app.displayDialogs = prevDialogs; } catch (eD) { }
    }
}

// 准备修补（入口）：把建通道 / 存选区 / 载入选区 / 删旧通道这些文档操作包进一步历史记录
// （doc.suspendHistory），用户按 Ctrl+Z 不会卡在这些中间步骤上；
// suspendHistory 无法传参/返回值，参数与结果通过 $.global 中转，失败时直接执行实现。
function ps_repairPrepare(payloadJson) {
    var arg = String(payloadJson === undefined || payloadJson === null ? "" : payloadJson);
    var wrapped = false;
    try {
        if (app.documents.length > 0) {
            $.global.__ftRepairPrepareArg = arg;
            $.global.__ftRepairPrepareOut = null;
            app.activeDocument.suspendHistory("修补选区导出", "__ftRepairPrepareSuspended()");
            wrapped = true;
        }
    } catch (eSus) { wrapped = false; }
    if (wrapped && $.global.__ftRepairPrepareOut !== null && $.global.__ftRepairPrepareOut !== undefined) {
        return String($.global.__ftRepairPrepareOut);
    }
    return _ftRepairPrepareImpl(arg);
}

function __ftRepairPrepareSuspended() {
    $.global.__ftRepairPrepareOut = _ftRepairPrepareImpl($.global.__ftRepairPrepareArg);
}

// 准备修补：缓存选区 → 导出整幅原图 + 选区蒙版（全程不新建文档）
// payload: { exportDir }
function _ftRepairPrepareImpl(payloadJson) {
    var res = {
        ok: false, reason: "", message: "",
        docName: "", docWidth: 0, docHeight: 0, resolution: 72,
        selectionBounds: [], exportRect: [], origin: [0, 0],
        imagePath: "", maskPath: "", channelName: FT_REPAIR_SEL_CHANNEL
    };
    var prevDialogs = null;
    try {
        var data = _ftRepairParsePayload(payloadJson);
        if (!data) {
            res.reason = "bad-json";
            res.message = "无法解析修补请求";
            return _ftStringify(res);
        }
        if (app.documents.length === 0) {
            res.reason = "no-doc";
            return _ftStringify(res);
        }
        var doc = app.activeDocument;
        prevDialogs = app.displayDialogs;
        app.displayDialogs = DialogModes.NO;
        // 使用修补图像必须先在 Photoshop 中选中一个图层（不能是图层组/空选）
        var actLayer = null;
        try { actLayer = doc.activeLayer; } catch (eAct0) { actLayer = null; }
        if (!actLayer || String(actLayer.typename) !== "ArtLayer") {
            res.reason = "no-active-layer";
            res.message = "请先在 Photoshop 中选中一个图层";
            return _ftStringify(res);
        }
        // 开始修补前：如果被修补的图层是背景图层 / 上锁图层，先解锁再继续
        try { _ftRepairUnlockLayer(actLayer); _ftRepairUnlockParents(actLayer); } catch (eUnlockPre) { }
        try {
            var preGrp = _ftRepairFindGroup(doc);
            if (preGrp) { _ftRepairUnlockParents(preGrp); try { preGrp.allLocked = false; } catch (ePreG) { } }
        } catch (ePreGrp) { }
        // 记住「被修补的图层」（修补时 PS 里选中的图层）：全部采用时与修补选区一起合并成智能对象        
        try {
            $.global.__ftRepairLastTarget = {
                docId: Number(doc.id),
                layerId: Number(actLayer.id),
                layerName: String(actLayer.name || "")
            };
        } catch (eRecT) { }
        try { res.resolution = Number(doc.resolution) || 72; } catch (eRes) { res.resolution = 72; }
        var docW = 0, docH = 0;
        try { docW = Math.round(Number(doc.width.as("px"))); } catch (eW) { docW = 0; }
        try { docH = Math.round(Number(doc.height.as("px"))); } catch (eH) { docH = 0; }
        if (docW <= 0 || docH <= 0) {
            res.reason = "bad-doc";
            res.message = "当前文档尺寸无效";
            return _ftStringify(res);
        }

        var exportDir = String(data.exportDir || "").replace(/\\/g, "/").replace(/\/+$/, "");
        if (!exportDir) {
            res.reason = "no-export-dir";
            res.message = "缺少导出目录";
            return _ftStringify(res);
        }
        var folder = new Folder(exportDir);
        if (!folder.exists) {
            try { folder.create(); } catch (eMk) { }
        }
        // 记录「开始修补时选中的图层」→ 插件 data/repair/repair-target.json，
        // 后续全部采用在面板重载 / 重启 Photoshop 后也能找回这个图层来创建智能对象
        try { _ftRepairTargetRecordWrite(exportDir + "/repair-target.json", doc, actLayer); } catch (eTargetRec) { }

        // 1) 检查并缓存当前选区（不规律选区也能正确导出）
        var hasSel = false;
        try {
            var sb = doc.selection.bounds;
            if (sb && sb.length >= 4) hasSel = true;
        } catch (eSel) { hasSel = false; }
        if (!hasSel) {
            res.reason = "no-selection";
            return _ftStringify(res);
        }
        var ch = _ftRepairGetChannel(doc, FT_REPAIR_SEL_CHANNEL);
        if (ch) {
            _ftRepairRestoreComponentChannels(doc);
            try { ch.remove(); } catch (eRmOld) { }
        }
        _ftRepairRestoreComponentChannels(doc);
        ch = doc.channels.add();
        ch.name = FT_REPAIR_SEL_CHANNEL;
        try { ch.kind = ChannelType.SELECTEDAREA; } catch (eKind) { }
        doc.selection.store(ch, SelectionType.REPLACE);
        try { ch.visible = false; } catch (eVis) { }
        _ftRepairRestoreComponentChannels(doc);

        var b = doc.selection.bounds;
        var x1 = Math.round(Number(b[0].as("px")));
        var y1 = Math.round(Number(b[1].as("px")));
        var x2 = Math.round(Number(b[2].as("px")));
        var y2 = Math.round(Number(b[3].as("px")));

        res.docName = String(doc.name || "");
        res.docWidth = docW;
        res.docHeight = docH;
        res.selectionBounds = [x1, y1, x2, y2];
        // 直接导出整幅文档（不新建任何文档）：服务端按蒙版 bbox + ctx 自己裁窗口
        res.exportRect = [0, 0, docW, docH];
        res.origin = [0, 0];
        var maskPath = exportDir + "/mask.png";
        var imagePath = exportDir + "/roi.png";
        res.maskPath = maskPath;
        res.imagePath = imagePath;

        // 2) 原图 PNG（整幅 saveAs 副本）+ 蒙版 PNG（临时蒙版图层导出后立刻删掉），都不新建文档
        _ftRepairSavePng(doc, imagePath);
        _ftRepairExportMaskPng(doc, FT_REPAIR_SEL_CHANNEL, maskPath);

        // 3) 恢复原活动图层，并让缓存选区处于选中状态，方便继续操作
        try { if (actLayer) doc.activeLayer = actLayer; } catch (eActBack) { }
        try { doc.selection.load(ch, SelectionType.REPLACE); } catch (eLoad) { }
        res.ok = true;
        return _ftStringify(res);
    } catch (e) {
        res.ok = false;
        res.reason = res.reason || "exception";
        res.message = _ftOcrErrMsg(e);
        return _ftStringify(res);
    } finally {
        try { if (prevDialogs !== null) app.displayDialogs = prevDialogs; } catch (eD) { }
    }
}

// 把服务端返回的 RGBA 修复结果直接放进当前文档（全程不打开任何新文档）：
// 用 ActionManager "plc "(Place) 把 PNG 嵌入当前文档 → 栅格化为普通像素图层
// payload: { outputPath, pasteRect:[x1,y1,x2,y2], layerName }
function ps_repairApply(payloadJson) {
    var res = {
        ok: false, reason: "", message: "",
        layerId: 0, layerName: "", bounds: [], rasterized: false
    };
    var prevDialogs = null;
    var newLayer = null;
    try {
        var data = _ftRepairParsePayload(payloadJson);
        if (!data) {
            res.reason = "bad-json";
            return _ftStringify(res);
        }
        if (app.documents.length === 0) {
            res.reason = "no-doc";
            return _ftStringify(res);
        }
        var outputPath = String(data.outputPath || "");
        if (!outputPath) {
            res.reason = "no-output";
            res.message = "缺少修复结果文件";
            return _ftStringify(res);
        }
        var f = new File(outputPath);
        if (!f.exists) {
            res.reason = "no-output-file";
            res.message = "修复结果文件不存在：" + outputPath;
            return _ftStringify(res);
        }
        var pasteRect = data.pasteRect || [];
        if (pasteRect.length < 4) {
            res.reason = "bad-rect";
            return _ftStringify(res);
        }
        var dx0 = Number(pasteRect[0]) || 0;
        var dy0 = Number(pasteRect[1]) || 0;
        var regenName = String(data.regenLayerName || data.replaceLayerName || "");

        var doc = app.activeDocument;
        prevDialogs = app.displayDialogs;
        app.displayDialogs = DialogModes.NO;
        _ftRepairRestoreComponentChannels(doc);
        // 若有临时对比/Alt 独显，先恢复原可见性再贴回
        _ftRepairClearTemporaryModes(doc);

        // 确保当前选区已缓存在通道中（正常流程 prepare 已缓存；直接调用 apply 时也要保住选区）
        var selCh = _ftRepairGetChannel(doc, FT_REPAIR_SEL_CHANNEL);
        if (!selCh) {
            var hasSelNow = false;
            try {
                var sbNow = doc.selection.bounds;
                if (sbNow && sbNow.length >= 4) hasSelNow = true;
            } catch (eSB) { hasSelNow = false; }
            if (hasSelNow) {
                _ftRepairRestoreComponentChannels(doc);
                selCh = doc.channels.add();
                selCh.name = FT_REPAIR_SEL_CHANNEL;
                try { selCh.kind = ChannelType.SELECTEDAREA; } catch (eKind2) { }
                doc.selection.store(selCh, SelectionType.REPLACE);
                try { selCh.visible = false; } catch (eVis2) { }
            }
        }
        // 关键：文档存在活动选区时 placeEvent 定位会异常（栅格化后内容偏 1px），
        // 先取消选区再 Place，贴回完成后从缓存通道恢复选区。
        try { doc.selection.deselect(); } catch (eDesel) { }
        _ftRepairRestoreComponentChannels(doc);

        // 把活动图层设为顶层普通图层，保证 Place 新建的图层落在顶层而不是钻进某个组里
        try {
            var topLayerRef = null;
            for (var ti = 0; ti < doc.layers.length; ti++) {
                if (doc.layers[ti].typename === "ArtLayer") { topLayerRef = doc.layers[ti]; break; }
            }
            if (topLayerRef) doc.activeLayer = topLayerRef;
        } catch (eTop) { }

        // Place：把 PNG 直接嵌入当前文档（不新建文档）。
        // 注意：必须用 stringIDToTypeID("placeEvent")；charIDToTypeID("plc ") 在部分 PS 版本会报"命令未知"。
        // Place 默认居中，随后按 bounds 对齐到 pasteRect。
        var pd = new ActionDescriptor();
        pd.putPath(charIDToTypeID("null"), f);
        executeAction(stringIDToTypeID("placeEvent"), pd, DialogModes.NO);
        newLayer = doc.activeLayer;

        // 先在智能对象阶段对齐到 pasteRect 左上角，再栅格化：
        // 若先栅格化再平移，在部分文档视图状态下栅格化时的亚像素/取整会把内容整体偏 1px。
        var lb0 = newLayer.bounds;
        var lbx0 = Number(lb0[0].as("px"));
        var lby0 = Number(lb0[1].as("px"));
        var tdx0 = dx0 - lbx0;
        var tdy0 = dy0 - lby0;
        if (Math.abs(tdx0) > 0.01 || Math.abs(tdy0) > 0.01) {
            newLayer.translate(UnitValue(tdx0, "px"), UnitValue(tdy0, "px"));
        }

        // 栅格化为普通像素图层（避免智能对象引用临时 PNG）
        try {
            var rd = new ActionDescriptor();
            var rr = new ActionReference();
            rr.putEnumerated(charIDToTypeID("Lyr "), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
            rd.putReference(charIDToTypeID("null"), rr);
            executeAction(charIDToTypeID("Rsts"), rd, DialogModes.NO);
            res.rasterized = true;
        } catch (eRaster) {
            try { newLayer.rasterize(RasterizeType.ENTIRELAYER); res.rasterized = true; } catch (eRaster2) { }
        }

        newLayer.visible = true;
        try { newLayer.opacity = 100; } catch (eOp) { }
        try { newLayer.blendMode = BlendMode.NORMAL; } catch (eBm) { }

        // 栅格化后再做一次整数校正（对齐到 pasteRect 左上角，允许负坐标 / 超出画布）
        var lb = newLayer.bounds;
        var lbx = Number(lb[0].as("px"));
        var lby = Number(lb[1].as("px"));
        var tdx = dx0 - lbx;
        var tdy = dy0 - lby;
        if (Math.abs(tdx) > 0.01 || Math.abs(tdy) > 0.01) {
            newLayer.translate(UnitValue(tdx, "px"), UnitValue(tdy, "px"));
        }

        // 命名与归组：
        // - 普通修补：新建「修补选区N」图层（N = 现有最大编号+1），放进「修补图层」组，按 N 升序排列；
        // - 重新修补：为对应「修补选区N」创建/复用子文件夹，旧图层收进并命名为「修补选区N_1」，
        //   新结果继续递增为「修补选区N_2」「_3」… 放入同一文件夹；旧版本全部隐藏、新版本可见，便于逐一对比。
        var grp = _ftRepairEnsureGroup(doc);
        var finalName = "";
        var folderName = "";
        var targetLayer = null;
        var targetFolder = null;
        var rootNum = 0;

        if (regenName) {
            try {
                // 重新修补目标可以是外层「修补选区N」文件夹（追加新版本），也可以是图层
                var regenFolder = _ftRepairFindSubFolder(grp, regenName);
                if (regenFolder) {
                    var rfpn = _ftRepairParseName(regenFolder.name);
                    if (rfpn) { rootNum = rfpn.root; targetFolder = regenFolder; targetLayer = regenFolder; }
                }
                if (!targetLayer) {
                    targetLayer = _ftRepairFindArtLayer(grp, regenName);
                    if (!targetLayer) targetLayer = _ftRepairFindArtLayer(doc, regenName);
                }
            } catch (eFindT) { targetLayer = null; }
        }

        if (targetLayer) {
            try {
                var isFolderTarget = false;
                try { isFolderTarget = (targetLayer.typename === "LayerSet"); } catch (eTgt) { }
                var parent = _ftRepairFindLayerParent(doc, targetLayer);
                if (!isFolderTarget && parent && parent !== grp) {
                    var psn = _ftRepairParseName(parent.name);
                    if (psn) { rootNum = psn.root; targetFolder = parent; }
                }
                if (!rootNum) {
                    var tpn = _ftRepairParseName(targetLayer.name);
                    if (tpn) rootNum = tpn.root;
                }
                if (!rootNum) rootNum = _ftRepairMaxRootNumber(grp) + 1;
                folderName = FT_REPAIR_BASE_NAME + rootNum;
                if (!targetFolder) {
                    targetFolder = _ftRepairFindSubFolder(grp, folderName);
                    if (!targetFolder) {
                        targetFolder = grp.layerSets.add();
                        try { targetFolder.name = folderName; } catch (eFN) { }
                    }
                }
                // 把原图层收进该文件夹，并统一版本命名（目标是文件夹时无需移动）
                if (!isFolderTarget && parent !== targetFolder) {
                    try { targetLayer.move(targetFolder, ElementPlacement.PLACEATEND); } catch (eMvOld) { }
                }
                var oldWasFinal = isFolderTarget ? false : _ftRepairIsFinalName(targetLayer.name);
                var oldFinalTag = oldWasFinal ? FT_REPAIR_FINAL_TAG : "";
                var oldVer = isFolderTarget ? 0 : _ftRepairVersionNumber(targetLayer.name, rootNum);
                if (!isFolderTarget && oldVer <= 0) {
                    var baseName = FT_REPAIR_BASE_NAME + rootNum + "_1";
                    var dupBase = false;
                    try {
                        for (var di = 0; di < targetFolder.layers.length; di++) {
                            if (targetFolder.layers[di] !== targetLayer && _ftRepairStripFinal(String(targetFolder.layers[di].name)) === baseName) { dupBase = true; break; }
                        }
                    } catch (eDupB) { }
                    if (dupBase) {
                        var nv0 = 1;
                        while (nv0 < 1000) {
                            var cn = FT_REPAIR_BASE_NAME + rootNum + "_" + nv0;
                            var du = false;
                            for (var dj = 0; dj < targetFolder.layers.length; dj++) {
                                if (targetFolder.layers[dj] !== targetLayer && _ftRepairStripFinal(String(targetFolder.layers[dj].name)) === cn) { du = true; break; }
                            }
                            if (!du) { targetLayer.name = cn + oldFinalTag; break; }
                            nv0++;
                        }
                    } else {
                        targetLayer.name = baseName + oldFinalTag;
                    }
                }
                // 新版本号 = 文件夹内最大版本 + 1
                var maxVer = 0;
                try {
                    for (var vi = 0; vi < targetFolder.layers.length; vi++) {
                        var vv = _ftRepairVersionNumber(targetFolder.layers[vi].name, rootNum);
                        if (vv > maxVer) maxVer = vv;
                    }
                } catch (eMaxV) { }
                var newVer = maxVer + 1;
                finalName = FT_REPAIR_BASE_NAME + rootNum + "_" + newVer;
                // 旧版本隐藏、文件夹显示，只显示新结果（修补完成后默认显示最新生成的项）
                try {
                    for (var hj = 0; hj < targetFolder.layers.length; hj++) {
                        try { targetFolder.layers[hj].visible = false; } catch (eHv) { }
                    }
                } catch (eHide) { }
                try { targetFolder.visible = true; } catch (eFv) { }
            } catch (eRegenPrep) { }
        }

        if (!finalName) {
            rootNum = _ftRepairMaxRootNumber(grp) + 1;
            finalName = FT_REPAIR_BASE_NAME + rootNum;
        }

        try { newLayer.name = finalName; } catch (eName) { }
        _ftOcrSetLayerColor(newLayer, "blue");

        if (targetLayer && targetFolder) {
            try { newLayer.move(targetFolder, ElementPlacement.PLACEATEND); } catch (eMvN1) {
                try { newLayer.move(targetFolder, ElementPlacement.INSIDE); } catch (eMvN2) { }
            }
            _ftRepairSortFolderChildren(targetFolder, rootNum);
        } else {
            try { newLayer.move(grp, ElementPlacement.PLACEATEND); } catch (eMv1) {
                try { newLayer.move(grp, ElementPlacement.INSIDE); } catch (eMv2) { }
            }
        }
        _ftRepairSortRootChildren(grp);
        try { grp.move(doc, ElementPlacement.PLACEATBEGINNING); } catch (eMvG) { }

        // 从缓存通道恢复选区（Place 前取消过选区，避免 1px 偏移）
        try {
            if (selCh) {
                _ftRepairRestoreComponentChannels(doc);
                doc.selection.load(selCh, SelectionType.REPLACE);
            }
        } catch (eSel) { }
        try { doc.activeLayer = newLayer; } catch (eAct) { }
        // 选区已恢复，临时缓存通道清理掉保持文档干净
        try {
            var selCh2 = _ftRepairGetChannel(doc, FT_REPAIR_SEL_CHANNEL);
            if (selCh2) {
                _ftRepairRestoreComponentChannels(doc);
                selCh2.remove();
            }
        } catch (eSelRm) { }

        var nb = newLayer.bounds;
        res.ok = true;
        res.layerId = Number(newLayer.id) || 0;
        res.layerName = String(newLayer.name);
        res.folderName = folderName;
        res.regen = !!(targetLayer && targetFolder);
        res.bounds = [
            Math.round(Number(nb[0].as("px"))), Math.round(Number(nb[1].as("px"))),
            Math.round(Number(nb[2].as("px"))), Math.round(Number(nb[3].as("px")))
        ];
        return _ftStringify(res);
    } catch (e) {
        if (newLayer) {
            try { newLayer.remove(); } catch (eRm) { }
        }
        res.ok = false;
        res.reason = res.reason || "exception";
        res.message = _ftOcrErrMsg(e);
        return _ftStringify(res);
    } finally {
        try { if (prevDialogs !== null) app.displayDialogs = prevDialogs; } catch (eD) { }
    }
}

// ---------- 修补图层面板接口：列表 / 显隐 / 激活并框选对应选区 ----------

function _ftRepairBuildListItem(L) {
    var isFolder = false;
    try { isFolder = (L.typename === "LayerSet"); } catch (eT) { }
    if (isFolder) {
        var fname = String(L.name);
        var frec = { type: "folder", name: fname, visible: !!L.visible, id: 0, children: [], isFinal: false, finalName: "" };
        try { frec.id = Number(L.id) || 0; } catch (eFid) { }
        try {
            for (var j = 0; j < L.layers.length; j++) {
                var C = L.layers[j];
                if (C.typename !== "ArtLayer") continue;
                var cname = String(C.name);
                var cfin = _ftRepairIsFinalName(cname);
                var crec = { type: "layer", name: cname, visible: !!C.visible, id: 0, isFinal: cfin };
                try { crec.id = Number(C.id) || 0; } catch (eCid) { }
                if (cfin) { frec.isFinal = true; frec.finalName = cname; }
                frec.children.push(crec);
            }
        } catch (eCh) { }
        return frec;
    }
    var name = String(L.name);
    var rec = { type: "layer", name: name, visible: !!L.visible, id: 0, isFinal: _ftRepairIsFinalName(name) };
    try { rec.id = Number(L.id) || 0; } catch (eId) { }
    return rec;
}

function _ftRepairListLayersData(doc) {
    var res = {
        ok: true, reason: "", message: "",
        docName: "", groupName: FT_REPAIR_GROUP_NAME, hasGroup: false, layers: [],
        groupVisible: true
    };
    if (!doc) return res;
    try { res.docName = String(doc.name || ""); } catch (e0) { }
    var g = _ftRepairFindGroup(doc);
    if (!g) return res;
    res.hasGroup = true;
    try { res.groupVisible = !!g.visible; } catch (eGV) { }
    try {
        for (var i = 0; i < g.layers.length; i++) {
            res.layers.push(_ftRepairBuildListItem(g.layers[i]));
        }
    } catch (e1) { }
    return res;
}

function _ftRepairCopyLayerList(res, doc) {
    var d = _ftRepairListLayersData(doc);
    res.layers = d.layers || [];
    res.hasGroup = !!d.hasGroup;
    res.groupName = d.groupName;
    res.docName = d.docName;
    res.groupVisible = !!d.groupVisible;
    return res;
}

function ps_repairListLayers(payloadJson) {
    var res = { ok: false, reason: "", message: "", docName: "", groupName: FT_REPAIR_GROUP_NAME, hasGroup: false, layers: [] };
    try {
        if (app.documents.length === 0) { res.ok = true; res.reason = "no-doc"; return _ftStringify(res); }
        var doc = app.activeDocument;
        var d = _ftRepairListLayersData(doc);
        d.ok = true;
        return _ftStringify(d);
    } catch (e) {
        res.ok = false; res.reason = "exception"; res.message = _ftOcrErrMsg(e);
        return _ftStringify(res);
    }
}

function ps_repairSetLayerVisible(payloadJson) {
    var res = { ok: false, reason: "", message: "", docName: "", groupName: FT_REPAIR_GROUP_NAME, hasGroup: false, layers: [] };
    var prevDialogs = null;
    try {
        var data = _ftRepairParsePayload(payloadJson);
        if (!data) { res.reason = "bad-json"; return _ftStringify(res); }
        if (app.documents.length === 0) { res.reason = "no-doc"; return _ftStringify(res); }
        var name = String(data.name || "");
        if (!name) { res.reason = "no-layer"; return _ftStringify(res); }
        var doc = app.activeDocument;
        var g = _ftRepairFindGroup(doc);
        if (!g) { res.reason = "no-layer"; return _ftStringify(res); }
        var target = _ftRepairFindAnyLayer(g, name);
        if (!target) { res.reason = "no-layer"; return _ftStringify(res); }
        prevDialogs = app.displayDialogs;
        app.displayDialogs = DialogModes.NO;
        _ftRepairClearTemporaryModes(doc);
        target.visible = !!data.visible;
        if (data.solo && target.visible) {
            _ftRepairSoloShow(doc, g, target);
        }
        res.ok = true;
        _ftRepairCopyLayerList(res, doc);
        return _ftStringify(res);
    } catch (e) {
        res.ok = false; res.reason = res.reason || "exception"; res.message = _ftOcrErrMsg(e);
        return _ftStringify(res);
    } finally {
        try { if (prevDialogs !== null) app.displayDialogs = prevDialogs; } catch (eD) { }
    }
}

// 激活指定修补图层，并用其透明度加载为当前选区（框选该图层对应的修补区域）
function ps_repairActivateLayer(payloadJson) {
    var res = { ok: false, reason: "", message: "", docName: "", groupName: FT_REPAIR_GROUP_NAME, hasGroup: false, layers: [], selectionBounds: [] };
    var prevDialogs = null;
    try {
        var data = _ftRepairParsePayload(payloadJson);
        if (!data) { res.reason = "bad-json"; return _ftStringify(res); }
        if (app.documents.length === 0) { res.reason = "no-doc"; return _ftStringify(res); }
        var name = String(data.name || "");
        if (!name) { res.reason = "no-layer"; return _ftStringify(res); }
        var doc = app.activeDocument;
        var g = _ftRepairFindGroup(doc);
        if (!g) { res.reason = "no-layer"; return _ftStringify(res); }
        var target = _ftRepairFindArtLayer(g, name);
        if (!target) { res.reason = "no-layer"; return _ftStringify(res); }
        prevDialogs = app.displayDialogs;
        app.displayDialogs = DialogModes.NO;
        _ftRepairRestoreComponentChannels(doc);
        _ftRepairClearTemporaryModes(doc);
        // 若该图层在「修补选区N」文件夹内：互斥独显，点谁就只显示谁
        _ftRepairSoloShow(doc, g, target);
        try { doc.activeLayer = target; } catch (eAct) { }
        // 用 ActionManager 载入当前图层透明度为选区：
        // 注意 doc.selection.load(ArtLayer, ...) 在部分 PS 版本会报「非法参数」，必须走 setd/Trsp。
        var selLoaded = false;
        try {
            var desc = new ActionDescriptor();
            var ref = new ActionReference();
            ref.putProperty(charIDToTypeID("Chnl"), charIDToTypeID("fsel"));
            desc.putReference(charIDToTypeID("null"), ref);
            var ref2 = new ActionReference();
            ref2.putEnumerated(charIDToTypeID("Chnl"), charIDToTypeID("Chnl"), charIDToTypeID("Trsp"));
            desc.putReference(charIDToTypeID("T   "), ref2);
            executeAction(charIDToTypeID("setd"), desc, DialogModes.NO);
            selLoaded = true;
        } catch (eSelTrsp) { selLoaded = false; }
        if (!selLoaded) {
            try { doc.selection.load(target, SelectionType.REPLACE); selLoaded = true; } catch (eSel2) { selLoaded = false; }
        }
        try {
            var b = doc.selection.bounds;
            res.selectionBounds = [
                Math.round(Number(b[0].as("px"))), Math.round(Number(b[1].as("px"))),
                Math.round(Number(b[2].as("px"))), Math.round(Number(b[3].as("px")))
            ];
        } catch (eB) { res.selectionBounds = []; }
        if (!selLoaded || !res.selectionBounds || res.selectionBounds.length < 4) {
            res.ok = false;
            res.reason = "no-layer-selection";
            res.message = "无法从图层「" + name + "」读取选区（图层可能为空）";
            res.layerName = name;
            _ftRepairCopyLayerList(res, doc);
            return _ftStringify(res);
        }
        res.ok = true;
        res.layerName = name;
        _ftRepairCopyLayerList(res, doc);
        return _ftStringify(res);
    } catch (e) {
        res.ok = false; res.reason = res.reason || "exception"; res.message = _ftOcrErrMsg(e);
        return _ftStringify(res);
    } finally {
        try { if (prevDialogs !== null) app.displayDialogs = prevDialogs; } catch (eD) { }
    }
}

// ---------- 修补对比原图 / Alt 独显 / 设为最终版 ----------

// 修补对比原图：临时隐藏整个「修补图层」组，露出原图；快照由面板保存，恢复时随 stop 传回
function ps_repairCompareStart(payloadJson) {
    var res = { ok: false, reason: "", message: "", active: false, docName: "", groupName: FT_REPAIR_GROUP_NAME, hasGroup: false, layers: [], groupVisible: false };
    var prevDialogs = null;
    try {
        if (app.documents.length === 0) { res.reason = "no-doc"; return _ftStringify(res); }
        var doc = app.activeDocument;
        var g = _ftRepairFindGroup(doc);
        if (!g) { res.reason = "no-layer"; return _ftStringify(res); }
        prevDialogs = app.displayDialogs;
        app.displayDialogs = DialogModes.NO;
        try { g.visible = false; } catch (eHide) { }
        res.ok = true;
        res.active = true;
        _ftRepairCopyLayerList(res, doc);
        return _ftStringify(res);
    } catch (e) {
        res.ok = false; res.reason = res.reason || "exception"; res.message = _ftOcrErrMsg(e);
        return _ftStringify(res);
    } finally {
        try { if (prevDialogs !== null) app.displayDialogs = prevDialogs; } catch (eD) { }
    }
}

function ps_repairCompareStop(payloadJson) {
    var res = { ok: false, reason: "", message: "", active: false, docName: "", groupName: FT_REPAIR_GROUP_NAME, hasGroup: false, layers: [], groupVisible: true };
    var prevDialogs = null;
    try {
        var data = _ftRepairParsePayload(payloadJson) || {};
        if (app.documents.length === 0) { res.reason = "no-doc"; return _ftStringify(res); }
        var doc = app.activeDocument;
        var g = _ftRepairFindGroup(doc);
        prevDialogs = app.displayDialogs;
        app.displayDialogs = DialogModes.NO;
        if (g && data && data.snapshot) {
            _ftRepairRestoreVisibility(doc, g, data.snapshot);
        } else if (g) {
            try { g.visible = true; } catch (eShow) { }
        }
        res.ok = true;
        res.active = false;
        _ftRepairCopyLayerList(res, doc);
        return _ftStringify(res);
    } catch (e) {
        res.ok = false; res.reason = res.reason || "exception"; res.message = _ftOcrErrMsg(e);
        return _ftStringify(res);
    } finally {
        try { if (prevDialogs !== null) app.displayDialogs = prevDialogs; } catch (eD) { }
    }
}

// Alt 独显：按住 Alt 时仅显示指定修补图层（原可见性快照由面板保存，松开后随 stop 传回恢复）
function ps_repairAltSoloStart(payloadJson) {
    var res = { ok: false, reason: "", message: "", active: false, name: "", docName: "", groupName: FT_REPAIR_GROUP_NAME, hasGroup: false, layers: [] };
    var prevDialogs = null;
    try {
        var data = _ftRepairParsePayload(payloadJson);
        if (!data) { res.reason = "bad-json"; return _ftStringify(res); }
        if (app.documents.length === 0) { res.reason = "no-doc"; return _ftStringify(res); }
        var name = String(data.name || "");
        if (!name) { res.reason = "no-layer"; return _ftStringify(res); }
        var doc = app.activeDocument;
        var g = _ftRepairFindGroup(doc);
        if (!g) { res.reason = "no-layer"; return _ftStringify(res); }
        var target = _ftRepairFindAnyLayer(g, name);
        if (!target) { res.reason = "no-layer"; return _ftStringify(res); }
        prevDialogs = app.displayDialogs;
        app.displayDialogs = DialogModes.NO;
        try { g.visible = true; } catch (eGV) { }
        if (String(target.typename) === "LayerSet") {
            // 目标是「修补选区N」文件夹：只显示这个文件夹（保留文件夹内各版本原有显隐）
            for (var fi = 0; fi < g.layers.length; fi++) {
                try { g.layers[fi].visible = (g.layers[fi] === target); } catch (eFL) { }
            }
            try { target.visible = true; } catch (eFV) { }
        } else {
            var parent = _ftRepairFindLayerParent(doc, target);
            for (var i = 0; i < g.layers.length; i++) {
                var L = g.layers[i];
                var keep = false;
                if (parent && parent !== g) keep = (L === parent);
                else keep = (L === target);
                try { L.visible = keep; } catch (eL) { }
            }
            if (parent && parent !== g) {
                try { parent.visible = true; } catch (eP) { }
                for (var j = 0; j < parent.layers.length; j++) {
                    var C = parent.layers[j];
                    if (C.typename !== "ArtLayer") continue;
                    try { C.visible = (C === target); } catch (eC) { }
                }
            }
        }
        res.ok = true;
        res.active = true;
        res.name = name;
        res.layerName = name;
        _ftRepairCopyLayerList(res, doc);
        return _ftStringify(res);
    } catch (e) {
        res.ok = false; res.reason = res.reason || "exception"; res.message = _ftOcrErrMsg(e);
        return _ftStringify(res);
    } finally {
        try { if (prevDialogs !== null) app.displayDialogs = prevDialogs; } catch (eD) { }
    }
}

function ps_repairAltSoloStop(payloadJson) {
    var res = { ok: false, reason: "", message: "", active: false, docName: "", groupName: FT_REPAIR_GROUP_NAME, hasGroup: false, layers: [] };
    var prevDialogs = null;
    try {
        var data = _ftRepairParsePayload(payloadJson) || {};
        if (app.documents.length === 0) { res.reason = "no-doc"; return _ftStringify(res); }
        var doc = app.activeDocument;
        var g = _ftRepairFindGroup(doc);
        prevDialogs = app.displayDialogs;
        app.displayDialogs = DialogModes.NO;
        if (g && data && data.snapshot) {
            _ftRepairRestoreVisibility(doc, g, data.snapshot);
        }
        res.ok = true;
        res.active = false;
        _ftRepairCopyLayerList(res, doc);
        return _ftStringify(res);
    } catch (e) {
        res.ok = false; res.reason = res.reason || "exception"; res.message = _ftOcrErrMsg(e);
        return _ftStringify(res);
    } finally {
        try { if (prevDialogs !== null) app.displayDialogs = prevDialogs; } catch (eD) { }
    }
}

// ---------- 采用 / 全部采用 相关接口 ----------

// 清掉历史遗留的 [最终] 后缀
function _ftRepairCleanOldFinal(layer) {
    if (!layer) return;
    try {
        var s = String(layer.name || "");
        if (_ftRepairIsFinalName(s)) layer.name = _ftRepairStripFinal(s);
    } catch (e) { }
}

// 采用某个多版本修补选区里的指定版本：删除同文件夹其它版本，只保留它，
// 并把保留的版本折叠回外层「修补选区N」普通图层（不再留下嵌套文件夹）
function ps_repairAdoptVersion(payloadJson) {
    var res = { ok: false, reason: "", message: "", adoptedName: "", layerName: "", layers: [] };
    var prevDialogs = null;
    try {
        var data = _ftRepairParsePayload(payloadJson);
        if (!data) { res.reason = "bad-json"; return _ftStringify(res); }
        if (app.documents.length === 0) { res.reason = "no-doc"; return _ftStringify(res); }
        var name = String(data.name || "");
        if (!name) { res.reason = "no-layer"; return _ftStringify(res); }
        var doc = app.activeDocument;
        var g = _ftRepairFindGroup(doc);
        if (!g) { res.reason = "no-layer"; return _ftStringify(res); }
        var target = _ftRepairFindArtLayer(g, name);
        if (!target) { res.reason = "no-layer"; return _ftStringify(res); }
        var parent = _ftRepairFindLayerParent(doc, target);
        if (!parent || parent === g) {
            res.reason = "single-version";
            res.message = "该修补选区只有一个版本，无需采用";
            return _ftStringify(res);
        }
        prevDialogs = app.displayDialogs;
        app.displayDialogs = DialogModes.NO;
        _ftRepairClearTemporaryModes(doc);
        var kids = [];
        try {
            for (var i = 0; i < parent.layers.length; i++) {
                if (parent.layers[i].typename === "ArtLayer") kids.push(parent.layers[i]);
            }
        } catch (eKids) { }
        if (kids.length <= 1) {
            res.reason = "single-version";
            res.message = "该修补选区只有一个版本，无需采用";
            return _ftStringify(res);
        }
        var removed = 0;
        for (var j = 0; j < kids.length; j++) {
            var sib = kids[j];
            if (sib === target) continue;
            try { sib.remove(); removed++; } catch (eRm) { }
        }
        var folderName = "";
        try { folderName = String(parent.name || ""); } catch (eFn) { folderName = ""; }
        // 采用后折叠文件夹：保留的版本移回「修补图层」组并恢复外层名字（修补选区N），不再嵌套文件夹
        try { target.move(parent, ElementPlacement.PLACEBEFORE); } catch (eMvOut) { }
        try { parent.remove(); } catch (eRmFolder) { }
        _ftRepairCleanOldFinal(target);
        if (folderName) {
            try { target.name = folderName; } catch (eRenameOut) { }
        }
        try { target.visible = true; } catch (eV) { }
        try { g.visible = true; } catch (eGv) { }
        try { _ftRepairSortRootChildren(g); } catch (eSortA) { }
        _ftOcrSetLayerColor(target, "blue");
        try { doc.activeLayer = target; } catch (eAct) { }
        res.ok = true;
        res.adoptedName = String(target.name);
        res.layerName = String(target.name);
        _ftRepairCopyLayerList(res, doc);
        return _ftStringify(res);
    } catch (e) {
        res.ok = false; res.reason = res.reason || "exception"; res.message = _ftOcrErrMsg(e);
        return _ftStringify(res);
    } finally {
        try { if (prevDialogs !== null) app.displayDialogs = prevDialogs; } catch (eD) { }
    }
}

// 全部采用：每个修补选区只保留当前版本（多版本时保留当前可见的那一版，否则保留最新一版），
// 不改动图层结构（不新建文件夹、也不把图层挪进文件夹）
function ps_repairAdoptAll(payloadJson) {
    var res = { ok: false, reason: "", message: "", adoptedCount: 0, merged: false, mergedName: "", layers: [] };
    var prevDialogs = null;
    try {
        if (app.documents.length === 0) { res.reason = "no-doc"; return _ftStringify(res); }
        var doc = app.activeDocument;
        var data = _ftRepairParsePayload(payloadJson) || {};
        var recordPath = data.configDir ? (String(data.configDir).replace(/\\/g, "/").replace(/\/+$/, "") + "/repair/repair-target.json") : FT_REPAIR_TARGET_FILE;
        var g = _ftRepairFindGroup(doc);
        if (!g) {
            // 合并后「修补图层」文件夹已删除：没有可采用的修补选区，当无操作成功
            res.ok = true;
            res.reason = "no-group";
            res.adoptedCount = 0;
            _ftRepairCopyLayerList(res, doc);
            return _ftStringify(res);
        }
        prevDialogs = app.displayDialogs;
        app.displayDialogs = DialogModes.NO;
        _ftRepairClearTemporaryModes(doc);
        var items = [];
        for (var i = 0; i < g.layers.length; i++) items.push(g.layers[i]);
        var adoptedCount = 0;
        for (var k = 0; k < items.length; k++) {
            var item = items[k];
            try {
                if (item.typename === "LayerSet") {
                    var kids = [];
                    for (var a = 0; a < item.layers.length; a++) {
                        if (item.layers[a].typename === "ArtLayer") kids.push(item.layers[a]);
                    }
                    if (!kids.length) continue;
                    // 保留当前独显的版本；没有可见时保留最新（最后一版）
                    var keep = null;
                    for (var b = 0; b < kids.length; b++) {
                        if (kids[b].visible) { keep = kids[b]; break; }
                    }
                    if (!keep) keep = kids[kids.length - 1];
                    for (var c = 0; c < kids.length; c++) {
                        if (kids[c] === keep) continue;
                        try { kids[c].remove(); } catch (eRm1) { }
                    }
                    // 折叠文件夹：保留的版本移回「修补图层」组并恢复外层名字（修补选区N），
                    // 与「采用」后的结构一致，后续合并逻辑完全一样
                    var folderName = "";
                    try { folderName = String(item.name || ""); } catch (eFn) { folderName = ""; }
                    try { keep.move(item, ElementPlacement.PLACEBEFORE); } catch (eMvKeep) { }
                    try { item.remove(); } catch (eRmItem) { }
                    _ftRepairCleanOldFinal(keep);
                    if (folderName) { try { keep.name = folderName; } catch (eRnKeep) { } }
                    try { keep.visible = true; } catch (eV1) { }
                    _ftOcrSetLayerColor(keep, "blue");
                    adoptedCount++;
                } else if (item.typename === "ArtLayer") {
                    _ftRepairCleanOldFinal(item);
                    try { item.visible = true; } catch (eV3) { }
                    _ftOcrSetLayerColor(item, "blue");
                    adoptedCount++;
                }
            } catch (eOne) { }
        }
        try { g.visible = true; } catch (eGv) { }
        try { _ftRepairSortRootChildren(g); } catch (eSort) { }
        // 合并：修补选区 + 被修补的图层 → 一个智能对象（组里只剩它，内部顺序：修补选区在上、被修补的图层在下）
        var mergedSo = _ftRepairMergeGroupToSmartObject(doc, g, recordPath);
        res.merged = !!mergedSo;
        if (mergedSo) { try { res.mergedName = String(mergedSo.name); } catch (eMn) { } }
        res.ok = true;
        res.adoptedCount = adoptedCount;
        _ftRepairCopyLayerList(res, doc);
        return _ftStringify(res);
    } catch (e) {
        res.ok = false; res.reason = res.reason || "exception"; res.message = _ftOcrErrMsg(e);
        return _ftStringify(res);
    } finally {
        try { if (prevDialogs !== null) app.displayDialogs = prevDialogs; } catch (eD) { }
    }
}

