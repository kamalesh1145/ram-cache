# RAM Cache: development

## Development

```sh
npm test          # node --test, no dependencies
npm run package   # builds ram-cache-<version>.vsix
npm run publish   # manual publish (needs a token); normally use the GitHub workflow below
```


## Releasing

Releases use **Trusted Publishing**, so no token is needed:
1. Raise `version` in `package.json` and add a line to `CHANGELOG.md`.
2. Push to this repository.
3. On GitHub, run **Actions → Publish RAM Cache → Run workflow**, or push a tag such as `ram-cache-v0.7.1`.

The workflow is `.github/workflows/publish-ram-cache.yml`. It runs the tests and then
`vsce publish --oidc`.


## Settings (also listed in VS Code under the extension's Feature Contributions tab)

| Setting | Default | |
|---|---|---|
| `ram.autoClear.enabled` | `true` | Clear the cache automatically. |
| `ram.autoClear.thresholdPercent` | `95` | Threshold for RAM including cache. |
| `ram.autoClear.dropLevel` | `1` | Linux: `1` page cache only (gentlest, best for production servers), `2` dentries and inodes only, `3` both. |
| `ram.autoClear.minCacheGB` | `1` | Skip the clear if less cache than this would be freed. |
| `ram.autoClear.cooldownMinutes` | `15` | Minimum time between automatic clears. |
| `ram.pressureWarning.thresholdPercent` | `90` | Warn when programs (cache excluded) use this much. |
| `ram.sampleIntervalSeconds` | `2` | How often RAM is sampled. |
| `ram.historyMinutes` | `30` | How much history the graph shows. |

