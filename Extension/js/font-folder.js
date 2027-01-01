/* ============================================================================
 * Fonts 文件夹字体扫描 / 自动安装
 *
 * - scan(folder)：读取 Fonts 文件夹里的 ttf / otf / ttc / otc，解析字体名、字族、
 *   字形、PostScript 名与语言，返回字体记录；不依赖 Photoshop 的字体列表。
 * - ensureInstalled(fonts, folder, callback)：Windows 下检查字体是否已安装，
 *   缺失的自动安装到「当前用户字体目录」（%LOCALAPPDATA%\Microsoft\Windows\Fonts）
 *   并写入 HKCU 字体注册表，无需管理员权限；安装后通知系统刷新字体。
 *   Photoshop 只能使用已安装到系统的字体，所以 Fonts 里的新字体会自动安装。
 *
 * 兼容 CEP 面板（全局 window.FontFolder）与 Node（module.exports）两种加载方式。
 * ========================================================================== */
(function (root, factory) {
    var api = factory();
    if (typeof module !== "undefined" && module && module.exports) module.exports = api;
    if (root) root.FontFolder = api;
})(typeof window !== "undefined" ? window : this, function () {
    "use strict";

    function getBufferCtor() {
        try { if (typeof Buffer !== "undefined") return Buffer; } catch (e) { }
        try { return require("buffer").Buffer; } catch (e2) { }
        return null;
    }

    // 解析字体 name 表：优先本地化字族名（与 Photoshop 一致），PostScript 名用英文记录
    function parseFontNameTable(buf) {
        var out = { ps: "", family: "", style: "", full: "", fullLocal: "", families: [], famLangs: [] };
        if (!buf || buf.length < 6) return out;
        var count = buf.readUInt16BE(2);
        var strOff = buf.readUInt16BE(4);
        var recs = [];
        for (var i = 0; i < count; i++) {
            var p = 6 + i * 12;
            if (p + 12 > buf.length) break;
            recs.push({
                platform: buf.readUInt16BE(p),
                encoding: buf.readUInt16BE(p + 2),
                language: buf.readUInt16BE(p + 4),
                nameId: buf.readUInt16BE(p + 6),
                length: buf.readUInt16BE(p + 8),
                offset: buf.readUInt16BE(p + 10)
            });
        }

        function decodeLatin(rec) {
            var start = strOff + rec.offset;
            var len = rec.length;
            if (start + len > buf.length) return "";
            try { return buf.toString("latin1", start, start + len); } catch (e) { return ""; }
        }

        function decodeUtf16be(rec) {
            var start = strOff + rec.offset;
            var len = rec.length;
            if (start + len > buf.length) return "";
            var s = "";
            for (var i2 = 0; i2 + 1 < len; i2 += 2) {
                var code = buf.readUInt16BE(start + i2);
                if (code === 0) continue;
                s += String.fromCharCode(code);
            }
            return s;
        }

        function decodeRec(rec) {
            return rec.platform === 3 || rec.platform === 0 ? decodeUtf16be(rec) : decodeLatin(rec);
        }

        function pickLang(nameId, langs) {
            for (var li = 0; li < langs.length; li++) {
                for (var i = 0; i < recs.length; i++) {
                    var r = recs[i];
                    if (r.nameId !== nameId || r.platform !== 3 || r.language !== langs[li]) continue;
                    var v = decodeRec(r);
                    if (v) return v;
                }
            }
            return "";
        }

        function pickAny(nameId) {
            for (var i = 0; i < recs.length; i++) {
                if (recs[i].nameId !== nameId) continue;
                var v = decodeRec(recs[i]);
                if (v) return v;
            }
            return "";
        }

        var FAM_LANGS = [0x804, 0x404, 0x411, 0x412, 0x409];
        out.ps = pickLang(6, [0x409]) || pickAny(6);
        out.family = pickLang(16, FAM_LANGS) || pickLang(1, FAM_LANGS) || pickAny(16) || pickAny(1);
        out.style = pickLang(17, [0x409]) || pickLang(2, [0x409]) || pickAny(17) || pickAny(2);
        out.full = pickLang(4, [0x409]) || pickLang(4, FAM_LANGS) || pickAny(4);
        // 本地化安装完整名称（如「文渊圆体 Heavy」）：优先中文 / 日文 / 韩文名称，再回退英文
        out.fullLocal = pickLang(4, FAM_LANGS) || pickLang(1, FAM_LANGS) || out.full;

        var fams = [];
        var seeds = [out.family, pickLang(16, [0x409]), pickLang(1, [0x409]), pickAny(16), pickAny(1), pickAny(4)];
        for (var f = 0; f < seeds.length; f++) {
            if (seeds[f] && fams.indexOf(seeds[f]) === -1) fams.push(seeds[f]);
        }
        out.families = fams;

        var langs = [];
        for (var i3 = 0; i3 < recs.length; i3++) {
            var r3 = recs[i3];
            if (r3.platform !== 3) continue;
            if (r3.nameId !== 1 && r3.nameId !== 16 && r3.nameId !== 4) continue;
            if (langs.indexOf(r3.language) === -1) langs.push(r3.language);
        }
        out.famLangs = langs;
        // 厂商 / 版权等元数据（用于自动识别厂商大类）
        out.manufacturer = pickLang(8, FAM_LANGS) || pickLang(8, [0x409]) || pickAny(8);
        out.designer = pickLang(9, FAM_LANGS) || pickLang(9, [0x409]) || pickAny(9);
        out.copyright = pickAny(0) || pickAny(13) || pickAny(14);
        out.vendorUrl = pickAny(11) || pickAny(12);
        return out;
    }

    // 解析 SFNT cmap 表（format 4 / 12），返回支持字形的 Unicode 码点区间 [[start, end], ...]（已排序合并）
    function parseFontCmapTable(buf) {
        var ranges = [];
        if (!buf || buf.length < 6) return ranges;
        function addRange(a, b) {
            if (!(b >= a)) return;
            if (a < 0) a = 0;
            if (b > 0x10FFFF) b = 0x10FFFF;
            ranges.push([a, b]);
        }
        try {
            var numTables = buf.readUInt16BE(2);
            var bestOff = 0, bestFormat = 0, bestScore = -1;
            for (var i = 0; i < numTables; i++) {
                var p = 4 + i * 8;
                if (p + 8 > buf.length) break;
                var pid = buf.readUInt16BE(p);
                var eid = buf.readUInt16BE(p + 2);
                var off = buf.readUInt32BE(p + 4);
                if (off + 4 > buf.length) continue;
                var fmt = buf.readUInt16BE(off);
                if (fmt !== 4 && fmt !== 12) continue;
                var score = 0;
                if (fmt === 12) score = (pid === 3 && eid === 10) ? 6 : ((pid === 0) ? 5 : 3);
                else score = (pid === 3 && eid === 1) ? 4 : ((pid === 0) ? 3 : 1);
                if (score > bestScore) { bestScore = score; bestOff = off; bestFormat = fmt; }
            }
            if (!bestOff) return ranges;
            if (bestFormat === 12) {
                if (bestOff + 16 <= buf.length) {
                    var nGroups = buf.readUInt32BE(bestOff + 12);
                    if (nGroups > 0 && nGroups < 200000) {
                        var gp = bestOff + 16;
                        for (var g = 0; g < nGroups && gp + 12 <= buf.length; g++, gp += 12) {
                            addRange(buf.readUInt32BE(gp), buf.readUInt32BE(gp + 4));
                        }
                    }
                }
            } else if (bestFormat === 4 && bestOff + 14 <= buf.length) {
                var segX2 = buf.readUInt16BE(bestOff + 6);
                var segs = segX2 / 2;
                if (segs > 0 && segs < 65536) {
                    var endPos = bestOff + 14;
                    var startPos = endPos + segX2 + 2;
                    var deltaPos = startPos + segX2;
                    var rangePos = deltaPos + segX2;
                    if (rangePos + segX2 <= buf.length) {
                        for (var s = 0; s < segs; s++) {
                            var endC = buf.readUInt16BE(endPos + s * 2);
                            var startC = buf.readUInt16BE(startPos + s * 2);
                            var delta = buf.readInt16BE(deltaPos + s * 2);
                            var ro = buf.readUInt16BE(rangePos + s * 2);
                            if (startC === 0xFFFF && endC === 0xFFFF) continue;
                            if (startC > endC) continue;
                            if (ro === 0) {
                                if (endC <= 0xFFFE) addRange(startC, endC);
                            } else {
                                var roBase = rangePos + s * 2;
                                var runStart = -1, runEnd = -1;
                                for (var c = startC; c <= endC && c <= 0xFFFE; c++) {
                                    var gpPos = roBase + ro + (c - startC) * 2;
                                    if (gpPos + 2 > buf.length) break;
                                    var gid = buf.readUInt16BE(gpPos);
                                    if (gid !== 0) {
                                        if (runStart < 0) runStart = c;
                                        runEnd = c;
                                    } else if (runStart >= 0) {
                                        addRange(runStart, runEnd);
                                        runStart = -1;
                                    }
                                }
                                if (runStart >= 0) addRange(runStart, runEnd);
                            }
                        }
                    }
                }
            }
        } catch (e) { }
        if (ranges.length > 1) {
            ranges.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
            var merged = [ranges[0]];
            for (var r = 1; r < ranges.length; r++) {
                var last = merged[merged.length - 1];
                if (ranges[r][0] <= last[1] + 1) {
                    if (ranges[r][1] > last[1]) last[1] = ranges[r][1];
                } else {
                    merged.push(ranges[r]);
                }
            }
            ranges = merged;
        }
        return ranges;
    }

    function cmapCoversCode(ranges, code) {
        if (!ranges || !ranges.length) return true;
        var lo = 0, hi = ranges.length - 1;
        while (lo <= hi) {
            var mid = (lo + hi) >> 1;
            var rg = ranges[mid];
            if (code < rg[0]) hi = mid - 1;
            else if (code > rg[1]) lo = mid + 1;
            else return true;
        }
        return false;
    }

    // 计算字体 cmap 区间对一段文本的覆盖情况：{ total, covered, missing: [字符...] }
    // ranges 为空时视为未知（不判缺字，全部计为覆盖）
    function cmapCoverage(ranges, text) {
        var s = String(text === undefined || text === null ? "" : text);
        var total = 0, covered = 0;
        var missing = [];
        var seen = {};
        for (var i = 0; i < s.length; i++) {
            var code = s.charCodeAt(i);
            if (code === 13 || code === 10 || code === 9 || code === 32 || code === 0x3000) continue; // 空白不算
            if (code >= 0xD800 && code <= 0xDBFF && i + 1 < s.length) {
                var lo2 = s.charCodeAt(i + 1);
                if (lo2 >= 0xDC00 && lo2 <= 0xDFFF) {
                    code = ((code - 0xD800) << 10) + (lo2 - 0xDC00) + 0x10000;
                    i++;
                }
            }
            var ch = code > 0xFFFF
                ? String.fromCharCode(0xD800 + ((code - 0x10000) >> 10), 0xDC00 + ((code - 0x10000) & 0x3FF))
                : String.fromCharCode(code);
            if (seen[ch]) continue;
            seen[ch] = true;
            total++;
            if (cmapCoversCode(ranges, code)) covered++;
            else missing.push(ch);
        }
        return { total: total, covered: covered, missing: missing };
    }

    function langFromNameLangs(langs) {
        if (!langs || !langs.length) return "";
        var zhHans = false, zhHant = false, ja = false, ko = false;
        for (var i = 0; i < langs.length; i++) {
            var L = langs[i];
            if (L === 0x411) ja = true;
            else if (L === 0x804 || L === 0x1004) zhHans = true;
            else if (L === 0x404 || L === 0xc04 || L === 0x1404) zhHant = true;
            else if (L === 0x412) ko = true;
        }
        if (ko && !zhHans && !zhHant && !ja) return "韩文";
        if (ja && !zhHans && !zhHant && !ko) return "日文";
        if (zhHans && !zhHant && !ja && !ko) return "简体中文";
        if (zhHant && !zhHans && !ja && !ko) return "繁体中文";
        if ((zhHans || zhHant) && !ja && !ko) return "中文";
        return "";
    }

    function codePageToLang(cps) {
        var jis = cps & (1 << 17);
        var gb = cps & (1 << 18);
        var kor = cps & (1 << 19);
        var big5 = cps & (1 << 20);
        if (gb && !big5) return "简体中文";
        if (big5 && !gb) return "繁体中文";
        if (gb || big5) return "中文";
        if (kor) return "韩文";
        if (jis) return "日文";
        return "";
    }

    function guessVendor(meta, fileName, groupName) {
        var m = meta || {};
        var all = [m.vendorId, m.manufacturer, m.designer, m.copyright, m.vendorUrl,
            m.full, m.fullLocal, m.family, m.ps, fileName, groupName].join(" ");
        var low = String(all || "").toLowerCase();
        var rules = [
            [/(^|[^a-z])(dyna|dynacomware)([^a-z]|$)|华康|華康/, "华康"],
            [/bdfz|founder|方正/, "方正"],
            [/zitiguanjia|hanmeihutong|字体管家|字體管家/, "字体管家"],
            [/wenyuan|wen\s*yuan|文渊|文源/, "文渊"],
            [/hanyi|汉仪|漢儀/, "汉仪"],
            [/makefont|造字工房/, "造字工房"],
            [/zcool|站酷/, "站酷"],
            [/source\s*han|思源|noto/, "思源"],
            [/microsoft|微软|微軟/, "微软"],
            [/apple|苹果|蘋果/, "苹果"],
            [/pangmen|庞门正道|龐門正道/, "庞门正道"],
            [/yegengyou|叶根友|葉根友/, "叶根友"],
            [/zihun|字魂/, "字魂"],
            [/ruizi|锐字|銳字/, "锐字"],
            [/muyao|沐瑶|沐瑤/, "沐瑶"],
            [/hellofont|字由/, "字由"],
            [/sucaijishi|素材集市/, "素材集市"]
        ];
        for (var i = 0; i < rules.length; i++) {
            if (rules[i][0].test(low)) return rules[i][1];
        }
        // 没有命中常见品牌时，回退到字体文件里的厂商 / 设计者名称
        var cand = String(m.manufacturer || m.designer || "").replace(/\s+/g, " ").replace(/^\s+|\s+$/g, "");
        if (cand && cand.length <= 30 && !/^(unknown|unknown author|none|n\/?a|font|regular|aa)$/i.test(cand)) return cand;
        var vid = String(m.vendorId || "").replace(/^\s+|\s+$/g, "");
        if (vid && !/^(uknw|none|n\/?a)$/i.test(vid)) return vid;
        return "";
    }

    // 仅按字体名 / 字族名 / PostScript 名做离线语言兜底判断（含简繁区分）
    function guessLangByName(name, family, psName) {
        var s = String((name || "") + " " + (family || "") + " " + (psName || ""));
        if (/[\u3040-\u30ff]/.test(s)) return "日文";
        if (/[\uac00-\ud7af]/.test(s)) return "韩文";
        if (/(^|[^a-z])(jp|jpn)([^a-z]|$)/i.test(s)) return "日文";
        if (/(^|[^a-z])(kr|kor)([^a-z]|$)/i.test(s)) return "韩文";
        var hasSimp = /[华体简圆汉这发国东车门马爱龙风书图报综艺细纸]/.test(s);
        var hasTrad = /[華體簡圓漢這發國東車門馬愛龍風書圖報綜藝細紙]/.test(s);
        if (hasSimp && !hasTrad) return "简体中文";
        if (hasTrad && !hasSimp) return "繁体中文";
        if (/[\u4e00-\u9fff]/.test(s)) return "中文";
        if (/(^|[^a-z])(gb|sc|chs|cn|simplified)([^a-z]|$)/i.test(s)) return "简体中文";
        if (/(^|[^a-z])(big5|hant|tc|tw|hk|traditional)([^a-z]|$)/i.test(s)) return "繁体中文";
        return "英文";
    }

    // 读一个字体文件（含 ttc 里的每个子字体）
    function readFontFileInfos(fs, filePath) {
        var out = [];
        var B = getBufferCtor();
        if (!B) return out;
        var fd = fs.openSync(filePath, "r");
        try {
            var head = B.alloc(12);
            fs.readSync(fd, head, 0, 12, 0);
            var magic = head.toString("latin1", 0, 4);
            var offsets = [0];
            if (magic === "ttcf") {
                var num = head.readUInt32BE(8);
                if (!(num > 0 && num < 512)) num = 1;
                var arr = B.alloc(4 * num);
                fs.readSync(fd, arr, 0, 4 * num, 12);
                offsets = [];
                for (var i = 0; i < num; i++) offsets.push(arr.readUInt32BE(i * 4));
            }

            for (var k = 0; k < offsets.length; k++) {
                var base = offsets[k];
                var hdr = B.alloc(12);
                fs.readSync(fd, hdr, 0, 12, base);
                var numTables = hdr.readUInt16BE(4);
                if (!(numTables > 0 && numTables < 512)) continue;
                var dir = B.alloc(16 * numTables);
                fs.readSync(fd, dir, 0, 16 * numTables, base + 12);

                var os2 = null, nameRec = null, cmapRec = null;
                for (var t = 0; t < numTables; t++) {
                    var tag = dir.toString("latin1", t * 16, t * 16 + 4);
                    var off = dir.readUInt32BE(t * 16 + 8);
                    var len = dir.readUInt32BE(t * 16 + 12);
                    if (tag === "OS/2") os2 = { off: off, len: len };
                    else if (tag === "name") nameRec = { off: off, len: len };
                    else if (tag === "cmap") cmapRec = { off: off, len: len };
                }

                var cps = 0;
                if (os2 && os2.len >= 82) {
                    var cb = B.alloc(4);
                    fs.readSync(fd, cb, 0, 4, os2.off + 78);
                    cps = cb.readUInt32BE(0);
                }

                var meta = { ps: "", family: "", style: "", full: "", fullLocal: "", weight: 0, families: [], famLangs: [], lang: "",
                    vendorId: "", manufacturer: "", designer: "", copyright: "", vendorUrl: "", vendor: "", cmap: [] };
                if (nameRec && nameRec.len > 6) {
                    var nlen = Math.min(nameRec.len, 400000);
                    var nb = B.alloc(nlen);
                    fs.readSync(fd, nb, 0, nlen, nameRec.off);
                    var names = parseFontNameTable(nb);
                    meta.ps = names.ps || "";
                    meta.family = names.family || names.ps || "";
                    meta.style = names.style || "";
                    meta.full = names.full || "";
                    meta.fullLocal = names.fullLocal || "";
                    meta.families = names.families || [];
                    meta.famLangs = names.famLangs || [];
                    meta.manufacturer = names.manufacturer || "";
                    meta.designer = names.designer || "";
                    meta.copyright = names.copyright || "";
                    meta.vendorUrl = names.vendorUrl || "";
                }
                if (os2 && os2.len >= 62) {
                    var vb = B.alloc(4);
                    fs.readSync(fd, vb, 0, 4, os2.off + 58);
                    meta.vendorId = vb.toString("latin1").replace(/\0/g, "").replace(/^\s+|\s+$/g, "");
                }
                if (os2 && os2.len >= 6) {
                    var wb = B.alloc(2);
                    fs.readSync(fd, wb, 0, 2, os2.off + 4);
                    meta.weight = wb.readUInt16BE(0) || 0;
                }
                if (cmapRec && cmapRec.len > 4 && cmapRec.len < 4000000) {
                    var cb2 = B.alloc(cmapRec.len);
                    var readN = fs.readSync(fd, cb2, 0, cmapRec.len, cmapRec.off);
                    if (readN > 0) meta.cmap = parseFontCmapTable(readN === cmapRec.len ? cb2 : cb2.slice(0, readN));
                }

                // OS/2 代码页位最可靠：内置华康字体同时带 0x404/0x804 名字记录，
                // 所以先用代码页区分 BIG5(繁体)/GB2312(简体)，没有代码页再按名字记录/名字兜底
                meta.lang = codePageToLang(cps)
                    || langFromNameLangs(meta.famLangs)
                    || guessLangByName(meta.full, meta.family, meta.ps);
                out.push(meta);
                if (magic !== "ttcf") break;
            }
        } finally {
            try { fs.closeSync(fd); } catch (e) { }
        }
        return out;
    }

    // 新的顺序文件：Fonts/Fonts.json 记录顶层顺序；每个字体组文件夹里是「组名.json」
    var ROOT_ORDER_FILE = "Fonts.json";
    var LEGACY_ORDER_FILE = ".fontags.json";
    var FONT_EXT_RE = /\.(ttf|otf|ttc|otc)$/i;

    // ===== 精简版 Fonts.json 字段转换 =====
    // 新格式（顶层数组）：
    //   单字体: {type:"font", file, name, family, postScriptName, tags:[...], favorite:bool}
    //   字体组: {type:"group", name, fonts:[{file,name,family,postScriptName,tags,favorite}, ...]}
    // 注：JSON 里 name = 中文展示名（内部 family），family = 英文字体名（内部 name），读写时互换。
    function compactFontEntryFromMeta(meta, fileName, withType) {
        var m = meta || {};
        var internalName = String(m.name || "");
        var internalFamily = String(m.family || "");
        var out = {};
        if (withType) out.type = "font";
        out.file = String(fileName || m.file || m._file || "");
        if (m.relPath || m._relPath) out.relPath = String(m.relPath || m._relPath).replace(/\\/g, "/");
        out.name = internalFamily || internalName;
        out.family = internalName || internalFamily;
        out.postScriptName = String(m.postScriptName || "");
        var tags = {};
        function addTagToMap(key, arr) {
            if (Object.prototype.toString.call(arr) !== "[object Array]") return;
            var clean = [];
            for (var i = 0; i < arr.length; i++) {
                var s = String(arr[i] === undefined || arr[i] === null ? "" : arr[i]);
                if (s && clean.indexOf(s) === -1) clean.push(s);
            }
            if (clean.length) tags[key] = clean;
        }
        if (m.tags && typeof m.tags === "object" && Object.prototype.toString.call(m.tags) !== "[object Array]") {
            for (var tk in m.tags) {
                if (!Object.prototype.hasOwnProperty.call(m.tags, tk)) continue;
                addTagToMap(tk, m.tags[tk]);
            }
        }
        for (var k in m) {
            if (!Object.prototype.hasOwnProperty.call(m, k)) continue;
            if (k.indexOf("tags_") !== 0 || k === "tags_favorite") continue;
            if (k === "tags_com" || k === "tags_type" || k === "tags_weight" || k === "tags_other") continue;
            addTagToMap(k.slice(5), m[k]);
        }
        out.tags = tags;
        out.favorite = !!(m.favorite !== undefined ? m.favorite : m.tags_favorite);
        return out;
    }

    function compactFontEntryToMeta(e) {
        var src = e || {};
        var jsonName = String(src.name === undefined || src.name === null ? "" : src.name);
        var jsonFamily = String(src.family === undefined || src.family === null ? "" : src.family);
        var meta = {
            file: String(src.file || ""),
            relPath: src.relPath ? String(src.relPath).replace(/\\/g, "/") : "",
            // 互换：JSON.name = 展示名（内部 family）；JSON.family = 英文名（内部 name）
            name: jsonFamily || jsonName,
            family: jsonName || jsonFamily,
            postScriptName: String(src.postScriptName || ""),
            style: "Regular",
            firstname: "",
            tags_lang: [],
            tags_vendor: [],
            tags_user: [],
            tags_favorite: !!src.favorite
        };
        if (Object.prototype.toString.call(src.tags) === "[object Array]") {
            // 旧格式：单一 tags 数组；交给主程序按旧版「功能」标签迁移到自定义
            for (var i = 0; i < src.tags.length; i++) {
                if (src.tags[i] !== undefined && src.tags[i] !== null && String(src.tags[i])) meta.tags_lang.push(String(src.tags[i]));
            }
        } else if (src.tags && typeof src.tags === "object") {
            for (var tk in src.tags) {
                if (!Object.prototype.hasOwnProperty.call(src.tags, tk)) continue;
                var arr = src.tags[tk];
                if (Object.prototype.toString.call(arr) !== "[object Array]") continue;
                var tkStr = String(tk).replace(/^tags_/, "");
                if (tkStr === "com" || tkStr === "type" || tkStr === "weight" || tkStr === "other") continue;
                var field = "tags_" + tkStr;
                var outArr = [];
                for (var j = 0; j < arr.length; j++) {
                    if (arr[j] !== undefined && arr[j] !== null && String(arr[j])) outArr.push(String(arr[j]));
                }
                meta[field] = outArr;
            }
        }
        return meta;
    }

    // 统一解析 Fonts.json：新格式是顶层数组；旧格式兼容 {version, items} 或 .fontags.json
    function itemsFromRootDoc(rootDoc) {
        if (!rootDoc) return null;
        if (Object.prototype.toString.call(rootDoc) === "[object Array]") {
            var out = [];
            for (var i = 0; i < rootDoc.length; i++) {
                var it = rootDoc[i];
                if (!it || typeof it !== "object") continue;
                if (it.type === "font") {
                    var fm = compactFontEntryToMeta(it);
                    out.push({ type: "font", file: fm.file || it.file || "", meta: fm });
                } else if (it.type === "group") {
                    var gfiles = [];
                    var gfonts = [];
                    var flist = Object.prototype.toString.call(it.fonts) === "[object Array]" ? it.fonts : [];
                    for (var j = 0; j < flist.length; j++) {
                        var gm = compactFontEntryToMeta(flist[j]);
                        gfonts.push(gm);
                        if (gm.file) gfiles.push(gm.file);
                    }
                    out.push({ type: "group", name: String(it.name || ""), files: gfiles, fonts: gfonts });
                }
            }
            return out;
        }
        if (Object.prototype.toString.call(rootDoc.items) === "[object Array]") return rootDoc.items;
        return null;
    }

    // 字体元数据缓存：按「路径 + 大小 + 修改时间」复用解析结果，
    // 后续扫描 / 自动监听重扫时只解析新增或改动的字体文件，避免反复读取和分配 Buffer。
    var g_fontMetaCache = Object.create(null);
    var g_scanCacheTouched = null;
    // 目录签名缓存：目录项未变化时不再递归列出里面的所有字体文件（降低每秒轮询开销与内存抖动）。
    var g_dirSigCache = Object.create(null);

    function pruneMetaCache(touched) {
        if (!touched) return;
        for (var k in g_fontMetaCache) {
            if (!Object.prototype.hasOwnProperty.call(g_fontMetaCache, k)) continue;
            if (!touched[k]) delete g_fontMetaCache[k];
        }
    }

    function readMetasCached(fs, fullPath) {
        var key = String(fullPath || "").toLowerCase();
        var st = null;
        try { st = fs.statSync(fullPath); } catch (eStat) { return null; }
        if (!st || !st.isFile()) return null;
        var mtime = st.mtimeMs !== undefined ? st.mtimeMs : (st.mtime ? st.mtime.getTime() : 0);
        var hit = g_fontMetaCache[key];
        if (hit && hit.size === st.size && hit.mtime === mtime) {
            if (g_scanCacheTouched) g_scanCacheTouched[key] = true;
            return hit.metas;
        }
        var metas = [];
        try { metas = readFontFileInfos(fs, fullPath); } catch (eParse) { metas = []; }
        if (!metas || !metas.length) return metas;
        g_fontMetaCache[key] = { size: st.size, mtime: mtime, metas: metas };
        if (g_scanCacheTouched) g_scanCacheTouched[key] = true;
        return metas;
    }

    function sortNames(names) {
        names.sort(function (a, b) {
            var al = String(a).toLowerCase(), bl = String(b).toLowerCase();
            if (al < bl) return -1;
            if (al > bl) return 1;
            return 0;
        });
        return names;
    }

    // ---------- 组内字体默认排序：按 postScriptName 自然排序 ----------
    // 规则：
    //   1) 把 postScriptName 拆成「连续数字 / 连续非数字」片段逐段比较；
    //   2) 数字片段按数值比较（"W7" 排在 "W10" 前，而不是按字符串 "10" < "7"）；
    //   3) 非数字片段（字母、连字符、下划线等）按忽略大小写后的字符序比较；
    //   4) 同位置数字片段排在非数字片段之前；前面片段都相同时，片段少者在前；
    //   5) 忽略大小写完全相同时再按原始大小写作最终确定性排序；
    //   6) 空 / 缺失的 postScriptName 排在所有有效值之后。
    function psTrimKey(s) {
        return String(s === undefined || s === null ? "" : s).replace(/^\s+|\s+$/g, "");
    }

    function postScriptDedupeKey(v) {
        return psTrimKey(v).toLowerCase();
    }

    function psTokenize(s) {
        return String(s).match(/\d+|\D+/g) || [];
    }

    function isDigitToken(tok) {
        return !!tok && tok.charCodeAt(0) >= 48 && tok.charCodeAt(0) <= 57;
    }

    function compareDigitTokens(a, b) {
        var ai = 0;
        var bi = 0;
        while (ai < a.length && a.charCodeAt(ai) === 48) ai++;
        while (bi < b.length && b.charCodeAt(bi) === 48) bi++;
        var an = a.substring(ai);
        var bn = b.substring(bi);
        if (an.length !== bn.length) return an.length < bn.length ? -1 : 1;
        if (an !== bn) return an < bn ? -1 : 1;
        // 数值相同（如 05 与 5）：前导零少的排前面，保证结果确定
        if (a.length !== b.length) return a.length < b.length ? -1 : 1;
        return 0;
    }

    function comparePostScriptName(a, b) {
        var sa = psTrimKey(a);
        var sb = psTrimKey(b);
        var aMissing = !sa;
        var bMissing = !sb;
        if (aMissing || bMissing) {
            if (aMissing && bMissing) return 0;
            return aMissing ? 1 : -1;
        }
        var ta = psTokenize(sa);
        var tb = psTokenize(sb);
        var n = Math.max(ta.length, tb.length);
        for (var i = 0; i < n; i++) {
            var xa = ta[i];
            var xb = tb[i];
            if (xa === undefined) return -1;
            if (xb === undefined) return 1;
            var da = isDigitToken(xa);
            var db = isDigitToken(xb);
            if (da && db) {
                var cd = compareDigitTokens(xa, xb);
                if (cd) return cd;
                continue;
            }
            if (da !== db) return da ? -1 : 1;
            var la = xa.toLowerCase();
            var lb = xb.toLowerCase();
            if (la !== lb) return la < lb ? -1 : 1;
        }
        if (sa !== sb) {
            var sl = sa.toLowerCase();
            var tl = sb.toLowerCase();
            if (sl !== tl) return sl < tl ? -1 : 1;
            return sa < sb ? -1 : 1;
        }
        return 0;
    }

    function styleWeight(style) {
        var s = String(style || "").toLowerCase();
        if (!s) return 0;
        // 复名字重标记先判断（避免 bold / ultra 等被拆词误判）
        if (/subold|super[\s_-]?ultra|ultra[\s_-]?extra|超特/.test(s)) return 900;
        if (/mxbold|中特/.test(s)) return 600;
        if (/xbold|extrabold|新特/.test(s)) return 850;
        if (/ubold|ultrabold/.test(s)) return 800;
        if (/black|heavy|黑体/.test(s)) return 900;
        if (/semibold|demibold|demi[\s_-]?bold|半粗/.test(s)) return 600;
        if (/extralight|ultralight|超细|极细|極細/.test(s)) return 200;
        if (/(^|[^a-z])thin([^a-z]|$)|hairline/.test(s)) return 100;
        if (/(^|[^a-z])bold([^a-z]|$)|粗/.test(s)) return 700;
        if (/(^|[^a-z])medium([^a-z]|$)|中/.test(s)) return 500;
        if (/(^|[^a-z])light([^a-z]|$)|細|细/.test(s)) return 300;
        if (/ultra|超/.test(s)) return 800;
        var m = s.match(/(?:^|[^a-z])w(\d{1,2})(?!\d)/);
        if (m) {
            var n = parseInt(m[1], 10);
            if (n >= 1 && n <= 9) return n * 100;
            if (n >= 10 && n <= 14) return 900;
        }
        return 0;
    }

    // 综合字重：OS/2 字重不是 400（未区分）时以 OS/2 为准；
    // 否则根据字体名 / 样式里的真实字重语义（Light / Bold / 細 / 中 / 粗 / 超 / 新特 / 超特 / W3…W14）推断。
    function inferFontWeight(meta) {
        if (!meta) return 400;
        var os2 = Number(meta.weight) || 0;
        if (os2 > 0 && os2 !== 400) return Math.max(1, Math.min(1000, Math.round(os2)));
        var txt = [meta.style, meta.family, meta.fullLocal, meta.full, meta.ps].join(" ");
        var inferred = styleWeight(txt);
        if (inferred > 0) return inferred;
        return os2 > 0 ? os2 : 400;
    }

    // 文件级排序键：多字体文件（ttc / otc）取文件内第一条记录的字重
    function groupEntrySortWeight(entry) {
        var recs = (entry && entry.recs) || [];
        for (var i = 0; i < recs.length; i++) {
            var w = Number(recs[i] && recs[i].weight) || 0;
            if (w > 0) return w;
            w = styleWeight(recs[i] && recs[i].style);
            if (w > 0) return w;
        }
        return 400;
    }

    function compareGroupFileEntries(a, b) {
        var wa = groupEntrySortWeight(a);
        var wb = groupEntrySortWeight(b);
        if (wa !== wb) return wa < wb ? -1 : 1;
        // 字重相同按文件名不区分大小写打破平分
        var na = String(a && a.name || "");
        var nb = String(b && b.name || "");
        var la = na.toLowerCase();
        var lb = nb.toLowerCase();
        if (la !== lb) return la < lb ? -1 : 1;
        if (na !== nb) return na < nb ? -1 : 1;
        return 0;
    }

    // 稳定排序（旧环境 Array.sort 不保证稳定，额外用原始位置兜底）
    function sortGroupEntriesByPS(entries) {
        for (var i = 0; i < entries.length; i++) entries[i]._psSortIdx = i;
        entries.sort(function (a, b) {
            var c = compareGroupFileEntries(a, b);
            if (c) return c;
            return a._psSortIdx - b._psSortIdx;
        });
        for (var j = 0; j < entries.length; j++) {
            try { delete entries[j]._psSortIdx; } catch (eDel) { entries[j]._psSortIdx = undefined; }
        }
        return entries;
    }

    // 字体组名要能直接作为 Windows 文件夹名
    function safeGroupName(name) {
        var s = String(name || "")
            .replace(/[\\/:*?"<>|\r\n\t]/g, "_")
            .replace(/^\.+/, "")
            .replace(/[. ]+$/, "")
            .replace(/^\s+|\s+$/g, "");
        return s || "字体组";
    }

    function baseName(p) {
        return String(p || "").replace(/\\/g, "/").split("/").pop();
    }

    // 字体文件在 Fonts 内的相对路径键（组目录 + 文件名）：不同组允许存在同名文件，
    // 不能再只按 basename 全局去重，否则会丢文件 / 定位错文件。
    function relFileKey(groupName, fileName) {
        return (groupName ? String(groupName).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "") + "/" : "") +
            String(fileName || "");
    }

    function readFileRecords(fs, fullPath, fileName, groupName) {
        var out = [];
        var metas = readMetasCached(fs, fullPath);
        if (!metas || !metas.length) return out;
        var base = fileName.replace(/\.[^.]+$/, "");
        for (var m = 0; m < metas.length; m++) {
            var meta = metas[m];
            var ps = meta.ps || meta.full || meta.family || base;
            if (!ps) continue;
            var fam = meta.family || meta.full || meta.ps || base;
            var full = meta.full || meta.family || meta.ps || base;
            out.push({
                name: full,
                displayName: meta.fullLocal || full || fam,
                family: fam,
                weight: inferFontWeight(meta),
                postScriptName: ps,
                style: meta.style || "Regular",
                file: fileName,
                filePath: fullPath,
                relPath: (groupName ? groupName + "/" : "") + fileName,
                group: groupName || "",
                lang: meta.lang || guessLangByName(full, fam, ps),
                vendor: guessVendor(meta, fileName, groupName),
                families: meta.families || [],
                cmap: meta.cmap || []
            });
        }
        return out;
    }

    // 扫描 Fonts 文件夹：
    //   根目录的字体文件 = 未分组字体；子文件夹 = 字体组（子文件夹名就是组名）
    //   Fonts.json 统一记录顶层顺序、分组顺序、组内字体顺序与全部详细元数据；
    //   不再在组文件夹里单独写「组名.json」（旧版组 JSON 仍兼容读取，下次保存自动合并进 Fonts.json）。
    function scan(folder) {
        var out = { ok: false, folder: String(folder || ""), fonts: [], files: [], items: [], error: "" };
        var fs;
        try { fs = require("fs"); } catch (e) {
            out.error = "当前环境不支持读取字体文件夹";
            out.unsupported = true;
            return out;
        }
        var dir = String(folder || "").replace(/\\/g, "/").replace(/\/+$/, "");
        if (!dir) {
            out.error = "未找到 Fonts 文件夹";
            return out;
        }
        try {
            if (!fs.statSync(dir).isDirectory()) {
                out.error = "Fonts 不是文件夹：" + dir;
                return out;
            }
        } catch (eStat) {
            out.error = "未找到 Fonts 文件夹：" + dir;
            return out;
        }

        var names = [];
        try {
            names = fs.readdirSync(dir);
        } catch (eRead) {
            out.error = "无法读取 Fonts 文件夹：" + eRead;
            return out;
        }
        sortNames(names);

        // 本次扫描重新标记缓存命中，结束后清掉已删除字体对应的缓存条目
        var cacheTouched = Object.create(null);
        g_scanCacheTouched = cacheTouched;

        // 读取顶层顺序记录：优先 Fonts.json，兼容旧版 .fontags.json
        var metaItems = [];
        var rootDoc = null;
        try {
            rootDoc = JSON.parse(fs.readFileSync(dir + "/" + ROOT_ORDER_FILE, "utf8"));
        } catch (eRootOrder) { rootDoc = null; }
        if (!rootDoc) {
            try {
                rootDoc = JSON.parse(fs.readFileSync(dir + "/" + LEGACY_ORDER_FILE, "utf8"));
            } catch (eLegacyOrder) { rootDoc = null; }
        }
        if (Object.prototype.toString.call(rootDoc) === "[object Array]") {
            metaItems = itemsFromRootDoc(rootDoc);
        } else if (rootDoc && Object.prototype.toString.call(rootDoc.items) === "[object Array]") {
            metaItems = rootDoc.items;
        }
        // Fonts.json 里的分组记录（新格式：name + files + fonts 详细元数据都在这里）
        var rootGroupMeta = {};
        for (var rgm = 0; rgm < metaItems.length; rgm++) {
            var rgIt = metaItems[rgm];
            if (!rgIt || typeof rgIt !== "object" || rgIt.type !== "group" || !rgIt.name) continue;
            rootGroupMeta[String(rgIt.name).toLowerCase()] = rgIt;
        }

        function newMetaMaps() {
            return { byFile: {}, byPS: {}, byName: {} };
        }
        function addMetaToMaps(maps, meta) {
            if (!maps || !meta || typeof meta !== "object") return;
            var mf = String(meta.file || meta._file || "").toLowerCase();
            if (mf) maps.byFile[mf] = meta;
            var mps = String(meta.postScriptName || meta.ps || "").toLowerCase();
            if (mps) maps.byPS[mps] = meta;
            var mn = String(meta.name || meta.family || "").toLowerCase();
            if (mn) maps.byName[mn] = meta;
        }
        function lookupMeta(maps, rec) {
            if (!maps || !rec) return null;
            var mf = String(rec.file || "").toLowerCase();
            if (mf && maps.byFile[mf]) return maps.byFile[mf];
            var mps = String(rec.postScriptName || "").toLowerCase();
            if (mps && maps.byPS[mps]) return maps.byPS[mps];
            var mn = String(rec.name || "").toLowerCase();
            if (mn && maps.byName[mn]) return maps.byName[mn];
            return null;
        }
        var rootMetaMaps = newMetaMaps();
        for (var rmi = 0; rmi < metaItems.length; rmi++) {
            var rmit = metaItems[rmi];
            if (!rmit || typeof rmit !== "object") continue;
            if (rmit.type === "font") {
                if (rmit.meta && typeof rmit.meta === "object") addMetaToMaps(rootMetaMaps, rmit.meta);
                else if (rmit.tags_favorite !== undefined || rmit.tags_lang !== undefined) addMetaToMaps(rootMetaMaps, rmit);
            }
        }

        var rootOrder = [];
        var rootData = {};
        var groupOrder = [];
        var groupData = {};
        var seenPS = {};
        var seenFiles = {};

        function collect(fd, groupName) {
            var recs = [];
            var src = fd.recs || [];
            for (var i = 0; i < src.length; i++) {
                var rec = src[i];
                var key = postScriptDedupeKey(rec.postScriptName);
                if (!key || seenPS[key]) continue;
                seenPS[key] = true;
                rec.group = groupName || "";
                recs.push(rec);
            }
            return recs;
        }

        function addFile(store, fullPath, fileName, groupName, targetOrder) {
            var fk = String(fileName).toLowerCase();
            var rk = relFileKey(groupName, fileName).toLowerCase();
            if (store[fk] || seenFiles[rk]) return;
            seenFiles[rk] = true;
            var recs = readFileRecords(fs, fullPath, fileName, groupName);
            if (!recs.length) return;
            store[fk] = { name: fileName, recs: recs, filePath: fullPath };
            targetOrder.push(fileName);
            out.files.push(fullPath);
        }

        for (var i = 0; i < names.length; i++) {
            var name = names[i];
            if (!name || name.charAt(0) === ".") continue;
            var fullPath = dir + "/" + name;
            var st = null;
            try { st = fs.statSync(fullPath); } catch (eStat2) { continue; }
            if (!st) continue;

            if (st.isFile()) {
                if (FONT_EXT_RE.test(name)) addFile(rootData, fullPath, name, "", rootOrder);
            } else if (st.isDirectory()) {
                var gnames = [];
                try { gnames = sortNames(fs.readdirSync(fullPath)); } catch (eG) { gnames = []; }
                var gd = { name: name, files: {}, fileOrder: [], dirPath: fullPath, orderFiles: null,
                    metaMaps: newMetaMaps(), metaList: null };
                // 优先从 Fonts.json 的分组记录读取组内顺序与详细元数据；
                // 旧版数据（Fonts.json 里没有组详情）再回退读取组文件夹里的「组名.json」并自动迁移
                var rootGroupRec = rootGroupMeta[String(name).toLowerCase()] || null;
                if (rootGroupRec) {
                    if (Object.prototype.toString.call(rootGroupRec.files) === "[object Array]" && rootGroupRec.files.length) {
                        gd.orderFiles = rootGroupRec.files.slice(0);
                    }
                    if (Object.prototype.toString.call(rootGroupRec.fonts) === "[object Array]" && rootGroupRec.fonts.length) {
                        gd.metaList = rootGroupRec.fonts.slice(0);
                        for (var gm0 = 0; gm0 < gd.metaList.length; gm0++) {
                            addMetaToMaps(gd.metaMaps, gd.metaList[gm0]);
                        }
                    }
                }
                if (!gd.metaList || !gd.orderFiles) {
                    try {
                        var gdoc = JSON.parse(fs.readFileSync(fullPath + "/" + name + ".json", "utf8"));
                        if (gdoc && Object.prototype.toString.call(gdoc.fonts) === "[object Array]" && !gd.metaList) {
                            gd.metaList = gdoc.fonts;
                            for (var gm = 0; gm < gdoc.fonts.length; gm++) {
                                addMetaToMaps(gd.metaMaps, gdoc.fonts[gm]);
                            }
                        } else if (gdoc && Object.prototype.toString.call(gdoc.files) === "[object Array]" && !gd.orderFiles) {
                            gd.orderFiles = gdoc.files;
                        }
                    } catch (eGroupOrder) { }
                }
                var groupEntries = [];
                for (var gi = 0; gi < gnames.length; gi++) {
                    var gn = gnames[gi];
                    if (!gn || gn.charAt(0) === "." || !FONT_EXT_RE.test(gn)) continue;
                    var gfull = fullPath + "/" + gn;
                    var gst = null;
                    try { gst = fs.statSync(gfull); } catch (eGs) { continue; }
                    if (!gst || !gst.isFile()) continue;
                    var fk = String(gn).toLowerCase();
                    var rk = relFileKey(name, gn).toLowerCase();
                    if (gd.files[fk] || seenFiles[rk]) continue;
                    seenFiles[rk] = true;
                    var grecs = readFileRecords(fs, gfull, gn, name);
                    if (!grecs.length) continue;
                    var gEntry = { name: gn, recs: grecs, filePath: gfull };
                    gd.files[fk] = gEntry;
                    groupEntries.push(gEntry);
                    out.files.push(gfull);
                }
                // 没有显式顺序记录时，组内文件默认按 postScriptName 自然排序（数字按数值比较）
                sortGroupEntriesByPS(groupEntries);
                gd.fileOrder = [];
                for (var ges = 0; ges < groupEntries.length; ges++) {
                    gd.fileOrder.push(groupEntries[ges].name);
                }
                // 兼容只写了 fonts 详细记录、没写 files 顺序的 JSON：按 fonts 顺序恢复
                if (!gd.orderFiles && gd.metaList && gd.metaList.length) {
                    var derivedOrder = [];
                    var usedDerived = {};
                    for (var dm = 0; dm < gd.metaList.length; dm++) {
                        var dmItem = gd.metaList[dm] || {};
                        var dmf = String(dmItem.file || dmItem._file || "").toLowerCase();
                        if (dmf && gd.files[dmf] && !usedDerived[dmf]) {
                            usedDerived[dmf] = true;
                            derivedOrder.push(gd.files[dmf].name);
                            continue;
                        }
                        var dmps = String(dmItem.postScriptName || dmItem.ps || "").toLowerCase();
                        var dmname = String(dmItem.name || "").toLowerCase();
                        for (var gfk in gd.files) {
                            if (!gd.files.hasOwnProperty(gfk) || usedDerived[gfk]) continue;
                            var grecs2 = gd.files[gfk].recs || [];
                            var matched = false;
                            for (var gr = 0; gr < grecs2.length; gr++) {
                                if ((dmps && String(grecs2[gr].postScriptName || "").toLowerCase() === dmps) ||
                                    (dmname && String(grecs2[gr].name || "").toLowerCase() === dmname)) {
                                    matched = true;
                                    break;
                                }
                            }
                            if (matched) {
                                usedDerived[gfk] = true;
                                derivedOrder.push(gd.files[gfk].name);
                                break;
                            }
                        }
                    }
                    if (derivedOrder.length) gd.orderFiles = derivedOrder;
                }
                groupData[name.toLowerCase()] = gd;
                groupOrder.push(name);
            }
        }

        var items = [];
        var usedRoot = {};
        var usedGroup = {};
        var seenItemPS = {};
        function uniqueRecs(list) {
            var arr = [];
            for (var u = 0; u < list.length; u++) {
                var r = list[u];
                var k = postScriptDedupeKey(r.postScriptName);
                if (!k || seenItemPS[k]) continue;
                seenItemPS[k] = true;
                arr.push(r);
            }
            return arr;
        }
        function makeFontItem(fd) {
            var recs = uniqueRecs(collect(fd, ""));
            for (var r = 0; r < recs.length; r++) {
                var rm = lookupMeta(rootMetaMaps, recs[r]);
                if (rm) recs[r].meta = rm;
            }
            return { type: "font", fonts: recs };
        }
        function makeGroupItem(gd, orderFiles) {
            var recs = [];
            var used = {};
            var list = (orderFiles && orderFiles.length) ? orderFiles : [];
            var pass;
            for (pass = 0; pass < 2; pass++) {
                var seq = pass === 0 ? list : gd.fileOrder;
                for (var j = 0; j < seq.length; j++) {
                    var key = String(seq[j] || "").toLowerCase();
                    if (!key || used[key] || !gd.files[key]) continue;
                    used[key] = true;
                    var rlist = collect(gd.files[key], gd.name);
                    for (var r = 0; r < rlist.length; r++) {
                        var gm = lookupMeta(gd.metaMaps, rlist[r]);
                        if (gm) rlist[r].meta = gm;
                        recs.push(rlist[r]);
                    }
                }
            }
            return { type: "group", name: gd.name, fonts: uniqueRecs(recs) };
        }

        // 先按顺序记录搭建，再把新增的文件 / 组追加在后面
        for (var mi = 0; mi < metaItems.length; mi++) {
            var item = metaItems[mi];
            if (!item || typeof item !== "object") continue;
            if (item.type === "font" && item.file) {
                var rkey = baseName(item.file).toLowerCase();
                if (rootData[rkey] && !usedRoot[rkey]) {
                    items.push(makeFontItem(rootData[rkey]));
                    usedRoot[rkey] = true;
                }
            } else if (item.type === "group" && item.name) {
                var gkey = String(item.name).toLowerCase();
                if (groupData[gkey] && !usedGroup[gkey]) {
                    var legacyFiles = item.files || [];
                    var ownFiles = groupData[gkey].orderFiles;
                    items.push(makeGroupItem(groupData[gkey], ownFiles || legacyFiles));
                    usedGroup[gkey] = true;
                }
            }
        }
        for (var ro = 0; ro < rootOrder.length; ro++) {
            var rk = rootOrder[ro].toLowerCase();
            if (usedRoot[rk]) continue;
            usedRoot[rk] = true;
            items.push(makeFontItem(rootData[rk]));
        }
        for (var go = 0; go < groupOrder.length; go++) {
            var gk = groupOrder[go].toLowerCase();
            if (usedGroup[gk]) continue;
            usedGroup[gk] = true;
            items.push(makeGroupItem(groupData[gk], groupData[gk].orderFiles || []));
        }

        var flat = [];
        for (var it = 0; it < items.length; it++) {
            var top = items[it];
            if (!top || !top.fonts) continue;
            for (var fi = 0; fi < top.fonts.length; fi++) flat.push(top.fonts[fi]);
        }
        out.items = items;
        out.fonts = flat;
        out.ok = true;
        g_scanCacheTouched = null;
        pruneMetaCache(cacheTouched);
        return out;
    }

    // 生成 Fonts 文件夹当前状态签名：用于面板运行时监听字体文件 / 分组 / 顺序文件的变化。
    // 优化点：
    //   1) 用 32 位滚动哈希代替拼接大字符串，减少每次轮询的字符串分配；
    //   2) 子目录按目录修改时间缓存签名，目录项没变时只检查组 JSON 的修改时间，
    //      不再每秒重新列出并 stat 文件夹里的全部字体文件。
    function signature(folder, force) {
        var fs;
        try { fs = require("fs"); } catch (e) { return ""; }
        var dir = String(folder || "").replace(/\\/g, "/").replace(/\/+$/, "");
        if (!dir) return "";
        var rootStat = null;
        try { rootStat = fs.statSync(dir); } catch (eStat) { return ""; }
        if (!rootStat || !rootStat.isDirectory()) return "";
        var names = [];
        try { names = fs.readdirSync(dir); } catch (eRead) { return ""; }

        var hash = 2166136261;
        var count = 0;
        var touchedDirs = Object.create(null);
        function mix(str) {
            var s = String(str);
            for (var i = 0; i < s.length; i++) {
                hash ^= s.charCodeAt(i);
                hash = (hash + (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24)) >>> 0;
            }
            hash ^= 0x1f;
            hash = (hash + (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24)) >>> 0;
        }
        function mtimeOf(st) {
            return st.mtimeMs !== undefined ? st.mtimeMs : (st.mtime ? st.mtime.getTime() : 0);
        }
        function mixFileStat(label, st) {
            mix(label);
            mix(st.size);
            mix(Math.round(mtimeOf(st)));
        }

        for (var i = 0; i < names.length; i++) {
            var nm = names[i];
            if (!nm) continue;
            if (nm.charAt(0) === "." && nm !== LEGACY_ORDER_FILE) continue;
            var fp = dir + "/" + nm;
            var st = null;
            try { st = fs.statSync(fp); } catch (eSt) { continue; }
            if (!st) continue;
            if (st.isFile()) {
                if (nm === LEGACY_ORDER_FILE || /\.json$/i.test(nm) || FONT_EXT_RE.test(nm)) {
                    count++;
                    mixFileStat(nm, st);
                }
            } else if (st.isDirectory()) {
                var dkey = fp.toLowerCase();
                var dmt = mtimeOf(st);
                var cached = g_dirSigCache[dkey];
                if (!force && cached && cached.mtime === dmt) {
                    touchedDirs[dkey] = true;
                    count += cached.count;
                    mix(nm);
                    mix(cached.hash);
                    var jfs = cached.jsonFiles || [];
                    for (var j = 0; j < jfs.length; j++) {
                        var jst = null;
                        try { jst = fs.statSync(jfs[j]); } catch (eJs) { jst = null; }
                        if (jst && jst.isFile()) {
                            mix(jfs[j]);
                            mixFileStat("j", jst);
                        } else {
                            mix(jfs[j]);
                            mix("gone");
                        }
                    }
                    continue;
                }
                var subNames = [];
                try { subNames = fs.readdirSync(fp); } catch (eSub) { subNames = []; }
                var subHash = 2166136261;
                var subCount = 0;
                var jsonFiles = [];
                for (var s = 0; s < subNames.length; s++) {
                    var sn = subNames[s];
                    if (!sn || sn.charAt(0) === ".") continue;
                    var isJson = /\.json$/i.test(sn);
                    if (!isJson && !FONT_EXT_RE.test(sn)) continue;
                    var sfp = fp + "/" + sn;
                    var sst = null;
                    try { sst = fs.statSync(sfp); } catch (eS) { continue; }
                    if (!sst || !sst.isFile()) continue;
                    subCount++;
                    var line = sn + "|" + sst.size + "|" + Math.round(mtimeOf(sst));
                    for (var c = 0; c < line.length; c++) {
                        subHash ^= line.charCodeAt(c);
                        subHash = (subHash + (subHash << 1) + (subHash << 4) + (subHash << 7) + (subHash << 8) + (subHash << 24)) >>> 0;
                    }
                    if (isJson) jsonFiles.push(sfp);
                }
                var entry = { mtime: dmt, hash: subHash >>> 0, count: subCount, jsonFiles: jsonFiles };
                g_dirSigCache[dkey] = entry;
                touchedDirs[dkey] = true;
                count += subCount;
                mix(nm);
                mix(entry.hash);
            }
        }
        // 清理已删除目录留下的缓存
        for (var ck in g_dirSigCache) {
            if (!Object.prototype.hasOwnProperty.call(g_dirSigCache, ck)) continue;
            if (!touchedDirs[ck]) delete g_dirSigCache[ck];
        }
        return "v2\n" + count + ":" + (hash >>> 0);
    }

    function samePath(a, b) {
        return String(a || "").replace(/\\/g, "/").toLowerCase() === String(b || "").replace(/\\/g, "/").toLowerCase();
    }

    function moveFileSync(fs, from, to) {
        if (samePath(from, to)) return;
        // 绝不覆盖已有文件：不同分组存在同名文件时，宁可报出错误让用户处理，也不能静默丢数据
        if (fs.existsSync(to)) throw new Error("目标文件已存在，已跳过以避免覆盖：" + baseName(to));
        try {
            fs.renameSync(from, to);
        } catch (e) {
            if (fs.existsSync(to)) throw new Error("目标文件已存在，已跳过以避免覆盖：" + baseName(to));
            fs.copyFileSync(from, to);
            fs.unlinkSync(from);
        }
    }

    // 清理组文件夹里不属于当前组名的旧 JSON（包括旧版 .fontags.json / 新建文本文档.json 等）
    function cleanupJsonInDir(fs, groupDir, keepFileName) {
        var names = [];
        try { names = fs.readdirSync(groupDir); } catch (eRead) { return; }
        for (var i = 0; i < names.length; i++) {
            var nm = names[i];
            if (!/\.json$/i.test(nm)) continue;
            if (keepFileName && nm.toLowerCase() === keepFileName.toLowerCase()) continue;
            try {
                fs.unlinkSync(groupDir + "/" + nm);
                delete g_jsonTextCache[String(groupDir + "/" + nm).replace(/\\/g, "/").toLowerCase()];
            } catch (eDel) { }
        }
    }

    // 文件夹被删除 / 改名后，清掉它下面所有 JSON 的写入缓存，避免重建同名组时误以为已写过
    function invalidateJsonCacheUnder(dirPath) {
        var prefix = String(dirPath || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() + "/";
        for (var k in g_jsonTextCache) {
            if (Object.prototype.hasOwnProperty.call(g_jsonTextCache, k) && k.indexOf(prefix) === 0) {
                delete g_jsonTextCache[k];
            }
        }
    }

    // 上次成功写入的 JSON 文本缓存：内容与上次一致时连读盘比较都省掉
    var g_jsonTextCache = Object.create(null);

    // 内容没变就不写盘：避免每次保存收藏 / 标签都把全部组 JSON 重写一遍
    function writeTextIfChanged(fs, filePath, text) {
        var key = String(filePath).toLowerCase();
        if (g_jsonTextCache[key] === text) return false;
        try {
            if (fs.existsSync(filePath) && fs.readFileSync(filePath, "utf8") === text) {
                g_jsonTextCache[key] = text;
                return false;
            }
        } catch (eReadOld) { }
        // 原子写：先写 .tmp 再 rename（同盘 rename 是原子操作），避免写到一半把 Fonts.json 写坏
        var tmpPath = filePath + ".tmp";
        var written = false;
        try {
            fs.writeFileSync(tmpPath, text, "utf8");
            try {
                fs.renameSync(tmpPath, filePath);
                written = true;
            } catch (eRename) {
                try { fs.writeFileSync(filePath, text, "utf8"); written = true; } catch (eW) { }
                try { fs.unlinkSync(tmpPath); } catch (eU) { }
            }
        } catch (eWrite) {
            try { fs.writeFileSync(filePath, text, "utf8"); written = true; } catch (eW2) { }
        }
        // 写盘失败绝不能更新内存缓存，也不能让调用方误以为已保存成功
        if (!written) throw new Error("写入文件失败：" + filePath);
        g_jsonTextCache[key] = text;
        return true;
    }

    // 把内存里的字体列表结构同步到 Fonts 文件夹：
    //   组 → 对应子文件夹；组内字体文件放进该文件夹；未分组字体留在根目录；
    //   顶层顺序、分组顺序、组内顺序与全部详细元数据统一写入 Fonts/Fonts.json；
    //   组文件夹里的旧「组名.json」全部清理掉（不再生成新的组 JSON）。
    // items: [{type:"font", file}, {type:"group", name, files:[...], fonts:[...]}]
    function syncLayout(folder, items, options) {
        var out = { ok: false, moved: [], error: "" };
        var fs;
        try { fs = require("fs"); } catch (e) {
            out.error = "当前环境不支持写入字体文件夹";
            return out;
        }
        var dir = String(folder || "").replace(/\\/g, "/").replace(/\/+$/, "");
        if (!dir) {
            out.error = "未找到 Fonts 文件夹";
            return out;
        }
        options = options || {};
        try {
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

            var metaItems = [];
            var desiredDirs = {};
            var groupFilesOut = {};
            var groupMetaOut = {};
            var targets = {};
            var srcItems = items || [];

            function cloneMeta(meta, fileName) {
                var rec = {};
                if (meta && typeof meta === "object") {
                    // 浅拷贝即可：这里只改 rec.file，嵌套的标签数组不会被修改；
                    // 原来每个字体都 JSON.parse(JSON.stringify()) 一次，保存时非常耗时。
                    for (var mk in meta) {
                        if (!Object.prototype.hasOwnProperty.call(meta, mk)) continue;
                        var mv = meta[mk];
                        if (mv === undefined || typeof mv === "function") continue;
                        rec[mk] = Array.isArray(mv) ? mv.slice() : mv;
                    }
                }
                rec.file = fileName;
                return rec;
            }

            for (var i = 0; i < srcItems.length; i++) {
                var item = srcItems[i];
                if (!item) continue;
                if (item.type === "font") {
                    var fname = baseName(item.file);
                    if (!fname) continue;
                    var rk = relFileKey("", fname).toLowerCase();
                    if (targets[rk]) continue;
                    targets[rk] = { folder: "", file: fname, rel: fname };
                    var rootMeta = cloneMeta(item.meta, fname);
                    rootMeta.relPath = fname;
                    metaItems.push(compactFontEntryFromMeta(rootMeta, fname, true));
                } else if (item.type === "group") {
                    var base = safeGroupName(item.name || "字体组");
                    var folderName = base;
                    var fk2 = folderName.toLowerCase();
                    var n = 2;
                    while (desiredDirs[fk2] !== undefined) {
                        folderName = base + " " + n;
                        n++;
                        fk2 = folderName.toLowerCase();
                    }
                    desiredDirs[fk2] = folderName;
                    // 组内详细记录与 files 顺序对齐传入
                    var srcMetaByFile = {};
                    var srcMetaList = item.fonts || [];
                    var srcFileList = item.files || [];
                    for (var sm = 0; sm < srcMetaList.length; sm++) {
                        var smeta = srcMetaList[sm];
                        if (!smeta || typeof smeta !== "object") continue;
                        var smKey = String(smeta.file || smeta._file || "").toLowerCase();
                        if (!smKey && srcFileList[sm]) smKey = baseName(srcFileList[sm]).toLowerCase();
                        if (smKey) srcMetaByFile[smKey] = smeta;
                    }
                    var files = [];
                    var fontsOut = [];
                    var usedFiles = {};
                    for (var j = 0; j < srcFileList.length; j++) {
                        var nf = baseName(srcFileList[j]);
                        if (!nf) continue;
                        var k2 = nf.toLowerCase();
                        var rk2 = relFileKey(folderName, nf).toLowerCase();
                        if (usedFiles[k2] || targets[rk2]) continue;
                        usedFiles[k2] = true;
                        targets[rk2] = { folder: folderName, file: nf, rel: folderName + "/" + nf };
                        files.push(nf);
                        var groupMeta = cloneMeta(srcMetaByFile[k2], nf);
                        groupMeta.relPath = folderName + "/" + nf;
                        fontsOut.push(compactFontEntryFromMeta(groupMeta, nf, false));
                    }
                    metaItems.push({ type: "group", name: folderName, fonts: fontsOut });
                    groupFilesOut[folderName] = files;
                    groupMetaOut[folderName] = fontsOut;
                }
            }

            // 先建好所有组文件夹（空组也要创建对应文件夹）
            // skipFileScan：仅元数据（收藏 / 标签）变化且结构未变时，跳过建目录、全盘 stat 与移动检查
            if (!options.skipFileScan) {
                for (var dk in desiredDirs) {
                    if (!desiredDirs.hasOwnProperty(dk)) continue;
                    var dpath = dir + "/" + desiredDirs[dk];
                    if (!fs.existsSync(dpath)) fs.mkdirSync(dpath, { recursive: true });
                }

                // 找出现有字体文件的位置（根目录与各层子文件夹）
                var actual = {};
                (function walkActual(curDir, groupFolder) {
                    var names = [];
                    try { names = fs.readdirSync(curDir); } catch (e) { return; }
                    for (var a = 0; a < names.length; a++) {
                        var nm = names[a];
                        if (!nm || nm.charAt(0) === ".") continue;
                        var fp = curDir + "/" + nm;
                        var st = null;
                        try { st = fs.statSync(fp); } catch (e2) { continue; }
                        if (!st) continue;
                        if (st.isFile()) {
                            if (FONT_EXT_RE.test(nm)) {
                                var key = relFileKey(groupFolder, nm).toLowerCase();
                                if (!actual[key]) actual[key] = { path: fp, folder: groupFolder || "" };
                            }
                        } else if (st.isDirectory()) {
                            walkActual(fp, groupFolder || nm);
                        }
                    }
                })(dir, "");

                // 按目标相对路径移动文件（不同组同名文件互不干扰）
                for (var tk in targets) {
                    if (!targets.hasOwnProperty(tk)) continue;
                    var target = targets[tk];
                    var act = actual[tk];
                    if (!act) continue;
                    var destDir = target.folder ? (dir + "/" + target.folder) : dir;
                    var destPath = destDir + "/" + target.file;
                    if (samePath(act.path, destPath)) continue;
                    if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
                    try {
                        moveFileSync(fs, act.path, destPath);
                        out.moved.push({ from: act.path, to: destPath });
                        act.path = destPath;
                        act.folder = target.folder;
                    } catch (eMove) {
                        out.error = out.error || ("移动字体文件失败：" + target.file + "（" + eMove + "）");
                    }
                }

                // 删除改名 / 解散后留下的空组文件夹（先清掉里面的旧 JSON）
                var cleanup = options.cleanupGroups || [];
                for (var c = 0; c < cleanup.length; c++) {
                    var cname = safeGroupName(cleanup[c]);
                    var cpath = dir + "/" + cname;
                    try {
                        if (fs.existsSync(cpath) && fs.statSync(cpath).isDirectory()) {
                            cleanupJsonInDir(fs, cpath, "");
                            if (fs.readdirSync(cpath).length === 0) fs.rmdirSync(cpath);
                            invalidateJsonCacheUnder(cpath);
                        }
                    } catch (eClean) { }
                }
            }

            // 顶层顺序与全部分组信息统一写入 Fonts.json（精简格式：顶层直接是数组），并清掉旧版 .fontags.json
            var doc = metaItems;
            writeTextIfChanged(fs, dir + "/" + ROOT_ORDER_FILE, JSON.stringify(doc));
            try {
                if (fs.existsSync(dir + "/" + LEGACY_ORDER_FILE)) fs.unlinkSync(dir + "/" + LEGACY_ORDER_FILE);
            } catch (eLegacyDel) { }

            // Fonts.json 写成功后再清理组文件夹里残留的旧「组名.json」等 JSON 文件
            // 元数据-only 保存（skipFileScan）时结构与目录未变，跳过逐目录 readdir/unlink
            if (!options.skipFileScan) {
                for (var gkey in desiredDirs) {
                    if (!desiredDirs.hasOwnProperty(gkey)) continue;
                    var gfolder = desiredDirs[gkey];
                    var gdir = dir + "/" + gfolder;
                    if (!fs.existsSync(gdir)) fs.mkdirSync(gdir, { recursive: true });
                    cleanupJsonInDir(fs, gdir, "");
                }
                // 非目标目录里遗留的组 JSON 也一并清理（保留 .removed）
                try {
                    var topNames = fs.readdirSync(dir);
                    for (var tn = 0; tn < topNames.length; tn++) {
                        var tnm = topNames[tn];
                        if (!tnm || tnm.charAt(0) === ".") continue;
                        var tpath = dir + "/" + tnm;
                        try {
                            if (fs.statSync(tpath).isDirectory()) cleanupJsonInDir(fs, tpath, "");
                        } catch (eTdir) { }
                    }
                } catch (eTnames) { }
            }
            out.ok = !out.error;
            return out;
        } catch (eSync) {
            out.ok = false;
            out.error = String(eSync);
            return out;
        }
    }

    // 字体安装检查结果缓存：字体文件集合 / 修改时间没变时，跳过每次启动都执行安装助手检查注册表
    function fontInstallCachePath() {
        try {
            if (typeof window !== "undefined" && typeof window.getConfigDir === "function") {
                var cfg = String(window.getConfigDir() || "").replace(/\\/g, "/").replace(/\/+$/, "");
                if (cfg) return cfg + "/font-install-cache.json";
            }
            var root = "";
            try {
                if (typeof window !== "undefined" && typeof window.ftProgramRoot === "function") {
                    root = String(window.ftProgramRoot() || "");
                }
            } catch (eRoot) { root = ""; }
            root = root.replace(/\\/g, "/").replace(/\/+$/, "");
            if (/\/Extension$/i.test(root)) root = root.replace(/\/Extension$/i, "");
            if (root) return root + "/data/font-install-cache.json";
        } catch (e) { }
        return "";
    }

    // 字体安装助手：Python + tools/font_install.py（ctypes + winreg），不再依赖 PowerShell / C# 动态编译。
    // Fonts 现在位于程序文件夹平级的最外层，不能再用 dirname(Fonts) 当程序根目录，需按以下顺序定位程序根：
    // 1) CEP 扩展目录（cs.getSystemPath(SystemPath.EXTENSION)）；2) 兼容旧布局 dirname(Fonts)；
    // 3) 工作区外层目录下的 ManQian/FonTags 等程序文件夹（font-folder.js 也可独立于主面板使用）。
    function fontInstallToolInfo(folder) {
        var fsM = null, pathM = null;
        try { fsM = require("fs"); } catch (eFs) { fsM = null; }
        try { pathM = require("path"); } catch (ePath) { pathM = null; }
        if (!fsM) return { error: "当前环境不支持读取字体安装助手" };
        var folderNorm = "";
        try { folderNorm = String(folder || "").replace(/\\/g, "/").replace(/\/+$/, ""); } catch (eNorm) { folderNorm = ""; }
        var parentDir = "";
        try {
            parentDir = pathM ? pathM.dirname(folderNorm) : folderNorm.replace(/\/[^\/]+$/, "");
        } catch (eParent) { parentDir = ""; }
        parentDir = String(parentDir || "").replace(/\\/g, "/").replace(/\/+$/, "");
        var cands = [];
        function addCand(dir) {
            dir = String(dir || "").replace(/\\/g, "/").replace(/\/+$/, "");
            if (dir && cands.indexOf(dir) === -1) cands.push(dir);
        }
        try {
            if (typeof window !== "undefined" && typeof window.ftProgramRoot === "function") {
                addCand(window.ftProgramRoot());
            }
        } catch (eProgRoot) { }
        try {
            if (typeof cs !== "undefined" && cs && typeof cs.getSystemPath === "function" &&
                typeof SystemPath !== "undefined" && SystemPath && SystemPath.EXTENSION) {
                addCand(cs.getSystemPath(SystemPath.EXTENSION));
            }
        } catch (eCs) { }
        try {
            if (typeof window !== "undefined" && typeof window.ocrExtensionRoot === "function") addCand(window.ocrExtensionRoot());
        } catch (eOcrRoot) { }
        if (parentDir) {
            addCand(parentDir + "/Extension");             // 新结构：<extensions>/漫嵌/Extension
            addCand(parentDir);                            // 旧布局：<程序根>/Fonts 或 <extensions>/FonTags
            addCand(parentDir + "/ManQian");               // 旧工作区：<外层>/ManQian
            addCand(parentDir + "/FonTags");               // 旧安装：<extensions>/FonTags
        }
        var scriptPath = "";
        for (var ci = 0; ci < cands.length; ci++) {
            var sp = cands[ci] + "/tools/font_install.py";
            try {
                if (fsM.existsSync(sp)) { scriptPath = sp; break; }
            } catch (eChk) { }
        }
        if (!scriptPath) {
            var firstDir = cands.length ? cands[0] : (parentDir || "<unknown>");
            return { error: "找不到字体安装助手脚本：" + firstDir + "/tools/font_install.py" };
        }
        var programRoot = pathM ? pathM.dirname(pathM.dirname(scriptPath)) : scriptPath.replace(/\/tools\/font_install\.py$/, "");
        programRoot = String(programRoot || "").replace(/\\/g, "/").replace(/\/+$/, "");
        var launch = null;
        try {
            if (typeof window !== "undefined" && window.FTLocalService && typeof window.FTLocalService.pythonLaunch === "function") {
                launch = window.FTLocalService.pythonLaunch(programRoot);
            } else if (typeof ocrPythonLaunch === "function") {
                launch = ocrPythonLaunch();
            }
        } catch (eLaunch) { launch = null; }
        if (!launch) {
            launch = {
                exe: "python",
                env: ((typeof process !== "undefined" && process && process.env) ? process.env : {}),
                bundled: false
            };
        }
        return { scriptPath: scriptPath, launch: launch };
    }

    // 安装队列：同一面板内多个扫描请求串行执行，避免并发启动 font_install.py 与缓存读-改-写竞态
    var g_installQueue = [];
    var g_installRunning = false;
    function ensureInstalled(fonts, folder, callback) {
        var cb = typeof callback === "function" ? callback : function () { };
        g_installQueue.push({ fonts: fonts, folder: folder, cb: cb });
        if (g_installRunning) return;
        g_installRunning = true;
        (function next() {
            var job = g_installQueue.shift();
            if (!job) { g_installRunning = false; return; }
            runEnsureInstalled(job.fonts, job.folder, function (res) {
                try { job.cb(res); } catch (eCb) { }
                next();
            });
        })();
    }

    // 把 Fonts 文件夹里的字体安装到当前用户（不需要管理员权限）；已安装的会跳过
    function runEnsureInstalled(fonts, folder, callback) {
        var cb = typeof callback === "function" ? callback : function () { };
        if (!fonts || !fonts.length) {
            cb({ ok: true, added: [], already: 0, failed: [] });
            return;
        }
        var platform = "";
        try { platform = (typeof process !== "undefined" && process && process.platform) || ""; } catch (e) { }
        if (platform !== "win32") {
            cb({ ok: true, supported: false, added: [], already: 0, failed: [] });
            return;
        }

        // 每个字体文件只安装一次（ttc 里有多个字体共用同一个文件）
        var byFile = {};
        var entries = [];
        for (var i = 0; i < fonts.length; i++) {
            var f = fonts[i];
            var fp = f.filePath || "";
            if (!fp) continue;
            var key = fp.toLowerCase();
            var e = byFile[key];
            if (!e) {
                e = { filePath: fp, fileName: f.file || "", family: f.family || "", displayName: f.name || f.displayName || f.family || "", names: [] };
                byFile[key] = e;
                entries.push(e);
            }
            // 判重 / 注册表数值名称只用完整字体名（含字重）与 PostScript 名；
            // 不要把同族共享的字族名 family 放进来，否则同族其它字重会被误判为已安装。
            var names = [f.name, f.displayName, f.postScriptName];
            for (var n = 0; n < names.length; n++) {
                if (names[n] && e.names.indexOf(names[n]) === -1) e.names.push(names[n]);
            }
        }
        if (!entries.length) {
            cb({ ok: true, added: [], already: 0, failed: [] });
            return;
        }

        // 计算字体集合签名，命中缓存时直接返回（避免每次启动都执行 PowerShell 查询注册表）
        var fsMod = null;
        try { fsMod = require("fs"); } catch (eFs) { fsMod = null; }
        var sigParts = [];
        for (var si = 0; si < entries.length; si++) {
            var se = entries[si];
            var stPart = "na";
            try {
                if (fsMod) {
                    var st = fsMod.statSync(se.filePath);
                    stPart = String(st.size) + ":" + Math.round(st.mtimeMs || 0);
                }
            } catch (eSt) { }
            sigParts.push(se.filePath.toLowerCase() + "|" + se.fileName.toLowerCase() + "|" + stPart + "|" + se.names.join(","));
        }
        sigParts.sort();
        var installSig = sigParts.join("\n");
        var cachePath = fontInstallCachePath();
        if (cachePath && fsMod) {
            try {
                var cacheObj = JSON.parse(fsMod.readFileSync(cachePath, "utf8"));
                if (cacheObj && cacheObj.version === 1 && cacheObj.sig === installSig) {
                    var cachedPaths = cacheObj.addedPaths || [];
                    var okPaths = true;
                    for (var ci = 0; ci < cachedPaths.length; ci++) {
                        if (!fsMod.existsSync(cachedPaths[ci])) { okPaths = false; break; }
                    }
                    if (okPaths) {
                        cb({ ok: true, added: [], addedPaths: [], already: entries.length, failed: [], cached: true });
                        return;
                    }
                }
            } catch (eCache) { }
        }

        var tool = fontInstallToolInfo(folder);
        if (!tool || tool.error) {
            cb({ ok: false, added: [], already: 0, failed: [], error: (tool && tool.error) || "无法读取字体安装助手" });
            return;
        }
        var cp;
        try { cp = require("child_process"); } catch (eCp) {
            cb({ ok: false, added: [], already: 0, failed: [], error: "当前环境不支持调用系统字体安装" });
            return;
        }
        var called = false;
        function done(res) {
            if (called) return;
            called = true;
            cb(res);
        }
        var osMod = null;
        try { osMod = require("os"); } catch (eOs) { osMod = null; }
        if (!osMod || !fsMod) {
            done({ ok: false, added: [], already: 0, failed: [], error: "当前环境不支持写入字体安装临时文件" });
            return;
        }
        var tmpBase = osMod.tmpdir().replace(/[\\/]+$/, "") + "/fontags-install-" + process.pid + "-" + Date.now() + "-" + Math.floor(Math.random() * 1000000);
        var payloadPath = tmpBase + ".json";
        function cleanupTmp() {
            try { fsMod.unlinkSync(payloadPath); } catch (e1) { }
        }
        try {
            fsMod.writeFileSync(payloadPath, JSON.stringify({ entries: entries }), "utf8");
        } catch (eTmp) {
            cleanupTmp();
            done({ ok: false, added: [], already: 0, failed: [], error: "无法写入字体安装临时文件：" + eTmp });
            return;
        }
        try {
            cp.execFile(tool.launch.exe, [tool.scriptPath, payloadPath],
                {
                    windowsHide: true,
                    timeout: 60000,
                    maxBuffer: 4 * 1024 * 1024,
                    env: tool.launch.env || ((typeof process !== "undefined" && process && process.env) ? process.env : {})
                },
                function (err, stdout, stderr) {
                    cleanupTmp();
                    var text = String(stdout || "").trim();
                    var start = text.indexOf("{");
                    var end = text.lastIndexOf("}");
                    if (start === -1 || end < start) {
                        done({
                            ok: false, added: [], already: 0, failed: [],
                            error: (err ? String(err.message || err) : "") || String(stderr || "系统字体安装没有返回结果")
                        });
                        return;
                    }
                    var obj;
                    try {
                        obj = JSON.parse(text.slice(start, end + 1));
                    } catch (eJson) {
                        done({ ok: false, added: [], already: 0, failed: [], error: "解析字体安装结果失败：" + eJson });
                        return;
                    }
                    function arr(v) {
                        if (v === undefined || v === null) return [];
                        if (Object.prototype.toString.call(v) === "[object Array]") return v;
                        return [v];
                    }
                    var parsed = {
                        ok: obj.ok !== false,
                        added: arr(obj.added),
                        addedPaths: arr(obj.addedPaths),
                        already: Number(obj.already) || 0,
                        failed: arr(obj.failed),
                        error: obj.ok === false ? String(obj.error || "") : ""
                    };
                    if (parsed.ok && parsed.failed.length === 0 && cachePath && fsMod) {
                        try {
                            var cacheDir = cachePath.replace(/\/[^\/]+$/, "");
                            if (!fsMod.existsSync(cacheDir)) fsMod.mkdirSync(cacheDir, { recursive: true });
                            // 合并之前记录的已安装路径，便于之后用 tools/font_install.py --cleanup 统一清理
                            var prevPaths = [];
                            try {
                                var oldCache = JSON.parse(fsMod.readFileSync(cachePath, "utf8"));
                                if (oldCache && oldCache.addedPaths) prevPaths = arr(oldCache.addedPaths);
                            } catch (eOldCache) { }
                            var mergedPaths = prevPaths.slice(0);
                            for (var pi = 0; pi < parsed.addedPaths.length; pi++) {
                                if (mergedPaths.indexOf(parsed.addedPaths[pi]) === -1) mergedPaths.push(parsed.addedPaths[pi]);
                            }
                            // 原子写安装缓存：先写临时文件再 rename，避免并发/中断留半截 JSON
                            var cacheText = JSON.stringify({
                                version: 1,
                                sig: installSig,
                                addedPaths: mergedPaths
                            });
                            var cacheTmp = cachePath + ".tmp-" + process.pid + "-" + Date.now();
                            fsMod.writeFileSync(cacheTmp, cacheText, "utf8");
                            try {
                                fsMod.renameSync(cacheTmp, cachePath);
                            } catch (eRnCache) {
                                try { fsMod.writeFileSync(cachePath, cacheText, "utf8"); } catch (eWCache) { }
                                try { fsMod.unlinkSync(cacheTmp); } catch (eUCache) { }
                            }
                        } catch (eWriteCache) { }
                    }
                    done(parsed);
                });
        } catch (eSpawn) {
            cleanupTmp();
            done({ ok: false, added: [], already: 0, failed: [], error: String(eSpawn) });
        }
    }

    // ---------- 字体导入 / 可恢复移出 ----------
    // 拖入导入的字体复制到 Fonts 根目录；移出字体库时移动到 Fonts/.removed/<时间戳>/...
    // （扫描 / 签名 / 同步逻辑都会跳过以 . 开头的目录，避免把回收文件重新当成字体加载）
    var REMOVED_DIR_NAME = ".removed";

    function importFontFiles(folder, items, callback) {
        var out = { ok: false, imported: [], skipped: [], failed: [], error: "" };
        var cb = typeof callback === "function" ? callback : function () { };
        var fs = null;
        try { fs = require("fs"); } catch (e) { fs = null; }
        if (!fs) {
            out.error = "当前环境不支持写入字体文件夹";
            cb(out);
            return out;
        }
        var dir = String(folder || "").replace(/\\/g, "/").replace(/\/+$/, "");
        if (!dir) {
            out.error = "未找到 Fonts 文件夹";
            cb(out);
            return out;
        }
        try {
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        } catch (eMk) {
            out.error = "无法创建 Fonts 文件夹：" + eMk;
            cb(out);
            return out;
        }

        var B = null;
        try { if (typeof Buffer !== "undefined") B = Buffer; } catch (eB0) { }
        if (!B) { try { B = require("buffer").Buffer; } catch (eB1) { B = null; } }
        function toBuffer(data) {
            try {
                if (B) {
                    if (typeof B.isBuffer === "function" && B.isBuffer(data)) return data;
                    if (typeof ArrayBuffer !== "undefined" && data instanceof ArrayBuffer) return B.from(new Uint8Array(data));
                    if (data && data.buffer && typeof ArrayBuffer !== "undefined" && data.buffer instanceof ArrayBuffer) {
                        return B.from(data.buffer, data.byteOffset || 0, data.byteLength || data.length || 0);
                    }
                }
            } catch (eConv) { }
            return data;
        }
        function cleanFileName(name) {
            var s = String(name || "").replace(/\\/g, "/").split("/").pop();
            s = s.replace(/[\x00-\x1f<>:"|?*]/g, "_").replace(/^\s+|\s+$/g, "");
            if (!s || !FONT_EXT_RE.test(s)) return "";
            return s;
        }
        function sizeOf(buf) {
            if (!buf) return 0;
            if (typeof buf.byteLength === "number") return buf.byteLength;
            if (typeof buf.length === "number") return buf.length;
            return 0;
        }
        function contentEquals(a, b) {
            try {
                if (!a || !b || a.length !== b.length) return false;
                for (var i = 0; i < a.length; i++) {
                    if (a[i] !== b[i]) return false;
                }
                return true;
            } catch (eEq) { return false; }
        }
        // 收集现有字体文件（按大小分桶，只有大小相同才读内容比对，避免每次导入扫描全部大字体）
        var existingBySize = {};
        (function walk(dirPath) {
            var names = [];
            try { names = fs.readdirSync(dirPath); } catch (eRd) { return; }
            for (var wi = 0; wi < names.length; wi++) {
                var nm = names[wi];
                if (!nm || nm.charAt(0) === ".") continue;
                var fp = dirPath + "/" + nm;
                var st = null;
                try { st = fs.statSync(fp); } catch (eSt) { continue; }
                if (!st) continue;
                if (st.isDirectory()) walk(fp);
                else if (st.isFile() && FONT_EXT_RE.test(nm)) {
                    var sz = st.size;
                    if (!existingBySize[sz]) existingBySize[sz] = [];
                    existingBySize[sz].push(fp);
                }
            }
        })(dir);

        function uniqueDestPath(baseName) {
            var dot = baseName.lastIndexOf(".");
            var stem = dot > 0 ? baseName.slice(0, dot) : baseName;
            var ext = dot > 0 ? baseName.slice(dot) : "";
            var n = 2;
            var candidate = baseName;
            while (fs.existsSync(dir + "/" + candidate)) {
                candidate = stem + " (" + n + ")" + ext;
                n++;
            }
            return dir + "/" + candidate;
        }

        var list = items || [];
        for (var i = 0; i < list.length; i++) {
            var item = list[i] || {};
            var rawName = String(item.name || item.fileName || "");
            var fileName = cleanFileName(rawName);
            if (!fileName) {
                out.skipped.push({ name: rawName, reason: "不支持的文件类型" });
                continue;
            }
            var buf = toBuffer(item.data);
            var size = sizeOf(buf);
            if (!size) {
                out.failed.push({ name: rawName, error: "文件为空" });
                continue;
            }
            // 完全相同的字体内容已存在（即使已被改名/分组）则跳过，避免 PostScript 名重复
            var sameSize = existingBySize[size] || [];
            var dupPath = "";
            for (var si = 0; si < sameSize.length; si++) {
                try {
                    if (contentEquals(fs.readFileSync(sameSize[si]), buf)) { dupPath = sameSize[si]; break; }
                } catch (eCmp) { }
            }
            if (dupPath) {
                out.skipped.push({ name: rawName, reason: "字体已存在", existing: baseName(dupPath) });
                continue;
            }
            try {
                var dest = uniqueDestPath(fileName);
                fs.writeFileSync(dest, buf);
                var destName = baseName(dest);
                out.imported.push(destName);
                if (!existingBySize[size]) existingBySize[size] = [];
                existingBySize[size].push(dest);
            } catch (eWrite) {
                out.failed.push({ name: rawName, error: String(eWrite) });
            }
        }
        out.ok = out.failed.length === 0;
        cb(out);
        return out;
    }

    function removeFontFiles(folder, relPaths, callback) {
        var out = { ok: false, moved: [], failed: [], error: "", removedRoot: "" };
        var cb = typeof callback === "function" ? callback : function () { };
        var fs = null;
        try { fs = require("fs"); } catch (e) { fs = null; }
        if (!fs) {
            out.error = "当前环境不支持写入字体文件夹";
            cb(out);
            return out;
        }
        var dir = String(folder || "").replace(/\\/g, "/").replace(/\/+$/, "");
        if (!dir) {
            out.error = "未找到 Fonts 文件夹";
            cb(out);
            return out;
        }
        var stamp = String(Date.now());
        var trashRoot = dir + "/" + REMOVED_DIR_NAME + "/" + stamp;
        try { fs.mkdirSync(trashRoot, { recursive: true }); } catch (eMk) {
            out.error = "无法创建回收目录：" + eMk;
            cb(out);
            return out;
        }
        out.removedRoot = trashRoot;
        var list = relPaths || [];
        for (var i = 0; i < list.length; i++) {
            var rawRel = String(list[i] || "").replace(/\\/g, "/").replace(/^\/+/, "");
            if (!rawRel) continue;
            var segs = rawRel.split("/");
            var bad = false;
            for (var s = 0; s < segs.length; s++) {
                if (!segs[s] || segs[s] === "." || segs[s] === ".." || (s === 0 && segs[s].charAt(0) === ".")) { bad = true; break; }
            }
            if (bad) { out.failed.push({ file: rawRel, error: "非法路径" }); continue; }
            var src = dir + "/" + rawRel;
            if (!fs.existsSync(src)) {
                out.failed.push({ file: rawRel, error: "文件不存在" });
                continue;
            }
            var dest = trashRoot + "/" + rawRel;
            try {
                var destDir = dest.slice(0, dest.lastIndexOf("/"));
                if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
                if (fs.existsSync(dest)) {
                    var dot = dest.lastIndexOf(".");
                    var stem = dot > 0 ? dest.slice(0, dot) : dest;
                    var ext = dot > 0 ? dest.slice(dot) : "";
                    var n = 2;
                    while (fs.existsSync(stem + " (" + n + ")" + ext)) n++;
                    dest = stem + " (" + n + ")" + ext;
                }
                try {
                    fs.renameSync(src, dest);
                } catch (eRen) {
                    fs.copyFileSync(src, dest);
                    fs.unlinkSync(src);
                }
                out.moved.push({ file: rawRel, src: src, to: dest, rel: REMOVED_DIR_NAME + "/" + stamp + "/" + rawRel });
            } catch (eMove) {
                out.failed.push({ file: rawRel, error: String(eMove) });
            }
        }
        out.ok = out.failed.length === 0;
        cb(out);
        return out;
    }

    return {
        scan: scan,
        ensureInstalled: ensureInstalled,
        syncLayout: syncLayout,
        signature: signature,
        safeGroupName: safeGroupName,
        comparePostScriptName: comparePostScriptName,
        importFontFiles: importFontFiles,
        removeFontFiles: removeFontFiles,
        REMOVED_DIR_NAME: REMOVED_DIR_NAME,
        // 供面板与测试复用的离线语言识别工具
        detectLang: guessLangByName,
        langFromNameLangs: langFromNameLangs,
        langFromCodePage: codePageToLang,
        parseFontCmapTable: parseFontCmapTable,
        cmapCoverage: cmapCoverage
    };
});
