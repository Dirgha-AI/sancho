# Sancho release shrinking rules (R8/ProGuard).
#
# Applied to the release build only (see `proguardFiles` in app/build.gradle,
# alongside the default proguard-android.txt). The capacitor-android library
# already ships consumer rules for its own plugin bridge
# (node_modules/@capacitor/android/capacitor/proguard-rules.pro, wired via
# consumerProguardFiles); the rules below mirror the parts Sancho depends on
# so they also live in this repo and cannot silently vanish if the upstream
# consumer rules change. Every rule states why it exists.
#
# Deliberately NOT used: any blanket `-keep class *` rule. All keeps are
# scoped to Sancho's own package, to Capacitor plugin classes, or to a
# specific member shape (native methods, enum accessors, and so on).

# Why: MainActivity is the manifest entry point (AndroidManifest.xml) and it
# registers SanchoAudioPlugin / SanchoAlarmPlugin / SanchoVaultPlugin via
# registerPlugin(...) before super.onCreate(). If R8 removed or renamed the
# class or its onCreate, the launcher activity and plugin registration break.
-keep class org.dirgha.sancho.MainActivity { public *; }

# Why: Capacitor instantiates Plugin subclasses and invokes their
# @PluginMethod / @PermissionCallback / @ActivityCallback methods by name via
# reflection (PluginHandle). Renaming or stripping those classes or members
# makes every JS -> native call fail at runtime even though the build passes.
-keep public class * extends com.getcapacitor.Plugin { *; }

# Why: the @CapacitorPlugin-annotated method set is the JS-facing surface;
# keep the annotated methods (and their names) that the bridge dispatches to,
# including private permission/activity callbacks found by annotation lookup.
-keep @com.getcapacitor.annotation.CapacitorPlugin public class * {
    @com.getcapacitor.PluginMethod public <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
}

# Why: Sancho's own classes are reached by framework/manifest reflection
# (the .SanchoRecordingService Service and the alarm/boot receivers, plus the
# three plugins above), so keep the whole app package un-obfuscated. This is
# intentionally limited to org.dirgha.sancho.** (a handful of app classes),
# not the entire application.
-keep class org.dirgha.sancho.** { *; }

# Why: the annotation types themselves are read at runtime via reflection.
# If stripped, R8 full mode can treat them as never instantiated and drop the
# annotation instance cached in PluginHandle (mirrors the upstream Capacitor
# consumer rule of the same name).
-keep @interface com.getcapacitor.annotation.** { *; }
-keep @interface com.getcapacitor.PluginMethod { *; }

# Why: callback methods are located by annotation reflection, including
# private callbacks on Plugin subclasses (e.g. SanchoAudioPlugin's private
# @PermissionCallback method), which a plain -keep of public members misses.
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.annotation.PermissionCallback <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
}

# Why: generic Signature is needed by reflection-based code that inspects
# type parameters (Capacitor bridge and Kotlin metadata on Sancho's plugins).
-keepattributes Signature

# Why: InnerClasses/EnclosingMethod let R8 and reflective callers correctly
# identify nested and anonymous classes (used by Kotlin/plugin internals).
-keepattributes InnerClasses,EnclosingMethod

# Why: runtime-visible annotations carry the @PluginMethod /
# @CapacitorPlugin metadata the bridge reads reflectively; stripping the
# attribute would silently unregister plugin methods.
-keepattributes RuntimeVisibleAnnotations

# Why: native methods are bound by JNI using the exact class and method
# name/signature; any rename or removal surfaces as UnsatisfiedLinkError.
-keepclasseswithmembernames class * {
    native <methods>;
}

# Why: enum values()/valueOf() are invoked reflectively and by name (value
# lookup during (de)serialisation and bridge argument handling); R8 must not
# strip or rename these synthetic accessors.
-keepclassmembers enum * {
    public static **[] values();
    public static ** valueOf(java.lang.String);
}

# Why: the Android framework looks up the Parcelable CREATOR field by name
# when unmarshalling; renaming it breaks parcel round-trips at runtime.
-keepclassmembers class * implements android.os.Parcelable {
    public static final android.os.Parcelable$Creator *;
}

# Why: serialVersionUID is matched by name during Java serialisation;
# stripping it changes the computed UID and breaks deserialisation.
-keepclassmembers class * implements java.io.Serializable {
    private static final long serialVersionUID;
}
