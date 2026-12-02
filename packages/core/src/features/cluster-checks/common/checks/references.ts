/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { isLoaded } from "../finding";
import { namesOf, raw } from "./shared";

import type { CheckDefinition, Finding } from "../finding";

interface Reference {
  readonly kind: "ConfigMap" | "Secret";
  readonly name: string;
  readonly where: string;
}

/** The ConfigMaps and Secrets a pod spec needs: optional references left out, as the kubelet does. */
export const requiredReferences = (spec: any): Reference[] => {
  const references: Reference[] = [];
  const add = (kind: Reference["kind"], ref: { name?: string; optional?: boolean } | undefined, where: string) => {
    if (ref?.name && ref.optional !== true) {
      references.push({ kind, name: ref.name, where });
    }
  };

  for (const volume of spec?.volumes ?? []) {
    add("ConfigMap", volume.configMap, `volume ${volume.name}`);
    add(
      "Secret",
      volume.secret && { name: volume.secret.secretName, optional: volume.secret.optional },
      `volume ${volume.name}`,
    );

    for (const source of volume.projected?.sources ?? []) {
      add("ConfigMap", source.configMap, `volume ${volume.name}`);
      add("Secret", source.secret, `volume ${volume.name}`);
    }
  }

  for (const container of [...(spec?.initContainers ?? []), ...(spec?.containers ?? [])]) {
    for (const env of container.env ?? []) {
      add("ConfigMap", env.valueFrom?.configMapKeyRef, `container ${container.name}`);
      add("Secret", env.valueFrom?.secretKeyRef, `container ${container.name}`);
    }

    for (const envFrom of container.envFrom ?? []) {
      add("ConfigMap", envFrom.configMapRef, `container ${container.name}`);
      add("Secret", envFrom.secretRef, `container ${container.name}`);
    }
  }

  for (const pullSecret of spec?.imagePullSecrets ?? []) {
    // A missing pull secret is not fatal: a public image pulls without it. It still says something is off.
    add("Secret", pullSecret, "imagePullSecrets");
  }

  return references;
};

export const referenceChecks: CheckDefinition[] = [
  {
    id: "pod-missing-reference",
    title: "Pod refers to a missing ConfigMap or Secret",
    severity: "warning",
    remedy:
      "The pod mounts or reads a ConfigMap or Secret that does not exist. A container that needs it cannot start, and one running now fails when it restarts. Create it, or mark the reference optional.",
    run: (inputs, finding) => {
      const known = { ConfigMap: isLoaded(inputs, "configMaps"), Secret: isLoaded(inputs, "secrets") };

      // Neither list loaded, in the background say: nothing can be missing from it.
      if (!known.ConfigMap && !known.Secret) {
        return [];
      }

      const names = { ConfigMap: namesOf(inputs.configMaps), Secret: namesOf(inputs.secrets) };

      return inputs.pods.flatMap((pod): Finding[] => {
        if (["Succeeded", "Failed"].includes(raw(pod).status?.phase)) {
          return [];
        }

        const missing = requiredReferences(raw(pod).spec).filter(
          ({ kind, name }) => known[kind] && !names[kind].has(`${pod.metadata.namespace}/${name}`),
        );
        const seen = new Set<string>();
        // The first place a name is needed is the one reported, once.
        const unique = missing.filter(({ kind, name }) => !seen.has(`${kind}/${name}`) && seen.add(`${kind}/${name}`));

        return unique.map(({ kind, name, where }) => finding(pod, `${kind} ${name} does not exist (${where})`));
      });
    },
  },
];
