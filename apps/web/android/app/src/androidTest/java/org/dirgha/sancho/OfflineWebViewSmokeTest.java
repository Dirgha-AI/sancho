package org.dirgha.sancho;

import static org.junit.Assert.assertTrue;

import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Test;
import org.junit.runner.RunWith;

/**
 * Smoke test that the packaged Sancho web app renders from local assets.
 *
 * <p>Referencing workflow: {@code .github/workflows/android-emulator.yml} runs this class by
 * fully-qualified name after enabling airplane mode via adb, then screenshots the result. This
 * test itself does not toggle connectivity (that needs privileged shell/settings access and is
 * the harness's job); run under airplane mode it proves the local WebView load needs no network,
 * and run normally it proves the same local-asset load path.
 *
 * <p>Assertions are based on the real app hooks, inspected in this repo: {@code MainActivity}
 * extends Capacitor's {@code BridgeActivity} (bridge available via {@code getBridge()},
 * WebView via {@code getBridge().getWebView()}), the packaged {@code index.html} title is
 * "Sancho" with an initially empty {@code #root}, and the home route renders
 * {@code <main data-testid="patient-dashboard">} (apps/web/src/dashboard/PatientDashboard.tsx)
 * whose English copy includes "Offline-ready intake" / clinic wording.
 */
@RunWith(AndroidJUnit4.class)
public class OfflineWebViewSmokeTest {

    private static final long TIMEOUT_MS = 60_000L;
    private static final long POLL_MS = 250L;
    private static final long EVAL_TIMEOUT_MS = 5_000L;

    // Returned by the JS probe as: title \n rootChildCount \n dashboardPresent \n bodyText.
    private static final String PROBE_SCRIPT =
            "(function(){"
                    + "var d=document.querySelector('[data-testid=\"patient-dashboard\"]');"
                    + "var r=document.getElementById('root');"
                    + "var t=d?d.textContent:(document.body?document.body.textContent:'');"
                    + "return document.title+'\\n'+(r?r.childElementCount:0)+'\\n'+(d?'1':'0')+'\\n'"
                    + "+((t||'').slice(0,3000));"
                    + "})()";

    @Test
    public void loadsSanchoRootFromLocalAssets() throws Exception {
        String lastProbe = "<no probe yet>";
        String lastUrl = "<no url yet>";
        boolean loaded = false;

        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            AtomicReference<MainActivity> activityRef = new AtomicReference<>();
            AtomicReference<WebView> webViewRef = new AtomicReference<>();

            long deadlineNanos = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(TIMEOUT_MS);
            while (System.nanoTime() < deadlineNanos && !loaded) {
                // Refresh activity/WebView refs on the main thread. The bridge (and its
                // WebView) is created during MainActivity.onCreate, so poll until it exists
                // rather than assuming it is ready immediately after launch.
                scenario.onActivity(
                        activity -> {
                            activityRef.set(activity);
                            webViewRef.set(findWebView(activity));
                        });

                WebView webView = webViewRef.get();
                MainActivity activity = activityRef.get();
                if (webView != null && activity != null) {
                    lastUrl = String.valueOf(getUrlOnMainThread(webView));
                    String probe = evaluateOnMainThread(webView, PROBE_SCRIPT);
                    if (probe != null) {
                        lastProbe = probe;
                        loaded = isSanchoRootRendered(probe);
                    }
                }
                if (!loaded) {
                    Thread.sleep(POLL_MS);
                }
            }
        }

