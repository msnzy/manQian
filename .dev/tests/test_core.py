# -*- coding: utf-8 -*-
"""漫嵌核心逻辑单元测试（标准库 unittest，用内置 runtime/python 执行）。"""
import os
import sys
import json
import shutil
import tempfile
import unittest

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
DEV_DIR = os.path.dirname(TESTS_DIR)
ROOT = os.path.dirname(DEV_DIR)
PROGRAM = os.path.join(ROOT, "Extension")
OCR_DIR = os.path.join(PROGRAM, "model", "ocr")
REPAIR_DIR = os.path.join(PROGRAM, "model", "repair")
TOOLS_DIR = os.path.join(PROGRAM, "tools")
for _p in (OCR_DIR, REPAIR_DIR, TOOLS_DIR, PROGRAM):
    if _p not in sys.path:
        sys.path.insert(0, _p)


class ServiceGuardTest(unittest.TestCase):
    def test_path_whitelist(self):
        import service_guard as g
        tmp = tempfile.mkdtemp(prefix="ft_guard_")
        try:
            f = os.path.join(tmp, "a.png")
            with open(f, "wb") as fh:
                fh.write(b"x")
            self.assertTrue(g.is_allowed_path(f))
            self.assertFalse(g.is_allowed_path(os.path.join(DEV_DIR, "README.md")))
            self.assertFalse(g.is_allowed_path(""))
            self.assertFalse(g.is_allowed_path(None))
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_port_and_token_helpers(self):
        import service_guard as g
        p = g.resolve_port(0)
        self.assertTrue(isinstance(p, int) and 1024 <= p <= 65535)
        self.assertEqual(g.resolve_port(18888), 18888)
        self.assertEqual(g.resolve_token("abc123"), "abc123")
        self.assertTrue(g.token_ok("abc123", "abc123"))
        self.assertFalse(g.token_ok("bad", "abc123"))
        self.assertFalse(g.token_ok("", "abc123"))
        self.assertTrue(g.token_ok("", ""))
        self.assertTrue(g.origin_allowed("", 1234))
        self.assertTrue(g.origin_allowed("http://127.0.0.1:1234", 1234))
        self.assertFalse(g.origin_allowed("http://evil.example", 1234))


class DataDirTestCase(unittest.TestCase):
    def setUp(self):
        self._old_data = os.environ.get("FONTAGS_DATA_DIR")
        self.tmp = tempfile.mkdtemp(prefix="ft_data_")
        os.environ["FONTAGS_DATA_DIR"] = self.tmp

    def tearDown(self):
        if self._old_data is None:
            os.environ.pop("FONTAGS_DATA_DIR", None)
        else:
            os.environ["FONTAGS_DATA_DIR"] = self._old_data
        shutil.rmtree(self.tmp, ignore_errors=True)


class ReportCoreTest(DataDirTestCase):
    def test_report_save_load_escape(self):
        import report_core as rc
        self.assertEqual(os.path.realpath(rc.font_reports_dir()), os.path.realpath(os.path.join(self.tmp, "font-reports")))
        rep = {
            "id": "abcd1234efgh",
            "text": "<script>alert(1)</script>",
            "candidates": [{"name": "F<ont>", "path": "C:/x&y", "score": 0.5, "modelProb": 0.5, "datasetIndex": 0, "rank": 1}],
            "modelAvailable": True,
        }
        self.assertTrue(rc.save_report_to_disk(rep))
        loaded = rc.load_report_from_disk("abcd1234efgh")
        self.assertIsNotNone(loaded)
        self.assertEqual(loaded["text"], rep["text"])
        self.assertIsNone(rc.load_report_from_disk("../secret"))
        self.assertIsNone(rc.load_report_from_disk("a"))
        html = rc.render_font_report_html(loaded)
        self.assertIn("&lt;script&gt;alert(1)&lt;/script&gt;", html)
        self.assertNotIn("<script>alert(1)</script>", html)
        self.assertIn("F&lt;ont&gt;", html)
        missing = rc.render_font_report_missing_html("<b>x</b>")
        self.assertIn("&lt;b&gt;x&lt;/b&gt;", missing)


class OcrCoreTest(DataDirTestCase):
    def test_offline_model_paths(self):
        import ocr_server as srv
        det = srv._resolve_model_dir("PP-OCRv6_medium_det_safetensors")
        self.assertEqual(os.path.realpath(det), os.path.realpath(os.path.join(OCR_DIR, "models", "PP-OCRv6_medium_det_safetensors")))
        self.assertTrue(srv._model_dir_ready(det))
        missing = os.path.join(self.tmp, "missing_model")
        with self.assertRaises(RuntimeError):
            srv.ensure_model(missing)

    def test_max_side_and_punctuation(self):
        import ocr_server as srv
        self.assertEqual(srv._parse_max_side({}), 1800)
        self.assertEqual(srv._parse_max_side({"max_side": "abc"}), 1800)
        self.assertEqual(srv._parse_max_side({"max_side": 10}), 64)
        self.assertEqual(srv._parse_max_side({"max_side": 99999}), 4096)
        self.assertEqual(srv._parse_max_side({"max_side": 1200}), 1200)
        self.assertEqual(srv.normalize_ocr_punctuation("你好,世界!"), "你好，世界！")
        self.assertEqual(srv.normalize_ocr_punctuation("3.14"), "3.14")
        # 三个点的省略号不要变成六个点
        self.assertEqual(srv.normalize_ellipsis("等等...我"), "等等…我")
        self.assertEqual(srv.normalize_ellipsis("等等......我"), "等等…我")
        self.assertEqual(srv.normalize_ellipsis("等等……我"), "等等…我")
        self.assertEqual(srv.normalize_ocr_punctuation("等等...我"), "等等…我")
        self.assertEqual(srv.normalize_ocr_punctuation("等等......我"), "等等…我")
        self.assertEqual(srv.normalize_ocr_punctuation("等等……我"), "等等…我")
        self.assertEqual(srv.normalize_ocr_punctuation("Version 2.0 (2026-12-19)"), "Version 2.0 (2026-12-19)")

    def test_non_dict_body_and_path_guard(self):
        import ocr_server as srv
        r1 = srv.process_ocr(["not", "dict"])
        self.assertEqual(getattr(r1, "status_code", 0), 400)
        r2 = srv.process_font("not-dict")
        self.assertEqual(getattr(r2, "status_code", 0), 400)
        r3 = srv._process_ocr_inner({"image_path": os.path.join(DEV_DIR, "README.md")}, None)
        self.assertEqual(getattr(r3, "status_code", 0), 400)
        r4 = srv._process_ocr_inner({}, None)
        self.assertEqual(getattr(r4, "status_code", 0), 400)
        r5 = srv._process_font_inner({"image_path": os.path.join(DEV_DIR, "README.md")})
        self.assertEqual(getattr(r5, "status_code", 0), 400)


