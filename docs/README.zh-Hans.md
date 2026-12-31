<p align="center"><a href="../README.md">繁體中文</a> · <b>简体中文</b> · <a href="README.en.md">English</a> · <a href="README.ja.md">日本語</a></p>

<p align="center"><img src="logo.svg" width="112" alt=""></p>
<h1 align="center">JRYDesk</h1>
<p align="center">用手机或另一台电脑操作你的 Windows。</p>
<p align="center"><a href="https://desk.jrytw.com/zh-Hans/"><b>官方网站</b></a> · <a href="https://github.com/JRYTW/JRYDesk/releases/latest"><b>下载</b></a> · <a href="ERROR_CODES.md">错误代码</a> · <a href="../SECURITY.md">安全</a> · <a href="https://github.com/JRYTW/JRYDesk/issues">反馈问题</a></p>

<p align="center">
  <a href="https://github.com/JRYTW/JRYDesk/releases/latest"><img alt="Windows 10 | 11" src="https://img.shields.io/badge/Windows-10_|_11-ff4b1f?style=flat-square&labelColor=111111&logoColor=white"></a>
  <a href="https://github.com/JRYTW/JRYDesk/releases/latest"><img alt="Android 7.1+" src="https://img.shields.io/badge/Android-7.1%2B-ff4b1f?style=flat-square&labelColor=111111&logo=android&logoColor=white"></a>
  <a href="https://github.com/JRYTW/JRYDesk/releases/latest"><img alt="iOS 16+" src="https://img.shields.io/badge/iOS-16%2B-ff4b1f?style=flat-square&labelColor=111111&logo=apple&logoColor=white"></a>
  <a href="../LICENSE"><img alt="license GPL-3.0" src="https://img.shields.io/badge/license-GPL--3.0-ff4b1f?style=flat-square&labelColor=111111&logo=gnu&logoColor=white"></a>
  <a href="../SECURITY.md"><img alt="WebRTC end-to-end encrypted" src="https://img.shields.io/badge/WebRTC-end--to--end_encrypted-ff4b1f?style=flat-square&labelColor=111111&logo=webrtc&logoColor=white"></a>
  <br>
  <a href="https://github.com/JRYTW/JRYDesk/actions/workflows/test.yml"><img alt="Tests" src="https://img.shields.io/github/actions/workflow/status/JRYTW/JRYDesk/test.yml?branch=main&style=flat-square&label=tests&labelColor=111111"></a>
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-111111?style=flat-square&logo=typescript&logoColor=white">
  <img alt="Electron" src="https://img.shields.io/badge/Electron-111111?style=flat-square&logo=electron&logoColor=white">
  <img alt="React" src="https://img.shields.io/badge/React-111111?style=flat-square&logo=react&logoColor=white">
  <img alt="Swift" src="https://img.shields.io/badge/Swift-111111?style=flat-square&logo=swift&logoColor=white">
  <img alt="Kotlin" src="https://img.shields.io/badge/Kotlin-111111?style=flat-square&logo=kotlin&logoColor=white">
</p>

![在电脑和手机上使用 JRYDesk](screenshot.jpg)

- 触控板或直接触控，两种操作方式
- 传文件与整个文件夹，断线后继续
- 剪贴板互通：文字、图片、文件
- 多屏幕、远程打印、网络唤醒、TCP 隧道
- 遥控 Android 手机、电视与投影仪，把手机画面投影到电脑（iPhone 用 AirPlay）
- 虚拟按键：在手机上玩电脑游戏
- 聊天、白板、录制，最多五人同时连接
- 画面、按键与文件都在两台设备之间加密

## 下载

| 设备 | 文件 | |
|---|---|---|
| Windows 10、11 | [JRYDesk-Setup.exe](https://github.com/JRYTW/JRYDesk/releases/latest/download/JRYDesk-Setup.exe) | 也有[便携版](https://github.com/JRYTW/JRYDesk/releases/latest/download/JRYDesk-Portable.exe) |
| Android 7.1 以上 | [JRYDesk.apk](https://github.com/JRYTW/JRYDesk/releases/latest/download/JRYDesk.apk) | 要允许安装未知应用 |
| Android TV、投影仪 | [JRYDesk-TV.apk](https://github.com/JRYTW/JRYDesk/releases/latest/download/JRYDesk-TV.apk) | Android 7.1 以上，32 与 64 位；可以用遥控器操作，开机后自动待命 |
| iPhone、iPad | [添加到主屏幕](https://desk.jrytw.com/zh-Hans/download.html#ios) | 也有 [IPA](https://github.com/JRYTW/JRYDesk/releases/latest/download/JRYDesk.ipa)，用 AltStore 或 Sideloadly 侧载 |

安装包没有代码签名，Windows 第一次运行时可能会出现 SmartScreen 警告。

## 开始使用

1. 在电脑上安装并打开 JRYDesk，用 Google 账户登录。
2. 用手机 App 扫描电脑上的二维码。
3. 另一台 Windows：输入对方的 ID，按“连接”。

在同一个网络里，两台设备会直接连接；在外面会自动改走互联网。免费版一次连接 10 分钟，可以马上重新连接。

## 从源代码构建

需要 Windows 和 Node.js 22 以上。编译原生组件另外需要 Visual Studio Build Tools。

```powershell
npm install
npm start       # 构建并启动
npm test
npm run dist    # 安装包
```

Android 在 `android/`，用 Android Studio 打开。iOS 在 `ios/`，用 XcodeGen 生成项目后以 Xcode 构建。

## 授权

[GPL-3.0](../LICENSE)

AirPlay 的部分使用 [UxPlay](https://github.com/FDH2/UxPlay) 的 PlayFair 与 [FFmpeg](https://ffmpeg.org)。
