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
  android: {
    allowMixedContent: true,   // the app page is https://localhost, the PC server is http
    backgroundColor: "#0d0d0d",
  },
};

export default config;
