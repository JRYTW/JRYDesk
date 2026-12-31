<p align="center"><a href="../README.md">繁體中文</a> · <a href="README.zh-Hans.md">简体中文</a> · <b>English</b> · <a href="README.ja.md">日本語</a></p>

<p align="center"><img src="logo.svg" width="112" alt=""></p>
<h1 align="center">JRYDesk</h1>
<p align="center">Control your Windows PC from your phone or another computer.</p>
<p align="center"><a href="https://desk.jrytw.com/en/"><b>Website</b></a> · <a href="https://github.com/JRYTW/JRYDesk/releases/latest"><b>Download</b></a> · <a href="ERROR_CODES.md">Error codes</a> · <a href="../SECURITY.md">Security</a> · <a href="https://github.com/JRYTW/JRYDesk/issues">Report a problem</a></p>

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

![JRYDesk on a computer and on a phone](screenshot.jpg)

- Trackpad or direct touch, whichever you prefer
- Files and whole folders, resumed after a dropped connection
- Shared clipboard: text, pictures, files
- Several displays, remote printing, Wake-on-LAN, TCP tunnels
- Control an Android phone, TV or projector, or cast a phone to the computer (iPhone with AirPlay)
- On-screen keys, to play PC games on a phone
- Chat, whiteboard, recording, up to five people at once
- Screen, keys and files are encrypted between the two devices

## Download

| Device | File | |
|---|---|---|
| Windows 10, 11 | [JRYDesk-Setup.exe](https://github.com/JRYTW/JRYDesk/releases/latest/download/JRYDesk-Setup.exe) | There is also a [portable version](https://github.com/JRYTW/JRYDesk/releases/latest/download/JRYDesk-Portable.exe) |
| Android 7.1 or later | [JRYDesk.apk](https://github.com/JRYTW/JRYDesk/releases/latest/download/JRYDesk.apk) | Allow installing unknown apps |
| Android TV, projectors | [JRYDesk-TV.apk](https://github.com/JRYTW/JRYDesk/releases/latest/download/JRYDesk-TV.apk) | Android 7.1 or later, 32 and 64 bit; works with the remote control, stands by after every start |
| iPhone, iPad | [Add to Home Screen](https://desk.jrytw.com/en/download.html#ios) | Or the [IPA](https://github.com/JRYTW/JRYDesk/releases/latest/download/JRYDesk.ipa), sideloaded with AltStore or Sideloadly |

The installers are not code-signed, so Windows may show a SmartScreen warning the first time.

## Getting started

1. Install and open JRYDesk on your computer, then sign in with a Google account.
2. Scan the QR code on the computer with the phone app.
3. From another Windows PC: type its ID and press Connect.

On the same network the devices connect directly. Elsewhere they switch to the internet by themselves. On the free plan a connection lasts 10 minutes, and you can reconnect right away.

## Build from source

You need Windows and Node.js 22 or later, plus Visual Studio Build Tools for the native parts.

```powershell
npm install
npm start       # build and start
npm test
npm run dist    # installers
```

Android is in `android/`: open it with Android Studio. iOS is in `ios/`: generate the project with XcodeGen and build it with Xcode.

## License

[GPL-3.0](../LICENSE)

AirPlay uses PlayFair from [UxPlay](https://github.com/FDH2/UxPlay), and [FFmpeg](https://ffmpeg.org).
