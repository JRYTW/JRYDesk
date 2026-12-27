# The library brings no rules of its own. Its native half finds these classes, their methods and fields by name.
-keep class org.webrtc.** { *; }
-keep class org.jni_zero.** { *; }

# What went wrong stays readable; the names themselves are no secret.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
