# Kadimag Market Lab

A standalone, personal, MIT-licensed BTC/USDT probability forecast journal. This
tool can run locally or on your own supported self-hosted VM. Requires Node
22.18+ and access to GPT-6.3 Astra via Sign in with ChatGPT. No npm dependencies.
No exchange account, API key, trading permission or website required.

## Local use

Run `npm test`, then `npm run lab -- login`. Open the printed loopback address
on that computer and approve the official ChatGPT connection. Run
`npm run lab -- status`, then `npm run lab -- forecast`. Repeat at 00:02,
04:02, 08:02, 12:02, 16:02 and 20:02 UTC using a single serialized scheduler.
For instance use `flock -n` on Linux. Use `npm run lab -- history` to print
the local JSON journal. Each invocation grades previous calls and creates at
most one prediction per candle. A late start predicts the remaining part of
the current interval. Compare issued and cutoff times before scoring results.
There is no historical generation of missed predictions.

Each request sends the most recent 60 closed four-hour Bybit spot candles
(UTC, open, high, low, close, BTC volume) and a fixed Russian-answer instruction
to GPT-6.3 Astra using ChatGPT plan allowance. The journal stores probabilities,
reasons, times, actual outcomes and Brier scores. The app cannot place orders.
No guarantee of accuracy, profitability or model availability. Do not rely on
these forecasts for real-money decisions. Control usage via ChatGPT settings.
The client requires chatgpt.tokens.use.direct. There is no billing fallback.

## Personal VM

Follow https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms .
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
