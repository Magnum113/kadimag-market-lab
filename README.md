# Kadimag Market Lab

A standalone, personal, MIT-licensed BTC/USDT probability forecast journal. This
tool can run locally or on your own supported self-hosted VM. Requires Node
22.18+ and access to GPT-6.3 Astra via Sign in with ChatGPT. No npm dependencies.
No exchange account, API key, trading permission or website required.

## Local use

Run `npm test`, then `npm run lab -- login`. In your browser, open the printed
loopback address and choose **Continue with ChatGPT**. A saved account can be
selected, reauthorized, or disconnected. Adding or switching accounts pauses
the scheduled worker until you explicitly opt in for that account.
The settings page never receives your password, and opens only on the same
host. Keep the helper active on your own logged-in machine.

For unattended local scheduling, run `npm run lab -- tick` once a minute with
a single serialized scheduler. It runs only in the first 12 minutes after a
completed UTC 4-hour interval, only with the selected account's permission,
and attempts inference at most once per cycle. A sleeping host can miss an
interval. Run `npm run lab -- status` for connection status,
`npm run lab -- forecast` for a manual forecast, and
`npm run lab -- history` for the local JSON journal.
A late start predicts the remaining part of that interval. Compare issued
and cutoff times before scoring results. There is no historical generation
of missed predictions.

Optionally, `tick` can send its last 300 explicitly allowlisted forecast
records to a private, preconfigured write-only SSH sink. Provide
`LAB_UPLOAD_TARGET`, `LAB_UPLOAD_HOSTS` (pinned host keys) and
`LAB_UPLOAD_KEY` (dedicated key restricted to the receiver command
`forecast`). On a multi-homed macOS host, set optional
`LAB_UPLOAD_INTERFACE` to an interface name (for example `en0`); the
uploader resolves its current IPv4 address, falling back to default routing
if that interface has no IPv4 address. The receiver must validate the payload and reply
`forecast journal accepted`. This feature never uploads credentials,
account labels or identity, the credentials database, or settings.

Each request sends the most recent 60 closed four-hour Bybit spot candles
(UTC, open, high, low, close, BTC volume) and a fixed Russian-answer instruction
to GPT-6.3 Astra using ChatGPT plan allowance. The journal stores probabilities,
reasons, times, actual outcomes and Brier scores. The app cannot place orders.
No guarantee of accuracy, profitability or model availability. Do not rely on
these forecasts for real-money decisions. Control usage via ChatGPT settings.
The client requires chatgpt.tokens.use.direct. There is no billing fallback.

## Personal VM

Follow https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms .
Use this flow only on a supported host. On a host where OpenAI access is
regional-restricted, keep inference on an eligible local machine; do not
transfer credentials or attempt to change the host location by relay.
Set LAB_DIR to an absolute, private 0700 directory on each host (default
~/.local/share/kadimag-market-lab). Keep credentials outside checkout and
web roots. Secrets use local encryption with a filesystem key, so protect
the host and backups too. Never share credentials or publish your journal.

1. Install the same source on the VM. Set LAB_VM=1 for all VM commands and run
   `npm run lab -- prepare-host`. Keep that VM's host identifier stable.
2. On the local machine after login, run
   `npm run lab -- export /private/absolute/path/session.json VM_HOST_ID`.
   Use a new file under a 0700 directory. Keep the receipt. This holds the
   local account so no local refresh can compete with the server.
3. Securely transfer the single file via SSH into a private directory on the VM
   with 0600 permissions. On the VM run `npm run lab -- import /private/path/session.json`,
   `npm run lab -- refresh` and `npm run lab -- forecast`.
4. Only after a verified forecast, detach locally via
   `npm run lab -- detach TRANSFER_ID SHA256`. Remove both plaintext exchange
   files. The VM owns refreshes from now on. On failure keep the source on hold,
   never refresh two copies, and resolve or revoke the session in ChatGPT settings.
   Do not expose the login UI to the network. Stop scheduling before revocation.

The provider module is adapted from the MIT-licensed
[Workout AI](https://github.com/Magnum113/kadimag-workout-ai) and uses an
independent client registration, secret store, and app identity.

## Optional paired dashboard on macOS

An opt-in private dashboard can request sign-in on the Mac that runs the
listener. Set `LAB_CONTROL_TARGET` on that listener only, using an SSH user
and host. The dedicated `market-control` key in LAB_DIR must be restricted
to a forced command, with all forwarding disabled and the host pinned in
`upload-known-hosts`. Leave this unset for standalone use.

The relay sends one of `status`, `connect`, `enable`, or `pause` and the
current Unix timestamp in milliseconds on one line. The agent replies with
a fixed status word. No login URLs, identity, authorization codes, or tokens
are sent over this channel. Sign-in opens OpenAI in the default browser on
the Mac. Only that Mac receives the OAuth callback. The browser then returns
to the private dashboard, where forecasts can be requested. Confirm changes
to scheduling in the native Mac dialog. Local account settings remain
available independently. A sleeping or disconnected Mac cannot receive
commands. No requests are queued for later execution.

## Server worker

The optional `vmWorker` in `src/vm.mjs` uses the same provider, model, input
validation and grading logic on a personal self-hosted VM. Run the worker
under a dedicated user with private storage. Serialize jobs with a lock.
Enable the selected account explicitly. Call `run()` between one and twelve
minutes after each UTC four-hour close. A saved attempt prevents repeating
inference for that candle. A single initial check can use `run({initial:true})`.
It records its true issue time and never recreates earlier periods.
Only the reduced dashboard file is suitable for the owner's private website.

For subsequent account changes, an installation can pin its previously
prepared host ID as `LAB_PAIRED_HOST_ID` in the local login helper. Only a
dashboard-initiated OAuth flow then transfers a new registration over a
separate restricted SSH key, `market-pair`, to the same pinned SSH destination.
The receiver must import it into the prepared VM store and refresh the
selected registration before returning the SHA-256 receipt. Failed imports
stay on hold. The new registration needs fresh scheduling consent. The
original local scheduler must stay disabled in this configuration.
