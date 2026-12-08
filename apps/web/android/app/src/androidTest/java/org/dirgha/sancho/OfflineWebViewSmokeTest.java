package org.dirgha.sancho;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.net.Uri;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;
import org.junit.Test;
import org.junit.runner.RunWith;

/**
 * Offline WebView render proof for the packaged Sancho app.
 *
 * <p>This test does not disable networking. The surrounding CI smoke step must
 * disable the emulator's Wi-Fi/mobile data before running it. The test proves
 * that the packaged Capacitor WebView is on a local origin and that its real
 * React DOM has rendered, rather than merely proving that an activity resumed.
 *
 * <p>JavaScript callbacks and bounded DOM retries share a 20-second deadline.
 * The retries exist because {@code RESUMED} does not guarantee that React has
 * committed its first render; no blind thread sleep is used.
 */
@RunWith(AndroidJUnit4.class)
public class OfflineWebViewSmokeTest {

    private static final long WEBVIEW_RENDER_TIMEOUT_MILLIS = 20_000;
    private static final long DOM_POLL_INTERVAL_MILLIS = 100;

    private static final String DOM_SNAPSHOT_SCRIPT =
            "JSON.stringify({"
                    + "title:document.title,"
                    + "rootChildren:document.getElementById('root')?.childElementCount||0,"
                    + "text:document.body.innerText.slice(0,500)"
                    + "})";

    /**
     * Proves the packaged WebView renders the offline React UI from a local
     * Capacitor origin. Network is disabled by the surrounding CI smoke step,
     * not by this test.
     */
    @Test
    public void offlineWebView_rendersPackagedReactUiFromLocalOrigin() throws Exception {
        try (ActivityScenario<MainActivity> scenario =
                ActivityScenario.launch(MainActivity.class)) {
            AtomicReference<WebView> webViewReference = new AtomicReference<>();
            scenario.onActivity(
                    activity -> {
                        WebView webView =
                                findWebView(activity.getWindow().getDecorView());
                        assertNotNull(
                                "MainActivity decor view should contain a WebView", webView);
                        webViewReference.set(webView);
                    });

            WebView webView = webViewReference.get();
            assertNotNull("MainActivity should have supplied a WebView", webView);

            Snapshot snapshot = awaitRenderedSnapshot(webView);

            assertEquals("Packaged document title should be Sancho", "Sancho", snapshot.title);
            assertTrue(
                    "React #root should contain rendered child elements",
                    snapshot.rootChildren > 0);
            assertTrue(
                    "document.body.innerText should contain real DOM content",
                    snapshot.text.length() > 0);
            assertTrue(
                    "document.body.innerText should not be only whitespace",
                    !snapshot.text.trim().isEmpty());

            AtomicReference<String> urlReference = new AtomicReference<>();
            InstrumentationRegistry.getInstrumentation()
                    .runOnMainSync(() -> urlReference.set(webView.getUrl()));
            assertLocalCapacitorOrigin(urlReference.get());
        }
    }

    private static WebView findWebView(View view) {
        if (view instanceof WebView) {
            return (WebView) view;
        }
        if (view instanceof ViewGroup) {
            ViewGroup viewGroup = (ViewGroup) view;
            for (int index = 0; index < viewGroup.getChildCount(); index++) {
                WebView webView = findWebView(viewGroup.getChildAt(index));
                if (webView != null) {
                    return webView;
                }
            }
        }
        return null;
    }

    private static Snapshot awaitRenderedSnapshot(WebView webView) throws Exception {
        long deadlineNanos =
                System.nanoTime()
                        + TimeUnit.MILLISECONDS.toNanos(WEBVIEW_RENDER_TIMEOUT_MILLIS);

        while (true) {
            CountDownLatch callbackLatch = new CountDownLatch(1);
            AtomicReference<String> resultReference = new AtomicReference<>();

            InstrumentationRegistry.getInstrumentation()
                    .runOnMainSync(
                            () ->
                                    webView.evaluateJavascript(
                                            DOM_SNAPSHOT_SCRIPT,
                                            result -> {
                                                resultReference.set(result);
                                                callbackLatch.countDown();
                                            }));

            long remainingNanos = deadlineNanos - System.nanoTime();
            assertTrue(
                    "Timed out waiting for the WebView JavaScript callback",
                    remainingNanos > 0
                            && callbackLatch.await(remainingNanos, TimeUnit.NANOSECONDS));

            Snapshot snapshot = Snapshot.fromEvaluateResult(resultReference.get());
            if (snapshot.rootChildren > 0 && !snapshot.text.trim().isEmpty()) {
                return snapshot;
            }

            remainingNanos = deadlineNanos - System.nanoTime();
            assertTrue(
                    "Timed out waiting for the packaged React UI to render; last snapshot: "
                            + snapshot,
                    remainingNanos > 0);

            // Yield to the renderer between checks. This is a bounded retry,
            // not a blind sleep: both waits below share the same 20s deadline.
            long delayMillis =
                    Math.min(
                            DOM_POLL_INTERVAL_MILLIS,
                            Math.max(1L, TimeUnit.NANOSECONDS.toMillis(remainingNanos)));
            CountDownLatch retryLatch = new CountDownLatch(1);
            InstrumentationRegistry.getInstrumentation()
                    .runOnMainSync(() -> webView.postDelayed(retryLatch::countDown, delayMillis));
            assertTrue(
                    "Timed out while waiting to re-check the WebView DOM",
                    retryLatch.await(remainingNanos, TimeUnit.NANOSECONDS));
        }
    }

    private static void assertLocalCapacitorOrigin(String url) {
        assertNotNull("WebView URL should not be null", url);
        Uri uri = Uri.parse(url);
        String scheme = uri.getScheme();
        String host = uri.getHost();
        assertTrue(
                "Expected a local Capacitor origin (http://localhost or https://localhost) "
                        + "but WebView URL was "
                        + url,
                ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme))
                        && "localhost".equalsIgnoreCase(host));
    }

    private static final class Snapshot {

        final String title;
        final int rootChildren;
        final String text;

        Snapshot(String title, int rootChildren, String text) {
            this.title = title;
            this.rootChildren = rootChildren;
            this.text = text;
        }

        static Snapshot fromEvaluateResult(String result) throws JSONException {
            if (result == null || result.trim().isEmpty() || "null".equals(result.trim())) {
                return new Snapshot("", 0, "");
            }

            Object decoded = new JSONTokener(result).nextValue();
            JSONObject object;
            if (decoded instanceof String) {
                // evaluateJavascript JSON-encodes the string returned by
                // JSON.stringify, so decode that outer string first.
                object = new JSONObject((String) decoded);
            } else if (decoded instanceof JSONObject) {
                object = (JSONObject) decoded;
            } else {
                return new Snapshot("", 0, "");
            }

            return new Snapshot(
                    object.optString("title", ""),
                    object.optInt("rootChildren", 0),
                    object.optString("text", ""));
        }

        @Override
        public String toString() {
            return "{title='"
                    + title
                    + "', rootChildren="
                    + rootChildren
                    + ", textLength="
                    + text.length()
                    + "}";
        }
    }
}
