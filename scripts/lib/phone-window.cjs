const { TEST_HIDDEN } = require('./no-drive.cjs');
/**
 * The "phone" of a test: a window of the test's Trace on the phone app's page. On the person's computer (TEST_HIDDEN) it
 * is there but cannot be seen or clicked, and takes no focus. It is not left unshown, as Trace's own window is: Chromium
 * then calls the page hidden, and the phone app does less for a page nobody looks at.
 */
exports.openPhoneWindow = (app, url, title) => app.evaluate(({ BrowserWindow }, { url, title, unseen }) => {
  const phone = new BrowserWindow({ width: 390, height: 844, ...(title ? { title } : {}), ...(unseen ? { show: false, opacity: 0, hasShadow: false, skipTaskbar: true } : { show: true }) });
  if (unseen) { phone.setIgnoreMouseEvents(true); phone.showInactive(); }
  void phone.loadURL(url);
}, { url, title, unseen: TEST_HIDDEN === '1' });
