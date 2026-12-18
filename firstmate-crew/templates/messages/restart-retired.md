<!-- Sent to a first mate's previous thread when a restart had to keep it rather than archive it, so it stands down. {{threadId}} is the new first mate's thread when the note was sent; {{reason}} says why the thread was kept. -->

The captain restarted the first mate: the new first mate is @thread:{{threadId}}, and it now owns the records, the backlog and the crew. Your thread was kept rather than archived, because {{reason}}.

Stand down. Do not dispatch, steer, end or note anything, and do not change any file in the home. If a crewmate reports to you from now on, pass the report on with `bb firstmate-crew tell`, which reaches whoever is first mate then, even after another restart, and marks the message as relayed from your thread. Name the crewmate's thread and quote its report as it is, adding nothing of your own:

```sh
base64 <<'FM_REPORT_END' | tr -d '\n' | bb firstmate-crew tell --message-base64-stdin
Crewmate @thread:<its thread id> reported to the previous first mate:

<its report, as it is>
FM_REPORT_END
```

Then do nothing else, and reply only "Handed over."
