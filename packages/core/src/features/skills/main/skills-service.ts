/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { createHash } from "node:crypto";
import { wrapClusterData } from "../../ai-chat/common/cluster-data";
import { unifiedLineDiff } from "../../change-records/common/object-diff";
import { builtInSkills } from "../common/built-in-skills";
import { describeDrift } from "../common/drift";
import { skillInstructions } from "../common/instructions";
import { proposedSkillText } from "../common/proposals";
import { globalScope, layerSkills, scopeKey, scopeLabel, scopesOf } from "../common/scopes";
import {
  changesOnlyGeneratedSections,
  generatedSections,
  mapGeneratedSections,
  newSkillText,
  parseSkill,
  skillMetadataKeys,
  withSkillMetadata,
} from "../common/skill-document";
import { defaultUserSkillsSettings, maxUserSkillFolders } from "../common/user-skills";
import { SkillChangedError } from "./skills-library";

import type { SharedSkillOverview, SkillRefreshInterval, SkillsOverview, SkillVersionView } from "../common/channels";
import type { ClusterFingerprint } from "../common/drift";
import type { SkillEditRequest, SkillProposal } from "../common/proposals";
import type { SkillContext, SkillScope, SkillSummary } from "../common/scopes";
import type { UserSkillSummary, UserSkillsOverview, UserSkillsSettings } from "../common/user-skills";
import type { LocalSkill, SkillsLibrary } from "./skills-library";
import type { UserSkillsLibrary } from "./user-skills-library";

/** A skill in a ConfigMap of a cluster. */
export interface SharedSkill {
  readonly namespace: string;
  readonly configMap: string;
  readonly text: string;
}

/** What Freelens keeps about skills besides the skills themselves, in its own data folder. */
export interface SkillsState {
  readonly folder?: string;
  readonly refreshInterval: SkillRefreshInterval;
  /** By scope key: whether agents may save changes of generated sections without asking. */
  readonly autoUpdate: Readonly<Record<string, boolean>>;
  /** By cluster id, then `namespace/configMap`: the hash of the shared text the user trusts. */
  readonly trusted: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** By skill key, then cluster id: the shape of the cluster when its generated sections were written. */
  readonly baselines: Readonly<Record<string, Readonly<Record<string, ClusterFingerprint>>>>;
  /** By skill key: when a scheduled refresh last started, in epoch milliseconds. */
  readonly refreshed: Readonly<Record<string, number>>;
  readonly proposals: readonly SkillProposal[];
  /** "Use my skills": the skills of the user's own skill folders. */
  readonly userSkills?: UserSkillsSettings;
}

export const defaultSkillsState: SkillsState = {
  refreshInterval: "weekly",
  autoUpdate: {},
  trusted: {},
  baselines: {},
  refreshed: {},
  proposals: [],
};

export interface SkillsServiceDependencies {
  readonly library: SkillsLibrary;
  /** The reader of the user's own skill folders; without it, "Use my skills" offers nothing. */
  readonly userLibrary?: UserSkillsLibrary;
  readonly loadState: () => SkillsState;
  readonly saveState: (state: SkillsState) => void;
  /** The skills shared in a cluster's ConfigMaps; empty when the cluster cannot be read. */
  readonly sharedSkills: (clusterId: string) => Promise<readonly SharedSkill[]>;
  readonly notifyChanged: () => void;
  readonly now: () => Date;
  readonly newId: () => string;
  /** The home folder, for showing the user's folders as ~/… */
  readonly home?: () => string;
}

/** Who proposes a change, and whether a user is there to approve it in the chat. */
export interface ProposalOrigin {
  readonly author: string;
  readonly clusterIds: readonly string[];
}

export type ProposeResult =
  | { readonly kind: "error"; readonly text: string }
  | { readonly kind: "saved"; readonly proposal: SkillProposal }
  | { readonly kind: "pending"; readonly proposal: SkillProposal };

const maxPendingProposals = 50;
const maxHistoryDiff = 20_000;

export const skillKey = (scope: SkillScope, name: string) => `${scopeKey(scope)}/${name}`;

