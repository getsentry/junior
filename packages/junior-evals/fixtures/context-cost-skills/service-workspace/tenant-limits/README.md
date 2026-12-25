# tenant-limits

`services/<name>.json` is the deployed config of each service. A limit goes
under `limits` as one object with the fields `flag`, `perSecond`, `burst`,
`mode` (`enforce` or `log`), and `owner`. `node check.mjs` checks that the
files parse and that each limit has all fields.
