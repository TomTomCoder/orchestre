# Per-agent identity

Status: design note. Nothing here is implemented.

## Problem

Today every agent acts with the developer's own access. It uses the developer's `gh` session and git configuration. Every agent can do whatever the developer can do.

Revoking one agent is therefore impossible. The only option is to cut the developer's access, which stops everything, including the developer.

## Target

Each agent gets its own identity, with these properties:

- **One GitHub App installation token per agent.** It expires after 1 hour. It can be limited to chosen repositories and to a subset of the app's permissions. It can be revoked on its own.
- **OIDC instead of stored secrets for cloud access.** With OpenID Connect, a workflow asks the cloud provider for a short-lived token. No long-lived cloud credential sits in GitHub.
- **Credentials injected from outside.** A proxy, or an MCP tool running outside the agent's boundary, adds the credential to each request. The agent never sees it.
- **Egress allowlist.** The agent reaches only the hosts it needs.
- **Claude Code sandbox, set to fail closed.** Set `sandbox.failIfUnavailable: true`. Without it, Claude Code runs commands unsandboxed when the sandbox cannot start.

## How Orchestre could plug in

The `agent.spawn` hook sees every agent when it is launched. It already uses this to set each level's model. It is the natural place to ask for an identity.

The mod cannot do the token work itself. Creating an installation token means signing a JWT with the GitHub App's private key. The mod runtime is believed to expose only `crypto.subtle.digest`, which cannot sign (to be confirmed). Token generation would go through an external tool: `openssl` in a script, or a small local broker.

A possible flow:

1. `agent.spawn` fires and names the agent, its level and its task.
2. The mod asks the broker for a token limited to the repositories and permissions that task needs.
3. The broker signs a JWT, exchanges it for an installation token and hands the token to the proxy or MCP tool. It does not hand it to the agent.
4. When the agent ends, the mod asks the broker to drop the token. If the mod never asks, the token expires after 1 hour anyway.

What the user must do:

- Create a GitHub App with the smallest permission set that works.
- Install it on the chosen repositories only.
- Store the private key outside the repository and outside any folder the agent can read.
- Run the broker and proxy, or accept a simpler setup with fewer guarantees.

## Limits and open questions

- **The mod cannot sign.** See above. Is `openssl` through a hook acceptable, or is a separate broker needed?
- **Where does the credential live?** Claude Code's own guidance prefers a proxy outside the agent's boundary. Is a local process on the developer's machine enough, or does this need a container or VM?
- **Allowlist is not airtight.** The sandbox proxy filters by hostname and does not inspect TLS, so techniques such as domain fronting may get around it. Credentials for an allowed host must not be usable to reach other hosts.
- **Tools that ignore proxy settings.** Some programs bypass `HTTP_PROXY`. They need another route.
- **Per-task scoping.** Can the mod know which repositories a task needs at spawn time, or must the user declare them?
- **Non-GitHub services.** OIDC helps for cloud providers that trust GitHub's tokens. Other services still need their own answer.
- **Cost.** More moving parts to run. Is this worth it for a solo developer?

## Sources

- [Generating an installation access token for a GitHub App](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app): the token expires after 1 hour and can be limited by repository and permission.
- [OpenID Connect](https://docs.github.com/en/actions/concepts/security/openid-connect): short-lived tokens from the cloud provider, no stored cloud credentials.
- [Securely deploying AI agents](https://code.claude.com/docs/en/agent-sdk/secure-deployment): the proxy pattern, custom tools, network allowlists, isolation.
- [Sandboxing](https://code.claude.com/docs/en/sandboxing): `sandbox.failIfUnavailable` and network domain filtering.
