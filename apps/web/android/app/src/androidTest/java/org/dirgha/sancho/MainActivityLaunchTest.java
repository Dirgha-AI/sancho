package org.dirgha.sancho;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;

import androidx.lifecycle.Lifecycle;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import org.junit.Test;
import org.junit.runner.RunWith;

/**
 * Instrumented launch smoke test for {@link MainActivity}.
 *
 * <p>Launches the real launcher activity and asserts it reaches the RESUMED
 * state without finishing. This exercises the Capacitor bridge startup and
 * the explicit Sancho plugin registration in {@code MainActivity.onCreate}
 * on a device/emulator. ActivityScenario comes from androidx.test:core,
 * declared directly as an androidTestImplementation in app/build.gradle.
 */
@RunWith(AndroidJUnit4.class)
public class MainActivityLaunchTest {

    @Test
    public void launchMainActivity_reachesResumed() {
        try (ActivityScenario<MainActivity> scenario =
                ActivityScenario.launch(MainActivity.class)) {
            assertEquals(Lifecycle.State.RESUMED, scenario.getState());
            scenario.onActivity(activity -> assertFalse(activity.isFinishing()));
        }
    }
}
