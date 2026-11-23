# ProjectInvest (phone) release build: R8 only leaves out code nothing uses, to make the app smaller. Nothing is
# renamed or rewritten (-dontobfuscate, -dontoptimize), and every package that is reached by name at run time is
# kept whole: the app itself, Capacitor and its plugins (found through annotations), the web page's bridge
# (@JavascriptInterface), and the background-runner engine (called from its native library through JNI).
-dontobfuscate
-dontoptimize
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod,Exceptions,SourceFile,LineNumberTable,RuntimeVisible*Annotations,AnnotationDefault
-keep class com.projectinvest.app.** { *; }
-keep class com.getcapacitor.** { *; }
-keep class com.capacitorjs.** { *; }
-keep class io.ionic.** { *; }
-keep class com.aparajita.** { *; }
-keep class org.apache.cordova.** { *; }
-keep class kotlin.Metadata { *; }
-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }
-keepclasseswithmembernames,includedescriptorclasses class * { native <methods>; }
