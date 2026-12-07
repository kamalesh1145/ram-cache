# Changelog

## 0.7.5

- New black-and-white ram-head logo for the extension icon, the dashboard and the activity-bar (sidebar) icon.

## 0.7.4

- The activity-bar (sidebar) icon is the new ram-head logo.

## 0.7.3

- New logo: a circuit-line ram head on a dark badge, used for the extension icon, the dashboard and the activity-bar (sidebar) icon.

## 0.7.2

- Shorter extension page: the settings, development and release notes moved to DEVELOPMENT.md on GitHub.
  The settings are still listed in the Feature Contributions tab.

## 0.7.1

- Source moved to https://github.com/kamalesh1145/ram-cache. The Marketplace page now links there,
  and the screenshot shows.
- Published with Trusted Publishing from GitHub Actions.

## 0.7.0 (first public release)

- Sidebar panel: a donut chart of used, cache and free memory, a Clear RAM cache now button, an
  Open dashboard button, an auto clear switch and the top memory users.
- Dashboard: a live graph, and memory by process, application and folder.
- Automatic cache clearing at a threshold, 95% by default, using the gentlest level, page cache
  only (`ram.autoClear.dropLevel` = 1).
- A warning when programs themselves use 90% of RAM or more.
- Reload button in the panel title bar.
- Linux, macOS and Windows support. The macOS and Windows code paths have not yet been tested
  on real machines.
