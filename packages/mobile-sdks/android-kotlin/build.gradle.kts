plugins {
    id("com.android.library") version "8.5.0"
    kotlin("android") version "2.0.0"
}

android {
    namespace = "com.fmgmake.sdk"
    compileSdk = 35
    defaultConfig {
        minSdk = 26
    }
}

dependencies {
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")
}
