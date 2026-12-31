# -*- coding: utf-8 -*-
"""
漫嵌 字体识别报告核心（纯标准库 + 少量路径逻辑，不引入 numpy/cv2/torch/PIL）。

- OCR 服务（ocr_server.py）只负责在 /font 生成报告并调用 save_report_to_disk()；
- 按需报告服务（report_server.py）只导入本模块读取 / 渲染报告与样例图，启动更轻、耦合更低；
- 报告与数据统一写入 data_root()/font-reports（由 FONTAGS_DATA_DIR 指定，默认 <插件>/data）。
"""
import os
import re
import html
import json
import time
import threading
from collections import OrderedDict

from service_guard import data_root

YUMARKER_FONT_COUNT = 6150


def plugin_ocr_dir():
    return os.path.dirname(os.path.abspath(__file__))


def model_root():
    """旧版模型缓存根目录（仅用于兼容查找 YuzuMarker 样例图目录），默认也放在插件数据目录内。"""
    env = os.environ.get("FONTAGS_OCR_MODELS") or os.environ.get("MANG_OCR_MODELS")
    if env:
        return env
    return os.path.join(data_root(), "models")


def yuzumarker_local_dir():
    return os.path.join(plugin_ocr_dir(), "yuzumarker-fontdetection")


def yuzumarker_legacy_dir():
    return os.path.join(plugin_ocr_dir(), "font-detection")


def yuzumarker_dir():
    return os.path.join(model_root(), "yuzumarker-fontdetection")


REPORT_STORE = OrderedDict()
REPORT_STORE_LOCK = threading.Lock()
REPORT_STORE_LIMIT = 30          # 最多保留最近 30 条报告（原 80），降低常驻内存
REPORT_TTL_SEC = int(os.environ.get("FONTAGS_REPORT_TTL", "1800") or 1800)  # 30 分钟未访问自动清理
REPORT_THUMB_MAX = 640           # 报告缩略图最长边 640px（原 900）


def _report_store_purge_locked(now=None):
    now = time.time() if now is None else now
    for key in [k for k, v in REPORT_STORE.items() if now - float(v.get("created") or 0) > REPORT_TTL_SEC]:
        REPORT_STORE.pop(key, None)
    while len(REPORT_STORE) > REPORT_STORE_LIMIT:
        REPORT_STORE.popitem(last=False)


def purge_expired_reports():
    with REPORT_STORE_LOCK:
        _report_store_purge_locked()


def font_reports_dir():
    """字体识别报告落盘目录（统一在数据目录下，供按需报告服务读取）。"""
    d = os.path.join(data_root(), "font-reports")
    try:
        os.makedirs(d, exist_ok=True)
    except Exception:
        pass
    return d


def save_report_to_disk(report):
    """把字体报告写入磁盘（JSON + 缩略图）：磁盘最多保留 80 份且 24 小时内；内存报告列表另由 REPORT_STORE_LIMIT(30) / REPORT_TTL_SEC 控制。"""
    try:
        rid = str(report.get("id") or "").strip()
        if not rid or not re.match(r"^[A-Za-z0-9_-]{4,64}$", rid):
            return False
        d = font_reports_dir()
        meta = {k: v for k, v in report.items() if k != "cropJpg"}
        meta_path = os.path.join(d, rid + ".json")
        tmp_path = meta_path + ".tmp"
        with open(tmp_path, "w", encoding="utf-8") as f:
            json.dump(meta, f, ensure_ascii=False)
        os.replace(tmp_path, meta_path)
        jpg = report.get("cropJpg")
        if jpg:
            img_path = os.path.join(d, rid + ".jpg")
            tmp_img = img_path + ".tmp"
            with open(tmp_img, "wb") as f:
                f.write(jpg)
            os.replace(tmp_img, img_path)
        # 定期清理：超过 24 小时或超过 80 份的旧报告
        try:
            now = time.time()
            files = [os.path.join(d, x) for x in os.listdir(d) if x.endswith(".json")]
            files.sort(key=lambda p: os.path.getmtime(p), reverse=True)
            for i, p in enumerate(files):
                try:
                    if i >= 80 or now - os.path.getmtime(p) > 86400:
                        rid_old = os.path.splitext(os.path.basename(p))[0]
                        for ext in (".json", ".jpg", ".tmp"):
                            fp = os.path.join(d, rid_old + ext)
                            if os.path.exists(fp):
                                os.remove(fp)
                except Exception:
                    pass
        except Exception:
            pass
        return True
    except Exception:
        return False


