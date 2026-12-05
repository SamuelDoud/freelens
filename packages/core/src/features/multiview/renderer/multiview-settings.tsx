/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { cssNames } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { computed, runInAction } from "mobx";
import { observer } from "mobx-react";
import { useState } from "react";
import navigateToCatalogInjectable from "../../../common/front-end-routing/routes/catalog/navigate-to-catalog.injectable";
import catalogEntityRegistryInjectable from "../../../renderer/api/catalog/entity/registry.injectable";
import { Checkbox } from "../../../renderer/components/checkbox";
import { Input } from "../../../renderer/components/input";
import { SettingLayout } from "../../../renderer/components/layout/setting-layout";
import { SubTitle } from "../../../renderer/components/layout/sub-title";
import navigateInjectable from "../../../renderer/navigation/navigate.injectable";
import queryParametersInjectable from "../../../renderer/routes/query-parameters.injectable";
import routePathParametersInjectable from "../../../renderer/routes/route-path-parameters.injectable";
import { duplicatesAmong, fingerprintOf } from "../../cluster/connection-guard/common/duplicate-connection";
import clustersInjectable from "../../cluster/storage/common/clusters.injectable";
import { SkillsPanel } from "../../skills/renderer/skills-panel";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import {
  defaultMultiViewLayout,
  multiViewLayouts,
  multiViewPath,
  newMultiViewId,
  paneRects,
  removedClusterIds,
} from "../common/multiview";
import multiViewSettingsRouteInjectable from "../common/multiview-settings-route.injectable";
import { newMultiViewClustersParameter } from "../common/navigate-to-multiview-settings.injectable";
import styles from "./multiview-settings.module.scss";
import pinMultiViewInjectable from "./pin-multiview.injectable";

import type { IComputedValue } from "mobx";

import type { Cluster } from "../../../common/cluster/cluster";
import type { NavigateToCatalog } from "../../../common/front-end-routing/routes/catalog/navigate-to-catalog.injectable";
import type { CatalogEntityRegistry } from "../../../renderer/api/catalog/entity/registry";
import type { Navigate } from "../../../renderer/navigation/navigate.injectable";
import type { UserPreferencesState } from "../../user-preferences/common/state.injectable";
import type { MultiView, MultiViewLayout } from "../common/multiview";
import type { PinMultiView } from "./pin-multiview.injectable";

interface Dependencies {
  multiviewId: IComputedValue<string | undefined>;
  startingClusterIds: IComputedValue<string[]>;
  state: UserPreferencesState;
  clusters: IComputedValue<Cluster[]>;
  navigate: Navigate;
  navigateToCatalog: NavigateToCatalog;
  pinMultiView: PinMultiView;
  /** The catalog lists the clusters that exist now; the cluster store also keeps those whose kubeconfig entry is gone. */
  entityRegistry: CatalogEntityRegistry;
}

interface Draft {
  name: string;
  clusterIds: string[];
  layout: MultiViewLayout;
  iconText: string;
  iconBackground: string;
}

const layoutHelp: Record<MultiViewLayout, string> = {
  combined:
    "One list of the objects of all the clusters, with a Cluster column and a Cluster filter that works like the namespace filter. Details and actions open in the object's own cluster.",
  columns: "Each cluster's own view, side by side.",
  rows: "Each cluster's own view, one above the other.",
  grid: "Each cluster's own view, in a grid.",
};

/** A small drawing of a layout: the list of Combined, or the panes of the others for three clusters. */
const LayoutPreview = ({ layout }: { layout: MultiViewLayout }) =>
  layout === "combined" ? (
    <div className={styles.preview}>
      <div className={styles.combinedPreview}>
        {[0, 1, 2, 3].map((row) => (
          <div key={row} className={styles.previewRow}>
            <span className={cssNames(styles.previewDot, styles[`cluster${row % 3}`])} />
            <span className={styles.previewLine} />
          </div>
        ))}
      </div>
    </div>
  ) : (
    <div className={styles.preview}>
      {paneRects(3, layout).map((rect, index) => (
        <span
          key={index}
          className={cssNames(styles.previewPane, styles[`cluster${index}`])}
          style={{ left: `${rect.left}%`, top: `${rect.top}%`, width: `${rect.width}%`, height: `${rect.height}%` }}
        />
      ))}
    </div>
  );

const move = <T,>(list: readonly T[], from: number, to: number): T[] => {
  const result = [...list];
  const [item] = result.splice(from, 1);

  result.splice(to, 0, item);

  return result;
};

