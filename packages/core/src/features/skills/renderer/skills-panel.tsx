/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { showErrorNotificationInjectable, showInfoNotificationInjectable } from "@freelensapp/notifications";
import { cssNames } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { useEffect, useState } from "react";
import { Checkbox } from "../../../renderer/components/checkbox";
import { Input } from "../../../renderer/components/input";
import { DiffView } from "../../change-records/renderer/change-preview";
import openPathPickingDialogInjectable from "../../path-picking-dialog/renderer/pick-paths.injectable";
import { skillsActionChannel, skillsOverviewChannel } from "../common/channels";
import { generateTooltips } from "../common/generation-prompts";
import styles from "./skills-panel.module.scss";
import skillsRevisionInjectable from "./skills-revision.injectable";
import { UserSkillsSection } from "./user-skills-section";

import type { RequestFromChannel } from "@freelensapp/messaging";

import type { IObservableValue } from "mobx";

import type { OpenPathPickingDialog } from "../../path-picking-dialog/renderer/pick-paths.injectable";
import type {
  ScopeOverview,
  SharedSkillOverview,
  SkillDetails,
  SkillsAction,
  SkillsOverview,
  SkillsOverviewRequest,
} from "../common/channels";
import type { SkillProposal } from "../common/proposals";
import type { SkillScope, SkillSummary } from "../common/scopes";

export interface SkillsPanelProps {
  /** Whose skills: a cluster's (with the multiview it is shown in), or one scope's. */
  readonly context: SkillsOverviewRequest;
  /** Generate a skill of a scope, in a chat; only where a cluster can be surveyed. */
  readonly onGenerate?: (scope: SkillScope) => void;
  /** Refresh a generated skill, in a chat. */
  readonly onRefresh?: (scope: SkillScope, skill: SkillSummary) => void;
  /** Share a cluster skill in the cluster, as a ConfigMap; only in the cluster's frame. */
  readonly onShare?: (name: string, text: string, namespace: string) => Promise<void>;
  /** The cluster whose shared skills are trusted or not. */
  readonly clusterId?: string;
}

interface Dependencies {
  readonly requestFromChannel: RequestFromChannel;
  readonly revision: IObservableValue<number>;
  readonly pickPaths: OpenPathPickingDialog;
  readonly showError: (message: string) => void;
  readonly showInfo: (message: string) => void;
}

const sharedRereadMs = 60_000;

type Act = (
  action: SkillsAction,
) => Promise<{ details?: SkillDetails; name?: string; linksLeftOut?: number } | undefined>;

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString() : "");

const ProposalCard = ({ proposal, act }: { proposal: SkillProposal; act: Act }) => (
  <div className={styles.proposal} data-testid="skills-proposal">
    <div className={styles.proposalHeader}>
      <Icon small material="rate_review" />
      <strong>
        {proposal.before === undefined ? "New" : "Edit"}: {proposal.skill}
      </strong>
      <span className={styles.muted}>{proposal.reason}</span>
      <span className={styles.spacer} />
      <Button
        primary
        label="Approve"
        data-testid="skills-approve"
        onClick={() => act({ type: "decide", proposalId: proposal.id, approved: true })}
      />
      <Button
        outlined
        label="Reject"
        onClick={() => act({ type: "decide", proposalId: proposal.id, approved: false })}
      />
    </div>
    <div className={styles.muted}>
      {proposal.author} · {when(proposal.time)}
      {proposal.generatedOnly ? " · generated sections only" : ""}
    </div>
    <DiffView diff={proposal.diff} />
  </div>
);