/** A text's lines for a diff; none for a skill that does not exist. */
const linesOf = (text: string | undefined) => (text === undefined ? [] : text.split("\n"));

export const hashText = (text: string) => createHash("sha256").update(text).digest("hex");

const summaryOf = (text: string, name: string, origin: SkillSummary["origin"], label: string): SkillSummary => {
  const parsed = parseSkill(text, name);
  const { metadata } = parsed.frontMatter;

  return {
    name,
    description: parsed.frontMatter.description,
    origin,
    label,
    generated: generatedSections(parsed.body).length > 0,
    problems: parsed.problems,
    ...(metadata[skillMetadataKeys.source] ? { source: metadata[skillMetadataKeys.source] } : {}),
    ...(metadata[skillMetadataKeys.updated] ? { updated: metadata[skillMetadataKeys.updated] } : {}),
    ...(metadata[skillMetadataKeys.updatedFrom] ? { updatedFrom: metadata[skillMetadataKeys.updatedFrom] } : {}),
  };
};

/** Generated sections are written by agents from what a cluster says, so a reader gets them as data. */
const markGeneratedSections = (text: string, name: string) =>
  mapGeneratedSections(
    text,
    ({ id, content }) =>
      `\n${wrapClusterData(content.replace(/^\n|\n$/g, ""), `generated section ${id} of the skill ${name}, written by an agent from the cluster`)}\n`,
  );

const localSummary = (skill: LocalSkill, scope: SkillScope): SkillSummary => {
  const summary = summaryOf(skill.text, skill.name, scope.kind, scopeLabel(scope));

  return skill.problem ? { ...summary, problems: [skill.problem] } : summary;
};

/**
 * The user's skills as the agents and the views use them: the layered list a chat gets, reading
 * one on demand, the changes agents propose and the user decides, trust in shared skills, and
 * whether generated skills still match their clusters.
 */
export class SkillsService {
  private state: SkillsState;
  private readonly decisions = new Map<string, (approved: boolean) => void>();
  private readonly decided = new Map<string, Promise<boolean>>();
  /** By cluster id: its latest shape, as its frame reported it, with when. */
  private readonly fingerprints = new Map<string, { fingerprint: ClusterFingerprint; time: number }>();

  constructor(private readonly dependencies: SkillsServiceDependencies) {
    this.state = { ...defaultSkillsState, ...dependencies.loadState() };
  }

  get settings(): SkillsState {
    return this.state;
  }

  /** The skills folder changed outside Freelens: the views and the next turns read it again. */
  notifyFolderChanged() {
    this.dependencies.notifyChanged();
  }

  /** The skills of a chat in this context, of each name the most specific one. */
  async catalog(context: SkillContext): Promise<SkillSummary[]> {
    const [user, local, shared] = await Promise.all([
      this.userSkills(),
      Promise.all(scopesOf(context).map((scope) => this.summaries(scope))),
      this.shared(context.cluster.id),
    ]);

    return layerSkills([...user, ...builtInSkills.map((skill) => skill.summary), ...local.flat(), ...shared]);
  }

  /** "Use my skills" as set; off by default. */
  get userSkillsSettings(): UserSkillsSettings {
    return this.state.userSkills ?? defaultUserSkillsSettings;
  }

  /** The folders "Use my skills" reads: as listed, or until the user changes the list, the suggested ones that exist. */
  async userSkillFolders(): Promise<string[]> {
    const listed = this.userSkillsSettings.folders;

    return listed ? [...listed] : ((await this.dependencies.userLibrary?.suggested()) ?? []);
  }

  /** The skills of the user's own skill folders, while "Use my skills" is on; nothing is read while it is off. */
  private async userSkills(): Promise<UserSkillSummary[]> {
    const library = this.dependencies.userLibrary;

    if (!library || !this.userSkillsSettings.enabled) {
      return [];
    }

    return (await library.list(await this.userSkillFolders())).flatMap((folder) => folder.skills);
  }

