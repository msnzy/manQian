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
OCR_DIR = os.path.join(PROGRAM, "ocr")
REPAIR_DIR = os.path.join(PROGRAM, "repair")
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
        srv = self._read("repair", "repair_server.py")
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
        srv = self._read("ocr", "ocr_server.py")
        for dead in ("def match_fonts(", "def glyph_similarity(", "def render_text_mask(",
                     "def normalize_mask(", "def get_pil_font(", "def resolve_face_index(",
                     "def font_style_tags(", "RENDER_CACHE"):
            self.assertNotIn(dead, srv, dead)
        self.assertIn("def binarize_gray(", srv)
        self.assertIn("def analyze_style(", srv)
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
                    'data-device="gpu"', 'data-preset="fast"', "repair_device_note"):
            self.assertIn(key, idx, key)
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
                    "REPAIR_PARAM_PRESETS", "repairParamsSave(p)"):
            self.assertIn(key, rep, key)
        # 请求体带上了面板参数与设备
        self.assertIn("max_side: rp.maxSide", rep)
        self.assertIn("device: rp.device", rep)
        self.assertIn("reqBody.ctx = rp.ctx", rep)
        self.assertIn("reqBody.dilate_px = rp.dilate", rep)
        self.assertIn("reqBody.feather_px = rp.feather", rep)

    def test_repair_server_device_support(self):
        srv = self._read("repair", "repair_server.py")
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
        srv = self._read("ocr", "ocr_server.py")
        self.assertIn("def direction(self, crop_bgr)", srv)
        self.assertIn("def _variants_for(idx, stage)", srv)
        self.assertIn("FONTAGS_OCR_VERT_HINT", srv)
        self.assertIn("retry_idxs", srv)
        self.assertIn("YUMARKER_FONT_COUNT + 1] > out[YUMARKER_FONT_COUNT]", srv)

    def test_ink_style_and_text_style_apply(self):
        srv = self._read("ocr", "ocr_server.py")
        self.assertIn("def analyze_ink_style(", srv)
        self.assertIn("def _poly_rotation_deg(", srv)
        self.assertIn('"style": ink', srv)
        jsx = self._read("jsx", "jsx_main.jsx")
        self.assertIn("function _ftOcrSetTextStroke(", jsx)
        self.assertIn("function _ftOcrApplyLineStyle(", jsx)
        self.assertIn("_ftOcrApplyLineRotation(layer, ln.style)", jsx)
        self.assertIn('"FrFX"', jsx)
        self.assertIn("ti.fauxItalic", jsx)
        ocr = self._read("js", "ocr-ui.js")
        self.assertIn("function ocrCleanStyle(", ocr)
        self.assertIn("ocrStyleBadgesHtml", ocr)
        self.assertIn("style: ln.style || null", ocr)
        self.assertIn("style: ocrCleanStyle(ln.style)", ocr)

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
        for k in ("function ftBackupRun(", "--export", "--import", "backup.py", "ftBackupHistoryDir"):
            self.assertIn(k, settings, k)
        bp = self._read("tools", "backup.py")
        for k in ("def do_export(", "def do_import(", "Fonts/", "History/", "settings.json", "manifest.json"):
            self.assertIn(k, bp, k)
        idx = self._read("index.html")
        self.assertIn(">备份</h2>", idx)
        self.assertIn("导出备份", idx)
        self.assertIn("导入备份", idx)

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
        # hover 时清掉深色皮肤 .rito-button:hover 的 inset 高光（边框没填满的观感）
        css = self._read("css", "panel.css")
        hover_block = css[css.index(".fontname_cfg .ui_fontname_opt:hover"):]
        hover_block = hover_block[:hover_block.index("}")]
        self.assertIn("box-shadow: none", hover_block)
        # 恢复默认：写空设置 + 阻止重载前的自动保存把旧设置写回
        self.assertIn("g_settingsResetPending", main)
        settings = self._read("js", "settings-ui.js")
        self.assertIn("g_settingsResetPending = true", settings)
        self.assertIn('ftWriteFileAtomic(getSettingsPath(), "{}")', settings)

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
        # 设置页区块顺序：字体库 → 功能标签 → 列表名称字体 → 主题 → 界面语言
        seq = ["字体库", "功能标签", "列表名称字体", "主题", "界面语言"]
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
        for d in ("css", "js", "jsx", "ocr", "repair", "runtime", "tools", "node_modules"):
            self.assertTrue(os.path.isdir(os.path.join(PROGRAM, d)), d)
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
        self.assertIn("ftOpenFontLibrarySettings", main_src)
        self.assertIn("ftOpenFontsFolder", main_src)
        with open(os.path.join(PROGRAM, "js", "settings-ui.js"), "r", encoding="utf-8") as f:
            settings_src = f.read()
        self.assertIn("renderOcrGenerateFontOptions", settings_src)
        self.assertIn("Fonts 字体库", main_src)
        with open(os.path.join(PROGRAM, "js", "fontcheck-ui.js"), "r", encoding="utf-8") as f:
            fc_src = f.read()
        self.assertIn("fc_lib_hint", fc_src)
        self.assertIn("missingPanelCount", fc_src)
        with open(os.path.join(PROGRAM, "css", "panel.css"), "r", encoding="utf-8") as f:
            css_src = f.read()
        self.assertIn("lib-empty-tip", css_src)
        self.assertIn("fontlib_card", css_src)
        self.assertIn("ocrgf_panel", css_src)
        self.assertIn("fc_lib_hint", css_src)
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
        for k in ("function ftFuncTagInfo(", "function ftFuncTagsOrdered(", "function ftFontFuncTags(",
                  "function ftGroupFuncTag(", "function ftEligibleGroupNames(", "function ftInfoFavState(",
                  "function ftMoveFontOutOfGroup(", "function ftMoveFontIntoGroup(", "function ftAfterGroupChange("):
            self.assertIn(k, main, k)
        for k in ("info_func_pick", "info_group_pick", "info_del_btn", "info_menu ft_info_menu",
                  "ftEligibleGroupNames(funcNow, funcField)", "ftMoveFontIntoGroup(font._id, val)"):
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
        rc = self._read("ocr", "report_core.py")
        self.assertIn("def demo_sample_dirs(", rc)
        self.assertIn("yuzumarker-font-detection-onnx", rc)
        demo = os.path.join(PROGRAM, "ocr", "yuzumarker-fontdetection", "demo_fonts")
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

    def test_tag_drop_resets_fav_bar_to_all(self):
        drag = self._read("js", "drag.js")
        fn = drag[drag.index("function soloBarTag("):]
        fn = fn[:fn.index("\n}")]
        self.assertIn("if (kind !== \"fv\") {", fn)
        self.assertIn('$("#bar_fav").find(".chooser_input").each(function () { this.checked = true; });', fn)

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
        self.assertIn('<span class="fontlib_ico" aria-hidden="true"><i class="fa fa-folder-open"', idx)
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
        self.assertIn('fa fa-eye repair_head_ico', idx)
        self.assertIn('fa fa-check-circle repair_head_ico', idx)
        self.assertNotIn('<svg class="repair_head_ico" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><rect x="3" y="5"', idx)
        rep = self._read("js", "repair.js")
        self.assertIn('g_repairCompareOn ? "fa-eye-slash" : "fa-eye"', rep)
        css = self._read("css", "panel.css")
        self.assertIn(".page6 .repair_head_ico.fa", css)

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
        # 按提示类型柔和背景：成功淡绿 / 警告淡琥珀 / 错误淡红
        self.assertIn("background-color: #eef7f1;", css)
        self.assertIn(".fc_noticebar.warn {\n    border-color: rgba(201, 138, 46, 0.36);\n    background-color: #fdf4e3;", css)
        self.assertIn(".fc_noticebar.error {\n    border-color: rgba(194, 91, 82, 0.36);\n    background-color: #fceeed;", css)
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
        sg = self._read("ocr", "service_guard.py")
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
        self.assertIn("if (quiet) {\n                try { nowSaveNow(); }", main)
        self.assertIn("ftScheduleFontsFolderRescan(120)", main)
        self.assertIn("if (hasFsWatch) return;", main)
        self.assertIn("}, 3000);", main)
        self.assertNotIn("rescanFontsFolderFromWatcher();\n    }, 600);", main)
        css = self._read("css", "panel.css")
        self.assertIn(".group_inp:not(:checked) + .group > .fontitem:not(.groupItem)", css)
        self.assertIn("content-visibility: visible;", css)
        ui = self._read("js", "ui.js")
        self.assertIn("function ftClampFontListScrollSoon(", ui)
        self.assertGreaterEqual(ui.count("ftClampFontListScrollSoon();"), 2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
