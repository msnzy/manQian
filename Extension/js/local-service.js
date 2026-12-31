/* ============================================================================
 * 漫嵌 本地服务管理器（CEP 面板侧共享）
 *
 * - 统一解析运行时：FONTAGS_PYTHON 覆盖 > 插件自带 runtime/python > 系统 python；
 * - 统一访问令牌：configDir/.service-token，所有本地 HTTP 请求携带 X-MF-Token；
 * - 动态分配空闲端口：各服务端口写入 configDir/service-state.json，不再依赖固定端口；
 * - 启动失败快速切换下一个候选运行时（spawn error / 进程提前退出立即判定），
 *   统一健康检查、就绪等待、总超时与日志定位。
 * 兼容 CEP 11 旧 Chromium：仅使用 ES5 语法（var/function），不依赖 Promise/箭头函数。
 * ========================================================================== */
(function (window) {
    "use strict";

    var hasOwn = Object.prototype.hasOwnProperty;

    function req(name) {
        try {
            if (typeof require === "function") return require(name);
        } catch (e) { }
        return null;
    }

    var fsMod = req("fs");
    var httpMod = req("http");
    var netMod = req("net");
    var cpMod = req("child_process");
    var cryptoMod = req("crypto");

    function normDir(p) {
        return String(p === undefined || p === null ? "" : p).replace(/\\/g, "/").replace(/\/+$/, "");
    }

    function baseEnv() {
        return (typeof process !== "undefined" && process && process.env) ? process.env : {};
    }

    function cloneEnv(extra) {
        var src = baseEnv();
        var out = {};
        for (var k in src) {
            if (hasOwn.call(src, k)) out[k] = src[k];
        }
        if (extra) {
            for (var e in extra) {
                if (hasOwn.call(extra, e)) out[e] = extra[e];
            }
        }
        return out;
    }

    function randomHex(bytes) {
        if (cryptoMod && typeof cryptoMod.randomBytes === "function") {
            try { return cryptoMod.randomBytes(bytes).toString("hex"); } catch (e) { }
        }
        var s = "";
        while (s.length < bytes * 2) s += Math.floor(Math.random() * 16).toString(16);
        return s.slice(0, bytes * 2);
    }

    function ensureDir(dir) {
        if (!fsMod || !dir) return;
        try { fsMod.mkdirSync(dir, { recursive: true }); } catch (e) { }
    }

    // 持久化访问令牌：面板重载后继续复用同一令牌，避免旧服务进程鉴权失败
    function getToken(configDir) {
        var dir = normDir(configDir);
        var file = dir + "/.service-token";
        if (fsMod && dir) {
            try {
                var t = String(fsMod.readFileSync(file, "utf8") || "").trim();
                if (/^[a-f0-9]{32,}$/i.test(t)) return t;
            } catch (e) { }
        }
        var tok = randomHex(24);
        if (fsMod && dir) {
            try {
                ensureDir(dir);
                fsMod.writeFileSync(file, tok, "utf8");
            } catch (e2) { }
        }
        return tok;
    }

    function readState(configDir) {
        var file = normDir(configDir) + "/service-state.json";
        if (!fsMod) return {};
        try {
            var obj = JSON.parse(fsMod.readFileSync(file, "utf8"));
            return (obj && typeof obj === "object") ? obj : {};
        } catch (e) {
            return {};
        }
    }

    function writeState(configDir, state) {
        var dir = normDir(configDir);
        if (!fsMod || !dir) return;
        try {
            ensureDir(dir);
            fsMod.writeFileSync(dir + "/service-state.json", JSON.stringify(state || {}), "utf8");
        } catch (e) { }
    }

    function setStatePort(configDir, key, port) {
        var st = readState(configDir);
        st[key] = port;
        st.updatedAt = Date.now();
        writeState(configDir, st);
    }

    // 运行时候选列表：FONTAGS_PYTHON（调试覆盖）> 内置 runtime/python > 系统 python
    function pythonCandidates(extensionRoot) {
        var out = [];
        var seen = {};
        function add(c) {
            if (!c || !c.exe) return;
            var k = String(c.exe).toLowerCase();
            if (seen[k]) return;
            seen[k] = true;
            out.push(c);
        }
        var env = baseEnv();
        if (env.FONTAGS_PYTHON) add({ exe: String(env.FONTAGS_PYTHON), bundled: false, label: "FONTAGS_PYTHON" });
        var root = normDir(extensionRoot);
        var bundledList = [
            { exe: root + "/runtime/python/python.exe", home: root + "/runtime/python" },
            { exe: root + "/runtime/python/bin/python3", home: root + "/runtime/python" },
            { exe: root + "/runtime/python.exe", home: root + "/runtime" }
        ];
        for (var i = 0; i < bundledList.length; i++) {
            var item = bundledList[i];
            if (fsMod) {
                try {
                    if (!fsMod.existsSync(item.exe)) continue;
                } catch (e) {
                    continue;
                }
            }
            add({ exe: item.exe, home: item.home, bundled: true, label: "内置运行时" });
        }
        add({ exe: "python", bundled: false, label: "系统 python" });
        return out;
    }

    function buildEnv(candidate, extraEnv) {
        var env = cloneEnv(extraEnv);
        // 不往程序文件夹 / runtime 里写 Python 字节码缓存：避免首次运行或测试污染扩展目录、拖慢同步与安装
        env.PYTHONDONTWRITEBYTECODE = "1";
        if (candidate && candidate.bundled) {
            env.PYTHONHOME = candidate.home;
            env.PYTHONNOUSERSITE = "1";
            env.PYTHONUTF8 = "1";
            env.PYTHONIOENCODING = "utf-8";
            env.HF_HUB_OFFLINE = "1";
            env.TRANSFORMERS_OFFLINE = "1";
            try { delete env.PYTHONPATH; } catch (e1) { env.PYTHONPATH = ""; }
        } else {
            env.HF_HUB_OFFLINE = "1";
            env.TRANSFORMERS_OFFLINE = "1";
        }
        return env;
    }

    function makeLaunch(candidate, extraEnv) {
        candidate = candidate || { exe: "python", bundled: false };
        return {
            exe: candidate.exe,
            env: buildEnv(candidate, extraEnv),
            bundled: !!candidate.bundled
        };
    }

    function pythonLaunch(extensionRoot, extraEnv) {
        var cands = pythonCandidates(extensionRoot);
        return makeLaunch(cands[0] || { exe: "python", bundled: false }, extraEnv);
    }

    function getBufferCtor() {
        try {
            if (typeof Buffer !== "undefined" && Buffer) return Buffer;
        } catch (e) { }
        try {
            var b = req("buffer");
            if (b && b.Buffer) return b.Buffer;
        } catch (e2) { }
        return null;
    }

    // 本机 HTTP 请求（带 X-MF-Token）；cb(err, obj, raw, status)
    function requestJson(port, method, path, bodyObj, token, timeoutMs, cb) {
        if (typeof cb !== "function") cb = function () { };
        if (!httpMod) { cb(new Error("当前环境不支持 HTTP 请求")); return; }
        var B = getBufferCtor();
        if (!B) { cb(new Error("当前环境不支持 Buffer")); return; }
        var payload = null;
        try {
            payload = bodyObj ? new B(JSON.stringify(bodyObj), "utf8") : null;
        } catch (ePayload) {
            cb(new Error("请求数据编码失败：" + ePayload));
            return;
        }
        var headers = {};
        if (token) headers["X-MF-Token"] = String(token);
        if (payload) {
            headers["Content-Type"] = "application/json; charset=utf-8";
            headers["Content-Length"] = payload.length;
        }
        var doneCalled = false;
        function done(err, obj, raw, status) {
            if (doneCalled) return;
            doneCalled = true;
            cb(err, obj, raw, status);
        }
        var reqObj = null;
        try {
            reqObj = httpMod.request({
                host: "127.0.0.1", port: port, path: path, method: method, headers: headers
            }, function (res) {
                var chunks = [];
                res.on("data", function (c) { chunks.push(c); });
                res.on("error", function (eRes) { done(eRes); });
                res.on("aborted", function () { done(new Error("响应中断")); });
                res.on("end", function () {
                    var text = "";
                    try { text = B.concat(chunks).toString("utf8"); } catch (eDec) { text = ""; }
                    var obj = null;
                    try { obj = JSON.parse(text); } catch (eP) { obj = null; }
                    done(null, obj, text, res.statusCode);
                });
            });
        } catch (eReq) {
            done(eReq);
            return;
        }
        reqObj.on("error", function (err) { done(err); });
        try {
            reqObj.setTimeout(timeoutMs || 3000, function () {
                try { reqObj.destroy(); } catch (eD) { }
                done(new Error("请求超时"));
            });
        } catch (eT) { }
        if (payload) reqObj.write(payload);
        reqObj.end();
    }

    function pickFreePort(cb) {
        if (typeof cb !== "function") cb = function () { };
        if (!netMod) { cb(new Error("当前环境不支持动态端口")); return; }
        var srv = netMod.createServer();
        var called = false;
        function done(err, port) {
            if (called) return;
            called = true;
            try { srv.close(); } catch (e) { }
            cb(err, port);
        }
        srv.once("error", function (e) { done(e); });
        srv.listen(0, "127.0.0.1", function () {
            var addr = null;
            try { addr = srv.address(); } catch (e2) { addr = null; }
            var port = (addr && typeof addr === "object") ? addr.port : 0;
            if (!port) { done(new Error("无法分配空闲端口")); return; }
            done(null, port);
        });
    }

    var inflight = {};

    /* ensureService(spec, cb)
     * spec: {
     *   name, label, serviceName, script, extensionRoot, configDir, stateKey, logFile,
     *   extraArgs: [], healthPath, ready(obj), fatal(obj), startupTimeoutMs
     * }
     * cb(err, { port, health, reused, exe })
     */
    function ensureService(spec, cb) {
        if (typeof cb !== "function") cb = function () { };
        if (!spec || !spec.name) { cb(new Error("服务配置不完整")); return; }
        if (inflight[spec.name]) {
            inflight[spec.name].push(cb);
            return;
        }
        inflight[spec.name] = [cb];

        function finish(err, result) {
            var list = inflight[spec.name] || [];
            delete inflight[spec.name];
            for (var i = 0; i < list.length; i++) {
                try { list[i](err, result); } catch (eCb) { ftDebug("[漫嵌] 服务回调异常：" + eCb); }
            }
        }

        if (!fsMod || !cpMod || !netMod || !httpMod) {
            finish(new Error("当前环境不支持启动本地服务（缺少 Node 模块）"));
            return;
        }
        var configDir = normDir(spec.configDir);
        var extensionRoot = normDir(spec.extensionRoot);
        var script = spec.script;
        if (!script || !fsMod.existsSync(script)) {
            finish(new Error("找不到服务脚本：" + (script || "")));
            return;
        }
        var token = getToken(configDir);
        var timeoutMs = spec.startupTimeoutMs || 25000;
        var extraEnv = cloneEnv(spec.extraEnv || {});
        extraEnv.FONTAGS_DATA_DIR = configDir;
        var stateKey = spec.stateKey || (spec.name + "Port");
        var healthPath = spec.healthPath || "/health";
        var logFile = spec.logFile || (spec.name + ".log");

        function healthMatches(obj) {
            if (!(obj && obj.ok && (!spec.serviceName || obj.service === spec.serviceName))) return false;
            // 接口版本检查：旧进程缺少新接口（如 /detect）时视为不匹配，自动换新进程
            if (spec.minApi && !(Number(obj.api || 0) >= Number(spec.minApi))) return false;
            return true;
        }

        // 结束监听在指定端口的旧服务进程（仅用于确认是本服务的旧版本，避免残留占用内存）
        function killPortBestEffort(port, cb) {
            var done = function () { if (typeof cb === "function") { var f = cb; cb = null; try { f(); } catch (eCb) { } } };
            try {
                if (typeof process !== "undefined" && process && process.platform === "win32" &&
                    cpMod && typeof cpMod.exec === "function") {
                    cpMod.exec("netstat -ano -p tcp", { windowsHide: true, timeout: 5000 }, function (e, stdout) {
                        try {
                            if (!e && stdout) {
                                var lines = String(stdout).split(/\r?\n/);
                                for (var i = 0; i < lines.length; i++) {
                                    var m = lines[i].match(/127\.0\.0\.1:(\d+)\s+\S+\s+LISTENING\s+(\d+)/i);
                                    if (m && parseInt(m[1], 10) === Number(port)) {
                                        try {
                                            cpMod.exec("taskkill /F /PID " + m[2], { windowsHide: true, timeout: 5000 }, function () { done(); });
                                            return;
                                        } catch (eK) { }
                                    }
                                }
                            }
                        } catch (eP) { }
                        done();
                    });
                    return;
                }
            } catch (e) { }
            done();
        }
        function healthReady(obj) {
            return healthMatches(obj) && (!spec.ready || !!spec.ready(obj));
        }
        function healthFatal(obj) {
            if (!healthMatches(obj)) return "";
            return spec.fatal ? String(spec.fatal(obj) || "") : "";
        }

        function waitReadyOnPort(port, deadline, cb2) {
            (function poll() {
                requestJson(port, "GET", healthPath, null, token, 900, function (err, obj) {
                    if (!err && healthMatches(obj)) {
                        if (healthReady(obj)) { cb2(null, obj); return; }
                        var fatal = healthFatal(obj);
                        if (fatal) { cb2(new Error(fatal)); return; }
                    }
                    if (Date.now() > deadline) { cb2(new Error("服务启动超时")); return; }
                    setTimeout(poll, 300);
                });
            })();
        }

        function spawnAndWait(cand, port, done) {
            var logPath = configDir + "/" + logFile;
            ensureDir(configDir);
            var logFd = -1;
            try { logFd = fsMod.openSync(logPath, "a"); } catch (eLog) { logFd = -1; }
            var args = [script, "--port", String(port), "--token", token];
            if (spec.extraArgs && spec.extraArgs.length) {
                for (var ai = 0; ai < spec.extraArgs.length; ai++) args.push(String(spec.extraArgs[ai]));
            }
            var opts = {
                detached: true,
                windowsHide: true,
                env: buildEnv(cand, extraEnv),
                stdio: ["ignore", logFd >= 0 ? logFd : "ignore", logFd >= 0 ? logFd : "ignore"]
            };
            var child = null;
            var deadMsg = "";
            var finished = false;
            function closeFd() {
                try { if (logFd >= 0) fsMod.closeSync(logFd); } catch (eC) { }
                logFd = -1;
            }
            try {
                child = cpMod.spawn(cand.exe, args, opts);
            } catch (eSpawn) {
                closeFd();
                done(new Error(String((eSpawn && eSpawn.message) || eSpawn)));
                return;
            }
            closeFd();  // 子进程已继承日志句柄
            if (child && typeof child.on === "function") {
                child.on("error", function (eErr) {
                    deadMsg = String((eErr && eErr.message) || eErr);
                });
                child.once("exit", function (code) {
                    if (!deadMsg) deadMsg = "进程提前退出（代码 " + code + "）";
                });
            }
            if (child && typeof child.unref === "function") child.unref();
            ftDebug("[漫嵌] 已启动 " + (spec.label || spec.name) + " 服务进程（" + cand.exe +
                (cand.bundled ? "，内置运行时" : "") + "，端口 " + port + "）");
            var deadline = Date.now() + timeoutMs;
            (function poll() {
                if (finished) return;
                if (deadMsg) {
                    finished = true;
                    done(new Error(deadMsg));
                    return;
                }
                requestJson(port, "GET", healthPath, null, token, 900, function (err, obj) {
                    if (finished) return;
                    if (!err && healthMatches(obj)) {
                        if (healthReady(obj)) {
                            finished = true;
                            done(null, obj);
                            return;
                        }
                        var fatal = healthFatal(obj);
                        if (fatal) {
                            finished = true;
                            try { if (child && typeof child.kill === "function") child.kill(); } catch (eK) { }
                            done(new Error(fatal));
                            return;
                        }
                    }
                    if (Date.now() > deadline) {
                        finished = true;
                        try { if (child && typeof child.kill === "function") child.kill(); } catch (eK2) { }
                        done(new Error("服务启动超时"));
                        return;
                    }
                    setTimeout(poll, 300);
                });
            })();
        }

        function startFresh() {
            var cands = pythonCandidates(extensionRoot);
            var errors = [];
            var idx = 0;
            function nextCandidate() {
                if (idx >= cands.length) {
                    finish(new Error("无法启动" + (spec.label || spec.name) + "服务：" + errors.join("；") +
                        "（日志：" + configDir + "/" + logFile + "）"));
                    return;
                }
                var cand = cands[idx++];
                pickFreePort(function (errP, port) {
                    if (errP || !port) {
                        errors.push((cand.label || cand.exe) + "：分配端口失败");
                        nextCandidate();
                        return;
                    }
                    spawnAndWait(cand, port, function (errS, health) {
                        if (!errS) {
                            setStatePort(configDir, stateKey, port);
                            finish(null, { port: port, health: health, reused: false, exe: cand.exe, bundled: !!cand.bundled });
                            return;
                        }
                        errors.push((cand.label || cand.exe) + "：" + errS.message);
                        ftDebug("[漫嵌] " + (spec.label || spec.name) + " 启动失败（" + cand.exe + "）：" + errS.message);
                        nextCandidate();
                    });
                });
            }
            nextCandidate();
        }

        var savedPort = parseInt(readState(configDir)[stateKey], 10) || 0;
        if (!savedPort) {
            startFresh();
            return;
        }
        // 先复用已运行的同令牌同服务进程；否则重新启动（自动选新端口，避开被占用的端口）
        requestJson(savedPort, "GET", healthPath, null, token, 1200, function (err, obj) {
            if (!err && obj && obj.ok && (!spec.serviceName || obj.service === spec.serviceName) && !healthMatches(obj)) {
                // 旧版本服务（例如还没有 /detect 接口）：结束旧进程后启动新服务
                ftDebug("[漫嵌] 检测到旧版 " + (spec.label || spec.name) + " 服务（端口 " + savedPort + "），正在重启…");
                killPortBestEffort(savedPort, function () { startFresh(); });
                return;
            }
            if (!err && healthMatches(obj)) {
                if (healthReady(obj)) {
                    finish(null, { port: savedPort, health: obj, reused: true });
                    return;
                }
                var f = healthFatal(obj);
                if (!f) {
                    waitReadyOnPort(savedPort, Date.now() + timeoutMs, function (err2, obj2) {
                        if (!err2) finish(null, { port: savedPort, health: obj2, reused: true });
                        else startFresh();
                    });
                    return;
                }
            }
            startFresh();
        });
    }

    // 统一解析程序根目录：
    //   新结构（CEP 扩展目录下再放 Extension/ 子文件夹，顶层只放包装 CSXS/manifest.xml）：
    //     <ext>/Extension/index.html 存在时返回 <ext>/Extension；
    //   预览环境 / 旧的扁平结构：直接返回 <ext>。
    function resolveProgramRoot() {
        var cepRoot = "";
        try {
            if (typeof cs !== "undefined" && cs && typeof cs.getSystemPath === "function" &&
                typeof SystemPath !== "undefined" && SystemPath && SystemPath.EXTENSION) {
                cepRoot = normDir(cs.getSystemPath(SystemPath.EXTENSION) || "");
            }
        } catch (eRoot) { cepRoot = ""; }
        if (!cepRoot) return "";
        if (fsMod) {
            try {
                if (fsMod.existsSync(cepRoot + "/Extension/index.html")) return cepRoot + "/Extension";
            } catch (eEx) { }
        }
        return cepRoot;
    }
    window.ftProgramRoot = resolveProgramRoot;

    window.FTLocalService = {
        getToken: getToken,
        readState: readState,
        writeState: writeState,
        pythonCandidates: pythonCandidates,
        pythonLaunch: pythonLaunch,
        pickFreePort: pickFreePort,
        requestJson: requestJson,
        ensureService: ensureService
    };
})(window);