class OcrExpandVerticalAndFontCoverageTest(DataDirTestCase):
    """选区外扩坐标换算 / 竖排候选与碎片合并 / 竖排标点规范化。"""

    def _png(self, name, img):
        p = os.path.join(self.tmp, name)
        img.save(p)
        return p

    class _FakeEngine:
        def __init__(self):
            self.detect_calls = []
            self.rec_calls = []

        def detect(self, rgb):
            import numpy as np
            self.detect_calls.append(tuple(rgb.shape[:2]))
            arr = rgb.astype(np.int32)
            polys, scores = [], []

            def add_mask(mask, sc):
                if not mask.any():
                    return
                ys, xs = np.where(mask)
                x1, y1, x2, y2 = int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1
                polys.append(np.array([[x1, y1], [x2, y1], [x2, y2], [x1, y2]], dtype=np.float32))
                scores.append(sc)

            green = (arr[:, :, 1] > 140) & (arr[:, :, 0] < 110) & (arr[:, :, 2] < 110)
            yellow = (arr[:, :, 0] > 160) & (arr[:, :, 1] > 140) & (arr[:, :, 2] < 100)
            add_mask(green | yellow, 0.92)
            add_mask((arr[:, :, 0] > 170) & (arr[:, :, 1] < 100) & (arr[:, :, 2] < 100), 0.95)
            add_mask((arr[:, :, 2] > 170) & (arr[:, :, 0] < 100) & (arr[:, :, 1] < 100), 0.90)
            return polys, scores

        def recognize(self, imgs):
            out = []
            for im in imgs:
                import numpy as np
                self.rec_calls.append(im.size)
                arr = np.array(im.convert("RGB")).astype(np.int32)
                red = (arr[:, :, 0] > 170) & (arr[:, :, 1] < 100) & (arr[:, :, 2] < 100)
                blue = (arr[:, :, 2] > 170) & (arr[:, :, 0] < 100) & (arr[:, :, 1] < 100)
                green = (arr[:, :, 1] > 140) & (arr[:, :, 0] < 110) & (arr[:, :, 2] < 110)
                yellow = (arr[:, :, 0] > 160) & (arr[:, :, 1] > 140) & (arr[:, :, 2] < 100)
                h, w = arr.shape[:2]
                if green.any() and yellow.any():
                    left_g = int(green[:, :max(1, w // 2)].sum()) > int(green[:, w // 2:].sum())
                    right_y = int(yellow[:, w // 2:].sum()) > int(yellow[:, :max(1, w // 2)].sum())
                    top_g = int(green[:max(1, h // 2), :].sum()) > int(green[h // 2:, :].sum())
                    bottom_y = int(yellow[h // 2:, :].sum()) > int(yellow[:max(1, h // 2), :].sum())
                    if left_g and right_y and not (top_g and bottom_y):
                        out.append({"text": "咦", "score": 0.97})
                    elif top_g and bottom_y:
                        out.append({"text": "泰吧", "score": 0.88})
                    else:
                        out.append({"text": "咦", "score": 0.97})
                elif red.any():
                    out.append({"text": "目标文字", "score": 0.99})
                elif blue.any():
                    out.append({"text": "邻居", "score": 0.95})
                else:
                    out.append({"text": "", "score": 0.0})
            return out

    def test_pad_origin_and_region_filter(self):
        import ocr_server as srv
        self.assertEqual(srv._parse_pad_origin({"origin": [12, 15], "origSize": [100, 200]}, 124, 230),
                         (12, 15, 100, 200, True))
        self.assertEqual(srv._parse_pad_origin({}, 100, 200), (0, 0, 100, 200, False))
        pl, pt, sw, sh, ex = srv._parse_pad_origin({"origin": [12, 15], "origSize": [9999, 9999]}, 124, 230)
        self.assertEqual((pl, pt, sw, sh, ex), (12, 15, 112, 215, True))
        pl, pt, sw, sh, ex = srv._parse_pad_origin({"origin": [-5, "bad"], "origSize": [100]}, 100, 100)
        self.assertEqual((pl, pt, sw, sh, ex), (0, 0, 100, 100, False))
        # 过滤规则：完全在内 / 中心在内 / 重叠>=35% / 完全在外
        self.assertTrue(srv._box_in_region_keep([[10, 10], [50, 10], [50, 50], [10, 50]], 80, 60))
        self.assertTrue(srv._box_in_region_keep([[60, 5], [95, 5], [95, 55], [60, 55]], 80, 60))
        self.assertFalse(srv._box_in_region_keep([[90, 5], [120, 5], [120, 55], [90, 55]], 80, 60))
        # 重叠比例低于 35% 且中心在外 → 丢弃
        self.assertFalse(srv._box_in_region_keep([[-20, -10], [5, -10], [5, 3], [-20, 3]], 80, 60))

    def test_expanded_selection_crops_back_and_filters_neighbor(self):
        import ocr_server as srv
        from PIL import Image, ImageDraw
        sel_w, sel_h = 80, 60
        pad_l, pad_t, pad_r, pad_b = 10, 15, 20, 25
        clip_w, clip_h = pad_l + sel_w + pad_r, pad_t + sel_h + pad_b
        im = Image.new("RGB", (clip_w, clip_h), (255, 255, 255))
        dr = ImageDraw.Draw(im)
        dr.rectangle([pad_l + 8, pad_t + 8, pad_l + sel_w - 8, pad_t + sel_h - 8], fill=(220, 30, 30))
        dr.rectangle([pad_l + sel_w + 1, pad_t + 5, clip_w - 2, pad_t + 35], fill=(30, 30, 220))
        p = self._png("expanded.png", im)
        eng = self._FakeEngine()
        res = srv._process_ocr_inner({"image_path": p, "origin": [pad_l, pad_t], "origSize": [sel_w, sel_h]}, eng)
        self.assertIsInstance(res, dict, res)
        self.assertTrue(res["ok"])
        self.assertEqual((res["width"], res["height"]), (sel_w, sel_h))
        self.assertEqual((res["clipWidth"], res["clipHeight"]), (clip_w, clip_h))
        texts = [ln["text"] for ln in res["lines"]]
        self.assertEqual(texts, ["目标文字"], texts)
        b = res["lines"][0]["box"]
        self.assertTrue(-1 <= b[0] and b[2] <= sel_w + 1 and -1 <= b[1] and b[3] <= sel_h + 1, b)
        cached = srv.get_ocr_image(res["imageId"])
        self.assertEqual(tuple(cached.shape[:2]), (sel_h, sel_w))
        # 第二次检测用更小 pad 重试（外部邻段框被滤掉）
        self.assertGreaterEqual(len(eng.detect_calls), 1)
        # 旧调用（不带 origin/origSize）保持原样：不裁回、不过滤
        eng2 = self._FakeEngine()
        res2 = srv._process_ocr_inner({"image_path": p}, eng2)
        self.assertTrue(res2["ok"])
        self.assertEqual((res2["width"], res2["height"]), (clip_w, clip_h))
        self.assertEqual(set(ln["text"] for ln in res2["lines"]), {"目标文字", "邻居"})

    def test_near_square_vertical_prior_tries_ccw(self):
        import ocr_server as srv
        from PIL import Image, ImageDraw
        # 竖长选区（100x180）内一个近方形框（60x60）：竖排先验 → 第一轮直接 ccw
        im = Image.new("RGB", (100, 180), (255, 255, 255))
        dr = ImageDraw.Draw(im)
        dr.rectangle([20, 40, 80, 70], fill=(30, 180, 30))     # 上半绿
        dr.rectangle([20, 70, 80, 100], fill=(220, 180, 30))   # 下半黄
        p = self._png("vert_square.png", im)
        eng = self._FakeEngine()
        res = srv._process_ocr_inner({"image_path": p}, eng)
        self.assertTrue(res["ok"], res)
        self.assertEqual(len(res["lines"]), 1, res["lines"])
        self.assertEqual(res["lines"][0]["text"], "咦")
        self.assertTrue(res["lines"][0]["vertical"])
        # 第一轮就应识别出竖排，不需要补试第二轮
        self.assertEqual(len(eng.rec_calls), 1, eng.rec_calls)

    def test_near_square_horizontal_prior_retries_other_orientation(self):
        import ocr_server as srv
        from PIL import Image, ImageDraw
        # 横长选区（180x100），近方形框第一轮横排误读分低 → 第二轮补试 ccw 取高分
        im = Image.new("RGB", (180, 100), (255, 255, 255))
        dr = ImageDraw.Draw(im)
        dr.rectangle([20, 20, 80, 50], fill=(30, 180, 30))
        dr.rectangle([20, 50, 80, 80], fill=(220, 180, 30))
        p = self._png("horz_square.png", im)
        eng = self._FakeEngine()
        res = srv._process_ocr_inner({"image_path": p}, eng)
        self.assertTrue(res["ok"], res)
        self.assertEqual(len(res["lines"]), 1, res["lines"])
        self.assertEqual(res["lines"][0]["text"], "咦")
        self.assertTrue(res["lines"][0]["vertical"])
        self.assertEqual(len(eng.rec_calls), 2, eng.rec_calls)

    def test_vertical_punctuation_normalization(self):
        import ocr_server as srv
        self.assertEqual(srv.normalize_vertical_punctuation("不是的："), "不是的…")
        self.assertEqual(srv.normalize_vertical_punctuation("不是的.."), "不是的…")
        self.assertEqual(srv.normalize_vertical_punctuation("不是的..."), "不是的…")
        self.assertEqual(srv.normalize_vertical_punctuation("不是的…"), "不是的…")
        self.assertEqual(srv.normalize_vertical_punctuation("不是的……"), "不是的…")
        self.assertEqual(srv.normalize_vertical_punctuation("不是的......"), "不是的…")
        self.assertEqual(srv.normalize_vertical_punctuation("Hello."), "Hello.")
        self.assertEqual(srv.normalize_vertical_punctuation("3.14"), "3.14")
        self.assertEqual(srv.normalize_vertical_punctuation("啊～"), "啊～")

    def _vitem(self, text, box):
        import numpy as np
        x1, y1, x2, y2 = box
        return {
            "text": text, "score": 0.95, "det": 0.9,
            "box": [x1, y1, x2, y2],
            "poly": [[x1, y1], [x2, y1], [x2, y2], [x1, y2]],
            "vertical": True, "crop": np.zeros((4, 4, 3), dtype=np.uint8),
        }

    def test_vertical_column_gap_merge_and_fragment_reclassify(self):
        import ocr_server as srv
        # 省略号造成的大间隙（3 个字高）：同列无其它块侵入 → 合并
        a = self._vitem("咦", [40, 10, 70, 40])
        b = self._vitem("啊", [40, 130, 70, 160])
        out = srv._merge_vertical_columns([a, b])
        self.assertEqual(len(out), 1, out)
        self.assertEqual(out[0]["text"], "咦啊")
        # 间隙过大（约 6.7 字高）→ 不合并
        c = self._vitem("啊", [40, 240, 70, 270])
        out2 = srv._merge_vertical_columns([self._vitem("咦", [40, 10, 70, 40]), c])
        self.assertEqual(len(out2), 2, out2)
        # 短横排碎片与竖排块同列对齐 → 改判竖排并并入同列
        v = self._vitem("總之請妳", [60, 10, 90, 110])
        frag = {"text": "啊", "score": 0.9, "det": 0.9, "box": [62, 118, 88, 148],
                "poly": [[62, 118], [88, 118], [88, 148], [62, 148]], "vertical": False,
                "crop": __import__("numpy").zeros((4, 4, 3), dtype="uint8")}
        merged = srv.merge_recognized_lines([v, frag], prefer_vertical=True)
        self.assertEqual(len(merged), 1, merged)
        self.assertTrue(merged[0]["vertical"])
        self.assertIn("總之請妳", merged[0]["text"])
        self.assertIn("啊", merged[0]["text"])

    def test_ocr_fixes_wiring_static(self):
        def read(*rel):
            with open(os.path.join(PROGRAM, *rel), "r", encoding="utf-8") as f:
                return f.read()
        jsx = read("jsx", "jsx_main.jsx")
        for k in ("copyBounds", "copyWidth", "copyHeight", "origSize", "res.pad", "fallbackFonts",
                  "doc.selection.select([[x1 - padL", "hasPad"):
            self.assertIn(k, jsx, k)
        srv = read("model", "ocr", "ocr_server.py")
        for k in ("def _parse_pad_origin(", "def _box_in_region_keep(", "def _split_columns_by_projection(",
                  "def normalize_vertical_punctuation(", "prefer_vertical=vertical_prior", "clipWidth",
                  "vertical_prior", "not_wide_flags", "_split_columns_by_projection(c)"):
            self.assertIn(k, srv, k)
        ocr = read("js", "ocr-ui.js")
        for k in ("origin: info.origin || [0, 0]", "origSize: info.origSize", "res.clipWidth",
                  "ocrPickGenerateFont(genTextAll)", "ocrFontCovers", "g_ocrFontPickInfo", "fallbackFonts",
                  "ocrCollectGenerateFonts", "ocrFontInPs", "g_psFontPsReady", "ocrPsFontMapRefresh",
                  "obj.fontError", "ocrDispatchGenerateLayers"):
            self.assertIn(k, ocr, k)
        for k in ("function ps_getAvailableFontPs(",
                  "function _ftTextLayerHasFont(", "_ftApplyFontToTextLayer(layer, fontName)",
                  "res.fontError = String(fontName)", "function ps_replaceMissingFonts("):
            self.assertIn(k, jsx, k)
        # 手动重新检测后不再需要的自动检测签名函数已移除
        self.assertNotIn("ps_getFontCheckSignature", jsx)
        self.assertNotIn("_ftFontCheckDocSig", jsx)
        fc = read("js", "fontcheck-ui.js")
        for k in ("runFontCheck(", "fcBuildResultText", "_字体检测.txt", "fcOpenReplacePanel",
                  "fcOpenReplacePanel"):
            self.assertIn(k, fc, k)
        # 手动「重新检测」：不再后台自动轮询
        self.assertNotIn("startFontCheckDocPoll", fc)
        self.assertNotIn("ftFontCheckDocPoll", fc)
        self.assertNotIn("FC_AUTO_FULL_RESCAN_MS", fc)
        self.assertNotIn("fcSuggestReplacement", fc)
        self.assertIn('escapeHtml(tip)', fc)
        idx = read("index.html")
        for k in ('id="fontcheck_run"', "重新检测", "导出结果"):
            self.assertIn(k, idx, k)
        self.assertNotIn("fc_filter_inp", idx)
        self.assertNotIn("fc_only_issue", idx)
        self.assertNotIn("fontcheck_replace", idx)
        self.assertNotIn("复制结果", idx)
        self.assertNotIn("自动检测", idx)
        self.assertIn(">重新检测<", idx)
        ff = read("js", "font-folder.js")
        for k in ("function parseFontCmapTable(", "function cmapCoverage(", "parseFontCmapTable: parseFontCmapTable",
                  "cmapCoverage: cmapCoverage", "meta.cmap = parseFontCmapTable(", "cmap: meta.cmap || []"):
            self.assertIn(k, ff, k)
        main = read("js", "main.js")
        self.assertIn("_cmapRanges", main)
        self.assertIn("rec.cmap", main)

    def test_split_columns_by_projection(self):
        import ocr_server as srv
        import numpy as np
        # 两列竖排墨迹（中间留白）→ 切出 2 列
        img = np.full((120, 100, 3), 255, dtype=np.uint8)
        img[10:110, 12:34] = 0
        img[10:110, 62:86] = 0
        cols = srv._split_columns_by_projection(img)
        self.assertEqual(len(cols), 2, cols)
        self.assertLess(cols[0][1], cols[1][0])
        # 单列墨迹 → 不拆分
        one = np.full((120, 100, 3), 255, dtype=np.uint8)
        one[10:110, 20:70] = 0
        self.assertEqual(srv._split_columns_by_projection(one), [])

    def test_ocr_core_wiring_and_crop_support(self):
        def read(*rel):
            with open(os.path.join(PROGRAM, *rel), "r", encoding="utf-8") as f:
                return f.read()
        srv = read("model", "ocr", "ocr_server.py")
        for k in ("def process_ocr(", "def _process_ocr_inner(", "def process_font(",
                  "crop_req = body.get(\"crop\")", "is_crop", "crop_x0", "\"cropOrigin\"",
                  "OCR_API_VERSION = 7", '"api": OCR_API_VERSION',
                  "def normalize_ellipsis(", "text = normalize_ellipsis(item[\"text\"])"):
            self.assertIn(k, srv, k)
        for k in ("def process_detect(", '"/detect"', "_detect_bubble_flags", "_find_bubble_components"):
            self.assertNotIn(k, srv, k)
        ls = read("js", "local-service.js")
        for k in ("spec.minApi", "function killPortBestEffort(", "taskkill /F /PID", "netstat -ano -p tcp"):
            self.assertIn(k, ls, k)
        jsx = read("jsx", "jsx_main.jsx")
        for k in ("function ps_copySelectionToClipboard(", "function ps_ocrLocateBox(",
                  "function ps_ocrSelectLassoTool(", "function ps_ocrCheckSelection(",
                  "function ps_ocrSaveTxtFile(", "function ps_ocrGenerateTextLayers("):
            self.assertIn(k, jsx, k)
        for k in ("ps_ocrShowRegions", "ps_ocrFocusRegion", "ps_ocrClearRegions", "ps_ocrGetSelectionBounds",
                  "ps_ocrCopyCanvasToClipboard", "OCR_REGION_LAYER_NAME", "_ftOcrHideRegionOverlay",
                  "PathPointInfo", "doc.pathItems.add"):
            self.assertNotIn(k, jsx, k)
        ocr = read("js", "ocr-ui.js")
        for k in ("function runOcrSelection()", "function renderOcrResults(res)",
                  "function ocrMergeLines(", "function ocrDeleteLine(",
                  "function ocrLocateLine(", "function ocrRecognizeFont(", "function ocrGenerateLayers(",
                  "function ocrFormatTxtEditor(", "function ocrParseTxtEditor(",
                  '"/ocr"', "max_side: 1800", "minApi: 7", "function ocrCollapseEllipsis("):
            self.assertIn(k, ocr, k)
        for k in ("ocrSplitLine", "ocrPickSplitPos", "拆分为两段"):
            self.assertNotIn(k, ocr, k)
        for k in ("ocrRunDetectAll", "ocrClearDetect", "ocrPushRegionsToCanvas", "ocrPollCanvasSelection",
                  "ocrClusterBubbleBoxes", "ocrFilterBubbleBoxes", "ocrPadBubbleBoxes",
                  "ocrParamsSyncUI", "ocrMaxSideGet", "ocrBoxModeGet", "ocrBoxPadGet",
                  "ocr_boxes", "ocr_box_row", "ocr_overlay", "ocrRegionBadgeHtml", "g_ocrDetect"):
            self.assertNotIn(k, ocr, k)
        idx = read("index.html")
        for k in ('id="ocr_run"', 'id="ocr_result"', 'id="ocr_doc"', 'id="ocr_device_seg"',
                  'id="ocr_txt_toggle"', "<span>编辑</span>"):
            self.assertIn(k, idx, k)
        self.assertNotIn('data-act="split"', idx)
        self.assertNotIn("拆分为两段", idx)
        for k in ('id="ocr_params_box"', 'id="ocr_params_toggle"', 'id="ocr_detect_all"',
                  'id="ocr_maxside"', 'id="ocr_boxpad"', 'id="ocr_boxmode_seg"',
                  'id="ocr_overlay"', 'id="ocr_boxes"'):
            self.assertNotIn(k, idx, k)
        css = read("css", "panel.css")
        for k in (".page5 .ocr_doc {", ".page5 .ocr_line {", ".page8 .ocrset_dev_seg .rp_seg_btn {"):
            self.assertIn(k, css, k)
        for k in (".page5 .ocr_params_box {", ".page5 .ocr_params_action {", ".page5 .rp_range {",
                  ".page5 .ocr_reg_badge {", ".page5 .ocr_overlay {", ".page5 .ocr_boxes {"):
            self.assertNotIn(k, css, k)

    def test_ocr_crop_server_logic(self):
        import ocr_server as srv
        import numpy as np

        class FakeEngine:
            device = "cpu"
            device_name = "fake"

            def detect(self, img_rgb):
                h, w = img_rgb.shape[:2]
                x1, y1 = int(w * 0.5), int(h * 0.4)
                x2, y2 = int(w * 0.8), int(h * 0.6)
                poly = np.array([[x1, y1], [x2, y1], [x2, y2], [x1, y2]], dtype=np.float32)
                return [poly], [0.93]

            def recognize(self, crops):
                return [{"text": "HELLO", "score": 0.98} for _ in crops]

        img = np.full((200, 300, 3), 240, dtype=np.uint8)
        img[80:120, 150:240] = 20
        old_reader = srv.read_clipboard_image
        srv.read_clipboard_image = lambda: img.copy()
        try:
            eng = FakeEngine()
            self.assertEqual(srv.OCR_API_VERSION, 7)
            # /ocr + crop：从整页图裁框识别，坐标换算回整页
            res2 = srv._process_ocr_inner({"clipboard": True, "crop": [150, 80, 240, 120]}, eng)
            self.assertTrue(res2["ok"], res2)
            self.assertEqual(len(res2["lines"]), 1, res2)
            self.assertEqual(res2["lines"][0]["text"], "HELLO")
            self.assertEqual(res2["lines"][0]["box"], [195, 95, 224, 104])
            self.assertEqual((res2["width"], res2["height"]), (300, 200))
            # 无 crop 的普通识别不受影响
            res3 = srv._process_ocr_inner({"clipboard": True}, eng)
            self.assertTrue(res3["ok"], res3)
            self.assertEqual(res3["lines"][0]["box"], [150, 80, 240, 120])
        finally:
            srv.read_clipboard_image = old_reader


class RepairCoreTest(DataDirTestCase):
    def test_validation_and_clamp(self):
        import repair_server as rs
        self.assertEqual(rs._clamp(rs._to_int("abc", 5), 0, 10), 5)
        self.assertEqual(rs._clamp(rs._to_int("99", 5), 0, 10), 10)
        r1 = rs.process_repair(["x"])
        self.assertEqual(getattr(r1, "status_code", 0), 400)
        img = os.path.join(self.tmp, "a.png")
        mask = os.path.join(self.tmp, "m.png")
        for p in (img, mask):
            with open(p, "wb") as fh:
                fh.write(b"x")
        r2 = rs.process_repair({"image_path": os.path.join(DEV_DIR, "README.md"), "mask_path": mask})
        self.assertEqual(getattr(r2, "status_code", 0), 400)
        r3 = rs.process_repair({"image_path": img, "mask_path": mask,
                                "output_path": os.path.join(DEV_DIR, "evil.png")})
        self.assertEqual(getattr(r3, "status_code", 0), 400)
        r4 = rs.process_repair({"image_path": img, "mask_path": mask,
                                "output_path": os.path.join(self.tmp, "out.jpg")})
        self.assertEqual(getattr(r4, "status_code", 0), 400)


class FontInstallAndJsxTest(unittest.TestCase):
    def test_data_safety_layer1_fixes(self):
        def rd(*rel):
            with open(os.path.join(PROGRAM, *rel), "r", encoding="utf-8") as f:
                return f.read()
        ff = rd("js", "font-folder.js")
        main = rd("js", "main.js")
        i18n = rd("js", "i18n.js")
        # 1. 相对路径作为文件键，禁止覆盖已有目标
        self.assertIn("function relFileKey(groupName, fileName)", ff)
        self.assertIn("var rk = relFileKey(groupName, fileName).toLowerCase();", ff)
        self.assertIn("var rk = relFileKey(name, gn).toLowerCase();", ff)
        self.assertIn('if (fs.existsSync(to)) throw new Error("目标文件已存在', ff)
        self.assertIn("var key = relFileKey(groupFolder, nm).toLowerCase();", ff)
        self.assertIn("var rk2 = relFileKey(folderName, nf).toLowerCase();", ff)
        self.assertIn("out.relPath = String(m.relPath || m._relPath)", ff)
        self.assertIn("_relPath:", main)
        # 2. 写盘失败抛错且不更新内存缓存，避免误删旧格式文件
        self.assertIn('if (!written) throw new Error("写入文件失败：" + filePath);', ff)
        self.assertNotIn('try { fs.writeFileSync(filePath, text, "utf8"); } catch (eW) { }', ff)
        # 3. 预览字体缓存以 size+mtime 为键，失败不缓存空值
        self.assertNotIn("if (g_ftDisplayUrlCache[rel] !== undefined)", main)
        self.assertIn('var key = (rel.toLowerCase() + "|" + String(st.size || 0) + "|" + String(mtime));', main)
        self.assertIn("if (Object.prototype.hasOwnProperty.call(g_ftDisplayUrlCache, key))", main)
        self.assertNotIn('g_ftDisplayUrlCache[rel] = ""', main)
        # 4. 繁体转换跳过用户数据与已自写属性
        self.assertIn("if (ftSkip(n, false)) continue;", i18n)
        self.assertIn('ftTakeAttr(node, "title", true);', i18n)
        # 5. 已安装字体集合按真实结果重建，清掉失败/卸载残留
        self.assertIn("function setHostFontNames(psList)", main)
        self.assertIn("try { setHostFontNames([]); }", main)
        self.assertIn("if (g_lastFontScanRecords === records) {", main)
        self.assertIn("setHostFontNames(usableRecords);", main)

    def test_perf_stability_layer2_fixes(self):
        def rd(*rel):
            with open(os.path.join(PROGRAM, *rel), "r", encoding="utf-8") as f:
                return f.read()
        main = rd("js", "main.js")
        ff = rd("js", "font-folder.js")
        repair = rd("js", "repair.js")
        ocrui = rd("js", "ocr-ui.js")
        jsx = rd("jsx", "jsx_main.jsx")
        srv = rd("model", "ocr", "ocr_server.py")
        # 6. 静默重扫只在结构变化时立即落盘；基线刷新去重
        self.assertIn("var structureChanged = !g_lastFolderSyncSig || curSyncSig !== g_lastFolderSyncSig;", main)
        self.assertIn("var g_lastBaselineAt = 0;", main)
        # 7. 安装串行队列 + 原子缓存
        self.assertIn("var g_installQueue = [];", ff)
        self.assertIn("function runEnsureInstalled(", ff)
        self.assertIn('var cacheTmp = cachePath + ".tmp-"', ff)
        # 8. @font-face 增量复用与 CSSOM 局部增删
        self.assertIn("function ftFaceRecSame(a, b)", main)
        self.assertIn("g_faceRuleTextByAlias", main)
        self.assertIn("sheet.insertRule(nextRules[insList[ii]], sheet.cssRules.length)", main)
        # 9. 增量 DOM 锚点二分查找 + 单次滚动校正
        self.assertIn("二分查找视口顶部锚点", main)
        self.assertIn("var mid = (lo + hi) >> 1;", main)
        # 10. JSX 大载荷唯一文件、读后删除、移除 eval 回退
        self.assertIn('var p = dir + "/jsx-payload-"', main)
        self.assertIn("function _ftJsonParseStrict(txt)", jsx)
        self.assertIn("f.remove()", jsx)
        self.assertNotIn('eval("(" +', jsx)
        # 11. 修补中间文件按 jobId 隔离
        self.assertIn("function repairNewJobId()", repair)
        self.assertIn("repairPruneOldJobs(", repair)
        self.assertIn("var jobId = repairNewJobId();", repair)
        # 12. 设备切换等待活跃推理结束
        self.assertIn("STATE_COND = threading.Condition(STATE_LOCK)", srv)
        self.assertIn("DEVICE_SWITCHING = True", srv)
        self.assertIn("if DEVICE_SWITCHING:", srv)
        # 13. 方向判断批量推理
        self.assertIn("def direction_batch(self, crops_bgr):", srv)
        self.assertIn('yeng.direction_batch([items[idx]["crop"] for idx in sub_idxs])', srv)
        self.assertIn("for b0 in range(0, len(cand_idxs), 12):", srv)
        # 14. 轮询降频
        self.assertIn("}, 3500);", ocrui)
        self.assertIn("var FT_REPAIR_POLL_MS = 3000;", repair)

    def test_font_install_helper_basics(self):
        import font_install as fi
        self.assertEqual(fi._reg_suffix("a.otf"), " (OpenType)")
        self.assertEqual(fi._reg_suffix("a.ttf"), " (TrueType)")
        names, files = fi.read_installed()
        self.assertIsInstance(names, set)
        self.assertIsInstance(files, set)
        out = fi.install_from_payload(os.path.join(tempfile.gettempdir(), "no-such-payload-xyz.json"))
        self.assertFalse(out["ok"])
        out2 = fi.cleanup_from_cache(os.path.join(tempfile.gettempdir(), "no-such-cache-xyz.json"))
        self.assertFalse(out2["ok"])
        # 同族多字重精确判重：仅注册表里存在家族名时不能把其它字重误判为已安装
        self.assertFalse(fi._entry_installed(
            "WenYuanRoundedSC-Thin.ttf", ["文渊圆体 Thin", "WenYuanRoundedSC-Thin"], set(), {"文渊圆体"}))
        self.assertTrue(fi._entry_installed(
            "WenYuanRoundedSC-Thin.ttf", ["文渊圆体 Thin", "WenYuanRoundedSC-Thin"], set(), {"文渊圆体 thin"}))
        self.assertTrue(fi._entry_installed(
            "WenYuanRoundedSC-Thin.ttf", [], {"wenyuanroundedsc-thin.ttf"}, set()))
        # 注册表数值名称按完整字体名（含字重）+ 类型后缀，同族字重互不覆盖
        self.assertEqual(fi._reg_value_name({"displayName": "文渊圆体 Thin"}, "x.ttf"), "文渊圆体 Thin (TrueType)")
        self.assertEqual(fi._reg_value_name({"displayName": "文渊圆体 Thin"}, "x.otf"), "文渊圆体 Thin (OpenType)")
        self.assertEqual(fi._font_display_name({"name": "文渊圆体 Bold"}, "a.ttf"), "文渊圆体 Bold")
        ff = ""
        with open(os.path.join(PROGRAM, "js", "font-folder.js"), "r", encoding="utf-8") as fh:
            ff = fh.read()
        self.assertIn("displayName: f.name || f.displayName || f.family || \"\"", ff)
        self.assertNotIn("var names = [f.family, f.name, f.postScriptName];", ff)

    def test_backup_counts_only_font_files_and_ignores_name_db(self):
        import backup as bk
        import zipfile
        tmp = tempfile.mkdtemp(prefix="ft_bk_")
        try:
            fonts = os.path.join(tmp, "Fonts")
            gdir = os.path.join(fonts, "G")
            os.makedirs(gdir)
            with open(os.path.join(fonts, "Fonts.json"), "w", encoding="utf-8") as fh:
                fh.write("{}")
            with open(os.path.join(gdir, "G.json"), "w", encoding="utf-8") as fh:
                fh.write("{}")
            with open(os.path.join(fonts, "a.ttf"), "wb") as fh:
                fh.write(b"x")
            with open(os.path.join(gdir, "b.otf"), "wb") as fh:
                fh.write(b"y")
            cfg = os.path.join(tmp, "cfg")
            os.makedirs(cfg)
            with open(os.path.join(cfg, "settings.json"), "w", encoding="utf-8") as fh:
                fh.write('{"fontSize": 18}')
            with open(os.path.join(cfg, "font-name-db.json"), "w", encoding="utf-8") as fh:
                fh.write('{"version":1,"fonts":{"a":{"ps":"A","name":"A字体"}}}')
            zp = os.path.join(tmp, "out.zip")
            exp = bk.do_export(zp, cfg, fonts)
            self.assertTrue(exp["ok"])
            self.assertEqual(exp["fonts"], 2)
            with zipfile.ZipFile(zp, "r") as z:
                names = z.namelist()
                self.assertIn("settings.json", names)
                self.assertIn("Fonts/Fonts.json", names)
                self.assertNotIn("font-name-db.json", names)
                self.assertNotIn("manifest.json", names)
                self.assertNotIn("fontages.json", names)
                st = json.loads(z.read("settings.json").decode("utf-8"))
                self.assertEqual(st["fontSize"], 18)
                self.assertEqual(st["_backup"]["fonts"], 2)
                self.assertEqual(st["_backup"]["app"], "manqian")
            cfg2 = os.path.join(tmp, "cfg2")
            fonts2 = os.path.join(tmp, "Fonts2")
            os.makedirs(cfg2)
            os.makedirs(fonts2)
            imp = bk.do_import(zp, cfg2, fonts2)
            self.assertTrue(imp["ok"])
            self.assertEqual(imp["fonts"], 2)
            self.assertFalse(os.path.isfile(os.path.join(cfg2, "font-name-db.json")))
            with open(os.path.join(cfg2, "settings.json"), "r", encoding="utf-8") as fh:
                st2 = json.load(fh)
            self.assertEqual(st2["fontSize"], 18)
            self.assertNotIn("_backup", st2)
            # 兼容旧备份：带 manifest.json / fontages.json 且 settings 无 _backup 时仍能导入
            legacy_zip = os.path.join(tmp, "legacy.zip")
            with zipfile.ZipFile(legacy_zip, "w") as z:
                z.writestr("manifest.json", '{"app":"manqian","fonts":1}')
                z.writestr("fontages.json", '{"version":2,"list":[]}')
                z.writestr("settings.json", '{"fontSize": 20}')
                z.writestr("Fonts/a.ttf", b"x")
            cfg3 = os.path.join(tmp, "cfg3")
            fonts3 = os.path.join(tmp, "Fonts3")
            os.makedirs(cfg3)
            os.makedirs(fonts3)
            leg = bk.do_import(legacy_zip, cfg3, fonts3)
            self.assertTrue(leg["ok"])
            self.assertEqual(leg["fonts"], 1)
            self.assertTrue(os.path.isfile(os.path.join(cfg3, "fontages.json")))
            with open(os.path.join(cfg3, "settings.json"), "r", encoding="utf-8") as fh:
                leg_settings = json.load(fh)
            self.assertEqual(leg_settings["fontSize"], 20)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_jsx_txt_overwrite_protocol(self):
        p = os.path.join(PROGRAM, "jsx", "jsx_main.jsx")
        with open(p, "r", encoding="utf-8") as f:
            src = f.read()
        self.assertIn('res.reason = "exists"', src)
        self.assertIn("var allowOverwrite = !!data.overwrite;", src)
        # 保存 TXT 的界面逻辑在拆分后的 ocr-ui.js 中（与 main.js 共同加载）
        msrc = ""
        for rel in ("main.js", "ocr-ui.js"):
            with open(os.path.join(PROGRAM, "js", rel), "r", encoding="utf-8") as f:
                msrc += f.read() + "\n"
        self.assertIn('obj.reason === "exists"', msrc)
        self.assertIn("window.confirm(", msrc)


class P0OptimizationTest(unittest.TestCase):
    """修补窗口导出 / JSX 指纹缓存 / 预热限流 / OCR 死代码清理 的回归断言。"""

    def _read(self, *rel):
        with open(os.path.join(PROGRAM, *rel), "r", encoding="utf-8") as f:
            return f.read()

    def test_repair_export_without_new_document(self):
        jsx = self._read("jsx", "jsx_main.jsx")
        # 修补导出不新建任何临时文档：整幅 saveAs 副本 + 临时蒙版图层（用完即删）
        self.assertIn("function _ftRepairExportMaskPng(", jsx)
        self.assertIn("function _ftRepairSavePng(", jsx)
        self.assertNotIn("doc.duplicate(", jsx)
        self.assertNotIn("tmp.crop(", jsx)
        self.assertNotIn("__ft_repair_window_tmp__", jsx)
        self.assertNotIn("FT_REPAIR_EXPORT_MARGIN", jsx)
        self.assertIn("maskLayer.remove()", jsx)
        # 整个准备过程合并成一步历史记录
        self.assertIn("suspendHistory(", jsx)
        # repair.js 把图像原点传给服务端
        rep = self._read("js", "repair.js")
        self.assertIn("reqBody.origin", rep)
        self.assertIn("prep.origin", rep)
        # 服务端支持 origin 换算
        srv = self._read("model", "repair", "repair_server.py")
        self.assertIn('(body or {}).get("origin")', srv)
        self.assertIn('"paste_rect": patch_rect', srv)
        self.assertIn('"origin": [ox, oy]', srv)

    def test_jsx_eval_cache_and_prewarm_cap(self):
        main = self._read("js", "main.js")
        self.assertIn("function ftJsxMainSig()", main)
        self.assertIn("g_jsxFreshSig", main)
        self.assertIn("FT_PREWARM_MAX", main)
        self.assertIn("items.length < FT_PREWARM_MAX ? items.length : FT_PREWARM_MAX", main)

    def test_ocr_dead_glyph_matching_removed(self):
        srv = self._read("model", "ocr", "ocr_server.py")
        for dead in ("def match_fonts(", "def glyph_similarity(", "def render_text_mask(",
                     "def normalize_mask(", "def get_pil_font(", "def resolve_face_index(",
                     "def font_style_tags(", "RENDER_CACHE"):
            self.assertNotIn(dead, srv, dead)
        self.assertNotIn("ImageFont", srv)


class RepairParamsAndDeviceTest(unittest.TestCase):
    """修补参数面板 + 推理设备（CUDA/CPU）的回归断言。"""

    def _read(self, *rel):
        with open(os.path.join(PROGRAM, *rel), "r", encoding="utf-8") as f:
            return f.read()

    def test_params_panel_markup_and_style(self):
        css = self._read("css", "panel.css")
        dot = css[css.index(".page6 .repair_status_dot {"):]
        dot = dot[:dot.index("}")]
        self.assertIn("background-color: var(--rp-green)", dot)
        idx = self._read("index.html")
        for key in ("repair_params_box", "repair_params_toggle", "repair_ctx", "repair_dilate",
                    "repair_feather", "repair_maxside", "repair_params_reset", "repair_device_seg",
                    'data-device="gpu"', 'data-preset="fast"', 'data-preset="default"',
                    'data-preset="fine"', 'data-preset="best"', "repair_device_note",
                    '<span class="rp_dev_note" id="repair_device_note" title="正在检测显卡…">检测中…</span>',
                    "参考选区周围画面，越大越自然、越慢", "向外多修几像素，去掉白边残影",
                    "柔化修补边缘，太大容易发虚", "AI 处理分辨率，越大越清晰、越慢",
                    "最快，适合小图或简单背景", "推荐，大多数情况用它",
                    "更清晰，适合复杂背景", "质量最高，最慢、更吃显存"):
            self.assertIn(key, idx, key)
        # 推理设备状态在设备行内（标签与分段按钮之间），不再在下方单独占一行
        self.assertNotIn('<div class="rp_dev_note"', idx)
        dev_block = idx[idx.index('<div class="rp_device">'):idx.index('id="repair_device_seg"')]
        self.assertIn('id="repair_device_note"', dev_block)
        for label in (">快速</button>", ">默认</button>", ">精细</button>", ">最佳</button>", ">恢复默认</button>"):
            self.assertIn(label, idx, label)
        css = self._read("css", "panel.css")
        for sel in (".page6 .repair_params_head", ".page6 .rp_range::-webkit-slider-thumb",
                    ".page6 .rp_chip.on", ".page6 .rp_seg_btn.on", ".page6 .rp_dev_note.ok"):
            self.assertIn(sel, css, sel)

    def test_params_logic_and_settings(self):
        main = self._read("js", "main.js")
        self.assertIn("repairParams: { ctx: 448, dilate: 2, feather: 1, maxSide: 1536, device: \"auto\" }", main)
        self.assertIn("s.repairParams", main)
        rep = self._read("js", "repair.js")
        for key in ("function repairParamsGet(", "function repairParamsSyncUI(", "function repairDeviceRender(",
                    "function repairShortGpuName(", "function repairCpuModel(", "function repairShortCpuName(",
                    "REPAIR_PARAM_PRESETS", "REPAIR_PRESET_LABELS", "repairParamsSave(p)"):
            self.assertIn(key, rep, key)
        # 设备行内按 GPU/CPU/自动 显示对应设备名称：GPU→显卡型号，CPU→CPU型号，自动→实际调用的设备名称
        self.assertIn('$note.addClass(ok ? "ok" : "warn").text(text).attr("title", title);', rep)
        self.assertIn('title = "使用显卡："', rep)
        self.assertIn('title = "使用 CPU："', rep)
        self.assertIn('title = "自动选择显卡："', rep)
        self.assertIn('title = "自动选择 CPU："', rep)
        self.assertIn('text = "无显卡"', rep)
        self.assertIn('.text("检测中…")', rep)
        self.assertNotIn("已启用 CUDA 加速", rep)
        self.assertNotIn("当前：GPU", rep)
        for preset in ("fast: { ctx: 256, dilate: 2, feather: 1, maxSide: 1024 }",
                       "default: { ctx: 448, dilate: 2, feather: 1, maxSide: 1536 }",
                       "fine: { ctx: 640, dilate: 3, feather: 1.5, maxSide: 2048 }",
                       "best: { ctx: 768, dilate: 4, feather: 2, maxSide: 3072 }",
                       'fast: "快速", default: "默认", fine: "精细", best: "最佳"'):
            self.assertIn(preset, rep, preset)
        # 请求体带上了面板参数与设备
        self.assertIn("max_side: rp.maxSide", rep)
        self.assertIn("device: rp.device", rep)
        self.assertIn("reqBody.ctx = rp.ctx", rep)
        self.assertIn("reqBody.dilate_px = rp.dilate", rep)
        self.assertIn("reqBody.feather_px = rp.feather", rep)

    def test_repair_server_device_support(self):
        srv = self._read("model", "repair", "repair_server.py")
        self.assertIn("def _device_info(", srv)
        self.assertIn("torch.cuda.is_available()", srv)
        self.assertIn('MODEL_DEVICE = "cpu"', srv)
        self.assertIn('inp.to("cuda"', srv)
        self.assertIn('"cuda_available": cuda_ok', srv)
        self.assertIn('"device": MODEL_DEVICE', srv)
        self.assertIn('"device": MODEL_DEVICE,', srv)  # /repair 响应
        self.assertIn("GPU 显存不足", srv)

    def test_device_info_pref_and_cuda(self):
        import repair_server as rs
        # 显式 cpu 永远回退 CPU
        self.assertEqual(rs._device_info("cpu"), ("cpu", "", False))
        # auto / gpu 跟着 cuda 是否可用：有 CUDA 就用 cuda（带显卡名），否则回退 CPU
        dev, name, is_cuda = rs._device_info("auto")
        if rs._cuda_available():
            self.assertEqual(dev, "cuda")
            self.assertTrue(is_cuda)
            self.assertTrue(len(name) > 0)
        else:
            self.assertEqual(dev, "cpu")
            self.assertFalse(is_cuda)
        self.assertEqual(rs._device_info("gpu")[0], dev)
        # 非法偏好也当 auto 处理
        self.assertEqual(rs._device_info("nonsense")[0], dev)


class BatchFeaturesTest(unittest.TestCase):
    """原子写 / 超长 payload 文件通道 / 竖排判定 / 原稿样式 / OCR 历史 / 批量修补 / 虚拟滚动 / 面板尺寸 / 设置备份"""

    def _read(self, *rel):
        with open(os.path.join(PROGRAM, *rel), "r", encoding="utf-8") as f:
            return f.read()

    def test_atomic_write(self):
        main = self._read("js", "main.js")
        self.assertIn("function ftWriteFileAtomic(", main)
        self.assertIn("ftWriteFileAtomic(getSettingsPath()", main)
        self.assertIn("ftWriteFileAtomic(fileName, data)", main)
        ff = self._read("js", "font-folder.js")
        self.assertIn("renameSync(tmpPath, filePath)", ff)

    def test_jsx_payload_file_channel(self):
        main = self._read("js", "main.js")
        self.assertIn("function ftJsxJsonExpr(", main)
        self.assertIn("function ftEvalJsxJson(", main)
        self.assertIn("__payloadFile", main)
        jsx = self._read("jsx", "jsx_main.jsx")
        self.assertIn("function _ftMaybeFilePayload(", jsx)
        self.assertIn("data = _ftMaybeFilePayload(data);", jsx)
        ocr = self._read("js", "ocr-ui.js")
        self.assertIn('ftEvalJsxJson("ps_ocrGenerateTextLayers", payload', ocr)

    def test_ocr_vertical_two_stage_and_direction_head(self):
        srv = self._read("model", "ocr", "ocr_server.py")
        self.assertIn("def direction(self, crop_bgr)", srv)
        self.assertIn("def _variants_for(idx, stage)", srv)
        self.assertIn("FONTAGS_OCR_VERT_HINT", srv)
        self.assertIn("retry_idxs", srv)
        self.assertIn("YUMARKER_FONT_COUNT + 1] > o[YUMARKER_FONT_COUNT]", srv)

    def test_ocr_text_only_and_large_selection_focus(self):
        # OCR 只输出文本内容，不再分析 / 应用角度、描边、颜色、斜体等原稿样式
        srv = self._read("model", "ocr", "ocr_server.py")
        self.assertNotIn("def analyze_ink_style(", srv)
        self.assertNotIn("def _poly_rotation_deg(", srv)
        self.assertNotIn('"style": ink', srv)
        self.assertNotIn('"rotation":', srv)
        # 大选区先定位文字再按文字包围盒外扩裁切
        self.assertIn("focus_off = np.array([0.0, 0.0], dtype=np.float32)", srv)
        self.assertIn("_detect_subimage(eng, probe, max_side)", srv)
        self.assertIn("margin = max(64.0, min(160.0, max(tw, th) * 0.15))", srv)
        self.assertIn("if not probe_downscaled:", srv)
        jsx = self._read("jsx", "jsx_main.jsx")
        self.assertNotIn("function _ftOcrSetTextStroke(", jsx)
        self.assertNotIn("function _ftOcrApplyLineStyle(", jsx)
        self.assertNotIn("_ftOcrApplyLineRotation(", jsx)
        ocr = self._read("js", "ocr-ui.js")
        self.assertNotIn("function ocrCleanStyle(", ocr)
        self.assertNotIn("ocrStyleBadgesHtml", ocr)
        self.assertNotIn("style: ln.style || null", ocr)

    def test_ocr_vertical_directional_punctuation(self):
        jsx = self._read("jsx", "jsx_main.jsx")
        self.assertIn('var FT_OCR_VERT_UPRIGHT_PUNCT = "～~〜〰…‥|｜│︱‖"', jsx)
        self.assertIn("function _ftOcrForceVerticalPunctuation(", jsx)
        self.assertIn('stringIDToTypeID("baselineDirection")', jsx)
        self.assertIn('stringIDToTypeID("upright")', jsx)
        self.assertIn("if (vert) _ftOcrForceVerticalPunctuation(layer)", jsx)
        self.assertIn("if (layoutItems[pi].vertical) _ftOcrForceVerticalPunctuation(layoutItems[pi].layer)", jsx)
        punct_line = [ln for ln in jsx.splitlines() if ln.startswith("var FT_OCR_VERT_UPRIGHT_PUNCT")][0]
        for pair in ("「", "」", "『", "』", "《", "》", "（", "）", "“", "”"):
            self.assertNotIn(pair, punct_line)
        main = self._read("js", "main.js")
        self.assertIn("请先安装字体", main)
        css = self._read("css", "panel.css")
        self.assertIn("margin: 4px 6px;", css[css.index(".sizeranger {"):css.index(".size_btn {")])

    def test_ocr_history_removed(self):
        ocr = self._read("js", "ocr-ui.js")
        for dead in ("function ocrHistDir(", "function ocrHistSaveNow(", "function ocrHistListFiles(", "ocrHistSyncDoc", "ocr_hist_"):
            self.assertNotIn(dead, ocr, dead)
        idx = self._read("index.html")
        self.assertNotIn("ocr_hist_btn", idx)
        self.assertNotIn("ocr_hist_panel", idx)
        css = self._read("css", "panel.css")
        self.assertNotIn("ocr_hist_", css)

    def test_batch_repair_removed(self):
        jsx = self._read("jsx", "jsx_main.jsx")
        for dead in ("ps_repairQueueAdd", "ps_repairQueueClear", "queueChannel", "FT_REPAIR_QUEUE_PREFIX"):
            self.assertNotIn(dead, jsx, dead)
        rep = self._read("js", "repair.js")
        for dead in ("repairBatchRun", "repairQueueAdd", "repairUpdateQueueUI", "queueChannel", "g_repairQueue"):
            self.assertNotIn(dead, rep, dead)
        idx = self._read("index.html")
        self.assertNotIn("repair_queue_add", idx)
        self.assertNotIn("repair_batch_run", idx)
        css = self._read("css", "panel.css")
        self.assertNotIn("repair_batch_bar", css)

    def test_search_list_drag_and_no_group_badge(self):
        drag = self._read("js", "drag.js")
        self.assertIn('"dragstart.listdrag", ".fontlist .fontitem, .fontlist_search .fontitem"', drag)
        self.assertNotIn('$t.closest(".fontlist_search").length > 0', drag)
        self.assertIn('$s.is(":visible")', drag)
        main = self._read("js", "main.js")
        self.assertNotIn('if (!$container.hasClass("fontlist_search"))', main)
        src = self._read("js", "search-ui.js")
        self.assertNotIn("ft_lgroup", src)
        self.assertNotIn("searchGroupById", src)
        css = self._read("css", "panel.css")
        self.assertNotIn(".ft_lgroup", css)

    def test_settings_backup_full(self):
        self.assertTrue(os.path.isfile(os.path.join(PROGRAM, "tools", "backup.py")))
        settings = self._read("js", "settings-ui.js")
        for k in ("function ftBackupRun(", "--export", "--import", "backup.py",
                  "ftShowConfirm(", "ftDesktopDir(", "ftRmContents("):
            self.assertIn(k, settings, k)
        self.assertNotIn("window.confirm(", settings)
        self.assertNotIn("ftBackupHistoryDir", settings)
        # 导入用隐藏 <input type="file"> 调起现代系统打开对话框（与 CEP 导出的保存框风格一致）；取消不触发 change
        self.assertNotIn("window.cep.fs.showOpenDialogEx", settings)
        self.assertIn('inp.type = "file"', settings)
        self.assertIn('inp.accept = ".zip', settings)
        self.assertIn("function ftPickBackupZip()", settings)
        self.assertIn("function ftImportBackupChosen(path)", settings)
        self.assertIn("function ftResolvePickedBackupPath(", settings)
        self.assertIn("function ftCleanupBackupTempZip(", settings)
        self.assertIn("onCancel", settings)
        # 导入备份：默认从桌面打开（CEP 内用内置 Python 直接 COM 调 IFileOpenDialog）；导入后原地热应用
        self.assertIn("window.showOpenFilePicker", settings)
        self.assertIn('startIn: "desktop"', settings)
        self.assertNotIn("powershell.exe", settings)
        self.assertIn('"/tools/pick_backup.py"', settings)
        self.assertIn("FTLocalService.pythonLaunch", settings)
        self.assertIn("JSON.parse(String(stdout || \"\").trim())", settings)
        picker_py = self._read("tools", "pick_backup.py")
        self.assertIn("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7", picker_py)
        self.assertIn("D57C7288-D4AD-4768-BE02-9D969532D960", picker_py)
        self.assertIn("FOLDERID_DESKTOP", picker_py)
        self.assertIn("COMDLG_FILTERSPEC", picker_py)
        self.assertIn("*.zip", picker_py)
        self.assertIn("function ftApplyImportedBackupLive(", settings)
        self.assertIn("refurFontags(false, true, finish, false, true)", settings)
        self.assertNotIn("正在重启面板", settings)
        # 导出备份提示贴底部居中（showToast），导出 / 导入按钮改为 PS 风格柔和底色
        self.assertIn('showToast("已导出 "', settings)
        bp_css = self._read("css", "panel.css")
        self.assertIn(".settings_io_card .settings_io_actions #settings_export_btn", bp_css)
        self.assertIn(".settings_io_card .settings_io_actions #settings_import_btn", bp_css)
        self.assertIn("#settings_export_btn > .fa", bp_css)
        self.assertIn("#settings_import_btn > .fa", bp_css)
        self.assertIn("#settings_reset_btn > .fa", bp_css)
        self.assertIn('showSaveDialogEx("导出漫嵌备份", desk, ["zip"]', settings)
        # 导出取消原生保存对话框时必须直接结束，不能回退到默认路径继续导出
        self.assertNotIn("if (!path) path = (desk || getConfigDir())", settings)
        self.assertIn("r.err !== 8", settings)
        self.assertIn("if (!path) return;", settings)
        bp = self._read("tools", "backup.py")
        for k in ("def do_export(", "def do_import(", "Fonts/", "settings.json", "--history"):
            self.assertIn(k, bp, k)
        self.assertNotIn("History/", bp)
        self.assertNotIn("OCR 识别历史", bp)
        self.assertNotIn('"history"', bp)
        # 新备份：不再单独生成 manifest.json / fontages.json，元信息合并到 settings.json 的 _backup
        self.assertIn('"_backup"', bp)
        self.assertNotIn('z.writestr("manifest.json"', bp)
        export_files_line = [ln for ln in bp.splitlines() if ln.startswith("EXPORT_CONFIG_FILES =")][0]
        self.assertNotIn("fontages.json", export_files_line)
        self.assertIn("IMPORT_CONFIG_FILES =", bp)
        idx = self._read("index.html")
        self.assertIn(">备份</h2>", idx)
        self.assertIn("导出备份", idx)
        self.assertIn("导入备份", idx)
        # 字体库 / 备份使用 icon/ 目录导入的 SVG 图标（CSS mask 着色），备份标题行右侧是红色「重置」按钮
        for cls in ("ft_ico ft_ico_open", "ft_ico ft_ico_uninstall", "ft_ico ft_ico_export", "ft_ico ft_ico_import"):
            self.assertIn(cls, idx, cls)
        self.assertIn('class="settings_io_head"', idx)
        self.assertIn('id="settings_reset_btn" type="button" title="清空设置、标签和字体库" aria-label="恢复默认"><span class="settings_reset_ico" aria-hidden="true"></span></button>', idx)
        self.assertNotIn('id="settings_reset_btn" type="button" title="清空设置、标签和字体库" aria-label="恢复默认"><i class="fa fa-undo"', idx)
        self.assertIn(".settings_io_head .settings_reset_ico", bp_css)
        self.assertIn("%E9%87%8D%E7%BD%AE.svg", bp_css)
        self.assertNotIn('id="settings_reset_btn" type="button" title="清空设置、标签和字体库" aria-label="恢复默认"><i class="fa fa-refresh"', idx)
        self.assertIn(".ft_ico_export::before", bp_css)
        self.assertIn(".ft_ico_import::before", bp_css)
        self.assertIn(".ft_ico_open::before", bp_css)
        self.assertIn(".ft_ico_uninstall::before", bp_css)
        self.assertIn("%E5%AF%BC%E5%87%BA.svg", bp_css)
        self.assertIn("%E5%AF%BC%E5%85%A5.svg", bp_css)
        self.assertIn("%E6%89%93%E5%BC%80%E6%96%87%E4%BB%B6%E5%A4%B9.svg", bp_css)
        self.assertIn("%E5%8D%B8%E8%BD%BD%E5%AD%97%E4%BD%93.svg", bp_css)
        self.assertIn(".settings_io_head .settings_reset_btn", bp_css)
        reset_css = bp_css[bp_css.index("/* 设置页分区标题（字体库 ~ 备份）"):]
        reset_css = reset_css[:reset_css.index("/* 备份按钮：左导出 / 右导入 等宽两列 */")]
        self.assertIn(".page3 .opbox h2 {", reset_css)
        self.assertIn("font-size: 15px;", reset_css)
        self.assertIn("font-weight: 600;", reset_css)
        self.assertIn("width: 15px;", reset_css)
        self.assertIn("height: 15px;", reset_css)
        self.assertIn("color: #c33c32;", reset_css)
        self.assertIn("rgba(214, 82, 70, 0.10)", reset_css)
        self.assertIn("body.ps-dark .settings_io_head .settings_reset_btn", reset_css)
        self.assertIn(".settings_io_card .settings_io_actions #settings_export_btn > .ft_ico", bp_css)
        self.assertIn("/* 整个备份功能按钮框（导出备份 / 导入备份）整体上移 4px", bp_css)
        self.assertIn("top: -4px;", bp_css)
        self.assertNotIn("translateY(-5px)", bp_css)
        # 字体库「打开文件夹 / 卸载字体」与下方「导出备份 / 导入备份」共用同一套中性按钮样式，仅图标不同
        self.assertIn("/* 字体库「打开文件夹 / 卸载字体」与下方「导出备份 / 导入备份」按钮共用同一套中性样式，仅图标不同 */", bp_css)
        unified = bp_css[bp_css.index("/* 字体库「打开文件夹 / 卸载字体」与下方「导出备份 / 导入备份」按钮共用同一套中性样式，仅图标不同 */"):]
        self.assertIn("height: 34px;", unified)
        self.assertIn("padding: 0 8px 0 7px;", unified)
        self.assertIn("gap: 7px;", unified)
        self.assertIn("background: #ffffff;", unified)
        self.assertIn("background: rgba(255, 255, 255, 0.07);", unified)
        # 打开文件夹 / 卸载字体悬停：与导出/导入悬停同套效果（文字/底色/边框同色系），仅颜色不同
        self.assertIn(".fontlib_card .fontlib_actions .rito-button.fontlib_install:hover", unified)
        self.assertIn(".fontlib_card .fontlib_actions .rito-button.fontlib_uninstall:hover", unified)
        self.assertIn("background-color: rgba(183, 121, 31, 0.08);", unified)
        self.assertIn("background-color: rgba(214, 82, 70, 0.08);", unified)
        self.assertIn("background: rgba(243, 207, 105, 0.20);", unified)
        self.assertIn("background: rgba(224, 110, 98, 0.20);", unified)
        self.assertIn("border-color: rgba(243, 207, 105, 0.55);", unified)
        self.assertIn("border-color: rgba(232, 128, 116, 0.55);", unified)
        # 恢复默认 / 备份的鼠标提示需与实际行为一致（恢复默认清空设置、标签分类与 Fonts 字体库）
        self.assertIn('id="settings_export_btn" type="button" title="备份设置和字体库"', idx)
        self.assertIn('id="settings_import_btn" type="button" title="恢复设置和字体库"', idx)
        self.assertIn('id="settings_reset_btn" type="button" title="清空设置、标签和字体库"', idx)
        self.assertNotIn("不动字体库", idx)
        self.assertNotIn("不会删除 Fonts 字体库", idx)
        self.assertNotIn("导入后即可全部恢复", idx)
        # 恢复默认后标签分类为空（写入极简设置，重载时不补回默认大类；与主界面/筛选栏设置一一对应）
        self.assertIn("tagSchemaVersion: 2, tagGroups: []", settings)
        self.assertIn("标签分类", idx)

    def test_settings_ui_tweaks(self):
        idx = self._read("index.html")
        # 字体库卡片不再有简介行；「漫嵌/Fonts」路径行已删除，图标/标题悬停提示可拖入插件界面安装
        self.assertNotIn("fontlib_tip", idx)
        self.assertIn("<h2>字体库</h2>", idx)
        self.assertNotIn("font_lib_path_row", idx)
        self.assertNotIn("id=\"font_lib_path\"", idx)
        self.assertIn('title="可以将字体拖入插件界面安装"', idx)
        # 列表名称字体：界面字体在前且默认选中
        i_ui = idx.index('data-fontname="ui"')
        i_font = idx.index('data-fontname="font"')
        self.assertLess(i_ui, i_font)
        self.assertIn('ui_fontname_opt on" type="button" data-fontname="ui"', idx)
        main = self._read("js", "main.js")
        self.assertIn("fontNameUiFont: true", main)
        self.assertIn("fontNameUiDefaultV2: true", main)
        # 主界面默认字号 18
        self.assertIn("fontSize: 18", main)
        self.assertIn('<span class="srang">18</span>', idx)
        # hover 时清掉深色皮肤 .rito-button:hover 的 inset 高光（边框没填满的观感）
        css = self._read("css", "panel.css")
        hover_block = css[css.index(".fontname_cfg .ui_fontname_opt:hover"):]
        hover_block = hover_block[:hover_block.index("}")]
        self.assertIn("box-shadow: none", hover_block)
        # 恢复默认：面板内确认弹层 + 清空全部配置与 Fonts 字体库 + 阻止重载前自动保存回写
        self.assertIn("g_settingsResetPending", main)
        settings = self._read("js", "settings-ui.js")
        self.assertIn("g_settingsResetPending = true", settings)
        self.assertIn("ftRmContents(getConfigDir())", settings)
        self.assertIn("ftRmContents(getFontsFolderPath())", settings)
        # 恢复默认二级确认：第一次确认后还要再次确认才真正清空
        self.assertIn('ftShowConfirm("恢复默认"', settings)
        self.assertIn('ftShowConfirm("再次确认恢复默认"', settings)
        self.assertLess(settings.index('ftShowConfirm("恢复默认"'), settings.index('ftShowConfirm("再次确认恢复默认"'))
        self.assertLess(settings.index('ftShowConfirm("再次确认恢复默认"'), settings.index("g_settingsResetPending = true"))
        self.assertIn(".ft_confirm_ok", self._read("css", "panel.css"))
        # 恢复默认两级确认均为危险样式：取消蓝色、确认红色，第二次确认也是红色
        self.assertIn("ft_confirm_mask' + (danger ? \" ft_confirm_danger\" : \"\")", settings)
        self.assertIn("}, null, { danger: true });", settings)
        self.assertIn(".ft_confirm_mask.ft_confirm_danger .ft_confirm_cancel {", css)
        self.assertIn(".ft_confirm_mask.ft_confirm_danger .ft_confirm_ok {", css)
        danger_css = css[css.index(".ft_confirm_mask.ft_confirm_danger .ft_confirm_cancel {"):]
        danger_css = danger_css[:danger_css.index("/* ========== 设置页：字体库 / 备份卡片 SVG 图标")]
        self.assertIn("background-color: #3b9dea;", danger_css)
        self.assertIn("background-color: #d9534f;", danger_css)
        self.assertNotIn("background-color: #3b9dea;\n    border-color: #2f8bda;\n}\n\n.ft_confirm_mask.ft_confirm_danger .ft_confirm_ok", settings)
        # 恢复默认后字体库为空：只隐藏空的标签分类栏，保留「收藏」栏；不再弹「字体库为空」提示
        self.assertIn("ft-lib-empty", main)
        self.assertIn("ft-lib-empty", settings)
        self.assertIn("body.ft-lib-empty .chosebar_box > .chosebar:not(#bar_fav)", css)
        self.assertNotIn("字体库为空：把字体文件拖进面板或 Fonts 文件夹", main)
        # 空库引导：三步精简说明 + 打开文件夹（SVG 图标）+ 导入备份，样式与设置页一致
        self.assertIn("lib-empty-import-font", main)
        self.assertIn("lib-empty-import-backup", main)
        self.assertIn("ftOpenFontsFolder();", main)
        self.assertIn("ftPickBackupZip()", main)
        self.assertIn("lib-empty-steps", main)
        self.assertIn("将字体拖入插件", main)
        self.assertIn("打开文件夹，字体拖入自动扫描", main)
        self.assertIn("导入备份恢复", main)
        self.assertIn('class="ft_ico ft_ico_open"', main)
        self.assertIn('class="ft_ico ft_ico_import"', main)
        self.assertIn(">打开文件夹</span>", main)
        self.assertNotIn("把字体文件拖入面板，或导入备份恢复字体库", main)
        self.assertIn(".lib-empty-tip .lib-empty-import-font > .ft_ico", css)
        self.assertIn(".lib-empty-tip .lib-empty-import-backup > .ft_ico", css)
        self.assertNotIn(".lib-empty-import-font .lib-empty-ico", css)
        # 恢复默认不再弹「已恢复默认，正在重启面板…」提示
        self.assertNotIn("已恢复默认，正在重启面板", settings)
        # 导入 / 导出备份的提示统一走底部提示条（不透明 PS 风格浮层 + 彩色图标徽标），导出/导入中保持显示
        self.assertIn('showToast("正在导入备份…", "", true)', settings)
        self.assertIn('showToast("正在导出备份…", "", true)', settings)
        self.assertNotIn("正在导出备份（设置 + 字体库）", settings)
        self.assertNotIn("正在导入备份（设置 + 字体库）", settings)
        self.assertIn("function showFtNotice(text, type, center, sticky, isHtml)", main)
        self.assertIn("if (!sticky) ftScheduleNoticeDismiss(type);", main)
        self.assertNotIn("ftCenterToast", settings)
        self.assertIn(".fc_noticebar.ok > .fa", css)

    def test_manual_install_docs(self):
        # 不再提供一键安装 / 卸载脚本：根目录放使用说明 + 顶层 CSXS 包装清单，把「漫嵌」复制到 extensions 即可加载
        self.assertTrue(os.path.isfile(os.path.join(ROOT, "使用说明.txt")))
        self.assertTrue(os.path.isfile(os.path.join(ROOT, "CSXS", "manifest.xml")))
        self.assertFalse(os.path.exists(os.path.join(ROOT, "一键安装.cmd")))
        self.assertFalse(os.path.exists(os.path.join(ROOT, "卸载.cmd")))
        self.assertFalse(os.path.exists(os.path.join(PROGRAM, "tools", "install.ps1")))
        self.assertFalse(os.path.exists(os.path.join(PROGRAM, "tools", "uninstall.ps1")))
        with open(os.path.join(ROOT, "CSXS", "manifest.xml"), "r", encoding="utf-8") as f:
            man = f.read()
        self.assertIn("./Extension/index.html", man)
        self.assertIn("./Extension/jsx/jsx_main.jsx", man)
        with open(os.path.join(ROOT, "使用说明.txt"), "r", encoding="utf-8") as f:
            doc = f.read()
        for k in ("安装", "解压", "extensions"):
            self.assertIn(k, doc, k)
        with open(os.path.join(DEV_DIR, "dev", "package-release.ps1"), "r", encoding="utf-8") as f:
            pr = f.read()
        self.assertIn("使用说明.txt", pr)
        self.assertIn("CSXS", pr)

    def test_fontcheck_select_all_toggle_restores_selection(self):
        fc = self._read("js", "fontcheck-ui.js")
        self.assertIn("g_fcAllSel", fc)
        self.assertIn("g_fcPrevSelIds", fc)
        self.assertIn("function fcCancelSelectAll(", fc)
        self.assertIn("function fcRestorePrevSelection(", fc)
        # 全选前先记下 Photoshop 当前选中的图层，取消时还原（没记到就清掉文字图层选中）
        i_prev = fc.index("g_fcPrevSelIds = String(r")
        self.assertIn("ps_getSelectedLayerIds()", fc[max(0, i_prev - 200):i_prev])
        self.assertIn("ps_selectLayersByIds('\" + prev + \"')", fc)
        self.assertIn("ps_clearTextLayerSelection()", fc)
        # 再点一次 / Esc 取消；离开页面（fcRestoreLayers）也会还原
        self.assertIn("if (g_fcAllSel) {\n        fcCancelSelectAll();\n        return;\n    }", fc)
        self.assertIn("fcCancelSelectAll();\n    }\n});", fc)
        self.assertIn("var needCancelAll = g_fcAllSel;", fc)
        # 取消时清除 PS 文字图层选中：只有文字图层 + 图层组时也要把选中移开（选组 / 取消选择所有图层）
        jsx = self._read("jsx", "jsx_main.jsx")
        clear = jsx[jsx.index("function ps_clearTextLayerSelection("):]
        clear = clear[:clear.index("\n}")]
        self.assertIn("退而选中任意图层组", clear)
        self.assertIn('charIDToTypeID("Dslc")', clear)

    def test_fontcheck_cancel_restores_previous_selection(self):
        fc = self._read("js", "fontcheck-ui.js")
        self.assertIn("function fcCapturePrevSelAsync(", fc)
        # 定位图层：先记下定位前 PS 选中的图层，取消时还原
        loc = fc[fc.index('$(document).on("click", "#fontcheck_locate_layer"'):]
        loc = loc[:loc.index("function fcExportResultFileName")]
        self.assertIn("g_fcPrevSelIds = matched.join(\",\");", loc)
        self.assertIn("fcIsolateLayers(matched);", loc)
        # 取消独显：无论是否全选，都恢复原来选中的图层
        restore = fc[fc.index("function fcRestoreLayers("):]
        restore = restore[:restore.index("\n}")]
        self.assertIn("fcRestorePrevSelection(onDone);", restore)
        self.assertNotIn("if (needCancelAll) fcRestorePrevSelection(onDone);", restore)
        # 手动点行不再清空原选中快照
        mark = fc[fc.index("function markLayerRowsSelected("):]
        mark = mark[:mark.index("\n}")]
        self.assertNotIn("g_fcPrevSelIds", mark)
        # 离开字体检测页不被提前清掉原选中；JSX 退出独显只还原可见性，选中交给前端恢复
        main = self._read("js", "main.js")
        self.assertIn('if (which === "fontcheck" && cur !== "fontcheck" && typeof fcResetSelectionState === "function") fcResetSelectionState();', main)
        jsx = self._read("jsx", "jsx_main.jsx")
        ex = jsx[jsx.index("function ps_exitIsolation("):]
        ex = ex[:ex.index("\n}")]
        self.assertNotIn("ps_clearTextLayerSelection", ex)

    def test_virtual_scroll_panel_size_settings_io(self):
        css = self._read("css", "panel.css")
        self.assertIn("content-visibility: auto", css)
        self.assertIn("--ft-row-h", css)
        main = self._read("js", "main.js")
        self.assertIn("panelSize: null", main)
        self.assertIn("function ftApplyPanelSize(", main)
        self.assertIn("resizeContent", main)
        idx = self._read("index.html")
        for k in ("settings_export_btn", "settings_import_btn", "settings_reset_btn", "settings_io_card"):
            self.assertIn(k, idx, k)
        settings = self._read("js", "settings-ui.js")
        self.assertIn("#settings_export_btn", settings)
        self.assertIn("#settings_import_btn", settings)
        self.assertIn("#settings_reset_btn", settings)


class P3MaintainabilityTest(unittest.TestCase):
    """main.js 拆分 / 帮助入口 / i18n 短语表 / lint 的回归断言。"""

    def _read(self, *rel):
        with open(os.path.join(PROGRAM, *rel), "r", encoding="utf-8") as f:
            return f.read()

    def test_main_js_split_modules(self):
        main = self._read("js", "main.js")
        drag = self._read("js", "drag.js")
        tags = self._read("js", "tags.js")
        settings = self._read("js", "settings-ui.js")
        self.assertLess(len(main.splitlines()), 7200, "main.js 应已拆分")
        self.assertIn("function dragReorderFontages(", drag)
        self.assertIn("function bindTagDropZone(", drag)
        self.assertIn("function tagGroupById(", tags)
        self.assertIn("function renderTagManage(", tags)
        self.assertIn("function renderOcrGenerateFontOptions(", settings)
        # 拆出的函数不应再留在 main.js
        self.assertNotIn("function dragReorderFontages(", main)
        self.assertNotIn("function renderTagManage(", main)
        self.assertNotIn("function renderOcrGenerateFontOptions(", main)
        idx = self._read("index.html")
        self.assertIn('src="js/drag.js"', idx)
        self.assertIn('src="js/tags.js"', idx)
        self.assertLess(idx.index('src="js/drag.js"'), idx.index('src="js/main.js"'))
        self.assertLess(idx.index('src="js/tags.js"'), idx.index('src="js/main.js"'))

    def test_settings_order_no_help_and_fontlib_v2(self):
        idx = self._read("index.html")
        # 帮助入口与弹层已删除
        self.assertNotIn("ft_help_overlay", idx)
        self.assertNotIn("help_card", idx)
        self.assertNotIn("help_open_btn", idx)
        settings = self._read("js", "settings-ui.js")
        self.assertNotIn("ftHelpOpen", settings)
        css = self._read("css", "panel.css")
        self.assertNotIn(".ft_help_overlay", css)
        # 设置页区块顺序：字体库 → 主页字体显示 → 主题 → 界面语言（标签管理已移到筛选栏设置页）
        seq = ["字体库", "主页字体显示", "主题", "界面语言"]
        pos = []
        for name in seq:
            token = ">" + name + "</h2>"
            self.assertIn(token, idx, name)
            pos.append(idx.index(token))
        self.assertEqual(pos, sorted(pos), "设置页区块顺序应为：" + " → ".join(seq))
        # OCR 生成图层字体已移到独立的 OCR 设置页
        self.assertIn("OCR 设置", idx)
        self.assertIn('id="ocr_generate_font_btn"', idx)
        # 字体库卡片新 UI 钩子仍在（JS 依赖的 id 不能变）；路径行已删除
        for key in ("font_lib_card", "font_lib_count",
                    "font_lib_open_btn", "font_lib_uninstall_btn",
                    "fontlib_head_text", "fontlib_sub"):
            self.assertIn(key, idx, key)
        self.assertNotIn("font_lib_install_btn", idx)
        self.assertNotIn("font_lib_install_input", idx)
        self.assertNotIn("font_lib_path_row", idx)
        self.assertNotIn("#font_lib_path_row", self._read("js", "main.js"))
        self.assertIn(".fontlib_card .fontlib_path_row", css)
        # OCR 生成图层字体：不再显示 PostScript 名
        self.assertNotIn("e.ps + (e.group", settings)
        self.assertIn("curSub = found.group ?", settings)
        self.assertNotIn("搜索字体名 / PostScript", idx)

    def test_i18n_phrase_table_expanded(self):
        i18n = self._read("js", "i18n.js")
        for pair in ('"字体": "字型"', '"选区": "選取範圍"', '"蒙版": "遮色片"',
                     '"插件": "外掛"', '"描边": "筆畫"', '"竖排": "直排"'):
            self.assertIn(pair, i18n)
        # 短语优先：ftToTC 先跑词表再走字符表
        self.assertLess(i18n.index("g_phraseRe"), i18n.index("g_charMap[ch]"))

    def test_lint_passes(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("ft_lint", os.path.join(DEV_DIR, "dev", "lint.py"))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        self.assertEqual(mod.main(), 0, "lint 应全部通过")


class ProjectLayoutAndPinyinTest(unittest.TestCase):
    def test_program_folder_and_outer_fonts(self):
        self.assertTrue(os.path.isfile(os.path.join(PROGRAM, "index.html")))
        self.assertTrue(os.path.isfile(os.path.join(PROGRAM, "CSXS", "manifest.xml")))
        self.assertTrue(os.path.isdir(os.path.join(ROOT, "Fonts")))
        self.assertTrue(os.path.isfile(os.path.join(ROOT, "Fonts", "Fonts.json")))
        # 本地根目录：Extension、Fonts、使用说明.txt（+ 隐藏的 CSXS 顶层清单与 .dev 开发目录）
        self.assertTrue(os.path.isfile(os.path.join(ROOT, "使用说明.txt")))
        self.assertTrue(os.path.isfile(os.path.join(ROOT, "CSXS", "manifest.xml")))
        self.assertFalse(os.path.exists(os.path.join(ROOT, "一键安装.cmd")))
        self.assertFalse(os.path.exists(os.path.join(ROOT, "卸载.cmd")))
        self.assertTrue(os.path.isdir(DEV_DIR))
        self.assertTrue(os.path.isdir(os.path.join(DEV_DIR, "dev")))
        self.assertTrue(os.path.isdir(os.path.join(DEV_DIR, "tests")))
        self.assertTrue(os.path.isfile(os.path.join(DEV_DIR, "README.md")))
        # 字体库在程序文件夹外层，与 Extension 平级，不再位于程序文件夹内
        self.assertFalse(os.path.isdir(os.path.join(PROGRAM, "Fonts")))
        self.assertFalse(os.path.isdir(os.path.join(ROOT, "ManQian")))
        for d in ("css", "js", "jsx", "model", "runtime", "tools", "node_modules"):
            self.assertTrue(os.path.isdir(os.path.join(PROGRAM, d)), d)
        for d in ("ocr", "repair", "text-detection"):
            self.assertTrue(os.path.isdir(os.path.join(PROGRAM, "model", d)), d)
        self.assertTrue(os.path.isfile(os.path.join(PROGRAM, "tools", "backup.py")))

    def test_pinyin_node_modules_replaces_builtin_table(self):
        pinyin_dir = os.path.join(PROGRAM, "node_modules", "pinyin")
        with open(os.path.join(pinyin_dir, "package.json"), "r", encoding="utf-8") as f:
            pkg = json.load(f)
        self.assertEqual(pkg.get("version"), "2.11.2")
        self.assertTrue(os.path.isfile(os.path.join(pinyin_dir, "lib", "index.js")))
        self.assertTrue(os.path.isfile(os.path.join(pinyin_dir, "data", "dict-zi.js")))
        self.assertTrue(os.path.isfile(os.path.join(PROGRAM, "node_modules", "object-assign", "index.js")))
        self.assertFalse(os.path.exists(os.path.join(PROGRAM, "js", "pinyin-initials.js")))
        with open(os.path.join(PROGRAM, "js", "search-ui.js"), "r", encoding="utf-8") as f:
            search_src = f.read()
        self.assertIn('node_modules/pinyin', search_src)
        self.assertIn("function ftLoadPinyinModule(", search_src)
        self.assertNotIn("ftPinyinInitials", search_src)
        with open(os.path.join(PROGRAM, "index.html"), "r", encoding="utf-8") as f:
            index_src = f.read()
        self.assertNotIn("pinyin-initials.js", index_src)
        with open(os.path.join(PROGRAM, "package.json"), "r", encoding="utf-8") as f:
            manifest_pkg = json.load(f)
        self.assertEqual(manifest_pkg.get("dependencies", {}).get("pinyin"), "2.11.2")

    def test_fonts_resolver_and_installer(self):
        with open(os.path.join(PROGRAM, "js", "main.js"), "r", encoding="utf-8") as f:
            main_src = f.read()
        self.assertIn("FONTAGS_FONTS_DIR", main_src)
        self.assertIn('parent + "/Fonts"', main_src)
        self.assertIn("ftProgramBaseDir", main_src)
        self.assertIn("ftImportDroppedFontFiles", main_src)
        self.assertIn("removePickedFontsFromLibrary", main_src)
        self.assertIn("ftUninstallMissingFonts", main_src)
        self.assertNotIn(".act_font_remove", main_src)
        with open(os.path.join(PROGRAM, "js", "local-service.js"), "r", encoding="utf-8") as f:
            ls_src = f.read()
        self.assertIn("ftProgramRoot", ls_src)
        self.assertIn('"/Extension/index.html"', ls_src)
        self.assertIn("PYTHONDONTWRITEBYTECODE", ls_src)
        self.assertIn("ftRenderLibEmptyTip", main_src)
        # 冒烟测试素材统一直接来自 .dev/tests 的三张测试文件
        for name in ("测试.jpg", "测试.webp", "测试.psd"):
            self.assertTrue(os.path.isfile(os.path.join(TESTS_DIR, name)), name)
        with open(os.path.join(TESTS_DIR, "smoke_services.py"), "r", encoding="utf-8") as f:
            smoke_src = f.read()
        self.assertIn("测试.webp", smoke_src)
        self.assertIn("测试.jpg", smoke_src)
        self.assertIn("测试.psd", smoke_src)
        self.assertIn("PYTHONDONTWRITEBYTECODE", smoke_src)
        self.assertNotIn("ImageFont", smoke_src)
        with open(os.path.join(PROGRAM, "js", "font-folder.js"), "r", encoding="utf-8") as f:
            ff_src = f.read()
        self.assertIn("importFontFiles", ff_src)
        self.assertIn("removeFontFiles", ff_src)
        self.assertIn("REMOVED_DIR_NAME", ff_src)
        with open(os.path.join(PROGRAM, "index.html"), "r", encoding="utf-8") as f:
            index_src = f.read()
        self.assertIn("ft_font_drop_overlay", index_src)
        self.assertNotIn("act_font_remove", index_src)
        # 新版设置页：字体库卡片 / 打开文件夹 + 卸载字体 / OCR 生成图层字体
        self.assertIn("font_lib_card", index_src)
        self.assertNotIn("font_lib_install_btn", index_src)
        self.assertNotIn("font_lib_install_input", index_src)
        self.assertIn("font_lib_open_btn", index_src)
        self.assertIn("font_lib_uninstall_btn", index_src)
        self.assertIn("打开文件夹", index_src)
        self.assertIn("卸载字体", index_src)
        self.assertIn("OCR 生成图层字体", index_src)
        self.assertIn("ocr_generate_font_panel", index_src)
        self.assertNotIn("ocr_generate_font_manage", index_src)
        self.assertNotIn("管理字体库", index_src)
        self.assertNotIn("文字图层默认字体", index_src)
        self.assertNotIn("操作提示", index_src)
        self.assertNotIn("ft_help_hint", index_src)
        self.assertIn("updateFontLibCardInfo", main_src)
        self.assertIn("ftOpenFontsFolder", main_src)
        with open(os.path.join(PROGRAM, "js", "settings-ui.js"), "r", encoding="utf-8") as f:
            settings_src = f.read()
        self.assertIn("renderOcrGenerateFontOptions", settings_src)
        self.assertIn("Fonts 字体库", main_src)
        with open(os.path.join(PROGRAM, "js", "fontcheck-ui.js"), "r", encoding="utf-8") as f:
            fc_src = f.read()
        self.assertNotIn("fc_lib_hint", fc_src)
        self.assertNotIn("missingPanelCount", fc_src)
        self.assertIn("fcLocateLayerFonts", fc_src)
        self.assertIn("fcDisplayPath", fc_src)
        with open(os.path.join(PROGRAM, "css", "panel.css"), "r", encoding="utf-8") as f:
            css_src = f.read()
        self.assertIn("lib-empty-tip", css_src)
        self.assertIn("fontlib_card", css_src)
        # 空字体库引导：无背景无边框、在列表区域上下左右居中
        empty_tip_css = css_src[css_src.index(".empty_tip.lib-empty-tip {"):]
        empty_tip_css = empty_tip_css[:empty_tip_css.index("}")]
        self.assertIn("position: absolute", empty_tip_css)
        self.assertIn("top: calc(50% - 26px);", empty_tip_css)
        self.assertIn("background: transparent", empty_tip_css)
        self.assertIn("border: 0", empty_tip_css)
        self.assertIn("translateY(-50%)", empty_tip_css)
        self.assertIn("打开文件夹，字体拖入自动扫描", main_src)
        self.assertIn("lib-empty-steps", main_src)
        self.assertIn('tipEl.textContent = "无匹配字体，点「全部」重置";', main_src)
        self.assertNotIn("当前筛选条件下没有字体", main_src)
        # 跳转字体库只在标题文字块高亮，不再给整个字体库卡片加边框亮光
        self.assertIn(".fontlib_card.ft_flash .fontlib_head_text", css_src)
        self.assertNotIn("ftFontLibFlash", css_src)
        self.assertNotIn(".fontlib_card.ft_flash {", css_src)
        self.assertIn("ocrgf_panel", css_src)
        self.assertNotIn(".fc_lib_hint", css_src)
        self.assertNotIn(".ft_help_hint", css_src)
        # 一键安装 / 卸载脚本已移除（改为手动复制 + 使用说明.txt）
        self.assertFalse(os.path.exists(os.path.join(PROGRAM, "tools", "install.ps1")))
        self.assertFalse(os.path.exists(os.path.join(ROOT, "一键安装.cmd")))
        with open(os.path.join(DEV_DIR, "dev", "hot-update.js"), "r", encoding="utf-8") as f:
            hot_update_src = f.read()
        self.assertIn('path.join(ROOT, "Extension")', hot_update_src)
        self.assertIn('"Extension"', hot_update_src)
        self.assertIn("writeWrapperManifest", hot_update_src)


class FontInfoInteractionTest(unittest.TestCase):
    """字体详细信息浮层交互（收藏切换 / 功能下拉 / 字体组按功能过滤）＋ 字体识别样例图路径。"""

    def _read(self, *rel):
        with open(os.path.join(PROGRAM, *rel), "r", encoding="utf-8") as f:
            return f.read()

    def test_info_box_interactions(self):
        main = self._read("js", "main.js")
        ui = self._read("js", "ui.js")
        both = main + "\n" + ui
        for k in ("function ftFuncTagInfo(", "function ftFontFuncTags(",
                  "function ftGroupFuncTag(", "function ftEligibleGroupNames(",
                  "function ftMoveFontOutOfGroup(", "function ftMoveFontIntoGroup(", "function ftAfterGroupChange("):
            self.assertIn(k, main, k)
        for k in ("info_tag_pick", "info_group_pick", "info_del_btn", "info_menu ft_info_menu",
                  "info_menu_add_inp", "ftEligibleGroupNames(funcNow, funcField)", "ftMoveFontIntoGroup(font._id, val)"):
            self.assertIn(k, both, k)
        # 收藏已改成删除（红色图标，点击两次确认）
        self.assertNotIn("info_fav_btn", both)
        self.assertIn("removePickedFontsFromLibrary(ids)", main)
        # 点信息框内部不触发字体项选中；菜单挂在 body 上（不被字体行 overflow 裁掉）
        self.assertIn('closest(".info_box").length', both)
        self.assertIn('$("body").append($menu);', both)
        css = self._read("css", "panel.css")
        for sel in (".info_menu.ft_info_menu", ".info_pick", ".info_del_btn", ".info_menu_item"):
            self.assertIn(sel, css, sel)

    def test_tag_drag_enters_immediately_and_no_opbar_fade(self):
        drag = self._read("js", "drag.js")
        # 拖到标签上立刻进入标签（不再等 320ms 悬停）
        self.assertNotIn("g_tagHoverTimer = setTimeout", drag)
        self.assertIn("enterTagForDrag(info);", drag)
        css = self._read("css", "panel.css")
        # opbar / 图标不做 opacity 过渡（否则来回点字体组图标发虚）
        self.assertNotIn("transition: opacity .22s cubic-bezier(.22, .61, .36, 1);", css)
        self.assertIn("来回切组时图标发虚", css)

    def test_font_report_demo_samples(self):
        rc = self._read("model", "ocr", "report_core.py")
        self.assertIn("def demo_sample_dirs(", rc)
        self.assertIn("yuzumarker-font-detection-onnx", rc)
        demo = os.path.join(PROGRAM, "model", "ocr", "yuzumarker-fontdetection", "demo_fonts")
        self.assertTrue(os.path.isfile(os.path.join(demo, "0.jpg")))
        self.assertTrue(os.path.isfile(os.path.join(demo, "6149.jpg")))


class FontRefreshAndRepairFixTest(unittest.TestCase):
    """字体即时刷新 / 修补忙碌橙灯 / 全部采用不改结构 / OCR 字体下拉浮层。"""

    def _read(self, *rel):
        with open(os.path.join(PROGRAM, *rel), "r", encoding="utf-8") as f:
            return f.read()

    def test_fonts_folder_watch_and_instant_scan(self):
        main = self._read("js", "main.js")
        # fs.watch 即时监听（轮询作为兼容回退）
        for k in ("function ftRearmFontsFolderFsWatch(", "function ftScheduleFontsFolderRescan(",
                  "function ftCloseFontsFolderFsWatch(", "fs.watch(d, { persistent: false }",
                  "g_fontsFsWatchers.push(w)", "ftRearmFontsFolderFsWatch();"):
            self.assertIn(k, main, k)
        # 扫描后先用结果刷新界面，系统字体安装改为后台执行（不再阻塞列表刷新）
        self.assertIn("function applyScanUI() {", main)
        self.assertLess(main.index("    applyScanUI();"), main.index("FontFolder.ensureInstalled(records, scanFolder,"))
        self.assertIn("// 先用扫描结果立刻刷新界面", main)

    def test_repair_busy_dot_orange(self):
        css = self._read("css", "panel.css")
        self.assertIn("--rp-orange: #e0841a;", css)
        self.assertIn("--rp-orange: #f0a63a;", css)
        busy = css[css.index(".page6 .repair_status.busy .repair_status_dot {"):]
        busy = busy[:busy.index("}")]
        self.assertIn("background-color: var(--rp-orange)", busy)
        self.assertNotIn("#6b7280", busy)

    def test_adopt_all_keeps_structure(self):
        jsx = self._read("jsx", "jsx_main.jsx")
        fn = jsx[jsx.index("function ps_repairAdoptAll("):]
        # 不再把单图层移进 / 新建文件夹，也不再因多版本直接报错
        self.assertNotIn("layerSets.add()", fn)
        self.assertNotIn("item.move(folder", fn)
        self.assertNotIn("multi-version", fn)
        self.assertIn("保留当前独显的版本", fn)
        rep = self._read("js", "repair.js")
        self.assertNotIn("repairMultiVersionFolders", rep)
        self.assertNotIn("repairPromptMultiVersion", rep)
        idx = self._read("index.html")
        self.assertNotIn("并归入同名文件夹", idx)

    def test_ocr_generate_font_panel_overlays(self):
        css = self._read("css", "panel.css")
        blk = css[css.index(".ocrgf .ocrgf_panel {"):]
        blk = blk[:blk.index("}")]
        self.assertIn("position: absolute;", blk)
        self.assertIn("top: 100%;", blk)
        self.assertIn("z-index:", blk)


class SettingsPolishAndPickBarTest(unittest.TestCase):
    """设置页字体库卡片淡化 / 路径行提示 / 简介精简 / 字体组选中操作栏不出界。"""

    def _read(self, *rel):
        with open(os.path.join(PROGRAM, *rel), "r", encoding="utf-8") as f:
            return f.read()

    def test_fontlib_card_flat_and_hints(self):
        css = self._read("css", "panel.css")
        card = css[css.index(".lll .fontlib_card {"):]
        card = card[:card.index("}")]
        self.assertIn("background: none;", card)
        self.assertIn("border: 0;", card)
        self.assertNotIn("linear-gradient", card)
        openblk = css[css.index(".fontlib_card .fontlib_open {"):]
        openblk = openblk[:openblk.index("}")]
        self.assertIn("box-shadow: none;", openblk)
        idx = self._read("index.html")
        self.assertIn("仅列出 Fonts 字体库里的字体。", idx)
        self.assertIn("只影响「名称」视图。", idx)
        self.assertNotIn("只影响「名称」视图，切到「预览」", idx)
        self.assertNotIn("与定位字体、字体检测使用同一份字体库", idx)
        self.assertIn("可以将字体拖入插件界面安装", idx)
        main = self._read("js", "main.js")
        self.assertNotIn("font_lib_path_row", main)
        self.assertNotIn("font_lib_path\"", main)

    def test_tag_drop_only_changes_target_bar_and_all_clears_tag(self):
        drag = self._read("js", "drag.js")
        fn = drag[drag.index("function soloBarTag("):]
        fn = fn[:fn.index("\n}")]
        # 只修改目标栏，语言 / 厂商 / 功能 / 收藏的筛选状态完全不动
        self.assertIn('var barSel = (kind === "fv") ? "#bar_fav" : ("#" + categoryBarId(kind));', fn)
        self.assertNotIn('$(".input_all").each', fn)
        self.assertNotIn('$("#bar_fav").find(".chooser_input").each', fn)
        # 「全部」纳入拖放目标，拖入「全部」= 清除本栏标签（无）
        self.assertIn('if ($label.hasClass("chooser_all")) return { kind: kind, tag: "全部" };', drag)
        self.assertIn('var SEL = ".bottom_bar label.chooser, .bottom_bar label.chooser_all";', drag)
        add = drag[drag.index("function addTagRecords("):]
        add = add[:add.index("\n}")]
        self.assertIn('if (info.tag === "全部") {', add)
        self.assertIn("next = [];", add)
        # 每个大类只保留一个标签：拖入新标签直接替换
        self.assertIn("next = [info.tag];", add)
        self.assertNotIn("next.push(info.tag);", add)
        # 松手后所有标签栏恢复拖动前的筛选（悬停预览不残留）
        drop = drag[drag.index("function commitTagDrop("):]
        drop = drop[:drop.index("\n}")]
        self.assertIn("restoreDragBarStates(d.savedBarStates);", drop)
        self.assertNotIn("soloBarTag(info.kind, info.tag);", drop)
        # 详情标签下拉单选化：选新标签替换旧标签；选中后自动关闭；旧数据多标签收敛为一个
        ui = self._read("js", "ui.js")
        pick = ui[ui.index('$box.on("click", ".info_tag_pick"'):]
        self.assertIn('label: "无", value: "__clear__"', pick)
        self.assertIn("menuClass: \"ft_tag_menu\"", pick)
        self.assertIn('menuWidth: "match"', pick)
        self.assertIn('if (opts && opts.menuWidth === "match")', ui)
        # 信息面板新增标签要持久化到设置，并在筛选栏设置页刷新显示；新标签默认排最后
        self.assertIn("if (addedTag && typeof saveSettings === \"function\") saveSettings();", pick)
        self.assertIn("if (typeof renderTagManage === \"function\") renderTagManage();", pick)
        self.assertIn("ftOrderTagLast(g, val);", pick)
        tags = self._read("js", "tags.js")
        self.assertIn("function ftOrderTagLast(g, name)", tags)
        self.assertIn("ftOrderTagLast(tagGroupById(bar), name);", tags)
        self.assertIn("f[field] = [val];", pick)
        self.assertNotIn("arr.push(val);", pick)
        self.assertNotIn("keepOpen: true", pick)
        css = self._read("css", "panel.css")
        self.assertIn("--ft-info-sep", css)
        self.assertIn(".info_menu.ft_info_menu.ft_tag_menu .info_menu_item + .info_menu_item", css)
        main = self._read("js", "main.js")
        self.assertIn("function oneTag(arr)", main)
        self.assertIn('$(window).off("blur.ftinfomenu")', main)
        self.assertIn("// 进入筛选栏设置页时刷新标签分类列表", main)
        self.assertIn("it.tags_lang = oneTag(it.tags_lang);", main)
        self.assertIn("function cleanLangTags(arr)", main)
        save = drag[drag.index("function saveEnteredTag("):]
        save = save[:save.index("\n}")]
        self.assertIn('info.tag !== "全部"', save)
        # 拖入已存在的标签 / 拖到「全部」不再弹「已经在……里了」提示
        self.assertNotIn("这些字体已经在", drag)
        # 拖动路过其它标签栏时不留下改动：悬停换目标先恢复原筛选，落点后其它栏也恢复原筛选
        self.assertIn("function captureDragBarStates(", drag)
        self.assertIn("function restoreDragBarStates(", drag)
        enter = drag[drag.index("function enterTagForDrag("):]
        enter = enter[:enter.index("\n}")]
        self.assertIn("restoreDragBarStates(d.savedBarStates);", enter)
        drop = drag[drag.index("function commitTagDrop("):]
        drop = drop[:drop.index("\n}")]
        self.assertIn("restoreDragBarStates(d.savedBarStates);", drop)
        self.assertNotIn("applyBarStates(d.savedBarStates);", drag)

    def test_font_info_reset_tags_button(self):
        ui = self._read("js", "ui.js")
        self.assertIn('class="info_reset_btn"', ui)
        # 重置按钮与「删除」在同一行（info_del_row 内）
        row = ui[ui.index("info_del_row"):]
        row = row[:row.index("</li>")]
        self.assertIn("info_reset_btn", row)
        self.assertIn('$box.on("click", ".info_reset_btn"', ui)
        self.assertIn("ftResetFontTags(targets)", ui)
        # 重置后立即刷新当前展开面板的标签按钮
        self.assertIn("updateTagPickBtn($rtBtn, rtGroup)", ui)
        tags = self._read("js", "tags.js")
        self.assertIn("function ftResetFontTags(fonts)", tags)
        reset = tags[tags.index("function ftResetFontTags("):]
        reset = reset[:reset.index("\n}")]
        # 重置 = 所有大类标签（含语言 / 厂商）一律清空为「无」，不再扫描字体文件
        self.assertIn('var fields = ["tags_lang", "tags_vendor"', reset)
        self.assertIn("f[fields[k]] = [];", reset)
        self.assertNotIn("FontFolder", reset)
        self.assertNotIn("ftGroupTagSnapshot", reset)
        # 重置不弹成功提示
        self.assertNotIn("已重置标签", reset)
        self.assertNotIn("已重置 ", reset)
        css = self._read("css", "panel.css")
        block = css[css.index(".fontitem .info_box .info_reset_btn {"):]
        block = block[:block.index("}")]
        self.assertIn("margin-left: auto;", block)
        self.assertNotIn("position: absolute;", block)

    def test_reset_tags_no_bar_flash_and_empty_filter_to_all(self):
        main = self._read("js", "main.js")
        # 标签栏内容未变化时不重建 DOM（重置 / 刷新时小标签不会闪一下）
        self.assertIn("现有 DOM 里的标签与目标一致时不重建", main)
        self.assertIn("if (same) {", main)
        # 重置后筛选结果为空的大类栏直接切回「全部」
        self.assertIn("function ftResetEmptyFilterBarsToAll()", main)
        self.assertIn('var $bottom = $("#" + categoryBarId(g.id) + " > .bottom_bar");', main)
        tags = self._read("js", "tags.js")
        reset = tags[tags.index("function ftResetFontTags("):]
        reset = reset[:reset.index("\n}")]
        clear = tags[tags.index("function clearCategoryTags("):]
        clear = clear[:clear.index("\n}")]
        self.assertIn("ftResetEmptyFilterBarsToAll();", reset)
        self.assertIn("ftResetEmptyFilterBarsToAll();", clear)
        self.assertNotIn('typeof getbooList === "function"', reset)
        self.assertNotIn('typeof getbooList === "function"', clear)

    def test_category_reset_button_clears_all_tags(self):
        tags = self._read("js", "tags.js")
        self.assertIn("function clearCategoryTags(id)", tags)
        fn = tags[tags.index("function clearCategoryTags("):]
        fn = fn[:fn.index("\n}")]
        self.assertIn("eachFont(", fn)
        self.assertIn("f[field] = [];", fn)
        # 刷新按钮移到眼睛右边（顺序：眼睛 → 重置 → 删除）
        acts = tags[tags.index('class="tm_head_acts"'):]
        acts = acts[:acts.index("</span>")]
        self.assertLess(acts.index("tm_vis"), acts.index("tm_scan"))
        self.assertLess(acts.index("tm_scan"), acts.index("tm_delcat"))
        # 每个大类都显示重置按钮，点击需要二次确认后才调用清空
        render = tags[tags.index('$group.find(".tm_scan")'):]
        self.assertIn('.removeClass("hide confirm")', render[:200])
        self.assertNotIn("toggleClass(\"hide\"", render[:200])
        self.assertIn("g_catResetArmId", tags)
        # 重置 / 删除的二次确认提示精简；删除提示用 error 类型（红色图标）
        self.assertIn('showToastHtml("再点一次将所有字体「<b>" + escapeHtml(g.name) + "</b>」标签置为无", "warn");', tags)
        self.assertIn('showToast("再点一次确认删除「" + g.name + "」大类", "error");', tags)
        self.assertNotIn("所有标签和字体上的对应内容都会被清除", tags)
        self.assertIn('("再点一次确认删除「" + tag + "」大类")', tags)
        main = self._read("js", "main.js")
        self.assertIn("function showToastHtml(html, type, sticky)", main)
        self.assertIn('$bar.find(".fc_notice_text")[isHtml ? "html" : "text"]', main)
        self.assertIn("resetCatResetArm();\n    clearCategoryTags(id);", tags)
        self.assertNotIn('scanCategoryTags($(this).attr("data-bar"));', tags)
        css = self._read("css", "panel.css")
        self.assertIn(".page7 .ft_tagmanage .tm_scan.confirm", css)
        self.assertIn(".page7 .ft_tagmanage .tm_scan {", css)

    def test_refresh_and_layout_optimizations(self):
        main = self._read("js", "main.js")
        # reloadChooserBar 不再挂 100ms 延迟重排，合并进统一帧调度
        rcb = main[main.index("function reloadChooserBar("):]
        rcb = rcb[:rcb.index("\n}")]
        self.assertIn("scheduleLayoutRefresh();", rcb)
        self.assertNotIn("setTimeout(function () {", rcb)
        # 标签管理只在设置页 / 筛选栏设置页可见时渲染
        tags = self._read("js", "tags.js")
        rm = tags[tags.index("function renderTagManage()"):]
        self.assertIn('if (curPage !== "settings" && curPage !== "filtersettings") return;', rm[:700])
        # 重新检测：先退出独显/选中并恢复原图层；数据未变不重绘
        fc = self._read("js", "fontcheck-ui.js")
        self.assertIn("function fcFontEnvSignature()", fc)
        self.assertIn('if (hadActive && typeof fcRestoreLayers === "function") fcRestoreLayers(doRun);', fc)
        self.assertIn("runFontCheck(true, false);", fc)
        # 统一调试日志开关在 head 内定义，非第三方脚本不再直接 console.log
        idx = self._read("index.html")
        self.assertIn("function ftDebug()", idx)
        self.assertIn("g_ftDebugEnabled", idx)
        for name in ("main.js", "ui.js", "fontcheck-ui.js", "tags.js", "drag.js", "ocr-ui.js",
                     "repair.js", "font-folder.js", "search-ui.js", "settings-ui.js", "local-service.js"):
            self.assertNotIn("console.log", self._read("js", name), name)

    def test_single_tag_bar_filter_can_be_clicked(self):
        main = self._read("js", "main.js")
        # 点标签独显时同步取消「全部」，避免单标签栏被当成全部状态导致点不动
        solo = main[main.index("var soloTap = function () {"):]
        solo = solo[:solo.index("};")]
        self.assertIn("$allInputs.each(function () { this.checked = false; });", solo)
        # 「无」只在「全部」仍勾选时跟随可见标签自动勾选
        core = main[main.index("function getbooListCore()"):]
        self.assertIn("var allChecked = !allInp || allInp.checked;", core)
        # 「全部」被取消后不会因为可见标签恰好全勾选而自动勾回来
        self.assertIn("var bool = !!allEl.checked;", core)
        self.assertIn("if (!allChecked || !$input.get(0).checked) {", main)
        # 取消到没有可见标签 / 右键「全部」时回到全部状态
        self.assertIn("$allInputs.each(function () { this.checked = true; });", main)

    def test_group_tag_conflict_handling(self):
        main = self._read("js", "main.js")
        for k in ("function ftGroupOfFont(", "function ftGroupTagSnapshot(", "function ftApplyGroupTagsToFonts(",
                  "function ftHandleGroupTagConflicts("):
            self.assertIn(k, main, k)
        # 组已有大类标签时保留组标签、字体跟随组；组没有的标签由字体带入（不弹窗）
        self.assertNotIn('ftShowConfirm("标签冲突"', main)
        handle = main[main.index("function ftHandleGroupTagConflicts("):]
        self.assertIn("if (ftApplyGroupTagsToFonts(bucket.fonts, snap)) ftRefreshAfterGroupTagSync();", handle)
        drag = self._read("js", "drag.js")
        drop = drag[drag.index("function doListDropOnItem("):]
        self.assertIn("ftHandleGroupTagConflicts(movedFontObjs);", drop)
        ui = self._read("js", "ui.js")
        self.assertIn("ftHandleGroupTagConflicts([font]);", ui)

    def test_group_pick_bar_fits(self):
        main = self._read("js", "main.js")
        # 选字体组时只显示选了几个，不再追加「· N 个字体」
        self.assertNotIn('$(".pickunit_f").text(" · " + len + " 个字体")', main)
        self.assertIn("只显示选了几个", main)


class DragSmoothnessAndTagBarTest(unittest.TestCase):
    """拖动不整表刷新 / 拖到标签松手即放入 / 组头不闪 / 无缝滚动条 / 两栏等高。"""

    def _read(self, *rel):
        with open(os.path.join(PROGRAM, *rel), "r", encoding="utf-8") as f:
            return f.read()

    def test_drag_drop_updates_dom_incrementally(self):
        drag = self._read("js", "drag.js")
        self.assertIn("applyFontsFolderDelta(null, fontages)", drag)
        self.assertIn("// 拖完不整表重绘", drag)

    def test_tag_drop_fallback_commits_entered_tag(self):
        drag = self._read("js", "drag.js")
        for k in ("function ftDragPointInsidePanel(", "function ftFinishUnexpectedDragEnd(",
                  "commitTagDrop(d, d.entered);", "g_dragLastX"):
            self.assertIn(k, drag, k)
        self.assertGreaterEqual(drag.count("ftFinishUnexpectedDragEnd();"), 2)

    def test_no_nicescroll_and_smooth_locate(self):
        ui = self._read("js", "ui.js")
        self.assertNotIn(".niceScroll({", ui)
        self.assertIn("function ftScrollRowIntoView(", ui)
        self.assertIn('behavior: "smooth"', ui)
        self.assertNotIn("collapseAllGroups();", ui)
        fc = self._read("js", "fontcheck-ui.js")
        self.assertNotIn("collapseAllGroups();", fc)
        css = self._read("css", "panel.css")
        self.assertIn(".fontlist.ft-soft-dim", css)
        self.assertIn(".fontlist::-webkit-scrollbar-thumb", css)
        main = self._read("js", "main.js")
        # 只看当前文档字体：按钮状态与筛选同帧完成，不再先加 body 类再延时筛选（会闪一帧全部字体）
        self.assertIn("function ftRefreshDocFontFilterUI(", main)
        self.assertNotIn("ftSoftListRefresh", main)
        self.assertGreaterEqual(main.count("ftRefreshDocFontFilterUI();"), 2)

    def test_fontlib_open_button_soft_tint_and_ocr_menu_no_flash(self):
        css = self._read("css", "panel.css")
        blk = css[css.index(".fontlib_card .fontlib_install {"):]
        blk = blk[:blk.index("}")]
        self.assertIn("rgba(59, 157, 234, 0.12)", blk)
        self.assertNotIn("linear-gradient", blk)
        st = self._read("js", "settings-ui.js")
        fn = st[st.index("function ocrGenerateFontMenuOpen("):]
        fn = fn[:fn.index("$(document).on(\"click\", \"#ocr_generate_font_btn\"")]
        self.assertNotIn("scrollIntoView", fn)
        self.assertIn("menu.scrollTop = top;", fn)

    def test_group_header_not_content_visibility(self):
        css = self._read("css", "panel.css")
        self.assertIn("body:not(.ft-view-preview) .fontlist .fontitem:not(.groupItem),", css)
        self.assertIn("body:not(.ft-view-preview) .fontlist_search .fontitem:not(.groupItem) {", css)

    def test_tag_bars_same_size(self):
        css = self._read("css", "panel.css")
        blk = css[css.index(".chooser,\n.chooser_all {"):]
        blk = blk[:blk.index("}")]
        self.assertIn("height: 24px;", blk)
        self.assertIn("height: 24px;", css[css.index(".chosebar>input[type=\"checkbox\"]:checked+.bar_switch+.bottom_bar {"):][:120])


class RoundFixesTest(unittest.TestCase):
    """备份文案 / 字体库按钮改版 / OCR 字体面板 / 图标 / 自动字体 / 拼音搜索 / 搜索拖标签 / 删除字体移入信息 / 重命名不遮挡。"""

    def _read(self, *rel):
        with open(os.path.join(PROGRAM, *rel), "r", encoding="utf-8") as f:
            return f.read()

    def test_backup_prompts_no_ocr_history(self):
        idx = self._read("index.html")
        self.assertNotIn("OCR 识别历史", idx)
        self.assertNotIn("识别历史", idx)

    def test_fontlib_open_uninstall_buttons(self):
        idx = self._read("index.html")
        self.assertIn('id="font_lib_open_btn"', idx)
        self.assertIn('<span>打开文件夹</span>', idx)
        self.assertIn('id="font_lib_uninstall_btn"', idx)
        self.assertIn('<span>卸载字体</span>', idx)
        self.assertNotIn("font_lib_install_btn", idx)
        css = self._read("css", "panel.css")
        self.assertIn(".fontlib_card .fontlib_uninstall {", css)
        ub = css[css.index(".fontlib_card .fontlib_uninstall {"):]
        ub = ub[:ub.index("}")]
        self.assertIn("rgba(214, 82, 70, 0.10)", ub)
        self.assertNotIn("#e45a4f", css)
        main = self._read("js", "main.js")
        self.assertIn("function ftUninstallMissingFonts(", main)
        self.assertIn('"--prune", cachePath, fontsDir', main)
        pi = open(os.path.join(PROGRAM, "tools", "font_install.py"), "r", encoding="utf-8").read()
        self.assertIn("def prune_from_cache(", pi)
        self.assertIn('args[0] == "--prune"', pi)

    def test_ocr_panel_footer_and_icons(self):
        idx = self._read("index.html")
        self.assertNotIn("ocr_generate_font_manage", idx)
        self.assertNotIn("管理字体库", idx)
        self.assertIn('<span class="ocrgf_badge" aria-hidden="true"><i class="fa fa-font"></i></span>', idx)
        self.assertNotIn('<span class="fontlib_ico" aria-hidden="true"><i class="fa fa-folder-open"', idx)
        self.assertIn("Fonts 字体文件夹", idx)
        css = self._read("css", "panel.css")
        self.assertIn(".ocrgf .ocrgf_foot {\n    -webkit-justify-content: flex-end;\n    justify-content: flex-end;\n}", css)
        st = self._read("js", "settings-ui.js")
        self.assertIn('<span class="ocrgf_opt_ico"><i class="fa fa-font"></i></span>', st)
        self.assertIn('<span class="ocrgf_opt_ico"><i class="fa fa-history"></i></span>', st)

    def test_ocr_auto_uses_last_font(self):
        idx = self._read("index.html")
        self.assertIn("自动（优先上次字体）", idx)
        self.assertIn("优先使用上次生成文字用的字体", idx)
        st = self._read("js", "settings-ui.js")
        self.assertIn("自动（优先上次使用的字体）", st)
        ocr = self._read("js", "ocr-ui.js")
        self.assertIn("g_settings.ocrGenerateFontLast", ocr)
        main = self._read("js", "main.js")
        self.assertIn("ocrGenerateFontLast: \"\"", main)
        self.assertIn("s.ocrGenerateFontLast", main)

    def test_search_pinyin_loader_absolute_node_modules(self):
        src = self._read("js", "search-ui.js")
        self.assertIn("function ftLoadPinyinModule(", src)
        self.assertIn("pageDir + \"/node_modules/pinyin\"", src)
        self.assertIn("if (!pinyin && typeof ftLoadPinyinModule === \"function\") ftLoadPinyinModule();", src)

    def test_search_tag_drag_skips_rerender(self):
        drag = self._read("js", "drag.js")
        self.assertIn("inSearchView", drag)
        self.assertIn("if (!inSearchView) getbooList();", drag)

    def test_font_delete_in_info_box_only(self):
        idx = self._read("index.html")
        self.assertNotIn("act_font_remove", idx)
        main = self._read("js", "main.js")
        ui = self._read("js", "ui.js")
        both = main + "\n" + ui
        self.assertNotIn(".act_font_remove", both)
        self.assertIn("info_del_btn", both)
        self.assertIn("确认删除", both)
        css = self._read("css", "panel.css")
        self.assertIn(".fontitem .info_box .info_del_btn {", css)
        self.assertIn(".fontitem .info_box .info_del_btn.confirm", css)

    def test_group_rename_input_inline(self):
        main = self._read("js", "main.js")
        self.assertIn("$inp.insertBefore(", main)
        self.assertNotIn("$label.after($inp);", main)
        self.assertIn("ftMeasureGroupNameWidth", main)
        css = self._read("css", "panel.css")
        self.assertIn(".fontlist .fontitem.groupItem > .gn_rename", css)
        self.assertNotIn(".fontlist .group > label + .gn_rename {", css)


class RepairSmartObjectMergeTest(unittest.TestCase):
    """全部采用：修补选区 + 被修补的图层（修补时活动图层）合并为一个智能对象，内部顺序保留。"""

    def _read(self, *rel):
        with open(os.path.join(PROGRAM, *rel), "r", encoding="utf-8") as f:
            return f.read()

    def test_adopt_all_merges_smart_object(self):
        jsx = self._read("jsx", "jsx_main.jsx")
        self.assertIn("function _ftRepairMergeGroupToSmartObject(", jsx)
        self.assertIn("function _ftRepairFindLayerById(", jsx)
        self.assertIn("__ftRepairLastTarget", jsx)
        self.assertIn('executeAction(stringIDToTypeID("newPlacedLayer")', jsx)
        fn = jsx[jsx.index("function ps_repairAdoptAll("):]
        self.assertIn("_ftRepairMergeGroupToSmartObject(doc, g, recordPath)", fn)
        self.assertIn("res.merged = !!mergedSo", fn)
        rep = self._read("js", "repair.js")
        self.assertIn("res.merged", rep)
        self.assertIn("并合并为智能对象", rep)

    def test_merge_unlocks_places_back_deletes_group_and_never_nests(self):
        jsx = self._read("jsx", "jsx_main.jsx")
        for k in ("function _ftRepairUnlockLayer(", "isBackgroundLayer = false",
                  "function _ftRepairCapturePlacement(", "function _ftRepairMoveToPlacement(",
                  "function _ftRepairMergeLayersIntoFlatSO(", "function _ftRepairAddLayerToSelection(",
                  "addToSelection", "function _ftRepairCollectPatchesNewestTop(",
                  "function _ftRepairConvertSmartObjectToLayers(", "g.remove();"):
            self.assertIn(k, jsx, k)
        # 第二次合并不能把之前的补丁层烘进底图：不再栅格化旧智能对象，而是写入同一个智能对象内部保留旧补丁层
        fn = jsx[jsx.index("function _ftRepairMergeGroupToSmartObject("):]
        fn = fn[:fn.index("\nfunction _ftRepairFindSubFolder(")]
        self.assertNotIn("RasterizeType.ENTIRELAYER", fn)
        self.assertNotIn("rasterize(", fn)
        self.assertIn("LayerKind.SMARTOBJECT", fn)
        self.assertNotIn("placedLayerEditContents", jsx)
        self.assertIn("placedLayerConvertToLayers", jsx)
        self.assertIn("_ftRepairConvertSmartObjectToLayers(doc, target)", fn)
        self.assertIn("_ftRepairMergeLayersIntoFlatSO(doc, mergeAll, soOutName)", fn)
        self.assertIn("_ftRepairMoveToPlacement(soRebuilt, placeSo, g)", fn)
        self.assertIn("g.remove()", fn)
        # 合并后组已删除：再次全部采用当无操作成功
        self.assertIn('res.reason = "no-group";', jsx)

    def test_repair_compare_and_adopt_all_icons(self):
        idx = self._read("index.html")
        self.assertIn('id="repair_compare_ico"', idx)
        self.assertIn('<svg class="repair_head_ico" id="repair_compare_ico"', idx)
        self.assertIn('<svg class="repair_head_ico" id="repair_adopt_all_ico"', idx)
        self.assertIn('class="repair_eye_slash"', idx)
        self.assertNotIn('fa fa-eye repair_head_ico', idx)
        self.assertNotIn('fa fa-check-circle-o repair_head_ico', idx)
        rep = self._read("js", "repair.js")
        self.assertNotIn('g_repairCompareOn ? "fa-eye-slash" : "fa-eye"', rep)
        self.assertNotIn("fa repair_head_ico", rep)
        css = self._read("css", "panel.css")
        self.assertIn(".page6 .repair_head_ico {", css)
        self.assertIn(".page6 #repair_compare_btn.on .repair_eye_slash {", css)
        self.assertNotIn(".page6 .repair_head_ico.fa", css)
        ico_css = css[css.index(".page6 .repair_head_ico {"):]
        ico_css = ico_css[:ico_css.index("}")]
        self.assertIn("display: block;", ico_css)
        self.assertIn("width: 14px;", ico_css)
        self.assertIn("height: 14px;", ico_css)

    def test_repair_prepare_unlocks_locked_layer_and_newest_on_top(self):
        jsx = self._read("jsx", "jsx_main.jsx")
        # 开始修补（准备）时先解锁被修补图层 / 背景图层及修补图层组
        prep = jsx[jsx.index("function _ftRepairPrepareImpl("):]
        prep = prep[:prep.index("// 记住「被修补的图层」")]
        self.assertIn("_ftRepairUnlockLayer(actLayer)", prep)
        self.assertIn("_ftRepairUnlockParents(actLayer)", prep)
        # 建/取修补图层组时解锁它
        eg = jsx[jsx.index("function _ftRepairEnsureGroup("):]
        eg = eg[:eg.index("// 「设为最终版」")]
        self.assertIn("g.allLocked = false", eg)
        # 排序：编号大的（最新）在上，非修补选区图层在底部
        srt = jsx[jsx.index("function _ftRepairSortRootChildren("):]
        srt = srt[:srt.index("function _ftRepairSortFolderChildren(")]
        self.assertIn("if (kb > ka)", srt)


class LocateSoftAndFootStableTest(unittest.TestCase):
    """定位字体柔和展开 + 名称/预览切换底栏高度稳定（输入框始终占位）。"""

    def _read(self, *rel):
        with open(os.path.join(PROGRAM, *rel), "r", encoding="utf-8") as f:
            return f.read()

    def test_locate_reverted_to_plain_expand(self):
        ui = self._read("js", "ui.js")
        # 恢复之前直接展开的方式：不再加淡入上滑动画
        self.assertNotIn("ftSoftExpandGroup", ui)
        css = self._read("css", "panel.css")
        self.assertNotIn("ft-group-soft-open", css)
        self.assertNotIn("ftGroupSoftIn", css)

    def test_notice_position_colors_and_texts(self):
        css = self._read("css", "panel.css")
        # PS 风格中性浮层提示条 + 彩色图标徽标（信息蓝 / 成功绿 / 警告橙 / 错误红）
        self.assertIn("background-color: rgba(255, 255, 255, 0.97);", css)
        self.assertIn(".fc_noticebar.ok > .fa", css)
        self.assertIn(".fc_noticebar.warn > .fa", css)
        self.assertIn(".fc_noticebar.error > .fa", css)
        self.assertIn("background-color: rgba(54, 56, 60, 0.97);", css)
        self.assertIn("body.ps-dark .fc_noticebar.warn", css)
        main = self._read("js", "main.js")
        # 修补页提示条也避开底部状态栏
        self.assertIn('avoid(".page6 .repair_status");', main)
        # 回到面板补检字体文件夹变化
        self.assertIn("function ftCheckFontsFolderOnFocus(", main)
        self.assertIn('"focus.ftFontsWatch"', main)
        # 提示文案精简：长提示已缩短
        for old in ("系统已安装也需把字体文件放入 Fonts 文件夹", "正在导入 ", "已筛选当前文档字体，另有"):
            self.assertNotIn(old, main, old)
        ui = self._read("js", "ui.js")
        self.assertNotIn("不在 Fonts 字体库中", ui)
        fc = self._read("js", "fontcheck-ui.js")
        self.assertNotIn("不在 Fonts 字体库中", fc)

    def test_font_delete_goes_to_recycle_bin(self):
        pi = open(os.path.join(PROGRAM, "tools", "font_install.py"), "r", encoding="utf-8").read()
        self.assertIn("def recycle_files(", pi)
        self.assertIn('args[0] == "--recycle"', pi)
        self.assertIn("SHFileOperationW", pi)
        self.assertIn("FOF_ALLOWUNDO", pi)
        main = self._read("js", "main.js")
        fn = main[main.index("function removePickedFontsFromLibrary("):]
        fn = fn[:fn.index("\n$(document).on(\"click\", \".act_group_dissolve\"")]
        self.assertIn('ftRunFontInstallTool(["--recycle"].concat(absPaths)', fn)
        self.assertNotIn("removeFontFiles", fn)
        self.assertIn("回收站", fn)

    def test_preview_input_always_reserves_space(self):
        css = self._read("css", "panel.css")
        idx = css.index(".preview_text {\n    display: block;\n    visibility: hidden;")
        blk = css[idx:]
        blk = blk[:blk.index("}")]
        self.assertIn("pointer-events: none;", blk)
        ui = self._read("js", "ui.js")
        self.assertIn("function ftSetPreviewTextInputVisible(", ui)
        self.assertIn("ftSetPreviewTextInputVisible(false);", ui)
        self.assertIn('visibility = show ? "visible" : "hidden"', ui)
        main = self._read("js", "main.js")
        self.assertIn("ftSetPreviewTextInputVisible(true)", main)


class Round2PolishTest(unittest.TestCase):
    """修补图像更名 / 修补中动画 / 历史记录删除 / 数据目录统一到插件内 / 默认主界面。"""

    def _read(self, *rel):
        with open(os.path.join(PROGRAM, *rel), "r", encoding="utf-8") as f:
            return f.read()

    def test_repair_title_and_running_button(self):
        idx = self._read("index.html")
        self.assertIn('id="repair_buttom" title="修补图像"', idx)
        self.assertIn('<span class="repair_run_label">开始修补</span>', idx)
        rep = self._read("js", "repair.js")
        self.assertIn('g_repairRunning ? "修补中" : "开始修补"', rep)
        self.assertIn("g_repairRunning = true", rep)
        css = self._read("css", "panel.css")
        self.assertIn("ftRepairBtnFlow", css)
        self.assertIn("ftRepairIconPulse", css)
        self.assertIn(".page6 .repair_run.is-running", css)

    def test_undo_redo_history_removed_everywhere(self):
        rep = self._read("js", "repair.js")
        ocr = self._read("js", "ocr-ui.js")
        fc = self._read("js", "fontcheck-ui.js")
        jsx = self._read("jsx", "jsx_main.jsx")
        for k in ("repairUndo", "repairRedo", "g_repairUndoStack", "ps_repairUndoGenerated", "ps_repairRedoGenerated"):
            self.assertNotIn(k, rep)
            self.assertNotIn(k, jsx)
        for k in ("ocrUndo", "ocrRedo", "ocrPushUndo", "g_ocrUndoStack"):
            self.assertNotIn(k, ocr)
        for k in ("fcUndo", "fcRedo", "fcPushUndo", "g_fcUndoStack"):
            self.assertNotIn(k, fc)

    def test_adopt_version_collapses_folder(self):
        jsx = self._read("jsx", "jsx_main.jsx")
        fn = jsx[jsx.index("function ps_repairAdoptVersion("):]
        fn = fn[:fn.index("\n// 全部采用")]
        self.assertIn("target.move(parent, ElementPlacement.PLACEBEFORE)", fn)
        self.assertIn("parent.remove()", fn)
        self.assertIn("target.name = folderName", fn)

    def test_adopt_all_collapses_folder_and_uses_recorded_target(self):
        jsx = self._read("jsx", "jsx_main.jsx")
        self.assertIn("function _ftRepairResolveTarget(", jsx)
        self.assertIn("function _ftRepairTargetRecordWrite(", jsx)
        self.assertIn("function _ftRepairTargetRecordsRead(", jsx)
        self.assertNotIn("function _ftRepairFindFallbackTarget(", jsx)
        prep = jsx[jsx.index("function _ftRepairPrepareImpl("):]
        self.assertIn('_ftRepairTargetRecordWrite(exportDir + "/repair-target.json", doc, actLayer)', prep)
        fn = jsx[jsx.index("function _ftRepairMergeGroupToSmartObject("):]
        fn = fn[:fn.index("\nfunction _ftRepairFindSubFolder(")]
        self.assertIn("_ftRepairResolveTarget(doc, g, recFile)", fn)
        self.assertIn("_ftRepairTargetRecordWrite(recFile, doc, so)", fn)
        aa = jsx[jsx.index("function ps_repairAdoptAll("):]
        self.assertIn("保留当前独显的版本", aa)
        self.assertIn("keep.move(item, ElementPlacement.PLACEBEFORE)", aa)
        self.assertIn("item.remove()", aa)
        self.assertIn("keep.name = folderName", aa)

    def test_regen_uses_panel_params(self):
        rep = self._read("js", "repair.js")
        self.assertNotIn("REPAIR_REGEN_VARIANTS", rep)
        self.assertNotIn("regenVariant", rep)
        fn = rep[rep.index("function repairStartPipeline("):]
        self.assertIn("reqBody.ctx = rp.ctx", fn)
        self.assertIn("reqBody.dilate_px = rp.dilate", fn)
        self.assertIn("reqBody.feather_px = rp.feather", fn)

    def test_config_dir_inside_plugin(self):
        main = self._read("js", "main.js")
        fn = main[main.index("function getConfigDir("):]
        fn = fn[:fn.index("\n}") + 2]
        self.assertIn("getPluginRootDir()", fn)
        self.assertIn('"/data"', fn)
        self.assertNotIn('+ "/fonttags"', fn)
        ff = self._read("js", "font-folder.js")
        self.assertNotIn("/fonttags/font-install-cache.json", ff)
        sg = self._read("model", "ocr", "service_guard.py")
        self.assertNotIn('"fonttags"', sg)
        self.assertIn('os.path.join(root, "data")', sg)

    def test_default_main_and_soft_uninstall_red(self):
        main = self._read("js", "main.js")
        self.assertIn("function ftBindPanelShowReset()", main)
        self.assertIn("com.adobe.csxs.events.panelWindowStatusChanged", main)
        self.assertIn('try { showAppPage("main", true); }', main)
        css = self._read("css", "panel.css")
        ub = css[css.index(".fontlib_card .fontlib_uninstall {"):]
        ub = ub[:ub.index("}")]
        self.assertNotIn("linear-gradient", ub)
        self.assertIn("box-shadow: none;", ub)

    def test_fonts_json_unifies_group_metadata(self):
        ff = self._read("js", "font-folder.js")
        self.assertIn("function itemsFromRootDoc(", ff)
        self.assertIn("function compactFontEntryFromMeta(", ff)
        self.assertIn("function compactFontEntryToMeta(", ff)
        self.assertIn('out.tags = tags;', ff)
        self.assertIn('out.favorite = !!(m.favorite !== undefined', ff)
        self.assertIn('type: "group", name: folderName, fonts: fontsOut', ff)
        self.assertIn('cleanupJsonInDir(fs, gdir, "")', ff)
        self.assertNotIn("version: 3", ff)
        self.assertNotIn('version: 2', ff)

    def test_adopt_buttons_respond_on_mousedown(self):
        rep = self._read("js", "repair.js")
        self.assertIn('$(document).on("mousedown", "#repair_adopt_all_btn"', rep)
        self.assertIn('$(document).on("mousedown", ".page6 .repair_layer_adopt"', rep)
        self.assertIn("function repairAdoptOnce(", rep)

    def test_enter_pages_do_not_auto_run_actions(self):
        ocr = self._read("js", "ocr-ui.js")
        rep = self._read("js", "repair.js")
        self.assertIn("g_ocrOpenAt = Date.now();", ocr)
        self.assertIn("Date.now() - g_ocrOpenAt < 450", ocr)
        self.assertIn("g_repairOpenAt = Date.now();", rep)
        self.assertIn("Date.now() - g_repairOpenAt < 450", rep)

    def test_fonts_watch_immediate_and_group_expand_no_flicker(self):
        main = self._read("js", "main.js")
        self.assertIn("if (quiet && structureChanged) {\n                try { nowSaveNow(); }", main)
        self.assertIn("ftScheduleFontsFolderRescan(120, needForce)", main)
        self.assertIn("if (hasFsWatch) return;", main)
        self.assertIn("}, 3000);", main)
        self.assertNotIn("rescanFontsFolderFromWatcher();\n    }, 600);", main)
        css = self._read("css", "panel.css")
        self.assertIn(".group_inp:not(:checked) + .group > .fontitem:not(.groupItem)", css)
        self.assertIn("content-visibility: visible;", css)
        ui = self._read("js", "ui.js")
        self.assertIn("function ftClampFontListScrollSoon(", ui)
        self.assertGreaterEqual(ui.count("ftClampFontListScrollSoon();"), 2)


class OcrGpuAndBilingualWorkflowTest(unittest.TestCase):
    """OCR/字体识别 GPU 推理 + OCR 设置页与会话持久化。"""

    def _read(self, *rel):
        with open(os.path.join(PROGRAM, *rel), "r", encoding="utf-8") as f:
            return f.read()

    def test_ocr_device_resolver_and_helpers(self):
        import ocr_server as srv
        self.assertEqual(srv._resolve_device("cpu"), ("cpu", ""))
        dev, _name = srv._resolve_device("auto")
        self.assertIn(dev, ("cpu", "cuda"))
        self.assertTrue(srv._is_cuda_error("CUDA out of memory"))
        self.assertFalse(srv._is_cuda_error("ValueError: bad image"))
        # BatchFeature 不是 dict 子类，_move_inputs 需通过 items() 搬迁张量
        import torch
        from collections import UserDict
        bf = UserDict({"x": torch.zeros(1)})
        self.assertIs(srv._move_inputs(bf, "cpu"), bf)
        moved = srv._move_inputs(bf, "cuda" if torch.cuda.is_available() else "cpu")
        self.assertIn("x", moved)

    def test_ocr_gpu_and_settings_wiring_static(self):
        srv = self._read("model", "ocr", "ocr_server.py")
        for k in ("DEVICE_PREF", "def _cuda_available(", "def _resolve_device(",
                  "def _move_inputs(", "def _outputs_to_cpu(", "def set_device_pref(",
                  '@app.post("/device")', '"device_pref": DEVICE_PREF',
                  '"cuda_available": _cuda_available()', '"--device"', "def _unload_models_for_switch("):
            self.assertIn(k, srv, k)
        html = self._read("index.html")
        for k in ('id="ocr_device_seg"', 'id="ocr_device_note"', 'class="ocrset_body"',
                  'class="ocrset_card_head"', 'class="ocrset_dev_status"', 'class="ocrset_status_dot"'):
            self.assertIn(k, html, k)
        for k in ('id="ocr_export_table"', 'id="ocr_import_table"', 'id="ocr_glossary_text"',
                  'id="ocr_glossary_enabled"', "ocrset_glossary_card"):
            self.assertNotIn(k, html, k)
        ocr = self._read("js", "ocr-ui.js")
        for k in ("function ocrDeviceGet(", "function ocrDeviceRender(", "function ocrDeviceSet(",
                  "extraEnv: { FONTAGS_OCR_DEVICE: ocrDeviceGet() }",
                  "function ocrSessionSaveNow(", "function ocrSessionRestoreAsync(", "ocr-session.json",
                  "ocrSessionScheduleSave();"):
            self.assertIn(k, ocr, k)
        for k in ("ocrBilingualExport", "ocrBilingualImport", "ocrGlossary", "ocrCsvParse"):
            self.assertNotIn(k, ocr, k)
        css = self._read("css", "panel.css")
        self.assertIn(".page8 .ocrset_card_head", css)
        self.assertIn(".page8 .ocrset_dev_status.ok .ocrset_status_dot", css)
        self.assertNotIn("ocrset_glossary", css)
        picker = self._read("tools", "pick_backup.py")
        self.assertIn('"--spec"', picker)
        self.assertIn('"--title"', picker)
        self.assertIn("*.zip", picker)


class FontCheckVisibilityAndColorTest(unittest.TestCase):
    """字体检测页：与 PS 图层面板眼睛联动 + 字号无彩色 + 柔和字体配色。"""

    def _read(self, *rel):
        with open(os.path.join(PROGRAM, *rel), "r", encoding="utf-8") as f:
            return f.read()

    def test_fontcheck_click_swap_and_no_eye_sync(self):
        jsx = self._read("jsx", "jsx_main.jsx")
        self.assertNotIn("ps_getTextLayerVisibility", jsx)
        self.assertNotIn("ps_getFontCheckPulse", jsx)
        self.assertNotIn("parentVis", jsx)
        self.assertIn("function ps_toggleLayerVisible(layerId)", jsx)
        fc = self._read("js", "fontcheck-ui.js")
        # 左键选中图层，右键定位字体
        click_blk = fc[fc.index('$(document).on("click", ".fc_chip_loc"'):fc.index('$(document).on("contextmenu", ".fc_chip_loc"')]
        ctx_blk = fc[fc.index('$(document).on("contextmenu", ".fc_chip_loc"'):fc.index("// 找出所有用到这个字体的图层行")]
        self.assertIn("activateLayersUsingFont(ps)", click_blk)
        self.assertNotIn("locateFontInList", click_blk)
        self.assertIn("locateFontInList(ps)", ctx_blk)
        self.assertNotIn("activateLayersUsingFont", ctx_blk)
        # 小眼睛不与 PS 图层面板联动，只由面板自身维护
        self.assertIn("var g_fcPanelVis = {}", fc)
        self.assertIn("nextVis[vk] = (g_fcPanelVis[vk] === undefined) ? 1 : g_fcPanelVis[vk];", fc)
        self.assertNotIn(".visible", fc)
        self.assertNotIn("fcSyncVisibilityFromPs", fc)
        self.assertNotIn("g_fcVisMap", fc)
        # 字体检测改为手动「重新检测」：不再后台轮询，点击按钮才重新扫描
        self.assertNotIn("setInterval(ftFontCheckDocPoll", fc)
        self.assertNotIn("startFontCheckDocPoll", fc)
        self.assertIn("runFontCheck(true, false);", fc)
        self.assertNotIn("focus.ftfontcheck", fc)
        for name in ("panel.css", "dark1.css", "dark2.css"):
            css = self._read("css", name)
            self.assertNotIn(".fc_size.fc_c", css, name)
            self.assertNotIn(".fc_size.miss", css, name)
            self.assertIn(".fc_size,", css, name)
        html = self._read("index.html")
        self.assertNotIn('id="fc_filter_inp"', html)
        self.assertNotIn('id="fc_only_issue"', html)
        self.assertNotIn("fcApplyLayerFilter", fc)
        self.assertNotIn("g_fcOnlyIssue", fc)
        self.assertNotIn("g_fcFilterText", fc)
        self.assertNotIn("fc_group", fc)
        self.assertNotIn("fc_size", fc)
        # 定位字体：多字体一起定位，行内图标提示精简
        self.assertIn("locateMultipleCurrentFonts(items)", fc)
        self.assertIn('title="定位字体"', fc)
        self.assertIn('title="显示 / 隐藏"', fc)
        self.assertIn('title="复制字体"', fc)
        self.assertIn('title="应用字体"', fc)
        self.assertNotIn("一个图层有多个字体时定位第一个", fc)
        # 定位字体只保留行右侧图标，左下角字体标签不再绑定定位点击
        self.assertNotIn('$(document).on("click", ".fc_lf"', fc)
        # 悬停提示精简 + 右键缺失字体打开上下布局替换面板（下拉框）
        self.assertIn('title="选中全部图层"', fc)
        self.assertIn('title="筛选当前文档字体"', fc)
        self.assertIn('"选中缺失字体图层"', fc)
        self.assertIn('"左键选中图层，右键替换字体"', fc)
        self.assertIn('"左键选中图层，右键定位字体"', fc)
        self.assertIn('fcOpenReplacePanel(ps)', fc)
        self.assertIn('id="fc_rep_trigger"', fc)
        self.assertIn('class="fc_rep_groups hide"', fc)
        self.assertIn('class="fc_rep_group_head"', fc)
        self.assertIn('class="fc_rep_font"', fc)
        self.assertIn("g_fcReplaceTo = \"\";", fc)
        self.assertIn("function fcGroupedReplaceLib()", fc)
        self.assertIn('$(document).on("click", "#fc_rep_trigger"', fc)
        self.assertIn('$(document).on("click", ".fc_rep_font"', fc)
        self.assertNotIn('toggleClass("collapsed")', fc)
        css = self._read("css", "panel.css")
        self.assertIn(".fc_rep_trigger {", css)
        self.assertIn(".fc_rep_groups.hide {", css)
        self.assertIn(".fc_rep_group_head {", css)
        self.assertIn("background-color: #474239;", css)
        self.assertIn("margin: 2px 4px 2px 14px;", css)
        self.assertNotIn(".fc_rep_group.collapsed", css)
        self.assertIn(".fc_rep_font.on {", css)
        self.assertIn('$(document).on("contextmenu", ".fc_lf.miss"', fc)
        self.assertNotIn("fc_rep_pick_", fc)
        self.assertNotIn("fontcheck_replace", fc)
        self.assertNotIn("font-name-db.json", fc)
        self.assertNotIn("ftFontDb", fc)
        self.assertNotIn("font-name-db.json", self._read("js", "main.js"))
        self.assertNotIn("ftFontDb", self._read("js", "settings-ui.js"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
