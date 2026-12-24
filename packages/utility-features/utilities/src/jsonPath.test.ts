/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { JSONPath } from "@astronautlabs/jsonpath";
import { autorun, observable, runInAction } from "mobx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convertKubectlJsonPathToNodeJsonPath, safeJSONPathValue } from "./jsonPath";

describe("convertKubectlJsonPathToNodeJsonPath", () => {
  it("should convert \\. to use indexed notation", () => {
    const res = convertKubectlJsonPathToNodeJsonPath(".metadata.labels.kubesphere\\.io/alias-name");

    expect(res).toBe("$.metadata.labels['kubesphere.io/alias-name']");
  });

  it("should convert keys with escaped characters to use indexed notation", () => {
    const res = convertKubectlJsonPathToNodeJsonPath('.metadata.labels.kubesphere\\"io/alias-name');

    expect(res).toBe("$.metadata.labels['kubesphere\"io/alias-name']");
  });

  it("should convert '-' to use indexed notation", () => {
    const res = convertKubectlJsonPathToNodeJsonPath(".metadata.labels.alias-name");

    expect(res).toBe("$.metadata.labels['alias-name']");
  });

  it("should drop leading dot if first group is converted to index notation", () => {
    const res = convertKubectlJsonPathToNodeJsonPath(".metadata\\.labels.alias-name");

    expect(res).toBe("$['metadata.labels']['alias-name']");
  });

  it("should handle scenario when both \\. and indexed notation are present", () => {
    const rest = convertKubectlJsonPathToNodeJsonPath(".metadata.labels\\.serving['some.other.item']");

    expect(rest).toBe("$.metadata['labels.serving']['some.other.item']");
  });

  it("should not touch given jsonPath if no invalid characters present", () => {
    const res = convertKubectlJsonPathToNodeJsonPath(".status.conditions[?(@.type=='Ready')].status");

    expect(res).toBe("$.status.conditions[?(@.type=='Ready')].status");
  });

  it("strips '\\' away from the result", () => {
    const res = convertKubectlJsonPathToNodeJsonPath(".metadata.labels['serving\\.knative\\.dev/configuration']");

    expect(res).toBe("$.metadata.labels['serving.knative.dev/configuration']");
  });

  it("converts all [] to [0]", () => {
    const res = convertKubectlJsonPathToNodeJsonPath(".metadata.labels[].foo[]");

    expect(res).toBe("$.metadata.labels[0].foo[0]");
  });

  it("removes trailing ..", () => {
    const res = convertKubectlJsonPathToNodeJsonPath(".metadata.labels[]..");

    expect(res).toBe("$.metadata.labels[0]");
  });

  it("converts ending ...name to ..name", () => {
    const res = convertKubectlJsonPathToNodeJsonPath(".metadata.labels[]...name");

    expect(res).toBe("$.metadata.labels[0]..name");
  });
});