  async userSkillsOverview(): Promise<UserSkillsOverview> {
    const library = this.dependencies.userLibrary;
    const { enabled } = this.userSkillsSettings;
    const paths = await this.userSkillFolders();
    const folders =
      library && enabled
        ? await library.list(paths)
        : await Promise.all(
            paths.map(async (path) => ({ path, exists: (await library?.exists(path)) ?? false, skills: [], more: 0 })),
          );
    const suggestions = ((await library?.suggested()) ?? []).filter((path) => !paths.includes(path));

    return { enabled, folders, suggestions, home: this.dependencies.home?.() ?? "" };
  }

  /** Turns "Use my skills" on or off, or sets its folders. Turned on, the folders it reads are kept as they are then. */
  async setUserSkills(changes: { readonly enabled?: boolean; readonly folders?: readonly string[] }) {
    const current = this.userSkillsSettings;
    const folders = changes.folders ?? current.folders ?? (changes.enabled ? await this.userSkillFolders() : undefined);

    this.update({
      userSkills: {
        enabled: changes.enabled ?? current.enabled,
        ...(folders ? { folders: [...new Set(folders)].slice(0, maxUserSkillFolders) } : {}),
      },
    });
    this.notifyUserSkillsChanged();
  }

  /** What the user's own skill folders hold now, for telling a change; nothing while "Use my skills" is off. */
  async userSkillsSignature(): Promise<string> {
    const library = this.dependencies.userLibrary;

    return library && this.userSkillsSettings.enabled ? library.signature(await this.userSkillFolders()) : "";
  }

  /** The user's own skill folders changed: the views and the next turns read them again. */
  notifyUserSkillsChanged() {
    this.dependencies.userLibrary?.invalidate();
    this.dependencies.notifyChanged();
  }

  /** What a chat's instructions say about its skills. */
  async instructions(context: SkillContext): Promise<string> {
    return skillInstructions(context, await this.catalog(context));
  }

  /** A skill's text for an agent, or one of its files, by the name the chat's list gives. */
  async read(context: SkillContext, name: string, file?: string): Promise<string> {
    const skill = (await this.catalog(context)).find((candidate) => candidate.name === name);

    if (!skill) {
      throw new Error(`There is no skill ${name}. The skills are listed in your instructions.`);
    }

    if (skill.origin === "builtin") {
      if (file) throw new Error(`The skill ${name} has no other files.`);

      return builtInSkills.find((candidate) => candidate.summary.name === name)?.text ?? "";
    }

    if (skill.origin === "user") {
      const userSkill = skill as UserSkillSummary;

      if (file) {
        return this.dependencies.userLibrary?.readFile(userSkill, file) ?? "";
      }

      const read = await this.dependencies.userLibrary?.read(userSkill);

      return [
        read?.text ?? "",
        ...(read && read.files.length > 0
          ? [`\n[Files of this skill, read with read_skill(name, file): ${read.files.join(", ")}]`]
          : []),
      ].join("");
    }

    if (skill.origin === "shared") {
      if (file) throw new Error(`The shared skill ${name} has no other files.`);

      const shared = skill as SharedSkillOverview;

      return wrapClusterData(
        await this.sharedText(context.cluster.id, shared),
        `the skill ${name}, shared in the ConfigMap ${shared.namespace}/${shared.configMap}`,
      );
    }

    const scope = scopesOf(context).find((candidate) => candidate.kind === skill.origin) ?? globalScope;

    if (file) {
      return this.dependencies.library.readSkillFile(scope, name, file);
    }

    const local = await this.dependencies.library.read(scope, name);
    const files = await this.dependencies.library.files(scope, name);

    return [
      markGeneratedSections(local?.text ?? "", name),
      ...(files.length > 0 ? [`\n[Files of this skill, read with read_skill(name, file): ${files.join(", ")}]`] : []),
    ].join("");
  }

