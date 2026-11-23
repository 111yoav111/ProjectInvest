package com.projectinvest.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AppUpdatePlugin.class);       // in-app updates (Settings > App version & updates)
        registerPlugin(AlertClock.AlertClockPlugin.class);   // alerts on time, also while the phone sleeps
        super.onCreate(savedInstanceState);
        AlertClock.ensure(this);                     // the check alarm, if alerts are on and none is pending (after a force-stop)
    }
}