def load_report_from_disk(rid):
    """从磁盘读取字体报告（附带缩略图字节），供报告服务或测试使用。"""
    try:
        rid = str(rid or "").strip()
        if not rid or not re.match(r"^[A-Za-z0-9_-]{4,64}$", rid):
            return None
        d = font_reports_dir()
        meta_path = os.path.join(d, rid + ".json")
        if not os.path.exists(meta_path):
            return None
        with open(meta_path, "r", encoding="utf-8") as f:
            meta = json.load(f)
        if not isinstance(meta, dict):
            return None
        jpg_path = os.path.join(d, rid + ".jpg")
        if os.path.exists(jpg_path):
            try:
                with open(jpg_path, "rb") as f:
                    meta["cropJpg"] = f.read()
            except Exception:
                pass
        return meta
    except Exception:
        return None

_LANG_LABEL_MAP = {
    "CJK": "中文（通用）",
    "zh-Hans": "简体中文",
    "zh-Hant": "繁体中文",
    "zh-Hant-HK": "繁体（港）",
    "zh-Hant-TW": "繁体（台）",
    "zh": "简繁中文",
    "ja": "日文",
    "ko": "韩文",
}


def _lang_label(code):
    c = str(code or "").strip()
    if not c:
        return ""
    return _LANG_LABEL_MAP.get(c, c)


def _pct(score):
    try:
        v = float(score)
    except Exception:
        v = 0.0
    if v < 0:
        v = 0.0
    elif v > 1:
        v = 1.0
    return int(round(v * 100.0))


def demo_sample_dirs():
    """候选字体样例图（demo_fonts）目录：插件自带目录优先，兼容旧版 ONNX 模型缓存目录。"""
    mr = model_root()
    return (
        os.path.join(yuzumarker_local_dir(), "demo_fonts"),
        os.path.join(yuzumarker_legacy_dir(), "demo_fonts"),
        os.path.join(yuzumarker_dir(), "demo_fonts"),
        os.path.join(mr, "yuzumarker-font-detection-onnx", "demo_fonts"),
        os.path.join(mr, "yuzumarker-font-detection", "demo_fonts"),
    )


def demo_sample_path(index):
    """YuzuMarker 数据集样本图（demo_fonts/<index>.jpg）的磁盘路径。
    改为按需通过 /font-sample/{index}.jpg 流式读取，不再把 base64 图片内嵌进报告 HTML 或缓存在内存中。"""
    if index is None:
        return ""
    try:
        idx = int(index)
    except Exception:
        return ""
    if idx < 0 or idx >= YUMARKER_FONT_COUNT:
        return ""
    for d in demo_sample_dirs():
        p = os.path.join(d, "%d.jpg" % idx)
        try:
            if os.path.exists(p):
                return p
        except Exception:
            pass
    return ""


