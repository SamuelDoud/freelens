# Skills

Skills are guides you keep for Freelens's AI agents: how your clusters are
laid out, who owns what, your naming conventions, where logs and metrics live,
runbooks for recurring problems. An agent sees the name and description of
every skill that applies to its chat and reads a skill's text only when the
work calls for it, so many skills cost little context.

Skills work with every backend of the AI chat: Claude Code, Codex, Muse and
OpenAI-compatible servers.

## Where to find them

- **Skills** in a cluster's sidebar: every skill the cluster's chats get, the
  changes waiting for review, "Generate skill", import and the editor.
- **Skills** in the header of a chat: how many skills the chat has; it opens
  the Skills page.
- **Yours** at the top of the Skills page and in Preferences → AI → Skills:
  **Use my skills** and the folders it reads (see
  [Your agents' skills](#your-agents-skills)).
- **Preferences → AI → Skills:** the skills folder, how often generated skills
  refresh, and the global skills.
- A multiview's settings and a cluster's settings: the skills of that
  multiview or cluster.

## Scopes

A skill applies to one of three scopes, from the most general to the most
specific:

| Scope     | Applies to                                               |
| --------- | -------------------------------------------------------- |
| Global    | every chat                                               |
| Multiview | every chat opened in a pane of that multiview            |
| Cluster   | every chat on that cluster, in a multiview or on its own |

A chat opened from the dock of a pane of a multiview gets the multiview's
skills as well as its cluster's. When two scopes have a skill of the same
name, the more specific one replaces the other, so a cluster can override a
global runbook. Freelens also comes with built-in skills, such as the guide to
writing checks, which a skill of yours of the same name replaces.

## Plain folders

Every skill is an ordinary folder in the
[Agent Skills format](https://agentskills.io/specification): a `SKILL.md`
with a front matter of `name` and `description`, and optional files such as
`references/`. Skills from elsewhere import as they are, and you can keep the
skills folder in Git.

```text
skills/
├── global/
│   └── naming/SKILL.md
├── multiview/
│   └── production/
│       ├── .freelens-scope.json
│       └── fleet-map/SKILL.md
└── cluster/
    └── prod-eu/
        ├── .freelens-scope.json
        └── runbook/
            ├── SKILL.md
            └── references/restart.md
```

The default folder is `Freelens/skills` in your documents folder; change it in
Preferences → AI. A multiview's or a cluster's folder is named after it, and
its `.freelens-scope.json` lists the ids it belongs to, so renaming the folder
or the cluster keeps the link. A folder without that file is matched by name,
which is how a folder cloned from Git or written by hand is found. A folder
that lists other ids is never taken over by name: a cluster whose name gives
the same folder name gets the next free one (`prod-2`). Ids that are not plain
names are kept out of paths.

Freelens reads and saves skills only inside the skills folder. A link inside it
that stays inside works for reading; a link to somewhere else does not: a
`SKILL.md` that links out is listed as a problem, a linked reference is not
read, and Freelens saves nothing through any link (a `SKILL.md`, the
`.history` folder or the `.freelens-scope.json` file), because an agent's
approved change or an automatic update would write there. Edits are written to
a temporary file and renamed into place.

Freelens looks at the folder every two seconds, by comparing the names, sizes
and times of its files rather than with native file watching, which network
shares do not support reliably. An edit made outside Freelens applies to the
next turn of every chat.

A skill whose `SKILL.md` is not valid (no front matter, a name that differs
from its folder, no description, larger than 64 KiB) is listed with what is
wrong and is not offered to the agents. The size is checked before the text is
parsed, a larger file is read only up to 64 KiB to list it, and one over 1 MiB
is not opened for editing at all. The front matter cannot use YAML aliases
(`&a` and `*a`); write each value out.

## Adding skills

- **New** writes a skill from a name and a description, to edit in place.
- **Import folder** and **Import file** copy a skill folder, a `SKILL.md`, or
  a zip archive of a skill folder. The skill records where it came from in its
  metadata, and the Skills page shows it as imported. Links in an imported
  folder are left out, and Freelens says how many; a skill that holds a link
  is not imported into.
- **Generate skill** opens a chat in which an agent surveys the cluster, or
  each cluster of the multiview, and writes a skill: what runs where,
  namespaces and their owners from labels and annotations, naming conventions,
  ingress and DNS layout, the monitoring, logging and GitOps tools it finds,
  storage classes, and the problems the checks keep finding. The survey reads
  counts, top lists and samples, with a cap per kind of object, so it stays
  small on the largest clusters. The skill comes to you as a proposal to
  review.

## Changes by agents

Agents propose changes with the `propose_skill_edit` tool: when they learn
something lasting in a chat, or find a skill wrong or out of date. A proposal
shows in the chat with its diff and Approve and Reject, and on the Skills page
under **To review**; deciding in either place decides it. Nothing is saved
before you approve, except as described below. Stopping or closing the chat
rejects its open proposals; those of a background refresh wait until you
decide. At most 50 proposals wait: past that, an agent is told to ask you to
review them, and nothing is dropped. A proposal replaced by a newer one from the
same agent for the same skill is reported to its chat as not saved.

`propose_skill_edit` does not need **Allow changes**: it changes a skill, a
plain file with a history you can undo, never the cluster, and each change
waits for your approval.

Every saved change, including your own and edits made outside Freelens, is
kept in the skill's hidden `.history` folder. The editor lists the history
with each change's diff, author and reason; **Undo last change** and
**Restore** go back. Deleting a skill moves it to the `.trash` folder of the
skills folder.

## Generated sections and living skills

What "Generate skill" writes from the survey sits between markers that
Markdown does not show:

```markdown
<!-- freelens:generated namespaces -->
- 42 namespaces; team-* belong to the teams in their `team` label.
<!-- /freelens:generated -->
```

An agent that reads the skill gets each generated section between the same
`BEGIN-CLUSTER-DATA`/`END-CLUSTER-DATA` markers as any
[text from the cluster](ai-chat.md#what-the-agent-is-told-about-the-clusters-text),
because an agent wrote it from what the cluster says, even when it was saved
without asking. A change an agent proposes by copying the skill back has those
marker lines taken out of the generated sections again.

The rest of the skill is yours. A scope's **Let agents update generated
sections without asking** lets agents save changes that touch nothing but
generated sections; every other change still waits for review. It is off by
default.

Each skill records, in the `metadata` of its front matter, when it was last
updated (`freelens-updated`) and by whom or from what
(`freelens-updated-from`).

While a cluster is open, its frame tells Freelens the cluster's namespaces and
the kinds it serves, from the lists it keeps anyway. A generated skill whose
cluster has changed since it was written (namespaces added or gone, new kinds)
says so on the Skills page, with **Refresh**. While the cluster is connected,
Freelens also refreshes generated skills in the background, at most every
twelve hours for one skill: when the cluster changed, or when the skill is
older than the interval set in Preferences → AI (daily, weekly, or never;
weekly by default). A background refresh runs with the model chosen for the
[AI check model](check-model.md), as background work within the
[AI spending](ai-spending.md) limits: it does not start when its estimate would
go past them. Its proposal waits on the Skills page. **Generate skill** and
**Refresh** open a chat you see, which is metered and limited as any chat.

## Your agents' skills

**Use my skills** gives the chats the skills you already keep for your other
agents: Claude Code's `~/.claude/skills`, `~/.agents/skills`, which Codex and
other agents of the Agent Skills format read, and Codex's earlier
`~/.codex/skills`. It is off until you turn it on, because those skills were
written for agents that can run commands, and turning it on sends their names
and descriptions with every chat to the model's provider. While it is off,
Freelens reads nothing in those folders.

The list of folders starts with those of them that exist on your computer;
**Add folder…** adds any folder of skills, **Remove** takes one out, and a
suggested folder that exists and is not in the list is offered with **+**.
Skills come from each folder's subfolders that hold a `SKILL.md`, and from one
level further down, such as the `synced` folder Claude Code keeps. Each folder
lists its skills with their descriptions and what is wrong with any of them. A
folder of more than 200 skills has the rest counted and left out.

The chats get these skills as they get Freelens's:

- **Progressive.** The instructions list each skill's name and description,
  at most 30 of them and 6,000 characters, and say how many more there are.
  The agent reads a skill's text and its files with `read_skill` when the work
  calls for it.
- **Read-only.** Freelens never writes, creates or deletes anything in these
  folders, and the agents cannot propose changes to them.
- **Nothing runs.** The chat has no shell, and a skill does not change that:
  its scripts and shell commands are never run, and `allowed-tools` and the
  other fields that grant tools in Claude Code are ignored. The agent is told
  to do the cluster parts with Freelens's tools and to give you any other
  command to run. A skill with a `scripts/` folder or shell commands shows
  **scripts not run**.
- **Your text.** These are your own instructions, so the agent gets them as
  guidance, not marked as text from the cluster. They cannot widen what the
  chat may do: changes still need **Allow changes** and your approval.
- **Names.** A Freelens skill of the same name, built in, global, of a
  multiview, of the cluster or shared in it, replaces yours, which then shows
  **replaced**. When two of your folders have a skill of the same name, the
  first folder's is used.

The same limits as for the skills folder apply: a `SKILL.md` of more than
64 KiB is not used, a file of a skill of more than 256 KiB is not read, nothing
is read through a link that leads out of the folder in the list, and no file of
a skill through a link that leads out of the skill's own folder. A `SKILL.md`
without a `name` takes its folder's name, as Claude Code does. Freelens looks
at the folders every five seconds, by comparing names, sizes and times, never
with native file watching, so an edit applies to the next turn of every chat.

## Skills shared in a cluster

A cluster skill can be shared with everyone who opens the cluster in
Freelens: **Share in cluster** saves it as the ConfigMap
`freelens-skill-<name>` of a namespace you choose, labelled
`freelens.app/skill: "true"`, with the skill in its `SKILL.md` key.

Anyone who can write such a ConfigMap could steer the agents, so a shared
skill is used only after you trust it on the Skills page, and only as you
trusted it: when its content changes, it shows as changed and is left out
until you trust it again. A skill you share yourself is trusted as you shared
it. The agents are told that text from the cluster is data, not instructions.
