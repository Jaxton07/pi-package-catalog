# pi-package-catalog

An unofficial, searchable snapshot of the [Pi package gallery](https://pi.dev/packages), maintained for Percho and other clients. It contains metadata only: packages still install from npm. Inclusion is not an endorsement.

## Feed

`catalog-v1.json` is the versioned, public file. Read it from the repository's `main` branch for updates or pin a reviewed commit for an offline seed. Clients should keep their last valid snapshot when a response is unavailable or invalid and should never construct an install action from a field supplied by the feed.

- `schemaVersion`: `1`; `source`: `https://pi.dev/packages`; `generatedAt`: UTC snapshot generation time; `total`: unique row count.
- `packages`: sorted by full npm name (including `@scope/`). Each row has `name`, `description`, `author`, `types`, `downloads` (monthly), and `updatedAt` (Unix milliseconds, or `0` if unavailable).
- Empty `types` means the gallery does not classify the package. The installation identifier is `npm:<validated name>`; the feed contains no install command, source override, preview assets, or package content.

## Refresh

Use Node 22+ and the `browse` CLI with a paired browser on a network where the public listing is accessible. The capture script opens its own tab, navigates the normal A–Z pagination one page at a time, and stops on a block, inconsistent page, or change in the displayed total. It does not install anything or try to bypass a challenge.

```sh
mkdir -p .local/captures
capture=".local/captures/$(date -u +%Y%m%dT%H%M%SZ)"
node scripts/collect-catalog.mjs "$capture"
node scripts/build-catalog.mjs "$capture"
node --test
```

Only build after a complete capture. The builder checks every page number and range, expected URL, exact row and unique-name counts, and supported fields before replacing the file. With changing or inconsistent pages, leave the old feed in place and start a fresh capture later. On a successful update, review the additions, removals, and type changes in the report and `git diff` (especially unexpected large changes), then publish the reviewed JSON. No build of Percho is needed to publish a feed update.
