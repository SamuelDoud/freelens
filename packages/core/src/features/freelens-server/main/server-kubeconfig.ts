/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { delimiter } from "node:path";
import * as yaml from "js-yaml";

import type { FreelensServerMarker } from "../common/marker";

/**
 * A kubeconfig that holds only the cluster entry of the user's context, pointed at the server. Put
 * first in `KUBECONFIG`, its entry wins over the user's one of the same name, while the context and
 * the user, with their token, certificate or credential plugin, come from the user's kubeconfig.
 */
export const serverOverlay = (clusterName: string, marker: FreelensServerMarker): string =>
  yaml.dump({
    apiVersion: "v1",
    kind: "Config",
    clusters: [
      {
        name: clusterName,
        cluster: {
          server: marker.url,
          ...(marker.caBundle
            ? {
                "certificate-authority-data": Buffer.from(
                  marker.caBundle.endsWith("\n") ? marker.caBundle : `${marker.caBundle}\n`,
                ).toString("base64"),
              }
            : {}),
        },
      },
    ],
  });

/**
 * The arguments and `KUBECONFIG` of the proxy process: the user's kubeconfig alone, or the overlay
 * before it. The proxy reads `--kubeconfig` as one file, so with the overlay it reads the list in
 * `KUBECONFIG` instead.
 */
export const proxyKubeconfig = (kubeconfigPath: string, overlayPath: string | undefined) =>
  overlayPath
    ? { args: ["proxy"], env: { KUBECONFIG: `${overlayPath}${delimiter}${kubeconfigPath}` } }
    : { args: ["proxy", "--kubeconfig", kubeconfigPath], env: { KUBECONFIG: kubeconfigPath } };

/** A path that holds the list separator cannot be put in a `KUBECONFIG` list. */
export const canListKubeconfig = (kubeconfigPath: string) => !kubeconfigPath.includes(delimiter);
