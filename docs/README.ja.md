<p align="center"><a href="../README.md">繁體中文</a> · <a href="README.zh-Hans.md">简体中文</a> · <a href="README.en.md">English</a> · <b>日本語</b></p>

<p align="center"><img src="logo.svg" width="112" alt=""></p>
<h1 align="center">JRYDesk</h1>
<p align="center">スマホや別のPCから Windows を操作。</p>
<p align="center"><a href="https://desk.jrytw.com/ja/"><b>公式サイト</b></a> · <a href="https://github.com/JRYTW/JRYDesk/releases/latest"><b>ダウンロード</b></a> · <a href="ERROR_CODES.md">エラーコード</a> · <a href="../SECURITY.md">セキュリティ</a> · <a href="https://github.com/JRYTW/JRYDesk/issues">問題を報告</a></p>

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

![PCとスマホで動く JRYDesk](screenshot.jpg)

- トラックパッドと直接タッチの2つの操作方法
- ファイルとフォルダーの転送。切れても続きから再開
- クリップボードの共有：文字、画像、ファイル
- 複数画面、リモート印刷、Wake on LAN、TCP トンネル
- Android スマホ・テレビ・プロジェクターの遠隔操作と、スマホ画面のPCへの投影（iPhone は AirPlay）
- 画面上のキーで、PCゲームをスマホからプレイ
- チャット、ホワイトボード、録画。同時に5人まで接続
- 画面、キー入力、ファイルは2台の間で暗号化

## ダウンロード

| 端末 | ファイル | |
|---|---|---|
| Windows 10、11 | [JRYDesk-Setup.exe](https://github.com/JRYTW/JRYDesk/releases/latest/download/JRYDesk-Setup.exe) | [ポータブル版](https://github.com/JRYTW/JRYDesk/releases/latest/download/JRYDesk-Portable.exe)もあります |
| Android 7.1 以降 | [JRYDesk.apk](https://github.com/JRYTW/JRYDesk/releases/latest/download/JRYDesk.apk) | 不明なアプリのインストールを許可してください |
| Android TV・プロジェクター | [JRYDesk-TV.apk](https://github.com/JRYTW/JRYDesk/releases/latest/download/JRYDesk-TV.apk) | Android 7.1 以降、32/64 ビット。リモコンで操作でき、起動後は自動で待機します |
| iPhone、iPad | [ホーム画面に追加](https://desk.jrytw.com/ja/download.html#ios) | [IPA](https://github.com/JRYTW/JRYDesk/releases/latest/download/JRYDesk.ipa) もあります。AltStore または Sideloadly でサイドロード |

インストーラーにはコード署名がないため、初回に SmartScreen の警告が出ることがあります。

## はじめかた

1. PCに JRYDesk を入れて開き、Google アカウントでサインインします。
2. スマホのアプリで、PCに表示された QR コードを読み取ります。
3. 別の Windows から：相手のIDを入力して「接続」を押します。

同じネットワーク内では直接つながり、外では自動的にインターネット経由になります。無料版の接続は1回10分で、すぐにつなぎ直せます。

## ソースからビルド

Windows と Node.js 22 以降が必要です。ネイティブ部分には Visual Studio Build Tools も必要です。

```powershell
npm install
npm start       # ビルドして起動
npm test
npm run dist    # インストーラー
```

Android は `android/` を Android Studio で開きます。iOS は `ios/` で XcodeGen を使ってプロジェクトを作り、Xcode でビルドします。

## ライセンス

[GPL-3.0](../LICENSE)

AirPlay には [UxPlay](https://github.com/FDH2/UxPlay) の PlayFair と [FFmpeg](https://ffmpeg.org) を使っています。
