package org.dirgha.sancho;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        registerPlugin(SanchoAudioPlugin.class);
        registerPlugin(SanchoAlarmPlugin.class);
        registerPlugin(SanchoVaultPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
