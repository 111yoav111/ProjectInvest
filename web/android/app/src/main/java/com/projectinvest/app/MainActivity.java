package com.projectinvest.app;

import android.content.Intent;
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
        // Android rebuilds a closed app with the intent it was first opened by: a tapped alert would open its story again
        if (savedInstanceState != null && getIntent() != null && ".NOTIFICATION_CLICKED".equals(getIntent().getAction()))
            setIntent(new Intent(Intent.ACTION_MAIN).setClass(this, MainActivity.class));
        super.onCreate(savedInstanceState);
        AppPrivacy.apply(this, AppPrivacy.lockOn(this));
        AlertClock.ensure(this);                     // the check alarm, if alerts are on and none is pending (after a force-stop)
    }
}
