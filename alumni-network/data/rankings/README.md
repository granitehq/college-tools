# Ranking inputs

`scripts/build-list.mjs` reads two CSV files from this folder. Add them by hand
from the published lists; the script never fills in or guesses a rank.

| File | List |
| --- | --- |
| `usnews-2027.csv` | U.S. News 2027 Best National Universities |
| `forbes-2027.csv` | Forbes 2027 America's Top Colleges |

Each needs a header row with `rank` and `name` columns (other columns are
ignored). Ties such as `T-12` or `=12` are read as 12. Quote names that contain
commas:

```csv
rank,name
1,Princeton University
2,Massachusetts Institute of Technology
"T-12","University of California, San Diego"
```

`aliases.json` maps a name as it appears on a list to a dataset `id`, for names
that differ between the two lists or from `public/data/schools.json`. A name
that exactly matches a researched school's `name` needs no alias; anything else
falls back to a slug of the name.

Then run `npm run build-list` (or `npm run build-list -- --cutoff 100`) to write
`data/school-list.json`. Warnings flag ranks that disagree with the dataset and
researched schools that were not found on either list.