const SkillEditor = ({
  scope,
  skill,
  act,
  onShare,
}: {
  scope: SkillScope;
  skill: SkillSummary;
  act: Act;
  onShare?: SkillsPanelProps["onShare"];
}) => {
  const [details, setDetails] = useState<SkillDetails>();
  const [text, setText] = useState("");
  const [diffOf, setDiffOf] = useState<string>();
  const [namespace, setNamespace] = useState("default");

  const load = async () => {
    const result = await act({ type: "read", scope, name: skill.name });

    if (result?.details) {
      setDetails(result.details);
      setText(result.details.text);
    }
  };

  useEffect(() => void load(), [skill.updated, skill.description, skill.problems.join()]);

  if (!details) {
    return <div className={styles.muted}>Loading…</div>;
  }

  const changed = text !== details.text;

  return (
    <div className={styles.editor} data-testid="skills-editor">
      <div className={styles.muted}>{details.path}</div>
      <textarea
        className={styles.text}
        value={text}
        spellCheck={false}
        rows={Math.min(30, Math.max(10, text.split("\n").length + 1))}
        onChange={(event) => setText(event.target.value)}
        data-testid="skills-editor-text"
      />
      {details.files.length > 0 && <div className={styles.muted}>Files: {details.files.join(", ")}</div>}
      <div className={styles.row}>
        <Button
          primary
          label="Save"
          disabled={!changed}
          data-testid="skills-save"
          onClick={async () => {
            if (await act({ type: "save", scope, name: skill.name, text })) await load();
          }}
        />
        {changed && <Button plain label="Discard" onClick={() => setText(details.text)} />}
        <Button
          outlined
          label="Undo last change"
          disabled={details.history.length === 0}
          data-testid="skills-undo"
          onClick={async () => {
            await act({ type: "undo", scope, name: skill.name });
            await load();
          }}
        />
        <Button outlined label="Open folder" onClick={() => act({ type: "open-folder", scope, name: skill.name })} />
        <Button accent label="Delete" onClick={() => act({ type: "delete", scope, name: skill.name })} />
        {onShare && scope.kind === "cluster" && (
          <span className={styles.share}>
            <Input theme="round-black" value={namespace} onChange={setNamespace} placeholder="Namespace" />
            <Button
              outlined
              label="Share in cluster"
              tooltip="Save it as a ConfigMap of this namespace, which others use once they trust it"
              onClick={() => void onShare(skill.name, details.text, namespace)}
            />
          </span>
        )}
      </div>
      <div className={styles.history}>
        <div className={styles.subtitle}>History</div>
        {details.history.length === 0 && <div className={styles.muted}>No changes recorded yet.</div>}
        {details.history.map((version) => (
          <div key={version.id} className={styles.version} data-testid="skills-version">
            <div className={styles.row}>
              <span>{when(version.time)}</span>
              <span className={styles.muted}>
                {version.author}: {version.reason}
              </span>
              <span className={styles.spacer} />
              <Button
                plain
                label={diffOf === version.id ? "Hide" : "Diff"}
                onClick={() => setDiffOf(diffOf === version.id ? undefined : version.id)}
              />
              {version.restorable && (
                <Button
                  plain
                  label="Restore"
                  onClick={async () => {
                    await act({ type: "restore", scope, name: skill.name, versionId: version.id });
                    await load();
                  }}
                />
              )}
            </div>
            {diffOf === version.id && <DiffView diff={version.diff} />}
          </div>
        ))}
      </div>
    </div>
  );
};

const SkillRow = ({
  scope,
  skill,
  act,
  onRefresh,
  onShare,
}: {
  scope: SkillScope;
  skill: SkillSummary;
  act: Act;
  onRefresh?: SkillsPanelProps["onRefresh"];
  onShare?: SkillsPanelProps["onShare"];
}) => {
  const [open, setOpen] = useState(false);

  return (
    <div className={styles.skill} data-testid={`skill-${skill.name}`}>
      <button type="button" className={styles.skillHeader} onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon small material={open ? "expand_more" : "chevron_right"} />
        <strong>{skill.name}</strong>
        {skill.generated && <span className={styles.badge}>generated</span>}
        {skill.source && (
          <span className={styles.badge} title={skill.source}>
            imported
          </span>
        )}
        <span className={styles.description}>{skill.description}</span>
      </button>
      {(skill.updated || skill.updatedFrom) && (
        <div className={styles.muted}>
          Updated {when(skill.updated)}
          {skill.updatedFrom ? ` by ${skill.updatedFrom}` : ""}
          {skill.source ? ` · ${skill.source}` : ""}
        </div>
      )}
      {skill.problems.length > 0 && (
        <div className={styles.problem}>
          <Icon small material="error" /> Not used by agents: {skill.problems.join(" ")}
        </div>
      )}
      {skill.drift && (
        <div className={styles.drift} data-testid="skills-drift">
          <Icon small material="update" /> The cluster changed: {skill.drift}
          {onRefresh && <Button plain label="Refresh" onClick={() => onRefresh(scope, skill)} />}
        </div>
      )}
      {open && <SkillEditor scope={scope} skill={skill} act={act} onShare={onShare} />}
    </div>
  );
};