_REPORT_CSS = """
*{box-sizing:border-box}
body{margin:0;padding:26px 20px 46px;background:#fff;color:#1f2328;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei","PingFang SC",sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:1180px;margin:0 auto}
.hero{text-align:center;margin-bottom:22px}
.hero h1{font-size:26px;font-weight:800;margin:0 0 8px;letter-spacing:.5px}
.hero .sub{color:#6b7280;font-size:13px;line-height:1.7;margin:0}
.hero .text{color:#111827;font-weight:600}
.top{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:24px}
.panel,.card{border:1px solid #e5e7eb;border-radius:10px;background:#fff;box-shadow:0 1px 2px rgba(15,23,42,.04)}
.panel{padding:14px}
.panel-label{display:inline-block;font-size:11px;color:#6b7280;background:#f3f4f6;border:1px solid #e5e7eb;border-radius:4px;padding:2px 8px;margin-bottom:10px}
.panel-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px}
.panel-head .panel-label{margin-bottom:0}
.save-btn{font:inherit;font-size:11px;line-height:20px;height:22px;padding:0 9px;border-radius:5px;border:1px solid #dbe2ff;background:#eef2ff;color:#4f46e5;cursor:pointer;white-space:nowrap}
.save-btn:hover{background:#e0e7ff;border-color:#c7d2fe}
.save-btn:active{transform:translateY(1px)}
.card{content-visibility:auto;contain-intrinsic-size:260px 280px}
.sample img.saveable{cursor:pointer}
.input-box{border:1px solid #eef0f3;border-radius:6px;background:#fafafa;min-height:120px;max-height:190px;overflow:hidden;display:flex;align-items:center;justify-content:center;padding:8px}
.input-box img{max-width:100%;max-height:172px;display:block;border-radius:3px}
.input-missing{color:#9ca3af;font-size:13px}
.top-name{font-size:22px;font-weight:800;margin:2px 0 4px;word-break:break-word;line-height:1.35}
.top-path{font-size:12px;color:#6b7280;word-break:break-all;line-height:1.55;margin-bottom:10px}
.top-score{display:flex;align-items:center;gap:12px;margin-top:6px}
.top-pct{font-size:28px;font-weight:800;color:#5b5bf6;font-variant-numeric:tabular-nums;line-height:1}
.bar{height:6px;border-radius:3px;background:#eceef3;overflow:hidden;flex:1}
.bar>i{display:block;height:100%;border-radius:3px;background:linear-gradient(90deg,#6d6afc,#8d7cff)}
.meta-row{font-size:12px;color:#4b5563;display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;align-items:center}
.badge{display:inline-block;font-size:10.5px;line-height:16px;padding:0 6px;border-radius:3px;background:#eef2ff;color:#4f46e5;border:1px solid #dbe2ff;white-space:nowrap}
.badge.local{background:#ecfdf5;color:#047857;border-color:#c7f0dd}
.badge.lang{background:#f3f4f6;color:#4b5563;border-color:#e5e7eb}
.badge.rank{background:#1f2328;color:#fff;border-color:#1f2328;font-weight:700}
.badge.muted{background:#f9fafb;color:#6b7280;border-color:#e5e7eb}
.list-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin:6px 0 12px}
.list-head h2{font-size:16px;margin:0}
.list-head span{font-size:12px;color:#6b7280}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px}
.card{padding:12px;display:flex;flex-direction:column;min-width:0}
.card-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px}
.card-name{font-size:14px;font-weight:700;word-break:break-word;line-height:1.4;min-width:0;flex:1 1 auto}
.card-path{font-size:11px;color:#6b7280;word-break:break-all;line-height:1.5;margin-bottom:8px;min-height:16px}
.sample{border:1px solid #e5e7eb;border-radius:6px;background:#fff;height:96px;display:flex;align-items:center;justify-content:center;overflow:hidden;margin-bottom:8px}
.sample img{max-width:100%;max-height:100%;display:block}
.sample img:not([src]){opacity:0}
.sample-missing{color:#9ca3af;font-size:12px}
.score-line{font-size:12px;color:#374151;display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px}
.score-line b{font-size:13px;color:#111827;font-variant-numeric:tabular-nums}
.sub-scores{font-size:11px;color:#6b7280;line-height:1.5;margin-top:2px}
.footer{margin-top:30px;text-align:center;font-size:11.5px;color:#9ca3af;line-height:1.9}
.footer a{color:#6b7280}
@media (max-width:640px){body{padding:16px 12px 30px}.top{grid-template-columns:1fr}.hero h1{font-size:21px}}
"""


