package com.projectinvest.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AppUpdatePlugin.class);       // in-app updates (Settings > App version & updates)
        super.onCreate(savedInstanceState);
    }
}