const ScopeSection = ({
  overview,
  act,
  pickPaths,
  onGenerate,
  onRefresh,
  onShare,
}: {
  overview: ScopeOverview;
  act: Act;
  pickPaths: OpenPathPickingDialog;
} & Pick<SkillsPanelProps, "onGenerate" | "onRefresh" | "onShare">) => {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const { scope } = overview;
  const importFrom = (directory: boolean) =>
    pickPaths({
      message: directory ? "A skill folder, with a SKILL.md in it" : "A SKILL.md, or a zip archive of a skill folder",
      buttonLabel: "Import",
      properties: [directory ? "openDirectory" : "openFile"],
      ...(directory ? {} : { filters: [{ name: "Skills", extensions: ["md", "zip"] }] }),
      onPick: async ([path]) => {
        if (path) await act({ type: "import", scope, path });
      },
    });

  return (
    <section className={styles.scope} data-testid={`skills-scope-${scope.kind}`}>
      <div className={styles.scopeHeader}>
        <h3>{overview.label}</h3>
        <span className={styles.muted}>
          {scope.kind === "global"
            ? "every chat"
            : scope.kind === "multiview"
              ? "chats opened in its panes"
              : "chats on this cluster"}
        </span>
        <span className={styles.spacer} />
        {onGenerate && (
          <Button
            primary
            label="Generate skill"
            tooltip={generateTooltips[scope.kind]}
            data-testid={`skills-generate-${scope.kind}`}
            onClick={() => onGenerate(scope)}
          />
        )}
        <Button outlined label="New" data-testid={`skills-new-${scope.kind}`} onClick={() => setCreating(!creating)} />
        <Button outlined label="Import folder" onClick={() => importFrom(true)} />
        <Button outlined label="Import file" tooltip="A SKILL.md or a .zip" onClick={() => importFrom(false)} />
        <Button plain label="Open folder" onClick={() => act({ type: "open-folder", scope })} />
      </div>
      {creating && (
        <div className={styles.row}>
          <Input
            theme="round-black"
            placeholder="name, e.g. team-runbook"
            value={name}
            onChange={setName}
            data-testid="skills-new-name"
          />
          <Input
            theme="round-black"
            className={styles.grow}
            placeholder="What it covers and when to use it"
            value={description}
            onChange={setDescription}
          />
          <Button
            primary
            label="Create"
            disabled={!name.trim()}
            onClick={async () => {
              if (await act({ type: "create", scope, name: name.trim(), description })) {
                setCreating(false);
                setName("");
                setDescription("");
              }
            }}
          />
        </div>
      )}
      {overview.skills.map((skill) => (
        <SkillRow key={skill.name} scope={scope} skill={skill} act={act} onRefresh={onRefresh} onShare={onShare} />
      ))}
      <Checkbox
        label="Let agents update generated sections without asking"
        value={overview.autoUpdate}
        onChange={(enabled) => act({ type: "auto-update", scope, enabled })}
      />
    </section>
  );
};

const SharedSection = ({
  shared,
  clusterId,
  act,
}: {
  shared: readonly SharedSkillOverview[];
  clusterId: string;
  act: Act;
}) => {
  const [shown, setShown] = useState<string>();

  return (
    <section className={styles.scope} data-testid="skills-shared">
      <div className={styles.scopeHeader}>
        <h3>Shared in the cluster</h3>
        <span className={styles.muted}>ConfigMaps labelled freelens.app/skill: used only once you trust them</span>
      </div>
      {shared.map((skill) => {
        const key = `${skill.namespace}/${skill.configMap}`;

        return (
          <div key={key} className={styles.skill}>
            <div className={styles.row}>
              <Icon small material={skill.trust === "trusted" ? "verified_user" : "gpp_maybe"} />
              <strong>{skill.name || skill.configMap}</strong>
              <span className={styles.badge}>{skill.source}</span>
              <span className={cssNames(styles.badge, { [styles.warning]: skill.trust !== "trusted" })}>
                {skill.trust === "trusted"
                  ? "trusted"
                  : skill.trust === "changed"
                    ? "changed since you trusted it"
                    : "not trusted"}
              </span>
              <span className={styles.description}>{skill.description}</span>
              <span className={styles.spacer} />
              <Button
                plain
                label={shown === key ? "Hide" : "Show"}
                onClick={() => setShown(shown === key ? undefined : key)}
              />
              {skill.trust === "trusted" ? (
                <Button
                  outlined
                  label="Stop trusting"
                  onClick={() =>
                    act({ type: "trust", clusterId, namespace: skill.namespace, configMap: skill.configMap })
                  }
                />
              ) : (
                <Button
                  primary
                  label="Trust"
                  tooltip="Anyone who can write this ConfigMap can steer the agents: trust only what you have read"
                  onClick={() =>
                    act({
                      type: "trust",
                      clusterId,
                      namespace: skill.namespace,
                      configMap: skill.configMap,
                      hash: skill.hash,
                    })
                  }
                />
              )}
            </div>
            {skill.problems.length > 0 && <div className={styles.problem}>{skill.problems.join(" ")}</div>}
            {shown === key && <pre className={styles.preview}>{skill.text}</pre>}
          </div>
        );
      })}
    </section>
  );
};

