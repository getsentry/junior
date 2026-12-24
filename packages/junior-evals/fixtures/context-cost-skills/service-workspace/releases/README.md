# releases

`rollback.json` lists the images that the rollback job removes from each
region, as an array of `{ "build": number, "region": string, "image": string }`
in build order. `node check.mjs` checks the format, not whether the images
exist.
