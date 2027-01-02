# Support

## Where to ask

Use [GitHub issues](https://github.com/Herbertmt978/HA_Codex_Bridge/issues) for
bugs, feature requests and setup questions. Check the
[installation guide](docs/installation.md) and the quick checks below first.
For a suspected vulnerability, use [private security reporting](SECURITY.md).

## Include this information

Tell us your Home Assistant version and installation type, the App and
Integration versions, and whether you use the Supervisor App or an external
Bridge. Describe the steps, what you expected and what happened. Include a
screenshot or short redacted log excerpt when useful.

Do not include tokens, device codes, cookies, credentials, private workspace
contents or complete private paths.

You can also attach the Integration's diagnostics download from **Settings** >
**Devices & services** > **Codex Bridge** > **⋮** > **Download diagnostics**.
It reports the connection type, App slug, whether Host Access is paired, which
options are enabled, the App release, API version and capabilities, the live
update stream state, the health of the status and saved-account refreshes, and
each saved account's status flags under a numbered index. It never includes the
Bridge token or address, Host Access connection details, account labels or IDs,
Assist instructions, MCP server names or notification device IDs.

## Fast checks

| Problem | What to check |
| --- | --- |
| No update appears | Check the GitHub release has been published. Refresh the Marketplace and the App store separately. The panel needs an Integration update; Codex needs an App update. See [update steps](docs/installation.md#update-an-existing-installation). |
| The old UI is still visible | Restart Home Assistant after updating the Integration, then reload open panel tabs. A page refresh alone does not install an update. |
| Sign-in expired | Start **Sign in with ChatGPT** again in the panel. Home Assistant login does not renew the separate ChatGPT session. |
| Astra or another model is missing | Update the App, confirm ChatGPT is connected and let the catalogue refresh. Available models and reasoning levels depend on the installed runtime and account. |
| Plugins are unavailable | Update both components and retry after Codex is ready. The larger catalogue fix is included from `1.0.3`. If it persists, provide the versions and redacted error. |
| Menus close or hover repeatedly flashes | Update the Integration to `1.0.4` or newer and reload the panel. `1.0.5` also prevents Enter in a schedule dropdown from submitting the form. |
| A scheduled task did not run | Check **Runs**, the task's paused state, Home Assistant and App availability, and ChatGPT login. Overlaps, missed windows, capacity limits or an approval request can prevent a run. |
| A schedule runs at the wrong time | Check Home Assistant's time zone and the form preview. Fixed intervals measure elapsed time; daily and weekly schedules follow local time. |
| A chat shows `Run failed` | The message names the cause when Codex gives one. For more detail, open the App's **Log** tab and find the line starting `Codex run failed`. It gives how far the run got, how long it took and the kind of error, and quotes Codex's reason for start-up and service errors. The Bridge removes credentials, addresses and file paths that it recognises, but read the line before you post it. |
| App reports `sandbox_unavailable` | Keep the failure intact and collect redacted logs, including the `Codex sandbox self-test failed` line, which names the step that failed. If it says the time limit was reached, give Home Assistant more processor time and restart the App. Do not weaken the sandbox or add broad mounts. |
| Browser automation is unavailable | This is expected. The App-owned browser worker is disabled pending the isolation work in [issue #43](https://github.com/Herbertmt978/HA_Codex_Bridge/issues/43). |

Use Home Assistant's URL, not a direct App or Bridge address. Initial ChatGPT
sign-in requires browser access to the approved ChatGPT page. For current facts,
check run activity for an actual web search; a plausible answer alone does not
prove it used live information.

See [App documentation](codex_bridge_app/DOCS.md), [Scheduled tasks](docs/scheduled-tasks.md)
and [Backup and recovery](docs/backup-restore.md) for more detail.
