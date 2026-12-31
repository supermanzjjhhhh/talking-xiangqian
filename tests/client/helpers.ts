import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { vi } from "vitest";

let cachedBodyHtml: string | null = null;

export function getAppBodyHtml(): string {
  if (cachedBodyHtml === null) {
    const html = readFileSync(resolve(process.cwd(), "index.html"), "utf8");
    const match = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    if (!match) {
      throw new Error("Could not extract <body> from index.html");
    }
    cachedBodyHtml = match[1].replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  }
  return cachedBodyHtml;
}

export function mountAppDom(): void {
  document.body.innerHTML = getAppBodyHtml();
}

export function installJsdomPolyfills(): void {
  if (typeof HTMLDialogElement !== "undefined") {
    if (typeof HTMLDialogElement.prototype.showModal !== "function") {
      Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
        configurable: true,
        writable: true,
        value(this: HTMLDialogElement) {
          this.setAttribute("open", "");
        },
      });
    }
    if (typeof HTMLDialogElement.prototype.close !== "function") {
      Object.defineProperty(HTMLDialogElement.prototype, "close", {
        configurable: true,
        writable: true,
        value(this: HTMLDialogElement) {
          if (!this.hasAttribute("open")) return;
          this.removeAttribute("open");
          this.dispatchEvent(new Event("close"));
        },
      });
    }
  }

  if (typeof HTMLMediaElement !== "undefined") {
    Object.defineProperty(HTMLMediaElement.prototype, "play", {
      configurable: true,
      writable: true,
      value: vi.fn(() => Promise.resolve()),
    });
    Object.defineProperty(HTMLMediaElement.prototype, "pause", {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
  }

  if (typeof URL.createObjectURL !== "function") {
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: vi.fn(() => "blob:mock-audio"),
    });
  }

  if (typeof URL.revokeObjectURL !== "function") {
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
  }
}

interface TrackedListener {
  target: EventTarget;
  type: string;
  listener: EventListenerOrEventListenerObject;
  options?: boolean | AddEventListenerOptions;
}

export function trackGlobalListeners(): () => void {
  const tracked: TrackedListener[] = [];
  const origWindowAdd = window.addEventListener.bind(window);
  const origDocAdd = document.addEventListener.bind(document);

  window.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) => {
    tracked.push({ target: window, type, listener, options });
    return origWindowAdd(type, listener, options);
  }) as typeof window.addEventListener;

  document.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) => {
    tracked.push({ target: document, type, listener, options });
    return origDocAdd(type, listener, options);
  }) as typeof document.addEventListener;

  return () => {
    for (const entry of tracked) {
      entry.target.removeEventListener(entry.type, entry.listener, entry.options);
    }
    window.addEventListener = origWindowAdd;
    document.addEventListener = origDocAdd;
  };
}

export async function flushMicrotasks(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}
