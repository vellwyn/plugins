/**
 * The only script the frame page runs itself; the built page inlines it and its CSP allows it by hash.
 * Plugin bundles arrive in the one `init` message.
 */
import type { AppShortcut, HostMessage } from '../../sdk/protocol';
import { createSdk } from '../../sdk/sdk';

(() => {
  // Only as a sandboxed frame: opaque origin, inside the app. Checked before any listener exists.
  if (window.origin !== 'null' || window.self === window.top) return;

  // No CSP stops WebRTC, so it goes before any plugin code can run. A child frame's own copy is no way back:
  // `frame-src 'none'` and the opaque origin leave a child's window out of reach (tested per engine).
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection']) {
    Reflect.deleteProperty(window, name);
    Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false });
  }

  const host = window.parent;
  const send = (message: unknown) => host.postMessage(message, '*');
  let receive: ((message: HostMessage) => void) | undefined;
  let shortcuts: AppShortcut[] = [];

  const onMessage = (event: MessageEvent) => {
    if (event.source !== host) return;
    const message = event.data as HostMessage | null;
    if (!message || typeof message !== 'object') return;
    if (message.type !== 'init') {
      if (message.type === 'event' && message.event === 'shortcuts.changed') {
        shortcuts = message.payload.shortcuts;
      }
      receive?.(message);
      return;
    }
    if (receive) {
      removeEventListener('message', onMessage);
      document.body.replaceChildren();
      send({ type: 'stopped' });
      return;
    }
    const sdk = createSdk(message, send);
    receive = sdk.receive;
    Object.defineProperty(window, 'vellwyn', { value: sdk.vellwyn });
    shortcuts = message.shortcuts ?? [];
    // An input method's own keys (Japanese, Chinese) only work on the word being typed.
    const composing = (key: KeyboardEvent) => key.isComposing || key.keyCode === 229;
    // Capture, added before any plugin code: F6 (leave) and the app's few shortcuts never reach the plugin.
    addEventListener(
      'keydown',
      (event: Event) => {
        const key = event as KeyboardEvent;
        if (composing(key)) return;
        const shortcut = shortcuts.find(
          (s) =>
            s.code === key.code &&
            s.meta === key.metaKey &&
            s.ctrl === key.ctrlKey &&
            s.alt === key.altKey &&
            s.shift === key.shiftKey,
        );
        if (!shortcut && key.key !== 'F6') return;
        key.preventDefault();
        key.stopImmediatePropagation();
        if (shortcut) send({ type: 'shortcut', name: shortcut.name });
        else void sdk.vellwyn.ui.leaveFocus();
      },
      true,
    );
    // Esc leaves a block or a canvas component: in a full page the plugin needs it.
    if (message.view === 'block' || message.view === 'canvas') {
      addEventListener('keydown', (event: Event) => {
        const key = event as KeyboardEvent;
        if (composing(key)) return;
        if (key.key === 'Escape' && !key.defaultPrevented) void sdk.vellwyn.ui.leaveFocus();
      });
    }
    const script = document.createElement('script');
    script.src = URL.createObjectURL(new Blob([message.code], { type: 'text/javascript' }));
    document.body.append(script);
  };
  addEventListener('message', onMessage);
  send({ type: 'ready' });
})();
