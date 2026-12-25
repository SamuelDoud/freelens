/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import EventEmitter from "node:events";
import { computed, observable, runInAction } from "mobx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Terminal } from "./terminal";
import { getMacNaturalTextEditingMapping, handleMacNaturalTextEditingKey } from "./terminal-key-mapping";

import type { Logger } from "@freelensapp/logger";

import type { TerminalApi } from "../../../api/terminal-api";

const keyDown = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init);
const keyUp = (init: KeyboardEventInit) => new KeyboardEvent("keyup", init);

describe("getMacNaturalTextEditingMapping", () => {
  it("maps Option+ArrowLeft to backward-word", () => {
    expect(getMacNaturalTextEditingMapping(keyDown({ altKey: true, code: "ArrowLeft" }))).toEqual({
      data: "\x1bb",
    });
  });

  it("maps Option+ArrowRight to forward-word", () => {
    expect(getMacNaturalTextEditingMapping(keyDown({ altKey: true, code: "ArrowRight" }))).toEqual({
      data: "\x1bf",
    });
  });

  it("maps Option+Delete to forward kill-word", () => {
    expect(getMacNaturalTextEditingMapping(keyDown({ altKey: true, code: "Delete" }))).toEqual({
      data: "\x1bd",
    });
  });

  it("maps Command+ArrowLeft to beginning-of-line", () => {
    expect(getMacNaturalTextEditingMapping(keyDown({ metaKey: true, code: "ArrowLeft" }))).toEqual({
      data: "\x01",
    });
  });

  it("maps Command+ArrowRight to end-of-line", () => {
    expect(getMacNaturalTextEditingMapping(keyDown({ metaKey: true, code: "ArrowRight" }))).toEqual({
      data: "\x05",
    });
  });

  it("maps Command+Backspace to line kill", () => {
    expect(getMacNaturalTextEditingMapping(keyDown({ metaKey: true, code: "Backspace" }))).toEqual({
      data: "\x15",
    });
  });

  it("maps Command+Delete to forward kill-line", () => {
    expect(getMacNaturalTextEditingMapping(keyDown({ metaKey: true, code: "Delete" }))).toEqual({
      data: "\x0b",
    });
  });

  it("does not map Option+Backspace, which xterm already prefixes with ESC for backward-kill-word", () => {
    expect(getMacNaturalTextEditingMapping(keyDown({ altKey: true, code: "Backspace" }))).toBeUndefined();
  });

  it("does not map unrelated key events", () => {
    expect(getMacNaturalTextEditingMapping(keyUp({ altKey: true, code: "ArrowLeft" }))).toBeUndefined();
    expect(getMacNaturalTextEditingMapping(keyDown({ altKey: true, code: "ArrowUp" }))).toBeUndefined();
    expect(getMacNaturalTextEditingMapping(keyDown({ metaKey: true, code: "ArrowUp" }))).toBeUndefined();
    expect(getMacNaturalTextEditingMapping(keyDown({ code: "ArrowLeft" }))).toBeUndefined();
    expect(getMacNaturalTextEditingMapping(keyDown({ metaKey: true, code: "KeyK" }))).toBeUndefined();
  });

  it("requires an exact modifier match", () => {
    expect(
      getMacNaturalTextEditingMapping(keyDown({ altKey: true, code: "ArrowLeft", shiftKey: true })),
    ).toBeUndefined();
    expect(
      getMacNaturalTextEditingMapping(keyDown({ metaKey: true, code: "ArrowLeft", shiftKey: true })),
    ).toBeUndefined();
    expect(
      getMacNaturalTextEditingMapping(keyDown({ metaKey: true, code: "ArrowRight", ctrlKey: true })),
    ).toBeUndefined();
    expect(getMacNaturalTextEditingMapping(keyDown({ altKey: true, code: "Delete", metaKey: true }))).toBeUndefined();
  });
});

describe("handleMacNaturalTextEditingKey", () => {
  it("prevents xterm's default handling and sends the mapped data", () => {
    const sendData = vi.fn();
    const event = keyDown({ altKey: true, code: "ArrowLeft" });
    const preventDefault = vi.spyOn(event, "preventDefault");

    expect(handleMacNaturalTextEditingKey(event, sendData)).toBe(false);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(sendData).toHaveBeenCalledExactlyOnceWith("\x1bb");
  });

  it("allows xterm to handle unmapped keys", () => {
    const sendData = vi.fn();
    const event = keyDown({ code: "ArrowLeft" });
    const preventDefault = vi.spyOn(event, "preventDefault");

    expect(handleMacNaturalTextEditingKey(event, sendData)).toBe(true);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(sendData).not.toHaveBeenCalled();
  });
});

