import { create } from 'zustand';

/** A second surface for the same React tree. The original renderer still owns the bridge and subscriptions. */
export const useBotWindow = create<{ child: Window | null }>(() => ({ child: null }));
export const botsWindow = () => useBotWindow.getState().child ?? window;
export function focusBots(): boolean {
  const child = useBotWindow.getState().child;
  if (!child || child.closed) return false;
  child.focus(); return true;
}

export function popOutBots(onDock: () => void): boolean {
  if (focusBots()) return true;
  const child = window.open('about:blank', 'trace-bots', 'popup=yes');
  if (!child) return false;
  const page = child.document;
  page.title = 'Bots · Trace';
  const shell = page.createElement('div'); shell.className = 'app-shell'; shell.dataset.view = 'bots';
  const main = page.createElement('main'); main.className = 'main-shell'; shell.append(main);
  const root = page.createElement('div'); root.id = 'root'; root.append(shell); page.body.append(root);
  // Stylesheets, including the page's lazy CSS, and the window's display scale, theme and contrast.
  // Avoid transitioning from Chromium's white controls as the new document loads its stylesheets.
  const initial = page.createElement('style');
  initial.textContent = 'body { visibility: hidden } * { transition: none !important }';
  page.head.append(initial);
  const styles = () => {
    page.head.querySelectorAll('style,link[rel="stylesheet"]').forEach((node) => { if (node !== initial) node.remove(); });
    for (const sheet of document.head.querySelectorAll('style,link[rel="stylesheet"]')) {
      const copy = sheet.cloneNode(true) as HTMLElement;
      if (sheet instanceof HTMLLinkElement) copy.setAttribute('href', sheet.href);
      page.head.append(copy);
    }
  };
  const theme = () => {
    for (const original of [document.documentElement, document.body]) {
      const target = original === document.body ? page.body : page.documentElement;
      for (const key of target.getAttributeNames()) if (!original.hasAttribute(key)) target.removeAttribute(key);
      for (const key of original.getAttributeNames()) target.setAttribute(key, original.getAttribute(key)!);
    }
  };
  styles(); theme();
  const reveal = () => {
    if (!initial.isConnected || child.closed) return;
    // Resolve the theme with transitions disabled before exposing the controls.
    void page.body.offsetHeight;
    initial.remove();
  };
  const links = Array.from(page.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'));
  void Promise.all(links.map((link) => link.sheet || new Promise<void>((done) => {
    link.onload = link.onerror = () => done();
  }))).then(reveal);
  child.setTimeout(reveal, 1500);
  const appearance = new MutationObserver(theme); const sheets = new MutationObserver(styles);
  appearance.observe(document.documentElement, { attributes: true }); appearance.observe(document.body, { attributes: true });
  sheets.observe(document.head, { childList: true });
  const close = () => child.close();
  const dock = () => {
    appearance.disconnect(); sheets.disconnect(); window.removeEventListener('pagehide', close);
    if (useBotWindow.getState().child !== child) return;
    useBotWindow.setState({ child: null }); onDock();
  };
  window.addEventListener('pagehide', close, { once: true });
  child.addEventListener('pagehide', dock, { once: true });
  useBotWindow.setState({ child });
  return true;
}
