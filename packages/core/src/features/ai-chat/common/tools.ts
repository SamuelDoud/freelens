/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/**
 * What a tool does: `read` reads the cluster, `navigate` drives the Freelens window, and `change`
 * changes the cluster. Change tools are given to the model only while the chat allows changes.
 */
export type AiToolAccess = "read" | "navigate" | "change";

/**
 * What a tool needs to be offered: an optional view the user has turned on, or something the
 * chat's cluster has, such as GPU nodes.
 */
export type AiToolFeature = "trafficMap" | "reachability" | "gpus";

export interface AiToolSpec {
  readonly name: string;
  readonly access: AiToolAccess;
  readonly description: string;
  readonly feature?: AiToolFeature;
  /** A JSON Schema object for the arguments. */
  readonly inputSchema: {
    readonly type: "object";
    readonly properties: Record<string, unknown>;
    readonly required?: readonly string[];
    readonly additionalProperties?: boolean;
  };
}

const kindProperties = {
  kind: { type: "string", description: 'The kind, e.g. "Pod", "Deployment", or a custom resource kind.' },
  apiGroup: {
    type: "string",
    description: 'The API group, when the kind is ambiguous (e.g. "apps"); omit it for the core group.',
  },
};

const objectProperties = {
  ...kindProperties,
  name: { type: "string" },
  namespace: { type: "string", description: "The namespace of a namespaced object." },
};

const overrideLock = {
  overrideLock: {
    type: "boolean",
    description: "Only when the user, told that someone else holds a lock on the object, said to change it anyway.",
  },
};