  /**
   * An agent's change of a skill. Saved at once when the scope lets agents update generated
   * sections and the change touches nothing else; otherwise it waits for the user.
   */
  async propose(
    scope: SkillScope,
    name: string,
    request: SkillEditRequest & { reason: string },
    origin: ProposalOrigin,
  ): Promise<ProposeResult> {
    let current: string | undefined;

    try {
      current = (await this.dependencies.library.read(scope, name))?.text;
    } catch (error) {
      return { kind: "error", text: error instanceof Error ? error.message : String(error) };
    }

    const result = proposedSkillText(name, current, request);

    if ("error" in result) {
      return { kind: "error", text: result.error };
    }

    const time = this.dependencies.now().toISOString();
    const after = withSkillMetadata(result.text, {
      [skillMetadataKeys.updated]: time,
      [skillMetadataKeys.updatedFrom]: origin.author,
    });
    const proposal: SkillProposal = {
      id: this.dependencies.newId(),
      scope,
      skill: name,
      ...(current !== undefined ? { before: current } : {}),
      after,
      diff: unifiedLineDiff(linesOf(current), linesOf(after)),
      reason: request.reason,
      author: origin.author,
      time,
      generatedOnly: current !== undefined && changesOnlyGeneratedSections(current, after),
      clusterIds: [...origin.clusterIds],
      state: "pending",
    };

    if (proposal.generatedOnly && this.state.autoUpdate[scopeKey(scope)]) {
      try {
        await this.apply(proposal, `${origin.author}, without asking (generated sections only)`);
      } catch (error) {
        return { kind: "error", text: error instanceof Error ? error.message : String(error) };
      }

      return { kind: "saved", proposal: { ...proposal, state: "approved" } };
    }

    const others = this.state.proposals.filter(
      (other) => !(skillKey(other.scope, other.skill) === skillKey(scope, name) && other.author === origin.author),
    );

    if (others.length >= maxPendingProposals) {
      return {
        kind: "error",
        text: `${maxPendingProposals} changes wait for review on the Skills page; nothing was saved. Tell the user to review them there.`,
      };
    }

    for (const replaced of this.state.proposals.filter((other) => !others.includes(other))) {
      this.settle(replaced.id, false);
    }

    this.update({ proposals: [...others, proposal] });
    this.dependencies.notifyChanged();

    return { kind: "pending", proposal };
  }

  /** Settles when the user decides a proposal, wherever they do: whether it was saved. */
  decision(proposalId: string): Promise<boolean> {
    let promise = this.decided.get(proposalId);

    if (!promise && !this.state.proposals.some((proposal) => proposal.id === proposalId)) {
      return Promise.resolve(false);
    }

    if (!promise) {
      promise = new Promise<boolean>((resolve) => this.decisions.set(proposalId, resolve));
      this.decided.set(proposalId, promise);
    }

    return promise;
  }

  /** Whether the change was saved; undefined when the proposal was not waiting any more, because it was decided elsewhere. */
  async decide(proposalId: string, approved: boolean): Promise<boolean | undefined> {
    const proposal = this.state.proposals.find((candidate) => candidate.id === proposalId);

    if (!proposal) {
      // Nobody can decide it now: a chat still waiting is told it was not saved.
      this.settle(proposalId, false);

      return undefined;
    }

    this.update({ proposals: this.state.proposals.filter((candidate) => candidate !== proposal) });

    let saved = false;

    try {
      if (approved) {
        try {
          await this.apply(proposal, `${proposal.author}, approved by you`, { text: proposal.before });
        } catch (error) {
          if (error instanceof SkillChangedError) {
            throw new Error(
              `The skill ${proposal.skill} changed since the agent proposed this; ask it to propose it again.`,
            );
          }

          throw error;
        }

        saved = true;
      }
    } finally {
      this.settle(proposalId, saved);
      this.dependencies.notifyChanged();
    }

    return saved;
  }

  /** A chat waiting for a proposal learns whether the change was saved. */
  private settle(proposalId: string, saved: boolean) {
    this.decisions.get(proposalId)?.(saved);
    this.decisions.delete(proposalId);
    this.decided.delete(proposalId);
  }

  pending(scopes: readonly SkillScope[]): SkillProposal[] {
    const keys = new Set(scopes.map(scopeKey));

    return this.state.proposals.filter((proposal) => keys.has(scopeKey(proposal.scope)));
  }

