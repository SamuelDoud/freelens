/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { configMapApiInjectable } from "@freelensapp/kube-api-specifics";
import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import { compareShallow, computed, observable, runInAction } from "mobx";
import { customCheckDefinition } from "../common/custom/custom-check-definition";
import { localTextLimitBytes, parseCustomChecks, sharedTextLimitBytes } from "../common/custom/parse-custom-checks";
import {
  checkFileName,
  deleteLocalCheckChannel,
  listLocalChecksChannel,
  openLocalChecksFolderChannel,
  saveLocalCheckChannel,
} from "../common/local-checks-channels";
import checkStoresInjectable from "./check-stores.injectable";

import type { IComputedValue } from "mobx";

import type { CheckSource } from "../common/custom/custom-check";
import type { CheckDefinition } from "../common/finding";
import type { LocalCheckFile } from "../common/local-checks-channels";

/** The label of a ConfigMap that shares checks with everyone who opens the cluster in Freelens. */
export const sharedCheckLabel = "freelens.app/check";
/** The key of the shared ConfigMap that holds its checks. */
export const sharedCheckKey = "checks.yaml";

/** How many shared ConfigMaps are read: a cluster where anyone may create one must not decide the cost of every run. */
export const maxSharedSources = 20;

/** One file or ConfigMap of checks, with what is wrong in it. */
export interface CheckSourceFile {
  readonly source: CheckSource;
  readonly text: string;
  readonly checks: readonly CheckDefinition[];
  readonly problems: readonly string[];
}

export interface CustomChecks {
  /** Every file of the user and every shared ConfigMap of this cluster, valid or not. */
  readonly files: IComputedValue<readonly CheckSourceFile[]>;
  /** How many shared ConfigMaps beyond the limit were left unread. */
  readonly skippedSharedSources: IComputedValue<number>;
  readonly definitions: IComputedValue<readonly CheckDefinition[]>;
  readonly localDirectory: IComputedValue<string | undefined>;
  readonly reloadLocal: () => Promise<void>;
  /** Saves the text as the file of the check's name, or as `file` when given; returns the file. */
  readonly saveLocal: (text: string, name: string, file?: string) => Promise<string>;
  readonly deleteLocal: (file: string) => Promise<void>;
  readonly openLocalFolder: () => Promise<void>;
  /** Shares the text in the cluster, as the ConfigMap `freelens-check-<name>` of the namespace. */
  readonly shareInCluster: (text: string, name: string, namespace: string) => Promise<void>;
  readonly unshareFromCluster: (namespace: string, name: string) => Promise<void>;
}

const sourceFile = (source: CheckSource, text: string): CheckSourceFile => {
  const parsed = parseCustomChecks(text, {
    maxBytes: source.type === "cluster" ? sharedTextLimitBytes : localTextLimitBytes,
  });

  return {
    source,
    text,
    problems: parsed.problems,
    checks: parsed.checks.map((spec) => customCheckDefinition(spec, source)),
  };
};

const customChecksInjectable = getInjectable({
  id: "cluster-custom-checks",
  instantiate: (di): CustomChecks => {
    const request = di.inject(requestFromChannelInjectionToken);
    const configMapApi = di.inject(configMapApiInjectable);
    const { configMaps } = di.inject(checkStoresInjectable);
    const localFiles = observable.box<readonly LocalCheckFile[]>([], { deep: false });
    const localDirectory = observable.box<string | undefined>(undefined);

    // Parsed once per text. The ConfigMap list changes with every ConfigMap of the cluster, so
    // a shared file is parsed again only when its own text does, and a run is not set off for nothing.
    const parsedSharedByKey = new Map<string, CheckSourceFile>();
    const parsedLocal = computed(() =>
      localFiles.get().map(({ file, text }) => sourceFile({ type: "local", file }, text)),
    );
    const sharedTexts = computed(() => {
      const shared: { configMap: (typeof configMaps.items)[number]; text: string }[] = [];

      for (const configMap of configMaps.items) {
        const text = (configMap as unknown as { data?: Partial<Record<string, string>> }).data?.[sharedCheckKey];

        if (text !== undefined && configMap.metadata.labels?.[sharedCheckLabel] === "true") {
          shared.push({ configMap, text });
        }
      }

      // Oldest first, so that a ConfigMap created later cannot push out the ones the cluster has relied on
      return shared.sort((left, right) =>
        (left.configMap.metadata.creationTimestamp ?? "").localeCompare(
          right.configMap.metadata.creationTimestamp ?? "",
        ),
      );
    });
    const parsedShared = computed(
      () => {
        const current = new Map<string, CheckSourceFile>();

        for (const { configMap, text } of sharedTexts.get().slice(0, maxSharedSources)) {
          const namespace = configMap.metadata.namespace ?? "";
          const key = `${namespace}/${configMap.metadata.name}`;
          const known = parsedSharedByKey.get(key);

          current.set(
            key,
            known?.text === text
              ? known
              : sourceFile({ type: "cluster", namespace, name: configMap.metadata.name }, text),
          );
        }

        parsedSharedByKey.clear();
        current.forEach((file, key) => parsedSharedByKey.set(key, file));

        return [...current.values()];
      },
      { equals: compareShallow },
    );
    const files = computed(() => [...parsedLocal.get(), ...parsedShared.get()], { equals: compareShallow });

    const reloadLocal = async () => {
      const { directory, files: loaded } = await request(listLocalChecksChannel);

      runInAction(() => {
        localDirectory.set(directory);
        localFiles.set(loaded);
      });
    };

    return {
      files,
      skippedSharedSources: computed(() => Math.max(0, sharedTexts.get().length - maxSharedSources)),
      definitions: computed(() => files.get().flatMap((file) => file.checks), { equals: compareShallow }),
      localDirectory: computed(() => localDirectory.get()),
      reloadLocal,
      saveLocal: async (text, name, file = checkFileName(name)) => {
        await request(saveLocalCheckChannel, { file, text });
        await reloadLocal();

        return file;
      },
      deleteLocal: async (file) => {
        await request(deleteLocalCheckChannel, { file });
        await reloadLocal();
      },
      openLocalFolder: () => request(openLocalChecksFolderChannel),
      shareInCluster: async (text, name, namespace) => {
        const configMapName = `freelens-check-${name}`.slice(0, 253);
        const body = {
          metadata: { name: configMapName, namespace, labels: { [sharedCheckLabel]: "true" } },
          data: { [sharedCheckKey]: text },
        };
        const existing = await configMapApi.get({ name: configMapName, namespace }).catch(() => null);

        if (existing) {
          await configMapApi.update({ name: configMapName, namespace }, body);
        } else {
          await configMapApi.create({ name: configMapName, namespace }, body);
        }
      },
      unshareFromCluster: async (namespace, name) => {
        await configMapApi.delete({ name, namespace });
      },
    };
  },
});

export default customChecksInjectable;
