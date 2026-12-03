/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** What "New check" opens the editor with: a short explanation and a real check to change. */
export const newCheckTemplate = `# A check of your own: Freelens runs it over every object of the kinds in resources, and lists
# each object for which problem is true. Change this example; the panel beside the editor tests it
# against this cluster as you type. "Write a check with AI" knows the format too.
apiVersion: freelens.app/v1alpha1
kind: Check
metadata:
  name: pods-restarting-often
spec:
  title: Pod restarting often
  severity: warning
  remedy: The container keeps crashing or failing its liveness probe. Read the log of its previous run.
  resources: [Pod]
  problems: >-
    object.?status.?containerStatuses.orValue([]).filter(c, c.restartCount > 10)
      .map(c, "Container " + c.name + " restarted " + string(c.restartCount) + " times")
`;
