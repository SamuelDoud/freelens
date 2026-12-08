/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { cssNames } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { Checkbox } from "../../../renderer/components/checkbox";
import { InlineRenameInput } from "../../../renderer/components/inline-rename/inline-rename-input";
import { MarkdownViewer } from "../../../renderer/components/markdown-viewer";
import { Select } from "../../../renderer/components/select";
import currentlyInClusterFrameInjectable from "../../../renderer/routes/currently-in-cluster-frame.injectable";
import { metersOf, SpendMeter } from "../../ai-spending/renderer/spend-meter-view";
import aiSpendingMirrorInjectable from "../../ai-spending/renderer/spending-mirror.injectable";
import { DiffView } from "../../change-records/renderer/change-preview";
import navigateToSkillsInjectable from "../../skills/common/navigate-to-skills.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { aiCliSignInLabel, isAiCliAvailable } from "../common/discovery";
import { modelsFor } from "../common/models";
import { defaultAiChatPreferences, isOpenAiConfigured } from "../common/preferences";
import {
  aiCliProviderIds,
  aiProviderIds,
  aiProviderLabels,
  isAiCliProviderId,
  openAiEfforts,
} from "../common/providers";
import styles from "./ai-chat-view.module.scss";
import aiChatMirrorInjectable from "./chat-mirror.injectable";
import aiDiscoveryMirrorInjectable from "./discovery.injectable";

import type { AiSpendingMirror } from "../../ai-spending/renderer/spending-mirror.injectable";
import type { UserPreferencesState } from "../../user-preferences/common/state.injectable";
import type { AiChangeDetails, AiChatItem, AiChatSnapshot } from "../common/chat-state";
import type { AiChatPlacement } from "../common/preferences";
import type { AiProviderId } from "../common/providers";
import type { AiChatMirror } from "./chat-mirror.injectable";
import type { AiDiscoveryMirror } from "./discovery.injectable";

export interface AiChatViewProps {
  chatId: string;
}

interface Dependencies {
  mirror: AiChatMirror;
  discovery: AiDiscoveryMirror;
  preferencesState: UserPreferencesState;
  spending: AiSpendingMirror;
  /** Opens the Skills page, where a chat in a cluster frame can. */
  openSkills?: () => void;
}

const defaultOption = "";

const placements: { placement: AiChatPlacement; icon: string; tooltip: string }[] = [
  { placement: "bottom", icon: "call_to_action", tooltip: "Show at the bottom" },
  { placement: "right", icon: "vertical_split", tooltip: "Show at the right" },
  { placement: "window", icon: "open_in_new", tooltip: "Open in its own window" },
];

/**
 * The model choices: "default" (no model flag) unless the CLI lists a "default" model of its own,
 * which then stands for it, the reported models, and a model typed in that is not among them.
 */
export const modelOptions = (models: readonly { id: string; name: string }[], current: string) => [
  ...(models.some((model) => model.id === "default") ? [] : [{ value: defaultOption, label: "default" }]),
  ...models.map((model) => ({ value: model.id, label: model.name })),
  ...(current && current !== "default" && !models.some((model) => model.id === current)
    ? [{ value: current, label: current }]
    : []),
];

