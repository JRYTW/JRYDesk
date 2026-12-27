plugins {
    alias(libs.plugins.kotlin.jvm)
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
        allWarningsAsErrors = true
        // Newer methods of the JDK are missing on phones before Android 15, and crash there.
        freeCompilerArgs.add("-Xjdk-release=17")
    }
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

dependencies {
    api(libs.coroutines.core)
    testImplementation(libs.junit)
    testImplementation(libs.coroutines.test)
}

tasks.test {
    val repo = rootDir.parentFile
    val swift = repo.resolve("ios/JRYDeskCore/Tests/JRYDeskCoreTests/Fixtures")
    val shared = repo.resolve("packages/protocol/vectors")
    // The files are shared with Swift and TypeScript, so a change there has to run these tests again.
    inputs.dir(swift)
    inputs.dir(shared)
    systemProperty("jrydesk.swift", swift.path)
    systemProperty("jrydesk.vectors", shared.path)
    maxHeapSize = "1g"
}

kotlin.sourceSets.test {
    languageSettings.optIn("kotlinx.coroutines.ExperimentalCoroutinesApi")
}
