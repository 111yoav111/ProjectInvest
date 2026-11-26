package com.projectinvest.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AppUpdatePlugin.class);       // in-app updates (Settings > App version & updates)
        registerPlugin(AlertClock.AlertClockPlugin.class);   // alerts on time, also while the phone sleeps
        registerPlugin(HomeWidget.HomeWidgetPlugin.class);   // the home-screen widget (off until turned on)
        registerPlugin(WeeklyBell.WeeklyBellPlugin.class);   // the weekly recap's notification (off until turned on)
        registerPlugin(AppPrivacy.AppPrivacyPlugin.class);   // app lock on: no portfolio in the recent-apps picture
        super.onCreate(savedInstanceState);
        AppPrivacy.apply(this, AppPrivacy.lockOn(this));
        AlertClock.ensure(this);                     // the check alarm, if alerts are on and none is pending (after a force-stop)
    }
}
