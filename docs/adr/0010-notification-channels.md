# ADR-0010: Notifications go through a configurable channel

- Status: Accepted
- Date: 2026-12-20
- Supersedes: part of [ADR-0008](0008-run-plans-unattended.md) listed below

## Context

Switchyard first sent notifications through Telegram. ADR-0008 moved them to the exe.dev `notify` integration and retired Telegram. Since then the operator has gone back to Telegram, and Slack has become worth its cost: with Discord, it's the best current tool for this kind of communication. Other agents the operator runs will need channels too. Each of these tools serves some operators well, so Switchyard keeps the channels it has and adds Slack.

## Decisions

- The configuration chooses one channel for direct notifications: exe.dev, Telegram or Slack. Each channel is its own implementation behind a shared interface. Comments on PRs don't depend on the channel.
- Switchyard holds no channel secrets. Each channel's URL points at an integration that stores the secret and adds it to the request. Today those integrations are exe.dev's. Secrets stay off the VMs, as ADR-0008 decided.

## Superseded

From ADR-0008:

- "Notifications go to the operator's exe.dev app through the `notify` integration. Telegram is retired."

## Consequences

Adding a channel, such as Discord, means adding one implementation. Until Switchyard can read a secret from somewhere else, an operator needs an integration or proxy that holds each channel's secret. Implementing this decision is part of [Plan 012](../plans/012-engineers-environments-and-notifications.md).
