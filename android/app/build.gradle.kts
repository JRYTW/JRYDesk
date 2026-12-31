import groovy.json.JsonSlurper
import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

/** Server and public update key are fixed at build time, as in the other apps. The environment wins over the file. */
val shared = JsonSlurper().parseText(providers.fileContents(rootProject.layout.projectDirectory.file("../jrydesk.config.json")).asText.get()) as Map<*, *>

fun setting(env: String, key: String): String {
    val value = providers.environmentVariable(env).orNull?.trim() ?: (shared[key] as? String).orEmpty().trim()
    require(value.none { it == '"' || it == '\\' || it.isISOControl() }) { "$key in jrydesk.config.json has characters that do not belong there" }
    return "\"$value\""
}

/** The release key: from the environment on a build server, otherwise from the folder of the developer. Without one, the debug key signs. */
val signing = Properties().apply {
    val env = mapOf(
        "storeFile" to "JRYDESK_KEYSTORE", "storePassword" to "JRYDESK_KEYSTORE_PASSWORD",
        "keyAlias" to "JRYDESK_KEY_ALIAS", "keyPassword" to "JRYDESK_KEY_PASSWORD",
    ).mapValues { providers.environmentVariable(it.value).orNull.orEmpty() }
    val folder = rootDir.resolve("../scripts/keys.json").takeIf { it.isFile }?.let { Regex("\"folder\": \"(.+?)\"").find(it.readText())?.groupValues?.get(1) }
    val file = File(providers.systemProperty("user.home").get(), "${folder ?: ".jrydesk"}/android.properties")
    when {
        env.values.all { it.isNotEmpty() } -> putAll(env)
        file.isFile -> file.inputStream().use(::load)
    }
}

/** The APK for televisions and projectors. */
val tv = providers.gradleProperty("jrydesk.tv").isPresent

android {
    namespace = "app.jrydesk.android"
    compileSdk {
        version = release(36) { minorApiLevel = 1 }
    }
    buildToolsVersion = "36.1.0"

    defaultConfig {
        applicationId = "app.jrydesk.android"
        minSdk = 25
        targetSdk = 36
        versionCode = providers.gradleProperty("jrydesk.build").orNull?.toInt() ?: 1
        // Another one is only given to try out an update.
        versionName = providers.gradleProperty("jrydesk.version").orNull ?: "6.0.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "SERVER_URL", setting("JRYDESK_SERVER_URL", "serverUrl"))
        buildConfigField("String", "FORMER_URL", setting("JRYDESK_FORMER_URL", "formerUrl"))
        buildConfigField("String", "UPDATE_KEY", setting("JRYDESK_UPDATE_KEY", "updateKey"))
        buildConfigField("String", "UPDATES_FOLDER", setting("JRYDESK_UPDATES_FOLDER", "updatesFolder"))
        buildConfigField("boolean", "TV", "$tv")
        // Many televisions and projectors run 32-bit, even on a 64-bit chip; phones of today do not. x86_64 is for the emulator, and that
        // of a television needs one more. The library is large, so nobody gets what he cannot use.
        ndk { abiFilters += (if (tv) listOf("armeabi-v7a", "arm64-v8a") else listOf("arm64-v8a", "x86_64")) + listOfNotNull(providers.gradleProperty("jrydesk.abi").orNull) }
    }

    androidResources { localeFilters += listOf("zh-rTW", "zh-rCN", "en", "ja") }

    signingConfigs {
        if (signing.isNotEmpty()) create("release") {
            storeFile = file(signing.getProperty("storeFile"))
            storePassword = signing.getProperty("storePassword")
            keyAlias = signing.getProperty("keyAlias")
            keyPassword = signing.getProperty("keyPassword")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }

    splits {
        abi {
            isEnable = providers.gradleProperty("jrydesk.split").isPresent
            reset()
            include("arm64-v8a", "x86_64")
            isUniversalApk = true
        }
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    packaging {
        resources.excludes += listOf("META-INF/*.version", "META-INF/{AL2.0,LGPL2.1}", "DebugProbesKt.bin", "kotlin/**", "**/*.kotlin_builtins", "okhttp3/internal/publicsuffix/NOTICE")
    }
    lint {
        abortOnError = true
        textReport = true
        warningsAsErrors = true
        // The newest versions need a platform that is not installed here.
        disable += listOf("GradleDependency", "NewerVersionAvailable", "AndroidGradlePluginVersion", "OldTargetApi")
    }
}

/** The dictionaries of all apps, as they are at the time of the build. */
abstract class CopyWords : DefaultTask() {
    @get:InputFiles @get:PathSensitive(PathSensitivity.NAME_ONLY) abstract val from: ConfigurableFileCollection
    @get:OutputDirectory abstract val into: DirectoryProperty
    @get:Inject abstract val files: FileSystemOperations

    @TaskAction
    fun copy() {
        files.sync {
            from(this@CopyWords.from)
            into(this@CopyWords.into.dir("i18n"))
        }
    }
}

val copyWords = tasks.register<CopyWords>("copyWords") {
    val folder = rootProject.layout.projectDirectory.dir("../packages/i18n/src")
    from.from(listOf("en", "zh-Hans", "ja").map { folder.file("$it.json") })
}
androidComponents { onVariants { it.sources.assets?.addGeneratedSourceDirectory(copyWords, CopyWords::into) } }

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
        allWarningsAsErrors = true
    }
}

dependencies {
    implementation(project(":core"))
    implementation(libs.coroutines.android)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.foundation)
    implementation(libs.compose.material3)
    implementation(libs.activity.compose)
    implementation(libs.camera.camera2)
    implementation(libs.camera.lifecycle)
    implementation(libs.camera.view)
    implementation(libs.okhttp)
    implementation(libs.webrtc)
    implementation(libs.zxing)

    androidTestImplementation(platform(libs.compose.bom))
    androidTestImplementation(libs.test.runner)
    androidTestImplementation(libs.test.junit)
    androidTestImplementation(libs.test.uiautomator)
    androidTestImplementation(libs.compose.test)
    debugImplementation(libs.compose.test.manifest)
}
