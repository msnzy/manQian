# 漫嵌（ManQian）

<table align="center">
<tr align="center">
<td><a href="https://github.com/user-attachments/assets/730e546c-e3cf-4358-930f-eb8985bda9be">定位字体</a></td>
<td>|</td>
<td><a href="https://github.com/user-attachments/assets/78bc6d64-9034-40f2-9728-87ea967f2144">字体检测</a></td>
<td>|</td>
<td><a href="https://github.com/user-attachments/assets/f85522f8-28ab-40d8-a0c5-1506313c41e7">查看当前字体</a></td>
<td>|</td>
<td><a href="https://github.com/user-attachments/assets/365fbc89-fa5e-4dbe-bc1f-dfe9a4c2b630">隐藏筛选栏</a></td>
<td>|</td>
<td><a href="https://github.com/user-attachments/assets/997bec61-bc30-4e2c-b4f1-af4563ea5082">搜索字体</a></td>
<td>|</td>
<td><a href="https://github.com/user-attachments/assets/e1a1f748-f1a9-4b6e-a9eb-4fbcd59c41df">OCR 识别</a></td>
<td>|</td>
<td><a href="https://github.com/user-attachments/assets/3a31b674-b623-449e-a3d0-026c31279e4c">修补图像</a></td>
<td>|</td>
<td><a href="https://github.com/user-attachments/assets/87d94a1f-5024-41a3-857b-8a750d25eafc">设置功能</a></td>
<td>|</td>
<td><a href="https://github.com/user-attachments/assets/2293b8de-1829-4fdc-b10d-4f1e907c6953">下拉框功能</a></td>
</tr>
<tr>
<td colspan="17" align="center">

<video src="https://github.com/user-attachments/assets/3a31b674-b623-449e-a3d0-026c31279e4c" controls muted loop width="720"></video>

</td>
</tr>
</table>

整个插件 **完全离线运行**，推理模型与 Python 运行时随完整包分发，运行时不联网。

# 一、解压
ManQian-app-1.0.7z           代码逻辑
ManQian-base-1.0.7z.001      模型包
ManQian-base-1.0.7z.002      模型包

全部下载下来、同一个文件夹内解压缩 会生成「漫嵌」文件夹
后续更新只需下载 ManQian-app-1.0.7z 解压缩

# 二、安装
把「漫嵌」文件夹复制到 %APPDATA%\Adobe\CEP\extensions
双击「漫嵌签名.reg」导入
重启 Photoshop → 窗口 → 扩展→ 漫嵌。

# 三、删除
关闭 Photoshop，删除 %APPDATA%\Adobe\CEP\extensions\漫嵌 整个文件夹即可


## 目录结构

```
漫嵌/
├─ Extension/          程序（界面、JS、JSX、OCR/修补服务、运行时、模型）
├─ Fonts/              字体库（子文件夹 = 字体组）
├─ CSXS/manifest.xml   顶层 CEP 清单
├─ 使用说明.txt
└─ 漫嵌签名.reg
```

开发资料（架构文档、交接记录、测试脚本）在 `.dev/`。


## 第三方模型

- OCR：PP-OCRv6（PaddleOCR 系）
- 字体识别：YuzuMarker FontDetection
- 图像修补：Big-LaMa（anime-manga 微调版）