  /** The skills of one scope's folder, the invalid ones too, with how their clusters drifted. */
  async summaries(scope: SkillScope): Promise<SkillSummary[]> {
    const skills = await this.dependencies.library.list(scope);

    return skills.map((skill) => this.withDrift(scope, localSummary(skill, scope)));
  }

  async overview(scopes: readonly SkillScope[], context: SkillContext | undefined): Promise<SkillsOverview> {
    const library = this.dependencies.library;
    const overviews = await Promise.all(
      scopes.map(async (scope) => ({
        scope,
        key: scopeKey(scope),
        label: scopeLabel(scope),
        directory: await library.scopeDirectory(scope),
        autoUpdate: Boolean(this.state.autoUpdate[scopeKey(scope)]),
        skills: await this.summaries(scope),
      })),
    );

    return {
      folder: library.directory,
      refreshInterval: this.state.refreshInterval,
      scopes: overviews,
      builtIn: builtInSkills.map((skill) => skill.summary),
      shared: context ? await this.shared(context.cluster.id) : [],
      proposals: this.pending(scopes),
      // Where the global skills are shown: the Skills page of a cluster and Preferences → AI.
      ...(scopes.some((scope) => scope.kind === "global") ? { user: await this.userSkillsOverview() } : {}),
    };
  }

  async details(scope: SkillScope, name: string) {
    const library = this.dependencies.library;
    const skill = await library.read(scope, name);

    if (!skill) {
      throw new Error(`There is no skill ${name}.`);
    }

    const history: SkillVersionView[] = (await library.history(scope, name)).map((version) => ({
      id: version.id,
      time: version.time,
      author: version.author,
      reason: version.reason,
      diff: unifiedLineDiff(linesOf(version.before), linesOf(version.after)).slice(0, maxHistoryDiff),
      restorable: version.after !== undefined,
    }));

    return { text: skill.text, path: skill.path, files: await library.files(scope, name), history };
  }

  async save(scope: SkillScope, name: string, text: string, reason = "Edited in Freelens") {
    const { problems } = parseSkill(text, name);

    if (problems.length > 0) {
      throw new Error(problems.join(" "));
    }

    await this.dependencies.library.write(scope, name, text, { author: "you", reason });
    this.dependencies.notifyChanged();
  }

  async create(scope: SkillScope, name: string, description: string) {
    if (await this.dependencies.library.read(scope, name)) {
      throw new Error(`There is a skill ${name} in this scope already.`);
    }

    await this.save(
      scope,
      name,
      newSkillText(name, description, "# Instructions\n\nWrite what an agent should know or do.\n"),
      "Created in Freelens",
    );
  }

  async remove(scope: SkillScope, name: string) {
    await this.dependencies.library.remove(scope, name, { author: "you", reason: "Deleted in Freelens" });
    this.dependencies.notifyChanged();
  }

  async undo(scope: SkillScope, name: string) {
    await this.dependencies.library.undo(scope, name, "you");
    this.dependencies.notifyChanged();
  }

  async restore(scope: SkillScope, name: string, versionId: string) {
    await this.dependencies.library.restore(scope, name, versionId, "you");
    this.dependencies.notifyChanged();
  }

  async importSkill(scope: SkillScope, path: string) {
    const imported = await this.dependencies.library.importFrom(scope, path, "you");

    this.dependencies.notifyChanged();

    return imported;
  }

  setAutoUpdate(scope: SkillScope, enabled: boolean) {
    this.update({ autoUpdate: { ...this.state.autoUpdate, [scopeKey(scope)]: enabled } });
    this.dependencies.notifyChanged();
  }

  setFolder(folder: string) {
    this.update({ folder });
    this.dependencies.notifyChanged();
  }

  setRefreshInterval(refreshInterval: SkillRefreshInterval) {
    this.update({ refreshInterval });
    this.dependencies.notifyChanged();
  }

  trust(clusterId: string, namespace: string, configMap: string, hash: string | undefined) {
    const forCluster = { ...this.state.trusted[clusterId] };

    if (hash) {
      forCluster[`${namespace}/${configMap}`] = hash;
    } else {
      delete forCluster[`${namespace}/${configMap}`];
    }

    this.update({ trusted: { ...this.state.trusted, [clusterId]: forCluster } });
    this.dependencies.notifyChanged();
  }