def render_font_report_html(rep):
    text = str(rep.get("text") or "")
    rid = str(rep.get("id") or "")
    cands = rep.get("candidates") or []
    top = cands[0] if cands else None

    esc = html.escape

    def badge(text_val, cls=""):
        return '<span class="badge %s">%s</span>' % (cls, esc(str(text_val)))

    def sub_score_text(c):
        if c.get("modelProb") is None:
            return ""
        return "模型置信度 %d%%" % _pct(c.get("modelProb"))

    # 顶部：整张选区识别图像 + 最匹配字体（图片改为同源 URL 流式加载，不再内嵌 base64）
    input_html = ""
    save_input_btn = ""
    if rep.get("cropJpg"):
        input_url = "/font-report/%s/input.jpg" % rid
        input_html = '<div class="input-box"><img id="reportInputImg" alt="Input Image" loading="eager" decoding="async" src="%s" /></div>' % esc(input_url)
        base_font = str((top or {}).get("name") or rid[:8])
        save_input_btn = (
            '<button type="button" class="save-btn" id="saveInputBtn" data-src="%s" data-save-name="%s" '
            'title="保存识别图片为 PNG（漫嵌_字体识别_字体名_时间戳.png）">保存图片</button>'
        ) % (esc(input_url), esc("漫嵌_字体识别_" + base_font))
    else:
        input_html = '<div class="input-box"><span class="input-missing">（无输入图像）</span></div>'

    top_html = ""
    if top is not None:
        top_badges = []
        if top.get("language"):
            top_badges.append(badge(_lang_label(top.get("language")), "lang"))
        top_path = top.get("path") or ""
        top_html = (
            '<span class="panel-label">最匹配字体</span>'
            '<div class="top-name">%s</div>'
            '<div class="top-path">%s</div>'
            '<div class="top-score"><span class="top-pct">%d%%</span>'
            '<span class="bar"><i style="width:%d%%"></i></span></div>'
            '<div class="meta-row">%s<span>模型置信度</span><span>·</span><span>基于整张选区图像识别</span></div>'
        ) % (
            esc(str(top.get("name") or "")),
            esc(top_path),
            _pct(top.get("score")),
            _pct(top.get("score")),
            "".join(top_badges),
        )
    else:
        top_html = '<span class="panel-label">最匹配字体</span><div class="top-name">未找到匹配字体</div>'

    cards_html = []
    for c in cands:
        idx = c.get("datasetIndex")
        sample_path = demo_sample_path(idx)
        if sample_path:
            rank_no = int(c.get("rank") or 0)
            save_name = "漫嵌_候选字体_%02d_%s" % (rank_no, str(c.get("name") or "font"))
            sample_html = (
                '<div class="sample"><img class="saveable" alt="" loading="lazy" decoding="async" '
                'width="240" height="96" data-src="/font-sample/%d.jpg" data-save-name="%s" '
                'title="点击保存该候选字体样例图（PNG）" /></div>'
            ) % (int(idx), esc(save_name))
        else:
            sample_html = '<div class="sample"><span class="sample-missing">暂无样例图</span></div>'
        card_badges = [badge("#" + str(c.get("rank") or ""), "rank")]
        if c.get("language"):
            card_badges.append(badge(_lang_label(c.get("language")), "lang"))
        card_badges.append(badge("模型识别", "muted"))
        p = str(c.get("path") or "")
        card_html = (
            '<div class="card">'
            '<div class="card-head"><span class="card-name">%s</span>%s</div>'
            '<div class="card-path">%s</div>'
            '%s'
            '<div class="score-line"><span>匹配度</span><b>%d%%</b></div>'
            '<div class="bar"><i style="width:%d%%"></i></div>'
            '<div class="sub-scores">%s</div>'
            '</div>'
        ) % (
            esc(str(c.get("name") or "")),
            "".join(card_badges),
            esc(p),
            sample_html,
            _pct(c.get("score")),
            _pct(c.get("score")),
            esc(sub_score_text(c)),
        )
        cards_html.append(card_html)

    note_model = "：YuzuMarker.FontDetection（ResNet50 safetensors）字体识别模型（整张选区自动外扩后识别，仅保留中文字体候选）" if rep.get("modelAvailable") else "：字体识别模型未加载"
    report_js = """
(function(){
  function sanitizeName(s){ s=String(s||'').replace(/[\\\\/:*?"<>|\\u0000-\\u001f]+/g,'_').replace(/\\s+/g,' ').trim(); return s.slice(0,80)||'font'; }
  function stamp(){ var d=new Date(),p=function(n){return (n<10?'0':'')+n;}; return d.getFullYear()+p(d.getMonth()+1)+p(d.getDate())+'_'+p(d.getHours())+p(d.getMinutes())+p(d.getSeconds()); }
  var saveBusy=false;
  function saveImageAsPng(src, nameBase){
    if(!src || saveBusy) return;
    saveBusy=true;
    var filename=sanitizeName(nameBase)+'_'+stamp()+'.png';
    fetch(src,{cache:'force-cache'}).then(function(r){ if(!r.ok) throw new Error('HTTP '+r.status); return r.blob(); }).then(function(blob){
      return new Promise(function(resolve,reject){
        var url=URL.createObjectURL(blob);
        var img=new Image();
        img.onload=function(){
          try{
            var w=img.naturalWidth||img.width, h=img.naturalHeight||img.height;
            var canvas=document.createElement('canvas'); canvas.width=w; canvas.height=h;
            var ctx=canvas.getContext('2d'); ctx.fillStyle='#fff'; ctx.fillRect(0,0,w,h); ctx.drawImage(img,0,0,w,h);
            URL.revokeObjectURL(url);
            var finish=function(pngBlob){
              if(!pngBlob){ reject(new Error('png encode failed')); return; }
              var dl=URL.createObjectURL(pngBlob);
              var a=document.createElement('a'); a.href=dl; a.download=filename; a.style.display='none';
              document.body.appendChild(a); a.click(); a.remove();
              setTimeout(function(){ URL.revokeObjectURL(dl); }, 1500);
              canvas.width=0; canvas.height=0;
              resolve();
            };
            if(canvas.toBlob){ canvas.toBlob(finish,'image/png'); }
            else{
              var data=canvas.toDataURL('image/png'); var b64=atob(data.split(',')[1]); var arr=new Uint8Array(b64.length);
              for(var i=0;i<b64.length;i++) arr[i]=b64.charCodeAt(i);
              finish(new Blob([arr],{type:'image/png'}));
            }
          }catch(e){ try{URL.revokeObjectURL(url);}catch(_e){} reject(e); }
        };
        img.onerror=function(){ try{URL.revokeObjectURL(url);}catch(_e){} reject(new Error('load failed')); };
        img.src=url;
      });
    }).catch(function(e){ console.error('save image failed', e); }).then(function(){ saveBusy=false; });
  }
  function bind(){
    var btn=document.getElementById('saveInputBtn');
    if(btn){ btn.addEventListener('click', function(){ saveImageAsPng(btn.getAttribute('data-src'), btn.getAttribute('data-save-name')); }); }
    var imgs=document.querySelectorAll('img.saveable');
    for(var i=0;i<imgs.length;i++){
      (function(img){
        img.addEventListener('click', function(){
          var src=img.currentSrc||img.getAttribute('src')||img.getAttribute('data-src');
          saveImageAsPng(src, img.getAttribute('data-save-name'));
        });
        img.addEventListener('error', function(){
          img.style.display='none';
          var box=img.parentNode;
          if(box && !box.querySelector('.sample-missing')){
            var s=document.createElement('span'); s.className='sample-missing'; s.textContent='暂无样例图'; box.appendChild(s);
          }
        });
      })(imgs[i]);
    }
    // 按需加载：候选样例图进入视口附近才设置 src，避免一次性解码全部 30 张图片占用内存
    var lazyImgs=document.querySelectorAll('img.saveable[data-src]');
    function loadLazy(img){ var s=img.getAttribute('data-src'); if(s){ img.removeAttribute('data-src'); img.src=s; } }
    if('IntersectionObserver' in window){
      var io=new IntersectionObserver(function(entries){
        for(var j=0;j<entries.length;j++){ if(entries[j].isIntersecting){ loadLazy(entries[j].target); io.unobserve(entries[j].target); } }
      },{rootMargin:'120px 0px'});
      for(var k=0;k<lazyImgs.length;k++) io.observe(lazyImgs[k]);
    } else {
      for(var m=0;m<lazyImgs.length;m++) loadLazy(lazyImgs[m]);
    }
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', bind); else bind();
})();
"""
    return (
        '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8" />'
        '<meta name="viewport" content="width=device-width, initial-scale=1" />'
        '<title>字体识别详细信息 - 漫嵌</title><style>' + _REPORT_CSS + '</style></head><body><div class="wrap">'
        '<div class="hero"><h1>✨ 字体识别详细信息 ✨</h1>'
        '<p class="sub">识别文字：<span class="text">' + esc(text) + '</span><br />'
        '按匹配度从高到低列出所有中文相似候选字体（基于整张选区外扩图像识别，已排除日文/韩文等非中文字体）</p></div>'
        '<div class="top">'
        '<div class="panel"><div class="panel-head"><span class="panel-label">识别图像（选区自动外扩）</span>' + save_input_btn + '</div>' + input_html + '</div>'
        '<div class="panel">' + top_html + '</div>'
        '</div>'
        '<div class="list-head"><h2>相似候选字体（仅中文）</h2><span>共 ' + str(len(cands)) + ' 个候选 · 匹配度从高到低排序</span></div>'
        '<div class="grid">' + "".join(cards_html) + '</div>'
        '<div class="footer">候选来源' + esc(note_model) + '<br />'
        '原始项目：<a href="https://github.com/JeffersonQin/YuzuMarker.FontDetection" target="_blank" rel="noreferrer">YuzuMarker.FontDetection</a>'
        '</div></div><script>' + report_js + '</script></body></html>'
    )


def render_font_report_missing_html(rid):
    esc = html.escape
    return (
        '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8" />'
        '<meta name="viewport" content="width=device-width, initial-scale=1" />'
        '<title>字体识别报告已失效 - 漫嵌</title><style>' + _REPORT_CSS + '</style></head><body><div class="wrap">'
        '<div class="hero"><h1>字体识别详细信息</h1>'
        '<p class="sub">这条字体识别报告已失效（OCR 服务可能已重新启动）。<br />'
        '请回到 Photoshop 面板重新识别一次，再点击「详细信息」。</p></div>'
        '<div class="footer">报告编号：' + esc(str(rid or "")) + '</div>'
        '</div></body></html>'
    )
