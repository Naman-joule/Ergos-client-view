# Running the sync on a Linux server (systemd + Docker)

Use this on the ergOS server when it does not run Kubernetes. With Kubernetes, use `../k8s/cronjobs.yaml`.

| Timer | Runs | What it copies |
|---|---|---|
| `ergos-view-sync-fast.timer` | every 15 min (:04, :19, :34, :49) | daily savings, meter data, trades, banking, prebid (last 2–10 days) |
| `ergos-view-sync-slow.timer` | hourly (:11) | clients, plants, tariffs, master tariffs, open access charges |
| `ergos-view-sync-freshness.timer` | every 10 min | fails if no successful fast run in 35 min |
| `ergos-view-ctu-losses.timer` | every 3 h (:23) | CTU transmission loss % per week from Grid-India (table ctu_transmission_loss) |
| `ergos-view-bill-reader.timer` | every 5 min | DISCOM bill figures, read by Claude from the uploaded bills (tables electricity_bill_reading, _tod) |
| `ergos-view-iex-dor.timer` | hourly (:23) | IEX obligation reports (DAM, RTM, GDAM) for the last 3 months, per plant with an IEX portfolio (tables iex_dor_day, iex_dor_block) |
| `ergos-view-upsldc.timer` | every 6 h (:37) | UPSLDC's monthly ToD open-access transactions per plant, new or revised months only (table upsldc_energy_account) |
| `ergos-view-oa-alert.timer` | daily at 09:00 | asks the web app for the month-end OA warning and e-mails it to `ALERT_MAIL_TO` (from the 15th of each consumption month to its last day only; sends nothing otherwise) |

## Install (once, as root, from the repo root)

```bash
# 1. image
docker build -t ergos-view-sync:1 sync/

# 2. settings: same variables as sync/.env. Readable by root only.
install -d -m 700 /etc/ergos-view-sync
install -m 600 sync/.env /etc/ergos-view-sync/sync.env
#    Docker's --env-file does not strip quotes: values must be written without quotes.
#    The bill reader also needs ELECTRICITY_BILL_FTP_URL (the same as the web app's) and ANTHROPIC_API_KEY.
#    The IEX job also needs IEX_DOR_LOGIN_USER_ID and IEX_DOR_BEARER_TOKEN (the same as the web app's on Vercel).

# 3. one manual run of each tier (also fills any gap since the last sync)
docker run --rm --network host --env-file /etc/ergos-view-sync/sync.env ergos-view-sync:1 --tier slow
docker run --rm --network host --env-file /etc/ergos-view-sync/sync.env ergos-view-sync:1 --tier fast --backfill-days 60

#    CTU losses: the first run loads every week since Nov 2020 (about 320 notices, ~8 min); later runs take seconds
docker run --rm --network host --env-file /etc/ergos-view-sync/sync.env --entrypoint python ergos-view-sync:1 ctu_losses.py

#    Bills: the first run reads every uploaded bill month (about 100, ~1 min each); later runs only new uploads
docker run --rm --network host --env-file /etc/ergos-view-sync/sync.env --entrypoint python ergos-view-sync:1 bill_reader.py

#    IEX obligation reports: the last 3 months (use --months 13 once to fill a longer gap)
docker run --rm --network host --env-file /etc/ergos-view-sync/sync.env --entrypoint python ergos-view-sync:1 iex_dor.py

#    UPSLDC ToD open-access transactions: loads every month not stored yet for the plants in PLANTS
docker run --rm --network host --env-file /etc/ergos-view-sync/sync.env --entrypoint python ergos-view-sync:1 upsldc_energy_account.py --all

# 4. timers
cp sync/systemd/ergos-view-sync* sync/systemd/ergos-view-ctu-losses* sync/systemd/ergos-view-bill-reader* sync/systemd/ergos-view-upsldc* sync/systemd/ergos-view-iex-dor* sync/systemd/ergos-view-oa-alert* /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now ergos-view-sync-fast.timer ergos-view-sync-slow.timer ergos-view-sync-freshness.timer \
  ergos-view-ctu-losses.timer ergos-view-bill-reader.timer ergos-view-upsldc.timer ergos-view-iex-dor.timer ergos-view-oa-alert.timer
```

## Check

```bash
systemctl list-timers 'ergos-view-sync*'          # next and last run of each timer
journalctl -u ergos-view-sync@fast -n 30           # last fast run's log
journalctl -u ergos-view-ctu-losses -n 30          # last CTU losses run: weeks new, changed, unchanged
journalctl -u ergos-view-bill-reader -n 30         # last bill reader run: months read, checks that failed
journalctl -u ergos-view-iex-dor -n 30             # last IEX run: months and days stored per plant and market
journalctl -u ergos-view-upsldc -n 30              # last UPSLDC run: months published and loaded per plant
journalctl -u ergos-view-oa-alert -n 30            # last OA warning run: sent, or why nothing was sent
systemctl status ergos-view-sync-freshness         # 'failed' means the data is stale
```

The app header shows the same thing: "Synced N min ago", or a warning once the last good fast run is
older than 35 minutes.

## Update after a code change

```bash
git pull && docker build -t ergos-view-sync:1 sync/      # next timer run uses the new image
```

## Stop

```bash
systemctl disable --now ergos-view-sync-fast.timer ergos-view-sync-slow.timer ergos-view-sync-freshness.timer ergos-view-ctu-losses.timer ergos-view-bill-reader.timer
```
