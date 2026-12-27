/**
 * 漫嵌 · Photoshop 主题适配
 */



(function () {

    var cs = new CSInterface();
    var WHITE = 0xFFFFFF, BLACK = 0x000000,
        DARK_LIGHT_SWITCH_COLOR = 0x888888,
        LIGHT1_2_SWITCH_COLOR = 0xCCCCCC,
        DARK1_2_SWITCH_COLOR = 0x444444;


    //----------------------------
    //注册 PS 界面配色改变事件监听器；面板卸载时注销，避免旧页面实例残留监听
    cs.addEventListener(CSInterface.THEME_COLOR_CHANGED_EVENT, setUIColors);
    if (typeof window.__ftRegisterCleanup === "function") {
        window.__ftRegisterCleanup(function () {
            try { cs.removeEventListener(CSInterface.THEME_COLOR_CHANGED_EVENT, setUIColors); } catch (e1) { }
        });
    } else {
        try {
            window.addEventListener("beforeunload", function () {
                try { cs.removeEventListener(CSInterface.THEME_COLOR_CHANGED_EVENT, setUIColors); } catch (e1) { }
            });
        } catch (e2) { }
    }
    setUIColors();
    // 暴露到全局，供 main.js 主题手动切换时调用
    window.setUIColors = setUIColors;

    //---------------------------
    function setUIColors() {
        // 如果用户手动设置了主题覆盖，跳过自动检测
        if (typeof g_themeOverride !== "undefined" && g_themeOverride !== "") {
            return;
        }

        var skinInfo = cs.getHostEnvironment().appSkinInfo;

        if (skinInfo) {
            //获取 PS 外观背景色
            var panelBgColor = toHex(skinInfo.panelBackgroundColor.color);

            //===设置界面背景色为 PS 外观设置
            var body = document.getElementsByTagName("body");
            body[0].style.backgroundColor = "#" + panelBgColor;


            function changeCSSfile(id, file) {
                var link = document.getElementById(id);
                if (!link) return;
                if (!file) {
                    // href="" 会被浏览器解析成当前页面地址，导致重复请求 index.html 当 CSS
                    link.removeAttribute("href");
                    link.disabled = true;
                    return;
                }
                link.disabled = false;
                link.href = file;
            }




            //===判断 PS 外观设置，由暗到亮 4 档级别，从最亮到最暗： light1、2，dark1、2
            panelBgColor = "0x" + panelBgColor

            // 标记当前是 PS 深色界面：设置页里的分段开关、提示文字要跟着换对比度。
            // 用 body 上的类而不是只依赖挂的哪套皮肤（dark1 / dark2），
            // 万一皮肤文件没换过来，文字也不会变成深色底上看不清的深灰。
            if (document.body) {
                document.body.classList.toggle("ps-dark", !(panelBgColor > DARK_LIGHT_SWITCH_COLOR));
            }

            if (panelBgColor > DARK_LIGHT_SWITCH_COLOR) {
                if (panelBgColor > LIGHT1_2_SWITCH_COLOR) {
                    //light1
                    changeCSSfile("css_topcoat", "css/topcoat-desktop-light.css");
                    changeCSSfile("css_dark", "");
                }
                else {
                    //light2
                    changeCSSfile("css_topcoat", "css/topcoat-desktop-light.css");
                    changeCSSfile("css_dark", "css/light2.css");
                }
            }
            else {
                if (panelBgColor > DARK1_2_SWITCH_COLOR) {
                    //dark1
                    changeCSSfile("css_topcoat", "css/topcoat-desktop-dark.css");
                    changeCSSfile("css_dark", "css/dark1.css");
                }
                else {
                    //dark2
                    changeCSSfile("css_topcoat", "css/topcoat-desktop-dark.css");
                    changeCSSfile("css_dark", "css/dark2.css");
                }
            }
        }


    }


    //把 color 对象转换为 16进制字符串
    function toHex(color, prefix, delta) {
        function computeValue(value, delta) {
            value = Math.floor(value);
            var computedValue = !isNaN(delta) ? value + delta : value;
            if (computedValue < 0) {
                computedValue = 0;
            }
            else if (computedValue > 255) {
                computedValue = 255;
            }

            computedValue = computedValue.toString(16);
            return computedValue.length == 1 ? "0" + computedValue : computedValue;
        }

        var hex = "";
        if (color) {
            hex = computeValue(color.red, delta) + computeValue(color.green, delta) + computeValue(color.blue, delta);
        }


        return hex;
    }





})()


