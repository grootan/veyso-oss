/**
 * The recorder's interface, drawn into the page.
 *
 * Injected on every click of the toolbar button rather than declared as a
 * content script. That is the whole point: a content script is loaded into a
 * tab when the tab loads, so every tab open at the moment the extension is
 * installed or updated keeps running the *old* one — with no listener for a
 * message this version sends, and no panel. Injecting on demand means the code
 * that runs is always the code that shipped.
 *
 * `activeTab` is what makes that legal without asking for access to every site:
 * clicking the button grants this one tab, for this one moment.
 *
 * An iframe rather than markup grafted into the page. The document inside is
 * the extension's own, so the page's CSS cannot reach it and ours cannot leak
 * out, the stylesheet and the font load exactly as they already do, and
 * popup.js runs unchanged.
 */
(() => {
  const ID = "veyso-recorder-panel";
  const FLAG = "__veysoPanel";

  const close = () => {
    document.getElementById(ID)?.remove();
    document.removeEventListener("keydown", onKey, true);
  };

  function onKey(event) {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    close();
  }

  const open = () => {
    const host = document.createElement("div");
    host.id = ID;
    // The maximum, so no page can sit on top of its own recorder. Fixed rather
    // than absolute: the panel must not scroll away from the button that
    // opened it.
    host.style.cssText = [
      "position:fixed",
      "inset:0",
      "z-index:2147483647",
      // Blurred as well as dimmed. A flat scrim darkens the page and leaves it
      // just as legible, so the eye keeps reading it; taking the detail out is
      // what actually moves attention to the panel.
      "background:rgba(16,21,28,0.28)",
      "backdrop-filter:blur(3px)",
      "-webkit-backdrop-filter:blur(3px)",
      "display:flex",
      "justify-content:flex-end",
      "align-items:flex-start",
      "padding:12px",
    ].join(";");

    const frame = document.createElement("iframe");
    frame.src = chrome.runtime.getURL("popup.html");
    frame.setAttribute("allow", "microphone");
    frame.style.cssText = [
      "width:296px",
      "height:220px",
      "border:0",
      "border-radius:12px",
      "background:#fff",
      "box-shadow:0 12px 32px rgba(16,21,28,0.28)",
      "color-scheme:light",
    ].join(";");

    // Dismissed by the backdrop, never by the panel: a click that lands inside
    // is a click on a control.
    host.addEventListener("mousedown", (event) => {
      if (event.target === host) close();
    });

    host.appendChild(frame);
    document.documentElement.appendChild(host);
    // Capturing, so a page that stops keydown on its own root cannot trap the
    // panel open.
    document.addEventListener("keydown", onKey, true);
  };

  // Injected again on the next click, so the listener is registered once and
  // every later injection only toggles.
  if (!window[FLAG]) {
    window[FLAG] = { open, close };

    /**
     * The panel talking back, across the frame boundary rather than the
     * runtime. A message sent on the runtime channel from an extension page
     * reaches the worker and other extension pages, never the content script
     * of the tab the frame is sitting in — the two are one frame apart, so the
     * frame boundary is the channel.
     *
     * Checked against the frame's own window, so a page cannot resize or
     * dismiss the recorder by posting a message at itself.
     */
    window.addEventListener("message", (event) => {
      if (event.data?.source !== "veyso-panel") return;
      const frame = document.getElementById(ID)?.querySelector("iframe");
      if (!frame || event.source !== frame.contentWindow) return;

      if (event.data.type === "panel:height") frame.style.height = `${event.data.height}px`;
      if (event.data.type === "panel:close") close();
    });
  }

  if (document.getElementById(ID)) close();
  else open();
})();