const summarizeArgs = (args: unknown) =>
  args && typeof args === "object"
    ? Object.entries(args as Record<string, unknown>)
        .map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`)
        .join(" ")
    : "";

/** What a change's dry run said, who holds a lock on it, and its diff, below its approval. */
const ChangeDetailsView = ({ details }: { details: AiChangeDetails }) => (
  <div className={styles.changeDetails} data-testid="ai-chat-change-details">
    {details.locks?.map((lock) => (
      <div key={lock} className={cssNames(styles.changeNotice, styles.denied)}>
        <Icon small material="lock" /> {lock}
      </div>
    ))}
    {details.conflict && <div className={cssNames(styles.changeNotice, styles.unavailable)}>{details.conflict}</div>}
    <div className={cssNames(styles.changeNotice, styles[details.dryRun.result])} data-testid="ai-chat-dry-run">
      {details.dryRunText}
    </div>
    {details.diff && <DiffView diff={details.diff} />}
  </div>
);

// Memoized: items are never changed in place, so a new message leaves the others, whose markdown is
// costly to render, as they are.
const ChatItemView = memo(
  ({
    item,
    decide,
    allowSpending,
  }: {
    item: AiChatItem;
    decide: (itemId: string, approved: boolean) => void;
    allowSpending: (itemId: string) => void;
  }) => {
    switch (item.kind) {
      case "user":
        return <div className={cssNames(styles.message, styles.user)}>{item.text}</div>;
      case "assistant":
        return <MarkdownViewer className={cssNames(styles.message, styles.assistant)} markdown={item.text} />;
      case "tool":
        return (
          <details className={cssNames(styles.tool, styles[item.status])} data-testid="ai-chat-tool">
            <summary>
              <Icon
                small
                material={item.status === "running" ? "hourglass_empty" : item.status === "done" ? "check" : "error"}
              />
              <code>{item.name}</code> <span className={styles.args}>{summarizeArgs(item.args)}</span>
            </summary>
            {item.output && <pre>{item.output}</pre>}
          </details>
        );
      case "approval":
        return (
          <div className={styles.approval} data-testid="ai-chat-approval">
            <Icon small material="gpp_maybe" />
            <span>
              Change: <strong>{item.description}</strong>
            </span>
            {item.state === "pending" ? (
              <>
                <Button primary label="Approve" onClick={() => decide(item.id, true)} data-testid="ai-chat-approve" />
                <Button outlined label="Reject" onClick={() => decide(item.id, false)} />
              </>
            ) : (
              <span className={styles.approvalState}>{item.state}</span>
            )}
            {item.details && <ChangeDetailsView details={item.details} />}
          </div>
        );
      case "notice":
        return <div className={cssNames(styles.notice, styles[item.tone])}>{item.text}</div>;
      case "spend-limit":
        return (
          <div className={styles.approval} data-testid="ai-chat-spend-limit">
            <Icon small material="savings" />
            <span>{item.text}</span>
            {item.state === "pending" ? (
              <Button
                outlined
                label="Allow this chat to continue"
                onClick={() => allowSpending(item.id)}
                data-testid="ai-chat-allow-spending"
              />
            ) : (
              <span className={styles.approvalState}>allowed to continue</span>
            )}
          </div>
        );
    }
  },
);

const NonInjectedAiChatView = observer(
  ({ chatId, mirror, discovery, preferencesState, spending, openSkills }: AiChatViewProps & Dependencies) => {
    const chat: AiChatSnapshot | undefined = mirror.get(chatId);
    const preferences = preferencesState.aiChat ?? defaultAiChatPreferences;
    const discovered = discovery.get();
    const [draft, setDraft] = useState("");
    const [renaming, setRenaming] = useState(false);
    const messagesEnd = useRef<HTMLDivElement>(null);

    useEffect(() => {
      messagesEnd.current?.scrollIntoView?.({ block: "end" });
    }, [chat?.items.length]);

    // Stable between renders, so that the memoized items stay as they are.
    const decide = useCallback(
      (itemId: string, approved: boolean) => void mirror.command({ type: "approval", chatId, itemId, approved }),
      [mirror, chatId],
    );
    const allowSpending = useCallback(
      (itemId: string) => void mirror.command({ type: "allow-spending", chatId, itemId }),
      [mirror, chatId],
    );

    if (!chat) {
      return <div className={styles.aiChat}>This chat was closed.</div>;
    }

    const command = (change: Parameters<AiChatMirror["command"]>[0]) => void mirror.command(change);
    const providerLabel = (id: AiProviderId) => (id === "openai" ? preferences.openAiLabel : aiProviderLabels[id]);
    const reported = isAiCliProviderId(chat.provider) ? discovered[chat.provider].models : [];
    const models = modelsFor(chat.provider, reported, preferences.providers[chat.provider].extraModels);
    // The effort list of the chosen model, or of the backend's default model (its first).
    const model = models.find((candidate) => candidate.id === chat.model) ?? models[0];
    const efforts = chat.provider === "openai" ? openAiEfforts : (model?.efforts ?? []);

    // Only what can run where the chat's agents run; the chat's own backend stays, to show what it is set to.
    const backends = aiProviderIds.filter((id) =>
      id === "openai" ? isOpenAiConfigured(preferences) : isAiCliAvailable(discovered[id]),
    );
    const providerOptions = [...backends, ...(backends.includes(chat.provider) ? [] : [chat.provider])].map((id) => {
      const status = isAiCliProviderId(id) ? discovered[id] : undefined;
      const note = status?.state === "missing" ? "not installed" : status ? aiCliSignInLabel(status) : undefined;

      return {
        value: id,
        label: note ? `${providerLabel(id)} (${note})` : providerLabel(id),
        isDisabled: status?.state === "missing" || status?.state === "error",
      };
    });
    const lookedOn = aiCliProviderIds.map((id) => discovered[id].host).find(Boolean) ?? "this computer";

    const send = () => {
      if (!draft.trim() || chat.running) return;

      command({ type: "send", chatId, text: draft });
      setDraft("");
    };

    return (
      <div className={styles.aiChat} data-testid="ai-chat" data-chat-id={chatId}>
        <div className={styles.header}>
          <Icon material="smart_toy" small />
          {renaming ? (
            <InlineRenameInput
              value={chat.title}
              className={styles.titleInput}
              data-testid="ai-chat-title-input"
              onSave={(title) => {
                setRenaming(false);
                command({ type: "rename", chatId, title });
              }}
              onCancel={() => setRenaming(false)}
            />
          ) : (
            <button
              type="button"
              className={styles.title}
              title={`${chat.title} (click to rename)`}
              data-testid="ai-chat-title"
              onClick={() => setRenaming(true)}
            >
              {chat.title}
            </button>
          )}
          <span className={styles.cluster} title="The cluster this chat reads and drives">
            {chat.clusterName}
          </span>
          {chat.multiview && (
            <span className={styles.multiview} title="Opened in this multiview: its skills apply too">
              {chat.multiview}
            </span>
          )}
          <div className={styles.spacer} />
          <SpendMeter meters={metersOf(spending.get(), chat.provider, "chat")} testId="ai-chat-spend-meter" />
          <button
            type="button"
            className={styles.skills}
            data-testid="ai-chat-skills"
            title={
              chat.skills?.length
                ? `Skills the agent reads when it helps: ${chat.skills.join(", ")}`
                : "Skills: guides you keep for the agents"
            }
            onClick={openSkills}
            disabled={!openSkills}
          >
            <Icon small material="auto_stories" />
            Skills{chat.skills?.length ? ` · ${chat.skills.length}` : ""}
          </button>
          {placements.map(({ placement, icon, tooltip }) => (
            <Icon
              key={placement}
              small
              material={icon}
              tooltip={tooltip}
              className={cssNames(styles.placement, { [styles.current]: chat.placement === placement })}
              data-testid={`ai-chat-place-${placement}`}
              onClick={() => command({ type: "move", chatId, placement })}
            />
          ))}
          <Button
            plain
            label="New chat"
            disabled={chat.running}
            data-testid="ai-chat-new"
            onClick={() => command({ type: "clear", chatId })}
          />
        </div>
        <div className={styles.toolbar}>
          <Select
            id={`ai-chat-provider-${chatId}`}
            themeName="lens"
            className={styles.select}
            isDisabled={chat.running}
            options={providerOptions}
            value={chat.provider}
            onChange={(option) => {
              const provider = aiProviderIds.find((id) => id === option?.value);

              if (provider) {
                command({
                  type: "settings",
                  chatId,
                  settings: {
                    provider,
                    model: preferences.providers[provider].defaultModel,
                    effort: preferences.providers[provider].defaultEffort,
                  },
                });
              }
            }}
          />
          <Select
            id={`ai-chat-model-${chatId}`}
            themeName="lens"
            className={styles.select}
            isCreatable
            isDisabled={chat.running}
            options={modelOptions(models, chat.model)}
            // A CLI that lists its own "default" model shows it for the default choice.
            value={chat.model || (models.some((candidate) => candidate.id === "default") ? "default" : defaultOption)}
            onChange={(option) =>
              command({
                type: "settings",
                chatId,
                settings: { model: option?.value === "default" ? defaultOption : (option?.value ?? defaultOption) },
              })
            }
          />
          <label className={styles.effort}>
            <span>Effort</span>
            <Select
              id={`ai-chat-effort-${chatId}`}
              themeName="lens"
              className={styles.select}
              isDisabled={chat.running || efforts.length === 0}
              options={[
                { value: defaultOption, label: "default" },
                ...efforts.map((effort) => ({ value: effort, label: effort })),
              ]}
              value={efforts.includes(chat.effort) ? chat.effort : defaultOption}
              onChange={(option) =>
                command({ type: "settings", chatId, settings: { effort: option?.value ?? defaultOption } })
              }
            />
          </label>
          <div
            className={cssNames(styles.allowChanges, { [styles.allowed]: chat.allowChanges })}
            data-testid="ai-chat-allow-changes"
          >
            <Checkbox
              label="🤡 Allow changes"
              value={chat.allowChanges}
              onChange={(allowChanges) => command({ type: "allow-changes", chatId, allowChanges })}
            />
          </div>
        </div>

        {backends.length === 0 && (
          <div className={cssNames(styles.notice, styles.info)} data-testid="ai-chat-no-backend">
            No AI agent is installed on {lookedOn}. Install Claude Code, Codex or Muse there, or in Preferences → AI set
            the path of one or an OpenAI-compatible server.
          </div>
        )}
        <div className={styles.messages} data-testid="ai-chat-messages">
          {chat.items.length === 0 && (
            <div className={styles.empty}>
              Ask about {chat.clusterName}, e.g. &quot;which pods are failing and why?&quot;. The assistant reads the
              cluster and drives the Freelens window
              {chat.allowChanges
                ? ", and may change the cluster."
                : ", and cannot change anything until you tick Allow changes."}
            </div>
          )}
          {chat.items.map((item) => (
            <ChatItemView key={item.id} item={item} decide={decide} allowSpending={allowSpending} />
          ))}
          {chat.running && (
            <div className={styles.thinking}>
              <Icon small material="more_horiz" /> {providerLabel(chat.provider)} is working…
            </div>
          )}
          <div ref={messagesEnd} />
        </div>

        <div className={styles.composer}>
          <textarea
            className={styles.input}
            data-testid="ai-chat-input"
            placeholder={`Message ${providerLabel(chat.provider)} (Enter to send, Shift+Enter for a new line)`}
            value={draft}
            rows={2}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                send();
              }
            }}
          />
          {chat.running ? (
            <Button
              outlined
              label="Stop"
              data-testid="ai-chat-stop"
              onClick={() => command({ type: "stop", chatId })}
            />
          ) : (
            <Button primary label="Send" data-testid="ai-chat-send" disabled={!draft.trim()} onClick={send} />
          )}
        </div>
      </div>
    );
  },
);

export const AiChatView = withInjectables<Dependencies, AiChatViewProps>(NonInjectedAiChatView, {
  getProps: (di, props) => ({
    ...props,
    mirror: di.inject(aiChatMirrorInjectable),
    discovery: di.inject(aiDiscoveryMirrorInjectable),
    preferencesState: di.inject(userPreferencesStateInjectable),
    spending: di.inject(aiSpendingMirrorInjectable),
    ...(di.inject(currentlyInClusterFrameInjectable) ? { openSkills: di.inject(navigateToSkillsInjectable) } : {}),
  }),
});
