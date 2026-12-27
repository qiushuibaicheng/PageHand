// Hidden Electron renderer for the Playwright snapshot compatibility tests.
const { app, BrowserWindow } = require("electron");
app.setPath("userData", process.env.PH_HOME);
app.disableHardwareAcceleration();
let win;
app.whenReady().then(() => {
  win = new BrowserWindow({show:false, webPreferences:{backgroundThrottling:false, sandbox:true}});
  win.loadURL("about:blank");
});