const MultiViewForm = observer(
  ({
    existing,
    startingClusterIds,
    clusters,
    onSave,
    onDelete,
  }: {
    existing: MultiView | undefined;
    startingClusterIds: string[];
    clusters: Cluster[];
    onSave: (draft: Draft) => void;
    onDelete?: () => void;
  }) => {
    const [draft, setDraft] = useState<Draft>({
      name: existing?.name ?? "",
      clusterIds: [...(existing?.clusterIds ?? startingClusterIds)],
      layout: existing?.layout ?? defaultMultiViewLayout,
      iconText: existing?.iconText ?? "",
      iconBackground: existing?.iconBackground ?? "",
    });
    const [search, setSearch] = useState("");
    const update = (change: Partial<Draft>) => setDraft({ ...draft, ...change });
    const toggleCluster = (id: string, checked: boolean) =>
      update({
        clusterIds: checked ? [...draft.clusterIds, id] : draft.clusterIds.filter((clusterId) => clusterId !== id),
      });
    const byId = new Map(clusters.map((cluster) => [cluster.id, cluster]));
    const nameOf = (id: string) => byId.get(id)?.name.get() ?? `Removed cluster ${id}`;
    // Clusters removed since the multiview was made stay listed, to uncheck.
    const removed = removedClusterIds(
      draft.clusterIds,
      clusters.map(({ id }) => id),
    );
    const query = search.trim().toLowerCase();
    const unpicked = clusters.filter(
      (cluster) =>
        !draft.clusterIds.includes(cluster.id) &&
        (!query ||
          cluster.name.get().toLowerCase().includes(query) ||
          cluster.contextName.get().toLowerCase().includes(query)),
    );
    const duplicates = duplicatesAmong(draft.clusterIds, (id) => {
      const cluster = byId.get(id);

      return cluster && fingerprintOf(cluster.metadata);
    });
    const problem = !draft.name.trim() ? "Give it a name." : undefined;

    return (
      <div className="flex flex-col gap-5" data-testid="multiview-settings">
        <h2>{existing ? `Edit ${existing.name}` : "New multiview"}</h2>
        <p className="text-secondary">
          A multiview shows several clusters at once. It is pinned to the cluster bar and opened like a cluster.
        </p>
        <section>
          <SubTitle title="Name" />
          <Input
            theme="round-black"
            data-testid="multiview-name"
            value={draft.name}
            placeholder="Production"
            onChange={(name) => update({ name })}
          />
        </section>
        <section>
          <SubTitle title="Layout" />
          <div className={styles.layouts}>
            {multiViewLayouts.map(({ id, label }) => (
              <button
                type="button"
                key={id}
                className={cssNames(styles.layout, { [styles.selected]: draft.layout === id })}
                onClick={() => update({ layout: id })}
                data-testid={`multiview-layout-${id}`}
                aria-pressed={draft.layout === id}
              >
                <LayoutPreview layout={id} />
                <span>{label}</span>
              </button>
            ))}
          </div>
          <small className="hint" data-testid="multiview-layout-help">
            {layoutHelp[draft.layout]}
          </small>
        </section>
        <section>
          <SubTitle title="Clusters" />
          <small className="hint">
            {draft.layout === "combined"
              ? "The Cluster filter lists them in this order."
              : "The panes follow this order."}
          </small>
          <ol className={styles.picked} data-testid="multiview-picked">
            {draft.clusterIds.map((id, index) => (
              <li key={id} data-testid={`multiview-picked-${id}`}>
                <span className={styles.position}>{index + 1}</span>
                <span className={styles.pickedName}>{nameOf(id)}</span>
                {duplicates.has(id) && (
                  <span className={styles.duplicate} data-testid={`multiview-duplicate-warning-${id}`}>
                    {`Same cluster and user as ${nameOf(duplicates.get(id)!)}: only ${nameOf(duplicates.get(id)!)} connects`}
                  </span>
                )}
                <Icon
                  material="arrow_upward"
                  small
                  interactive={index > 0}
                  disabled={index === 0}
                  tooltip="Move up"
                  onClick={() => index > 0 && update({ clusterIds: move(draft.clusterIds, index, index - 1) })}
                  data-testid={`multiview-move-up-${id}`}
                />
                <Icon
                  material="arrow_downward"
                  small
                  interactive={index < draft.clusterIds.length - 1}
                  disabled={index === draft.clusterIds.length - 1}
                  tooltip="Move down"
                  onClick={() =>
                    index < draft.clusterIds.length - 1 &&
                    update({ clusterIds: move(draft.clusterIds, index, index + 1) })
                  }
                  data-testid={`multiview-move-down-${id}`}
                />
                <Icon
                  material="close"
                  small
                  interactive
                  tooltip={removed.includes(id) ? "Remove the removed cluster" : "Take out"}
                  onClick={() => toggleCluster(id, false)}
                  data-testid={`multiview-unpick-${id}`}
                />
              </li>
            ))}
            {draft.clusterIds.length === 0 && <li className={styles.none}>No clusters yet: pick them below.</li>}
          </ol>
          <Input
            theme="round-black"
            className={styles.search}
            data-testid="multiview-cluster-search"
            value={search}
            placeholder="Search clusters…"
            onChange={setSearch}
          />
          <div className={styles.candidates}>
            {unpicked.map((cluster) => (
              <div key={cluster.id} data-testid={`multiview-cluster-${cluster.id}`}>
                <Checkbox
                  label={
                    <span>
                      {cluster.name.get()}
                      {cluster.contextName.get() !== cluster.name.get() && (
                        <span className="text-secondary">{` · ${cluster.contextName.get()}`}</span>
                      )}
                    </span>
                  }
                  value={false}
                  onChange={(checked) => toggleCluster(cluster.id, checked)}
                />
              </div>
            ))}
            {unpicked.length === 0 && (
              <span className="text-secondary">{query ? "No cluster matches." : "Every cluster is picked."}</span>
            )}
          </div>
        </section>
        <div className={styles.iconRow}>
          <div className={styles.iconText}>
            <SubTitle title="Icon text" />
            <Input
              theme="round-black"
              data-testid="multiview-icon-text"
              value={draft.iconText}
              placeholder="The layout's icon"
              maxLength={40}
              onChange={(iconText) => update({ iconText })}
            />
          </div>
          <label className={styles.iconBackground}>
            <span>Background</span>
            <input
              type="color"
              data-testid="multiview-icon-background"
              value={draft.iconBackground || "#3d90ce"}
              onChange={(event) => update({ iconBackground: event.target.value })}
            />
          </label>
        </div>
        <div className="flex flex-row gap-3 items-center">
          <Button
            primary
            data-testid="multiview-save"
            label={existing ? "Save" : "Create"}
            disabled={Boolean(problem)}
            onClick={() => onSave(draft)}
          />
          {onDelete && <Button accent data-testid="multiview-delete" label="Delete" onClick={onDelete} />}
          {problem && <span className="text-secondary">{problem}</span>}
        </div>
      </div>
    );
  },
);

