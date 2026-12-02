import { useEffect, useState } from "react";

/**
 * Talks to the recorder extension.
 *
 * The portal is an ordinary page, so it cannot address the extension by id —
 * an unpacked extension's id depends on where the folder lives. Instead the
 * extension's content script is already injected here and relays window
 * messages, so the page just shouts into `window` and listens for the reply.
 */

const PORTAL = "veyso-portal";
const EXTENSION = "veyso-extension";

interface ExtensionMessage {
  source: string;
  type: string;
  version?: string;
  projectId?: string;
  message?: string;
}

function post(message: Record<string, unknown>): void {
  window.postMessage({ source: PORTAL, ...message }, window.location.origin);
}

/**
 * Whether the extension is installed, discovered by asking and waiting briefly.
 * It also announces itself on load, so installing it while this page is open is
 * noticed without a refresh.
 */
export function useRecorderExtension(): { available: boolean; version: string | null } {
  const [state, setState] = useState<{ available: boolean; version: string | null }>({
    available: false,
    version: null,
  });

  useEffect(() => {
    let settled = false;

    /**
     * The content script stamps the version onto <html> as soon as it runs.
     * Reading an attribute has no ordering problem, unlike a ping/pong that
     * loses whichever message was sent before the other side was listening.
     */
    const readMarker = () => {
      const version = document.documentElement.dataset.veysoRecorder;
      if (!version) return false;
      settled = true;
      setState({ available: true, version });
      return true;
    };

    const onMessage = (event: MessageEvent<ExtensionMessage>) => {
      if (event.source !== window || event.data?.source !== EXTENSION) return;
      if (event.data.type === "pong") {
        settled = true;
        setState({ available: true, version: event.data.version ?? null });
      }
    };

    window.addEventListener("message", onMessage);

    if (!readMarker()) {
      // Content scripts run at document_idle, which can be after React mounts.
      // Poll briefly rather than assume the extension is absent.
      post({ type: "ping" });
      const poll = setInterval(() => {
        if (settled || readMarker()) clearInterval(poll);
        else post({ type: "ping" });
      }, 400);
      const stop = setTimeout(() => clearInterval(poll), 4000);

      return () => {
        window.removeEventListener("message", onMessage);
        clearInterval(poll);
        clearTimeout(stop);
      };
    }

    return () => window.removeEventListener("message", onMessage);
  }, []);

  return state;
}

/**
 * Nominates a project for the next recording.
 *
 * Chrome deliberately refuses to let a page start a tab capture — that has to
 * come from a gesture inside the extension — so this only sets the target. The
 * user then presses record from the tab they want to demonstrate.
 */
export function armRecorder(projectId: string, projectName: string): Promise<boolean> {
  return new Promise((resolve) => {
    const onMessage = (event: MessageEvent<ExtensionMessage>) => {
      if (event.source !== window || event.data?.source !== EXTENSION) return;
      if (event.data.type === "armed" && event.data.projectId === projectId) {
        window.removeEventListener("message", onMessage);
        clearTimeout(timeout);
        resolve(true);
      }
      if (event.data.type === "error") {
        window.removeEventListener("message", onMessage);
        clearTimeout(timeout);
        resolve(false);
      }
    };

    const timeout = setTimeout(() => {
      window.removeEventListener("message", onMessage);
      resolve(false);
    }, 2000);

    window.addEventListener("message", onMessage);
    post({ type: "arm", projectId, projectName });
  });
}
