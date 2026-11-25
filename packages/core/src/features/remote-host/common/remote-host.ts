/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** Where the remote host keeps the proxy binary unless the cluster says otherwise. */
export const defaultRemoteProxyPath = "~/.cache/freelens/bin/freelens-k8s-proxy";

/**
 * Whether a value can be given to ssh as its destination. It must not start with "-", which ssh
 * would read as an option (such as -oProxyCommand=…, which runs a command), and has no spaces.
 */
export const isValidRemoteHost = (host: string): boolean => /^[^\s-][^\s]*$/.test(host);