  /** A cluster frame reported its cluster's shape: generated skills of its scopes may now show drift. */
  observeCluster(clusterId: string, fingerprint: ClusterFingerprint) {
    const known = this.fingerprints.get(clusterId);

    this.fingerprints.set(clusterId, { fingerprint, time: this.dependencies.now().getTime() });

    if (!known || describeDrift(known.fingerprint, fingerprint) || describeDrift(fingerprint, known.fingerprint)) {
      this.dependencies.notifyChanged();
    }
  }

  /** The clusters whose frames reported their shape within the last `withinMs`: the connected ones. */
  connectedClusters(withinMs: number): string[] {
    const now = this.dependencies.now().getTime();

    return [...this.fingerprints].filter(([, { time }]) => now - time <= withinMs).map(([clusterId]) => clusterId);
  }

  markRefreshStarted(scope: SkillScope, name: string) {
    this.update({ refreshed: { ...this.state.refreshed, [skillKey(scope, name)]: this.dependencies.now().getTime() } });
  }

  private withDrift(scope: SkillScope, summary: SkillSummary): SkillSummary {
    const baselines = this.state.baselines[skillKey(scope, summary.name)];

    if (!summary.generated || !baselines) {
      return summary;
    }

    const drift = Object.entries(baselines)
      .map(([clusterId, baseline]) => {
        const current = this.fingerprints.get(clusterId)?.fingerprint;

        return current && describeDrift(baseline, current);
      })
      .filter(Boolean)
      .join("; ");

    return drift ? { ...summary, drift } : summary;
  }

  private async apply(proposal: SkillProposal, author: string, expectBefore?: { text: string | undefined }) {
    await this.dependencies.library.write(
      proposal.scope,
      proposal.skill,
      proposal.after,
      { author, reason: proposal.reason },
      expectBefore,
    );

    if (generatedSections(proposal.after).length > 0) {
      const baselines: Record<string, ClusterFingerprint> = {
        ...this.state.baselines[skillKey(proposal.scope, proposal.skill)],
      };

      for (const clusterId of proposal.clusterIds) {
        const known = this.fingerprints.get(clusterId);

        if (known) baselines[clusterId] = known.fingerprint;
      }

      this.update({ baselines: { ...this.state.baselines, [skillKey(proposal.scope, proposal.skill)]: baselines } });
    }

    this.dependencies.notifyChanged();
  }

  private async shared(clusterId: string): Promise<SharedSkillOverview[]> {
    const trusted = this.state.trusted[clusterId] ?? {};

    return (await this.dependencies.sharedSkills(clusterId)).map((skill) => {
      const hash = hashText(skill.text);
      const parsed = parseSkill(skill.text);
      const name = parsed.frontMatter.name;
      const where = `ConfigMap ${skill.namespace}/${skill.configMap}`;
      const known = trusted[`${skill.namespace}/${skill.configMap}`];

      return {
        ...summaryOf(skill.text, name, "shared", `Shared in ${where}`),
        source: where,
        namespace: skill.namespace,
        configMap: skill.configMap,
        text: skill.text,
        hash,
        trust: known === hash ? "trusted" : known ? "changed" : "untrusted",
      };
    });
  }

  /** The text of a shared skill, only as the user trusted it: it may have changed since the list was made. */
  private async sharedText(clusterId: string, shared: SharedSkillOverview) {
    const skill = (await this.dependencies.sharedSkills(clusterId)).find(
      (candidate) => candidate.namespace === shared.namespace && candidate.configMap === shared.configMap,
    );

    if (!skill || hashText(skill.text) !== this.state.trusted[clusterId]?.[`${shared.namespace}/${shared.configMap}`]) {
      throw new Error(
        `The shared skill ${shared.name} changed since the user trusted it; it is not used until they trust it again.`,
      );
    }

    return skill.text;
  }

  private update(changes: Partial<SkillsState>) {
    this.state = { ...this.state, ...changes };
    this.dependencies.saveState(this.state);
  }
}
