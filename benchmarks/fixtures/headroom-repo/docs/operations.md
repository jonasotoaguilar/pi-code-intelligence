# Operations

## Starting the service

The service reads `config/service.json` once at start-up and keeps the values in memory. A change to
the file needs a restart; nothing watches it.

## Exporting a report

`GET /ledger/export?format=csv` runs the configured report command and returns its output. The format
is passed to the command, and the command decides what it means.

## Assets

Static files live under the directory named by `assetRoot`. The console requests them by name.
