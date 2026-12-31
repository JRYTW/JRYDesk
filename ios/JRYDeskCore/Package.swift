// swift-tools-version: 5.9
import PackageDescription

// Apple platforms use CryptoKit and CommonCrypto; there swift-crypto is not even downloaded.
#if os(Windows) || os(Linux)
let packages: [Package.Dependency] = [.package(url: "https://github.com/apple/swift-crypto.git", from: "3.12.0")]
let crypto: [Target.Dependency] = [
  .product(name: "Crypto", package: "swift-crypto", condition: .when(platforms: [.windows, .linux])),
]
#else
let packages: [Package.Dependency] = []
let crypto: [Target.Dependency] = []
#endif

let package = Package(
  name: "JRYDeskCore",
  platforms: [.iOS(.v16), .macOS(.v13)],
  products: [.library(name: "JRYDeskCore", targets: ["JRYDeskCore"])],
  dependencies: packages,
  targets: [
    .target(name: "JRYDeskCore", dependencies: crypto),
    .testTarget(name: "JRYDeskCoreTests", dependencies: ["JRYDeskCore"], resources: [.copy("Fixtures")]),
  ],
  swiftLanguageVersions: [.v5]
)
