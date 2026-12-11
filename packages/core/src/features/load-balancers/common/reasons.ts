/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** What the clouds' reason codes and states mean, in a sentence each, for the section and the AI tool. */
const meanings: Record<string, string> = {
  "Elb.RegistrationInProgress": "being registered with the load balancer",
  "Elb.InitialHealthChecking": "still in its first health checks",
  "Target.ResponseCodeMismatch": "the health check got an HTTP code it does not expect",
  "Target.Timeout": "the health checks timed out",
  "Target.FailedHealthChecks": "the health check could not connect, or got a malformed answer",
  "Elb.InternalError": "the health checks failed with an internal error of the load balancer",
  "Target.NotRegistered": "not registered with the target group",
  "Target.NotInUse": "no load balancer uses the target group, or its zone is not enabled for the load balancer",
  "Target.InvalidState": "the instance is stopped or terminated",
  "Target.IpUnusable": "the address is reserved for a load balancer",
  "Target.DeregistrationInProgress": "being deregistered (draining)",
  "Target.HealthCheckDisabled": "health checks are off for the target group",
  // Classic Load Balancer
  Instance: "the instance failed the health check",
  ELB: "the load balancer itself could not check the instance",
  // Google Cloud
  UNHEALTHY: "the health check failed",
  TIMEOUT: "the health check timed out",
  DRAINING: "being removed (draining)",
  UNKNOWN: "no health check has reached it",
};

export const meaningOf = (reason: string | undefined) => (reason ? meanings[reason] : undefined);

/** What the AWS load balancer states mean, when they are not `active`. */
const lbStates: Record<string, string> = {
  provisioning: "AWS is still setting it up",
  active_impaired: "it runs, but cannot scale or route in every zone",
  failed: "AWS could not set it up",
};

export const meaningOfLbState = (state: string | undefined) => (state ? lbStates[state] : undefined);