export const aiTools: readonly AiToolSpec[] = [
  {
    name: "get_current_view",
    access: "read",
    description:
      "What the user is looking at in Freelens: the path of the view, the selected namespaces, the quick search, and the object whose details are open.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_resource_kinds",
    access: "read",
    description: "The kinds of resources the cluster serves, with their API group, version and scope.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "Keep only kinds whose name or group contains this." } },
      additionalProperties: false,
    },
  },
  {
    name: "list_resources",
    access: "read",
    description:
      "List objects of a kind as a compact table (name, namespace, age, and status for common kinds: ready, status, restarts for pods). " +
      "Filter and sort here, not by reading the rows: every object of the kind is filtered and sorted first, and only then cut to the row limit, " +
      "so a question such as the pods that restarted or are not ready gets all of them whatever the size of the namespace.",
    inputSchema: {
      type: "object",
      properties: {
        ...kindProperties,
        namespace: { type: "string", description: "Only this namespace; omit for all namespaces." },
        labelSelector: { type: "string" },
        fieldSelector: { type: "string", description: 'e.g. "status.phase!=Running" or "spec.nodeName=node-1".' },
        nameContains: { type: "string" },
        minRestarts: {
          type: "number",
          description: "Only objects whose containers restarted at least this many times in total (pods).",
        },
        status: {
          type: "string",
          description:
            'Only these values of the status column (or, for kinds without one, of the conditions that hold), comma-separated, any case: "CrashLoopBackOff,Error", "Pending", "NotReady", "Ready".',
        },
        statusNot: { type: "string", description: 'Leave out these values of the status column: "Running,Completed".' },
        notReady: {
          type: "boolean",
          description:
            "Only objects that are not fully ready: fewer ready than wanted (pods, workloads), or a NotReady node.",
        },
        sortBy: {
          type: "string",
          enum: ["name", "restarts", "newest", "oldest", "status"],
          description:
            'The order of the rows: "restarts" puts the most restarts first. Default: as the API lists them.',
        },
        limit: { type: "number", description: "At most this many rows (default 100, at most 500)." },
      },
      required: ["kind"],
      additionalProperties: false,
    },
  },
  {
    name: "get_resource",
    access: "read",
    description: "One object as YAML, without managed fields. Secret values are redacted.",
    inputSchema: {
      type: "object",
      properties: objectProperties,
      required: ["kind", "name"],
      additionalProperties: false,
    },
  },
  {
    name: "get_events",
    access: "read",
    description: "Recent events, newest first, optionally only those about one object.",
    inputSchema: {
      type: "object",
      properties: {
        namespace: { type: "string" },
        kind: { type: "string", description: "The kind of the object the events are about." },
        name: { type: "string", description: "The name of the object the events are about." },
        warningsOnly: { type: "boolean" },
        limit: { type: "number", description: "At most this many events (default 50)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_pod_logs",
    access: "read",
    description: "The last lines of a pod container's log.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        namespace: { type: "string" },
        container: { type: "string", description: "Required when the pod has more than one container." },
        tailLines: { type: "number", description: "Default 100, at most 1000." },
        previous: { type: "boolean", description: "The log of the previous, terminated container." },
      },
      required: ["name", "namespace"],
      additionalProperties: false,
    },
  },
  {
    name: "list_check_findings",
    access: "read",
    description:
      "What the Freelens checks find in the cluster: objects with a known problem (failing containers, Services without pods, missing references, expiring certificates, and the user's own checks), most severe first, with each check's remedy.",
    inputSchema: {
      type: "object",
      properties: {
        severity: { type: "string", enum: ["critical", "warning", "info"], description: "Only this severity." },
        namespace: { type: "string", description: "Only objects of this namespace." },
        check: { type: "string", description: "Only the findings of the check with this id." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "control_plane_health",
    access: "read",
    description:
      "The health of the cluster's control plane: API server request rate, errors and latency, flow control, storage size and latency, scheduler queue, controller-manager work queues, admission webhooks and the readiness checks, over a window, with the provider, which sources were available and why the others were not. Call it when the cluster is slow, requests fail or time out, pods stay Pending, or before an upgrade.",
    inputSchema: {
      type: "object",
      properties: {
        window: { type: "string", enum: ["15m", "1h", "6h", "24h", "7d"], description: "Default 1h." },
        component: {
          type: "string",
          enum: ["apiserver", "flowcontrol", "storage", "scheduler", "controller-manager", "webhooks", "health"],
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "gpu_health",
    access: "read",
    feature: "gpus",
    description:
      "The cluster's GPUs: inventory by model, how many are allocated and busy, per GPU its utilisation, memory, temperature, power, throttling, XID and ECC errors, the pods that hold GPUs but leave them idle, the pods Pending for want of GPUs, GPU nodes without a metrics exporter, and which metric sources are available and why not. Without arguments for the whole cluster; `node` for one node, `namespace` for its pods, `namespace` with `pod` for one pod. Call it when GPU workloads are slow, fail, stay Pending, or to find GPUs that are wasted.",
    inputSchema: {
      type: "object",
      properties: {
        node: { type: "string", description: "A node's name." },
        namespace: { type: "string" },
        pod: { type: "string", description: "A pod's name; needs namespace." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "load_balancer_health",
    access: "read",
    description:
      "Why a load balancer is unhealthy: for a Service of type LoadBalancer, an Ingress or a Gateway, its address and the implementation that gives it (MetalLB, kube-vip, Cilium, a cloud), why it has no address when it is pending, its ready endpoints and the nodes they run on with the Local traffic policy, ports no pod declares, failing load-balancer readiness gates, the Gateway's and its listeners' conditions, the controller's Service behind an Ingress or a Gateway, recent events, and, on EKS and GKE, the cloud load balancer's state and each target's health with the reason, mapped to pods and nodes. Call it when traffic from outside the cluster fails, times out or reaches only some pods, or an address stays pending.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["Service", "Ingress", "Gateway"] },
        namespace: { type: "string" },
        name: { type: "string" },
      },
      required: ["kind", "namespace", "name"],
      additionalProperties: false,
    },
  },
  {
    name: "recent_changes",
    access: "read",
    description:
      "What changed and what went wrong about a workload, a pod or a whole namespace in the last minutes, oldest first: rollouts with their image, env, resource and command changes, scaling, Helm release revisions, Freelens change records, writes to the ConfigMaps and Secrets it uses (never their values), container restarts and OOM kills, Warning events, node trouble. It names the changes that came just before the first problem. Call it first when something broke or started failing: what changed shortly before trouble began is the likeliest cause. Omit name for the whole namespace.",
    inputSchema: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          description:
            'The kind: "Deployment", "StatefulSet", "DaemonSet", "CronJob", "Pod"; other kinds get their Events and change records.',
        },
        namespace: { type: "string" },
        name: { type: "string", description: "Omit for everything in the namespace." },
        windowMinutes: { type: "number", description: "How far back, in minutes (default 60, at most 10080, 7 days)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "gateway_route_for",
    access: "read",
    feature: "trafficMap",
    description:
      "Which Gateway API HTTPRoute serves a request, by the precedence the specification sets: for each Gateway listener that takes the host, the winning route and rule, its backends and whether each can take traffic (missing Service or port, missing ReferenceGrant), the route's status conditions, and the candidates that lost with why. Call it when a host or path reaches the wrong backend, or gets a 404 or a 500.",
    inputSchema: {
      type: "object",
      properties: {
        host: {
          type: "string",
          description:
            'The host, optionally with a port or a scheme that sets it: "shop.example.com", "shop.example.com:8443", "https://shop.example.com". Without either, every port that takes the host.',
        },
        path: { type: "string", description: 'The path, optionally with a query: "/cart?id=1". Default "/".' },
        method: { type: "string", description: "The HTTP method. Default GET." },
        headers: {
          type: "object",
          additionalProperties: { type: "string" },
          description: 'The request headers that matter, by name: {"x-env": "canary"}.',
        },
      },
      required: ["host"],
      additionalProperties: false,
    },
  },
  {
    name: "network_reachability",
    access: "read",
    feature: "reachability",
    description:
      "Whether a connection is allowed by the cluster's network policies (NetworkPolicy, and AdminNetworkPolicy, Cilium and Calico policies where the cluster serves them): the verdict, the policies that select the source for egress and the destination for ingress, the rule that decides or why no rule allows it, and what is not evaluated. It says what the policies allow, and whether the cluster's network plugin enforces them. Call it when a connection between pods times out or is refused, or to see what a policy change would affect.",
    inputSchema: {
      type: "object",
      properties: {
        from: {
          type: "string",
          description:
            'The source: a pod "namespace/name", a pod given by labels "namespace:app=web,tier=api", a pod of a namespace with no labels "namespace", or an address or range "203.0.113.7", "10.0.0.0/8". Give the name or labels of a pod of a workload to check that workload.',
        },
        to: { type: "string", description: "The destination, in the same forms as from." },
        port: {
          type: "integer",
          description:
            "The port on the destination pod (a Service's targetPort). Default: each port the destination's containers declare.",
        },
        protocol: { type: "string", enum: ["TCP", "UDP", "SCTP"], description: "Default TCP." },
      },
      required: ["from", "to"],
      additionalProperties: false,
    },
  },
  {
    name: "get_check_guide",
    access: "read",
    description:
      "How to write a Freelens check, a YAML rule with CEL expressions that the Checks page runs over the cluster's objects: the format, the variables, the pitfalls and examples. Read it before writing or fixing a check.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "test_check",
    access: "read",
    description:
      "Validate a Freelens check and run it over the cluster's objects of its kinds, changing nothing: the problems that make it invalid, or the findings it gives and the objects it could not evaluate. Test until it is valid and evaluates without errors.",
    inputSchema: {
      type: "object",
      properties: { yaml: { type: "string", description: "The check, as YAML." } },
      required: ["yaml"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_check",
    access: "navigate",
    description:
      "Put a tested check in the editor of the Freelens Checks page, where the user reviews it and decides whether to save it or share it in the cluster. Call it once the check is right, instead of asking the user to copy YAML.",
    inputSchema: {
      type: "object",
      properties: { yaml: { type: "string", description: "The check, as YAML." } },
      required: ["yaml"],
      additionalProperties: false,
    },
  },
  {
    name: "read_skill",
    access: "read",
    description:
      "Read a skill listed in your instructions: a guide the user keeps for you (their clusters' layout, conventions, runbooks) or one built into Freelens. With file, read one of the files the skill refers to, e.g. references/runbook.md.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "The skill's name, as listed." },
        file: { type: "string", description: "A file of the skill, relative to its folder." },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_skill_edit",
    access: "read",
    description:
      "Propose a new skill or a change of one, for the user to review as a diff and approve; nothing is saved before that, except changes of generated sections in a scope where the user allows them. Give either the whole new SKILL.md as content, or edits that each replace text occurring exactly once. Use it when you learned something lasting that a skill should record, or found a skill wrong or out of date.",
    inputSchema: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          enum: ["global", "multiview", "cluster"],
          description:
            "Where the skill applies: every cluster, the multiview the chat was opened in, or the chat's cluster.",
        },
        skill: { type: "string", description: "The skill's name: lowercase letters, digits and single hyphens." },
        content: {
          type: "string",
          description:
            "The whole new SKILL.md, with its front matter (name, description); or only the body, which keeps the front matter.",
        },
        edits: {
          type: "array",
          items: {
            type: "object",
            properties: { old: { type: "string" }, new: { type: "string" } },
            required: ["old", "new"],
            additionalProperties: false,
          },
          description: "Replacements in the current SKILL.md, instead of content.",
        },
        description: {
          type: "string",
          description: "The description of a new skill whose content has no front matter.",
        },
        reason: { type: "string", description: "Why, in a line; the user sees it with the diff." },
      },
      required: ["scope", "skill", "reason"],
      additionalProperties: false,
    },
  },
  {
    name: "survey_cluster",
    access: "read",
    description:
      "A bounded summary of the whole cluster for writing a skill about it: version and nodes; namespaces with their owners and naming groups; workloads per namespace; labels in common use; ingress hosts and classes; storage classes; the monitoring, logging and GitOps tools found; the check findings that recur. Counts and samples only, whatever the size of the cluster.",
    inputSchema: {
      type: "object",
      properties: {
        cluster: {
          type: "string",
          description: "In a chat opened in a multiview: the name of another cluster of the multiview to survey.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "open_view",
    access: "navigate",
    description:
      'Open the list view of a kind in the Freelens window, or one of the views "cluster-overview", "control-plane" (its overview; its parts are "control-plane-api-server", "control-plane-flow-control", "control-plane-storage", "control-plane-scheduler", "control-plane-controller-manager", "control-plane-webhooks"), "workloads-overview", "helm-releases", "helm-charts", "port-forwards", "traffic-map" (the graph of Gateways, routes, Services and Ingresses), "reachability" (what the network policies let through), "gpus" (the GPUs of a cluster that has GPU nodes).',
    inputSchema: {
      type: "object",
      properties: {
        ...kindProperties,
        view: { type: "string", description: "A named view instead of a kind." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "show_details",
    access: "navigate",
    description: "Open the details panel of one object in the Freelens window.",
    inputSchema: {
      type: "object",
      properties: objectProperties,
      required: ["kind", "name"],
      additionalProperties: false,
    },
  },
  {
    name: "select_namespaces",
    access: "navigate",
    description: "Select the namespaces the Freelens lists show; an empty list selects all namespaces.",
    inputSchema: {
      type: "object",
      properties: { namespaces: { type: "array", items: { type: "string" } } },
      required: ["namespaces"],
      additionalProperties: false,
    },
  },
  {
    name: "set_search",
    access: "navigate",
    description: "Set the quick search text of the list view; an empty text clears it.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "set_advanced_search",
    access: "navigate",
    description:
      'Replace the advanced search conditions of a kind\'s list view and open it. Fields: "name", "namespace", "labels" (key=value), "annotations", "owner" (Kind/name), "age", "any"; Pods also "status", "controlledBy", "node", "ip", "qos", "image", and the numbers "restarts", "cpuRequest", "cpuLimit", "memoryRequest", "memoryLimit"; Events "type", "reason", "message", "lastSeen". Conditions on one field are ORed, different fields ANDed, negated ones always ANDed. Text operators: exactly, startsWith, contains, regex. Time operators for age/lastSeen: on, before, after (a local date-time like 2026-11-14T09:00) and olderThan, newerThan (a duration like 30m, 2h, 3d, 1w). Number operators: moreThan, lessThan, exactly (a count for restarts, or a Kubernetes quantity like 500m, 2, 512Mi, 1Gi) and isSet (no value).',
    inputSchema: {
      type: "object",
      properties: {
        ...kindProperties,
        conditions: {
          type: "array",
          items: {
            type: "object",
            properties: {
              field: { type: "string" },
              operator: { type: "string" },
              value: { type: "string" },
              negate: { type: "boolean" },
            },
            required: ["field", "operator", "value"],
          },
        },
      },
      required: ["kind", "conditions"],
      additionalProperties: false,
    },
  },
  {
    name: "scale_workload",
    access: "change",
    description: "Set the replicas of a Deployment, StatefulSet or ReplicaSet.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["Deployment", "StatefulSet", "ReplicaSet"] },
        name: { type: "string" },
        namespace: { type: "string" },
        replicas: { type: "number" },
        ...overrideLock,
      },
      required: ["kind", "name", "namespace", "replicas"],
      additionalProperties: false,
    },
  },
  {
    name: "restart_workload",
    access: "change",
    description: "Restart the pods of a Deployment, StatefulSet or DaemonSet with a rolling restart.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["Deployment", "StatefulSet", "DaemonSet"] },
        name: { type: "string" },
        namespace: { type: "string" },
        ...overrideLock,
      },
      required: ["kind", "name", "namespace"],
      additionalProperties: false,
    },
  },
  {
    name: "delete_resource",
    access: "change",
    description: "Delete one object.",
    inputSchema: {
      type: "object",
      properties: { ...objectProperties, ...overrideLock },
      required: ["kind", "name"],
      additionalProperties: false,
    },
  },
  {
    name: "patch_resource",
    access: "change",
    description:
      'Patch one object. patchType "merge" takes a JSON merge patch object, "strategic" a strategic merge patch object (built-in kinds only), "json" a JSON Patch array.',
    inputSchema: {
      type: "object",
      properties: {
        ...objectProperties,
        patchType: { type: "string", enum: ["merge", "strategic", "json"] },
        patch: { description: "The patch: an object, or an array for a JSON Patch." },
        ...overrideLock,
      },
      required: ["kind", "name", "patchType", "patch"],
      additionalProperties: false,
    },
  },
  {
    name: "set_node_schedulable",
    access: "change",
    description: "Cordon (schedulable false) or uncordon (schedulable true) a node. It does not drain the node.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, schedulable: { type: "boolean" }, ...overrideLock },
      required: ["name", "schedulable"],
      additionalProperties: false,
    },
  },
];

/** The tool of a chat of several clusters that names them. */
export const listClustersTool: AiToolSpec = {
  name: "list_clusters",
  access: "read",
  description:
    "The clusters this chat covers, by the names the other tools take as `cluster`, and whether each is connected.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};

export const findAiTool = (name: string) =>
  name === listClustersTool.name ? listClustersTool : aiTools.find((tool) => tool.name === name);

const noFeatures: ReadonlySet<AiToolFeature> = new Set();

/** Whether a tool is offered: one that reads an optional view only while the user has it on. */
export const isAiToolOffered = (tool: AiToolSpec, features: ReadonlySet<AiToolFeature> = noFeatures) =>
  !tool.feature || features.has(tool.feature);

/** The tools the model is given: the change tools only while the chat allows changes, the tools of an optional view only while it is on. */
export const getAvailableAiTools = (allowChanges: boolean, features: ReadonlySet<AiToolFeature> = noFeatures) =>
  aiTools.filter((tool) => (allowChanges || tool.access !== "change") && isAiToolOffered(tool, features));

/**
 * The tools of a chat: for a chat of several clusters, each takes the cluster it reads or changes
 * as `cluster`, and `list_clusters` names them. The tools that drive the window are left out there:
 * the clusters' own views are not shown in a Combined multiview.
 */
export const getChatAiTools = (
  allowChanges: boolean,
  clusterNames?: readonly string[],
  features: ReadonlySet<AiToolFeature> = noFeatures,
): AiToolSpec[] => {
  const tools = getAvailableAiTools(allowChanges, features);

  if (!clusterNames) {
    return [...tools];
  }

  const cluster = {
    type: "string",
    enum: [...clusterNames],
    description: `The cluster to use, one of: ${clusterNames.join(", ")}. Without it the tool asks which.`,
  };

  return [
    listClustersTool,
    ...tools
      .filter((tool) => tool.access !== "navigate")
      .map((tool) => ({
        ...tool,
        inputSchema: { ...tool.inputSchema, properties: { cluster, ...tool.inputSchema.properties } },
      })),
  ];
};

/**
 * The cluster a tool call of a chat of several clusters names, by name or id, and the call's
 * arguments without it; or what to answer when it names none of them.
 */
export const resolveToolCluster = (
  clusters: readonly { readonly id: string; readonly name: string }[],
  args: unknown,
): { clusterId: string; args: Record<string, unknown> } | { error: string } => {
  const { cluster, ...rest } = (typeof args === "object" && args !== null ? args : {}) as Record<string, unknown>;
  const names = clusters.map(({ name }) => `"${name}"`).join(", ");

  if (typeof cluster !== "string" || !cluster) {
    return {
      error: `Which cluster? This chat covers ${names}: call the tool again with \`cluster\` set to one of them.`,
    };
  }

  const match = clusters.find(({ id, name }) => name === cluster || id === cluster);

  return match
    ? { clusterId: match.id, args: rest }
    : { error: `There is no cluster "${cluster}" in this chat. It covers ${names}.` };
};
