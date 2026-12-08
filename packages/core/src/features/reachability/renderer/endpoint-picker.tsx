/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { useEffect, useState } from "react";
import { Select } from "../../../renderer/components/select";
import { formatEndpointSpec, parseEndpointText } from "../common/endpoint-text";
import { describeLabels, parseLabels } from "../common/selectors";
import styles from "./reachability.module.scss";

import type { EndpointSpec } from "../common/endpoint-text";
import type { ReachabilitySource } from "./reachability-source.injectable";

/** The pods offered by name in a namespace; more are reached by typing `namespace/pod`. */
const podsOffered = 500;

const types = [
  { value: "pod", label: "Pod" },
  { value: "labels", label: "Pod with labels" },
  { value: "address", label: "Address" },
] as const;

interface EndpointPickerProps {
  readonly id: string;
  readonly source: ReachabilitySource;
  readonly value: EndpointSpec | undefined;
  readonly onChange: (value: EndpointSpec | undefined) => void;
}

/** One end of a connection: a pod picked by namespace and name, a pod given by labels, or an address. */
export const EndpointPicker = ({ id, source, value, onChange }: EndpointPickerProps) => {
  const [type, setType] = useState<EndpointSpec["type"]>(value?.type ?? "pod");
  const [namespace, setNamespace] = useState(value && value.type !== "address" ? value.namespace : "");
  const [labelsText, setLabelsText] = useState(value?.type === "labels" ? describeLabels(value.labels) : "");
  const [address, setAddress] = useState(value?.type === "address" ? value.cidr : "");
  const [pods, setPods] = useState<{ names: string[]; more: number; error?: string }>();

  // Set from outside, such as a cell of the matrix: show it.
  useEffect(() => {
    if (!value) return;

    setType(value.type);
    if (value.type !== "address") setNamespace(value.namespace);
    if (value.type === "labels") setLabelsText(describeLabels(value.labels));
    if (value.type === "address") setAddress(value.cidr);
  }, [value && formatEndpointSpec(value)]);

  useEffect(() => {
    if (type !== "pod" || !namespace) return undefined;

    let current = true;

    setPods(undefined);
    source
      .listPods(namespace, podsOffered)
      .then(({ pods: list, more }) => {
        if (current) setPods({ names: list.map((pod) => pod.metadata.name).sort(), more });
      })
      .catch((error: Error) => {
        if (current) setPods({ names: [], more: 0, error: error.message });
      });

    return () => {
      current = false;
    };
  }, [type, namespace]);

  const namespaces = source.namespaces().map((name) => ({ value: name, label: name }));
  const selectedPod = value?.type === "pod" ? value.name : "";

  return (
    <div className={styles.picker} data-testid={id}>
      <Select
        id={`${id}-type`}
        themeName="lens"
        className={styles.pickerType}
        options={types.map((option) => ({ ...option }))}
        value={type}
        onChange={(option) => {
          setType(option?.value ?? "pod");
          onChange(undefined);
        }}
      />
      {type === "address" ? (
        <input
          aria-label="Address"
          className={styles.address}
          placeholder="an IP or a range, e.g. 10.0.0.0/8"
          value={address}
          onChange={(event) => {
            setAddress(event.target.value);
            const parsed = parseEndpointText(event.target.value);

            onChange(parsed?.type === "address" ? parsed : undefined);
          }}
          data-testid={`${id}-address`}
        />
      ) : (
        <>
          <Select
            id={`${id}-namespace`}
            themeName="lens"
            className={styles.pickerNamespace}
            placeholder="Namespace"
            options={namespaces}
            value={namespace || null}
            onChange={(option) => {
              const next = option?.value ?? "";

              setNamespace(next);

              if (type === "labels" && next)
                onChange({ type: "labels", namespace: next, labels: parseLabels(labelsText) ?? {} });
              else onChange(undefined);
            }}
          />
          {type === "pod" ? (
            <Select
              id={`${id}-pod`}
              themeName="lens"
              className={styles.pickerPod}
              placeholder={namespace ? (pods ? (pods.error ?? "Pod") : "Loading pods…") : "Pod"}
              isDisabled={!namespace}
              isLoading={Boolean(namespace) && !pods}
              options={(pods?.names ?? []).map((name) => ({ value: name, label: name }))}
              value={selectedPod || null}
              noOptionsMessage={() => (pods?.more ? `Only the first ${podsOffered} pods are offered` : "No pods")}
              onChange={(option) =>
                onChange(option?.value && namespace ? { type: "pod", namespace, name: option.value } : undefined)
              }
            />
          ) : (
            <input
              aria-label="Labels"
              className={styles.labels}
              placeholder="labels, e.g. app=web, tier=api"
              value={labelsText}
              onChange={(event) => {
                setLabelsText(event.target.value);
                const labels = parseLabels(event.target.value);

                onChange(namespace && labels ? { type: "labels", namespace, labels } : undefined);
              }}
              data-testid={`${id}-labels`}
            />
          )}
        </>
      )}
    </div>
  );
};
