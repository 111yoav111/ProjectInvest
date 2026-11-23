import type { CapacitorConfig } from "@capacitor/cli";

// Android app = the same React UI, packaged with Capacitor.
const config: CapacitorConfig = {
  appId: "com.projectinvest.app",
  appName: "ProjectInvest",
  webDir: "dist",
  server: {
    androidScheme: "https",
    // "My PC server" mode talks to http://<your PC>:8765 (use Tailscale, which encrypts it).
    cleartext: true,
  },
  plugins: {
    // Alerts for your stocks (Settings > Notifications): Android runs this small script about every 30 minutes,
    // only with a network, batched with other apps (WorkManager). Turned off, a run reads one setting and stops.
    BackgroundRunner: {
      label: "com.projectinvest.app.alerts",
      src: "runners/background.js",
      event: "check",
      repeat: true,
      interval: 60,         // the backup: AlertClock.java checks every 15 minutes (it also wakes in deep sleep)
      autoStart: true,
    },
  },
  android: {
    allowMixedContent: true,   // the app page is https://localhost, the PC server is http
    backgroundColor: "#0d0d0d",
  },
};

export default config;
