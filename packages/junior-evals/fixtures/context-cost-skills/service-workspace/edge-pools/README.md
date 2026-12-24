# edge-pools

`pools/<region>.json` lists the origins of each region. An origin has `name`,
`port`, `weight`, and `ttlSeconds`. The weights of a region add up to 100.
`node check.mjs` checks that.