describe("safeJSONPathValue", () => {
  let oldWarn: (typeof console)["warn"];

  beforeEach(() => {
    oldWarn = console.warn;
    console.warn = vi.fn();
  });

  afterEach(() => {
    console.warn = oldWarn;
  });

  it("should convert boolean values to strings", () => {
    const res = safeJSONPathValue({ bar: false }, ".bar");

    expect(res).toBe(false);
  });

  it("should convert number values to strings", () => {
    const res = safeJSONPathValue({ bar: 0 }, ".bar");

    expect(res).toBe(0);
  });

  it("should join sliced entries with commas only", () => {
    const res = safeJSONPathValue(
      {
        bar: [
          {
            foo: 1,
          },
          {
            foo: "hello",
          },
        ],
      },
      ".bar[].foo",
    );

    expect(res).toBe(1);
  });

  it("should join an array of values using JSON.stringify", () => {
    const res = safeJSONPathValue(
      {
        bar: ["world", "hello"],
      },
      ".bar",
    );

    expect(res).toEqual(["world", "hello"]);
  });

  it("should stringify an object value", () => {
    const res = safeJSONPathValue(
      {
        foo: { bar: "bat" },
      },
      ".foo",
    );

    expect(res).toEqual({ bar: "bat" });
  });

  it("should use convertKubectlJsonPathToNodeJsonPath", () => {
    const res = safeJSONPathValue(
      {
        foo: { "hello.world": "bat" },
      },
      ".foo.hello\\.world",
    );

    expect(res).toBe("bat");
  });

  it("should not throw when given '.spec.metrics[*].external.highWatermark..'", () => {
    const obj = {
      spec: {
        metrics: [
          {
            external: {
              metricName: "cpu",
              highWatermark: "100",
            },
          },
          {
            external: {
              metricName: "memory",
              highWatermark: "100",
            },
          },
        ],
      },
    };

    const res = safeJSONPathValue(obj, ".spec.metrics[*].external.highWatermark..");

    expect(res).toEqual(["100", "100"]);
  });

  it("should not throw if path is invalid jsonpath", () => {
    const res = safeJSONPathValue(
      {
        foo: { "hello.world": "bat" },
      },
      "asd[",
    );

    expect(res).toBe(undefined);
  });

  it("should retrive value with '/' in jsonpath", () => {
    const res = safeJSONPathValue(
      {
        foo: {
          "hello/world": "bat",
        },
      },
      ".foo.hello/world",
    );

    expect(res).toBe("bat");
  });

  describe("when many objects are read with the same path", () => {
    const objects = Array.from({ length: 50 }, (_, index) => ({
      spec: { project: `project-${index}` },
      status: {
        images: [`image-${index}`],
        conditions: [
          { type: "Synced", status: "True" },
          { type: "Ready", status: `ready-${index}` },
        ],
      },
    }));

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each([
      [".spec.project", "project-49"],
      [".spec['project']", "project-49"],
      [".status.images[0]", "image-49"],
      ['.status.conditions[?(@.type=="Ready")].status', "ready-49"],
      [".status.conditions[?(@.type=='Ready')].status", "ready-49"],
    ])("parses %s for the first object only", (path, lastValue) => {
      safeJSONPathValue(objects[0], path);

      // `query` parses the path it is given
      const parse = vi.spyOn(JSONPath, "parse");
      const query = vi.spyOn(JSONPath, "query");
      const values = objects.map((object) => safeJSONPathValue(object, path));

      expect(values[49]).toBe(lastValue);
      expect(parse.mock.calls.length + query.mock.calls.length).toBe(0);
    });
  });

  describe("when an observer reads an observable object", () => {
    const ready = { type: "Ready", status: "True" };

    it.each<[string, string, { conditions?: unknown }, (status: any) => void]>([
      ["a member that is added", ".status.phase", {}, (status) => (status.phase = "True")],
      ["the first item of an empty array", ".status.conditions[0].status", { conditions: [] }, addToArray],
      ["a match in an empty array", ".status.conditions[?(@.type=='Ready')].status", { conditions: [] }, addToArray],
      [
        "a match in an array without one",
        ".status.conditions[?(@.type=='Ready')].status",
        { conditions: [{ type: "Synced", status: "False" }] },
        addToArray,
      ],
      [
        "a match in an empty object",
        ".status.conditions[?(@.type=='Ready')].status",
        { conditions: {} },
        (status) => (status.conditions.ready = ready),
      ],
      [
        "an item that becomes a match",
        ".status.conditions[?(@.type=='Ready')].status",
        { conditions: [{ status: "True" }] },
        (status) => (status.conditions[0].type = "Ready"),
      ],
    ])("sees %s", (_, path, status, change) => {
      const object = observable({ status });
      const seen: unknown[] = [];
      const stop = autorun(() => seen.push(safeJSONPathValue(object, path)));

      runInAction(() => change(object.status));
      stop();

      expect(seen).toEqual([undefined, "True"]);
    });

    function addToArray(status: any) {
      status.conditions.push(ready);
    }
  });

  describe("compared with the library", () => {
    const queryWithLibrary = (obj: object, path: string) => {
      try {
        const parsedPath = JSONPath.parse(convertKubectlJsonPathToNodeJsonPath(path));
        const isSlice = parsedPath.some(({ expression }: any) => ["slice", "wildcard"].includes(expression.type));
        const values = JSONPath.query(obj, JSONPath.stringify(parsedPath), isSlice ? Infinity : 1);

        return isSlice ? values : values[0];
      } catch {
        return undefined;
      }
    };

    class ObjectOfClass {
      metadata = { name: "of-a-class", labels: { "some-key": "some-value" } };

      get spec() {
        return { project: "from a getter" };
      }
    }

    const objects: Record<string, object> = {
      "an object with everything": {
        metadata: {
          name: "app-1",
          labels: { "app.kubernetes.io/name": "app", "some-key": "some-value", 'key"quoted': "quoted" },
          "labels.serving": { "some.other.item": "other" },
        },
        spec: { project: "web", replicas: 3, paused: false, "0": "zero", empty: "", length: 7, matrix: [[1, 2], [3]] },
        status: {
          phase: null,
          images: ["a:1", "b:2", "c:3"],
          conditions: [
            { type: "Synced", status: "False", count: 0 },
            { type: "Ready", status: "True", reason: "First", count: 1 },
            { type: "Ready", status: "Unknown", reason: "Second", message: "only here" },
          ],
          byName: { first: { type: "Synced", status: "a" }, second: { type: "Ready", status: "b" } },
        },
      },
      "conditions with odd items": {
        status: { conditions: [null, 1, "Ready", [], ["Ready"], { type: ["Ready"], status: "array" }, { type: 1 }] },
      },
      "conditions without a match": { status: { conditions: [{ type: "Synced", status: "True" }], images: [] } },
      "strings in place of objects": { metadata: "name", spec: "project", status: "phase" },
      "nulls in place of objects": { metadata: null, spec: null, status: { conditions: null, images: null } },
      "an object of a class": new ObjectOfClass(),
      "an empty object": {},
      "an array": [{ spec: { project: "in an array" } }, { type: "Ready", status: "in an array" }],
    };

    const paths = [
      "",
      ".",
      "$",
      "asd[",
      "metadata.name",
      ".metadata.name",
      "$.metadata.name",
      ".metadata",
      ".metadata.labels.some-key",
      ".metadata.labels['some-key']",
      '.metadata.labels["some-key"]',
      ".metadata.labels.app\\.kubernetes\\.io/name",
      ".metadata.labels['app\\.kubernetes\\.io/name']",
      ".metadata.labels['app.kubernetes.io/name']",
      ".metadata.labels['key\"quoted']",
      ".metadata.labels\\.serving['some.other.item']",
      ".metadata.name.length",
      ".spec",
      ".spec.project",
      ".spec.project.name",
      ".spec.replicas",
      ".spec.paused",
      ".spec.empty",
      ".spec.length",
      ".spec.0",
      ".spec[0]",
      ".spec['0']",
      ".spec.missing",
      ".spec.missing.deeper",
      ".spec.toString",
      ".spec.matrix",
      ".spec.matrix[0][1]",
      ".spec.matrix[*][0]",
      ".spec['project','replicas']",
      ".spec[(@.length)]",
      ".status.phase",
      ".status.phase.name",
      ".status.images",
      ".status.images.length",
      ".status.images[0]",
      ".status.images[]",
      ".status.images[2]",
      ".status.images[3]",
      ".status.images[-1]",
      ".status.images[-1:]",
      ".status.images[0:2]",
      ".status.images[::2]",
      ".status.images[::0]",
      ".status.images[0,1]",
      ".status.images[(@.length-1)]",
      ".status.images.*",
      ".status.images[*]",
      ".status.images[*]..",
      ".status.conditions[0].type",
      ".status.conditions[*].type",
      ".status.conditions[].type",
      ".status.conditions[1:].type",
      ".status.conditions[?(@.type=='Ready')]",
      ".status.conditions[?(@.type=='Ready')].status",
      '.status.conditions[?(@.type=="Ready")].status',
      '.status.conditions[?(@.type == "Ready")].status',
      '.status.conditions[?( @.type=="Ready" )].status',
      ".status.conditions[?(@.type==='Ready')].status",
      ".status.conditions[?(@.type!='Ready')].status",
      ".status.conditions[?(@.type=='Ready')].message",
      ".status.conditions[?(@.type=='Ready')].reason.length",
      ".status.conditions[?(@.type=='Missing')].status",
      ".status.conditions[?(@.type=='')].status",
      ".status.conditions[?(@.type=='Not-Ready/yet')].status",
      ".status.conditions[?(@.type=='Ready' && @.status=='Unknown')].reason",
      ".status.conditions[?(@.missing.type=='Ready')].status",
      ".status.conditions[?(@.type)].type",
      ".status.conditions[?(@.count=='0')].type",
      ".status.conditions[?(@.count==1)].type",
      ".status.conditions[?(@.length=='0')]",
      ".status.conditions[?(@.type=='1')].type",
      ".status.conditions[?(@['type']=='Ready')].status",
      ".status.conditions[?(@.type=='Ready\")].status",
      ".status.byName[?(@.type=='Ready')].status",
      ".status.byName.*.status",
      ".status.byName[*].status",
      "[0].spec.project",
      "[1]",
      "[?(@.type=='Ready')].status",
      "..name",
      "...project",
      "..conditions[0].type",
      "..[0]",
      "..[?(@.type=='Ready')].status",
      ".status..type",
      ".status..*",
    ];

    it.each(paths)("gives the same values for '%s'", (path) => {
      for (const [name, object] of Object.entries(objects)) {
        expect([name, safeJSONPathValue(object, path)]).toStrictEqual([name, queryWithLibrary(object, path)]);
      }
    });
  });
});
