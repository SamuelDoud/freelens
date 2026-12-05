# AI spending

Freelens can spend money, or a share of a plan, every time it calls an AI
model: in the AI chat, and in the background work it does on its own, such as
the check model. Preferences → **AI spending** limits all of it in one place,
for every cluster.

## Sources and their kinds

The page lists every model source Freelens can use: Claude Code, Codex and
Muse as installed and signed in, and the OpenAI-compatible server when one is
set up in Preferences → AI. Each is limited according to how it is paid for:

| Kind             | What it is                                   | Limited in                     |
| ---------------- | -------------------------------------------- | ------------------------------ |
| **Pay per use**  | An API key, billed per token                 | US dollars a month             |
| **Subscription** | A CLI signed in to a plan with usage windows | A percentage of each window    |
| **Local**        | A model on this computer or your own network | Tokens an hour, if you want to |

Freelens works the kind out by itself:

- Claude Code signed in with claude.ai is a subscription, with its plan; an
  API key, or Claude through a cloud provider, is pay per use.
- Codex signed in with ChatGPT is a subscription; an API key or an access
  token is pay per use.
- Muse is a subscription.
- An OpenAI-compatible server is local when it is a Service in the cluster or
  at a private address (`localhost`, `10.x`, `192.168.x`, a name without a
  dot, `.local`, `.internal`, …), and pay per use at any other address.

A source whose kind cannot be told is limited as pay per use. Choose another
kind in its row to override what was detected.

## Limits

Each kind has a limit for **background work** and one for **chats**. An empty
box is no limit.

- **Pay per use:** dollars a month, over every pay-per-use source together,
  the month starting on the day you set (as your provider bills it), and
  optionally one limit for everything together.
- **Subscription:** the percentage of each usage window of the plan that
  Freelens may use, applied to every window the tool reports, such as Claude
  Code's five-hour and seven-day windows.
- **Local:** tokens an hour.

The defaults are:

- background work: $10 a month on pay per use, 20% of a subscription;
- local models: no limit;
- chats: metered, with no limit.

### How Freelens measures

- **Money:** Claude Code reports the cost of each run, and Freelens takes its
  figure. For the other sources it multiplies the tokens by the model's price
  in the price list at the bottom of the page. The built-in prices are the
  providers' list prices; you can change them and add models. For background
  work on a pay-per-use model without a price, set its price or a token cap
  for the source: until then Freelens does not run background work on it.
  The same holds when no model is chosen at all (the backend's default) on a
  source that does not report its cost. Before Claude Code has reported the
  cost of a model Freelens does not know, a run is admitted on the highest
  built-in Claude price, so that an unknown model does not look free.
- **A share of a plan:** Claude Code reports how much of each window of the
  plan is used after each call. Freelens counts as its own the rise of that
  figure over each of its runs. Using the same plan elsewhere at that moment
  counts against Freelens, so the measure errs on the safe side. Muse's
  allowance is read with `muse usage`. Codex does not report its plan's usage
  in the output Freelens reads, so for a Codex subscription, as for any plan
  that has not reported its usage, background work is capped in tokens per
  five hours instead (one million by default, set in the source's row).
- **Tokens:** a token cap counts input, output and cache writes. Cache reads,
  which cost a tenth of an input token, are not counted.

## What happens at a limit

- **Background work stops first.** Before each run Freelens estimates what it
  will use and does not start it when that would go past the limit; a run
  that goes past it anyway is stopped before its next model call. A skipped
  or stopped run is written to the ledger with the reason.
- **Runs that go on at the same time share the limit.** A background run
  holds back a share of the limit while it runs, three times its estimate at
  most what is left, and the next run is decided with that share counted as
  spent. Two runs that fit the remainder alone do not both start when
  together they would not. A run that pays per use and reports its cost
  (Claude Code) gets its share as its own budget and stops itself there. The
  share is released when the run ends or is stopped; the ledger records only
  what a run used.
- **Chats** show a warning in the chat at 80% of their limit. At 100% the
  chat stops before its next model call, and the message waits: **Allow this
  chat to continue** sends it and lets that chat go on past the limit. The
  ledger records that you allowed it.
- **A change being applied is never interrupted.** When a limit is reached
  while an agent's change is being made, the change finishes first.
- **Notifications** tell you when a limit reaches 50%, 80% and 100%, once each
  per period.

The meters show where the spending happens: in the header of each chat, in the
check model's status on the Checks page, and for each source on the AI
spending page. Hover over a meter to see every limit that applies.

## The usage ledger

Every model run is written to a ledger on this computer: when, the source and
model, what it was for (a chat, the check model, a suggested fix, "Suggest
checks", skill generation), the cluster, the input, output and cache tokens,
the cost and whether it was reported or estimated, and the plan's share. The
latest entries show on the AI spending page; **Export as CSV** writes all of
them to a file. A cell that would open as a formula in a spreadsheet, because
it starts with `=`, `+`, `-` or `@`, is written with a leading `'`.

The ledger lives in the `ai-usage` folder of Freelens's user data folder, in a
file for each month. A month's file is split into parts at 8 MB, and every part
is kept, so that a limit's period is always found whole. Months older than
thirteen are removed. A refusal to start a run that repeats the one before for
the same source, feature and cluster within the hour is not written again.

## What is not covered

- A run cut off by a crash of Freelens is not in the ledger: what it held back
  is only in memory, and what it used is written when it ends.

- Budgets count per installation of Freelens. Two computers, or a team, each
  have their own.
- Spending outside Freelens, in a terminal say, is not limited by it, though
  for a subscription it shows in the plan's usage.