        assertTrue(
                "Sancho root did not render from local assets within "
                        + TIMEOUT_MS
                        + "ms (url="
                        + lastUrl
                        + ", lastProbe="
                        + truncate(lastProbe, 500)
                        + ")",
                loaded);
    }

    private static boolean isSanchoRootRendered(String probe) {
        // split with limit 4: body text itself may contain newlines.
        String[] lines = probe.split("\n", 4);
        if (lines.length < 4) {
            return false;
        }
        String title = lines[0].trim();
        int rootChildren = parseIntOrMinusOne(lines[1].trim());
        boolean dashboardPresent = "1".equals(lines[2].trim());
        String bodyText = lines[3].toLowerCase(Locale.ROOT);

        boolean hasMarker =
                bodyText.contains("sancho")
                        || bodyText.contains("intake")
                        || bodyText.contains("clinic")
                        || bodyText.contains("साँचो")
                        || bodyText.contains("क्लिनिक")
                        || bodyText.contains("जाँच");

        return title.toLowerCase(Locale.ROOT).contains("sancho")
                && rootChildren > 0
                && dashboardPresent
                && hasMarker;
    }

    /** Reads WebView.getUrl() on the UI thread; WebView methods are single-threaded. */
    private static String getUrlOnMainThread(WebView webView) {
        AtomicReference<String> url = new AtomicReference<>();
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> url.set(webView.getUrl()));
        return url.get();
    }

    /**
     * Evaluates JavaScript on the UI thread and waits (bounded) for the WebView callback.
     * Returns the JSON-decoded string result, or {@code null} on timeout/error so the caller
     * can keep polling instead of hanging.
     */
    private static String evaluateOnMainThread(WebView webView, String script)
            throws InterruptedException {
        CountDownLatch latch = new CountDownLatch(1);
        AtomicReference<String> result = new AtomicReference<>();
        InstrumentationRegistry.getInstrumentation()
                .runOnMainSync(
                        () ->
                                webView.evaluateJavascript(
                                        script,
                                        value -> {
                                            result.set(decodeJsonString(value));
                                            latch.countDown();
                                        }));
        if (!latch.await(EVAL_TIMEOUT_MS, TimeUnit.MILLISECONDS)) {
            return null;
        }
        return result.get();
    }

    /** Primary: Capacitor bridge WebView. Fallback: first WebView in the view hierarchy. */
    private static WebView findWebView(MainActivity activity) {
        if (activity.getBridge() != null && activity.getBridge().getWebView() != null) {
            return activity.getBridge().getWebView();
        }
        View decor = activity.getWindow() != null ? activity.getWindow().getDecorView() : null;
        return findWebViewIn(decor);
    }

    private static WebView findWebViewIn(View view) {
        if (view == null) {
            return null;
        }
        if (view instanceof WebView) {
            return (WebView) view;
        }
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++) {
                WebView found = findWebViewIn(group.getChildAt(i));
                if (found != null) {
                    return found;
                }
            }
        }
        return null;
    }

    /** Minimal JSON string decoding for evaluateJavascript results (quotes, \\n, \\uXXXX, ...). */
    private static String decodeJsonString(String value) {
        if (value == null || "null".equals(value)) {
            return null;
        }
        String s = value.trim();
        if (s.length() >= 2 && s.charAt(0) == '"' && s.charAt(s.length() - 1) == '"') {
            s = s.substring(1, s.length() - 1);
        }
        StringBuilder out = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c != '\\' || i + 1 >= s.length()) {
                out.append(c);
                continue;
            }
            char next = s.charAt(++i);
            switch (next) {
                case 'n':
                    out.append('\n');
                    break;
                case 't':
                    out.append('\t');
                    break;
                case 'r':
                    out.append('\r');
                    break;
                case 'u':
                    if (i + 4 < s.length()) {
                        try {
                            out.append((char) Integer.parseInt(s.substring(i + 1, i + 5), 16));
                            i += 4;
                        } catch (NumberFormatException e) {
                            out.append('u');
                        }
                    } else {
                        out.append('u');
                    }
                    break;
                default:
                    out.append(next);
                    break;
            }
        }
        return out.toString();
    }

    private static int parseIntOrMinusOne(String s) {
        try {
            return Integer.parseInt(s);
        } catch (NumberFormatException e) {
            return -1;
        }
    }

    private static String truncate(String s, int max) {
        return s == null ? "null" : (s.length() <= max ? s : s.substring(0, max) + "...");
    }
}
