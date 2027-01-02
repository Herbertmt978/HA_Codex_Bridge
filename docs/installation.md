# Installation

## Status before you start

You need both the Marketplace Integration and the Supervisor App. The Integration
adds the panel; the App runs Codex. This release pairs App `1.13.37`, Integration
and panel `1.13.37`, with Bridge `0.20.1` and Codex `0.180.0`.

Install versions available on the
[Releases page](https://github.com/Herbertmt978/HA_Codex_Bridge/releases/latest).
Source changes on GitHub do not become installable updates until publication
finishes. This is a community custom repository, not an official Home Assistant
integration.

## Prerequisites

- Home Assistant Core `2026.9.0` or newer, running on Home Assistant OS for
  `amd64`, with administrator access.
- A ChatGPT account that can use Codex. No OpenAI API key is needed.
- A GitHub account to connect to the Marketplace, which needs it for custom
  repositories. Before Home Assistant 2026.11, you need HACS instead.
- Browser access to the ChatGPT device-login page for initial sign-in and
  re-authentication.

Home Assistant Container cannot run Supervisor Apps. A Windows VM is optional
legacy infrastructure for the external Bridge; it is not a requirement for
this installation. See [external-Bridge migration](migration-from-windows.md)
if you already use one.

## Install the Integration

1. Open **Settings → Marketplace** and select **Add from link**.
2. Enter `https://github.com/Herbertmt978/HA_Codex_Bridge` and select **Add**.
   Connect GitHub if asked. If you are asked for a type, choose **Integration**.
3. Open **Codex Bridge**, select **Install**, and restart Home Assistant if
   asked.

Before Home Assistant 2026.11, open **Custom repositories** in HACS instead and
add the same address with category **Integration**. Download **Codex Bridge** and
restart Home Assistant. HACS downloads carry over to the Marketplace when you
upgrade Home Assistant.

Continue with the App installation before completing integration discovery.
Installing the Integration alone does not run Codex.

## Install the App

1. Open **Settings → Apps → App store**.
2. Open the three-dot menu, choose **Repositories**, and add
   `https://github.com/Herbertmt978/HA_Codex_Bridge`.
3. Find **Codex Bridge**, install it and select **Start**.
4. Wait for startup to finish, then open **Settings → Devices & services**.
5. Select **Configure** on the discovered **Codex Bridge** integration and
   confirm it.

Supervisor supplies the private connection automatically. There is no App web
page to open and no host, port or token to copy. If discovery arrives while
the App is still starting, wait for readiness and retry the same discovery
flow. If logs report `sandbox_unavailable`, see [Support](../SUPPORT.md);
do not change App permissions to bypass the check.

Run DEV and production installs through the Supervisor-managed App. Standalone
Docker containers on Home Assistant OS trigger its
[unsupported software warning](https://www.home-assistant.io/more-info/unsupported/software)
and cannot rely on the App's private Supervisor connection. Build disposable
images on a separate Linux worker; install the published App through the App
store for Home Assistant testing and updates.

## First run

1. Open **Codex Bridge** in the Home Assistant sidebar as an administrator.
2. Choose **Sign in with ChatGPT**. Open the displayed device-login page,
   enter the one-time code and approve the intended ChatGPT account.
3. Wait for the panel to confirm the account. **Cancel** ends a pending login;
   **Sign out** disconnects an account that is already signed in.
4. Choose **New chat** and send a simple prompt. Create a project when you
   want to group related chats, and upload any files Codex needs.

The App creates private workspaces beneath its own `/config/workspaces`.
That path belongs to the App, not Home Assistant Core's configuration folder.
Do not add broad host or Home Assistant configuration mounts.

Changing ChatGPT accounts leaves local chats, files and projects in place.
The next message starts through the newly connected account; earlier local
messages are not automatically replayed to that account.

## Configure capabilities

Use the sidebar for **Scheduled**, **Skills**, **Plugins** and **Settings**.
The [Scheduled guide](scheduled-tasks.md) explains task titles, instructions,
chat selection, repeat options and time zones.

Models and reasoning levels come from Codex and your account. Update the App
if a newly available model is missing. Web search and image generation depend
on the runtime's advertised support and the signed-in account.

MCP is off by default. To use it, open **Settings → Apps → Codex Bridge →
Configuration**, enable **Enable MCP**, save and restart the App. Public
servers require trusted HTTPS. Private HTTP/HTTPS endpoints need the separate
**Enable local MCP connections** option and per-endpoint consent. Bearer tokens
and named authentication headers are configured privately in the panel; see
[App documentation](../codex_bridge_app/DOCS.md).

For a verified local stdio server on amd64 HAOS, also enable **Enable isolated
stdio MCP servers** and restart the App. Review its fixed package and permissions in
**Settings → MCP servers**. A new connection is paused and has no permitted
tools until you select them and resume it. Arbitrary commands are unavailable.

For Home Assistant management, [HA-MCP](https://github.com/homeassistant-ai/ha-mcp)
is a recommended optional tool server. It offers Home Assistant operations
without requiring HAOS root access. Follow the
[Bridge connection guide](home-assistant-mcp.md), including its HTTPS and
authentication requirements. Install and enable it separately.

## Update an existing installation

1. Finish active work, pause scheduled tasks and make a
   [cold backup](backup-restore.md).
2. Read the release notes to see which components changed.
3. In **Settings → Apps → Codex Bridge**, install the available App update.
   This updates Codex and the Bridge service.
4. In **Settings → Updates**, install the Integration update for **Codex
   Bridge**.
5. Restart Home Assistant after the Integration update, then reload every
   open Codex Bridge tab. This loads the new panel code.
6. Check that the App is running, ChatGPT is connected and existing chats are
   present before resuming scheduled work.
7. Check **Settings → System → Repairs** for an unsupported-software warning;
   `ha resolution info` should also report no unsupported entries.

If no Integration update appears, open **Codex Bridge** in the Marketplace and
select **Refresh information** from its three-dot menu (**Update information**
in HACS). Both check custom repositories every 48 hours, so a newly published
release may not appear immediately. The Marketplace needs its GitHub connection
for these checks. Refreshing only checks release information; it does not
install anything. See
[Marketplace updates](https://www.home-assistant.io/integrations/marketplace/#keeping-installations-up-to-date).

For a missing App update, check that the App publication workflow succeeded,
then refresh the App store repository. Compare both installed versions with
the release notes: one component may already be current. A hard browser reload
loads the installed panel again but does not install an Integration or App update.

The App's **Auto update** option can install newly published App images. It
does not replace Integration updates. Codex does not self-update inside a
running App container.

### Missing icon on the HACS update card

This applies only before Home Assistant 2026.11. The Marketplace uses the icon
included with the Integration.

Codex Bridge includes local brand images. HACS 2.0.5 still points its update
entity at the older public brands service, so that card can have a missing
icon even when the Integration icon works elsewhere. This does not affect
update discovery or installation.

To show the icon in HACS, you can copy
`custom_components/codex_bridge/brand/icon.png` to
`www/codex_bridge/icon.png` inside your HA configuration folder, then add an
[entity customisation](https://www.home-assistant.io/docs/configuration/customizing-devices/)
for your Codex Bridge update entity:

```yaml
homeassistant:
  customize:
    update.home_assistant_codex_bridge_update:
      entity_picture: /local/codex_bridge/icon.png
```

Merge this into any existing `homeassistant` and `customize` sections; do not
create duplicate keys. Check the actual entity ID in your installation.
Validate the configuration, reload **Core configuration**, then refresh the
HACS repository information. The image is public branding and contains no
credentials. Remove this customisation when you upgrade to Home Assistant
2026.11 or later.

## Reconnect after a rejected token

When the App or an external Bridge rejects the Integration's saved connection
token, Home Assistant raises a repair in **Settings → Repairs** named after the
entry: **Authentication expired for Codex Bridge** for the App, or
**Authentication expired for External Codex Bridge** for an external Bridge (a
renamed entry shows its own name). **Settings → Devices & services** shows a
highlighted Codex Bridge card with a **Reconfigure** button. Either opens the
request. This is separate from **Sign in with ChatGPT**, which you manage in the
panel.

- **App connection:** restart the Codex Bridge App in **Settings → Apps**. It
  publishes fresh connection details; Home Assistant then reconnects and closes
  the request. If the request stays open, submit it to check the connection
  again.
- **Reinstalled App:** reinstalling gives the App a new identity, so the old
  entry cannot reconnect. Delete the Codex Bridge entry in
  **Settings → Devices & services**, restart the App, then confirm the newly
  discovered Codex Bridge App. Settings saved in the Integration's options
  must be chosen again.
- **External Bridge:** enter the Bridge's current token. The saved endpoint is
  unchanged. Home Assistant notices a changed external token only when it
  starts or reloads the Integration, so reload Codex Bridge after changing it.

You do not need to act when the App is briefly unavailable or fails part-way
through startup: Home Assistant retries the Integration automatically. Live
chat updates also retry in the background after an App error, so a reload is
not needed once the App recovers.

## After installation

Read [Remote access](remote-access.md) before using the panel away from home.
Check [Backup and recovery](backup-restore.md) before relying on a restore;
arbitrary previous-image rollback remains unvalidated. Keep credentials,
device codes and private workspace contents out of public diagnostics.
Use [Support](../SUPPORT.md) if setup or an update fails.