const NonInjectedSkillsPanel = observer(
  ({
    context,
    onGenerate,
    onRefresh,
    onShare,
    clusterId,
    requestFromChannel,
    revision,
    pickPaths,
    showError,
    showInfo,
  }: SkillsPanelProps & Dependencies) => {
    const [overview, setOverview] = useState<SkillsOverview>();
    // Shared skills change in the cluster, which tells nobody: they are read again now and then.
    const [tick, setTick] = useState(0);
    const version = revision.get();

    useEffect(() => {
      const timer = setInterval(() => setTick((value) => value + 1), sharedRereadMs);

      return () => clearInterval(timer);
    }, []);

    useEffect(() => {
      let cancelled = false;

      void requestFromChannel(skillsOverviewChannel, context).then((next) => {
        if (!cancelled) setOverview(next);
      });

      return () => {
        cancelled = true;
      };
    }, [version, tick, context.clusterId, context.multiviewId, context.only]);

    const act: Act = async (action) => {
      const result = await requestFromChannel(skillsActionChannel, action);

      if (!result.ok) {
        showError(result.error);

        return undefined;
      }

      if (result.linksLeftOut) {
        showInfo(
          `${result.linksLeftOut} link${result.linksLeftOut === 1 ? "" : "s"} left out of the import: Freelens does not follow links.`,
        );
      }

      return result;
    };

    if (!overview) {
      return <div className={styles.muted}>Loading skills…</div>;
    }

    const noSkillsOfTheirOwn = overview.scopes.every((scope) => scope.skills.length === 0);
    const freelensSkills = new Set([
      ...overview.builtIn.map((skill) => skill.name),
      ...overview.scopes.flatMap((scope) =>
        scope.skills.filter((skill) => skill.problems.length === 0).map((skill) => skill.name),
      ),
      ...overview.shared.filter((skill) => skill.trust === "trusted").map((skill) => skill.name),
    ]);

    return (
      <div className={styles.panel} data-testid="skills-panel">
        {overview.user && (
          <UserSkillsSection overview={overview.user} freelensSkills={freelensSkills} act={act} pickPaths={pickPaths} />
        )}
        {noSkillsOfTheirOwn && (
          <div className={styles.muted} data-testid="skills-empty">
            Skills are notes your AI agents read when they help: how your clusters are laid out, your conventions,
            runbooks. Add one with New, import a folder or file, or let an agent write one with Generate skill.
          </div>
        )}
        {overview.proposals.length > 0 && (
          <section className={styles.scope} data-testid="skills-proposals">
            <div className={styles.scopeHeader}>
              <h3>To review ({overview.proposals.length})</h3>
            </div>
            {overview.proposals.map((proposal) => (
              <ProposalCard key={proposal.id} proposal={proposal} act={act} />
            ))}
          </section>
        )}
        {overview.scopes.map((scope) => (
          <ScopeSection
            key={scope.key}
            overview={scope}
            act={act}
            pickPaths={pickPaths}
            onGenerate={onGenerate}
            onRefresh={onRefresh}
            onShare={onShare}
          />
        ))}
        {clusterId && overview.shared.length > 0 && (
          <SharedSection shared={overview.shared} clusterId={clusterId} act={act} />
        )}
        {overview.builtIn.length > 0 && (
          <details className={styles.builtIn} data-testid="skills-built-in">
            <summary>Built in</summary>
            {overview.builtIn.map((skill) => (
              <div key={skill.name} className={styles.row}>
                <strong>{skill.name}</strong>
                <span className={styles.description}>{skill.description}</span>
              </div>
            ))}
          </details>
        )}
        {context.only !== "global" && (
          <div className={styles.muted}>
            Skills folder: {overview.folder} (change it in Preferences → AI). Each skill is a folder with a SKILL.md;
            edits made there apply at once.
          </div>
        )}
      </div>
    );
  },
);

export const SkillsPanel = withInjectables<Dependencies, SkillsPanelProps>(NonInjectedSkillsPanel, {
  getProps: (di, props) => ({
    ...props,
    requestFromChannel: di.inject(requestFromChannelInjectionToken),
    revision: di.inject(skillsRevisionInjectable),
    pickPaths: di.inject(openPathPickingDialogInjectable),
    showError: di.inject(showErrorNotificationInjectable),
    showInfo: di.inject(showInfoNotificationInjectable),
  }),
});
