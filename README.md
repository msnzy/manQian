# 漫嵌（ManQian）

<table align="center">
<tr align="center">
<td><a href="https://github.com/msnzy/manQian/blob/main/Github功能视频/定位字体功能.mp4">定位字体</a></td>
<td>|</td>
<td><a href="https://github.com/msnzy/manQian/blob/main/Github功能视频/字体检测功能.mp4">字体检测</a></td>
<td>|</td>
<td><a href="https://github.com/msnzy/manQian/blob/main/Github功能视频/查看当前字体功能.mp4">查看当前字体</a></td>
<td>|</td>
<td><a href="https://github.com/msnzy/manQian/blob/main/Github功能视频/隐藏筛选栏功能.mp4">隐藏筛选栏</a></td>
<td>|</td>
<td><a href="https://github.com/msnzy/manQian/blob/main/Github功能视频/搜索字体功能.mp4">搜索字体</a></td>
<td>|</td>
<td><a href="https://github.com/msnzy/manQian/blob/main/Github功能视频/ocr识别功能.mp4">OCR 识别</a></td>
<td>|</td>
<td><a href="https://github.com/msnzy/manQian/blob/main/Github功能视频/修补图像功能.mp4">修补图像</a></td>
<td>|</td>
<td><a href="https://github.com/msnzy/manQian/blob/main/Github功能视频/设置功能.mp4">设置功能</a></td>
<td>|</td>
<td><a href="https://github.com/msnzy/manQian/blob/main/Github功能视频/下拉框功能.mp4">下拉框功能</a></td>
</tr>
<tr>
<td colspan="17" align="center">

<video src="https://github.com/user-attachments/assets/9a955a97-2269-4808-8a50-a075987e7b23" controls autoplay muted loop playsinline width="720"></video>

</td>
</tr>
</table>

整个插件 **完全离线运行**，推理模型与 Python 运行时随完整包分发，运行时不联网。

# 一、解压
- ManQian-app-1.0.7z           代码逻辑
- ManQian-base-1.0.7z.001      模型包
- ManQian-base-1.0.7z.002      模型包

1. 全部下载下来、同一个文件夹内解压缩 会生成「漫嵌」文件夹
2. 后续更新只需下载 ManQian-app-1.0.7z 解压缩

# 二、安装
1. 把「漫嵌」文件夹复制到 %APPDATA%\Adobe\CEP\extensions
2. 双击「漫嵌签名.reg」导入
3. 重启 Photoshop → 窗口 → 扩展→ 漫嵌。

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
