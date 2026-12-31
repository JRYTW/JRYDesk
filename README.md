<p align="center"><b>繁體中文</b> · <a href="docs/README.zh-Hans.md">简体中文</a> · <a href="docs/README.en.md">English</a> · <a href="docs/README.ja.md">日本語</a></p>

<p align="center"><img src="docs/logo.svg" width="112" alt=""></p>
<h1 align="center">JRYDesk</h1>
<p align="center">用手機或另一台電腦操作你的 Windows。</p>
<p align="center"><a href="https://desk.jrytw.com/"><b>官方網站</b></a> · <a href="https://github.com/JRYTW/JRYDesk/releases/latest"><b>下載</b></a> · <a href="docs/ERROR_CODES.md">錯誤代碼</a> · <a href="SECURITY.md">安全</a> · <a href="https://github.com/JRYTW/JRYDesk/issues">回報問題</a></p>

<p align="center">
  <a href="https://github.com/JRYTW/JRYDesk/releases/latest"><img alt="Windows 10 | 11" src="https://img.shields.io/badge/Windows-10_|_11-ff4b1f?style=flat-square&labelColor=111111&logoColor=white"></a>
  <a href="https://github.com/JRYTW/JRYDesk/releases/latest"><img alt="Android 7.1+" src="https://img.shields.io/badge/Android-7.1%2B-ff4b1f?style=flat-square&labelColor=111111&logo=android&logoColor=white"></a>
  <a href="https://github.com/JRYTW/JRYDesk/releases/latest"><img alt="iOS 16+" src="https://img.shields.io/badge/iOS-16%2B-ff4b1f?style=flat-square&labelColor=111111&logo=apple&logoColor=white"></a>
  <a href="LICENSE"><img alt="license GPL-3.0" src="https://img.shields.io/badge/license-GPL--3.0-ff4b1f?style=flat-square&labelColor=111111&logo=gnu&logoColor=white"></a>
  <a href="SECURITY.md"><img alt="WebRTC end-to-end encrypted" src="https://img.shields.io/badge/WebRTC-end--to--end_encrypted-ff4b1f?style=flat-square&labelColor=111111&logo=webrtc&logoColor=white"></a>
  <br>
  <a href="https://github.com/JRYTW/JRYDesk/actions/workflows/test.yml"><img alt="Tests" src="https://img.shields.io/github/actions/workflow/status/JRYTW/JRYDesk/test.yml?branch=main&style=flat-square&label=tests&labelColor=111111"></a>
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-111111?style=flat-square&logo=typescript&logoColor=white">
  <img alt="Electron" src="https://img.shields.io/badge/Electron-111111?style=flat-square&logo=electron&logoColor=white">
  <img alt="React" src="https://img.shields.io/badge/React-111111?style=flat-square&logo=react&logoColor=white">
  <img alt="Swift" src="https://img.shields.io/badge/Swift-111111?style=flat-square&logo=swift&logoColor=white">
  <img alt="Kotlin" src="https://img.shields.io/badge/Kotlin-111111?style=flat-square&logo=kotlin&logoColor=white">
</p>

![在電腦和手機上使用 JRYDesk](docs/screenshot.jpg)

- 觸控板或直接觸控，兩種操作方式
- 傳檔案與整個資料夾，斷線後繼續
- 剪貼簿互通：文字、圖片、檔案
- 多螢幕、遠端列印、網路喚醒、TCP 通道
- 遙控 Android 手機、電視與投影機，把手機畫面投影到電腦（iPhone 用 AirPlay）
- 虛擬按鍵：在手機上玩電腦遊戲
- 聊天、白板、錄影，最多五人同時連線
- 畫面、按鍵與檔案都在兩台裝置之間加密

## 下載

| 裝置 | 檔案 | |
|---|---|---|
| Windows 10、11 | [JRYDesk-Setup.exe](https://github.com/JRYTW/JRYDesk/releases/latest/download/JRYDesk-Setup.exe) | 也有[免安裝版](https://github.com/JRYTW/JRYDesk/releases/latest/download/JRYDesk-Portable.exe) |
| Android 7.1 以上 | [JRYDesk.apk](https://github.com/JRYTW/JRYDesk/releases/latest/download/JRYDesk.apk) | 要允許安裝不明應用程式 |
| Android TV、投影機 | [JRYDesk-TV.apk](https://github.com/JRYTW/JRYDesk/releases/latest/download/JRYDesk-TV.apk) | Android 7.1 以上，32 與 64 位元；可以用遙控器操作，開機後自動待命 |
| iPhone、iPad | [加入主畫面](https://desk.jrytw.com/download.html#ios) | 也有 [IPA](https://github.com/JRYTW/JRYDesk/releases/latest/download/JRYDesk.ipa)，用 AltStore 或 Sideloadly 側載 |

安裝檔沒有程式碼簽章，Windows 第一次執行時可能會出現 SmartScreen 警告。

## 開始使用

1. 在電腦上安裝並開啟 JRYDesk，用 Google 帳戶登入。
2. 用手機 App 掃描電腦上的 QR code。
3. 另一台 Windows：輸入對方的 ID，按「連線」。

在同一個網路裡，兩台裝置會直接連線；在外面會自動改走網際網路。免費版一次連線 10 分鐘，可以馬上重新連線。

## 從原始碼建置

需要 Windows 和 Node.js 22 以上。編譯原生元件另外需要 Visual Studio Build Tools。

```powershell
npm install
npm start       # 建置並啟動
npm test
npm run dist    # 安裝檔
```

Android 在 `android/`，用 Android Studio 開啟。iOS 在 `ios/`，用 XcodeGen 產生專案後以 Xcode 建置。

## 授權

[GPL-3.0](LICENSE)

AirPlay 的部分使用 [UxPlay](https://github.com/FDH2/UxPlay) 的 PlayFair 與 [FFmpeg](https://ffmpeg.org)。
