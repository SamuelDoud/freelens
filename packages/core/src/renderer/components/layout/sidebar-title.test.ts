/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { formatCount } from "../../../features/cluster-checks/renderer/checks-sidebar-title";

const source = (relative: string) =>
  readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), relative), "utf8");

/** The declarations of the first rule that starts with the selector, nested rules left out. */
const rule = (scss: string, selector: string) => {
  const start = scss.indexOf(`${selector} {`);
  const body = scss.slice(start + selector.length + 2);

  return body.slice(0, body.indexOf("}"));
};

describe("sidebar titles with badges", () => {
  // jsdom has no layout: the stylesheets are what keeps a badge on one line, so they are what is asserted.
  it("keeps the count of Checks on one line, as wide as its digits and never squeezed", () => {
    const count = rule(source("../../../features/cluster-checks/renderer/cluster-checks.module.scss"), ".sidebarCount");

    expect(count).toMatch(/white-space:\s*nowrap/);
    expect(count).toMatch(/word-break:\s*normal/);
    expect(count).toMatch(/flex-shrink:\s*0/);
    expect(count).toMatch(/min-width:\s*\d+px/);
  });

  it("keeps the provider badge of Control plane on one line", () => {
    const badge = rule(source("../../../features/control-plane/renderer/control-plane-page.module.scss"), ".badge");

    expect(badge).toMatch(/white-space:\s*nowrap/);
    expect(badge).toMatch(/word-break:\s*normal/);
  });

  it("truncates the label rather than wrapping the badge, and never shrinks what stands beside it", () => {
    const styles = source("./sidebar-title.module.scss");

    expect(rule(styles, ".label")).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule(styles, ".label")).toMatch(/white-space:\s*nowrap/);
    expect(rule(styles, ".adornment")).toMatch(/flex-shrink:\s*0/);
    expect(rule(styles, ".adornment")).toMatch(/white-space:\s*nowrap/);
  });

  it("shows at most three digits", () => {
    expect([1, 13, 999, 1000, 54321].map(formatCount)).toEqual(["1", "13", "999", "999+", "999+"]);
  });
});
