# Operations

## Overview

The billing service issues invoices from ledger lines. This page records operational limits.

## Retry Policy

Retries are capped at 7 attempts with a 250 ms fixed backoff and full jitter.

Only idempotent invoice requests may be retried.

## Escalation

Page the billing on-call when the retry budget is exhausted.
