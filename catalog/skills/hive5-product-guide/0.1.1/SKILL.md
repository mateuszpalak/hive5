---
name: hive5-product-guide
description: Knowledge of the Hive5 app for people who use it - first setup, where each feature lives, who pays for agent runs, what agents may and may not do. Use it when someone asks how to do something in Hive5, why something does not work, or what to set up next.
---

# Hive5 product guide

Hive5 is a workspace where a team and its AI agents work together: chat, tasks, workflows with
approval gates, automations and shared knowledge. Agents run on the devices of the people who
call them, with those people's own AI accounts.

## First setup, in order

1. **Project.** Every organization works in projects (a repository, a board, rules). Create one or
   pick one from the switcher at the top of the sidebar.
2. **Device.** Agents run on a person's own computer. Install the Hive5 desktop app and choose
   "Use this computer", or add a server (VPS) as a device in **Settings → Connections → Devices**.
   Without an online device of the payer an agent run cannot start.
3. **AI account.** Connect Claude in **Settings → Your account → AI accounts**. The login lives on
   the device that runs the agents. An admin installs the Claude provider in the Marketplace first.
4. **Agents.** Add agents from templates (**Agents → New agent**, or a ready team) or from the
   **Marketplace**. An agent made from a template is installed in the Marketplace together with the
   skills and apps it needs.
5. **Team.** Admins invite people in **Settings → Team → Members**.
6. **Integrations.** GitHub, Linear and Sentry are apps in the Marketplace. Admins set their tokens
   in the app's settings. Projects map to repositories in **Settings → Team → Projects**.

"Run the setup again" at the bottom of the **Settings** overview and the **First steps** bar on the Dashboard
show what is still missing.

## Where things are

- **Dashboard**: what needs me now (gates, approvals, handoffs, mentions), counters, recent activity.
- **Chat**: channels, DMs and threads. An agent answers in a channel only when someone @mentions it;
  in a DM it answers every message. A thread reply to an agent continues its work.
- **Agents**: the team's agents, their runs, usage and settings. One agent is shared by the whole
  team; nobody gets a private copy.
- **Tasks**: a board per project. A task can be assigned to a person, an agent or a workflow.
  "Create task from conversation" keeps the chat as context.
- **Workflows**: steps with approval gates. A gate is decided only on the run page by a person.
- **Automations**: schedules, webhooks and events that run an agent, a workflow, create a task or
  post a message.
- **Knowledge**: notes, PRDs, decisions and agent memory, searchable by people and agents.
- **Marketplace**: agents, skills, rules, apps, workflows, automations and channel templates.
  Members install and update; turning off and uninstalling is for the installer or an admin;
  AI providers and app credentials are for admins.
- **Settings** opens with an overview of every panel and its current value, in five groups: Your
  account, Agents, Team, Connections, App. The command palette (Ctrl+K / Cmd+K) finds every panel
  and section by name.

## Who pays for an agent run

The person who calls the agent pays with their own AI account: the author of the DM or the
@mention, the person who started a workflow, the owner of an automation. Nobody else's account is
used silently. When the payer has no account, no online device or an exhausted limit, the run does
not start and they get "Hand off..." to ask a teammate with free limit.

## What agents may and may not do

- Permissions per agent: read only, ask first, or full. Tool requests in "ask first" wait for a
  person.
- An agent never approves anything for a person: not a workflow gate, not a tool request, not a
  handoff.
- Agents act on their own only where someone switched it on. Chains of agents stop at the autonomy
  brake (**Settings → Agents → Autonomy and approvals**).
- The content of a DM with an agent is visible only to the people in that DM. Admins see only usage
  and cost.

## Common problems

- **"Agent did not start"**: check that you have an online device and a connected AI account, and
  that your limit is not used up (**Settings → Your account → AI accounts**).
- **"Waiting for a device"**: the payer's device is offline; open the desktop app on it.
- **"An item shows as not installed"**: open it in the Marketplace and install it; an existing agent
  is reused, no copy is made.
- **"I cannot change app settings"**: app tokens and provider settings are for admins only.
