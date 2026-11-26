package com.projectinvest.app;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * In-app updates: downloads a new version's APK from the app's GitHub Releases and hands it to Android's own
 * installer, so the user never downloads anything by hand. Android always asks the user to confirm an install (and,
 * the first time, to allow this app to install updates); the new version must be signed with the same key, or
 * Android refuses it. Nothing is installed silently.
 */
@CapacitorPlugin(name = "AppUpdate")
public class AppUpdatePlugin extends Plugin {

    /** May this app open Android's installer? (Android 8+: "Install unknown apps" for this app.) */
    @PluginMethod
    public void canInstall(PluginCall call) {
        JSObject r = new JSObject();
        r.put("allowed", Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getContext().getPackageManager().canRequestPackageInstalls());
        call.resolve(r);
    }

    /** Opens the phone's setting that lets this app install updates. */
    @PluginMethod
    public void openInstallSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        }
        call.resolve();
    }

    /**
     * Downloads { url } (with { token } for a private repository: GitHub's asset API answers with a redirect to a
     * signed address, which must be asked without the token) and opens the installer. Sends "progress" events.
     */
    @PluginMethod
    public void install(PluginCall call) {
        String url = call.getString("url");
        String token = call.getString("token", "");
        if (url == null || !startsOk(url)) { call.reject("No download address"); return; }
        new Thread(() -> {
            try {
                File dir = new File(getContext().getCacheDir(), "updates");
                if (!dir.exists() && !dir.mkdirs()) throw new Exception("No room for the download");
                File apk = new File(dir, "ProjectInvest-update.apk");
                download(url, token, apk);
                PackageManager pm = getContext().getPackageManager();
                PackageInfo got = pm.getPackageArchiveInfo(apk.getPath(), 0);
                if (got == null || !getContext().getPackageName().equals(got.packageName)) {
                    apk.delete();
                    throw new Exception("The download is not a ProjectInvest app");
                }
                if (!sameSigner(pm, apk)) {
                    apk.delete();
                    throw new Exception("The download is not signed like this app, so it was not installed");
                }
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(uri, "application/vnd.android.package-archive");
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "The update did not download");
            }
        }).start();
    }

    /** The first address: GitHub's asset API or its release download page, over https. */
    static boolean startsOk(String url) {
        String h = host(url);
        return h != null && (h.equals("api.github.com") || h.equals("github.com"));
    }

    /** Where GitHub may send the download (its own hosts and its file storage), over https only. */
    static boolean hopOk(String url) {
        String h = host(url);
        return h != null && (h.equals("api.github.com") || h.equals("github.com") || h.endsWith(".githubusercontent.com"));
    }

    /** The host of an https address (lower case), or null for anything else (http, a user name, no host). */
    static String host(String url) {
        try {
            URL u = new URL(url);
            if (!"https".equalsIgnoreCase(u.getProtocol()) || u.getUserInfo() != null || u.getHost() == null) return null;
            return u.getHost().toLowerCase(Locale.ROOT);
        } catch (Exception e) { return null; }
    }

    /**
     * Is the download signed with this app's own key? Android refuses an update signed otherwise anyway; this says so
     * before its installer opens. If the phone cannot read the download's signature, Android's own check decides.
     */
    @SuppressWarnings("deprecation")
    private boolean sameSigner(PackageManager pm, File apk) {
        try {
            String me = getContext().getPackageName();
            Signature[] mine, theirs;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                PackageInfo a = pm.getPackageInfo(me, PackageManager.GET_SIGNING_CERTIFICATES);
                PackageInfo b = pm.getPackageArchiveInfo(apk.getPath(), PackageManager.GET_SIGNING_CERTIFICATES);
                if (a.signingInfo == null || b == null || b.signingInfo == null) return true;
                mine = a.signingInfo.getApkContentsSigners();
                theirs = b.signingInfo.getApkContentsSigners();
            } else {
                PackageInfo a = pm.getPackageInfo(me, PackageManager.GET_SIGNATURES);
                PackageInfo b = pm.getPackageArchiveInfo(apk.getPath(), PackageManager.GET_SIGNATURES);
                if (b == null) return true;
                mine = a.signatures;
                theirs = b.signatures;
            }
            if (mine == null || theirs == null || mine.length == 0 || theirs.length == 0) return true;
            Set<Signature> x = new HashSet<>(Arrays.asList(mine)), y = new HashSet<>(Arrays.asList(theirs));
            return x.equals(y);
        } catch (Exception e) {
            return true;
        }
    }

    private void download(String url, String token, File to) throws Exception {
        String next = url;
        // the token goes only to GitHub's API, never to a download address it redirects to
        boolean auth = token != null && !token.isEmpty() && "api.github.com".equals(host(url));
        for (int hop = 0; hop < 5; hop++) {
            if (!hopOk(next)) throw new Exception("The download address is not GitHub's");
            HttpURLConnection c = (HttpURLConnection) new URL(next).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(20000);
            c.setReadTimeout(60000);
            c.setRequestProperty("Accept", "application/octet-stream");
            c.setRequestProperty("User-Agent", "ProjectInvest-phone (app update)");
            if (auth) c.setRequestProperty("Authorization", "Bearer " + token);
            int code = c.getResponseCode();
            if (code >= 300 && code < 400) {
                String loc = c.getHeaderField("Location");
                c.disconnect();
                if (loc == null) throw new Exception("GitHub sent no download address");
                next = new URL(new URL(next), loc).toString();    // a relative address is read against the last one
                auth = false;                               // the signed address must not get the token
                continue;
            }
            if (code != 200) { c.disconnect(); throw new Exception("GitHub answered HTTP " + code + (code == 404 || code == 401 ? ": check the token" : "")); }
            long total = c.getContentLengthLong(), done = 0, last = 0;
            try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(to)) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                    done += n;
                    if (done - last > 512 * 1024 || done == total) {
                        last = done;
                        JSObject p = new JSObject();
                        p.put("done", done);
                        p.put("total", total);
                        notifyListeners("progress", p);
                    }
                }
            } finally { c.disconnect(); }
            return;
        }
        throw new Exception("Too many redirects");
    }
}