const NonInjectedMultiViewSettings = observer(
  ({
    multiviewId,
    startingClusterIds,
    state,
    clusters,
    navigate,
    navigateToCatalog,
    pinMultiView,
    entityRegistry,
  }: Dependencies) => {
    const id = multiviewId.get();
    const existing = id && id !== newMultiViewId ? state.multiviews.find((view) => view.id === id) : undefined;

    const save = (draft: Draft) => {
      const view: MultiView = {
        id: existing?.id ?? globalThis.crypto.randomUUID().slice(0, 8),
        name: draft.name.trim(),
        clusterIds: draft.clusterIds,
        layout: draft.layout,
        ...(draft.iconText.trim() ? { iconText: draft.iconText.trim() } : {}),
        ...(draft.iconBackground ? { iconBackground: draft.iconBackground } : {}),
      };

      runInAction(() => {
        state.multiviews = existing
          ? state.multiviews.map((other) => (other.id === view.id ? view : other))
          : [...state.multiviews, view];
      });

      if (!existing) {
        pinMultiView(view.id);
      }

      navigate(multiViewPath(view.id));
    };

    const remove = () => {
      runInAction(() => {
        state.multiviews = state.multiviews.filter((view) => view.id !== existing?.id);
      });
      navigateToCatalog();
    };

    return (
      <SettingLayout>
        {/* Keyed by the multiview, so that the form starts over for another one */}
        <MultiViewForm
          key={existing?.id ?? `${newMultiViewId}:${startingClusterIds.get().join(",")}`}
          existing={existing}
          startingClusterIds={startingClusterIds.get()}
          clusters={clusters.get().filter((cluster) => entityRegistry.getById(cluster.id))}
          onSave={save}
          onDelete={existing ? remove : undefined}
        />
        {existing && (
          <section className="mt-6" data-testid="multiview-skills">
            <SubTitle title="Skills" />
            <small className="hint">
              For every chat opened in this multiview. &quot;Generate skill&quot; is on the Skills page of one of its
              clusters.
            </small>
            <SkillsPanel context={{ multiviewId: existing.id, only: "multiview" }} />
          </section>
        )}
      </SettingLayout>
    );
  },
);

export const MultiViewSettings = withInjectables<Dependencies>(NonInjectedMultiViewSettings, {
  getProps: (di) => {
    const pathParameters = di.inject(routePathParametersInjectable, di.inject(multiViewSettingsRouteInjectable));
    const query = di.inject(queryParametersInjectable);

    return {
      multiviewId: computed(() => pathParameters.get().multiviewId),
      startingClusterIds: computed(() => (query.get()[newMultiViewClustersParameter] ?? "").split(",").filter(Boolean)),
      state: di.inject(userPreferencesStateInjectable),
      clusters: di.inject(clustersInjectable),
      navigate: di.inject(navigateInjectable),
      navigateToCatalog: di.inject(navigateToCatalogInjectable),
      pinMultiView: di.inject(pinMultiViewInjectable),
      entityRegistry: di.inject(catalogEntityRegistryInjectable),
    };
  },
});
