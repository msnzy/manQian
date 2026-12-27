# -*- coding: utf-8 -*-
"""漫嵌静态检查（lint，仅用标准库；由 .dev/dev/run-tests.ps1 在单元测试前调用）

1) 面板 JS / JSX 只允许 ES5 语法（CEP 11 / Chromium 88 与 ExtendScript 兼容）：
   去掉注释与字符串字面量后扫描 ES6+ 语法（箭头函数、const/let、模板字符串、
   可选链、空值合并、async/await、class、展开运算符）；
2) 全局函数名跨模块不重复定义（拆分 main.js 后防止重名覆盖）；
3) index.html 引用的本地脚本 / 样式文件都存在；
4) Python 源码语法（ast.parse）。
"""
import ast
import io
import os
import re
import sys


def read_text(path):
    with io.open(path, "r", encoding="utf-8") as f:
        return f.read()

HERE = os.path.dirname(os.path.abspath(__file__))
DEV_DIR = os.path.dirname(HERE)
ROOT = os.path.dirname(DEV_DIR)
PROGRAM = os.path.join(ROOT, "Extension")
JS_DIR = os.path.join(PROGRAM, "js")

VENDOR_JS = {
    "jquery-2.1.4.min.js", "jquery.tmpl.js", "jquery.nicescroll.min.js",
    "CSInterface.js", "wanakana.js", "clipboard.min.js",
}

# ES6+ 语法（在去掉注释 / 字符串后的代码上匹配）
ES6_PATTERNS = [
    (re.compile(r"=>"), "箭头函数 =>"),
    (re.compile(r"\bconst\b"), "const"),
    (re.compile(r"\blet\b"), "let"),
    (re.compile(r"`"), "模板字符串 `"),
    (re.compile(r"\?\."), "可选链 ?."),
    (re.compile(r"\?\?"), "空值合并 ??"),
    (re.compile(r"\basync\b"), "async"),
    (re.compile(r"\bawait\b"), "await"),
    (re.compile(r"\bclass\s+[A-Za-z_$][\w$]*\s*(extends\s+[\w$.]+\s*)?\{"), "class 声明"),
    (re.compile(r"\.\.\."), "展开运算符 ..."),
    (re.compile(r"\bfor\s*\([^)]*\bof\b"), "for...of"),
]


def strip_comments_and_strings(src):
    """去掉 // 与 /* */ 注释、'...' / \"...\" 字符串字面量，保留换行以维持行号。"""
    out = []
    i = 0
    n = len(src)
    while i < n:
        ch = src[i]
        nxt = src[i + 1] if i + 1 < n else ""
        if ch == "/" and nxt == "/":
            j = src.find("\n", i)
            if j < 0:
                j = n
            out.append(" " * (j - i))
            i = j
            continue
        if ch == "/" and nxt == "*":
            j = src.find("*/", i + 2)
            if j < 0:
                j = n
            else:
                j += 2
            seg = src[i:j]
            out.append("".join("\n" if c == "\n" else " " for c in seg))
            i = j
            continue
        if ch in ("'", '"'):
            quote = ch
            j = i + 1
            while j < n:
                c = src[j]
                if c == "\\":
                    j += 2
                    continue
                if c == quote:
                    j += 1
                    break
                if c == "\n":
                    break
                j += 1
            seg = src[i:j]
            out.append("".join("\n" if c == "\n" else " " for c in seg))
            i = j
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def line_of(src, idx):
    return src.count("\n", 0, idx) + 1


def check_es5(path, rel, errors):
    src = read_text(path)
    code = strip_comments_and_strings(src)
    for pat, name in ES6_PATTERNS:
        for m in pat.finditer(code):
            errors.append("%s:%d 使用了 CEP 11 不支持的 %s" % (rel, line_of(code, m.start()), name))
            break  # 每类每文件报一次即可


def js_files():
    out = []
    for name in sorted(os.listdir(JS_DIR)):
        if not name.endswith(".js") or name in VENDOR_JS:
            continue
        out.append(os.path.join(JS_DIR, name))
    return out


def check_duplicate_globals(errors):
    seen = {}
    fn_re = re.compile(r"^function\s+([A-Za-z_$][\w$]*)\s*\(", re.M)
    for path in js_files():
        rel = "js/" + os.path.basename(path)
        src = read_text(path)
        for m in fn_re.finditer(src):
            name = m.group(1)
            if name in seen:
                errors.append("全局函数 %s() 重复定义：%s 与 %s" % (name, seen[name], rel))
            else:
                seen[name] = rel
    return seen


def check_index_refs(errors):
    p = os.path.join(PROGRAM, "index.html")
    src = read_text(p)
    for m in re.finditer(r'(?:src|href)="([^"]+)"', src):
        ref = m.group(1)
        if not ref or ref.startswith("data:") or ref.startswith("http"):
            continue
        ref = ref.split("?")[0].split("#")[0]
        target = os.path.normpath(os.path.join(PROGRAM, ref))
        if not os.path.exists(target):
            errors.append("index.html 引用的文件不存在：%s" % ref)
    # 模块脚本必须都在 main.js 之前加载（模块只定义全局函数，main.js 末尾执行初始化）
    scripts = re.findall(r'<script[^>]+src="(js/[^"]+)"', src)
    if "js/main.js" in scripts:
        mi = scripts.index("js/main.js")
        for s in scripts[mi + 1:]:
            if s not in ("js/repair.js", "js/PS_theme.js", "js/hot-reload.js"):
                errors.append("模块脚本 %s 在 main.js 之后加载" % s)


def check_python(errors):
    for base in (os.path.join(PROGRAM, "ocr"), os.path.join(PROGRAM, "repair"),
                 os.path.join(PROGRAM, "tools"), HERE):
        if not os.path.isdir(base):
            continue
        for name in sorted(os.listdir(base)):
            if not name.endswith(".py"):
                continue
            path = os.path.join(base, name)
            try:
                ast.parse(read_text(path), filename=path)
            except SyntaxError as e:
                errors.append("Python 语法错误 %s:%s %s" % (name, e.lineno, e.msg))


def main():
    errors = []
    for path in js_files():
        check_es5(path, "js/" + os.path.basename(path), errors)
    jsx = os.path.join(PROGRAM, "jsx", "jsx_main.jsx")
    if os.path.exists(jsx):
        check_es5(jsx, "jsx/jsx_main.jsx", errors)
    fns = check_duplicate_globals(errors)
    check_index_refs(errors)
    check_python(errors)

    if errors:
        print("=== LINT FAILED ===")
        for e in errors:
            print("  " + e)
        return 1
    print("LINT OK：%d 个面板脚本 / %d 个全局函数，无 ES6+ 语法、无重复定义、引用文件齐全" % (
        len(js_files()), len(fns)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
