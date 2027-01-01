/* ============================================================================
 * 漫嵌：界面文字的简繁显示（简体 / 繁体·台湾用语）
 *
 * 1) 默认跟随宿主（Photoshop）的界面语言：繁体环境显示繁体，其它显示简体；
 *    也可以在设置页里固定成简体或繁体。
 * 2) 只改「界面文字」：字体名、标签、标签大类名、图层名、路径、预览文字这类
 *    用户数据一律跳过，不改数据、不影响功能。
 * 3) 做法：把转换结果写回 DOM 时，原文记在节点自己身上，随时能原样还原；
 *    之后新出现的界面文字（弹窗、提示条、动态列表）由 MutationObserver 补转，
 *    所以不需要在每个 .text() / .html() 调用处都加转换。
 * ========================================================================== */
(function (window, document) {
    "use strict";

    // ---------- 1) 字符表：简体 → 繁体（两串一一对应，只列会变的字） ----------
    var FT_TC_FROM = "万与专东丢两严个临为么义乱于产仅从仑仪们优会传体侧关内册写冲决况净准减凑几击则刚创删别动区华单却厂历压参双发变叠台叶号后吗听启员响围图场坏块声处备复够头夹实宽对导将尔尝尽层属带帧并库应废开异弃张弹强归当录径忆态总悦悬户执扩扫扰抛抢报拟择挂挤损换据摆撑数断无旧时显暂机杂权条来极构标栏样档检残汉没泽浅测浏湾滚灵点状独环现画监盖盘着码确离种积称稳筛签简类紧约级纪纳纵线组细终经绑结绘给绝统继续缀缓编缘缩罗联胶脏脚节苹获补装见观规视览觉触计认让记设证识词试话询该语误说请读谁调贝负责败贴费赖踪车转轮软轻载较辑输边达迁过运还这进远连迟选递逻遗邻释里针钮销锁错锚键长门闪闭间阈队际随隐静韩页顶项顺须顿预频题颜额馈马驿验齐";
    var FT_TC_TO = "萬與專東丟兩嚴個臨為麼義亂於產僅從侖儀們優會傳體側關內冊寫沖決況淨準減湊幾擊則剛創刪別動區華單卻廠歷壓參雙發變疊臺葉號後嗎聽啟員響圍圖場壞塊聲處備復夠頭夾實寬對導將爾嘗盡層屬帶幀並庫應廢開異棄張彈強歸當錄徑憶態總悅懸戶執擴掃擾拋搶報擬擇掛擠損換據擺撐數斷無舊時顯暫機雜權條來極構標欄樣檔檢殘漢沒澤淺測瀏灣滾靈點狀獨環現畫監蓋盤著碼確離種積稱穩篩簽簡類緊約級紀納縱線組細終經綁結繪給絕統繼續綴緩編緣縮羅聯膠臟腳節蘋獲補裝見觀規視覽覺觸計認讓記設證識詞試話詢該語誤說請讀誰調貝負責敗貼費賴蹤車轉輪軟輕載較輯輸邊達遷過運還這進遠連遲選遞邏遺鄰釋裡針鈕銷鎖錯錨鍵長門閃閉間閾隊際隨隱靜韓頁頂項順須頓預頻題顏額饋馬驛驗齊";

    // ---------- 2) 词表：台湾用语 / 多义字 ----------
    // 先把整词换成台湾说法（长词优先），剩下的字再走上面的字符表。
    var FT_TC_WORDS = {
        "文件夹": "資料夾",
        "回车添加": "按 Enter 新增",
        "默认": "預設",
        "设置": "設定",
        "自定义": "自訂",
        "保存": "儲存",
        "打开": "開啟",
        "关闭": "關閉",
        "文档": "文件",
        "文件": "檔案",
        "数据": "資料",
        "信息": "資訊",
        "网络": "網路",
        "鼠标": "滑鼠",
        "光标": "游標",
        "打印": "列印",
        "视频": "影片",
        "质量": "品質",
        "运行": "執行",
        "加载": "載入",
        "在线": "線上",
        "内存": "記憶體",
        "快捷键": "快速鍵",
        "搜索": "搜尋",
        "查找": "尋找",
        "刷新": "重新整理",
        "恢复": "還原",
        "备份": "備份",
        "导入": "匯入",
        "导出": "匯出",
        "支持": "支援",
        "界面": "介面",
        "应用": "套用",
        "选中": "選取",
        "选取": "選取",
        "全选": "全選",
        "重命名": "重新命名",
        "拖动": "拖曳",
        "拖拽": "拖曳",
        "滚动": "捲動",
        "检测": "偵測",
        "添加": "新增",
        "复制": "複製",
        "粘贴": "貼上",
        "剪切": "剪下",
        "撤销": "復原",
        "重置": "重設",
        "合并": "合併",
        "关系": "關係",
        "重复": "重複",
        "制作": "製作",
        "标签": "標籤",
        "窗口": "視窗",
        "弹窗": "彈出視窗",
        "程序": "程式",
        "软件": "軟體",
        "屏幕": "螢幕",
        "当前": "目前",
        "用户": "使用者",
        "回车": "Enter",
        "字族": "字型家族",
        "独显": "僅顯示",

        // ---- 字体 / 排版 ----
        "字体": "字型",
        "字体库": "字型庫",
        "字体组": "字型組",
        "字体名": "字型名稱",
        "字体列表": "字型清單",
        "字体文件": "字型檔案",
        "字体大小": "字型大小",
        "字体颜色": "字型色彩",
        "字体识别": "字型辨識",
        "字体检测": "字型偵測",
        "字体安装": "字型安裝",
        "字号": "字級",
        "字库": "字庫",
        "加粗": "粗體",
        "斜体": "斜體",
        "下划线": "底線",
        "删除线": "刪除線",
        "行距": "行距",
        "字距": "字距",
        "对齐": "對齊",
        "居中": "置中",
        "竖排": "直排",
        "横排": "橫排",
        "文本": "文字",
        "文本框": "文字方塊",
        "文字图层": "文字圖層",
        "文本图层": "文字圖層",
        "生成图层": "產生圖層",
        "生成": "產生",
        "预览文字": "預覽文字",

        // ---- Photoshop / 图像 ----
        "选区": "選取範圍",
        "取消选择": "取消選取",
        "蒙版": "遮色片",
        "通道": "色版",
        "图层组": "圖層群組",
        "图层样式": "圖層樣式",
        "智能对象": "智慧型物件",
        "栅格化": "點陣化",
        "历史记录": "歷史記錄",
        "图像": "影像",
        "图片": "圖片",
        "分辨率": "解析度",
        "描边": "筆畫",
        "阴影": "陰影",
        "渐变": "漸層",
        "颜色": "色彩",
        "色调": "色調",
        "对比度": "對比度",
        "饱和度": "飽和度",
        "锐化": "銳利化",
        "滤镜": "濾鏡",
        "裁剪": "裁切",
        "缩放": "縮放",
        "旋转": "旋轉",
        "翻转": "翻轉",
        "变换": "變形",
        "自由变换": "自由變形",
        "画笔": "筆刷",
        "钢笔": "鋼筆",
        "魔棒": "魔術棒",
        "混合模式": "混合模式",

        // ---- 通用 UI / 文件 ----
        "新建": "新增",
        "创建": "建立",
        "删除": "刪除",
        "另存为": "另存新檔",
        "下载": "下載",
        "上传": "上傳",
        "替换": "取代",
        "单选": "單選",
        "多选": "多選",
        "退出": "結束",
        "启动": "啟動",
        "重启": "重新啟動",
        "扫描": "掃描",
        "检查": "檢查",
        "预览": "預覽",
        "参数": "參數",
        "高级": "進階",
        "详细": "詳細",
        "错误": "錯誤",
        "失败": "失敗",
        "警告": "警告",
        "进度": "進度",
        "状态": "狀態",
        "名称": "名稱",
        "标题": "標題",
        "内容": "內容",
        "坐标": "座標",
        "边界": "邊界",
        "范围": "範圍",
        "区域": "區域",
        "宽度": "寬度",
        "高度": "高度",
        "顺序": "順序",
        "分类": "分類",
        "筛选": "篩選",
        "过滤": "篩選",
        "匹配": "比對",
        "识别": "辨識",
        "推测": "推測",
        "候选": "候選",
        "置信度": "信心度",
        "推理": "推論",
        "精度": "精確度",
        "准确": "準確",
        "本地": "本機",
        "内置": "內建",
        "目录": "目錄",
        "缓存": "快取",
        "日志": "記錄",
        "配置": "設定",
        "选项": "選項",
        "插件": "外掛",
        "扩展": "擴充功能",
        "卸载": "解除安裝",
        "安装": "安裝",
        "帮助": "說明",
        "关于": "關於",
        "更新日志": "更新記錄",
        "恢复默认": "還原預設",
        "默认值": "預設值",
        "输入": "輸入",
        "输出": "輸出",
        "输入法": "輸入法",
        "键盘": "鍵盤",
        "右键": "右鍵",
        "左键": "左鍵",
        "右键菜单": "快顯功能表",
        "双击": "按兩下",
        "单击": "按一下",
        "点击": "點擊",
        "悬停": "停留",
        "全屏": "全螢幕",
        "对话框": "對話方塊",
        "标签页": "分頁",
        "页面": "頁面",
        "网页": "網頁",
        "链接": "連結",
        "地址": "位址",
        "浏览器": "瀏覽器",
        "服务器": "伺服器",
        "客户端": "用戶端",
        "数据库": "資料庫",
        "线程": "執行緒",
        "进程": "處理程序",
        "硬盘": "硬碟",
        "磁盘": "磁碟",
        "扩展名": "副檔名",
        "安装包": "安裝檔",
        "压缩包": "壓縮檔",
        "解压": "解壓縮",
        "性能": "效能",
        "优化": "最佳化",
        "兼容": "相容",
        "升级": "升級",
        "授权": "授權",
        "权限": "權限",
        "账户": "帳戶",
        "账号": "帳號",
        "登录": "登入",
        "注册": "註冊",
        "密码": "密碼",
        "消息": "訊息",
        "连接": "連線",
        "断开": "中斷",
        "模块": "模組",
        "组件": "元件",
        "接口": "介面",
        "函数": "函式",
        "变量": "變數",
        "数组": "陣列",
        "对象": "物件",
        "属性": "屬性",
        "字符串": "字串",
        "布尔": "布林",
        "循环": "迴圈",
        "注释": "註解",
        "调试": "偵錯",
        "异常": "例外",
        "崩溃": "當機",
        "响应": "回應",
        "请求": "請求",
        "回调": "回呼",
        "监听": "監聽",
        "绑定": "綁定",
        "触发": "觸發",
        "调用": "呼叫",
        "渲染": "算繪",
        "头发": "頭髮",
        "发型": "髮型",
        "干净": "乾淨",
        "里面": "裡面",
        "后面": "後面"
    };

    // 字符表的补充/覆盖：一些字在个别场景下要换成另一个繁体字
    // （余 → 餘：多余 / 剩余；其它场景这两个字同形，不影响）
    var FT_TC_CHAR_EXTRA = {
        "余": "餘"
    };

    // ---------- 3) 用户数据区域：这里面的文字 / 提示不转换 ----------
    // 字体列表、标签、字体信息里的值、字体检测里的层名 / 字体名 / 组路径。
    // 这里用「祖先链上的 class 名」判断，比每次跑一遍 jQuery 选择器快得多。
    var FT_SKIP_TEXT_CLASS = ["fontlist", "fontlist_search", "chooser", "tm_chip",
        "info_val", "fc_lname", "fc_lf", "fc_chip", "fc_group", "fc_clip_name",
        "ocr_line_text", "ocr_text_view", "ocr_text_edit", "ocrgf_user"];
    // 这些元素的 title 里带用户数据（标签名 / 字体名），不能跟着转
    var FT_SKIP_ATTR_CLASS = ["chooser", "tm_chip", "fc_lf", "fc_chip", "ocr_line_text", "ocr_text_view", "ocr_text_edit", "ocrgf_user"];
    // 这些标签里的文字一律不处理
    var FT_SKIP_TAG = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, OPTION: 1, NOSCRIPT: 1 };

    var g_mode = "sc";         // 当前实际生效：sc / tc
    var g_applied = false;     // 界面文字是否已经被换成繁体
    var g_charMap = null;      // 字符表（首次使用时建）
    var g_phraseRe = null;     // 词表正则（首次使用时建）
    var g_nodes = [];          // 已经转换过的文本节点（还原时用）
    var g_elems = [];          // 已经转换过属性的元素
    var g_obs = null;          // MutationObserver

    // ---------------- 转换 ----------------

    function ftBuildCharMap() {
        g_charMap = {};
        var n = Math.min(FT_TC_FROM.length, FT_TC_TO.length);
        for (var i = 0; i < n; i++) {
            g_charMap[FT_TC_FROM.charAt(i)] = FT_TC_TO.charAt(i);
        }
    }

    function ftBuildPhraseRe() {
        var keys = [];
        for (var k in FT_TC_WORDS) {
            if (!FT_TC_WORDS.hasOwnProperty(k)) continue;
            if (!k) continue;
            keys.push(k);
        }
        // 长词优先，避免「文件夹」被「文件」抢先匹配
        keys.sort(function (a, b) { return b.length - a.length; });
        for (var i = 0; i < keys.length; i++) {
            keys[i] = keys[i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        }
        g_phraseRe = keys.length ? new RegExp(keys.join("|"), "g") : null;
    }

    // 简体 → 繁体（台湾用语）；没有汉字的字符串原样返回
    function ftToTC(s) {
        s = String(s === undefined || s === null ? "" : s);
        if (!s || !/[\u4e00-\u9fff]/.test(s)) return s;

        if (!g_phraseRe) ftBuildPhraseRe();
        if (g_phraseRe) {
            s = s.replace(g_phraseRe, function (m) {
                return Object.prototype.hasOwnProperty.call(FT_TC_WORDS, m) ? FT_TC_WORDS[m] : m;
            });
        }
        if (!g_charMap) ftBuildCharMap();
        return s.replace(/[\u4e00-\u9fff]/g, function (ch) {
            return FT_TC_CHAR_EXTRA[ch] || g_charMap[ch] || ch;
        });
    }

    // ---------------- DOM 写入 / 记录原文 ----------------

    // 是否落在「用户数据」区域里（isAttr = 判断 title / placeholder 这类属性）
    function ftSkip(node, isAttr) {
        var el = (node && node.nodeType === 1) ? node : (node && node.parentNode);
        var classes = isAttr ? FT_SKIP_ATTR_CLASS : FT_SKIP_TEXT_CLASS;

        while (el && el.nodeType === 1) {
            var tag = String(el.tagName || "").toUpperCase();
            if (FT_SKIP_TAG[tag]) return true;

            var cn = el.className;
            if (typeof cn === "string" && cn) {
                var padded = " " + cn + " ";
                for (var i = 0; i < classes.length; i++) {
                    if (padded.indexOf(" " + classes[i] + " ") !== -1) return true;
                }
            }

            el = el.parentNode;
        }
        return false;
    }

    function ftWriteText(node, text) {
        if (node.data === text) return;
        node.data = text;
        node.__ftSelf = text;      // 标记「这是我们写的」，别被自己的 mutation 当成新内容
    }

    function ftTakeText(node) {
        var s = node.data;
        if (!s || !/\S/.test(s)) return;
        if (!/[\u4e00-\u9fff]/.test(s)) return;     // 纯数字 / 英文不用管
        if (ftSkip(node, false)) return;

        if (node.__ftO === undefined) {
            node.__ftO = s;
            if (!node.__ftListed) {
                node.__ftListed = true;
                g_nodes.push(node);
            }
        }
        ftWriteText(node, ftToTC(node.__ftO));
    }

    function ftTakeAttr(el, name, fromMutation) {
        if (!el || !el.getAttribute) return;
        var v = el.getAttribute(name);
        if (!v || !/\S/.test(v)) return;
        if (!/[\u4e00-\u9fff]/.test(v)) return;
        if (ftSkip(el, true)) return;
        // 属性变化时，如果是我们自己刚写进去的值就跳过
        if (fromMutation && el.__ftSelfA && el.__ftSelfA[name] === v) return;

        if (!el.__ftA) el.__ftA = {};
        el.__ftA[name] = v;
        if (!el.__ftListed) {
            el.__ftListed = true;
            g_elems.push(el);
        }

        var out = ftToTC(v);
        if (out !== v) {
            el.setAttribute(name, out);
            if (!el.__ftSelfA) el.__ftSelfA = {};
            el.__ftSelfA[name] = out;
        }
    }

    function ftScanNode(node) {
        if (!node) return;
        if (node.nodeType === 3) { ftTakeText(node); return; }
        if (node.nodeType !== 1) return;

        var tag = String(node.nodeName || "").toUpperCase();
        if (FT_SKIP_TAG[tag]) return;
        // 整块都是用户数据，直接跳过，不用逐个文本节点判断
        if (ftSkip(node, false)) return;

        // fromMutation=true：节点被移动后重新扫描时，不把已经转换过的繁体属性覆盖回「原文」
        ftTakeAttr(node, "title", true);
        ftTakeAttr(node, "placeholder", true);
        ftTakeAttr(node, "alt", true);

        var kids = node.childNodes;
        if (!kids) return;
        for (var i = 0; i < kids.length; i++) ftScanNode(kids[i]);
    }

    // 把整个界面扫一遍（切到繁体时用）
    function ftSweepAll() {
        if (!document.body) return;
        ftScanNode(document.body);
    }

    // 还原成简体：把记下来的原文写回去，并清掉记录
    function ftRestoreAll() {
        var i, k, el;

        for (i = 0; i < g_nodes.length; i++) {
            var n = g_nodes[i];
            if (n.__ftO !== undefined && n.data !== n.__ftO) n.data = n.__ftO;
            n.__ftO = undefined;
            n.__ftSelf = undefined;
            n.__ftListed = false;
        }
        g_nodes = [];

        for (i = 0; i < g_elems.length; i++) {
            el = g_elems[i];
            if (el.__ftA) {
                for (k in el.__ftA) {
                    if (!el.__ftA.hasOwnProperty(k)) continue;
                    if (el.getAttribute(k) !== el.__ftA[k]) el.setAttribute(k, el.__ftA[k]);
                }
            }
            el.__ftA = null;
            el.__ftSelfA = null;
            el.__ftListed = false;
        }
        g_elems = [];
    }

    // 节点被删掉后把记录清掉，避免列表越存越大
    function ftCompact() {
        if (g_nodes.length < 600 && g_elems.length < 600) return;
        var root = document.documentElement;
        if (!root) return;
        var arr = [], i, n;
        for (i = 0; i < g_nodes.length; i++) {
            n = g_nodes[i];
            if (root.contains(n)) arr.push(n);
            else { n.__ftO = undefined; n.__ftSelf = undefined; n.__ftListed = false; }
        }
        g_nodes = arr;

        var arr2 = [];
        for (i = 0; i < g_elems.length; i++) {
            n = g_elems[i];
            if (root.contains(n)) arr2.push(n);
            else { n.__ftA = null; n.__ftSelfA = null; n.__ftListed = false; }
        }
        g_elems = arr2;
    }

    // ---------------- 监听新出现的界面文字 ----------------

    function ftOnRecords(records) {
        for (var i = 0; i < records.length; i++) {
            var m = records[i];

            if (m.type === "characterData") {
                var n = m.target;
                if (n.__ftSelf === n.data) continue;          // 自己写的
                // 用户数据区（字体名 / 标签名 / 大类名等）即使之前记录过原文，也绝不转换
                if (ftSkip(n, false)) continue;
                if (n.__ftO === undefined) { ftTakeText(n); continue; }
                // 代码刚写入了新文字：以它作为新的原文
                if (!/[\u4e00-\u9fff]/.test(n.data)) {        // 换成了英文 / 数字
                    n.__ftO = n.data;
                    continue;
                }
                n.__ftO = n.data;
                ftWriteText(n, ftToTC(n.__ftO));
                continue;
            }

            if (m.type === "attributes") {
                ftTakeAttr(m.target, m.attributeName, true);
                continue;
            }

            if (m.type === "childList") {
                for (var a = 0; a < m.addedNodes.length; a++) {
                    var nd = m.addedNodes[a];
                    if (nd.nodeType === 3) {
                        if (nd.__ftO === undefined) ftTakeText(nd);   // 移动过来的节点已经转过
                    }
                    else {
                        ftScanNode(nd);
                    }
                }
            }
        }
        ftCompact();
    }

    function ftObserve(on) {
        if (on) {
            if (g_obs || !window.MutationObserver || !document.body) return;
            g_obs = new MutationObserver(ftOnRecords);
            g_obs.observe(document.body, {
                childList: true,
                subtree: true,
                characterData: true,
                attributes: true,
                attributeFilter: ["title", "placeholder", "alt"]
            });
            return;
        }
        if (g_obs) {
            g_obs.disconnect();
            g_obs = null;
        }
    }

    // ---------------- 语言判定 / 应用 ----------------

    // 宿主界面语言是繁体（台湾 / 香港 / 澳门 / Hant）就用繁体，其它一律简体
    function ftDetectLang() {
        var loc = "";
        try {
            if (typeof cs !== "undefined" && cs && cs.getHostEnvironment) {
                var env = cs.getHostEnvironment() || {};
                loc = String(env.appUILocale || env.appLocale || "");
            }
        } catch (e) { loc = ""; }
        if (!loc) {
            try { loc = String(window.navigator.language || ""); } catch (e2) { loc = ""; }
        }
        if (!loc) {
            try { loc = String(window.navigator.userLanguage || ""); } catch (e3) { loc = ""; }
        }
        return /(tw|hk|mo|hant)/i.test(loc) ? "tc" : "sc";
    }

    function ftSetting() {
        var v = "auto";
        try {
            if (typeof g_settings !== "undefined" && g_settings && g_settings.uiLang) v = g_settings.uiLang;
        } catch (e) { v = "auto"; }
        return (v === "sc" || v === "tc") ? v : "auto";
    }

    function ftResolveMode() {
        var v = ftSetting();
        return v === "auto" ? ftDetectLang() : v;
    }

    function ftSetMode(mode) {
        mode = (mode === "tc") ? "tc" : "sc";
        if (mode === "tc") {
            if (g_mode === "tc" && g_applied) return;
            g_mode = "tc";
            g_applied = true;
            ftSweepAll();          // 先整体转换，再开始监听新增内容
            ftObserve(true);
            return;
        }
        if (g_mode !== "tc") return;
        ftObserve(false);          // 先断开，避免还原过程被自己监听
        ftRestoreAll();
        g_mode = "sc";
        g_applied = false;
    }

    function ftModeName(mode) {
        return mode === "tc" ? "繁体" : "简体";
    }

    // 同步设置页的三选一按钮 + 当前状态说明
    function ftSyncControls() {
        var setting = ftSetting();
        var mode = ftResolveMode();

        $(".ui_lang_opt").each(function () {
            var mine = String($(this).attr("data-uilang") || "auto");
            $(this).toggleClass("on", mine === setting);
        });

        var txt = "当前显示：" + (setting === "auto"
            ? ("跟随系统（" + ftModeName(mode) + "）")
            : ftModeName(mode));
        $(".ui_lang_hint").text(txt);
    }

    function ftApplyUILang() {
        ftSetMode(ftResolveMode());
        ftSyncControls();
    }

    // 启动入口（main.js 的 initUIFromSettings 里调用）
    function ftUIInit() {
        ftBuildPhraseRe();
        ftApplyUILang();
    }

    // ---------------- 设置页交互 ----------------

    $(document).on("click", ".ui_lang_opt", function () {
        var v = String($(this).attr("data-uilang") || "auto");
        if (v !== "sc" && v !== "tc") v = "auto";
        $(this).blur();      // 点完立刻释放焦点，别让按钮一直留着聚焦框

        if (typeof g_settings !== "undefined" && g_settings) {
            g_settings.uiLang = v;
            if (typeof saveSettings === "function") saveSettings();
        }
        ftApplyUILang();
    });

    function ftCleanup() {
        try { ftObserve(false); } catch (e1) { }
        g_nodes = [];
        g_elems = [];
    }

    window.ftUIInit = ftUIInit;
    window.ftUI = {
        toTC: ftToTC,
        mode: function () { return g_mode; },
        T: function (s) { return g_mode === "tc" ? ftToTC(s) : String(s); },
        apply: ftApplyUILang,
        cleanup: ftCleanup
    };
    try { window.addEventListener("beforeunload", ftCleanup); } catch (e2) { }
})(window, document);