// xterm queries the device pixel ratio through matchMedia, which jsdom
// does not implement.
const stubMatchMedia = () => {
  window.matchMedia ??= (() => ({
    matches: false,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
};

describe("Terminal font", () => {
  let terminal: Terminal;
  let xterm: { options: { fontFamily?: string } };
  let loads: Map<string, () => void>;

  const terminalConfig = observable.box({ fontSize: 12, fontFamily: "Anonymous Pro" });

  beforeEach(() => {
    stubMatchMedia();
    runInAction(() => terminalConfig.set({ fontSize: 12, fontFamily: "Anonymous Pro" }));
    loads = new Map();

    const spawningPool = document.createElement("div");

    document.body.appendChild(spawningPool);

    terminal = new Terminal(
      {
        spawningPool,
        terminalConfig: computed(() => terminalConfig.get()),
        terminalCopyOnSelect: computed(() => false),
        terminalFonts: [{ name: "AnonymicePro", alias: "Anonymous Pro" }, { name: "FiraCode" }],
        isMac: false,
        xtermColorTheme: computed(() => ({})),
        logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } as unknown as Logger,
        openLinkInBrowser: vi.fn(),
        loadTerminalFont: (fontFamily) => new Promise((resolve) => loads.set(fontFamily, resolve)),
      },
      { tabId: "some-tab-id", api: new EventEmitter() as unknown as TerminalApi },
    );
    xterm = (terminal as unknown as { xterm: typeof xterm }).xterm;
  });

  afterEach(() => {
    terminal.destroy();
  });

  const finishLoading = async (fontFamily: string) => {
    loads.get(fontFamily)?.();
    await Promise.resolve();
    await Promise.resolve();
  };

  it("loads only the configured font, and sets it once it is loaded", async () => {
    expect([...loads.keys()]).toEqual(["AnonymicePro"]);
    expect(xterm.options.fontFamily).not.toBe("AnonymicePro");

    await finishLoading("AnonymicePro");

    expect(xterm.options.fontFamily).toBe("AnonymicePro");
  });

  it("loads the font a changed preference names", async () => {
    await finishLoading("AnonymicePro");
    runInAction(() => terminalConfig.set({ fontSize: 12, fontFamily: "FiraCode" }));

    expect(xterm.options.fontFamily).toBe("AnonymicePro");

    await finishLoading("FiraCode");

    expect(xterm.options.fontFamily).toBe("FiraCode");
  });

  it("ignores a font that is loaded after the preference changed again", async () => {
    runInAction(() => terminalConfig.set({ fontSize: 12, fontFamily: "FiraCode" }));
    await finishLoading("FiraCode");
    await finishLoading("AnonymicePro");

    expect(xterm.options.fontFamily).toBe("FiraCode");
  });

  it("ignores a font that is loaded after the terminal was closed", async () => {
    const setFontFamily = vi.spyOn(terminal, "setFontFamily");

    terminal.destroy();
    await finishLoading("AnonymicePro");

    expect(setFontFamily).not.toHaveBeenCalled();
  });
});

describe("Terminal status lines", () => {
  const erase = "\u001b[2K\r";
  const infoLine = `${erase}\u001b[90mStarting shell ...\u001b[0m`;
  const errorLine = `${erase}\u001b[31mFailed to download kubectl\u001b[0m\r\n`;

  let api: EventEmitter;
  let terminal: Terminal;
  let written: string[];
  let cleared: number;

  const createTerminal = () => {
    stubMatchMedia();

    api = Object.assign(new EventEmitter(), {
      isReady: false,
      sendTerminalSize: vi.fn(),
      sendMessage: vi.fn(),
    });

    const spawningPool = document.createElement("div");

    document.body.appendChild(spawningPool);

    return new Terminal(
      {
        spawningPool,
        terminalConfig: computed(() => ({ fontSize: 12, fontFamily: "monospace" })),
        terminalCopyOnSelect: computed(() => false),
        terminalFonts: [],
        isMac: false,
        xtermColorTheme: computed(() => ({})),
        logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } as unknown as Logger,
        openLinkInBrowser: vi.fn(),
        loadTerminalFont: async () => {},
      },
      { tabId: "some-tab-id", api: api as unknown as TerminalApi },
    );
  };

  beforeEach(() => {
    written = [];
    cleared = 0;

    terminal = createTerminal();

    // The private xterm instance is what every status line is written to.
    const xterm = (terminal as unknown as { xterm: { write: unknown; clear: unknown } }).xterm;

    xterm.write = (data: string, callback?: () => void) => {
      written.push(data);
      callback?.();
    };
    xterm.clear = () => {
      cleared += 1;
    };
  });

  afterEach(() => {
    terminal.destroy();
  });

  it("erases the transient line and clears the buffer once the session is ready", () => {
    api.emit("status", infoLine, "info");
    api.emit("ready");

    expect(written).toEqual([infoLine, erase]);
    expect(cleared).toBe(1);
  });

  it("keeps a reported error above the prompt by not clearing the buffer", () => {
    api.emit("status", errorLine, "error");
    api.emit("status", infoLine, "info");
    api.emit("ready");

    expect(written).toEqual([errorLine, infoLine, erase]);
    expect(cleared).toBe(0);
  });

  it("erases the transient line of a reconnect too, but keeps the history", () => {
    api.emit("status", infoLine, "info");
    api.emit("ready");
    api.emit("data", "$ ");
    api.emit("status", infoLine, "info");
    api.emit("ready");

    expect(written).toEqual([infoLine, erase, "$ ", infoLine, erase]);
    expect(cleared).toBe(1);
  });
});
